/** Immutable metadata only. Reading the catalogue must not load assets or native encoders. */
export const EN_SYNTHETIC_VOICE = Object.freeze({
  id: 'pocket-synthetic-en-v1',
  sha256: '7a6668e6184eba856b5f324f5388cdf03e9fd76cd9d7b06b27948da98ea8aa70',
  sampleRate: 24_000, sampleCount: 79_352,
  transcript: 'The quiet river flows beside the old bridge.',
});

export const RU_SYNTHETIC_VOICE = Object.freeze({
  id: 'pocket-synthetic-ru-v1',
  sha256: '2c352e8f025569a6de8e28d648aea2390010fd318ff14c77822093efa44271eb',
  sampleRate: 16_000, sampleCount: 61_147,
  transcript: 'Тихий ветер качает деревья. Вдали за рекой зажигаются огни.',
});

export function getBundledVoiceInfo(id: string) {
  if (id === EN_SYNTHETIC_VOICE.id) return EN_SYNTHETIC_VOICE;
  if (id === RU_SYNTHETIC_VOICE.id) return RU_SYNTHETIC_VOICE;
  return undefined;
}
