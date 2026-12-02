import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, Workflow, XCircle } from 'lucide-react';
import type {
  AgentRunRecord,
  N8nExecutionRecord,
  N8nWorkflowRecord,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';

interface AutomationsViewProps {
  token: string;
  organizationId: string;
  onOpenN8n: () => void;
}

export function AutomationsView({ token, organizationId, onOpenN8n }: AutomationsViewProps) {
  const [workflows, setWorkflows] = useState<N8nWorkflowRecord[]>([]);
  const [executions, setExecutions] = useState<N8nExecutionRecord[]>([]);
  const [agentRuns, setAgentRuns] = useState<AgentRunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([
      apiRequest<{ workflows: N8nWorkflowRecord[]; executions: N8nExecutionRecord[] }>(
        `/api/orgs/${organizationId}/n8n/workflows`,
        { token }
      ).catch(() => ({ workflows: [], executions: [] })),
      apiRequest<{ runs: AgentRunRecord[] }>(`/api/orgs/${organizationId}/agent-runs`, { token }).catch(
        () => ({ runs: [] })
      ),
    ])
      .then(([n8nRes, runRes]) => {
        if (!active) return;
        setWorkflows(n8nRes.workflows);
        setExecutions(n8nRes.executions);
        setAgentRuns(
          runRes.runs.filter((r) =>
            r.toolCalls.some((t) => t.toolName === 'n8n_dispatch' || t.toolName === 'hitl_verified_dispatch')
          )
        );
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Error cargando automatizaciones');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token, organizationId]);

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">Cargando automatizaciones y flujos...</div>;
  }

  return (
    <div className="space-y-8">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">
            Centro de Automatizaciones
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Vista unificada de flujos n8n vinculados, despachos HITL verificados y ejecuciones reales
            de la organización.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenN8n}
          className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <Workflow className="w-3.5 h-3.5" />
          <span>Configurar n8n</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </section>

      {error && (
        <div className="p-4 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">Workflows registrados</div>
          <p className="mt-2 text-3xl font-display font-bold tabular-nums">{workflows.length}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {workflows.filter((w) => w.active).length} activos en la organización
          </p>
        </div>
        <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">Ejecuciones n8n</div>
          <p className="mt-2 text-3xl font-display font-bold tabular-nums">{executions.length}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {executions.filter((e) => e.status === 'error').length} con error
          </p>
        </div>
        <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">Despachos desde Agentes IA</div>
          <p className="mt-2 text-3xl font-display font-bold tabular-nums">{agentRuns.length}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Supervisados bajo RBAC y compuertas HITL
          </p>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="font-display text-base font-semibold">
            Flujos activos y vinculados ({workflows.length})
          </h2>
        </div>
        {workflows.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Aún no hay automatizaciones registradas. Configura n8n o pide a Autonomous Core crear un
            vínculo de automatización.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {workflows.map((wf) => (
              <div key={wf.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-sm">{wf.name}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                    {wf.linkedIntegrationKey ? `Sistema: ${wf.linkedIntegrationKey}` : 'Sin sistema asociado'}
                    {wf.webhookUrl ? ` · ${wf.webhookUrl}` : ' · Solo sincronizado por API'}
                  </div>
                </div>
                <div className="flex items-center gap-2 text-xs font-medium">
                  {wf.active ? (
                    <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Activo
                    </span>
                  ) : (
                    <span className="text-slate-500 flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" /> Inactivo
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="font-display text-base font-semibold">
            Historial de despachos y automatizaciones ({executions.length + agentRuns.length})
          </h2>
        </div>
        {executions.length + agentRuns.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Sin ejecuciones automatizadas registradas todavía.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {executions.slice(0, 10).map((ex) => (
              <div key={ex.id} className="p-4 flex items-start justify-between gap-4 text-xs">
                <div>
                  <div className="font-medium text-sm">{ex.workflowName}</div>
                  <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                    {ex.errorMessage || ex.summary}
                  </div>
                </div>
                <div className="text-right shrink-0 font-mono">
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      ex.status === 'success'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {ex.status === 'success' ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" />
                    )}
                    {ex.status}
                  </span>
                  <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {new Date(ex.startedAt).toLocaleString('es-ES')}
                  </div>
                </div>
              </div>
            ))}
            {agentRuns.slice(0, 10).map((run) => (
              <div key={run.id} className="p-4 flex items-start justify-between gap-4 text-xs">
                <div>
                  <div className="font-medium text-sm">Agente: {run.agentName}</div>
                  <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                    {run.toolCalls.map((t) => `${t.toolName}: ${t.resultSummary}`).join(' · ')}
                  </div>
                </div>
                <div className="text-right shrink-0 font-mono">
                  <span
                    className={
                      run.status === 'completed'
                        ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                        : 'text-red-600 dark:text-red-400 font-medium'
                    }
                  >
                    {run.status}
                  </span>
                  <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {new Date(run.createdAt).toLocaleString('es-ES')}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
