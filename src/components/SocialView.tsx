import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Plus, RefreshCw, Save, Share2, ShieldAlert } from 'lucide-react';
import type {
  IntegrationConnectionView,
  N8nWorkflowRecord,
  PermissionCode,
  SocialAccountView,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';

interface SocialViewProps {
  token: string;
  organizationId: string;
  userPermissions: Set<PermissionCode>;
}

export function SocialView({ token, organizationId, userPermissions }: SocialViewProps) {
  const [accounts, setAccounts] = useState<SocialAccountView[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationConnectionView[]>([]);
  const [workflows, setWorkflows] = useState<N8nWorkflowRecord[]>([]);
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        accountHandle: string;
        oauthClientId: string;
        oauthAccessToken: string;
        linkedIntegrationKey: string;
        linkedN8nWorkflowId: string;
        automationEnabled: boolean;
        approvalRequired: boolean;
      }
    >
  >({});

  // Nueva plataforma
  const [showAdd, setShowAdd] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newName, setNewName] = useState('');
  const [newAuthUrl, setNewAuthUrl] = useState('');
  const [newNote, setNewNote] = useState('');

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canManage = userPermissions.has('integrations:manage');
  const canExecute = userPermissions.has('integrations:execute');

  async function loadSocialData() {
    setLoading(true);
    setError(null);
    try {
      const [socRes, intRes, wfRes] = await Promise.all([
        apiRequest<{ accounts: SocialAccountView[] }>(`/api/orgs/${organizationId}/social`, { token }),
        apiRequest<{ integrations: IntegrationConnectionView[] }>(
          `/api/orgs/${organizationId}/integrations`,
          { token }
        ),
        apiRequest<{ workflows: N8nWorkflowRecord[] }>(`/api/orgs/${organizationId}/n8n/workflows`, {
          token,
        }),
      ]);
      setAccounts(socRes.accounts);
      setIntegrations(intRes.integrations);
      setWorkflows(wfRes.workflows);

      const map: typeof drafts = {};
      for (const acc of socRes.accounts) {
        map[acc.id] = {
          accountHandle: acc.accountHandle,
          oauthClientId: acc.oauthClientId,
          oauthAccessToken: '',
          linkedIntegrationKey: acc.linkedIntegrationKey ?? '',
          linkedN8nWorkflowId: acc.linkedN8nWorkflowId ?? '',
          automationEnabled: acc.automationEnabled,
          approvalRequired: acc.approvalRequired,
        };
      }
      setDrafts(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando redes sociales');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSocialData();
  }, [token, organizationId]);

  async function handleSaveAccount(accountId: string) {
    const d = drafts[accountId];
    if (!d) return;
    setBusyId(accountId);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/social/${accountId}`, {
        method: 'PUT',
        token,
        body: {
          accountHandle: d.accountHandle,
          oauthClientId: d.oauthClientId,
          oauthAccessToken: d.oauthAccessToken.trim() ? d.oauthAccessToken : undefined,
          linkedIntegrationKey: d.linkedIntegrationKey || null,
          linkedN8nWorkflowId: d.linkedN8nWorkflowId || null,
          automationEnabled: d.automationEnabled,
          approvalRequired: d.approvalRequired,
        },
      });
      setFeedback('Configuración OAuth2 y reglas HITL guardadas sin almacenar contraseñas.');
      await loadSocialData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando plataforma social');
    } finally {
      setBusyId(null);
    }
  }

  async function handleCheckAccount(accountId: string) {
    setBusyId(accountId);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ account: SocialAccountView }>(
        `/api/orgs/${organizationId}/social/${accountId}/test`,
        { method: 'POST', token }
      );
      setFeedback(
        res.account.lastError
          ? `${res.account.displayName}: ${res.account.lastError}`
          : `${res.account.displayName}: credenciales OAuth2 cifradas verificadas en estado ${res.account.status}.`
      );
      await loadSocialData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error verificando cuenta social');
    } finally {
      setBusyId(null);
    }
  }

  async function handleAddPlatform(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/social`, {
        method: 'POST',
        token,
        body: {
          platformKey: newKey.trim().toLowerCase(),
          displayName: newName.trim(),
          oauthAuthorizeUrl: newAuthUrl.trim() || undefined,
          providerLimitationNote: newNote.trim() || undefined,
        },
      });
      setNewKey('');
      setNewName('');
      setNewAuthUrl('');
      setNewNote('');
      setShowAdd(false);
      setFeedback('Nueva plataforma social agregada bajo arquitectura OAuth2.');
      await loadSocialData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error agregando plataforma social');
    }
  }

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">Cargando módulo de redes sociales...</div>;
  }

  return (
    <div className="space-y-8">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">
            Redes Sociales y Publicación OAuth2
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Conexión oficial por tokens OAuth2 cifrados, asociación con AutoClipper / n8n y compuerta
            de aprobación HITL. NEXORA nunca almacena contraseñas de cuentas sociales.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showAdd ? 'Cerrar' : 'Agregar plataforma'}</span>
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

      {showAdd && canManage && (
        <form
          onSubmit={handleAddPlatform}
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <h2 className="font-display text-base font-semibold">Registrar nueva plataforma social</h2>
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
                placeholder="threads"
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
                placeholder="Threads"
                className="w-full px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Endpoint OAuth2 Authorize (HTTPS)
              </label>
              <input
                type="url"
                value={newAuthUrl}
                onChange={(e) => setNewAuthUrl(e.target.value)}
                placeholder="https://threads.net/oauth/authorize"
                className="w-full px-3 py-2 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Nota sobre permisos / limitaciones de API del proveedor
            </label>
            <input
              type="text"
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              placeholder="Ej. Requiere scopes threads_basic y threads_content_publish aprobados"
              className="w-full px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md"
          >
            Guardar plataforma
          </button>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {accounts.map((acc) => {
          const d = drafts[acc.id];
          if (!d) return null;
          return (
            <section
              key={acc.id}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-semibold flex items-center gap-2">
                    <Share2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>{acc.displayName}</span>
                  </h2>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                    OAuth2 · Scopes: {acc.scopes.join(', ')}
                    {acc.hasOauthTokenConfigured && acc.maskedOauthToken
                      ? ` · Token: ${acc.maskedOauthToken}`
                      : ' · Sin token OAuth2'}
                  </p>
                </div>
                <span
                  className={`text-xs font-medium ${
                    acc.status === 'connected'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : acc.status === 'configured'
                      ? 'text-blue-600 dark:text-blue-400'
                      : acc.status === 'error'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {acc.status === 'pending' ? 'No conectado' : acc.status}
                </span>
              </div>

              <div className="p-3 rounded-md bg-slate-50 dark:bg-slate-950 text-xs text-slate-600 dark:text-slate-400 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                <span>{acc.providerLimitationNote}</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Cuenta / Handle
                  </label>
                  <input
                    type="text"
                    disabled={!canManage}
                    value={d.accountHandle}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [acc.id]: { ...d, accountHandle: e.target.value },
                      }))
                    }
                    placeholder="@empresa_oficial"
                    className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    OAuth2 Client ID
                  </label>
                  <input
                    type="text"
                    disabled={!canManage}
                    value={d.oauthClientId}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [acc.id]: { ...d, oauthClientId: e.target.value },
                      }))
                    }
                    placeholder="client_id oficial de la app"
                    className="w-full px-3 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
              </div>

              {canManage && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Token OAuth2 (Bearer — nunca ingreses contraseña)
                  </label>
                  <input
                    type="password"
                    value={d.oauthAccessToken}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [acc.id]: { ...d, oauthAccessToken: e.target.value },
                      }))
                    }
                    placeholder={
                      acc.hasOauthTokenConfigured
                        ? 'Dejar vacío para conservar el token cifrado'
                        : 'Pegar token OAuth2 autorizado'
                    }
                    className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Integración asociada
                  </label>
                  <select
                    disabled={!canManage}
                    value={d.linkedIntegrationKey}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [acc.id]: { ...d, linkedIntegrationKey: e.target.value },
                      }))
                    }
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
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Workflow n8n asociado
                  </label>
                  <select
                    disabled={!canManage}
                    value={d.linkedN8nWorkflowId}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [acc.id]: { ...d, linkedN8nWorkflowId: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">Sin workflow</option>
                    {workflows.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={d.automationEnabled}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [acc.id]: { ...d, automationEnabled: e.target.checked },
                      }))
                    }
                  />
                  <span>Habilitar automatización</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer font-medium">
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={d.approvalRequired}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [acc.id]: { ...d, approvalRequired: e.target.checked },
                      }))
                    }
                  />
                  <span>Exigir aprobación humana previa (HITL)</span>
                </label>
              </div>

              {acc.lastError && (
                <p className="text-xs text-amber-700 dark:text-amber-300">{acc.lastError}</p>
              )}

              <div className="flex items-center gap-2 pt-1">
                {canManage && (
                  <button
                    type="button"
                    disabled={busyId === acc.id}
                    onClick={() => handleSaveAccount(acc.id)}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Guardar OAuth2</span>
                  </button>
                )}
                {canExecute && (
                  <button
                    type="button"
                    disabled={busyId === acc.id}
                    onClick={() => handleCheckAccount(acc.id)}
                    className="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded flex items-center gap-1.5"
                  >
                    {acc.hasOauthTokenConfigured ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>Verificar estado</span>
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
