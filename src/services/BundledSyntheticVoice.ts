import { toByteArray } from 'base64-js';
import * as FileSystem from 'expo-file-system/legacy';
import { TtsError } from '../types/tts';
import { readMonoPcmRate } from '../utils/managedWav';
import { EN_SYNTHETIC_VOICE, getBundledVoiceInfo } from './BundledVoiceCatalog';

/** Read a fresh copy of an allowlisted local clip for one speaker. */
export async function getBundledSyntheticVoice(name: string): Promise<{
  samples: Float32Array; sampleRate: number; transcript: string;
}> {
  const voice = getBundledVoiceInfo(name);
  if (!voice) throw new TtsError('voice_unavailable');
  const size = 44 + voice.sampleCount * 2;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- Load Android resources only when this voice is requested.
    const { Asset } = require('expo-asset') as typeof import('expo-asset');
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- Defer the native digest module until the bundled clip is needed.
    const Crypto = require('expo-crypto') as typeof import('expo-crypto');
    const asset = Asset.fromModule(voice.id === EN_SYNTHETIC_VOICE.id
      ? require('../../assets/tts/pocket-synthetic-en-v1.source.wav')
      : require('../../assets/tts/pocket-synthetic-ru-v1.source.wav'));
    // Expo extracts an Android raw resource to cache. Development builds may use
    // the local Metro server that supplied this bundle. Release builds stay offline.
    const source = asset.localUri ?? asset.uri;
    const local = source.startsWith('file:') || /^[a-zA-Z0-9_]+$/u.test(source);
    if (!local && !(__DEV__ && /^https?:\/\/(?:localhost|127\.0\.0\.1|10\.0\.2\.2)(?::\d+)?\//u.test(source))) {
      throw new TtsError('voice_unavailable');
    }
    const uri = asset.localUri ?? (await asset.downloadAsync()).localUri;
    if (!uri?.startsWith('file:')) throw new TtsError('voice_unavailable');
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists || info.isDirectory || info.size !== size) throw new TtsError('voice_unavailable');
    const bytes = toByteArray(await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64, position: 0, length: size,
    }));
    if (bytes.length !== size || readMonoPcmRate(bytes, size) !== voice.sampleRate) throw new TtsError('voice_unavailable');
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, Uint8Array.from(bytes));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== voice.sha256) throw new TtsError('voice_unavailable');
    const view = new DataView(bytes.buffer, bytes.byteOffset, size);
    const samples = new Float32Array(voice.sampleCount);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(44 + i * 2, true) / 32768;
    return { samples, sampleRate: voice.sampleRate, transcript: voice.transcript };
  } catch {
    throw new TtsError('voice_unavailable');
  }
}
