import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveNexoraEnv } from '../server/config/env.ts';
import { executeCorePlanActions, processCorePrompt } from '../server/core/autonomousCore.ts';
import { inspectWorkspaceArchitecture, readWorkspaceFileSafely } from '../server/core/workspaceInspector.ts';
import { ForbiddenError } from '../server/rbac/permissions.ts';
import {
  decryptSecret,
  encryptSecret,
  sanitizeForAudit,
  signWebhookPayload,
  validateExternalHttpUrl,
  verifyWebhookSignature,
} from '../server/security/crypto.ts';
import { NexoraStore } from '../server/store/nexoraStore.ts';

const tempFiles: string[] = [];

function createIsolatedStore(env: 'development' | 'staging' | 'production' = 'development') {
  const prevCwd = process.cwd();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-test-'));
  tempFiles.push(tmpDir);
  process.chdir(tmpDir);
  const store = new NexoraStore(env);
  process.chdir(prevCwd);
  return { store, tmpDir };
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const dir = tempFiles.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('NEXORA Plataforma Multiempresa — Pruebas de Seguridad, RBAC y Auditoría', () => {
  it('separa correctamente los entornos development, staging y production', () => {
    expect(resolveNexoraEnv('development')).toBe('development');
    expect(resolveNexoraEnv('staging')).toBe('staging');
    expect(resolveNexoraEnv('production')).toBe('production');
    expect(resolveNexoraEnv('prod')).toBe('production');
  });

  it('inicializa la plataforma una sola vez y autentica con scrypt', () => {
    const { store } = createIsolatedStore();
    expect(store.isInitialized()).toBe(false);

    const admin = store.bootstrapPlatform({
      fullName: 'Admin Prueba',
      email: 'admin@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Empresa Alpha',
      includeEcosystemTemplates: true,
    });

    expect(store.isInitialized()).toBe(true);
    expect(admin.isPlatformAdmin).toBe(true);

    // Bloqueo de doble inicialización
    expect(() =>
      store.bootstrapPlatform({
        fullName: 'Atacante',
        email: 'hacker@nexora.local',
        password: 'PasswordSegura123!',
        primaryOrgName: 'Otra',
        includeEcosystemTemplates: false,
      })
    ).toThrow(ForbiddenError);

    expect(store.authenticateUser('admin@nexora.local', 'PasswordSegura123!')).not.toBeNull();
    expect(store.authenticateUser('admin@nexora.local', 'incorrecta')).toBeNull();
  });

  it('garantiza aislamiento multiempresa estricto y antiescalación en roles personalizados', () => {
    const { store } = createIsolatedStore();
    const admin = store.bootstrapPlatform({
      fullName: 'Super Admin',
      email: 'root@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Empresa Alpha',
      includeEcosystemTemplates: true,
    });

    const orgs = store.listAllOrganizationsForMaster(admin.id);
    const orgA = orgs.find((o) => o.name === 'Empresa Alpha')!;
    const orgB = orgs.find((o) => o.name === 'Aeropy Operaciones')!;

    // Crear un usuario Miembro únicamente en Empresa Alpha
    const memberAlpha = store.addMemberToOrg(admin.id, orgA.id, {
      email: 'operador@alpha.local',
      fullName: 'Operador Alpha',
      password: 'UserPass123!',
      roleId: 'sys-role-member',
    });

    // El operador de Alpha NO puede consultar datos de Empresa B (Aeropy)
    expect(() => store.listAgentsForOrg(memberAlpha.userId, orgB.id)).toThrow(ForbiddenError);
    expect(() => store.queryAuditLogs(memberAlpha.userId, orgB.id, {})).toThrow(ForbiddenError);

    // El operador de Alpha (rol member) NO tiene audit:read ni roles:manage
    expect(() => store.queryAuditLogs(memberAlpha.userId, orgA.id, {})).toThrow(ForbiddenError);

    // Crear rol personalizado en Empresa Alpha como admin
    const customRole = store.createCustomRole(admin.id, orgA.id, {
      name: 'Operador IA Restringido',
      description: 'Solo ejecuta agentes y consulta dashboard',
      permissions: ['org:read', 'dashboard:read', 'agents:read', 'agents:execute'],
    });
    expect(customRole.isSystem).toBe(false);
    expect(customRole.organizationId).toBe(orgA.id);

    // Aislamiento de rol personalizado: no se puede asignar el rol de Alpha en Empresa B
    expect(() =>
      store.addMemberToOrg(admin.id, orgB.id, {
        email: 'cruzado@beta.local',
        fullName: 'Usuario Cruzado',
        password: 'UserPass123!',
        roleId: customRole.id,
      })
    ).toThrow(ForbiddenError);

    // Crear un Admin de Empresa Alpha e intentar escalar a rol Owner o crear rol con org:billing
    const orgAdmin = store.addMemberToOrg(admin.id, orgA.id, {
      email: 'admin.alpha@alpha.local',
      fullName: 'Admin Alpha',
      password: 'AdminPass123!',
      roleId: 'sys-role-admin',
    });

    expect(() =>
      store.createCustomRole(orgAdmin.userId, orgA.id, {
        name: 'Rol Ilegal Billing',
        description: 'Intento de escalación',
        permissions: ['org:billing'],
      })
    ).toThrow(ForbiddenError);
  });

  it('valida firmas HMAC-SHA256 de webhooks n8n y rechaza payloads alterados o expirados', () => {
    const secret = 'test-hmac-secret-key';
    const body = JSON.stringify({ organizationId: 'org-1', runId: 'run-1', status: 'completed' });
    const nowSec = Math.floor(Date.now() / 1000);
    const sig = signWebhookPayload(body, nowSec, secret);

    expect(verifyWebhookSignature(body, String(nowSec), `sha256=${sig}`, secret).valid).toBe(true);
    expect(
      verifyWebhookSignature(`${body} `, String(nowSec), `sha256=${sig}`, secret).valid
    ).toBe(false);
    expect(
      verifyWebhookSignature(body, String(nowSec - 600), `sha256=${sig}`, secret).valid
    ).toBe(false);
  });

  it('redacta secretos en auditoría y bloquea direcciones internas por SSRF', () => {
    const sanitized = sanitizeForAudit({
      apiKey: 'secret-value-123',
      nested: { authorization: 'Bearer abc.def.ghi', normal: 'ok' },
      note: 'Token AIzaSyExampleSecretValue1234567890 detected',
    });

    expect(sanitized.apiKey).toBe('[REDACTED]');
    expect(sanitized.nested.authorization).toBe('[REDACTED]');
    expect(sanitized.nested.normal).toBe('ok');
    expect(sanitized.note).not.toContain('AIzaSyExampleSecretValue');

    expect(validateExternalHttpUrl('https://api.aeropy.example.com/health').valid).toBe(true);
    expect(validateExternalHttpUrl('http://127.0.0.1:8080/internal').valid).toBe(false);
    expect(validateExternalHttpUrl('http://169.254.169.254/latest/meta-data').valid).toBe(false);
  });

  it('cifra secretos de integraciones en reposo con AES-256-GCM y mantiene estados iniciales honestos', () => {
    const cipher = encryptSecret('super-secret-token-xyz', 'master-test-key');
    expect(cipher.startsWith('enc:v1:')).toBe(true);
    expect(cipher).not.toContain('super-secret-token-xyz');
    expect(decryptSecret(cipher, 'master-test-key')).toBe('super-secret-token-xyz');
    expect(decryptSecret(cipher, 'wrong-key')).toBeNull();

    const { store, tmpDir } = createIsolatedStore();
    const admin = store.bootstrapPlatform({
      fullName: 'Admin Cifrado',
      email: 'cipher@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Org Cifrado',
      includeEcosystemTemplates: false,
    });
    const org = store.listAllOrganizationsForMaster(admin.id)[0];

    const initialIntegrations = store.listIntegrationsForOrg(admin.id, org.id);
    const aeropy = initialIntegrations.find((i) => i.systemKey === 'aeropy')!;
    expect(aeropy.status).toBe('pending');

    const updated = store.updateIntegrationConfig(admin.id, org.id, 'aeropy', {
      baseUrl: 'https://api.aeropy.example.com/health',
      secretValue: 'aeropy_live_secret_987654',
    });
    expect(updated.hasSecretConfigured).toBe(true);
    expect(updated.maskedSecret).toContain('••');
    expect(updated.maskedSecret).not.toContain('aeropy_live_secret_987654');

    const persistedRaw = fs.readFileSync(path.join(tmpDir, '.nexora-data', 'development.json'), 'utf8');
    expect(persistedRaw).not.toContain('aeropy_live_secret_987654');
    expect(persistedRaw).toContain('enc:v1:');
    expect(store.getIntegrationDecryptedSecret(org.id, 'aeropy')).toBe('aeropy_live_secret_987654');
  });

  it('inspecciona la arquitectura real de NEXORA de forma segura y respeta aislamiento del Autonomous Core', async () => {
    const snapshot = inspectWorkspaceArchitecture('development');
    expect(snapshot.filesCount).toBeGreaterThan(10);
    expect(snapshot.apiRoutesCount).toBeGreaterThan(15);
    expect(readWorkspaceFileSafely('.env')).toBeNull();
    expect(readWorkspaceFileSafely('../../etc/passwd')).toBeNull();

    const { store } = createIsolatedStore();
    const admin = store.bootstrapPlatform({
      fullName: 'Root Core',
      email: 'core@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Empresa Core',
      includeEcosystemTemplates: true,
    });
    const orgs = store.listAllOrganizationsForMaster(admin.id);
    const orgA = orgs.find((o) => o.name === 'Empresa Core')!;
    const orgB = orgs.find((o) => o.name === 'Aeropy Operaciones')!;

    const memberA = store.addMemberToOrg(admin.id, orgA.id, {
      email: 'member.a@nexora.local',
      fullName: 'Member A',
      password: 'UserPass123!',
      roleId: 'sys-role-member',
    });

    const ctxA = store.requireOrgPermission(memberA.userId, orgA.id, 'core:execute');
    const conv = store.createCoreConversation(memberA.userId, orgA.id, 'Auditoría técnica');
    const reqRecord = await processCorePrompt({
      store,
      ctx: ctxA,
      conversationId: conv.id,
      prompt: 'Analiza el código y encuentra oportunidades de optimización',
      traceId: 'trace-core-lvl1',
    });

    expect(reqRecord.autonomyLevel).toBe(1);
    expect(reqRecord.status).toBe('completed');
    expect(reqRecord.executionResult.executed).toBe(true);
    expect(reqRecord.executionResult.verification.passed).toBe(true);

    // Aislamiento estricto: memberA no puede consultar historial Core de orgB
    expect(() => store.listCoreRequests(memberA.userId, orgB.id)).toThrow(ForbiddenError);
  });

  it('aplica compuertas de autonomía Nivel 3 y Nivel 4 en Autonomous Core y ejecuta solo tras aprobación válida', async () => {
    const { store } = createIsolatedStore();
    const root = store.bootstrapPlatform({
      fullName: 'Root Master',
      email: 'master@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Holding NEXORA',
      includeEcosystemTemplates: false,
    });
    const org = store.listAllOrganizationsForMaster(root.id)[0];

    const member = store.addMemberToOrg(root.id, org.id, {
      email: 'member@nexora.local',
      fullName: 'Member',
      password: 'UserPass123!',
      roleId: 'sys-role-member',
    });
    const orgAdmin = store.addMemberToOrg(root.id, org.id, {
      email: 'orgadmin@nexora.local',
      fullName: 'Org Admin',
      password: 'AdminPass123!',
      roleId: 'sys-role-admin',
    });

    const memberCtx = store.requireOrgPermission(member.userId, org.id, 'core:execute');
    const conv = store.createCoreConversation(member.userId, org.id, 'Operaciones Core');

    // Nivel 3: crear agente queda pendiente de aprobación
    const agentReq = await processCorePrompt({
      store,
      ctx: memberCtx,
      conversationId: conv.id,
      prompt: 'Crea un nuevo agente llamado "Asistente Logístico"',
      traceId: 'trace-core-lvl3',
    });
    expect(agentReq.autonomyLevel).toBe(3);
    expect(agentReq.status).toBe('awaiting_approval');
    expect(agentReq.executionResult.executed).toBe(false);

    // Member sin permiso core:approve no puede aprobar
    expect(() =>
      store.updateCoreRequestDecision({
        userId: member.userId,
        organizationId: org.id,
        requestId: agentReq.id,
        decision: 'approved',
      })
    ).toThrow(ForbiddenError);

    // Admin de la org sí puede aprobar y se ejecuta la creación real del agente
    const { request: approvedReq, ctx: adminCtx } = store.updateCoreRequestDecision({
      userId: orgAdmin.userId,
      organizationId: org.id,
      requestId: agentReq.id,
      decision: 'approved',
      decisionNote: 'Aprobado para soporte de clientes',
    });
    const execOut = await executeCorePlanActions({
      store,
      ctx: adminCtx,
      request: approvedReq,
      traceId: approvedReq.traceId,
    });
    const finalized = store.finalizeCoreRequestExecution({
      organizationId: org.id,
      requestId: agentReq.id,
      status: execOut.status,
      executionResult: execOut.executionResult,
      actor: { id: adminCtx.user.id, email: adminCtx.user.email, isPlatformAdmin: false },
    });

    expect(finalized.status).toBe('completed');
    expect(store.listAgentsForOrg(root.id, org.id).some((a) => a.name === 'Asistente Logístico')).toBe(true);

    // Nivel 4: crear organización NO puede aprobarse por un admin local (requiere platform_super_admin)
    const orgReq = await processCorePrompt({
      store,
      ctx: adminCtx,
      conversationId: conv.id,
      prompt: 'Crea una nueva organización llamada "Empresa Sur"',
      traceId: 'trace-core-lvl4',
    });
    expect(orgReq.autonomyLevel).toBe(4);
    expect(orgReq.status).toBe('awaiting_approval');

    expect(() =>
      store.updateCoreRequestDecision({
        userId: orgAdmin.userId,
        organizationId: org.id,
        requestId: orgReq.id,
        decision: 'approved',
      })
    ).toThrow(ForbiddenError);

    const { request: rootApproved, ctx: rootCtx } = store.updateCoreRequestDecision({
      userId: root.id,
      organizationId: org.id,
      requestId: orgReq.id,
      decision: 'approved',
    });
    const orgExec = await executeCorePlanActions({
      store,
      ctx: rootCtx,
      request: rootApproved,
      traceId: rootApproved.traceId,
    });
    const orgFinal = store.finalizeCoreRequestExecution({
      organizationId: org.id,
      requestId: orgReq.id,
      status: orgExec.status,
      executionResult: orgExec.executionResult,
      actor: { id: rootCtx.user.id, email: rootCtx.user.email, isPlatformAdmin: true },
    });
    expect(orgFinal.status).toBe('completed');
    expect(store.listAllOrganizationsForMaster(root.id).some((o) => o.name === 'Empresa Sur')).toBe(true);
  });

  it('no marca un despacho HITL como completado si el destino externo no fue verificado', () => {
    const { store } = createIsolatedStore();
    const admin = store.bootstrapPlatform({
      fullName: 'Root HITL',
      email: 'hitl@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Org HITL',
      includeEcosystemTemplates: false,
    });
    const org = store.listAllOrganizationsForMaster(admin.id)[0];
    const agent = store.listAgentsForOrg(admin.id, org.id)[0];

    const run = store.createAgentRunRecord({
      organizationId: org.id,
      agent,
      actorUserId: admin.id,
      actorEmail: admin.email,
      traceId: 'trace-hitl-1',
      inputPrompt: 'Sincronizar pedidos con n8n',
    });
    const { approval } = store.finalizeAgentRun({
      runId: run.id,
      organizationId: org.id,
      status: 'awaiting_approval',
      outputText: 'Propuesta lista',
      errorMessage: null,
      toolCalls: [],
      tokensUsed: 100,
      pendingApprovalAction: {
        requestedAction: 'n8n.sync.orders',
        payload: { targetSystem: 'n8n', workflowPath: '/webhook/orders' },
      },
    });

    const decided = store.decideApproval(admin.id, org.id, approval!.id, 'approved');
    expect(decided.run.status).toBe('running');

    const failedDispatch = store.recordHitlDispatchResult({
      organizationId: org.id,
      runId: run.id,
      approvalId: approval!.id,
      actorEmail: admin.email,
      dispatched: false,
      detail: 'n8n_webhook_base_url no configurada para este ambiente; despacho externo no ejecutado.',
      toolCall: {
        toolName: 'hitl_verified_dispatch',
        args: { targetSystem: 'n8n' },
        resultSummary: 'No configurado',
        requiresApproval: true,
      },
    });
    expect(failedDispatch.status).toBe('failed');
    expect(failedDispatch.errorMessage).toContain('no configurada');
  });

  it('inicializa las 9 integraciones base, permite integraciones personalizadas y bloquea secretos UI en google_gemini', () => {
    const { store } = createIsolatedStore();
    const root = store.bootstrapPlatform({
      fullName: 'Root Integrations',
      email: 'int@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Org Integraciones',
      includeEcosystemTemplates: true,
    });
    const orgs = store.listAllOrganizationsForMaster(root.id);
    const orgA = orgs.find((o) => o.name === 'Org Integraciones')!;
    const orgB = orgs.find((o) => o.name === 'Aeropy Operaciones')!;

    const baseIntegrations = store.listIntegrationsForOrg(root.id, orgA.id);
    const keys = baseIntegrations.map((i) => i.systemKey);
    for (const expectedKey of [
      'aeropy',
      'pizza_smart',
      'autoclipper',
      'n8n',
      'supabase',
      'github',
      'google_gemini',
      'openai',
      'anthropic',
    ]) {
      expect(keys).toContain(expectedKey);
    }

    // Bloquea intento de guardar secreto desde UI para google_gemini
    expect(() =>
      store.updateIntegrationConfig(root.id, orgA.id, 'google_gemini', {
        secretValue: 'AIzaShouldBeRejected',
      })
    ).toThrow(ForbiddenError);

    // Integración personalizada aislada a orgA
    const custom = store.addCustomIntegration(root.id, orgA.id, {
      systemKey: 'crm_hubspot',
      displayName: 'HubSpot CRM',
      description: 'Conector comercial aislado',
      category: 'custom',
      baseUrl: 'https://api.hubapi.com/crm/v3/objects/contacts',
      authMode: 'oauth2_bearer',
      secretValue: 'pat-eu1-secret-12345',
    });
    expect(custom.isCustom).toBe(true);
    expect(custom.hasSecretConfigured).toBe(true);
    expect(custom.maskedSecret).not.toContain('secret-12345');

    const orgBKeys = store.listIntegrationsForOrg(root.id, orgB.id).map((i) => i.systemKey);
    expect(orgBKeys).not.toContain('crm_hubspot');
  });

  it('cifra credenciales de n8n, vincula workflows por organización y aplica SSRF en URLs internas', () => {
    const { store, tmpDir } = createIsolatedStore();
    const root = store.bootstrapPlatform({
      fullName: 'Root n8n',
      email: 'n8n@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Org n8n',
      includeEcosystemTemplates: true,
    });
    const orgs = store.listAllOrganizationsForMaster(root.id);
    const orgA = orgs.find((o) => o.name === 'Org n8n')!;
    const orgB = orgs.find((o) => o.name === 'AutoClipper Studio')!;

    const initialN8n = store.getN8nConfig(root.id, orgA.id);
    expect(initialN8n.status).toBe('pending');
    expect(initialN8n.hasApiKeyConfigured).toBe(false);

    const updatedN8n = store.updateN8nConfig(root.id, orgA.id, {
      baseUrl: 'https://n8n.miempresa.example.com',
      apiKey: 'n8n_api_key_real_998877',
      webhookSecret: 'n8n_hmac_secret_554433',
    });
    expect(updatedN8n.status).toBe('configured');
    expect(updatedN8n.editorUrl).toBe('https://n8n.miempresa.example.com/');
    expect(updatedN8n.maskedApiKey).toContain('••');
    expect(updatedN8n.maskedApiKey).not.toContain('998877');

    const rawFile = fs.readFileSync(path.join(tmpDir, '.nexora-data', 'development.json'), 'utf8');
    expect(rawFile).not.toContain('n8n_api_key_real_998877');
    expect(rawFile).not.toContain('n8n_hmac_secret_554433');

    const wf = store.createOrLinkN8nWorkflow(root.id, orgA.id, {
      name: 'AutoClipper TikTok Dispatch',
      webhookUrl: 'https://n8n.miempresa.example.com/webhook/autoclipper',
      linkedIntegrationKey: 'autoclipper',
      active: true,
    });
    expect(wf.organizationId).toBe(orgA.id);
    expect(store.listN8nWorkflows(root.id, orgB.id)).toHaveLength(0);

    expect(validateExternalHttpUrl('http://127.0.0.1:5678').valid).toBe(false);
    expect(validateExternalHttpUrl('https://n8n.miempresa.example.com').valid).toBe(true);
  });

  it('gestiona redes sociales bajo OAuth2 sin contraseñas ni fugas entre organizaciones', () => {
    const { store, tmpDir } = createIsolatedStore();
    const root = store.bootstrapPlatform({
      fullName: 'Root Social',
      email: 'social@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Org Social',
      includeEcosystemTemplates: true,
    });
    const orgs = store.listAllOrganizationsForMaster(root.id);
    const orgA = orgs.find((o) => o.name === 'Org Social')!;
    const orgB = orgs.find((o) => o.name === 'Pizza Smart Corp')!;

    const initialSocial = store.listSocialAccounts(root.id, orgA.id);
    expect(initialSocial.map((s) => s.platformKey)).toEqual(
      expect.arrayContaining(['tiktok', 'instagram', 'facebook', 'youtube', 'x', 'linkedin'])
    );

    const threads = store.addSocialPlatform(root.id, orgA.id, {
      platformKey: 'threads',
      displayName: 'Threads',
      linkedIntegrationKey: 'autoclipper',
    });
    expect(threads.authMode).toBe('oauth2');
    expect(threads.approvalRequired).toBe(true);

    const updated = store.updateSocialAccount(root.id, orgA.id, threads.id, {
      accountHandle: '@nexora_studio',
      oauthClientId: 'meta-client-id-001',
      oauthAccessToken: 'oauth2_token_threads_secret_abc123',
      automationEnabled: true,
      approvalRequired: true,
    });
    expect(updated.hasOauthTokenConfigured).toBe(true);
    expect(updated.maskedOauthToken).not.toContain('abc123');

    // Nunca se almacenan contraseñas sociales en disco
    const raw = fs.readFileSync(path.join(tmpDir, '.nexora-data', 'development.json'), 'utf8');
    expect(raw).not.toContain('oauth2_token_threads_secret_abc123');
    expect(raw).not.toContain('"password":');

    expect(store.listSocialAccounts(root.id, orgB.id).some((s) => s.platformKey === 'threads')).toBe(
      false
    );
  });

  it('administra proveedores de IA, pausa/activa agentes, enmascara credenciales y reporta estado honesto', () => {
    const { store } = createIsolatedStore();
    const root = store.bootstrapPlatform({
      fullName: 'Root AI',
      email: 'ai@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Org AI',
      includeEcosystemTemplates: false,
    });
    const org = store.listAllOrganizationsForMaster(root.id)[0];

    const providers = store.listAiProviders(root.id, org.id);
    expect(providers.map((p) => p.providerId)).toEqual(
      expect.arrayContaining(['google_gemini', 'openai', 'anthropic', 'openai_compatible', 'local'])
    );

    // Bloquea intento de escribir API key desde UI para google_gemini
    expect(() =>
      store.updateAiProviderConfig(root.id, org.id, 'google_gemini', {
        apiKey: 'AIzaNotAllowedFromUI',
      })
    ).toThrow(ForbiddenError);

    const openai = store.updateAiProviderConfig(root.id, org.id, 'openai', {
      selectedModel: 'gpt-4.1-mini',
      apiKey: 'sk-proj-example-secret-9999',
    });
    expect(openai.hasApiKeyConfigured).toBe(true);
    expect(openai.maskedApiKey).toContain('••');
    expect(openai.maskedApiKey).not.toContain('example-secret');

    const credentials = store.listMaskedCredentials(root.id, org.id);
    expect(credentials.entries.some((e) => e.key === 'openai' && e.configured)).toBe(true);
    expect(JSON.stringify(credentials)).not.toContain('sk-proj-example-secret-9999');

    const agent = store.listAgentsForOrg(root.id, org.id)[0];
    const paused = store.updateAgentForOrg(root.id, org.id, agent.id, { isActive: false });
    expect(paused.isActive).toBe(false);

    const summary = store.getDashboardSummary(root.id, org.id);
    expect(summary.systemStatus.nexora).toBe('connected');
    expect(summary.systemStatus.n8n).toBe('pending');
    expect(summary.metrics.pausedAgents).toBeGreaterThanOrEqual(1);
  });

  it('soporta diagnósticos de n8n y registro controlado de redes sociales y automatizaciones en Autonomous Core', async () => {
    const { store } = createIsolatedStore();
    const root = store.bootstrapPlatform({
      fullName: 'Root Core 2.5',
      email: 'core25@nexora.local',
      password: 'PasswordSegura123!',
      primaryOrgName: 'Org Core 2.5',
      includeEcosystemTemplates: false,
    });
    const org = store.listAllOrganizationsForMaster(root.id)[0];
    const ctx = store.requireOrgPermission(root.id, org.id, 'core:execute');
    const conv = store.createCoreConversation(root.id, org.id, 'Control Center Fase 2.5');

    // Nivel 1: diagnóstico directo de n8n
    const diagReq = await processCorePrompt({
      store,
      ctx,
      conversationId: conv.id,
      prompt: 'Revisa el estado de n8n y por qué está fallando la conexión',
      traceId: 'trace-diag-n8n',
    });
    expect(diagReq.autonomyLevel).toBe(1);
    expect(diagReq.status).toBe('completed');
    expect(diagReq.executionResult.executed).toBe(true);

    // Nivel 3: agregar plataforma social bajo aprobación
    const socialReq = await processCorePrompt({
      store,
      ctx,
      conversationId: conv.id,
      prompt: 'Agrega la red social "Threads" al módulo de redes sociales',
      traceId: 'trace-add-social',
    });
    expect(socialReq.autonomyLevel).toBe(3);
    expect(socialReq.status).toBe('awaiting_approval');

    const { request: approvedSocial, ctx: adminCtx } = store.updateCoreRequestDecision({
      userId: root.id,
      organizationId: org.id,
      requestId: socialReq.id,
      decision: 'approved',
    });
    const execSocial = await executeCorePlanActions({
      store,
      ctx: adminCtx,
      request: approvedSocial,
      traceId: approvedSocial.traceId,
    });
    const finalSocial = store.finalizeCoreRequestExecution({
      organizationId: org.id,
      requestId: socialReq.id,
      status: execSocial.status,
      executionResult: execSocial.executionResult,
      actor: { id: adminCtx.user.id, email: adminCtx.user.email, isPlatformAdmin: true },
    });
    expect(finalSocial.status).toBe('completed');
    expect(
      store.listSocialAccounts(root.id, org.id).some((s) => s.displayName.toLowerCase().includes('threads'))
    ).toBe(true);
  });
});

