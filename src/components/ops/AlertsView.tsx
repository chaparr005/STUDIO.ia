import { useEffect, useState } from 'react';
import { Bell, CheckCircle2, Info, RefreshCw, UserCheck } from 'lucide-react';
import type {
  AlertRecord,
  AlertSeverity,
  AlertType,
  PermissionCode,
} from '../../shared/nexoraTypes';
import { ES } from '../../i18n/es';
import { apiRequest } from '../../lib/apiClient';
import { canManageAlerts, canReadAlerts } from '../../lib/permissions';
import { getAlertSeverityMeta, getAlertStatusMeta } from '../../lib/statusMap';
import {
  NoteDialog,
  RelativeTime,
  SectionHeader,
  StatePanel,
  StatusIndicator,
  TableSkeleton,
} from './OpsShared';

export function AlertsView({
  token,
  organizationId,
  timeZone,
  permissions,
  onSelectOrder,
  onNavigateSettings,
  onChanged,
}: {
  token: string;
  organizationId: string;
  timeZone: string;
  permissions: Set<PermissionCode>;
  onSelectOrder: (orderId: string) => void;
  onNavigateSettings: () => void;
  onChanged?: () => void;
}) {
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [activeCount, setActiveCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusGroup, setStatusGroup] = useState<'active' | 'closed'>('active');
  const [severityFilter, setSeverityFilter] = useState<'' | AlertSeverity>('');
  const [typeFilter, setTypeFilter] = useState<'' | AlertType>('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [resolveAlertTarget, setResolveAlertTarget] = useState<AlertRecord | null>(null);

  const allowed = canReadAlerts(permissions);
  const allowManage = canManageAlerts(permissions);

  async function load() {
    if (!allowed) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ statusGroup });
      if (severityFilter) qs.set('severity', severityFilter);
      if (typeFilter) qs.set('alertType', typeFilter);
      const res = await apiRequest<{ items: AlertRecord[]; activeCount: number }>(
        `/api/orgs/${organizationId}/alerts?${qs.toString()}`,
        { token }
      );
      setAlerts(res.items);
      setActiveCount(res.activeCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando alertas');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [organizationId, statusGroup, severityFilter, typeFilter]);

  async function handleEvaluate() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ raised: number; autoResolved: number; activeAlerts: number }>(
        `/api/orgs/${organizationId}/alerts/evaluate`,
        { method: 'POST', token }
      );
      setFeedback(
        `Evaluación completada: ${res.raised} nueva(s), ${res.autoResolved} auto-resuelta(s), ${res.activeAlerts} activa(s).`
      );
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'No se pudo evaluar reglas de alerta.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAcknowledge(alertId: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/alerts/${alertId}/acknowledge`, {
        method: 'POST',
        token,
        body: { assignToSelf: true },
      });
      setFeedback('Alerta tomada y asignada a tu usuario.');
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error tomando la alerta.');
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveConfirm(note: string) {
    if (!resolveAlertTarget) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/alerts/${resolveAlertTarget.id}/resolve`, {
        method: 'POST',
        token,
        body: { note },
      });
      setResolveAlertTarget(null);
      setFeedback('Alerta marcada como resuelta.');
      await load();
      onChanged?.();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'No se pudo resolver la alerta.');
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) {
    return <StatePanel mode="forbidden" />;
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Alertas operativas"
        description={`Motor determinista de 7 reglas con deduplicación y cooldown · ${activeCount} activa(s)`}
        actions={
          <>
            <button
              type="button"
              onClick={onNavigateSettings}
              className="px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700"
            >
              Configurar umbrales
            </button>
            {allowManage && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleEvaluate()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-indigo-600 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Evaluar reglas ahora</span>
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

      {/* Aviso de integraciones externas futuras (honestidad técnica) */}
      <div className="px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
        <span className="inline-flex items-center gap-2">
          <Info className="w-4 h-4 text-slate-400 shrink-0" />
          <span>Canales externos (Slack, correo o webhooks salientes) están deshabilitados en v0.2; las alertas se gestionan directamente en plataforma.</span>
        </span>
      </div>

      {/* Tabs y filtros */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setStatusGroup('active')}
            className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors ${
              statusGroup === 'active'
                ? 'border-slate-900 dark:border-indigo-400 text-slate-900 dark:text-slate-100'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Activas ({activeCount})
          </button>
          <button
            type="button"
            onClick={() => setStatusGroup('closed')}
            className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors ${
              statusGroup === 'closed'
                ? 'border-slate-900 dark:border-indigo-400 text-slate-900 dark:text-slate-100'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Cerradas
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pb-2">
          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as '' | AlertSeverity)}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          >
            <option value="">Todas las severidades</option>
            <option value="critical">Crítica</option>
            <option value="high">Alta</option>
            <option value="medium">Media</option>
            <option value="low">Baja</option>
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as '' | AlertType)}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          >
            <option value="">Todas las reglas</option>
            {(Object.keys(ES.alertTypes) as AlertType[]).map((t) => (
              <option key={t} value={t}>
                {ES.alertTypes[t].label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <TableSkeleton rows={5} />
      ) : error ? (
        <StatePanel mode="error" message={error} actionLabel={ES.states.retryAction} onAction={() => void load()} />
      ) : alerts.length === 0 ? (
        <StatePanel
          mode={severityFilter || typeFilter ? 'filtered_empty' : 'empty'}
          title={statusGroup === 'active' ? 'Sin alertas activas' : 'Sin alertas cerradas'}
          message={
            statusGroup === 'active'
              ? 'Todas las reglas operativas están dentro de los umbrales configurados.'
              : 'No hay alertas resueltas o auto-resueltas en esta organización.'
          }
          actionLabel={
            severityFilter || typeFilter
              ? ES.states.filteredEmptyAction
              : allowManage
              ? 'Evaluar reglas ahora'
              : undefined
          }
          onAction={
            severityFilter || typeFilter
              ? () => {
                  setSeverityFilter('');
                  setTypeFilter('');
                }
              : allowManage
              ? () => void handleEvaluate()
              : undefined
          }
        />
      ) : (
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
          {alerts.map((al) => (
            <div key={al.id} className="p-4 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5 text-xs">
                    <StatusIndicator meta={getAlertSeverityMeta(al.severity)} />
                    <span className="text-slate-400">·</span>
                    <StatusIndicator meta={getAlertStatusMeta(al.status)} />
                    <span className="text-slate-400">·</span>
                    <span className="font-medium text-slate-600 dark:text-slate-400">
                      {ES.alertTypes[al.alertType]?.label ?? al.alertType}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {al.title}
                  </h3>
                  {al.description && (
                    <p className="text-xs text-slate-600 dark:text-slate-400">{al.description}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {al.entityType === 'order' && al.entityId && (
                    <button
                      type="button"
                      onClick={() => onSelectOrder(al.entityId!)}
                      className="px-2.5 py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Ver pedido
                    </button>
                  )}
                  {allowManage && al.status === 'open' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAcknowledge(al.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>Tomar</span>
                    </button>
                  )}
                  {allowManage && (al.status === 'open' || al.status === 'acknowledged') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setResolveAlertTarget(al)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded bg-slate-900 dark:bg-indigo-600 text-white hover:bg-slate-800"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Resolver</span>
                    </button>
                  )}
                </div>
              </div>

              {al.suggestedAction && (
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Acción sugerida: </span>
                  {al.suggestedAction}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                <span>Ocurrencias: {al.occurrenceCount}</span>
                {al.suppressedCount > 0 && <span>Suprimidas por cooldown: {al.suppressedCount}</span>}
                <span>Primera vez: <RelativeTime iso={al.firstSeenAt} timeZone={timeZone} /></span>
                <span>Última vez: <RelativeTime iso={al.lastSeenAt} timeZone={timeZone} /></span>
                {al.assignedToEmail && <span>Asignada a: {al.assignedToEmail}</span>}
                {al.resolutionNote && <span>Cierre: {al.resolutionNote}</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      <NoteDialog
        open={Boolean(resolveAlertTarget)}
        title="Resolver alerta operativa"
        description={
          resolveAlertTarget?.alertType === 'duplicate_conflict'
            ? 'Las alertas de duplicado conflictivo requieren confirmación humana explícita tras revisar el DiffViewer.'
            : 'Describe brevemente la acción o verificación realizada para cerrar esta alerta.'
        }
        confirmLabel="Cerrar alerta"
        loading={busy}
        onConfirm={(note) => void handleResolveConfirm(note)}
        onCancel={() => setResolveAlertTarget(null)}
      />
    </div>
  );
}
