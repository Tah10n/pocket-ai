import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { act, fireEvent, render, renderHook, within } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useChatModelSwitchGuard } from '../../src/hooks/useChatModelSwitchGuard';
import { SettingsScreen } from '../../src/ui/screens/SettingsScreen';
import { llmEngineService } from '../../src/services/LLMEngineService';
import { AppError } from '../../src/services/AppError';
import { getAppStorageMetrics, subscribeStorageFileChanges } from '../../src/services/StorageManagerService';
import { screenLayoutMetrics } from '../../src/utils/themeTokens';
import { resolveTheme } from '../../src/design-system/themes/resolver';
import type { AuxiliaryModelBindings } from '../../src/services/SettingsStore';

jest.mock('../../src/store/chatStore', () => ({
  useChatStore: { getState: () => ({ activeThreadId: null, newThreadRevision: 0 }) },
}));

const mockScrollTo = jest.fn();
const mockTabNavigation = { addListener: jest.fn(() => jest.fn()) };
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockSetTheme = jest.fn();
const mockSetThemeId = jest.fn();
let mockResolvedTheme: ReturnType<typeof resolveTheme>;
let mockCanGoBack = true;
let mockDeviceMetricsResult: {
  metrics: Record<string, any>;
  refresh: jest.Mock;
};
let mockEngineState: Record<string, any>;
let mockEngineIsReady: boolean;
let mockSettingsValue: { language: 'en'; auxiliaryModels?: AuxiliaryModelBindings };

function createStorageMetrics() {
  return {
    totalBytes: 128_000_000_000,
    usedBytes: 64_000_000_000,
    freeBytes: 64_000_000_000,
    downloadedModelsBytes: 0,
    totalGB: 0,
    usedGB: 0,
    freeGB: 0,
    downloadedModelsGB: 0,
    downloadedModelsCount: 0,
    usedPercentage: 50,
  };
}

function createSystemRamMetrics() {
  return {
    totalBytes: 8_000_000_000,
    usedBytes: 5_000_000_000,
    availableBytes: 3_000_000_000,
    availableBudgetBytes: 2_200_000_000,
    freeBytes: 2_500_000_000,
    appUsedBytes: 2_000_000_000,
    totalGB: 0,
    usedGB: 0,
    freeGB: 0,
    appUsedGB: 0,
    usedPercentage: 62.5,
    source: 'system',
  };
}

function createProcessRamMetrics() {
  return {
    totalBytes: 8_000_000_000,
    usedBytes: null,
    availableBytes: null,
    availableBudgetBytes: null,
    freeBytes: null,
    appUsedBytes: 1_500_000_000,
    totalGB: 0,
    usedGB: null,
    freeGB: null,
    appUsedGB: 0,
    usedPercentage: null,
    source: 'process',
  };
}

async function renderScreen() {
  const result = render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <SettingsScreen />
    </SafeAreaProvider>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  return result;
}

function flattenStyle(style: any) {
  if (Array.isArray(style)) {
    return style.reduce((result, entry) => ({ ...result, ...flattenStyle(entry) }), {});
  }

  return style ?? {};
}

jest.mock('../../src/components/ui/scroll-view', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const { ScrollView } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ScrollView: R.forwardRef(function MockSettingsScroll(props: import('react-native').ScrollViewProps, ref) {
      R.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }), []);
      return R.createElement(ScrollView, props);
    }),
  };
});

jest.mock('@react-navigation/bottom-tabs', () => ({
  useBottomTabBarHeight: () => 0,
}));

jest.mock('@react-navigation/native', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');

  return {
    DefaultTheme: { dark: false, colors: {} },
    DarkTheme: { dark: true, colors: {} },
    useFocusEffect: (effect: any) => mockReact.useEffect(() => effect(), [effect]),
    useIsFocused: () => true,
    useNavigation: () => mockTabNavigation,
  };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({
    back: mockBack,
    replace: mockReplace,
    push: mockPush,
    canGoBack: () => mockCanGoBack,
  }),
}));

jest.mock('../../src/providers/ThemeProvider', () => ({
  useTheme: () => ({
    mode: 'system',
    themeId: mockResolvedTheme.id,
    resolvedMode: mockResolvedTheme.mode,
    resolvedTheme: mockResolvedTheme,
    setTheme: mockSetTheme,
    setThemeId: mockSetThemeId,
    colors: mockResolvedTheme.colors,
  }),
}));

jest.mock('../../src/hooks/useDeviceMetrics', () => ({
  useDeviceMetrics: () => mockDeviceMetricsResult,
}));

jest.mock('../../src/hooks/useLLMEngine', () => ({
  useLLMEngine: () => ({
    state: mockEngineState,
    isReady: mockEngineIsReady,
  }),
}));

jest.mock('../../src/services/LLMEngineService', () => ({
  llmEngineService: {
    ensurePersistedCapabilitySnapshot: jest.fn().mockReturnValue(null),
    getActiveModelUsage: jest.fn(),
    unload: jest.fn(),
  },
}));

jest.mock('../../src/services/StorageManagerService', () => ({
  subscribeStorageFileChanges: jest.fn(() => jest.fn()),
  getAppStorageMetrics: jest.fn().mockResolvedValue({ appFilesBytes: 12_000_000_000 }),
}));

jest.mock('../../src/services/SettingsStore', () => ({
  getSettings: () => ({ ...mockSettingsValue }),
  subscribeSettings: () => jest.fn(),
  updateSettings: jest.fn(),
}));

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');

  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

describe('SettingsScreen', () => {
  beforeEach(() => {
    mockScrollTo.mockClear();
    mockTabNavigation.addListener.mockClear();
    (subscribeStorageFileChanges as jest.Mock).mockClear();
    (llmEngineService.getActiveModelUsage as jest.Mock).mockReset().mockReturnValue(null);
    mockBack.mockReset();
    mockReplace.mockReset();
    mockPush.mockReset();
    mockSetTheme.mockReset();
    mockSetThemeId.mockReset();
    mockResolvedTheme = resolveTheme('default', 'light');
    mockCanGoBack = true;
    mockEngineState = { activeModelId: null };
    mockEngineIsReady = false;
    mockSettingsValue = { language: 'en' };
    (getAppStorageMetrics as jest.Mock).mockResolvedValue({ appFilesBytes: 12_000_000_000 });
    (llmEngineService.unload as jest.Mock).mockReset().mockResolvedValue(undefined);
    mockDeviceMetricsResult = {
      metrics: {
        ram: createSystemRamMetrics(),
        storage: createStorageMetrics(),
      },
      refresh: jest.fn(),
    };
  });

  it('uses the root-tab chrome without exposing a back button even when history exists', async () => {
    const { queryByTestId } = await renderScreen();

    expect(queryByTestId('settings-back-button')).toBeNull();
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it.each([
    ['default', 'light'],
    ['default', 'dark'],
    ['glass', 'light'],
    ['glass', 'dark'],
  ] as const)('paints model resource labels with the %s %s foreground', async (themeId, mode) => {
    mockResolvedTheme = resolveTheme(themeId, mode);
    const view = await renderScreen();
    const labels = [
      view.getByText('chat.retrieval.title'),
      view.getByText('tts.title'),
    ];
    for (const label of labels) {
      expect(StyleSheet.flatten(label.props.style)?.color).toBe(mockResolvedTheme.colors.text);
    }
  });

  it('keeps memory and storage at the top, followed by chat features and appearance', async () => {
    const view = await renderScreen();
    const order = [
      'settings.resources', 'settings.memoryTitle', 'settings.storageTitle', 'settings.storageManager',
      'settings.chatFeatures', 'chat.retrieval.title', 'tts.title',
      'settings.appearance', 'settings.themeMode', 'settings.themeStyle', 'settings.language',
      'settings.systemConfiguration',
    ];
    const labels = view.getAllByText(/^(settings|chat|tts)\./)
      .map(label => label.props.children)
      .filter(label => order.includes(label));
    expect(labels).toEqual(order);
  });

  it.each(['document-search', 'speech'])('opens dedicated %s settings even with a stale selection', async path => {
    mockSettingsValue = { language: 'en', auxiliaryModels: { tts: { modelId: 'tts/custom-missing', fileIdentity: 'stale' } } };
    const view = await renderScreen();
    const card = view.getByTestId(`settings-${path}`);
    const speech = path === 'speech';
    expect(card.props.accessibilityLabel).toBe(speech ? 'tts.title' : 'chat.retrieval.title');
    expect(card.props.accessibilityHint).toBe(speech ? 'featureModels.speechSettings' : 'featureModels.searchSettings');
    fireEvent.press(card);
    expect(mockPush).toHaveBeenCalledWith(`/${path}`);
    expect(mockPush).not.toHaveBeenCalledWith('/(tabs)/models');
  });

  it('keeps the root-tab chrome when there is no back history', async () => {
    mockCanGoBack = false;

    const { queryByTestId } = await renderScreen();

    expect(queryByTestId('settings-back-button')).toBeNull();
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('shows the loaded model RAM increase separately from live app RAM and its file on disk', async () => {
    mockEngineState = { activeModelId: 'author/model' };
    mockEngineIsReady = true;
    (llmEngineService.getActiveModelUsage as jest.Mock).mockReturnValue({ ramIncreaseBytes: 875_000_000, fileBytes: 560_000_000 });
    const view = await renderScreen();
    expect(llmEngineService.getActiveModelUsage).toHaveBeenCalledWith('author/model');
    expect(view.getByText('settings.modelMemoryIncrease')).toBeTruthy();
    expect(view.getByText('≈ 875 MB')).toBeTruthy();
    expect(view.getByText('2.0 GB')).toBeTruthy();
    expect(view.getByText('settings.activeModelFile')).toBeTruthy();
    expect(view.getByText('560 MB')).toBeTruthy();
    fireEvent.press(view.getByTestId('settings-open-storage'));
    expect(mockPush).toHaveBeenCalledWith('/storage');
  });

  it('labels the first decode sample separately from load and storage', async () => {
    mockEngineState = { activeModelId: 'author/model' };
    mockEngineIsReady = true;
    (llmEngineService.getActiveModelUsage as jest.Mock).mockReturnValue({
      ramIncreaseBytes: 1_500_000_000, ramIncreasePhase: 'firstToken', fileBytes: 755_000_000,
    });
    const view = await renderScreen();
    const memory = within(view.getByTestId('settings-model-memory'));
    expect(memory.getByText('settings.modelMemoryFirstReply')).toBeTruthy();
    expect(memory.getByText('≈ 1.5 GB')).toBeTruthy();
    expect(view.queryByText('settings.modelMemoryIncrease')).toBeNull();
    expect(view.queryByText('settings.modelMemoryEstimate')).toBeNull();
    expect(within(view.getByTestId('settings-model-file')).getByText('755 MB')).toBeTruthy();
    expect(view.queryByTestId('settings-app-memory-growth')).toBeNull();
  });

  it.each([
    ['load', 271, 'settings.modelMemoryIncrease'],
    ['firstToken', 551, 'settings.modelMemoryFirstReply'],
  ] as const)('keeps the model estimate visible separately from process growth at %s', async (phase, mb, label) => {
    mockEngineState = { activeModelId: 'author/model' };
    mockEngineIsReady = true;
    (llmEngineService.getActiveModelUsage as jest.Mock).mockReturnValue({
      estimatedRamBytes: 1_200_000_000, ramIncreaseBytes: mb * 1_000_000, ramIncreasePhase: phase, fileBytes: 755_000_000,
    });
    const view = await renderScreen();
    const memory = within(view.getByTestId('settings-model-memory'));
    expect(memory.getByText('settings.modelMemoryEstimate')).toBeTruthy();
    expect(memory.getByText('≈ 1.2 GB')).toBeTruthy();
    const growth = within(view.getByTestId('settings-app-memory-growth'));
    expect(growth.getByText(label)).toBeTruthy();
    expect(growth.getByText(`+${mb} MB`)).toBeTruthy();
    expect(view.getByText('2.0 GB')).toBeTruthy();
  });

  it.each([
    ['author/model', 560_000_000, 'settings.activeModelFiles', '760 MB'],
    ['author/model', 300_000_000, 'settings.activeModelFile', '560 MB'],
    ['author/previous', 560_000_000, 'settings.activeModelFile', '560 MB'],
  ] as const)('only includes companion files for the loaded model and matching file size (%s, %i)', async (
    activeModelId, size, label, value,
  ) => {
    mockEngineState = { activeModelId: 'author/model' };
    mockEngineIsReady = true;
    (llmEngineService.getActiveModelUsage as jest.Mock).mockReturnValue({ ramIncreaseBytes: 875_000_000, fileBytes: 560_000_000 });
    (getAppStorageMetrics as jest.Mock).mockResolvedValue({
      activeModelId, appFilesBytes: 1_000_000_000,
      downloadedModels: [{
        id: 'author/model', name: 'Demo-GGUF', size,
        artifacts: [{ id: 'vision', kind: 'multimodal_projector', installState: 'installed', sizeBytes: 200_000_000 }],
      }],
    });
    const view = await renderScreen();
    expect(view.getByText(label)).toBeTruthy();
    expect(view.getByText(value)).toBeTruthy();
    expect(view.getByText('≈ 875 MB')).toBeTruthy();
    expect(view.getByTestId('settings-resource-model').props.children)
      .toBe(activeModelId === 'author/model' && size === 560_000_000 ? 'Demo' : 'model');
  });

  it('refreshes files for the same loaded model and ignores an older storage response', async () => {
    mockEngineState = { activeModelId: 'author/model' };
    mockEngineIsReady = true;
    (llmEngineService.getActiveModelUsage as jest.Mock).mockReturnValue({ fileBytes: 560_000_000 });
    let resolveInitial!: (metrics: unknown) => void;
    (getAppStorageMetrics as jest.Mock)
      .mockReturnValueOnce(new Promise(resolve => { resolveInitial = resolve; }))
      .mockResolvedValueOnce({
        activeModelId: 'author/model', appFilesBytes: 1_000_000_000,
        downloadedModels: [{
          id: 'author/model', size: 560_000_000,
          artifacts: [{ id: 'adapter', kind: 'lora_adapter', installState: 'installed', sizeBytes: 8_000_000 }],
        }],
      });
    const view = await renderScreen();
    expect(view.getByText('560 MB')).toBeTruthy();
    const subscription = subscribeStorageFileChanges as jest.Mock;
    await act(async () => { await subscription.mock.calls[0][0](); });
    expect(view.getByText('568 MB')).toBeTruthy();
    await act(async () => {
      resolveInitial({ activeModelId: 'author/model', appFilesBytes: 990_000_000, downloadedModels: [] });
      await Promise.resolve();
    });
    expect(view.getByText('568 MB')).toBeTruthy();
    view.unmount();
    expect(subscription.mock.results[0].value).toHaveBeenCalledTimes(1);
  });

  it('uses the Russian locale for device, app, and model measurements', async () => {
    const { result } = renderHook(() => useTranslation());
    const { i18n } = result.current;
    const initialLanguage = i18n.language;
    try {
      await i18n.changeLanguage('ru');
      mockEngineState = { activeModelId: 'author/model' };
      mockEngineIsReady = true;
      (llmEngineService.getActiveModelUsage as jest.Mock).mockReturnValue({ ramIncreaseBytes: 1_300_000_000, fileBytes: 805_000_000 });
      const view = await renderScreen();
      for (const label of ['≈ 1,3 ГБ', '2,0 ГБ', '805 МБ', '12 ГБ', '3,0 ГБ']) {
        expect(view.getByText(label)).toBeTruthy();
      }
    } finally {
      await i18n.changeLanguage(initialLanguage);
    }
  });

  it('offers a quick return to the meters when pressing the tab and cleans up the listener', async () => {
    const view = await renderScreen();
    expect(mockTabNavigation.addListener).toHaveBeenCalledWith('tabPress', expect.any(Function));
    const onTabPress = (mockTabNavigation.addListener as jest.Mock).mock.calls[0][1];
    mockDeviceMetricsResult.refresh.mockClear();
    onTabPress({ defaultPrevented: true });
    expect(mockScrollTo).not.toHaveBeenCalled();
    expect(mockDeviceMetricsResult.refresh).not.toHaveBeenCalled();
    onTabPress({ defaultPrevented: false });
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
    expect(mockDeviceMetricsResult.refresh).toHaveBeenCalledTimes(1);
    const remove = mockTabNavigation.addListener.mock.results[0].value;
    view.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('labels a calculated footprint separately when switching to a smaller model leaves no measurable increase', async () => {
    mockEngineState = { activeModelId: 'author/small' };
    mockEngineIsReady = true;
    (llmEngineService.getActiveModelUsage as jest.Mock).mockReturnValue({
      ramIncreaseBytes: null, estimatedRamBytes: 337_000_000, fileBytes: 150_000_000,
    });
    const view = await renderScreen();
    expect(view.getByTestId('settings-model-memory')).toBeTruthy();
    expect(view.getByText('settings.modelMemoryEstimate')).toBeTruthy();
    expect(view.getByText('≈ 337 MB')).toBeTruthy();
    expect(view.queryByText('settings.modelMemoryIncrease')).toBeNull();
    expect(view.getByText('2.0 GB')).toBeTruthy();
    expect(view.getByText('150 MB')).toBeTruthy();
  });

  it('keeps live app RAM visible when no comparable model measurements exist', async () => {
    mockEngineState = { activeModelId: 'author/model' };
    mockEngineIsReady = true;
    (llmEngineService.getActiveModelUsage as jest.Mock).mockReturnValue({ ramIncreaseBytes: null, fileBytes: 200_000_000 });
    const view = await renderScreen();
    expect(view.queryByText('settings.modelMemoryIncrease')).toBeNull();
    expect(view.getByText('settings.modelMemoryEstimate')).toBeTruthy();
    expect(view.getByTestId('settings-model-memory')).toHaveTextContent(/—$/u);
    expect(view.getByText('2.0 GB')).toBeTruthy();
    expect(view.getByText('200 MB')).toBeTruthy();
    expect(view.queryByText('0 MB')).toBeNull();
  });

  it('never displays a previous model measurement during a transition', async () => {
    mockEngineState = { activeModelId: 'author/other' };
    mockEngineIsReady = false;
    const view = await renderScreen();
    expect(view.queryByText('settings.modelMemoryIncrease')).toBeNull();
    expect(view.queryByTestId('settings-model-memory')).toBeNull();
    expect(view.queryByText('settings.activeModelFile')).toBeNull();
    expect(llmEngineService.getActiveModelUsage).not.toHaveBeenCalled();
  });

  it('shows a placeholder instead of invented zeroes before the first readings arrive', async () => {
    Object.assign(mockDeviceMetricsResult, { metrics: null });
    (getAppStorageMetrics as jest.Mock).mockImplementationOnce(() => new Promise(() => undefined));
    const view = await renderScreen();
    expect(view.queryByText('0 MB')).toBeNull();
    expect(view.queryByText('0%')).toBeNull();
    expect(view.getAllByText('—').length).toBeGreaterThan(1);
  });

  it.each([null, -1, 129_000_000_000])('keeps unknown disk usage distinct from a full disk (%s)', async (freeBytes) => {
    mockDeviceMetricsResult.metrics.storage = {
      ...createStorageMetrics(), freeBytes, usedBytes: null, usedPercentage: null,
    };
    const view = await renderScreen();
    expect(view.queryByText('100%')).toBeNull();
    expect(view.queryByText('0 MB')).toBeNull();
    expect(view.getAllByText('—').length).toBeGreaterThanOrEqual(3);
  });

  it('displays zero free space for a measured full disk', async () => {
    mockDeviceMetricsResult.metrics.storage = {
      ...createStorageMetrics(), freeBytes: 0, usedBytes: 128_000_000_000, usedPercentage: 100,
    };
    const view = await renderScreen();
    expect(view.getByText('100%')).toBeTruthy();
    expect(view.getByText('0 MB')).toBeTruthy();
  });

  it('shows OS available RAM independently of the model budget and app usage', async () => {
    const { getAllByText, getByText, getByTestId, queryByText } = await renderScreen();

    expect(getByText('settings.memoryDescription')).toBeTruthy();
    expect(getByText('63%')).toBeTruthy();
    expect(getByText('settings.appMemory')).toBeTruthy();
    expect(getByText('settings.appFilesUsage')).toBeTruthy();
    expect(getAllByText('settings.free')).toHaveLength(1);
    expect(getByText('settings.available')).toBeTruthy();
    expect(getByText('5.0 GB')).toBeTruthy();
    expect(getByText('3.0 GB')).toBeTruthy();
    expect(queryByText('2.2 GB')).toBeNull();
    expect(getByTestId('settings-memory-track')).toBeTruthy();
    expect(getByTestId('settings-memory-used-fill')).toBeTruthy();
    expect(getByTestId('settings-memory-app-fill')).toBeTruthy();
    expect(getByTestId('settings-storage-track')).toBeTruthy();
    expect(getByTestId('settings-storage-used-fill')).toBeTruthy();
    expect(getByTestId('settings-storage-app-fill')).toBeTruthy();
    expect(queryByText('settings.memoryAvailable')).toBeNull();
    expect(queryByText('settings.memoryBusy')).toBeNull();
    expect(queryByText('settings.storageOccupied')).toBeNull();
    expect(queryByText('settings.used')).toBeNull();
    expect(queryByText('settings.total')).toBeNull();
    expect(queryByText('settings.deviceTotal')).toBeNull();
    expect(queryByText(/·/)).toBeNull();
  });

  it('keeps reclaimable cache out of the used figure, percentage and meter', async () => {
    mockDeviceMetricsResult.metrics.ram = {
      ...createSystemRamMetrics(),
      totalBytes: 7_600_000_000,
      freeBytes: 120_000_000,
      usedBytes: 7_480_000_000,
      usedPercentage: 98.42,
      availableBytes: 2_900_000_000,
      appUsedBytes: 684_000_000,
    };

    const { getByText, queryByText, getByTestId } = await renderScreen();

    expect(getByText('4.7 GB')).toBeTruthy();
    expect(getByText('2.9 GB')).toBeTruthy();
    expect(getByText('684 MB')).toBeTruthy();
    expect(getByText('62%')).toBeTruthy();
    expect(queryByText('7.5 GB')).toBeNull();
    expect(queryByText('98%')).toBeNull();
    expect(parseFloat(flattenStyle(getByTestId('settings-memory-used-fill').props.style).width)).toBeCloseTo(61.84);
    expect(flattenStyle(getByTestId('settings-memory-app-fill').props.style).width).toBe('9%');
  });

  it('shows OS available memory when the model budget is unavailable', async () => {
    mockDeviceMetricsResult = {
      metrics: {
        ram: {
          ...createSystemRamMetrics(),
          availableBudgetBytes: null,
          freeBytes: null,
        },
        storage: createStorageMetrics(),
      },
      refresh: jest.fn(),
    };

    const { getByText } = await renderScreen();

    expect(getByText('settings.available')).toBeTruthy();
    expect(getByText('3.0 GB')).toBeTruthy();
  });

  it.each([null, NaN, -1, 9_000_000_000])('falls back to the app when OS available RAM is invalid (%s)', async availableBytes => {
    mockDeviceMetricsResult.metrics.ram = { ...createSystemRamMetrics(), availableBytes };
    const { getByText, queryByTestId } = await renderScreen();

    expect(getByText('settings.memoryDescriptionFallback')).toBeTruthy();
    expect(queryByTestId('settings-memory-used-fill')).toBeNull();
  });

  it('keeps zero available RAM distinct from an unavailable reading', async () => {
    mockDeviceMetricsResult.metrics.ram = { ...createSystemRamMetrics(), availableBytes: 0 };
    const { getByText, getByTestId } = await renderScreen();

    expect(getByText('100%')).toBeTruthy();
    expect(getByText('0 MB')).toBeTruthy();
    expect(flattenStyle(getByTestId('settings-memory-used-fill').props.style).width).toBe('100%');
  });

  it('renders the process-only RAM fallback without fabricated free or busy system metrics', async () => {
    mockDeviceMetricsResult = {
      metrics: {
        ram: createProcessRamMetrics(),
        storage: createStorageMetrics(),
      },
      refresh: jest.fn(),
    };

    const { getByText, getByTestId, queryByText, queryByTestId } = await renderScreen();

    expect(getByText('settings.memoryDescriptionFallback')).toBeTruthy();
    expect(getByText('settings.memoryAppUsage')).toBeTruthy();
    expect(getByText('settings.appMemory')).toBeTruthy();
    expect(getByText('settings.deviceTotal')).toBeTruthy();
    expect(getByTestId('settings-memory-app-fill')).toBeTruthy();
    expect(queryByTestId('settings-memory-track')).toBeNull();
    expect(queryByTestId('settings-memory-used-fill')).toBeNull();
    expect(queryByText('settings.memoryDeviceTotal')).toBeNull();
    expect(queryByText('settings.memoryBusy')).toBeNull();
    expect(queryByText('settings.available')).toBeNull();
  });

  it('renders the storage app-footprint bar instead of the old stat chips', async () => {
    const { findByText, getAllByText, getByTestId, queryByText } = await renderScreen();

    expect(await findByText('settings.appFilesUsage')).toBeTruthy();
    expect(await findByText('12 GB')).toBeTruthy();
    expect(getAllByText('settings.free')).toHaveLength(1);
    expect(getByTestId('settings-storage-track')).toBeTruthy();
    expect(getByTestId('settings-storage-used-fill')).toBeTruthy();
    expect(getByTestId('settings-storage-app-fill')).toBeTruthy();
    expect(queryByText('settings.storageOccupied')).toBeNull();
    expect(queryByText('settings.used')).toBeNull();
    expect(queryByText('settings.total')).toBeNull();
  });

  it('uses the shared content inset instead of adding extra tab bar spacing', async () => {
    const { getByTestId } = await renderScreen();

    expect(flattenStyle(getByTestId('settings-screen-content').props.style).paddingBottom)
      .toBe(screenLayoutMetrics.contentBottomInset);
  });

  it('hides force-unload while an auxiliary model owns the engine', async () => {
    mockEngineState = { activeModelId: 'author/model', auxiliaryOperation: true };
    mockEngineIsReady = true;
    const view = await renderScreen();
    expect(view.queryByText('settings.forceUnloadModel')).toBeNull();
  });

  it('offers force-unload only outside autotune and waits for an attachment confirmation', async () => {
    mockEngineState = { activeModelId: 'author/model', autotuneOwnerModelId: 'author/model' };
    mockEngineIsReady = true;
    const busy = await renderScreen();
    expect(busy.queryByText('settings.forceUnloadModel')).toBeNull();
    busy.unmount();

    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      mockEngineState = { activeModelId: 'author/model' };
      renderHook(() => useChatModelSwitchGuard(null, 0, 'author/model', [{}], [], []));
      const { getByText } = await renderScreen();
      fireEvent.press(getByText('settings.forceUnloadModel'));
      expect(alert.mock.calls[0]?.[0]).toBe('chat.modelSelector.discardAttachmentsUnloadTitle');
      expect(llmEngineService.unload).not.toHaveBeenCalled();
      await act(async () => { alert.mock.calls[0]?.[2]?.[1].onPress?.(); });
      expect(llmEngineService.unload).toHaveBeenCalledTimes(1);
    } finally {
      alert.mockRestore();
    }
  });

  it('reports force-unload failures and refreshes metrics', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    mockEngineState = { activeModelId: 'author/model' };
    mockEngineIsReady = true;
    (llmEngineService.unload as jest.Mock).mockRejectedValueOnce(
      new AppError('engine_unloading', 'Prompt preparation is still stopping'),
    );

    const { getByText } = await renderScreen();

    await act(async () => {
      fireEvent.press(getByText('settings.forceUnloadModel'));
      await Promise.resolve();
    });

    expect(llmEngineService.unload).toHaveBeenCalledTimes(1);
    expect(mockDeviceMetricsResult.refresh).toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledWith('common.actionFailed', 'common.errors.engineUnloading');
    alertSpy.mockRestore();
  });

  it('renders separate color mode and visual theme controls', async () => {
    const { getByTestId, getByText } = await renderScreen();

    expect(getByText('settings.themeMode')).toBeTruthy();
    expect(getByText('settings.themeStyle')).toBeTruthy();
    expect(getByTestId('settings-theme-mode-control')).toBeTruthy();
    expect(getByTestId('settings-visual-style-container')).toBeTruthy();
    expect(getByTestId('settings-theme-style-control')).toBeTruthy();

    fireEvent.press(getByTestId('settings-theme-mode-dark'));
    fireEvent.press(getByTestId('settings-theme-style-control'));
    expect(getByTestId('settings-theme-style-default').props.accessibilityLabel).toBe(
      'settings.themeStyleDefault',
    );
    expect(getByTestId('settings-theme-style-glass').props.accessibilityLabel).toBe(
      'settings.themeStyleGlass',
    );
    fireEvent.press(getByTestId('settings-theme-style-glass'));

    expect(mockSetTheme).toHaveBeenCalledWith('dark');
    expect(mockSetThemeId).toHaveBeenCalledWith('glass');
  });
});
