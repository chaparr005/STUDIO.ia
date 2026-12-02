import crypto from 'node:crypto';
import path from 'node:path';
import type { NexoraEnv } from '../../src/shared/nexoraTypes.ts';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_N8N_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

export function resolveNexoraEnv(raw?: string): NexoraEnv {
  const normalized = (raw ?? process.env.NEXORA_ENV ?? process.env.NODE_ENV ?? 'development').toLowerCase();
  if (normalized === 'production' || normalized === 'prod') return 'production';
  if (normalized === 'staging' || normalized === 'stage') return 'staging';
  return 'development';
}

export interface ServerConfig {
  env: NexoraEnv;
  port: number;
  dataDir: string;
  dataFilePath: string;
  sessionSecret: string;
  encryptionKey: string;
  n8nWebhookBaseUrl: string;
  n8nSigningSecret: string;
  geminiApiKeyConfigured: boolean;
  supabaseConfigured: boolean;
}

export function getServerConfig(envOverride?: NexoraEnv): ServerConfig {
  const env = envOverride ?? resolveNexoraEnv();
  const dataDir = path.resolve(process.cwd(), '.nexora-data');
  const dataFilePath = path.join(dataDir, `${env}.json`);

  return {
    env,
    port: Number(process.env.PORT ?? 3000),
    dataDir,
    dataFilePath,
    sessionSecret: process.env.NEXORA_SESSION_SECRET || EPHEMERAL_SESSION_SECRET,
    encryptionKey: process.env.NEXORA_ENCRYPTION_KEY || EPHEMERAL_ENCRYPTION_KEY,
    n8nWebhookBaseUrl: process.env.N8N_WEBHOOK_BASE_URL || '',
    n8nSigningSecret: process.env.N8N_SIGNING_SECRET || EPHEMERAL_N8N_SECRET,
    geminiApiKeyConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0),
    supabaseConfigured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY),
  };
}
