# NEXORA — Diseño de arquitectura v0.2

> **Estado:** BORRADOR PARA APROBACIÓN. Reemplaza a `NEXORA_diseno_arquitectura.md` (v0.1).
> **Archivos complementarios:** `nexora_schema_v0.2.sql` y `NEXORA_AI_STUDIO_PROMPT.md`.
>
> **Qué NO se ha hecho:** no se ejecutó SQL, no se conectó a Supabase, no se tocó n8n, no se desplegó nada, no se pidió ni se usó ninguna credencial. **Ninguna prueba de este documento ha sido ejecutada**; todo lo que dice "debe" o "se verificará" es un plan.

**Convención de etiquetas** (para separar lo conocido de lo propuesto):

| Etiqueta | Significado |
|---|---|
| `[EXISTENTE]` | Documentado en v0.1 o aportado por el propietario del proyecto. Se conserva. |
| `[PROPUESTO]` | Nuevo en v0.2. Es una propuesta de diseño, no algo que exista. |
| `[PENDIENTE]` | Depende de información que aún no se ha confirmado (ver §20). No se asume. |
| `[HIPÓTESIS]` | Inferencia razonable sobre el estado actual de n8n/Data Tables, sin evidencia directa. |

---

## 1. Visión del producto

**NEXORA** es una plataforma SaaS multiempresa para **gestionar, monitorear, trazar y controlar automatizaciones empresariales**. Su primer caso de uso es el **procesamiento de pedidos** (recepción → validación → procesamiento) que hoy corre como prototipo en n8n `[EXISTENTE]`. La visión es que NEXORA sea la capa de **control y confianza** sobre cualquier automatización: responder en segundos a *¿qué pasó con este pedido?, ¿qué está fallando?, ¿quién intervino?, ¿puedo confiar en estos datos?*

Principios de diseño:

1. **La base de datos es la autoridad.** Idempotencia, permisos, inmutabilidad y máquina de estados viven en PostgreSQL; n8n orquesta pero no es la garantía de integridad `[EXISTENTE]`.
2. **Trazabilidad sin huecos.** Todo cambio de estado, intento, intervención humana y acción administrativa deja rastro inmutable, en la misma transacción.
3. **Aislamiento real entre empresas.** Una sola base, `organization_id` en todo, RLS + FK compuestas + escritura solo mediante funciones.
4. **Operación antes que decoración.** La interfaz prioriza *qué requiere mi atención ahora*, no gráficas por gráficas.
5. **Seguro por defecto.** Mínimo privilegio, secretos fuera de tablas y del frontend, MFA para administradores, protección contra operaciones accidentales.

## 2. Objetivos

| # | Objetivo | Medible por |
|---|---|---|
| O1 | Que ningún pedido se procese dos veces ni se pierda sin rastro | AC-01…AC-05 |
| O2 | Que un operador diagnostique un pedido en < 1 minuto | Ficha con línea de tiempo (§14) |
| O3 | Que los fallos se recuperen de forma controlada y sin duplicar | AC-06…AC-12 |
| O4 | Que los problemas se detecten antes de que el cliente los reporte | Alertas (§10) |
| O5 | Que una empresa jamás vea datos de otra | AC-13…AC-16 |
| O6 | Que la plataforma crezca a otros proveedores/automatizaciones sin rediseñar | Modelo `integrations` + `order_sources` (§11) |

## 3. Alcance

**Dentro (v0.2):** autenticación y multiempresa; pedidos con idempotencia, validación, estados y auditoría; centro de errores con reintentos e historial; trazabilidad por pedido; integraciones con salud y credenciales protegidas; alertas internas; búsqueda global; reportes operativos; administración de usuarios/empresas; superadministración; exportación CSV; diseño de retención, backups y recuperación.

**Fuera (por ahora):** facturación y cobro real (se diseñan hooks, no el cobro); notificaciones externas (email/Slack/webhook — solo se deja el diseño del punto de extensión); editor visual de workflows; app móvil nativa; reglas de validación configurables por empresa desde la UI `[PENDIENTE]`; reprocesar pedidos *rechazados* (ver D-07).

**Principio de honestidad de alcance:** nada se diseña asumiendo el contenido real del workflow de n8n, que **no se ha visto** (§20, P2). Las etapas, códigos de error y reglas de validación son parametrizables y están marcados `[PENDIENTE]`.

---

## 4. Diagnóstico del diseño anterior (v0.1)

### 4.1 Decisiones válidas que se conservan `[EXISTENTE]`

| Decisión v0.1 | Por qué se conserva |
|---|---|
| Un único proyecto Supabase por ambiente (staging/producción) con multi-tenencia por `organization_id` + RLS | Correcto y más simple que una base por empresa |
| Idempotencia por `UNIQUE (organization_id, source, external_id)` + `INSERT … ON CONFLICT DO NOTHING` | Es la única garantía real contra carreras; se mantiene intacta |
| Un duplicado **no** es un pedido; se registra como evento `DUPLICATE_DETECTED` | Evita pedidos fantasma. v0.2 además lo guarda en `duplicate_attempts` (§7) |
| Escrituras del pipeline por RPC `SECURITY DEFINER` con `search_path = ''` | Se mantiene y se **impone de verdad** (ver P-03) |
| Auditoría append-only con FK `RESTRICT` y `legacy_id/legacy_data` | Se mantiene; se corrige el defecto P-01 |
| Secretos nunca en tablas ni frontend | Se mantiene; se refuerza (P-02) |
| `payload` original intacto + `normalized` aparte | Se mantiene y ahora el trigger lo hace inmutable |
| Migración idempotente por índice único parcial sobre `legacy_id` | Se mantiene |
| Puertas de aprobación por etapa; staging antes de producción | Se mantiene (§18, §21) |
| `is_test` para datos FICT-SHOP | Se mantiene; ahora se deriva de la organización |

### 4.2 Problemas reales encontrados en el SQL v0.1

Se revisó el SQL línea por línea **por análisis estático** (no se ejecutó). Gravedad: **A**lta / **M**edia / **B**aja. Los que dependen de comportamiento de PostgreSQL que no pude verificar ejecutando están marcados *(verificar en staging)*.

| ID | Sev. | Problema | Corrección en v0.2 |
|---|:-:|---|---|
| **P-01** | A | `audit_log.actor_user_id … ON DELETE SET NULL` + trigger que bloquea `UPDATE`: la acción referencial interna dispara el trigger y **impediría borrar cualquier usuario con auditoría** | `actor_user_id` sin FK; `actor_email` como instantánea |
| **P-02** | A | `integrations.secret_ref` era texto libre editable por un admin vía RLS (`FOR ALL`): podía apuntar al secreto de **otra empresa**; además visible a operadores. `config` sin ninguna defensa contra secretos pegados | Se elimina `secret_ref`; el nombre del secreto se **deriva** de `(org, integración)`; `has_secret boolean`; escritura solo por función; `CHECK` heurístico anti-secretos en `config` |
| **P-03** | A | "Las escrituras del pipeline solo por RPC" **no se cumplía**: `service_role` conserva privilegios totales sobre las tablas y además salta RLS; n8n podía escribir directo | Se revoca `INSERT/UPDATE/DELETE/TRUNCATE` a `service_role` sobre todas las tablas; solo las funciones definer mutan |
| **P-04** | A | `record_failure`: `status = case … then 'abandoned' else 'pending' end` dentro de `UPDATE … SET`. Un `CASE` solo de literales resuelve a `text`, y `text → enum` no es una conversión de asignación: **error probable en la primera reejecución** *(verificar en staging)* | Variables tipadas y casts explícitos (`'x'::public.failed_status`) |
| **P-05** | A | Reintentos: (a) el índice único "abierto" excluía `abandoned` → un nuevo fallo creaba una **segunda fila abierta** para el mismo pedido; (b) `error_message` se sobrescribía → se **perdía el historial** de intentos, contra el requisito | Un caso abierto = todo estado ≠ `resolved`; tabla `failed_order_attempts` con un registro por intento |
| **P-06** | A | No había forma atómica de **reclamar** un reintento (n8n "lee y marca `retrying`" = carrera clásica); sin *lease*; los eventos `RETRY_STARTED/SUCCEEDED/EXHAUSTED` estaban declarados pero **nunca se emitían** | `claim_retries()` con `FOR NO KEY UPDATE SKIP LOCKED` + lease de 15 min; los tres eventos se emiten dentro de las funciones |
| **P-07** | M | `set_order_status`: sobrescribía `rejection_reason` en **toda** transición (y lo usaba para `failed`); emitía `ERROR` duplicado con `record_failure`; no cerraba el caso de fallo al terminar; no recibía `organization_id` (confía solo en el id del pedido) | Función reescrita: motivo solo en rechazo, `p_org` obligatorio, cierre del caso en la misma transacción; `failed` ya no se fija por aquí |
| **P-08** | A | `organization_members` con `FOR ALL` a admins: inserción directa sin auditoría, `UPDATE` de `user_id`/`organization_id`, suspender o degradar al **último admin**; los eventos `USER_ROLE_CHANGED`, `MEMBER_*` **nunca se escribían**; el trigger "último admin" estaba "pendiente" | Sin DML directo; RPC por acción con rol + MFA + auditoría; trigger del último admin implementado (serializado por fila de la organización) |
| **P-09** | M | Una organización suspendida (`is_active = false`) **seguía teniendo acceso total**: `has_org_role` no consultaba `is_active` | `my_org_ids()` exige organización activa; la suspensión corta el acceso inmediatamente |
| **P-10** | M | FKs de tenant no compuestas: `audit_log.order_id` y `failed_orders.order_id` podían apuntar a un pedido de **otra empresa** (solo la disciplina de las funciones lo evitaba). `failed_orders` duplicaba `source/external_id` (deriva de datos) | `UNIQUE (organization_id, id)` en `orders` y `failed_orders` + FK compuestas en todas las tablas hijas; se elimina la duplicación |
| **P-11** | M | `external_id` solo validaba "no vacío": `" 1001"` y `"1001"` eran pedidos distintos → **evasión de la idempotencia** | `CHECK (external_id = btrim(external_id))` y normalización en `ingest_order` |
| **P-12** | M | El dashboard y la ficha de pedido necesitan eventos, tiempos y duplicados, pero el rol **operador no podía leer `audit_log`** y los duplicados solo existían como eventos de auditoría → métricas inalcanzables para quien más las usa | `duplicate_attempts`; columnas de tiempos en `orders`; `order_timeline()` acotada a un pedido; métricas solo desde tablas operativas |
| **P-13** | M | Faltaban estructuras para requisitos del producto: código de rechazo (solo texto libre → no se pueden hacer reportes por motivo), resultado de validaciones, estado "descartado", salud de integraciones, alertas, clase de error | Columnas y tablas justificadas en §7 |
| **P-14** | M | Concurrencia: `SELECT … FOR UPDATE` sobre `orders` + `FOR KEY SHARE` que toman las FK al insertar auditoría/intentos = **riesgo de interbloqueo**; sin orden de bloqueo definido | `FOR NO KEY UPDATE` y orden fijo `orders → failed_orders` en todas las funciones |
| **P-15** | B | Inmutabilidad eludible por quien tenga DDL (`ALTER TABLE … DISABLE TRIGGER`, `session_replication_role = replica`); sin evidencia de manipulación | Se mitiga con privilegios (§9.4) y se deja decisión D-05 (anclaje/hash de integridad) |
| **P-16** | B | MFA "obligatorio para admins" solo en texto; registro público de Auth abierto; `profiles.email` no se sincroniza | `is_aal2()` exigido en toda RPC administrativa; recomendación de desactivar registro público; trigger de sincronía de email |
| **P-17** | B | Privilegios por defecto de Supabase para objetos *futuros* y `EXECUTE` por defecto a `PUBLIC` sobre funciones no revocados | `ALTER DEFAULT PRIVILEGES` + `REVOKE` global y `GRANT` explícito por función |
| **P-18** | B | Sin límites de tamaño en `payload`, `config`, `details` | `CHECK` de tamaño (payload ≤ 1 MB, config ≤ 16 KB) |
| **P-19** | B | `md5` para detectar "mismo ID, contenido distinto" | `sha256` sobre el `jsonb` canónico |
| **P-20** | M | `integrations` borrables por admin con `order_sources.integration_id ON DELETE SET NULL`: borrar una integración **desvinculaba silenciosamente** las fuentes | `RESTRICT`; las integraciones se **desactivan**, no se borran |
| **P-21** | B | Rendimiento de RLS: una llamada a función por fila en tablas grandes | Políticas con `organization_id IN (SELECT my_org_ids(...))` (evaluado una vez) |
| **P-22** | M | Reportes por "día" sin zona horaria de la empresa | `organizations.timezone`, usado en todos los agrupamientos |

### 4.3 Riesgos del estado actual del prototipo `[HIPÓTESIS]`

Se mantienen los de v0.1 (duplicados por *buscar y luego insertar*, Data Tables sin RLS ni roles, auditoría mutable, sin cola de fallos, datos de prueba mezclables). **Siguen siendo hipótesis hasta analizar el export del workflow** (§20, P2).

---

## 5. Arquitectura general

```mermaid
flowchart LR
  subgraph Fuentes
    S1[Tienda / Plataforma A]
    S2[Tienda / Plataforma B]
  end
  subgraph n8n["n8n (orquestación)"]
    W1[Workflow de ingesta]
    W2[Worker de reintentos]
    W3[Evaluador de alertas]
    W4[Chequeo de salud]
  end
  subgraph Supabase["Supabase (autoridad)"]
    DB[(PostgreSQL<br/>tablas + RLS + RPC)]
    AUTH[Auth + MFA]
    EF[Edge Functions<br/>invitaciones · admin · secretos]
    VAULT[(Vault<br/>credenciales)]
    RT[Realtime]
  end
  FE[Dashboard Next.js / React<br/>JWT del usuario + clave pública]
  S1 --> W1
  S2 --> W1
  W1 -- "RPC service_role" --> DB
  W2 -- "claim_retries / record_failure" --> DB
  W3 -- "evaluate_alerts" --> DB
  W4 -- "report_integration_health" --> DB
  EF --> DB
  EF --> VAULT
  EF --> AUTH
  FE -- "SELECT + RPC (RLS)" --> DB
  FE --> AUTH
  FE -- "acciones privilegiadas" --> EF
  DB -- "cambios filtrados por RLS" --> RT --> FE
```

Reglas de la arquitectura:

| Regla | Detalle |
|---|---|
| **Quién escribe** | Solo funciones `SECURITY DEFINER`. Ni usuarios ni `service_role` hacen `INSERT/UPDATE/DELETE` directo (P-03). |
| **Quién lee** | Usuarios con JWT: `SELECT` filtrado por RLS. n8n: lectura con `service_role` solo cuando lo necesita. |
| **Dónde viven los secretos** | `service_role` y credenciales de proveedores: n8n (gestor de credenciales) y Edge Functions. Credenciales de integraciones: Vault. **Jamás** en el frontend ni en tablas. |
| **Frontend** | Solo clave pública + JWT del usuario. Las acciones que requieren `service_role` (invitar, crear empresa, rotar credencial) van por Edge Function que verifica sesión `aal2`. |
| **Tiempo real** | Realtime sobre `orders`, `failed_orders`, `alerts` (RLS aplica). Ante cada cambio el cliente **re-consulta** el resumen (con *debounce*), no recalcula en el navegador. Respaldo: sondeo cada 30 s. |
| **Ambientes** | `staging` y `producción` separados; mismas migraciones versionadas (Supabase CLI). |

### 5.1 Stack propuesto `[PROPUESTO]`

Frontend: React + TypeScript (Next.js recomendado si el dashboard se aloja en Vercel o equivalente), Tailwind + componentes tipo shadcn, TanStack Query, gráficas con Recharts. Backend: Supabase (PostgreSQL 15+, Auth, Edge Functions, Realtime, Vault). Orquestación: n8n (alojamiento `[PENDIENTE]`, P8).

---

## 6. Diagrama entidad-relación (actualizado)

```mermaid
erDiagram
  organizations ||--o{ organization_members : "tiene"
  profiles ||--o{ organization_members : "pertenece"
  organizations ||--o{ integrations : "configura"
  integrations ||--o{ order_sources : "alimenta"
  organizations ||--o{ order_sources : "define"
  order_sources ||--o{ orders : "(org, source_key)"
  organizations ||--o{ orders : "posee"
  orders ||--o{ duplicate_attempts : "recibe"
  orders ||--o{ audit_log : "genera"
  organizations ||--o{ audit_log : "posee"
  orders ||--o{ failed_orders : "puede fallar"
  failed_orders ||--o{ failed_order_attempts : "historial"
  organizations ||--o{ alerts : "recibe"
  organizations ||--o{ alert_rules : "ajusta"
  profiles ||--o{ alerts : "responsable"

  organizations {
    uuid id PK
    text slug UK
    bool is_test
    bool is_active
    text timezone
    jsonb settings
  }
  profiles {
    uuid id PK
    text email
    text full_name
  }
  platform_admins {
    uuid user_id PK
  }
  organization_members {
    uuid organization_id PK
    uuid user_id PK
    enum role
    enum status
    timestamptz invitation_expires_at
  }
  integrations {
    uuid id PK
    uuid organization_id FK
    text provider
    text name
    jsonb config
    bool has_secret
    enum health_status
    timestamptz last_received_at
    int expected_interval_minutes
  }
  order_sources {
    uuid id PK
    uuid organization_id FK
    uuid integration_id FK
    text source_key
    bool is_active
  }
  orders {
    uuid id PK
    uuid organization_id FK
    text source
    text external_id
    enum status
    text rejection_code
    jsonb validation_result
    jsonb payload
    jsonb normalized
    text payload_hash
    text run_id
    timestamptz status_changed_at
    int duplicate_count
    bool has_conflicting_duplicate
  }
  duplicate_attempts {
    bigint id PK
    uuid order_id FK
    bool same_payload
    jsonb payload
    text run_id
  }
  audit_log {
    bigint id PK
    uuid organization_id FK
    uuid order_id FK
    enum event_type
    text run_id
    text actor_type
    jsonb details
    text legacy_id
  }
  failed_orders {
    uuid id PK
    uuid organization_id FK
    uuid order_id FK
    text stage
    enum error_class
    enum status
    int retry_count
    int max_retries
    timestamptz next_retry_at
    timestamptz lease_expires_at
  }
  failed_order_attempts {
    bigint id PK
    uuid failed_order_id FK
    int attempt_no
    enum trigger_type
    enum outcome
    text error_code
  }
  alerts {
    uuid id PK
    uuid organization_id FK
    enum alert_type
    enum severity
    enum status
    text dedupe_key
    int occurrence_count
  }
  alert_rules {
    uuid organization_id PK
    enum alert_type PK
    int threshold
    int window_minutes
    int cooldown_minutes
  }
```

`platform_admins` y `auth.users` no se dibujan con relaciones para no saturar: `profiles.id` y `platform_admins.user_id` apuntan a `auth.users(id)`.

---

## 7. Descripción de tablas y funciones

### 7.1 Tablas

Las **nuevas** tablas están justificadas una por una (regla: ninguna por comodidad).

| Tabla | Estado | Propósito | Claves e índices destacados |
|---|:-:|---|---|
| `organizations` | `[EXISTENTE]`+ | Empresas. Se añaden `timezone` (agrupar por día local), `settings`, `suspended_at` | UNIQUE `slug` |
| `profiles` | `[EXISTENTE]` | 1:1 con `auth.users`; email sincronizado por trigger | PK=FK `id` |
| `platform_admins` | `[EXISTENTE]` | Superadministradores NEXORA. Sin RLS-policy ni privilegios: solo funciones | PK `user_id` |
| `organization_members` | `[EXISTENTE]`+ | Usuario↔empresa con rol y estado; añade datos de invitación (`invited_by`, `invitation_expires_at`, `accepted_at`) | PK `(org, user)`; trigger último-admin |
| `integrations` | `[EXISTENTE]`+ | Conexiones. **Sin `secret_ref`**; añade salud y actividad: `health_status`, `last_activity_at`, `last_received_at`, `last_error_*`, `consecutive_errors`, `expected_interval_minutes`, `has_secret` | UNIQUE `(org, name)`, UNIQUE `(org, id)` |
| `order_sources` | `[EXISTENTE]` | Canal/tienda concreto (`source_key`, p. ej. `FICT-SHOP`). **Una fuente = una tienda**, permite varias tiendas del mismo proveedor | UNIQUE `(org, source_key)`; FK compuesta a `integrations` |
| `orders` | `[EXISTENTE]`+ | Pedido. Añade: `rejection_code`, `validation_result`, `payload_hash` (sha256), `validated_at`, `processing_started_at`, `status_changed_at`, `duplicate_count`, `last_duplicate_at`, `has_conflicting_duplicate`, `payload_purged_at`; nuevo estado `discarded` | **UNIQUE `(org, source, external_id)`**; UNIQUE `(org, id)`; índice de "estancados"; trigram en `external_id` |
| `duplicate_attempts` | `[PROPUESTO]` | Un registro por intento duplicado. **Por qué:** (1) contar duplicados por periodo/fuente sin leer `audit_log`, que el operador no puede ver; (2) guardar el contenido **solo cuando difiere** para compararlo; (3) alimentar la alerta de conflicto | FK compuesta a `orders`; solo admite anular `payload` (retención) |
| `audit_log` | `[EXISTENTE]`+ | Historial append-only. Añade `actor_email`, `entity_type/entity_id` (eventos no ligados a pedido: usuarios, integraciones…); `actor_user_id` sin FK (P-01) | UNIQUE parcial `(org, legacy_id)`; índices por org+fecha, pedido, evento, `run_id`, `external_id`, entidad |
| `failed_orders` | `[EXISTENTE]`+ | **Caso de fallo** (uno abierto por pedido). Añade `error_class` (transitorio/permanente), `abandoned_reason`, lease (`lease_owner`, `lease_expires_at`), `resolution_*`, `retry_requested_*` | UNIQUE parcial `(order_id) WHERE status<>'resolved'`; índice de reclamo |
| `failed_order_attempts` | `[PROPUESTO]` | **Historial de cada intento** (inicial, automático, manual): etapa, resultado, error, run, quién. **Por qué:** `failed_orders` se sobrescribe; el requisito exige no perder historial | UNIQUE `(failed_order_id, attempt_no)`; solo se puede cerrar `in_progress` |
| `alerts` | `[PROPUESTO]` | Bandeja de alertas con ciclo de vida, dedupe y registro de atención. **Por qué:** no existe estructura equivalente | UNIQUE parcial `(org, dedupe_key) WHERE open/acknowledged` |
| `alert_rules` | `[PROPUESTO]` | Umbrales por empresa (sin fila = defaults). **Por qué:** distintas empresas tienen distinto volumen; evita código fijo | PK `(org, alert_type)` |

**Tablas que se evaluaron y NO se crean:** `invitations` (el estado `invited` de `organization_members` con vencimiento basta), `order_events`/`order_stages` (la línea de tiempo sale de `audit_log`; los tiempos totales de columnas de `orders`), `notification_channels`/`alert_notifications` (fuera de alcance hasta Fase 3, §10.5), `plans` (Fase 3, §21), `audit_checkpoints` (decisión D-05), `exports` (el registro va como evento `DATA_EXPORTED`).

### 7.2 Funciones (catálogo)

| Función | Quién ejecuta | Qué hace |
|---|---|---|
| `ingest_order` | service_role | Ingesta idempotente atómica; devuelve `created` o `duplicate` + estado actual del original; registra duplicado y actualiza actividad de la integración |
| `set_order_status` | service_role | `validated`, `rejected`, `processing`, `processed` con auditoría; cierra el caso de fallo si un reintento termina |
| `record_failure` | service_role | Pasa el pedido a `failed`, crea/actualiza el caso, registra el intento, calcula backoff o abandono |
| `claim_retries` | service_role | Reclama reintentos vencidos con `SKIP LOCKED` + lease; mueve el pedido a la etapa de reanudación |
| `report_integration_health` | service_role | Heartbeat / error de conexión de una integración |
| `evaluate_alerts` | service_role | Evalúa las 7 reglas, deduplica, cierra alertas obsoletas |
| `purge_order_payloads` | service_role | Retención: sustituye payloads antiguos por un marcador |
| `set_integration_secret` / `get_integration_secret` | service_role | Vault: guardar/leer credencial (nunca llega al frontend) |
| `invite_member`, `create_organization`, `set_organization_active` | service_role (Edge Function) | Altas y administración de plataforma; el actor se verifica dentro |
| `request_retry`, `request_retry_bulk`, `resolve_failure_manually` | usuario (admin/operador) | Reintento individual, masivo (≤100, escalonado 2 s) y resolución manual con nota |
| `acknowledge_alert`, `resolve_alert` | usuario (admin/operador) | Atender alertas |
| `change_member_role`, `set_member_status`, `remove_member`, `accept_invitation` | usuario (admin; aceptar: invitado) | Gestión de miembros; admin exige MFA |
| `update_organization_settings`, `create_integration`, `update_integration`, `set_integration_active`, `create_order_source`, `set_order_source_active`, `update_alert_rule` | usuario admin + MFA | Configuración con auditoría |
| `get_my_memberships` | usuario | Selector de empresa |
| `dashboard_summary`, `orders_timeseries`, `rejections_by_reason`, `errors_by_integration`, `retries_by_period`, `duplicates_by_period`, `activity_by_source` | usuario (`SECURITY INVOKER`) | Métricas y reportes (la RLS decide qué filas se ven) |
| `global_search` | usuario (`INVOKER`) | Búsqueda en pedidos, errores, integraciones, auditoría, alertas |
| `order_timeline` | usuario (`DEFINER`, acotada a un pedido) | Línea de tiempo del pedido, visible también para operadores |
| `log_export` | usuario | Deja huella `DATA_EXPORTED` de cada exportación |
| `platform_overview` | superadmin + MFA | Conteos por empresa (nunca contenido de pedidos) |

Funciones internas **sin acceso desde la API**: `_audit`, `retry_backoff`, `get_alert_rule`, `raise_alert`, `_close_stale_alerts`, `_request_retry_internal`, `_require_org_admin`, `integration_secret_name`, `order_transition_allowed`.

### 7.3 Máquina de estados de `orders`

```mermaid
stateDiagram-v2
  [*] --> received: ingest_order
  received --> validated: validación OK
  received --> rejected: validación falla
  validated --> processing
  processing --> processed
  received --> failed: error
  validated --> failed: error
  processing --> failed: error
  failed --> received: reintento (falló ingestión/validación)
  failed --> validated: reintento (falló procesamiento)
  failed --> processed: resolución manual
  failed --> discarded: descarte manual
  rejected --> [*]
  processed --> [*]
  discarded --> [*]
```

La imponen **el trigger `orders_guard`** (no solo las funciones): ninguna actualización directa puede saltarse la máquina. `rejected`, `processed` y `discarded` son terminales `[PROPUESTO]` (ver D-07 para reprocesar rechazados).

---

## 8. Modelo de roles y permisos

Roles por empresa `[EXISTENTE]`: **admin**, **operator**, **auditor**. Más el **superadministrador de plataforma** (fuera de cualquier empresa). Un usuario puede pertenecer a varias empresas con un rol distinto en cada una `[PENDIENTE]` (P7; el esquema lo permite y el selector de empresa lo contempla).

| Capacidad | Admin | Operador | Auditor | Superadmin |
|---|:-:|:-:|:-:|:-:|
| Ver dashboard, pedidos, línea de tiempo del pedido | ✔ | ✔ | ✔ | ✖ (solo conteos) |
| Ver errores y alertas | ✔ | ✔ | ✔ | ✖ |
| Ver auditoría completa y exportarla | ✔ | ✖ | ✔ | ✖ |
| Reintentar / resolver fallos | ✔ | ✔ | ✖ | ✖ |
| Atender / asignar alertas | ✔ | ✔ | ✖ | ✖ |
| Ver integraciones y fuentes | ✔ | ✔ (solo lectura) | ✖ | ✖ |
| Gestionar integraciones, fuentes, reglas de alerta | ✔ + MFA | ✖ | ✖ | ✖ |
| Invitar, cambiar rol, suspender, quitar miembros | ✔ + MFA | ✖ | ✖ | ✖ |
| Ver lista de miembros | ✔ | ✔ | ✔ | ✔ |
| Crear / suspender empresas | ✖ | ✖ | ✖ | ✔ + MFA |
| Exportar CSV (no auditoría) | ✔ | ✔ | ✔ | ✖ |

Cambios respecto a v0.1: el **superadmin deja de leer datos de pedidos/auditoría de las empresas** (v0.1 decía "✔ vía soporte" sin definir cómo); ve conteos con `platform_overview()`. Si se necesita soporte con acceso a datos, se debe diseñar un acceso temporal, explícito y auditado (D-04). El **auditor** ahora puede ver la línea de tiempo del pedido y exportar (no puede actuar).

Reglas transversales:
- **Nunca sin administrador:** trigger que impide suspender, degradar o quitar al último admin activo, serializado por fila de organización (evita la carrera de dos admins quitándose mutuamente).
- **Nadie escala su propio rol** fuera de las funciones: no hay DML directo; `change_member_role` exige admin + MFA y audita.
- **Empresa suspendida** = sin acceso de ningún miembro, inmediatamente (`my_org_ids()` exige `is_active`).

---

## 9. Seguridad

### 9.1 Aislamiento multiempresa (defensa en profundidad)

1. `organization_id NOT NULL` en toda tabla de negocio.
2. **FK compuestas** `(organization_id, X_id)` hacia `orders`, `failed_orders`, `integrations`: una fila hija **no puede** apuntar al padre de otra empresa.
3. **RLS** de solo `SELECT` en todas las tablas; sin políticas de escritura.
4. **Escritura exclusiva por funciones** que reciben y verifican `organization_id`.
5. `my_org_ids()` evaluada como subconsulta (una vez por consulta) y que respeta empresa activa y membresía activa.
6. El `JWT` **no es fuente de verdad** de rol ni empresa: se consulta `organization_members` (solo se usa el claim `aal` para MFA).

### 9.2 RLS, RPC y `SECURITY DEFINER`

- Toda función `SECURITY DEFINER` fija `search_path = ''` y califica cada objeto.
- `REVOKE` global de `EXECUTE` a `PUBLIC/anon/authenticated` y `GRANT` explícito por función; `ALTER DEFAULT PRIVILEGES` evita que objetos futuros hereden permisos amplios.
- Funciones de lectura de métricas son `SECURITY INVOKER` (la RLS filtra); solo `order_timeline`, `get_my_memberships`, `platform_overview`, `log_export` son definer y validan membresía/rol dentro.
- Cada función administrativa valida **rol + MFA** (`aal2`) y escribe en `audit_log` en la misma transacción.

### 9.3 Gestión de secretos

| Qué | Dónde | Regla |
|---|---|---|
| `service_role` / clave secreta de Supabase | Credenciales de n8n + variables de Edge Functions | Jamás en el frontend, el repo ni los JSON exportados de workflows |
| Credenciales de proveedores (API keys, tokens) | **Supabase Vault**, nombre derivado `nexora/<org>/<integración>` `[PENDIENTE]` D-03 | `integrations.has_secret` solo indica que existe; el valor nunca se lee desde el frontend; rotación vía Edge Function con auditoría `INTEGRATION_SECRET_ROTATED` |
| `integrations.config` | Tabla | Solo configuración no sensible; `CHECK` heurístico rechaza claves con aspecto de secreto (puede dar falsos positivos) |

Alternativa a D-03: guardar la credencial únicamente en el gestor de credenciales de n8n y que NEXORA solo registre metadatos. Se decide según P8.

### 9.4 Auditoría y protección contra operaciones accidentales

- `audit_log`: `UPDATE/DELETE/TRUNCATE` bloqueados por trigger **y** sin privilegios para `service_role`/usuarios.
- `orders`, `failed_orders`, `failed_order_attempts`, `duplicate_attempts`: **no se pueden borrar** (trigger + sin privilegio). Retención = anular el `payload`, no borrar filas.
- `ON DELETE RESTRICT` en toda FK hacia datos históricos; las organizaciones **no se borran** (se suspenden).
- Limitación honesta (P-15): quien tenga rol DDL (propietario/`postgres`) puede desactivar triggers. Mitigación: nadie usa ese rol salvo migraciones; acceso al panel de Supabase restringido con MFA; revisión de cambios de esquema por PR. Opción de evidencia de manipulación en D-05.

### 9.5 Autenticación, MFA e invitaciones

- Supabase Auth con email + contraseña, política de contraseñas, verificación de email.
- **MFA (TOTP) obligatorio** para admins y superadmins: la base lo **impone** (`is_aal2()` en cada RPC administrativa). Consecuencia: un admin sin MFA enrolado puede *ver* pero no administrar → la UI lo guía a configurarlo al primer ingreso.
- **Desactivar el registro público** en Auth; el alta es solo por invitación.
- Flujo de invitación: admin (sesión aal2) → Edge Function `invite-member` → `auth.admin.inviteUserByEmail` → `invite_member()` (estado `invited`, vence en 7 días) → el usuario acepta → `accept_invitation()` → `active` (evento `MEMBER_ADDED`). Reenviar renueva el vencimiento; las invitaciones vencidas no activan.
- Edge Functions administrativas verifican que la sesión sea `aal2` **antes** de usar `service_role` (la base no puede verificarlo cuando llama `service_role`).

### 9.6 Retención, exportación, backups y recuperación

| Tema | Diseño `[PROPUESTO]` salvo indicación |
|---|---|
| **Retención de payloads** | Configurable por empresa; propuesta inicial 90 días para pedidos en estado terminal, con `purge_order_payloads()` programada. `payload_hash` y datos de auditoría se conservan. **Valor definitivo `[PENDIENTE]`** (requisitos legales, P11) |
| **Retención de auditoría** | Sin borrado. Si el volumen lo exige: particionar por mes y archivar particiones antiguas a almacenamiento frío en Fase 4. Plazo legal `[PENDIENTE]` |
| **Exportación** | CSV generado en cliente hasta ~50 000 filas; por encima, Edge Function. **Toda exportación** llama `log_export()` (evento `DATA_EXPORTED` con filtros y nº de filas). Mitigación de *CSV injection*: prefijar con `'` toda celda que empiece por `= + - @`. Exportar auditoría: admin/auditor |
| **Backups** | Backups diarios de Supabase + **PITR** si el plan lo permite (verificar según plan contratado). Respaldo lógico (`pg_dump`) semanal, cifrado, en almacenamiento **independiente** de Supabase |
| **Objetivos** | Propuesta: RPO ≤ 15 min (con PITR), RTO ≤ 4 h. **A validar con el negocio** |
| **Recuperación** | Procedimiento escrito + **simulacro de restauración trimestral en staging** (sin simulacro, el backup no cuenta). Tras restaurar: verificar conteos, FKs y ejecutar la batería de pruebas de aislamiento |
| **Operaciones destructivas** | Prohibido `TRUNCATE`/`DELETE` sobre tablas de negocio (triggers). Cambios de esquema solo por migración versionada con revisión |

---

## 10. Alertas

### 10.1 Modelo

Una alerta es una **condición operativa que requiere atención humana**. Tiene: categoría (`alert_type`), prioridad (`severity`: baja < media < alta < crítica), estado, fecha (`first_seen_at`, `last_seen_at`), descripción, entidad relacionada (`entity_type/entity_id`), responsable (`assigned_to`), acción sugerida y registro de atención (`acknowledged_by/at`, `resolved_by/at`, `resolution_note`, todo además en `audit_log`).

Estados: `open` → `acknowledged` (alguien la tomó, opcionalmente asignada) → `resolved` (atendida manualmente) · `auto_resolved` (la condición desapareció sola).

### 10.2 Reglas y valores por defecto

Evaluadas por `evaluate_alerts()` cada 1–5 min. Todos los umbrales son editables por empresa en `alert_rules`.

| Tipo | Se dispara cuando… | Severidad | Umbral | Ventana | Entidad | Se cierra sola |
|---|---|:-:|:-:|---|---|:-:|
| `error_accumulation` | ≥ N intentos fallidos (`failed_order_attempts`) en la ventana | Alta | 10 | 60 min | — (agregada) | ✔ |
| `integration_inactive` | Integración activa con `expected_interval_minutes` sin recibir pedidos dentro de ese intervalo | Media | — | = intervalo esperado de la integración | integración | ✔ |
| `order_stuck` | ≥ N pedidos en `received/validated/processing` sin cambio de estado en la ventana | Alta | 1 | 60 min | — (agregada, con 5 ids de muestra) | ✔ |
| `retries_exhausted` | ≥ N casos `abandoned` por `max_retries` (estado actual) | Alta | 1 | — (estado actual) | — (agregada) | ✔ al resolverse los casos |
| `repeated_error` | ≥ N fallos con la misma **(etapa, código)** en la ventana | Media | 5 | 60 min | firma del error | ✔ |
| `connection_problem` | Integración activa con salud `degraded` (1–2 errores consecutivos) o `down` (≥3; severidad crítica) | Alta / Crítica | — | — | integración | ✔ |
| `duplicate_conflict` | Pedido recibido de nuevo con **contenido distinto** en la ventana | Media | 1 | 24 h | pedido | ✖ (requiere atención humana) |

`integration_inactive` solo funciona si la integración declara `expected_interval_minutes` (si no, no se evalúa: evita falsos positivos en integraciones de bajo volumen). **La salud de integraciones (`connection_problem`) depende de que n8n llame `report_integration_health`**; hasta confirmar el workflow (P2) es una capacidad propuesta.

### 10.3 Prevención de alertas repetitivas

1. **Dedupe:** una sola alerta abierta por `dedupe_key` (índice único parcial). Si la condición persiste, solo suben `occurrence_count` y `last_seen_at` (y la severidad, nunca baja).
2. **Agregación:** `order_stuck`, `error_accumulation`, `retries_exhausted` son una alerta **por empresa** con muestra, no una por pedido (evita inundar la bandeja en una caída masiva).
3. **Cooldown:** tras resolverse (manual o automática), la misma `dedupe_key` no genera alerta nueva durante `cooldown_minutes` (60 por defecto); las recurrencias se cuentan en `suppressed_count`. Evita el "parpadeo" de integraciones inestables.
4. **Exclusión de bloqueo concurrente:** `pg_try_advisory_xact_lock` por empresa evita evaluaciones solapadas.
5. **Tope:** `duplicate_conflict` crea como máximo 50 alertas por evaluación.

### 10.4 Bandeja interna

Módulo **Alertas** (§16): lista por prioridad y antigüedad, contador en el *header*, acciones **Tomar/Asignar** y **Marcar atendida** (con nota). El estado se actualiza por Realtime.

### 10.5 Notificaciones externas (futuro) `[PROPUESTO, Fase 3]`

Punto de extensión previsto, **no implementado** en v0.2: tabla `notification_channels` (email/Slack/webhook por empresa, con secreto en Vault) + una *outbox* `alert_notifications` procesada por n8n con reintentos. Se deja fuera hasta definir canales y destinatarios (D-09).

---

## 11. Gestión de integraciones

### 11.1 Modelo

- **`integrations`** = conexión con un proveedor (`provider`) de una empresa: nombre, estado `is_active`, configuración **no sensible**, indicador `has_secret`, intervalo esperado y salud.
- **`order_sources`** = **canal concreto** (`source_key`). Una integración puede alimentar varias fuentes y varias integraciones del mismo proveedor pueden coexistir → **múltiples tiendas del mismo proveedor** (p. ej. dos Shopify) se modelan como dos integraciones y dos fuentes distintas. Esto además resuelve la pregunta P6: con `source` por tienda, `(org, source, external_id)` basta y **no hace falta `store_id`**, siempre que cada tienda use su propia `source_key` `[PENDIENTE: confirmar cómo se forma hoy el external_id]`.
- **Expansión a nuevas plataformas:** agregar un proveedor = nuevo valor de `provider` + su flujo en n8n. No requiere cambios de esquema.

### 11.2 Campos visibles en el módulo

Nombre, proveedor, fuente(s), empresa, estado (activa/inactiva), **última actividad**, **última recepción**, **último error** (mensaje truncado a 500), **salud** (`unknown/healthy/degraded/down/inactive`), configuración no sensible, indicador "credencial configurada ✔/✖".

### 11.3 Salud — cómo se calcula

| Señal | Origen | Efecto |
|---|---|---|
| Pedido recibido | `ingest_order` | `last_received_at`, `last_activity_at`, errores consecutivos a 0, salud `healthy` |
| Chequeo OK / fallo de conexión | `report_integration_health(ok, mensaje)` desde n8n | OK → `healthy`; 1–2 fallos → `degraded`; ≥3 → `down` |
| Desactivar | `set_integration_active(false)` | `inactive`; `ingest_order` **rechaza** pedidos de fuentes cuya integración está inactiva |
| Reactivar | `set_integration_active(true)` | `unknown` hasta la próxima señal |

### 11.4 Credenciales

El frontend **nunca** recibe ni envía una credencial hacia la base. Para configurar/rotar: formulario → **Edge Function** `set-integration-secret` (verifica admin + `aal2`) → `set_integration_secret()` → Vault. En pantalla solo se muestra "credencial configurada" y la fecha de la última rotación (a partir de `audit_log`). Las integraciones **no se borran**: se desactivan (conserva trazabilidad histórica).

---

## 12. Flujo de pedidos

```mermaid
sequenceDiagram
  participant SRC as Fuente
  participant N as n8n
  participant DB as Supabase (RPC)
  SRC->>N: pedido
  N->>DB: ingest_order(org, source, external_id, payload, run_id)
  alt nuevo
    DB-->>N: created (order_id)
    N->>N: validar
    alt válido
      N->>DB: set_order_status(validated, validation_result, normalized)
      N->>DB: set_order_status(processing)
      N->>N: procesar
      N->>DB: set_order_status(processed)
    else inválido
      N->>DB: set_order_status(rejected, rejection_code, reason)
    end
  else duplicado
    DB-->>N: duplicate (order_id original, estado actual)
    Note over N: se detiene la rama; no se reprocesa
  end
  opt error en cualquier etapa
    N->>DB: record_failure(order, stage, class, code, message)
  end
```

Puntos clave:

1. **Atomicidad:** `ingest_order` es una sola sentencia `INSERT … ON CONFLICT DO NOTHING`; N procesos simultáneos con el mismo `external_id` producen 1 pedido y N−1 duplicados.
2. **Duplicado ≠ pedido.** Se devuelve el estado del original: n8n **no reprocesa** aunque el original esté `failed` (de eso se ocupa el flujo de reintentos).
3. **Mismo ID, contenido distinto:** `same_payload=false` en `duplicate_attempts`, marca `has_conflicting_duplicate` en el pedido y alerta `duplicate_conflict`. El contenido original **no se pisa**.
4. **Cada transición** escribe su evento de auditoría en la misma transacción y es validada por trigger.
5. **Rechazo:** requiere `rejection_code` (estable, para reportes) y `rejection_reason` (legible). Los códigos concretos dependen de las reglas reales `[PENDIENTE]` (P5).
6. **Datos de prueba:** `is_test` se hereda de la organización (o del parámetro); el dashboard los oculta por defecto en empresas reales.
7. **Integración con n8n:** el patrón objetivo de v0.1 §7 se conserva y se amplía (workflows de ingesta, reintentos, alertas, salud). **No se afirma nada sobre nodos reales** hasta recibir el export (P2). Conexión: HTTP Request a `/rest/v1/rpc/<función>` con credencial `service_role` guardada en el gestor de credenciales de n8n, o conexión Postgres con rol dedicado `[PENDIENTE]` (P8).

---

## 13. Flujo de errores y reintentos

### 13.1 Modelo

- Un **caso** (`failed_orders`) por pedido abierto; cada **intento** queda en `failed_order_attempts` (inicial = intento 1; luego automáticos/manuales). El historial **nunca** se sobrescribe ni borra.
- **Clasificación:** `error_class` = `transient` (reintentable), `permanent` (no reintentar solo), `unknown` (se trata como transitorio). **Quién clasifica:** n8n al llamar `record_failure` `[PENDIENTE: catálogo de errores reales, P2]`. Etapa (`stage`) y código (`error_code`) son parte del registro.
- **Estados del caso:**

```mermaid
stateDiagram-v2
  [*] --> pending: error transitorio (backoff programado)
  [*] --> abandoned: error permanente
  pending --> retrying: claim_retries (vence next_retry_at)
  retry_requested --> retrying: claim_retries
  pending --> retry_requested: reintento manual
  abandoned --> retry_requested: reintento manual (+1 intento)
  retrying --> pending: nuevo fallo (quedan reintentos)
  retrying --> abandoned: nuevo fallo (agotado / permanente)
  retrying --> resolved: el pedido llega a processed / rejected
  pending --> resolved: resolución manual
  abandoned --> resolved: resolución manual
  retry_requested --> resolved: resolución manual
  resolved --> [*]
```

### 13.2 Reglas

| Aspecto | Regla |
|---|---|
| **Backoff exponencial** | `5 min × 2^n`, tope **6 h**, jitter ±10 % (5, 10, 20, 40, 80 min…) |
| **Límite** | `max_retries` = 5 por defecto → 1 intento inicial + hasta 5 reintentos. Al agotarse: `abandoned` (`max_retries`) + evento `RETRY_EXHAUSTED` + alerta |
| **Errores permanentes** | `abandoned` de inmediato (`permanent_error`): no se reintenta solo; un humano decide |
| **Reintento automático** | Workflow programado de n8n llama `claim_retries(run_id, límite≤50)`; recibe, por cada caso, la etapa desde la que **reanudar** (`resume_status`) y reejecuta |
| **Reintento manual individual** | `request_retry` (admin/operador) desde estado `pending` o `abandoned`; si estaba agotado concede **un intento extra** (`max_retries = retry_count+1`). Queda `retry_requested` y lo recoge el worker |
| **Reintento masivo controlado** | `request_retry_bulk`: máx. **100** por solicitud, **escalonado 2 s** entre casos, saltando los no reintentables (devuelve cuáles y por qué). La UI exige confirmación con el conteo y advierte si los errores comparten causa (alerta `repeated_error`) |
| **Prevención de reintentos simultáneos** | (1) un solo caso abierto por pedido (índice único); (2) `claim_retries` con `FOR NO KEY UPDATE SKIP LOCKED`: dos workers nunca reclaman el mismo caso; (3) estado `retrying` con **lease de 15 min** (si el worker muere, otro lo retoma y el intento huérfano se cierra como `lease_expired`); (4) `request_retry` rechaza casos en `retrying`/`retry_requested` |
| **Sin duplicar al recuperar** | Los reintentos reutilizan el mismo `orders.id`; nunca reinsertan |
| **Resolución manual** | `resolve_failure_manually(manually_processed | discarded, nota ≥ 5 caracteres)`. Pasa el pedido a `processed`/`discarded`, cierra el caso y audita quién y por qué |
| **Quién intervino** | `retry_requested_by`, `resolved_by`, `failed_order_attempts.requested_by`, y eventos de auditoría con `actor_user_id/actor_email` |
| **Cierre automático del caso** | Cuando un pedido en reintento llega a `processed` o `rejected` (`set_order_status`) el caso pasa a `resolved` (`retry_completed`) en la misma transacción |

---

## 14. Trazabilidad por pedido

### 14.1 Ficha del pedido (qué datos y de dónde)

| Dato solicitado | Origen |
|---|---|
| Identificador interno / externo / fuente / integración | `orders.id`, `external_id`, `source`; integración vía `order_sources` |
| Fecha de recepción | `orders.received_at` |
| Payload original | `orders.payload` (inmutable; marcador `_purged` si venció la retención) |
| Datos normalizados | `orders.normalized` (si existen) |
| Validaciones y resultado | `orders.validation_result` (`passed` + lista de reglas) · `rejection_code/reason` |
| Etapas y duración | `audit_log` por `order_id` (`order_timeline()`); duración entre eventos consecutivos |
| Eventos de auditoría | `order_timeline()` (acotada a ese pedido; visible a operadores) |
| Errores y reintentos | `failed_orders` + `failed_order_attempts` |
| Estado final | `orders.status` |
| Run ID | `orders.run_id` (creación) y `run_id` de cada evento/intento |
| Duplicados | `orders.duplicate_count`, `has_conflicting_duplicate`, `duplicate_attempts` (con comparación si difiere) |

### 14.2 Línea de tiempo

Vertical, de arriba (más antiguo) a abajo. Cada hito muestra: icono por tipo, nombre legible del evento, hora absoluta + relativa, **duración desde el hito anterior** (`ms_since_previous`), actor (sistema/n8n/usuario), `run_id` copiable y, expandible, el detalle. Los intentos de reintento se agrupan visualmente bajo el error que los originó. Color por semántica: azul=recepción, verde=éxito, ámbar=advertencia/duplicado, rojo=error, gris=acción administrativa. Cabecera fija con estado actual, tiempo total y acciones disponibles según rol.

**Cálculo de tiempos:** *tiempo total* = `processed_at − received_at` (incluye esperas de reintentos); *duración de etapa* = diferencia entre hitos consecutivos de la línea de tiempo. Si un pedido tuvo reintentos, se muestra además el tiempo en estado `failed`.

---

## 15. Dashboard y reportes

### 15.1 Reglas de cálculo comunes

- **Cohorte por fecha de recepción:** un pedido pertenece al periodo en que se recibió (`received_at`), y se cuenta por su **estado actual**. Así los totales cuadran: `recibidos = procesados + rechazados + fallidos + descartados + pendientes`.
- **Duplicados** no son pedidos: se cuentan por fecha del intento (`duplicate_attempts.received_at`).
- **Zona horaria:** la de la empresa (`organizations.timezone`).
- **Datos de prueba** excluidos por defecto en empresas reales (la UI filtra por `is_test`).
- **No se inventa nada:** toda cifra sale de las tablas y funciones indicadas; si no hay datos se muestra estado vacío, no ceros ficticios.

### 15.2 Métricas del dashboard (`dashboard_summary`)

| Métrica | Definición exacta | Fuente |
|---|---|---|
| Pedidos recibidos | `count(orders)` con `received_at` en el rango y filtros | `orders` |
| Procesados | …con `status = 'processed'` | `orders` |
| Rechazados | …`status = 'rejected'` | `orders` |
| Fallidos | …`status = 'failed'` (en este momento) | `orders` |
| Descartados | …`status = 'discarded'` | `orders` |
| Pendientes | …`status in ('received','validated','processing')` | `orders` |
| Duplicados | `count(duplicate_attempts)` en el rango; "con contenido distinto" = `same_payload = false` | `duplicate_attempts` |
| **Tasa de éxito** | `procesados / (procesados + rechazados + fallidos + descartados)` — **excluye pendientes** para no penalizar pedidos recientes. `NULL` si el denominador es 0 | `orders` |
| **Tasa de rechazo** | `rechazados / (mismo denominador)` | `orders` |
| Tiempo promedio de procesamiento | `avg(processed_at − received_at)` solo de procesados; también **p95** | `orders` |
| Fallos abiertos *(instantánea)* | `count(failed_orders)` con estado ≠ `resolved` — **no depende del rango** | `failed_orders` |
| Alertas activas *(instantánea)* | `count(alerts)` en `open`/`acknowledged` — no depende del rango | `alerts` |
| Actividad reciente | Últimos N eventos de `order_timeline`/pedidos recientes (lista) | `orders`, `audit_log` (según rol) |

> Nota de diseño: la definición de tasa de éxito es una **decisión** (D-06); la alternativa es dividir por `recibidos`. La función devuelve los conteos crudos para que cualquier definición se pueda recalcular.

**Comparación entre periodos:** el cliente llama `dashboard_summary` dos veces: periodo actual y **periodo anterior de igual duración inmediatamente previo**. Delta de conteos en %; delta de tasas en **puntos porcentuales**. Si el periodo previo es 0, se muestra "—" (no ∞).

**Filtros:** rango de fechas (con atajos: hoy, 24 h, 7 d, 30 d, personalizado), integración, fuente (`source_key`), estado.

**Actualización:** Realtime sobre `orders`/`failed_orders`/`alerts` dispara re-consulta con *debounce* de 2 s; indicador visible "actualizado hace Xs" y pausa si el usuario interactúa con un filtro; sondeo de 30 s como respaldo si Realtime cae.

### 15.3 Reportes

Todos aceptan rango y, cuando aplica, integración/fuente; todos son exportables a CSV (con `log_export`).

| Reporte | Función | Cálculo |
|---|---|---|
| Pedidos por periodo | `orders_timeseries` | Recibidos por bucket (hora/día/semana/mes) en zona de la empresa |
| Procesados vs fallidos | `orders_timeseries` | Columnas `processed` y `failed` por bucket |
| Rechazos por motivo | `rejections_by_reason` | Agrupa por `rejection_code` (con un `reason_sample`) y % del total de rechazos |
| Errores por integración | `errors_by_integration` | Intentos fallidos (`failed_order_attempts.outcome='failed'`) por integración del pedido; separa permanentes del resto |
| Tiempo promedio de procesamiento | `orders_timeseries.avg_processing_seconds` | Promedio por bucket de procesados |
| Reintentos por periodo | `retries_by_period` | Intentos `auto`/`manual` por bucket; con éxito/fallo |
| Duplicados | `duplicates_by_period` | Duplicados y "con contenido distinto" por bucket |
| Actividad por fuente | `activity_by_source` | Recibidos/procesados/rechazados/fallidos/duplicados por `source` |
| Evolución de la operación | `orders_timeseries` | Serie multi-métrica con comparación de periodo |

Límite de seguridad: rangos máximos de 400 días; los reportes de volumen muy alto se pre-agregarán en Fase 4 (§21) si los tiempos de consulta lo exigen (R-05).

### 15.4 Búsqueda global

`global_search(org, texto, tipos[], desde, hasta, límite)`: pedidos (`external_id` por subcadena —índice trigram—, `run_id` exacto, id interno), errores (`error_code`, `run_id`, `external_id` del pedido), integraciones (nombre/proveedor), auditoría (`external_id`, `run_id`; **solo la ven admin/auditor** por RLS), alertas (título/clave). Mínimo 2 caracteres, máx. 200 resultados, caracteres comodín escapados. Filtros avanzados: tipo de entidad, rango de fechas, estado. Cada resultado enlaza a su ficha. Exportación CSV de los resultados con `log_export('search')`.

---

## 16. UX/UI

### 16.1 Identidad y principios

Consola operativa moderna, **densa pero respirable**, orientada a "qué necesita mi atención". Prioridad visual: (1) alertas y fallos abiertos, (2) estado de salud de la operación, (3) análisis. Los identificadores (IDs, run IDs) usan tipografía monoespaciada y son copiables. El color comunica **estado**, nunca decoración. Detalles de implementación visual (tokens, componentes, prompts) están en `NEXORA_AI_STUDIO_PROMPT.md`.

### 16.2 Arquitectura de navegación

```
Header (global)            Sidebar (por rol)
 ├ Selector de empresa      ├ Resumen            (todos)
 ├ Búsqueda global (⌘K)     ├ Pedidos            (todos)
 ├ Estado de datos/Realtime ├ Centro de errores  (todos; acciones: admin/operador)
 ├ Campana de alertas       ├ Alertas            (todos; acciones: admin/operador)
 └ Menú de usuario          ├ Integraciones      (admin/operador)
                            ├ Reportes           (todos)
                            ├ Auditoría          (admin/auditor)
                            ├ Equipo             (todos ven; admin gestiona)
                            ├ Configuración      (admin)
                            └ Plataforma         (solo superadmin; sección aparte)
```

Responsive: ≥1280 sidebar expandido · 768–1279 sidebar colapsado a iconos · <768 navegación inferior con 5 destinos + menú "Más"; las tablas se convierten en tarjetas apilables.

### 16.3 Estados de interfaz comunes (aplican a todos los módulos)

| Estado | Comportamiento |
|---|---|
| **Cargando** | *Skeletons* con la forma final (no spinners a pantalla completa); en refresco en vivo, atenuación sutil sin saltos de layout |
| **Vacío** | Mensaje explicativo + acción (ej. "Aún no hay pedidos en este periodo — ajuste los filtros o revise su integración"). Distinguir "sin datos" de "filtros sin resultados" (con botón *Limpiar filtros*) |
| **Error** | Banner con causa comprensible, código técnico copiable y botón *Reintentar*; error por widget (no tumba la página); sin exponer detalles internos de SQL |
| **Sin permiso** | Pantalla "No tiene acceso a esta sección" con el rol necesario; acciones no permitidas ocultas o deshabilitadas con tooltip |
| **Empresa suspendida** | Pantalla de bloqueo con contacto de soporte |
| **Sin MFA (admin)** | Aviso persistente + acciones administrativas deshabilitadas con botón *Configurar MFA* |
| **Confirmaciones** | Acciones destructivas o masivas piden confirmación explícita con **conteo y consecuencias**; las críticas (suspender usuario, desactivar integración, reintento masivo, descartar) además exigen escribir una palabra o nota |
| **Notificaciones** | *Toasts* para éxito/fallo de acciones; la alerta crítica nueva se destaca en la campana, no con modal intrusivo |
| **Tablas** | Paginación **por cursor** (no `offset` profundo), orden por columna, selección múltiple, columnas configurables, exportar CSV, estado vacío/cargando por tabla |
| **Gráficas** | Siempre con tabla/valor accesible, tooltip, estado vacío; sin ejes engañosos (barras desde 0) |

### 16.4 Módulos

| Módulo | Estructura y componentes | Acciones | Roles |
|---|---|---|---|
| **Resumen (Dashboard)** | Barra de filtros fija (rango, integración, fuente, estado) · franja de **atención** (alertas críticas + fallos abiertos) · tarjetas KPI con delta vs periodo previo · serie temporal (recibidos/procesados/fallidos) · embudo de estados · rechazos por motivo (top 5) · actividad reciente · estado de integraciones | Filtrar, comparar, saltar a la lista filtrada desde cada KPI | todos |
| **Pedidos** | Tabla (external_id, fuente, estado, recibido, tiempo de proceso, ⚑ duplicado conflictivo, ⚠ fallo) · filtros avanzados · búsqueda · panel lateral de vista previa | Abrir detalle, exportar CSV | todos |
| **Detalle de pedido** | Cabecera de identificadores y estado · **línea de tiempo** · pestañas: Resumen / Payload (visor JSON con copiar, aviso si purgado) / Normalizado / Validaciones / Errores y reintentos / Duplicados (comparación lado a lado) / Auditoría | Reintentar, resolver manual (según rol), copiar IDs | todos (acciones según rol) |
| **Centro de errores** | Pestañas por estado (Reintentando · Pendientes · Agotados/Permanentes · Resueltos) · tabla (pedido, etapa, clase, código, intentos n/máx, próximo reintento, última vez) · panel con historial de intentos · agrupación por firma de error | Reintentar, **reintento masivo** (selección, máx. 100, confirmación con conteo), resolver manual con nota, descartar | admin/operador (ver: todos) |
| **Alertas** | Bandeja por prioridad/antigüedad · filtros por categoría/estado/responsable · detalle con entidad enlazada, acción sugerida, historial de atención, `occurrence_count` | Tomar/asignar, marcar atendida con nota | admin/operador |
| **Integraciones** | Tarjetas/tabla con salud, última recepción, último error, "credencial ✔/✖" · detalle con fuentes asociadas y actividad · formulario de configuración (solo campos no sensibles) | Crear, editar, activar/desactivar, rotar credencial (vía Edge Function) | admin (operador lee) |
| **Reportes** | Selector de reporte, rango y agrupación · gráfica + tabla · comparación de periodo | Exportar CSV | todos |
| **Auditoría** | Tabla filtrable (evento, actor, run_id, external_id, fechas, entidad) · detalle JSON | Exportar CSV (queda registrado) | admin/auditor |
| **Equipo** | Tabla de miembros con rol, estado, invitaciones pendientes/vencidas | Invitar, cambiar rol, suspender/reactivar, quitar (con protección del último admin y MFA) | todos ven; admin gestiona |
| **Configuración** | Datos de la empresa (nombre, zona horaria) · umbrales de alertas · retención `[PENDIENTE]` · estado de MFA propio | Guardar con auditoría | admin |
| **Plataforma (superadmin)** | Lista de empresas con conteos (`platform_overview`) · crear empresa + primer admin · suspender/reactivar con motivo · **sin acceso a datos de pedidos** | Crear, suspender, reactivar | superadmin + MFA |
| **Búsqueda global (⌘K)** | Paleta de comandos con resultados agrupados por tipo y filtros avanzados | Abrir resultado, exportar | todos (auditoría: admin/auditor) |

---

## 17. Migración

### 17.1 De v0.1 a v0.2 `[PENDIENTE: confirmar que v0.1 no está aplicado]`

v0.1 era un borrador "NO EJECUTAR". **Si nunca se aplicó**, se aplica `nexora_schema_v0.2.sql` desde cero en staging. **Si se aplicó en algún staging**, lo recomendado es **recrear el proyecto** (cambian enums, FKs y se elimina `secret_ref`); no se entrega script incremental porque no hay datos de valor que preservar. Si hubiera datos reales, se redacta un script de migración dedicado tras inventariar el estado.

### 17.2 Datos legados (Data Tables de n8n → Supabase) — se conserva el plan de v0.1 `[EXISTENTE]`

Principios: **origen intacto** (105 registros de `NEXORA_AUDIT_LOG` y 3 pedidos FICT-SHOP; conteos de v0.1), respaldo previo con SHA-256, ensayo en staging, verificaciones que deben pasar todas, corrida definitiva solo tras aprobación.

1. **Respaldo (solo lectura):** exportar ambas Data Tables a CSV/JSON, calcular SHA-256, guardar en 2 ubicaciones fuera de n8n; anotar `PROCESSED_ORDERS = 3`, `AUDIT_LOG = 105`.
2. **Staging aislado:** cargar los CSV en un esquema `legacy_import` con columnas `text` crudas, sin transformar.
3. **Organización de pruebas:** `create_organization(..., is_test = true)` (p. ej. `nexora-fict-test`) y `order_sources.source_key = 'FICT-SHOP'`.
4. **Transformación (SQL re-ejecutable):** 3 pedidos → `orders` (`payload` = fila original completa, `rejection_code = 'LEGACY_UNKNOWN'` si estaban rechazados sin código) · 105 eventos → `audit_log` con `legacy_id`, `legacy_data` y `event_type` mapeado desde una **tabla de equivalencias a aprobar** `[PENDIENTE]` (P3) · un evento `LEGACY_IMPORT` por lote (no cuenta entre los 105). El índice único parcial sobre `legacy_id` hace la carga idempotente.
5. **Verificaciones (todas):** `count(audit_log WHERE legacy_id IS NOT NULL) = 105`; `count(orders) = 3`; 0 grupos repetidos de `(org, source, external_id)`; 0 huérfanos; 0 eventos sin mapear; hash fila-a-fila de `legacy_data` contra el origen; todo con `is_test = true` y fuente `FICT-SHOP`.
6. **Ensayo ×2 en staging** con resultado idéntico → aprobación → corrida definitiva **dentro de una transacción** con verificaciones antes del `COMMIT` (`ROLLBACK` si falla).
7. **Reversión:** `audit_log` es inmutable, por lo que el ensayo se hace en staging (descartable). En producción la protección es la transacción con verificaciones; tras el `COMMIT` el origen sigue intacto y el respaldo permite reconstruir. Retirar un lote ya confirmado requeriría un procedimiento de excepción **aprobado y documentado** (ventana de migración con rol dedicado) — no se incluye en el SQL.
8. **Corte (cutover):** n8n apunta a Supabase solo cuando staging pase todas las pruebas; el workflow antiguo se **desactiva, no se borra**; las Data Tables se conservan en solo lectura.

> Dato nuevo que ya cuenta el esquema: los pedidos legados necesitan `payload` con forma de **objeto JSON** (`CHECK jsonb_typeof = 'object'`). Si alguna fila legada tuviera otra forma, la carga fallará de forma visible; se resuelve en el ensayo.

---

## 18. Despliegue

| Etapa | Contenido | Puerta de aprobación |
|---|---|---|
| **E1 · Diseño** | Esta entrega (v0.2) | Aprobación del propietario + respuestas a §20 |
| **E2 · Staging de datos** | Proyecto Supabase *staging*; aplicar SQL como migraciones versionadas (Supabase CLI); correr pruebas de RLS/idempotencia/estados | Batería §19.1–19.4 en verde |
| **E3 · Migración de ensayo** | Cargar legado en staging (§17.2) | Verificaciones completas ×2 |
| **E4 · n8n** | Analizar el export, adaptar **una copia** apuntando a staging; añadir workflows de reintentos, alertas, salud | Pruebas E2E (§19.6) |
| **E5 · Dashboard MVP** | Autenticación + Fase 1 de UI | Pruebas por rol |
| **E6 · Producción** | Proyecto de producción (plan con backups/PITR), mismas migraciones, migración de datos con transacción, *cutover* de n8n, monitoreo, plan de *rollback* escrito | Aprobación explícita |
| **E7 · Endurecimiento comercial** | Límites por plan, retención, soporte, primera empresa real | — |

**Componentes a desplegar:**

| Componente | Detalle |
|---|---|
| **Base de datos** | Migraciones versionadas; un script por cambio; revisión por PR; el mismo artefacto en staging y producción |
| **Edge Functions** | `invite-member`, `create-organization`, `set-organization-active`, `set-integration-secret` (todas verifican sesión `aal2` y rol antes de usar `service_role`); `export-csv` opcional para exportaciones grandes |
| **n8n** | Workflows: *ingesta* (por empresa, parametrizado, no clonado), *worker de reintentos* (cada 1–2 min → `claim_retries`), *evaluador de alertas* (cada 1–5 min → `evaluate_alerts`), *salud de integraciones* (`report_integration_health`), *retención* (diaria → `purge_order_payloads`) |
| **Frontend** | Variables solo con clave pública; CI con escaneo de secretos y comprobación de que `service_role` no está en el *bundle* |
| **Observabilidad básica (Fase 1)** | Errores de n8n, errores de Edge Functions, alerta interna de NEXORA si el worker de reintentos o el evaluador no se ejecutan en N minutos (*dead-man switch*: ver R-06) |

Configuración recomendada de Auth: desactivar registro público; MFA TOTP habilitado; política de contraseñas; plantillas de invitación en español.

---

## 19. Pruebas (plan — **ninguna ejecutada**)

Cada prueba debe registrar resultado y fecha. Entorno: staging con datos sintéticos.

### 19.1 Aislamiento (RLS)
- Usuarios de dos empresas A y B: A **no ve** pedidos, auditoría, fallos, alertas, miembros ni integraciones de B (`SELECT`); intentos de `INSERT/UPDATE/DELETE` directos desde el cliente fallan.
- Usuario sin membresía: 0 filas en todo. `anon`: sin acceso a tablas ni funciones.
- Empresa **suspendida**: sus miembros pierden acceso inmediato a todo.
- Intento de FK cruzada (`audit_log` o `failed_orders` apuntando a un pedido de otra empresa): rechazado por FK compuesta.
- Un admin intenta fijar el secreto/credencial de una integración de otra empresa: rechazado.
- `platform_admins` e historial: ningún usuario autenticado puede leerlos directamente.

### 19.2 Roles y permisos
- Matriz de §8 caso por caso: operador no lee auditoría pero **sí** `order_timeline` de su pedido; auditor no reintenta ni atiende alertas; operador no administra miembros ni integraciones.
- Funciones administrativas **sin MFA (`aal1`)** rechazadas; con `aal2` aceptadas.
- Nadie puede degradar/suspender/quitar al **último admin** (probar también 2 admins quitándose mutuamente **en paralelo**).
- Invitación vencida no se acepta; reinvitar la renueva; un miembro existente no se re-invita.

### 19.3 Idempotencia y concurrencia
- 50 llamadas **concurrentes** a `ingest_order` con el mismo `(org, source, external_id)`: 1 fila en `orders`, 49 en `duplicate_attempts` y 49 eventos `DUPLICATE_DETECTED`. Mismo `external_id` en otra empresa u otra fuente: permitido. `" 1001"` ≡ `"1001"` (normalizado).
- Duplicado con contenido distinto: `same_payload=false`, `has_conflicting_duplicate=true`, contenido original **intacto**, `payload` del intento guardado.
- Fuente inactiva o integración desactivada: `ingest_order` rechaza.
- **Concurrencia de reintentos:** 2 workers ejecutando `claim_retries` a la vez: ningún caso reclamado dos veces; `lease` vencido permite retomar; el intento huérfano queda cerrado con `lease_expired`.
- **Interbloqueos:** estrés mezclando `record_failure`, `claim_retries`, `request_retry`, `resolve_failure_manually` sobre los mismos pedidos: 0 *deadlocks*.

### 19.4 Auditoría, estados y reintentos
- `UPDATE`/`DELETE`/`TRUNCATE` sobre `audit_log` fallan para `service_role`, admin y usuarios; `DELETE` sobre `orders`, `failed_orders`, intentos y duplicados también.
- **Borrar un usuario con eventos de auditoría funciona** (corrige P-01) una vez removidas sus membresías.
- `service_role` **no puede** hacer `INSERT/UPDATE/DELETE` directo en tablas de negocio (P-03); sí puede ejecutar las funciones.
- Transiciones inválidas rechazadas por trigger incluso con `UPDATE` directo del propietario; cada transición válida genera su evento **en la misma transacción** (forzar un error posterior y comprobar que no queda evento huérfano).
- `payload`/`external_id`/`received_at` inmutables; el payload solo cambia por `purge_order_payloads`.
- **Fallos:** fallo forzado → 1 caso `pending`, intento 1; backoff 5→10→20→40→80 min (con jitter); al superar `max_retries` → `abandoned`+`RETRY_EXHAUSTED`; error `permanent` → `abandoned` sin reintentos; reintento exitoso → caso `resolved (retry_completed)` y **cero** pedidos nuevos; un nuevo fallo tras `abandoned` **no** crea una segunda fila abierta (P-05); el historial de intentos conserva **todos** los errores.
- **Verificación específica de P-04:** ejecutar `record_failure` dos veces para el mismo pedido (primera inserta, segunda actualiza) y confirmar que no falla por tipos.
- `request_retry_bulk`: >100 rechaza; escalonado de 2 s; reporta los saltados con motivo.
- `resolve_failure_manually` sin nota (<5 caracteres) rechaza; deja `resolved_by` y evento.

### 19.5 Alertas
- Cada una de las 7 reglas se dispara con datos sintéticos y se cierra sola (salvo `duplicate_conflict`).
- Dedupe: 100 evaluaciones con la condición persistente → 1 alerta con `occurrence_count` creciente. Cooldown: alerta resuelta que reaparece dentro de 60 min no crea otra y suma `suppressed_count`.
- Dos `evaluate_alerts` simultáneas para la misma empresa: no hay alertas duplicadas.
- Operador/administrador atiende y asigna; auditor no.

### 19.6 Integración con n8n (E2E en staging)
Con datos FICT-SHOP: flujo feliz, rechazo, duplicado exacto, duplicado conflictivo, error transitorio con recuperación, error permanente, reintento manual y masivo. Requiere el export del workflow (P2).

### 19.7 Seguridad
- Escaneo de secretos: ninguna clave `service_role` en *bundle* del frontend, repositorio ni JSON de workflows exportados.
- `config` con claves `token`/`password` rechazado por el `CHECK`. Revisar falsos positivos con nombres reales de configuración.
- Edge Functions rechazan sesión `aal1`. Funciones definer no ejecutables por `anon` ni `authenticated` salvo las listadas.
- Revisión de privilegios: consulta a `information_schema.role_table_grants`/`routine_privileges` contrastada con §9.

### 19.8 Migración, rendimiento y recuperación
- Verificaciones de §17.2, ensayo repetido dos veces con resultado idéntico.
- Carga: ráfagas de pedidos y consultas del dashboard con volumen simulado; revisar `EXPLAIN` de `dashboard_summary`, `global_search` y las políticas RLS (confirmar uso de índices, p. ej. el *trigram*).
- **Simulacro de restauración** desde backup/PITR en staging y ejecución posterior de §19.1.

---

## 20. Decisiones pendientes y preguntas abiertas

### 20.1 Datos que siguen sin confirmar (de v0.1 §0; **ninguno respondido aún**)

| # | Pregunta | Impacto en v0.2 |
|---|---|---|
| P1 | Estructura exacta de las Data Tables (`NEXORA_PROCESSED_ORDERS`, `NEXORA_AUDIT_LOG`) con 2–3 filas de ejemplo | Mapeo de migración; campos de `normalized`; `payload` debe ser objeto JSON |
| P2 | Export del workflow n8n (JSON, **sin credenciales**) | Etapas reales (`stage`), códigos de error, clasificación transitorio/permanente, puntos de llamada a las RPC. **Hasta entonces el flujo de §12–13 es patrón objetivo, no descripción de n8n** |
| P3 | Valores reales de eventos/estados en la auditoría actual | Tabla de equivalencias a `audit_event` |
| P4 | Cómo entran hoy los pedidos (webhook/polling/manual) y plataformas reales | Diseño de `integrations`/`order_sources`, `expected_interval_minutes` |
| P5 | Campos de un pedido y reglas de validación actuales | `validation_result`, `rejection_code`, columnas normalizadas |
| P6 | Cómo se forma `external_id` (¿único por plataforma o por tienda?) | Si es único por tienda, basta `source` por tienda (§11.1); si es por plataforma, se necesita revisar la clave |
| P7 | ¿Un usuario puede pertenecer a varias empresas? | Selector de empresa y UX; el esquema lo permite |
| P8 | n8n cloud o self-hosted, versión, dónde se aloja el dashboard | Conexión (HTTP vs Postgres), red, despliegue, D-03 |
| P9 | ¿Los 105 registros son los únicos? ¿Los `external_id` de FICT-SHOP son únicos? | Verificación de migración |
| P10 | ¿Quién es el superadmin? ¿Se facturará por empresa? | `platform_admins`, planes y límites (Fase 3) |
| P11 | Requisitos legales (datos personales de clientes finales, retención de auditoría) y región del proyecto | Retención, cifrado, región |

### 20.2 Decisiones de diseño nuevas

| ID | Decisión | Recomendación v0.2 |
|---|---|---|
| D-01 | ¿Reanudar un reintento desde la etapa fallida o desde el inicio? | Desde la etapa fallida (`resume_status`); requiere que n8n sea idempotente por etapa (P2) |
| D-02 | Valores por defecto de reintentos (`max_retries=5`, base 5 min, tope 6 h, lease 15 min) | Aceptar como punto de partida; ajustar con datos reales |
| D-03 | Credenciales: ¿Vault de Supabase o credenciales nativas de n8n? | Vault si n8n necesita leerlas dinámicamente por empresa; credenciales n8n si son pocas y estáticas |
| D-04 | Acceso de soporte del superadmin a datos de una empresa | Por defecto **no**; si se requiere, acceso temporal, consentido y auditado (diseño aparte) |
| D-05 | ¿Evidencia de manipulación de auditoría (hash encadenado o anclaje periódico fuera de la base)? | Postergar a Fase 4; un hash encadenado serializaría las escrituras por empresa y tiene costo de concurrencia |
| D-06 | Definición de tasa de éxito (¿excluir pendientes?) | Excluir pendientes (§15.2); confirmar con negocio |
| D-07 | ¿Se pueden reprocesar pedidos **rechazados** tras corregir la causa? | v0.2: no (terminal). Si se necesita, añadir transición `rejected→received` con permiso y auditoría explícitos |
| D-08 | `external_id` con diferencias de mayúsculas/ceros a la izquierda | v0.2 solo recorta espacios; normalizaciones adicionales dependen de P6 |
| D-09 | Canales de notificación externa y destinatarios | Postergar a Fase 3 (§10.5) |
| D-10 | Plazos de retención (payload y auditoría) y RPO/RTO | Propuestas en §9.6; requieren validación legal/negocio |
| D-11 | Validación de `integrations.provider` como texto libre vs catálogo | Texto libre con formato `^[a-z0-9_]{2,40}$`; un catálogo cuando haya ≥3 proveedores |

---

## 21. Roadmap

**Cambios sobre las fases propuestas, con justificación:**
1. **El esquema se entrega completo desde la Fase 1.** Lo que cambia por fase es la **UI y los workflows habilitados**, no la base: `failed_order_attempts`, `duplicate_attempts` y las columnas de trazabilidad **no se pueden reconstruir con datos históricos** si se añaden tarde (se perdería el historial desde el día uno).
2. **Pruebas de aislamiento y MFA administrativo pasan a la Fase 1** (el requisito "aislamiento real" no es una función de la Fase 2).
3. **Reintentos con historial y prevención de simultaneidad se quedan en Fase 1** (como en tu propuesta) porque la idempotencia depende de ellos al recuperar fallos.
4. **Alertas básicas (acumulación de errores y reintentos agotados) se anticipan a Fase 1** como contador en el dashboard; el resto de reglas, bandeja y asignación quedan en Fase 2.

| Fase | Objetivo | Contenido |
|---|---|---|
| **1 · Núcleo funcional** | Procesar pedidos con garantías | Auth + MFA admin · multiempresa y selector · `ingest_order` con idempotencia · máquina de estados · validaciones y rechazos con código · auditoría inmutable · errores con historial de intentos, backoff, `claim_retries` y reintento individual · dashboard básico (`dashboard_summary`, comparación de periodo, filtros) · lista y detalle de pedido · migración legada · **batería de pruebas §19.1–19.4** |
| **2 · Control operativo** | Operar con confianza | Línea de tiempo completa y comparación de duplicados · Centro de errores completo (masivo, resolución manual) · bandeja de alertas (7 reglas, asignación, dedupe) · gestión de integraciones y salud · búsqueda global · exportación CSV con registro · Realtime |
| **3 · SaaS** | Vender y administrar | Superadmin (`platform_overview`, alta/suspensión) · invitaciones completas · reportes completos · configuración por empresa (umbrales, retención) · **límites de uso y planes comerciales** (diseño de `plans`/uso en esta fase) · notificaciones externas (§10.5) |
| **4 · Escalabilidad** | Operar a escala | Observabilidad y monitoreo avanzado · pre-agregados/vistas materializadas para dashboard y reportes · particionado de `audit_log` y archivo · gestión de incidentes · backups verificados con simulacros periódicos · optimización de índices y RLS según `EXPLAIN` real · D-05 (evidencia de manipulación) |

---

## 22. Riesgos

| ID | Riesgo | Prob. | Impacto | Mitigación |
|---|---|:-:|:-:|---|
| R-01 | El workflow real de n8n no coincide con el patrón supuesto (etapas, errores, idempotencia por etapa) | Alta | Alto | Analizar el export **antes** de E4 (P2); parametrizar `stage`; sin afirmaciones sobre n8n hasta entonces |
| R-02 | El SQL v0.2 contiene errores de sintaxis o semántica **no detectados** (no se ejecutó) | Media | Alto | Correr en staging; la batería §19 es la puerta; atención especial a P-04 y a las FK compuestas |
| R-03 | El `CHECK` anti-secretos en `config` rechaza configuraciones legítimas | Media | Bajo | Ajustar la expresión tras ver las configuraciones reales; es defensa heurística, no la garantía principal |
| R-04 | Admin sin MFA enrolado queda sin poder administrar | Media | Medio | Flujo guiado de enrolamiento al primer ingreso; documentar |
| R-05 | Rendimiento de agregados sobre `orders` con millones de filas | Media | Medio | Índices por org/fecha; límite de 400 días; pre-agregados en Fase 4 |
| R-06 | Workers (reintentos, alertas) dejan de ejecutarse y nadie lo nota | Media | Alto | *Dead-man switch*: alerta si no hay evidencia de ejecución reciente (a diseñar en Fase 1/2); monitoreo de n8n |
| R-07 | Revocar escritura a `service_role` rompe alguna herramienta de Supabase | Baja | Medio | Probar en staging; mantener el rol propietario de las funciones; la Edge Function usa funciones, no tablas |
| R-08 | Volumen de auditoría crece (cada duplicado y cambio de estado escribe una fila) | Media | Medio | Índices parciales; particionado en Fase 4; control de ráfagas de duplicados |
| R-09 | Quien tenga rol DDL puede eludir triggers de inmutabilidad | Baja | Alto | Acceso mínimo y con MFA a Supabase; migraciones por PR; D-05 |
| R-10 | Datos personales de clientes finales en `payload` sin política de retención definida | Media | Alto | `purge_order_payloads` + decisión legal (P11/D-10) antes de producción |
| R-11 | Retrasar P1–P11 bloquea la migración y el E2E | Alta | Medio | Priorizar P2 y P1: desbloquean E3 y E4 |
| R-12 | Cambios futuros de `audit_event` (enum) complican migraciones (`ADD VALUE` no admite transacciones largas en algunas versiones) | Media | Bajo | Agrupar nuevos valores en migraciones propias; si crece, migrar a `text` + `CHECK` |

---

## 23. Criterios de aceptación

Una versión se considera aceptable **solo si todos los criterios de su alcance pasan en staging** (y se guarda evidencia).

**Idempotencia y pipeline**
- **AC-01** 50 envíos concurrentes del mismo pedido producen exactamente 1 pedido y 49 duplicados registrados.
- **AC-02** Ningún pedido puede saltarse la máquina de estados, ni por función ni por `UPDATE` directo.
- **AC-03** Cada cambio de estado deja su evento en la misma transacción (no hay evento sin cambio ni cambio sin evento).
- **AC-04** Un duplicado con contenido distinto no altera el pedido original y queda comparable y alertado.
- **AC-05** `external_id` con espacios laterales no evade la idempotencia.

**Errores y reintentos**
- **AC-06** Un pedido tiene como máximo un caso de fallo abierto en todo momento (incluido tras `abandoned`).
- **AC-07** El historial de intentos conserva cada error, con etapa, código, run y quién lo disparó; no es modificable.
- **AC-08** Dos workers concurrentes nunca ejecutan el mismo caso; un lease vencido permite retomarlo.
- **AC-09** El backoff sigue 5·2ⁿ min con tope 6 h y el límite de reintentos se respeta; los errores permanentes no se reintentan solos.
- **AC-10** El reintento masivo rechaza >100 y escalona; informa los casos saltados.
- **AC-11** Un reintento exitoso no crea un pedido nuevo y cierra el caso automáticamente.
- **AC-12** Toda resolución manual exige nota y registra quién la hizo.

**Seguridad y aislamiento**
- **AC-13** Un usuario de la empresa A no obtiene ninguna fila de la empresa B por ninguna vía (tablas, funciones, búsqueda, reportes, Realtime).
- **AC-14** Ninguna escritura directa a tablas de negocio es posible para usuarios ni `service_role`.
- **AC-15** Toda operación administrativa exige rol admin **y** MFA, y deja evento de auditoría.
- **AC-16** Nunca puede quedar una empresa sin administrador activo, ni siquiera bajo concurrencia; una empresa suspendida pierde el acceso al instante.
- **AC-17** Ninguna credencial aparece en tablas, respuestas de API, frontend, repositorio ni JSON de workflows.
- **AC-18** `audit_log` y las tablas históricas no admiten `UPDATE`/`DELETE`/`TRUNCATE` por ninguna ruta de la API.

**Producto y UX**
- **AC-19** El dashboard muestra todas las métricas de §15.2 con las definiciones exactas, comparación de periodo y filtros; ninguna cifra sin fuente.
- **AC-20** La ficha del pedido muestra todos los datos de §14.1 y una línea de tiempo con duraciones; un operador la ve sin acceso a la auditoría completa.
- **AC-21** Las 7 alertas se generan, no se repiten (dedupe/cooldown), se pueden tomar/asignar/resolver y quedan registradas.
- **AC-22** La búsqueda global localiza por `external_id`, `run_id`, errores, integraciones, auditoría y alertas, y respeta los permisos por rol.
- **AC-23** Toda exportación CSV queda registrada y neutraliza fórmulas (*CSV injection*).
- **AC-24** Todos los módulos implementan estados de carga, vacío, error, sin permiso y son utilizables en móvil.

**Datos y continuidad**
- **AC-25** La migración legada pasa las verificaciones de §17.2 y es repetible con resultado idéntico.
- **AC-26** Existe un simulacro de restauración exitoso documentado antes de producción.

---

*Fin del documento. Sin pruebas ejecutadas; requiere revisión y aprobación antes de la Etapa 2.*
