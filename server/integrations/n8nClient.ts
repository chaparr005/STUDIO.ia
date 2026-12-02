import { signWebhookPayload, validateExternalHttpUrl } from '../security/crypto.ts';

export interface N8nRemoteWorkflow {
  externalWorkflowId: string;
  name: string;
  active: boolean;
  updatedAt: string;
}

export interface N8nRemoteExecution {
  externalExecutionId: string;
  workflowId: string;
  workflowName: string;
  status: 'success' | 'error' | 'running' | 'waiting' | 'unknown';
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}

export function computeN8nEditorUrl(baseUrl: string): string | null {
  if (!baseUrl || !baseUrl.trim()) return null;
  const check = validateExternalHttpUrl(baseUrl.trim());
  if (!check.valid || !check.parsed) return null;
  return `${check.parsed.origin}/`;
}

export async function testAndFetchN8nInstance(params: {
  baseUrl: string;
  apiKey: string | null;
}): Promise<{
  ok: boolean;
  status: 'connected' | 'configured' | 'error' | 'pending';
  summary: string;
  error: string | null;
  workflows: N8nRemoteWorkflow[];
  executions: N8nRemoteExecution[];
}> {
  const baseUrl = params.baseUrl.trim();
  if (!baseUrl) {
    return {
      ok: false,
      status: 'pending',
      summary: 'Instancia n8n pendiente de configuración. Ingresa la URL base de tu servidor n8n.',
      error: null,
      workflows: [],
      executions: [],
    };
  }

  const urlCheck = validateExternalHttpUrl(baseUrl);
  if (!urlCheck.valid) {
    return {
      ok: false,
      status: 'error',
      summary: urlCheck.error ?? 'URL de n8n rechazada por política SSRF.',
      error: urlCheck.error ?? 'URL inválida',
      workflows: [],
      executions: [],
    };
  }

  const normalizedBase = baseUrl.replace(/\/$/, '');
  if (!params.apiKey || !params.apiKey.trim()) {
    return {
      ok: false,
      status: 'configured',
      summary:
        'URL base guardada, pero falta X-N8N-API-KEY para consultar /api/v1/workflows y ejecuciones reales.',
      error: 'Falta API Key de n8n para autenticar contra la API REST oficial.',
      workflows: [],
      executions: [],
    };
  }

  const headers = {
    'X-N8N-API-KEY': params.apiKey.trim(),
    Accept: 'application/json',
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  const startedAt = Date.now();

  try {
    const wfRes = await fetch(`${normalizedBase}/api/v1/workflows?limit=50`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const latency = Date.now() - startedAt;

    if (!wfRes.ok) {
      const errText = await wfRes.text().catch(() => '');
      return {
        ok: false,
        status: 'error',
        summary: `n8n API respondió HTTP ${wfRes.status} (${latency}ms).`,
        error: `HTTP ${wfRes.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`,
        workflows: [],
        executions: [],
      };
    }

    const wfJson = (await wfRes.json()) as {
      data?: Array<{
        id?: string | number;
        name?: string;
        active?: boolean;
        updatedAt?: string;
      }>;
    };

    const workflows: N8nRemoteWorkflow[] = Array.isArray(wfJson.data)
      ? wfJson.data.map((w) => ({
          externalWorkflowId: String(w.id ?? ''),
          name: String(w.name ?? 'Workflow sin nombre'),
          active: Boolean(w.active),
          updatedAt: String(w.updatedAt ?? new Date().toISOString()),
        }))
      : [];

    let executions: N8nRemoteExecution[] = [];
    try {
      const exRes = await fetch(`${normalizedBase}/api/v1/executions?limit=25`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (exRes.ok) {
        const exJson = (await exRes.json()) as {
          data?: Array<{
            id?: string | number;
            workflowId?: string | number;
            status?: string;
            finished?: boolean;
            startedAt?: string;
            stoppedAt?: string | null;
            workflowData?: { name?: string };
          }>;
        };
        if (Array.isArray(exJson.data)) {
          executions = exJson.data.map((ex) => {
            const rawStatus = String(ex.status ?? (ex.finished ? 'success' : 'unknown')).toLowerCase();
            const mappedStatus: N8nRemoteExecution['status'] =
              rawStatus === 'success'
                ? 'success'
                : rawStatus === 'error' || rawStatus === 'crashed'
                ? 'error'
                : rawStatus === 'running'
                ? 'running'
                : rawStatus === 'waiting'
                ? 'waiting'
                : 'unknown';
            return {
              externalExecutionId: String(ex.id ?? ''),
              workflowId: String(ex.workflowId ?? ''),
              workflowName: ex.workflowData?.name || `Workflow ${ex.workflowId ?? ''}`,
              status: mappedStatus,
              startedAt: String(ex.startedAt ?? new Date().toISOString()),
              finishedAt: ex.stoppedAt ?? null,
              errorMessage: mappedStatus === 'error' ? 'Ejecución finalizada con error en n8n.' : null,
            };
          });
        }
      }
    } catch {
      // Si el scope de API key no incluye executions, conservamos workflows
    }

    return {
      ok: true,
      status: 'connected',
      summary: `Conexión verificada con n8n REST API (${workflows.length} workflows, ${latency}ms).`,
      error: null,
      workflows,
      executions,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Error de red contactando n8n';
    return {
      ok: false,
      status: 'error',
      summary: `No se pudo contactar la instancia n8n: ${msg}`,
      error: msg,
      workflows: [],
      executions: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function toggleN8nWorkflowRemote(params: {
  baseUrl: string;
  apiKey: string;
  externalWorkflowId: string;
  active: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const urlCheck = validateExternalHttpUrl(params.baseUrl);
  if (!urlCheck.valid) {
    return { ok: false, error: urlCheck.error };
  }
  const normalizedBase = params.baseUrl.replace(/\/$/, '');
  const action = params.active ? 'activate' : 'deactivate';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `${normalizedBase}/api/v1/workflows/${encodeURIComponent(params.externalWorkflowId)}/${action}`,
      {
        method: 'POST',
        headers: {
          'X-N8N-API-KEY': params.apiKey,
          Accept: 'application/json',
        },
        signal: controller.signal,
      }
    );
    if (!res.ok) {
      return { ok: false, error: `n8n API respondió HTTP ${res.status} al ${action}.` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Error de red con n8n' };
  } finally {
    clearTimeout(timer);
  }
}

export async function triggerN8nWebhookUrl(params: {
  webhookUrl: string;
  webhookSecret: string | null;
  payload: Record<string, unknown>;
}): Promise<{ ok: boolean; summary: string; error: string | null }> {
  const check = validateExternalHttpUrl(params.webhookUrl);
  if (!check.valid) {
    return {
      ok: false,
      summary: check.error ?? 'URL de webhook rechazada.',
      error: check.error ?? 'URL inválida',
    };
  }

  const rawBody = JSON.stringify(params.payload);
  const ts = Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Nexora-Timestamp': String(ts),
  };
  if (params.webhookSecret) {
    headers['X-Nexora-Signature'] = `sha256=${signWebhookPayload(rawBody, ts, params.webhookSecret)}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(params.webhookUrl, {
      method: 'POST',
      headers,
      body: rawBody,
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        summary: `Webhook n8n respondió HTTP ${res.status}.`,
        error: `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      summary: `Webhook n8n ejecutado correctamente (HTTP ${res.status}).`,
      error: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Error de red';
    return {
      ok: false,
      summary: `Error conectando webhook n8n: ${msg}`,
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}
