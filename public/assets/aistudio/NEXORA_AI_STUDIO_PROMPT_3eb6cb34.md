# NEXORA — Prompt para construir el frontend en Google AI Studio

> **Cómo usar este archivo (para quien lo pega):** copia TODO el contenido como prompt de sistema/instrucción inicial. Luego pide: *"Implementa la Fase 0 y detente"*, revisa, y continúa fase por fase (§15). Este prompt está alineado con `NEXORA_diseno_arquitectura_v0.2.md` y `nexora_schema_v0.2.sql`; si cambian, actualiza este archivo.
> **Importante:** este prompt NO contiene ni debe recibir credenciales. La primera versión funciona 100 % con datos simulados.

---

## 0. ROL Y OBJETIVO

Eres un ingeniero frontend senior con criterio de producto. Vas a construir el **frontend de NEXORA**, una plataforma SaaS empresarial para **gestionar, monitorear, trazar y controlar automatizaciones**, inicialmente de **procesamiento de pedidos**. NEXORA es una **consola operativa**: su valor es responder rápido *"¿qué requiere mi atención?"*, *"¿qué pasó con este pedido?"* y *"¿qué está fallando?"*.

**Reglas de oro (léelas antes de escribir código):**

1. Construye **exactamente** lo descrito aquí. No inventes módulos, tablas, campos, métricas, estados ni funciones. Si algo falta, **pregunta o deja un `TODO` documentado**; no lo improvises.
2. Toda cifra mostrada debe salir de los datos y de las definiciones de §8. **Prohibido** inventar KPIs, porcentajes o "insights" decorativos. Sin datos → estado vacío o `—`, nunca ceros ficticios.
3. La interfaz **nunca** maneja secretos: jamás muestra, recibe, almacena ni transmite credenciales de integraciones.
4. El frontend **solo lee** (consultas) y **solo escribe llamando a las funciones listadas en §8.2**. No existe `INSERT/UPDATE/DELETE` directo a tablas.
5. Es una app seria para operadores: densidad de información razonable, jerarquía clara, sin adornos que distraigan.
6. Idioma de la interfaz: **español**. Todo texto de UI vive en un único módulo de textos (`src/i18n/es.ts`).

---

## 1. CONTEXTO DEL PRODUCTO

- **Multiempresa:** un usuario puede pertenecer a varias empresas (con rol distinto en cada una). Hay un **selector de empresa**. Los datos de una empresa **nunca** se mezclan con los de otra.
- **Roles por empresa:** `admin`, `operator`, `auditor`. Más el **superadministrador de plataforma** (sección aparte, sin acceso a datos de pedidos).
- **Pedidos:** llegan desde **fuentes** (canales/tiendas, p. ej. `FICT-SHOP`) a través de **integraciones** (proveedor + configuración). Cada pedido se identifica por `(empresa, fuente, external_id)` — **único**: un mismo pedido nunca se crea dos veces; un reenvío se registra como **duplicado** (no es un pedido).
- **Flujo de estados de un pedido:** `received → validated → processing → processed`; `received → rejected`; cualquier etapa activa → `failed`; desde `failed` se **reintenta** (vuelve a `received`/`validated`/`processing`) o se **resuelve manualmente** (`processed` o `discarded`). Terminales: `processed`, `rejected`, `discarded`.
- **Errores:** cada pedido fallido tiene un **caso de fallo** con **historial de intentos**; hay reintentos automáticos (backoff exponencial), manuales y masivos controlados, y errores **permanentes** vs **transitorios**.
- **Alertas:** condiciones operativas que requieren atención humana, con prioridad, estado, responsable y acción sugerida.
- **Auditoría:** historial inmutable de todo. Visible completo solo para `admin` y `auditor`.
- **Datos de demostración:** la primera versión usa datos simulados de una empresa de pruebas con fuentes ficticias (`FICT-SHOP`, `FICT-MARKET`, `FICT-B2B`). Muestra siempre un banner discreto **"Datos de demostración"** mientras se use el cliente simulado.

---

## 2. IDENTIDAD VISUAL

**Personalidad:** precisa, confiable, serena. Una consola de operaciones, no un panel de marketing. Densidad media-alta, tipografía nítida, mucho aire entre bloques y poco ruido dentro de ellos.

### 2.1 Marca
- Wordmark **NEXORA** en mayúsculas, tracking amplio, peso 600, junto a un isotipo original simple (un nodo con tres conexiones, dibujado en SVG propio). No uses logotipos de terceros.

### 2.2 Tokens (define como variables CSS y mapea a Tailwind)

| Token | Claro | Oscuro |
|---|---|---|
| `--bg` | `#F6F8FB` | `#0A0F1A` |
| `--surface` | `#FFFFFF` | `#111827` |
| `--surface-2` | `#F1F4F9` | `#172033` |
| `--border` | `#E3E8EF` | `#243047` |
| `--ink` (texto) | `#0F172A` | `#E6EAF2` |
| `--ink-muted` | `#5B6779` | `#93A0B8` |
| `--sidebar` | `#0B1324` | `#070B14` |
| `--accent` (primario) | `#2563EB` | `#4C8DFF` |
| `--focus-ring` | `#2563EB` al 40 % | `#4C8DFF` al 50 % |

Soporta **modo claro y oscuro** (respeta `prefers-color-scheme` y permite alternar; recuerda la elección en `localStorage` con `try/catch`).

### 2.3 Colores semánticos (el color comunica **estado**, jamás decoración)

| Estado de pedido | Etiqueta ES | Color |
|---|---|---|
| `received` | Recibido | sky |
| `validated` | Validado | indigo |
| `processing` | Procesando | violet |
| `processed` | Procesado | emerald |
| `rejected` | Rechazado | amber |
| `failed` | Fallido | red |
| `discarded` | Descartado | slate |

| Severidad de alerta | Etiqueta | Estilo |
|---|---|---|
| `low` | Baja | slate |
| `medium` | Media | amber |
| `high` | Alta | orange |
| `critical` | Crítica | red sólido |

| Salud de integración | Etiqueta | Color |
|---|---|---|
| `healthy` | Saludable | emerald |
| `degraded` | Degradada | amber |
| `down` | Caída | red |
| `unknown` | Sin datos | slate |
| `inactive` | Inactiva | slate (tachado suave) |

Nunca dependas **solo del color**: acompaña siempre con texto o icono (accesibilidad).

### 2.4 Tipografía y forma
- **Inter** para interfaz; **JetBrains Mono** para IDs, `run_id`, JSON y códigos de error. Escala: 12 / 13 / 14 (base) / 16 / 20 / 24 / 30.
- Radio base 10 px (tarjetas 12, badges 999). Sombras muy sutiles; prefiere bordes de 1 px.
- Números con `font-variant-numeric: tabular-nums` en tablas y KPIs.
- Iconos: `lucide-react`, 16–20 px, trazo 1.75.
- Movimiento: transiciones de 120–180 ms; respeta `prefers-reduced-motion`.

---

## 3. ARQUITECTURA DE NAVEGACIÓN

### 3.1 Estructura global

```
HEADER (fijo)
 ├ Isotipo + selector de empresa (OrgSwitcher)
 ├ Búsqueda global (Ctrl/⌘ + K)
 ├ Indicador de datos: "En vivo" / "Actualizado hace Xs" / "Sin conexión en vivo"
 ├ Campana de alertas (contador de abiertas; punto rojo si hay críticas)
 └ Menú de usuario (tema, MFA, cerrar sesión)

SIDEBAR (por rol)
 ├ Resumen            /app/:org/overview        (todos)
 ├ Pedidos            /app/:org/orders          (todos)
 ├ Centro de errores  /app/:org/errors          (todos; acciones admin/operator)   [badge: fallos abiertos]
 ├ Alertas            /app/:org/alerts          (todos; acciones admin/operator)   [badge: abiertas]
 ├ Integraciones      /app/:org/integrations    (admin, operator[solo lectura])
 ├ Reportes           /app/:org/reports         (todos)
 ├ Auditoría          /app/:org/audit           (admin, auditor)
 ├ Equipo             /app/:org/team            (todos ven; admin gestiona)
 ├ Configuración      /app/:org/settings        (admin)
 └ ─── Plataforma     /platform                 (solo superadmin; sección separada visualmente)
```

### 3.2 Rutas completas
`/login` · `/mfa` (enrolar/verificar) · `/select-org` · `/app/:org/overview` · `/app/:org/orders` · `/app/:org/orders/:orderId` · `/app/:org/errors` · `/app/:org/errors/:failedId` · `/app/:org/alerts` · `/app/:org/alerts/:alertId` · `/app/:org/integrations` · `/app/:org/integrations/:integrationId` · `/app/:org/reports` · `/app/:org/audit` · `/app/:org/team` · `/app/:org/settings` · `/platform` · `/accept-invitation/:org` · `/403` · `/suspended` · `*` (404).

- Los filtros activos se reflejan en la **URL** (query string) para poder compartir/recargar una vista.
- Un **guard** por ruta verifica rol; si no corresponde → `/403` (no oculta en silencio).
- Si la empresa está suspendida → `/suspended`.
- Sidebar: ≥1280 px expandido · 768–1279 colapsado a iconos con tooltip · <768 **barra inferior** con 5 destinos (Resumen, Pedidos, Errores, Alertas, Más) y menú "Más" para el resto.

---

## 4. COMPONENTES (catálogo obligatorio)

Crea un **sistema de componentes reutilizable** en `src/components/`. No dupliques lógica de estado/color: todo badge sale de un único mapa de estados.

**Estructura:** `AppShell`, `Sidebar`, `Header`, `BottomNav`, `OrgSwitcher`, `GlobalSearch` (cmdk), `AlertBell`, `LiveIndicator`, `ThemeToggle`, `PermissionGate`, `MfaBanner`, `DemoBanner`.

**Datos:** `KpiCard` (valor, delta vs periodo previo, tendencia, enlace "ver lista"), `TimeSeriesChart`, `StatusFunnel`, `BarList`, `StatusBadge`, `SeverityBadge`, `HealthBadge`, `ErrorClassBadge`, `CopyableId` (monoespaciado + botón copiar + toast), `RelativeTime` (tooltip con fecha absoluta en la zona de la empresa), `Duration`, `JsonViewer` (colapsable, copiar, buscar), `DiffViewer` (comparación lado a lado de dos JSON, resalta diferencias).

**Tablas y filtros:** `DataTable` (orden, selección múltiple, columnas configurables, **paginación por cursor**, estados cargando/vacío/error, fila expandible), `FilterBar` (chips de filtros activos + "Limpiar"), `DateRangePicker` (atajos: Hoy, 24 h, 7 d, 30 d, Personalizado), `MultiSelectFilter`, `SearchInput` (debounce 300 ms).

**Dominio:**
- `OrderTimeline` — línea de tiempo vertical (ver §6.3).
- `AttemptHistory` — lista de intentos de un caso (n.º, disparador inicial/auto/manual, etapa, resultado, error, run, quién, duración).
- `RetryPolicyInfo` — muestra intentos `n / máx`, próximo reintento (con cuenta regresiva) y razón de abandono.
- `AlertCard` / `AlertDetail` — con entidad enlazada, acción sugerida, contador de ocurrencias, historial de atención.
- `IntegrationCard` — salud, última recepción, último error, "credencial ✔/✖".
- `MemberRow`.

**Diálogos y feedback:** `ConfirmDialog` (con **conteo y consecuencias**; variante que exige **escribir una palabra** para acciones críticas), `NoteDialog` (nota obligatoria ≥ 5 caracteres), `BulkRetryDialog`, `InviteMemberDialog`, `SecretRotateDialog` (**solo escritura**, ver §6.8), `Toast`, `EmptyState` (icono, explicación, acción), `ErrorState` (mensaje comprensible, código copiable, botón Reintentar), `Skeletons` (con la forma final), `ForbiddenState`.

---

## 5. PÁGINAS Y MÓDULOS

> Cada página implementa **los 5 estados**: cargando (skeleton), vacío, vacío por filtros, error y sin permiso (§9). No omitas ninguno.

### 5.1 Resumen (`/overview`)
**Propósito:** estado de la operación de un vistazo, priorizando lo que necesita atención.

Orden vertical:
1. **FilterBar fija:** rango de fechas (por defecto "24 h"), integración, fuente, estado. Interruptor **"Mostrar datos de prueba"** (apagado por defecto en empresas reales; encendido en la empresa de pruebas).
2. **Franja de atención** (solo si hay algo): alertas críticas/altas abiertas + fallos abiertos (`open_failures`), con enlaces directos. Si no hay nada: mensaje tranquilo "Sin elementos que requieran atención".
3. **Tarjetas KPI** (con **delta vs periodo anterior de igual duración**; conteos en %, tasas en **puntos porcentuales**; si el previo es 0 → "—"): Recibidos · Procesados · Rechazados · Duplicados · Pendientes · Fallidos · **Tasa de éxito** · **Tasa de rechazo** · **Tiempo promedio** (y p95 en secundario). Cada tarjeta enlaza a la lista filtrada.
4. **Serie temporal:** recibidos / procesados / fallidos por bucket (hora o día según rango), con comparación opcional de periodo.
5. **Embudo/distribución por estado actual** y **Top 5 motivos de rechazo** (con enlace al reporte).
6. **Salud de integraciones** (tarjetas compactas) y **Actividad reciente** (últimos 10 pedidos/eventos relevantes).

**Actualización:** Realtime (o simulación en el cliente mock) → re-consulta con *debounce* 2 s; `LiveIndicator` muestra "En vivo · actualizado hace Xs"; si cae, pasa a "Sondeo cada 30 s". No parpadees ni muevas el layout al refrescar.
**KPIs "instantáneos"** (`open_failures`, `active_alerts`) no dependen del rango: indícalo con un icono de ayuda.

### 5.2 Pedidos (`/orders`)
- **Tabla:** `external_id` (mono, copiable) · fuente · integración · estado (`StatusBadge`) · recibido (relativo + absoluto) · tiempo de procesamiento · iconos: ⚑ *duplicado con contenido distinto*, ⚠ *fallo abierto*, `×N` duplicados.
- **Filtros avanzados:** rango, estado (multi), fuente, integración, "solo con duplicados", "solo con conflicto", "con fallo abierto". Búsqueda por `external_id`/`run_id`.
- **Selección de fila** abre panel lateral de vista previa; clic en el id abre el detalle.
- **Acciones:** Exportar CSV (§7.3).
- Paginación por cursor, orden por recibido/estado.

### 5.3 Detalle de pedido (`/orders/:orderId`)
**Cabecera:** `external_id` grande + `CopyableId` del id interno y del `run_id`; `StatusBadge`; fuente e integración; recibido; tiempo total; acciones por rol (**Reintentar / Resolver manualmente** si hay caso abierto, solo admin/operador).

**Dos columnas en escritorio** (pila en móvil): izquierda **OrderTimeline** (§6.3); derecha **pestañas**:
1. **Resumen** — identificadores, fechas, tiempos (recibido → validado → inicio de proceso → procesado), conteo de duplicados.
2. **Payload original** — `JsonViewer`. Si el payload fue purgado (`payload_purged_at` no nulo o `{"_purged": true}`), muestra aviso "Contenido eliminado por política de retención" y conserva el hash.
3. **Normalizado** — `JsonViewer` o estado vacío "Aún no hay datos normalizados".
4. **Validaciones** — lista de reglas (`validation_result.checks[]`: regla, ✔/✖, mensaje) y resultado global; si fue rechazado: `rejection_code` + motivo.
5. **Errores y reintentos** — caso de fallo actual (`RetryPolicyInfo`) + `AttemptHistory` completo (**nunca ocultes intentos anteriores**).
6. **Duplicados** — lista de intentos duplicados; los de contenido distinto se abren en `DiffViewer` (original vs intento). Aviso destacado si `has_conflicting_duplicate`.
7. **Auditoría** — eventos del pedido (misma fuente que la línea de tiempo, en tabla con detalle JSON).

### 5.4 Centro de errores (`/errors`)
- **Pestañas por estado:** *Reintentando* (`retrying`) · *Pendientes* (`pending` + `retry_requested`) · *Agotados / Permanentes* (`abandoned`) · *Resueltos* (`resolved`). Cada pestaña con contador.
- **Tabla:** pedido (`external_id` enlazado) · etapa · clase (`ErrorClassBadge`: transitorio/permanente/desconocido) · código · intentos `n / máx` · próximo reintento · último error (relativo) · motivo de abandono.
- **Panel lateral:** `AttemptHistory` + último mensaje + quién intervino.
- **Agrupar por firma de error** (etapa + código): interruptor que agrupa filas y muestra conteo — ayuda a detectar causa común.
- **Acciones (admin/operator):**
  - **Reintentar** (individual): solo si estado `pending` o `abandoned`. Confirmación. Si estaba agotado, advierte "se concederá un intento adicional".
  - **Reintento masivo:** selección múltiple, **máx. 100**, `BulkRetryDialog` muestra el conteo, advierte "se escalonarán 2 s entre casos" y, si la selección comparte firma de error, sugiere revisar la causa antes. Al terminar muestra `requested` y la lista `skipped` con motivo.
  - **Resolver manualmente:** `NoteDialog` obligatorio; elegir *Procesado manualmente* o *Descartar* (descartar exige confirmación escribiendo "DESCARTAR").
  - Los casos en `retrying` o `retry_requested` **no** admiten reintento (botón deshabilitado con tooltip: "Ya hay un reintento en curso").
- **Auditor:** solo lectura.

### 5.5 Alertas (`/alerts`)
- **Bandeja** ordenada por severidad y antigüedad; filtros por categoría, estado, responsable, severidad. Pestañas: *Activas* (`open` + `acknowledged`) · *Cerradas* (`resolved` + `auto_resolved`).
- **`AlertCard`:** severidad, título, descripción, entidad relacionada (enlace), `occurrence_count` ("ocurrió N veces"), última vez visto, responsable, acción sugerida.
- **Categorías y etiquetas ES:** `error_accumulation` Acumulación de errores · `integration_inactive` Integración inactiva · `order_stuck` Pedidos estancados · `retries_exhausted` Reintentos agotados · `repeated_error` Error repetitivo · `connection_problem` Problema de conexión · `duplicate_conflict` Duplicado con contenido distinto.
- **Acciones (admin/operator):** **Tomar** (`acknowledge_alert`, con asignación opcional a un admin/operador activo) y **Marcar atendida** (`resolve_alert`, nota opcional pero recomendada). Muestra quién y cuándo en el **registro de atención**.
- Estado `auto_resolved`: etiqueta "Resuelta automáticamente" (la condición desapareció).
- Aviso sutil: "Las alertas repetidas se agrupan; los recurrencias recientes se suprimen temporalmente".
- **Futuro:** deja un bloque deshabilitado "Notificaciones externas — próximamente" (no implementes envío).

### 5.6 Integraciones (`/integrations`, `/integrations/:id`)
- **Lista** (tarjetas o tabla): nombre · proveedor · fuente(s) asociadas · estado (activa/inactiva) · **salud** · **última actividad** · **última recepción** · **último error** (truncado) · "Credencial configurada ✔/✖".
- **Detalle:** datos, salud, fuentes (con su `source_key` y estado), actividad reciente de pedidos, configuración **no sensible** (`JsonViewer`), intervalo esperado de recepción.
- **Acciones (solo admin, con MFA — §9.6):** crear integración, editar nombre/configuración/intervalo, **activar/desactivar** (confirmación; al desactivar advierte que se dejarán de aceptar pedidos de sus fuentes), crear/activar/desactivar fuentes, **rotar credencial**.
- **No hay "eliminar"** integración: solo desactivar.
- El **formulario de configuración rechaza** claves con aspecto de secreto (`secret`, `password`, `token`, `api_key`, `authorization`, `bearer`, `private_key`) mostrando: "Las credenciales no se guardan aquí. Use *Rotar credencial*."
- Operador: lectura.

### 5.7 Reportes (`/reports`)
Selector de reporte + rango + agrupación (hora/día/semana/mes) + filtros (integración/fuente) → **gráfica + tabla** + **comparación de periodo** + **Exportar CSV**. Reportes (y su fuente de datos, §8.2): Pedidos por periodo · Procesados vs fallidos · Rechazos por motivo · Errores por integración · Tiempo promedio de procesamiento · Reintentos por periodo · Duplicados · Actividad por fuente · Evolución de la operación. **No añadas reportes nuevos.** Límite de rango: 400 días (valida en el cliente con mensaje claro).

### 5.8 Auditoría (`/audit`) — admin y auditor
Tabla filtrable: fecha · evento (etiqueta ES + icono) · actor (usuario/n8n/sistema/superadmin/programador) · pedido (enlace) · `external_id` · `run_id` · entidad. Filtros: evento (multi), actor, rango, `run_id`, `external_id`, entidad. Fila expandible con `details` JSON. **Exportar CSV** (queda registrado en auditoría — llama `log_export('audit')`). Aviso permanente: "La auditoría es inmutable".

### 5.9 Equipo (`/team`)
- Tabla: nombre/email · rol · estado (`active`, `invited` [con vencimiento; "vencida" si pasó], `suspended`) · desde.
- **Acciones (admin + MFA):** Invitar (email + rol), reenviar invitación, cambiar rol, suspender/reactivar, quitar.
- **Protección del último administrador:** si la acción dejaría la empresa sin admin activo, el botón se deshabilita con tooltip y, si aun así el servidor lo rechaza, muestra el mensaje del error. Confirmaciones con consecuencias ("María perderá el acceso de inmediato").
- Todos los roles ven la lista; solo admin ve las acciones.

### 5.10 Configuración (`/settings`) — admin
Secciones: **Empresa** (nombre, zona horaria — validada contra lista IANA), **Alertas** (tabla de reglas: habilitada, severidad, umbral, ventana, enfriamiento; con los valores por defecto visibles y botón "Restablecer"), **Retención de datos** *(solo informativa/deshabilitada: "Pendiente de definición")*, **Seguridad** (estado de MFA propio). Guardar con confirmación y toast.

### 5.11 Plataforma (`/platform`) — solo superadmin con MFA
Lista de empresas con **solo conteos** (miembros activos, pedidos 24 h, fallos abiertos, alertas abiertas, último pedido) — **nunca contenido de pedidos**. Acciones: **Crear empresa** (nombre, slug, zona horaria, ¿es de pruebas?, email del primer admin), **Suspender** (motivo obligatorio ≥ 5 caracteres) y **Reactivar**. Deja claro en pantalla: "El superadministrador no tiene acceso a los datos de pedidos de las empresas".

### 5.12 Búsqueda global (Ctrl/⌘ + K)
Paleta de comandos con: campo, **filtros avanzados** (tipo de entidad: pedido, error, integración, auditoría, alerta; rango de fechas; estado) y resultados **agrupados por tipo** con icono, título, subtítulo, estado y fecha; navegación por teclado; mínimo 2 caracteres (muestra la ayuda); máximo 50 resultados por consulta. Busca `external_id` (subcadena), `run_id` (exacto), id interno, nombres de integración, códigos de error, títulos de alerta y eventos de auditoría (los resultados de auditoría **solo aparecen para admin/auditor**). Acción "Exportar resultados a CSV".

### 5.13 Autenticación y empresa
- `/login`: email + contraseña (sin registro público). Mensajes de error genéricos.
- `/mfa`: enrolar (QR + código) y verificar TOTP. **Admins y superadmins** sin MFA ven `MfaBanner` persistente y las acciones administrativas deshabilitadas con botón "Configurar MFA".
- `/select-org`: si el usuario pertenece a varias empresas, lista con rol y estado (las suspendidas, deshabilitadas con aviso). Si solo tiene una, entra directo. Recordar la última empresa.
- `/accept-invitation/:org`: acepta la invitación (si venció, mensaje claro).
- Cambiar de empresa **limpia toda la caché** de datos (nunca mostrar datos de la empresa anterior).

---

## 6. COMPORTAMIENTOS CLAVE

### 6.1 Selector de empresa y aislamiento
Toda consulta lleva `organization_id` de la empresa activa. Cambiar de empresa = invalidar y vaciar el caché de consultas, volver al Resumen y reiniciar filtros. Los IDs de otra empresa en la URL → 404 (no filtrar silenciosamente).

### 6.2 Permisos en la UI
Usa `PermissionGate` con una **única matriz** de capacidades por rol (`src/lib/permissions.ts`), la misma que §11. Reglas: lo que el rol **no puede ver** no se muestra; lo que **puede ver pero no accionar** se muestra deshabilitado con tooltip que explica por qué. La seguridad real vive en el servidor: la UI **no** es la defensa, solo la guía.

### 6.3 Línea de tiempo del pedido (`OrderTimeline`)
Datos de `order_timeline(orderId)`. Vertical, antiguo arriba → reciente abajo. Cada hito:
- Icono + color por familia de evento; título legible (§8.3); hora absoluta + relativa.
- **Duración desde el hito anterior** (`ms_since_previous`, formateada: ms / s / min / h).
- Actor (Sistema / n8n / usuario con su email / Superadmin / Programador).
- `run_id` copiable; detalle expandible (`details`).
- Los eventos de reintento (`RETRY_*`) se **agrupan visualmente** bajo el `ERROR` que los originó.
- Si hubo reintentos, muestra además "Tiempo total en fallo".
Cabecera pegajosa: estado actual, **tiempo total** (`processed_at − received_at` si procesado; si no, "En curso: hace X"), y acciones por rol.

### 6.4 Reintentos
- Botones y estados según §5.4. Tras solicitar un reintento, el caso pasa a `retry_requested` (optimista) y se **confirma con la re-consulta**; si el servidor devuelve error (p. ej. "ya hay un reintento en curso"), revierte y muestra el mensaje.
- `RetryPolicyInfo`: "Intento 2 de 5 · próximo reintento en 07:12" (cuenta regresiva); en `abandoned` muestra la razón: *"Reintentos agotados"* o *"Error permanente"*.
- **Backoff informativo:** 5 min × 2ⁿ, tope 6 h (±10 % de variación). Muéstralo como ayuda; el servidor decide el momento real.

### 6.5 Duplicados con contenido distinto
Marca ⚑ en la lista y en la cabecera del pedido; pestaña "Duplicados" con `DiffViewer`; el contenido **original no se modifica**. Genera la alerta `duplicate_conflict` en los datos simulados.

### 6.6 Tiempo real
Abstrae en un hook `useLiveData()` con tres modos: `realtime`, `polling` (30 s), `paused`. El cliente simulado emite eventos periódicos creíbles (nuevo pedido, cambio de estado, nueva alerta) para demostrar el comportamiento. Pausa las actualizaciones mientras el usuario edita filtros o tiene un diálogo abierto.

### 6.7 Exportación CSV
- Genera CSV en el cliente (UTF-8 con BOM, separador `,`, fechas ISO 8601 en UTC y columna adicional en zona de la empresa).
- **Neutraliza *CSV injection***: toda celda que empiece por `=`, `+`, `-`, `@`, tab o retorno se prefija con `'`.
- Límite de ~50 000 filas en cliente; por encima, mensaje "Exportación grande: use el filtro por fechas" (la versión server-side es futura).
- **Cada exportación** llama `log_export(kind, filters, row_count)` y muestra toast con el nº de filas.
- Nunca exportes `payload` completo por defecto; ofrece una casilla explícita "Incluir payload" (apagada).

### 6.8 Credenciales (regla estricta)
- **Nunca** se muestra, recibe ni almacena una credencial. `SecretRotateDialog` es **solo escritura**: campo tipo password, sin "ver", sin autocompletado, el valor se envía una vez a la función `set_integration_secret` (vía Edge Function) y se descarta del estado local de inmediato.
- En pantalla solo: "Credencial configurada ✔" y fecha de la última rotación (del evento `INTEGRATION_SECRET_ROTATED`).
- Nunca registres valores sensibles en consola, toasts ni analítica.

### 6.9 Confirmaciones y acciones peligrosas
| Acción | Confirmación |
|---|---|
| Reintento individual | `ConfirmDialog` simple |
| Reintento masivo | Conteo + escalonado + advertencia de causa común |
| Resolver manualmente | `NoteDialog` obligatorio |
| Descartar pedido | Nota + escribir "DESCARTAR" |
| Suspender/quitar miembro | Consecuencias + (quitar: escribir el email) |
| Cambiar rol | Resumen del cambio de permisos |
| Desactivar integración | Advertencia de que se rechazarán pedidos de sus fuentes |
| Suspender empresa | Motivo ≥ 5 caracteres + escribir el slug |

### 6.10 Zona horaria y formatos
Toda fecha se muestra en la **zona horaria de la empresa** (`timezone`), con tooltip en UTC. Locale `es`. Duraciones legibles. Números con separadores locales; porcentajes con 1 decimal; tasas `null` → "—".

---

## 7. DATOS (contrato)

### 7.1 Enumeraciones (valores exactos)
```ts
type OrgRole = 'admin' | 'operator' | 'auditor';
type MemberStatus = 'invited' | 'active' | 'suspended';
type OrderStatus = 'received' | 'validated' | 'rejected' | 'processing' | 'processed' | 'failed' | 'discarded';
type FailedStatus = 'pending' | 'retry_requested' | 'retrying' | 'resolved' | 'abandoned';
type ErrorClass = 'transient' | 'permanent' | 'unknown';
type AttemptTrigger = 'initial' | 'auto' | 'manual';
type AttemptOutcome = 'in_progress' | 'failed' | 'succeeded';
type HealthStatus = 'unknown' | 'healthy' | 'degraded' | 'down' | 'inactive';
type AlertType = 'error_accumulation' | 'integration_inactive' | 'order_stuck' | 'retries_exhausted'
               | 'repeated_error' | 'connection_problem' | 'duplicate_conflict';
type AlertSeverity = 'low' | 'medium' | 'high' | 'critical';
type AlertStatus = 'open' | 'acknowledged' | 'resolved' | 'auto_resolved';
type AbandonedReason = 'max_retries' | 'permanent_error';
type ResolutionType = 'retry_completed' | 'manually_processed' | 'discarded';
type ActorType = 'system' | 'n8n' | 'user' | 'platform_admin' | 'scheduler';
```

### 7.2 Entidades (campos que el frontend consume)
```ts
interface Organization { id: string; name: string; slug: string; is_test: boolean; is_active: boolean; timezone: string; }
interface Membership { organization_id: string; name: string; slug: string; role: OrgRole; member_status: MemberStatus; org_active: boolean; is_test: boolean; }
interface Member { organization_id: string; user_id: string; email: string; full_name: string|null; role: OrgRole; status: MemberStatus; invitation_expires_at: string|null; created_at: string; }

interface Integration { id: string; organization_id: string; provider: string; name: string; config: Record<string,unknown>;
  has_secret: boolean; is_active: boolean; expected_interval_minutes: number|null; health_status: HealthStatus;
  last_activity_at: string|null; last_received_at: string|null; last_error_at: string|null; last_error_message: string|null;
  consecutive_errors: number; created_at: string; }
interface OrderSource { id: string; organization_id: string; integration_id: string|null; source_key: string; name: string; is_active: boolean; }

interface Order { id: string; organization_id: string; source: string; external_id: string; status: OrderStatus;
  rejection_code: string|null; rejection_reason: string|null;
  validation_result: { passed: boolean; checks: { rule: string; passed: boolean; message?: string }[] } | null;
  payload: Record<string,unknown>; normalized: Record<string,unknown>|null; payload_hash: string; payload_purged_at: string|null;
  run_id: string|null; is_test: boolean; received_at: string; validated_at: string|null; processing_started_at: string|null;
  processed_at: string|null; status_changed_at: string; duplicate_count: number; last_duplicate_at: string|null;
  has_conflicting_duplicate: boolean; }
interface DuplicateAttempt { id: number; order_id: string; source: string; external_id: string; run_id: string|null;
  payload_hash: string; same_payload: boolean; payload: Record<string,unknown>|null; received_at: string; }

interface FailedOrder { id: string; organization_id: string; order_id: string; stage: string; error_class: ErrorClass;
  error_code: string|null; error_message: string|null; status: FailedStatus; retry_count: number; max_retries: number;
  next_retry_at: string|null; abandoned_reason: AbandonedReason|null; retry_requested_by: string|null;
  first_error_at: string; last_error_at: string; resolved_at: string|null; resolved_by: string|null;
  resolution_type: ResolutionType|null; resolution_note: string|null; }
interface FailedAttempt { id: number; failed_order_id: string; attempt_no: number; trigger_type: AttemptTrigger; stage: string;
  outcome: AttemptOutcome; error_class: ErrorClass|null; error_code: string|null; error_message: string|null;
  run_id: string|null; requested_by: string|null; started_at: string; finished_at: string|null; }

interface Alert { id: string; organization_id: string; alert_type: AlertType; severity: AlertSeverity; status: AlertStatus;
  title: string; description: string|null; entity_type: string|null; entity_id: string|null; occurrence_count: number;
  suppressed_count: number; suggested_action: string|null; details: Record<string,unknown>; first_seen_at: string;
  last_seen_at: string; assigned_to: string|null; acknowledged_by: string|null; acknowledged_at: string|null;
  resolved_by: string|null; resolved_at: string|null; resolution_note: string|null; }
interface AlertRule { alert_type: AlertType; enabled: boolean; severity: AlertSeverity|null; threshold: number|null;
  window_minutes: number|null; cooldown_minutes: number|null; }

interface AuditEvent { id: number; organization_id: string; order_id: string|null; event_type: AuditEventType; source: string|null;
  external_id: string|null; run_id: string|null; actor_type: ActorType; actor_user_id: string|null; actor_email: string|null;
  entity_type: string|null; entity_id: string|null; details: Record<string,unknown>; is_test: boolean; created_at: string; }
```

**Defaults de alertas (para mostrar en Configuración cuando no hay override):**

| Tipo | Severidad | Umbral | Ventana (min) |
|---|---|---|---|
| `error_accumulation` | high | 10 | 60 |
| `integration_inactive` | medium | — | = `expected_interval_minutes` de la integración |
| `order_stuck` | high | 1 | 60 |
| `retries_exhausted` | high | 1 | — (estado actual) |
| `repeated_error` | medium | 5 | 60 |
| `connection_problem` | high (crítica si `down`) | — | — |
| `duplicate_conflict` | medium | 1 | 1440 |
Enfriamiento por defecto: 60 min para todas.

### 7.3 Cliente de datos (abstracción obligatoria)
Define la interfaz `NexoraClient` y dos implementaciones. **Ninguna pantalla importa Supabase ni el mock directamente**: todo pasa por el cliente (inyectado por contexto).

- `MockClient` — **implementación por defecto** con datos de demostración (§7.5) que además **hace cumplir las reglas del negocio** (idempotencia, máquina de estados, un solo caso abierto por pedido, backoff, máx. 100 en masivos, nota obligatoria, último admin, permisos por rol). Persistencia en memoria (se reinicia al recargar).
- `SupabaseClient` — **esqueleto tipado** con `TODO`s que llamarían a `supabase-js` con **solo** la URL y la clave pública (anon) tomadas de variables de entorno `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`, usando el JWT del usuario. **No lo conectes ni pidas valores reales.** Mismo contrato que el mock.

### 7.4 Funciones que el cliente debe exponer (nombres y parámetros exactos)

**Lectura (consultas con filtro por `organization_id`, paginación por cursor):** `listOrders`, `getOrder`, `listDuplicates(orderId)`, `listFailedOrders`, `getFailedOrder`, `listAttempts(failedId)`, `listAlerts`, `getAlert`, `listIntegrations`, `getIntegration`, `listSources`, `listMembers`, `listAuditEvents` (solo admin/auditor), `listAlertRules`, `getOrganization`.

**Funciones del servidor (RPC) — única vía de escritura y de métricas:**

| Función | Parámetros | Devuelve |
|---|---|---|
| `get_my_memberships()` | — | `Membership[]` |
| `dashboard_summary` | `p_org, p_from, p_to, p_integration?, p_source?, p_statuses?` | `{received, processed, rejected, failed, discarded, pending, duplicates, conflicting_duplicates, success_rate, rejection_rate, avg_processing_seconds, p95_processing_seconds, open_failures, active_alerts}` |
| `orders_timeseries` | `p_org, p_from, p_to, p_bucket('hour'|'day'|'week'|'month'), p_integration?, p_source?` | `{bucket, received, processed, rejected, failed, avg_processing_seconds}[]` |
| `rejections_by_reason` | `p_org, p_from, p_to, p_integration?, p_source?` | `{rejection_code, reason_sample, total, pct}[]` |
| `errors_by_integration` | `p_org, p_from, p_to` | `{integration_id, integration_name, failed_attempts, affected_orders, permanent_errors, other_errors}[]` |
| `retries_by_period` | `p_org, p_from, p_to, p_bucket` | `{bucket, retry_attempts, manual_retries, auto_retries, succeeded, failed}[]` |
| `duplicates_by_period` | `p_org, p_from, p_to, p_bucket` | `{bucket, duplicates, conflicting}[]` |
| `activity_by_source` | `p_org, p_from, p_to` | `{source, received, processed, rejected, failed, duplicates}[]` |
| `global_search` | `p_org, p_query, p_types?, p_from?, p_to?, p_limit?` | `{entity_type('order'|'error'|'integration'|'audit'|'alert'), entity_id, title, subtitle, status, occurred_at, order_id}[]` |
| `order_timeline` | `p_order` | `{event_at, event_type, run_id, actor_type, actor_label, details, ms_since_previous}[]` |
| `request_retry` | `p_failed, p_note?` | void (error si no autorizado / estado no reintentable) |
| `request_retry_bulk` | `p_ids[] (máx 100), p_note?` | `{requested:number, skipped:{id,reason}[]}` |
| `resolve_failure_manually` | `p_failed, p_resolution('manually_processed'|'discarded'), p_note (≥5 car.)` | void |
| `acknowledge_alert` | `p_alert, p_assign_to?` | void |
| `resolve_alert` | `p_alert, p_note?` | void |
| `change_member_role` | `p_org, p_user, p_role` | void |
| `set_member_status` | `p_org, p_user, p_status('active'|'suspended')` | void |
| `remove_member` | `p_org, p_user` | void |
| `accept_invitation` | `p_org` | void |
| `update_organization_settings` | `p_org, p_name?, p_timezone?, p_settings?` | void |
| `create_integration` | `p_org, p_provider, p_name, p_config, p_expected_interval_minutes?` | `uuid` |
| `update_integration` | `p_org, p_id, p_name?, p_config?, p_expected_interval_minutes?` | void |
| `set_integration_active` | `p_org, p_id, p_active` | void |
| `create_order_source` | `p_org, p_source_key, p_name, p_integration_id?` | `uuid` |
| `set_order_source_active` | `p_org, p_id, p_active` | void |
| `update_alert_rule` | `p_org, p_type, p_enabled, p_severity?, p_threshold?, p_window_minutes?, p_cooldown_minutes?` | void |
| `log_export` | `p_org, p_kind('orders'|'errors'|'alerts'|'audit'|'search'|'report'), p_filters, p_row_count` | void |
| `platform_overview()` | — | `{organization_id, name, slug, is_active, is_test, active_members, orders_24h, open_failures, open_alerts, last_order_at}[]` |
| *Vía Edge Function (solo definir la firma en el cliente):* `inviteMember(org, email, role)`, `createOrganization(...)`, `setOrganizationActive(org, active, reason)`, `setIntegrationSecret(org, integrationId, secret)` | — | — |

> Los errores de las funciones se muestran **tal cual** (mensaje en español) en `Toast`/`ErrorState`, sin exponer detalles internos.

### 7.5 Datos de demostración (para el `MockClient`)
Genera con **semilla fija** (resultados reproducibles) una empresa de pruebas "Nexora Demo" (`slug nexora-demo`, `is_test: true`, zona `America/Bogota`) y una segunda empresa "Otra Empresa Demo" (para probar el selector y el aislamiento). Para la principal:
- 3 fuentes (`FICT-SHOP`, `FICT-MARKET`, `FICT-B2B`) en 2 integraciones (una con 2 fuentes) + 1 integración **inactiva** + 1 en estado `degraded` y otra `down` (con `last_error_message`).
- ~400 pedidos en 30 días con distribución realista: ~80 % `processed`, ~8 % `rejected` (con 4–5 `rejection_code` distintos), ~5 % `failed` (con casos en cada estado: `pending`, `retrying`, `abandoned` por `max_retries`, `abandoned` permanente, `resolved`), ~4 % `pending` recientes y algunos **estancados** (`status_changed_at` antiguo), unos pocos `discarded`.
- ~30 duplicados exactos y **3 duplicados con contenido distinto** (con `payload` del intento, para el `DiffViewer`).
- Historial de intentos coherente (intento 1 inicial; luego auto/manual) y auditoría consistente con cada transición.
- Alertas de **cada** tipo, en distintos estados (una `auto_resolved`, una `resolved` con nota, una asignada).
- 4 miembros (admin, operador, auditor, invitado vencido) y un **conmutador de rol de demostración** en el menú de usuario (solo con el cliente mock) para probar los permisos de cada rol, el estado "sin MFA" y la vista de superadmin.
- Un simulador que cada ~10 s añade pedidos y cambia estados para demostrar el tiempo real.
Todos los `external_id` y datos son **ficticios** (sin datos personales reales).

---

## 8. DEFINICIONES DE MÉTRICAS (no las alteres)

### 8.1 Reglas comunes
- Un pedido pertenece al periodo en que se **recibió** (`received_at`) y se cuenta por su **estado actual**: `recibidos = procesados + rechazados + fallidos + descartados + pendientes`.
- `pendientes` = estados `received`, `validated`, `processing`.
- **Duplicados** no son pedidos: se cuentan por la fecha del intento duplicado.
- **Tasa de éxito** = `procesados / (procesados + rechazados + fallidos + descartados)` (excluye pendientes); `null` si el denominador es 0. **Tasa de rechazo** = `rechazados / (mismo denominador)`.
- **Tiempo de procesamiento** = `processed_at − received_at` solo de pedidos procesados (promedio y p95). Incluye esperas de reintentos.
- `open_failures` (casos con estado ≠ `resolved`) y `active_alerts` (`open` + `acknowledged`) son **instantáneas**: no dependen del rango.
- **Comparación de periodo:** mismo largo, inmediatamente anterior. Delta de conteos en %; de tasas en **puntos porcentuales**; previo = 0 → "—".

### 8.2 Etiquetas de eventos de auditoría (ES)
`ORDER_RECEIVED` Pedido recibido · `ORDER_VALIDATED` Pedido validado · `ORDER_REJECTED` Pedido rechazado · `DUPLICATE_DETECTED` Duplicado detectado · `ORDER_PROCESSING` Procesamiento iniciado · `ORDER_PROCESSED` Pedido procesado · `ERROR` Error · `RETRY_REQUESTED` Reintento solicitado · `RETRY_STARTED` Reintento iniciado · `RETRY_SUCCEEDED` Reintento exitoso · `RETRY_EXHAUSTED` Reintentos agotados · `FAILURE_RESOLVED_MANUALLY` Fallo resuelto manualmente · `ALERT_RAISED` Alerta generada · `ALERT_ACKNOWLEDGED` Alerta tomada · `ALERT_RESOLVED` Alerta atendida · `ALERT_RULE_UPDATED` Regla de alerta actualizada · `USER_ROLE_CHANGED` Rol cambiado · `MEMBER_INVITED` Miembro invitado · `MEMBER_ADDED` Miembro incorporado · `MEMBER_REMOVED` Miembro quitado · `MEMBER_SUSPENDED` Miembro suspendido · `MEMBER_REACTIVATED` Miembro reactivado · `ORG_CREATED` Empresa creada · `ORG_UPDATED` Empresa actualizada · `ORG_SUSPENDED` Empresa suspendida · `ORG_REACTIVATED` Empresa reactivada · `INTEGRATION_CREATED` Integración creada · `INTEGRATION_UPDATED` Integración actualizada · `INTEGRATION_ACTIVATED` Integración activada · `INTEGRATION_DEACTIVATED` Integración desactivada · `INTEGRATION_SECRET_ROTATED` Credencial rotada · `SOURCE_CREATED` Fuente creada · `SOURCE_UPDATED` Fuente actualizada · `DATA_EXPORTED` Datos exportados · `PAYLOAD_PURGED` Contenido purgado · `LEGACY_IMPORT` Importación histórica.

Familias de color para la línea de tiempo: recepción (sky) · validación/proceso (indigo/violet) · éxito (emerald) · advertencia/duplicado/rechazo (amber) · error/agotado (red) · reintento (orange) · administrativo (slate).

---

## 9. ESTADOS DE INTERFAZ (obligatorios en cada módulo)

| Estado | Requisito |
|---|---|
| **Cargando** | *Skeletons* con la forma final; en refresco en vivo, atenuación sutil **sin saltos de layout** |
| **Vacío** | Explicación + acción. Distingue "aún no hay datos" de "los filtros no devuelven resultados" (con botón *Limpiar filtros*) |
| **Error** | Banner por widget (no tumbar la página) con mensaje comprensible, código copiable y botón *Reintentar* |
| **Sin permiso** | `ForbiddenState` indicando el rol necesario; acciones no permitidas deshabilitadas con tooltip |
| **Empresa suspendida** | Pantalla `/suspended` |
| **Sin MFA (admin)** | `MfaBanner` + acciones administrativas deshabilitadas |
| **Sin conexión en vivo** | `LiveIndicator` degrada a sondeo y lo comunica |
| **Éxito/fallo de acción** | `Toast` con mensaje específico; acciones largas muestran progreso |

---

## 10. DISEÑO RESPONSIVE

- **Escritorio ≥1280:** sidebar expandido, layout de 12 columnas, tablas completas, panel lateral de vista previa.
- **Tablet 768–1279:** sidebar en iconos; tablas con columnas secundarias ocultables; paneles laterales como *drawers*.
- **Móvil <768:** barra de navegación inferior; **tablas → tarjetas apilables** con los 3–4 datos clave y acciones en menú; filtros en *bottom sheet*; línea de tiempo a una columna; detalle de pedido en pestañas apiladas; objetivos táctiles ≥ 44 px.
- Sin scroll horizontal de página; gráficas redimensionables con altura mínima legible.
- Pruebas visuales mínimas a 360, 768 y 1280 px.

---

## 11. MATRIZ DE PERMISOS (única fuente: `src/lib/permissions.ts`)

| Capacidad | admin | operator | auditor | superadmin |
|---|:-:|:-:|:-:|:-:|
| Ver Resumen, Pedidos, detalle y línea de tiempo | ✔ | ✔ | ✔ | ✖ |
| Ver Errores y Alertas | ✔ | ✔ | ✔ | ✖ |
| Reintentar / resolver fallos, tomar/atender alertas | ✔ | ✔ | ✖ | ✖ |
| Ver Auditoría completa y exportarla | ✔ | ✖ | ✔ | ✖ |
| Ver Integraciones y fuentes | ✔ | ✔ (lectura) | ✖ | ✖ |
| Gestionar integraciones, fuentes, reglas de alerta, credenciales | ✔ (MFA) | ✖ | ✖ | ✖ |
| Ver Equipo | ✔ | ✔ | ✔ | ✔ |
| Invitar / cambiar rol / suspender / quitar | ✔ (MFA) | ✖ | ✖ | ✖ |
| Configuración de la empresa | ✔ (MFA) | ✖ | ✖ | ✖ |
| Exportar CSV (excepto auditoría) | ✔ | ✔ | ✔ | ✖ |
| Plataforma: crear/suspender/reactivar empresas | ✖ | ✖ | ✖ | ✔ (MFA) |
| Ver datos de pedidos de una empresa | — | — | — | **✖ nunca** |

---

## 12. REGLAS DE UX

1. **Atención primero:** lo accionable (alertas críticas, fallos abiertos, pedidos estancados) aparece arriba y enlazado.
2. **Un clic hasta el detalle:** todo `external_id`, `run_id` y entidad mencionada es un enlace o se puede copiar.
3. **Contexto antes de la acción:** nunca pidas confirmar sin decir **qué** y **cuántos** afectará y **si es reversible**.
4. **No ocultes historial:** intentos anteriores, duplicados y auditoría siempre accesibles.
5. **Estados explícitos:** el usuario siempre sabe si está viendo datos cargados, vacíos, filtrados, en vivo o desactualizados.
6. **Lenguaje claro:** textos de error accionables ("No se pudo reintentar: ya hay un reintento en curso"), nunca códigos internos como único mensaje.
7. **Densidad con aire:** no sobrecargues; máximo 4–6 elementos de primer nivel por pantalla; progresivamente revela detalle.
8. **Consistencia:** mismos patrones de tabla, filtros, diálogos y vacíos en todos los módulos; un solo mapa de estados/colores.
9. **Teclado y accesibilidad (WCAG 2.1 AA):** foco visible, orden lógico, `aria-label`/roles correctos, contraste ≥ 4.5:1, anuncios `aria-live` para toasts y cambios en vivo, navegación completa por teclado (incluida la paleta ⌘K y las tablas).
10. **Sin sorpresas destructivas:** nada se borra; "quitar/desactivar/descartar" siempre con confirmación.
11. **Rendimiento percibido:** *skeletons*, listas virtualizadas si >200 filas visibles, *debounce* en búsquedas, caché por consulta.

---

## 13. REQUISITOS TÉCNICOS

- **Stack:** React 18 + TypeScript (`strict: true`) + Vite; Tailwind CSS con tokens de §2; componentes accesibles basados en Radix UI (estilo shadcn); **TanStack Query** (caché y re-consulta); **React Router** v6; **Recharts**; `date-fns` + `date-fns-tz`; `zod` para validar formularios y respuestas; `lucide-react`; `cmdk` para la paleta.
- **Sin** librerías de estado global pesadas: contexto + TanStack Query bastan (sesión, empresa activa, rol, cliente de datos).
- **Claves de consulta** siempre con `organizationId` en la clave (aislamiento de caché).
- **Entorno:** únicamente `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` (públicas). Cualquier otra clave es un error de diseño.
- **Seguridad en el cliente:** no registrar datos sensibles en consola; no guardar tokens en `localStorage` por cuenta propia (delegar en la librería de Auth); `localStorage` solo para preferencias (tema, columnas, última empresa) dentro de `try/catch`; sanitizar cualquier texto renderizado desde datos (nunca `dangerouslySetInnerHTML`).
- **Calidad:** ESLint + Prettier; pruebas unitarias (Vitest) **obligatorias** para: reglas de métricas/deltas (§8), neutralización de CSV injection, máquina de estados y permisos del `MockClient`, mapeo de colores/etiquetas, formateo de duraciones y zonas horarias.
- **i18n:** todo texto en `src/i18n/es.ts` (estructura por módulo), sin cadenas sueltas en JSX.
- **Accesibilidad y rendimiento:** auditoría básica (Lighthouse/axe) sin errores críticos.

### 13.1 Organización del código
```
src/
  app/                 # router, providers (Auth, Org, Client, Query, Theme), guards
  i18n/es.ts
  lib/                 # permissions.ts, format.ts (fechas/duración/%), csv.ts, status-map.ts, url-state.ts
  data/
    client.ts          # interfaz NexoraClient + tipos
    types.ts           # §7.1 y §7.2
    mock/              # MockClient, seed, simulador, reglas de negocio
    supabase/          # SupabaseClient (esqueleto con TODO), edge-functions.ts (firmas)
  hooks/               # useLiveData, useOrgScopedQuery, useRole, useFilters(URL)
  components/
    layout/ data/ tables/ domain/ dialogs/ feedback/
  features/
    overview/ orders/ errors/ alerts/ integrations/ reports/ audit/ team/ settings/ platform/ search/ auth/
  styles/              # tokens.css, globals
  tests/
```
Cada `features/<módulo>` contiene sus páginas, hooks de datos y componentes propios; los componentes compartidos viven en `components/`.

---

## 14. RESTRICCIONES (lista de lo que NO debes hacer)

1. **No inventes** funcionalidades, métricas, columnas, estados, módulos, pantallas ni funciones de servidor fuera de este documento.
2. **No** conectes a ningún backend real, **no** pidas ni escribas credenciales, claves ni URLs reales. El `SupabaseClient` es un esqueleto.
3. **No** muestres, recibas ni almacenes secretos de integraciones; **no** añadas campos de "ver contraseña".
4. **No** hagas `INSERT/UPDATE/DELETE` directos: solo las funciones de §7.4.
5. **No** des al superadministrador acceso a datos de pedidos, errores, auditoría ni alertas de las empresas.
6. **No** muestres datos de una empresa al estar en otra; **no** mezcles cachés entre empresas.
7. **No** elimines historial en la UI (intentos, duplicados, auditoría); **no** ofrezcas "borrar" pedidos, errores, integraciones ni auditoría.
8. **No** uses datos personales reales; todo dato simulado es ficticio.
9. **No** copies diseños, logotipos, marcas ni textos de terceros.
10. **No** afirmes que algo "funciona en producción" ni que está probado contra el backend: la app usa datos simulados hasta que se conecte el real.
11. **No** uses `dangerouslySetInnerHTML`, `eval` ni dependencias sin necesidad.
12. **No** añadas dependencias fuera de §13 sin justificarlo.
13. **No** reemplaces el `MockClient` por datos "hardcodeados" en los componentes: los componentes consumen el cliente.
14. **No** implementes notificaciones externas, facturación, planes ni reprocesar pedidos *rechazados* (fuera de alcance).
15. **No** cambies los nombres de entidades, campos, funciones ni valores de enumeraciones de §7.

---

## 15. FASES DE CONSTRUCCIÓN

Construye **por fases**. Al terminar cada una: resume qué hiciste, lista lo que quedó pendiente y **detente a esperar confirmación**.

### Fase 0 — Base
Proyecto Vite + TS estricto + Tailwind con tokens (claro/oscuro) · sistema de componentes base (`StatusBadge`, `SeverityBadge`, `HealthBadge`, `CopyableId`, `RelativeTime`, `Duration`, `DataTable`, `FilterBar`, `EmptyState`, `ErrorState`, `Skeletons`, `ConfirmDialog`, `NoteDialog`, `Toast`) con una página interna de catálogo · `i18n/es.ts` · `permissions.ts` · interfaz `NexoraClient` + `MockClient` con semilla y reglas · pruebas unitarias de utilidades.
**Criterio:** el catálogo de componentes se ve bien en claro/oscuro, todos los estados se pueden mostrar, y las pruebas unitarias pasan.

### Fase 1 — Núcleo
AppShell (Header + Sidebar + BottomNav) · login/mfa/select-org (mock) · selector de empresa con aislamiento de caché · guards por rol · **Resumen** (filtros, KPIs con delta, serie temporal, distribución) · **Pedidos** (lista) · **Detalle de pedido** con `OrderTimeline` y todas las pestañas · conmutador de rol de demostración.
**Criterio:** un operador encuentra un pedido y entiende su historia completa en < 1 minuto; los KPIs coinciden con las definiciones de §8 sobre los datos simulados; cambiar de empresa nunca muestra datos de la anterior.

### Fase 2 — Control operativo
**Centro de errores** completo (pestañas, historial, reintento individual/masivo, resolución manual, agrupación por firma) · **Alertas** (bandeja, tomar/asignar/atender) · **Integraciones** (lista, detalle, salud, formularios, rotar credencial solo-escritura) · **Búsqueda global** ⌘K · **Exportación CSV** con neutralización y `log_export` · tiempo real simulado.
**Criterio:** el flujo "alerta → error → reintento → pedido procesado" se puede completar de punta a punta con datos simulados y deja rastro en auditoría simulada; las reglas (máx. 100, nota obligatoria, un reintento a la vez) se cumplen.

### Fase 3 — SaaS
**Reportes** (los 9) con comparación y exportación · **Auditoría** · **Equipo** (invitar, roles, suspensión, protección del último admin) · **Configuración** (empresa, reglas de alerta, MFA) · **Plataforma** del superadmin (solo conteos).
**Criterio:** todas las pantallas respetan la matriz de §11; el superadmin no puede llegar a datos de pedidos por ninguna ruta.

### Fase 4 — Pulido y preparación de conexión real
Accesibilidad (axe) y teclado completos · responsive verificado a 360/768/1280 · rendimiento (virtualización, memoización) · completar el **esqueleto de `SupabaseClient`** con firmas y `TODO`s precisos (sin conectar) · documento breve `README` con cómo cambiar de cliente y qué pruebas faltan contra el backend real.
**Criterio:** sin errores críticos de accesibilidad; todos los módulos implementan los 5 estados; el README lista explícitamente lo **no verificado** contra el backend real.

---

## 16. ENTREGA DE CADA FASE

Al terminar cada fase responde con: (1) qué se construyó, (2) cómo ejecutarlo, (3) qué decisiones tomaste donde este documento no decía nada (para que las apruebe el propietario), (4) qué quedó pendiente, (5) riesgos o dudas. **No declares como probado nada que no hayas ejecutado.**
