import { useEffect, useState, type FormEvent } from 'react';
import {
  Bell,
  GitBranch,
  KeyRound,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  AlertRuleRecord,
  AlertSeverity,
  AlertType,
  MfaStatusView,
  NexoraEnv,
  OrganizationRecord,
  PermissionCode,
  RoleRecord,
} from '../shared/nexoraTypes';
import { ES } from '../i18n/es';
import { apiRequest } from '../lib/apiClient';
import { canManageAlerts, canReadAlerts, canUpdateOrg } from '../lib/permissions';
import { ConfirmDialog, CopyableId } from './ops/OpsShared';

const COMMON_TIMEZONES = [
  'UTC',
  'America/Mexico_City',
  'America/Bogota',
  'America/Lima',
  'America/Santiago',
  'America/Argentina/Buenos_Aires',
  'America/New_York',
  'Europe/Madrid',
];

interface SettingsViewProps {
  token: string;
  organization: OrganizationRecord;
  role: RoleRecord;
  environment: NexoraEnv;
  geminiConfigured: boolean;
  userPermissions: Set<PermissionCode>;
  onUpdated: () => Promise<void> | void;
  onTokenUpdated?: (newToken: string) => void;
}

export function SettingsView({
  token,
  organization,
  role,
  environment,
  geminiConfigured,
  userPermissions,
  onUpdated,
  onTokenUpdated,
}: SettingsViewProps) {
  const [name, setName] = useState(organization.name);
  const [timezone, setTimezone] = useState(organization.timezone ?? 'UTC');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // MFA state
  const [mfaStatus, setMfaStatus] = useState<MfaStatusView | null>(null);
  const [mfaSecret, setMfaSecret] = useState<string | null>(null);
  const [mfaUri, setMfaUri] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);

  // Alert rules state
  const [rules, setRules] = useState<AlertRuleRecord[]>([]);
  const [ruleEdits, setRuleEdits] = useState<Record<string, AlertRuleRecord>>({});
  const [savingRuleType, setSavingRuleType] = useState<string | null>(null);

  // Retention purge state
  const [retentionDays, setRetentionDays] = useState('90');
  const [purgeDialogOpen, setPurgeDialogOpen] = useState(false);
  const [purging, setPurging] = useState(false);

  const allowUpdateOrg = canUpdateOrg(userPermissions);
  const allowReadAlerts = canReadAlerts(userPermissions);
  const allowManageAlerts = canManageAlerts(userPermissions);

  useEffect(() => {
    setName(organization.name);
    setTimezone(organization.timezone ?? 'UTC');
  }, [organization.id, organization.name, organization.timezone]);

  async function loadExtras() {
    try {
      const mfaRes = await apiRequest<{ mfa: MfaStatusView }>('/api/auth/mfa/status', { token });
      setMfaStatus(mfaRes.mfa);
    } catch {
      // Ignore if unreachable
    }
    if (allowReadAlerts) {
      try {
        const res = await apiRequest<{ rules: AlertRuleRecord[] }>(
          `/api/orgs/${organization.id}/alert-rules`,
          { token }
        );
        setRules(res.rules);
        const map: Record<string, AlertRuleRecord> = {};
        for (const r of res.rules) map[r.alertType] = { ...r };
        setRuleEdits(map);
      } catch {
        // Ignore
      }
    }
  }

  useEffect(() => {
    void loadExtras();
  }, [token, organization.id, allowReadAlerts]);

  async function handleSaveOrg(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/orgs/${organization.id}/settings`, {
        method: 'PATCH',
        token,
        body: { name, timezone },
      });
      setFeedback('Perfil y zona horaria de la organización actualizados.');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando configuración');
    } finally {
      setSaving(false);
    }
  }

  async function handleEnrollMfa() {
    setMfaBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ secret: string; otpauthUri: string }>('/api/auth/mfa/enroll', {
        method: 'POST',
        token,
      });
      setMfaSecret(res.secret);
      setMfaUri(res.otpauthUri);
      setFeedback('Secreto TOTP generado. Regístralo en tu app autenticadora y confirma el código.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo iniciar registro MFA');
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleVerifyMfa(e: FormEvent) {
    e.preventDefault();
    setMfaBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ verified: boolean; enrolled: boolean; aal: 'aal2'; token: string }>(
        '/api/auth/mfa/verify',
        {
          method: 'POST',
          token,
          body: { code: mfaCode.trim() },
        }
      );
      setMfaCode('');
      setMfaSecret(null);
      setMfaUri(null);
      setMfaStatus({ enrolled: res.enrolled, aal: res.aal });
      onTokenUpdated?.(res.token);
      setFeedback('MFA TOTP verificado correctamente. Nivel de sesión elevado a AAL2.');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Código TOTP inválido');
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleSaveRule(alertType: AlertType, reset = false) {
    const edited = ruleEdits[alertType];
    if (!edited && !reset) return;
    setSavingRuleType(alertType);
    setError(null);
    setFeedback(null);
    try {
      const body = reset
        ? { resetToDefault: true }
        : {
            enabled: edited.enabled,
            severity: edited.severity,
            threshold: edited.threshold,
            windowMinutes: edited.windowMinutes,
            cooldownMinutes: edited.cooldownMinutes,
          };
      const res = await apiRequest<{ rule: AlertRuleRecord }>(
        `/api/orgs/${organization.id}/alert-rules/${alertType}`,
        { method: 'PUT', token, body }
      );
      setRuleEdits((prev) => ({ ...prev, [alertType]: res.rule }));
      setRules((prev) => prev.map((r) => (r.alertType === alertType ? res.rule : r)));
      setFeedback(
        reset
          ? `Regla "${ES.alertTypes[alertType].label}" restaurada a valores por defecto.`
          : `Regla "${ES.alertTypes[alertType].label}" actualizada.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando regla de alerta');
    } finally {
      setSavingRuleType(null);
    }
  }

  async function handlePurgePayloads() {
    setPurging(true);
    setError(null);
    setFeedback(null);
    try {
      const days = Math.max(1, Number(retentionDays) || 90);
      const res = await apiRequest<{ purgedCount: number }>(
        `/api/orgs/${organization.id}/orders/purge-payloads`,
        { method: 'POST', token, body: { retentionDays: days } }
      );
      setPurgeDialogOpen(false);
      setFeedback(
        `Retención aplicada (> ${days} días): ${res.purgedCount} payload(s) purgados preservando hash e historial.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error aplicando retención');
    } finally {
      setPurging(false);
    }
  }

  return (
    <div className="space-y-8">
      <section className="border-b border-slate-200 dark:border-slate-800 pb-6">
        <h1 className="font-display text-2xl font-bold tracking-tight">
          Configuración de Organización, MFA y Alertas
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Parámetros operativos de {organization.name}, zona horaria IANA, seguridad TOTP AAL2,
          umbrales de alertas y política de retención.
        </p>
      </section>

      {error && (
        <div className="p-4 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {feedback && (
        <div className="p-4 rounded-md border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-sm text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleSaveOrg}
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <Settings className="w-4 h-4" />
            <span>Perfil y zona horaria de la organización</span>
          </h2>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Nombre comercial
            </label>
            <input
              type="text"
              required
              disabled={!allowUpdateOrg}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Zona horaria IANA (para métricas y fechas)
            </label>
            <select
              disabled={!allowUpdateOrg}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
            >
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
              {!COMMON_TIMEZONES.includes(timezone) && <option value={timezone}>{timezone}</option>}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs pt-1">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Slug</div>
              <div className="font-mono mt-1">{organization.slug}</div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Plan y rol activo</div>
              <div className="font-mono mt-1">
                {organization.plan} · {role.name}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Cuota mensual de tokens</div>
              <div className="font-mono mt-1 tabular-nums">
                {organization.tokensUsedThisMonth.toLocaleString('es-ES')} /{' '}
                {organization.monthlyTokenLimit.toLocaleString('es-ES')}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Estado</div>
              <div className="font-mono mt-1">
                {organization.status === 'active' ? 'Activa' : 'Suspendida'}
              </div>
            </div>
          </div>

          {allowUpdateOrg ? (
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md flex items-center gap-2"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Guardando...' : 'Guardar cambios'}</span>
            </button>
          ) : (
            <p className="text-xs text-slate-500">
              Se requiere el permiso <span className="font-mono">org:update</span> para editar.
            </p>
          )}
        </form>

        {/* Seguridad de cuenta MFA TOTP + Estado de entorno */}
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold flex items-center gap-2">
                <KeyRound className="w-4 h-4" />
                <span>Autenticación Multifactor (MFA TOTP)</span>
              </h2>
              <span
                className={`text-xs font-mono font-medium ${
                  mfaStatus?.aal === 'aal2'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {mfaStatus?.aal === 'aal2'
                  ? 'AAL2 verificado'
                  : mfaStatus?.enrolled
                  ? 'AAL1 (verificación pendiente)'
                  : 'Sin enrolar (AAL1)'}
              </span>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Recomendado para roles Administradores y Super Admin. Genera un secreto compatible con
              RFC 6238 (Google Authenticator, 1Password, Authy) y eleva tu sesión actual a AAL2.
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={mfaBusy}
                onClick={() => void handleEnrollMfa()}
                className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {mfaStatus?.enrolled ? 'Rotar secreto MFA' : 'Configurar MFA TOTP'}
              </button>
            </div>

            {mfaSecret && (
              <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2 text-xs">
                <div>
                  <span className="text-slate-500 block mb-1">Secreto Base32 (copiar en app):</span>
                  <CopyableId value={mfaSecret} prefixLen={24} />
                </div>
                {mfaUri && (
                  <div className="font-mono text-[11px] text-slate-500 break-all">{mfaUri}</div>
                )}
              </div>
            )}

            {(mfaSecret || mfaStatus?.enrolled) && mfaStatus?.aal !== 'aal2' && (
              <form onSubmit={handleVerifyMfa} className="flex items-center gap-2 pt-1">
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="Código de 6 dígitos"
                  maxLength={8}
                  className="w-40 px-3 py-1.5 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                />
                <button
                  type="submit"
                  disabled={mfaBusy || mfaCode.trim().length < 6}
                  className="px-3.5 py-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-md disabled:opacity-50"
                >
                  Verificar código TOTP
                </button>
              </form>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" />
              <span>Estado de seguridad y entorno</span>
            </h2>
            <dl className="space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                <dt className="text-slate-500 dark:text-slate-400">Ambiente activo</dt>
                <dd className="font-mono font-medium">{environment}</dd>
              </div>
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                <dt className="text-slate-500 dark:text-slate-400">GEMINI_API_KEY (servidor)</dt>
                <dd className="font-mono">
                  {geminiConfigured ? 'Configurada' : 'No configurada (Settings > Secrets)'}
                </dd>
              </div>
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                <dt className="text-slate-500 dark:text-slate-400">Cifrado en reposo</dt>
                <dd className="font-mono">AES-256-GCM (enc:v1)</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500 dark:text-slate-400">Autenticación de sesión</dt>
                <dd className="font-mono">HMAC-SHA256 en memoria (sin localStorage)</dd>
              </div>
            </dl>

            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-1.5 text-xs">
              <div className="font-medium flex items-center gap-1.5">
                <GitBranch className="w-3.5 h-3.5" />
                <span>Repositorio privado: github.com/chaparr005/NEXORA</span>
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                Este workspace opera sin credenciales Git locales ni `.git` inicializado. Consulta
                la guía en <span className="font-mono">docs/NEXORA_IMPLEMENTACION.md</span> para
                sincronizar de forma segura sin incluir `.env` ni `.nexora-data/`.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Reglas de Alerta configurables */}
      {allowReadAlerts && rules.length > 0 && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <Bell className="w-4 h-4" />
              <span>Reglas y umbrales de alertas operativas ({rules.length})</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Personaliza severidad, umbral, ventana temporal y cooldown antifatiga por organización.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-3 px-4 font-medium">Regla</th>
                  <th className="py-3 px-4 font-medium">Activa</th>
                  <th className="py-3 px-4 font-medium">Severidad</th>
                  <th className="py-3 px-4 font-medium">Umbral</th>
                  <th className="py-3 px-4 font-medium">Ventana (min)</th>
                  <th className="py-3 px-4 font-medium">Cooldown (min)</th>
                  {allowManageAlerts && <th className="py-3 px-4 font-medium text-right">Acciones</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {rules.map((r) => {
                  const ed = ruleEdits[r.alertType] ?? r;
                  const meta = ES.alertTypes[r.alertType];
                  return (
                    <tr key={r.alertType} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {meta?.label ?? r.alertType}
                        </div>
                        <div className="text-[11px] text-slate-500 max-w-xs">
                          {meta?.description}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="checkbox"
                          disabled={!allowManageAlerts}
                          checked={ed.enabled}
                          onChange={(e) =>
                            setRuleEdits((prev) => ({
                              ...prev,
                              [r.alertType]: { ...ed, enabled: e.target.checked },
                            }))
                          }
                        />
                      </td>
                      <td className="py-3 px-4">
                        <select
                          disabled={!allowManageAlerts}
                          value={ed.severity ?? 'medium'}
                          onChange={(e) =>
                            setRuleEdits((prev) => ({
                              ...prev,
                              [r.alertType]: { ...ed, severity: e.target.value as AlertSeverity },
                            }))
                          }
                          className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                        >
                          <option value="low">Baja</option>
                          <option value="medium">Media</option>
                          <option value="high">Alta</option>
                          <option value="critical">Crítica</option>
                        </select>
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="number"
                          min={1}
                          disabled={!allowManageAlerts}
                          value={ed.threshold ?? 1}
                          onChange={(e) =>
                            setRuleEdits((prev) => ({
                              ...prev,
                              [r.alertType]: {
                                ...ed,
                                threshold: e.target.value ? Number(e.target.value) : null,
                              },
                            }))
                          }
                          className="w-20 px-2 py-1 font-mono tabular-nums rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="number"
                          min={1}
                          disabled={!allowManageAlerts}
                          value={ed.windowMinutes ?? 60}
                          onChange={(e) =>
                            setRuleEdits((prev) => ({
                              ...prev,
                              [r.alertType]: {
                                ...ed,
                                windowMinutes: e.target.value ? Number(e.target.value) : null,
                              },
                            }))
                          }
                          className="w-20 px-2 py-1 font-mono tabular-nums rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="number"
                          min={1}
                          disabled={!allowManageAlerts}
                          value={ed.cooldownMinutes ?? 60}
                          onChange={(e) =>
                            setRuleEdits((prev) => ({
                              ...prev,
                              [r.alertType]: {
                                ...ed,
                                cooldownMinutes: e.target.value ? Number(e.target.value) : null,
                              },
                            }))
                          }
                          className="w-20 px-2 py-1 font-mono tabular-nums rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                        />
                      </td>
                      {allowManageAlerts && (
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            disabled={savingRuleType === r.alertType}
                            onClick={() => void handleSaveRule(r.alertType, false)}
                            className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded text-xs"
                          >
                            Guardar
                          </button>
                          <button
                            type="button"
                            disabled={savingRuleType === r.alertType}
                            onClick={() => void handleSaveRule(r.alertType, true)}
                            title="Restaurar valores por defecto"
                            className="px-2 py-1 border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <RotateCcw className="w-3 h-3 inline" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Retención y purga de payloads */}
      {allowUpdateOrg && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <Trash2 className="w-4 h-4 text-rose-600 dark:text-rose-400" />
              <span>Retención y purga de payloads históricos</span>
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Limpia el payload JSON crudo de pedidos antiguos conservando ID, hash SHA-256,
              métricas y bitácora de auditoría.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label className="text-xs text-slate-500">Días:</label>
            <input
              type="number"
              min={1}
              max={3650}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              className="w-20 px-2.5 py-1.5 text-xs font-mono tabular-nums rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <button
              type="button"
              onClick={() => setPurgeDialogOpen(true)}
              className="px-3.5 py-1.5 text-xs font-medium bg-rose-600 hover:bg-rose-700 text-white rounded-md"
            >
              Purgar payloads
            </button>
          </div>
        </section>
      )}

      <ConfirmDialog
        open={purgeDialogOpen}
        title="Purgar payloads antiguos"
        description={`Se eliminará el cuerpo JSON crudo de pedidos recibidos hace más de ${retentionDays} días. Las métricas y hashes SHA-256 permanecerán intactos.`}
        confirmLabel="Confirmar purga"
        danger
        requiredWord="PURGAR"
        loading={purging}
        onConfirm={() => void handlePurgePayloads()}
        onCancel={() => setPurgeDialogOpen(false)}
      />
    </div>
  );
}
