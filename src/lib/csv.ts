import { apiRequest } from './apiClient';

export function neutralizeCsvValue(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let str = typeof raw === 'string' ? raw : typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str) || str.startsWith("'")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildSafeCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const headLine = headers.map((h) => neutralizeCsvValue(h)).join(',');
  const bodyLines = rows.map((row) => row.map((cell) => neutralizeCsvValue(cell)).join(','));
  return '\uFEFF' + [headLine, ...bodyLines].join('\n');
}

export async function exportSafeCsvAndLog(params: {
  filename: string;
  headers: string[];
  rows: Array<Array<unknown>>;
  token: string;
  organizationId: string;
  entity: string;
  filters?: Record<string, unknown>;
}): Promise<void> {
  const csv = buildSafeCsv(params.headers, params.rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = params.filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  try {
    await apiRequest(`/api/orgs/${params.organizationId}/exports/log`, {
      method: 'POST',
      token: params.token,
      body: {
        entity: params.entity,
        rowCount: params.rows.length,
        filters: params.filters ?? {},
      },
    });
  } catch {
    // No bloquear la descarga local si falla el registro de auditoría
  }
}
