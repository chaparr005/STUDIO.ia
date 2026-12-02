import { useEffect, useState } from 'react';
import { Check, Cpu, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import type {
  AiProviderConfigView,
  AiProviderId,
  PermissionCode,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';

interface AiProvidersViewProps {
  token: string;
  organizationId: string;
  userPermissions: Set<PermissionCode>;
}

export function AiProvidersView({ token, organizationId, userPermissions }: AiProvidersViewProps) {
  const [providers, setProviders] = useState<AiProviderConfigView[]>([]);
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        baseUrl: string;
        selectedModel: string;
        isEnabled: boolean;
        apiKey: string;
      }
    >
  >({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canManage = userPermissions.has('agents:manage');

  async function loadProviders() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ providers: AiProviderConfigView[] }>(
        `/api/orgs/${organizationId}/ai-providers`,
        { token }
      );
      setProviders(res.providers);
      const map: typeof drafts = {};
      for (const p of res.providers) {
        map[p.providerId] = {
          baseUrl: p.baseUrl,
          selectedModel: p.selectedModel,
          isEnabled: p.isEnabled,
          apiKey: '',
        };
      }
      setDrafts(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando proveedores de IA');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadProviders();
  }, [token, organizationId]);

  async function handleSave(provider: AiProviderConfigView) {
    const d = drafts[provider.providerId];
    if (!d) return;
    setBusyId(provider.providerId);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/ai-providers/${provider.providerId}`, {
        method: 'PUT',
        token,
        body: {
          baseUrl: provider.usesServerEnvKey ? undefined : d.baseUrl,
          selectedModel: d.selectedModel,
          isEnabled: d.isEnabled,
          apiKey: !provider.usesServerEnvKey && d.apiKey.trim() ? d.apiKey : undefined,
        },
      });
      setFeedback(`Proveedor ${provider.displayName} actualizado.`);
      await loadProviders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando proveedor');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSetDefault(providerId: AiProviderId) {
    setBusyId(providerId);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/ai-providers/${providerId}/default`, {
        method: 'POST',
        token,
      });
      setFeedback('Proveedor predeterminado actualizado para la organización.');
      await loadProviders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cambiando proveedor predeterminado');
    } finally {
      setBusyId(null);
    }
  }

  async function handleTest(providerId: AiProviderId) {
    setBusyId(providerId);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ provider: AiProviderConfigView }>(
        `/api/orgs/${organizationId}/ai-providers/${providerId}/test`,
        { method: 'POST', token }
      );
      setFeedback(res.provider.lastCheckSummary ?? 'Prueba ejecutada.');
      await loadProviders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error probando proveedor');
    } finally {
      setBusyId(null);
    }
  }

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">Cargando proveedores de IA...</div>;
  }

  return (
    <div className="space-y-8">
      <section className="border-b border-slate-200 dark:border-slate-800 pb-6">
        <h1 className="font-display text-2xl font-bold tracking-tight">
          Proveedores de Inteligencia Artificial
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Administra los motores de inferencia autorizados para tu organización. Las claves externas se
          cifran con AES-256-GCM; Google Gemini lee exclusivamente la variable de entorno segura del
          servidor.
        </p>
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

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {providers.map((p) => {
          const d = drafts[p.providerId];
          if (!d) return null;
          return (
            <section
              key={p.id}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-semibold flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>{p.displayName}</span>
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {p.isDefault ? 'Proveedor predeterminado · ' : ''}
                    {p.isEnabled ? 'Habilitado' : 'Deshabilitado'} ·{' '}
                    {p.maskedApiKey ? `Credencial: ${p.maskedApiKey}` : 'Sin credencial'}
                  </p>
                </div>
                <span
                  className={`text-xs font-medium ${
                    p.status === 'connected'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : p.status === 'error'
                      ? 'text-red-600 dark:text-red-400'
                      : p.status === 'configured'
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {p.status === 'pending' ? 'No conectado' : p.status}
                </span>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-400">{p.capabilitiesNote}</p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Modelo activo
                  </label>
                  <input
                    type="text"
                    disabled={!canManage}
                    value={d.selectedModel}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [p.providerId]: { ...d, selectedModel: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Modelos sugeridos
                  </label>
                  <select
                    disabled={!canManage}
                    value={p.availableModels.includes(d.selectedModel) ? d.selectedModel : ''}
                    onChange={(e) => {
                      if (e.target.value) {
                        setDrafts((prev) => ({
                          ...prev,
                          [p.providerId]: { ...d, selectedModel: e.target.value },
                        }));
                      }
                    }}
                    className="w-full px-3 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                  >
                    <option value="">Personalizado</option>
                    {p.availableModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {p.usesServerEnvKey ? (
                <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs text-slate-600 dark:text-slate-400 flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400 mt-0.5" />
                  <span>
                    Clave administrada exclusivamente en el servidor mediante{' '}
                    <span className="font-mono">GEMINI_API_KEY</span> (Settings &gt; Secrets). Estado
                    actual: {p.hasApiKeyConfigured ? 'Configurada en servidor' : 'Pendiente en servidor'}.
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Endpoint Base (HTTPS)
                    </label>
                    <input
                      type="url"
                      disabled={!canManage}
                      value={d.baseUrl}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [p.providerId]: { ...d, baseUrl: e.target.value },
                        }))
                      }
                      placeholder="https://api.openai.com/v1"
                      className="w-full px-3 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      API Key cifrada (AES-256-GCM)
                    </label>
                    <input
                      type="password"
                      disabled={!canManage}
                      value={d.apiKey}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [p.providerId]: { ...d, apiKey: e.target.value },
                        }))
                      }
                      placeholder={
                        p.hasApiKeyConfigured ? 'Dejar vacío para conservar clave' : 'sk-...'
                      }
                      className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={d.isEnabled}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [p.providerId]: { ...d, isEnabled: e.target.checked },
                      }))
                    }
                  />
                  <span>Habilitar en la organización</span>
                </label>
                {p.lastCheckedAt && (
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    {new Date(p.lastCheckedAt).toLocaleString('es-ES')}
                  </span>
                )}
              </div>

              {(p.lastCheckSummary || p.lastError) && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {p.lastCheckSummary}
                  {p.lastError ? ` · Error: ${p.lastError}` : ''}
                </p>
              )}

              {canManage && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busyId === p.providerId}
                    onClick={() => handleSave(p)}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Guardar</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyId === p.providerId}
                    onClick={() => handleTest(p.providerId)}
                    className="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Probar conexión</span>
                  </button>
                  {!p.isDefault && (
                    <button
                      type="button"
                      disabled={busyId === p.providerId}
                      onClick={() => handleSetDefault(p.providerId)}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Definir predeterminado</span>
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
