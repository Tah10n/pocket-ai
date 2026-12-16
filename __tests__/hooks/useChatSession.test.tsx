import React, { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as RNFS from 'react-native-fs';
import { useChatSession } from '../../src/hooks/useChatSession';
import { llmEngineService } from '../../src/services/LLMEngineService';
import { enableParallelContext, disableParallelContext } from '../../src/services/LlamaParallelRequests';
import { getGenerationParametersForModel, getSettings } from '../../src/services/SettingsStore';
import { EngineStatus, LifecycleStatus, ModelAccessState } from '../../src/types/models';
import { estimateLlmMessagesTokens, flushPendingChatPersistenceWrites, useChatStore } from '../../src/store/chatStore';
import { Alert, AppState } from 'react-native';
import { router } from 'expo-router';
import { getAppStorage, storage } from '../../src/store/storage';
import {
  CHAT_PERSISTENCE_INDEX_KEY,
  CHAT_PERSISTENCE_PENDING_INDEX_COMMIT_KEY,
  getThreadIdFromChatStreamingProgressArtifactStorageKey,
  getChatThreadStorageKey,
  listChatStreamingProgressStorageKeys,
  readChatStreamingProgressRecord,
} from '../../src/store/chatPersistence';
import {
  buildInferenceMessagesForThread,
  getThreadTruncationState,
  LONG_STREAM_PATCH_INTERVAL_MS,
  resetActiveChatGenerationRuntimeForPrivateStorageReset,
  resetSharedGenerationStateForTests,
  resolveAssistantStreamPatchInterval,
  resolvePresetSnapshot,
  shouldFlushAssistantStreamPatchOnBoundary,
  stopActiveChatGenerationForPrivateStorageBlocked,
} from '../../src/hooks/useChatSession';
import {
  DOCUMENT_ATTACHMENT_MESSAGE_PLACEHOLDER,
  type LlmChatCompletionOptions,
  type ChatMessage,
} from '../../src/types/chat';
import { presetManager } from '../../src/services/PresetManager';
import { AppError } from '../../src/services/AppError';
import * as videoPreparation from '../../src/services/VideoPreparationService';
import { copiedVideoDraft } from '../fixtures/chatVideoAttachmentFixtures';
import { backgroundTaskService } from '../../src/services/BackgroundTaskService';
import { notificationService } from '../../src/services/NotificationService';
import { registry } from '../../src/services/LocalStorageRegistry';
import { PrivateStorageUnavailableError, getPrivateStorageHealthSnapshot, isPrivateStorageWritable } from '../../src/services/storage';
import {
  copiedDraftImageAttachment,
  copiedImageAttachment,
  draftImageAttachment,
  failedDraftImageAttachment,
} from '../fixtures/chatImageAttachmentFixtures';
import type { ChatAttachment, ChatDocumentAttachmentDraft, ChatMediaAttachmentDraft } from '../../src/types/attachments';
import type { AttachmentDraft, MultimodalReadinessState } from '../../src/types/multimodal';
import { buildInferenceWindowWithAccurateTokenCounts } from '../../src/utils/inferenceWindow';
import { performanceMonitor } from '../../src/services/PerformanceMonitor';
import { exactPromptTokenCache } from '../../src/services/ExactPromptTokenCache';
import { clearChatHistory } from '../../src/services/ChatHistoryService';
import { hasActiveChatGenerationWork } from '../../src/services/ChatGenerationService';
import {
  DOCUMENT_TEXT_PROCESSOR_VERSION,
  chatAttachmentProcessorRegistry,
} from '../../src/services/ChatAttachmentProcessorRegistry';
import { chatAttachmentStorageService } from '../../src/services/ChatAttachmentStorageService';
import {
  __setPocketAnydocNativeModuleForTests,
  type PocketAnydocNativeModule,
} from '../../modules/pocket-anydoc';
import i18n from '../../src/i18n';
import {
  armAndroidQaGenerationGate,
  getAndroidQaGenerationEvidenceSnapshot,
  recordAndroidQaPreparedGenerationEvidence,
  resetAndroidQaGenerationEvidenceForTests,
} from '../../src/services/AndroidQaGenerationEvidence';
import { MAX_CHAT_IMAGE_ATTACHMENTS } from '../../src/utils/chatImageAttachments';
import { documentSessionContextCache } from '../../src/services/DocumentSessionContextCache';
import * as documentRetrievalService from '../../src/services/DocumentRetrievalService';
import * as documentRetrievalDocuments from '../../src/services/DocumentRetrievalDocuments';
import { DocumentIndexStore, documentIndexStore, type PrivateDocumentIndex } from '../../src/services/DocumentIndexStore';
import * as documentRetrievalRuntime from '../../src/services/DocumentRetrievalRuntime';
import { VERIFIED_RETRIEVAL_PROFILES } from '../../src/services/DocumentRetrievalProfiles';
import { DOCUMENT_RETRIEVAL_LIMITS, type DocumentIndexIdentity } from '../../src/types/documentRetrieval';
import { getDocumentRetrievalStatus, updateDocumentRetrievalStatus } from '../../src/services/DocumentRetrievalStatus';

function expectNoStreamingProgressArtifacts(threadId: string): void {
  expect(listChatStreamingProgressStorageKeys(storage).filter(
    (key) => getThreadIdFromChatStreamingProgressArtifactStorageKey(key) === threadId,
  )).toEqual([]);
}

// Native-document fixtures change directories at runtime. Export one shared
// facade so Babel namespace imports observe the same private path boundary.
jest.mock('expo-file-system/legacy', () => ({
  __esModule: true,
  createDownloadResumable: jest.fn().mockReturnValue({
    downloadAsync: jest.fn().mockResolvedValue({ status: 200 }),
    pauseAsync: jest.fn().mockResolvedValue({ resumeData: 'resume-data' }),
    savable: jest.fn().mockReturnValue({ resumeData: 'resume-data' }),
  }),
  getInfoAsync: jest.fn().mockResolvedValue({ exists: true, size: 1024 }),
  readAsStringAsync: jest.fn().mockResolvedValue(''),
  readDirectoryAsync: jest.fn().mockResolvedValue([]),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
  copyAsync: jest.fn().mockResolvedValue(undefined),
  moveAsync: jest.fn().mockResolvedValue(undefined),
  getFreeDiskStorageAsync: jest.fn().mockResolvedValue(10 * 1024 * 1024 * 1024),
  getTotalDiskCapacityAsync: jest.fn().mockResolvedValue(100 * 1024 * 1024 * 1024),
  makeDirectoryAsync: jest.fn().mockResolvedValue(undefined),
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  documentDirectory: 'test-dir/',
  cacheDirectory: 'test-cache/',
}));
jest.mock('../../src/services/LLMEngineService', () => ({
  llmEngineService: {
    ensurePersistedCapabilitySnapshot: jest.fn().mockReturnValue(null),
    subscribe: jest.fn(() => () => undefined),
    getState: jest.fn(),
    getPromptContextIdentity: jest.fn(),
    getContextSize: jest.fn(),
    getLastCompletionTelemetry: jest.fn(),
    getEffectiveLoadParameters: jest.fn(),
    beginPromptPreparation: jest.fn(() => jest.fn()),
    beginLocalToolRun: jest.fn(),
    chatCompletion: jest.fn(),
    clearLiveChatSession: jest.fn().mockResolvedValue(undefined),
    countPromptTokens: jest.fn(),
    assertActiveMultimodalReadyForMediaPaths: jest.fn(),
    stopCompletion: jest.fn(),
    cancelActiveContextOperations: jest.fn(),
    interruptActiveCompletion: jest.fn(),
    hasActiveCompletion: jest.fn(),
    hasActiveContextOperation: jest.fn(),
    hasActiveChatBlockingContextOperation: jest.fn(),
    assertContextRecoveryNotRequired: jest.fn(),
  },
}));

jest.mock('../../src/services/SettingsStore', () => ({
  sanitizeGenerationParameters: jest.requireActual('../../src/services/SettingsStore').sanitizeGenerationParameters,
  sanitizeModelLoadParameters: jest.requireActual('../../src/services/SettingsStore').sanitizeModelLoadParameters,
  clearLegacyChatHistory: jest.fn().mockReturnValue(0),
  getSettings: jest.fn(),
  getGenerationParametersForModel: jest.fn(),
}));

jest.mock('../../src/services/PresetManager', () => ({
  presetManager: {
    getPreset: jest.fn().mockReturnValue({
      id: 'preset-1',
      name: 'Helpful Assistant',
      systemPrompt: 'Be concise.',
    }),
  },
}));

jest.mock('../../src/services/storage', () => {
  const actual = jest.requireActual('../../src/services/storage');
  const stores = new Map<string, Map<string, string>>();
  const getStore = (id?: string) => {
    const key = id ?? '__default__';
    const existing = stores.get(key);
    if (existing) {
      return existing;
    }

    const created = new Map<string, string>();
    stores.set(key, created);
    return created;
  };

  return {
    ...actual,
    createStorage: jest.fn((id?: string) => {
      const store = getStore(id);
      return {
        set: jest.fn((key: string, value: string | number | boolean) => {
          store.set(key, String(value));
        }),
        getString: jest.fn((key: string) => store.get(key)),
        getNumber: jest.fn((key: string) => {
          const raw = store.get(key);
          if (raw === undefined) {
            return undefined;
          }

          const parsed = Number(raw);
          return Number.isFinite(parsed) ? parsed : undefined;
        }),
        getBoolean: jest.fn((key: string) => {
          const raw = store.get(key);
          if (raw === 'true') {
            return true;
          }
          if (raw === 'false') {
            return false;
          }
          return undefined;
        }),
        remove: jest.fn((key: string) => {
          store.delete(key);
        }),
        clearAll: jest.fn(() => {
          store.clear();
        }),
        contains: jest.fn((key: string) => store.has(key)),
        getAllKeys: jest.fn(() => Array.from(store.keys())),
      };
    }),
    getPrivateStorageHealthSnapshot: jest.fn(() => ({
      status: 'ready',
      retryable: false,
      requiresExplicitReset: false,
      lastUpdatedAt: 0,
    })),
    isPrivateStorageWritable: jest.fn(() => true),
  };
});

describe('useChatSession', () => {
  let appStateListeners: Array<(state: 'active' | 'background' | 'inactive') => void>;
  type ChatTokenCallback = NonNullable<LlmChatCompletionOptions['onToken']>;

  function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, reject, resolve };
  }

  function expectEngineBusy(action: () => unknown): void {
    let captured: unknown;
    try {
      action();
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(AppError);
    expect(captured).toEqual(expect.objectContaining({ code: 'engine_busy' }));
  }

  function createCopiedDocumentDraft(
    id: string,
    overrides: Partial<ChatDocumentAttachmentDraft> = {},
  ): ChatDocumentAttachmentDraft {
    return {
      id,
      pickerUri: `content://documents/${id}.txt`,
      localUri: `test-dir/chat-attachments/${id}.txt`,
      pathCategory: 'chat_attachment',
      fileName: `${id}.txt`,
      displayName: `${id}.txt`,
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
      ...overrides,
    };
  }

  function createCopiedNativeDocumentDraft(
    id: string,
    overrides: Partial<ChatDocumentAttachmentDraft> = {},
  ): ChatDocumentAttachmentDraft {
    Object.defineProperty(FileSystem, 'documentDirectory', {
      configurable: true,
      value: 'file:///test-dir/',
    });
    return createCopiedDocumentDraft(id, {
      localUri: `file:///test-dir/chat-attachments/${id}.docx`,
      fileName: `${id}.docx`,
      displayName: `${id}.docx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ...overrides,
    });
  }

  function createDocumentAssetNativeModule(
    mediaTypes: readonly string[],
  ): jest.Mocked<PocketAnydocNativeModule> {
    const assets = mediaTypes.map((mediaType, id) => ({
      id,
      mediaType,
      byteLength: 512,
      sha256: id.toString(16).repeat(64),
      width: 32,
      height: 24,
    }));
    const chunkText = assets.map(({ id }) => `[asset:${id} alt="embedded image"]`).join(' ');
    return {
      getCapabilities: jest.fn(async () => ({
        ok: true,
        data: {
          available: true,
          formats: ['docx'],
          maxSourceBytes: 12 * 1024 * 1024,
          maxSelectionChars: 64_000,
          maxSelectionChunks: 64,
          supportsAssets: true,
          supportsCancellation: true,
        },
      })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(async () => ({
        ok: true,
        data: {
          handle: 'asset-warning-handle',
          canonicalFormat: 'docx',
          parserId: 'anydoc',
          parserVersion: '0.1.7',
          exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
          sourceByteCount: 128,
          sourceCharCount: chunkText.length,
          contentSha256: 'd'.repeat(64),
          chunkCount: 1,
          assetCount: assets.length,
          assets,
          warnings: [],
        },
      })),
      selectContext: jest.fn(async () => ({
        ok: true,
        data: {
          chunks: [{
            index: 0,
            text: chunkText,
            kind: 'paragraph',
            assetIds: assets.map(({ id }) => id),
          }],
          selectedCharCount: chunkText.length,
          truncated: false,
          warnings: [],
        },
      })),
      materializeAsset: jest.fn(async ({ assetId }) => {
        const descriptor = assets.find(({ id }) => id === assetId)!;
        return {
          ok: true,
          data: {
            assetId,
            mediaType: descriptor.mediaType,
            byteLength: descriptor.byteLength,
            sha256: descriptor.sha256,
            width: descriptor.width,
            height: descriptor.height,
            localUri: `file:///data/user/0/com.pocket/cache/pocket-anydoc-assets/${assetId.toString(16).padStart(32, '0')}.${descriptor.mediaType === 'image/jpeg' ? 'jpg' : descriptor.mediaType.slice('image/'.length)}`,
          },
        };
      }),
      cancel: jest.fn(async () => ({ ok: true, data: { cancelledCount: 1 } })),
      release: jest.fn(async () => ({ ok: true, data: { releasedCount: 1 } })),
    } as unknown as jest.Mocked<PocketAnydocNativeModule>;
  }

  function createQuerySessionNativeModule(
    handle = 'query-session-handle',
  ): jest.Mocked<PocketAnydocNativeModule> {
    return {
      getCapabilities: jest.fn(async () => ({
        ok: true,
        data: {
          available: true,
          formats: ['docx'],
          maxSourceBytes: 12 * 1024 * 1024,
          maxSelectionChars: 64_000,
          maxSelectionChunks: 64,
          supportsAssets: false,
          supportsCancellation: true,
        },
      })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(async () => ({
        ok: true,
        data: {
          handle,
          canonicalFormat: 'docx',
          parserId: 'anydoc',
          parserVersion: '0.1.7',
          exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
          sourceByteCount: 128,
          sourceCharCount: 256,
          contentSha256: 'c'.repeat(64),
          chunkCount: 8,
          assetCount: 0,
          warnings: [],
        },
      })),
      selectContext: jest.fn(async ({ query }) => {
        const text = `SESSION-QUERY-CONTEXT:${query}`;
        return {
          ok: true,
          data: {
            chunks: [{ index: Math.min(7, query.length % 8), text, kind: 'paragraph' }],
            selectedCharCount: text.length,
            truncated: true,
            warnings: ['context_truncated'],
          },
        };
      }),
      materializeAsset: jest.fn(async () => ({ ok: false, error: { code: 'invalid_request' } })),
      cancel: jest.fn(async () => ({ ok: true, data: { cancelledCount: 0 } })),
      release: jest.fn(async () => ({ ok: true, data: { releasedCount: 1 } })),
    } as unknown as jest.Mocked<PocketAnydocNativeModule>;
  }

  function createSavedThreadForNavigation(): string {
    return useChatStore.getState().createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        topK: 40,
        minP: 0.05,
        repetitionPenalty: 1,
        maxTokens: 1024,
        reasoningEffort: 'auto',
        seed: null,
      },
    });
  }

  function routeInferenceNotificationForTest(threadId: string, date: number): void {
    const service = notificationService as unknown as {
      lifecycleGeneration: number;
      routeNotificationResponse: (response: unknown, generation: number) => void;
    };
    service.routeNotificationResponse(
      {
        actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
        notification: {
          date,
          request: {
            identifier: `pocket-ai:inference:${threadId}`,
            content: {
              data: {
                taskType: 'inference',
                threadId,
              },
            },
          },
        },
      },
      service.lifecycleGeneration,
    );
  }

  function renderHookHarness() {
    let session: ReturnType<typeof useChatSession> | null = null;

    const Harness = () => {
      const value = useChatSession();
      useEffect(() => {
        session = value;
      }, [value]);
      return null;
    };

    render(<Harness />);
    return () => session;
  }

  beforeEach(async () => {
    await documentSessionContextCache.clearAll();
    jest.clearAllMocks();
    Object.defineProperty(FileSystem, 'documentDirectory', {
      configurable: true,
      value: 'test-dir/',
    });
    performanceMonitor.clear();
    performanceMonitor.setEnabled(true);
    exactPromptTokenCache.clear();
    resetAndroidQaGenerationEvidenceForTests();
    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      value: 'active',
    });
    await backgroundTaskService.stopBackgroundTask();
    flushPendingChatPersistenceWrites('background');
    useChatStore.setState({ threads: {}, activeThreadId: null, newThreadRevision: 0 });
    storage.getAllKeys().forEach((key) => storage.remove(key));
    resetSharedGenerationStateForTests();
    __setPocketAnydocNativeModuleForTests(undefined);
    appStateListeners = [];
    (presetManager.getPreset as jest.Mock).mockReset();
    (presetManager.getPreset as jest.Mock).mockReturnValue({
      id: 'preset-1',
      name: 'Helpful Assistant',
      systemPrompt: 'Be concise.',
    });
    (getSettings as jest.Mock).mockReturnValue({
      activeModelId: 'author/model-q4',
      activePresetId: 'preset-1',
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 1024,
    });
    (getGenerationParametersForModel as jest.Mock).mockImplementation((modelId: string | null | undefined) => ({
      temperature: 0.7,
      topP: 0.9,
      topK: 40,
      minP: 0.05,
      repetitionPenalty: 1,
      maxTokens: modelId ? 1024 : 512,
      reasoningEffort: 'auto',
      seed: null,
    }));
    (isPrivateStorageWritable as jest.Mock).mockReturnValue(true);
    (getPrivateStorageHealthSnapshot as jest.Mock).mockReturnValue({
      status: 'ready',
      retryable: false,
      requiresExplicitReset: false,
      lastUpdatedAt: 0,
    });
    registry.saveModels([]);
    (llmEngineService.getState as jest.Mock).mockReturnValue({
      status: EngineStatus.READY,
      activeModelId: 'author/model-q4',
    });
    (llmEngineService.getPromptContextIdentity as jest.Mock).mockReturnValue(
      'context-generation:1\u0001author/model-q4',
    );
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(2048);
    (llmEngineService.getLastCompletionTelemetry as jest.Mock).mockReturnValue(null);
    (llmEngineService.getEffectiveLoadParameters as jest.Mock).mockReturnValue(null);
    (llmEngineService.beginPromptPreparation as jest.Mock).mockImplementation(() => jest.fn());
    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Hello back');
        return { text: 'Hello back' };
      },
    );
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => estimateLlmMessagesTokens(messages as any),
    );
    (llmEngineService.assertActiveMultimodalReadyForMediaPaths as jest.Mock).mockImplementation(
      ({ multimodalReadiness }: { multimodalReadiness?: MultimodalReadinessState }) => multimodalReadiness,
    );
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size: 123_456 });
    (llmEngineService.stopCompletion as jest.Mock).mockResolvedValue(undefined);
    (llmEngineService.cancelActiveContextOperations as jest.Mock).mockResolvedValue('drained');
    (llmEngineService.interruptActiveCompletion as jest.Mock).mockImplementation(
      async () => (llmEngineService.stopCompletion as jest.Mock)(),
    );
    (llmEngineService.hasActiveCompletion as jest.Mock).mockReturnValue(false);
    (llmEngineService.hasActiveContextOperation as jest.Mock).mockReturnValue(false);
    (llmEngineService.hasActiveChatBlockingContextOperation as jest.Mock).mockReturnValue(false);
    (llmEngineService.assertContextRecoveryNotRequired as jest.Mock).mockImplementation(() => undefined);
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type: any, listener: any) => {
      if (type === 'change') {
        appStateListeners.push(listener);
      }

      return {
        remove: jest.fn(),
      } as any;
    });
  });

  function emitAppState(state: 'active' | 'background' | 'inactive') {
    appStateListeners.forEach((listener) => {
      listener(state);
    });
  }

  function readPersistedThreadRecord(threadId: string | null | undefined) {
    expect(threadId).toBeTruthy();
    const rawRecord = storage.getString(getChatThreadStorageKey(threadId ?? ''));
    expect(rawRecord).toBeTruthy();

    return JSON.parse(rawRecord ?? '{}') as {
      thread?: {
        status?: string;
        messages?: Array<Record<string, unknown>>;
      };
    };
  }

  async function prepareTrailingModelSwitchRegeneration(
    getSession: () => ReturnType<typeof useChatSession> | null,
    prompt = 'Original model-switch prompt',
  ) {
    await act(async () => {
      await getSession()?.appendUserMessage(prompt);
    });

    const completedThread = useChatStore.getState().getActiveThread()!;
    const targetUserMessageId = completedThread.messages.find(
      (message) => message.role === 'user',
    )!.id;
    await act(async () => {
      useChatStore.getState().switchThreadModel(completedThread.id, 'author/model-q8');
    });
    (llmEngineService.getState as jest.Mock).mockReturnValue({
      status: EngineStatus.READY,
      activeModelId: 'author/model-q8',
    });
    (llmEngineService.getPromptContextIdentity as jest.Mock).mockReturnValue(
      'context-generation:1\u0001author/model-q8',
    );
    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.activeModelId).toBe('author/model-q8');
    });

    return {
      threadId: completedThread.id,
      targetUserMessageId,
      rawThread: useChatStore.getState().threads[completedThread.id],
      durableRecord: storage.getString(getChatThreadStorageKey(completedThread.id)),
    };
  }

  function saveAuthorModelWithMultimodalReadiness(multimodalReadiness: MultimodalReadinessState) {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Vision test model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        downloadUrl: 'https://example.com/author/model-q4.gguf',
        localPath: 'author-model-q4.gguf',
        fitsInRam: true,
        accessState: ModelAccessState.PUBLIC,
        isGated: false,
        isPrivate: false,
        lifecycleStatus: LifecycleStatus.DOWNLOADED,
        downloadProgress: 1,
        chatModalities: ['text', 'vision'],
        multimodalReadiness,
      },
    ]);
  }

  function buildCopiedAudioDraft(overrides: Partial<ChatMediaAttachmentDraft> = {}): ChatMediaAttachmentDraft {
    return {
      id: 'audio-1',
      kind: 'audio',
      pickerUri: 'content://audio/audio-1.mp3',
      localUri: 'test-dir/chat-attachments/audio-1.mp3',
      pathCategory: 'chat_attachment',
      fileName: 'audio-1.mp3',
      displayName: 'Meeting audio.mp3',
      mimeType: 'audio/mpeg',
      sizeBytes: 4096,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
      audio: {
        format: 'mp3',
      },
      ...overrides,
    };
  }

  function buildPersistedAudioAttachment(overrides: Partial<Extract<ChatAttachment, { kind: 'audio' }>> = {}): Extract<ChatAttachment, { kind: 'audio' }> {
    return {
      id: 'audio-1',
      kind: 'audio',
      state: 'ready',
      threadId: 'thread-audio-history',
      messageId: 'message-audio-history',
      localUri: 'test-dir/chat-attachments/audio-1.mp3',
      pathCategory: 'chat_attachment',
      fileName: 'audio-1.mp3',
      mimeType: 'audio/mpeg',
      sizeBytes: 4096,
      source: 'document_picker',
      createdAt: 1,
      audio: {
        format: 'mp3',
      },
      ...overrides,
    };
  }

  it('resolves adaptive stream patch cadence for short and long rendered buffers', () => {
    expect(resolveAssistantStreamPatchInterval({
      tokensCount: 1,
      visibleCharCount: 12,
      thoughtCharCount: 0,
    })).toBeLessThan(resolveAssistantStreamPatchInterval({
      tokensCount: 20,
      visibleCharCount: 320,
      thoughtCharCount: 0,
    }));
    expect(resolveAssistantStreamPatchInterval({
      tokensCount: 80,
      visibleCharCount: 300,
      thoughtCharCount: 950,
    })).toBe(LONG_STREAM_PATCH_INTERVAL_MS);
    expect(shouldFlushAssistantStreamPatchOnBoundary('Rendered markdown sentence.')).toBe(true);
    expect(shouldFlushAssistantStreamPatchOnBoundary('Rendered markdown fragment')).toBe(false);
  });

  it('creates and persists a thread-backed conversation', async () => {
    const getSession = renderHookHarness();
    const snapshotSpy = jest.spyOn(performanceMonitor, 'snapshot');
    const setGaugeSpy = jest.spyOn(performanceMonitor, 'setGauge');

    try {
      await act(async () => {
        await getSession()?.appendUserMessage('Hello there');
      });

      await waitFor(() => {
        expect(useChatStore.getState().getConversationIndex()).toHaveLength(1);
      });

      const thread = useChatStore.getState().getActiveThread();
      expect(thread?.modelId).toBe('author/model-q4');
      expect(thread?.presetId).toBe('preset-1');
      expect(thread?.presetSnapshot).toEqual({
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      });
      expect(thread?.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
      expect(thread?.messages.at(-1)?.content).toBe('Hello back');
      expect(setGaugeSpy).toHaveBeenCalledWith('chat.tokensPerSec', expect.any(Number));
      expect(snapshotSpy).not.toHaveBeenCalled();
    } finally {
      snapshotSpy.mockRestore();
      setGaugeSpy.mockRestore();
    }
  });

  it('seeds a new conversation from the visible edited preset parameters, without leaking into later chats', async () => {
    const defaults = getGenerationParametersForModel('author/model-q4');
    const preset = { ...defaults, output: { mode: 'json_object' as const }, template: { jinja: true, prefillText: '{' } };
    (presetManager.getPreset as jest.Mock).mockReturnValue({ id: 'preset-1', name: 'Preset', systemPrompt: 'System', generationParameters: preset });
    const edited = { ...preset, output: { mode: 'gbnf' as const, grammar: 'root ::= "yes"' }, template: { jinja: false }, stop: [] };
    const getSession = renderHookHarness();
    await act(async () => { await getSession()?.appendUserMessage('First', { newThreadParameters: {
      modelId: 'author/model-q4', presetId: 'preset-1', revision: useChatStore.getState().newThreadRevision,
      paramsSnapshot: edited,
    } }); });
    const first = useChatStore.getState().getActiveThread()!;
    expect(first.paramsSnapshot).toMatchObject({ output: edited.output, template: edited.template, stop: [] });
    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(expect.objectContaining({ generation: expect.objectContaining({ output: edited.output, template: edited.template }) }));
    await act(async () => { await getSession()?.appendUserMessage('Existing conversation', { newThreadParameters: {
      modelId: 'other/model', presetId: null, revision: -1, paramsSnapshot: defaults,
    } }); });
    expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.output).toEqual(edited.output);
    act(() => { getSession()?.startNewChat(); });
    await act(async () => { await getSession()?.appendUserMessage('Second'); });
    expect(useChatStore.getState().getActiveThread()?.paramsSnapshot).toMatchObject({ output: preset.output, template: preset.template });
    expect(useChatStore.getState().threads[first.id].paramsSnapshot.output).toEqual(edited.output);
  });

  it.each(['model', 'preset', 'revision'] as const)('rejects a stale new-chat %s parameters owner before creating history', async changed => {
    const getSession = renderHookHarness();
    const owner = { modelId: 'author/model-q4', presetId: 'preset-1', revision: useChatStore.getState().newThreadRevision,
      paramsSnapshot: getGenerationParametersForModel('author/model-q4') };
    if (changed === 'model') owner.modelId = 'other/model';
    if (changed === 'preset') owner.presetId = 'other-preset';
    if (changed === 'revision') owner.revision += 1;
    await act(async () => { await expect(getSession()?.appendUserMessage('Do not send', { newThreadParameters: owner }))
      .rejects.toMatchObject({ code: 'action_failed' }); });
    expect(useChatStore.getState().getActiveThread()).toBeNull();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  describe('integrated document retrieval', () => {
    let retrievalSpy: jest.SpyInstance;
    let publishSpy: jest.SpyInstance;
    let loaderSpy: jest.SpyInstance | undefined;
    let contextEpoch: number;
    const identity = () => `context-generation:${contextEpoch}\u0001author/model-q4`;

    beforeEach(() => {
      contextEpoch = 1;
      (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue('Original lexical document context.');
      (llmEngineService.getPromptContextIdentity as jest.Mock).mockImplementation(identity);
      retrievalSpy = jest.spyOn(documentRetrievalService, 'retrieveDocumentCandidates');
      retrievalSpy.mockImplementation(async (...args: Parameters<typeof documentRetrievalService.retrieveDocumentCandidates>) => {
        const [, entries, settings, options] = args;
        options.assertCurrent();
        entries.filter(entry => entry.attachment.threadId === 'pending')
          .forEach(entry => options.assertProvisionalEntryCurrent?.(entry));
        const previousContextIdentity = identity();
        (llmEngineService.getState as jest.Mock).mockReturnValue({ status: EngineStatus.IDLE, activeModelId: null });
        // Selection ownership remains valid while A is temporarily unloaded.
        options.assertCurrent();
        contextEpoch += 1;
        (llmEngineService.getState as jest.Mock).mockReturnValue({ status: EngineStatus.READY, activeModelId: 'author/model-q4' });
        options.onRestored?.({ previousContextIdentity, restoredContextIdentity: identity(), modelId: 'author/model-q4' });
        return {
          candidates: entries.map(entry => ({
            attachmentId: entry.attachment.id,
            chunk: { index: 7, kind: 'paragraph' as const, text: 'SEMANTIC-CONTEXT: the renewal is 2031-04-15.' },
          })),
          actualMode: settings.rerank ? 'hybrid+rerank' as const : 'hybrid' as const,
          preparedIndexes: new Map(entries.filter(entry => entry.attachment.threadId === 'pending')
            .map(entry => [entry.attachment.id, {} as PrivateDocumentIndex])),
        };
      });
      publishSpy = jest.spyOn(documentRetrievalService, 'publishPreparedDocumentIndexes');
      publishSpy.mockImplementation(async (...args: Parameters<typeof documentRetrievalService.publishPreparedDocumentIndexes>) => {
        const [threadId, , indexes, check] = args;
        check();
        const committed = useChatStore.getState().getThread(threadId)!;
        for (const attachmentId of indexes.keys()) {
          expect(committed.messages.some(message => message.role === 'user'
            && message.attachments?.some(attachment => attachment.id === attachmentId))).toBe(true);
        }
        const publishedAttachmentIds = [...indexes.keys()];
        indexes.clear();
        return { publishedAttachmentIds, cacheFailures: [] };
      });
    });

    afterEach(() => {
      retrievalSpy.mockRestore();
      publishSpy.mockRestore();
      loaderSpy?.mockRestore();
      loaderSpy = undefined;
    });

    it('uses a verified restoration receipt before new-chat hybrid inference and publishes after append', async () => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('What is the renewal date?', {
        newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-new')],
      }); });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.documentRetrieval).toEqual({ mode: 'hybrid', rerank: true });
      expect(retrievalSpy).toHaveBeenCalledTimes(1);
      expect(publishSpy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify((llmEngineService.chatCompletion as jest.Mock).mock.calls[0][0].messages)).toContain('SEMANTIC-CONTEXT');
      expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
      expect(thread.messages.at(-1)?.state).toBe('complete');
      act(() => { getSession()?.startNewChat(); });
      await act(async () => { await getSession()?.appendUserMessage('A separate ordinary chat'); });
      expect(useChatStore.getState().getActiveThread()?.documentRetrieval).toBeUndefined();
      expect(retrievalSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves overview selection without native retrieval under an enabled hybrid setting', async () => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Summarize this document', {
        newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-overview')],
      }); });
      expect(retrievalSpy).not.toHaveBeenCalled();
      expect(JSON.stringify((llmEngineService.chatCompletion as jest.Mock).mock.calls[0][0].messages)).toContain('Original lexical');
    });

    it('publishes the actual lexical fallback status after the first hybrid message gains real ownership', async () => {
      const native = retrievalSpy.getMockImplementation()!;
      retrievalSpy.mockImplementation(async (...args: Parameters<typeof documentRetrievalService.retrieveDocumentCandidates>) => {
        await native(...args);
        return { candidates: args[1].flatMap(entry => entry.result.chunks.map(chunk => ({ attachmentId: entry.attachment.id, chunk }))),
          actualMode: 'lexical', fallbackReason: 'native_failed', preparedIndexes: new Map() };
      });
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('What is the renewal date?', {
        newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-first-fallback')],
      }); });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(getDocumentRetrievalStatus(thread.id).lastSearch).toEqual({ actualMode: 'lexical', fallbackReason: 'native_failed' });
      expect(thread.messages.at(-1)?.state).toBe('complete');
      expect(JSON.stringify((llmEngineService.chatCompletion as jest.Mock).mock.calls[0][0].messages)).toContain('Original lexical');
    });

    it('uses common retrieval for follow-up, last-response regeneration and edited document branches', async () => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Read this document', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-existing')],
      }); });
      const originalThread = useChatStore.getState().getActiveThread()!;
      const originalUserId = originalThread.messages.find(message => message.role === 'user')!.id;
      act(() => { useChatStore.getState().updateThreadDocumentRetrieval(originalThread.id, { mode: 'hybrid', rerank: true }); });
      await act(async () => { await getSession()?.appendUserMessage('What is the renewal date?'); });
      let thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.filter(message => message.role === 'user').at(-1)?.contentParts).toBeUndefined();
      expect(thread.messages.filter(message => message.role === 'user').at(-1)?.attachments).toBeUndefined();
      await act(async () => { await getSession()?.regenerateLastResponse(); });
      await act(async () => { await getSession()?.regenerateFromUserMessage(originalUserId, 'Explain the renewal date'); });
      thread = useChatStore.getState().getActiveThread()!;
      expect(retrievalSpy.mock.calls.map(call => call[0])).toEqual([
        'What is the renewal date?', 'What is the renewal date?', 'Explain the renewal date',
      ]);
      expect(thread.messages.at(-1)).toMatchObject({ state: 'complete', content: 'Hello back' });
      expect(JSON.stringify((llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0].messages)).toContain('SEMANTIC-CONTEXT');
      expect(documentSessionContextCache.getStats().entryCount).toBe(1);
    });

    it('does not publish provisional vectors when an empty edited response rolls back the branch', async () => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Read this document', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-rollback')],
      }); });
      const original = useChatStore.getState().getActiveThread()!;
      const originalUser = original.messages.find(message => message.role === 'user')!;
      act(() => { useChatStore.getState().updateThreadDocumentRetrieval(original.id, { mode: 'hybrid', rerank: false }); });
      publishSpy.mockClear();
      (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(async () => ({ text: '' }));
      await act(async () => { await getSession()?.regenerateFromUserMessage(originalUser.id, 'Explain the renewal date'); });
      expect(retrievalSpy).toHaveBeenCalledTimes(1);
      expect(publishSpy).not.toHaveBeenCalled();
      expect(useChatStore.getState().getActiveThread()?.messages.find(message => message.id === originalUser.id)?.contentParts)
        .toEqual(originalUser.contentParts);
      expect(documentSessionContextCache.getStats().entryCount).toBe(1);
    });

    it('retrieves an edited target and earlier documents in one owned sequence', async () => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Read the earlier document', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-edit-earlier')],
      }); });
      await act(async () => { await getSession()?.appendUserMessage('Read the target document', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-edit-target')],
      }); });
      const original = useChatStore.getState().getActiveThread()!;
      const target = original.messages.filter(message => message.role === 'user').at(-1)!;
      act(() => { useChatStore.getState().updateThreadDocumentRetrieval(original.id, { mode: 'hybrid', rerank: true }); });
      retrievalSpy.mockClear();
      await act(async () => { await getSession()?.regenerateFromUserMessage(target.id, 'Compare renewal dates'); });
      expect(retrievalSpy).toHaveBeenCalledTimes(1);
      expect(retrievalSpy.mock.calls[0][1].map((entry: documentRetrievalService.DocumentRetrievalEntry) => entry.attachment.id).sort())
        .toEqual(['hybrid-edit-earlier', 'hybrid-edit-target']);
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.filter(message => message.role === 'user')).toHaveLength(2);
      expect(thread.messages.find(message => message.id === target.id)?.attachments?.map(attachment => attachment.id))
        .toEqual(['hybrid-edit-target']);
      expect(documentSessionContextCache.getStats().entryCount).toBe(2);
    });

    it.each(['previous', 'model', 'missing'] as const)('rejects a %s restoration receipt before native chat or message commit', async mismatch => {
      retrievalSpy.mockImplementation(async (...args: Parameters<typeof documentRetrievalService.retrieveDocumentCandidates>) => {
        const [, entries, , options] = args;
        const previousContextIdentity = identity();
        contextEpoch += 1;
        if (mismatch !== 'missing') options.onRestored?.({
          previousContextIdentity: mismatch === 'previous' ? 'unrelated-context' : previousContextIdentity,
          restoredContextIdentity: identity(), modelId: mismatch === 'model' ? 'other/model' : 'author/model-q4',
        });
        return { candidates: entries.flatMap(entry => entry.result.chunks.map(chunk => ({ attachmentId: entry.attachment.id, chunk }))),
          actualMode: 'hybrid' as const, preparedIndexes: new Map() };
      });
      const getSession = renderHookHarness();
      await act(async () => { await expect(getSession()?.appendUserMessage('What is the renewal date?', {
        newThreadDocumentRetrieval: { mode: 'hybrid', rerank: false },
        documentAttachmentDrafts: [createCopiedDocumentDraft(`receipt-${mismatch}`)],
      })).rejects.toMatchObject({ code: 'engine_not_ready' }); });
      expect(useChatStore.getState().getActiveThread()).toBeNull();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(publishSpy).not.toHaveBeenCalled();
    });

    it('keeps cold owned-document resources until common retrieval and native chat settle', async () => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Read this document', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-cold')],
      }); });
      const thread = useChatStore.getState().getActiveThread()!;
      const cached = await documentSessionContextCache.selectThreadDocuments(thread.id, {
        query: 'renewal', maxChars: 64000, maxChunks: 64,
      });
      await documentSessionContextCache.clearAll();
      const release = jest.fn(async () => undefined);
      loaderSpy = jest.spyOn(documentRetrievalDocuments, 'loadOwnedRetrievalDocuments').mockResolvedValue({
        entries: cached, truncated: false, release,
      });
      act(() => { useChatStore.getState().updateThreadDocumentRetrieval(thread.id, { mode: 'hybrid', rerank: false }); });
      const pending = createDeferred<{ text: string }>();
      (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(() => pending.promise);
      let followup: Promise<void> | undefined;
      await act(async () => { followup = getSession()?.appendUserMessage('What is the renewal date?'); });
      await waitFor(() => expect(retrievalSpy).toHaveBeenCalledTimes(1));
      expect(loaderSpy).toHaveBeenCalledWith(thread.id, ['hybrid-cold'], expect.objectContaining({ signal: expect.anything() }));
      expect(release).not.toHaveBeenCalled();
      await act(async () => { pending.resolve({ text: 'Renewal answer' }); await followup; });
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('preserves semantic candidate order through exact prompt-budget backoff', async () => {
      const retrieveNative = retrievalSpy.getMockImplementation()!;
      retrievalSpy.mockImplementation(async (...args: Parameters<typeof documentRetrievalService.retrieveDocumentCandidates>) => {
        const result = await retrieveNative(...args);
        const attachmentId = args[1][0].attachment.id;
        return { ...result, candidates: [
          { attachmentId, chunk: { index: 7, kind: 'paragraph', text: 'SEMANTIC-PRIORITY: 2031-04-15.' } },
          { attachmentId, chunk: { index: 0, kind: 'paragraph', text: 'LEXICAL-DECOY: renewal renewal renewal renewal.' } },
        ] };
      });
      (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(async ({ messages }) => {
        const text = JSON.stringify(messages);
        return text.includes('SEMANTIC-PRIORITY') && text.includes('LEXICAL-DECOY') ? 1700
          : text.includes('SEMANTIC-PRIORITY') || text.includes('LEXICAL-DECOY') ? 700 : 100;
      });
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('What is the renewal date?', {
        newThreadDocumentRetrieval: { mode: 'hybrid', rerank: false },
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-budget')],
      }); });
      const messages = JSON.stringify((llmEngineService.chatCompletion as jest.Mock).mock.calls[0][0].messages);
      expect(messages).toContain('SEMANTIC-PRIORITY');
      expect(messages).not.toContain('LEXICAL-DECOY');
    });

    it.each(['follow-up', 'regenerate', 'edit'] as const)(
      'allows Stop before retrieval finishes for a %s using existing documents', async action => {
        const getSession = renderHookHarness();
        await act(async () => {
          await getSession()?.appendUserMessage('What is the renewal date?', {
            documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-existing')],
          });
          if (action === 'edit') await getSession()?.appendUserMessage('How much is due?');
        });
        const thread = useChatStore.getState().getActiveThread()!;
        const lastUserId = thread.messages.filter(message => message.role === 'user').at(-1)!.id;
        act(() => { useChatStore.getState().updateThreadDocumentRetrieval(thread.id, { mode: 'hybrid', rerank: true }); });
        const pending = createDeferred<documentRetrievalService.DocumentRetrievalResult>();
        retrievalSpy.mockImplementationOnce(() => pending.promise);
        let operation: Promise<void | boolean> | undefined;
        let stopped: Promise<void> | undefined;
        const cancelled = jest.fn();
        await act(async () => {
          operation = action === 'follow-up'
            ? getSession()?.appendUserMessage('What is the renewal date?', { onPreparationCancelled: cancelled })
            : action === 'regenerate' ? getSession()?.regenerateLastResponse()
              : getSession()?.regenerateFromUserMessage(lastUserId, 'What is the renewal date?');
        });
        try {
          await waitFor(() => expect(retrievalSpy).toHaveBeenCalledTimes(1));
          expect(retrievalSpy.mock.calls[0][3].prepareMissing).toBe(true);
          expect(getSession()?.isGenerating).toBe(false);
          expect(getSession()?.isPreparingDocuments).toBe(true);
          expect(getSession()?.hasPendingDocumentPreparation()).toBe(true);
          await act(async () => { stopped = getSession()?.stopGeneration(); });
          expect(retrievalSpy.mock.calls[0][3].signal.aborted).toBe(true);
          expect(hasActiveChatGenerationWork()).toBe(true);
        } finally {
          await act(async () => {
            pending.resolve({ candidates: [], actualMode: 'hybrid', preparedIndexes: new Map() });
            await operation;
            await stopped;
          });
        }
        expect(useChatStore.getState().getActiveThread()?.messages).toEqual(thread.messages);
        expect(cancelled).toHaveBeenCalledTimes(action === 'follow-up' ? 1 : 0);
        expect(getSession()?.isPreparingDocuments).toBe(false);
        expect(getSession()?.hasPendingDocumentPreparation()).toBe(false);
        expect(hasActiveChatGenerationWork()).toBe(false);
      },
    );

    it('keeps the previous search when a new document is cancelled during exact prompt counting', async () => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('What is the renewal date?', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('existing-status')],
      }); });
      const thread = useChatStore.getState().getActiveThread()!;
      act(() => { useChatStore.getState().updateThreadDocumentRetrieval(thread.id, { mode: 'hybrid', rerank: true }); });
      updateDocumentRetrievalStatus(thread.id, {
        lastSearch: { actualMode: 'lexical', fallbackReason: 'model_unavailable' },
        searchedAttachmentIds: ['existing-status'],
      });
      const previous = getDocumentRetrievalStatus(thread.id);
      const count = createDeferred<number>();
      const counter = llmEngineService.countPromptTokens as jest.Mock;
      counter.mockClear().mockImplementation(() => count.promise);
      let send: Promise<void> | undefined;
      await act(async () => { send = getSession()?.appendUserMessage('When is the fee due?', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('uncommitted-status')],
      }); });
      try {
        await waitFor(() => expect(counter).toHaveBeenCalled());
        expect(retrievalSpy.mock.calls[0][3].deferSearchStatus).toBe(true);
        expect(getDocumentRetrievalStatus(thread.id)).toEqual(previous);
      } finally {
        await act(async () => {
          const stopped = getSession()?.stopGeneration();
          count.resolve(500);
          await send;
          await stopped;
        });
      }
      expect(getDocumentRetrievalStatus(thread.id)).toEqual(previous);
      expect(useChatStore.getState().getActiveThread()?.messages).toEqual(thread.messages);
    });

    it('clears stale search results on mode changes and legacy or overview requests', async () => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('What is the renewal date?', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('status-existing')],
      }); });
      const thread = useChatStore.getState().getActiveThread()!;
      const setHybrid = (enabled: boolean) => act(() => {
        useChatStore.getState().updateThreadDocumentRetrieval(thread.id,
          { mode: enabled ? 'hybrid' : 'lexical', rerank: enabled });
      });
      const setStaleSearch = () => updateDocumentRetrievalStatus(thread.id, {
        lastSearch: { actualMode: 'hybrid', fallbackReason: 'native_failed' },
        cacheFailures: [{ attachmentId: 'status-existing', reason: 'quota_exceeded' }],
        preparation: { phase: 'ready', processed: 4, total: 4 },
      });
      const assertCleared = () => {
        const status = getDocumentRetrievalStatus(thread.id);
        expect(status.lastSearch).toBeUndefined();
        expect(status.cacheFailures ?? []).toEqual([]);
        expect(status.preparation?.phase).toBe('ready');
      };
      setHybrid(true);
      setStaleSearch();
      setHybrid(false);
      assertCleared();
      setStaleSearch();
      await act(async () => { await getSession()?.appendUserMessage('When is the renewal?'); });
      assertCleared();
      setHybrid(true);
      setStaleSearch();
      await act(async () => { await getSession()?.appendUserMessage('summarize the document'); });
      assertCleared();
      expect(retrievalSpy).not.toHaveBeenCalled();
    });

    it('waits for an aborted retrieval to drain without committing a message, vectors or answer', async () => {
      const pending = createDeferred<documentRetrievalService.DocumentRetrievalResult>();
      retrievalSpy.mockImplementation(() => pending.promise);
      const getSession = renderHookHarness();
      let send: Promise<void> | undefined;
      await act(async () => { send = getSession()?.appendUserMessage('What is the renewal date?', {
        newThreadDocumentRetrieval: { mode: 'hybrid', rerank: false },
        documentAttachmentDrafts: [createCopiedDocumentDraft('hybrid-stop')],
      }); });
      await waitFor(() => expect(retrievalSpy).toHaveBeenCalledTimes(1));
      let stopped: Promise<void> | undefined;
      await act(async () => { stopped = getSession()?.stopGeneration(); });
      expect(retrievalSpy.mock.calls[0][3].signal.aborted).toBe(true);
      expect(() => retrievalSpy.mock.calls[0][3].assertSelectionCurrent()).not.toThrow();
      expect(() => retrievalSpy.mock.calls[0][3].assertProvisionalEntryCurrent(retrievalSpy.mock.calls[0][1][0])).not.toThrow();
      expect(() => retrievalSpy.mock.calls[0][3].assertCurrent()).toThrow();
      const previousSettings = getSettings();
      (getSettings as jest.Mock).mockReturnValue({ ...previousSettings, activeModelId: 'other/model' });
      expect(() => retrievalSpy.mock.calls[0][3].assertSelectionCurrent()).toThrow();
      (getSettings as jest.Mock).mockReturnValue(previousSettings);
      expect(hasActiveChatGenerationWork()).toBe(true);
      expect(useChatStore.getState().getActiveThread()).toBeNull();
      await act(async () => {
        pending.resolve({ candidates: [], actualMode: 'hybrid', preparedIndexes: new Map() });
        await send;
        await stopped;
      });
      expect(hasActiveChatGenerationWork()).toBe(false);
      expect(useChatStore.getState().getActiveThread()).toBeNull();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(publishSpy).not.toHaveBeenCalled();
    });
  });

  describe('post-commit document index publication', () => {
    const documentText = 'The renewal is 2031-04-15 and the payment deadline is 2031-04-01.';
    const profile = VERIFIED_RETRIEVAL_PROFILES.find(item => item.role === 'embedding')!;
    let runtimeSpy: jest.SpyInstance;
    let bindingSpy: jest.SpyInstance;
    let retrievalSpy: jest.SpyInstance;
    let publishSpy: jest.SpyInstance;
    let storePublishSpy: jest.SpyInstance;
    let contextEpoch: number;
    let embedding: jest.Mock;
    let rerank: jest.Mock;
    const identity = () => `context-generation:${contextEpoch}\u0001author/model-q4`;

    function makeQueuedContext(role: 'embedding' | 'reranker') {
      const verified = VERIFIED_RETRIEVAL_PROFILES.find(item => item.role === role)!;
      let nextRequestId = 0;
      return {
        model: { nEmbd: verified.dimensions ?? 1024, metadata: { 'tokenizer.ggml.model': verified.ggufTokenizer } },
        tokenize: jest.fn(async (text: string) => ({ tokens: Array.from(text, (_, index) => index + 10) })),
        detokenize: jest.fn(async () => 'native formatted pair'),
        parallel: {
          enable: jest.fn(async () => undefined), configure: jest.fn(async () => undefined), disable: jest.fn(async () => undefined),
          getStatus: jest.fn(async () => ({ n_parallel: 1, active_slots: 0, queued_requests: 0, requests: [] })),
          // Admission returns a handle independently from the native result promise.
          embedding: jest.fn(async (input: string, params: { embd_normalize: number }) => ({
            requestId: ++nextRequestId, promise: Promise.resolve().then(() => embedding(input, params)),
          })),
          rerank: jest.fn(async (query: string, documents: string[], params: object) => ({
            requestId: ++nextRequestId,
            promise: Promise.resolve().then(() => rerank(query, documents, params))
              .then((results: { index: number; score: number }[]) => results.map(item => ({ ...item, document: documents[item.index] }))),
          })),
        },
      };
    }

    async function withQueuedContext<T>(context: ReturnType<typeof makeQueuedContext>, callback: (context: never) => Promise<T>): Promise<T> {
      await enableParallelContext(context as never, { n_parallel: 1, n_batch: 512 });
      try { return await callback(context as never); }
      finally { await disableParallelContext(context as never); }
    }

    function fixtureIndex(): PrivateDocumentIndex {
      const indexIdentity: DocumentIndexIdentity = {
        documentSha256: 'a'.repeat(64), extractionIdentity: 'fixture-owned-v1',
        chunkingVersion: 'document-chunks-v1', preprocessingVersion: 'tokenizer-prose-subchunks-v1',
        modelSha256: profile.modelSha256, modelRevision: profile.modelRevision, modelBytes: profile.modelBytes,
        tokenizerIdentity: 'fixture-tokenizer', pooling: 'mean', normalization: 2,
        queryPrefix: profile.queryPrefix, documentPrefix: profile.documentPrefix,
        dimensions: profile.dimensions!, vectorFormat: 'float32', runtimeIdentity: 'fixture-runtime',
      };
      return { identity: indexIdentity, rows: [{ chunk: { index: 0, text: documentText, kind: 'paragraph' },
        start: 0, end: documentText.length, vector: Array.from({ length: profile.dimensions! }, (_, index) => index === 0 ? 1 : 0) }] };
    }

    function indexScope(threadId: string, attachmentId: string): string {
      return `document-retrieval-v1:${encodeURIComponent(threadId)}:${encodeURIComponent(attachmentId)}:`;
    }

    function readIndexRecords(): Map<string, string | undefined> {
      return new Map(storage.getAllKeys().filter(key => key.startsWith('document-retrieval-v1:'))
        .map(key => [key, storage.getString(key)]));
    }

    async function seedOwnedIndexes(count: number = DOCUMENT_RETRIEVAL_LIMITS.documents) {
      const owners: Array<{ threadId: string; attachmentId: string; index: PrivateDocumentIndex }> = [];
      for (let position = 0; position < count; position++) {
        const threadId = createSavedThreadForNavigation();
        const attachmentId = `published-fixture-${position}`;
        const messageId = `published-fixture-message-${position}`;
        useChatStore.getState().appendMessage(threadId, { id: messageId, role: 'user', content: 'Owned fixture',
          state: 'complete', createdAt: position + 1,
          attachments: [{ id: attachmentId,
            localUri: `test-dir/chat-attachments/${threadId}/${attachmentId}.txt`, pathCategory: 'chat_attachment',
            fileName: `${attachmentId}.txt`, mimeType: 'text/plain', sizeBytes: documentText.length,
            kind: 'document', state: 'ready', threadId, messageId, source: 'document_picker', createdAt: position + 1,
            document: { processorId: 'document-text', processorVersion: DOCUMENT_TEXT_PROCESSOR_VERSION } }] });
        flushPendingChatPersistenceWrites();
        const durableOwner = JSON.parse(storage.getString(getChatThreadStorageKey(threadId))!);
        expect(durableOwner.thread.messages[0].attachments).toEqual(useChatStore.getState().getThread(threadId)!.messages[0].attachments);
        const index = fixtureIndex();
        await documentIndexStore.publish(threadId, attachmentId, index, () => {});
        owners.push({ threadId, attachmentId, index });
      }
      useChatStore.getState().setActiveThread(null);
      storePublishSpy.mockClear();
      return owners;
    }

    async function expectOwnersUnchanged(owners: Awaited<ReturnType<typeof seedOwnedIndexes>>, before: Map<string, string | undefined>) {
      for (const owner of owners) {
        await expect(documentIndexStore.read(owner.threadId, owner.attachmentId, owner.index.identity, () => {})).resolves.toEqual(owner.index);
        await expect(documentIndexStore.read('another-owner', owner.attachmentId, owner.index.identity, () => {})).resolves.toBeNull();
      }
      for (const [key, value] of before) expect(storage.getString(key)).toBe(value);
    }

    beforeEach(() => {
      contextEpoch = 1;
      (RNFS.hash as jest.Mock).mockResolvedValue('a'.repeat(64));
      documentIndexStore.clear();
      (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue(documentText);
      (llmEngineService.getPromptContextIdentity as jest.Mock).mockImplementation(identity);
      embedding = jest.fn(async () => ({ embedding: Array.from({ length: profile.dimensions! }, (_, index) => index === 0 ? 1 : 0) }));
      rerank = jest.fn(async (_query: string, documents: string[]) => documents.map((_document, index) => ({ index, score: index })));
      const contexts = { embedding: makeQueuedContext('embedding'), reranker: makeQueuedContext('reranker') };
      bindingSpy = jest.spyOn(documentRetrievalRuntime, 'resolveRetrievalRuntimeBinding').mockImplementation(role => ({
        modelId: role, fileIdentity: `fixture-${role}`, profile: VERIFIED_RETRIEVAL_PROFILES.find(item => item.role === role)!,
        request: { modelId: role }, isSelectionCurrent: () => true,
      } as ReturnType<typeof documentRetrievalRuntime.resolveRetrievalRuntimeBinding>));
      // Only the native context boundary is replaced. Parsing, retrieval, ranking,
      // source/ownership checks, production publisher and encrypted-record facade are real.
      runtimeSpy = jest.spyOn(documentRetrievalRuntime, 'runDocumentRetrievalRuntime').mockImplementation(async (_bindings, options, operation) => {
        options.assertCurrent();
        const previousContextIdentity = identity();
        (llmEngineService.getState as jest.Mock).mockReturnValue({ status: EngineStatus.IDLE, activeModelId: null });
        const result = await operation({ withContext: async (request, callback) => withQueuedContext(contexts[request.modelId as keyof typeof contexts], callback) }, options.assertCurrent);
        contextEpoch++;
        (llmEngineService.getState as jest.Mock).mockReturnValue({ status: EngineStatus.READY, activeModelId: 'author/model-q4' });
        options.onRestored?.({ previousContextIdentity, restoredContextIdentity: identity(), modelId: 'author/model-q4' });
        return result;
      });
      retrievalSpy = jest.spyOn(documentRetrievalService, 'retrieveDocumentCandidates');
      publishSpy = jest.spyOn(documentRetrievalService, 'publishPreparedDocumentIndexes');
      storePublishSpy = jest.spyOn(documentIndexStore, 'publish');
    });

    afterEach(() => {
      runtimeSpy.mockRestore();
      bindingSpy.mockRestore();
      retrievalSpy.mockRestore();
      publishSpy.mockRestore();
      storePublishSpy.mockRestore();
      documentIndexStore.clear();
    });

    it.each(['new', 'existing'] as const)('completes a %s Hybrid chat after the real fifth-index quota failure', async chatKind => {
      const owners = await seedOwnedIndexes();
      const beforeIndexes = readIndexRecords();
      const fixtureHistory = owners.map(owner => useChatStore.getState().getThread(owner.threadId));
      const getSession = renderHookHarness();
      if (chatKind === 'existing') {
        await act(async () => { await getSession()?.appendUserMessage('Earlier accepted turn'); });
        act(() => { useChatStore.getState().updateThreadDocumentRetrieval(useChatStore.getState().activeThreadId!, { mode: 'hybrid', rerank: true }); });
        (llmEngineService.chatCompletion as jest.Mock).mockClear();
        publishSpy.mockClear();
      }
      const previousMessages = useChatStore.getState().getActiveThread()?.messages ?? [];
      const onUserMessageAppended = jest.fn();
      let failure: unknown;
      await act(async () => {
        try {
          await getSession()?.appendUserMessage('What is the renewal date?', {
            newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
            documentAttachmentDrafts: [createCopiedDocumentDraft('fifth-document')], onUserMessageAppended,
          });
        } catch (error) { failure = error; }
      });
      const thread = useChatStore.getState().getActiveThread()!;
      // This assertion reproduces the lost accepted turn before the production fix.
      expect(failure).toBeUndefined();
      expect(thread.messages).toHaveLength(previousMessages.length + 2);
      expect(thread.messages.slice(0, previousMessages.length)).toEqual(previousMessages);
      expect(thread.messages.at(-1)).toMatchObject({ role: 'assistant', state: 'complete', content: 'Hello back' });
      expect(onUserMessageAppended).toHaveBeenCalledTimes(1);
      expect(onUserMessageAppended).toHaveBeenCalledWith(thread.messages.at(-2));
      expect(thread.messages.at(-2)?.attachments).toEqual([expect.objectContaining({ id: 'fifth-document', threadId: thread.id, kind: 'document', state: 'ready' })]);
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
      expect(retrievalSpy).toHaveBeenCalledTimes(1);
      expect(embedding.mock.calls).toHaveLength(2); // One document and one query, no retry.
      expect(rerank).toHaveBeenCalledTimes(1);
      expect(publishSpy).toHaveBeenCalledTimes(1);
      expect(storePublishSpy).toHaveBeenCalledTimes(1);
      expect(publishSpy.mock.calls[0][2].size).toBe(0);
      expect(getDocumentRetrievalStatus(thread.id)).toMatchObject({ lastSearch: { actualMode: 'hybrid+rerank' },
        cacheFailures: [{ attachmentId: 'fifth-document', reason: 'quota_exceeded' }] });
      expect(readIndexRecords()).toEqual(beforeIndexes);
      await expectOwnersUnchanged(owners, beforeIndexes);
      owners.forEach((owner, index) => expect(useChatStore.getState().getThread(owner.threadId)).toEqual(fixtureHistory[index]));
      expect(hasActiveChatGenerationWork()).toBe(false);
      expectNoStreamingProgressArtifacts(thread.id);
      const restored = new DocumentIndexStore(() => getAppStorage());
      restored.reconcile(new Map([...owners.map(owner => [owner.threadId, new Set([owner.attachmentId])] as const), [thread.id, new Set(['fifth-document'])]]));
      await expect(restored.read(thread.id, 'fifth-document', fixtureIndex().identity, () => {})).resolves.toBeNull();
      expect(readIndexRecords()).toEqual(beforeIndexes);
      await act(async () => { await getSession()?.appendUserMessage('What is the payment deadline?'); });
      const followedUp = useChatStore.getState().getActiveThread()!;
      expect(followedUp.id).toBe(thread.id);
      expect(followedUp.messages).toHaveLength(previousMessages.length + 4);
      expect(followedUp.messages.at(-1)?.state).toBe('complete');
      expect(followedUp.messages.at(-2)?.attachments).toBeUndefined();
      expect(followedUp.messages[previousMessages.length].attachments).toEqual(thread.messages.at(-2)?.attachments);
      expect(embedding).toHaveBeenCalledTimes(4);
      expect(rerank).toHaveBeenCalledTimes(2);
      expect(getDocumentRetrievalStatus(thread.id)).toMatchObject({ lastSearch: { actualMode: 'hybrid+rerank' },
        cacheFailures: [{ attachmentId: 'fifth-document', reason: 'quota_exceeded' }] });
      expect(readIndexRecords()).toEqual(beforeIndexes);
      act(() => { getSession()?.startNewChat(); });
      await act(async () => { await getSession()?.appendUserMessage('Next ordinary request'); });
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.state).toBe('complete');
      expect(hasActiveChatGenerationWork()).toBe(false);
    });

    it('retains a successful first publication when a second new document hits the global quota', async () => {
      const owners = await seedOwnedIndexes(3);
      const beforeIndexes = readIndexRecords();
      const getSession = renderHookHarness();
      const onUserMessageAppended = jest.fn();
      await act(async () => { await getSession()?.appendUserMessage('Compare renewal dates', {
        newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
        documentAttachmentDrafts: [createCopiedDocumentDraft('partial-first'), createCopiedDocumentDraft('partial-second')],
        onUserMessageAppended,
      }); });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.map(message => message.role)).toEqual(['user', 'assistant']);
      expect(thread.messages[0].attachments?.map(attachment => attachment.id)).toEqual(['partial-first', 'partial-second']);
      expect(thread.messages.at(-1)).toMatchObject({ state: 'complete', content: 'Hello back' });
      expect(onUserMessageAppended).toHaveBeenCalledTimes(1);
      expect(embedding).toHaveBeenCalledTimes(3);
      expect(rerank).toHaveBeenCalledTimes(1);
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
      expect(publishSpy).toHaveBeenCalledTimes(1);
      expect(storePublishSpy).toHaveBeenCalledTimes(2);
      expect(publishSpy.mock.calls[0][2].size).toBe(0);
      expect(getDocumentRetrievalStatus(thread.id)).toMatchObject({ lastSearch: { actualMode: 'hybrid+rerank' },
        cacheFailures: [{ attachmentId: 'partial-second', reason: 'quota_exceeded' }] });
      const readyKey = `${indexScope(thread.id, 'partial-first')}ready`;
      const publishedIdentity = JSON.parse(storage.getString(readyKey)!).identity as DocumentIndexIdentity;
      await expect(documentIndexStore.read(thread.id, 'partial-first', publishedIdentity, () => {})).resolves.not.toBeNull();
      expect(storage.getAllKeys().some(key => key.startsWith(indexScope(thread.id, 'partial-second')))).toBe(false);
      await expectOwnersUnchanged(owners, beforeIndexes);
      const ownersAfterCommit = new Map([...owners.map(owner => [owner.threadId, new Set([owner.attachmentId])] as const),
        [thread.id, new Set(['partial-first', 'partial-second'])]]);
      const restarted = new DocumentIndexStore(() => getAppStorage());
      restarted.reconcile(ownersAfterCommit);
      await expect(restarted.read(thread.id, 'partial-first', publishedIdentity, () => {})).resolves.not.toBeNull();
      await expect(restarted.read(thread.id, 'partial-second', publishedIdentity, () => {})).resolves.toBeNull();
      expect(storage.getAllKeys().filter(key => key.startsWith('document-retrieval-v1:') && key.endsWith(':ready'))).toHaveLength(4);
      expect(documentSessionContextCache.getStats().entryCount).toBe(2);
      expect(hasActiveChatGenerationWork()).toBe(false);
    });

    it.each(['Stop', 'chat switch', 'model selection', 'permissions', 'private reset'] as const)('prevents stale completion after %s during actual publication and admits the next request', async action => {
      const owners = await seedOwnedIndexes(1);
      const beforeIndexes = readIndexRecords();
      const unrelatedThread = createSavedThreadForNavigation();
      useChatStore.getState().setActiveThread(null);
      const publication = createDeferred<void>();
      const realPublish = DocumentIndexStore.prototype.publish.bind(documentIndexStore);
      storePublishSpy.mockImplementationOnce(async (...args: Parameters<typeof documentIndexStore.publish>) => {
        await publication.promise;
        return realPublish(...args);
      });
      const getSession = renderHookHarness();
      const onUserMessageAppended = jest.fn();
      let send: Promise<void> | undefined;
      let sendFailure: unknown;
      let stop: Promise<void> | undefined;
      await act(async () => {
        send = getSession()?.appendUserMessage('What is the renewal date?', {
          newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
          documentAttachmentDrafts: [createCopiedDocumentDraft(`interrupted-${action.replace(/ /gu, '-')}`)], onUserMessageAppended,
        }).catch(error => { sendFailure = error; });
      });
      await waitFor(() => expect(storePublishSpy).toHaveBeenCalledTimes(1));
      const acceptedThread = useChatStore.getState().getActiveThread()!;
      expect(acceptedThread.messages).toHaveLength(1);
      expect(acceptedThread.messages[0].role).toBe('user');
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(hasActiveChatGenerationWork()).toBe(true);
      try {
        await act(async () => {
          if (action === 'Stop') stop = getSession()?.stopGeneration();
          if (action === 'chat switch') useChatStore.getState().setActiveThread(unrelatedThread);
          if (action === 'model selection') useChatStore.getState().switchThreadModel(acceptedThread.id, 'author/model-q8');
          if (action === 'permissions') useChatStore.getState().updateThreadToolSettings(acceptedThread.id, { enabled: true, allowedTools: ['calculate'], toolChoice: 'auto' });
          if (action === 'private reset') {
            (isPrivateStorageWritable as jest.Mock).mockReturnValue(false);
            (getPrivateStorageHealthSnapshot as jest.Mock).mockReturnValue({ status: 'blocked', retryable: false,
              requiresExplicitReset: true, lastUpdatedAt: 2 });
            resetActiveChatGenerationRuntimeForPrivateStorageReset();
            documentIndexStore.clear();
          }
          publication.resolve();
          await send;
          await stop;
        });
        expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
        expect(useChatStore.getState().getThread(acceptedThread.id)?.messages.filter(message => message.role === 'assistant')).toEqual([]);
        expect(onUserMessageAppended).toHaveBeenCalledTimes(1);
        expect(publishSpy.mock.calls[0][2].size).toBe(0);
        expect(storage.getAllKeys().some(key => key.startsWith(indexScope(acceptedThread.id, `interrupted-${action.replace(/ /gu, '-')}`)))).toBe(false);
        expect(hasActiveChatGenerationWork()).toBe(false);
        if (action === 'chat switch') expect(sendFailure).toBeDefined();
        if (action !== 'private reset') await expectOwnersUnchanged(owners, beforeIndexes);
      } finally {
        (isPrivateStorageWritable as jest.Mock).mockReturnValue(true);
        (getPrivateStorageHealthSnapshot as jest.Mock).mockReturnValue({ status: 'ready', retryable: false,
          requiresExplicitReset: false, lastUpdatedAt: 3 });
        publication.resolve();
        await send;
        await stop;
      }
      act(() => { getSession()?.startNewChat(); });
      await act(async () => { await getSession()?.appendUserMessage('Next ordinary request'); });
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.state).toBe('complete');
      expect(hasActiveChatGenerationWork()).toBe(false);
    });

    it('preserves message-owned source and materialized images when publication is unsaved', async () => {
      const owners = await seedOwnedIndexes();
      const beforeIndexes = readIndexRecords();
      const draft = createCopiedDocumentDraft('unsaved-image-document');
      (llmEngineService.getContextSize as jest.Mock).mockReturnValue(8192);
      const originalProcess = chatAttachmentProcessorRegistry.processDocumentTextAttachment.bind(chatAttachmentProcessorRegistry);
      let sourceReleaseSpy: jest.SpyInstance | undefined;
      // Keep real text extraction and indexing. The native asset lease alone is
      // supplied at its platform boundary, like the native embedding context.
      const processSpy = jest.spyOn(chatAttachmentProcessorRegistry, 'processDocumentTextAttachment').mockImplementation(async (...args) => {
        const result = await originalProcess(...args);
        const source = result.sessionContextSource!;
        sourceReleaseSpy = jest.spyOn(source, 'release');
        const enumerate = source.enumerateChunks!.bind(source);
        source.enumerateChunks = async options => {
          const page = await enumerate(options);
          return { ...page, chunks: page.chunks.map(chunk => ({ ...chunk, assetIds: [0] })) };
        };
        const assetSource = Object.assign(source, {
          assets: [{ id: 0, mediaType: 'image/png', byteLength: 512, sha256: 'd'.repeat(64), width: 32, height: 24 }],
          materializeAsset: jest.fn(async () => ({ assetId: 0, id: 0, mediaType: 'image/png', byteLength: 512,
            sha256: 'd'.repeat(64), width: 32, height: 24,
            localUri: 'file:///data/user/0/com.pocket/cache/pocket-anydoc-assets/00000000000000000000000000000000.png' })),
        });
        args[1]?.onNativeAssetLeaseCreated?.(assetSource);
        return { ...result, assetCount: 1, assets: assetSource.assets, chunks: result.chunks.map(chunk => ({ ...chunk, assetIds: [0] })), nativeAssetLease: assetSource };
      });
      const copySpy = jest.spyOn(chatAttachmentStorageService, 'copyImageAssetToDraft').mockResolvedValue({
        ...copiedDraftImageAttachment, id: 'unsaved-owned-image', localUri: 'test-dir/chat-attachments/unsaved-owned-image.png',
        previewUri: 'test-dir/chat-attachments/unsaved-owned-image.png', fileName: 'unsaved-owned-image.png', mediaType: 'image/png',
      });
      const discardSpy = jest.spyOn(chatAttachmentStorageService, 'discardDrafts');
      const discardOneSpy = jest.spyOn(chatAttachmentStorageService, 'discardDraft');
      const getSession = renderHookHarness();
      const onUserMessageAppended = jest.fn();
      try {
        await act(async () => { await getSession()?.appendUserMessage('What is the date in the embedded image?', {
          newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
          documentAttachmentDrafts: [draft], attachmentDrafts: [copiedDraftImageAttachment],
          multimodalReadiness: { modelId: 'author/model-q4', status: 'ready', support: ['vision'], checkedAt: 1 },
          onUserMessageAppended,
        }); });
        const thread = useChatStore.getState().getActiveThread()!;
        expect(thread.messages).toHaveLength(2);
        const attachments = thread.messages[0].attachments!;
        expect(attachments.map(attachment => attachment.id).sort()).toEqual(['draft-image-1', 'unsaved-image-document', 'unsaved-owned-image']);
        expect(attachments.every(attachment => attachment.threadId === thread.id && attachment.messageId === thread.messages[0].id)).toBe(true);
        expect(attachments.find(attachment => attachment.id === 'unsaved-owned-image')).toMatchObject({
          source: 'derived_processor', derivedFromAttachmentId: draft.id, derivedFromAssetId: 0,
        });
        expect(copySpy).toHaveBeenCalledTimes(1);
        expect(discardSpy.mock.calls.flatMap(([drafts]) => drafts).map(item => item.id)).not.toContain('unsaved-owned-image');
        expect(discardOneSpy.mock.calls.map(([item]) => item.id)).not.toContain('unsaved-owned-image');
        expect(sourceReleaseSpy).not.toHaveBeenCalled();
        expect(documentSessionContextCache.getStats().entryCount).toBe(1);
        expect(onUserMessageAppended).toHaveBeenCalledTimes(1);
        expect(thread.messages.at(-1)?.state).toBe('complete');
        const durableAttachments = readPersistedThreadRecord(thread.id).thread?.messages?.[0].attachments as Array<Record<string, unknown>>;
        expect(durableAttachments.map(attachment => attachment.id)).toEqual(attachments.map(attachment => attachment.id));
        attachments.forEach(attachment => {
          expect(durableAttachments.find(item => item.id === attachment.id)).toMatchObject({
            id: attachment.id, localUri: attachment.localUri, threadId: thread.id,
            messageId: thread.messages[0].id, pathCategory: 'chat_attachment', source: attachment.source,
          });
        });
        expect(durableAttachments.find(attachment => attachment.id === 'unsaved-owned-image')).toMatchObject({
          kind: 'image', state: 'ready', source: 'derived_processor', mimeType: 'image/png',
          sizeBytes: copiedDraftImageAttachment.size, image: { width: copiedDraftImageAttachment.width, height: copiedDraftImageAttachment.height },
          derivedFromAttachmentId: draft.id, derivedFromAssetId: 0,
        });
        expect(durableAttachments.find(attachment => attachment.id === 'draft-image-1')).toEqual(attachments.find(attachment => attachment.id === 'draft-image-1'));
        expect(durableAttachments.find(attachment => attachment.id === draft.id)).toEqual(attachments.find(attachment => attachment.id === draft.id));
        expect(getDocumentRetrievalStatus(thread.id)).toMatchObject({ lastSearch: { actualMode: 'hybrid+rerank' },
          cacheFailures: [{ attachmentId: draft.id!, reason: 'quota_exceeded' }] });
        await expectOwnersUnchanged(owners, beforeIndexes);
      } finally {
        processSpy.mockRestore(); copySpy.mockRestore(); discardSpy.mockRestore(); discardOneSpy.mockRestore(); sourceReleaseSpy?.mockRestore();
      }
    });
    it('keeps a committed edited branch and cleans its removed tail after a post-commit cache write failure', async () => {
      const owners = await seedOwnedIndexes(1);
      const beforeIndexes = readIndexRecords();
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Read target document', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('edited-unsaved-target')],
      }); });
      await act(async () => { await getSession()?.appendUserMessage('Read tail document', {
        documentAttachmentDrafts: [createCopiedDocumentDraft('edited-removed-tail')],
      }); });
      const original = useChatStore.getState().getActiveThread()!;
      const target = original.messages[0];
      await documentIndexStore.publish(original.id, 'edited-removed-tail', fixtureIndex(), () => {});
      expect(documentSessionContextCache.getStats().entryCount).toBe(2);
      act(() => { useChatStore.getState().updateThreadDocumentRetrieval(original.id, { mode: 'hybrid', rerank: true }); });
      const appStorage = getAppStorage();
      const originalSet = appStorage.set;
      appStorage.set = jest.fn((key, value) => {
        if (key.startsWith(indexScope(original.id, 'edited-unsaved-target'))) throw new Error('fixture branch cache write failed');
        originalSet(key, value);
      });
      const retainSpy = jest.spyOn(documentSessionContextCache, 'retainThreadAttachments');
      (llmEngineService.chatCompletion as jest.Mock).mockClear();
      (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(async ({ onToken }) => {
        onToken?.('Committed edited reply'); return { text: 'Committed edited reply' };
      });
      let committed: boolean | undefined;
      try {
        await act(async () => { committed = await getSession()?.regenerateFromUserMessage(target.id, 'What is the renewal date?'); });
        const thread = useChatStore.getState().getActiveThread()!;
        expect(committed).toBe(true);
        expect(thread.messages.map(message => message.role)).toEqual(['user', 'assistant']);
        expect(thread.messages[0]).toMatchObject({ id: target.id, content: 'What is the renewal date?' });
        expect(thread.messages[0].attachments?.map(attachment => attachment.id)).toEqual(['edited-unsaved-target']);
        expect(thread.messages[1]).toMatchObject({ state: 'complete', content: 'Committed edited reply' });
        expect(readPersistedThreadRecord(thread.id).thread?.messages?.map(message => message.role)).toEqual(['user', 'assistant']);
        expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)?.content).toBe('Committed edited reply');
        expect(embedding).toHaveBeenCalledTimes(2);
        expect(rerank).toHaveBeenCalledTimes(1);
        expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
        expect(retainSpy).toHaveBeenCalledWith(thread.id, new Set(['edited-unsaved-target']));
        expect(documentSessionContextCache.getStats().entryCount).toBe(1);
        expect(storage.getAllKeys().some(key => key.startsWith(indexScope(thread.id, 'edited-removed-tail')))).toBe(false);
        expect(storage.getAllKeys().some(key => key.startsWith(indexScope(thread.id, 'edited-unsaved-target')))).toBe(false);
        expect(getDocumentRetrievalStatus(thread.id)).toMatchObject({ lastSearch: { actualMode: 'hybrid+rerank' },
          cacheFailures: [{ attachmentId: 'edited-unsaved-target', reason: 'cache_write_failed' }] });
        await expectOwnersUnchanged(owners, beforeIndexes);
        expect(hasActiveChatGenerationWork()).toBe(false);
        await act(async () => { await getSession()?.appendUserMessage('Next ordinary request'); });
        expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.state).toBe('complete');
      } finally { appStorage.set = originalSet; retainSpy.mockRestore(); }
    });

    it.each(['changed', 'deleted'] as const)('rejects a %s source during publication before a quota failure can be classified as safe', async sourceChange => {
      await seedOwnedIndexes();
      const hash = createDeferred<string>();
      const attachmentId = `publication-source-${sourceChange}`;
      let publicationHashStarted = false;
      const hashSpy = jest.spyOn(RNFS, 'hash').mockImplementation(async path => {
        const committed = Object.values(useChatStore.getState().threads).some(thread => thread.messages.some(message => message.attachments?.some(attachment => attachment.id === attachmentId)));
        if (path.includes(attachmentId) && committed) {
          publicationHashStarted = true;
          return hash.promise;
        }
        return 'a'.repeat(64);
      });
      const getSession = renderHookHarness();
      let send: Promise<void> | undefined;
      let failure: unknown;
      await act(async () => {
        send = getSession()?.appendUserMessage('What is the renewal date?', {
          newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true }, documentAttachmentDrafts: [createCopiedDocumentDraft(attachmentId)],
        }).catch(error => { failure = error; });
      });
      await waitFor(() => expect(publicationHashStarted).toBe(true));
      try {
        await act(async () => {
          if (sourceChange === 'changed') hash.resolve('b'.repeat(64)); else hash.reject(new Error('fixture source deleted'));
          await send;
        });
        expect(failure).toBeDefined();
        if (sourceChange === 'changed') expect(failure).toMatchObject({ code: 'ownership_changed' });
        expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
        expect(useChatStore.getState().getActiveThread()?.messages).toHaveLength(1);
        expect(getDocumentRetrievalStatus(useChatStore.getState().activeThreadId!).cacheFailures).toBeUndefined();
        expect(publishSpy.mock.calls[0][2].size).toBe(0);
        expect(hasActiveChatGenerationWork()).toBe(false);
      } finally { hash.resolve('a'.repeat(64)); await send; hashSpy.mockRestore(); }
    });

    it('requires confirmed restoration of A before a cache failure can continue generation', async () => {
      await seedOwnedIndexes();
      runtimeSpy.mockImplementationOnce(async (_bindings, options, operation) => {
        const context = makeQueuedContext('embedding');
        const result = await operation({ withContext: async (_request: unknown, callback: (context: never) => Promise<unknown>) => withQueuedContext(context, callback) }, options.assertCurrent);
        contextEpoch++;
        return result;
      });
      const getSession = renderHookHarness();
      await act(async () => { await expect(getSession()?.appendUserMessage('What is the renewal date?', {
        newThreadDocumentRetrieval: { mode: 'hybrid', rerank: false }, documentAttachmentDrafts: [createCopiedDocumentDraft('unrestored-document')],
      })).rejects.toMatchObject({ code: 'engine_not_ready' }); });
      expect(useChatStore.getState().getActiveThread()).toBeNull();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(publishSpy).not.toHaveBeenCalled();
      expect(hasActiveChatGenerationWork()).toBe(false);
    });
    it('does not classify a private storage access failure as an ordinary cache write failure', async () => {
      const getSession = renderHookHarness();
      const appStorage = getAppStorage();
      const originalSet = appStorage.set;
      appStorage.set = jest.fn((key, value) => {
        if (key.startsWith('document-retrieval-v1:')) {
          throw new PrivateStorageUnavailableError('secure_key_unavailable', { status: 'blocked', retryable: false,
            requiresExplicitReset: true, lastUpdatedAt: 2 });
        }
        originalSet(key, value);
      });
      let failure: unknown;
      try {
        await act(async () => { try {
          await getSession()?.appendUserMessage('What is the renewal date?', {
            newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
            documentAttachmentDrafts: [createCopiedDocumentDraft('private-blocked-document')],
          });
        } catch (error) { failure = error; } });
        expect(failure).toBeInstanceOf(PrivateStorageUnavailableError);
        expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
        expect(useChatStore.getState().getActiveThread()?.messages.filter(message => message.role === 'assistant')).toEqual([]);
        expect(getDocumentRetrievalStatus(useChatStore.getState().activeThreadId!).cacheFailures).toBeUndefined();
        expect(storage.getAllKeys().some(key => key.startsWith('document-retrieval-v1:'))).toBe(false);
        expect(hasActiveChatGenerationWork()).toBe(false);
      } finally { appStorage.set = originalSet; }
    });
    it.each(['shard', 'ready'] as const)('completes Hybrid inference after a real %s write failure without publishing incomplete ready data', async writeKind => {
      const owners = await seedOwnedIndexes(1);
      const beforeIndexes = readIndexRecords();
      const appStorage = getAppStorage();
      const originalSet = appStorage.set;
      appStorage.set = jest.fn((key, value) => {
        if (key.startsWith('document-retrieval-v1:') && key.includes(':write-failed-document:') && (key.endsWith(':ready') === (writeKind === 'ready'))) {
          throw new Error(`fixture ${writeKind} write failure`);
        }
        originalSet(key, value);
      });
      const getSession = renderHookHarness();
      const onUserMessageAppended = jest.fn();
      let failure: unknown;
      try {
        await act(async () => { try {
          await getSession()?.appendUserMessage('What is the renewal date?', {
            newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
            documentAttachmentDrafts: [createCopiedDocumentDraft('write-failed-document')], onUserMessageAppended,
          });
        } catch (error) { failure = error; } });
        const thread = useChatStore.getState().getActiveThread()!;
        expect(failure).toBeUndefined();
        expect(thread.messages.map(message => message.role)).toEqual(['user', 'assistant']);
        expect(thread.messages.at(-1)).toMatchObject({ state: 'complete', content: 'Hello back' });
        expect(onUserMessageAppended).toHaveBeenCalledTimes(1);
        expect(embedding).toHaveBeenCalledTimes(2);
        expect(rerank).toHaveBeenCalledTimes(1);
        expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
        expect(getDocumentRetrievalStatus(thread.id)).toMatchObject({ lastSearch: { actualMode: 'hybrid+rerank' },
          cacheFailures: [{ attachmentId: 'write-failed-document', reason: 'cache_write_failed' }] });
        expect(storage.getAllKeys().some(key => key.startsWith(indexScope(thread.id, 'write-failed-document')))).toBe(false);
        const restored = new DocumentIndexStore(() => getAppStorage());
        restored.reconcile();
        expect(readIndexRecords()).toEqual(beforeIndexes);
        await expectOwnersUnchanged(owners, beforeIndexes);
        expect(hasActiveChatGenerationWork()).toBe(false);
      } finally { appStorage.set = originalSet; }
    });
  });
  describe('integrated local tools', () => {
    const settings = { enabled: true, allowedTools: ['calculate' as const], toolChoice: 'auto' as const };
    const proposal = () => ({ content: '', text: '', tokens_predicted: 12,
      tool_calls: [{ id: 'native-call', type: 'function', function: { name: 'calculate', arguments: '{"expression":"6*7"}' } }] });
    const answer = () => ({ content: 'The result is 42.', text: 'The result is 42.', tokens_predicted: 7, tool_calls: [] });
    let leaseControllers: AbortController[];
    let finish: jest.Mock;
    beforeEach(() => {
      leaseControllers = [];
      finish = jest.fn();
      (llmEngineService.beginLocalToolRun as jest.Mock).mockImplementation(() => {
        const controller = new AbortController(); leaseControllers.push(controller);
        return { token: Symbol('tool-run'), signal: controller.signal, finish,
          assertCanPublish: () => undefined,
          assertSelectionCurrent: () => { if (controller.signal.aborted) throw new Error('Cancelled tool owner'); },
          assertRestorationSelectionCurrent: () => undefined,
          assertCurrent: () => { if (controller.signal.aborted) throw new Error('Cancelled tool owner'); } };
      });
      (llmEngineService.stopCompletion as jest.Mock).mockImplementation(async () => {
        leaseControllers.forEach(controller => controller.abort());
      });
    });

    it('executes calculate through the real executor and publishes only one final answer', async () => {
      const pendingFinal = createDeferred<ReturnType<typeof answer>>();
      const completionNotification = jest.spyOn(notificationService, 'sendCompletionNotification').mockResolvedValue(undefined);
      Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'background' });
      (llmEngineService.chatCompletion as jest.Mock).mockResolvedValueOnce(proposal()).mockImplementationOnce(() => pendingFinal.promise);
      const getSession = renderHookHarness();
      let send: Promise<void> | undefined;
      await act(async () => { send = getSession()?.appendUserMessage('Calculate six times seven', { newThreadToolSettings: settings }); });
      await waitFor(() => expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(2));
      const continuation = (llmEngineService.chatCompletion as jest.Mock).mock.calls[1][0] as LlmChatCompletionOptions;
      expect(continuation.messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'assistant', tool_calls: [expect.objectContaining({ id: 'native-call' })] }),
        expect.objectContaining({ role: 'tool', tool_call_id: 'native-call', content: '{"ok":true,"result":{"value":42}}' }),
      ]));
      expect(continuation.onToken).toBeUndefined();
      expect(llmEngineService.countPromptTokens).toHaveBeenCalledWith(expect.objectContaining({
        toolRequest: expect.objectContaining({ phase: 'tools', tools: [expect.objectContaining({ function: expect.objectContaining({ name: 'calculate' }) })] }),
        runOwner: expect.any(Symbol),
      }));
      const running = useChatStore.getState().getActiveThread()!;
      expect(running.messages.filter(message => message.role === 'assistant')).toHaveLength(1);
      expect(running.messages.at(-1)).toMatchObject({ state: 'streaming', toolRun: { status: 'running', rounds: [
        expect.objectContaining({ calls: [expect.objectContaining({ status: 'completed', result: '{"ok":true,"result":{"value":42}}' })] }),
      ] } });
      expect(completionNotification).not.toHaveBeenCalled();
      await act(async () => { pendingFinal.resolve(answer()); await send; });
      const completed = useChatStore.getState().getActiveThread()!;
      expect(completed.messages.at(-1)).toMatchObject({ state: 'complete', content: 'The result is 42.', toolRun: { status: 'completed' } });
      expect(completed.messages.filter(message => message.role === 'assistant')).toHaveLength(1);
      expect(completionNotification).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledTimes(1);
      completionNotification.mockRestore();
    });

    it('stops a deferred proposal without executing it and accepts the next ordinary request', async () => {
      const pending = createDeferred<ReturnType<typeof proposal>>();
      (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(() => pending.promise);
      const getSession = renderHookHarness();
      let send: Promise<void> | undefined;
      await act(async () => { send = getSession()?.appendUserMessage('Calculate', { newThreadToolSettings: settings }); });
      await waitFor(() => expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1));
      await act(async () => {
        await getSession()?.stopGeneration(); pending.resolve(proposal()); await send;
      });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.at(-1)?.toolRun?.rounds).toEqual([]);
      expect(thread.messages.at(-1)?.state).toBe('stopped');
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledTimes(1);
      await act(async () => {
        useChatStore.getState().updateThreadToolSettings(thread.id, { ...settings, enabled: false });
        await getSession()?.appendUserMessage('Reply normally');
      });
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toMatchObject({ state: 'complete', content: 'Hello back' });
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(2);
      expect(llmEngineService.beginLocalToolRun).toHaveBeenCalledTimes(1);
    });

    it('discards a delayed proposal when tools are disabled mid-run', async () => {
      const pending = createDeferred<ReturnType<typeof proposal>>();
      (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(() => pending.promise);
      const getSession = renderHookHarness();
      let send: Promise<void> | undefined;
      await act(async () => { send = getSession()?.appendUserMessage('Calculate', { newThreadToolSettings: settings }); });
      await waitFor(() => expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1));
      await act(async () => {
        const thread = useChatStore.getState().getActiveThread()!;
        useChatStore.getState().updateThreadToolSettings(thread.id, { ...settings, enabled: false });
        pending.resolve(proposal());
        await send?.catch(() => undefined);
      });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.toolSettings?.enabled).toBe(false);
      expect(thread.messages.at(-1)?.toolRun?.rounds).toEqual([]);
      expect(thread.messages.at(-1)?.state).not.toBe('complete');
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledTimes(1);
    });

    it('hydrates completed protocol without execution and regenerates only on explicit request', async () => {
      (llmEngineService.chatCompletion as jest.Mock).mockResolvedValueOnce(proposal()).mockResolvedValueOnce(answer())
        .mockResolvedValueOnce(proposal()).mockResolvedValueOnce(answer());
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Calculate', { newThreadToolSettings: settings }); });
      const first = useChatStore.getState().getActiveThread()!;
      const previousRunId = first.messages.at(-1)?.toolRun?.id;
      await act(async () => {
        flushPendingChatPersistenceWrites('background');
        useChatStore.setState({ threads: {}, activeThreadId: null });
        await useChatStore.persist.rehydrate();
      });
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(2);
      expect(useChatStore.getState().getThread(first.id)?.messages.at(-1)?.toolRun?.id).toBe(previousRunId);
      await act(async () => { await getSession()?.regenerateLastResponse(); });
      const second = useChatStore.getState().getActiveThread()!;
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(4);
      expect(second.messages.at(-1)?.toolRun?.id).not.toBe(previousRunId);
      expect(second.messages.at(-1)?.toolRun?.rounds[0].calls[0]).toMatchObject({ status: 'completed', result: '{"ok":true,"result":{"value":42}}' });
      expect(second.messages.filter(message => message.role === 'assistant')).toHaveLength(1);
      expect(finish).toHaveBeenCalledTimes(2);
    });

    it.each(['Available partial answer', '\nAvailable partial answer\n'])(
      'retains the exact parsed ordinary auto answer stopped by the native token limit: %j', async (content) => {
      (llmEngineService.chatCompletion as jest.Mock).mockResolvedValueOnce({
        content, text: '<tool_call>raw protocol</tool_call>',
        tokens_predicted: 7, tool_calls: [], stopped_limit: true,
      });
      const getSession = renderHookHarness();
      await act(async () => {
        await getSession()?.appendUserMessage('Reply normally', { newThreadToolSettings: settings });
      });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.at(-1)).toMatchObject({ content,
        state: 'stopped', toolRun: { status: 'interrupted', rounds: [] } });
      expect(thread.messages.at(-1)?.errorCode).toBeUndefined();
      expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)).toMatchObject({
        content, state: 'stopped',
      });
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledTimes(1);
    });

    it('retains completed tool evidence and a token-limited ordinary continuation', async () => {
      (llmEngineService.chatCompletion as jest.Mock).mockResolvedValueOnce(proposal())
        .mockResolvedValueOnce({ ...answer(), content: 'The calculation gives',
          text: '<protocol>must not appear</protocol>', stopped_limit: true });
      const getSession = renderHookHarness();
      await act(async () => {
        await getSession()?.appendUserMessage('Calculate', { newThreadToolSettings: settings });
      });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.at(-1)).toMatchObject({ content: 'The calculation gives',
        state: 'stopped', toolRun: { status: 'interrupted', rounds: [
          expect.objectContaining({ calls: [expect.objectContaining({ status: 'completed',
            result: '{"ok":true,"result":{"value":42}}' })] }),
        ] } });
      expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)?.content).toBe('The calculation gives');
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(2);
    });

    it('retains settled parsed partial content after Stop while rejecting late raw callbacks', async () => {
      const pending = createDeferred<ReturnType<typeof answer> & { interrupted: boolean }>();
      (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(() => pending.promise);
      const getSession = renderHookHarness();
      let send: Promise<void> | undefined;
      await act(async () => { send = getSession()?.appendUserMessage('Reply normally', { newThreadToolSettings: settings }); });
      await waitFor(() => expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1));
      await act(async () => { await getSession()?.stopGeneration(); });
      expect(finish).not.toHaveBeenCalled();
      const request = (llmEngineService.chatCompletion as jest.Mock).mock.calls[0][0] as LlmChatCompletionOptions;
      request.onToken?.({ token: '<tool_call>late raw protocol</tool_call>' });
      await act(async () => {
        pending.resolve({ ...answer(), content: 'Native settled partial',
          text: '<tool_call>raw protocol</tool_call>', interrupted: true });
        await send;
      });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.at(-1)).toMatchObject({ content: 'Native settled partial',
        state: 'stopped', toolRun: { status: 'cancelled', rounds: [] } });
      expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)?.content).toBe('Native settled partial');
      expect(finish).toHaveBeenCalledTimes(1);
      await act(async () => {
        useChatStore.getState().updateThreadToolSettings(thread.id, { ...settings, enabled: false });
        await getSession()?.appendUserMessage('Next ordinary request');
      });
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toMatchObject({ state: 'complete', content: 'Hello back' });
    });

    it.each([
      { mode: 'json_object' as const },
      { mode: 'json_schema' as const, schema: '{"type":"object","properties":{"value":{"type":"number"}},"required":["value"]}' },
      { mode: 'gbnf' as const, grammar: 'root ::= "yes"' },
    ])('retains incomplete $mode final content without validation success', async output => {
      (getGenerationParametersForModel as jest.Mock).mockReturnValue({ ...getGenerationParametersForModel('author/model-q4'), output });
      (llmEngineService.chatCompletion as jest.Mock).mockResolvedValueOnce(answer())
        .mockResolvedValueOnce({ content: '{"value":', text: '<raw protocol>', tokens_predicted: 5,
          tool_calls: [], stopped_limit: true,
          structuredOutput: { mode: output.mode, status: 'incomplete', error: 'interrupted' } });
      const getSession = renderHookHarness();
      await act(async () => {
        await getSession()?.appendUserMessage('Return JSON', { newThreadToolSettings: settings });
      });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.at(-1)).toMatchObject({ content: '{"value":', state: 'stopped',
        structuredOutput: { status: 'incomplete' }, toolRun: { status: 'interrupted', phase: 'final' } });
      expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)).toMatchObject({ structuredOutput: { status: 'incomplete' } });
    });

    it.each(['chat', 'model', 'permissions'] as const)('does not publish a late ordinary partial after %s invalidation', async change => {
      const pending = createDeferred<ReturnType<typeof answer> & { stopped_limit: boolean }>();
      (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(() => pending.promise);
      const getSession = renderHookHarness();
      let send: Promise<void> | undefined;
      await act(async () => { send = getSession()?.appendUserMessage('Reply normally', { newThreadToolSettings: settings }); });
      await waitFor(() => expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1));
      const original = useChatStore.getState().getActiveThread()!;
      let otherThreadId: string | undefined;
      await act(async () => {
        if (change === 'chat') {
          otherThreadId = useChatStore.getState().createThread({ modelId: original.modelId,
            presetId: original.presetId, presetSnapshot: original.presetSnapshot, paramsSnapshot: original.paramsSnapshot });
          useChatStore.getState().setActiveThread(otherThreadId);
        } else if (change === 'model') {
          (llmEngineService.getState as jest.Mock).mockReturnValue({ status: EngineStatus.READY, activeModelId: 'other/model' });
        } else {
          useChatStore.getState().updateThreadToolSettings(original.id, { ...settings, allowedTools: [] });
        }
        pending.resolve({ ...answer(), content: 'Late settled text must not publish', stopped_limit: true });
        await send?.catch(() => undefined);
      });
      expect(useChatStore.getState().getThread(original.id)?.messages.at(-1)?.content).toBe('');
      expect(useChatStore.getState().getThread(original.id)?.messages.at(-1)?.state).not.toBe('complete');
      if (otherThreadId) expect(useChatStore.getState().getThread(otherThreadId)?.messages).toEqual([]);
      expect(finish).toHaveBeenCalledTimes(1);
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    });

    it.each(['regenerate', 'branch'] as const)('restores original history after an empty tools %s is stopped', async operation => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Original question'); });
      await act(async () => { await getSession()?.appendUserMessage('Later question'); });
      const original = useChatStore.getState().getActiveThread()!;
      const originalMessages = original.messages;
      act(() => { useChatStore.getState().updateThreadToolSettings(original.id, settings); });
      const pending = createDeferred<ReturnType<typeof answer> & { interrupted: boolean }>();
      (llmEngineService.chatCompletion as jest.Mock).mockClear().mockImplementationOnce(() => pending.promise);
      let replacement: Promise<boolean> | undefined;
      await act(async () => {
        replacement = operation === 'regenerate'
          ? getSession()?.regenerateLastResponse()
          : getSession()?.regenerateFromUserMessage(original.messages[0].id, 'Edited original');
      });
      await waitFor(() => expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1));
      expect(useChatStore.getState().getThread(original.id)?.messages.at(-1)?.toolRun?.rounds).toEqual([]);
      expect(useChatStore.getState().threads[original.id].messages).toEqual(originalMessages);
      await act(async () => {
        await getSession()?.stopGeneration();
        pending.resolve({ content: '', text: '<raw protocol>', tokens_predicted: 0, tool_calls: [], interrupted: true });
        await replacement;
      });
      if (operation === 'branch') await expect(replacement).resolves.toBe(false);
      expect(useChatStore.getState().getThread(original.id)?.messages).toEqual(originalMessages);
      expect(readPersistedThreadRecord(original.id).thread?.messages).toEqual(originalMessages);
    });

    it.each(['regenerate', 'branch'] as const)('restores original history after an empty tools %s first completion fails', async operation => {
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Original question'); });
      await act(async () => { await getSession()?.appendUserMessage('Later question'); });
      const original = useChatStore.getState().getActiveThread()!;
      act(() => { useChatStore.getState().updateThreadToolSettings(original.id, settings); });
      (llmEngineService.chatCompletion as jest.Mock).mockClear().mockRejectedValueOnce(new Error('First completion failed'));
      await act(async () => {
        const replacement = operation === 'regenerate'
          ? getSession()?.regenerateLastResponse()
          : getSession()?.regenerateFromUserMessage(original.messages[0].id, 'Edited original');
        await replacement?.catch(() => undefined);
      });
      expect(useChatStore.getState().getThread(original.id)?.messages).toEqual(original.messages);
      expect(readPersistedThreadRecord(original.id).thread?.messages).toEqual(original.messages);
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    });

    it('preserves a typed tool budget termination in durable assistant history', async () => {
      (llmEngineService.chatCompletion as jest.Mock).mockResolvedValueOnce({ ...proposal(), tokens_predicted: 1023 });
      const getSession = renderHookHarness();
      await act(async () => {
        await expect(getSession()?.appendUserMessage('Calculate', { newThreadToolSettings: settings }))
          .rejects.toMatchObject({ code: 'local_tool_token_limit' });
      });
      const thread = useChatStore.getState().getActiveThread()!;
      expect(thread.messages.at(-1)).toMatchObject({ state: 'error', errorCode: 'local_tool_token_limit' });
      expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)?.errorCode).toBe('local_tool_token_limit');
    });
    it('keeps tool protocol and the final JSON Schema phase distinct', async () => {
      const output = { mode: 'json_schema' as const, schema: '{"type":"object","properties":{"value":{"type":"number"}},"required":["value"],"additionalProperties":false}' };
      (getGenerationParametersForModel as jest.Mock).mockReturnValue({ ...getGenerationParametersForModel('author/model-q4'), output });
      (llmEngineService.chatCompletion as jest.Mock).mockResolvedValueOnce(proposal()).mockResolvedValueOnce(answer())
        .mockResolvedValueOnce({ content: '{"value":42}', text: '{"value":42}', tokens_predicted: 5, tool_calls: [],
          structuredOutput: { mode: 'json_schema', status: 'valid' } });
      const getSession = renderHookHarness();
      await act(async () => { await getSession()?.appendUserMessage('Calculate as JSON', { newThreadToolSettings: settings }); });
      const requests = (llmEngineService.chatCompletion as jest.Mock).mock.calls.map(([request]) => request as LlmChatCompletionOptions);
      expect(requests.map(request => request.toolRequest?.phase)).toEqual(['tools', 'tools', 'final']);
      expect(requests[2]).toMatchObject({ toolRequest: { toolChoice: 'none' }, generation: { output } });
      expect(requests[2].messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'tool', content: '{"ok":true,"result":{"value":42}}' })]));
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toMatchObject({ content: '{"value":42}', state: 'complete',
        structuredOutput: { status: 'valid' }, toolRun: { status: 'completed', phase: 'final' } });
    });
  });
  it('persists exact validated JSON separately from reasoning and keeps formatting constraints through regeneration', async () => {
    const output = { mode: 'json_schema' as const, schema: '{"type":"object","properties":{"value":{"type":"string"}},"required":["value"]}' };
    const generation = { ...getGenerationParametersForModel('author/model-q4'), output,
      stop: [' END '], template: { chatTemplate: 'custom template', jinja: false, now: 0, kwargs: { count: 0, enabled: false }, prefillText: ' ' } };
    (getGenerationParametersForModel as jest.Mock).mockReturnValue(generation);
    const raw = '  {"value":"<think>literal</think>"}\n';
    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(async ({ onToken }: LlmChatCompletionOptions) => {
      onToken?.({ token: '', reasoningContent: 'private reasoning', accumulatedText: '<think>private reasoning</think>' });
      onToken?.({ token: raw, content: raw, contentMode: 'snapshot' });
      return { content: raw, text: '<think>private reasoning</think>' + raw, reasoning_content: 'private reasoning',
        structuredOutput: { mode: 'json_schema', status: 'valid' } };
    });
    const getSession = renderHookHarness();
    await act(async () => { await getSession()?.appendUserMessage('Return a JSON object'); });
    const thread = useChatStore.getState().getActiveThread()!;
    const response = thread.messages.at(-1)!;
    expect(response).toMatchObject({ content: raw, state: 'complete', structuredOutput: { mode: 'json_schema', status: 'valid' },
      generationSnapshot: { output, stop: [' END '], template: generation.template } });
    expect(response.thoughtContent).toBeUndefined();
    expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)?.content).toBe(raw);
    await act(async () => { await getSession()?.regenerateLastResponse(); });
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(2);
    for (const [request] of (llmEngineService.chatCompletion as jest.Mock).mock.calls) {
      expect(request.generation).toMatchObject({ output, stop: [' END '], template: generation.template });
    }
    const exactCountRequests = (llmEngineService.countPromptTokens as jest.Mock).mock.calls
      .map(([request]) => request).filter(request => request.chatBlocking !== false);
    expect(exactCountRequests.length).toBeGreaterThan(0);
    exactCountRequests.forEach(request => expect(request.generation).toMatchObject({ output, template: generation.template }));
    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.content).toBe(raw);
  });

  it('completes a nonempty one-token GBNF response when the native prediction counter is zero', async () => {
    const output = { mode: 'gbnf' as const, grammar: 'root ::= "yes"' };
    (getGenerationParametersForModel as jest.Mock).mockReturnValue({
      ...getGenerationParametersForModel('author/model-q4'), output,
    });
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(async ({ onToken }: LlmChatCompletionOptions) => {
      onToken?.({ token: 'yes', content: 'yes', contentMode: 'cumulative' });
      return { text: 'yes', content: 'yes', tokens_predicted: 0, tokens_evaluated: 12,
        stopped_eos: true, stopped_limit: false, interrupted: false,
        structuredOutput: { mode: 'gbnf', status: 'not_applicable' } };
    });
    const getSession = renderHookHarness();
    await act(async () => { await getSession()?.appendUserMessage('Reply yes.'); });
    const request = (llmEngineService.chatCompletion as jest.Mock).mock.calls[0][0] as LlmChatCompletionOptions;
    expect(request.params?.n_predict).toBeGreaterThan(0);
    const thread = useChatStore.getState().getActiveThread()!;
    expect(thread.messages.map(message => message.role)).toEqual(['user', 'assistant']);
    expect(thread.messages.at(-1)).toMatchObject({ content: 'yes', state: 'complete',
      generationSnapshot: { output }, structuredOutput: { mode: 'gbnf', status: 'not_applicable' } });
    expect(thread.messages.at(-1)?.errorCode).toBeUndefined();
    expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)).toMatchObject({ content: 'yes', state: 'complete' });
  });

  it.each([
    { status: 'invalid' as const, state: 'error', content: '{"wrong":true}', error: 'schema_mismatch' },
    { status: 'incomplete' as const, state: 'stopped', content: '{"ok":', error: 'interrupted' },
  ])('keeps $status structured output without claiming native completion is success, then allows text', async result => {
    (getGenerationParametersForModel as jest.Mock).mockReturnValue({ ...getGenerationParametersForModel('author/model-q4'), output: { mode: 'json_object' } });
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(async ({ onToken }: LlmChatCompletionOptions) => {
      onToken?.(result.content);
      return { content: result.content, text: result.content,
        structuredOutput: { mode: 'json_object', status: result.status, error: result.error } };
    });
    const getSession = renderHookHarness();
    await act(async () => { await getSession()?.appendUserMessage('Return JSON'); });
    const thread = useChatStore.getState().getActiveThread()!;
    expect(thread.messages.at(-1)).toMatchObject({ content: result.content, state: result.state,
      structuredOutput: { status: result.status } });
    if (result.status === 'invalid') expect(thread.messages.at(-1)?.errorCode).toBe('structured_output_invalid');
    expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)?.state).toBe(result.state);
    act(() => { useChatStore.getState().updateThreadParamsSnapshot(thread.id, { ...thread.paramsSnapshot, output: { mode: 'text' } }); });
    await act(async () => { await getSession()?.appendUserMessage('Now answer normally'); });
    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toMatchObject({ content: 'Hello back', state: 'complete' });
    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(expect.objectContaining({ generation: expect.objectContaining({ output: { mode: 'text' } }) }));
  });

  it('marks cancelled streaming JSON incomplete and ignores the late native result', async () => {
    (getGenerationParametersForModel as jest.Mock).mockReturnValue({ ...getGenerationParametersForModel('author/model-q4'), output: { mode: 'json_object' } });
    const pending = createDeferred<{ content: string; structuredOutput: { mode: 'json_object'; status: 'valid' } }>();
    let emit: LlmChatCompletionOptions['onToken'];
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(({ onToken }: LlmChatCompletionOptions) => { emit = onToken; return pending.promise; });
    const getSession = renderHookHarness();
    let send: Promise<void> | undefined;
    await act(async () => { send = getSession()?.appendUserMessage('Return JSON'); });
    await act(async () => { emit?.('{"ok":'); });
    await act(async () => {
      await getSession()?.stopGeneration();
      emit?.('true}');
      pending.resolve({ content: '{"ok":true}', structuredOutput: { mode: 'json_object', status: 'valid' } });
      await send;
    });
    const thread = useChatStore.getState().getActiveThread()!;
    expect(thread.messages.at(-1)).toMatchObject({ content: '{"ok":', state: 'stopped',
      structuredOutput: { mode: 'json_object', status: 'incomplete' } });
    expect(readPersistedThreadRecord(thread.id).thread?.messages?.at(-1)?.content).toBe('{"ok":');
  });

  it.each(['append', 'regenerate'] as const)('rejects hydrated unsupported llguidance on %s and permits the next ordinary request', async operation => {
    const getSession = renderHookHarness();
    await act(async () => { await getSession()?.appendUserMessage('Original question'); });
    const original = useChatStore.getState().getActiveThread()!;
    act(() => {
      useChatStore.getState().updateThreadParamsSnapshot(original.id, {
        ...original.paramsSnapshot, output: { mode: 'gbnf', grammar: '%llguidance' },
      });
      flushPendingChatPersistenceWrites('background');
    });
    await act(async () => {
      useChatStore.setState({ threads: {}, activeThreadId: null });
      await useChatStore.persist.rehydrate();
      useChatStore.getState().setActiveThread(original.id);
    });
    const hydrated = useChatStore.getState().getActiveThread()!;
    expect(hydrated.paramsSnapshot.output).toEqual({ mode: 'gbnf', grammar: '%llguidance' });
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    await act(async () => {
      const request = operation === 'regenerate'
        ? getSession()!.regenerateLastResponse()
        : getSession()!.appendUserMessage('Rejected question');
      await expect(request).rejects.toThrow('Invalid structured output configuration');
    });
    // The hook invokes the real shared preflight before the mocked engine boundary.
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    const afterRejection = useChatStore.getState().getActiveThread()!;
    expect(afterRejection.messages.slice(0, hydrated.messages.length)).toEqual(hydrated.messages);
    if (operation === 'append') {
      expect(afterRejection.messages.at(-1)).toMatchObject({
        state: 'error', errorMessage: 'Invalid structured output configuration (unsupported).',
      });
    }
    act(() => {
      useChatStore.getState().updateThreadParamsSnapshot(original.id, {
        ...hydrated.paramsSnapshot, output: { mode: 'text' },
      });
    });
    await act(async () => { await getSession()?.appendUserMessage('Next ordinary request'); });
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toMatchObject({ content: 'Hello back', state: 'complete' });
  });

  it('uses each chat output snapshot after changing defaults and switching back to regenerate', async () => {
    const base = getGenerationParametersForModel('author/model-q4');
    (getGenerationParametersForModel as jest.Mock).mockReturnValue({ ...base, output: { mode: 'json_object' }, stop: [] });
    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(async ({ generation }: LlmChatCompletionOptions) => ({
      content: generation?.output?.mode === 'json_object' ? '{"ok":true}' : '<think>literal</think>',
      structuredOutput: { mode: generation?.output?.mode, status: generation?.output?.mode === 'json_object' ? 'valid' : 'not_applicable' },
    }));
    const getSession = renderHookHarness();
    await act(async () => { await getSession()?.appendUserMessage('First format'); });
    const first = useChatStore.getState().getActiveThread()!;
    act(() => { getSession()?.startNewChat(); });
    (getGenerationParametersForModel as jest.Mock).mockReturnValue({ ...base, output: { mode: 'gbnf', grammar: 'root ::= "<think>literal</think>"' }, stop: [' END '] });
    await act(async () => { await getSession()?.appendUserMessage('Second format'); });
    const second = useChatStore.getState().getActiveThread()!;
    expect(second.id).not.toBe(first.id);
    expect(second.messages.at(-1)?.content).toBe('<think>literal</think>');
    act(() => { useChatStore.getState().setActiveThread(first.id); });
    await act(async () => { await getSession()?.regenerateLastResponse(); });
    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(expect.objectContaining({
      generation: expect.objectContaining({ output: { mode: 'json_object' }, stop: [] }),
    }));
    expect(useChatStore.getState().threads[second.id].messages).toBe(second.messages);
    expect(useChatStore.getState().threads[second.id].paramsSnapshot.output?.mode).toBe('gbnf');
  });

  it('persists native MTP completion telemetry on the assistant message', async () => {
    const telemetry = {
      tokensPredicted: 100,
      tokensEvaluated: 20,
      predictedPerSecond: 6.5,
      timeToFirstTokenMs: 910,
      mtp: {
        requested: true,
        attempted: true,
        fallbackUsed: false,
        draftTokens: 40,
        draftTokensAccepted: 18,
        acceptanceRate: 0.45,
      },
    };
    (llmEngineService.getLastCompletionTelemetry as jest.Mock).mockReturnValue(telemetry);
    const getSession = renderHookHarness();
    const appStorage = getAppStorage() as unknown as { set: jest.Mock };
    const originalSet = appStorage.set;
    const durableWritesWithTelemetry: string[] = [];
    appStorage.set = jest.fn(function setWithTerminalWriteCapture(
      this: unknown,
      key: string,
      value: unknown,
    ) {
      if (
        key.startsWith('chat-store:v2:thread:')
        && typeof value === 'string'
        && value.includes('"inferenceMetrics"')
      ) {
        durableWritesWithTelemetry.push(value);
      }
      return originalSet.call(this, key, value);
    });

    try {
      await act(async () => {
        await getSession()?.appendUserMessage('Benchmark MTP');
      });

      const assistant = useChatStore.getState().getActiveThread()?.messages.at(-1);
      expect(assistant?.inferenceMetrics).toEqual(telemetry);
      expect(durableWritesWithTelemetry).toHaveLength(1);
      expect(performanceMonitor.snapshot().counters).toEqual(expect.objectContaining({
        'chat.turn.finalize': 1,
        'chat.turn.storeMutations': 1,
        'chat.turn.persistenceTransactions': 1,
      }));
    } finally {
      appStorage.set = originalSet;
    }
  });

  it('sanitizes prompt token fallback warnings without logging raw attachment paths', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    (llmEngineService.countPromptTokens as jest.Mock).mockRejectedValueOnce(
      new Error('native tokenize failed for file:///private/chat-attachments/image.jpg'),
    );
    const getSession = renderHookHarness();

    try {
      await act(async () => {
        await getSession()?.appendUserMessage('Hello there');
      });

      expect(warnSpy).toHaveBeenCalledWith(
        '[ChatSession] Failed to count prompt tokens accurately, falling back to heuristics',
        expect.objectContaining({
          context: 'prompt_token_count_fallback',
          errorName: 'Error',
        }),
      );
      expect(warnSpy.mock.calls.flat().some((argument) => argument instanceof Error)).toBe(false);
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('file:///private/chat-attachments/image.jpg');

      const tokenizerCallsAfterRejectedEntry = (llmEngineService.countPromptTokens as jest.Mock).mock.calls.length;
      await act(async () => {
        await getSession()?.regenerateLastResponse();
      });

      expect((llmEngineService.countPromptTokens as jest.Mock).mock.calls.length).toBeGreaterThan(
        tokenizerCallsAfterRejectedEntry,
      );
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
    }
  });

  function getGenerationTokenCountCallCount() {
    return (llmEngineService.countPromptTokens as jest.Mock).mock.calls
      .filter(([call]) => call.chatBlocking !== false).length;
  }

  it('reuses exact prompt counts within a template second and recounts when it advances', async () => {
    const getSession = renderHookHarness();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_998);
    try {
      await act(async () => {
        await getSession()?.appendUserMessage('Template clock probe');
      });
      const firstCount = getGenerationTokenCountCallCount();
      expect(firstCount).toBeGreaterThan(0);

      clock.mockReturnValue(1_700_000_000_999);
      await act(async () => {
        await getSession()?.regenerateLastResponse();
      });
      expect(getGenerationTokenCountCallCount()).toBe(firstCount);

      clock.mockReturnValue(1_700_000_001_000);
      await act(async () => {
        await getSession()?.regenerateLastResponse();
      });
      expect(getGenerationTokenCountCallCount()).toBeGreaterThan(firstCount);
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
    }
  });

  it('reuses exact prompt counts for identical regeneration and misses after context recreation', async () => {
    registry.saveModels([{
      id: 'author/model-q4',
      name: 'Qwen3-4B-Instruct-GGUF',
      author: 'Test',
      size: 512 * 1024 * 1024,
      downloadUrl: 'https://example.com/author/model-q4.gguf',
      localPath: 'author-model-q4.gguf',
      fitsInRam: true,
      accessState: ModelAccessState.PUBLIC,
      isGated: false,
      isPrivate: false,
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      downloadProgress: 1,
      modelType: 'qwen3',
      tags: ['gguf', 'chat'],
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: true,
        canDisableThinking: true,
      },
    }]);
    (getGenerationParametersForModel as jest.Mock).mockImplementation((modelId: string | null | undefined) => ({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: modelId ? 1024 : 512,
      reasoningEffort: 'off',
      template: { now: 1_700_000_000 },
    }));
    const getSession = renderHookHarness();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();

    await act(async () => {
      await getSession()?.appendUserMessage('Cache this exact prompt');
    });

    const callsAfterFirstRequest = getGenerationTokenCountCallCount();
    expect(callsAfterFirstRequest).toBeGreaterThan(0);

    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });

    expect(getGenerationTokenCountCallCount()).toBe(callsAfterFirstRequest);
    const cacheHitSnapshot = performanceMonitor.snapshot();
    expect(cacheHitSnapshot.counters).toEqual(expect.objectContaining({
      'chat.prompt.cache.hit': expect.any(Number),
      'chat.prompt.cache.miss': expect.any(Number),
    }));
    expect(cacheHitSnapshot.events.some((event) => (
      event.name === 'chat.prompt.total'
      && event.meta?.outcome === 'success'
      && event.meta?.tokenCountSource === 'cache'
    ))).toBe(true);
    expect(JSON.stringify(cacheHitSnapshot)).not.toContain('Cache this exact prompt');

    (llmEngineService.getPromptContextIdentity as jest.Mock).mockReturnValue(
      'context-generation:2\u0001author/model-q4',
    );
    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });

    expect(getGenerationTokenCountCallCount()).toBeGreaterThan(
      callsAfterFirstRequest,
    );

    const threadAfterContextMiss = useChatStore.getState().getActiveThread();
    expect(threadAfterContextMiss).toBeTruthy();
    const callsBeforeSystemPromptChange = getGenerationTokenCountCallCount();
    act(() => {
      useChatStore.getState().updateThreadPresetSnapshot(
        threadAfterContextMiss!.id,
        'preset-cache-system-change',
        {
          id: 'preset-cache-system-change',
          name: 'Detailed Assistant',
          systemPrompt: 'Answer with deliberate detail.',
        },
      );
    });
    await waitFor(() => {
      expect(getSession()?.activeThread?.presetSnapshot.systemPrompt).toBe('Answer with deliberate detail.');
    });
    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });
    expect(getGenerationTokenCountCallCount()).toBeGreaterThan(
      callsBeforeSystemPromptChange,
    );

    const callsBeforeSummaryChange = getGenerationTokenCountCallCount();
    act(() => {
      useChatStore.getState().setThreadSummary(threadAfterContextMiss!.id, {
        content: 'The user asked about exact token caching.',
        createdAt: Date.now(),
        sourceMessageIds: [threadAfterContextMiss!.messages[0]!.id],
      });
    });
    await waitFor(() => {
      expect(getSession()?.activeThread?.summary?.content).toBe('The user asked about exact token caching.');
    });
    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });
    expect(getGenerationTokenCountCallCount()).toBeGreaterThan(
      callsBeforeSummaryChange,
    );

    const threadWithSummary = useChatStore.getState().getActiveThread();
    const callsBeforeReasoningChange = getGenerationTokenCountCallCount();
    (getGenerationParametersForModel as jest.Mock).mockReturnValue({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 1024,
      reasoningEffort: 'medium',
      template: { now: 1_700_000_000 },
    });
    act(() => {
      useChatStore.getState().updateThreadParamsSnapshot(threadWithSummary!.id, {
        ...threadWithSummary!.paramsSnapshot,
        reasoningEffort: 'medium',
      });
    });
    await waitFor(() => {
      expect(getSession()?.activeThread?.paramsSnapshot.reasoningEffort).toBe('medium');
    });
    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });
    expect(getGenerationTokenCountCallCount()).toBeGreaterThan(
      callsBeforeReasoningChange,
    );

    const callsBeforeModelSwitch = getGenerationTokenCountCallCount();
    act(() => {
      (llmEngineService.getState as jest.Mock).mockReturnValue({
        status: EngineStatus.READY,
        activeModelId: 'author/model-q8',
      });
      (llmEngineService.getPromptContextIdentity as jest.Mock).mockReturnValue(
        'context-generation:3\u0001author/model-q8',
      );
      useChatStore.getState().switchThreadModel(threadWithSummary!.id, 'author/model-q8', Date.now());
    });
    await waitFor(() => {
      expect(getSession()?.activeThread?.activeModelId).toBe('author/model-q8');
    });
    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });
    expect(getGenerationTokenCountCallCount()).toBeGreaterThan(callsBeforeModelSwitch);
  });

  it('misses the exact prompt cache when a prepared attachment identity changes', async () => {
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    registry.saveModels([{
      id: 'author/model-q4',
      name: 'Vision Model',
      author: 'Test',
      size: 512 * 1024 * 1024,
      downloadUrl: 'https://example.com/author/model-q4.gguf',
      localPath: 'author-model-q4.gguf',
      fitsInRam: true,
      accessState: ModelAccessState.PUBLIC,
      isGated: false,
      isPrivate: false,
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      downloadProgress: 1,
      tags: ['gguf', 'chat', 'vision'],
      multimodalReadiness: readyVision,
    }]);
    (getGenerationParametersForModel as jest.Mock).mockReturnValue({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 512,
      reasoningEffort: 'off',
      template: { now: 1_700_000_000 },
    });
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(1600);
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => (
        messages.flatMap((message) => message.mediaPaths ?? []).length > 0 ? 900 : 100
      ),
    );
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });
    const callsAfterFirstRequest = getGenerationTokenCountCallCount();
    expect(callsAfterFirstRequest).toBeGreaterThan(0);

    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });
    expect(getGenerationTokenCountCallCount()).toBe(callsAfterFirstRequest);

    const activeThread = useChatStore.getState().getActiveThread();
    const userMessage = activeThread?.messages.find((message) => message.role === 'user');
    const changedAttachmentUri = 'test-dir/chat-attachments/draft-image-2.jpg';
    expect(activeThread).toBeTruthy();
    expect(userMessage?.attachments).toHaveLength(1);
    act(() => {
      useChatStore.setState((state) => {
        const currentThread = state.threads[activeThread!.id]!;
        return {
          threads: {
            ...state.threads,
            [currentThread.id]: {
              ...currentThread,
              updatedAt: currentThread.updatedAt + 1,
              messages: currentThread.messages.map((message) => (
                message.id === userMessage!.id
                  ? {
                      ...message,
                      attachments: message.attachments?.map((attachment) => ({
                        ...attachment,
                        localUri: changedAttachmentUri,
                      })),
                    }
                  : message
              )),
            },
          },
        };
      });
    });
    await waitFor(() => {
      expect(getSession()?.activeThread?.messages
        .find((message) => message.id === userMessage!.id)
        ?.attachments?.[0]?.localUri).toBe(changedAttachmentUri);
    });

    const nativeCallIndexBeforeAttachmentChange = (llmEngineService.countPromptTokens as jest.Mock).mock.calls.length;
    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });

    expect(getGenerationTokenCountCallCount()).toBe(callsAfterFirstRequest + 1);
    const changedAttachmentCalls = (llmEngineService.countPromptTokens as jest.Mock).mock.calls
      .slice(nativeCallIndexBeforeAttachmentChange)
      .filter(([call]) => call.chatBlocking !== false);
    expect(changedAttachmentCalls).toHaveLength(1);
    expect(changedAttachmentCalls[0]?.[0].messages.some((message: any) => (
      message.mediaPaths?.includes(changedAttachmentUri)
    ))).toBe(true);
  });

  it('persists copied image attachments and revalidates the latest file before inference', async () => {
    const getSession = renderHookHarness();
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    const thread = useChatStore.getState().getActiveThread();
    const userMessage = thread?.messages[0];

    expect(userMessage).toEqual(expect.objectContaining({
      role: 'user',
      content: 'Describe this image',
      attachments: [
        expect.objectContaining({
          id: 'draft-image-1',
          threadId: thread?.id,
          messageId: userMessage?.id,
          localUri: 'test-dir/chat-attachments/draft-image-1.jpg',
        }),
      ],
    }));
    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expectedModelId: 'author/model-q4',
        multimodalReadiness: expect.objectContaining({
          status: 'ready',
          support: ['vision'],
        }),
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: 'user',
            content: 'Describe this image',
            mediaPaths: ['test-dir/chat-attachments/draft-image-1.jpg'],
            attachments: expect.any(Array),
          }),
        ]),
      }),
    );
    const generationCountCalls = (llmEngineService.countPromptTokens as jest.Mock).mock.calls
      .filter(([call]) => call.chatBlocking !== false && call.allowMediaFallback !== true);
    expect(generationCountCalls).toEqual(expect.arrayContaining([
      [
        expect.objectContaining({
          multimodalReadiness: readyVision,
          expectedModelId: 'author/model-q4',
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: 'user',
              content: 'Describe this image',
            }),
          ]),
        }),
      ],
    ]));
    expect(generationCountCalls.some(([call]) => (
      call.messages.flatMap((message: any) => message.mediaPaths ?? []).length > 0
    ))).toBe(false);
    expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(2);
    expect(FileSystem.getInfoAsync).toHaveBeenCalledWith('test-dir/chat-attachments/draft-image-1.jpg');
  });

  it('processes copied document drafts into persisted attachments and text content parts for inference', async () => {
    const getSession = renderHookHarness();
    const documentDraft: ChatDocumentAttachmentDraft = {
      id: 'document-1',
      pickerUri: 'content://documents/document-1.txt',
      localUri: 'test-dir/chat-attachments/document-1.txt',
      pathCategory: 'chat_attachment',
      fileName: 'document-1.txt',
      displayName: 'Meeting notes.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue('Doc line\r\nNext line');

    await act(async () => {
      await getSession()?.appendUserMessage('', {
        documentAttachmentDrafts: [documentDraft],
      });
    });

    const thread = useChatStore.getState().getActiveThread();
    const userMessage = thread?.messages[0];

    expect(userMessage).toEqual(expect.objectContaining({
      role: 'user',
      content: DOCUMENT_ATTACHMENT_MESSAGE_PLACEHOLDER,
      attachments: [
        expect.objectContaining({
          id: 'document-1',
          kind: 'document',
          state: 'ready',
          threadId: thread?.id,
          messageId: userMessage?.id,
          localUri: 'test-dir/chat-attachments/document-1.txt',
          mimeType: 'text/plain',
          sizeBytes: 128,
          document: expect.objectContaining({
            processorId: 'document-text',
            processorVersion: DOCUMENT_TEXT_PROCESSOR_VERSION,
            extractedCharCount: 'Doc line\nNext line'.length,
            isScanned: false,
          }),
        }),
      ],
      contentParts: [
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining('Doc line\nNext line'),
        }),
      ],
    }));
    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expectedModelId: 'author/model-q4',
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: 'user',
            content: '',
            contentParts: [
              expect.objectContaining({
                type: 'text',
                text: expect.stringContaining('Doc line\nNext line'),
              }),
            ],
          }),
        ]),
      }),
    );
    expect(getAndroidQaGenerationEvidenceSnapshot().preparedGeneration).toEqual({
      userMessageId: userMessage?.id,
      assistantMessageId: thread?.messages[1]?.id,
      attachments: [{ id: 'document-1', kind: 'document' }],
    });
  });

  it('starts a fresh draft session even when the current chat has not been committed', () => {
    const getSession = renderHookHarness();

    expect(useChatStore.getState().activeThreadId).toBeNull();
    expect(useChatStore.getState().newThreadRevision).toBe(0);

    act(() => {
      getSession()?.startNewChat();
    });

    expect(useChatStore.getState().activeThreadId).toBeNull();
    expect(useChatStore.getState().newThreadRevision).toBe(1);
  });

  it('processes heavy native documents one-at-a-time and retains bounded session handles', async () => {
    const getSession = renderHookHarness();
    const firstDraft = createCopiedNativeDocumentDraft('ordered-first', {
      displayName: 'First.docx',
    });
    const secondDraft = createCopiedNativeDocumentDraft('ordered-second', {
      displayName: 'Second.docx',
    });
    const firstPrepared = createDeferred<unknown>();
    const events: string[] = [];
    let prepareCount = 0;
    const preparedEnvelope = (handle: string) => ({
      ok: true,
      data: {
        handle,
        canonicalFormat: 'docx',
        parserId: 'anydoc',
        parserVersion: '0.1.7',
        exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
        sourceByteCount: 128,
        sourceCharCount: 24,
        contentSha256: (handle === 'handle-first' ? 'a' : 'b').repeat(64),
        chunkCount: 1,
        assetCount: 0,
        warnings: [],
      },
    });
    const nativeModule: jest.Mocked<PocketAnydocNativeModule> = {
      getCapabilities: jest.fn(async () => ({
        ok: true,
        data: {
          available: true,
          formats: ['docx'],
          maxSourceBytes: 12 * 1024 * 1024,
          maxSelectionChars: 64_000,
          maxSelectionChunks: 64,
          supportsAssets: false,
          supportsCancellation: true,
        },
      })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn((request) => {
        prepareCount += 1;
        events.push(`P${prepareCount}:${request.displayName}`);
        return prepareCount === 1
          ? firstPrepared.promise
          : Promise.resolve(preparedEnvelope('handle-second'));
      }),
      selectContext: jest.fn(async (request) => {
        events.push(`S:${request.handle}`);
        const text = request.handle === 'handle-first' ? 'First native content.' : 'Second native content.';
        return {
          ok: true,
          data: {
            chunks: [{ index: 0, text, kind: 'paragraph' }],
            selectedCharCount: text.length,
            truncated: false,
            warnings: [],
          },
        };
      }),
      materializeAsset: jest.fn(async () => ({ ok: false, error: { code: 'invalid_request' } })),
      cancel: jest.fn(async () => ({ ok: true, data: { cancelledCount: 0 } })),
      release: jest.fn(async (handle) => {
        events.push(`R:${handle}`);
        return { ok: true, data: { releasedCount: 1 } };
      }),
    } as unknown as jest.Mocked<PocketAnydocNativeModule>;
    __setPocketAnydocNativeModuleForTests(nativeModule);

    let sendPromise: Promise<void> | undefined;
    act(() => {
      sendPromise = getSession()?.appendUserMessage('Compare the documents', {
        documentAttachmentDrafts: [firstDraft, secondDraft],
      });
    });
    await waitFor(() => {
      expect(events).toEqual(['P1:First.docx']);
    });
    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(1);

    firstPrepared.resolve(preparedEnvelope('handle-first'));
    await act(async () => {
      await sendPromise;
    });

    expect(events).toEqual([
      'P1:First.docx',
      'S:handle-first',
      'P2:Second.docx',
      'S:handle-second',
    ]);
    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    expect(userMessage?.attachments?.map((attachment) => attachment.id)).toEqual([
      firstDraft.id,
      secondDraft.id,
    ]);
    expect(userMessage?.contentParts?.map((part) => part.type === 'text' ? part.text : '')).toEqual([
      expect.stringContaining('First native content.'),
      expect.stringContaining('Second native content.'),
    ]);
    await act(async () => {
      await getSession()?.appendUserMessage('Compare them again');
    });
    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(2);
    expect(events.slice(-2)).toEqual(['S:handle-first', 'S:handle-second']);
    const followUpMessage = useChatStore.getState().getActiveThread()?.messages
      .filter((message) => message.role === 'user')
      .at(-1);
    expect(followUpMessage?.contentParts).toBeUndefined();
    expect(followUpMessage?.attachments).toBeUndefined();
    await documentSessionContextCache.clearAll();
    expect(events.slice(-2)).toEqual(['R:handle-first', 'R:handle-second']);
  });

  it('reranks a native document for follow-up questions without reparsing or persisting duplicate context', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('session-follow-up', {
      displayName: 'Session follow-up.docx',
    });
    const nativeModule: jest.Mocked<PocketAnydocNativeModule> = {
      getCapabilities: jest.fn(async () => ({
        ok: true,
        data: {
          available: true,
          formats: ['docx'],
          maxSourceBytes: 12 * 1024 * 1024,
          maxSelectionChars: 64_000,
          maxSelectionChunks: 64,
          supportsAssets: false,
          supportsCancellation: true,
        },
      })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(async () => ({
        ok: true,
        data: {
          handle: 'session-follow-up-handle',
          canonicalFormat: 'docx',
          parserId: 'anydoc',
          parserVersion: '0.1.7',
          exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
          sourceByteCount: 128,
          sourceCharCount: 400,
          contentSha256: 'f'.repeat(64),
          chunkCount: 2,
          assetCount: 0,
          warnings: [],
        },
      })),
      selectContext: jest.fn(async ({ query }) => {
        const isFollowUp = query.includes('renewal');
        const text = isFollowUp
          ? 'RENEWAL-SENTINEL: the renewal date is 2030-05-17.'
          : 'POLICY-SENTINEL: the initial policy is alpha.';
        return {
          ok: true,
          data: {
            chunks: [{ index: isFollowUp ? 1 : 0, text, kind: 'paragraph' }],
            selectedCharCount: text.length,
            truncated: true,
            warnings: ['context_truncated'],
          },
        };
      }),
      materializeAsset: jest.fn(async () => ({ ok: false, error: { code: 'invalid_request' } })),
      cancel: jest.fn(async () => ({ ok: true, data: { cancelledCount: 0 } })),
      release: jest.fn(async () => ({ ok: true, data: { releasedCount: 1 } })),
    } as unknown as jest.Mocked<PocketAnydocNativeModule>;
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('What is the policy?', {
        documentAttachmentDrafts: [documentDraft],
      });
    });
    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(1);
    expect(nativeModule.selectContext).toHaveBeenCalledTimes(1);
    expect(nativeModule.release).not.toHaveBeenCalled();

    await act(async () => {
      await getSession()?.appendUserMessage('What is the renewal date?');
    });

    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(1);
    expect(nativeModule.selectContext).toHaveBeenCalledTimes(2);
    const completionMessages = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0]?.messages;
    expect(JSON.stringify(completionMessages)).toContain('RENEWAL-SENTINEL');
    expect(JSON.stringify(completionMessages)).not.toContain('POLICY-SENTINEL');
    const thread = useChatStore.getState().getActiveThread();
    const followUpMessage = thread?.messages.filter((message) => message.role === 'user').at(-1);
    expect(followUpMessage).toEqual(expect.objectContaining({
      content: 'What is the renewal date?',
    }));
    expect(followUpMessage?.attachments).toBeUndefined();
    expect(followUpMessage?.contentParts).toBeUndefined();
    expect(documentSessionContextCache.getStats().entryCount).toBe(1);

    act(() => {
      getSession()?.deleteThread(thread?.id ?? '');
    });
    await waitFor(() => {
      expect(nativeModule.release).toHaveBeenCalledTimes(1);
    });
    expect(documentSessionContextCache.getStats().entryCount).toBe(0);
  });

  it('globally reranks cached and newly attached documents while persisting only the new document', async () => {
    const getSession = renderHookHarness();
    const firstDraft = createCopiedNativeDocumentDraft('session-mixed-first', {
      displayName: 'First agreement.docx',
    });
    const secondDraft = createCopiedNativeDocumentDraft('session-mixed-second', {
      displayName: 'Second agreement.docx',
    });
    const nativeModule: jest.Mocked<PocketAnydocNativeModule> = {
      getCapabilities: jest.fn(async () => ({
        ok: true,
        data: {
          available: true,
          formats: ['docx'],
          maxSourceBytes: 12 * 1024 * 1024,
          maxSelectionChars: 64_000,
          maxSelectionChunks: 64,
          supportsAssets: false,
          supportsCancellation: true,
        },
      })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(async ({ displayName }) => {
        const first = displayName.includes('First');
        return {
          ok: true,
          data: {
            handle: first ? 'mixed-first-handle' : 'mixed-second-handle',
            canonicalFormat: 'docx',
            parserId: 'anydoc',
            parserVersion: '0.1.7',
            exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
            sourceByteCount: 128,
            sourceCharCount: 128,
            contentSha256: (first ? 'a' : 'b').repeat(64),
            chunkCount: 2,
            assetCount: 0,
            warnings: [],
          },
        };
      }),
      selectContext: jest.fn(async ({ handle, query }) => {
        const prefix = handle === 'mixed-first-handle' ? 'FIRST' : 'SECOND';
        const text = `${prefix}-CONTEXT selected for ${query}`;
        return {
          ok: true,
          data: {
            chunks: [{ index: query.includes('compare') ? 1 : 0, text, kind: 'paragraph' }],
            selectedCharCount: text.length,
            truncated: true,
            warnings: ['context_truncated'],
          },
        };
      }),
      materializeAsset: jest.fn(async () => ({ ok: false, error: { code: 'invalid_request' } })),
      cancel: jest.fn(async () => ({ ok: true, data: { cancelledCount: 0 } })),
      release: jest.fn(async () => ({ ok: true, data: { releasedCount: 1 } })),
    } as unknown as jest.Mocked<PocketAnydocNativeModule>;
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('Summarize the first agreement', {
        documentAttachmentDrafts: [firstDraft],
      });
    });
    await act(async () => {
      await getSession()?.appendUserMessage('compare both agreements', {
        documentAttachmentDrafts: [secondDraft],
      });
    });

    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(2);
    const completionMessages = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0]?.messages;
    expect(JSON.stringify(completionMessages)).toContain('FIRST-CONTEXT selected for compare both agreements');
    expect(JSON.stringify(completionMessages)).toContain('SECOND-CONTEXT selected for compare both agreements');
    const userMessages = useChatStore.getState().getActiveThread()?.messages.filter(
      (message) => message.role === 'user',
    ) ?? [];
    const secondMessage = userMessages.at(-1);
    expect(secondMessage?.attachments?.filter(
      (attachment) => 'kind' in attachment && attachment.kind === 'document',
    )).toEqual([expect.objectContaining({ id: secondDraft.id })]);
    expect(JSON.stringify(secondMessage?.contentParts)).toContain('SECOND-CONTEXT');
    expect(JSON.stringify(secondMessage?.contentParts)).not.toContain('FIRST-CONTEXT');
    expect(documentSessionContextCache.getStats().entryCount).toBe(2);
  });

  it('uses prior session documents when editing an ordinary follow-up message', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('session-edit-follow-up');
    const nativeModule = createQuerySessionNativeModule('session-edit-follow-up-handle');
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('Read the agreement', {
        documentAttachmentDrafts: [documentDraft],
      });
    });
    await act(async () => {
      await getSession()?.appendUserMessage('What is the renewal rule?');
    });
    const followUpMessage = useChatStore.getState().getActiveThread()?.messages.filter(
      (message) => message.role === 'user',
    ).at(-1);

    await act(async () => {
      await getSession()?.regenerateFromUserMessage(
        followUpMessage?.id ?? '',
        'What is the cancellation rule?',
      );
    });

    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(1);
    expect(nativeModule.selectContext).toHaveBeenCalledTimes(3);
    const completionMessages = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0]?.messages;
    expect(JSON.stringify(completionMessages)).toContain(
      'SESSION-QUERY-CONTEXT:What is the cancellation rule?',
    );
    const editedMessage = useChatStore.getState().getActiveThread()?.messages.find(
      (message) => message.id === followUpMessage?.id,
    );
    expect(editedMessage).toEqual(expect.objectContaining({
      content: 'What is the cancellation rule?',
    }));
    expect(editedMessage?.contentParts).toBeUndefined();
    expect(editedMessage?.attachments).toBeUndefined();
  });

  it('reranks session documents when regenerating the last assistant response', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('session-regenerate-last');
    const nativeModule = createQuerySessionNativeModule('session-regenerate-last-handle');
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('Read the policy', {
        documentAttachmentDrafts: [documentDraft],
      });
    });
    await act(async () => {
      await getSession()?.appendUserMessage('Explain the late fee');
    });
    const userMessageCountBefore = useChatStore.getState().getActiveThread()?.messages.filter(
      (message) => message.role === 'user',
    ).length;

    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });

    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(1);
    expect(nativeModule.selectContext).toHaveBeenCalledTimes(3);
    const completionMessages = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0]?.messages;
    expect(JSON.stringify(completionMessages)).toContain(
      'SESSION-QUERY-CONTEXT:Explain the late fee',
    );
    const thread = useChatStore.getState().getActiveThread();
    expect(thread?.messages.filter((message) => message.role === 'user')).toHaveLength(
      userMessageCountBefore ?? 0,
    );
    expect(thread?.messages.filter((message) => message.role === 'user').at(-1)?.contentParts)
      .toBeUndefined();
  });

  it('keeps tail document handles when an empty branch regeneration restores the durable branch', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('session-rollback-tail');
    const nativeModule = createQuerySessionNativeModule('session-rollback-tail-handle');
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('Original prompt');
    });
    const originalUserMessageId = useChatStore.getState().getActiveThread()?.messages.find(
      (message) => message.role === 'user',
    )?.id ?? '';
    await act(async () => {
      await getSession()?.appendUserMessage('Tail document prompt', {
        documentAttachmentDrafts: [documentDraft],
      });
    });
    expect(documentSessionContextCache.getStats().entryCount).toBe(1);
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(async () => ({ text: '' }));

    await act(async () => {
      await getSession()?.regenerateFromUserMessage(originalUserMessageId, 'Edited original prompt');
    });

    const restoredThread = useChatStore.getState().getActiveThread();
    expect(restoredThread?.messages.some((message) => message.attachments?.some((attachment) => (
      'kind' in attachment && attachment.kind === 'document' && attachment.id === documentDraft.id
    )))).toBe(true);
    expect(documentSessionContextCache.getStats()).toEqual(expect.objectContaining({
      entryCount: 1,
      pendingReleaseCount: 0,
    }));
    expect(nativeModule.release).not.toHaveBeenCalled();
  });

  it('releases a cached session document when its message branch is deleted', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('session-delete-branch');
    const nativeModule: jest.Mocked<PocketAnydocNativeModule> = {
      getCapabilities: jest.fn(async () => ({
        ok: true,
        data: {
          available: true,
          formats: ['docx'],
          maxSourceBytes: 12 * 1024 * 1024,
          maxSelectionChars: 64_000,
          maxSelectionChunks: 64,
          supportsAssets: false,
          supportsCancellation: true,
        },
      })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(async () => ({
        ok: true,
        data: {
          handle: 'session-delete-branch-handle',
          canonicalFormat: 'docx',
          parserId: 'anydoc',
          parserVersion: '0.1.7',
          exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
          sourceByteCount: 128,
          sourceCharCount: 30,
          contentSha256: 'e'.repeat(64),
          chunkCount: 1,
          assetCount: 0,
          warnings: [],
        },
      })),
      selectContext: jest.fn(async () => ({
        ok: true,
        data: {
          chunks: [{ index: 0, text: 'Branch-owned document context.', kind: 'paragraph' }],
          selectedCharCount: 30,
          truncated: false,
          warnings: [],
        },
      })),
      materializeAsset: jest.fn(async () => ({ ok: false, error: { code: 'invalid_request' } })),
      cancel: jest.fn(async () => ({ ok: true, data: { cancelledCount: 0 } })),
      release: jest.fn(async () => ({ ok: true, data: { releasedCount: 1 } })),
    } as unknown as jest.Mocked<PocketAnydocNativeModule>;
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('Use this document', {
        documentAttachmentDrafts: [documentDraft],
      });
    });
    const thread = useChatStore.getState().getActiveThread();
    const documentMessageId = thread?.messages.find((message) => message.role === 'user')?.id;
    expect(documentMessageId).toBeDefined();
    expect(documentSessionContextCache.getStats().entryCount).toBe(1);
    expect(nativeModule.release).not.toHaveBeenCalled();

    let deleted = false;
    act(() => {
      deleted = getSession()?.deleteMessage(documentMessageId ?? '') ?? false;
    });

    expect(deleted).toBe(true);
    await waitFor(() => {
      expect(documentSessionContextCache.getStats().entryCount).toBe(0);
      expect(nativeModule.release).toHaveBeenCalledTimes(1);
    });
  });

  it('releases an older transient session handle and retries native cache pressure without dropping the send', async () => {
    const getSession = renderHookHarness();
    const firstDraft = createCopiedNativeDocumentDraft('cache-pressure-first');
    const secondDraft = createCopiedNativeDocumentDraft('cache-pressure-second');
    const events: string[] = [];
    let prepareAttempt = 0;
    const prepared = (handle: string, digest: string) => ({
      ok: true,
      data: {
        handle,
        canonicalFormat: 'docx',
        parserId: 'anydoc',
        parserVersion: '0.1.7',
        exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
        sourceByteCount: 128,
        sourceCharCount: 32,
        contentSha256: digest.repeat(64),
        chunkCount: 1,
        assetCount: 0,
        warnings: [],
      },
    });
    const nativeModule: jest.Mocked<PocketAnydocNativeModule> = {
      getCapabilities: jest.fn(async () => ({ ok: true, data: { available: true } })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(async ({ displayName }) => {
        prepareAttempt += 1;
        events.push(`prepare:${prepareAttempt}:${displayName}`);
        if (prepareAttempt === 1) {
          return prepared('pressure-handle-first', 'a');
        }
        if (prepareAttempt === 2) {
          return {
            ok: false,
            error: {
              code: 'resource_limit',
              limit: 'max_cache_bytes',
              message: 'cache full',
              retryable: false,
            },
          };
        }
        return prepared('pressure-handle-second', 'b');
      }),
      selectContext: jest.fn(async ({ handle }) => {
        const text = handle === 'pressure-handle-first' ? 'First pressure context.' : 'Second pressure context.';
        return {
          ok: true,
          data: {
            chunks: [{ index: 0, text, kind: 'paragraph' }],
            selectedCharCount: text.length,
            truncated: false,
            warnings: [],
          },
        };
      }),
      materializeAsset: jest.fn(async () => ({ ok: false, error: { code: 'invalid_request' } })),
      cancel: jest.fn(async () => ({ ok: true, data: { cancelledCount: 0 } })),
      release: jest.fn(async (handle) => {
        events.push(`release:${handle}`);
        return { ok: true, data: { releasedCount: 1 } };
      }),
    } as unknown as jest.Mocked<PocketAnydocNativeModule>;
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('Compare both documents', {
        documentAttachmentDrafts: [firstDraft, secondDraft],
      });
    });

    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(3);
    expect(events).toEqual([
      `prepare:1:${firstDraft.displayName}`,
      `prepare:2:${secondDraft.displayName}`,
      'release:pressure-handle-first',
      `prepare:3:${secondDraft.displayName}`,
    ]);
    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    expect(userMessage?.attachments?.filter((attachment) => (
      'kind' in attachment && attachment.kind === 'document'
    ))).toHaveLength(2);
    expect(JSON.stringify(userMessage?.contentParts)).toContain('First pressure context.');
    expect(JSON.stringify(userMessage?.contentParts)).toContain('Second pressure context.');
    expect(documentSessionContextCache.getStats().entryCount).toBe(1);

    await act(async () => {
      await getSession()?.appendUserMessage('Compare both documents once more');
    });
    const followUpPrompt = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0]?.messages;
    expect(JSON.stringify(followUpPrompt)).toContain('First pressure context.');
    expect(JSON.stringify(followUpPrompt)).toContain('Second pressure context.');
    expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(3);

    await documentSessionContextCache.clearAll();
    expect(nativeModule.release).toHaveBeenCalledWith('pressure-handle-second');
  });

  it('keeps successful documents and reports stable per-file failures in one send', async () => {
    const getSession = renderHookHarness();
    const successfulDraft = createCopiedDocumentDraft('successful-document', {
      displayName: 'Successful notes.txt',
    });
    const failedDraft = createCopiedDocumentDraft('failed-document', {
      displayName: 'Unreadable notes.txt',
    });
    (FileSystem.readAsStringAsync as jest.Mock).mockImplementation(async (uri: string) => {
      if (uri === failedDraft.localUri) {
        throw new Error('private provider detail');
      }
      return 'Successful document content';
    });
    let activeThreadIdAtFailure: string | null = null;
    const onDocumentAttachmentFailures = jest.fn(() => {
      activeThreadIdAtFailure = useChatStore.getState().activeThreadId;
    });

    await act(async () => {
      await getSession()?.appendUserMessage('Use the readable document', {
        documentAttachmentDrafts: [successfulDraft, failedDraft],
        onDocumentAttachmentFailures,
      });
    });

    expect(onDocumentAttachmentFailures).toHaveBeenCalledWith([{
      draft: failedDraft,
      errorCode: 'chat_attachment_corrupt',
    }]);
    const thread = useChatStore.getState().getActiveThread();
    expect(activeThreadIdAtFailure).toBe(thread?.id);
    const userMessage = thread?.messages[0];
    expect(userMessage?.attachments).toEqual([
      expect.objectContaining({ id: successfulDraft.id, displayName: 'Successful notes.txt' }),
    ]);
    expect(userMessage?.contentParts?.[0]).toEqual(expect.objectContaining({
      text: expect.stringContaining('Successful document content'),
    }));
    expect(JSON.stringify(userMessage)).not.toContain('failed-document');
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it('reports every failed document and does not create a silent text-only turn', async () => {
    const getSession = renderHookHarness();
    const failedDraft = createCopiedDocumentDraft('all-failed-document', {
      displayName: 'All failed.txt',
    });
    (FileSystem.readAsStringAsync as jest.Mock).mockRejectedValue(new Error('private provider detail'));
    const onDocumentAttachmentFailures = jest.fn();
    let thrown: unknown;

    await act(async () => {
      try {
        await getSession()?.appendUserMessage('This must not be appended', {
          documentAttachmentDrafts: [failedDraft],
          onDocumentAttachmentFailures,
        });
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({ code: 'chat_attachment_corrupt' }));
    expect(onDocumentAttachmentFailures).toHaveBeenCalledTimes(1);
    expect(onDocumentAttachmentFailures).toHaveBeenCalledWith([{
      draft: failedDraft,
      errorCode: 'chat_attachment_corrupt',
    }]);
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it('reports a successfully parsed document when exact budget removes every whole chunk', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedDocumentDraft('exact-zero-document', {
      displayName: 'Exact zero.txt',
    });
    (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue(
      'This document parses successfully but its only whole chunk cannot fit.',
    );
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(2_048);
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => {
        const hasDocumentPart = messages.some((message) => (
          (message.contentParts ?? []).some((part: { type?: string; text?: string }) => (
            part.type === 'text' && part.text?.includes('[BEGIN DOCUMENT')
          ))
        ));
        return hasDocumentPart ? 10_000 : 800;
      },
    );
    const onDocumentAttachmentFailures = jest.fn();
    let thrown: unknown;

    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Use this document', {
          documentAttachmentDrafts: [documentDraft],
          onDocumentAttachmentFailures,
        });
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({
      code: 'chat_attachment_too_large_for_context',
    }));
    expect(onDocumentAttachmentFailures).toHaveBeenCalledTimes(1);
    expect(onDocumentAttachmentFailures).toHaveBeenCalledWith([{
      draft: documentDraft,
      errorCode: 'chat_attachment_too_large_for_context',
    }]);
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it('recounts the complete prompt exactly and persists only whole chunks that fit', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedDocumentDraft('exact-budget-document');
    const beginning = `BEGINNING ${'alpha '.repeat(145)}`;
    const middle = `MIDDLE ${'beta '.repeat(174)}`;
    const ending = `ENDING ${'gamma '.repeat(174)}`;
    (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue(
      `${beginning}\n\n${middle}\n\n${ending}`,
    );
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(1_000);
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => {
        const rendered = messages.map((message) => [
          message.content ?? '',
          ...(message.contentParts ?? []).map((part: { type: string; text?: string }) => (
            part.type === 'text' ? part.text ?? '' : ''
          )),
        ].join('\n')).join('\n');
        return 100 + Math.ceil(rendered.length / 4);
      },
    );

    await act(async () => {
      await getSession()?.appendUserMessage('What does the document say?', {
        documentAttachmentDrafts: [documentDraft],
      });
    });

    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    expect(userMessage?.attachments?.[0]).toEqual(expect.objectContaining({
      document: expect.objectContaining({
        selectedChunkCount: 1,
        truncated: true,
        warnings: expect.arrayContaining(['context_truncated']),
      }),
    }));
    const renderedDocument = userMessage?.contentParts?.[0]?.type === 'text'
      ? userMessage.contentParts[0].text
      : '';
    const retainedWholeSources = [beginning, middle, ending].filter((source) => (
      renderedDocument.includes(source.trim())
    ));
    expect(retainedWholeSources).toHaveLength(1);
    expect((llmEngineService.countPromptTokens as jest.Mock).mock.calls.length).toBeGreaterThan(2);
  });

  it('reports only the document dropped by final exact recount and persists the fitting document', async () => {
    const getSession = renderHookHarness();
    const fittingDraft = createCopiedDocumentDraft('fitting-exact-document', {
      displayName: 'Revenue report.txt',
    });
    const droppedDraft = createCopiedDocumentDraft('dropped-exact-document', {
      displayName: 'Appendix.txt',
    });
    (FileSystem.readAsStringAsync as jest.Mock).mockImplementation(async (uri: string) => (
      uri.includes('fitting-exact-document')
        ? 'Revenue increased strongly.'
        : 'Unrelated appendix material.'
    ));
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(2_048);
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => {
        const documentCount = messages.flatMap((message) => message.contentParts ?? [])
          .filter((part: { type: string; text?: string }) => (
            part.type === 'text' && part.text?.includes('[BEGIN DOCUMENT')
          )).length;
        return documentCount >= 2 ? 1_200 : 800;
      },
    );
    const onDocumentAttachmentFailures = jest.fn();

    await act(async () => {
      await getSession()?.appendUserMessage('What changed in revenue?', {
        documentAttachmentDrafts: [fittingDraft, droppedDraft],
        onDocumentAttachmentFailures,
      });
    });

    expect(onDocumentAttachmentFailures).toHaveBeenCalledTimes(1);
    expect(onDocumentAttachmentFailures).toHaveBeenCalledWith([{
      draft: droppedDraft,
      errorCode: 'chat_attachment_too_large_for_context',
    }]);
    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    expect(userMessage?.attachments).toEqual([
      expect.objectContaining({ id: fittingDraft.id, displayName: 'Revenue report.txt' }),
    ]);
    expect(JSON.stringify(userMessage)).not.toContain(droppedDraft.id);
    expect(userMessage?.contentParts?.[0]).toEqual(expect.objectContaining({
      text: expect.stringContaining('Revenue increased strongly.'),
    }));
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it('materializes only selected document assets into remaining private vision slots', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('vision-document', {
      pickerUri: 'content://documents/vision-document.docx',
      fileName: 'vision-document.docx',
      displayName: 'Vision document.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const assets = Array.from({ length: 5 }, (_, id) => ({
      id,
      mediaType: 'image/png',
      byteLength: 512,
      sha256: id.toString(16).repeat(64),
      width: 32,
      height: 24,
    }));
    // Asset 4 exists elsewhere in the source but is not linked to the final selected chunk.
    // Final warnings must therefore reflect only selected linkage, not whole-document inventory.
    const selectedAssetIds = [0, 1, 2, 3];
    const chunkText = '[asset:0 alt="a"] [asset:1 alt="b"] [asset:2 alt="c"] [asset:3 alt="d"]';
    const nativeModule: jest.Mocked<PocketAnydocNativeModule> = {
      getCapabilities: jest.fn(async () => ({
        ok: true,
        data: {
          available: true,
          formats: ['docx'],
          maxSourceBytes: 16 * 1024 * 1024,
          maxSelectionChars: 64_000,
          maxSelectionChunks: 64,
          supportsAssets: true,
          supportsCancellation: true,
        },
      })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(async (_request) => ({
        ok: true,
        data: {
          handle: 'vision-handle',
          canonicalFormat: 'docx',
          parserId: 'anydoc',
          parserVersion: '0.1.7',
          exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
          sourceByteCount: 128,
          sourceCharCount: chunkText.length,
          contentSha256: 'b'.repeat(64),
          chunkCount: 1,
          assetCount: assets.length,
          assets,
          warnings: ['assets_skipped'],
        },
      })),
      selectContext: jest.fn(async (_request) => ({
        ok: true,
        data: {
          chunks: [{
            index: 0,
            text: chunkText,
            kind: 'paragraph',
            assetIds: selectedAssetIds,
          }],
          selectedCharCount: chunkText.length,
          truncated: false,
          warnings: ['assets_skipped'],
        },
      })),
      materializeAsset: jest.fn(async ({ assetId }) => ({
        ok: true,
        data: {
          assetId,
          mediaType: 'image/png',
          byteLength: 512,
          sha256: assetId.toString(16).repeat(64),
          width: 32,
          height: 24,
          localUri: `file:///data/user/0/com.pocket/cache/pocket-anydoc-assets/${assetId.toString(16).padStart(32, '0')}.png`,
        },
      })),
      cancel: jest.fn(async (_requestId) => ({ ok: true, data: { cancelledCount: 1 } })),
      release: jest.fn(async (_handle) => ({ ok: true, data: { releasedCount: 1 } })),
    };
    __setPocketAnydocNativeModuleForTests(nativeModule);
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(8_192);
    let copiedAssetIndex = 0;
    const copyImageSpy = jest.spyOn(chatAttachmentStorageService, 'copyImageAssetToDraft')
      .mockImplementation(async (asset) => {
        const index = copiedAssetIndex;
        copiedAssetIndex += 1;
        return {
          id: `derived-image-${index}`,
          pickerUri: asset.uri,
          previewUri: `file:///test-dir/chat-attachments/derived-image-${index}.png`,
          localUri: `file:///test-dir/chat-attachments/derived-image-${index}.png`,
          pathCategory: 'chat_attachment',
          fileName: `derived-image-${index}.png`,
          mediaType: asset.mimeType,
          size: asset.fileSize,
          width: asset.width,
          height: asset.height,
          copyStatus: 'copied',
        };
      });
    const readiness: MultimodalReadinessState = {
      modelId: 'author/model-q4',
      status: 'ready',
      support: ['vision'],
      checkedAt: 1,
    };

    try {
      await act(async () => {
        await getSession()?.appendUserMessage('Use the selected document images', {
          documentAttachmentDrafts: [documentDraft],
          multimodalReadiness: readiness,
        });
      });
    } finally {
      copyImageSpy.mockRestore();
    }

    expect(nativeModule.materializeAsset).toHaveBeenCalledTimes(MAX_CHAT_IMAGE_ATTACHMENTS);
    expect(nativeModule.materializeAsset.mock.calls.map(([request]) => request.assetId)).toEqual([0, 1, 2, 3]);
    expect(nativeModule.release).not.toHaveBeenCalled();
    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    const derivedImages = userMessage?.attachments?.filter((attachment) => (
      'derivedFromAssetId' in attachment
    )) ?? [];
    expect(derivedImages.map((attachment) => attachment.derivedFromAssetId)).toEqual([0, 1, 2, 3]);
    expect(derivedImages.every((attachment) => (
      attachment.source === 'derived_processor'
      && attachment.derivedFromAttachmentId === documentDraft.id
      && attachment.localUri.startsWith('file:///test-dir/chat-attachments/')
    ))).toBe(true);
    expect(JSON.stringify(userMessage)).not.toContain('pocket-anydoc-assets');
    const persistedDocument = userMessage?.attachments?.find((attachment) => (
      'kind' in attachment && attachment.kind === 'document'
    ));
    expect((persistedDocument && 'document' in persistedDocument
      ? persistedDocument.document.warnings
      : undefined) ?? []).not.toContain('assets_skipped');
    expect(userMessage?.contentParts?.flatMap((part) => (
      part.type === 'text' ? [part.text] : []
    )).join('\n')).not.toContain('assets_skipped');
    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(expect.objectContaining({
      multimodalReadiness: readiness,
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          mediaPaths: [
            '/test-dir/chat-attachments/derived-image-0.png',
            '/test-dir/chat-attachments/derived-image-1.png',
            '/test-dir/chat-attachments/derived-image-2.png',
            '/test-dir/chat-attachments/derived-image-3.png',
          ],
        }),
      ]),
    }));
    await documentSessionContextCache.clearAll();
    expect(nativeModule.release).toHaveBeenCalledWith('vision-handle');
  });

  it('materializes cached selected assets transiently for a follow-up without duplicating history', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('session-vision-document');
    const nativeModule = createDocumentAssetNativeModule(['image/png']);
    __setPocketAnydocNativeModuleForTests(nativeModule);
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(8_192);
    const readiness: MultimodalReadinessState = {
      modelId: 'author/model-q4',
      status: 'ready',
      support: ['vision'],
      checkedAt: 1,
    };
    let copiedAssetIndex = 0;
    const copyImageSpy = jest.spyOn(chatAttachmentStorageService, 'copyImageAssetToDraft')
      .mockImplementation(async (asset) => {
        const index = copiedAssetIndex;
        copiedAssetIndex += 1;
        return {
          id: `session-derived-${index}`,
          pickerUri: asset.uri,
          previewUri: `file:///test-dir/chat-attachments/session-derived-${index}.png`,
          localUri: `file:///test-dir/chat-attachments/session-derived-${index}.png`,
          pathCategory: 'chat_attachment',
          fileName: `session-derived-${index}.png`,
          mediaType: asset.mimeType,
          size: asset.fileSize,
          width: asset.width,
          height: asset.height,
          copyStatus: 'copied',
        };
      });
    const discardDraftsSpy = jest.spyOn(chatAttachmentStorageService, 'discardDrafts')
      .mockResolvedValue(undefined);
    try {
      await act(async () => {
        await getSession()?.appendUserMessage('Inspect this figure', {
          documentAttachmentDrafts: [documentDraft],
          multimodalReadiness: readiness,
        });
      });
      await act(async () => {
        await getSession()?.appendUserMessage('Inspect the figure again', {
          multimodalReadiness: readiness,
        });
      });
      expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(1);
      expect(nativeModule.materializeAsset).toHaveBeenCalledTimes(2);
      const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
      expect(JSON.stringify(completionCall?.messages)).toContain('/test-dir/chat-attachments/session-derived-1.png');
      expect(JSON.stringify(completionCall?.messages)).not.toContain('/test-dir/chat-attachments/session-derived-0.png');
      const userMessages = useChatStore.getState().getActiveThread()?.messages.filter(
        (message) => message.role === 'user',
      ) ?? [];
      expect(userMessages[0]?.attachments).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'session-derived-0', derivedFromAttachmentId: documentDraft.id }),
      ]));
      expect(userMessages[1]?.attachments).toBeUndefined();
      expect(userMessages[1]?.contentParts).toBeUndefined();
      expect(discardDraftsSpy).toHaveBeenCalledWith([
        expect.objectContaining({ id: 'session-derived-1' }),
      ]);
      expect(nativeModule.release).not.toHaveBeenCalled();
    } finally {
      copyImageSpy.mockRestore();
      discardDraftsSpy.mockRestore();
    }
  });

  it('keeps selected GIF/WebP text and marks the unsupported vision assets as skipped', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('unsupported-raster-document', {
      pickerUri: 'content://documents/unsupported-raster-document.docx',
      fileName: 'unsupported-raster-document.docx',
      displayName: 'Embedded GIF and WebP.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const nativeModule = createDocumentAssetNativeModule(['image/gif', 'image/webp']);
    __setPocketAnydocNativeModuleForTests(nativeModule);
    const readiness: MultimodalReadinessState = {
      modelId: 'author/model-q4',
      status: 'ready',
      support: ['vision'],
      checkedAt: 1,
    };

    await act(async () => {
      await getSession()?.appendUserMessage('Describe the embedded illustrations', {
        documentAttachmentDrafts: [documentDraft],
        multimodalReadiness: readiness,
      });
    });

    expect(nativeModule.materializeAsset).not.toHaveBeenCalled();
    expect(nativeModule.release).not.toHaveBeenCalled();
    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    expect(userMessage?.attachments).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: documentDraft.id,
        document: expect.objectContaining({
          warnings: expect.arrayContaining(['assets_skipped']),
        }),
      }),
    ]));
    expect(userMessage?.contentParts?.flatMap((part) => (
      part.type === 'text' ? [part.text] : []
    )).join('\n')).toEqual(
      expect.stringContaining('assets_skipped'),
    );
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    await documentSessionContextCache.clearAll();
    expect(nativeModule.release).toHaveBeenCalledWith('asset-warning-handle');
  });

  it('marks selected PNG assets as skipped when the active model is not vision-ready', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('no-vision-document', {
      pickerUri: 'content://documents/no-vision-document.docx',
      fileName: 'no-vision-document.docx',
      displayName: 'No vision.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const nativeModule = createDocumentAssetNativeModule(['image/png']);
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('Use the document text', {
        documentAttachmentDrafts: [documentDraft],
      });
    });

    expect(nativeModule.getCapabilities).not.toHaveBeenCalled();
    expect(nativeModule.materializeAsset).not.toHaveBeenCalled();
    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    expect(userMessage?.attachments).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: documentDraft.id,
        document: expect.objectContaining({
          warnings: expect.arrayContaining(['assets_skipped']),
        }),
      }),
    ]));
    expect(userMessage?.contentParts?.flatMap((part) => (
      part.type === 'text' ? [part.text] : []
    )).join('\n')).toEqual(
      expect.stringContaining('assets_skipped'),
    );
  });

  it('does not mark unselected document asset descriptors as skipped vision context', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('unselected-asset-document');
    const nativeModule = createDocumentAssetNativeModule(['image/png']);
    nativeModule.prepareDocument.mockResolvedValueOnce({
      ok: true,
      data: {
        handle: 'unselected-asset-handle',
        canonicalFormat: 'docx',
        parserId: 'anydoc',
        parserVersion: '0.1.7',
        exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
        sourceByteCount: 128,
        sourceCharCount: 26,
        contentSha256: 'd'.repeat(64),
        chunkCount: 1,
        assetCount: 1,
        assets: [{
          id: 0,
          mediaType: 'image/png',
          byteLength: 512,
          sha256: '0'.repeat(64),
          width: 32,
          height: 24,
        }],
        warnings: ['assets_skipped'],
      },
    });
    nativeModule.selectContext.mockResolvedValueOnce({
      ok: true,
      data: {
        chunks: [{ index: 0, text: 'Selected text without image.', kind: 'paragraph', assetIds: [] }],
        selectedCharCount: 28,
        truncated: true,
        warnings: ['assets_skipped', 'context_truncated'],
      },
    });
    __setPocketAnydocNativeModuleForTests(nativeModule);

    await act(async () => {
      await getSession()?.appendUserMessage('Use selected text', {
        documentAttachmentDrafts: [documentDraft],
      });
    });

    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    const documentAttachment = userMessage?.attachments?.find(
      (attachment) => attachment.id === documentDraft.id,
    );
    expect(documentAttachment && 'document' in documentAttachment
      ? documentAttachment.document?.warnings
      : []).toEqual(['context_truncated']);
    expect(userMessage?.contentParts?.flatMap((part) => (
      part.type === 'text' ? [part.text] : []
    )).join('\n')).not.toContain('assets_skipped');
  });

  it('discards a materialized asset when exact media recount removes its only linked chunk', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('asset-backoff-document', {
      pickerUri: 'content://documents/asset-backoff-document.docx',
      fileName: 'asset-backoff-document.docx',
      displayName: 'Asset backoff.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const nativeModule: jest.Mocked<PocketAnydocNativeModule> = {
      getCapabilities: jest.fn(async () => ({
        ok: true,
        data: {
          available: true,
          formats: ['docx'],
          maxSourceBytes: 16 * 1024 * 1024,
          maxSelectionChars: 64_000,
          maxSelectionChunks: 64,
          supportsAssets: true,
          supportsCancellation: true,
        },
      })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(async (_request) => ({
        ok: true,
        data: {
          handle: 'asset-backoff-handle',
          canonicalFormat: 'docx',
          parserId: 'anydoc',
          parserVersion: '0.1.7',
          exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
          sourceByteCount: 128,
          sourceCharCount: 64,
          contentSha256: 'b'.repeat(64),
          chunkCount: 2,
          assetCount: 2,
          assets: [0, 1].map((id) => ({
            id,
            mediaType: 'image/png',
            byteLength: 512,
            sha256: String(id).repeat(64),
            width: 32,
            height: 24,
          })),
          warnings: [],
        },
      })),
      selectContext: jest.fn(async (_request) => ({
        ok: true,
        data: {
          chunks: [
            { index: 0, text: 'Revenue increased strongly.', kind: 'paragraph', assetIds: [0] },
            { index: 1, text: 'Unrelated appendix.', kind: 'paragraph', assetIds: [1] },
          ],
          selectedCharCount: 46,
          truncated: false,
          warnings: [],
        },
      })),
      materializeAsset: jest.fn(async ({ assetId }) => ({
        ok: true,
        data: {
          assetId,
          mediaType: 'image/png',
          byteLength: 512,
          sha256: String(assetId).repeat(64),
          width: 32,
          height: 24,
          localUri: `file:///data/user/0/com.pocket/cache/pocket-anydoc-assets/${assetId.toString(16).padStart(32, '0')}.png`,
        },
      })),
      cancel: jest.fn(async (_requestId) => ({ ok: true, data: { cancelledCount: 1 } })),
      release: jest.fn(async (_handle) => ({ ok: true, data: { releasedCount: 1 } })),
    };
    __setPocketAnydocNativeModuleForTests(nativeModule);
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(2_048);
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => {
        const textParts = messages.flatMap((message) => message.contentParts ?? [])
          .filter((part: { type: string }) => part.type === 'text')
          .map((part: { text?: string }) => part.text ?? '')
          .join('\n');
        const chunkCount = (textParts.match(/^--- chunk=/gmu) ?? []).length;
        const mediaCount = messages.flatMap((message) => message.mediaPaths ?? []).length;
        return chunkCount >= 2 && mediaCount >= 2 ? 1_200 : 800;
      },
    );
    let copiedAssetIndex = 0;
    const copyImageSpy = jest.spyOn(chatAttachmentStorageService, 'copyImageAssetToDraft')
      .mockImplementation(async (asset) => {
        const assetId = copiedAssetIndex;
        copiedAssetIndex += 1;
        return {
          id: `backoff-image-${assetId}`,
          pickerUri: asset.uri,
          previewUri: `file:///test-dir/chat-attachments/backoff-image-${assetId}.png`,
          localUri: `file:///test-dir/chat-attachments/backoff-image-${assetId}.png`,
          pathCategory: 'chat_attachment',
          fileName: `backoff-image-${assetId}.png`,
          mediaType: asset.mimeType,
          size: asset.fileSize,
          width: asset.width,
          height: asset.height,
          copyStatus: 'copied',
        };
      });
    const discardDraftsSpy = jest.spyOn(chatAttachmentStorageService, 'discardDrafts')
      .mockResolvedValue(undefined);
    const readiness: MultimodalReadinessState = {
      modelId: 'author/model-q4',
      status: 'ready',
      support: ['vision'],
      checkedAt: 1,
    };

    try {
      await act(async () => {
        await getSession()?.appendUserMessage('What changed in revenue?', {
          documentAttachmentDrafts: [documentDraft],
          multimodalReadiness: readiness,
        });
      });

      expect(nativeModule.materializeAsset.mock.calls.map(([request]) => request.assetId)).toEqual([0, 1]);
      expect(discardDraftsSpy).toHaveBeenCalledWith([
        expect.objectContaining({
          id: 'backoff-image-1',
          derivedFromAssetId: 1,
        }),
      ]);
      const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
      const derivedImages = userMessage?.attachments?.filter((attachment) => (
        'derivedFromAssetId' in attachment
      )) ?? [];
      expect(derivedImages.map((attachment) => attachment.derivedFromAssetId)).toEqual([0]);
      expect(userMessage?.contentParts?.[0]).toEqual(expect.objectContaining({
        text: expect.stringContaining('Revenue increased strongly.'),
      }));
      expect(userMessage?.contentParts?.[0]).not.toEqual(expect.objectContaining({
        text: expect.stringContaining('Unrelated appendix.'),
      }));
      expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: 'user',
            mediaPaths: ['/test-dir/chat-attachments/backoff-image-0.png'],
          }),
        ]),
      }));
    } finally {
      discardDraftsSpy.mockRestore();
      copyImageSpy.mockRestore();
    }
  });

  it('stops in-flight document processing before it can mutate chat state', async () => {
    const getSession = renderHookHarness();
    const documentRead = createDeferred<string>();
    const documentDraft: ChatDocumentAttachmentDraft = {
      id: 'document-stop-1',
      pickerUri: 'content://documents/document-stop-1.txt',
      localUri: 'test-dir/chat-attachments/document-stop-1.txt',
      pathCategory: 'chat_attachment',
      fileName: 'document-stop-1.txt',
      displayName: 'Stop during processing.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    (FileSystem.readAsStringAsync as jest.Mock).mockReturnValueOnce(documentRead.promise);
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    let sendPromise: Promise<void> | undefined;

    act(() => {
      sendPromise = getSession()?.appendUserMessage('', {
        documentAttachmentDrafts: [documentDraft],
      });
    });
    await waitFor(() => {
      expect(FileSystem.readAsStringAsync).toHaveBeenCalledWith(
        documentDraft.localUri,
        { encoding: FileSystem.EncodingType.UTF8 },
      );
    });

    await act(async () => {
      await getSession()?.stopGeneration();
      await sendPromise;
    });

    expect(llmEngineService.cancelActiveContextOperations).toHaveBeenCalledTimes(1);
    expect(llmEngineService.stopCompletion).toHaveBeenCalledTimes(1);
    expect(llmEngineService.countPromptTokens).not.toHaveBeenCalled();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
    expect(listChatStreamingProgressStorageKeys(storage)).toEqual([]);

    await act(async () => {
      documentRead.resolve('Late document text must stay detached');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
    expect(llmEngineService.countPromptTokens).not.toHaveBeenCalled();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it('rejects a new chat while document preparation is suspended', async () => {
    const activeThreadId = createSavedThreadForNavigation();
    useChatStore.getState().setActiveThread(activeThreadId);
    const getSession = renderHookHarness();
    const documentRead = createDeferred<string>();
    const draft = createCopiedDocumentDraft('new-chat-prepare-race');
    (FileSystem.readAsStringAsync as jest.Mock).mockReturnValueOnce(documentRead.promise);
    let sendPromise: Promise<void> | undefined;

    act(() => {
      sendPromise = getSession()?.appendUserMessage('', { documentAttachmentDrafts: [draft] });
    });
    await waitFor(() => expect(getSession()?.isPreparingDocuments).toBe(true));

    expectEngineBusy(() => getSession()?.startNewChat());
    expect(useChatStore.getState().activeThreadId).toBe(activeThreadId);

    documentRead.resolve('Document preparation may now settle.');
    await act(async () => {
      await sendPromise;
    });
  });

  it('rejects deletion of the current thread while document preparation is suspended', async () => {
    const activeThreadId = createSavedThreadForNavigation();
    useChatStore.getState().setActiveThread(activeThreadId);
    const getSession = renderHookHarness();
    const documentRead = createDeferred<string>();
    const draft = createCopiedDocumentDraft('delete-thread-prepare-race');
    (FileSystem.readAsStringAsync as jest.Mock).mockReturnValueOnce(documentRead.promise);
    let sendPromise: Promise<void> | undefined;

    act(() => {
      sendPromise = getSession()?.appendUserMessage('', { documentAttachmentDrafts: [draft] });
    });
    await waitFor(() => expect(getSession()?.isPreparingDocuments).toBe(true));

    expectEngineBusy(() => getSession()?.deleteThread(activeThreadId));
    expect(useChatStore.getState().getThread(activeThreadId)).toBeDefined();

    documentRead.resolve('Document preparation may now settle.');
    await act(async () => {
      await sendPromise;
    });
  });

  it('rejects thread navigation while document preparation is suspended', async () => {
    const activeThreadId = createSavedThreadForNavigation();
    const targetThreadId = createSavedThreadForNavigation();
    useChatStore.getState().setActiveThread(activeThreadId);
    const getSession = renderHookHarness();
    const documentRead = createDeferred<string>();
    const draft = createCopiedDocumentDraft('thread-switch-prepare-race');
    (FileSystem.readAsStringAsync as jest.Mock).mockReturnValueOnce(documentRead.promise);
    let sendPromise: Promise<void> | undefined;

    act(() => {
      sendPromise = getSession()?.appendUserMessage('', { documentAttachmentDrafts: [draft] });
    });
    await waitFor(() => expect(getSession()?.isPreparingDocuments).toBe(true));

    expectEngineBusy(() => getSession()?.openThread(targetThreadId));
    expect(useChatStore.getState().activeThreadId).toBe(activeThreadId);

    documentRead.resolve('Document preparation may now settle.');
    await act(async () => {
      await sendPromise;
    });
  });

  it('rejects regeneration and branch replacement while document preparation is suspended', async () => {
    const activeThreadId = createSavedThreadForNavigation();
    useChatStore.getState().appendMessage(activeThreadId, {
      id: 'history-user',
      role: 'user',
      content: 'Earlier prompt',
      createdAt: 1,
      state: 'complete',
      modelId: 'author/model-q4',
    });
    useChatStore.getState().appendMessage(activeThreadId, {
      id: 'history-assistant',
      role: 'assistant',
      content: 'Earlier answer',
      createdAt: 2,
      state: 'complete',
      modelId: 'author/model-q4',
    });
    useChatStore.getState().setActiveThread(activeThreadId);
    const getSession = renderHookHarness();
    const documentRead = createDeferred<string>();
    const draft = createCopiedDocumentDraft('regenerate-prepare-race');
    (FileSystem.readAsStringAsync as jest.Mock).mockReturnValueOnce(documentRead.promise);
    let sendPromise: Promise<void> | undefined;

    act(() => {
      sendPromise = getSession()?.appendUserMessage('', { documentAttachmentDrafts: [draft] });
    });
    await waitFor(() => expect(getSession()?.isPreparingDocuments).toBe(true));

    await act(async () => {
      await expect(
        getSession()?.regenerateFromUserMessage('history-user', 'Earlier prompt'),
      ).rejects.toEqual(expect.objectContaining({ code: 'engine_busy' }));
    });
    expect(useChatStore.getState().getThread(activeThreadId)?.messages.map(({ id }) => id)).toEqual([
      'history-user',
      'history-assistant',
    ]);

    documentRead.resolve('Document preparation may now settle.');
    await act(async () => {
      await sendPromise;
    });
  });

  it('uses the Android QA gate to hold document preparation until cancellation is wired', async () => {
    const getSession = renderHookHarness();
    const documentDraft: ChatDocumentAttachmentDraft = {
      id: 'document-qa-gate-1',
      pickerUri: 'content://documents/document-qa-gate-1.txt',
      localUri: 'test-dir/chat-attachments/document-qa-gate-1.txt',
      pathCategory: 'chat_attachment',
      fileName: 'document-qa-gate-1.txt',
      displayName: 'QA gate.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    (FileSystem.readAsStringAsync as jest.Mock).mockClear();
    recordAndroidQaPreparedGenerationEvidence({
      userMessageId: 'previous-user',
      assistantMessageId: 'previous-assistant',
      attachments: [{ id: 'previous-document', kind: 'document' }],
      documentSentinelIds: ['orchid-742', 'zebra-end-991'],
    });
    expect(getAndroidQaGenerationEvidenceSnapshot().preparedGeneration).not.toBeNull();
    expect(armAndroidQaGenerationGate('during-document-preparation')).toBe(true);
    let sendPromise: Promise<void> | undefined;

    act(() => {
      sendPromise = getSession()?.appendUserMessage('', {
        documentAttachmentDrafts: [documentDraft],
      });
    });
    await waitFor(() => {
      expect(getAndroidQaGenerationEvidenceSnapshot().activeGate).toEqual(expect.objectContaining({
        phase: 'during-document-preparation',
      }));
    });
    expect(getAndroidQaGenerationEvidenceSnapshot().preparedGeneration).toBeNull();
    expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();

    await act(async () => {
      await getSession()?.stopGeneration();
      await sendPromise;
    });

    expect(getAndroidQaGenerationEvidenceSnapshot().activeGate).toBeNull();
    expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
  });

  it('cancels native preparation synchronously and releases a handle that succeeds stale', async () => {
    const getSession = renderHookHarness();
    const prepareResult = createDeferred<unknown>();
    const nativeModule = {
      getCapabilities: jest.fn(async () => ({ ok: true, data: {} })),
      getVersion: jest.fn(async () => ({ ok: true, data: {} })),
      prepareDocument: jest.fn(() => prepareResult.promise),
      selectContext: jest.fn(async () => ({
        ok: true,
        data: {
          chunks: [{ index: 0, text: 'must stay stale', kind: 'paragraph' }],
          selectedCharCount: 15,
          truncated: false,
          warnings: [],
        },
      })),
      materializeAsset: jest.fn(async () => ({ ok: false, error: { code: 'invalid_request' } })),
      cancel: jest.fn(async () => ({ ok: true, data: { cancelledCount: 1 } })),
      release: jest.fn(async () => ({ ok: true, data: { releasedCount: 1 } })),
    } as unknown as jest.Mocked<PocketAnydocNativeModule>;
    __setPocketAnydocNativeModuleForTests(nativeModule);
    const documentDraft = createCopiedNativeDocumentDraft('native-stop-document', {
      pickerUri: 'content://documents/native-stop-document.docx',
      fileName: 'native-stop-document.docx',
      displayName: 'Stop native preparation.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    let sendPromise: Promise<void> | undefined;

    act(() => {
      sendPromise = getSession()?.appendUserMessage('', {
        documentAttachmentDrafts: [documentDraft],
      });
    });
    await waitFor(() => {
      expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(1);
    });
    const requestId = nativeModule.prepareDocument.mock.calls[0][0].requestId;

    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = getSession()?.stopGeneration();
    });
    expect(nativeModule.cancel).toHaveBeenCalledWith(requestId);

    prepareResult.resolve({
      ok: true,
      data: {
        handle: 'stale-success-handle',
        canonicalFormat: 'docx',
        parserId: 'anydoc',
        parserVersion: '0.1.7',
        exactAnyDocCommit: '4a45addbd607e8b59f0c263bca26aab228e10370',
        sourceByteCount: 128,
        sourceCharCount: 15,
        contentSha256: 'e'.repeat(64),
        chunkCount: 1,
        assetCount: 0,
        warnings: [],
      },
    });
    await act(async () => {
      await stopPromise;
      await sendPromise;
    });
    await waitFor(() => {
      expect(nativeModule.release).toHaveBeenCalledWith('stale-success-handle');
    });

    expect(nativeModule.selectContext).not.toHaveBeenCalled();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
  });

  it('cancels in-flight native asset materialization synchronously and releases its lease', async () => {
    const getSession = renderHookHarness();
    const materializeResult = createDeferred<unknown>();
    const nativeModule = createDocumentAssetNativeModule(['image/png']);
    nativeModule.materializeAsset.mockImplementation(() => materializeResult.promise);
    __setPocketAnydocNativeModuleForTests(nativeModule);
    const documentDraft = createCopiedNativeDocumentDraft('native-materialize-stop', {
      pickerUri: 'content://documents/native-materialize-stop.docx',
      fileName: 'native-materialize-stop.docx',
      displayName: 'Stop native asset.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const readiness: MultimodalReadinessState = {
      modelId: 'author/model-q4',
      status: 'ready',
      support: ['vision'],
      checkedAt: 1,
    };
    const copyImageSpy = jest.spyOn(chatAttachmentStorageService, 'copyImageAssetToDraft');
    let sendPromise: Promise<void> | undefined;

    try {
      act(() => {
        sendPromise = getSession()?.appendUserMessage('Use the embedded image', {
          documentAttachmentDrafts: [documentDraft],
          multimodalReadiness: readiness,
        });
      });
      await waitFor(() => {
        expect(nativeModule.materializeAsset).toHaveBeenCalledTimes(1);
      });
      const requestId = nativeModule.materializeAsset.mock.calls[0][0].requestId;

      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = getSession()?.stopGeneration();
      });
      expect(nativeModule.cancel).toHaveBeenCalledWith(requestId);
      materializeResult.resolve({
        ok: true,
        data: {
          assetId: 0,
          mediaType: 'image/png',
          byteLength: 512,
          sha256: '0'.repeat(64),
          width: 32,
          height: 24,
          localUri: `file:///data/user/0/com.pocket/cache/pocket-anydoc-assets/${'0'.repeat(32)}.png`,
        },
      });
      await act(async () => {
        await stopPromise;
        await sendPromise;
      });

      expect(nativeModule.release).toHaveBeenCalledWith('asset-warning-handle');
      expect(copyImageSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(useChatStore.getState()).toEqual(expect.objectContaining({
        activeThreadId: null,
        threads: {},
      }));
    } finally {
      copyImageSpy.mockRestore();
    }
  });

  it('discards a copied document image that resolves after cancellation detaches its owner', async () => {
    const getSession = renderHookHarness();
    const nativeModule = createDocumentAssetNativeModule(['image/png']);
    __setPocketAnydocNativeModuleForTests(nativeModule);
    const documentDraft = createCopiedNativeDocumentDraft('copy-materialize-stop', {
      pickerUri: 'content://documents/copy-materialize-stop.docx',
      fileName: 'copy-materialize-stop.docx',
      displayName: 'Stop copied asset.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const readiness: MultimodalReadinessState = {
      modelId: 'author/model-q4',
      status: 'ready',
      support: ['vision'],
      checkedAt: 1,
    };
    const copiedDraft: AttachmentDraft = {
      id: 'late-copied-document-image',
      pickerUri: `file:///data/user/0/com.pocket/cache/pocket-anydoc-assets/${'0'.repeat(32)}.png`,
      previewUri: 'test-dir/chat-attachments/late-copied-document-image.png',
      localUri: 'test-dir/chat-attachments/late-copied-document-image.png',
      pathCategory: 'chat_attachment',
      fileName: 'late-copied-document-image.png',
      mediaType: 'image/png',
      size: 512,
      width: 32,
      height: 24,
      copyStatus: 'copied',
    };
    const copyResult = createDeferred<AttachmentDraft>();
    const copyImageSpy = jest.spyOn(chatAttachmentStorageService, 'copyImageAssetToDraft')
      .mockReturnValue(copyResult.promise);
    const discardDraftSpy = jest.spyOn(chatAttachmentStorageService, 'discardDraft')
      .mockResolvedValue(undefined);
    const discardDraftsSpy = jest.spyOn(chatAttachmentStorageService, 'discardDrafts')
      .mockResolvedValue(undefined);
    let sendPromise: Promise<void> | undefined;

    try {
      act(() => {
        sendPromise = getSession()?.appendUserMessage('Use the copied image', {
          documentAttachmentDrafts: [documentDraft],
          multimodalReadiness: readiness,
        });
      });
      await waitFor(() => {
        expect(copyImageSpy).toHaveBeenCalledTimes(1);
      });

      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = getSession()?.stopGeneration();
      });
      expect(discardDraftSpy).not.toHaveBeenCalled();

      copyResult.resolve(copiedDraft);
      await act(async () => {
        await stopPromise;
        await sendPromise;
      });
      await waitFor(() => {
        expect(discardDraftSpy).toHaveBeenCalledWith(expect.objectContaining({
          id: copiedDraft.id,
          localUri: copiedDraft.localUri,
          source: 'derived_processor',
          derivedFromAttachmentId: documentDraft.id,
          derivedFromAssetId: 0,
        }));
      });

      expect(nativeModule.release).toHaveBeenCalledWith('asset-warning-handle');
      expect(discardDraftsSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(useChatStore.getState()).toEqual(expect.objectContaining({
        activeThreadId: null,
        threads: {},
      }));
    } finally {
      discardDraftsSpy.mockRestore();
      discardDraftSpy.mockRestore();
      copyImageSpy.mockRestore();
    }
  });

  it('resolves each stable retained attachment URI once and reuses the prepared payload for completion', async () => {
    const getSession = renderHookHarness();
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(1900);

    let retainedImageChecks = 0;
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => {
      if (uri.includes('draft-image-1.jpg')) {
        retainedImageChecks += 1;
      }

      return { exists: true, size: 123_456 };
    });
    const tokenCountSnapshots: Array<{
      attachmentChecks: number;
      mediaPaths: string[];
    }> = [];
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => {
        tokenCountSnapshots.push({
          attachmentChecks: retainedImageChecks,
          mediaPaths: messages.flatMap((message) => message.mediaPaths ?? []),
        });
        return messages.flatMap((message) => message.mediaPaths ?? []).length > 0 ? 900 : 100;
      },
    );

    await act(async () => {
      await getSession()?.appendUserMessage('Follow up using the same image', {
        multimodalReadiness: { ...readyVision, checkedAt: 2 },
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    const completionMediaPaths = completionCall?.messages.flatMap((message: any) => message.mediaPaths ?? []);
    expect(retainedImageChecks).toBe(1);
    expect(completionMediaPaths).toEqual(['test-dir/chat-attachments/draft-image-1.jpg']);
    expect(tokenCountSnapshots.some((snapshot) => (
      snapshot.attachmentChecks === 1
    ))).toBe(true);
    const performanceSnapshot = performanceMonitor.snapshot();
    expect(performanceSnapshot.events.map((event) => event.name)).toEqual(expect.arrayContaining([
      'chat.prompt.total',
      'chat.prompt.attachments',
      'chat.prompt.tokenize',
      'chat.prompt.finalize',
    ]));
    expect(performanceSnapshot.events.some((event) => (
      event.name === 'chat.prompt.total'
      && event.meta?.attachmentLookups === 1
    ))).toBe(true);
    expect(JSON.stringify(performanceSnapshot)).not.toContain('test-dir/chat-attachments');
    expect(completionCall?.params.n_predict).toBe(1024);
  });

  it('reserves foreground prompt work before validating draft attachments', async () => {
    const events: string[] = [];
    const releases: jest.Mock[] = [];
    let resolveAttachmentCheck: (() => void) | undefined;
    (llmEngineService.beginPromptPreparation as jest.Mock).mockImplementation(() => {
      events.push('reserve');
      const release = jest.fn(() => events.push('release'));
      releases.push(release);
      return release;
    });
    (FileSystem.getInfoAsync as jest.Mock)
      .mockImplementationOnce(() => {
        events.push('attachment_check');
        return new Promise((resolve) => {
          resolveAttachmentCheck = () => resolve({ exists: true, size: 123_456 });
        });
      })
      .mockResolvedValue({ exists: true, size: 123_456 });
    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Reserve before attachment work', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });

    await waitFor(() => {
      expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(1);
    });
    expect(events).toEqual(['reserve', 'attachment_check']);
    expect(llmEngineService.countPromptTokens).not.toHaveBeenCalled();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();

    await act(async () => {
      resolveAttachmentCheck?.();
      await sendPromise;
    });

    expect(llmEngineService.beginPromptPreparation).toHaveBeenCalledTimes(2);
    expect(releases).toHaveLength(2);
    expect(releases.every((release) => release.mock.calls.length === 1)).toBe(true);
    expect(events.indexOf('reserve')).toBeLessThan(events.indexOf('attachment_check'));
  });

  it('does not append after prompt semantics change during draft validation', async () => {
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Existing prompt');
    });

    const thread = useChatStore.getState().getActiveThread()!;
    const messageIdsBefore = thread.messages.map((message) => message.id);
    let resolveAttachmentCheck: (() => void) | undefined;
    (FileSystem.getInfoAsync as jest.Mock).mockImplementationOnce(() => new Promise((resolve) => {
      resolveAttachmentCheck = () => resolve({ exists: true, size: 123_456 });
    }));
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    let sendPromise: Promise<void> | undefined;
    let thrown: unknown;

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Must not be appended', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });
    await waitFor(() => {
      expect(FileSystem.getInfoAsync).toHaveBeenCalled();
    });

    act(() => {
      useChatStore.getState().updateThreadPresetSnapshot(
        thread.id,
        'preset-during-attachment-validation',
        {
          id: 'preset-during-attachment-validation',
          name: 'Changed during validation',
          systemPrompt: 'Use the new semantics.',
        },
      );
    });
    await act(async () => {
      resolveAttachmentCheck?.();
      try {
        await sendPromise;
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({ code: 'action_failed' }));
    expect(useChatStore.getState().getThread(thread.id)?.messages.map((message) => message.id))
      .toEqual(messageIdsBefore);
    expect(llmEngineService.countPromptTokens).not.toHaveBeenCalled();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it.each([
    ['engine unload', { status: EngineStatus.IDLE, activeModelId: undefined }, 'context-generation:2\u0001none'],
    ['model replacement', { status: EngineStatus.READY, activeModelId: 'author/model-q8' }, 'context-generation:2\u0001author/model-q8'],
  ])('does not append after %s during draft validation', async (
    _label,
    nextEngineState,
    nextContextIdentity,
  ) => {
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Existing prompt');
    });

    const thread = useChatStore.getState().getActiveThread()!;
    const messageIdsBefore = thread.messages.map((message) => message.id);
    let resolveAttachmentCheck: (() => void) | undefined;
    (FileSystem.getInfoAsync as jest.Mock).mockImplementationOnce(() => new Promise((resolve) => {
      resolveAttachmentCheck = () => resolve({ exists: true, size: 123_456 });
    }));
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    let sendPromise: Promise<void> | undefined;
    let thrown: unknown;

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Must not survive engine replacement', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });
    await waitFor(() => {
      expect(FileSystem.getInfoAsync).toHaveBeenCalled();
    });

    (llmEngineService.getState as jest.Mock).mockReturnValue(nextEngineState);
    (llmEngineService.getPromptContextIdentity as jest.Mock).mockReturnValue(nextContextIdentity);
    await act(async () => {
      resolveAttachmentCheck?.();
      try {
        await sendPromise;
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({ code: 'engine_not_ready' }));
    expect(useChatStore.getState().getThread(thread.id)?.messages.map((message) => message.id))
      .toEqual(messageIdsBefore);
    expect(llmEngineService.countPromptTokens).not.toHaveBeenCalled();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it('rejects a latest attachment removed after tokenization before native completion starts', async () => {
    const getSession = renderHookHarness();
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    let attachmentExists = true;
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async () => ({
      exists: attachmentExists,
      size: 123_456,
    }));
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => {
        attachmentExists = false;
        return estimateLlmMessagesTokens(messages as any);
      },
    );

    let thrown: unknown;
    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Describe this image', {
          attachmentDrafts: [copiedDraftImageAttachment],
          multimodalReadiness: readyVision,
        });
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({ code: 'chat_attachment_missing' }));
    expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
    expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(2);
    expect((FileSystem.getInfoAsync as jest.Mock).mock.calls.map(([uri]) => uri)).toEqual([
      copiedDraftImageAttachment.localUri,
      copiedDraftImageAttachment.localUri,
    ]);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it('stops attachment preparation without starting further tokenizer or completion work', async () => {
    const getSession = renderHookHarness();
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockClear();

    let retainedImageChecks = 0;
    let stopPromise: Promise<void> | undefined;
    let tokenizerCallsAtStop = 0;
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => {
      if (uri.includes('draft-image-1.jpg')) {
        retainedImageChecks += 1;
        tokenizerCallsAtStop = (llmEngineService.countPromptTokens as jest.Mock).mock.calls.length;
        (llmEngineService.getState as jest.Mock).mockReturnValue({
          status: EngineStatus.IDLE,
          activeModelId: 'author/model-q4',
        });
        stopPromise = getSession()?.stopGeneration();
        await stopPromise;
        return { exists: true, size: 123_456 };
      }

      return { exists: true, size: 123_456 };
    });
    await act(async () => {
      await getSession()?.appendUserMessage('Follow up using the same image', {
        multimodalReadiness: { ...readyVision, checkedAt: 2 },
      });
      await stopPromise;
    });

    expect(retainedImageChecks).toBe(1);
    expect(llmEngineService.stopCompletion).toHaveBeenCalled();
    expect(llmEngineService.countPromptTokens).toHaveBeenCalledTimes(tokenizerCallsAtStop);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    const stoppedThread = useChatStore.getState().getActiveThread()!;
    expect(stoppedThread.status).toBe('stopped');
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
    expectNoStreamingProgressArtifacts(stoppedThread.id);
  });

  it('stops scheduling filesystem lookups after candidate attachment preparation is cancelled', async () => {
    const expectedConcurrentLookups = 8;
    const threadId = 'thread-cancel-window-attachments';
    const messageId = 'message-many-documents';
    const documentAttachments: ChatAttachment[] = Array.from({ length: 32 }, (_, index) => ({
      id: `document-${index}`,
      kind: 'document',
      state: 'ready',
      threadId,
      messageId,
      localUri: `test-dir/chat-attachments/document-${index}.txt`,
      pathCategory: 'chat_attachment',
      fileName: `document-${index}.txt`,
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: index + 1,
      document: {
        processorId: 'document-text',
        processorVersion: 1,
        extractedCharCount: 16,
        isScanned: false,
      },
    }));
    useChatStore.setState({
      threads: {
        [threadId]: {
          id: threadId,
          title: 'Cancellation window',
          modelId: 'author/model-q4',
          presetId: 'preset-1',
          presetSnapshot: {
            id: 'preset-1',
            name: 'Helpful Assistant',
            systemPrompt: 'Be concise.',
          },
          paramsSnapshot: {
            temperature: 0.7,
            topP: 0.9,
            maxTokens: 256,
            seed: null,
          },
          messages: [{
            id: messageId,
            role: 'user',
            content: 'Use the retained documents.',
            createdAt: 1,
            state: 'complete',
            kind: 'message',
            modelId: 'author/model-q4',
            attachments: documentAttachments,
            contentParts: [{ type: 'text', text: 'Retained document content.' }],
          }],
          createdAt: 1,
          updatedAt: 1,
          status: 'idle',
        },
      },
      activeThreadId: threadId,
    });
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(8_192);
    const releaseLookups: Array<() => void> = [];
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(() => new Promise((resolve) => {
      releaseLookups.push(() => resolve({ exists: true, size: 128 }));
    }));
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;

    act(() => {
      sendPromise = getSession()?.appendUserMessage('Cancel this preparation');
    });
    await waitFor(() => {
      expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(expectedConcurrentLookups);
    });
    const tokenizerCallsAtCancellation = (llmEngineService.countPromptTokens as jest.Mock).mock.calls.length;

    await act(async () => {
      const stopPromise = getSession()?.stopGeneration();
      releaseLookups.splice(0).forEach((release) => release());
      await stopPromise;
      await sendPromise;
    });

    expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(expectedConcurrentLookups);
    expect(llmEngineService.countPromptTokens).toHaveBeenCalledTimes(tokenizerCallsAtCancellation);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
  });

  it('uses estimated media prompt tokens while fitting an image prompt with room to spare', async () => {
    const chatState = useChatStore.getState();
    const threadId = chatState.createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });

    for (let index = 0; index < 4; index += 1) {
      chatState.appendMessage(threadId, {
        id: `history-${index + 1}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `Earlier chat turn ${index + 1}`,
        createdAt: index + 1,
        state: 'complete',
        kind: 'message',
        modelId: 'author/model-q4',
      });
    }
    chatState.setActiveThread(threadId);
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(2300);
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => messages.reduce(
        (total, message) => total + (message.role === 'system' ? 20 : 80),
        0,
      ) + messages.flatMap((message) => message.mediaPaths ?? []).length * 700,
    );
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this new image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });

    const countCalls = (llmEngineService.countPromptTokens as jest.Mock).mock.calls;
    const generationCountCalls = countCalls.filter(([call]) => !call.messages.some(
      (message: any) => message.role === 'assistant' && message.content === 'Hello back',
    ));
    const mediaAwareCountCalls = generationCountCalls.filter(([call]) => (
      call.messages.flatMap((message: any) => message.mediaPaths ?? []).length > 0
    ));
    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];

    expect(generationCountCalls.filter(([call]) => (
      call.messages.some((message: any) => message.content === 'Describe this new image')
      && call.messages.flatMap((message: any) => message.mediaPaths ?? []).length === 0
    )).length).toBeGreaterThan(0);
    expect(mediaAwareCountCalls).toHaveLength(0);
    expect(completionCall?.messages.map((message: any) => message.content)).toEqual([
      'Be concise.',
      'Earlier chat turn 1',
      'Earlier chat turn 2',
      'Earlier chat turn 3',
      'Earlier chat turn 4',
      'Describe this new image',
    ]);
    expect(completionCall?.messages.at(-1)?.mediaPaths).toEqual(['test-dir/chat-attachments/draft-image-1.jpg']);
  });

  it('runs one exact native media prompt recount for an image-only prompt near the context limit', async () => {
    const chatState = useChatStore.getState();
    const threadId = chatState.createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });

    for (let index = 0; index < 4; index += 1) {
      chatState.appendMessage(threadId, {
        id: `history-${index + 1}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `Earlier chat turn ${index + 1}`,
        createdAt: index + 1,
        state: 'complete',
        kind: 'message',
        modelId: 'author/model-q4',
      });
    }
    chatState.setActiveThread(threadId);
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(1600);
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: any[] }) => messages.reduce(
        (total, message) => total + (message.role === 'system'
          ? 20
          : message.content.trim().length > 0
            ? 80
            : 30),
        0,
      ) + messages.flatMap((message) => message.mediaPaths ?? []).length * 700,
    );
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });

    const countCalls = (llmEngineService.countPromptTokens as jest.Mock).mock.calls;
    const generationCountCalls = countCalls.filter(([call]) => !call.messages.some(
      (message: any) => message.role === 'assistant' && message.content === 'Hello back',
    ));
    const mediaAwareCountCalls = generationCountCalls.filter(([call]) => (
      call.messages.flatMap((message: any) => message.mediaPaths ?? []).length > 0
    ));
    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];

    expect(generationCountCalls.filter(([call]) => (
      call.messages.some((message: any) => message.role === 'user' && message.content === '')
      && call.messages.flatMap((message: any) => message.mediaPaths ?? []).length === 0
    )).length).toBeGreaterThan(0);
    expect(mediaAwareCountCalls).toHaveLength(1);
    expect(mediaAwareCountCalls.every(([call]) => (
      call.messages.flatMap((message: any) => message.mediaPaths ?? []).join('|') === 'test-dir/chat-attachments/draft-image-1.jpg'
    ))).toBe(true);
    expect(completionCall?.messages.map((message: any) => message.content)).toEqual([
      'Be concise.',
      '',
    ]);
    expect(completionCall?.messages.at(-1)?.mediaPaths).toEqual(['test-dir/chat-attachments/draft-image-1.jpg']);
  });

  it('strips retained historical images for failed-readiness text-only sends without mutating storage', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });

    const persistedAttachmentBefore = useChatStore.getState().getActiveThread()?.messages[0]?.attachments;
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => ({
      exists: !uri.includes('draft-image-1.jpg'),
      size: 123_456,
    }));

    await act(async () => {
      await getSession()?.appendUserMessage('Continue with text only', {
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'failed',
          support: [],
          checkedAt: 2,
          failureReason: 'projector_missing',
        },
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    expect(completionCall?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: 'Describe this image',
        }),
        expect.objectContaining({
          role: 'user',
          content: 'Continue with text only',
        }),
      ]),
    );
    expect(completionCall?.messages.flatMap((message: any) => message.mediaPaths ?? [])).toEqual([]);
    expect(completionCall?.messages.flatMap((message: any) => [
      ...(message.mediaPaths ?? []),
      ...(message.attachments ?? []),
    ])).toEqual([]);
    expect((llmEngineService.countPromptTokens as jest.Mock).mock.calls.some(([call]) => (
      call.messages.some((message: any) => message.content === 'Continue with text only')
      && call.messages.flatMap((message: any) => [
        ...(message.mediaPaths ?? []),
        ...(message.attachments ?? []),
      ]).length === 0
    ))).toBe(true);
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
    expect(useChatStore.getState().getActiveThread()?.messages[0]?.attachments).toBe(persistedAttachmentBefore);
  });

  it('throws chat_attachment_missing for missing latest draft image before appending', async () => {
    const onUserMessageAppended = jest.fn();
    const chatState = useChatStore.getState();
    const createThreadSpy = jest.spyOn(chatState, 'createThread');
    const appendMessageSpy = jest.spyOn(chatState, 'appendMessage');
    const createAssistantPlaceholderSpy = jest.spyOn(chatState, 'createAssistantPlaceholder');
    const getSession = renderHookHarness();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false });
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getSession()?.appendUserMessage('Describe this image', {
            attachmentDrafts: [copiedDraftImageAttachment],
            multimodalReadiness: {
              modelId: 'author/model-q4',
              status: 'ready',
              support: ['vision'],
              checkedAt: 1,
            },
            onUserMessageAppended,
          });
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(expect.objectContaining({
        code: 'chat_attachment_missing',
        details: expect.objectContaining({
          attachmentId: copiedDraftImageAttachment.id,
          attachmentIds: [copiedDraftImageAttachment.id],
        }),
      }));
      expect(createThreadSpy).not.toHaveBeenCalled();
      expect(appendMessageSpy).not.toHaveBeenCalled();
      expect(createAssistantPlaceholderSpy).not.toHaveBeenCalled();
      expect(onUserMessageAppended).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(useChatStore.getState().getConversationIndex()).toHaveLength(0);
    } finally {
      createThreadSpy.mockRestore();
      appendMessageSpy.mockRestore();
      createAssistantPlaceholderSpy.mockRestore();
    }
  });

  it('rechecks latest active multimodal readiness before mutating attached sends', async () => {
    const onUserMessageAppended = jest.fn();
    const chatState = useChatStore.getState();
    const createThreadSpy = jest.spyOn(chatState, 'createThread');
    const appendMessageSpy = jest.spyOn(chatState, 'appendMessage');
    const createAssistantPlaceholderSpy = jest.spyOn(chatState, 'createAssistantPlaceholder');
    const getSession = renderHookHarness();
    const staleReadinessError = new AppError('multimodal_not_ready', 'Vision chat is not ready for image attachments.');
    (llmEngineService.assertActiveMultimodalReadyForMediaPaths as jest.Mock).mockImplementationOnce(() => {
      throw staleReadinessError;
    });
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getSession()?.appendUserMessage('Describe this image', {
            attachmentDrafts: [copiedDraftImageAttachment],
            multimodalReadiness: {
              modelId: 'author/model-q4',
              status: 'ready',
              support: ['vision'],
              checkedAt: 1,
            },
            onUserMessageAppended,
          });
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toBe(staleReadinessError);
      expect(llmEngineService.assertActiveMultimodalReadyForMediaPaths).toHaveBeenCalledWith(expect.objectContaining({
        mediaPaths: [copiedDraftImageAttachment.localUri],
        mediaPathOccurrenceCount: 1,
        expectedModelId: 'author/model-q4',
      }));
      expect(createThreadSpy).not.toHaveBeenCalled();
      expect(appendMessageSpy).not.toHaveBeenCalled();
      expect(createAssistantPlaceholderSpy).not.toHaveBeenCalled();
      expect(onUserMessageAppended).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(useChatStore.getState().getConversationIndex()).toHaveLength(0);
    } finally {
      createThreadSpy.mockRestore();
      appendMessageSpy.mockRestore();
      createAssistantPlaceholderSpy.mockRestore();
    }
  });

  it('sends text without materializing failed-only draft images', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Send text despite failed image', {
        attachmentDrafts: [failedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });

    const thread = useChatStore.getState().getActiveThread();
    expect(thread?.messages[0]).toEqual(expect.objectContaining({
      role: 'user',
      content: 'Send text despite failed image',
    }));
    expect(thread?.messages[0]?.attachments).toBeUndefined();
    expect(llmEngineService.chatCompletion).toHaveBeenCalled();
    expect(llmEngineService.assertActiveMultimodalReadyForMediaPaths).not.toHaveBeenCalled();
  });

  it('materializes only copied drafts when failed drafts are mixed in', async () => {
    const getSession = renderHookHarness();
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };

    await act(async () => {
      await getSession()?.appendUserMessage('Describe copied image only', {
        attachmentDrafts: [copiedDraftImageAttachment, failedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    const thread = useChatStore.getState().getActiveThread();
    const userMessage = thread?.messages[0];
    expect(userMessage?.attachments).toEqual([
      expect.objectContaining({
        id: copiedDraftImageAttachment.id,
        localUri: copiedDraftImageAttachment.localUri,
      }),
    ]);
    expect(llmEngineService.assertActiveMultimodalReadyForMediaPaths).toHaveBeenCalledWith(expect.objectContaining({
      mediaPaths: [copiedDraftImageAttachment.localUri],
      mediaPathOccurrenceCount: 1,
      multimodalReadiness: readyVision,
      expectedModelId: 'author/model-q4',
    }));
  });

  it.each([
    ['pending', draftImageAttachment, 'chat_attachment_not_ready'],
  ] as const)('throws %s draft image error before appending', async (_label, draft, expectedCode) => {
    const onUserMessageAppended = jest.fn();
    const chatState = useChatStore.getState();
    const createThreadSpy = jest.spyOn(chatState, 'createThread');
    const appendMessageSpy = jest.spyOn(chatState, 'appendMessage');
    const createAssistantPlaceholderSpy = jest.spyOn(chatState, 'createAssistantPlaceholder');
    const getSession = renderHookHarness();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getSession()?.appendUserMessage('Describe this image', {
            attachmentDrafts: [draft as AttachmentDraft],
            multimodalReadiness: {
              modelId: 'author/model-q4',
              status: 'ready',
              support: ['vision'],
              checkedAt: 1,
            },
            onUserMessageAppended,
          });
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(expect.objectContaining({ code: expectedCode }));
      expect(createThreadSpy).not.toHaveBeenCalled();
      expect(appendMessageSpy).not.toHaveBeenCalled();
      expect(createAssistantPlaceholderSpy).not.toHaveBeenCalled();
      expect(onUserMessageAppended).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(llmEngineService.countPromptTokens).not.toHaveBeenCalled();
      expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
      expect(useChatStore.getState().getConversationIndex()).toHaveLength(0);
    } finally {
      createThreadSpy.mockRestore();
      appendMessageSpy.mockRestore();
      createAssistantPlaceholderSpy.mockRestore();
    }
  });

  it('retains historical images for a vision-ready text-only follow-up without mutating storage', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });

    const persistedAttachmentBefore = useChatStore.getState().getActiveThread()?.messages[0]?.attachments;
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size: 123_456 });

    await act(async () => {
      await getSession()?.appendUserMessage('Continue with text only', {
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 2,
        },
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    expect(FileSystem.getInfoAsync).toHaveBeenCalledWith('test-dir/chat-attachments/draft-image-1.jpg');
    expect(completionCall?.messages.flatMap((message: any) => message.mediaPaths ?? [])).toEqual([
      'test-dir/chat-attachments/draft-image-1.jpg',
    ]);
    expect(completionCall?.messages.flatMap((message: any) => [
      ...(message.mediaPaths ?? []),
      ...(message.attachments ?? []),
    ])).toEqual([
      'test-dir/chat-attachments/draft-image-1.jpg',
      expect.objectContaining({
        id: 'draft-image-1',
        localUri: 'test-dir/chat-attachments/draft-image-1.jpg',
      }),
    ]);
    expect(useChatStore.getState().getActiveThread()?.messages[0]?.attachments).toBe(persistedAttachmentBefore);
  });

  it('caps retained inference images to the latest four attachments before validating files', async () => {
    const chatState = useChatStore.getState();
    const threadId = chatState.createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });
    chatState.appendMessage(threadId, {
      id: 'message-old-images',
      role: 'user',
      content: 'Older images',
      createdAt: 1,
      state: 'complete',
      kind: 'message',
      modelId: 'author/model-q4',
      attachments: Array.from({ length: 3 }, (_, index) => ({
        ...copiedImageAttachment,
        id: `old-image-${index + 1}`,
        threadId,
        messageId: 'message-old-images',
        localUri: `test-dir/chat-attachments/old-image-${index + 1}.jpg`,
        fileName: `old-image-${index + 1}.jpg`,
      })),
    });
    chatState.setActiveThread(threadId);
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(8192);
    const latestDrafts = Array.from({ length: 4 }, (_, index) => ({
      ...copiedDraftImageAttachment,
      id: `latest-draft-${index + 1}`,
      pickerUri: `ph://latest-${index + 1}`,
      previewUri: `test-dir/chat-attachments/latest-${index + 1}.jpg`,
      localUri: `test-dir/chat-attachments/latest-${index + 1}.jpg`,
      fileName: `latest-${index + 1}.jpg`,
    }));
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size: 123_456 });
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Use these latest images', {
        attachmentDrafts: latestDrafts,
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 3,
        },
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    const mediaPaths = completionCall?.messages.flatMap((message: any) => message.mediaPaths ?? []);
    expect(mediaPaths).toEqual([
      'test-dir/chat-attachments/latest-1.jpg',
      'test-dir/chat-attachments/latest-2.jpg',
      'test-dir/chat-attachments/latest-3.jpg',
      'test-dir/chat-attachments/latest-4.jpg',
    ]);
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalledWith('test-dir/chat-attachments/old-image-1.jpg');
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalledWith('test-dir/chat-attachments/old-image-2.jpg');
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalledWith('test-dir/chat-attachments/old-image-3.jpg');
    expect(useChatStore.getState().getThread(threadId)?.messages[0]?.attachments).toHaveLength(3);
  });

  it('omits missing retained historical images from vision-ready text follow-ups without mutating storage', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });

    const persistedAttachmentBefore = useChatStore.getState().getActiveThread()?.messages[0]?.attachments;
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => ({
      exists: !uri.includes('draft-image-1.jpg'),
      size: 123_456,
    }));

    await act(async () => {
      await getSession()?.appendUserMessage('Continue without the missing image file', {
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 2,
        },
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    expect(FileSystem.getInfoAsync).toHaveBeenCalledWith('test-dir/chat-attachments/draft-image-1.jpg');
    expect(completionCall?.messages.flatMap((message: any) => message.mediaPaths ?? [])).toEqual([]);
    expect((llmEngineService.countPromptTokens as jest.Mock).mock.calls.some(([call]) => (
      call.messages.some((message: any) => message.content === 'Continue without the missing image file')
      && call.messages.flatMap((message: any) => message.mediaPaths ?? []).length === 0
    ))).toBe(true);
    expect(useChatStore.getState().getActiveThread()?.messages[0]?.attachments).toBe(persistedAttachmentBefore);
  });

  it('does not block a latest text-only prompt when an older retained image is missing', async () => {
    const chatState = useChatStore.getState();
    const threadId = chatState.createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });

    chatState.appendMessage(threadId, {
      id: 'message-old-image-outside',
      role: 'user',
      content: 'Old image outside the retained window',
      createdAt: 1,
      state: 'complete',
      kind: 'message',
      modelId: 'author/model-q4',
      attachments: [{
        ...copiedImageAttachment,
        id: 'old-image-outside',
        threadId,
        messageId: 'message-old-image-outside',
        localUri: 'test-dir/chat-attachments/missing-outside.jpg',
      }],
    });
    chatState.appendMessage(threadId, {
      id: 'message-large-assistant',
      role: 'assistant',
      content: 'older assistant '.repeat(400),
      createdAt: 2,
      state: 'complete',
      kind: 'message',
      modelId: 'author/model-q4',
    });
    chatState.setActiveThread(threadId);
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(256);
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false });
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Fresh short text', {
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 3,
        },
      });
    });

    expect(FileSystem.getInfoAsync).not.toHaveBeenCalledWith('test-dir/chat-attachments/missing-outside.jpg');
    expect(llmEngineService.chatCompletion).toHaveBeenCalled();
    expect(useChatStore.getState().getThread(threadId)?.messages[0]?.attachments?.[0]?.localUri)
      .toBe('test-dir/chat-attachments/missing-outside.jpg');
  });

  it('never resolves attachments from 900 messages outside the conservative inference window', async () => {
    const threadId = 'thread-window-first-attachments';
    const messages = Array.from({ length: 1_000 }, (_, index) => {
      const messageId = `window-message-${index}`;
      const hasTruncatedAttachment = index < 900;
      return {
        id: messageId,
        role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
        content: index < 900 ? `Old attachment turn ${index}` : `Retained tail turn ${index}`,
        createdAt: index + 1,
        state: 'complete' as const,
        kind: 'message' as const,
        modelId: 'author/model-q4',
        ...(hasTruncatedAttachment
          ? {
              attachments: [{
                ...copiedImageAttachment,
                id: `truncated-attachment-${index}`,
                threadId,
                messageId,
                localUri: `test-dir/chat-attachments/truncated-${index}.jpg`,
                fileName: `truncated-${index}.jpg`,
              }],
            }
          : null),
      };
    });

    useChatStore.setState({
      threads: {
        [threadId]: {
          id: threadId,
          title: 'Window-first attachments',
          modelId: 'author/model-q4',
          presetId: 'preset-1',
          presetSnapshot: {
            id: 'preset-1',
            name: 'Helpful Assistant',
            systemPrompt: 'Be concise.',
          },
          paramsSnapshot: {
            temperature: 0.7,
            topP: 0.9,
            maxTokens: 64,
            seed: null,
          },
          messages,
          createdAt: 1,
          updatedAt: 1_000,
          status: 'idle',
        },
      },
      activeThreadId: threadId,
    });
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(900);
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size: 123_456 });
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Fresh prompt at the retained tail', {
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    });

    const lookedUpUris = (FileSystem.getInfoAsync as jest.Mock).mock.calls.map(([uri]) => String(uri));
    const completionMessages = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0]?.messages ?? [];
    expect(lookedUpUris.some((uri) => uri.includes('/truncated-'))).toBe(false);
    expect(completionMessages.some((message: any) => message.content === 'Old attachment turn 899')).toBe(false);
    expect(completionMessages.at(-1)).toEqual(expect.objectContaining({
      role: 'user',
      content: 'Fresh prompt at the retained tail',
    }));
    expect(useChatStore.getState().getThread(threadId)?.messages[0]?.attachments?.[0]?.localUri)
      .toBe('test-dir/chat-attachments/truncated-0.jpg');
  });

  it('drops empty historical image-only turns when their retained image is missing', async () => {
    const chatState = useChatStore.getState();
    const threadId = chatState.createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });

    chatState.appendMessage(threadId, {
      id: 'message-image-only-missing',
      role: 'user',
      content: '',
      createdAt: 1,
      state: 'complete',
      kind: 'message',
      modelId: 'author/model-q4',
      attachments: [{
        ...copiedImageAttachment,
        id: 'image-only-missing',
        threadId,
        messageId: 'message-image-only-missing',
        localUri: 'test-dir/chat-attachments/missing-image-only.jpg',
      }],
    });
    chatState.setActiveThread(threadId);
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false });
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Fresh text after missing image-only turn', {
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 4,
        },
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    expect(FileSystem.getInfoAsync).toHaveBeenCalledWith('test-dir/chat-attachments/missing-image-only.jpg');
    expect(completionCall?.messages).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: '',
        }),
      ]),
    );
    expect(completionCall?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: 'Fresh text after missing image-only turn',
        }),
      ]),
    );
    expect(useChatStore.getState().getThread(threadId)?.messages[0]?.attachments?.[0]?.localUri)
      .toBe('test-dir/chat-attachments/missing-image-only.jpg');
  });

  it('drops assistant replies orphaned by missing historical image-only turns', async () => {
    const chatState = useChatStore.getState();
    const threadId = chatState.createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });

    chatState.appendMessage(threadId, {
      id: 'message-image-only-missing-with-reply',
      role: 'user',
      content: '',
      createdAt: 1,
      state: 'complete',
      kind: 'message',
      modelId: 'author/model-q4',
      attachments: [{
        ...copiedImageAttachment,
        id: 'image-only-missing-with-reply',
        threadId,
        messageId: 'message-image-only-missing-with-reply',
        localUri: 'test-dir/chat-attachments/missing-image-only-with-reply.jpg',
      }],
    });
    chatState.appendMessage(threadId, {
      id: 'assistant-orphaned-by-missing-image',
      role: 'assistant',
      content: 'This answer depended on the missing image.',
      createdAt: 2,
      state: 'complete',
      kind: 'message',
      modelId: 'author/model-q4',
    });
    chatState.setActiveThread(threadId);
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false });
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Fresh text after orphaned image reply', {
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          support: ['vision'],
          checkedAt: 4,
        },
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    expect(FileSystem.getInfoAsync).toHaveBeenCalledWith('test-dir/chat-attachments/missing-image-only-with-reply.jpg');
    expect(completionCall?.messages).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          content: 'This answer depended on the missing image.',
        }),
      ]),
    );
    expect(completionCall?.messages.filter((message: any) => message.role !== 'system').map((message: any) => message.role))
      .toEqual(['user']);
    expect(completionCall?.messages.at(-1)).toEqual(expect.objectContaining({
      role: 'user',
      content: 'Fresh text after orphaned image reply',
    }));
  });

  it('notifies when an attached user message is materialized before generation failures', async () => {
    const generationError = new Error('vision generation failed after append');
    const onUserMessageAppended = jest.fn();
    (llmEngineService.chatCompletion as jest.Mock).mockRejectedValueOnce(generationError);
    const getSession = renderHookHarness();
    let thrown: unknown;

    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Describe this image', {
          attachmentDrafts: [copiedDraftImageAttachment],
          multimodalReadiness: {
            modelId: 'author/model-q4',
            status: 'ready',
            support: ['vision'],
            checkedAt: 1,
          },
          onUserMessageAppended,
        });
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({
      code: 'action_failed',
      message: generationError.message,
    }));
    expect((thrown as { cause?: unknown } | undefined)?.cause).toBeUndefined();
    expect(onUserMessageAppended).toHaveBeenCalledWith(expect.objectContaining({
      role: 'user',
      content: 'Describe this image',
      attachments: [
        expect.objectContaining({
          id: 'draft-image-1',
          localUri: 'test-dir/chat-attachments/draft-image-1.jpg',
        }),
      ],
    }));
    expect(useChatStore.getState().getActiveThread()?.messages[0]).toEqual(expect.objectContaining({
      attachments: [
        expect.objectContaining({
          localUri: 'test-dir/chat-attachments/draft-image-1.jpg',
        }),
      ],
    }));
  });

  it('blocks image attachments before mutating chat state when vision is not ready', async () => {
    const getSession = renderHookHarness();

    await expect(act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'text_only',
          support: [],
          checkedAt: 1,
        },
      });
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
    });

    expect(useChatStore.getState().getConversationIndex()).toHaveLength(0);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it('blocks image attachments when ready vision state belongs to another model', async () => {
    const getSession = renderHookHarness();

    await expect(act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: {
          modelId: 'other/model',
          status: 'ready',
          support: ['vision'],
          checkedAt: 1,
        },
      });
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
    });

    expect(useChatStore.getState().getConversationIndex()).toHaveLength(0);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it('surfaces restart-required instead of model-not-loaded for a new thread when context recovery is terminal', async () => {
    // A terminal recovery detaches the engine into ERROR, so the realistic
    // state is ERROR + restart-required, not READY with a pending wait.
    (llmEngineService.getState as jest.Mock).mockReturnValue({
      status: EngineStatus.ERROR,
      activeModelId: null,
      loadProgress: 0,
      lastError: 'A detached model context is still owned by an unresponsive native operation',
    });
    (llmEngineService.hasActiveChatBlockingContextOperation as jest.Mock).mockReturnValue(true);
    (llmEngineService.assertContextRecoveryNotRequired as jest.Mock).mockImplementation(() => {
      throw new AppError(
        'engine_recovery_required',
        'A detached model context is still owned by an unresponsive native operation; restart the app to recover the engine',
      );
    });

    const getSession = renderHookHarness();

    await expect(act(async () => {
      await getSession()?.appendUserMessage('Send after terminal recovery');
    })).rejects.toMatchObject({
      code: 'engine_recovery_required',
    });

    expect(useChatStore.getState().getConversationIndex()).toHaveLength(0);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
  });

  it('surfaces restart-required instead of model-not-loaded for an existing thread when context recovery is terminal', async () => {
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Seed the conversation');
    });
    expect(useChatStore.getState().getConversationIndex()).toHaveLength(1);

    (llmEngineService.getState as jest.Mock).mockReturnValue({
      status: EngineStatus.ERROR,
      activeModelId: null,
      loadProgress: 0,
      lastError: 'A detached model context is still owned by an unresponsive native operation',
    });
    (llmEngineService.assertContextRecoveryNotRequired as jest.Mock).mockImplementation(() => {
      throw new AppError(
        'engine_recovery_required',
        'A detached model context is still owned by an unresponsive native operation; restart the app to recover the engine',
      );
    });

    await expect(act(async () => {
      await getSession()?.appendUserMessage('Send after terminal recovery');
    })).rejects.toMatchObject({
      code: 'engine_recovery_required',
    });

    // Only the seeding generation ran; the blocked send never reached the engine.
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it.each(['audio_decoder_memory_insufficient', 'video_decoder_busy', 'chat_attachment_missing'] as const)(
    'retains %s for translation when reopening the failed reply', async code => {
      (llmEngineService.chatCompletion as jest.Mock).mockRejectedValueOnce(new AppError(code, 'Decoder unavailable.'));
      const getSession = renderHookHarness();
      await act(async () => {
        await expect(getSession()?.appendUserMessage('Describe this clip')).rejects.toMatchObject({ code });
      });
      const thread = useChatStore.getState().getActiveThread();
      const failed = { role: 'assistant', state: 'error', errorCode: code };
      expect(thread?.messages.at(-1)).toMatchObject(failed);
      expect(readPersistedThreadRecord(thread?.id).thread?.messages?.at(-1)).toMatchObject(failed);
    },
  );

  it('persists errored generation terminal state into bounded storage', async () => {
    const generationError = new Error('native generation failed');
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Partial ');
        onToken?.('before failure');
        throw generationError;
      },
    );

    const getSession = renderHookHarness();
    let thrown: unknown;

    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Please fail durably');
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({
      code: 'action_failed',
      message: generationError.message,
    }));
    expect((thrown as { cause?: unknown } | undefined)?.cause).toBeUndefined();

    const thread = useChatStore.getState().getActiveThread();
    expect(thread).toEqual(expect.objectContaining({ status: 'error' }));
    expect(thread?.messages.at(-1)).toEqual(expect.objectContaining({
      role: 'assistant',
      content: 'Partial before failure',
      state: 'error',
      errorCode: 'generation_failed',
      errorMessage: 'native generation failed',
    }));

    const record = readPersistedThreadRecord(thread?.id);
    const persistedAssistant = record.thread?.messages?.at(-1);
    expect(record.thread?.status).toBe('error');
    expect(persistedAssistant).toEqual(expect.objectContaining({
      role: 'assistant',
      content: 'Partial before failure',
      state: 'error',
      errorCode: 'generation_failed',
      errorMessage: 'native generation failed',
    }));
    expect(record.thread?.messages?.some((message) => message.state === 'streaming')).toBe(false);
    expect(storage.getString('chat-store') ?? '').not.toContain('Partial before failure');
    expect(performanceMonitor.snapshot().counters).toEqual(expect.objectContaining({
      'chat.turn.finalize': 1,
      'chat.turn.storeMutations': 1,
      'chat.turn.persistenceTransactions': 1,
    }));
  });

  it('redacts native multimodal paths from persisted and thrown assistant generation errors', async () => {
    const rawErrorMessage = 'native multimodal failed for file:///data/user/0/com.pocket/cache/image.jpg while opening /data/user/0/com.pocket/files/projector.dat from C:\\Users\\tester\\Projector\\image.png';
    const generationError = new Error(rawErrorMessage);
    (llmEngineService.chatCompletion as jest.Mock).mockRejectedValueOnce(generationError);
    const getSession = renderHookHarness();
    let thrown: unknown;

    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Describe this image', {
          attachmentDrafts: [copiedDraftImageAttachment],
          multimodalReadiness: {
            modelId: 'author/model-q4',
            status: 'ready',
            support: ['vision'],
            checkedAt: 1,
          },
        });
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({
      code: 'action_failed',
      message: expect.stringContaining('[path]'),
    }));
    expect((thrown as { cause?: unknown } | undefined)?.cause).toBeUndefined();
    expect((thrown as Error | undefined)?.message).not.toContain('file://');
    expect((thrown as Error | undefined)?.message).not.toContain('/data/user');
    expect((thrown as Error | undefined)?.message).not.toContain('C:\\Users');
    expect(generationError.message).toBe(rawErrorMessage);

    const thread = useChatStore.getState().getActiveThread();
    const assistantMessage = thread?.messages.at(-1);
    expect(assistantMessage).toEqual(expect.objectContaining({
      role: 'assistant',
      state: 'error',
      errorCode: 'generation_failed',
      errorMessage: expect.stringContaining('[path]'),
    }));
    expect(assistantMessage?.errorMessage).not.toContain('file://');
    expect(assistantMessage?.errorMessage).not.toContain('/data/user');
    expect(assistantMessage?.errorMessage).not.toContain('C:\\Users');
    expect(assistantMessage?.errorMessage).not.toContain('Projector');

    const record = readPersistedThreadRecord(thread?.id);
    const serializedRecord = JSON.stringify(record);
    const persistedAssistant = record.thread?.messages?.at(-1);
    expect(persistedAssistant).toEqual(expect.objectContaining({
      role: 'assistant',
      state: 'error',
      errorCode: 'generation_failed',
      errorMessage: assistantMessage?.errorMessage,
    }));
    expect(serializedRecord).not.toContain('file://');
    expect(serializedRecord).not.toContain('/data/user');
    expect(serializedRecord).not.toContain('C:\\Users');
    expect(serializedRecord).not.toContain('Projector');
  });

  it('blocks sending before persisted chat mutations when private storage is unavailable', async () => {
    const blockedHealth = {
      status: 'blocked',
      reason: 'encrypted_open_failed',
      retryable: true,
      requiresExplicitReset: false,
      messageKey: 'storage.private.encryptedOpenFailed',
      lastUpdatedAt: 123,
    };
    (isPrivateStorageWritable as jest.Mock).mockReturnValue(false);
    (getPrivateStorageHealthSnapshot as jest.Mock).mockReturnValue(blockedHealth);

    const chatState = useChatStore.getState();
    const createThreadSpy = jest.spyOn(chatState, 'createThread');
    const appendMessageSpy = jest.spyOn(chatState, 'appendMessage');
    const createAssistantPlaceholderSpy = jest.spyOn(chatState, 'createAssistantPlaceholder');
    const setActiveThreadSpy = jest.spyOn(chatState, 'setActiveThread');
    const getSession = renderHookHarness();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getSession()?.appendUserMessage('Hello there');
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(
        expect.objectContaining({
          name: 'AppError',
          code: 'storage_private_unavailable',
          details: {
            privateStorageHealth: blockedHealth,
          },
        }),
      );
      expect(getSettings).not.toHaveBeenCalled();
      expect(createThreadSpy).not.toHaveBeenCalled();
      expect(appendMessageSpy).not.toHaveBeenCalled();
      expect(createAssistantPlaceholderSpy).not.toHaveBeenCalled();
      expect(setActiveThreadSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(useChatStore.getState().getConversationIndex()).toHaveLength(0);
    } finally {
      createThreadSpy.mockRestore();
      appendMessageSpy.mockRestore();
      createAssistantPlaceholderSpy.mockRestore();
      setActiveThreadSpy.mockRestore();
    }
  });

  it('stores reasoning separately from the final assistant content when the engine exposes it', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: any) => void }) => {
        onToken?.({
          token: 'reason-1',
          reasoningContent: 'Thinking through the answer',
        });
        onToken?.({
          token: 'answer-1',
          content: 'Visible answer',
          reasoningContent: 'Thinking through the answer',
        });

        return {
          text: '<think>Thinking through the answer</think>Visible answer',
          content: 'Visible answer',
          reasoning_content: 'Thinking through the answer',
        };
      },
    );

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this');
    });

    const assistantMessage = useChatStore.getState().getActiveThread()?.messages.at(-1);

    expect(assistantMessage).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Visible answer',
        thoughtContent: 'Thinking through the answer',
        state: 'complete',
      }),
    );
  });

  it('clears previously flushed reasoning when the authoritative cumulative snapshot ends empty', async () => {
    const telemetry = {
      tokensPredicted: 40,
      tokensEvaluated: 12,
      predictedPerSecond: 5,
      mtp: {
        requested: true,
        attempted: true,
        fallbackUsed: false,
        draftTokens: 16,
        draftTokensAccepted: 8,
        acceptanceRate: 0.5,
      },
    };
    let thoughtAfterFirstFlush: string | undefined;
    (llmEngineService.getLastCompletionTelemetry as jest.Mock).mockReturnValue(telemetry);
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: ChatTokenCallback }) => {
        onToken?.({
          token: 'reasoning',
          reasoningContent: 'stale thought',
          reasoningContentMode: 'cumulative',
        });
        thoughtAfterFirstFlush = useChatStore
          .getState()
          .getActiveThread()
          ?.messages.at(-1)
          ?.thoughtContent;
        onToken?.({
          token: '',
          reasoningContent: '',
          reasoningContentMode: 'cumulative',
        });

        return {
          text: 'Visible answer',
          content: 'Visible answer',
          reasoning_content: '',
        };
      },
    );

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Replace the reasoning snapshot');
    });

    const thread = useChatStore.getState().getActiveThread();
    expect(thoughtAfterFirstFlush).toBe('stale thought');
    expect(thread?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Visible answer',
        thoughtContent: undefined,
        inferenceMetrics: telemetry,
        state: 'complete',
      }),
    );
    const persistedRecord = thread
      ? storage.getString(getChatThreadStorageKey(thread.id))
      : undefined;
    expect(persistedRecord).toBeTruthy();
    expect(persistedRecord).not.toContain('stale thought');
    expect(persistedRecord).not.toContain('"thoughtContent":""');
  });

  it('removes an empty-success append placeholder and stale streamed text across rehydration', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: ChatTokenCallback }) => {
        onToken?.({
          token: 'stale',
          content: 'Stale streamed answer',
          contentMode: 'cumulative',
        });

        return {
          text: 'Stale raw completion text',
          content: '',
          reasoning_content: null,
        };
      },
    );

    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Return an empty answer');
    });

    const completedThread = useChatStore.getState().getActiveThread()!;
    expect(completedThread.messages).toEqual([
      expect.objectContaining({
        role: 'user',
        content: 'Return an empty answer',
        state: 'complete',
      }),
    ]);
    expect(JSON.stringify(completedThread.messages)).not.toContain('Stale streamed answer');
    expect(readPersistedThreadRecord(completedThread.id).thread?.messages).toEqual(
      completedThread.messages,
    );

    await act(async () => {
      useChatStore.setState({ threads: {}, activeThreadId: null });
      await useChatStore.persist.rehydrate();
    });

    expect(useChatStore.getState().getThread(completedThread.id)?.messages).toEqual(
      completedThread.messages,
    );
  });

  it('uses final text authoritatively when parsed content is genuinely absent', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Stale streamed answer');
        return { text: 'Final answer from raw text' };
      },
    );

    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Use final raw text');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        content: 'Final answer from raw text',
        state: 'complete',
      }),
    );
  });

  it('preserves marker-like authoritative parsed content without reparsing it', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Stale streamed answer');
        return {
          text: '<think>Raw reasoning</think>Stale raw answer',
          content: '[THINK]literal user-facing text[/THINK]Exact answer',
        };
      },
    );

    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Preserve parsed content literally');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        content: '[THINK]literal user-facing text[/THINK]Exact answer',
        state: 'complete',
      }),
    );
  });

  it('treats marker-only final text as an empty visible answer instead of stale streamed text', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Stale visible answer');
        return { text: '<think>Only final reasoning</think>' };
      },
    );

    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Reason without a visible answer');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        content: '',
        thoughtContent: 'Only final reasoning',
        state: 'complete',
      }),
    );
  });

  it('uses a newer reasoning-only raw snapshot to clear older native visible content', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: ChatTokenCallback }) => {
        onToken?.({
          token: 'stale',
          content: 'Stale native visible answer',
          contentMode: 'cumulative',
        });
        onToken?.({
          token: 'reasoning',
          reasoningContent: 'Final reasoning only',
          reasoningContentMode: 'cumulative',
          accumulatedText: '<think>Final reasoning only</think>',
        });
        return { reasoning_content: 'Final reasoning only' };
      },
    );

    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Finish with reasoning only');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        content: '',
        thoughtContent: 'Final reasoning only',
        state: 'complete',
      }),
    );
  });

  it('preserves the old branch when authoritative branch regeneration succeeds empty', async () => {
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Original branch prompt');
    });
    const originalThread = useChatStore.getState().getActiveThread()!;
    const targetUserMessage = originalThread.messages.find((message) => message.role === 'user')!;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Transient regenerated answer');
        return { text: 'Stale regenerated raw text', content: '' };
      },
    );

    await act(async () => {
      await getSession()?.regenerateFromUserMessage(
        targetUserMessage.id,
        'Edited branch prompt',
      );
    });

    const regeneratedThread = useChatStore.getState().getActiveThread()!;
    expect(regeneratedThread.messages).toEqual(originalThread.messages);
    expect(JSON.stringify(regeneratedThread.messages)).toContain('Hello back');
    expect(JSON.stringify(regeneratedThread.messages)).not.toContain('Edited branch prompt');
    expect(JSON.stringify(regeneratedThread.messages)).not.toContain('Transient regenerated answer');
    expect(readPersistedThreadRecord(regeneratedThread.id).thread?.messages).toEqual(
      originalThread.messages,
    );
  });

  it('parses reasoning markers split across string token callbacks', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('<thi');
        onToken?.('nk>Plan the answer</th');
        onToken?.('ink>Visible ');
        onToken?.('answer');

        return {
          text: '<think>Plan the answer</think>Visible answer',
        };
      },
    );

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Visible answer',
        thoughtContent: 'Plan the answer',
        state: 'complete',
      }),
    );
    expect(performanceMonitor.snapshot().counters).toEqual(expect.objectContaining({
      'chat.stream.nativeCallback': 4,
      'chat.stream.presentation': 4,
    }));
  });

  it('processes cumulative native content snapshots once in total', async () => {
    const deltas = Array.from({ length: 256 }, (_, index) => String(index % 10));
    const finalContent = deltas.join('');

    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: ChatTokenCallback }) => {
        let cumulativeContent = '';
        deltas.forEach((delta) => {
          cumulativeContent += delta;
          onToken?.({
            token: delta,
            content: cumulativeContent,
            contentMode: 'cumulative',
          });
        });

        return {
          text: finalContent,
          content: finalContent,
        };
      },
    );

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Count steadily');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: finalContent,
        state: 'complete',
      }),
    );
    expect(performanceMonitor.snapshot().counters).toEqual(expect.objectContaining({
      'chat.stream.nativeCallback': deltas.length,
      'chat.stream.presentation': deltas.length,
      'chat.stream.presentationCharacters': finalContent.length,
    }));
  });

  it('resynchronizes when native streaming switches from raw accumulated text to filtered content', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: ChatTokenCallback }) => {
        onToken?.({
          token: '<think>',
          accumulatedText: '<think>',
        });
        onToken?.({
          token: 'Visible answer',
          content: 'Visible answer',
          contentMode: 'cumulative',
          reasoningContent: 'Plan',
          reasoningContentMode: 'cumulative',
        });

        return {
          reasoning_content: 'Plan',
        };
      },
    );

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Visible answer',
        thoughtContent: 'Plan',
        state: 'complete',
      }),
    );
    expect(performanceMonitor.snapshot().counters).toEqual(expect.objectContaining({
      'chat.stream.nativeCallback': 2,
      'chat.stream.presentation': 2,
      'chat.stream.presentationCharacters': '<think>'.length + 'Visible answer'.length + 'Plan'.length,
    }));
  });

  it('recovers final content from a reasoning-only accumulated snapshot', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: any) => void }) => {
        onToken?.({
          token: 'reasoning',
          reasoningContent: 'Plan the answer',
          accumulatedText: '<think>Plan the answer',
        });
        onToken?.({
          token: 'answer',
          reasoningContent: 'Plan the answer',
          accumulatedText: '<think>Plan the answer</think>Visible answer',
        });

        return {
          reasoning_content: 'Plan the answer',
        };
      },
    );

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Visible answer',
        thoughtContent: 'Plan the answer',
        state: 'complete',
      }),
    );
  });

  it('keeps raw think tags out of the visible answer when accumulatedText still includes reasoning', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: any) => void }) => {
        onToken?.({
          token: 'reason-1',
          reasoningContent: 'Thinking through the answer',
          accumulatedText: '<think>Thinking through the answer',
        });
        onToken?.({
          token: 'answer-1',
          reasoningContent: 'Thinking through the answer',
          accumulatedText: '<think>Thinking through the answer</think>Visible answer',
        });

        return {
          text: '<think>Thinking through the answer</think>Visible answer',
          content: 'Visible answer',
          reasoning_content: 'Thinking through the answer',
        };
      },
    );
    (getGenerationParametersForModel as jest.Mock).mockImplementation((modelId: string | null | undefined) => ({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: modelId ? 1024 : 512,
      reasoningEffort: 'medium',
    }));
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'ReD-Qwen3-4B-Thinking-Search-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        downloadUrl: 'https://example.com/author/model-q4.gguf',
        localPath: 'author-model-q4.gguf',
        fitsInRam: true,
        accessState: ModelAccessState.PUBLIC,
        isGated: false,
        isPrivate: false,
        lifecycleStatus: LifecycleStatus.DOWNLOADED,
        downloadProgress: 1,
        modelType: 'qwen3',
        tags: ['gguf', 'thinking'],
      },
    ]);

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Visible answer',
        thoughtContent: 'Thinking through the answer',
      }),
    );
  });

  it('keeps raw [THINK] blocks out of the visible answer when accumulatedText still includes reasoning', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: any) => void }) => {
        onToken?.({
          token: 'reason-1',
          reasoningContent: 'Thinking through the answer',
          accumulatedText: '[THINK]Thinking through the answer',
        });
        onToken?.({
          token: 'answer-1',
          reasoningContent: 'Thinking through the answer',
          accumulatedText: '[THINK]Thinking through the answer[/THINK]Visible answer',
        });

        return {
          text: '[THINK]Thinking through the answer[/THINK]Visible answer',
          content: 'Visible answer',
          reasoning_content: 'Thinking through the answer',
        };
      },
    );
    (getGenerationParametersForModel as jest.Mock).mockImplementation((modelId: string | null | undefined) => ({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: modelId ? 1024 : 512,
      reasoningEffort: 'medium',
    }));
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Ministral-3-14B-Reasoning-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        downloadUrl: 'https://example.com/author/model-q4.gguf',
        localPath: 'author-model-q4.gguf',
        fitsInRam: true,
        accessState: ModelAccessState.PUBLIC,
        isGated: false,
        isPrivate: false,
        lifecycleStatus: LifecycleStatus.DOWNLOADED,
        downloadProgress: 1,
        modelType: 'mistral',
        tags: ['gguf', 'reasoning'],
      },
    ]);

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Visible answer',
        thoughtContent: 'Thinking through the answer',
      }),
    );
  });

  it('does not force reasoning flags when the model profile leaves reasoning disabled', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Hello there');
    });

    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expectedModelId: 'author/model-q4',
        params: expect.objectContaining({
          enable_thinking: false,
          reasoning_format: 'none',
        }),
      }),
    );
  });

  it('enables reasoning flags when the model profile opts in', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Qwen3-4B-Instruct-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        downloadUrl: 'https://example.com/author/model-q4.gguf',
        localPath: 'author-model-q4.gguf',
        fitsInRam: true,
        accessState: ModelAccessState.PUBLIC,
        isGated: false,
        isPrivate: false,
        lifecycleStatus: LifecycleStatus.DOWNLOADED,
        downloadProgress: 1,
        modelType: 'qwen3',
        tags: ['gguf', 'chat'],
      },
    ]);
    (getGenerationParametersForModel as jest.Mock).mockImplementation((modelId: string | null | undefined) => ({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: modelId ? 1024 : 512,
      reasoningEffort: 'medium',
    }));
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this with reasoning');
    });

    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          enable_thinking: true,
          thinking_budget_tokens: 384,
          reasoning_format: 'auto',
        }),
      }),
    );
  });

  it('disables thinking when the context window cannot fit additional thinking budget tokens', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Qwen3-4B-Instruct-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        downloadUrl: 'https://example.com/author/model-q4.gguf',
        localPath: 'author-model-q4.gguf',
        fitsInRam: true,
        accessState: ModelAccessState.PUBLIC,
        isGated: false,
        isPrivate: false,
        lifecycleStatus: LifecycleStatus.DOWNLOADED,
        downloadProgress: 1,
        modelType: 'qwen3',
        tags: ['gguf', 'chat'],
      },
    ]);
    (getGenerationParametersForModel as jest.Mock).mockImplementation((modelId: string | null | undefined) => ({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: modelId ? 1024 : 512,
      reasoningEffort: 'medium',
    }));
    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(128);

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this with reasoning');
    });

    const call = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    expect(call?.params.enable_thinking).toBe(false);
    expect(call?.params.reasoning_format).toBe('none');
    expect(call?.params.thinking_budget_tokens).toBeUndefined();
  });

  it('accumulates explicitly tagged reasoning deltas even when a delta extends the current prefix', async () => {
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: any) => void }) => {
        onToken?.({
          token: 'reason-1',
          reasoningContent: 'Plan',
          reasoningContentMode: 'delta',
        });
        onToken?.({
          token: 'reason-2',
          reasoningContent: 'Plan more',
          reasoningContentMode: 'delta',
        });
        onToken?.({
          token: 'answer-1',
          content: 'Visible answer',
        });

        return {
          text: '<think>PlanPlan more</think>Visible answer',
          content: 'Visible answer',
        };
      },
    );

    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this');
    });

    const assistantMessage = useChatStore.getState().getActiveThread()?.messages.at(-1);

    expect(assistantMessage).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Visible answer',
        thoughtContent: 'PlanPlan more',
        state: 'complete',
      }),
    );
  });

  it('does not enable reasoning flags for models without reasoning support', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'gemma-2-2b-it-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        downloadUrl: 'https://example.com/author/model-q4.gguf',
        localPath: 'author-model-q4.gguf',
        fitsInRam: true,
        accessState: ModelAccessState.PUBLIC,
        isGated: false,
        isPrivate: false,
        lifecycleStatus: LifecycleStatus.DOWNLOADED,
        downloadProgress: 1,
        modelType: 'gemma2',
        tags: ['gguf', 'chat'],
      },
    ]);
    (getGenerationParametersForModel as jest.Mock).mockImplementation((modelId: string | null | undefined) => ({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: modelId ? 1024 : 512,
      reasoningEffort: 'medium',
    }));
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Explain this with reasoning');
    });

    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          enable_thinking: false,
          reasoning_format: 'none',
        }),
      }),
    );
  });

  it('stops generation and preserves the partial assistant response', async () => {
    let onToken: ((token: string) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Stopped' });
        }),
    );

    const getSession = renderHookHarness();

    let sendPromise: Promise<void> | undefined;
    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Long answer please');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });

    await act(async () => {
      onToken?.('Partial answer');
    });

    await act(async () => {
      await getSession()?.stopGeneration();
      onToken?.(' late token');
      resolveCompletion?.();
      await sendPromise;
    });

    const thread = useChatStore.getState().getActiveThread();
    expect(llmEngineService.stopCompletion).toHaveBeenCalled();
    expect(thread?.status).toBe('stopped');
    expect(thread?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Partial answer',
        state: 'stopped',
      }),
    );

    const persistedRecord = readPersistedThreadRecord(thread?.id);
    const persistedAssistant = persistedRecord.thread?.messages?.at(-1);
    expect(persistedRecord.thread?.status).toBe('stopped');
    expect(persistedAssistant).toEqual(expect.objectContaining({
      role: 'assistant',
      content: 'Partial answer',
      state: 'stopped',
    }));
    expect(persistedAssistant?.content).not.toContain('late token');
    expect(persistedAssistant?.generationSnapshot).toMatchObject({
      temperature: thread?.paramsSnapshot.temperature,
      maxTokens: thread?.paramsSnapshot.maxTokens,
    });
  });

  it('stops active generation when private storage becomes blocked', async () => {
    let onToken: ((token: string) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Stopped by storage block' });
        }),
    );

    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;
    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Long answer please');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });

    await act(async () => {
      onToken?.('Partial answer');
      await stopActiveChatGenerationForPrivateStorageBlocked();
      resolveCompletion?.();
      await sendPromise;
    });

    expect(llmEngineService.interruptActiveCompletion).toHaveBeenCalledTimes(1);
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
    expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(expect.objectContaining({
      content: 'Partial answer',
      state: 'stopped',
    }));
  });

  it('interrupts active generation when atomic terminal finalization cannot persist after storage blocks', async () => {
    let onToken: ((token: string) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;
    const originalFinalizeAssistantTurn = useChatStore.getState().finalizeAssistantTurn;
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const privateStorageError = new PrivateStorageUnavailableError('encrypted_open_failed', {
      status: 'blocked',
      reason: 'encrypted_open_failed',
      retryable: true,
      requiresExplicitReset: true,
      lastUpdatedAt: 1,
    });

    let shouldFailFinalization = true;
    const failingFinalize = jest.fn((
      threadId: string,
      messageId: string,
      finalization: any,
    ) => {
      if (shouldFailFinalization) {
        shouldFailFinalization = false;
        return {
          status: 'persistence_failed' as const,
          error: privateStorageError,
          recovery: { threadId, messageId, finalization },
        };
      }
      return originalFinalizeAssistantTurn(threadId, messageId, finalization);
    });
    useChatStore.setState({
      finalizeAssistantTurn: failingFinalize,
    } as Partial<ReturnType<typeof useChatStore.getState>>);

    try {
      (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
        ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) =>
          new Promise((resolve) => {
            onToken = tokenHandler;
            resolveCompletion = () => resolve({ text: 'Stopped by storage block' });
          }),
      );

      const getSession = renderHookHarness();
      let sendPromise: Promise<void> | undefined;
      await act(async () => {
        sendPromise = getSession()?.appendUserMessage('Long answer please');
      });

      await waitFor(() => {
        expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
      });

      await act(async () => {
        onToken?.('Partial answer');
        onToken?.(' still pending');
        await expect(stopActiveChatGenerationForPrivateStorageBlocked()).resolves.toBeUndefined();
      });

      expect(llmEngineService.interruptActiveCompletion).toHaveBeenCalledTimes(1);
      expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
      expect(failingFinalize).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[ChatSession] Terminal persistence remains pending while private storage is blocked',
        { errorName: privateStorageError.name },
      );

      await act(async () => {
        resolveCompletion?.();
        await expect(sendPromise).resolves.toBeUndefined();
      });
      expect(failingFinalize).toHaveBeenCalledTimes(1);

      await act(async () => {
        await stopActiveChatGenerationForPrivateStorageBlocked();
      });
      expect(failingFinalize).toHaveBeenCalledTimes(2);
      expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    } finally {
      await act(async () => {
        useChatStore.setState({
          finalizeAssistantTurn: originalFinalizeAssistantTurn,
        } as Partial<ReturnType<typeof useChatStore.getState>>);
      });
      warnSpy.mockRestore();
    }
  });

  it('discards a retained terminal recovery controller after confirmed private-storage reset', async () => {
    let resolveCompletion: (() => void) | undefined;
    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      () => new Promise((resolve) => {
        resolveCompletion = () => resolve({ text: 'Completion settled after reset' });
      }),
    );

    const originalFinalizeAssistantTurn = useChatStore.getState().finalizeAssistantTurn;
    const terminalError = new Error('private storage remains blocked');
    const failingFinalize = jest.fn((
      threadId: string,
      messageId: string,
      finalization: any,
    ) => ({
      status: 'persistence_failed' as const,
      error: terminalError,
      recovery: { threadId, messageId, finalization },
    }));
    useChatStore.setState({ finalizeAssistantTurn: failingFinalize });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const getSession = renderHookHarness();
      let sendPromise: Promise<void> | undefined;
      await act(async () => {
        sendPromise = getSession()?.appendUserMessage('Keep terminal recovery pending');
      });
      await waitFor(() => {
        expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
      });

      await act(async () => {
        await stopActiveChatGenerationForPrivateStorageBlocked();
      });
      expect(failingFinalize).toHaveBeenCalledTimes(1);

      act(() => {
        resetActiveChatGenerationRuntimeForPrivateStorageReset();
      });
      await act(async () => {
        await stopActiveChatGenerationForPrivateStorageBlocked();
      });
      expect(failingFinalize).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveCompletion?.();
        await expect(sendPromise).resolves.toBeUndefined();
      });
    } finally {
      await act(async () => {
        useChatStore.setState({ finalizeAssistantTurn: originalFinalizeAssistantTurn });
      });
      warnSpy.mockRestore();
    }
  });

  it('flushes throttled assistant content before marking a pending stop as stopped', async () => {
    let onToken: ((token: any) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;
    let resolveStopCompletion: (() => void) | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: any) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Native completion resolved later' });
        }),
    );
    (llmEngineService.stopCompletion as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveStopCompletion = () => resolve(undefined);
      }),
    );

    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;
    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Stream, then stop');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });

    jest.useFakeTimers();
    try {
      await act(async () => {
        onToken?.({
          token: 'answer-1',
          content: 'Buffered answer',
          reasoningContent: 'Buffered thought',
        });
      });

      let thread = useChatStore.getState().getActiveThread();
      expect(thread?.messages.at(-1)).toEqual(expect.objectContaining({
        content: 'Buffered answer',
        thoughtContent: 'Buffered thought',
        state: 'streaming',
      }));

      let stopPromise: Promise<void> | undefined;
      await act(async () => {
        stopPromise = getSession()?.stopGeneration();
        await Promise.resolve();
      });

      thread = useChatStore.getState().getActiveThread();
      expect(llmEngineService.stopCompletion).toHaveBeenCalled();
      expect(thread?.status).toBe('stopped');
      expect(thread?.messages.at(-1)).toEqual(expect.objectContaining({
        role: 'assistant',
        content: 'Buffered answer',
        thoughtContent: 'Buffered thought',
        state: 'stopped',
      }));

      await act(async () => {
        onToken?.({
          token: 'late-answer',
          content: 'Late answer',
          reasoningContent: 'Late thought',
        });
        await Promise.resolve();
      });

      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(expect.objectContaining({
        content: 'Buffered answer',
        thoughtContent: 'Buffered thought',
        state: 'stopped',
      }));

      await act(async () => {
        resolveStopCompletion?.();
        resolveCompletion?.();
        await stopPromise;
        await sendPromise;
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('slows long streaming UI patches while keeping first token and sentence boundaries immediate', async () => {
    let onToken: ((token: any) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;
    let sendPromise: Promise<void> | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: any) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Final long answer.' });
        }),
    );

    const getSession = renderHookHarness();
    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Stream a long markdown answer');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });

    jest.useFakeTimers();
    try {
      await act(async () => {
        onToken?.({
          token: 'intro',
          content: 'Intro',
          accumulatedText: 'Intro',
          reasoningContent: 'Plan',
        });
        await Promise.resolve();
      });

      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(expect.objectContaining({
        content: 'Intro',
        thoughtContent: 'Plan',
        state: 'streaming',
      }));

      const longMarkdown = `Intro ${'**markdown** '.repeat(120)}`;
      const longReasoning = 'Plan '.repeat(260);
      await act(async () => {
        onToken?.({
          token: 'long',
          content: longMarkdown,
          accumulatedText: longMarkdown,
          reasoningContent: longReasoning,
        });
        await Promise.resolve();
      });

      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(expect.objectContaining({
        content: 'Intro',
        thoughtContent: 'Plan',
      }));

      act(() => {
        jest.advanceTimersByTime(LONG_STREAM_PATCH_INTERVAL_MS - 1);
      });
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(expect.objectContaining({
        content: 'Intro',
      }));

      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.content).toContain('**markdown**');

      await act(async () => {
        onToken?.({
          token: '.',
          content: `${longMarkdown}.`,
          accumulatedText: `${longMarkdown}.`,
          reasoningContent: longReasoning,
        });
        await Promise.resolve();
      });

      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.content.endsWith('.')).toBe(true);

      await act(async () => {
        onToken?.({
          token: 'reasoning-tail',
          accumulatedText: `${longMarkdown}.`,
          reasoningContent: `${longReasoning} more reasoning`,
        });
        await Promise.resolve();
      });

      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.thoughtContent).toBe(longReasoning);

      act(() => {
        jest.advanceTimersByTime(LONG_STREAM_PATCH_INTERVAL_MS);
      });
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.thoughtContent).toContain('more reasoning');

      await act(async () => {
        resolveCompletion?.();
        await sendPromise;
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('blocks a new send while a stopped native completion is still settling', async () => {
    let onToken: ((token: string) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;
    let resolveInterrupt: (() => void) | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Stopped' });
        }),
    );
    (llmEngineService.interruptActiveCompletion as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveInterrupt = () => resolve(undefined);
      }),
    );

    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;
    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Long answer please');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      onToken?.('Partial answer');
    });

    let stopPromise: Promise<void> | undefined;
    await act(async () => {
      stopPromise = getSession()?.stopGeneration();
      await Promise.resolve();
    });

    expect(llmEngineService.interruptActiveCompletion).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    expect(getSession()?.isStoppingGeneration).toBe(true);

    let sendError: unknown;
    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Too soon');
      } catch (error) {
        sendError = error;
      }
    });

    expect(sendError).toEqual(expect.objectContaining({
      message: expect.stringContaining('finish stopping'),
    }));
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().getActiveThread()?.messages.map((message) => message.content)).toEqual([
      'Long answer please',
      'Partial answer',
    ]);

    await act(async () => {
      resolveInterrupt?.();
      await stopPromise;
    });

    expect(getSession()?.isStoppingGeneration).toBe(true);

    await act(async () => {
      resolveCompletion?.();
      await sendPromise;
    });

    expect(getSession()?.isStoppingGeneration).toBe(false);
  });

  it('does not start engine completion when stop is requested during prompt preparation', async () => {
    let resolvePromptCount: (() => void) | undefined;
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolvePromptCount = () => resolve(16);
      }),
    );

    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Stop before native generation');
    });

    await waitFor(() => {
      expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
    });

    await act(async () => {
      await getSession()?.stopGeneration();
    });

    let thread = useChatStore.getState().getActiveThread();
    expect(llmEngineService.cancelActiveContextOperations).toHaveBeenCalledTimes(1);
    expect(llmEngineService.stopCompletion).toHaveBeenCalled();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(thread?.status).toBe('stopped');
    expect(thread?.messages.at(-1)).toEqual(expect.objectContaining({
      role: 'assistant',
      state: 'stopped',
    }));

    await act(async () => {
      resolvePromptCount?.();
      await sendPromise;
    });

    thread = useChatStore.getState().getActiveThread();
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(thread?.status).toBe('stopped');
    expect(thread?.messages.at(-1)).toEqual(expect.objectContaining({
      role: 'assistant',
      state: 'stopped',
    }));
  });

  it('blocks a new send after prompt-preparation stop times out until the context operation settles', async () => {
    let resolvePromptCount: (() => void) | undefined;
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolvePromptCount = () => resolve(16);
      }),
    );
    (llmEngineService.cancelActiveContextOperations as jest.Mock).mockResolvedValueOnce('timed_out');
    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Stop before native generation timeout');
    });

    await waitFor(() => {
      expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
    });

    await act(async () => {
      await getSession()?.stopGeneration();
    });
    (llmEngineService.hasActiveChatBlockingContextOperation as jest.Mock).mockReturnValue(true);

    let sendError: unknown;
    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Too soon after prompt timeout');
      } catch (error) {
        sendError = error;
      }
    });

    expect(sendError).toEqual(expect.objectContaining({
      message: expect.stringContaining('finish stopping'),
    }));
    expect(useChatStore.getState().getActiveThread()?.messages.map((message) => message.content)).toEqual([
      'Stop before native generation timeout',
      '',
    ]);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();

    await act(async () => {
      (llmEngineService.hasActiveChatBlockingContextOperation as jest.Mock).mockReturnValue(false);
      resolvePromptCount?.();
      await sendPromise;
    });

    let retryError: unknown;
    await act(async () => {
      try {
        await getSession()?.appendUserMessage('After prompt timeout settled');
      } catch (error) {
        retryError = error;
      }
    });

    expect(retryError).toBeUndefined();
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().getActiveThread()?.messages.map((message) => message.content)).toEqual([
      'Stop before native generation timeout',
      '',
      'After prompt timeout settled',
      'Hello back',
    ]);
  });

  it('allows a new send while only a non-chat-blocking context operation is active', async () => {
    (llmEngineService.hasActiveContextOperation as jest.Mock).mockReturnValue(true);
    (llmEngineService.hasActiveChatBlockingContextOperation as jest.Mock).mockReturnValue(false);

    const getSession = renderHookHarness();

    let sendError: unknown;
    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Send during readiness refresh');
      } catch (error) {
        sendError = error;
      }
    });

    expect(sendError).toBeUndefined();
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().getActiveThread()?.messages.map((message) => message.content)).toEqual([
      'Send during readiness refresh',
      'Hello back',
    ]);
  });

  it('stops accurate prompt-window probes after preflight cancellation', async () => {
    const thread = {
      id: 'thread-cancel-probes',
      title: 'Cancel probes',
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
      messages: [
        {
          id: 'history-user-1',
          role: 'user',
          content: 'Earlier prompt',
          createdAt: 1,
          state: 'complete',
        },
        {
          id: 'history-assistant-1',
          role: 'assistant',
          content: 'Earlier answer',
          createdAt: 2,
          state: 'complete',
        },
        {
          id: 'latest-user',
          role: 'user',
          content: 'Latest prompt',
          createdAt: 3,
          state: 'complete',
        },
      ],
      createdAt: 1,
      updatedAt: 3,
      status: 'idle',
    } as any;
    let cancelled = false;
    const countPromptTokens = jest.fn(async () => {
      cancelled = true;
      return 16;
    });

    await expect(buildInferenceWindowWithAccurateTokenCounts(
      thread,
      {
        maxContextMessages: Number.MAX_SAFE_INTEGER,
        maxContextTokens: 2048,
        responseReserveTokens: 256,
      },
      countPromptTokens,
      {
        throwIfCancelled: () => {
          if (cancelled) {
            throw new Error('cancelled preflight');
          }
        },
      },
    )).rejects.toThrow('cancelled preflight');
    expect(countPromptTokens).toHaveBeenCalledTimes(1);
  });

  it('cleans up background inference when pre-native stopCompletion rejects', async () => {
    let resolvePromptCount: (() => void) | undefined;
    const stopError = new Error('pre-native stop failed');

    (llmEngineService.countPromptTokens as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolvePromptCount = () => resolve(16);
      }),
    );
    (llmEngineService.stopCompletion as jest.Mock).mockRejectedValueOnce(stopError);

    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Stop before native cleanup');
    });

    await waitFor(() => {
      expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
      expect(backgroundTaskService.isTaskActive('inference')).toBe(true);
    });

    let caughtError: unknown;
    await act(async () => {
      try {
        await getSession()?.stopGeneration();
      } catch (error) {
        caughtError = error;
      }
    });

    expect(caughtError).toBe(stopError);
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
    expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();

    await act(async () => {
      resolvePromptCount?.();
      await sendPromise;
    });
  });

  it('does not let an old stopped prompt-prep run start after a new send', async () => {
    let resolveFirstPromptCount: (() => void) | undefined;
    let resolveSecondCompletion: (() => void) | undefined;
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveFirstPromptCount = () => resolve(16);
      }),
    );
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => new Promise((resolve) => {
        resolveSecondCompletion = () => {
          onToken?.('Hello back');
          resolve({ text: 'Hello back' });
        };
      }),
    );

    const getSession = renderHookHarness();
    let firstSendPromise: Promise<void> | undefined;
    await act(async () => {
      firstSendPromise = getSession()?.appendUserMessage('First request');
    });

    await waitFor(() => {
      expect(llmEngineService.countPromptTokens).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await getSession()?.stopGeneration();
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    });

    let secondSendPromise: Promise<void> | undefined;
    await act(async () => {
      secondSendPromise = getSession()?.appendUserMessage('Second request');
    });

    await waitFor(() => {
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    });

    expect(backgroundTaskService.isTaskActive('inference')).toBe(true);

    await act(async () => {
      resolveFirstPromptCount?.();
      await firstSendPromise;
    });

    expect(backgroundTaskService.isTaskActive('inference')).toBe(true);

    await act(async () => {
      resolveSecondCompletion?.();
      await secondSendPromise;
    });

    const thread = useChatStore.getState().getActiveThread();
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(thread?.status).toBe('idle');
    expect(thread?.messages.filter((message) => message.role === 'assistant')).toHaveLength(2);
    expect(thread?.messages.at(-1)).toEqual(expect.objectContaining({
      role: 'assistant',
      content: 'Hello back',
      state: 'complete',
    }));
  });

  it('rejects new work until a slow stop settles and cannot clear the later background task', async () => {
    let resolveFirstPromptCount: (() => void) | undefined;
    let resolveStopCompletion: (() => void) | undefined;
    let resolveSecondCompletion: (() => void) | undefined;

    (llmEngineService.countPromptTokens as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveFirstPromptCount = () => resolve(16);
      }),
    );
    (llmEngineService.stopCompletion as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveStopCompletion = () => resolve(undefined);
      }),
    );
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => new Promise((resolve) => {
        resolveSecondCompletion = () => {
          onToken?.('Hello back');
          resolve({ text: 'Hello back' });
        };
      }),
    );

    const getSession = renderHookHarness();
    let firstSendPromise: Promise<void> | undefined;
    await act(async () => {
      firstSendPromise = getSession()?.appendUserMessage('First request');
    });

    await waitFor(() => {
      expect(llmEngineService.countPromptTokens).toHaveBeenCalledTimes(1);
    });

    let stopPromise: Promise<void> | undefined;
    await act(async () => {
      stopPromise = getSession()?.stopGeneration();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    });

    let rejectedWhileStopping: unknown;
    await act(async () => {
      try {
        await getSession()?.appendUserMessage('Second request');
      } catch (error) {
        rejectedWhileStopping = error;
      }
    });
    expect(rejectedWhileStopping).toEqual(expect.objectContaining({ code: 'engine_busy' }));
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();

    await act(async () => {
      resolveStopCompletion?.();
      await stopPromise;
    });

    let secondSendPromise: Promise<void> | undefined;
    await act(async () => {
      secondSendPromise = getSession()?.appendUserMessage('Second request');
    });

    await waitFor(() => {
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    });
    expect(backgroundTaskService.isTaskActive('inference')).toBe(true);

    await act(async () => {
      resolveFirstPromptCount?.();
      await firstSendPromise;
    });

    expect(backgroundTaskService.isTaskActive('inference')).toBe(true);

    await act(async () => {
      resolveSecondCompletion?.();
      await secondSendPromise;
    });

    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
    expect(useChatStore.getState().getActiveThread()?.status).toBe('idle');
  });

  it('regenerates the last assistant response in-place', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Hello there');
    });

    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Fresh reply');
        return { text: 'Fresh reply' };
      },
    );

    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });

    const thread = useChatStore.getState().getActiveThread();
    expect(thread?.messages).toHaveLength(2);
    expect(thread?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Fresh reply',
        state: 'complete',
        regeneratesMessageId: expect.any(String),
      }),
    );
  });

  it('restores the previous assistant when regeneration fails before first output', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Keep the original answer if retry fails');
    });

    const threadBeforeRegenerate = useChatStore.getState().getActiveThread()!;
    const originalAssistant = threadBeforeRegenerate.messages.at(-1)!;
    const completionError = new Error('regeneration failed before first output');
    (llmEngineService.chatCompletion as jest.Mock).mockRejectedValueOnce(completionError);
    let thrown: unknown;

    await act(async () => {
      try {
        await getSession()?.regenerateLastResponse();
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toBeTruthy();
    const restoredThread = useChatStore.getState().getActiveThread()!;
    expect(restoredThread.status).toBe('idle');
    expect(restoredThread.messages).toHaveLength(threadBeforeRegenerate.messages.length);
    expect(restoredThread.messages.at(-1)).toBe(originalAssistant);
    expect(restoredThread.messages.at(-1)).toEqual(expect.objectContaining({
      content: 'Hello back',
      state: 'complete',
      errorCode: undefined,
      errorMessage: undefined,
    }));
    expect(storage.getString(getChatThreadStorageKey(restoredThread.id))).toContain('Hello back');
    expect(storage.getString(getChatThreadStorageKey(restoredThread.id))).not.toContain(
      completionError.message,
    );
    expectNoStreamingProgressArtifacts(restoredThread.id);
  });

  it('appends a new assistant when the last image-only user has no following assistant', async () => {
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    saveAuthorModelWithMultimodalReadiness(readyVision);
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('First prompt');
    });

    const threadAfterFirstTurn = useChatStore.getState().getActiveThread();
    expect(threadAfterFirstTurn?.messages).toHaveLength(2);
    const firstAssistant = threadAfterFirstTurn?.messages[1];
    const imageOnlyUserMessageId = 'message-image-only-tail';
    const imageOnlyUserAttachment = {
      ...copiedImageAttachment,
      id: 'attachment-image-only-tail',
      threadId: threadAfterFirstTurn?.id ?? '',
      messageId: imageOnlyUserMessageId,
      localUri: copiedDraftImageAttachment.localUri,
      fileName: copiedDraftImageAttachment.fileName,
      mediaType: copiedDraftImageAttachment.mediaType,
      size: copiedDraftImageAttachment.size,
      width: copiedDraftImageAttachment.width,
      height: copiedDraftImageAttachment.height,
      createdAt: Date.now(),
    };

    await act(async () => {
      useChatStore.getState().appendMessage(threadAfterFirstTurn?.id ?? '', {
        id: imageOnlyUserMessageId,
        role: 'user',
        content: '',
        createdAt: Date.now(),
        state: 'complete',
        kind: 'message',
        modelId: 'author/model-q4',
        attachments: [imageOnlyUserAttachment],
      });
    });

    const replaceLastAssistantSpy = jest.spyOn(useChatStore.getState(), 'replaceLastAssistantMessage');
    const getRegenerateSession = renderHookHarness();
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Fresh image tail reply');
        return { text: 'Fresh image tail reply' };
      },
    );

    try {
      await act(async () => {
        await getRegenerateSession()?.regenerateLastResponse();
      });

      const thread = useChatStore.getState().getActiveThread();
      expect(replaceLastAssistantSpy).not.toHaveBeenCalled();
      expect(thread?.messages).toHaveLength(4);
      expect(thread?.messages[1]).toEqual(firstAssistant);
      expect(thread?.messages[2]).toEqual(expect.objectContaining({
        id: imageOnlyUserMessageId,
        role: 'user',
        content: '',
        attachments: [imageOnlyUserAttachment],
      }));
      expect(thread?.messages[3]).toEqual(expect.objectContaining({
        role: 'assistant',
        content: 'Fresh image tail reply',
        state: 'complete',
      }));
      expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
        expect.objectContaining({
          multimodalReadiness: readyVision,
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: 'user',
              content: '',
              mediaPaths: [copiedDraftImageAttachment.localUri],
              attachments: [imageOnlyUserAttachment],
            }),
          ]),
        }),
      );
      expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(2);
      expect(FileSystem.getInfoAsync).toHaveBeenCalledWith(copiedDraftImageAttachment.localUri);
    } finally {
      replaceLastAssistantSpy.mockRestore();
    }
  });

  it('blocks regenerating the last assistant when the last user image is missing before replacing it', async () => {
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    saveAuthorModelWithMultimodalReadiness(readyVision);
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    const threadBeforeRegenerate = useChatStore.getState().getActiveThread();
    const completionCallsBeforeRegenerate = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;
    const replaceLastAssistantSpy = jest.spyOn(useChatStore.getState(), 'replaceLastAssistantMessage');
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false });
    const getRegenerateSession = renderHookHarness();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getRegenerateSession()?.regenerateLastResponse();
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(expect.objectContaining({ code: 'chat_attachment_missing' }));
      expect(replaceLastAssistantSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(completionCallsBeforeRegenerate);
      expect(useChatStore.getState().getActiveThread()?.messages).toEqual(threadBeforeRegenerate?.messages);
    } finally {
      replaceLastAssistantSpy.mockRestore();
    }
  });

  it('blocks regenerating the last assistant when vision is not ready before replacing it', async () => {
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    saveAuthorModelWithMultimodalReadiness({
      modelId: 'author/model-q4',
      status: 'text_only',
      support: [],
      checkedAt: 2,
    });
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    const threadBeforeRegenerate = useChatStore.getState().getActiveThread();
    const completionCallsBeforeRegenerate = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;
    const replaceLastAssistantSpy = jest.spyOn(useChatStore.getState(), 'replaceLastAssistantMessage');
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    const getRegenerateSession = renderHookHarness();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getRegenerateSession()?.regenerateLastResponse();
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(expect.objectContaining({ code: 'multimodal_not_ready' }));
      expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
      expect(replaceLastAssistantSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(completionCallsBeforeRegenerate);
      expect(useChatStore.getState().getActiveThread()?.messages).toEqual(threadBeforeRegenerate?.messages);
    } finally {
      replaceLastAssistantSpy.mockRestore();
    }
  });

  it('rechecks latest active multimodal readiness before regenerating retained attachments', async () => {
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    saveAuthorModelWithMultimodalReadiness(readyVision);
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    const threadBeforeRegenerate = useChatStore.getState().getActiveThread();
    const completionCallsBeforeRegenerate = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;
    const replaceLastAssistantSpy = jest.spyOn(useChatStore.getState(), 'replaceLastAssistantMessage');
    const staleReadinessError = new AppError('multimodal_not_ready', 'Vision chat is not ready for image attachments.');
    (llmEngineService.assertActiveMultimodalReadyForMediaPaths as jest.Mock).mockImplementationOnce(() => {
      throw staleReadinessError;
    });
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    const getRegenerateSession = renderHookHarness();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getRegenerateSession()?.regenerateLastResponse();
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toBe(staleReadinessError);
      expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
      expect(replaceLastAssistantSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(completionCallsBeforeRegenerate);
      expect(useChatStore.getState().getActiveThread()?.messages).toEqual(threadBeforeRegenerate?.messages);
    } finally {
      replaceLastAssistantSpy.mockRestore();
    }
  });

  it('regenerates from a selected user message after editing it', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Original prompt');
    });

    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Edited branch reply');
        return { text: 'Edited branch reply' };
      },
    );

    await act(async () => {
      await getSession()?.regenerateFromUserMessage(
        useChatStore.getState().getActiveThread()?.messages[0].id ?? '',
        'Edited prompt',
      );
    });

    const thread = useChatStore.getState().getActiveThread();
    expect(thread?.messages).toHaveLength(2);
    expect(thread?.messages[0]).toEqual(
      expect.objectContaining({
        role: 'user',
        content: 'Edited prompt',
      }),
    );
    expect(thread?.messages[1]).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Edited branch reply',
        state: 'complete',
      }),
    );
    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Edited prompt' },
        ],
      }),
    );
  });

  it('reprocesses retained documents for an edited question and replaces stale derived context', async () => {
    const documentDraft = createCopiedDocumentDraft('edited-document');
    const processSpy = jest.spyOn(
      chatAttachmentProcessorRegistry,
      'processDocumentTextAttachment',
    ).mockImplementation(async (attachment, options = {}) => {
      const isEditedQuestion = options.query === 'Question B';
      const selectedText = isEditedQuestion ? 'Context selected for B' : 'Context selected for A';
      return {
        attachmentId: attachment.id,
        runtimeInput: 'document_text',
        processorId: 'document-text',
        processorVersion: DOCUMENT_TEXT_PROCESSOR_VERSION,
        mimeType: 'text/plain',
        canonicalFormat: 'txt',
        text: selectedText,
        chunks: [{ index: 0, text: selectedText, kind: 'paragraph' }],
        truncated: false,
        extractedCharCount: selectedText.length,
        sourceCharCount: selectedText.length,
        contentHash: `sha256:${'a'.repeat(64)}`,
        contentSha256: 'a'.repeat(64),
        sourceByteCount: documentDraft.sizeBytes,
        selectedChunkCount: 1,
        chunkCount: 1,
        isScanned: false,
        warnings: [],
      };
    });

    try {
      const getSession = renderHookHarness();
      await act(async () => {
        await getSession()?.appendUserMessage('Question A', {
          documentAttachmentDrafts: [documentDraft],
        });
      });
      const initialThread = useChatStore.getState().getActiveThread()!;
      const userMessageId = initialThread.messages[0].id;
      const staleDerivedUri = 'test-dir/chat-attachments/stale-derived-document-image.png';
      act(() => {
        // Commit the fixture's old history so branch identity includes its
        // stale derived image before regeneration safely removes that image.
        const attachments: NonNullable<ChatMessage['attachments']> = [
          ...(initialThread.messages[0].attachments ?? []),
          {
            id: 'stale-derived-document-image',
            threadId: initialThread.id,
            messageId: userMessageId,
            localUri: staleDerivedUri,
            pathCategory: 'chat_attachment',
            mediaType: 'image/png',
            fileName: 'stale-derived-document-image.png',
            size: 256,
            width: 32,
            height: 32,
            source: 'derived_processor',
            derivedFromAttachmentId: documentDraft.id,
            derivedFromAssetId: 0,
            createdAt: 1,
          },
        ];
        useChatStore.setState((state) => ({
          threads: {
            ...state.threads,
            [initialThread.id]: {
              ...state.threads[initialThread.id],
              messages: state.threads[initialThread.id].messages.map(message => (
                message.id === userMessageId ? { ...message, attachments } : message
              )),
            },
          },
        }));
        useChatStore.getState().finalizeThreadStatus(initialThread.id, 'idle');
      });
      await waitFor(() => {
        expect(getSession()?.activeThread?.messages[0]?.attachments).toHaveLength(2);
      });
      (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => ({
        exists: uri !== staleDerivedUri,
        size: 123_456,
      }));
      (llmEngineService.chatCompletion as jest.Mock).mockClear();

      await act(async () => {
        await getSession()?.regenerateFromUserMessage(userMessageId, 'Question B');
      });

      const regeneratedUserMessage = useChatStore.getState().getActiveThread()?.messages[0];
      expect(processSpy.mock.calls.map(([, options]) => options?.query)).toEqual([
        'Question A',
        'Question B',
      ]);
      expect(regeneratedUserMessage).toEqual(expect.objectContaining({
        content: 'Question B',
        attachments: [expect.objectContaining({
          id: documentDraft.id,
          kind: 'document',
        })],
        contentParts: [expect.objectContaining({
          text: expect.stringContaining('Context selected for B'),
        })],
      }));
      expect(JSON.stringify(regeneratedUserMessage)).not.toContain('Context selected for A');
      expect(JSON.stringify(regeneratedUserMessage)).not.toContain(staleDerivedUri);
      const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
      expect(JSON.stringify(completionCall?.messages)).toContain('Context selected for B');
      expect(JSON.stringify(completionCall?.messages)).not.toContain('Context selected for A');
      expect(FileSystem.getInfoAsync).not.toHaveBeenCalledWith(staleDerivedUri);
    } finally {
      processSpy.mockRestore();
    }
  });

  it('keeps the original branch when an edited question cannot retain every document', async () => {
    const firstDraft = createCopiedDocumentDraft('edited-budget-first');
    const secondDraft = createCopiedDocumentDraft('edited-budget-second');
    const processSpy = jest.spyOn(
      chatAttachmentProcessorRegistry,
      'processDocumentTextAttachment',
    ).mockImplementation(async (attachment, options = {}) => {
      const shouldOverflow = options.query === 'Question B' && attachment.id === secondDraft.id;
      const selectedText = shouldOverflow
        ? 'x'.repeat(100_000)
        : `Context for ${attachment.id}`;
      return {
        attachmentId: attachment.id,
        runtimeInput: 'document_text',
        processorId: 'document-text',
        processorVersion: DOCUMENT_TEXT_PROCESSOR_VERSION,
        mimeType: 'text/plain',
        canonicalFormat: 'txt',
        text: selectedText,
        chunks: [{ index: 0, text: selectedText, kind: 'paragraph' }],
        truncated: false,
        extractedCharCount: selectedText.length,
        sourceCharCount: selectedText.length,
        contentHash: `sha256:${'a'.repeat(64)}`,
        contentSha256: 'a'.repeat(64),
        sourceByteCount: attachment.sizeBytes,
        selectedChunkCount: 1,
        chunkCount: 1,
        isScanned: false,
        warnings: [],
      };
    });

    try {
      const getSession = renderHookHarness();
      await act(async () => {
        await getSession()?.appendUserMessage('Question A', {
          documentAttachmentDrafts: [firstDraft, secondDraft],
        });
      });
      const threadBeforeRegenerate = useChatStore.getState().getActiveThread()!;
      const userMessageId = threadBeforeRegenerate.messages[0].id;
      const completionCallsBeforeRegenerate = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;
      expect(threadBeforeRegenerate.messages[0].attachments?.filter(
        (attachment) => 'kind' in attachment && attachment.kind === 'document',
      )).toHaveLength(2);
      let thrown: unknown;

      await act(async () => {
        try {
          await getSession()?.regenerateFromUserMessage(userMessageId, 'Question B');
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(expect.objectContaining({
        code: 'chat_attachment_too_large_for_context',
      }));
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(completionCallsBeforeRegenerate);
      expect(useChatStore.getState().getActiveThread()?.messages)
        .toEqual(threadBeforeRegenerate.messages);
    } finally {
      processSpy.mockRestore();
    }
  });

  it('rematerializes selected embedded document images for an edited question', async () => {
    const getSession = renderHookHarness();
    const documentDraft = createCopiedNativeDocumentDraft('edited-asset-document');
    const nativeModule = createDocumentAssetNativeModule(['image/png']);
    __setPocketAnydocNativeModuleForTests(nativeModule);
    const readiness: MultimodalReadinessState = {
      modelId: 'author/model-q4',
      status: 'ready',
      support: ['vision'],
      checkedAt: 1,
    };
    let copyIndex = 0;
    const copyImageSpy = jest.spyOn(chatAttachmentStorageService, 'copyImageAssetToDraft')
      .mockImplementation(async (asset) => {
        const index = copyIndex;
        copyIndex += 1;
        return {
          id: `edited-derived-${index}`,
          pickerUri: asset.uri,
          previewUri: `file:///test-dir/chat-attachments/edited-derived-${index}.png`,
          localUri: `file:///test-dir/chat-attachments/edited-derived-${index}.png`,
          pathCategory: 'chat_attachment',
          fileName: `edited-derived-${index}.png`,
          mediaType: asset.mimeType,
          size: asset.fileSize,
          width: asset.width,
          height: asset.height,
          copyStatus: 'copied',
        };
      });

    try {
      await act(async () => {
        await getSession()?.appendUserMessage('Inspect embedded image A', {
          documentAttachmentDrafts: [documentDraft],
          multimodalReadiness: readiness,
        });
      });
      const initialUserMessage = useChatStore.getState().getActiveThread()?.messages[0];
      expect(initialUserMessage?.attachments?.some(
        (attachment) => attachment.id === 'edited-derived-0',
      )).toBe(true);

      await act(async () => {
        await getSession()?.regenerateFromUserMessage(
          initialUserMessage?.id ?? '',
          'Inspect embedded image B',
          { multimodalReadiness: readiness },
        );
      });

      const regeneratedUserMessage = useChatStore.getState().getActiveThread()?.messages[0];
      expect(nativeModule.prepareDocument).toHaveBeenCalledTimes(2);
      expect(nativeModule.selectContext).toHaveBeenCalledTimes(2);
      expect(nativeModule.materializeAsset).toHaveBeenCalledTimes(2);
      expect(copyImageSpy).toHaveBeenCalledTimes(2);
      expect(regeneratedUserMessage?.attachments?.some(
        (attachment) => attachment.id === 'edited-derived-0',
      )).toBe(false);
      expect(regeneratedUserMessage?.attachments).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: 'edited-derived-1',
          source: 'derived_processor',
          derivedFromAttachmentId: documentDraft.id,
          derivedFromAssetId: 0,
        }),
        expect.objectContaining({
          id: documentDraft.id,
          kind: 'document',
        }),
      ]));
    } finally {
      copyImageSpy.mockRestore();
    }
  });

  it('regenerates an image-only user message while preserving media paths', async () => {
    const getSession = renderHookHarness();
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };

    await act(async () => {
      await getSession()?.appendUserMessage('', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    const persistedAttachments = userMessage?.attachments;
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Fresh image reply');
        return { text: 'Fresh image reply' };
      },
    );

    await act(async () => {
      await getSession()?.regenerateFromUserMessage(userMessage?.id ?? '', '', {
        multimodalReadiness: readyVision,
      });
    });

    const thread = useChatStore.getState().getActiveThread();
    expect(thread?.messages[0]).toEqual(expect.objectContaining({
      id: userMessage?.id,
      role: 'user',
      content: '',
      attachments: persistedAttachments,
    }));
    expect(thread?.messages[1]).toEqual(expect.objectContaining({
      role: 'assistant',
      content: 'Fresh image reply',
      state: 'complete',
    }));
    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        multimodalReadiness: readyVision,
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: 'user',
            content: '',
            mediaPaths: ['test-dir/chat-attachments/draft-image-1.jpg'],
            attachments: persistedAttachments,
          }),
        ]),
      }),
    );
    expect(getAndroidQaGenerationEvidenceSnapshot().preparedGeneration).toEqual({
      userMessageId: userMessage?.id,
      assistantMessageId: thread?.messages[1]?.id,
      attachments: [{ id: persistedAttachments?.[0]?.id, kind: 'image' }],
    });
  });

  it('regenerates an audio-only user message without requiring vision readiness', async () => {
    const readyAudio = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['audio' as const],
      checkedAt: 1,
    };
    saveAuthorModelWithMultimodalReadiness(readyAudio);
    const getSession = renderHookHarness();
    const audioDraft = buildCopiedAudioDraft();

    await act(async () => {
      await getSession()?.appendUserMessage('', {
        mediaAttachmentDrafts: [audioDraft],
        multimodalReadiness: readyAudio,
      });
    });

    const userMessage = useChatStore.getState().getActiveThread()?.messages[0];
    const persistedAttachments = userMessage?.attachments;
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (llmEngineService.assertActiveMultimodalReadyForMediaPaths as jest.Mock).mockClear();
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Fresh audio reply');
        return { text: 'Fresh audio reply' };
      },
    );

    await act(async () => {
      await getSession()?.regenerateFromUserMessage(userMessage?.id ?? '', '', {
        multimodalReadiness: readyAudio,
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    const audioMessage = completionCall?.messages.find((message: any) => message.role === 'user');
    expect(audioMessage).toEqual(expect.objectContaining({
      role: 'user',
      content: '',
      attachments: persistedAttachments,
      contentParts: [
        expect.objectContaining({
          type: 'input_audio',
          input_audio: {
            format: 'mp3',
            url: 'test-dir/chat-attachments/audio-1.mp3',
          },
        }),
      ],
    }));
    expect(audioMessage.mediaPaths).toBeUndefined();
    expect(llmEngineService.assertActiveMultimodalReadyForMediaPaths).not.toHaveBeenCalled();
    expect(useChatStore.getState().getActiveThread()?.messages[1]).toEqual(expect.objectContaining({
      role: 'assistant',
      content: 'Fresh audio reply',
      state: 'complete',
    }));
    expect(getAndroidQaGenerationEvidenceSnapshot().preparedGeneration).toEqual({
      userMessageId: userMessage?.id,
      assistantMessageId: useChatStore.getState().getActiveThread()?.messages[1]?.id,
      attachments: [{ id: persistedAttachments?.[0]?.id, kind: 'audio' }],
    });
  });

  it('holds a QA generation before the first native output so Stop persists no delta', async () => {
    let onToken: ChatTokenCallback | undefined;
    const completion = createDeferred<{ text: string }>();
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      ({ onToken: callback }: LlmChatCompletionOptions) => {
        onToken = callback;
        return completion.promise;
      },
    );
    (llmEngineService.interruptActiveCompletion as jest.Mock).mockImplementationOnce(async () => {
      completion.resolve({ text: 'must not become authoritative' });
    });
    const getSession = renderHookHarness();
    expect(armAndroidQaGenerationGate('before-first-output')).toBe(true);

    let generationPromise: Promise<void> | undefined;
    await act(async () => {
      generationPromise = getSession()?.appendUserMessage('Gate before first output');
      await Promise.resolve();
    });
    await waitFor(() => expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1));

    await act(async () => {
      onToken?.('blocked first output');
    });
    expect(getAndroidQaGenerationEvidenceSnapshot().activeGate?.phase).toBe('before-first-output');
    expect(useChatStore.getState().getActiveThread()?.messages[1]).toEqual(expect.objectContaining({
      content: '',
      state: 'streaming',
    }));

    await act(async () => {
      await getSession()?.stopGeneration();
      await generationPromise;
    });
    expect(useChatStore.getState().getActiveThread()?.messages[1]).toEqual(expect.objectContaining({
      content: '',
      thoughtContent: undefined,
      state: 'stopped',
    }));
  });

  it('holds a QA generation immediately after the first visible durable patch, ignoring preliminary spaces', async () => {
    let onToken: ChatTokenCallback | undefined;
    const completion = createDeferred<{ text: string }>();
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      ({ onToken: callback }: LlmChatCompletionOptions) => {
        onToken = callback;
        return completion.promise;
      },
    );
    (llmEngineService.interruptActiveCompletion as jest.Mock).mockImplementationOnce(async () => {
      completion.resolve({ text: 'partial output plus forbidden tail' });
    });
    const getSession = renderHookHarness();
    expect(armAndroidQaGenerationGate('after-first-durable-output')).toBe(true);

    let generationPromise: Promise<void> | undefined;
    await act(async () => {
      generationPromise = getSession()?.appendUserMessage('Gate after first durable patch');
      await Promise.resolve();
    });
    await waitFor(() => expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1));

    await act(async () => {
      onToken?.('  ');
      expect(getAndroidQaGenerationEvidenceSnapshot().activeGate).toBeNull();
      onToken?.({ token: 'partial output', content: 'partial output' });
      onToken?.(' plus forbidden tail');
    });
    expect(getAndroidQaGenerationEvidenceSnapshot().activeGate?.phase)
      .toBe('after-first-durable-output');
    expect(useChatStore.getState().getActiveThread()?.messages[1]).toEqual(expect.objectContaining({
      content: 'partial output',
      state: 'streaming',
    }));
    const threadId = useChatStore.getState().activeThreadId ?? '';
    expect(readChatStreamingProgressRecord(storage, threadId)).toEqual({
      ok: true,
      value: expect.objectContaining({
        threadId,
        content: 'partial output',
        state: 'streaming',
      }),
    });

    await act(async () => {
      await getSession()?.stopGeneration();
      await generationPromise;
    });
    expect(useChatStore.getState().getActiveThread()?.messages[1]).toEqual(expect.objectContaining({
      content: 'partial output',
      state: 'stopped',
    }));
  });

  it('sends and regenerates a private silent clip using exact vision token counts without audio', async () => {
    const available = jest.spyOn(videoPreparation, 'isVideoPreparationAvailable').mockReturnValue(true);
    const video = copiedVideoDraft();
    const readiness = { modelId: 'author/model-q4', status: 'ready' as const, support: ['vision' as const], checkedAt: 1 };
    try {
      saveAuthorModelWithMultimodalReadiness(readiness);
      const getSession = renderHookHarness();
      await act(async () => {
        await getSession()?.appendUserMessage('', { mediaAttachmentDrafts: [video], multimodalReadiness: readiness });
      });
      const user = useChatStore.getState().getActiveThread()?.messages[0];
      expect(user?.attachments?.[0]).toMatchObject({ id: video.id, kind: 'video', state: 'ready', video: video.video });
      expect(llmEngineService.countPromptTokens).toHaveBeenCalledWith(expect.objectContaining({
        messages: expect.arrayContaining([expect.objectContaining({ role: 'user', mediaPaths: [video.localUri] })]),
      }));
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
      await act(async () => {
        await getSession()?.regenerateFromUserMessage(user!.id, 'What changed?', { multimodalReadiness: readiness });
      });
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(2);
      const last = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0] as LlmChatCompletionOptions;
      const sent = last.messages.find(item => item.role === 'user');
      expect(sent).toMatchObject({ content: 'What changed?', mediaPaths: [video.localUri], attachments: user?.attachments });
      expect(sent?.contentParts?.some(item => item.type === 'input_audio')).toBeFalsy();
      expect(getAndroidQaGenerationEvidenceSnapshot().preparedGeneration?.attachments)
        .toEqual([{ id: video.id, kind: 'video' }]);
    } finally {
      available.mockRestore();
    }
  });

  it('rejects a clip on a text model or mixed with photos before appending a turn', async () => {
    const available = jest.spyOn(videoPreparation, 'isVideoPreparationAvailable').mockReturnValue(true);
    try {
      const getSession = renderHookHarness();
      const mediaAttachmentDrafts = [copiedVideoDraft()];
      await act(async () => {
        await expect(getSession()!.appendUserMessage('Describe', { mediaAttachmentDrafts }))
          .rejects.toMatchObject({ code: 'multimodal_not_ready' });
        await expect(getSession()!.appendUserMessage('Describe', {
          mediaAttachmentDrafts, attachmentDrafts: [copiedDraftImageAttachment],
          multimodalReadiness: { modelId: 'author/model-q4', status: 'ready', support: ['vision'], checkedAt: 1 },
        })).rejects.toMatchObject({ code: 'chat_attachment_limit_exceeded' });
      });
      expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
      expect(useChatStore.getState().getActiveThread()).toBeFalsy();
    } finally {
      available.mockRestore();
    }
  });

  it('blocks legacy video regeneration before mutating or stripping the attachment', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this saved video.');
    });

    const activeThread = useChatStore.getState().getActiveThread();
    const userMessageId = activeThread?.messages.find((message) => message.role === 'user')?.id ?? '';
    expect(activeThread).toBeTruthy();
    expect(userMessageId).toBeTruthy();

    await act(async () => {
      useChatStore.setState({
        threads: {
          ...useChatStore.getState().threads,
          [activeThread?.id ?? '']: {
            ...activeThread!,
            messages: activeThread!.messages.map((message) => (
              message.id === userMessageId
                ? {
                    ...message,
                    attachments: [{
                      id: 'attachment-video-only',
                      kind: 'video',
                      state: 'ready',
                      threadId: activeThread!.id,
                      messageId: userMessageId,
                      localUri: 'test-dir/chat-attachments/video-only.mp4',
                      pathCategory: 'chat_attachment',
                      fileName: 'video-only.mp4',
                      mimeType: 'video/mp4',
                      sizeBytes: 123_456,
                      source: 'photo_library',
                      createdAt: 1,
                      video: {
                        derivedAttachmentIds: [],
                        samplingVersion: 1,
                      },
                    }],
                  }
                : message
            )),
          },
        },
      });
      await Promise.resolve();
    });

    const threadBeforeRegenerate = useChatStore.getState().getActiveThread();
    const completionCallsBeforeRegenerate = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;
    const replaceBranchSpy = jest.spyOn(useChatStore.getState(), 'replaceBranchFromUserMessage');
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getSession()?.regenerateFromUserMessage(userMessageId, 'Edited video prompt');
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(expect.objectContaining({
        code: 'chat_attachment_unsupported_type',
        details: {
          attachmentKind: 'video',
          attachmentCount: 1,
        },
      }));
      expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
      expect(replaceBranchSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(completionCallsBeforeRegenerate);
      expect(useChatStore.getState().getActiveThread()?.messages).toEqual(threadBeforeRegenerate?.messages);
    } finally {
      replaceBranchSpy.mockRestore();
    }
  });

  it('removes stale audio content parts when a retained audio file is missing', async () => {
    const threadId = 'thread-audio-history';
    const userMessageId = 'message-audio-history';
    const missingAudioPath = 'test-dir/chat-attachments/missing-audio.mp3';
    const audioAttachment = buildPersistedAudioAttachment({
      id: 'missing-audio',
      threadId,
      messageId: userMessageId,
      localUri: missingAudioPath,
      fileName: 'missing-audio.mp3',
    });
    const textOnlyReadiness = {
      modelId: 'author/model-q4',
      status: 'text_only' as const,
      support: [],
      checkedAt: 1,
    };

    useChatStore.setState({
      threads: {
        [threadId]: {
          id: threadId,
          title: 'Audio history',
          modelId: 'author/model-q4',
          presetId: 'preset-1',
          presetSnapshot: {
            id: 'preset-1',
            name: 'Helpful Assistant',
            systemPrompt: 'Be concise.',
          },
          paramsSnapshot: {
            temperature: 0.7,
            topP: 0.9,
            maxTokens: 1024,
            seed: null,
          },
          messages: [
            {
              id: userMessageId,
              role: 'user',
              content: 'Transcribe this audio.',
              createdAt: 1,
              state: 'complete',
              kind: 'message',
              modelId: 'author/model-q4',
              attachments: [audioAttachment],
              contentParts: [
                {
                  type: 'input_audio',
                  input_audio: {
                    format: 'mp3',
                    url: missingAudioPath,
                  },
                },
              ],
            },
            {
              id: 'message-audio-history-assistant',
              role: 'assistant',
              content: 'Old audio answer.',
              createdAt: 2,
              state: 'complete',
              kind: 'message',
              modelId: 'author/model-q4',
            },
          ],
          createdAt: 1,
          updatedAt: 2,
          status: 'idle',
        },
      },
      activeThreadId: threadId,
    });
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => (
      uri === missingAudioPath
        ? { exists: false, size: 0 }
        : { exists: true, size: 123_456 }
    ));
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Continue after missing audio', {
        multimodalReadiness: textOnlyReadiness,
      });
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    const serializedCompletionMessages = JSON.stringify(completionCall?.messages ?? []);
    const serializedTokenCountMessages = JSON.stringify(
      (llmEngineService.countPromptTokens as jest.Mock).mock.calls.map(([call]) => call.messages),
    );

    expect(serializedCompletionMessages).not.toContain(missingAudioPath);
    expect(serializedTokenCountMessages).not.toContain(missingAudioPath);
    expect(serializedCompletionMessages).not.toContain('input_audio');
    expect(serializedCompletionMessages).toContain('Transcribe this audio.');
    expect(completionCall?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'user',
        content: 'Transcribe this audio.',
      }),
      expect.objectContaining({
        role: 'user',
        content: 'Continue after missing audio',
      }),
    ]));
  });

  it('blocks regenerating an attached user message with a missing image before replacing the branch', async () => {
    const getSession = renderHookHarness();
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    const threadBeforeRegenerate = useChatStore.getState().getActiveThread();
    const userMessageId = threadBeforeRegenerate?.messages[0]?.id ?? '';
    const completionCallsBeforeRegenerate = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;
    const replaceBranchSpy = jest.spyOn(useChatStore.getState(), 'replaceBranchFromUserMessage');
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false });
    const getRegenerateSession = renderHookHarness();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getRegenerateSession()?.regenerateFromUserMessage(userMessageId, 'Describe this missing image', {
            multimodalReadiness: readyVision,
          });
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(expect.objectContaining({ code: 'chat_attachment_missing' }));
      expect(replaceBranchSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(completionCallsBeforeRegenerate);
      expect(useChatStore.getState().getActiveThread()?.messages).toEqual(threadBeforeRegenerate?.messages);
    } finally {
      replaceBranchSpy.mockRestore();
    }
  });

  it('blocks regenerating an attached user message when vision is not ready before replacing the branch', async () => {
    const getSession = renderHookHarness();
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };

    await act(async () => {
      await getSession()?.appendUserMessage('Describe this image', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });

    const threadBeforeRegenerate = useChatStore.getState().getActiveThread();
    const userMessageId = threadBeforeRegenerate?.messages[0]?.id ?? '';
    const completionCallsBeforeRegenerate = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;
    const replaceBranchSpy = jest.spyOn(useChatStore.getState(), 'replaceBranchFromUserMessage');
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    const getRegenerateSession = renderHookHarness();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getRegenerateSession()?.regenerateFromUserMessage(userMessageId, 'Describe this image', {
            multimodalReadiness: {
              modelId: 'author/model-q4',
              status: 'text_only',
              support: [],
              checkedAt: 2,
            },
          });
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(expect.objectContaining({ code: 'multimodal_not_ready' }));
      expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
      expect(replaceBranchSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(completionCallsBeforeRegenerate);
      expect(useChatStore.getState().getActiveThread()?.messages).toEqual(threadBeforeRegenerate?.messages);
    } finally {
      replaceBranchSpy.mockRestore();
    }
  });

  it('blocks edited regeneration before replacing a persisted branch when private storage is unavailable', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Original prompt');
    });

    const threadBeforeBlock = useChatStore.getState().getActiveThread();
    const userMessageId = threadBeforeBlock?.messages[0].id ?? '';
    const blockedHealth = {
      status: 'blocked',
      reason: 'encrypted_open_failed',
      retryable: true,
      requiresExplicitReset: false,
      messageKey: 'storage.private.encryptedOpenFailed',
      lastUpdatedAt: 456,
    };
    (isPrivateStorageWritable as jest.Mock).mockReturnValue(false);
    (getPrivateStorageHealthSnapshot as jest.Mock).mockReturnValue(blockedHealth);

    const chatCompletionCallsBeforeBlock = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;
    const replaceBranchSpy = jest.spyOn(useChatStore.getState(), 'replaceBranchFromUserMessage');
    const getBlockedSession = renderHookHarness();
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getBlockedSession()?.regenerateFromUserMessage(userMessageId, 'Edited prompt');
        } catch (error) {
          thrown = error;
        }
      });

      expect(thrown).toEqual(
        expect.objectContaining({
          name: 'AppError',
          code: 'storage_private_unavailable',
          details: {
            privateStorageHealth: blockedHealth,
          },
        }),
      );
      expect(replaceBranchSpy).not.toHaveBeenCalled();
      expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(chatCompletionCallsBeforeBlock);
      expect(useChatStore.getState().getActiveThread()?.messages).toEqual(threadBeforeBlock?.messages);
    } finally {
      replaceBranchSpy.mockRestore();
    }
  });

  it('keeps backgrounded generation alive until completion resolves', async () => {
    let onToken: ((token: string) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Finished in background' });
        }),
    );

    const getSession = renderHookHarness();

    await act(async () => {
      void getSession()?.appendUserMessage('Continue while backgrounded');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });

    await act(async () => {
      emitAppState('background');
      onToken?.('Finished in background');
      resolveCompletion?.();
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('idle');
    });

    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Finished in background',
        state: 'complete',
      }),
    );
  });

  it('flushes pending streaming content into bounded storage before backgrounding', async () => {
    let onToken: ((token: string) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;
    let sendPromise: Promise<void> | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Finished after background flush' });
        }),
    );

    const getSession = renderHookHarness();

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Persist partial before background');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });

    const threadId = useChatStore.getState().activeThreadId;
    expect(threadId).toBeTruthy();
    const durableRecordBeforeBackground = storage.getString(getChatThreadStorageKey(threadId ?? ''));

    await act(async () => {
      onToken?.('Partial before background');
      emitAppState('background');
    });

    expect(storage.getString(getChatThreadStorageKey(threadId ?? ''))).toBe(durableRecordBeforeBackground);
    expect(readChatStreamingProgressRecord(storage, threadId ?? '')).toEqual({
      ok: true,
      value: expect.objectContaining({ content: 'Partial before background' }),
    });

    await act(async () => {
      resolveCompletion?.();
      await sendPromise;
    });
    expectNoStreamingProgressArtifacts(threadId ?? '');
  });

  it('does not throw when background persistence flush hits blocked private storage', async () => {
    renderHookHarness();

    await act(async () => {
      const threadId = useChatStore.getState().createThread({
        modelId: 'author/model-q4',
        presetId: 'preset-1',
        presetSnapshot: {
          id: 'preset-1',
          name: 'Helpful Assistant',
          systemPrompt: 'Be concise.',
        },
        paramsSnapshot: {
          temperature: 0.7,
          topP: 0.9,
          maxTokens: 1024,
          seed: null,
        },
      });
      const assistantMessageId = useChatStore.getState().createAssistantPlaceholder(threadId);
      useChatStore.getState().patchAssistantMessage(threadId, assistantMessageId, {
        content: 'Partial before blocked background flush',
        state: 'streaming',
      });
    });

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const privateStorageError = new PrivateStorageUnavailableError('encrypted_open_failed', {
      status: 'blocked',
      reason: 'encrypted_open_failed',
      retryable: true,
      requiresExplicitReset: true,
      lastUpdatedAt: 1,
    });
    const appStorage = getAppStorage();
    const originalSet = appStorage.set;
    appStorage.set = jest.fn(() => {
      throw privateStorageError;
    }) as unknown as typeof appStorage.set;

    try {
      await act(async () => {
        expect(() => emitAppState('background')).not.toThrow();
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('background chat persistence'),
        { errorName: privateStorageError.name },
      );
    } finally {
      appStorage.set = originalSet;
      warnSpy.mockRestore();
    }
  });

  it('marks orphaned generating state as stopped when returning to foreground', async () => {
    renderHookHarness();

    await act(async () => {
      useChatStore.setState({
        threads: {
          'thread-1': {
            id: 'thread-1',
            title: 'Recovered thread',
          modelId: 'author/model-q4',
          presetId: 'preset-1',
          presetSnapshot: {
            id: 'preset-1',
            name: 'Helpful Assistant',
            systemPrompt: 'Be concise.',
          },
          paramsSnapshot: {
            temperature: 0.7,
            topP: 0.9,
              maxTokens: 1024,
            seed: null,
            },
            messages: [
              {
                id: 'assistant-1',
                role: 'assistant',
                content: 'Partial reply',
                createdAt: 1,
                state: 'stopped',
              },
            ],
            createdAt: 1,
            updatedAt: 1,
            status: 'generating',
          },
        },
        activeThreadId: 'thread-1',
      });
    });

    await act(async () => {
      emitAppState('background');
      emitAppState('active');
    });

    expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
  });

  it('keeps foreground orphan thread-status persistence failures controllable with Stop', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      useChatStore.setState({
        threads: {
          'thread-foreground-orphan-status': {
            id: 'thread-foreground-orphan-status',
            title: 'Recovered thread',
            modelId: 'author/model-q4',
            presetId: 'preset-1',
            presetSnapshot: {
              id: 'preset-1',
              name: 'Helpful Assistant',
              systemPrompt: 'Be concise.',
            },
            paramsSnapshot: {
              temperature: 0.7,
              topP: 0.9,
              maxTokens: 1024,
              seed: null,
            },
            messages: [{
              id: 'assistant-foreground-orphan-status',
              role: 'assistant',
              content: 'Recovered partial',
              createdAt: 1,
              state: 'stopped',
            }],
            createdAt: 1,
            updatedAt: 1,
            status: 'generating',
          },
        },
        activeThreadId: 'thread-foreground-orphan-status',
      });
    });

    const terminalError = new Error('simulated orphan thread-status write failure');
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const finalizeThreadStatus = useChatStore.getState().finalizeThreadStatus;
    const failingFinalizeThreadStatus = jest
      .fn()
      .mockImplementationOnce(() => {
        throw terminalError;
      })
      .mockImplementation(finalizeThreadStatus);
    useChatStore.setState({ finalizeThreadStatus: failingFinalizeThreadStatus });

    try {
      await act(async () => {
        expect(() => {
          emitAppState('background');
          emitAppState('active');
        }).not.toThrow();
      });

      expect(failingFinalizeThreadStatus).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[ChatSession] Foreground orphan recovery is waiting for private storage',
        { errorName: terminalError.name },
      );
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');

      await act(async () => {
        await getSession()?.stopGeneration();
      });

      expect(failingFinalizeThreadStatus).toHaveBeenCalledTimes(2);
      expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    } finally {
      await act(async () => {
        useChatStore.setState({ finalizeThreadStatus });
      });
      warnSpy.mockRestore();
    }
  });

  it('keeps foreground orphan recovery controllable when its terminal write fails', async () => {
    const getSession = renderHookHarness();
    let threadId = '';
    let assistantMessageId = '';
    await act(async () => {
      threadId = useChatStore.getState().createThread({
        modelId: 'author/model-q4',
        presetId: 'preset-1',
        presetSnapshot: {
          id: 'preset-1',
          name: 'Helpful Assistant',
          systemPrompt: 'Be concise.',
        },
        paramsSnapshot: {
          temperature: 0.7,
          topP: 0.9,
          maxTokens: 1024,
          seed: null,
        },
      });
      useChatStore.getState().setActiveThread(threadId);
      assistantMessageId = useChatStore.getState().createAssistantPlaceholder(threadId);
      useChatStore.getState().patchAssistantMessage(threadId, assistantMessageId, {
        content: 'Recoverable foreground partial',
      });
      flushPendingChatPersistenceWrites('background');
      resetSharedGenerationStateForTests();
    });

    const appStorage = getAppStorage() as unknown as { set: jest.Mock };
    const originalSet = appStorage.set;
    const terminalError = new Error('simulated foreground terminal write failure');
    let didFail = false;
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    appStorage.set = jest.fn(function failForegroundTerminalWrite(
      this: unknown,
      key: string,
      value: unknown,
    ) {
      if (
        !didFail
        && key === getChatThreadStorageKey(threadId)
        && typeof value === 'string'
        && value.includes('Recoverable foreground partial')
      ) {
        didFail = true;
        throw terminalError;
      }
      return originalSet.call(this, key, value);
    });

    try {
      await act(async () => {
        expect(() => {
          emitAppState('background');
          emitAppState('active');
        }).not.toThrow();
      });
    } finally {
      appStorage.set = originalSet;
    }

    expect(didFail).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      '[ChatSession] Foreground recovery is waiting for private storage',
      { errorName: terminalError.name },
    );
    warnSpy.mockRestore();
    expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        id: assistantMessageId,
        content: 'Recoverable foreground partial',
        state: 'streaming',
      }),
    );

    await act(async () => {
      await getSession()?.stopGeneration();
    });

    expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    expect(useChatStore.getState().getActiveThread()?.messages.at(-1)).toEqual(
      expect.objectContaining({
        id: assistantMessageId,
        content: 'Recoverable foreground partial',
        state: 'stopped',
      }),
    );
  });

  it('does not stop a live generation when another hook instance returns to foreground', async () => {
    let onToken: ((token: string) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Completed normally' });
        }),
    );

    const getPrimarySession = renderHookHarness();
    renderHookHarness();

    await act(async () => {
      void getPrimarySession()?.appendUserMessage('Keep streaming');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });

    await act(async () => {
      emitAppState('background');
      emitAppState('active');
    });

    expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');

    await act(async () => {
      onToken?.('Completed normally');
      resolveCompletion?.();
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('idle');
    });
  });

  it('keeps a generating thread alive on foreground recovery while background inference tracking is still active', async () => {
    renderHookHarness();

    await act(async () => {
      useChatStore.setState({
        threads: {
          'thread-1': {
            id: 'thread-1',
            title: 'Recovered thread',
            modelId: 'author/model-q4',
            presetId: 'preset-1',
            presetSnapshot: {
              id: 'preset-1',
              name: 'Helpful Assistant',
              systemPrompt: 'Be concise.',
            },
            paramsSnapshot: {
              temperature: 0.7,
              topP: 0.9,
              maxTokens: 1024,
              seed: null,
            },
            messages: [
              {
                id: 'assistant-1',
                role: 'assistant',
                content: 'Still streaming',
                createdAt: 1,
                state: 'stopped',
              },
            ],
            createdAt: 1,
            updatedAt: 1,
            status: 'generating',
          },
        },
        activeThreadId: 'thread-1',
      });
      await backgroundTaskService.startBackgroundInference('Recovered model');
    });

    await act(async () => {
      emitAppState('background');
      emitAppState('active');
    });

    expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
  });

  it('marks an orphaned generating thread as stopped when only a background download task is active', async () => {
    renderHookHarness();

    await act(async () => {
      useChatStore.setState({
        threads: {
          'thread-1': {
            id: 'thread-1',
            title: 'Interrupted thread',
            modelId: 'author/model-q4',
            presetId: 'preset-1',
            presetSnapshot: {
              id: 'preset-1',
              name: 'Helpful Assistant',
              systemPrompt: 'Be concise.',
            },
            paramsSnapshot: {
              temperature: 0.7,
              topP: 0.9,
              maxTokens: 1024,
              seed: null,
            },
            messages: [
              {
                id: 'assistant-1',
                role: 'assistant',
                content: 'Interrupted output',
                createdAt: 1,
                state: 'stopped',
              },
            ],
            createdAt: 1,
            updatedAt: 1,
            status: 'generating',
          },
        },
        activeThreadId: 'thread-1',
      });
      await backgroundTaskService.startBackgroundDownload({ type: 'downloadPaused' });
      await (backgroundTaskService as any).handleAppStateChange('background');
    });

    await act(async () => {
      emitAppState('background');
      emitAppState('active');
    });

    expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
  });

  it('sends only one interrupted notification when iOS expiration stops generation', async () => {
    let onToken: ((token: string) => void) | undefined;
    let resolveCompletion: (() => void) | undefined;
    let sendPromise: Promise<void> | undefined;
    const interruptedSpy = jest.spyOn(notificationService, 'sendInterruptedNotification').mockResolvedValue(undefined);

    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      value: 'background',
    });

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) =>
        new Promise((resolve) => {
          onToken = tokenHandler;
          resolveCompletion = () => resolve({ text: 'Stopped after expiration' });
        }),
    );

    const getSession = renderHookHarness();

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Expire this response');
    });

    await waitFor(() => {
      expect(BackgroundTaskServiceOnExpirationHandler()).toEqual(expect.any(Function));
      expect(onToken).toEqual(expect.any(Function));
    });

    await act(async () => {
      onToken?.('Partial before expiration');
      BackgroundTaskServiceOnExpirationHandler()?.();
      resolveCompletion?.();
      await sendPromise;
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    });

    const thread = useChatStore.getState().getActiveThread();
    const persistedRecord = readPersistedThreadRecord(thread?.id);
    const persistedAssistant = persistedRecord.thread?.messages?.at(-1);
    expect(persistedRecord.thread?.status).toBe('stopped');
    expect(persistedAssistant).toEqual(expect.objectContaining({
      role: 'assistant',
      content: 'Partial before expiration',
      state: 'stopped',
    }));
    expect(persistedRecord.thread?.messages?.some((message) => message.state === 'streaming')).toBe(false);
    expect(interruptedSpy).toHaveBeenCalledTimes(1);
    expect(performanceMonitor.snapshot().counters).toEqual(expect.objectContaining({
      'chat.turn.finalize': 1,
      'chat.turn.storeMutations': 1,
      'chat.turn.persistenceTransactions': 1,
    }));
  });

  it('logs rejected expiration stop without changing stopped notification flow', async () => {
    let resolveCompletion: (() => void) | undefined;
    const stopError = new Error('expiration stop failed');
    const interruptedSpy = jest.spyOn(notificationService, 'sendInterruptedNotification').mockResolvedValue(undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      value: 'background',
    });

    (llmEngineService.stopCompletion as jest.Mock).mockRejectedValueOnce(stopError);
    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCompletion = () => resolve({ text: 'Stopped after rejected expiration stop' });
        }),
    );

    try {
      const getSession = renderHookHarness();
      let sendPromise: Promise<void> | undefined;

      await act(async () => {
        sendPromise = getSession()?.appendUserMessage('Expire and reject stop');
      });

      await waitFor(() => {
        expect(BackgroundTaskServiceOnExpirationHandler()).toEqual(expect.any(Function));
      });

      await act(async () => {
        BackgroundTaskServiceOnExpirationHandler()?.();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
      });

      expect(llmEngineService.stopCompletion).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[ChatSession] Failed to stop expired completion',
        { errorName: 'Error' },
      );
      expect(interruptedSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveCompletion?.();
        await sendPromise;
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('cancels prompt preparation when background expiration fires before native completion starts', async () => {
    let resolvePromptCount: (() => void) | undefined;
    const interruptedSpy = jest.spyOn(notificationService, 'sendInterruptedNotification').mockResolvedValue(undefined);

    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      value: 'background',
    });
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => {
        resolvePromptCount = () => resolve(16);
      }),
    );

    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;

    await act(async () => {
      sendPromise = getSession()?.appendUserMessage('Expire during prompt prep');
    });

    await waitFor(() => {
      expect(BackgroundTaskServiceOnExpirationHandler()).toEqual(expect.any(Function));
      expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
    });

    await act(async () => {
      BackgroundTaskServiceOnExpirationHandler()?.();
      await Promise.resolve();
    });

    expect(llmEngineService.cancelActiveContextOperations).toHaveBeenCalledTimes(1);
    expect(llmEngineService.stopCompletion).toHaveBeenCalledTimes(1);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(interruptedSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePromptCount?.();
      await sendPromise;
    });

    const thread = useChatStore.getState().getActiveThread();
    expect(thread?.status).toBe('stopped');
    expect(thread?.messages.at(-1)).toEqual(expect.objectContaining({
      role: 'assistant',
      state: 'stopped',
    }));
  });

  it('rejects a prompt mutation while a prepared regeneration owns the thread', async () => {
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Initial prompt');
    });

    const thread = useChatStore.getState().getActiveThread()!;
    const fixedNow = thread.updatedAt;
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(fixedNow);
    let resolvePromptCount: ((tokens: number) => void) | undefined;
    let regenerationPromise: Promise<boolean> | undefined;
    let regenerationResult: boolean | undefined;
    exactPromptTokenCache.clear();
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      ({ messages, chatBlocking }: { messages: any[]; chatBlocking?: boolean }) => {
        if (chatBlocking === false) {
          return Promise.resolve(estimateLlmMessagesTokens(messages as any));
        }

        return new Promise<number>((resolve) => {
          resolvePromptCount = resolve;
        });
      },
    );

    try {
      await act(async () => {
        regenerationPromise = getSession()?.regenerateLastResponse();
      });
      await waitFor(() => {
        expect((llmEngineService.countPromptTokens as jest.Mock).mock.calls.some(
          ([call]) => call.chatBlocking !== false,
        )).toBe(true);
      });

      const revisionBeforeMutation = useChatStore.getState().inferenceRevision;
      act(() => {
        useChatStore.getState().updateThreadPresetSnapshot(
          thread.id,
          'preset-fixed-clock-change',
          {
            id: 'preset-fixed-clock-change',
            name: 'Fixed clock change',
            systemPrompt: 'Prompt semantics changed while tokenization was pending.',
          },
        );
      });
      expect(useChatStore.getState().getThread(thread.id)?.updatedAt).toBe(fixedNow);
      expect(useChatStore.getState().inferenceRevision).toBe(revisionBeforeMutation);

      await act(async () => {
        resolvePromptCount?.(32);
        regenerationResult = await regenerationPromise;
      });
    } finally {
      resolvePromptCount?.(32);
      nowSpy.mockRestore();
    }

    expect(regenerationResult).toBe(true);
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().getThread(thread.id)?.presetSnapshot.systemPrompt)
      .toBe(thread.presetSnapshot.systemPrompt);
  });

  it('builds inference context from frozen preset snapshot, history, and params', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('First prompt');
    });

    (getSettings as jest.Mock).mockReturnValue({
      activeModelId: 'author/model-q4',
      activePresetId: 'preset-2',
      temperature: 1.4,
      topP: 0.4,
      maxTokens: 256,
    });
    (presetManager.getPreset as jest.Mock).mockReturnValueOnce({
      id: 'preset-2',
      name: 'Changed Preset',
      systemPrompt: 'Use a different tone.',
    });

    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Frozen reply');
        return { text: 'Frozen reply' };
      },
    );

    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });

    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        messages: expect.arrayContaining([
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'First prompt' },
        ]),
        params: expect.objectContaining({
          temperature: 0.7,
          top_p: 0.9,
          n_predict: 1024,
        }),
      }),
    );
  });

  it('caps n_predict to the remaining estimated context budget', async () => {
    const getSession = renderHookHarness();
    const longPrompt = 'A'.repeat(120);

    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(150);
    (getGenerationParametersForModel as jest.Mock).mockImplementation(() => ({
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 70,
    }));

    await act(async () => {
      await getSession()?.appendUserMessage(longPrompt);
    });

    expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          n_predict: 41,
        }),
      }),
    );
  });

  it('keeps the thread model authoritative when the global and engine model change', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('First prompt');
    });

    const originalThread = useChatStore.getState().getActiveThread();

    expect(originalThread?.modelId).toBe('author/model-q4');
    expect(originalThread?.activeModelId).toBe('author/model-q4');

    (getSettings as jest.Mock).mockReturnValue({
      activeModelId: 'author/model-q8',
      activePresetId: 'preset-1',
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 1024,
    });
    (llmEngineService.getState as jest.Mock).mockReturnValue({
      status: EngineStatus.READY,
      activeModelId: 'author/model-q8',
    });

    await act(async () => {
      await expect(
        getSession()?.appendUserMessage('Use a different model now'),
      ).rejects.toMatchObject({
        code: 'chat_model_mismatch',
      });
    });

    const state = useChatStore.getState();
    const activeThread = state.getActiveThread();

    expect(activeThread?.id).toBe(originalThread?.id);
    expect(activeThread?.modelId).toBe('author/model-q4');
    expect(activeThread?.activeModelId).toBe('author/model-q4');

    const roles = activeThread?.messages.map((message) => message.role);
    expect(roles).toEqual(['user', 'assistant']);
    expect(activeThread?.messages.some((message) => message.kind === 'model_switch')).toBe(false);
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);

    expect(originalThread?.modelId).toBe('author/model-q4');
    expect(state.getConversationIndex()).toHaveLength(1);
  });

  it('does not block regenerating when the global active model differs from the thread model', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('First prompt');
    });

    (getSettings as jest.Mock).mockReturnValue({
      activeModelId: 'author/model-q8',
      activePresetId: 'preset-1',
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 1024,
    });

    let didRegenerate = false;
    await act(async () => {
      didRegenerate = await getSession()?.regenerateLastResponse() ?? false;
    });

    expect(didRegenerate).toBe(true);
    expect(useChatStore.getState().getActiveThread()?.messages.some((message) => message.kind === 'model_switch')).toBe(false);
  });

  it('regenerateLastResponse after trailing model_switch uses transient branch replacement', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    let resolvePromptCount: (() => void) | undefined;
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      ({ messages, chatBlocking }: { messages: any[]; chatBlocking?: boolean }) => {
        if (chatBlocking === false) {
          return Promise.resolve(estimateLlmMessagesTokens(messages as any));
        }
        return new Promise((resolve) => {
          resolvePromptCount = () => resolve(16);
        });
      },
    );
    let regenerationPromise: Promise<boolean> | undefined;

    try {
      await act(async () => {
        regenerationPromise = getSession()?.regenerateLastResponse();
      });
      await waitFor(() => {
        expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
      });

      expect(useChatStore.getState().threads[prepared.threadId]).toBe(prepared.rawThread);
      expect(useChatStore.getState().getThread(prepared.threadId)).toEqual(expect.objectContaining({
        status: 'generating',
        messages: [
          expect.objectContaining({
            id: prepared.targetUserMessageId,
            modelId: 'author/model-q8',
          }),
          expect.objectContaining({
            role: 'assistant',
            content: '',
            state: 'streaming',
            modelId: 'author/model-q8',
          }),
        ],
      }));
    } finally {
      await act(async () => {
        await getSession()?.stopGeneration();
        resolvePromptCount?.();
        await regenerationPromise;
      });
    }
  });

  it('regenerateLastResponse after trailing model_switch does not write durable history before first token', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    (getGenerationParametersForModel as jest.Mock).mockReturnValue({
      temperature: 0.35,
      topP: 0.8,
      topK: 32,
      minP: 0.02,
      repetitionPenalty: 1.1,
      maxTokens: 768,
      reasoningEffort: 'medium',
      seed: 7,
    });
    let resolvePromptCount: (() => void) | undefined;
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      ({ messages, chatBlocking }: { messages: any[]; chatBlocking?: boolean }) => {
        if (chatBlocking === false) {
          return Promise.resolve(estimateLlmMessagesTokens(messages as any));
        }
        return new Promise((resolve) => {
        resolvePromptCount = () => resolve(16);
        });
      },
    );
    const appStorage = getAppStorage() as unknown as { set: jest.Mock };
    const originalSet = appStorage.set;
    const writtenKeys: string[] = [];
    appStorage.set = jest.fn(function capturePreOutputWrite(this: unknown, key: string, value: unknown) {
      writtenKeys.push(key);
      return originalSet.call(this, key, value);
    });
    let regenerationPromise: Promise<boolean> | undefined;

    try {
      await act(async () => {
        regenerationPromise = getSession()?.regenerateLastResponse();
      });
      await waitFor(() => {
        expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
      });

      expect(storage.getString(getChatThreadStorageKey(prepared.threadId))).toBe(
        prepared.durableRecord,
      );
      expect(useChatStore.getState().threads[prepared.threadId].paramsSnapshot.temperature).toBe(0.7);
      expect(useChatStore.getState().getThread(prepared.threadId)?.paramsSnapshot).toEqual(
        prepared.rawThread.paramsSnapshot,
      );
      expect(writtenKeys).not.toContain(getChatThreadStorageKey(prepared.threadId));
      expect(writtenKeys).not.toContain(CHAT_PERSISTENCE_PENDING_INDEX_COMMIT_KEY);
      expect(writtenKeys).not.toContain(CHAT_PERSISTENCE_INDEX_KEY);
      expectNoStreamingProgressArtifacts(prepared.threadId);
    } finally {
      appStorage.set = originalSet;
      await act(async () => {
        await getSession()?.stopGeneration();
        resolvePromptCount?.();
        await regenerationPromise;
      });
    }
  });

  it('stop during prompt preparation restores the previous model-switch branch', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    const originalMessageIds = prepared.rawThread.messages.map((message) => message.id);
    let resolvePromptCount: (() => void) | undefined;
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      ({ messages, chatBlocking }: { messages: any[]; chatBlocking?: boolean }) => {
        if (chatBlocking === false) {
          return Promise.resolve(estimateLlmMessagesTokens(messages as any));
        }
        return new Promise((resolve) => {
        resolvePromptCount = () => resolve(16);
        });
      },
    );
    let regenerationPromise: Promise<boolean> | undefined;

    await act(async () => {
      regenerationPromise = getSession()?.regenerateLastResponse();
    });
    await waitFor(() => {
      expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
    });
    await act(async () => {
      await getSession()?.stopGeneration();
    });

    const restored = useChatStore.getState().getActiveThread()!;
    expect(restored.status).toBe('idle');
    expect(restored.messages.map((message) => message.id)).toEqual(originalMessageIds);
    expect(restored.messages[1]).toEqual(expect.objectContaining({
      content: 'Hello back',
      state: 'complete',
    }));
    expect(restored.messages.at(-1)?.kind).toBe('model_switch');

    await act(async () => {
      resolvePromptCount?.();
      await regenerationPromise;
    });

    const afterLatePromptPreparation = useChatStore.getState().getActiveThread()!;
    expect(afterLatePromptPreparation.status).toBe('idle');
    expect(afterLatePromptPreparation.messages.map((message) => message.id)).toEqual(originalMessageIds);
    expectNoStreamingProgressArtifacts(prepared.threadId);
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it('clears a normal send during prompt counting and isolates the next generation', async () => {
    const getSession = renderHookHarness();
    const oldPromptCount = createDeferred<number>();
    let blockingPromptCountCalls = 0;
    exactPromptTokenCache.clear();
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      ({ messages, chatBlocking }: { messages: any[]; chatBlocking?: boolean }) => {
        if (chatBlocking === false) {
          return Promise.resolve(estimateLlmMessagesTokens(messages as any));
        }

        blockingPromptCountCalls += 1;
        if (blockingPromptCountCalls === 1) {
          return oldPromptCount.promise;
        }
        return Promise.resolve(estimateLlmMessagesTokens(messages as any));
      },
    );
    let oldSendPromise: Promise<void> | undefined;

    act(() => {
      oldSendPromise = getSession()?.appendUserMessage('Request cleared during prompt count');
    });
    await waitFor(() => {
      expect(blockingPromptCountCalls).toBe(1);
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });
    const clearedThreadId = useChatStore.getState().activeThreadId!;

    await act(async () => {
      await expect(clearChatHistory()).resolves.toBe(1);
    });

    expect(llmEngineService.cancelActiveContextOperations).toHaveBeenCalledTimes(1);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
    expect(storage.getString(getChatThreadStorageKey(clearedThreadId))).toBeUndefined();
    expectNoStreamingProgressArtifacts(clearedThreadId);

    await act(async () => {
      await getSession()?.appendUserMessage('Fresh request after clear');
    });

    const freshThread = useChatStore.getState().getActiveThread()!;
    expect(freshThread.id).not.toBe(clearedThreadId);
    expect(freshThread.messages.map((message) => message.content)).toEqual([
      'Fresh request after clear',
      'Hello back',
    ]);
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);

    await act(async () => {
      oldPromptCount.resolve(16);
      await oldSendPromise;
    });

    expect(useChatStore.getState().getActiveThread()).toEqual(freshThread);
    expect(useChatStore.getState().getActiveThread()?.messages.map(
      (message) => message.content,
    )).toEqual([
      'Fresh request after clear',
      'Hello back',
    ]);
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expectNoStreamingProgressArtifacts(clearedThreadId);
  });

  it('clears history during pre-native branch regeneration without a late restore', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    let resolvePromptCount: (() => void) | undefined;
    exactPromptTokenCache.clear();
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      ({ messages, chatBlocking }: { messages: any[]; chatBlocking?: boolean }) => {
        if (chatBlocking === false) {
          return Promise.resolve(estimateLlmMessagesTokens(messages as any));
        }
        return new Promise((resolve) => {
          resolvePromptCount = () => resolve(16);
        });
      },
    );
    let regenerationPromise: Promise<boolean> | undefined;

    await act(async () => {
      regenerationPromise = getSession()?.regenerateLastResponse();
    });
    await waitFor(() => {
      expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
    });

    await act(async () => {
      await expect(clearChatHistory()).resolves.toBe(1);
    });

    expect(llmEngineService.cancelActiveContextOperations).toHaveBeenCalledTimes(1);
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
    expect(storage.getString(getChatThreadStorageKey(prepared.threadId))).toBeUndefined();
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);

    await act(async () => {
      resolvePromptCount?.();
      await regenerationPromise;
    });

    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
    expectNoStreamingProgressArtifacts(prepared.threadId);
  });

  it('clears history at the native-completion boundary without resurrecting the branch', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    const completion = createDeferred<{ text: string }>();
    let clearPromise: Promise<number> | undefined;
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(() => {
      clearPromise = clearChatHistory();
      return completion.promise;
    });
    let regenerationPromise: Promise<boolean> | undefined;

    await act(async () => {
      regenerationPromise = getSession()?.regenerateLastResponse();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(clearPromise).toBeDefined();
    });
    await act(async () => {
      await expect(clearPromise).resolves.toBe(1);
    });

    expect(llmEngineService.interruptActiveCompletion).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));

    await act(async () => {
      completion.resolve({ text: 'Late branch completion' });
      await regenerationPromise;
    });

    expect(useChatStore.getState()).toEqual(expect.objectContaining({
      activeThreadId: null,
      threads: {},
    }));
    expect(storage.getString(getChatThreadStorageKey(prepared.threadId))).toBeUndefined();
    expectNoStreamingProgressArtifacts(prepared.threadId);
    expect(backgroundTaskService.isTaskActive('inference')).toBe(false);
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it('prompt preparation error before first token restores the previous branch', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    const originalMessageIds = prepared.rawThread.messages.map((message) => message.id);
    const promptError = new AppError(
      'message_too_long',
      'branch prompt preparation failed',
    );
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    let didRejectGenerationCount = false;
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      ({ messages, chatBlocking }: { messages: any[]; chatBlocking?: boolean }) => {
        if (chatBlocking === false) {
          return Promise.resolve(estimateLlmMessagesTokens(messages as any));
        }
        if (!didRejectGenerationCount) {
          didRejectGenerationCount = true;
          return Promise.reject(promptError);
        }
        return Promise.resolve(estimateLlmMessagesTokens(messages as any));
      },
    );
    let thrown: unknown;

    await act(async () => {
      try {
        await getSession()?.regenerateLastResponse();
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toBeTruthy();
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().getActiveThread()?.messages.map(
      (message) => message.id,
    )).toEqual(originalMessageIds);
    expect(useChatStore.getState().getActiveThread()?.status).toBe('idle');
    expectNoStreamingProgressArtifacts(prepared.threadId);
  });

  it('partial output followed by stop commits the partial new branch', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    let resolveCompletion: (() => void) | undefined;
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      ({ onToken }: { onToken?: (token: string) => void }) => new Promise((resolve) => {
        onToken?.('Partial branch output');
        resolveCompletion = () => resolve({ text: 'Partial branch output' });
      }),
    );
    let regenerationPromise: Promise<boolean> | undefined;

    await act(async () => {
      regenerationPromise = getSession()?.regenerateLastResponse();
    });
    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.messages.at(-1)?.content).toBe(
        'Partial branch output',
      );
    });
    await act(async () => {
      await getSession()?.stopGeneration();
    });

    const stopped = useChatStore.getState().getActiveThread()!;
    expect(stopped.messages).toHaveLength(2);
    expect(stopped.messages[0]).toEqual(expect.objectContaining({
      id: prepared.targetUserMessageId,
      modelId: 'author/model-q8',
    }));
    expect(stopped.messages[1]).toEqual(expect.objectContaining({
      role: 'assistant',
      content: 'Partial branch output',
      state: 'stopped',
      modelId: 'author/model-q8',
    }));
    expect(stopped.messages.some((message) => message.kind === 'model_switch')).toBe(false);
    const stoppedMessageIds = stopped.messages.map((message) => message.id);
    const completionCallCount = (llmEngineService.chatCompletion as jest.Mock).mock.calls.length;

    await act(async () => {
      resolveCompletion?.();
      await regenerationPromise;
    });

    const afterLateCompletion = useChatStore.getState().getActiveThread()!;
    expect(afterLateCompletion.status).toBe('stopped');
    expect(afterLateCompletion.messages.map((message) => message.id)).toEqual(stoppedMessageIds);
    expect(afterLateCompletion.messages.at(-1)).toEqual(expect.objectContaining({
      content: 'Partial branch output',
      state: 'stopped',
    }));
    expectNoStreamingProgressArtifacts(prepared.threadId);
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(completionCallCount);
  });

  it('retains an exact recovery controller when a terminal durable write fails', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    performanceMonitor.clear();
    const completionNotificationSpy = jest
      .spyOn(notificationService, 'sendCompletionNotification')
      .mockResolvedValue(undefined);
    const errorNotificationSpy = jest
      .spyOn(notificationService, 'sendInferenceErrorNotification')
      .mockResolvedValue(undefined);
    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      value: 'background',
    });
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Recoverable terminal-write partial');
        return { text: 'Recoverable terminal-write partial' };
      },
    );
    const appStorage = getAppStorage() as unknown as { set: jest.Mock };
    const originalSet = appStorage.set;
    let didFailTerminalWrite = false;
    const threadWriteValues: string[] = [];
    appStorage.set = jest.fn(function failOneTerminalWrite(this: unknown, key: string, value: unknown) {
      if (key === getChatThreadStorageKey(prepared.threadId) && typeof value === 'string') {
        threadWriteValues.push(value);
        if (!didFailTerminalWrite && value.includes('Recoverable terminal-write partial')) {
          didFailTerminalWrite = true;
          throw new Error('simulated hook terminal write failure');
        }
      }
      return originalSet.call(this, key, value);
    });
    let thrown: unknown;

    try {
      await act(async () => {
        try {
          await getSession()?.regenerateLastResponse();
        } catch (error) {
          thrown = error;
        }
      });
    } finally {
      appStorage.set = originalSet;
    }

    expect(thrown).toBeTruthy();
    expect(performanceMonitor.snapshot().events.filter(
      (event) => event.name === 'chat.generation.outcome',
    ).map((event) => event.meta?.outcome)).toEqual(['persistence_failed']);
    expect(completionNotificationSpy).not.toHaveBeenCalled();
    expect(errorNotificationSpy).not.toHaveBeenCalled();
    expect(didFailTerminalWrite).toBe(true);
    expect(threadWriteValues.filter((value) => (
      value.includes('Recoverable terminal-write partial')
    ))).toHaveLength(1);
    expect(useChatStore.getState().threads[prepared.threadId]).toBe(prepared.rawThread);
    expect(useChatStore.getState().getThread(prepared.threadId)?.messages.at(-1)).toEqual(
      expect.objectContaining({
        content: 'Recoverable terminal-write partial',
        state: 'streaming',
      }),
    );
    expect(storage.getString(getChatThreadStorageKey(prepared.threadId))).toBe(
      prepared.durableRecord,
    );
    expect(readChatStreamingProgressRecord(storage, prepared.threadId)).toEqual({
      ok: true,
      value: expect.objectContaining({
        content: 'Recoverable terminal-write partial',
        branchReplacement: expect.any(Object),
      }),
    });

    const retryThreadWrites: string[] = [];
    appStorage.set = jest.fn(function captureRecoveryWrite(this: unknown, key: string, value: unknown) {
      if (key === getChatThreadStorageKey(prepared.threadId) && typeof value === 'string') {
        retryThreadWrites.push(value);
      }
      return originalSet.call(this, key, value);
    });
    try {
      await act(async () => {
        await getSession()?.stopGeneration();
      });
    } finally {
      appStorage.set = originalSet;
    }

    expect(retryThreadWrites.filter((value) => (
      value.includes('Recoverable terminal-write partial')
    ))).toHaveLength(1);
    expect(useChatStore.getState().getThread(prepared.threadId)?.status).toBe('idle');
    expect(useChatStore.getState().getThread(prepared.threadId)?.messages).toEqual([
      expect.objectContaining({ id: prepared.targetUserMessageId }),
      expect.objectContaining({
        content: 'Recoverable terminal-write partial',
        state: 'complete',
      }),
    ]);
    expect(readChatStreamingProgressRecord(storage, prepared.threadId)).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(performanceMonitor.snapshot().events.filter(
      (event) => event.name === 'chat.generation.outcome',
    ).map((event) => event.meta?.outcome)).toEqual(['persistence_failed']);
    expect(completionNotificationSpy).not.toHaveBeenCalled();
    expect(errorNotificationSpy).not.toHaveBeenCalled();
  });

  it('interrupts branch generation and preserves recovery state when stop persistence fails', async () => {
    const getSession = renderHookHarness();
    const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
    let resolveCompletion: (() => void) | undefined;
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      ({ onToken }: { onToken?: (token: string) => void }) => new Promise((resolve) => {
        onToken?.('Recoverable failed-stop partial');
        resolveCompletion = () => resolve({ text: 'Recoverable failed-stop partial' });
      }),
    );
    let regenerationPromise: Promise<boolean> | undefined;

    await act(async () => {
      regenerationPromise = getSession()?.regenerateLastResponse();
    });
    await waitFor(() => {
      expect(readChatStreamingProgressRecord(storage, prepared.threadId)).toEqual({
        ok: true,
        value: expect.objectContaining({
          content: 'Recoverable failed-stop partial',
          branchReplacement: expect.any(Object),
        }),
      });
    });

    const appStorage = getAppStorage() as unknown as { set: jest.Mock };
    const originalSet = appStorage.set;
    const persistenceSentinel = 'hf_PRIVATE_PERSISTENCE_SENTINEL';
    const terminalWriteError = new Error(`simulated stop terminal write failure ${persistenceSentinel}`);
    terminalWriteError.name = 'PROMPT_PERSISTENCE_NAME_SENTINEL';
    const terminalThreadWrites: string[] = [];
    let shouldFailTerminalWrite = true;
    appStorage.set = jest.fn(function failStopTerminalWrite(
      this: unknown,
      key: string,
      value: unknown,
    ) {
      if (key === getChatThreadStorageKey(prepared.threadId) && typeof value === 'string') {
        terminalThreadWrites.push(value);
        if (shouldFailTerminalWrite && value.includes('Recoverable failed-stop partial')) {
          shouldFailTerminalWrite = false;
          throw terminalWriteError;
        }
      }
      return originalSet.call(this, key, value);
    });
    let stopError: unknown;

    try {
      await act(async () => {
        try {
          await getSession()?.stopGeneration();
        } catch (error) {
          stopError = error;
        }
      });

      expect(stopError).toEqual(expect.objectContaining({
        name: 'AppError',
        cause: undefined,
        details: { errorName: 'Error' },
      }));
      expect(JSON.stringify(stopError)).not.toContain(persistenceSentinel);
      expect(JSON.stringify(stopError)).not.toContain('PROMPT_PERSISTENCE_NAME_SENTINEL');
      expect(llmEngineService.interruptActiveCompletion).toHaveBeenCalledTimes(1);
      expect(terminalThreadWrites.filter((value) => (
        value.includes('Recoverable failed-stop partial')
      ))).toHaveLength(1);
      expect(terminalThreadWrites.at(-1)).toBe(prepared.durableRecord);
      expect(useChatStore.getState().threads[prepared.threadId]).toBe(prepared.rawThread);
      expect(useChatStore.getState().getThread(prepared.threadId)?.messages.at(-1)).toEqual(
        expect.objectContaining({
          content: 'Recoverable failed-stop partial',
          state: 'streaming',
        }),
      );
      expect(storage.getString(getChatThreadStorageKey(prepared.threadId))).toBe(
        prepared.durableRecord,
      );
      expect(readChatStreamingProgressRecord(storage, prepared.threadId)).toEqual({
        ok: true,
        value: expect.objectContaining({
          content: 'Recoverable failed-stop partial',
          branchReplacement: expect.any(Object),
        }),
      });

      await act(async () => {
        resolveCompletion?.();
        await regenerationPromise;
      });

      expect(terminalThreadWrites.filter((value) => (
        value.includes('Recoverable failed-stop partial')
      ))).toHaveLength(1);
      expect(useChatStore.getState().threads[prepared.threadId]).toBe(prepared.rawThread);
      expect(storage.getString(getChatThreadStorageKey(prepared.threadId))).toBe(
        prepared.durableRecord,
      );
      expect(readChatStreamingProgressRecord(storage, prepared.threadId).ok).toBe(true);

      await act(async () => {
        await getSession()?.stopGeneration();
      });

      expect(terminalThreadWrites.filter((value) => (
        value.includes('Recoverable failed-stop partial')
      ))).toHaveLength(2);
      expect(useChatStore.getState().getThread(prepared.threadId)?.messages).toEqual([
        expect.objectContaining({ id: prepared.targetUserMessageId }),
        expect.objectContaining({
          content: 'Recoverable failed-stop partial',
          state: 'stopped',
        }),
      ]);
      expect(readChatStreamingProgressRecord(storage, prepared.threadId)).toEqual({
        ok: false,
        reason: 'missing',
      });
      expect(llmEngineService.interruptActiveCompletion).toHaveBeenCalledTimes(1);
    } finally {
      appStorage.set = originalSet;
      resolveCompletion?.();
      if (regenerationPromise) {
        await regenerationPromise.catch(() => undefined);
      }
    }
  });

  it('edited earlier user message remains transient until recoverable output', async () => {
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('First branch prompt');
    });
    await act(async () => {
      await getSession()?.appendUserMessage('Second branch prompt');
    });
    const rawThread = useChatStore.getState().getActiveThread()!;
    const rawMessages = rawThread.messages;
    const targetUserMessageId = rawMessages.find((message) => message.role === 'user')!.id;
    const durableRecord = storage.getString(getChatThreadStorageKey(rawThread.id));
    let resolvePromptCount: (() => void) | undefined;
    (llmEngineService.countPromptTokens as jest.Mock).mockClear();
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      ({ messages, chatBlocking }: { messages: any[]; chatBlocking?: boolean }) => {
        if (chatBlocking === false) {
          return Promise.resolve(estimateLlmMessagesTokens(messages as any));
        }
        return new Promise((resolve) => {
        resolvePromptCount = () => resolve(16);
        });
      },
    );
    let regenerationPromise: Promise<boolean> | undefined;

    await act(async () => {
      regenerationPromise = getSession()?.regenerateFromUserMessage(
        targetUserMessageId,
        'Edited first branch prompt',
      );
    });
    await waitFor(() => {
      expect(llmEngineService.countPromptTokens).toHaveBeenCalled();
    });

    expect(useChatStore.getState().threads[rawThread.id]).toBe(rawThread);
    expect(useChatStore.getState().threads[rawThread.id].messages).toBe(rawMessages);
    expect(storage.getString(getChatThreadStorageKey(rawThread.id))).toBe(durableRecord);
    expect(useChatStore.getState().getThread(rawThread.id)?.messages).toEqual([
      expect.objectContaining({
        id: targetUserMessageId,
        content: 'Edited first branch prompt',
      }),
      expect.objectContaining({ role: 'assistant', state: 'streaming' }),
    ]);

    await act(async () => {
      await getSession()?.stopGeneration();
      resolvePromptCount?.();
      await regenerationPromise;
    });
  });

  it.each(['edited user', 'trailing model switch'] as const)(
    'keeps chat constraints and LoRA when regenerating a %s branch after another chat changes defaults',
    async (branchKind) => {
      const getSession = renderHookHarness();
      let firstThreadId: string;
      let userMessageId: string;
      if (branchKind === 'trailing model switch') {
        const prepared = await prepareTrailingModelSwitchRegeneration(getSession);
        firstThreadId = prepared.threadId;
        userMessageId = prepared.targetUserMessageId;
      } else {
        await act(async () => { await getSession()?.appendUserMessage('Original branch prompt'); });
        const initial = useChatStore.getState().getActiveThread()!;
        firstThreadId = initial.id;
        userMessageId = initial.messages.find(message => message.role === 'user')!.id;
      }
      const first = useChatStore.getState().getThread(firstThreadId)!;
      const modelId = first.activeModelId ?? first.modelId;
      const ownedParameters = {
        ...first.paramsSnapshot,
        output: { mode: 'json_schema' as const, schema: '{"type":"object","properties":{"value":{"type":"string"}},"required":["value"],"additionalProperties":false}' },
        template: { chatTemplate: 'chat A template', jinja: true, kwargs: { label: 'A' }, now: 123, prefillText: '{"value":' },
        frequencyPenalty: 0.25,
        stop: [' END A '],
      };
      const lora = [{ artifactId: 'adapter-a', artifactIdentity: 'adapter-a-sha', baseModelIdentity: modelId, scale: 0.5 }];
      const otherParameters = {
        ...first.paramsSnapshot, output: { mode: 'text' as const },
        template: { chatTemplate: 'chat B template', jinja: true, kwargs: { label: 'B' }, now: 456 },
        frequencyPenalty: 0.75,
      };
      let secondThreadId = '';
      act(() => {
        useChatStore.getState().updateThreadParamsSnapshot(firstThreadId, ownedParameters);
        useChatStore.getState().updateThreadLoraSnapshot(firstThreadId, lora);
        secondThreadId = useChatStore.getState().createThread({
          modelId, presetId: first.presetId, presetSnapshot: first.presetSnapshot,
          paramsSnapshot: otherParameters, loraSnapshot: [],
        });
        useChatStore.getState().setActiveThread(firstThreadId);
      });
      const otherBefore = useChatStore.getState().threads[secondThreadId];
      (getGenerationParametersForModel as jest.Mock).mockReturnValue(otherParameters);
      (llmEngineService.getEffectiveLoadParameters as jest.Mock).mockReturnValue({ loraAdapters: lora });
      (llmEngineService.countPromptTokens as jest.Mock).mockClear();
      (llmEngineService.chatCompletion as jest.Mock).mockClear();
      (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(async ({ onToken }: LlmChatCompletionOptions) => {
        onToken?.({ token: '', content: '{"value":"A"}', contentMode: 'cumulative' });
        return { content: '{"value":"A"}', text: '{"value":"A"}', structuredOutput: { mode: 'json_schema', status: 'valid' } };
      });
      await act(async () => {
        const result = branchKind === 'edited user'
          ? await getSession()?.regenerateFromUserMessage(userMessageId, 'Edited branch prompt')
          : await getSession()?.regenerateLastResponse();
        expect(result).toBe(true);
      });
      const expectedGeneration = expect.objectContaining({
        output: ownedParameters.output, template: ownedParameters.template,
        frequencyPenalty: 0.25, stop: [' END A '],
      });
      expect(llmEngineService.countPromptTokens).toHaveBeenCalledWith(expect.objectContaining({ generation: expectedGeneration }));
      expect(llmEngineService.chatCompletion).toHaveBeenLastCalledWith(expect.objectContaining({ generation: expectedGeneration }));
      const regenerated = useChatStore.getState().getThread(firstThreadId)!;
      expect(regenerated.paramsSnapshot).toMatchObject(ownedParameters);
      expect(regenerated.loraSnapshot).toEqual(lora);
      expect(regenerated.messages.at(-1)).toMatchObject({
        content: '{"value":"A"}', state: 'complete',
        structuredOutput: { mode: 'json_schema', status: 'valid' },
        generationSnapshot: ownedParameters, loadProfileSnapshot: { loraAdapters: lora },
      });
      expect(useChatStore.getState().threads[secondThreadId]).toBe(otherBefore);
    },
  );

  it('branch prompt uses edited user content and clears stale summary', async () => {
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Original summarized prompt');
    });
    const thread = useChatStore.getState().getActiveThread()!;
    const targetUserMessageId = thread.messages[0].id;
    await act(async () => {
      useChatStore.getState().setThreadSummary(thread.id, {
        content: 'STALE SUMMARY MUST NOT ENTER THE PROMPT',
        createdAt: Date.now(),
        sourceMessageIds: thread.messages.map((message) => message.id),
      });
    });
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Edited summarized reply');
        return { text: 'Edited summarized reply' };
      },
    );
    await act(async () => {
      await getSession()?.regenerateFromUserMessage(
        targetUserMessageId,
        'Edited summarized prompt',
      );
    });

    const completionMessages = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0]?.messages;
    expect(completionMessages).toEqual([
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'Edited summarized prompt' },
    ]);
    expect(JSON.stringify(completionMessages)).not.toContain('STALE SUMMARY');
    expect(useChatStore.getState().getActiveThread()?.summary).toBeUndefined();
  });

  it('prepared attachment resolution remains reused in branch regeneration', async () => {
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    saveAuthorModelWithMultimodalReadiness(readyVision);
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Original attached branch', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });
    await act(async () => {
      await getSession()?.appendUserMessage('Later branch to discard', {
        multimodalReadiness: readyVision,
      });
    });
    const thread = useChatStore.getState().getActiveThread()!;
    const targetUserMessage = thread.messages.find((message) => message.attachments?.length)!;
    (FileSystem.getInfoAsync as jest.Mock).mockClear();
    performanceMonitor.clear();
    await act(async () => {
      await getSession()?.regenerateFromUserMessage(
        targetUserMessage.id,
        'Edited attached branch',
        { multimodalReadiness: readyVision },
      );
    });

    const completionCall = (llmEngineService.chatCompletion as jest.Mock).mock.calls.at(-1)?.[0];
    expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(2);
    expect((FileSystem.getInfoAsync as jest.Mock).mock.calls.map(([uri]) => uri)).toEqual([
      copiedDraftImageAttachment.localUri,
      copiedDraftImageAttachment.localUri,
    ]);
    expect(completionCall?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'user',
        content: 'Edited attached branch',
        mediaPaths: [copiedDraftImageAttachment.localUri],
        attachments: [expect.objectContaining({ id: targetUserMessage.attachments?.[0]?.id })],
      }),
    ]));
    expect(JSON.stringify(completionCall?.messages)).not.toContain('Later branch to discard');
    expect(performanceMonitor.snapshot().events.some((event) => (
      event.name === 'chat.prompt.total'
      && event.meta?.attachmentLookups === 2
    ))).toBe(true);
  });

  it('aborts attached branch regeneration when the thread model changes during preflight', async () => {
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    saveAuthorModelWithMultimodalReadiness(readyVision);
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Original attached race branch', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });
    await act(async () => {
      await getSession()?.appendUserMessage('Later branch to preserve after abort');
    });
    const originalThread = useChatStore.getState().getActiveThread()!;
    const targetUserMessage = originalThread.messages.find((message) => message.attachments?.length)!;
    let releaseFileCheck: (() => void) | undefined;
    (FileSystem.getInfoAsync as jest.Mock)
      .mockClear()
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseFileCheck = () => resolve({ exists: true, size: 123_456 });
      }));
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (getGenerationParametersForModel as jest.Mock).mockClear();
    let regenerationPromise: Promise<boolean> | undefined;
    let thrown: unknown;

    await act(async () => {
      regenerationPromise = getSession()?.regenerateFromUserMessage(
        targetUserMessage.id,
        'Edited attached race branch',
        { multimodalReadiness: readyVision },
      );
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(1);
      expect(releaseFileCheck).toEqual(expect.any(Function));
    });

    await act(async () => {
      useChatStore.getState().switchThreadModel(originalThread.id, 'author/model-q8');
    });
    const switchedRawThread = useChatStore.getState().threads[originalThread.id];
    const durableAfterSwitch = storage.getString(getChatThreadStorageKey(originalThread.id));

    await act(async () => {
      releaseFileCheck?.();
      try {
        await regenerationPromise;
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({
      message: 'The conversation changed while preparing regeneration. Try again.',
    }));
    expect(llmEngineService.chatCompletion).not.toHaveBeenCalled();
    expect(getGenerationParametersForModel).not.toHaveBeenCalled();
    expect(useChatStore.getState().threads[originalThread.id]).toBe(switchedRawThread);
    expect(useChatStore.getState().getThread(originalThread.id)).toBe(switchedRawThread);
    expect(switchedRawThread.activeModelId).toBe('author/model-q8');
    expect(switchedRawThread.status).toBe('idle');
    expect(storage.getString(getChatThreadStorageKey(originalThread.id))).toBe(durableAfterSwitch);
    expectNoStreamingProgressArtifacts(originalThread.id);
  });

  it('blocks active-chat replacement while attached branch regeneration is in preflight', async () => {
    const readyVision = {
      modelId: 'author/model-q4',
      status: 'ready' as const,
      support: ['vision' as const],
      checkedAt: 1,
    };
    saveAuthorModelWithMultimodalReadiness(readyVision);
    const getSession = renderHookHarness();
    await act(async () => {
      await getSession()?.appendUserMessage('Original attached active-chat race branch', {
        attachmentDrafts: [copiedDraftImageAttachment],
        multimodalReadiness: readyVision,
      });
    });
    await act(async () => {
      await getSession()?.appendUserMessage('Later branch to preserve after active-chat abort');
    });
    const originalThread = useChatStore.getState().getActiveThread()!;
    const targetUserMessage = originalThread.messages.find((message) => message.attachments?.length)!;
    let releaseFileCheck: (() => void) | undefined;
    (FileSystem.getInfoAsync as jest.Mock)
      .mockClear()
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseFileCheck = () => resolve({ exists: true, size: 123_456 });
      }));
    (llmEngineService.chatCompletion as jest.Mock).mockClear();
    (getGenerationParametersForModel as jest.Mock).mockClear();
    let regenerationPromise: Promise<boolean> | undefined;
    let replacementError: unknown;

    await act(async () => {
      regenerationPromise = getSession()?.regenerateFromUserMessage(
        targetUserMessage.id,
        'Edited attached active-chat race branch',
        { multimodalReadiness: readyVision },
      );
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(1);
      expect(releaseFileCheck).toEqual(expect.any(Function));
    });

    await act(async () => {
      try {
        getSession()?.startNewChat();
      } catch (error) {
        replacementError = error;
      }
    });
    expect(replacementError).toEqual(expect.objectContaining({ code: 'engine_busy' }));
    expect(useChatStore.getState().activeThreadId).toBe(originalThread.id);

    let regenerated = false;
    await act(async () => {
      releaseFileCheck?.();
      regenerated = await regenerationPromise ?? false;
    });

    expect(regenerated).toBe(true);
    expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(getGenerationParametersForModel).not.toHaveBeenCalled();
    expect(useChatStore.getState().activeThreadId).toBe(originalThread.id);
    expect(useChatStore.getState().getThread(originalThread.id)?.status).toBe('idle');
    expectNoStreamingProgressArtifacts(originalThread.id);
  });

  it('rebuilds the last turn instead of leaving a trailing model switch after regenerate', async () => {
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('First prompt');
    });

    const originalThread = useChatStore.getState().getActiveThread();
    expect(originalThread).toBeTruthy();
    const originalAssistantId = originalThread?.messages.at(-1)?.id;

    await act(async () => {
      useChatStore.getState().switchThreadModel(originalThread!.id, 'author/model-q8', 2);
    });

    (llmEngineService.getState as jest.Mock).mockReturnValue({
      status: EngineStatus.READY,
      activeModelId: 'author/model-q8',
    });
    (llmEngineService.chatCompletion as jest.Mock).mockImplementationOnce(
      async ({ onToken }: { onToken?: (token: string) => void }) => {
        onToken?.('Fresh q8 reply');
        return { text: 'Fresh q8 reply' };
      },
    );

    await act(async () => {
      await getSession()?.regenerateLastResponse();
    });

    const thread = useChatStore.getState().getActiveThread();

    expect(thread?.activeModelId).toBe('author/model-q8');
    expect(thread?.messages).toHaveLength(2);
    expect(thread?.messages.some((message) => message.kind === 'model_switch')).toBe(false);
    expect(thread?.messages[0]).toEqual(
      expect.objectContaining({
        role: 'user',
        content: 'First prompt',
        kind: 'message',
        modelId: 'author/model-q8',
      }),
    );
    expect(thread?.messages[1]).toEqual(
      expect.objectContaining({
        role: 'assistant',
        content: 'Fresh q8 reply',
        state: 'complete',
        kind: 'message',
        modelId: 'author/model-q8',
      }),
    );
    expect(thread?.messages[1]?.id).not.toBe(originalAssistantId);
  });

  it('switches to another saved thread when opening a conversation explicitly', async () => {
    const threadOneId = useChatStore.getState().createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });
    const threadTwoId = useChatStore.getState().createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });

    useChatStore.getState().appendMessage(threadOneId, {
      id: 'user-1',
      role: 'user',
      content: 'First thread',
      createdAt: 1,
      state: 'complete',
    });
    useChatStore.getState().appendMessage(threadTwoId, {
      id: 'user-2',
      role: 'user',
      content: 'Second thread',
      createdAt: 2,
      state: 'complete',
    });
    useChatStore.getState().setActiveThread(threadOneId);

    const getSession = renderHookHarness();

    await act(async () => {
      getSession()?.openThread(threadTwoId);
    });

    expect(useChatStore.getState().activeThreadId).toBe(threadTwoId);
  });

  it('keeps notification navigation on the active thread during pre-native attachment preparation', async () => {
    const threadA = createSavedThreadForNavigation();
    const threadB = createSavedThreadForNavigation();
    useChatStore.getState().setActiveThread(threadA);
    const targetBefore = useChatStore.getState().threads[threadB];
    const attachmentLookup = createDeferred<{ exists: boolean; size: number }>();
    (FileSystem.getInfoAsync as jest.Mock).mockImplementationOnce(
      () => attachmentLookup.promise,
    );
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;

    try {
      act(() => {
        sendPromise = getSession()?.appendUserMessage(
          'Keep this preparation on conversation A',
          {
            attachmentDrafts: [copiedDraftImageAttachment],
            multimodalReadiness: {
              modelId: 'author/model-q4',
              status: 'ready',
              support: ['vision'],
              checkedAt: 1,
            },
          },
        );
      });
      await waitFor(() => {
        expect(FileSystem.getInfoAsync).toHaveBeenCalled();
      });

      expect(useChatStore.getState().threads[threadA].status).toBe('idle');
      expect(hasActiveChatGenerationWork()).toBe(true);

      act(() => {
        routeInferenceNotificationForTest(threadB, 7_001);
      });

      expect(useChatStore.getState().activeThreadId).toBe(threadA);
      expect(useChatStore.getState().threads[threadB]).toBe(targetBefore);
      expect(router.push).not.toHaveBeenCalled();
      expect(alertSpy).toHaveBeenCalledWith(
        i18n.t('notifications.conversationBusy.title'),
        i18n.t('notifications.conversationBusy.body'),
      );

      await act(async () => {
        attachmentLookup.resolve({ exists: true, size: 123_456 });
        await sendPromise;
      });

      const settledState = useChatStore.getState();
      const settledThreadA = settledState.threads[threadA];
      expect(settledState.activeThreadId).toBe(threadA);
      expect(settledThreadA.status).toBe('idle');
      expect(settledThreadA.messages.at(-1)).toEqual(expect.objectContaining({
        role: 'assistant',
        content: 'Hello back',
        state: 'complete',
      }));
      expect(
        settledThreadA.messages.some((message) => message.state === 'streaming'),
      ).toBe(false);
      expect(settledState.threads[threadB]).toBe(targetBefore);
      expect(hasActiveChatGenerationWork()).toBe(false);
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('preserves terminal callbacks after notification navigation is blocked during native completion', async () => {
    const threadA = createSavedThreadForNavigation();
    const threadB = createSavedThreadForNavigation();
    useChatStore.getState().setActiveThread(threadA);
    const targetBefore = useChatStore.getState().threads[threadB];
    const nativeCompletion = createDeferred<{ text: string }>();
    let onToken: ((token: string) => void) | undefined;
    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      ({ onToken: tokenHandler }: { onToken?: (token: string) => void }) => {
        onToken = tokenHandler;
        return nativeCompletion.promise;
      },
    );
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const getSession = renderHookHarness();
    let sendPromise: Promise<void> | undefined;

    try {
      act(() => {
        sendPromise = getSession()?.appendUserMessage(
          'Keep native completion on conversation A',
        );
      });
      await waitFor(() => {
        expect(llmEngineService.chatCompletion).toHaveBeenCalledTimes(1);
        expect(useChatStore.getState().threads[threadA].status).toBe('generating');
      });
      expect(hasActiveChatGenerationWork()).toBe(true);

      act(() => {
        routeInferenceNotificationForTest(threadB, 7_002);
      });

      expect(useChatStore.getState().activeThreadId).toBe(threadA);
      expect(useChatStore.getState().threads[threadB]).toBe(targetBefore);
      expect(router.push).not.toHaveBeenCalled();
      expect(alertSpy).toHaveBeenCalledWith(
        i18n.t('notifications.conversationBusy.title'),
        i18n.t('notifications.conversationBusy.body'),
      );

      await act(async () => {
        onToken?.('Native completion survived');
        nativeCompletion.resolve({ text: 'Native completion survived' });
        await sendPromise;
      });

      const settledState = useChatStore.getState();
      const settledThreadA = settledState.threads[threadA];
      expect(settledState.activeThreadId).toBe(threadA);
      expect(settledThreadA.status).toBe('idle');
      expect(settledThreadA.messages.at(-1)).toEqual(expect.objectContaining({
        role: 'assistant',
        content: 'Native completion survived',
        state: 'complete',
      }));
      expect(
        settledThreadA.messages.some((message) => message.state === 'streaming'),
      ).toBe(false);
      expect(settledState.threads[threadB]).toBe(targetBefore);
      expect(hasActiveChatGenerationWork()).toBe(false);
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('clears the deleted chat session and dismisses its notification only once', async () => {
    const dismissSpy = jest.spyOn(
      notificationService,
      'dismissInferenceNotificationForThread',
    ).mockResolvedValueOnce(undefined);
    const getSession = renderHookHarness();

    await act(async () => {
      await getSession()?.appendUserMessage('Conversation to delete');
    });
    const threadId = useChatStore.getState().activeThreadId!;

    try {
      act(() => {
        getSession()?.deleteThread(threadId);
      });

      expect(useChatStore.getState().getThread(threadId)).toBeNull();
      act(() => {
        getSession()?.deleteThread(threadId);
      });
      expect(llmEngineService.clearLiveChatSession).toHaveBeenCalledTimes(1);
      expect(llmEngineService.clearLiveChatSession).toHaveBeenCalledWith(threadId);
      expect(dismissSpy).toHaveBeenCalledTimes(1);
      expect(dismissSpy).toHaveBeenCalledWith(threadId);
    } finally {
      dismissSpy.mockRestore();
    }
  });

  it('blocks deleting a live generating thread from another hook instance', async () => {
    let resolveCompletion: (() => void) | undefined;

    (llmEngineService.chatCompletion as jest.Mock).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCompletion = () => resolve({ text: 'Stopped elsewhere' });
        }),
    );

    const getPrimarySession = renderHookHarness();
    const getSecondarySession = renderHookHarness();

    await act(async () => {
      void getPrimarySession()?.appendUserMessage('Please stream');
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('generating');
    });

    const threadId = useChatStore.getState().activeThreadId;
    expect(() => getSecondarySession()?.deleteThread(threadId ?? '')).toThrow(
      'Stop the current response before deleting this conversation.',
    );
    expect(llmEngineService.clearLiveChatSession).not.toHaveBeenCalled();
    expect(threadId ? useChatStore.getState().getThread(threadId) : null).not.toBeNull();

    await act(async () => {
      await getSecondarySession()?.stopGeneration();
      resolveCompletion?.();
    });

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.status).toBe('stopped');
    });
  });

  it('exposes prompt builder helpers for preset resolution and context assembly', () => {
    (presetManager.getPreset as jest.Mock).mockReset();
    (presetManager.getPreset as jest.Mock).mockReturnValue({
      id: 'preset-1',
      name: 'Helpful Assistant',
      systemPrompt: 'Be concise.',
    });

    const snapshot = resolvePresetSnapshot('preset-1');

    expect(snapshot).toEqual({
      id: 'preset-1',
      name: 'Helpful Assistant',
      systemPrompt: 'Be concise.',
    });

    const messages = buildInferenceMessagesForThread({
      id: 'thread-1',
      title: 'Example',
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: snapshot,
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
      messages: [
        {
          id: 'user-1',
          role: 'user',
          content: 'Hello',
          createdAt: 1,
          state: 'complete',
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'Hi',
          createdAt: 2,
          state: 'complete',
        },
      ],
      createdAt: 1,
      updatedAt: 2,
      status: 'idle',
    });

    expect(messages).toEqual([
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi' },
    ]);
  });

  it('truncates history only when the token budget is tight', () => {
    const snapshot = resolvePresetSnapshot('preset-1');
    const messageCount = 28;
    const thread = {
      id: 'thread-1',
      title: 'Long thread',
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: snapshot,
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
      messages: Array.from({ length: messageCount }, (_, index) => ({
        id: `message-${index + 1}`,
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `Message ${index + 1}`,
        createdAt: index + 1,
        state: 'complete' as const,
      })),
      createdAt: 1,
      updatedAt: 2,
      status: 'idle' as const,
    };

    const roomyMessages = buildInferenceMessagesForThread(thread, { maxContextTokens: 2048 });
    const roomyTruncationState = getThreadTruncationState(thread, { maxContextTokens: 2048 });

    expect(roomyMessages).toHaveLength(messageCount + 1);
    expect(roomyTruncationState).toEqual({
      truncatedMessageIds: [],
      shouldOfferSummary: false,
    });
    expect(roomyMessages[0]).toEqual({ role: 'system', content: 'Be concise.' });

    const tightTruncationState = getThreadTruncationState(thread, {
      maxContextTokens: 150,
      responseReserveTokens: 0,
      promptSafetyMarginTokens: 0,
    });

    expect(tightTruncationState.truncatedMessageIds.length).toBeGreaterThan(0);
    expect(tightTruncationState.shouldOfferSummary).toBe(true);
  });

  it('shrinks the inference window further when the token budget is tight', () => {
    const snapshot = resolvePresetSnapshot('preset-1');
    const longMessage = 'A'.repeat(240);
    const thread = {
      id: 'thread-budget',
      title: 'Token budget thread',
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: snapshot,
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 96,
        seed: null,
      },
      messages: Array.from({ length: 8 }, (_, index) => ({
        id: `message-${index + 1}`,
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `${longMessage}-${index + 1}`,
        createdAt: index + 1,
        state: 'complete' as const,
      })),
      createdAt: 1,
      updatedAt: 2,
      status: 'idle' as const,
    };

    const messages = buildInferenceMessagesForThread(thread, {
      maxContextTokens: 200,
      responseReserveTokens: 96,
    });

    expect(messages[0]).toEqual({ role: 'system', content: 'Be concise.' });
    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual({ role: 'user', content: `${longMessage}-7` });
  });

  it('does not persist a summary placeholder when truncation is active', async () => {
    const threadId = useChatStore.getState().createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });

    const messageCount = 28;
    for (let index = 0; index < messageCount; index += 1) {
      useChatStore.getState().appendMessage(threadId, {
        id: `message-${index + 1}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `Message ${index + 1}`,
        createdAt: index + 1,
        state: 'complete',
      });
    }

    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(150);
    useChatStore.getState().setActiveThread(threadId);
    const getSession = renderHookHarness();

    await waitFor(() => {
      expect(getSession()?.shouldOfferSummary).toBe(true);
    });

    let created = true;
    await act(async () => {
      created = getSession()?.createSummaryPlaceholder() ?? false;
    });

    expect(created).toBe(false);
    const activeThread = useChatStore.getState().getActiveThread();
    expect(activeThread?.summary).toBeUndefined();
    expect(buildInferenceMessagesForThread(activeThread!)).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'system',
          content: expect.stringContaining('Summary generation is not available yet.'),
        }),
      ]),
    );
  });

  it('aligns the summary affordance with the accurate prompt window when tokenizer counts exceed heuristics', async () => {
    const threadId = useChatStore.getState().createThread({
      modelId: 'author/model-q4',
      presetId: 'preset-1',
      presetSnapshot: {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      },
      paramsSnapshot: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
        seed: null,
      },
    });

    for (let index = 0; index < 6; index += 1) {
      useChatStore.getState().appendMessage(threadId, {
        id: `message-${index + 1}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `m${index + 1}`,
        createdAt: index + 1,
        state: 'complete',
      });
    }

    const activeThread = useChatStore.getState().getThread(threadId)!;
    expect(getThreadTruncationState(activeThread, { maxContextTokens: 450 })).toEqual({
      truncatedMessageIds: [],
      shouldOfferSummary: false,
    });

    (llmEngineService.getContextSize as jest.Mock).mockReturnValue(450);
    (llmEngineService.countPromptTokens as jest.Mock).mockImplementation(
      async ({ messages }: { messages: Array<{ role: string }> }) => messages.reduce(
        (total, message) => total + (message.role === 'system' ? 20 : 50),
        0,
      ),
    );

    useChatStore.getState().setActiveThread(threadId);
    const getSession = renderHookHarness();

    await waitFor(() => {
      expect(getSession()?.shouldOfferSummary).toBe(true);
      expect(getSession()?.truncatedMessageCount).toBe(4);
    });

    let created = true;
    await act(async () => {
      created = getSession()?.createSummaryPlaceholder() ?? false;
    });

    expect(created).toBe(false);
    expect(useChatStore.getState().getActiveThread()?.summary).toBeUndefined();
  });
});

function BackgroundTaskServiceOnExpirationHandler() {
  return ((require('react-native-background-actions') as { default: { on: jest.Mock } }).default.on as jest.Mock)
    .mock.calls
    .find((call) => call[0] === 'expiration')?.[1] as (() => void) | undefined;
}





