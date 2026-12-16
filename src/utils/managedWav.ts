import * as FileSystem from 'expo-file-system/legacy';
import { getChatAttachmentsDir } from './chatImageAttachments';

export function isPreparedAudioUri(uri: unknown): uri is string {
  const root = FileSystem.cacheDirectory;
  return typeof uri === 'string' && Boolean(root) && uri.startsWith(root + 'audio-preparation/')
    && /^[a-f0-9-]+\.wav$/.test(uri.slice((root + 'audio-preparation/').length));
}

export function isManagedWav(uri: string): boolean {
  const root = getChatAttachmentsDir();
  const inChat = root && uri.startsWith(root) && /^draft-\d+-[a-z0-9]{6}\.wav$/.test(uri.slice(root.length));
  return Boolean(inChat) || isPreparedAudioUri(uri);
}

/** Only the exact PCM16 mono layout written by the preparation module. */
export function readMonoPcmRate(bytes: Uint8Array, size: number): number | null {
  return readMonoPcmLayout(bytes, size)?.rate ?? null;
}

// Imported PCM can use WAVEFORMATEX with a zero-length extension. Do not
// accept that layout in readers that consume samples at a fixed offset of 44.
export function readMonoPcmLayout(bytes: Uint8Array, size: number, allowEmptyExtension = false) {
  if (bytes.length < 44 || !Number.isSafeInteger(size) || size % 2 !== 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 46));
  const fmtSize = view.getUint32(16, true);
  if (fmtSize !== 16 && !(allowEmptyExtension && fmtSize === 18 && view.getUint16(36, true) === 0)) return null;
  const headerSize = 28 + fmtSize;
  if (bytes.length < headerSize || size <= headerSize) return null;
  const tag = (offset: number, text: string) => [...text].every((value, index) => view.getUint8(offset + index) === value.charCodeAt(0));
  const rate = view.getUint32(24, true);
  if (!tag(0, 'RIFF') || !tag(8, 'WAVE') || !tag(12, 'fmt ') || !tag(headerSize - 8, 'data')
    || view.getUint32(4, true) !== size - 8
    || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1
    || rate < 8_000 || rate > 48_000 || view.getUint32(28, true) !== rate * 2
    || view.getUint16(32, true) !== 2 || view.getUint16(34, true) !== 16
    || view.getUint32(headerSize - 4, true) !== size - headerSize) return null;
  return { rate, samples: (size - headerSize) / 2 };
}
