import type { IntegrationSystemKey } from '../../src/shared/nexoraTypes.ts';
import { testAiProviderConnection } from '../ai/providerClient.ts';
import { signWebhookPayload, validateExternalHttpUrl } from '../security/crypto.ts';
import type { NexoraStore, OrgAuthContext } from '../store/nexoraStore.ts';
import { testAndFetchN8nInstance } from './n8nClient.ts';

export async function testAndSyncIntegration(params: {
  store: NexoraStore;
  ctx: OrgAuthContext;
  systemKey: IntegrationSystemKey;
  traceId: string;
}) {
  const { store, ctx, systemKey, traceId } = params;
  const conn = store.getIntegrationInternal(ctx.organization.id, systemKey);
  if (!conn) {
    throw new Error(`Integración "${systemKey}" no encontrada.`);
  }

  const actor = {
    id: ctx.user.id,
    email: ctx.user.email,
    isPlatformAdmin: ctx.user.isPlatformAdmin,
  };

  if (systemKey === 'google_gemini') {
    const res = await testAiProviderConnection({
      providerId: 'google_gemini',
      baseUrl: conn.baseUrl,
      apiKey: null,
    });
    return store.recordIntegrationSyncResult(ctx.organization.id, systemKey, actor, {
      status: res.status,
      summary: res.summary,
      error: res.error,
      traceId,
    });
  }

  const decryptedSecret = store.getIntegrationDecryptedSecret(ctx.organization.id, systemKey);

  if (systemKey === 'openai' || systemKey === 'anthropic') {
    const res = await testAiProviderConnection({
      providerId: systemKey,
      baseUrl:
        conn.baseUrl ||
        (systemKey === 'openai' ? 'https://api.openai.com/v1' : 'https://api.anthropic.com/v1'),
      apiKey: decryptedSecret,
    });
    return store.recordIntegrationSyncResult(ctx.organization.id, systemKey, actor, {
      status: res.status,
      summary: res.summary,
      error: res.error,
      traceId,
    });
  }

  if (systemKey === 'n8n' && decryptedSecret && conn.baseUrl) {
    const n8nCheck = await testAndFetchN8nInstance({
      baseUrl: conn.baseUrl,
      apiKey: decryptedSecret,
    });
    return store.recordIntegrationSyncResult(ctx.organization.id, systemKey, actor, {
      status: n8nCheck.status,
      summary: n8nCheck.summary,
      error: n8nCheck.error,
      traceId,
    });
  }

  if (!conn.baseUrl || conn.baseUrl.trim().length === 0) {
    return store.recordIntegrationSyncResult(ctx.organization.id, systemKey, actor, {
      status: 'configured',
      summary: `Adaptador ${conn.displayName} preparado. Configura una URL HTTPS autorizada para ejecutar pruebas reales de conectividad.`,
      error: 'Endpoint HTTPS aún no configurado.',
      traceId,
    });
  }

  if (systemKey === 'github' && !decryptedSecret) {
    return store.recordIntegrationSyncResult(ctx.organization.id, systemKey, actor, {
      status: 'configured',
      summary:
        'Repositorio GitHub registrado; configura un Personal Access Token cifrado (repo scope) para verificar acceso autenticado.',
      error: 'Falta token GitHub para acceder al repositorio privado.',
      traceId,
    });
  }

  const urlCheck = validateExternalHttpUrl(conn.baseUrl);
  if (!urlCheck.valid) {
    return store.recordIntegrationSyncResult(ctx.organization.id, systemKey, actor, {
      status: 'error',
      summary: urlCheck.error ?? 'URL rechazada por validación SSRF.',
      error: urlCheck.error ?? 'URL rechazada por validación SSRF.',
      traceId,
    });
  }

  const headers: Record<string, string> = {
    'X-Nexora-Org-Id': ctx.organization.id,
    'X-Correlation-Id': traceId,
  };

  if (conn.authMode === 'hmac') {
    const ts = Math.floor(Date.now() / 1000);
    const sig = signWebhookPayload('', ts, decryptedSecret || 'unconfigured');
    headers['X-Nexora-Timestamp'] = String(ts);
    headers['X-Nexora-Signature'] = `sha256=${sig}`;
  } else if (decryptedSecret) {
    if (conn.authMode === 'oauth2_bearer') {
      headers['Authorization'] = `Bearer ${decryptedSecret}`;
    } else if (systemKey === 'supabase') {
      headers['apikey'] = decryptedSecret;
      headers['Authorization'] = `Bearer ${decryptedSecret}`;
    } else {
      headers['X-API-Key'] = decryptedSecret;
    }
  }

  const targetUrl =
    systemKey === 'github'
      ? `${conn.baseUrl.replace(/\/$/, '')}/user`
      : systemKey === 'supabase'
      ? `${conn.baseUrl.replace(/\/$/, '')}/rest/v1/`
      : conn.baseUrl;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const startedAt = Date.now();
  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const latency = Date.now() - startedAt;
    const ok = res.status >= 200 && res.status < 400;
    return store.recordIntegrationSyncResult(ctx.organization.id, systemKey, actor, {
      status: ok ? 'connected' : 'error',
      summary: ok
        ? `Conexión verificada con ${conn.displayName} (HTTP ${res.status}, ${latency}ms).`
        : `Respuesta inesperada de ${conn.displayName}: HTTP ${res.status} (${latency}ms).`,
      error: ok ? null : `HTTP ${res.status}`,
      traceId,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Error de red';
    return store.recordIntegrationSyncResult(ctx.organization.id, systemKey, actor, {
      status: 'error',
      summary: `No se pudo contactar ${conn.displayName}: ${msg}.`,
      error: msg,
      traceId,
    });
  } finally {
    clearTimeout(timer);
  }
}
