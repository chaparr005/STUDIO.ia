import type {
  AlertSeverity,
  AlertStatus,
  ErrorClass,
  FailedStatus,
  HealthStatus,
  OrderStatus,
} from '../shared/nexoraTypes';
import { ES } from '../i18n/es';

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export interface StatusMeta {
  label: string;
  tone: StatusTone;
}

export const TONE_CLASSES: Record<StatusTone, string> = {
  neutral: 'text-slate-600 dark:text-slate-400',
  success: 'text-emerald-700 dark:text-emerald-400',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-rose-700 dark:text-rose-400',
  info: 'text-sky-700 dark:text-sky-400',
};

export const TONE_BAR_CLASSES: Record<StatusTone, string> = {
  neutral: 'bg-slate-400 dark:bg-slate-500',
  success: 'bg-emerald-600 dark:bg-emerald-500',
  warning: 'bg-amber-500 dark:bg-amber-400',
  danger: 'bg-rose-600 dark:bg-rose-500',
  info: 'bg-sky-600 dark:bg-sky-500',
};

export function getOrderStatusMeta(status: OrderStatus | string): StatusMeta {
  switch (status) {
    case 'received':
      return { label: ES.orderStatuses.received, tone: 'info' };
    case 'validated':
      return { label: ES.orderStatuses.validated, tone: 'info' };
    case 'processing':
      return { label: ES.orderStatuses.processing, tone: 'warning' };
    case 'processed':
      return { label: ES.orderStatuses.processed, tone: 'success' };
    case 'rejected':
      return { label: ES.orderStatuses.rejected, tone: 'warning' };
    case 'failed':
      return { label: ES.orderStatuses.failed, tone: 'danger' };
    case 'discarded':
      return { label: ES.orderStatuses.discarded, tone: 'neutral' };
    default:
      return { label: String(status), tone: 'neutral' };
  }
}

export function getFailedStatusMeta(status: FailedStatus | string): StatusMeta {
  switch (status) {
    case 'pending':
      return { label: ES.failedStatuses.pending, tone: 'warning' };
    case 'retry_requested':
      return { label: ES.failedStatuses.retry_requested, tone: 'info' };
    case 'retrying':
      return { label: ES.failedStatuses.retrying, tone: 'info' };
    case 'resolved':
      return { label: ES.failedStatuses.resolved, tone: 'success' };
    case 'abandoned':
      return { label: ES.failedStatuses.abandoned, tone: 'danger' };
    default:
      return { label: String(status), tone: 'neutral' };
  }
}

export function getErrorClassMeta(errClass: ErrorClass | string): StatusMeta {
  switch (errClass) {
    case 'transient':
      return { label: ES.errorClasses.transient, tone: 'warning' };
    case 'permanent':
      return { label: ES.errorClasses.permanent, tone: 'danger' };
    default:
      return { label: ES.errorClasses.unknown, tone: 'neutral' };
  }
}

export function getHealthStatusMeta(status: HealthStatus | string): StatusMeta {
  switch (status) {
    case 'healthy':
      return { label: ES.healthStatuses.healthy, tone: 'success' };
    case 'degraded':
      return { label: ES.healthStatuses.degraded, tone: 'warning' };
    case 'down':
      return { label: ES.healthStatuses.down, tone: 'danger' };
    case 'inactive':
      return { label: ES.healthStatuses.inactive, tone: 'neutral' };
    default:
      return { label: ES.healthStatuses.unknown, tone: 'neutral' };
  }
}

export function getAlertSeverityMeta(sev: AlertSeverity | string): StatusMeta {
  switch (sev) {
    case 'critical':
      return { label: ES.alertSeverities.critical, tone: 'danger' };
    case 'high':
      return { label: ES.alertSeverities.high, tone: 'danger' };
    case 'medium':
      return { label: ES.alertSeverities.medium, tone: 'warning' };
    case 'low':
      return { label: ES.alertSeverities.low, tone: 'info' };
    default:
      return { label: String(sev), tone: 'neutral' };
  }
}

export function getAlertStatusMeta(status: AlertStatus | string): StatusMeta {
  switch (status) {
    case 'open':
      return { label: ES.alertStatuses.open, tone: 'danger' };
    case 'acknowledged':
      return { label: ES.alertStatuses.acknowledged, tone: 'warning' };
    case 'resolved':
      return { label: ES.alertStatuses.resolved, tone: 'success' };
    case 'auto_resolved':
      return { label: ES.alertStatuses.auto_resolved, tone: 'neutral' };
    default:
      return { label: String(status), tone: 'neutral' };
  }
}
