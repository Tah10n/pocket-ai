import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { mmkvStorage } from '../lib/mmkv';
import type { ModelsCatalogTab } from './modelsCatalogTabs';
import { assertPrivateStorageWritable } from '../services/storage';
import { projectorArtifactService, type ProjectorResolutionReason } from '../services/ProjectorArtifactService';
import type { ModelMetadata } from '../types/models';
import type { ProjectorArtifact, ProjectorLifecycleStatus } from '../types/multimodal';
import { resolveEffectiveActiveVariantNativeSupport, type ModelNativeMultimodalSupport } from '../utils/modelCapabilities';
import { getAllModelProjectorCandidates, mapModelProjectorCandidates } from '../utils/effectiveProjectorState';

export type ModelSizeRange = 'small' | 'medium' | 'large';
export type ModelSortField = 'name' | 'lastModified' | 'downloaded' | 'downloads' | 'likes';
export type ModelSortDirection = 'asc' | 'desc';
export type CatalogDiscoveryMode = 'uninitialized' | 'guided' | 'full' | 'custom';
export type ModelsCatalogTabId = ModelsCatalogTab;
// Keep the cold catalog page within one useful viewport plus a small scroll
// buffer. HF tree metadata is resolved per card, so asking for 20 summaries at
// once delayed the first interactive paint and kept the JS thread busy long
// after the user opened the screen.
export const MODELS_PAGE_SIZE = 8;

export interface ModelFilterCriteria {
  fitsInRamOnly: boolean;
  noTokenRequiredOnly: boolean;
  sizeRanges: ModelSizeRange[];
}

export interface ModelSortPreference {
  field: ModelSortField;
  direction: ModelSortDirection;
}

export interface ModelsCatalogTabPreferences {
  filters: ModelFilterCriteria;
  sort: ModelSortPreference;
  discoveryMode: CatalogDiscoveryMode;
}

export type ModelProjectorLifecycleStatus =
  | 'text_only'
  | 'missing'
  | 'ambiguous'
  | ProjectorLifecycleStatus;

export interface ModelProjectorLifecycleState {
  nativeSupport: ModelNativeMultimodalSupport;
  modelId: string;
  status: ModelProjectorLifecycleStatus;
  reason: ProjectorResolutionReason | 'text_only';
  candidates: ProjectorArtifact[];
  selectedProjector?: ProjectorArtifact;
  shouldPromptForChoice: boolean;
  isReady: boolean;
  isDownloading: boolean;
}

interface ModelsStoreState {
  tabPreferences: Record<ModelsCatalogTabId, ModelsCatalogTabPreferences>;
  applyDiscoveryPreset: (options: { hasToken: boolean }) => void;
  syncDiscoveryTokenState: (hasToken: boolean) => void;
  showFullCatalog: () => void;
  setFitsInRamOnly: (tab: ModelsCatalogTabId, enabled: boolean) => void;
  setNoTokenRequiredOnly: (tab: ModelsCatalogTabId, enabled: boolean) => void;
  toggleSizeRange: (tab: ModelsCatalogTabId, sizeRange: ModelSizeRange) => void;
  setSort: (tab: ModelsCatalogTabId, sort: ModelSortPreference) => void;
  clearFilters: (tab: ModelsCatalogTabId) => void;
}

export const DEFAULT_FILTERS: ModelFilterCriteria = {
  fitsInRamOnly: false,
  noTokenRequiredOnly: false,
  sizeRanges: [],
};

export const DEFAULT_SORT: ModelSortPreference = {
  field: 'name',
  direction: 'asc',
};

export const DISCOVERY_SORT: ModelSortPreference = {
  field: 'downloads',
  direction: 'desc',
};

function createDefaultFilters(): ModelFilterCriteria {
  return {
    fitsInRamOnly: false,
    noTokenRequiredOnly: false,
    sizeRanges: [],
  };
}

function createDiscoveryFilters(hasToken: boolean): ModelFilterCriteria {
  return {
    fitsInRamOnly: true,
    noTokenRequiredOnly: !hasToken,
    sizeRanges: [],
  };
}

function createDefaultTabPreferences(): Record<ModelsCatalogTabId, ModelsCatalogTabPreferences> {
  return {
    all: {
      filters: createDefaultFilters(),
      sort: DEFAULT_SORT,
      discoveryMode: 'uninitialized',
    },
    downloaded: {
      filters: createDefaultFilters(),
      sort: DEFAULT_SORT,
      discoveryMode: 'full',
    },
  };
}

function toggleValue<T>(values: T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((current) => current !== value)
    : [...values, value];
}

function isModelSizeRange(value: unknown): value is ModelSizeRange {
  return value === 'small' || value === 'medium' || value === 'large';
}

function isModelSortField(value: unknown): value is ModelSortField {
  return value === 'name'
    || value === 'lastModified'
    || value === 'downloaded'
    || value === 'downloads'
    || value === 'likes';
}

function isModelSortDirection(value: unknown): value is ModelSortDirection {
  return value === 'asc' || value === 'desc';
}

function normalizeFilters(filters: unknown): ModelFilterCriteria {
  const source = (filters ?? {}) as Partial<ModelFilterCriteria>;
  return {
    fitsInRamOnly: source.fitsInRamOnly === true,
    noTokenRequiredOnly: source.noTokenRequiredOnly === true,
    sizeRanges: Array.isArray(source.sizeRanges)
      ? source.sizeRanges.filter(isModelSizeRange)
      : [],
  };
}

function normalizeSort(sort: unknown): ModelSortPreference {
  const source = (sort ?? {}) as { field?: unknown; direction?: unknown };

  if (source.field === 'size') {
    return {
      field: 'lastModified',
      direction: 'desc',
    };
  }

  return {
    field: isModelSortField(source.field) ? source.field : DEFAULT_SORT.field,
    direction: isModelSortDirection(source.direction) ? source.direction : DEFAULT_SORT.direction,
  };
}

function normalizeDiscoveryMode(value: unknown): CatalogDiscoveryMode | undefined {
  return value === 'uninitialized'
    || value === 'guided'
    || value === 'full'
    || value === 'custom'
    ? value
    : undefined;
}

function hasNonDefaultPreferences(
  filters: ModelFilterCriteria,
  sort: ModelSortPreference,
): boolean {
  return (
    filters.fitsInRamOnly
    || filters.noTokenRequiredOnly
    || filters.sizeRanges.length > 0
    || sort.field !== DEFAULT_SORT.field
    || sort.direction !== DEFAULT_SORT.direction
  );
}

function resolvePersistedDiscoveryMode(
  previousVersion: number,
  persistedDiscoveryMode: CatalogDiscoveryMode | undefined,
  filters: ModelFilterCriteria,
  sort: ModelSortPreference,
): CatalogDiscoveryMode {
  return previousVersion < 3
    ? (
      persistedDiscoveryMode === 'guided' || persistedDiscoveryMode === 'full'
        ? persistedDiscoveryMode
        : hasNonDefaultPreferences(filters, sort)
          ? 'custom'
          : 'uninitialized'
    )
    : persistedDiscoveryMode
      ?? (hasNonDefaultPreferences(filters, sort) ? 'custom' : 'uninitialized');
}

export function selectModelProjectorLifecycleState(model: ModelMetadata): ModelProjectorLifecycleState {
  const nativeSupport = resolveEffectiveActiveVariantNativeSupport(model);
  if (!nativeSupport.vision && !nativeSupport.audio) {
    return {
      nativeSupport,
      modelId: model.id,
      status: 'text_only',
      reason: 'text_only',
      candidates: [],
      shouldPromptForChoice: false,
      isReady: false,
      isDownloading: false,
    };
  }

  const resolution = projectorArtifactService.resolveProjectorForModel(model);
  if (resolution.status === 'ambiguous') {
    return {
      nativeSupport,
      modelId: model.id,
      status: 'ambiguous',
      reason: resolution.reason,
      candidates: resolution.candidates,
      shouldPromptForChoice: true,
      isReady: false,
      isDownloading: false,
    };
  }

  const selectedProjector = resolution.selectedProjector;
  const status = selectedProjector?.lifecycleStatus ?? 'missing';

  return {
    nativeSupport,
    modelId: model.id,
    status,
    reason: resolution.reason,
    candidates: resolution.candidates,
    selectedProjector,
    shouldPromptForChoice: false,
    isReady: status === 'downloaded' || status === 'active',
    isDownloading: status === 'queued' || status === 'downloading' || status === 'paused',
  };
}

export function clearModelProjectorLocalState(model: ModelMetadata): ModelMetadata {
  const hasProjectorArtifactRuntimeState = model.artifacts?.some((artifact) => (
    artifact.kind === 'multimodal_projector'
    && (
      artifact.installState !== 'remote'
      || artifact.localPath !== undefined
      || artifact.resumeData !== undefined
      || artifact.downloadProgress !== undefined
      || artifact.integrity !== undefined
      || artifact.errorCode !== undefined
      || artifact.errorMessage !== undefined
      || artifact.updatedAt !== undefined
    )
  )) === true;
  if (
    getAllModelProjectorCandidates(model).length === 0
    && !model.multimodalReadiness
    && !hasProjectorArtifactRuntimeState
  ) {
    return model;
  }

  const modelWithoutProjectorLocalState = mapModelProjectorCandidates(model, (projector) => ({
    ...projector,
    localPath: undefined,
    resumeData: undefined,
    downloadProgress: undefined,
    lifecycleStatus: 'available',
    ...(projector.matchStatus === 'failed'
      ? { matchStatus: 'matched' as const, matchReason: undefined }
      : {}),
  }));

  return {
    ...modelWithoutProjectorLocalState,
    multimodalReadiness: undefined,
    artifacts: modelWithoutProjectorLocalState.artifacts?.map((artifact) => {
      if (artifact.kind !== 'multimodal_projector') {
        return artifact;
      }

      const {
        localPath: _localPath,
        resumeData: _resumeData,
        downloadProgress: _downloadProgress,
        integrity: _integrity,
        errorCode: _errorCode,
        errorMessage: _errorMessage,
        updatedAt: _updatedAt,
        ...stableArtifact
      } = artifact;
      return {
        ...stableArtifact,
        installState: 'remote' as const,
      };
    }),
  };
}

export const useModelsStore = create<ModelsStoreState>()(
  persist(
    (set) => {
      const setWhenPrivateStorageWritable: typeof set = (partial, replace) => {
        assertPrivateStorageWritable();
        return (set as any)(partial, replace);
      };

      return {
        tabPreferences: {
          ...createDefaultTabPreferences(),
        },

        applyDiscoveryPreset: ({ hasToken }) =>
          setWhenPrivateStorageWritable((state) => ({
          tabPreferences: {
            ...state.tabPreferences,
            all: {
              filters: createDiscoveryFilters(hasToken),
              sort: DISCOVERY_SORT,
              discoveryMode: 'guided',
            },
          },
          })),

        syncDiscoveryTokenState: (hasToken) =>
          setWhenPrivateStorageWritable((state) => {
          const allPreferences = state.tabPreferences.all;
          if (allPreferences.discoveryMode !== 'guided') {
            return state;
          }

          const nextFilters = createDiscoveryFilters(hasToken);
          const noFilterChange =
            allPreferences.filters.fitsInRamOnly === nextFilters.fitsInRamOnly
            && allPreferences.filters.noTokenRequiredOnly === nextFilters.noTokenRequiredOnly
            && allPreferences.filters.sizeRanges.length === 0;
          const noSortChange =
            allPreferences.sort.field === DISCOVERY_SORT.field
            && allPreferences.sort.direction === DISCOVERY_SORT.direction;

          if (noFilterChange && noSortChange) {
            return state;
          }

          return {
            tabPreferences: {
              ...state.tabPreferences,
              all: {
                ...allPreferences,
                filters: nextFilters,
                sort: DISCOVERY_SORT,
              },
            },
          };
          }),

        showFullCatalog: () =>
          setWhenPrivateStorageWritable((state) => ({
          tabPreferences: {
            ...state.tabPreferences,
            all: {
              ...state.tabPreferences.all,
              filters: createDefaultFilters(),
              discoveryMode: 'full',
            },
          },
          })),

        setFitsInRamOnly: (tab, enabled) =>
          setWhenPrivateStorageWritable((state) => ({
          tabPreferences: {
            ...state.tabPreferences,
            [tab]: {
              ...state.tabPreferences[tab],
              filters: { ...state.tabPreferences[tab].filters, fitsInRamOnly: enabled },
              discoveryMode: 'custom',
            },
          },
          })),

        setNoTokenRequiredOnly: (tab, enabled) =>
          setWhenPrivateStorageWritable((state) => ({
          tabPreferences: {
            ...state.tabPreferences,
            [tab]: {
              ...state.tabPreferences[tab],
              filters: { ...state.tabPreferences[tab].filters, noTokenRequiredOnly: enabled },
              discoveryMode: 'custom',
            },
          },
          })),

        toggleSizeRange: (tab, sizeRange) =>
          setWhenPrivateStorageWritable((state) => ({
          tabPreferences: {
            ...state.tabPreferences,
            [tab]: {
              ...state.tabPreferences[tab],
              filters: {
                ...state.tabPreferences[tab].filters,
                sizeRanges: toggleValue(state.tabPreferences[tab].filters.sizeRanges, sizeRange),
              },
              discoveryMode: 'custom',
            },
          },
          })),

        setSort: (tab, sort) =>
          setWhenPrivateStorageWritable((state) => ({
          tabPreferences: {
            ...state.tabPreferences,
            [tab]: {
              ...state.tabPreferences[tab],
              sort,
              discoveryMode: 'custom',
            },
          },
          })),

        clearFilters: (tab) =>
          setWhenPrivateStorageWritable((state) => ({
          tabPreferences: {
            ...state.tabPreferences,
            [tab]: {
              ...state.tabPreferences[tab],
              filters: createDefaultFilters(),
              discoveryMode: 'full',
            },
          },
          })),
      };
    },
    {
      name: 'models-list-preferences',
      version: 6,
      skipHydration: true,
      storage: createJSONStorage(() => mmkvStorage),
      partialize: (state) => ({ tabPreferences: state.tabPreferences }),
      merge: (persistedState, currentState) => {
        const state = (persistedState ?? {}) as Partial<ModelsStoreState> & {
          tabPreferences?: unknown;
        };
        const persistedPreferences = (state.tabPreferences ?? {}) as Partial<Record<
          ModelsCatalogTabId,
          Partial<ModelsCatalogTabPreferences>
        >>;

        const allFilters = normalizeFilters(
          persistedPreferences.all?.filters ?? currentState.tabPreferences.all.filters,
        );
        const allSort = normalizeSort(
          persistedPreferences.all?.sort ?? currentState.tabPreferences.all.sort,
        );
        const allDiscoveryMode = normalizeDiscoveryMode(persistedPreferences.all?.discoveryMode)
          ?? (hasNonDefaultPreferences(allFilters, allSort) ? 'custom' : currentState.tabPreferences.all.discoveryMode);

        const downloadedFilters = normalizeFilters(
          persistedPreferences.downloaded?.filters ?? currentState.tabPreferences.downloaded.filters,
        );
        const downloadedSort = normalizeSort(
          persistedPreferences.downloaded?.sort ?? currentState.tabPreferences.downloaded.sort,
        );
        const downloadedDiscoveryMode = normalizeDiscoveryMode(persistedPreferences.downloaded?.discoveryMode)
          ?? (hasNonDefaultPreferences(downloadedFilters, downloadedSort) ? 'custom' : currentState.tabPreferences.downloaded.discoveryMode);

        return {
          ...currentState,
          ...state,
          tabPreferences: {
            all: {
              filters: allFilters,
              sort: allSort,
              discoveryMode: allDiscoveryMode,
            },
            downloaded: {
              filters: downloadedFilters,
              sort: downloadedSort,
              discoveryMode: downloadedDiscoveryMode,
            },
          },
        };
      },
      migrate: (persistedState, version) => {
        const previousVersion = typeof version === 'number' ? version : 0;
        const state = (persistedState ?? {}) as any;

        const legacyFilters = normalizeFilters(state.filters);
        const legacySort = normalizeSort(state.sort);
        const legacyDiscoveryMode = resolvePersistedDiscoveryMode(
          previousVersion,
          normalizeDiscoveryMode(state.discoveryMode),
          legacyFilters,
          legacySort,
        );

        const persistedPreferences = state.tabPreferences as ModelsStoreState['tabPreferences'] | undefined;
        const allSource = previousVersion >= 5 ? persistedPreferences?.all : undefined;
        const downloadedSource = previousVersion >= 5 ? persistedPreferences?.downloaded : undefined;

        const allFilters = normalizeFilters(allSource?.filters ?? legacyFilters);
        const allSort = normalizeSort(allSource?.sort ?? legacySort);
        const allPersistedDiscoveryMode = normalizeDiscoveryMode(allSource?.discoveryMode ?? legacyDiscoveryMode);
        const allDiscoveryMode = resolvePersistedDiscoveryMode(
          previousVersion,
          allPersistedDiscoveryMode,
          allFilters,
          allSort,
        );

        const downloadedFilters = previousVersion >= 5
          ? normalizeFilters(downloadedSource?.filters)
          : createDefaultFilters();
        const downloadedSort = previousVersion >= 5
          ? normalizeSort(downloadedSource?.sort)
          : DEFAULT_SORT;
        const downloadedDiscoveryMode = previousVersion >= 5
          ? (
            normalizeDiscoveryMode(downloadedSource?.discoveryMode)
              ?? (hasNonDefaultPreferences(downloadedFilters, downloadedSort) ? 'custom' : 'full')
          )
          : 'full';

        return {
          tabPreferences: {
            all: {
              filters: allFilters,
              sort: allSort,
              discoveryMode: allDiscoveryMode,
            },
            downloaded: {
              filters: downloadedFilters,
              sort: downloadedSort,
              discoveryMode: downloadedDiscoveryMode,
            },
          },
        };
      },
    },
  ),
);

export function resetModelsStoreForPrivateStorageReset(): void {
  useModelsStore.setState({
    tabPreferences: createDefaultTabPreferences(),
  });
  void useModelsStore.persist.clearStorage();
}
