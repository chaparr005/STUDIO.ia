-- ============================================================================
-- NEXORA v0.2 · Migración Aditiva de Consola Operativa de Pedidos, Errores,
-- Reintentos Idempotentes, Salud de Integraciones, Alertas y Métricas
--
-- Referencia completa de arquitectura: docs/NEXORA_diseno_arquitectura_v0.2
-- y public/assets/aistudio/nexora_schema_v0.2_5e286530.sql
-- ============================================================================

begin;

create extension if not exists pg_trgm with schema extensions;

-- 1. Tipos enumerados v0.2 (creación segura e idempotente)
do $$ begin
  create type public.org_role as enum ('admin', 'operator', 'auditor');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.member_status as enum ('invited', 'active', 'suspended');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.order_status as enum
    ('received', 'validated', 'rejected', 'processing', 'processed', 'failed', 'discarded');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.failed_status as enum
    ('pending', 'retry_requested', 'retrying', 'resolved', 'abandoned');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.error_class as enum ('transient', 'permanent', 'unknown');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.attempt_trigger as enum ('initial', 'auto', 'manual');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.attempt_outcome as enum ('in_progress', 'failed', 'succeeded');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.health_status as enum ('unknown', 'healthy', 'degraded', 'down', 'inactive');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.alert_type as enum (
    'error_accumulation', 'integration_inactive', 'order_stuck', 'retries_exhausted',
    'repeated_error', 'connection_problem', 'duplicate_conflict'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.alert_severity as enum ('low', 'medium', 'high', 'critical');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.alert_status as enum ('open', 'acknowledged', 'resolved', 'auto_resolved');
exception when duplicate_object then null; end $$;

-- 2. Ampliación de organizaciones e integraciones
alter table if exists public.organizations
  add column if not exists is_test boolean not null default false,
  add column if not exists timezone text not null default 'UTC',
  add column if not exists settings jsonb not null default '{}'::jsonb,
  add column if not exists suspended_at timestamptz;

alter table if exists public.integration_connections
  add column if not exists expected_interval_minutes int check (expected_interval_minutes is null or expected_interval_minutes > 0),
  add column if not exists health_status public.health_status not null default 'unknown',
  add column if not exists last_activity_at timestamptz,
  add column if not exists last_received_at timestamptz,
  add column if not exists last_error_at timestamptz,
  add column if not exists consecutive_errors int not null default 0;

-- 3. Fuentes de pedidos (1 fuente = 1 tienda/canal, con FK compuesta a organización)
create table if not exists public.order_sources (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete restrict,
  integration_id   uuid,
  source_key       text not null check (source_key ~ '^[A-Z0-9][A-Z0-9_-]{1,59}$'),
  name             text not null check (length(trim(name)) between 1 and 100),
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, source_key),
  unique (organization_id, id)
);

-- 4. Pedidos con idempotencia estricta (organization_id, source, external_id)
create table if not exists public.orders (
  id                        uuid primary key default gen_random_uuid(),
  organization_id           uuid not null references public.organizations(id) on delete restrict,
  source                    text not null,
  external_id               text not null,
  status                    public.order_status not null default 'received',
  rejection_code            text,
  rejection_reason          text,
  validation_result         jsonb,
  payload                   jsonb not null,
  normalized                jsonb,
  payload_hash              text not null,
  payload_purged_at         timestamptz,
  run_id                    text,
  is_test                   boolean not null default false,
  received_at               timestamptz not null default now(),
  validated_at              timestamptz,
  processing_started_at     timestamptz,
  processed_at              timestamptz,
  status_changed_at         timestamptz not null default now(),
  duplicate_count           int not null default 0,
  last_duplicate_at         timestamptz,
  has_conflicting_duplicate boolean not null default false,
  updated_at                timestamptz not null default now(),
  constraint orders_idem_uq    unique (organization_id, source, external_id),
  constraint orders_org_id_uq  unique (organization_id, id),
  constraint orders_source_fk  foreign key (organization_id, source)
    references public.order_sources (organization_id, source_key),
  constraint orders_external_id_ck check (external_id = btrim(external_id) and length(external_id) between 1 and 200),
  constraint orders_payload_ck check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 1048576),
  constraint orders_validation_ck check (validation_result is null or jsonb_typeof(validation_result) = 'object'),
  constraint orders_rejected_ck check (status <> 'rejected' or (rejection_code is not null and rejection_reason is not null))
);

create index if not exists orders_org_status_idx   on public.orders (organization_id, status, received_at desc);
create index if not exists orders_org_received_idx on public.orders (organization_id, received_at desc);
create index if not exists orders_org_source_idx   on public.orders (organization_id, source, received_at desc);
create index if not exists orders_stuck_idx        on public.orders (organization_id, status_changed_at)
  where status in ('received', 'validated', 'processing');

-- 5. Intentos duplicados (payload almacenado solo cuando difiere del original)
create table if not exists public.duplicate_attempts (
  id               bigint generated always as identity primary key,
  organization_id  uuid not null,
  order_id         uuid not null,
  source           text not null,
  external_id      text not null,
  run_id           text,
  payload_hash     text not null,
  same_payload     boolean not null,
  payload          jsonb,
  is_test          boolean not null default false,
  received_at      timestamptz not null default now(),
  foreign key (organization_id, order_id)
    references public.orders (organization_id, id) on delete restrict
);
create index if not exists dup_org_received_idx on public.duplicate_attempts (organization_id, received_at desc);
create index if not exists dup_org_order_idx    on public.duplicate_attempts (organization_id, order_id);

-- 6. Fallos y cola de reintentos + historial inmutable de intentos
create table if not exists public.failed_orders (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations(id) on delete restrict,
  order_id              uuid not null,
  stage                 text not null check (stage ~ '^[a-z_]{2,40}$'),
  error_class           public.error_class not null default 'unknown',
  error_code            text,
  error_message         text,
  status                public.failed_status not null default 'pending',
  retry_count           int not null default 0 check (retry_count >= 0),
  max_retries           int not null default 5 check (max_retries >= 0),
  next_retry_at         timestamptz,
  abandoned_reason      text check (abandoned_reason in ('max_retries', 'permanent_error')),
  lease_owner           text,
  lease_expires_at      timestamptz,
  retry_requested_by    uuid,
  retry_requested_at    timestamptz,
  run_id                text,
  first_error_at        timestamptz not null default now(),
  last_error_at         timestamptz not null default now(),
  resolved_at           timestamptz,
  resolved_by           uuid,
  resolution_type       text check (resolution_type in ('retry_completed', 'manually_processed', 'discarded')),
  resolution_note       text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, order_id)
    references public.orders (organization_id, id) on delete restrict,
  check (status <> 'resolved'  or (resolved_at is not null and resolution_type is not null)),
  check (status <> 'retrying'  or (lease_expires_at is not null and lease_owner is not null)),
  check (status <> 'abandoned' or abandoned_reason is not null)
);

create unique index if not exists failed_open_uq on public.failed_orders (order_id) where status <> 'resolved';
create index if not exists failed_org_status_idx on public.failed_orders (organization_id, status, last_error_at desc);

create table if not exists public.failed_order_attempts (
  id               bigint generated always as identity primary key,
  organization_id  uuid not null,
  failed_order_id  uuid not null,
  attempt_no       int not null check (attempt_no >= 1),
  trigger_type     public.attempt_trigger not null,
  stage            text not null,
  outcome          public.attempt_outcome not null,
  error_class      public.error_class,
  error_code       text,
  error_message    text,
  run_id           text,
  requested_by     uuid,
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  unique (failed_order_id, attempt_no),
  foreign key (organization_id, failed_order_id)
    references public.failed_orders (organization_id, id) on delete restrict
);

-- 7. Alertas y reglas configurables por empresa
create table if not exists public.alerts (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations(id) on delete restrict,
  alert_type        public.alert_type not null,
  severity          public.alert_severity not null,
  status            public.alert_status not null default 'open',
  title             text not null,
  description       text,
  entity_type       text,
  entity_id         text,
  dedupe_key        text not null,
  occurrence_count  int not null default 1,
  suppressed_count  int not null default 0,
  suggested_action  text,
  details           jsonb not null default '{}'::jsonb,
  first_seen_at     timestamptz not null default now(),
  last_seen_at      timestamptz not null default now(),
  assigned_to       uuid,
  acknowledged_by   uuid,
  acknowledged_at   timestamptz,
  resolved_by       uuid,
  resolved_at       timestamptz,
  resolution_note   text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (status not in ('resolved', 'auto_resolved') or resolved_at is not null)
);
create unique index if not exists alerts_open_uq on public.alerts (organization_id, dedupe_key)
  where status in ('open', 'acknowledged');

create table if not exists public.alert_rules (
  organization_id  uuid not null references public.organizations(id) on delete restrict,
  alert_type       public.alert_type not null,
  enabled          boolean not null default true,
  severity         public.alert_severity,
  threshold        int check (threshold is null or threshold >= 1),
  window_minutes   int check (window_minutes is null or window_minutes >= 0),
  cooldown_minutes int check (cooldown_minutes is null or cooldown_minutes >= 0),
  updated_by       uuid,
  updated_at       timestamptz not null default now(),
  primary key (organization_id, alert_type)
);

-- 8. RLS multiempresa (solo SELECT directo; escrituras por funciones RPC SECURITY DEFINER)
alter table public.order_sources         enable row level security;
alter table public.orders                enable row level security;
alter table public.duplicate_attempts    enable row level security;
alter table public.failed_orders         enable row level security;
alter table public.failed_order_attempts enable row level security;
alter table public.alerts                enable row level security;
alter table public.alert_rules           enable row level security;

commit;
