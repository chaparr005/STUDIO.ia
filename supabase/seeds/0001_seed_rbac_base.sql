-- ============================================================================
-- NEXORA: Seed Idempotente de Permisos y Roles Base (Sin borrar datos previos)
-- ============================================================================

INSERT INTO public.permissions (code, module, description) VALUES
  ('org:read', 'org', 'Consultar configuración y métricas generales de la organización'),
  ('org:update', 'org', 'Actualizar configuración general de la organización'),
  ('org:billing', 'org', 'Gestionar plan y límites de consumo'),
  ('members:read', 'members', 'Listar miembros de la organización'),
  ('members:invite', 'members', 'Invitar o registrar nuevos miembros'),
  ('members:manage', 'members', 'Cambiar roles o suspender miembros'),
  ('roles:read', 'rbac', 'Consultar roles base y personalizados'),
  ('roles:manage', 'rbac', 'Crear y editar roles personalizados'),
  ('dashboard:read', 'dashboard', 'Visualizar dashboard operativo'),
  ('agents:read', 'agents', 'Consultar agentes de IA y ejecuciones'),
  ('agents:execute', 'agents', 'Ejecutar agentes de IA y consultar herramientas autorizadas'),
  ('agents:manage', 'agents', 'Crear, configurar o desactivar agentes de IA'),
  ('agents:approve', 'agents', 'Aprobar o rechazar acciones sensibles HITL de agentes'),
  ('integrations:read', 'integrations', 'Consultar estado de Aeropy, Pizza Smart, AutoClipper y n8n'),
  ('integrations:execute', 'integrations', 'Disparar sincronizaciones y flujos autorizados'),
  ('integrations:manage', 'integrations', 'Configurar endpoints y credenciales de integraciones'),
  ('audit:read', 'audit', 'Consultar y exportar registros de auditoría de la organización')
ON CONFLICT (code) DO NOTHING;

-- Roles base del sistema (organization_id IS NULL)
INSERT INTO public.roles (organization_id, slug, name, description, is_system, rank)
VALUES
  (NULL, 'owner', 'Propietario', 'Control total de la organización, facturación, roles y secretos.', true, 100),
  (NULL, 'admin', 'Administrador', 'Gestión operativa de miembros, roles personalizados, agentes e integraciones.', true, 80),
  (NULL, 'member', 'Miembro', 'Uso diario del dashboard, ejecución de agentes y flujos autorizados.', true, 40),
  (NULL, 'guest', 'Invitado', 'Acceso de solo lectura a dashboard, agentes e integraciones permitidas.', true, 10)
ON CONFLICT DO NOTHING;

-- Asignación de permisos para owner (todos)
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.organization_id IS NULL AND r.slug = 'owner'
ON CONFLICT DO NOTHING;

-- Asignación para admin (todos excepto org:billing)
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code <> 'org:billing'
WHERE r.organization_id IS NULL AND r.slug = 'admin'
ON CONFLICT DO NOTHING;

-- Asignación para member
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN (
  'org:read', 'members:read', 'roles:read', 'dashboard:read',
  'agents:read', 'agents:execute', 'integrations:read', 'integrations:execute'
)
WHERE r.organization_id IS NULL AND r.slug = 'member'
ON CONFLICT DO NOTHING;

-- Asignación para guest
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('org:read', 'dashboard:read', 'agents:read')
WHERE r.organization_id IS NULL AND r.slug = 'guest'
ON CONFLICT DO NOTHING;
