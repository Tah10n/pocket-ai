const DEVICE_UNITS = {
  en: ['B', 'KB', 'MB', 'GB', 'TB'],
  ru: ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'],
} as const;

function isRussian(language?: string): boolean {
  return /^ru(?:[-_]|$)/i.test(language ?? '');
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
