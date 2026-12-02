export const PERMISSIONS = {
  ORG_READ: 'org:read',
  ORG_UPDATE: 'org:update',
  ORG_BILLING: 'org:billing',
  MEMBERS_READ: 'members:read',
  MEMBERS_INVITE: 'members:invite',
  MEMBERS_MANAGE: 'members:manage',
  ROLES_READ: 'roles:read',
  ROLES_MANAGE: 'roles:manage',
  DASHBOARD_READ: 'dashboard:read',
  AGENTS_READ: 'agents:read',
  AGENTS_EXECUTE: 'agents:execute',
  AGENTS_MANAGE: 'agents:manage',
  AGENTS_APPROVE: 'agents:approve',
  INTEGRATIONS_READ: 'integrations:read',
  INTEGRATIONS_EXECUTE: 'integrations:execute',
  INTEGRATIONS_MANAGE: 'integrations:manage',
  AUDIT_READ: 'audit:read',
  CORE_READ: 'core:read',
  CORE_EXECUTE: 'core:execute',
  CORE_APPROVE: 'core:approve',
  ORDERS_READ: 'orders:read',
  ORDERS_RETRY: 'orders:retry',
  ORDERS_RESOLVE: 'orders:resolve',
  ALERTS_READ: 'alerts:read',
  ALERTS_MANAGE: 'alerts:manage',
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export type NexoraEnv = 'development' | 'staging' | 'production';

export type OrgPlan = 'starter' | 'growth' | 'enterprise';
export type OrgStatus = 'active' | 'suspended';
export type MemberStatus = 'invited' | 'active' | 'suspended';
export type AgentType = 'conversational' | 'operational' | 'event_driven' | 'hitl_supervised';
export type AgentRunStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type IntegrationSystemKey = string;
export type IntegrationCategory =
  | 'business_app'
  | 'automation'
  | 'database'
  | 'devtools'
  | 'ai_provider'
  | 'custom';

export type IntegrationStatus =
  | 'pending'
  | 'disconnected'
  | 'configured'
  | 'connected'
  | 'error'
  | 'disabled';

export type AuditStatus = 'success' | 'denied' | 'failure';
export type ActorType = 'user' | 'agent' | 'api_client' | 'system' | 'platform_admin' | 'n8n' | 'scheduler';

export interface PermissionDefinition {
  code: PermissionCode;
  module:
    | 'org'
    | 'members'
    | 'rbac'
    | 'dashboard'
    | 'agents'
    | 'integrations'
    | 'audit'
    | 'core'
    | 'orders'
    | 'alerts';
  description: string;
}

export interface RoleRecord {
  id: string;
  organizationId: string | null;
  slug: string;
  name: string;
  description: string;
  isSystem: boolean;
  rank: number;
  permissions: PermissionCode[];
  createdAt: string;
}

export interface OrganizationRecord {
  id: string;
  slug: string;
  name: string;
  plan: OrgPlan;
  status: OrgStatus;
  isTest?: boolean;
  timezone?: string;
  settings?: Record<string, unknown>;
  suspendedAt?: string | null;
  monthlyTokenLimit: number;
  tokensUsedThisMonth: number;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationMemberView {
  id: string;
  organizationId: string;
  userId: string;
  email: string;
  fullName: string;
  roleId: string;
  roleName: string;
  roleSlug: string;
  isSystemRole: boolean;
  status: MemberStatus;
  createdAt: string;
}

export type AiProviderId =
  | 'google_gemini'
  | 'openai'
  | 'anthropic'
  | 'openai_compatible'
  | 'local';

export interface AiAgentRecord {
  id: string;
  organizationId: string;
  name: string;
  description: string;
  agentType: AgentType;
  provider: 'gemini' | AiProviderId;
  model: string;
  systemPrompt: string;
  allowedTools: string[];
  n8nWorkflowPath: string | null;
  requiresApproval: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface AgentToolCallLog {
  toolName: string;
  args: Record<string, unknown>;
  resultSummary: string;
  requiresApproval: boolean;
}

export interface AgentRunRecord {
  id: string;
  organizationId: string;
  agentId: string;
  agentName: string;
  actorUserId: string;
  traceId: string;
  status: AgentRunStatus;
  inputPrompt: string;
  outputText: string | null;
  errorMessage: string | null;
  toolCalls: AgentToolCallLog[];
  tokensInput?: number;
  tokensOutput?: number;
  tokensUsed: number;
  createdAt: string;
  completedAt: string | null;
}

export interface AgentApprovalRecord {
  id: string;
  organizationId: string;
  runId: string;
  agentName: string;
  requestedAction: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected';
  decidedByEmail: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface IntegrationConnectionView {
  id: string;
  organizationId: string;
  systemKey: IntegrationSystemKey;
  displayName: string;
  description: string;
  category: IntegrationCategory;
  isCustom: boolean;
  baseUrl: string;
  authMode: 'api_key' | 'hmac' | 'oauth2_bearer';
  hasSecretConfigured: boolean;
  maskedSecret: string | null;
  scopes: string[];
  status: IntegrationStatus;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
  lastError: string | null;
}

export interface N8nInstanceConfigView {
  baseUrl: string;
  editorUrl: string | null;
  hasApiKeyConfigured: boolean;
  maskedApiKey: string | null;
  hasWebhookSecretConfigured: boolean;
  maskedWebhookSecret: string | null;
  status: IntegrationStatus;
  lastCheckedAt: string | null;
  lastCheckSummary: string | null;
  lastError: string | null;
}

export interface N8nWorkflowRecord {
  id: string;
  organizationId: string;
  externalWorkflowId: string | null;
  name: string;
  active: boolean;
  webhookUrl: string | null;
  linkedAgentId: string | null;
  linkedIntegrationKey: string | null;
  source: 'n8n_api' | 'nexora_link';
  updatedAt: string;
  lastSyncedAt: string | null;
}

export interface N8nExecutionRecord {
  id: string;
  organizationId: string;
  workflowId: string;
  workflowName: string;
  status: 'success' | 'error' | 'running' | 'waiting' | 'unknown';
  startedAt: string;
  finishedAt: string | null;
  summary: string;
  errorMessage: string | null;
  source: 'n8n_api' | 'nexora_webhook';
}

export type SocialPlatformKey =
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'youtube'
  | 'x'
  | 'linkedin'
  | string;

export interface SocialAccountView {
  id: string;
  organizationId: string;
  platformKey: SocialPlatformKey;
  displayName: string;
  accountHandle: string;
  authMode: 'oauth2';
  oauthClientId: string;
  oauthAuthorizeUrl: string;
  hasOauthTokenConfigured: boolean;
  maskedOauthToken: string | null;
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

export interface AiProviderConfigView {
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
  hasApiKeyConfigured: boolean;
  maskedApiKey: string | null;
  status: IntegrationStatus;
  lastCheckedAt: string | null;
  lastCheckSummary: string | null;
  lastError: string | null;
  capabilitiesNote: string;
}

export interface AuditLogRecord {
  id: string;
  occurredAt: string;
  organizationId: string | null;
  organizationName: string | null;
  actorType: ActorType;
  actorId: string;
  actorLabel: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  status: AuditStatus;
  traceId: string;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
}

export interface AuthenticatedSessionInfo {
  user: {
    id: string;
    email: string;
    fullName: string;
    isPlatformAdmin: boolean;
  };
  environment: NexoraEnv;
  organizations: Array<{
    organization: OrganizationRecord;
    role: RoleRecord;
    permissions: PermissionCode[];
  }>;
}

// -------------------- NEXORA AUTONOMOUS CORE (FASE 2) --------------------

export type AutonomyLevel = 1 | 2 | 3 | 4;

export type CoreRequestStatus =
  | 'planned'
  | 'awaiting_approval'
  | 'approved'
  | 'executing'
  | 'completed'
  | 'rejected'
  | 'failed';

export type CoreActionKind =
  | 'inspect_workspace'
  | 'audit_code_and_security'
  | 'diagnose_integrations'
  | 'diagnose_n8n'
  | 'create_agent'
  | 'create_organization'
  | 'trigger_integration_sync'
  | 'register_integration'
  | 'register_social_platform'
  | 'create_automation_link'
  | 'prepare_builder_blueprint';

export interface CoreProposedAction {
  id: string;
  kind: CoreActionKind;
  title: string;
  description: string;
  targetModule: string;
  autonomyLevel: AutonomyLevel;
  parameters: Record<string, unknown>;
}

export interface CoreCodeDiffPreview {
  filePath: string;
  changeType: 'create' | 'modify' | 'analyze';
  summary: string;
  diffPreview: string;
}

export interface CoreExecutionPlan {
  summary: string;
  rationale: string;
  proposedActions: CoreProposedAction[];
  affectedFiles: string[];
  affectedModules: string[];
  requiredPermissions: PermissionCode[];
  requiresPlatformAdmin: boolean;
  risks: string[];
  testsToRun: string[];
  requiresAdditionalAuthorization: boolean;
  authorizationReason: string | null;
  builderBlueprints: CoreCodeDiffPreview[];
}

export interface CoreVerificationCheck {
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  detail: string;
}

export interface CoreExecutionStepResult {
  actionId: string;
  kind: CoreActionKind;
  title: string;
  status: 'completed' | 'failed' | 'skipped';
  detail: string;
  data?: Record<string, unknown>;
}

export interface CoreExecutionResult {
  executed: boolean;
  startedAt: string | null;
  completedAt: string | null;
  summary: string;
  steps: CoreExecutionStepResult[];
  verification: {
    passed: boolean;
    checks: CoreVerificationCheck[];
  };
  errorMessage: string | null;
  tokensInput: number;
  tokensOutput: number;
  tokensTotal: number;
}

export interface CoreApprovalState {
  required: boolean;
  status: 'not_required' | 'pending' | 'approved' | 'rejected';
  decidedByEmail: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

export interface CoreConversationRecord {
  id: string;
  organizationId: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface CoreRequestRecord {
  id: string;
  conversationId: string;
  organizationId: string;
  actorUserId: string;
  actorEmail: string;
  traceId: string;
  prompt: string;
  understoodIntent: string;
  intentCategory:
    | 'architecture_analysis'
    | 'code_evolution'
    | 'agent_creation'
    | 'organization_provisioning'
    | 'integration_diagnostics'
    | 'optimization_review'
    | 'general_operation';
  analysisMode: 'gemini_assisted' | 'deterministic_inspector';
  autonomyLevel: AutonomyLevel;
  status: CoreRequestStatus;
  plan: CoreExecutionPlan;
  approval: CoreApprovalState;
  executionResult: CoreExecutionResult;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceArchitectureSnapshot {
  scannedAt: string;
  workspaceRootName: string;
  gitConnected: boolean;
  environment: NexoraEnv;
  geminiConfigured: boolean;
  supabaseConfigured: boolean;
  n8nConfigured: boolean;
  dependencies: string[];
  filesCount: number;
  filesByArea: {
    server: string[];
    frontend: string[];
    database: string[];
    tests: string[];
    docs: string[];
  };
  apiRoutesCount: number;
  apiRoutesSample: string[];
  findings: Array<{
    severity: 'info' | 'warning';
    area: string;
    message: string;
  }>;
  readiness: {
    autonomousCore: 'active';
    nexoraBuilder: 'blueprint_ready_no_git_remote';
    knowledgeNetwork: 'interface_ready_pending_pgvector';
    aiGateway: 'gemini_ready_extensible_providers';
  };
}

// -------------------- NEXORA v0.2 · PEDIDOS, FALLOS, REINTENTOS, ALERTAS Y REPORTES --------------------

export type OrderStatus =
  | 'received'
  | 'validated'
  | 'rejected'
  | 'processing'
  | 'processed'
  | 'failed'
  | 'discarded';

export type FailedStatus =
  | 'pending'
  | 'retry_requested'
  | 'retrying'
  | 'resolved'
  | 'abandoned';

export type ErrorClass = 'transient' | 'permanent' | 'unknown';
export type AttemptTrigger = 'initial' | 'auto' | 'manual';
export type AttemptOutcome = 'in_progress' | 'failed' | 'succeeded';
export type HealthStatus = 'unknown' | 'healthy' | 'degraded' | 'down' | 'inactive';

export type AlertType =
  | 'error_accumulation'
  | 'integration_inactive'
  | 'order_stuck'
  | 'retries_exhausted'
  | 'repeated_error'
  | 'connection_problem'
  | 'duplicate_conflict';

export type AlertSeverity = 'low' | 'medium' | 'high' | 'critical';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved' | 'auto_resolved';
export type AbandonedReason = 'max_retries' | 'permanent_error';
export type ResolutionType = 'retry_completed' | 'manually_processed' | 'discarded';

export type V02AuditEventType =
  | 'ORDER_RECEIVED'
  | 'ORDER_VALIDATED'
  | 'ORDER_REJECTED'
  | 'DUPLICATE_DETECTED'
  | 'ORDER_PROCESSING'
  | 'ORDER_PROCESSED'
  | 'ERROR'
  | 'RETRY_REQUESTED'
  | 'RETRY_STARTED'
  | 'RETRY_SUCCEEDED'
  | 'RETRY_EXHAUSTED'
  | 'FAILURE_RESOLVED_MANUALLY'
  | 'ALERT_RAISED'
  | 'ALERT_ACKNOWLEDGED'
  | 'ALERT_RESOLVED'
  | 'ALERT_RULE_UPDATED'
  | 'USER_ROLE_CHANGED'
  | 'MEMBER_INVITED'
  | 'MEMBER_ADDED'
  | 'MEMBER_REMOVED'
  | 'MEMBER_SUSPENDED'
  | 'MEMBER_REACTIVATED'
  | 'ORG_CREATED'
  | 'ORG_UPDATED'
  | 'ORG_SUSPENDED'
  | 'ORG_REACTIVATED'
  | 'INTEGRATION_CREATED'
  | 'INTEGRATION_UPDATED'
  | 'INTEGRATION_ACTIVATED'
  | 'INTEGRATION_DEACTIVATED'
  | 'INTEGRATION_SECRET_ROTATED'
  | 'SOURCE_CREATED'
  | 'SOURCE_UPDATED'
  | 'DATA_EXPORTED'
  | 'PAYLOAD_PURGED'
  | 'LEGACY_IMPORT';

export interface OrderSourceRecord {
  id: string;
  organizationId: string;
  integrationId: string | null;
  integrationKey: string | null;
  sourceKey: string;
  name: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IntegrationHealthView {
  integrationId: string;
  systemKey: string;
  displayName: string;
  provider: string;
  isActive: boolean;
  healthStatus: HealthStatus;
  expectedIntervalMinutes: number | null;
  lastActivityAt: string | null;
  lastReceivedAt: string | null;
  lastErrorAt: string | null;
  lastErrorMessage: string | null;
  consecutiveErrors: number;
  hasSecret: boolean;
  sources: OrderSourceRecord[];
  config: Record<string, unknown>;
}

export interface ValidationCheckItem {
  rule: string;
  passed: boolean;
  message?: string;
}

export interface ValidationResultPayload {
  passed: boolean;
  checks: ValidationCheckItem[];
}

export interface OrderRecord {
  id: string;
  organizationId: string;
  source: string;
  externalId: string;
  status: OrderStatus;
  rejectionCode: string | null;
  rejectionReason: string | null;
  validationResult: ValidationResultPayload | null;
  payload: Record<string, unknown>;
  normalized: Record<string, unknown> | null;
  payloadHash: string;
  payloadPurgedAt: string | null;
  runId: string | null;
  isTest: boolean;
  receivedAt: string;
  validatedAt: string | null;
  processingStartedAt: string | null;
  processedAt: string | null;
  statusChangedAt: string;
  duplicateCount: number;
  lastDuplicateAt: string | null;
  hasConflictingDuplicate: boolean;
  updatedAt: string;
}

export interface OrderWithContext extends OrderRecord {
  integrationId: string | null;
  integrationName: string | null;
  hasOpenFailure: boolean;
  openFailedOrderId: string | null;
}

export interface DuplicateAttemptRecord {
  id: number;
  organizationId: string;
  orderId: string;
  source: string;
  externalId: string;
  runId: string | null;
  payloadHash: string;
  samePayload: boolean;
  payload: Record<string, unknown> | null;
  isTest: boolean;
  receivedAt: string;
}

export interface FailedOrderRecord {
  id: string;
  organizationId: string;
  orderId: string;
  externalId?: string;
  source?: string;
  integrationId?: string | null;
  integrationName?: string | null;
  stage: string;
  errorClass: ErrorClass;
  errorCode: string | null;
  errorMessage: string | null;
  status: FailedStatus;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string | null;
  abandonedReason: AbandonedReason | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  retryRequestedBy: string | null;
  retryRequestedByEmail?: string | null;
  retryRequestedAt: string | null;
  runId: string | null;
  firstErrorAt: string;
  lastErrorAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolvedByEmail?: string | null;
  resolutionType: ResolutionType | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FailedAttemptRecord {
  id: number;
  organizationId: string;
  failedOrderId: string;
  attemptNo: number;
  triggerType: AttemptTrigger;
  stage: string;
  outcome: AttemptOutcome;
  errorClass: ErrorClass | null;
  errorCode: string | null;
  errorMessage: string | null;
  runId: string | null;
  requestedBy: string | null;
  requestedByEmail?: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface AlertRecord {
  id: string;
  organizationId: string;
  alertType: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  title: string;
  description: string | null;
  entityType: string | null;
  entityId: string | null;
  dedupeKey: string;
  occurrenceCount: number;
  suppressedCount: number;
  suggestedAction: string | null;
  details: Record<string, unknown>;
  firstSeenAt: string;
  lastSeenAt: string;
  assignedTo: string | null;
  assignedToEmail?: string | null;
  acknowledgedBy: string | null;
  acknowledgedByEmail?: string | null;
  acknowledgedAt: string | null;
  resolvedBy: string | null;
  resolvedByEmail?: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AlertRuleRecord {
  organizationId: string;
  alertType: AlertType;
  enabled: boolean;
  severity: AlertSeverity | null;
  threshold: number | null;
  windowMinutes: number | null;
  cooldownMinutes: number | null;
  updatedBy: string | null;
  updatedAt: string;
}

export interface OrderTimelineEvent {
  eventAt: string;
  eventType: string;
  runId: string | null;
  actorType: ActorType;
  actorLabel: string;
  details: Record<string, unknown>;
  msSincePrevious: number | null;
}

export interface OpsDashboardSummary {
  received: number;
  processed: number;
  rejected: number;
  failed: number;
  discarded: number;
  pending: number;
  duplicates: number;
  conflictingDuplicates: number;
  successRate: number | null;
  rejectionRate: number | null;
  avgProcessingSeconds: number | null;
  p95ProcessingSeconds: number | null;
  openFailures: number;
  activeAlerts: number;
}

export interface OrdersTimeseriesPoint {
  bucket: string;
  received: number;
  processed: number;
  rejected: number;
  failed: number;
  avgProcessingSeconds: number | null;
}

export interface RejectionByReasonRow {
  rejectionCode: string;
  reasonSample: string;
  total: number;
  pct: number;
}

export interface ErrorsByIntegrationRow {
  integrationId: string | null;
  integrationName: string;
  failedAttempts: number;
  affectedOrders: number;
  permanentErrors: number;
  otherErrors: number;
}

export interface RetriesByPeriodPoint {
  bucket: string;
  retryAttempts: number;
  manualRetries: number;
  autoRetries: number;
  succeeded: number;
  failed: number;
}

export interface DuplicatesByPeriodPoint {
  bucket: string;
  duplicates: number;
  conflicting: number;
}

export interface ActivityBySourceRow {
  source: string;
  received: number;
  processed: number;
  rejected: number;
  failed: number;
  duplicates: number;
}

export type GlobalSearchEntityType = 'order' | 'error' | 'integration' | 'audit' | 'alert';

export interface GlobalSearchHit {
  entityType: GlobalSearchEntityType;
  entityId: string;
  title: string;
  subtitle: string;
  status: string;
  occurredAt: string;
  orderId: string | null;
}

export interface PlatformOverviewRow {
  organizationId: string;
  name: string;
  slug: string;
  isActive: boolean;
  isTest: boolean;
  timezone: string;
  activeMembers: number;
  orders24h: number;
  openFailures: number;
  openAlerts: number;
  lastOrderAt: string | null;
}

export interface BulkRetryResult {
  requested: number;
  skipped: Array<{ id: string; reason: string }>;
}

export interface MfaStatusView {
  enrolled: boolean;
  aal: 'aal1' | 'aal2';
  secretPreview?: string | null;
}

