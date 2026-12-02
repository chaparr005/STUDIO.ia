import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { z, ZodError } from 'zod';
import { dispatchN8nWorkflowIfConfigured, runNexoraAgent } from './server/ai/geminiGateway.ts';
import { testAiProviderConnection } from './server/ai/providerClient.ts';
import { getServerConfig } from './server/config/env.ts';
import { executeCorePlanActions, processCorePrompt } from './server/core/autonomousCore.ts';
import { inspectWorkspaceArchitecture } from './server/core/workspaceInspector.ts';
import { testAndSyncIntegration } from './server/integrations/adapters.ts';
import {
  testAndFetchN8nInstance,
  toggleN8nWorkflowRemote,
  triggerN8nWebhookUrl,
} from './server/integrations/n8nClient.ts';
import { ForbiddenError, PERMISSION_DEFINITIONS } from './server/rbac/permissions.ts';
import {
  neutralizeCsvCell,
  signSessionToken,
  verifySessionToken,
  verifyWebhookSignature,
  type SessionPayload,
} from './server/security/crypto.ts';
import { NexoraStore } from './server/store/nexoraStore.ts';
import {
  PERMISSIONS,
  type AiProviderId,
  type IntegrationSystemKey,
  type PermissionCode,
} from './src/shared/nexoraTypes.ts';

interface AuthedRequest extends Request {
  session?: SessionPayload;
  traceId?: string;
  rawBody?: string;
}

const config = getServerConfig();
const store = new NexoraStore(config.env);

const PERMISSION_VALUES = Object.values(PERMISSIONS) as [PermissionCode, ...PermissionCode[]];

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autenticación requerida (Bearer token faltante).' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifySessionToken(token, config.sessionSecret);
  if (!payload) {
    res.status(401).json({ error: 'Sesión inválida o expirada.' });
    return;
  }
  req.session = payload;
  next();
}

function getParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? val[0] ?? '' : val ?? '';
}

async function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as AuthedRequest).rawBody = buf.toString('utf8');
      },
    })
  );

  app.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    const traceId = (req.headers['x-correlation-id'] as string | undefined) || crypto.randomUUID();
    req.traceId = traceId;
    res.setHeader('X-Correlation-Id', traceId);
    next();
  });

  // Health & Environment Status
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      environment: config.env,
      geminiConfigured: config.geminiApiKeyConfigured,
      n8nConfigured: Boolean(config.n8nWebhookBaseUrl),
    });
  });

  app.get('/api/auth/status', (_req, res) => {
    res.json({
      initialized: store.isInitialized(),
      environment: config.env,
      geminiConfigured: config.geminiApiKeyConfigured,
    });
  });

  // Bootstrap inicial (bloqueado automáticamente tras crear el primer platform_super_admin)
  app.post('/api/auth/bootstrap', (req, res, next) => {
    try {
      const schema = z.object({
        fullName: z.string().min(2).max(120),
        email: z.string().email(),
        password: z.string().min(8).max(128),
        primaryOrgName: z.string().min(2).max(120),
        includeEcosystemTemplates: z.boolean().default(true),
      });
      const input = schema.parse(req.body);
      const user = store.bootstrapPlatform(input);
      const token = signSessionToken(
        { sub: user.id, email: user.email, isPlatformAdmin: user.isPlatformAdmin },
        config.sessionSecret
      );
      const sessionInfo = store.getSessionInfo(user.id);
      res.status(201).json({ token, session: sessionInfo });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', (req, res, next) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        password: z.string().min(1),
      });
      const { email, password } = schema.parse(req.body);
      const user = store.authenticateUser(email, password);
      if (!user) {
        res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
        return;
      }
      const token = signSessionToken(
        { sub: user.id, email: user.email, isPlatformAdmin: user.isPlatformAdmin },
        config.sessionSecret
      );
      const sessionInfo = store.getSessionInfo(user.id);
      res.json({ token, session: sessionInfo });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const info = store.getSessionInfo(req.session!.sub);
    if (!info) {
      res.status(401).json({ error: 'Usuario no encontrado.' });
      return;
    }
    const mfa = store.getMfaStatus(req.session!.sub, req.session!.aal ?? 'aal1');
    res.json({ session: info, mfa });
  });

  app.get('/api/auth/mfa/status', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const mfa = store.getMfaStatus(req.session!.sub, req.session!.aal ?? 'aal1');
      res.json({ mfa });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/mfa/enroll', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const result = store.enrollMfa(req.session!.sub);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/mfa/verify', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({ code: z.string().min(6).max(12) });
      const { code } = schema.parse(req.body);
      const result = store.verifyMfaCode(req.session!.sub, code);
      const token = signSessionToken(
        {
          sub: req.session!.sub,
          email: req.session!.email,
          isPlatformAdmin: req.session!.isPlatformAdmin,
          aal: 'aal2',
        },
        config.sessionSecret
      );
      res.json({ ...result, token });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- NEXORA MASTER CONTROL --------------------

  app.get('/api/master/organizations', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const orgs = store.listAllOrganizationsForMaster(req.session!.sub);
      res.json({ organizations: orgs });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/master/platform-overview', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const overview = store.getPlatformOverviewForMaster(req.session!.sub);
      res.json({ overview });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/master/organizations', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(120),
        plan: z.enum(['starter', 'growth', 'enterprise']),
        timezone: z.string().min(2).max(80).optional(),
        isTest: z.boolean().optional(),
      });
      const input = schema.parse(req.body);
      const org = store.createOrganizationAsMaster(req.session!.sub, input);
      res.status(201).json({ organization: org });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/master/organizations/:orgId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        plan: z.enum(['starter', 'growth', 'enterprise']).optional(),
        status: z.enum(['active', 'suspended']).optional(),
        timezone: z.string().min(2).max(80).optional(),
        isTest: z.boolean().optional(),
        reason: z.string().min(5).max(240),
      });
      const input = schema.parse(req.body);
      const org = store.updateOrganizationAsMaster(
        req.session!.sub,
        getParam(req.params.orgId),
        input
      );
      res.json({ organization: org });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/master/audit', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const logs = store.queryAuditLogs(req.session!.sub, null, {
        action: typeof req.query.action === 'string' ? req.query.action : undefined,
        status:
          req.query.status === 'success' ||
          req.query.status === 'denied' ||
          req.query.status === 'failure'
            ? req.query.status
            : undefined,
        traceId: typeof req.query.traceId === 'string' ? req.query.traceId : undefined,
      });
      res.json({ logs });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- TENANT SCOPED ENDPOINTS --------------------

  app.get('/api/orgs/:orgId/dashboard', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const summary = store.getDashboardSummary(req.session!.sub, getParam(req.params.orgId));
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/orgs/:orgId/settings', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(120).optional(),
        timezone: z.string().min(2).max(80).optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
      });
      const input = schema.parse(req.body);
      const organization = store.updateOrganizationSettings(
        req.session!.sub,
        getParam(req.params.orgId),
        input
      );
      res.json({ organization });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/permissions', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      store.requireOrgPermission(req.session!.sub, getParam(req.params.orgId), 'roles:read', req.traceId);
      res.json({ permissions: PERMISSION_DEFINITIONS });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/roles', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const roles = store.listRolesForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json({ roles });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/roles', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(80),
        description: z.string().min(2).max(240),
        permissions: z.array(z.enum(PERMISSION_VALUES)).min(1),
        rank: z.number().int().min(1).max(95).optional(),
      });
      const input = schema.parse(req.body);
      const role = store.createCustomRole(req.session!.sub, getParam(req.params.orgId), input);
      res.status(201).json({ role });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/orgs/:orgId/roles/:roleId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(80),
        description: z.string().min(2).max(240),
        permissions: z.array(z.enum(PERMISSION_VALUES)).min(1),
      });
      const input = schema.parse(req.body);
      const role = store.updateCustomRole(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.roleId),
        input
      );
      res.json({ role });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/members', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const members = store.listMembersForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json({ members });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/members', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        fullName: z.string().min(2).max(120),
        password: z.string().min(8).max(128).optional(),
        roleId: z.string().min(1),
      });
      const input = schema.parse(req.body);
      const member = store.addMemberToOrg(req.session!.sub, getParam(req.params.orgId), input);
      res.status(201).json({ member });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/orgs/:orgId/members/:memberId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        roleId: z.string().min(1).optional(),
        status: z.enum(['invited', 'active', 'suspended']).optional(),
      });
      const input = schema.parse(req.body);
      const member = store.updateMemberRoleOrStatus(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.memberId),
        input
      );
      res.json({ member });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/orgs/:orgId/members/:memberId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const result = store.removeMemberFromOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.memberId)
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // -------------------- AGENTES IA & HITL --------------------

  app.get('/api/orgs/:orgId/agents', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const agents = store.listAgentsForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json({ agents });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/agents', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(100),
        description: z.string().min(2).max(300),
        agentType: z.enum(['conversational', 'operational', 'event_driven', 'hitl_supervised']),
        provider: z
          .enum(['gemini', 'google_gemini', 'openai', 'anthropic', 'openai_compatible', 'local'])
          .default('google_gemini'),
        model: z.string().min(2).max(120).default('gemini-4-hydrogen'),
        systemPrompt: z.string().min(5).max(3000),
        allowedTools: z.array(z.string()).default(['get_org_summary']),
        n8nWorkflowPath: z.string().max(200).nullable().default(null),
        requiresApproval: z.boolean().default(false),
      });
      const input = schema.parse(req.body);
      const agent = store.createAgentForOrg(req.session!.sub, getParam(req.params.orgId), input);
      res.status(201).json({ agent });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/orgs/:orgId/agents/:agentId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(100).optional(),
        description: z.string().min(2).max(300).optional(),
        provider: z
          .enum(['gemini', 'google_gemini', 'openai', 'anthropic', 'openai_compatible', 'local'])
          .optional(),
        model: z.string().min(2).max(120).optional(),
        systemPrompt: z.string().min(5).max(3000).optional(),
        allowedTools: z.array(z.string()).optional(),
        n8nWorkflowPath: z.string().max(200).nullable().optional(),
        requiresApproval: z.boolean().optional(),
        isActive: z.boolean().optional(),
      });
      const input = schema.parse(req.body);
      const agent = store.updateAgentForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.agentId),
        input
      );
      res.json({ agent });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/agent-runs', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const runs = store.listAgentRunsForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json({ runs });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/agents/:agentId/run', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        prompt: z.string().min(2).max(4000),
      });
      const { prompt } = schema.parse(req.body);
      const orgId = getParam(req.params.orgId);
      const agentId = getParam(req.params.agentId);

      const ctx = store.requireOrgPermission(req.session!.sub, orgId, 'agents:execute', req.traceId);
      const agent = store
        .listAgentsForOrg(req.session!.sub, orgId)
        .find((a) => a.id === agentId && a.isActive);
      if (!agent) {
        res.status(404).json({ error: 'Agente no encontrado o inactivo en esta organización.' });
        return;
      }

      const result = await runNexoraAgent({
        store,
        ctx,
        agent,
        prompt,
        traceId: req.traceId!,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/approvals', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const approvals = store.listApprovalsForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json({ approvals });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/approvals/:approvalId/decide', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        decision: z.enum(['approved', 'rejected']),
      });
      const { decision } = schema.parse(req.body);
      const orgId = getParam(req.params.orgId);
      const approvalId = getParam(req.params.approvalId);
      const { approval, run, ctx } = store.decideApproval(
        req.session!.sub,
        orgId,
        approvalId,
        decision
      );

      if (decision === 'rejected') {
        res.json({ approval, run });
        return;
      }

      const targetSystem = String(approval.payload.targetSystem || 'n8n');
      const workflowPath =
        typeof approval.payload.workflowPath === 'string' && approval.payload.workflowPath.trim()
          ? approval.payload.workflowPath
          : null;

      let dispatched = false;
      let detail = '';

      if (workflowPath || targetSystem === 'n8n') {
        const dispatch = await dispatchN8nWorkflowIfConfigured(
          store,
          orgId,
          workflowPath || '/webhook/nexora-hitl-dispatch',
          {
            runId: run.id,
            approvalId: approval.id,
            traceId: run.traceId,
            organizationId: orgId,
            requestedAction: approval.requestedAction,
            payload: approval.payload,
          }
        );
        dispatched = dispatch.dispatched;
        detail = dispatch.detail;
      } else if (targetSystem !== 'none' && store.getIntegrationInternal(orgId, targetSystem)) {
        const syncRes = await testAndSyncIntegration({
          store,
          ctx,
          systemKey: targetSystem,
          traceId: req.traceId!,
        });
        dispatched = syncRes.status === 'connected';
        detail = syncRes.lastSyncSummary ?? `Estado de ${syncRes.displayName}: ${syncRes.status}`;
      } else {
        detail = 'No hay sistema externo ni workflow n8n configurado para esta acción.';
      }

      const finalizedRun = store.recordHitlDispatchResult({
        organizationId: orgId,
        runId: run.id,
        approvalId: approval.id,
        actorEmail: ctx.user.email,
        dispatched,
        detail,
        toolCall: {
          toolName: 'hitl_verified_dispatch',
          args: { targetSystem, workflowPath },
          resultSummary: detail,
          requiresApproval: true,
        },
      });

      res.json({ approval, run: finalizedRun });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- NEXORA AUTONOMOUS CORE (FASE 2) --------------------

  app.get('/api/orgs/:orgId/core/architecture', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      store.requireOrgPermission(req.session!.sub, orgId, 'core:read', req.traceId);
      const snapshot = inspectWorkspaceArchitecture(config.env);
      res.json({ snapshot });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/core/conversations', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const conversations = store.listCoreConversations(req.session!.sub, getParam(req.params.orgId));
      res.json({ conversations });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/core/conversations', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        title: z.string().min(2).max(120),
      });
      const { title } = schema.parse(req.body);
      const conversation = store.createCoreConversation(
        req.session!.sub,
        getParam(req.params.orgId),
        title
      );
      res.status(201).json({ conversation });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/core/requests', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const conversationId =
        typeof req.query.conversationId === 'string' ? req.query.conversationId : undefined;
      const requests = store.listCoreRequests(
        req.session!.sub,
        getParam(req.params.orgId),
        conversationId
      );
      res.json({ requests });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/core/requests', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        prompt: z.string().min(3).max(4000),
        conversationId: z.string().min(1).optional(),
      });
      const input = schema.parse(req.body);
      const orgId = getParam(req.params.orgId);
      const ctx = store.requireOrgPermission(req.session!.sub, orgId, 'core:execute', req.traceId);

      let conversationId = input.conversationId;
      if (conversationId) {
        const exists = store
          .listCoreConversations(req.session!.sub, orgId)
          .some((c) => c.id === conversationId);
        if (!exists) {
          res.status(404).json({ error: 'Conversación no encontrada en esta organización.' });
          return;
        }
      } else {
        const conv = store.createCoreConversation(
          req.session!.sub,
          orgId,
          input.prompt.slice(0, 60)
        );
        conversationId = conv.id;
      }

      const requestRecord = await processCorePrompt({
        store,
        ctx,
        conversationId,
        prompt: input.prompt,
        traceId: req.traceId!,
      });
      res.status(201).json({ request: requestRecord, conversationId });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/core/requests/:requestId/decide', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        decision: z.enum(['approved', 'rejected']),
        decisionNote: z.string().max(500).optional(),
      });
      const input = schema.parse(req.body);
      const orgId = getParam(req.params.orgId);
      const requestId = getParam(req.params.requestId);

      const { request, ctx } = store.updateCoreRequestDecision({
        userId: req.session!.sub,
        organizationId: orgId,
        requestId,
        decision: input.decision,
        decisionNote: input.decisionNote,
        traceId: req.traceId,
      });

      if (input.decision === 'rejected') {
        res.json({ request });
        return;
      }

      const { status, executionResult } = await executeCorePlanActions({
        store,
        ctx,
        request,
        traceId: req.traceId!,
      });
      const finalized = store.finalizeCoreRequestExecution({
        organizationId: orgId,
        requestId,
        status,
        executionResult,
        actor: {
          id: ctx.user.id,
          email: ctx.user.email,
          isPlatformAdmin: ctx.user.isPlatformAdmin,
        },
      });
      res.json({ request: finalized });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- INTEGRACIONES PROGRESIVAS --------------------

  app.get('/api/orgs/:orgId/integrations', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const integrations = store.listIntegrationsForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json({ integrations });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/integrations', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        systemKey: z.string().regex(/^[a-z0-9_-]{2,64}$/, 'Usa letras minúsculas, números, guiones o _'),
        displayName: z.string().min(2).max(100),
        description: z.string().min(3).max(300),
        category: z
          .enum(['business_app', 'automation', 'database', 'devtools', 'ai_provider', 'custom'])
          .default('custom'),
        baseUrl: z.string().max(300).optional(),
        authMode: z.enum(['api_key', 'hmac', 'oauth2_bearer']).default('api_key'),
        secretValue: z.string().max(500).optional(),
        scopes: z.array(z.string()).optional(),
      });
      const input = schema.parse(req.body);
      const integration = store.addCustomIntegration(req.session!.sub, getParam(req.params.orgId), input);
      res.status(201).json({ integration });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/orgs/:orgId/integrations/:systemKey', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const systemKey = z
        .string()
        .regex(/^[a-z0-9_-]{2,64}$/)
        .parse(getParam(req.params.systemKey)) as IntegrationSystemKey;
      const schema = z.object({
        baseUrl: z.string().max(300).optional(),
        secretValue: z.string().max(500).optional(),
        scopes: z.array(z.string()).optional(),
        status: z.enum(['pending', 'disconnected', 'configured', 'connected', 'error', 'disabled']).optional(),
      });
      const input = schema.parse(req.body);
      const integration = store.updateIntegrationConfig(
        req.session!.sub,
        getParam(req.params.orgId),
        systemKey,
        input
      );
      res.json({ integration });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/integrations/:systemKey/sync', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      const systemKey = z
        .string()
        .regex(/^[a-z0-9_-]{2,64}$/)
        .parse(getParam(req.params.systemKey)) as IntegrationSystemKey;
      const ctx = store.requireOrgPermission(req.session!.sub, orgId, 'integrations:execute', req.traceId);
      const integration = await testAndSyncIntegration({
        store,
        ctx,
        systemKey,
        traceId: req.traceId!,
      });
      res.json({ integration });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- MÓDULO N8N Y AUTOMATIZACIONES --------------------

  app.get('/api/orgs/:orgId/n8n/config', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const n8nConfig = store.getN8nConfig(req.session!.sub, getParam(req.params.orgId));
      res.json({ config: n8nConfig });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/orgs/:orgId/n8n/config', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        baseUrl: z.string().max(300).optional(),
        apiKey: z.string().max(500).optional(),
        webhookSecret: z.string().max(500).optional(),
      });
      const input = schema.parse(req.body);
      const n8nConfig = store.updateN8nConfig(req.session!.sub, getParam(req.params.orgId), input);
      res.json({ config: n8nConfig });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/n8n/test', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      const ctx = store.requireOrgPermission(req.session!.sub, orgId, 'integrations:execute', req.traceId);
      const creds = store.getN8nDecryptedCredentials(orgId);
      const probe = await testAndFetchN8nInstance({
        baseUrl: creds.baseUrl,
        apiKey: creds.apiKey,
      });
      const updated = store.recordN8nSyncResult({
        organizationId: orgId,
        actor: {
          id: ctx.user.id,
          email: ctx.user.email,
          isPlatformAdmin: ctx.user.isPlatformAdmin,
        },
        status: probe.status,
        summary: probe.summary,
        error: probe.error,
        workflows: probe.workflows,
        executions: probe.executions,
        traceId: req.traceId!,
      });
      const workflows = store.listN8nWorkflows(req.session!.sub, orgId);
      const executions = store.listN8nExecutions(req.session!.sub, orgId);
      res.json({ config: updated, workflows, executions });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/n8n/workflows', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      const workflows = store.listN8nWorkflows(req.session!.sub, orgId);
      const executions = store.listN8nExecutions(req.session!.sub, orgId);
      res.json({ workflows, executions });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/n8n/workflows', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(140),
        webhookUrl: z.string().max(300).nullable().optional(),
        linkedAgentId: z.string().nullable().optional(),
        linkedIntegrationKey: z.string().nullable().optional(),
        active: z.boolean().optional(),
      });
      const input = schema.parse(req.body);
      const workflow = store.createOrLinkN8nWorkflow(req.session!.sub, getParam(req.params.orgId), input);
      res.status(201).json({ workflow });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/orgs/:orgId/n8n/workflows/:wfId', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      const wfId = getParam(req.params.wfId);
      const schema = z.object({
        active: z.boolean().optional(),
        linkedAgentId: z.string().nullable().optional(),
        linkedIntegrationKey: z.string().nullable().optional(),
        webhookUrl: z.string().max(300).nullable().optional(),
      });
      const input = schema.parse(req.body);
      const existing = store.listN8nWorkflows(req.session!.sub, orgId).find((w) => w.id === wfId);
      if (!existing) {
        res.status(404).json({ error: 'Workflow no encontrado en esta organización.' });
        return;
      }

      if (input.active !== undefined && existing.externalWorkflowId) {
        const creds = store.getN8nDecryptedCredentials(orgId);
        if (!creds.apiKey || !creds.baseUrl) {
          res.status(400).json({ error: 'Configura URL base y API Key de n8n para activar/desactivar workflows remotos.' });
          return;
        }
        const remote = await toggleN8nWorkflowRemote({
          baseUrl: creds.baseUrl,
          apiKey: creds.apiKey,
          externalWorkflowId: existing.externalWorkflowId,
          active: input.active,
        });
        if (!remote.ok) {
          res.status(400).json({ error: remote.error ?? 'Error cambiando estado remoto en n8n.' });
          return;
        }
      }

      const workflow = store.updateN8nWorkflowRecord(req.session!.sub, orgId, wfId, input);
      res.json({ workflow });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/n8n/workflows/:wfId/execute', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      const wfId = getParam(req.params.wfId);
      const ctx = store.requireOrgPermission(req.session!.sub, orgId, 'integrations:execute', req.traceId);
      const wf = store.listN8nWorkflows(req.session!.sub, orgId).find((w) => w.id === wfId);
      if (!wf) {
        res.status(404).json({ error: 'Workflow no encontrado en esta organización.' });
        return;
      }
      if (!wf.webhookUrl) {
        const execution = store.recordN8nExecution({
          organizationId: orgId,
          workflowId: wf.id,
          workflowName: wf.name,
          status: 'error',
          summary: 'El workflow no tiene Webhook URL configurado para ejecución directa.',
          errorMessage: 'Falta Webhook URL en el workflow.',
          actor: { id: ctx.user.id, email: ctx.user.email, isPlatformAdmin: ctx.user.isPlatformAdmin },
          traceId: req.traceId!,
        });
        res.status(400).json({ error: execution.errorMessage, execution });
        return;
      }

      const creds = store.getN8nDecryptedCredentials(orgId);
      const trig = await triggerN8nWebhookUrl({
        webhookUrl: wf.webhookUrl,
        webhookSecret: creds.webhookSecret,
        payload: {
          organizationId: orgId,
          workflowId: wf.id,
          workflowName: wf.name,
          traceId: req.traceId,
          triggeredBy: ctx.user.email,
        },
      });
      const execution = store.recordN8nExecution({
        organizationId: orgId,
        workflowId: wf.id,
        workflowName: wf.name,
        status: trig.ok ? 'success' : 'error',
        summary: trig.summary,
        errorMessage: trig.error,
        actor: { id: ctx.user.id, email: ctx.user.email, isPlatformAdmin: ctx.user.isPlatformAdmin },
        traceId: req.traceId!,
      });
      res.json({ execution });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- MÓDULO REDES SOCIALES (OAUTH2) --------------------

  app.get('/api/orgs/:orgId/social', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const accounts = store.listSocialAccounts(req.session!.sub, getParam(req.params.orgId));
      res.json({ accounts });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/social', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        platformKey: z.string().regex(/^[a-z0-9_-]{2,40}$/),
        displayName: z.string().min(2).max(80),
        oauthAuthorizeUrl: z.string().max(300).optional(),
        scopes: z.array(z.string()).optional(),
        linkedIntegrationKey: z.string().nullable().optional(),
        providerLimitationNote: z.string().max(400).optional(),
      });
      const input = schema.parse(req.body);
      const account = store.addSocialPlatform(req.session!.sub, getParam(req.params.orgId), input);
      res.status(201).json({ account });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/orgs/:orgId/social/:accountId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        accountHandle: z.string().max(120).optional(),
        oauthClientId: z.string().max(200).optional(),
        oauthAuthorizeUrl: z.string().max(300).optional(),
        oauthAccessToken: z.string().max(1000).optional(),
        scopes: z.array(z.string()).optional(),
        linkedIntegrationKey: z.string().nullable().optional(),
        linkedN8nWorkflowId: z.string().nullable().optional(),
        automationEnabled: z.boolean().optional(),
        approvalRequired: z.boolean().optional(),
      });
      const input = schema.parse(req.body);
      const account = store.updateSocialAccount(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.accountId),
        input
      );
      res.json({ account });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/social/:accountId/test', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const account = store.verifySocialAccountStatus(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.accountId),
        req.traceId!
      );
      res.json({ account });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- MÓDULO PROVEEDORES DE IA --------------------

  app.get('/api/orgs/:orgId/ai-providers', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const providers = store.listAiProviders(req.session!.sub, getParam(req.params.orgId));
      res.json({ providers });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/orgs/:orgId/ai-providers/:providerId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const providerId = z
        .enum(['google_gemini', 'openai', 'anthropic', 'openai_compatible', 'local'])
        .parse(getParam(req.params.providerId)) as AiProviderId;
      const schema = z.object({
        baseUrl: z.string().max(300).optional(),
        selectedModel: z.string().min(2).max(120).optional(),
        availableModels: z.array(z.string()).optional(),
        isEnabled: z.boolean().optional(),
        apiKey: z.string().max(500).optional(),
      });
      const input = schema.parse(req.body);
      const provider = store.updateAiProviderConfig(
        req.session!.sub,
        getParam(req.params.orgId),
        providerId,
        input
      );
      res.json({ provider });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/ai-providers/:providerId/default', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const providerId = z
        .enum(['google_gemini', 'openai', 'anthropic', 'openai_compatible', 'local'])
        .parse(getParam(req.params.providerId)) as AiProviderId;
      const provider = store.setDefaultAiProvider(req.session!.sub, getParam(req.params.orgId), providerId);
      res.json({ provider });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/ai-providers/:providerId/test', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      const providerId = z
        .enum(['google_gemini', 'openai', 'anthropic', 'openai_compatible', 'local'])
        .parse(getParam(req.params.providerId)) as AiProviderId;
      const ctx = store.requireOrgPermission(req.session!.sub, orgId, 'agents:manage', req.traceId);
      const internal = store.getAiProviderInternal(orgId, providerId);
      if (!internal) {
        res.status(404).json({ error: 'Proveedor de IA no encontrado.' });
        return;
      }
      const apiKey = store.getAiProviderDecryptedKey(orgId, providerId);
      const probe = await testAiProviderConnection({
        providerId,
        baseUrl: internal.baseUrl,
        apiKey,
      });
      const provider = store.recordAiProviderTestResult({
        organizationId: orgId,
        providerId,
        actor: {
          id: ctx.user.id,
          email: ctx.user.email,
          isPlatformAdmin: ctx.user.isPlatformAdmin,
        },
        status: probe.status,
        summary: probe.summary,
        error: probe.error,
        traceId: req.traceId!,
      });
      res.json({ provider });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- CREDENCIALES ENMASCARADAS --------------------

  app.get('/api/orgs/:orgId/credentials', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const result = store.listMaskedCredentials(req.session!.sub, getParam(req.params.orgId));
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // -------------------- AUDITORÍA Y EXPORTACIÓN --------------------

  app.get('/api/orgs/:orgId/audit', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const logs = store.queryAuditLogs(req.session!.sub, getParam(req.params.orgId), {
        action: typeof req.query.action === 'string' ? req.query.action : undefined,
        status:
          req.query.status === 'success' ||
          req.query.status === 'denied' ||
          req.query.status === 'failure'
            ? req.query.status
            : undefined,
        traceId: typeof req.query.traceId === 'string' ? req.query.traceId : undefined,
      });
      res.json({ logs });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/audit/export', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      const format = req.query.format === 'csv' ? 'csv' : 'json';
      const logs = store.queryAuditLogs(req.session!.sub, orgId, { limit: 300 });
      store.recordAuditExport(req.session!.sub, orgId, format, logs.length);

      if (format === 'csv') {
        const header = 'id,occurredAt,actorLabel,action,resourceType,status,traceId\n';
        const rows = logs
          .map((l) =>
            [l.id, l.occurredAt, l.actorLabel, l.action, l.resourceType, l.status, l.traceId]
              .map((v) => neutralizeCsvCell(v))
              .join(',')
          )
          .join('\n');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="nexora-audit-${orgId}.csv"`);
        res.send('\uFEFF' + header + rows);
        return;
      }

      res.json({ exportedAt: new Date().toISOString(), count: logs.length, logs });
    } catch (err) {
      next(err);
    }
  });

  // -------------------- NEXORA v0.2 · PEDIDOS, ERRORES, ALERTAS, FUENTES Y REPORTES --------------------

  app.get('/api/orgs/:orgId/ops/dashboard', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const orgId = getParam(req.params.orgId);
      const bundle = store.getOpsDashboardForOrg(req.session!.sub, orgId, {
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        includeTest: req.query.includeTest === 'true',
        source: typeof req.query.source === 'string' && req.query.source ? req.query.source : undefined,
      });
      res.json(bundle);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/sources', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const sources = store.listOrderSourcesForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json({ sources });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/sources', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        sourceKey: z.string().min(2).max(80),
        name: z.string().min(2).max(120),
        integrationId: z.string().nullable().optional(),
        integrationKey: z.string().nullable().optional(),
      });
      const input = schema.parse(req.body);
      const source = store.createOrderSourceForOrg(req.session!.sub, getParam(req.params.orgId), input);
      res.status(201).json({ source });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/orgs/:orgId/sources/:sourceId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({ isActive: z.boolean() });
      const { isActive } = schema.parse(req.body);
      const source = store.setOrderSourceActiveForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.sourceId),
        isActive
      );
      res.json({ source });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/integrations-health', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const integrations = store.listIntegrationsHealthForOrg(
        req.session!.sub,
        getParam(req.params.orgId)
      );
      res.json({ integrations });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/integrations-health/:systemKey/health', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        ok: z.boolean(),
        errorMessage: z.string().max(400).nullable().optional(),
      });
      const input = schema.parse(req.body);
      const integration = store.reportIntegrationHealthForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.systemKey),
        input
      );
      res.json({ integration });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/orgs/:orgId/integrations-health/:systemKey/ops', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        isActive: z.boolean().optional(),
        expectedIntervalMinutes: z.number().int().min(1).nullable().optional(),
        config: z.record(z.string(), z.unknown()).optional(),
      });
      const input = schema.parse(req.body);
      const orgId = getParam(req.params.orgId);
      const sysKey = getParam(req.params.systemKey);
      let integration = null;
      if (input.isActive !== undefined) {
        integration = store.setIntegrationActiveForOrg(req.session!.sub, orgId, sysKey, input.isActive);
      }
      if (input.expectedIntervalMinutes !== undefined || input.config !== undefined) {
        integration = store.updateIntegrationOpsSettingsForOrg(req.session!.sub, orgId, sysKey, {
          expectedIntervalMinutes: input.expectedIntervalMinutes,
          config: input.config,
        });
      }
      if (!integration) {
        integration =
          store.listIntegrationsHealthForOrg(req.session!.sub, orgId).find((i) => i.systemKey === sysKey) ?? null;
      }
      res.json({ integration });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/orders', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
      const validStatuses = ['received', 'validated', 'rejected', 'processing', 'processed', 'failed', 'discarded'];
      const result = store.listOrdersForOrg(req.session!.sub, getParam(req.params.orgId), {
        status: statusParam && validStatuses.includes(statusParam) ? (statusParam as never) : undefined,
        source: typeof req.query.source === 'string' && req.query.source ? req.query.source : undefined,
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        includeTest: req.query.includeTest === 'true',
        onlyConflictingDuplicates: req.query.onlyConflictingDuplicates === 'true',
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        offset: req.query.offset ? Number(req.query.offset) : undefined,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/orders/seed-demo', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const result = store.seedDemoOperationsForOrg(req.session!.sub, getParam(req.params.orgId));
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/orders/ingest', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        source: z.string().min(1).max(80),
        externalId: z.string().min(1).max(160),
        payload: z.record(z.string(), z.unknown()),
        normalized: z.record(z.string(), z.unknown()).nullable().optional(),
        runId: z.string().nullable().optional(),
        isTest: z.boolean().optional(),
        autoValidate: z.boolean().optional(),
      });
      const input = schema.parse(req.body);
      const result = store.ingestOrderForOrg(req.session!.sub, getParam(req.params.orgId), input);
      res.status(result.isDuplicate ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/orders/:orderId', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const detail = store.getOrderDetailForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.orderId)
      );
      res.json(detail);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/orders/:orderId/status', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        newStatus: z.enum(['received', 'validated', 'rejected', 'processing', 'processed', 'failed', 'discarded']),
        rejectionCode: z.string().nullable().optional(),
        rejectionReason: z.string().nullable().optional(),
      });
      const input = schema.parse(req.body);
      const order = store.setOrderStatusForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.orderId),
        input
      );
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/orders/:orderId/fail', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        stage: z.string().min(1).max(80),
        errorClass: z.enum(['transient', 'permanent', 'unknown']),
        errorCode: z.string().nullable().optional(),
        errorMessage: z.string().nullable().optional(),
      });
      const input = schema.parse(req.body);
      const failedOrder = store.recordOrderFailureForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        { ...input, orderId: getParam(req.params.orderId) }
      );
      res.status(201).json({ failedOrder });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/errors', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
      const errClassParam = typeof req.query.errorClass === 'string' ? req.query.errorClass : undefined;
      const result = store.listFailedOrdersForOrg(req.session!.sub, getParam(req.params.orgId), {
        status:
          statusParam && ['pending', 'retry_requested', 'retrying', 'resolved', 'abandoned'].includes(statusParam)
            ? (statusParam as never)
            : undefined,
        errorClass:
          errClassParam && ['transient', 'permanent', 'unknown'].includes(errClassParam)
            ? (errClassParam as never)
            : undefined,
        stage: typeof req.query.stage === 'string' && req.query.stage ? req.query.stage : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/errors/:failedId/retry', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const failedOrder = store.requestFailureRetryForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.failedId)
      );
      res.json({ failedOrder });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/errors/bulk-retry', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({ ids: z.array(z.string().min(1)).min(1).max(100) });
      const { ids } = schema.parse(req.body);
      const result = store.requestFailureRetryBulkForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        ids
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/errors/:failedId/resolve', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        resolutionType: z.enum(['manually_processed', 'discarded']),
        note: z.string().min(5).max(500),
      });
      const input = schema.parse(req.body);
      const result = store.resolveFailureManuallyForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.failedId),
        input
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/errors/worker-tick', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({ forceSuccess: z.boolean().default(true) });
      const { forceSuccess } = schema.parse(req.body ?? {});
      const result = store.simulateRetryWorkerTickForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        forceSuccess
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/alerts', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const group = req.query.statusGroup === 'closed' || req.query.statusGroup === 'all'
        ? req.query.statusGroup
        : 'active';
      const sev = typeof req.query.severity === 'string' && ['low', 'medium', 'high', 'critical'].includes(req.query.severity)
        ? (req.query.severity as never)
        : undefined;
      const type = typeof req.query.alertType === 'string' && req.query.alertType ? (req.query.alertType as never) : undefined;
      const result = store.listAlertsForOrg(req.session!.sub, getParam(req.params.orgId), {
        statusGroup: group,
        severity: sev,
        alertType: type,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/alerts/evaluate', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const result = store.evaluateAlertsForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/alerts/:alertId/acknowledge', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({ assignToSelf: z.boolean().default(true) });
      const { assignToSelf } = schema.parse(req.body ?? {});
      const alert = store.acknowledgeAlertForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.alertId),
        assignToSelf
      );
      res.json({ alert });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/alerts/:alertId/resolve', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({ note: z.string().min(5).max(500) });
      const { note } = schema.parse(req.body);
      const alert = store.resolveAlertForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        getParam(req.params.alertId),
        note
      );
      res.json({ alert });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/alert-rules', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const rules = store.listAlertRulesForOrg(req.session!.sub, getParam(req.params.orgId));
      res.json({ rules });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/orgs/:orgId/alert-rules/:alertType', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const alertType = z
        .enum([
          'error_accumulation',
          'integration_inactive',
          'order_stuck',
          'retries_exhausted',
          'repeated_error',
          'connection_problem',
          'duplicate_conflict',
        ])
        .parse(getParam(req.params.alertType));
      const schema = z.object({
        enabled: z.boolean().optional(),
        severity: z.enum(['low', 'medium', 'high', 'critical']).nullable().optional(),
        threshold: z.number().int().min(1).nullable().optional(),
        windowMinutes: z.number().int().min(1).nullable().optional(),
        cooldownMinutes: z.number().int().min(1).nullable().optional(),
        resetToDefault: z.boolean().optional(),
      });
      const input = schema.parse(req.body);
      const rule = store.updateAlertRuleForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        alertType,
        input
      );
      res.json({ rule });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/reports', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const type = z
        .enum([
          'orders_summary',
          'orders_volume',
          'rejections_by_reason',
          'errors_by_integration',
          'retries_by_period',
          'duplicates_by_period',
          'processing_times',
          'activity_by_source',
          'unresolved_failures',
        ])
        .parse(typeof req.query.type === 'string' ? req.query.type : 'orders_summary');
      const report = store.runOpsReportForOrg(req.session!.sub, getParam(req.params.orgId), {
        type,
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        bucket: req.query.bucket === 'hour' ? 'hour' : 'day',
        includeTest: req.query.includeTest === 'true',
      });
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orgs/:orgId/search', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const rawTypes = typeof req.query.types === 'string' ? req.query.types.split(',').filter(Boolean) : undefined;
      const hits = store.globalSearchForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        q,
        rawTypes as never
      );
      res.json({ hits });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/exports/log', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({
        entity: z.string().min(1).max(60),
        rowCount: z.number().int().min(0),
        filters: z.record(z.string(), z.unknown()).optional(),
      });
      const input = schema.parse(req.body);
      store.logDataExport(req.session!.sub, getParam(req.params.orgId), input);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orgs/:orgId/orders/purge-payloads', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schema = z.object({ retentionDays: z.number().int().min(1).max(3650).default(90) });
      const { retentionDays } = schema.parse(req.body ?? {});
      const result = store.purgeOrderPayloadsForOrg(
        req.session!.sub,
        getParam(req.params.orgId),
        retentionDays
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // -------------------- WEBHOOK CALLBACK FIRMADO DE n8n --------------------

  app.post('/api/webhooks/n8n/callback', (req: AuthedRequest, res, next) => {
    try {
      const ts = req.headers['x-nexora-timestamp'] as string | undefined;
      const sig = req.headers['x-nexora-signature'] as string | undefined;
      const schema = z.object({
        organizationId: z.string().min(1),
        runId: z.string().min(1),
        status: z.enum(['completed', 'failed']),
        summary: z.string().min(1).max(2000),
      });
      const body = schema.parse(req.body);
      const n8nConn = store.getIntegrationInternal(body.organizationId, 'n8n');
      const secret = n8nConn?.secretValue || config.n8nSigningSecret;
      const check = verifyWebhookSignature(req.rawBody ?? JSON.stringify(req.body), ts, sig, secret);
      if (!check.valid) {
        res.status(401).json({ error: check.reason ?? 'Firma HMAC inválida' });
        return;
      }
      const run = store.applyN8nCallback({
        ...body,
        traceId: req.traceId,
      });
      res.json({ ok: true, run });
    } catch (err) {
      next(err);
    }
  });

  // Error handler centralizado
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: err.message });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({
        error: 'Datos de entrada inválidos',
        details: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Error interno del servidor';
    res.status(400).json({ error: message });
  });

  // Vite dev middleware o archivos estáticos de producción
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build no encontrado. Ejecuta npm run build.');
      }
    });
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`NEXORA [${config.env}] escuchando en http://0.0.0.0:${config.port}`);
  });
}

createApp().catch((err) => {
  console.error('Error fatal al iniciar NEXORA:', err);
  process.exit(1);
});
