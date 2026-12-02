import { useEffect, useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import type { OpsDashboardSummary, OrdersTimeseriesPoint, PermissionCode } from '../../shared/nexoraTypes';
import { ES } from '../../i18n/es';
import { apiRequest } from '../../lib/apiClient';
import { exportSafeCsvAndLog } from '../../lib/csv';
import { formatCountDelta, formatNumber, formatPercent, formatPpDelta } from '../../lib/format';
import { hasPerm } from '../../lib/permissions';
import {
  BarList,
  KpiMetricBlock,
  SectionHeader,
  StatePanel,
  TableSkeleton,
  TimeSeriesChart,
} from './OpsShared';

type ReportType = keyof typeof ES.reports;

interface ReportPayload {
  type: ReportType;
  from: string;
  to: string;
  bucket: 'hour' | 'day';
  current: OpsDashboardSummary;
  previous: OpsDashboardSummary;
  rows: Array<Record<string, unknown>>;
}

export function ReportsView({
  token,
  organizationId,
  permissions,
}: {
  token: string;
  organizationId: string;
  permissions: Set<PermissionCode>;
}) {
  const [reportType, setReportType] = useState<ReportType>('orders_summary');
  const [rangeDays, setRangeDays] = useState<7 | 30 | 90>(30);
  const [includeTest, setIncludeTest] = useState(false);
  const [data, setData] = useState<ReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const allowed = hasPerm(permissions, 'dashboard:read');

  async function load() {
    if (!allowed) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const to = new Date().toISOString();
      const from = new Date(Date.now() - rangeDays * 86_400_000).toISOString();
      const qs = new URLSearchParams({
        type: reportType,
        from,
        to,
        bucket: rangeDays <= 2 ? 'hour' : 'day',
        includeTest: includeTest ? 'true' : 'false',
      });
      const res = await apiRequest<ReportPayload>(
        `/api/orgs/${organizationId}/reports?${qs.toString()}`,
        { token }
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error generando reporte');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [organizationId, reportType, rangeDays, includeTest]);

  async function handleExport() {
    if (!data || data.rows.length === 0) return;
    const headers = Object.keys(data.rows[0]);
    const rows = data.rows.map((r) => headers.map((h) => r[h]));
    await exportSafeCsvAndLog({
      filename: `nexora-reporte-${reportType}-${new Date().toISOString().slice(0, 10)}.csv`,
      headers,
      rows,
      token,
      organizationId,
      entity: `report:${reportType}`,
      filters: { rangeDays, includeTest },
    });
  }

  if (!allowed) return <StatePanel mode="forbidden" />;

  const columns = data && data.rows.length > 0 ? Object.keys(data.rows[0]) : [];
  const recDelta = data ? formatCountDelta(data.current.received, data.previous.received) : null;
  const succDelta = data ? formatPpDelta(data.current.successRate, data.previous.successRate) : null;

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Reportes operativos"
        description="9 análisis predefinidos con comparación contra el período anterior equivalente (rango máximo: 400 días)"
        actions={
          <button
            type="button"
            disabled={!data || data.rows.length === 0}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-indigo-600 text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar CSV</span>
          </button>
        }
      />

      {/* Controles del reporte */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 min-w-[260px] flex-1">
          <FileSpreadsheet className="w-4 h-4 text-slate-400 shrink-0" />
          <select
            value={reportType}
            onChange={(e) => setReportType(e.target.value as ReportType)}
            className="w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-medium"
          >
            {(Object.keys(ES.reports) as ReportType[]).map((key) => (
              <option key={key} value={key}>
                {ES.reports[key]}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-slate-800">
          {([7, 30, 90] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setRangeDays(d)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                rangeDays === d
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {d} días
            </button>
          ))}
        </div>

        <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
          <input
            type="checkbox"
            checked={includeTest}
            onChange={(e) => setIncludeTest(e.target.checked)}
          />
          <span>Incluir pruebas</span>
        </label>
      </div>

      {loading ? (
        <TableSkeleton rows={7} />
      ) : error ? (
        <StatePanel mode="error" message={error} actionLabel={ES.states.retryAction} onAction={() => void load()} />
      ) : !data ? null : (
        <>
          {/* Resumen comparativo */}
          <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
            <KpiMetricBlock
              label="Recibidos"
              value={formatNumber(data.current.received)}
              deltaLabel={recDelta?.label}
              deltaDirection={recDelta?.direction}
              subtitle={`Anterior: ${formatNumber(data.previous.received)}`}
            />
            <KpiMetricBlock
              label="Tasa de éxito"
              value={formatPercent(data.current.successRate)}
              deltaLabel={succDelta?.label}
              deltaDirection={succDelta?.direction}
              subtitle={`Anterior: ${formatPercent(data.previous.successRate)}`}
            />
            <KpiMetricBlock
              label="Rechazos"
              value={formatNumber(data.current.rejected)}
              subtitle={`Tasa: ${formatPercent(data.current.rejectionRate)}`}
            />
            <KpiMetricBlock
              label="Duplicados"
              value={formatNumber(data.current.duplicates)}
              subtitle={`Conflictos: ${formatNumber(data.current.conflictingDuplicates)}`}
            />
          </div>

          {/* Gráfica contextual cuando el reporte tiene serie o ranking */}
          {(reportType === 'orders_volume' || reportType === 'processing_times') && data.rows.length > 0 && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
              <TimeSeriesChart points={data.rows as unknown as OrdersTimeseriesPoint[]} />
            </div>
          )}

          {(reportType === 'rejections_by_reason' || reportType === 'errors_by_integration' || reportType === 'activity_by_source') && data.rows.length > 0 && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4">
              <BarList
                rows={data.rows.slice(0, 8).map((r) => ({
                  label: String(r.rejectionCode ?? r.integrationName ?? r.source ?? '—'),
                  sublabel: r.reasonSample ? String(r.reasonSample) : undefined,
                  value: Number(r.total ?? r.failedAttempts ?? r.received ?? 0),
                }))}
              />
            </div>
          )}

          {data.rows.length === 0 ? (
            <StatePanel mode="empty" title="Sin datos para este reporte" message="No hay registros en el período seleccionado." />
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    {columns.map((col) => (
                      <th key={col} className="py-2.5 px-4 font-medium font-mono">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {data.rows.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      {columns.map((col) => {
                        const val = row[col];
                        const isNum = typeof val === 'number';
                        return (
                          <td
                            key={col}
                            className={`py-2 px-4 ${isNum ? 'font-mono tabular-nums text-slate-900 dark:text-slate-100' : 'text-slate-700 dark:text-slate-300'}`}
                          >
                            {val === null || val === undefined ? '—' : String(val)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
