import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import {
  Alert,
  Keyboard,
  StyleSheet,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type View,
} from 'react-native';
import { FlashList, type FlashListProps, type FlashListRef, type ListRenderItem } from '@shopify/flash-list';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { ErrorReportSheet } from '@/components/ui/ErrorReportSheet';
import { ModelCard } from '@/components/ui/ModelCard';
import { ModelVariantPickerSheet } from '@/components/ui/ModelVariantPickerSheet';
import { MODEL_WARMUP_BANNER_RESERVED_HEIGHT, ModelWarmupBanner } from '@/components/ui/ModelWarmupBanner';
import { ModelParametersSheet } from '@/components/ui/ModelParametersSheet';
import { ProjectorChoiceSheet } from '@/components/ui/ProjectorChoiceSheet';
import { ScreenAndroidContentBlurTarget, ScreenBanner, ScreenCard, ScreenStack, useAndroidLiquidGlassSceneRefresh, useScrollUnderCatalogControls } from '@/components/ui/ScreenShell';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { useErrorReportSheetController, type ErrorReportContext } from '@/hooks/useErrorReportSheetController';
import { useTabListInsets } from '@/hooks/useTabBarContentInset';
import { useLLMEngine } from '@/hooks/useLLMEngine';
import { useModelParametersSheetController } from '@/hooks/useModelParametersSheetController';
import { useModelDownload } from '@/hooks/useModelDownload';
import { useModelRegistryRevision } from '@/hooks/useModelRegistryRevision';
import type { CatalogServerSort } from '@/services/ModelCatalogService';
import { getReportedErrorMessage, toAppError } from '@/services/AppError';
import { registry } from '@/services/LocalStorageRegistry';
import { llmEngineService } from '@/services/LLMEngineService';
import { performanceMonitor } from '@/services/PerformanceMonitor';
import { projectorArtifactService } from '@/services/ProjectorArtifactService';
import {
  useModelsStore,
  MODELS_PAGE_SIZE,
  type ModelFilterCriteria,
  type ModelSortPreference,
} from '@/store/modelsStore';
import { useDownloadStore } from '@/store/downloadStore';
import {
  EngineStatus,
  LifecycleStatus,
  ModelAccessState,
  type ModelMetadata,
  type ModelVariant,
} from '@/types/models';
import { mergeModelWithRuntimeState } from '@/utils/modelRuntimeState';
import { getChatCatalogModel } from '@/utils/chatCatalog';
import { getModelDiscovery } from '@/utils/modelDiscovery';
import {
  getEffectiveActiveVariantProjectorCandidates,
  getEffectiveActiveVariantSelectedProjectorId,
} from '@/utils/modelCapabilities';
import { applyEffectiveProjectorState } from '@/utils/effectiveProjectorState';
import {
  applyDefaultCatalogModelVariantSelection,
  applyModelVariantSelection,
  canSelectModelVariant,
  getSelectableModelVariants,
} from '@/utils/modelVariants';
import {
  createCatalogFilterVariantProjectionCache,
  getCatalogFilterModelForVariantState,
} from '@/utils/catalogVariantFiltering';
import { DECIMAL_GIGABYTE } from '@/utils/modelSize';
import { resolveActiveModelVariant } from '@/utils/activeModelVariant';
import { screenLayoutMetrics } from '@/utils/themeTokens';
import { uniqueByKey } from '@/utils/uniqueBy';
import { ModelsFilter } from './ModelsFilter';
import { type ModelsCatalogTab } from '@/store/modelsCatalogTabs';
import { useTranslation } from 'react-i18next';
import { useModelsCatalogData } from '@/hooks/useModelsCatalogData';
import { useModelActions } from '@/hooks/useModelActions';
import { commitProjectorChoice, useProjectorChoice } from '@/hooks/useProjectorChoice';
import type { AndroidBlurTargetRef } from '@/utils/androidBlur';
import {
  MODEL_CATALOG_FILTER_TOP_OFFSET,
  MODEL_CATALOG_LIST_TOP_OFFSET,
  modelCatalogFloatingChrome,
} from './modelCatalogLayout';

interface ModelsListProps {
  activeTab: ModelsCatalogTab;
  onOpenFeatureSettings?: (path: '/document-search' | '/speech') => void;
  searchQuery: string;
  searchSessionKey?: number | string;
  androidContentBlurTargetRef?: AndroidBlurTargetRef | null;
  catalogContentTopOffset?: number;
  catalogScrollSnapshotRef?: MutableRefObject<ModelsCatalogScrollSnapshot | null>;
  // Keep modal sheets outside Android's blur target while letting the routed screen own the full content target.
  renderContentContainer?: (content: ReactNode, floatingControls: ReactNode) => ReactNode;
}

const FILTERED_LOAD_MORE_MAX_REQUESTS = 4;

type FilteredLoadMoreBatch = {
  sessionIdentity: string;
  targetVisibleCount: number;
  requestsStarted: number;
  lastCursor: string;
  requestPending: boolean;
};

export type ModelsCatalogScrollSnapshot = {
  sessionIdentity: string;
  offset: number;
};

// A file picker should open on the first tap, but the tap that dismisses search
// must not also leave the app, start a download or change a model's lifecycle.
function useCatalogModelAction<Args extends unknown[]>(action: (...args: Args) => void) {
  return useCallback((...args: Args) => {
    if (Keyboard.isVisible()) {
      Keyboard.dismiss();
      return;
    }
    action(...args);
  }, [action]);
}

function CatalogFlashList({
  initialScrollOffset,
  onScroll,
  onLoad,
  ...props
}: FlashListProps<ModelMetadata> & { initialScrollOffset: number | null }) {
  const listRef = useRef<FlashListRef<ModelMetadata>>(null);
  // This component is keyed by data session. Keep its saved position stable while
  // FlashList measures the header and emits its initial scroll events.
  const initialScrollOffsetRef = useRef(initialScrollOffset);
  const hasLoadedRef = useRef(false);
  const handleLoad = useCallback<NonNullable<FlashListProps<ModelMetadata>['onLoad']>>((event) => {
    if (!hasLoadedRef.current && initialScrollOffsetRef.current !== null) {
      // scrollToOffset uses absolute content coordinates, unlike initialScrollIndex
      // which adds both content padding and the measured ListHeaderComponent height.
      listRef.current?.scrollToOffset({
        offset: initialScrollOffsetRef.current,
        animated: false,
      });
    }
    hasLoadedRef.current = true;
    onLoad?.(event);
  }, [onLoad]);
  const handleScroll = useCallback<NonNullable<FlashListProps<ModelMetadata>['onScroll']>>((event) => {
    if (hasLoadedRef.current) {
      onScroll?.(event);
    }
  }, [onScroll]);

  return <FlashList {...props} ref={listRef} onLoad={handleLoad} onScroll={handleScroll} />;
}

interface ModelCardWithRuntimeStateProps {
  model: ModelMetadata;
  localModel?: ModelMetadata;
  activeModelId: string | null | undefined;
  onOpenDetails: (modelId: string, model?: ModelMetadata) => void;
  onDownload: (model: ModelMetadata) => void;
  onConfigureToken: () => void;
  onOpenModelPage: (modelId: string) => void;
  selectedVariantId?: string;
  activeTab: ModelsCatalogTab;
  onOpenVariantSelector: (modelId: string) => void;
  onLoad: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onUnload: () => void;
  onDelete: (id: string) => void;
  onCancel: (id: string) => void;
  onChat: () => void;
}

function modelVariantsShareIdentity(left: ModelVariant, right: ModelVariant): boolean {
  return left.variantId === right.variantId || left.fileName === right.fileName;
}

function mergeSanitizedProjectorSelectionVariants(
  selectionModel: ModelMetadata,
  persistedModel: ModelMetadata,
): ModelMetadata['variants'] {
  if (!selectionModel.variants?.length) {
    return persistedModel.variants;
  }

  const activeSelectionVariant = resolveActiveModelVariant(selectionModel);
  const mergedVariants = selectionModel.variants.map((selectionVariant) => {
    const persistedVariant = persistedModel.variants?.find((candidate) => (
      modelVariantsShareIdentity(selectionVariant, candidate)
    ));
    if (!persistedVariant) {
      return selectionVariant;
    }

    const isActiveSelectionVariant = activeSelectionVariant !== undefined
      && modelVariantsShareIdentity(selectionVariant, activeSelectionVariant);

    return {
      ...persistedVariant,
      ...selectionVariant,
      // ProjectorArtifactService already cleared false active-variant vision
      // provenance. Keep that sanitized semantic state authoritative while
      // retaining the persisted ownership layer until applyEffectiveProjectorState
      // writes the fresh selection back to its correct scope.
      visionSource: selectionVariant.visionSource,
      visionConfidence: selectionVariant.visionConfidence,
      projectorCandidates: isActiveSelectionVariant
        ? persistedVariant.projectorCandidates
        : persistedVariant.projectorCandidates ?? selectionVariant.projectorCandidates,
      selectedProjectorId: isActiveSelectionVariant
        ? persistedVariant.selectedProjectorId
        : persistedVariant.selectedProjectorId ?? selectionVariant.selectedProjectorId,
    };
  });
  const unmatchedPersistedVariants = (persistedModel.variants ?? []).filter((persistedVariant) => (
    !selectionModel.variants?.some((selectionVariant) => (
      modelVariantsShareIdentity(selectionVariant, persistedVariant)
    ))
  ));

  return [...mergedVariants, ...unmatchedPersistedVariants];
}

const ModelCardWithRuntimeState = React.memo(({
  model,
  localModel,
  activeModelId,
  onOpenDetails,
  onDownload,
  onConfigureToken,
  onOpenModelPage,
  selectedVariantId,
  activeTab,
  onOpenVariantSelector,
  onLoad,
  onOpenSettings,
  onUnload,
  onDelete,
  onCancel,
  onChat,
}: ModelCardWithRuntimeStateProps) => {
  const queuedItem = useDownloadStore((state) => state.queue.find((item) => item.id === model.id));

  const runtimeModel = mergeModelWithRuntimeState(model, {
    activeModelId: activeModelId ?? undefined,
    localModel,
    queuedItem: queuedItem?.id === model.id ? queuedItem : undefined,
  });
  const chatModel = getChatCatalogModel(runtimeModel);
  const displayModel = chatModel && getModelForCardDisplay(chatModel, activeTab, selectedVariantId);
  const handleOpenDetails = React.useCallback((modelId: string) => {
    onOpenDetails(modelId, displayModel);
  }, [displayModel, onOpenDetails]);

  if (!displayModel) return null;

  return (
    <ModelCard
      model={displayModel}
      onOpenDetails={handleOpenDetails}
      onDownload={onDownload}
      onConfigureToken={onConfigureToken}
      onOpenModelPage={onOpenModelPage}
      onOpenVariantSelector={onOpenVariantSelector}
      onLoad={onLoad}
      onOpenSettings={onOpenSettings}
      onUnload={onUnload}
      onDelete={onDelete}
      onCancel={onCancel}
      onChat={onChat}
      isActive={activeModelId === model.id}
    />
  );
});

ModelCardWithRuntimeState.displayName = 'ModelCardWithRuntimeState';

function resolveServerSort(sort: ModelSortPreference): CatalogServerSort | null {
  if (sort.field === 'downloads') {
    return 'downloads';
  }

  if (sort.field === 'likes') {
    return 'likes';
  }

  if (sort.field === 'lastModified') {
    return 'lastModified';
  }

  return null;
}

function getStatusWeight(status: LifecycleStatus): number {
  if (status === LifecycleStatus.ACTIVE) return 3;
  if (status === LifecycleStatus.DOWNLOADED) return 2;
  if (
    status === LifecycleStatus.DOWNLOADING
    || status === LifecycleStatus.QUEUED
    || status === LifecycleStatus.VERIFYING
    || status === LifecycleStatus.PAUSED
    || status === LifecycleStatus.FAILED
  ) return 1;
  return 0;
}

function matchesActiveTab(model: ModelMetadata, activeTab: ModelsListProps['activeTab']) {
  // "Downloaded" tab should never show remote-only (available) entries.
  if (activeTab === 'downloaded' && model.lifecycleStatus === LifecycleStatus.AVAILABLE) {
    return false;
  }

  return true;
}

function applyCatalogDefaultVariantForTab(model: ModelMetadata, activeTab: ModelsCatalogTab): ModelMetadata {
  if (activeTab !== 'all' || model.lifecycleStatus !== LifecycleStatus.AVAILABLE) {
    return model;
  }

  return applyDefaultCatalogModelVariantSelection(model);
}

function getModelForCardDisplay(
  model: ModelMetadata,
  activeTab: ModelsCatalogTab,
  selectedVariantId?: string,
): ModelMetadata {
  return selectedVariantId && canSelectModelVariant(model)
    ? applyModelVariantSelection(model, selectedVariantId)
    : applyCatalogDefaultVariantForTab(model, activeTab);
}

function matchesSize(model: Pick<ModelMetadata, 'size'>, filters: ModelFilterCriteria): boolean {
  if (filters.sizeRanges.length === 0) {
    return true;
  }

  if (model.size === null) {
    return false;
  }

  const sizeInGb = model.size / DECIMAL_GIGABYTE;
  return filters.sizeRanges.some((sizeRange) => {
    if (sizeRange === 'small') return sizeInGb < 2;
    if (sizeRange === 'medium') return sizeInGb >= 2 && sizeInGb <= 5;
    return sizeInGb > 5;
  });
}

function matchesTokenRequirement(model: ModelMetadata, filters: ModelFilterCriteria): boolean {
  if (!filters.noTokenRequiredOnly) {
    return true;
  }

  return (
    model.accessState === ModelAccessState.PUBLIC
    && model.isGated === false
    && model.isPrivate === false
  );
}

function sortModels(models: ModelMetadata[], sort: ModelSortPreference): ModelMetadata[] {
  return [...models].sort((left, right) => {
    if (sort.field === 'downloaded') {
      return getStatusWeight(right.lifecycleStatus) - getStatusWeight(left.lifecycleStatus);
    }

    if (sort.field === 'downloads') {
      return (right.downloads ?? -1) - (left.downloads ?? -1);
    }

    if (sort.field === 'likes') {
      return (right.likes ?? -1) - (left.likes ?? -1);
    }

    if (sort.field === 'lastModified') {
      const leftModifiedAt = left.lastModifiedAt ?? left.downloadedAt ?? -1;
      const rightModifiedAt = right.lastModifiedAt ?? right.downloadedAt ?? -1;
      return rightModifiedAt - leftModifiedAt;
    }

    return sort.direction === 'asc'
      ? left.name.localeCompare(right.name)
      : right.name.localeCompare(left.name);
  });
}

export const ModelsList = ({
  activeTab,
  onOpenFeatureSettings,
  searchQuery,
  searchSessionKey,
  androidContentBlurTargetRef,
  catalogContentTopOffset = MODEL_CATALOG_LIST_TOP_OFFSET,
  catalogScrollSnapshotRef,
  renderContentContainer,
}: ModelsListProps) => {
  const { t } = useTranslation();
  const requestAndroidLiquidGlassSceneRefresh = useAndroidLiquidGlassSceneRefresh();
  const { startDownload, cancelDownload } = useModelDownload();
  const { paddingTop: headerInset, paddingBottom, marginBottom, tabBarInset } = useTabListInsets();
  const [extraFilterHeight, setExtraFilterHeight] = useState(0);
  const [viewportHeight, setViewportHeight] = useState<number>();
  const handleViewportLayout = useCallback((event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    if (Number.isFinite(height) && height >= 0) {
      setViewportHeight(Math.floor(height));
    }
  }, []);
  const handleTriggerRowLayout = useCallback((event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    if (!Number.isFinite(height) || height <= 0) {
      return;
    }
    // Both catalog layouts already reserve one row. Only wrapped buttons, never the popover,
    // should increase the inset above the first model.
    setExtraFilterHeight(Math.max(0, Math.ceil(height - modelCatalogFloatingChrome.filterHeight)));
  }, []);
  // Only let cards pass behind controls that actually sample a backdrop.
  // Otherwise clip the viewport and keep the same first-card position.
  const topOffset = headerInset + catalogContentTopOffset + extraFilterHeight;
  const listTopInset = useScrollUnderCatalogControls()
    ? topOffset
    : Math.min(topOffset, modelCatalogFloatingChrome.filterToContentGap / 2);
  const viewportTop = topOffset - listTopInset;
  // The measured viewport already excludes solid chrome. Only subtract the
  // insets still inside the list, including a floating bar with a live backdrop.
  const availablePanelHeight = viewportHeight === undefined
    ? undefined
    : Math.max(0, viewportHeight - listTopInset - paddingBottom);
  const modelsRegistryRevision = useModelRegistryRevision();
  const queueLifecycleSignature = useDownloadStore((state) => state.queue
    .map((model) => `${model.id}:${model.lifecycleStatus}`)
    .join('|'));
  const { loadModel, unloadModel, state: engineState } = useLLMEngine();
  const { openErrorReport, sheetProps: errorReportSheetProps } = useErrorReportSheetController();
  const {
    tabPreferences,
    applyDiscoveryPreset,
    syncDiscoveryTokenState,
    showFullCatalog,
    setFitsInRamOnly,
    setNoTokenRequiredOnly,
    toggleSizeRange,
    setSort,
    clearFilters,
  } = useModelsStore();
  const { filters, sort, discoveryMode } = tabPreferences[activeTab];
  const serverSort = useMemo(() => resolveServerSort(sort), [sort]);
  const shouldAutoLoadMore = serverSort !== null;
  const autoFillAttemptsRef = useRef(0);
  const lastAutoFillCursorRef = useRef<string | null>(null);
  const filteredLoadMoreBatchRef = useRef<FilteredLoadMoreBatch | null>(null);
  const [isFilteredLoadMoreBatching, setIsFilteredLoadMoreBatching] = useState(false);
  const [filteredLoadMoreCompletion, setFilteredLoadMoreCompletion] = useState(0);
  const catalogFirstResultsShownSessionRef = useRef<string | null>(null);
  const localCatalogScrollSnapshotRef = useRef<ModelsCatalogScrollSnapshot | null>(null);
  const allCatalogScrollSnapshotRef = catalogScrollSnapshotRef ?? localCatalogScrollSnapshotRef;
  const localContentBlurTargetRef = useRef<View | null>(null);
  const warmupContentBlurTargetRef = androidContentBlurTargetRef ?? localContentBlurTargetRef;
  const [selectedVariantIds, setSelectedVariantIds] = useState<Record<string, string>>({});
  const [variantPickerModelId, setVariantPickerModelId] = useState<string | null>(null);
  const {
    choice: projectorChoice, open: showProjectorChoice, close: closeProjectorChoice, isCurrent: isCurrentProjectorChoice,
  } = useProjectorChoice(activeTab, searchQuery);
  const projectorChoiceModel = projectorChoice?.model ?? null;
  const [projectorSelectionOverrides, setProjectorSelectionOverrides] = useState<Record<string, ModelMetadata>>({});
  const catalogFilterVariantProjectionCacheRef = useRef(createCatalogFilterVariantProjectionCache());

  const {
    models,
    loading,
    isRefreshing,
    isFetchingMore,
    hasMore,
    nextCursor,
    warningMessage,
    loadMoreError,
    hasTokenConfigured,
    isTokenStateHydrated,
    sessionIdentity,
    dataSessionIdentity,
    handleLoadMore,
    handlePullToRefresh,
    handleCatalogScrollBeginDrag,
    refreshDownloadedModels,
    requestCatalogRefresh,
  } = useModelsCatalogData({
    activeTab,
    searchQuery,
    searchSessionKey,
    filters,
    sort,
    serverSort,
    discoveryMode,
    applyDiscoveryPreset,
    syncDiscoveryTokenState,
  });

  const { displayModels, localModelsById, hiddenResources } = useMemo(() => {
    void modelsRegistryRevision;

    const registryModels = typeof registry.getModels === 'function'
      ? registry.getModels()
      : [];
    const localModelsById = new Map(
      registryModels.map((localModel) => [localModel.id, localModel] as const),
    );
    const queuedItems = queueLifecycleSignature.length > 0
      ? useDownloadStore.getState().queue
      : [];
    const queuedItemsById = new Map(queuedItems.map((queuedItem) => [queuedItem.id, queuedItem] as const));

    const baseModels = activeTab === 'downloaded'
      // Downloaded tab: merge local models from the hook, the live registry, and in-flight downloads.
      // This avoids a flicker where a model is removed from the download queue before the local list refreshes.
      ? uniqueByKey([...models, ...registryModels, ...queuedItems], (model) => model.id)
      : models;

    const projectedModels = baseModels.map((model) => {
      const modelWithProjectorSelection = projectorSelectionOverrides[model.id]
        ? { ...model, ...projectorSelectionOverrides[model.id] }
        : model;

      return mergeModelWithRuntimeState(modelWithProjectorSelection, {
        activeModelId: engineState.activeModelId ?? undefined,
        localModel: localModelsById.get(model.id),
        queuedItem: queuedItemsById.get(model.id),
      });
    });

    const chatModels: ModelMetadata[] = [];
    const resources: ModelMetadata[] = [];
    for (const model of projectedModels) {
      const chat = getChatCatalogModel(model);
      if (chat) chatModels.push(chat);
      else resources.push(model);
    }
    return {
      displayModels: chatModels,
      hiddenResources: resources,
      localModelsById,
    };
  }, [activeTab, engineState.activeModelId, models, modelsRegistryRevision, projectorSelectionOverrides, queueLifecycleSignature]);

  useEffect(() => {
    setSelectedVariantIds((current) => {
      const displayModelsById = new Map(displayModels.map((model) => [model.id, model] as const));
      let didPrune = false;
      const nextSelectedVariantIds: Record<string, string> = {};

      Object.entries(current).forEach(([modelId, variantId]) => {
        const model = displayModelsById.get(modelId);
        if (!model) {
          nextSelectedVariantIds[modelId] = variantId;
          return;
        }

        if (model.lifecycleStatus !== LifecycleStatus.AVAILABLE) {
          didPrune = true;
          return;
        }

        const hasVariantInventory = Array.isArray(model.variants) && model.variants.length > 0;
        const modelVariants = hasVariantInventory ? getSelectableModelVariants(model) : [];
        if (
          hasVariantInventory
          && !modelVariants.some((variant) => variant.variantId === variantId)
        ) {
          didPrune = true;
          return;
        }

        nextSelectedVariantIds[modelId] = variantId;
      });

      return didPrune ? nextSelectedVariantIds : current;
    });
  }, [displayModels]);

  const filteredModels = useMemo(() => {
    const localQuery = activeTab === 'downloaded' ? searchQuery.trim().toLowerCase() : '';
    const filtered = displayModels.filter((model) => {
      if (localQuery && !model.name.toLowerCase().includes(localQuery) && !model.id.toLowerCase().includes(localQuery)) {
        return false;
      }

      const filterModel = getCatalogFilterModelForVariantState(
        model,
        activeTab,
        filters,
        selectedVariantIds[model.id],
        catalogFilterVariantProjectionCacheRef.current,
      );

      if (filters.fitsInRamOnly) {
        const decision = filterModel.memoryFitDecision;
        if (decision) {
          const decisionFitsInRam =
            decision === 'fits_high_confidence'
            || decision === 'fits_low_confidence';
          if (!decisionFitsInRam) {
            return false;
          }
        } else if (filterModel.fitsInRam !== true) {
          return false;
        }
      }

      if (!matchesActiveTab(filterModel, activeTab)) {
        return false;
      }

      if (!matchesTokenRequirement(filterModel, filters)) {
        return false;
      }

      if (!matchesSize(filterModel, filters)) {
        return false;
      }

      return true;
    });

    if (activeTab === 'all' && serverSort) {
      return filtered;
    }

    return sortModels(filtered, sort);
  }, [activeTab, displayModels, filters, searchQuery, selectedVariantIds, serverSort, sort]);

  const handleCatalogScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (activeTab !== 'all' || dataSessionIdentity !== sessionIdentity) {
      return;
    }

    allCatalogScrollSnapshotRef.current = {
      sessionIdentity,
      offset: Math.max(0, event.nativeEvent.contentOffset.y),
    };
  }, [activeTab, allCatalogScrollSnapshotRef, dataSessionIdentity, sessionIdentity]);

  const restoredCatalogScrollOffset = activeTab === 'all'
    && dataSessionIdentity === sessionIdentity
    && allCatalogScrollSnapshotRef.current?.sessionIdentity === sessionIdentity
    && allCatalogScrollSnapshotRef.current.offset > 0
    ? allCatalogScrollSnapshotRef.current.offset
    : null;

  useEffect(() => {
    autoFillAttemptsRef.current = 0;
    lastAutoFillCursorRef.current = null;
    filteredLoadMoreBatchRef.current = null;
    setIsFilteredLoadMoreBatching(false);
    return () => {
      filteredLoadMoreBatchRef.current = null;
    };
  }, [sessionIdentity]);

  const requestFilteredLoadMore = useCallback((batch: FilteredLoadMoreBatch) => {
    batch.requestPending = true;
    // Completion belongs to this request even when React batches away the
    // intermediate fetching state, or a previous retry error is still rendered.
    void Promise.resolve(handleLoadMore('manual')).then(() => {
      if (filteredLoadMoreBatchRef.current !== batch) {
        return;
      }
      batch.requestPending = false;
      setFilteredLoadMoreCompletion((current) => current + 1);
    }, () => {
      if (filteredLoadMoreBatchRef.current !== batch) {
        return;
      }
      filteredLoadMoreBatchRef.current = null;
      setIsFilteredLoadMoreBatching(false);
    });
  }, [handleLoadMore]);

  const hasHiddenResources = hiddenResources.length > 0;
  const handleLoadMorePress = useCallback(() => {
    const shouldBatchFilteredResults = activeTab === 'all'
      && (hasHiddenResources || filters.fitsInRamOnly || filters.noTokenRequiredOnly);

    if (!shouldBatchFilteredResults) {
      handleLoadMore('manual');
      return;
    }

    if (!hasMore || !nextCursor || loading || isFetchingMore || filteredLoadMoreBatchRef.current) {
      return;
    }

    const batch: FilteredLoadMoreBatch = {
      sessionIdentity,
      targetVisibleCount: filteredModels.length + MODELS_PAGE_SIZE,
      requestsStarted: 1,
      lastCursor: nextCursor,
      requestPending: true,
    };
    filteredLoadMoreBatchRef.current = batch;
    setIsFilteredLoadMoreBatching(true);
    requestFilteredLoadMore(batch);
  }, [
    activeTab,
    filteredModels.length,
    filters.fitsInRamOnly,
    filters.noTokenRequiredOnly,
    handleLoadMore,
    hasHiddenResources,
    hasMore,
    isFetchingMore,
    loading,
    nextCursor,
    requestFilteredLoadMore,
    sessionIdentity,
  ]);

  useEffect(() => {
    if (activeTab !== 'all') {
      return;
    }

    if (filteredModels.length === 0) {
      return;
    }

    if (catalogFirstResultsShownSessionRef.current === sessionIdentity) {
      return;
    }

    catalogFirstResultsShownSessionRef.current = sessionIdentity;
    performanceMonitor.mark('catalog.firstResultsShown');
  }, [activeTab, filteredModels.length, sessionIdentity]);

  const handleReportEngineError = useCallback(() => {
    const lastError = llmEngineService.getLastModelLoadError();
    const lastErrorDetails = lastError?.error.details;
    const modelIdFromError = typeof lastErrorDetails?.modelId === 'string'
      ? lastErrorDetails.modelId
      : engineState.activeModelId;
    const model = modelIdFromError ? registry.getModel(modelIdFromError) : undefined;
    const allowUnsafeMemoryLoad = typeof lastErrorDetails?.allowUnsafeMemoryLoad === 'boolean'
      ? lastErrorDetails.allowUnsafeMemoryLoad
      : undefined;
    const forceReload = typeof lastErrorDetails?.forceReload === 'boolean'
      ? lastErrorDetails.forceReload
      : undefined;
    openErrorReport({
      scope: lastError?.scope ?? 'LLMEngineService.load',
      error: lastError?.error ?? new Error(engineState.lastError ?? 'Model load failed'),
      context: {
        model: model ? {
          id: model.id,
          name: model.name,
          author: model.author,
          size: model.size,
          localPath: model.localPath,
          downloadUrl: model.downloadUrl,
          memoryFitDecision: model.memoryFitDecision,
          memoryFitConfidence: model.memoryFitConfidence,
          fitsInRam: model.fitsInRam,
          lifecycleStatus: model.lifecycleStatus,
          accessState: model.accessState,
          gguf: model.gguf,
        } : modelIdFromError ? { id: modelIdFromError } : undefined,
        engine: {
          status: engineState.status,
          activeModelId: engineState.activeModelId,
          loadProgress: engineState.loadProgress,
          lastError: engineState.lastError,
          diagnostics: engineState.diagnostics,
        },
        options: allowUnsafeMemoryLoad !== undefined || forceReload !== undefined
          ? {
              allowUnsafeMemoryLoad,
              forceReload,
            }
          : undefined,
      },
    });
  }, [
    engineState.activeModelId,
    engineState.diagnostics,
    engineState.lastError,
    engineState.loadProgress,
    engineState.status,
    openErrorReport,
  ]);

  const handleDismissEngineError = useCallback(() => {
    llmEngineService.clearLastModelLoadError();
    void unloadModel().catch(() => undefined);
  }, [unloadModel]);

  const showModelActionError = useCallback((scope: string, error: unknown, reportContext?: ErrorReportContext) => {
    const message = getReportedErrorMessage(scope, error, t);
    const appError = toAppError(error);
    const isReportable = (
      appError.code === 'model_load_failed'
      || appError.code === 'model_memory_insufficient'
      || appError.code === 'model_incompatible'
    );

    if (!isReportable) {
      Alert.alert(t('models.actionFailedTitle'), message);
      return;
    }

    Alert.alert(
      t('models.actionFailedTitle'),
      message,
      [
        { text: t('common.close'), style: 'cancel' },
        {
          text: t('models.errorReport.reportButton'),
          onPress: () => {
            openErrorReport({
              scope,
              error,
              context: reportContext,
            });
          },
        },
      ],
    );
  }, [openErrorReport, t]);

  const getConfigurableModelById = useCallback((targetModelId: string | null) => {
    if (!targetModelId) {
      return undefined;
    }

    return displayModels.find((model) => model.id === targetModelId)
      ?? registry.getModel(targetModelId);
  }, [displayModels]);

  const {
    openModelParameters,
    sheetProps: modelParametersSheetProps,
  } = useModelParametersSheetController({
    getModelById: getConfigurableModelById,
    showError: showModelActionError,
    applyReloadErrorScope: 'ModelsList.handleApplyLoadParams',
    onAfterActiveModelReload: refreshDownloadedModels,
  });

  const openProjectorChoice = useCallback((targetModel: ModelMetadata) => {
    if (!showProjectorChoice(targetModel, {})) return;
    setProjectorSelectionOverrides((current) => ({
      ...current,
      [targetModel.id]: targetModel,
    }));
  }, [showProjectorChoice]);

  const {
    cancelDownload: cancelModelDownload,
    openChat,
    openModelDetails,
    openModelPage,
    openTokenSettings,
    handleDelete,
    handleDownload,
    handleLoad,
    handleUnload,
  } = useModelActions({
    activeTab,
    models,
    engineState,
    loadModel,
    unloadModel,
    startDownload,
    cancelDownload,
    openProjectorChoice,
    refreshDownloadedModels,
    requestCatalogRefresh,
    showError: showModelActionError,
    t,
  });

  const handleSelectProjector = useCallback((projectorId: string) => {
    if (!projectorChoiceModel || !isCurrentProjectorChoice()) return;

    const selection = projectorArtifactService.selectProjectorForModel(projectorChoiceModel, projectorId);
    if (!selection.model) {
      Alert.alert(t('models.actionFailedTitle'), t('models.multimodal.projectorChoiceFailedMessage'));
      return;
    }

    closeProjectorChoice();
    const persistedModel = registry.getModel(projectorChoiceModel.id);
    let selectedModel = selection.model;
    if (persistedModel) {
      const persistedSelection = projectorArtifactService.selectProjectorForModel(persistedModel, projectorId);
      const persistedAfterSelection = persistedSelection.model;
      const persistedAfterCandidates = persistedAfterSelection
        ? getEffectiveActiveVariantProjectorCandidates(persistedAfterSelection)
        : [];
      if (
        persistedSelection.resolution.status !== 'failed'
        && persistedAfterSelection
        && getEffectiveActiveVariantSelectedProjectorId(
          persistedAfterSelection,
          persistedAfterCandidates,
        ) === projectorId
      ) {
        // A local candidate may still have an unknown size even with the same
        // canonical ID. Merge its download state into the fresh catalog files.
        selectedModel = mergeModelWithRuntimeState(selection.model, {
          activeModelId: engineState.activeModelId,
          localModel: persistedAfterSelection,
        });
      } else {
        const selectionCandidates = getEffectiveActiveVariantProjectorCandidates(selection.model);
        const selectionProjectorId = getEffectiveActiveVariantSelectedProjectorId(
          selection.model,
          selectionCandidates,
        );
        selectedModel = applyEffectiveProjectorState({
          ...selection.model,
          ...persistedModel,
          activeVariantId: selection.model.activeVariantId ?? persistedModel.activeVariantId,
          resolvedFileName: selection.model.resolvedFileName ?? persistedModel.resolvedFileName,
          variants: mergeSanitizedProjectorSelectionVariants(selection.model, persistedModel),
          artifactRole: selection.model.artifactRole,
          chatModalities: selection.model.chatModalities,
          visionSource: selection.model.visionSource,
          visionConfidence: selection.model.visionConfidence,
          multimodalReadiness: selection.model.multimodalReadiness,
        }, {
          projectorCandidates: selectionCandidates,
          selectedProjectorId: selectionProjectorId,
        });
      }
    }

    const nextModel = commitProjectorChoice(projectorChoiceModel, selectedModel, persistedModel);
    setProjectorSelectionOverrides((current) => ({
      ...current,
      [projectorChoiceModel.id]: nextModel,
    }));
    handleDownload(nextModel);
  }, [closeProjectorChoice, engineState.activeModelId, handleDownload, isCurrentProjectorChoice, projectorChoiceModel, t]);

  useEffect(() => {
    if (activeTab !== 'all') {
      return;
    }

    const needsAutoFill = hasHiddenResources || filters.fitsInRamOnly || filters.noTokenRequiredOnly;
    if (!needsAutoFill || isFilteredLoadMoreBatching) {
      return;
    }

    if (
      !hasMore ||
      !nextCursor ||
      loading ||
      isFetchingMore ||
      loadMoreError
    ) {
      return;
    }

    if (filteredModels.length >= MODELS_PAGE_SIZE) {
      return;
    }

    if (!nextCursor.startsWith('catalog-buffer:')) {
      return;
    }

    if (autoFillAttemptsRef.current >= FILTERED_LOAD_MORE_MAX_REQUESTS) {
      return;
    }

    if (lastAutoFillCursorRef.current === nextCursor) {
      return;
    }

    autoFillAttemptsRef.current += 1;
    lastAutoFillCursorRef.current = nextCursor;
    handleLoadMore('manual');
  }, [
    activeTab,
    filters.fitsInRamOnly,
    filters.noTokenRequiredOnly,
    filteredModels.length,
    handleLoadMore,
    hasHiddenResources,
    hasMore,
    isFilteredLoadMoreBatching,
    isFetchingMore,
    loadMoreError,
    loading,
    nextCursor,
  ]);

  useEffect(() => {
    if (!isFilteredLoadMoreBatching) {
      return;
    }

    const batch = filteredLoadMoreBatchRef.current;
    const finishBatch = () => {
      filteredLoadMoreBatchRef.current = null;
      setIsFilteredLoadMoreBatching(false);
    };

    if (!batch || batch.sessionIdentity !== sessionIdentity) {
      finishBatch();
      return;
    }

    if (batch.requestPending || loading || isFetchingMore) {
      return;
    }

    if (loadMoreError) {
      finishBatch();
      return;
    }

    if (
      !hasMore
      || !nextCursor
      || filteredModels.length >= batch.targetVisibleCount
      || batch.requestsStarted >= FILTERED_LOAD_MORE_MAX_REQUESTS
    ) {
      finishBatch();
      return;
    }

    if (batch.lastCursor === nextCursor) {
      finishBatch();
      return;
    }

    batch.requestsStarted += 1;
    batch.lastCursor = nextCursor;
    requestFilteredLoadMore(batch);
  }, [
    filteredModels.length,
    filteredLoadMoreCompletion,
    hasMore,
    isFetchingMore,
    isFilteredLoadMoreBatching,
    loadMoreError,
    loading,
    nextCursor,
    requestFilteredLoadMore,
    sessionIdentity,
  ]);

  const hasFilters =
    filters.fitsInRamOnly
    || filters.noTokenRequiredOnly
    || filters.sizeRanges.length > 0;
  const isEmptyDownloadedCatalog = activeTab === 'downloaded'
    && !hasFilters
    && searchQuery.trim().length === 0;

  const hasEmptyWarning = Boolean(warningMessage) && !hasHiddenResources && displayModels.length === 0;
  const checkingCompatibility = activeTab === 'all'
    && filteredModels.length === 0
    && (filters.fitsInRamOnly || filters.sizeRanges.length > 0)
    && displayModels.some((model) => model.sizeResolutionState === 'resolving');
  const hasMorePages = activeTab === 'all' && hasMore && Boolean(nextCursor);
  const isSearchingPages = loading || isRefreshing || isFetchingMore || isFilteredLoadMoreBatching;

  const isGuided = activeTab === 'all' && discoveryMode === 'guided';
  const paginateInCard = filteredModels.length === 0 && !hasEmptyWarning && !isSearchingPages && !checkingCompatibility;
  const pagination = useMemo(() => (activeTab === 'all' && (filteredModels.length > 0 || loadMoreError || hasMorePages) ? (
    <Box className="pt-1">
      {loadMoreError ? (
        <ScreenBanner tone="error" className="mb-2.5">
          <Text colorRole="danger" className="text-sm  ">{loadMoreError}</Text>
        </ScreenBanner>
      ) : null}

      {filteredModels.length > 0 && !shouldAutoLoadMore && hasMorePages ? (
        <Text colorRole="tertiary" className="mb-2 text-xs  ">
          {t(
            'models.paginationLocalSortHint',
            'This sort is applied on-device. Newly loaded models may appear earlier in the list.',
          )}
        </Text>
      ) : null}

      {hasMorePages ? (
        <Button
          action={filteredModels.length ? 'secondary' : 'primary'}
          size="sm"
          testID="models-load-more"
          onPress={handleLoadMorePress}
          disabled={isSearchingPages || checkingCompatibility}
        >
          <ButtonText>
            {isSearchingPages || checkingCompatibility
              ? t('common.loading')
              : loadMoreError
                ? t('common.retry', 'Retry')
                : filteredModels.length ? t('common.more') : t('models.findMore')}
          </ButtonText>
        </Button>
      ) : filteredModels.length > 0 ? (
        <Text colorRole="tertiary" className="text-center text-xs  ">
          {t('models.catalogEnd')}
        </Text>
      ) : null}
    </Box>
  ) : null), [activeTab, checkingCompatibility, filteredModels.length, handleLoadMorePress, hasMorePages,
    isSearchingPages, loadMoreError, shouldAutoLoadMore, t]);
  const footer = paginateInCard ? null : pagination;
  const emptyState = useMemo(() => {
    if (hasEmptyWarning) {
      return null;
    }

    if (checkingCompatibility || isSearchingPages) {
      return (
        <Box className="items-center justify-center gap-2 py-6">
          <Spinner size="small" />
          <Text colorRole="secondary" accessibilityLiveRegion="polite" className="text-center text-sm">
            {checkingCompatibility ? t('models.checkingCompatibility') : t('common.loading')}
          </Text>
        </Box>
      );
    }

    const destinations = new Set<'/document-search' | '/speech'>();
    if (!filteredModels.length && onOpenFeatureSettings && (displayModels.length === 0
      || (activeTab === 'downloaded' && searchQuery.trim()))) {
      const query = searchQuery.trim().toLowerCase();
      for (const model of hiddenResources) {
        if (activeTab === 'downloaded' && (!matchesActiveTab(model, activeTab)
          || (query && !model.name.toLowerCase().includes(query) && !model.id.toLowerCase().includes(query)))) continue;
        for (const role of getModelDiscovery(model).roles) {
          destinations.add(role === 'tts' ? '/speech' : '/document-search');
        }
      }
    }

    return (
      <Box className="flex-1 justify-center py-6">
        <ScreenCard dashed padding="compact" className="items-center">
          {destinations.size > 0 ? (
            <Box className="w-full gap-3">
              <Text colorRole="secondary" textRole="body" className="text-center">
                {t('models.chatCatalogHint')}
              </Text>
              {[...destinations].map(path => (
                <Button key={path} action="secondary" testID={`models-settings-${path.slice(1)}`}
                  onPress={() => onOpenFeatureSettings?.(path)}>
                  <ButtonText>{t(path === '/speech' ? 'tts.title' : 'chat.retrieval.title')}</ButtonText>
                </Button>
              ))}
            </Box>
          ) : (
            <>
              <Text colorRole="secondary" className="text-center text-base font-semibold">
                {hasMorePages
                  ? t('models.noMatchesOnLoadedPages')
                  : isEmptyDownloadedCatalog
                    ? t('models.emptyDownloadedTitle')
                    : t('models.noResults', 'No models found')}
              </Text>
              {!hasMorePages ? (
                <Text colorRole="tertiary" className="mt-2 text-center text-sm">
                  {hasFilters
                    ? t('models.emptyFiltered')
                    : isEmptyDownloadedCatalog
                      ? t('models.emptyDownloadedHint')
                      : t('models.emptySearchHint')}
                </Text>
              ) : null}
            </>
          )}
          {paginateInCard && pagination ? (
            <Box className="mt-3 w-full">{pagination}</Box>
          ) : null}
          {hasFilters && !isGuided ? (
            <Button action={hasMorePages ? 'secondary' : 'primary'} size="sm"
              className="mt-3" onPress={() => clearFilters(activeTab)}>
              <ButtonText>{t('models.clearFilters')}</ButtonText>
            </Button>
          ) : null}
        </ScreenCard>
      </Box>
    );
  }, [activeTab, checkingCompatibility, clearFilters, displayModels.length, filteredModels.length, hasEmptyWarning,
    hasFilters, hasMorePages, hiddenResources, isEmptyDownloadedCatalog, isGuided, isSearchingPages,
    onOpenFeatureSettings, paginateInCard, pagination, searchQuery, t]);

  const discoveryBanner = useMemo(() => {
    if (!isGuided) {
      return null;
    }

    return (
      <ScreenCard padding="compact">
        <Box className="flex-row flex-wrap items-center gap-2">
          <Text colorRole="secondary" className="flex-1 min-w-[132px] text-sm leading-5">
            {hasTokenConfigured
              ? t('models.guidedDiscoveryWithToken')
              : t('models.guidedDiscoveryWithoutToken')}
          </Text>
          <Button action="secondary" size="sm" onPress={showFullCatalog} testID="models-clear-guided-filters">
            <ButtonText>{t('models.showFullCatalog')}</ButtonText>
          </Button>
        </Box>
      </ScreenCard>
    );
  }, [isGuided, hasTokenConfigured, showFullCatalog, t]);

  const openVariantPicker = useCallback((modelId: string) => {
    const model = filteredModels.find((item) => item.id === modelId);
    if (!model || !canSelectModelVariant(model)) {
      return;
    }

    Keyboard.dismiss();
    setVariantPickerModelId(modelId);
  }, [filteredModels]);

  const downloadFromCard = useCatalogModelAction(handleDownload);
  const openPageFromCard = useCatalogModelAction(openModelPage);
  const loadFromCard = useCatalogModelAction(handleLoad);
  const unloadFromCard = useCatalogModelAction(handleUnload);
  const deleteFromCard = useCatalogModelAction(handleDelete);
  const cancelFromCard = useCatalogModelAction(cancelModelDownload);

  const renderModelItem = useCallback<ListRenderItem<ModelMetadata>>(({ item }) => (
    <ModelCardWithRuntimeState
      model={item}
      localModel={localModelsById.get(item.id)}
      activeModelId={engineState.activeModelId}
      onOpenDetails={openModelDetails}
      onDownload={downloadFromCard}
      onConfigureToken={openTokenSettings}
      onOpenModelPage={openPageFromCard}
      selectedVariantId={selectedVariantIds[item.id]}
      activeTab={activeTab}
      onOpenVariantSelector={openVariantPicker}
      onLoad={loadFromCard}
      onOpenSettings={openModelParameters}
      onUnload={unloadFromCard}
      onDelete={deleteFromCard}
      onCancel={cancelFromCard}
      onChat={openChat}
    />
  ), [
    cancelFromCard,
    engineState.activeModelId,
    activeTab,
    deleteFromCard,
    downloadFromCard,
    loadFromCard,
    unloadFromCard,
    localModelsById,
    openChat,
    openModelDetails,
    openPageFromCard,
    openVariantPicker,
    selectedVariantIds,
    openModelParameters,
    openTokenSettings,
  ]);

  const renderItemSeparator = useCallback(() => <Box className="h-2" />, []);
  const renderEmptyState = useCallback(() => emptyState, [emptyState]);
  const renderFooter = useCallback(() => footer, [footer]);
  const isCatalogInitializing = activeTab === 'all' && !isTokenStateHydrated;
  const isCatalogSessionSwitching = dataSessionIdentity !== sessionIdentity;
  const isShowingCatalogLoading = isCatalogInitializing
    || isCatalogSessionSwitching
    || (loading && models.length === 0);

  useEffect(() => {
    // Replacing/removing FlashList content can leave native Glass holding the previous
    // scene even when the viewport size stays fixed. Refresh committed list transitions,
    // not each card's progress/metadata update or every scroll frame.
    requestAndroidLiquidGlassSceneRefresh();
  }, [dataSessionIdentity, filteredModels.length, isShowingCatalogLoading, requestAndroidLiquidGlassSceneRefresh]);
  const isModelWarmingUp = engineState.status === EngineStatus.INITIALIZING;
  const variantPickerModel = useMemo(() => {
    if (!variantPickerModelId) {
      return null;
    }

    const model = filteredModels.find((item) => item.id === variantPickerModelId);
    if (!model || !canSelectModelVariant(model)) {
      return null;
    }

    return getModelForCardDisplay(model, activeTab, selectedVariantIds[model.id]);
  }, [activeTab, filteredModels, selectedVariantIds, variantPickerModelId]);
  const closeVariantPicker = useCallback(() => {
    setVariantPickerModelId(null);
  }, []);
  const selectVariant = useCallback((variantId: string) => {
    if (!variantPickerModelId || !variantPickerModel || !canSelectModelVariant(variantPickerModel)) {
      return;
    }

    setSelectedVariantIds((current) => ({
      ...current,
      [variantPickerModelId]: variantId,
    }));
    setVariantPickerModelId(null);
  }, [variantPickerModel, variantPickerModelId]);
  const listBottomInset = screenLayoutMetrics.contentBottomInset
    + (isModelWarmingUp ? MODEL_WARMUP_BANNER_RESERVED_HEIGHT : 0)
    + paddingBottom;
  const listContentContainerStyle = useMemo(() => ({
    flexGrow: 1,
    paddingTop: listTopInset,
    paddingBottom: listBottomInset,
  }), [listTopInset, listBottomInset]);
  const listHeader = (
    discoveryBanner
    || (engineState.status === EngineStatus.ERROR && engineState.lastError)
    || warningMessage
  ) ? (
    <ScreenStack className="pb-2" gap="compact">
      {discoveryBanner}

      {engineState.status === EngineStatus.ERROR && engineState.lastError ? (
        <ScreenCard padding="compact" tone="error">
          <Text colorRole="danger" className="text-sm font-semibold  ">
            {t('common.errors.modelLoadFailed')}
          </Text>
          <Text colorRole="danger" selectable className="mt-1 text-sm  ">
            {engineState.auxiliaryRestoreError ? t('resources.errors.restore_failed') : engineState.lastError}
          </Text>
          <Box className="mt-3 flex-row gap-2">
            <Button action="secondary" size="sm" onPress={handleDismissEngineError} className="flex-1">
              <ButtonText>{t('common.close')}</ButtonText>
            </Button>
            <Button action="softPrimary" size="sm" onPress={handleReportEngineError} className="flex-1">
              <ButtonText>{t('models.errorReport.reportButton')}</ButtonText>
            </Button>
          </Box>
        </ScreenCard>
      ) : null}

      {warningMessage ? (
        <ScreenCard padding="compact" tone="warning">
          <Text colorRole="warning" className="text-sm  ">{warningMessage}</Text>
          {hasEmptyWarning ? (
            <Button action="secondary" size="sm" className="mt-2 self-start" onPress={handlePullToRefresh}>
              <ButtonText>{t('common.retry')}</ButtonText>
            </Button>
          ) : null}
        </ScreenCard>
      ) : null}
    </ScreenStack>
  ) : null;

  const catalogListContent = (
    <Box
      testID="models-list-viewport"
      onLayout={handleViewportLayout}
      className="flex-1 overflow-hidden"
      style={{ marginTop: viewportTop, marginBottom }}
    >
      {isShowingCatalogLoading ? (
        <Box
          className="flex-1 items-center justify-center pb-8 pt-6"
          style={{ paddingTop: listTopInset }}
        >
          <Spinner size="large" />
          <Text colorRole="tertiary" className="mt-2 ">{t('models.searching', 'Searching Hugging Face...')}</Text>
        </Box>
      ) : (
        <CatalogFlashList
          key={dataSessionIdentity}
          initialScrollOffset={restoredCatalogScrollOffset}
          data={filteredModels}
          extraData={selectedVariantIds}
          keyExtractor={(item) => item.id}
          renderItem={renderModelItem}
          keyboardShouldPersistTaps="handled"
          ItemSeparatorComponent={renderItemSeparator}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={renderEmptyState}
          ListFooterComponent={renderFooter}
          contentContainerStyle={listContentContainerStyle}
          progressViewOffset={listTopInset}
          refreshing={isRefreshing}
          onRefresh={handlePullToRefresh}
          onScrollBeginDrag={handleCatalogScrollBeginDrag}
          onScroll={handleCatalogScroll}
          onLoad={requestAndroidLiquidGlassSceneRefresh}
          scrollEventThrottle={100}
          onEndReached={() => handleLoadMore('auto')}
          onEndReachedThreshold={0.6}
          showsVerticalScrollIndicator={false}
        />
      )}
    </Box>
  );
  const floatingFilterControls = (
    <Box testID="models-floating-filter-row" className="min-h-9">
      <ModelsFilter
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
        onTriggerRowLayout={handleTriggerRowLayout}
        availableHeight={availablePanelHeight}
        filters={filters}
        sort={sort}
        onFitsInRamToggle={(enabled) => setFitsInRamOnly(activeTab, enabled)}
        onNoTokenRequiredToggle={(enabled) => setNoTokenRequiredOnly(activeTab, enabled)}
        onSizeRangeToggle={(sizeRange) => toggleSizeRange(activeTab, sizeRange)}
        onSortChange={(nextSort) => setSort(activeTab, nextSort)}
        onClear={() => clearFilters(activeTab)}
      />
    </Box>
  );
  const standaloneCatalogContent = (
    <>
      {catalogListContent}
      <Box
        className="absolute left-0 right-0 z-20"
        style={{
          top: headerInset + MODEL_CATALOG_FILTER_TOP_OFFSET,
          zIndex: 20,
        }}
      >
        {floatingFilterControls}
      </Box>
    </>
  );
  const blurTargetContent = renderContentContainer
    ? renderContentContainer(catalogListContent, floatingFilterControls)
    : androidContentBlurTargetRef ? (
      standaloneCatalogContent
    ) : (
      <ScreenAndroidContentBlurTarget
        blurTargetRef={warmupContentBlurTargetRef}
        style={styles.warmupContentBlurTarget}
        testID="models-warmup-content-blur-target"
      >
        {standaloneCatalogContent}
      </ScreenAndroidContentBlurTarget>
    );

  return (
    <>
      {blurTargetContent}

      <ModelWarmupBanner
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
        engineState={engineState}
        bottomOffset={tabBarInset}
      />

      <ModelParametersSheet
        {...modelParametersSheetProps}
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
      />
      <ModelVariantPickerSheet
        visible={variantPickerModel !== null}
        model={variantPickerModel}
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
        onSelectVariant={selectVariant}
        onClose={closeVariantPicker}
      />
      <ProjectorChoiceSheet
        visible={projectorChoiceModel !== null}
        model={projectorChoiceModel}
        downloadRequested={Boolean(projectorChoice?.pendingDownload)}
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
        onSelectProjector={handleSelectProjector}
        onClose={closeProjectorChoice}
      />
      <ErrorReportSheet
        {...errorReportSheetProps}
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
      />
    </>
  );
};

const styles = StyleSheet.create({
  warmupContentBlurTarget: {
    flex: 1,
  },
});
