import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Cpu,
  Database,
  FileSearch,
  Plug,
  RefreshCw,
  Share2,
  Sparkles,
  Workflow,
} from 'lucide-react';
import type {
  AuditLogRecord,
  IntegrationHealthView,
  IntegrationStatus,
  OpsDashboardSummary,
  OrderSourceRecord,
  OrderStatus,
  OrdersTimeseriesPoint,
  OrganizationRecord,
  PermissionCode,
  RejectionByReasonRow,
  RoleRecord,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';
import {
  formatCountDelta,
  formatDurationSeconds,
  formatNumber,
  formatPercent,
  formatPpDelta,
} from '../lib/format';
import { canManageIntegrations } from '../lib/permissions';
import { getHealthStatusMeta } from '../lib/statusMap';
import {
  BarList,
  KpiMetricBlock,
  RelativeTime,
  StatusFunnel,
  StatusIndicator,
  TimeSeriesChart,
} from './ops/OpsShared';

interface DashboardSummaryResponse {
  organization: OrganizationRecord;
  role: RoleRecord;
  systemStatus: {
    nexora: IntegrationStatus;
    n8n: IntegrationStatus;
    supabase: IntegrationStatus;
    aiProviders: IntegrationStatus;
  };
  metrics: {
    activeMembers: number;
    activeAgents: number;
    pausedAgents: number;
    totalRuns: number;
    automationsExecuted: number;
    pendingApprovals: number;
    pendingTasks: number;
    configuredIntegrations: number;
    totalIntegrations: number;
    connectedIntegrations: number;
    socialAccountsConnected: number;
    socialAccountsTotal: number;
    recentErrorsCount: number;
    tokensInputTotal: number;
    tokensOutputTotal: number;
  };
  alerts: Array<{ severity: 'info' | 'warning' | 'error'; area: string; message: string }>;
  recentErrors: AuditLogRecord[];
  recentAudit: AuditLogRecord[];
}

interface OpsDashboardBundle {
  current: OpsDashboardSummary;
  previous: OpsDashboardSummary;
  timeseries: OrdersTimeseriesPoint[];
  rejections: RejectionByReasonRow[];
  integrationsHealth: IntegrationHealthView[];
  recentActivity: AuditLogRecord[];
}

export type DashboardTargetTab =
  | 'orders'
  | 'errors'
  | 'alerts'
  | 'reports'
  | 'core'
  | 'automations'
  | 'n8n'
  | 'integrations'
  | 'social'
  | 'agents'
  | 'rbac'
  | 'ai_providers'
  | 'audit';

interface DashboardViewProps {
  token: string;
  organizationId: string;
  userPermissions?: Set<PermissionCode>;
  refreshNonce?: number;
  onNavigate: (
    tab: DashboardTargetTab,
    filter?: { orderStatus?: OrderStatus; conflictingOnly?: boolean }
  ) => void;
  onDataMutated?: () => void;
}

function statusLabel(status: IntegrationStatus): string {
  switch (status) {
    case 'connected':
      return 'Conectado';
    case 'configured':
      return 'Pendiente de prueba';
    case 'error':
      return 'Error';
    case 'disabled':
      return 'Deshabilitado';
    case 'pending':
    case 'disconnected':
    default:
      return 'No conectado';
  }
}

function statusColorClass(status: IntegrationStatus): string {
  if (status === 'connected') return 'text-emerald-600 dark:text-emerald-400';
  if (status === 'error') return 'text-red-600 dark:text-red-400';
  if (status === 'configured') return 'text-blue-600 dark:text-blue-400';
  return 'text-amber-600 dark:text-amber-400';
}

export function DashboardView({
  token,
  organizationId,
  userPermissions,
  refreshNonce = 0,
  onNavigate,
  onDataMutated,
}: DashboardViewProps) {
  const [data, setData] = useState<DashboardSummaryResponse | null>(null);
  const [ops, setOps] = useState<OpsDashboardBundle | null>(null);
  const [sources, setSources] = useState<OrderSourceRecord[]>([]);
  const [rangePreset, setRangePreset] = useState<'24h' | '7d' | '30d'>('7d');
  const [sourceFilter, setSourceFilter] = useState('');
  const [includeTest, setIncludeTest] = useState(false);

  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [seedMessage, setSeedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canSeedDemo = userPermissions ? canManageIntegrations(userPermissions) : false;

  async function loadAll(silent = false) {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const hours = rangePreset === '24h' ? 24 : rangePreset === '7d' ? 24 * 7 : 24 * 30;
      const to = new Date().toISOString();
      const from = new Date(Date.now() - hours * 3600_000).toISOString();
      const opsQs = new URLSearchParams({
        from,
        to,
        includeTest: includeTest ? 'true' : 'false',
      });
      if (sourceFilter) opsQs.set('source', sourceFilter);

      const [coreRes, opsRes, sourcesRes] = await Promise.allSettled([
        apiRequest<DashboardSummaryResponse>(`/api/orgs/${organizationId}/dashboard`, { token }),
        apiRequest<OpsDashboardBundle>(
          `/api/orgs/${organizationId}/ops/dashboard?${opsQs.toString()}`,
          { token }
        ),
        apiRequest<{ sources: OrderSourceRecord[] }>(`/api/orgs/${organizationId}/sources`, {
          token,
        }),
      ]);

      if (coreRes.status === 'fulfilled') {
        setData(coreRes.value);
      } else {
        throw coreRes.reason;
      }

      if (opsRes.status === 'fulfilled') {
        setOps(opsRes.value);
      }
      if (sourcesRes.status === 'fulfilled') {
        setSources(sourcesRes.value.sources);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando dashboard');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll(false);
  }, [token, organizationId, rangePreset, sourceFilter, includeTest]);

  useEffect(() => {
    if (refreshNonce > 0) {
      void loadAll(true);
    }
  }, [refreshNonce]);

  async function handleSeedDemo() {
    setSeeding(true);
    setSeedMessage(null);
    try {
      const res = await apiRequest<{
        ordersSeeded: number;
        failuresSeeded: number;
        alertsEvaluated: number;
      }>(`/api/orgs/${organizationId}/orders/seed-demo`, { method: 'POST', token });
      setSeedMessage(
        `Dataset FICT-SHOP cargado: ${res.ordersSeeded} pedidos operativos, ${res.failuresSeeded} fallos y ${res.alertsEvaluated} alertas activas.`
      );
      await loadAll(true);
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el dataset demo');
    } finally {
      setSeeding(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-28 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse"
            />
          ))}
        </div>
        <div className="h-64 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="p-6 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
        {error ?? 'No hay información disponible para esta organización.'}
      </div>
    );
  }

  const tokenUsagePct = Math.min(
    100,
    Math.round((data.organization.tokensUsedThisMonth / data.organization.monthlyTokenLimit) * 100)
  );
  const timeZone = data.organization.timezone ?? 'UTC';

  const cur = ops?.current;
  const prev = ops?.previous;
  const recDelta = cur && prev ? formatCountDelta(cur.received, prev.received) : null;
  const succDelta = cur && prev ? formatPpDelta(cur.successRate, prev.successRate) : null;
  const rejDelta = cur && prev ? formatPpDelta(cur.rejectionRate, prev.rejectionRate) : null;
  const failDelta = cur && prev ? formatCountDelta(cur.failed, prev.failed) : null;
  const dupDelta = cur && prev ? formatCountDelta(cur.duplicates, prev.duplicates) : null;

  const hasAttentionItems =
    cur && (cur.openFailures > 0 || cur.activeAlerts > 0 || cur.conflictingDuplicates > 0);

  return (
    <div className="space-y-8">
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            NEXORA Control Center · Plan {data.organization.plan} · Tu rol: {data.role.name} · Zona{' '}
            <span className="font-mono">{timeZone}</span>
          </p>
          <h1 className="font-display text-2xl font-bold tracking-tight mt-1 text-balance">
            {data.organization.name}
          </h1>
        </div>
        <div className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums text-left md:text-right">
          <div>
            Cuota mensual IA: {data.organization.tokensUsedThisMonth.toLocaleString('es-ES')} /{' '}
            {data.organization.monthlyTokenLimit.toLocaleString('es-ES')} tokens ({tokenUsagePct}%)
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {data.metrics.tokensInputTotal > 0 || data.metrics.tokensOutputTotal > 0
              ? `Entrada: ${data.metrics.tokensInputTotal.toLocaleString('es-ES')} · Salida: ${data.metrics.tokensOutputTotal.toLocaleString('es-ES')}`
              : 'Sin consumo real de tokens registrado aún'}
          </div>
        </div>
      </section>

      {seedMessage && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-200">
          {seedMessage}
        </div>
      )}

      {/* Barra de filtros operativos v0.2 */}
      {ops && (
        <section className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                Resumen Operativo de Pedidos
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Comparativa automática contra el período inmediato anterior.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-white dark:bg-slate-900">
                {(['24h', '7d', '30d'] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setRangePreset(preset)}
                    className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                      rangePreset === preset
                        ? 'bg-slate-900 dark:bg-indigo-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {preset === '24h' ? 'Últimas 24h' : preset === '7d' ? '7 días' : '30 días'}
                  </button>
                ))}
              </div>

              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Todas las fuentes</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.sourceKey}>
                    {s.name} ({s.sourceKey})
                  </option>
                ))}
              </select>

              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeTest}
                  onChange={(e) => setIncludeTest(e.target.checked)}
                />
                <span>Incluir prueba</span>
              </label>

              {canSeedDemo && cur && cur.received === 0 && (
                <button
                  type="button"
                  disabled={seeding}
                  onClick={() => void handleSeedDemo()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{seeding ? 'Cargando...' : 'Cargar dataset demo FICT-SHOP'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void loadAll(true)}
                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800"
                title="Actualizar métricas"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Franja de atención inmediata */}
          {hasAttentionItems && cur && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-800/80 bg-amber-50/70 dark:bg-amber-950/20 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 font-medium">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Atención operativa requerida:</span>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                {cur.openFailures > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('errors')}
                    className="font-medium text-rose-700 dark:text-rose-400 hover:underline tabular-nums"
                  >
                    {formatNumber(cur.openFailures)} fallo(s) abierto(s) →
                  </button>
                )}
                {cur.activeAlerts > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('alerts')}
                    className="font-medium text-amber-800 dark:text-amber-300 hover:underline tabular-nums"
                  >
                    {formatNumber(cur.activeAlerts)} alerta(s) activa(s) →
                  </button>
                )}
                {cur.conflictingDuplicates > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('orders', { conflictingOnly: true })}
                    className="font-medium text-amber-800 dark:text-amber-300 hover:underline tabular-nums"
                  >
                    {formatNumber(cur.conflictingDuplicates)} duplicado(s) conflictivo(s) →
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Grid KPI con divisores hairline */}
          {cur && (
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800 overflow-hidden">
              <KpiMetricBlock
                label="Recibidos"
                value={formatNumber(cur.received)}
                deltaLabel={recDelta?.label}
                deltaDirection={recDelta?.direction}
                subtitle={`${formatNumber(cur.pending)} en curso`}
                onClick={() => onNavigate('orders')}
              />
              <KpiMetricBlock
                label="Procesados"
                value={formatPercent(cur.successRate)}
                deltaLabel={succDelta?.label}
                deltaDirection={succDelta?.direction}
                subtitle={`${formatNumber(cur.processed)} completados`}
                onClick={() => onNavigate('orders', { orderStatus: 'processed' })}
              />
              <KpiMetricBlock
                label="Rechazados"
                value={formatPercent(cur.rejectionRate)}
                deltaLabel={rejDelta?.label}
                deltaDirection={
                  rejDelta?.direction === 'up'
                    ? 'down'
                    : rejDelta?.direction === 'down'
                    ? 'up'
                    : rejDelta?.direction
                }
                subtitle={`${formatNumber(cur.rejected)} bloqueados`}
                onClick={() => onNavigate('orders', { orderStatus: 'rejected' })}
              />
              <KpiMetricBlock
                label="Fallidos"
                value={formatNumber(cur.failed)}
                deltaLabel={failDelta?.label}
                deltaDirection={
                  failDelta?.direction === 'up'
                    ? 'down'
                    : failDelta?.direction === 'down'
                    ? 'up'
                    : failDelta?.direction
                }
                subtitle={`${formatNumber(cur.openFailures)} casos abiertos`}
                onClick={() => onNavigate('errors')}
              />
              <KpiMetricBlock
                label="Duplicados"
                value={formatNumber(cur.duplicates)}
                deltaLabel={dupDelta?.label}
                deltaDirection="flat"
                subtitle={`${formatNumber(cur.conflictingDuplicates)} conflictivos`}
                onClick={() =>
                  onNavigate('orders', {
                    conflictingOnly: cur.conflictingDuplicates > 0,
                  })
                }
              />
              <KpiMetricBlock
                label="Tiempo promedio"
                value={formatDurationSeconds(cur.avgProcessingSeconds)}
                subtitle={`p95: ${formatDurationSeconds(cur.p95ProcessingSeconds)}`}
                onClick={() => onNavigate('reports')}
              />
              <KpiMetricBlock
                label="Alertas activas"
                value={formatNumber(cur.activeAlerts)}
                subtitle="Evaluación continua"
                onClick={() => onNavigate('alerts')}
              />
            </div>
          )}

          {/* Serie temporal + Embudo de estados */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Tendencia de pedidos en el período
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('reports')}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Abrir 9 reportes →
                </button>
              </div>
              <TimeSeriesChart points={ops.timeseries} />
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Distribución del pipeline
              </h3>
              {cur && (
                <StatusFunnel
                  items={[
                    { label: 'Procesados', count: cur.processed, total: cur.received, tone: 'success' },
                    { label: 'En curso', count: cur.pending, total: cur.received, tone: 'info' },
                    { label: 'Rechazados', count: cur.rejected, total: cur.received, tone: 'warning' },
                    { label: 'Fallidos', count: cur.failed, total: cur.received, tone: 'danger' },
                    { label: 'Descartados', count: cur.discarded, total: cur.received, tone: 'neutral' },
                  ]}
                />
              )}
            </div>
          </div>

          {/* Top motivos de rechazo + Salud de integraciones */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Top motivos de rechazo
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('orders', { orderStatus: 'rejected' })}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Ver rechazados
                </button>
              </div>
              <BarList
                rows={ops.rejections.map((r) => ({
                  label: r.rejectionCode,
                  sublabel: r.reasonSample,
                  value: r.total,
                  formattedValue: `${formatNumber(r.total)} (${r.pct.toFixed(1)}%)`,
                }))}
              />
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Salud operativa de integraciones
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('integrations')}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Gestionar
                </button>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {ops.integrationsHealth.slice(0, 6).map((h) => (
                  <div key={h.integrationId} className="px-5 py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        {h.displayName}
                      </div>
                      <div className="text-slate-500 font-mono truncate">
                        {h.systemKey} · errores consec: {h.consecutiveErrors}
                      </div>
                    </div>
                    <div className="flex items-center gap-4 shrink-0">
                      <RelativeTime iso={h.lastReceivedAt ?? h.lastActivityAt} timeZone={timeZone} />
                      <StatusIndicator meta={getHealthStatusMeta(h.healthStatus)} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Estado real de servicios principales */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Estado de NEXORA</span>
            <Cpu className="w-4 h-4" />
          </div>
          <p className={`mt-2 text-sm font-semibold ${statusColorClass(data.systemStatus.nexora)}`}>
            Operativo · Backend activo
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('n8n')}
          className="text-left p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Conexión n8n</span>
            <Workflow className="w-4 h-4" />
          </div>
          <p className={`mt-2 text-sm font-semibold ${statusColorClass(data.systemStatus.n8n)}`}>
            {statusLabel(data.systemStatus.n8n)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('integrations')}
          className="text-left p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Supabase</span>
            <Database className="w-4 h-4" />
          </div>
          <p className={`mt-2 text-sm font-semibold ${statusColorClass(data.systemStatus.supabase)}`}>
            {statusLabel(data.systemStatus.supabase)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('ai_providers')}
          className="text-left p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Proveedores de IA</span>
            <Bot className="w-4 h-4" />
          </div>
          <p
            className={`mt-2 text-sm font-semibold ${statusColorClass(data.systemStatus.aiProviders)}`}
          >
            {statusLabel(data.systemStatus.aiProviders)}
          </p>
        </button>
      </section>

      {/* Indicadores de plataforma IA & Automatización */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('agents')}
          className="text-left p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Agentes de IA activos</span>
            <Bot className="w-4 h-4" />
          </div>
          <p className="mt-3 text-3xl font-display font-bold tabular-nums">
            {data.metrics.activeAgents}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {data.metrics.pausedAgents} pausados · {data.metrics.totalRuns} ejecuciones
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('automations')}
          className="text-left p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Automatizaciones ejecutadas</span>
            <Workflow className="w-4 h-4" />
          </div>
          <p className="mt-3 text-3xl font-display font-bold tabular-nums">
            {data.metrics.automationsExecuted}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {data.metrics.pendingTasks} tareas pendientes de aprobación
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('integrations')}
          className="text-left p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Integraciones conectadas</span>
            <Plug className="w-4 h-4" />
          </div>
          <p className="mt-3 text-3xl font-display font-bold tabular-nums">
            {data.metrics.connectedIntegrations}/{data.metrics.totalIntegrations}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {data.metrics.configuredIntegrations} configuradas · {data.metrics.activeMembers} miembros
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('social')}
          className="text-left p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Redes sociales OAuth2</span>
            <Share2 className="w-4 h-4" />
          </div>
          <p className="mt-3 text-3xl font-display font-bold tabular-nums">
            {data.metrics.socialAccountsConnected}/{data.metrics.socialAccountsTotal}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <span>Gestionar canales</span>
            <ArrowRight className="w-3 h-3" />
          </p>
        </button>
      </section>

      {/* Alertas del Control Center y errores recientes */}
      {(data.alerts.length > 0 || data.recentErrors.length > 0) && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span>Diagnóstico rápido ({data.alerts.length})</span>
            </h2>
            {data.alerts.length === 0 ? (
              <p className="text-xs text-slate-500">Sin avisos de configuración.</p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {data.alerts.map((al, i) => (
                  <li key={i} className="py-2.5 first:pt-0 last:pb-0 flex items-start gap-2">
                    <span
                      className={`font-mono font-semibold shrink-0 ${
                        al.severity === 'error'
                          ? 'text-red-600 dark:text-red-400'
                          : al.severity === 'warning'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-blue-600 dark:text-blue-400'
                      }`}
                    >
                      [{al.area}]
                    </span>
                    <span className="text-slate-600 dark:text-slate-300">{al.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                <FileSearch className="w-4 h-4 text-red-600 dark:text-red-400" />
                <span>Eventos fallidos recientes ({data.recentErrors.length})</span>
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('audit')}
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
              >
                Ver auditoría
              </button>
            </div>
            {data.recentErrors.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No se registran errores recientes en esta organización.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {data.recentErrors.map((errItem) => (
                  <li key={errItem.id} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium text-red-600 dark:text-red-400">
                        {errItem.action}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {new Date(errItem.occurredAt).toLocaleString('es-ES')}
                      </span>
                    </div>
                    <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                      {errItem.actorLabel} · {errItem.status}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {/* Actividad reciente */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold">Actividad reciente auditada</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Últimos eventos registrados dentro de {data.organization.name}.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('audit')}
            className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            Ver auditoría completa
          </button>
        </div>

        {data.recentAudit.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Sin eventos visibles para tu rol actual o aún no se han ejecutado operaciones.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-5 font-medium">Fecha</th>
                  <th className="py-3 px-5 font-medium">Actor</th>
                  <th className="py-3 px-5 font-medium">Acción</th>
                  <th className="py-3 px-5 font-medium">Estado</th>
                  <th className="py-3 px-5 font-medium text-right">Trace ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.recentAudit.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {new Date(item.occurredAt).toLocaleString('es-ES')}
                    </td>
                    <td className="py-3 px-5 text-xs">{item.actorLabel}</td>
                    <td className="py-3 px-5 font-mono text-xs">{item.action}</td>
                    <td className="py-3 px-5 text-xs font-medium">
                      <span
                        className={
                          item.status === 'success'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : item.status === 'denied'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-red-600 dark:text-red-400'
                        }
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="py-3 px-5 font-mono text-xs text-right text-slate-500 dark:text-slate-400 tabular-nums">
                      {item.traceId.slice(0, 8)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
