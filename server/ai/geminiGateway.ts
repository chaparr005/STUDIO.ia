import { GoogleGenAI, Type } from '@google/genai';
import type {
  AgentToolCallLog,
  AiAgentRecord,
  IntegrationSystemKey,
} from '../../src/shared/nexoraTypes.ts';
import { getServerConfig } from '../config/env.ts';
import { signWebhookPayload, validateExternalHttpUrl } from '../security/crypto.ts';
import type { NexoraStore, OrgAuthContext } from '../store/nexoraStore.ts';
import { generateCompletionWithExternalProvider } from './providerClient.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new Error(
      'GEMINI_API_KEY no está configurada en el servidor. Configúrala en Settings > Secrets para ejecutar agentes de IA.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function executeCuratedTenantTools(
  store: NexoraStore,
  ctx: OrgAuthContext,
  agent: AiAgentRecord
): { toolLogs: AgentToolCallLog[]; contextBlock: string } {
  const toolLogs: AgentToolCallLog[] = [];
  const contextSections: string[] = [];

  if (agent.allowedTools.includes('get_org_summary') && ctx.permissions.has('org:read')) {
    const summary = store.getDashboardSummary(ctx.user.id, ctx.organization.id);
    const resultSummary = `Org "${summary.organization.name}" (plan ${summary.organization.plan}), ${summary.metrics.activeMembers} miembros activos, ${summary.metrics.activeAgents} agentes activos, ${summary.metrics.connectedIntegrations}/${summary.metrics.configuredIntegrations} integraciones conectadas.`;
    toolLogs.push({
      toolName: 'get_org_summary',
      args: { organizationId: ctx.organization.id },
      resultSummary,
      requiresApproval: false,
    });
    contextSections.push(`RESUMEN ORGANIZACIÓN (aislado por RLS):\n${JSON.stringify(summary.metrics)}`);
  }

  if (agent.allowedTools.includes('list_integrations') && ctx.permissions.has('integrations:read')) {
    const integrations = store.listIntegrationsForOrg(ctx.user.id, ctx.organization.id);
    const sanitized = integrations.map((i) => ({
      systemKey: i.systemKey,
      displayName: i.displayName,
      status: i.status,
      scopes: i.scopes,
      lastSyncAt: i.lastSyncAt,
    }));
    toolLogs.push({
      toolName: 'list_integrations',
      args: { organizationId: ctx.organization.id },
      resultSummary: `${sanitized.length} integraciones consultadas (${sanitized.map((s) => `${s.systemKey}:${s.status}`).join(', ')}).`,
      requiresApproval: false,
    });
    contextSections.push(`INTEGRACIONES AUTORIZADAS:\n${JSON.stringify(sanitized)}`);
  }

  if (agent.allowedTools.includes('get_recent_audit') && ctx.permissions.has('audit:read')) {
    const logs = store.queryAuditLogs(ctx.user.id, ctx.organization.id, { limit: 6 });
    const brief = logs.map((l) => ({
      occurredAt: l.occurredAt,
      action: l.action,
      status: l.status,
      actorLabel: l.actorLabel,
    }));
    toolLogs.push({
      toolName: 'get_recent_audit',
      args: { organizationId: ctx.organization.id, limit: 6 },
      resultSummary: `${brief.length} eventos de auditoría recientes recuperados bajo RLS.`,
      requiresApproval: false,
    });
    contextSections.push(`AUDITORÍA RECIENTE:\n${JSON.stringify(brief)}`);
  }

  return {
    toolLogs,
    contextBlock: contextSections.join('\n\n'),
  };
}

export async function dispatchN8nWorkflowIfConfigured(
  store: NexoraStore,
  organizationId: string,
  workflowPath: string,
  payload: Record<string, unknown>
): Promise<{ dispatched: boolean; detail: string }> {
  const cfg = getServerConfig();
  const n8nConn = store.getIntegrationInternal(organizationId, 'n8n');
  const baseUrl = n8nConn?.baseUrl || cfg.n8nWebhookBaseUrl;
  if (!baseUrl) {
    return {
      dispatched: false,
      detail: 'n8n_webhook_base_url no configurada para este ambiente; despacho externo no ejecutado.',
    };
  }

  const fullUrl = `${baseUrl.replace(/\/$/, '')}${workflowPath.startsWith('/') ? workflowPath : `/${workflowPath}`}`;
  const check = validateExternalHttpUrl(fullUrl);
  if (!check.valid) {
    return { dispatched: false, detail: `Despacho n8n omitido: ${check.error}` };
  }

  const rawBody = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  const decryptedSecret = store.getIntegrationDecryptedSecret(organizationId, 'n8n');
  const sig = signWebhookPayload(rawBody, ts, decryptedSecret || cfg.n8nSigningSecret);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(fullUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nexora-Timestamp': String(ts),
        'X-Nexora-Signature': `sha256=${sig}`,
      },
      body: rawBody,
      signal: controller.signal,
    });
    return {
      dispatched: res.ok,
      detail: res.ok
        ? `Webhook n8n ejecutado (HTTP ${res.status}).`
        : `Webhook n8n respondió HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      dispatched: false,
      detail: `Error conectando con n8n: ${err instanceof Error ? err.message : 'Error de red'}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function runNexoraAgent(params: {
  store: NexoraStore;
  ctx: OrgAuthContext;
  agent: AiAgentRecord;
  prompt: string;
  traceId: string;
}) {
  const { store, ctx, agent, prompt, traceId } = params;

  if (ctx.organization.tokensUsedThisMonth >= ctx.organization.monthlyTokenLimit) {
    throw new Error(
      `La organización "${ctx.organization.name}" alcanzó su límite mensual de tokens (${ctx.organization.monthlyTokenLimit}).`
    );
  }

  const run = store.createAgentRunRecord({
    organizationId: ctx.organization.id,
    agent,
    actorUserId: ctx.user.id,
    actorEmail: ctx.user.email,
    traceId,
    inputPrompt: prompt,
  });

  try {
    const { toolLogs, contextBlock } = executeCuratedTenantTools(store, ctx, agent);

    const compositePrompt = [
      `Organización activa: ${ctx.organization.name} (${ctx.organization.slug})`,
      `Rol del usuario invocador: ${ctx.role.name} (${ctx.role.slug})`,
      `Herramientas autorizadas del agente: ${agent.allowedTools.join(', ') || 'ninguna'}`,
      contextBlock ? `\nDatos autorizados recuperados:\n${contextBlock}` : '',
      `\nSolicitud del usuario:\n${prompt}`,
    ]
      .filter(Boolean)
      .join('\n');

    const normalizedProvider = agent.provider === 'gemini' ? 'google_gemini' : agent.provider;
    let parsed: {
      answer: string;
      shouldTriggerHitl: boolean;
      proposedActionName: string;
      proposedTargetSystem: string;
      proposedSummary: string;
    };
    let tokensInput = 0;
    let tokensOutput = 0;
    let totalTokens = 0;

    if (normalizedProvider === 'google_gemini') {
      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: agent.model || 'gemini-4-hydrogen',
        contents: compositePrompt,
        config: {
          systemInstruction: `${agent.systemPrompt}\n\nResponde SIEMPRE en JSON válido siguiendo el esquema proporcionado. Solo marca shouldTriggerHitl=true si el usuario pidió explícitamente ejecutar una acción o sincronización sobre sistemas externos (Aeropy, Pizza Smart, AutoClipper o n8n) y el agente requiere aprobación.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              answer: {
                type: Type.STRING,
                description: 'Respuesta clara en español para el operador de la organización.',
              },
              shouldTriggerHitl: {
                type: Type.BOOLEAN,
                description: 'true solo si la solicitud pide una mutación/despacho externo que requiera aprobación HITL.',
              },
              proposedActionName: {
                type: Type.STRING,
                description: 'Nombre corto de la acción propuesta si shouldTriggerHitl es true.',
              },
              proposedTargetSystem: {
                type: Type.STRING,
                description: 'Sistema objetivo: aeropy, pizza_smart, autoclipper, n8n o none.',
              },
              proposedSummary: {
                type: Type.STRING,
                description: 'Resumen de la acción propuesta para aprobación humana.',
              },
            },
            required: ['answer', 'shouldTriggerHitl', 'proposedActionName', 'proposedTargetSystem', 'proposedSummary'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      parsed = JSON.parse(rawText);
      tokensInput = response.usageMetadata?.promptTokenCount ?? 0;
      tokensOutput = response.usageMetadata?.candidatesTokenCount ?? 0;
      totalTokens = response.usageMetadata?.totalTokenCount ?? tokensInput + tokensOutput;
    } else {
      const providerCfg = store.getAiProviderInternal(ctx.organization.id, normalizedProvider);
      if (!providerCfg || !providerCfg.isEnabled) {
        throw new Error(
          `El proveedor de IA "${normalizedProvider}" no está habilitado para esta organización. Actívalo en Proveedores de IA.`
        );
      }
      const apiKey = store.getAiProviderDecryptedKey(ctx.organization.id, normalizedProvider);
      const extRes = await generateCompletionWithExternalProvider({
        providerId: normalizedProvider,
        baseUrl: providerCfg.baseUrl,
        apiKey,
        model: agent.model || providerCfg.selectedModel,
        systemPrompt: `${agent.systemPrompt}\n\nResponde SIEMPRE en JSON válido con las claves: answer (string), shouldTriggerHitl (boolean), proposedActionName (string), proposedTargetSystem (string), proposedSummary (string).`,
        userPrompt: compositePrompt,
      });
      const jsonMatch = extRes.text.match(/\{[\s\S]*\}/);
      const rawJson = jsonMatch ? jsonMatch[0] : extRes.text;
      const candidate = JSON.parse(rawJson) as Partial<typeof parsed>;
      parsed = {
        answer: candidate.answer ?? extRes.text,
        shouldTriggerHitl: Boolean(candidate.shouldTriggerHitl),
        proposedActionName: candidate.proposedActionName ?? '',
        proposedTargetSystem: candidate.proposedTargetSystem ?? 'none',
        proposedSummary: candidate.proposedSummary ?? '',
      };
      tokensInput = extRes.tokensInput;
      tokensOutput = extRes.tokensOutput;
      totalTokens = extRes.tokensTotal;
    }

    if (agent.requiresApproval && parsed.shouldTriggerHitl) {
      toolLogs.push({
        toolName: 'propose_integration_action',
        args: {
          targetSystem: parsed.proposedTargetSystem as IntegrationSystemKey | 'none',
          action: parsed.proposedActionName,
        },
        resultSummary: `Acción en pausa HITL esperando aprobación humana: ${parsed.proposedSummary}`,
        requiresApproval: true,
      });

      return store.finalizeAgentRun({
        runId: run.id,
        organizationId: ctx.organization.id,
        status: 'awaiting_approval',
        outputText: parsed.answer,
        errorMessage: null,
        toolCalls: toolLogs,
        tokensInput,
        tokensOutput,
        tokensUsed: totalTokens,
        pendingApprovalAction: {
          requestedAction: parsed.proposedActionName || 'n8n.workflow.dispatch',
          payload: {
            targetSystem: parsed.proposedTargetSystem,
            summary: parsed.proposedSummary,
            workflowPath: agent.n8nWorkflowPath,
            traceId,
          },
        },
      });
    }

    let finalAnswer = parsed.answer;
    if (agent.n8nWorkflowPath) {
      const dispatch = await dispatchN8nWorkflowIfConfigured(
        store,
        ctx.organization.id,
        agent.n8nWorkflowPath,
        {
          runId: run.id,
          traceId,
          organizationId: ctx.organization.id,
          agentId: agent.id,
          prompt,
        }
      );
      toolLogs.push({
        toolName: 'n8n_dispatch',
        args: { workflowPath: agent.n8nWorkflowPath },
        resultSummary: dispatch.detail,
        requiresApproval: false,
      });
      finalAnswer = `${finalAnswer}\n\n[Orquestación n8n]: ${dispatch.detail}`;
    }

    return store.finalizeAgentRun({
      runId: run.id,
      organizationId: ctx.organization.id,
      status: 'completed',
      outputText: finalAnswer,
      errorMessage: null,
      toolCalls: toolLogs,
      tokensInput,
      tokensOutput,
      tokensUsed: totalTokens,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error ejecutando el agente de IA';
    return store.finalizeAgentRun({
      runId: run.id,
      organizationId: ctx.organization.id,
      status: 'failed',
      outputText: null,
      errorMessage: message,
      toolCalls: [],
      tokensUsed: 0,
    });
  }
}
