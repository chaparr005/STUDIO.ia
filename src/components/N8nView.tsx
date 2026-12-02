import { useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, Play, Plus, RefreshCw, Save, Workflow } from 'lucide-react';
import type {
  AiAgentRecord,
  IntegrationConnectionView,
  N8nExecutionRecord,
  N8nInstanceConfigView,
  N8nWorkflowRecord,
  PermissionCode,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';

interface N8nViewProps {
  token: string;
  organizationId: string;
  userPermissions: Set<PermissionCode>;
}

export function N8nView({ token, organizationId, userPermissions }: N8nViewProps) {
  const [config, setConfig] = useState<N8nInstanceConfigView | null>(null);
  const [workflows, setWorkflows] = useState<N8nWorkflowRecord[]>([]);
  const [executions, setExecutions] = useState<N8nExecutionRecord[]>([]);
  const [agents, setAgents] = useState<AiAgentRecord[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationConnectionView[]>([]);

  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');

  // Nuevo workflow vinculado
  const [showLinkForm, setShowLinkForm] = useState(false);
  const [wfName, setWfName] = useState('');
  const [wfWebhookUrl, setWfWebhookUrl] = useState('');
  const [wfAgentId, setWfAgentId] = useState('');
  const [wfIntegrationKey, setWfIntegrationKey] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canManage = userPermissions.has('integrations:manage');
  const canExecute = userPermissions.has('integrations:execute');
  const canReadAgents = userPermissions.has('agents:read');

  async function loadN8nData() {
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, wfRes, intRes, agentsRes] = await Promise.all([
        apiRequest<{ config: N8nInstanceConfigView }>(`/api/orgs/${organizationId}/n8n/config`, {
          token,
        }),
        apiRequest<{ workflows: N8nWorkflowRecord[]; executions: N8nExecutionRecord[] }>(
          `/api/orgs/${organizationId}/n8n/workflows`,
          { token }
        ),
        apiRequest<{ integrations: IntegrationConnectionView[] }>(
          `/api/orgs/${organizationId}/integrations`,
          { token }
        ),
        canReadAgents
          ? apiRequest<{ agents: AiAgentRecord[] }>(`/api/orgs/${organizationId}/agents`, { token })
          : Promise.resolve({ agents: [] }),
      ]);
      setConfig(cfgRes.config);
      setBaseUrl(cfgRes.config.baseUrl);
      setWorkflows(wfRes.workflows);
      setExecutions(wfRes.executions);
      setIntegrations(intRes.integrations);
      setAgents(agentsRes.agents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando módulo n8n');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadN8nData();
  }, [token, organizationId]);

  async function handleSaveConfig(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ config: N8nInstanceConfigView }>(
        `/api/orgs/${organizationId}/n8n/config`,
        {
          method: 'PUT',
          token,
          body: {
            baseUrl,
            apiKey: apiKey.trim() ? apiKey : undefined,
            webhookSecret: webhookSecret.trim() ? webhookSecret : undefined,
          },
        }
      );
      setConfig(res.config);
      setApiKey('');
      setWebhookSecret('');
      setFeedback('Configuración de n8n guardada y cifrada en el servidor.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando configuración n8n');
    } finally {
      setBusy(false);
    }
  }

  async function handleTestConnection() {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        config: N8nInstanceConfigView;
        workflows: N8nWorkflowRecord[];
        executions: N8nExecutionRecord[];
      }>(`/api/orgs/${organizationId}/n8n/test`, {
        method: 'POST',
        token,
      });
      setConfig(res.config);
      setWorkflows(res.workflows);
      setExecutions(res.executions);
      setFeedback(res.config.lastCheckSummary ?? 'Verificación completada.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error probando instancia n8n');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateWorkflowLink(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/n8n/workflows`, {
        method: 'POST',
        token,
        body: {
          name: wfName,
          webhookUrl: wfWebhookUrl.trim() ? wfWebhookUrl.trim() : null,
          linkedAgentId: wfAgentId || null,
          linkedIntegrationKey: wfIntegrationKey || null,
          active: false,
        },
      });
      setWfName('');
      setWfWebhookUrl('');
      setShowLinkForm(false);
      setFeedback('Workflow registrado y vinculado a la organización.');
      await loadN8nData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error registrando workflow');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleWorkflow(wf: N8nWorkflowRecord) {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/n8n/workflows/${wf.id}`, {
        method: 'PATCH',
        token,
        body: { active: !wf.active },
      });
      await loadN8nData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar el estado del workflow');
    } finally {
      setBusy(false);
    }
  }

  async function handleExecuteWorkflow(wf: N8nWorkflowRecord) {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ execution: N8nExecutionRecord }>(
        `/api/orgs/${organizationId}/n8n/workflows/${wf.id}/execute`,
        { method: 'POST', token }
      );
      setFeedback(res.execution.summary);
      await loadN8nData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo ejecutar el workflow');
      await loadN8nData();
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">Cargando módulo de orquestación n8n...</div>;
  }

  const statusText =
    config?.status === 'connected'
      ? 'Conectado'
      : config?.status === 'configured'
      ? 'Configurado (pendiente de prueba API)'
      : config?.status === 'error'
      ? 'Error de conexión'
      : 'No conectado';

  return (
    <div className="space-y-8">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Estado real: {statusText}
            {config?.lastCheckedAt
              ? ` · Última verificación: ${new Date(config.lastCheckedAt).toLocaleString('es-ES')}`
              : ''}
          </p>
          <h1 className="font-display text-2xl font-bold tracking-tight mt-1">
            Administración de n8n
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Conecta tu instancia real vía API REST v1 y webhooks HMAC-SHA256. La edición visual de
            nodos se realiza en el editor oficial de n8n.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {config?.editorUrl && (
            <a
              href={config.editorUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Abrir editor de n8n</span>
            </a>
          )}
          {canExecute && (
            <button
              type="button"
              disabled={busy}
              onClick={handleTestConnection}
              className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-md flex items-center gap-2 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Probar y sincronizar n8n</span>
            </button>
          )}
        </div>
      </section>

      {error && (
        <div className="p-4 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {feedback && (
        <div className="p-4 rounded-md border border-blue-300 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 text-sm text-blue-800 dark:text-blue-200">
          {feedback}
        </div>
      )}

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <h2 className="font-display text-base font-semibold">Conexión de instancia n8n</h2>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
            API Key: {config?.maskedApiKey ?? 'No configurada'} · HMAC Secret:{' '}
            {config?.maskedWebhookSecret ?? 'No configurado'}
          </span>
        </div>

        <form onSubmit={handleSaveConfig} className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              URL base de la instancia n8n (HTTPS)
            </label>
            <input
              type="url"
              disabled={!canManage}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://n8n.tu-empresa.com"
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              API Key de n8n (X-N8N-API-KEY)
            </label>
            <input
              type="password"
              disabled={!canManage}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={config?.hasApiKeyConfigured ? 'Dejar vacío para mantener' : 'n8n_api_...'}
              className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Secreto HMAC de webhooks (opcional)
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                disabled={!canManage}
                value={webhookSecret}
                onChange={(e) => setWebhookSecret(e.target.value)}
                placeholder={config?.hasWebhookSecretConfigured ? 'Conservar secreto' : 'Secreto firma'}
                className="flex-1 min-w-0 px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
              />
              {canManage && (
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Guardar</span>
                </button>
              )}
            </div>
          </div>
        </form>

        {(config?.lastCheckSummary || config?.lastError) && (
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
            {config.lastCheckSummary}
            {config.lastError ? ` · Detalle: ${config.lastError}` : ''}
          </p>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <Workflow className="w-4 h-4" />
              <span>Workflows ({workflows.length})</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Flujos sincronizados desde n8n o vinculados por webhook dentro de esta organización.
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowLinkForm((v) => !v)}
              className="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{showLinkForm ? 'Cerrar' : 'Vincular workflow'}</span>
            </button>
          )}
        </div>

        {showLinkForm && canManage && (
          <form
            onSubmit={handleCreateWorkflowLink}
            className="p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Nombre del flujo
              </label>
              <input
                type="text"
                required
                value={wfName}
                onChange={(e) => setWfName(e.target.value)}
                placeholder="Ej. Publicación AutoClipper → TikTok"
                className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Webhook URL (opcional)
              </label>
              <input
                type="url"
                value={wfWebhookUrl}
                onChange={(e) => setWfWebhookUrl(e.target.value)}
                placeholder="https://n8n.tu-empresa.com/webhook/..."
                className="w-full px-3 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Integración asociada
              </label>
              <select
                value={wfIntegrationKey}
                onChange={(e) => setWfIntegrationKey(e.target.value)}
                className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">Ninguna</option>
                {integrations.map((i) => (
                  <option key={i.systemKey} value={i.systemKey}>
                    {i.displayName}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-2">
              <select
                value={wfAgentId}
                onChange={(e) => setWfAgentId(e.target.value)}
                className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">Sin agente</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={busy}
                className="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded whitespace-nowrap"
              >
                Guardar
              </button>
            </div>
          </form>
        )}

        {workflows.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No hay workflows cargados todavía. Conecta tu instancia n8n arriba y pulsa &quot;Probar y
            sincronizar n8n&quot; o vincula un webhook manualmente.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-5 font-medium">Workflow</th>
                  <th className="py-3 px-5 font-medium">Origen</th>
                  <th className="py-3 px-5 font-medium">Estado</th>
                  <th className="py-3 px-5 font-medium">Actualización</th>
                  <th className="py-3 px-5 font-medium text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {workflows.map((wf) => (
                  <tr key={wf.id}>
                    <td className="py-3 px-5">
                      <div className="font-medium text-sm">{wf.name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                        {wf.linkedIntegrationKey ? `Integración: ${wf.linkedIntegrationKey}` : 'General'}
                        {wf.webhookUrl ? ` · ${wf.webhookUrl}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-5 text-xs font-mono text-slate-500">{wf.source}</td>
                    <td className="py-3 px-5 text-xs font-medium">
                      <span
                        className={
                          wf.active
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }
                      >
                        {wf.active ? 'Activo' : 'Inactivo'}
                      </span>
                    </td>
                    <td className="py-3 px-5 text-xs font-mono tabular-nums text-slate-500">
                      {new Date(wf.updatedAt).toLocaleString('es-ES')}
                    </td>
                    <td className="py-3 px-5 text-right space-x-2 whitespace-nowrap">
                      {canManage && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleToggleWorkflow(wf)}
                          className="px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          {wf.active ? 'Desactivar' : 'Activar'}
                        </button>
                      )}
                      {canExecute && wf.webhookUrl && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleExecuteWorkflow(wf)}
                          className="px-2.5 py-1 text-xs bg-blue-600 hover:bg-blue-700 text-white rounded inline-flex items-center gap-1"
                        >
                          <Play className="w-3 h-3" />
                          <span>Ejecutar</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="font-display text-base font-semibold">
            Ejecuciones recientes y errores ({executions.length})
          </h2>
        </div>
        {executions.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No hay ejecuciones registradas en esta organización.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  <th className="py-3 px-5 font-medium">Fecha</th>
                  <th className="py-3 px-5 font-medium">Workflow</th>
                  <th className="py-3 px-5 font-medium">Estado</th>
                  <th className="py-3 px-5 font-medium">Resumen / Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {executions.slice(0, 20).map((ex) => (
                  <tr key={ex.id}>
                    <td className="py-3 px-5 text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {new Date(ex.startedAt).toLocaleString('es-ES')}
                    </td>
                    <td className="py-3 px-5 text-xs font-medium">{ex.workflowName}</td>
                    <td className="py-3 px-5 text-xs font-medium">
                      <span
                        className={
                          ex.status === 'success'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ex.status === 'error'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }
                      >
                        {ex.status}
                      </span>
                    </td>
                    <td className="py-3 px-5 text-xs text-slate-600 dark:text-slate-400">
                      {ex.errorMessage || ex.summary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
