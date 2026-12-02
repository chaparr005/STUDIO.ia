# NEXORA — Plataforma Empresarial Multiempresa

Plataforma multiempresa construida con **React 19 + TypeScript + Tailwind CSS + Express** con aislamiento por organización (RBAC / RLS), **NEXORA Master Control**, **Autonomous Core**, centro operativo de pedidos/errores/alertas v0.2, agentes de IA server-side (`@google/genai` y proveedores externos), orquestación **n8n** con firmas HMAC-SHA256 y auditoría inmutable.

## Stack Tecnológico

- **Frontend:** React 19, Vite 8, Tailwind CSS 4, Lucide Icons, Motion
- **Backend:** Node.js (`>= 20.11`), Express 4, TypeScript (`tsx`), Zod
- **IA:** `@google/genai` (server-side) + conectores OpenAI / Anthropic / OpenAI-compatible / Local
- **Base de datos / RLS:** Migraciones SQL aditivas listas para PostgreSQL / Supabase (`supabase/migrations/`) y almacenamiento local aislado por ambiente (`.nexora-data/`)
- **Testing:** Vitest

## Requisitos Previos

- **Node.js** `>= 20.11.0` (recomendado Node 22 LTS)
- **npm** `>= 10` (o **bun** si prefieres usar `bun.lock`)

## Configuración Rápida Local

1. **Instalar dependencias:**
   ```bash
   npm install
   ```

2. **Configurar variables de entorno:**
   ```bash
   cp .env.example .env
   ```
   Edita `.env` según tu ambiente (`development`, `staging`, `production`).
   > **Importante:** Nunca subas `.env` ni `.nexora-data/` al repositorio. Ambos están excluidos en `.gitignore`.

3. **Iniciar en desarrollo (Express + Vite en puerto 3000):**
   ```bash
   npm run dev
   ```
   La aplicación estará disponible en `http://localhost:3000`.

## Scripts Disponibles

| Comando | Descripción |
| :--- | :--- |
| `npm run dev` | Inicia Express + Vite middleware en modo desarrollo (`PORT=3000`) |
| `npm run build` | Compila el frontend de producción en `dist/` |
| `npm start` | Inicia el servidor Express en modo producción sirviendo `dist/` |
| `npm run lint` | Ejecuta `tsc --noEmit` para verificación estricta de tipos |
| `npm test` | Ejecuta las pruebas unitarias y de seguridad con Vitest |

## Variables de Entorno Principales (`.env.example`)

| Variable | Uso | Obligatoria |
| :--- | :--- | :--- |
| `NEXORA_ENV` | Ambiente (`development` \| `staging` \| `production`) | No (default `development`) |
| `PORT` | Puerto HTTP del servidor | No (default `3000`) |
| `GEMINI_API_KEY` | Clave server-side para `@google/genai` | Opcional (sin ella opera en modo determinístico) |
| `NEXORA_SESSION_SECRET` | Secreto HMAC-SHA256 para tokens de sesión | Recomendada en staging/producción |
| `NEXORA_ENCRYPTION_KEY` | Clave AES-256-GCM para cifrado de credenciales en reposo | Recomendada en staging/producción |
| `N8N_WEBHOOK_BASE_URL` | URL base por defecto para webhooks n8n | Opcional |
| `N8N_SIGNING_SECRET` | Secreto HMAC para verificación de callbacks n8n | Opcional |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Conexión a instancia Supabase real | Opcional |

## Migraciones SQL (PostgreSQL / Supabase)

En `supabase/migrations/` y `supabase/seeds/` se incluyen scripts **100% aditivos** para desplegar el esquema completo con RLS multiempresa:

1. `supabase/migrations/0001_nexora_core_rbac_rls.sql`
2. `supabase/migrations/0002_autonomous_core_and_foundations.sql`
3. `supabase/migrations/0003_control_center_modules.sql`
4. `supabase/migrations/0004_nexora_v02_orders_alerts.sql`
5. `supabase/seeds/0001_seed_rbac_base.sql`
6. `supabase/seeds/0002_seed_core_permissions.sql`

## Subir este Proyecto a GitHub

Si acabas de exportar o descargar el proyecto sin historial Git:

```bash
git init
git branch -M main
git add .
git status   # Verifica que NO aparezcan .env ni .nexora-data/
git commit -m "feat: initial NEXORA v0.2 repository"
git remote add origin https://github.com/<tu-usuario>/<tu-repositorio>.git
git push -u origin main
```

Al hacer push o abrir un Pull Request, el workflow de GitHub Actions (`.github/workflows/ci.yml`) ejecutará automáticamente `npm run lint`, `npm test` y `npm run build`.

Para más detalles técnicos de arquitectura y módulos, consulta [`docs/NEXORA_IMPLEMENTACION.md`](docs/NEXORA_IMPLEMENTACION.md).
