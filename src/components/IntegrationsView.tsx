import { useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  Plus,
  Power,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import type {
  IntegrationCategory,
  IntegrationConnectionView,
  IntegrationHealthView,
  IntegrationSystemKey,
  OrderSourceRecord,
  PermissionCode,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';
import { getHealthStatusMeta } from '../lib/statusMap';
import { RelativeTime, StatusIndicator } from './ops/OpsShared';

interface IntegrationsViewProps {
  token: string;
  organizationId: string;
  userPermissions: Set<PermissionCode>;
  timeZone?: string;
  onDataMutated?: () => void;
}

const CATEGORY_LABELS: Record<'all' | IntegrationCategory, string> = {
  all: 'Todas',
  business_app: 'Sistemas Empresariales',
  automation: 'Orquestación',
  database: 'Bases de Datos',
  devtools: 'Desarrollo y Git',
  ai_provider: 'Proveedores IA',
  custom: 'Personalizadas',
};

const CONNECTION_STATUS_LABELS: Record<string, string> = {
  connected: 'Conectado',
  configured: 'Pendiente de prueba',
  error: 'Error',
  disabled: 'Deshabilitado',
  pending: 'No conectado',
  disconnected: 'Desconectado',
};

export function IntegrationsView({
  token,
  organizationId,
  userPermissions,
  timeZone = 'UTC',
  onDataMutated,
}: IntegrationsViewProps) {
  const [items, setItems] = useState<IntegrationConnectionView[]>([]);
  const [healthMap, setHealthMap] = useState<Record<string, IntegrationHealthView>>({});
  const [sources, setSources] = useState<OrderSourceRecord[]>([]);

  const [urls, setUrls] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [opsIntervals, setOpsIntervals] = useState<Record<string, string>>({});
  const [opsConfigs, setOpsConfigs] = useState<Record<string, string>>({});
  const [expandedOpsKey, setExpandedOpsKey] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<'all' | IntegrationCategory>('all');
  const [search, setSearch] = useState('');

  // Agregar integración personalizada
  const [showAdd, setShowAdd] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newCategory, setNewCategory] = useState<IntegrationCategory>('custom');
  const [newAuthMode, setNewAuthMode] = useState<'api_key' | 'hmac' | 'oauth2_bearer'>('api_key');
  const [newUrl, setNewUrl] = useState('');
  const [newSecret, setNewSecret] = useState('');

  // Agregar fuente de pedidos
  const [showAddSource, setShowAddSource] = useState(false);
  const [srcKey, setSrcKey] = useState('');
  const [srcName, setSrcName] = useState('');
  const [srcIntegrationKey, setSrcIntegrationKey] = useState('');

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canManage = userPermissions.has('integrations:manage');
  const canExecute = userPermissions.has('integrations:execute');

  async function loadIntegrations() {
    setLoading(true);
    setError(null);
    try {
      const [intRes, healthRes, srcRes] = await Promise.all([
        apiRequest<{ integrations: IntegrationConnectionView[] }>(
          `/api/orgs/${organizationId}/integrations`,
          { token }
        ),
        apiRequest<{ integrations: IntegrationHealthView[] }>(
          `/api/orgs/${organizationId}/integrations-health`,
          { token }
        ),
        apiRequest<{ sources: OrderSourceRecord[] }>(`/api/orgs/${organizationId}/sources`, {
          token,
        }),
      ]);
      setItems(intRes.integrations);
      setSources(srcRes.sources);

      const urlMap: Record<string, string> = {};
      for (const item of intRes.integrations) {
        urlMap[item.systemKey] = item.baseUrl;
      }
      setUrls(urlMap);

      const hMap: Record<string, IntegrationHealthView> = {};
      const intvMap: Record<string, string> = {};
      const cfgMap: Record<string, string> = {};
      for (const h of healthRes.integrations) {
        hMap[h.systemKey] = h;
        intvMap[h.systemKey] = h.expectedIntervalMinutes ? String(h.expectedIntervalMinutes) : '';
        cfgMap[h.systemKey] = JSON.stringify(h.config ?? {}, null, 2);
      }
      setHealthMap(hMap);
      setOpsIntervals(intvMap);
      setOpsConfigs(cfgMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando integraciones');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadIntegrations();
  }, [token, organizationId]);

  async function handleSaveConfig(systemKey: IntegrationSystemKey) {
    setBusyKey(systemKey);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/integrations/${systemKey}`, {
        method: 'PUT',
        token,
        body: {
          baseUrl: urls[systemKey] ?? '',
          secretValue: systemKey === 'google_gemini' ? undefined : secrets[systemKey] || undefined,
        },
      });
      setSecrets((prev) => ({ ...prev, [systemKey]: '' }));
      setFeedback(`Credencial y endpoint de ${systemKey} guardados de forma cifrada.`);
      await loadIntegrations();
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando integración');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleTestSync(systemKey: IntegrationSystemKey) {
    setBusyKey(systemKey);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ integration: IntegrationConnectionView }>(
        `/api/orgs/${organizationId}/integrations/${systemKey}/sync`,
        { method: 'POST', token }
      );
      setFeedback(res.integration.lastSyncSummary ?? 'Verificación ejecutada.');
      await loadIntegrations();
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error verificando conectividad');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleActive(systemKey: string, nextActive: boolean) {
    setBusyKey(systemKey);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/integrations-health/${systemKey}/ops`, {
        method: 'PATCH',
        token,
        body: { isActive: nextActive },
      });
      setFeedback(
        nextActive
          ? `Integración ${systemKey} activada para recepción de pedidos.`
          : `Integración ${systemKey} desactivada.`
      );
      await loadIntegrations();
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar estado operativo');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveOpsSettings(systemKey: string) {
    setBusyKey(systemKey);
    setError(null);
    setFeedback(null);
    try {
      let parsedConfig: Record<string, unknown> = {};
      const rawJson = (opsConfigs[systemKey] ?? '{}').trim();
      if (rawJson) {
        const parsed = JSON.parse(rawJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('La configuración JSON debe ser un objeto válido.');
        }
        parsedConfig = parsed as Record<string, unknown>;
      }
      const intervalStr = (opsIntervals[systemKey] ?? '').trim();
      const expectedIntervalMinutes = intervalStr ? Number(intervalStr) : null;

      await apiRequest(`/api/orgs/${organizationId}/integrations-health/${systemKey}/ops`, {
        method: 'PATCH',
        token,
        body: { expectedIntervalMinutes, config: parsedConfig },
      });
      setFeedback(`Parámetros operativos de ${systemKey} actualizados.`);
      await loadIntegrations();
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando configuración operativa');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateIntegration(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/integrations`, {
        method: 'POST',
        token,
        body: {
          systemKey: newKey.trim().toLowerCase(),
          displayName: newName.trim(),
          description: newDesc.trim(),
          category: newCategory,
          authMode: newAuthMode,
          baseUrl: newUrl.trim() || undefined,
          secretValue: newSecret.trim() || undefined,
        },
      });
      setNewKey('');
      setNewName('');
      setNewDesc('');
      setNewUrl('');
      setNewSecret('');
      setShowAdd(false);
      setFeedback('Nueva integración agregada al catálogo de la organización.');
      await loadIntegrations();
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error agregando integración');
    }
  }

  async function handleCreateSource(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/sources`, {
        method: 'POST',
        token,
        body: {
          sourceKey: srcKey.trim(),
          name: srcName.trim(),
          integrationKey: srcIntegrationKey || null,
        },
      });
      setSrcKey('');
      setSrcName('');
      setSrcIntegrationKey('');
      setShowAddSource(false);
      setFeedback('Fuente de pedidos registrada correctamente.');
      await loadIntegrations();
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error registrando fuente de pedidos');
    }
  }

  async function handleToggleSource(source: OrderSourceRecord) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/sources/${source.id}`, {
        method: 'PATCH',
        token,
        body: { isActive: !source.isActive },
      });
      setFeedback(
        `Fuente "${source.sourceKey}" ${!source.isActive ? 'activada' : 'desactivada'}.`
      );
      await loadIntegrations();
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando fuente');
    }
  }

  const filteredItems = items.filter((item) => {
    if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
    if (
      search.trim() &&
      !`${item.displayName} ${item.systemKey} ${item.description}`
        .toLowerCase()
        .includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">Cargando conectores autorizados...</div>;
  }

  return (
    <div className="space-y-8">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">
            Integraciones, Fuentes y Salud Operativa
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Catálogo multiempresa con cifrado AES-256-GCM en reposo, monitoreo de salud en
            tiempo real y fuentes autorizadas de ingestión de pedidos.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showAdd ? 'Cerrar formulario' : 'Agregar integración'}</span>
          </button>
        )}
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

      {/* Fuentes de Pedidos (order_sources) */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <Activity className="w-4 h-4" />
              <span>Fuentes de pedidos autorizadas ({sources.length})</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Las órdenes recibidas deben pertenecer a una fuente activa (ej. FICT-SHOP,
              FICT-MARKET, FICT-B2B).
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowAddSource((v) => !v)}
              className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{showAddSource ? 'Cerrar' : 'Nueva fuente'}</span>
            </button>
          )}
        </div>

        {showAddSource && canManage && (
          <form
            onSubmit={handleCreateSource}
            className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Clave de fuente
              </label>
              <input
                type="text"
                required
                value={srcKey}
                onChange={(e) => setSrcKey(e.target.value)}
                placeholder="SHOPIFY-LATAM"
                className="w-full px-3 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Nombre descriptivo
              </label>
              <input
                type="text"
                required
                value={srcName}
                onChange={(e) => setSrcName(e.target.value)}
                placeholder="Tienda Shopify LATAM"
                className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Integración asociada (opcional)
              </label>
              <select
                value={srcIntegrationKey}
                onChange={(e) => setSrcIntegrationKey(e.target.value)}
                className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">Sin vínculo directo</option>
                {items.map((it) => (
                  <option key={it.systemKey} value={it.systemKey}>
                    {it.displayName} ({it.systemKey})
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              className="px-4 py-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded"
            >
              Registrar fuente
            </button>
          </form>
        )}

        {sources.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            No hay fuentes registradas. Crea una fuente o carga el dataset demo desde el Resumen.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2.5 px-4 font-medium">Clave</th>
                  <th className="py-2.5 px-4 font-medium">Nombre</th>
                  <th className="py-2.5 px-4 font-medium">Integración</th>
                  <th className="py-2.5 px-4 font-medium">Estado</th>
                  {canManage && <th className="py-2.5 px-4 font-medium text-right">Acción</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {sources.map((src) => (
                  <tr key={src.id}>
                    <td className="py-2.5 px-4 font-mono font-medium">{src.sourceKey}</td>
                    <td className="py-2.5 px-4">{src.name}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">
                      {src.integrationKey ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 font-medium">
                      <span
                        className={
                          src.isActive
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-500'
                        }
                      >
                        {src.isActive ? 'Activa' : 'Inactiva'}
                      </span>
                    </td>
                    {canManage && (
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => void handleToggleSource(src)}
                          className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          {src.isActive ? 'Desactivar' : 'Activar'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {showAdd && canManage && (
        <form
          onSubmit={handleCreateIntegration}
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <h2 className="font-display text-base font-semibold">Registrar nueva integración</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Clave técnica (slug)
              </label>
              <input
                type="text"
                required
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                placeholder="whatsapp_cloud_api"
                className="w-full px-3 py-2 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Nombre visible
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="WhatsApp Cloud API"
                className="w-full px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Categoría y modo Auth
              </label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value as IntegrationCategory)}
                  className="px-2 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="custom">Personalizada</option>
                  <option value="business_app">Empresarial</option>
                  <option value="automation">Orquestación</option>
                  <option value="database">Base de datos</option>
                  <option value="devtools">DevTools</option>
                  <option value="ai_provider">Proveedor IA</option>
                </select>
                <select
                  value={newAuthMode}
                  onChange={(e) =>
                    setNewAuthMode(e.target.value as 'api_key' | 'hmac' | 'oauth2_bearer')
                  }
                  className="px-2 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="api_key">API Key</option>
                  <option value="oauth2_bearer">OAuth2 Bearer</option>
                  <option value="hmac">HMAC</option>
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Descripción
              </label>
              <input
                type="text"
                required
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Propósito y sistema que conecta"
                className="w-full px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Endpoint HTTPS (opcional)
              </label>
              <input
                type="url"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder="https://api.servicio.com/health"
                className="w-full px-3 py-2 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Credencial cifrada (opcional)
              </label>
              <input
                type="password"
                value={newSecret}
                onChange={(e) => setNewSecret(e.target.value)}
                placeholder="Token o API Key"
                className="w-full px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>

          <button
            type="submit"
            className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md"
          >
            Guardar integración
          </button>
        </form>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(CATEGORY_LABELS) as Array<'all' | IntegrationCategory>).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                categoryFilter === cat
                  ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
              }`}
            >
              {CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar integración..."
          className="px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 sm:w-56"
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {filteredItems.map((item) => {
          const isGeminiServerKey = item.systemKey === 'google_gemini';
          const health = healthMap[item.systemKey];
          const isOpsOpen = expandedOpsKey === item.systemKey;
          return (
            <section
              key={item.id}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between gap-5"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="font-display text-lg font-semibold">{item.displayName}</h2>
                  <div className="flex items-center gap-3">
                    {health && <StatusIndicator meta={getHealthStatusMeta(health.healthStatus)} />}
                    <span
                      className={`text-xs font-medium ${
                        item.status === 'connected'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : item.status === 'error'
                          ? 'text-red-600 dark:text-red-400'
                          : item.status === 'configured'
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {CONNECTION_STATUS_LABELS[item.status] ?? item.status}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {item.description}
                </p>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {CATEGORY_LABELS[item.category]} · Auth: {item.authMode} ·{' '}
                  {item.hasSecretConfigured && item.maskedSecret
                    ? `Credencial: ${item.maskedSecret}`
                    : 'Sin credencial almacenada'}
                </div>

                {health && (
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
                    <div>
                      <span className="text-slate-400 block">Última recepción</span>
                      <RelativeTime iso={health.lastReceivedAt} timeZone={timeZone} />
                    </div>
                    <div>
                      <span className="text-slate-400 block">Intervalo esperado</span>
                      <span className="font-mono tabular-nums">
                        {health.expectedIntervalMinutes
                          ? `${health.expectedIntervalMinutes} min`
                          : 'Sin definir'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Errores consec.</span>
                      <span
                        className={`font-mono tabular-nums font-medium ${
                          health.consecutiveErrors > 0 ? 'text-rose-600 dark:text-rose-400' : ''
                        }`}
                      >
                        {health.consecutiveErrors}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Endpoint autorizado (HTTPS)
                  </label>
                  <input
                    type="url"
                    disabled={!canManage || isGeminiServerKey}
                    value={urls[item.systemKey] ?? ''}
                    onChange={(e) =>
                      setUrls((prev) => ({ ...prev, [item.systemKey]: e.target.value }))
                    }
                    placeholder="https://api.sistema-externo.com/v1/health"
                    className="w-full px-3 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                  />
                </div>

                {isGeminiServerKey ? (
                  <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400" />
                    <span>
                      Gestionada exclusivamente por <span className="font-mono">GEMINI_API_KEY</span>{' '}
                      en Settings &gt; Secrets del servidor.
                    </span>
                  </div>
                ) : (
                  canManage && (
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Rotar credencial (API Key / Token / Secreto HMAC)
                      </label>
                      <input
                        type="password"
                        value={secrets[item.systemKey] ?? ''}
                        onChange={(e) =>
                          setSecrets((prev) => ({ ...prev, [item.systemKey]: e.target.value }))
                        }
                        placeholder={
                          item.hasSecretConfigured
                            ? 'Dejar vacío para conservar el secreto actual'
                            : 'Introduce credencial autorizada'
                        }
                        className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                  )
                )}

                {item.lastSyncSummary && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {item.lastSyncSummary}
                    {item.lastSyncAt
                      ? ` · ${new Date(item.lastSyncAt).toLocaleString('es-ES')}`
                      : ''}
                  </p>
                )}

                {(item.lastError || health?.lastErrorMessage) && (
                  <p className="text-xs text-red-600 dark:text-red-400 font-mono">
                    Último error: {health?.lastErrorMessage ?? item.lastError}
                  </p>
                )}

                {isOpsOpen && canManage && (
                  <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Intervalo esperado de recepción (minutos, opcional)
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={opsIntervals[item.systemKey] ?? ''}
                        onChange={(e) =>
                          setOpsIntervals((prev) => ({
                            ...prev,
                            [item.systemKey]: e.target.value,
                          }))
                        }
                        placeholder="Ej. 60"
                        className="w-36 px-2.5 py-1 text-xs font-mono tabular-nums rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Configuración JSON no sensible (las credenciales se guardan en Rotar
                        credencial)
                      </label>
                      <textarea
                        rows={4}
                        value={opsConfigs[item.systemKey] ?? '{}'}
                        onChange={(e) =>
                          setOpsConfigs((prev) => ({
                            ...prev,
                            [item.systemKey]: e.target.value,
                          }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === item.systemKey}
                      onClick={() => void handleSaveOpsSettings(item.systemKey)}
                      className="px-3 py-1 text-xs font-medium bg-slate-900 dark:bg-indigo-600 text-white rounded"
                    >
                      Guardar parámetros operativos
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {canManage && !isGeminiServerKey && (
                    <button
                      type="button"
                      disabled={busyKey === item.systemKey}
                      onClick={() => void handleSaveConfig(item.systemKey)}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Guardar</span>
                    </button>
                  )}
                  {canExecute && (
                    <button
                      type="button"
                      disabled={busyKey === item.systemKey}
                      onClick={() => void handleTestSync(item.systemKey)}
                      className="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Probar conexión</span>
                    </button>
                  )}
                  {canManage && health && (
                    <>
                      <button
                        type="button"
                        disabled={busyKey === item.systemKey}
                        onClick={() => void handleToggleActive(item.systemKey, !health.isActive)}
                        className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1"
                      >
                        <Power className="w-3.5 h-3.5" />
                        <span>{health.isActive ? 'Desactivar' : 'Activar'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedOpsKey(isOpsOpen ? null : item.systemKey)
                        }
                        className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1"
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                        <span>Parámetros</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
