import type { MtpCompletionTelemetry } from '../types/models';

const DEVICE_UNITS = {
  en: ['B', 'KB', 'MB', 'GB', 'TB'],
  ru: ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'],
} as const;

/** A single token has no interval between tokens. The native sampling
 * duration alone can yield implausible rates for a one-word answer. */
export function getDisplayGenerationSpeed(
  metrics?: { tokensPredicted: number; predictedPerSecond?: number },
  streamingRate?: number,
): number | undefined {
  if (metrics && metrics.tokensPredicted < 2) return undefined;
  const native = metrics?.predictedPerSecond;
  const rate = typeof native === 'number' && Number.isFinite(native) ? native : streamingRate;
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? rate : undefined;
}

function isRussian(language?: string): boolean {
  return /^ru(?:[-_]|$)/i.test(language ?? '');
}

/** No drafts means there is no acceptance percentage for this answer. */
export function getDraftAcceptancePercent(mtp: MtpCompletionTelemetry): number | undefined {
  if (!mtp.requested || !mtp.attempted || mtp.fallbackUsed || mtp.fallbackReason || !(mtp.draftTokens > 0)) {
    return undefined;
  }
  const ratio = mtp.acceptanceRate ?? mtp.draftTokensAccepted / mtp.draftTokens;
  return Number.isFinite(ratio) ? Math.round(Math.max(0, Math.min(1, ratio)) * 100) : undefined;
}

/** For display only. Keep the runtime values and editable number fields numeric. */
export function formatDisplayDecimal(value: number, precision: number, language?: string): string {
  if (!Number.isFinite(value)) return '—';
  const label = value.toFixed(precision);
  return isRussian(language) ? label.replace('.', ',') : label;
}

export function formatMebibytes(value: number, language?: string): string {
  if (!Number.isFinite(value)) return '—';
  return `${formatDisplayDecimal(value / (1024 * 1024), 1, language)} ${isRussian(language) ? 'МиБ' : 'MiB'}`;
}

/** File sizes and device capacities are decimal. Binary diagnostics are labelled separately. */
export function formatDeviceBytes(
  value: number,
  language?: string,
  style: 'capacity' | 'compact' = 'capacity',
): string {
  if (!Number.isFinite(value) || value < 0) return '—';
  const units = isRussian(language) ? DEVICE_UNITS.ru : DEVICE_UNITS.en;
  if (value === 0) return `0 ${units[2]}`;
  let amount = value;
  let index = 0;
  while (amount >= 1000 && index < units.length - 1) {
    amount /= 1000;
    index += 1;
  }
  const precision = index > 0 && (amount < 10 || (style === 'capacity' && index >= 3)) ? 1 : 0;
  return `${formatDisplayDecimal(amount, precision, language)} ${units[index]}`;
}
