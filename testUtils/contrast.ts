function relativeLuminance(hex: string) {
  const channels = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
  const [red, green, blue] = channels.map((channel) => (
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrastRatio(first: string, second: string) {
  const firstLuminance = relativeLuminance(first);
  const secondLuminance = relativeLuminance(second);
  return (Math.max(firstLuminance, secondLuminance) + 0.05)
    / (Math.min(firstLuminance, secondLuminance) + 0.05);
}

export function compositePaint(paint: string, background: string) {
  if (paint.startsWith('#')) return paint;
  const match = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(paint);
  if (!match) throw new Error(`Unsupported paint: ${paint}`);
  const backgroundChannels = [1, 3, 5].map((index) => Number.parseInt(background.slice(index, index + 2), 16));
  const alpha = Number(match[4]);
  const channels = match.slice(1, 4).map((channel, index) => (
    Math.round(Number(channel) * alpha + backgroundChannels[index] * (1 - alpha))
  ));
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}
