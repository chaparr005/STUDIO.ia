import { useEffect, useState } from 'react';
import { Download, Plus, Search, Sparkles } from 'lucide-react';
import type {
  OrderSourceRecord,
  OrderStatus,
  OrderWithContext,
  PermissionCode,
} from '../../shared/nexoraTypes';
import { ES } from '../../i18n/es';
import { apiRequest } from '../../lib/apiClient';
import { exportSafeCsvAndLog } from '../../lib/csv';
import { formatDurationSeconds, formatNumber } from '../../lib/format';
import { canManageIntegrations, canReadOrders } from '../../lib/permissions';
import { getOrderStatusMeta } from '../../lib/statusMap';
import {
  CopyableId,
  RelativeTime,
  SectionHeader,
  StatePanel,
  StatusIndicator,
  TableSkeleton,
} from './OpsShared';

const ORDER_STATUS_OPTIONS: Array<{ value: '' | OrderStatus; label: string }> = [
  { value: '', label: 'Todos los estados' },
  { value: 'received', label: ES.orderStatuses.received },
  { value: 'validated', label: ES.orderStatuses.validated },
  { value: 'processing', label: ES.orderStatuses.processing },
  { value: 'processed', label: ES.orderStatuses.processed },
  { value: 'rejected', label: ES.orderStatuses.rejected },
  { value: 'failed', label: ES.orderStatuses.failed },
  { value: 'discarded', label: ES.orderStatuses.discarded },
];

export function OrdersView({
  token,
  organizationId,
  timeZone,
  permissions,
  initialStatusFilter = '',
  initialConflictingOnly = false,
  onSelectOrder,
  onDataMutated,
}: {
  token: string;
  organizationId: string;
  timeZone: string;
  permissions: Set<PermissionCode>;
  initialStatusFilter?: '' | OrderStatus;
  initialConflictingOnly?: boolean;
  onSelectOrder: (orderId: string) => void;
  onDataMutated?: () => void;
}) {
  const [orders, setOrders] = useState<OrderWithContext[]>([]);
  const [total, setTotal] = useState(0);
  const [sources, setSources] = useState<OrderSourceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<'' | OrderStatus>(initialStatusFilter);
  const [sourceFilter, setSourceFilter] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [includeTest, setIncludeTest] = useState(false);
  const [onlyConflicting, setOnlyConflicting] = useState(initialConflictingOnly);

  const [ingestOpen, setIngestOpen] = useState(false);
  const [ingestSource, setIngestSource] = useState('FICT-SHOP');
  const [ingestExternalId, setIngestExternalId] = useState('');
  const [ingestTotal, setIngestTotal] = useState('189.50');
  const [ingestCustomer, setIngestCustomer] = useState('Cliente Web Demo');
  const [ingestAutoValidate, setIngestAutoValidate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const allowed = canReadOrders(permissions);
  const canIngest =
    permissions.has('integrations:execute') ||
    permissions.has('orders:retry') ||
    canManageIntegrations(permissions);

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  useEffect(() => {
    setOnlyConflicting(initialConflictingOnly);
  }, [initialConflictingOnly]);

  async function load() {
    if (!allowed) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (statusFilter) qs.set('status', statusFilter);
      if (sourceFilter) qs.set('source', sourceFilter);
      if (searchQ.trim()) qs.set('q', searchQ.trim());
      if (includeTest) qs.set('includeTest', 'true');
      if (onlyConflicting) qs.set('onlyConflictingDuplicates', 'true');

      const [ordersRes, sourcesRes] = await Promise.all([
        apiRequest<{ items: OrderWithContext[]; total: number }>(
          `/api/orgs/${organizationId}/orders?${qs.toString()}`,
          { token }
        ),
        apiRequest<{ sources: OrderSourceRecord[] }>(
          `/api/orgs/${organizationId}/sources`,
          { token }
        ),
      ]);
      setOrders(ordersRes.items);
      setTotal(ordersRes.total);
      setSources(sourcesRes.sources);
      if (sourcesRes.sources.length > 0 && !sourcesRes.sources.some((s) => s.sourceKey === ingestSource)) {
        setIngestSource(sourcesRes.sources[0].sourceKey);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar los pedidos.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [organizationId, statusFilter, sourceFilter, includeTest, onlyConflicting]);

  async function handleSeedDemo() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ordersSeeded: number; failuresSeeded: number }>(
        `/api/orgs/${organizationId}/orders/seed-demo`,
        { method: 'POST', token }
      );
      setFeedback(`Dataset demo FICT-SHOP cargado (${res.ordersSeeded} pedidos, ${res.failuresSeeded} fallos).`);
      await load();
      onDataMutated?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'No se pudo cargar el dataset demo.');
    } finally {
      setBusy(false);
    }
  }

  async function handleIngestSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!ingestExternalId.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const amount = Number(ingestTotal);
      const res = await apiRequest<{ isDuplicate: boolean; samePayload: boolean | null; order: OrderWithContext }>(
        `/api/orgs/${organizationId}/orders/ingest`,
        {
          method: 'POST',
          token,
          body: {
            source: ingestSource,
            externalId: ingestExternalId.trim(),
            autoValidate: ingestAutoValidate,
            payload: {
              order_ref: ingestExternalId.trim(),
              currency: 'USD',
              total: Number.isFinite(amount) ? amount : 0,
              customer: { name: ingestCustomer.trim() || 'Cliente', email: 'cliente@fict-shop.example.com' },
              items: Number.isFinite(amount) && amount > 0 ? [{ sku: 'SKU-LIVE-01', qty: 1, unit_price: amount }] : [],
            },
          },
        }
      );
      if (res.isDuplicate) {
        setFeedback(
          res.samePayload
            ? `Duplicado exacto detectado para ${res.order.externalId} (idempotencia preservada).`
            : `Duplicado conflictivo detectado para ${res.order.externalId}: payload distinto registrado.`
        );
      } else {
        setFeedback(`Pedido ${res.order.externalId} ingerido en estado "${res.order.status}".`);
      }
      setIngestOpen(false);
      setIngestExternalId('');
      await load();
      onDataMutated?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error ingiriendo pedido.');
    } finally {
      setBusy(false);
    }
  }

  async function handleExportCsv() {
    await exportSafeCsvAndLog({
      filename: `nexora-pedidos-${new Date().toISOString().slice(0, 10)}.csv`,
      headers: ['ID', 'External ID', 'Fuente', 'Estado', 'Duplicados', 'Conflicto', 'Recibido', 'Procesado'],
      rows: orders.map((o) => [
        o.id,
        o.externalId,
        o.source,
        o.status,
        o.duplicateCount,
        o.hasConflictingDuplicate ? 'SI' : 'NO',
        o.receivedAt,
        o.processedAt ?? '',
      ]),
      token,
      organizationId,
      entity: 'orders',
      filters: { statusFilter, sourceFilter, includeTest, onlyConflicting, searchQ },
    });
  }

  if (!allowed) {
    return <StatePanel mode="forbidden" />;
  }

  const hasFilters = Boolean(statusFilter || sourceFilter || searchQ.trim() || includeTest || onlyConflicting);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Pedidos"
        description={`Trazabilidad completa de pedidos entrantes, validaciones, duplicados y tiempos · ${formatNumber(total)} resultados`}
        actions={
          <>
            {canIngest && (
              <button
                type="button"
                onClick={() => setIngestOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-indigo-600 text-white hover:bg-slate-800 dark:hover:bg-indigo-500 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Ingerir pedido</span>
              </button>
            )}
            <button
              type="button"
              disabled={orders.length === 0}
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar CSV</span>
            </button>
          </>
        }
      />

      {feedback && (
        <div className="px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-300">
          {feedback}
        </div>
      )}

      {ingestOpen && (
        <form
          onSubmit={handleIngestSubmit}
          className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Ingesta idempotente de pedido (prueba operativa)
            </h3>
            <button
              type="button"
              onClick={() => setIngestOpen(false)}
              className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              Cerrar
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Fuente</label>
              <select
                value={ingestSource}
                onChange={(e) => setIngestSource(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              >
                {sources.length === 0 ? (
                  <option value="FICT-SHOP">FICT-SHOP (crea una fuente primero)</option>
                ) : (
                  sources.map((s) => (
                    <option key={s.id} value={s.sourceKey}>
                      {s.sourceKey} ({s.isActive ? 'Activa' : 'Inactiva'})
                    </option>
                  ))
                )}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">External ID</label>
              <input
                type="text"
                required
                value={ingestExternalId}
                onChange={(e) => setIngestExternalId(e.target.value)}
                placeholder="ORD-202601"
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Importe (USD)</label>
              <input
                type="number"
                step="0.01"
                value={ingestTotal}
                onChange={(e) => setIngestTotal(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Cliente</label>
              <input
                type="text"
                value={ingestCustomer}
                onChange={(e) => setIngestCustomer(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
              <input
                type="checkbox"
                checked={ingestAutoValidate}
                onChange={(e) => setIngestAutoValidate(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Ejecutar validación automática al ingerir (importe ≤ 0 rechaza el pedido)</span>
            </label>
            <button
              type="submit"
              disabled={busy || sources.length === 0}
              className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-slate-900 dark:bg-indigo-600 text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? 'Enviando...' : 'Enviar pedido'}
            </button>
          </div>
        </form>
      )}

      {/* Barra de filtros */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3 flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void load();
            }}
            placeholder="Buscar por external_id, código rechazo o cliente..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as '' | OrderStatus)}
          className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
        >
          {ORDER_STATUS_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
        >
          <option value="">Todas las fuentes</option>
          {sources.map((s) => (
            <option key={s.id} value={s.sourceKey}>
              {s.sourceKey}
            </option>
          ))}
        </select>
        <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 px-1">
          <input
            type="checkbox"
            checked={onlyConflicting}
            onChange={(e) => setOnlyConflicting(e.target.checked)}
          />
          <span>Solo conflictos</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 px-1">
          <input
            type="checkbox"
            checked={includeTest}
            onChange={(e) => setIncludeTest(e.target.checked)}
          />
          <span>Incluir pruebas</span>
        </label>
        <button
          type="button"
          onClick={() => void load()}
          className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          Buscar
        </button>
      </div>

      {loading ? (
        <TableSkeleton rows={8} />
      ) : error ? (
        <StatePanel mode="error" message={error} actionLabel={ES.states.retryAction} onAction={() => void load()} />
      ) : orders.length === 0 ? (
        hasFilters ? (
          <StatePanel
            mode="filtered_empty"
            actionLabel={ES.states.filteredEmptyAction}
            onAction={() => {
              setStatusFilter('');
              setSourceFilter('');
              setSearchQ('');
              setIncludeTest(false);
              setOnlyConflicting(false);
            }}
          />
        ) : (
          <StatePanel
            mode="empty"
            title="Aún no hay pedidos en esta organización"
            message="Puedes ingerir un pedido manual o cargar el dataset demo realista FICT-SHOP (~180 pedidos, errores y alertas)."
            actionLabel={canManageIntegrations(permissions) ? 'Cargar dataset demo FICT-SHOP' : undefined}
            onAction={canManageIntegrations(permissions) ? () => void handleSeedDemo() : undefined}
          />
        )
      ) : (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4 font-medium">External ID</th>
                <th className="py-2.5 px-3 font-medium">Fuente</th>
                <th className="py-2.5 px-3 font-medium">Estado</th>
                <th className="py-2.5 px-3 font-medium">Integración</th>
                <th className="py-2.5 px-3 font-medium text-right">Duración</th>
                <th className="py-2.5 px-3 font-medium text-right">Duplicados</th>
                <th className="py-2.5 px-4 font-medium text-right">Recibido</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {orders.map((order) => {
                const durSec =
                  order.processedAt && order.receivedAt
                    ? Math.max(0, (Date.parse(order.processedAt) - Date.parse(order.receivedAt)) / 1000)
                    : null;
                return (
                  <tr
                    key={order.id}
                    onClick={() => onSelectOrder(order.id)}
                    className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <td className="py-2.5 px-4">
                      <div className="flex items-center gap-2">
                        <CopyableId value={order.externalId} prefixLen={16} />
                        {order.hasConflictingDuplicate && (
                          <span className="text-[11px] font-medium text-rose-700 dark:text-rose-400">
                            Conflicto
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                      {order.source}
                    </td>
                    <td className="py-2.5 px-3">
                      <StatusIndicator meta={getOrderStatusMeta(order.status)} />
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">
                      {order.integrationName ?? '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {formatDurationSeconds(durSec)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {order.duplicateCount}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <RelativeTime iso={order.receivedAt} timeZone={timeZone} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {canManageIntegrations(permissions) && total < 20 && (
            <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
              <span>¿Quieres explorar métricas de 30 días y las 7 reglas de alerta?</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSeedDemo()}
                className="inline-flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Cargar dataset demo FICT-SHOP</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
