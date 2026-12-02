import fs from 'node:fs';
import path from 'node:path';
import type { NexoraEnv, WorkspaceArchitectureSnapshot } from '../../src/shared/nexoraTypes.ts';
import { getServerConfig } from '../config/env.ts';

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.nexora-data',
  '.vite',
  'coverage',
]);

const SENSITIVE_FILES = new Set(['.env', '.env.local', '.env.production', '.env.staging']);

function walkWorkspaceFiles(rootDir: string, currentDir: string, acc: string[]): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    if (SENSITIVE_FILES.has(entry.name)) continue;

    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkWorkspaceFiles(rootDir, fullPath, acc);
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      acc.push(rel);
    }
  }
}

export function readWorkspaceFileSafely(relativePath: string, maxChars = 8000): string | null {
  const rootDir = path.resolve(process.cwd());
  const normalized = relativePath.replace(/^\/+/, '');
  if (SENSITIVE_FILES.has(path.basename(normalized))) {
    return null;
  }
  const resolved = path.resolve(rootDir, normalized);
  if (!resolved.startsWith(rootDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return null;
  }
  const content = fs.readFileSync(resolved, 'utf8');
  return content.length > maxChars ? `${content.slice(0, maxChars)}\n... [truncado]` : content;
}

function extractApiRoutes(serverFileContent: string): string[] {
  const regex = /app\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;
  const routes: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(serverFileContent)) !== null) {
    routes.push(`${match[1].toUpperCase()} ${match[2]}`);
  }
  return routes;
}

export function inspectWorkspaceArchitecture(envOverride?: NexoraEnv): WorkspaceArchitectureSnapshot {
  const rootDir = path.resolve(process.cwd());
  const cfg = getServerConfig(envOverride);
  const allFiles: string[] = [];
  walkWorkspaceFiles(rootDir, rootDir, allFiles);
  allFiles.sort();

  const filesByArea = {
    server: allFiles.filter((f) => f === 'server.ts' || f.startsWith('server/')),
    frontend: allFiles.filter((f) => f.startsWith('src/')),
    database: allFiles.filter((f) => f.startsWith('supabase/')),
    tests: allFiles.filter((f) => f.startsWith('tests/')),
    docs: allFiles.filter((f) => f.startsWith('docs/')),
  };

  let dependencies: string[] = [];
  const pkgRaw = readWorkspaceFileSafely('package.json', 10000);
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as { dependencies?: Record<string, string> };
      dependencies = Object.entries(pkg.dependencies ?? {}).map(([k, v]) => `${k}@${v}`);
    } catch {
      dependencies = [];
    }
  }

  const serverContent = readWorkspaceFileSafely('server.ts', 40000) ?? '';
  const apiRoutes = extractApiRoutes(serverContent);
  const gitConnected = fs.existsSync(path.join(rootDir, '.git'));

  const findings: WorkspaceArchitectureSnapshot['findings'] = [];
  if (!gitConnected) {
    findings.push({
      severity: 'info',
      area: 'git_builder',
      message:
        'El workspace actual no tiene repositorio .git ni remoto conectado a chaparr005/NEXORA; NEXORA Builder operará generando planos y vistas previas sin commits automáticos.',
    });
  }
  if (!cfg.geminiApiKeyConfigured) {
    findings.push({
      severity: 'warning',
      area: 'ai_provider',
      message:
        'GEMINI_API_KEY no configurada en el entorno servidor. El Autonomous Core usa inspección determinística hasta configurar la clave en Secrets.',
    });
  }
  if (!cfg.supabaseConfigured) {
    findings.push({
      severity: 'info',
      area: 'database',
      message:
        'SUPABASE_URL / SUPABASE_ANON_KEY no configuradas; el runtime opera con almacenamiento local aislado por ambiente (.nexora-data/) y migraciones SQL listas.',
    });
  }
  if (!cfg.n8nWebhookBaseUrl) {
    findings.push({
      severity: 'info',
      area: 'orchestration',
      message:
        'N8N_WEBHOOK_BASE_URL no configurada globalmente; cada organización puede configurar su propio endpoint n8n en Integraciones.',
    });
  }
  if (!process.env.NEXORA_ENCRYPTION_KEY) {
    findings.push({
      severity: 'warning',
      area: 'security',
      message:
        'NEXORA_ENCRYPTION_KEY no definida en variables de entorno (se usa clave efímera en memoria para AES-256-GCM; configúrala para persistencia entre reinicios).',
    });
  }

  return {
    scannedAt: new Date().toISOString(),
    workspaceRootName: path.basename(rootDir),
    gitConnected,
    environment: cfg.env,
    geminiConfigured: cfg.geminiApiKeyConfigured,
    supabaseConfigured: cfg.supabaseConfigured,
    n8nConfigured: Boolean(cfg.n8nWebhookBaseUrl),
    dependencies,
    filesCount: allFiles.length,
    filesByArea,
    apiRoutesCount: apiRoutes.length,
    apiRoutesSample: apiRoutes,
    findings,
    readiness: {
      autonomousCore: 'active',
      nexoraBuilder: 'blueprint_ready_no_git_remote',
      knowledgeNetwork: 'interface_ready_pending_pgvector',
      aiGateway: 'gemini_ready_extensible_providers',
    },
  };
}
