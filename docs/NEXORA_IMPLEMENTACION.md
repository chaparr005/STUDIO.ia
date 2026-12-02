# Documentación Técnica de NEXORA

## 1. Alcance implementado en este workspace
Este proyecto implementa la arquitectura base funcional de **NEXORA** sobre **React + TypeScript + Tailwind CSS + Express (`server.ts`)**, junto con los scripts SQL aditivos de **PostgreSQL / Supabase** (`supabase/migrations/0001_nexora_core_rbac_rls.sql` y `supabase/seeds/0001_seed_rbac_base.sql`).

> **Nota de transparencia técnica**: Este entorno de ejecución no tiene credenciales ni herramientas conectadas hacia el repositorio privado externo `chaparr005/NEXORA` ni hacia instancias remotas de Supabase o n8n, por lo que no se han modificado ni eliminado sistemas externos ni registros previos.

## 2. Módulos implementados
- **Autenticación y Sesión Segura (`server.ts`, `server/security/crypto.ts`)**:
  - Inicialización única (`POST /api/auth/bootstrap`) para crear el primer `platform_super_admin` sin credenciales pregrabadas.
  - Hashing de contraseñas con `scrypt` + `timingSafeEqual`.
  - Tokens `Bearer` firmados con HMAC-SHA256 y mantenidos en memoria React (nunca en `localStorage`).
- **RBAC Multiempresa y Roles Personalizados (`server/rbac/permissions.ts`, `supabase/migrations/0001_nexora_core_rbac_rls.sql`)**:
  - Roles base del sistema: `owner`, `admin`, `member`, `guest`.
  - Roles personalizados aislados por `organization_id`.
  - Reglas antiescalación en creación de roles y asignación de miembros.
- **NEXORA MASTER CONTROL (`src/components/MasterControlView.tsx`)**:
  - Gobierno transversal exclusivo para `platform_super_admin` (creación de empresas, cambio de plan/estado con motivo obligatorio registrado en auditoría y consola global de eventos).
- **Agentes de IA y Orquestación n8n (`server/ai/geminiGateway.ts`, `src/components/AgentsView.tsx`)**:
  - Integración server-side con `@google/genai` (`gemini-4-hydrogen` / `gemini-3.1-flash-lite`).
  - Herramientas curadas bajo contexto de permisos del usuario invocador (`get_org_summary`, `list_integrations`, `get_recent_audit`).
  - Compuerta **Human-in-the-Loop (HITL)** para acciones externas sensibles y webhook callback `/api/webhooks/n8n/callback` protegido con HMAC-SHA256 y ventana anti-replay.
- **Integraciones Progresivas (`server/integrations/adapters.ts`, `src/components/IntegrationsView.tsx`)**:
  - Conectores independientes para **Aeropy**, **Pizza Smart**, **AutoClipper** y **n8n** con protección SSRF y enmascaramiento de secretos.
- **Auditoría Inmutable (`src/components/AuditView.tsx`)**:
  - Registro *append-only* con `traceId`, `beforeState`/`afterState`, redacción automática de secretos y exportación auditada a CSV/JSON.
- **NEXORA Autonomous Core — Fase 2 (`server/core/autonomousCore.ts`, `server/core/workspaceInspector.ts`, `server/core/futureInterfaces.ts`, `src/components/AutonomousCoreView.tsx`)**:
  - Consola conversacional con sesiones persistentes aisladas por `organization_id` y permisos RBAC (`core:read`, `core:execute`, `core:approve`).
  - Flujo estructurado `SOLICITUD → ANÁLISIS → PLANIFICACIÓN → APROBACIÓN → EJECUCIÓN → VERIFICACIÓN → AUDITORÍA`.
  - Niveles de autonomía controlada: **Nivel 1** (lectura/diagnóstico directo), **Nivel 2** (blueprints reversibles de autoevolución), **Nivel 3** (cambios operativos bajo `core:approve`), **Nivel 4** (operaciones críticas reservadas a `platform_super_admin`).
  - Contratos de integración preparados para **Fase 3 (NEXORA Builder)**, **Fase 4 (Knowledge Network / pgvector)** y **Fase 6 (AI Gateway multiproveedor)**.

## 3. Endurecimiento de Seguridad Aplicado en Fase 2
- **Cifrado en reposo AES-256-GCM (`server/security/crypto.ts`)**: las credenciales de integraciones se cifran en servidor con `NEXORA_ENCRYPTION_KEY` antes de persistirse (`enc:v1:...`) y jamás se devuelven en texto plano al navegador.
- **Despacho HITL verificado (`server.ts`, `server/store/nexoraStore.ts`)**: al aprobar una acción HITL de agente, el servidor ejecuta realmente el webhook n8n o la prueba de integración autorizada y registra `completed` o `failed` según la respuesta real obtenida.
- **Contabilidad de tokens de entrada/salida**: registro de `tokensInput` y `tokensOutput` cuando `@google/genai` devuelve metadatos de uso.
- **Estados honestos de integración**: los adaptadores sin endpoint configurado inician en estado `pending`.

## 4. Separación de Ambientes (`development`, `staging`, `production`)
Configurar la variable `NEXORA_ENV` (`development` | `staging` | `production`) en cada entorno:
- Cada ambiente aísla su almacenamiento local en `.nexora-data/<env>.json` y debe apuntar a proyectos Supabase, instancias n8n y secretos distintos en producción.
- Las migraciones SQL en `supabase/migrations/` (`0001_nexora_core_rbac_rls.sql`, `0002_autonomous_core_and_foundations.sql`) son **100% aditivas** (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `ON CONFLICT DO NOTHING`) para no alterar tablas ni registros previos al aplicarse sobre un entorno real con respaldo.

## 5. Limitaciones Actuales Conocidas
- No existe `.git` inicializado ni conexión al repositorio privado externo `chaparr005/NEXORA`; los blueprints de NEXORA Builder generan vistas previas de cambios sin ejecutar commits remotos.
- Si `GEMINI_API_KEY` no está definida en el entorno servidor, el Autonomous Core opera en modo `deterministic_inspector` y lo indica explícitamente en la interfaz y en los registros.
- Si `SUPABASE_URL` / `N8N_WEBHOOK_BASE_URL` no están configuradas, el sistema conserva el aislamiento en `.nexora-data/` y reporta con honestidad que el destino externo no está conectado.

## 6. NEXORA Control Center — Fase 2.5
Se incorporó un centro de operaciones multiempresa modular (`src/App.tsx`) con navegación lateral filtrada por permisos RBAC:

1. **Inicio / Dashboard (`src/components/DashboardView.tsx`)**: estado real de NEXORA, n8n, Supabase y Proveedores de IA (`pending` / `configured` / `connected` / `error` sin simulaciones), agentes activos/pausados, automatizaciones, tareas pendientes, alertas, errores recientes y consumo de tokens (`tokensInput` / `tokensOutput`).
2. **Autonomous Core (`src/components/AutonomousCoreView.tsx`)**: diagnósticos de n8n (Nivel 1) y propuestas aprobables (Nivel 3) para registrar integraciones, plataformas sociales y enlaces con AutoClipper/n8n.
3. **Automatizaciones (`src/components/AutomationsView.tsx`)**: flujo visual `Agente / Evento → n8n → AutoClipper / Aeropy / Pizza Smart / Red Social`, historial de ejecuciones y cola HITL.
4. **Módulo n8n (`src/components/N8nView.tsx`, `server/integrations/n8nClient.ts`)**: configuración de URL base, API Key y secreto HMAC-SHA256 cifrados en servidor con AES-256-GCM, prueba real contra `/api/v1/workflows` y `/api/v1/executions`, vinculación de workflows, ejecución webhook verificada y botón externo seguro `"Abrir editor de n8n"`.
5. **Integraciones (`src/components/IntegrationsView.tsx`, `server/integrations/adapters.ts`)**: 9 conectores base (`aeropy`, `pizza_smart`, `autoclipper`, `n8n`, `supabase`, `github`, `google_gemini`, `openai`, `anthropic`) + formulario extensible para nuevas integraciones por organización.
6. **Redes Sociales (`src/components/SocialView.tsx`)**: arquitectura extensible OAuth2 (`tiktok`, `instagram`, `facebook`, `youtube`, `x`, `linkedin` + plataformas personalizadas), sin almacenamiento de contraseñas, con vínculo a AutoClipper/n8n, compuerta HITL activa por defecto y avisos explícitos sobre revisiones de API oficiales.
7. **Agentes de IA (`src/components/AgentsView.tsx`)** y **Proveedores de IA (`src/components/AiProvidersView.tsx`, `server/ai/providerClient.ts`)**: enrutamiento entre `google_gemini` (exclusivo vía variable servidor `GEMINI_API_KEY`, sin captura de clave desde el navegador), `openai`, `anthropic`, `openai_compatible` y `local`, más pausa/reactivación de agentes.
8. **Empresas y usuarios (`src/components/RbacView.tsx`)**, **Credenciales y conexiones (`src/components/CredentialsView.tsx`)**, **Historial y auditoría (`src/components/AuditView.tsx`)**, **Configuración (`src/components/SettingsView.tsx`)** y **NEXORA Master Control (`src/components/MasterControlView.tsx`)**.
9. **Migración SQL aditiva (`supabase/migrations/0003_control_center_modules.sql`)**: tablas `n8n_instances`, `n8n_workflows`, `n8n_executions`, `social_accounts` y `ai_provider_configs` con RLS multiempresa.

## 7. Estrategia Segura de Sincronización Git (`https://github.com/chaparr005/NEXORA`)
Este entorno no dispone de carpeta `.git` ni credenciales personales de GitHub hacia `chaparr005/NEXORA`. Para sincronizar estos cambios en tu máquina local o entorno CI sin sobrescribir trabajo remoto ni exponer secretos:

1. **Verifica `.gitignore` antes de inicializar o copiar archivos**: confirma que `.env`, `.env.*`, `.nexora-data/`, `node_modules/` y `dist/` permanezcan ignorados (nunca subas `.env` ni tokens reales).
2. **Clona en una carpeta limpia y crea una rama dedicada**:
   ```bash
   git clone https://github.com/chaparr005/NEXORA.git nexora-sync
   cd nexora-sync
   git fetch origin
   git checkout -b feat/control-center-phase-2-5
   ```
3. **Sincroniza los archivos del proyecto (sin `.env` ni `.nexora-data/`)**, revisa `git status` y `git diff` para confirmar que no hay claves ni archivos locales sensibles:
   ```bash
   git status
   git diff --stat
   ```
4. **Ejecuta pruebas y compilación antes de subir**:
   ```bash
   npm test
   npm run lint
   npm run build
   ```
5. **Haz commit y push a la rama nueva para abrir Pull Request en GitHub** (evita `git push --force` sobre `main`):
   ```bash
   git add .
   git commit -m "feat: nexora control center phase 2.5 (n8n, social oauth2, ai providers, rbac)"
   git push -u origin feat/control-center-phase-2-5
   ```

