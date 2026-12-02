import { useEffect, useState } from 'react';
import { KeyRound, Lock } from 'lucide-react';
import { apiRequest } from '../lib/apiClient';

interface CredentialEntry {
  scope: 'ai_provider' | 'n8n' | 'integration' | 'social_oauth2';
  key: string;
  label: string;
  authMode: string;
  configured: boolean;
  maskedValue: string | null;
  status: string;
}

interface CredentialsViewProps {
  token: string;
  organizationId: string;
  onNavigateModule: (tab: 'integrations' | 'n8n' | 'social' | 'ai_providers') => void;
}

export function CredentialsView({
  token,
  organizationId,
  onNavigateModule,
}: CredentialsViewProps) {
  const [entries, setEntries] = useState<CredentialEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<{ entries: CredentialEntry[] }>(`/api/orgs/${organizationId}/credentials`, { token })
      .then((res) => {
        if (active) setEntries(res.entries);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Error cargando credenciales');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, organizationId]);

  if (loading) {
    return <div className="p-8 text-sm text-slate-500">Cargando inventario de credenciales...</div>;
  }

  return (
    <div className="space-y-8">
      <section className="border-b border-slate-200 dark:border-slate-800 pb-6">
        <h1 className="font-display text-2xl font-bold tracking-tight">
          Credenciales y Conexiones (Bóveda Enmascarada)
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Todos los secretos de organización se cifran en reposo con AES-256-GCM y nunca regresan
          en texto plano al navegador ni a registros de auditoría.
        </p>
      </section>

      {error && (
        <div className="p-4 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <Lock className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <span>Estado de secretos registrados ({entries.length})</span>
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {entries.filter((e) => e.configured).length} configurados ·{' '}
            {entries.filter((e) => !e.configured).length} pendientes
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                <th className="py-3 px-5 font-medium">Módulo / Servicio</th>
                <th className="py-3 px-5 font-medium">Modo Auth</th>
                <th className="py-3 px-5 font-medium">Valor enmascarado</th>
                <th className="py-3 px-5 font-medium">Estado</th>
                <th className="py-3 px-5 font-medium text-right">Gestionar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {entries.map((entry) => {
                const targetTab =
                  entry.scope === 'n8n'
                    ? 'n8n'
                    : entry.scope === 'social_oauth2'
                    ? 'social'
                    : entry.scope === 'ai_provider'
                    ? 'ai_providers'
                    : 'integrations';
                return (
                  <tr key={`${entry.scope}:${entry.key}`}>
                    <td className="py-3 px-5">
                      <div className="font-medium text-sm flex items-center gap-2">
                        <KeyRound className="w-3.5 h-3.5 text-slate-400" />
                        <span>{entry.label}</span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">{entry.scope}</div>
                    </td>
                    <td className="py-3 px-5 text-xs font-mono text-slate-500">{entry.authMode}</td>
                    <td className="py-3 px-5 text-xs font-mono">
                      {entry.maskedValue ?? (
                        <span className="text-slate-400">Sin credencial configurada</span>
                      )}
                    </td>
                    <td className="py-3 px-5 text-xs font-medium">
                      <span
                        className={
                          entry.status === 'connected'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : entry.status === 'error'
                            ? 'text-red-600 dark:text-red-400'
                            : entry.configured
                            ? 'text-blue-600 dark:text-blue-400'
                            : 'text-slate-500'
                        }
                      >
                        {entry.status === 'pending' ? 'No conectado' : entry.status}
                      </span>
                    </td>
                    <td className="py-3 px-5 text-right">
                      <button
                        type="button"
                        onClick={() => onNavigateModule(targetTab)}
                        className="px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        Rotar / Configurar
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
