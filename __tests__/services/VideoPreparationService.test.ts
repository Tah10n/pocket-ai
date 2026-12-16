import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { ChatAttachmentStorageService, materializeMediaDraftsForMessage } from '../../src/services/ChatAttachmentStorageService';
import { assertVideoDecoderAdmission, isVideoPreparationAvailable } from '../../src/services/VideoPreparationService';
import { AUDIO_DECODER_FILE_RESERVE_PER_INPUT, AUDIO_DECODER_RESERVE_PER_INPUT } from '../../src/services/AudioDecoderAdmission';
import type { LlmChatMessage } from '../../src/types/chat';
import { getFreshMemorySnapshot } from '../../src/services/SystemMetricsService';
import { normalizeLlamaMessages } from '../../src/services/LlamaRuntimeAdapter';
import { normalizePersistedChatAttachment, getSendableDraftMediaAttachments } from '../../src/utils/chatAttachments';
import { getChatVisionAttachmentMediaPaths, isPreparedVideoAttachment } from '../../src/utils/chatVideoAttachments';
import { expandChatMessageForInference } from '../../src/utils/inferenceWindow';
import { buildLlmInferenceMessagesSignature } from '../../src/utils/llmInferenceMessageSignature';
import { copiedVideoDraft, videoClipInfo } from '../fixtures/chatVideoAttachmentFixtures';

jest.mock('../../src/services/SystemMetricsService', () => ({ getFreshMemorySnapshot: jest.fn() }));
jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///files/', getInfoAsync: jest.fn(), deleteAsync: jest.fn(),
  copyAsync: jest.fn(), readDirectoryAsync: jest.fn(),
}));

const { requireOptionalNativeModule: native } = jest.requireMock('expo-modules-core') as { requireOptionalNativeModule: jest.Mock };
const prepareVideo = jest.fn();
const inspectVideo = jest.fn();
const originalPlatform = Platform.OS;
const snapshot = {
  timestampMs: 1, platform: 'android' as const, totalBytes: 8 * 1024 ** 3, availableBytes: 1024 ** 3,
  freeBytes: 1024 ** 3, usedBytes: 1024 ** 3, appUsedBytes: 128 * 1024 ** 2,
  lowMemory: false, pressureLevel: 'normal' as const, thresholdBytes: 0,
};
const asset = { name: 'sample.mp4', uri: 'content://picker/video-id', mimeType: 'video/mp4', size: 6200 };
const draft = copiedVideoDraft('file:///files/chat-attachments/');
const mediaPath = draft.localUri!.slice('file://'.length);
const createStorage = () => new ChatAttachmentStorageService({ now: () => 111, random: () => 0 });
const buildMessage = () => {
  const attachments = materializeMediaDraftsForMessage({ threadId: 't', messageId: 'u', drafts: [draft] });
  return expandChatMessageForInference({
    role: 'user', id: 'u', createdAt: 1, state: 'complete', content: '', attachments,
  })[0];
};

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  native.mockReturnValue({ prepareVideo, inspectVideo });
  prepareVideo.mockResolvedValue(videoClipInfo);
  inspectVideo.mockResolvedValue(videoClipInfo);
  (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, isDirectory: true });
  (FileSystem.readDirectoryAsync as jest.Mock).mockResolvedValue([]);
  (FileSystem.deleteAsync as jest.Mock).mockResolvedValue(undefined);
  jest.mocked(getFreshMemorySnapshot).mockResolvedValue(snapshot);
});

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
});

it('requires both native operations and Android before exposing the picker', () => {
  native.mockReturnValueOnce({ prepareVideo });
  expect(isVideoPreparationAvailable()).toBe(false);
  expect(isVideoPreparationAvailable()).toBe(true);
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  expect(isVideoPreparationAvailable()).toBe(false);
});

it('keeps only the silent private clip through persistence, inference, and llama.rn video_url', async () => {
  const result = await createStorage().copyVideoAssetToDraft(asset);
  expect(result).toEqual(draft);
  expect(prepareVideo).toHaveBeenCalledWith(asset.uri, draft.fileName);
  expect(FileSystem.copyAsync).not.toHaveBeenCalled();
  expect(getSendableDraftMediaAttachments([result])).toEqual([draft]);
  const message = buildMessage();
  const attachment = message.attachments![0];
  expect(normalizePersistedChatAttachment(attachment)).toEqual(attachment);
  expect(JSON.stringify(message)).not.toContain('content://');
  expect(message.mediaPaths).toEqual([mediaPath]);
  await expect(assertVideoDecoderAdmission([message], [mediaPath], 1, jest.fn())).resolves.toBeUndefined();
  expect(inspectVideo).toHaveBeenCalledWith(draft.fileName);
  expect(normalizeLlamaMessages([message])).toEqual([
    { role: 'user', content: [{ type: 'video_url', video_url: { url: mediaPath } }] },
  ]);
  expect(getFreshMemorySnapshot).toHaveBeenCalledWith(0);
});

it.each([
  { uri: 'https://example.org/video.mp4' }, { uri: 'file:///data/secret.mp4' },
  { uri: 'data:video/mp4;base64,AAAA' }, { size: 8 * 1024 ** 2 + 1 }, { mimeType: 'video/quicktime' },
])('rejects invalid provider input before opening it (%#)', async invalid => {
  await expect(createStorage().copyVideoAssetToDraft({ ...asset, ...invalid })).rejects.toThrow();
  expect(prepareVideo).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
});

it.each([
  { width: 1281 }, { width: 721, height: 721 }, { durationMs: 2001 }, { durationMs: 0.9 },
  { frameCount: 121 }, { frameCount: 1 }, { sha256: 'no' }, { sizeBytes: 8 * 1024 ** 2 + 1 },
])('removes invalid native output and never publishes it (%#)', async invalid => {
  prepareVideo.mockResolvedValueOnce({ ...videoClipInfo, ...invalid });
  await expect(createStorage().copyVideoAssetToDraft(asset)).rejects.toThrow();
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(draft.localUri, { idempotent: true });
});

it('keeps files it did not create on collisions and retries an explicitly owned native cleanup failure', async () => {
  prepareVideo.mockRejectedValueOnce({ code: 'ERR_VIDEO_INPUT' }).mockRejectedValueOnce({ code: 'ERR_VIDEO_CLEANUP' });
  const service = createStorage();
  await expect(service.copyVideoAssetToDraft(asset)).rejects.toMatchObject({ code: 'ERR_VIDEO_INPUT' });
  expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
  await expect(service.copyVideoAssetToDraft(asset)).rejects.toMatchObject({ code: 'ERR_VIDEO_CLEANUP' });
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(draft.localUri, { idempotent: true });
});

it('drains active preparation and rolls back late success before a private reset', async () => {
  let started!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  let finish!: () => void;
  prepareVideo.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(videoClipInfo);
    started();
  }));
  const service = createStorage();
  const copy = service.copyVideoAssetToDraft(asset);
  await pending;
  const reset = service.deleteAllAttachmentFilesForPrivateStorageReset();
  const rejected = expect(copy).rejects.toThrow('reset');
  expect(FileSystem.readDirectoryAsync).not.toHaveBeenCalled();
  finish();
  await Promise.all([reset, rejected]);
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(draft.localUri, { idempotent: true });
  expect(FileSystem.readDirectoryAsync).toHaveBeenCalled();
});

it('keeps old, malformed, oversized and out-of-scope clips out of inference', () => {
  const attachment = buildMessage().attachments![0];
  if (!('kind' in attachment) || attachment.kind !== 'video') throw new Error('Expected video');
  for (const invalid of [
    { video: { ...attachment.video, samplingVersion: 1 } }, { video: { ...attachment.video, derivedAttachmentIds: ['a'] } },
    { video: { ...attachment.video, durationMs: 1.5 } }, { sizeBytes: 9 * 1024 ** 2 },
    { localUri: 'file:///files/chat-attachments/nested/' + attachment.fileName },
    { id: 'different' }, { source: 'microphone' as const },
  ]) {
    const restored = normalizePersistedChatAttachment({ ...attachment, ...invalid });
    expect(restored && isPreparedVideoAttachment(restored)).toBeFalsy();
    expect(getChatVisionAttachmentMediaPaths(restored ? [restored] : [])).toEqual([]);
  }
});

it('rechecks the clip identity after history restore and includes it in the exact-count cache key', async () => {
  const message = buildMessage();
  const alternative = { ...draft, video: { ...draft.video!, sha256: '4'.repeat(64) } };
  const changed = { ...message, attachments: materializeMediaDraftsForMessage({
    threadId: 't', messageId: 'u', drafts: [alternative],
  }) };
  expect(buildLlmInferenceMessagesSignature([changed])).not.toEqual(buildLlmInferenceMessagesSignature([message]));
  await expect(assertVideoDecoderAdmission([changed], [mediaPath], 1, jest.fn()))
    .rejects.toMatchObject({ code: 'chat_attachment_corrupt' });
  expect(getFreshMemorySnapshot).not.toHaveBeenCalled();
});

it('refuses mixed inputs, aliases and URL injection before opening a file', async () => {
  const message = buildMessage();
  for (const path of ['https://example.org/clip.mp4', 'file://' + mediaPath, '/files/chat-attachments/foreign.mp4']) {
    expect(() => normalizeLlamaMessages([{ ...message, mediaPaths: [path] }])).toThrow();
  }
  expect(() => normalizeLlamaMessages([{ role: 'user', content: '',
    contentParts: [{ type: 'image_url', image_url: { url: mediaPath } }] }])).toThrow();
  await expect(assertVideoDecoderAdmission([{ ...message, attachments: undefined }], [mediaPath], 1, jest.fn())).rejects.toThrow();
  await expect(assertVideoDecoderAdmission([message], [mediaPath], 2, jest.fn())).rejects.toThrow();
  await expect(assertVideoDecoderAdmission([message], [mediaPath, '/files/chat-attachments/image.jpg'], 2, jest.fn())).rejects.toThrow();
  expect(inspectVideo).not.toHaveBeenCalled();
});

it.each(['audio-first', 'video-first'])('charges each audio occurrence and the clip on one snapshot (%s)', async order => {
  const audio: LlmChatMessage = { role: 'user', content: 'Audio', contentParts: [
    { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///files/voice.wav' } },
    { type: 'input_audio', input_audio: { format: 'mp3', data: 'QUJD' } },
    { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///files/voice.wav' } },
  ] };
  const messages: LlmChatMessage[] = [audio, { role: 'assistant', content: 'Reply' }, buildMessage()];
  if (order === 'video-first') messages.reverse();
  const original = JSON.stringify(messages);
  (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, isDirectory: false, size: 1024 });
  const videoBytes = 64 * 1024 ** 2 + 2 * videoClipInfo.sizeBytes + 8 * videoClipInfo.width * videoClipInfo.height * 15;
  const combined = videoBytes + 2 * AUDIO_DECODER_FILE_RESERVE_PER_INPUT + AUDIO_DECODER_RESERVE_PER_INPUT;
  const memory = jest.mocked(getFreshMemorySnapshot);
  memory.mockResolvedValueOnce({ ...snapshot, processAvailableBytes: combined - 1 })
    .mockResolvedValueOnce({ ...snapshot, processAvailableBytes: combined });
  await expect(assertVideoDecoderAdmission(messages, [mediaPath], 1, jest.fn()))
    .rejects.toMatchObject({ code: 'video_decoder_memory_insufficient' });
  expect(memory).toHaveBeenCalledTimes(1);
  await expect(assertVideoDecoderAdmission(messages, [mediaPath], 1, jest.fn())).resolves.toBeUndefined();
  expect(memory).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(messages)).toBe(original);
});

it.each([
  ['ERR_VIDEO_MEMORY', 'video_decoder_memory_insufficient'],
  ['ERR_VIDEO_BUSY', 'video_decoder_busy'],
])('reports %s while rechecking a clip without calling it corrupt', async (nativeCode, code) => {
  inspectVideo.mockRejectedValueOnce({ code: nativeCode });
  await expect(assertVideoDecoderAdmission([buildMessage()], [mediaPath], 1, jest.fn()))
    .rejects.toMatchObject({ code });
  expect(getFreshMemorySnapshot).not.toHaveBeenCalled();
});

it('preserves cancellation on inspection failure and treats unknown errors as an unverified clip', async () => {
  inspectVideo.mockRejectedValueOnce({ code: 'ERR_VIDEO_MEMORY' }).mockRejectedValueOnce(new Error('unreadable'));
  const current = jest.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('stale'); });
  await expect(assertVideoDecoderAdmission([buildMessage()], [mediaPath], 1, current)).rejects.toThrow('stale');
  await expect(assertVideoDecoderAdmission([buildMessage()], [mediaPath], 1, jest.fn()))
    .rejects.toMatchObject({ code: 'chat_attachment_corrupt' });
  expect(getFreshMemorySnapshot).not.toHaveBeenCalled();
});

it('blocks stale operations and unverified memory before decoding', async () => {
  const message = buildMessage();
  const current = jest.fn().mockImplementationOnce(() => undefined).mockImplementationOnce(() => { throw new Error('stale'); });
  await expect(assertVideoDecoderAdmission([message], [mediaPath], 1, current)).rejects.toThrow('stale');
  expect(getFreshMemorySnapshot).not.toHaveBeenCalled();
  jest.mocked(getFreshMemorySnapshot).mockResolvedValue(null);
  await expect(assertVideoDecoderAdmission([message], [mediaPath], 1, jest.fn()))
    .rejects.toMatchObject({ code: 'video_decoder_memory_insufficient' });
});
