import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Check,
  Code2,
  Cpu,
  FolderTree,
  MessageSquarePlus,
  Send,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import type {
  AutonomyLevel,
  CoreConversationRecord,
  CoreRequestRecord,
  PermissionCode,
  WorkspaceArchitectureSnapshot,
} from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';

interface AutonomousCoreViewProps {
  token: string;
  organizationId: string;
  organizationName: string;
  userPermissions: Set<PermissionCode>;
  isPlatformAdmin: boolean;
  onEcosystemChanged?: () => void;
}

const STARTER_PROMPTS = [
  'Analiza el código y encuentra oportunidades de mejora y seguridad',
  'Revisa el estado de n8n y los workflows disponibles',
  'Conecta una nueva red social llamada "Threads"',
  'Crea una automatización para AutoClipper hacia redes sociales',
  'Crea un agente operativo para atención al cliente con aprobación HITL',
  'Crea una nueva organización llamada "Logística Sur"',
];

const AUTONOMY_LABELS: Record<AutonomyLevel, string> = {
  1: 'Nivel 1 · Lectura y diagnóstico',
  2: 'Nivel 2 · Desarrollo controlado',
  3: 'Nivel 3 · Acción con aprobación',
  4: 'Nivel 4 · Operación crítica global',
};

const STATUS_LABELS: Record<CoreRequestRecord['status'], string> = {
  planned: 'Planificado',
  awaiting_approval: 'Esperando aprobación',
  approved: 'Aprobado',
  executing: 'Ejecutando',
  completed: 'Completado y verificado',
  rejected: 'Rechazado',
  failed: 'Fallido',
};

export function AutonomousCoreView({
  token,
  organizationId,
  organizationName,
  userPermissions,
  isPlatformAdmin,
  onEcosystemChanged,
}: AutonomousCoreViewProps) {
  const [subTab, setSubTab] = useState<'console' | 'architecture'>('console');
  const [conversations, setConversations] = useState<CoreConversationRecord[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [requests, setRequests] = useState<CoreRequestRecord[]>([]);
  const [snapshot, setSnapshot] = useState<WorkspaceArchitectureSnapshot | null>(null);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);

  const [prompt, setPrompt] = useState('');
  const [decisionNote, setDecisionNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canExecute = userPermissions.has('core:execute');
  const canApprove = userPermissions.has('core:approve');

  async function loadCoreData(preferredConvId?: string | null) {
    setLoading(true);
    setError(null);
    try {
      const [convRes, reqRes, archRes] = await Promise.all([
        apiRequest<{ conversations: CoreConversationRecord[] }>(
          `/api/orgs/${organizationId}/core/conversations`,
          { token }
        ),
        apiRequest<{ requests: CoreRequestRecord[] }>(
          `/api/orgs/${organizationId}/core/requests`,
          { token }
        ),
        apiRequest<{ snapshot: WorkspaceArchitectureSnapshot }>(
          `/api/orgs/${organizationId}/core/architecture`,
          { token }
        ),
      ]);

      setConversations(convRes.conversations);
      setRequests(reqRes.requests);
      setSnapshot(archRes.snapshot);

      const resolvedConvId =
        preferredConvId !== undefined
          ? preferredConvId
          : activeConvId && convRes.conversations.some((c) => c.id === activeConvId)
          ? activeConvId
          : convRes.conversations[0]?.id ?? null;

      setActiveConvId(resolvedConvId);

      const scopedReqs = resolvedConvId
        ? reqRes.requests.filter((r) => r.conversationId === resolvedConvId)
        : reqRes.requests;

      if (scopedReqs.length > 0 && !scopedReqs.some((r) => r.id === selectedRequestId)) {
        setSelectedRequestId(scopedReqs[0].id);
      } else if (scopedReqs.length === 0) {
        setSelectedRequestId(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando Autonomous Core');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setActiveConvId(null);
    setSelectedRequestId(null);
    loadCoreData(undefined);
  }, [token, organizationId]);

  const visibleRequests = useMemo(() => {
    if (!activeConvId) return requests;
    return requests.filter((r) => r.conversationId === activeConvId);
  }, [requests, activeConvId]);

  const selectedRequest = useMemo(() => {
    return (
      visibleRequests.find((r) => r.id === selectedRequestId) ??
      visibleRequests[0] ??
      null
    );
  }, [visibleRequests, selectedRequestId]);

  const pendingApprovalsCount = useMemo(
    () => requests.filter((r) => r.approval.status === 'pending').length,
    [requests]
  );

  async function handleNewConversation() {
    if (!canExecute) return;
    setError(null);
    try {
      const res = await apiRequest<{ conversation: CoreConversationRecord }>(
        `/api/orgs/${organizationId}/core/conversations`,
        {
          method: 'POST',
          token,
          body: { title: `Sesión Core · ${new Date().toLocaleTimeString('es-ES')}` },
        }
      );
      setActiveConvId(res.conversation.id);
      setSelectedRequestId(null);
      await loadCoreData(res.conversation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la conversación');
    }
  }

  async function handleSubmitPrompt(e: FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || !canExecute) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiRequest<{ request: CoreRequestRecord; conversationId: string }>(
        `/api/orgs/${organizationId}/core/requests`,
        {
          method: 'POST',
          token,
          body: {
            prompt: prompt.trim(),
            conversationId: activeConvId ?? undefined,
          },
        }
      );
      setPrompt('');
      setActiveConvId(res.conversationId);
      setSelectedRequestId(res.request.id);
      await loadCoreData(res.conversationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error procesando solicitud en Core');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDecide(requestId: string, decision: 'approved' | 'rejected') {
    setDecidingId(requestId);
    setError(null);
    try {
      await apiRequest<{ request: CoreRequestRecord }>(
        `/api/orgs/${organizationId}/core/requests/${requestId}/decide`,
        {
          method: 'POST',
          token,
          body: {
            decision,
            decisionNote: decisionNote.trim() || undefined,
          },
        }
      );
      setDecisionNote('');
      await loadCoreData(activeConvId);
      if (decision === 'approved') {
        onEcosystemChanged?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo resolver la aprobación');
    } finally {
      setDecidingId(null);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-24 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
        <div className="h-96 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Cerebro Operativo · Organización activa: {organizationName}
            {snapshot && (
              <>
                {' · '}
                {snapshot.geminiConfigured
                  ? 'Motor Gemini API activo'
                  : 'Modo Inspector Determinístico (configura GEMINI_API_KEY en Secrets para síntesis IA)'}
              </>
            )}
          </p>
          <h1 className="font-display text-2xl font-bold tracking-tight mt-1 text-balance">
            NEXORA Autonomous Core
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Interpreta instrucciones, analiza el sistema real, planifica por niveles de autonomía
            (1–4) y ejecuta únicamente operaciones autorizadas y verificadas.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-md shrink-0 self-start lg:self-auto">
          <button
            type="button"
            onClick={() => setSubTab('console')}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'console'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Consola e historial ({requests.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('architecture')}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'architecture'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Arquitectura y capacidades
          </button>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}

      {subTab === 'architecture' && snapshot ? (
        <div className="space-y-6">
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-xs text-slate-500 dark:text-slate-400">Archivos inspeccionados</div>
              <div className="mt-2 text-2xl font-display font-bold tabular-nums">
                {snapshot.filesCount}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {snapshot.filesByArea.server.length} servidor · {snapshot.filesByArea.frontend.length} UI
              </div>
            </div>
            <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-xs text-slate-500 dark:text-slate-400">Endpoints API reales</div>
              <div className="mt-2 text-2xl font-display font-bold tabular-nums">
                {snapshot.apiRoutesCount}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Express + Zod + RBAC
              </div>
            </div>
            <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-xs text-slate-500 dark:text-slate-400">Estado Git / Builder</div>
              <div className="mt-2 text-lg font-display font-bold">
                {snapshot.gitConnected ? 'Git conectado' : 'Sin .git remoto'}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Blueprints listos · Fase 3 pendiente
              </div>
            </div>
            <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-xs text-slate-500 dark:text-slate-400">Dependencias activas</div>
              <div className="mt-2 text-2xl font-display font-bold tabular-nums">
                {snapshot.dependencies.length}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Entorno {snapshot.environment}
              </div>
            </div>
          </section>

          <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="font-display text-base font-semibold flex items-center gap-2">
                <ShieldAlert className="w-4 h-4" />
                <span>Diagnóstico real del entorno y preparación</span>
              </h2>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {snapshot.findings.map((finding, idx) => (
                  <div key={idx} className="py-3 first:pt-0 last:pb-0 space-y-1">
                    <div className="font-medium">
                      <span
                        className={
                          finding.severity === 'warning'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-blue-600 dark:text-blue-400'
                        }
                      >
                        {finding.severity === 'warning' ? 'Advertencia' : 'Estado'}
                      </span>
                      {' · '}
                      <span className="font-mono">{finding.area}</span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      {finding.message}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="font-display text-base font-semibold flex items-center gap-2">
                <FolderTree className="w-4 h-4" />
                <span>Estructura real de archivos y rutas</span>
              </h2>
              <div className="space-y-3 text-xs">
                <div>
                  <div className="font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Backend ({snapshot.filesByArea.server.length})
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5 max-h-32 overflow-y-auto">
                    {snapshot.filesByArea.server.map((f) => (
                      <div key={f}>{f}</div>
                    ))}
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Frontend ({snapshot.filesByArea.frontend.length})
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5 max-h-32 overflow-y-auto">
                    {snapshot.filesByArea.frontend.map((f) => (
                      <div key={f}>{f}</div>
                    ))}
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Migraciones SQL y Pruebas ({snapshot.filesByArea.database.length + snapshot.filesByArea.tests.length})
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
                    {[...snapshot.filesByArea.database, ...snapshot.filesByArea.tests].map((f) => (
                      <div key={f}>{f}</div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Columna izquierda: Conversaciones e historial */}
          <aside className="lg:col-span-4 space-y-4">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                  <Cpu className="w-4 h-4" />
                  <span>Sesiones ({conversations.length})</span>
                </h2>
                {canExecute && (
                  <button
                    type="button"
                    onClick={handleNewConversation}
                    className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    <span>Nueva sesión</span>
                  </button>
                )}
              </div>

              {pendingApprovalsCount > 0 && (
                <div className="p-2.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 text-xs text-amber-800 dark:text-amber-300">
                  {pendingApprovalsCount} plan(es) esperando aprobación humana.
                </div>
              )}

              {conversations.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                  Aún no hay sesiones en esta organización. Envía una instrucción para iniciar.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {conversations.map((conv) => (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => {
                        setActiveConvId(conv.id);
                        const firstReq = requests.find((r) => r.conversationId === conv.id);
                        setSelectedRequestId(firstReq?.id ?? null);
                      }}
                      className={`w-full text-left px-3 py-2 rounded border text-xs transition-colors ${
                        activeConvId === conv.id
                          ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="font-medium truncate">{conv.title}</div>
                      <div className="font-mono text-[11px] text-slate-500 tabular-nums mt-0.5">
                        {new Date(conv.updatedAt).toLocaleString('es-ES')}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <h3 className="font-display text-sm font-semibold">
                Solicitudes en sesión ({visibleRequests.length})
              </h3>
              {visibleRequests.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Sin solicitudes registradas en esta sesión.
                </p>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto">
                  {visibleRequests.map((req) => (
                    <button
                      key={req.id}
                      type="button"
                      onClick={() => setSelectedRequestId(req.id)}
                      className={`w-full text-left p-3 rounded border text-xs transition-colors ${
                        selectedRequest?.id === req.id
                          ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="font-medium line-clamp-2">{req.prompt}</div>
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <span>Nivel {req.autonomyLevel}</span>
                        <span
                          className={
                            req.status === 'completed'
                              ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                              : req.status === 'awaiting_approval'
                              ? 'text-amber-600 dark:text-amber-400 font-medium'
                              : req.status === 'failed' || req.status === 'rejected'
                              ? 'text-red-600 dark:text-red-400 font-medium'
                              : ''
                          }
                        >
                          {STATUS_LABELS[req.status]}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>

          {/* Columna derecha: Consola conversacional + Plan y ejecución */}
          <div className="lg:col-span-8 space-y-6">
            <form
              onSubmit={handleSubmitPrompt}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-base font-semibold flex items-center gap-2">
                  <Terminal className="w-4 h-4" />
                  <span>Instrucción en lenguaje natural</span>
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Flujo: Solicitud → Análisis → Plan → Aprobación → Ejecución → Verificación
                </span>
              </div>

              <textarea
                rows={3}
                required
                disabled={!canExecute || submitting}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={
                  canExecute
                    ? 'Escribe qué deseas analizar, automatizar, diagnosticar o evolucionar en NEXORA...'
                    : 'Tu rol actual tiene acceso de solo lectura (core:read).'
                }
                className="w-full px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                  {STARTER_PROMPTS.slice(0, 3).map((example) => (
                    <button
                      key={example}
                      type="button"
                      disabled={!canExecute}
                      onClick={() => setPrompt(example)}
                      className="px-2.5 py-1 text-[11px] border border-slate-200 dark:border-slate-800 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 transition-colors"
                    >
                      {example}
                    </button>
                  ))}
                </div>
                <button
                  type="submit"
                  disabled={!canExecute || submitting || !prompt.trim()}
                  className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-md flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span>{submitting ? 'Analizando...' : 'Analizar y planificar'}</span>
                </button>
              </div>
            </form>

            {!selectedRequest ? (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                Envía una solicitud arriba o selecciona una petición del historial para inspeccionar
                su plan técnico, archivos afectados, riesgos y resultados verificados.
              </div>
            ) : (
              <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
                  <div className="space-y-1">
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {AUTONOMY_LABELS[selectedRequest.autonomyLevel]}
                      {' · '}
                      <span>
                        {selectedRequest.analysisMode === 'gemini_assisted'
                          ? 'Análisis Gemini API'
                          : 'Inspector determinístico'}
                      </span>
                      {' · '}
                      <span className="font-mono tabular-nums">
                        trace {selectedRequest.traceId.slice(0, 8)}
                      </span>
                    </div>
                    <h3 className="font-display text-lg font-semibold">
                      {selectedRequest.understoodIntent}
                    </h3>
                  </div>

                  <div className="text-xs font-medium shrink-0">
                    <span
                      className={
                        selectedRequest.status === 'completed'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : selectedRequest.status === 'awaiting_approval'
                          ? 'text-amber-600 dark:text-amber-400'
                          : selectedRequest.status === 'failed' || selectedRequest.status === 'rejected'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-blue-600 dark:text-blue-400'
                      }
                    >
                      {STATUS_LABELS[selectedRequest.status]}
                    </span>
                  </div>
                </div>

                <div className="space-y-4 text-xs">
                  <div>
                    <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Plan propuesto
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      {selectedRequest.plan.summary}
                    </p>
                    <p className="text-slate-500 dark:text-slate-400 mt-1">
                      Justificación: {selectedRequest.plan.rationale}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div>
                      <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Archivos y módulos involucrados
                      </div>
                      <ul className="space-y-1 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {selectedRequest.plan.affectedFiles.map((file) => (
                          <li key={file}>{file}</li>
                        ))}
                      </ul>
                      <div className="mt-2 text-slate-500">
                        Módulos: {selectedRequest.plan.affectedModules.join(', ')}
                      </div>
                    </div>

                    <div>
                      <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Permisos, riesgos y pruebas
                      </div>
                      <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 mb-2">
                        Permisos: {selectedRequest.plan.requiredPermissions.join(', ')}
                        {selectedRequest.plan.requiresPlatformAdmin ? ' · platform_super_admin' : ''}
                      </div>
                      <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-400">
                        {selectedRequest.plan.risks.map((risk, idx) => (
                          <li key={idx}>{risk}</li>
                        ))}
                      </ul>
                      <div className="mt-2 text-slate-500">
                        Pruebas: {selectedRequest.plan.testsToRun.join(' · ')}
                      </div>
                    </div>
                  </div>

                  {selectedRequest.plan.builderBlueprints.length > 0 && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                      <div className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                        <Code2 className="w-3.5 h-3.5" />
                        <span>Vista previa de blueprint para NEXORA Builder</span>
                      </div>
                      {selectedRequest.plan.builderBlueprints.map((bp, idx) => (
                        <div key={idx} className="space-y-1">
                          <div className="font-mono text-[11px] text-slate-500">
                            {bp.changeType.toUpperCase()} · {bp.filePath} — {bp.summary}
                          </div>
                          <pre className="p-3 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px] overflow-x-auto leading-relaxed">
                            {bp.diffPreview}
                          </pre>
                        </div>
                      ))}
                    </div>
                  )}

                  {selectedRequest.approval.status === 'pending' && (
                    <div className="p-4 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 space-y-3">
                      <div className="font-semibold text-amber-900 dark:text-amber-300">
                        Autorización requerida ({AUTONOMY_LABELS[selectedRequest.autonomyLevel]})
                      </div>
                      {selectedRequest.plan.authorizationReason && (
                        <p className="text-amber-800 dark:text-amber-200">
                          {selectedRequest.plan.authorizationReason}
                        </p>
                      )}

                      {selectedRequest.plan.requiresPlatformAdmin && !isPlatformAdmin ? (
                        <p className="text-red-700 dark:text-red-300 font-medium">
                          Esta operación Nivel 4 requiere un administrador global (platform_super_admin).
                        </p>
                      ) : canApprove ? (
                        <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
                          <input
                            type="text"
                            value={decisionNote}
                            onChange={(e) => setDecisionNote(e.target.value)}
                            placeholder="Nota opcional de aprobación o rechazo para auditoría"
                            className="flex-1 px-3 py-1.5 text-xs rounded border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-950"
                          />
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={decidingId === selectedRequest.id}
                              onClick={() => handleDecide(selectedRequest.id, 'approved')}
                              className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded flex items-center gap-1 whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Aprobar y ejecutar</span>
                            </button>
                            <button
                              type="button"
                              disabled={decidingId === selectedRequest.id}
                              onClick={() => handleDecide(selectedRequest.id, 'rejected')}
                              className="px-3 py-1.5 text-xs font-medium border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 rounded hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1 whitespace-nowrap"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Rechazar</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="text-slate-600 dark:text-slate-400">
                          Requiere permiso <span className="font-mono">core:approve</span> para resolver.
                        </p>
                      )}
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        Resultado y verificación
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        Tokens: {selectedRequest.executionResult.tokensInput} in /{' '}
                        {selectedRequest.executionResult.tokensOutput} out (
                        {selectedRequest.executionResult.tokensTotal} total)
                      </span>
                    </div>

                    <p className="text-slate-600 dark:text-slate-400">
                      {selectedRequest.executionResult.summary}
                    </p>

                    {selectedRequest.executionResult.steps.length > 0 && (
                      <div className="space-y-1.5">
                        {selectedRequest.executionResult.steps.map((step) => (
                          <div
                            key={step.actionId}
                            className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
                          >
                            <div className="font-medium">
                              {step.title} ·{' '}
                              <span
                                className={
                                  step.status === 'completed'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-red-600 dark:text-red-400'
                                }
                              >
                                {step.status}
                              </span>
                            </div>
                            <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                              {step.detail}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {selectedRequest.executionResult.verification.checks.length > 0 && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
                        {selectedRequest.executionResult.verification.checks.map((chk, idx) => (
                          <div key={idx}>
                            [{chk.status.toUpperCase()}] {chk.name}: {chk.detail}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
