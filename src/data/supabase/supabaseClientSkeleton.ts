import type {
  ActivityBySourceRow,
  AlertRecord,
  AlertRuleRecord,
  AlertSeverity,
  AlertType,
  BulkRetryResult,
  DuplicateAttemptRecord,
  DuplicatesByPeriodPoint,
  ErrorsByIntegrationRow,
  FailedAttemptRecord,
  FailedOrderRecord,
  GlobalSearchEntityType,
  GlobalSearchHit,
  IntegrationHealthView,
  OpsDashboardSummary,
  OrderRecord,
  OrderSourceRecord,
  OrderStatus,
  OrderTimelineEvent,
  OrderWithContext,
  OrdersTimeseriesPoint,
  PlatformOverviewRow,
  RejectionByReasonRow,
  ResolutionType,
  RetriesByPeriodPoint,
} from '../../shared/nexoraTypes';

/**
 * Contrato unificado del cliente operativo v0.2 de NEXORA.
 * En la aplicación activa, ExpressClient invoca la API REST/RPC del servidor local (`/api/*`),
 * mientras SupabaseClientSkeleton documenta el conector tipado hacia Supabase PostgREST/RPC
 * usando únicamente variables públicas (`VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`).
 */
export interface NexoraV02Client {
  dashboardSummary(params: {
    orgId: string;
    from: string;
    to: string;
    integrationId?: string | null;
    source?: string | null;
    statuses?: OrderStatus[] | null;
    includeTest?: boolean;
  }): Promise<OpsDashboardSummary>;

  ordersTimeseries(params: {
    orgId: string;
    from: string;
    to: string;
    bucket: 'hour' | 'day' | 'week' | 'month';
    integrationId?: string | null;
    source?: string | null;
    includeTest?: boolean;
  }): Promise<OrdersTimeseriesPoint[]>;

  rejectionsByReason(params: {
    orgId: string;
    from: string;
    to: string;
    integrationId?: string | null;
    source?: string | null;
    includeTest?: boolean;
  }): Promise<RejectionByReasonRow[]>;

  errorsByIntegration(params: {
    orgId: string;
    from: string;
    to: string;
  }): Promise<ErrorsByIntegrationRow[]>;

  retriesByPeriod(params: {
    orgId: string;
    from: string;
    to: string;
    bucket: 'hour' | 'day' | 'week' | 'month';
  }): Promise<RetriesByPeriodPoint[]>;

  duplicatesByPeriod(params: {
    orgId: string;
    from: string;
    to: string;
    bucket: 'hour' | 'day' | 'week' | 'month';
  }): Promise<DuplicatesByPeriodPoint[]>;

  activityBySource(params: {
    orgId: string;
    from: string;
    to: string;
    includeTest?: boolean;
  }): Promise<ActivityBySourceRow[]>;

  listOrders(params: {
    orgId: string;
    from?: string;
    to?: string;
    statuses?: OrderStatus[];
    source?: string;
    integrationId?: string;
    onlyDuplicates?: boolean;
    onlyConflicts?: boolean;
    onlyOpenFailure?: boolean;
    includeTest?: boolean;
    search?: string;
    cursor?: string | null;
    limit?: number;
  }): Promise<{ orders: OrderWithContext[]; nextCursor: string | null }>;

  getOrderDetail(orgId: string, orderId: string): Promise<{
    order: OrderWithContext;
    duplicates: DuplicateAttemptRecord[];
    failedOrder: FailedOrderRecord | null;
    attempts: FailedAttemptRecord[];
    timeline: OrderTimelineEvent[];
  }>;

  orderTimeline(orgId: string, orderId: string): Promise<OrderTimelineEvent[]>;

  listFailedOrders(orgId: string, params?: { status?: string }): Promise<FailedOrderRecord[]>;
  listAttempts(orgId: string, failedOrderId: string): Promise<FailedAttemptRecord[]>;
  requestRetry(orgId: string, failedOrderId: string, note?: string): Promise<void>;
  requestRetryBulk(orgId: string, failedOrderIds: string[], note?: string): Promise<BulkRetryResult>;
  resolveFailureManually(
    orgId: string,
    failedOrderId: string,
    resolution: Extract<ResolutionType, 'manually_processed' | 'discarded'>,
    note: string
  ): Promise<void>;

  listAlerts(orgId: string): Promise<AlertRecord[]>;
  acknowledgeAlert(orgId: string, alertId: string, assignToUserId?: string | null): Promise<void>;
  resolveAlert(orgId: string, alertId: string, note?: string): Promise<void>;

  listOrderSources(orgId: string): Promise<OrderSourceRecord[]>;
  listIntegrationsHealth(orgId: string): Promise<IntegrationHealthView[]>;
  listAlertRules(orgId: string): Promise<AlertRuleRecord[]>;
  updateAlertRule(
    orgId: string,
    alertType: AlertType,
    patch: {
      enabled: boolean;
      severity?: AlertSeverity | null;
      threshold?: number | null;
      windowMinutes?: number | null;
      cooldownMinutes?: number | null;
    }
  ): Promise<void>;

  globalSearch(params: {
    orgId: string;
    query: string;
    types?: GlobalSearchEntityType[];
    from?: string;
    to?: string;
    limit?: number;
  }): Promise<GlobalSearchHit[]>;

  logExport(params: {
    orgId: string;
    kind: 'orders' | 'errors' | 'alerts' | 'audit' | 'search' | 'report';
    filters: Record<string, unknown>;
    rowCount: number;
  }): Promise<void>;

  platformOverview(): Promise<PlatformOverviewRow[]>;
}

/**
 * Esqueleto tipado para conexión directa con Supabase (`@supabase/supabase-js`).
 * - Solo lee variables públicas VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY.
 * - Todas las escrituras pasan exclusivamente por RPC `SECURITY DEFINER` o Edge Functions con sesión `aal2`.
 * - No incluye credenciales ni clave `service_role`.
 */
export class SupabaseClientSkeleton implements Partial<NexoraV02Client> {
  private readonly url: string;
  private readonly anonKey: string;

  constructor() {
    this.url = import.meta.env.VITE_SUPABASE_URL ?? '';
    this.anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.url && this.anonKey);
  }

  private assertReady(): void {
    if (!this.isConfigured()) {
      throw new Error(
        'SupabaseClientSkeleton: configura VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY antes de activar el modo Supabase.'
      );
    }
  }

  async dashboardSummary(params: {
    orgId: string;
    from: string;
    to: string;
    integrationId?: string | null;
    source?: string | null;
    statuses?: OrderStatus[] | null;
  }): Promise<OpsDashboardSummary> {
    this.assertReady();
    // TODO(supabase): invocar `supabase.rpc('dashboard_summary', { p_org: params.orgId, p_from: params.from, p_to: params.to, p_integration: params.integrationId ?? null, p_source: params.source ?? null, p_statuses: params.statuses ?? null })`
    throw new Error(`Supabase RPC dashboard_summary pendiente de enlace para org ${params.orgId}`);
  }

  async requestRetry(orgId: string, failedOrderId: string, note?: string): Promise<void> {
    this.assertReady();
    // TODO(supabase): invocar `supabase.rpc('request_retry', { p_failed: failedOrderId, p_note: note ?? null })`
    throw new Error(`Supabase RPC request_retry(${failedOrderId}, org=${orgId}, note=${note ?? ''}) pendiente`);
  }

  async requestRetryBulk(orgId: string, failedOrderIds: string[], note?: string): Promise<BulkRetryResult> {
    this.assertReady();
    // TODO(supabase): invocar `supabase.rpc('request_retry_bulk', { p_ids: failedOrderIds, p_note: note ?? null })`
    throw new Error(`Supabase RPC request_retry_bulk(${failedOrderIds.length} ids, org=${orgId}, note=${note ?? ''}) pendiente`);
  }

  async resolveFailureManually(
    orgId: string,
    failedOrderId: string,
    resolution: Extract<ResolutionType, 'manually_processed' | 'discarded'>,
    note: string
  ): Promise<void> {
    this.assertReady();
    // TODO(supabase): invocar `supabase.rpc('resolve_failure_manually', { p_failed: failedOrderId, p_resolution: resolution, p_note: note })`
    throw new Error(`Supabase RPC resolve_failure_manually(${failedOrderId}, ${resolution}, org=${orgId}, note=${note.length}) pendiente`);
  }

  async orderTimeline(orgId: string, orderId: string): Promise<OrderTimelineEvent[]> {
    this.assertReady();
    // TODO(supabase): invocar `supabase.rpc('order_timeline', { p_order: orderId })`
    throw new Error(`Supabase RPC order_timeline(${orderId}, org=${orgId}) pendiente`);
  }

  async logExport(params: {
    orgId: string;
    kind: 'orders' | 'errors' | 'alerts' | 'audit' | 'search' | 'report';
    filters: Record<string, unknown>;
    rowCount: number;
  }): Promise<void> {
    this.assertReady();
    // TODO(supabase): invocar `supabase.rpc('log_export', { p_org: params.orgId, p_kind: params.kind, p_filters: params.filters, p_row_count: params.rowCount })`
    throw new Error(`Supabase RPC log_export(${params.kind}, org=${params.orgId}) pendiente`);
  }

  async getOrderDetail(orgId: string, orderId: string): Promise<{
    order: OrderWithContext;
    duplicates: DuplicateAttemptRecord[];
    failedOrder: FailedOrderRecord | null;
    attempts: FailedAttemptRecord[];
    timeline: OrderTimelineEvent[];
  }> {
    this.assertReady();
    // TODO(supabase): consultar `orders`, `duplicate_attempts`, `failed_orders`, `failed_order_attempts` filtrados por organization_id + RPC `order_timeline`
    throw new Error(`Supabase query getOrderDetail(${orderId}, org=${orgId}) pendiente`);
  }
}
