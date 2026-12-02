-- ============================================================================
-- NEXORA: Seed Idempotente Fase 2 — Permisos de Autonomous Core
-- ============================================================================

INSERT INTO public.permissions (code, module, description) VALUES
  ('core:read', 'core', 'Consultar consola, historial y planes de NEXORA Autonomous Core'),
  ('core:execute', 'core', 'Enviar solicitudes e inspecciones Nivel 1 al Autonomous Core'),
  ('core:approve', 'core', 'Aprobar o rechazar planes de ejecución Nivel 2/3 del Autonomous Core')
ON CONFLICT (code) DO NOTHING;

-- owner recibe todos los permisos
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('core:read', 'core:execute', 'core:approve')
WHERE r.organization_id IS NULL AND r.slug = 'owner'
ON CONFLICT DO NOTHING;

-- admin recibe core:read, core:execute, core:approve
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('core:read', 'core:execute', 'core:approve')
WHERE r.organization_id IS NULL AND r.slug = 'admin'
ON CONFLICT DO NOTHING;

-- member recibe core:read, core:execute
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('core:read', 'core:execute')
WHERE r.organization_id IS NULL AND r.slug = 'member'
ON CONFLICT DO NOTHING;

-- guest recibe core:read
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('core:read')
WHERE r.organization_id IS NULL AND r.slug = 'guest'
ON CONFLICT DO NOTHING;
