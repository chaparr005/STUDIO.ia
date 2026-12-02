import crypto from 'node:crypto';
import type {
  AbandonedReason,
  ActivityBySourceRow,
  ActorType,
  AlertRecord,
  AlertRuleRecord,
  AlertSeverity,
  AlertStatus,
  AlertType,
  AttemptTrigger,
  AuditLogRecord,
  AuditStatus,
  BulkRetryResult,
  DuplicateAttemptRecord,
  DuplicatesByPeriodPoint,
  ErrorClass,
  ErrorsByIntegrationRow,
  FailedAttemptRecord,
  FailedOrderRecord,
  FailedStatus,
  GlobalSearchEntityType,
  GlobalSearchHit,
  HealthStatus,
  IntegrationHealthView,
  IntegrationStatus,
  OpsDashboardSummary,
  OrderRecord,
  OrderSourceRecord,
  OrderStatus,
  OrdersTimeseriesPoint,
  OrderTimelineEvent,
  OrderWithContext,
  OrganizationRecord,
  PlatformOverviewRow,
  RejectionByReasonRow,
  ResolutionType,
  RetriesByPeriodPoint,
  ValidationResultPayload,
} from '../../src/shared/nexoraTypes.ts';
import { canonicalJsonHash } from '../security/crypto.ts';

export interface OpsIntegrationLike {
  id: string;
  organizationId: string;
  systemKey: string;
  displayName: string;
  description: string;
  category?: string;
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

export interface OpsDbSlice {
  users: Array<{ id: string; email: string; fullName: string; isPlatformAdmin: boolean }>;
  organizations: OrganizationRecord[];
  memberships: Array<{ organizationId: string; userId: string; status: string }>;
  integrations: OpsIntegrationLike[];
  auditLogs: AuditLogRecord[];
  orderSources: OrderSourceRecord[];
  orders: OrderRecord[];
  duplicateAttempts: DuplicateAttemptRecord[];
  failedOrders: FailedOrderRecord[];
  failedOrderAttempts: FailedAttemptRecord[];
  alerts: AlertRecord[];
  alertRules: AlertRuleRecord[];
}

export type AuditAppender = (params: {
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
}) => AuditLogRecord;

export interface OpsActor {
  id: string;
  email: string;
  actorType?: ActorType;
}

const SECRET_IN_CONFIG_RE =
  /(secret|passw|token|api[_-]?key|authorization|bearer|private[_-]?key)/i;

const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  received: ['validated', 'rejected', 'failed'],
  validated: ['processing', 'failed'],
  processing: ['processed', 'failed'],
  failed: ['received', 'validated', 'processing', 'processed', 'discarded'],
  rejected: [],
  processed: [],
  discarded: [],
};

export const ALERT_RULE_DEFAULTS: Record<
  AlertType,
  { severity: AlertSeverity; threshold: number; windowMinutes: number; cooldownMinutes: number }
> = {
  error_accumulation: { severity: 'high', threshold: 10, windowMinutes: 60, cooldownMinutes: 60 },
  integration_inactive: { severity: 'medium', threshold: 1, windowMinutes: 60, cooldownMinutes: 60 },
  order_stuck: { severity: 'high', threshold: 1, windowMinutes: 60, cooldownMinutes: 60 },
  retries_exhausted: { severity: 'high', threshold: 1, windowMinutes: 60, cooldownMinutes: 60 },
  repeated_error: { severity: 'medium', threshold: 5, windowMinutes: 60, cooldownMinutes: 60 },
  connection_problem: { severity: 'high', threshold: 1, windowMinutes: 15, cooldownMinutes: 60 },
  duplicate_conflict: { severity: 'medium', threshold: 1, windowMinutes: 1440, cooldownMinutes: 60 },
};

const SEVERITY_RANK: Record<AlertSeverity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export function assertConfigHasNoSecrets(config: Record<string, unknown>): void {
  const walk = (val: unknown, keyPath: string): void => {
    if (keyPath && SECRET_IN_CONFIG_RE.test(keyPath)) {
      throw new Error('Las credenciales no se guardan aquí. Use Rotar credencial.');
    }
    if (typeof val === 'string' && SECRET_IN_CONFIG_RE.test(val)) {
      throw new Error('Las credenciales no se guardan aquí. Use Rotar credencial.');
    }
    if (Array.isArray(val)) {
      val.forEach((item, idx) => walk(item, `${keyPath}[${idx}]`));
    } else if (val && typeof val === 'object') {
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        walk(v, k);
      }
    }
  };
  walk(config, '');
}

export function validateIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isOrgActive(org: OrganizationRecord): boolean {
  return org.status !== 'suspended' && !org.suspendedAt;
}

export function ensureV02OrgDefaults(db: OpsDbSlice, orgId: string): void {
  const org = db.organizations.find((o) => o.id === orgId);
  if (org) {
    if (!org.timezone) org.timezone = 'UTC';
    if (org.isTest === undefined) org.isTest = false;
    if (!org.settings) org.settings = {};
  }
  for (const integ of db.integrations) {
    if (integ.organizationId !== orgId) continue;
    if (integ.isActive === undefined) integ.isActive = integ.status !== 'disabled';
    if (!integ.healthStatus) {
      integ.healthStatus =
        integ.isActive === false
          ? 'inactive'
          : integ.status === 'connected'
          ? 'healthy'
          : integ.status === 'error'
          ? 'degraded'
          : 'unknown';
    }
    if (integ.consecutiveErrors === undefined) integ.consecutiveErrors = 0;
    if (integ.expectedIntervalMinutes === undefined) integ.expectedIntervalMinutes = null;
    if (!integ.config) integ.config = {};
  }
}

function nextAttemptSeq(db: OpsDbSlice): number {
  const maxDup = db.duplicateAttempts.reduce((m, d) => Math.max(m, d.id), 0);
  const maxAtt = db.failedOrderAttempts.reduce((m, a) => Math.max(m, a.id), 0);
  return Math.max(maxDup, maxAtt) + 1;
}

function computeNextRetryAt(retryCount: number, nowMs = Date.now()): string {
  const baseMs = 5 * 60_000 * Math.pow(2, Math.max(0, retryCount));
  const cappedMs = Math.min(6 * 3600_000, baseMs);
  const jitteredMs = Math.round(cappedMs * (0.9 + Math.random() * 0.2));
  return new Date(nowMs + jitteredMs).toISOString();
}

function resolveIntegrationForOrder(db: OpsDbSlice, orgId: string, sourceKey: string): OpsIntegrationLike | null {
  const src = db.orderSources.find((s) => s.organizationId === orgId && s.sourceKey === sourceKey);
  if (!src) return null;
  if (src.integrationId) {
    return db.integrations.find((i) => i.id === src.integrationId && i.organizationId === orgId) ?? null;
  }
  if (src.integrationKey) {
    return db.integrations.find((i) => i.systemKey === src.integrationKey && i.organizationId === orgId) ?? null;
  }
  return null;
}

export function listIntegrationsHealth(db: OpsDbSlice, orgId: string): IntegrationHealthView[] {
  ensureV02OrgDefaults(db, orgId);
  return db.integrations
    .filter((i) => i.organizationId === orgId)
    .map((integ) => ({
      integrationId: integ.id,
      systemKey: integ.systemKey,
      displayName: integ.displayName,
      provider: integ.category ?? 'business_app',
      isActive: integ.isActive !== false && integ.status !== 'disabled',
      healthStatus: integ.healthStatus ?? 'unknown',
      expectedIntervalMinutes: integ.expectedIntervalMinutes ?? null,
      lastActivityAt: integ.lastActivityAt ?? integ.lastSyncAt ?? null,
      lastReceivedAt: integ.lastReceivedAt ?? null,
      lastErrorAt: integ.lastErrorAt ?? null,
      lastErrorMessage: integ.lastError ?? null,
      consecutiveErrors: integ.consecutiveErrors ?? 0,
      hasSecret: Boolean(integ.secretValue || (integ.systemKey === 'google_gemini' && process.env.GEMINI_API_KEY?.trim())),
      sources: db.orderSources.filter(
        (s) => s.organizationId === orgId && (s.integrationId === integ.id || s.integrationKey === integ.systemKey)
      ),
      config: integ.config ?? {},
    }));
}

export function listOrderSources(db: OpsDbSlice, orgId: string): OrderSourceRecord[] {
  return db.orderSources
    .filter((s) => s.organizationId === orgId)
    .sort((a, b) => a.sourceKey.localeCompare(b.sourceKey));
}

export function createOrderSource(
  db: OpsDbSlice,
  orgId: string,
  input: { sourceKey: string; name: string; integrationId?: string | null; integrationKey?: string | null },
  actor: OpsActor,
  appendAudit: AuditAppender
): OrderSourceRecord {
  const cleanKey = input.sourceKey.trim();
  if (!cleanKey) throw new Error('sourceKey es obligatorio.');
  if (db.orderSources.some((s) => s.organizationId === orgId && s.sourceKey === cleanKey)) {
    throw new Error(`La fuente "${cleanKey}" ya existe en esta organización.`);
  }
  let integ: OpsIntegrationLike | undefined;
  if (input.integrationId) {
    integ = db.integrations.find((i) => i.id === input.integrationId && i.organizationId === orgId);
  } else if (input.integrationKey) {
    integ = db.integrations.find((i) => i.systemKey === input.integrationKey && i.organizationId === orgId);
  }
  const now = new Date().toISOString();
  const src: OrderSourceRecord = {
    id: crypto.randomUUID(),
    organizationId: orgId,
    integrationId: integ?.id ?? null,
    integrationKey: integ?.systemKey ?? input.integrationKey ?? null,
    sourceKey: cleanKey,
    name: input.name.trim() || cleanKey,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
  db.orderSources.push(src);
  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'SOURCE_CREATED',
    resourceType: 'order_source',
    resourceId: src.id,
    afterState: { sourceKey: src.sourceKey, name: src.name, integrationKey: src.integrationKey },
  });
  return src;
}

export function setOrderSourceActive(
  db: OpsDbSlice,
  orgId: string,
  sourceId: string,
  isActive: boolean,
  actor: OpsActor,
  appendAudit: AuditAppender
): OrderSourceRecord {
  const src = db.orderSources.find((s) => s.id === sourceId && s.organizationId === orgId);
  if (!src) throw new Error('Fuente de pedidos no encontrada.');
  const before = { isActive: src.isActive };
  src.isActive = isActive;
  src.updatedAt = new Date().toISOString();
  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'SOURCE_UPDATED',
    resourceType: 'order_source',
    resourceId: src.id,
    beforeState: before,
    afterState: { isActive: src.isActive, sourceKey: src.sourceKey },
  });
  return src;
}

export function reportIntegrationHealth(
  db: OpsDbSlice,
  orgId: string,
  systemKey: string,
  input: { ok: boolean; errorMessage?: string | null },
  actor: OpsActor,
  appendAudit: AuditAppender
): IntegrationHealthView {
  ensureV02OrgDefaults(db, orgId);
  const integ = db.integrations.find((i) => i.organizationId === orgId && i.systemKey === systemKey);
  if (!integ) throw new Error('Integración no encontrada.');
  const now = new Date().toISOString();
  if (input.ok) {
    integ.consecutiveErrors = 0;
    integ.healthStatus = integ.isActive === false ? 'inactive' : 'healthy';
    integ.lastActivityAt = now;
    integ.lastError = null;
  } else {
    integ.consecutiveErrors = (integ.consecutiveErrors ?? 0) + 1;
    integ.healthStatus = integ.consecutiveErrors >= 3 ? 'down' : 'degraded';
    integ.lastErrorAt = now;
    integ.lastActivityAt = now;
    integ.lastError = input.errorMessage?.trim() || 'Fallo reportado en health check';
  }
  appendAudit({
    organizationId: orgId,
    actorType: actor.actorType ?? 'system',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'INTEGRATION_UPDATED',
    resourceType: 'integration',
    resourceId: integ.id,
    status: input.ok ? 'success' : 'failure',
    afterState: {
      systemKey: integ.systemKey,
      healthStatus: integ.healthStatus,
      consecutiveErrors: integ.consecutiveErrors,
    },
  });
  return listIntegrationsHealth(db, orgId).find((v) => v.integrationId === integ.id)!;
}

export function setIntegrationActive(
  db: OpsDbSlice,
  orgId: string,
  systemKey: string,
  isActive: boolean,
  actor: OpsActor,
  appendAudit: AuditAppender
): IntegrationHealthView {
  ensureV02OrgDefaults(db, orgId);
  const integ = db.integrations.find((i) => i.organizationId === orgId && i.systemKey === systemKey);
  if (!integ) throw new Error('Integración no encontrada.');
  const before = { isActive: integ.isActive, healthStatus: integ.healthStatus, status: integ.status };
  integ.isActive = isActive;
  if (!isActive) {
    integ.status = 'disabled';
    integ.healthStatus = 'inactive';
  } else {
    integ.status = integ.baseUrl ? 'configured' : 'pending';
    integ.healthStatus = integ.consecutiveErrors && integ.consecutiveErrors >= 3 ? 'down' : 'healthy';
  }
  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: isActive ? 'INTEGRATION_ACTIVATED' : 'INTEGRATION_DEACTIVATED',
    resourceType: 'integration',
    resourceId: integ.id,
    beforeState: before,
    afterState: { isActive: integ.isActive, healthStatus: integ.healthStatus, status: integ.status },
  });
  return listIntegrationsHealth(db, orgId).find((v) => v.integrationId === integ.id)!;
}

export function updateIntegrationOpsSettings(
  db: OpsDbSlice,
  orgId: string,
  systemKey: string,
  patch: { expectedIntervalMinutes?: number | null; config?: Record<string, unknown> },
  actor: OpsActor,
  appendAudit: AuditAppender
): IntegrationHealthView {
  ensureV02OrgDefaults(db, orgId);
  const integ = db.integrations.find((i) => i.organizationId === orgId && i.systemKey === systemKey);
  if (!integ) throw new Error('Integración no encontrada.');
  if (patch.config) {
    assertConfigHasNoSecrets(patch.config);
    integ.config = patch.config;
  }
  if (patch.expectedIntervalMinutes !== undefined) {
    if (patch.expectedIntervalMinutes !== null && patch.expectedIntervalMinutes < 1) {
      throw new Error('El intervalo esperado debe ser mayor o igual a 1 minuto.');
    }
    integ.expectedIntervalMinutes = patch.expectedIntervalMinutes;
  }
  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'INTEGRATION_UPDATED',
    resourceType: 'integration',
    resourceId: integ.id,
    afterState: {
      systemKey: integ.systemKey,
      expectedIntervalMinutes: integ.expectedIntervalMinutes,
      configKeys: Object.keys(integ.config ?? {}),
    },
  });
  return listIntegrationsHealth(db, orgId).find((v) => v.integrationId === integ.id)!;
}

export function ingestOrder(
  db: OpsDbSlice,
  orgId: string,
  input: {
    source: string;
    externalId: string;
    payload: Record<string, unknown>;
    normalized?: Record<string, unknown> | null;
    runId?: string | null;
    isTest?: boolean;
    receivedAt?: string;
    autoValidate?: boolean;
  },
  actor: OpsActor,
  appendAudit: AuditAppender
): { isDuplicate: boolean; samePayload: boolean | null; order: OrderRecord; duplicateAttempt?: DuplicateAttemptRecord } {
  ensureV02OrgDefaults(db, orgId);
  const org = db.organizations.find((o) => o.id === orgId);
  if (!org) throw new Error('Organización no encontrada.');
  if (!isOrgActive(org)) {
    throw new Error('Organización suspendida: no puede ingerir pedidos.');
  }

  const trimmedExt = input.externalId.trim();
  const trimmedSource = input.source.trim();
  if (!trimmedSource) throw new Error('La fuente del pedido es obligatoria.');
  if (!trimmedExt) throw new Error('external_id no puede estar vacío.');

  const src = db.orderSources.find(
    (s) => s.organizationId === orgId && s.sourceKey === trimmedSource
  );
  if (!src) {
    throw new Error(`La fuente "${trimmedSource}" no está registrada en esta organización.`);
  }
  if (!src.isActive) {
    throw new Error(`La fuente "${trimmedSource}" está inactiva.`);
  }

  const linkedInteg = resolveIntegrationForOrder(db, orgId, trimmedSource);
  if (linkedInteg && (linkedInteg.isActive === false || linkedInteg.status === 'disabled')) {
    throw new Error(`La integración vinculada "${linkedInteg.displayName}" está desactivada.`);
  }

  const now = input.receivedAt ?? new Date().toISOString();
  const payloadHash = canonicalJsonHash(input.payload);
  const existing = db.orders.find(
    (o) => o.organizationId === orgId && o.source === trimmedSource && o.externalId === trimmedExt
  );

  if (existing) {
    const samePayload = existing.payloadHash === payloadHash;
    existing.duplicateCount += 1;
    existing.lastDuplicateAt = now;
    existing.hasConflictingDuplicate = existing.hasConflictingDuplicate || !samePayload;
    existing.updatedAt = now;

    const dup: DuplicateAttemptRecord = {
      id: nextAttemptSeq(db),
      organizationId: orgId,
      orderId: existing.id,
      source: trimmedSource,
      externalId: trimmedExt,
      runId: input.runId ?? null,
      payloadHash,
      samePayload,
      // Solo guardar payload completo si hay conflicto para ahorrar espacio y permitir DiffViewer
      payload: samePayload ? null : structuredClone(input.payload),
      isTest: Boolean(input.isTest ?? org.isTest),
      receivedAt: now,
    };
    db.duplicateAttempts.unshift(dup);

    if (linkedInteg) {
      linkedInteg.lastActivityAt = now;
      linkedInteg.lastReceivedAt = now;
    }

    appendAudit({
      organizationId: orgId,
      actorType: actor.actorType ?? 'n8n',
      actorId: actor.id,
      actorLabel: actor.email,
      action: 'DUPLICATE_DETECTED',
      resourceType: 'order',
      resourceId: existing.id,
      metadata: {
        source: trimmedSource,
        externalId: trimmedExt,
        samePayload,
        duplicateCount: existing.duplicateCount,
      },
    });
    return { isDuplicate: true, samePayload, order: existing, duplicateAttempt: dup };
  }

  const order: OrderRecord = {
    id: crypto.randomUUID(),
    organizationId: orgId,
    source: trimmedSource,
    externalId: trimmedExt,
    status: 'received',
    rejectionCode: null,
    rejectionReason: null,
    validationResult: null,
    payload: structuredClone(input.payload),
    normalized: input.normalized ? structuredClone(input.normalized) : null,
    payloadHash,
    payloadPurgedAt: null,
    runId: input.runId ?? null,
    isTest: Boolean(input.isTest ?? org.isTest),
    receivedAt: now,
    validatedAt: null,
    processingStartedAt: null,
    processedAt: null,
    statusChangedAt: now,
    duplicateCount: 0,
    lastDuplicateAt: null,
    hasConflictingDuplicate: false,
    updatedAt: now,
  };
  db.orders.unshift(order);

  if (linkedInteg) {
    linkedInteg.lastActivityAt = now;
    linkedInteg.lastReceivedAt = now;
    if (linkedInteg.healthStatus === 'unknown') {
      linkedInteg.healthStatus = 'healthy';
    }
  }

  appendAudit({
    organizationId: orgId,
    actorType: actor.actorType ?? 'n8n',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'ORDER_RECEIVED',
    resourceType: 'order',
    resourceId: order.id,
    afterState: { source: order.source, externalId: order.externalId, status: order.status },
  });

  if (input.autoValidate) {
    const validation = runOrderPayloadValidation(order.payload);
    if (validation.passed) {
      setOrderStatus(
        db,
        orgId,
        order.id,
        {
          newStatus: 'validated',
          validationResult: validation,
          normalized: order.normalized ?? buildNormalizedOrder(order.payload),
          runId: input.runId ?? null,
        },
        actor,
        appendAudit
      );
    } else {
      const failedCheck = validation.checks.find((c) => !c.passed);
      setOrderStatus(
        db,
        orgId,
        order.id,
        {
          newStatus: 'rejected',
          rejectionCode: failedCheck?.rule.toUpperCase() || 'VALIDATION_ERROR',
          rejectionReason: failedCheck?.message || 'El payload no superó las reglas de validación.',
          validationResult: validation,
          runId: input.runId ?? null,
        },
        actor,
        appendAudit
      );
    }
  }

  return { isDuplicate: false, samePayload: null, order };
}

function buildNormalizedOrder(payload: Record<string, unknown>): Record<string, unknown> {
  const customer = (payload.customer ?? payload.cliente ?? {}) as Record<string, unknown>;
  const items = Array.isArray(payload.items) ? payload.items : [];
  const total =
    typeof payload.total === 'number'
      ? payload.total
      : typeof payload.amount === 'number'
      ? payload.amount
      : items.reduce((sum: number, item: unknown) => {
          const it = item as Record<string, unknown>;
          const qty = Number(it.qty ?? it.quantity ?? 1);
          const price = Number(it.unit_price ?? it.price ?? 0);
          return sum + qty * price;
        }, 0);
  return {
    currency: String(payload.currency ?? 'USD'),
    totalAmount: Number(total.toFixed(2)),
    itemsCount: items.length,
    customerEmail: typeof customer.email === 'string' ? customer.email : null,
    customerName: typeof customer.name === 'string' ? customer.name : null,
  };
}

export function runOrderPayloadValidation(payload: Record<string, unknown>): ValidationResultPayload {
  const items = Array.isArray(payload.items) ? payload.items : [];
  const hasItems = items.length > 0;
  const total = Number(payload.total ?? payload.amount ?? 0);
  const hasValidAmount = Number.isFinite(total) && total > 0;
  const customer = (payload.customer ?? payload.cliente ?? {}) as Record<string, unknown>;
  const hasCustomer = Boolean(customer.email || customer.name || payload.customer_email);
  const currency = typeof payload.currency === 'string' ? payload.currency.trim() : '';
  const hasCurrency = currency.length >= 3;

  const checks = [
    {
      rule: 'required_items',
      passed: hasItems,
      message: hasItems ? 'Al menos un ítem presente' : 'El pedido debe contener al menos 1 ítem',
    },
    {
      rule: 'positive_total',
      passed: hasValidAmount,
      message: hasValidAmount ? 'Importe total válido (> 0)' : 'El importe total debe ser mayor a cero',
    },
    {
      rule: 'customer_contact',
      passed: hasCustomer,
      message: hasCustomer ? 'Datos de cliente presentes' : 'Falta correo o nombre de cliente',
    },
    {
      rule: 'currency_iso',
      passed: hasCurrency,
      message: hasCurrency ? `Moneda válida (${currency})` : 'Falta código de moneda ISO',
    },
  ];
  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
}

export function setOrderStatus(
  db: OpsDbSlice,
  orgId: string,
  orderId: string,
  input: {
    newStatus: OrderStatus;
    rejectionCode?: string | null;
    rejectionReason?: string | null;
    validationResult?: ValidationResultPayload | null;
    normalized?: Record<string, unknown> | null;
    runId?: string | null;
    occurredAt?: string;
  },
  actor: OpsActor,
  appendAudit: AuditAppender
): OrderRecord {
  const order = db.orders.find((o) => o.id === orderId && o.organizationId === orgId);
  if (!order) throw new Error('Pedido no encontrado en esta organización.');

  const allowed = ORDER_TRANSITIONS[order.status] ?? [];
  if (!allowed.includes(input.newStatus)) {
    throw new Error(`Transición de estado inválida: "${order.status}" -> "${input.newStatus}".`);
  }
  if (input.newStatus === 'rejected') {
    if (!input.rejectionCode?.trim() || !input.rejectionReason?.trim()) {
      throw new Error('Para rechazar un pedido son obligatorios rejectionCode y rejectionReason.');
    }
  }

  const now = input.occurredAt ?? new Date().toISOString();
  const prevStatus = order.status;
  order.status = input.newStatus;
  order.statusChangedAt = now;
  order.updatedAt = now;
  if (input.runId !== undefined) order.runId = input.runId;
  if (input.validationResult !== undefined) order.validationResult = input.validationResult;
  if (input.normalized !== undefined) order.normalized = input.normalized;

  if (input.newStatus === 'validated' && !order.validatedAt) {
    order.validatedAt = now;
  } else if (input.newStatus === 'processing' && !order.processingStartedAt) {
    order.processingStartedAt = now;
  } else if (input.newStatus === 'processed') {
    order.processedAt = now;
  } else if (input.newStatus === 'rejected') {
    order.rejectionCode = input.rejectionCode!.trim();
    order.rejectionReason = input.rejectionReason!.trim();
  }

  const eventMap: Partial<Record<OrderStatus, string>> = {
    validated: 'ORDER_VALIDATED',
    rejected: 'ORDER_REJECTED',
    processing: 'ORDER_PROCESSING',
    processed: 'ORDER_PROCESSED',
  };
  const action = eventMap[input.newStatus];
  if (action) {
    appendAudit({
      organizationId: orgId,
      actorType: actor.actorType ?? 'n8n',
      actorId: actor.id,
      actorLabel: actor.email,
      action,
      resourceType: 'order',
      resourceId: order.id,
      beforeState: { status: prevStatus },
      afterState: {
        status: order.status,
        rejectionCode: order.rejectionCode,
        rejectionReason: order.rejectionReason,
      },
    });
  }

  // Si estaba en reintento y llegó a processed o rejected, resolver el caso retrying automáticamente
  if (input.newStatus === 'processed' || input.newStatus === 'rejected') {
    const activeRetry = db.failedOrders.find(
      (f) => f.organizationId === orgId && f.orderId === order.id && f.status === 'retrying'
    );
    if (activeRetry) {
      const att = [...db.failedOrderAttempts]
        .reverse()
        .find((a) => a.failedOrderId === activeRetry.id && a.outcome === 'in_progress');
      if (att) {
        att.outcome = 'succeeded';
        att.finishedAt = now;
      }
      activeRetry.status = 'resolved';
      activeRetry.resolvedAt = now;
      activeRetry.resolutionType = 'retry_completed';
      activeRetry.resolutionNote =
        input.newStatus === 'processed'
          ? 'Pedido procesado correctamente tras reintento.'
          : `Pedido cerrado como rechazado (${order.rejectionCode}).`;
      activeRetry.leaseOwner = null;
      activeRetry.leaseExpiresAt = null;
      activeRetry.nextRetryAt = null;
      activeRetry.updatedAt = now;

      appendAudit({
        organizationId: orgId,
        actorType: actor.actorType ?? 'n8n',
        actorId: actor.id,
        actorLabel: actor.email,
        action: 'RETRY_SUCCEEDED',
        resourceType: 'failed_order',
        resourceId: activeRetry.id,
        afterState: { orderId: order.id, finalOrderStatus: order.status, attemptNo: activeRetry.retryCount },
      });
    }
  }

  return order;
}

export function recordFailure(
  db: OpsDbSlice,
  orgId: string,
  input: {
    orderId: string;
    stage: string;
    errorClass: ErrorClass;
    errorCode?: string | null;
    errorMessage?: string | null;
    runId?: string | null;
    occurredAt?: string;
    maxRetries?: number;
  },
  actor: OpsActor,
  appendAudit: AuditAppender
): FailedOrderRecord {
  const order = db.orders.find((o) => o.id === input.orderId && o.organizationId === orgId);
  if (!order) throw new Error('Pedido no encontrado.');
  if (order.status === 'processed' || order.status === 'rejected' || order.status === 'discarded') {
    throw new Error(`No se puede registrar fallo en un pedido terminal (${order.status}).`);
  }

  const now = input.occurredAt ?? new Date().toISOString();
  const prevStatus = order.status;
  order.status = 'failed';
  order.statusChangedAt = now;
  order.updatedAt = now;

  let failed = db.failedOrders.find(
    (f) => f.organizationId === orgId && f.orderId === order.id && f.status !== 'resolved'
  );

  const integ = resolveIntegrationForOrder(db, orgId, order.source);
  if (integ) {
    integ.consecutiveErrors = (integ.consecutiveErrors ?? 0) + 1;
    integ.lastErrorAt = now;
    integ.lastActivityAt = now;
    integ.lastError = input.errorMessage ?? input.errorCode ?? 'Error en procesamiento de pedido';
    integ.healthStatus = integ.consecutiveErrors >= 3 ? 'down' : 'degraded';
  }

  if (!failed) {
    const isPermanent = input.errorClass === 'permanent';
    const maxRetries = input.maxRetries ?? 5;
    const status: FailedStatus = isPermanent ? 'abandoned' : 'pending';
    const abandonedReason: AbandonedReason | null = isPermanent ? 'permanent_error' : null;
    const nextRetryAt = isPermanent ? null : computeNextRetryAt(0, Date.parse(now));

    failed = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      orderId: order.id,
      externalId: order.externalId,
      source: order.source,
      integrationId: integ?.id ?? null,
      integrationName: integ?.displayName ?? null,
      stage: input.stage.trim() || 'processing',
      errorClass: input.errorClass,
      errorCode: input.errorCode ?? null,
      errorMessage: input.errorMessage ?? null,
      status,
      retryCount: 0,
      maxRetries,
      nextRetryAt,
      abandonedReason,
      leaseOwner: null,
      leaseExpiresAt: null,
      retryRequestedBy: null,
      retryRequestedAt: null,
      runId: input.runId ?? null,
      firstErrorAt: now,
      lastErrorAt: now,
      resolvedAt: null,
      resolvedBy: null,
      resolutionType: null,
      resolutionNote: null,
      createdAt: now,
      updatedAt: now,
    };
    db.failedOrders.unshift(failed);

    db.failedOrderAttempts.push({
      id: nextAttemptSeq(db),
      organizationId: orgId,
      failedOrderId: failed.id,
      attemptNo: 1,
      triggerType: 'initial',
      stage: failed.stage,
      outcome: 'failed',
      errorClass: failed.errorClass,
      errorCode: failed.errorCode,
      errorMessage: failed.errorMessage,
      runId: input.runId ?? null,
      requestedBy: null,
      startedAt: now,
      finishedAt: now,
    });
  } else {
    // Cerrar intento in_progress si estaba retrying
    const openAttempt = [...db.failedOrderAttempts]
      .reverse()
      .find((a) => a.failedOrderId === failed!.id && a.outcome === 'in_progress');
    if (openAttempt) {
      openAttempt.outcome = 'failed';
      openAttempt.errorClass = input.errorClass;
      openAttempt.errorCode = input.errorCode ?? null;
      openAttempt.errorMessage = input.errorMessage ?? null;
      openAttempt.finishedAt = now;
    } else {
      const nextNo =
        db.failedOrderAttempts
          .filter((a) => a.failedOrderId === failed!.id)
          .reduce((m, a) => Math.max(m, a.attemptNo), 0) + 1;
      db.failedOrderAttempts.push({
        id: nextAttemptSeq(db),
        organizationId: orgId,
        failedOrderId: failed.id,
        attemptNo: nextNo,
        triggerType: 'auto',
        stage: input.stage.trim() || failed.stage,
        outcome: 'failed',
        errorClass: input.errorClass,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage ?? null,
        runId: input.runId ?? null,
        requestedBy: null,
        startedAt: now,
        finishedAt: now,
      });
    }

    failed.stage = input.stage.trim() || failed.stage;
    failed.errorClass = input.errorClass;
    failed.errorCode = input.errorCode ?? null;
    failed.errorMessage = input.errorMessage ?? null;
    failed.lastErrorAt = now;
    failed.leaseOwner = null;
    failed.leaseExpiresAt = null;
    failed.updatedAt = now;

    if (input.errorClass === 'permanent') {
      failed.status = 'abandoned';
      failed.abandonedReason = 'permanent_error';
      failed.nextRetryAt = null;
    } else if (failed.retryCount >= failed.maxRetries) {
      failed.status = 'abandoned';
      failed.abandonedReason = 'max_retries';
      failed.nextRetryAt = null;
      appendAudit({
        organizationId: orgId,
        actorType: actor.actorType ?? 'n8n',
        actorId: actor.id,
        actorLabel: actor.email,
        action: 'RETRY_EXHAUSTED',
        resourceType: 'failed_order',
        resourceId: failed.id,
        status: 'failure',
        afterState: { orderId: order.id, retryCount: failed.retryCount, maxRetries: failed.maxRetries },
      });
    } else {
      failed.status = 'pending';
      failed.abandonedReason = null;
      failed.nextRetryAt = computeNextRetryAt(failed.retryCount, Date.parse(now));
    }
  }

  appendAudit({
    organizationId: orgId,
    actorType: actor.actorType ?? 'n8n',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'ERROR',
    resourceType: 'order',
    resourceId: order.id,
    status: 'failure',
    beforeState: { status: prevStatus },
    afterState: {
      failedOrderId: failed.id,
      stage: failed.stage,
      errorClass: failed.errorClass,
      errorCode: failed.errorCode,
      failedStatus: failed.status,
    },
    metadata: { errorMessage: failed.errorMessage },
  });

  return failed;
}

export function requestRetry(
  db: OpsDbSlice,
  orgId: string,
  failedOrderId: string,
  actor: OpsActor,
  appendAudit: AuditAppender,
  staggerSeconds = 0
): FailedOrderRecord {
  const failed = db.failedOrders.find((f) => f.id === failedOrderId && f.organizationId === orgId);
  if (!failed) throw new Error('Registro de fallo no encontrado.');

  if (failed.status !== 'pending' && failed.status !== 'abandoned') {
    throw new Error(`No se puede solicitar reintento cuando el fallo está en estado "${failed.status}".`);
  }

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const prevStatus = failed.status;

  if (failed.retryCount >= failed.maxRetries) {
    failed.maxRetries = failed.retryCount + 1;
  }
  failed.status = 'retry_requested';
  failed.abandonedReason = null;
  failed.retryRequestedBy = actor.id;
  failed.retryRequestedByEmail = actor.email;
  failed.retryRequestedAt = now;
  failed.nextRetryAt = new Date(nowMs + staggerSeconds * 1000).toISOString();
  failed.updatedAt = now;

  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'RETRY_REQUESTED',
    resourceType: 'failed_order',
    resourceId: failed.id,
    beforeState: { status: prevStatus },
    afterState: {
      orderId: failed.orderId,
      status: failed.status,
      maxRetries: failed.maxRetries,
      nextRetryAt: failed.nextRetryAt,
    },
  });

  return failed;
}

export function requestRetryBulk(
  db: OpsDbSlice,
  orgId: string,
  ids: string[],
  actor: OpsActor,
  appendAudit: AuditAppender
): BulkRetryResult {
  if (ids.length === 0 || ids.length > 100) {
    throw new Error('El reintento masivo permite entre 1 y 100 pedidos por operación.');
  }
  let requested = 0;
  const skipped: Array<{ id: string; reason: string }> = [];

  ids.forEach((id, index) => {
    const failed = db.failedOrders.find((f) => f.id === id && f.organizationId === orgId);
    if (!failed) {
      skipped.push({ id, reason: 'No encontrado en la organización' });
      return;
    }
    if (failed.status !== 'pending' && failed.status !== 'abandoned') {
      skipped.push({ id, reason: `Estado actual "${failed.status}" no elegible` });
      return;
    }
    requestRetry(db, orgId, id, actor, appendAudit, index * 2);
    requested += 1;
  });

  return { requested, skipped };
}

export function resolveFailureManually(
  db: OpsDbSlice,
  orgId: string,
  failedOrderId: string,
  input: { resolutionType: 'manually_processed' | 'discarded'; note: string },
  actor: OpsActor,
  appendAudit: AuditAppender
): { failedOrder: FailedOrderRecord; order: OrderRecord } {
  const note = input.note.trim();
  if (note.length < 5) {
    throw new Error('La nota de resolución debe tener al menos 5 caracteres.');
  }
  const failed = db.failedOrders.find((f) => f.id === failedOrderId && f.organizationId === orgId);
  if (!failed) throw new Error('Registro de fallo no encontrado.');
  if (failed.status === 'resolved') throw new Error('Este fallo ya está resuelto.');
  if (failed.status === 'retrying') {
    throw new Error('No se puede resolver manualmente mientras un reintento está en curso.');
  }

  const order = db.orders.find((o) => o.id === failed.orderId && o.organizationId === orgId);
  if (!order) throw new Error('Pedido vinculado no encontrado.');

  const now = new Date().toISOString();
  const targetOrderStatus: OrderStatus =
    input.resolutionType === 'manually_processed' ? 'processed' : 'discarded';

  const prevFailedStatus = failed.status;
  failed.status = 'resolved';
  failed.resolvedAt = now;
  failed.resolvedBy = actor.id;
  failed.resolvedByEmail = actor.email;
  failed.resolutionType = input.resolutionType;
  failed.resolutionNote = note;
  failed.nextRetryAt = null;
  failed.leaseOwner = null;
  failed.leaseExpiresAt = null;
  failed.updatedAt = now;

  const prevOrderStatus = order.status;
  order.status = targetOrderStatus;
  if (targetOrderStatus === 'processed') {
    order.processedAt = now;
  }
  order.statusChangedAt = now;
  order.updatedAt = now;

  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'FAILURE_RESOLVED_MANUALLY',
    resourceType: 'failed_order',
    resourceId: failed.id,
    beforeState: { failedStatus: prevFailedStatus, orderStatus: prevOrderStatus },
    afterState: {
      orderId: order.id,
      resolutionType: input.resolutionType,
      orderStatus: order.status,
      note,
    },
  });

  return { failedOrder: failed, order };
}

export function claimRetries(
  db: OpsDbSlice,
  orgId: string,
  workerId = 'n8n-retry-worker',
  limit = 20,
  nowMs = Date.now(),
  appendAudit?: AuditAppender
): FailedOrderRecord[] {
  const nowIso = new Date(nowMs).toISOString();
  // 1) Expirar leases vencidos en registros 'retrying'
  for (const f of db.failedOrders) {
    if (f.organizationId !== orgId) continue;
    if (f.status === 'retrying' && f.leaseExpiresAt && Date.parse(f.leaseExpiresAt) < nowMs) {
      const openAttempt = [...db.failedOrderAttempts]
        .reverse()
        .find((a) => a.failedOrderId === f.id && a.outcome === 'in_progress');
      if (openAttempt) {
        openAttempt.outcome = 'failed';
        openAttempt.errorCode = 'LEASE_EXPIRED';
        openAttempt.errorMessage = 'El worker no finalizó dentro del lease de 15 minutos';
        openAttempt.finishedAt = nowIso;
      }
      f.leaseOwner = null;
      f.leaseExpiresAt = null;
      if (f.retryCount >= f.maxRetries) {
        f.status = 'abandoned';
        f.abandonedReason = 'max_retries';
        f.nextRetryAt = null;
      } else {
        f.status = 'pending';
        f.nextRetryAt = computeNextRetryAt(f.retryCount, nowMs);
      }
      f.updatedAt = nowIso;
    }
  }

  // 2) Reclamar elegibles (retry_requested o pending vencidos)
  const candidates = db.failedOrders
    .filter((f) => {
      if (f.organizationId !== orgId) return false;
      if (f.status !== 'retry_requested' && f.status !== 'pending') return false;
      if (f.nextRetryAt && Date.parse(f.nextRetryAt) > nowMs) return false;
      return true;
    })
    .sort((a, b) => (a.nextRetryAt ?? a.createdAt).localeCompare(b.nextRetryAt ?? b.createdAt))
    .slice(0, limit);

  const claimed: FailedOrderRecord[] = [];
  for (const f of candidates) {
    const order = db.orders.find((o) => o.id === f.orderId && o.organizationId === orgId);
    if (!order) continue;
    const prevCount = db.failedOrderAttempts.filter((a) => a.failedOrderId === f.id).length;
    const triggerType: AttemptTrigger = f.status === 'retry_requested' ? 'manual' : 'auto';
    const nextAttemptNo = prevCount + 1;

    f.status = 'retrying';
    f.retryCount += 1;
    f.leaseOwner = workerId;
    f.leaseExpiresAt = new Date(nowMs + 15 * 60_000).toISOString();
    f.updatedAt = nowIso;

    order.status = 'processing';
    order.processingStartedAt = order.processingStartedAt ?? nowIso;
    order.statusChangedAt = nowIso;
    order.updatedAt = nowIso;

    db.failedOrderAttempts.push({
      id: nextAttemptSeq(db),
      organizationId: orgId,
      failedOrderId: f.id,
      attemptNo: nextAttemptNo,
      triggerType,
      stage: f.stage,
      outcome: 'in_progress',
      errorClass: null,
      errorCode: null,
      errorMessage: null,
      runId: `retry-${crypto.randomUUID().slice(0, 8)}`,
      requestedBy: f.retryRequestedBy,
      requestedByEmail: f.retryRequestedByEmail ?? null,
      startedAt: nowIso,
      finishedAt: null,
    });

    if (appendAudit) {
      appendAudit({
        organizationId: orgId,
        actorType: 'n8n',
        actorId: workerId,
        actorLabel: 'n8n Retry Worker',
        action: 'RETRY_STARTED',
        resourceType: 'failed_order',
        resourceId: f.id,
        afterState: { orderId: f.orderId, attemptNo: nextAttemptNo, triggerType },
      });
    }
    claimed.push(f);
  }
  return claimed;
}

export function simulateRetryWorkerTick(
  db: OpsDbSlice,
  orgId: string,
  appendAudit: AuditAppender,
  forceOrderSuccess = true
): { claimed: number; succeeded: number; failedAgain: number } {
  const nowMs = Date.now();
  // Si hay retry_requested futuros por escalonamiento, permitir reclamarlos inmediatamente en el tick manual de prueba
  for (const f of db.failedOrders) {
    if (f.organizationId === orgId && f.status === 'retry_requested') {
      f.nextRetryAt = new Date(nowMs - 1000).toISOString();
    }
  }
  const claimed = claimRetries(db, orgId, 'nexora-worker-sim', 25, nowMs, appendAudit);
  let succeeded = 0;
  let failedAgain = 0;

  for (const f of claimed) {
    if (forceOrderSuccess) {
      setOrderStatus(
        db,
        orgId,
        f.orderId,
        { newStatus: 'processed', runId: f.runId },
        { id: 'nexora-worker-sim', email: 'n8n Retry Worker', actorType: 'n8n' },
        appendAudit
      );
      succeeded += 1;
    } else {
      recordFailure(
        db,
        orgId,
        {
          orderId: f.orderId,
          stage: f.stage,
          errorClass: 'transient',
          errorCode: 'UPSTREAM_TIMEOUT',
          errorMessage: 'El endpoint externo volvió a agotar el tiempo de espera',
          runId: f.runId,
        },
        { id: 'nexora-worker-sim', email: 'n8n Retry Worker', actorType: 'n8n' },
        appendAudit
      );
      failedAgain += 1;
    }
  }

  return { claimed: claimed.length, succeeded, failedAgain };
}

// -------------------- ALERTAS (7 REGLAS DETERMINISTAS) --------------------

export function getEffectiveAlertRule(
  db: OpsDbSlice,
  orgId: string,
  alertType: AlertType
): { enabled: boolean; severity: AlertSeverity; threshold: number; windowMinutes: number; cooldownMinutes: number } {
  const def = ALERT_RULE_DEFAULTS[alertType];
  const override = db.alertRules.find((r) => r.organizationId === orgId && r.alertType === alertType);
  return {
    enabled: override ? override.enabled : true,
    severity: override?.severity ?? def.severity,
    threshold: override?.threshold ?? def.threshold,
    windowMinutes: override?.windowMinutes ?? def.windowMinutes,
    cooldownMinutes: override?.cooldownMinutes ?? def.cooldownMinutes,
  };
}

export function listAlertRules(db: OpsDbSlice, orgId: string): AlertRuleRecord[] {
  const types = Object.keys(ALERT_RULE_DEFAULTS) as AlertType[];
  return types.map((alertType) => {
    const existing = db.alertRules.find((r) => r.organizationId === orgId && r.alertType === alertType);
    const eff = getEffectiveAlertRule(db, orgId, alertType);
    return {
      organizationId: orgId,
      alertType,
      enabled: eff.enabled,
      severity: eff.severity,
      threshold: eff.threshold,
      windowMinutes: eff.windowMinutes,
      cooldownMinutes: eff.cooldownMinutes,
      updatedBy: existing?.updatedBy ?? null,
      updatedAt: existing?.updatedAt ?? new Date(0).toISOString(),
    };
  });
}

export function updateAlertRule(
  db: OpsDbSlice,
  orgId: string,
  alertType: AlertType,
  patch: {
    enabled?: boolean;
    severity?: AlertSeverity | null;
    threshold?: number | null;
    windowMinutes?: number | null;
    cooldownMinutes?: number | null;
    resetToDefault?: boolean;
  },
  actor: OpsActor,
  appendAudit: AuditAppender
): AlertRuleRecord {
  const now = new Date().toISOString();
  const idx = db.alertRules.findIndex((r) => r.organizationId === orgId && r.alertType === alertType);
  const def = ALERT_RULE_DEFAULTS[alertType];

  if (patch.resetToDefault) {
    if (idx >= 0) db.alertRules.splice(idx, 1);
    appendAudit({
      organizationId: orgId,
      actorType: 'user',
      actorId: actor.id,
      actorLabel: actor.email,
      action: 'ALERT_RULE_UPDATED',
      resourceType: 'alert_rule',
      resourceId: alertType,
      afterState: { resetToDefault: true, ...def },
    });
    return listAlertRules(db, orgId).find((r) => r.alertType === alertType)!;
  }

  const current = idx >= 0 ? db.alertRules[idx] : {
    organizationId: orgId,
    alertType,
    enabled: true,
    severity: null,
    threshold: null,
    windowMinutes: null,
    cooldownMinutes: null,
    updatedBy: null,
    updatedAt: now,
  };

  if (patch.enabled !== undefined) current.enabled = patch.enabled;
  if (patch.severity !== undefined) current.severity = patch.severity;
  if (patch.threshold !== undefined) current.threshold = patch.threshold;
  if (patch.windowMinutes !== undefined) current.windowMinutes = patch.windowMinutes;
  if (patch.cooldownMinutes !== undefined) current.cooldownMinutes = patch.cooldownMinutes;
  current.updatedBy = actor.id;
  current.updatedAt = now;

  if (idx < 0) db.alertRules.push(current);

  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'ALERT_RULE_UPDATED',
    resourceType: 'alert_rule',
    resourceId: alertType,
    afterState: {
      enabled: current.enabled,
      severity: current.severity ?? def.severity,
      threshold: current.threshold ?? def.threshold,
      windowMinutes: current.windowMinutes ?? def.windowMinutes,
      cooldownMinutes: current.cooldownMinutes ?? def.cooldownMinutes,
    },
  });

  return listAlertRules(db, orgId).find((r) => r.alertType === alertType)!;
}

function upsertAlert(
  db: OpsDbSlice,
  orgId: string,
  params: {
    alertType: AlertType;
    severity: AlertSeverity;
    title: string;
    description: string;
    entityType: string;
    entityId: string | null;
    dedupeKey: string;
    suggestedAction: string;
    details: Record<string, unknown>;
    cooldownMinutes: number;
  },
  nowIso: string,
  appendAudit?: AuditAppender
): { created: boolean; alert: AlertRecord | null } {
  const existingOpen = db.alerts.find(
    (a) =>
      a.organizationId === orgId &&
      a.dedupeKey === params.dedupeKey &&
      (a.status === 'open' || a.status === 'acknowledged')
  );

  if (existingOpen) {
    existingOpen.occurrenceCount += 1;
    existingOpen.lastSeenAt = nowIso;
    existingOpen.description = params.description;
    existingOpen.details = params.details;
    if (SEVERITY_RANK[params.severity] > SEVERITY_RANK[existingOpen.severity]) {
      existingOpen.severity = params.severity;
    }
    existingOpen.updatedAt = nowIso;
    return { created: false, alert: existingOpen };
  }

  // Cooldown check on recently resolved alert with same dedupeKey
  const cooldownMs = params.cooldownMinutes * 60_000;
  const nowMs = Date.parse(nowIso);
  const recentResolved = db.alerts
    .filter(
      (a) =>
        a.organizationId === orgId &&
        a.dedupeKey === params.dedupeKey &&
        (a.status === 'resolved' || a.status === 'auto_resolved') &&
        a.resolvedAt &&
        nowMs - Date.parse(a.resolvedAt) < cooldownMs
    )
    .sort((a, b) => (b.resolvedAt ?? '').localeCompare(a.resolvedAt ?? ''))[0];

  if (recentResolved) {
    recentResolved.suppressedCount += 1;
    recentResolved.updatedAt = nowIso;
    return { created: false, alert: null };
  }

  const alert: AlertRecord = {
    id: crypto.randomUUID(),
    organizationId: orgId,
    alertType: params.alertType,
    severity: params.severity,
    status: 'open',
    title: params.title,
    description: params.description,
    entityType: params.entityType,
    entityId: params.entityId,
    dedupeKey: params.dedupeKey,
    occurrenceCount: 1,
    suppressedCount: 0,
    suggestedAction: params.suggestedAction,
    details: params.details,
    firstSeenAt: nowIso,
    lastSeenAt: nowIso,
    assignedTo: null,
    acknowledgedBy: null,
    acknowledgedAt: null,
    resolvedBy: null,
    resolvedAt: null,
    resolutionNote: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  db.alerts.unshift(alert);

  if (appendAudit) {
    appendAudit({
      organizationId: orgId,
      actorType: 'scheduler',
      actorId: 'alert-evaluator',
      actorLabel: 'Motor de Alertas NEXORA',
      action: 'ALERT_RAISED',
      resourceType: 'alert',
      resourceId: alert.id,
      afterState: { alertType: alert.alertType, severity: alert.severity, title: alert.title },
    });
  }

  return { created: true, alert };
}

function autoResolveInactiveAlert(
  db: OpsDbSlice,
  orgId: string,
  dedupeKey: string,
  activeDedupeKeys: Set<string>,
  nowIso: string
): boolean {
  if (activeDedupeKeys.has(dedupeKey)) return false;
  let closed = 0;
  for (const a of db.alerts) {
    if (
      a.organizationId === orgId &&
      a.dedupeKey === dedupeKey &&
      (a.status === 'open' || a.status === 'acknowledged')
    ) {
      a.status = 'auto_resolved';
      a.resolvedAt = nowIso;
      a.resolutionNote = 'Condición resuelta automáticamente en evaluación periódica.';
      a.updatedAt = nowIso;
      closed += 1;
    }
  }
  return closed > 0;
}

export function evaluateAlerts(
  db: OpsDbSlice,
  orgId: string,
  nowMs = Date.now(),
  appendAudit?: AuditAppender
): { raised: number; autoResolved: number; activeAlerts: number } {
  ensureV02OrgDefaults(db, orgId);
  const nowIso = new Date(nowMs).toISOString();
  const activeKeys = new Set<string>();
  let raised = 0;
  let autoResolved = 0;

  // 1. error_accumulation
  const errAccRule = getEffectiveAlertRule(db, orgId, 'error_accumulation');
  if (errAccRule.enabled) {
    const sinceMs = nowMs - errAccRule.windowMinutes * 60_000;
    const recentFailedAttempts = db.failedOrderAttempts.filter(
      (a) => a.organizationId === orgId && a.outcome === 'failed' && Date.parse(a.startedAt) >= sinceMs
    );
    const dedupeKey = `error_accumulation:${orgId}`;
    if (recentFailedAttempts.length >= errAccRule.threshold) {
      activeKeys.add(dedupeKey);
      const res = upsertAlert(
        db,
        orgId,
        {
          alertType: 'error_accumulation',
          severity: errAccRule.severity,
          title: `Acumulación de errores (${recentFailedAttempts.length} en ${errAccRule.windowMinutes}m)`,
          description: `Se registraron ${recentFailedAttempts.length} intentos fallidos en la última ventana de ${errAccRule.windowMinutes} minutos (umbral: ${errAccRule.threshold}).`,
          entityType: 'organization',
          entityId: orgId,
          dedupeKey,
          suggestedAction: 'Revisa el Centro de Errores y agrupa por firma para detectar si una integración externa está caída.',
          details: { count: recentFailedAttempts.length, threshold: errAccRule.threshold, windowMinutes: errAccRule.windowMinutes },
          cooldownMinutes: errAccRule.cooldownMinutes,
        },
        nowIso,
        appendAudit
      );
      if (res.created) raised += 1;
    }
    if (autoResolveInactiveAlert(db, orgId, dedupeKey, activeKeys, nowIso)) autoResolved += 1;
  }

  // 2. integration_inactive
  const inactiveRule = getEffectiveAlertRule(db, orgId, 'integration_inactive');
  if (inactiveRule.enabled) {
    for (const integ of db.integrations.filter((i) => i.organizationId === orgId && i.isActive !== false && i.status !== 'disabled')) {
      const dedupeKey = `integration_inactive:${integ.id}`;
      const interval = integ.expectedIntervalMinutes;
      if (interval && interval > 0) {
        const refTs = integ.lastReceivedAt ? Date.parse(integ.lastReceivedAt) : 0;
        if (!integ.lastReceivedAt || nowMs - refTs > interval * 60_000) {
          activeKeys.add(dedupeKey);
          const res = upsertAlert(
            db,
            orgId,
            {
              alertType: 'integration_inactive',
              severity: inactiveRule.severity,
              title: `Sin pedidos recientes de ${integ.displayName}`,
              description: `La integración activa "${integ.displayName}" esperaba recibir pedidos cada ${interval} minutos y no registra recepción reciente.`,
              entityType: 'integration',
              entityId: integ.id,
              dedupeKey,
              suggestedAction: 'Verifica el webhook origen o la conectividad de la integración.',
              details: { integrationName: integ.displayName, expectedIntervalMinutes: interval, lastReceivedAt: integ.lastReceivedAt ?? null },
              cooldownMinutes: inactiveRule.cooldownMinutes,
            },
            nowIso,
            appendAudit
          );
          if (res.created) raised += 1;
        }
      }
      if (autoResolveInactiveAlert(db, orgId, dedupeKey, activeKeys, nowIso)) autoResolved += 1;
    }
  }

  // 3. order_stuck
  const stuckRule = getEffectiveAlertRule(db, orgId, 'order_stuck');
  if (stuckRule.enabled) {
    const cutoffMs = nowMs - stuckRule.windowMinutes * 60_000;
    const stuckOrders = db.orders.filter(
      (o) =>
        o.organizationId === orgId &&
        (o.status === 'received' || o.status === 'validated' || o.status === 'processing') &&
        Date.parse(o.statusChangedAt) < cutoffMs
    );
    const dedupeKey = `order_stuck:${orgId}`;
    if (stuckOrders.length >= stuckRule.threshold) {
      activeKeys.add(dedupeKey);
      const res = upsertAlert(
        db,
        orgId,
        {
          alertType: 'order_stuck',
          severity: stuckRule.severity,
          title: `${stuckOrders.length} pedido(s) atascado(s) > ${stuckRule.windowMinutes}m`,
          description: `Hay ${stuckOrders.length} pedidos en estado intermedio sin avance desde hace más de ${stuckRule.windowMinutes} minutos.`,
          entityType: 'organization',
          entityId: orgId,
          dedupeKey,
          suggestedAction: 'Inspecciona los pedidos en cola y verifica la ejecución del flujo n8n.',
          details: {
            count: stuckOrders.length,
            sampleOrderIds: stuckOrders.slice(0, 5).map((o) => o.id),
            sampleExternalIds: stuckOrders.slice(0, 5).map((o) => o.externalId),
          },
          cooldownMinutes: stuckRule.cooldownMinutes,
        },
        nowIso,
        appendAudit
      );
      if (res.created) raised += 1;
    }
    if (autoResolveInactiveAlert(db, orgId, dedupeKey, activeKeys, nowIso)) autoResolved += 1;
  }

  // 4. retries_exhausted
  const exhRule = getEffectiveAlertRule(db, orgId, 'retries_exhausted');
  if (exhRule.enabled) {
    const exhaustedCases = db.failedOrders.filter(
      (f) => f.organizationId === orgId && f.status === 'abandoned' && f.abandonedReason === 'max_retries'
    );
    const dedupeKey = `retries_exhausted:${orgId}`;
    if (exhaustedCases.length >= exhRule.threshold) {
      activeKeys.add(dedupeKey);
      const res = upsertAlert(
        db,
        orgId,
        {
          alertType: 'retries_exhausted',
          severity: exhRule.severity,
          title: `${exhaustedCases.length} pedido(s) con reintentos agotados`,
          description: `Existen ${exhaustedCases.length} pedidos abandonados tras agotar el máximo de reintentos automáticos.`,
          entityType: 'organization',
          entityId: orgId,
          dedupeKey,
          suggestedAction: 'Revisa los casos abandonados para reintento manual o resolución operativa.',
          details: { count: exhaustedCases.length, sampleFailedIds: exhaustedCases.slice(0, 5).map((f) => f.id) },
          cooldownMinutes: exhRule.cooldownMinutes,
        },
        nowIso,
        appendAudit
      );
      if (res.created) raised += 1;
    }
    if (autoResolveInactiveAlert(db, orgId, dedupeKey, activeKeys, nowIso)) autoResolved += 1;
  }

  // 5. repeated_error
  const repRule = getEffectiveAlertRule(db, orgId, 'repeated_error');
  if (repRule.enabled) {
    const sinceMs = nowMs - repRule.windowMinutes * 60_000;
    const grouped = new Map<string, FailedAttemptRecord[]>();
    for (const att of db.failedOrderAttempts) {
      if (att.organizationId !== orgId || att.outcome !== 'failed') continue;
      if (Date.parse(att.startedAt) < sinceMs) continue;
      const sig = `${att.stage}:${att.errorCode ?? 'UNKNOWN'}`;
      const list = grouped.get(sig) ?? [];
      list.push(att);
      grouped.set(sig, list);
    }
    for (const [sig, list] of grouped.entries()) {
      const dedupeKey = `repeated_error:${sig}`;
      if (list.length >= repRule.threshold) {
        activeKeys.add(dedupeKey);
        const res = upsertAlert(
          db,
          orgId,
          {
            alertType: 'repeated_error',
            severity: repRule.severity,
            title: `Error repetido "${sig}" (${list.length} veces)`,
            description: `La firma de error "${sig}" ocurrió ${list.length} veces en los últimos ${repRule.windowMinutes} minutos.`,
            entityType: 'error_signature',
            entityId: null,
            dedupeKey,
            suggestedAction: 'Agrupa los fallos por firma en el Centro de Errores y aplica corrección en el destino o mapeo.',
            details: { signature: sig, count: list.length, windowMinutes: repRule.windowMinutes },
            cooldownMinutes: repRule.cooldownMinutes,
          },
          nowIso,
          appendAudit
        );
        if (res.created) raised += 1;
      }
    }
    for (const a of db.alerts.filter(
      (al) => al.organizationId === orgId && al.alertType === 'repeated_error' && (al.status === 'open' || al.status === 'acknowledged')
    )) {
      if (autoResolveInactiveAlert(db, orgId, a.dedupeKey, activeKeys, nowIso)) autoResolved += 1;
    }
  }

  // 6. connection_problem
  const connRule = getEffectiveAlertRule(db, orgId, 'connection_problem');
  if (connRule.enabled) {
    for (const integ of db.integrations.filter((i) => i.organizationId === orgId && i.isActive !== false && i.status !== 'disabled')) {
      const dedupeKey = `connection_problem:${integ.id}`;
      if (integ.healthStatus === 'degraded' || integ.healthStatus === 'down') {
        activeKeys.add(dedupeKey);
        const computedSev: AlertSeverity = integ.healthStatus === 'down' ? 'critical' : 'high';
        const res = upsertAlert(
          db,
          orgId,
          {
            alertType: 'connection_problem',
            severity: computedSev,
            title: `Problema de conexión en ${integ.displayName} (${integ.healthStatus === 'down' ? 'Caída' : 'Degradada'})`,
            description: integ.lastError || `La integración "${integ.displayName}" reporta ${integ.consecutiveErrors ?? 1} error(es) consecutivo(s).`,
            entityType: 'integration',
            entityId: integ.id,
            dedupeKey,
            suggestedAction: 'Verifica endpoint, credenciales y prueba la conexión desde Integraciones.',
            details: {
              integrationName: integ.displayName,
              healthStatus: integ.healthStatus,
              consecutiveErrors: integ.consecutiveErrors ?? 0,
              lastError: integ.lastError ?? null,
            },
            cooldownMinutes: connRule.cooldownMinutes,
          },
          nowIso,
          appendAudit
        );
        if (res.created) raised += 1;
      }
      if (autoResolveInactiveAlert(db, orgId, dedupeKey, activeKeys, nowIso)) autoResolved += 1;
    }
  }

  // 7. duplicate_conflict (NUNCA se autocierra, requiere confirmación humana; tope 50 por evaluación)
  const dupRule = getEffectiveAlertRule(db, orgId, 'duplicate_conflict');
  if (dupRule.enabled) {
    const sinceMs = nowMs - dupRule.windowMinutes * 60_000;
    const conflicts = db.duplicateAttempts
      .filter((d) => d.organizationId === orgId && !d.samePayload && Date.parse(d.receivedAt) >= sinceMs)
      .slice(0, 50);

    for (const conflict of conflicts) {
      const dedupeKey = `duplicate_conflict:${conflict.orderId}`;
      const res = upsertAlert(
        db,
        orgId,
        {
          alertType: 'duplicate_conflict',
          severity: dupRule.severity,
          title: `Duplicado conflictivo en pedido ${conflict.externalId}`,
          description: `El pedido ${conflict.externalId} (${conflict.source}) llegó nuevamente con un payload distinto al original. El original se preservó intacto.`,
          entityType: 'order',
          entityId: conflict.orderId,
          dedupeKey,
          suggestedAction: 'Inspecciona el DiffViewer en la pestaña Duplicados del pedido y confirma si requiere intervención.',
          details: {
            orderId: conflict.orderId,
            source: conflict.source,
            externalId: conflict.externalId,
            receivedAt: conflict.receivedAt,
          },
          cooldownMinutes: dupRule.cooldownMinutes,
        },
        nowIso,
        appendAudit
      );
      if (res.created) raised += 1;
    }
  }

  const activeAlerts = db.alerts.filter(
    (a) => a.organizationId === orgId && (a.status === 'open' || a.status === 'acknowledged')
  ).length;
  return { raised, autoResolved, activeAlerts };
}

export function acknowledgeAlert(
  db: OpsDbSlice,
  orgId: string,
  alertId: string,
  assignToSelf: boolean,
  actor: OpsActor,
  appendAudit: AuditAppender
): AlertRecord {
  const alert = db.alerts.find((a) => a.id === alertId && a.organizationId === orgId);
  if (!alert) throw new Error('Alerta no encontrada.');
  if (alert.status === 'resolved' || alert.status === 'auto_resolved') {
    throw new Error('La alerta ya se encuentra cerrada.');
  }
  const now = new Date().toISOString();
  alert.status = 'acknowledged';
  alert.acknowledgedBy = actor.id;
  alert.acknowledgedByEmail = actor.email;
  alert.acknowledgedAt = now;
  if (assignToSelf) {
    alert.assignedTo = actor.id;
    alert.assignedToEmail = actor.email;
  }
  alert.updatedAt = now;

  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'ALERT_ACKNOWLEDGED',
    resourceType: 'alert',
    resourceId: alert.id,
    afterState: { status: alert.status, assignedTo: alert.assignedToEmail },
  });
  return alert;
}

export function resolveAlert(
  db: OpsDbSlice,
  orgId: string,
  alertId: string,
  note: string,
  actor: OpsActor,
  appendAudit: AuditAppender
): AlertRecord {
  const cleanNote = note.trim();
  if (cleanNote.length < 5) {
    throw new Error('La nota de cierre debe tener al menos 5 caracteres.');
  }
  const alert = db.alerts.find((a) => a.id === alertId && a.organizationId === orgId);
  if (!alert) throw new Error('Alerta no encontrada.');
  if (alert.status === 'resolved' || alert.status === 'auto_resolved') {
    throw new Error('La alerta ya fue resuelta.');
  }
  const now = new Date().toISOString();
  const prevStatus = alert.status;
  alert.status = 'resolved';
  alert.resolvedBy = actor.id;
  alert.resolvedByEmail = actor.email;
  alert.resolvedAt = now;
  alert.resolutionNote = cleanNote;
  alert.updatedAt = now;

  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'ALERT_RESOLVED',
    resourceType: 'alert',
    resourceId: alert.id,
    beforeState: { status: prevStatus },
    afterState: { status: alert.status, resolutionNote: cleanNote },
  });
  return alert;
}

// -------------------- LISTADOS, DETALLE, TIMELINE Y BÚSQUEDA --------------------

export function listOrdersForOrg(
  db: OpsDbSlice,
  orgId: string,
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
  const fromMs = filters.from ? Date.parse(filters.from) : null;
  const toMs = filters.to ? Date.parse(filters.to) : null;
  const qLower = filters.q?.trim().toLowerCase() ?? '';

  const filtered = db.orders
    .filter((o) => {
      if (o.organizationId !== orgId) return false;
      if (!filters.includeTest && o.isTest) return false;
      if (filters.status && o.status !== filters.status) return false;
      if (filters.source && o.source !== filters.source) return false;
      if (filters.onlyConflictingDuplicates && !o.hasConflictingDuplicate) return false;
      const rMs = Date.parse(o.receivedAt);
      if (fromMs !== null && Number.isFinite(fromMs) && rMs < fromMs) return false;
      if (toMs !== null && Number.isFinite(toMs) && rMs > toMs) return false;
      if (qLower) {
        const matches =
          o.externalId.toLowerCase().includes(qLower) ||
          o.id.toLowerCase().includes(qLower) ||
          o.source.toLowerCase().includes(qLower) ||
          (o.rejectionCode ?? '').toLowerCase().includes(qLower) ||
          JSON.stringify(o.normalized ?? {}).toLowerCase().includes(qLower);
        if (!matches) return false;
      }
      return true;
    })
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));

  const offset = Math.max(0, filters.offset ?? 0);
  const limit = Math.min(200, Math.max(1, filters.limit ?? 50));
  const slice = filtered.slice(offset, offset + limit).map((o) => enrichOrderWithContext(db, o));
  return { items: slice, total: filtered.length };
}

export function enrichOrderWithContext(db: OpsDbSlice, order: OrderRecord): OrderWithContext {
  const integ = resolveIntegrationForOrder(db, order.organizationId, order.source);
  const openFailure = db.failedOrders.find(
    (f) => f.organizationId === order.organizationId && f.orderId === order.id && f.status !== 'resolved'
  );
  return {
    ...order,
    integrationId: integ?.id ?? null,
    integrationName: integ?.displayName ?? null,
    hasOpenFailure: Boolean(openFailure),
    openFailedOrderId: openFailure?.id ?? null,
  };
}

export function getOrderDetail(
  db: OpsDbSlice,
  orgId: string,
  orderId: string
): {
  order: OrderWithContext;
  duplicates: DuplicateAttemptRecord[];
  failedCases: FailedOrderRecord[];
  attempts: FailedAttemptRecord[];
  timeline: OrderTimelineEvent[];
} {
  const order = db.orders.find((o) => o.id === orderId && o.organizationId === orgId);
  if (!order) throw new Error('Pedido no encontrado.');

  const duplicates = db.duplicateAttempts
    .filter((d) => d.organizationId === orgId && d.orderId === order.id)
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));

  const failedCases = db.failedOrders
    .filter((f) => f.organizationId === orgId && f.orderId === order.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const failedIds = new Set(failedCases.map((f) => f.id));
  const attempts = db.failedOrderAttempts
    .filter((a) => a.organizationId === orgId && failedIds.has(a.failedOrderId))
    .sort((a, b) => a.attemptNo - b.attemptNo);

  const timeline = getOrderTimeline(db, orgId, order.id);
  return {
    order: enrichOrderWithContext(db, order),
    duplicates,
    failedCases,
    attempts,
    timeline,
  };
}

export function getOrderTimeline(db: OpsDbSlice, orgId: string, orderId: string): OrderTimelineEvent[] {
  const failedIds = new Set(
    db.failedOrders.filter((f) => f.organizationId === orgId && f.orderId === orderId).map((f) => f.id)
  );
  const rawEvents = db.auditLogs
    .filter((log) => {
      if (log.organizationId !== orgId) return false;
      if (log.resourceType === 'order' && log.resourceId === orderId) return true;
      if (log.resourceType === 'failed_order' && log.resourceId && failedIds.has(log.resourceId)) return true;
      const metaOrderId = (log.metadata as Record<string, unknown> | undefined)?.orderId;
      const afterOrderId = (log.afterState as Record<string, unknown> | undefined)?.orderId;
      return metaOrderId === orderId || afterOrderId === orderId;
    })
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));

  let prevMs: number | null = null;
  return rawEvents.map((ev) => {
    const curMs = Date.parse(ev.occurredAt);
    const msSincePrevious = prevMs === null ? null : Math.max(0, curMs - prevMs);
    prevMs = curMs;
    return {
      eventAt: ev.occurredAt,
      eventType: ev.action,
      runId: ev.traceId ?? null,
      actorType: ev.actorType,
      actorLabel: ev.actorLabel,
      details: {
        ...(ev.afterState ?? {}),
        ...(ev.metadata ?? {}),
      },
      msSincePrevious,
    };
  });
}

export function listFailedOrdersForOrg(
  db: OpsDbSlice,
  orgId: string,
  filters: {
    status?: FailedStatus;
    errorClass?: ErrorClass;
    stage?: string;
    q?: string;
    limit?: number;
  }
): {
  items: Array<FailedOrderRecord & { attempts: FailedAttemptRecord[] }>;
  counts: Record<FailedStatus, number>;
} {
  const allOrg = db.failedOrders.filter((f) => f.organizationId === orgId);
  const counts: Record<FailedStatus, number> = {
    pending: 0,
    retry_requested: 0,
    retrying: 0,
    resolved: 0,
    abandoned: 0,
  };
  for (const f of allOrg) {
    counts[f.status] = (counts[f.status] ?? 0) + 1;
  }

  const qLower = filters.q?.trim().toLowerCase() ?? '';
  const items = allOrg
    .filter((f) => {
      if (filters.status && f.status !== filters.status) return false;
      if (filters.errorClass && f.errorClass !== filters.errorClass) return false;
      if (filters.stage && f.stage !== filters.stage) return false;
      if (qLower) {
        const order = db.orders.find((o) => o.id === f.orderId);
        const match =
          (f.externalId ?? order?.externalId ?? '').toLowerCase().includes(qLower) ||
          (f.errorCode ?? '').toLowerCase().includes(qLower) ||
          (f.errorMessage ?? '').toLowerCase().includes(qLower) ||
          f.stage.toLowerCase().includes(qLower);
        if (!match) return false;
      }
      return true;
    })
    .sort((a, b) => b.lastErrorAt.localeCompare(a.lastErrorAt))
    .slice(0, filters.limit ?? 150)
    .map((f) => {
      const order = db.orders.find((o) => o.id === f.orderId);
      const integ = order ? resolveIntegrationForOrder(db, orgId, order.source) : null;
      return {
        ...f,
        externalId: f.externalId ?? order?.externalId,
        source: f.source ?? order?.source,
        integrationId: f.integrationId ?? integ?.id ?? null,
        integrationName: f.integrationName ?? integ?.displayName ?? null,
        attempts: db.failedOrderAttempts
          .filter((a) => a.organizationId === orgId && a.failedOrderId === f.id)
          .sort((a, b) => a.attemptNo - b.attemptNo),
      };
    });

  return { items, counts };
}

export function listAlertsForOrg(
  db: OpsDbSlice,
  orgId: string,
  filters: {
    statusGroup?: 'active' | 'closed' | 'all';
    severity?: AlertSeverity;
    alertType?: AlertType;
  }
): { items: AlertRecord[]; activeCount: number } {
  const all = db.alerts.filter((a) => a.organizationId === orgId);
  const activeCount = all.filter((a) => a.status === 'open' || a.status === 'acknowledged').length;
  const items = all
    .filter((a) => {
      if (filters.statusGroup === 'active' && a.status !== 'open' && a.status !== 'acknowledged') {
        return false;
      }
      if (filters.statusGroup === 'closed' && a.status !== 'resolved' && a.status !== 'auto_resolved') {
        return false;
      }
      if (filters.severity && a.severity !== filters.severity) return false;
      if (filters.alertType && a.alertType !== filters.alertType) return false;
      return true;
    })
    .sort((a, b) => {
      const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (sevDiff !== 0) return sevDiff;
      return b.lastSeenAt.localeCompare(a.lastSeenAt);
    });

  return { items, activeCount };
}

// -------------------- MÉTRICAS, SERIES Y 9 REPORTES (§8 & §15.2) --------------------

function percentile(sortedAsc: number[], p: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = (sortedAsc.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return Number(sortedAsc[lo].toFixed(2));
  const interpolated = sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
  return Number(interpolated.toFixed(2));
}

export function computeSummaryForRange(
  db: OpsDbSlice,
  orgId: string,
  fromMs: number,
  toMs: number,
  includeTest: boolean,
  sourceFilter?: string
): OpsDashboardSummary {
  const ordersInRange = db.orders.filter((o) => {
    if (o.organizationId !== orgId) return false;
    if (!includeTest && o.isTest) return false;
    if (sourceFilter && o.source !== sourceFilter) return false;
    const t = Date.parse(o.receivedAt);
    return t >= fromMs && t <= toMs;
  });

  const processed = ordersInRange.filter((o) => o.status === 'processed').length;
  const rejected = ordersInRange.filter((o) => o.status === 'rejected').length;
  const failed = ordersInRange.filter((o) => o.status === 'failed').length;
  const discarded = ordersInRange.filter((o) => o.status === 'discarded').length;
  const pending = ordersInRange.filter(
    (o) => o.status === 'received' || o.status === 'validated' || o.status === 'processing'
  ).length;
  const received = processed + rejected + failed + discarded + pending;

  const dupsInRange = db.duplicateAttempts.filter((d) => {
    if (d.organizationId !== orgId) return false;
    if (!includeTest && d.isTest) return false;
    if (sourceFilter && d.source !== sourceFilter) return false;
    const t = Date.parse(d.receivedAt);
    return t >= fromMs && t <= toMs;
  });

  const denom = processed + rejected + failed + discarded;
  const successRate = denom > 0 ? Number(((processed / denom) * 100).toFixed(2)) : null;
  const rejectionRate = denom > 0 ? Number(((rejected / denom) * 100).toFixed(2)) : null;

  const durationsSec = ordersInRange
    .filter((o) => o.status === 'processed' && o.processedAt)
    .map((o) => Math.max(0, (Date.parse(o.processedAt!) - Date.parse(o.receivedAt)) / 1000))
    .sort((a, b) => a - b);

  const avgProcessingSeconds =
    durationsSec.length > 0
      ? Number((durationsSec.reduce((s, d) => s + d, 0) / durationsSec.length).toFixed(2))
      : null;
  const p95ProcessingSeconds = percentile(durationsSec, 0.95);

  const openFailures = db.failedOrders.filter(
    (f) => f.organizationId === orgId && f.status !== 'resolved'
  ).length;
  const activeAlerts = db.alerts.filter(
    (a) => a.organizationId === orgId && (a.status === 'open' || a.status === 'acknowledged')
  ).length;

  return {
    received,
    processed,
    rejected,
    failed,
    discarded,
    pending,
    duplicates: dupsInRange.length,
    conflictingDuplicates: dupsInRange.filter((d) => !d.samePayload).length,
    successRate,
    rejectionRate,
    avgProcessingSeconds,
    p95ProcessingSeconds,
    openFailures,
    activeAlerts,
  };
}

export function getOpsDashboardBundle(
  db: OpsDbSlice,
  orgId: string,
  params: { from?: string; to?: string; includeTest?: boolean; source?: string }
): {
  current: OpsDashboardSummary;
  previous: OpsDashboardSummary;
  timeseries: OrdersTimeseriesPoint[];
  rejections: RejectionByReasonRow[];
  integrationsHealth: IntegrationHealthView[];
  recentActivity: AuditLogRecord[];
} {
  const nowMs = Date.now();
  const toMs = params.to ? Date.parse(params.to) : nowMs;
  const fromMs = params.from ? Date.parse(params.from) : toMs - 7 * 86_400_000;
  const spanMs = Math.max(60_000, toMs - fromMs);
  const includeTest = Boolean(params.includeTest);

  const current = computeSummaryForRange(db, orgId, fromMs, toMs, includeTest, params.source);
  const previous = computeSummaryForRange(
    db,
    orgId,
    fromMs - spanMs,
    fromMs - 1,
    includeTest,
    params.source
  );
  const bucketSize: 'hour' | 'day' = spanMs <= 48 * 3600_000 ? 'hour' : 'day';

  return {
    current,
    previous,
    timeseries: getOrdersTimeseries(db, orgId, fromMs, toMs, bucketSize, includeTest, params.source),
    rejections: getRejectionsByReason(db, orgId, fromMs, toMs, includeTest, params.source).slice(0, 5),
    integrationsHealth: listIntegrationsHealth(db, orgId),
    recentActivity: db.auditLogs.filter((l) => l.organizationId === orgId).slice(0, 10),
  };
}

function formatBucketKey(ms: number, bucket: 'hour' | 'day'): string {
  const d = new Date(ms);
  const iso = d.toISOString();
  return bucket === 'hour' ? `${iso.slice(0, 13)}:00` : iso.slice(0, 10);
}

export function getOrdersTimeseries(
  db: OpsDbSlice,
  orgId: string,
  fromMs: number,
  toMs: number,
  bucket: 'hour' | 'day',
  includeTest: boolean,
  sourceFilter?: string
): OrdersTimeseriesPoint[] {
  const map = new Map<
    string,
    { received: number; processed: number; rejected: number; failed: number; durations: number[] }
  >();

  const stepMs = bucket === 'hour' ? 3600_000 : 86_400_000;
  for (let t = fromMs; t <= toMs; t += stepMs) {
    const key = formatBucketKey(t, bucket);
    if (!map.has(key)) {
      map.set(key, { received: 0, processed: 0, rejected: 0, failed: 0, durations: [] });
    }
  }

  for (const o of db.orders) {
    if (o.organizationId !== orgId) continue;
    if (!includeTest && o.isTest) continue;
    if (sourceFilter && o.source !== sourceFilter) continue;
    const ms = Date.parse(o.receivedAt);
    if (ms < fromMs || ms > toMs) continue;
    const key = formatBucketKey(ms, bucket);
    const entry = map.get(key) ?? { received: 0, processed: 0, rejected: 0, failed: 0, durations: [] };
    entry.received += 1;
    if (o.status === 'processed') {
      entry.processed += 1;
      if (o.processedAt) {
        entry.durations.push(Math.max(0, (Date.parse(o.processedAt) - ms) / 1000));
      }
    } else if (o.status === 'rejected') {
      entry.rejected += 1;
    } else if (o.status === 'failed') {
      entry.failed += 1;
    }
    map.set(key, entry);
  }

  return Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([bKey, v]) => ({
      bucket: bKey,
      received: v.received,
      processed: v.processed,
      rejected: v.rejected,
      failed: v.failed,
      avgProcessingSeconds:
        v.durations.length > 0
          ? Number((v.durations.reduce((s, x) => s + x, 0) / v.durations.length).toFixed(2))
          : null,
    }));
}

export function getRejectionsByReason(
  db: OpsDbSlice,
  orgId: string,
  fromMs: number,
  toMs: number,
  includeTest: boolean,
  sourceFilter?: string
): RejectionByReasonRow[] {
  const rejected = db.orders.filter((o) => {
    if (o.organizationId !== orgId || o.status !== 'rejected') return false;
    if (!includeTest && o.isTest) return false;
    if (sourceFilter && o.source !== sourceFilter) return false;
    const ms = Date.parse(o.receivedAt);
    return ms >= fromMs && ms <= toMs;
  });
  const totalRej = rejected.length;
  const groups = new Map<string, { reasonSample: string; total: number }>();
  for (const o of rejected) {
    const code = o.rejectionCode ?? 'SIN_CODIGO';
    const cur = groups.get(code) ?? { reasonSample: o.rejectionReason ?? '—', total: 0 };
    cur.total += 1;
    groups.set(code, cur);
  }
  return Array.from(groups.entries())
    .map(([rejectionCode, v]) => ({
      rejectionCode,
      reasonSample: v.reasonSample,
      total: v.total,
      pct: totalRej > 0 ? Number(((v.total / totalRej) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.total - a.total);
}

export function getErrorsByIntegration(
  db: OpsDbSlice,
  orgId: string,
  fromMs: number,
  toMs: number
): ErrorsByIntegrationRow[] {
  const map = new Map<
    string,
    { integrationId: string | null; integrationName: string; failedAttempts: number; orderIds: Set<string>; permanentErrors: number; otherErrors: number }
  >();

  for (const att of db.failedOrderAttempts) {
    if (att.organizationId !== orgId || att.outcome !== 'failed') continue;
    const ms = Date.parse(att.startedAt);
    if (ms < fromMs || ms > toMs) continue;
    const f = db.failedOrders.find((x) => x.id === att.failedOrderId);
    const order = f ? db.orders.find((o) => o.id === f.orderId) : null;
    const integ = order ? resolveIntegrationForOrder(db, orgId, order.source) : null;
    const key = integ?.id ?? 'unassigned';
    const cur = map.get(key) ?? {
      integrationId: integ?.id ?? null,
      integrationName: integ?.displayName ?? 'Sin integración vinculada',
      failedAttempts: 0,
      orderIds: new Set<string>(),
      permanentErrors: 0,
      otherErrors: 0,
    };
    cur.failedAttempts += 1;
    if (f) cur.orderIds.add(f.orderId);
    if (att.errorClass === 'permanent') cur.permanentErrors += 1;
    else cur.otherErrors += 1;
    map.set(key, cur);
  }

  return Array.from(map.values())
    .map((v) => ({
      integrationId: v.integrationId,
      integrationName: v.integrationName,
      failedAttempts: v.failedAttempts,
      affectedOrders: v.orderIds.size,
      permanentErrors: v.permanentErrors,
      otherErrors: v.otherErrors,
    }))
    .sort((a, b) => b.failedAttempts - a.failedAttempts);
}

export function getRetriesByPeriod(
  db: OpsDbSlice,
  orgId: string,
  fromMs: number,
  toMs: number,
  bucket: 'hour' | 'day'
): RetriesByPeriodPoint[] {
  const map = new Map<string, RetriesByPeriodPoint>();
  for (const att of db.failedOrderAttempts) {
    if (att.organizationId !== orgId || att.triggerType === 'initial') continue;
    const ms = Date.parse(att.startedAt);
    if (ms < fromMs || ms > toMs) continue;
    const key = formatBucketKey(ms, bucket);
    const cur = map.get(key) ?? {
      bucket: key,
      retryAttempts: 0,
      manualRetries: 0,
      autoRetries: 0,
      succeeded: 0,
      failed: 0,
    };
    cur.retryAttempts += 1;
    if (att.triggerType === 'manual') cur.manualRetries += 1;
    else cur.autoRetries += 1;
    if (att.outcome === 'succeeded') cur.succeeded += 1;
    else if (att.outcome === 'failed') cur.failed += 1;
    map.set(key, cur);
  }
  return Array.from(map.values()).sort((a, b) => a.bucket.localeCompare(b.bucket));
}

export function getDuplicatesByPeriod(
  db: OpsDbSlice,
  orgId: string,
  fromMs: number,
  toMs: number,
  bucket: 'hour' | 'day',
  includeTest: boolean
): DuplicatesByPeriodPoint[] {
  const map = new Map<string, DuplicatesByPeriodPoint>();
  for (const d of db.duplicateAttempts) {
    if (d.organizationId !== orgId) continue;
    if (!includeTest && d.isTest) continue;
    const ms = Date.parse(d.receivedAt);
    if (ms < fromMs || ms > toMs) continue;
    const key = formatBucketKey(ms, bucket);
    const cur = map.get(key) ?? { bucket: key, duplicates: 0, conflicting: 0 };
    cur.duplicates += 1;
    if (!d.samePayload) cur.conflicting += 1;
    map.set(key, cur);
  }
  return Array.from(map.values()).sort((a, b) => a.bucket.localeCompare(b.bucket));
}

export function getActivityBySource(
  db: OpsDbSlice,
  orgId: string,
  fromMs: number,
  toMs: number,
  includeTest: boolean
): ActivityBySourceRow[] {
  const map = new Map<string, ActivityBySourceRow>();
  for (const o of db.orders) {
    if (o.organizationId !== orgId) continue;
    if (!includeTest && o.isTest) continue;
    const ms = Date.parse(o.receivedAt);
    if (ms < fromMs || ms > toMs) continue;
    const cur = map.get(o.source) ?? {
      source: o.source,
      received: 0,
      processed: 0,
      rejected: 0,
      failed: 0,
      duplicates: 0,
    };
    cur.received += 1;
    if (o.status === 'processed') cur.processed += 1;
    else if (o.status === 'rejected') cur.rejected += 1;
    else if (o.status === 'failed') cur.failed += 1;
    map.set(o.source, cur);
  }
  for (const d of db.duplicateAttempts) {
    if (d.organizationId !== orgId) continue;
    if (!includeTest && d.isTest) continue;
    const ms = Date.parse(d.receivedAt);
    if (ms < fromMs || ms > toMs) continue;
    const cur = map.get(d.source) ?? {
      source: d.source,
      received: 0,
      processed: 0,
      rejected: 0,
      failed: 0,
      duplicates: 0,
    };
    cur.duplicates += 1;
    map.set(d.source, cur);
  }
  return Array.from(map.values()).sort((a, b) => b.received - a.received);
}

export function runOpsReport(
  db: OpsDbSlice,
  orgId: string,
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
): {
  type: string;
  from: string;
  to: string;
  bucket: 'hour' | 'day';
  current: OpsDashboardSummary;
  previous: OpsDashboardSummary;
  rows: Array<Record<string, unknown>>;
} {
  const nowMs = Date.now();
  const toMs = params.to ? Date.parse(params.to) : nowMs;
  const fromMs = params.from ? Date.parse(params.from) : toMs - 30 * 86_400_000;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
    throw new Error('Rango de fechas inválido.');
  }
  if (toMs - fromMs > 400 * 86_400_000) {
    throw new Error('El rango máximo permitido para reportes es de 400 días.');
  }
  const spanMs = Math.max(60_000, toMs - fromMs);
  const bucket: 'hour' | 'day' = params.bucket ?? (spanMs <= 48 * 3600_000 ? 'hour' : 'day');
  const includeTest = Boolean(params.includeTest);
  const current = computeSummaryForRange(db, orgId, fromMs, toMs, includeTest);
  const previous = computeSummaryForRange(db, orgId, fromMs - spanMs, fromMs - 1, includeTest);

  let rows: Array<Record<string, unknown>> = [];
  switch (params.type) {
    case 'orders_summary':
      rows = [
        { metrica: 'Recibidos', actual: current.received, anterior: previous.received },
        { metrica: 'Procesados', actual: current.processed, anterior: previous.processed },
        { metrica: 'Rechazados', actual: current.rejected, anterior: previous.rejected },
        { metrica: 'Fallidos', actual: current.failed, anterior: previous.failed },
        { metrica: 'Descartados', actual: current.discarded, anterior: previous.discarded },
        { metrica: 'En cola', actual: current.pending, anterior: previous.pending },
        { metrica: 'Duplicados', actual: current.duplicates, anterior: previous.duplicates },
        { metrica: 'Conflictos duplicados', actual: current.conflictingDuplicates, anterior: previous.conflictingDuplicates },
        { metrica: 'Tasa de éxito (%)', actual: current.successRate, anterior: previous.successRate },
        { metrica: 'Tasa de rechazo (%)', actual: current.rejectionRate, anterior: previous.rejectionRate },
      ];
      break;
    case 'orders_volume':
    case 'processing_times':
      rows = getOrdersTimeseries(db, orgId, fromMs, toMs, bucket, includeTest) as unknown as Array<Record<string, unknown>>;
      break;
    case 'rejections_by_reason':
      rows = getRejectionsByReason(db, orgId, fromMs, toMs, includeTest) as unknown as Array<Record<string, unknown>>;
      break;
    case 'errors_by_integration':
      rows = getErrorsByIntegration(db, orgId, fromMs, toMs) as unknown as Array<Record<string, unknown>>;
      break;
    case 'retries_by_period':
      rows = getRetriesByPeriod(db, orgId, fromMs, toMs, bucket) as unknown as Array<Record<string, unknown>>;
      break;
    case 'duplicates_by_period':
      rows = getDuplicatesByPeriod(db, orgId, fromMs, toMs, bucket, includeTest) as unknown as Array<Record<string, unknown>>;
      break;
    case 'activity_by_source':
      rows = getActivityBySource(db, orgId, fromMs, toMs, includeTest) as unknown as Array<Record<string, unknown>>;
      break;
    case 'unresolved_failures':
      rows = db.failedOrders
        .filter((f) => f.organizationId === orgId && f.status !== 'resolved')
        .map((f) => {
          const order = db.orders.find((o) => o.id === f.orderId);
          return {
            failedOrderId: f.id,
            orderId: f.orderId,
            externalId: f.externalId ?? order?.externalId ?? '',
            source: f.source ?? order?.source ?? '',
            stage: f.stage,
            errorClass: f.errorClass,
            errorCode: f.errorCode ?? '',
            status: f.status,
            retryCount: f.retryCount,
            maxRetries: f.maxRetries,
            lastErrorAt: f.lastErrorAt,
          };
        });
      break;
  }

  return {
    type: params.type,
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    bucket,
    current,
    previous,
    rows,
  };
}

export function globalSearch(
  db: OpsDbSlice,
  orgId: string,
  query: string,
  types?: GlobalSearchEntityType[],
  canReadAudit = true,
  limit = 20
): GlobalSearchHit[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const allow = (t: GlobalSearchEntityType) => !types || types.length === 0 || types.includes(t);
  const hits: GlobalSearchHit[] = [];

  if (allow('order')) {
    for (const o of db.orders) {
      if (o.organizationId !== orgId) continue;
      if (
        o.externalId.toLowerCase().includes(q) ||
        o.id.toLowerCase().includes(q) ||
        o.source.toLowerCase().includes(q) ||
        (o.rejectionCode ?? '').toLowerCase().includes(q)
      ) {
        hits.push({
          entityType: 'order',
          entityId: o.id,
          title: `Pedido ${o.externalId}`,
          subtitle: `${o.source} · ${o.status}`,
          status: o.status,
          occurredAt: o.receivedAt,
          orderId: o.id,
        });
      }
    }
  }

  if (allow('error')) {
    for (const f of db.failedOrders) {
      if (f.organizationId !== orgId) continue;
      if (
        (f.externalId ?? '').toLowerCase().includes(q) ||
        (f.errorCode ?? '').toLowerCase().includes(q) ||
        (f.errorMessage ?? '').toLowerCase().includes(q) ||
        f.stage.toLowerCase().includes(q)
      ) {
        hits.push({
          entityType: 'error',
          entityId: f.id,
          title: `Fallo ${f.errorCode ?? f.stage} (${f.externalId ?? f.orderId.slice(0, 8)})`,
          subtitle: f.errorMessage ?? `${f.stage} · ${f.errorClass}`,
          status: f.status,
          occurredAt: f.lastErrorAt,
          orderId: f.orderId,
        });
      }
    }
  }

  if (allow('alert')) {
    for (const a of db.alerts) {
      if (a.organizationId !== orgId) continue;
      if (
        a.title.toLowerCase().includes(q) ||
        (a.description ?? '').toLowerCase().includes(q) ||
        a.alertType.toLowerCase().includes(q)
      ) {
        hits.push({
          entityType: 'alert',
          entityId: a.id,
          title: a.title,
          subtitle: a.description ?? a.alertType,
          status: a.status,
          occurredAt: a.lastSeenAt,
          orderId: a.entityType === 'order' ? a.entityId : null,
        });
      }
    }
  }

  if (allow('integration')) {
    for (const i of db.integrations) {
      if (i.organizationId !== orgId) continue;
      if (i.displayName.toLowerCase().includes(q) || i.systemKey.toLowerCase().includes(q)) {
        hits.push({
          entityType: 'integration',
          entityId: i.id,
          title: i.displayName,
          subtitle: `${i.systemKey} · ${i.healthStatus ?? i.status}`,
          status: i.healthStatus ?? i.status,
          occurredAt: i.lastActivityAt ?? i.lastSyncAt ?? new Date().toISOString(),
          orderId: null,
        });
      }
    }
  }

  if (canReadAudit && allow('audit')) {
    for (const l of db.auditLogs) {
      if (l.organizationId !== orgId) continue;
      if (
        l.action.toLowerCase().includes(q) ||
        l.actorLabel.toLowerCase().includes(q) ||
        l.traceId.toLowerCase().includes(q)
      ) {
        hits.push({
          entityType: 'audit',
          entityId: l.id,
          title: l.action,
          subtitle: `${l.actorLabel} · ${l.resourceType}`,
          status: l.status,
          occurredAt: l.occurredAt,
          orderId: l.resourceType === 'order' ? l.resourceId : null,
        });
      }
    }
  }

  return hits
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    .slice(0, Math.min(50, Math.max(1, limit)));
}

export function purgeOrderPayloads(
  db: OpsDbSlice,
  orgId: string,
  retentionDays: number,
  actor: OpsActor,
  appendAudit: AuditAppender
): { purgedOrders: number; purgedDuplicates: number } {
  const cutoffMs = Date.now() - Math.max(1, retentionDays) * 86_400_000;
  const nowIso = new Date().toISOString();
  let purgedOrders = 0;
  let purgedDuplicates = 0;

  for (const o of db.orders) {
    if (
      o.organizationId === orgId &&
      !o.payloadPurgedAt &&
      (o.status === 'processed' || o.status === 'rejected' || o.status === 'discarded') &&
      Date.parse(o.receivedAt) < cutoffMs
    ) {
      o.payload = { _purged: true, purgedAt: nowIso };
      o.payloadPurgedAt = nowIso;
      o.updatedAt = nowIso;
      purgedOrders += 1;
    }
  }

  for (const d of db.duplicateAttempts) {
    if (d.organizationId === orgId && d.payload && Date.parse(d.receivedAt) < cutoffMs) {
      d.payload = { _purged: true };
      purgedDuplicates += 1;
    }
  }

  appendAudit({
    organizationId: orgId,
    actorType: 'scheduler',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'PAYLOAD_PURGED',
    resourceType: 'organization',
    resourceId: orgId,
    metadata: { retentionDays, purgedOrders, purgedDuplicates },
  });

  return { purgedOrders, purgedDuplicates };
}

export function getPlatformOverview(db: OpsDbSlice): PlatformOverviewRow[] {
  const since24hMs = Date.now() - 24 * 3600_000;
  return db.organizations.map((org) => {
    const activeMembers = db.memberships.filter(
      (m) => m.organizationId === org.id && m.status === 'active'
    ).length;
    const orgOrders = db.orders.filter((o) => o.organizationId === org.id);
    const orders24h = orgOrders.filter((o) => Date.parse(o.receivedAt) >= since24hMs).length;
    const openFailures = db.failedOrders.filter(
      (f) => f.organizationId === org.id && f.status !== 'resolved'
    ).length;
    const openAlerts = db.alerts.filter(
      (a) => a.organizationId === org.id && (a.status === 'open' || a.status === 'acknowledged')
    ).length;
    const lastOrderAt = orgOrders
      .map((o) => o.receivedAt)
      .sort((a, b) => b.localeCompare(a))[0] ?? null;

    return {
      organizationId: org.id,
      name: org.name,
      slug: org.slug,
      isActive: isOrgActive(org),
      isTest: Boolean(org.isTest),
      timezone: org.timezone ?? 'UTC',
      activeMembers,
      orders24h,
      openFailures,
      openAlerts,
      lastOrderAt,
    };
  });
}

// -------------------- SEED REALISTA DE OPERACIONES FICT-SHOP (~180 PEDIDOS) --------------------

export function seedDemoOperationsForOrg(
  db: OpsDbSlice,
  orgId: string,
  actor: OpsActor,
  appendAudit: AuditAppender
): { ordersSeeded: number; failuresSeeded: number; alertsEvaluated: number } {
  ensureV02OrgDefaults(db, orgId);
  if (db.orders.some((o) => o.organizationId === orgId)) {
    const evalRes = evaluateAlerts(db, orgId, Date.now(), appendAudit);
    return { ordersSeeded: 0, failuresSeeded: 0, alertsEvaluated: evalRes.activeAlerts };
  }

  const nowMs = Date.now();
  const org = db.organizations.find((o) => o.id === orgId);
  if (org && !org.timezone) org.timezone = 'America/Mexico_City';

  // Vincular fuentes operativas FICT-SHOP, FICT-MARKET y FICT-B2B con integraciones existentes o propias
  const ensureInteg = (
    systemKey: string,
    displayName: string,
    description: string,
    expectedIntervalMinutes: number | null,
    healthStatus: HealthStatus,
    consecutiveErrors: number,
    lastError: string | null,
    lastReceivedOffsetMin: number
  ): OpsIntegrationLike => {
    let existing = db.integrations.find((i) => i.organizationId === orgId && i.systemKey === systemKey);
    const recvIso = new Date(nowMs - lastReceivedOffsetMin * 60_000).toISOString();
    if (!existing) {
      existing = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        systemKey,
        displayName,
        description,
        category: 'business_app',
        isCustom: true,
        baseUrl: `https://api.${systemKey}.example.com/orders`,
        authMode: 'hmac',
        secretValue: null,
        scopes: ['orders:ingest', 'orders:sync'],
        status: healthStatus === 'down' ? 'error' : 'connected',
        lastSyncAt: recvIso,
        lastSyncSummary: lastError ?? 'Sincronización operativa verificada.',
        lastError,
        expectedIntervalMinutes,
        healthStatus,
        lastActivityAt: recvIso,
        lastReceivedAt: recvIso,
        lastErrorAt: lastError ? recvIso : null,
        consecutiveErrors,
        isActive: true,
        config: { channel: systemKey, batchSize: 25, retryPolicy: 'exponential' },
      };
      db.integrations.push(existing);
    } else {
      existing.expectedIntervalMinutes = expectedIntervalMinutes;
      existing.healthStatus = healthStatus;
      existing.consecutiveErrors = consecutiveErrors;
      existing.lastError = lastError;
      existing.lastReceivedAt = recvIso;
      existing.lastActivityAt = recvIso;
      existing.isActive = true;
    }
    return existing;
  };

  const integShop = ensureInteg(
    'fict_shop',
    'FICT-SHOP Webhooks',
    'Canal principal de comercio electrónico con pedidos entrantes y validación HMAC.',
    30,
    'healthy',
    0,
    null,
    5
  );
  const integMarket = ensureInteg(
    'fict_market',
    'FICT-MARKET API',
    'Marketplace externo conectado vía polling cada 15 minutos.',
    15,
    'degraded',
    2,
    'Latencia elevada al consultar endpoint /v2/fulfillments (HTTP 502 intermitente).',
    45 // Supera 15m -> dispara integration_inactive + connection_problem
  );
  const integB2b = ensureInteg(
    'fict_b2b',
    'FICT-B2B ERP',
    'Sincronización ERP B2B con órdenes mayoristas y facturación.',
    120,
    'down',
    4,
    'ECONNREFUSED al conectar con ERP mayorista después de 4 intentos consecutivos.',
    18
  );

  const sourcesSeed = [
    { sourceKey: 'FICT-SHOP', name: 'Tienda Online FICT-SHOP', integ: integShop },
    { sourceKey: 'FICT-MARKET', name: 'Marketplace FICT-MARKET', integ: integMarket },
    { sourceKey: 'FICT-B2B', name: 'Portal Mayorista FICT-B2B', integ: integB2b },
  ];
  for (const s of sourcesSeed) {
    if (!db.orderSources.some((x) => x.organizationId === orgId && x.sourceKey === s.sourceKey)) {
      db.orderSources.push({
        id: crypto.randomUUID(),
        organizationId: orgId,
        integrationId: s.integ.id,
        integrationKey: s.integ.systemKey,
        sourceKey: s.sourceKey,
        name: s.name,
        isActive: true,
        createdAt: new Date(nowMs - 35 * 86_400_000).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      });
    }
  }

  const customerNames = [
    'Comercial Norte S.A.',
    'Distribuidora Pacífico',
    'Logística Altamira',
    'Grupo Solís',
    'Alimentos del Valle',
    'TecnoRetail MX',
    'Ferretería Industrial',
    'Farmacias Unión',
  ];
  const rejectionCodes = [
    { code: 'INVALID_SKU', reason: 'SKU de catálogo inexistente o descontinuado en ERP.' },
    { code: 'MISSING_TAX_ID', reason: 'Falta identificador fiscal RFC/VAT para pedido B2B.' },
    { code: 'INVALID_AMOUNT', reason: 'El total del pedido no coincide con la suma de ítems.' },
    { code: 'OUT_OF_COVERAGE', reason: 'Código postal fuera de zona logística autorizada.' },
  ];

  let ordersSeeded = 0;
  let failuresSeeded = 0;

  // 170 pedidos históricos a lo largo de 30 días + 10 recientes
  for (let i = 1; i <= 180; i++) {
    const srcDef = sourcesSeed[i % 3];
    // Más peso en últimos 7 días
    const ageHours = i <= 60 ? (i * 2.5) : 150 + (i - 60) * 4.5;
    const recvMs = nowMs - ageHours * 3600_000;
    const recvIso = new Date(recvMs).toISOString();
    const extId = `ORD-${String(10000 + i)}`;
    const customer = customerNames[i % customerNames.length];
    const unitPrice = 45 + (i % 7) * 18.5;
    const qty = 1 + (i % 4);
    const total = Number((unitPrice * qty).toFixed(2));
    const payload = {
      order_ref: extId,
      channel: srcDef.sourceKey,
      currency: i % 5 === 0 ? 'EUR' : 'USD',
      total,
      customer: {
        name: customer,
        email: `compras.${(i % 8) + 1}@${srcDef.integ.systemKey}.example.com`,
      },
      items: [{ sku: `SKU-${200 + (i % 25)}`, qty, unit_price: unitPrice }],
    };

    const res = ingestOrder(
      db,
      orgId,
      {
        source: srcDef.sourceKey,
        externalId: extId,
        payload,
        normalized: buildNormalizedOrder(payload),
        receivedAt: recvIso,
        isTest: i % 25 === 0,
      },
      { id: 'n8n-ingest', email: 'n8n Ingestion Flow', actorType: 'n8n' },
      appendAudit
    );
    ordersSeeded += 1;

    const order = res.order;

    // Distribución realista de estados
    if (i <= 4) {
      // 4 pedidos atascados hace > 90 minutos para disparar alerta order_stuck
      const stuckIso = new Date(nowMs - (95 + i * 20) * 60_000).toISOString();
      setOrderStatus(
        db,
        orgId,
        order.id,
        { newStatus: 'validated', validationResult: runOrderPayloadValidation(payload), occurredAt: recvIso },
        { id: 'n8n-ingest', email: 'n8n Validation', actorType: 'n8n' },
        appendAudit
      );
      setOrderStatus(
        db,
        orgId,
        order.id,
        { newStatus: 'processing', occurredAt: stuckIso },
        { id: 'n8n-ingest', email: 'n8n Worker', actorType: 'n8n' },
        appendAudit
      );
    } else if (i >= 5 && i <= 18) {
      // 14 pedidos fallidos (pendientes, retrying, abandonados por max_retries y permanent_error)
      setOrderStatus(
        db,
        orgId,
        order.id,
        { newStatus: 'validated', validationResult: runOrderPayloadValidation(payload), occurredAt: new Date(recvMs + 4_000).toISOString() },
        { id: 'n8n-ingest', email: 'n8n Validation', actorType: 'n8n' },
        appendAudit
      );
      setOrderStatus(
        db,
        orgId,
        order.id,
        { newStatus: 'processing', occurredAt: new Date(recvMs + 8_000).toISOString() },
        { id: 'n8n-ingest', email: 'n8n Worker', actorType: 'n8n' },
        appendAudit
      );

      const isPerm = i === 15 || i === 16;
      const isExhausted = i === 17 || i === 18;
      const isRepeated = i >= 5 && i <= 10; // 6 errores misma firma -> repeated_error + error_accumulation
      const errTime = new Date(nowMs - (i * 4) * 60_000).toISOString();

      const failed = recordFailure(
        db,
        orgId,
        {
          orderId: order.id,
          stage: isPerm ? 'erp_mapping' : 'erp_sync',
          errorClass: isPerm ? 'permanent' : 'transient',
          errorCode: isPerm ? 'SCHEMA_MISMATCH' : isRepeated ? 'ERP_TIMEOUT_504' : 'RATE_LIMIT_429',
          errorMessage: isPerm
            ? 'El campo fiscal customer.tax_id rechazado permanentemente por ERP.'
            : isRepeated
            ? 'Gateway Timeout 504 esperando respuesta de ERP.'
            : 'Límite de peticiones alcanzado en API destino (429).',
          occurredAt: errTime,
        },
        { id: 'n8n-worker', email: 'n8n Fulfillment', actorType: 'n8n' },
        appendAudit
      );

      if (isExhausted) {
        failed.retryCount = 5;
        failed.maxRetries = 5;
        failed.status = 'abandoned';
        failed.abandonedReason = 'max_retries';
        failed.nextRetryAt = null;
      } else if (i === 11 || i === 12) {
        failed.status = 'retrying';
        failed.retryCount = 2;
        failed.leaseOwner = 'n8n-worker-01';
        failed.leaseExpiresAt = new Date(nowMs + 10 * 60_000).toISOString();
      }
      failuresSeeded += 1;
    } else if (i >= 19 && i <= 34) {
      // 16 pedidos rechazados por validación
      const rej = rejectionCodes[i % rejectionCodes.length];
      setOrderStatus(
        db,
        orgId,
        order.id,
        {
          newStatus: 'rejected',
          rejectionCode: rej.code,
          rejectionReason: rej.reason,
          validationResult: {
            passed: false,
            checks: [
              { rule: 'required_items', passed: true },
              { rule: rej.code.toLowerCase(), passed: false, message: rej.reason },
            ],
          },
          occurredAt: new Date(recvMs + 6_000).toISOString(),
        },
        { id: 'n8n-val', email: 'n8n Validator', actorType: 'n8n' },
        appendAudit
      );
    } else {
      // Pedidos procesados con tiempos realistas (4s - 65s)
      const valAt = new Date(recvMs + 2_000 + (i % 5) * 1_000).toISOString();
      const procStartAt = new Date(recvMs + 5_000 + (i % 7) * 1_000).toISOString();
      const doneAt = new Date(recvMs + 9_000 + (i % 45) * 1_200).toISOString();
      setOrderStatus(
        db,
        orgId,
        order.id,
        { newStatus: 'validated', validationResult: runOrderPayloadValidation(payload), occurredAt: valAt },
        { id: 'n8n-val', email: 'n8n Validator', actorType: 'n8n' },
        appendAudit
      );
      setOrderStatus(
        db,
        orgId,
        order.id,
        { newStatus: 'processing', occurredAt: procStartAt },
        { id: 'n8n-worker', email: 'n8n Worker', actorType: 'n8n' },
        appendAudit
      );
      setOrderStatus(
        db,
        orgId,
        order.id,
        { newStatus: 'processed', occurredAt: doneAt },
        { id: 'n8n-worker', email: 'n8n Worker', actorType: 'n8n' },
        appendAudit
      );
    }
  }

  // Sembrar 8 duplicados exactos y 3 duplicados conflictivos (para probar DiffViewer y alerta duplicate_conflict)
  const sampleOrders = db.orders.filter((o) => o.organizationId === orgId).slice(0, 11);
  sampleOrders.forEach((o, idx) => {
    const isConflict = idx < 3;
    const dupPayload = isConflict
      ? {
          ...o.payload,
          total: Number(((Number(o.payload.total ?? 100)) + 75.5).toFixed(2)),
          priority: 'EXPRESS_OVERRIDE',
          notes: 'Modificación en reenvío duplicado detectada por NEXORA.',
        }
      : o.payload;

    ingestOrder(
      db,
      orgId,
      {
        source: o.source,
        externalId: o.externalId,
        payload: dupPayload,
        receivedAt: new Date(nowMs - (idx + 1) * 35 * 60_000).toISOString(),
        isTest: o.isTest,
      },
      { id: 'n8n-ingest', email: 'n8n Webhook Replay', actorType: 'n8n' },
      appendAudit
    );
  });

  // Evaluar las 7 reglas de alerta para dejar el tablero operativo listo
  const evalRes = evaluateAlerts(db, orgId, nowMs, appendAudit);

  appendAudit({
    organizationId: orgId,
    actorType: 'user',
    actorId: actor.id,
    actorLabel: actor.email,
    action: 'LEGACY_IMPORT',
    resourceType: 'organization',
    resourceId: orgId,
    metadata: {
      dataset: 'FICT-SHOP-DEMO',
      ordersSeeded,
      failuresSeeded,
      activeAlerts: evalRes.activeAlerts,
    },
  });

  return { ordersSeeded, failuresSeeded, alertsEvaluated: evalRes.activeAlerts };
}
