import {
  PERMISSIONS,
  type PermissionCode,
  type PermissionDefinition,
  type RoleRecord,
} from '../../src/shared/nexoraTypes.ts';

export const PERMISSION_DEFINITIONS: PermissionDefinition[] = [
  { code: PERMISSIONS.ORG_READ, module: 'org', description: 'Consultar configuración y métricas de la organización' },
  { code: PERMISSIONS.ORG_UPDATE, module: 'org', description: 'Actualizar datos de la organización' },
  { code: PERMISSIONS.ORG_BILLING, module: 'org', description: 'Gestionar plan y límites mensuales de tokens' },
  { code: PERMISSIONS.MEMBERS_READ, module: 'members', description: 'Listar miembros y roles asignados' },
  { code: PERMISSIONS.MEMBERS_INVITE, module: 'members', description: 'Registrar o invitar nuevos miembros' },
  { code: PERMISSIONS.MEMBERS_MANAGE, module: 'members', description: 'Cambiar roles o estado de miembros' },
  { code: PERMISSIONS.ROLES_READ, module: 'rbac', description: 'Ver roles base y personalizados' },
  { code: PERMISSIONS.ROLES_MANAGE, module: 'rbac', description: 'Crear y modificar roles personalizados' },
  { code: PERMISSIONS.DASHBOARD_READ, module: 'dashboard', description: 'Acceder al dashboard operativo' },
  { code: PERMISSIONS.AGENTS_READ, module: 'agents', description: 'Consultar agentes de IA e historial de ejecuciones' },
  { code: PERMISSIONS.AGENTS_EXECUTE, module: 'agents', description: 'Ejecutar agentes de IA y herramientas autorizadas' },
  { code: PERMISSIONS.AGENTS_MANAGE, module: 'agents', description: 'Crear, configurar o desactivar agentes de IA' },
  { code: PERMISSIONS.AGENTS_APPROVE, module: 'agents', description: 'Aprobar o rechazar acciones HITL de agentes' },
  { code: PERMISSIONS.INTEGRATIONS_READ, module: 'integrations', description: 'Ver integraciones (Aeropy, Pizza Smart, AutoClipper, n8n)' },
  { code: PERMISSIONS.INTEGRATIONS_EXECUTE, module: 'integrations', description: 'Probar conectividad y disparar flujos autorizados' },
  { code: PERMISSIONS.INTEGRATIONS_MANAGE, module: 'integrations', description: 'Configurar endpoints, scopes y credenciales' },
  { code: PERMISSIONS.AUDIT_READ, module: 'audit', description: 'Consultar y exportar registros de auditoría' },
  { code: PERMISSIONS.CORE_READ, module: 'core', description: 'Consultar consola, historial y planes de NEXORA Autonomous Core' },
  { code: PERMISSIONS.CORE_EXECUTE, module: 'core', description: 'Enviar solicitudes e inspecciones Nivel 1 al Autonomous Core' },
  { code: PERMISSIONS.CORE_APPROVE, module: 'core', description: 'Aprobar o rechazar planes de ejecución Nivel 2/3 del Autonomous Core' },
  { code: PERMISSIONS.ORDERS_READ, module: 'orders', description: 'Ver pedidos, detalle, duplicados, errores y reportes operativos' },
  { code: PERMISSIONS.ORDERS_RETRY, module: 'orders', description: 'Solicitar reintentos individuales y masivos de pedidos fallidos' },
  { code: PERMISSIONS.ORDERS_RESOLVE, module: 'orders', description: 'Resolver manualmente o descartar pedidos fallidos con nota' },
  { code: PERMISSIONS.ALERTS_READ, module: 'alerts', description: 'Ver bandeja de alertas y reglas de umbral' },
  { code: PERMISSIONS.ALERTS_MANAGE, module: 'alerts', description: 'Tomar, asignar, resolver alertas y editar reglas de alerta' },
];

export const ALL_PERMISSION_CODES: PermissionCode[] = PERMISSION_DEFINITIONS.map((p) => p.code);

export const SYSTEM_BASE_ROLES: RoleRecord[] = [
  {
    id: 'sys-role-owner',
    organizationId: null,
    slug: 'owner',
    name: 'Propietario',
    description: 'Control total de la organización, facturación, roles, pedidos, alertas, agentes e integraciones.',
    isSystem: true,
    rank: 100,
    permissions: [...ALL_PERMISSION_CODES],
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'sys-role-admin',
    organizationId: null,
    slug: 'admin',
    name: 'Administrador',
    description: 'Gestión operativa de miembros, roles personalizados, pedidos, errores, alertas, agentes de IA, integraciones y auditoría.',
    isSystem: true,
    rank: 80,
    permissions: ALL_PERMISSION_CODES.filter((c) => c !== PERMISSIONS.ORG_BILLING),
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'sys-role-member',
    organizationId: null,
    slug: 'member',
    name: 'Operador / Miembro',
    description: 'Uso diario del dashboard, pedidos, reintento/resolución de fallos, atención de alertas, agentes y flujos autorizados.',
    isSystem: true,
    rank: 40,
    permissions: [
      PERMISSIONS.ORG_READ,
      PERMISSIONS.MEMBERS_READ,
      PERMISSIONS.ROLES_READ,
      PERMISSIONS.DASHBOARD_READ,
      PERMISSIONS.AGENTS_READ,
      PERMISSIONS.AGENTS_EXECUTE,
      PERMISSIONS.INTEGRATIONS_READ,
      PERMISSIONS.INTEGRATIONS_EXECUTE,
      PERMISSIONS.CORE_READ,
      PERMISSIONS.CORE_EXECUTE,
      PERMISSIONS.ORDERS_READ,
      PERMISSIONS.ORDERS_RETRY,
      PERMISSIONS.ORDERS_RESOLVE,
      PERMISSIONS.ALERTS_READ,
      PERMISSIONS.ALERTS_MANAGE,
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'sys-role-auditor',
    organizationId: null,
    slug: 'auditor',
    name: 'Auditor',
    description: 'Lectura y exportación de auditoría inmutable, pedidos, línea de tiempo, errores, alertas y reportes sin mutaciones.',
    isSystem: true,
    rank: 25,
    permissions: [
      PERMISSIONS.ORG_READ,
      PERMISSIONS.MEMBERS_READ,
      PERMISSIONS.ROLES_READ,
      PERMISSIONS.DASHBOARD_READ,
      PERMISSIONS.ORDERS_READ,
      PERMISSIONS.ALERTS_READ,
      PERMISSIONS.AUDIT_READ,
      PERMISSIONS.CORE_READ,
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'sys-role-guest',
    organizationId: null,
    slug: 'guest',
    name: 'Invitado',
    description: 'Acceso de solo lectura a dashboard, pedidos, alertas, agentes, Core e información general.',
    isSystem: true,
    rank: 10,
    permissions: [
      PERMISSIONS.ORG_READ,
      PERMISSIONS.DASHBOARD_READ,
      PERMISSIONS.ORDERS_READ,
      PERMISSIONS.ALERTS_READ,
      PERMISSIONS.AGENTS_READ,
      PERMISSIONS.CORE_READ,
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

export class ForbiddenError extends Error {
  statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

export function assertCanAssignRole(
  actorRole: RoleRecord,
  targetRole: RoleRecord,
  targetOrganizationId: string,
  isPlatformAdmin: boolean
): void {
  if (targetRole.organizationId !== null && targetRole.organizationId !== targetOrganizationId) {
    throw new ForbiddenError(
      'Violación de aislamiento multiempresa: el rol seleccionado pertenece a otra organización.'
    );
  }
  if (!isPlatformAdmin && targetRole.rank > actorRole.rank) {
    throw new ForbiddenError(
      `Antiescalación: tu rol (${actorRole.name}) no puede asignar un rol de mayor rango (${targetRole.name}).`
    );
  }
}

export function assertCanManageCustomRolePermissions(
  actorPermissions: Set<PermissionCode>,
  requestedPermissions: PermissionCode[],
  isPlatformAdmin: boolean
): void {
  if (isPlatformAdmin) return;
  for (const perm of requestedPermissions) {
    if (!actorPermissions.has(perm)) {
      throw new ForbiddenError(
        `Antiescalación: no puedes otorgar el permiso "${perm}" porque tu rol no lo posee.`
      );
    }
  }
}
