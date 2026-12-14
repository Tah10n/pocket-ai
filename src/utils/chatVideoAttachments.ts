import type { ChatAttachment, ChatMediaAttachmentDraft, ChatVideoAttachmentMetadata } from '../types/attachments';
import type { ChatImageAttachment } from '../types/multimodal';
import {
  getChatAttachmentsDir,
  getChatImageAttachmentMediaPaths,
  normalizeChatAttachmentLocalUri,
  normalizeChatAttachmentMediaPath,
  toAttachmentMediaPath,
} from './chatImageAttachments';
import {
  isPreparedVideoMetadata,
  isVideoClipFileName,
  MAX_CHAT_VIDEO_ATTACHMENT_BYTES,
} from './videoClip';

type VideoAttachment = Extract<ChatAttachment, { kind: 'video' }>;
type PreparedVideo = { video: Required<ChatVideoAttachmentMetadata>; localUri: string; fileName: string };

export function isPreparedVideoAttachment(
  value: ChatAttachment | ChatImageAttachment | ChatMediaAttachmentDraft,
): value is (VideoAttachment | (ChatMediaAttachmentDraft & { kind: 'video' })) & PreparedVideo {
  if (!('kind' in value) || value.kind !== 'video') return false;
  const { fileName, sizeBytes, localUri } = value;
  return ('state' in value ? value.state === 'ready' : value.copyStatus === 'copied')
    && value.pathCategory === 'chat_attachment' && value.source === 'document_picker'
    && value.mimeType === 'video/mp4'
    && typeof fileName === 'string' && isVideoClipFileName(fileName)
    && fileName === value.id + '.clip.mp4'
    && typeof sizeBytes === 'number' && Number.isSafeInteger(sizeBytes)
    && sizeBytes > 0 && sizeBytes <= MAX_CHAT_VIDEO_ATTACHMENT_BYTES
    && typeof localUri === 'string' && normalizeChatAttachmentLocalUri(localUri) === localUri
    && localUri === getChatAttachmentsDir() + fileName
    && isPreparedVideoMetadata(value.video);
}

export function isVideoClipPath(path: string): boolean {
  const fileName = path.slice(path.lastIndexOf('/') + 1);
  return isVideoClipFileName(fileName)
    && normalizeChatAttachmentMediaPath(path) === path
    && path === toAttachmentMediaPath(getChatAttachmentsDir() + fileName);
}

export function getChatVisionAttachmentMediaPaths(
  attachments: readonly (ChatImageAttachment | ChatAttachment)[] | undefined,
): string[] {
  if (!attachments?.some((item) => 'kind' in item && item.kind === 'video')) {
    return getChatImageAttachmentMediaPaths(attachments);
  }
  return attachments.flatMap((item) => {
    if (!isPreparedVideoAttachment(item)) return getChatImageAttachmentMediaPaths([item]);
    const path = toAttachmentMediaPath(item.localUri);
    return path && isVideoClipPath(path) ? [path] : [];
  });
}
