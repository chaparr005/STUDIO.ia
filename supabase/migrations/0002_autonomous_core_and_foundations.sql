-- ============================================================================
-- NEXORA: Migración Aditiva Fase 2 — Autonomous Core y Fundamentos Futuros
-- Regla: 100% aditiva (sin DROP, TRUNCATE ni DELETE para preservar datos previos)
-- ============================================================================

-- 1. Desglose de tokens de entrada/salida en agent_runs (preparación AI Gateway Fase 6)
ALTER TABLE public.agent_runs
  ADD COLUMN IF NOT EXISTS tokens_input integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tokens_output integer NOT NULL DEFAULT 0;

-- 2. Conversaciones del Autonomous Core aisladas por organización
CREATE TABLE IF NOT EXISTS public.core_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_core_conversations_org_updated
  ON public.core_conversations (organization_id, updated_at DESC);

-- 3. Solicitudes, planes de ejecución, niveles de autonomía (1-4) y resultados verificados
CREATE TABLE IF NOT EXISTS public.core_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.core_conversations(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES auth.users(id),
  trace_id uuid NOT NULL DEFAULT gen_random_uuid(),
  prompt text NOT NULL,
  understood_intent text NOT NULL,
  intent_category text NOT NULL,
  analysis_mode text NOT NULL CHECK (analysis_mode IN ('gemini_assisted', 'deterministic_inspector')),
  autonomy_level smallint NOT NULL CHECK (autonomy_level BETWEEN 1 AND 4),
  status text NOT NULL CHECK (status IN ('planned', 'awaiting_approval', 'approved', 'executing', 'completed', 'rejected', 'failed')),
  plan jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval jsonb NOT NULL DEFAULT '{}'::jsonb,
  execution_result jsonb NOT NULL DEFAULT '{}'::jsonb,
  tokens_input integer NOT NULL DEFAULT 0,
  tokens_output integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_core_requests_org_conv
  ON public.core_requests (organization_id, conversation_id, created_at DESC);

-- 4. Políticas RLS en tablas de Autonomous Core
ALTER TABLE public.core_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.core_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "core_conversations_select" ON public.core_conversations;
CREATE POLICY "core_conversations_select" ON public.core_conversations
  FOR SELECT USING (
    public.has_org_permission(organization_id, 'core:read')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "core_conversations_insert" ON public.core_conversations;
CREATE POLICY "core_conversations_insert" ON public.core_conversations
  FOR INSERT WITH CHECK (
    public.has_org_permission(organization_id, 'core:execute')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "core_requests_select" ON public.core_requests;
CREATE POLICY "core_requests_select" ON public.core_requests
  FOR SELECT USING (
    public.has_org_permission(organization_id, 'core:read')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "core_requests_insert" ON public.core_requests;
CREATE POLICY "core_requests_insert" ON public.core_requests
  FOR INSERT WITH CHECK (
    public.has_org_permission(organization_id, 'core:execute')
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "core_requests_update" ON public.core_requests;
CREATE POLICY "core_requests_update" ON public.core_requests
  FOR UPDATE USING (
    public.has_org_permission(organization_id, 'core:approve')
    OR public.is_platform_admin()
  )
  WITH CHECK (
    public.has_org_permission(organization_id, 'core:approve')
    OR public.is_platform_admin()
  );
