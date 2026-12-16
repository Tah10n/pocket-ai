import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import * as FileSystem from 'expo-file-system/legacy';
import { Asset } from 'expo-asset';
import { EN_SYNTHETIC_VOICE, getBundledVoiceInfo, RU_SYNTHETIC_VOICE } from '../../src/services/BundledVoiceCatalog';
import { getBundledSyntheticVoice } from '../../src/services/BundledSyntheticVoice';
import { TTS_EXECUTION_PROFILES } from '../../src/services/TtsExecutionProfiles';

jest.mock('../../assets/tts/pocket-synthetic-en-v1.source.wav', () => 23);
jest.mock('../../assets/tts/pocket-synthetic-ru-v1.source.wav', () => 24);
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digest: async (algorithm: string, bytes: Uint8Array) =>
    Uint8Array.from(require('crypto').createHash(algorithm).update(bytes).digest()).buffer,
}));

const localUri = 'file:///app/cache/bundled-voice.wav';
const downloadAsync = jest.fn(async () => ({ localUri }));
const bundled = [
  { voice: EN_SYNTHETIC_VOICE, asset: 23, families: ['neutts', 'qwen3_tts'], rate: 24000, samples: 79_352,
    transcript: 'The quiet river flows beside the old bridge.' },
  { voice: RU_SYNTHETIC_VOICE, asset: 24, families: ['chatterbox'], rate: 16000, samples: 61_147,
    transcript: 'Тихий ветер качает деревья. Вдали за рекой зажигаются огни.' },
];

beforeEach(() => {
  jest.clearAllMocks();
  (Asset.fromModule as jest.Mock).mockReturnValue({ uri: 'assets_tts_synthetic', localUri: null, downloadAsync });
});

function mockClip(bytes: Buffer) {
  (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, isDirectory: false, size: bytes.length });
  (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue(bytes.toString('base64'));
}

it.each(bundled)('decodes a fresh verified clip for $voice.id', async ({ voice, asset, families, rate, samples, transcript }) => {
  const bytes = readFileSync(resolve(__dirname, '../../assets/tts/' + voice.id + '.source.wav'));
  mockClip(bytes);
  expect(getBundledVoiceInfo(voice.id)).toBe(voice);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(voice.sha256);
  expect(TTS_EXECUTION_PROFILES.filter(profile => profile.builtinVoices?.includes(voice.id))
    .map(profile => profile.family).sort()).toEqual(families);
  const clip = await getBundledSyntheticVoice(voice.id);
  expect(Asset.fromModule).toHaveBeenCalledWith(asset);
  expect(downloadAsync).toHaveBeenCalledTimes(1);
  expect(clip.transcript).toBe(transcript);
  expect(clip.sampleRate).toBe(rate);
  expect(clip.samples).toBeInstanceOf(Float32Array);
  expect(clip.samples).toHaveLength(samples);
  expect(clip.samples.every((sample, i) => sample === bytes.readInt16LE(44 + i * 2) / 32768)).toBe(true);
  clip.samples.fill(0);
  expect((await getBundledSyntheticVoice(voice.id)).samples.some(value => value !== 0)).toBe(true);
});

it.each(['jo', 'default', 'dave', 'greta', 'juliette'])('does not substitute a removed voice %s', async name => {
  await expect(getBundledSyntheticVoice(name)).rejects.toMatchObject({ code: 'voice_unavailable' });
  expect(Asset.fromModule).not.toHaveBeenCalled();
});

it.each(bundled)('never contacts a remote asset server for $voice.id', async ({ voice }) => {
  (Asset.fromModule as jest.Mock).mockReturnValue({ uri: 'https://other.example/voice.wav', localUri: null, downloadAsync });
  await expect(getBundledSyntheticVoice(voice.id)).rejects.toMatchObject({ code: 'voice_unavailable' });
  expect(downloadAsync).not.toHaveBeenCalled();
  expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
});

it.each(bundled)('refuses the wrong size, rate or digest for $voice.id', async ({ voice, rate }) => {
  const bytes = readFileSync(resolve(__dirname, '../../assets/tts/' + voice.id + '.source.wav'));
  mockClip(bytes);
  (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({ exists: true, size: bytes.length + 1 });
  await expect(getBundledSyntheticVoice(voice.id)).rejects.toMatchObject({ code: 'voice_unavailable' });
  expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
  const wrongRate = Buffer.from(bytes);
  wrongRate.writeUInt32LE(rate + 1000, 24);
  wrongRate.writeUInt32LE((rate + 1000) * 2, 28);
  (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValueOnce(wrongRate.toString('base64'));
  await expect(getBundledSyntheticVoice(voice.id)).rejects.toMatchObject({ code: 'voice_unavailable' });
  const changed = Buffer.from(bytes);
  changed[50] ^= 1;
  (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValueOnce(changed.toString('base64'));
  await expect(getBundledSyntheticVoice(voice.id)).rejects.toMatchObject({ code: 'voice_unavailable' });
});
