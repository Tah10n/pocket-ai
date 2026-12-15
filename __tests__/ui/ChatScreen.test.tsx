import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert, Dimensions, Keyboard, Platform, StyleSheet, View } from 'react-native';
import * as keyboardInsets from '../../src/utils/androidKeyboardInsets';
import { ChatTabBarVisibilityContext } from '../../src/hooks/useChatTabBarVisibility';
import { StaticThemeProvider } from '../../src/providers/ThemeProvider';
import type { ProjectorArtifact } from '../../src/types/multimodal';
import { getThreadActiveModelId } from '../../src/types/chat';
import type { ChatDocumentAttachmentDraft } from '../../src/types/attachments';
import type { ModelLoadParameters } from '../../src/services/SettingsStore';
import type { LoadModelOptions } from '../../src/services/LLMEngineService';
import { presetManager } from '../../src/services/PresetManager';
import { getChatSearchSetup } from '../../src/hooks/useChatSearchSetup';
import { getRetrievalModelMetadata, VERIFIED_RETRIEVAL_PROFILES } from '../../src/services/DocumentRetrievalProfiles';
import { LifecycleStatus, type ModelMetadata } from '../../src/types/models';

function installedSearchModel(): ModelMetadata {
  const model = getRetrievalModelMetadata(VERIFIED_RETRIEVAL_PROFILES.find(profile => profile.role === 'embedding')!);
  return {
    ...model, lifecycleStatus: LifecycleStatus.DOWNLOADED, localPath: model.resolvedFileName,
    downloadIntegrity: { kind: 'sha256', sizeBytes: model.size!, sha256: model.sha256, checkedAt: 1 },
  };
}

jest.mock('react-native-css-interop', () => {
  const mockReact = require('react');

  return {
    createInteropElement: mockReact.createElement,
  };
});

jest.mock('@shopify/flash-list', () => {
  const mockReact = require('react');
  const { View } = require('react-native');

  return {
    FlashList: ({
      data,
      extraData,
      renderItem,
      keyExtractor,
      ItemSeparatorComponent,
      ListHeaderComponent,
      ListEmptyComponent,
      maintainVisibleContentPosition,
      contentContainerStyle,
      onContentSizeChange,
      onScroll,
      onScrollBeginDrag,
      onScrollEndDrag,
      onMomentumScrollBegin,
      onMomentumScrollEnd,
      onTouchStart,
      onTouchEnd,
      onTouchCancel,
    }: any) =>
      mockReact.createElement(
        View,
        {
          testID: 'chat-flash-list',
          data,
          extraData,
          maintainVisibleContentPosition,
          contentContainerStyle,
          onContentSizeChange,
          onScroll,
          onScrollBeginDrag,
          onScrollEndDrag,
          onMomentumScrollBegin,
          onMomentumScrollEnd,
          onTouchStart,
          onTouchEnd,
          onTouchCancel,
        },
        data?.length > 0
          ? [
              ListHeaderComponent
                ? mockReact.createElement(mockReact.Fragment, { key: 'list-header' }, ListHeaderComponent)
                : null,
              ...data.map((item: any, index: number) =>
                mockReact.createElement(
                  mockReact.Fragment,
                  { key: keyExtractor ? keyExtractor(item, index) : index },
                  renderItem({ item, index }),
                  index < data.length - 1 && ItemSeparatorComponent
                    ? mockReact.createElement(ItemSeparatorComponent)
                    : null,
                ),
              ),
            ]
          : ListEmptyComponent
            ? mockReact.createElement(ListEmptyComponent)
            : null,
      ),
  };
});

jest.mock('@react-navigation/bottom-tabs', () => ({
  useBottomTabBarHeight: () => 0,
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({
    canGoBack: () => false,
    back: jest.fn(),
    navigate: mockRouterNavigate,
    push: mockRouterPush,
  }),
}));

beforeAll(() => {
  global.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  }) as typeof global.requestAnimationFrame;
  global.cancelAnimationFrame = ((_: number) => {}) as typeof global.cancelAnimationFrame;
});

const mockRegenerateFromUserMessage = jest.fn();
const mockSupportsChatComparison = jest.fn(() => true);
const mockAppendUserMessage = jest.fn();
const mockDeleteMessage = jest.fn();
const mockStop = jest.fn();
const mockCreateSummaryPlaceholder = jest.fn();
const mockRouterNavigate = jest.fn();
const mockRouterPush = jest.fn();
const mockRunBackendAutotune = jest.fn();
const mockGetRecommendedGpuLayers = jest.fn(() => new Promise<number>(() => {}));
const mockGetRecommendedLoadProfile = jest.fn<Promise<{ recommendedGpuLayers: number; gpuLayersCeiling: number }>, [string | null]>(() =>
  mockGetRecommendedGpuLayers().then((recommendedGpuLayers) => ({
    recommendedGpuLayers,
    gpuLayersCeiling: 512,
  })),
);
const mockLoadModel = jest.fn().mockResolvedValue(undefined);
let mockEffectiveLoadParams: ModelLoadParameters | null = null;
const mockRetryThinkingCapabilityDetection = jest.fn().mockResolvedValue(undefined);
const mockGetTotalMemory = jest.fn().mockResolvedValue(8 * 1024 * 1024 * 1024);
const mockRefreshModelMetadata = jest.fn((model) => Promise.resolve(model));
const mockAttachImages = jest.fn();
const mockRemoveAttachmentDraft = jest.fn();
const mockClearAttachmentDrafts = jest.fn();
const mockClearFailedAttachmentDrafts = jest.fn();
const mockCommitAttachmentDrafts = jest.fn();
const mockConsumeAttachmentDrafts = jest.fn();
const mockRestoreAttachmentDrafts = jest.fn();
const mockDiscardAttachmentDrafts = jest.fn();
const mockUseChatImageAttachments = jest.fn();
const mockAttachDocuments = jest.fn();
const mockRemoveDocumentAttachmentDraft = jest.fn();
const mockClearDocumentDrafts = jest.fn();
const mockClearFailedDocumentDrafts = jest.fn();
const mockConsumeDocumentDrafts = jest.fn();
const mockRestoreDocumentDrafts = jest.fn();
const mockDiscardDocumentDrafts = jest.fn();
const mockUseChatDocumentAttachments = jest.fn();
let lastPresetSelectorProps: any = null;
let lastModelParametersSheetProps: any = null;
let lastErrorReportSheetProps: any = null;
let lastChatHeaderProps: any = null;
let lastChatInputBarProps: any = null;
let mockIsStoppingGeneration = false;
let mockIsPreparingDocuments = false;
const mockHasPendingDocumentPreparation = () => mockIsPreparingDocuments;
const mockStartNewChat = jest.fn(() => {
  require('../../src/store/chatStore').useChatStore.getState().setActiveThread(null);
});
  let mockSafeModeLoadLimits: {
    maxContextTokens: number;
    requestedGpuLayers: number;
    loadedGpuLayers: number;
  } | null = null;
let mockLoadedContextSize: number | null = null;
let mockLoadedGpuLayers: number | null = null;

const reactI18nextMock = jest.requireMock('react-i18next') as {
  __setTranslationOverride: (key: string, value: string, nextLanguage?: string) => void;
  __resetTranslations: () => void;
};

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}
let hardwareStatusListener: ((status: any) => void) | null = null;
let mockHardwareBannerInputs = {
  showLowMemoryWarning: false,
  showThermalWarning: false,
  thermalState: 'nominal',
};
let mockEngineState: {
  activeModelId: string | null;
  blockedLoadModelId?: string;
  auxiliaryOperation?: boolean;
  autotuneOwnerModelId?: string | null;
  auxiliaryRestoreError?: string;
  loadProgress?: number;
  status: string;
  diagnostics?: {
    backendMode: 'cpu' | 'gpu' | 'npu' | 'unknown';
    backendDevices: string[];
    reasonNoGPU?: string;
    systemInfo?: string;
    androidLib?: string;
    requestedGpuLayers?: number;
    loadedGpuLayers?: number;
    actualGpuAccelerated?: boolean;
    contextRecoveryStatus?: 'idle' | 'required' | 'recovering' | 'failed';
  };
} = {
  activeModelId: 'author/model-q4',
  status: 'ready',
};

jest.mock('../../src/hooks/useLLMEngine', () => ({
  useLLMEngine: () => ({
    state: mockEngineState,
    loadModel: async (modelId: string, options?: any) => {
      await mockLoadModel(modelId, options);
      const { getModelLoadParametersForModel } = jest.requireActual('../../src/services/SettingsStore');
      mockEffectiveLoadParams = { ...getModelLoadParametersForModel(modelId), ...options?.loadParamsOverride };
      mockEngineState = {
        ...mockEngineState,
        activeModelId: modelId,
        status: 'ready',
      };
    },
  }),
}));

jest.mock('../../src/hooks/useChatImageAttachments', () => ({
  useChatImageAttachments: (options: any) => mockUseChatImageAttachments(options),
}));

jest.mock('../../src/hooks/useChatDocumentAttachments', () => ({
  useChatDocumentAttachments: (options: any) => mockUseChatDocumentAttachments(options),
}));

jest.mock('../../src/services/AndroidQaLocalTools', () => {
  const evidence = { status: 'idle', phase: 'idle', steps: [] };
  return {
    getAndroidQaLocalToolsEvidence: () => evidence,
    subscribeAndroidQaLocalTools: () => () => {},
    getAndroidQaLocalToolsHistoryMarker: () => '{}',
    subscribeAndroidQaLocalToolsHistory: () => () => {},
    runAndroidQaLocalTools: jest.fn().mockResolvedValue(undefined),
  };
});

jest.mock('../../src/services/LLMEngineService', () => ({
  llmEngineService: {
    supportsChatComparison: () => mockSupportsChatComparison(),
    ensurePersistedCapabilitySnapshot: (model: any) => {
      if (!model) {
        return null;
      }

      const snapshotLayerCount = typeof model?.capabilitySnapshot?.modelLayerCount === 'number'
        ? model.capabilitySnapshot.modelLayerCount
        : null;
      const ggufLayerCount = typeof model?.gguf?.nLayers === 'number' ? model.gguf.nLayers : null;
      const modelLayerCount = snapshotLayerCount ?? ggufLayerCount;
      const snapshotCeiling = typeof model?.capabilitySnapshot?.gpuLayersCeiling === 'number'
        ? model.capabilitySnapshot.gpuLayersCeiling
        : null;
      const gpuLayersCeiling = snapshotCeiling ?? modelLayerCount ?? 512;

      return { modelLayerCount, gpuLayersCeiling };
    },
    getRecommendedLoadProfile: (modelId: string | null) => mockGetRecommendedLoadProfile(modelId),
    getRecommendedGpuLayers: () => mockGetRecommendedGpuLayers(),
    getState: () => mockEngineState,
    getEffectiveLoadParameters: () => {
      const { getModelLoadParametersForModel } = jest.requireActual('../../src/services/SettingsStore');
      return mockEffectiveLoadParams ?? getModelLoadParametersForModel(mockEngineState.activeModelId);
    },
    applyLoadProfileTransaction: async (modelId: string, options: LoadModelOptions, isCurrent: () => boolean) => {
      if (!isCurrent()) throw new Error('Stale load profile selection');
      await mockLoadModel(modelId, options);
      if (!isCurrent()) throw new Error('Stale load profile selection');
      const { getModelLoadParametersForModel } = jest.requireActual('../../src/services/SettingsStore');
      mockEffectiveLoadParams = { ...(options.loadParamsMode === 'replace' ? getModelLoadParametersForModel(null) : getModelLoadParametersForModel(modelId)), ...options.loadParamsOverride };
      mockEngineState = { ...mockEngineState, activeModelId: modelId, status: 'ready' };
      return mockEffectiveLoadParams;
    },
    load: async (modelId: string, options?: any) => {
      await mockLoadModel(modelId, options);
      const { getModelLoadParametersForModel } = jest.requireActual('../../src/services/SettingsStore');
      mockEffectiveLoadParams = { ...getModelLoadParametersForModel(modelId), ...options?.loadParamsOverride };
      mockEngineState = {
        ...mockEngineState,
        activeModelId: modelId,
        status: 'ready',
      };
    },
    retryThinkingCapabilityDetection: (modelId: string) => mockRetryThinkingCapabilityDetection(modelId),
    getSafeModeLoadLimits: () => mockSafeModeLoadLimits,
    getContextSize: () => {
      if (typeof mockLoadedContextSize === 'number') {
        return mockLoadedContextSize;
      }

      const { getSettings } = require('../../src/services/SettingsStore');
      if (!mockEngineState.activeModelId) {
        return 4096;
      }

      return getSettings().modelLoadParamsByModelId?.[mockEngineState.activeModelId]?.contextSize ?? 4096;
    },
    getLoadedGpuLayers: () => {
      if (typeof mockLoadedGpuLayers === 'number') {
        return mockLoadedGpuLayers;
      }

      const { getSettings } = require('../../src/services/SettingsStore');
      if (!mockEngineState.activeModelId) {
        return null;
      }

      return getSettings().modelLoadParamsByModelId?.[mockEngineState.activeModelId]?.gpuLayers ?? null;
    },
  },
}));

jest.mock('react-native-device-info', () => ({
  getTotalMemory: () => mockGetTotalMemory(),
}));

jest.mock('../../src/services/ModelCatalogService', () => ({
  modelCatalogService: {
    refreshModelMetadata: (model: any) => mockRefreshModelMetadata(model),
  },
}));

jest.mock('@/services/InferenceAutotuneService', () => ({
  inferenceAutotuneService: {
    runBackendAutotune: (...args: any[]) => mockRunBackendAutotune(...args),
  },
}));

jest.mock('../../src/components/ui/ChatHeader', () => {
  const mockReact = require('react');
  const { Text, Pressable, View } = require('react-native');

  return {
    ChatHeader: ({
      androidContentBlurTargetRef,
      onToggleActions,
      onMoveInput,
      actionsExpanded,
      title,
      canStartNewChat,
      onStartNewChat,
      statusLabel,
      presetLabel,
      modelLabel,
      onOpenPresetSelector,
      canOpenPresetSelector,
      modelSelectable,
      onOpenModelSelector,
      canOpenModelSelector,
      onOpenModelControls,
      canOpenModelControls,
    }: any) => {
      lastChatHeaderProps = {
        androidContentBlurTargetRef,
        title,
        canStartNewChat,
        onStartNewChat,
        statusLabel,
        presetLabel,
        modelLabel,
        onOpenPresetSelector,
        canOpenPresetSelector,
        modelSelectable,
        onOpenModelSelector,
        canOpenModelSelector,
        onOpenModelControls,
        canOpenModelControls,
      };

      return mockReact.createElement(
        View,
        null,
        mockReact.createElement(Text, null, title),
        onToggleActions ? mockReact.createElement(Pressable, {
          testID: 'chat-header-actions', onPress: onToggleActions, accessibilityState: { expanded: actionsExpanded },
        }) : null,
        onMoveInput ? mockReact.createElement(Pressable, {
          testID: 'chat-move-input', onPress: onMoveInput,
        }) : null,
        presetLabel
          ? mockReact.createElement(
              Pressable,
              {
                testID: 'preset-button',
                onPress: onOpenPresetSelector,
                disabled: !canOpenPresetSelector,
              },
              mockReact.createElement(Text, null, presetLabel),
            )
          : null,
        modelLabel
          ? onOpenModelSelector
            ? mockReact.createElement(
                Pressable,
                {
                  testID: 'model-selector-button',
                  onPress: onOpenModelSelector,
                  disabled: !canOpenModelSelector,
                },
                mockReact.createElement(Text, null, modelLabel),
              )
            : mockReact.createElement(Text, null, modelLabel)
          : null,
        statusLabel ? mockReact.createElement(Text, null, statusLabel) : null,
        onStartNewChat
          ? mockReact.createElement(
              Pressable,
              {
                testID: 'new-chat-button',
                onPress: onStartNewChat,
                disabled: !canStartNewChat,
              },
              mockReact.createElement(Text, null, 'New chat'),
            )
          : null,
        onOpenModelControls
          ? mockReact.createElement(
              Pressable,
              {
                testID: 'model-controls-button',
                onPress: onOpenModelControls,
                disabled: !canOpenModelControls,
              },
              mockReact.createElement(Text, null, 'Model controls'),
            )
          : null,
      );
    },
  };
});

jest.mock('../../src/components/ui/ChatInputBar', () => {
  const mockReact = require('react');
  const { Alert: MockAlert, Pressable, Text, View } = require('react-native');
  const reportedErrors = new WeakSet<object>();

  return {
    markChatInputDraftConsumedError: (error: unknown) => {
      if (error && typeof error === 'object') {
        (error as { chatInputDraftConsumed?: true }).chatInputDraftConsumed = true;
      }
      return error;
    },
    markChatInputErrorReported: (error: unknown) => {
      if (error && typeof error === 'object') {
        reportedErrors.add(error);
      }
      return error;
    },
    ChatInputBar: (props: any) => {
      const {
        isSending,
        onStopGeneration,
        onSendMessage,
        modeLabel,
        attachmentsTray,
      } = props;
      lastChatInputBarProps = {
        ...props,
      };

      return mockReact.createElement(
        View,
        { testID: 'chat-input-bar' },
        modeLabel ? mockReact.createElement(Text, null, modeLabel) : null,
        attachmentsTray ?? null,
        mockReact.createElement(
          Pressable,
          {
            testID: 'send-button',
            onPress: async () => {
              try {
                await onSendMessage('Edited from test');
              } catch (error) {
                if (!error || typeof error !== 'object' || !reportedErrors.has(error)) {
                  MockAlert.alert('chat.sendErrorTitle', 'generic send error');
                }
              }
            },
          },
          mockReact.createElement(Text, null, 'Send'),
        ),
        isSending
          ? mockReact.createElement(
              Pressable,
              { testID: 'stop-button', onPress: onStopGeneration },
              mockReact.createElement(Text, null, 'Stop'),
            )
          : null,
      );
    },
  };
});

jest.mock('../../src/components/ui/ChatMessageBubble', () => {
  const mockReact = require('react');
  const { Pressable, Text, View } = require('react-native');

  return {
    ChatMessageBubble: ({ id, content, canDelete, canRegenerate, onRegenerate, onDelete, canSpeak, onSpeak, isCurrentStop }: any) =>
      mockReact.createElement(
        View,
        { testID: isCurrentStop ? `current-stop-${id}` : undefined },
        mockReact.createElement(Text, null, content),
        canSpeak && onSpeak
          ? mockReact.createElement(Pressable, { testID: `speak-message-${id}`, onPress: () => onSpeak(id) })
          : null,
        canRegenerate && onRegenerate
          ? mockReact.createElement(
              Pressable,
              { testID: `regenerate-message-${id}`, onPress: () => onRegenerate(id) },
              mockReact.createElement(Text, null, 'Regenerate message'),
            )
          : null,
        canDelete && onDelete
          ? mockReact.createElement(
              Pressable,
              { testID: `delete-message-${id}`, onPress: () => onDelete(id) },
              mockReact.createElement(Text, null, 'Delete message'),
            )
          : null,
      ),
  };
});

jest.mock('@/components/ui/PresetSelectorSheet', () => {
  const mockReact = require('react');
  const { Pressable, Text, View } = require('react-native');

  return {
    PresetSelectorSheet: (props: any) => {
      lastPresetSelectorProps = props;
      const { visible, canSelect, onSelectPreset } = props;
      return visible
        ? mockReact.createElement(
            View,
            { testID: 'preset-selector' },
            mockReact.createElement(
              Pressable,
              {
                testID: 'preset-option-default',
                disabled: canSelect === false,
                onPress: () => onSelectPreset(null),
              },
              mockReact.createElement(Text, null, 'Default preset'),
            ),
            mockReact.createElement(
              Pressable,
              {
                testID: 'preset-option-preset-2',
                disabled: canSelect === false,
                onPress: () => onSelectPreset('preset-2'),
              },
              mockReact.createElement(Text, null, 'Preset 2'),
            ),
          )
        : null;
    },
  };
});

jest.mock('@/components/ui/ModelParametersSheet', () => {
  const mockReact = require('react');
  const { Pressable, Text, View } = require('react-native');

  return {
    ModelParametersSheet: (props: any) => {
      lastModelParametersSheetProps = props;
      const { visible, onReset, onResetParamField, onChangeParams, loadParamsDraft } = props;
      return visible
        ? mockReact.createElement(
            View,
            { testID: 'model-parameters-sheet' },
            mockReact.createElement(Text, { testID: 'context-size-value' }, String(loadParamsDraft.contextSize)),
            mockReact.createElement(
              Pressable,
              {
                testID: 'set-medium-reasoning-effort-button',
                onPress: () => onChangeParams({ reasoningEffort: 'medium' }),
              },
              mockReact.createElement(Text, null, 'Set medium reasoning effort'),
            ),
            mockReact.createElement(
              Pressable,
              {
                testID: 'reset-top-p-button',
                onPress: () => onResetParamField('topP'),
              },
              mockReact.createElement(Text, null, 'Reset Top-P'),
            ),
            mockReact.createElement(
              Pressable,
              {
                testID: 'reset-all-button',
                onPress: onReset,
              },
              mockReact.createElement(Text, null, 'Reset all'),
            ),
          )
        : null;
    },
  };
});

jest.mock('@/components/ui/ErrorReportSheet', () => {
  const mockReact = require('react');
  const { Text, View } = require('react-native');

  return {
    ErrorReportSheet: (props: any) => {
      lastErrorReportSheetProps = props;
      return props.visible
        ? mockReact.createElement(View, { testID: 'error-report-sheet' }, mockReact.createElement(Text, null, 'Error report'))
        : null;
    },
  };
});

jest.mock('@/components/ui/box', () => {
  const mockReact = require('react');
  const { View } = require('react-native');

  return {
    Box: ({ children, className: _className, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('@/components/ui/text', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');

  return {
    composeTextRole: (_role: string, className?: string) => className ?? '',
    Text: ({ children, testID, accessibilityLiveRegion, role }: any) =>
      mockReact.createElement(Text, { testID, accessibilityLiveRegion, role }, children),
  };
});

jest.mock('@/components/ui/pressable', () => {
  const mockReact = require('react');
  const { Pressable } = require('react-native');

  return {
    Pressable: ({ children, ...props }: any) => mockReact.createElement(Pressable, props, children),
  };
});

jest.mock('../../src/hooks/useChatSession', () => ({
  useChatSession: () => ({
    activeThread: require('../../src/store/chatStore').useChatStore.getState().getActiveThread(),
    messages: require('../../src/store/chatStore').useChatStore.getState().getActiveThread()?.messages ?? [],
    messageListRevision: require('../../src/store/chatStore').useChatStore.getState().streamingRevision,
    isGenerating: require('../../src/store/chatStore').useChatStore.getState().getActiveThread()?.status === 'generating',
    isStoppingGeneration: mockIsStoppingGeneration,
    isPreparingDocuments: mockIsPreparingDocuments,
    hasPendingDocumentPreparation: mockHasPendingDocumentPreparation,
    shouldOfferSummary: Boolean(
      require('../../src/store/chatStore').useChatStore
        .getState()
        .getActiveThread()
        ?.messages?.length > 24,
    ),
    truncatedMessageCount: Math.max(
      (require('../../src/store/chatStore').useChatStore.getState().getActiveThread()?.messages?.length ?? 0) - 24,
      0,
    ),
    appendUserMessage: mockAppendUserMessage,
    deleteMessage: mockDeleteMessage,
    deleteThread: jest.fn(),
    stopGeneration: mockStop,
    regenerateFromUserMessage: mockRegenerateFromUserMessage,
    createSummaryPlaceholder: mockCreateSummaryPlaceholder,
    startNewChat: mockStartNewChat,
  }),
  resolvePresetSnapshot: (presetId: string | null) => {
    if (presetId === 'preset-2') {
      return {
        id: 'preset-2',
        name: 'Research Analyst',
        systemPrompt: 'Organize findings clearly.',
      };
    }

    if (presetId === 'preset-1') {
      return {
        id: 'preset-1',
        name: 'Helpful Assistant',
        systemPrompt: 'Be concise.',
      };
    }

    return {
      id: null,
      name: 'Default',
      systemPrompt: 'You are a helpful AI assistant.',
    };
  },
}));

jest.mock('../../src/services/ChatGenerationService', () => {
  const actual = jest.requireActual('../../src/services/ChatGenerationService');
  return {
    ...actual,
    hasActiveChatGenerationWork: () => (
      mockIsPreparingDocuments || actual.hasActiveChatGenerationWork()
    ),
  };
});

jest.mock('../../src/services/HardwareListenerService', () => ({
  hardwareListenerService: {
    getCurrentStatus: () => ({
      isLowMemory: false,
      isConnected: true,
      networkType: 'wifi',
      thermalState: 'nominal',
    }),
    subscribe: (listener: (status: any) => void) => {
      hardwareStatusListener = listener;
      listener({
        isLowMemory: false,
        isConnected: true,
        networkType: 'wifi',
        thermalState: 'nominal',
      });
      return jest.fn();
    },
  },
  getChatHardwareBannerInputs: () => mockHardwareBannerInputs,
}));

const {
  ChatScreen,
  getFlashListAutoScrollBottomThreshold,
  getNextShouldStickToBottom,
  getAndroidFloatingComposerBottomOffset,
  getAndroidKeyboardOverlapCompensation,
  getAndroidKeyboardSpacerHeight,
  getAndroidKeyboardTopY,
  getChatListBottomChromeInset,
  getChatWarmupBannerBottomOffset,
  handleAndroidBackNavigation,
  isAndroidKeyboardMeasurementCurrent,
  resolveFallbackMultimodalReadiness,
  shouldRenderAndroidKeyboardSpacer,
  shouldFloatAndroidComposerOverContent,
} = require('../../src/ui/screens/ChatScreen');
const { useChatStore } = require('../../src/store/chatStore');
const {
  getGenerationParametersForModel,
  getSettings,
  UNKNOWN_MODEL_GPU_LAYERS_CEILING,
  updateSettings,
} = require('../../src/services/SettingsStore');
const { registry } = require('../../src/services/LocalStorageRegistry');
const { AppError } = require('../../src/services/AppError');
const { buildModelCapabilitySnapshot } = require('../../src/utils/modelCapabilities');
const { buildProjectorArtifactId } = require('../../src/utils/modelProjectors');
const {
  recordAndroidQaPreparedGenerationEvidence,
  resetAndroidQaGenerationEvidenceForTests,
} = require('../../src/services/AndroidQaGenerationEvidence');
const VERIFIED_LOCAL_SHA256 = 'f'.repeat(64);
const copiedDraftImageAttachment = {
  id: 'draft-image-1',
  pickerUri: 'ph://library-image-1',
  previewUri: 'test-dir/chat-attachments/draft-image-1.jpg',
  localUri: 'test-dir/chat-attachments/draft-image-1.jpg',
  pathCategory: 'chat_attachment',
  mediaType: 'image/jpeg',
  fileName: 'draft-image-1.jpg',
  size: 123_456,
  width: 1024,
  height: 768,
  copyStatus: 'copied',
};
const consumedDraftImageAttachment = {
  ...copiedDraftImageAttachment,
  id: 'consumed-draft-image-1',
  localUri: 'test-dir/chat-attachments/consumed-draft-image-1.jpg',
  previewUri: 'test-dir/chat-attachments/consumed-draft-image-1.jpg',
  fileName: 'consumed-draft-image-1.jpg',
};
const secondConsumedDraftImageAttachment = {
  ...copiedDraftImageAttachment,
  id: 'consumed-draft-image-2',
  localUri: 'test-dir/chat-attachments/consumed-draft-image-2.jpg',
  previewUri: 'test-dir/chat-attachments/consumed-draft-image-2.jpg',
  fileName: 'consumed-draft-image-2.jpg',
};
const failedDraftImageAttachment = {
  pickerUri: 'ph://library-image-failed',
  previewUri: 'ph://library-image-failed',
  mediaType: 'image/jpeg',
  copyStatus: 'failed',
  errorReason: 'copy_failed',
};

function createVisionProjector(overrides: Partial<ProjectorArtifact> = {}): ProjectorArtifact {
  return {
    id: 'author/model-q4-mmproj',
    ownerModelId: 'author/model-q4',
    repoId: 'author/model-q4',
    fileName: 'mmproj.gguf',
    downloadUrl: 'https://example.com/mmproj.gguf',
    size: 32 * 1024 * 1024,
    localPath: 'author-model-q4-mmproj.gguf',
    lifecycleStatus: 'downloaded',
    matchStatus: 'matched',
    ...overrides,
  };
}

function getCanonicalVisionProjectorId(projector = createVisionProjector()): string {
  return buildProjectorArtifactId({
    repoId: projector.repoId,
    hfRevision: projector.hfRevision,
    ownerVariantId: projector.ownerVariantId,
    fileName: projector.fileName,
  });
}

function createVisionModel(overrides: Record<string, unknown> = {}) {
  return {
    id: 'author/model-q4',
    name: 'Vision model',
    author: 'Test',
    size: 512 * 1024 * 1024,
    localPath: 'author-model-q4.gguf',
    lifecycleStatus: 'downloaded',
    chatModalities: ['text', 'vision'],
    ...overrides,
  };
}

function createReadyVisionModel(overrides: Record<string, unknown> = {}) {
  const projector = createVisionProjector();

  return createVisionModel({
    selectedProjectorId: projector.id,
    projectorCandidates: [projector],
    multimodalReadiness: {
      modelId: 'author/model-q4',
      status: 'ready',
      projectorId: projector.id,
      support: ['vision'],
      checkedAt: 1,
    },
    ...overrides,
  });
}

function setImageOnlyRegenerateThread() {
  useChatStore.setState({
    threads: {
      'thread-1': {
        ...useChatStore.getState().threads['thread-1'],
        messages: [
          {
            id: 'message-image-only',
            role: 'user',
            content: '',
            attachments: [{
              id: 'attachment-image-only',
              threadId: 'thread-1',
              messageId: 'message-image-only',
              localUri: 'test-dir/chat-attachments/image-only.jpg',
              pathCategory: 'chat_attachment',
              mediaType: 'image/jpeg',
              fileName: 'image-only.jpg',
              size: 123_456,
              source: 'photo_library',
              createdAt: 1,
            }],
            createdAt: 1,
            state: 'complete',
          },
          {
            id: 'message-2',
            role: 'assistant',
            content: 'Saved assistant reply',
            createdAt: 2,
            state: 'complete',
          },
        ],
      },
    },
    activeThreadId: 'thread-1',
  });
}

function setAudioOnlyRegenerateThread() {
  useChatStore.setState({
    threads: {
      'thread-1': {
        ...useChatStore.getState().threads['thread-1'],
        messages: [
          {
            id: 'message-audio-only',
            role: 'user',
            content: '',
            attachments: [{
              id: 'attachment-audio-only',
              kind: 'audio',
              state: 'ready',
              threadId: 'thread-1',
              messageId: 'message-audio-only',
              localUri: 'test-dir/chat-attachments/audio-only.mp3',
              pathCategory: 'chat_attachment',
              fileName: 'audio-only.mp3',
              mimeType: 'audio/mpeg',
              sizeBytes: 123_456,
              source: 'document_picker',
              createdAt: 1,
              audio: {
                format: 'mp3',
              },
            }],
            createdAt: 1,
            state: 'complete',
          },
          {
            id: 'message-2',
            role: 'assistant',
            content: 'Saved assistant reply',
            createdAt: 2,
            state: 'complete',
          },
        ],
      },
    },
    activeThreadId: 'thread-1',
  });
}

function setVideoOnlyRegenerateThread() {
  useChatStore.setState({
    threads: {
      'thread-1': {
        ...useChatStore.getState().threads['thread-1'],
        messages: [
          {
            id: 'message-video-only',
            role: 'user',
            content: '',
            attachments: [{
              id: 'attachment-video-only',
              kind: 'video',
              state: 'ready',
              threadId: 'thread-1',
              messageId: 'message-video-only',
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
            createdAt: 1,
            state: 'complete',
          },
          {
            id: 'message-2',
            role: 'assistant',
            content: 'Saved assistant reply',
            createdAt: 2,
            state: 'complete',
          },
        ],
      },
    },
    activeThreadId: 'thread-1',
  });
}

describe('ChatScreen', () => {
  const originalPlatformOS = Platform.OS;
  let alertSpy: jest.SpyInstance;

  beforeAll(() => {
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(jest.fn());
  });

  afterAll(() => {
    alertSpy.mockRestore();
  });

  beforeEach(() => {
    resetAndroidQaGenerationEvidenceForTests();
    reactI18nextMock.__resetTranslations();
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
    mockRegenerateFromUserMessage.mockClear();
    mockSupportsChatComparison.mockReset().mockReturnValue(true);
    mockAppendUserMessage.mockReset();
    mockAppendUserMessage.mockResolvedValue(undefined);
    mockDeleteMessage.mockClear();
    mockStop.mockReset();
    mockStop.mockResolvedValue(undefined);
    mockCreateSummaryPlaceholder.mockClear();
    mockAttachImages.mockReset();
    mockAttachImages.mockResolvedValue(undefined);
    mockRemoveAttachmentDraft.mockClear();
    mockClearAttachmentDrafts.mockClear();
    mockClearFailedAttachmentDrafts.mockClear();
    mockCommitAttachmentDrafts.mockClear();
    mockConsumeAttachmentDrafts.mockReset();
    mockConsumeAttachmentDrafts.mockReturnValue([]);
    mockRestoreAttachmentDrafts.mockClear();
    mockDiscardAttachmentDrafts.mockClear();
    mockUseChatImageAttachments.mockReset();
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [],
      isPicking: false,
      remainingSlots: 4,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      clearFailedDrafts: mockClearFailedAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockAttachDocuments.mockReset();
    mockAttachDocuments.mockResolvedValue(undefined);
    mockRemoveDocumentAttachmentDraft.mockClear();
    mockClearDocumentDrafts.mockClear();
    mockClearFailedDocumentDrafts.mockClear();
    mockConsumeDocumentDrafts.mockReset();
    mockConsumeDocumentDrafts.mockReturnValue([]);
    mockRestoreDocumentDrafts.mockClear();
    mockDiscardDocumentDrafts.mockClear();
    mockUseChatDocumentAttachments.mockReset();
    mockUseChatDocumentAttachments.mockImplementation(() => ({
      drafts: [],
      isPicking: false,
      remainingSlots: 4,
      attachDocuments: mockAttachDocuments,
      removeDraft: mockRemoveDocumentAttachmentDraft,
      clearDrafts: mockClearDocumentDrafts,
      clearFailedDrafts: mockClearFailedDocumentDrafts,
      consumeDraftsForSend: mockConsumeDocumentDrafts,
      restoreDraftsForRetry: mockRestoreDocumentDrafts,
      discardDrafts: mockDiscardDocumentDrafts,
    }));
    mockRouterNavigate.mockClear();
    mockRouterPush.mockClear();
    mockRunBackendAutotune.mockReset();
    mockRunBackendAutotune.mockResolvedValue({
      createdAtMs: 1,
      modelId: 'author/model-q4',
      contextSize: 4096,
      kvCacheType: 'f16',
      candidates: [],
    });
    mockStartNewChat.mockClear();
    alertSpy.mockClear();
    lastPresetSelectorProps = null;
    lastModelParametersSheetProps = null;
    lastErrorReportSheetProps = null;
    lastChatHeaderProps = null;
    lastChatInputBarProps = null;
    mockIsStoppingGeneration = false;
    mockIsPreparingDocuments = false;
    mockLoadModel.mockReset();
    mockEffectiveLoadParams = null;
    mockLoadModel.mockResolvedValue(undefined);
    mockRetryThinkingCapabilityDetection.mockReset();
    mockRetryThinkingCapabilityDetection.mockResolvedValue(undefined);
    hardwareStatusListener = null;
    mockHardwareBannerInputs = {
      showLowMemoryWarning: false,
      showThermalWarning: false,
      thermalState: 'nominal',
    };
  mockEngineState = {
    activeModelId: 'author/model-q4',
    loadProgress: 0,
    status: 'ready',
  };
    mockGetRecommendedGpuLayers.mockReset();
    mockGetRecommendedGpuLayers.mockImplementation(() => new Promise<number>(() => {}));
    mockGetRecommendedLoadProfile.mockReset();
    mockGetRecommendedLoadProfile.mockImplementation(() =>
      mockGetRecommendedGpuLayers().then((recommendedGpuLayers) => ({
        recommendedGpuLayers,
        gpuLayersCeiling: 512,
      })),
    );
    registry.saveModels([]);
    mockGetTotalMemory.mockClear();
    mockGetTotalMemory.mockResolvedValue(8 * 1024 * 1024 * 1024);
    mockRefreshModelMetadata.mockClear();
    mockRefreshModelMetadata.mockImplementation((model) => Promise.resolve(model));
    mockSafeModeLoadLimits = null;
    mockLoadedContextSize = null;
    mockLoadedGpuLayers = null;
    updateSettings({
      activeModelId: 'author/model-q4',
      activePresetId: 'preset-1',
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 512,
      modelParamsByModelId: {
        'author/model-q4': {
          temperature: 0.7,
          topP: 0.6,
          maxTokens: 1024,
          reasoningEffort: 'auto',
        },
      },
      modelLoadParamsByModelId: {},
    });
    useChatStore.setState({
      threads: {
        'thread-1': {
          id: 'thread-1',
          title: 'Restored conversation',
          modelId: 'author/model-q4',
          presetId: 'preset-1',
          presetSnapshot: {
            id: 'preset-1',
            name: 'Helpful Assistant',
            systemPrompt: 'Be concise.',
          },
          paramsSnapshot: {
            temperature: 0.7,
            topP: 0.6,
            maxTokens: 1024,
            reasoningEffort: 'auto',
          },
          messages: [
            {
              id: 'message-1',
              role: 'user',
              content: 'Saved user prompt',
              createdAt: 1,
              state: 'complete',
            },
            {
              id: 'message-2',
              role: 'assistant',
              content: 'Saved assistant reply',
              createdAt: 2,
              state: 'complete',
            },
          ],
          createdAt: 1,
          updatedAt: 2,
          status: 'idle',
        },
      },
      activeThreadId: 'thread-1',
      newThreadRevision: 0,
    });
  });

  it.each([true, false])('waits for speech cleanup and opens speech settings only for the current preview (focused %s)', async focused => {
    const navigation = jest.requireMock('@react-navigation/native');
    const tts = require('../../src/services/TtsService') as typeof import('../../src/services/TtsService');
    const selection = jest.spyOn(tts, 'getTtsSelectionStatus').mockReturnValue({ errorCode: 'selection_missing' });
    const cleanup = createDeferred<void>();
    const cancel = jest.spyOn(tts.ttsService, 'cancelAndClear').mockResolvedValue(undefined);
    const view = render(React.createElement(ChatScreen));
    try {
      act(() => lastChatInputBarProps.onDraftChange('Keep this draft'));
      fireEvent.press(view.getByTestId('chat-header-actions'));
      fireEvent.press(view.getByTestId('chat-speech-preview'));
      expect(view.queryByTestId('chat-speech-preview')).toBeNull();
      await waitFor(() => expect(view.getByTestId('tts-preview-sheet')).toBeTruthy());
      cancel.mockReturnValueOnce(cleanup.promise);
      fireEvent.press(view.getByTestId('tts-other-voices'));
      expect(mockRouterPush).not.toHaveBeenCalled();
      if (!focused) {
        navigation.__setIsFocused(false);
        view.rerender(React.createElement(ChatScreen));
      }
      await act(async () => { cleanup.resolve(undefined); });
      expect(view.queryByTestId('tts-preview-sheet')).toBeNull();
      expect(mockRouterPush.mock.calls).toEqual(focused ? [['/speech']] : []);
      expect(mockRouterNavigate).not.toHaveBeenCalled();
      expect(lastChatInputBarProps.draft).toBe('Keep this draft');
    } finally {
      cleanup.resolve(undefined);
      view.unmount();
      navigation.__setIsFocused(true);
      selection.mockRestore();
      cancel.mockRestore();
    }
  });

  it.each(['edited', 'empty', 'background', 'thread', 'reset', 'source', 'new-preview', 'unmount', 'drain-failure'] as const)(
    'returns from Other voices with only the current speech draft: %s', async outcome => {
      const { AppState } = require('react-native') as typeof import('react-native');
      const navigation = jest.requireMock('@react-navigation/native');
      const tts = require('../../src/services/TtsService') as typeof import('../../src/services/TtsService');
      const descriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');
      const addEventListener = AppState.addEventListener;
      const previousAdd = jest.isMockFunction(addEventListener)
        ? jest.mocked(addEventListener).getMockImplementation() : undefined;
      const listeners = new Set<(next: import('react-native').AppStateStatus) => void>();
      const setAppState = (next: import('react-native').AppStateStatus) => {
        Object.defineProperty(AppState, 'currentState', { configurable: true, value: next });
        listeners.forEach(listener => listener(next));
      };
      setAppState('active');
      const subscribe = jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
        listeners.add(listener);
        return { remove: () => { listeners.delete(listener); } };
      });
      const selection = jest.spyOn(tts, 'getTtsSelectionStatus').mockReturnValue({ errorCode: 'selection_missing' });
      const cancel = jest.spyOn(tts.ttsService, 'cancelAndClear').mockResolvedValue(undefined);
      const start = jest.spyOn(tts.ttsService, 'start').mockResolvedValue(undefined);
      const drain = createDeferred<void>();
      const thread = useChatStore.getState().threads['thread-1'];
      const withSource = outcome === 'edited' || outcome === 'source';
      const original = { ...thread, messages: [thread.messages[0], { ...thread.messages[1], content: '{"answer":42}' }] };
      if (withSource) useChatStore.setState({ threads: { 'thread-1': original } });
      if (outcome === 'reset' || outcome === 'empty') useChatStore.setState({ activeThreadId: null });
      navigation.__setIsFocused(true);
      let view = render(React.createElement(ChatScreen));
      const focus = (focused: boolean) => {
        navigation.__setIsFocused(focused);
        view.rerender(React.createElement(ChatScreen));
      };
      try {
        act(() => lastChatInputBarProps.onDraftChange('Separate chat draft'));
        if (withSource) {
          fireEvent.press(view.getByTestId('speak-message-message-2'));
        } else {
          fireEvent.press(view.getByTestId('chat-header-actions'));
          fireEvent.press(view.getByTestId('chat-speech-preview'));
        }
        await waitFor(() => expect(view.getByTestId('tts-preview-sheet')).toBeTruthy());
        const draft = outcome === 'empty' ? '' : '  Голос 👋\nEdited draft  ';
        fireEvent.changeText(view.getByTestId('tts-text-input'), 'Before editing');
        fireEvent.changeText(view.getByTestId('tts-text-input'), draft);
        if (withSource) fireEvent.press(view.getByTestId('tts-confirm-review'));
        fireEvent.press(view.getByTestId('tts-other-voices'));
        await waitFor(() => expect(mockRouterPush.mock.calls).toEqual([['/speech']]));
        await act(async () => { view.rerender(React.createElement(ChatScreen)); });
        expect(view.queryByTestId('tts-preview-sheet')).toBeNull();

        if (outcome === 'new-preview') {
          fireEvent.press(view.getByTestId('chat-header-actions'));
          fireEvent.press(view.getByTestId('chat-speech-preview'));
          await waitFor(() => expect(view.getByTestId('tts-text-input').props.value).toBe(''));
        }
        cancel.mockReturnValueOnce(drain.promise);
        focus(false);
        if (outcome === 'background') {
          await act(async () => { setAppState('background'); setAppState('active'); });
        } else if (outcome === 'thread') {
          act(() => {
            useChatStore.getState().setActiveThread(null);
            useChatStore.getState().setActiveThread('thread-1');
          });
        } else if (outcome === 'source') {
          act(() => {
            useChatStore.setState({ threads: { 'thread-1': { ...original, messages: [] } } });
            useChatStore.setState({ threads: { 'thread-1': original } });
          });
        } else if (outcome === 'reset') {
          act(() => { useChatStore.getState().beginNewThread(); });
        } else if (outcome === 'unmount') {
          view.unmount();
          view = render(React.createElement(ChatScreen));
        }
        focus(true);
        expect(view.queryByTestId('tts-preview-sheet')).toBeNull();
        await act(async () => {
          if (outcome === 'drain-failure') drain.reject(new Error('cleanup failed'));
          else drain.resolve(undefined);
        });
        if (outcome === 'edited' || outcome === 'empty') {
          expect(view.getByTestId('tts-text-input').props.value).toBe(draft);
          if (withSource) {
            expect(view.getByText('tts.confirmReview')).toBeTruthy();
            expect(view.queryByText('tts.reviewConfirmed')).toBeNull();
          }
          expect(lastChatInputBarProps.draft).toBe('Separate chat draft');
          focus(false);
          await act(async () => { focus(true); });
        }
        expect(view.queryByTestId('tts-preview-sheet')).toBeNull();
        expect(start).not.toHaveBeenCalled();
        expect(mockRouterPush.mock.calls).toEqual([['/speech']]);
      } finally {
        drain.resolve(undefined);
        view.unmount();
        navigation.__setIsFocused(true);
        start.mockRestore();
        cancel.mockRestore();
        selection.mockRestore();
        subscribe.mockRestore();
        if (previousAdd && jest.isMockFunction(AppState.addEventListener)) {
          jest.mocked(AppState.addEventListener).mockImplementation(previousAdd);
        }
        if (descriptor) Object.defineProperty(AppState, 'currentState', descriptor);
        else Reflect.deleteProperty(AppState, 'currentState');
      }
    });

  it.each(['success', 'cancel', 'background', 'close', 'thread', 'blur', 'model', 'unmount', 'timeout', 'drain-failure'] as const)(
    'owns the real speech reference picker through parent AppState: %s', async outcome => {
      const { AppState } = require('react-native') as typeof import('react-native');
      const picker = require('expo-document-picker') as typeof import('expo-document-picker');
      const files = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
      const tts = require('../../src/services/TtsService') as typeof import('../../src/services/TtsService');
      const preparation = require('../../src/services/AudioPreparationService') as typeof import('../../src/services/AudioPreparationService');
      const { audioSamplePreviewService } = require('../../src/services/AudioSamplePreviewService') as typeof import('../../src/services/AudioSamplePreviewService');
      const { referenceVoiceStore } = require('../../src/services/ReferenceVoiceStore') as typeof import('../../src/services/ReferenceVoiceStore');
      const navigation = require('@react-navigation/native') as { __setIsFocused: (value: boolean) => void };
      const sharedMocks = [AppState.addEventListener, picker.getDocumentAsync, files.getInfoAsync, files.deleteAsync]
        .filter(jest.isMockFunction).map(mock => ({ mock: mock as jest.Mock, implementation: (mock as jest.Mock).getMockImplementation() }));
      const descriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');
      const listeners = new Set<(next: import('react-native').AppStateStatus) => void>();
      const setAppState = (next: import('react-native').AppStateStatus) => {
        Object.defineProperty(AppState, 'currentState', { configurable: true, value: next });
        for (const listener of [...listeners]) listener(next);
      };
      Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
      navigation.__setIsFocused(true);
      let selection = { profileId: 'qwen3-tts', modelName: 'Qwen', languages: ['en'], voiceModes: ['reference'] as const };
      const state = { phase: null };
      const savedState = { voices: [], selectedVoiceId: null };
      const selected = createDeferred<import('expo-document-picker').DocumentPickerResult>();
      const sourceUri = 'test-cache/reference-picked.wav';
      const prepared = { uri: 'test-cache/audio-preparation/reference.wav', sourceSha256: 'a'.repeat(64),
        identity: 'reference', sampleRate: 24000, sampleCount: 24000, durationMs: 1000, channels: 1, sizeBytes: 48044 };
      const temporary = { uri: 'test-cache/audio-reference/reference.wav', sourceSha256: 'a'.repeat(64), durationMs: 1000,
        sourceMimeType: 'audio/wav' as const, isCurrent: () => true, release: jest.fn().mockResolvedValue(undefined) };
      const cancel = jest.spyOn(tts.ttsService, 'cancelAndClear').mockResolvedValue(undefined);
      const prepare = jest.spyOn(preparation, 'prepareManagedAudio').mockResolvedValue(prepared as import('../../src/services/AudioPreparationService').PreparedAudio);
      const retain = jest.spyOn(referenceVoiceStore, 'retainTemporarySource').mockResolvedValue(temporary);
      const save = jest.spyOn(referenceVoiceStore, 'save');
      const spies: jest.SpyInstance[] = [cancel, prepare, retain, save,
        jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
          listeners.add(listener); return { remove: () => { listeners.delete(listener); } };
        }),
        jest.spyOn(picker, 'getDocumentAsync').mockReturnValue(selected.promise),
        jest.spyOn(tts, 'getTtsSelectionStatus').mockImplementation(() => selection),
        jest.spyOn(tts.ttsService, 'getState').mockReturnValue(state),
        jest.spyOn(tts.ttsService, 'subscribe').mockReturnValue(() => undefined),
        jest.spyOn(preparation, 'discardPreparedAudio').mockResolvedValue(undefined),
        jest.spyOn(preparation, 'waitForAudioPreparationDrain').mockResolvedValue(undefined),
        jest.spyOn(audioSamplePreviewService, 'stop').mockResolvedValue(undefined),
        jest.spyOn(referenceVoiceStore, 'hydrate').mockImplementation(() => undefined),
        jest.spyOn(referenceVoiceStore, 'getState').mockReturnValue(savedState),
        jest.spyOn(referenceVoiceStore, 'select').mockImplementation(() => undefined),
        jest.spyOn(files, 'getInfoAsync').mockResolvedValue({ exists: false, uri: sourceUri, isDirectory: false }),
      ];
      const deletion = jest.spyOn(files, 'deleteAsync').mockResolvedValue(undefined);
      spies.push(deletion);
      const view = render(React.createElement(ChatScreen));
      let unmounted = false;
      try {
        fireEvent.press(view.getByTestId('chat-header-actions'));
        fireEvent.press(view.getByTestId('chat-speech-preview'));
        await waitFor(() => expect(view.getByTestId('tts-preview-sheet')).toBeTruthy());
        fireEvent.changeText(view.getByTestId('tts-text-input'), 'Keep this preview.');
        if (outcome === 'background') {
          await act(async () => { setAppState('background'); });
          expect(view.queryByTestId('tts-preview-sheet')).toBeNull();
          expect(cancel).toHaveBeenCalled();
          return;
        }
        fireEvent.press(view.getByTestId('tts-voice-options'));
        await waitFor(() => expect(view.getByTestId('tts-reference-import')).toBeEnabled());
        if (outcome === 'drain-failure') cancel.mockRejectedValueOnce(new Error('native drain failed'));
        fireEvent.press(view.getByTestId('tts-reference-import'));
        if (outcome === 'drain-failure') {
          await waitFor(() => expect(view.getByText('tts.errors.reference_invalid')).toBeTruthy());
          expect(picker.getDocumentAsync).not.toHaveBeenCalled();
          return;
        }
        await waitFor(() => expect(picker.getDocumentAsync).toHaveBeenCalledTimes(1));
        const beforeBackground = cancel.mock.calls.length;
        await act(async () => { setAppState('inactive'); setAppState('background'); });
        expect(cancel.mock.calls.length).toBeGreaterThan(beforeBackground);
        if (outcome === 'success' || outcome === 'cancel' || outcome === 'timeout') {
          expect(view.getByTestId('tts-preview-sheet')).toBeTruthy();
          expect(view.getByTestId('tts-text-input').props.value).toBe('Keep this preview.');
        }
        if (outcome === 'close') await act(async () => { fireEvent.press(view.getByTestId('tts-close')); });
        if (outcome === 'thread') await act(async () => { useChatStore.setState({ activeThreadId: null }); });
        if (outcome === 'blur') await act(async () => { navigation.__setIsFocused(false); view.rerender(React.createElement(ChatScreen)); });
        if (outcome === 'model') await act(async () => {
          selection = { ...selection, modelName: 'Replacement' };
          updateSettings({ autoSelectTtsModel: !getSettings().autoSelectTtsModel });
        });
        if (outcome === 'unmount') { view.unmount(); unmounted = true; }
        if (outcome === 'timeout') jest.useFakeTimers();
        await act(async () => { selected.resolve(outcome === 'cancel' ? { canceled: true, assets: null }
          : { canceled: false, assets: [{ uri: sourceUri, name: 'reference.wav', mimeType: 'audio/x-wav', lastModified: 1 }] });
          await selected.promise;
        });
        expect(prepare).not.toHaveBeenCalled(); // Activity result may arrive before onResume.
        if (outcome === 'timeout') {
          await act(async () => { await jest.advanceTimersByTimeAsync(5001); });
          jest.useRealTimers();
        } else await act(async () => { setAppState('active'); });
        if (outcome === 'success') {
          await waitFor(() => expect(view.getByTestId('tts-reference-preview')).toBeEnabled());
          expect(prepare).toHaveBeenCalledWith({ sourceUri, purpose: 'reference', sampleRate: 24000, assertCurrent: expect.any(Function) });
          expect(retain).toHaveBeenCalledTimes(1);
          fireEvent.press(view.getByTestId('tts-save-options'));
          fireEvent.changeText(view.getByTestId('tts-reference-name'), 'Allowed sample');
          expect(view.getByTestId('tts-reference-save')).toBeDisabled();
          fireEvent.press(view.getByTestId('tts-reference-consent'));
          await waitFor(() => expect(view.getByTestId('tts-reference-save')).toBeEnabled());
          expect(save).not.toHaveBeenCalled();
        } else {
          expect(prepare).not.toHaveBeenCalled();
          expect(retain).not.toHaveBeenCalled();
        }
        if (outcome !== 'cancel') await waitFor(() => expect(deletion).toHaveBeenCalledWith(sourceUri, { idempotent: true }));
        if (outcome === 'cancel' || outcome === 'timeout') {
          await waitFor(() => expect(view.getByTestId('tts-reference-import')).toBeEnabled());
          await act(async () => { setAppState('background'); });
          expect(view.queryByTestId('tts-preview-sheet')).toBeNull(); // No stale handoff exemption.
        }
      } finally {
        jest.useRealTimers();
        if (!unmounted) view.unmount();
        selected.resolve({ canceled: true, assets: null });
        await act(async () => { await selected.promise; });
        navigation.__setIsFocused(true);
        for (const spy of spies.reverse()) spy.mockRestore();
        for (const { mock, implementation } of sharedMocks) if (implementation) mock.mockImplementation(implementation);
        if (descriptor) Object.defineProperty(AppState, 'currentState', descriptor);
        else Reflect.deleteProperty(AppState, 'currentState');
      }
    });
  it('shows preset generation seeds, sends explicit draft edits, and resets them for a new draft', async () => {
    const presetParameters = { ...getGenerationParametersForModel('author/model-q4'), temperature: 0.2,
      output: { mode: 'json_object' as const }, template: { jinja: true, prefillText: '{' }, stop: [' END '] };
    const presetSpy = jest.spyOn(presetManager, 'getPreset').mockReturnValue({ id: 'preset-1', name: 'Custom',
      systemPrompt: 'System', isBuiltIn: false, generationParameters: presetParameters });
    try {
      useChatStore.setState({ activeThreadId: null });
      const { getByTestId } = render(React.createElement(ChatScreen));
      await act(async () => { fireEvent.press(getByTestId('model-controls-button')); });
      expect(lastModelParametersSheetProps.params).toMatchObject(presetParameters);
      await act(async () => { lastModelParametersSheetProps.onChangeParams({
        output: { mode: 'gbnf', grammar: 'root ::= "yes"' }, template: { jinja: false }, stop: [],
      }); });
      expect(lastModelParametersSheetProps.params).toMatchObject({ temperature: 0.2,
        output: { mode: 'gbnf', grammar: 'root ::= "yes"' }, template: { jinja: false }, stop: [] });
      await act(async () => { await lastChatInputBarProps.onSendMessage('Reply'); });
      expect(mockAppendUserMessage).toHaveBeenLastCalledWith('Reply', expect.objectContaining({ newThreadParameters: {
        modelId: 'author/model-q4', presetId: 'preset-1', revision: useChatStore.getState().newThreadRevision,
        paramsSnapshot: lastModelParametersSheetProps.params,
      } }));
      expect(presetParameters.output.mode).toBe('json_object');
      expect(presetParameters.stop).toEqual([' END ']);
      await act(async () => { lastModelParametersSheetProps.onResetParamField('temperature'); });
      expect(lastModelParametersSheetProps.params.temperature).toBe(getGenerationParametersForModel(null).temperature);
      expect(lastModelParametersSheetProps.params.output.mode).toBe('gbnf');
      await act(async () => { useChatStore.setState({ newThreadRevision: useChatStore.getState().newThreadRevision + 1 }); });
      expect(lastModelParametersSheetProps.params).toMatchObject(presetParameters);
      await act(async () => { lastModelParametersSheetProps.onReset(); });
      expect(lastModelParametersSheetProps.params.output).toBeUndefined();
      expect(lastModelParametersSheetProps.params.temperature).toBe(getGenerationParametersForModel(null).temperature);
    } finally { presetSpy.mockRestore(); }
  });

  it('keeps the conversation clear and opens only one set of chat controls at a time', () => {
    const view = render(React.createElement(ChatScreen));
    expect(view.queryByTestId('chat-tools-expand')).toBeNull();
    expect(view.queryByTestId('chat-retrieval-expand')).toBeNull();
    expect(view.queryByTestId('chat-compare-two-answers')).toBeNull();
    expect(view.queryByTestId('chat-speech-preview')).toBeNull();
    fireEvent.press(view.getByTestId('chat-header-actions'));
    expect(view.getByTestId('chat-header-actions').props.accessibilityState.expanded).toBe(true);
    expect(view.getByTestId('chat-compare-two-answers')).toBeTruthy();
    expect(view.getByTestId('chat-speech-preview')).toBeTruthy();
    expect(view.queryByTestId('chat-tools-toggle')).toBeNull();
    expect(view.queryByTestId('chat-retrieval-details')).toBeNull();
    fireEvent.press(view.getByTestId('chat-tools-expand'));
    expect(view.getByTestId('chat-tools-expand').props.accessibilityState.expanded).toBe(true);
    expect(view.getByTestId('chat-tools-toggle').props.accessibilityState.checked).toBe(false);
    fireEvent.press(view.getByTestId('chat-retrieval-expand'));
    expect(view.queryByTestId('chat-tools-toggle')).toBeNull();
    expect(view.getByTestId('chat-retrieval-details')).toBeTruthy();
    fireEvent.press(view.getByTestId('chat-retrieval-expand'));
    expect(view.queryByTestId('chat-retrieval-details')).toBeNull();
    expect(view.getByTestId('chat-retrieval-expand').props.accessibilityState.expanded).toBe(false);
    fireEvent.press(view.getByTestId('chat-header-actions'));
    expect(view.getByTestId('chat-header-actions').props.accessibilityState.expanded).toBe(false);
    expect(view.queryByTestId('chat-tools-expand')).toBeNull();
  });

  it.each(['menu', 'chat-tools-expand', 'chat-retrieval-expand'])('explains comparison requirements from %s without losing the draft', panel => {
    mockSupportsChatComparison.mockReturnValue(false);
    const view = render(React.createElement(ChatScreen));
    act(() => { lastChatInputBarProps.onDraftChange('Pending question'); });
    expect(mockSupportsChatComparison).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('chat-header-actions'));
    if (panel !== 'menu') fireEvent.press(view.getByTestId(panel));
    fireEvent.press(view.getByTestId('chat-compare-two-answers'));
    expect(view.getByText('comparison.compatibility')).toBeTruthy();
    expect(lastChatInputBarProps.draft).toBe('Pending question');
    fireEvent.press(view.getByTestId('chat-compare-two-answers'));
    expect(view.queryByText('comparison.compatibility')).toBeNull();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('prioritizes an empty chat over comparison profile requirements', () => {
    useChatStore.setState({ activeThreadId: null });
    mockSupportsChatComparison.mockReturnValue(false);
    const view = render(React.createElement(ChatScreen));
    fireEvent.press(view.getByTestId('chat-header-actions'));
    fireEvent.press(view.getByTestId('chat-compare-two-answers'));
    expect(view.getByText('comparison.noTurn')).toBeTruthy();
    expect(mockSupportsChatComparison).not.toHaveBeenCalled();
  });

  it('offers document search directly while a file is attached and keeps the draft intact', () => {
    useChatStore.setState({ activeThreadId: null });
    const view = render(React.createElement(ChatScreen));
    const attachments = mockUseChatDocumentAttachments.mock.results[0].value;
    act(() => lastChatInputBarProps.onDraftChange('Find the date'));
    expect(view.queryByTestId('chat-retrieval-expand')).toBeNull();
    mockUseChatDocumentAttachments.mockReturnValue({
      ...attachments,
      drafts: [{ id: 'doc-1', displayName: 'Schedule.txt', copyStatus: 'copied' }],
    });
    view.rerender(React.createElement(ChatScreen));
    expect(view.getByTestId('chat-retrieval-expand').props.accessibilityLabel).toContain('chat.retrieval.modes.lexical');
    expect(view.queryByTestId('chat-speech-preview')).toBeNull();
    fireEvent.press(view.getByTestId('chat-retrieval-expand'));
    expect(view.getByTestId('chat-retrieval-details')).toBeTruthy();
    fireEvent.press(view.getByTestId('chat-header-actions'));
    expect(view.queryByTestId('chat-retrieval-details')).toBeNull();
    expect(lastChatInputBarProps.draft).toBe('Find the date');
    mockUseChatDocumentAttachments.mockReturnValue(attachments);
    view.rerender(React.createElement(ChatScreen));
    expect(view.queryByTestId('chat-retrieval-expand')).toBeNull();
  });

  it('keeps active tools and non-default search discoverable with the menu closed', () => {
    useChatStore.setState({ activeThreadId: null });
    const view = render(React.createElement(ChatScreen));
    fireEvent.press(view.getByTestId('chat-header-actions'));
    fireEvent.press(view.getByTestId('chat-tools-expand'));
    fireEvent.press(view.getByTestId('chat-tools-toggle'));
    fireEvent.press(view.getByTestId('chat-retrieval-expand'));
    fireEvent.press(view.getByTestId('chat-retrieval-mode-hybrid'));
    fireEvent.press(view.getByTestId('chat-header-actions'));
    expect(view.queryByTestId('chat-compare-two-answers')).toBeNull();
    expect(view.getByTestId('chat-tools-expand').props.accessibilityLabel).toContain('chat.tools.on');
    expect(view.getByTestId('chat-retrieval-expand').props.accessibilityLabel).toContain('chat.retrieval.modes.hybrid');
    fireEvent.press(view.getByTestId('chat-tools-expand'));
    expect(view.getByTestId('chat-tools-toggle').props.accessibilityState.checked).toBe(true);
  });

  it('only closes the iOS document panel for a keyboard opened on the focused chat', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
    const navigation = jest.requireMock('@react-navigation/native');
    navigation.__setIsFocused(true);
    const listeners = new Set<() => void>();
    const keyboard = jest.spyOn(Keyboard, 'addListener').mockImplementation((event, handler) => {
      const show = () => handler({} as never);
      if (event === 'keyboardWillShow') listeners.add(show);
      return { remove: () => { listeners.delete(show); } } as ReturnType<typeof Keyboard.addListener>;
    });
    try {
      const view = render(React.createElement(ChatScreen));
      fireEvent.press(view.getByTestId('chat-header-actions'));
      fireEvent.press(view.getByTestId('chat-retrieval-expand'));
      navigation.__setIsFocused(false);
      await act(async () => { view.rerender(React.createElement(ChatScreen)); });
      act(() => listeners.forEach(show => show()));
      navigation.__setIsFocused(true);
      view.rerender(React.createElement(ChatScreen));
      expect(view.getByTestId('chat-retrieval-details')).toBeTruthy();
      act(() => listeners.forEach(show => show()));
      expect(view.queryByTestId('chat-retrieval-details')).toBeNull();
    } finally {
      keyboard.mockRestore();
      navigation.__setIsFocused(true);
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
    }
  });

  it('reports pending and failed cleanup to the recorder even when the audio model is ready', async () => {
    const { AppState } = require('react-native') as typeof import('react-native');
    const { ttsService } = require('../../src/services/TtsService') as typeof import('../../src/services/TtsService');
    const listeners = new Set<(next: import('react-native').AppStateStatus) => void>();
    const events = jest.spyOn(AppState, 'addEventListener');
    const sharedImplementation = events.getMockImplementation();
    events.mockImplementation((_event, listener) => {
      listeners.add(listener);
      return { remove: () => { listeners.delete(listener); } };
    });
    const cleanup = createDeferred<void>();
    const cancel = jest.spyOn(ttsService, 'cancelAndClear').mockReturnValue(cleanup.promise);
    const projector = createVisionProjector();
    registry.saveModels([createVisionModel({
      chatModalities: ['text', 'audio'], selectedProjectorId: projector.id, projectorCandidates: [projector],
      multimodalReadiness: {
        modelId: 'author/model-q4', status: 'ready', projectorId: projector.id,
        support: ['audio'], requestedSupport: ['audio'], checkedAt: 1,
      },
    })]);
    try {
      render(React.createElement(ChatScreen));
      expect(lastChatInputBarProps.audioAttachmentsEnabled).toBe(true);
      expect(lastChatInputBarProps.recordingDisabledReason).toBeUndefined();
      act(() => listeners.forEach(listener => listener('background')));
      expect(lastChatInputBarProps.recordingDisabledReason).toBe('audioRecording.cleanupPending');
      await act(async () => { cleanup.reject(new Error('cleanup failed')); });
      expect(lastChatInputBarProps.recordingDisabledReason).toBe('audioRecording.errors.storage_failed');
    } finally {
      events.mockRestore();
      if (sharedImplementation) events.mockImplementation(sharedImplementation);
      cancel.mockRestore();
    }
  });

  it('opens document search settings without losing the draft or changing its retrieval mode', async () => {
    const navigation = jest.requireMock('@react-navigation/native');
    useChatStore.setState({ activeThreadId: null });
    const view = render(React.createElement(ChatScreen));
    const revision = useChatStore.getState().newThreadRevision;
    try {
      act(() => lastChatInputBarProps.onDraftChange('Question about a report'));
      fireEvent.press(view.getByTestId('chat-header-actions'));
      fireEvent.press(view.getByTestId('chat-retrieval-expand'));
      fireEvent.press(view.getByTestId('chat-retrieval-mode-hybrid'));
      fireEvent.press(view.getByTestId('chat-retrieval-manage-models'));
      expect(mockRouterPush).toHaveBeenCalledWith({ pathname: '/document-search', params: { chatSetup: expect.any(String) } });
      const request = getChatSearchSetup(mockRouterPush.mock.calls[0][0].params.chatSetup);
      expect(request).toBeDefined();
      expect(mockRouterNavigate).not.toHaveBeenCalled();
      navigation.__setIsFocused(false);
      await act(async () => { view.rerender(React.createElement(ChatScreen)); });
      navigation.__setIsFocused(true);
      view.rerender(React.createElement(ChatScreen));
      expect(useChatStore.getState()).toMatchObject({ activeThreadId: null, newThreadRevision: revision });
      expect(lastChatInputBarProps.draft).toBe('Question about a report');
      expect(view.getByTestId('chat-retrieval-mode-hybrid').props.accessibilityState.selected).toBe(true);
      expect(request?.current()).toBe(false);
    } finally {
      navigation.__setIsFocused(true);
    }
  });

  it.each(['thread', 'draft'] as const)('enables a verified search model only for the originating %s', owner => {
    if (owner === 'draft') useChatStore.setState({ activeThreadId: null });
    const auxiliary = jest.requireActual('../../src/services/AuxiliaryModelService');
    const selected = jest.spyOn(auxiliary, 'getAuxiliarySelection').mockReturnValue(undefined);
    const view = render(React.createElement(ChatScreen));
    try {
      fireEvent.press(view.getByTestId('chat-header-actions'));
      fireEvent.press(view.getByTestId('chat-retrieval-expand'));
      fireEvent.press(view.getByTestId('chat-retrieval-manage-models'));
      const request = getChatSearchSetup(mockRouterPush.mock.calls[0][0].params.chatSetup)!;
      expect(request.current()).toBe(true);
      expect(request.enable()).toBe(false);
      selected.mockReturnValue({ ...installedSearchModel(), downloadIntegrity: undefined });
      expect(request.enable()).toBe(false);
      expect(view.getByTestId('chat-retrieval-mode-lexical').props.accessibilityState.selected).toBe(true);
      selected.mockReturnValue(installedSearchModel());
      act(() => { expect(request.enable()).toBe(true); });
      view.rerender(React.createElement(ChatScreen));
      expect(view.getByTestId('chat-retrieval-mode-hybrid').props.accessibilityState.selected).toBe(true);
      expect(view.getByTestId('chat-retrieval-rerank').props.accessibilityState.checked).toBe(false);
      expect(request.enable()).toBe(false);
      if (owner === 'draft') expect(useChatStore.getState().threads['thread-1'].documentRetrieval).toBeUndefined();
    } finally {
      selected.mockRestore();
    }
  });

  it.each(['thread', 'draft'] as const)('rejects a search setup left open across a %s change', async owner => {
    if (owner === 'draft') useChatStore.setState({ activeThreadId: null });
    const view = render(React.createElement(ChatScreen));
    fireEvent.press(view.getByTestId('chat-header-actions'));
    fireEvent.press(view.getByTestId('chat-retrieval-expand'));
    fireEvent.press(view.getByTestId('chat-retrieval-manage-models'));
    const request = getChatSearchSetup(mockRouterPush.mock.calls[0][0].params.chatSetup)!;
    await act(async () => {
      useChatStore.setState(owner === 'draft'
        ? { newThreadRevision: useChatStore.getState().newThreadRevision + 1 }
        : { activeThreadId: null });
    });
    expect(request.current()).toBe(false);
    expect(request.enable()).toBe(false);
    expect(useChatStore.getState().threads['thread-1'].documentRetrieval).toBeUndefined();
  });

  it('keeps document retrieval lexical for existing chats and scopes explicit new-chat options to their draft', async () => {
    const view = render(React.createElement(ChatScreen));
    fireEvent.press(view.getByTestId('chat-header-actions'));
    fireEvent.press(view.getByTestId('chat-retrieval-expand'));
    expect(view.getByTestId('chat-retrieval-mode-lexical').props.accessibilityState.selected).toBe(true);
    expect(view.getByTestId('chat-retrieval-rerank').props.accessibilityState.checked).toBe(false);
    expect(useChatStore.getState().getActiveThread().documentRetrieval).toBeUndefined();
    await act(async () => { fireEvent.press(view.getByTestId('chat-retrieval-mode-hybrid')); view.rerender(React.createElement(ChatScreen)); });
    await act(async () => { fireEvent.press(view.getByTestId('chat-retrieval-rerank')); view.rerender(React.createElement(ChatScreen)); });
    expect(useChatStore.getState().getActiveThread().documentRetrieval).toEqual({ mode: 'hybrid', rerank: true });
    await act(async () => { useChatStore.setState({ activeThreadId: null }); view.rerender(React.createElement(ChatScreen)); });
    expect(view.queryByTestId('chat-retrieval-expand')).toBeNull();
    fireEvent.press(view.getByTestId('chat-header-actions'));
    fireEvent.press(view.getByTestId('chat-retrieval-expand'));
    expect(view.getByTestId('chat-retrieval-mode-lexical').props.accessibilityState.selected).toBe(true);
    await act(async () => { fireEvent.press(view.getByTestId('chat-retrieval-mode-hybrid')); });
    await act(async () => { fireEvent.press(view.getByTestId('chat-retrieval-rerank')); });
    await act(async () => { await lastChatInputBarProps.onSendMessage('Search this document'); });
    expect(mockAppendUserMessage).toHaveBeenLastCalledWith('Search this document', expect.objectContaining({
      newThreadDocumentRetrieval: { mode: 'hybrid', rerank: true },
    }));
    await act(async () => { useChatStore.setState({ newThreadRevision: useChatStore.getState().newThreadRevision + 1 }); });
    fireEvent.press(view.getByTestId('chat-header-actions'));
    fireEvent.press(view.getByTestId('chat-retrieval-expand'));
    expect(view.getByTestId('chat-retrieval-mode-lexical').props.accessibilityState.selected).toBe(true);
    expect(view.getByTestId('chat-retrieval-rerank').props.accessibilityState.checked).toBe(false);
  });

  it('blocks document retrieval preparation overlap until cancellation has drained and shows the actual fallback', async () => {
    reactI18nextMock.__setTranslationOverride('chat.retrieval.actualMode', 'Used: {{mode}}');
    reactI18nextMock.__setTranslationOverride('chat.retrieval.fallback', 'Fallback: {{reason}}');
    const preparation = jest.requireActual('../../src/services/DocumentRetrievalPreparation');
    const status = jest.requireActual('../../src/services/DocumentRetrievalStatus');
    const auxiliary = jest.requireActual('../../src/services/AuxiliaryModelService');
    const pending = createDeferred<void>();
    const documents = jest.spyOn(preparation, 'getDocumentRetrievalPreparationDocuments').mockReturnValue([
      { attachmentId: 'doc-1', displayName: 'Report', status: 'not_ready' },
    ]);
    const selected = jest.spyOn(auxiliary, 'getAuxiliarySelection').mockImplementation(() => installedSearchModel());
    const prepare = jest.spyOn(preparation, 'prepareDocumentRetrieval').mockReturnValue(pending.promise);
    const cancel = jest.spyOn(preparation, 'cancelDocumentRetrievalPreparation').mockImplementation(() => undefined);
    const view = render(React.createElement(ChatScreen));
    try {
      fireEvent.press(view.getByTestId('chat-retrieval-expand'));
      await act(async () => { fireEvent.press(view.getByTestId('chat-retrieval-mode-hybrid')); view.rerender(React.createElement(ChatScreen)); });
      const staleSendHandler = lastChatInputBarProps.onSendMessage;
      await act(async () => { fireEvent.press(view.getByTestId('document-preparation-start-doc-1')); });
      expect(prepare).toHaveBeenCalledWith('thread-1', ['doc-1']);
      expect(lastChatInputBarProps.disabled).toBe(true);
      expect(lastChatHeaderProps.canStartNewChat).toBe(false);
      fireEvent.press(view.getByTestId('document-preparation-start-doc-1'));
      await act(async () => { await staleSendHandler('Do not overlap'); });
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(mockAppendUserMessage).not.toHaveBeenCalled();
      documents.mockReturnValue([{ attachmentId: 'doc-1', displayName: 'Report', status: 'preparing', processed: 2, total: 4 }]);
      await act(async () => { status.updateDocumentRetrievalStatus('thread-1', {
        preparation: { phase: 'preparing', attachmentId: 'doc-1', processed: 2, total: 4 },
      }); });
      expect(view.getByTestId('document-preparation-progress-doc-1').props.accessibilityValue.now).toBe(50);
      fireEvent.press(view.getByTestId('chat-retrieval-expand'));
      expect(view.queryByTestId('chat-retrieval-details')).toBeNull();
      fireEvent.press(view.getByTestId('chat-retrieval-cancel-active'));
      fireEvent.press(view.getByTestId('chat-retrieval-expand'));
      expect(cancel).toHaveBeenCalledWith('thread-1');
      await act(async () => { status.updateDocumentRetrievalStatus('thread-1', {
        preparation: { phase: 'cancelling', attachmentId: 'doc-1', processed: 2, total: 4 },
      }); });
      expect(view.getByTestId('document-preparation-cancel-doc-1').props.accessibilityState.disabled).toBe(true);
      expect(lastChatInputBarProps.disabled).toBe(true);
      await act(async () => {
        status.updateDocumentRetrievalStatus('thread-1', { preparation: { phase: 'cancelled', processed: 2, total: 4 },
          lastSearch: { actualMode: 'lexical', fallbackReason: 'profile_unverified' } });
        pending.resolve();
        await pending.promise;
      });
      expect(lastChatInputBarProps.disabled).toBe(false);
      expect(view.getByText(/Fallback: chat.retrieval.reasons.profile_unverified/)).toBeTruthy();
    } finally {
      view.unmount(); status.clearDocumentRetrievalStatus();
      documents.mockRestore(); selected.mockRestore(); prepare.mockRestore(); cancel.mockRestore();
    }
  });

  it('releases the screen preparation owner after admission rejection so another explicit attempt can start', async () => {
    const preparation = jest.requireActual('../../src/services/DocumentRetrievalPreparation');
    const auxiliary = jest.requireActual('../../src/services/AuxiliaryModelService');
    const status = jest.requireActual('../../src/services/DocumentRetrievalStatus');
    const documents = jest.spyOn(preparation, 'getDocumentRetrievalPreparationDocuments').mockReturnValue([
      { attachmentId: 'doc-1', displayName: 'Report', status: 'not_ready' },
    ]);
    const selected = jest.spyOn(auxiliary, 'getAuxiliarySelection').mockImplementation(() => installedSearchModel());
    const prepare = jest.spyOn(preparation, 'prepareDocumentRetrieval')
      .mockRejectedValueOnce(new Error('work admission denied')).mockResolvedValue(undefined);
    const view = render(React.createElement(ChatScreen));
    try {
      fireEvent.press(view.getByTestId('chat-retrieval-expand'));
      await act(async () => { fireEvent.press(view.getByTestId('chat-retrieval-mode-hybrid')); view.rerender(React.createElement(ChatScreen)); });
      await act(async () => { fireEvent.press(view.getByTestId('document-preparation-start-doc-1')); });
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(lastChatInputBarProps.disabled).toBe(false);
      expect(view.getByTestId('document-preparation-start-doc-1').props.accessibilityState.disabled).toBe(false);
      await act(async () => { fireEvent.press(view.getByTestId('document-preparation-start-doc-1')); });
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(lastChatInputBarProps.disabled).toBe(false);
    } finally {
      view.unmount(); status.clearDocumentRetrievalStatus();
      documents.mockRestore(); selected.mockRestore(); prepare.mockRestore();
    }
  });

  it('can use plain text for a draft without modifying a preset or the next new chat', async () => {
    const output = { mode: 'json_schema' as const, schema: '{"type":"object"}' };
    const seed = { ...getGenerationParametersForModel('author/model-q4'), temperature: 0.32, output };
    const preset = jest.spyOn(presetManager, 'getPreset').mockReturnValue({
      id: 'preset-1', name: 'Custom', systemPrompt: 'System', isBuiltIn: false, generationParameters: seed,
    });
    try {
      useChatStore.setState({ activeThreadId: null });
      const view = render(React.createElement(ChatScreen));
      expect(lastChatInputBarProps.responseFormat).toBe('json_schema');
      act(() => lastChatInputBarProps.onDraftChange('Keep me'));
      const stale = lastChatInputBarProps.onUsePlainText;
      act(() => lastChatInputBarProps.onUsePlainText());
      expect(lastChatInputBarProps.responseFormat).toBe('text');
      expect(lastChatInputBarProps.draft).toBe('Keep me');
      expect(seed.output).toEqual({ mode: 'json_schema', schema: '{"type":"object"}' });
      await act(async () => { await lastChatInputBarProps.onSendMessage('Keep me'); });
      expect(mockAppendUserMessage).toHaveBeenCalledWith('Keep me', expect.objectContaining({
        newThreadParameters: expect.objectContaining({
          paramsSnapshot: expect.objectContaining({ temperature: 0.32, output: { mode: 'text' } }),
        }),
      }));
      act(() => useChatStore.setState({ newThreadRevision: useChatStore.getState().newThreadRevision + 1 }));
      act(() => stale());
      expect(lastChatInputBarProps.responseFormat).toBe('json_schema');
      view.unmount();
    } finally {
      preset.mockRestore();
    }
  });

  it('clears only the active chat constraint and ignores stale callbacks after a switch', () => {
    const first = useChatStore.getState().threads['thread-1'];
    const output = { mode: 'gbnf' as const, grammar: 'root ::= "ok"' };
    const params = { ...first.paramsSnapshot, output };
    const second = { ...first, id: 'thread-2', paramsSnapshot: params };
    const saved = getGenerationParametersForModel(first.modelId);
    useChatStore.setState({ threads: { 'thread-1': { ...first, paramsSnapshot: params }, 'thread-2': second } });
    const view = render(React.createElement(ChatScreen));
    const stale = lastChatInputBarProps.onUsePlainText;
    expect(lastChatInputBarProps.responseFormat).toBe('gbnf');
    act(() => useChatStore.setState({ activeThreadId: 'thread-2' }));
    // The mocked useChatSession reads the store on render without subscribing.
    view.rerender(React.createElement(ChatScreen));
    act(() => stale());
    expect(useChatStore.getState().threads['thread-1'].paramsSnapshot).toEqual(params);
    expect(lastChatInputBarProps.responseFormat).toBe('gbnf');
    act(() => lastChatInputBarProps.onUsePlainText());
    view.rerender(React.createElement(ChatScreen));
    expect(lastChatInputBarProps.responseFormat).toBe('text');
    const updated = useChatStore.getState().threads;
    expect(updated['thread-2'].messages).toBe(first.messages);
    expect(updated['thread-2'].paramsSnapshot).toMatchObject({ output: { mode: 'text' }, temperature: params.temperature });
    expect(updated['thread-1'].paramsSnapshot.output).toEqual(output);
    expect(getGenerationParametersForModel(first.modelId)).toEqual(saved);
    view.unmount();
  });

  it('keeps the active constraint and reports a failed plain text change', () => {
    const { threads, updateThreadParamsSnapshot } = useChatStore.getState();
    const first = threads['thread-1'];
    const params = { ...first.paramsSnapshot, output: { mode: 'json_object' as const } };
    const failSave = jest.fn(() => { throw new Error('private storage unavailable'); });
    useChatStore.setState({ threads: { 'thread-1': { ...first, paramsSnapshot: params } },
      updateThreadParamsSnapshot: failSave });
    try {
      const view = render(React.createElement(ChatScreen));
      act(() => lastChatInputBarProps.onUsePlainText());
      expect(failSave).toHaveBeenCalledTimes(1);
      expect(alertSpy).toHaveBeenCalledWith('common.actionFailed', expect.any(String));
      expect(useChatStore.getState().threads['thread-1'].paramsSnapshot).toEqual(params);
      expect(lastChatInputBarProps.responseFormat).toBe('json_object');
      view.unmount();
    } finally {
      useChatStore.setState({ threads, updateThreadParamsSnapshot });
    }
  });

  it('edits advanced generation settings without contaminating another chat snapshot or history', async () => {
    const first = useChatStore.getState().threads['thread-1'];
    const second = { ...first, id: 'thread-2', paramsSnapshot: { ...first.paramsSnapshot, temperature: 0.2 } };
    useChatStore.setState({ threads: { 'thread-1': first, 'thread-2': second } });
    const { getByTestId, rerender } = render(React.createElement(ChatScreen));
    await act(async () => { fireEvent.press(getByTestId('model-controls-button')); });
    await act(async () => {
      lastModelParametersSheetProps.onChangeParams({ nProbs: 0, stop: [], template: { jinja: false }, output: { mode: 'json_object' } });
    });
    expect(useChatStore.getState().threads['thread-1'].paramsSnapshot).toMatchObject({ nProbs: 0, stop: [], template: { jinja: false }, output: { mode: 'json_object' } });
    expect(useChatStore.getState().threads['thread-2'].paramsSnapshot).toEqual(second.paramsSnapshot);
    expect(useChatStore.getState().threads['thread-1'].messages).toBe(first.messages);
    await act(async () => {
      useChatStore.setState({ activeThreadId: 'thread-2' });
      rerender(React.createElement(ChatScreen));
    });
    expect(lastModelParametersSheetProps.params.temperature).toBe(0.2);
    expect(lastModelParametersSheetProps.params.output).toBeUndefined();
    await act(async () => { lastModelParametersSheetProps.onChangeParams({ output: { mode: 'gbnf', grammar: 'root ::= "yes"' } }); });
    expect(useChatStore.getState().threads['thread-1'].paramsSnapshot.output?.mode).toBe('json_object');
    expect(useChatStore.getState().threads['thread-2'].paramsSnapshot.output?.mode).toBe('gbnf');
  });

  it('reloads a matching base model when the active chat requires a different LoRA scale', async () => {
    const first = useChatStore.getState().threads['thread-1'];
    const adapter = { artifactId: 'adapter', artifactIdentity: 'revision', baseModelIdentity: 'base', sizeBytes: 64, scale: 0.5 };
    useChatStore.setState({ threads: { 'thread-1': { ...first, loraSnapshot: [adapter] } } });
    mockEffectiveLoadParams = { contextSize: 4096, gpuLayers: 0, kvCacheType: 'f16', loraAdapters: [{ ...adapter, scale: 1 }] };
    registry.saveModels([{ id: 'author/model-q4', name: 'Q4', author: 'Test', size: 1024,
      localPath: 'base.gguf', lifecycleStatus: 'downloaded' }]);
    render(React.createElement(ChatScreen));
    await waitFor(() => expect(mockLoadModel).toHaveBeenCalledWith('author/model-q4', expect.objectContaining({
      loadParamsOverride: expect.objectContaining({ loraAdapters: [adapter] }),
    })));
    await waitFor(() => expect(lastChatInputBarProps.disabled).toBe(false));
    expect(useChatStore.getState().threads['thread-1'].messages).toBe(first.messages);
    expect(mockEffectiveLoadParams?.loraAdapters).toEqual([adapter]);
  });

  it('keeps the retry hint when a stopped thread has no corresponding assistant row', () => {
    const current = useChatStore.getState();
    useChatStore.setState({
      threads: {
        ...current.threads,
        'thread-1': {
          ...current.threads['thread-1'],
          status: 'stopped',
        },
      },
    });

    const { getByTestId, getByText } = render(React.createElement(ChatScreen));

    expect(getByTestId('chat-stopped-banner')).toBeTruthy();
    expect(getByText('chat.generationStopped')).toBeTruthy();
    expect(lastChatHeaderProps.statusLabel).toBeUndefined();
  });

  it('marks only the stopped reply even if a model switch follows it', () => {
    const thread = useChatStore.getState().threads['thread-1'];
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...thread,
          status: 'stopped',
          messages: [
            thread.messages[0],
            { ...thread.messages[1], state: 'stopped' },
            { id: 'switch', role: 'system', kind: 'model_switch', content: '', state: 'complete', createdAt: 3,
              switchFromModelId: 'author/model-q4', switchToModelId: 'author/model-q8' },
          ],
        },
      },
    });
    const view = render(React.createElement(ChatScreen));
    expect(view.getByTestId('current-stop-message-2')).toBeTruthy();
    expect(view.queryByTestId('chat-stopped-banner')).toBeNull();
    expect(lastChatHeaderProps.statusLabel).toBeUndefined();
  });

  it('exposes a stable history-start anchor when Android QA evidence is enabled', () => {
    const { getByTestId } = render(React.createElement(ChatScreen));

    expect(getByTestId('chat-history-start-anchor')).toBeTruthy();
  });

  it('keeps Android QA topology markers out of the production UI and accessibility tree', () => {
    const evidenceService = require('../../src/services/AndroidQaGenerationEvidence');
    const enabledSpy = jest.spyOn(
      evidenceService,
      'isAndroidQaGenerationEvidenceEnabled',
    ).mockReturnValue(false);

    try {
      const { queryByTestId } = render(React.createElement(ChatScreen));
      expect(queryByTestId('chat-history-start-anchor')).toBeNull();
      expect(queryByTestId('chat-qa-generation-evidence')).toBeNull();
    } finally {
      enabledSpy.mockRestore();
    }
  });

  it('exposes opt-in generation gates and privacy-safe prepared attachment markers', () => {
    const { getByTestId } = render(React.createElement(ChatScreen));

    const evidenceSurface = getByTestId('chat-qa-generation-evidence');
    expect(evidenceSurface).toBeTruthy();
    expect(StyleSheet.flatten(evidenceSurface.props.style)).toEqual(expect.objectContaining({
      marginTop: expect.any(Number),
    }));
    expect(getByTestId('chat-qa-document-draft-count-0')).toBeTruthy();
    expect(getByTestId('chat-qa-arm-during-document-preparation')).toBeTruthy();
    fireEvent.press(getByTestId('chat-qa-arm-before-first-output'));
    expect(getByTestId('chat-qa-generation-armed-before-first-output')).toBeTruthy();

    act(() => {
      recordAndroidQaPreparedGenerationEvidence({
        userMessageId: 'message-1',
        assistantMessageId: 'message-qa-assistant',
        attachments: [{ id: 'attachment-image-1', kind: 'image' }],
      });
    });
    expect(getByTestId('chat-prepared-generation-message-1-message-qa-assistant')).toBeTruthy();
    expect(getByTestId(
      'chat-prepared-attachment-message-qa-assistant-image-attachment-image-1',
    )).toBeTruthy();
  });

  it('hides QA controls for a production-like visual capture and restores them on refocus', async () => {
    const navigation = jest.requireMock('@react-navigation/native') as {
      __setIsFocused: (isFocused: boolean) => void;
    };
    navigation.__setIsFocused(true);
    const view = render(React.createElement(ChatScreen));

    const hideEvidenceAction = view.getByTestId('chat-qa-hide-generation-evidence');
    expect(hideEvidenceAction.props.accessibilityLabel).toBe(
      'chat-qa-hide-generation-evidence-action',
    );
    fireEvent.press(hideEvidenceAction);

    expect(view.queryByTestId('chat-qa-generation-evidence')).toBeNull();
    expect(view.getByTestId('chat-list-viewport')).toBeTruthy();
    expect(view.getByTestId('chat-input-bar')).toBeTruthy();

    await act(async () => {
      navigation.__setIsFocused(false);
      view.rerender(React.createElement(ChatScreen));
    });
    await act(async () => {
      navigation.__setIsFocused(true);
      view.rerender(React.createElement(ChatScreen));
    });

    expect(view.getByTestId('chat-qa-generation-evidence')).toBeTruthy();
  });

  it('publishes the required foreground-service start outcome through stable QA markers', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    const { backgroundTaskService } = require('../../src/services/BackgroundTaskService');
    const startSpy = jest.spyOn(backgroundTaskService, 'startBackgroundInference').mockResolvedValueOnce({
      status: 'started',
      serviceRunning: true,
      degraded: false,
      required: true,
      requirementSatisfied: true,
    });

    try {
      const { getByTestId } = render(React.createElement(ChatScreen));
      await act(async () => {
        fireEvent.press(getByTestId('chat-qa-start-background-task'));
        await Promise.resolve();
      });

      expect(startSpy).toHaveBeenCalledWith('Android QA foreground service', {
        requireServiceStart: true,
      });
      expect(getByTestId('chat-qa-background-task-state-started')).toBeTruthy();
    } finally {
      startSpy.mockRestore();
    }
  });

  it('releases the QA task on unmount before promotion and ignores its delayed outcome', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    const { backgroundTaskService } = require('../../src/services/BackgroundTaskService');
    const pending = createDeferred<unknown>();
    const active = jest.spyOn(backgroundTaskService, 'isTaskActive').mockReturnValueOnce(false).mockReturnValue(true);
    const start = jest.spyOn(backgroundTaskService, 'startBackgroundInference').mockReturnValueOnce(pending.promise);
    const stop = jest.spyOn(backgroundTaskService, 'stopBackgroundTask').mockResolvedValue(undefined);
    try {
      const view = render(React.createElement(ChatScreen));
      fireEvent.press(view.getByTestId('chat-qa-start-background-task'));
      expect(start).toHaveBeenCalledTimes(1);
      view.unmount();
      expect(stop).toHaveBeenCalledWith('inference');
      await act(async () => {
        pending.resolve({ status: 'start_failed', serviceRunning: false, requirementSatisfied: false });
        await pending.promise;
      });
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      active.mockRestore();
      start.mockRestore();
      stop.mockRestore();
    }
  });

  it('publishes only a privacy-safe failure category and clears degraded QA work', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    const { backgroundTaskService } = require('../../src/services/BackgroundTaskService');
    const startSpy = jest.spyOn(backgroundTaskService, 'startBackgroundInference').mockResolvedValueOnce({
      status: 'start_failed',
      serviceRunning: false,
      degraded: true,
      required: true,
      requirementSatisfied: false,
      failureCategory: 'security_exception',
    });
    const stopSpy = jest.spyOn(backgroundTaskService, 'stopBackgroundTask').mockResolvedValueOnce(undefined);

    try {
      const { getByTestId } = render(React.createElement(ChatScreen));
      await act(async () => {
        fireEvent.press(getByTestId('chat-qa-start-background-task'));
        await Promise.resolve();
      });

      expect(getByTestId('chat-qa-background-task-state-start_failed')).toBeTruthy();
      expect(getByTestId('chat-qa-background-task-failure-security_exception')).toBeTruthy();
      expect(stopSpy).toHaveBeenCalledWith('inference');
    } finally {
      startSpy.mockRestore();
      stopSpy.mockRestore();
    }
  });

  it('enables ready vision attachments and sends copied drafts with multimodal readiness', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    mockUseChatImageAttachments.mockImplementation((options) => ({
      drafts: [copiedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 3,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
      options,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([consumedDraftImageAttachment]);
    mockAppendUserMessage.mockImplementationOnce(async (_content, options) => {
      options?.onUserMessageAppended?.({ id: 'message-appended' });
    });

    render(React.createElement(ChatScreen));

    expect(mockUseChatImageAttachments.mock.calls[mockUseChatImageAttachments.mock.calls.length - 1][0]).toEqual(
      expect.objectContaining({
        enabled: true,
        disabledReason: 'chat.visionReadiness.ready',
      }),
    );
    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      attachmentDrafts: [copiedDraftImageAttachment],
      imageAttachmentsEnabled: true,
      imageAttachmentsDisabledReason: 'chat.visionReadiness.ready',
      audioAttachmentsSupported: false,
      audioAttachmentsEnabled: false,
      audioAttachmentsDisabledReason: 'chat.attachments.audioModelUnsupported',
      isImageAttachmentActionBusy: false,
    }));

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('Describe this image');
    });

    expect(mockAppendUserMessage).toHaveBeenCalledWith(
      'Describe this image',
      expect.objectContaining({
        attachmentDrafts: [consumedDraftImageAttachment],
        multimodalReadiness: expect.objectContaining({
          status: 'ready',
          support: ['vision'],
        }),
        onUserMessageAppended: expect.any(Function),
      }),
    );
    expect(mockConsumeAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockCommitAttachmentDrafts).not.toHaveBeenCalled();
  });

  it('does not reuse stale mixed readiness for audio-only model metadata', () => {
    const projector = createVisionProjector();
    const model = createVisionModel({
      chatModalities: ['text', 'audio'],
      selectedProjectorId: projector.id,
      projectorCandidates: [projector],
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'ready',
        projectorId: projector.id,
        support: ['audio'],
        requestedSupport: ['vision', 'audio'],
        checkedAt: 1,
      },
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'initializing',
        projectorId: getCanonicalVisionProjectorId(projector),
        support: [],
        requestedSupport: ['audio'],
      }),
    );

    registry.saveModels([model]);

    render(React.createElement(ChatScreen));

    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      imageAttachmentsEnabled: false,
      imageAttachmentsDisabledReason: 'chat.visionReadiness.initializing',
      audioAttachmentsSupported: true,
      audioAttachmentsEnabled: false,
      audioAttachmentsDisabledReason: 'chat.attachments.audioRuntimeUnavailable',
    }));
  });

  it('reports runtime unavailable when the displayed audio model differs from the engine model', async () => {
    const projector = createVisionProjector();
    registry.saveModels([
      createVisionModel({
        chatModalities: ['text', 'audio'],
        selectedProjectorId: projector.id,
        projectorCandidates: [projector],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          projectorId: projector.id,
          support: ['audio'],
          requestedSupport: ['audio'],
          checkedAt: 1,
        },
      }),
    ]);
    mockEngineState = {
      activeModelId: 'other/model',
      status: 'ready',
    };

    const view = render(React.createElement(ChatScreen));

    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      audioAttachmentsSupported: true,
      audioAttachmentsEnabled: false,
      audioAttachmentsDisabledReason: 'chat.attachments.audioRuntimeUnavailable',
    }));
    await act(async () => { view.rerender(React.createElement(ChatScreen)); });
    expect(mockLoadModel).toHaveBeenCalledWith('author/model-q4', expect.anything());
  });

  it('never enables image attachments for an active audio-only variant', () => {
    const projector = createVisionProjector({ ownerVariantId: 'audio-variant' });
    const model = createVisionModel({
      chatModalities: ['text', 'vision'],
      activeVariantId: 'audio-variant',
      resolvedFileName: 'audio.gguf',
      variants: [{
        variantId: 'audio-variant',
        fileName: 'audio.gguf',
        quantizationLabel: 'Q4_K_M',
        size: 1,
        chatModalities: ['text', 'audio'],
        projectorCandidates: [projector],
        selectedProjectorId: projector.id,
      }],
      selectedProjectorId: projector.id,
      projectorCandidates: [projector],
      multimodalReadiness: {
        modelId: 'author/model-q4',
        variantId: 'audio-variant',
        status: 'ready',
        projectorId: projector.id,
        support: ['audio'],
        requestedSupport: ['audio'],
        checkedAt: 1,
      },
    });
    registry.saveModels([model]);

    render(React.createElement(ChatScreen));

    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      imageAttachmentsEnabled: false,
      imageAttachmentsDisabledReason: 'chat.visionReadiness.unsupported',
      audioAttachmentsSupported: true,
      audioAttachmentsEnabled: true,
    }));
  });

  it('does not request stale audio readiness owned by another model', () => {
    const projector = createVisionProjector();
    const model = createVisionModel({
      chatModalities: undefined,
      selectedProjectorId: projector.id,
      projectorCandidates: [projector],
      multimodalReadiness: {
        modelId: 'other/model',
        status: 'ready',
        projectorId: projector.id,
        support: ['audio'],
        requestedSupport: ['audio'],
        checkedAt: 1,
      },
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(expect.objectContaining({
      modelId: 'author/model-q4',
      status: 'initializing',
      projectorId: getCanonicalVisionProjectorId(projector),
      support: [],
      requestedSupport: ['vision'],
    }));
  });

  it.each([
    {
      label: 'vision-only',
      parentModalities: ['text', 'audio'] as const,
      variantModalities: ['text', 'vision'] as const,
      support: ['vision'] as const,
      expectedImageEnabled: true,
      expectedAudioEnabled: false,
    },
    {
      label: 'mixed',
      parentModalities: ['text'] as const,
      variantModalities: ['text', 'vision', 'audio'] as const,
      support: ['vision', 'audio'] as const,
      expectedImageEnabled: true,
      expectedAudioEnabled: true,
    },
  ])('enables exact composer modalities for an active $label variant', ({
    label,
    parentModalities,
    variantModalities,
    support,
    expectedImageEnabled,
    expectedAudioEnabled,
  }) => {
    const variantId = `${label}-variant`;
    const projector = createVisionProjector({ ownerVariantId: variantId });
    const model = createVisionModel({
      chatModalities: [...parentModalities],
      activeVariantId: variantId,
      resolvedFileName: `${label}.gguf`,
      variants: [{
        variantId,
        fileName: `${label}.gguf`,
        quantizationLabel: 'Q4_K_M',
        size: 1,
        chatModalities: [...variantModalities],
        projectorCandidates: [projector],
        selectedProjectorId: projector.id,
      }],
      selectedProjectorId: projector.id,
      projectorCandidates: [projector],
      multimodalReadiness: {
        modelId: 'author/model-q4',
        variantId,
        status: 'ready',
        projectorId: projector.id,
        support: [...support],
        requestedSupport: [...support],
        checkedAt: 1,
      },
    });
    registry.saveModels([model]);

    render(React.createElement(ChatScreen));

    expect(resolveFallbackMultimodalReadiness(model, model.id)).toEqual(expect.objectContaining({
      status: 'ready',
      variantId,
      projectorId: projector.id,
      support: [...support],
      requestedSupport: [...support],
    }));
    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      imageAttachmentsEnabled: expectedImageEnabled,
      imageAttachmentsDisabledReason: 'chat.visionReadiness.ready',
      audioAttachmentsSupported: expectedAudioEnabled,
      audioAttachmentsEnabled: expectedAudioEnabled,
    }));
  });

  it('uses initializing fallback for vision models with a selected downloaded projector and no persisted readiness', () => {
    registry.saveModels([
      createVisionModel({
        selectedProjectorId: 'author/model-q4-mmproj',
        projectorCandidates: [
          createVisionProjector({
            matchStatus: 'user_selected',
          }),
        ],
      }),
    ]);
    mockUseChatImageAttachments.mockImplementation((options) => ({
      drafts: [],
      isPicking: false,
      remainingSlots: 4,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
      options,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([consumedDraftImageAttachment]);

    render(React.createElement(ChatScreen));

    expect(mockUseChatImageAttachments.mock.calls[mockUseChatImageAttachments.mock.calls.length - 1][0]).toEqual(
      expect.objectContaining({
        enabled: false,
        disabledReason: 'chat.visionReadiness.initializing',
      }),
    );
    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      imageAttachmentsEnabled: false,
      imageAttachmentsDisabledReason: 'chat.visionReadiness.initializing',
    }));
    expect(lastChatInputBarProps.imageAttachmentsDisabledReason).not.toBe('chat.visionReadiness.missingProjector');
    expect(resolveFallbackMultimodalReadiness(registry.getModel('author/model-q4'), 'author/model-q4')).toEqual(
      expect.objectContaining({
        status: 'initializing',
        projectorId: getCanonicalVisionProjectorId(),
        requestedSupport: ['vision'],
      }),
    );
  });

  it('uses initializing fallback for a single downloaded projector without a selected projector id', () => {
    const model = createVisionModel({
      projectorCandidates: [createVisionProjector()],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'initializing',
        projectorId: getCanonicalVisionProjectorId(),
        requestedSupport: ['vision'],
      }),
    );

    registry.saveModels([model]);
    render(React.createElement(ChatScreen));

    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      imageAttachmentsEnabled: false,
      imageAttachmentsDisabledReason: 'chat.visionReadiness.initializing',
    }));
  });

  it('uses projector fallback readiness for audio-only model metadata', () => {
    const projector = createVisionProjector();
    const model = createVisionModel({
      chatModalities: ['text', 'audio'],
      selectedProjectorId: projector.id,
      projectorCandidates: [projector],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'initializing',
        projectorId: getCanonicalVisionProjectorId(projector),
        support: [],
        requestedSupport: ['audio'],
      }),
    );
  });

  it('preserves checked unsupported readiness for audio-only model metadata', () => {
    const projector = createVisionProjector();
    const model = createVisionModel({
      chatModalities: ['text', 'audio'],
      selectedProjectorId: projector.id,
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'unsupported',
        projectorId: projector.id,
        support: [],
        requestedSupport: ['audio'],
        failureReason: 'runtime_did_not_report_audio',
        checkedAt: 1,
      },
      projectorCandidates: [projector],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'unsupported',
        projectorId: projector.id,
        support: [],
        requestedSupport: ['audio'],
      }),
    );
  });

  it('does not preserve legacy ready readiness when requested native modalities expand', () => {
    const projector = createVisionProjector();
    const model = createVisionModel({
      chatModalities: ['text', 'vision', 'audio'],
      selectedProjectorId: projector.id,
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'ready',
        projectorId: projector.id,
        support: ['vision'],
        checkedAt: 1,
      },
      projectorCandidates: [projector],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'initializing',
        projectorId: getCanonicalVisionProjectorId(projector),
        support: [],
        requestedSupport: ['vision', 'audio'],
      }),
    );
  });

  it('preserves partial ready readiness after all requested native modalities were checked', () => {
    const projector = createVisionProjector();
    const model = createVisionModel({
      chatModalities: ['text', 'vision', 'audio'],
      selectedProjectorId: projector.id,
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'ready',
        projectorId: projector.id,
        support: ['vision'],
        requestedSupport: ['vision', 'audio'],
        checkedAt: 1,
      },
      projectorCandidates: [projector],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'ready',
        projectorId: projector.id,
        support: ['vision'],
        requestedSupport: ['vision', 'audio'],
      }),
    );
  });

  it('uses runtime-compatible fallback when projector metadata is present before chat modalities hydrate', () => {
    const model = createVisionModel({
      chatModalities: undefined,
      projectorCandidates: [createVisionProjector()],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'initializing',
        projectorId: getCanonicalVisionProjectorId(),
        requestedSupport: ['vision'],
      }),
    );
  });

  it('refreshes stale persisted missing-projector readiness when projector metadata hydrates', () => {
    const model = createVisionModel({
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'missing_projector',
        support: [],
        checkedAt: 1,
      },
      projectorCandidates: [createVisionProjector()],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'initializing',
        projectorId: getCanonicalVisionProjectorId(),
        requestedSupport: ['vision'],
      }),
    );
  });

  it('does not preserve stale ready readiness when current projector resolution is missing', () => {
    const model = createVisionModel({
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'ready',
        projectorId: 'author/model-q4-mmproj',
        support: ['vision'],
        checkedAt: 1,
      },
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'missing_projector',
        support: [],
        requestedSupport: ['vision'],
      }),
    );
  });

  it('does not preserve stale ready readiness when current projector resolution is ambiguous', () => {
    const model = createVisionModel({
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'ready',
        projectorId: 'author/model-q4-mmproj-a',
        support: ['vision'],
        checkedAt: 1,
      },
      projectorCandidates: [
        createVisionProjector({
          id: 'author/model-q4-mmproj-a',
          fileName: 'mmproj-a.gguf',
          downloadUrl: 'https://example.com/mmproj-a.gguf',
        }),
        createVisionProjector({
          id: 'author/model-q4-mmproj-b',
          fileName: 'mmproj-b.gguf',
          downloadUrl: 'https://example.com/mmproj-b.gguf',
        }),
      ],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'ambiguous_projector',
        support: [],
        requestedSupport: ['vision'],
      }),
    );
  });

  it.each([
    ['available', 'missing_projector'],
    ['queued', 'projector_downloading'],
    ['downloading', 'projector_downloading'],
    ['paused', 'projector_downloading'],
    ['failed', 'failed'],
  ] as const)(
    'does not preserve stale ready readiness for a %s selected projector',
    (lifecycleStatus, expectedStatus) => {
      const model = createVisionModel({
        selectedProjectorId: 'author/model-q4-mmproj',
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'ready',
          projectorId: 'author/model-q4-mmproj',
          support: ['vision'],
          checkedAt: 1,
        },
        projectorCandidates: [
          createVisionProjector({
            lifecycleStatus,
            matchReason: lifecycleStatus === 'failed' ? 'Checksum mismatch' : undefined,
          }),
        ],
      });

      expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
        expect.objectContaining({
          modelId: 'author/model-q4',
          status: expectedStatus,
          support: [],
          requestedSupport: ['vision'],
        }),
      );
    },
  );

  it('preserves unsupported runtime readiness only for the same downloaded projector', () => {
    const model = createVisionModel({
      selectedProjectorId: 'author/model-q4-mmproj',
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'unsupported',
        projectorId: 'author/model-q4-mmproj',
        support: [],
        requestedSupport: ['vision'],
        checkedAt: 1,
      },
      projectorCandidates: [createVisionProjector()],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        status: 'unsupported',
        projectorId: 'author/model-q4-mmproj',
      }),
    );
  });

  it('preserves a runtime failure for the same downloaded projector until runtime refresh succeeds', () => {
    const model = createVisionModel({
      multimodalReadiness: {
        modelId: 'author/model-q4',
        status: 'failed',
        projectorId: 'author/model-q4-mmproj',
        support: ['vision'],
        requestedSupport: ['vision'],
        failureReason: 'Runtime init failed',
        checkedAt: 1,
      },
      projectorCandidates: [createVisionProjector()],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        status: 'failed',
        projectorId: 'author/model-q4-mmproj',
        failureReason: 'Runtime init failed',
      }),
    );
  });

  it.each(['downloading', 'paused'] as const)(
    'uses projector_downloading fallback for a %s projector',
    (lifecycleStatus) => {
      const model = createVisionModel({
        projectorCandidates: [createVisionProjector({ lifecycleStatus })],
      });

      expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
        expect.objectContaining({
          modelId: 'author/model-q4',
          status: 'projector_downloading',
          projectorId: getCanonicalVisionProjectorId(),
          requestedSupport: ['vision'],
        }),
      );
    },
  );

  it('uses failed fallback with projector id and failure reason for a failed projector', () => {
    const model = createVisionModel({
      projectorCandidates: [
        createVisionProjector({
          lifecycleStatus: 'failed',
          matchReason: 'Checksum mismatch',
        }),
      ],
    });

    expect(resolveFallbackMultimodalReadiness(model, 'author/model-q4')).toEqual(
      expect.objectContaining({
        modelId: 'author/model-q4',
        status: 'failed',
        projectorId: getCanonicalVisionProjectorId(),
        failureReason: 'Checksum mismatch',
        requestedSupport: ['vision'],
      }),
    );
  });

  it('sends copied drafts for an image-only composer submission', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [copiedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 3,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([consumedDraftImageAttachment]);
    mockAppendUserMessage.mockImplementationOnce(async (_content, options) => {
      options?.onUserMessageAppended?.({ id: 'message-appended' });
    });

    render(React.createElement(ChatScreen));

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('');
    });

    expect(mockAppendUserMessage).toHaveBeenCalledWith(
      '',
      expect.objectContaining({
        attachmentDrafts: [consumedDraftImageAttachment],
        multimodalReadiness: expect.objectContaining({ status: 'ready' }),
        onUserMessageAppended: expect.any(Function),
      }),
    );
    expect(mockConsumeAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockCommitAttachmentDrafts).not.toHaveBeenCalled();
  });

  it('sends only copied drafts and clears failed leftovers after success', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [copiedDraftImageAttachment, failedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 2,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      clearFailedDrafts: mockClearFailedAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([consumedDraftImageAttachment]);

    render(React.createElement(ChatScreen));

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('Describe this image');
    });

    expect(mockAppendUserMessage).toHaveBeenCalledWith(
      'Describe this image',
      expect.objectContaining({
        attachmentDrafts: [consumedDraftImageAttachment],
        multimodalReadiness: expect.objectContaining({ status: 'ready' }),
      }),
    );
    expect(mockConsumeAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockClearFailedAttachmentDrafts).toHaveBeenCalledTimes(1);
  });

  it('sends text without attachment options and clears failed drafts when only failed drafts remain', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [failedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 3,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      clearFailedDrafts: mockClearFailedAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([]);

    render(React.createElement(ChatScreen));

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('Send text only');
    });

    expect(mockAppendUserMessage).toHaveBeenCalledWith(
      'Send text only',
      expect.not.objectContaining({
        attachmentDrafts: expect.anything(),
      }),
    );
    expect(mockConsumeAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockClearFailedAttachmentDrafts).toHaveBeenCalledTimes(1);
  });

  it('keeps consumed copied drafts and clears failed leftovers when generation fails after append', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    mockAppendUserMessage.mockImplementationOnce(async (_content, options) => {
      options?.onUserMessageAppended?.({ id: 'message-appended' });
      throw new Error('generation failed');
    });
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [copiedDraftImageAttachment, failedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 2,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      clearFailedDrafts: mockClearFailedAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([consumedDraftImageAttachment]);

    render(React.createElement(ChatScreen));

    let thrown: unknown;
    await act(async () => {
      try {
        await lastChatInputBarProps.onSendMessage('Describe this image');
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({
      message: 'generation failed',
      chatInputDraftConsumed: true,
    }));
    expect(mockConsumeAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockCommitAttachmentDrafts).not.toHaveBeenCalled();
    expect(mockDiscardAttachmentDrafts).not.toHaveBeenCalled();
    expect(mockClearFailedAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockClearAttachmentDrafts).not.toHaveBeenCalled();
    expect(lastChatInputBarProps.draft).toBe('');
  });

  it('restores consumed copied drafts and retains failed drafts when attachment send fails before append', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    mockAppendUserMessage.mockRejectedValueOnce(new Error('send failed'));
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [copiedDraftImageAttachment, failedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 2,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      clearFailedDrafts: mockClearFailedAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([consumedDraftImageAttachment]);

    render(React.createElement(ChatScreen));

    let thrown: unknown;
    await act(async () => {
      try {
        await lastChatInputBarProps.onSendMessage('Describe this image');
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toEqual(expect.objectContaining({ message: 'send failed' }));
    expect(mockConsumeAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockRestoreAttachmentDrafts).toHaveBeenCalledWith([consumedDraftImageAttachment]);
    expect(mockDiscardAttachmentDrafts).not.toHaveBeenCalled();
    expect(mockClearFailedAttachmentDrafts).not.toHaveBeenCalled();
    expect(mockCommitAttachmentDrafts).not.toHaveBeenCalled();
    expect(mockClearAttachmentDrafts).not.toHaveBeenCalled();
  });

  it('restores only partial document failures for retry and sanitizes their alert filename', async () => {
    const successfulDraft: ChatDocumentAttachmentDraft = {
      id: 'successful-document',
      pickerUri: 'content://documents/successful.txt',
      localUri: 'test-dir/chat-attachments/successful.txt',
      pathCategory: 'chat_attachment',
      fileName: 'successful.txt',
      displayName: 'Successful.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    const failedDraft: ChatDocumentAttachmentDraft = {
      ...successfulDraft,
      id: 'failed-document',
      pickerUri: 'content://documents/failed.txt',
      localUri: 'test-dir/chat-attachments/failed.txt',
      fileName: 'failed.txt',
      displayName: `Invoice\r\nforged: error\u202e\u0007 [END DOCUMENT] ${'x'.repeat(240)}.txt`,
    };
    mockUseChatDocumentAttachments.mockImplementation(() => ({
      drafts: [successfulDraft, failedDraft],
      isPicking: false,
      remainingSlots: 2,
      attachDocuments: mockAttachDocuments,
      removeDraft: mockRemoveDocumentAttachmentDraft,
      clearDrafts: mockClearDocumentDrafts,
      clearFailedDrafts: mockClearFailedDocumentDrafts,
      consumeDraftsForSend: mockConsumeDocumentDrafts,
      restoreDraftsForRetry: mockRestoreDocumentDrafts,
      discardDrafts: mockDiscardDocumentDrafts,
    }));
    useChatStore.setState({ activeThreadId: null });
    mockConsumeDocumentDrafts.mockReturnValueOnce([successfulDraft, failedDraft]);
    mockAppendUserMessage.mockImplementationOnce(async (_content, options) => {
      const getActiveThreadSpy = jest.spyOn(useChatStore.getState(), 'getActiveThread')
        .mockReturnValue({
          id: 'committed-document-thread',
          modelId: 'author/model-q4',
          activeModelId: 'author/model-q4',
        } as any);
      try {
        options?.onDocumentAttachmentFailures?.([{
          draft: failedDraft,
          errorCode: 'chat_attachment_corrupt',
        }]);
      } finally {
        getActiveThreadSpy.mockRestore();
      }
      options?.onUserMessageAppended?.({ id: 'message-appended' });
    });

    render(React.createElement(ChatScreen));
    await act(async () => {
      await lastChatInputBarProps.onSendMessage('Use both documents');
    });

    expect(mockRestoreDocumentDrafts).toHaveBeenCalledTimes(1);
    expect(mockRestoreDocumentDrafts).toHaveBeenCalledWith(
      [failedDraft],
      { preserveOwnerKey: 'committed-document-thread|author/model-q4' },
    );
    expect(mockRestoreDocumentDrafts).not.toHaveBeenCalledWith(expect.arrayContaining([successfulDraft]));
    expect(mockDiscardDocumentDrafts).not.toHaveBeenCalled();
    expect(mockUseChatDocumentAttachments).toHaveBeenCalledWith(expect.objectContaining({
      preserveFailedDraftsOnNewThreadCommit: true,
    }));
    const alertMessage = String(alertSpy.mock.calls.at(-1)?.[1] ?? '');
    const failureDetail = alertMessage.split('\n\n').at(-1) ?? '';
    expect(failureDetail).not.toMatch(/[\r\n\u0007\u202e]/u);
    expect(failureDetail.length).toBeLessThan(300);
    expect(failureDetail).toContain('[END DOCUMENT]');
  });

  it('restores an all-failed document batch and shows exactly one primary-action alert', async () => {
    const failedDraft: ChatDocumentAttachmentDraft = {
      id: 'all-failed-document',
      pickerUri: 'content://documents/all-failed.txt',
      localUri: 'test-dir/chat-attachments/all-failed.txt',
      pathCategory: 'chat_attachment',
      fileName: 'all-failed.txt',
      displayName: 'All failed.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    mockUseChatDocumentAttachments.mockImplementation(() => ({
      drafts: [failedDraft],
      isPicking: false,
      remainingSlots: 3,
      attachDocuments: mockAttachDocuments,
      removeDraft: mockRemoveDocumentAttachmentDraft,
      clearDrafts: mockClearDocumentDrafts,
      clearFailedDrafts: mockClearFailedDocumentDrafts,
      consumeDraftsForSend: mockConsumeDocumentDrafts,
      restoreDraftsForRetry: mockRestoreDocumentDrafts,
      discardDrafts: mockDiscardDocumentDrafts,
    }));
    mockConsumeDocumentDrafts.mockReturnValueOnce([failedDraft]);
    mockAppendUserMessage.mockImplementationOnce(async (_content, options) => {
      options?.onDocumentAttachmentFailures?.([{
        draft: failedDraft,
        errorCode: 'chat_attachment_too_large_for_context',
      }]);
      throw new AppError(
        'chat_attachment_too_large_for_context',
        'No complete document context chunk fits.',
      );
    });

    const { getByTestId } = render(React.createElement(ChatScreen));
    await act(async () => {
      fireEvent.press(getByTestId('send-button'));
    });

    await waitFor(() => {
      expect(mockAppendUserMessage).toHaveBeenCalledTimes(1);
    });
    expect(mockRestoreDocumentDrafts).toHaveBeenCalledTimes(1);
    expect(mockRestoreDocumentDrafts).toHaveBeenCalledWith([failedDraft]);
    expect(mockDiscardDocumentDrafts).not.toHaveBeenCalled();
    expect(lastChatInputBarProps.draft).toBe('Edited from test');
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith(
      'common.actionFailed',
      expect.stringContaining('All failed.txt'),
    );
  });

  it('rotates uncommitted attachment owners and clears retry text for an explicit new chat', async () => {
    useChatStore.setState({
      activeThreadId: null,
      newThreadRevision: 7,
    });
    mockAppendUserMessage.mockRejectedValueOnce(new Error('send failed'));

    const { getByTestId } = render(React.createElement(ChatScreen));

    expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({
      ownerKey: 'new-thread:7|author/model-q4',
    }));
    await act(async () => {
      fireEvent.press(getByTestId('send-button'));
    });
    await waitFor(() => {
      expect(lastChatInputBarProps.draft).toBe('Edited from test');
    });

    act(() => {
      useChatStore.getState().beginNewThread();
    });

    await waitFor(() => {
      expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({
        ownerKey: 'new-thread:8|author/model-q4',
      }));
      expect(lastChatInputBarProps.draft).toBe('');
    });
  });

  it('discards consumed copied drafts when their copied file is missing before append', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    mockAppendUserMessage.mockRejectedValueOnce(
      new AppError('chat_attachment_missing', 'Attachment file is missing.', {
        details: {
          attachmentId: consumedDraftImageAttachment.id,
          attachmentIds: [consumedDraftImageAttachment.id],
        },
      }),
    );
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [copiedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 3,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([consumedDraftImageAttachment]);

    render(React.createElement(ChatScreen));

    await act(async () => {
      try {
        await lastChatInputBarProps.onSendMessage('Describe this image');
      } catch {
        // expected
      }
    });

    expect(mockConsumeAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockDiscardAttachmentDrafts).toHaveBeenCalledWith([consumedDraftImageAttachment], 'missing copied drafts after failed send');
    expect(mockRestoreAttachmentDrafts).not.toHaveBeenCalled();
  });

  it('discards id-less consumed copied drafts when a missing attachment error has no usable ids', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    const idlessConsumedDraft = {
      ...consumedDraftImageAttachment,
      id: undefined,
      localUri: 'test-dir/chat-attachments/idless-draft.jpg',
      previewUri: 'test-dir/chat-attachments/idless-draft-thumb.jpg',
    };
    mockAppendUserMessage.mockRejectedValueOnce(
      new AppError('chat_attachment_missing', 'Attachment file is missing.', {
        details: {
          attachmentIds: [],
          pathCategories: ['chat_attachment'],
        },
      }),
    );
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [copiedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 3,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([idlessConsumedDraft]);

    render(React.createElement(ChatScreen));

    await act(async () => {
      try {
        await lastChatInputBarProps.onSendMessage('Describe this image');
      } catch {
        // expected
      }
    });

    expect(mockConsumeAttachmentDrafts).toHaveBeenCalledTimes(1);
    expect(mockDiscardAttachmentDrafts).toHaveBeenCalledWith(
      [idlessConsumedDraft],
      'missing copied drafts after failed send',
    );
    expect(mockRestoreAttachmentDrafts).not.toHaveBeenCalled();
  });

  it('only discards missing consumed drafts and restores remaining copied drafts before append', async () => {
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    mockAppendUserMessage.mockRejectedValueOnce(
      new AppError('chat_attachment_missing', 'Attachment file is missing.', {
        details: {
          attachmentIds: [consumedDraftImageAttachment.id],
        },
      }),
    );
    mockUseChatImageAttachments.mockImplementation(() => ({
      drafts: [copiedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 2,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
    }));
    mockConsumeAttachmentDrafts.mockReturnValueOnce([
      consumedDraftImageAttachment,
      secondConsumedDraftImageAttachment,
    ]);

    render(React.createElement(ChatScreen));

    await act(async () => {
      try {
        await lastChatInputBarProps.onSendMessage('Describe this image');
      } catch {
        // expected
      }
    });

    expect(mockDiscardAttachmentDrafts).toHaveBeenCalledWith(
      [consumedDraftImageAttachment],
      'missing copied drafts after failed send',
    );
    expect(mockRestoreAttachmentDrafts).toHaveBeenCalledWith([secondConsumedDraftImageAttachment]);
  });

  it('sends text only without committing copied drafts when readiness turns off', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Text model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
        chatModalities: ['text'],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'text_only',
          support: [],
          checkedAt: 1,
        },
      },
    ]);
    mockUseChatImageAttachments.mockImplementation((options) => ({
      drafts: [copiedDraftImageAttachment],
      isPicking: false,
      remainingSlots: 3,
      attachImages: mockAttachImages,
      removeDraft: mockRemoveAttachmentDraft,
      clearDrafts: mockClearAttachmentDrafts,
      commitDrafts: mockCommitAttachmentDrafts,
      consumeDraftsForSend: mockConsumeAttachmentDrafts,
      restoreDraftsForRetry: mockRestoreAttachmentDrafts,
      discardDrafts: mockDiscardAttachmentDrafts,
      options,
    }));

    render(React.createElement(ChatScreen));

    expect(mockUseChatImageAttachments.mock.calls[mockUseChatImageAttachments.mock.calls.length - 1][0]).toEqual(
      expect.objectContaining({
        enabled: false,
        disabledReason: 'chat.visionReadiness.textOnly',
      }),
    );
    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      imageAttachmentsEnabled: false,
      imageAttachmentsDisabledReason: 'chat.visionReadiness.textOnly',
    }));

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('Describe this image');
    });

    expect(mockAppendUserMessage).toHaveBeenCalledWith(
      'Describe this image',
      expect.not.objectContaining({
        attachmentDrafts: expect.anything(),
      }),
    );
    expect(mockCommitAttachmentDrafts).not.toHaveBeenCalled();
    expect(mockClearAttachmentDrafts).not.toHaveBeenCalled();
  });

  it('keeps auto-scroll armed when content grows without user dragging the list', () => {
    expect(
      getNextShouldStickToBottom(
        true,
        {
          contentOffset: { x: 0, y: 0 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: 640 },
        },
        false,
      ),
    ).toBe(true);
  });

  it('turns off auto-scroll only after the user drags away from the bottom', () => {
    expect(
      getNextShouldStickToBottom(
        true,
        {
          contentOffset: { x: 0, y: 240 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: 640 },
        },
        true,
      ),
    ).toBe(false);
  });

  describe('exported helper functions', () => {
    it('getNextShouldStickToBottom returns current value when not interacting or metrics are invalid', () => {
      expect(getNextShouldStickToBottom(false, {
        contentOffset: { x: 0, y: 0 },
        contentSize: { width: 0, height: 1000 },
        layoutMeasurement: { width: 0, height: 500 },
      }, false)).toBe(false);

      expect(getNextShouldStickToBottom(true, {
        contentOffset: { x: 0, y: Number.NaN },
        contentSize: { width: 0, height: 1000 },
        layoutMeasurement: { width: 0, height: 500 },
      }, true)).toBe(true);
    });

    it('getNextShouldStickToBottom arms/disarms based on distance from bottom with hysteresis', () => {
      // at bottom (distance=0) => arm
      expect(getNextShouldStickToBottom(false, {
        contentOffset: { x: 0, y: 500 },
        contentSize: { width: 0, height: 1000 },
        layoutMeasurement: { width: 0, height: 500 },
      }, true)).toBe(true);

      // far from bottom (distance=500) => disarm
      expect(getNextShouldStickToBottom(true, {
        contentOffset: { x: 0, y: 0 },
        contentSize: { width: 0, height: 1000 },
        layoutMeasurement: { width: 0, height: 500 },
      }, true)).toBe(false);

      // within hysteresis band (distance=50) => keep current
      expect(getNextShouldStickToBottom(true, {
        contentOffset: { x: 0, y: 450 },
        contentSize: { width: 0, height: 1000 },
        layoutMeasurement: { width: 0, height: 500 },
      }, true)).toBe(true);
      expect(getNextShouldStickToBottom(false, {
        contentOffset: { x: 0, y: 450 },
        contentSize: { width: 0, height: 1000 },
        layoutMeasurement: { width: 0, height: 500 },
      }, true)).toBe(false);
    });

    it('getFlashListAutoScrollBottomThreshold and handleAndroidBackNavigation cover edge cases', () => {
      expect(getFlashListAutoScrollBottomThreshold(0)).toBe(0.02);
      expect(getFlashListAutoScrollBottomThreshold(-10)).toBe(0.02);
      expect(getFlashListAutoScrollBottomThreshold(20)).toBe(1);
      expect(getFlashListAutoScrollBottomThreshold(1600)).toBe(0.02);

      const onGoBack = jest.fn();
      expect(handleAndroidBackNavigation({ canGoBack: false, onGoBack })).toBe(false);
      expect(handleAndroidBackNavigation({ canGoBack: true, onGoBack })).toBe(true);
      expect(onGoBack).toHaveBeenCalledTimes(1);
    });
  });
  it('keeps auto-scroll armed after a small scroll near the bottom', () => {
    expect(
      getNextShouldStickToBottom(
        true,
        {
          contentOffset: { x: 0, y: 548 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: 640 },
        },
        true,
      ),
    ).toBe(true);
  });

  it('keeps auto-scroll stable inside the hysteresis band', () => {
    const scrollEvent = {
      contentOffset: { x: 0, y: 520 },
      contentSize: { width: 320, height: 1200 },
      layoutMeasurement: { width: 320, height: 640 },
    };

    expect(getNextShouldStickToBottom(true, scrollEvent, true)).toBe(true);
    expect(getNextShouldStickToBottom(false, scrollEvent, true)).toBe(false);
  });

  it('re-arms auto-scroll only when the user scrolls back to the bottom', () => {
    expect(
      getNextShouldStickToBottom(
        false,
        {
          contentOffset: { x: 0, y: 556 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: 640 },
        },
        true,
      ),
    ).toBe(true);
  });

  it('converts the FlashList bottom threshold from pixels into a viewport ratio', () => {
    expect(getFlashListAutoScrollBottomThreshold(640)).toBeCloseTo(32 / 640);
    expect(getFlashListAutoScrollBottomThreshold(1)).toBe(1);
    expect(getFlashListAutoScrollBottomThreshold(0)).toBe(0.02);
  });

  it('uses the measured list viewport height to compute the FlashList bottom threshold', () => {
    const { getByTestId } = render(React.createElement(ChatScreen));

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(0.02);

    act(() => {
      fireEvent(getByTestId('chat-list-viewport'), 'layout', {
        nativeEvent: {
          layout: {
            x: 0,
            y: 0,
            width: 320,
            height: 640,
          },
        },
      });
    });

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold)
      .toBeCloseTo(32 / 640);
  });

  it('passes the chat content blur target to floating chrome and modal sheets', () => {
    const { getByTestId } = render(React.createElement(ChatScreen));

    const blurTarget = lastPresetSelectorProps?.androidContentBlurTargetRef;
    const contentBlurTarget = getByTestId('chat-warmup-content-blur-target');

    expect(contentBlurTarget).toBeTruthy();
    expect(blurTarget).toBeTruthy();
    expect(lastChatInputBarProps?.androidContentBlurTargetRef).toBe(blurTarget);
    expect(lastModelParametersSheetProps?.androidContentBlurTargetRef).toBe(blurTarget);
    expect(lastErrorReportSheetProps?.androidContentBlurTargetRef).toBe(blurTarget);
    expect(() => contentBlurTarget.findByProps({ testID: 'chat-input-bar' })).toThrow();
  });

  it('clears the list-touch guard after drag end so auto-follow can resume without touchEnd', () => {
    jest.useFakeTimers();
    const originalRequestAnimationFrame = global.requestAnimationFrame;
    const rafSpy = jest.fn((callback: FrameRequestCallback) => originalRequestAnimationFrame(callback));
    global.requestAnimationFrame = rafSpy as typeof global.requestAnimationFrame;

    try {
      const { getByTestId } = render(React.createElement(ChatScreen));

      // Ignore any initial auto-follow scheduling from mount effects.
      rafSpy.mockClear();

      fireEvent(getByTestId('chat-flash-list'), 'scrollBeginDrag', {
        nativeEvent: {
          contentOffset: { x: 0, y: 556 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: 640 },
        },
      });

      // Drag ends near the bottom and should re-arm auto-follow.
      fireEvent(getByTestId('chat-flash-list'), 'scrollEndDrag', {
        nativeEvent: {
          contentOffset: { x: 0, y: 556 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: 640 },
        },
      });

      act(() => {
        jest.runOnlyPendingTimers();
      });

      rafSpy.mockClear();
      fireEvent(getByTestId('chat-flash-list'), 'contentSizeChange', 320, 1400);

      expect(rafSpy).toHaveBeenCalledTimes(1);
    } finally {
      global.requestAnimationFrame = originalRequestAnimationFrame;
      jest.useRealTimers();
    }
  });

  it('clears stale Android keyboard spacing when the document picker returns without a hide event', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const screenHeight = Dimensions.get('screen').height;
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 360, 56, 0, screenHeight - 56);
    });
    const keyboardListeners = new Map<string, Array<(event: any) => void>>();
    const addKeyboardListenerSpy = jest.spyOn(Keyboard, 'addListener').mockImplementation((eventName, listener) => {
      keyboardListeners.set(eventName, [
        ...(keyboardListeners.get(eventName) ?? []),
        listener as (event: any) => void,
      ]);
      return { remove: jest.fn() } as any;
    });
    const dismissKeyboardSpy = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);

    try {
      mockEngineState = {
        activeModelId: 'author/model-q4',
        loadProgress: 0.5,
        status: 'initializing',
      };
      const { getByTestId } = render(React.createElement(ChatScreen));
      const hiddenKeyboardBannerBottom = getByTestId('model-warmup-banner-container').props.style.bottom;
      const emitKeyboardShow = () => keyboardListeners.get('keyboardDidShow')?.forEach((listener) => {
        listener({
          endCoordinates: {
            height: 320,
            screenY: screenHeight - 320,
          },
        });
      });

      fireEvent.press(getByTestId('chat-header-actions'));
      fireEvent.press(getByTestId('chat-tools-expand'));
      expect(getByTestId('chat-tools-expand').props.accessibilityState.expanded).toBe(true);
      expect(dismissKeyboardSpy).toHaveBeenCalledTimes(1);
      dismissKeyboardSpy.mockClear();
      act(emitKeyboardShow);
      expect(getByTestId('chat-header-actions').props.accessibilityState.expanded).toBe(false);
      expect(getByTestId('model-warmup-banner-container').props.style.bottom)
        .toBeGreaterThan(hiddenKeyboardBannerBottom);

      mockAttachDocuments.mockImplementationOnce(async () => {
        // Android can deliver a late frame/show event while the external picker is opening,
        // then omit keyboardDidHide while the React Native activity is paused.
        emitKeyboardShow();
      });

      await act(async () => {
        await lastChatInputBarProps.onAttachDocuments();
      });

      expect(dismissKeyboardSpy).toHaveBeenCalledTimes(1);
      expect(mockAttachDocuments).toHaveBeenCalledTimes(1);
      expect(getByTestId('model-warmup-banner-container').props.style.bottom)
        .toBe(hiddenKeyboardBannerBottom);
    } finally {
      measure.mockRestore();
      dismissKeyboardSpy.mockRestore();
      addKeyboardListenerSpy.mockRestore();
    }
  });

  it('requests a fresh native snapshot when the picker restores the keyboard at the same height', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const stop = jest.fn();
    const observe = jest.spyOn(keyboardInsets, 'observeAndroidKeyboardInsets').mockReturnValue(stop);
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 360, 56, 0, 700);
    });
    const setHidden = jest.fn();
    try {
      const view = render(
        <ChatTabBarVisibilityContext.Provider value={setHidden}>
          <ChatScreen />
        </ChatTabBarVisibilityContext.Provider>,
      );
      const update = observe.mock.calls[0][1];
      act(() => update(533));
      const spacer = () => view.getByTestId('chat-android-keyboard-spacer').props.style.height;
      expect(spacer()).toBe(223);
      mockAttachDocuments.mockImplementationOnce(async () => {
        update(null);
        update(533);
      });
      await act(async () => { await lastChatInputBarProps.onAttachDocuments(); });
      expect(stop).toHaveBeenCalledTimes(1);
      expect(observe).toHaveBeenCalledTimes(2);
      act(() => observe.mock.calls[1][1](533));
      expect(spacer()).toBe(223);
      expect(setHidden).toHaveBeenLastCalledWith(true);
      view.unmount();
      expect(setHidden).toHaveBeenLastCalledWith(false);
      expect(stop).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
      measure.mockRestore();
      observe.mockRestore();
    }
  });

  it.each(['default', 'glass'] as const)('moves the %s composer only on request for a stable floating IME', themeId => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    jest.useFakeTimers();
    const observe = jest.spyOn(keyboardInsets, 'observeAndroidKeyboardInsets').mockReturnValue(jest.fn());
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 360, 56, 0, 477);
    });
    const navigation = jest.requireMock('@react-navigation/native');
    const chat = () => (
      <StaticThemeProvider themeId={themeId} resolvedMode="light"><ChatScreen /></StaticThemeProvider>
    );
    try {
      const view = render(chat());
      const update = observe.mock.calls[0][1];
      const input = view.getByTestId('chat-input-bar');
      const button = () => view.queryByTestId('chat-move-input');
      const move = () => fireEvent.press(view.getByTestId('chat-move-input'));
      const raised = () => view.getByTestId('chat-composer-layout').props.style?.flexDirection === 'column-reverse';
      const settle = () => act(() => { jest.advanceTimersByTime(500); });

      act(() => update(null, true));
      settle();
      expect(button()).toBeNull();
      act(() => lastChatInputBarProps.onInputFocusChange(true));
      act(() => { jest.advanceTimersByTime(100); });
      expect(button()).toBeNull();
      // A fully resized window has zero overlap too, but the IME has a real edge.
      act(() => update(533));
      settle();
      expect(button()).toBeNull();
      act(() => update(null));
      settle();
      expect(button()).toBeNull();

      act(() => update(null, true));
      settle();
      expect(raised()).toBe(false);
      act(() => lastChatInputBarProps.onDraftChange('Keep this draft'));
      move();
      expect(raised()).toBe(true);
      expect(view.getByTestId('chat-input-bar')).toBe(input);
      expect(lastChatInputBarProps.draft).toBe('Keep this draft');
      expect(view.getByTestId('chat-keyboard-avoiding-view').props.style).toBeUndefined();
      expect(view.queryByTestId('chat-android-keyboard-spacer')).toBeNull();
      move();
      expect(raised()).toBe(false);
      move();
      act(() => update(533));
      expect(button()).toBeNull();
      expect(raised()).toBe(false);

      const raiseAgain = () => {
        act(() => update(null, true));
        settle();
        move();
        expect(raised()).toBe(true);
      };
      raiseAgain();
      act(() => update(null));
      expect(raised()).toBe(false);
      raiseAgain();
      act(() => lastChatInputBarProps.onInputFocusChange(false));
      expect(raised()).toBe(false);
      expect(button()).toBeNull();
      act(() => lastChatInputBarProps.onInputFocusChange(true));
      raiseAgain();
      act(() => { useChatStore.getState().setActiveThread(null); });
      // The session mock reads the current store once per render.
      view.rerender(chat());
      expect(raised()).toBe(false);
      raiseAgain();
      navigation.__setIsFocused(false);
      view.rerender(chat());
      expect(raised()).toBe(false);
      expect(button()).toBeNull();
      view.unmount();
    } finally {
      navigation.__setIsFocused(true);
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
      measure.mockRestore();
      observe.mockRestore();
      jest.useRealTimers();
    }
  });

  it('reclaims the standard tab bar in a resized split window even when the IME needs no spacer', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const observe = jest.spyOn(keyboardInsets, 'observeAndroidKeyboardInsets').mockReturnValue(jest.fn());
    const focused = jest.spyOn(jest.requireMock('@react-navigation/native'), 'useIsFocused').mockReturnValue(true);
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 360, 56, 0, 177);
    });
    const setHidden = jest.fn();
    const chat = () => (
      <ChatTabBarVisibilityContext.Provider value={setHidden}>
        <ChatScreen />
      </ChatTabBarVisibilityContext.Provider>
    );
    try {
      const view = render(chat());
      const update = observe.mock.calls[0][1];
      expect(setHidden).not.toHaveBeenCalled();
      // Android moved the lower window up. Its local bottom is already at the IME edge.
      act(() => update(233));
      expect(view.queryByTestId('chat-android-keyboard-spacer')).toBeNull();
      expect(setHidden).toHaveBeenLastCalledWith(true);
      act(() => update(null));
      expect(setHidden).toHaveBeenLastCalledWith(false);
      act(() => update(233));
      focused.mockReturnValue(false);
      view.rerender(chat());
      expect(setHidden.mock.calls).toEqual([[true], [false], [true], [false]]);
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
      measure.mockRestore();
      focused.mockRestore();
      observe.mockRestore();
    }
  });

  it('hides glass tabs for a resized window and a small IME without moving the composer into normal flow', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const observe = jest.spyOn(keyboardInsets, 'observeAndroidKeyboardInsets').mockReturnValue(jest.fn());
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 360, 56, 0, 477);
    });
    const setHidden = jest.fn();
    try {
      const view = render(
        <ChatTabBarVisibilityContext.Provider value={setHidden}>
          <StaticThemeProvider themeId="glass" resolvedMode="light">
            <ChatScreen />
          </StaticThemeProvider>
        </ChatTabBarVisibilityContext.Provider>,
      );
      const update = observe.mock.calls[0][1];
      const style = () => StyleSheet.flatten(view.getByTestId('chat-keyboard-avoiding-view').props.style);
      expect(setHidden).not.toHaveBeenCalled();
      act(() => update(533));
      expect(style()).toMatchObject({ position: 'absolute', bottom: 0 });
      expect(setHidden).toHaveBeenLastCalledWith(true);
      act(() => update(493));
      expect(style()).toMatchObject({ position: 'absolute', bottom: 40 });
      expect(setHidden).toHaveBeenCalledTimes(1);
      expect(view.queryByTestId('chat-android-keyboard-spacer')).toBeNull();
      act(() => update(null));
      expect(setHidden).toHaveBeenLastCalledWith(false);
      act(() => update(533));
      view.unmount();
      expect(setHidden.mock.calls).toEqual([[true], [false], [true], [false]]);
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
      measure.mockRestore();
      observe.mockRestore();
    }
  });

  it('reconnects on first keyboard show when Fabric missed the cold chat mount', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const stop = jest.fn();
    const observe = jest.spyOn(keyboardInsets, 'observeAndroidKeyboardInsets').mockReturnValue(stop);
    const keyboard = jest.spyOn(Keyboard, 'addListener');
    const dimensions = jest.spyOn(Dimensions, 'get').mockReturnValue({
      width: 411, height: 914, scale: 2.625, fontScale: 1,
    });
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 411, 914, 0, 0);
    });
    try {
      const view = render(
        <StaticThemeProvider themeId="glass" resolvedMode="light"><ChatScreen /></StaticThemeProvider>,
      );
      const bottom = () => StyleSheet.flatten(view.getByTestId('chat-keyboard-avoiding-view').props.style).bottom;
      const show = () => act(() => {
        for (const [event, listener] of keyboard.mock.calls) {
          if (event === 'keyboardDidShow') {
            listener({ endCoordinates: { height: 336, screenY: 578, screenX: 0, width: 411 },
              duration: 0, easing: 'keyboard' });
          }
        }
      });
      // The first subscription has not supplied even a hidden snapshot.
      expect(observe).toHaveBeenCalledTimes(1);
      show();
      expect(bottom()).toBe(336);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(observe).toHaveBeenCalledTimes(2);
      const update = observe.mock.calls[1][1];
      act(() => update(491));
      expect(bottom()).toBe(423);
      show();
      expect(bottom()).toBe(423);
      expect(observe).toHaveBeenCalledTimes(2);
      act(() => update(null));
      view.unmount();
      expect(stop).toHaveBeenCalledTimes(2);
    } finally {
      measure.mockRestore();
      dimensions.mockRestore();
      keyboard.mockRestore();
      observe.mockRestore();
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
    }
  });

  it.each(['standard', 'glass'])('tracks Gboard resizing without blur or a window resize in %s', theme => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const observe = jest.spyOn(keyboardInsets, 'observeAndroidKeyboardInsets').mockReturnValue(jest.fn());
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 411, 914, 0, 0);
    });
    const setHidden = jest.fn();
    try {
      const view = render(
        <ChatTabBarVisibilityContext.Provider value={setHidden}>
          {theme === 'glass' ? (
            <StaticThemeProvider themeId="glass" resolvedMode="light"><ChatScreen /></StaticThemeProvider>
          ) : <ChatScreen />}
        </ChatTabBarVisibilityContext.Provider>,
      );
      const update = observe.mock.calls[0][1];
      const offset = () => theme === 'glass'
        ? StyleSheet.flatten(view.getByTestId('chat-keyboard-avoiding-view').props.style).bottom
        : view.getByTestId('chat-android-keyboard-spacer').props.style.height;
      for (const top of [578, 508, 493, 578]) {
        act(() => update(top));
        expect(offset()).toBe(914 - top);
      }
      expect(setHidden.mock.calls).toEqual([[true]]);

      // A layout change can supersede a pending measure even when the IME edge stays put.
      const layout = () => fireEvent(view.getByTestId('chat-android-keyboard-viewport'), 'layout', {
        nativeEvent: { layout: { height: 884, width: 411, x: 0, y: 0 } },
      });
      let delayed!: () => void;
      measure.mockImplementationOnce(callback => {
        delayed = () => callback(0, 0, 411, 914, 0, 0);
      });
      act(() => update(493));
      measure.mockImplementationOnce(callback => callback(0, 0, 411, 884, 0, 0));
      layout();
      expect(offset()).toBe(391);
      act(delayed);
      expect(offset()).toBe(391);
      measure.mockImplementationOnce(callback => {
        delayed = () => callback(0, 0, 411, 914, 0, 0);
      });
      act(() => update(578));
      act(() => update(null));
      act(delayed);
      expect(view.queryByTestId('chat-android-keyboard-spacer')).toBeNull();
      expect(setHidden.mock.calls).toEqual([[true], [false]]);
      view.unmount();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
      measure.mockRestore();
      observe.mockRestore();
    }
  });

  it('compensates only the portion of the Android keyboard that still overlaps the resized viewport', () => {
    expect(getAndroidKeyboardOverlapCompensation({
      baseWindowHeight: 2400,
      currentWindowHeight: 2140,
      keyboardHeight: 320,
    })).toBe(60);
  });

  it('keeps only a small gap when the tab bar area is already part of the covered keyboard space', () => {
    expect(getAndroidKeyboardOverlapCompensation({
      baseWindowHeight: 2400,
      currentWindowHeight: 2154,
      keyboardHeight: 320,
      coveredBottomInset: 74,
      gap: 12,
    })).toBe(12);
  });

  it('keeps enough spacer to lift the composer above the keyboard when resize alone is not enough', () => {
    expect(getAndroidKeyboardSpacerHeight({
      viewportCompensation: 20,
      viewportBottomY: 2190,
      keyboardTopY: 2140,
    })).toBe(50);
  });

  it('reduces an overestimated Android keyboard spacer after measuring the viewport', () => {
    expect(getAndroidKeyboardSpacerHeight({
      viewportCompensation: 240,
      currentSpacerHeight: 240,
      viewportBottomY: 2140,
      keyboardTopY: 2140,
      gap: 12,
    })).toBe(12);
  });

  it('keeps the current Android keyboard spacer while viewport coordinates are missing', () => {
    expect(getAndroidKeyboardSpacerHeight({
      viewportCompensation: 20,
      currentSpacerHeight: 72,
      viewportBottomY: null,
      keyboardTopY: null,
      gap: 12,
    })).toBe(72);
  });

  it('ignores sub-pixel Android keyboard spacer deltas to avoid measurement jitter', () => {
    expect(getAndroidKeyboardSpacerHeight({
      viewportCompensation: 20,
      currentSpacerHeight: 48,
      viewportBottomY: 2176.25,
      keyboardTopY: 2140,
      gap: 12,
    })).toBe(48);
  });

  it('keeps the measured Android composer at the IME edge across resize, hide and reopen', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const dimensions = jest.spyOn(Dimensions, 'get').mockImplementation(name => ({
      width: 360, height: name === 'screen' ? 804 : 756, scale: 3, fontScale: 1,
    }));
    const keyboard = jest.spyOn(Keyboard, 'addListener');
    const resize = jest.spyOn(Dimensions, 'addEventListener');
    let bottom = 756;
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 360, 56, 0, bottom - 56);
    });
    try {
      const { getByTestId, queryByTestId } = render(React.createElement(ChatScreen));
      const emit = (event: 'keyboardDidShow' | 'keyboardDidHide') => {
        act(() => {
          for (const [name, listener] of keyboard.mock.calls) {
            if (name === event) {
              listener({
                endCoordinates: { height: 255, screenY: 533, screenX: 0, width: 360 },
                duration: 0,
                easing: 'keyboard',
              });
            }
          }
        });
      };
      const spacer = () => getByTestId('chat-android-keyboard-spacer').props.style.height;
      // The 756 dp app window excludes system bars. Its overlap is 756 - 533.
      emit('keyboardDidShow');
      expect(spacer()).toBe(223);
      // The window shrank by 40 dp. Reject any delayed measurement of the old layout.
      let delayed!: () => void;
      measure.mockImplementationOnce(callback => {
        delayed = () => callback(0, 0, 360, 56, 0, 700);
      });
      const resizeWindow = (height: number) => act(() => {
        for (const [, listener] of resize.mock.calls) {
          listener({ screen: Dimensions.get('screen'), window: { ...Dimensions.get('window'), height } });
        }
      });
      resizeWindow(736);
      bottom = 716;
      resizeWindow(716);
      expect(spacer()).toBe(183);
      act(delayed);
      expect(spacer()).toBe(183);
      emit('keyboardDidHide');
      expect(queryByTestId('chat-android-keyboard-spacer')).toBeNull();
      // On reopening with the viewport already resized, no spacer is needed.
      bottom = 533;
      emit('keyboardDidShow');
      expect(queryByTestId('chat-android-keyboard-spacer')).toBeNull();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
      measure.mockRestore();
      resize.mockRestore();
      keyboard.mockRestore();
      dimensions.mockRestore();
    }
  });

  it('uses root-local keyboard positions in a lower split window and ignores stale RN events', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const stop = jest.fn();
    const observe = jest.spyOn(keyboardInsets, 'observeAndroidKeyboardInsets').mockReturnValue(stop);
    const keyboard = jest.spyOn(Keyboard, 'addListener');
    const bottom = 504;
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 360, 56, 0, bottom - 56);
    });
    try {
      const view = render(React.createElement(ChatScreen));
      const update = observe.mock.calls[0][1];
      const spacer = () => view.getByTestId('chat-android-keyboard-spacer').props.style.height;
      // The root starts 300 dp below the display origin. The IME starts at screen y=533.
      act(() => update(533 - 300));
      expect(spacer()).toBe(271);
      act(() => update(193));
      expect(spacer()).toBe(311);
      act(() => {
        for (const [name, listener] of keyboard.mock.calls) {
          if (name === 'keyboardDidHide') {
            listener({ endCoordinates: { height: 0, screenY: 804, screenX: 0, width: 360 },
              duration: 0, easing: 'keyboard' });
          }
        }
      });
      expect(spacer()).toBe(311);
      act(() => update(null));
      expect(view.queryByTestId('chat-android-keyboard-spacer')).toBeNull();
      view.unmount();
      expect(stop).toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
      measure.mockRestore();
      keyboard.mockRestore();
      observe.mockRestore();
    }
  });

  it('restores the Android inset on focus if the keyboard was already visible without a native snapshot', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    const stop = jest.fn();
    const observe = jest.spyOn(keyboardInsets, 'observeAndroidKeyboardInsets').mockReturnValue(stop);
    const metrics = jest.spyOn(Keyboard, 'metrics').mockReturnValue({
      screenX: 0, screenY: 533, height: 255, width: 360,
    });
    const dimensions = jest.spyOn(Dimensions, 'get').mockImplementation(name => ({
      width: 360, height: name === 'screen' ? 804 : 756, scale: 3, fontScale: 1,
    }));
    const measure = jest.spyOn(View.prototype, 'measure').mockImplementation(callback => {
      callback(0, 0, 360, 56, 0, 700);
    });
    try {
      const view = render(React.createElement(ChatScreen));
      expect(view.getByTestId('chat-android-keyboard-spacer').props.style.height).toBe(223);
      expect(observe).toHaveBeenCalledTimes(2);
      expect(stop).toHaveBeenCalledTimes(1);
      act(() => observe.mock.calls[1][1](470));
      expect(view.getByTestId('chat-android-keyboard-spacer').props.style.height).toBe(286);
      expect(observe).toHaveBeenCalledTimes(2);
      view.unmount();
      expect(stop).toHaveBeenCalledTimes(2);
    } finally {
      observe.mockRestore();
      measure.mockRestore();
      dimensions.mockRestore();
      metrics.mockRestore();
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatformOS });
    }
  });

  it('does not add an extra gap when Android already resized to the keyboard', () => {
    expect(getAndroidKeyboardSpacerHeight({
      viewportCompensation: 0,
      viewportBottomY: 533,
      keyboardTopY: 533,
    })).toBe(0);
    expect(getAndroidFloatingComposerBottomOffset({
      tabBarInset: 92,
      androidKeyboardInset: 0,
      isKeyboardVisible: true,
    })).toBe(0);
  });

  it.each([undefined, null, 0, -1, NaN, Infinity, 804])(
    'falls back to screen height when the reported IME edge is unusable (%s)',
    reportedScreenY => {
      expect(getAndroidKeyboardTopY({
        screenHeight: 804,
        keyboardHeight: 255,
        bottomInset: 16,
        reportedScreenY,
      })).toBe(533);
    },
  );

  it('retains the earlier measured edge when keyboard height excludes system chrome', () => {
    expect(getAndroidKeyboardTopY({
      screenHeight: 804,
      keyboardHeight: 300,
      reportedScreenY: 496,
      bottomInset: 16,
    })).toBe(496);
  });

  it('rejects an Android keyboard measurement after hide or a newer frame event', () => {
    const measuredMetrics = { height: 320, reportedScreenY: 2080 };

    expect(isAndroidKeyboardMeasurementCurrent({
      isKeyboardVisible: true,
      activeMetrics: measuredMetrics,
      measuredMetrics,
    })).toBe(true);
    expect(isAndroidKeyboardMeasurementCurrent({
      isKeyboardVisible: false,
      activeMetrics: measuredMetrics,
      measuredMetrics,
    })).toBe(false);
    expect(isAndroidKeyboardMeasurementCurrent({
      isKeyboardVisible: true,
      activeMetrics: { ...measuredMetrics },
      measuredMetrics,
    })).toBe(false);
  });

  it('keeps the Android capsule composer in one layout mode while the keyboard opens', () => {
    expect(shouldFloatAndroidComposerOverContent({
      platform: 'android',
      composerPresentation: 'capsule',
      isKeyboardVisible: false,
    })).toBe(true);
    expect(shouldFloatAndroidComposerOverContent({
      platform: 'android',
      composerPresentation: 'inline',
      isKeyboardVisible: false,
    })).toBe(false);
    expect(shouldFloatAndroidComposerOverContent({
      platform: 'android',
      composerPresentation: 'capsule',
      isKeyboardVisible: true,
    })).toBe(true);
    expect(shouldFloatAndroidComposerOverContent({
      platform: 'ios',
      composerPresentation: 'capsule',
      isKeyboardVisible: false,
    })).toBe(false);
  });

  it('uses the tab bar inset for the hidden-keyboard Android floating composer position', () => {
    expect(getAndroidFloatingComposerBottomOffset({
      tabBarInset: 92,
      androidKeyboardInset: 0,
      isKeyboardVisible: false,
      gap: 12,
    })).toBe(92);
  });

  it('uses the measured keyboard inset for the visible-keyboard Android floating composer position', () => {
    expect(getAndroidFloatingComposerBottomOffset({
      tabBarInset: 92,
      androidKeyboardInset: 220,
      isKeyboardVisible: true,
      gap: 12,
    })).toBe(220);
  });

  it('keeps a minimum keyboard gap before the first Android composer measurement settles', () => {
    expect(getAndroidFloatingComposerBottomOffset({
      tabBarInset: 92,
      androidKeyboardInset: 0,
      isKeyboardVisible: true,
      gap: 12,
    })).toBe(12);
  });

  it('reserves stable list padding for the floating Android composer while the keyboard is hidden', () => {
    expect(getChatListBottomChromeInset({
      composerContainerHeight: 64,
      tabBarInset: 92,
      androidKeyboardInset: 0,
      shouldFloatComposerOverContent: true,
      isKeyboardVisible: false,
    })).toBe(168);
  });

  it('reserves stable list padding for the floating Android composer while the keyboard is visible', () => {
    expect(getChatListBottomChromeInset({
      composerContainerHeight: 64,
      tabBarInset: 92,
      androidKeyboardInset: 220,
      shouldFloatComposerOverContent: true,
      isKeyboardVisible: true,
    })).toBe(296);
  });

  it('does not reserve composer height in list padding when the composer is in normal flow', () => {
    expect(getChatListBottomChromeInset({
      composerContainerHeight: 64,
      tabBarInset: 92,
      androidKeyboardInset: 220,
      shouldFloatComposerOverContent: false,
      isKeyboardVisible: true,
    })).toBe(92);
  });

  it('does not render an Android keyboard spacer when the composer already floats above the keyboard', () => {
    expect(shouldRenderAndroidKeyboardSpacer({
      platform: 'android',
      shouldFloatComposerOverContent: true,
      androidKeyboardInset: 220,
    })).toBe(false);
  });

  it('renders an Android keyboard spacer only for normal-flow composer positioning', () => {
    expect(shouldRenderAndroidKeyboardSpacer({
      platform: 'android',
      shouldFloatComposerOverContent: false,
      androidKeyboardInset: 220,
    })).toBe(true);
    expect(shouldRenderAndroidKeyboardSpacer({
      platform: 'ios',
      shouldFloatComposerOverContent: false,
      androidKeyboardInset: 220,
    })).toBe(false);
  });

  it('keeps the warmup banner above the floating Android composer and tab bar', () => {
    expect(getChatWarmupBannerBottomOffset({
      composerContainerHeight: 64,
      tabBarInset: 92,
      androidKeyboardInset: 0,
      shouldFloatComposerOverContent: true,
    })).toBe(156);
  });

  it('keeps the warmup banner above the floating Android composer and keyboard', () => {
    expect(getChatWarmupBannerBottomOffset({
      composerContainerHeight: 64,
      tabBarInset: 92,
      androidKeyboardInset: 220,
      shouldFloatComposerOverContent: true,
      isKeyboardVisible: true,
    })).toBe(284);
  });

  it('keeps the warmup banner above the Android keyboard spacer when the composer is not floating', () => {
    expect(getChatWarmupBannerBottomOffset({
      composerContainerHeight: 64,
      tabBarInset: 92,
      androidKeyboardInset: 220,
      shouldFloatComposerOverContent: false,
    })).toBe(284);
  });

  it('uses stack history first for Android back when chat was pushed from another screen', () => {
    const onGoBack = jest.fn();

    expect(handleAndroidBackNavigation({
      canGoBack: true,
      onGoBack,
    })).toBe(true);
    expect(onGoBack).toHaveBeenCalledTimes(1);
  });

  it('lets the navigator fall through when there is no stack history for Android back', () => {
    const onGoBack = jest.fn();

    expect(handleAndroidBackNavigation({
      canGoBack: false,
      onGoBack,
    })).toBe(false);
    expect(onGoBack).not.toHaveBeenCalled();
  });

  it('renders messages from the restored active thread', () => {
    const { getByTestId, getByText, queryByText } = render(React.createElement(ChatScreen));

    expect(getByTestId('chat-keyboard-avoiding-view')).toBeTruthy();
    expect(getByText('Restored conversation')).toBeTruthy();
    expect(getByText('Helpful Assistant')).toBeTruthy();
    expect(getByText('model-q4')).toBeTruthy();
    expect(getByText('Saved user prompt')).toBeTruthy();
    expect(getByText('Saved assistant reply')).toBeTruthy();
    expect(queryByText('T0.7 • P0.6 • K40 • 1024 tok')).toBeNull();
  });

  it('passes the stable presentation list and latest transient assistant to FlashList', () => {
    const { getByTestId, rerender } = render(React.createElement(ChatScreen));
    let assistantId = '';

    act(() => {
      assistantId = useChatStore.getState().createAssistantPlaceholder('thread-1');
    });
    rerender(React.createElement(ChatScreen));

    const messagesAfterPlaceholder = useChatStore.getState().getActiveThread()!.messages;
    expect(getByTestId('chat-flash-list').props.data).toBe(messagesAfterPlaceholder);
    expect(getByTestId('chat-flash-list').props.data.at(-1)).toEqual(expect.objectContaining({
      id: assistantId,
      content: '',
      state: 'streaming',
    }));

    act(() => {
      useChatStore.getState().patchAssistantMessage('thread-1', assistantId, {
        content: 'Latest transient answer',
        thoughtContent: 'Transient reasoning',
        tokensPerSec: 7.25,
        state: 'streaming',
      });
    });
    rerender(React.createElement(ChatScreen));

    const flashList = getByTestId('chat-flash-list');
    expect(useChatStore.getState().getActiveThread()!.messages).toBe(messagesAfterPlaceholder);
    expect(flashList.props.data).toBe(messagesAfterPlaceholder);
    expect(flashList.props.data.at(-1)).toEqual(expect.objectContaining({
      id: assistantId,
      content: 'Latest transient answer',
      thoughtContent: 'Transient reasoning',
      tokensPerSec: 7.25,
      state: 'streaming',
    }));
    expect(flashList.props.extraData).toContain(`${assistantId}:streaming:23:7.25:1`);

    act(() => {
      useChatStore.getState().patchAssistantMessage('thread-1', assistantId, {
        content: 'Newest transient answer',
        thoughtContent: 'Changed reasoning',
        tokensPerSec: 7.25,
      });
    });
    rerender(React.createElement(ChatScreen));

    const flashListAfterSameLengthSnapshot = getByTestId('chat-flash-list');
    expect(flashListAfterSameLengthSnapshot.props.data).toBe(messagesAfterPlaceholder);
    expect(flashListAfterSameLengthSnapshot.props.data.at(-1)).toEqual(expect.objectContaining({
      id: assistantId,
      content: 'Newest transient answer',
      thoughtContent: 'Changed reasoning',
      tokensPerSec: 7.25,
    }));
    expect(flashListAfterSameLengthSnapshot.props.extraData)
      .toContain(`${assistantId}:streaming:23:7.25:2`);

    act(() => {
      useChatStore.getState().stopAssistantMessage('thread-1', assistantId);
    });
  });

  it('does not disable auto-follow after a tap during generation', () => {
    jest.useFakeTimers();
    try {
    useChatStore.setState({
      threads: {
        ...useChatStore.getState().threads,
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          status: 'generating',
        },
      },
      activeThreadId: 'thread-1',
    });

    const { getByTestId, queryByTestId } = render(React.createElement(ChatScreen));

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(0.02);
    expect(queryByTestId('chat-recovery-banner')).toBeNull();

    fireEvent(getByTestId('chat-flash-list'), 'touchStart');

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(-1);

    fireEvent(getByTestId('chat-flash-list'), 'touchEnd');

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(0.02);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps auto-scroll paused after an upward swipe even if the list is still near the bottom', () => {
    jest.useFakeTimers();
    try {
    useChatStore.setState({
      threads: {
        ...useChatStore.getState().threads,
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          status: 'generating',
        },
      },
      activeThreadId: 'thread-1',
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    fireEvent(getByTestId('chat-flash-list'), 'touchStart');
    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(-1);

    fireEvent(getByTestId('chat-flash-list'), 'scrollBeginDrag', {
      nativeEvent: {
        contentOffset: { x: 0, y: 560 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });

    // User swipes upward but remains within the bottom re-arm threshold.
    fireEvent(getByTestId('chat-flash-list'), 'scrollEndDrag', {
      nativeEvent: {
        contentOffset: { x: 0, y: 540 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });

    act(() => {
      jest.runOnlyPendingTimers();
    });

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(-1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('re-arms auto-scroll only after momentum ends when the user flings to the bottom', () => {
    useChatStore.setState({
      threads: {
        ...useChatStore.getState().threads,
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          status: 'generating',
        },
      },
      activeThreadId: 'thread-1',
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    fireEvent(getByTestId('chat-flash-list'), 'scrollBeginDrag', {
      nativeEvent: {
        contentOffset: { x: 0, y: 240 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });
    fireEvent(getByTestId('chat-flash-list'), 'scrollEndDrag', {
      nativeEvent: {
        contentOffset: { x: 0, y: 240 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(-1);

    fireEvent(getByTestId('chat-flash-list'), 'momentumScrollBegin', {
      nativeEvent: {
        contentOffset: { x: 0, y: 240 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });
    fireEvent(getByTestId('chat-flash-list'), 'momentumScrollEnd', {
      nativeEvent: {
        contentOffset: { x: 0, y: 560 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(0.02);
  });

  it('defers auto-follow scheduling while the list is touched and flushes it after touch ends', () => {
    jest.useFakeTimers();
    const originalRequestAnimationFrame = global.requestAnimationFrame;
    const rafSpy = jest.fn((callback: FrameRequestCallback) => originalRequestAnimationFrame(callback));
    global.requestAnimationFrame = rafSpy as typeof global.requestAnimationFrame;

    try {
      useChatStore.setState({
        threads: {
          ...useChatStore.getState().threads,
          'thread-1': {
            ...useChatStore.getState().threads['thread-1'],
            status: 'generating',
          },
        },
        activeThreadId: 'thread-1',
      });

      const { getByTestId } = render(React.createElement(ChatScreen));

      // Ignore any initial auto-follow scheduling from mount effects.
      rafSpy.mockClear();

      fireEvent(getByTestId('chat-flash-list'), 'touchStart');
      fireEvent(getByTestId('chat-flash-list'), 'contentSizeChange', 320, 1400);

      expect(rafSpy).not.toHaveBeenCalled();

      fireEvent(getByTestId('chat-flash-list'), 'touchEnd');

      act(() => {
        jest.runOnlyPendingTimers();
      });

      expect(rafSpy).toHaveBeenCalledTimes(1);
    } finally {
      global.requestAnimationFrame = originalRequestAnimationFrame;
      jest.useRealTimers();
    }
  });

  it('does not restore bottom anchoring after a drag when touchEnd fires last', () => {
    const { getByTestId } = render(React.createElement(ChatScreen));

    fireEvent(getByTestId('chat-flash-list'), 'touchStart');

    fireEvent(getByTestId('chat-flash-list'), 'scrollBeginDrag', {
      nativeEvent: {
        contentOffset: { x: 0, y: 240 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });

    fireEvent.scroll(getByTestId('chat-flash-list'), {
      nativeEvent: {
        contentOffset: { x: 0, y: 240 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });

    fireEvent(getByTestId('chat-flash-list'), 'scrollEndDrag', {
      nativeEvent: {
        contentOffset: { x: 0, y: 240 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });
    fireEvent(getByTestId('chat-flash-list'), 'touchEnd');

    expect(getByTestId('chat-flash-list').props.maintainVisibleContentPosition.autoscrollToBottomThreshold).toBe(-1);
  });

  it('disables the model selector contract on the chat header by default', () => {
    render(React.createElement(ChatScreen));

    expect(lastChatHeaderProps.modelSelectable).toBe(false);
    expect(lastChatHeaderProps.canOpenModelSelector).toBe(false);
    expect(lastChatHeaderProps.androidContentBlurTargetRef)
      .toBe(lastChatInputBarProps.androidContentBlurTargetRef);
  });

  it('opens a downloaded-only model selector from the header badge', () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-remote',
        name: 'Remote model',
        author: 'Test',
        size: 1024,
        lifecycleStatus: 'available',
      },
    ]);

    const { getByTestId, queryByTestId, rerender } = render(React.createElement(ChatScreen));

    expect(lastChatHeaderProps.modelSelectable).toBe(true);
    expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);

    fireEvent.press(getByTestId('model-selector-button'));

    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();
    expect(getByTestId('model-option-author/model-q4')).toBeTruthy();
    expect(getByTestId('model-option-author/model-q8').props.accessibilityLabel).toBe('Model Q8, Test');
    expect(queryByTestId('model-option-author/model-remote')).toBeNull();
  });

  it('offers chat models for switching without rewriting an existing thread or its history', () => {
    const local = { author: 'Test', size: 1024, lifecycleStatus: 'downloaded' };
    registry.saveModels([
      { ...local, id: 'author/model-q4', name: 'Legacy Embed', localPath: 'model-q4.gguf' },
      { ...local, id: 'author/unknown', name: 'Older model', localPath: 'unknown.gguf' },
      { ...local, id: 'author/bge-small-en-embed', name: 'BGE Small EN Embed', localPath: 'bge-small-en-embed.gguf' },
      ...['embedding', 'reranker', 'tts'].map(role => ({
        ...local, id: 'author/' + role, name: role, localPath: role + '.gguf',
        roleEvidence: [{ role, source: 'model_card', confidence: 'declared' }],
      })),
      { ...local, id: 'author/mixed', name: 'Mixed', localPath: 'mixed.gguf', roleEvidence: [
        { role: 'chat', source: 'model_card', confidence: 'declared' },
        { role: 'embedding', source: 'model_card', confidence: 'declared' },
      ] },
    ]);
    const view = render(React.createElement(ChatScreen));
    expect(view.getByText('Saved assistant reply')).toBeTruthy();
    fireEvent.press(view.getByTestId('model-selector-button'));
    expect(view.getByTestId('model-option-author/unknown')).toBeTruthy();
    expect(view.getByTestId('model-option-author/mixed')).toBeTruthy();
    for (const id of ['model-q4', 'bge-small-en-embed', 'embedding', 'reranker', 'tts']) {
      expect(view.queryByTestId('model-option-author/' + id)).toBeNull();
    }
    expect(useChatStore.getState().getActiveThread().modelId).toBe('author/model-q4');
  });

  it('switches models inside the existing thread when selecting another model', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const { getByTestId, queryByTestId, rerender } = render(React.createElement(ChatScreen));
    const beforeThread = useChatStore.getState().getActiveThread();

    fireEvent.press(getByTestId('model-selector-button'));
    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q8'));
    });

    const afterThread = useChatStore.getState().getActiveThread();

    expect(mockLoadModel).toHaveBeenCalled();
    expect(afterThread?.id).toBe(beforeThread?.id);
    expect(afterThread?.activeModelId).toBe('author/model-q8');
    expect(afterThread?.paramsSnapshot).toEqual(
      getGenerationParametersForModel('author/model-q8'),
    );
    expect(afterThread?.messages.some((message: any) => message.kind === 'model_switch')).toBe(true);

    expect(queryByTestId('chat-model-selector-sheet')).toBeNull();
    expect(lastChatHeaderProps.modelLabel).toBe('Model Q8');
  });

  it('rejects model switching while deferred document preparation is active', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    const documentDraft: ChatDocumentAttachmentDraft = {
      id: 'model-switch-document',
      pickerUri: 'content://documents/model-switch.txt',
      localUri: 'test-dir/chat-attachments/model-switch.txt',
      pathCategory: 'chat_attachment',
      fileName: 'model-switch.txt',
      displayName: 'Model Switch.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    const deferredAppend = createDeferred<void>();
    mockUseChatDocumentAttachments.mockImplementation(() => ({
      drafts: [documentDraft],
      isPicking: false,
      remainingSlots: 3,
      attachDocuments: mockAttachDocuments,
      removeDraft: mockRemoveDocumentAttachmentDraft,
      clearDrafts: mockClearDocumentDrafts,
      clearFailedDrafts: mockClearFailedDocumentDrafts,
      consumeDraftsForSend: mockConsumeDocumentDrafts,
      restoreDraftsForRetry: mockRestoreDocumentDrafts,
      discardDrafts: mockDiscardDocumentDrafts,
    }));
    mockConsumeDocumentDrafts.mockReturnValueOnce([documentDraft]);
    mockAppendUserMessage.mockReturnValueOnce(deferredAppend.promise);

    const { getByTestId, rerender } = render(React.createElement(ChatScreen));
    fireEvent.press(getByTestId('model-selector-button'));
    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();
    let appendPromise!: Promise<void>;
    await act(async () => {
      appendPromise = lastChatInputBarProps.onSendMessage('Use this document');
      await Promise.resolve();
    });

    await act(async () => {
      mockIsPreparingDocuments = true;
      rerender(React.createElement(ChatScreen));
    });
    expect(jest.requireMock('@react-navigation/native').usePreventRemove).toHaveBeenLastCalledWith(
      true,
      expect.any(Function),
    );
    expect(lastChatHeaderProps.canOpenModelSelector).toBe(false);
    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q8'));
      await Promise.resolve();
    });

    expect(mockStop).not.toHaveBeenCalled();
    expect(mockLoadModel).not.toHaveBeenCalled();
    expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');

    await act(async () => {
      mockIsPreparingDocuments = false;
      deferredAppend.resolve();
      await appendPromise;
      rerender(React.createElement(ChatScreen));
    });
  });

  it('lets an explicit model selection recover a legacy thread without model evidence', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    useChatStore.setState((state: any) => ({
      threads: {
        ...state.threads,
        'thread-1': {
          ...state.threads['thread-1'],
          modelId: '',
          activeModelId: '',
        },
      },
      activeThreadId: 'thread-1',
    }));

    const { getByTestId } = render(React.createElement(ChatScreen));
    fireEvent.press(getByTestId('model-selector-button'));
    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q8'));
    });

    await waitFor(() => {
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe(
        'author/model-q8',
      );
      expect(lastChatInputBarProps.disabled).toBe(false);
    });
    expect(mockLoadModel).toHaveBeenCalledWith('author/model-q8', undefined);
    expect(
      useChatStore.getState().getActiveThread()?.messages.some(
        (message: { kind?: string; switchToModelId?: string }) => (
          message.kind === 'model_switch'
          && message.switchToModelId === 'author/model-q8'
        ),
      ),
    ).toBe(true);
  });

  it('restores the authoritative thread model after a durable selection commit fails', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    const threadBefore = useChatStore.getState().getActiveThread();
    const commitError = new Error('simulated durable selection failure');
    const commitSpy = jest.spyOn(
      useChatStore.getState(),
      'commitThreadModelSelection',
    ).mockReturnValue({
      status: 'persistence_failed',
      error: commitError,
    });
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const { getByTestId } = render(React.createElement(ChatScreen));
      fireEvent.press(getByTestId('model-selector-button'));
      fireEvent.press(getByTestId('model-option-author/model-q8'));

      await waitFor(() => expect(mockLoadModel).toHaveBeenCalledTimes(2));
      await waitFor(() => {
        expect(lastChatInputBarProps.disabled).toBe(false);
        expect(lastChatHeaderProps.modelLabel).toBe('Model Q4');
      });

      expect(mockLoadModel).toHaveBeenNthCalledWith(1, 'author/model-q8', undefined);
      expect(mockLoadModel).toHaveBeenNthCalledWith(
        2,
        'author/model-q4',
        expect.objectContaining({ preferLastWorkingProfile: true }),
      );
      expect(mockEngineState).toEqual(expect.objectContaining({
        activeModelId: 'author/model-q4',
        status: 'ready',
      }));
      expect(useChatStore.getState().getActiveThread()).toBe(threadBefore);
      expect(
        useChatStore.getState().getActiveThread()?.messages.some(
          (message: { kind?: string }) => message.kind === 'model_switch',
        ),
      ).toBe(false);
      expect(alertSpy).toHaveBeenCalledWith('common.actionFailed', expect.any(String));
    } finally {
      commitSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('keeps input blocked and durable thread authoritative when commit recovery fails', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    const threadBefore = useChatStore.getState().getActiveThread();
    const commitSpy = jest.spyOn(
      useChatStore.getState(),
      'commitThreadModelSelection',
    ).mockReturnValue({
      status: 'persistence_failed',
      error: new Error('private commit details'),
    });
    mockLoadModel
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('private recovery details'));
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const { getByTestId, getByText } = render(React.createElement(ChatScreen));
      fireEvent.press(getByTestId('model-selector-button'));
      fireEvent.press(getByTestId('model-option-author/model-q8'));

      await waitFor(() => expect(mockLoadModel).toHaveBeenCalledTimes(2));
      await waitFor(() => {
        expect(lastChatHeaderProps.modelLabel).toBe('Model Q4');
        expect(lastChatInputBarProps.disabled).toBe(true);
      });

      expect(getByText('chat.loadThreadModel')).toBeTruthy();
      expect(mockEngineState.activeModelId).toBe('author/model-q8');
      expect(useChatStore.getState().getActiveThread()).toBe(threadBefore);
      expect(
        useChatStore.getState().getActiveThread()?.messages.some(
          (message: { kind?: string }) => message.kind === 'model_switch',
        ),
      ).toBe(false);
      expect(alertSpy).toHaveBeenCalledWith('common.actionFailed', expect.any(String));
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('private commit details');
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('private recovery details');
    } finally {
      commitSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('catches an unexpected store commit exception and recovers without a floating rejection', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    const commitSpy = jest.spyOn(
      useChatStore.getState(),
      'commitThreadModelSelection',
    ).mockImplementation(() => {
      throw new Error('unexpected commit exception');
    });
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const { getByTestId } = render(React.createElement(ChatScreen));
      fireEvent.press(getByTestId('model-selector-button'));
      expect(
        fireEvent.press(getByTestId('model-option-author/model-q8')),
      ).toBeUndefined();

      await waitFor(() => expect(mockLoadModel).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(alertSpy).toHaveBeenCalled());

      expect(mockEngineState.activeModelId).toBe('author/model-q4');
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe(
        'author/model-q4',
      );
      expect(lastChatInputBarProps.disabled).toBe(false);
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain(
        'unexpected commit exception',
      );
    } finally {
      commitSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('treats the current thread model as active in model controls after an in-chat switch', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    updateSettings({ activeModelId: 'author/model-q4' });

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-selector-button'));
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q8'));
    });

    expect(useChatStore.getState().getActiveThread()?.activeModelId).toBe('author/model-q8');

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    expect(lastModelParametersSheetProps?.modelId).toBe('author/model-q8');
    expect(lastModelParametersSheetProps?.applyAction).toBe('reload');
  });

  it('exposes a blocked thinking check as a separate explicitly named model action', async () => {
    registry.saveModels([{
      id: 'author/model-q4',
      name: 'Model Q4',
      author: 'Test',
      size: 1024,
      localPath: 'model-q4.gguf',
      lifecycleStatus: 'downloaded',
      thinkingProbeBlocked: {
        status: 'blocked',
        failedAt: 1,
        artifactPath: 'model-q4.gguf',
        runtimeVersion: 'test-runtime',
        appVersion: '1.0.0',
      },
    }]);
    updateSettings({ activeModelId: 'author/model-q4' });

    const { getByTestId } = render(React.createElement(ChatScreen));
    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    expect(lastModelParametersSheetProps?.showThinkingCapabilityRetry).toBe(true);
    expect(lastModelParametersSheetProps?.canRetryThinkingCapabilityDetection).toBe(true);
    mockLoadModel.mockClear();

    await act(async () => {
      await lastModelParametersSheetProps?.onRetryThinkingCapabilityDetection();
    });

    expect(mockRetryThinkingCapabilityDetection).toHaveBeenCalledWith('author/model-q4');
    expect(mockLoadModel).not.toHaveBeenCalled();
  });

  it('closes the selector and updates the header immediately while the model is still loading', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferredLoad.promise);

    const { getByTestId, queryByTestId } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('model-selector-button'));
    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();

    fireEvent.press(getByTestId('model-option-author/model-q8'));

    const { getThreadActiveModelId } = require('../../src/types/chat');

    expect(queryByTestId('chat-model-selector-sheet')).toBeNull();
    expect(lastChatHeaderProps.modelLabel).toBe('Model Q8');
    expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');

    await act(async () => {
      deferredLoad.resolve(undefined);
      await deferredLoad.promise;
    });

    expect(useChatStore.getState().getActiveThread()?.activeModelId).toBe('author/model-q8');
  });

  it.each([
    { status: 'running', requiresForceStop: false },
    { status: 'ready_for_cold_reopen', requiresForceStop: false },
    { status: 'ready_for_deleted_reopen', requiresForceStop: false },
    { status: 'failed', requiresForceStop: true },
    { status: 'passed', requiresForceStop: false },
    { status: 'idle', requiresForceStop: true },
  ] as const)('keeps the Stage 5 QA loader owner while status=$status forceStop=$requiresForceStop', async ({
    status, requiresForceStop,
  }) => {
    const qaBootstrap = jest.requireActual('../../src/services/AndroidQaDocumentModelBootstrap');
    const qaRetrieval = jest.requireActual('../../src/services/AndroidQaDocumentRetrieval');
    const gate = jest.spyOn(qaBootstrap, 'isAndroidQaDocumentModelBootstrapEnabled').mockReturnValue(true);
    const evidence = jest.spyOn(qaRetrieval, 'getAndroidQaDocumentRetrievalEvidence').mockReturnValue({
      ...qaRetrieval.getAndroidQaDocumentRetrievalEvidence(), status, requiresForceStop,
    });
    registry.saveModels([{
      id: 'author/model-q4', name: 'Model Q4', author: 'Test', size: 1024,
      localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    const view = render(React.createElement(ChatScreen));
    try {
      await act(async () => {
        mockEngineState = { status: 'idle', loadProgress: 0, activeModelId: null };
        view.rerender(React.createElement(ChatScreen));
      });
      expect(mockLoadModel).not.toHaveBeenCalled();
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');
    } finally {
      view.unmount(); evidence.mockRestore(); gate.mockRestore();
    }
  });

  it.each([
    { enabled: true, tools: 'running', recovery: 'idle', forceStop: false, shouldLoad: false },
    { enabled: true, tools: 'idle', recovery: 'running', forceStop: false, shouldLoad: false },
    { enabled: true, tools: 'idle', recovery: 'ready_for_cold_reopen', forceStop: false, shouldLoad: false },
    { enabled: true, tools: 'idle', recovery: 'failed', forceStop: true, shouldLoad: false },
    { enabled: true, tools: 'idle', recovery: 'passed', forceStop: false, shouldLoad: false },
    { enabled: true, tools: 'idle', recovery: 'idle', forceStop: true, shouldLoad: false },
    { enabled: true, tools: 'idle', recovery: 'idle', forceStop: false, shouldLoad: true },
    { enabled: false, tools: 'idle', recovery: 'running', forceStop: true, shouldLoad: true },
  ] as const)('checks tool recovery ownership on unload (QA=$enabled tools=$tools recovery=$recovery stop=$forceStop)', async ({
    enabled, tools, recovery, forceStop, shouldLoad,
  }) => {
    const qaBootstrap = jest.requireActual('../../src/services/AndroidQaDocumentModelBootstrap');
    const qaTools = jest.requireMock('../../src/services/AndroidQaLocalTools');
    const qaRecovery = jest.requireActual<typeof import('../../src/services/AndroidQaLocalToolsRecovery')>(
      '../../src/services/AndroidQaLocalToolsRecovery',
    );
    const gate = jest.spyOn(qaBootstrap, 'isAndroidQaDocumentModelBootstrapEnabled').mockReturnValue(enabled);
    const toolSpy = jest.spyOn(qaTools, 'getAndroidQaLocalToolsEvidence').mockReturnValue({
      ...qaTools.getAndroidQaLocalToolsEvidence(), status: tools, requiresForceStop: false,
    });
    const recoverySpy = jest.spyOn(qaRecovery, 'getAndroidQaLocalToolsRecoveryEvidence').mockReturnValue({
      ...qaRecovery.getAndroidQaLocalToolsRecoveryEvidence(), status: recovery, requiresForceStop: forceStop,
    });
    registry.saveModels([{
      id: 'author/model-q4', name: 'Model Q4', author: 'Test', size: 1024,
      localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    const view = render(React.createElement(ChatScreen));
    try {
      await act(async () => {
        mockEngineState = { status: 'idle', loadProgress: 0, activeModelId: null };
        view.rerender(React.createElement(ChatScreen));
      });
      expect(mockLoadModel).toHaveBeenCalledTimes(shouldLoad ? 1 : 0);
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');
    } finally {
      view.unmount(); recoverySpy.mockRestore(); toolSpy.mockRestore(); gate.mockRestore();
    }
  });

  it('rechecks tool recovery ownership when an earlier automatic load fails before the next render', async () => {
    const qaBootstrap = jest.requireActual('../../src/services/AndroidQaDocumentModelBootstrap');
    const qaRecovery = jest.requireActual<typeof import('../../src/services/AndroidQaLocalToolsRecovery')>(
      '../../src/services/AndroidQaLocalToolsRecovery',
    );
    const gate = jest.spyOn(qaBootstrap, 'isAndroidQaDocumentModelBootstrapEnabled').mockReturnValue(true);
    const initial = qaRecovery.getAndroidQaLocalToolsRecoveryEvidence();
    const recoverySpy = jest.spyOn(qaRecovery, 'getAndroidQaLocalToolsRecoveryEvidence').mockReturnValue(initial);
    registry.saveModels([{
      id: 'author/model-q4', name: 'Model Q4', author: 'Test', size: 1024,
      localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    const deferred = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferred.promise);
    mockEngineState = { status: 'idle', loadProgress: 0, activeModelId: null };
    const view = render(React.createElement(ChatScreen));
    try {
      expect(mockLoadModel).toHaveBeenCalledTimes(1);
      await act(async () => {
        recoverySpy.mockReturnValue({ ...initial, status: 'running', phase: 'preconditions' });
        deferred.reject(new Error('context replaced during cold recovery'));
        await deferred.promise.catch(() => undefined);
      });
      expect(alertSpy).not.toHaveBeenCalled();
      expect(mockLoadModel).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount(); recoverySpy.mockRestore(); gate.mockRestore();
    }
  });

  it.each([
    { qaEnabled: true, status: 'running', shouldLoad: false },
    { qaEnabled: true, status: 'failed', shouldLoad: false },
    { qaEnabled: true, status: 'passed', shouldLoad: false },
    { qaEnabled: true, status: 'idle', shouldLoad: true },
    { qaEnabled: false, status: 'failed', shouldLoad: true },
  ] as const)('handles an unloaded active chat while QA=$qaEnabled status=$status', async ({
    qaEnabled, status, shouldLoad,
  }) => {
    const qaBootstrap = jest.requireActual('../../src/services/AndroidQaDocumentModelBootstrap');
    const qaSmoke = jest.requireActual('../../src/services/AndroidQaInferenceSmoke');
    const qaGateSpy = jest.spyOn(qaBootstrap, 'isAndroidQaDocumentModelBootstrapEnabled')
      .mockReturnValue(qaEnabled);
    const snapshot = { schemaVersion: 1, status, phase: 'unload',
      requiresForceStop: status === 'failed', steps: [] };
    const evidenceSpy = jest.spyOn(qaSmoke, 'getAndroidQaInferenceSmokeEvidence')
      .mockReturnValue(snapshot);
    registry.saveModels([{
      id: 'author/model-q4', name: 'Model Q4', author: 'Test', size: 1024,
      localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    const view = render(React.createElement(ChatScreen));
    try {
      expect(mockLoadModel).not.toHaveBeenCalled();
      // Match the real unload publication while the same store chat stays active.
      await act(async () => {
        mockEngineState = { status: 'idle', loadProgress: 0, activeModelId: null };
        view.rerender(React.createElement(ChatScreen));
      });
      if (shouldLoad) {
        await waitFor(() => expect(mockLoadModel).toHaveBeenCalledWith(
          'author/model-q4', expect.objectContaining({ preferLastWorkingProfile: true }),
        ));
      } else {
        expect(mockLoadModel).not.toHaveBeenCalled();
        expect(mockEngineState.status).toBe('idle');
      }
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');
    } finally {
      view.unmount();
      evidenceSpy.mockRestore();
      qaGateSpy.mockRestore();
    }
  });

  it.each([
    { status: 'running', requiresForceStop: false, terminalStatus: 'native_passed' },
    { status: 'failed', requiresForceStop: true, terminalStatus: 'idle' },
  ] as const)('keeps the TTS QA loader owner through $status and resumes ordinary loading only after cleanup', async ({
    status, requiresForceStop, terminalStatus,
  }) => {
    const qaBootstrap = jest.requireActual('../../src/services/AndroidQaDocumentModelBootstrap');
    const qaGeneration = jest.requireActual('../../src/services/AndroidQaGenerationEvidence');
    const qaTts = jest.requireActual<typeof import('../../src/services/AndroidQaTts')>('../../src/services/AndroidQaTts');
    const qaSmoke = jest.requireActual('../../src/services/AndroidQaInferenceSmoke');
    const qaRetrieval = jest.requireActual('../../src/services/AndroidQaDocumentRetrieval');
    const qaIndex = jest.requireActual('../../src/services/AndroidQaDocumentIndexPublication');
    const gate = jest.spyOn(qaBootstrap, 'isAndroidQaDocumentModelBootstrapEnabled').mockReturnValue(true);
    const generationGate = jest.spyOn(qaGeneration, 'isAndroidQaGenerationEvidenceEnabled').mockReturnValue(true);
    // A filtered TTS run has no earlier native pack to suppress the ordinary loader.
    const legacySpies = [
      jest.spyOn(qaSmoke, 'getAndroidQaInferenceSmokeEvidence').mockReturnValue({
        ...qaSmoke.getAndroidQaInferenceSmokeEvidence(), status: 'idle', requiresForceStop: false,
      }),
      jest.spyOn(qaRetrieval, 'getAndroidQaDocumentRetrievalEvidence').mockReturnValue({
        ...qaRetrieval.getAndroidQaDocumentRetrievalEvidence(), status: 'idle', requiresForceStop: false,
      }),
      jest.spyOn(qaIndex, 'getAndroidQaDocumentIndexPublicationEvidence').mockReturnValue({
        ...qaIndex.getAndroidQaDocumentIndexPublicationEvidence(), status: 'idle', requiresForceStop: false,
      }),
    ];
    let snapshot: ReturnType<typeof qaTts.getAndroidQaTtsEvidence> = { ...qaTts.getAndroidQaTtsEvidence(), status, requiresForceStop,
      phase: status === 'running' ? 'prepare' : 'cleanup' };
    const listeners = new Set<() => void>();
    const evidenceSpy = jest.spyOn(qaTts, 'getAndroidQaTtsEvidence').mockImplementation(() => snapshot);
    const subscribeSpy = jest.spyOn(qaTts, 'subscribeAndroidQaTts').mockImplementation((listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    });
    registry.saveModels([{
      id: 'author/model-q4', name: 'Model Q4', author: 'Test', size: 1024,
      localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferredLoad.promise);
    const originalThread = useChatStore.getState().getActiveThread()!;
    // The real hook keeps loadModel stable, so terminal QA must wake the effect through its own dependency.
    const engineHook = jest.requireMock('../../src/hooks/useLLMEngine');
    const hookBoundary = engineHook.useLLMEngine();
    const stableHookSpy = jest.spyOn(engineHook, 'useLLMEngine').mockImplementation(() => ({
      ...hookBoundary, state: mockEngineState,
    }));
    const view = render(React.createElement(ChatScreen));
    try {
      let ownedThreadId = '';
      // QA activates its own thread, then its explicit reload publishes INITIALIZING.
      await act(async () => {
        ownedThreadId = useChatStore.getState().createThread({ modelId: 'author/model-q4',
          title: 'Android speech QA', presetId: null, presetSnapshot: originalThread.presetSnapshot,
          paramsSnapshot: originalThread.paramsSnapshot, loraSnapshot: [] });
        mockEngineState = { status: 'initializing', loadProgress: 0, activeModelId: 'author/model-q4' };
        view.rerender(React.createElement(ChatScreen));
      });
      expect(mockLoadModel).not.toHaveBeenCalled();
      expect(useChatStore.getState().activeThreadId).toBe(ownedThreadId);
      await act(async () => {
        mockEngineState = { status: 'idle', loadProgress: 0, activeModelId: null };
        view.rerender(React.createElement(ChatScreen));
      });
      const threadBeforeCleanup = JSON.stringify(useChatStore.getState().getActiveThread());
      expect(mockLoadModel).not.toHaveBeenCalled();
      expect(lastChatInputBarProps.disabled).toBe(true);
      // Only the real external-store QA publication changes; no engine/store rerender is injected.
      await act(async () => {
        snapshot = { ...snapshot, status: terminalStatus, requiresForceStop: false, phase: 'complete' };
        for (const listener of [...listeners]) listener();
      });
      await waitFor(() => expect(mockLoadModel).toHaveBeenCalledTimes(1));
      expect(mockLoadModel).toHaveBeenCalledWith('author/model-q4', expect.objectContaining({
        preferLastWorkingProfile: true, loadParamsOverride: expect.objectContaining({ loraAdapters: [] }),
      }));
      expect(lastChatInputBarProps.disabled).toBe(true);
      expect(JSON.stringify(useChatStore.getState().getActiveThread())).toBe(threadBeforeCleanup);
      await act(async () => {
        deferredLoad.resolve(undefined);
        await deferredLoad.promise;
      });
      await waitFor(() => expect(lastChatInputBarProps.disabled).toBe(false));
      expect(mockLoadModel).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().activeThreadId).toBe(ownedThreadId);
      expect(JSON.stringify(useChatStore.getState().getActiveThread())).toBe(threadBeforeCleanup);
    } finally {
      deferredLoad.resolve(undefined);
      view.unmount();
      stableHookSpy.mockRestore(); subscribeSpy.mockRestore(); evidenceSpy.mockRestore(); generationGate.mockRestore(); gate.mockRestore();
      for (const spy of legacySpies) spy.mockRestore();
    }
  });

  it.each([
    { status: 'running', requiresForceStop: false, terminalStatus: 'native_passed' },
    { status: 'failed', requiresForceStop: true, terminalStatus: 'failed' },
  ] as const)('keeps the Stage 7 owner through $status and its deferred drain before ordinary loading or speech', async ({
    status, requiresForceStop, terminalStatus,
  }) => {
    const qaBootstrap = jest.requireActual('../../src/services/AndroidQaDocumentModelBootstrap');
    const qaGeneration = jest.requireActual('../../src/services/AndroidQaGenerationEvidence');
    const qaStage7 = jest.requireActual<typeof import('../../src/services/AndroidQaAudioStage7')>('../../src/services/AndroidQaAudioStage7');
    const qaTts = jest.requireActual('../../src/services/AndroidQaTts');
    const qaSmoke = jest.requireActual('../../src/services/AndroidQaInferenceSmoke');
    const qaRetrieval = jest.requireActual('../../src/services/AndroidQaDocumentRetrieval');
    const qaIndex = jest.requireActual('../../src/services/AndroidQaDocumentIndexPublication');
    const gate = jest.spyOn(qaBootstrap, 'isAndroidQaDocumentModelBootstrapEnabled').mockReturnValue(true);
    // Stage 7 ownership is independent of the old generation/TTS QA flag.
    const generationGate = jest.spyOn(qaGeneration, 'isAndroidQaGenerationEvidenceEnabled').mockReturnValue(false);
    const stage7Gate = jest.spyOn(qaStage7, 'isAndroidQaAudioStage7Enabled').mockReturnValue(true);
    const legacySpies = [
      jest.spyOn(qaTts, 'getAndroidQaTtsEvidence').mockReturnValue({
        ...qaTts.getAndroidQaTtsEvidence(), status: 'idle', requiresForceStop: false,
      }),
      jest.spyOn(qaSmoke, 'getAndroidQaInferenceSmokeEvidence').mockReturnValue({
        ...qaSmoke.getAndroidQaInferenceSmokeEvidence(), status: 'idle', requiresForceStop: false,
      }),
      jest.spyOn(qaRetrieval, 'getAndroidQaDocumentRetrievalEvidence').mockReturnValue({
        ...qaRetrieval.getAndroidQaDocumentRetrievalEvidence(), status: 'idle', requiresForceStop: false,
      }),
      jest.spyOn(qaIndex, 'getAndroidQaDocumentIndexPublicationEvidence').mockReturnValue({
        ...qaIndex.getAndroidQaDocumentIndexPublicationEvidence(), status: 'idle', requiresForceStop: false,
      }),
    ];
    let snapshot: ReturnType<typeof qaStage7.getAndroidQaAudioStage7Evidence> = {
      ...qaStage7.getAndroidQaAudioStage7Evidence(), status: 'idle', phase: 'idle', requiresForceStop: false,
    };
    const listeners = new Set<() => void>();
    const evidenceSpy = jest.spyOn(qaStage7, 'getAndroidQaAudioStage7Evidence').mockImplementation(() => snapshot);
    const subscribeSpy = jest.spyOn(qaStage7, 'subscribeAndroidQaAudioStage7').mockImplementation((listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    });
    registry.saveModels([{
      id: 'author/model-q4', name: 'Model Q4', author: 'Test', size: 1024,
      localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    // Before the fix an ordinary saved-profile load races QA and raises the observed busy alert.
    mockLoadModel.mockRejectedValue(new Error('busy'));
    const originalThread = useChatStore.getState().getActiveThread()!;
    const engineHook = jest.requireMock('../../src/hooks/useLLMEngine');
    const hookBoundary = engineHook.useLLMEngine();
    const stableHookSpy = jest.spyOn(engineHook, 'useLLMEngine').mockImplementation(() => ({
      ...hookBoundary, state: mockEngineState,
    }));
    const qaDrain = createDeferred<void>();
    const ordinaryLoad = createDeferred<void>();
    const view = render(React.createElement(ChatScreen));
    try {
      let ownedThreadId = '';
      await act(async () => {
        snapshot = { ...snapshot, status: 'running', phase: 'prepare', mode: 'voices' };
        for (const listener of [...listeners]) listener();
        ownedThreadId = useChatStore.getState().createThread({ modelId: 'author/model-q4',
          title: 'Android Stage 7 voices QA', presetId: null, presetSnapshot: originalThread.presetSnapshot,
          paramsSnapshot: originalThread.paramsSnapshot, loraSnapshot: [] });
        mockEngineState = { status: 'initializing', loadProgress: 0, activeModelId: 'author/model-q4' };
        view.rerender(React.createElement(ChatScreen));
      });
      expect(mockLoadModel).not.toHaveBeenCalled();
      // Native initialization can settle before the QA finally/drain has released ownership.
      await act(async () => {
        snapshot = { ...snapshot, status, requiresForceStop, phase: 'complete' };
        for (const listener of [...listeners]) listener();
        mockEngineState = { status: 'idle', loadProgress: 0, activeModelId: null };
        view.rerender(React.createElement(ChatScreen));
      });
      const threadBeforeCleanup = JSON.stringify(useChatStore.getState().getActiveThread());
      expect(mockLoadModel).not.toHaveBeenCalled();
      expect(alertSpy).not.toHaveBeenCalled();
      expect(useChatStore.getState().activeThreadId).toBe(ownedThreadId);
      fireEvent.press(view.getByTestId('chat-header-actions'));
      fireEvent.press(view.getByTestId('chat-speech-preview'));
      expect(view.queryByTestId('tts-preview-sheet')).toBeNull();
      mockLoadModel.mockImplementation(() => ordinaryLoad.promise);
      const settledQa = qaDrain.promise.then(() => {
        snapshot = { ...snapshot, status: terminalStatus, requiresForceStop: false, phase: 'complete' };
        for (const listener of [...listeners]) listener();
      });
      // No engine or thread rerender: the actual Stage 7 subscription must wake the consumer.
      await act(async () => { qaDrain.resolve(undefined); await settledQa; });
      await waitFor(() => expect(mockLoadModel).toHaveBeenCalledTimes(1));
      expect(mockLoadModel).toHaveBeenCalledWith('author/model-q4', expect.objectContaining({ preferLastWorkingProfile: true }));
      expect(JSON.stringify(useChatStore.getState().getActiveThread())).toBe(threadBeforeCleanup);
      await act(async () => { ordinaryLoad.resolve(undefined); await ordinaryLoad.promise; });
      await waitFor(() => expect(lastChatInputBarProps.disabled).toBe(false));
      expect(alertSpy).not.toHaveBeenCalled();
      expect(mockLoadModel).toHaveBeenCalledTimes(1);
    } finally {
      qaDrain.resolve(undefined); ordinaryLoad.resolve(undefined);
      view.unmount();
      expect(listeners.size).toBe(0);
      stableHookSpy.mockRestore(); subscribeSpy.mockRestore(); evidenceSpy.mockRestore(); stage7Gate.mockRestore();
      generationGate.mockRestore(); gate.mockRestore();
      for (const spy of legacySpies) spy.mockRestore();
    }
  });

  it.each([
    { enabled: true, status: 'idle', requiresForceStop: false },
    { enabled: true, status: 'failed', requiresForceStop: false },
    { enabled: false, status: 'running', requiresForceStop: false },
    { enabled: false, status: 'failed', requiresForceStop: true },
  ] as const)('preserves ordinary model auto-load for Stage 7 enabled=$enabled status=$status forceStop=$requiresForceStop', async ({
    enabled, status, requiresForceStop,
  }) => {
    const qaBootstrap = jest.requireActual('../../src/services/AndroidQaDocumentModelBootstrap');
    const qaStage7 = jest.requireActual<typeof import('../../src/services/AndroidQaAudioStage7')>('../../src/services/AndroidQaAudioStage7');
    const gate = jest.spyOn(qaBootstrap, 'isAndroidQaDocumentModelBootstrapEnabled').mockReturnValue(enabled);
    const stage7Gate = jest.spyOn(qaStage7, 'isAndroidQaAudioStage7Enabled').mockReturnValue(enabled);
    const evidenceSpy = jest.spyOn(qaStage7, 'getAndroidQaAudioStage7Evidence').mockReturnValue({
      ...qaStage7.getAndroidQaAudioStage7Evidence(), status, requiresForceStop, phase: 'complete',
    });
    registry.saveModels([{
      id: 'author/model-q4', name: 'Model Q4', author: 'Test', size: 1024,
      localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    mockEngineState = { status: 'idle', loadProgress: 0, activeModelId: null };
    const view = render(React.createElement(ChatScreen));
    try {
      await waitFor(() => expect(mockLoadModel).toHaveBeenCalledTimes(1));
      expect(mockLoadModel).toHaveBeenCalledWith('author/model-q4', expect.objectContaining({ preferLastWorkingProfile: true }));
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      view.unmount(); evidenceSpy.mockRestore(); stage7Gate.mockRestore(); gate.mockRestore();
    }
  });

  it('waits for native ownership to clear before automatically reloading a stopped chat', async () => {
    registry.saveModels([{
      id: 'author/model-q4', name: 'Model Q4', author: 'Test', size: 1024,
      localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    mockEngineState = {
      activeModelId: 'author/model-q4', status: 'error',
      diagnostics: { backendMode: 'cpu', backendDevices: [], contextRecoveryStatus: 'failed' },
    };
    const view = render(React.createElement(ChatScreen));
    try {
      for (const contextRecoveryStatus of ['failed', 'required', 'recovering'] as const) {
        mockEngineState = {
          ...mockEngineState, diagnostics: { backendMode: 'cpu', backendDevices: [], contextRecoveryStatus },
        };
        await act(async () => { view.rerender(React.createElement(ChatScreen)); });
        expect(mockLoadModel).not.toHaveBeenCalled();
        expect(lastChatInputBarProps.disabled).toBe(true);
      }
      mockEngineState = {
        activeModelId: null, status: 'idle',
        diagnostics: { backendMode: 'cpu', backendDevices: [], contextRecoveryStatus: 'idle' },
      };
      view.rerender(React.createElement(ChatScreen));
      await waitFor(() => expect(lastChatInputBarProps.disabled).toBe(false));
      expect(mockLoadModel).toHaveBeenCalledTimes(1);
      expect(mockLoadModel).toHaveBeenCalledWith('author/model-q4', expect.objectContaining({ preferLastWorkingProfile: true }));
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('blocks input and auto-loads the exact active-thread model without rewriting the thread', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    mockEngineState = {
      activeModelId: 'author/model-q8',
      status: 'ready',
    };
    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferredLoad.promise);

    render(React.createElement(ChatScreen));

    await waitFor(() => {
      expect(mockLoadModel).toHaveBeenCalledWith(
        'author/model-q4',
        expect.objectContaining({ preferLastWorkingProfile: true }),
      );
      expect(lastChatInputBarProps.disabled).toBe(true);
    });
    expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');
    expect(
      useChatStore.getState().getActiveThread()?.messages.some(
        (message: { kind?: string }) => message.kind === 'model_switch',
      ),
    ).toBe(false);

    await act(async () => {
      deferredLoad.resolve(undefined);
      await deferredLoad.promise;
    });

    await waitFor(() => {
      expect(lastChatInputBarProps.disabled).toBe(false);
      expect(mockEngineState.activeModelId).toBe('author/model-q4');
    });
    expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');
  });

  it('retries exact thread-model synchronization when the chat screen regains focus', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    mockEngineState = {
      activeModelId: 'author/model-q8',
      status: 'ready',
    };
    const navigation = jest.requireMock('@react-navigation/native');
    const useIsFocusedSpy = jest.spyOn(navigation, 'useIsFocused').mockReturnValue(false);

    try {
      const { rerender } = render(React.createElement(ChatScreen));
      await act(async () => {
        await Promise.resolve();
      });
      expect(mockLoadModel).not.toHaveBeenCalled();
      expect(lastChatInputBarProps.disabled).toBe(true);

      useIsFocusedSpy.mockReturnValue(true);
      rerender(React.createElement(ChatScreen));

      await waitFor(() => {
        expect(mockLoadModel).toHaveBeenCalledWith(
          'author/model-q4',
          expect.objectContaining({ preferLastWorkingProfile: true }),
        );
        expect(lastChatInputBarProps.disabled).toBe(false);
      });
    } finally {
      useIsFocusedSpy.mockRestore();
    }
  });

  it('applies only the latest of two rapid model selections', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q6',
        name: 'Model Q6',
        author: 'Test',
        size: 1024,
        localPath: 'model-q6.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    const firstLoad = createDeferred<void>();
    const latestLoad = createDeferred<void>();
    mockLoadModel
      .mockImplementationOnce(() => firstLoad.promise)
      .mockImplementationOnce(() => latestLoad.promise);

    const { getByTestId } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('model-selector-button'));
    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();
    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q8'));
      await Promise.resolve();
    });
    fireEvent.press(getByTestId('model-selector-button'));
    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();
    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q6'));
      await Promise.resolve();
    });

    await act(async () => {
      latestLoad.resolve(undefined);
      await latestLoad.promise;
    });
    expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q6');

    await act(async () => {
      firstLoad.resolve(undefined);
      await firstLoad.promise;
    });
    await waitFor(() => {
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q6');
      expect(mockEngineState.activeModelId).toBe('author/model-q6');
    });
    const switchMessages = useChatStore.getState().getActiveThread()?.messages.filter(
      (message: { kind?: string }) => message.kind === 'model_switch',
    ) ?? [];
    expect(switchMessages).toHaveLength(1);
    expect(switchMessages[0]?.switchToModelId).toBe('author/model-q6');
  });

  it('rejects a selection when the thread model changes while loading and restores that model', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q6',
        name: 'Model Q6',
        author: 'Test',
        size: 1024,
        localPath: 'model-q6.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferredLoad.promise);

    const { getByTestId } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('model-selector-button'));
    fireEvent.press(getByTestId('model-option-author/model-q8'));

    await waitFor(() => {
      expect(mockLoadModel).toHaveBeenCalledWith('author/model-q8', undefined);
    });

    const externallySelectedParams = {
      ...getGenerationParametersForModel('author/model-q6'),
      maxTokens: 1536,
    };
    act(() => {
      useChatStore.setState((state: any) => ({
        threads: {
          ...state.threads,
          'thread-1': {
            ...state.threads['thread-1'],
            activeModelId: 'author/model-q6',
            paramsSnapshot: externallySelectedParams,
          },
        },
      }));
    });

    await act(async () => {
      deferredLoad.resolve(undefined);
      await deferredLoad.promise;
    });

    await waitFor(() => {
      expect(mockLoadModel).toHaveBeenCalledWith(
        'author/model-q6',
        expect.objectContaining({ preferLastWorkingProfile: true }),
      );
      expect(mockEngineState.activeModelId).toBe('author/model-q6');
      expect(lastChatHeaderProps.canOpenModelControls).toBe(true);
    });

    const thread = useChatStore.getState().threads['thread-1'];
    expect(getThreadActiveModelId(thread)).toBe('author/model-q6');
    expect(thread?.paramsSnapshot).toEqual(externallySelectedParams);
    expect(
      thread?.messages.some(
        (message: { kind?: string; switchToModelId?: string }) =>
          message.kind === 'model_switch' && message.switchToModelId === 'author/model-q8',
      ),
    ).toBe(false);
  });

  it('invalidates a pending model selection when the screen unmounts', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferredLoad.promise);
    const { getByTestId, unmount } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('model-selector-button'));
    fireEvent.press(getByTestId('model-option-author/model-q8'));
    unmount();

    await act(async () => {
      deferredLoad.resolve(undefined);
      await deferredLoad.promise;
    });

    expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');
    expect(
      useChatStore.getState().getActiveThread()?.messages.some(
        (message: { kind?: string }) => message.kind === 'model_switch',
      ),
    ).toBe(false);
    expect(mockRouterNavigate).not.toHaveBeenCalled();
  });

  it('exposes Stop and cancels a pending search on existing documents when the screen loses focus', async () => {
    const navigation = jest.requireMock('@react-navigation/native');
    mockIsPreparingDocuments = true;
    const view = render(React.createElement(ChatScreen));
    try {
      expect(lastChatInputBarProps.isSending).toBe(true);
      expect(lastChatInputBarProps.onStopGeneration).toBe(mockStop);
      navigation.__setIsFocused(false);
      view.rerender(React.createElement(ChatScreen));
      await waitFor(() => expect(mockStop).toHaveBeenCalledTimes(1));
    } finally {
      mockIsPreparingDocuments = false;
      navigation.__setIsFocused(true);
    }
  });

  it('stops in-flight document preparation when the chat screen loses focus', async () => {
    const documentDraft: ChatDocumentAttachmentDraft = {
      id: 'blur-document',
      pickerUri: 'content://documents/blur.txt',
      localUri: 'test-dir/chat-attachments/blur.txt',
      pathCategory: 'chat_attachment',
      fileName: 'blur.txt',
      displayName: 'Blur.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    const deferredAppend = createDeferred<void>();
    mockUseChatDocumentAttachments.mockImplementation(() => ({
      drafts: [documentDraft],
      isPicking: false,
      remainingSlots: 3,
      attachDocuments: mockAttachDocuments,
      removeDraft: mockRemoveDocumentAttachmentDraft,
      clearDrafts: mockClearDocumentDrafts,
      clearFailedDrafts: mockClearFailedDocumentDrafts,
      consumeDraftsForSend: mockConsumeDocumentDrafts,
      restoreDraftsForRetry: mockRestoreDocumentDrafts,
      discardDrafts: mockDiscardDocumentDrafts,
    }));
    mockConsumeDocumentDrafts.mockReturnValueOnce([documentDraft]);
    mockAppendUserMessage.mockReturnValueOnce(deferredAppend.promise);
    const navigation = jest.requireMock('@react-navigation/native') as {
      __setIsFocused: (isFocused: boolean) => void;
    };
    navigation.__setIsFocused(true);

    try {
      const { rerender } = render(React.createElement(ChatScreen));
      let appendPromise!: Promise<void>;
      await act(async () => {
        appendPromise = lastChatInputBarProps.onSendMessage('Use this document');
        await Promise.resolve();
      });
      expect(mockAppendUserMessage).toHaveBeenCalledWith(
        'Use this document',
        expect.objectContaining({ documentAttachmentDrafts: [documentDraft] }),
      );

      act(() => {
        navigation.__setIsFocused(false);
      });
      rerender(React.createElement(ChatScreen));

      await waitFor(() => {
        expect(mockStop).toHaveBeenCalledTimes(1);
      });

      await act(async () => {
        deferredAppend.resolve();
        await appendPromise;
      });
    } finally {
      navigation.__setIsFocused(true);
    }
  });

  it('keeps an appended document response running when the chat screen loses focus', async () => {
    const documentDraft: ChatDocumentAttachmentDraft = {
      id: 'appended-blur-document',
      pickerUri: 'content://documents/appended-blur.txt',
      localUri: 'test-dir/chat-attachments/appended-blur.txt',
      pathCategory: 'chat_attachment',
      fileName: 'appended-blur.txt',
      displayName: 'Appended Blur.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    const deferredCompletion = createDeferred<void>();
    mockUseChatDocumentAttachments.mockImplementation(() => ({
      drafts: [documentDraft],
      isPicking: false,
      remainingSlots: 3,
      attachDocuments: mockAttachDocuments,
      removeDraft: mockRemoveDocumentAttachmentDraft,
      clearDrafts: mockClearDocumentDrafts,
      clearFailedDrafts: mockClearFailedDocumentDrafts,
      consumeDraftsForSend: mockConsumeDocumentDrafts,
      restoreDraftsForRetry: mockRestoreDocumentDrafts,
      discardDrafts: mockDiscardDocumentDrafts,
    }));
    mockConsumeDocumentDrafts.mockReturnValueOnce([documentDraft]);
    mockAppendUserMessage.mockImplementationOnce(async (_content, options) => {
      options?.onUserMessageAppended?.({ id: 'message-appended' });
      await deferredCompletion.promise;
    });
    const navigation = jest.requireMock('@react-navigation/native') as {
      __setIsFocused: (isFocused: boolean) => void;
    };
    navigation.__setIsFocused(true);

    try {
      const { rerender } = render(React.createElement(ChatScreen));
      let appendPromise!: Promise<void>;
      await act(async () => {
        appendPromise = lastChatInputBarProps.onSendMessage('Use this document');
        await Promise.resolve();
      });

      act(() => {
        navigation.__setIsFocused(false);
      });
      rerender(React.createElement(ChatScreen));
      await act(async () => {
        await Promise.resolve();
      });

      expect(mockStop).not.toHaveBeenCalled();
      await act(async () => {
        deferredCompletion.resolve();
        await appendPromise;
      });
    } finally {
      navigation.__setIsFocused(true);
    }
  });

  it('clears a pending model selection when the chat screen loses focus', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferredLoad.promise);
    const navigation = jest.requireMock('@react-navigation/native') as {
      __setIsFocused: (isFocused: boolean) => void;
    };
    navigation.__setIsFocused(true);

    try {
      const { getByTestId, rerender } = render(React.createElement(ChatScreen));

      fireEvent.press(getByTestId('model-selector-button'));
      fireEvent.press(getByTestId('model-option-author/model-q8'));

      await waitFor(() => {
        expect(lastChatHeaderProps.modelLabel).toBe('Model Q8');
        expect(lastChatInputBarProps.disabled).toBe(true);
      });

      act(() => {
        navigation.__setIsFocused(false);
      });
      rerender(React.createElement(ChatScreen));

      await waitFor(() => {
        expect(lastChatHeaderProps.modelLabel).toBe('Model Q4');
        expect(lastChatInputBarProps.disabled).toBe(false);
      });
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe(
        'author/model-q4',
      );

      await act(async () => {
        deferredLoad.resolve(undefined);
        await deferredLoad.promise;
      });
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe(
        'author/model-q4',
      );
      expect(mockStop).not.toHaveBeenCalled();
    } finally {
      navigation.__setIsFocused(true);
    }
  });

  it('keeps the thread model blocked and exposes retry UI when automatic loading fails', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      registry.saveModels([
        {
          id: 'author/model-q4',
          name: 'Model Q4',
          author: 'Test',
          size: 1024,
          localPath: 'model-q4.gguf',
          lifecycleStatus: 'downloaded',
        },
        {
          id: 'author/model-q8',
          name: 'Model Q8',
          author: 'Test',
          size: 1024,
          localPath: 'model-q8.gguf',
          lifecycleStatus: 'downloaded',
        },
      ]);
      mockEngineState = {
        activeModelId: 'author/model-q8',
        status: 'ready',
      };
      mockLoadModel.mockRejectedValueOnce(new Error('automatic load failed'));

      const { getByText } = render(React.createElement(ChatScreen));

      await waitFor(() => {
        expect(alertSpy).toHaveBeenCalledWith(
          'chat.threadModelLoadErrorTitle',
          expect.any(String),
        );
      });
      expect(lastChatInputBarProps.disabled).toBe(true);
      expect(getByText('chat.loadThreadModel')).toBeTruthy();
      expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');
      expect(mockEngineState.activeModelId).toBe('author/model-q8');

      fireEvent.press(getByText('chat.loadThreadModel'));
      await waitFor(() => expect(mockLoadModel).toHaveBeenCalledTimes(2));
      expect(mockLoadModel).toHaveBeenNthCalledWith(
        2,
        'author/model-q4',
        expect.objectContaining({
          preferLastWorkingProfile: true,
        }),
      );
      expect(mockLoadModel.mock.calls[1]?.[1]).not.toHaveProperty('retryBlockedCapabilityProbes');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('rejects a stale model-selection commit after changing chats and reasserts the current thread model', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q6',
        name: 'Model Q6',
        author: 'Test',
        size: 1024,
        localPath: 'model-q6.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    useChatStore.setState((state: any) => ({
      threads: {
        ...state.threads,
        'thread-2': {
          ...state.threads['thread-1'],
          id: 'thread-2',
          title: 'Second conversation',
          modelId: 'author/model-q6',
          activeModelId: 'author/model-q6',
          updatedAt: 3,
        },
      },
      activeThreadId: 'thread-1',
    }));

    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferredLoad.promise);

    const { getByTestId, queryByTestId, rerender } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('model-selector-button'));
    fireEvent.press(getByTestId('model-option-author/model-q8'));

    expect(queryByTestId('chat-model-selector-sheet')).toBeNull();
    expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);
    expect(lastChatHeaderProps.canOpenModelControls).toBe(false);

    act(() => {
      useChatStore.setState({ activeThreadId: 'thread-2' });
    });
    rerender(React.createElement(ChatScreen));

    await waitFor(() => {
      expect(lastChatHeaderProps.title).toBe('Second conversation');
      expect(lastChatHeaderProps.modelLabel).toBe('Model Q6');
      expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);
    });

    await act(async () => {
      deferredLoad.resolve(undefined);
      await deferredLoad.promise;
    });

    expect(
      getThreadActiveModelId(useChatStore.getState().threads['thread-1']),
    ).toBe('author/model-q4');
    expect(useChatStore.getState().threads['thread-2']?.activeModelId).toBe('author/model-q6');
    expect(mockLoadModel).toHaveBeenCalledWith(
      'author/model-q6',
      expect.objectContaining({ preferLastWorkingProfile: true }),
    );

    await waitFor(() => {
      expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);
      expect(lastChatHeaderProps.canOpenModelControls).toBe(true);
    });
  });

  it('clears pending model selection for a new chat after the engine model updates', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    useChatStore.setState({ activeThreadId: null });

    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(async () => {
      await deferredLoad.promise;
      updateSettings({ activeModelId: 'author/model-q8' });
    });

    const { getByTestId, queryByTestId } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('model-selector-button'));
    fireEvent.press(getByTestId('model-option-author/model-q8'));

    expect(queryByTestId('chat-model-selector-sheet')).toBeNull();
    expect(lastChatHeaderProps.modelLabel).toBe('Model Q8');
    expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);

    await act(async () => {
      deferredLoad.resolve(undefined);
      await deferredLoad.promise;
    });

    await waitFor(() => {
      expect(lastChatHeaderProps.modelLabel).toBe('Model Q8');
      expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);
      expect(lastChatHeaderProps.canOpenModelControls).toBe(true);
    });
  });

  it('clears pending model selection after leaving a new chat before the model load finishes', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    useChatStore.setState({ activeThreadId: null });

    const deferredLoad = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => deferredLoad.promise);

    const { getByTestId, rerender } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('model-selector-button'));
    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q8'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastChatHeaderProps.modelLabel).toBe('Model Q8');
      expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);
      expect(lastChatHeaderProps.canOpenModelControls).toBe(false);
    });

    act(() => {
      useChatStore.setState({ activeThreadId: 'thread-1' });
    });
    rerender(React.createElement(ChatScreen));

    await waitFor(() => {
      expect(lastChatHeaderProps.title).toBe('Restored conversation');
      expect(lastChatHeaderProps.modelLabel).toBe('Model Q4');
      expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);
      expect(lastChatHeaderProps.canOpenModelControls).toBe(true);
    });

    await act(async () => {
      deferredLoad.resolve(undefined);
      await deferredLoad.promise;
    });

    await waitFor(() => {
      expect(lastChatHeaderProps.modelLabel).toBe('Model Q4');
      expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);
      expect(lastChatHeaderProps.canOpenModelControls).toBe(true);
    });
  });

  it('keeps an already running model when it is reselected in a new chat', async () => {
    const id = 'author/model-q4';
    updateSettings({ activeModelId: id });
    useChatStore.setState({ threads: {}, activeThreadId: null });
    mockEngineState = { activeModelId: id, status: 'ready' };
    registry.saveModels([{
      id, name: 'Model Q4', author: 'Test', size: 1024, localPath: 'model-q4.gguf', lifecycleStatus: 'downloaded',
    }]);
    const view = render(React.createElement(ChatScreen));
    fireEvent.press(view.getByTestId('model-selector-button'));
    await act(async () => { fireEvent.press(view.getByTestId('model-option-author/model-q4')); });
    expect(view.queryByTestId('chat-model-selector-sheet')).toBeNull();
    expect(mockLoadModel).not.toHaveBeenCalled();
    expect(useChatStore.getState().activeThreadId).toBeNull();
  });

  it('does not create a switch event when selecting the current model', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const { getByTestId, queryByTestId } = render(React.createElement(ChatScreen));
    const beforeThread = useChatStore.getState().getActiveThread();

    fireEvent.press(getByTestId('model-selector-button'));
    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q4'));
    });

    const afterThread = useChatStore.getState().getActiveThread();
    expect(afterThread).toBe(beforeThread);
    expect(afterThread?.messages.some((message: any) => message.kind === 'model_switch')).toBe(false);
    expect(mockLoadModel).not.toHaveBeenCalled();
    expect(queryByTestId('chat-model-selector-sheet')).toBeNull();
  });

  it('does not mutate the thread when the selected model fails to load', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    mockLoadModel.mockRejectedValueOnce(new Error('load failed'));

    const { getByTestId, queryByTestId } = render(React.createElement(ChatScreen));
    const beforeThread = useChatStore.getState().getActiveThread();

    fireEvent.press(getByTestId('model-selector-button'));
    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q8'));
    });

    const afterThread = useChatStore.getState().getActiveThread();

    expect(afterThread).toBe(beforeThread);
    expect(afterThread?.messages.some((message: any) => message.kind === 'model_switch')).toBe(false);
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith('common.actionFailed', expect.any(String));
    });
    expect(queryByTestId('chat-model-selector-sheet')).toBeNull();
    expect(lastChatHeaderProps.modelLabel).toBe('Model Q4');
    expect(lastChatHeaderProps.canOpenModelSelector).toBe(true);
    expect(lastChatHeaderProps.canOpenModelControls).toBe(true);
    expect(lastChatInputBarProps.disabled).toBe(false);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it.each([
    ['model_load_blocked', 'models.ramLikelyOom'],
    ['model_memory_warning', 'models.memoryWarningTitle'],
  ])('retries a header model switch after %s without mutating the thread first', async (errorCode, alertTitle) => {
    const { AppError } = require('../../src/services/AppError');
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Model Q8',
        author: 'Test',
        size: 1024,
        localPath: 'model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    mockLoadModel
      .mockRejectedValueOnce(new AppError(errorCode as any))
      .mockResolvedValueOnce(undefined);

    const { getByTestId } = render(React.createElement(ChatScreen));
    const beforeThread = useChatStore.getState().getActiveThread();
    const { getThreadActiveModelId } = require('../../src/types/chat');

    fireEvent.press(getByTestId('model-selector-button'));

    await act(async () => {
      fireEvent.press(getByTestId('model-option-author/model-q8'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith(alertTitle, expect.any(String), expect.any(Array));
    });

    expect(useChatStore.getState().getActiveThread()).toBe(beforeThread);
    expect(getThreadActiveModelId(useChatStore.getState().getActiveThread())).toBe('author/model-q4');
    expect(useChatStore.getState().getActiveThread()?.messages.some((message: any) => message.kind === 'model_switch')).toBe(false);

    const alertButtons = alertSpy.mock.calls.find((call) => call[0] === alertTitle)?.[2] as Array<{ onPress?: () => void }>;
    expect(alertButtons).toBeTruthy();

    await act(async () => {
      alertButtons[1]?.onPress?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      expect(mockLoadModel).toHaveBeenCalledTimes(2);
    });

    expect(mockLoadModel).toHaveBeenNthCalledWith(
      2,
      'author/model-q8',
      expect.objectContaining({ allowUnsafeMemoryLoad: true }),
    );

    await waitFor(() => {
      expect(useChatStore.getState().getActiveThread()?.activeModelId).toBe('author/model-q8');
      expect(useChatStore.getState().getActiveThread()?.messages.some((message: any) => message.kind === 'model_switch')).toBe(true);
    });
  });

  it('disables the model selector while a response is generating', () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Model Q4',
        author: 'Test',
        size: 1024,
        localPath: 'model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          status: 'generating',
        },
      },
      activeThreadId: 'thread-1',
    });

    render(React.createElement(ChatScreen));

    expect(lastChatHeaderProps.modelSelectable).toBe(true);
    expect(lastChatHeaderProps.canOpenModelSelector).toBe(false);
  });

  it('leaves the composer free after stopping an unchanged retry before the first token', async () => {
    mockRegenerateFromUserMessage.mockResolvedValueOnce(false);
    const view = render(React.createElement(ChatScreen));
    fireEvent.press(view.getByTestId('regenerate-message-message-1'));
    await act(async () => { await lastChatInputBarProps.onSendMessage('Saved user prompt'); });
    expect(view.queryByText('chat.editEarlierMessage')).toBeNull();
    expect(lastChatInputBarProps.draft).toBe('');
  });

  it('preserves the edit when Stop cancels preparation before replacement', async () => {
    mockRegenerateFromUserMessage.mockResolvedValueOnce(false);
    const view = render(React.createElement(ChatScreen));
    fireEvent.press(view.getByTestId('regenerate-message-message-1'));
    await act(async () => { await lastChatInputBarProps.onSendMessage('Keep this edit'); });
    expect(view.getByText('chat.editEarlierMessage')).toBeTruthy();
    expect(lastChatInputBarProps.draft).toBe('Keep this edit');
  });

  it.each(['stop', 'error'])('keeps a new chat draft when an earlier edit ends with %s', async outcome => {
    const gate = createDeferred<void>();
    mockRegenerateFromUserMessage.mockImplementationOnce(async () => {
      await gate.promise;
      if (outcome === 'error') throw new Error('Preparation failed');
      return false;
    });
    const view = render(React.createElement(ChatScreen));
    fireEvent.press(view.getByTestId('regenerate-message-message-1'));
    let pending!: Promise<void>;
    await act(async () => { pending = lastChatInputBarProps.onSendMessage('Old edit'); });
    await act(async () => { useChatStore.setState({ activeThreadId: null }); });
    view.rerender(React.createElement(ChatScreen));
    await act(async () => {
      lastChatInputBarProps.onDraftChange('New chat');
      gate.resolve();
      if (outcome === 'error') await expect(pending).rejects.toMatchObject({ chatInputDraftConsumed: true });
      else await pending;
    });
    expect(view.queryByText('chat.editEarlierMessage')).toBeNull();
    expect(lastChatInputBarProps.draft).toBe('New chat');
  });

  it('only restores a cancelled follow-up in the original conversation', async () => {
    const view = render(React.createElement(ChatScreen));
    const cancel = async () => {
      mockAppendUserMessage.mockImplementationOnce(async (_content, options) => options?.onPreparationCancelled?.());
      await lastChatInputBarProps.onSendMessage('Keep this question');
    };
    await act(cancel);
    expect(lastChatInputBarProps.draft).toBe('Keep this question');
    const gate = createDeferred<void>();
    mockAppendUserMessage.mockImplementationOnce(async (_content, options) => {
      await gate.promise;
      options?.onPreparationCancelled?.();
    });
    let pending!: Promise<void>;
    await act(async () => { pending = lastChatInputBarProps.onSendMessage('Previous chat'); });
    await act(async () => { useChatStore.setState({ activeThreadId: null }); });
    view.rerender(React.createElement(ChatScreen));
    await act(async () => {
      lastChatInputBarProps.onDraftChange('New chat');
      gate.resolve();
      await pending;
    });
    expect(lastChatInputBarProps.draft).toBe('New chat');
  });

  it('starts message-scoped regenerate flow from a user bubble', async () => {
    const { getByTestId, getByText, queryByText } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('regenerate-message-message-1'));
    expect(getByText('chat.editEarlierMessage')).toBeTruthy();
    expect(lastChatInputBarProps.allowEmptyMessageSend).toBe(false);
    expect(lastChatInputBarProps.imageAttachmentsDisabledReason).toBe('chat.visionReadiness.editingMessage');

    await act(async () => {
      fireEvent.press(getByTestId('send-button'));
    });
    expect(mockRegenerateFromUserMessage).toHaveBeenCalledWith('message-1', 'Edited from test');
    expect(queryByText('chat.editEarlierMessage')).toBeNull();
  });

  it('clears regenerate composer mode when deleting an earlier message removes the pending target branch', async () => {
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          messages: [
            {
              id: 'message-earlier',
              role: 'user',
              content: 'Earlier user prompt',
              createdAt: 1,
              state: 'complete',
            },
            {
              id: 'message-earlier-assistant',
              role: 'assistant',
              content: 'Earlier assistant reply',
              createdAt: 2,
              state: 'complete',
            },
            ...useChatStore.getState().threads['thread-1'].messages,
          ],
        },
      },
      activeThreadId: 'thread-1',
    });
    mockDeleteMessage.mockReturnValueOnce(true);
    const { getByTestId, getByText, queryByText } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('regenerate-message-message-1'));
    expect(getByText('chat.editEarlierMessage')).toBeTruthy();
    expect(lastChatInputBarProps.draft).toBe('Saved user prompt');

    fireEvent.press(getByTestId('delete-message-message-earlier'));
    const deleteAlertButtons = alertSpy.mock.calls.find((call) => call[0] === 'chat.deleteMessageTitle')?.[2] as Array<{ onPress?: () => void }> | undefined;
    const confirmDelete = deleteAlertButtons?.find((button) => button.onPress)?.onPress;
    expect(confirmDelete).toBeTruthy();

    await act(async () => {
      confirmDelete?.();
    });

    expect(mockDeleteMessage).toHaveBeenCalledWith('message-earlier');
    expect(queryByText('chat.editEarlierMessage')).toBeNull();
    expect(lastChatInputBarProps.draft).toBe('');
  });

  it('submits image-only regenerate flow with current multimodal readiness', async () => {
    const readyReadiness = {
      modelId: 'author/model-q4',
      status: 'ready',
      projectorId: 'author/model-q4-mmproj',
      support: ['vision'],
      checkedAt: 1,
    };
    registry.saveModels([
      createVisionModel({
        selectedProjectorId: 'author/model-q4-mmproj',
        projectorCandidates: [createVisionProjector()],
        multimodalReadiness: readyReadiness,
      }),
    ]);
    setImageOnlyRegenerateThread();
    const { getByTestId } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('regenerate-message-message-image-only'));
    expect(lastChatInputBarProps.allowEmptyMessageSend).toBe(true);
    expect(lastChatInputBarProps.sendDisabled).toBe(false);
    const notice = getByTestId('chat-regenerate-retained-attachments');
    expect(notice.props.role).toBe('status');
    expect(notice.props.accessibilityLiveRegion).toBe('polite');
    expect(notice.props.children).toBe('chat.attachments.retainedForRegenerate');
    expect(lastChatInputBarProps.attachmentsTray).toBeTruthy();

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('');
    });

    expect(mockRegenerateFromUserMessage).toHaveBeenCalledWith(
      'message-image-only',
      '',
      { multimodalReadiness: expect.objectContaining({ status: 'ready', support: ['vision'] }) },
    );
  });

  it('uses the unsupported-model reason when retained audio cannot be regenerated', () => {
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.retainedForRegenerateBlockedDescription',
      'blocked: {{reason}}',
    );
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.audioModelUnsupported',
      'Current model does not support audio',
    );
    reactI18nextMock.__setTranslationOverride('chat.visionReadiness.ready', 'Vision ready');
    registry.saveModels([
      createReadyVisionModel(),
    ]);
    setAudioOnlyRegenerateThread();

    const { getByTestId, getByText } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('regenerate-message-message-audio-only'));

    expect(lastChatInputBarProps.allowEmptyMessageSend).toBe(false);
    expect(lastChatInputBarProps.sendDisabled).toBe(true);
    expect(getByText('blocked: Current model does not support audio')).toBeTruthy();
  });

  it('blocks legacy video regeneration even when vision runtime is ready', async () => {
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.retainedForRegenerateBlockedDescription',
      'blocked: {{reason}}',
    );
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.videoRegenerateUnsupported',
      'Video input is disabled',
    );
    registry.saveModels([createReadyVisionModel()]);
    setVideoOnlyRegenerateThread();

    const { getByTestId, getByText } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('regenerate-message-message-video-only'));

    expect(lastChatInputBarProps.allowEmptyMessageSend).toBe(false);
    expect(lastChatInputBarProps.sendDisabled).toBe(true);
    expect(lastChatInputBarProps.attachmentsTray).toBeTruthy();
    expect(getByText('blocked: Video input is disabled')).toBeTruthy();

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('Edited video prompt');
    });

    expect(mockRegenerateFromUserMessage).not.toHaveBeenCalled();
  });

  it.each([
    [
      'text-only model',
      () => [{
        id: 'author/model-q4',
        name: 'Text model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
        chatModalities: ['text'],
        multimodalReadiness: {
          modelId: 'author/model-q4',
          status: 'text_only',
          support: [],
          checkedAt: 1,
        },
      }],
      'chat.visionReadiness.textOnly',
    ],
    [
      'initializing vision model',
      () => [createVisionModel({
        selectedProjectorId: 'author/model-q4-mmproj',
        projectorCandidates: [createVisionProjector()],
      })],
      'chat.visionReadiness.initializing',
    ],
  ])('keeps image-only regenerate empty send disabled for %s', async (_label, getModels, expectedReadinessReason) => {
    registry.saveModels(getModels());
    setImageOnlyRegenerateThread();

    const { getByTestId } = render(React.createElement(ChatScreen));

    expect(lastChatInputBarProps.allowEmptyMessageSend).toBe(false);
    expect(lastChatInputBarProps.imageAttachmentsEnabled).toBe(false);
    expect(lastChatInputBarProps.imageAttachmentsDisabledReason).toBe(expectedReadinessReason);

    fireEvent.press(getByTestId('regenerate-message-message-image-only'));

    expect(lastChatInputBarProps.allowEmptyMessageSend).toBe(false);
    expect(lastChatInputBarProps.sendDisabled).toBe(true);
    expect(lastChatInputBarProps.attachmentsTray).toBeTruthy();
    expect(getByTestId('chat-regenerate-retained-attachments')).toBeTruthy();
    expect(lastChatInputBarProps.imageAttachmentsDisabledReason).toBe('chat.visionReadiness.editingMessage');

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('');
    });

    expect(mockRegenerateFromUserMessage).not.toHaveBeenCalled();

    await act(async () => {
      await lastChatInputBarProps.onSendMessage('Edited text should still wait for vision');
    });

    expect(mockRegenerateFromUserMessage).not.toHaveBeenCalled();
  });

  it('renders model switch system events as a dedicated row', () => {
    reactI18nextMock.__setTranslationOverride('chat.modelSwitchedLine', 'Model switched: {{from}} → {{to}}');

    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          messages: [
            ...useChatStore.getState().threads['thread-1'].messages,
            {
              id: 'switch-1',
              role: 'system',
              kind: 'model_switch',
              content: 'should-not-render-as-bubble',
              modelId: 'author/model-q8',
              switchFromModelId: 'author/model-q4',
              switchToModelId: 'author/model-q8',
              createdAt: 3,
              state: 'complete',
            },
          ],
        },
      },
      activeThreadId: 'thread-1',
    });

    const { getByTestId, getByText, queryByText } = render(React.createElement(ChatScreen));

    expect(getByTestId('chat-flash-list')).toBeTruthy();
    expect(getByText('Model switched: model-q4 → model-q8')).toBeTruthy();
    expect(queryByText('should-not-render-as-bubble')).toBeNull();
  });

  it('starts a new chat and clears the current thread from the screen', async () => {
    const { getByTestId, getByText, queryByText, rerender } = render(React.createElement(ChatScreen));

    expect(getByText('Saved user prompt')).toBeTruthy();
    await act(async () => { fireEvent.press(getByTestId('new-chat-button')); });
    rerender(React.createElement(ChatScreen));

    expect(mockStartNewChat).toHaveBeenCalledTimes(1);
    expect(getByText('chat.noMessages')).toBeTruthy();
    expect(queryByText('Saved user prompt')).toBeNull();
  });

  it('keeps document controls and empty-chat copy below the floating header with one measured inset', () => {
    const scrollInsets = require('../../src/hooks/useTabBarContentInset');
    const insetSpy = jest.spyOn(scrollInsets, 'useFloatingScrollInsets').mockReturnValue({
      paddingTop: 180,
      paddingBottom: 0,
    });

    try {
      useChatStore.setState({
        threads: {},
        activeThreadId: null,
      });

      const { getByTestId } = render(React.createElement(ChatScreen));

      expect(StyleSheet.flatten(getByTestId('chat-document-controls-region').props.style)).toMatchObject({
        paddingTop: 180,
      });
      expect(StyleSheet.flatten(getByTestId('chat-empty-state').props.style)?.paddingTop).toBeUndefined();
    } finally {
      insetSpy.mockRestore();
    }
  });

  it('reserves the floating header once above document controls and the existing transcript', () => {
    const scrollInsets = jest.requireActual('../../src/hooks/useTabBarContentInset');
    const insetSpy = jest.spyOn(scrollInsets, 'useFloatingScrollInsets').mockReturnValue({ paddingTop: 180, paddingBottom: 0 });
    try {
      const view = render(React.createElement(ChatScreen));
      expect(StyleSheet.flatten(view.getByTestId('chat-document-controls-region').props.style).paddingTop).toBe(180);
      expect(view.getByTestId('chat-flash-list').props.contentContainerStyle.paddingTop).toBe(4);
    } finally { insetSpy.mockRestore(); }
  });

  it('shows an alert instead of throwing when header new chat fails synchronously', () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      mockStartNewChat.mockImplementationOnce(() => {
        throw new Error('Stop the current response before starting a new chat.');
      });

      const { getByTestId, getByText } = render(React.createElement(ChatScreen));

      expect(getByText('Saved user prompt')).toBeTruthy();

      fireEvent.press(getByTestId('new-chat-button'));

      expect(alertSpy).toHaveBeenCalledWith(
        'conversations.startNewChatErrorTitle',
        'common.errors.engineBusy',
      );
      expect(getByText('Saved user prompt')).toBeTruthy();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('hides regenerate control when the engine is not ready', () => {
    mockEngineState = {
      activeModelId: null,
      status: 'idle',
    };

    const { queryByTestId, getByText } = render(React.createElement(ChatScreen));

    expect(getByText('chat.threadModelUnavailableTitle')).toBeTruthy();
    expect(queryByTestId('regenerate-message-message-1')).toBeNull();
  });

  it.each(['idle', 'initializing'])('keeps the chat visible while speech temporarily detaches its model (%s)', status => {
    mockEngineState = { activeModelId: null, status, auxiliaryOperation: true };
    useChatStore.setState({ threads: {}, activeThreadId: null });
    updateSettings({ activeModelId: 'author/model-q4' });
    const view = render(React.createElement(ChatScreen));
    expect(view.queryByText('chat.loadModelWarning')).toBeNull();
    expect(view.queryByTestId('model-warmup-banner-container')).toBeNull();
    expect(view.getByText('chat.noMessages')).toBeTruthy();
    expect(lastChatInputBarProps.disabled).toBe(true);
    mockEngineState = { activeModelId: null, status: 'idle', auxiliaryOperation: false, auxiliaryRestoreError: 'restore_failed' };
    view.rerender(React.createElement(ChatScreen));
    expect(view.getByText('chat.loadModelWarning')).toBeTruthy();
  });

  it('retains a new chat document through failed autotune restoration and manual reload', async () => {
    const modelId = 'author/model-q4';
    registry.saveModels([createVisionModel({ name: 'Downloaded Q4' })]);
    useChatStore.setState({ threads: {}, activeThreadId: null });
    updateSettings({ activeModelId: modelId });
    mockEngineState = { activeModelId: modelId, status: 'ready' };
    const view = render(React.createElement(ChatScreen));
    const attachments = mockUseChatDocumentAttachments.mock.results[0].value;
    const ownerKey = mockUseChatDocumentAttachments.mock.calls[0][0].ownerKey;
    const drafts = [{ id: 'doc-1', displayName: 'Schedule.txt', copyStatus: 'copied' }];
    mockUseChatDocumentAttachments.mockReturnValue({ ...attachments, drafts });
    act(() => lastChatInputBarProps.onDraftChange('Find the date'));
    mockEngineState = { activeModelId: 'author/temporary', status: 'ready', autotuneOwnerModelId: modelId };
    view.rerender(React.createElement(ChatScreen));
    expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({
      ownerKey, enabled: false, preserveDraftsWhileDisabled: true,
    }));
    mockEngineState = { activeModelId: null, status: 'idle' };
    view.rerender(React.createElement(ChatScreen));
    expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({
      ownerKey, enabled: false, preserveDraftsWhileDisabled: true,
    }));
    expect(lastChatHeaderProps.modelLabel).toBe('Downloaded Q4');
    mockEngineState = { activeModelId: null, status: 'error' };
    act(() => { updateSettings({ activeModelId: null }); });
    view.rerender(React.createElement(ChatScreen));
    expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({
      ownerKey, enabled: false, preserveDraftsWhileDisabled: true,
    }));
    const blocked = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => blocked.promise);
    fireEvent.press(view.getByText('chat.loadThreadModel'));
    mockEngineState = { activeModelId: modelId, status: 'initializing' };
    view.rerender(React.createElement(ChatScreen));
    expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({ ownerKey }));
    mockEngineState = { activeModelId: null, status: 'idle', blockedLoadModelId: modelId };
    await act(async () => { blocked.reject(Object.assign(new Error('Memory warning'), { code: 'model_memory_warning' })); });
    view.rerender(React.createElement(ChatScreen));
    expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({
      ownerKey, enabled: false, preserveDraftsWhileDisabled: true,
    }));
    await act(async () => { fireEvent.press(view.getByText('chat.loadThreadModel')); });
    expect(mockLoadModel).toHaveBeenCalledTimes(2);
    expect(mockLoadModel).toHaveBeenCalledWith(modelId, { preferLastWorkingProfile: true });
    expect(mockRouterNavigate).not.toHaveBeenCalled();
    view.rerender(React.createElement(ChatScreen));
    expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({ ownerKey, enabled: true }));
    expect(lastChatInputBarProps.documentAttachmentDrafts).toEqual(drafts);
    expect(lastChatInputBarProps.draft).toBe('Find the date');
    mockEngineState = { activeModelId: null, status: 'idle' };
    view.rerender(React.createElement(ChatScreen));
    expect(mockUseChatDocumentAttachments).toHaveBeenLastCalledWith(expect.objectContaining({
      ownerKey: expect.not.stringContaining(modelId), preserveDraftsWhileDisabled: false,
    }));
  });

  it('keeps the original chat and disables switching while a candidate is being tuned', () => {
    registry.saveModels([createVisionModel({ name: 'Downloaded Q4' })]);
    mockEngineState = { activeModelId: 'author/temporary', status: 'ready', autotuneOwnerModelId: 'author/model-q4' };
    useChatStore.setState({ threads: {}, activeThreadId: null });
    updateSettings({ activeModelId: 'author/temporary' });
    const view = render(React.createElement(ChatScreen));
    expect(view.queryByText('chat.loadModelWarning')).toBeNull();
    expect(lastChatInputBarProps.disabled).toBe(true);
    expect(lastChatInputBarProps.disabledPlaceholder).toBe('chat.inputTuning');
    expect(lastChatHeaderProps.canOpenModelSelector).toBe(false);
    expect(lastChatHeaderProps.modelLabel).toBe('Downloaded Q4');
    mockEngineState = { activeModelId: 'author/model-q4', status: 'ready' };
    act(() => { updateSettings({ activeModelId: 'author/model-q4' }); });
    view.rerender(React.createElement(ChatScreen));
    expect(lastChatInputBarProps.disabled).toBe(false);
  });

  it('does not invite a manual reload in the middle of document retrieval', () => {
    mockEngineState = { activeModelId: null, status: 'idle', auxiliaryOperation: true };
    const view = render(React.createElement(ChatScreen));
    expect(view.queryByText('chat.threadModelUnavailableTitle')).toBeNull();
    expect(view.queryByText('chat.threadModelRequiredTitle')).toBeNull();
    expect(lastChatInputBarProps.disabled).toBe(true);
    expect(view.queryByTestId('regenerate-message-message-1')).toBeNull();
  });

  it('replaces the empty-state prompt with a recovery card when no model is loaded for a new chat', () => {
    mockEngineState = {
      activeModelId: null,
      status: 'idle',
    };
    updateSettings({ activeModelId: null });
    useChatStore.setState({
      threads: {},
      activeThreadId: null,
    });

    const { getByText, queryByText } = render(React.createElement(ChatScreen));

    expect(getByText('chat.loadModelWarning')).toBeTruthy();
    expect(getByText('chat.loadModelDescription')).toBeTruthy();
    expect(queryByText('chat.noMessages')).toBeNull();
    expect(queryByText('chat.emptyNewThread')).toBeNull();
    expect(queryByText('chat.emptyExistingThread')).toBeNull();
    expect(lastChatInputBarProps.disabled).toBe(true);
    expect(lastChatInputBarProps.imageAttachmentsDisabledReason).toBe('chat.visionReadiness.noModel');
  });

  it.each([false, true])('keeps the typing hint for a ready model in an existing=%s empty chat', (existing) => {
    if (existing) {
      useChatStore.setState({
        threads: {
          'thread-1': { ...useChatStore.getState().threads['thread-1'], messages: [] },
        },
        activeThreadId: 'thread-1',
      });
    } else {
      useChatStore.setState({ threads: {}, activeThreadId: null });
    }
    const { getByText, queryByText } = render(React.createElement(ChatScreen));
    expect(getByText(existing ? 'chat.emptyExistingThread' : 'chat.emptyNewThread')).toBeTruthy();
    expect(queryByText('chat.loadModelDescription')).toBeNull();
    expect(lastChatInputBarProps.disabled).toBe(false);
  });

  it('shows inline warmup progress in the empty chat recovery card', () => {
    mockEngineState = {
      activeModelId: 'author/model-q4',
      loadProgress: 0.42,
      status: 'initializing',
    };
    useChatStore.setState({
      threads: {},
      activeThreadId: null,
    });

    const { getByTestId, getByText, queryByTestId, queryByText } = render(React.createElement(ChatScreen));

    expect(getByText('chat.warmingUp')).toBeTruthy();
    expect(queryByText('chat.emptyNewThread')).toBeNull();
    expect(queryByText('chat.emptyExistingThread')).toBeNull();
    expect(getByText('42%')).toBeTruthy();
    expect(getByTestId('chat-recovery-warmup-progress-fill').props.style).toMatchObject({
      width: '42%',
      backgroundColor: '#1f7aff',
    });
    expect(queryByTestId('model-warmup-progress-fill')).toBeNull();
  });

  it('shows stop control while a response is generating', () => {
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          messages: [
            ...useChatStore.getState().threads['thread-1'].messages,
            {
              id: 'message-3',
              role: 'assistant',
              content: 'Streaming reply',
              createdAt: 3,
              state: 'streaming',
            },
          ],
          status: 'generating',
        },
      },
      activeThreadId: 'thread-1',
    });

    const { getByTestId, queryByText } = render(React.createElement(ChatScreen));

    expect(queryByText('chat.statusGenerating')).toBeNull();
    fireEvent.press(getByTestId('stop-button'));
    expect(mockStop).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['', '', 'chat.inputAnalyzingVideo'],
    ['Red and blue', '', 'chat.inputAnswering'],
    ['', 'I can see', 'chat.inputAnswering'],
  ])('signals video processing until the first output (%s / %s)', (content, thoughtContent, expected) => {
    setVideoOnlyRegenerateThread();
    const thread = useChatStore.getState().threads['thread-1'];
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...thread,
          status: 'generating',
          messages: [thread.messages[0], { ...thread.messages[1], content, thoughtContent, state: 'streaming' }],
        },
      },
      activeThreadId: 'thread-1',
    });
    const view = render(React.createElement(ChatScreen));
    expect(lastChatInputBarProps.disabledPlaceholder).toBe(expected);
    fireEvent.press(view.getByTestId('stop-button'));
    expect(mockStop).toHaveBeenCalledTimes(1);
  });

  it('keeps the composer disabled while a stopped native completion is settling', () => {
    mockIsStoppingGeneration = true;

    render(React.createElement(ChatScreen));

    expect(lastChatInputBarProps).toEqual(expect.objectContaining({
      disabled: true,
      isSending: false,
    }));
    expect(lastChatHeaderProps).toEqual(expect.objectContaining({
      canStartNewChat: false,
      canOpenPresetSelector: false,
      canOpenModelSelector: false,
      canOpenModelControls: false,
    }));
  });

  it('keeps header actions visible but disabled while a response is generating', async () => {
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          messages: [
            ...useChatStore.getState().threads['thread-1'].messages,
            {
              id: 'message-3',
              role: 'assistant',
              content: 'Streaming reply',
              createdAt: 3,
              state: 'streaming',
            },
          ],
          status: 'generating',
        },
      },
      activeThreadId: 'thread-1',
    });

    const { getByTestId, queryByTestId } = render(React.createElement(ChatScreen));

    expect(getByTestId('new-chat-button')).toBeTruthy();
    expect(getByTestId('model-controls-button')).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByTestId('new-chat-button'));
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    expect(mockStartNewChat).not.toHaveBeenCalled();
    expect(queryByTestId('model-parameters-sheet')).toBeNull();
  });

  it('does not stop generation when the screen unmounts', () => {
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          status: 'generating',
        },
      },
      activeThreadId: 'thread-1',
    });

    const { unmount } = render(React.createElement(ChatScreen));
    unmount();

    expect(mockStop).not.toHaveBeenCalled();
  });

  it('shows a low-memory warning banner when hardware inputs require it', () => {
    mockHardwareBannerInputs = {
      showLowMemoryWarning: true,
      showThermalWarning: false,
      thermalState: 'nominal',
    };

    const { getByText } = render(React.createElement(ChatScreen));

    expect(getByText('chat.memoryPressureTitle')).toBeTruthy();
    expect(getByText('chat.memoryPressureDescription')).toBeTruthy();
  });

  it('offers a model recovery action from the disabled banner', () => {
    mockEngineState = {
      activeModelId: null,
      status: 'idle',
    };

    const { getByText } = render(React.createElement(ChatScreen));

    fireEvent.press(getByText('chat.downloadModel'));
    expect(mockRouterNavigate).toHaveBeenCalledWith({
      pathname: '/(tabs)/models',
      params: { initialTab: 'all', pickerRequest: expect.any(String) },
    });
  });

  it.each(['new', 'restore-blocked', 'restored'])('chooses and loads a downloaded model inside a %s chat', async (chatState) => {
    const blockedId = chatState === 'restore-blocked' ? 'downloaded-model' : undefined;
    if (chatState !== 'restored') {
      updateSettings({ activeModelId: blockedId ?? null });
      useChatStore.setState({ threads: {}, activeThreadId: null });
    }
    mockEngineState = {
      activeModelId: null,
      status: 'idle',
      blockedLoadModelId: blockedId,
    };
    registry.saveModels([
      {
        id: 'downloaded-model',
        name: 'Downloaded model',
        author: 'Test',
        size: 1024,
        localPath: 'downloaded-model.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const { getByText, getByTestId, queryByTestId } = render(React.createElement(ChatScreen));
    const beforeThread = useChatStore.getState().activeThreadId;
    expect(getByText(chatState !== 'restored'
      ? 'chat.chooseDownloadedDescription'
      : 'chat.threadModelUnavailableDescription')).toBeTruthy();
    await act(async () => { fireEvent.press(getByText('chat.loadModel')); });
    expect(getByTestId('chat-model-selector-sheet')).toBeTruthy();
    expect(mockRouterNavigate).not.toHaveBeenCalled();
    expect(mockLoadModel).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(getByTestId('model-option-downloaded-model')); });
    expect(mockLoadModel).toHaveBeenCalledTimes(1);
    expect(mockLoadModel).toHaveBeenCalledWith('downloaded-model', undefined);
    expect(queryByTestId('chat-model-selector-sheet')).toBeNull();
    expect(useChatStore.getState().activeThreadId).toBe(beforeThread);
    if (chatState === 'restored') {
      expect(useChatStore.getState().getActiveThread()?.activeModelId).toBe('downloaded-model');
    }
  });

  it('shows an overheating warning banner when thermal state is elevated', () => {
    mockHardwareBannerInputs = {
      showLowMemoryWarning: false,
      showThermalWarning: true,
      thermalState: 'critical',
    };

    const { getByText } = render(React.createElement(ChatScreen));

    expect(getByText('chat.thermalTitle')).toBeTruthy();
    expect(getByText('chat.thermalDescriptionCritical')).toBeTruthy();
  });

  it('updates hardware warning banners when the service publishes a new status', () => {
    const { queryByText, getByText } = render(React.createElement(ChatScreen));

    expect(queryByText('Device is running hot')).toBeNull();

    mockHardwareBannerInputs = {
      showLowMemoryWarning: false,
      showThermalWarning: true,
      thermalState: 'critical',
    };

    act(() => {
      hardwareStatusListener?.({
        isLowMemory: false,
        isConnected: true,
        networkType: 'wifi',
        thermalState: 'critical',
      });
    });

    expect(getByText('chat.thermalTitle')).toBeTruthy();
  });

  it('shows summary unavailable notice when older messages are truncated from prompt context', () => {
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          messages: Array.from({ length: 26 }, (_, index) => ({
            id: `message-${index + 1}`,
            role: index % 2 === 0 ? 'user' : 'assistant',
            content: `Message ${index + 1}`,
            createdAt: index + 1,
            state: 'complete',
          })),
        },
      },
      activeThreadId: 'thread-1',
    });

    const { getByText, queryByText } = render(React.createElement(ChatScreen));

    expect(getByText('chat.summaryUnavailableTitle')).toBeTruthy();
    expect(queryByText('chat.summarizeChat')).toBeNull();
    expect(mockCreateSummaryPlaceholder).not.toHaveBeenCalled();
  });

  it('does not render legacy summary placeholder metadata as a generated summary', () => {
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          summary: {
            content: 'Summary generation is not available yet.',
            createdAt: 10,
            sourceMessageIds: ['message-1'],
            isPlaceholder: true,
          },
        },
      },
      activeThreadId: 'thread-1',
    });

    const { queryByText } = render(React.createElement(ChatScreen));

    expect(queryByText('chat.summarySavedTitle')).toBeNull();
    expect(queryByText('Summary generation is not available yet.')).toBeNull();
  });

  it('opens preset selection from the header and updates the active thread preset', () => {
    const { getByTestId, getByText, rerender } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('preset-button'));
    fireEvent.press(getByTestId('preset-option-preset-2'));
    rerender(React.createElement(ChatScreen));

    expect(getByText('Research Analyst')).toBeTruthy();
    expect(useChatStore.getState().getActiveThread()?.presetSnapshot).toEqual(
      expect.objectContaining({
        id: 'preset-2',
        name: 'Research Analyst',
        systemPrompt: 'Organize findings clearly.',
      }),
    );
  });

  it('rejects preset switching and preset navigation while deferred document preparation is active', async () => {
    const documentDraft: ChatDocumentAttachmentDraft = {
      id: 'preset-switch-document',
      pickerUri: 'content://documents/preset-switch.txt',
      localUri: 'test-dir/chat-attachments/preset-switch.txt',
      pathCategory: 'chat_attachment',
      fileName: 'preset-switch.txt',
      displayName: 'Preset Switch.txt',
      mimeType: 'text/plain',
      sizeBytes: 128,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };
    const deferredAppend = createDeferred<void>();
    mockUseChatDocumentAttachments.mockImplementation(() => ({
      drafts: [documentDraft],
      isPicking: false,
      remainingSlots: 3,
      attachDocuments: mockAttachDocuments,
      removeDraft: mockRemoveDocumentAttachmentDraft,
      clearDrafts: mockClearDocumentDrafts,
      clearFailedDrafts: mockClearFailedDocumentDrafts,
      consumeDraftsForSend: mockConsumeDocumentDrafts,
      restoreDraftsForRetry: mockRestoreDocumentDrafts,
      discardDrafts: mockDiscardDocumentDrafts,
    }));
    mockConsumeDocumentDrafts.mockReturnValueOnce([documentDraft]);
    mockAppendUserMessage.mockReturnValueOnce(deferredAppend.promise);
    const { getByTestId, rerender } = render(React.createElement(ChatScreen));
    fireEvent.press(getByTestId('preset-button'));
    expect(getByTestId('preset-selector')).toBeTruthy();

    let appendPromise!: Promise<void>;
    await act(async () => {
      appendPromise = lastChatInputBarProps.onSendMessage('Use this document');
      await Promise.resolve();
      mockIsPreparingDocuments = true;
      rerender(React.createElement(ChatScreen));
    });

    expect(lastPresetSelectorProps.canSelect).toBe(false);
    act(() => {
      lastPresetSelectorProps.onSelectPreset('preset-2');
      lastPresetSelectorProps.onManagePresets();
    });
    expect(useChatStore.getState().getActiveThread()?.presetId).toBe('preset-1');
    expect(mockRouterPush).not.toHaveBeenCalledWith('/presets');

    await act(async () => {
      mockIsPreparingDocuments = false;
      deferredAppend.resolve();
      await appendPromise;
      rerender(React.createElement(ChatScreen));
    });
  });

  it('passes the current thread preset to the selector instead of the global preset', () => {
    updateSettings({ activePresetId: 'preset-2' });
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          presetId: 'preset-1',
          presetSnapshot: {
            id: 'preset-1',
            name: 'Helpful Assistant',
            systemPrompt: 'Be concise.',
          },
        },
      },
      activeThreadId: 'thread-1',
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('preset-button'));

    expect(lastPresetSelectorProps?.activePresetId).toBe('preset-1');
  });

  it('keeps an explicit default in the open chat when another template is selected for new chats', () => {
    updateSettings({ activePresetId: 'preset-2' });
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          presetId: null,
          presetSnapshot: { id: null, name: 'Default', systemPrompt: 'You are a helpful AI assistant.' },
        },
      },
      activeThreadId: 'thread-1',
    });
    const { getByTestId } = render(React.createElement(ChatScreen));
    fireEvent.press(getByTestId('preset-button'));
    expect(lastPresetSelectorProps?.activePresetId).toBeNull();
  });

  it('localizes the default preset label without changing the stored snapshot on reset', () => {
    reactI18nextMock.__setTranslationOverride('common.default', 'По умолчанию');
    const { getByTestId, getByText, rerender } = render(React.createElement(ChatScreen));

    fireEvent.press(getByTestId('preset-button'));
    fireEvent.press(getByTestId('preset-option-default'));
    rerender(React.createElement(ChatScreen));

    expect(getByText('По умолчанию')).toBeTruthy();
    expect(useChatStore.getState().getActiveThread()?.presetId).toBeNull();
    expect(useChatStore.getState().getActiveThread()?.presetSnapshot).toEqual(
      expect.objectContaining({
        id: null,
        name: 'Default',
        systemPrompt: 'You are a helpful AI assistant.',
      }),
    );
  });

  it('resets a single generation parameter from the model controls sheet', async () => {
    const { getByTestId, rerender } = render(React.createElement(ChatScreen));

    expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.topP).toBe(0.6);

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.press(getByTestId('reset-top-p-button'));
      await Promise.resolve();
    });
    rerender(React.createElement(ChatScreen));

    expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.topP).toBe(0.9);
  });

  it('updates the active thread reasoning effort from the model controls sheet', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Qwen3-4B-Instruct-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
        modelType: 'qwen3',
        tags: ['gguf', 'chat'],
      },
    ]);
    const { getByTestId, rerender } = render(React.createElement(ChatScreen));

    expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.reasoningEffort).toBe('auto');

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.press(getByTestId('set-medium-reasoning-effort-button'));
      await Promise.resolve();
    });
    rerender(React.createElement(ChatScreen));

    expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.reasoningEffort).toBe('medium');
  });

  it('alerts when autotune cannot restore the previously loaded model', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Qwen3-4B-Instruct-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
        modelType: 'qwen3',
        tags: ['gguf', 'chat'],
      },
    ]);
    mockRunBackendAutotune.mockResolvedValueOnce({
      createdAtMs: 1,
      modelId: 'author/model-q4',
      contextSize: 4096,
      kvCacheType: 'f16',
      candidates: [],
      restorationError: 'native reload crashed',
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await act(async () => {
      await lastModelParametersSheetProps?.onRunAutotune();
    });

    expect(mockRunBackendAutotune).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: 'author/model-q4', onProgress: expect.any(Function) }),
    );
    expect(alertSpy).toHaveBeenCalledWith(
      'chat.modelControls.backendBenchmarkRestoreWarningTitle',
      'chat.modelControls.backendBenchmarkRestoreWarningDescription',
    );
  });

  it('starts autotune foreground work before best-effort notification readiness', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Qwen3-4B-Instruct-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
        modelType: 'qwen3',
        tags: ['gguf', 'chat'],
      },
    ]);
    const { backgroundTaskService } = require('../../src/services/BackgroundTaskService');
    const { notificationService } = require('../../src/services/NotificationService');
    const startSpy = jest
      .spyOn(backgroundTaskService, 'startBackgroundInference')
      .mockResolvedValueOnce({
        status: 'started',
        serviceRunning: true,
        degraded: false,
        required: false,
        requirementSatisfied: true,
      });
    const readinessSpy = jest
      .spyOn(notificationService, 'areUserNotificationsEnabled')
      .mockRejectedValueOnce(new Error('notification initialization failed'));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const { getByTestId } = render(React.createElement(ChatScreen));
      await act(async () => {
        fireEvent.press(getByTestId('model-controls-button'));
        await Promise.resolve();
      });

      await act(async () => {
        await lastModelParametersSheetProps?.onRunAutotune();
      });

      expect(startSpy).toHaveBeenCalledTimes(1);
      expect(readinessSpy).toHaveBeenCalledTimes(1);
      expect(startSpy.mock.invocationCallOrder[0]).toBeLessThan(readinessSpy.mock.invocationCallOrder[0]);
      expect(mockRunBackendAutotune).toHaveBeenCalledTimes(1);
    } finally {
      startSpy.mockRestore();
      readinessSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('keeps reasoning disabled for models without reasoning support', async () => {
    updateSettings({
      modelParamsByModelId: {
        'author/model-q4': {
          temperature: 0.7,
          topP: 0.6,
          maxTokens: 1024,
          reasoningEffort: 'high',
        },
      },
    });
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          paramsSnapshot: {
            ...useChatStore.getState().threads['thread-1'].paramsSnapshot,
            reasoningEffort: 'high',
          },
        },
      },
      activeThreadId: 'thread-1',
    });
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'gemma-2-2b-it-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
        modelType: 'gemma2',
        tags: ['gguf', 'chat'],
      },
    ]);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.supportsReasoning).toBe(false);
      expect(lastModelParametersSheetProps?.params.reasoningEffort).toBe('auto');
      // Opening the sheet should not mutate persisted/thread params.
      expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.reasoningEffort).toBe('high');
    });

    await act(async () => {
      lastModelParametersSheetProps?.onChangeParams({ reasoningEffort: 'high' });
      await Promise.resolve();
    });

    expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.reasoningEffort).toBe('auto');
  });

  it('keeps auto reasoning effort enabled for reasoning-first models', async () => {
    updateSettings({
      activeModelId: 'author/model-r1',
      modelParamsByModelId: {
        'author/model-r1': {
          temperature: 0.7,
          topP: 0.6,
          maxTokens: 1024,
          reasoningEffort: 'auto',
        },
      },
    });
    useChatStore.setState({
      threads: {
        'thread-1': {
          ...useChatStore.getState().threads['thread-1'],
          modelId: 'author/model-r1',
          paramsSnapshot: {
            ...useChatStore.getState().threads['thread-1'].paramsSnapshot,
            reasoningEffort: 'auto',
          },
        },
      },
      activeThreadId: 'thread-1',
    });
    mockEngineState.activeModelId = 'author/model-r1';
    registry.saveModels([
      {
        id: 'author/model-r1',
        name: 'DeepSeek-R1-Distill-Qwen-7B-GGUF',
        author: 'Test',
        size: 512 * 1024 * 1024,
        localPath: 'author-model-r1.gguf',
        lifecycleStatus: 'downloaded',
        modelType: 'deepseek-r1',
        baseModels: ['deepseek-ai/DeepSeek-R1'],
        tags: ['gguf', 'reasoning'],
        thinkingCapability: {
          detectedAt: Date.now(),
          supportsThinking: true,
          canDisableThinking: false,
        },
      },
    ]);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.requiresReasoning).toBe(true);
      expect(lastModelParametersSheetProps?.params.reasoningEffort).toBe('auto');
      // Opening the sheet should not mutate persisted/thread params.
      expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.reasoningEffort).toBe('auto');
    });

    await act(async () => {
      lastModelParametersSheetProps?.onChangeParams({ reasoningEffort: 'low' });
      await Promise.resolve();
    });

    expect(useChatStore.getState().getActiveThread()?.paramsSnapshot.reasoningEffort).toBe('low');
  });

  it('keeps the reset context window draft instead of restoring the saved override', async () => {
    updateSettings({
      modelLoadParamsByModelId: {
        'author/model-q4': {
          contextSize: 8192,
          gpuLayers: null,
        },
      },
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });
    expect(lastModelParametersSheetProps?.loadParamsDraft.contextSize).toBe(8192);

    await act(async () => {
      fireEvent.press(getByTestId('reset-all-button'));
      await Promise.resolve();
    });

    expect(lastModelParametersSheetProps?.loadParamsDraft.contextSize).toBe(4096);
    expect(getByTestId('context-size-value').props.children).toBe('4096');
  });

  it('keeps apply visible when an old saved context override is clamped by the current ceiling', async () => {
    updateSettings({
      modelLoadParamsByModelId: {
        'author/model-q4': {
          contextSize: 32768,
          gpuLayers: null,
        },
      },
    });
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        maxContextTokens: 8192,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.loadParamsDraft.contextSize).toBe(8192);
      expect(lastModelParametersSheetProps?.showApplyReload).toBe(true);
    });
  });

  it('keeps the saved load profile intact when the active model is running in safe mode', async () => {
    updateSettings({
      modelLoadParamsByModelId: {
        'author/model-q4': {
          contextSize: 8192,
          gpuLayers: 12,
        },
      },
    });
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        maxContextTokens: 8192,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    mockSafeModeLoadLimits = {
      maxContextTokens: 4096,
      requestedGpuLayers: 12,
      loadedGpuLayers: 4,
    };
    mockLoadedContextSize = 4096;
    mockLoadedGpuLayers = 4;

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.contextWindowCeiling).toBe(8192);
      expect(lastModelParametersSheetProps?.loadParamsDraft).toEqual(
        expect.objectContaining({
          contextSize: 8192,
          gpuLayers: 12,
        }),
      );
      expect(lastModelParametersSheetProps?.loadedContextSize).toBe(4096);
      expect(lastModelParametersSheetProps?.loadedGpuLayers).toBe(4);
      expect(lastModelParametersSheetProps?.isSafeModeActive).toBe(true);
      expect(lastModelParametersSheetProps?.showApplyReload).toBe(false);
    });

    await act(async () => {
      await lastModelParametersSheetProps.onApplyReload();
    });

    expect(getSettings().modelLoadParamsByModelId['author/model-q4']).toEqual({
      contextSize: 8192,
      gpuLayers: 12,
      kvCacheType: 'auto',
    });
  });

  it('passes runtime backend diagnostics separately from the saved load profile', async () => {
    updateSettings({
      modelLoadParamsByModelId: {
        'author/model-q4': {
          contextSize: 4096,
          gpuLayers: 12,
        },
      },
    });
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        maxContextTokens: 8192,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    mockLoadedContextSize = 4096;
    mockLoadedGpuLayers = 0;
    mockEngineState = {
      activeModelId: 'author/model-q4',
      status: 'ready',
      diagnostics: {
        backendMode: 'cpu',
        backendDevices: [],
        reasonNoGPU: 'OpenCL backend unavailable',
        requestedGpuLayers: 12,
        loadedGpuLayers: 0,
        actualGpuAccelerated: false,
      },
    };

    const { getByTestId, rerender } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.loadParamsDraft).toEqual(expect.objectContaining({
        contextSize: 4096,
        gpuLayers: 12,
      }));
      expect(lastModelParametersSheetProps?.loadedGpuLayers).toBe(0);
      expect(lastModelParametersSheetProps?.engineDiagnostics).toEqual(expect.objectContaining({
        backendMode: 'cpu',
        requestedGpuLayers: 12,
        loadedGpuLayers: 0,
        actualGpuAccelerated: false,
        reasonNoGPU: 'OpenCL backend unavailable',
      }));
    });
  });

  it('resets the GPU ceiling when reopening model controls for a different model before recommendations resolve', async () => {
    const highModelRecommendation = createDeferred<{ recommendedGpuLayers: number; gpuLayersCeiling: number }>();

    mockGetRecommendedLoadProfile.mockImplementation((modelId: string | null) => {
      if (modelId === 'author/model-q4') {
        return Promise.resolve({
          recommendedGpuLayers: 4,
          gpuLayersCeiling: 4,
        });
      }

      if (modelId === 'author/model-q8') {
        return highModelRecommendation.promise;
      }

      return Promise.resolve({
        recommendedGpuLayers: 0,
        gpuLayersCeiling: UNKNOWN_MODEL_GPU_LAYERS_CEILING,
      });
    });

    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        maxContextTokens: 8192,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
      {
        id: 'author/model-q8',
        name: 'Q8 model',
        author: 'Test',
        size: 768 * 1024 * 1024,
        maxContextTokens: 8192,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q8.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const { getByTestId, rerender } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.modelId).toBe('author/model-q4');
      expect(lastModelParametersSheetProps?.gpuLayersCeiling).toBe(4);
    });

    await act(async () => {
      lastModelParametersSheetProps.onClose();
      await Promise.resolve();
    });

    await act(async () => {
      useChatStore.setState({
        threads: {
          'thread-1': {
            ...useChatStore.getState().threads['thread-1'],
            modelId: 'author/model-q8',
          },
        },
        activeThreadId: 'thread-1',
      });
      await Promise.resolve();
    });

    rerender(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.modelId).toBe('author/model-q8');
      expect(lastModelParametersSheetProps?.gpuLayersCeiling).toBe(UNKNOWN_MODEL_GPU_LAYERS_CEILING);
    });

    await act(async () => {
      lastModelParametersSheetProps.onChangeLoadParams({
        gpuLayers: 100,
      });
    });

    await act(async () => {
      await lastModelParametersSheetProps.onApplyReload();
    });

    expect(getSettings().modelLoadParamsByModelId['author/model-q8']).toEqual({
      contextSize: 4096,
      gpuLayers: 100,
      kvCacheType: 'auto',
    });
  });

  it('shows the cached stable GPU ceiling before async recommendations resolve', async () => {
    mockGetRecommendedLoadProfile.mockImplementation(() => new Promise(() => {}));

    const modelSizeBytes = 512 * 1024 * 1024;
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: modelSizeBytes,
        sha256: VERIFIED_LOCAL_SHA256,
        downloadIntegrity: {
          kind: 'sha256',
          sizeBytes: modelSizeBytes,
          checkedAt: 1,
          sha256: VERIFIED_LOCAL_SHA256,
        },
        metadataTrust: 'verified_local',
        gguf: {
          totalBytes: modelSizeBytes,
          architecture: 'llama',
          nLayers: 28,
        },
        hasVerifiedContextWindow: true,
        maxContextTokens: 8192,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
        capabilitySnapshot: buildModelCapabilitySnapshot({
          size: modelSizeBytes,
          metadataTrust: 'verified_local',
          gguf: {
            totalBytes: modelSizeBytes,
            architecture: 'llama',
            nLayers: 28,
          },
          hasVerifiedContextWindow: true,
          maxContextTokens: 8192,
          lastModifiedAt: undefined,
          sha256: VERIFIED_LOCAL_SHA256,
        }),
      },
    ]);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.gpuLayersCeiling).toBe(28);
    });
  });

  it('does not persist a gpuLayers=0 override when apply runs before recommendations resolve', async () => {
    mockGetRecommendedGpuLayers.mockReturnValueOnce(new Promise<number>(() => {}));

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await act(async () => {
      lastModelParametersSheetProps.onChangeLoadParams({
        contextSize: 8192,
      });
    });

    await act(async () => {
      await lastModelParametersSheetProps.onApplyReload();
    });

    expect(getSettings().modelLoadParamsByModelId['author/model-q4']).toEqual({
      contextSize: 8192,
      gpuLayers: null,
      kvCacheType: 'auto',
    });
  });

  it('shows warmup progress while the active model reloads after applying load settings', async () => {
    const reloadDeferred = createDeferred<void>();
    mockLoadModel.mockImplementationOnce(() => reloadDeferred.promise);

    const { getByTestId, getByText, rerender } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.modelId).toBe('author/model-q4');
    });

    await act(async () => {
      lastModelParametersSheetProps.onChangeLoadParams({
        contextSize: 8192,
      });
    });

    let applyPromise: Promise<void> | undefined;
    await act(async () => {
      applyPromise = lastModelParametersSheetProps.onApplyReload();
      await Promise.resolve();
    });

    expect(mockLoadModel).toHaveBeenCalledWith('author/model-q4', {
      forceReload: true,
      loadParamsMode: 'replace',
      loadParamsOverride: expect.objectContaining({
        contextSize: 8192,
        gpuLayers: null,
        kvCacheType: 'auto',
      }),
    });

    mockEngineState = {
      ...mockEngineState,
      activeModelId: 'author/model-q4',
      loadProgress: 0.42,
      status: 'initializing',
    };
    rerender(React.createElement(ChatScreen));

    expect(getByText('chat.warmingUp 42%')).toBeTruthy();
    expect(getByTestId('model-warmup-progress-fill').props.style).toMatchObject({
      width: '42%',
      backgroundColor: '#1f7aff',
    });

    await act(async () => {
      reloadDeferred.resolve();
      await applyPromise;
    });
  });

  it('applies the per-model MTP preference transactionally through reload', async () => {
    const draftArtifactId = 'mtp-draft-q4';
    registry.saveModels([{
      id: 'author/model-q4',
      name: 'Q4 model',
      author: 'Test',
      size: 512 * 1024 * 1024,
      maxContextTokens: 8192,
      hasVerifiedContextWindow: true,
      localPath: 'author-model-q4.gguf',
      lifecycleStatus: 'downloaded',
      artifacts: [{
        id: draftArtifactId,
        kind: 'speculative_draft',
        requiredFor: ['text'],
        remoteFileName: 'MTP/gemma-MTP-Q8_0.gguf',
        downloadUrl: 'https://example.com/MTP/gemma-MTP-Q8_0.gguf',
        sizeBytes: 1024,
        localPath: 'gemma-MTP-Q8_0.gguf',
        installState: 'installed',
      }],
      speculativeDecoding: {
        type: 'mtp',
        mode: 'draft_model',
        enabled: true,
        maxDraftTokens: 3,
        draftArtifactId,
      },
    } as any]);
    mockLoadModel
      .mockRejectedValueOnce(new Error('reload failed'))
      .mockResolvedValueOnce(undefined);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(lastModelParametersSheetProps?.mtpSupported).toBe(true);
      expect(lastModelParametersSheetProps?.mtpEnabled).toBe(true);
    });

    await act(async () => {
      lastModelParametersSheetProps.onChangeMtpEnabled(false);
    });
    expect(lastModelParametersSheetProps?.mtpHasPendingChange).toBe(true);

    await act(async () => {
      await lastModelParametersSheetProps.onApplyReload();
    });

    expect(mockLoadModel).toHaveBeenNthCalledWith(1, 'author/model-q4', {
      forceReload: true,
      loadParamsMode: 'replace',
      loadParamsOverride: expect.objectContaining({ mtpEnabled: false }),
    });
    expect(getSettings().modelLoadParamsByModelId['author/model-q4']?.mtpEnabled).toBeUndefined();

    await act(async () => {
      await lastModelParametersSheetProps.onApplyReload();
    });

    expect(mockLoadModel).toHaveBeenNthCalledWith(2, 'author/model-q4', {
      forceReload: true,
      loadParamsMode: 'replace',
      loadParamsOverride: expect.objectContaining({ mtpEnabled: false }),
    });
    expect(getSettings().modelLoadParamsByModelId['author/model-q4']?.mtpEnabled).toBe(false);
  });

  it('defers saving active load profile changes until a blocked reload is retried successfully', async () => {
    const { AppError } = require('../../src/services/AppError');
    updateSettings({
      modelLoadParamsByModelId: {
        'author/model-q4': {
          contextSize: 4096,
          gpuLayers: 6,
          kvCacheType: 'q8_0',
        },
      },
    });
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        maxContextTokens: 8192,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    mockLoadModel
      .mockRejectedValueOnce(new AppError('model_load_blocked'))
      .mockResolvedValueOnce(undefined);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await act(async () => {
      lastModelParametersSheetProps.onChangeLoadParams({
        contextSize: 8192,
        kvCacheType: 'f16',
      });
    });

    await act(async () => {
      await lastModelParametersSheetProps.onApplyReload();
      await Promise.resolve();
    });

    expect(mockLoadModel).toHaveBeenNthCalledWith(1, 'author/model-q4', {
      forceReload: true,
      loadParamsMode: 'replace',
      loadParamsOverride: expect.objectContaining({
        contextSize: 8192,
        gpuLayers: 6,
        kvCacheType: 'f16',
      }),
    });
    expect(getSettings().modelLoadParamsByModelId['author/model-q4']).toEqual({
      contextSize: 4096,
      gpuLayers: 6,
      kvCacheType: 'q8_0',
    });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith('models.ramLikelyOom', expect.any(String), expect.any(Array));
    });

    const alertButtons = alertSpy.mock.calls.find((call) => call[0] === 'models.ramLikelyOom')?.[2] as Array<{ onPress?: () => void }>;
    expect(alertButtons).toBeTruthy();

    await act(async () => {
      alertButtons[1]?.onPress?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      expect(mockLoadModel).toHaveBeenCalledTimes(2);
    });
    expect(mockLoadModel).toHaveBeenNthCalledWith(
      2,
      'author/model-q4',
      expect.objectContaining({
        forceReload: true,
        allowUnsafeMemoryLoad: true,
        loadParamsOverride: expect.objectContaining({
          contextSize: 8192,
          gpuLayers: 6,
          kvCacheType: 'f16',
        }),
      }),
    );
    await waitFor(() => {
      expect(getSettings().modelLoadParamsByModelId['author/model-q4']).toEqual({
        contextSize: 8192,
        gpuLayers: 6,
        kvCacheType: 'f16',
        });
    });
  });

  it('keeps gpuLayers on auto when the field is reset before recommendations resolve', async () => {
    mockGetRecommendedGpuLayers.mockReturnValueOnce(new Promise<number>(() => {}));
    updateSettings({
      modelLoadParamsByModelId: {
        'author/model-q4': {
          contextSize: 4096,
          gpuLayers: 12,
        },
      },
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await act(async () => {
      lastModelParametersSheetProps.onResetLoadField('gpuLayers');
      lastModelParametersSheetProps.onChangeLoadParams({
        contextSize: 8192,
      });
    });

    await act(async () => {
      await lastModelParametersSheetProps.onApplyReload();
    });

    expect(getSettings().modelLoadParamsByModelId['author/model-q4']).toEqual({
      contextSize: 8192,
      gpuLayers: null,
      kvCacheType: 'auto',
    });
  });

  it('keeps gpuLayers on auto when reset all is applied before recommendations resolve', async () => {
    mockGetRecommendedGpuLayers.mockReturnValueOnce(new Promise<number>(() => {}));
    updateSettings({
      modelLoadParamsByModelId: {
        'author/model-q4': {
          contextSize: 4096,
          gpuLayers: 12,
        },
      },
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.press(getByTestId('reset-all-button'));
    });

    await act(async () => {
      await lastModelParametersSheetProps.onApplyReload();
    });

    expect(getSettings().modelLoadParamsByModelId['author/model-q4']).toBeUndefined();
  });

  it('passes a RAM-aware context window ceiling into the model controls sheet', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const { resolveContextWindowCeiling } = require('../../src/utils/contextWindow');
    const modelSizeBytes = 4 * 1024 * 1024 * 1024;

    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: modelSizeBytes,
        sha256: VERIFIED_LOCAL_SHA256,
        downloadIntegrity: {
          kind: 'sha256',
          sizeBytes: modelSizeBytes,
          checkedAt: 1,
          sha256: VERIFIED_LOCAL_SHA256,
        },
        metadataTrust: 'verified_local',
        gguf: {
          totalBytes: modelSizeBytes,
          architecture: 'llama',
          nLayers: 32,
          nHeadKv: 16,
          nEmbdHeadK: 128,
          nEmbdHeadV: 128,
        },
        maxContextTokens: 8192,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.contextWindowCeiling).toBe(resolveContextWindowCeiling({
        modelMaxContextTokens: 8192,
        totalMemoryBytes,
        input: {
          modelSizeBytes,
          verifiedFileSizeBytes: modelSizeBytes,
          metadataTrust: 'verified_local',
          ggufMetadata: {
            totalBytes: modelSizeBytes,
            architecture: 'llama',
            nLayers: 32,
            nHeadKv: 16,
            nEmbdHeadK: 128,
            nEmbdHeadV: 128,
          },
          runtimeParams: {
            gpuLayers: 0,
            cacheTypeK: 'f16',
            cacheTypeV: 'f16',
            useMmap: true,
          },
        },
      }));
    });
  });

  it('surfaces context window ceilings above 8192 when the model supports them', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        maxContextTokens: 32768,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastModelParametersSheetProps?.contextWindowCeiling).toBe(32768);
    });
  });

  it('refreshes stale model metadata before calculating the context window ceiling', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        maxContextTokens: 8192,
        hasVerifiedContextWindow: false,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    mockRefreshModelMetadata.mockResolvedValueOnce({
      id: 'author/model-q4',
      name: 'Q4 model',
      author: 'Test',
      size: 512 * 1024 * 1024,
      maxContextTokens: 32768,
      hasVerifiedContextWindow: true,
      localPath: 'author-model-q4.gguf',
      lifecycleStatus: 'downloaded',
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockRefreshModelMetadata).toHaveBeenCalledWith(expect.objectContaining({
        id: 'author/model-q4',
        maxContextTokens: 8192,
      }));
      expect(lastModelParametersSheetProps?.contextWindowCeiling).toBe(32768);
    });
  });

  it('refreshes unverified long-context metadata before calculating the context window ceiling', async () => {
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: 512 * 1024 * 1024,
        maxContextTokens: 32768,
        hasVerifiedContextWindow: false,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);
    mockRefreshModelMetadata.mockResolvedValueOnce({
      id: 'author/model-q4',
      name: 'Q4 model',
      author: 'Test',
      size: 512 * 1024 * 1024,
      maxContextTokens: 65536,
      hasVerifiedContextWindow: true,
      localPath: 'author-model-q4.gguf',
      lifecycleStatus: 'downloaded',
    });

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockRefreshModelMetadata).toHaveBeenCalledWith(expect.objectContaining({
        id: 'author/model-q4',
        maxContextTokens: 32768,
        hasVerifiedContextWindow: false,
      }));
      expect(lastModelParametersSheetProps?.contextWindowCeiling).toBe(65536);
    });
  });

  it('preserves unsaved load-parameter edits while async recommendations are still resolving', async () => {
    const recommendedGpuLayers = createDeferred<number>();
    const refreshedModel = {
      id: 'author/model-q4',
      name: 'Q4 model',
      author: 'Test',
      size: 512 * 1024 * 1024,
      maxContextTokens: 32768,
      localPath: 'author-model-q4.gguf',
      lifecycleStatus: 'downloaded',
    };
    const refreshedMetadata = createDeferred<typeof refreshedModel>();

    mockGetRecommendedGpuLayers.mockReturnValueOnce(recommendedGpuLayers.promise);
    mockRefreshModelMetadata.mockReturnValueOnce(refreshedMetadata.promise);
    registry.saveModels([
      {
        ...refreshedModel,
        maxContextTokens: 8192,
        hasVerifiedContextWindow: false,
      },
    ]);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    await act(async () => {
      lastModelParametersSheetProps.onChangeLoadParams({
        contextSize: 8192,
        gpuLayers: 12,
      });
    });

    await act(async () => {
      recommendedGpuLayers.resolve(20);
      refreshedMetadata.resolve(refreshedModel);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(lastModelParametersSheetProps?.loadParamsDraft.contextSize).toBe(8192);
    expect(lastModelParametersSheetProps?.loadParamsDraft.gpuLayers).toBe(12);
  });

  it('re-clamps a user draft when async RAM checks lower the context window ceiling', async () => {
    const totalMemoryBytes = 8 * 1024 * 1024 * 1024;
    const { resolveContextWindowCeiling } = require('../../src/utils/contextWindow');
    const modelSizeBytes = 4 * 1024 * 1024 * 1024;
    const totalMemory = createDeferred<number>();

    mockGetTotalMemory.mockReturnValueOnce(totalMemory.promise);
    registry.saveModels([
      {
        id: 'author/model-q4',
        name: 'Q4 model',
        author: 'Test',
        size: modelSizeBytes,
        sha256: VERIFIED_LOCAL_SHA256,
        downloadIntegrity: {
          kind: 'sha256',
          sizeBytes: modelSizeBytes,
          checkedAt: 1,
          sha256: VERIFIED_LOCAL_SHA256,
        },
        metadataTrust: 'verified_local',
        gguf: {
          totalBytes: modelSizeBytes,
          architecture: 'llama',
          nLayers: 32,
          nHeadKv: 16,
          nEmbdHeadK: 128,
          nEmbdHeadV: 128,
        },
        maxContextTokens: 32768,
        hasVerifiedContextWindow: true,
        localPath: 'author-model-q4.gguf',
        lifecycleStatus: 'downloaded',
      },
    ]);

    const { getByTestId } = render(React.createElement(ChatScreen));

    await act(async () => {
      fireEvent.press(getByTestId('model-controls-button'));
      await Promise.resolve();
    });

    expect(lastModelParametersSheetProps?.contextWindowCeiling).toBe(32768);

    await act(async () => {
      lastModelParametersSheetProps.onChangeLoadParams({
        contextSize: 8192,
      });
    });

    expect(lastModelParametersSheetProps?.loadParamsDraft.contextSize).toBe(8192);
    expect(getByTestId('context-size-value').props.children).toBe('8192');

    await act(async () => {
      totalMemory.resolve(totalMemoryBytes);
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      const loweredCeiling = resolveContextWindowCeiling({
        modelMaxContextTokens: 32768,
        totalMemoryBytes,
        input: {
          modelSizeBytes,
          verifiedFileSizeBytes: modelSizeBytes,
          metadataTrust: 'verified_local',
          ggufMetadata: {
            totalBytes: modelSizeBytes,
            architecture: 'llama',
            nLayers: 32,
            nHeadKv: 16,
            nEmbdHeadK: 128,
            nEmbdHeadV: 128,
          },
          runtimeParams: {
            gpuLayers: 0,
            cacheTypeK: 'f16',
            cacheTypeV: 'f16',
            useMmap: true,
          },
        },
      });

      expect(lastModelParametersSheetProps?.contextWindowCeiling).toBe(resolveContextWindowCeiling({
        modelMaxContextTokens: 32768,
        totalMemoryBytes,
        input: {
          modelSizeBytes,
          verifiedFileSizeBytes: modelSizeBytes,
          metadataTrust: 'verified_local',
          ggufMetadata: {
            totalBytes: modelSizeBytes,
            architecture: 'llama',
            nLayers: 32,
            nHeadKv: 16,
            nEmbdHeadK: 128,
            nEmbdHeadV: 128,
          },
          runtimeParams: {
            gpuLayers: 0,
            cacheTypeK: 'f16',
            cacheTypeV: 'f16',
            useMmap: true,
          },
        },
      }));
      expect(lastModelParametersSheetProps?.loadParamsDraft.contextSize).toBe(loweredCeiling);
      expect(getByTestId('context-size-value').props.children).toBe(String(loweredCeiling));
    });
  });

  it('shows the ordinary chat and bounded evidence without developer buttons in manual QA mode', () => {
    const qaGeneration = jest.requireActual('../../src/services/AndroidQaGenerationEvidence');
    const generationGate = jest.spyOn(qaGeneration, 'isAndroidQaGenerationEvidenceEnabled').mockReturnValue(true);
    const previous = process.env.EXPO_PUBLIC_ANDROID_QA_SHOW_CONTROLS;
    process.env.EXPO_PUBLIC_ANDROID_QA_SHOW_CONTROLS = '0';
    const view = render(React.createElement(ChatScreen));
    try {
      expect(view.queryByTestId('chat-qa-arm-before-first-output')).toBeNull();
      expect(view.queryByTestId('chat-qa-start-background-task')).toBeNull();
      expect(view.getAllByTestId('chat-qa-tts-playback-state').length).toBeGreaterThan(0);
      expect(lastChatInputBarProps).toBeTruthy();
    } finally {
      view.unmount();
      generationGate.mockRestore();
      if (previous === undefined) delete process.env.EXPO_PUBLIC_ANDROID_QA_SHOW_CONTROLS;
      else process.env.EXPO_PUBLIC_ANDROID_QA_SHOW_CONTROLS = previous;
    }
  });
});
