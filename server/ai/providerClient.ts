import { GoogleGenAI } from '@google/genai';
import type { AiProviderId, IntegrationStatus } from '../../src/shared/nexoraTypes.ts';
import { validateExternalHttpUrl } from '../security/crypto.ts';

export async function testAiProviderConnection(params: {
  providerId: AiProviderId;
  baseUrl: string;
  apiKey: string | null;
}): Promise<{
  ok: boolean;
  status: IntegrationStatus;
  summary: string;
  error: string | null;
}> {
  if (params.providerId === 'google_gemini') {
    const serverKey = process.env.GEMINI_API_KEY?.trim();
    if (!serverKey) {
      return {
        ok: false,
        status: 'pending',
        summary:
          'GEMINI_API_KEY no configurada en el entorno del servidor (Settings > Secrets).',
        error: 'Variable GEMINI_API_KEY ausente en process.env.',
      };
    }
    try {
      const ai = new GoogleGenAI({
        apiKey: serverKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: 'Responde solo "OK".',
        config: { maxOutputTokens: 4 },
      });
      return {
        ok: true,
        status: 'connected',
        summary: 'Conectividad verificada con Google Gemini API vía GEMINI_API_KEY del servidor.',
        error: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error verificando Gemini API';
      return {
        ok: false,
        status: 'error',
        summary: `Error al probar Google Gemini: ${msg}`,
        error: msg,
      };
    }
  }

  const baseUrl = params.baseUrl.trim();
  if (!baseUrl) {
    return {
      ok: false,
      status: 'pending',
      summary: 'Pendiente de configurar endpoint base del proveedor.',
      error: null,
    };
  }

  const urlCheck = validateExternalHttpUrl(baseUrl);
  if (!urlCheck.valid) {
    return {
      ok: false,
      status: 'error',
      summary:
        params.providerId === 'local'
          ? `${urlCheck.error}. Para modelos locales usa un túnel HTTPS autorizado.`
          : urlCheck.error ?? 'URL rechazada por validación SSRF.',
      error: urlCheck.error ?? 'URL inválida',
    };
  }

  if (
    (params.providerId === 'openai' || params.providerId === 'anthropic') &&
    (!params.apiKey || !params.apiKey.trim())
  ) {
    return {
      ok: false,
      status: 'configured',
      summary: 'Endpoint configurado; falta API Key cifrada para autenticar la prueba real.',
      error: 'API Key no configurada.',
    };
  }

  const normalized = baseUrl.replace(/\/$/, '');
  const probeUrl = `${normalized}/models`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (params.providerId === 'anthropic') {
    headers['x-api-key'] = params.apiKey!.trim();
    headers['anthropic-version'] = '2023-06-01';
  } else if (params.apiKey?.trim()) {
    headers['Authorization'] = `Bearer ${params.apiKey.trim()}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const startedAt = Date.now();
  try {
    const res = await fetch(probeUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const latency = Date.now() - startedAt;
    if (!res.ok) {
      return {
        ok: false,
        status: 'error',
        summary: `El proveedor respondió HTTP ${res.status} (${latency}ms).`,
        error: `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      status: 'connected',
      summary: `Conexión verificada (HTTP ${res.status}, ${latency}ms).`,
      error: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Error de red';
    return {
      ok: false,
      status: 'error',
      summary: `No se pudo contactar al proveedor: ${msg}`,
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateCompletionWithExternalProvider(params: {
  providerId: Exclude<AiProviderId, 'google_gemini'>;
  baseUrl: string;
  apiKey: string | null;
  model: string;
  systemPrompt: string;
  userPrompt: string;
}): Promise<{
  text: string;
  tokensInput: number;
  tokensOutput: number;
  tokensTotal: number;
}> {
  const urlCheck = validateExternalHttpUrl(params.baseUrl);
  if (!urlCheck.valid) {
    throw new Error(urlCheck.error ?? 'URL del proveedor IA inválida o bloqueada por SSRF.');
  }
  const normalized = params.baseUrl.replace(/\/$/, '');

  if (params.providerId === 'anthropic') {
    if (!params.apiKey) throw new Error('Anthropic requiere una API Key configurada.');
    const res = await fetch(`${normalized}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: params.model,
        max_tokens: 1024,
        system: params.systemPrompt,
        messages: [{ role: 'user', content: params.userPrompt }],
      }),
    });
    if (!res.ok) {
      throw new Error(`Anthropic API respondió HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      content?: Array<{ text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = json.content?.map((c) => c.text ?? '').join('\n').trim() || '';
    const tokensInput = json.usage?.input_tokens ?? 0;
    const tokensOutput = json.usage?.output_tokens ?? 0;
    return { text, tokensInput, tokensOutput, tokensTotal: tokensInput + tokensOutput };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.apiKey) headers['Authorization'] = `Bearer ${params.apiKey}`;
  const res = await fetch(`${normalized}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: params.model,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) {
    throw new Error(`Proveedor ${params.providerId} respondió HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const text = json.choices?.[0]?.message?.content?.trim() || '{}';
  const tokensInput = json.usage?.prompt_tokens ?? 0;
  const tokensOutput = json.usage?.completion_tokens ?? 0;
  const tokensTotal = json.usage?.total_tokens ?? tokensInput + tokensOutput;
  return { text, tokensInput, tokensOutput, tokensTotal };
}
