import { Platform } from 'react-native';
import type { LlmChatMessage } from '../types/chat';
import { isPreparedVideoAttachment, isVideoClipPath } from '../utils/chatVideoAttachments';
import { toAttachmentMediaPath } from '../utils/chatImageAttachments';
import { isPreparedVideoInfo, isVideoClipFileName, isVideoMediaPath } from '../utils/videoClip';
import { AppError } from './AppError';
import { assertAudioDecoderAdmission } from './AudioDecoderAdmission';

interface NativeVideo {
  prepareVideo(uri: string, name: string): Promise<unknown>;
  inspectVideo(name: string): Promise<unknown>;
}

function getNative(): NativeVideo | undefined {
  if (Platform.OS !== 'android') return undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const module = require('expo-modules-core').requireOptionalNativeModule('PocketAudioPreparation') as NativeVideo | null;
    return typeof module?.prepareVideo === 'function' && typeof module.inspectVideo === 'function' ? module : undefined;
  } catch {
    return undefined;
  }
}

export function isVideoPreparationAvailable(): boolean {
  return getNative() !== undefined;
}

export async function prepareVideoClip(source: string, name: string): Promise<unknown> {
  const native = getNative();
  if (!native || !isVideoClipFileName(name) || !/^content:\/\/[^/\s]+\//u.test(source)) {
    throw new AppError('chat_attachment_not_ready', 'Video import is unavailable.');
  }
  return native.prepareVideo(source, name);
}

/** Both tokenization and generation must admit the same complete prompt. */
export function assertMediaDecoderAdmission(
  messages: readonly LlmChatMessage[],
  paths: readonly string[],
  occurrences: number,
  assertCurrent: () => void,
): Promise<void> {
  return paths.some(isVideoMediaPath)
    ? assertVideoDecoderAdmission(messages, paths, occurrences, assertCurrent)
    : assertAudioDecoderAdmission(messages, assertCurrent);
}

export async function assertVideoDecoderAdmission(
  messages: readonly LlmChatMessage[],
  paths: readonly string[],
  occurrences: number,
  assertCurrent: () => void,
): Promise<void> {
  assertCurrent();
  const native = getNative();
  const invalid = () => new AppError('chat_attachment_corrupt', 'The private clip could not be verified.');
  if (!native || paths.length !== 1 || occurrences !== 1 || !isVideoClipPath(paths[0])) throw invalid();
  const videos = messages.flatMap(message => (message.attachments ?? []).flatMap(attachment =>
    'kind' in attachment && attachment.kind === 'video' ? [{ message, attachment }] : []));
  if (videos.length !== 1) throw invalid();
  const { message, attachment } = videos[0];
  if (message.role !== 'user' || !isPreparedVideoAttachment(attachment)
    || toAttachmentMediaPath(attachment.localUri) !== paths[0]
    || !message.mediaPaths?.includes(paths[0])
    || messages.some(item => item.contentParts?.some(part =>
      part.type === 'image_url' && isVideoMediaPath(part.image_url.url)))) throw invalid();

  const { video } = attachment;
  let info: unknown;
  try {
    info = await native.inspectVideo(attachment.fileName);
  } catch (error) {
    assertCurrent();
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    if (code === 'ERR_VIDEO_MEMORY') {
      throw new AppError('video_decoder_memory_insufficient', 'Video memory could not be verified.');
    }
    if (code === 'ERR_VIDEO_BUSY') {
      throw new AppError('video_decoder_busy', 'Another video is still processing.');
    }
    throw invalid();
  }
  assertCurrent();
  if (!isPreparedVideoInfo(info) || info.sha256 !== video.sha256 || info.sizeBytes !== attachment.sizeBytes
    || info.durationMs !== video.durationMs || info.frameCount !== video.frameCount
    || info.width !== video.width || info.height !== video.height) throw invalid();

  // Allow for the encoded input, codec buffers, and RGB + float frame data.
  // Decode two to four sampled frames including the endpoints. Reserve eight for headroom.
  const videoReserveBytes = 64 * 1024 * 1024 + 2 * info.sizeBytes + 8 * info.width * info.height * 15;
  return assertAudioDecoderAdmission(messages, assertCurrent, videoReserveBytes);
}
