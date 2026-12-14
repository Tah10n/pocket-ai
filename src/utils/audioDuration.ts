export function formatAudioClock(durationMillis: number): string {
  const seconds = Math.floor(Number.isFinite(durationMillis) ? Math.max(0, durationMillis) / 1000 : 0);
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}
