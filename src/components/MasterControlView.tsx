import { useEffect, useState, type FormEvent } from 'react';
import { Activity, Building2, Plus, ShieldAlert } from 'lucide-react';
import type {
  AuditLogRecord,
  OrganizationRecord,
  OrgPlan,
  OrgStatus,
  PlatformOverviewRow,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';
import { formatNumber } from '../lib/format';
import { NoteDialog, RelativeTime } from './ops/OpsShared';

interface MasterOrgItem extends OrganizationRecord {
  membersCount: number;
  agentsCount: number;
  connectedIntegrationsCount: number;
}

interface MasterControlViewProps {
  token: string;
  onOrganizationsChanged: () => void;
  onSelectOrganization: (orgId: string) => void;
}

const TIMEZONES = [
  'UTC',
  'America/Mexico_City',
  'America/Bogota',
  'America/Lima',
  'America/Santiago',
  'America/Argentina/Buenos_Aires',
  'America/New_York',
  'Europe/Madrid',
];

export function MasterControlView({
  token,
  onOrganizationsChanged,
  onSelectOrganization,
}: MasterControlViewProps) {
  const [orgs, setOrgs] = useState<MasterOrgItem[]>([]);
  const [overview, setOverview] = useState<PlatformOverviewRow[]>([]);
  const [globalLogs, setGlobalLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newPlan, setNewPlan] = useState<OrgPlan>('growth');
  const [newTimezone, setNewTimezone] = useState('UTC');
  const [newIsTest, setNewIsTest] = useState(false);
  const [creating, setCreating] = useState(false);

  const [statusModalTarget, setStatusModalTarget] = useState<{
    org: MasterOrgItem;
    nextStatus: OrgStatus;
  } | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);

  async function loadMasterData() {
    setLoading(true);
    setError(null);
    try {
      const [orgsRes, overviewRes, auditRes] = await Promise.all([
        apiRequest<{ organizations: MasterOrgItem[] }>('/api/master/organizations', { token }),
        apiRequest<{ overview: PlatformOverviewRow[] }>('/api/master/platform-overview', {
          token,
        }),
        apiRequest<{ logs: AuditLogRecord[] }>('/api/master/audit', { token }),
      ]);
      setOrgs(orgsRes.organizations);
      setOverview(overviewRes.overview);
      setGlobalLogs(auditRes.logs.slice(0, 20));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando Master Control');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadMasterData();
  }, [token]);

  async function handleCreateOrg(e: FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/master/organizations', {
        method: 'POST',
        token,
        body: {
          name: newName,
          plan: newPlan,
          timezone: newTimezone,
          isTest: newIsTest,
        },
      });
      setNewName('');
      setNewIsTest(false);
      setFeedback('Nueva organización creada y aislada por RLS.');
      await loadMasterData();
      onOrganizationsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la organización');
    } finally {
      setCreating(false);
    }
  }

  async function handleConfirmStatusChange(reason: string) {
    if (!statusModalTarget) return;
    setUpdatingStatus(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/master/organizations/${statusModalTarget.org.id}`, {
        method: 'PATCH',
        token,
        body: { status: statusModalTarget.nextStatus, reason },
      });
      setFeedback(
        `Organización "${statusModalTarget.org.name}" actualizada a ${
          statusModalTarget.nextStatus === 'active' ? 'Activa' : 'Suspendida'
        }.`
      );
      setStatusModalTarget(null);
      await loadMasterData();
      onOrganizationsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando organización');
    } finally {
      setUpdatingStatus(false);
    }
  }

  async function handleUpdatePlan(org: MasterOrgItem, nextPlan: OrgPlan) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/master/organizations/${org.id}`, {
        method: 'PATCH',
        token,
        body: {
          plan: nextPlan,
          reason: `Ajuste de plan comercial a ${nextPlan} desde Master Control`,
        },
      });
      setFeedback(`Plan de "${org.name}" actualizado a ${nextPlan}.`);
      await loadMasterData();
      onOrganizationsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando plan');
    }
  }

  return (
    <div className="space-y-8">
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <p className="text-xs text-blue-600 dark:text-blue-400 font-medium">
            Plano Global · Acceso exclusivo platform_super_admin
          </p>
          <h1 className="font-display text-2xl font-bold tracking-tight mt-1">
            NEXORA Master Control
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Gobierno multiempresa, cuotas de tokens, salud agregada sin payloads de clientes y
            auditoría transversal.
          </p>
        </div>
      </section>

      {error && (
        <div className="p-4 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {feedback && (
        <div className="p-4 rounded-md border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-sm text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
        <h2 className="font-display text-base font-semibold mb-4 flex items-center gap-2">
          <Plus className="w-4 h-4" />
          <span>Registrar nueva organización</span>
        </h2>
        <form onSubmit={handleCreateOrg} className="grid grid-cols-1 md:grid-cols-6 gap-4 items-end">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Nombre comercial de la empresa
            </label>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Ej. Logística Norte S.A."
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Plan
            </label>
            <select
              value={newPlan}
              onChange={(e) => setNewPlan(e.target.value as OrgPlan)}
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="starter">Starter (500k)</option>
              <option value="growth">Growth (2.5M)</option>
              <option value="enterprise">Enterprise (10M)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Zona horaria IANA
            </label>
            <select
              value={newTimezone}
              onChange={(e) => setNewTimezone(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 pb-2 cursor-pointer">
            <input
              type="checkbox"
              checked={newIsTest}
              onChange={(e) => setNewIsTest(e.target.checked)}
            />
            <span>Tenant de prueba</span>
          </label>
          <button
            type="submit"
            disabled={creating}
            className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {creating ? 'Creando...' : 'Crear organización'}
          </button>
        </form>
      </section>

      {/* Vista agregada Platform Overview (sin payloads de tenants) */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <Activity className="w-4 h-4" />
              <span>Pulso operativo por organización (últimas 24h)</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Conteos agregados sin exposición de payloads ni contenido de pedidos individuales.
            </p>
          </div>
        </div>
        {loading ? (
          <div className="p-8 text-sm text-slate-500">Cargando métricas agregadas...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2.5 px-4 font-medium">Organización</th>
                  <th className="py-2.5 px-4 font-medium">Estado</th>
                  <th className="py-2.5 px-4 font-medium">Zona horaria</th>
                  <th className="py-2.5 px-4 font-medium text-right">Miembros</th>
                  <th className="py-2.5 px-4 font-medium text-right">Pedidos 24h</th>
                  <th className="py-2.5 px-4 font-medium text-right">Fallos abiertos</th>
                  <th className="py-2.5 px-4 font-medium text-right">Alertas abiertas</th>
                  <th className="py-2.5 px-4 font-medium text-right">Último pedido</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {overview.map((row) => (
                  <tr key={row.organizationId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {row.name}
                      </span>
                      {row.isTest && (
                        <span className="ml-2 font-mono text-[10px] text-amber-600 dark:text-amber-400">
                          [PRUEBA]
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-medium">
                      <span
                        className={
                          row.isActive
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }
                      >
                        {row.isActive ? 'Activa' : 'Suspendida'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">{row.timezone}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {formatNumber(row.activeMembers)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {formatNumber(row.orders24h)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      <span className={row.openFailures > 0 ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}>
                        {formatNumber(row.openFailures)}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      <span className={row.openAlerts > 0 ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}>
                        {formatNumber(row.openAlerts)}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <RelativeTime iso={row.lastOrderAt} timeZone={row.timezone} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <Building2 className="w-4 h-4" />
            <span>Directorio multiempresa ({orgs.length})</span>
          </h2>
        </div>

        {loading ? (
          <div className="p-8 text-sm text-slate-500">Cargando organizaciones...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-medium">Organización</th>
                  <th className="py-3 px-4 font-medium">Plan</th>
                  <th className="py-3 px-4 font-medium">Estado</th>
                  <th className="py-3 px-4 font-medium text-right">Miembros</th>
                  <th className="py-3 px-4 font-medium text-right">Agentes</th>
                  <th className="py-3 px-4 font-medium text-right">Tokens Mes</th>
                  <th className="py-3 px-4 font-medium text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {orgs.map((org) => (
                  <tr key={org.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <div className="font-medium">
                        {org.name}
                        {org.isTest && (
                          <span className="ml-2 font-mono text-[10px] text-amber-600 dark:text-amber-400">
                            [PRUEBA]
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-xs text-slate-500">
                        {org.slug} · {org.timezone ?? 'UTC'}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <select
                        value={org.plan}
                        onChange={(e) => void handleUpdatePlan(org, e.target.value as OrgPlan)}
                        className="px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="starter">starter</option>
                        <option value="growth">growth</option>
                        <option value="enterprise">enterprise</option>
                      </select>
                    </td>
                    <td className="py-3 px-4 text-xs font-medium">
                      <span
                        className={
                          org.status === 'active'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }
                      >
                        {org.status === 'active' ? 'Activa' : 'Suspendida'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{org.membersCount}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{org.agentsCount}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {org.tokensUsedThisMonth.toLocaleString('es-ES')}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => onSelectOrganization(org.id)}
                        className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        Abrir tenant
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setStatusModalTarget({
                            org,
                            nextStatus: org.status === 'active' ? 'suspended' : 'active',
                          })
                        }
                        className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        {org.status === 'active' ? 'Suspender' : 'Reactivar'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4" />
          <h2 className="font-display text-base font-semibold">
            Auditoría global transversal (últimos 20 eventos)
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2.5 px-4 font-medium">Fecha</th>
                <th className="py-2.5 px-4 font-medium">Organización</th>
                <th className="py-2.5 px-4 font-medium">Actor</th>
                <th className="py-2.5 px-4 font-medium">Acción</th>
                <th className="py-2.5 px-4 font-medium">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {globalLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">
                    {new Date(log.occurredAt).toLocaleString('es-ES')}
                  </td>
                  <td className="py-2.5 px-4">{log.organizationName ?? 'Plataforma Global'}</td>
                  <td className="py-2.5 px-4">{log.actorLabel}</td>
                  <td className="py-2.5 px-4 font-mono">{log.action}</td>
                  <td className="py-2.5 px-4 font-medium">{log.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <NoteDialog
        open={Boolean(statusModalTarget)}
        title={
          statusModalTarget?.nextStatus === 'suspended'
            ? `Suspender "${statusModalTarget.org.name}"`
            : `Reactivar "${statusModalTarget?.org.name}"`
        }
        description={
          statusModalTarget?.nextStatus === 'suspended'
            ? 'Al suspender la organización se bloqueará inmediatamente toda nueva ingestión de pedidos. Quedará auditado como ORG_SUSPENDED.'
            : 'Se restablecerá la operación e ingestión normal del tenant. Quedará auditado como ORG_REACTIVATED.'
        }
        confirmLabel={
          statusModalTarget?.nextStatus === 'suspended'
            ? 'Confirmar suspensión'
            : 'Confirmar reactivación'
        }
        danger={statusModalTarget?.nextStatus === 'suspended'}
        loading={updatingStatus}
        onConfirm={(note) => void handleConfirmStatusChange(note)}
        onCancel={() => setStatusModalTarget(null)}
      />
    </div>
  );
}
