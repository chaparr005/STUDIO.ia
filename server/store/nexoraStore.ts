import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActorType,
  AgentApprovalRecord,
  AgentRunRecord,
  AgentToolCallLog,
  AiAgentRecord,
  AiProviderConfigView,
  AiProviderId,
  AlertRecord,
  AlertRuleRecord,
  AlertSeverity,
  AlertType,
  AuditLogRecord,
  AuditStatus,
  AuthenticatedSessionInfo,
  BulkRetryResult,
  CoreApprovalState,
  CoreConversationRecord,
  CoreExecutionResult,
  CoreRequestRecord,
  DuplicateAttemptRecord,
  ErrorClass,
  FailedAttemptRecord,
  FailedOrderRecord,
  FailedStatus,
  GlobalSearchEntityType,
  GlobalSearchHit,
  HealthStatus,
  IntegrationCategory,
  IntegrationConnectionView,
  IntegrationHealthView,
  IntegrationStatus,
  IntegrationSystemKey,
  MemberStatus,
  MfaStatusView,
  N8nExecutionRecord,
  N8nInstanceConfigView,
  N8nWorkflowRecord,
  NexoraEnv,
  OpsDashboardSummary,
  OrderRecord,
  OrderSourceRecord,
  OrderStatus,
  OrdersTimeseriesPoint,
  OrderTimelineEvent,
  OrderWithContext,
  OrganizationMemberView,
  OrganizationRecord,
  OrgPlan,
  OrgStatus,
  PermissionCode,
  PlatformOverviewRow,
  RejectionByReasonRow,
  RoleRecord,
  SocialAccountView,
  SocialPlatformKey,
  ValidationResultPayload,
} from '../../src/shared/nexoraTypes.ts';
import { getServerConfig } from '../config/env.ts';
import { computeN8nEditorUrl } from '../integrations/n8nClient.ts';
import {
  assertCanAssignRole,
  assertCanManageCustomRolePermissions,
  ForbiddenError,
  SYSTEM_BASE_ROLES,
} from '../rbac/permissions.ts';
import {
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  hashPassword,
  maskSecretValue,
  sanitizeForAudit,
  verifyPassword,
  verifyTotpCode,
} from '../security/crypto.ts';
import * as opsEngine from './ordersOpsEngine.ts';

interface StoredUser {
  id: string;
  email: string;
  fullName: string;
  passwordHash: string;
  isPlatformAdmin: boolean;
  mfaSecret?: string | null;
  mfaEnrolled?: boolean;
  createdAt: string;
}

interface StoredMembership {
  id: string;
  organizationId: string;
  userId: string;
  roleId: string;
  status: MemberStatus;
  invitedBy?: string | null;
  invitedAt?: string | null;
  invitationExpiresAt?: string | null;
  acceptedAt?: string | null;
  createdAt: string;
}

interface StoredIntegration {
  id: string;
  organizationId: string;
  systemKey: IntegrationSystemKey;
  displayName: string;
  description: string;
  category?: IntegrationCategory;
  isCustom?: boolean;
  baseUrl: string;
  authMode: 'api_key' | 'hmac' | 'oauth2_bearer';
  secretValue: string | null;
  scopes: string[];
  status: IntegrationStatus;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
  lastError?: string | null;
  expectedIntervalMinutes?: number | null;
  healthStatus?: HealthStatus;
  lastActivityAt?: string | null;
  lastReceivedAt?: string | null;
  lastErrorAt?: string | null;
  consecutiveErrors?: number;
  isActive?: boolean;
  config?: Record<string, unknown>;
  secretRotatedAt?: string | null;
}

interface StoredN8nConfig {
  organizationId: string;
  baseUrl: string;
  encryptedApiKey: string | null;
  encryptedWebhookSecret: string | null;
  status: IntegrationStatus;
  lastCheckedAt: string | null;
  lastCheckSummary: string | null;
  lastError: string | null;
}

interface StoredSocialAccount {
  id: string;
  organizationId: string;
  platformKey: SocialPlatformKey;
  displayName: string;
  accountHandle: string;
  oauthClientId: string;
  oauthAuthorizeUrl: string;
  encryptedOauthToken: string | null;
  scopes: string[];
  status: IntegrationStatus;
  linkedIntegrationKey: string | null;
  linkedN8nWorkflowId: string | null;
  automationEnabled: boolean;
  approvalRequired: boolean;
  providerLimitationNote: string;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

interface StoredAiProviderConfig {
  id: string;
  organizationId: string;
  providerId: AiProviderId;
  displayName: string;
  baseUrl: string;
  selectedModel: string;
  availableModels: string[];
  isDefault: boolean;
  isEnabled: boolean;
  usesServerEnvKey: boolean;
  encryptedApiKey: string | null;
  status: IntegrationStatus;
  lastCheckedAt: string | null;
  lastCheckSummary: string | null;
  lastError: string | null;
  capabilitiesNote: string;
}

interface PersistedDatabase {
  initialized: boolean;
  environment: NexoraEnv;
  users: StoredUser[];
  organizations: OrganizationRecord[];
  customRoles: RoleRecord[];
  memberships: StoredMembership[];
  agents: AiAgentRecord[];
  agentRuns: AgentRunRecord[];
  approvals: AgentApprovalRecord[];
  integrations: StoredIntegration[];
  n8nConfigs: StoredN8nConfig[];
  n8nWorkflows: N8nWorkflowRecord[];
  n8nExecutions: N8nExecutionRecord[];
  socialAccounts: StoredSocialAccount[];
  aiProviderConfigs: StoredAiProviderConfig[];
  auditLogs: AuditLogRecord[];
  coreConversations: CoreConversationRecord[];
  coreRequests: CoreRequestRecord[];
  orderSources: OrderSourceRecord[];
  orders: OrderRecord[];
  duplicateAttempts: DuplicateAttemptRecord[];
  failedOrders: FailedOrderRecord[];
  failedOrderAttempts: FailedAttemptRecord[];
  alerts: AlertRecord[];
  alertRules: AlertRuleRecord[];
}

export interface OrgAuthContext {
  user: StoredUser;
  organization: OrganizationRecord;
  membership: StoredMembership | null;
  role: RoleRecord;
  permissions: Set<PermissionCode>;
  isMasterControlAccess: boolean;
}

function inferIntegrationCategory(systemKey: string): IntegrationCategory {
  if (systemKey === 'n8n') return 'automation';
  if (systemKey === 'supabase') return 'database';
  if (systemKey === 'github') return 'devtools';
  if (systemKey === 'google_gemini' || systemKey === 'openai' || systemKey === 'anthropic') {
    return 'ai_provider';
  }
  if (systemKey === 'aeropy' || systemKey === 'pizza_smart' || systemKey === 'autoclipper') {
    return 'business_app';
  }
  return 'custom';
}

function defaultIntegrationsForOrg(orgId: string): StoredIntegration[] {
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const supabaseConfigured = Boolean(process.env.SUPABASE_URL?.trim());
  return [
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'aeropy',
      displayName: 'Aeropy',
      description: 'Sistema independiente de logística y operaciones aéreas integrado vía API autorizada.',
      category: 'business_app',
      isCustom: false,
      baseUrl: process.env.AEROPY_API_URL || '',
      authMode: 'oauth2_bearer',
      secretValue: null,
      scopes: ['aeropy:read', 'aeropy:dispatch'],
      status: process.env.AEROPY_API_URL ? 'configured' : 'pending',
      lastSyncAt: null,
      lastSyncSummary: 'Pendiente de configurar endpoint autorizado y credencial.',
      lastError: null,
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'pizza_smart',
      displayName: 'Pizza Smart',
      description: 'Sistema independiente de pedidos, sucursales y cocina conectado por API autorizada.',
      category: 'business_app',
      isCustom: false,
      baseUrl: process.env.PIZZA_SMART_API_URL || '',
      authMode: 'api_key',
      secretValue: null,
      scopes: ['orders:read', 'kitchen:status'],
      status: process.env.PIZZA_SMART_API_URL ? 'configured' : 'pending',
      lastSyncAt: null,
      lastSyncSummary: 'Pendiente de configurar endpoint autorizado y credencial.',
      lastError: null,
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'autoclipper',
      displayName: 'AutoClipper',
      description: 'Sistema independiente de producción y distribución audiovisual automatizada.',
      category: 'business_app',
      isCustom: false,
      baseUrl: process.env.AUTOCLIPPER_API_URL || '',
      authMode: 'oauth2_bearer',
      secretValue: null,
      scopes: ['clips:read', 'pipelines:trigger'],
      status: process.env.AUTOCLIPPER_API_URL ? 'configured' : 'pending',
      lastSyncAt: null,
      lastSyncSummary: 'Pendiente de configurar endpoint autorizado (publicaciones bajo HITL).',
      lastError: null,
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'n8n',
      displayName: 'n8n Orquestación',
      description: 'Motor de flujos de trabajo multi-paso, API REST v1 y webhooks firmados HMAC-SHA256.',
      category: 'automation',
      isCustom: false,
      baseUrl: process.env.N8N_WEBHOOK_BASE_URL || '',
      authMode: 'hmac',
      secretValue: null,
      scopes: ['workflows:read', 'workflows:trigger', 'callbacks:receive'],
      status: process.env.N8N_WEBHOOK_BASE_URL ? 'configured' : 'pending',
      lastSyncAt: null,
      lastSyncSummary: 'Pendiente de configurar instancia y API Key en el módulo n8n.',
      lastError: null,
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'supabase',
      displayName: 'Supabase',
      description: 'Base de datos PostgreSQL multiempresa con RLS y autenticación administrada.',
      category: 'database',
      isCustom: false,
      baseUrl: process.env.SUPABASE_URL || '',
      authMode: 'api_key',
      secretValue: null,
      scopes: ['postgres:rls', 'auth:verify'],
      status: supabaseConfigured ? 'configured' : 'pending',
      lastSyncAt: null,
      lastSyncSummary: supabaseConfigured
        ? 'SUPABASE_URL detectada en servidor; ejecuta prueba para verificar conectividad.'
        : 'Pendiente de configurar SUPABASE_URL y claves de servicio.',
      lastError: null,
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'github',
      displayName: 'GitHub',
      description: 'Repositorio privado chaparr005/NEXORA para evolución de código, ramas y auditoría.',
      category: 'devtools',
      isCustom: false,
      baseUrl: 'https://api.github.com',
      authMode: 'oauth2_bearer',
      secretValue: null,
      scopes: ['repo', 'read:org'],
      status: 'pending',
      lastSyncAt: null,
      lastSyncSummary: 'Pendiente de configurar Personal Access Token autorizado.',
      lastError: null,
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'google_gemini',
      displayName: 'Google Gemini',
      description: 'Proveedor principal de modelos Gemini gestionado mediante GEMINI_API_KEY en el servidor.',
      category: 'ai_provider',
      isCustom: false,
      baseUrl: 'https://generativelanguage.googleapis.com',
      authMode: 'api_key',
      secretValue: null,
      scopes: ['models:generateContent'],
      status: geminiConfigured ? 'configured' : 'pending',
      lastSyncAt: null,
      lastSyncSummary: geminiConfigured
        ? 'GEMINI_API_KEY detectada en entorno del servidor.'
        : 'Pendiente de configurar GEMINI_API_KEY en Settings > Secrets.',
      lastError: null,
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'openai',
      displayName: 'OpenAI',
      description: 'Conector opcional para modelos GPT mediante API Key cifrada por organización.',
      category: 'ai_provider',
      isCustom: false,
      baseUrl: 'https://api.openai.com/v1',
      authMode: 'oauth2_bearer',
      secretValue: null,
      scopes: ['chat:completions', 'models:read'],
      status: 'pending',
      lastSyncAt: null,
      lastSyncSummary: 'Pendiente de configurar API Key de OpenAI.',
      lastError: null,
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      systemKey: 'anthropic',
      displayName: 'Anthropic',
      description: 'Conector opcional para modelos Claude mediante API Key cifrada por organización.',
      category: 'ai_provider',
      isCustom: false,
      baseUrl: 'https://api.anthropic.com/v1',
      authMode: 'api_key',
      secretValue: null,
      scopes: ['messages:create', 'models:read'],
      status: 'pending',
      lastSyncAt: null,
      lastSyncSummary: 'Pendiente de configurar API Key de Anthropic.',
      lastError: null,
    },
  ];
}

function defaultN8nConfigForOrg(orgId: string): StoredN8nConfig {
  const envUrl = process.env.N8N_WEBHOOK_BASE_URL?.trim() || '';
  return {
    organizationId: orgId,
    baseUrl: envUrl,
    encryptedApiKey: null,
    encryptedWebhookSecret: null,
    status: envUrl ? 'configured' : 'pending',
    lastCheckedAt: null,
    lastCheckSummary: envUrl
      ? 'URL base tomada de N8N_WEBHOOK_BASE_URL; agrega API Key para sincronizar workflows.'
      : 'No conectado. Configura la URL base de n8n y su API Key.',
    lastError: null,
  };
}

function defaultSocialAccountsForOrg(orgId: string): StoredSocialAccount[] {
  const now = new Date().toISOString();
  const basePlatforms: Array<{
    platformKey: SocialPlatformKey;
    displayName: string;
    oauthAuthorizeUrl: string;
    scopes: string[];
    linkedIntegrationKey: string | null;
    providerLimitationNote: string;
  }> = [
    {
      platformKey: 'tiktok',
      displayName: 'TikTok',
      oauthAuthorizeUrl: 'https://www.tiktok.com/v2/auth/authorize/',
      scopes: ['user.info.basic', 'video.upload', 'video.publish'],
      linkedIntegrationKey: 'autoclipper',
      providerLimitationNote:
        'Requiere aplicación aprobada en TikTok Content Posting API (OAuth2 PKCE) para publicación directa.',
    },
    {
      platformKey: 'instagram',
      displayName: 'Instagram',
      oauthAuthorizeUrl: 'https://www.facebook.com/v21.0/dialog/oauth',
      scopes: ['instagram_basic', 'instagram_content_publish', 'pages_show_list'],
      linkedIntegrationKey: 'autoclipper',
      providerLimitationNote:
        'Solo cuentas Business/Creator vinculadas a Meta Graph API con token OAuth2 válido.',
    },
    {
      platformKey: 'facebook',
      displayName: 'Facebook',
      oauthAuthorizeUrl: 'https://www.facebook.com/v21.0/dialog/oauth',
      scopes: ['pages_manage_posts', 'pages_read_engagement'],
      linkedIntegrationKey: null,
      providerLimitationNote:
        'Requiere permisos Meta Pages aprobados en App Review para publicar en páginas.',
    },
    {
      platformKey: 'youtube',
      displayName: 'YouTube',
      oauthAuthorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      scopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'],
      linkedIntegrationKey: 'autoclipper',
      providerLimitationNote:
        'YouTube Data API v3 aplica cuota diaria de subida y auditoría OAuth para videos públicos.',
    },
    {
      platformKey: 'x',
      displayName: 'X (Twitter)',
      oauthAuthorizeUrl: 'https://twitter.com/i/oauth2/authorize',
      scopes: ['tweet.read', 'tweet.write', 'users.read', 'offline.access'],
      linkedIntegrationKey: null,
      providerLimitationNote:
        'Requiere plan X API con permiso de escritura OAuth2 User Context y límites de tasa por ventana.',
    },
    {
      platformKey: 'linkedin',
      displayName: 'LinkedIn',
      oauthAuthorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
      scopes: ['openid', 'profile', 'w_member_social'],
      linkedIntegrationKey: null,
      providerLimitationNote:
        'Publicación de empresa requiere producto Community Management API aprobado en LinkedIn.',
    },
  ];

  return basePlatforms.map((p) => ({
    id: crypto.randomUUID(),
    organizationId: orgId,
    platformKey: p.platformKey,
    displayName: p.displayName,
    accountHandle: '',
    oauthClientId: '',
    oauthAuthorizeUrl: p.oauthAuthorizeUrl,
    encryptedOauthToken: null,
    scopes: p.scopes,
    status: 'pending',
    linkedIntegrationKey: p.linkedIntegrationKey,
    linkedN8nWorkflowId: null,
    automationEnabled: false,
    approvalRequired: true,
    providerLimitationNote: p.providerLimitationNote,
    lastCheckedAt: null,
    lastError: null,
    createdAt: now,
  }));
}

function defaultAiProvidersForOrg(orgId: string): StoredAiProviderConfig[] {
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  return [
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      providerId: 'google_gemini',
      displayName: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      selectedModel: 'gemini-4-hydrogen',
      availableModels: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      isDefault: true,
      isEnabled: true,
      usesServerEnvKey: true,
      encryptedApiKey: null,
      status: geminiConfigured ? 'configured' : 'pending',
      lastCheckedAt: null,
      lastCheckSummary: geminiConfigured
        ? 'GEMINI_API_KEY presente en el servidor; ejecuta prueba para verificar.'
        : 'Pendiente: configura GEMINI_API_KEY en Settings > Secrets.',
      lastError: null,
      capabilitiesNote:
        'Clave administrada exclusivamente por variable de entorno GEMINI_API_KEY del servidor.',
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      providerId: 'openai',
      displayName: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      selectedModel: 'gpt-4o-mini',
      availableModels: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
      isDefault: false,
      isEnabled: false,
      usesServerEnvKey: false,
      encryptedApiKey: null,
      status: 'pending',
      lastCheckedAt: null,
      lastCheckSummary: 'Pendiente de configurar API Key cifrada.',
      lastError: null,
      capabilitiesNote: 'Compatible con /v1/models y /v1/chat/completions.',
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      providerId: 'anthropic',
      displayName: 'Anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      selectedModel: 'claude-3-7-sonnet-latest',
      availableModels: ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
      isDefault: false,
      isEnabled: false,
      usesServerEnvKey: false,
      encryptedApiKey: null,
      status: 'pending',
      lastCheckedAt: null,
      lastCheckSummary: 'Pendiente de configurar API Key cifrada.',
      lastError: null,
      capabilitiesNote: 'Compatible con /v1/models y /v1/messages.',
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      providerId: 'openai_compatible',
      displayName: 'OpenAI-Compatible API',
      baseUrl: '',
      selectedModel: 'custom-model',
      availableModels: ['custom-model'],
      isDefault: false,
      isEnabled: false,
      usesServerEnvKey: false,
      encryptedApiKey: null,
      status: 'pending',
      lastCheckedAt: null,
      lastCheckSummary: 'Pendiente de configurar URL HTTPS compatible con OpenAI.',
      lastError: null,
      capabilitiesNote: 'Ideal para Groq, OpenRouter, Together, DeepSeek o gateways propios.',
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      providerId: 'local',
      displayName: 'Endpoint Remoto / Túnel Local',
      baseUrl: '',
      selectedModel: 'llama3.3',
      availableModels: ['llama3.3', 'qwen2.5'],
      isDefault: false,
      isEnabled: false,
      usesServerEnvKey: false,
      encryptedApiKey: null,
      status: 'pending',
      lastCheckedAt: null,
      lastCheckSummary: 'Requiere URL HTTPS pública o túnel seguro (loopback bloqueado por SSRF).',
      lastError: null,
      capabilitiesNote: 'Protegido por política anti-SSRF en servidor.',
    },
  ];
}

export class NexoraStore {
  private readonly filePath: string;
  private readonly env: NexoraEnv;
  private readonly encryptionKey: string;
  private db: PersistedDatabase;

  constructor(envOverride?: NexoraEnv) {
    const cfg = getServerConfig(envOverride);
    this.env = cfg.env;
    this.filePath = cfg.dataFilePath;
    this.encryptionKey = cfg.encryptionKey;
    this.db = this.loadFromDisk();
  }

  private loadFromDisk(): PersistedDatabase {
    let db: PersistedDatabase;
    if (fs.existsSync(this.filePath)) {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
      db = {
        initialized: Boolean(parsed.initialized),
        environment: parsed.environment ?? this.env,
        users: parsed.users ?? [],
        organizations: parsed.organizations ?? [],
        customRoles: parsed.customRoles ?? [],
        memberships: parsed.memberships ?? [],
        agents: parsed.agents ?? [],
        agentRuns: parsed.agentRuns ?? [],
        approvals: parsed.approvals ?? [],
        integrations: parsed.integrations ?? [],
        n8nConfigs: parsed.n8nConfigs ?? [],
        n8nWorkflows: parsed.n8nWorkflows ?? [],
        n8nExecutions: parsed.n8nExecutions ?? [],
        socialAccounts: parsed.socialAccounts ?? [],
        aiProviderConfigs: parsed.aiProviderConfigs ?? [],
        auditLogs: parsed.auditLogs ?? [],
        coreConversations: parsed.coreConversations ?? [],
        coreRequests: parsed.coreRequests ?? [],
        orderSources: parsed.orderSources ?? [],
        orders: parsed.orders ?? [],
        duplicateAttempts: parsed.duplicateAttempts ?? [],
        failedOrders: parsed.failedOrders ?? [],
        failedOrderAttempts: parsed.failedOrderAttempts ?? [],
        alerts: parsed.alerts ?? [],
        alertRules: parsed.alertRules ?? [],
      };
    } else {
      db = {
        initialized: false,
        environment: this.env,
        users: [],
        organizations: [],
        customRoles: [],
        memberships: [],
        agents: [],
        agentRuns: [],
        approvals: [],
        integrations: [],
        n8nConfigs: [],
        n8nWorkflows: [],
        n8nExecutions: [],
        socialAccounts: [],
        aiProviderConfigs: [],
        auditLogs: [],
        coreConversations: [],
        coreRequests: [],
        orderSources: [],
        orders: [],
        duplicateAttempts: [],
        failedOrders: [],
        failedOrderAttempts: [],
        alerts: [],
        alertRules: [],
      };
    }
    this.db = db;
    for (const org of db.organizations) {
      this.ensureOrgControlCenterDefaults(org.id);
    }
    return db;
  }

  private ensureOrgControlCenterDefaults(orgId: string): void {
    const existingKeys = new Set(
      this.db.integrations.filter((i) => i.organizationId === orgId).map((i) => i.systemKey)
    );
    for (const def of defaultIntegrationsForOrg(orgId)) {
      if (!existingKeys.has(def.systemKey)) {
        this.db.integrations.push(def);
      }
    }
    if (!this.db.n8nConfigs.some((n) => n.organizationId === orgId)) {
      this.db.n8nConfigs.push(defaultN8nConfigForOrg(orgId));
    }
    const existingSocials = new Set(
      this.db.socialAccounts.filter((s) => s.organizationId === orgId).map((s) => s.platformKey)
    );
    for (const social of defaultSocialAccountsForOrg(orgId)) {
      if (!existingSocials.has(social.platformKey)) {
        this.db.socialAccounts.push(social);
      }
    }
    const existingProviders = new Set(
      this.db.aiProviderConfigs.filter((p) => p.organizationId === orgId).map((p) => p.providerId)
    );
    for (const provider of defaultAiProvidersForOrg(orgId)) {
      if (!existingProviders.has(provider.providerId)) {
        this.db.aiProviderConfigs.push(provider);
      }
    }
    opsEngine.ensureV02OrgDefaults(this.db, orgId);
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.db, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getEnvironment(): NexoraEnv {
    return this.env;
  }

  isInitialized(): boolean {
    return this.db.initialized && this.db.users.some((u) => u.isPlatformAdmin);
  }

  private appendAudit(params: {
    organizationId: string | null;
    actorType: ActorType;
    actorId: string;
    actorLabel: string;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    status?: AuditStatus;
    traceId?: string;
    beforeState?: Record<string, unknown> | null;
    afterState?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
  }): AuditLogRecord {
    const org = params.organizationId
      ? this.db.organizations.find((o) => o.id === params.organizationId) ?? null
      : null;

    const entry: AuditLogRecord = {
      id: crypto.randomUUID(),
      occurredAt: new Date().toISOString(),
      organizationId: params.organizationId,
      organizationName: org ? org.name : null,
      actorType: params.actorType,
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? null,
      status: params.status ?? 'success',
      traceId: params.traceId ?? crypto.randomUUID(),
      beforeState: params.beforeState ? sanitizeForAudit(params.beforeState) : null,
      afterState: params.afterState ? sanitizeForAudit(params.afterState) : null,
      metadata: sanitizeForAudit(params.metadata ?? {}),
    };

    this.db.auditLogs.unshift(entry);
    return entry;
  }

  bootstrapPlatform(input: {
    fullName: string;
    email: string;
    password: string;
    primaryOrgName: string;
    includeEcosystemTemplates: boolean;
  }): StoredUser {
    if (this.isInitialized()) {
      throw new ForbiddenError('La plataforma ya fue inicializada. Inicia sesión con tu cuenta.');
    }

    const now = new Date().toISOString();
    const adminUser: StoredUser = {
      id: crypto.randomUUID(),
      email: input.email.trim().toLowerCase(),
      fullName: input.fullName.trim(),
      passwordHash: hashPassword(input.password),
      isPlatformAdmin: true,
      createdAt: now,
    };
    this.db.users.push(adminUser);

    const primaryOrg = this.createOrganizationInternal({
      name: input.primaryOrgName.trim(),
      plan: 'enterprise',
      ownerUserId: adminUser.id,
    });

    // Rol personalizado de ejemplo para demostrar RBAC flexible por empresa
    const analystRole: RoleRecord = {
      id: crypto.randomUUID(),
      organizationId: primaryOrg.id,
      slug: 'operador-ia',
      name: 'Operador IA',
      description: 'Rol personalizado para operar agentes de IA e integraciones sin modificar RBAC.',
      isSystem: false,
      rank: 55,
      permissions: [
        'org:read',
        'dashboard:read',
        'agents:read',
        'agents:execute',
        'integrations:read',
        'integrations:execute',
      ],
      createdAt: now,
    };
    this.db.customRoles.push(analystRole);

    // Agentes base de demostración real
    this.db.agents.push(
      {
        id: crypto.randomUUID(),
        organizationId: primaryOrg.id,
        name: 'Nexora Copiloto Ejecutivo',
        description: 'Analiza métricas operativas, auditoría reciente e integraciones de la organización.',
        agentType: 'conversational',
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        systemPrompt:
          'Eres el copiloto empresarial de NEXORA. Responde en español con precisión ejecutiva usando únicamente los datos autorizados de la organización activa.',
        allowedTools: ['get_org_summary', 'list_integrations', 'get_recent_audit'],
        n8nWorkflowPath: null,
        requiresApproval: false,
        isActive: true,
        createdAt: now,
      },
      {
        id: crypto.randomUUID(),
        organizationId: primaryOrg.id,
        name: 'Orquestador Operativo HITL',
        description: 'Propone acciones hacia Aeropy, Pizza Smart o AutoClipper vía n8n con aprobación humana previa.',
        agentType: 'hitl_supervised',
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        systemPrompt:
          'Eres un agente operativo supervisado de NEXORA. Cuando el usuario solicite ejecutar cambios o sincronizaciones externas, evalúa el impacto y solicita aprobación HITL antes de despachar a n8n.',
        allowedTools: ['get_org_summary', 'list_integrations', 'propose_integration_action'],
        n8nWorkflowPath: '/webhook/nexora-ops-dispatch',
        requiresApproval: true,
        isActive: true,
        createdAt: now,
      }
    );

    if (input.includeEcosystemTemplates) {
      const ecosystemOrgs = [
        { name: 'Aeropy Operaciones', plan: 'growth' as OrgPlan },
        { name: 'Pizza Smart Corp', plan: 'growth' as OrgPlan },
        { name: 'AutoClipper Studio', plan: 'starter' as OrgPlan },
      ];
      for (const eco of ecosystemOrgs) {
        const ecoOrg = this.createOrganizationInternal({
          name: eco.name,
          plan: eco.plan,
          ownerUserId: adminUser.id,
        });
        this.db.agents.push({
          id: crypto.randomUUID(),
          organizationId: ecoOrg.id,
          name: `Agente ${eco.name}`,
          description: `Asistente aislado bajo RLS para la organización ${eco.name}.`,
          agentType: 'operational',
          provider: 'gemini',
          model: 'gemini-4-hydrogen',
          systemPrompt: `Eres el agente dedicado de ${eco.name} dentro de NEXORA. Nunca menciones ni accedas a datos de otras empresas.`,
          allowedTools: ['get_org_summary', 'list_integrations'],
          n8nWorkflowPath: `/webhook/${ecoOrg.slug}-sync`,
          requiresApproval: false,
          isActive: true,
          createdAt: now,
        });
      }
      // Sembrar dataset operativo realista FICT-SHOP en la organización principal
      opsEngine.seedDemoOperationsForOrg(
        this.db,
        primaryOrg.id,
        { id: adminUser.id, email: adminUser.email },
        this.appendAudit.bind(this)
      );
    }

    this.db.initialized = true;
    this.appendAudit({
      organizationId: primaryOrg.id,
      actorType: 'platform_admin',
      actorId: adminUser.id,
      actorLabel: adminUser.email,
      action: 'platform.initialized',
      resourceType: 'platform',
      resourceId: primaryOrg.id,
      afterState: {
        environment: this.env,
        primaryOrg: primaryOrg.name,
        organizationsCount: this.db.organizations.length,
      },
    });
    this.persist();
    return adminUser;
  }

  private createOrganizationInternal(params: {
    name: string;
    plan: OrgPlan;
    ownerUserId: string;
    timezone?: string;
    isTest?: boolean;
  }): OrganizationRecord {
    const now = new Date().toISOString();
    const tz = params.timezone?.trim() || 'UTC';
    if (!opsEngine.validateIanaTimezone(tz)) {
      throw new Error(`Zona horaria IANA inválida: "${tz}".`);
    }
    const baseSlug = params.name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const slug = `${baseSlug || 'org'}-${crypto.randomBytes(2).toString('hex')}`;

    const tokenLimits: Record<OrgPlan, number> = {
      starter: 500_000,
      growth: 2_500_000,
      enterprise: 10_000_000,
    };

    const org: OrganizationRecord = {
      id: crypto.randomUUID(),
      slug,
      name: params.name,
      plan: params.plan,
      status: 'active',
      monthlyTokenLimit: tokenLimits[params.plan],
      tokensUsedThisMonth: 0,
      isTest: Boolean(params.isTest),
      timezone: tz,
      settings: {},
      suspendedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db.organizations.push(org);

    const ownerRole = SYSTEM_BASE_ROLES.find((r) => r.slug === 'owner')!;
    this.db.memberships.push({
      id: crypto.randomUUID(),
      organizationId: org.id,
      userId: params.ownerUserId,
      roleId: ownerRole.id,
      status: 'active',
      acceptedAt: now,
      createdAt: now,
    });

    this.ensureOrgControlCenterDefaults(org.id);
    return org;
  }

  authenticateUser(email: string, password: string): StoredUser | null {
    const normalized = email.trim().toLowerCase();
    const user = this.db.users.find((u) => u.email === normalized);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      this.appendAudit({
        organizationId: null,
        actorType: 'user',
        actorId: user?.id ?? normalized,
        actorLabel: normalized,
        action: 'auth.login.failed',
        resourceType: 'session',
        status: 'denied',
        metadata: { reason: 'Credenciales inválidas' },
      });
      this.persist();
      return null;
    }

    this.appendAudit({
      organizationId: null,
      actorType: user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: user.id,
      actorLabel: user.email,
      action: 'auth.login.success',
      resourceType: 'session',
      status: 'success',
      metadata: { environment: this.env },
    });
    this.persist();
    return user;
  }

  getUserById(userId: string): StoredUser | null {
    return this.db.users.find((u) => u.id === userId) ?? null;
  }

  private findRoleById(roleId: string): RoleRecord | null {
    return (
      SYSTEM_BASE_ROLES.find((r) => r.id === roleId) ??
      this.db.customRoles.find((r) => r.id === roleId) ??
      null
    );
  }

  getSessionInfo(userId: string): AuthenticatedSessionInfo | null {
    const user = this.getUserById(userId);
    if (!user) return null;

    const activeMemberships = this.db.memberships.filter(
      (m) => m.userId === user.id && m.status === 'active'
    );

    const organizations: AuthenticatedSessionInfo['organizations'] = [];
    for (const m of activeMemberships) {
      const org = this.db.organizations.find((o) => o.id === m.organizationId);
      const role = this.findRoleById(m.roleId);
      if (org && role && (role.organizationId === null || role.organizationId === org.id)) {
        organizations.push({
          organization: org,
          role,
          permissions: role.permissions,
        });
      }
    }

    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        isPlatformAdmin: user.isPlatformAdmin,
      },
      environment: this.env,
      organizations,
    };
  }

  resolveOrgAuthContext(userId: string, organizationId: string): OrgAuthContext | null {
    const user = this.getUserById(userId);
    const org = this.db.organizations.find((o) => o.id === organizationId);
    if (!user || !org) return null;

    const membership =
      this.db.memberships.find(
        (m) => m.organizationId === organizationId && m.userId === userId && m.status === 'active'
      ) ?? null;

    if (membership) {
      const role = this.findRoleById(membership.roleId);
      if (!role) return null;
      if (role.organizationId !== null && role.organizationId !== organizationId) {
        return null;
      }
      return {
        user,
        organization: org,
        membership,
        role,
        permissions: new Set(role.permissions),
        isMasterControlAccess: false,
      };
    }

    if (user.isPlatformAdmin) {
      const ownerRole = SYSTEM_BASE_ROLES.find((r) => r.slug === 'owner')!;
      return {
        user,
        organization: org,
        membership: null,
        role: ownerRole,
        permissions: new Set(ownerRole.permissions),
        isMasterControlAccess: true,
      };
    }

    return null;
  }

  requireOrgPermission(
    userId: string,
    organizationId: string,
    permission: PermissionCode,
    traceId?: string
  ): OrgAuthContext {
    const ctx = this.resolveOrgAuthContext(userId, organizationId);
    if (!ctx) {
      this.appendAudit({
        organizationId,
        actorType: 'user',
        actorId: userId,
        actorLabel: this.getUserById(userId)?.email ?? userId,
        action: 'rbac.access_denied',
        resourceType: 'organization',
        resourceId: organizationId,
        status: 'denied',
        traceId,
        metadata: { attemptedPermission: permission, reason: 'Sin membresía activa en la organización' },
      });
      this.persist();
      throw new ForbiddenError('No tienes acceso a esta organización.');
    }

    if (ctx.organization.status === 'suspended' && !ctx.user.isPlatformAdmin) {
      throw new ForbiddenError('La organización se encuentra suspendida.');
    }

    if (!ctx.permissions.has(permission)) {
      this.appendAudit({
        organizationId,
        actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
        actorId: ctx.user.id,
        actorLabel: ctx.user.email,
        action: 'rbac.permission_denied',
        resourceType: 'permission',
        resourceId: permission,
        status: 'denied',
        traceId,
        metadata: { roleSlug: ctx.role.slug, requiredPermission: permission },
      });
      this.persist();
      throw new ForbiddenError(`Permiso insuficiente: se requiere "${permission}".`);
    }

    return ctx;
  }

  requirePlatformAdmin(userId: string): StoredUser {
    const user = this.getUserById(userId);
    if (!user || !user.isPlatformAdmin) {
      this.appendAudit({
        organizationId: null,
        actorType: 'user',
        actorId: userId,
        actorLabel: user?.email ?? userId,
        action: 'master_control.access_denied',
        resourceType: 'platform',
        status: 'denied',
      });
      this.persist();
      throw new ForbiddenError('Acceso exclusivo para administradores de NEXORA MASTER CONTROL.');
    }
    return user;
  }

  // -------------------- NEXORA MASTER CONTROL --------------------

  listAllOrganizationsForMaster(adminUserId: string): Array<
    OrganizationRecord & {
      membersCount: number;
      agentsCount: number;
      connectedIntegrationsCount: number;
    }
  > {
    this.requirePlatformAdmin(adminUserId);
    return this.db.organizations.map((org) => ({
      ...org,
      membersCount: this.db.memberships.filter((m) => m.organizationId === org.id && m.status === 'active').length,
      agentsCount: this.db.agents.filter((a) => a.organizationId === org.id).length,
      connectedIntegrationsCount: this.db.integrations.filter(
        (i) => i.organizationId === org.id && i.status === 'connected'
      ).length,
    }));
  }

  createOrganizationAsMaster(
    adminUserId: string,
    input: { name: string; plan: OrgPlan; timezone?: string; isTest?: boolean }
  ): OrganizationRecord {
    const admin = this.requirePlatformAdmin(adminUserId);
    const org = this.createOrganizationInternal({
      name: input.name.trim(),
      plan: input.plan,
      ownerUserId: admin.id,
      timezone: input.timezone,
      isTest: input.isTest,
    });
    this.appendAudit({
      organizationId: org.id,
      actorType: 'platform_admin',
      actorId: admin.id,
      actorLabel: admin.email,
      action: 'ORG_CREATED',
      resourceType: 'organization',
      resourceId: org.id,
      afterState: { name: org.name, plan: org.plan, slug: org.slug, timezone: org.timezone, isTest: org.isTest },
    });
    this.persist();
    return org;
  }

  updateOrganizationAsMaster(
    adminUserId: string,
    organizationId: string,
    patch: { plan?: OrgPlan; status?: OrgStatus; isTest?: boolean; timezone?: string; reason: string }
  ): OrganizationRecord {
    const admin = this.requirePlatformAdmin(adminUserId);
    const org = this.db.organizations.find((o) => o.id === organizationId);
    if (!org) throw new Error('Organización no encontrada');
    if (!patch.reason || patch.reason.trim().length < 5) {
      throw new Error('Se requiere una razón de al menos 5 caracteres para cambios administrativos.');
    }

    const before = {
      plan: org.plan,
      status: org.status,
      monthlyTokenLimit: org.monthlyTokenLimit,
      isTest: org.isTest,
      timezone: org.timezone,
    };
    if (patch.plan) {
      org.plan = patch.plan;
      org.monthlyTokenLimit =
        patch.plan === 'enterprise' ? 10_000_000 : patch.plan === 'growth' ? 2_500_000 : 500_000;
    }
    if (patch.status) {
      org.status = patch.status;
      org.suspendedAt = patch.status === 'suspended' ? new Date().toISOString() : null;
    }
    if (patch.isTest !== undefined) org.isTest = patch.isTest;
    if (patch.timezone !== undefined) {
      if (!opsEngine.validateIanaTimezone(patch.timezone)) {
        throw new Error(`Zona horaria IANA inválida: "${patch.timezone}".`);
      }
      org.timezone = patch.timezone;
    }
    org.updatedAt = new Date().toISOString();

    this.appendAudit({
      organizationId: org.id,
      actorType: 'platform_admin',
      actorId: admin.id,
      actorLabel: admin.email,
      action:
        patch.status === 'suspended'
          ? 'ORG_SUSPENDED'
          : patch.status === 'active' && before.status === 'suspended'
          ? 'ORG_REACTIVATED'
          : 'master.org_updated',
      resourceType: 'organization',
      resourceId: org.id,
      beforeState: before,
      afterState: {
        plan: org.plan,
        status: org.status,
        monthlyTokenLimit: org.monthlyTokenLimit,
        isTest: org.isTest,
        timezone: org.timezone,
      },
      metadata: { reason: patch.reason.trim() },
    });
    this.persist();
    return org;
  }

  // -------------------- ROLES Y MIEMBROS --------------------

  listRolesForOrg(userId: string, organizationId: string): RoleRecord[] {
    this.requireOrgPermission(userId, organizationId, 'roles:read');
    const orgRoles = this.db.customRoles.filter((r) => r.organizationId === organizationId);
    return [...SYSTEM_BASE_ROLES, ...orgRoles];
  }

  createCustomRole(
    userId: string,
    organizationId: string,
    input: { name: string; description: string; permissions: PermissionCode[]; rank?: number }
  ): RoleRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'roles:manage');
    assertCanManageCustomRolePermissions(ctx.permissions, input.permissions, ctx.user.isPlatformAdmin);

    const slug = input.name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    if (
      SYSTEM_BASE_ROLES.some((r) => r.slug === slug) ||
      this.db.customRoles.some((r) => r.organizationId === organizationId && r.slug === slug)
    ) {
      throw new Error('Ya existe un rol con ese identificador en la organización.');
    }

    const boundedRank = Math.min(input.rank ?? 50, ctx.user.isPlatformAdmin ? 95 : Math.max(10, ctx.role.rank - 1));
    const role: RoleRecord = {
      id: crypto.randomUUID(),
      organizationId,
      slug,
      name: input.name.trim(),
      description: input.description.trim(),
      isSystem: false,
      rank: boundedRank,
      permissions: Array.from(new Set(input.permissions)),
      createdAt: new Date().toISOString(),
    };
    this.db.customRoles.push(role);

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'role.created',
      resourceType: 'role',
      resourceId: role.id,
      afterState: { name: role.name, slug: role.slug, permissions: role.permissions },
    });
    this.persist();
    return role;
  }

  updateCustomRole(
    userId: string,
    organizationId: string,
    roleId: string,
    input: { name: string; description: string; permissions: PermissionCode[] }
  ): RoleRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'roles:manage');
    const role = this.db.customRoles.find((r) => r.id === roleId && r.organizationId === organizationId);
    if (!role) {
      throw new ForbiddenError('Solo se pueden editar roles personalizados propios de esta organización.');
    }
    assertCanManageCustomRolePermissions(ctx.permissions, input.permissions, ctx.user.isPlatformAdmin);

    const before = { name: role.name, description: role.description, permissions: role.permissions };
    role.name = input.name.trim();
    role.description = input.description.trim();
    role.permissions = Array.from(new Set(input.permissions));

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'role.permissions_updated',
      resourceType: 'role',
      resourceId: role.id,
      beforeState: before,
      afterState: { name: role.name, description: role.description, permissions: role.permissions },
    });
    this.persist();
    return role;
  }

  listMembersForOrg(userId: string, organizationId: string): OrganizationMemberView[] {
    this.requireOrgPermission(userId, organizationId, 'members:read');
    return this.db.memberships
      .filter((m) => m.organizationId === organizationId)
      .map((m) => {
        const user = this.db.users.find((u) => u.id === m.userId)!;
        const role = this.findRoleById(m.roleId)!;
        return {
          id: m.id,
          organizationId: m.organizationId,
          userId: m.userId,
          email: user?.email ?? 'desconocido',
          fullName: user?.fullName ?? 'Usuario',
          roleId: m.roleId,
          roleName: role?.name ?? 'Sin rol',
          roleSlug: role?.slug ?? 'unknown',
          isSystemRole: role?.isSystem ?? true,
          status: m.status,
          createdAt: m.createdAt,
        };
      });
  }

  addMemberToOrg(
    actorUserId: string,
    organizationId: string,
    input: { email: string; fullName: string; password?: string; roleId: string }
  ): OrganizationMemberView {
    const ctx = this.requireOrgPermission(actorUserId, organizationId, 'members:invite');
    const targetRole = this.findRoleById(input.roleId);
    if (!targetRole) throw new Error('Rol especificado no existe');
    assertCanAssignRole(ctx.role, targetRole, organizationId, ctx.user.isPlatformAdmin);

    const normalizedEmail = input.email.trim().toLowerCase();
    let user = this.db.users.find((u) => u.email === normalizedEmail);
    if (!user) {
      if (!input.password || input.password.length < 8) {
        throw new Error('Se requiere una contraseña inicial de al menos 8 caracteres para crear un nuevo usuario.');
      }
      user = {
        id: crypto.randomUUID(),
        email: normalizedEmail,
        fullName: input.fullName.trim(),
        passwordHash: hashPassword(input.password),
        isPlatformAdmin: false,
        createdAt: new Date().toISOString(),
      };
      this.db.users.push(user);
    }

    if (this.db.memberships.some((m) => m.organizationId === organizationId && m.userId === user!.id)) {
      throw new Error('El usuario ya pertenece a esta organización.');
    }

    const membership: StoredMembership = {
      id: crypto.randomUUID(),
      organizationId,
      userId: user.id,
      roleId: targetRole.id,
      status: 'active',
      createdAt: new Date().toISOString(),
    };
    this.db.memberships.push(membership);

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'member.invited',
      resourceType: 'organization_member',
      resourceId: membership.id,
      afterState: { email: user.email, roleSlug: targetRole.slug, status: membership.status },
    });
    this.persist();

    return {
      id: membership.id,
      organizationId,
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      roleId: targetRole.id,
      roleName: targetRole.name,
      roleSlug: targetRole.slug,
      isSystemRole: targetRole.isSystem,
      status: membership.status,
      createdAt: membership.createdAt,
    };
  }

  private countActiveAdminsInOrg(organizationId: string, excludeMemberId?: string): number {
    return this.db.memberships.filter((m) => {
      if (m.organizationId !== organizationId || m.status !== 'active') return false;
      if (excludeMemberId && m.id === excludeMemberId) return false;
      const role = this.findRoleById(m.roleId);
      return role?.slug === 'owner' || role?.slug === 'admin';
    }).length;
  }

  updateMemberRoleOrStatus(
    actorUserId: string,
    organizationId: string,
    memberId: string,
    patch: { roleId?: string; status?: MemberStatus }
  ): OrganizationMemberView {
    const ctx = this.requireOrgPermission(actorUserId, organizationId, 'members:manage');
    const membership = this.db.memberships.find(
      (m) => m.id === memberId && m.organizationId === organizationId
    );
    if (!membership) throw new Error('Membresía no encontrada en esta organización.');

    const previousRole = this.findRoleById(membership.roleId)!;
    const isCurrentlyAdmin =
      membership.status === 'active' &&
      (previousRole.slug === 'owner' || previousRole.slug === 'admin');

    const before = { roleSlug: previousRole.slug, status: membership.status };

    if (patch.roleId) {
      const targetRole = this.findRoleById(patch.roleId);
      if (!targetRole) throw new Error('Rol no encontrado');
      assertCanAssignRole(ctx.role, targetRole, organizationId, ctx.user.isPlatformAdmin);
      if (isCurrentlyAdmin && targetRole.slug !== 'owner' && targetRole.slug !== 'admin') {
        if (this.countActiveAdminsInOrg(organizationId, membership.id) === 0) {
          throw new ForbiddenError('No se puede degradar al último administrador activo de la organización.');
        }
      }
      membership.roleId = targetRole.id;
    }
    if (patch.status) {
      if (isCurrentlyAdmin && patch.status !== 'active') {
        if (this.countActiveAdminsInOrg(organizationId, membership.id) === 0) {
          throw new ForbiddenError('No se puede suspender al último administrador activo de la organización.');
        }
      }
      membership.status = patch.status;
    }

    const newRole = this.findRoleById(membership.roleId)!;
    const user = this.db.users.find((u) => u.id === membership.userId)!;

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action:
        patch.status === 'suspended'
          ? 'MEMBER_SUSPENDED'
          : patch.status === 'active' && before.status !== 'active'
          ? 'MEMBER_REACTIVATED'
          : 'member.role_changed',
      resourceType: 'organization_member',
      resourceId: membership.id,
      beforeState: before,
      afterState: { roleSlug: newRole.slug, status: membership.status },
      metadata: { targetEmail: user.email },
    });
    this.persist();

    return {
      id: membership.id,
      organizationId,
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      roleId: newRole.id,
      roleName: newRole.name,
      roleSlug: newRole.slug,
      isSystemRole: newRole.isSystem,
      status: membership.status,
      createdAt: membership.createdAt,
    };
  }

  removeMemberFromOrg(
    actorUserId: string,
    organizationId: string,
    memberId: string
  ): { removedId: string } {
    const ctx = this.requireOrgPermission(actorUserId, organizationId, 'members:manage');
    const idx = this.db.memberships.findIndex(
      (m) => m.id === memberId && m.organizationId === organizationId
    );
    if (idx < 0) throw new Error('Membresía no encontrada en esta organización.');
    const membership = this.db.memberships[idx];
    const role = this.findRoleById(membership.roleId);
    if (
      membership.status === 'active' &&
      (role?.slug === 'owner' || role?.slug === 'admin') &&
      this.countActiveAdminsInOrg(organizationId, membership.id) === 0
    ) {
      throw new ForbiddenError('No se puede remover al último administrador activo de la organización.');
    }
    const user = this.db.users.find((u) => u.id === membership.userId);
    this.db.memberships.splice(idx, 1);

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'MEMBER_REMOVED',
      resourceType: 'organization_member',
      resourceId: memberId,
      beforeState: { targetEmail: user?.email, roleSlug: role?.slug },
    });
    this.persist();
    return { removedId: memberId };
  }

  // -------------------- AGENTES IA, RUNS Y HITL --------------------

  listAgentsForOrg(userId: string, organizationId: string): AiAgentRecord[] {
    this.requireOrgPermission(userId, organizationId, 'agents:read');
    return this.db.agents.filter((a) => a.organizationId === organizationId);
  }

  createAgentForOrg(
    userId: string,
    organizationId: string,
    input: Omit<AiAgentRecord, 'id' | 'organizationId' | 'createdAt' | 'isActive'>
  ): AiAgentRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'agents:manage');
    const agent: AiAgentRecord = {
      ...input,
      id: crypto.randomUUID(),
      organizationId,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    this.db.agents.unshift(agent);
    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'agent.created',
      resourceType: 'ai_agent',
      resourceId: agent.id,
      afterState: { name: agent.name, agentType: agent.agentType, model: agent.model, allowedTools: agent.allowedTools },
    });
    this.persist();
    return agent;
  }

  updateAgentForOrg(
    userId: string,
    organizationId: string,
    agentId: string,
    patch: {
      name?: string;
      description?: string;
      provider?: 'gemini' | AiProviderId;
      model?: string;
      systemPrompt?: string;
      allowedTools?: string[];
      n8nWorkflowPath?: string | null;
      requiresApproval?: boolean;
      isActive?: boolean;
    }
  ): AiAgentRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'agents:manage');
    const agent = this.db.agents.find((a) => a.id === agentId && a.organizationId === organizationId);
    if (!agent) throw new Error('Agente no encontrado en esta organización.');

    const before = {
      name: agent.name,
      provider: agent.provider,
      model: agent.model,
      isActive: agent.isActive,
      requiresApproval: agent.requiresApproval,
    };
    if (patch.name !== undefined) agent.name = patch.name.trim();
    if (patch.description !== undefined) agent.description = patch.description.trim();
    if (patch.provider !== undefined) agent.provider = patch.provider;
    if (patch.model !== undefined) agent.model = patch.model.trim();
    if (patch.systemPrompt !== undefined) agent.systemPrompt = patch.systemPrompt;
    if (patch.allowedTools !== undefined) agent.allowedTools = patch.allowedTools;
    if (patch.n8nWorkflowPath !== undefined) agent.n8nWorkflowPath = patch.n8nWorkflowPath;
    if (patch.requiresApproval !== undefined) agent.requiresApproval = patch.requiresApproval;
    if (patch.isActive !== undefined) agent.isActive = patch.isActive;

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: patch.isActive !== undefined && patch.name === undefined
        ? patch.isActive
          ? 'agent.activated'
          : 'agent.paused'
        : 'agent.updated',
      resourceType: 'ai_agent',
      resourceId: agent.id,
      beforeState: before,
      afterState: {
        name: agent.name,
        provider: agent.provider,
        model: agent.model,
        isActive: agent.isActive,
        requiresApproval: agent.requiresApproval,
      },
    });
    this.persist();
    return agent;
  }

  updateOrganizationSettings(
    userId: string,
    organizationId: string,
    patch: { name?: string; timezone?: string; settings?: Record<string, unknown> }
  ): OrganizationRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'org:update');
    const org = this.db.organizations.find((o) => o.id === organizationId);
    if (!org) throw new Error('Organización no encontrada.');
    const before = { name: org.name, timezone: org.timezone ?? 'UTC', settings: org.settings ?? {} };
    if (patch.name && patch.name.trim().length >= 2) {
      org.name = patch.name.trim();
    }
    if (patch.timezone !== undefined) {
      const tz = patch.timezone.trim();
      if (!opsEngine.validateIanaTimezone(tz)) {
        throw new Error(`Zona horaria IANA inválida: "${tz}".`);
      }
      org.timezone = tz;
    }
    if (patch.settings !== undefined) {
      opsEngine.assertConfigHasNoSecrets(patch.settings);
      org.settings = { ...(org.settings ?? {}), ...patch.settings };
    }
    org.updatedAt = new Date().toISOString();
    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'ORG_UPDATED',
      resourceType: 'organization',
      resourceId: org.id,
      beforeState: before,
      afterState: { name: org.name, timezone: org.timezone, settings: org.settings },
    });
    this.persist();
    return org;
  }

  listAgentRunsForOrg(userId: string, organizationId: string): AgentRunRecord[] {
    this.requireOrgPermission(userId, organizationId, 'agents:read');
    return this.db.agentRuns.filter((r) => r.organizationId === organizationId);
  }

  listApprovalsForOrg(userId: string, organizationId: string): AgentApprovalRecord[] {
    this.requireOrgPermission(userId, organizationId, 'agents:read');
    return this.db.approvals.filter((a) => a.organizationId === organizationId);
  }

  createAgentRunRecord(params: {
    organizationId: string;
    agent: AiAgentRecord;
    actorUserId: string;
    actorEmail: string;
    traceId: string;
    inputPrompt: string;
  }): AgentRunRecord {
    const run: AgentRunRecord = {
      id: crypto.randomUUID(),
      organizationId: params.organizationId,
      agentId: params.agent.id,
      agentName: params.agent.name,
      actorUserId: params.actorUserId,
      traceId: params.traceId,
      status: 'running',
      inputPrompt: params.inputPrompt,
      outputText: null,
      errorMessage: null,
      toolCalls: [],
      tokensInput: 0,
      tokensOutput: 0,
      tokensUsed: 0,
      createdAt: new Date().toISOString(),
      completedAt: null,
    };
    this.db.agentRuns.unshift(run);
    this.appendAudit({
      organizationId: params.organizationId,
      actorType: 'user',
      actorId: params.actorUserId,
      actorLabel: params.actorEmail,
      action: 'agent.run.started',
      resourceType: 'agent_run',
      resourceId: run.id,
      traceId: params.traceId,
      metadata: { agentId: params.agent.id, agentName: params.agent.name },
    });
    this.persist();
    return run;
  }

  finalizeAgentRun(params: {
    runId: string;
    organizationId: string;
    status: AgentRunRecord['status'];
    outputText: string | null;
    errorMessage: string | null;
    toolCalls: AgentToolCallLog[];
    tokensInput?: number;
    tokensOutput?: number;
    tokensUsed: number;
    pendingApprovalAction?: { requestedAction: string; payload: Record<string, unknown> } | null;
  }): { run: AgentRunRecord; approval: AgentApprovalRecord | null } {
    const run = this.db.agentRuns.find(
      (r) => r.id === params.runId && r.organizationId === params.organizationId
    );
    if (!run) throw new Error('Ejecución de agente no encontrada');

    run.status = params.status;
    run.outputText = params.outputText;
    run.errorMessage = params.errorMessage;
    run.toolCalls = params.toolCalls;
    run.tokensInput = params.tokensInput ?? 0;
    run.tokensOutput = params.tokensOutput ?? 0;
    run.tokensUsed = params.tokensUsed;
    if (params.status === 'completed' || params.status === 'failed' || params.status === 'cancelled') {
      run.completedAt = new Date().toISOString();
    }

    const org = this.db.organizations.find((o) => o.id === params.organizationId);
    if (org) {
      org.tokensUsedThisMonth += params.tokensUsed;
    }

    let approval: AgentApprovalRecord | null = null;
    if (params.pendingApprovalAction && params.status === 'awaiting_approval') {
      approval = {
        id: crypto.randomUUID(),
        organizationId: params.organizationId,
        runId: run.id,
        agentName: run.agentName,
        requestedAction: params.pendingApprovalAction.requestedAction,
        payload: sanitizeForAudit(params.pendingApprovalAction.payload),
        status: 'pending',
        decidedByEmail: null,
        decidedAt: null,
        createdAt: new Date().toISOString(),
      };
      this.db.approvals.unshift(approval);
      this.appendAudit({
        organizationId: params.organizationId,
        actorType: 'agent',
        actorId: run.agentId,
        actorLabel: run.agentName,
        action: 'agent.approval.requested',
        resourceType: 'agent_approval',
        resourceId: approval.id,
        traceId: run.traceId,
        afterState: { requestedAction: approval.requestedAction, payload: approval.payload },
      });
    } else {
      this.appendAudit({
        organizationId: params.organizationId,
        actorType: 'agent',
        actorId: run.agentId,
        actorLabel: run.agentName,
        action: params.status === 'failed' ? 'agent.run.failed' : 'agent.run.completed',
        resourceType: 'agent_run',
        resourceId: run.id,
        status: params.status === 'failed' ? 'failure' : 'success',
        traceId: run.traceId,
        metadata: {
          tokensUsed: params.tokensUsed,
          toolsCount: params.toolCalls.length,
          errorMessage: params.errorMessage,
        },
      });
    }

    this.persist();
    return { run, approval };
  }

  decideApproval(
    userId: string,
    organizationId: string,
    approvalId: string,
    decision: 'approved' | 'rejected'
  ): { approval: AgentApprovalRecord; run: AgentRunRecord; ctx: OrgAuthContext } {
    const ctx = this.requireOrgPermission(userId, organizationId, 'agents:approve');
    const approval = this.db.approvals.find(
      (a) => a.id === approvalId && a.organizationId === organizationId
    );
    if (!approval) throw new Error('Solicitud de aprobación no encontrada en esta organización.');
    if (approval.status !== 'pending') {
      throw new Error('Esta solicitud HITL ya fue resuelta.');
    }

    approval.status = decision;
    approval.decidedByEmail = ctx.user.email;
    approval.decidedAt = new Date().toISOString();

    const run = this.db.agentRuns.find(
      (r) => r.id === approval.runId && r.organizationId === organizationId
    )!;

    if (decision === 'rejected') {
      run.status = 'cancelled';
      run.completedAt = new Date().toISOString();
      run.outputText = `${run.outputText ?? ''}\n\n[HITL Rechazado por ${ctx.user.email}: acción cancelada sin mutar sistemas externos.]`.trim();
    } else {
      // Queda en estado 'running' hasta confirmar el despacho real en el backend
      run.status = 'running';
    }

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: decision === 'approved' ? 'agent.approval.approved' : 'agent.approval.rejected',
      resourceType: 'agent_approval',
      resourceId: approval.id,
      traceId: run.traceId,
      afterState: { status: decision, requestedAction: approval.requestedAction },
    });
    this.persist();
    return { approval, run, ctx };
  }

  recordHitlDispatchResult(params: {
    organizationId: string;
    runId: string;
    approvalId: string;
    actorEmail: string;
    dispatched: boolean;
    detail: string;
    toolCall: AgentToolCallLog;
  }): AgentRunRecord {
    const run = this.db.agentRuns.find(
      (r) => r.id === params.runId && r.organizationId === params.organizationId
    );
    if (!run) throw new Error('agent_run no encontrado tras aprobación HITL');

    run.toolCalls.push(params.toolCall);
    run.status = params.dispatched ? 'completed' : 'failed';
    run.completedAt = new Date().toISOString();
    if (params.dispatched) {
      run.outputText = `${run.outputText ?? ''}\n\n[HITL Aprobado por ${params.actorEmail} — Despacho verificado]: ${params.detail}`.trim();
    } else {
      run.errorMessage = params.detail;
      run.outputText = `${run.outputText ?? ''}\n\n[HITL Aprobado por ${params.actorEmail} — Despacho no completado]: ${params.detail}`.trim();
    }

    this.appendAudit({
      organizationId: params.organizationId,
      actorType: 'system',
      actorId: 'hitl-dispatcher',
      actorLabel: params.actorEmail,
      action: 'agent.hitl.dispatched',
      resourceType: 'agent_run',
      resourceId: run.id,
      status: params.dispatched ? 'success' : 'failure',
      traceId: run.traceId,
      metadata: {
        approvalId: params.approvalId,
        dispatched: params.dispatched,
        detail: params.detail,
      },
    });
    this.persist();
    return run;
  }

  applyN8nCallback(params: {
    organizationId: string;
    runId: string;
    status: 'completed' | 'failed';
    summary: string;
    traceId?: string;
  }): AgentRunRecord {
    const run = this.db.agentRuns.find(
      (r) => r.id === params.runId && r.organizationId === params.organizationId
    );
    if (!run) {
      throw new Error('agent_run no encontrado para esa organización.');
    }
    run.status = params.status;
    run.completedAt = new Date().toISOString();
    if (params.status === 'completed') {
      run.outputText = `${run.outputText ?? ''}\n\n[n8n Callback]: ${params.summary}`.trim();
    } else {
      run.errorMessage = params.summary;
    }

    this.appendAudit({
      organizationId: params.organizationId,
      actorType: 'api_client',
      actorId: 'n8n-webhook',
      actorLabel: 'n8n Orchestrator',
      action: 'n8n.callback.received',
      resourceType: 'agent_run',
      resourceId: run.id,
      status: params.status === 'completed' ? 'success' : 'failure',
      traceId: params.traceId ?? run.traceId,
      metadata: { summary: params.summary },
    });
    this.persist();
    return run;
  }

  // -------------------- INTEGRACIONES PROGRESIVAS --------------------

  private toIntegrationView(item: StoredIntegration): IntegrationConnectionView {
    const decrypted = decryptSecret(item.secretValue, this.encryptionKey);
    const isGeminiServerKey = item.systemKey === 'google_gemini';
    const hasGeminiEnv = Boolean(process.env.GEMINI_API_KEY?.trim());
    return {
      id: item.id,
      organizationId: item.organizationId,
      systemKey: item.systemKey,
      displayName: item.displayName,
      description: item.description,
      category: item.category ?? inferIntegrationCategory(item.systemKey),
      isCustom: Boolean(item.isCustom),
      baseUrl: item.baseUrl,
      authMode: item.authMode,
      hasSecretConfigured: isGeminiServerKey ? hasGeminiEnv : Boolean(decrypted),
      maskedSecret: isGeminiServerKey
        ? hasGeminiEnv
          ? 'ENV:GEMINI_API_KEY'
          : null
        : maskSecretValue(decrypted),
      scopes: item.scopes,
      status: item.status,
      lastSyncAt: item.lastSyncAt,
      lastSyncSummary: item.lastSyncSummary,
      lastError: item.lastError ?? null,
    };
  }

  listIntegrationsForOrg(userId: string, organizationId: string): IntegrationConnectionView[] {
    this.requireOrgPermission(userId, organizationId, 'integrations:read');
    this.ensureOrgControlCenterDefaults(organizationId);
    return this.db.integrations
      .filter((i) => i.organizationId === organizationId)
      .map((i) => this.toIntegrationView(i));
  }

  addCustomIntegration(
    userId: string,
    organizationId: string,
    input: {
      systemKey: string;
      displayName: string;
      description: string;
      category: IntegrationCategory;
      baseUrl?: string;
      authMode: 'api_key' | 'hmac' | 'oauth2_bearer';
      secretValue?: string;
      scopes?: string[];
    }
  ): IntegrationConnectionView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const cleanKey = input.systemKey
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_|_$/g, '');
    if (cleanKey.length < 2) {
      throw new Error('Identificador de integración inválido.');
    }
    if (this.getIntegrationInternal(organizationId, cleanKey)) {
      throw new Error(`Ya existe una integración con la clave "${cleanKey}" en esta organización.`);
    }

    const trimmedUrl = (input.baseUrl ?? '').trim();
    const encrypted =
      input.secretValue && input.secretValue.trim().length > 0
        ? encryptSecret(input.secretValue.trim(), this.encryptionKey)
        : null;

    const item: StoredIntegration = {
      id: crypto.randomUUID(),
      organizationId,
      systemKey: cleanKey,
      displayName: input.displayName.trim(),
      description: input.description.trim(),
      category: input.category,
      isCustom: true,
      baseUrl: trimmedUrl,
      authMode: input.authMode,
      secretValue: encrypted,
      scopes: input.scopes && input.scopes.length > 0 ? input.scopes : ['read', 'execute'],
      status: trimmedUrl ? 'configured' : 'pending',
      lastSyncAt: null,
      lastSyncSummary: trimmedUrl
        ? 'Integración registrada; ejecuta "Probar conexión" para verificar.'
        : 'Integración registrada en estado pending.',
      lastError: null,
    };
    this.db.integrations.push(item);

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'integration.registered',
      resourceType: 'integration',
      resourceId: item.id,
      afterState: {
        systemKey: item.systemKey,
        displayName: item.displayName,
        category: item.category,
        status: item.status,
      },
    });
    this.persist();
    return this.toIntegrationView(item);
  }

  getIntegrationInternal(organizationId: string, systemKey: IntegrationSystemKey): StoredIntegration | null {
    return (
      this.db.integrations.find(
        (i) => i.organizationId === organizationId && i.systemKey === systemKey
      ) ?? null
    );
  }

  getIntegrationDecryptedSecret(organizationId: string, systemKey: IntegrationSystemKey): string | null {
    const item = this.getIntegrationInternal(organizationId, systemKey);
    if (!item) return null;
    return decryptSecret(item.secretValue, this.encryptionKey);
  }

  updateIntegrationConfig(
    userId: string,
    organizationId: string,
    systemKey: IntegrationSystemKey,
    patch: { baseUrl?: string; secretValue?: string; scopes?: string[]; status?: IntegrationStatus }
  ): IntegrationConnectionView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const item = this.getIntegrationInternal(organizationId, systemKey);
    if (!item) throw new Error('Integración no encontrada');

    if (systemKey === 'google_gemini' && patch.secretValue?.trim()) {
      throw new ForbiddenError(
        'La clave de Google Gemini se gestiona exclusivamente desde GEMINI_API_KEY en el servidor (Settings > Secrets).'
      );
    }

    const before = { baseUrl: item.baseUrl, scopes: item.scopes, status: item.status };
    if (patch.baseUrl !== undefined) {
      item.baseUrl = patch.baseUrl.trim();
      if (!patch.status) {
        item.status = item.baseUrl ? 'configured' : 'pending';
      }
    }
    if (patch.secretValue !== undefined && patch.secretValue.trim().length > 0) {
      item.secretValue = encryptSecret(patch.secretValue.trim(), this.encryptionKey);
    }
    if (patch.scopes !== undefined) item.scopes = patch.scopes;
    if (patch.status !== undefined) item.status = patch.status;
    item.lastError = null;

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: patch.secretValue ? 'integration.credentials_rotated' : 'integration.updated',
      resourceType: 'integration',
      resourceId: item.id,
      beforeState: before,
      afterState: { baseUrl: item.baseUrl, scopes: item.scopes, status: item.status },
      metadata: { systemKey, encryptedAtRest: true },
    });
    this.persist();
    return this.toIntegrationView(item);
  }

  recordIntegrationSyncResult(
    organizationId: string,
    systemKey: IntegrationSystemKey,
    actor: { id: string; email: string; isPlatformAdmin: boolean },
    result: { status: IntegrationStatus; summary: string; error?: string | null; traceId: string }
  ): IntegrationConnectionView {
    const item = this.getIntegrationInternal(organizationId, systemKey);
    if (!item) throw new Error('Integración no encontrada');
    item.status = result.status;
    item.lastSyncAt = new Date().toISOString();
    item.lastSyncSummary = result.summary;
    item.lastError = result.error ?? (result.status === 'error' ? result.summary : null);

    this.appendAudit({
      organizationId,
      actorType: actor.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: actor.id,
      actorLabel: actor.email,
      action: 'integration.sync_executed',
      resourceType: 'integration',
      resourceId: item.id,
      status: result.status === 'error' ? 'failure' : 'success',
      traceId: result.traceId,
      metadata: { systemKey, summary: result.summary, error: item.lastError },
    });
    this.persist();
    return this.toIntegrationView(item);
  }

  // -------------------- MÓDULO N8N --------------------

  private toN8nConfigView(cfg: StoredN8nConfig): N8nInstanceConfigView {
    const apiKey = decryptSecret(cfg.encryptedApiKey, this.encryptionKey);
    const webhookSecret = decryptSecret(cfg.encryptedWebhookSecret, this.encryptionKey);
    return {
      baseUrl: cfg.baseUrl,
      editorUrl: computeN8nEditorUrl(cfg.baseUrl),
      hasApiKeyConfigured: Boolean(apiKey),
      maskedApiKey: maskSecretValue(apiKey),
      hasWebhookSecretConfigured: Boolean(webhookSecret),
      maskedWebhookSecret: maskSecretValue(webhookSecret),
      status: cfg.status,
      lastCheckedAt: cfg.lastCheckedAt,
      lastCheckSummary: cfg.lastCheckSummary,
      lastError: cfg.lastError,
    };
  }

  getN8nConfigInternal(organizationId: string): StoredN8nConfig {
    this.ensureOrgControlCenterDefaults(organizationId);
    return this.db.n8nConfigs.find((n) => n.organizationId === organizationId)!;
  }

  getN8nConfig(userId: string, organizationId: string): N8nInstanceConfigView {
    this.requireOrgPermission(userId, organizationId, 'integrations:read');
    return this.toN8nConfigView(this.getN8nConfigInternal(organizationId));
  }

  getN8nDecryptedCredentials(organizationId: string): {
    baseUrl: string;
    apiKey: string | null;
    webhookSecret: string | null;
  } {
    const cfg = this.getN8nConfigInternal(organizationId);
    return {
      baseUrl: cfg.baseUrl,
      apiKey: decryptSecret(cfg.encryptedApiKey, this.encryptionKey),
      webhookSecret: decryptSecret(cfg.encryptedWebhookSecret, this.encryptionKey),
    };
  }

  updateN8nConfig(
    userId: string,
    organizationId: string,
    patch: { baseUrl?: string; apiKey?: string; webhookSecret?: string }
  ): N8nInstanceConfigView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const cfg = this.getN8nConfigInternal(organizationId);
    const before = { baseUrl: cfg.baseUrl, status: cfg.status };

    if (patch.baseUrl !== undefined) {
      cfg.baseUrl = patch.baseUrl.trim();
      cfg.status = cfg.baseUrl ? 'configured' : 'pending';
    }
    if (patch.apiKey !== undefined && patch.apiKey.trim().length > 0) {
      cfg.encryptedApiKey = encryptSecret(patch.apiKey.trim(), this.encryptionKey);
    }
    if (patch.webhookSecret !== undefined && patch.webhookSecret.trim().length > 0) {
      cfg.encryptedWebhookSecret = encryptSecret(patch.webhookSecret.trim(), this.encryptionKey);
    }
    cfg.lastError = null;
    cfg.lastCheckSummary = cfg.baseUrl
      ? 'Configuración guardada. Ejecuta "Probar conexión" para validar la API real de n8n.'
      : 'Pendiente de configurar URL base.';

    const n8nIntegration = this.getIntegrationInternal(organizationId, 'n8n');
    if (n8nIntegration) {
      n8nIntegration.baseUrl = cfg.baseUrl;
      n8nIntegration.status = cfg.status;
      if (patch.apiKey?.trim()) {
        n8nIntegration.secretValue = cfg.encryptedApiKey;
      }
    }

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'n8n.config.updated',
      resourceType: 'n8n_instance',
      resourceId: organizationId,
      beforeState: before,
      afterState: {
        baseUrl: cfg.baseUrl,
        status: cfg.status,
        hasApiKey: Boolean(cfg.encryptedApiKey),
        hasWebhookSecret: Boolean(cfg.encryptedWebhookSecret),
      },
    });
    this.persist();
    return this.toN8nConfigView(cfg);
  }

  recordN8nSyncResult(params: {
    organizationId: string;
    actor: { id: string; email: string; isPlatformAdmin: boolean };
    status: IntegrationStatus;
    summary: string;
    error: string | null;
    workflows: Array<{
      externalWorkflowId: string;
      name: string;
      active: boolean;
      updatedAt: string;
    }>;
    executions: Array<{
      externalExecutionId: string;
      workflowId: string;
      workflowName: string;
      status: N8nExecutionRecord['status'];
      startedAt: string;
      finishedAt: string | null;
      errorMessage: string | null;
    }>;
    traceId: string;
  }): N8nInstanceConfigView {
    const cfg = this.getN8nConfigInternal(params.organizationId);
    const now = new Date().toISOString();
    cfg.status = params.status;
    cfg.lastCheckedAt = now;
    cfg.lastCheckSummary = params.summary;
    cfg.lastError = params.error;

    const n8nInt = this.getIntegrationInternal(params.organizationId, 'n8n');
    if (n8nInt) {
      n8nInt.status = params.status;
      n8nInt.lastSyncAt = now;
      n8nInt.lastSyncSummary = params.summary;
      n8nInt.lastError = params.error;
    }

    if (params.workflows.length > 0) {
      for (const remoteWf of params.workflows) {
        const existing = this.db.n8nWorkflows.find(
          (w) =>
            w.organizationId === params.organizationId &&
            w.externalWorkflowId === remoteWf.externalWorkflowId
        );
        if (existing) {
          existing.name = remoteWf.name;
          existing.active = remoteWf.active;
          existing.updatedAt = remoteWf.updatedAt;
          existing.lastSyncedAt = now;
        } else {
          this.db.n8nWorkflows.unshift({
            id: crypto.randomUUID(),
            organizationId: params.organizationId,
            externalWorkflowId: remoteWf.externalWorkflowId,
            name: remoteWf.name,
            active: remoteWf.active,
            webhookUrl: null,
            linkedAgentId: null,
            linkedIntegrationKey: null,
            source: 'n8n_api',
            updatedAt: remoteWf.updatedAt,
            lastSyncedAt: now,
          });
        }
      }
    }

    if (params.executions.length > 0) {
      for (const remoteEx of params.executions) {
        const exists = this.db.n8nExecutions.some(
          (e) => e.organizationId === params.organizationId && e.id === remoteEx.externalExecutionId
        );
        if (!exists) {
          this.db.n8nExecutions.unshift({
            id: remoteEx.externalExecutionId || crypto.randomUUID(),
            organizationId: params.organizationId,
            workflowId: remoteEx.workflowId,
            workflowName: remoteEx.workflowName,
            status: remoteEx.status,
            startedAt: remoteEx.startedAt,
            finishedAt: remoteEx.finishedAt,
            summary:
              remoteEx.status === 'success'
                ? 'Ejecución completada en instancia n8n.'
                : remoteEx.errorMessage ?? `Estado ${remoteEx.status}`,
            errorMessage: remoteEx.errorMessage,
            source: 'n8n_api',
          });
        }
      }
    }

    this.appendAudit({
      organizationId: params.organizationId,
      actorType: params.actor.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: params.actor.id,
      actorLabel: params.actor.email,
      action: 'n8n.connection.tested',
      resourceType: 'n8n_instance',
      resourceId: params.organizationId,
      status: params.status === 'error' ? 'failure' : 'success',
      traceId: params.traceId,
      metadata: {
        status: params.status,
        workflowsFound: params.workflows.length,
        summary: params.summary,
      },
    });
    this.persist();
    return this.toN8nConfigView(cfg);
  }

  listN8nWorkflows(userId: string, organizationId: string): N8nWorkflowRecord[] {
    this.requireOrgPermission(userId, organizationId, 'integrations:read');
    return this.db.n8nWorkflows.filter((w) => w.organizationId === organizationId);
  }

  createOrLinkN8nWorkflow(
    userId: string,
    organizationId: string,
    input: {
      name: string;
      webhookUrl?: string | null;
      linkedAgentId?: string | null;
      linkedIntegrationKey?: string | null;
      active?: boolean;
    }
  ): N8nWorkflowRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const wf: N8nWorkflowRecord = {
      id: crypto.randomUUID(),
      organizationId,
      externalWorkflowId: null,
      name: input.name.trim(),
      active: Boolean(input.active ?? false),
      webhookUrl: input.webhookUrl?.trim() || null,
      linkedAgentId: input.linkedAgentId || null,
      linkedIntegrationKey: input.linkedIntegrationKey || null,
      source: 'nexora_link',
      updatedAt: new Date().toISOString(),
      lastSyncedAt: null,
    };
    this.db.n8nWorkflows.unshift(wf);

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'n8n.workflow.linked',
      resourceType: 'n8n_workflow',
      resourceId: wf.id,
      afterState: {
        name: wf.name,
        linkedAgentId: wf.linkedAgentId,
        linkedIntegrationKey: wf.linkedIntegrationKey,
      },
    });
    this.persist();
    return wf;
  }

  updateN8nWorkflowRecord(
    userId: string,
    organizationId: string,
    workflowId: string,
    patch: {
      active?: boolean;
      linkedAgentId?: string | null;
      linkedIntegrationKey?: string | null;
      webhookUrl?: string | null;
    }
  ): N8nWorkflowRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const wf = this.db.n8nWorkflows.find(
      (w) => w.id === workflowId && w.organizationId === organizationId
    );
    if (!wf) throw new Error('Workflow n8n no encontrado en esta organización.');
    if (patch.active !== undefined) wf.active = patch.active;
    if (patch.linkedAgentId !== undefined) wf.linkedAgentId = patch.linkedAgentId;
    if (patch.linkedIntegrationKey !== undefined) wf.linkedIntegrationKey = patch.linkedIntegrationKey;
    if (patch.webhookUrl !== undefined) wf.webhookUrl = patch.webhookUrl;
    wf.updatedAt = new Date().toISOString();

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'n8n.workflow.updated',
      resourceType: 'n8n_workflow',
      resourceId: wf.id,
      afterState: {
        active: wf.active,
        linkedAgentId: wf.linkedAgentId,
        linkedIntegrationKey: wf.linkedIntegrationKey,
      },
    });
    this.persist();
    return wf;
  }

  listN8nExecutions(userId: string, organizationId: string): N8nExecutionRecord[] {
    this.requireOrgPermission(userId, organizationId, 'integrations:read');
    return this.db.n8nExecutions.filter((e) => e.organizationId === organizationId);
  }

  recordN8nExecution(params: {
    organizationId: string;
    workflowId: string;
    workflowName: string;
    status: N8nExecutionRecord['status'];
    summary: string;
    errorMessage: string | null;
    actor: { id: string; email: string; isPlatformAdmin: boolean };
    traceId: string;
  }): N8nExecutionRecord {
    const now = new Date().toISOString();
    const record: N8nExecutionRecord = {
      id: crypto.randomUUID(),
      organizationId: params.organizationId,
      workflowId: params.workflowId,
      workflowName: params.workflowName,
      status: params.status,
      startedAt: now,
      finishedAt: now,
      summary: params.summary,
      errorMessage: params.errorMessage,
      source: 'nexora_webhook',
    };
    this.db.n8nExecutions.unshift(record);
    this.appendAudit({
      organizationId: params.organizationId,
      actorType: params.actor.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: params.actor.id,
      actorLabel: params.actor.email,
      action: 'n8n.workflow.executed',
      resourceType: 'n8n_execution',
      resourceId: record.id,
      status: params.status === 'error' ? 'failure' : 'success',
      traceId: params.traceId,
      metadata: { workflowName: params.workflowName, summary: params.summary },
    });
    this.persist();
    return record;
  }

  // -------------------- MÓDULO REDES SOCIALES (OAUTH2 SIN CONTRASEÑAS) --------------------

  private toSocialAccountView(item: StoredSocialAccount): SocialAccountView {
    const decryptedToken = decryptSecret(item.encryptedOauthToken, this.encryptionKey);
    return {
      id: item.id,
      organizationId: item.organizationId,
      platformKey: item.platformKey,
      displayName: item.displayName,
      accountHandle: item.accountHandle,
      authMode: 'oauth2',
      oauthClientId: item.oauthClientId,
      oauthAuthorizeUrl: item.oauthAuthorizeUrl,
      hasOauthTokenConfigured: Boolean(decryptedToken),
      maskedOauthToken: maskSecretValue(decryptedToken),
      scopes: item.scopes,
      status: item.status,
      linkedIntegrationKey: item.linkedIntegrationKey,
      linkedN8nWorkflowId: item.linkedN8nWorkflowId,
      automationEnabled: item.automationEnabled,
      approvalRequired: item.approvalRequired,
      providerLimitationNote: item.providerLimitationNote,
      lastCheckedAt: item.lastCheckedAt,
      lastError: item.lastError,
      createdAt: item.createdAt,
    };
  }

  listSocialAccounts(userId: string, organizationId: string): SocialAccountView[] {
    this.requireOrgPermission(userId, organizationId, 'integrations:read');
    this.ensureOrgControlCenterDefaults(organizationId);
    return this.db.socialAccounts
      .filter((s) => s.organizationId === organizationId)
      .map((s) => this.toSocialAccountView(s));
  }

  addSocialPlatform(
    userId: string,
    organizationId: string,
    input: {
      platformKey: string;
      displayName: string;
      oauthAuthorizeUrl?: string;
      scopes?: string[];
      linkedIntegrationKey?: string | null;
      providerLimitationNote?: string;
    }
  ): SocialAccountView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const cleanKey = input.platformKey
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_|_$/g, '');
    if (cleanKey.length < 2) {
      throw new Error('Identificador de plataforma social inválido.');
    }

    const account: StoredSocialAccount = {
      id: crypto.randomUUID(),
      organizationId,
      platformKey: cleanKey,
      displayName: input.displayName.trim(),
      accountHandle: '',
      oauthClientId: '',
      oauthAuthorizeUrl: (input.oauthAuthorizeUrl ?? '').trim(),
      encryptedOauthToken: null,
      scopes: input.scopes && input.scopes.length > 0 ? input.scopes : ['read', 'publish'],
      status: 'pending',
      linkedIntegrationKey: input.linkedIntegrationKey ?? null,
      linkedN8nWorkflowId: null,
      automationEnabled: false,
      approvalRequired: true,
      providerLimitationNote:
        input.providerLimitationNote?.trim() ||
        'Requiere configuración OAuth2 oficial y aprobación de la plataforma antes de publicar automáticamente.',
      lastCheckedAt: null,
      lastError: null,
      createdAt: new Date().toISOString(),
    };
    this.db.socialAccounts.push(account);
    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'social.platform.added',
      resourceType: 'social_account',
      resourceId: account.id,
      afterState: { platformKey: account.platformKey, displayName: account.displayName },
    });
    this.persist();
    return this.toSocialAccountView(account);
  }

  updateSocialAccount(
    userId: string,
    organizationId: string,
    accountId: string,
    patch: {
      accountHandle?: string;
      oauthClientId?: string;
      oauthAuthorizeUrl?: string;
      oauthAccessToken?: string;
      scopes?: string[];
      linkedIntegrationKey?: string | null;
      linkedN8nWorkflowId?: string | null;
      automationEnabled?: boolean;
      approvalRequired?: boolean;
    }
  ): SocialAccountView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const account = this.db.socialAccounts.find(
      (s) => s.id === accountId && s.organizationId === organizationId
    );
    if (!account) throw new Error('Cuenta o plataforma social no encontrada en esta organización.');

    if (patch.accountHandle !== undefined) account.accountHandle = patch.accountHandle.trim();
    if (patch.oauthClientId !== undefined) account.oauthClientId = patch.oauthClientId.trim();
    if (patch.oauthAuthorizeUrl !== undefined) account.oauthAuthorizeUrl = patch.oauthAuthorizeUrl.trim();
    if (patch.oauthAccessToken !== undefined && patch.oauthAccessToken.trim().length > 0) {
      account.encryptedOauthToken = encryptSecret(patch.oauthAccessToken.trim(), this.encryptionKey);
    }
    if (patch.scopes !== undefined) account.scopes = patch.scopes;
    if (patch.linkedIntegrationKey !== undefined) account.linkedIntegrationKey = patch.linkedIntegrationKey;
    if (patch.linkedN8nWorkflowId !== undefined) account.linkedN8nWorkflowId = patch.linkedN8nWorkflowId;
    if (patch.automationEnabled !== undefined) account.automationEnabled = patch.automationEnabled;
    if (patch.approvalRequired !== undefined) account.approvalRequired = patch.approvalRequired;

    const hasToken = Boolean(decryptSecret(account.encryptedOauthToken, this.encryptionKey));
    account.status = hasToken || account.oauthClientId ? 'configured' : 'pending';
    account.lastError = null;

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: patch.oauthAccessToken ? 'social.oauth_token.updated' : 'social.account.updated',
      resourceType: 'social_account',
      resourceId: account.id,
      afterState: {
        platformKey: account.platformKey,
        accountHandle: account.accountHandle,
        automationEnabled: account.automationEnabled,
        approvalRequired: account.approvalRequired,
        status: account.status,
      },
    });
    this.persist();
    return this.toSocialAccountView(account);
  }

  verifySocialAccountStatus(
    userId: string,
    organizationId: string,
    accountId: string,
    traceId: string
  ): SocialAccountView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:execute', traceId);
    const account = this.db.socialAccounts.find(
      (s) => s.id === accountId && s.organizationId === organizationId
    );
    if (!account) throw new Error('Cuenta social no encontrada.');

    const token = decryptSecret(account.encryptedOauthToken, this.encryptionKey);
    const now = new Date().toISOString();
    account.lastCheckedAt = now;
    if (!token && !account.oauthClientId) {
      account.status = 'pending';
      account.lastError =
        'Sin Client ID ni token OAuth2 configurado. Conecta mediante OAuth2 oficial antes de publicar.';
    } else if (!token) {
      account.status = 'configured';
      account.lastError =
        'Client ID OAuth2 guardado; falta completar autorización OAuth2 para obtener token de acceso.';
    } else {
      // Honestidad técnica: token almacenado y cifrado, verificación de publicación depende del flujo OAuth2 oficial del proveedor
      account.status = 'configured';
      account.lastError = null;
    }

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'social.account.checked',
      resourceType: 'social_account',
      resourceId: account.id,
      traceId,
      metadata: { platformKey: account.platformKey, status: account.status },
    });
    this.persist();
    return this.toSocialAccountView(account);
  }

  // -------------------- MÓDULO PROVEEDORES DE IA --------------------

  private toAiProviderView(item: StoredAiProviderConfig): AiProviderConfigView {
    const decrypted = decryptSecret(item.encryptedApiKey, this.encryptionKey);
    const hasGeminiServer = Boolean(process.env.GEMINI_API_KEY?.trim());
    return {
      id: item.id,
      organizationId: item.organizationId,
      providerId: item.providerId,
      displayName: item.displayName,
      baseUrl: item.baseUrl,
      selectedModel: item.selectedModel,
      availableModels: item.availableModels,
      isDefault: item.isDefault,
      isEnabled: item.isEnabled,
      usesServerEnvKey: item.usesServerEnvKey,
      hasApiKeyConfigured: item.usesServerEnvKey ? hasGeminiServer : Boolean(decrypted),
      maskedApiKey: item.usesServerEnvKey
        ? hasGeminiServer
          ? 'ENV:GEMINI_API_KEY'
          : null
        : maskSecretValue(decrypted),
      status: item.status,
      lastCheckedAt: item.lastCheckedAt,
      lastCheckSummary: item.lastCheckSummary,
      lastError: item.lastError,
      capabilitiesNote: item.capabilitiesNote,
    };
  }

  listAiProviders(userId: string, organizationId: string): AiProviderConfigView[] {
    this.requireOrgPermission(userId, organizationId, 'agents:read');
    this.ensureOrgControlCenterDefaults(organizationId);
    return this.db.aiProviderConfigs
      .filter((p) => p.organizationId === organizationId)
      .map((p) => this.toAiProviderView(p));
  }

  getAiProviderInternal(organizationId: string, providerId: AiProviderId): StoredAiProviderConfig | null {
    this.ensureOrgControlCenterDefaults(organizationId);
    return (
      this.db.aiProviderConfigs.find(
        (p) => p.organizationId === organizationId && p.providerId === providerId
      ) ?? null
    );
  }

  getAiProviderDecryptedKey(organizationId: string, providerId: AiProviderId): string | null {
    const item = this.getAiProviderInternal(organizationId, providerId);
    if (!item || item.usesServerEnvKey) return null;
    return decryptSecret(item.encryptedApiKey, this.encryptionKey);
  }

  updateAiProviderConfig(
    userId: string,
    organizationId: string,
    providerId: AiProviderId,
    patch: {
      baseUrl?: string;
      selectedModel?: string;
      availableModels?: string[];
      isEnabled?: boolean;
      apiKey?: string;
    }
  ): AiProviderConfigView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'agents:manage');
    const item = this.getAiProviderInternal(organizationId, providerId);
    if (!item) throw new Error('Proveedor de IA no encontrado.');

    if (item.usesServerEnvKey && patch.apiKey?.trim()) {
      throw new ForbiddenError(
        'La clave de Google Gemini se gestiona exclusivamente mediante GEMINI_API_KEY en Settings > Secrets del servidor.'
      );
    }

    if (patch.baseUrl !== undefined && !item.usesServerEnvKey) {
      item.baseUrl = patch.baseUrl.trim();
    }
    if (patch.selectedModel !== undefined && patch.selectedModel.trim()) {
      item.selectedModel = patch.selectedModel.trim();
      if (!item.availableModels.includes(item.selectedModel)) {
        item.availableModels.push(item.selectedModel);
      }
    }
    if (patch.availableModels !== undefined && patch.availableModels.length > 0) {
      item.availableModels = patch.availableModels;
    }
    if (patch.isEnabled !== undefined) {
      item.isEnabled = patch.isEnabled;
    }
    if (patch.apiKey !== undefined && patch.apiKey.trim().length > 0) {
      item.encryptedApiKey = encryptSecret(patch.apiKey.trim(), this.encryptionKey);
      item.status = 'configured';
    } else if (!item.usesServerEnvKey && item.baseUrl) {
      item.status = item.encryptedApiKey ? 'configured' : 'pending';
    }
    item.lastError = null;

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: patch.apiKey ? 'ai_provider.key_rotated' : 'ai_provider.updated',
      resourceType: 'ai_provider',
      resourceId: item.id,
      afterState: {
        providerId: item.providerId,
        selectedModel: item.selectedModel,
        isEnabled: item.isEnabled,
        status: item.status,
      },
    });
    this.persist();
    return this.toAiProviderView(item);
  }

  setDefaultAiProvider(
    userId: string,
    organizationId: string,
    providerId: AiProviderId
  ): AiProviderConfigView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'agents:manage');
    this.ensureOrgControlCenterDefaults(organizationId);
    const list = this.db.aiProviderConfigs.filter((p) => p.organizationId === organizationId);
    const target = list.find((p) => p.providerId === providerId);
    if (!target) throw new Error('Proveedor de IA no encontrado.');
    for (const p of list) {
      p.isDefault = p.providerId === providerId;
    }
    target.isEnabled = true;

    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'ai_provider.default_changed',
      resourceType: 'ai_provider',
      resourceId: target.id,
      afterState: { providerId: target.providerId, selectedModel: target.selectedModel },
    });
    this.persist();
    return this.toAiProviderView(target);
  }

  recordAiProviderTestResult(params: {
    organizationId: string;
    providerId: AiProviderId;
    actor: { id: string; email: string; isPlatformAdmin: boolean };
    status: IntegrationStatus;
    summary: string;
    error: string | null;
    traceId: string;
  }): AiProviderConfigView {
    const item = this.getAiProviderInternal(params.organizationId, params.providerId);
    if (!item) throw new Error('Proveedor de IA no encontrado.');
    item.status = params.status;
    item.lastCheckedAt = new Date().toISOString();
    item.lastCheckSummary = params.summary;
    item.lastError = params.error;

    this.appendAudit({
      organizationId: params.organizationId,
      actorType: params.actor.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: params.actor.id,
      actorLabel: params.actor.email,
      action: 'ai_provider.tested',
      resourceType: 'ai_provider',
      resourceId: item.id,
      status: params.status === 'error' ? 'failure' : 'success',
      traceId: params.traceId,
      metadata: { providerId: params.providerId, status: params.status, summary: params.summary },
    });
    this.persist();
    return this.toAiProviderView(item);
  }

  // -------------------- CREDENCIALES ENMASCARADAS --------------------

  listMaskedCredentials(userId: string, organizationId: string) {
    this.requireOrgPermission(userId, organizationId, 'integrations:read');
    this.ensureOrgControlCenterDefaults(organizationId);
    const integrations = this.db.integrations
      .filter((i) => i.organizationId === organizationId)
      .map((i) => this.toIntegrationView(i))
      .map((i) => ({
        scope: 'integration' as const,
        key: i.systemKey,
        label: i.displayName,
        authMode: i.authMode,
        configured: i.hasSecretConfigured,
        maskedValue: i.maskedSecret,
        status: i.status,
      }));
    const n8n = this.toN8nConfigView(this.getN8nConfigInternal(organizationId));
    const socials = this.db.socialAccounts
      .filter((s) => s.organizationId === organizationId)
      .map((s) => this.toSocialAccountView(s))
      .map((s) => ({
        scope: 'social_oauth2' as const,
        key: s.platformKey,
        label: `${s.displayName} (OAuth2)`,
        authMode: 'oauth2',
        configured: s.hasOauthTokenConfigured,
        maskedValue: s.maskedOauthToken,
        status: s.status,
      }));
    const providers = this.db.aiProviderConfigs
      .filter((p) => p.organizationId === organizationId)
      .map((p) => this.toAiProviderView(p))
      .map((p) => ({
        scope: 'ai_provider' as const,
        key: p.providerId,
        label: p.displayName,
        authMode: p.usesServerEnvKey ? 'server_env' : 'api_key',
        configured: p.hasApiKeyConfigured,
        maskedValue: p.maskedApiKey,
        status: p.status,
      }));

    return {
      entries: [
        ...providers,
        {
          scope: 'n8n' as const,
          key: 'n8n_api_key',
          label: 'n8n API Key',
          authMode: 'api_key',
          configured: n8n.hasApiKeyConfigured,
          maskedValue: n8n.maskedApiKey,
          status: n8n.status,
        },
        {
          scope: 'n8n' as const,
          key: 'n8n_webhook_secret',
          label: 'n8n Webhook HMAC Secret',
          authMode: 'hmac',
          configured: n8n.hasWebhookSecretConfigured,
          maskedValue: n8n.maskedWebhookSecret,
          status: n8n.status,
        },
        ...integrations.filter((i) => i.key !== 'google_gemini' && i.key !== 'openai' && i.key !== 'anthropic'),
        ...socials,
      ],
    };
  }

  // -------------------- AUDITORÍA Y RESUMEN --------------------

  getDashboardSummary(userId: string, organizationId: string) {
    const ctx = this.requireOrgPermission(userId, organizationId, 'dashboard:read');
    this.ensureOrgControlCenterDefaults(organizationId);

    const orgAgents = this.db.agents.filter((a) => a.organizationId === organizationId);
    const orgRuns = this.db.agentRuns.filter((r) => r.organizationId === organizationId);
    const orgApprovals = this.db.approvals.filter(
      (a) => a.organizationId === organizationId && a.status === 'pending'
    );
    const orgCoreApprovals = this.db.coreRequests.filter(
      (r) => r.organizationId === organizationId && r.status === 'awaiting_approval'
    );
    const orgIntegrations = this.db.integrations.filter((i) => i.organizationId === organizationId);
    const orgMembers = this.db.memberships.filter(
      (m) => m.organizationId === organizationId && m.status === 'active'
    );
    const orgExecutions = this.db.n8nExecutions.filter((e) => e.organizationId === organizationId);
    const orgSocials = this.db.socialAccounts.filter((s) => s.organizationId === organizationId);
    const orgProviders = this.db.aiProviderConfigs
      .filter((p) => p.organizationId === organizationId)
      .map((p) => this.toAiProviderView(p));
    const n8nConfig = this.toN8nConfigView(this.getN8nConfigInternal(organizationId));
    const supabaseInt = orgIntegrations.find((i) => i.systemKey === 'supabase');

    const orgLogs = this.db.auditLogs.filter((a) => a.organizationId === organizationId);
    const recentAudit = ctx.permissions.has('audit:read') ? orgLogs.slice(0, 10) : [];
    const recentErrors = ctx.permissions.has('audit:read')
      ? orgLogs
          .filter((a) => a.status === 'failure' || a.status === 'denied')
          .slice(0, 6)
      : [];

    const alerts: Array<{ severity: 'info' | 'warning' | 'error'; area: string; message: string }> = [];
    if (n8nConfig.status === 'pending' || n8nConfig.status === 'disconnected') {
      alerts.push({
        severity: 'warning',
        area: 'n8n',
        message: 'Instancia n8n no conectada. Configura la URL base y API Key en el módulo n8n.',
      });
    } else if (n8nConfig.status === 'error') {
      alerts.push({
        severity: 'error',
        area: 'n8n',
        message: n8nConfig.lastError || 'Error de conexión con n8n.',
      });
    }
    if (!process.env.GEMINI_API_KEY?.trim() && !orgProviders.some((p) => p.hasApiKeyConfigured)) {
      alerts.push({
        severity: 'warning',
        area: 'Proveedores IA',
        message: 'Ningún proveedor de IA tiene credencial verificada (GEMINI_API_KEY ausente en servidor).',
      });
    }
    if (!process.env.SUPABASE_URL?.trim() && (!supabaseInt || supabaseInt.status === 'pending')) {
      alerts.push({
        severity: 'info',
        area: 'Supabase',
        message: 'Supabase pendiente de configuración; operando con persistencia local aislada.',
      });
    }
    if (orgApprovals.length + orgCoreApprovals.length > 0) {
      alerts.push({
        severity: 'warning',
        area: 'Aprobaciones HITL',
        message: `Hay ${orgApprovals.length + orgCoreApprovals.length} tarea(s) esperando aprobación humana.`,
      });
    }

    const tokensInputTotal = orgRuns.reduce((sum, r) => sum + (r.tokensInput ?? 0), 0);
    const tokensOutputTotal = orgRuns.reduce((sum, r) => sum + (r.tokensOutput ?? 0), 0);
    const anyProviderConnected = orgProviders.some((p) => p.status === 'connected');
    const anyProviderConfigured = orgProviders.some((p) => p.hasApiKeyConfigured);

    return {
      organization: ctx.organization,
      role: ctx.role,
      systemStatus: {
        nexora: 'connected' as IntegrationStatus,
        n8n: n8nConfig.status,
        supabase: supabaseInt?.status ?? (process.env.SUPABASE_URL ? 'configured' : 'pending'),
        aiProviders: anyProviderConnected
          ? ('connected' as IntegrationStatus)
          : anyProviderConfigured
          ? ('configured' as IntegrationStatus)
          : ('pending' as IntegrationStatus),
      },
      metrics: {
        activeMembers: orgMembers.length,
        activeAgents: orgAgents.filter((a) => a.isActive).length,
        pausedAgents: orgAgents.filter((a) => !a.isActive).length,
        totalRuns: orgRuns.length,
        automationsExecuted: orgExecutions.length + orgRuns.filter((r) => r.toolCalls.some((t) => t.toolName === 'n8n_dispatch' || t.toolName === 'hitl_verified_dispatch')).length,
        pendingApprovals: orgApprovals.length,
        pendingTasks: orgApprovals.length + orgCoreApprovals.length,
        configuredIntegrations: orgIntegrations.filter((i) => i.status !== 'pending' && i.status !== 'disconnected').length,
        totalIntegrations: orgIntegrations.length,
        connectedIntegrations: orgIntegrations.filter((i) => i.status === 'connected').length,
        socialAccountsConnected: orgSocials.filter((s) => s.status === 'connected').length,
        socialAccountsTotal: orgSocials.length,
        recentErrorsCount: recentErrors.length,
        tokensInputTotal,
        tokensOutputTotal,
      },
      alerts,
      recentErrors,
      recentAudit,
    };
  }

  queryAuditLogs(
    userId: string,
    organizationId: string | null,
    filters: { action?: string; status?: AuditStatus; traceId?: string; limit?: number }
  ): AuditLogRecord[] {
    if (organizationId) {
      this.requireOrgPermission(userId, organizationId, 'audit:read');
    } else {
      this.requirePlatformAdmin(userId);
    }

    const limit = Math.min(filters.limit ?? 100, 300);
    return this.db.auditLogs
      .filter((log) => {
        if (organizationId && log.organizationId !== organizationId) return false;
        if (filters.action && !log.action.toLowerCase().includes(filters.action.toLowerCase())) return false;
        if (filters.status && log.status !== filters.status) return false;
        if (filters.traceId && !log.traceId.toLowerCase().includes(filters.traceId.toLowerCase())) return false;
        return true;
      })
      .slice(0, limit);
  }

  recordAuditExport(
    userId: string,
    organizationId: string | null,
    format: 'csv' | 'json',
    rowCount: number
  ): void {
    const user = this.getUserById(userId);
    this.appendAudit({
      organizationId,
      actorType: user?.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: userId,
      actorLabel: user?.email ?? userId,
      action: 'audit.exported',
      resourceType: 'audit_logs',
      metadata: { format, rowCount },
    });
    this.persist();
  }

  // -------------------- NEXORA AUTONOMOUS CORE (FASE 2) --------------------

  listCoreConversations(userId: string, organizationId: string): CoreConversationRecord[] {
    this.requireOrgPermission(userId, organizationId, 'core:read');
    return this.db.coreConversations
      .filter((c) => c.organizationId === organizationId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  createCoreConversation(
    userId: string,
    organizationId: string,
    title: string
  ): CoreConversationRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'core:execute');
    const now = new Date().toISOString();
    const conv: CoreConversationRecord = {
      id: crypto.randomUUID(),
      organizationId,
      userId: ctx.user.id,
      title: title.trim().slice(0, 120) || 'Sesión Autonomous Core',
      createdAt: now,
      updatedAt: now,
    };
    this.db.coreConversations.unshift(conv);
    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'core.conversation.created',
      resourceType: 'core_conversation',
      resourceId: conv.id,
      afterState: { title: conv.title },
    });
    this.persist();
    return conv;
  }

  listCoreRequests(
    userId: string,
    organizationId: string,
    conversationId?: string
  ): CoreRequestRecord[] {
    this.requireOrgPermission(userId, organizationId, 'core:read');
    return this.db.coreRequests
      .filter((r) => {
        if (r.organizationId !== organizationId) return false;
        if (conversationId && r.conversationId !== conversationId) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getCoreRequest(userId: string, organizationId: string, requestId: string): CoreRequestRecord | null {
    this.requireOrgPermission(userId, organizationId, 'core:read');
    return (
      this.db.coreRequests.find(
        (r) => r.id === requestId && r.organizationId === organizationId
      ) ?? null
    );
  }

  saveCoreRequest(record: CoreRequestRecord, actor: { id: string; email: string; isPlatformAdmin: boolean }): CoreRequestRecord {
    const existingIdx = this.db.coreRequests.findIndex(
      (r) => r.id === record.id && r.organizationId === record.organizationId
    );
    if (existingIdx >= 0) {
      this.db.coreRequests[existingIdx] = record;
    } else {
      this.db.coreRequests.unshift(record);
    }

    const conv = this.db.coreConversations.find(
      (c) => c.id === record.conversationId && c.organizationId === record.organizationId
    );
    if (conv) {
      conv.updatedAt = new Date().toISOString();
    }

    const org = this.db.organizations.find((o) => o.id === record.organizationId);
    if (org && existingIdx < 0 && record.executionResult.tokensTotal > 0) {
      org.tokensUsedThisMonth += record.executionResult.tokensTotal;
    }

    this.appendAudit({
      organizationId: record.organizationId,
      actorType: actor.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: actor.id,
      actorLabel: actor.email,
      action: existingIdx < 0 ? 'core.request.planned' : `core.request.${record.status}`,
      resourceType: 'core_request',
      resourceId: record.id,
      status: record.status === 'failed' ? 'failure' : record.status === 'rejected' ? 'denied' : 'success',
      traceId: record.traceId,
      afterState: {
        autonomyLevel: record.autonomyLevel,
        status: record.status,
        intentCategory: record.intentCategory,
        approvalStatus: record.approval.status,
        executed: record.executionResult.executed,
      },
      metadata: {
        analysisMode: record.analysisMode,
        tokensInput: record.executionResult.tokensInput,
        tokensOutput: record.executionResult.tokensOutput,
      },
    });
    this.persist();
    return record;
  }

  updateCoreRequestDecision(params: {
    userId: string;
    organizationId: string;
    requestId: string;
    decision: 'approved' | 'rejected';
    decisionNote?: string;
    traceId?: string;
  }): { request: CoreRequestRecord; ctx: OrgAuthContext } {
    const ctx = this.requireOrgPermission(params.userId, params.organizationId, 'core:approve', params.traceId);
    const reqRecord = this.db.coreRequests.find(
      (r) => r.id === params.requestId && r.organizationId === params.organizationId
    );
    if (!reqRecord) {
      throw new Error('Solicitud de Autonomous Core no encontrada en esta organización.');
    }
    if (reqRecord.approval.status !== 'pending') {
      throw new Error('Esta solicitud ya fue resuelta.');
    }

    // Nivel 4 exige platform_super_admin obligatorio
    if (
      params.decision === 'approved' &&
      (reqRecord.autonomyLevel === 4 || reqRecord.plan.requiresPlatformAdmin) &&
      !ctx.user.isPlatformAdmin
    ) {
      this.appendAudit({
        organizationId: params.organizationId,
        actorType: 'user',
        actorId: ctx.user.id,
        actorLabel: ctx.user.email,
        action: 'core.level4.denied',
        resourceType: 'core_request',
        resourceId: reqRecord.id,
        status: 'denied',
        traceId: params.traceId ?? reqRecord.traceId,
        metadata: { autonomyLevel: reqRecord.autonomyLevel },
      });
      this.persist();
      throw new ForbiddenError(
        'Operación Nivel 4: requiere autorización explícita de un administrador global (platform_super_admin).'
      );
    }

    // Verificar permisos requeridos por el plan antes de aprobar ejecución
    if (params.decision === 'approved') {
      for (const perm of reqRecord.plan.requiredPermissions) {
        if (!ctx.permissions.has(perm)) {
          throw new ForbiddenError(
            `No puedes autorizar este plan porque tu rol no posee el permiso requerido "${perm}".`
          );
        }
      }
    }

    const now = new Date().toISOString();
    const approval: CoreApprovalState = {
      required: true,
      status: params.decision,
      decidedByEmail: ctx.user.email,
      decidedAt: now,
      decisionNote: params.decisionNote?.trim() || null,
    };

    reqRecord.approval = approval;
    reqRecord.updatedAt = now;
    if (params.decision === 'rejected') {
      reqRecord.status = 'rejected';
      reqRecord.executionResult = {
        ...reqRecord.executionResult,
        executed: false,
        completedAt: now,
        summary: `Plan rechazado por ${ctx.user.email}${approval.decisionNote ? `: ${approval.decisionNote}` : '.'}`,
      };
    } else {
      reqRecord.status = 'executing';
    }

    this.appendAudit({
      organizationId: params.organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: params.decision === 'approved' ? 'core.request.approved' : 'core.request.rejected',
      resourceType: 'core_request',
      resourceId: reqRecord.id,
      status: 'success',
      traceId: params.traceId ?? reqRecord.traceId,
      afterState: {
        decision: params.decision,
        autonomyLevel: reqRecord.autonomyLevel,
        decisionNote: approval.decisionNote,
      },
    });
    this.persist();
    return { request: reqRecord, ctx };
  }

  finalizeCoreRequestExecution(params: {
    organizationId: string;
    requestId: string;
    status: 'completed' | 'failed';
    executionResult: CoreExecutionResult;
    actor: { id: string; email: string; isPlatformAdmin: boolean };
  }): CoreRequestRecord {
    const reqRecord = this.db.coreRequests.find(
      (r) => r.id === params.requestId && r.organizationId === params.organizationId
    );
    if (!reqRecord) throw new Error('Solicitud de Autonomous Core no encontrada.');
    reqRecord.status = params.status;
    reqRecord.executionResult = params.executionResult;
    reqRecord.updatedAt = new Date().toISOString();

    this.appendAudit({
      organizationId: params.organizationId,
      actorType: params.actor.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: params.actor.id,
      actorLabel: params.actor.email,
      action: params.status === 'completed' ? 'core.request.executed' : 'core.request.failed',
      resourceType: 'core_request',
      resourceId: reqRecord.id,
      status: params.status === 'completed' ? 'success' : 'failure',
      traceId: reqRecord.traceId,
      metadata: {
        executed: params.executionResult.executed,
        verificationPassed: params.executionResult.verification.passed,
        stepsCount: params.executionResult.steps.length,
        errorMessage: params.executionResult.errorMessage,
      },
    });
    this.persist();
    return reqRecord;
  }

  // -------------------- MFA (AAL1 / AAL2) --------------------

  getMfaStatus(userId: string, aal: 'aal1' | 'aal2' = 'aal1'): MfaStatusView {
    const user = this.getUserById(userId);
    if (!user) throw new Error('Usuario no encontrado.');
    return {
      enrolled: Boolean(user.mfaEnrolled && user.mfaSecret),
      aal: user.mfaEnrolled ? aal : 'aal1',
      secretPreview: null,
    };
  }

  enrollMfa(userId: string): { secret: string; otpauthUri: string } {
    const user = this.getUserById(userId);
    if (!user) throw new Error('Usuario no encontrado.');
    const rawSecret = generateTotpSecret();
    user.mfaSecret = encryptSecret(rawSecret, this.encryptionKey);
    user.mfaEnrolled = false;
    this.persist();
    const label = encodeURIComponent(`NEXORA:${user.email}`);
    const otpauthUri = `otpauth://totp/${label}?secret=${rawSecret}&issuer=NEXORA`;
    return { secret: rawSecret, otpauthUri };
  }

  verifyMfaCode(userId: string, code: string): { verified: boolean; enrolled: boolean; aal: 'aal2' } {
    const user = this.getUserById(userId);
    if (!user) throw new Error('Usuario no encontrado.');
    const rawSecret = decryptSecret(user.mfaSecret, this.encryptionKey);
    if (!rawSecret) {
      throw new Error('Primero debes iniciar el registro MFA para generar un secreto TOTP.');
    }
    if (!verifyTotpCode(rawSecret, code)) {
      throw new ForbiddenError('Código TOTP de 6 dígitos inválido o expirado.');
    }
    user.mfaEnrolled = true;
    this.appendAudit({
      organizationId: null,
      actorType: user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: user.id,
      actorLabel: user.email,
      action: 'auth.mfa.verified',
      resourceType: 'session',
      status: 'success',
    });
    this.persist();
    return { verified: true, enrolled: true, aal: 'aal2' };
  }

  // -------------------- NEXORA v0.2 · PEDIDOS, FALLOS, REINTENTOS, ALERTAS Y REPORTES --------------------

  listIntegrationsHealthForOrg(userId: string, organizationId: string): IntegrationHealthView[] {
    this.requireOrgPermission(userId, organizationId, 'integrations:read');
    return opsEngine.listIntegrationsHealth(this.db, organizationId);
  }

  listOrderSourcesForOrg(userId: string, organizationId: string): OrderSourceRecord[] {
    this.requireOrgPermission(userId, organizationId, 'integrations:read');
    return opsEngine.listOrderSources(this.db, organizationId);
  }

  createOrderSourceForOrg(
    userId: string,
    organizationId: string,
    input: { sourceKey: string; name: string; integrationId?: string | null; integrationKey?: string | null }
  ): OrderSourceRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const created = opsEngine.createOrderSource(
      this.db,
      organizationId,
      input,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return created;
  }

  setOrderSourceActiveForOrg(
    userId: string,
    organizationId: string,
    sourceId: string,
    isActive: boolean
  ): OrderSourceRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const updated = opsEngine.setOrderSourceActive(
      this.db,
      organizationId,
      sourceId,
      isActive,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return updated;
  }

  reportIntegrationHealthForOrg(
    userId: string,
    organizationId: string,
    systemKey: string,
    input: { ok: boolean; errorMessage?: string | null }
  ): IntegrationHealthView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:execute');
    const res = opsEngine.reportIntegrationHealth(
      this.db,
      organizationId,
      systemKey,
      input,
      { id: ctx.user.id, email: ctx.user.email, actorType: 'user' },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  setIntegrationActiveForOrg(
    userId: string,
    organizationId: string,
    systemKey: string,
    isActive: boolean
  ): IntegrationHealthView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const res = opsEngine.setIntegrationActive(
      this.db,
      organizationId,
      systemKey,
      isActive,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  updateIntegrationOpsSettingsForOrg(
    userId: string,
    organizationId: string,
    systemKey: string,
    patch: { expectedIntervalMinutes?: number | null; config?: Record<string, unknown> }
  ): IntegrationHealthView {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const res = opsEngine.updateIntegrationOpsSettings(
      this.db,
      organizationId,
      systemKey,
      patch,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  ingestOrderForOrg(
    userId: string,
    organizationId: string,
    input: {
      source: string;
      externalId: string;
      payload: Record<string, unknown>;
      normalized?: Record<string, unknown> | null;
      runId?: string | null;
      isTest?: boolean;
      receivedAt?: string;
      autoValidate?: boolean;
    }
  ) {
    const ctx = this.requireOrgPermission(userId, organizationId, 'orders:read');
    if (!ctx.permissions.has('integrations:execute') && !ctx.permissions.has('orders:retry') && !ctx.user.isPlatformAdmin) {
      throw new ForbiddenError('Permiso insuficiente para ingerir pedidos.');
    }
    const res = opsEngine.ingestOrder(
      this.db,
      organizationId,
      input,
      { id: ctx.user.id, email: ctx.user.email, actorType: 'user' },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  setOrderStatusForOrg(
    userId: string,
    organizationId: string,
    orderId: string,
    input: {
      newStatus: OrderStatus;
      rejectionCode?: string | null;
      rejectionReason?: string | null;
      validationResult?: ValidationResultPayload | null;
      normalized?: Record<string, unknown> | null;
      runId?: string | null;
      occurredAt?: string;
    }
  ): OrderRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'orders:resolve');
    const order = opsEngine.setOrderStatus(
      this.db,
      organizationId,
      orderId,
      input,
      { id: ctx.user.id, email: ctx.user.email, actorType: 'user' },
      this.appendAudit.bind(this)
    );
    this.persist();
    return order;
  }

  recordOrderFailureForOrg(
    userId: string,
    organizationId: string,
    input: {
      orderId: string;
      stage: string;
      errorClass: ErrorClass;
      errorCode?: string | null;
      errorMessage?: string | null;
      runId?: string | null;
      occurredAt?: string;
      maxRetries?: number;
    }
  ): FailedOrderRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'orders:resolve');
    const failed = opsEngine.recordFailure(
      this.db,
      organizationId,
      input,
      { id: ctx.user.id, email: ctx.user.email, actorType: 'user' },
      this.appendAudit.bind(this)
    );
    this.persist();
    return failed;
  }

  claimRetriesForOrg(
    userId: string,
    organizationId: string,
    workerId = 'n8n-worker',
    limit = 20,
    nowMs = Date.now()
  ): FailedOrderRecord[] {
    this.requireOrgPermission(userId, organizationId, 'orders:retry');
    const claimed = opsEngine.claimRetries(
      this.db,
      organizationId,
      workerId,
      limit,
      nowMs,
      this.appendAudit.bind(this)
    );
    this.persist();
    return claimed;
  }

  simulateRetryWorkerTickForOrg(
    userId: string,
    organizationId: string,
    forceSuccess = true
  ) {
    this.requireOrgPermission(userId, organizationId, 'orders:retry');
    const res = opsEngine.simulateRetryWorkerTick(
      this.db,
      organizationId,
      this.appendAudit.bind(this),
      forceSuccess
    );
    this.persist();
    return res;
  }

  listOrdersForOrg(
    userId: string,
    organizationId: string,
    filters: {
      status?: OrderStatus;
      source?: string;
      from?: string;
      to?: string;
      includeTest?: boolean;
      onlyConflictingDuplicates?: boolean;
      q?: string;
      limit?: number;
      offset?: number;
    }
  ): { items: OrderWithContext[]; total: number } {
    this.requireOrgPermission(userId, organizationId, 'orders:read');
    return opsEngine.listOrdersForOrg(this.db, organizationId, filters);
  }

  getOrderDetailForOrg(
    userId: string,
    organizationId: string,
    orderId: string
  ): {
    order: OrderWithContext;
    duplicates: DuplicateAttemptRecord[];
    failedCases: FailedOrderRecord[];
    attempts: FailedAttemptRecord[];
    timeline: OrderTimelineEvent[];
  } {
    const ctx = this.requireOrgPermission(userId, organizationId, 'orders:read');
    const detail = opsEngine.getOrderDetail(this.db, organizationId, orderId);
    return {
      ...detail,
      timeline: ctx.permissions.has('audit:read') ? detail.timeline : [],
    };
  }

  listFailedOrdersForOrg(
    userId: string,
    organizationId: string,
    filters: {
      status?: FailedStatus;
      errorClass?: ErrorClass;
      stage?: string;
      q?: string;
      limit?: number;
    }
  ) {
    this.requireOrgPermission(userId, organizationId, 'orders:read');
    return opsEngine.listFailedOrdersForOrg(this.db, organizationId, filters);
  }

  requestFailureRetryForOrg(userId: string, organizationId: string, failedOrderId: string): FailedOrderRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'orders:retry');
    const res = opsEngine.requestRetry(
      this.db,
      organizationId,
      failedOrderId,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  requestFailureRetryBulkForOrg(userId: string, organizationId: string, ids: string[]): BulkRetryResult {
    const ctx = this.requireOrgPermission(userId, organizationId, 'orders:retry');
    const res = opsEngine.requestRetryBulk(
      this.db,
      organizationId,
      ids,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  resolveFailureManuallyForOrg(
    userId: string,
    organizationId: string,
    failedOrderId: string,
    input: { resolutionType: 'manually_processed' | 'discarded'; note: string }
  ) {
    const ctx = this.requireOrgPermission(userId, organizationId, 'orders:resolve');
    const res = opsEngine.resolveFailureManually(
      this.db,
      organizationId,
      failedOrderId,
      input,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  listAlertsForOrg(
    userId: string,
    organizationId: string,
    filters: { statusGroup?: 'active' | 'closed' | 'all'; severity?: AlertSeverity; alertType?: AlertType }
  ): { items: AlertRecord[]; activeCount: number } {
    this.requireOrgPermission(userId, organizationId, 'alerts:read');
    return opsEngine.listAlertsForOrg(this.db, organizationId, filters);
  }

  evaluateAlertsForOrg(userId: string, organizationId: string, nowMs = Date.now()) {
    this.requireOrgPermission(userId, organizationId, 'alerts:manage');
    const res = opsEngine.evaluateAlerts(this.db, organizationId, nowMs, this.appendAudit.bind(this));
    this.persist();
    return res;
  }

  acknowledgeAlertForOrg(
    userId: string,
    organizationId: string,
    alertId: string,
    assignToSelf = true
  ): AlertRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'alerts:manage');
    const alert = opsEngine.acknowledgeAlert(
      this.db,
      organizationId,
      alertId,
      assignToSelf,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return alert;
  }

  resolveAlertForOrg(
    userId: string,
    organizationId: string,
    alertId: string,
    note: string
  ): AlertRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'alerts:manage');
    const alert = opsEngine.resolveAlert(
      this.db,
      organizationId,
      alertId,
      note,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return alert;
  }

  listAlertRulesForOrg(userId: string, organizationId: string): AlertRuleRecord[] {
    this.requireOrgPermission(userId, organizationId, 'alerts:read');
    return opsEngine.listAlertRules(this.db, organizationId);
  }

  updateAlertRuleForOrg(
    userId: string,
    organizationId: string,
    alertType: AlertType,
    patch: {
      enabled?: boolean;
      severity?: AlertSeverity | null;
      threshold?: number | null;
      windowMinutes?: number | null;
      cooldownMinutes?: number | null;
      resetToDefault?: boolean;
    }
  ): AlertRuleRecord {
    const ctx = this.requireOrgPermission(userId, organizationId, 'alerts:manage');
    const rule = opsEngine.updateAlertRule(
      this.db,
      organizationId,
      alertType,
      patch,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return rule;
  }

  getOpsDashboardForOrg(
    userId: string,
    organizationId: string,
    params: { from?: string; to?: string; includeTest?: boolean; source?: string }
  ): {
    current: OpsDashboardSummary;
    previous: OpsDashboardSummary;
    timeseries: OrdersTimeseriesPoint[];
    rejections: RejectionByReasonRow[];
    integrationsHealth: IntegrationHealthView[];
    recentActivity: AuditLogRecord[];
  } {
    const ctx = this.requireOrgPermission(userId, organizationId, 'dashboard:read');
    const bundle = opsEngine.getOpsDashboardBundle(this.db, organizationId, params);
    return {
      ...bundle,
      recentActivity: ctx.permissions.has('audit:read') ? bundle.recentActivity : [],
    };
  }

  runOpsReportForOrg(
    userId: string,
    organizationId: string,
    params: {
      type:
        | 'orders_summary'
        | 'orders_volume'
        | 'rejections_by_reason'
        | 'errors_by_integration'
        | 'retries_by_period'
        | 'duplicates_by_period'
        | 'processing_times'
        | 'activity_by_source'
        | 'unresolved_failures';
      from?: string;
      to?: string;
      bucket?: 'hour' | 'day';
      includeTest?: boolean;
    }
  ) {
    this.requireOrgPermission(userId, organizationId, 'dashboard:read');
    return opsEngine.runOpsReport(this.db, organizationId, params);
  }

  globalSearchForOrg(
    userId: string,
    organizationId: string,
    query: string,
    types?: GlobalSearchEntityType[],
    limit = 20
  ): GlobalSearchHit[] {
    const ctx = this.requireOrgPermission(userId, organizationId, 'dashboard:read');
    return opsEngine.globalSearch(
      this.db,
      organizationId,
      query,
      types,
      ctx.permissions.has('audit:read'),
      limit
    );
  }

  logDataExport(
    userId: string,
    organizationId: string,
    input: { entity: string; rowCount: number; filters?: Record<string, unknown> }
  ): void {
    const ctx = this.requireOrgPermission(userId, organizationId, 'dashboard:read');
    this.appendAudit({
      organizationId,
      actorType: ctx.user.isPlatformAdmin ? 'platform_admin' : 'user',
      actorId: ctx.user.id,
      actorLabel: ctx.user.email,
      action: 'DATA_EXPORTED',
      resourceType: input.entity,
      metadata: { rowCount: input.rowCount, filters: input.filters ?? {} },
    });
    this.persist();
  }

  purgeOrderPayloadsForOrg(userId: string, organizationId: string, retentionDays: number) {
    const ctx = this.requireOrgPermission(userId, organizationId, 'org:update');
    const res = opsEngine.purgeOrderPayloads(
      this.db,
      organizationId,
      retentionDays,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  seedDemoOperationsForOrg(userId: string, organizationId: string) {
    const ctx = this.requireOrgPermission(userId, organizationId, 'integrations:manage');
    const res = opsEngine.seedDemoOperationsForOrg(
      this.db,
      organizationId,
      { id: ctx.user.id, email: ctx.user.email },
      this.appendAudit.bind(this)
    );
    this.persist();
    return res;
  }

  getPlatformOverviewForMaster(adminUserId: string): PlatformOverviewRow[] {
    this.requirePlatformAdmin(adminUserId);
    return opsEngine.getPlatformOverview(this.db);
  }
}
