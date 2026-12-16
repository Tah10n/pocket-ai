import type { ChatMediaAttachmentDraft } from '../../src/types/attachments';

export const videoClipInfo = {
  width: 320, height: 240, durationMs: 1600, frameCount: 24, sha256: '3'.repeat(64), sizeBytes: 5200,
};

export function copiedVideoDraft(directory = 'test-dir/chat-attachments/'): ChatMediaAttachmentDraft {
  const id = 'draft-111-000000';
  const fileName = id + '.clip.mp4';
  const localUri = directory + fileName;
  const { sizeBytes, ...stream } = videoClipInfo;
  return {
    id, kind: 'video', pickerUri: localUri, localUri, pathCategory: 'chat_attachment',
    fileName, displayName: 'sample.mp4', mimeType: 'video/mp4',
    sizeBytes, source: 'document_picker', createdAt: 111, copyStatus: 'copied',
    video: { ...stream, samplingVersion: 2, derivedAttachmentIds: [] },
  };
}
