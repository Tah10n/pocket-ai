import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Keyboard, View } from 'react-native';
import { ModelsList } from '../../src/components/models/ModelsList';
import { useModelsCatalogData } from '../../src/hooks/useModelsCatalogData';
import { useModelsStore } from '../../src/store/modelsStore';
import type { ModelFilterCriteria, ModelSortPreference } from '../../src/store/modelsStore';
import { LifecycleStatus, ModelAccessState, type ModelMetadata } from '../../src/types/models';
import { buildProjectorArtifactId } from '../../src/utils/modelProjectors';
import { registry } from '../../src/services/LocalStorageRegistry';

let mockLastFlashListProps: any = null;
const mockReestimateSelection = jest.fn((model: ModelMetadata) => model);
let mockNativeScrollOffset = 0;
let mockListHeaderHeight = 0;
const mockScrollToOffset = jest.fn();
const mockRequestGlassSceneRefresh = jest.fn();
let mockModelCardPropsLog: any[] = [];
let mockLastVariantPickerProps: any = null;
let mockLastProjectorChoiceSheetProps: any = null;
let mockLastModelsFilterProps: any = null;
let mockDownloadQueue: ModelMetadata[] = [];
let mockOpenModelDetails = jest.fn();
let mockOpenModelPage = jest.fn();
let mockUseModelActionsInput: any = null;
let mockHandleDownload = jest.fn();
let mockRegistryModel: ModelMetadata | undefined;
let mockRegistryUpdateModel = jest.fn((model: ModelMetadata) => {
  mockRegistryModel = model;
});

const defaultFilters: ModelFilterCriteria = {
  fitsInRamOnly: true,
  noTokenRequiredOnly: false,
  sizeRanges: [],
};

const defaultSort: ModelSortPreference = {
  field: 'downloads',
  direction: 'desc',
};

function getCanonicalProjectorId(projector: {
  repoId: string;
  hfRevision?: string;
  ownerVariantId?: string;
  fileName: string;
}): string {
  return buildProjectorArtifactId(projector);
}

function hasAncestorWithTestId(node: any, testID: string): boolean {
  let ancestor = node.parent;
  while (ancestor) {
    if (ancestor.props?.testID === testID) {
      return true;
    }
    ancestor = ancestor.parent;
  }
  return false;
}

jest.mock('@shopify/flash-list', () => {
  const mockReact = jest.requireActual('react');
  return { FlashList: mockReact.forwardRef(function MockFlashList(props: any, ref: any) {
      mockLastFlashListProps = props;
      mockReact.useImperativeHandle(ref, () => ({
        scrollToOffset: (options: any) => {
          mockScrollToOffset(options);
          mockNativeScrollOffset = options.offset;
          props.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: options.offset } } });
        },
      }));
      mockReact.useEffect(() => {
        // FlashList measures its header before onLoad. Its initial index API adds
        // the first item offset (padding + header) to the supplied viewOffset.
        mockNativeScrollOffset = props.initialScrollIndex === 0
          ? props.contentContainerStyle.paddingTop + mockListHeaderHeight
            + (props.initialScrollIndexParams?.viewOffset ?? 0)
          : 0;
        props.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: mockNativeScrollOffset } } });
        props.onLoad?.({ elapsedTimeInMs: 1 });
      }, []);
      return mockReact.createElement(
        mockReact.Fragment,
        null,
        typeof props.ListHeaderComponent === 'function'
          ? mockReact.createElement(props.ListHeaderComponent)
          : props.ListHeaderComponent,
        props.data?.map((item: any, index: number) => mockReact.createElement(
          mockReact.Fragment,
          { key: props.keyExtractor?.(item, index) ?? index },
          props.renderItem({ item, index }),
        )),
        props.data?.length === 0
          ? (typeof props.ListEmptyComponent === 'function'
            ? mockReact.createElement(props.ListEmptyComponent)
            : props.ListEmptyComponent)
          : null,
        typeof props.ListFooterComponent === 'function'
          ? mockReact.createElement(props.ListFooterComponent)
          : props.ListFooterComponent,
      );
  }) };
});

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
  }),
}));

jest.mock('../../src/components/models/ModelsFilter', () => ({
  ModelsFilter: (props: any) => {
    mockLastModelsFilterProps = props;
    return null;
  },
}));

jest.mock('@/components/ui/box', () => ({
  Box: ({ children, ...props }: any) => {
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, props, children);
  },
}));

jest.mock('@/components/ui/button', () => ({
  Button: ({ children, onPress, ...props }: any) => {
    const mockReact = jest.requireActual('react');
    const { Pressable } = jest.requireActual('react-native');
    return mockReact.createElement(Pressable, { ...props, onPress }, children);
  },
  ButtonText: ({ children, ...props }: any) => {
    const mockReact = jest.requireActual('react');
    const { Text } = jest.requireActual('react-native');
    return mockReact.createElement(Text, props, children);
  },
}));

jest.mock('@/components/ui/ErrorReportSheet', () => ({
  ErrorReportSheet: () => {
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, { testID: 'models-error-report-sheet' });
  },
}));

jest.mock('@/components/ui/ModelCard', () => ({
  ModelCard: (props: any) => {
    mockModelCardPropsLog.push(props);
    return null;
  },
}));

jest.mock('@/components/ui/ModelWarmupBanner', () => ({
  MODEL_WARMUP_BANNER_RESERVED_HEIGHT: 0,
  ModelWarmupBanner: () => {
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, { testID: 'models-warmup-banner' });
  },
}));

jest.mock('@/components/ui/ModelParametersSheet', () => ({
  ModelParametersSheet: () => {
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, { testID: 'models-parameters-sheet' });
  },
}));

jest.mock('@/components/ui/ModelVariantPickerSheet', () => ({
  ModelVariantPickerSheet: (props: any) => {
    mockLastVariantPickerProps = props;
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, { testID: 'models-variant-picker-sheet' });
  },
}));

jest.mock('@/components/ui/ProjectorChoiceSheet', () => ({
  ProjectorChoiceSheet: (props: any) => {
    mockLastProjectorChoiceSheetProps = props;
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, { testID: 'models-projector-choice-sheet' });
  },
}));

const mockScrollUnderControls = jest.fn(() => false);
jest.mock('@/components/ui/ScreenShell', () => ({
  useScrollUnderCatalogControls: () => mockScrollUnderControls(),
  useAndroidLiquidGlassSceneRefresh: () => mockRequestGlassSceneRefresh,
  ScreenAndroidContentBlurTarget: ({ children, ...props }: any) => {
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, props, children);
  },
  ScreenBanner: ({ children, ...props }: any) => {
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, props, children);
  },
  ScreenCard: ({ children, ...props }: any) => {
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, props, children);
  },
  ScreenStack: ({ children, ...props }: any) => {
    const mockReact = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return mockReact.createElement(View, props, children);
  },
}));

jest.mock('@/components/ui/spinner', () => ({
  Spinner: () => null,
}));

jest.mock('@/components/ui/text', () => ({
  Text: ({ children, ...props }: any) => {
    const mockReact = jest.requireActual('react');
    const { Text } = jest.requireActual('react-native');
    return mockReact.createElement(Text, props, children);
  },
}));

jest.mock('@/hooks/useErrorReportSheetController', () => ({
  useErrorReportSheetController: () => ({
    openErrorReport: jest.fn(),
    sheetProps: {},
  }),
}));

jest.mock('@/hooks/useTabBarContentInset', () => ({
  useTabListInsets: () => ({
    tabBarInset: 100,
    paddingBottom: mockScrollUnderControls() ? 100 : 0,
    marginBottom: mockScrollUnderControls() ? 0 : 100,
    paddingTop: 0,
  }),
}));

jest.mock('@/hooks/useLLMEngine', () => ({
  useLLMEngine: () => ({
    loadModel: jest.fn(),
    unloadModel: jest.fn(),
    state: {
      activeModelId: null,
      lastError: null,
      loadProgress: 0,
      status: 'idle',
    },
  }),
}));

jest.mock('@/hooks/useModelParametersSheetController', () => ({
  useModelParametersSheetController: () => ({
    openModelParameters: jest.fn(),
    sheetProps: {},
  }),
}));

jest.mock('@/hooks/useModelDownload', () => ({
  useModelDownload: () => ({
    cancelDownload: jest.fn(),
    startDownload: jest.fn(),
  }),
}));

jest.mock('@/hooks/useModelRegistryRevision', () => ({
  useModelRegistryRevision: () => 0,
}));

jest.mock('@/hooks/useModelActions', () => ({
  useModelActions: (input: any) => {
    mockUseModelActionsInput = input;
    return {
    cancelDownload: jest.fn(),
    handleDelete: jest.fn(),
    handleDownload: mockHandleDownload,
    handleLoad: jest.fn(),
    handleUnload: jest.fn(),
    openChat: jest.fn(),
    openModelDetails: mockOpenModelDetails,
    openModelPage: mockOpenModelPage,
    openTokenSettings: jest.fn(),
    };
  },
}));

jest.mock('@/hooks/useModelsCatalogData', () => ({
  useModelsCatalogData: jest.fn(),
}));

jest.mock('@/services/ModelCatalogService', () => ({
  modelCatalogService: {
    reestimateSelection: (model: ModelMetadata) => mockReestimateSelection(model),
  },
}));

jest.mock('@/services/LocalStorageRegistry', () => ({
  registry: {
    getModel: jest.fn(() => mockRegistryModel),
    getModels: jest.fn(() => []),
    updateModel: (model: ModelMetadata) => mockRegistryUpdateModel(model),
  },
}));

jest.mock('@/services/LLMEngineService', () => ({
  llmEngineService: {
    clearLastModelLoadError: jest.fn(),
    getLastModelLoadError: jest.fn(() => null),
  },
}));

jest.mock('@/services/PerformanceMonitor', () => ({
  performanceMonitor: {
    mark: jest.fn(),
  },
}));

jest.mock('@/store/downloadStore', () => {
  const useDownloadStoreMock = jest.fn((selector: any) => selector({ queue: mockDownloadQueue }));
  (useDownloadStoreMock as any).getState = () => ({ queue: mockDownloadQueue });
  return {
    useDownloadStore: useDownloadStoreMock,
  };
});

jest.mock('@/store/modelsStore', () => {
  const actual = jest.requireActual('@/store/modelsStore');
  return {
    ...actual,
    useModelsStore: jest.fn(),
  };
});

function createCatalogData(nextCursor: string | null, handleLoadMore: jest.Mock) {
  return {
    models: [],
    loading: false,
    isRefreshing: false,
    isFetchingMore: false,
    hasMore: true,
    nextCursor,
    warningMessage: null,
    loadMoreError: null,
    hasTokenConfigured: false,
    isTokenStateHydrated: true,
    sessionIdentity: `session:${nextCursor ?? 'none'}`,
    dataSessionIdentity: `session:${nextCursor ?? 'none'}`,
    handleLoadMore,
    handlePullToRefresh: jest.fn(),
    handleCatalogScrollBeginDrag: jest.fn(),
    refreshDownloadedModels: jest.fn(),
    requestCatalogRefresh: jest.fn(),
  };
}

function createDeferredLoadMore() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createModel(overrides: Partial<ModelMetadata> = {}): ModelMetadata {
  return {
    id: 'org/model',
    name: 'Model',
    author: 'org',
    size: 4_000_000_000,
    downloadUrl: 'https://huggingface.co/org/model/resolve/main/model.Q4_K_M.gguf',
    resolvedFileName: 'model.Q4_K_M.gguf',
    activeVariantId: 'model.Q4_K_M.gguf',
    fitsInRam: true,
    memoryFitDecision: 'fits_low_confidence',
    memoryFitConfidence: 'medium',
    accessState: ModelAccessState.PUBLIC,
    isGated: false,
    isPrivate: false,
    lifecycleStatus: LifecycleStatus.AVAILABLE,
    downloadProgress: 0,
    variants: [
      {
        variantId: 'model.Q4_K_M.gguf',
        fileName: 'model.Q4_K_M.gguf',
        quantizationLabel: 'Q4_K_M',
        size: 4_000_000_000,
        ramFit: 'fits_low_confidence',
        ramFitConfidence: 'medium',
      },
      {
        variantId: 'model.Q8_0.gguf',
        fileName: 'model.Q8_0.gguf',
        quantizationLabel: 'Q8_0',
        size: 8_000_000_000,
        ramFit: 'likely_oom',
        ramFitConfidence: 'medium',
      },
    ],
    ...overrides,
  };
}

function createProjectorCandidate(id: string, fileName: string) {
  return {
    id,
    ownerModelId: 'org/model',
    repoId: 'org/model',
    fileName,
    downloadUrl: `https://huggingface.co/org/model/resolve/main/${fileName}`,
    size: 512,
    lifecycleStatus: 'available' as const,
    matchStatus: 'ambiguous' as const,
  };
}

function setModelsStoreState(filters: ModelFilterCriteria = defaultFilters, discoveryMode: 'full' | 'guided' = 'full') {
  (useModelsStore as unknown as jest.Mock).mockReturnValue({
    tabPreferences: {
      all: {
        filters,
        sort: defaultSort,
        discoveryMode,
      },
      downloaded: {
        filters: {
          fitsInRamOnly: false,
          noTokenRequiredOnly: false,
          sizeRanges: [],
        },
        sort: {
          field: 'name',
          direction: 'asc',
        },
        discoveryMode: 'full',
      },
    },
    applyDiscoveryPreset: jest.fn(),
    clearFilters: jest.fn(),
    setFitsInRamOnly: jest.fn(),
    setNoTokenRequiredOnly: jest.fn(),
    setSort: jest.fn(),
    showFullCatalog: jest.fn(),
    syncDiscoveryTokenState: jest.fn(),
    toggleSizeRange: jest.fn(),
  });
}

describe('ModelsList', () => {
  const mockUseModelsCatalogData = useModelsCatalogData as jest.MockedFunction<typeof useModelsCatalogData>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockLastFlashListProps = null;
    mockNativeScrollOffset = 0;
    mockListHeaderHeight = 0;
    mockModelCardPropsLog = [];
    mockLastVariantPickerProps = null;
    mockLastProjectorChoiceSheetProps = null;
    mockLastModelsFilterProps = null;
    mockDownloadQueue = [];
    mockOpenModelDetails = jest.fn();
    mockOpenModelPage = jest.fn();
    mockUseModelActionsInput = null;
    mockHandleDownload = jest.fn();
    mockRegistryModel = undefined;
    (registry.getModel as jest.Mock).mockImplementation(() => mockRegistryModel);
    (registry.getModels as jest.Mock).mockReturnValue([]);
    mockRegistryUpdateModel = jest.fn((model: ModelMetadata) => {
      mockRegistryModel = model;
    });
    setModelsStoreState();
  });

  it.each(['all', 'downloaded'] as const)('keeps only chat models on the %s tab', activeTab => {
    const local = { lifecycleStatus: LifecycleStatus.DOWNLOADED, localPath: 'model.gguf' };
    const chat = createModel({ ...local, id: 'org/chat' });
    const resource = createModel({ ...local, id: 'org/Qwen3-Embedding', tags: ['feature-extraction'] });
    const voice = createModel({ ...local, id: 'org/OuteTTS-1.0' });
    const recognition = createModel({ ...local, id: 'org/voice', pipelineTag: 'automatic-speech-recognition' });
    const adapter = createModel({ ...local, id: 'org/adapter', resolvedFileName: 'model-LoRA-r2-F16.gguf' });
    const models = [chat, resource, voice, recognition, adapter];
    (registry.getModels as jest.Mock).mockReturnValue(models);
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, jest.fn()), hasMore: false, models,
    } as any);
    render(<ModelsList activeTab={activeTab} searchQuery="" />);
    expect(mockLastFlashListProps.data.map((model: ModelMetadata) => model.id)).toEqual(['org/chat']);
  });

  it.each([false, true])('summarizes the active memory and token filters and can clear them (token %s)', hasTokenConfigured => {
    setModelsStoreState(defaultFilters, 'guided');
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, jest.fn()), hasMore: false, hasTokenConfigured, models: [createModel()],
    } as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="" />);
    const key = hasTokenConfigured ? 'models.guidedDiscoveryWithToken' : 'models.guidedDiscoveryWithoutToken';
    expect(screen.getByText(key)).toBeTruthy();
    const { showFullCatalog } = (useModelsStore as unknown as jest.Mock).mock.results[0].value;
    fireEvent.press(screen.getByTestId('models-clear-guided-filters'));
    expect(showFullCatalog).toHaveBeenCalledTimes(1);
  });

  it('offers one filter reset and keeps looking in place when guided results do not fit', async () => {
    setModelsStoreState(defaultFilters, 'guided');
    const more = jest.fn();
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData('https://huggingface.co/api/models?cursor=page-2', more),
      models: [
        createModel({ variants: undefined, memoryFitDecision: 'likely_oom', fitsInRam: false }),
        createModel({ id: 'org/NeuTTS' }),
      ],
    } as any);
    const view = render(<ModelsList activeTab="all" searchQuery="" onOpenFeatureSettings={jest.fn()} />);
    expect(view.getByTestId('models-clear-guided-filters')).toBeTruthy();
    expect(view.queryByText('models.clearFilters')).toBeNull();
    expect(view.queryByText('models.chatCatalogHint')).toBeNull();
    expect(view.getByText('models.noMatchesOnLoadedPages')).toBeTruthy();
    expect(view.getByTestId('models-load-more')).toHaveTextContent('models.findMore');
    expect(more).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('models-load-more')); });
    expect(more).toHaveBeenCalledTimes(1);
    expect(more).toHaveBeenCalledWith('manual');
  });

  it('offers the relevant settings on an empty search without showing a helper as a chat option', () => {
    const open = jest.fn();
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, jest.fn()), hasMore: false,
      models: [createModel({ id: 'org/Qwen3-Embedding' })],
    } as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="embedding" onOpenFeatureSettings={open} />);
    expect(mockLastFlashListProps.data).toEqual([]);
    expect(screen.getByText('models.chatCatalogHint')).toBeTruthy();
    expect(screen.queryByText('No models found')).toBeNull();
    expect(screen.queryByTestId('models-settings-speech')).toBeNull();
    fireEvent.press(screen.getByTestId('models-settings-document-search'));
    expect(open).toHaveBeenCalledWith('/document-search');
  });

  it('distinguishes installed feature files from an empty library or an unmatched local query', () => {
    const local = { lifecycleStatus: LifecycleStatus.DOWNLOADED, localPath: 'e5.gguf' };
    (registry.getModels as jest.Mock).mockReturnValue([
      createModel({ ...local, id: 'org/multilingual-e5-small', name: 'Multilingual E5 Small' }),
      createModel({ ...local, id: 'org/OuteTTS-1.0', name: 'OuteTTS', localPath: 'voice.gguf' }),
    ]);
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, jest.fn()), models: [], hasMore: false,
    } as any);
    const open = jest.fn();
    const list = (query: string) => (
      <ModelsList activeTab="downloaded" searchQuery={query} onOpenFeatureSettings={open} />
    );
    const screen = render(list(''));
    expect(screen.queryByText('models.emptyDownloadedTitle')).toBeNull();
    expect(screen.getByTestId('models-settings-speech')).toBeTruthy();
    expect(screen.getByTestId('models-settings-document-search')).toBeTruthy();

    screen.rerender(list(' E5 '));
    expect(screen.getByText('models.chatCatalogHint')).toBeTruthy();
    expect(screen.queryByText('No models found')).toBeNull();
    expect(screen.queryByTestId('models-settings-speech')).toBeNull();
    fireEvent.press(screen.getByTestId('models-settings-document-search'));
    expect(open).toHaveBeenCalledWith('/document-search');

    screen.rerender(list('missing'));
    expect(screen.queryByText('models.chatCatalogHint')).toBeNull();
    expect(screen.getByText('No models found')).toBeTruthy();
  });

  it('reads a buffered page when the only visible results are speech models and filters are off', async () => {
    setModelsStoreState({ fitsInRamOnly: false, noTokenRequiredOnly: false, sizeRanges: [] });
    const more = jest.fn();
    const open = jest.fn();
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData('catalog-buffer:0:1', more), models: [createModel({ id: 'org/NeuTTS' })],
    } as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="tts" onOpenFeatureSettings={open} />);
    await act(async () => { await Promise.resolve(); });
    expect(more).toHaveBeenCalledTimes(1);
    expect(more).toHaveBeenCalledWith('manual');
    expect(screen.queryByText('models.noMatchesOnLoadedPages')).toBeNull();
    fireEvent.press(screen.getByTestId('models-settings-speech'));
    expect(open).toHaveBeenCalledWith('/speech');
  });

  it('refreshes Glass when a populated catalog becomes an empty search result', () => {
    const catalog = {
      ...createCatalogData(null, jest.fn()),
      hasMore: false,
      models: [createModel()],
    };
    mockUseModelsCatalogData.mockReturnValue(catalog as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="" />);
    mockRequestGlassSceneRefresh.mockClear();

    mockUseModelsCatalogData.mockReturnValue({
      ...catalog,
      sessionIdentity: 'empty-search',
      loading: true,
    } as any);
    screen.rerender(<ModelsList activeTab="all" searchQuery="no-match" />);
    expect(mockRequestGlassSceneRefresh).toHaveBeenCalled();
    mockRequestGlassSceneRefresh.mockClear();

    mockUseModelsCatalogData.mockReturnValue({
      ...catalog,
      sessionIdentity: 'empty-search',
      dataSessionIdentity: 'empty-search',
      models: [],
    } as any);
    screen.rerender(<ModelsList activeTab="all" searchQuery="no-match" />);
    expect(mockLastFlashListProps.data).toEqual([]);
    expect(mockRequestGlassSceneRefresh).toHaveBeenCalled();
  });

  it('guides an empty Downloaded tab to All Models while preserving search and filter hints', () => {
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, jest.fn()),
      hasMore: false,
    } as any);
    const screen = render(<ModelsList activeTab="downloaded" searchQuery="" />);
    expect(screen.getByText('models.emptyDownloadedTitle')).toBeTruthy();
    expect(screen.getByText('models.emptyDownloadedHint')).toBeTruthy();
    expect(screen.queryByText('models.emptySearchHint')).toBeNull();

    screen.rerender(<ModelsList activeTab="downloaded" searchQuery="no-match" />);
    expect(screen.getByText('models.emptySearchHint')).toBeTruthy();
    expect(screen.queryByText('models.emptyDownloadedTitle')).toBeNull();

    const store = (useModelsStore as unknown as jest.Mock).mock.results.at(-1)?.value;
    (useModelsStore as unknown as jest.Mock).mockReturnValue({
      ...store,
      tabPreferences: {
        ...store.tabPreferences,
        downloaded: {
          ...store.tabPreferences.downloaded,
          filters: { ...defaultFilters, fitsInRamOnly: true },
        },
      },
    });
    screen.rerender(<ModelsList activeTab="downloaded" searchQuery="" />);
    expect(screen.getByText('models.emptyFiltered')).toBeTruthy();
    expect(screen.queryByText('models.emptyDownloadedHint')).toBeNull();
  });

  it('searches downloaded and queued models by name or ID and restores the list on clear', () => {
    const local = createModel({ id: 'org/a', name: 'Small Phi', lifecycleStatus: LifecycleStatus.DOWNLOADED });
    const queued = createModel({ id: 'another/qwen', name: 'Large', lifecycleStatus: LifecycleStatus.QUEUED });
    mockDownloadQueue = [queued];
    (registry.getModels as jest.Mock).mockReturnValue([local]);
    const catalog = createCatalogData(null, jest.fn());
    mockUseModelsCatalogData.mockReturnValue({ ...catalog, hasMore: false } as any);

    const screen = render(<ModelsList activeTab="downloaded" searchQuery=" PHI " />);
    expect(mockLastFlashListProps.data).toMatchObject([{ id: local.id }]);
    screen.rerender(<ModelsList activeTab="downloaded" searchQuery="Another/Q" />);
    expect(mockLastFlashListProps.data).toMatchObject([{ id: queued.id }]);
    screen.rerender(<ModelsList activeTab="downloaded" searchQuery="none" />);
    expect(screen.getByText('models.emptySearchHint')).toBeTruthy();
    screen.rerender(<ModelsList activeTab="downloaded" searchQuery="" />);
    expect(mockLastFlashListProps.data).toHaveLength(2);
    expect(screen.queryByText('models.emptySearchHint')).toBeNull();
    expect(catalog.handleLoadMore).not.toHaveBeenCalled();
  });

  it('offers a refresh instead of a false empty result when the first page failed', () => {
    const catalog = createCatalogData(null, jest.fn());
    mockUseModelsCatalogData.mockReturnValue({ ...catalog, hasMore: false, warningMessage: 'Offline' } as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="" />);
    expect(screen.getByText('Offline')).toBeTruthy();
    expect(screen.queryByText('No models found')).toBeNull();
    expect(screen.queryByText('models.clearFilters')).toBeNull();
    fireEvent.press(screen.getByText('common.retry'));
    expect(catalog.handlePullToRefresh).toHaveBeenCalledTimes(1);
    expect(catalog.handleLoadMore).not.toHaveBeenCalled();
  });

  it('distinguishes a filtered page with more results available from an exhausted search', () => {
    const catalog = createCatalogData('https://huggingface.co/api/models?cursor=page-2', jest.fn());
    const models = [createModel({ variants: undefined, memoryFitDecision: 'likely_oom', fitsInRam: false })];
    mockUseModelsCatalogData.mockReturnValue({ ...catalog, models } as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="model" />);
    expect(screen.getByText('models.noMatchesOnLoadedPages')).toBeTruthy();
    expect(screen.queryByText('No models found')).toBeNull();
    expect(screen.getByTestId('models-load-more')).toBeTruthy();
    expect(catalog.handleLoadMore).not.toHaveBeenCalled();

    mockUseModelsCatalogData.mockReturnValue({ ...catalog, models, isFetchingMore: true } as any);
    screen.rerender(<ModelsList activeTab="all" searchQuery="model" />);
    expect(screen.queryByText('models.noMatchesOnLoadedPages')).toBeNull();
    expect(screen.queryByText('models.clearFilters')).toBeNull();

    mockUseModelsCatalogData.mockReturnValue({ ...catalog, models, nextCursor: null, hasMore: false } as any);
    screen.rerender(<ModelsList activeTab="all" searchQuery="model" />);
    expect(screen.getByText('No models found')).toBeTruthy();
    expect(screen.getByText('models.clearFilters')).toBeTruthy();
    expect(screen.queryByTestId('models-load-more')).toBeNull();
  });

  it('refreshes Glass for locally filtered empty results without refreshing every metadata update', () => {
    const catalog = {
      ...createCatalogData(null, jest.fn()),
      hasMore: false,
      models: [createModel()],
    };
    mockUseModelsCatalogData.mockReturnValue(catalog as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="" />);
    mockRequestGlassSceneRefresh.mockClear();

    mockUseModelsCatalogData.mockReturnValue({
      ...catalog,
      models: [createModel({ downloadProgress: 0.5 })],
    } as any);
    screen.rerender(<ModelsList activeTab="all" searchQuery="" />);
    expect(mockRequestGlassSceneRefresh).not.toHaveBeenCalled();

    setModelsStoreState({ ...defaultFilters, sizeRanges: ['small'] });
    screen.rerender(<ModelsList activeTab="all" searchQuery="" />);
    expect(mockLastFlashListProps.data).toEqual([]);
    expect(mockRequestGlassSceneRefresh).toHaveBeenCalledTimes(1);
    mockRequestGlassSceneRefresh.mockClear();

    setModelsStoreState();
    screen.rerender(<ModelsList activeTab="all" searchQuery="" />);
    expect(mockLastFlashListProps.data).toHaveLength(1);
    expect(mockRequestGlassSceneRefresh).toHaveBeenCalledTimes(1);
  });

  it('does not auto-fill filtered catalog results from a network cursor', async () => {
    const handleLoadMore = jest.fn();
    mockUseModelsCatalogData.mockReturnValue(createCatalogData(
      'https://huggingface.co/api/models?cursor=page-2',
      handleLoadMore,
    ) as any);

    render(<ModelsList activeTab="all" searchQuery="phi" />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(handleLoadMore).not.toHaveBeenCalled();
  });

  it('auto-fills filtered catalog results from a buffered cursor', async () => {
    const handleLoadMore = jest.fn();
    mockUseModelsCatalogData.mockReturnValue(createCatalogData('catalog-buffer:0:1', handleLoadMore) as any);

    render(<ModelsList activeTab="all" searchQuery="phi" />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(handleLoadMore).toHaveBeenCalledTimes(1);
    expect(handleLoadMore).toHaveBeenCalledWith('manual');
  });

  it('continues a manual filtered load across network cursors until a visible page is filled', async () => {
    const firstRequest = createDeferredLoadMore();
    const secondRequest = createDeferredLoadMore();
    const handleLoadMore = jest.fn()
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(secondRequest.promise);
    const sessionIdentity = 'session:fits-in-ram';
    const createResult = (count: number, nextCursor: string) => ({
      ...createCatalogData(nextCursor, handleLoadMore),
      sessionIdentity,
      dataSessionIdentity: sessionIdentity,
      models: Array.from({ length: count }, (_, index) => createModel({
        id: `org/fit-${index + 1}`,
        name: `Fit ${index + 1}`,
      })),
    });
    mockUseModelsCatalogData.mockReturnValue(createResult(
      1,
      'https://huggingface.co/api/models?cursor=page-2',
    ) as any);

    const screen = render(<ModelsList activeTab="all" searchQuery="phi" />);

    fireEvent.press(screen.getByTestId('models-load-more'));
    expect(handleLoadMore).toHaveBeenCalledTimes(1);
    expect(handleLoadMore).toHaveBeenLastCalledWith('manual');

    mockUseModelsCatalogData.mockReturnValue(createResult(
      2,
      'https://huggingface.co/api/models?cursor=page-3',
    ) as any);
    await act(async () => {
      screen.rerender(<ModelsList activeTab="all" searchQuery="phi" />);
      firstRequest.resolve();
      await Promise.resolve();
    });

    expect(handleLoadMore).toHaveBeenCalledTimes(2);
    expect(handleLoadMore).toHaveBeenLastCalledWith('manual');

    mockUseModelsCatalogData.mockReturnValue(createResult(
      9,
      'https://huggingface.co/api/models?cursor=page-4',
    ) as any);
    await act(async () => {
      screen.rerender(<ModelsList activeTab="all" searchQuery="phi" />);
      secondRequest.resolve();
      await Promise.resolve();
    });

    expect(handleLoadMore).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBeFalsy();
  });

  it('bounds manual filtered network fill when consecutive pages add no matching models', async () => {
    const requests = Array.from({ length: 4 }, createDeferredLoadMore);
    const handleLoadMore = jest.fn();
    requests.forEach((request) => handleLoadMore.mockReturnValueOnce(request.promise));
    const sessionIdentity = 'session:sparse-fit-results';
    const fittingModel = createModel({ id: 'org/only-fit', name: 'Only fit' });
    const createResult = (page: number) => ({
      ...createCatalogData(`https://huggingface.co/api/models?cursor=page-${page}`, handleLoadMore),
      sessionIdentity,
      dataSessionIdentity: sessionIdentity,
      models: [fittingModel],
    });
    mockUseModelsCatalogData.mockReturnValue(createResult(2) as any);

    const screen = render(<ModelsList activeTab="all" searchQuery="phi" />);

    fireEvent.press(screen.getByTestId('models-load-more'));
    expect(handleLoadMore).toHaveBeenCalledTimes(1);

    for (let page = 3; page <= 6; page += 1) {
      mockUseModelsCatalogData.mockReturnValue(createResult(page) as any);
      await act(async () => {
        screen.rerender(<ModelsList activeTab="all" searchQuery="phi" />);
        requests[page - 3].resolve();
        await Promise.resolve();
      });
    }

    expect(handleLoadMore).toHaveBeenCalledTimes(4);
    expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBeFalsy();
  });

  it('unlocks retry after a fast failed request without a fetching render, including the same error twice', async () => {
    const handleLoadMore = jest.fn();
    let catalogData = {
      ...createCatalogData('https://huggingface.co/api/models?cursor=page-2', handleLoadMore),
      loadMoreError: null as string | null,
    };
    mockUseModelsCatalogData.mockImplementation(() => catalogData as any);
    handleLoadMore.mockImplementation(async () => {
      catalogData = { ...catalogData, loadMoreError: 'Offline' };
    });
    const screen = render(<ModelsList activeTab="all" searchQuery="phi" />);

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await act(async () => {
        fireEvent.press(screen.getByTestId('models-load-more'));
      });
      expect(handleLoadMore).toHaveBeenCalledTimes(attempt);
      expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBeFalsy();
      expect(screen.getByText('Retry')).toBeTruthy();
      expect(catalogData.isFetchingMore).toBe(false);
    }
  });

  it('keeps retry pending despite an old error and continues after its own successful request', async () => {
    const request = createDeferredLoadMore();
    const nextRequest = createDeferredLoadMore();
    const handleLoadMore = jest.fn()
      .mockReturnValueOnce(request.promise)
      .mockReturnValueOnce(nextRequest.promise);
    const catalogData = {
      ...createCatalogData('https://huggingface.co/api/models?cursor=page-2', handleLoadMore),
      loadMoreError: 'Offline',
    };
    mockUseModelsCatalogData.mockReturnValue(catalogData as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="phi" />);

    fireEvent.press(screen.getByTestId('models-load-more'));
    await act(async () => {
      screen.rerender(<ModelsList activeTab="all" searchQuery="phi" />);
    });
    expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBe(true);
    expect(handleLoadMore).toHaveBeenCalledTimes(1);

    mockUseModelsCatalogData.mockReturnValue({
      ...catalogData,
      nextCursor: 'https://huggingface.co/api/models?cursor=page-3',
      loadMoreError: null,
    } as any);
    await act(async () => {
      request.resolve();
    });
    expect(handleLoadMore).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBe(true);

    await act(async () => {
      nextRequest.resolve();
    });
    expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBeFalsy();
  });

  it.each(['filters', 'tab'] as const)('ignores stale completion after changing %s and starting a new batch', async (change) => {
    const staleRequest = createDeferredLoadMore();
    const currentRequest = createDeferredLoadMore();
    const handleLoadMore = jest.fn()
      .mockReturnValueOnce(staleRequest.promise)
      .mockReturnValueOnce(currentRequest.promise);
    const catalogData = createCatalogData('https://huggingface.co/api/models?cursor=page-2', handleLoadMore);
    mockUseModelsCatalogData.mockReturnValue(catalogData as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="phi" />);
    fireEvent.press(screen.getByTestId('models-load-more'));

    if (change === 'tab') {
      mockUseModelsCatalogData.mockReturnValue({
        ...catalogData,
        sessionIdentity: 'downloaded-session',
      } as any);
      screen.rerender(<ModelsList activeTab="downloaded" searchQuery="phi" />);
      mockUseModelsCatalogData.mockReturnValue(catalogData as any);
    } else {
      setModelsStoreState({ ...defaultFilters, noTokenRequiredOnly: true });
      mockUseModelsCatalogData.mockReturnValue({
        ...catalogData,
        sessionIdentity: 'new-filter-session',
        dataSessionIdentity: 'new-filter-session',
      } as any);
    }
    screen.rerender(<ModelsList activeTab="all" searchQuery="phi" />);
    expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBeFalsy();
    fireEvent.press(screen.getByTestId('models-load-more'));
    expect(handleLoadMore).toHaveBeenCalledTimes(2);

    await act(async () => {
      staleRequest.resolve();
    });
    expect(handleLoadMore).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBe(true);

    await act(async () => {
      currentRequest.resolve();
    });
    expect(screen.getByTestId('models-load-more').props.accessibilityState.disabled).toBeFalsy();
  });

  it.each([
    { savedOffset: 720, headerHeight: 0 },
    { savedOffset: 720, headerHeight: 120 },
    { savedOffset: 64, headerHeight: 0 },
    { savedOffset: 64, headerHeight: 120 },
  ])('restores absolute offset $savedOffset with list header $headerHeight after visiting Downloaded', ({ savedOffset, headerHeight }) => {
    mockListHeaderHeight = headerHeight;
    if (headerHeight > 0) {
      setModelsStoreState(defaultFilters, 'guided');
    }
    const handleLoadMore = jest.fn();
    const catalogScrollSnapshotRef = { current: null };
    const allCatalogData = {
      ...createCatalogData(null, handleLoadMore),
      sessionIdentity: 'all::phi::fits',
      dataSessionIdentity: 'all::phi::fits',
      models: Array.from({ length: 12 }, (_, index) => createModel({
        id: `org/model-${index + 1}`,
        name: `Model ${index + 1}`,
      })),
    };
    const downloadedCatalogData = {
      ...createCatalogData(null, handleLoadMore),
      sessionIdentity: 'downloaded::phi',
      dataSessionIdentity: 'downloaded::phi',
      hasMore: false,
    };
    mockUseModelsCatalogData.mockReturnValue(allCatalogData as any);

    const screen = render(
      <ModelsList
        activeTab="all"
        searchQuery="phi"
        catalogScrollSnapshotRef={catalogScrollSnapshotRef}
      />,
    );

    act(() => {
      mockLastFlashListProps.onScroll({
        nativeEvent: { contentOffset: { x: 0, y: savedOffset } },
      });
    });

    mockUseModelsCatalogData.mockReturnValue(downloadedCatalogData as any);
    act(() => {
      screen.rerender(
        <ModelsList
          activeTab="downloaded"
          searchQuery="phi"
          catalogScrollSnapshotRef={catalogScrollSnapshotRef}
        />,
      );
    });

    mockUseModelsCatalogData.mockReturnValue(allCatalogData as any);
    act(() => {
      screen.rerender(
        <ModelsList
          activeTab="all"
          searchQuery="phi"
          catalogScrollSnapshotRef={catalogScrollSnapshotRef}
        />,
      );
    });

    expect(mockNativeScrollOffset).toBe(savedOffset);
    expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: savedOffset, animated: false });
    expect(catalogScrollSnapshotRef.current).toEqual({ sessionIdentity: 'all::phi::fits', offset: savedOffset });

    act(() => {
      mockLastFlashListProps.onLoad({ elapsedTimeInMs: 2 });
      mockLastFlashListProps.onScroll({ nativeEvent: { contentOffset: { x: 0, y: savedOffset + 50 } } });
    });
    expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
    expect(catalogScrollSnapshotRef.current).toEqual({ sessionIdentity: 'all::phi::fits', offset: savedOffset + 50 });

    mockUseModelsCatalogData.mockReturnValue(downloadedCatalogData as any);
    screen.rerender(<ModelsList activeTab="downloaded" searchQuery="phi" catalogScrollSnapshotRef={catalogScrollSnapshotRef} />);
    mockUseModelsCatalogData.mockReturnValue(allCatalogData as any);
    screen.rerender(<ModelsList activeTab="all" searchQuery="phi" catalogScrollSnapshotRef={catalogScrollSnapshotRef} />);
    expect(mockNativeScrollOffset).toBe(savedOffset + 50);
  });

  it('does not carry an All Models scroll offset into a different catalog session', () => {
    const handleLoadMore = jest.fn();
    const createSessionData = (sessionIdentity: string) => ({
      ...createCatalogData(null, handleLoadMore),
      sessionIdentity,
      dataSessionIdentity: sessionIdentity,
      models: [createModel({ id: `org/${sessionIdentity}` })],
    });
    mockUseModelsCatalogData.mockReturnValue(createSessionData('all::phi::fits') as any);

    const screen = render(<ModelsList activeTab="all" searchQuery="phi" />);

    act(() => {
      mockLastFlashListProps.onScroll({
        nativeEvent: { contentOffset: { x: 0, y: 540 } },
      });
    });

    mockUseModelsCatalogData.mockReturnValue(createSessionData('downloaded::phi') as any);
    act(() => {
      screen.rerender(<ModelsList activeTab="downloaded" searchQuery="phi" />);
    });

    mockUseModelsCatalogData.mockReturnValue(createSessionData('all::llama::fits') as any);
    act(() => {
      screen.rerender(<ModelsList activeTab="all" searchQuery="llama" />);
    });
    expect(mockLastFlashListProps.initialScrollIndex).toBeUndefined();
    expect(mockLastFlashListProps.initialScrollIndexParams).toBeUndefined();
    expect(mockNativeScrollOffset).toBe(0);
    expect(mockScrollToOffset).not.toHaveBeenCalled();
  });

  it('does not render models from the previous tab while the new catalog session is loading', () => {
    const handleLoadMore = jest.fn();
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      sessionIdentity: 'downloaded::',
      dataSessionIdentity: 'all::',
      models: [createModel({ id: 'org/previous-all-model' })],
    } as any);

    render(<ModelsList activeTab="downloaded" searchQuery="" />);

    expect(mockLastFlashListProps).toBeNull();
    expect(mockModelCardPropsLog).toEqual([]);
  });

  it.each([
    ['standalone', undefined, 152],
    ['routed', 136, 136],
  ] as const)('reserves only additional trigger height when the %s catalog wraps', (_, offset, base) => {
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, jest.fn()),
      models: [createModel()],
    } as any);
    const screen = render(
      <ModelsList
        activeTab="all"
        searchQuery=""
        catalogContentTopOffset={offset}
        renderContentContainer={offset == null ? undefined : (content, controls) => <>{controls}{content}</>}
      />,
    );

    for (const [height, expected] of [[36, base], [52, base + 16], [0, base + 16], [36, base], [32, base]]) {
      act(() => {
        mockLastModelsFilterProps.onTriggerRowLayout({ nativeEvent: { layout: { height } } });
      });
      const viewport = screen.getByTestId('models-list-viewport');
      expect(viewport.props.style.marginBottom).toBe(100);
      expect(mockLastFlashListProps.contentContainerStyle.paddingBottom).toBe(24);
      expect(viewport.props.className).toContain('overflow-hidden');
      expect(viewport.props.style.marginTop).toBe(expected - 4);
      expect(mockLastFlashListProps.contentContainerStyle.paddingTop).toBe(4);
      expect(mockLastFlashListProps.progressViewOffset).toBe(4);
    }
  });

  it.each([false, true])('bounds panels by the visible list on resize (live glass %s)', (live) => {
    mockUseModelsCatalogData.mockReturnValue({ ...createCatalogData(null, jest.fn()), models: [createModel()] } as any);
    mockScrollUnderControls.mockReturnValue(live);
    try {
      const screen = render(<ModelsList activeTab="all" searchQuery="" />);
      // Opaque lists already exclude the header and navigation bar via margins.
      for (const space of [340, 74, 0, 215]) {
        const height = live ? space + 152 + 100 : space + 4;
        fireEvent(screen.getByTestId('models-list-viewport'), 'layout', { nativeEvent: { layout: { height } } });
        expect(mockLastModelsFilterProps.availableHeight).toBe(space);
      }
    } finally {
      mockScrollUnderControls.mockReturnValue(false);
    }
  });

  it('retains a real scrolling backdrop for the controls when live effects are available', () => {
    mockUseModelsCatalogData.mockReturnValue({ ...createCatalogData(null, jest.fn()), models: [createModel()] } as any);
    mockScrollUnderControls.mockReturnValue(true);
    try {
      const screen = render(<ModelsList activeTab="all" searchQuery="" />);
      expect(screen.getByTestId('models-list-viewport').props.style.marginTop).toBe(0);
      expect(screen.getByTestId('models-list-viewport').props.style.marginBottom).toBe(0);
      expect(mockLastFlashListProps.contentContainerStyle.paddingBottom).toBe(124);
      expect(mockLastFlashListProps.contentContainerStyle.paddingTop).toBe(152);
      expect(mockLastFlashListProps.progressViewOffset).toBe(152);
    } finally {
      mockScrollUnderControls.mockReturnValue(false);
    }
  });

  it('keeps Android glass overlays outside the provided full-screen blur target', async () => {
    const handleLoadMore = jest.fn();
    const androidBlurTargetRef = React.createRef<any>();
    const renderContentContainer = jest.fn((content, floatingControls) => (
      <View testID="external-catalog-content-container">
        {content}
        {floatingControls}
      </View>
    ));
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel()],
    } as any);

    const { getByTestId, queryByTestId } = render(
      <ModelsList
        activeTab="all"
        searchQuery="phi"
        androidContentBlurTargetRef={androidBlurTargetRef}
        renderContentContainer={renderContentContainer}
      />,
    );

    expect(renderContentContainer).toHaveBeenCalledTimes(1);
    expect(getByTestId('external-catalog-content-container')).toBeTruthy();
    expect(queryByTestId('models-warmup-content-blur-target')).toBeNull();
    expect(mockLastModelsFilterProps.androidContentBlurTargetRef).toBe(androidBlurTargetRef);
    expect(getByTestId('models-floating-filter-row').props.className)
      .toBe('min-h-9');
    expect(mockLastFlashListProps.contentContainerStyle).toMatchObject({
      flexGrow: 1,
      paddingTop: 4,
    });
    expect(getByTestId('models-list-viewport').props.style.marginTop).toBe(148);
    expect(mockLastFlashListProps.progressViewOffset).toBe(4);
    [
      'models-warmup-banner',
      'models-parameters-sheet',
      'models-variant-picker-sheet',
      'models-projector-choice-sheet',
      'models-error-report-sheet',
    ].forEach((testID) => {
      expect(hasAncestorWithTestId(getByTestId(testID), 'external-catalog-content-container')).toBe(false);
    });

    act(() => {
      mockModelCardPropsLog.at(-1)?.onOpenVariantSelector('org/model');
    });

    expect(mockLastVariantPickerProps.androidContentBlurTargetRef).toBe(androidBlurTargetRef);
  });

  it('reuses the list registry snapshot when the point lookup would return a different clone', () => {
    const handleLoadMore = jest.fn();
    const catalogModel = createModel();
    const listLocalModel = createModel({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      downloadProgress: 1,
      localPath: 'models/from-list-snapshot.gguf',
    });
    const pointLookupClone = createModel({
      lifecycleStatus: LifecycleStatus.FAILED,
      downloadProgress: 0.25,
      localPath: 'models/from-point-lookup.gguf',
    });
    (registry.getModels as jest.Mock).mockReturnValue([listLocalModel]);
    (registry.getModel as jest.Mock).mockReturnValue(pointLookupClone);
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [catalogModel],
    } as any);

    render(<ModelsList activeTab="all" searchQuery="phi" />);

    const listProjection = mockLastFlashListProps.data[0];
    expect(registry.getModels).toHaveBeenCalledTimes(1);
    expect(registry.getModel).not.toHaveBeenCalled();
    expect(mockModelCardPropsLog.at(-1)?.model).toBe(listProjection);
    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      downloadProgress: 1,
      localPath: 'models/from-list-snapshot.gguf',
    }));
  });

  it('opens projector choice from the list download flow and resumes download after selection', async () => {
    mockReestimateSelection.mockImplementationOnce(model => ({
      ...model, fitsInRam: false, memoryFitDecision: 'likely_oom',
    }));
    const handleLoadMore = jest.fn();
    const firstProjector = createProjectorCandidate('projector-a', 'mmproj-a.gguf');
    const secondProjector = createProjectorCandidate('projector-b', 'mmproj-b.gguf');
    const firstProjectorId = getCanonicalProjectorId(firstProjector);
    const secondProjectorId = getCanonicalProjectorId(secondProjector);
    const model = createModel({
      chatModalities: ['text', 'vision'],
      projectorCandidates: [firstProjector, secondProjector],
    });
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [model],
    } as any);

    render(<ModelsList activeTab="all" searchQuery="vision" />);

    expect(mockUseModelActionsInput.openProjectorChoice).toEqual(expect.any(Function));

    act(() => {
      mockUseModelActionsInput.openProjectorChoice(model);
    });

    expect(mockLastProjectorChoiceSheetProps).toEqual(expect.objectContaining({
      visible: true,
      downloadRequested: true,
      model,
    }));

    const firstSheet = mockLastProjectorChoiceSheetProps;
    act(() => {
      firstSheet.onClose();
      mockUseModelActionsInput.openProjectorChoice(model);
      firstSheet.onSelectProjector(firstProjector.id);
    });
    expect(mockHandleDownload).not.toHaveBeenCalled();
    const choose = mockLastProjectorChoiceSheetProps.onSelectProjector;
    act(() => {
      choose(secondProjector.id);
      choose(firstProjector.id);
    });
    expect(mockHandleDownload).toHaveBeenCalledTimes(1);
    expect(mockReestimateSelection).toHaveBeenCalledWith(expect.objectContaining({
      selectedProjectorId: secondProjectorId, fitsInRam: null, memoryFitDecision: undefined,
    }));

    expect(mockHandleDownload).toHaveBeenCalledWith(expect.objectContaining({
      id: model.id,
      selectedProjectorId: secondProjectorId,
      fitsInRam: false,
      memoryFitDecision: 'likely_oom',
      projectorCandidates: [
        expect.objectContaining({ id: firstProjectorId }),
        expect.objectContaining({
          id: secondProjectorId,
          matchStatus: 'user_selected',
          matchReason: 'user_selected_projector',
        }),
      ],
    }));
    expect(mockLastProjectorChoiceSheetProps.visible).toBe(false);
  });

  it('keeps the fresh size for a known projector and local file state when resuming from the catalog', () => {
    const small = createProjectorCandidate('small', 'mmproj-small.gguf');
    const large = { ...createProjectorCandidate('large', 'mmproj-large.gguf'), size: 9_000_000_000 };
    const model = createModel({ chatModalities: ['text', 'vision'], projectorCandidates: [small, large] });
    mockRegistryModel = {
      ...model,
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      localPath: 'models/model.Q4_K_M.gguf',
      projectorCandidates: [small, { ...large, size: null }],
    };
    mockUseModelsCatalogData.mockReturnValue({ ...createCatalogData(null, jest.fn()), models: [model] } as any);
    render(<ModelsList activeTab="all" searchQuery="vision" />);
    act(() => { mockUseModelActionsInput.openProjectorChoice(model); });
    const selectedProjectorId = getCanonicalProjectorId(large);
    act(() => { mockLastProjectorChoiceSheetProps.onSelectProjector(selectedProjectorId); });

    const expected = expect.objectContaining({
      selectedProjectorId,
      localPath: mockRegistryModel.localPath,
      projectorCandidates: expect.arrayContaining([
        expect.objectContaining({ id: selectedProjectorId, size: large.size }),
      ]),
    });
    expect(mockReestimateSelection).toHaveBeenCalledWith(expected);
    expect(mockRegistryUpdateModel).toHaveBeenCalledTimes(1);
    expect(mockRegistryUpdateModel).toHaveBeenCalledWith(expected);
    expect(mockHandleDownload).toHaveBeenCalledWith(expected);
  });

  it('uses the selected projector from the sheet when the registry has stale projector metadata', async () => {
    mockReestimateSelection.mockImplementationOnce(model => ({
      ...model, fitsInRam: false, memoryFitDecision: 'likely_oom',
    }));
    const handleLoadMore = jest.fn();
    const firstProjector = createProjectorCandidate('projector-a', 'mmproj-a.gguf');
    const secondProjector = createProjectorCandidate('projector-b', 'mmproj-b.gguf');
    const firstProjectorId = getCanonicalProjectorId(firstProjector);
    const secondProjectorId = getCanonicalProjectorId(secondProjector);
    const model = createModel({
      chatModalities: ['text', 'vision'],
      projectorCandidates: [firstProjector, secondProjector],
    });
    mockRegistryModel = createModel({
      chatModalities: ['text', 'vision'],
      projectorCandidates: [firstProjector],
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      localPath: 'models/model.Q4_K_M.gguf',
    });
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [model],
    } as any);

    render(<ModelsList activeTab="all" searchQuery="vision" />);

    act(() => {
      mockUseModelActionsInput.openProjectorChoice(model);
    });
    act(() => {
      mockLastProjectorChoiceSheetProps.onSelectProjector(secondProjector.id);
    });

    expect(mockRegistryUpdateModel).toHaveBeenCalledWith(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      localPath: 'models/model.Q4_K_M.gguf',
      selectedProjectorId: secondProjectorId,
      fitsInRam: false,
      memoryFitDecision: 'likely_oom',
      projectorCandidates: [
        expect.objectContaining({ id: firstProjectorId }),
        expect.objectContaining({ id: secondProjectorId, matchStatus: 'user_selected' }),
      ],
    }));
    expect(mockHandleDownload).toHaveBeenCalledWith(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      selectedProjectorId: secondProjectorId,
      memoryFitDecision: 'likely_oom',
    }));
  });

  it('merges a variant-only projector selection into stale registry fallback state', async () => {
    const handleLoadMore = jest.fn();
    const firstProjector = {
      ...createProjectorCandidate('projector-audio-a', 'mmproj-audio-a.gguf'),
      ownerVariantId: 'model.Q4_K_M.gguf',
    };
    const secondProjector = {
      ...createProjectorCandidate('projector-audio-b', 'mmproj-audio-b.gguf'),
      ownerVariantId: 'model.Q4_K_M.gguf',
    };
    const firstProjectorId = getCanonicalProjectorId(firstProjector);
    const secondProjectorId = getCanonicalProjectorId(secondProjector);
    const activeVariant = {
      ...createModel().variants![0],
      chatModalities: ['text', 'audio'] as ('text' | 'audio')[],
      projectorCandidates: [firstProjector, secondProjector],
    };
    const model = createModel({
      chatModalities: ['text', 'vision'],
      projectorCandidates: undefined,
      selectedProjectorId: undefined,
      variants: [activeVariant, createModel().variants![1]],
    });
    mockRegistryModel = createModel({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      localPath: 'models/model.Q4_K_M.gguf',
      projectorCandidates: undefined,
      selectedProjectorId: undefined,
      variants: [{
        ...activeVariant,
        visionSource: 'catalog_metadata',
        visionConfidence: 'trusted',
        projectorCandidates: [firstProjector],
      }, createModel().variants![1]],
    });
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [model],
    } as any);

    render(<ModelsList activeTab="all" searchQuery="audio" />);
    act(() => {
      mockUseModelActionsInput.openProjectorChoice(model);
    });
    act(() => {
      mockLastProjectorChoiceSheetProps.onSelectProjector(secondProjector.id);
    });

    expect(mockRegistryUpdateModel).toHaveBeenCalledWith(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      localPath: 'models/model.Q4_K_M.gguf',
      selectedProjectorId: undefined,
      projectorCandidates: undefined,
      variants: expect.arrayContaining([
        expect.objectContaining({
          variantId: activeVariant.variantId,
          visionSource: undefined,
          visionConfidence: undefined,
          selectedProjectorId: secondProjectorId,
          projectorCandidates: [
            expect.objectContaining({ id: firstProjectorId }),
            expect.objectContaining({
              id: secondProjectorId,
              matchStatus: 'user_selected',
            }),
          ],
        }),
      ]),
    }));
    expect(mockHandleDownload).toHaveBeenCalledWith(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      variants: expect.arrayContaining([
        expect.objectContaining({
          selectedProjectorId: secondProjectorId,
          visionSource: undefined,
          visionConfidence: undefined,
        }),
      ]),
    }));
  });

  it('preserves fresh vision metadata when merging projector selection into a stale registry model', async () => {
    const handleLoadMore = jest.fn();
    const firstProjector = createProjectorCandidate('projector-a', 'mmproj-a.gguf');
    const secondProjector = createProjectorCandidate('projector-b', 'mmproj-b.gguf');
    const firstProjectorId = getCanonicalProjectorId(firstProjector);
    const secondProjectorId = getCanonicalProjectorId(secondProjector);
    const model = createModel({
      artifactRole: 'primary_chat_model',
      chatModalities: ['text', 'vision'],
      visionSource: 'tree_probe',
      visionConfidence: 'trusted',
      projectorCandidates: [firstProjector, secondProjector],
    });
    mockRegistryModel = createModel({
      artifactRole: 'primary_chat_model',
      chatModalities: ['text'],
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      localPath: 'models/model.Q4_K_M.gguf',
      projectorCandidates: [firstProjector],
    });
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [model],
    } as any);

    render(<ModelsList activeTab="all" searchQuery="vision" />);

    act(() => {
      mockUseModelActionsInput.openProjectorChoice(model);
    });
    act(() => {
      mockLastProjectorChoiceSheetProps.onSelectProjector(secondProjector.id);
    });

    expect(mockRegistryUpdateModel).toHaveBeenCalledWith(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      localPath: 'models/model.Q4_K_M.gguf',
      artifactRole: 'primary_chat_model',
      chatModalities: ['text', 'vision'],
      visionSource: 'user_selected_projector',
      visionConfidence: 'trusted',
      selectedProjectorId: secondProjectorId,
      projectorCandidates: [
        expect.objectContaining({ id: firstProjectorId }),
        expect.objectContaining({ id: secondProjectorId, matchStatus: 'user_selected' }),
      ],
    }));
    expect(mockHandleDownload).toHaveBeenCalledWith(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      chatModalities: ['text', 'vision'],
      visionConfidence: 'trusted',
      selectedProjectorId: secondProjectorId,
    }));
  });

  it('reveals a retained model under Fits in RAM after deferred metadata completes', () => {
    const summary = createModel({
      size: null,
      fitsInRam: null,
      memoryFitDecision: undefined,
      memoryFitConfidence: undefined,
      variants: undefined,
      requiresTreeProbe: true,
      sizeResolutionState: 'resolving',
    });
    const catalog = createCatalogData('https://huggingface.co/api/models?cursor=page-2', jest.fn());
    mockUseModelsCatalogData.mockReturnValue({ ...catalog, models: [summary] } as any);
    const screen = render(<ModelsList activeTab="all" searchQuery="phi" />);
    expect(mockLastFlashListProps.data).toHaveLength(0);
    expect(screen.getByText('models.checkingCompatibility')).toBeTruthy();
    expect(screen.queryByText('No models found')).toBeNull();
    expect(screen.queryByText('models.noMatchesOnLoadedPages')).toBeNull();
    expect(screen.queryByText('models.clearFilters')).toBeNull();
    expect(catalog.handleLoadMore).not.toHaveBeenCalled();

    mockUseModelsCatalogData.mockReturnValue({ ...catalog, models: [createModel()] } as any);
    screen.rerender(<ModelsList activeTab="all" searchQuery="phi" />);
    expect(mockLastFlashListProps.data).toHaveLength(1);
    expect(screen.queryByText('models.checkingCompatibility')).toBeNull();
    expect(mockModelCardPropsLog.at(-1)?.model.id).toBe(summary.id);
  });

  it('opens a file picker on the first handled tap after search without starting a download', () => {
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, jest.fn()),
      models: [createModel()],
    } as any);
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    try {
      render(<ModelsList activeTab="all" searchQuery="phi" />);
      expect(mockLastFlashListProps.keyboardShouldPersistTaps).toBe('handled');
      const open = mockModelCardPropsLog.at(-1).onOpenVariantSelector;
      act(() => open('missing/model'));
      expect(dismiss).not.toHaveBeenCalled();
      expect(mockLastVariantPickerProps.visible).toBe(false);

      act(() => open('org/model'));
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(mockLastVariantPickerProps.visible).toBe(true);
      expect(mockLastVariantPickerProps.model.id).toBe('org/model');
      expect(mockHandleDownload).not.toHaveBeenCalled();
    } finally {
      dismiss.mockRestore();
    }
  });

  it.each(['onDownload', 'onOpenModelPage'])('keeps a search dismissal from invoking %s', action => {
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, jest.fn()),
      models: [createModel()],
    } as any);
    const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    try {
      render(<ModelsList activeTab="all" searchQuery="phi" />);
      const card = mockModelCardPropsLog.at(-1);
      const handler = action === 'onDownload' ? mockHandleDownload : mockOpenModelPage;
      const arg = action === 'onDownload' ? card.model : card.model.id;
      act(() => { card[action](arg); });
      expect(handler).not.toHaveBeenCalled();
      expect(dismiss).toHaveBeenCalledTimes(1);

      visible.mockReturnValue(false);
      act(() => { card[action](arg); });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(arg);
    } finally {
      visible.mockRestore();
      dismiss.mockRestore();
    }
  });

  it('hides a selected variant that no longer satisfies RAM filters', async () => {
    const handleLoadMore = jest.fn();
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel()],
    } as any);

    render(<ModelsList activeTab="all" searchQuery="phi" />);

    expect(mockLastFlashListProps.data).toHaveLength(1);
    expect(mockModelCardPropsLog.at(-1)?.model.resolvedFileName).toBe('model.Q4_K_M.gguf');

    act(() => {
      mockModelCardPropsLog.at(-1)?.onOpenVariantSelector('org/model');
    });
    expect(mockLastVariantPickerProps.visible).toBe(true);
    expect(mockLastVariantPickerProps.model).toEqual(expect.objectContaining({
      id: 'org/model',
      resolvedFileName: 'model.Q4_K_M.gguf',
      activeVariantId: 'model.Q4_K_M.gguf',
    }));
    act(() => {
      mockLastVariantPickerProps.onSelectVariant('model.Q4_K_M.gguf');
    });

    expect(mockLastFlashListProps.data).toHaveLength(1);
    expect(mockLastFlashListProps.extraData).toEqual({ 'org/model': 'model.Q4_K_M.gguf' });
    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      resolvedFileName: 'model.Q4_K_M.gguf',
      activeVariantId: 'model.Q4_K_M.gguf',
      memoryFitDecision: 'fits_low_confidence',
    }));

    act(() => {
      mockModelCardPropsLog.at(-1)?.onOpenVariantSelector('org/model');
    });
    expect(mockLastVariantPickerProps.visible).toBe(true);
    act(() => {
      mockLastVariantPickerProps.onSelectVariant('model.Q8_0.gguf');
    });

    expect(mockLastFlashListProps.data).toHaveLength(0);
    expect(mockLastFlashListProps.extraData).toEqual({ 'org/model': 'model.Q8_0.gguf' });
  });

  it('defaults available catalog cards to Q4_K_M before explicit selection', async () => {
    const handleLoadMore = jest.fn();
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [
        createModel({
          size: 8_000_000_000,
          downloadUrl: 'https://huggingface.co/org/model/resolve/main/model.Q8_0.gguf',
          resolvedFileName: 'model.Q8_0.gguf',
          activeVariantId: 'model.Q8_0.gguf',
          fitsInRam: false,
          memoryFitDecision: 'likely_oom',
          gguf: {
            sizeLabel: 'Q8_0',
            totalBytes: 8_000_000_000,
          },
          variants: [
            createModel().variants![1],
            createModel().variants![0],
          ],
        }),
      ],
    } as any);

    render(<ModelsList activeTab="all" searchQuery="phi" />);

    expect(mockLastFlashListProps.data).toHaveLength(1);
    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      size: 4_000_000_000,
      resolvedFileName: 'model.Q4_K_M.gguf',
      activeVariantId: 'model.Q4_K_M.gguf',
      downloadUrl: 'https://huggingface.co/org/model/resolve/main/model.Q4_K_M.gguf',
      fitsInRam: true,
      memoryFitDecision: 'fits_low_confidence',
    }));
  });

  it('keeps stale paused queue state read-only instead of applying another variant', async () => {
    const handleLoadMore = jest.fn();
    setModelsStoreState({
      ...defaultFilters,
      fitsInRamOnly: false,
    });
    mockDownloadQueue = [createModel({
      lifecycleStatus: LifecycleStatus.PAUSED,
      downloadProgress: 0.4,
      resumeData: JSON.stringify({ resumeData: 'resume-q4' }),
    })];
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel()],
    } as any);

    render(<ModelsList activeTab="all" searchQuery="phi" />);

    act(() => {
      mockModelCardPropsLog.at(-1)?.onOpenVariantSelector('org/model');
    });
    expect(mockLastVariantPickerProps.visible).toBe(false);
    act(() => {
      mockLastVariantPickerProps.onSelectVariant('model.Q8_0.gguf');
    });

    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      resolvedFileName: 'model.Q4_K_M.gguf',
      activeVariantId: 'model.Q4_K_M.gguf',
      lifecycleStatus: LifecycleStatus.PAUSED,
      downloadProgress: 0.4,
      resumeData: JSON.stringify({ resumeData: 'resume-q4' }),
    }));
    expect(mockLastFlashListProps.extraData).toEqual({});
  });

  it('prunes selected variants when the unfiltered catalog no longer contains them', async () => {
    const handleLoadMore = jest.fn();
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel()],
    } as any);

    const { rerender } = render(<ModelsList activeTab="all" searchQuery="phi" />);

    act(() => {
      mockModelCardPropsLog.at(-1)?.onOpenVariantSelector('org/model');
    });
    act(() => {
      mockLastVariantPickerProps.onSelectVariant('model.Q8_0.gguf');
    });

    expect(mockLastFlashListProps.extraData).toEqual({ 'org/model': 'model.Q8_0.gguf' });

    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel({
        variants: [createModel().variants![0]],
      })],
    } as any);

    await act(async () => {
      rerender(<ModelsList activeTab="all" searchQuery="phi" />);
      await Promise.resolve();
    });

    expect(mockLastFlashListProps.extraData).toEqual({});
    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      resolvedFileName: 'model.Q4_K_M.gguf',
      activeVariantId: 'model.Q4_K_M.gguf',
    }));
  });

  it('preserves selected variants while the model is absent from temporary catalog results', async () => {
    const handleLoadMore = jest.fn();
    setModelsStoreState({
      ...defaultFilters,
      fitsInRamOnly: false,
    });
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel()],
    } as any);

    const { rerender } = render(<ModelsList activeTab="all" searchQuery="phi" />);

    act(() => {
      mockModelCardPropsLog.at(-1)?.onOpenVariantSelector('org/model');
    });
    act(() => {
      mockLastVariantPickerProps.onSelectVariant('model.Q8_0.gguf');
    });

    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [],
    } as any);

    await act(async () => {
      rerender(<ModelsList activeTab="all" searchQuery="missing" />);
      await Promise.resolve();
    });

    expect(mockLastFlashListProps.extraData).toEqual({ 'org/model': 'model.Q8_0.gguf' });

    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel()],
    } as any);

    await act(async () => {
      rerender(<ModelsList activeTab="all" searchQuery="phi" />);
      await Promise.resolve();
    });

    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      resolvedFileName: 'model.Q8_0.gguf',
      activeVariantId: 'model.Q8_0.gguf',
    }));
  });

  it('keeps paused downloaded-tab items visible and ignores alternate variant selection', async () => {
    const handleLoadMore = jest.fn();
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel({ lifecycleStatus: LifecycleStatus.PAUSED })],
    } as any);

    render(<ModelsList activeTab="downloaded" searchQuery="model" />);

    expect(mockLastFlashListProps.data).toHaveLength(1);
    expect(mockLastVariantPickerProps.visible).toBe(false);

    act(() => {
      mockModelCardPropsLog.at(-1)?.onOpenVariantSelector('org/model');
    });
    expect(mockLastVariantPickerProps.visible).toBe(false);

    act(() => {
      mockLastVariantPickerProps.onSelectVariant('model.Q8_0.gguf');
    });

    expect(mockLastFlashListProps.data).toHaveLength(1);
    expect(mockLastFlashListProps.extraData).toEqual({});
    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.PAUSED,
      resolvedFileName: 'model.Q4_K_M.gguf',
      activeVariantId: 'model.Q4_K_M.gguf',
    }));
  });

  it('stops applying a previously selected variant when runtime state becomes paused', async () => {
    const handleLoadMore = jest.fn();
    setModelsStoreState({
      ...defaultFilters,
      fitsInRamOnly: false,
    });
    mockUseModelsCatalogData.mockReturnValue({
      ...createCatalogData(null, handleLoadMore),
      models: [createModel()],
    } as any);

    const { rerender } = render(<ModelsList activeTab="all" searchQuery="phi" />);

    act(() => {
      mockModelCardPropsLog.at(-1)?.onOpenVariantSelector('org/model');
    });
    expect(mockLastVariantPickerProps.visible).toBe(true);

    act(() => {
      mockLastVariantPickerProps.onSelectVariant('model.Q8_0.gguf');
    });
    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.AVAILABLE,
      resolvedFileName: 'model.Q8_0.gguf',
      activeVariantId: 'model.Q8_0.gguf',
    }));

    mockDownloadQueue = [createModel({
      lifecycleStatus: LifecycleStatus.PAUSED,
      downloadProgress: 0.4,
      resumeData: JSON.stringify({ resumeData: 'resume-q4' }),
    })];

    await act(async () => {
      rerender(<ModelsList activeTab="all" searchQuery="phi" />);
      await Promise.resolve();
    });

    expect(mockModelCardPropsLog.at(-1)?.model).toEqual(expect.objectContaining({
      lifecycleStatus: LifecycleStatus.PAUSED,
      resolvedFileName: 'model.Q4_K_M.gguf',
      activeVariantId: 'model.Q4_K_M.gguf',
      downloadProgress: 0.4,
      resumeData: JSON.stringify({ resumeData: 'resume-q4' }),
    }));
    expect(mockLastFlashListProps.extraData).toEqual({});
  });
});
