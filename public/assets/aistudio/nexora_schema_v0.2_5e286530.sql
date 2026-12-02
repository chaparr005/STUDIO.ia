-- =====================================================================
-- NEXORA · Esquema Supabase (PostgreSQL 15+) · v0.2 · BORRADOR PARA STAGING
--
-- ESTADO: NO EJECUTADO, NO PROBADO. Escrito por análisis estático.
--         Aplicar SOLO en un proyecto Supabase de staging y pasar el plan
--         de pruebas del documento NEXORA_diseno_arquitectura_v0.2.md (§19).
--
-- Reemplaza a nexora_schema.sql (v0.1). Se asume que v0.1 NO fue aplicado en
-- ningún entorno (era un borrador "NO EJECUTAR"). Si se aplicó en staging,
-- lo recomendado es recrear el proyecto de staging; no se incluye script de
-- migración incremental v0.1 -> v0.2 (ver documento, §17).
--
-- Convenciones:
--   * Todo objeto vive en el esquema public (salvo extensiones).
--   * Funciones SECURITY DEFINER siempre con search_path = '' y nombres
--     totalmente calificados.
--   * Bloqueos de fila sobre orders/failed_orders: FOR NO KEY UPDATE y siempre
--     en el orden  orders -> failed_orders  (evita interbloqueos con los
--     FOR KEY SHARE que toman las FK).
--   * "-- CONFIRMAR" = depende de datos que aún no se conocen (documento §20).
--
-- Se ejecuta como una sola transacción: si algo falla, no queda nada a medias.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 0. Extensiones
-- ---------------------------------------------------------------------
create extension if not exists pg_trgm with schema extensions;   -- búsqueda por subcadena
-- Supabase Vault (secretos de integraciones) debe estar habilitado en el proyecto
-- (Database > Extensions > supabase_vault). Las funciones que lo usan lo resuelven
-- en tiempo de ejecución, por lo que este script no falla si aún no está activo.

-- ---------------------------------------------------------------------
-- 1. Tipos
-- ---------------------------------------------------------------------
create type public.org_role        as enum ('admin', 'operator', 'auditor');
create type public.member_status   as enum ('invited', 'active', 'suspended');

create type public.order_status as enum
  ('received', 'validated', 'rejected', 'processing', 'processed', 'failed', 'discarded');

create type public.failed_status   as enum
  ('pending', 'retry_requested', 'retrying', 'resolved', 'abandoned');
create type public.error_class     as enum ('transient', 'permanent', 'unknown');
create type public.attempt_trigger as enum ('initial', 'auto', 'manual');
create type public.attempt_outcome as enum ('in_progress', 'failed', 'succeeded');

create type public.health_status   as enum ('unknown', 'healthy', 'degraded', 'down', 'inactive');

create type public.alert_type as enum (
  'error_accumulation', 'integration_inactive', 'order_stuck', 'retries_exhausted',
  'repeated_error', 'connection_problem', 'duplicate_conflict'
);
create type public.alert_severity  as enum ('low', 'medium', 'high', 'critical');  -- orden = prioridad
create type public.alert_status    as enum ('open', 'acknowledged', 'resolved', 'auto_resolved');

create type public.audit_event as enum (
  -- pipeline de pedidos
  'ORDER_RECEIVED', 'ORDER_VALIDATED', 'ORDER_REJECTED', 'DUPLICATE_DETECTED',
  'ORDER_PROCESSING', 'ORDER_PROCESSED', 'ERROR',
  -- reintentos y resolución
  'RETRY_REQUESTED', 'RETRY_STARTED', 'RETRY_SUCCEEDED', 'RETRY_EXHAUSTED',
  'FAILURE_RESOLVED_MANUALLY',
  -- alertas
  'ALERT_RAISED', 'ALERT_ACKNOWLEDGED', 'ALERT_RESOLVED', 'ALERT_RULE_UPDATED',
  -- usuarios y empresas
  'USER_ROLE_CHANGED', 'MEMBER_INVITED', 'MEMBER_ADDED', 'MEMBER_REMOVED',
  'MEMBER_SUSPENDED', 'MEMBER_REACTIVATED',
  'ORG_CREATED', 'ORG_UPDATED', 'ORG_SUSPENDED', 'ORG_REACTIVATED',
  -- integraciones y fuentes
  'INTEGRATION_CREATED', 'INTEGRATION_UPDATED', 'INTEGRATION_ACTIVATED',
  'INTEGRATION_DEACTIVATED', 'INTEGRATION_SECRET_ROTATED',
  'SOURCE_CREATED', 'SOURCE_UPDATED',
  -- datos
  'DATA_EXPORTED', 'PAYLOAD_PURGED', 'LEGACY_IMPORT'
);

-- ---------------------------------------------------------------------
-- 2. Núcleo multiempresa
-- ---------------------------------------------------------------------
create table public.organizations (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (length(trim(name)) > 0),
  slug          text not null unique check (slug ~ '^[a-z0-9-]{3,50}$'),
  is_test       boolean not null default false,        -- organización de pruebas (FICT-SHOP)
  is_active     boolean not null default true,         -- false = suspendida: sin acceso a datos
  timezone      text not null default 'UTC',           -- para agrupar métricas por día local
  settings      jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  suspended_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null,
  full_name   text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Super-administradores de NEXORA. Sin políticas RLS ni privilegios: solo funciones definer.
create table public.platform_admins (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now()
);

create table public.organization_members (
  organization_id        uuid not null references public.organizations(id) on delete restrict,
  user_id                uuid not null references public.profiles(id) on delete restrict,
  role                   public.org_role not null,
  status                 public.member_status not null default 'active',
  invited_by             uuid,                         -- id de usuario, sin FK (ver nota de auditoría)
  invited_at             timestamptz,
  invitation_expires_at  timestamptz,
  accepted_at            timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  primary key (organization_id, user_id),
  check (status <> 'invited' or invitation_expires_at is not null)
);
create index on public.organization_members (user_id);

-- ---------------------------------------------------------------------
-- 3. Integraciones y fuentes
-- ---------------------------------------------------------------------
-- NUNCA hay secretos aquí. La credencial vive en Supabase Vault bajo un nombre derivado
-- (public.integration_secret_name) y NO existe columna secret_ref editable (v0.1 la tenía
-- como texto libre: un admin podía apuntar al secreto de otra empresa).
create table public.integrations (
  id                         uuid primary key default gen_random_uuid(),
  organization_id            uuid not null references public.organizations(id) on delete restrict,
  provider                   text not null check (provider ~ '^[a-z0-9_]{2,40}$'),  -- 'shopify','woocommerce','api'... CONFIRMAR
  name                       text not null check (length(trim(name)) between 1 and 100),
  config                     jsonb not null default '{}'::jsonb,
  has_secret                 boolean not null default false,   -- solo indica que hay credencial; nunca su valor
  is_active                  boolean not null default true,
  expected_interval_minutes  int check (expected_interval_minutes is null or expected_interval_minutes > 0),
  health_status              public.health_status not null default 'unknown',
  last_activity_at           timestamptz,
  last_received_at           timestamptz,
  last_error_at              timestamptz,
  last_error_message         text,
  consecutive_errors         int not null default 0,
  created_by                 uuid,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  unique (organization_id, name),
  unique (organization_id, id),
  constraint integrations_config_ck check (
    jsonb_typeof(config) = 'object' and pg_column_size(config) <= 16384),
  -- Defensa heurística contra secretos pegados en config (puede dar falsos positivos):
  constraint integrations_config_no_secrets check (
    config::text !~* '(secret|passw|token|api[_-]?key|authorization|bearer|private[_-]?key)')
);

create table public.order_sources (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete restrict,
  integration_id   uuid,
  source_key       text not null check (source_key ~ '^[A-Z0-9][A-Z0-9_-]{1,59}$'),  -- p. ej. FICT-SHOP
  name             text not null check (length(trim(name)) between 1 and 100),
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, source_key),
  unique (organization_id, id),
  -- Una fuente = un canal/tienda concreto. Varias fuentes pueden compartir proveedor
  -- (varias tiendas Shopify) apuntando a integraciones distintas.
  foreign key (organization_id, integration_id)
    references public.integrations (organization_id, id) on delete restrict
);

-- ---------------------------------------------------------------------
-- 4. Pedidos y duplicados
-- ---------------------------------------------------------------------
create table public.orders (
  id                        uuid primary key default gen_random_uuid(),
  organization_id           uuid not null references public.organizations(id) on delete restrict,
  source                    text not null,
  external_id               text not null,
  status                    public.order_status not null default 'received',
  rejection_code            text,                       -- código estable para reportes
  rejection_reason          text,                       -- texto legible
  validation_result         jsonb,                      -- {passed:bool, checks:[{rule,passed,message}]}  CONFIRMAR reglas
  payload                   jsonb not null,             -- pedido original, intacto
  normalized                jsonb,                      -- datos normalizados tras validar  CONFIRMAR campos
  payload_hash              text not null,              -- sha256 del payload canónico (jsonb)
  payload_purged_at         timestamptz,                -- retención: payload sustituido por marcador
  run_id                    text,                       -- ejecución que lo creó
  is_test                   boolean not null default false,
  received_at               timestamptz not null default now(),
  validated_at              timestamptz,
  processing_started_at     timestamptz,
  processed_at              timestamptz,
  status_changed_at         timestamptz not null default now(),   -- base de "pedido estancado"
  duplicate_count           int not null default 0,
  last_duplicate_at         timestamptz,
  has_conflicting_duplicate boolean not null default false,        -- mismo ID, contenido distinto
  updated_at                timestamptz not null default now(),
  -- IDEMPOTENCIA: la garantía real vive en la base de datos
  constraint orders_idem_uq    unique (organization_id, source, external_id),
  constraint orders_org_id_uq  unique (organization_id, id),       -- destino de FK compuestas
  constraint orders_source_fk  foreign key (organization_id, source)
    references public.order_sources (organization_id, source_key),
  constraint orders_external_id_ck check (external_id = btrim(external_id) and length(external_id) between 1 and 200),
  constraint orders_payload_ck check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 1048576),
  constraint orders_validation_ck check (validation_result is null or jsonb_typeof(validation_result) = 'object'),
  constraint orders_rejected_ck check (status <> 'rejected' or (rejection_code is not null and rejection_reason is not null))
);
create index orders_org_status_idx   on public.orders (organization_id, status, received_at desc);
create index orders_org_received_idx on public.orders (organization_id, received_at desc);
create index orders_org_source_idx   on public.orders (organization_id, source, received_at desc);
create index orders_org_run_idx      on public.orders (organization_id, run_id) where run_id is not null;
create index orders_stuck_idx        on public.orders (organization_id, status_changed_at)
  where status in ('received', 'validated', 'processing');
create index orders_conflict_idx     on public.orders (organization_id, last_duplicate_at desc)
  where has_conflicting_duplicate;
create index orders_extid_trgm_idx   on public.orders using gin (external_id extensions.gin_trgm_ops);

-- Un duplicado NO es un pedido: es un intento rechazado por idempotencia. Se guarda aparte
-- (además del evento de auditoría) para poder contarlo por periodo/fuente sin leer audit_log
-- (que los operadores no pueden ver) y para comparar contenido cuando difiere.
create table public.duplicate_attempts (
  id               bigint generated always as identity primary key,
  organization_id  uuid not null,
  order_id         uuid not null,
  source           text not null,
  external_id      text not null,
  run_id           text,
  payload_hash     text not null,
  same_payload     boolean not null,
  payload          jsonb,                       -- solo cuando el contenido DIFIERE del original
  is_test          boolean not null default false,
  received_at      timestamptz not null default now(),
  foreign key (organization_id, order_id)
    references public.orders (organization_id, id) on delete restrict
);
create index on public.duplicate_attempts (organization_id, received_at desc);
create index on public.duplicate_attempts (organization_id, order_id);
create index on public.duplicate_attempts (organization_id, source, received_at desc);

-- ---------------------------------------------------------------------
-- 5. Auditoría (append-only)
-- ---------------------------------------------------------------------
-- actor_user_id NO tiene FK a auth.users: en v0.1 el "ON DELETE SET NULL" ejecutaba un UPDATE
-- interno que el trigger de inmutabilidad bloqueaba, impidiendo borrar usuarios.
-- actor_email es una instantánea para que el historial siga siendo legible.
create table public.audit_log (
  id               bigint generated always as identity primary key,
  organization_id  uuid not null references public.organizations(id) on delete restrict,
  order_id         uuid,
  event_type       public.audit_event not null,
  source           text,
  external_id      text,
  run_id           text,
  actor_type       text not null default 'system'
                   check (actor_type in ('system', 'n8n', 'user', 'platform_admin', 'scheduler')),
  actor_user_id    uuid,
  actor_email      text,
  entity_type      text,                         -- 'integration','member','alert','organization','source'...
  entity_id        text,
  details          jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  is_test          boolean not null default false,
  legacy_id        text,                         -- id original en la Data Table de n8n (migración)
  legacy_data      jsonb,                        -- fila original completa, sin pérdida
  created_at       timestamptz not null default now(),
  foreign key (organization_id, order_id)
    references public.orders (organization_id, id) on delete restrict
);
create unique index audit_legacy_uq on public.audit_log (organization_id, legacy_id)
  where legacy_id is not null;                   -- migración re-ejecutable sin duplicar
create index audit_org_created_idx on public.audit_log (organization_id, created_at desc);
create index audit_org_order_idx   on public.audit_log (organization_id, order_id, created_at)
  where order_id is not null;
create index audit_org_event_idx   on public.audit_log (organization_id, event_type, created_at desc);
create index audit_org_run_idx     on public.audit_log (organization_id, run_id) where run_id is not null;
create index audit_org_extid_idx   on public.audit_log (organization_id, external_id) where external_id is not null;
create index audit_org_entity_idx  on public.audit_log (organization_id, entity_type, entity_id)
  where entity_type is not null;

-- ---------------------------------------------------------------------
-- 6. Fallos, reintentos e historial de intentos
-- ---------------------------------------------------------------------
-- Un caso de fallo ABIERTO por pedido. "Abierto" = cualquier estado distinto de resolved
-- (en v0.1 'abandoned' quedaba fuera del índice único y un nuevo fallo creaba una 2.ª fila).
create table public.failed_orders (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations(id) on delete restrict,
  order_id              uuid not null,
  stage                 text not null check (stage ~ '^[a-z_]{2,40}$'),   -- 'ingestion','validation','processing'... CONFIRMAR con n8n
  error_class           public.error_class not null default 'unknown',
  error_code            text,
  error_message         text,                                  -- último error (el historial está en attempts)
  status                public.failed_status not null default 'pending',
  retry_count           int not null default 0 check (retry_count >= 0),   -- reintentos YA iniciados
  max_retries           int not null default 5 check (max_retries >= 0),
  next_retry_at         timestamptz,
  abandoned_reason      text check (abandoned_reason in ('max_retries', 'permanent_error')),
  lease_owner           text,                                  -- run_id que ejecuta el reintento
  lease_expires_at      timestamptz,                           -- si vence, otro worker puede retomarlo
  retry_requested_by    uuid,
  retry_requested_at    timestamptz,
  run_id                text,                                  -- run del último error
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
create unique index failed_open_uq on public.failed_orders (order_id) where status <> 'resolved';
create index failed_org_status_idx on public.failed_orders (organization_id, status, last_error_at desc);
create index failed_claim_idx      on public.failed_orders (next_retry_at)
  where status in ('pending', 'retry_requested');
create index failed_lease_idx      on public.failed_orders (lease_expires_at) where status = 'retrying';

-- Historial inmutable de cada intento (el "error actual" de failed_orders se sobrescribe; esto no).
create table public.failed_order_attempts (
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
  requested_by     uuid,                          -- usuario que lo pidió, si fue manual
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  unique (failed_order_id, attempt_no),
  foreign key (organization_id, failed_order_id)
    references public.failed_orders (organization_id, id) on delete restrict
);
create index on public.failed_order_attempts (organization_id, finished_at desc);
create index on public.failed_order_attempts (organization_id, stage, error_code, finished_at desc);

-- ---------------------------------------------------------------------
-- 7. Alertas
-- ---------------------------------------------------------------------
create table public.alerts (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations(id) on delete restrict,
  alert_type        public.alert_type not null,
  severity          public.alert_severity not null,
  status            public.alert_status not null default 'open',
  title             text not null,
  description       text,
  entity_type       text,                         -- 'integration','order','error_signature',null (agregada)
  entity_id         text,
  dedupe_key        text not null,                -- evita alertas repetidas
  occurrence_count  int not null default 1,
  suppressed_count  int not null default 0,       -- recurrencias descartadas por cooldown
  suggested_action  text,
  details           jsonb not null default '{}'::jsonb,
  first_seen_at     timestamptz not null default now(),
  last_seen_at      timestamptz not null default now(),
  assigned_to       uuid references public.profiles(id) on delete set null,
  acknowledged_by   uuid,
  acknowledged_at   timestamptz,
  resolved_by       uuid,
  resolved_at       timestamptz,
  resolution_note   text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (status not in ('resolved', 'auto_resolved') or resolved_at is not null)
);
create unique index alerts_open_uq on public.alerts (organization_id, dedupe_key)
  where status in ('open', 'acknowledged');
create index alerts_org_status_idx on public.alerts (organization_id, status, severity desc, last_seen_at desc);
create index alerts_org_key_idx    on public.alerts (organization_id, dedupe_key, resolved_at desc);

-- Umbrales por empresa. Sin fila = valores por defecto de public.get_alert_rule().
create table public.alert_rules (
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

-- ---------------------------------------------------------------------
-- 8. Funciones y triggers de integridad
-- ---------------------------------------------------------------------
create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

create trigger t_touch before update on public.organizations        for each row execute function public.touch_updated_at();
create trigger t_touch before update on public.profiles             for each row execute function public.touch_updated_at();
create trigger t_touch before update on public.organization_members for each row execute function public.touch_updated_at();
create trigger t_touch before update on public.integrations         for each row execute function public.touch_updated_at();
create trigger t_touch before update on public.order_sources        for each row execute function public.touch_updated_at();
create trigger t_touch before update on public.failed_orders        for each row execute function public.touch_updated_at();
create trigger t_touch before update on public.alerts               for each row execute function public.touch_updated_at();
create trigger t_touch before update on public.alert_rules          for each row execute function public.touch_updated_at();

-- 8.1 Máquina de estados de pedidos (la base de datos la impone, no solo las funciones)
create function public.order_transition_allowed(p_old public.order_status, p_new public.order_status)
returns boolean language sql immutable set search_path = '' as $$
  select case p_old
    when 'received'   then p_new in ('validated', 'rejected', 'failed')
    when 'validated'  then p_new in ('processing', 'failed')
    when 'processing' then p_new in ('processed', 'failed')
    -- failed: reintento (retoma desde la etapa fallida) o resolución manual
    when 'failed'     then p_new in ('received', 'validated', 'processing', 'processed', 'discarded')
    else false      -- rejected, processed, discarded: terminales
  end;
$$;

create function public.orders_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.id is distinct from old.id
     or new.organization_id is distinct from old.organization_id
     or new.source is distinct from old.source
     or new.external_id is distinct from old.external_id
     or new.received_at is distinct from old.received_at
     or new.payload_hash is distinct from old.payload_hash then
    raise exception 'orders: id, organización, fuente, external_id, received_at y payload_hash son inmutables';
  end if;
  if new.payload is distinct from old.payload
     and not (new.payload_purged_at is not null and old.payload_purged_at is null) then
    raise exception 'orders.payload es inmutable (solo puede purgarse con purge_order_payloads)';
  end if;
  if new.status is distinct from old.status then
    if not public.order_transition_allowed(old.status, new.status) then
      raise exception 'transición de estado inválida: % -> %', old.status, new.status;
    end if;
    new.status_changed_at := now();
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger orders_guard_trg before update on public.orders
  for each row execute function public.orders_guard();

-- 8.2 Protección contra borrados accidentales / tablas append-only
create function public.block_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception '% es append-only (% bloqueado)', tg_table_name, tg_op;
end $$;

create function public.block_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'no se permite % sobre % (use las funciones de negocio)', tg_op, tg_table_name;
end $$;

-- audit_log: ni UPDATE, ni DELETE, ni TRUNCATE (tampoco para service_role)
create trigger audit_no_mutation before update or delete on public.audit_log
  for each row execute function public.block_mutation();
create trigger audit_no_truncate before truncate on public.audit_log
  for each statement execute function public.block_mutation();

-- orders / failed_orders / attempts: nunca se borran
create trigger orders_no_delete before delete on public.orders
  for each row execute function public.block_delete();
create trigger orders_no_truncate before truncate on public.orders
  for each statement execute function public.block_delete();
create trigger failed_no_delete before delete on public.failed_orders
  for each row execute function public.block_delete();
create trigger failed_no_truncate before truncate on public.failed_orders
  for each statement execute function public.block_delete();
create trigger attempts_no_delete before delete on public.failed_order_attempts
  for each row execute function public.block_delete();
create trigger attempts_no_truncate before truncate on public.failed_order_attempts
  for each statement execute function public.block_delete();
create trigger dup_no_delete before delete on public.duplicate_attempts
  for each row execute function public.block_delete();
create trigger dup_no_truncate before truncate on public.duplicate_attempts
  for each statement execute function public.block_delete();

-- duplicate_attempts: solo se permite poner payload en NULL (retención)
create function public.duplicate_attempts_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.payload is not null or (to_jsonb(new) - 'payload') is distinct from (to_jsonb(old) - 'payload') then
    raise exception 'duplicate_attempts solo admite anular payload (retención)';
  end if;
  return new;
end $$;
create trigger dup_guard before update on public.duplicate_attempts
  for each row execute function public.duplicate_attempts_guard();

-- failed_order_attempts: un intento solo puede cerrarse (in_progress -> failed|succeeded)
create function public.attempts_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.outcome <> 'in_progress' then
    raise exception 'failed_order_attempts: un intento cerrado es inmutable';
  end if;
  if new.id is distinct from old.id or new.organization_id is distinct from old.organization_id
     or new.failed_order_id is distinct from old.failed_order_id
     or new.attempt_no is distinct from old.attempt_no
     or new.trigger_type is distinct from old.trigger_type
     or new.started_at is distinct from old.started_at then
    raise exception 'failed_order_attempts: identidad del intento inmutable';
  end if;
  return new;
end $$;
create trigger attempts_guard_trg before update on public.failed_order_attempts
  for each row execute function public.attempts_guard();

-- 8.3 Nunca dejar una empresa sin administrador activo (serializa por fila de la organización)
create function public.members_last_admin_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'admin' and old.status = 'active'
     and (tg_op = 'DELETE' or new.role <> 'admin' or new.status <> 'active') then
    perform 1 from public.organizations o where o.id = old.organization_id for update;
    if found and not exists (
      select 1 from public.organization_members m
       where m.organization_id = old.organization_id and m.user_id <> old.user_id
         and m.role = 'admin' and m.status = 'active') then
      raise exception 'no se puede dejar la organización sin un administrador activo';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger members_last_admin_trg before update or delete on public.organization_members
  for each row execute function public.members_last_admin_guard();

-- 8.4 Perfil automático al registrarse + sincronía de email
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, new.raw_user_meta_data->>'full_name');
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.handle_user_email_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end $$;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.handle_user_email_change();

-- ---------------------------------------------------------------------
-- 9. Funciones auxiliares de seguridad (usadas por RLS)
-- ---------------------------------------------------------------------
create function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.platform_admins where user_id = (select auth.uid()));
$$;

-- ¿La sesión actual pasó MFA? (claim 'aal' del JWT emitido por Supabase Auth)
create function public.is_aal2() returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2';
$$;

-- Empresas activas donde el usuario tiene membresía activa con alguno de los roles.
create function public.my_org_ids(
  p_roles public.org_role[] default array['admin', 'operator', 'auditor']::public.org_role[]
) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.organization_id
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id
   where m.user_id = (select auth.uid())
     and m.status = 'active'
     and o.is_active
     and m.role = any (p_roles);
$$;

create function public.has_org_role(p_org uuid, p_roles public.org_role[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.my_org_ids(p_roles) t(id) where t.id = p_org);
$$;

create function public.is_org_member(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.has_org_role(p_org, array['admin', 'operator', 'auditor']::public.org_role[]);
$$;

-- ---------------------------------------------------------------------
-- 10. Helpers internos (SIN permiso de ejecución para API; ver §17)
-- ---------------------------------------------------------------------
create function public._audit(
  p_org uuid, p_event public.audit_event,
  p_order uuid default null, p_source text default null, p_external_id text default null,
  p_run_id text default null, p_actor_type text default 'system', p_actor uuid default null,
  p_entity_type text default null, p_entity_id text default null,
  p_details jsonb default '{}'::jsonb, p_is_test boolean default false
) returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_log (organization_id, order_id, event_type, source, external_id, run_id,
                                actor_type, actor_user_id, actor_email, entity_type, entity_id, details, is_test)
  values (p_org, p_order, p_event, p_source, p_external_id, p_run_id,
          p_actor_type, p_actor,
          case when p_actor is null then null else (select p.email from public.profiles p where p.id = p_actor) end,
          p_entity_type, p_entity_id, coalesce(p_details, '{}'::jsonb),
          p_is_test or coalesce((select o.is_test from public.organizations o where o.id = p_org), false));
end $$;

-- Backoff exponencial con tope y jitter ±10%: 5 min, 10, 20, 40, 80... máx. 6 h
create function public.retry_backoff(p_n int) returns interval
language sql volatile set search_path = '' as $$
  select least(interval '6 hours', interval '5 minutes' * power(2, greatest(p_n, 0)))
         * (0.9 + random() * 0.2);
$$;

create function public.integration_secret_name(p_org uuid, p_integration uuid) returns text
language sql immutable set search_path = '' as $$
  select 'nexora/' || p_org::text || '/' || p_integration::text;
$$;

create function public._require_org_admin(p_org uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.has_org_role(p_org, array['admin']::public.org_role[]) then
    raise exception 'no autorizado' using errcode = '42501';
  end if;
  if not public.is_aal2() then
    raise exception 'esta operación requiere MFA (aal2)' using errcode = '42501';
  end if;
end $$;

-- Umbrales efectivos (override por empresa o valor por defecto)
create function public.get_alert_rule(p_org uuid, p_type public.alert_type)
returns table (enabled boolean, severity public.alert_severity, threshold int,
               window_minutes int, cooldown_minutes int)
language sql stable security definer set search_path = '' as $$
  select coalesce(r.enabled, true),
         coalesce(r.severity, d.severity),
         coalesce(r.threshold, d.threshold),
         coalesce(r.window_minutes, d.window_minutes),
         coalesce(r.cooldown_minutes, 60)
    from (select
            case p_type when 'duplicate_conflict' then 'medium' when 'integration_inactive' then 'medium'
                        when 'repeated_error' then 'medium' else 'high' end::public.alert_severity as severity,
            case p_type when 'error_accumulation' then 10 when 'repeated_error' then 5 else 1 end as threshold,
            -- ventana: minutos de observación (order_stuck: minutos sin avanzar; los demás: ver doc §10)
            case p_type when 'error_accumulation' then 60 when 'repeated_error' then 60
                        when 'order_stuck' then 60 when 'duplicate_conflict' then 1440 else 0 end as window_minutes
         ) d
    left join public.alert_rules r on r.organization_id = p_org and r.alert_type = p_type;
$$;

-- Crea la alerta o actualiza la abierta con la misma dedupe_key.
-- Devuelve el id SOLO si se creó una alerta nueva; null si ya existía o se suprimió por cooldown.
create function public.raise_alert(
  p_org uuid, p_type public.alert_type, p_severity public.alert_severity, p_key text,
  p_title text, p_description text, p_entity_type text, p_entity_id text,
  p_suggested_action text, p_details jsonb, p_cooldown_minutes int
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  update public.alerts
     set last_seen_at = now(), occurrence_count = occurrence_count + 1,
         description = p_description, details = coalesce(p_details, '{}'::jsonb),
         severity = case when p_severity > severity then p_severity else severity end
   where organization_id = p_org and dedupe_key = p_key and status in ('open', 'acknowledged')
  returning id into v_id;
  if v_id is not null then return null; end if;

  select a.id into v_id from public.alerts a
   where a.organization_id = p_org and a.dedupe_key = p_key
     and a.status in ('resolved', 'auto_resolved')
     and a.resolved_at > now() - make_interval(mins => p_cooldown_minutes)
   order by a.resolved_at desc limit 1;
  if v_id is not null then
    update public.alerts set suppressed_count = suppressed_count + 1 where id = v_id;
    return null;
  end if;

  insert into public.alerts (organization_id, alert_type, severity, title, description, entity_type,
                             entity_id, dedupe_key, suggested_action, details)
  values (p_org, p_type, p_severity, p_title, p_description, p_entity_type, p_entity_id, p_key,
          p_suggested_action, coalesce(p_details, '{}'::jsonb))
  returning id into v_id;

  perform public._audit(p_org, 'ALERT_RAISED'::public.audit_event,
    case when p_entity_type = 'order' then p_entity_id::uuid else null end,
    null, null, null, 'scheduler', null, 'alert', v_id::text,
    jsonb_build_object('alert_type', p_type, 'severity', p_severity, 'dedupe_key', p_key));
  return v_id;
end $$;

create function public._close_stale_alerts(p_org uuid, p_type public.alert_type, p_keys text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.alerts
     set status = 'auto_resolved', resolved_at = now()
   where organization_id = p_org and alert_type = p_type and status in ('open', 'acknowledged')
     and dedupe_key <> all (coalesce(p_keys, '{}'::text[]));
end $$;

-- ---------------------------------------------------------------------
-- 11. Pipeline (n8n) — SOLO service_role
-- ---------------------------------------------------------------------

-- 11.1 Ingesta idempotente
create function public.ingest_order(
  p_org uuid, p_source text, p_external_id text, p_payload jsonb, p_run_id text,
  p_is_test boolean default false
) returns table (order_id uuid, outcome text, existing_status public.order_status)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_ext text := btrim(p_external_id);
  v_hash text;
  v_active boolean; v_is_test boolean;
  v_integration uuid; v_int_active boolean;
  v_id uuid; v_status public.order_status; v_orig_hash text; v_same boolean;
begin
  if p_payload is null then raise exception 'payload requerido'; end if;
  if v_ext is null or v_ext = '' then raise exception 'external_id requerido'; end if;

  select o.is_active, o.is_test or coalesce(p_is_test, false) into v_active, v_is_test
    from public.organizations o where o.id = p_org;
  if v_active is null then raise exception 'organización % no existe', p_org; end if;
  if not v_active then raise exception 'organización % suspendida', p_org; end if;

  select s.integration_id into v_integration
    from public.order_sources s
   where s.organization_id = p_org and s.source_key = p_source and s.is_active;
  if not found then raise exception 'fuente % inexistente o inactiva', p_source; end if;
  if v_integration is not null then
    select i.is_active into v_int_active from public.integrations i where i.id = v_integration;
    if not v_int_active then raise exception 'la integración de la fuente % está desactivada', p_source; end if;
  end if;

  -- hash canónico: jsonb normaliza orden de claves y espacios
  v_hash := encode(sha256(convert_to(p_payload::text, 'UTF8')), 'hex');

  insert into public.orders (organization_id, source, external_id, payload, payload_hash, run_id, is_test)
  values (p_org, p_source, v_ext, p_payload, v_hash, p_run_id, v_is_test)
  on conflict on constraint orders_idem_uq do nothing
  returning id into v_id;

  if v_id is not null then
    perform public._audit(p_org, 'ORDER_RECEIVED'::public.audit_event, v_id, p_source, v_ext,
                          p_run_id, 'n8n', null, null, null, '{}'::jsonb, v_is_test);
    if v_integration is not null then
      update public.integrations
         set last_received_at = now(), last_activity_at = now(), consecutive_errors = 0,
             health_status = case when health_status = 'inactive' then health_status else 'healthy' end
       where id = v_integration;
    end if;
    return query select v_id, 'created'::text, 'received'::public.order_status;
    return;
  end if;

  -- Duplicado: el pedido original ya existe y está confirmado (READ COMMITTED: ON CONFLICT esperó al otro)
  select o.id, o.status, o.payload_hash into v_id, v_status, v_orig_hash
    from public.orders o
   where o.organization_id = p_org and o.source = p_source and o.external_id = v_ext;
  v_same := (v_orig_hash = v_hash);

  update public.orders
     set duplicate_count = duplicate_count + 1, last_duplicate_at = now(),
         has_conflicting_duplicate = has_conflicting_duplicate or not v_same
   where id = v_id;

  insert into public.duplicate_attempts (organization_id, order_id, source, external_id, run_id,
                                         payload_hash, same_payload, payload, is_test)
  values (p_org, v_id, p_source, v_ext, p_run_id, v_hash, v_same,
          case when v_same then null else p_payload end, v_is_test);

  perform public._audit(p_org, 'DUPLICATE_DETECTED'::public.audit_event, v_id, p_source, v_ext,
                        p_run_id, 'n8n', null, null, null,
                        jsonb_build_object('original_order_id', v_id, 'same_payload', v_same,
                                           'original_status', v_status), v_is_test);
  if v_integration is not null then
    update public.integrations set last_received_at = now(), last_activity_at = now()
     where id = v_integration;
  end if;
  return query select v_id, 'duplicate'::text, v_status;
end $$;

-- 11.2 Transición de estado con auditoría: validated | rejected | processing | processed
--      (failed y descartes se hacen con record_failure / resolve_failure_manually;
--       la salida de failed se hace con claim_retries)
create function public.set_order_status(
  p_org uuid, p_order uuid, p_new public.order_status, p_run_id text,
  p_rejection_code text default null, p_reason text default null,
  p_details jsonb default '{}'::jsonb,
  p_validation_result jsonb default null, p_normalized jsonb default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype; f public.failed_orders%rowtype; v_event public.audit_event;
begin
  if p_new in ('received', 'failed', 'discarded') then
    raise exception 'estado % no se fija con set_order_status', p_new;
  end if;
  if p_new = 'rejected' and (p_rejection_code is null or p_reason is null) then
    raise exception 'un rechazo requiere rejection_code y reason';
  end if;

  select * into o from public.orders where id = p_order and organization_id = p_org for no key update;
  if not found then raise exception 'pedido % no existe en la organización %', p_order, p_org; end if;
  if o.status = 'failed' then
    raise exception 'el pedido está en failed: debe retomarse con claim_retries';
  end if;

  update public.orders set
    status = p_new,
    rejection_code   = case when p_new = 'rejected' then p_rejection_code else rejection_code end,
    rejection_reason = case when p_new = 'rejected' then p_reason else rejection_reason end,
    validation_result = coalesce(p_validation_result, validation_result),
    normalized        = coalesce(p_normalized, normalized),
    validated_at          = case when p_new = 'validated'  then now() else validated_at end,
    processing_started_at = case when p_new = 'processing' then now() else processing_started_at end,
    processed_at          = case when p_new = 'processed'  then now() else processed_at end
  where id = o.id;   -- el trigger orders_guard valida la transición

  v_event := case p_new
    when 'validated'  then 'ORDER_VALIDATED'::public.audit_event
    when 'rejected'   then 'ORDER_REJECTED'
    when 'processing' then 'ORDER_PROCESSING'
    when 'processed'  then 'ORDER_PROCESSED' end;
  perform public._audit(o.organization_id, v_event, o.id, o.source, o.external_id, p_run_id, 'n8n', null,
    null, null,
    coalesce(p_details, '{}'::jsonb)
      || jsonb_strip_nulls(jsonb_build_object('reason', p_reason, 'rejection_code', p_rejection_code)),
    o.is_test);

  -- Un reintento que llega a un estado final cierra su caso de fallo en la misma transacción
  if p_new in ('processed', 'rejected') then
    select * into f from public.failed_orders where order_id = o.id and status = 'retrying' for no key update;
    if found then
      update public.failed_orders
         set status = 'resolved', resolved_at = now(), resolution_type = 'retry_completed',
             lease_owner = null, lease_expires_at = null
       where id = f.id;
      update public.failed_order_attempts set outcome = 'succeeded', finished_at = now()
       where failed_order_id = f.id and outcome = 'in_progress';
      perform public._audit(o.organization_id, 'RETRY_SUCCEEDED'::public.audit_event, o.id, o.source,
        o.external_id, p_run_id, 'n8n', null, null, null,
        jsonb_build_object('failed_order_id', f.id, 'retry_count', f.retry_count, 'final_status', p_new), o.is_test);
    end if;
  end if;
end $$;

-- 11.3 Registrar un fallo: transición del pedido + caso + intento + auditoría, atómico
create function public.record_failure(
  p_org uuid, p_order uuid, p_stage text, p_error_class public.error_class,
  p_error_code text, p_error_message text, p_run_id text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype; f public.failed_orders%rowtype;
  v_id uuid; v_attempt int; v_status public.failed_status; v_reason text; v_next timestamptz;
  v_msg text := left(coalesce(p_error_message, ''), 2000);
  v_exhausted boolean := false;
begin
  select * into o from public.orders where id = p_order and organization_id = p_org for no key update;
  if not found then raise exception 'pedido % no existe en la organización %', p_order, p_org; end if;
  if o.status in ('processed', 'rejected', 'discarded') then
    raise exception 'pedido en estado terminal (%): no admite fallos', o.status;
  end if;

  select * into f from public.failed_orders where order_id = o.id and status <> 'resolved' for no key update;

  if not found then
    if p_error_class = 'permanent' then
      v_status := 'abandoned'; v_reason := 'permanent_error'; v_next := null;
    else
      v_status := 'pending'; v_reason := null; v_next := now() + public.retry_backoff(0);
    end if;
    insert into public.failed_orders (organization_id, order_id, stage, error_class, error_code,
              error_message, status, abandoned_reason, next_retry_at, run_id)
    values (p_org, o.id, p_stage, p_error_class, p_error_code, v_msg, v_status, v_reason, v_next, p_run_id)
    returning id into v_id;
    insert into public.failed_order_attempts (organization_id, failed_order_id, attempt_no, trigger_type,
              stage, outcome, error_class, error_code, error_message, run_id, finished_at)
    values (p_org, v_id, 1, 'initial', p_stage, 'failed', p_error_class, p_error_code, v_msg, p_run_id, now());
    v_attempt := 1;
  else
    v_id := f.id;
    if f.status = 'retrying' then
      update public.failed_order_attempts
         set outcome = 'failed', stage = p_stage, error_class = p_error_class, error_code = p_error_code,
             error_message = v_msg, run_id = p_run_id, finished_at = now()
       where failed_order_id = f.id and outcome = 'in_progress'
      returning attempt_no into v_attempt;
    end if;
    if v_attempt is null then   -- fallo sin reintento en curso: queda registrado igualmente
      select coalesce(max(attempt_no), 0) + 1 into v_attempt
        from public.failed_order_attempts where failed_order_id = f.id;
      insert into public.failed_order_attempts (organization_id, failed_order_id, attempt_no, trigger_type,
                stage, outcome, error_class, error_code, error_message, run_id, finished_at)
      values (p_org, f.id, v_attempt, 'auto', p_stage, 'failed', p_error_class, p_error_code, v_msg, p_run_id, now());
    end if;

    if p_error_class = 'permanent' then
      v_status := 'abandoned'; v_reason := 'permanent_error'; v_next := null;
    elsif f.retry_count >= f.max_retries then
      v_status := 'abandoned'; v_reason := 'max_retries'; v_next := null;
      v_exhausted := (f.status <> 'abandoned');
    else
      v_status := 'pending'; v_reason := null; v_next := now() + public.retry_backoff(f.retry_count);
    end if;
    update public.failed_orders
       set stage = p_stage, error_class = p_error_class, error_code = p_error_code, error_message = v_msg,
           run_id = p_run_id, last_error_at = now(), status = v_status, abandoned_reason = v_reason,
           next_retry_at = v_next, lease_owner = null, lease_expires_at = null
     where id = f.id;
  end if;

  if o.status <> 'failed' then
    update public.orders set status = 'failed' where id = o.id;
  end if;

  perform public._audit(o.organization_id, 'ERROR'::public.audit_event, o.id, o.source, o.external_id,
    p_run_id, 'n8n', null, null, null,
    jsonb_build_object('failed_order_id', v_id, 'attempt_no', v_attempt, 'stage', p_stage,
                       'error_class', p_error_class, 'code', p_error_code, 'message', v_msg,
                       'next_status', v_status), o.is_test);
  if v_exhausted then
    perform public._audit(o.organization_id, 'RETRY_EXHAUSTED'::public.audit_event, o.id, o.source,
      o.external_id, p_run_id, 'n8n', null, null, null,
      jsonb_build_object('failed_order_id', v_id, 'max_retries', f.max_retries), o.is_test);
  end if;
  return v_id;
end $$;

-- 11.4 Reclamar reintentos (para el workflow programado de n8n). Atómico y sin carreras:
--      FOR NO KEY UPDATE SKIP LOCKED + lease de 15 min (si el worker muere, el lease vence).
create function public.claim_retries(p_run_id text, p_limit int default 10, p_org uuid default null)
returns table (failed_order_id uuid, org_id uuid, order_id uuid, stage text,
               resume_status public.order_status, attempt_no int, trigger_type public.attempt_trigger)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  c record; o public.orders%rowtype; f public.failed_orders%rowtype;
  v_resume public.order_status; v_trig public.attempt_trigger; v_n int;
begin
  for c in
    select fo.id, fo.order_id
      from public.failed_orders fo
      join public.organizations og on og.id = fo.organization_id
     where og.is_active
       and (p_org is null or fo.organization_id = p_org)
       and ((fo.status in ('pending', 'retry_requested') and fo.next_retry_at <= now())
         or (fo.status = 'retrying' and fo.lease_expires_at < now()))
     order by coalesce(fo.next_retry_at, fo.lease_expires_at)
     limit least(greatest(coalesce(p_limit, 10), 1), 50)
  loop
    -- orden de bloqueo: pedido -> caso (igual que record_failure)
    select * into o from public.orders where id = c.order_id for no key update skip locked;
    if not found then continue; end if;
    select * into f from public.failed_orders
     where id = c.id
       and ((status in ('pending', 'retry_requested') and next_retry_at <= now())
         or (status = 'retrying' and lease_expires_at < now()))
     for no key update skip locked;
    if not found then continue; end if;

    if f.status = 'retrying' then   -- el worker anterior no reportó resultado
      update public.failed_order_attempts
         set outcome = 'failed', error_code = coalesce(error_code, 'lease_expired'),
             error_message = coalesce(error_message, 'El intento anterior no reportó resultado'),
             finished_at = now()
       where failed_order_id = f.id and outcome = 'in_progress';
      if f.retry_count >= f.max_retries then
        update public.failed_orders
           set status = 'abandoned', abandoned_reason = 'max_retries', lease_owner = null,
               lease_expires_at = null, next_retry_at = null
         where id = f.id;
        perform public._audit(o.organization_id, 'RETRY_EXHAUSTED'::public.audit_event, o.id, o.source,
          o.external_id, p_run_id, 'n8n', null, null, null,
          jsonb_build_object('failed_order_id', f.id, 'reason', 'lease_expired'), o.is_test);
        continue;
      end if;
    end if;

    v_trig := case when f.status = 'retry_requested' then 'manual'::public.attempt_trigger
                   else 'auto'::public.attempt_trigger end;
    v_resume := o.status;
    if o.status = 'failed' then
      v_resume := case f.stage when 'processing' then 'validated'::public.order_status
                               else 'received'::public.order_status end;
      update public.orders set status = v_resume where id = o.id;
    end if;

    select coalesce(max(a.attempt_no), 0) + 1 into v_n
      from public.failed_order_attempts a where a.failed_order_id = f.id;

    update public.failed_orders
       set status = 'retrying', retry_count = retry_count + 1, next_retry_at = null,
           lease_owner = p_run_id, lease_expires_at = now() + interval '15 minutes'
     where id = f.id;
    insert into public.failed_order_attempts (organization_id, failed_order_id, attempt_no, trigger_type,
              stage, outcome, run_id, requested_by)
    values (f.organization_id, f.id, v_n, v_trig, f.stage, 'in_progress', p_run_id,
            case when v_trig = 'manual' then f.retry_requested_by end);

    perform public._audit(o.organization_id, 'RETRY_STARTED'::public.audit_event, o.id, o.source,
      o.external_id, p_run_id, 'n8n', null, null, null,
      jsonb_build_object('failed_order_id', f.id, 'attempt_no', v_n, 'trigger', v_trig,
                         'stage', f.stage, 'resume_status', v_resume), o.is_test);

    failed_order_id := f.id; org_id := f.organization_id; order_id := o.id; stage := f.stage;
    resume_status := v_resume; attempt_no := v_n; trigger_type := v_trig;
    return next;
  end loop;
end $$;

-- 11.5 Salud de integración (heartbeat / error de conexión reportado por n8n)
create function public.report_integration_health(
  p_org uuid, p_integration uuid, p_ok boolean, p_message text default null
) returns public.health_status language plpgsql security definer set search_path = '' as $$
declare i public.integrations%rowtype; v_n int; v_st public.health_status;
begin
  select * into i from public.integrations
   where id = p_integration and organization_id = p_org for no key update;
  if not found then raise exception 'integración inexistente'; end if;
  if not i.is_active then return 'inactive'; end if;
  if p_ok then
    update public.integrations
       set last_activity_at = now(), consecutive_errors = 0, health_status = 'healthy'
     where id = i.id;
    return 'healthy';
  end if;
  v_n := i.consecutive_errors + 1;
  v_st := case when v_n >= 3 then 'down' else 'degraded' end;
  update public.integrations
     set last_activity_at = now(), last_error_at = now(), last_error_message = left(p_message, 500),
         consecutive_errors = v_n, health_status = v_st
   where id = i.id;
  return v_st;
end $$;

-- 11.6 Secretos de integración (Vault). Nunca se devuelven al frontend.
create function public.set_integration_secret(p_org uuid, p_integration uuid, p_secret text, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_name text := public.integration_secret_name(p_org, p_integration); v_vid uuid;
begin
  if p_secret is null or length(p_secret) = 0 then raise exception 'secreto vacío'; end if;
  if not exists (select 1 from public.organization_members m
                  where m.organization_id = p_org and m.user_id = p_actor
                    and m.role = 'admin' and m.status = 'active') then
    raise exception 'actor no autorizado' using errcode = '42501';
  end if;
  if not exists (select 1 from public.integrations i where i.id = p_integration and i.organization_id = p_org) then
    raise exception 'integración inexistente en la organización';
  end if;
  select s.id into v_vid from vault.secrets s where s.name = v_name;
  if v_vid is null then
    perform vault.create_secret(p_secret, v_name, 'NEXORA integration credential');
  else
    perform vault.update_secret(v_vid, p_secret);
  end if;
  update public.integrations set has_secret = true where id = p_integration;
  perform public._audit(p_org, 'INTEGRATION_SECRET_ROTATED'::public.audit_event, null, null, null, null,
                        'user', p_actor, 'integration', p_integration::text);   -- sin valor del secreto
end $$;

create function public.get_integration_secret(p_org uuid, p_integration uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_secret text;
begin
  if not exists (select 1 from public.integrations i where i.id = p_integration and i.organization_id = p_org) then
    raise exception 'integración inexistente en la organización';
  end if;
  select d.decrypted_secret into v_secret from vault.decrypted_secrets d
   where d.name = public.integration_secret_name(p_org, p_integration);
  return v_secret;     -- SOLO service_role (n8n / Edge Functions). CONFIRMAR: ¿credencial nativa de n8n en su lugar?
end $$;

-- 11.7 Retención: sustituye el payload de pedidos terminales antiguos (el hash se conserva)
create function public.purge_order_payloads(p_org uuid, p_before timestamptz, p_limit int default 1000)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_n int; v_d int;
begin
  update public.orders
     set payload = '{"_purged": true}'::jsonb, normalized = null, payload_purged_at = now()
   where id in (select o.id from public.orders o
                 where o.organization_id = p_org and o.received_at < p_before
                   and o.payload_purged_at is null and o.status in ('processed', 'rejected', 'discarded')
                 order by o.received_at limit least(greatest(coalesce(p_limit, 1000), 1), 5000));
  get diagnostics v_n = row_count;
  update public.duplicate_attempts set payload = null
   where organization_id = p_org and received_at < p_before and payload is not null;
  get diagnostics v_d = row_count;
  if v_n > 0 or v_d > 0 then
    perform public._audit(p_org, 'PAYLOAD_PURGED'::public.audit_event, null, null, null, null, 'system',
      null, null, null, jsonb_build_object('orders', v_n, 'duplicate_payloads', v_d, 'before', p_before));
  end if;
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- 12. Reintentos y resolución desde el dashboard (admin / operator)
-- ---------------------------------------------------------------------
create function public._request_retry_internal(p_failed uuid, p_note text, p_delay interval)
returns text language plpgsql security definer set search_path = '' as $$
declare f public.failed_orders%rowtype; v_ord record;
begin
  select * into f from public.failed_orders where id = p_failed for no key update;
  if not found or not public.has_org_role(f.organization_id, array['admin', 'operator']::public.org_role[]) then
    return 'no autorizado';
  end if;
  if f.status not in ('pending', 'abandoned') then
    return 'estado no reintentable: ' || f.status;     -- retrying / retry_requested / resolved
  end if;
  update public.failed_orders
     set status = 'retry_requested', next_retry_at = now() + p_delay,
         max_retries = greatest(max_retries, retry_count + 1),   -- permite 1 intento extra si estaba agotado
         abandoned_reason = null, retry_requested_by = (select auth.uid()), retry_requested_at = now()
   where id = f.id;
  select o.source, o.external_id, o.is_test into v_ord from public.orders o where o.id = f.order_id;
  perform public._audit(f.organization_id, 'RETRY_REQUESTED'::public.audit_event, f.order_id, v_ord.source,
    v_ord.external_id, null, 'user', (select auth.uid()), null, null,
    jsonb_build_object('failed_order_id', f.id, 'previous_status', f.status, 'note', p_note), v_ord.is_test);
  return null;
end $$;

create function public.request_retry(p_failed uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_err text;
begin
  v_err := public._request_retry_internal(p_failed, p_note, interval '0');
  if v_err is not null then raise exception '%', v_err using errcode = '42501'; end if;
end $$;

-- Reintento masivo CONTROLADO: máx. 100 por llamada, escalonado 2 s entre casos
create function public.request_retry_bulk(p_ids uuid[], p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_i int := 0; v_err text; v_ok int := 0; v_skipped jsonb := '[]'::jsonb;
begin
  if p_ids is null or cardinality(p_ids) = 0 then raise exception 'lista vacía'; end if;
  if cardinality(p_ids) > 100 then raise exception 'máximo 100 casos por solicitud'; end if;
  foreach v_id in array p_ids loop
    v_err := public._request_retry_internal(v_id, p_note, v_i * interval '2 seconds');
    if v_err is null then v_ok := v_ok + 1; v_i := v_i + 1;
    else v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', v_err); end if;
  end loop;
  return jsonb_build_object('requested', v_ok, 'skipped', v_skipped);
end $$;

-- Resolución manual: procesado a mano o descartado, con nota obligatoria
create function public.resolve_failure_manually(p_failed uuid, p_resolution text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_ord uuid; v_org uuid; o public.orders%rowtype; f public.failed_orders%rowtype;
begin
  if p_resolution not in ('manually_processed', 'discarded') then raise exception 'resolución inválida'; end if;
  if length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'la nota de resolución es obligatoria (mín. 5 caracteres)'; end if;
  select order_id, organization_id into v_ord, v_org from public.failed_orders where id = p_failed;
  if not found or not public.has_org_role(v_org, array['admin', 'operator']::public.org_role[]) then
    raise exception 'no autorizado' using errcode = '42501';
  end if;
  select * into o from public.orders where id = v_ord for no key update;           -- pedido primero
  select * into f from public.failed_orders where id = p_failed for no key update;  -- luego el caso
  if f.status in ('resolved', 'retrying') then
    raise exception 'el caso está en estado % y no puede resolverse manualmente', f.status;
  end if;
  if o.status = 'failed' then
    update public.orders
       set status = case p_resolution when 'manually_processed' then 'processed'::public.order_status
                                      else 'discarded'::public.order_status end,
           processed_at = case when p_resolution = 'manually_processed' then now() else processed_at end
     where id = o.id;
  end if;
  update public.failed_orders
     set status = 'resolved', resolved_at = now(), resolved_by = (select auth.uid()),
         resolution_type = p_resolution, resolution_note = p_note, next_retry_at = null,
         lease_owner = null, lease_expires_at = null, abandoned_reason = null
   where id = f.id;
  perform public._audit(v_org, 'FAILURE_RESOLVED_MANUALLY'::public.audit_event, o.id, o.source, o.external_id,
    null, 'user', (select auth.uid()), null, null,
    jsonb_build_object('failed_order_id', f.id, 'resolution', p_resolution, 'note', p_note), o.is_test);
end $$;

-- ---------------------------------------------------------------------
-- 13. Administración de empresas, usuarios e integraciones
--     (toda mutación administrativa pasa por aquí: valida rol + MFA y deja auditoría)
-- ---------------------------------------------------------------------
create function public.get_my_memberships()
returns table (organization_id uuid, name text, slug text, role public.org_role,
               member_status public.member_status, org_active boolean, is_test boolean)
language sql stable security definer set search_path = '' as $$
  select o.id, o.name, o.slug, m.role, m.status, o.is_active, o.is_test
    from public.organization_members m join public.organizations o on o.id = m.organization_id
   where m.user_id = (select auth.uid()) order by o.name;
$$;

create function public.change_member_role(p_org uuid, p_user uuid, p_role public.org_role) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old public.org_role;
begin
  perform public._require_org_admin(p_org);
  select role into v_old from public.organization_members where organization_id = p_org and user_id = p_user;
  if not found then raise exception 'el usuario no es miembro de la organización'; end if;
  update public.organization_members set role = p_role where organization_id = p_org and user_id = p_user;
  perform public._audit(p_org, 'USER_ROLE_CHANGED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'member', p_user::text, jsonb_build_object('old_role', v_old, 'new_role', p_role));
end $$;

create function public.set_member_status(p_org uuid, p_user uuid, p_status public.member_status) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old public.member_status;
begin
  perform public._require_org_admin(p_org);
  if p_status not in ('active', 'suspended') then raise exception 'estado inválido (use active o suspended)'; end if;
  select status into v_old from public.organization_members where organization_id = p_org and user_id = p_user;
  if not found then raise exception 'el usuario no es miembro de la organización'; end if;
  if v_old = 'invited' and p_status = 'active' then
    raise exception 'una invitación solo se activa cuando el usuario la acepta';
  end if;
  update public.organization_members set status = p_status where organization_id = p_org and user_id = p_user;
  perform public._audit(p_org,
    case when p_status = 'suspended' then 'MEMBER_SUSPENDED'::public.audit_event
         else 'MEMBER_REACTIVATED'::public.audit_event end,
    null, null, null, null, 'user', (select auth.uid()), 'member', p_user::text,
    jsonb_build_object('old_status', v_old, 'new_status', p_status));
end $$;

create function public.remove_member(p_org uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_org_admin(p_org);
  delete from public.organization_members where organization_id = p_org and user_id = p_user;
  if not found then raise exception 'el usuario no es miembro de la organización'; end if;
  perform public._audit(p_org, 'MEMBER_REMOVED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'member', p_user::text);
end $$;

-- Invitación: la ejecuta una Edge Function (service_role) DESPUÉS de crear el usuario con
-- auth.admin.inviteUserByEmail y de verificar que quien invita tiene sesión aal2.
create function public.invite_member(p_org uuid, p_user uuid, p_role public.org_role, p_actor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_active boolean;
begin
  select is_active into v_active from public.organizations where id = p_org;
  if v_active is not true then raise exception 'organización inexistente o suspendida'; end if;
  if not exists (select 1 from public.organization_members m where m.organization_id = p_org
                    and m.user_id = p_actor and m.role = 'admin' and m.status = 'active') then
    raise exception 'actor no autorizado' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'usuario inexistente'; end if;
  insert into public.organization_members (organization_id, user_id, role, status, invited_by, invited_at,
                                           invitation_expires_at)
  values (p_org, p_user, p_role, 'invited', p_actor, now(), now() + interval '7 days')
  on conflict (organization_id, user_id) do update
     set role = excluded.role, invited_by = excluded.invited_by, invited_at = now(),
         invitation_expires_at = now() + interval '7 days'
   where public.organization_members.status = 'invited';
  if not found then raise exception 'el usuario ya es miembro de la organización'; end if;
  perform public._audit(p_org, 'MEMBER_INVITED'::public.audit_event, null, null, null, null, 'user', p_actor,
    'member', p_user::text, jsonb_build_object('role', p_role));
end $$;

create function public.accept_invitation(p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.organization_members m
     set status = 'active', accepted_at = now()
    from public.organizations o
   where m.organization_id = p_org and m.user_id = (select auth.uid()) and m.status = 'invited'
     and m.invitation_expires_at > now() and o.id = m.organization_id and o.is_active;
  if not found then raise exception 'invitación inexistente, vencida o empresa suspendida'; end if;
  perform public._audit(p_org, 'MEMBER_ADDED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'member', (select auth.uid())::text);
end $$;

create function public.update_organization_settings(
  p_org uuid, p_name text default null, p_timezone text default null, p_settings jsonb default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_org_admin(p_org);
  if p_timezone is not null and not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    raise exception 'zona horaria inválida: %', p_timezone;
  end if;
  update public.organizations
     set name = coalesce(nullif(btrim(p_name), ''), name),
         timezone = coalesce(p_timezone, timezone),
         settings = coalesce(p_settings, settings)
   where id = p_org;
  perform public._audit(p_org, 'ORG_UPDATED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'organization', p_org::text,
    jsonb_strip_nulls(jsonb_build_object('name', p_name, 'timezone', p_timezone)));
end $$;

create function public.create_integration(
  p_org uuid, p_provider text, p_name text, p_config jsonb default '{}'::jsonb,
  p_expected_interval_minutes int default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform public._require_org_admin(p_org);
  insert into public.integrations (organization_id, provider, name, config, expected_interval_minutes, created_by)
  values (p_org, p_provider, p_name, coalesce(p_config, '{}'::jsonb), p_expected_interval_minutes, (select auth.uid()))
  returning id into v_id;
  perform public._audit(p_org, 'INTEGRATION_CREATED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'integration', v_id::text, jsonb_build_object('provider', p_provider, 'name', p_name));
  return v_id;
end $$;

create function public.update_integration(
  p_org uuid, p_id uuid, p_name text default null, p_config jsonb default null,
  p_expected_interval_minutes int default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_org_admin(p_org);
  update public.integrations
     set name = coalesce(nullif(btrim(p_name), ''), name), config = coalesce(p_config, config),
         expected_interval_minutes = coalesce(p_expected_interval_minutes, expected_interval_minutes)
   where id = p_id and organization_id = p_org;
  if not found then raise exception 'integración inexistente'; end if;
  perform public._audit(p_org, 'INTEGRATION_UPDATED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'integration', p_id::text,
    jsonb_build_object('name_changed', p_name is not null, 'config_changed', p_config is not null));
end $$;

create function public.set_integration_active(p_org uuid, p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_org_admin(p_org);
  update public.integrations
     set is_active = p_active,
         health_status = case when p_active then 'unknown'::public.health_status
                              else 'inactive'::public.health_status end
   where id = p_id and organization_id = p_org;
  if not found then raise exception 'integración inexistente'; end if;
  perform public._audit(p_org,
    case when p_active then 'INTEGRATION_ACTIVATED'::public.audit_event
         else 'INTEGRATION_DEACTIVATED'::public.audit_event end,
    null, null, null, null, 'user', (select auth.uid()), 'integration', p_id::text);
end $$;

create function public.create_order_source(
  p_org uuid, p_source_key text, p_name text, p_integration_id uuid default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform public._require_org_admin(p_org);
  insert into public.order_sources (organization_id, integration_id, source_key, name)
  values (p_org, p_integration_id, upper(btrim(p_source_key)), p_name) returning id into v_id;
  perform public._audit(p_org, 'SOURCE_CREATED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'source', v_id::text, jsonb_build_object('source_key', upper(btrim(p_source_key))));
  return v_id;
end $$;

create function public.set_order_source_active(p_org uuid, p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_org_admin(p_org);
  update public.order_sources set is_active = p_active where id = p_id and organization_id = p_org;
  if not found then raise exception 'fuente inexistente'; end if;
  perform public._audit(p_org, 'SOURCE_UPDATED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'source', p_id::text, jsonb_build_object('is_active', p_active));
end $$;

create function public.update_alert_rule(
  p_org uuid, p_type public.alert_type, p_enabled boolean default true,
  p_severity public.alert_severity default null, p_threshold int default null,
  p_window_minutes int default null, p_cooldown_minutes int default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._require_org_admin(p_org);
  insert into public.alert_rules (organization_id, alert_type, enabled, severity, threshold, window_minutes,
                                  cooldown_minutes, updated_by)
  values (p_org, p_type, coalesce(p_enabled, true), p_severity, p_threshold, p_window_minutes,
          p_cooldown_minutes, (select auth.uid()))
  on conflict (organization_id, alert_type) do update
     set enabled = excluded.enabled, severity = excluded.severity, threshold = excluded.threshold,
         window_minutes = excluded.window_minutes, cooldown_minutes = excluded.cooldown_minutes,
         updated_by = excluded.updated_by;
  perform public._audit(p_org, 'ALERT_RULE_UPDATED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'alert_rule', p_type::text,
    jsonb_strip_nulls(jsonb_build_object('enabled', p_enabled, 'severity', p_severity,
                      'threshold', p_threshold, 'window_minutes', p_window_minutes,
                      'cooldown_minutes', p_cooldown_minutes)));
end $$;

-- 13.x Plataforma (super-administrador). Se invocan desde Edge Functions con service_role,
--      que verifican sesión aal2 del superadmin y pasan p_actor.
create function public.create_organization(
  p_name text, p_slug text, p_timezone text, p_is_test boolean, p_first_admin uuid, p_actor uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  if not exists (select 1 from public.platform_admins where user_id = p_actor) then
    raise exception 'actor no es superadministrador' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_first_admin) then
    raise exception 'el primer administrador debe existir (créelo antes con Auth)';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = coalesce(p_timezone, 'UTC')) then
    raise exception 'zona horaria inválida';
  end if;
  insert into public.organizations (name, slug, timezone, is_test)
  values (p_name, p_slug, coalesce(p_timezone, 'UTC'), coalesce(p_is_test, false)) returning id into v_org;
  insert into public.organization_members (organization_id, user_id, role, status, invited_by, invited_at,
                                           invitation_expires_at)
  values (v_org, p_first_admin, 'admin', 'invited', p_actor, now(), now() + interval '14 days');
  perform public._audit(v_org, 'ORG_CREATED'::public.audit_event, null, null, null, null, 'platform_admin',
    p_actor, 'organization', v_org::text, jsonb_build_object('slug', p_slug, 'is_test', coalesce(p_is_test, false)));
  perform public._audit(v_org, 'MEMBER_INVITED'::public.audit_event, null, null, null, null, 'platform_admin',
    p_actor, 'member', p_first_admin::text, jsonb_build_object('role', 'admin'));
  return v_org;
end $$;

create function public.set_organization_active(p_org uuid, p_active boolean, p_actor uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.platform_admins where user_id = p_actor) then
    raise exception 'actor no es superadministrador' using errcode = '42501';
  end if;
  if not p_active and length(btrim(coalesce(p_reason, ''))) < 5 then
    raise exception 'el motivo de suspensión es obligatorio';
  end if;
  update public.organizations
     set is_active = p_active, suspended_at = case when p_active then null else now() end
   where id = p_org;
  if not found then raise exception 'organización inexistente'; end if;
  perform public._audit(p_org,
    case when p_active then 'ORG_REACTIVATED'::public.audit_event else 'ORG_SUSPENDED'::public.audit_event end,
    null, null, null, null, 'platform_admin', p_actor, 'organization', p_org::text,
    jsonb_build_object('reason', p_reason));
end $$;

-- Vista agregada para el superadmin: solo conteos, nunca contenido de pedidos.
create function public.platform_overview()
returns table (organization_id uuid, name text, slug text, is_active boolean, is_test boolean,
               active_members bigint, orders_24h bigint, open_failures bigint, open_alerts bigint,
               last_order_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_platform_admin() or not public.is_aal2() then
    raise exception 'no autorizado' using errcode = '42501';
  end if;
  return query
  select o.id, o.name, o.slug, o.is_active, o.is_test,
    (select count(*) from public.organization_members m where m.organization_id = o.id and m.status = 'active'),
    (select count(*) from public.orders x where x.organization_id = o.id and x.received_at >= now() - interval '24 hours'),
    (select count(*) from public.failed_orders f where f.organization_id = o.id and f.status <> 'resolved'),
    (select count(*) from public.alerts a where a.organization_id = o.id and a.status in ('open', 'acknowledged')),
    (select max(x.received_at) from public.orders x where x.organization_id = o.id)
  from public.organizations o order by o.name;
end $$;

-- ---------------------------------------------------------------------
-- 14. Alertas
-- ---------------------------------------------------------------------
-- Evaluación periódica (n8n programado o pg_cron, cada 1-5 min). Devuelve nº de alertas NUEVAS.
create function public.evaluate_alerts(p_org uuid default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  r record; x record; v_rule record; v_keys text[]; v_total int := 0; v_n int; v_id uuid;
  v_sev public.alert_severity; v_sample uuid[]; v_oldest timestamptz;
begin
  for r in select id from public.organizations where is_active and (p_org is null or id = p_org) loop
    if not pg_try_advisory_xact_lock(hashtextextended('nexora.evaluate_alerts:' || r.id::text, 0)) then
      continue;   -- otra evaluación en curso para esta empresa
    end if;

    -- a) Acumulación de errores
    select * into v_rule from public.get_alert_rule(r.id, 'error_accumulation'); v_keys := '{}';
    if v_rule.enabled then
      select count(*) into v_n from public.failed_order_attempts a
       where a.organization_id = r.id and a.outcome = 'failed'
         and a.finished_at >= now() - make_interval(mins => v_rule.window_minutes);
      if v_n >= v_rule.threshold then
        v_keys := array['error_accumulation'];
        v_id := public.raise_alert(r.id, 'error_accumulation', v_rule.severity, 'error_accumulation',
          'Acumulación de errores',
          v_n || ' intentos fallidos en los últimos ' || v_rule.window_minutes || ' minutos.',
          null, null, 'Revise el Centro de errores filtrando por la última hora y busque una causa común.',
          jsonb_build_object('failed_attempts', v_n, 'window_minutes', v_rule.window_minutes), v_rule.cooldown_minutes);
        if v_id is not null then v_total := v_total + 1; end if;
      end if;
    end if;
    perform public._close_stale_alerts(r.id, 'error_accumulation', v_keys);

    -- b) Integraciones inactivas (sin recepción dentro del intervalo esperado)
    select * into v_rule from public.get_alert_rule(r.id, 'integration_inactive'); v_keys := '{}';
    if v_rule.enabled then
      for x in select i.id, i.name, i.expected_interval_minutes as mins,
                      coalesce(i.last_received_at, i.created_at) as ref
                 from public.integrations i
                where i.organization_id = r.id and i.is_active and i.expected_interval_minutes is not null
                  and coalesce(i.last_received_at, i.created_at) < now() - make_interval(mins => i.expected_interval_minutes)
      loop
        v_keys := v_keys || ('integration_inactive:' || x.id);
        v_id := public.raise_alert(r.id, 'integration_inactive', v_rule.severity, 'integration_inactive:' || x.id,
          'Integración inactiva: ' || x.name,
          'Sin pedidos recibidos desde ' || to_char(x.ref at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC (esperado cada ' || x.mins || ' min).',
          'integration', x.id::text, 'Verifique la conexión con la plataforma de origen y el workflow de n8n.',
          jsonb_build_object('last_received_at', x.ref, 'expected_interval_minutes', x.mins), v_rule.cooldown_minutes);
        if v_id is not null then v_total := v_total + 1; end if;
      end loop;
    end if;
    perform public._close_stale_alerts(r.id, 'integration_inactive', v_keys);

    -- c) Pedidos estancados (agregada por empresa)
    select * into v_rule from public.get_alert_rule(r.id, 'order_stuck'); v_keys := '{}';
    if v_rule.enabled then
      select count(*), min(o.status_changed_at), (array_agg(o.id order by o.status_changed_at))[1:5]
        into v_n, v_oldest, v_sample
        from public.orders o
       where o.organization_id = r.id and o.status in ('received', 'validated', 'processing')
         and o.status_changed_at < now() - make_interval(mins => v_rule.window_minutes);
      if v_n >= v_rule.threshold then
        v_keys := array['order_stuck'];
        v_id := public.raise_alert(r.id, 'order_stuck', v_rule.severity, 'order_stuck', 'Pedidos estancados',
          v_n || ' pedidos llevan más de ' || v_rule.window_minutes || ' minutos sin avanzar de estado.',
          null, null, 'Abra el listado de pedidos filtrado por estados pendientes ordenado por antigüedad.',
          jsonb_build_object('count', v_n, 'oldest_status_change', v_oldest, 'sample_order_ids', v_sample),
          v_rule.cooldown_minutes);
        if v_id is not null then v_total := v_total + 1; end if;
      end if;
    end if;
    perform public._close_stale_alerts(r.id, 'order_stuck', v_keys);

    -- d) Reintentos agotados (estado actual, agregada). Se cierra sola al resolverse los casos.
    select * into v_rule from public.get_alert_rule(r.id, 'retries_exhausted'); v_keys := '{}';
    if v_rule.enabled then
      select count(*), (array_agg(f.order_id order by f.last_error_at desc))[1:5] into v_n, v_sample
        from public.failed_orders f
       where f.organization_id = r.id and f.status = 'abandoned' and f.abandoned_reason = 'max_retries';
      if v_n >= v_rule.threshold then
        v_keys := array['retries_exhausted'];
        v_id := public.raise_alert(r.id, 'retries_exhausted', v_rule.severity, 'retries_exhausted',
          'Reintentos agotados', v_n || ' pedidos agotaron sus reintentos y requieren intervención manual.',
          null, null, 'Revise cada caso en el Centro de errores: reintente manualmente o resuélvalo con una nota.',
          jsonb_build_object('count', v_n, 'sample_order_ids', v_sample), v_rule.cooldown_minutes);
        if v_id is not null then v_total := v_total + 1; end if;
      end if;
    end if;
    perform public._close_stale_alerts(r.id, 'retries_exhausted', v_keys);

    -- e) Errores repetitivos (misma etapa + código)
    select * into v_rule from public.get_alert_rule(r.id, 'repeated_error'); v_keys := '{}';
    if v_rule.enabled then
      for x in select a.stage, coalesce(a.error_code, '-') as code, count(*) as n, max(a.error_message) as msg
                 from public.failed_order_attempts a
                where a.organization_id = r.id and a.outcome = 'failed'
                  and a.finished_at >= now() - make_interval(mins => v_rule.window_minutes)
                group by a.stage, coalesce(a.error_code, '-') having count(*) >= v_rule.threshold
      loop
        v_keys := v_keys || ('repeated_error:' || x.stage || ':' || x.code);
        v_id := public.raise_alert(r.id, 'repeated_error', v_rule.severity, 'repeated_error:' || x.stage || ':' || x.code,
          'Error repetitivo en ' || x.stage || ' (' || x.code || ')',
          x.n || ' fallos con el mismo código en ' || v_rule.window_minutes || ' minutos.',
          'error_signature', x.stage || ':' || x.code, 'Probable causa común: corrija la causa raíz antes de reintentar en masa.',
          jsonb_build_object('count', x.n, 'stage', x.stage, 'error_code', x.code, 'sample_message', left(x.msg, 300)),
          v_rule.cooldown_minutes);
        if v_id is not null then v_total := v_total + 1; end if;
      end loop;
    end if;
    perform public._close_stale_alerts(r.id, 'repeated_error', v_keys);

    -- f) Problemas de conexión (salud reportada por n8n)
    select * into v_rule from public.get_alert_rule(r.id, 'connection_problem'); v_keys := '{}';
    if v_rule.enabled then
      for x in select i.id, i.name, i.health_status, i.consecutive_errors, i.last_error_message
                 from public.integrations i
                where i.organization_id = r.id and i.is_active and i.health_status in ('degraded', 'down')
      loop
        v_keys := v_keys || ('connection_problem:' || x.id);
        v_sev := case when x.health_status = 'down' then 'critical'::public.alert_severity else v_rule.severity end;
        v_id := public.raise_alert(r.id, 'connection_problem', v_sev, 'connection_problem:' || x.id,
          'Problema de conexión: ' || x.name,
          'Estado ' || x.health_status || ' con ' || x.consecutive_errors || ' errores consecutivos.',
          'integration', x.id::text, 'Revise credenciales y disponibilidad del proveedor; rote la credencial si expiró.',
          jsonb_build_object('health_status', x.health_status, 'last_error', left(x.last_error_message, 300)),
          v_rule.cooldown_minutes);
        if v_id is not null then v_total := v_total + 1; end if;
      end loop;
    end if;
    perform public._close_stale_alerts(r.id, 'connection_problem', v_keys);

    -- g) Duplicados con contenido distinto (integridad de datos; NO se cierra sola)
    select * into v_rule from public.get_alert_rule(r.id, 'duplicate_conflict');
    if v_rule.enabled then
      for x in select o.id, o.external_id, o.source, o.last_duplicate_at
                 from public.orders o
                where o.organization_id = r.id and o.has_conflicting_duplicate
                  and o.last_duplicate_at >= now() - make_interval(mins => v_rule.window_minutes)
                order by o.last_duplicate_at desc limit 50
      loop
        v_id := public.raise_alert(r.id, 'duplicate_conflict', v_rule.severity, 'duplicate_conflict:' || x.id,
          'Duplicado con contenido distinto: ' || x.external_id,
          'El pedido ' || x.external_id || ' (' || x.source || ') volvió a llegar con contenido diferente.',
          'order', x.id::text, 'Compare ambos contenidos en el detalle del pedido y confirme con la tienda de origen.',
          jsonb_build_object('source', x.source, 'last_duplicate_at', x.last_duplicate_at), v_rule.cooldown_minutes);
        if v_id is not null then v_total := v_total + 1; end if;
      end loop;
    end if;
  end loop;
  return v_total;
end $$;

create function public.acknowledge_alert(p_alert uuid, p_assign_to uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.alerts%rowtype;
begin
  select * into a from public.alerts where id = p_alert for no key update;
  if not found or not public.has_org_role(a.organization_id, array['admin', 'operator']::public.org_role[]) then
    raise exception 'no autorizado' using errcode = '42501';
  end if;
  if a.status <> 'open' then raise exception 'la alerta ya está en estado %', a.status; end if;
  if p_assign_to is not null and not exists (
       select 1 from public.organization_members m where m.organization_id = a.organization_id
          and m.user_id = p_assign_to and m.status = 'active' and m.role in ('admin', 'operator')) then
    raise exception 'el responsable debe ser un admin/operador activo de la empresa';
  end if;
  update public.alerts
     set status = 'acknowledged', acknowledged_by = (select auth.uid()), acknowledged_at = now(),
         assigned_to = coalesce(p_assign_to, assigned_to)
   where id = a.id;
  perform public._audit(a.organization_id, 'ALERT_ACKNOWLEDGED'::public.audit_event, null, null, null, null,
    'user', (select auth.uid()), 'alert', a.id::text, jsonb_build_object('assigned_to', p_assign_to));
end $$;

create function public.resolve_alert(p_alert uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.alerts%rowtype;
begin
  select * into a from public.alerts where id = p_alert for no key update;
  if not found or not public.has_org_role(a.organization_id, array['admin', 'operator']::public.org_role[]) then
    raise exception 'no autorizado' using errcode = '42501';
  end if;
  if a.status not in ('open', 'acknowledged') then raise exception 'la alerta ya está en estado %', a.status; end if;
  update public.alerts
     set status = 'resolved', resolved_by = (select auth.uid()), resolved_at = now(), resolution_note = p_note
   where id = a.id;
  perform public._audit(a.organization_id, 'ALERT_RESOLVED'::public.audit_event, null, null, null, null,
    'user', (select auth.uid()), 'alert', a.id::text, jsonb_build_object('note', p_note));
end $$;

-- ---------------------------------------------------------------------
-- 15. Lectura: dashboard, reportes, búsqueda, línea de tiempo
--     Las funciones de métricas son SECURITY INVOKER: la RLS decide qué filas ve el usuario.
-- ---------------------------------------------------------------------

-- 15.1 Resumen del dashboard (el cliente lo llama dos veces para comparar periodos)
create function public.dashboard_summary(
  p_org uuid, p_from timestamptz, p_to timestamptz,
  p_integration uuid default null, p_source text default null,
  p_statuses public.order_status[] default null
) returns table (
  received bigint, processed bigint, rejected bigint, failed bigint, discarded bigint, pending bigint,
  duplicates bigint, conflicting_duplicates bigint,
  success_rate numeric, rejection_rate numeric,
  avg_processing_seconds numeric, p95_processing_seconds numeric,
  open_failures bigint, active_alerts bigint
) language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
begin
  if p_from >= p_to or p_to - p_from > interval '400 days' then
    raise exception 'rango de fechas inválido (máx. 400 días)';
  end if;
  return query
  with o as (
    select ord.status, ord.received_at, ord.processed_at
      from public.orders ord
      left join public.order_sources s on s.organization_id = ord.organization_id and s.source_key = ord.source
     where ord.organization_id = p_org and ord.received_at >= p_from and ord.received_at < p_to
       and (p_source is null or ord.source = p_source)
       and (p_integration is null or s.integration_id = p_integration)
       and (p_statuses is null or ord.status = any (p_statuses))
  ), a as (
    select count(*) as received,
      count(*) filter (where o.status = 'processed') as processed,
      count(*) filter (where o.status = 'rejected')  as rejected,
      count(*) filter (where o.status = 'failed')    as failed,
      count(*) filter (where o.status = 'discarded') as discarded,
      count(*) filter (where o.status in ('received', 'validated', 'processing')) as pending,
      avg(extract(epoch from o.processed_at - o.received_at))
        filter (where o.status = 'processed' and o.processed_at is not null) as avg_s,
      percentile_cont(0.95) within group (order by extract(epoch from o.processed_at - o.received_at))
        filter (where o.status = 'processed' and o.processed_at is not null) as p95_s
    from o
  ), d as (
    select count(*) as duplicates, count(*) filter (where not dup.same_payload) as conflicting
      from public.duplicate_attempts dup
      left join public.order_sources s on s.organization_id = dup.organization_id and s.source_key = dup.source
     where dup.organization_id = p_org and dup.received_at >= p_from and dup.received_at < p_to
       and (p_source is null or dup.source = p_source)
       and (p_integration is null or s.integration_id = p_integration)
  )
  select a.received, a.processed, a.rejected, a.failed, a.discarded, a.pending,
         d.duplicates, d.conflicting,
         round(a.processed::numeric / nullif(a.processed + a.rejected + a.failed + a.discarded, 0), 4),
         round(a.rejected::numeric  / nullif(a.processed + a.rejected + a.failed + a.discarded, 0), 4),
         round(a.avg_s::numeric, 2), round(a.p95_s::numeric, 2),
         (select count(*) from public.failed_orders fo where fo.organization_id = p_org and fo.status <> 'resolved'),
         (select count(*) from public.alerts al where al.organization_id = p_org and al.status in ('open', 'acknowledged'))
    from a, d;
end $$;

-- 15.2 Evolución temporal (también alimenta "Pedidos por periodo" y "Procesados vs fallidos")
create function public.orders_timeseries(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_bucket text default 'day',
  p_integration uuid default null, p_source text default null
) returns table (bucket timestamp, received bigint, processed bigint, rejected bigint, failed bigint,
                 avg_processing_seconds numeric)
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare v_tz text;
begin
  if p_bucket not in ('hour', 'day', 'week', 'month') then raise exception 'bucket inválido'; end if;
  if p_from >= p_to or p_to - p_from > interval '400 days' then raise exception 'rango de fechas inválido'; end if;
  select coalesce(max(og.timezone), 'UTC') into v_tz from public.organizations og where og.id = p_org;
  return query
  select date_trunc(p_bucket, ord.received_at at time zone v_tz),
         count(*),
         count(*) filter (where ord.status = 'processed'),
         count(*) filter (where ord.status = 'rejected'),
         count(*) filter (where ord.status = 'failed'),
         round((avg(extract(epoch from ord.processed_at - ord.received_at))
                  filter (where ord.status = 'processed' and ord.processed_at is not null))::numeric, 2)
    from public.orders ord
    left join public.order_sources s on s.organization_id = ord.organization_id and s.source_key = ord.source
   where ord.organization_id = p_org and ord.received_at >= p_from and ord.received_at < p_to
     and (p_source is null or ord.source = p_source)
     and (p_integration is null or s.integration_id = p_integration)
   group by 1 order by 1;
end $$;

-- 15.3 Rechazos por motivo
create function public.rejections_by_reason(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_integration uuid default null, p_source text default null
) returns table (rejection_code text, reason_sample text, total bigint, pct numeric)
language sql stable security invoker set search_path = '' as $$
  with r as (
    select ord.rejection_code, ord.rejection_reason
      from public.orders ord
      left join public.order_sources s on s.organization_id = ord.organization_id and s.source_key = ord.source
     where ord.organization_id = p_org and ord.status = 'rejected'
       and ord.received_at >= p_from and ord.received_at < p_to
       and (p_source is null or ord.source = p_source)
       and (p_integration is null or s.integration_id = p_integration)
  )
  select r.rejection_code, min(r.rejection_reason), count(*),
         round(count(*)::numeric / nullif(sum(count(*)) over (), 0), 4)
    from r group by r.rejection_code order by 3 desc;
$$;

-- 15.4 Errores por integración (intentos fallidos en el periodo)
create function public.errors_by_integration(p_org uuid, p_from timestamptz, p_to timestamptz)
returns table (integration_id uuid, integration_name text, failed_attempts bigint, affected_orders bigint,
               permanent_errors bigint, other_errors bigint)
language sql stable security invoker set search_path = '' as $$
  select i.id, coalesce(i.name, '(sin integración)'), count(*), count(distinct fo.order_id),
         count(*) filter (where a.error_class = 'permanent'),
         count(*) filter (where a.error_class is distinct from 'permanent')
    from public.failed_order_attempts a
    join public.failed_orders fo on fo.id = a.failed_order_id
    join public.orders o on o.id = fo.order_id
    left join public.order_sources s on s.organization_id = o.organization_id and s.source_key = o.source
    left join public.integrations i on i.id = s.integration_id
   where a.organization_id = p_org and a.outcome = 'failed'
     and a.finished_at >= p_from and a.finished_at < p_to
   group by i.id, i.name order by 3 desc;
$$;

-- 15.5 Reintentos por periodo
create function public.retries_by_period(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_bucket text default 'day'
) returns table (bucket timestamp, retry_attempts bigint, manual_retries bigint, auto_retries bigint,
                 succeeded bigint, failed bigint)
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare v_tz text;
begin
  if p_bucket not in ('hour', 'day', 'week', 'month') then raise exception 'bucket inválido'; end if;
  select coalesce(max(og.timezone), 'UTC') into v_tz from public.organizations og where og.id = p_org;
  return query
  select date_trunc(p_bucket, a.started_at at time zone v_tz), count(*),
         count(*) filter (where a.trigger_type = 'manual'), count(*) filter (where a.trigger_type = 'auto'),
         count(*) filter (where a.outcome = 'succeeded'), count(*) filter (where a.outcome = 'failed')
    from public.failed_order_attempts a
   where a.organization_id = p_org and a.trigger_type in ('auto', 'manual')
     and a.started_at >= p_from and a.started_at < p_to
   group by 1 order by 1;
end $$;

-- 15.6 Duplicados por periodo
create function public.duplicates_by_period(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_bucket text default 'day'
) returns table (bucket timestamp, duplicates bigint, conflicting bigint)
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare v_tz text;
begin
  if p_bucket not in ('hour', 'day', 'week', 'month') then raise exception 'bucket inválido'; end if;
  select coalesce(max(og.timezone), 'UTC') into v_tz from public.organizations og where og.id = p_org;
  return query
  select date_trunc(p_bucket, d.received_at at time zone v_tz), count(*), count(*) filter (where not d.same_payload)
    from public.duplicate_attempts d
   where d.organization_id = p_org and d.received_at >= p_from and d.received_at < p_to
   group by 1 order by 1;
end $$;

-- 15.7 Actividad por fuente
create function public.activity_by_source(p_org uuid, p_from timestamptz, p_to timestamptz)
returns table (source text, received bigint, processed bigint, rejected bigint, failed bigint, duplicates bigint)
language sql stable security invoker set search_path = '' as $$
  select o.source, count(*),
         count(*) filter (where o.status = 'processed'), count(*) filter (where o.status = 'rejected'),
         count(*) filter (where o.status = 'failed'),
         (select count(*) from public.duplicate_attempts d
           where d.organization_id = p_org and d.source = o.source
             and d.received_at >= p_from and d.received_at < p_to)
    from public.orders o
   where o.organization_id = p_org and o.received_at >= p_from and o.received_at < p_to
   group by o.source order by 2 desc;
$$;

-- 15.8 Búsqueda global (los resultados de audit_log solo aparecen a admin/auditor por RLS)
create function public.global_search(
  p_org uuid, p_query text, p_types text[] default null,
  p_from timestamptz default null, p_to timestamptz default null, p_limit int default 50
) returns table (entity_type text, entity_id text, title text, subtitle text, status text,
                 occurred_at timestamptz, order_id uuid)
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare v_q text := btrim(coalesce(p_query, '')); v_like text; v_lim int := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if length(v_q) < 2 then raise exception 'la búsqueda requiere al menos 2 caracteres'; end if;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return query
  select u.entity_type, u.entity_id, u.title, u.subtitle, u.status, u.occurred_at, u.order_id from (
    (select 'order'::text as entity_type, o.id::text as entity_id, o.external_id as title, o.source as subtitle,
            o.status::text as status, o.received_at as occurred_at, o.id as order_id
       from public.orders o
      where o.organization_id = p_org and (p_types is null or 'order' = any (p_types))
        and (o.external_id ilike v_like or o.run_id = v_q or o.id::text = v_q)
        and (p_from is null or o.received_at >= p_from) and (p_to is null or o.received_at < p_to)
      order by o.received_at desc limit v_lim)
    union all
    (select 'error', fo.id::text, o.external_id, fo.stage || ' · ' || coalesce(fo.error_code, 'sin código'),
            fo.status::text, fo.last_error_at, o.id
       from public.failed_orders fo join public.orders o on o.id = fo.order_id
      where fo.organization_id = p_org and (p_types is null or 'error' = any (p_types))
        and (o.external_id ilike v_like or fo.error_code ilike v_like or fo.run_id = v_q)
        and (p_from is null or fo.last_error_at >= p_from) and (p_to is null or fo.last_error_at < p_to)
      order by fo.last_error_at desc limit v_lim)
    union all
    (select 'integration', i.id::text, i.name, i.provider, i.health_status::text,
            coalesce(i.last_activity_at, i.created_at), null::uuid
       from public.integrations i
      where i.organization_id = p_org and (p_types is null or 'integration' = any (p_types))
        and (i.name ilike v_like or i.provider ilike v_like)
      limit v_lim)
    union all
    (select 'audit', a.id::text, a.event_type::text, coalesce(a.external_id, ''), a.actor_type,
            a.created_at, a.order_id
       from public.audit_log a
      where a.organization_id = p_org and (p_types is null or 'audit' = any (p_types))
        and (a.external_id ilike v_like or a.run_id = v_q)
        and (p_from is null or a.created_at >= p_from) and (p_to is null or a.created_at < p_to)
      order by a.created_at desc limit v_lim)
    union all
    (select 'alert', al.id::text, al.title, al.alert_type::text, al.status::text, al.last_seen_at,
            case when al.entity_type = 'order' then al.entity_id::uuid end
       from public.alerts al
      where al.organization_id = p_org and (p_types is null or 'alert' = any (p_types))
        and (al.title ilike v_like or al.dedupe_key ilike v_like)
        and (p_from is null or al.last_seen_at >= p_from) and (p_to is null or al.last_seen_at < p_to)
      order by al.last_seen_at desc limit v_lim)
  ) u order by u.occurred_at desc limit v_lim;
end $$;

-- 15.9 Línea de tiempo del pedido. SECURITY DEFINER para que el operador vea la historia
--      de SU pedido sin tener acceso al audit_log completo; acotada a ese pedido.
create function public.order_timeline(p_order uuid)
returns table (event_at timestamptz, event_type public.audit_event, run_id text, actor_type text,
               actor_label text, details jsonb, ms_since_previous bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_org uuid;
begin
  select o.organization_id into v_org from public.orders o where o.id = p_order;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'no autorizado' using errcode = '42501';
  end if;
  return query
  select a.created_at, a.event_type, a.run_id, a.actor_type,
         case when a.actor_type in ('user', 'platform_admin') then coalesce(a.actor_email, 'usuario') else a.actor_type end,
         a.details,
         (extract(epoch from a.created_at - lag(a.created_at) over (order by a.created_at, a.id)) * 1000)::bigint
    from public.audit_log a
   where a.organization_id = v_org and a.order_id = p_order
   order by a.created_at, a.id;
end $$;

-- 15.10 Registro de exportaciones (el CSV se genera en el cliente/Edge Function; aquí queda la huella)
create function public.log_export(p_org uuid, p_kind text, p_filters jsonb, p_row_count int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_kind not in ('orders', 'errors', 'alerts', 'audit', 'search', 'report') then
    raise exception 'tipo de exportación inválido';
  end if;
  if p_kind = 'audit' then
    if not public.has_org_role(p_org, array['admin', 'auditor']::public.org_role[]) then
      raise exception 'no autorizado' using errcode = '42501';
    end if;
  elsif not public.is_org_member(p_org) then
    raise exception 'no autorizado' using errcode = '42501';
  end if;
  perform public._audit(p_org, 'DATA_EXPORTED'::public.audit_event, null, null, null, null, 'user',
    (select auth.uid()), 'export', p_kind,
    jsonb_build_object('filters', coalesce(p_filters, '{}'::jsonb), 'row_count', p_row_count));
end $$;

-- ---------------------------------------------------------------------
-- 16. RLS
-- ---------------------------------------------------------------------
alter table public.organizations          enable row level security;
alter table public.profiles               enable row level security;
alter table public.platform_admins        enable row level security;   -- sin políticas: solo funciones definer
alter table public.organization_members   enable row level security;
alter table public.integrations           enable row level security;
alter table public.order_sources          enable row level security;
alter table public.orders                 enable row level security;
alter table public.duplicate_attempts     enable row level security;
alter table public.audit_log              enable row level security;
alter table public.failed_orders          enable row level security;
alter table public.failed_order_attempts  enable row level security;
alter table public.alerts                 enable row level security;
alter table public.alert_rules            enable row level security;

-- Solo SELECT para usuarios. TODA escritura va por funciones (no hay políticas INSERT/UPDATE/DELETE).
create policy org_select on public.organizations for select to authenticated
  using (id in (select public.my_org_ids()) or public.is_platform_admin());

create policy prof_select on public.profiles for select to authenticated
  using (id = (select auth.uid())
         or id in (select m.user_id from public.organization_members m
                    where m.organization_id in (select public.my_org_ids())));
create policy prof_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy mem_select on public.organization_members for select to authenticated
  using (organization_id in (select public.my_org_ids())
         or user_id = (select auth.uid()) or public.is_platform_admin());

create policy int_select on public.integrations for select to authenticated
  using (organization_id in (select public.my_org_ids(array['admin', 'operator']::public.org_role[])));
create policy src_select on public.order_sources for select to authenticated
  using (organization_id in (select public.my_org_ids()));

create policy ord_select  on public.orders for select to authenticated
  using (organization_id in (select public.my_org_ids()));
create policy dup_select  on public.duplicate_attempts for select to authenticated
  using (organization_id in (select public.my_org_ids()));
create policy fail_select on public.failed_orders for select to authenticated
  using (organization_id in (select public.my_org_ids()));
create policy att_select  on public.failed_order_attempts for select to authenticated
  using (organization_id in (select public.my_org_ids()));
create policy alert_select on public.alerts for select to authenticated
  using (organization_id in (select public.my_org_ids()));
create policy rule_select on public.alert_rules for select to authenticated
  using (organization_id in (select public.my_org_ids(array['admin', 'operator']::public.org_role[])));

create policy aud_select on public.audit_log for select to authenticated
  using (organization_id in (select public.my_org_ids(array['admin', 'auditor']::public.org_role[])));

-- ---------------------------------------------------------------------
-- 17. Privilegios (mínimo necesario; hecho al final, cuando existen todos los objetos)
-- ---------------------------------------------------------------------
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

grant usage on schema public to authenticated, service_role;

grant select on public.organizations, public.profiles, public.organization_members,
  public.integrations, public.order_sources, public.orders, public.duplicate_attempts,
  public.audit_log, public.failed_orders, public.failed_order_attempts,
  public.alerts, public.alert_rules to authenticated;
grant update (full_name) on public.profiles to authenticated;

-- service_role (n8n / Edge Functions) conserva BYPASSRLS pero pierde la escritura directa:
-- solo las funciones SECURITY DEFINER (propiedad de postgres) pueden mutar estas tablas.
-- (v0.1 afirmaba "solo RPC" pero service_role tenía privilegios totales sobre las tablas.)
revoke insert, update, delete, truncate on
  public.organizations, public.profiles, public.platform_admins, public.organization_members,
  public.integrations, public.order_sources, public.orders, public.duplicate_attempts,
  public.audit_log, public.failed_orders, public.failed_order_attempts,
  public.alerts, public.alert_rules from service_role;
grant select on
  public.organizations, public.profiles, public.organization_members, public.integrations,
  public.order_sources, public.orders, public.duplicate_attempts, public.audit_log,
  public.failed_orders, public.failed_order_attempts, public.alerts, public.alert_rules to service_role;

-- Ayudantes que RLS evalúa como el usuario autenticado
grant execute on function public.is_platform_admin(), public.is_aal2(),
  public.my_org_ids(public.org_role[]), public.has_org_role(uuid, public.org_role[]),
  public.is_org_member(uuid) to authenticated;

-- API del dashboard (usuario autenticado; cada función valida rol dentro)
grant execute on function
  public.request_retry(uuid, text), public.request_retry_bulk(uuid[], text),
  public.resolve_failure_manually(uuid, text, text),
  public.get_my_memberships(), public.accept_invitation(uuid),
  public.change_member_role(uuid, uuid, public.org_role),
  public.set_member_status(uuid, uuid, public.member_status), public.remove_member(uuid, uuid),
  public.update_organization_settings(uuid, text, text, jsonb),
  public.create_integration(uuid, text, text, jsonb, int),
  public.update_integration(uuid, uuid, text, jsonb, int),
  public.set_integration_active(uuid, uuid, boolean),
  public.create_order_source(uuid, text, text, uuid), public.set_order_source_active(uuid, uuid, boolean),
  public.update_alert_rule(uuid, public.alert_type, boolean, public.alert_severity, int, int, int),
  public.acknowledge_alert(uuid, uuid), public.resolve_alert(uuid, text),
  public.dashboard_summary(uuid, timestamptz, timestamptz, uuid, text, public.order_status[]),
  public.orders_timeseries(uuid, timestamptz, timestamptz, text, uuid, text),
  public.rejections_by_reason(uuid, timestamptz, timestamptz, uuid, text),
  public.errors_by_integration(uuid, timestamptz, timestamptz),
  public.retries_by_period(uuid, timestamptz, timestamptz, text),
  public.duplicates_by_period(uuid, timestamptz, timestamptz, text),
  public.activity_by_source(uuid, timestamptz, timestamptz),
  public.global_search(uuid, text, text[], timestamptz, timestamptz, int),
  public.order_timeline(uuid), public.log_export(uuid, text, jsonb, int),
  public.platform_overview()
  to authenticated;

-- Pipeline y plataforma: SOLO service_role
grant execute on function
  public.ingest_order(uuid, text, text, jsonb, text, boolean),
  public.set_order_status(uuid, uuid, public.order_status, text, text, text, jsonb, jsonb, jsonb),
  public.record_failure(uuid, uuid, text, public.error_class, text, text, text),
  public.claim_retries(text, int, uuid),
  public.report_integration_health(uuid, uuid, boolean, text),
  public.set_integration_secret(uuid, uuid, text, uuid), public.get_integration_secret(uuid, uuid),
  public.purge_order_payloads(uuid, timestamptz, int),
  public.invite_member(uuid, uuid, public.org_role, uuid),
  public.create_organization(text, text, text, boolean, uuid, uuid),
  public.set_organization_active(uuid, boolean, uuid, text),
  public.evaluate_alerts(uuid)
  to service_role;
-- Sin EXECUTE para nadie de la API (solo las usan otras funciones definer):
--   _audit, retry_backoff, integration_secret_name, _require_org_admin, get_alert_rule,
--   raise_alert, _close_stale_alerts, _request_retry_internal, order_transition_allowed.

-- ---------------------------------------------------------------------
-- 18. Realtime (RLS aplica a los cambios emitidos). Ejecutar una sola vez.
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['orders', 'failed_orders', 'alerts'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

commit;

-- =====================================================================
-- NOTAS PARA QUIEN LO PRUEBE EN STAGING (nada de esto se ha ejecutado)
--  1. Verificar que auth.users admite los triggers (proyecto Supabase estándar: sí).
--  2. Verificar que supabase_vault está habilitado antes de usar set_integration_secret.
--  3. Con "Allow new users to sign up" ACTIVADO, cualquiera puede crear una cuenta (sin
--     acceso a datos, pero ensucia profiles). Recomendado: desactivar el registro público
--     en Auth y operar solo por invitación.
--  4. Programar evaluate_alerts() (cada 1-5 min) y el worker de reintentos
--     (claim_retries) desde n8n o pg_cron.
--  5. Si el rol dueño de las funciones no es postgres, ajustar los REVOKE a service_role.
--  6. Migración de los 105 + 3 registros legados: ver documento §17 (no incluida aquí
--     porque el mapeo de eventos depende de datos pendientes de confirmar).
--  7. Correr el plan de pruebas del documento §19 antes de cualquier uso real.
-- =====================================================================
