import type { ChatVideoAttachmentMetadata } from '../types/attachments';

// Keep aligned with BoundedVideoClip.kt. The native reader also checks sample
// timestamps, size and stream metadata before the clip reaches llama.rn.
export const MAX_CHAT_VIDEO_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const VIDEO_CLIP_VERSION = 2;

export type PreparedVideoInfo = {
  width: number;
  height: number;
  durationMs: number;
  frameCount: number;
  sha256: string;
  sizeBytes: number;
};

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isVideoStreamInfo(value: unknown): value is Omit<PreparedVideoInfo, 'sizeBytes'> {
  if (typeof value !== 'object' || !value) return false;
  const info = value as Record<string, unknown>;
  return inRange(info.width, 16, 1280) && inRange(info.height, 16, 1280)
    && Math.min(info.width, info.height) <= 720
    && inRange(info.durationMs, 1, 2000) && inRange(info.frameCount, 2, 120)
    && typeof info.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(info.sha256);
}

export function isPreparedVideoInfo(value: unknown): value is PreparedVideoInfo {
  return isVideoStreamInfo(value) && 'sizeBytes' in value && inRange(value.sizeBytes, 1, MAX_CHAT_VIDEO_ATTACHMENT_BYTES);
}

export function isPreparedVideoMetadata(value: unknown): value is Required<ChatVideoAttachmentMetadata> {
  return isVideoStreamInfo(value)
    && 'samplingVersion' in value && value.samplingVersion === VIDEO_CLIP_VERSION
    && 'derivedAttachmentIds' in value && Array.isArray(value.derivedAttachmentIds)
    && value.derivedAttachmentIds.length === 0;
}

export function isVideoClipFileName(name: string): boolean {
  return /^draft-[0-9]{1,16}-[a-z0-9]{6}\.clip\.mp4$/u.test(name);
}

export function isVideoMediaPath(path: string): boolean {
  return /\.(?:mp4|webm|mov|m4v)(?:[?#]|$)/iu.test(path.trim());
}
