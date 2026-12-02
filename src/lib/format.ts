export function formatDurationSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return formatDurationSeconds(ms / 1000);
}

export function formatRelativeTime(isoDate: string | null | undefined, nowMs = Date.now()): string {
  if (!isoDate) return '—';
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return '—';
  const diffSec = Math.round((nowMs - ts) / 1000);
  const abs = Math.abs(diffSec);
  const future = diffSec < 0;

  let unitLabel: string;
  if (abs < 45) {
    return future ? 'en segundos' : 'hace un momento';
  } else if (abs < 3600) {
    const m = Math.round(abs / 60);
    unitLabel = `${m} min`;
  } else if (abs < 86_400) {
    const h = Math.round(abs / 3600);
    unitLabel = `${h} h`;
  } else {
    const d = Math.round(abs / 86_400);
    unitLabel = `${d} d`;
  }
  return future ? `en ${unitLabel}` : `hace ${unitLabel}`;
}

export function formatOrgDateTime(
  isoDate: string | null | undefined,
  timeZone = 'UTC',
  includeSeconds = false
): string {
  if (!isoDate) return '—';
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('es-ES', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      ...(includeSeconds ? { second: '2-digit' } : {}),
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 19).replace('T', ' ');
  }
}

export function formatPercent(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(digits)}%`;
}

export function formatCountDelta(current: number, previous: number): {
  label: string;
  direction: 'up' | 'down' | 'flat' | 'na';
} {
  if (previous <= 0) {
    return { label: '—', direction: 'na' };
  }
  const pct = ((current - previous) / previous) * 100;
  if (Math.abs(pct) < 0.05) {
    return { label: '0.0%', direction: 'flat' };
  }
  const sign = pct > 0 ? '+' : '';
  return {
    label: `${sign}${pct.toFixed(1)}%`,
    direction: pct > 0 ? 'up' : 'down',
  };
}

export function formatPpDelta(current: number | null, previous: number | null): {
  label: string;
  direction: 'up' | 'down' | 'flat' | 'na';
} {
  if (current === null || previous === null) {
    return { label: '—', direction: 'na' };
  }
  const diff = current - previous;
  if (Math.abs(diff) < 0.05) {
    return { label: '0.0 pp', direction: 'flat' };
  }
  const sign = diff > 0 ? '+' : '';
  return {
    label: `${sign}${diff.toFixed(1)} pp`,
    direction: diff > 0 ? 'up' : 'down',
  };
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('es-ES').format(n);
}
