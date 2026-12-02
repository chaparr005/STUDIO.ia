import { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import type {
  DuplicateAttemptRecord,
  FailedAttemptRecord,
  FailedOrderRecord,
  OrderTimelineEvent,
  OrderWithContext,
  PermissionCode,
} from '../../shared/nexoraTypes';
import { apiRequest } from '../../lib/apiClient';
import { formatDurationSeconds, formatOrgDateTime } from '../../lib/format';
import { canResolveOrders, canRetryOrders } from '../../lib/permissions';
import {
  getErrorClassMeta,
  getFailedStatusMeta,
  getOrderStatusMeta,
} from '../../lib/statusMap';
import {
  CopyableId,
  DiffViewer,
  JsonViewer,
  NoteDialog,
  StatePanel,
  StatusIndicator,
  TableSkeleton,
} from './OpsShared';
import { OrderTimeline } from './OrderTimeline';

type DetailTab =
  | 'resumen'
  | 'payload'
  | 'normalizado'
  | 'validaciones'
  | 'errores'
  | 'duplicados'
  | 'auditoria';

interface OrderDetailPayload {
  order: OrderWithContext;
  duplicates: DuplicateAttemptRecord[];
  failedCases: FailedOrderRecord[];
  attempts: FailedAttemptRecord[];
  timeline: OrderTimelineEvent[];
}

export function OrderDetailView({
  token,
  organizationId,
  orderId,
  timeZone,
  permissions,
  onBack,
  onChanged,
}: {
  token: string;
  organizationId: string;
  orderId: string;
  timeZone: string;
  permissions: Set<PermissionCode>;
  onBack: () => void;
  onChanged?: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>('resumen');
  const [data, setData] = useState<OrderDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [resolveTarget, setResolveTarget] = useState<{
    failedId: string;
    mode: 'manually_processed' | 'discarded';
  } | null>(null);

  const allowRetry = canRetryOrders(permissions);
  const allowResolve = canResolveOrders(permissions);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<OrderDetailPayload>(
        `/api/orgs/${organizationId}/orders/${orderId}`,
        { token }
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando pedido');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [organizationId, orderId]);

  async function handleRequestRetry(failedId: string) {
    setActionBusy(true);
    setActionMsg(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/errors/${failedId}/retry`, {
        method: 'POST',
        token,
      });
      setActionMsg('Reintento programado en cola.');
      await load();
      onChanged?.();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Error solicitando reintento');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleAdvanceStatus(
    newStatus: 'validated' | 'processing' | 'processed'
  ) {
    setActionBusy(true);
    setActionMsg(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/orders/${orderId}/status`, {
        method: 'POST',
        token,
        body: { newStatus },
      });
      setActionMsg(`Pedido actualizado a "${newStatus}".`);
      await load();
      onChanged?.();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'No se pudo cambiar el estado');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSimulateError() {
    setActionBusy(true);
    setActionMsg(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/orders/${orderId}/fail`, {
        method: 'POST',
        token,
        body: {
          stage: 'erp_sync',
          errorClass: 'transient',
          errorCode: 'MANUAL_TEST_TIMEOUT',
          errorMessage: 'Fallo transitorio simulado desde detalle operativo.',
        },
      });
      setActionMsg('Fallo registrado en Centro de Errores.');
      await load();
      onChanged?.();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Error registrando fallo');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleConfirmResolve(note: string) {
    if (!resolveTarget) return;
    setActionBusy(true);
    setActionMsg(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/errors/${resolveTarget.failedId}/resolve`, {
        method: 'POST',
        token,
        body: { resolutionType: resolveTarget.mode, note },
      });
      setResolveTarget(null);
      setActionMsg('Fallo resuelto manualmente.');
      await load();
      onChanged?.();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'No se pudo resolver el fallo');
    } finally {
      setActionBusy(false);
    }
  }

  if (loading) return <TableSkeleton rows={8} />;
  if (error || !data) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Volver a pedidos</span>
        </button>
        <StatePanel mode="error" message={error ?? 'Pedido no encontrado'} actionLabel="Reintentar" onAction={() => void load()} />
      </div>
    );
  }

  const { order, duplicates, failedCases, attempts, timeline } = data;
  const openFailed = failedCases.find((f) => f.status !== 'resolved');
  const durationSec =
    order.processedAt && order.receivedAt
      ? Math.max(0, (Date.parse(order.processedAt) - Date.parse(order.receivedAt)) / 1000)
      : null;

  const tabs: Array<{ key: DetailTab; label: string }> = [
    { key: 'resumen', label: 'Resumen' },
    { key: 'payload', label: 'Payload' },
    { key: 'normalizado', label: 'Normalizado' },
    { key: 'validaciones', label: 'Validaciones' },
    { key: 'errores', label: `Errores y reintentos (${failedCases.length})` },
    { key: 'duplicados', label: `Duplicados (${duplicates.length})` },
    { key: 'auditoria', label: `Auditoría (${timeline.length})` },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Volver a Pedidos</span>
          </button>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100 font-mono">
              {order.externalId}
            </h2>
            <StatusIndicator meta={getOrderStatusMeta(order.status)} />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Fuente: {order.source}</span>
            <span aria-hidden="true">·</span>
            <span>Integración: {order.integrationName ?? 'Sin vincular'}</span>
            <span aria-hidden="true">·</span>
            <span>Recibido: {formatOrgDateTime(order.receivedAt, timeZone, true)}</span>
            {order.isTest && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 dark:text-amber-400 font-medium">Pedido de prueba</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {allowResolve && order.status === 'received' && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleAdvanceStatus('validated')}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700"
            >
              Marcar validado
            </button>
          )}
          {allowResolve && order.status === 'validated' && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleAdvanceStatus('processing')}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700"
            >
              Iniciar procesamiento
            </button>
          )}
          {allowResolve && order.status === 'processing' && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleAdvanceStatus('processed')}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-emerald-600 text-white hover:bg-emerald-700"
            >
              Completar procesado
            </button>
          )}
          {allowResolve && (order.status === 'received' || order.status === 'validated' || order.status === 'processing') && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleSimulateError()}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
            >
              Registrar fallo
            </button>
          )}
          {allowRetry && openFailed && (openFailed.status === 'pending' || openFailed.status === 'abandoned') && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleRequestRetry(openFailed.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-slate-900 dark:bg-indigo-600 text-white hover:bg-slate-800 dark:hover:bg-indigo-500"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Solicitar reintento</span>
            </button>
          )}
          {allowResolve && openFailed && openFailed.status !== 'retrying' && (
            <>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setResolveTarget({ failedId: openFailed.id, mode: 'manually_processed' })}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
              >
                Procesado manual
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setResolveTarget({ failedId: openFailed.id, mode: 'discarded' })}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
              >
                Descartar
              </button>
            </>
          )}
        </div>
      </div>

      {actionMsg && (
        <div className="px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-300">
          {actionMsg}
        </div>
      )}

      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === t.key
                ? 'border-slate-900 dark:border-indigo-400 text-slate-900 dark:text-slate-100'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'resumen' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Identificadores e integridad</h3>
            <dl className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">ID interno</dt>
                <dd><CopyableId value={order.id} prefixLen={14} /></dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">Hash SHA-256 payload</dt>
                <dd><CopyableId value={order.payloadHash} prefixLen={16} /></dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">Duración total</dt>
                <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatDurationSeconds(durationSec)}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">Duplicados detectados</dt>
                <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {order.duplicateCount} {order.hasConflictingDuplicate ? '(con conflicto)' : ''}
                </dd>
              </div>
              {order.rejectionCode && (
                <div className="py-2 flex justify-between gap-2">
                  <dt className="text-slate-500">Motivo de rechazo</dt>
                  <dd className="text-right text-amber-700 dark:text-amber-400 font-medium">
                    {order.rejectionCode}: {order.rejectionReason}
                  </dd>
                </div>
              )}
            </dl>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Marcas temporales ({timeZone})</h3>
            <dl className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">Recibido</dt>
                <dd className="font-mono tabular-nums">{formatOrgDateTime(order.receivedAt, timeZone, true)}</dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">Validado</dt>
                <dd className="font-mono tabular-nums">{formatOrgDateTime(order.validatedAt, timeZone, true)}</dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">Inicio procesamiento</dt>
                <dd className="font-mono tabular-nums">{formatOrgDateTime(order.processingStartedAt, timeZone, true)}</dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">Procesado</dt>
                <dd className="font-mono tabular-nums">{formatOrgDateTime(order.processedAt, timeZone, true)}</dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">Último cambio de estado</dt>
                <dd className="font-mono tabular-nums">{formatOrgDateTime(order.statusChangedAt, timeZone, true)}</dd>
              </div>
            </dl>
          </div>
        </div>
      )}

      {tab === 'payload' && (
        <div className="space-y-3">
          {order.payloadPurgedAt && (
            <div className="px-4 py-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
              Payload purgado por política de retención el {formatOrgDateTime(order.payloadPurgedAt, timeZone, true)}.
            </div>
          )}
          <JsonViewer data={order.payload} title="Payload original inmutable (orden recibido)" />
        </div>
      )}

      {tab === 'normalizado' && (
        <JsonViewer
          data={order.normalized ?? { info: 'Sin documento normalizado registrado para este pedido.' }}
          title="Esquema normalizado interno"
        />
      )}

      {tab === 'validaciones' && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
          {!order.validationResult || order.validationResult.checks.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">Sin checks de validación registrados todavía.</div>
          ) : (
            order.validationResult.checks.map((chk) => (
              <div key={chk.rule} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{chk.rule}</div>
                  {chk.message && <div className="text-slate-500 dark:text-slate-400 mt-0.5">{chk.message}</div>}
                </div>
                <span className={`inline-flex items-center gap-1 font-medium ${chk.passed ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                  {chk.passed ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
                  <span>{chk.passed ? 'Aprobado' : 'Falló'}</span>
                </span>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'errores' && (
        <div className="space-y-4">
          {failedCases.length === 0 ? (
            <StatePanel mode="empty" title="Sin fallos registrados" message="Este pedido no ha tenido errores operativos." />
          ) : (
            failedCases.map((fc) => (
              <div key={fc.id} className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <StatusIndicator meta={getFailedStatusMeta(fc.status)} />
                    <span className="text-slate-400">·</span>
                    <StatusIndicator meta={getErrorClassMeta(fc.errorClass)} />
                    <span className="text-slate-400">·</span>
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {fc.stage} / {fc.errorCode ?? 'SIN_CODIGO'}
                    </span>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    Reintentos: {fc.retryCount}/{fc.maxRetries}
                  </span>
                </div>
                <div className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300 space-y-2">
                  <p>{fc.errorMessage ?? 'Sin mensaje detallado.'}</p>
                  {fc.resolutionNote && (
                    <p className="text-emerald-700 dark:text-emerald-400">
                      Resolución ({fc.resolutionType}): {fc.resolutionNote}
                    </p>
                  )}
                </div>
                <div className="border-t border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800">
                  {attempts
                    .filter((a) => a.failedOrderId === fc.id)
                    .map((att) => (
                      <div key={att.id} className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 font-mono">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">#{att.attemptNo}</span>
                          <span className="text-slate-500">{att.triggerType}</span>
                          <span className="text-slate-400">·</span>
                          <span className={att.outcome === 'succeeded' ? 'text-emerald-600' : att.outcome === 'failed' ? 'text-rose-600' : 'text-sky-600'}>
                            {att.outcome}
                          </span>
                          {att.errorCode && <span className="text-slate-500">({att.errorCode})</span>}
                        </div>
                        <span className="font-mono text-slate-400 tabular-nums">
                          {formatOrgDateTime(att.startedAt, timeZone, true)}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'duplicados' && (
        <div className="space-y-4">
          {duplicates.length === 0 ? (
            <StatePanel mode="empty" title="Sin duplicados" message="No se han recibido reenvíos duplicados para este pedido." />
          ) : (
            duplicates.map((dup) => (
              <div key={dup.id} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1">
                  <div className="flex items-center gap-2">
                    <span className={`font-medium ${dup.samePayload ? 'text-slate-700 dark:text-slate-300' : 'text-rose-700 dark:text-rose-400'}`}>
                      {dup.samePayload ? 'Duplicado exacto (idempotente)' : 'Duplicado conflictivo (payload distinto)'}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="font-mono text-slate-500">hash {dup.payloadHash.slice(0, 12)}</span>
                  </div>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {formatOrgDateTime(dup.receivedAt, timeZone, true)}
                  </span>
                </div>
                {!dup.samePayload && dup.payload && (
                  <DiffViewer original={order.payload} incoming={dup.payload} />
                )}
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'auditoria' && <OrderTimeline events={timeline} timeZone={timeZone} />}

      <NoteDialog
        open={Boolean(resolveTarget)}
        title={resolveTarget?.mode === 'discarded' ? 'Descartar pedido fallido' : 'Marcar como procesado manualmente'}
        description={
          resolveTarget?.mode === 'discarded'
            ? 'El pedido pasará a estado terminal "Descartado" y se cerrará el caso en Centro de Errores.'
            : 'El pedido pasará a estado terminal "Procesado". Indica la verificación realizada fuera de flujo.'
        }
        confirmLabel={resolveTarget?.mode === 'discarded' ? 'Confirmar descarte' : 'Confirmar procesado manual'}
        danger={resolveTarget?.mode === 'discarded'}
        requiredWord={resolveTarget?.mode === 'discarded' ? 'DESCARTAR' : undefined}
        loading={actionBusy}
        onConfirm={(note) => void handleConfirmResolve(note)}
        onCancel={() => setResolveTarget(null)}
      />
    </div>
  );
}
