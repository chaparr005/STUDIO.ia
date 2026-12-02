-- ============================================================================
-- NEXORA: Migración Aditiva Core — Multiempresa, RBAC, RLS, Agentes IA,
-- Integraciones Progresivas y Auditoría Inmutable
-- Regla: 100% aditiva (sin DROP ni TRUNCATE para preservar datos existentes)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Organizaciones (Tenants)
CREATE TABLE IF NOT EXISTS public.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  plan text NOT NULL DEFAULT 'starter' CHECK (plan IN ('starter', 'growth', 'enterprise')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  monthly_token_limit bigint NOT NULL DEFAULT 500000,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Administradores de Plataforma (NEXORA MASTER CONTROL)
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Catálogo Inmutable de Permisos
CREATE TABLE IF NOT EXISTS public.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE NOT NULL,
  module text NOT NULL,
  description text NOT NULL
);

-- 4. Roles Base (organization_id IS NULL) y Personalizados por Organización
CREATE TABLE IF NOT EXISTS public.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text,
  is_system boolean NOT NULL DEFAULT false,
  rank integer NOT NULL DEFAULT 10,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_system_slug
  ON public.roles (slug) WHERE organization_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_org_slug
  ON public.roles (organization_id, slug) WHERE organization_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.role_permissions (
  role_id uuid NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

-- 5. Membresías por Organización
CREATE TABLE IF NOT EXISTS public.organization_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES public.roles(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_org_members_org_user
  ON public.organization_members (organization_id, user_id, status);

-- Trigger de coherencia de tenant: impide asignar rol personalizado de otra organización
CREATE OR REPLACE FUNCTION public.enforce_member_role_tenant()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_role_org_id uuid;
BEGIN
  SELECT organization_id INTO v_role_org_id FROM public.roles WHERE id = NEW.role_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rol inexistente: %', NEW.role_id;
  END IF;
  IF v_role_org_id IS NOT NULL AND v_role_org_id <> NEW.organization_id THEN
    RAISE EXCEPTION 'Violación de aislamiento multiempresa: el rol % pertenece a otra organización', NEW.role_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_member_role_tenant ON public.organization_members;
CREATE TRIGGER trg_enforce_member_role_tenant
  BEFORE INSERT OR UPDATE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_member_role_tenant();

-- 6. Funciones Helper RLS (SECURITY DEFINER + STABLE + search_path fijo)
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.platform_admins
    WHERE user_id = auth.uid() AND is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_org_member(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_members
    WHERE organization_id = p_org_id
      AND user_id = auth.uid()
      AND status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.has_org_permission(p_org_id uuid, p_perm_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members om
    JOIN public.roles r ON r.id = om.role_id
    JOIN public.role_permissions rp ON rp.role_id = r.id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE om.organization_id = p_org_id
      AND om.user_id = auth.uid()
      AND om.status = 'active'
      AND (r.organization_id IS NULL OR r.organization_id = p_org_id)
      AND p.code = p_perm_code
  );
$$;

-- 7. Agentes de IA, Ejecuciones y Aprobaciones Human-in-the-Loop (HITL)
CREATE TABLE IF NOT EXISTS public.ai_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  agent_type text NOT NULL CHECK (agent_type IN ('conversational', 'operational', 'event_driven', 'hitl_supervised')),
  provider text NOT NULL DEFAULT 'gemini',
  model text NOT NULL DEFAULT 'gemini-4-hydrogen',
  system_prompt text NOT NULL,
  allowed_tools text[] NOT NULL DEFAULT ARRAY[]::text[],
  n8n_workflow_path text,
  requires_approval boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_agents_org ON public.ai_agents (organization_id);

CREATE TABLE IF NOT EXISTS public.agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES public.ai_agents(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES auth.users(id),
  trace_id uuid NOT NULL DEFAULT gen_random_uuid(),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  input_prompt text NOT NULL,
  output_text text,
  tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb,
  tokens_used integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_org_created ON public.agent_runs (organization_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.agent_action_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES public.agent_runs(id) ON DELETE CASCADE,
  requested_action text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid REFERENCES auth.users(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 8. Integraciones Progresivas (Aeropy, Pizza Smart, AutoClipper, n8n)
CREATE TABLE IF NOT EXISTS public.integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  system_key text NOT NULL CHECK (system_key IN ('aeropy', 'pizza_smart', 'autoclipper', 'n8n')),
  display_name text NOT NULL,
  base_url text,
  auth_mode text NOT NULL DEFAULT 'api_key' CHECK (auth_mode IN ('api_key', 'hmac', 'oauth2_bearer')),
  scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'configured' CHECK (status IN ('disconnected', 'configured', 'connected', 'error')),
  last_sync_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, system_key)
);

-- 9. Auditoría Inmutable (Append-Only)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  organization_id uuid REFERENCES public.organizations(id) ON DELETE RESTRICT,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'agent', 'api_client', 'system', 'platform_admin')),
  actor_id text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  status text NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'denied', 'failure')),
  trace_id uuid NOT NULL DEFAULT gen_random_uuid(),
  before_state jsonb,
  after_state jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (id, occurred_at)
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_time ON public.audit_logs (organization_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_trace ON public.audit_logs (trace_id);

-- 10. Políticas RLS en Todas las Tablas
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_action_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Organizaciones
DROP POLICY IF EXISTS "org_select" ON public.organizations;
CREATE POLICY "org_select" ON public.organizations
  FOR SELECT USING (public.is_org_member(id) OR public.is_platform_admin());

DROP POLICY IF EXISTS "org_update" ON public.organizations;
CREATE POLICY "org_update" ON public.organizations
  FOR UPDATE USING (public.has_org_permission(id, 'org:update') OR public.is_platform_admin())
  WITH CHECK (public.has_org_permission(id, 'org:update') OR public.is_platform_admin());

-- Permisos (lectura autenticada)
DROP POLICY IF EXISTS "permissions_select" ON public.permissions;
CREATE POLICY "permissions_select" ON public.permissions
  FOR SELECT USING (auth.uid() IS NOT NULL);

-- Roles (plantillas globales + roles personalizados del tenant)
DROP POLICY IF EXISTS "roles_select" ON public.roles;
CREATE POLICY "roles_select" ON public.roles
  FOR SELECT USING (organization_id IS NULL OR public.is_org_member(organization_id) OR public.is_platform_admin());

DROP POLICY IF EXISTS "roles_manage_custom" ON public.roles;
CREATE POLICY "roles_manage_custom" ON public.roles
  FOR ALL USING (
    organization_id IS NOT NULL
    AND is_system = false
    AND public.has_org_permission(organization_id, 'roles:manage')
  )
  WITH CHECK (
    organization_id IS NOT NULL
    AND is_system = false
    AND public.has_org_permission(organization_id, 'roles:manage')
  );

-- Miembros
DROP POLICY IF EXISTS "members_select" ON public.organization_members;
CREATE POLICY "members_select" ON public.organization_members
  FOR SELECT USING (public.has_org_permission(organization_id, 'members:read') OR user_id = auth.uid() OR public.is_platform_admin());

DROP POLICY IF EXISTS "members_manage" ON public.organization_members;
CREATE POLICY "members_manage" ON public.organization_members
  FOR ALL USING (public.has_org_permission(organization_id, 'members:manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'members:manage'));

-- Agentes de IA y Ejecuciones
DROP POLICY IF EXISTS "agents_select" ON public.ai_agents;
CREATE POLICY "agents_select" ON public.ai_agents
  FOR SELECT USING (public.has_org_permission(organization_id, 'agents:read'));

DROP POLICY IF EXISTS "agents_manage" ON public.ai_agents;
CREATE POLICY "agents_manage" ON public.ai_agents
  FOR ALL USING (public.has_org_permission(organization_id, 'agents:manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'agents:manage'));

DROP POLICY IF EXISTS "agent_runs_select" ON public.agent_runs;
CREATE POLICY "agent_runs_select" ON public.agent_runs
  FOR SELECT USING (public.has_org_permission(organization_id, 'agents:read'));

DROP POLICY IF EXISTS "agent_runs_insert" ON public.agent_runs;
CREATE POLICY "agent_runs_insert" ON public.agent_runs
  FOR INSERT WITH CHECK (public.has_org_permission(organization_id, 'agents:execute'));

DROP POLICY IF EXISTS "approvals_select" ON public.agent_action_approvals;
CREATE POLICY "approvals_select" ON public.agent_action_approvals
  FOR SELECT USING (public.has_org_permission(organization_id, 'agents:read'));

DROP POLICY IF EXISTS "approvals_update" ON public.agent_action_approvals;
CREATE POLICY "approvals_update" ON public.agent_action_approvals
  FOR UPDATE USING (public.has_org_permission(organization_id, 'agents:approve'))
  WITH CHECK (public.has_org_permission(organization_id, 'agents:approve'));

-- Integraciones
DROP POLICY IF EXISTS "integrations_select" ON public.integration_connections;
CREATE POLICY "integrations_select" ON public.integration_connections
  FOR SELECT USING (public.has_org_permission(organization_id, 'integrations:read'));

DROP POLICY IF EXISTS "integrations_manage" ON public.integration_connections;
CREATE POLICY "integrations_manage" ON public.integration_connections
  FOR ALL USING (public.has_org_permission(organization_id, 'integrations:manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'integrations:manage'));

-- Auditoría (solo lectura por permiso; sin UPDATE ni DELETE para usuarios)
DROP POLICY IF EXISTS "audit_select" ON public.audit_logs;
CREATE POLICY "audit_select" ON public.audit_logs
  FOR SELECT USING (
    (organization_id IS NOT NULL AND public.has_org_permission(organization_id, 'audit:read'))
    OR public.is_platform_admin()
  );
