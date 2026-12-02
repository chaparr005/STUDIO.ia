import type {
  AutonomyLevel,
  CoreCodeDiffPreview,
  CoreVerificationCheck,
  NexoraEnv,
  PermissionCode,
} from '../../src/shared/nexoraTypes.ts';

/**
 * Contratos de preparación arquitectónica (Fase 2) para las siguientes fases:
 * - Fase 3: NEXORA Builder (entorno aislado, diffs, rollback, evaluación OpenHands)
 * - Fase 4: NEXORA Knowledge Network (4 niveles de visibilidad, embeddings, pgvector)
 * - Fase 6: NEXORA AI Gateway (multiproveedor, LiteLLM, presupuestos y circuit breakers)
 */

// -------------------- FASE 3: NEXORA BUILDER --------------------

export interface BuilderSandboxSession {
  sandboxId: string;
  organizationId: string;
  environment: NexoraEnv;
  gitBranch: string | null;
  restorePointId: string;
  createdAt: string;
  status: 'prepared' | 'running_checks' | 'awaiting_approval' | 'applied' | 'reverted';
}

export interface BuilderExecutionReport {
  sandboxId: string;
  diffs: CoreCodeDiffPreview[];
  checks: CoreVerificationCheck[];
  commitReady: boolean;
  requiresHumanApproval: true;
  minimumAutonomyLevel: AutonomyLevel;
}

export interface NexoraBuilderAdapter {
  readonly engineName: 'workspace_sandbox' | 'openhands_external';
  isAvailable(): Promise<{ available: boolean; reason: string }>;
  createIsolatedProposal(params: {
    organizationId: string;
    requestId: string;
    prompt: string;
    targetFiles: string[];
  }): Promise<BuilderExecutionReport>;
}

// -------------------- FASE 4: KNOWLEDGE NETWORK --------------------

export type KnowledgeScope =
  | 'platform_global'
  | 'organization_private'
  | 'agent_private'
  | 'shared_authorized';

export interface KnowledgeDocumentDraft {
  id: string;
  scope: KnowledgeScope;
  organizationId: string | null;
  agentId: string | null;
  title: string;
  sourcePath?: string;
  content: string;
  version: number;
  tags: string[];
}

export interface KnowledgeQueryRequest {
  organizationId: string;
  actorUserId: string;
  agentId?: string;
  query: string;
  allowedScopes: KnowledgeScope[];
  topK: number;
}

export interface KnowledgeQueryMatch {
  documentId: string;
  title: string;
  scope: KnowledgeScope;
  excerpt: string;
  similarityScore: number;
}

export interface KnowledgeNetworkProvider {
  searchAuthorizedKnowledge(req: KnowledgeQueryRequest): Promise<KnowledgeQueryMatch[]>;
}

// -------------------- FASE 6: AI GATEWAY MULTIPROVEEDOR --------------------

export type AiProviderId = 'gemini' | 'openai' | 'anthropic' | 'openai_compatible' | 'local' | 'litellm';

export interface AiProviderRouteConfig {
  provider: AiProviderId;
  model: string;
  priority: number;
  enabled: boolean;
  configuredInEnv: boolean;
}

export interface AiGatewayUsageTelemetry {
  provider: AiProviderId;
  model: string;
  tokensInput: number;
  tokensOutput: number;
  tokensTotal: number;
  estimatedCostUsd: number;
  latencyMs: number;
  fallbackUsed: boolean;
}

export interface AiGatewayPolicy {
  organizationId: string;
  monthlyTokenLimit: number;
  tokensUsedThisMonth: number;
  maxCostPerRunUsd: number;
  allowFallbackOnQuotaOrError: boolean;
  requiredPermission: PermissionCode;
}
