import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Play, RefreshCw } from 'lucide-react';
import type {
  ErrorClass,
  FailedAttemptRecord,
  FailedOrderRecord,
  FailedStatus,
  PermissionCode,
} from '../../shared/nexoraTypes';
import { ES } from '../../i18n/es';
import { apiRequest } from '../../lib/apiClient';
import { formatNumber } from '../../lib/format';
import { canReadOrders, canResolveOrders, canRetryOrders } from '../../lib/permissions';
import { getErrorClassMeta, getFailedStatusMeta } from '../../lib/statusMap';
import {
  ConfirmDialog,
  NoteDialog,
  RelativeTime,
  SectionHeader,
  StatePanel,
  StatusIndicator,
  TableSkeleton,
} from './OpsShared';

type FailedWithAttempts = FailedOrderRecord & { attempts: FailedAttemptRecord[] };

type StatusTab = 'open' | FailedStatus;

const TABS: Array<{ key: StatusTab; label: string }> = [
  { key: 'open', label: 'Todos abiertos' },
  { key: 'pending', label: 'Pendientes' },
  { key: 'retry_requested', label: 'Solicitados' },
  { key: 'retrying', label: 'Reintentando' },
  { key: 'abandoned', label: 'Abandonados' },
  { key: 'resolved', label: 'Resueltos' },
];

export function ErrorsCenterView({
  token,
  organizationId,
  timeZone,
  permissions,
  onSelectOrder,
  onChanged,
}: {
  token: string;
  organizationId: string;
  timeZone: string;
  permissions: Set<PermissionCode>;
  onSelectOrder: (orderId: string) => void;
  onChanged?: () => void;
}) {
  const [items, setItems] = useState<FailedWithAttempts[]>([]);
  const [counts, setCounts] = useState<Record<FailedStatus, number>>({
    pending: 0,
    retry_requested: 0,
    retrying: 0,
    resolved: 0,
    abandoned: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<StatusTab>('open');
  const [errClassFilter, setErrClassFilter] = useState<'' | ErrorClass>('');
  const [groupBySignature, setGroupBySignature] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<{
    failedId: string;
    mode: 'manually_processed' | 'discarded';
  } | null>(null);

  const allowed = canReadOrders(permissions);
  const allowRetry = canRetryOrders(permissions);
  const allowResolve = canResolveOrders(permissions);

  async function load() {
    if (!allowed) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (activeTab !== 'open') qs.set('status', activeTab);
      if (errClassFilter) qs.set('errorClass', errClassFilter);
      const res = await apiRequest<{
        items: FailedWithAttempts[];
        counts: Record<FailedStatus, number>;
      }>(`/api/orgs/${organizationId}/errors?${qs.toString()}`, { token });
      const filteredItems =
        activeTab === 'open'
          ? res.items.filter((i) => i.status !== 'resolved')
          : res.items;
      setItems(filteredItems);
      setCounts(res.counts);
      setSelectedIds([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando Centro de Errores');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [organizationId, activeTab, errClassFilter]);

  const eligibleSelected = useMemo(
    () =>
      items.filter(
        (i) => selectedIds.includes(i.id) && (i.status === 'pending' || i.status === 'abandoned')
      ),
    [items, selectedIds]
  );

  const groupedBySig = useMemo(() => {
    if (!groupBySignature) return [];
    const map = new Map<string, FailedWithAttempts[]>();
    for (const item of items) {
      const sig = `${item.stage}:${item.errorCode ?? 'SIN_CODIGO'}`;
      const list = map.get(sig) ?? [];
      list.push(item);
      map.set(sig, list);
    }
    return Array.from(map.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [items, groupBySignature]);

  async function handleSingleRetry(failedId: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/errors/${failedId}/retry`, {
        method: 'POST',
        token,
      });
      setFeedback('Reintento programado en cola para el worker.');
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'No se pudo solicitar el reintento.');
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkRetryConfirm() {
    if (eligibleSelected.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ requested: number; skipped: Array<{ id: string; reason: string }> }>(
        `/api/orgs/${organizationId}/errors/bulk-retry`,
        {
          method: 'POST',
          token,
          body: { ids: eligibleSelected.slice(0, 100).map((i) => i.id) },
        }
      );
      setBulkModalOpen(false);
      setFeedback(
        `Reintento masivo programado: ${res.requested} solicitados${
          res.skipped.length > 0 ? `, ${res.skipped.length} omitidos` : ''
        }.`
      );
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error en reintento masivo.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmResolve(note: string) {
    if (!resolveTarget) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/errors/${resolveTarget.failedId}/resolve`, {
        method: 'POST',
        token,
        body: { resolutionType: resolveTarget.mode, note },
      });
      setResolveTarget(null);
      setFeedback('Caso resuelto y pedido actualizado.');
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al resolver caso.');
    } finally {
      setBusy(false);
    }
  }

  async function handleWorkerTick(forceSuccess: boolean) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ claimed: number; succeeded: number; failedAgain: number }>(
        `/api/orgs/${organizationId}/errors/worker-tick`,
        { method: 'POST', token, body: { forceSuccess } }
      );
      setFeedback(
        `Worker ejecutado: ${res.claimed} reclamados · ${res.succeeded} completados · ${res.failedAgain} fallidos nuevamente.`
      );
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error ejecutando worker de reintentos.');
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) {
    return <StatePanel mode="forbidden" />;
  }

  const openTotal = counts.pending + counts.retry_requested + counts.retrying + counts.abandoned;

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Centro de Errores"
        description="Gestión de fallos operativos, backoff exponencial, reintentos masivos escalonados y resolución auditada"
        actions={
          <>
            {allowRetry && (counts.pending > 0 || counts.retry_requested > 0) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleWorkerTick(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Ejecutar ciclo worker</span>
              </button>
            )}
            {allowRetry && selectedIds.length > 0 && (
              <button
                type="button"
                disabled={busy || eligibleSelected.length === 0 || selectedIds.length > 100}
                onClick={() => setBulkModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-indigo-600 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar seleccionados ({eligibleSelected.length})</span>
              </button>
            )}
          </>
        }
      />

      {feedback && (
        <div className="px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-300">
          {feedback}
        </div>
      )}

      {/* Tabs por estado */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap gap-1">
          {TABS.map((t) => {
            const count = t.key === 'open' ? openTotal : counts[t.key];
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setActiveTab(t.key)}
                className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap tabular-nums ${
                  activeTab === t.key
                    ? 'border-slate-900 dark:border-indigo-400 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {t.label} ({formatNumber(count)})
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-3 pb-2">
          <select
            value={errClassFilter}
            onChange={(e) => setErrClassFilter(e.target.value as '' | ErrorClass)}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          >
            <option value="">Todas las clases</option>
            <option value="transient">Transitorio</option>
            <option value="permanent">Permanente</option>
            <option value="unknown">Desconocido</option>
          </select>
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <input
              type="checkbox"
              checked={groupBySignature}
              onChange={(e) => setGroupBySignature(e.target.checked)}
            />
            <span>Agrupar por firma</span>
          </label>
        </div>
      </div>

      {loading ? (
        <TableSkeleton rows={6} />
      ) : error ? (
        <StatePanel mode="error" message={error} actionLabel={ES.states.retryAction} onAction={() => void load()} />
      ) : items.length === 0 ? (
        <StatePanel
          mode={errClassFilter ? 'filtered_empty' : 'empty'}
          title="Sin fallos en esta vista"
          message="No hay pedidos fallidos que coincidan con la pestaña o filtro actual."
          actionLabel={errClassFilter ? ES.states.filteredEmptyAction : undefined}
          onAction={errClassFilter ? () => setErrClassFilter('') : undefined}
        />
      ) : groupBySignature ? (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
          {groupedBySig.map(([sig, groupItems]) => {
            const eligibleIds = groupItems
              .filter((g) => g.status === 'pending' || g.status === 'abandoned')
              .map((g) => g.id);
            return (
              <div key={sig} className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {sig}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                    {groupItems.length} pedido(s) afectado(s) · {eligibleIds.length} elegibles para reintento
                  </div>
                </div>
                {allowRetry && eligibleIds.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setSelectedIds(eligibleIds.slice(0, 100));
                      setBulkModalOpen(true);
                    }}
                    className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Reintentar grupo ({Math.min(100, eligibleIds.length)})
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                {allowRetry && (
                  <th className="py-2.5 px-3 w-8">
                    <input
                      type="checkbox"
                      checked={items.length > 0 && selectedIds.length === items.length}
                      onChange={(e) =>
                        setSelectedIds(e.target.checked ? items.map((i) => i.id) : [])
                      }
                    />
                  </th>
                )}
                <th className="py-2.5 px-3 font-medium">Pedido</th>
                <th className="py-2.5 px-3 font-medium">Etapa / Código</th>
                <th className="py-2.5 px-3 font-medium">Clase</th>
                <th className="py-2.5 px-3 font-medium">Estado</th>
                <th className="py-2.5 px-3 font-medium text-right">Intentos</th>
                <th className="py-2.5 px-3 font-medium text-right">Último error</th>
                <th className="py-2.5 px-4 font-medium text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {items.map((f) => {
                const isExp = expandedRow === f.id;
                const canRetryRow = allowRetry && (f.status === 'pending' || f.status === 'abandoned');
                const canResolveRow = allowResolve && f.status !== 'resolved' && f.status !== 'retrying';

                return (
                  <>
                    <tr key={f.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      {allowRetry && (
                        <td className="py-2.5 px-3">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(f.id)}
                            onChange={(e) =>
                              setSelectedIds((prev) =>
                                e.target.checked ? [...prev, f.id] : prev.filter((x) => x !== f.id)
                              )
                            }
                          />
                        </td>
                      )}
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setExpandedRow(isExp ? null : f.id)}
                            className="text-slate-400 hover:text-slate-700"
                            title="Ver intentos"
                          >
                            {isExp ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectOrder(f.orderId)}
                            className="font-mono font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                          >
                            {f.externalId ?? f.orderId.slice(0, 8)}
                          </button>
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono text-slate-800 dark:text-slate-200">
                          {f.stage}:{f.errorCode ?? 'SIN_CODIGO'}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 truncate max-w-[260px]">
                          {f.errorMessage ?? '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <StatusIndicator meta={getErrorClassMeta(f.errorClass)} />
                      </td>
                      <td className="py-2.5 px-3">
                        <StatusIndicator meta={getFailedStatusMeta(f.status)} />
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {f.retryCount}/{f.maxRetries}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <RelativeTime iso={f.lastErrorAt} timeZone={timeZone} />
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {canRetryRow && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleSingleRetry(f.id)}
                              className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                              Reintentar
                            </button>
                          )}
                          {canResolveRow && (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setResolveTarget({ failedId: f.id, mode: 'manually_processed' })}
                                className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                Manual
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setResolveTarget({ failedId: f.id, mode: 'discarded' })}
                                className="text-xs font-medium text-rose-700 dark:text-rose-400 hover:underline"
                              >
                                Descartar
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isExp && (
                      <tr key={`${f.id}-exp`} className="bg-slate-50/70 dark:bg-slate-950/60">
                        <td colSpan={allowRetry ? 8 : 7} className="px-6 py-3 space-y-1.5">
                          <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                            Historial de intentos ({f.attempts.length})
                          </div>
                          {f.attempts.map((att) => (
                            <div key={att.id} className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                              <span>
                                Intento #{att.attemptNo} · {att.triggerType} · {att.outcome}{' '}
                                {att.errorCode ? `(${att.errorCode})` : ''}
                              </span>
                              <RelativeTime iso={att.startedAt} timeZone={timeZone} />
                            </div>
                          ))}
                        </td>
                      </tr>
                    )}
                  </>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={bulkModalOpen}
        title="Confirmar reintento masivo escalonado"
        description={`Se programarán ${eligibleSelected.length} reintento(s) elegible(s) con escalonamiento de 2 segundos entre cada pedido (máximo 100 por lote).`}
        confirmLabel="Programar reintentos"
        loading={busy}
        onConfirm={() => void handleBulkRetryConfirm()}
        onCancel={() => setBulkModalOpen(false)}
      />

      <NoteDialog
        open={Boolean(resolveTarget)}
        title={resolveTarget?.mode === 'discarded' ? 'Descartar fallo definitivamente' : 'Marcar como procesado manualmente'}
        description={
          resolveTarget?.mode === 'discarded'
            ? 'Esta acción cierra el fallo y pasa el pedido a estado terminal "Descartado".'
            : 'Esta acción cierra el fallo y marca el pedido como "Procesado".'
        }
        confirmLabel={resolveTarget?.mode === 'discarded' ? 'Descartar pedido' : 'Confirmar procesado'}
        danger={resolveTarget?.mode === 'discarded'}
        requiredWord={resolveTarget?.mode === 'discarded' ? 'DESCARTAR' : undefined}
        loading={busy}
        onConfirm={(note) => void handleConfirmResolve(note)}
        onCancel={() => setResolveTarget(null)}
      />
    </div>
  );
}
