import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck, Sun, Moon } from 'lucide-react';
import type { AuthenticatedSessionInfo, NexoraEnv } from '../shared/nexoraTypes';
import { apiRequest } from '../lib/apiClient';

interface AuthBootstrapViewProps {
  initialized: boolean;
  environment: NexoraEnv;
  geminiConfigured: boolean;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onAuthenticated: (token: string, session: AuthenticatedSessionInfo) => void;
}

export function AuthBootstrapView({
  initialized,
  environment,
  geminiConfigured,
  darkMode,
  onToggleDarkMode,
  onAuthenticated,
}: AuthBootstrapViewProps) {
  const [mode, setMode] = useState<'bootstrap' | 'login'>(initialized ? 'login' : 'bootstrap');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [primaryOrgName, setPrimaryOrgName] = useState('NEXORA Holding');
  const [includeEcosystemTemplates, setIncludeEcosystemTemplates] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        const res = await apiRequest<{ token: string; session: AuthenticatedSessionInfo }>(
          '/api/auth/bootstrap',
          {
            method: 'POST',
            body: {
              fullName,
              email,
              password,
              primaryOrgName,
              includeEcosystemTemplates,
            },
          }
        );
        onAuthenticated(res.token, res.session);
      } else {
        const res = await apiRequest<{ token: string; session: AuthenticatedSessionInfo }>(
          '/api/auth/login',
          {
            method: 'POST',
            body: { email, password },
          }
        );
        onAuthenticated(res.token, res.session);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar la autenticación.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 flex items-center justify-between gap-8">
        <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
          NEXORA
        </span>
        <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-mono uppercase">{environment}</span>
          <span aria-hidden="true">·</span>
          <span>{geminiConfigured ? 'Gemini Server API activo' : 'Gemini API pendiente en Secrets'}</span>
        </div>
        <button
          type="button"
          onClick={onToggleDarkMode}
          aria-label="Alternar tema claro u oscuro"
          className="px-3 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          <span>{darkMode ? 'Modo claro' : 'Modo oscuro'}</span>
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg overflow-hidden">
          <section className="lg:col-span-2 p-8 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
                Arquitectura Multiempresa · Entorno {environment}
              </p>
              <h1 className="font-display text-2xl font-bold tracking-tight text-balance">
                Control centralizado de organizaciones, RBAC, IA y auditoría
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Cada empresa opera en un espacio aislado mediante políticas de acceso por rol y
                trazabilidad inmutable. Aeropy, Pizza Smart y AutoClipper se conectan como
                sistemas independientes vía adaptadores autorizados.
              </p>
            </div>

            <div className="space-y-3 text-xs text-slate-600 dark:text-slate-400 border-t border-slate-200 dark:border-slate-800 pt-5">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>Sesión verificada en servidor mediante token Bearer en memoria.</span>
              </div>
              <div className="flex items-start gap-2.5">
                <Lock className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <span>Contraseñas protegidas con scrypt y secretos filtrados en auditoría.</span>
              </div>
            </div>
          </section>

          <section className="lg:col-span-3 p-8">
            <div className="flex items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="font-display text-xl font-semibold">
                  {mode === 'bootstrap'
                    ? 'Inicializar NEXORA Master Control'
                    : 'Iniciar sesión en NEXORA'}
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                  {mode === 'bootstrap'
                    ? 'Crea el primer administrador global de plataforma y la organización matriz.'
                    : 'Ingresa con tu cuenta corporativa asignada.'}
                </p>
              </div>
              {initialized && (
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  Plataforma activa
                </span>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="mb-5 p-3.5 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-sm text-red-700 dark:text-red-300"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'bootstrap' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Nombre completo del administrador
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ej. María Fernanda Chaparro"
                    className="w-full px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Correo electrónico corporativo
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="nombre@empresa.com"
                  className="w-full px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Contraseña {mode === 'bootstrap' ? '(mínimo 8 caracteres)' : ''}
                </label>
                <input
                  type="password"
                  required
                  minLength={mode === 'bootstrap' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              {mode === 'bootstrap' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Organización principal
                    </label>
                    <input
                      type="text"
                      required
                      value={primaryOrgName}
                      onChange={(e) => setPrimaryOrgName(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <label className="flex items-start gap-2.5 pt-1 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeEcosystemTemplates}
                      onChange={(e) => setIncludeEcosystemTemplates(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
                    />
                    <span>
                      Crear organizaciones iniciales aisladas para Aeropy Operaciones, Pizza Smart
                      Corp y AutoClipper Studio (sin credenciales externas preconfiguradas).
                    </span>
                  </label>
                </>
              )}

              <div className="pt-2 flex items-center justify-between gap-4">
                {!initialized ? (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Este paso se bloquea automáticamente tras el registro inicial.
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setMode('login')}
                    className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 underline"
                  >
                    Acceso con cuenta existente
                  </button>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  {submitting
                    ? 'Procesando...'
                    : mode === 'bootstrap'
                    ? 'Inicializar plataforma'
                    : 'Entrar'}
                </button>
              </div>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}
