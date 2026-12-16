import React from 'react';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { Alert, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useChatModelSwitchGuard } from '../../src/hooks/useChatModelSwitchGuard';
import type { ModelMetadata } from '../../src/types/models';
import { StorageManagerScreen } from '../../src/ui/screens/StorageManagerScreen';
import {
  clearActiveCache,
  clearChatHistory,
  cleanupQuarantinedModelFiles,
  getAppStorageMetrics,
  offloadModel,
  resetAppSettings,
  subscribeStorageFileChanges,
} from '../../src/services/StorageManagerService';
import { AppError } from '../../src/services/AppError';

jest.mock('../../src/store/chatStore', () => ({
  useChatStore: { getState: () => ({ activeThreadId: null, newThreadRevision: 0 }) },
}));

const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockCanGoBack = true;

jest.mock('expo-router', () => ({
  useRouter: () => ({
    back: mockBack,
    replace: mockReplace,
    canGoBack: () => mockCanGoBack,
  }),
}));

jest.mock('../../src/services/HardwareListenerService', () => ({
  hardwareListenerService: {
    getCurrentStatus: jest.fn(() => ({ isLowMemory: false, isConnected: true })),
    subscribe: jest.fn(() => jest.fn()),
  },
}));

jest.mock('../../src/services/StorageManagerService', () => ({
  subscribeStorageFileChanges: jest.fn(() => jest.fn()),
  clearActiveCache: jest.fn(() => Promise.resolve(0)),
  clearChatHistory: jest.fn(() => Promise.resolve(0)),
  cleanupQuarantinedModelFiles: jest.fn(() => Promise.resolve(0)),
  getAppStorageMetrics: jest.fn(() => Promise.resolve({
    downloadedModels: [],
    modelsBytes: 0,
    quarantinedModelFiles: {
      fileNames: [],
      count: 0,
      bytes: 0,
    },
    cacheBytes: 0,
    chatHistoryBytes: 0,
    settingsBytes: 0,
    appFilesBytes: 0,
    activeModelEstimateBytes: 0,
    activeModelId: null,
  })),
  offloadModel: jest.fn(() => Promise.resolve(undefined)),
  resetAppSettings: jest.fn(() => Promise.resolve({ language: 'en' })),
}));

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');

  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

const mockClearActiveCache = clearActiveCache as jest.MockedFunction<typeof clearActiveCache>;
const mockClearChatHistory = clearChatHistory as jest.MockedFunction<typeof clearChatHistory>;
const mockCleanupQuarantinedModelFiles = cleanupQuarantinedModelFiles as jest.MockedFunction<typeof cleanupQuarantinedModelFiles>;
const mockGetAppStorageMetrics = getAppStorageMetrics as jest.MockedFunction<typeof getAppStorageMetrics>;
const mockResetAppSettings = resetAppSettings as jest.MockedFunction<typeof resetAppSettings>;

async function renderScreen() {
  const result = render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <StorageManagerScreen />
    </SafeAreaProvider>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  return result;
}

describe('StorageManagerScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCanGoBack = true;
    mockGetAppStorageMetrics.mockResolvedValue({
      downloadedModels: [],
      modelsBytes: 0,
      quarantinedModelFiles: {
        fileNames: [],
        count: 0,
        bytes: 0,
      },
      cacheBytes: 0,
      chatHistoryBytes: 0,
      settingsBytes: 0,
      appFilesBytes: 0,
      activeModelEstimateBytes: 0,
      activeModelId: null,
    });
    mockCleanupQuarantinedModelFiles.mockResolvedValue(0);
    mockClearChatHistory.mockReset();
    mockClearChatHistory.mockResolvedValue(0);
  });

  it('shows the voice and decoder together without using a companion size as an unknown model total', async () => {
    const model = {
      id: 'org/voice', name: 'Voice', author: 'example', size: 304_406_976,
      artifacts: [{
        id: 'codec', kind: 'tts_codec', requiredFor: ['audio'], sizeBytes: 191_850_368,
        localPath: 'codec.gguf', installState: 'installed', remoteFileName: 'codec.gguf',
        downloadUrl: 'https://example.com/codec.gguf',
      }],
    } as ModelMetadata;
    mockGetAppStorageMetrics.mockResolvedValue({
      ...await mockGetAppStorageMetrics(),
      downloadedModels: [model, { ...model, id: 'org/unknown', name: 'Other', size: null }],
    });
    const view = await renderScreen();
    expect(view.getByText('example • 496 MB')).toBeTruthy();
    expect(view.getByText('example • models.sizeUnknown')).toBeTruthy();
  });

  it('keeps showing the current rows while a file change triggers a new measurement', async () => {
    const model = { id: 'org/model', name: 'Model', author: 'org', size: 144_811_552 } as ModelMetadata;
    const initial = { ...await mockGetAppStorageMetrics(), downloadedModels: [model] };
    mockGetAppStorageMetrics.mockResolvedValue(initial);
    const view = await renderScreen();
    const subscription = subscribeStorageFileChanges as jest.Mock;
    let finish!: (metrics: typeof initial) => void;
    mockGetAppStorageMetrics.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    act(() => { void subscription.mock.calls[0][0](); });
    expect(view.getByText('org • 145 MB')).toBeTruthy();
    await act(async () => {
      finish({ ...initial, downloadedModels: [{ ...model, size: 150_000_000 }] });
      await Promise.resolve();
    });
    expect(view.getByText('org • 150 MB')).toBeTruthy();
    view.unmount();
    expect(subscription.mock.results[0].value).toHaveBeenCalledTimes(1);
  });

  it('keeps storage content separated from the header', async () => {
    const screen = await renderScreen();

    expect(StyleSheet.flatten(screen.getByTestId('storage-manager-content').props.style)).toMatchObject({
      paddingTop: 16,
    });
  });

  it('navigates back when possible', async () => {
    const { getByTestId } = await renderScreen();

    expect(mockGetAppStorageMetrics).toHaveBeenCalledWith();

    fireEvent.press(getByTestId('storage-manager-back-button'));
    fireEvent.press(getByTestId('storage-manager-back-button'));

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('replaces the route when there is no back stack', async () => {
    mockCanGoBack = false;
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('storage-manager-back-button'));

    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/models');
  });

  it('checks the current back-stack state when the user presses back', async () => {
    const { getByTestId } = await renderScreen();
    mockCanGoBack = false;

    fireEvent.press(getByTestId('storage-manager-back-button'));

    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/models');
  });

  it('shows a loading state instead of false zero values while metrics are pending', async () => {
    let resolveMetrics!: (metrics: Awaited<ReturnType<typeof getAppStorageMetrics>>) => void;
    mockGetAppStorageMetrics.mockReturnValue(new Promise((resolve) => {
      resolveMetrics = resolve;
    }));

    const result = render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <StorageManagerScreen />
      </SafeAreaProvider>,
    );

    expect(result.getByTestId('storage-manager-metrics-status')).toHaveTextContent('storageManager.metricsLoading');
    expect(result.queryByText('storageManager.emptyModelsTitle')).toBeNull();
    expect(result.queryByText('0 MB')).toBeNull();
    expect(result.getByTestId('storage-manager-clear-cache')).toBeDisabled();
    expect(result.getByTestId('storage-manager-clear-chat')).toBeDisabled();

    await act(async () => {
      resolveMetrics({
        downloadedModels: [],
        modelsBytes: 0,
        quarantinedModelFiles: { fileNames: [], count: 0, bytes: 0 },
        cacheBytes: 12_000_000,
        chatHistoryBytes: 4_000_000,
        settingsBytes: 1024,
        appFilesBytes: 16_001_024,
        activeModelEstimateBytes: 0,
        activeModelId: null,
      });
    });

    await waitFor(() => {
      expect(result.queryByTestId('storage-manager-metrics-status')).toBeNull();
      expect(result.getByText('storageManager.emptyModelsTitle')).toBeTruthy();
      expect(result.getByText('12 MB')).toBeTruthy();
      expect(result.getByText('4.0 MB')).toBeTruthy();
    });
  });

  it('offers a retry when metrics fail instead of rendering empty storage', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const promptSentinel = 'PROMPT_SENTINEL_STORAGE';
    const tokenSentinel = 'hf_STORAGE_TOKEN_SENTINEL';
    const pathSentinel = 'C:\\Users\\private\\storage.db';
    const metricsError = new Error(`${promptSentinel} ${tokenSentinel} ${pathSentinel}`);
    Object.assign(metricsError, { token: tokenSentinel, localPath: pathSentinel });
    mockGetAppStorageMetrics.mockRejectedValueOnce(metricsError);
    try {
      const result = await renderScreen();

      expect(result.getByTestId('storage-manager-metrics-status')).toHaveTextContent('storageManager.metricsLoadError');
      expect(result.queryByText('storageManager.emptyModelsTitle')).toBeNull();
      expect(errorSpy).toHaveBeenCalledWith(
        '[StorageManagerScreen.loadAppMetrics]',
        expect.objectContaining({
          code: 'action_failed',
          details: {
            category: 'storage_metrics_load_failed',
            errorName: 'Error',
          },
        }),
        {
          category: 'storage_metrics_load_failed',
          errorName: 'Error',
        },
      );
      const serializedLog = JSON.stringify(errorSpy.mock.calls);
      expect(serializedLog).not.toContain(promptSentinel);
      expect(serializedLog).not.toContain(tokenSentinel);
      expect(serializedLog).not.toContain(pathSentinel);

      fireEvent.press(result.getByTestId('storage-manager-retry-metrics'));

      await waitFor(() => {
        expect(mockGetAppStorageMetrics).toHaveBeenCalledTimes(2);
        expect(result.getByText('storageManager.emptyModelsTitle')).toBeTruthy();
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('confirms and clears the active cache', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('storage-manager-clear-cache'));

    expect(alertSpy).toHaveBeenCalledWith(
      'storageManager.clearCacheTitle',
      'storageManager.clearCacheMessage',
      expect.any(Array),
    );

    const actions = alertSpy.mock.calls[0]?.[2] as any[];
    await act(async () => {
      actions[1].onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockClearActiveCache).toHaveBeenCalledTimes(1);
    expect(mockGetAppStorageMetrics).toHaveBeenCalled();

    alertSpy.mockRestore();
  });

  it('confirms and clears chat history', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('storage-manager-clear-chat'));

    const actions = alertSpy.mock.calls[0]?.[2] as any[];
    await act(async () => {
      actions[1].onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockClearChatHistory).toHaveBeenCalledTimes(1);
    alertSpy.mockRestore();
  });

  it('shows a retry action instead of false success when chat history remains busy', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockClearChatHistory
      .mockRejectedValueOnce(new AppError('chat_history_busy'))
      .mockResolvedValueOnce(1);
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('storage-manager-clear-chat'));
    const confirmActions = alertSpy.mock.calls[0]?.[2] as { onPress: () => void }[];
    await act(async () => {
      confirmActions[1]?.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith(
        'storageManager.clearChatHistoryBusyTitle',
        'storageManager.clearChatHistoryBusyMessage',
        expect.any(Array),
      );
    });
    expect(mockClearChatHistory).toHaveBeenCalledTimes(1);

    const busyAlert = alertSpy.mock.calls.find(
      (call) => call[0] === 'storageManager.clearChatHistoryBusyTitle',
    );
    const retryActions = busyAlert?.[2] as { onPress: () => void }[];
    await act(async () => {
      retryActions[1]?.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockClearChatHistory).toHaveBeenCalledTimes(2);
      expect(getByTestId('storage-manager-clear-chat')).not.toBeDisabled();
    });
    alertSpy.mockRestore();
  });

  it('confirms and cleans up quarantined model files', async () => {
    mockGetAppStorageMetrics.mockResolvedValue({
      downloadedModels: [],
      modelsBytes: 0,
      quarantinedModelFiles: {
        fileNames: ['orphan.gguf'],
        count: 1,
        bytes: 2048,
      },
      cacheBytes: 0,
      chatHistoryBytes: 0,
      settingsBytes: 0,
      appFilesBytes: 2048,
      activeModelEstimateBytes: 0,
      activeModelId: null,
    });
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('storage-manager-cleanup-quarantine'));

    expect(alertSpy).toHaveBeenCalledWith(
      'storageManager.clearQuarantineTitle',
      'storageManager.clearQuarantineMessage',
      expect.any(Array),
    );

    const actions = alertSpy.mock.calls[0]?.[2] as any[];
    await act(async () => {
      actions[1].onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockCleanupQuarantinedModelFiles).toHaveBeenCalledTimes(1);
    expect(mockGetAppStorageMetrics).toHaveBeenCalled();

    alertSpy.mockRestore();
  });

  it.each([
    { button: 1, preserveSettings: true },
    { button: 2, preserveSettings: false },
  ])('waits for draft confirmation before offloading the owner (keep settings: $preserveSettings)', async ({
    button, preserveSettings,
  }) => {
    const model = { id: 'org/active', name: 'Active', author: 'org', size: 1234 } as ModelMetadata;
    mockGetAppStorageMetrics.mockResolvedValue({
      ...await mockGetAppStorageMetrics(),
      // Storage metrics can lag the composer, so they cannot decide ownership.
      downloadedModels: [model],
      activeModelId: null,
    });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      renderHook(() => useChatModelSwitchGuard(null, 0, model.id, [], [{}], []));
      const { getByTestId } = await renderScreen();
      const remove = getByTestId('storage-manager-delete-model-org_active');
      fireEvent.press(remove);
      alert.mock.calls[0]?.[2]?.[button].onPress?.();
      expect(alert.mock.calls[1]?.[0]).toBe('chat.modelSelector.discardAttachmentsUnloadTitle');
      expect(offloadModel).not.toHaveBeenCalled();
      expect(remove).not.toBeDisabled();

      await act(async () => { alert.mock.calls[1]?.[2]?.[1].onPress?.(); });
      expect(offloadModel).toHaveBeenCalledTimes(1);
      expect(offloadModel).toHaveBeenCalledWith(model.id, { preserveSettings });
    } finally {
      alert.mockRestore();
    }
  });

  it('does not ask about attachments when removing a different model', async () => {
    const model = { id: 'org/other', name: 'Other', author: 'org', size: 1234 } as ModelMetadata;
    mockGetAppStorageMetrics.mockResolvedValue({
      ...await mockGetAppStorageMetrics(),
      downloadedModels: [model],
    });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      renderHook(() => useChatModelSwitchGuard(null, 0, 'org/active', [{}], [], []));
      const { getByTestId } = await renderScreen();
      fireEvent.press(getByTestId('storage-manager-delete-model-org_other'));
      await act(async () => { alert.mock.calls[0]?.[2]?.[1].onPress?.(); });
      expect(offloadModel).toHaveBeenCalledWith(model.id, { preserveSettings: true });
      expect(alert).toHaveBeenCalledTimes(1);
    } finally {
      alert.mockRestore();
    }
  });

  it('blocks reset if the draft changes while confirmation is open', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      const draft = renderHook(() => useChatModelSwitchGuard(null, 0, 'org/active', [], [], [{}]));
      const { getByTestId } = await renderScreen();
      fireEvent.press(getByTestId('storage-manager-reset-settings'));
      alert.mock.calls[0]?.[2]?.[1].onPress?.();
      expect(alert.mock.calls[1]?.[0]).toBe('chat.modelSelector.discardAttachmentsUnloadTitle');
      draft.unmount();
      await act(async () => { alert.mock.calls[1]?.[2]?.[1].onPress?.(); });
      expect(mockResetAppSettings).not.toHaveBeenCalled();
    } finally {
      alert.mockRestore();
    }
  });

  it('confirms and resets settings', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('storage-manager-reset-settings'));

    const actions = alertSpy.mock.calls[0]?.[2] as any[];
    await act(async () => {
      actions[1].onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockResetAppSettings).toHaveBeenCalledTimes(1);
    alertSpy.mockRestore();
  });
});
