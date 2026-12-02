import { useEffect, useState } from 'react';
import { Download, Search, X } from 'lucide-react';
import type { GlobalSearchEntityType, GlobalSearchHit } from '../../shared/nexoraTypes';
import { apiRequest } from '../../lib/apiClient';
import { exportSafeCsvAndLog } from '../../lib/csv';
import { formatRelativeTime } from '../../lib/format';

const ENTITY_LABELS: Record<GlobalSearchEntityType, string> = {
  order: 'Pedidos',
  error: 'Errores',
  alert: 'Alertas',
  integration: 'Integraciones',
  audit: 'Auditoría',
};

export function GlobalSearchModal({
  open,
  onClose,
  token,
  organizationId,
  canReadAudit,
  onNavigateHit,
}: {
  open: boolean;
  onClose: () => void;
  token: string;
  organizationId: string;
  canReadAudit: boolean;
  onNavigateHit: (hit: GlobalSearchHit) => void;
}) {
  const [query, setQuery] = useState('');
  const [selectedTypes, setSelectedTypes] = useState<GlobalSearchEntityType[]>([]);
  const [hits, setHits] = useState<GlobalSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const availableTypes: GlobalSearchEntityType[] = canReadAudit
    ? ['order', 'error', 'alert', 'integration', 'audit']
    : ['order', 'error', 'alert', 'integration'];

  useEffect(() => {
    if (!open) return;
    if (query.trim().length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ q: query.trim() });
        if (selectedTypes.length > 0) qs.set('types', selectedTypes.join(','));
        const res = await apiRequest<{ hits: GlobalSearchHit[] }>(
          `/api/orgs/${organizationId}/search?${qs.toString()}`,
          { token }
        );
        setHits(res.hits);
        setActiveIndex(0);
      } catch {
        setHits([]);
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [open, query, selectedTypes, organizationId, token]);

  if (!open) return null;

  function toggleType(t: GlobalSearchEntityType) {
    setSelectedTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }

  async function handleExport() {
    if (hits.length === 0) return;
    await exportSafeCsvAndLog({
      filename: `nexora-busqueda-${new Date().toISOString().slice(0, 10)}.csv`,
      headers: ['Tipo', 'ID', 'Título', 'Detalle', 'Estado', 'Fecha'],
      rows: hits.map((h) => [h.entityType, h.entityId, h.title, h.subtitle, h.status, h.occurredAt]),
      token,
      organizationId,
      entity: 'global_search',
      filters: { query, types: selectedTypes },
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/60 pt-16 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          if (e.key === 'ArrowDown' && hits.length > 0) {
            e.preventDefault();
            setActiveIndex((i) => Math.min(hits.length - 1, i + 1));
          }
          if (e.key === 'ArrowUp' && hits.length > 0) {
            e.preventDefault();
            setActiveIndex((i) => Math.max(0, i - 1));
          }
          if (e.key === 'Enter' && hits[activeIndex]) {
            e.preventDefault();
            onNavigateHit(hits[activeIndex]);
            onClose();
          }
        }}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar pedido (ORD-...), error, alerta, integración o traza..."
            className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          {hits.length > 0 && (
            <button
              type="button"
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
          {availableTypes.map((t) => {
            const active = selectedTypes.includes(t);
            return (
              <button
                key={t}
                type="button"
                onClick={() => toggleType(t)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-indigo-600'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800'
                }`}
              >
                {ENTITY_LABELS[t]}
              </button>
            );
          })}
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
          {query.trim().length < 2 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              Escribe al menos 2 caracteres para buscar en toda la organización. Usa ↑ ↓ y Enter para abrir.
            </div>
          ) : loading ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">Buscando...</div>
          ) : hits.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              Sin coincidencias para "{query}".
            </div>
          ) : (
            hits.map((hit, idx) => (
              <button
                key={`${hit.entityType}-${hit.entityId}`}
                type="button"
                onClick={() => {
                  onNavigateHit(hit);
                  onClose();
                }}
                className={`w-full text-left px-4 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                  idx === activeIndex
                    ? 'bg-slate-100 dark:bg-slate-800'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono text-indigo-600 dark:text-indigo-400">
                      {ENTITY_LABELS[hit.entityType]}
                    </span>
                    <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                      {hit.title}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {hit.subtitle}
                  </div>
                </div>
                <span className="text-xs font-mono text-slate-400 tabular-nums shrink-0">
                  {formatRelativeTime(hit.occurredAt)}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
