import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { OrderTimelineEvent } from '../../shared/nexoraTypes';
import { formatOrgDateTime } from '../../lib/format';
import { TimelineDelta } from './OpsShared';

interface TimelineGroup {
  primary: OrderTimelineEvent;
  retries: OrderTimelineEvent[];
}

const EVENT_TITLES: Record<string, string> = {
  ORDER_RECEIVED: 'Pedido recibido',
  ORDER_VALIDATED: 'Pedido validado',
  ORDER_REJECTED: 'Pedido rechazado en validación',
  DUPLICATE_DETECTED: 'Intento duplicado detectado',
  ORDER_PROCESSING: 'Procesamiento iniciado',
  ORDER_PROCESSED: 'Pedido procesado correctamente',
  ERROR: 'Error en procesamiento',
  RETRY_REQUESTED: 'Reintento solicitado',
  RETRY_STARTED: 'Reintento ejecutado por worker',
  RETRY_SUCCEEDED: 'Reintento exitoso',
  RETRY_EXHAUSTED: 'Reintentos agotados (abandonado)',
  FAILURE_RESOLVED_MANUALLY: 'Fallo resuelto manualmente',
  PAYLOAD_PURGED: 'Payload purgado por retención',
};

export function OrderTimeline({
  events,
  timeZone = 'UTC',
}: {
  events: OrderTimelineEvent[];
  timeZone?: string;
}) {
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  // Agrupar eventos RETRY_* bajo el evento ERROR precedente
  const groups = useMemo<TimelineGroup[]>(() => {
    const out: TimelineGroup[] = [];
    for (const ev of events) {
      const isRetryEvent = ev.eventType.startsWith('RETRY_');
      const last = out[out.length - 1];
      if (isRetryEvent && last && last.primary.eventType === 'ERROR') {
        last.retries.push(ev);
      } else {
        out.push({ primary: ev, retries: [] });
      }
    }
    return out;
  }, [events]);

  if (events.length === 0) {
    return (
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
        No hay eventos registrados o tu rol no tiene acceso a auditoría (`audit:read`).
      </div>
    );
  }

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
      {groups.map((group, idx) => {
        const ev = group.primary;
        const hasRetries = group.retries.length > 0;
        const isOpen = Boolean(expanded[idx]);
        const title = EVENT_TITLES[ev.eventType] ?? ev.eventType;
        const isError = ev.eventType === 'ERROR' || ev.eventType === 'ORDER_REJECTED';

        return (
          <div key={`${ev.eventAt}-${idx}`} className="px-4 py-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-sm font-medium ${
                      isError
                        ? 'text-rose-700 dark:text-rose-400'
                        : ev.eventType === 'ORDER_PROCESSED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {title}
                  </span>
                  <TimelineDelta ms={ev.msSincePrevious} />
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  <span>{ev.actorLabel}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono">{ev.actorType}</span>
                  {ev.runId && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono">run {ev.runId.slice(0, 8)}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                {formatOrgDateTime(ev.eventAt, timeZone, true)}
              </div>
            </div>

            {Object.keys(ev.details ?? {}).length > 0 && (
              <div className="mt-2 text-xs font-mono text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-950 rounded px-2.5 py-1.5 overflow-x-auto">
                {JSON.stringify(ev.details)}
              </div>
            )}

            {hasRetries && (
              <div className="mt-2.5">
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => ({ ...prev, [idx]: !isOpen }))}
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  <span>
                    {group.retries.length} evento{group.retries.length === 1 ? '' : 's'} de reintento asociado{group.retries.length === 1 ? '' : 's'}
                  </span>
                </button>
                {isOpen && (
                  <div className="mt-2 pl-4 border-l border-slate-200 dark:border-slate-800 space-y-2">
                    {group.retries.map((r, rIdx) => (
                      <div key={`${r.eventAt}-${rIdx}`} className="text-xs flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {EVENT_TITLES[r.eventType] ?? r.eventType}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400"> · {r.actorLabel}</span>
                          <TimelineDelta ms={r.msSincePrevious} />
                        </div>
                        <span className="font-mono text-slate-500 tabular-nums">
                          {formatOrgDateTime(r.eventAt, timeZone, true)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
