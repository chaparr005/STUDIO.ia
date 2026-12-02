-- ============================================================================
-- NEXORA: Migración Aditiva Fase 2.5 — Centro de Control, n8n, Redes Sociales
-- (OAuth2 sin contraseñas) y Proveedores de IA Multiproveedor
-- Regla: 100% aditiva (sin DROP TABLE, TRUNCATE ni DELETE para preservar datos)
-- ============================================================================

-- 1. Ampliación aditiva de integraciones para catálogo extensible y errores reales
ALTER TABLE public.integration_connections
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'custom',
  ADD COLUMN IF NOT EXISTS is_custom boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_error text;

-- 2. Configuración y workflows de n8n aislados por organización
CREATE TABLE IF NOT EXISTS public.n8n_instances (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  base_url text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'disconnected', 'configured', 'connected', 'error')),
  last_checked_at timestamptz,
  last_check_summary text,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.n8n_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  external_workflow_id text,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT false,
  webhook_url text,
  linked_agent_id uuid REFERENCES public.ai_agents(id) ON DELETE SET NULL,
  linked_integration_key text,
  source text NOT NULL DEFAULT 'nexora_link' CHECK (source IN ('n8n_api', 'nexora_link')),
  last_synced_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_n8n_workflows_org ON public.n8n_workflows (organization_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.n8n_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workflow_id text NOT NULL,
  workflow_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'success', 'error', 'waiting')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  summary text NOT NULL DEFAULT '',
  error_message text,
  source text NOT NULL DEFAULT 'nexora_webhook' CHECK (source IN ('n8n_api', 'nexora_webhook'))
);

CREATE INDEX IF NOT EXISTS idx_n8n_executions_org ON public.n8n_executions (organization_id, started_at DESC);

-- 3. Cuentas y plataformas sociales bajo OAuth2 (sin almacenamiento de contraseñas)
CREATE TABLE IF NOT EXISTS public.social_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  platform_key text NOT NULL,
  display_name text NOT NULL,
  account_handle text NOT NULL DEFAULT '',
  auth_mode text NOT NULL DEFAULT 'oauth2' CHECK (auth_mode = 'oauth2'),
  oauth_client_id text NOT NULL DEFAULT '',
  oauth_authorize_url text NOT NULL DEFAULT '',
  scopes text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'disconnected', 'configured', 'connected', 'error')),
  linked_integration_key text,
  linked_n8n_workflow_id uuid REFERENCES public.n8n_workflows(id) ON DELETE SET NULL,
  automation_enabled boolean NOT NULL DEFAULT false,
  approval_required boolean NOT NULL DEFAULT true,
  provider_limitation_note text NOT NULL DEFAULT '',
  last_checked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_accounts_org ON public.social_accounts (organization_id, platform_key);

-- 4. Configuración de proveedores de IA por organización
CREATE TABLE IF NOT EXISTS public.ai_provider_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider_id text NOT NULL CHECK (provider_id IN ('google_gemini', 'openai', 'anthropic', 'openai_compatible', 'local')),
  display_name text NOT NULL,
  base_url text NOT NULL DEFAULT '',
  selected_model text NOT NULL,
  available_models text[] NOT NULL DEFAULT ARRAY[]::text[],
  is_default boolean NOT NULL DEFAULT false,
  is_enabled boolean NOT NULL DEFAULT true,
  uses_server_env_key boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'disconnected', 'configured', 'connected', 'error')),
  last_checked_at timestamptz,
  last_check_summary text NOT NULL DEFAULT '',
  last_error text,
  capabilities_note text NOT NULL DEFAULT '',
  UNIQUE (organization_id, provider_id)
);

-- 5. Políticas RLS en tablas de Fase 2.5
ALTER TABLE public.n8n_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.n8n_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.n8n_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_provider_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "n8n_instances_select" ON public.n8n_instances;
CREATE POLICY "n8n_instances_select" ON public.n8n_instances
  FOR SELECT USING (
    public.has_org_permission(organization_id, 'integrations:read')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "n8n_instances_manage" ON public.n8n_instances;
CREATE POLICY "n8n_instances_manage" ON public.n8n_instances
  FOR ALL USING (
    public.has_org_permission(organization_id, 'integrations:manage')
    OR public.is_platform_admin()
  )
  WITH CHECK (
    public.has_org_permission(organization_id, 'integrations:manage')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "n8n_workflows_select" ON public.n8n_workflows;
CREATE POLICY "n8n_workflows_select" ON public.n8n_workflows
  FOR SELECT USING (
    public.has_org_permission(organization_id, 'integrations:read')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "n8n_workflows_manage" ON public.n8n_workflows;
CREATE POLICY "n8n_workflows_manage" ON public.n8n_workflows
  FOR ALL USING (
    public.has_org_permission(organization_id, 'integrations:manage')
    OR public.is_platform_admin()
  )
  WITH CHECK (
    public.has_org_permission(organization_id, 'integrations:manage')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "n8n_executions_select" ON public.n8n_executions;
CREATE POLICY "n8n_executions_select" ON public.n8n_executions
  FOR SELECT USING (
    public.has_org_permission(organization_id, 'integrations:read')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "social_accounts_select" ON public.social_accounts;
CREATE POLICY "social_accounts_select" ON public.social_accounts
  FOR SELECT USING (
    public.has_org_permission(organization_id, 'integrations:read')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "social_accounts_manage" ON public.social_accounts;
CREATE POLICY "social_accounts_manage" ON public.social_accounts
  FOR ALL USING (
    public.has_org_permission(organization_id, 'integrations:manage')
    OR public.is_platform_admin()
  )
  WITH CHECK (
    public.has_org_permission(organization_id, 'integrations:manage')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "ai_provider_configs_select" ON public.ai_provider_configs;
CREATE POLICY "ai_provider_configs_select" ON public.ai_provider_configs
  FOR SELECT USING (
    public.has_org_permission(organization_id, 'agents:read')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "ai_provider_configs_manage" ON public.ai_provider_configs;
CREATE POLICY "ai_provider_configs_manage" ON public.ai_provider_configs
  FOR ALL USING (
    public.has_org_permission(organization_id, 'agents:manage')
    OR public.is_platform_admin()
  )
  WITH CHECK (
    public.has_org_permission(organization_id, 'agents:manage')
    OR public.is_platform_admin()
  );
