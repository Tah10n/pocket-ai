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
  if (bytes.length < 44 || size <= 44 || size % 2 !== 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, 44);
  const tag = (offset: number, text: string) => [...text].every((value, index) => view.getUint8(offset + index) === value.charCodeAt(0));
  const rate = view.getUint32(24, true);
  if (!tag(0, 'RIFF') || !tag(8, 'WAVE') || !tag(12, 'fmt ') || !tag(36, 'data')
    || view.getUint32(4, true) !== size - 8 || view.getUint32(16, true) !== 16
    || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1
    || rate < 8_000 || rate > 48_000 || view.getUint32(28, true) !== rate * 2
    || view.getUint16(32, true) !== 2 || view.getUint16(34, true) !== 16
    || view.getUint32(40, true) !== size - 44) return null;
  return rate;
}
