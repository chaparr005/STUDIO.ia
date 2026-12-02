import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import { ES } from '../../i18n/es';
import { formatDurationMs, formatNumber, formatOrgDateTime, formatRelativeTime } from '../../lib/format';
import { TONE_BAR_CLASSES, TONE_CLASSES, type StatusMeta } from '../../lib/statusMap';
import type { OrdersTimeseriesPoint } from '../../shared/nexoraTypes';

export function StatusIndicator({ meta, mono = false }: { meta: StatusMeta; mono?: boolean }) {
  const Icon =
    meta.tone === 'success'
      ? CheckCircle2
      : meta.tone === 'danger'
      ? XCircle
      : meta.tone === 'warning'
      ? AlertTriangle
      : meta.tone === 'info'
      ? Info
      : Info;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${TONE_CLASSES[meta.tone]} ${mono ? 'font-mono' : ''}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{meta.label}</span>
    </span>
  );
}

export function CopyableId({ value, prefixLen = 12 }: { value: string; prefixLen?: number }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignorar si clipboard no está disponible
    }
  }

  const display = value.length > prefixLen + 4 ? `${value.slice(0, prefixLen)}…` : value;

  return (
    <span className="inline-flex items-center gap-1 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
      <span title={value}>{display}</span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void handleCopy();
        }}
        title="Copiar identificador"
        className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
      >
        {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
      </button>
    </span>
  );
}

export function RelativeTime({ iso, timeZone = 'UTC' }: { iso: string | null | undefined; timeZone?: string }) {
  if (!iso) return <span className="text-slate-400 tabular-nums">—</span>;
  const full = formatOrgDateTime(iso, timeZone, true);
  return (
    <time dateTime={iso} title={`${full} (${timeZone})`} className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
      {formatRelativeTime(iso)}
    </time>
  );
}

export function TableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="h-3.5 w-32 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
          <div className="h-3.5 w-24 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
          <div className="h-3.5 w-40 bg-slate-200 dark:bg-slate-800 rounded animate-pulse hidden md:block" />
          <div className="h-3.5 w-20 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}

export function StatePanel({
  mode,
  title,
  message,
  actionLabel,
  onAction,
}: {
  mode: 'empty' | 'filtered_empty' | 'error' | 'forbidden';
  title?: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const Icon =
    mode === 'forbidden'
      ? Lock
      : mode === 'error'
      ? ShieldAlert
      : mode === 'filtered_empty'
      ? Search
      : Info;

  const defaultTitle =
    mode === 'forbidden'
      ? ES.states.forbiddenTitle
      : mode === 'error'
      ? ES.states.errorTitle
      : mode === 'filtered_empty'
      ? ES.states.filteredEmptyTitle
      : ES.states.emptyTitle;

  const defaultMessage =
    mode === 'forbidden'
      ? ES.states.forbiddenMessage
      : mode === 'filtered_empty'
      ? 'Ajusta los filtros de fecha, estado o búsqueda para encontrar coincidencias.'
      : '';

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 px-6 py-10 text-center">
      <Icon
        className={`w-6 h-6 mx-auto mb-3 ${
          mode === 'error' || mode === 'forbidden'
            ? 'text-rose-600 dark:text-rose-400'
            : 'text-slate-400 dark:text-slate-500'
        }`}
      />
      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title ?? defaultTitle}</h3>
      {(message ?? defaultMessage) && (
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
          {message ?? defaultMessage}
        </p>
      )}
      {onAction && actionLabel && (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
        >
          {mode === 'error' && <RefreshCw className="w-3.5 h-3.5" />}
          <span>{actionLabel}</span>
        </button>
      )}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  danger = false,
  requiredWord,
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  requiredWord?: string;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState('');
  if (!open) return null;
  const wordMatch = !requiredWord || typed.trim() === requiredWord;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-md rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
          <button
            type="button"
            onClick={onCancel}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{description}</p>
        {requiredWord && (
          <div className="mt-4">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Escribe <span className="font-mono font-semibold">{requiredWord}</span> para confirmar
            </label>
            <input
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={requiredWord}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={loading || !wordMatch}
            onClick={onConfirm}
            className={`px-3.5 py-2 text-xs font-medium rounded-md text-white transition-colors disabled:opacity-50 ${
              danger
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-500'
            }`}
          >
            {loading ? 'Procesando...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function NoteDialog({
  open,
  title,
  description,
  confirmLabel,
  danger = false,
  requiredWord,
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  requiredWord?: string;
  loading?: boolean;
  onConfirm: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState('');
  const [typedWord, setTypedWord] = useState('');
  if (!open) return null;

  const validNote = note.trim().length >= 5;
  const wordMatch = !requiredWord || typedWord.trim() === requiredWord;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-md rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
          <button
            type="button"
            onClick={onCancel}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{description}</p>
        <div className="mt-4 space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Nota operativa obligatoria (mínimo 5 caracteres)
            </label>
            <textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Describe la verificación realizada o motivo operativo..."
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          {requiredWord && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Escribe <span className="font-mono font-semibold">{requiredWord}</span> para confirmar
              </label>
              <input
                type="text"
                value={typedWord}
                onChange={(e) => setTypedWord(e.target.value)}
                placeholder={requiredWord}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          )}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={loading || !validNote || !wordMatch}
            onClick={() => onConfirm(note.trim())}
            className={`px-3.5 py-2 text-xs font-medium rounded-md text-white transition-colors disabled:opacity-50 ${
              danger
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-500'
            }`}
          >
            {loading ? 'Guardando...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function JsonViewer({
  data,
  title,
}: {
  data: unknown;
  title?: string;
}) {
  const [copied, setCopied] = useState(false);
  const pretty = useMemo(() => JSON.stringify(data ?? null, null, 2), [data]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(pretty);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignorar
    }
  }

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50 dark:bg-slate-950 overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
          {title ?? 'JSON'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copiado' : 'Copiar JSON'}</span>
        </button>
      </div>
      <pre className="p-3.5 text-xs font-mono text-slate-800 dark:text-slate-200 overflow-x-auto max-h-96 leading-relaxed">
        {pretty}
      </pre>
    </div>
  );
}

interface DiffEntry {
  path: string;
  kind: 'changed' | 'added' | 'removed';
  before: unknown;
  after: unknown;
}

function flattenEntries(val: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (val === null || val === undefined || typeof val !== 'object') {
    out[prefix || '(valor)'] = val;
    return out;
  }
  if (Array.isArray(val)) {
    val.forEach((item, idx) => flattenEntries(item, `${prefix}[${idx}]`, out));
    if (val.length === 0 && prefix) out[prefix] = [];
    return out;
  }
  const keys = Object.keys(val as Record<string, unknown>);
  if (keys.length === 0 && prefix) {
    out[prefix] = {};
    return out;
  }
  for (const k of keys) {
    const nextPath = prefix ? `${prefix}.${k}` : k;
    flattenEntries((val as Record<string, unknown>)[k], nextPath, out);
  }
  return out;
}

export function DiffViewer({
  original,
  incoming,
  originalLabel = 'Original (preservado)',
  incomingLabel = 'Intento duplicado conflictivo',
}: {
  original: Record<string, unknown>;
  incoming: Record<string, unknown>;
  originalLabel?: string;
  incomingLabel?: string;
}) {
  const diffs = useMemo<DiffEntry[]>(() => {
    const a = flattenEntries(original);
    const b = flattenEntries(incoming);
    const allKeys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
    const list: DiffEntry[] = [];
    for (const k of allKeys) {
      const hasA = Object.prototype.hasOwnProperty.call(a, k);
      const hasB = Object.prototype.hasOwnProperty.call(b, k);
      if (hasA && !hasB) {
        list.push({ path: k, kind: 'removed', before: a[k], after: undefined });
      } else if (!hasA && hasB) {
        list.push({ path: k, kind: 'added', before: undefined, after: b[k] });
      } else if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) {
        list.push({ path: k, kind: 'changed', before: a[k], after: b[k] });
      }
    }
    return list;
  }, [original, incoming]);

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
      <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-800 dark:text-slate-200">
          Comparación de campos ({diffs.length} diferencia{diffs.length === 1 ? '' : 's'})
        </span>
        <span className="text-slate-500 dark:text-slate-400">
          {originalLabel} vs. {incomingLabel}
        </span>
      </div>
      {diffs.length === 0 ? (
        <div className="px-4 py-4 text-xs text-slate-500">Sin diferencias estructurales detectadas.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="py-2 px-3 font-medium">Campo</th>
                <th className="py-2 px-3 font-medium">Tipo</th>
                <th className="py-2 px-3 font-medium">{originalLabel}</th>
                <th className="py-2 px-3 font-medium">{incomingLabel}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono">
              {diffs.map((d) => (
                <tr key={d.path} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-2 px-3 text-slate-800 dark:text-slate-200">{d.path}</td>
                  <td className="py-2 px-3">
                    <span
                      className={
                        d.kind === 'changed'
                          ? 'text-amber-700 dark:text-amber-400'
                          : d.kind === 'added'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                      }
                    >
                      {d.kind === 'changed' ? 'Modificado' : d.kind === 'added' ? 'Agregado' : 'Omitido'}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-slate-600 dark:text-slate-400 break-all">
                    {d.before === undefined ? '—' : JSON.stringify(d.before)}
                  </td>
                  <td className="py-2 px-3 text-slate-900 dark:text-slate-100 break-all">
                    {d.after === undefined ? '—' : JSON.stringify(d.after)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function TimeSeriesChart({
  points,
  height = 220,
}: {
  points: OrdersTimeseriesPoint[];
  height?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const width = 760;
  const padL = 36;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const maxY = useMemo(() => {
    const m = Math.max(1, ...points.map((p) => p.received));
    return Math.ceil(m * 1.15);
  }, [points]);

  if (points.length === 0) {
    return (
      <div className="h-44 flex items-center justify-center text-xs text-slate-500">
        Sin datos de serie temporal para el período seleccionado.
      </div>
    );
  }

  const xAt = (i: number) =>
    points.length === 1 ? padL + innerW / 2 : padL + (i / (points.length - 1)) * innerW;
  const yAt = (v: number) => padT + innerH - (v / maxY) * innerH;

  const buildPath = (getter: (p: OrdersTimeseriesPoint) => number) =>
    points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(getter(p)).toFixed(1)}`)
      .join(' ');

  const hovered = hoverIdx !== null ? points[hoverIdx] : null;
  const labelIndices = points.length <= 7
    ? points.map((_, i) => i)
    : [0, Math.floor((points.length - 1) / 3), Math.floor(((points.length - 1) * 2) / 3), points.length - 1];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-4 text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-slate-800 dark:bg-slate-200 inline-block" />
            Recibidos
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-emerald-600 inline-block" />
            Procesados
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-amber-500 inline-block" />
            Rechazados
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-rose-600 inline-block" />
            Fallidos
          </span>
        </div>
        {hovered && (
          <div className="font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
            {hovered.bucket}: {hovered.received} rec · {hovered.processed} proc · {hovered.rejected} rech · {hovered.failed} fall
          </div>
        )}
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto select-none">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + innerH * (1 - t);
          const val = Math.round(maxY * t);
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="currentColor"
                className="text-slate-200 dark:text-slate-800"
                strokeWidth={1}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono tabular-nums"
              >
                {val}
              </text>
            </g>
          );
        })}

        <path d={buildPath((p) => p.received)} fill="none" stroke="currentColor" className="text-slate-800 dark:text-slate-200" strokeWidth={2} />
        <path d={buildPath((p) => p.processed)} fill="none" stroke="#16a34a" strokeWidth={1.75} />
        <path d={buildPath((p) => p.rejected)} fill="none" stroke="#d97706" strokeWidth={1.5} />
        <path d={buildPath((p) => p.failed)} fill="none" stroke="#dc2626" strokeWidth={1.5} />

        {hoverIdx !== null && (
          <line
            x1={xAt(hoverIdx)}
            y1={padT}
            x2={xAt(hoverIdx)}
            y2={padT + innerH}
            stroke="currentColor"
            className="text-slate-300 dark:text-slate-700"
            strokeDasharray="3 3"
          />
        )}

        {points.map((p, i) => (
          <rect
            key={p.bucket}
            x={xAt(i) - Math.max(8, innerW / points.length / 2)}
            y={padT}
            width={Math.max(16, innerW / points.length)}
            height={innerH}
            fill="transparent"
            onMouseEnter={() => setHoverIdx(i)}
            onMouseLeave={() => setHoverIdx(null)}
          />
        ))}

        {labelIndices.map((idx) => (
          <text
            key={idx}
            x={xAt(idx)}
            y={height - 6}
            textAnchor="middle"
            className="fill-slate-400 text-[10px] font-mono tabular-nums"
          >
            {points[idx]?.bucket.slice(5)}
          </text>
        ))}
      </svg>
    </div>
  );
}

export function StatusFunnel({
  items,
}: {
  items: Array<{ label: string; count: number; total: number; tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }>;
}) {
  return (
    <div className="space-y-3">
      {items.map((item) => {
        const pct = item.total > 0 ? Math.min(100, (item.count / item.total) * 100) : 0;
        return (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-700 dark:text-slate-300 font-medium">{item.label}</span>
              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                {formatNumber(item.count)} ({pct.toFixed(1)}%)
              </span>
            </div>
            <div className="h-2 w-full rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded transition-all ${TONE_BAR_CLASSES[item.tone]}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function BarList({
  rows,
}: {
  rows: Array<{ label: string; sublabel?: string; value: number; formattedValue?: string }>;
}) {
  const maxVal = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) {
    return <p className="text-xs text-slate-500 py-4">Sin registros en este período.</p>;
  }
  return (
    <div className="space-y-2.5">
      {rows.map((row) => (
        <div key={row.label} className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="min-w-0 truncate">
              <span className="font-medium text-slate-800 dark:text-slate-200">{row.label}</span>
              {row.sublabel && (
                <span className="ml-2 text-slate-500 dark:text-slate-400">{row.sublabel}</span>
              )}
            </div>
            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
              {row.formattedValue ?? formatNumber(row.value)}
            </span>
          </div>
          <div className="h-1.5 w-full rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded bg-indigo-600 dark:bg-indigo-500"
              style={{ width: `${Math.min(100, (row.value / maxVal) * 100)}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function KpiMetricBlock({
  label,
  value,
  deltaLabel,
  deltaDirection = 'na',
  subtitle,
  onClick,
}: {
  label: string;
  value: string;
  deltaLabel?: string;
  deltaDirection?: 'up' | 'down' | 'flat' | 'na';
  subtitle?: string;
  onClick?: () => void;
}) {
  const deltaColor =
    deltaDirection === 'up'
      ? 'text-emerald-700 dark:text-emerald-400'
      : deltaDirection === 'down'
      ? 'text-rose-700 dark:text-rose-400'
      : 'text-slate-500 dark:text-slate-400';

  const content = (
    <div className="px-4 py-3.5 text-left">
      <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</div>
      <div className="mt-1.5 flex items-baseline justify-between gap-2">
        <span className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 tabular-nums">
          {value}
        </span>
        {deltaLabel && (
          <span className={`text-xs font-mono tabular-nums ${deltaColor}`}>
            {deltaLabel}
          </span>
        )}
      </div>
      {subtitle && (
        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">{subtitle}</div>
      )}
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="w-full text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      >
        {content}
      </button>
    );
  }
  return content;
}

export function TimelineDelta({ ms }: { ms: number | null }) {
  if (ms === null) return null;
  return (
    <span className="text-[11px] font-mono text-slate-400 tabular-nums">
      +{formatDurationMs(ms)}
    </span>
  );
}

export function SectionHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
        {description && (
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
