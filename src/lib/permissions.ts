import type { PermissionCode } from '../shared/nexoraTypes';

export function hasPerm(perms: Set<PermissionCode>, perm: PermissionCode): boolean {
  return perms.has(perm);
}

export function canReadOrders(perms: Set<PermissionCode>): boolean {
  return perms.has('orders:read');
}

export function canRetryOrders(perms: Set<PermissionCode>): boolean {
  return perms.has('orders:retry');
}

export function canResolveOrders(perms: Set<PermissionCode>): boolean {
  return perms.has('orders:resolve');
}

export function canReadAlerts(perms: Set<PermissionCode>): boolean {
  return perms.has('alerts:read');
}

export function canManageAlerts(perms: Set<PermissionCode>): boolean {
  return perms.has('alerts:manage');
}

export function canManageIntegrations(perms: Set<PermissionCode>): boolean {
  return perms.has('integrations:manage');
}

export function canReadAudit(perms: Set<PermissionCode>): boolean {
  return perms.has('audit:read');
}

export function canManageMembers(perms: Set<PermissionCode>): boolean {
  return perms.has('members:manage');
}

export function canUpdateOrg(perms: Set<PermissionCode>): boolean {
  return perms.has('org:update');
}
