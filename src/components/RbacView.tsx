import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Plus, Trash2, UserPlus } from 'lucide-react';
import type {
  OrganizationMemberView,
  PermissionCode,
  PermissionDefinition,
  RoleRecord,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';
import { ConfirmDialog } from './ops/OpsShared';

interface RbacViewProps {
  token: string;
  organizationId: string;
  userPermissions: Set<PermissionCode>;
  onChanged?: () => void;
}

const MEMBER_STATUS_LABELS: Record<string, string> = {
  active: 'Activo',
  suspended: 'Suspendido',
  invited: 'Invitado',
};

export function RbacView({ token, organizationId, userPermissions, onChanged }: RbacViewProps) {
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [permissions, setPermissions] = useState<PermissionDefinition[]>([]);
  const [members, setMembers] = useState<OrganizationMemberView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Nuevo rol personalizado
  const [roleName, setRoleName] = useState('');
  const [roleDesc, setRoleDesc] = useState('');
  const [selectedPerms, setSelectedPerms] = useState<PermissionCode[]>([
    'org:read',
    'dashboard:read',
    'orders:read',
    'alerts:read',
  ]);
  const [savingRole, setSavingRole] = useState(false);

  // Nuevo miembro
  const [memberEmail, setMemberEmail] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberPassword, setMemberPassword] = useState('');
  const [memberRoleId, setMemberRoleId] = useState('sys-role-member');
  const [addingMember, setAddingMember] = useState(false);

  // Remover miembro
  const [removeTarget, setRemoveTarget] = useState<OrganizationMemberView | null>(null);
  const [removing, setRemoving] = useState(false);

  const canManageRoles = userPermissions.has('roles:manage');
  const canInviteMembers = userPermissions.has('members:invite');
  const canManageMembers = userPermissions.has('members:manage');

  async function loadRbac() {
    setLoading(true);
    setError(null);
    try {
      const [rolesRes, permsRes, membersRes] = await Promise.all([
        apiRequest<{ roles: RoleRecord[] }>(`/api/orgs/${organizationId}/roles`, { token }),
        apiRequest<{ permissions: PermissionDefinition[] }>(
          `/api/orgs/${organizationId}/permissions`,
          { token }
        ),
        apiRequest<{ members: OrganizationMemberView[] }>(
          `/api/orgs/${organizationId}/members`,
          { token }
        ),
      ]);
      setRoles(rolesRes.roles);
      setPermissions(permsRes.permissions);
      setMembers(membersRes.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando RBAC');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadRbac();
  }, [token, organizationId]);

  function togglePerm(code: PermissionCode) {
    setSelectedPerms((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  }

  async function handleCreateCustomRole(e: FormEvent) {
    e.preventDefault();
    setSavingRole(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/roles`, {
        method: 'POST',
        token,
        body: {
          name: roleName,
          description: roleDesc,
          permissions: selectedPerms,
        },
      });
      setRoleName('');
      setRoleDesc('');
      setFeedback('Rol personalizado creado y disponible para asignación en esta organización.');
      await loadRbac();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creando rol personalizado');
    } finally {
      setSavingRole(false);
    }
  }

  async function handleAddMember(e: FormEvent) {
    e.preventDefault();
    setAddingMember(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/members`, {
        method: 'POST',
        token,
        body: {
          email: memberEmail,
          fullName: memberName,
          password: memberPassword || undefined,
          roleId: memberRoleId,
        },
      });
      setMemberEmail('');
      setMemberName('');
      setMemberPassword('');
      setFeedback('Miembro registrado en la organización con trazabilidad en auditoría.');
      await loadRbac();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error agregando miembro');
    } finally {
      setAddingMember(false);
    }
  }

  async function handleUpdateMember(
    memberId: string,
    patch: { roleId?: string; status?: 'active' | 'suspended' }
  ) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/members/${memberId}`, {
        method: 'PATCH',
        token,
        body: patch,
      });
      setFeedback('Membresía actualizada correctamente.');
      await loadRbac();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar la membresía');
    }
  }

  async function handleConfirmRemove() {
    if (!removeTarget) return;
    setRemoving(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organizationId}/members/${removeTarget.id}`, {
        method: 'DELETE',
        token,
      });
      setFeedback(`Miembro "${removeTarget.email}" removido de la organización.`);
      setRemoveTarget(null);
      await loadRbac();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo remover al miembro');
      setRemoveTarget(null);
    } finally {
      setRemoving(false);
    }
  }

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">Cargando matriz de roles y miembros...</div>;
  }

  return (
    <div className="space-y-8">
      <section className="border-b border-slate-200 dark:border-slate-800 pb-6">
        <h1 className="font-display text-2xl font-bold tracking-tight">
          Empresas, Usuarios y RBAC
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Administra miembros, roles base (Propietario, Administrador, Operador, Auditor, Solo
          Lectura) y roles personalizados bajo salvaguarda de último administrador activo.
        </p>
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

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
          <h2 className="font-display text-base font-semibold mb-4 flex items-center gap-2">
            <KeyRound className="w-4 h-4" />
            <span>Catálogo de roles ({roles.length})</span>
          </h2>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {roles.map((role) => (
              <div key={role.id} className="py-3.5 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm">{role.name}</span>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {role.isSystem ? 'Rol base' : 'Personalizado'} · rango {role.rank} ·{' '}
                    {role.permissions.length} permisos
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">{role.description}</p>
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                  {role.permissions.join(' · ')}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
          <h2 className="font-display text-base font-semibold mb-4 flex items-center gap-2">
            <Plus className="w-4 h-4" />
            <span>Crear rol personalizado de organización</span>
          </h2>
          {!canManageRoles ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Tu rol actual no incluye el permiso <span className="font-mono">roles:manage</span>.
            </p>
          ) : (
            <form onSubmit={handleCreateCustomRole} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Nombre del rol
                </label>
                <input
                  type="text"
                  required
                  value={roleName}
                  onChange={(e) => setRoleName(e.target.value)}
                  placeholder="Ej. Auditor Operativo Pedidos"
                  className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Descripción funcional
                </label>
                <input
                  type="text"
                  required
                  value={roleDesc}
                  onChange={(e) => setRoleDesc(e.target.value)}
                  placeholder="Alcance operativo permitido dentro del tenant"
                  className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              <div>
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2 tabular-nums">
                  Permisos asignados ({selectedPerms.length})
                </p>
                <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-200 dark:divide-slate-800">
                  {permissions.map((perm) => (
                    <label
                      key={perm.code}
                      className="flex items-start gap-2.5 p-2.5 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <input
                        type="checkbox"
                        checked={selectedPerms.includes(perm.code)}
                        onChange={() => togglePerm(perm.code)}
                        className="mt-0.5"
                      />
                      <div>
                        <div className="font-mono font-medium">{perm.code}</div>
                        <div className="text-slate-500 dark:text-slate-400">{perm.description}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                disabled={savingRole || selectedPerms.length === 0}
                className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-md transition-colors"
              >
                {savingRole ? 'Guardando...' : 'Guardar rol personalizado'}
              </button>
            </form>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <UserPlus className="w-4 h-4" />
            <span>Miembros de la organización ({members.length})</span>
          </h2>
        </div>

        {canInviteMembers && (
          <form
            onSubmit={handleAddMember}
            className="p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Nombre completo
              </label>
              <input
                type="text"
                required
                value={memberName}
                onChange={(e) => setMemberName(e.target.value)}
                placeholder="Ana Pérez"
                className="w-full px-3 py-1.5 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Correo
              </label>
              <input
                type="email"
                required
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                placeholder="ana@empresa.com"
                className="w-full px-3 py-1.5 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Contraseña inicial (usuario nuevo)
              </label>
              <input
                type="password"
                value={memberPassword}
                onChange={(e) => setMemberPassword(e.target.value)}
                placeholder="Mín. 8 caracteres"
                className="w-full px-3 py-1.5 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Rol asignado
              </label>
              <select
                value={memberRoleId}
                onChange={(e) => setMemberRoleId(e.target.value)}
                className="w-full px-3 py-1.5 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.isSystem ? 'Base' : 'Personalizado'})
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={addingMember}
              className="px-4 py-1.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors whitespace-nowrap"
            >
              {addingMember ? 'Agregando...' : 'Agregar miembro'}
            </button>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                <th className="py-3 px-5 font-medium">Usuario</th>
                <th className="py-3 px-5 font-medium">Rol asignado</th>
                <th className="py-3 px-5 font-medium">Estado</th>
                <th className="py-3 px-5 font-medium text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {members.map((m) => (
                <tr key={m.id}>
                  <td className="py-3 px-5">
                    <div className="font-medium">{m.fullName}</div>
                    <div className="text-xs text-slate-500">{m.email}</div>
                  </td>
                  <td className="py-3 px-5">
                    {canManageMembers ? (
                      <select
                        value={m.roleId}
                        onChange={(e) => void handleUpdateMember(m.id, { roleId: e.target.value })}
                        className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        {roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-xs">{m.roleName}</span>
                    )}
                  </td>
                  <td className="py-3 px-5 text-xs font-medium">
                    <span
                      className={
                        m.status === 'active'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }
                    >
                      {MEMBER_STATUS_LABELS[m.status] ?? m.status}
                    </span>
                  </td>
                  <td className="py-3 px-5 text-right whitespace-nowrap space-x-2">
                    {canManageMembers && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void handleUpdateMember(m.id, {
                              status: m.status === 'active' ? 'suspended' : 'active',
                            })
                          }
                          className="px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          {m.status === 'active' ? 'Suspender' : 'Reactivar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRemoveTarget(m)}
                          className="px-2.5 py-1 text-xs border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-400 rounded hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Remover</span>
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="Remover miembro de la organización"
        description={
          removeTarget
            ? `Se revocará inmediatamente el acceso de ${removeTarget.fullName} (${removeTarget.email}) a esta organización. El último administrador activo está protegido contra eliminación.`
            : ''
        }
        confirmLabel="Remover miembro"
        danger
        loading={removing}
        onConfirm={() => void handleConfirmRemove()}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}
