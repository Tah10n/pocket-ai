import * as llamaRn from 'llama.rn';
import { installQueuedCompletionContextFixture } from '../fixtures/queuedCompletionContext';
import * as FileSystem from 'expo-file-system/legacy';
import * as RNFS from 'react-native-fs';
import { Platform } from 'react-native';
import { copiedVideoDraft, videoClipInfo } from '../fixtures/chatVideoAttachmentFixtures';
import { materializeMediaDraftsForMessage } from '../../src/services/ChatAttachmentStorageService';
import DeviceInfo from 'react-native-device-info';
import { llmEngineService } from '../../src/services/LLMEngineService';
import { AppError } from '../../src/services/AppError';
import { buildMultimodalDiagnosticsSummary } from '../../src/services/LLMEngineService.diagnostics';
import { MAX_MODEL_INIT_TOTAL_ATTEMPTS } from '../../src/services/LLMEngineService.initRetryPolicy';
import { inferenceBackendService } from '../../src/services/InferenceBackendService';
import { registry } from '../../src/services/LocalStorageRegistry';
import { createEmptyCalibrationRecord } from '../../src/memory/calibration';
import { estimateLoadedProfileBytes, estimateResidentBytes } from '../../src/memory/estimator';
import { writeAutotuneResult } from '../../src/services/InferenceAutotuneStore';
import * as inferenceLastGoodStore from '../../src/services/InferenceLastGoodProfileStore';
import * as loraProfileResolver from '../../src/services/LoraProfileResolver';
import * as safeLoadPolicy from '../../src/services/LLMEngineService.safeLoadPolicy';
import { createStorage } from '../../src/services/storage';
import { getModelLoadParametersForModel, updateSettings } from '../../src/services/SettingsStore';
import { getFreshMemorySnapshot } from '../../src/services/SystemMetricsService';
import { performanceMonitor } from '../../src/services/PerformanceMonitor';
import { buildPerformanceExportJson } from '../../src/services/PerformanceExport';
import type { LlmChatMessage } from '../../src/types/chat';
import { AUDIO_DECODER_FILE_RESERVE_PER_INPUT } from '../../src/services/AudioDecoderAdmission';
import { MAX_CHAT_AUDIO_ATTACHMENT_BYTES } from '../../src/utils/chatAttachments';
import { exactPromptTokenCache } from '../../src/services/ExactPromptTokenCache';
import { EngineStatus, LifecycleStatus, type ModelMetadata } from '../../src/types/models';
import { bindThinkingCapability } from '../../src/utils/modelThinkingProbe';
import type { ProjectorArtifact } from '../../src/types/multimodal';
import { UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES } from '../../src/utils/memoryFit';

beforeEach(installQueuedCompletionContextFixture);

jest.mock('llama.rn', () => {
  const completion = jest.fn();
  const getFormattedChat = jest.fn().mockResolvedValue({ prompt: 'Formatted prompt', additional_stops: [] });
  const tokenize = jest.fn().mockResolvedValue({ tokens: [] });
  const initMultimodal = jest.fn().mockResolvedValue(true);
  const getMultimodalSupport = jest.fn().mockResolvedValue({ vision: true, audio: false });
  const releaseMultimodal = jest.fn().mockResolvedValue(undefined);
  const removeNativeLogListener = jest.fn();
  return {
    initLlama: jest.fn().mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
      completion,
      getFormattedChat,
      tokenize,
      initMultimodal,
      getMultimodalSupport,
      releaseMultimodal,
      release: jest.fn().mockResolvedValue(undefined),
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu: (options?.n_gpu_layers ?? 0) > 0,
      devices: (options?.n_gpu_layers ?? 0) > 0 ? ['Adreno GPU'] : [],
      reasonNoGPU: (options?.n_gpu_layers ?? 0) > 0 ? '' : 'GPU disabled',
      systemInfo: 'Android test device',
      androidLib: (options?.n_gpu_layers ?? 0) > 0 ? 'libOpenCL.so' : null,
    })),
    releaseAllLlama: jest.fn().mockResolvedValue(undefined),
    toggleNativeLog: jest.fn().mockResolvedValue(undefined),
    addNativeLogListener: jest.fn().mockReturnValue({ remove: removeNativeLogListener }),
    loadLlamaModelInfo: jest.fn().mockResolvedValue({
      'general.architecture': 'llama',
      'general.type': 'model',
      'llama.block_count': 32,
      'llama.attention.head_count': 32,
      'llama.embedding_length': 4096,
    }),
    getBackendDevicesInfo: jest.fn().mockResolvedValue([]),
    BuildInfo: { number: 'test', commit: 'test' },
    __completionMock: completion,
    __getFormattedChatMock: getFormattedChat,
    __tokenizeMock: tokenize,
    __initMultimodalMock: initMultimodal,
    __getMultimodalSupportMock: getMultimodalSupport,
    __releaseMultimodalMock: releaseMultimodal,
  };
});

jest.mock('react-native-device-info', () => ({
  getTotalMemory: jest.fn().mockResolvedValue(8 * 1024 * 1024 * 1024),
  getModel: jest.fn().mockReturnValue('Pixel Test'),
  supportedAbis: jest.fn().mockResolvedValue(['arm64-v8a']),
  getBuildId: jest.fn().mockResolvedValue('BP2A.test'),
}));

jest.mock('../../src/services/SettingsStore', () => ({
  getModelLoadParametersForModel: jest.fn().mockReturnValue({
    contextSize: 2048,
    gpuLayers: null,
  }),
  updateSettings: jest.fn(),
}));

jest.mock('../../src/services/SystemMetricsService', () => ({
  getFreshMemorySnapshot: jest.fn().mockResolvedValue(null),
}));

function getBackendDevicesInfoMock(): jest.Mock {
  return (llamaRn as unknown as { getBackendDevicesInfo: jest.Mock }).getBackendDevicesInfo;
}

function getFormattedChatMock(): jest.Mock {
  return (llamaRn as unknown as { __getFormattedChatMock: jest.Mock }).__getFormattedChatMock;
}

function getTokenizeMock(): jest.Mock {
  return (llamaRn as unknown as { __tokenizeMock: jest.Mock }).__tokenizeMock;
}

function getInitMultimodalMock(): jest.Mock {
  return (llamaRn as unknown as { __initMultimodalMock: jest.Mock }).__initMultimodalMock;
}

function getMultimodalSupportMock(): jest.Mock {
  return (llamaRn as unknown as { __getMultimodalSupportMock: jest.Mock }).__getMultimodalSupportMock;
}

function getReleaseMultimodalMock(): jest.Mock {
  return (llamaRn as unknown as { __releaseMultimodalMock: jest.Mock }).__releaseMultimodalMock;
}

async function waitForMockCall(mock: jest.Mock, count = 1): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (mock.mock.calls.length >= count) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  throw new Error(`Expected mock to be called at least ${count} time(s).`);
}

async function waitForCondition(assertion: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (assertion()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  throw new Error(`Timed out waiting for ${label}.`);
}

function allowThinkingCapabilityProbe() {
  (registry.getModel as jest.Mock).mockReturnValue({
    id: 'test/model',
    localPath: 'model.gguf',
    lifecycleStatus: LifecycleStatus.DOWNLOADED,
    thinkingCapability: undefined,
  });
}

const downloadedProjector: ProjectorArtifact = {
  id: 'projector-test-model-main-mmproj-model.gguf',
  ownerModelId: 'test/model',
  repoId: 'test/model',
  fileName: 'mmproj-model.gguf',
  downloadUrl: 'https://huggingface.co/test/model/resolve/main/mmproj-model.gguf',
  size: 24_000_000,
  lifecycleStatus: 'downloaded',
  matchStatus: 'matched',
  localPath: 'mmproj-model.gguf',
};

function createReadyMultimodalReadiness() {
  return {
    modelId: 'test/model',
    status: 'ready' as const,
    projectorId: downloadedProjector.id,
    support: ['vision' as const],
    checkedAt: 1,
  };
}

function createDownloadedVisionModel() {
  return {
    id: 'test/model',
    localPath: 'model.gguf',
    lifecycleStatus: LifecycleStatus.DOWNLOADED,
    chatModalities: ['text', 'vision'],
    projectorCandidates: [downloadedProjector],
    selectedProjectorId: downloadedProjector.id,
    thinkingCapability: {
      detectedAt: 1,
      supportsThinking: false,
      canDisableThinking: true,
    },
  };
}

function createDownloadedAudioModel() {
  return {
    ...createDownloadedVisionModel(),
    chatModalities: ['text', 'audio'],
  };
}

function createReadyVisionModel() {
  return {
    ...createDownloadedVisionModel(),
    multimodalReadiness: createReadyMultimodalReadiness(),
  };
}

function createDownloadedGemmaMtpModel() {
  const draftArtifactId = 'mtp-draft-gemma';
  return {
    id: 'test/model',
    localPath: 'model.gguf',
    lifecycleStatus: LifecycleStatus.DOWNLOADED,
    thinkingCapability: {
      detectedAt: 1,
      supportsThinking: false,
      canDisableThinking: true,
    },
    artifacts: [{
      id: draftArtifactId,
      kind: 'speculative_draft' as const,
      requiredFor: ['text' as const],
      remoteFileName: 'MTP/gemma-4-12b-it-MTP-Q8_0.gguf',
      downloadUrl: 'https://huggingface.co/test/model/resolve/main/MTP/gemma-4-12b-it-MTP-Q8_0.gguf',
      sizeBytes: 1024,
      localPath: 'gemma-mtp-draft.gguf',
      installState: 'installed' as const,
    }],
    speculativeDecoding: {
      type: 'mtp' as const,
      mode: 'draft_model' as const,
      enabled: true,
      maxDraftTokens: 3,
      draftArtifactId,
    },
  };
}

function createDownloadedEmbeddedMtpModel() {
  return {
    id: 'test/model',
    localPath: 'model.gguf',
    lifecycleStatus: LifecycleStatus.DOWNLOADED,
    thinkingCapability: {
      detectedAt: 1,
      supportsThinking: false,
      canDisableThinking: true,
    },
    speculativeDecoding: {
      type: 'mtp' as const,
      mode: 'embedded' as const,
      enabled: true,
      maxDraftTokens: 3,
    },
  };
}

type TestActiveMultimodalContext = {
  modelId: string;
  projectorId: string;
  projectorFallbackMarker: string | null;
};

function getActiveMultimodalContext(): TestActiveMultimodalContext | null {
  return (llmEngineService as unknown as {
    activeMultimodalContext: TestActiveMultimodalContext | null;
  }).activeMultimodalContext;
}

function createTestImageAttachment(id: string, localUri: string, size = 4096) {
  return {
    id,
    threadId: 'thread-1',
    messageId: 'message-1',
    localUri,
    pathCategory: 'chat_attachment' as const,
    fileName: `${id}.jpg`,
    mediaType: 'image/jpeg',
    size,
    source: 'photo_library' as const,
    createdAt: 1,
  };
}

const multimodalDowngradeCases = [
  {
    label: 'missing projector',
    expectedStatus: 'missing_projector',
    createModel: () => ({
      ...createDownloadedVisionModel(),
      projectorCandidates: [],
      selectedProjectorId: undefined,
      multimodalReadiness: createReadyMultimodalReadiness(),
    }),
  },
  {
    label: 'downloading projector',
    expectedStatus: 'projector_downloading',
    createModel: () => ({
      ...createDownloadedVisionModel(),
      projectorCandidates: [{
        ...downloadedProjector,
        lifecycleStatus: 'downloading' as const,
      }],
      multimodalReadiness: createReadyMultimodalReadiness(),
    }),
  },
  {
    label: 'failed projector',
    expectedStatus: 'failed',
    createModel: () => ({
      ...createDownloadedVisionModel(),
      projectorCandidates: [{
        ...downloadedProjector,
        lifecycleStatus: 'failed' as const,
        matchReason: 'projector_download_failed',
      }],
      multimodalReadiness: createReadyMultimodalReadiness(),
    }),
  },
  {
    label: 'text-only model',
    expectedStatus: 'text_only',
    createModel: () => ({
      ...createDownloadedVisionModel(),
      chatModalities: ['text'],
      projectorCandidates: [],
      selectedProjectorId: undefined,
      multimodalReadiness: createReadyMultimodalReadiness(),
    }),
  },
];

describe('LLMEngineService', () => {
  let consoleErrorSpy: jest.SpyInstance;
  let consoleWarnSpy: jest.SpyInstance;

  beforeAll(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterAll(() => {
    consoleErrorSpy.mockRestore();
    consoleWarnSpy.mockRestore();
  });

  beforeEach(() => {
    (process.env as any).NODE_ENV = 'test';
    jest.clearAllMocks();
    (DeviceInfo.getModel as jest.Mock).mockReturnValue('Pixel Test');
    (DeviceInfo.supportedAbis as jest.Mock).mockResolvedValue(['arm64-v8a']);
    (DeviceInfo.getBuildId as jest.Mock).mockResolvedValue('BP2A.test');
    Object.assign(llamaRn.BuildInfo, { number: 'test', commit: 'test' });
    performanceMonitor.clear();
    performanceMonitor.setEnabled(false);
    createStorage('pocket-ai-autotune', { tier: 'private' }).clearAll();
    createStorage('pocket-ai-last-good-profiles', { tier: 'private' }).clearAll();
    inferenceBackendService.clearCache();
    (llmEngineService as any).contextOperationQueue = Promise.resolve();
    (llmEngineService as any).contextOperationRunner?.reset?.(new Error('test reset'));
    (llmEngineService as any).orphanedContextOperationDrains?.clear?.();
    (llmEngineService as any).orphanedContextReleasePromise = null;
    (llmEngineService as any).orphanedContextReleaseError = null;
    (llmEngineService as any).orphanedContextReleaseTerminalReason = null;
    (llmEngineService as any).orphanedContextReleaseWatchActive = false;
    (llmEngineService as any).contextRecoveryAttempt += 1;
    (llmEngineService as any).contextRecoveryPromise = null;
    (llmEngineService as any).contextRecoveryStatus = 'idle';
    (llmEngineService as any).contextRecoveryModelId = null;
    (llmEngineService as any).thinkingCapabilityProbeBlocksByModelId?.clear?.();
    (llmEngineService as any).activeContextOperationPromises?.clear?.();
    (llmEngineService as any).activeContextOperationRejects?.clear?.();
    (llmEngineService as any).activeCompletionReject = null;
    (llmEngineService as any).activeMultimodalContext = null;
    (llmEngineService as any).loadedContextDisablesContextShiftForMultimodal = false;
    (llmEngineService as any).additionalStopWordsCache?.clear?.();
    (llmEngineService as any).preparedRequestCache?.clear?.();
    getBackendDevicesInfoMock().mockResolvedValue([
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
        maxMemorySize: 0,
      },
    ]);
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue(null);
    getInitMultimodalMock().mockResolvedValue(true);
    getMultimodalSupportMock().mockResolvedValue({ vision: true, audio: false });
    getReleaseMultimodalMock().mockResolvedValue(undefined);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size: 1024 });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
      model: { metadata: { 'general.architecture': 'qwen2', 'tokenizer.ggml.model': 'gpt2', 'tokenizer.ggml.pre': 'qwen2' } },
      completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
      clearCache: jest.fn().mockResolvedValue(undefined),
      getFormattedChat: getFormattedChatMock(),
      tokenize: (llamaRn as unknown as { __tokenizeMock: jest.Mock }).__tokenizeMock,
      initMultimodal: getInitMultimodalMock(),
      getMultimodalSupport: getMultimodalSupportMock(),
      releaseMultimodal: getReleaseMultimodalMock(),
      release: jest.fn().mockResolvedValue(undefined),
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu: (options?.n_gpu_layers ?? 0) > 0,
      devices: (options?.n_gpu_layers ?? 0) > 0 ? ['Adreno GPU'] : [],
      reasonNoGPU: (options?.n_gpu_layers ?? 0) > 0 ? '' : 'GPU disabled',
      systemInfo: 'Android test device',
      androidLib: (options?.n_gpu_layers ?? 0) > 0 ? 'libOpenCL.so' : null,
    }));
    (registry.getModel as jest.Mock) = jest.fn().mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: false,
        canDisableThinking: true,
      },
    });
    (registry.updateModel as jest.Mock) = jest.fn();
    (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock.mockResolvedValue({ text: 'Hello back' });
    getFormattedChatMock().mockResolvedValue({ prompt: 'Formatted prompt', additional_stops: [] });

    // Ensure each test starts with a realistic, non-empty GGUF metadata payload.
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      'general.architecture': 'llama',
      'general.type': 'model',
      'llama.block_count': 32,
      'llama.attention.head_count': 32,
      'llama.embedding_length': 4096,
    });
  });

  it('changes prompt identity and explicitly invalidates cached counts on context recreation', async () => {
    const service = llmEngineService as any;
    const previousContext = service.context;
    const previousState = service.state;
    const invalidateContextSpy = jest.spyOn(exactPromptTokenCache, 'invalidateContext');

    try {
      service.state = {
        ...previousState,
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      };
      service.setContext({ id: 'context-a' });
      const firstIdentity = llmEngineService.getPromptContextIdentity();
      const staleLookup = exactPromptTokenCache.getOrCreate('stale-context-entry', async () => 11);
      await expect(staleLookup.promise).resolves.toBe(11);
      staleLookup.release('success');
      expect(exactPromptTokenCache.snapshot().entryCount).toBe(1);
      expect(exactPromptTokenCache.getDebugSnapshot().settledEntryCount).toBe(1);

      service.setContext({ id: 'context-b' });
      const recreatedIdentity = llmEngineService.getPromptContextIdentity();

      service.state = {
        ...service.state,
        activeModelId: 'other/model',
      };
      const switchedIdentity = llmEngineService.getPromptContextIdentity();

      expect(typeof firstIdentity).toBe('string');
      expect(recreatedIdentity).not.toBe(firstIdentity);
      expect(switchedIdentity).not.toBe(recreatedIdentity);
      expect(exactPromptTokenCache.snapshot()).toEqual({ entryCount: 0, approxBytes: 0 });
      expect(invalidateContextSpy).toHaveBeenCalled();
    } finally {
      service.state = previousState;
      service.setContext(previousContext);
      invalidateContextSpy.mockRestore();
    }
  });

  it('rejects decision-only GGUF metadata before native init and remembers the verified file locally', async () => {
    await llmEngineService.unload().catch(() => undefined);
    (llamaRn.initLlama as jest.Mock).mockClear();
    const sha256 = 'a'.repeat(64);
    (registry.getModel as jest.Mock).mockReturnValue({
      ...registry.getModel('test/model'), downloadUrl: 'https://huggingface.co/test/model/resolve/main/model.gguf',
      resolvedFileName: 'model.gguf', size: 1024, sha256, metadataTrust: 'verified_local',
      downloadIntegrity: { kind: 'sha256', sha256, sizeBytes: 1024, checkedAt: 1 },
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.architecture': 'qwen2', 'qwen2.decision.type': 'clef', 'general.task': 'text-generation',
    });
    await expect(llmEngineService.load('test/model')).rejects.toMatchObject({ code: 'model_incompatible' });
    expect(llamaRn.initLlama).not.toHaveBeenCalled();
    expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
      decisionOnly: expect.objectContaining({ source: 'runtime', runtimeVersion: '0.13.0' }),
    }));
    expect(llmEngineService.getState().status).not.toBe(EngineStatus.READY);
  });

  it('releases a native decision-only context without retrying a backend or publishing ready', async () => {
    await llmEngineService.unload().catch(() => undefined);
    const init = llamaRn.initLlama as jest.Mock;
    init.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    const context = await init.getMockImplementation()?.({ n_gpu_layers: 0 });
    context.model.decision = { type: 'system_one', textGeneration: false };
    init.mockResolvedValueOnce(context);
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockRejectedValueOnce(new Error('Metadata unavailable'));
    const statuses: EngineStatus[] = [];
    const unsubscribe = llmEngineService.subscribe(state => { statuses.push(state.status); });
    try {
      await expect(llmEngineService.load('test/model', { loadParamsOverride: { backendPolicy: 'cpu' } }))
        .rejects.toMatchObject({ code: 'model_incompatible' });
      expect(statuses).not.toContain(EngineStatus.READY);
      expect(init).toHaveBeenCalledTimes(1);
      expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
      expect(llmEngineService.getState()).toMatchObject({ status: EngineStatus.ERROR, activeModelId: undefined });
      expect(registry.updateModel).not.toHaveBeenCalledWith(expect.objectContaining({ decisionOnly: expect.anything() }));
    } finally {
      unsubscribe();
    }
  });

  it('keeps text generation available when the model has a compatible decision head', async () => {
    const init = llamaRn.initLlama as jest.Mock;
    const context = await init.getMockImplementation()?.({ n_gpu_layers: 0 });
    context.model.decision = { type: 'lev', textGeneration: true };
    init.mockResolvedValueOnce(context);
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.architecture': 'qwen2', 'qwen2.decision.type': 'lev', 'other.decision.type': 'clef',
    });
    await llmEngineService.load('test/model', { forceReload: true, loadParamsOverride: { backendPolicy: 'cpu' } });
    expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'Hello' }] }))
      .resolves.toMatchObject({ text: 'Hello back' });
  });

  it('shares custom formatting and prefill between exact counting and generation', async () => {
    await llmEngineService.load('test/model');
    getFormattedChatMock().mockResolvedValue({ type: 'jinja', prompt: '<bos><assistant>', additional_stops: [' END '],
      generation_prompt: '<assistant>', chat_parser: 'parser', thinking_start_tag: '<think>', thinking_end_tag: '</think>' });
    getTokenizeMock().mockResolvedValueOnce({ tokens: [1, 2, 3] });
    const messages = [{ role: 'user' as const, content: 'Question' }];
    const generation = { template: { chatTemplate: 'custom', jinja: true, kwargs: { value: 0 }, now: 0, prefillText: 'prefix ' }, stop: [' extra '] };
    await expect(llmEngineService.countPromptTokens({ messages, generation })).resolves.toBe(3);
    await llmEngineService.chatCompletion({ messages, generation });
    expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);
    expect(getTokenizeMock()).toHaveBeenCalledWith('<bos><assistant>prefix ', undefined);
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    expect(completion).toHaveBeenCalledWith(expect.objectContaining({
      prompt: '<bos><assistant>prefix ', prefill_text: 'prefix ', generation_prompt: '<assistant>',
      chat_parser: 'parser', thinking_start_tag: '<think>', thinking_end_tag: '</think>', stop: [' END ', ' extra '],
    }), expect.any(Function));
    expect(completion.mock.calls[0][0].messages).toBeUndefined();
    expect(messages).toEqual([{ role: 'user', content: 'Question' }]);
  });

  it('includes pinned native automatic BOS in exact count without adding a second prompt prefix', async () => {
    await llmEngineService.load('test/model');
    const service = llmEngineService as unknown as { context: { model: { metadata: object } } };
    service.context.model.metadata = { 'general.architecture': 'llama', 'tokenizer.ggml.model': 'llama' };
    getFormattedChatMock().mockResolvedValue({ type: 'jinja', prompt: '[INST] question [/INST]', additional_stops: [] });
    getTokenizeMock().mockResolvedValueOnce({ tokens: [10, 20, 30], has_media: false });
    const generation = { template: { now: 0 } };
    const messages = [{ role: 'user' as const, content: 'question' }];
    await expect(llmEngineService.countPromptTokens({ messages, generation })).resolves.toBe(4);
    await llmEngineService.chatCompletion({ messages, generation });
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock)
      .toHaveBeenCalledWith(expect.objectContaining({ prompt: '[INST] question [/INST]' }), expect.any(Function));
    expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);
  });

  it('confirms a fractional LoRA scale after init float32 round-trip and reload', async () => {
    const loraAdapters = [{ artifactId: 'adapter', artifactIdentity: 'source', baseModelIdentity: 'base', scale: 0.1, sizeBytes: 1024 }];
    const resolved = { adapters: [{ path: '/models/adapter.gguf', scaled: 0.1 }], profile: loraAdapters, sizeBytes: 1024 };
    const resolver = jest.spyOn(loraProfileResolver, 'resolveLoraProfileForLoad').mockResolvedValue(resolved);
    const init = llamaRn.initLlama as jest.Mock;
    const originalInit = init.getMockImplementation()!;
    init.mockImplementation(async (...args: unknown[]) => ({ ...await originalInit(...args),
      getLoadedLoraAdapters: jest.fn().mockResolvedValue([{ path: '/models/adapter.gguf', scaled: Math.fround(0.1) }]),
    }));
    try {
      const options = { forceReload: true, loadParamsOverride: { backendPolicy: 'cpu' as const, gpuLayers: 0, loraAdapters } };
      await llmEngineService.load('test/model', options);
      expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
      await llmEngineService.load('test/model', options);
      expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
      expect(llmEngineService.getEffectiveLoadParameters()?.loraAdapters?.[0].scale).toBe(0.1);
      expect(init.mock.calls.at(-1)?.[0].lora_list).toEqual(resolved.adapters);
    } finally { resolver.mockRestore(); init.mockImplementation(originalInit); }
  });

  it('maps advanced load scalars and independent cache types and reloads changed profiles', async () => {
    await llmEngineService.load('test/model', { forceReload: true, loadParamsOverride: {
      backendPolicy: 'cpu', contextSize: 1024, kvCacheType: 'f16', cacheTypeK: 'f32', cacheTypeV: 'f16',
      ropeFreqBase: 0, ropeFreqScale: 0, noExtraBufts: false, swaFull: true, nCpuMoe: 0,
    } });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0]).toMatchObject({
      cache_type_k: 'f32', cache_type_v: 'f16', rope_freq_base: 0, rope_freq_scale: 0,
      no_extra_bufts: false, swa_full: true, n_cpu_moe: 0,
    });
    const identity = llmEngineService.getPromptContextIdentity();
    await llmEngineService.load('test/model', { loadParamsOverride: {
      backendPolicy: 'cpu', contextSize: 1024, kvCacheType: 'f16', cacheTypeK: 'f32', cacheTypeV: 'f16',
      ropeFreqBase: 0, ropeFreqScale: 2, noExtraBufts: false, swaFull: true, nCpuMoe: 0,
    } });
    expect(llmEngineService.getPromptContextIdentity()).not.toBe(identity);
    expect(llmEngineService.getEffectiveLoadParameters()?.ropeFreqScale).toBe(2);
    await llmEngineService.unload();
  });

  it('resets every advanced sampler on the next chat and preserves zero/false/empty array values', async () => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }], params: { seed: 0 }, generation: {
      penaltyLastN: 0, frequencyPenalty: 0, typicalP: 0, mirostat: 2, mirostatTau: 0, mirostatEta: 0,
      xtcProbability: 0, dryMultiplier: 1, dryAllowedLength: 0, dryPenaltyLastN: 0,
      drySequenceBreakers: [], nProbs: 3, ignoreEos: false, logitBias: [],
    } });
    expect(completion.mock.calls[0][0]).toMatchObject({ seed: 0, penalty_last_n: 0, typical_p: 0,
      mirostat: 2, mirostat_tau: 0, mirostat_eta: 0, dry_sequence_breakers: [], n_probs: 3 });
    await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'B' }] });
    expect(completion.mock.calls[1][0]).toMatchObject({ seed: -1, penalty_last_n: 64, typical_p: 1,
      mirostat: 0, mirostat_tau: 5, mirostat_eta: 0.1, dry_multiplier: 0, dry_sequence_breakers: ['\n', ':', '"', '*'], n_probs: 0 });
  });

  it('validates structured final content and labels token-limit JSON incomplete', async () => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    const generation = { output: { mode: 'json_schema' as const, schema: '{"type":"object","properties":{"answer":{"enum":["yes","no"]}},"required":["answer"]}' } };
    completion.mockResolvedValueOnce({ text: '<think>thought</think>{"answer":"yes"}', content: '{"answer":"yes"}', reasoning_content: 'thought' });
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }], generation }))
      .resolves.toMatchObject({ structuredOutput: { status: 'valid' } });
    completion.mockResolvedValueOnce({ content: '{"answer":"maybe"}' });
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }], generation }))
      .resolves.toMatchObject({ structuredOutput: { status: 'invalid', error: 'schema_mismatch' } });
    completion.mockResolvedValueOnce({ content: '{"answer":"yes"}', stopped_limit: true });
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }], generation }))
      .resolves.toMatchObject({ structuredOutput: { status: 'incomplete' } });
  });

  it('retains output constraints on strict-role retry and recovers after a native grammar failure', async () => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    completion.mockRejectedValueOnce(new Error('Conversation roles must alternate user/assistant')).mockResolvedValueOnce({ text: 'yes' });
    const grammar = 'root ::= "yes"';
    await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }, { role: 'user', content: 'B' }], generation: { output: { mode: 'gbnf', grammar } } });
    expect(completion.mock.calls.map(([params]) => params.grammar)).toEqual([grammar, grammar]);
    completion.mockRejectedValueOnce(new Error('invalid grammar'));
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'C' }], generation: { output: { mode: 'gbnf', grammar: 'invalid' } } })).rejects.toThrow('invalid grammar');
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'D' }] })).resolves.toEqual({ text: 'Hello back' });
    expect(completion.mock.calls.at(-1)?.[0].grammar).toBeUndefined();
  });

  it('rejects the unsupported llguidance directive before native completion and permits the next request', async () => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'Private request' }],
      generation: { output: { mode: 'gbnf', grammar: '%llguidance' } } })).rejects.toThrow();
    expect(getFormattedChatMock()).not.toHaveBeenCalled();
    expect(completion).not.toHaveBeenCalled();
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'Next request' }] }))
      .resolves.toEqual({ text: 'Hello back' });
    expect(completion).toHaveBeenCalledTimes(1);
    expect(completion.mock.calls[0][0].grammar).toBeUndefined();
    await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'Literal request' }],
      generation: { output: { mode: 'gbnf', grammar: 'root ::= "%llguidance"' } } });
    expect(completion.mock.calls[1][0].grammar).toBe('root ::= "%llguidance"');
  });

  it('keeps rejected llguidance grammar and prompt out of technical logs and performance exports', async () => {
    const prompt = 'PRIVATE_GRAMMAR_PROMPT_SENTINEL';
    const grammar = '%llguidance\nPRIVATE_GRAMMAR_BODY_SENTINEL';
    performanceMonitor.setEnabled(true);
    try {
      await llmEngineService.load('test/model');
      await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: prompt }],
        generation: { output: { mode: 'gbnf', grammar } } })).rejects.toThrow('Invalid structured output configuration');
      const technicalOutput = JSON.stringify([
        consoleWarnSpy.mock.calls, consoleErrorSpy.mock.calls, buildPerformanceExportJson({ pretty: false }),
      ]);
      expect(technicalOutput).not.toContain(prompt);
      expect(technicalOutput).not.toContain('PRIVATE_GRAMMAR_BODY_SENTINEL');
    } finally {
      performanceMonitor.setEnabled(false);
    }
  });

  it('rejects invalid schema and conflicting EOS suppression before touching native', async () => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    for (const generation of [{ output: { mode: 'json_schema' as const, schema: '{' } }, { ignoreEos: true, output: { mode: 'gbnf' as const, grammar: 'root ::= "yes"' } }]) {
      await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }], generation })).rejects.toThrow();
    }
    expect(getFormattedChatMock()).not.toHaveBeenCalled();
    expect(completion).not.toHaveBeenCalled();
  });

  it('maps patched numeric biases and EOS suppression, then resets both for the next request', async () => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }], params: { n_predict: 1 },
      generation: { ignoreEos: true, logitBias: [[5, 10], [0, 0], [5, -100]] } });
    expect(completion.mock.calls[0][0]).toMatchObject({ n_predict: 1, ignore_eos: true, logit_bias: [[0, 0], [5, -100]] });
    completion.mockRejectedValueOnce(new Error('logit_bias token is outside the loaded vocabulary'));
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'B' }],
      generation: { logitBias: [[2147483647, 1]] } })).rejects.toThrow('outside the loaded vocabulary');
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'C' }] })).resolves.toEqual({ text: 'Hello back' });
    expect(completion.mock.calls.at(-1)?.[0]).toMatchObject({ ignore_eos: false, logit_bias: [] });
  });

  it('refuses EOS suppression when the formatter introduces a grammar and then permits ordinary text', async () => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    getFormattedChatMock().mockResolvedValueOnce({ type: 'jinja', prompt: 'formatted', grammar: 'root ::= "yes"' });
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }], generation: { ignoreEos: true } }))
      .rejects.toThrow('template output grammar');
    expect(completion).not.toHaveBeenCalled();
    await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'B' }] })).resolves.toEqual({ text: 'Hello back' });
  });

  it('passes only a bounded opaque id to consecutive CPU turns, dropping stale or interrupted owners', async () => {
    await llmEngineService.load('test/model', { forceReload: true,
      loadParamsOverride: { backendPolicy: 'cpu', gpuLayers: 0 } });
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    const turn = async (assistantId: string, previousAssistantId?: string, interrupted = false) => {
      completion.mockResolvedValueOnce({ text: 'Reply', interrupted, stopped_limit: true,
        tokens_evaluated: 12, timings: { cache_n: previousAssistantId ? 8 : 0, prompt_n: previousAssistantId ? 4 : 12 } });
      await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'Text' }],
        promptTurn: { threadId: 'private-owner', assistantId, previousAssistantId } });
      const params = completion.mock.calls.at(-1)?.[0];
      expect(JSON.stringify(params)).not.toContain('private-owner');
      expect(params).not.toHaveProperty('save_state_path');
      return params.memory_session;
    };
    const key = await turn('first');
    expect(key).toEqual(expect.any(Number));
    expect(await turn('next', 'first')).toEqual(key);
    expect(llmEngineService.getState().diagnostics?.generation?.reusedPromptTokens).toBe(8);
    expect(await turn('stopped', 'next', true)).toEqual(key);
    const fresh = await turn('fresh', 'stopped');
    expect(fresh).not.toEqual(key);
    expect(await turn('edit', 'old')).not.toEqual(fresh);
    const context = (llmEngineService as unknown as { context: { gpu: boolean } }).context;
    context.gpu = true;
    try { expect(await turn('gpu', 'edit')).toBeUndefined(); } finally { context.gpu = false; }
  });

  it.each([undefined, 'removed'])('forgets formatted prompts and counts without a queued slot (%s)', async threadId => {
    await llmEngineService.load('test/model');
    const request = { messages: [{ role: 'user' as const, content: 'Question' }], generation: { template: { now: 0 } } };
    getFormattedChatMock().mockResolvedValue({ type: 'jinja', prompt: 'formatted', additional_stops: [] });
    getTokenizeMock().mockResolvedValueOnce({ tokens: [1, 2, 3] });
    const count = exactPromptTokenCache.getOrCreate('deleted-prompt', () => llmEngineService.countPromptTokens(request));
    await count.promise;
    count.release('success');
    expect(exactPromptTokenCache.has('deleted-prompt')).toBe(true);
    await llmEngineService.countPromptTokens(request);
    expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);
    await llmEngineService.clearLiveChatSession(threadId);
    expect(exactPromptTokenCache.has('deleted-prompt')).toBe(false);
    await llmEngineService.countPromptTokens(request);
    expect(getFormattedChatMock()).toHaveBeenCalledTimes(2);
  });

  it('keeps another live turn running and clears the native sequence only for its owner', async () => {
    await llmEngineService.load('test/model', { forceReload: true,
      loadParamsOverride: { backendPolicy: 'cpu', gpuLayers: 0 } });
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    const { clearCache } = (llmEngineService as unknown as { context: { clearCache: jest.Mock } }).context;
    const turn = (assistantId: string, previousAssistantId?: string) => llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Text' }], promptTurn: { threadId: 'active', assistantId, previousAssistantId },
    });
    let finish!: () => void;
    completion.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ text: 'First', stopped_eos: true });
    }));
    const pending = turn('a');
    try {
      await waitForMockCall(completion);
      await llmEngineService.clearLiveChatSession('other');
    } finally {
      finish();
      await pending;
    }
    await llmEngineService.clearLiveChatSession('other');
    expect(clearCache).not.toHaveBeenCalled();
    const firstKey = completion.mock.calls[0][0].memory_session;
    expect(firstKey).toEqual(expect.any(Number));
    completion.mockResolvedValueOnce({ text: 'Second', stopped_eos: true });
    await turn('b', 'a');
    expect(completion.mock.calls[1][0].memory_session).toBe(firstKey);
    await llmEngineService.clearLiveChatSession('active');
    await llmEngineService.clearLiveChatSession('active');
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(clearCache).toHaveBeenCalledWith(true);
    await turn('c', 'b');
    expect(completion.mock.calls[2][0].memory_session).not.toEqual(firstKey);
  });

  it('blocks new native consumers while clearing the live chat and forgets the previous key', async () => {
    await llmEngineService.load('test/model', { forceReload: true,
      loadParamsOverride: { backendPolicy: 'cpu', gpuLayers: 0 } });
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    const { clearCache } = (llmEngineService as unknown as { context: { clearCache: jest.Mock } }).context;
    const messages = [{ role: 'user' as const, content: 'User message' }];
    completion.mockResolvedValueOnce({ text: 'Result', stopped_eos: true });
    await llmEngineService.chatCompletion({ messages, promptTurn: { threadId: 'thread', assistantId: 'a' } });
    let resolve!: () => void;
    clearCache.mockReturnValueOnce(new Promise<void>(done => { resolve = done; }));
    const pending = llmEngineService.clearLiveChatSession();
    try {
      await waitForMockCall(clearCache);
      expect(clearCache).toHaveBeenCalledWith(true);
      await expect(llmEngineService.chatCompletion({ messages })).rejects.toMatchObject({ code: 'engine_busy' });
    } finally {
      resolve();
      await pending;
    }
    await llmEngineService.clearLiveChatSession();
    expect(clearCache).toHaveBeenCalledTimes(1);
    await llmEngineService.chatCompletion({ messages,
      promptTurn: { threadId: 'thread', assistantId: 'b', previousAssistantId: 'a' } });
    expect(completion.mock.calls[1][0].memory_session).not.toBe(completion.mock.calls[0][0].memory_session);
  });

  it('evaluates prefill with n_predict=0 without inventing an assistant response', async () => {
    await llmEngineService.load('test/model');
    const prefillContext = (llmEngineService as unknown as { context: import('llama.rn').LlamaContext }).context;
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    completion.mockResolvedValueOnce({ text: '', tokens_predicted: 0, tokens_evaluated: 3 });
    await expect(llmEngineService.prefillPrompt({ messages: [{ role: 'user', content: 'A' }] }))
      .resolves.toMatchObject({ text: '', tokens_predicted: 0 });
    expect(completion.mock.calls[0][0].n_predict).toBe(0);
    expect(prefillContext.parallel.enable).not.toHaveBeenCalled();
    expect(prefillContext.parallel.completion).not.toHaveBeenCalled();
    expect(llmEngineService.hasActiveCompletion()).toBe(false);
    expect(llmEngineService.getState().diagnostics?.generation).toMatchObject({ prefill: true, nProbs: 0 });
  });

  it.each([0, 10])('rejects unbounded or invalid native token budgets before formatting with nProbs=%s', async nProbs => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    for (const nPredict of [-2, -1, 0.5, NaN, Infinity, -Infinity, 16_385, Number.MAX_SAFE_INTEGER]) {
      await expect(llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }],
        params: { n_predict: nPredict }, generation: { nProbs } })).rejects.toMatchObject({ code: 'action_failed' });
    }
    expect(getFormattedChatMock()).not.toHaveBeenCalled();
    expect(completion).not.toHaveBeenCalled();
    expect(llmEngineService.hasActiveCompletion()).toBe(false);
  });

  it('preserves bounded visible-plus-reasoning and default prediction budgets', async () => {
    await llmEngineService.load('test/model');
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }],
      params: { n_predict: 16_384, enable_thinking: true }, generation: { nProbs: 10, thinkingBudgetTokens: 8192 } });
    expect(completion.mock.calls[0][0]).toMatchObject({ n_predict: 16_384, n_probs: 10, thinking_budget_tokens: 8192 });
    await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'B' }] });
    expect(completion.mock.calls[1][0].n_predict).toBe(512);
  });

  it('bounds probabilities once at finalization and exposes their count without correctness claims', async () => {
    await llmEngineService.load('test/model');
    const { parallel } = (llmEngineService as unknown as { context: import('llama.rn').LlamaContext }).context;
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    const probabilities = Array.from({ length: 100 }, () => ({ content: 'token', probs: Array.from({ length: 5 }, (_, index) => ({ tok_id: index, tok_str: 'alternative', prob: 0.2 })) }));
    completion.mockResolvedValueOnce({ text: 'reply', completion_probabilities: probabilities });
    const result = await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'A' }], generation: { nProbs: 2 } });
    expect(parallel.enable).not.toHaveBeenCalled();
    expect(parallel.completion).not.toHaveBeenCalled();
    expect(result.completion_probabilities).toHaveLength(64);
    expect(result.completion_probabilities?.[0].probs).toHaveLength(2);
    expect(result.probabilitiesSummary).toEqual({ requested: 2, retainedTokens: 64, totalTokens: 100, truncated: true });
    expect(probabilities).toHaveLength(100);
    expect(probabilities[0].probs).toHaveLength(5);
    expect(llmEngineService.getState().diagnostics?.generation).toMatchObject({
      outputMode: 'text', templateSource: 'model', nProbs: 2, prefill: false,
      probabilities: { retainedTokens: 64, truncated: true },
      timings: { tokensPredicted: 0, tokensEvaluated: 0 },
    });
    const diagnostics = JSON.stringify(llmEngineService.getState().diagnostics?.generation);
    expect(diagnostics).not.toContain('reply');
    expect(diagnostics).not.toContain('alternative');

    // The queued JSI result includes an empty array even when probabilities are off.
    completion.mockResolvedValueOnce({ text: 'B', completion_probabilities: [] });
    const next = await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'B' }], generation: { nProbs: 0 } });
    expect(parallel.completion).toHaveBeenCalledTimes(1);
    expect(completion.mock.calls[1][0].n_probs).toBe(0);
    expect(next.completion_probabilities).toEqual([]);
    expect(next.probabilitiesSummary).toBeUndefined();
    expect(llmEngineService.getState().diagnostics?.generation?.probabilities).toBeUndefined();

    completion.mockResolvedValueOnce({ text: 'C', completion_probabilities: probabilities });
    const ordinary = await llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'C' }] });
    expect(ordinary.completion_probabilities).toEqual([]);
    expect(ordinary.probabilitiesSummary).toBeUndefined();
  });

  it('formats structured messages once and forwards the resulting prompt to llama.rn completion', async () => {
    await llmEngineService.load('test/model', { forceReload: true });

    expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
    expect(updateSettings).toHaveBeenCalledWith({ activeModelId: 'test/model' });

    await llmEngineService.chatCompletion({
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Hello' },
      ],
      params: {
        temperature: 0.4,
        top_p: 0.8,
        n_predict: 128,
      },
    });

    expect(llamaRn.initLlama).toHaveBeenCalled();
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.any(String),
        temperature: 0.4,
        top_p: 0.8,
        n_predict: 128,
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual([
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Hello' },
        ]);
  });

  it('enters restart-required when initLlama stops reporting progress and never settles', async () => {
    await llmEngineService.unload().catch(() => undefined);
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    const lateContext = await baseInitImplementation?.({ n_gpu_layers: 0 });
    const releaseLateContext = lateContext.release as jest.Mock;
    releaseLateContext.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    let finishNativeInit: () => void = () => undefined;
    (llamaRn.initLlama as jest.Mock).mockImplementationOnce(() => new Promise((resolve) => {
      finishNativeInit = () => resolve(lateContext);
    }));

    let observedLoad: Promise<unknown> | undefined;
    jest.useFakeTimers();
    try {
      const loadPromise = llmEngineService.load('test/model', { forceReload: true });
      observedLoad = loadPromise.catch((error) => error);
      for (let tick = 0; tick < 50 && (llamaRn.initLlama as jest.Mock).mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }

      expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(90_000);

      await expect(observedLoad).resolves.toMatchObject({
        code: 'engine_recovery_required',
        message: 'Model initialization stopped reporting progress; restart the app to recover the engine',
      });
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        lastError: 'Model initialization stopped reporting progress; restart the app to recover the engine',
        diagnostics: expect.objectContaining({
          contextRecoveryStatus: 'failed',
          lastLifecycleEvent: 'model_init_watchdog_timeout',
        }),
      }));
      expect((llmEngineService as any).context).toBeNull();
      expect(releaseLateContext).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      await expect(llmEngineService.unload()).rejects.toMatchObject({ code: 'engine_recovery_required' });
      await expect(llmEngineService.load('test/model')).rejects.toMatchObject({ code: 'engine_recovery_required' });
    } finally {
      finishNativeInit();
      await jest.advanceTimersByTimeAsync(0);
      for (let tick = 0; tick < 50 && releaseLateContext.mock.calls.length === 0; tick += 1) {
        await Promise.resolve();
      }
      await observedLoad?.catch(() => undefined);
      jest.useRealTimers();
    }

    expect(releaseLateContext).toHaveBeenCalledTimes(1);
  });

  it('resets the initLlama inactivity watchdog when native load progress changes', async () => {
    await llmEngineService.unload().catch(() => undefined);
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    const progressContext = await baseInitImplementation?.({ n_gpu_layers: 0 });
    (llamaRn.initLlama as jest.Mock).mockImplementationOnce((
      _options: unknown,
      onProgress?: (progress: number) => void,
    ) => new Promise((resolve) => {
      setTimeout(() => onProgress?.(0.2), 60_000);
      setTimeout(() => onProgress?.(0.6), 120_000);
      setTimeout(() => resolve(progressContext), 170_000);
    }));

    jest.useFakeTimers();
    try {
      const loadPromise = llmEngineService.load('test/model', { forceReload: true });
      const observedLoad = loadPromise.catch((error) => error);
      for (let tick = 0; tick < 50 && (llamaRn.initLlama as jest.Mock).mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }

      await jest.advanceTimersByTimeAsync(60_000);
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);
      await jest.advanceTimersByTimeAsync(50_000);

      await expect(observedLoad).resolves.toBeUndefined();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect((llmEngineService as any).orphanedContextReleaseError).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps ownership and terminal-watch transitions intact when activeModelId persistence is blocked', async () => {
    await llmEngineService.load('test/model', { forceReload: true });
    const service = llmEngineService as any;
    const capturedContext = service.context as { release: jest.Mock };
    capturedContext.release.mockClear();
    let finishDrain: () => void = () => undefined;
    const drainPromise = new Promise<void>((resolve) => {
      finishDrain = resolve;
    });
    const storageError = Object.assign(new Error('private storage blocked'), {
      code: 'private_storage_unavailable',
    });
    (updateSettings as jest.Mock).mockImplementation(() => {
      throw storageError;
    });
    let throwFromListener = false;
    const unsubscribe = llmEngineService.subscribe(() => {
      if (throwFromListener) {
        throw storageError;
      }
    });
    throwFromListener = true;

    try {
      expect(() => service.detachCurrentContextAfterTimedOutOperation(
        'test/model',
        new AppError('engine_recovery_required', 'runtime owner timed out'),
        { drainPromise },
      )).not.toThrow();

      expect(updateSettings).toHaveBeenCalledWith({ activeModelId: null });
      expect(service.context).toBeNull();
      expect(service.orphanedContextReleasePromise).toBeInstanceOf(Promise);
      expect(service.orphanedContextReleaseWatchActive).toBe(true);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        activeModelId: 'test/model',
        lastError: 'runtime owner timed out',
      }));
      expect(capturedContext.release).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      (updateSettings as jest.Mock).mockImplementation(() => undefined);
      finishDrain();
      for (let tick = 0; tick < 50 && capturedContext.release.mock.calls.length === 0; tick += 1) {
        await Promise.resolve();
      }
      for (let tick = 0; tick < 50 && service.orphanedContextReleasePromise !== null; tick += 1) {
        await Promise.resolve();
      }
    }

    expect(capturedContext.release).toHaveBeenCalledTimes(1);
    expect(service.orphanedContextReleasePromise).toBeNull();
  });

  it('invalidates the serial prompt cache only on return from a queued decode', async () => {
    await llmEngineService.load('test/model', { forceReload: true });
    const { context } = llmEngineService as unknown as { context: import('llama.rn').LlamaContext };
    const clear = jest.fn().mockResolvedValue(undefined);
    context.clearCache = clear;
    const messages = [{ role: 'user' as const, content: 'Repeat the shared prefix.' }];
    const probe = () => llmEngineService.chatCompletion({ messages, generation: { nProbs: 2 } });
    await llmEngineService.prefillPrompt({ messages });
    await llmEngineService.chatCompletion({ messages });
    expect(clear).not.toHaveBeenCalled();
    await probe();
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    expect(clear).toHaveBeenCalledWith(true);
    expect(clear.mock.invocationCallOrder[0]).toBeLessThan(completion.mock.invocationCallOrder[2]);
    await probe();
    expect(clear).toHaveBeenCalledTimes(1);
    await llmEngineService.chatCompletion({ messages });
    await llmEngineService.prefillPrompt({ messages });
    expect(clear).toHaveBeenCalledTimes(2);
    expect(context.parallel.completion).toHaveBeenCalledTimes(2);
  });

  it('does not decode or forget a pending cache reset if switching from the queue fails', async () => {
    await llmEngineService.load('test/model', { forceReload: true });
    const { context } = llmEngineService as unknown as { context: import('llama.rn').LlamaContext };
    const clear = jest.fn().mockRejectedValueOnce(new Error('cache reset failed')).mockResolvedValue(undefined);
    context.clearCache = clear;
    const messages = [{ role: 'user' as const, content: 'Repeat the shared prefix.' }];
    await llmEngineService.chatCompletion({ messages });
    await expect(llmEngineService.prefillPrompt({ messages })).rejects.toThrow('cache reset failed');
    expect(context.completion).toHaveBeenCalledTimes(1);
    await llmEngineService.prefillPrompt({ messages });
    expect(clear).toHaveBeenCalledTimes(2);
    expect(context.completion).toHaveBeenCalledTimes(2);
  });

  it('honors Stop while resetting the cache before a serial completion', async () => {
    await llmEngineService.load('test/model', { forceReload: true });
    const { context } = llmEngineService as unknown as { context: import('llama.rn').LlamaContext };
    const messages = [{ role: 'user' as const, content: 'A' }];
    await llmEngineService.chatCompletion({ messages });
    let started!: () => void;
    let finish!: () => void;
    const resetStarted = new Promise<void>(resolve => { started = resolve; });
    const resetPending = new Promise<void>(resolve => { finish = resolve; });
    context.clearCache = jest.fn(() => { started(); return resetPending; });
    const attempt = llmEngineService.chatCompletion({ messages, generation: { nProbs: 2 } }).catch(error => error);
    await resetStarted;
    const stop = llmEngineService.stopCompletion();
    finish();
    await stop;
    await expect(attempt).resolves.toMatchObject({ code: 'engine_not_ready' });
    expect(context.completion).toHaveBeenCalledTimes(1);
    expect(llmEngineService.hasActiveCompletion()).toBe(false);
  });

  it('keeps prompt state available across two normal turns without an unconditional cache clear', async () => {
    await llmEngineService.load('test/model');
    const clearCache = jest.fn().mockResolvedValue(undefined);
    (llmEngineService as any).context.clearCache = clearCache;

    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [{ role: 'user', content: 'First turn' }],
    });
    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [
        { role: 'user', content: 'First turn' },
        { role: 'assistant', content: 'First answer' },
        { role: 'user', content: 'Second turn' },
      ],
    });

    expect(
      (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
    ).toHaveBeenCalledTimes(2);
    expect(clearCache).not.toHaveBeenCalled();
  });

  it('keeps the common prefix reusable when regenerating without clearing the whole native cache', async () => {
    await llmEngineService.load('test/model');
    const clearCache = jest.fn().mockResolvedValue(undefined);
    (llmEngineService as any).context.clearCache = clearCache;

    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [
        { role: 'system', content: 'Use the shared system prefix.' },
        { role: 'user', content: 'Regenerate this turn.' },
        { role: 'assistant', content: 'Previous answer' },
      ],
    });
    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [
        { role: 'system', content: 'Use the shared system prefix.' },
        { role: 'user', content: 'Regenerate this turn.' },
      ],
    });

    expect(clearCache).not.toHaveBeenCalled();
    expect(
      (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual([
          { role: 'system', content: 'Use the shared system prefix.' },
          { role: 'user', content: 'Regenerate this turn.' },
        ]);
  });

  it('sends only the selected chat payload after switching conversations', async () => {
    await llmEngineService.load('test/model');
    const completionMock = (
      llamaRn as unknown as { __completionMock: jest.Mock }
    ).__completionMock;

    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [{ role: 'user', content: 'Synthetic fact from chat A' }],
    });
    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [{ role: 'user', content: 'Independent question from chat B' }],
    });

    const secondRequest = completionMock.mock.calls[1]?.[0];
    expect(secondRequest).toEqual(expect.objectContaining({
      prompt: 'Formatted prompt',
    }));
    expect(getFormattedChatMock().mock.calls[1]?.[0]).toEqual([{ role: 'user', content: 'Independent question from chat B' }]);
    expect(JSON.stringify(secondRequest)).not.toContain('Synthetic fact from chat A');
  });

  it('passes explicit disabled prompt state cache parameters to every native init attempt', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedEmbeddedMtpModel());
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options) => {
      if (options?.speculative) {
        throw new Error('MTP init failed');
      }
      return baseInitImplementation?.(options);
    });

    await expect(llmEngineService.load('test/model', { forceReload: true })).resolves.toBeUndefined();

    const initParams = (llamaRn.initLlama as jest.Mock).mock.calls.map(([params]) => params);
    expect(initParams).toHaveLength(2);
    for (const params of initParams) {
      expect(params).toEqual(expect.objectContaining({
        state_cache_budget_mb: 0,
        state_cache_max_checkpoints: 8,
      }));
    }
  });

  it('keeps recurrent runtime metadata fail-closed even with ample memory', async () => {
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: 1,
      platform: 'android',
      totalBytes: 8 * 1024 * 1024 * 1024,
      availableBytes: 6 * 1024 * 1024 * 1024,
      usedBytes: 2 * 1024 * 1024 * 1024,
      appUsedBytes: 256 * 1024 * 1024,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 128 * 1024 * 1024,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      'general.architecture': 'mamba',
      'general.type': 'model',
      'mamba.block_count': 32,
      'mamba.embedding_length': 4096,
    });

    await expect(llmEngineService.load('test/model', { forceReload: true })).resolves.toBeUndefined();

    const initParams = (llamaRn.initLlama as jest.Mock).mock.calls.map(([params]) => params);
    expect(initParams.length).toBeGreaterThan(0);
    for (const params of initParams) {
      expect(params).toEqual(expect.objectContaining({
        state_cache_budget_mb: 0,
        state_cache_max_checkpoints: 8,
      }));
    }
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      stateCacheBudgetMb: 0,
      stateCacheMaxCheckpoints: 8,
      stateCacheEnabled: false,
      stateCacheEligibility: 'eligible',
      stateCachePolicyReason: 'native_memory_bound_unverified',
      stateCachePolicyVersion: 2,
      promptStateCacheBytes: 0,
      stateCacheArchitecture: 'mamba',
    }));
  });

  it('recalculates prompt state cache policy when the loaded model changes', async () => {
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: 1,
      platform: 'android',
      totalBytes: 8 * 1024 * 1024 * 1024,
      availableBytes: 6 * 1024 * 1024 * 1024,
      usedBytes: 2 * 1024 * 1024 * 1024,
      appUsedBytes: 256 * 1024 * 1024,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 128 * 1024 * 1024,
    });
    (registry.getModel as jest.Mock).mockImplementation((modelId: string) => ({
      id: modelId,
      localPath: modelId.endsWith('mamba') ? 'mamba.gguf' : 'llama.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: false,
        canDisableThinking: true,
      },
    }));
    (llamaRn.loadLlamaModelInfo as jest.Mock)
      .mockResolvedValueOnce({
        'general.architecture': 'mamba',
        'general.type': 'model',
        'mamba.block_count': 32,
        'mamba.embedding_length': 4096,
      })
      .mockResolvedValueOnce({
        'general.architecture': 'llama',
        'general.type': 'model',
        'llama.block_count': 32,
        'llama.attention.head_count': 32,
        'llama.embedding_length': 4096,
      });

    await llmEngineService.load('test/mamba', { forceReload: true });
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      stateCacheBudgetMb: 0,
      stateCacheEnabled: false,
      stateCachePolicyReason: 'native_memory_bound_unverified',
      stateCacheArchitecture: 'mamba',
    }));

    await llmEngineService.load('test/llama', { forceReload: true });
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      stateCacheBudgetMb: 0,
      stateCacheEnabled: false,
      stateCachePolicyReason: 'architecture_ineligible',
      stateCacheArchitecture: 'llama',
    }));
    expect((llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({
      state_cache_budget_mb: 0,
      state_cache_max_checkpoints: 8,
    }));
  });

  it('releases the old context and initializes a fresh model-specific cache on model switch', async () => {
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: 1,
      platform: 'android',
      totalBytes: 8 * 1024 * 1024 * 1024,
      availableBytes: 6 * 1024 * 1024 * 1024,
      usedBytes: 2 * 1024 * 1024 * 1024,
      appUsedBytes: 256 * 1024 * 1024,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 128 * 1024 * 1024,
    });
    (registry.getModel as jest.Mock).mockImplementation((modelId: string) => ({
      id: modelId,
      localPath: `${modelId.replace('/', '-')}.gguf`,
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: false,
        canDisableThinking: true,
      },
    }));
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      'general.architecture': 'mamba',
      'general.type': 'model',
      'mamba.block_count': 32,
      'mamba.embedding_length': 4096,
    });

    await llmEngineService.load('test/model-a', { forceReload: true });
    const firstContext = (llmEngineService as any).context;
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    (llamaRn.initLlama as jest.Mock).mockClear();

    await llmEngineService.load('test/model-b');
    const secondContext = (llmEngineService as any).context;

    expect(secondContext).not.toBe(firstContext);
    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      state_cache_budget_mb: 0,
      state_cache_max_checkpoints: 8,
    }));
    expect(llmEngineService.getState()).toEqual(expect.objectContaining({
      activeModelId: 'test/model-b',
      diagnostics: expect.objectContaining({
        stateCacheBudgetMb: 0,
        stateCacheEnabled: false,
        stateCachePolicyReason: 'native_memory_bound_unverified',
        stateCacheArchitecture: 'mamba',
      }),
    }));
  });

  it('blocks completion at the service boundary when the expected thread model differs', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      expectedModelId: 'other/model',
      messages: [{ role: 'user', content: 'Do not run this prompt' }],
    })).rejects.toMatchObject({
      code: 'chat_model_mismatch',
      details: {
        expectedThreadModelId: 'other/model',
        engineModelId: 'test/model',
      },
    });

    expect(
      (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
    ).not.toHaveBeenCalled();
  });

  it('marks llama.rn reasoning callbacks as accumulated snapshots', async () => {
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    completionMock.mockImplementationOnce(async (_params, onToken) => {
      onToken({
        token: '',
        content: '',
        reasoning_content: 'Plan carefully',
        accumulated_text: '<think>Plan carefully',
      });
      onToken({
        token: 'answer',
        content: 'Visible answer',
        accumulated_text: '<think>Plan carefully</think>Visible answer',
      });
      return { text: '<think>Plan carefully</think>Visible answer' };
    });
    const onToken = jest.fn();

    await llmEngineService.load('test/model');
    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Explain this' }],
      onToken,
    });

    expect(onToken).toHaveBeenNthCalledWith(1, {
      token: '',
      content: '',
      contentMode: 'cumulative',
      reasoningContent: 'Plan carefully',
      reasoningContentMode: 'cumulative',
      accumulatedText: '<think>Plan carefully',
    });
    expect(onToken).toHaveBeenNthCalledWith(2, {
      token: 'answer',
      content: 'Visible answer',
      contentMode: 'cumulative',
      accumulatedText: '<think>Plan carefully</think>Visible answer',
    });
  });

  it('coalesces noisy native model-load progress before notifying UI subscribers', async () => {
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    if (!baseInitImplementation) {
      throw new Error('Expected the llama.rn init mock to have an implementation.');
    }

    (llamaRn.initLlama as jest.Mock).mockImplementationOnce(async (options, onProgress) => {
      for (let progress = 0; progress <= 100; progress += 0.1) {
        onProgress?.(progress);
      }
      onProgress?.(100);
      return baseInitImplementation(options, onProgress);
    });

    const observedProgress: number[] = [];
    const unsubscribe = llmEngineService.subscribe((state) => {
      if (state.status === EngineStatus.INITIALIZING && state.loadProgress > 0) {
        observedProgress.push(state.loadProgress);
      }
    });

    try {
      await llmEngineService.load('test/model', { forceReload: true });
    } finally {
      unsubscribe();
    }

    expect(observedProgress.length).toBeGreaterThan(0);
    expect(observedProgress.length).toBeLessThanOrEqual(51);
    expect(observedProgress.at(-1)).toBe(100);
    expect(observedProgress.every((progress, index) => (
      index === 0 || progress >= observedProgress[index - 1]
    ))).toBe(true);
    expect(llmEngineService.getState()).toEqual(expect.objectContaining({
      status: EngineStatus.READY,
      loadProgress: 1,
    }));
  });

  it('forwards ready image media paths to llama.rn completion', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['test-dir/chat-attachments/image.jpg'] }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    });

    expect(getInitMultimodalMock()).toHaveBeenCalledWith(expect.objectContaining({
      path: 'test-dir/models/mmproj-model.gguf',
    }));
    expect(getMultimodalSupportMock()).toHaveBeenCalledTimes(1);
    expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
      multimodalReadiness: expect.objectContaining({
        status: 'ready',
        projectorId: downloadedProjector.id,
        projectorSize: 1024,
        support: ['vision'],
      }),
    }));
    expect(getFormattedChatMock()).toHaveBeenCalledWith(
      [{
        role: 'user',
        content: [
          { type: 'text', text: 'Describe this' },
          { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/image.jpg' } },
        ],
      }],
      null,
      expect.any(Object),
    );
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        media_paths: ['test-dir/chat-attachments/image.jpg'],
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual([{
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this' },
            { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/image.jpg' } },
          ],
        }]);
    expect(llmEngineService.getState().diagnostics?.multimodal).toEqual(expect.objectContaining({
      visionCapability: 'vision_capable',
      projectorPresence: 'downloaded',
      projectorPathCategory: 'models',
      readinessStatus: 'ready',
      attachmentCount: 1,
    }));
    const serializedDiagnostics = JSON.stringify(llmEngineService.getState().diagnostics);
    expect(serializedDiagnostics).not.toContain('test-dir/chat-attachments/image.jpg');
    expect(serializedDiagnostics).not.toContain('chat-attachments');
    expect(serializedDiagnostics).not.toContain('test-dir/models/mmproj-model.gguf');
  });

  it('replaces image A with image B and removes media from a later text-only request', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model');
    const completionMock = (
      llamaRn as unknown as { __completionMock: jest.Mock }
    ).__completionMock;
    const readiness = createReadyMultimodalReadiness();

    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [{
        role: 'user',
        content: 'Inspect image A',
        mediaPaths: ['test-dir/chat-attachments/image-a.jpg'],
      }],
      multimodalReadiness: readiness,
    });
    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [{
        role: 'user',
        content: 'Inspect image B',
        mediaPaths: ['test-dir/chat-attachments/image-b.jpg'],
      }],
      multimodalReadiness: readiness,
    });
    await llmEngineService.chatCompletion({
      expectedModelId: 'test/model',
      messages: [{ role: 'user', content: 'Continue without an image' }],
      multimodalReadiness: readiness,
    });

    expect(completionMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      media_paths: ['test-dir/chat-attachments/image-a.jpg'],
    }));
    expect(completionMock.mock.calls[1]?.[0]).toEqual(expect.objectContaining({
      media_paths: ['test-dir/chat-attachments/image-b.jpg'],
    }));
    expect(completionMock.mock.calls[1]?.[0]).not.toEqual(expect.objectContaining({
      media_paths: expect.arrayContaining(['test-dir/chat-attachments/image-a.jpg']),
    }));
    expect(completionMock.mock.calls[2]?.[0]).not.toHaveProperty('media_paths');
    expect(getFormattedChatMock().mock.calls[2]?.[0]).toEqual([
      { role: 'user', content: 'Continue without an image' },
    ]);
  });

  it('disables MTP per request when native image input is present', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      speculativeDecoding: {
        type: 'mtp',
        mode: 'embedded',
        enabled: true,
        maxDraftTokens: 3,
      },
    });
    await llmEngineService.load('test/model', { forceReload: true });

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['test-dir/chat-attachments/image.jpg'] }],
      multimodalReadiness: createReadyMultimodalReadiness(),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        media_paths: ['test-dir/chat-attachments/image.jpg'],
        speculative: false,
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getLastCompletionTelemetry()?.mtp).toEqual(expect.objectContaining({
      requested: true,
      attempted: false,
      fallbackUsed: false,
      draftTokens: 0,
      draftTokensAccepted: 0,
    }));
  });

  it('rejects stale vision readiness after the active variant switches to audio-only', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model');

    const staleVisionReadiness = {
      ...createReadyMultimodalReadiness(),
      requestedSupport: ['vision' as const],
      variantId: 'vision-variant',
    };
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      chatModalities: ['text', 'vision', 'audio'],
      activeVariantId: 'audio-variant',
      resolvedFileName: 'model-audio.gguf',
      variants: [
        {
          variantId: 'vision-variant',
          fileName: 'model-vision.gguf',
          quantizationLabel: 'Q4_K_M',
          size: 1,
          chatModalities: ['text', 'vision'],
        },
        {
          variantId: 'audio-variant',
          fileName: 'model-audio.gguf',
          quantizationLabel: 'Q8_0',
          size: 1,
          chatModalities: ['text', 'audio'],
          projectorCandidates: [downloadedProjector],
          selectedProjectorId: downloadedProjector.id,
        },
      ],
      multimodalReadiness: staleVisionReadiness,
    });

    const messages = [{
      role: 'user' as const,
      content: 'Describe this',
      mediaPaths: ['test-dir/chat-attachments/image.jpg'],
    }];

    await expect(llmEngineService.chatCompletion({
      messages,
      multimodalReadiness: staleVisionReadiness,
      params: { n_predict: 32 },
    })).rejects.toMatchObject({ code: 'multimodal_not_ready' });

    await expect(llmEngineService.countPromptTokens({
      messages,
      multimodalReadiness: staleVisionReadiness,
      expectedModelId: 'test/model',
    })).rejects.toMatchObject({ code: 'multimodal_not_ready' });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
    expect(getTokenizeMock()).not.toHaveBeenCalled();
  });

  it('forwards structured image content parts without duplicating them as legacy media paths', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Describe this',
        contentParts: [
          { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/image.jpg' } },
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        media_paths: ['test-dir/chat-attachments/image.jpg'],
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual([{
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this' },
            { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/image.jpg' } },
          ],
        }]);
  });

  it('rejects explicit media paths outside app-owned chat attachment storage', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['/private/tmp/image.jpg'] }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'chat_attachment_not_ready',
      details: expect.objectContaining({
        pathCategory: 'non_chat_attachment',
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
  });

  it('rejects structured image content parts outside app-owned chat attachment storage', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Describe this',
        contentParts: [
          { type: 'image_url', image_url: { url: '/private/tmp/image.jpg' } },
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'chat_attachment_not_ready',
      details: expect.objectContaining({
        pathCategory: 'non_chat_attachment',
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
  });

  it('rejects image media paths when readiness belongs to another model', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['test-dir/chat-attachments/image.jpg'] }],
      multimodalReadiness: {
        modelId: 'other/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
  });

  it('forwards retained historical and latest user media paths before llama normalization', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Earlier image', mediaPaths: ['test-dir/chat-attachments/first.jpg'] },
        { role: 'assistant', content: 'Earlier answer' },
        { role: 'user', content: 'Now describe', mediaPaths: ['test-dir/chat-attachments/latest-existing.jpg'] },
      ],
      mediaPaths: [
        'test-dir/chat-attachments/first.jpg',
        'test-dir/chat-attachments/top.jpg',
      ],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    });

    expect(getFormattedChatMock()).toHaveBeenCalledWith(
      [
        { role: 'system', content: 'Be concise.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Earlier image' },
            { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/first.jpg' } },
          ],
        },
        { role: 'assistant', content: 'Earlier answer' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Now describe' },
            { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/latest-existing.jpg' } },
            { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/top.jpg' } },
          ],
        },
      ],
      null,
      expect.any(Object),
    );
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        media_paths: ['test-dir/chat-attachments/first.jpg', 'test-dir/chat-attachments/latest-existing.jpg', 'test-dir/chat-attachments/top.jpg'],
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual(expect.arrayContaining([
          expect.objectContaining({
            role: 'user',
            content: [
              { type: 'text', text: 'Earlier image' },
              { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/first.jpg' } },
            ],
          }),
          expect.objectContaining({
            role: 'user',
            content: [
              { type: 'text', text: 'Now describe' },
              { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/latest-existing.jpg' } },
              { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/top.jpg' } },
            ],
          }),
        ]));
  });

  it('forwards retained historical image media paths for a latest text-only follow-up', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Earlier image', mediaPaths: ['test-dir/chat-attachments/first.jpg'] },
        { role: 'assistant', content: 'Earlier answer' },
        { role: 'user', content: 'Continue with text only' },
      ],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    });

    expect(getFormattedChatMock()).toHaveBeenCalledWith(
      [
        { role: 'system', content: 'Be concise.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Earlier image' },
            { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/first.jpg' } },
          ],
        },
        { role: 'assistant', content: 'Earlier answer' },
        { role: 'user', content: 'Continue with text only' },
      ],
      null,
      expect.any(Object),
    );
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        media_paths: ['test-dir/chat-attachments/first.jpg'],
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual([
          { role: 'system', content: 'Be concise.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Earlier image' },
              { type: 'image_url', image_url: { url: 'test-dir/chat-attachments/first.jpg' } },
            ],
          },
          { role: 'assistant', content: 'Earlier answer' },
          { role: 'user', content: 'Continue with text only' },
        ]);
    const completionParams = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock.mock.calls.at(-1)?.[0];
    expect(completionParams.media_paths).toEqual(['test-dir/chat-attachments/first.jpg']);
  });

  it('waits for in-flight multimodal runtime initialization before sending image media paths', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    let resolveInitMultimodal!: (value: boolean) => void;
    getInitMultimodalMock().mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      resolveInitMultimodal = resolve;
    }));

    const loadPromise = llmEngineService.load('test/model', { forceReload: true });
    await waitForMockCall(getInitMultimodalMock());
    // The raw context is not published as READY until projector ownership has
    // drained, so every completion waits on the same load promise.
    expect(llmEngineService.getState()).toEqual(expect.objectContaining({
      status: EngineStatus.INITIALIZING,
      activeModelId: 'test/model',
    }));

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['test-dir/chat-attachments/image.jpg'] }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    });

    await Promise.resolve();
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();

    resolveInitMultimodal(true);
    await loadPromise;
    await expect(completionPromise).resolves.toEqual({ text: 'Hello back' });
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        media_paths: ['test-dir/chat-attachments/image.jpg'],
      }),
      expect.any(Function),
    );
  });

  it('keeps text inference ready and records failure when projector init fails', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    getInitMultimodalMock().mockResolvedValueOnce(false);

    await llmEngineService.load('test/model');

    expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
    // With no RSS samples the planned projector must not count as loaded.
    expect(llmEngineService.getActiveModelUsage('test/model')).toEqual({
      ramIncreaseBytes: null, ramIncreasePhase: null, estimatedRamBytes: null, fileBytes: 1024,
    });
    expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
      multimodalReadiness: expect.objectContaining({
        status: 'failed',
        projectorId: downloadedProjector.id,
        projectorSize: 1024,
        requestedSupport: ['vision'],
      }),
    }));
  });

  it.each([true, false])('counts active weights and projector once in displayed RAM, without reserve (mmap=%s)', async (useMmap) => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model', { loadParamsOverride: { useMmap } });
    const service = llmEngineService as unknown as {
      activeCalibrationSession: { predictedFit: import('../../src/memory/types').MemoryFitResult };
    };
    const { breakdown, requiredBytes } = service.activeCalibrationSession.predictedFit;
    const { weightsBytes, kvCacheBytes, promptStateCacheBytes, computeBytes, multimodalBytes, overheadBytes } = breakdown;
    expect(weightsBytes).toBeGreaterThan(0);
    expect(multimodalBytes).toBeGreaterThan(0);
    expect(breakdown.safetyMarginBytes).toBeGreaterThan(0);
    const estimate = weightsBytes + kvCacheBytes + promptStateCacheBytes + computeBytes + multimodalBytes + overheadBytes;
    expect(requiredBytes).toBe(estimate + breakdown.safetyMarginBytes - (useMmap ? weightsBytes : 0));
    const usage = llmEngineService.getActiveModelUsage('test/model');
    expect(usage?.ramIncreaseBytes).toBeNull();
    expect(usage?.estimatedRamBytes).toBe(estimate);
  });

  it('keeps the same displayed profile after an auxiliary restore with a different memory calibration', async () => {
    const size = 144_811_552;
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      'general.architecture': 'llama',
      'general.type': 'model',
      'llama.block_count': 30,
      'llama.context_length': 8192,
      'llama.embedding_length': 576,
      'llama.attention.head_count': 9,
      'llama.attention.head_count_kv': 3,
    });
    const lookup = jest.spyOn(registry, 'getCalibrationRecord').mockImplementation(key => ({
      ...createEmptyCalibrationRecord(key),
      weightsCorrectionFactor: 1.1, computeCorrectionFactor: 1.35, overheadCorrectionFactor: 1.5,
    }));
    const service = llmEngineService as unknown as {
      activeCalibrationSession: { predictedFit: import('../../src/memory/types').MemoryFitResult };
    };
    const usage = () => llmEngineService.getActiveModelUsage('test/model');
    try {
      await llmEngineService.load('test/model', {
        loadParamsOverride: { contextSize: 4096, backendPolicy: 'cpu', gpuLayers: 0, kvCacheType: 'q8_0' },
      });
      const profile = llmEngineService.getEffectiveLoadParameters();
      const before = usage();
      const initialFit = service.activeCalibrationSession.predictedFit;
      expect(initialFit.breakdown.weightsBytes).toBe(Math.round(size * 1.1));
      expect(before?.estimatedRamBytes).toBe(233_429_889);
      await llmEngineService.runWithAuxiliaryContext({
        modelId: 'test/auxiliary', isCurrent: () => true,
        initParams: { model: '/mock/auxiliary.gguf', embedding: true, n_ctx: 512, n_gpu_layers: 0 },
      }, async () => {
        expect(usage()).toBeNull();
        lookup.mockReturnValue(undefined);
      });
      expect(llmEngineService.getEffectiveLoadParameters()).toEqual(profile);
      const restoredFit = service.activeCalibrationSession.predictedFit;
      expect(restoredFit.breakdown.weightsBytes).toBe(size);
      expect(restoredFit.requiredBytes).not.toBe(initialFit.requiredBytes);
      expect(usage()?.estimatedRamBytes).toBe(before?.estimatedRamBytes);
      expect(usage()?.estimatedRamBytes).toBe(estimateResidentBytes(restoredFit.breakdown));
    } finally {
      lookup.mockRestore();
      await llmEngineService.unload();
    }
  });

  it('sanitizes multimodal runtime failure reasons before persistence', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    getInitMultimodalMock().mockRejectedValueOnce(
      new Error('Native init failed for file:///private/mobile/Project for Client/mmproj file.gguf after retry'),
    );

    await llmEngineService.load('test/model');

    const persistedModel = (registry.updateModel as jest.Mock).mock.calls
      .map(([model]) => model)
      .find((model) => model?.multimodalReadiness?.status === 'failed');
    expect(persistedModel).toEqual(expect.objectContaining({
      multimodalReadiness: expect.objectContaining({
        status: 'failed',
        requestedSupport: ['vision'],
        failureReason: 'runtime:initialization_failed:path_redacted:retry',
      }),
    }));
    expect(JSON.stringify(persistedModel)).not.toContain('file:///private');
    expect(JSON.stringify(persistedModel)).not.toContain('Project for Client');
    expect(JSON.stringify(llmEngineService.getState().diagnostics?.multimodal)).not.toContain('Project for Client');
  });

  it('releases native contexts when multimodal readiness persistence fails during initialization', async () => {
    await llmEngineService.unload().catch(() => undefined);
    (llamaRn.initLlama as jest.Mock).mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    getInitMultimodalMock().mockClear();
    getReleaseMultimodalMock().mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    const persistenceError = new Error('readiness persistence failed');
    (registry.updateModel as jest.Mock).mockImplementation((model) => {
      if (model?.multimodalReadiness) {
        throw persistenceError;
      }
    });

    await expect(llmEngineService.load('test/model')).rejects.toMatchObject({
      code: 'model_load_failed',
      message: 'Model initialization failed.',
      cause: undefined,
    });

    expect(llamaRn.initLlama).toHaveBeenCalled();
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
    expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect((llmEngineService as any).context).toBeNull();
    expect(llmEngineService.getState()).toMatchObject({
      status: EngineStatus.ERROR,
      activeModelId: undefined,
      loadProgress: 0,
      lastError: 'Model initialization failed.',
    });
  });

  it('releases initialized multimodal projector state when unloading the context', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    await llmEngineService.unload();

    expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
  });

  it.each(multimodalDowngradeCases)(
    'releases initialized multimodal projector state when readiness downgrades to $label',
    async ({ createModel, expectedStatus }) => {
      (registry.getModel as jest.Mock).mockReturnValue(createReadyVisionModel());

      await llmEngineService.load('test/model');
      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);

      getReleaseMultimodalMock().mockClear();
      getInitMultimodalMock().mockClear();
      (registry.getModel as jest.Mock).mockReturnValue(createModel());

      await llmEngineService.load('test/model');

      expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
      expect(getInitMultimodalMock()).not.toHaveBeenCalled();
      expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
        multimodalReadiness: expect.objectContaining({
          status: expectedStatus,
        }),
      }));
    },
  );

  it('does not release initialized multimodal projector state for unchanged ready same-projector reloads', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createReadyVisionModel());

    await llmEngineService.load('test/model');

    getReleaseMultimodalMock().mockClear();
    getInitMultimodalMock().mockClear();

    await llmEngineService.load('test/model');

    expect(getReleaseMultimodalMock()).not.toHaveBeenCalled();
    expect(getInitMultimodalMock()).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'missing persisted readiness',
      createReloadedModel: () => createDownloadedVisionModel(),
    },
    {
      label: 'downgraded persisted readiness',
      createReloadedModel: () => ({
        ...createDownloadedVisionModel(),
        multimodalReadiness: {
          ...createReadyMultimodalReadiness(),
          status: 'failed' as const,
          support: [],
        },
      }),
    },
  ])(
    'refreshes active same-projector multimodal readiness without reinitializing when $label',
    async ({ createReloadedModel }) => {
      (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

      await llmEngineService.load('test/model');
      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
      const context = (llmEngineService as any).context;
      expect(context).toBeTruthy();

      getInitMultimodalMock().mockClear();
      getReleaseMultimodalMock().mockClear();
      getMultimodalSupportMock().mockClear();
      (registry.updateModel as jest.Mock).mockClear();
      (registry.getModel as jest.Mock).mockReturnValue(createReloadedModel());

      await llmEngineService.load('test/model');

      expect((llmEngineService as any).context).toBe(context);
      expect(getInitMultimodalMock()).not.toHaveBeenCalled();
      expect(getReleaseMultimodalMock()).not.toHaveBeenCalled();
      expect(getMultimodalSupportMock()).toHaveBeenCalledTimes(1);
      expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
        multimodalReadiness: expect.objectContaining({
          status: 'ready',
          projectorId: downloadedProjector.id,
          support: ['vision'],
        }),
      }));
    },
  );

  it('defers same-model multimodal readiness refresh until an active completion settles', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);

    getInitMultimodalMock().mockClear();
    getReleaseMultimodalMock().mockClear();
    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    let releaseCompletion!: () => void;
    completionMock.mockImplementationOnce(() => new Promise((resolve) => {
      releaseCompletion = () => resolve({ text: 'Done' });
    }));

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 1 },
    });

    expect(llmEngineService.hasActiveCompletion()).toBe(true);
    await expect(llmEngineService.load('test/model')).resolves.toBeUndefined();

    expect(getInitMultimodalMock()).not.toHaveBeenCalled();
    expect(getReleaseMultimodalMock()).not.toHaveBeenCalled();
    expect(getMultimodalSupportMock()).not.toHaveBeenCalled();
    expect(registry.updateModel).not.toHaveBeenCalled();

    await waitForMockCall(completionMock);
    await waitForMockCall(completionMock);
    releaseCompletion();
    await completionPromise;

    await waitForMockCall(getMultimodalSupportMock());
    expect(getInitMultimodalMock()).not.toHaveBeenCalled();
    expect(getReleaseMultimodalMock()).not.toHaveBeenCalled();
    expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
      multimodalReadiness: expect.objectContaining({
        status: 'ready',
        projectorId: downloadedProjector.id,
      }),
    }));
  });

  it('contains deferred projector reload failures when a queued refresh becomes reload-required', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [],
      selectedProjectorId: undefined,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ctx_shift');

    (llmEngineService as any).pendingMultimodalReadinessRefresh = {
      modelId: 'test/model',
      context,
      useGpu: false,
    };
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    (llamaRn.initLlama as jest.Mock).mockRejectedValue(new Error('reload failed'));

    await expect((llmEngineService as any).runPendingMultimodalReadinessRefresh()).resolves.toBeUndefined();

    expect((llmEngineService as any).pendingMultimodalReadinessRefresh).toBeNull();
    expect((llamaRn.initLlama as jest.Mock).mock.calls.length).toBeGreaterThan(1);
  });

  it('keeps the model INITIALIZING until initial projector setup completes successfully', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    getInitMultimodalMock().mockImplementationOnce(() => new Promise((resolve) => {
      setTimeout(() => resolve(true), 10_000);
    }));

    jest.useFakeTimers();
    try {
      const loadPromise = llmEngineService.load('test/model', { forceReload: true });
      const observedLoad = loadPromise.catch((error) => error);
      for (let tick = 0; tick < 50 && getInitMultimodalMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }

      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.INITIALIZING,
        activeModelId: 'test/model',
      }));
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);

      await jest.advanceTimersByTimeAsync(10_000);
      await expect(observedLoad).resolves.toBeUndefined();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect(llmEngineService.hasActiveContextOperation()).toBe(false);

      await jest.advanceTimersByTimeAsync(90_000);
      expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps text completion out of the context queue while initial projector ownership exceeds its start timeout', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    let finishProjectorInit: () => void = () => undefined;
    getInitMultimodalMock().mockImplementationOnce(() => new Promise((resolve) => {
      finishProjectorInit = () => resolve(true);
    }));
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;

    let observedLoad: Promise<unknown> | undefined;
    let observedCompletion: Promise<unknown> | undefined;
    let capturedContext: { release: jest.Mock } | null = null;
    jest.useFakeTimers();
    try {
      const loadPromise = llmEngineService.load('test/model', { forceReload: true });
      observedLoad = loadPromise.catch((error) => error);
      for (let tick = 0; tick < 50 && getInitMultimodalMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }

      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
      capturedContext = (llmEngineService as any).context as { release: jest.Mock };
      capturedContext.release.mockClear();
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);

      await expect(llmEngineService.chatCompletion({
        expectedModelId: 'other/model',
        messages: [{ role: 'user', content: 'Do not run this prompt' }],
        params: { n_predict: 16 },
      })).rejects.toMatchObject({
        code: 'chat_model_mismatch',
        details: {
          expectedThreadModelId: 'other/model',
          engineModelId: 'test/model',
        },
      });
      expect(llmEngineService.hasActiveCompletion()).toBe(false);

      const completionPromise = llmEngineService.chatCompletion({
        expectedModelId: 'test/model',
        messages: [{ role: 'user', content: 'Use the text model now' }],
        params: { n_predict: 16 },
      });
      observedCompletion = completionPromise.catch((error) => error);
      expect(llmEngineService.hasActiveCompletion()).toBe(true);

      await jest.advanceTimersByTimeAsync(6000);
      expect(completionMock).not.toHaveBeenCalled();
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);
      expect((llmEngineService as any).context).toBe(capturedContext);
      expect(capturedContext.release).not.toHaveBeenCalled();

      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      await expect(observedLoad).resolves.toBeUndefined();
      await expect(observedCompletion).resolves.toEqual({ text: 'Hello back' });
      expect(completionMock).toHaveBeenCalledTimes(1);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect((llmEngineService as any).context).toBe(capturedContext);
      expect(capturedContext.release).not.toHaveBeenCalled();
    } finally {
      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      await observedLoad?.catch(() => undefined);
      await observedCompletion?.catch(() => undefined);
      jest.useRealTimers();
    }
  });

  it('interrupts a text completion waiting for initial projector setup without cancelling the load owner', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    let finishProjectorInit: () => void = () => undefined;
    getInitMultimodalMock().mockImplementationOnce(() => new Promise((resolve) => {
      finishProjectorInit = () => resolve(true);
    }));
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;

    let observedLoad: Promise<unknown> | undefined;
    let observedCompletion: Promise<unknown> | undefined;
    jest.useFakeTimers();
    try {
      const loadPromise = llmEngineService.load('test/model', { forceReload: true });
      observedLoad = loadPromise.catch((error) => error);
      for (let tick = 0; tick < 50 && getInitMultimodalMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }

      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);

      const completionPromise = llmEngineService.chatCompletion({
        expectedModelId: 'test/model',
        messages: [{ role: 'user', content: 'Stop before projector setup completes' }],
        params: { n_predict: 16 },
      });
      observedCompletion = completionPromise.catch((error) => error);
      expect(llmEngineService.hasActiveCompletion()).toBe(true);

      await expect(llmEngineService.stopCompletion()).resolves.toBeUndefined();
      await expect(observedCompletion).resolves.toMatchObject({
        code: 'engine_not_ready',
        message: 'Completion was interrupted before generation started',
      });
      expect(llmEngineService.hasActiveCompletion()).toBe(false);
      expect(completionMock).not.toHaveBeenCalled();
      expect(getFormattedChatMock()).not.toHaveBeenCalled();
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);

      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      await expect(observedLoad).resolves.toBeUndefined();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect(completionMock).not.toHaveBeenCalled();
    } finally {
      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      await observedLoad?.catch(() => undefined);
      await observedCompletion?.catch(() => undefined);
      jest.useRealTimers();
    }
  });

  it('waits for initial projector setup before admitting prompt token counting to the context queue', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    let finishProjectorInit: () => void = () => undefined;
    getInitMultimodalMock().mockImplementationOnce(() => new Promise((resolve) => {
      finishProjectorInit = () => resolve(true);
    }));
    getTokenizeMock().mockResolvedValueOnce({ tokens: [1, 2, 3] });

    let observedLoad: Promise<unknown> | undefined;
    let observedCount: Promise<unknown> | undefined;
    jest.useFakeTimers();
    try {
      const loadPromise = llmEngineService.load('test/model', { forceReload: true });
      observedLoad = loadPromise.catch((error) => error);
      for (let tick = 0; tick < 50 && getInitMultimodalMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }

      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);

      await expect(llmEngineService.countPromptTokens({
        expectedModelId: 'other/model',
        messages: [{ role: 'user', content: 'Do not count this prompt' }],
      })).rejects.toMatchObject({
        code: 'chat_model_mismatch',
        details: {
          expectedThreadModelId: 'other/model',
          engineModelId: 'test/model',
        },
      });

      const countPromise = llmEngineService.countPromptTokens({
        expectedModelId: 'test/model',
        messages: [{ role: 'user', content: 'Count after initialization' }],
      });
      observedCount = countPromise.catch((error) => error);

      await jest.advanceTimersByTimeAsync(6000);
      expect(getFormattedChatMock()).not.toHaveBeenCalled();
      expect(getTokenizeMock()).not.toHaveBeenCalled();
      expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(false);
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);

      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      await expect(observedLoad).resolves.toBeUndefined();
      await expect(observedCount).resolves.toBe(3);
      expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);
      expect(getTokenizeMock()).toHaveBeenCalledTimes(1);
      expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
    } finally {
      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      await observedLoad?.catch(() => undefined);
      await observedCount?.catch(() => undefined);
      jest.useRealTimers();
    }
  });

  it.each([
    ['cancelActiveContextOperations', true, true],
    ['stopCompletion', true, true],
    ['stopCompletion', false, false],
  ] as const)(
    'handles a pre-admission prompt token count after %s with chatBlocking=%s',
    async (stopMethod, chatBlocking, shouldCancelCount) => {
      (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
      let finishProjectorInit: () => void = () => undefined;
      getInitMultimodalMock().mockImplementationOnce(() => new Promise((resolve) => {
        finishProjectorInit = () => resolve(true);
      }));
      getTokenizeMock().mockResolvedValueOnce({ tokens: [1, 2] });

      let observedLoad: Promise<unknown> | undefined;
      let observedCount: Promise<unknown> | undefined;
      jest.useFakeTimers();
      try {
        const loadPromise = llmEngineService.load('test/model', { forceReload: true });
        observedLoad = loadPromise.catch((error) => error);
        for (let tick = 0; tick < 50 && getInitMultimodalMock().mock.calls.length === 0; tick += 1) {
          await jest.advanceTimersByTimeAsync(0);
        }

        expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
        const countPromise = llmEngineService.countPromptTokens({
          expectedModelId: 'test/model',
          messages: [{ role: 'user', content: 'Discard this stale count' }],
          chatBlocking,
        });
        observedCount = countPromise.catch((error) => error);

        if (stopMethod === 'cancelActiveContextOperations') {
          await expect(
            llmEngineService.cancelActiveContextOperations({ timeoutMs: 1000 }),
          ).resolves.toBe('drained');
        } else {
          await expect(llmEngineService.stopCompletion()).resolves.toBeUndefined();
        }
        expect(getFormattedChatMock()).not.toHaveBeenCalled();
        expect(getTokenizeMock()).not.toHaveBeenCalled();

        finishProjectorInit();
        await jest.advanceTimersByTimeAsync(0);
        await expect(observedLoad).resolves.toBeUndefined();
        expect(llmEngineService.getState().status).toBe(EngineStatus.READY);

        if (shouldCancelCount) {
          await expect(observedCount).resolves.toMatchObject({
            code: 'engine_busy',
            message: 'Prompt preparation was stopped before native completion started',
          });
          expect(getFormattedChatMock()).not.toHaveBeenCalled();
          expect(getTokenizeMock()).not.toHaveBeenCalled();

          await expect(llmEngineService.countPromptTokens({
            expectedModelId: 'test/model',
            messages: [{ role: 'user', content: 'Count fresh work only' }],
          })).resolves.toBe(2);
        } else {
          await expect(observedCount).resolves.toBe(2);
        }
        expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);
        expect(getTokenizeMock()).toHaveBeenCalledTimes(1);
      } finally {
        finishProjectorInit();
        await jest.advanceTimersByTimeAsync(0);
        await observedLoad?.catch(() => undefined);
        await observedCount?.catch(() => undefined);
        jest.useRealTimers();
      }
    },
  );

  it.each(['stopCompletion', 'cancelActiveContextOperations'] as const)(
    'evicts a cancelled pre-init exact-token promise before a same-key retry after %s',
    async (stopMethod) => {
      (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
      let finishProjectorInit: () => void = () => undefined;
      getInitMultimodalMock().mockImplementationOnce(() => new Promise((resolve) => {
        finishProjectorInit = () => resolve(true);
      }));
      getTokenizeMock().mockResolvedValueOnce({ tokens: [1, 2] });

      const cacheKey = `pre-init-stop:${stopMethod}`;
      const countSamePrompt = () => llmEngineService.countPromptTokens({
        expectedModelId: 'test/model',
        messages: [{ role: 'user', content: 'Count the same prompt after Stop' }],
      });
      let observedLoad: Promise<unknown> | undefined;
      let staleLookup: ReturnType<typeof exactPromptTokenCache.getOrCreate> | undefined;
      let freshLookup: ReturnType<typeof exactPromptTokenCache.getOrCreate> | undefined;
      jest.useFakeTimers();
      try {
        const loadPromise = llmEngineService.load('test/model', { forceReload: true });
        observedLoad = loadPromise.catch((error) => error);
        for (let tick = 0; tick < 50 && getInitMultimodalMock().mock.calls.length === 0; tick += 1) {
          await jest.advanceTimersByTimeAsync(0);
        }

        expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
        staleLookup = exactPromptTokenCache.getOrCreate(cacheKey, countSamePrompt);
        const observedStale = staleLookup.promise.catch((error) => error);

        const stopPromise = stopMethod === 'stopCompletion'
          ? llmEngineService.stopCompletion()
          : llmEngineService.cancelActiveContextOperations({
            timeoutMs: 1000,
          });

        // The cache boundary must be visible in the same turn as Stop, before
        // the cancellation rejection has crossed any promise microtask.
        freshLookup = exactPromptTokenCache.getOrCreate(cacheKey, countSamePrompt);
        expect(freshLookup.hit).toBe(false);
        expect(freshLookup.promise).not.toBe(staleLookup.promise);
        expect(getFormattedChatMock()).not.toHaveBeenCalled();
        expect(getTokenizeMock()).not.toHaveBeenCalled();

        if (stopMethod === 'stopCompletion') {
          await expect(stopPromise).resolves.toBeUndefined();
        } else {
          await expect(stopPromise).resolves.toBe('drained');
        }
        await jest.advanceTimersByTimeAsync(0);

        await expect(observedStale).resolves.toMatchObject({
          code: 'engine_busy',
          message: 'Prompt preparation was stopped before native completion started',
        });
        staleLookup.release('discard');
        expect(exactPromptTokenCache.has(cacheKey)).toBe(true);

        finishProjectorInit();
        await jest.advanceTimersByTimeAsync(0);
        await expect(observedLoad).resolves.toBeUndefined();
        await expect(freshLookup.promise).resolves.toBe(2);
        freshLookup.release('success');

        expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);
        expect(getTokenizeMock()).toHaveBeenCalledTimes(1);
      } finally {
        staleLookup?.release('discard');
        freshLookup?.release('discard');
        exactPromptTokenCache.delete(cacheKey);
        finishProjectorInit();
        await jest.advanceTimersByTimeAsync(0);
        await observedLoad?.catch(() => undefined);
        await staleLookup?.promise.catch(() => undefined);
        await freshLookup?.promise.catch(() => undefined);
        jest.useRealTimers();
      }
    },
  );

  it('keeps initial projector ownership running across generation cancellation', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    let finishProjectorInit: () => void = () => undefined;
    getInitMultimodalMock().mockImplementationOnce(() => new Promise((resolve) => {
      finishProjectorInit = () => resolve(true);
    }));

    let observedLoad: Promise<unknown> | undefined;
    let capturedContext: { release: jest.Mock } | null = null;
    jest.useFakeTimers();
    try {
      const loadPromise = llmEngineService.load('test/model', { forceReload: true });
      observedLoad = loadPromise.catch((error) => error);
      for (let tick = 0; tick < 50 && getInitMultimodalMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }

      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
      capturedContext = (llmEngineService as any).context as { release: jest.Mock };
      capturedContext.release.mockClear();
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);
      expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(false);

      await expect(
        llmEngineService.cancelActiveContextOperations({ timeoutMs: 1000 }),
      ).resolves.toBe('drained');
      await jest.advanceTimersByTimeAsync(6000);
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);
      expect((llmEngineService as any).context).toBe(capturedContext);
      expect(capturedContext.release).not.toHaveBeenCalled();

      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      await expect(observedLoad).resolves.toBeUndefined();
      expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
      expect((llmEngineService as any).context).toBe(capturedContext);
      expect(capturedContext.release).not.toHaveBeenCalled();
    } finally {
      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      await observedLoad?.catch(() => undefined);
      jest.useRealTimers();
    }

    expect(capturedContext?.release).not.toHaveBeenCalled();
  });

  it('bounds a never-settling initial initMultimodal owner without releasing its context early', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    let finishProjectorInit: () => void = () => undefined;
    getInitMultimodalMock().mockImplementationOnce(() => new Promise((resolve) => {
      finishProjectorInit = () => resolve(true);
    }));

    let observedLoad: Promise<unknown> | undefined;
    let capturedContext: { release: jest.Mock } | null = null;
    jest.useFakeTimers();
    try {
      const loadPromise = llmEngineService.load('test/model', { forceReload: true });
      observedLoad = loadPromise.catch((error) => error);
      for (let tick = 0; tick < 50 && getInitMultimodalMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }

      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
      capturedContext = (llmEngineService as any).context as { release: jest.Mock };
      capturedContext.release.mockClear();
      expect(llmEngineService.getState().status).toBe(EngineStatus.INITIALIZING);

      await jest.advanceTimersByTimeAsync(90_000);
      await expect(observedLoad).resolves.toMatchObject({ code: 'engine_recovery_required' });
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        diagnostics: expect.objectContaining({
          contextRecoveryStatus: 'required',
          lastLifecycleEvent: 'context_operation_runtime_timeout',
        }),
      }));
      expect(capturedContext.release).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(5000);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        lastError: expect.stringMatching(/restart the app/i),
        diagnostics: expect.objectContaining({ contextRecoveryStatus: 'failed' }),
      }));
      expect(capturedContext.release).not.toHaveBeenCalled();
    } finally {
      finishProjectorInit();
      await jest.advanceTimersByTimeAsync(0);
      if (capturedContext) {
        for (let tick = 0; tick < 50 && capturedContext.release.mock.calls.length === 0; tick += 1) {
          await Promise.resolve();
        }
      }
      await observedLoad?.catch(() => undefined);
      jest.useRealTimers();
    }

    expect(capturedContext?.release).toHaveBeenCalledTimes(1);
  });

  it('recovers a hung deferred multimodal readiness operation through the runtime watchdog', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model', { forceReload: true });

    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    (llamaRn.initLlama as jest.Mock).mockClear();
    getMultimodalSupportMock().mockClear();

    let releaseSupportProbe: () => void = () => undefined;
    getMultimodalSupportMock().mockImplementationOnce(() => new Promise((resolve) => {
      releaseSupportProbe = () => resolve({ vision: true, audio: false });
    }));
    (llmEngineService as any).pendingMultimodalReadinessRefresh = {
      modelId: 'test/model',
      context: capturedContext,
      useGpu: false,
    };

    let observedRefresh: Promise<unknown> | undefined;
    jest.useFakeTimers();
    try {
      const refreshPromise = (llmEngineService as any).runPendingMultimodalReadinessRefresh();
      observedRefresh = refreshPromise.catch((error: unknown) => error);
      for (let tick = 0; tick < 20 && getMultimodalSupportMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }
      expect(getMultimodalSupportMock()).toHaveBeenCalledTimes(1);
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);

      await jest.advanceTimersByTimeAsync(90_000);
      await expect(observedRefresh).resolves.toBeUndefined();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        diagnostics: expect.objectContaining({
          contextRecoveryStatus: 'required',
          lastLifecycleEvent: 'context_operation_runtime_timeout',
        }),
      }));
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(llamaRn.initLlama).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(5000);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        lastError: expect.stringMatching(/restart the app/i),
        diagnostics: expect.objectContaining({ contextRecoveryStatus: 'failed' }),
      }));
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    } finally {
      releaseSupportProbe();
      await jest.advanceTimersByTimeAsync(0);
      for (let tick = 0; tick < 50 && capturedContext.release.mock.calls.length === 0; tick += 1) {
        await Promise.resolve();
      }
      await observedRefresh?.catch(() => undefined);
      jest.useRealTimers();
    }

    expect(capturedContext.release).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
  });

  it('retries deferred multimodal readiness after background token counting preempts it', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model', { forceReload: true });

    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();
    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();

    let releaseFirstSupport: (() => void) | undefined;
    getMultimodalSupportMock()
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseFirstSupport = () => resolve({ vision: true, audio: false });
      }))
      .mockResolvedValue({ vision: true, audio: false });
    (llmEngineService as any).pendingMultimodalReadinessRefresh = {
      modelId: 'test/model',
      context,
      useGpu: false,
    };

    const previousNodeEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';

    try {
      const refreshPromise = (llmEngineService as any).runPendingMultimodalReadinessRefresh();
      await waitForMockCall(getMultimodalSupportMock());

      const backgroundCountPromise = llmEngineService.countPromptTokens({
        messages: [{ role: 'user', content: 'Preempt passive readiness' }],
        chatBlocking: false,
      });
      await refreshPromise;

      expect(consoleWarnSpy).not.toHaveBeenCalledWith(
        '[LLMEngine] Deferred multimodal readiness refresh failed',
        expect.anything(),
      );

      releaseFirstSupport?.();
      await expect(backgroundCountPromise).resolves.toBe(0);
      await waitForMockCall(getMultimodalSupportMock(), 2);
      await waitForCondition(
        () => (registry.updateModel as jest.Mock).mock.calls.some(([model]) => (
          model?.multimodalReadiness?.status === 'ready'
        )),
        'requeued multimodal readiness refresh to persist ready state',
      );
      expect(consoleWarnSpy).not.toHaveBeenCalledWith(
        '[LLMEngine] Deferred multimodal readiness refresh failed',
        expect.anything(),
      );
    } finally {
      releaseFirstSupport?.();
      (process.env as any).NODE_ENV = previousNodeEnv;
    }
  });

  it('waits for prompt preparation to release before retrying preempted multimodal readiness', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model', { forceReload: true });

    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();
    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();

    let releaseFirstSupport: (() => void) | undefined;
    getMultimodalSupportMock()
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseFirstSupport = () => resolve({ vision: true, audio: false });
      }))
      .mockResolvedValue({ vision: true, audio: false });
    (llmEngineService as any).pendingMultimodalReadinessRefresh = {
      modelId: 'test/model',
      context,
      useGpu: false,
    };

    const previousNodeEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    let releasePromptPreparation: (() => void) | undefined;

    try {
      const refreshPromise = (llmEngineService as any).runPendingMultimodalReadinessRefresh();
      await waitForMockCall(getMultimodalSupportMock());

      releasePromptPreparation = llmEngineService.beginPromptPreparation();
      await refreshPromise;
      releaseFirstSupport?.();
      await (llmEngineService as any).waitForActiveContextOperations();
      await Promise.resolve();
      await Promise.resolve();

      expect(getMultimodalSupportMock()).toHaveBeenCalledTimes(1);
      expect(registry.updateModel).not.toHaveBeenCalled();
      expect(consoleWarnSpy).not.toHaveBeenCalledWith(
        '[LLMEngine] Deferred multimodal readiness refresh failed',
        expect.anything(),
      );

      releasePromptPreparation();
      releasePromptPreparation = undefined;
      await waitForMockCall(getMultimodalSupportMock(), 2);
      await waitForCondition(
        () => (registry.updateModel as jest.Mock).mock.calls.some(([model]) => (
          model?.multimodalReadiness?.status === 'ready'
        )),
        'multimodal readiness retry after prompt preparation release',
      );
      expect(getMultimodalSupportMock()).toHaveBeenCalledTimes(2);
    } finally {
      releaseFirstSupport?.();
      releasePromptPreparation?.();
      (process.env as any).NODE_ENV = previousNodeEnv;
    }
  });

  it('requeues delayed projector reloads when a completion starts during projector resolution', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [],
      selectedProjectorId: undefined,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ctx_shift');

    (llamaRn.initLlama as jest.Mock).mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    getInitMultimodalMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    let releaseProjectorLookup!: () => void;
    let didHoldProjectorLookup = false;
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => {
      if (!uri.includes('mmproj')) {
        return { exists: true, size: 1024 };
      }

      if (!didHoldProjectorLookup) {
        didHoldProjectorLookup = true;
        return new Promise((resolve) => {
          releaseProjectorLookup = () => resolve({ exists: true, size: 1024 });
        });
      }

      return { exists: true, size: 1024 };
    });

    (llmEngineService as any).pendingMultimodalReadinessRefresh = {
      modelId: 'test/model',
      context,
      useGpu: false,
    };

    const refreshPromise = (llmEngineService as any).runPendingMultimodalReadinessRefresh();
    await waitForCondition(
      () => didHoldProjectorLookup,
      'deferred projector resolution to start',
    );

    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    let releaseCompletion!: () => void;
    completionMock.mockImplementationOnce(() => new Promise((resolve) => {
      releaseCompletion = () => resolve({ text: 'Done' });
    }));

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello while projector resolves' }],
      params: { n_predict: 1 },
    });
    await waitForCondition(
      () => llmEngineService.hasActiveCompletion(),
      'active completion during deferred projector resolution',
    );

    releaseProjectorLookup();
    await refreshPromise;

    expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    expect(llamaRn.initLlama).not.toHaveBeenCalled();
    expect(getInitMultimodalMock()).not.toHaveBeenCalled();
    expect((llmEngineService as any).pendingMultimodalReadinessRefresh).toEqual(expect.objectContaining({
      modelId: 'test/model',
      context,
    }));

    await waitForMockCall(completionMock);
    releaseCompletion();
    await completionPromise;

    await waitForCondition(
      () => (llamaRn.initLlama as jest.Mock).mock.calls
        .some(([options]: [{ ctx_shift?: boolean }]) => options?.ctx_shift === false),
      'delayed projector reload after completion',
    );
    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(getInitMultimodalMock()).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'test-dir/models/mmproj-model.gguf',
      }),
    );
  });

  it('requeues delayed projector reloads when prompt preparation starts during projector resolution', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [],
      selectedProjectorId: undefined,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ctx_shift');

    (llamaRn.initLlama as jest.Mock).mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    getInitMultimodalMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    let releaseProjectorLookup: (() => void) | undefined;
    let didHoldProjectorLookup = false;
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => {
      if (!uri.includes('mmproj')) {
        return { exists: true, size: 1024 };
      }

      if (!didHoldProjectorLookup) {
        didHoldProjectorLookup = true;
        return new Promise((resolve) => {
          releaseProjectorLookup = () => resolve({ exists: true, size: 1024 });
        });
      }

      return { exists: true, size: 1024 };
    });

    (llmEngineService as any).pendingMultimodalReadinessRefresh = {
      modelId: 'test/model',
      context,
      useGpu: false,
    };

    let releasePromptPreparation: (() => void) | undefined;
    try {
      const refreshPromise = (llmEngineService as any).runPendingMultimodalReadinessRefresh();
      await waitForCondition(
        () => didHoldProjectorLookup,
        'deferred projector resolution to start before prompt preparation',
      );

      releasePromptPreparation = llmEngineService.beginPromptPreparation();
      releaseProjectorLookup?.();
      releaseProjectorLookup = undefined;
      await refreshPromise;

      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(llamaRn.initLlama).not.toHaveBeenCalled();
      expect(getInitMultimodalMock()).not.toHaveBeenCalled();
      expect((llmEngineService as any).pendingMultimodalReadinessRefresh).toEqual(expect.objectContaining({
        modelId: 'test/model',
        context,
      }));

      releasePromptPreparation();
      releasePromptPreparation = undefined;

      await waitForCondition(
        () => (llamaRn.initLlama as jest.Mock).mock.calls
          .some(([options]: [{ ctx_shift?: boolean }]) => options?.ctx_shift === false),
        'delayed projector reload after prompt preparation',
      );
      expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
      expect(getInitMultimodalMock()).toHaveBeenCalledWith(
        expect.objectContaining({
          path: 'test-dir/models/mmproj-model.gguf',
        }),
      );
    } finally {
      releaseProjectorLookup?.();
      releasePromptPreparation?.();
    }
  });

  it('requeues delayed projector reloads when a completion starts after reload is selected but before unload', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [],
      selectedProjectorId: undefined,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ctx_shift');

    (llamaRn.initLlama as jest.Mock).mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    getInitMultimodalMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    let releaseCompletion: (() => void) | undefined;
    completionMock.mockImplementationOnce(() => new Promise((resolve) => {
      releaseCompletion = () => resolve({ text: 'Done' });
    }));

    const completionState: { promise: Promise<unknown> | null } = { promise: null };
    let shouldReloadCallCount = 0;
    const originalShouldReload = (llmEngineService as any)
      .shouldReloadLoadedContextForMultimodalContextShift
      .bind(llmEngineService);
    const shouldReloadSpy = jest.spyOn(
      llmEngineService as any,
      'shouldReloadLoadedContextForMultimodalContextShift',
    ).mockImplementation(async (...args: unknown[]) => {
      const shouldReload = await originalShouldReload(...args);
      shouldReloadCallCount += 1;

      if (shouldReloadCallCount === 2 && shouldReload && !completionState.promise) {
        completionState.promise = llmEngineService.chatCompletion({
          messages: [{ role: 'user', content: 'Hello before background unload' }],
          params: { n_predict: 1 },
        });
        expect(llmEngineService.hasActiveCompletion()).toBe(true);
      }

      return shouldReload;
    });

    try {
      (llmEngineService as any).pendingMultimodalReadinessRefresh = {
        modelId: 'test/model',
        context,
        useGpu: false,
      };

      await (llmEngineService as any).runPendingMultimodalReadinessRefresh();

      expect(shouldReloadCallCount).toBeGreaterThanOrEqual(2);
      expect(completionState.promise).toBeTruthy();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(llamaRn.initLlama).not.toHaveBeenCalled();
      expect(getInitMultimodalMock()).not.toHaveBeenCalled();
      expect((llmEngineService as any).pendingMultimodalReadinessRefresh).toEqual(expect.objectContaining({
        modelId: 'test/model',
        context,
      }));

      await waitForMockCall(completionMock);
      releaseCompletion?.();
      await completionState.promise;

      await waitForCondition(
        () => (llamaRn.initLlama as jest.Mock).mock.calls
          .some(([options]: [{ ctx_shift?: boolean }]) => options?.ctx_shift === false),
        'delayed projector reload after completion',
      );
      expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
      expect(getInitMultimodalMock()).toHaveBeenCalledWith(
        expect.objectContaining({
          path: 'test-dir/models/mmproj-model.gguf',
        }),
      );
    } finally {
      shouldReloadSpy.mockRestore();
      releaseCompletion?.();
      await completionState.promise?.catch(() => undefined);
    }
  });

  it('drops queued multimodal readiness refreshes when unload cancels the active completion first', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);

    getInitMultimodalMock().mockClear();
    getReleaseMultimodalMock().mockClear();
    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    let releaseCompletion!: () => void;
    completionMock.mockImplementationOnce(() => new Promise((resolve) => {
      releaseCompletion = () => resolve({ text: 'Done' });
    }));

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello before unload' }],
      params: { n_predict: 1 },
    });
    await waitForMockCall(completionMock);

    await expect(llmEngineService.load('test/model')).resolves.toBeUndefined();
    expect(getMultimodalSupportMock()).not.toHaveBeenCalled();
    expect(registry.updateModel).not.toHaveBeenCalled();

    const unloadPromise = llmEngineService.unload();
    await Promise.resolve();
    releaseCompletion();
    await completionPromise;
    await unloadPromise;
    await Promise.resolve();

    expect(getMultimodalSupportMock()).not.toHaveBeenCalled();
    expect(getInitMultimodalMock()).not.toHaveBeenCalled();
    expect(registry.updateModel).not.toHaveBeenCalled();
    expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
    expect(getActiveMultimodalContext()).toBeNull();
    expect(llmEngineService.getState().status).toBe(EngineStatus.IDLE);
  });

  it('clears prompt-preparation reservations before unloading the active context', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model');

    const releasePromptPreparation = llmEngineService.beginPromptPreparation();
    let passiveAdmissionAllowed = false;
    const passiveAdmissionPromise = (llmEngineService as any).contextOperationRunner
      .waitUntilAllowed('passive_readiness')
      .then(() => {
        passiveAdmissionAllowed = true;
      });

    await Promise.resolve();
    expect(passiveAdmissionAllowed).toBe(false);

    await llmEngineService.unload();
    await passiveAdmissionPromise;
    expect(passiveAdmissionAllowed).toBe(true);
    expect(llmEngineService.getState().status).toBe(EngineStatus.IDLE);

    releasePromptPreparation();
  });

  it('defers context release when active completion does not drain during unload', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    expect(getActiveMultimodalContext()).not.toBeNull();

    getReleaseMultimodalMock().mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();

    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    let releaseCompletion: () => void = () => undefined;
    completionMock.mockImplementationOnce(() => new Promise((resolve) => {
      releaseCompletion = () => resolve({ text: 'Done' });
    }));
    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello before unload' }],
      params: { n_predict: 1 },
    }).catch((error) => error);
    await waitForMockCall(completionMock);

    let unloadPromise: Promise<void> | undefined;
    jest.useFakeTimers();
    try {
      unloadPromise = llmEngineService.unload();
      const observedUnload = unloadPromise.catch((error) => error);
      for (let tick = 0; tick < 3; tick += 1) {
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(5000);
      }

      await expect(observedUnload).resolves.toMatchObject({ code: 'engine_unloading' });
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(getActiveMultimodalContext()).toBeNull();
      expect(llmEngineService.hasActiveCompletion()).toBe(false);

      await expect(completionPromise).resolves.toMatchObject({ code: 'engine_unloading' });
    } finally {
      jest.useRealTimers();
      releaseCompletion();
      await completionPromise.catch(() => undefined);
      await unloadPromise?.catch(() => undefined);
    }

    await waitForMockCall(capturedContext.release);
    await waitForCondition(
      () => (llmEngineService as any).orphanedContextReleasePromise === null,
      'targeted context release after active completion drain',
    );
    expect(capturedContext.release).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    expect(llmEngineService.getState().status).toBe(EngineStatus.IDLE);
    expect(() => llmEngineService.assertContextRecoveryNotRequired()).not.toThrow();

    await llmEngineService.unload();
    expect(llmEngineService.getState().status).toBe(EngineStatus.IDLE);
  });

  it('cancels context operations when an active completion times out during unload', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    expect(getActiveMultimodalContext()).not.toBeNull();

    let releaseContextOperation: () => void = () => undefined;
    const contextOperationPromise = (llmEngineService as any).trackContextOperation(
      async () => new Promise<void>((resolve) => {
        releaseContextOperation = resolve;
      }),
      { chatBlocking: true },
    ).catch((error: unknown) => error);
    await waitForCondition(
      () => llmEngineService.hasActiveContextOperation(),
      'active context operation before completion',
    );

    getReleaseMultimodalMock().mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello while context op is stuck' }],
      params: { n_predict: 1 },
    }).catch((error) => error);
    await waitForCondition(
      () => llmEngineService.hasActiveCompletion(),
      'active completion waiting on context operation',
    );

    let unloadPromise: Promise<void> | undefined;
    jest.useFakeTimers();
    try {
      unloadPromise = llmEngineService.unload();
      const observedUnload = unloadPromise.catch((error) => error);
      for (let tick = 0; tick < 3; tick += 1) {
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(5000);
      }

      await expect(observedUnload).resolves.toMatchObject({ code: 'engine_unloading' });
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        activeModelId: 'test/model',
        lastError: expect.stringMatching(/restart the app/i),
        diagnostics: expect.objectContaining({ contextRecoveryStatus: 'failed' }),
      }));
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(getActiveMultimodalContext()).toBeNull();
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);

      await expect(contextOperationPromise).resolves.toMatchObject({ code: 'engine_busy' });
      await expect(completionPromise).resolves.toMatchObject({ code: 'engine_unloading' });
    } finally {
      jest.useRealTimers();
      releaseContextOperation();
      await contextOperationPromise.catch(() => undefined);
      await completionPromise.catch(() => undefined);
      await unloadPromise?.catch(() => undefined);
    }

    await waitForMockCall(capturedContext.release);
    await waitForCondition(
      () => (llmEngineService as any).orphanedContextReleasePromise === null,
      'targeted context release after composite context-operation drain',
    );
    expect(capturedContext.release).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    expect(llmEngineService.hasActiveContextOperation()).toBe(false);
    expect(llmEngineService.getState().status).toBe(EngineStatus.IDLE);
    expect(() => llmEngineService.assertContextRecoveryNotRequired()).not.toThrow();

    await llmEngineService.unload();
    expect(llmEngineService.getState().status).toBe(EngineStatus.IDLE);
  });

  it('detaches the active context when prompt preparation does not drain after stop', async () => {
    await llmEngineService.load('test/model');
    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();

    let releasePromptPreparation: () => void = () => undefined;
    getFormattedChatMock().mockImplementationOnce(() => new Promise((resolve) => {
      releasePromptPreparation = () => resolve({ prompt: 'Late formatted prompt', additional_stops: [] });
    }));

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Stop during prompt prep' }],
      params: { n_predict: 1 },
    }).catch((error) => error);

    let interruptPromise: Promise<void> | undefined;
    try {
      await waitForCondition(
        () => llmEngineService.hasActiveChatBlockingContextOperation(),
        'chat-blocking prompt preparation',
      );

      jest.useFakeTimers();
      try {
        interruptPromise = llmEngineService.interruptActiveCompletion();
        await Promise.resolve();
        jest.advanceTimersByTime(5000);
        await interruptPromise;
      } finally {
        jest.useRealTimers();
      }

      await expect(completionPromise).resolves.toMatchObject({
        code: 'engine_busy',
      });
      expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
      expect(llmEngineService.hasActiveCompletion()).toBe(false);
      // The stop settles the caller-facing promise, but the raw formatted
      // prompt owner must stay tracked until its native promise settles so
      // the detached context is never released out from under it.
      expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(true);
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        activeModelId: 'test/model',
        lastError: 'Timed out waiting for prompt preparation to stop',
      }));
      await expect(llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Second request after detach' }],
        params: { n_predict: 1 },
      })).rejects.toMatchObject({
        code: 'engine_not_ready',
      });
      expect(llmEngineService.hasActiveCompletion()).toBe(false);
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();

      releasePromptPreparation();
      releasePromptPreparation = () => undefined;
      await waitForCondition(
        () => !llmEngineService.hasActiveChatBlockingContextOperation(),
        'raw prompt preparation drain after stop',
      );
      await waitForMockCall(capturedContext.release);
      await waitForCondition(
        () => (llmEngineService as any).orphanedContextReleasePromise === null,
        'detached context release after raw owner drain',
      );

      expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
      expect(llmEngineService.hasActiveCompletion()).toBe(false);
      expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(false);
      expect(capturedContext.release).toHaveBeenCalledTimes(1);
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      releasePromptPreparation();
      releasePromptPreparation = () => undefined;
      for (let tick = 0; tick < 50 && capturedContext.release.mock.calls.length === 0; tick += 1) {
        await Promise.resolve();
      }
      await completionPromise.catch(() => undefined);
      await interruptPromise?.catch(() => undefined);
    }
  });

  it('reaches a terminal restart-required state when a stopped prompt preparation never settles', async () => {
    await llmEngineService.load('test/model');
    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();

    let releasePromptPreparation: () => void = () => undefined;
    getFormattedChatMock().mockImplementationOnce(() => new Promise((resolve) => {
      releasePromptPreparation = () => resolve({ prompt: 'Late formatted prompt', additional_stops: [] });
    }));

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Stop during prompt prep' }],
      params: { n_predict: 1 },
    }).catch((error) => error);

    let interruptPromise: Promise<void> | undefined;
    try {
      await waitForCondition(
        () => llmEngineService.hasActiveChatBlockingContextOperation(),
        'chat-blocking prompt preparation',
      );

      jest.useFakeTimers();
      try {
        interruptPromise = llmEngineService.interruptActiveCompletion();
        await Promise.resolve();
        jest.advanceTimersByTime(5000);
        await interruptPromise;
        // The bounded orphaned-release watch elapses while the raw owner is
        // still hung, so the engine must record the terminal recovery state.
        await jest.advanceTimersByTimeAsync(5000);
      } finally {
        jest.useRealTimers();
      }

      await expect(completionPromise).resolves.toMatchObject({
        code: 'engine_busy',
      });
      expect(llmEngineService.hasActiveCompletion()).toBe(false);
      expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(true);
      expect((llmEngineService as any).contextRecoveryStatus).toBe('failed');
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        lastError: expect.stringMatching(/restart the app/i),
      }));
      expect(() => llmEngineService.assertContextRecoveryNotRequired()).toThrow(
        expect.objectContaining({ code: 'engine_recovery_required' }),
      );
      await expect(llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Send after terminal recovery' }],
        params: { n_predict: 1 },
      })).rejects.toMatchObject({
        code: 'engine_recovery_required',
      });
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      releasePromptPreparation();
      releasePromptPreparation = () => undefined;
      for (let tick = 0; tick < 50; tick += 1) {
        await Promise.resolve();
      }
      await completionPromise.catch(() => undefined);
      await interruptPromise?.catch(() => undefined);
    }
  });

  it.each([
    { label: 'the same model', targetModelId: 'test/model' },
    { label: 'a different model', targetModelId: 'other/model' },
  ])('blocks loading $label until detached context cleanup completes', async ({ targetModelId }) => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();
    (registry.getModel as jest.Mock).mockImplementation((modelId: string) => ({
      id: modelId,
      localPath: modelId === 'test/model' ? 'model.gguf' : 'other-model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: false,
        canDisableThinking: true,
      },
    }));
    await llmEngineService.load('test/model');

    const oldContext = (llmEngineService as any).context as {
      release: jest.Mock;
    };
    let finishOldContextRelease!: () => void;
    let didFinishOldContextRelease = false;
    const oldContextReleaseGate = new Promise<void>((resolve) => {
      finishOldContextRelease = resolve;
    });
    oldContext.release = jest.fn(async () => {
      await oldContextReleaseGate;
      didFinishOldContextRelease = true;
    });
    (llamaRn.initLlama as jest.Mock).mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();

    let releasePromptPreparation: (() => void) | undefined;
    getFormattedChatMock().mockImplementationOnce(() => new Promise((resolve) => {
      releasePromptPreparation = () => resolve({ prompt: 'Late formatted prompt', additional_stops: [] });
    }));
    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Direct stop during prompt prep' }],
      params: { n_predict: 1 },
    }).catch((error) => error);
    await waitForCondition(
      () => llmEngineService.hasActiveChatBlockingContextOperation(),
      'chat-blocking prompt preparation before direct stop',
    );

    jest.useFakeTimers();
    try {
      const stopPromise = llmEngineService.stopCompletion();
      await Promise.resolve();
      jest.advanceTimersByTime(5000);
      await stopPromise;
    } finally {
      jest.useRealTimers();
    }

    let reloadSettled = false;
    let reloadPromise: Promise<void> | undefined;
    try {
      await expect(completionPromise).resolves.toMatchObject({ code: 'engine_busy' });
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        activeModelId: 'test/model',
        lastError: 'Timed out waiting for prompt preparation to stop',
      }));

      reloadPromise = llmEngineService.load(targetModelId).then(() => {
        reloadSettled = true;
      });
      for (let tick = 0; tick < 20; tick += 1) {
        await Promise.resolve();
      }

      expect(oldContext.release).not.toHaveBeenCalled();
      expect(reloadSettled).toBe(false);
      expect(llamaRn.initLlama).not.toHaveBeenCalled();

      releasePromptPreparation?.();
      releasePromptPreparation = undefined;
      await waitForMockCall(oldContext.release);
      expect(oldContext.release).toHaveBeenCalledTimes(1);
      expect(reloadSettled).toBe(false);
      expect(llamaRn.initLlama).not.toHaveBeenCalled();

      finishOldContextRelease();
      await reloadPromise;

      expect(didFinishOldContextRelease).toBe(true);
      expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: targetModelId,
      }));
    } finally {
      releasePromptPreparation?.();
      finishOldContextRelease();
      await completionPromise.catch(() => undefined);
      await reloadPromise?.catch(() => undefined);
    }
  });

  it('keeps model loading fail-closed when detached context release fails', async () => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();
    await llmEngineService.load('test/model');

    const service = llmEngineService as any;
    const blockedMarker = service.buildThinkingCapabilityProbeBlockedMarker();
    let persistedModel = {
      ...(registry.getModel as jest.Mock)('test/model'),
      thinkingProbeBlocked: blockedMarker,
    };
    (registry.getModel as jest.Mock).mockImplementation(() => persistedModel);
    (registry.updateModel as jest.Mock).mockImplementation((model) => {
      persistedModel = model;
    });

    const oldContext = (llmEngineService as any).context as { release: jest.Mock };
    oldContext.release = jest.fn().mockRejectedValue(new Error('native release failed'));
    (llamaRn.initLlama as jest.Mock).mockClear();

    let releasePromptPreparation: (() => void) | undefined;
    getFormattedChatMock().mockImplementationOnce(() => new Promise((resolve) => {
      releasePromptPreparation = () => resolve({ prompt: 'Late formatted prompt', additional_stops: [] });
    }));
    const completionPromise = llmEngineService.countPromptTokens({
      messages: [{ role: 'user', content: 'Stop failed cleanup' }],
    }).catch((error) => error);
    await waitForCondition(
      () => llmEngineService.hasActiveChatBlockingContextOperation(),
      'chat-blocking prompt preparation before failed cleanup',
    );

    jest.useFakeTimers();
    try {
      const stopPromise = llmEngineService.stopCompletion();
      await Promise.resolve();
      jest.advanceTimersByTime(5000);
      await stopPromise;
    } finally {
      jest.useRealTimers();
    }

    try {
      await expect(completionPromise).resolves.toMatchObject({ code: 'engine_busy' });
      expect(oldContext.release).not.toHaveBeenCalled();

      releasePromptPreparation?.();
      releasePromptPreparation = undefined;
      await waitForCondition(
        () => (llmEngineService as any).orphanedContextReleaseError != null,
        'detached context release failure',
      );
      await expect(llmEngineService.load('test/model', {
        retryBlockedCapabilityProbes: true,
      })).rejects.toMatchObject({
        code: 'engine_recovery_required',
        message: expect.stringMatching(/restart the app/i),
      });
      expect(persistedModel.thinkingProbeBlocked).toEqual(blockedMarker);
      await expect(llmEngineService.unload()).rejects.toMatchObject({
        code: 'engine_recovery_required',
        message: expect.stringMatching(/restart the app/i),
      });
      expect(oldContext.release).toHaveBeenCalledTimes(1);
      expect(llamaRn.initLlama).not.toHaveBeenCalled();
    } finally {
      releasePromptPreparation?.();
      await completionPromise.catch(() => undefined);
    }
  });

  it('fails fast with restart-required until a late raw owner drains and targeted release succeeds', async () => {
    await llmEngineService.load('test/model');
    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    (llamaRn.initLlama as jest.Mock).mockClear();

    let releasePromptPreparation: () => void = () => undefined;
    getFormattedChatMock().mockImplementationOnce(() => new Promise((resolve) => {
      releasePromptPreparation = () => resolve({ prompt: 'Late bounded prompt', additional_stops: [] });
    }));
    const promptCountPromise = llmEngineService.countPromptTokens({
      messages: [{ role: 'user', content: 'Keep raw owner pending' }],
    });
    const observedPromptCount = promptCountPromise.catch((error) => error);
    await waitForCondition(
      () => llmEngineService.hasActiveChatBlockingContextOperation(),
      'raw prompt preparation before bounded orphan wait',
    );

    let stopPromise: Promise<void> | undefined;
    let reloadPromise: Promise<void> | undefined;
    jest.useFakeTimers();
    try {
      stopPromise = llmEngineService.stopCompletion();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(5000);
      await stopPromise;
      await expect(observedPromptCount).resolves.toMatchObject({ code: 'engine_busy' });

      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();

      reloadPromise = llmEngineService.load('test/model');
      const observedReload = reloadPromise.catch((error) => error);
      for (let tick = 0; tick < 10 && jest.getTimerCount() === 0; tick += 1) {
        await Promise.resolve();
      }
      await jest.advanceTimersByTimeAsync(5000);
      await expect(observedReload).resolves.toMatchObject({
        code: 'engine_recovery_required',
        message: expect.stringMatching(/restart the app/i),
      });
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        diagnostics: expect.objectContaining({ contextRecoveryStatus: 'failed' }),
      }));
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(llamaRn.initLlama).not.toHaveBeenCalled();

      await expect(llmEngineService.unload()).rejects.toMatchObject({
        code: 'engine_recovery_required',
        message: expect.stringMatching(/restart the app/i),
      });
    } finally {
      releasePromptPreparation();
      await jest.advanceTimersByTimeAsync(0);
      for (let tick = 0; tick < 50 && capturedContext.release.mock.calls.length === 0; tick += 1) {
        await Promise.resolve();
      }
      await observedPromptCount.catch(() => undefined);
      await stopPromise?.catch(() => undefined);
      await reloadPromise?.catch(() => undefined);
      jest.useRealTimers();
    }

    expect(capturedContext.release).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    expect(() => llmEngineService.assertContextRecoveryNotRequired()).not.toThrow();
    await expect(llmEngineService.load('test/model')).resolves.toBeUndefined();
    expect(llmEngineService.getState()).toEqual(expect.objectContaining({
      status: EngineStatus.READY,
      activeModelId: 'test/model',
    }));
  });

  it('scales the background token-count ownership deadline with prompt size and media inputs', () => {
    const service = llmEngineService as any;
    const shortTimeoutMs = service.resolveBackgroundTokenCountHardTimeoutMs([
      { role: 'user', content: 'short' },
    ]);
    const imageTimeoutMs = service.resolveBackgroundTokenCountHardTimeoutMs([
      { role: 'user', content: 'short', mediaPaths: ['test-dir/chat-attachments/one.jpg'] },
    ]);
    const fourImageTimeoutMs = service.resolveBackgroundTokenCountHardTimeoutMs([{
      role: 'user',
      content: 'short',
      mediaPaths: [
        'test-dir/chat-attachments/one.jpg',
        'test-dir/chat-attachments/two.jpg',
        'test-dir/chat-attachments/three.jpg',
        'test-dir/chat-attachments/four.jpg',
      ],
    }]);
    const audioTimeoutMs = service.resolveBackgroundTokenCountHardTimeoutMs([{
      role: 'user',
      content: 'short',
      contentParts: [
        { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///document/audio.wav' } },
      ],
    }]);
    const largeTimeoutMs = service.resolveBackgroundTokenCountHardTimeoutMs([
      { role: 'user', content: 'x'.repeat(520_000) },
    ]);

    expect(shortTimeoutMs).toBeGreaterThanOrEqual(20_000);
    expect(imageTimeoutMs).toBeGreaterThan(shortTimeoutMs);
    expect(fourImageTimeoutMs).toBeGreaterThan(imageTimeoutMs);
    expect(audioTimeoutMs).toBeGreaterThan(shortTimeoutMs);
    expect(fourImageTimeoutMs).toBeLessThanOrEqual(180_000);
    expect(largeTimeoutMs).toBeGreaterThan(shortTimeoutMs);
    expect(largeTimeoutMs).toBeLessThanOrEqual(180_000);
  });

  it('soft-cancels a background token-count result before the size-aware hard ownership watchdog', async () => {
    await llmEngineService.load('test/model');
    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    (llamaRn.initLlama as jest.Mock).mockClear();

    let releaseFormattedPrompt: () => void = () => undefined;
    getFormattedChatMock().mockImplementationOnce(() => new Promise((resolve) => {
      releaseFormattedPrompt = () => resolve({ prompt: 'Late background prompt', additional_stops: [] });
    }));

    const hardTimeoutMs = (llmEngineService as any).resolveBackgroundTokenCountHardTimeoutMs([
      { role: 'user', content: 'Passive exact truncation probe' },
    ]);
    expect(hardTimeoutMs).toBeGreaterThan(15_000);

    let observedCount: Promise<unknown> | undefined;
    jest.useFakeTimers();
    try {
      const countPromise = llmEngineService.countPromptTokens({
        messages: [{ role: 'user', content: 'Passive exact truncation probe' }],
        chatBlocking: false,
      });
      observedCount = countPromise.catch((error) => error);

      for (let tick = 0; tick < 20 && getFormattedChatMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }
      expect(getFormattedChatMock()).toHaveBeenCalled();
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);

      await jest.advanceTimersByTimeAsync(10_000);
      await expect(observedCount).resolves.toMatchObject({
        code: 'engine_busy',
        message: 'The background model operation took too long; its result was discarded',
      });
      // The soft deadline only discards the background result. The same native
      // context remains READY while the raw owner is still tracked.
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
      expect(llamaRn.initLlama).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(hardTimeoutMs - 10_000);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        diagnostics: expect.objectContaining({
          contextRecoveryStatus: 'required',
          lastLifecycleEvent: 'context_operation_runtime_timeout',
        }),
      }));
      expect(capturedContext.release).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(5000);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        lastError: expect.stringMatching(/restart the app/i),
        diagnostics: expect.objectContaining({ contextRecoveryStatus: 'failed' }),
      }));
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    } finally {
      releaseFormattedPrompt();
      await jest.advanceTimersByTimeAsync(0);
      for (let tick = 0; tick < 50 && capturedContext.release.mock.calls.length === 0; tick += 1) {
        await Promise.resolve();
      }
      await observedCount?.catch(() => undefined);
      jest.useRealTimers();
    }

    expect(capturedContext.release).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
  });

  it('keeps the loaded context usable when a soft-cancelled token count drains successfully after 15 seconds', async () => {
    await llmEngineService.load('test/model');
    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();

    const messages = [{ role: 'user' as const, content: 'Slow but healthy background count' }];
    const hardTimeoutMs = (llmEngineService as any).resolveBackgroundTokenCountHardTimeoutMs(messages);
    getFormattedChatMock().mockImplementationOnce(() => new Promise((resolve) => {
      setTimeout(() => resolve({ prompt: 'Late healthy prompt', additional_stops: [] }), 15_000);
    }));

    jest.useFakeTimers();
    try {
      const observedCount = llmEngineService.countPromptTokens({
        messages,
        chatBlocking: false,
      }).catch((error) => error);

      for (let tick = 0; tick < 20 && getFormattedChatMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }
      expect(getFormattedChatMock()).toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(10_000);
      await expect(observedCount).resolves.toMatchObject({
        code: 'engine_busy',
        message: 'The background model operation took too long; its result was discarded',
      });
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);
      expect((llmEngineService as any).context).toBe(capturedContext);

      await jest.advanceTimersByTimeAsync(5000);
      for (let tick = 0; tick < 20 && llmEngineService.hasActiveContextOperation(); tick += 1) {
        await Promise.resolve();
      }
      expect(llmEngineService.hasActiveContextOperation()).toBe(false);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect((llmEngineService as any).context).toBe(capturedContext);
      expect(capturedContext.release).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(Math.max(0, hardTimeoutMs - 15_000));
      expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
      expect(capturedContext.release).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a READY multimodal context past the text-only watchdog while slow media tokenization drains', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model');
    const capturedContext = (llmEngineService as any).context as { release: jest.Mock };
    capturedContext.release.mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();

    const messages = [{
      role: 'user' as const,
      content: 'short',
      mediaPaths: [
        'test-dir/chat-attachments/one.jpg',
        'test-dir/chat-attachments/two.jpg',
        'test-dir/chat-attachments/three.jpg',
        'test-dir/chat-attachments/four.jpg',
      ],
    }];
    const textOnlyHardTimeoutMs = (llmEngineService as any).resolveBackgroundTokenCountHardTimeoutMs([
      { role: 'user', content: 'short' },
    ]);
    const mediaHardTimeoutMs = (llmEngineService as any).resolveBackgroundTokenCountHardTimeoutMs(messages);
    expect(mediaHardTimeoutMs).toBeGreaterThan(textOnlyHardTimeoutMs);

    let finishTokenization: () => void = () => undefined;
    getTokenizeMock().mockImplementationOnce(() => new Promise((resolve) => {
      finishTokenization = () => resolve({ tokens: [1] });
    }));

    let observedCount: Promise<unknown> | undefined;
    jest.useFakeTimers();
    try {
      const countPromise = llmEngineService.countPromptTokens({
        messages,
        multimodalReadiness: createReadyMultimodalReadiness(),
        expectedModelId: 'test/model',
        chatBlocking: false,
      });
      observedCount = countPromise.catch((error) => error);

      for (let tick = 0; tick < 20 && getTokenizeMock().mock.calls.length === 0; tick += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }
      expect(getTokenizeMock()).toHaveBeenCalledWith(
        'Formatted prompt',
        { media_paths: messages[0].mediaPaths },
      );

      await jest.advanceTimersByTimeAsync(10_000);
      await expect(observedCount).resolves.toMatchObject({
        code: 'engine_busy',
        message: 'The background model operation took too long; its result was discarded',
      });

      await jest.advanceTimersByTimeAsync(textOnlyHardTimeoutMs - 10_000);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);
      expect((llmEngineService as any).context).toBe(capturedContext);
      expect(capturedContext.release).not.toHaveBeenCalled();
      expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();

      finishTokenization();
      await jest.advanceTimersByTimeAsync(0);
      for (let tick = 0; tick < 20 && llmEngineService.hasActiveContextOperation(); tick += 1) {
        await Promise.resolve();
      }
      expect(llmEngineService.hasActiveContextOperation()).toBe(false);

      await jest.advanceTimersByTimeAsync(mediaHardTimeoutMs - textOnlyHardTimeoutMs);
      expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
      expect((llmEngineService as any).context).toBe(capturedContext);
      expect(capturedContext.release).not.toHaveBeenCalled();
    } finally {
      finishTokenization();
      await jest.advanceTimersByTimeAsync(0);
      await observedCount?.catch(() => undefined);
      jest.useRealTimers();
    }
  });

  it('ignores active multimodal readiness refresh results after context operation cancellation', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);

    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    const supportGate: { resolve?: () => void } = {};
    getMultimodalSupportMock().mockImplementationOnce(() => new Promise((resolve) => {
      supportGate.resolve = () => resolve({ vision: true, audio: false });
    }));

    const loadPromise = llmEngineService.load('test/model');
    try {
      await waitForMockCall(getMultimodalSupportMock());
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);

      const cancelPromise = llmEngineService.cancelActiveContextOperations({ timeoutMs: 1000 });
      supportGate.resolve?.();
      supportGate.resolve = undefined;
      await cancelPromise;
      await loadPromise.catch(() => undefined);

      expect(registry.updateModel).not.toHaveBeenCalled();
    } finally {
      supportGate.resolve?.();
      await loadPromise.catch(() => undefined);
    }
  });

  it('preempts a background thinking capability probe before starting completion', async () => {
    allowThinkingCapabilityProbe();
    await llmEngineService.load('test/model');

    (registry.updateModel as jest.Mock).mockClear();
    getFormattedChatMock().mockClear();
    let releaseProbeFormat!: () => void;
    getFormattedChatMock()
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseProbeFormat = () => resolve({
          prompt: '<think>probe</think>',
          type: 'jinja',
          thinking_start_tag: '<think>',
          thinking_end_tag: '</think>',
          additional_stops: [],
        });
      }))
      .mockResolvedValue({ prompt: 'Formatted prompt', additional_stops: [] });

    (llmEngineService as any).launchThinkingCapabilityProbe('test/model');
    await waitForMockCall(getFormattedChatMock());

    expect(llmEngineService.hasActiveContextOperation()).toBe(true);
    expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(false);

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello while probe is active' }],
      params: { n_predict: 1 },
    });
    await waitForCondition(
      () => llmEngineService.hasActiveCompletion(),
      'active completion waiting for thinking probe preemption',
    );
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();

    releaseProbeFormat();
    await completionPromise;

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledTimes(1);
    expect(registry.updateModel).not.toHaveBeenCalledWith(expect.objectContaining({
      thinkingCapability: expect.anything(),
    }));
    expect(llmEngineService.hasActiveContextOperation()).toBe(false);
  });

  it('releases a newly initialized projector when readiness refresh is canceled before support resolves', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createReadyVisionModel());

    await llmEngineService.load('test/model');
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);

    const replacementProjector: ProjectorArtifact = {
      ...downloadedProjector,
      id: 'projector-test-model-main-cancelled-mmproj-model.gguf',
      fileName: 'cancelled-mmproj-model.gguf',
      downloadUrl: 'https://huggingface.co/test/model/resolve/main/cancelled-mmproj-model.gguf',
      localPath: 'cancelled-mmproj-model.gguf',
    };
    getInitMultimodalMock().mockClear();
    getReleaseMultimodalMock().mockClear();
    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createReadyVisionModel(),
      projectorCandidates: [replacementProjector],
      selectedProjectorId: replacementProjector.id,
      multimodalReadiness: {
        ...createReadyMultimodalReadiness(),
        projectorId: replacementProjector.id,
      },
    });

    const supportGate: { resolve?: () => void } = {};
    getMultimodalSupportMock().mockImplementationOnce(() => new Promise((resolve) => {
      supportGate.resolve = () => resolve({ vision: true, audio: false });
    }));

    const loadPromise = llmEngineService.load('test/model');
    try {
      await waitForMockCall(getMultimodalSupportMock());
      expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
      expect(getActiveMultimodalContext()).toEqual(expect.objectContaining({
        modelId: 'test/model',
        projectorId: replacementProjector.id,
      }));

      const cancelPromise = llmEngineService.cancelActiveContextOperations({ timeoutMs: 1000 });
      supportGate.resolve?.();
      supportGate.resolve = undefined;
      await cancelPromise;
      await loadPromise.catch(() => undefined);

      expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(2);
      expect(getActiveMultimodalContext()).toBeNull();
      expect(registry.updateModel).not.toHaveBeenCalled();
    } finally {
      supportGate.resolve?.();
      await loadPromise.catch(() => undefined);
    }
  });

  it('clears a newly initialized projector identity when the llama context changes before init resolves', async () => {
    await llmEngineService.unload().catch(() => undefined);
    (registry.getModel as jest.Mock).mockReturnValue(createReadyVisionModel());
    getInitMultimodalMock().mockClear();
    getReleaseMultimodalMock().mockClear();
    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();

    let didResolveInit = false;
    let resolveInit: ((didInitialize: boolean) => void) | undefined;
    getInitMultimodalMock().mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      resolveInit = (didInitialize) => {
        didResolveInit = true;
        resolve(didInitialize);
      };
    }));

    const loadPromise = llmEngineService.load('test/model');
    try {
      await waitForMockCall(getInitMultimodalMock());
      expect(getActiveMultimodalContext()).toBeNull();

      (llmEngineService as any).setContext({ __testReplacementContext: true });
      resolveInit?.(true);
      await loadPromise;

      expect(getActiveMultimodalContext()).toBeNull();
      expect(getMultimodalSupportMock()).not.toHaveBeenCalled();
      expect(getReleaseMultimodalMock()).not.toHaveBeenCalled();
    } finally {
      if (!didResolveInit) {
        resolveInit?.(true);
      }
      await loadPromise.catch(() => undefined);
      await llmEngineService.unload().catch(() => undefined);
    }
  });

  it('preempts active same-model multimodal readiness refreshes and retries them after completion', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);

    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    const supportGate: { resolve?: () => void } = {};
    getMultimodalSupportMock().mockImplementationOnce(() => new Promise((resolve) => {
      supportGate.resolve = () => resolve({ vision: true, audio: false });
    }));

    const loadPromise = llmEngineService.load('test/model');
    try {
      await waitForMockCall(getMultimodalSupportMock());
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);

      const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
      completionMock.mockClear();
      const completionPromise = llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Hello while refreshing' }],
        params: { n_predict: 1 },
      });

      await Promise.resolve();
      expect(completionMock).not.toHaveBeenCalled();

      supportGate.resolve?.();
      supportGate.resolve = undefined;
      await loadPromise;
      await completionPromise;

      expect(completionMock).toHaveBeenCalledTimes(1);
      await waitForMockCall(registry.updateModel as jest.Mock);
      expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
        multimodalReadiness: expect.objectContaining({
          status: 'ready',
          projectorId: downloadedProjector.id,
        }),
      }));
    } finally {
      supportGate.resolve?.();
      await loadPromise.catch(() => undefined);
    }
  });

  it('requeues deferred same-model multimodal readiness refreshes preempted by a later completion', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);

    getMultimodalSupportMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    completionMock.mockClear();

    let releaseFirstCompletion!: () => void;
    completionMock.mockImplementationOnce(() => new Promise((resolve) => {
      releaseFirstCompletion = () => resolve({ text: 'First done' });
    }));

    const firstCompletionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'First request' }],
      params: { n_predict: 1 },
    });
    await waitForMockCall(completionMock);

    await expect(llmEngineService.load('test/model')).resolves.toBeUndefined();
    expect(getMultimodalSupportMock()).not.toHaveBeenCalled();

    const supportGate: { resolve?: () => void } = {};
    getMultimodalSupportMock().mockImplementationOnce(() => new Promise((resolve) => {
      supportGate.resolve = () => resolve({ vision: true, audio: false });
    }));

    releaseFirstCompletion();
    await firstCompletionPromise;
    await waitForMockCall(getMultimodalSupportMock());
    expect(llmEngineService.hasActiveContextOperation()).toBe(true);

    let releaseSecondCompletion: (() => void) | undefined;
    completionMock.mockImplementationOnce(() => new Promise((resolve) => {
      releaseSecondCompletion = () => resolve({ text: 'Second done' });
    }));

    const secondCompletionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Second request' }],
      params: { n_predict: 1 },
    });

    try {
      await Promise.resolve();
      expect(completionMock).toHaveBeenCalledTimes(1);

      supportGate.resolve?.();
      supportGate.resolve = undefined;
      await waitForMockCall(completionMock, 2);
      expect(registry.updateModel).not.toHaveBeenCalled();

      releaseSecondCompletion?.();
      releaseSecondCompletion = undefined;
      await secondCompletionPromise;

      await waitForMockCall(getMultimodalSupportMock(), 2);
      expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
        multimodalReadiness: expect.objectContaining({
          status: 'ready',
          projectorId: downloadedProjector.id,
        }),
      }));
    } finally {
      supportGate.resolve?.();
      releaseSecondCompletion?.();
      await secondCompletionPromise.catch(() => undefined);
    }
  });

  it('reinitializes same-id projectors when the resolved local artifact changes', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createReadyVisionModel());

    await llmEngineService.load('test/model');
    getReleaseMultimodalMock().mockClear();
    getInitMultimodalMock().mockClear();

    const replacedProjector: ProjectorArtifact = {
      ...downloadedProjector,
      localPath: 'fresh-mmproj-model.gguf',
    };
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createReadyVisionModel(),
      projectorCandidates: [replacedProjector],
      selectedProjectorId: replacedProjector.id,
      multimodalReadiness: {
        ...createReadyMultimodalReadiness(),
        projectorId: replacedProjector.id,
      },
    });

    await llmEngineService.load('test/model');

    expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
    expect((llmEngineService as any).activeMultimodalContext).toEqual(expect.objectContaining({
      modelId: 'test/model',
      projectorId: replacedProjector.id,
      projectorLocalPath: 'fresh-mmproj-model.gguf',
    }));
  });

  it('reinitializes same active projector when stable artifact metadata changes without mtime', async () => {
    const originalProjectorSha256 = 'a'.repeat(64);
    const updatedProjectorSha256 = 'b'.repeat(64);
    const originalProjector: ProjectorArtifact = {
      ...downloadedProjector,
      hfRevision: 'main',
      sha256: originalProjectorSha256,
    };
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createReadyVisionModel(),
      projectorCandidates: [originalProjector],
      selectedProjectorId: originalProjector.id,
      multimodalReadiness: {
        ...createReadyMultimodalReadiness(),
        projectorId: originalProjector.id,
      },
    });

    await llmEngineService.load('test/model');
    const originalActiveMultimodalContext = getActiveMultimodalContext();
    expect(originalActiveMultimodalContext).toEqual(expect.objectContaining({
      modelId: 'test/model',
      projectorId: originalProjector.id,
      projectorLocalPath: expect.any(String),
      projectorResolvedPath: expect.any(String),
      projectorSizeBytes: 1024,
      projectorModificationTime: null,
      projectorFallbackMarker: expect.any(String),
      projectorFileName: downloadedProjector.fileName,
      projectorDownloadUrl: originalProjector.downloadUrl,
      projectorHfRevision: 'main',
      projectorOwnerModelId: originalProjector.ownerModelId,
      projectorOwnerVariantId: null,
      projectorRepoId: originalProjector.repoId,
      projectorSha256: originalProjectorSha256,
    }));

    getReleaseMultimodalMock().mockClear();
    getInitMultimodalMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();

    const updatedProjector: ProjectorArtifact = {
      ...originalProjector,
      sha256: updatedProjectorSha256,
    };
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createReadyVisionModel(),
      projectorCandidates: [updatedProjector],
      selectedProjectorId: updatedProjector.id,
      multimodalReadiness: {
        ...createReadyMultimodalReadiness(),
        projectorId: updatedProjector.id,
      },
    });

    await llmEngineService.load('test/model');

    expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);
    expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
      multimodalReadiness: expect.objectContaining({
        status: 'ready',
        projectorId: updatedProjector.id,
      }),
    }));
    const updatedActiveMultimodalContext = getActiveMultimodalContext();
    expect(updatedActiveMultimodalContext).toEqual(expect.objectContaining({
      modelId: 'test/model',
      projectorId: updatedProjector.id,
      projectorLocalPath: expect.any(String),
      projectorResolvedPath: expect.any(String),
      projectorSizeBytes: 1024,
      projectorModificationTime: null,
      projectorFallbackMarker: expect.any(String),
      projectorFileName: downloadedProjector.fileName,
      projectorDownloadUrl: updatedProjector.downloadUrl,
      projectorHfRevision: 'main',
      projectorOwnerModelId: updatedProjector.ownerModelId,
      projectorOwnerVariantId: null,
      projectorRepoId: updatedProjector.repoId,
      projectorSha256: updatedProjectorSha256,
    }));
    expect(updatedActiveMultimodalContext?.projectorFallbackMarker)
      .not.toBe(originalActiveMultimodalContext?.projectorFallbackMarker);
  });

  it('marks multimodal runtime unavailable while native release is pending', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    const context = (llmEngineService as any).context;
    expect((llmEngineService as any).activeMultimodalContext).toEqual(expect.objectContaining({
      modelId: 'test/model',
      projectorId: downloadedProjector.id,
    }));

    let resolveRelease!: () => void;
    getReleaseMultimodalMock().mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveRelease = resolve;
    }));

    const releasePromise = (llmEngineService as any).releaseActiveMultimodalContext({
      modelId: 'test/model',
      context,
    });

    await waitForMockCall(getReleaseMultimodalMock());
    expect((llmEngineService as any).activeMultimodalContext).toBeNull();

    resolveRelease();
    await expect(releasePromise).resolves.toBe(true);
    expect((llmEngineService as any).activeMultimodalContext).toBeNull();
  });

  it('releases initialized multimodal projector state when projector file resolution fails', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createReadyVisionModel());

    await llmEngineService.load('test/model');
    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();

    getReleaseMultimodalMock().mockClear();
    getInitMultimodalMock().mockClear();
    const replacementProjector: ProjectorArtifact = {
      ...downloadedProjector,
      id: 'projector-test-model-main-replacement-mmproj-model.gguf',
      fileName: 'replacement-mmproj-model.gguf',
      downloadUrl: 'https://huggingface.co/test/model/resolve/main/replacement-mmproj-model.gguf',
      localPath: 'replacement-mmproj-model.gguf',
    };
    (llmEngineService as any).activeMultimodalContext = {
      modelId: 'test/model',
      projectorId: downloadedProjector.id,
      projectorLocalPath: downloadedProjector.localPath,
    };
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [replacementProjector],
      selectedProjectorId: replacementProjector.id,
      multimodalReadiness: {
        ...createReadyMultimodalReadiness(),
        status: 'missing_projector' as const,
      },
    });
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false, size: 0 });

    await (llmEngineService as any).initializeMultimodalReadinessForLoadedContext({
      modelId: 'test/model',
      context,
      useGpu: false,
    });

    expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
    expect(getInitMultimodalMock()).not.toHaveBeenCalled();
    expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
      multimodalReadiness: expect.objectContaining({
        status: 'failed',
        projectorId: replacementProjector.id,
      }),
    }));
  });

  it('keeps active multimodal JS state when native release fails with a live context', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');
    const context = (llmEngineService as any).context;
    const activeMultimodalContext = (llmEngineService as any).activeMultimodalContext;
    expect(context).toBeTruthy();
    expect(activeMultimodalContext).toEqual(expect.objectContaining({
      modelId: 'test/model',
      projectorId: downloadedProjector.id,
    }));

    getReleaseMultimodalMock().mockRejectedValueOnce(new Error('native release failed'));

    await expect((llmEngineService as any).releaseActiveMultimodalContext({
      modelId: 'test/model',
      context,
    })).resolves.toBe(false);

    expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
    expect((llmEngineService as any).activeMultimodalContext).toBe(activeMultimodalContext);

    await llmEngineService.unload();
  });

  it('clears active multimodal JS state without native release when no context is loaded', async () => {
    (llmEngineService as any).setContext(null);
    (llmEngineService as any).activeMultimodalContext = {
      modelId: 'test/model',
      projectorId: downloadedProjector.id,
      projectorLocalPath: downloadedProjector.localPath,
    };

    await expect((llmEngineService as any).releaseActiveMultimodalContext()).resolves.toBe(true);

    expect(getReleaseMultimodalMock()).not.toHaveBeenCalled();
    expect((llmEngineService as any).activeMultimodalContext).toBeNull();

    await llmEngineService.unload().catch(() => undefined);
  });

  it('omits projector and native error paths from multimodal release warning logs', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const projectorLocalPath = 'Projector Files/mmproj model.gguf';
    const fileUriPath = 'file:///storage/emulated/0/Download/mmproj.gguf';
    const androidDataPath = '/data/user/0/com.pocketai/files/models/mmproj.gguf';
    const projectorWithSpacedPath: ProjectorArtifact = {
      ...downloadedProjector,
      localPath: projectorLocalPath,
    };
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [projectorWithSpacedPath],
      selectedProjectorId: projectorWithSpacedPath.id,
    });
    getReleaseMultimodalMock().mockRejectedValueOnce(
      new Error(`release failed for ${fileUriPath} and ${androidDataPath}`),
    );
    (process.env as any).NODE_ENV = 'production';

    try {
      await llmEngineService.load('test/model');
      await llmEngineService.unload();
    } finally {
      (process.env as any).NODE_ENV = previousNodeEnv;
    }

    const releaseWarning = consoleWarnSpy.mock.calls.find(
      ([message]) => message === '[LLMEngine] Failed to release multimodal context',
    );
    expect(releaseWarning).toBeDefined();
    expect(releaseWarning?.[1]).toEqual(expect.objectContaining({
      modelId: 'test/model',
      projectorId: downloadedProjector.id,
      errorName: 'Error',
    }));
    expect(releaseWarning?.[1]).toEqual(expect.not.objectContaining({
      projectorLocalPath: expect.anything(),
    }));
    expect(JSON.stringify(releaseWarning?.[1])).not.toContain(projectorLocalPath);
    expect(JSON.stringify(releaseWarning?.[1])).not.toContain(fileUriPath);
    expect(JSON.stringify(releaseWarning?.[1])).not.toContain(androidDataPath);
    expect(JSON.stringify(releaseWarning?.[1])).not.toContain('file:///storage');
    expect(JSON.stringify(releaseWarning?.[1])).not.toContain('/data/user');
  });

  it('rejects image media paths when multimodal readiness is not ready', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['test-dir/chat-attachments/image.jpg'] }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'text_only',
        support: [],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
  });

  it('rejects structured audio content parts when runtime audio readiness is missing', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Transcribe this',
        contentParts: [
          { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///document/audio.wav' } },
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
      details: expect.objectContaining({
        audioInputCount: 1,
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
  });

  it('forwards structured audio content parts when runtime audio readiness is available', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedAudioModel());
    getMultimodalSupportMock().mockResolvedValue({ vision: false, audio: true });

    await llmEngineService.load('test/model');
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue(audioDecodeMemory());

    await llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Transcribe this',
        contentParts: [
          { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///document/audio.wav' } },
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['audio'],
        requestedSupport: ['audio'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual([{
          role: 'user',
          content: [
            { type: 'text', text: 'Transcribe this' },
            { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///document/audio.wav' } },
          ],
        }]);
  });


  function audioDecodeMemory() {
    return { timestampMs: 1, platform: 'android' as const, totalBytes: 8 * 1024 ** 3, availableBytes: 1024 ** 3,
      freeBytes: 1024 ** 3, usedBytes: 1024 ** 3, appUsedBytes: 128 * 1024 ** 2,
      lowMemory: false, pressureLevel: 'normal' as const, thresholdBytes: 0 };
  }
  const decoderAudioMessages: LlmChatMessage[] = [{ role: 'user', content: 'Transcribe this', contentParts: [
    { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///document/audio.wav' } },
  ] }];
  const decoderReadiness = { modelId: 'test/model', status: 'ready' as const, projectorId: downloadedProjector.id,
    support: ['audio' as const], requestedSupport: ['audio' as const], checkedAt: 1 };

  it.each(['completion', 'count'] as const)('preserves admitted audio through real engine %s formatting', async operation => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedAudioModel());
    getMultimodalSupportMock().mockResolvedValue({ vision: false, audio: true });
    await llmEngineService.load('test/model');
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue(audioDecodeMemory());
    getFormattedChatMock().mockClear(); getTokenizeMock().mockClear();
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    completion.mockClear();
    const request = { messages: decoderAudioMessages, multimodalReadiness: decoderReadiness };
    if (operation === 'completion') await llmEngineService.chatCompletion(request);
    else await llmEngineService.countPromptTokens(request);
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual([{ role: 'user', content: [
      { type: 'text', text: 'Transcribe this' }, decoderAudioMessages[0].contentParts![0],
    ] }]);
    if (operation === 'completion') expect(completion).toHaveBeenCalledTimes(1);
    else { expect(completion).not.toHaveBeenCalled(); expect(getTokenizeMock()).toHaveBeenCalled(); }
  });

  it.each([
    ['completion', 'unknown'], ['count', 'unknown'], ['completion', 'insufficient'], ['count', 'insufficient'],
    ['completion', 'oversized'], ['count', 'oversized'],
  ] as const)('rejects %s decoder admission (%s) before native formatting without a text-only fallback', async (operation, failure) => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedAudioModel());
    getMultimodalSupportMock().mockResolvedValue({ vision: false, audio: true });
    await llmEngineService.load('test/model');
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue(failure === 'unknown' ? null : {
      ...audioDecodeMemory(), freeBytes: failure === 'insufficient' ? AUDIO_DECODER_FILE_RESERVE_PER_INPUT - 1 : 1024 ** 3,
    });
    if (failure === 'oversized') (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size: MAX_CHAT_AUDIO_ATTACHMENT_BYTES + 1 });
    getFormattedChatMock().mockClear(); getTokenizeMock().mockClear();
    const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    completion.mockClear();
    const request = { messages: decoderAudioMessages, multimodalReadiness: decoderReadiness };
    await expect(operation === 'completion' ? llmEngineService.chatCompletion(request) : llmEngineService.countPromptTokens(request))
      .rejects.toMatchObject({ code: failure === 'oversized' ? 'audio_decoder_size_limit' : 'audio_decoder_memory_insufficient' });
    expect(getFormattedChatMock()).not.toHaveBeenCalled(); expect(getTokenizeMock()).not.toHaveBeenCalled();
    expect(completion).not.toHaveBeenCalled();
    expect(decoderAudioMessages[0].contentParts).toHaveLength(1);
  });

  const mockInspectOmniVideo = jest.fn();
  it.each([
    ['completion', 'audio-first'], ['completion', 'video-first'],
    ['count', 'audio-first'], ['count', 'video-first'],
  ] as const)('checks the combined decoder budget before direct %s with %s history', async (operation, order) => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(), chatModalities: ['text', 'vision', 'audio'],
    });
    getMultimodalSupportMock().mockResolvedValue({ vision: true, audio: true });
    await llmEngineService.load('test/model');
    const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    mockInspectOmniVideo.mockResolvedValue(videoClipInfo);
    jest.doMock('expo-modules-core', () => ({
      requireOptionalNativeModule: () => ({ prepareVideo: jest.fn(), inspectVideo: mockInspectOmniVideo }),
    }));
    try {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
      // Each decoder fits independently. Their retained inputs cannot fit together.
      (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
        ...audioDecodeMemory(), processAvailableBytes: AUDIO_DECODER_FILE_RESERVE_PER_INPUT,
      });
      const messages: LlmChatMessage[] = [
        decoderAudioMessages[0], { role: 'assistant', content: 'Reply' },
        { role: 'user', content: 'Describe the clip', attachments: materializeMediaDraftsForMessage({
          threadId: 'thread', messageId: 'video', drafts: [copiedVideoDraft()],
        }) },
      ];
      if (order === 'video-first') messages.reverse();
      const support = ['vision' as const, 'audio' as const];
      const request = { messages, multimodalReadiness: { ...decoderReadiness, support, requestedSupport: support } };
      const completion = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
      getFormattedChatMock().mockClear();
      getTokenizeMock().mockClear();
      completion.mockClear();
      await expect(operation === 'completion' ? llmEngineService.chatCompletion(request) : llmEngineService.countPromptTokens(request))
        .rejects.toMatchObject({ code: 'video_decoder_memory_insufficient' });
      expect(mockInspectOmniVideo).toHaveBeenCalledTimes(1);
      expect(getFormattedChatMock()).not.toHaveBeenCalled();
      expect(getTokenizeMock()).not.toHaveBeenCalled();
      expect(completion).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', originalPlatform);
      jest.dontMock('expo-modules-core');
    }
  });

  it('rejects requests with more than the supported image attachment limit before native completion', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Compare these images',
        mediaPaths: [
          'test-dir/chat-attachments/image-1.jpg',
          'test-dir/chat-attachments/image-2.jpg',
          'test-dir/chat-attachments/image-3.jpg',
          'test-dir/chat-attachments/image-4.jpg',
          'test-dir/chat-attachments/image-5.jpg',
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'chat_attachment_limit_exceeded',
      details: expect.objectContaining({
        mediaPathCount: 5,
        limit: 4,
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
    expect(llmEngineService.getState().diagnostics?.multimodal).toEqual(expect.objectContaining({
      attachmentCount: 5,
    }));
  });

  it('counts duplicate media path occurrences before de-duping native media paths for the image limit', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [
        { role: 'user', content: 'First copy', mediaPaths: ['test-dir/chat-attachments/same.jpg'] },
        { role: 'assistant', content: 'Earlier answer' },
        { role: 'user', content: 'Second copy', mediaPaths: ['test-dir/chat-attachments/same.jpg'] },
        { role: 'assistant', content: 'Second answer' },
        { role: 'user', content: 'Third copy', mediaPaths: ['test-dir/chat-attachments/same.jpg'] },
        { role: 'assistant', content: 'Third answer' },
        { role: 'user', content: 'Fourth copy', mediaPaths: ['test-dir/chat-attachments/same.jpg'] },
        { role: 'assistant', content: 'Fourth answer' },
        { role: 'user', content: 'Fifth copy', mediaPaths: ['test-dir/chat-attachments/same.jpg'] },
      ],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'chat_attachment_limit_exceeded',
      details: expect.objectContaining({
        mediaPathCount: 5,
        limit: 4,
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
  });

  it('counts duplicate media path occurrences within one message before native de-dupe', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Compare these repeated images',
        mediaPaths: [
          'test-dir/chat-attachments/same.jpg',
          'test-dir/chat-attachments/same.jpg',
          'test-dir/chat-attachments/same.jpg',
          'test-dir/chat-attachments/same.jpg',
          'test-dir/chat-attachments/same.jpg',
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'chat_attachment_limit_exceeded',
      details: expect.objectContaining({
        mediaPathCount: 5,
        limit: 4,
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
    expect(llmEngineService.getState().diagnostics?.multimodal).toEqual(expect.objectContaining({
      attachmentCount: 5,
    }));
  });

  it('counts duplicate top-level-only mediaPaths before native de-dupe for the image limit', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Compare these repeated top-level images' }],
      mediaPaths: [
        'test-dir/chat-attachments/top-level-same.jpg',
        'test-dir/chat-attachments/top-level-same.jpg',
        'test-dir/chat-attachments/top-level-same.jpg',
        'test-dir/chat-attachments/top-level-same.jpg',
        'test-dir/chat-attachments/top-level-same.jpg',
      ],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'chat_attachment_limit_exceeded',
      details: expect.objectContaining({
        mediaPathCount: 5,
        limit: 4,
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
    expect(llmEngineService.getState().diagnostics?.multimodal).toEqual(expect.objectContaining({
      attachmentCount: 5,
    }));
  });

  it('counts distinct explicit and attachment media paths together for the image limit', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Compare explicit and attached images',
        mediaPaths: [
          'test-dir/chat-attachments/explicit-1.jpg',
          'test-dir/chat-attachments/explicit-2.jpg',
          'test-dir/chat-attachments/explicit-3.jpg',
        ],
        attachments: [
          createTestImageAttachment('attachment-1', 'test-dir/chat-attachments/attachment-1.jpg'),
          createTestImageAttachment('attachment-2', 'test-dir/chat-attachments/attachment-2.jpg'),
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'chat_attachment_limit_exceeded',
      details: expect.objectContaining({
        mediaPathCount: 5,
        limit: 4,
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
    expect(llmEngineService.getState().diagnostics?.multimodal).toEqual(expect.objectContaining({
      attachmentCount: 5,
    }));
  });

  it('does not double-count mirrored explicit and attachment media paths', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Describe this mirrored image',
        mediaPaths: ['test-dir/chat-attachments/mirrored.jpg'],
        attachments: [
          createTestImageAttachment('mirrored', 'test-dir/chat-attachments/mirrored.jpg'),
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        media_paths: ['test-dir/chat-attachments/mirrored.jpg'],
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getState().diagnostics?.multimodal).toEqual(expect.objectContaining({
      attachmentCount: 1,
    }));
  });

  it('does not double-count mirrored top-level media paths for limits or diagnostics', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Compare these mirrored images',
        mediaPaths: [
          'test-dir/chat-attachments/image-1.jpg',
          'test-dir/chat-attachments/image-2.jpg',
          'test-dir/chat-attachments/image-3.jpg',
          'test-dir/chat-attachments/image-4.jpg',
        ],
      }],
      mediaPaths: [
        'test-dir/chat-attachments/image-1.jpg',
        'test-dir/chat-attachments/image-2.jpg',
        'test-dir/chat-attachments/image-3.jpg',
        'test-dir/chat-attachments/image-4.jpg',
      ],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        media_paths: [
          'test-dir/chat-attachments/image-1.jpg',
          'test-dir/chat-attachments/image-2.jpg',
          'test-dir/chat-attachments/image-3.jpg',
          'test-dir/chat-attachments/image-4.jpg',
        ],
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getState().diagnostics?.multimodal).toEqual(expect.objectContaining({
      attachmentCount: 4,
    }));
  });

  it('records raw media occurrence count in runtime-not-ready diagnostics', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model');
    (llmEngineService as any).activeMultimodalContext = null;

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Describe this repeated image',
        mediaPaths: [
          'test-dir/chat-attachments/same.jpg',
          'test-dir/chat-attachments/same.jpg',
          'test-dir/chat-attachments/same.jpg',
        ],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
      details: expect.objectContaining({
        mediaPathCount: 3,
      }),
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
    expect(llmEngineService.getState().diagnostics?.multimodal).toEqual(expect.objectContaining({
      readinessStatus: 'ready',
      attachmentCount: 3,
    }));
  });

  it('does not report ready audio-only multimodal diagnostics as vision-capable', () => {
    expect(buildMultimodalDiagnosticsSummary({
      readiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['audio'],
        requestedSupport: ['audio'],
        checkedAt: 1,
      },
      attachmentCount: 1,
      attachmentTotalBytes: 4096,
    })).toEqual(expect.objectContaining({
      visionCapability: 'unknown',
      projectorPresence: 'downloaded',
      projectorPathCategory: 'models',
      readinessStatus: 'ready',
      attachmentCount: 1,
      attachmentTotalBytes: 4096,
    }));
  });

  it('does not report partial mixed audio readiness as vision-capable', () => {
    expect(buildMultimodalDiagnosticsSummary({
      readiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['audio'],
        requestedSupport: ['vision', 'audio'],
        checkedAt: 1,
      },
      attachmentCount: 1,
      attachmentTotalBytes: 4096,
    })).toEqual(expect.objectContaining({
      visionCapability: 'unknown',
      projectorPresence: 'downloaded',
      projectorPathCategory: 'models',
      readinessStatus: 'ready',
      attachmentCount: 1,
      attachmentTotalBytes: 4096,
    }));
  });

  it('does not report unsupported audio-only readiness as vision unsupported', () => {
    expect(buildMultimodalDiagnosticsSummary({
      readiness: {
        modelId: 'test/model',
        status: 'unsupported',
        projectorId: downloadedProjector.id,
        projectorSize: downloadedProjector.size ?? undefined,
        support: [],
        requestedSupport: ['audio'],
        checkedAt: 1,
      },
      attachmentCount: 0,
    })).toEqual(expect.objectContaining({
      visionCapability: 'unknown',
      projectorPresence: 'downloaded',
      projectorPathCategory: 'models',
      projectorSize: downloadedProjector.size,
      readinessStatus: 'unsupported',
      attachmentCount: 0,
    }));

    expect(buildMultimodalDiagnosticsSummary({
      readiness: {
        modelId: 'test/model',
        status: 'unsupported',
        projectorSize: downloadedProjector.size ?? undefined,
        support: [],
        requestedSupport: ['audio'],
        checkedAt: 1,
      },
      attachmentCount: 0,
    })).toEqual(expect.objectContaining({
      visionCapability: 'unknown',
      projectorPresence: 'downloaded',
      projectorPathCategory: 'models',
      projectorSize: downloadedProjector.size,
      readinessStatus: 'unsupported',
    }));
  });

  it('keeps mixed vision and audio unsupported readiness reported as vision unsupported', () => {
    expect(buildMultimodalDiagnosticsSummary({
      readiness: {
        modelId: 'test/model',
        status: 'unsupported',
        projectorId: downloadedProjector.id,
        projectorSize: downloadedProjector.size ?? undefined,
        support: [],
        requestedSupport: ['vision', 'audio'],
        checkedAt: 1,
      },
      attachmentCount: 0,
    })).toEqual(expect.objectContaining({
      visionCapability: 'unsupported',
      projectorPresence: 'downloaded',
      projectorPathCategory: 'models',
      projectorSize: downloadedProjector.size,
      readinessStatus: 'unsupported',
    }));
  });

  it('preserves legacy unsupported diagnostics when requested support is absent', () => {
    expect(buildMultimodalDiagnosticsSummary({
      readiness: {
        modelId: 'test/model',
        status: 'unsupported',
        support: [],
        checkedAt: 1,
      },
      attachmentCount: 0,
    })).toEqual(expect.objectContaining({
      visionCapability: 'unsupported',
      projectorPresence: 'missing',
      projectorPathCategory: 'missing',
      readinessStatus: 'unsupported',
    }));
  });

  it('records sanitized multimodal diagnostics when readiness blocks image send', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model');
    const failureReason = [
      'Projector failed at file:///private/mobile/Project Files/mmproj file.gguf',
      'and C:\\Users\\tester\\Model Files\\mmproj file.gguf;',
      'then /private/mobile/Model Files/mmproj file.gguf',
      'with content://media/external/images/My Photo.jpg',
      'and ph://ABC DEF after retry',
    ].join(' ');

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Describe this',
        attachments: [{
          id: 'attachment-1',
          threadId: 'thread-1',
          messageId: 'message-1',
          localUri: 'test-dir/chat-attachments/attachment-1.jpg',
          pathCategory: 'chat_attachment',
          fileName: 'attachment-1.jpg',
          mediaType: 'image/jpeg',
          size: 4096,
          source: 'photo_library',
          createdAt: 1,
        }],
      }],
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'failed',
        projectorId: downloadedProjector.id,
        projectorSize: 24_000_000,
        support: ['vision'],
        requestedSupport: ['vision'],
        failureReason,
        checkedAt: 1,
      },
      params: { n_predict: 32 },
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
    });

    const multimodalDiagnostics = llmEngineService.getState().diagnostics?.multimodal;
    expect(multimodalDiagnostics).toEqual(expect.objectContaining({
      visionCapability: 'vision_capable',
      projectorPresence: 'failed',
      projectorPathCategory: 'models',
      projectorSize: 24_000_000,
      readinessStatus: 'failed',
      attachmentCount: 1,
      attachmentTotalBytes: 4096,
      failureReason: 'multimodal:projector_unavailable:path_redacted:retry',
    }));
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('file:///private');
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('Project Files');
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('C:\\Users\\tester');
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('Model Files');
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('/private/mobile');
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('content://media');
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('ph://ABC');
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
  });

  it('stores only coarse multimodal diagnostics when native media completion errors include prompt text', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    await llmEngineService.load('test/model');

    const privatePromptText = 'Describe Project Orchid acquisition photos';
    (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock.mockRejectedValueOnce(
      new Error(`Native completion failed while processing prompt "${privatePromptText}" at file:///private/mobile/image.jpg`),
    );

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: privatePromptText,
        mediaPaths: ['test-dir/chat-attachments/image.jpg'],
        attachments: [createTestImageAttachment('attachment-private', 'test-dir/chat-attachments/image.jpg', 8192)],
      }],
      multimodalReadiness: createReadyMultimodalReadiness(),
      params: { n_predict: 32 },
    })).rejects.toThrow('Native completion failed');

    const multimodalDiagnostics = llmEngineService.getState().diagnostics?.multimodal;
    expect(multimodalDiagnostics).toEqual(expect.objectContaining({
      readinessStatus: 'ready',
      attachmentCount: 1,
      attachmentTotalBytes: 8192,
      failureReason: 'runtime:completion_failed:path_redacted',
    }));
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain(privatePromptText);
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('file:///private/mobile/image.jpg');
    expect(JSON.stringify(multimodalDiagnostics)).not.toContain('test-dir/chat-attachments/image.jpg');
  });

  it('passes formatted media paths into prompt tokenization', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    getFormattedChatMock().mockResolvedValueOnce({
      prompt: 'Formatted prompt',
      has_media: true,
      media_paths: ['test-dir/chat-attachments/image.jpg'],
      additional_stops: [],
    });
    await llmEngineService.load('test/model');

    await llmEngineService.countPromptTokens({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['test-dir/chat-attachments/image.jpg'] }],
      multimodalReadiness: createReadyMultimodalReadiness(),
      expectedModelId: 'test/model',
    });

    expect(getTokenizeMock()).toHaveBeenCalledWith(
      'Formatted prompt',
      { media_paths: ['test-dir/chat-attachments/image.jpg'] },
    );
  });

  it('falls back to all retained message media paths for prompt tokenization', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    getFormattedChatMock().mockResolvedValueOnce({
      prompt: 'Formatted prompt',
      additional_stops: [],
    });
    await llmEngineService.load('test/model');

    await llmEngineService.countPromptTokens({
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Earlier image', mediaPaths: ['test-dir/chat-attachments/first.jpg'] },
        { role: 'assistant', content: 'Earlier answer' },
        { role: 'user', content: 'Latest image', mediaPaths: ['test-dir/chat-attachments/latest.jpg'] },
      ],
      multimodalReadiness: createReadyMultimodalReadiness(),
      expectedModelId: 'test/model',
    });

    expect(getTokenizeMock()).toHaveBeenCalledWith(
      'Formatted prompt',
      { media_paths: ['test-dir/chat-attachments/first.jpg', 'test-dir/chat-attachments/latest.jpg'] },
    );
  });

  it('strips media paths from prompt tokenization only when media fallback is explicit', async () => {
    getFormattedChatMock().mockResolvedValueOnce({
      prompt: 'Formatted prompt',
      has_media: true,
        media_paths: ['test-dir/chat-attachments/image.jpg'],
      additional_stops: [],
    });
    await llmEngineService.load('test/model');

    await llmEngineService.countPromptTokens({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['test-dir/chat-attachments/image.jpg'] }],
      allowMediaFallback: true,
    });

    expect(getFormattedChatMock()).toHaveBeenCalledWith(
      [{ role: 'user', content: 'Describe this' }],
      null,
      expect.any(Object),
    );
    expect(getTokenizeMock()).toHaveBeenCalledWith('Formatted prompt', undefined);
  });

  it('preserves text content parts when prompt tokenization strips media inputs', async () => {
    getFormattedChatMock().mockResolvedValueOnce({
      prompt: 'Formatted document prompt',
      has_media: false,
      additional_stops: [],
    });
    await llmEngineService.load('test/model');

    await llmEngineService.countPromptTokens({
      messages: [{
        role: 'user',
        content: '',
        contentParts: [
          { type: 'text', text: 'Document attachment text\n\nImportant notes' },
        ],
      }],
      allowMediaFallback: true,
    });

    expect(getFormattedChatMock()).toHaveBeenCalledWith(
      [{
        role: 'user',
        content: [
          { type: 'text', text: 'Document attachment text\n\nImportant notes' },
        ],
      }],
      null,
      expect.any(Object),
    );
    expect(getTokenizeMock()).toHaveBeenCalledWith('Formatted document prompt', undefined);
  });

  it('rejects prompt tokenization with media when multimodal readiness is not ready by default', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.countPromptTokens({
      messages: [{ role: 'user', content: 'Describe this', mediaPaths: ['test-dir/chat-attachments/image.jpg'] }],
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
    });

    expect(getFormattedChatMock()).not.toHaveBeenCalled();
    expect(getTokenizeMock()).not.toHaveBeenCalled();
  });

  it('rejects prompt tokenization when media attachments exceed the chat limit even with fallback enabled', async () => {
    await llmEngineService.load('test/model');

    await expect(llmEngineService.countPromptTokens({
      messages: [{
        role: 'user',
        content: 'Describe these',
        mediaPaths: [
          'test-dir/chat-attachments/1.jpg',
          'test-dir/chat-attachments/2.jpg',
          'test-dir/chat-attachments/3.jpg',
          'test-dir/chat-attachments/4.jpg',
          'test-dir/chat-attachments/5.jpg',
        ],
      }],
      multimodalReadiness: createReadyMultimodalReadiness(),
      expectedModelId: 'test/model',
      allowMediaFallback: true,
    })).rejects.toMatchObject({
      code: 'chat_attachment_limit_exceeded',
    });

    expect(getFormattedChatMock()).not.toHaveBeenCalled();
    expect(getTokenizeMock()).not.toHaveBeenCalled();
  });

  it('forwards template-specific additional stop tokens to llama.rn completion', async () => {
    getFormattedChatMock().mockResolvedValueOnce({
      prompt: 'Formatted prompt',
      additional_stops: ['  <|custom_stop|>  ', '</s>', 42],
    });

    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 32 },
    });

    expect(getFormattedChatMock()).toHaveBeenCalledWith(
      [{ role: 'user', content: 'Hello' }],
      null,
      expect.objectContaining({
        enable_thinking: false,
        reasoning_format: 'none',
        add_generation_prompt: true,
      }),
    );
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stop: expect.arrayContaining(['</s>', '  <|custom_stop|>  ']),
      }),
      expect.any(Function),
    );
  });

  it('logs sanitized metadata when template stop formatting fails', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    const sensitiveFormatterError = new Error(
      'formatter failed for prompt "secret prompt" at /document/private-image.jpg',
    );
    sensitiveFormatterError.name = 'hf_PRIVATE_FORMATTER_NAME_SENTINEL';
    getFormattedChatMock().mockRejectedValueOnce(sensitiveFormatterError);

    try {
      await llmEngineService.load('test/model');

      await expect(llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Hello' }],
        params: { n_predict: 32 },
      })).rejects.toBe(sensitiveFormatterError);
    } finally {
      (process.env as any).NODE_ENV = previousNodeEnv;
    }

    const formatterWarning = consoleWarnSpy.mock.calls.find(
      (call) => call[0] === '[LLMEngine] Failed to prepare chat template',
    );
    expect(formatterWarning).toEqual([
      '[LLMEngine] Failed to prepare chat template',
      {
        errorType: 'Error',
        hasMessage: true,
      },
    ]);
    expect(formatterWarning?.some((arg: unknown) => arg instanceof Error)).toBe(false);
    expect(JSON.stringify(formatterWarning)).not.toContain('secret prompt');
    expect(JSON.stringify(formatterWarning)).not.toContain('/document/private-image.jpg');
    expect(JSON.stringify(formatterWarning)).not.toContain('hf_PRIVATE_FORMATTER_NAME_SENTINEL');
  });

  it('normalizes projector lookup error names before logging', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const nameSentinel = 'PROMPT_PROJECTOR_NAME_SENTINEL';
    const pathSentinel = 'C:\\Users\\private\\projector.gguf';
    const lookupError = new Error(`Projector lookup failed at ${pathSentinel}`);
    lookupError.name = nameSentinel;
    (FileSystem.getInfoAsync as jest.Mock).mockRejectedValueOnce(lookupError);
    (process.env as any).NODE_ENV = 'development';

    try {
      await expect((llmEngineService as any).resolveLoadTimeProjectorMemoryInfo(
        createDownloadedVisionModel(),
      )).resolves.toBeNull();
    } finally {
      (process.env as any).NODE_ENV = previousNodeEnv;
    }

    const projectorWarning = consoleWarnSpy.mock.calls.find(
      (call) => call[0] === '[LLMEngine] Failed to resolve projector size for load-time memory fit',
    );
    expect(projectorWarning).toEqual([
      '[LLMEngine] Failed to resolve projector size for load-time memory fit',
      {
        modelId: 'test/model',
        projectorId: downloadedProjector.id,
        errorName: 'Error',
      },
    ]);
    expect(JSON.stringify(projectorWarning)).not.toContain(nameSentinel);
    expect(JSON.stringify(projectorWarning)).not.toContain(pathSentinel);
  });

  it('reuses cached template additional stop tokens for the same loaded context, messages, and options', async () => {
    getFormattedChatMock().mockResolvedValue({
      prompt: 'Formatted prompt',
      additional_stops: ['<|cached_stop|>'],
    });

    await llmEngineService.load('test/model', { forceReload: true });

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 32 },
    });
    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 32 },
    });

    expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stop: expect.arrayContaining(['<|cached_stop|>']),
      }),
      expect.any(Function),
    );
  });

  it('resolves template additional stops again for a different message payload', async () => {
    getFormattedChatMock()
      .mockResolvedValueOnce({
        prompt: 'Formatted prompt',
        additional_stops: ['<|first_payload_stop|>'],
      })
      .mockResolvedValueOnce({
        prompt: 'Formatted prompt',
        additional_stops: ['<|second_payload_stop|>'],
      });

    await llmEngineService.load('test/model', { forceReload: true });

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 32 },
    });
    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello again' }],
      params: { n_predict: 32 },
    });

    expect(getFormattedChatMock()).toHaveBeenCalledTimes(2);
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stop: expect.arrayContaining(['<|second_payload_stop|>']),
      }),
      expect.any(Function),
    );
  });

  it('resolves template additional stops again when same-length message text changes', async () => {
    getFormattedChatMock()
      .mockResolvedValueOnce({
        prompt: 'First formatted prompt',
        additional_stops: ['<|first_same_length_stop|>'],
      })
      .mockResolvedValueOnce({
        prompt: 'Second formatted prompt',
        additional_stops: ['<|second_same_length_stop|>'],
      });

    await llmEngineService.load('test/model', { forceReload: true });

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 32 },
    });
    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Jello' }],
      params: { n_predict: 32 },
    });

    expect(getFormattedChatMock()).toHaveBeenCalledTimes(2);
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stop: expect.arrayContaining(['<|second_same_length_stop|>']),
      }),
      expect.any(Function),
    );
  });

  it('uses template stops without global fallback for jinja templates with explicit stops', async () => {
    performanceMonitor.setEnabled(true);
    getFormattedChatMock().mockResolvedValueOnce({
      type: 'jinja',
      prompt: '<|user|>\nHello\n<|assistant|>',
      additional_stops: ['  <|jinja_stop|>  '],
    });

    await llmEngineService.load('test/model', { forceReload: true });

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 32 },
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stop: ['  <|jinja_stop|>  '],
      }),
      expect.any(Function),
    );
    const stopEvent = performanceMonitor
      .snapshot()
      .events
      .find((event) => event.name === 'llm.stopWords.resolved');
    expect(stopEvent?.meta).toEqual(expect.objectContaining({
      source: 'template',
      templateType: 'jinja',
      templateStopCount: 1,
      fallbackStopCount: 0,
      stopCount: 1,
    }));
  });

  it('invalidates cached template additional stops after unload and reload', async () => {
    getFormattedChatMock()
      .mockResolvedValueOnce({
        prompt: 'Formatted prompt',
        additional_stops: ['<|first_stop|>'],
      })
      .mockResolvedValueOnce({
        prompt: 'Formatted prompt',
        additional_stops: ['<|second_stop|>'],
      });

    await llmEngineService.load('test/model', { forceReload: true });
    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 32 },
    });

    await llmEngineService.unload();
    await llmEngineService.load('test/model', { forceReload: true });
    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello again' }],
      params: { n_predict: 32 },
    });

    expect(getFormattedChatMock()).toHaveBeenCalledTimes(2);
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stop: expect.arrayContaining(['<|second_stop|>']),
      }),
      expect.any(Function),
    );
  });

  it('blocks another completion while the first request is still resolving template stops', async () => {
    let resolveFormatted!: () => void;
    getFormattedChatMock().mockImplementationOnce(() => new Promise((resolve) => {
      resolveFormatted = () => resolve({ prompt: 'Formatted prompt', additional_stops: [] });
    }));

    await llmEngineService.load('test/model', { forceReload: true });

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 16 },
    });

    await waitForMockCall(getFormattedChatMock());
    expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);

    await expect(llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Second request' }],
      params: { n_predict: 16 },
    })).rejects.toMatchObject({ code: 'engine_busy' });

    resolveFormatted();
    await expect(completionPromise).resolves.toEqual({ text: 'Hello back' });
  });

  it('aborts completion before native generation when the context changes after formatting', async () => {
    await llmEngineService.load('test/model', { forceReload: true });

    const originalContext = (llmEngineService as any).context;
    const replacementCompletion = jest.fn().mockResolvedValue({ text: 'replacement' });
    const replacementContext = {
      ...originalContext,
      completion: replacementCompletion,
    };
    getFormattedChatMock().mockImplementationOnce(async () => {
      (llmEngineService as any).setContext(replacementContext);
      return { prompt: 'Formatted prompt', additional_stops: [] };
    });

    await expect(llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 16 },
    })).rejects.toMatchObject({ code: 'engine_not_ready' });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
    expect(replacementCompletion).not.toHaveBeenCalled();

    await llmEngineService.unload();
  });

  it('clears thinking_budget_tokens when thinking is disabled', async () => {
    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: {
        enable_thinking: true,
        reasoning_format: 'auto',
        thinking_budget_tokens: 128,
        n_predict: 32,
      },
    });

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello again' }],
      params: {
        enable_thinking: false,
        reasoning_format: 'none',
        n_predict: 32,
      },
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        enable_thinking: false,
        reasoning_format: 'none',
        thinking_budget_tokens: -1,
      }),
      expect.any(Function),
    );
  });

  it('clears thinking_budget_tokens when thinking is enabled but no budget is provided', async () => {
    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: {
        enable_thinking: true,
        reasoning_format: 'auto',
        thinking_budget_tokens: 128,
        n_predict: 32,
      },
    });

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello again' }],
      params: {
        enable_thinking: true,
        reasoning_format: 'auto',
        n_predict: 32,
      },
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        enable_thinking: true,
        reasoning_format: 'auto',
        thinking_budget_tokens: -1,
      }),
      expect.any(Function),
    );
  });

  it('persists layer limits without rolling back a newer probe or replacing another GGUF', () => {
    const original = { id: 'test/model', localPath: 'a.gguf', size: 1024, sha256: 'a'.repeat(64) } as ModelMetadata;
    const probed = bindThinkingCapability(original, { detectedAt: 3, supportsThinking: true, canDisableThinking: true });
    const current = { ...original, thinkingCapability: probed, name: 'Newer model data' };
    (registry.getModel as jest.Mock).mockReturnValue(current);
    llmEngineService.ensurePersistedCapabilitySnapshot(original);
    expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
      ...current, capabilitySnapshot: expect.anything(),
    }));
    const measured = { gguf: { totalBytes: 1024 }, metadataTrust: 'verified_local' as const, size: 1024 };
    llmEngineService.ensurePersistedCapabilitySnapshot(original, measured);
    expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
      ...current, ...measured, capabilitySnapshot: expect.anything(),
    }));
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue({ ...current, sha256: 'b'.repeat(64) });
    llmEngineService.ensurePersistedCapabilitySnapshot(original);
    expect(registry.updateModel).not.toHaveBeenCalled();
  });

  it('ignores late probe results if another GGUF replaces the file under the same model ID', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    const initial = { id: 'test/model', lifecycleStatus: LifecycleStatus.DOWNLOADED, localPath: 'model.gguf', size: 1024 };
    (registry.getModel as jest.Mock).mockReturnValue(initial);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    try {
      getFormattedChatMock().mockImplementation(async (_messages, _tools, options) => {
        await pending;
        return options?.enable_thinking
          ? { prompt: 'Prompt <think>', thinking_start_tag: '<think>', thinking_end_tag: '</think>' }
          : { prompt: 'Prompt', thinking_forced_open: false };
      });
      await llmEngineService.load(initial.id, { forceReload: true });
      await waitForMockCall(getFormattedChatMock());
      expect(llmEngineService.hasActiveContextOperation()).toBe(true);
      (registry.getModel as jest.Mock).mockReturnValue({ ...initial, localPath: 'other.gguf' });
      finish();
      await waitForCondition(() => !llmEngineService.hasActiveContextOperation(), 'late probe drain');
      expect(getFormattedChatMock()).toHaveBeenCalledTimes(2);
      expect(registry.updateModel).not.toHaveBeenCalledWith(expect.objectContaining({ thinkingCapability: expect.anything() }));
    } finally {
      finish();
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('persists thinking capability snapshot during load when probe succeeds', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    let persistedModel: any = {
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'a'.repeat(64),
      thinkingCapability: undefined,
    };
    (registry.getModel as jest.Mock).mockImplementation(() => persistedModel);
    (registry.updateModel as jest.Mock).mockImplementation((model) => {
      persistedModel = model;
    });

    try {
      getFormattedChatMock().mockImplementation(async (_messages, _tools, formattingOptions) => {
        const enableThinking = formattingOptions?.enable_thinking === true;

        return enableThinking
          ? {
            prompt: 'Formatted prompt',
            thinking_start_tag: '<|channel>thought',
            thinking_end_tag: '<channel|>',
          }
          : {
            prompt: 'Formatted prompt',
            thinking_forced_open: true,
          };
      });

      await llmEngineService.load('test/model', { forceReload: true });
      await waitForCondition(
        () => (registry.updateModel as jest.Mock).mock.calls.some(([model]) => model.thinkingCapability),
        'thinking capability probe persistence',
      );

      expect(getFormattedChatMock()).toHaveBeenCalledWith(
        expect.anything(),
        null,
        expect.objectContaining({
          jinja: true,
          enable_thinking: true,
          reasoning_format: 'auto',
        }),
      );
      expect(getFormattedChatMock()).toHaveBeenCalledWith(
        expect.anything(),
        null,
        expect.objectContaining({
          jinja: true,
          enable_thinking: false,
          reasoning_format: 'none',
        }),
      );

      expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
        id: 'test/model',
        thinkingCapability: expect.objectContaining({
          detectedAt: expect.any(Number),
          supportsThinking: true,
          canDisableThinking: false,
          thinkingStartTag: '<|channel>thought',
          thinkingEndTag: '<channel|>',
          fileIdentity: expect.any(String),
          runtimeVersion: expect.any(String),
        }),
      }));
    } finally {
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('persists thinking capability snapshot when thinking tags are only present in the formatted prompt', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    allowThinkingCapabilityProbe();

    try {
      getFormattedChatMock().mockImplementation(async (_messages, _tools, formattingOptions) => {
        const enableThinking = formattingOptions?.enable_thinking === true;

        return enableThinking
          ? {
            type: 'jinja',
            prompt: 'Formatted prompt\n<think>\nReasoning...\n</think>\nAnswer:',
          }
          : {
            type: 'jinja',
            prompt: 'Formatted prompt\nAnswer:',
          };
      });

      await llmEngineService.load('test/model', { forceReload: true });
      await waitForCondition(
        () => (registry.updateModel as jest.Mock).mock.calls.some(([model]) => model.thinkingCapability),
        'thinking capability probe persistence',
      );

      expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
        id: 'test/model',
        thinkingCapability: expect.objectContaining({
          detectedAt: expect.any(Number),
          supportsThinking: true,
          canDisableThinking: true,
          thinkingStartTag: '<think>',
          thinkingEndTag: '</think>',
        }),
      }));
    } finally {
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('waits for a tracked thinking capability probe before starting chat completion', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    allowThinkingCapabilityProbe();

    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    let resolveProbeFormat!: () => void;
    let resolveNativeCompletion!: () => void;
    let probeFormatCalls = 0;

    try {
      completionMock.mockImplementationOnce(() => new Promise((resolve) => {
        resolveNativeCompletion = () => resolve({ text: 'Hello back' });
      }));

      getFormattedChatMock().mockImplementation((_messages, _tools, formattingOptions) => {
        if (formattingOptions?.jinja === true) {
          probeFormatCalls += 1;

          if (probeFormatCalls === 1) {
            return new Promise((resolve) => {
              resolveProbeFormat = () => resolve({
                type: 'jinja',
                prompt: 'Formatted prompt <think>reasoning</think>',
                thinking_start_tag: '<think>',
                thinking_end_tag: '</think>',
              });
            });
          }

          return Promise.resolve({
            type: 'jinja',
            prompt: 'Formatted prompt',
            thinking_forced_open: false,
          });
        }

        return Promise.resolve({ prompt: 'Completion prompt', additional_stops: [] });
      });

      await llmEngineService.load('test/model', { forceReload: true });
      for (let i = 0; i < 5 && probeFormatCalls === 0; i += 1) {
        await Promise.resolve();
      }
      expect(probeFormatCalls).toBe(1);

      const completionPromise = llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Hello' }],
        params: { n_predict: 16 },
      });

      await Promise.resolve();
      expect(completionMock).not.toHaveBeenCalled();
      expect(probeFormatCalls).toBe(1);

      expect(registry.updateModel).not.toHaveBeenCalledWith(expect.objectContaining({
        thinkingCapability: expect.anything(),
      }));

      resolveProbeFormat();
      await Promise.resolve();
      await waitForMockCall(completionMock);

      resolveNativeCompletion();
      await expect(completionPromise).resolves.toEqual({ text: 'Hello back' });
      await llmEngineService.unload();
    } finally {
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('accepts a thinking capability probe that completes successfully after 10 seconds', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    let persistedModel: any = {
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      thinkingCapability: undefined,
    };
    (registry.getModel as jest.Mock).mockImplementation(() => persistedModel);
    (registry.updateModel as jest.Mock).mockImplementation((model) => {
      persistedModel = model;
    });
    getFormattedChatMock()
      .mockImplementationOnce(() => new Promise((resolve) => {
        setTimeout(() => resolve({
          type: 'jinja',
          prompt: '<think>probe</think>',
          thinking_start_tag: '<think>',
          thinking_end_tag: '</think>',
          thinking_forced_open: true,
        }), 10_000);
      }))
      .mockResolvedValueOnce({
        type: 'jinja',
        prompt: 'plain response',
        thinking_start_tag: '<think>',
        thinking_end_tag: '</think>',
        thinking_forced_open: false,
      });

    jest.useFakeTimers();
    try {
      await llmEngineService.load('test/model', { forceReload: true });
      for (let attempt = 0; attempt < 20 && getFormattedChatMock().mock.calls.length === 0; attempt += 1) {
        await jest.advanceTimersByTimeAsync(0);
      }
      expect(getFormattedChatMock()).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(10_000);
      for (let attempt = 0; attempt < 50 && persistedModel.thinkingCapability === undefined; attempt += 1) {
        await Promise.resolve();
      }

      expect(persistedModel.thinkingCapability).toEqual(expect.objectContaining({
        supportsThinking: true,
        canDisableThinking: true,
      }));
      expect(persistedModel.thinkingProbeBlocked).toBeUndefined();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));

      await jest.advanceTimersByTimeAsync(6000);
      expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
    } finally {
      jest.useRealTimers();
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('recovers a context after the automatic thinking capability probe hangs', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    let persistedModel: any = {
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'a'.repeat(64),
      thinkingCapability: undefined,
    };
    (registry.getModel as jest.Mock).mockImplementation(() => persistedModel);
    (registry.updateModel as jest.Mock).mockImplementation((model) => {
      persistedModel = model;
    });
    jest.useFakeTimers();

    let finishOldContextRelease!: () => void;
    const oldContextRelease = jest.fn(() => new Promise<void>((resolve) => {
      finishOldContextRelease = resolve;
    }));
    let finishProbeFormat!: () => void;
    const hangingProbeFormat = jest.fn(() => new Promise((resolve) => {
      finishProbeFormat = () => resolve({
        type: 'jinja',
        prompt: 'Late capability probe result',
        thinking_forced_open: false,
      });
    }));
    const recoveredFormat = jest.fn().mockResolvedValue({
      prompt: 'Recovered completion prompt',
      additional_stops: [],
    });
    const recoveredCompletion = jest.fn().mockResolvedValue({ text: 'Recovered response' });
    const createRuntimeContext = ({
      getFormattedChat,
      completion,
      release,
      gpu,
    }: {
      getFormattedChat: jest.Mock;
      completion: jest.Mock;
      release: jest.Mock;
      gpu: boolean;
    }) => ({
      getFormattedChat,
      completion,
      release,
      tokenize: getTokenizeMock(),
      initMultimodal: getInitMultimodalMock(),
      getMultimodalSupport: getMultimodalSupportMock(),
      releaseMultimodal: getReleaseMultimodalMock(),
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu,
      devices: gpu ? ['Adreno GPU'] : [],
      reasonNoGPU: gpu ? '' : 'GPU disabled',
      systemInfo: 'Android test device',
      androidLib: gpu ? 'libOpenCL.so' : null,
    });

    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      const gpu = (options?.n_gpu_layers ?? 0) > 0;
      return (llamaRn.initLlama as jest.Mock).mock.calls.length === 1
        ? createRuntimeContext({
            getFormattedChat: hangingProbeFormat,
            completion: jest.fn(),
            release: oldContextRelease,
            gpu,
          })
        : createRuntimeContext({
            getFormattedChat: recoveredFormat,
            completion: recoveredCompletion,
            release: jest.fn().mockResolvedValue(undefined),
            gpu,
          });
    });

    try {
      await llmEngineService.load('test/model', { forceReload: true });
      for (let attempt = 0; attempt < 20 && hangingProbeFormat.mock.calls.length === 0; attempt += 1) {
        await Promise.resolve();
      }
      expect(hangingProbeFormat).toHaveBeenCalledTimes(1);

      const firstCompletion = llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Recover this runtime' }],
        params: { n_predict: 16 },
      });
      const observedFirstCompletion = firstCompletion.catch((error) => error);
      for (let attempt = 0; attempt < 20 && !llmEngineService.hasActiveCompletion(); attempt += 1) {
        await Promise.resolve();
      }

      await jest.advanceTimersByTimeAsync(15_000);

      await expect(observedFirstCompletion).resolves.toMatchObject({
        // The foreground request's own bounded start barrier expires before
        // the longer probe ownership watchdog. The latter still detaches and
        // recovers the genuinely hung raw probe below.
        code: 'engine_busy',
      });
      expect(oldContextRelease).not.toHaveBeenCalled();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.ERROR,
        activeModelId: 'test/model',
        diagnostics: expect.objectContaining({
          contextRecoveryStatus: 'required',
          lastLifecycleEvent: 'thinking_capability_probe_timeout',
        }),
      }));
      expect(persistedModel.thinkingProbeBlocked).toEqual(expect.objectContaining({
        status: 'blocked',
        failedAt: expect.any(Number),
        appVersion: expect.any(String),
        runtimeVersion: expect.any(String),
        artifactSha256: 'a'.repeat(64),
      }));
      expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
      await expect(llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Retry while recovery is pending' }],
        params: { n_predict: 16 },
      })).rejects.toMatchObject({
        code: 'engine_recovery_required',
      });

      finishProbeFormat();
      for (let attempt = 0; attempt < 50 && oldContextRelease.mock.calls.length === 0; attempt += 1) {
        await Promise.resolve();
      }
      expect(oldContextRelease).toHaveBeenCalledTimes(1);
      expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);

      finishOldContextRelease();
      for (let attempt = 0; attempt < 100 && llmEngineService.getState().status !== EngineStatus.READY; attempt += 1) {
        await Promise.resolve();
      }

      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect(llmEngineService.getState().diagnostics?.contextRecoveryStatus).toBeUndefined();
      expect(llamaRn.initLlama).toHaveBeenCalledTimes(2);
      expect(recoveredFormat).not.toHaveBeenCalled();

      // Simulate a process restart: the in-memory identity map is empty again, but the
      // persisted marker must still suppress the same optional probe.
      (llmEngineService as any).thinkingCapabilityProbeBlocksByModelId.clear();
      (llmEngineService as any).launchThinkingCapabilityProbe('test/model');
      await Promise.resolve();
      expect(recoveredFormat).not.toHaveBeenCalled();

      // Explicit user Retry clears the marker and restarts the probe even when
      // the same text context is already READY.
      await llmEngineService.load('test/model', { retryBlockedCapabilityProbes: true });
      for (let attempt = 0; attempt < 50 && recoveredFormat.mock.calls.length === 0; attempt += 1) {
        await Promise.resolve();
      }
      for (let attempt = 0; attempt < 50 && llmEngineService.hasActiveContextOperation(); attempt += 1) {
        await Promise.resolve();
      }
      expect(persistedModel.thinkingProbeBlocked).toBeUndefined();
      expect(recoveredFormat).toHaveBeenCalled();
      const probeFormatCallCount = recoveredFormat.mock.calls.length;

      await expect(llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Try again after recovery' }],
        params: { n_predict: 16 },
      })).resolves.toEqual({ text: 'Recovered response' });
      expect(recoveredFormat.mock.calls.length).toBeGreaterThan(probeFormatCallCount);
      expect(recoveredCompletion).toHaveBeenCalledTimes(1);
    } finally {
      finishProbeFormat?.();
      finishOldContextRelease?.();
      if (llmEngineService.hasActiveContextOperation()) {
        const service = llmEngineService as any;
        service.contextOperationRunner.reset(new Error('thinking probe recovery test cleanup'));
        service.completionRunner.reset();
        service.setContext(null);
        service.state = {
          status: EngineStatus.IDLE,
          loadProgress: 0,
        };
      } else {
        await llmEngineService.unload().catch(() => undefined);
      }
      jest.useRealTimers();
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('loads a text context after restart without rerunning a matching blocked thinking probe', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    const service = llmEngineService as any;
    let persistedModel: any = {
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'a'.repeat(64),
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: false,
        canDisableThinking: true,
      },
    };
    (registry.getModel as jest.Mock).mockImplementation(() => persistedModel);
    (registry.updateModel as jest.Mock).mockImplementation((model) => {
      persistedModel = model;
    });

    try {
      await llmEngineService.load('test/model');
      const marker = {
        ...service.buildThinkingCapabilityProbeBlockedMarker(),
        artifactSha256: persistedModel.sha256,
      };
      await llmEngineService.unload();

      persistedModel = {
        ...persistedModel,
        lifecycleStatus: LifecycleStatus.DOWNLOADED,
        thinkingCapability: undefined,
        thinkingProbeBlocked: marker,
      };
      service.thinkingCapabilityProbeBlocksByModelId.clear();
      getFormattedChatMock().mockClear();
      (llamaRn.initLlama as jest.Mock).mockClear();

      await llmEngineService.load('test/model');
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await Promise.resolve();
      }

      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'test/model',
      }));
      expect(llamaRn.initLlama).toHaveBeenCalled();
      expect(getFormattedChatMock()).not.toHaveBeenCalled();
      expect(persistedModel.thinkingProbeBlocked).toEqual(marker);
    } finally {
      await llmEngineService.unload().catch(() => undefined);
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('invalidates persisted thinking-probe blocks when app, runtime, or GGUF identity changes', async () => {
    const service = llmEngineService as any;
    const model: any = {
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'a'.repeat(64),
      thinkingCapability: undefined,
    };
    (registry.getModel as jest.Mock).mockReturnValue(model);
    await llmEngineService.load('test/model', { forceReload: true });

    const marker = {
      ...service.buildThinkingCapabilityProbeBlockedMarker(),
      artifactSha256: model.sha256,
    };
    const matchingModel = { ...model, thinkingProbeBlocked: marker };
    expect(service.shouldSkipThinkingCapabilityProbe(matchingModel, model.id)).toBe(true);

    const originalLoadedArtifactIdentity = service.loadedArtifactIdentity;
    service.loadedArtifactIdentity = {
      ...originalLoadedArtifactIdentity,
      localPath: 'replacement-model.gguf',
      resolvedPath: '/mock/replacement-model.gguf',
      sizeBytes: (originalLoadedArtifactIdentity?.sizeBytes ?? 1024) + 1,
    };
    (registry.updateModel as jest.Mock).mockClear();

    // The matching identity was already cached in memory, but replacing the
    // GGUF under the same model id must invalidate it without a process restart.
    let shouldSkipReplacementArtifact: boolean;
    try {
      shouldSkipReplacementArtifact = service.shouldSkipThinkingCapabilityProbe(matchingModel, model.id);
    } finally {
      service.loadedArtifactIdentity = originalLoadedArtifactIdentity;
    }
    expect(shouldSkipReplacementArtifact).toBe(false);
    expect(service.thinkingCapabilityProbeBlocksByModelId.has(model.id)).toBe(false);
    expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
      id: model.id,
      thinkingProbeBlocked: undefined,
    }));

    const staleMarkers = [
      { ...marker, appVersion: 'stale-app-version' },
      { ...marker, runtimeVersion: 'stale-runtime-version' },
      { ...marker, artifactSha256: 'b'.repeat(64) },
      { ...marker, artifactPath: 'replacement-model.gguf' },
    ];
    for (const staleMarker of staleMarkers) {
      service.thinkingCapabilityProbeBlocksByModelId.clear();
      (registry.updateModel as jest.Mock).mockClear();
      const staleModel = { ...model, thinkingProbeBlocked: staleMarker };

      expect(service.shouldSkipThinkingCapabilityProbe(staleModel, model.id)).toBe(false);
      expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
        id: model.id,
        thinkingProbeBlocked: undefined,
      }));
    }
  });

  it('restores the in-memory thinking-probe block when retry rollback cannot read private storage', () => {
    const service = llmEngineService as any;
    const marker = service.buildThinkingCapabilityProbeBlockedMarker();
    service.thinkingCapabilityProbeBlocksByModelId.clear();
    (registry.getModel as jest.Mock).mockImplementation(() => {
      throw new Error('private registry unavailable');
    });

    service.restoreThinkingCapabilityProbeBlockedMarkerIfMissing('test/model', marker);

    expect(service.thinkingCapabilityProbeBlocksByModelId.get('test/model')).toEqual(marker);
  });

  it('clears stale recovery state after explicitly switching to another model', async () => {
    (registry.getModel as jest.Mock).mockImplementation((modelId: string) => ({
      id: modelId,
      localPath: modelId === 'test/model' ? 'model.gguf' : 'other-model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: false,
        canDisableThinking: true,
      },
    }));
    await llmEngineService.load('test/model', { forceReload: true });

    const service = llmEngineService as any;
    const contextAtTimeout = service.context as { release: jest.Mock };
    const generationAtTimeout = service.contextGeneration as number;
    let finishRelease!: () => void;
    contextAtTimeout.release = jest.fn(() => new Promise<void>((resolve) => {
      finishRelease = resolve;
    }));
    (llamaRn.initLlama as jest.Mock).mockClear();

    service.handleThinkingCapabilityProbeTimeout({
      modelId: 'test/model',
      context: contextAtTimeout,
      generation: generationAtTimeout,
    });

    const switchPromise = llmEngineService.load('other/model');
    try {
      await waitForMockCall(contextAtTimeout.release);
      expect(llamaRn.initLlama).not.toHaveBeenCalled();

      finishRelease();
      await switchPromise;

      expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.READY,
        activeModelId: 'other/model',
      }));
      expect(llmEngineService.getState().diagnostics?.contextRecoveryStatus).toBeUndefined();
      await expect(llmEngineService.chatCompletion({
        messages: [{ role: 'user', content: 'Use the explicitly selected model' }],
        params: { n_predict: 16 },
      })).resolves.toEqual({ text: 'Hello back' });
    } finally {
      finishRelease?.();
      await switchPromise.catch(() => undefined);
    }
  });

  it('lets an unload triggered by the recovery-required state supersede automatic reload', async () => {
    await llmEngineService.load('test/model', { forceReload: true });
    const service = llmEngineService as any;
    const contextAtTimeout = service.context as { release: jest.Mock };
    const generationAtTimeout = service.contextGeneration as number;
    let finishRelease!: () => void;
    contextAtTimeout.release = jest.fn(() => new Promise<void>((resolve) => {
      finishRelease = resolve;
    }));
    (llamaRn.initLlama as jest.Mock).mockClear();

    let unloadPromise: Promise<void> | null = null;
    const unsubscribe = llmEngineService.subscribe((state) => {
      if (state.diagnostics?.contextRecoveryStatus === 'required' && !unloadPromise) {
        unloadPromise = llmEngineService.unload();
      }
    });

    try {
      service.handleThinkingCapabilityProbeTimeout({
        modelId: 'test/model',
        context: contextAtTimeout,
        generation: generationAtTimeout,
      });

      await waitForMockCall(contextAtTimeout.release);
      expect(unloadPromise).not.toBeNull();
      expect(contextAtTimeout.release).toHaveBeenCalledTimes(1);
      expect(llamaRn.initLlama).not.toHaveBeenCalled();

      finishRelease();
      await unloadPromise;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await Promise.resolve();
      }

      expect(llamaRn.initLlama).not.toHaveBeenCalled();
      expect(llmEngineService.getState()).toEqual(expect.objectContaining({
        status: EngineStatus.IDLE,
        activeModelId: undefined,
      }));
      expect(llmEngineService.getState().diagnostics?.contextRecoveryStatus).toBeUndefined();
    } finally {
      unsubscribe();
      finishRelease?.();
      const pendingUnload = unloadPromise as Promise<void> | null;
      await pendingUnload?.catch(() => undefined);
    }
  });

  it('waits for an uncancellable background probe boundary before foreground prompt counting', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    allowThinkingCapabilityProbe();

    const tokenizeMock = (llamaRn as unknown as { __tokenizeMock: jest.Mock }).__tokenizeMock;
    let resolveProbeFormat!: () => void;
    let probeFormatCalls = 0;

    try {
      tokenizeMock.mockResolvedValueOnce({ tokens: [1, 2, 3, 4] });
      getFormattedChatMock().mockImplementation((_messages, _tools, formattingOptions) => {
        if (formattingOptions?.jinja === true) {
          probeFormatCalls += 1;

          if (probeFormatCalls === 1) {
            return new Promise((resolve) => {
              resolveProbeFormat = () => resolve({
                type: 'jinja',
                prompt: 'Formatted prompt <think>reasoning</think>',
                thinking_start_tag: '<think>',
                thinking_end_tag: '</think>',
              });
            });
          }

          return Promise.resolve({
            type: 'jinja',
            prompt: 'Formatted prompt',
            thinking_forced_open: false,
          });
        }

        return Promise.resolve({ prompt: 'Count prompt', additional_stops: [] });
      });

      await llmEngineService.load('test/model', { forceReload: true });
      for (let i = 0; i < 5 && probeFormatCalls === 0; i += 1) {
        await Promise.resolve();
      }
      expect(probeFormatCalls).toBe(1);

      const countPromise = llmEngineService.countPromptTokens({
        messages: [{ role: 'user', content: 'Hello' }],
      });

      await Promise.resolve();
      expect(tokenizeMock).not.toHaveBeenCalled();
      expect(probeFormatCalls).toBe(1);

      expect(registry.updateModel).not.toHaveBeenCalledWith(expect.objectContaining({
        thinkingCapability: expect.anything(),
      }));

      resolveProbeFormat();
      await expect(countPromise).resolves.toBe(4);
      expect(tokenizeMock).toHaveBeenCalled();
      expect(probeFormatCalls).toBe(1);
      expect(registry.updateModel).not.toHaveBeenCalledWith(expect.objectContaining({
        thinkingCapability: expect.anything(),
      }));
      await llmEngineService.unload();
    } finally {
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('lets background prompt token counts preempt passive thinking probes', async () => {
    const previousEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = 'development';
    allowThinkingCapabilityProbe();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const tokenizeMock = (llamaRn as unknown as { __tokenizeMock: jest.Mock }).__tokenizeMock;
    let resolveProbeFormat!: () => void;
    let probeFormatCalls = 0;

    try {
      tokenizeMock.mockResolvedValueOnce({ tokens: [1, 2, 3] });
      getFormattedChatMock().mockImplementation((_messages, _tools, formattingOptions) => {
        if (formattingOptions?.jinja === true) {
          probeFormatCalls += 1;

          if (probeFormatCalls === 1) {
            return new Promise((resolve) => {
              resolveProbeFormat = () => resolve({
                type: 'jinja',
                prompt: 'Formatted prompt <think>reasoning</think>',
                thinking_start_tag: '<think>',
                thinking_end_tag: '</think>',
              });
            });
          }

          return Promise.resolve({
            type: 'jinja',
            prompt: 'Formatted prompt',
            thinking_forced_open: false,
          });
        }

        return Promise.resolve({ prompt: 'Passive count prompt', additional_stops: [] });
      });

      await llmEngineService.load('test/model', { forceReload: true });
      for (let i = 0; i < 5 && probeFormatCalls === 0; i += 1) {
        await Promise.resolve();
      }
      expect(probeFormatCalls).toBe(1);

      const countPromise = llmEngineService.countPromptTokens({
        messages: [{ role: 'user', content: 'Hello' }],
        chatBlocking: false,
      });

      await Promise.resolve();
      expect(tokenizeMock).not.toHaveBeenCalled();

      resolveProbeFormat();
      await expect(countPromise).resolves.toBe(3);
      expect(probeFormatCalls).toBe(1);
      expect(registry.updateModel).not.toHaveBeenCalledWith(expect.objectContaining({
        thinkingCapability: expect.anything(),
      }));
      expect(warnSpy).not.toHaveBeenCalledWith(
        '[LLMEngine] Failed to persist chat template thinking capability',
        expect.anything(),
      );
      await llmEngineService.unload();
    } finally {
      warnSpy.mockRestore();
      (process.env as any).NODE_ENV = previousEnv;
    }
  });

  it('blocks prompt token counting while a completion is in flight', async () => {
    await llmEngineService.load('test/model');

    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    let releaseCompletion!: () => void;
    completionMock.mockImplementationOnce(() => new Promise((resolve) => {
      releaseCompletion = () => resolve({ text: 'Done' });
    }));

    const completionPromise = llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      params: { n_predict: 1 },
    });

    await waitForMockCall(completionMock);

    await expect(
      llmEngineService.countPromptTokens({ messages: [{ role: 'user', content: 'Hello' }] }),
    ).rejects.toMatchObject({ code: 'engine_busy' });

    releaseCompletion();
    await completionPromise;
  });

  it('passes frozen thread params through to completion even when they differ from defaults', async () => {
    await llmEngineService.load('test/model');

    await llmEngineService.chatCompletion({
      messages: [
        { role: 'system', content: 'Frozen system prompt.' },
        { role: 'user', content: 'Use thread snapshot params.' },
        { role: 'assistant', content: 'Prior answer.' },
      ],
      params: {
        temperature: 1.1,
        top_p: 0.55,
        n_predict: 333,
      },
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: expect.any(String),
        temperature: 1.1,
        top_p: 0.55,
        n_predict: 333,
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls.at(-1)?.[0]).toEqual([
          { role: 'system', content: 'Frozen system prompt.' },
          { role: 'user', content: 'Use thread snapshot params.' },
          { role: 'assistant', content: 'Prior answer.' },
        ]);
  });

  it('retries strict alternation failures with normalized chat history', async () => {
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    getFormattedChatMock().mockResolvedValue({
      type: 'llama-chat',
      prompt: '[INST] <<SYS>>\nBe concise.\n<</SYS>>\n\nHello [/INST]',
      additional_stops: [],
    });
    completionMock
      .mockRejectedValueOnce(new Error('Conversation roles must alternate user/assistant'))
      .mockResolvedValueOnce({ text: 'Recovered reply' });

    await llmEngineService.load('test/model', { forceReload: true });

    await expect(llmEngineService.chatCompletion({
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'system', content: 'Conversation summary:\nEarlier context.' },
        { role: 'assistant', content: 'Leading assistant draft.' },
        { role: 'user', content: 'First user question.' },
        { role: 'assistant', content: 'First assistant reply.' },
        { role: 'assistant', content: 'Extra assistant details.' },
        { role: 'user', content: 'Latest user question.' },
      ],
      params: {
        temperature: 0.25,
        n_predict: 64,
      },
    })).resolves.toEqual({ text: 'Recovered reply' });

    expect(completionMock).toHaveBeenCalledTimes(2);
    expect(completionMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        prompt: expect.any(String),
        temperature: 0.25,
        n_predict: 64,
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls[1]?.[0]).toEqual([
          {
            role: 'user',
            content: '<<SYS>>\nBe concise.\n\nConversation summary:\nEarlier context.\n<</SYS>>\n\nFirst user question.',
          },
          {
            role: 'assistant',
            content: 'First assistant reply.\n\nExtra assistant details.',
          },
          {
            role: 'user',
            content: 'Latest user question.',
          },
        ]);
  });

  it('retries strict alternation without Llama system wrappers for non-Llama templates', async () => {
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    getFormattedChatMock().mockResolvedValue({
      type: 'jinja',
      prompt: '<|system|>\nBe concise. Literal <<SYS>> marker <</SYS>>.\n<|user|>\nHello',
      additional_stops: [],
    });
    completionMock
      .mockRejectedValueOnce(new Error('Conversation roles must alternate user/assistant'))
      .mockResolvedValueOnce({ text: 'Recovered reply' });

    await llmEngineService.load('test/model', { forceReload: true });

    await expect(llmEngineService.chatCompletion({
      messages: [
        { role: 'system', content: 'Be concise. Literal <<SYS>> marker <</SYS>>.' },
        { role: 'assistant', content: 'Leading assistant draft.' },
        { role: 'user', content: 'First user question.' },
        { role: 'assistant', content: 'First assistant reply.' },
        { role: 'assistant', content: 'Extra assistant details.' },
      ],
      params: {
        temperature: 0.25,
        n_predict: 64,
      },
    })).resolves.toEqual({ text: 'Recovered reply' });

    expect(completionMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls[1]?.[0]).toEqual([
          {
            role: 'user',
            content: 'Be concise. Literal <<SYS>> marker <</SYS>>.\n\nFirst user question.',
          },
          {
            role: 'assistant',
            content: 'First assistant reply.\n\nExtra assistant details.',
          },
        ]);
  });

  it('preserves document text content parts when retrying strict alternation normalization', async () => {
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    getFormattedChatMock().mockResolvedValue({
      type: 'jinja',
      prompt: '<|user|>\nHello',
      additional_stops: [],
    });
    completionMock
      .mockRejectedValueOnce(new Error('Conversation roles must alternate user/assistant'))
      .mockResolvedValueOnce({ text: 'Recovered reply' });

    await llmEngineService.load('test/model', { forceReload: true });

    await expect(llmEngineService.chatCompletion({
      messages: [
        { role: 'user', content: 'Previous question.' },
        {
          role: 'user',
          content: '',
          contentParts: [
            { type: 'text', text: 'Document attachment text\n\nImportant notes' },
          ],
        },
      ],
      params: { n_predict: 64 },
    })).resolves.toEqual({ text: 'Recovered reply' });

    expect(completionMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls[1]?.[0]).toEqual([
          expect.objectContaining({
            role: 'user',
            content: expect.arrayContaining([
              { type: 'text', text: 'Previous question.\n\n' },
              { type: 'text', text: 'Document attachment text\n\nImportant notes' },
            ]),
          }),
        ]);
  });

  it('falls back to Llama system wrapping for legacy formatted payloads without type metadata', async () => {
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    getFormattedChatMock().mockResolvedValue({
      prompt: '[INST] <<SYS>>\nBe concise.\n<</SYS>>\n\nHello [/INST]',
      additional_stops: [],
    });
    completionMock
      .mockRejectedValueOnce(new Error('Conversation roles must alternate user/assistant'))
      .mockResolvedValueOnce({ text: 'Recovered reply' });

    await llmEngineService.load('test/model', { forceReload: true });

    await expect(llmEngineService.chatCompletion({
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'First user question.' },
      ],
      params: { n_predict: 64 },
    })).resolves.toEqual({ text: 'Recovered reply' });

    expect(completionMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        prompt: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(getFormattedChatMock().mock.calls[1]?.[0]).toEqual([
          {
            role: 'user',
            content: '<<SYS>>\nBe concise.\n<</SYS>>\n\nFirst user question.',
          },
        ]);
  });

  it('loads the model with saved context and gpu preferences', async () => {
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        n_ctx: 4096,
        n_gpu_layers: 12,
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getContextSize()).toBe(4096);
    expect(llmEngineService.getLoadedGpuLayers()).toBe(12);
  });

  it('marks completion telemetry as unsupported when the selected model has no MTP configuration', async () => {
    await llmEngineService.load('test/model', { forceReload: true });
    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(llmEngineService.getLastCompletionTelemetry()?.mtp).toEqual(expect.objectContaining({
      supported: false,
      requested: false,
      attempted: false,
      fallbackUsed: false,
      draftTokens: 0,
      draftTokensAccepted: 0,
    }));
  });

  it('keeps the MTP resident delta when Android PSS has not changed', async () => {
    await llmEngineService.unload();
    jest.clearAllMocks();
    const before = { timestampMs: 100, platform: 'android', totalBytes: 8_000_000_000, availableBytes: 6_000_000_000,
      freeBytes: 4_000_000_000, usedBytes: 2_000_000_000, appUsedBytes: 450_000_000, appPssBytes: 450_000_000,
      appResidentBytes: 500_000_000, pressureLevel: 'normal', lowMemory: false, thresholdBytes: 0 };
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedGemmaMtpModel());
    (getFreshMemorySnapshot as jest.Mock)
      .mockResolvedValueOnce(before)
      .mockResolvedValue({ ...before, timestampMs: 900, appResidentBytes: 1_600_000_000 });
    await llmEngineService.load('test/model', { forceReload: true });
    expect(llmEngineService.getState().diagnostics?.speculativeDecoding?.memory).toMatchObject({
      modelInitResidentDeltaBytes: 1_100_000_000,
      modelInitPssDeltaBytes: 0,
    });
    expect(getFreshMemorySnapshot).toHaveBeenCalledWith(0, { afterInFlight: true });
  });

  it.each([
    ['implicit defaults', {}, 2048],
    ['explicit f16', { specDraftCacheTypeK: 'f16' }, 2048],
    ['reduced context', { specDraftCacheTypeV: 'f16' }, 8192],
  ] as const)('estimates the same active draft across restores with %s, excluding its reserve', async (_, params, contextSize) => {
    (registry.getModel as jest.Mock).mockReturnValue({ ...createDownloadedGemmaMtpModel(), maxContextTokens: 2048 });
    const ggufMetadata = {
      'general.architecture': 'llama',
      'general.type': 'model',
      'llama.block_count': 4,
      'llama.attention.head_count': 4,
      'llama.embedding_length': 128,
    };
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValue(ggufMetadata);
    await llmEngineService.load('test/model', {
      forceReload: true,
      loadParamsOverride: {
        backendPolicy: 'cpu', contextSize, kvCacheType: 'f16', ...params,
      },
    });
    expect(llamaRn.initLlama).toHaveBeenCalledWith(expect.objectContaining({
      model_draft: 'test-dir/models/gemma-mtp-draft.gguf',
      n_ctx: 2048,
      spec_draft_cache_type_k: 'f16',
      spec_draft_cache_type_v: 'f16',
    }), expect.any(Function));
    // The fixture uses the same file size and attention dimensions for both contexts.
    const profile = {
      modelSizeBytes: 1024, metadataTrust: 'verified_local' as const, ggufMetadata,
      runtimeParams: { contextTokens: 2048, gpuLayers: 0, cacheTypeK: 'f16', cacheTypeV: 'f16' },
    };
    const draft = estimateLoadedProfileBytes(profile);
    const expected = estimateLoadedProfileBytes({ ...profile, multimodalSizeBytes: draft });
    const usage = () => llmEngineService.getActiveModelUsage('test/model');
    const before = usage();
    await llmEngineService.runWithAuxiliaryContext({
      modelId: 'test/auxiliary', isCurrent: () => true,
      initParams: { model: '/mock/auxiliary.gguf', embedding: true, n_ctx: 512, n_gpu_layers: 0 },
    }, async () => { expect(usage()).toBeNull(); });
    expect(usage()?.estimatedRamBytes).toBe(expected);
    expect(before?.estimatedRamBytes).toBe(expected);
  });

  it('keeps the base model available when metadata for a default draft cannot be read', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedGemmaMtpModel());
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockImplementation(async (path: string) => {
      if (path.endsWith('gemma-mtp-draft.gguf')) throw new Error('Unreadable draft');
      return { 'general.architecture': 'llama' };
    });
    await llmEngineService.load('test/model', { forceReload: true });
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('model_draft');
    expect(llmEngineService.getState().diagnostics?.speculativeDecoding).toEqual(expect.objectContaining({
      active: false, fallbackReason: 'draft_artifact_unavailable',
    }));
    expect(llmEngineService.getActiveModelUsage('test/model')?.estimatedRamBytes).toBeGreaterThan(0);
  });

  it('loads a Gemma MTP companion as model_draft and enables text speculative decoding', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedGemmaMtpModel());

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        model_draft: 'test-dir/models/gemma-mtp-draft.gguf',
        speculative: { type: 'draft-mtp', n_max: 3 },
        spec_draft_n_gpu_layers: expect.any(Number),
        spec_draft_cache_type_k: 'f16',
        spec_draft_cache_type_v: 'f16',
      }),
      expect.any(Function),
    );
    const initOptions = (llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0];
    expect(initOptions.spec_draft_n_gpu_layers).toBe(initOptions.n_gpu_layers);

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        speculative: { type: 'draft-mtp', n_max: 3 },
      }),
      expect.any(Function),
    );
  });

  it.each([
    ['CPU policy', { contextSize: 2048, backendPolicy: 'cpu', gpuLayers: null }, 0],
    ['reduced GPU profile', { contextSize: 2048, backendPolicy: 'gpu', gpuLayers: 4 }, 4],
    ['draft limit', { contextSize: 2048, backendPolicy: 'gpu', gpuLayers: 4, specDraftNGpuLayers: 2 }, 2],
    ['CPU draft', { contextSize: 2048, backendPolicy: 'gpu', gpuLayers: 4, specDraftNGpuLayers: 0 }, 0],
  ] as const)('pins Gemma MTP draft layers to the %s target profile', async (_label, loadParams, expectedLayers) => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedGemmaMtpModel());
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce(loadParams);

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        n_gpu_layers: loadParams.gpuLayers ?? 0,
        spec_draft_n_gpu_layers: expectedLayers,
        spec_draft_cache_type_k: 'f16',
        spec_draft_cache_type_v: 'f16',
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getEffectiveLoadParameters()?.specDraftNGpuLayers).toBe(expectedLayers);
  });

  it('reloads an active base-only context when its Gemma MTP draft becomes installed', async () => {
    const installedModel = createDownloadedGemmaMtpModel();
    const unavailableDraftModel = {
      ...installedModel,
      artifacts: installedModel.artifacts.map((artifact) => ({
        ...artifact,
        localPath: undefined,
        installState: 'remote' as const,
      })),
    };
    let currentModel: typeof unavailableDraftModel | typeof installedModel = unavailableDraftModel;
    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);

    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0]).not.toHaveProperty('speculative');

    currentModel = installedModel;
    (llamaRn.initLlama as jest.Mock).mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    llmEngineService.requestActiveMultimodalReadinessRefresh('test/model');
    await waitForMockCall(llamaRn.initLlama as jest.Mock);

    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({
      model_draft: 'test-dir/models/gemma-mtp-draft.gguf',
      speculative: { type: 'draft-mtp', n_max: 3 },
    }));
  });

  it('falls back to a loadable base model when the optional Gemma draft exceeds the safe memory budget', async () => {
    const totalMemoryBytes = 8_000_000_000;
    const baseSizeBytes = 2_000_000_000;
    const draftSizeBytes = 5_000_000_000;
    const model = {
      ...createDownloadedGemmaMtpModel(),
      size: baseSizeBytes,
      metadataTrust: 'verified_local' as const,
      downloadIntegrity: {
        kind: 'size' as const,
        sizeBytes: baseSizeBytes,
        checkedAt: 1,
      },
      memoryFitDecision: 'likely_oom' as const,
      memoryFitConfidence: 'high' as const,
      fitsInRam: false,
      artifacts: createDownloadedGemmaMtpModel().artifacts.map((artifact) => ({
        ...artifact,
        sizeBytes: draftSizeBytes,
      })),
    };
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: totalMemoryBytes,
      availableBytes: 5_800_000_000,
      freeBytes: 5_500_000_000,
      usedBytes: 2_200_000_000,
      appUsedBytes: 300_000_000,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 250_000_000,
    });
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => ({
      exists: true,
      size: uri.includes('gemma-mtp-draft') ? draftSizeBytes : baseSizeBytes,
    }));
    (registry.getModel as jest.Mock).mockReturnValue(model);

    await expect(llmEngineService.load('test/model', { forceReload: true })).resolves.toBeUndefined();

    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('speculative');
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('model_draft');
    expect((llmEngineService as any).speculativeDecodingFallbackReason).toBe('memory_budget');
    expect(llmEngineService.getState().diagnostics?.speculativeDecoding).toEqual(expect.objectContaining({
      enabled: true,
      active: false,
      fallbackReason: 'memory_budget',
      draftModelBytes: draftSizeBytes,
    }));
    expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
  });

  it('recalculates RAM without the draft and keeps MTP out of native work when its preference is off', async () => {
    const baseSizeBytes = 2_000_000_000;
    const draftSizeBytes = 5_000_000_000;
    const model = createDownloadedGemmaMtpModel();
    (registry.getModel as jest.Mock).mockReturnValue({
      ...model,
      size: baseSizeBytes,
      metadataTrust: 'verified_local',
      downloadIntegrity: {
        kind: 'size',
        sizeBytes: baseSizeBytes,
        checkedAt: 1,
      },
      fitsInRam: false,
      memoryFitDecision: 'likely_oom',
      memoryFitConfidence: 'high',
      artifacts: model.artifacts.map((artifact) => ({
        ...artifact,
        sizeBytes: draftSizeBytes,
      })),
    });
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({
      exists: true,
      size: baseSizeBytes,
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 2048,
      gpuLayers: null,
      kvCacheType: 'auto',
      mtpEnabled: false,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const initOptions = (llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0];
    expect(initOptions).not.toHaveProperty('speculative');
    expect(initOptions).not.toHaveProperty('model_draft');
    expect(llmEngineService.getState().diagnostics?.speculativeDecoding).toEqual(expect.objectContaining({
      configured: true,
      enabled: false,
      active: false,
    }));
    expect(llmEngineService.getState().diagnostics?.speculativeDecoding?.draftModelBytes)
      .toBeUndefined();

    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
    });
    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock)
      .toHaveBeenLastCalledWith(expect.not.objectContaining({ speculative: expect.anything() }), expect.any(Function));
    expect(llmEngineService.getLastCompletionTelemetry()?.mtp).toEqual(expect.objectContaining({
      supported: true,
      requested: false,
      attempted: false,
      draftTokens: 0,
      draftTokensAccepted: 0,
    }));
  });

  it('publishes native MTP counters, acceptance, speed, and TTFT after completion', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedEmbeddedMtpModel());
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    completionMock.mockImplementationOnce(async (_params, onToken) => {
      onToken({ token: 'Hello' });
      return {
        text: 'Hello',
        tokens_predicted: 100,
        tokens_evaluated: 20,
        draft_tokens: 40,
        draft_tokens_accepted: 18,
        timings: {
          predicted_per_second: 6.5,
          prompt_per_second: 14.25,
        },
      };
    });

    await llmEngineService.load('test/model', { forceReload: true });
    await llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(llmEngineService.getLastCompletionTelemetry()).toEqual({
      tokensPredicted: 100,
      tokensEvaluated: 20,
      predictedPerSecond: 6.5,
      promptPerSecond: 14.25,
      timeToFirstTokenMs: expect.any(Number),
      mtp: {
        supported: true,
        requested: true,
        attempted: true,
        fallbackUsed: false,
        draftTokens: 40,
        draftTokensAccepted: 18,
        acceptanceRate: 0.45,
        fallbackReason: undefined,
      },
    });
    expect(llmEngineService.getState().diagnostics?.speculativeDecoding?.lastCompletion)
      .toEqual(llmEngineService.getLastCompletionTelemetry());
  });

  it('enables embedded MTP without passing a separate draft model', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedEmbeddedMtpModel());

    await llmEngineService.load('test/model', { forceReload: true });

    const initOptions = (llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0];
    expect(initOptions).toEqual(expect.objectContaining({
      speculative: { type: 'draft-mtp', n_max: 3 },
    }));
    expect(initOptions).not.toHaveProperty('model_draft');
  });

  it('falls back to a normal context when MTP initialization fails', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedEmbeddedMtpModel());
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options) => {
      if (options?.speculative) {
        throw new Error('MTP init failed');
      }
      return baseInitImplementation?.(options);
    });

    await expect(llmEngineService.load('test/model', { forceReload: true })).resolves.toBeUndefined();

    expect(llamaRn.initLlama).toHaveBeenCalledTimes(2);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).toEqual(expect.objectContaining({
      speculative: { type: 'draft-mtp', n_max: 3 },
    }));
    expect((llamaRn.initLlama as jest.Mock).mock.calls[1][0]).not.toHaveProperty('speculative');
    expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
  });

  it('persists an MTP-only OOM bound without duplicating or poisoning the base profile', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedEmbeddedMtpModel());
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 2048,
      backendPolicy: 'gpu',
      gpuLayers: 4,
      kvCacheType: 'f16',
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    const persistCalibrationFailureSpy = jest.spyOn(
      llmEngineService as any,
      'persistCalibrationFailure',
    );
    try {
      (llamaRn.initLlama as jest.Mock).mockImplementation(async (options) => {
        if (options?.speculative) {
          throw new Error('GPU OOM while initializing MTP');
        }
        return baseInitImplementation?.(options);
      });

      await llmEngineService.load('test/model', { forceReload: true });
      expect(llamaRn.initLlama).toHaveBeenCalledTimes(2);
      expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).toHaveProperty('speculative');
      expect((llamaRn.initLlama as jest.Mock).mock.calls[1][0]).not.toHaveProperty('speculative');

      await llmEngineService.unload();
      (llamaRn.initLlama as jest.Mock).mockClear();
      await llmEngineService.load('test/model', { forceReload: true });

      expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
      expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('speculative');
      expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).toEqual(expect.objectContaining({
        n_gpu_layers: 4,
      }));
      expect(persistCalibrationFailureSpy).not.toHaveBeenCalled();
      expect(llmEngineService.getState().diagnostics?.backendInitAttempts).toEqual(expect.arrayContaining([
        expect.objectContaining({
          nGpuLayers: 4,
          speculativeEnabled: true,
          outcome: 'skipped',
          failureCategory: 'known_oom_upper_bound',
        }),
        expect.objectContaining({
          nGpuLayers: 4,
          speculativeEnabled: false,
          profileSource: 'speculative_fallback',
          outcome: 'success',
        }),
      ]));
    } finally {
      persistCalibrationFailureSpy.mockRestore();
    }
  });

  it('persists an exact CPU MTP OOM marker and skips only speculative init after reload', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedEmbeddedMtpModel());
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 2048,
      backendPolicy: 'cpu',
      gpuLayers: 0,
      kvCacheType: 'f16',
      mtpEnabled: true,
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options) => {
      if (options?.speculative) {
        throw new Error('GPU OOM while initializing CPU MTP');
      }
      return baseInitImplementation?.(options);
    });

    await llmEngineService.load('test/model', { forceReload: true });
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(2);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).toEqual(expect.objectContaining({
      n_gpu_layers: 0,
      speculative: { type: 'draft-mtp', n_max: 3 },
    }));
    expect((llamaRn.initLlama as jest.Mock).mock.calls[1][0]).not.toHaveProperty('speculative');

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).toEqual(expect.objectContaining({
      n_gpu_layers: 0,
    }));
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('speculative');
    expect(llmEngineService.getState().diagnostics?.backendInitAttempts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        candidate: 'cpu',
        nGpuLayers: 0,
        speculativeEnabled: true,
        outcome: 'skipped',
        failureCategory: 'known_oom_upper_bound',
      }),
      expect.objectContaining({
        candidate: 'cpu',
        nGpuLayers: 0,
        speculativeEnabled: false,
        profileSource: 'speculative_fallback',
        outcome: 'success',
      }),
    ]));
  });

  it('invalidates an MTP OOM bound when a null-mtime draft gets a fresh artifact marker', async () => {
    let currentModel = {
      ...createDownloadedGemmaMtpModel(),
      artifacts: createDownloadedGemmaMtpModel().artifacts.map((artifact) => ({
        ...artifact,
        updatedAt: 100,
      })),
    };
    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 2048,
      backendPolicy: 'gpu',
      gpuLayers: 4,
      kvCacheType: 'f16',
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options) => {
      if (options?.speculative) {
        throw new Error('GPU OOM while initializing draft MTP');
      }
      return baseInitImplementation?.(options);
    });

    await llmEngineService.load('test/model', { forceReload: true });
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(2);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    currentModel = {
      ...currentModel,
      artifacts: currentModel.artifacts.map((artifact) => ({
        ...artifact,
        updatedAt: 200,
      })),
    };
    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledTimes(2);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).toHaveProperty('speculative');
    expect((llamaRn.initLlama as jest.Mock).mock.calls[1][0]).not.toHaveProperty('speculative');
  });

  it('emits complete sanitized model init telemetry for one MTP fallback', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedEmbeddedMtpModel());
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 2048,
      backendPolicy: 'cpu',
      gpuLayers: 0,
      kvCacheType: 'f16',
      nBatch: 64,
      nUbatch: 32,
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options) => {
      if (options?.speculative) {
        throw new Error('MTP init failed at C:\\Users\\tester\\Models\\private-model.gguf');
      }
      return baseInitImplementation?.(options);
    });

    performanceMonitor.setEnabled(true);
    let attemptEvents: ReturnType<typeof performanceMonitor.snapshot>['events'] = [];
    let totalEvents: ReturnType<typeof performanceMonitor.snapshot>['events'] = [];
    try {
      await llmEngineService.load('test/model', { forceReload: true });
      const traceSnapshot = performanceMonitor.snapshot();
      attemptEvents = traceSnapshot.events
        .filter((event) => event.name === 'model.init.attempt');
      totalEvents = traceSnapshot.events
        .filter((event) => event.name === 'model.init.total');
    } finally {
      performanceMonitor.setEnabled(false);
    }

    expect(llamaRn.initLlama).toHaveBeenCalledTimes(2);
    expect(totalEvents).toEqual([
      expect.objectContaining({
        type: 'span',
        durationMs: expect.any(Number),
        meta: {
          modelId: 'test/model',
          outcome: 'success',
        },
      }),
    ]);
    expect(attemptEvents).toHaveLength(2);
    expect(attemptEvents[0]).toEqual(expect.objectContaining({
      type: 'span',
      durationMs: expect.any(Number),
      meta: expect.objectContaining({
        modelId: 'test/model',
        backendMode: 'cpu',
        gpuLayers: 0,
        deviceCount: 0,
        contextSize: 2048,
        batch: 64,
        ubatch: 32,
        kvCacheTypeK: 'f16',
        kvCacheTypeV: 'f16',
        speculativeEnabled: true,
        profileSource: 'requested',
        stateCacheBudgetMb: 0,
        stateCacheMaxCheckpoints: 8,
        stateCacheEnabled: false,
        stateCacheEligibility: 'ineligible',
        stateCachePolicyReason: 'architecture_ineligible',
        stateCachePolicyVersion: 2,
        promptStateCacheBytes: 0,
        stateCacheArchitecture: 'llama',
        probableOom: false,
        outcome: 'error',
        failureCategory: 'native_error',
        durationMs: expect.any(Number),
      }),
    }));
    expect(attemptEvents[1]).toEqual(expect.objectContaining({
      type: 'span',
      durationMs: expect.any(Number),
      meta: expect.objectContaining({
        speculativeEnabled: false,
        profileSource: 'speculative_fallback',
        probableOom: false,
        outcome: 'success',
        durationMs: expect.any(Number),
      }),
    }));
    expect(JSON.stringify(attemptEvents)).not.toContain('C:\\Users\\tester');
    expect(JSON.stringify(attemptEvents)).not.toContain('private-model.gguf');

    expect(llmEngineService.getState().diagnostics?.backendInitAttempts).toEqual([
      expect.objectContaining({
        candidate: 'cpu',
        speculativeEnabled: true,
        profileSource: 'requested',
        stateCacheBudgetMb: 0,
        stateCacheMaxCheckpoints: 8,
        stateCacheEnabled: false,
        stateCachePolicyReason: 'architecture_ineligible',
        outcome: 'error',
        failureCategory: 'native_error',
      }),
      expect.objectContaining({
        candidate: 'cpu',
        speculativeEnabled: false,
        profileSource: 'speculative_fallback',
        outcome: 'success',
      }),
    ]);
  });

  it('counts an effective duplicate as both a skipped and duplicate model init profile', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([]);
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'live-sha',
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      backendPolicy: 'auto',
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    writeAutotuneResult({
      createdAtMs: Date.now(),
      modelId: 'test/model',
      contextSize: 4096,
      kvCacheType: 'f16',
      modelFileSizeBytes: 1024,
      modelSha256: 'live-sha',
      backendDiscoveryKnown: true,
      bestStable: {
        backendMode: 'cpu',
        nGpuLayers: 0,
      },
      candidates: [
        {
          profile: { backendMode: 'cpu', nGpuLayers: 0 },
          success: true,
          tokensPerSec: 10,
          actualBackendMode: 'cpu',
          actualGpuAccelerated: false,
        },
      ],
    });
    (llamaRn.initLlama as jest.Mock).mockRejectedValue(new Error('CPU init failed'));

    performanceMonitor.setEnabled(true);
    try {
      const thrown = await llmEngineService.load('test/model', { forceReload: true })
        .catch((error) => error);

      expect(thrown).toEqual(expect.objectContaining({ code: 'model_load_failed' }));
      expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
      expect(performanceMonitor.snapshot().counters).toEqual(expect.objectContaining({
        'model.init.profileSkipped': 1,
        'model.init.profileDuplicate': 1,
      }));
    } finally {
      performanceMonitor.setEnabled(false);
    }
  });

  it('retries a pre-stream MTP completion once with speculative decoding disabled', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedEmbeddedMtpModel());
    await llmEngineService.load('test/model', { forceReload: true });
    const completionMock = (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock;
    completionMock
      .mockRejectedValueOnce(new Error('MTP completion failed'))
      .mockResolvedValueOnce({ text: 'Recovered without MTP' });

    await expect(llmEngineService.chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
    })).resolves.toEqual({ text: 'Recovered without MTP' });

    expect(completionMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ speculative: { type: 'draft-mtp', n_max: 3 } }),
      expect.any(Function),
    );
    expect(completionMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ speculative: false }),
      expect.any(Function),
    );
    expect(llmEngineService.getLastCompletionTelemetry()?.mtp).toEqual(expect.objectContaining({
      requested: true,
      attempted: true,
      fallbackUsed: true,
      fallbackReason: 'completion_failed',
    }));
  });

  it('keeps llama.rn context shifting at the default for text-only model loads', async () => {
    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ctx_shift');
  });

  it('keeps llama.rn context shifting at the default for vision-capable text-only loads without a ready projector', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [],
      selectedProjectorId: undefined,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ctx_shift');
  });

  it('disables llama.rn context shifting when a vision projector is resolvable at load time', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        ctx_shift: false,
      }),
      expect.any(Function),
    );
  });

  it('caps multimodal projector image tokens while setting safe batch params', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        n_batch: 512,
        n_ubatch: 512,
        ctx_shift: false,
      }),
      expect.any(Function),
    );
    expect(getInitMultimodalMock()).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'test-dir/models/mmproj-model.gguf',
        image_max_tokens: 512,
      }),
    );
    expect(getInitMultimodalMock().mock.calls[0][0]).not.toHaveProperty('image_min_tokens');
  });

  it('raises unsafe custom micro-batch settings to match the multimodal decode batch size', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 2048,
      gpuLayers: null,
      kvCacheType: 'auto',
      nBatch: 128,
      nUbatch: 64,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        n_batch: 128,
        n_ubatch: 128,
        ctx_shift: false,
      }),
      expect.any(Function),
    );
    expect(getInitMultimodalMock()).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'test-dir/models/mmproj-model.gguf',
        image_max_tokens: 512,
      }),
    );
    expect(getInitMultimodalMock().mock.calls[0][0]).not.toHaveProperty('image_min_tokens');
  });

  it('keeps low-memory multimodal batch profiles safe for non-causal image decode', () => {
    expect((llmEngineService as any).resolveMultimodalSafeBatchParams({
      configuredBatchParams: { nBatch: 256, nUbatch: 128 },
      hasLoadTimeMmproj: true,
      contextTokens: 4096,
    })).toEqual({ nBatch: 256, nUbatch: 256 });
  });

  it('blocks image completion before native media decode when the active multimodal batch profile is unsafe', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model', { forceReload: true });
    (llmEngineService as any).initNBatch = 256;
    (llmEngineService as any).initNUbatch = 128;

    await expect(llmEngineService.chatCompletion({
      messages: [{
        role: 'user',
        content: 'Describe this',
        mediaPaths: ['test-dir/chat-attachments/image.jpg'],
      }],
      multimodalReadiness: createReadyMultimodalReadiness(),
      params: { n_predict: 16 },
    })).rejects.toMatchObject({
      code: 'multimodal_not_ready',
    });

    expect((llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock).not.toHaveBeenCalled();
    const unsupportedReadinessUpdate = (registry.updateModel as jest.Mock).mock.calls
      .map(([model]) => model)
      .find((model: { multimodalReadiness?: { status?: string } }) => model.multimodalReadiness?.status === 'unsupported');
    expect(unsupportedReadinessUpdate?.multimodalReadiness).toEqual(expect.objectContaining({
      status: 'unsupported',
      projectorId: downloadedProjector.id,
      requestedSupport: ['vision'],
    }));
  });

  it('disables llama.rn context shifting for resolvable vision projectors with unknown size', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [{
        ...downloadedProjector,
        size: null,
      }],
    });
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => (
      uri.includes('mmproj')
        ? { exists: true }
        : { exists: true, size: 1024 }
    ));

    await expect((llmEngineService as any).resolveLoadTimeProjectorMemoryInfo(
      registry.getModel('test/model'),
    )).resolves.toEqual(expect.objectContaining({
      projectorId: downloadedProjector.id,
      sizeBytes: null,
      memoryFitSizeBytes: UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES,
    }));

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        ctx_shift: false,
      }),
      expect.any(Function),
    );
    expect(getInitMultimodalMock()).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'test-dir/models/mmproj-model.gguf',
      }),
    );
    const readinessUpdate = (registry.updateModel as jest.Mock).mock.calls
      .map(([model]) => model)
      .find((model: { multimodalReadiness?: { status?: string } }) => model.multimodalReadiness?.status === 'ready');
    expect(readinessUpdate?.multimodalReadiness).toEqual(expect.not.objectContaining({
      projectorSize: expect.anything(),
    }));
  });

  it('initializes multimodal readiness for audio-only models', async () => {
    getMultimodalSupportMock().mockResolvedValue({ vision: false, audio: true });
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedAudioModel());

    await llmEngineService.load('test/model', { forceReload: true });

    expect(getInitMultimodalMock()).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'test-dir/models/mmproj-model.gguf',
      }),
    );
    const readinessUpdate = (registry.updateModel as jest.Mock).mock.calls
      .map(([model]) => model)
      .find((model: { multimodalReadiness?: { status?: string } }) => model.multimodalReadiness?.status === 'ready');
    expect(readinessUpdate?.multimodalReadiness).toEqual(expect.objectContaining({
      status: 'ready',
      projectorId: downloadedProjector.id,
      support: ['audio'],
      requestedSupport: ['audio'],
    }));
  });

  it('does not initialize multimodal runtime for an active text-only variant', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      activeVariantId: 'text-variant',
      resolvedFileName: 'model.gguf',
      variants: [{
        variantId: 'text-variant',
        fileName: 'model.gguf',
        quantizationLabel: 'Q4_K_M',
        size: 1,
        chatModalities: ['text'],
      }],
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(getInitMultimodalMock()).not.toHaveBeenCalled();
    expect(getMultimodalSupportMock()).not.toHaveBeenCalled();
  });

  it('rechecks active projector readiness when requested modalities expand beyond a legacy cache', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model', { forceReload: true });
    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();

    getMultimodalSupportMock().mockClear();
    getMultimodalSupportMock().mockResolvedValue({ vision: true, audio: true });
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      chatModalities: ['text', 'vision', 'audio'],
      multimodalReadiness: createReadyMultimodalReadiness(),
    });

    await (llmEngineService as any).initializeMultimodalReadinessForLoadedContext({
      modelId: 'test/model',
      context,
      useGpu: false,
    });

    expect(getMultimodalSupportMock()).toHaveBeenCalledTimes(1);
    const readinessUpdate = (registry.updateModel as jest.Mock).mock.calls
      .map(([model]) => model)
      .find((model: { multimodalReadiness?: { support?: string[] } }) => (
        model.multimodalReadiness?.support?.includes('audio')
      ));
    expect(readinessUpdate?.multimodalReadiness).toEqual(expect.objectContaining({
      status: 'ready',
      support: ['vision', 'audio'],
      requestedSupport: ['vision', 'audio'],
    }));
  });

  it('rechecks active projector readiness when requested modalities contract from stale mixed readiness', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model', { forceReload: true });
    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();

    getMultimodalSupportMock().mockClear();
    getMultimodalSupportMock().mockResolvedValue({ vision: false, audio: true });
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedAudioModel(),
      multimodalReadiness: {
        modelId: 'test/model',
        status: 'ready',
        projectorId: downloadedProjector.id,
        support: ['vision', 'audio'],
        requestedSupport: ['vision', 'audio'],
        checkedAt: 1,
      },
    });

    await (llmEngineService as any).initializeMultimodalReadinessForLoadedContext({
      modelId: 'test/model',
      context,
      useGpu: false,
    });

    expect(getMultimodalSupportMock()).toHaveBeenCalledTimes(1);
    const readinessUpdate = (registry.updateModel as jest.Mock).mock.calls
      .map(([model]) => model)
      .find((model: { multimodalReadiness?: { requestedSupport?: string[] } }) => (
        model.multimodalReadiness?.requestedSupport?.length === 1
      ));
    expect(readinessUpdate?.multimodalReadiness).toEqual(expect.objectContaining({
      status: 'ready',
      support: ['audio'],
      requestedSupport: ['audio'],
    }));
  });

  it('reuses partial active projector readiness after all requested modalities were checked', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model', { forceReload: true });
    const context = (llmEngineService as any).context;
    expect(context).toBeTruthy();

    getMultimodalSupportMock().mockClear();
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      chatModalities: ['text', 'vision', 'audio'],
      multimodalReadiness: {
        ...createReadyMultimodalReadiness(),
        requestedSupport: ['vision', 'audio'],
      },
    });

    await (llmEngineService as any).initializeMultimodalReadinessForLoadedContext({
      modelId: 'test/model',
      context,
      useGpu: false,
    });

    expect(getMultimodalSupportMock()).not.toHaveBeenCalled();
  });

  it('reuses raw projector SHA verification within a single load and readiness operation', async () => {
    const sha256 = 'a'.repeat(64);
    const modelSizeBytes = 1_000_000_000;
    const projectorSizeBytes = 24_000_000;

    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [{
        ...downloadedProjector,
        sha256,
      }],
    });
    (RNFS.hash as jest.Mock).mockResolvedValue(sha256);
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => ({
      exists: true,
      size: uri.includes('mmproj') ? projectorSizeBytes : modelSizeBytes,
    }));

    await llmEngineService.load('test/model', { forceReload: true, allowUnsafeMemoryLoad: true });

    expect(RNFS.hash).toHaveBeenCalledTimes(1);
    expect(getInitMultimodalMock()).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'test-dir/models/mmproj-model.gguf',
      }),
    );
  });

  it('reloads a same-model context with context shifting disabled when a projector becomes resolvable later', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [],
      selectedProjectorId: undefined,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const textOnlyContext = (llmEngineService as any).context;
    expect(textOnlyContext).toBeTruthy();
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ctx_shift');
    expect(getInitMultimodalMock()).not.toHaveBeenCalled();

    (llamaRn.initLlama as jest.Mock).mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    getInitMultimodalMock().mockClear();
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model');

    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect((llmEngineService as any).context).not.toBe(textOnlyContext);
    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        ctx_shift: false,
      }),
      expect.any(Function),
    );
    expect(getInitMultimodalMock()).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'test-dir/models/mmproj-model.gguf',
      }),
    );
  });

  it('reloads a same-model projector context back to default context shifting when the projector is unavailable', async () => {
    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());

    await llmEngineService.load('test/model', { forceReload: true });

    const multimodalContext = (llmEngineService as any).context;
    expect(multimodalContext).toBeTruthy();
    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        ctx_shift: false,
      }),
      expect.any(Function),
    );
    expect(getInitMultimodalMock()).toHaveBeenCalledTimes(1);

    (llamaRn.initLlama as jest.Mock).mockClear();
    (llamaRn.releaseAllLlama as jest.Mock).mockClear();
    getInitMultimodalMock().mockClear();
    getReleaseMultimodalMock().mockClear();
    (registry.updateModel as jest.Mock).mockClear();
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedVisionModel(),
      projectorCandidates: [],
      selectedProjectorId: undefined,
      multimodalReadiness: createReadyMultimodalReadiness(),
    });

    await llmEngineService.load('test/model');

    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(getReleaseMultimodalMock()).toHaveBeenCalledTimes(1);
    expect((llmEngineService as any).context).not.toBe(multimodalContext);
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ctx_shift');
    expect(getInitMultimodalMock()).not.toHaveBeenCalled();
    expect(getActiveMultimodalContext()).toBeNull();
    expect(registry.updateModel).toHaveBeenLastCalledWith(expect.objectContaining({
      multimodalReadiness: expect.objectContaining({
        status: 'missing_projector',
        support: [],
      }),
    }));
  });

  it('starts automatic first GPU loads with a small conservative probe profile', async () => {
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: null,
      kvCacheType: 'f16',
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.architecture': 'llama',
      'general.type': 'model',
      'llama.block_count': 12,
      'llama.attention.head_count': 8,
      'llama.embedding_length': 2048,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const calls = (llamaRn.initLlama as jest.Mock).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toEqual(expect.objectContaining({
      n_ctx: 4096,
      n_gpu_layers: 3,
    }));
    expect(llmEngineService.getLoadedGpuLayers()).toBe(3);
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'gpu',
      requestedGpuLayers: 12,
      loadedGpuLayers: 3,
      backendInitAttempts: expect.arrayContaining([
        expect.objectContaining({ candidate: 'gpu', nGpuLayers: 3, outcome: 'success', actualGpu: true }),
      ]),
    }));
  });

  it('does not retry a larger automatic GPU profile after the conservative probe and safer candidates OOM', async () => {
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: null,
      kvCacheType: 'f16',
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.architecture': 'llama',
      'general.type': 'model',
      'llama.block_count': 12,
      'llama.attention.head_count': 8,
      'llama.embedding_length': 2048,
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options) => {
      const layers = options?.n_gpu_layers ?? 0;
      if (layers > 0) {
        throw new Error(`GPU OOM at ${layers}`);
      }
      return baseInitImplementation?.(options);
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const attemptedLayers = (llamaRn.initLlama as jest.Mock).mock.calls
      .map(([options]) => options?.n_gpu_layers ?? 0);
    expect(attemptedLayers).toEqual([3, 2, 1, 0]);
    expect(new Set(attemptedLayers).size).toBe(attemptedLayers.length);
    for (const [options] of (llamaRn.initLlama as jest.Mock).mock.calls) {
      expect(options).toEqual(expect.objectContaining({
        state_cache_budget_mb: 0,
        state_cache_max_checkpoints: 8,
      }));
    }
  });

  it('reports requested and loaded GPU layers separately after retrying with fewer layers', async () => {
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      if ((options?.n_gpu_layers ?? 0) >= 12) {
        throw new Error('GPU OOM');
      }

      return {
        completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
        stopCompletion: jest.fn().mockResolvedValue(undefined),
        gpu: (options?.n_gpu_layers ?? 0) > 0,
        devices: ['Adreno GPU'],
        reasonNoGPU: '',
        systemInfo: 'Android test device',
        androidLib: 'libOpenCL.so',
      };
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llmEngineService.getLoadedGpuLayers()).toBe(9);
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'gpu',
      requestedGpuLayers: 12,
      loadedGpuLayers: 9,
      actualGpuAccelerated: true,
      backendDevices: ['gpu'],
      backendDeviceCount: 1,
      backendInitAttempts: [
        expect.objectContaining({
          candidate: 'gpu',
          nGpuLayers: 12,
          outcome: 'error',
          failureCategory: 'out_of_memory',
        }),
        expect.objectContaining({
          candidate: 'gpu',
          nGpuLayers: 9,
          outcome: 'success',
          actualGpu: true,
        }),
      ],
    }));
  });

  it('learns a persistent OOM bound, resumes below it on reload, and invalidates it for a new artifact', async () => {
    let currentModel = {
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: 1024,
      sha256: 'artifact-a',
      downloadIntegrity: {
        kind: 'sha256' as const,
        sha256: 'artifact-a',
        sizeBytes: 1024,
        checkedAt: 100,
      },
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: false,
        canDisableThinking: true,
      },
    };
    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 4096,
      backendPolicy: 'gpu',
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      const layers = options?.n_gpu_layers ?? 0;
      if (layers >= 9) {
        throw new Error(`GPU OOM at ${layers}`);
      }
      return baseInitImplementation?.(options);
    });

    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([12, 9, 6]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    await llmEngineService.load('test/model', { forceReload: true });

    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([6]);
    expect(llmEngineService.getState().diagnostics?.backendInitAttempts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        candidate: 'gpu',
        nGpuLayers: 12,
        outcome: 'skipped',
        failureCategory: 'known_oom_upper_bound',
      }),
      expect.objectContaining({
        candidate: 'gpu',
        nGpuLayers: 6,
        outcome: 'success',
      }),
    ]));

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    currentModel = {
      ...currentModel,
      sha256: 'artifact-b',
      downloadIntegrity: {
        kind: 'sha256',
        sha256: 'artifact-b',
        sizeBytes: 1024,
        checkedAt: 200,
      },
    };
    await llmEngineService.load('test/model', { forceReload: true });

    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([12, 9, 6]);
  });

  it('invalidates a null-mtime OOM bound when the primary artifact identity changes', async () => {
    let currentModel = {
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: 1024,
      activeVariantId: 'variant-a',
      resolvedFileName: 'model-a.gguf',
      hfRevision: 'revision-a',
      downloadIntegrity: {
        kind: 'sha256' as const,
        sha256: 'a'.repeat(64),
        sizeBytes: 1024,
        checkedAt: 100,
      },
      thinkingCapability: {
        detectedAt: 1,
        supportsThinking: false,
        canDisableThinking: true,
      },
    };
    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 2048,
      backendPolicy: 'gpu',
      gpuLayers: 4,
      kvCacheType: 'f16',
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      if ((options?.n_gpu_layers ?? 0) >= 4) {
        throw new Error('GPU OOM for primary artifact');
      }
      return baseInitImplementation?.(options);
    });

    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([4, 3]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([3]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    currentModel = {
      ...currentModel,
      activeVariantId: 'variant-b',
      resolvedFileName: 'model-b.gguf',
      hfRevision: 'revision-b',
      downloadIntegrity: {
        kind: 'sha256',
        sha256: 'b'.repeat(64),
        sizeBytes: 1024,
        checkedAt: 200,
      },
    };
    await llmEngineService.load('test/model', { forceReload: true });

    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([4, 3]);
  });

  it('invalidates a GPU OOM bound when a null-mtime projector is reverified', async () => {
    const createProjectorArtifact = (checkedAt: number) => ({
      id: downloadedProjector.id,
      kind: 'multimodal_projector' as const,
      requiredFor: ['image' as const],
      remoteFileName: downloadedProjector.fileName,
      downloadUrl: downloadedProjector.downloadUrl,
      sizeBytes: downloadedProjector.size,
      localPath: downloadedProjector.localPath,
      installState: 'installed' as const,
      integrity: {
        kind: 'size' as const,
        sizeBytes: downloadedProjector.size,
        checkedAt,
      },
    });
    let currentModel = {
      ...createDownloadedVisionModel(),
      artifacts: [createProjectorArtifact(100)],
    };
    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 2048,
      backendPolicy: 'gpu',
      gpuLayers: 4,
      kvCacheType: 'f16',
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      if ((options?.n_gpu_layers ?? 0) >= 4) {
        throw new Error('GPU OOM with projector');
      }
      return baseInitImplementation?.(options);
    });

    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([4, 3]);
    const failureStore = createStorage('pocket-ai-last-good-profiles', { tier: 'private' });
    const persistedFailureBounds = failureStore.getAllKeys()
      .filter((key) => key.startsWith('init-oom-bound:'))
      .map((key) => failureStore.getString(key));
    expect(persistedFailureBounds).toEqual(expect.arrayContaining([
      expect.stringContaining('integrity:'),
    ]));

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([3]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    currentModel = {
      ...currentModel,
      artifacts: [createProjectorArtifact(200)],
    };
    await llmEngineService.load('test/model', { forceReload: true });

    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([4, 3]);
  });

  it('invalidates a GPU OOM bound across OS and native runtime build changes', async () => {
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 2048,
      backendPolicy: 'gpu',
      gpuLayers: 4,
      kvCacheType: 'f16',
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      if ((options?.n_gpu_layers ?? 0) >= 4) {
        throw new Error('GPU OOM at runtime boundary');
      }
      return baseInitImplementation?.(options);
    });

    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([4, 3]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([3]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    (DeviceInfo.getBuildId as jest.Mock).mockResolvedValue('BP3A.changed');
    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([4, 3]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    Object.assign(llamaRn.BuildInfo, { number: 'test-next', commit: 'commit-next' });
    await llmEngineService.load('test/model', { forceReload: true });

    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([4, 3]);
  });

  it('includes backend init attempts in load errors when every profile fails', async () => {
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      const layers = options?.n_gpu_layers ?? 0;
      throw new Error(layers > 0 ? `GPU OOM at ${layers}` : 'CPU init failed');
    });

    const thrown = await llmEngineService.load('test/model', { forceReload: true }).catch((error) => error);

    expect(thrown).toMatchObject({
      code: 'model_load_failed',
      details: expect.objectContaining({
        gpuInitFailureCategory: 'out_of_memory',
        cpuInitFailureCategory: 'native_error',
        backendInitAttempts: [
          expect.objectContaining({
            candidate: 'gpu',
            nGpuLayers: 12,
            outcome: 'error',
            failureCategory: 'out_of_memory',
          }),
          expect.objectContaining({
            candidate: 'gpu',
            nGpuLayers: 9,
            outcome: 'error',
            failureCategory: 'out_of_memory',
          }),
          expect.objectContaining({
            candidate: 'gpu',
            nGpuLayers: 6,
            outcome: 'error',
            failureCategory: 'out_of_memory',
          }),
          expect.objectContaining({
            candidate: 'gpu',
            nGpuLayers: 3,
            outcome: 'error',
            failureCategory: 'out_of_memory',
          }),
          expect.objectContaining({
            candidate: 'gpu',
            nGpuLayers: 1,
            outcome: 'error',
            failureCategory: 'out_of_memory',
          }),
          expect.objectContaining({
            candidate: 'cpu',
            nGpuLayers: 0,
            outcome: 'error',
            failureCategory: 'native_error',
          }),
        ],
      }),
    });
    expect(llmEngineService.getLastModelLoadError()?.error.details).toEqual(
      expect.objectContaining({
        backendInitAttempts: thrown.details.backendInitAttempts,
      }),
    );
  });

  it('enforces the production native-attempt cap while preserving one final CPU attempt', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: { socModel: 'SM8550' },
      },
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
      },
    ]);
    (registry.getModel as jest.Mock).mockReturnValue({
      ...createDownloadedEmbeddedMtpModel(),
      size: 1024,
      sha256: 'live-sha',
      downloadIntegrity: {
        kind: 'sha256',
        sha256: 'live-sha',
        sizeBytes: 1024,
        checkedAt: 1,
      },
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      backendPolicy: 'auto',
      gpuLayers: 12,
      kvCacheType: 'f16',
      mtpEnabled: true,
    });
    writeAutotuneResult({
      createdAtMs: Date.now(),
      modelId: 'test/model',
      contextSize: 4096,
      kvCacheType: 'f16',
      modelFileSizeBytes: 1024,
      modelSha256: 'live-sha',
      backendDiscoveryKnown: true,
      bestStable: {
        backendMode: 'npu',
        nGpuLayers: 12,
        devices: ['HTP9'],
      },
      candidates: [],
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: {
      n_gpu_layers?: number;
      speculative?: unknown;
    }) => {
      const layers = options?.n_gpu_layers ?? 0;
      throw new Error(layers > 0 ? `GPU OOM at ${layers}` : 'CPU init failed');
    });

    await expect(llmEngineService.load('test/model', { forceReload: true })).rejects.toMatchObject({
      code: 'model_load_failed',
    });

    const nativeCalls = (llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options);
    const acceleratorCalls = nativeCalls.filter((options) => (options.n_gpu_layers ?? 0) > 0);
    const cpuCalls = nativeCalls.filter((options) => (options.n_gpu_layers ?? 0) === 0);
    expect(nativeCalls.length).toBeLessThanOrEqual(MAX_MODEL_INIT_TOTAL_ATTEMPTS);
    expect(acceleratorCalls).toHaveLength(12);
    expect(cpuCalls).toHaveLength(1);
    expect(nativeCalls.at(-1)?.n_gpu_layers ?? 0).toBe(0);
    expect(nativeCalls[0]).toHaveProperty('speculative');
    expect(nativeCalls[1]).toEqual(expect.objectContaining({
      n_gpu_layers: nativeCalls[0].n_gpu_layers,
      devices: nativeCalls[0].devices,
    }));
    expect(nativeCalls[1]).not.toHaveProperty('speculative');
    for (const options of nativeCalls) {
      expect(options).toEqual(expect.objectContaining({
        state_cache_budget_mb: 0,
        state_cache_max_checkpoints: 8,
      }));
    }
  });

  it('keeps malicious native failure text out of logs, diagnostics, and traces', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalNativeLogsFlag = process.env.EXPO_PUBLIC_LLAMA_NATIVE_LOGS;
    const originalDevFlag = (globalThis as any).__DEV__;
    (process.env as any).NODE_ENV = 'development';
    process.env.EXPO_PUBLIC_LLAMA_NATIVE_LOGS = '1';
    (globalThis as any).__DEV__ = true;
    const promptSentinel = 'PROMPT_SENTINEL_ENGINE';
    const systemPromptSentinel = 'SYSTEM_PROMPT_SENTINEL_ENGINE';
    const reasoningSentinel = 'REASONING_SENTINEL_ENGINE';
    const completionSentinel = 'COMPLETION_SENTINEL_ENGINE';
    const tokenSentinel = 'hf_ENGINE_TOKEN_SENTINEL';
    const nativeLogSentinel = 'NATIVE_LOG_SENTINEL_ENGINE';
    const windowsPath = 'C:\\Users\\tester\\Private Files\\artifact.bin';
    const fileUri = 'file:///private/mobile/artifact.bin';
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 1,
      kvCacheType: 'f16',
    });
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValueOnce({
      timestampMs: 1,
      platform: 'android',
      totalBytes: 8 * 1024 * 1024 * 1024,
      availableBytes: 6 * 1024 * 1024 * 1024,
      usedBytes: 2 * 1024 * 1024 * 1024,
      appUsedBytes: 256 * 1024 * 1024,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 128 * 1024 * 1024,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.architecture': 'mamba',
      'general.type': 'model',
      'mamba.block_count': 32,
      'mamba.embedding_length': 4096,
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async () => {
      const maliciousDetails: Record<string, unknown> = {
        prompt: promptSentinel,
        systemPrompt: systemPromptSentinel,
        reasoning: reasoningSentinel,
        rawCompletion: completionSentinel,
        token: tokenSentinel,
        localPath: windowsPath,
      };
      maliciousDetails.self = maliciousDetails;
      const maliciousError = new Error(
        `${promptSentinel} ${systemPromptSentinel} ${reasoningSentinel} ${completionSentinel} ${tokenSentinel} ${windowsPath} ${fileUri}`,
      );
      Object.assign(maliciousError, { details: maliciousDetails });
      throw maliciousError;
    });
    (llamaRn.addNativeLogListener as jest.Mock).mockImplementationOnce((
      listener: (level: string, text: string) => void,
    ) => {
      listener('error', `${nativeLogSentinel} ${tokenSentinel} ${fileUri}`);
      return { remove: jest.fn() };
    });

    const privacyWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const privacyErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    performanceMonitor.setEnabled(true);
    try {
      const thrown = await llmEngineService.load('test/model', { forceReload: true }).catch((error) => error);
      const engineState = llmEngineService.getState();
      const lastModelLoadError = llmEngineService.getLastModelLoadError();
      const serializedLogs = JSON.stringify([
        ...privacyWarnSpy.mock.calls,
        ...privacyErrorSpy.mock.calls,
      ]);
      const serializedTrace = JSON.stringify(performanceMonitor.snapshot());
      const serializedEvidence = JSON.stringify({
        thrown: {
          name: thrown.name,
          code: thrown.code,
          message: thrown.message,
          cause: thrown.cause,
          details: thrown.details,
          stack: thrown.stack,
        },
        engineState,
        lastModelLoadError,
        serializedLogs,
        serializedTrace,
      });

      expect(thrown.message).toBe('Model initialization failed.');
      expect(thrown.cause).toBeUndefined();
      expect(engineState.lastError).toBe('Model initialization failed.');
      expect(lastModelLoadError).toMatchObject({
        scope: 'LLMEngineService.load',
        error: {
          code: 'model_load_failed',
          message: 'Model initialization failed.',
          cause: undefined,
        },
      });
      expect(thrown.details).toEqual(expect.objectContaining({
        gpuInitFailureCategory: 'native_error',
        cpuInitFailureCategory: 'native_error',
        nativeLogCount: 1,
        backendInitAttempts: expect.arrayContaining([
          expect.objectContaining({
            failureCategory: 'native_error',
            stateCacheBudgetMb: 0,
            stateCacheEnabled: false,
            stateCachePolicyReason: 'native_memory_bound_unverified',
            stateCachePolicyVersion: 2,
            promptStateCacheBytes: 0,
          }),
        ]),
      }));
      expect(privacyWarnSpy).toHaveBeenCalled();
      expect(privacyErrorSpy).toHaveBeenCalledWith(
        '[LLMEngine] Failed to initialize',
        expect.objectContaining({
          errorCode: 'model_load_failed',
          errorName: 'AppError',
          errorCategory: 'native_error',
        }),
      );
      for (const sentinel of [
        promptSentinel,
        systemPromptSentinel,
        reasoningSentinel,
        completionSentinel,
        tokenSentinel,
        nativeLogSentinel,
        windowsPath,
        fileUri,
      ]) {
        expect(serializedEvidence).not.toContain(sentinel);
      }
    } finally {
      performanceMonitor.setEnabled(false);
      privacyWarnSpy.mockRestore();
      privacyErrorSpy.mockRestore();
      (process.env as any).NODE_ENV = originalNodeEnv;
      if (originalNativeLogsFlag === undefined) {
        delete process.env.EXPO_PUBLIC_LLAMA_NATIVE_LOGS;
      } else {
        process.env.EXPO_PUBLIC_LLAMA_NATIVE_LOGS = originalNativeLogsFlag;
      }
      (globalThis as any).__DEV__ = originalDevFlag;
    }
  });

  it('exports only bounded categories and counts for native backend diagnostics', async () => {
    const tokenSentinel = 'hf_BACKEND_TOKEN_SENTINEL';
    const windowsPath = 'C:\\Users\\private\\backend.dll';
    const fileUri = 'file:///private/backend.so';
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      { type: 'gpu', backend: 'OpenCL', deviceName: 'GPU0' },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 1,
      kvCacheType: 'f16',
      backendPolicy: 'gpu',
    });
    (llamaRn.initLlama as jest.Mock).mockResolvedValueOnce({
      completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu: true,
      devices: [tokenSentinel, windowsPath],
      reasonNoGPU: `${tokenSentinel} ${windowsPath}`,
      systemInfo: `${fileUri} ${tokenSentinel}`,
      androidLib: windowsPath,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const diagnostics = llmEngineService.getState().diagnostics;
    expect(diagnostics).toEqual(expect.objectContaining({
      backendMode: 'gpu',
      backendDevices: ['gpu', 'gpu'],
      backendDeviceCount: 2,
      initDevices: ['gpu', 'gpu'],
      initDeviceCount: 2,
      reasonNoGPU: 'native_error',
      systemInfo: 'available',
      androidLib: 'available',
    }));
    const serializedDiagnostics = JSON.stringify(diagnostics);
    expect(serializedDiagnostics).not.toContain(tokenSentinel);
    expect(serializedDiagnostics).not.toContain(windowsPath);
    expect(serializedDiagnostics).not.toContain(fileUri);
  });

  it('keeps functional init selectors out of shared performance exports', async () => {
    const selectorSentinel = 'HTP_PRIVATE_SELECTOR_SENTINEL';
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
      },
    ]);
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'live-sha',
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    writeAutotuneResult({
      createdAtMs: Date.now(),
      modelId: 'test/model',
      contextSize: 4096,
      kvCacheType: 'f16',
      modelFileSizeBytes: 1024,
      modelSha256: 'live-sha',
      backendDiscoveryKnown: true,
      bestStable: {
        backendMode: 'npu',
        nGpuLayers: 12,
        devices: [selectorSentinel],
      },
      candidates: [],
    });
    (llamaRn.initLlama as jest.Mock).mockImplementationOnce(async (options?: { devices?: string[] }) => ({
      completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu: true,
      devices: [],
      reasonNoGPU: '',
      systemInfo: 'Android Hexagon test device',
      androidLib: 'libQnnHtp.so',
      initOptions: options,
    }));

    performanceMonitor.setEnabled(true);
    try {
      await llmEngineService.load('test/model', { forceReload: true });

      expect((llamaRn.initLlama as jest.Mock).mock.calls.some(
        ([options]) => options?.devices?.includes(selectorSentinel),
      )).toBe(true);
      expect(llmEngineService.getLastInitDeviceSelectorsForAutotune()).toEqual([selectorSentinel]);
      const exportJson = buildPerformanceExportJson({ pretty: false });
      expect(exportJson).not.toContain(selectorSentinel);
      expect(exportJson).not.toContain('deviceSelection');
      expect(JSON.parse(exportJson).events).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: 'model.init.attempt',
          meta: expect.objectContaining({ deviceCount: 1 }),
        }),
      ]));
    } finally {
      performanceMonitor.setEnabled(false);
    }
  });

  it('reports CPU runtime honestly when upstream does not enable GPU acceleration', async () => {
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      const layers = options?.n_gpu_layers ?? 0;
      return {
        completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
        stopCompletion: jest.fn().mockResolvedValue(undefined),
        gpu: false,
        devices: [],
        reasonNoGPU: layers > 0 ? 'OpenCL backend unavailable' : 'CPU fallback',
        systemInfo: 'Android test device',
        androidLib: null,
      };
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const calls = (llamaRn.initLlama as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect((calls[0][0]?.n_gpu_layers ?? 0)).toBeGreaterThan(0);
    expect(calls[1][0]?.n_gpu_layers ?? 0).toBe(0);
    expect(llmEngineService.getLoadedGpuLayers()).toBe(0);
    const finalFit = (llmEngineService as unknown as {
      activeCalibrationSession: { predictedFit: import('../../src/memory/types').MemoryFitResult };
    }).activeCalibrationSession.predictedFit;
    expect(llmEngineService.getActiveModelUsage('test/model')?.estimatedRamBytes).toBe(
      estimateResidentBytes(finalFit.breakdown),
    );
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'cpu',
      requestedGpuLayers: 12,
      loadedGpuLayers: 0,
      actualGpuAccelerated: false,
      reasonNoGPU: 'native_error',
      backendInitAttempts: expect.arrayContaining([
        expect.objectContaining({ candidate: 'gpu', outcome: 'success', actualGpu: false, reasonNoGPU: 'backend_unavailable' }),
        expect.objectContaining({ candidate: 'cpu', outcome: 'success', actualGpu: false }),
      ]),
    }));
  });

  it('does not clear an OOM bound for an accelerator init that silently returned a CPU context', async () => {
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 4096,
      backendPolicy: 'gpu',
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    const baseInitImplementation = (llamaRn.initLlama as jest.Mock).getMockImplementation();
    let phase: 'learn' | 'cpu_backed' | 'normal' = 'learn';
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => {
      const layers = options?.n_gpu_layers ?? 0;
      if (phase === 'learn' && layers >= 12) {
        throw new Error('GPU OOM at 12');
      }
      const context = await baseInitImplementation?.(options);
      if (phase === 'cpu_backed' && layers > 0) {
        return {
          ...context,
          gpu: false,
          devices: [],
          reasonNoGPU: 'OpenCL backend unavailable',
          androidLib: null,
        };
      }
      return context;
    });

    await llmEngineService.load('test/model', { forceReload: true });
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([12, 9]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    phase = 'cpu_backed';
    const failureBoundReadSpy = jest
      .spyOn(inferenceLastGoodStore, 'readModelInitFailureBound')
      .mockImplementationOnce(() => {
        throw new Error('transient private-store read failure');
      });

    await llmEngineService.load('test/model', { forceReload: true });
    failureBoundReadSpy.mockRestore();
    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([12, 0]);

    await llmEngineService.unload();
    (llamaRn.initLlama as jest.Mock).mockClear();
    phase = 'normal';
    await llmEngineService.load('test/model', { forceReload: true });

    expect((llamaRn.initLlama as jest.Mock).mock.calls.map(([options]) => options.n_gpu_layers ?? 0))
      .toEqual([9]);
    expect(llmEngineService.getState().diagnostics?.backendInitAttempts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        nGpuLayers: 12,
        outcome: 'skipped',
        failureCategory: 'known_oom_upper_bound',
      }),
    ]));
  });

  it('does not attempt GPU init when no accelerator devices exist', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const calls = (llamaRn.initLlama as jest.Mock).mock.calls;
    const attemptedGpu = calls.some((call) => (call[0]?.n_gpu_layers ?? 0) > 0);
    expect(attemptedGpu).toBe(false);
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'cpu',
      requestedGpuLayers: 12,
      loadedGpuLayers: 0,
    }));
  });

  it('classifies HTP as NPU-only and uses offload layers for NPU loads', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: {
          socModel: 'SM8550',
        },
      },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
      backendPolicy: 'npu',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number; devices?: string[] }) => ({
      completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu: (options?.n_gpu_layers ?? 0) > 0,
      devices: options?.devices?.includes('HTP0') ? ['HTP0'] : [],
      reasonNoGPU: '',
      systemInfo: 'Android Hexagon test device',
      androidLib: 'libQnnHtp.so',
    }));

    const availability = await llmEngineService.getBackendAvailability();
    expect(availability).toEqual(expect.objectContaining({
      gpuBackendAvailable: false,
      npuBackendAvailable: true,
    }));

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        n_ctx: 4096,
        n_gpu_layers: 12,
        devices: ['HTP0'],
        state_cache_budget_mb: 0,
        state_cache_max_checkpoints: 8,
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getLoadedGpuLayers()).toBe(12);
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'npu',
      requestedGpuLayers: 12,
      loadedGpuLayers: 12,
      actualGpuAccelerated: true,
      backendDevices: ['npu'],
      backendDeviceCount: 1,
    }));
  });

  it('reports both GPU and NPU availability when upstream lists both device types', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
      },
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
      },
    ]);

    await expect(llmEngineService.getBackendAvailability()).resolves.toEqual(expect.objectContaining({
      gpuBackendAvailable: true,
      npuBackendAvailable: true,
    }));
  });

  it('auto falls back from NPU to GPU when NPU init returns CPU runtime', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: {
          socModel: 'SM8550',
        },
      },
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
        maxMemorySize: 0,
      },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number; devices?: string[] }) => {
      const isNpuCandidate = Array.isArray(options?.devices) && options.devices.some((device) => device.toUpperCase().startsWith('HTP'));
      return {
        completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
        stopCompletion: jest.fn().mockResolvedValue(undefined),
        gpu: !isNpuCandidate && (options?.n_gpu_layers ?? 0) > 0,
        devices: isNpuCandidate ? ['HTP0'] : ['Adreno GPU'],
        reasonNoGPU: isNpuCandidate ? 'HTP acceleration disabled' : '',
        systemInfo: isNpuCandidate ? 'Android Hexagon test device' : 'Android test device',
        androidLib: isNpuCandidate ? 'libQnnHtp.so' : 'libOpenCL.so',
      };
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const calls = (llamaRn.initLlama as jest.Mock).mock.calls;
    expect(calls[0][0].devices).toEqual(['HTP0']);
    expect(calls[1][0].devices).toBeUndefined();

    expect(llmEngineService.getLoadedGpuLayers()).toBe(12);
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'gpu',
      backendInitAttempts: expect.arrayContaining([
        expect.objectContaining({ candidate: 'npu', outcome: 'success', actualGpu: false }),
        expect.objectContaining({ candidate: 'gpu', outcome: 'success', actualGpu: true }),
      ]),
    }));
  });

  it('does not fall back from NPU to GPU when GPU is unavailable', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: {
          socModel: 'SM8550',
        },
      },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number; devices?: string[] }) => {
      const isNpuCandidate = Array.isArray(options?.devices) && options.devices.some((device) => device.toUpperCase().startsWith('HTP'));
      return {
        completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
        stopCompletion: jest.fn().mockResolvedValue(undefined),
        gpu: !isNpuCandidate && (options?.n_gpu_layers ?? 0) > 0,
        devices: isNpuCandidate ? ['HTP0'] : ['Adreno GPU'],
        reasonNoGPU: isNpuCandidate ? 'HTP acceleration disabled' : '',
        systemInfo: isNpuCandidate ? 'Android Hexagon test device' : 'Android test device',
        androidLib: isNpuCandidate ? 'libQnnHtp.so' : 'libOpenCL.so',
      };
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const calls = (llamaRn.initLlama as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].devices).toEqual(['HTP0']);
    expect(calls[1][0].devices).toBeUndefined();
    expect(llmEngineService.getLoadedGpuLayers()).toBe(0);
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'cpu',
      backendInitAttempts: expect.arrayContaining([
        expect.objectContaining({ candidate: 'npu', outcome: 'success', actualGpu: false }),
        expect.objectContaining({ candidate: 'cpu', outcome: 'success', actualGpu: false }),
      ]),
    }));
  });

  it('auto falls back from NPU to GPU when NPU init throws', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: {
          socModel: 'SM8550',
        },
      },
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
        maxMemorySize: 0,
      },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number; devices?: string[] }) => {
      if (Array.isArray(options?.devices) && options.devices.some((device) => device.toUpperCase().startsWith('HTP'))) {
        throw new Error('NPU init failed');
      }

      return {
        completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
        stopCompletion: jest.fn().mockResolvedValue(undefined),
        gpu: (options?.n_gpu_layers ?? 0) > 0,
        devices: ['Adreno GPU'],
        reasonNoGPU: '',
        systemInfo: 'Android test device',
        androidLib: 'libOpenCL.so',
      };
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const calls = (llamaRn.initLlama as jest.Mock).mock.calls;
    expect(calls[0][0].devices).toEqual(['HTP0']);
    expect(calls[1][0].devices).toBeUndefined();

    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'gpu',
      backendInitAttempts: expect.arrayContaining([
        expect.objectContaining({ candidate: 'npu', outcome: 'error' }),
        expect.objectContaining({ candidate: 'gpu', outcome: 'success', actualGpu: true }),
      ]),
    }));
  });

  it('explicit NPU policy does not fall back to GPU when NPU init returns CPU runtime', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: {
          socModel: 'SM8550',
        },
      },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
      backendPolicy: 'npu',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number; devices?: string[] }) => ({
      completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu: false,
      devices: options?.devices?.includes('HTP0') ? ['HTP0'] : [],
      reasonNoGPU: 'native_error',
      systemInfo: 'Android Hexagon test device',
      androidLib: 'libQnnHtp.so',
    }));

    await llmEngineService.load('test/model', { forceReload: true });

    const calls = (llamaRn.initLlama as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].devices).toEqual(['HTP0']);
    expect(calls[1][0].devices).toBeUndefined();
    expect(llmEngineService.getLoadedGpuLayers()).toBe(0);
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'cpu',
      requestedBackendPolicy: 'npu',
      effectiveBackendPolicy: 'cpu',
      reasonNoGPU: 'native_error',
      backendInitAttempts: expect.arrayContaining([
        expect.objectContaining({ candidate: 'npu', outcome: 'success', actualGpu: false }),
        expect.objectContaining({ candidate: 'cpu', outcome: 'success', actualGpu: false }),
      ]),
    }));
  });

  it('records a skipped NPU attempt and falls back to GPU when NPU policy is requested but no HTP devices exist', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
      },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
      backendPolicy: 'npu',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number; devices?: string[] }) => ({
      completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu: (options?.n_gpu_layers ?? 0) > 0,
      devices: ['Adreno GPU'],
      reasonNoGPU: '',
      systemInfo: 'Android test device',
      androidLib: 'libOpenCL.so',
    }));

    performanceMonitor.setEnabled(true);
    let initCounters: ReturnType<typeof performanceMonitor.snapshot>['counters'] = {};
    try {
      await llmEngineService.load('test/model', { forceReload: true });
      initCounters = performanceMonitor.snapshot().counters;
    } finally {
      performanceMonitor.setEnabled(false);
    }

    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'gpu',
      requestedBackendPolicy: 'npu',
      effectiveBackendPolicy: 'auto',
      backendPolicyReasons: expect.arrayContaining([
        'inference.backendPolicyReason.npuRequestedNoDevicesDiscovered',
      ]),
      backendInitAttempts: expect.arrayContaining([
        expect.objectContaining({ candidate: 'npu', outcome: 'skipped' }),
        expect.objectContaining({ candidate: 'gpu', outcome: 'success', actualGpu: true }),
      ]),
    }));
    expect(initCounters).toEqual(expect.objectContaining({
      'model.init.profileSkipped': 1,
    }));
  });

  it('records a skipped GPU attempt when GPU policy is requested but no non-HTP devices exist', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
      },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
      backendPolicy: 'gpu',
    });
    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number; devices?: string[] }) => ({
      completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
      stopCompletion: jest.fn().mockResolvedValue(undefined),
      gpu: false,
      devices: options?.devices?.includes('HTP*') ? ['HTP0'] : [],
      reasonNoGPU: 'OpenCL backend unavailable',
      systemInfo: 'Android Hexagon test device',
      androidLib: 'libQnnHtp.so',
    }));

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'cpu',
      requestedBackendPolicy: 'gpu',
      effectiveBackendPolicy: 'cpu',
      backendPolicyReasons: expect.arrayContaining([
        'inference.backendPolicyReason.gpuRequestedNoDevicesDiscovered',
      ]),
      backendInitAttempts: expect.arrayContaining([
        expect.objectContaining({ candidate: 'gpu', outcome: 'skipped' }),
      ]),
    }));
  });

  it('prefers the saved best-stable autotune profile when auto policy is enabled', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: {
          socModel: 'SM8550',
        },
      },
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
      },
    ]);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });

    writeAutotuneResult({
      createdAtMs: Date.now(),
      modelId: 'test/model',
      contextSize: 4096,
      kvCacheType: 'f16',
      modelFileSizeBytes: 1024,
      bestStable: {
        backendMode: 'gpu',
        nGpuLayers: 12,
      },
      candidates: [],
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect((llamaRn.initLlama as jest.Mock).mock.calls).toHaveLength(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0].devices).toBeUndefined();
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'gpu',
      backendPolicyReasons: expect.arrayContaining([
        'inference.backendPolicyReason.autotunePreferringGpu',
      ]),
    }));
  });

  it('ignores a saved CPU autotune fallback when backend discovery was unavailable during autotune', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
      },
    ]);
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'live-sha',
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });

    writeAutotuneResult({
      createdAtMs: Date.now(),
      modelId: 'test/model',
      contextSize: 4096,
      kvCacheType: 'f16',
      modelFileSizeBytes: 1024,
      modelSha256: 'live-sha',
      backendDiscoveryKnown: false,
      bestStable: {
        backendMode: 'cpu',
        nGpuLayers: 0,
      },
      candidates: [
        {
          profile: { backendMode: 'cpu', nGpuLayers: 0 },
          success: true,
          tokensPerSec: 10,
          actualBackendMode: 'cpu',
          actualGpuAccelerated: false,
        },
      ],
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'gpu',
    }));
    expect(llmEngineService.getState().diagnostics?.backendPolicyReasons ?? []).not.toContain(
      'inference.backendPolicyReason.autotunePreferringCpu',
    );
  });

  it('keeps a saved CPU autotune preference when backend discovery was known during autotune', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
      },
    ]);
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'live-sha',
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });

    writeAutotuneResult({
      createdAtMs: Date.now(),
      modelId: 'test/model',
      contextSize: 4096,
      kvCacheType: 'f16',
      modelFileSizeBytes: 1024,
      modelSha256: 'live-sha',
      backendDiscoveryKnown: true,
      bestStable: {
        backendMode: 'cpu',
        nGpuLayers: 0,
      },
      candidates: [
        {
          profile: { backendMode: 'cpu', nGpuLayers: 0 },
          success: true,
          tokensPerSec: 10,
          actualBackendMode: 'cpu',
          actualGpuAccelerated: false,
        },
      ],
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'cpu',
      backendPolicyReasons: expect.arrayContaining([
        'inference.backendPolicyReason.autotunePreferringCpu',
      ]),
    }));
  });

  it('ignores a saved autotune profile when the model sha no longer matches', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: {
          socModel: 'SM8550',
        },
      },
      {
        type: 'gpu',
        backend: 'OpenCL',
        deviceName: 'QUALCOMM Adreno(TM) 740',
      },
    ]);
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'live-sha',
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });

    writeAutotuneResult({
      createdAtMs: Date.now(),
      modelId: 'test/model',
      contextSize: 4096,
      kvCacheType: 'f16',
      modelFileSizeBytes: 1024,
      modelSha256: 'stale-sha',
      bestStable: {
        backendMode: 'gpu',
        nGpuLayers: 12,
      },
      candidates: [],
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect((llamaRn.initLlama as jest.Mock).mock.calls).toHaveLength(1);
    expect((llamaRn.initLlama as jest.Mock).mock.calls[0][0].devices).toEqual(['HTP0']);
    expect(llmEngineService.getState().diagnostics?.backendPolicyReasons ?? []).not.toContain(
      'inference.backendPolicyReason.autotunePreferringGpu',
    );
  });

  it('applies advanced load parameters to init options and diagnostics', async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
    });
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
      cpuThreads: 6,
      cpuMask: '4,5',
      cpuStrict: true,
      flashAttention: 'on',
      useMmap: false,
      useMlock: true,
      parallelSlots: 2,
      nBatch: 96,
      nUbatch: 48,
      kvUnified: true,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenLastCalledWith(
      expect.objectContaining({
        n_ctx: 4096,
        n_gpu_layers: 12,
        n_threads: 6,
        cpu_mask: '4,5',
        cpu_strict: true,
        n_parallel: 1,
        flash_attn_type: 'on',
        use_mmap: false,
        use_mlock: true,
        n_batch: 96,
        n_ubatch: 48,
        kv_unified: true,
      }),
      expect.any(Function),
    );

    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      initFlashAttnType: 'on',
      initUseMmap: false,
      initUseMlock: true,
      initNParallel: 1,
      initNThreads: 6,
      initCpuMask: '4,5',
      initCpuStrict: true,
      initNBatch: 96,
      initNUbatch: 48,
      initKvUnified: true,
    }));
  });

  it('forces flash attention auto when V cache is quantized', async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
    });
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 0,
      backendPolicy: 'cpu',
      kvCacheType: 'q8_0',
      flashAttention: 'off',
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenLastCalledWith(
      expect.objectContaining({
        n_gpu_layers: 0,
        cache_type_v: 'q8_0',
        flash_attn_type: 'auto',
      }),
      expect.any(Function),
    );

    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      initFlashAttnType: 'auto',
    }));
  });

  it('falls back to f16 KV cache when quantized head dims are incompatible', async () => {
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      n_embd_head_k: 48,
      n_embd_head_v: 48,
    });

    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 0,
      backendPolicy: 'cpu',
      kvCacheType: 'q8_0',
      flashAttention: 'off',
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenLastCalledWith(
      expect.objectContaining({
        n_gpu_layers: 0,
        cache_type_k: 'f16',
        cache_type_v: 'f16',
        flash_attn_type: 'off',
      }),
      expect.any(Function),
    );

    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      initCacheTypeK: 'f16',
      initCacheTypeV: 'f16',
    }));
  });

  it('retries with discovered NPU devices when a saved autotune selector is stale and records actual runtime devices', async () => {
    getBackendDevicesInfoMock().mockResolvedValueOnce([
      {
        type: 'gpu',
        backend: 'HTP',
        deviceName: 'HTP0',
        metadata: {
          socModel: 'SM8550',
        },
      },
    ]);
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      sha256: 'live-sha',
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });

    writeAutotuneResult({
      createdAtMs: Date.now(),
      modelId: 'test/model',
      contextSize: 4096,
      kvCacheType: 'f16',
      modelFileSizeBytes: 1024,
      modelSha256: 'live-sha',
      bestStable: {
        backendMode: 'npu',
        nGpuLayers: 12,
        devices: ['HTP9'],
      },
      candidates: [],
    });

    (llamaRn.initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number; devices?: string[] }) => {
      if (options?.devices?.includes('HTP9')) {
        throw new Error('stale NPU selector');
      }

      const isNpuCandidate = options?.devices?.includes('HTP0');
      return {
        completion: (llamaRn as unknown as { __completionMock: jest.Mock }).__completionMock,
        stopCompletion: jest.fn().mockResolvedValue(undefined),
        gpu: (options?.n_gpu_layers ?? 0) > 0,
        devices: isNpuCandidate ? ['HTP0'] : ['Adreno GPU'],
        reasonNoGPU: '',
        systemInfo: isNpuCandidate ? 'Android Hexagon test device' : 'Android test device',
        androidLib: isNpuCandidate ? 'libQnnHtp.so' : 'libOpenCL.so',
      };
    });

    await llmEngineService.load('test/model', { forceReload: true });

    const calls = (llamaRn.initLlama as jest.Mock).mock.calls;
    expect(calls[0][0].devices).toEqual(['HTP9']);
    expect(calls[1][0].devices).toEqual(['HTP0']);
    expect(llmEngineService.getState().diagnostics).toEqual(expect.objectContaining({
      backendMode: 'npu',
      initDevices: ['npu'],
      initDeviceCount: 1,
    }));
  });

  it('loads contexts larger than 8192 when the model supports them', async () => {
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      maxContextTokens: 32768,
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 16384,
      gpuLayers: 0,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenLastCalledWith(
      expect.objectContaining({
        n_ctx: 16384,
        n_gpu_layers: 0,
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getContextSize()).toBe(16384);
  });

  it('clamps requested context size to the model ceiling before loading', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const safeContextSize = 4096;
    const modelSizeBytes = 2_000_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: modelSizeBytes,
      maxContextTokens: safeContextSize,
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 8192,
      gpuLayers: 0,
    });

    await llmEngineService.load('test/model', { forceReload: true });

    expect(llamaRn.initLlama).toHaveBeenLastCalledWith(
      expect.objectContaining({
        n_ctx: safeContextSize,
        n_gpu_layers: 0,
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getContextSize()).toBe(safeContextSize);
  });

  it('reports insufficient memory when the minimum context window still exceeds budget', async () => {
    const totalMemoryBytes = 4 * 1024 * 1024 * 1024;
    const modelSizeBytes = 3 * 1024 * 1024 * 1024;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true }),
    ).rejects.toMatchObject({
      code: 'model_memory_insufficient',
      details: expect.objectContaining({
        allowUnsafeMemoryLoad: false,
        requestedLoadProfile: expect.objectContaining({
          contextTokens: expect.any(Number),
          gpuLayers: expect.any(Number),
        }),
        safeLoadProfile: expect.objectContaining({
          contextTokens: 512,
          gpuLayers: 0,
        }),
        safeMemoryFit: expect.objectContaining({
          decision: expect.any(String),
          confidence: expect.any(String),
          requiredBytes: expect.any(Number),
          effectiveBudgetBytes: expect.any(Number),
        }),
      }),
    });

    expect(llamaRn.initLlama).not.toHaveBeenCalled();
    expect(llmEngineService.getState().status).toBe(EngineStatus.IDLE);
    expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
      id: 'test/model',
      fitsInRam: false,
      memoryFitDecision: 'likely_oom',
      memoryFitConfidence: 'high',
    }));
  });

  it('allows an unsafe retry for registry-marked likely_oom models', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const modelSizeBytes = 1_000_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: modelSizeBytes,
      memoryFitDecision: 'likely_oom',
      memoryFitConfidence: 'high',
      fitsInRam: false,
    });
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true, allowUnsafeMemoryLoad: true }),
    ).resolves.toBeUndefined();

    expect(llamaRn.initLlama).toHaveBeenCalled();
    expect(updateSettings).toHaveBeenCalledWith({ activeModelId: 'test/model' });
  });

  it('reloads the same model id when the registry points to a different artifact', async () => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();

    let currentModel = {
      id: 'test/model',
      localPath: 'model-v1.gguf',
      resolvedFileName: 'model-v1.gguf',
      activeVariantId: 'variant-a',
      sha256: 'aaa',
      downloadIntegrity: { kind: 'sha256', sha256: 'aaa', sizeBytes: 1024, checkedAt: 1 },
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: 1024,
    };

    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => ({
      exists: true,
      size: uri.includes('model-v2.gguf') ? 2048 : 1024,
    }));

    await expect(llmEngineService.load('test/model', { forceReload: true })).resolves.toBeUndefined();

    jest.clearAllMocks();
    currentModel = {
      ...currentModel,
      localPath: 'model-v2.gguf',
      resolvedFileName: 'model-v2.gguf',
      activeVariantId: 'variant-b',
      sha256: 'bbb',
      downloadIntegrity: { kind: 'sha256', sha256: 'bbb', sizeBytes: 2048, checkedAt: 2 },
      size: 2048,
    };

    await expect(llmEngineService.load('test/model')).resolves.toBeUndefined();

    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.stringContaining('model-v2.gguf'),
      }),
      expect.any(Function),
    );

    await llmEngineService.unload();
  });

  it('does not reload the active model for metadata-only artifact changes', async () => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();

    let currentModel = {
      id: 'test/model',
      localPath: 'model.gguf',
      resolvedFileName: 'model-v1.gguf',
      activeVariantId: 'variant-a',
      sha256: 'aaa',
      downloadIntegrity: { kind: 'sha256', sha256: 'aaa', sizeBytes: 1024, checkedAt: 1 },
      downloadedAt: 1,
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: 1024,
    };

    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);
    (FileSystem.getInfoAsync as jest.Mock)
      .mockResolvedValueOnce({
        exists: true,
        size: 1024,
        modificationTime: 1000,
      });

    await expect(llmEngineService.load('test/model', { forceReload: true })).resolves.toBeUndefined();

    jest.clearAllMocks();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: 1024,
      modificationTime: 1000,
    });
    currentModel = {
      ...currentModel,
      resolvedFileName: 'model-v2.gguf',
      activeVariantId: 'variant-b',
      sha256: 'bbb',
      downloadIntegrity: { kind: 'sha256', sha256: 'bbb', sizeBytes: 2048, checkedAt: 2 },
      downloadedAt: 2,
      size: 2048,
    };

    await expect(llmEngineService.load('test/model')).resolves.toBeUndefined();

    expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    expect(llamaRn.initLlama).not.toHaveBeenCalled();

    await llmEngineService.unload();
  });

  it('reloads the same local path when the file modification time changes', async () => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();

    const currentModel = {
      id: 'test/model',
      localPath: 'model.gguf',
      downloadIntegrity: { kind: 'sha256', sha256: 'aaa', sizeBytes: 1024, checkedAt: 1 },
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: 1024,
    };

    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: 1024,
      modificationTime: 1000,
    });

    await expect(llmEngineService.load('test/model', { forceReload: true })).resolves.toBeUndefined();

    jest.clearAllMocks();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: 1024,
      modificationTime: 2000,
    });

    await expect(llmEngineService.load('test/model')).resolves.toBeUndefined();

    expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.stringContaining('model.gguf'),
      }),
      expect.any(Function),
    );

    await llmEngineService.unload();
  });

  it('reloads the same local path when the fallback download marker changes without mtime', async () => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();

    let currentModel = {
      id: 'test/model',
      localPath: 'model.gguf',
      downloadIntegrity: { kind: 'sha256', sha256: 'aaa', sizeBytes: 1024, checkedAt: 1 },
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: 1024,
    };

    (registry.getModel as jest.Mock).mockImplementation(() => currentModel);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({ exists: true, size: 1024 });

    await expect(llmEngineService.load('test/model', { forceReload: true })).resolves.toBeUndefined();

    jest.clearAllMocks();
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({ exists: true, size: 1024 });
    currentModel = {
      ...currentModel,
      downloadIntegrity: { kind: 'sha256', sha256: 'aaa', sizeBytes: 1024, checkedAt: 2 },
    };

    await expect(llmEngineService.load('test/model')).resolves.toBeUndefined();

    expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(1);
    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);

    await llmEngineService.unload();
  });

  it('blocks registry-marked likely_oom replacement before unloading the active model', async () => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();

    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const modelSizeBytes = 1_000_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (registry.getModel as jest.Mock).mockImplementation((modelId: string) => {
      if (modelId === 'test/old-model') {
        return {
          id: modelId,
          localPath: 'old-model.gguf',
          lifecycleStatus: LifecycleStatus.DOWNLOADED,
          size: modelSizeBytes,
        };
      }

      if (modelId === 'test/new-model') {
        return {
          id: modelId,
          localPath: 'new-model.gguf',
          lifecycleStatus: LifecycleStatus.DOWNLOADED,
          size: modelSizeBytes,
          memoryFitDecision: 'likely_oom',
          memoryFitConfidence: 'high',
          fitsInRam: false,
        };
      }

      return undefined;
    });
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });

    await expect(llmEngineService.load('test/old-model', { forceReload: true })).resolves.toBeUndefined();

    jest.clearAllMocks();

    await expect(llmEngineService.load('test/new-model')).rejects.toMatchObject({
      code: 'model_load_blocked',
      details: expect.objectContaining({
        modelId: 'test/new-model',
        allowUnsafeMemoryLoad: false,
      }),
    });

    expect(llamaRn.releaseAllLlama).not.toHaveBeenCalled();
    expect(llamaRn.initLlama).not.toHaveBeenCalled();
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
    expect(llmEngineService.getState()).toEqual(expect.objectContaining({
      status: EngineStatus.READY,
      activeModelId: 'test/old-model',
    }));

    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });

    await expect(
      llmEngineService.load('test/new-model', { allowUnsafeMemoryLoad: true }),
    ).resolves.toBeUndefined();

    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.stringContaining('new-model.gguf'),
      }),
      expect.any(Function),
    );
    expect(updateSettings).toHaveBeenCalledWith({ activeModelId: 'test/new-model' });

    await llmEngineService.unload();
  });

  it('does not hard-block persisted likely_oom flags unless confidence is high', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const modelSizeBytes = 1_000_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (registry.getModel as jest.Mock).mockReturnValue({
      id: 'test/model',
      localPath: 'model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: modelSizeBytes,
      memoryFitDecision: 'likely_oom',
      memoryFitConfidence: 'medium',
      fitsInRam: false,
    });
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true }),
    ).resolves.toBeUndefined();

    expect(llamaRn.initLlama).toHaveBeenCalled();
    expect(updateSettings).toHaveBeenCalledWith({ activeModelId: 'test/model' });
  });

  it.each([{ 'general.type': 'adapter' }, { 'adapter.type': 'LoRA' }])(
    'rejects renamed adapters as primary models before native initialization (%#)', async metadata => {
      (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
        'general.architecture': 'llama', ...metadata,
      });

      await expect(llmEngineService.load('test/model', { forceReload: true }))
        .rejects.toMatchObject({ code: 'model_incompatible' });
      expect(llamaRn.initLlama).not.toHaveBeenCalled();
    });

  it('rejects mmproj / CLIP projector GGUF files before initializing the engine', async () => {
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.type': 'mmproj',
      'general.architecture': 'clip',
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true }),
    ).rejects.toMatchObject({ code: 'model_incompatible' });

    expect(llamaRn.initLlama).not.toHaveBeenCalled();
  });

  it('rejects CLIP architecture GGUF files even when the GGUF type is not mmproj', async () => {
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.type': 'model',
      'general.architecture': 'clip',
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true }),
    ).rejects.toMatchObject({ code: 'model_incompatible' });

    expect(llamaRn.initLlama).not.toHaveBeenCalled();
  });

  it('clamps an aggressive saved load profile back under the memory ceiling before loading', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const modelSizeBytes = 4_705_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 8192,
      gpuLayers: 35,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      n_layers: 32,
      n_head_kv: 8,
      n_embd_head_k: 128,
      n_embd_head_v: 128,
      sliding_window: 8192,
    });
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true, allowUnsafeMemoryLoad: true }),
    ).resolves.toBeUndefined();

    expect(llamaRn.initLlama).toHaveBeenCalledTimes(1);
    expect(llmEngineService.getContextSize()).toBeLessThan(8192);
    expect(llmEngineService.getContextSize()).toBeGreaterThan(512);
  });

  it('allows explicit unsafe loads when policy can still find a non-minimum load profile', async () => {
    const totalMemoryBytes = 8_000_000_000;
    const modelSizeBytes = 2_500_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: totalMemoryBytes,
      availableBytes: 200_000_000,
      freeBytes: 200_000_000,
      usedBytes: totalMemoryBytes - 200_000_000,
      appUsedBytes: 480_309_248,
      appResidentBytes: 480_309_248,
      appPssBytes: 395_870_208,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 0,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.architecture': 'gemma2',
      'general.type': 'model',
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true, allowUnsafeMemoryLoad: true }),
    ).resolves.toBeUndefined();

    expect(llamaRn.initLlama).toHaveBeenCalled();
    await llmEngineService.unload();
  });

  it('loads normally when low-confidence estimates still fit within conservative live availability', async () => {
    const totalMemoryBytes = 8_000_000_000;
    const modelSizeBytes = 1_708_582_752;
    const getCalibrationRecordSpy = jest.spyOn(registry, 'getCalibrationRecord');

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: totalMemoryBytes,
      availableBytes: 3_639_033_856,
      freeBytes: undefined,
      usedBytes: totalMemoryBytes - 3_639_033_856,
      appUsedBytes: 480_309_248,
      appResidentBytes: 480_309_248,
      appPssBytes: 395_870_208,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 452_984_832,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      'general.architecture': 'gemma2',
      'general.type': 'model',
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 2048,
      gpuLayers: 20,
      kvCacheType: 'f16',
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true }),
    ).resolves.toBeUndefined();

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        n_ctx: 2048,
        n_gpu_layers: 20,
      }),
      expect.any(Function),
    );

    const lowMemoryCalibrationLookup = getCalibrationRecordSpy.mock.calls
      .map(([key]) => key)
      .find((key): key is string => {
        if (typeof key !== 'string') {
          return false;
        }

        try {
          const parsed = JSON.parse(key) as { nBatch?: number; nUbatch?: number };
          return parsed.nBatch === 256 && parsed.nUbatch === 128;
        } catch {
          return false;
        }
      });
    expect(lowMemoryCalibrationLookup).toBeDefined();
    expect(JSON.parse(JSON.parse(lowMemoryCalibrationLookup!).allocationIdentity).noExtraBufts).toBe(true);

    getCalibrationRecordSpy.mockRestore();
  });

  it('does not reuse a forced no-extra-buffer calibration for an otherwise identical ordinary allocation', async () => {
    const originalPolicy = safeLoadPolicy.resolveSafeLoadPolicyOrThrow;
    let useLowMemoryBuffers = true;
    const safeCandidateKeys: string[] = [];
    const policySpy = jest.spyOn(safeLoadPolicy, 'resolveSafeLoadPolicyOrThrow').mockImplementation(input => {
      if (useLowMemoryBuffers) {
        const beforeSafeProfile = lookup.mock.calls.length;
        input.computeSafeProfile();
        safeCandidateKeys.push(...lookup.mock.calls.slice(beforeSafeProfile).map(([key]) => key));
      }
      return { ...originalPolicy(input), shouldUseLowMemoryContextParams: useLowMemoryBuffers };
    });
    const lookup = jest.spyOn(registry, 'getCalibrationRecord');
    const service = llmEngineService as unknown as { activeCalibrationSession: { calibrationKey: string } | null };
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size: 1_000_000_000 });
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8_000_000_000);
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(), platform: 'android', totalBytes: 8_000_000_000,
      availableBytes: 4_000_000_000, freeBytes: 4_000_000_000, usedBytes: 4_000_000_000,
      appUsedBytes: 250_000_000, lowMemory: false, pressureLevel: 'normal', thresholdBytes: 0,
    });
    try {
      const requested = { contextSize: 2048, backendPolicy: 'cpu' as const, gpuLayers: 0, noExtraBufts: false };
      await llmEngineService.load('test/model', { forceReload: true, allowUnsafeMemoryLoad: true, loadParamsOverride: requested });
      const firstInit = (llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0] as { n_batch: number; n_ubatch: number; no_extra_bufts: boolean };
      expect(firstInit.no_extra_bufts).toBe(true);
      expect(safeCandidateKeys.length).toBeGreaterThan(0);
      expect(safeCandidateKeys.every(key => JSON.parse(JSON.parse(key).allocationIdentity).noExtraBufts === true)).toBe(true);
      const forcedKey = service.activeCalibrationSession?.calibrationKey;
      expect(forcedKey).toBeDefined();
      expect(JSON.parse(JSON.parse(forcedKey!).allocationIdentity).noExtraBufts).toBe(true);
      // Unload legitimately updates the old record; observe only the next load.
      await llmEngineService.unload();
      useLowMemoryBuffers = false;
      lookup.mockClear();
      await llmEngineService.load('test/model', { forceReload: true, allowUnsafeMemoryLoad: true,
        loadParamsOverride: { ...requested, nBatch: firstInit.n_batch, nUbatch: firstInit.n_ubatch } });
      expect((llamaRn.initLlama as jest.Mock).mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({
        no_extra_bufts: false, n_batch: firstInit.n_batch, n_ubatch: firstInit.n_ubatch,
      }));
      const ordinaryKey = service.activeCalibrationSession?.calibrationKey;
      expect(ordinaryKey).toBeDefined();
      expect(ordinaryKey).not.toBe(forcedKey);
      expect(JSON.parse(JSON.parse(ordinaryKey!).allocationIdentity).noExtraBufts).toBe(false);
      expect(lookup.mock.calls.some(([key]) => key === forcedKey)).toBe(false);
    } finally {
      lookup.mockRestore();
      policySpy.mockRestore();
    }
  });

  it('separates load-time memory calibration keys for downloaded multimodal projectors', async () => {
    const getCalibrationRecordSpy = jest.spyOn(registry, 'getCalibrationRecord');
    const modelSizeBytes = 1_000_000_000;
    const projectorSizeBytes = 24_000_000;

    (registry.getModel as jest.Mock).mockReturnValue(createDownloadedVisionModel());
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8_000_000_000);
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => ({
      exists: true,
      size: uri.includes('mmproj') ? projectorSizeBytes : modelSizeBytes,
    }));
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: 8_000_000_000,
      availableBytes: 4_000_000_000,
      freeBytes: 4_000_000_000,
      usedBytes: 4_000_000_000,
      appUsedBytes: 250_000_000,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 0,
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true, allowUnsafeMemoryLoad: true }),
    ).resolves.toBeUndefined();

    const parsedCalibrationKeys = getCalibrationRecordSpy.mock.calls.flatMap(([key]) => {
      if (typeof key !== 'string') {
        return [];
      }

      try {
        return [JSON.parse(key)];
      } catch {
        return [];
      }
    });
    expect(parsedCalibrationKeys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hasMmproj: true }),
      ]),
    );

    getCalibrationRecordSpy.mockRestore();
  });

  it('credits recently unloaded model memory for load decisions without persisting it into calibration budget', async () => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();

    const totalMemoryBytes = 8_000_000_000;
    const oldModelSizeBytes = 500_000_000;
    const newModelSizeBytes = 1_700_000_000;
    const rawBudgetBytesAfterOldUnload = 700_000_000;
    const syntheticBudgetBytesAfterOldUnload = 2_700_000_000;
    const getCalibrationRecordSpy = jest
      .spyOn(registry, 'getCalibrationRecord')
      .mockReturnValue(undefined);
    const saveCalibrationRecordSpy = jest
      .spyOn(registry, 'saveCalibrationRecord')
      .mockImplementation(() => undefined);
    const beforeOldLoadSnapshot = {
      timestampMs: Date.now(),
      platform: 'android' as const,
      totalBytes: totalMemoryBytes,
      availableBytes: 5_000_000_000,
      freeBytes: 2_000_000_000,
      usedBytes: totalMemoryBytes - 5_000_000_000,
      appUsedBytes: 400_000_000,
      appResidentBytes: 400_000_000,
      appPssBytes: 400_000_000,
      lowMemory: false,
      pressureLevel: 'normal' as const,
      thresholdBytes: 200_000_000,
    };
    const afterOldLoadSnapshot = {
      ...beforeOldLoadSnapshot,
      availableBytes: 900_000_000,
      usedBytes: totalMemoryBytes - 900_000_000,
      appUsedBytes: 2_400_000_000,
      appResidentBytes: 2_400_000_000,
      appPssBytes: 2_400_000_000,
    };

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (registry.getModel as jest.Mock).mockImplementation((modelId: string) => ({
      id: modelId,
      localPath: modelId === 'test/old-model' ? 'old-model.gguf' : 'new-model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: modelId === 'test/old-model' ? oldModelSizeBytes : newModelSizeBytes,
    }));
    (FileSystem.getInfoAsync as jest.Mock)
      .mockResolvedValueOnce({ exists: true, size: oldModelSizeBytes })
      .mockResolvedValueOnce({ exists: true, size: newModelSizeBytes });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 2048,
      gpuLayers: 0,
      kvCacheType: 'f16',
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      'general.architecture': 'llama',
      'general.type': 'model',
      n_layers: 32,
      n_head_kv: 8,
      n_embd_head_k: 128,
      n_embd_head_v: 128,
    });
    (getFreshMemorySnapshot as jest.Mock)
      .mockResolvedValueOnce(beforeOldLoadSnapshot)
      .mockResolvedValueOnce({ ...afterOldLoadSnapshot, timestampMs: beforeOldLoadSnapshot.timestampMs + 50 })
      .mockResolvedValueOnce(afterOldLoadSnapshot)
      .mockResolvedValueOnce(afterOldLoadSnapshot)
      .mockResolvedValueOnce(afterOldLoadSnapshot);

    await expect(llmEngineService.load('test/old-model', { forceReload: true })).resolves.toBeUndefined();
    const initialUsage = llmEngineService.getActiveModelUsage('test/old-model');
    expect(initialUsage).toMatchObject({
      ramIncreaseBytes: 2_000_000_000, ramIncreasePhase: 'load', fileBytes: oldModelSizeBytes,
    });
    expect(initialUsage?.estimatedRamBytes).toBeGreaterThan(oldModelSizeBytes);
    expect(initialUsage?.estimatedRamBytes).not.toBe(initialUsage?.ramIncreaseBytes);
    expect(llmEngineService.getActiveModelUsage('test/new-model')).toBeNull();
    await expect(llmEngineService.load('test/new-model')).resolves.toBeUndefined();
    expect(llmEngineService.getActiveModelUsage('test/old-model')).toBeNull();
    const nextUsage = llmEngineService.getActiveModelUsage('test/new-model');
    expect(nextUsage?.fileBytes).toBe(newModelSizeBytes);
    expect(nextUsage?.ramIncreaseBytes).toBeNull();
    expect(nextUsage?.ramIncreasePhase).toBeNull();
    expect(nextUsage?.estimatedRamBytes).toBeGreaterThan(newModelSizeBytes);

    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: expect.stringContaining('new-model.gguf'),
      }),
      expect.any(Function),
    );

    await llmEngineService.unload();
    expect(llmEngineService.getActiveModelUsage('test/new-model')).toBeNull();

    const newModelCalibrationRecord = saveCalibrationRecordSpy.mock.calls
      .map(([record]) => record)
      .find((record) => {
        try {
          const parsedKey = JSON.parse(record.key) as { verifiedFileSizeBytes?: number };
          return parsedKey.verifiedFileSizeBytes === newModelSizeBytes;
        } catch {
          return false;
        }
      });

    expect(newModelCalibrationRecord).toBeDefined();
    expect(newModelCalibrationRecord?.learnedSafeBudgetBytes).toBe(rawBudgetBytesAfterOldUnload);
    expect(newModelCalibrationRecord?.learnedSafeBudgetBytes).toBeLessThan(syntheticBudgetBytesAfterOldUnload);

    getCalibrationRecordSpy.mockRestore();
    saveCalibrationRecordSpy.mockRestore();
  });

  it.each([
    { missingSnapshot: 'before' as const },
    { missingSnapshot: 'after' as const },
  ])('does not credit recently unloaded model memory when the $missingSnapshot unload snapshot is missing', async ({ missingSnapshot }) => {
    await llmEngineService.unload().catch(() => undefined);
    jest.clearAllMocks();

    const totalMemoryBytes = 8_000_000_000;
    const oldModelSizeBytes = 500_000_000;
    const newModelSizeBytes = 1_700_000_000;
    const beforeOldLoadSnapshot = {
      timestampMs: Date.now(),
      platform: 'android' as const,
      totalBytes: totalMemoryBytes,
      availableBytes: 5_000_000_000,
      freeBytes: 2_000_000_000,
      usedBytes: totalMemoryBytes - 5_000_000_000,
      appUsedBytes: 400_000_000,
      appResidentBytes: 400_000_000,
      appPssBytes: 400_000_000,
      lowMemory: false,
      pressureLevel: 'normal' as const,
      thresholdBytes: 200_000_000,
    };
    const afterOldLoadSnapshot = {
      ...beforeOldLoadSnapshot,
      availableBytes: 900_000_000,
      usedBytes: totalMemoryBytes - 900_000_000,
      appUsedBytes: 2_400_000_000,
      appResidentBytes: 2_400_000_000,
      appPssBytes: 2_400_000_000,
    };
    const afterOldUnloadSnapshot = {
      ...beforeOldLoadSnapshot,
      availableBytes: 700_000_000,
      freeBytes: 700_000_000,
      usedBytes: totalMemoryBytes - 700_000_000,
      appUsedBytes: 2_350_000_000,
      appResidentBytes: 2_350_000_000,
      appPssBytes: 2_350_000_000,
    };

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (registry.getModel as jest.Mock).mockImplementation((modelId: string) => ({
      id: modelId,
      localPath: modelId === 'test/old-model' ? 'old-model.gguf' : 'new-model.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      size: modelId === 'test/old-model' ? oldModelSizeBytes : newModelSizeBytes,
    }));
    (FileSystem.getInfoAsync as jest.Mock)
      .mockResolvedValueOnce({ exists: true, size: oldModelSizeBytes })
      .mockResolvedValueOnce({ exists: true, size: newModelSizeBytes });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValue({
      contextSize: 2048,
      gpuLayers: 0,
      kvCacheType: 'f16',
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      'general.architecture': 'llama',
      'general.type': 'model',
      n_layers: 32,
      n_head_kv: 8,
      n_embd_head_k: 128,
      n_embd_head_v: 128,
    });
    (getFreshMemorySnapshot as jest.Mock)
      .mockResolvedValueOnce(beforeOldLoadSnapshot)
      .mockResolvedValueOnce(afterOldLoadSnapshot)
      .mockResolvedValueOnce(missingSnapshot === 'before' ? null : afterOldLoadSnapshot)
      .mockResolvedValueOnce(missingSnapshot === 'after' ? null : afterOldUnloadSnapshot)
      .mockResolvedValueOnce(afterOldUnloadSnapshot);

    await expect(llmEngineService.load('test/old-model', { forceReload: true })).resolves.toBeUndefined();

    jest.clearAllMocks();

    await expect(llmEngineService.load('test/new-model')).rejects.toMatchObject({
      code: 'model_memory_insufficient',
    });

    expect(llamaRn.releaseAllLlama).toHaveBeenCalledTimes(1);
    expect(llamaRn.initLlama).not.toHaveBeenCalled();
  });

  it('clamps context size to fit within current memory limits without forcing safe mode', async () => {
    const totalMemoryBytes = 8_000_000_000;
    const availableBytes = 1_700_000_000;
    const modelSizeBytes = 2_000_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });
    (getModelLoadParametersForModel as jest.Mock).mockReturnValueOnce({
      contextSize: 4096,
      gpuLayers: 12,
      kvCacheType: 'f16',
    });
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: totalMemoryBytes,
      availableBytes,
      freeBytes: availableBytes,
      usedBytes: totalMemoryBytes - availableBytes,
      appUsedBytes: 500_000_000,
      appResidentBytes: 500_000_000,
      appPssBytes: 400_000_000,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 0,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      n_layers: 32,
      n_head_kv: 8,
      n_embd_head_k: 128,
      n_embd_head_v: 128,
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true }),
    ).resolves.toBeUndefined();

    const safeLimits = llmEngineService.getSafeModeLoadLimits();
    expect(safeLimits).toBeNull();

    expect(llamaRn.initLlama).toHaveBeenCalledWith(
      expect.objectContaining({
        n_ctx: expect.any(Number),
        n_gpu_layers: 12,
      }),
      expect.any(Function),
    );
    expect(llmEngineService.getContextSize()).toBeLessThan(4096);
    expect(llmEngineService.getContextSize()).toBeGreaterThan(512);
  });

  it('blocks unsafe loads when minimum safe mode still exceeds memory budget', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const modelSizeBytes = 5_000_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: totalMemoryBytes,
      availableBytes: 900_000_000,
      freeBytes: 700_000_000,
      usedBytes: totalMemoryBytes - 900_000_000,
      appUsedBytes: 500_000_000,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 250_000_000,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      n_layers: 2,
      n_head_kv: 4,
      n_embd_head_k: 8,
      n_embd_head_v: 8,
      sliding_window: 64,
    });

    await expect(
      llmEngineService.load('test/model', { forceReload: true, allowUnsafeMemoryLoad: true }),
    ).rejects.toMatchObject({
      code: 'model_memory_insufficient',
      details: expect.objectContaining({
        allowUnsafeMemoryLoad: true,
        requestedLoadProfile: expect.objectContaining({
          contextTokens: expect.any(Number),
          gpuLayers: expect.any(Number),
        }),
        safeLoadProfile: expect.objectContaining({
          contextTokens: 512,
          gpuLayers: 0,
        }),
        safeMemoryFit: expect.objectContaining({
          decision: expect.any(String),
          confidence: expect.any(String),
          requiredBytes: expect.any(Number),
          effectiveBudgetBytes: expect.any(Number),
        }),
      }),
    });

    expect(llamaRn.initLlama).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalledWith({ activeModelId: 'test/model' });
  });

  it('includes KV-cache bytes in model-load diagnostics when GGUF metadata is available', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const modelSizeBytes = 1_000_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: totalMemoryBytes,
      availableBytes: 100_000_000,
      freeBytes: 100_000_000,
      usedBytes: totalMemoryBytes - 100_000_000,
      appUsedBytes: 250_000_000,
      lowMemory: false,
      pressureLevel: 'warning',
      thresholdBytes: 0,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      n_layers: 2,
      n_head_kv: 4,
      n_embd_head_k: 8,
      n_embd_head_v: 8,
      sliding_window: 64,
    });

    const thrown = await llmEngineService.load('test/model', { forceReload: true }).catch((error) => error);

    expect(thrown).toMatchObject({
      code: 'model_memory_warning',
      details: expect.objectContaining({
        memoryFit: expect.objectContaining({
          breakdown: expect.objectContaining({
            kvCacheBytes: expect.any(Number),
          }),
        }),
      }),
    });
    expect(thrown.details.memoryFit.breakdown.kvCacheBytes).toBeGreaterThan(0);
    expect(llmEngineService.getState()).toMatchObject({
      status: EngineStatus.IDLE, blockedLoadModelId: 'test/model',
    });
    await llmEngineService.unload();
    expect(llmEngineService.getState().blockedLoadModelId).toBeUndefined();
  });

  it('keeps model-load diagnostics free of raw paths and full memory snapshots', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const modelSizeBytes = 1_700_000_000;

    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: modelSizeBytes,
    });
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: totalMemoryBytes,
      availableBytes: 2_500_000_000,
      freeBytes: 1_500_000_000,
      usedBytes: totalMemoryBytes - 1_500_000_000,
      appUsedBytes: 500_000_000,
      lowMemory: true,
      pressureLevel: 'critical',
      thresholdBytes: 250_000_000,
    });
    (llamaRn.loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      n_layers: 2,
      n_head_kv: 4,
      n_embd_head_k: 8,
      n_embd_head_v: 8,
      sliding_window: 64,
    });

    const thrown = await llmEngineService.load('test/model', { forceReload: true }).catch((error) => error);

    expect(thrown).toMatchObject({
      code: 'model_memory_insufficient',
      details: expect.objectContaining({
        hasSystemMemorySnapshot: true,
        lowMemorySignal: true,
        allowUnsafeMemoryLoad: false,
        memoryFit: expect.objectContaining({
          decision: 'likely_oom',
          confidence: 'high',
        }),
      }),
    });
    expect(thrown.details).toEqual(expect.not.objectContaining({
      modelPath: expect.anything(),
      localPath: expect.anything(),
      modelId: expect.anything(),
      systemMemorySnapshot: expect.anything(),
    }));
  });

  it('uses the device total-memory budget for fitsInRam checks (not the live snapshot)', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(totalMemoryBytes);
    (getFreshMemorySnapshot as jest.Mock).mockResolvedValue({
      timestampMs: Date.now(),
      platform: 'android',
      totalBytes: totalMemoryBytes,
      availableBytes: 2_500_000_000,
      freeBytes: 1_500_000_000,
      usedBytes: totalMemoryBytes - 1_500_000_000,
      appUsedBytes: 500_000_000,
      lowMemory: false,
      pressureLevel: 'normal',
      thresholdBytes: 250_000_000,
    });

    await expect(llmEngineService.fitsInRam(1_700_000_000)).resolves.toMatchObject({
      decision: 'fits_low_confidence',
      confidence: 'low',
      budget: expect.objectContaining({
        totalMemoryBytes,
        liveAvailableBytes: undefined,
      }),
    });
    await expect(llmEngineService.fitsInRam(6_000_000_000)).resolves.toMatchObject({
      decision: 'borderline',
      confidence: 'low',
      budget: expect.objectContaining({
        totalMemoryBytes,
        liveAvailableBytes: undefined,
      }),
    });
  });

  it('returns unknown for fitsInRam checks when total-memory resolution fails', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValueOnce(new Error('E_TOTAL_MEM'));

    try {
      await expect(llmEngineService.fitsInRam(1_700_000_000)).resolves.toMatchObject({
        decision: 'unknown',
        confidence: 'low',
        budget: expect.objectContaining({
          totalMemoryBytes: 0,
          liveAvailableBytes: undefined,
        }),
      });
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('LLMEngineService backend telemetry helpers', () => {
  it('detects NPU runtime signals from devices/lib/system info', () => {
    const service: any = llmEngineService;

    expect(service.hasNpuRuntimeSignal({ devices: ['HTP 0'], gpu: false })).toBe(true);
    expect(service.hasNpuRuntimeSignal({ devices: ['something'], androidLib: 'libQNN.so', gpu: false })).toBe(true);
    expect(service.hasNpuRuntimeSignal({ devices: [], systemInfo: 'Hexagon DSP', gpu: false })).toBe(true);
    expect(service.hasNpuRuntimeSignal({ devices: ['Adreno GPU'], gpu: true, androidLib: 'libOpenCL.so' })).toBe(false);
  });

  it('resolves backend mode preferring NPU over GPU', () => {
    const service: any = llmEngineService;

    expect(service.resolveBackendMode({ devices: ['HTP 0'], gpu: true })).toBe('npu');
    expect(service.resolveBackendMode({ devices: [], gpu: true })).toBe('gpu');
    expect(service.resolveBackendMode({ devices: [], gpu: false })).toBe('cpu');
  });

  it('captures telemetry and marks requested NPU as GPU when runtime is GPU-only', () => {
    const service: any = llmEngineService;

    service.captureBackendTelemetry(
      {
        devices: ['Adreno GPU'],
        gpu: true,
        reasonNoGPU: '',
        systemInfo: 'Android',
        androidLib: 'libOpenCL.so',
      },
      { backendMode: 'npu', nGpuLayers: 12 },
      12,
    );

    expect(service.activeBackendMode).toBe('gpu');
    expect(service.actualGpuAccelerated).toBe(true);
  });

  it('does not mark NPU accelerated when reasonNoGPU is present and gpu is false', () => {
    const service: any = llmEngineService;

    service.captureBackendTelemetry(
      {
        devices: ['HTP 0'],
        gpu: false,
        reasonNoGPU: 'GPU disabled',
        systemInfo: 'QNN',
        androidLib: 'libQNN.so',
      },
      { backendMode: 'npu', nGpuLayers: 10 },
      10,
    );

    expect(service.activeBackendMode).toBe('npu');
    expect(service.actualGpuAccelerated).toBe(false);
  });
});
