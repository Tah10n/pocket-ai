import * as FileSystem from 'expo-file-system/legacy';
import type { LlmChatMessage } from '../types/chat';
import { MAX_CHAT_AUDIO_ATTACHMENT_BYTES } from '../utils/chatAttachments';
import { resolveConservativeAvailableMemoryBudget } from '../memory/budget';
import { AppError } from './AppError';
import { getFreshMemorySnapshot } from './SystemMetricsService';

// Every occurrence keeps the full decoder, bitmap and processing allowance
// (8 Mi mono F32 samples each) plus 64 MiB of codec workspace.
const DECODER_WORKSPACE_BYTES = 3 * 8 * 1024 * 1024 * 4 + 64 * 1024 * 1024;
// Inline data can be copied through JS, base64 and the native bridge.
export const AUDIO_DECODER_RESERVE_PER_INPUT = DECODER_WORKSPACE_BYTES + 6 * MAX_CHAT_AUDIO_ATTACHMENT_BYTES;
// llama.rn passes only the path to rn-mtmd.hpp for files. mtmd-helper.cpp
// reads one encoded buffer. Keep a second full buffer as headroom, even for
// small recordings, so the estimate never relies on a stale file size.
export const AUDIO_DECODER_FILE_RESERVE_PER_INPUT = DECODER_WORKSPACE_BYTES + 2 * MAX_CHAT_AUDIO_ATTACHMENT_BYTES;

function assertInlineAudioSize(data: string): void {
  const header = /^data:audio\/(?:wav|x-wav|mp3|mpeg);base64,/u.exec(data)?.[0] ?? '';
  const length = data.length - header.length;
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const symbols = length - padding;
  // The last quartet can represent one, two or three bytes. Checking the
  // encoded length alone would admit up to two bytes beyond the native cap.
  if (Math.floor(symbols * 3 / 4) > MAX_CHAT_AUDIO_ATTACHMENT_BYTES) {
    throw new AppError('audio_decoder_size_limit', 'Audio exceeds the decoder input size limit.');
  }
  if (symbols < 2 || symbols % 4 === 1 || (padding > 0 && length % 4 !== 0)
    || /[^A-Za-z0-9+/]/u.test(data.slice(header.length, header.length + symbols))) {
    throw new AppError('chat_attachment_corrupt', 'Audio input is not valid base64.');
  }
}

export async function assertAudioDecoderAdmission(
  messages: readonly LlmChatMessage[], assertCurrent: () => void,
): Promise<void> {
  const inputs = messages.flatMap(message => (message.contentParts ?? [])
    .flatMap(part => part.type === 'input_audio' ? [part.input_audio] : []));
  if (!inputs.length) return;
  let required = 0;
  for (const input of inputs) {
    assertCurrent();
    // Check presence before normalization. An untrimmed URL would take
    // priority in llama.rn, and whitespace must not escape the inline cap.
    const { url, data } = input;
    if (Boolean(url) === Boolean(data)) {
      throw new AppError('chat_attachment_corrupt', 'Audio input requires exactly one source.');
    }
    if (data) {
      assertInlineAudioSize(data);
      required += AUDIO_DECODER_RESERVE_PER_INPUT;
      continue;
    }
    // Expo reads a file URI while llama.rn strips file:// and calls fopen.
    // The adapter decodes %20 for native paths. Reject other escapes so the
    // probe and decoder cannot resolve different files.
    const path = url?.trim().replace(/^file:\/\//u, '');
    if (!path?.startsWith('/') || path.includes('//') || /[\\?#]|%(?!20)/u.test(path)
      || path.includes('\0') || /\/\.{1,2}(?:\/|$)/u.test(path)) {
      throw new AppError('chat_attachment_unsupported_type', 'Audio decoder requires a local file.');
    }
    const info = await FileSystem.getInfoAsync(`file://${path}`);
    assertCurrent();
    if (!info.exists || info.isDirectory || !Number.isSafeInteger(info.size) || info.size <= 0) {
      throw new AppError('chat_attachment_missing', 'Audio file is unavailable.');
    }
    if (info.size > MAX_CHAT_AUDIO_ATTACHMENT_BYTES) {
      throw new AppError('audio_decoder_size_limit', 'Audio exceeds the decoder input size limit.');
    }
    required += AUDIO_DECODER_FILE_RESERVE_PER_INPUT;
  }
  // Android may still be reclaiming file cache immediately after model load.
  // Only wait for a transient MemFree shortfall. Every admission must pass
  // the full strict check on a fresh snapshot, including the process limit.
  for (const delayMs of [0, 250, 250, 500, 500, 500, 500, 500]) {
    if (delayMs) {
      await new Promise<void>(resolve => setTimeout(resolve, delayMs));
      assertCurrent();
    }
    const memory = await getFreshMemorySnapshot(0).catch(() => null);
    assertCurrent();
    if (!memory || memory.lowMemory || memory.pressureLevel === 'critical' || !Number.isSafeInteger(required)) break;
    const available = resolveConservativeAvailableMemoryBudget(memory, { strictFreeCap: true });
    if (available === null) break;
    if (available >= required) return;
    if (inputs.length !== 1 || !inputs[0].url
      || memory.platform !== 'android' || memory.pressureLevel !== 'normal'
      || memory.freeBytes !== available || memory.freeBytes >= required) break;
    const withoutFreeCap = resolveConservativeAvailableMemoryBudget(
      { ...memory, freeBytes: undefined }, { strictFreeCap: true },
    );
    if (withoutFreeCap === null || withoutFreeCap < required) break;
  }
  throw new AppError('audio_decoder_memory_insufficient', 'There is not enough verified free memory to decode audio safely.');
}
