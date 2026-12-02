import { useEffect, useState } from 'react';
import { Download, Lock, Search } from 'lucide-react';
import type { AuditLogRecord, AuditStatus } from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';
import { formatOrgDateTime } from '../lib/format';
import { CopyableId, JsonViewer } from './ops/OpsShared';

interface AuditViewProps {
  token: string;
  organizationId: string;
  timeZone?: string;
}

const AUDIT_STATUS_LABELS: Record<AuditStatus, string> = {
  success: 'Éxito',
  denied: 'Denegado',
  failure: 'Fallo',
};

export function AuditView({ token, organizationId, timeZone = 'UTC' }: AuditViewProps) {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [actionFilter, setActionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | AuditStatus>('');
  const [traceFilter, setTraceFilter] = useState('');
  const [selectedLog, setSelectedLog] = useState<AuditLogRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadAudit() {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (actionFilter.trim()) qs.set('action', actionFilter.trim());
      if (statusFilter) qs.set('status', statusFilter);
      if (traceFilter.trim()) qs.set('traceId', traceFilter.trim());
      const res = await apiRequest<{ logs: AuditLogRecord[] }>(
        `/api/orgs/${organizationId}/audit?${qs.toString()}`,
        { token }
      );
      setLogs(res.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error consultando auditoría');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAudit();
  }, [token, organizationId, statusFilter]);

  async function handleExport(format: 'csv' | 'json') {
    try {
      const res = await fetch(`/api/orgs/${organizationId}/audit/export?format=${format}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Error exportando auditoría');
      const text = await res.text();
      const blob = new Blob([text], {
        type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nexora-audit.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo exportar');
    }
  }

  return (
    <div className="space-y-6">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">
            Auditoría Inmutable y Trazabilidad
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Bitácora append-only con redacción automática de secretos, protección CSV contra
            inyección de fórmulas y correlación por Trace ID.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleExport('csv')}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport('json')}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar JSON</span>
          </button>
        </div>
      </section>

      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 px-4 py-2.5 flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-400">
        <Lock className="w-3.5 h-3.5 shrink-0 text-slate-500" />
        <span>
          Registro inmutable de solo inserción: ningún usuario u operador puede modificar o eliminar
          entradas existentes. Cada exportación queda auditada bajo <span className="font-mono">DATA_EXPORTED</span>.
        </span>
      </div>

      <section className="flex flex-wrap gap-3 items-center">
        <div className="flex items-center gap-2 flex-1 min-w-52">
          <input
            type="text"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            placeholder="Filtrar por acción (ej. ORDER_RECEIVED, RETRY, MEMBER)"
            className="w-full px-3 py-1.5 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          />
          <input
            type="text"
            value={traceFilter}
            onChange={(e) => setTraceFilter(e.target.value)}
            placeholder="Trace ID"
            className="w-44 px-3 py-1.5 text-sm font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          />
          <button
            type="button"
            onClick={() => void loadAudit()}
            className="px-3 py-1.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded flex items-center gap-1.5 whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Buscar</span>
          </button>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-md">
          {(['', 'success', 'denied', 'failure'] as const).map((st) => (
            <button
              key={st || 'all'}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                statusFilter === st
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {st === '' ? 'Todos' : AUDIT_STATUS_LABELS[st]}
            </button>
          ))}
        </div>
      </section>

      {error && (
        <div className="p-4 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {loading ? (
            <div className="p-8 text-sm text-slate-500">Cargando eventos...</div>
          ) : logs.length === 0 ? (
            <div className="p-8 text-sm text-slate-500 text-center">
              No hay eventos que coincidan con el filtro aplicado.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-3 px-4 font-medium">Fecha ({timeZone})</th>
                    <th className="py-3 px-4 font-medium">Actor</th>
                    <th className="py-3 px-4 font-medium">Acción</th>
                    <th className="py-3 px-4 font-medium">Estado</th>
                    <th className="py-3 px-4 font-medium text-right">Trace</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {logs.map((log) => (
                    <tr
                      key={log.id}
                      onClick={() => setSelectedLog(log)}
                      className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                        selectedLog?.id === log.id ? 'bg-blue-50/70 dark:bg-blue-950/30' : ''
                      }`}
                    >
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatOrgDateTime(log.occurredAt, timeZone, true)}
                      </td>
                      <td className="py-2.5 px-4">{log.actorLabel}</td>
                      <td className="py-2.5 px-4 font-mono">{log.action}</td>
                      <td className="py-2.5 px-4 font-medium">
                        <span
                          className={
                            log.status === 'success'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : log.status === 'denied'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                          }
                        >
                          {AUDIT_STATUS_LABELS[log.status]}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-right tabular-nums text-slate-500">
                        {log.traceId.slice(0, 8)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <aside className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h2 className="font-display text-sm font-semibold">Inspector de evento</h2>
          {!selectedLog ? (
            <p className="text-xs text-slate-500">
              Selecciona una fila de la bitácora para inspeccionar el detalle, estado previo/nuevo
              y Trace ID completo.
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div>
                <div className="text-slate-500">Acción</div>
                <div className="font-mono font-medium">{selectedLog.action}</div>
              </div>
              <div>
                <div className="text-slate-500">Trace ID completo</div>
                <CopyableId value={selectedLog.traceId} prefixLen={24} />
              </div>
              <div>
                <div className="text-slate-500">Actor</div>
                <div>
                  {selectedLog.actorLabel} · {selectedLog.actorType}
                </div>
              </div>
              {selectedLog.beforeState && (
                <JsonViewer data={selectedLog.beforeState} title="Estado anterior" />
              )}
              {selectedLog.afterState && (
                <JsonViewer data={selectedLog.afterState} title="Estado nuevo" />
              )}
              <JsonViewer data={selectedLog.metadata} title="Metadata" />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
