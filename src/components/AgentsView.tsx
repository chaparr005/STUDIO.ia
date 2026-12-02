import { useEffect, useState, type FormEvent } from 'react';
import { Bot, Check, Pause, Play, Plus, X } from 'lucide-react';
import type {
  AgentApprovalRecord,
  AgentRunRecord,
  AgentType,
  AiAgentRecord,
  AiProviderConfigView,
  AiProviderId,
  PermissionCode,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';

interface AgentsViewProps {
  token: string;
  organizationId: string;
  userPermissions: Set<PermissionCode>;
}

const AVAILABLE_TOOLS = [
  { key: 'get_org_summary', label: 'Resumen organización (RLS)' },
  { key: 'list_integrations', label: 'Estado integraciones autorizadas' },
  { key: 'get_recent_audit', label: 'Auditoría reciente (si rol tiene audit:read)' },
  { key: 'propose_integration_action', label: 'Proponer acción externa HITL / n8n' },
];

export function AgentsView({ token, organizationId, userPermissions }: AgentsViewProps) {
  const [agents, setAgents] = useState<AiAgentRecord[]>([]);
  const [providers, setProviders] = useState<AiProviderConfigView[]>([]);
  const [runs, setRuns] = useState<AgentRunRecord[]>([]);
  const [approvals, setApprovals] = useState<AgentApprovalRecord[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Creación de agente
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newType, setNewType] = useState<AgentType>('conversational');
  const [newProvider, setNewProvider] = useState<AiProviderId>('google_gemini');
  const [newModel, setNewModel] = useState('gemini-4-hydrogen');
  const [newSystemPrompt, setNewSystemPrompt] = useState(
    'Eres un agente especializado de NEXORA. Responde en español usando exclusivamente el contexto autorizado.'
  );
  const [newN8nPath, setNewN8nPath] = useState('');
  const [newRequiresApproval, setNewRequiresApproval] = useState(false);
  const [newTools, setNewTools] = useState<string[]>(['get_org_summary', 'list_integrations']);

  const canExecute = userPermissions.has('agents:execute');
  const canManage = userPermissions.has('agents:manage');
  const canApprove = userPermissions.has('agents:approve');

  async function loadAgentsData() {
    setLoading(true);
    setError(null);
    try {
      const [agentsRes, runsRes, approvalsRes, providersRes] = await Promise.all([
        apiRequest<{ agents: AiAgentRecord[] }>(`/api/orgs/${organizationId}/agents`, { token }),
        apiRequest<{ runs: AgentRunRecord[] }>(`/api/orgs/${organizationId}/agent-runs`, { token }),
        apiRequest<{ approvals: AgentApprovalRecord[] }>(`/api/orgs/${organizationId}/approvals`, {
          token,
        }),
        apiRequest<{ providers: AiProviderConfigView[] }>(
          `/api/orgs/${organizationId}/ai-providers`,
          { token }
        ).catch(() => ({ providers: [] })),
      ]);
      setAgents(agentsRes.agents);
      setRuns(runsRes.runs);
      setApprovals(approvalsRes.approvals);
      setProviders(providersRes.providers);
      if (agentsRes.agents.length > 0 && !agentsRes.agents.some((a) => a.id === selectedAgentId)) {
        setSelectedAgentId(agentsRes.agents[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando agentes');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAgentsData();
  }, [token, organizationId]);

  async function handleRunAgent(e: FormEvent) {
    e.preventDefault();
    if (!selectedAgentId || !prompt.trim()) return;
    setRunning(true);
    setError(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/agents/${selectedAgentId}/run`, {
        method: 'POST',
        token,
        body: { prompt },
      });
      setPrompt('');
      await loadAgentsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error ejecutando el agente');
    } finally {
      setRunning(false);
    }
  }

  async function handleCreateAgent(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiRequest<{ agent: AiAgentRecord }>(`/api/orgs/${organizationId}/agents`, {
        method: 'POST',
        token,
        body: {
          name: newName,
          description: newDesc,
          agentType: newType,
          provider: newProvider,
          model: newModel,
          systemPrompt: newSystemPrompt,
          allowedTools: newTools,
          n8nWorkflowPath: newN8nPath.trim() ? newN8nPath.trim() : null,
          requiresApproval: newRequiresApproval,
        },
      });
      setShowCreate(false);
      setNewName('');
      setNewDesc('');
      setSelectedAgentId(res.agent.id);
      await loadAgentsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creando agente');
    }
  }

  async function handleToggleAgentActive(agent: AiAgentRecord) {
    setError(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/agents/${agent.id}`, {
        method: 'PATCH',
        token,
        body: { isActive: !agent.isActive },
      });
      await loadAgentsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el estado del agente');
    }
  }

  async function handleApprovalDecision(approvalId: string, decision: 'approved' | 'rejected') {
    setError(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/approvals/${approvalId}/decide`, {
        method: 'POST',
        token,
        body: { decision },
      });
      await loadAgentsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error resolviendo aprobación');
    }
  }

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? null;

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">Cargando agentes y flujos n8n...</div>;
  }

  return (
    <div className="space-y-8">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">
            Agentes de IA y Orquestación
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Ejecución server-side por proveedor autorizado con herramientas bajo RLS y compuertas HITL.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>{showCreate ? 'Cerrar formulario' : 'Nuevo agente'}</span>
          </button>
        )}
      </section>

      {error && (
        <div className="p-4 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {showCreate && canManage && (
        <form
          onSubmit={handleCreateAgent}
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <h2 className="font-display text-base font-semibold">Configurar nuevo agente de IA</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Nombre del agente
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ej. Supervisor Pizza Smart"
                className="w-full px-3 py-2 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Tipo de agente
              </label>
              <select
                value={newType}
                onChange={(e) => setNewType(e.target.value as AgentType)}
                className="w-full px-3 py-2 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="conversational">Conversacional / RAG</option>
                <option value="operational">Operativo (Tools + n8n)</option>
                <option value="event_driven">Autónomo por Eventos</option>
                <option value="hitl_supervised">Supervisado HITL</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Proveedor de IA
              </label>
              <select
                value={newProvider}
                onChange={(e) => {
                  const pId = e.target.value as AiProviderId;
                  setNewProvider(pId);
                  const found = providers.find((p) => p.providerId === pId);
                  if (found) setNewModel(found.selectedModel);
                }}
                className="w-full px-3 py-2 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {providers.length > 0 ? (
                  providers.map((p) => (
                    <option key={p.providerId} value={p.providerId}>
                      {p.displayName} {p.isEnabled ? '' : '(inactivo)'}
                    </option>
                  ))
                ) : (
                  <option value="google_gemini">Google Gemini</option>
                )}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Modelo
              </label>
              <input
                type="text"
                required
                value={newModel}
                onChange={(e) => setNewModel(e.target.value)}
                placeholder="gemini-4-hydrogen"
                className="w-full px-3 py-2 text-sm font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Descripción
              </label>
              <input
                type="text"
                required
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Qué tareas resuelve y sobre qué sistemas actúa"
                className="w-full px-3 py-2 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Ruta Webhook n8n (opcional)
              </label>
              <input
                type="text"
                value={newN8nPath}
                onChange={(e) => setNewN8nPath(e.target.value)}
                placeholder="/webhook/nexora-dispatch"
                className="w-full px-3 py-2 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Instrucción de sistema (System Prompt)
            </label>
            <textarea
              rows={2}
              required
              value={newSystemPrompt}
              onChange={(e) => setNewSystemPrompt(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>

          <div className="flex flex-wrap gap-4 items-center">
            {AVAILABLE_TOOLS.map((tool) => (
              <label key={tool.key} className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={newTools.includes(tool.key)}
                  onChange={() =>
                    setNewTools((prev) =>
                      prev.includes(tool.key)
                        ? prev.filter((k) => k !== tool.key)
                        : [...prev, tool.key]
                    )
                  }
                />
                <span>{tool.label}</span>
              </label>
            ))}
            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={newRequiresApproval}
                onChange={(e) => setNewRequiresApproval(e.target.checked)}
              />
              <span>Exigir aprobación humana (HITL)</span>
            </label>
          </div>

          <button
            type="submit"
            className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md"
          >
            Guardar agente
          </button>
        </form>
      )}

      {pendingApprovals.length > 0 && (
        <section className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-amber-800 dark:text-amber-300">
            Aprobaciones Human-in-the-Loop pendientes ({pendingApprovals.length})
          </h2>
          <div className="space-y-3">
            {pendingApprovals.map((ap) => (
              <div
                key={ap.id}
                className="p-4 rounded-md border border-amber-200 dark:border-amber-900 bg-white dark:bg-slate-900 flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="space-y-1 text-xs">
                  <div className="font-medium text-sm">
                    {ap.agentName} · <span className="font-mono">{ap.requestedAction}</span>
                  </div>
                  <div className="text-slate-600 dark:text-slate-400">
                    {String(ap.payload.summary ?? JSON.stringify(ap.payload))}
                  </div>
                </div>
                {canApprove ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleApprovalDecision(ap.id, 'approved')}
                      className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Aprobar</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApprovalDecision(ap.id, 'rejected')}
                      className="px-3 py-1.5 text-xs font-medium border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 rounded hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Rechazar</span>
                    </button>
                  </div>
                ) : (
                  <span className="text-xs text-slate-500">Requiere permiso agents:approve</span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <Bot className="w-4 h-4" />
            <span>Agentes disponibles ({agents.length})</span>
          </h2>
          {agents.length === 0 ? (
            <p className="text-sm text-slate-500">No hay agentes configurados todavía.</p>
          ) : (
            <div className="space-y-2">
              {agents.map((agent) => {
                const active = agent.id === selectedAgentId;
                return (
                  <div
                    key={agent.id}
                    className={`p-3.5 rounded-md border transition-colors ${
                      active
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedAgentId(agent.id)}
                      className="w-full text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-sm">{agent.name}</span>
                        <span
                          className={`text-[11px] font-medium ${
                            agent.isActive
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {agent.isActive ? 'Activo' : 'Pausado'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {agent.provider} · {agent.model}
                        {agent.requiresApproval ? ' · HITL' : ''}
                      </div>
                    </button>
                    {canManage && (
                      <div className="mt-2 pt-2 border-t border-slate-200/70 dark:border-slate-800 flex justify-end">
                        <button
                          type="button"
                          onClick={() => handleToggleAgentActive(agent)}
                          className="text-[11px] px-2 py-1 border border-slate-300 dark:border-slate-700 rounded hover:bg-white dark:hover:bg-slate-900 flex items-center gap-1"
                        >
                          {agent.isActive ? (
                            <>
                              <Pause className="w-3 h-3" />
                              <span>Pausar</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-3 h-3" />
                              <span>Activar</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-2 space-y-6">
          <form
            onSubmit={handleRunAgent}
            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h2 className="font-display text-base font-semibold">Consola de ejecución</h2>
              <span className="text-xs font-mono text-slate-500">
                {selectedAgent?.allowedTools.join(', ') || ''}
              </span>
            </div>
            <textarea
              rows={3}
              required
              disabled={!canExecute || !selectedAgent || !selectedAgent.isActive}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                !selectedAgent
                  ? 'Selecciona un agente.'
                  : !selectedAgent.isActive
                  ? 'Este agente está pausado. Actívalo para ejecutarlo.'
                  : canExecute
                  ? 'Escribe una instrucción operativa (ej. "Resume el estado actual de integraciones y auditoría de esta organización" o "Propón una sincronización con Pizza Smart vía n8n").'
                  : 'Tu rol actual no tiene permiso agents:execute.'
              }
              className="w-full px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <div className="flex items-center justify-end">
              <button
                type="submit"
                disabled={running || !canExecute || !selectedAgent || !selectedAgent.isActive}
                className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-md flex items-center gap-2 transition-colors"
              >
                <Play className="w-4 h-4" />
                <span>{running ? 'Ejecutando...' : 'Ejecutar agente'}</span>
              </button>
            </div>
          </form>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="font-display text-sm font-semibold">
                Historial de ejecuciones ({runs.length})
              </h3>
            </div>
            {runs.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 text-center">
                Aún no se han ejecutado agentes en esta organización.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {runs.slice(0, 10).map((run) => (
                  <div key={run.id} className="p-4 space-y-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium">
                        {run.agentName} ·{' '}
                        <span
                          className={
                            run.status === 'completed'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : run.status === 'awaiting_approval'
                              ? 'text-amber-600 dark:text-amber-400'
                              : run.status === 'failed'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-slate-500'
                          }
                        >
                          {run.status}
                        </span>
                      </span>
                      <span className="font-mono text-slate-500 tabular-nums">
                        {run.tokensUsed} tokens ({run.tokensInput ?? 0} in / {run.tokensOutput ?? 0} out) · trace {run.traceId.slice(0, 8)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Prompt: {run.inputPrompt}
                    </p>
                    {run.outputText && (
                      <div className="p-3 rounded bg-slate-50 dark:bg-slate-950 text-xs whitespace-pre-wrap leading-relaxed">
                        {run.outputText}
                      </div>
                    )}
                    {run.errorMessage && (
                      <div className="p-3 rounded bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
                        {run.errorMessage}
                      </div>
                    )}
                    {run.toolCalls.length > 0 && (
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        Tools: {run.toolCalls.map((t) => `${t.toolName} (${t.resultSummary})`).join(' | ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
