import DeviceInfo from 'react-native-device-info';
import { getModelFileIdentity, inferModelRoleEvidence, mergeModelRoleEvidence } from '../utils/modelRoles';
import { LifecycleStatus, ModelAccessState, type ModelMetadata, type ModelVariant } from '../types/models';
import type {
  ModelChatModality,
  MultimodalReadinessState,
  MultimodalSupportModality,
  ProjectorArtifact,
} from '../types/multimodal';
import { hardwareListenerService } from './HardwareListenerService';
import { registry } from './LocalStorageRegistry';
import { huggingFaceTokenService } from './HuggingFaceTokenService';
import { normalizePersistedModelMetadata } from './ModelMetadataNormalizer';
import { performanceMonitor } from './PerformanceMonitor';
import { getPrivacySafeErrorLogDetails } from './AppError';
import type { SystemMemorySnapshot } from './SystemMetricsService';
import { uniqueByKey } from '../utils/uniqueBy';
import {
  ModelCatalogCacheStore,
  sanitizeAnonymousCatalogModel,
  sanitizeCatalogModelRuntimeState,
  type CatalogCacheAuthScope,
  type CatalogCacheScope,
} from './ModelCatalogCacheStore';
import { extractReadmeData } from './ModelReadmeParser';
import {
  buildHeaders,
  fetchWithTimeout,
  ModelCatalogError,
  parseNextCursor,
  resolveRequestAuthToken,
  resolveRetryAfterMs,
} from './ModelCatalogHttpClient';
import {
  buildCatalogModelVariants,
  CATALOG_SEARCH_VARIANT_LIMIT,
  filterCatalogSearchModels,
  getFileName,
  getFileSha,
  getFileSize,
  isEligibleGgufEntry,
  isPreferredQuantFileName,
  isSupportedGgufFileName,
  limitModelVariants,
  selectTreeEntryForModel,
} from './ModelCatalogFileSelector';
import {
  attachSpeculativeDecodingToVariants,
  attachMemoryFitToVariants,
  buildMtpDraftArtifactFromEntries,
  buildProjectorCandidatesFromEntries,
  buildModelMetadataFromPayload,
  createFallbackModel,
  resolveMemoryFitSummary,
  resolveMergedMaxContextTokens,
  resolveStringArrayMetadata,
  resolveStringMetadata,
  resolveSummaryMaxContextTokens,
  transformHFResponse,
} from './ModelCatalogTransformer';
import {
  buildHuggingFaceModelApiUrl,
  buildHuggingFaceRawUrl,
  buildHuggingFaceResolveUrl,
  buildHuggingFaceTreeUrl,
  getHuggingFaceModelUrl,
  HF_BASE_URL,
} from '../utils/huggingFaceUrls';
import { applyDefaultCatalogModelVariantSelection, applyModelVariantSelectionIfAvailable } from '../utils/modelVariants';
import { hasSplitOrManagedGgufSelection, isSplitOrManagedGgufFileName } from '../utils/ggufSelection';
import { resolveActiveModelVariant } from '../utils/activeModelVariant';
import { dedupeModelVariantsByIdentity } from '../utils/modelVariantIdentity';
import {
  getModelDisplayArtifactSizeBytes,
  getProjectorMemoryFitSizeBytes,
  getSpeculativeDraftMemoryFitSizeBytes,
} from '../utils/modelSize';
import {
  inferDeclaredInputCapabilities,
  mergeInputCapabilitySnapshots,
} from '../utils/modelInputCapabilities';
import {
  getEffectiveActiveVariantKeys,
  getEffectiveActiveVariantProjectorCandidates,
  getEffectiveActiveVariantSelectedProjectorId,
  modelExplicitlySupportsActiveVariantModality,
  projectorArtifactMatchesCandidate,
  resolveEffectiveActiveVariantNativeSupport,
  resolveModelChatModalities,
  resolveModelNativeMultimodalSupport,
} from '../utils/modelCapabilities';
import {
  isMultimodalReadinessReusableForModel,
  normalizeMultimodalReadinessState,
} from '../utils/multimodalReadiness';
import { mergeProjectorCandidatesWithRuntimeStateAndIdMap } from '../utils/projectorRuntimeState';
import { canonicalizeProjectorCandidateAliases } from '../utils/projectorIdentity';
import { isManagedCompanionArtifact, mergeModelArtifacts } from '../utils/modelArtifacts';
import {
  getConfiguredMtpDraftArtifact,
  resolveEffectiveSpeculativeDecoding,
} from '../utils/modelSpeculativeDecoding';
import { getModelLoadParametersForModel } from './SettingsStore';
import {
  getCompatibleLocalDownloadStatePatch,
  resolveVerifiedLocalShaCompatibility,
} from './ModelIntegrityMetadata';
import {
  REQUEST_AUTH_POLICY,
  type CatalogBatchResult,
  type CatalogCacheEntry,
  type CatalogRequestContext,
  type HuggingFaceModelSummary,
  type HuggingFaceModelsPage,
  type HuggingFaceTreeEntry,
  type HuggingFaceTreeResponse,
  type HuggingFaceTreeStopReason,
  type ReadmeModelData,
  type RequestAuthPolicy,
  type ResolvedFileProbeCacheEntry,
  type ResolveTreeAccessStateOptions,
} from '../types/huggingFace';

export type CatalogServerSort = 'downloads' | 'likes' | 'lastModified';
export type CatalogMetadataResolution = 'blocking' | 'deferred';
export type ModelCatalogCacheInvalidationSource = 'replay' | 'hydrate' | 'manual' | 'token' | 'unknown';
export { ModelCatalogError, getModelCatalogErrorMessage, type ModelCatalogErrorCode } from './ModelCatalogHttpClient';

type CacheInvalidationListener = (revision: number, source: ModelCatalogCacheInvalidationSource) => void;
type MetadataUpdateListener = (update: ModelCatalogMetadataUpdate) => void;

const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const PERSISTENT_CACHE_MAX_AGE = 24 * 60 * 60 * 1000; // 24 hours
const ACCESS_PROBE_CACHE_TTL = 2 * 60 * 1000; // 2 minutes
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000;
const MAX_RATE_LIMIT_BACKOFF_MS = 15 * 60 * 1000;
// Keep one buffered page for fast first load-more without hydrating three pages on entry.
const CATALOG_PREFETCH_PAGES = 2;
const CATALOG_PREFETCH_MAX_LIMIT = 60;
const HF_TREE_PAGINATION_MAX_PAGES = 20;
const HF_TREE_SEARCH_PAGINATION_MAX_PAGES = 4;
const HF_TREE_DETAIL_PAGINATION_MAX_PAGES = HF_TREE_SEARCH_PAGINATION_MAX_PAGES;
const HF_TREE_PROJECTOR_PAGINATION_MAX_PAGES = HF_TREE_PAGINATION_MAX_PAGES;
const HF_TREE_PREFERRED_LOOKAHEAD_PAGES = 2;
const SEARCH_CACHE_MAX_ENTRIES = 120;
const BUFFERED_SEARCH_CACHE_MAX_AGE = 20 * 60 * 1000; // 20 minutes
const MODEL_SNAPSHOT_CACHE_MAX_ENTRIES = 2000;
const ACCESS_PROBE_CACHE_MAX_ENTRIES = 500;
const PERSISTENT_CACHE_HYDRATION_WAIT_TIMEOUT_MS = 1000;
const CATALOG_SEARCH_REQUEST_TIMEOUT_MS = 8000;
const DEFERRED_CATALOG_MAX_EMPTY_PAGES = 2;
const DEFERRED_METADATA_BATCH_SIZE = 4;
const DEFERRED_METADATA_TREE_MAX_PAGES = 1;

export const HUGGING_FACE_TOKEN_SETTINGS_URL = `${HF_BASE_URL}/settings/tokens`;
export { getHuggingFaceModelUrl };

function hasNewLocalFile(before: ModelMetadata | undefined, current: ModelMetadata | undefined): boolean {
  if (!current?.localPath) return false;
  return !before || current.localPath !== before.localPath
    || getModelFileIdentity(current) !== getModelFileIdentity(before);
}

class StaleCatalogAuthError extends Error {
  constructor() {
    super('Catalog auth context changed while the request was in flight');
    this.name = 'StaleCatalogAuthError';
  }
}

class StaleCatalogRequestError extends Error {
  constructor() {
    super('Catalog request was cancelled because its result is no longer needed');
    this.name = 'StaleCatalogRequestError';
  }
}

export interface ModelCatalogSearchResult {
  models: ModelMetadata[];
  hasMore: boolean;
  nextCursor: string | null;
  warning?: ModelCatalogError;
  isFallback?: boolean;
}

export type ModelCatalogSearchOptions = {
  cursor?: string | null;
  pageSize?: number;
  sort?: CatalogServerSort | null;
  forceRefresh?: boolean;
  gated?: boolean;
  metadataResolution?: CatalogMetadataResolution;
};

export type CatalogSearchCancellationReason =
  | 'superseded'
  | 'unmount'
  | 'manual_clear'
  | 'dispose'
  | 'consumer';

export interface CatalogSearchSession {
  cancelPendingRequests(reason?: CatalogSearchCancellationReason): void;
  dispose(): void;
}

export type CatalogRequestOptions = {
  signal?: AbortSignal;
};

export type ModelCatalogMetadataUpdate = {
  query: string;
  sort: CatalogServerSort | null;
  gated: boolean | undefined;
  models: ModelMetadata[];
  removedModelIds: string[];
};

type RefreshModelMetadataOptions = {
  includeDetails?: boolean;
  signal?: AbortSignal;
};

type ResolveMissingModelMetadataOptions = {
  treeProbeMode?: 'bounded' | 'full';
  treeProbeMaxPages?: number;
  resolveProjectorAwareModels?: boolean;
  batchSize?: number;
  onBatchResolved?: (input: {
    requestedModelIds: string[];
    models: ModelMetadata[];
  }) => void;
  shouldContinue?: () => boolean;
  signal?: AbortSignal;
};

type FetchModelTreeOptions = {
  expectedFileName?: string;
  allowTargetEarlyStop?: boolean;
  maxPages?: number;
  signal?: AbortSignal;
};

type CatalogSearchSessionState = {
  id: number;
  generation: number;
  controller: AbortController;
  disposed: boolean;
};

type CatalogSearchRequestScope = {
  session: CatalogSearchSession;
  sessionId: number;
  generation: number;
  signal: AbortSignal;
};

type CatalogMemoryFitContext = {
  totalMemoryBytes: number | null;
  systemMemorySnapshot: SystemMemorySnapshot | null;
};

type ProjectorMetadataMerge = Pick<ModelMetadata, 'projectorCandidates' | 'selectedProjectorId' | 'multimodalReadiness'>;

type ProjectorMetadataFilterOptions = {
  artifactRequirements?: ModelMetadata['artifacts'];
  fallbackModel?: ModelMetadata;
  fallbackProjectorIds?: ReadonlySet<string>;
};

type ModelCatalogServiceOptions = {
  hydratePersistentCacheOnCreate?: boolean;
};

type DeferredMetadataResolutionInput = {
  cacheKey: string;
  cacheRequestId: number;
  cacheOperationGeneration: number;
  signal: AbortSignal;
  query: string;
  normalizedQuery: string;
  cursor: string | null;
  pageSize: number;
  sort: CatalogServerSort | null;
  gated: boolean | undefined;
  catalogSearchHasAuthScope: boolean;
  memoryFitContext: CatalogMemoryFitContext;
  requestContext: CatalogRequestContext;
  models: ModelMetadata[];
};

type PersistAnonymousSearchInput = Pick<
  DeferredMetadataResolutionInput,
  'normalizedQuery' | 'cursor' | 'pageSize' | 'sort' | 'gated' | 'catalogSearchHasAuthScope'
> & {
  result: Omit<ModelCatalogSearchResult, 'warning'>;
};

type ActiveCatalogRequest = {
  scope: 'search' | 'background';
  authScope: CatalogCacheAuthScope;
  authVersion: number;
};

type CatalogResourceFetchOptions<T> = {
  scope?: ActiveCatalogRequest['scope'];
  timeoutMs?: number;
  requestContext?: CatalogRequestContext;
  consume?: (response: Response) => Promise<T> | T;
};

type SharedCatalogRequestConsumer = {
  signal?: AbortSignal;
  abortListener?: () => void;
};

type SharedCatalogRequestEntry<T> = {
  promise: Promise<T>;
  controller: AbortController;
  consumers: Map<number, SharedCatalogRequestConsumer>;
  settled: boolean;
  authScope: CatalogCacheAuthScope;
  authVersion: number;
};

type CatalogResponseBody<T> = {
  response: Response;
  body: T | undefined;
};

type ModelCatalogSearchCacheEntry = CatalogCacheEntry<Omit<ModelCatalogSearchResult, 'warning'>> & {
  isReusableFirstPage: boolean;
  lastAccessSequence: number;
  deferredMetadataPending?: boolean;
  deferredMetadataRequestKey?: string;
};

type ModelCatalogBatchResult = CatalogBatchResult & {
  bufferedCacheKeys?: string[];
};

export class ModelCatalogService {
  private searchCache: Map<string, ModelCatalogSearchCacheEntry> = new Map();
  private searchRequestCache: Map<string, Promise<ModelCatalogSearchResult>> = new Map();
  private modelSnapshotCache: Map<string, ModelMetadata> = new Map();
  private persistentCache: ModelCatalogCacheStore;
  private authCacheVersion = huggingFaceTokenService.getCachedRevision();
  private bufferedCursorSequence = 0;
  private searchCacheAccessSequence = 0;
  private searchRequestSequence = 0;
  private rateLimitUntilByAuthScope: Record<CatalogCacheAuthScope, number> = { anon: 0, auth: 0 };
  private rateLimitBackoffMsByAuthScope: Record<CatalogCacheAuthScope, number> = { anon: 0, auth: 0 };
  private cacheInvalidationRevision = 0;
  private cacheInvalidationListeners: Set<CacheInvalidationListener> = new Set();
  private metadataUpdateListeners: Set<MetadataUpdateListener> = new Set();
  private deferredMetadataRequestCache: Map<string, SharedCatalogRequestEntry<void>> = new Map();
  private treeRequestCache: Map<string, SharedCatalogRequestEntry<HuggingFaceTreeResponse>> = new Map();
  private readmeRequestCache: Map<string, SharedCatalogRequestEntry<ReadmeModelData | undefined>> = new Map();
  private resolvedFileProbeCache: Map<string, SharedCatalogRequestEntry<ModelAccessState | null>> = new Map();
  private resolvedFileProbeStateCache: Map<string, ResolvedFileProbeCacheEntry> = new Map();
  private activeNetworkRequestControllers: Map<AbortController, ActiveCatalogRequest> = new Map();
  private catalogSearchSessions: Map<CatalogSearchSession, CatalogSearchSessionState> = new Map();
  private defaultCatalogSearchSession: CatalogSearchSession | null = null;
  private catalogSearchSessionSequence = 0;
  private sharedRequestConsumerSequence = 0;
  private catalogSearchGeneration = 0;
  private cacheOperationGeneration = 0;
  private persistentCacheHydrationGeneration = 0;
  private lastMemoryFitContext: CatalogMemoryFitContext | null = null;
  private persistentCacheHydrated: boolean;
  private persistentCacheHydrationAttemptSettled: boolean;
  private persistentCacheHydrationAttemptPromise: Promise<void>;
  private resolvePersistentCacheHydrationAttempt: (() => void) | undefined;
  private persistentCacheHydrationFailOpenTimer: ReturnType<typeof setTimeout> | undefined;
  private incrementalPersistentCacheHydrationPromise: Promise<void> | null = null;
  private readonly unsubscribeFromTokenService: () => void;
  private isDisposed = false;

  constructor(options: ModelCatalogServiceOptions = {}) {
    const hydratePersistentCacheOnCreate = options.hydratePersistentCacheOnCreate !== false;
    this.persistentCache = new ModelCatalogCacheStore({
      hydrateOnCreate: hydratePersistentCacheOnCreate,
    });
    this.persistentCacheHydrated = hydratePersistentCacheOnCreate;
    this.persistentCacheHydrationAttemptSettled = hydratePersistentCacheOnCreate;
    this.persistentCacheHydrationAttemptPromise = hydratePersistentCacheOnCreate
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
        this.resolvePersistentCacheHydrationAttempt = resolve;
      });
    this.unsubscribeFromTokenService = huggingFaceTokenService.subscribe((_state, source) => {
      if (source === 'replay') {
        return;
      }

      this.authCacheVersion = huggingFaceTokenService.getCachedRevision();
      this.invalidateAuthScopedCatalogState();
      if (source === 'mutation') {
        this.persistentCache.clearSnapshots();
      } else {
        this.persistentCache.clearSnapshotsForScope('auth');
      }
      this.emitCacheInvalidation('token');
    });
  }

  public dispose(): void {
    this.isDisposed = true;
    this.persistentCacheHydrationGeneration += 1;
    this.cancelAllPendingNetworkRequests('dispose');
    for (const state of this.catalogSearchSessions.values()) {
      state.controller.abort();
      state.disposed = true;
    }
    this.catalogSearchSessions.clear();
    this.defaultCatalogSearchSession = null;
    this.completePersistentCacheHydrationAttempt();
    this.cacheInvalidationListeners.clear();
    this.metadataUpdateListeners.clear();
    this.unsubscribeFromTokenService();
  }

  public getPersistentCacheBytes(): number {
    return this.persistentCache.getPersistedSizeBytes();
  }

  public hydratePersistentCache(): void {
    if (this.persistentCacheHydrated) {
      this.completePersistentCacheHydrationAttempt();
      return;
    }

    // Supersede any incremental parser already in flight. Its store-level
    // payload is stale after this synchronous barrier, and its service-level
    // completion must not emit a second hydrate event.
    this.persistentCacheHydrationGeneration += 1;
    const span = performanceMonitor.startSpan('catalog.hydratePersistentCache');
    try {
      this.persistentCache.hydrate();
      this.persistentCacheHydrated = true;
      this.completePersistentCacheHydrationAttempt();
      span.end({ outcome: 'success' });
      // A mounted online catalog may already be waiting for hydration before
      // starting its network refresh. Notify it so the persisted page can paint
      // immediately while that refresh continues in the background.
      this.emitCacheInvalidation('hydrate');
    } catch (error) {
      // Unblock callers so a transient cache-tier failure cannot stall catalog
      // access indefinitely. A later explicit hydration call remains retryable.
      this.completePersistentCacheHydrationAttempt();
      span.end({ outcome: 'error' });
      throw error;
    }
  }

  public hydratePersistentCacheIncrementally(): Promise<void> {
    if (this.persistentCacheHydrated) {
      this.completePersistentCacheHydrationAttempt();
      return Promise.resolve();
    }

    if (this.incrementalPersistentCacheHydrationPromise) {
      return this.incrementalPersistentCacheHydrationPromise;
    }

    // Give each retry a distinct epoch so a later clear or synchronous hydrate
    // can make its eventual completion observationally stale.
    this.persistentCacheHydrationGeneration += 1;
    const hydrationGeneration = this.persistentCacheHydrationGeneration;
    const span = performanceMonitor.startSpan('catalog.hydratePersistentCache');
    const hydrationPromise = this.persistentCache.hydrateIncrementally()
      .then((didApplyHydration) => {
        if (hydrationGeneration !== this.persistentCacheHydrationGeneration || this.isDisposed) {
          span.end({ outcome: 'stale' });
          return;
        }
        this.persistentCacheHydrated = true;
        this.completePersistentCacheHydrationAttempt();
        if (!didApplyHydration) {
          span.end({ outcome: 'noop' });
          return;
        }
        span.end({ outcome: 'success' });
        this.emitCacheInvalidation('hydrate');
      })
      .catch((error) => {
        if (hydrationGeneration !== this.persistentCacheHydrationGeneration || this.isDisposed) {
          span.end({ outcome: 'stale' });
          return;
        }
        this.completePersistentCacheHydrationAttempt();
        span.end({ outcome: 'error' });
        throw error;
      })
      .finally(() => {
        if (this.incrementalPersistentCacheHydrationPromise === hydrationPromise) {
          this.incrementalPersistentCacheHydrationPromise = null;
        }
      });
    this.incrementalPersistentCacheHydrationPromise = hydrationPromise;
    return hydrationPromise;
  }

  private completePersistentCacheHydrationAttempt(): void {
    if (this.persistentCacheHydrationFailOpenTimer !== undefined) {
      clearTimeout(this.persistentCacheHydrationFailOpenTimer);
      this.persistentCacheHydrationFailOpenTimer = undefined;
    }

    if (this.persistentCacheHydrationAttemptSettled) {
      return;
    }

    this.persistentCacheHydrationAttemptSettled = true;
    const resolve = this.resolvePersistentCacheHydrationAttempt;
    this.resolvePersistentCacheHydrationAttempt = undefined;
    resolve?.();
  }

  private async waitForPersistentCacheHydrationAttempt(): Promise<void> {
    if (this.persistentCacheHydrationAttemptSettled) {
      return;
    }

    if (this.persistentCacheHydrationFailOpenTimer === undefined) {
      this.persistentCacheHydrationFailOpenTimer = setTimeout(() => {
        this.completePersistentCacheHydrationAttempt();
      }, PERSISTENT_CACHE_HYDRATION_WAIT_TIMEOUT_MS);
    }

    await this.persistentCacheHydrationAttemptPromise;
  }

  public subscribeCacheInvalidations(listener: CacheInvalidationListener): () => void {
    this.cacheInvalidationListeners.add(listener);
    this.notifyCacheInvalidation(listener, this.cacheInvalidationRevision, 'replay');
    return () => {
      this.cacheInvalidationListeners.delete(listener);
    };
  }

  public subscribeMetadataUpdates(listener: MetadataUpdateListener): () => void {
    this.metadataUpdateListeners.add(listener);
    return () => {
      this.metadataUpdateListeners.delete(listener);
    };
  }

  public clearCache(
    source: Exclude<ModelCatalogCacheInvalidationSource, 'replay' | 'hydrate'> = 'unknown',
  ): void {
    if (source === 'token') {
      this.invalidateAuthScopedCatalogState();
      this.persistentCache.clearSnapshots();
      this.emitCacheInvalidation(source);
      return;
    }

    this.clearVolatileCache(source, { emit: false });
    this.persistentCacheHydrationGeneration += 1;

    this.persistentCache.clearAll();

    // Both clear paths leave the store synchronously hydrated: clearAll starts
    // from an empty state, while clearSnapshots preserves search entries via a
    // synchronous hydration barrier.
    this.persistentCacheHydrated = true;
    this.completePersistentCacheHydrationAttempt();

    this.emitCacheInvalidation(source);
  }

  private clearVolatileCache(
    source: Exclude<ModelCatalogCacheInvalidationSource, 'replay' | 'hydrate'> = 'unknown',
    options: { emit?: boolean } = {},
  ): void {
    this.cancelAllPendingNetworkRequests(source === 'manual' ? 'manual_clear' : 'consumer');
    this.bufferedCursorSequence = 0;
    this.searchCacheAccessSequence = 0;
    this.searchCache.clear();
    this.searchRequestCache.clear();
    this.deferredMetadataRequestCache.clear();
    this.modelSnapshotCache.clear();
    this.rateLimitUntilByAuthScope = { anon: 0, auth: 0 };
    this.rateLimitBackoffMsByAuthScope = { anon: 0, auth: 0 };
    this.treeRequestCache.clear();
    this.readmeRequestCache.clear();
    this.resolvedFileProbeCache.clear();
    this.resolvedFileProbeStateCache.clear();
    this.lastMemoryFitContext = null;

    if (options.emit !== false) {
      this.emitCacheInvalidation(source);
    }
  }

  private emitCacheInvalidation(source: Exclude<ModelCatalogCacheInvalidationSource, 'replay'>) {
    this.cacheInvalidationRevision += 1;
    const revision = this.cacheInvalidationRevision;
    this.cacheInvalidationListeners.forEach((listener) => this.notifyCacheInvalidation(listener, revision, source));
  }

  private notifyCacheInvalidation(
    listener: CacheInvalidationListener,
    revision: number,
    source: ModelCatalogCacheInvalidationSource,
  ): void {
    try {
      listener(revision, source);
    } catch (error) {
      console.warn(
        '[ModelCatalogService] Cache invalidation listener failed',
        getPrivacySafeErrorLogDetails(error),
      );
    }
  }

  private emitMetadataUpdate(update: ModelCatalogMetadataUpdate): void {
    if (this.isDisposed || (update.models.length === 0 && update.removedModelIds.length === 0)) {
      return;
    }

    this.metadataUpdateListeners.forEach((listener) => {
      try {
        listener(update);
      } catch (error) {
        console.warn(
          '[ModelCatalogService] Metadata update listener failed',
          getPrivacySafeErrorLogDetails(error),
        );
      }
    });
  }

  private pruneSearchCache(protectedKeys: ReadonlySet<string> = new Set()): void {
    const now = Date.now();

    for (const [key, entry] of this.searchCache.entries()) {
      if (!entry.isBufferedCursor && now - entry.timestamp > CACHE_TTL) {
        this.searchCache.delete(key);
      } else if (entry.isBufferedCursor && now - entry.timestamp > BUFFERED_SEARCH_CACHE_MAX_AGE) {
        this.searchCache.delete(key);
      }
    }

    if (this.searchCache.size <= SEARCH_CACHE_MAX_ENTRIES) {
      return;
    }

    // Overflow eviction is intentional and independent of Map insertion order:
    // synthetic buffered pages first, then LRU ordinary cursor pages, while
    // reusable first pages remain the last resort for offline/first-paint reuse.
    const compareCandidates = (
      left: [string, ModelCatalogSearchCacheEntry],
      right: [string, ModelCatalogSearchCacheEntry],
    ): number => {
      const priorityDelta = this.getSearchCacheEvictionPriority(left[1])
        - this.getSearchCacheEvictionPriority(right[1]);
      if (priorityDelta !== 0) {
        return priorityDelta;
      }

      const recencyDelta = left[1].lastAccessSequence - right[1].lastAccessSequence;
      if (recencyDelta !== 0) {
        return recencyDelta;
      }

      const timestampDelta = left[1].timestamp - right[1].timestamp;
      if (timestampDelta !== 0) {
        return timestampDelta;
      }

      return left[0].localeCompare(right[0]);
    };
    const evictionCandidates = Array.from(this.searchCache.entries())
      .filter(([key]) => !protectedKeys.has(key))
      .sort(compareCandidates);
    const overflow = this.searchCache.size - SEARCH_CACHE_MAX_ENTRIES;
    for (let index = 0; index < overflow; index += 1) {
      const candidate = evictionCandidates[index];
      if (candidate) {
        this.searchCache.delete(candidate[0]);
      }
    }

    // The normal prefetch contract protects at most a tiny current cursor
    // chain. Keep the absolute bound even if a malformed upstream payload ever
    // produces more protected pages than the cache can hold.
    if (this.searchCache.size > SEARCH_CACHE_MAX_ENTRIES) {
      const protectedFallbacks = Array.from(this.searchCache.entries())
        .filter(([key]) => protectedKeys.has(key))
        .sort(compareCandidates);
      const protectedOverflow = this.searchCache.size - SEARCH_CACHE_MAX_ENTRIES;
      for (let index = 0; index < protectedOverflow; index += 1) {
        const candidate = protectedFallbacks[index];
        if (candidate) {
          this.searchCache.delete(candidate[0]);
        }
      }
    }
  }

  private getSearchCacheEvictionPriority(entry: ModelCatalogSearchCacheEntry): number {
    if (entry.isBufferedCursor) {
      return 0;
    }
    return entry.isReusableFirstPage ? 2 : 1;
  }

  private nextSearchCacheAccessSequence(): number {
    this.searchCacheAccessSequence += 1;
    return this.searchCacheAccessSequence;
  }

  private touchSearchCacheEntry(cacheKey: string): void {
    const entry = this.searchCache.get(cacheKey);
    if (entry) {
      entry.lastAccessSequence = this.nextSearchCacheAccessSequence();
    }
  }

  private pruneModelSnapshotCache(): void {
    while (this.modelSnapshotCache.size > MODEL_SNAPSHOT_CACHE_MAX_ENTRIES) {
      const oldestKey = this.modelSnapshotCache.keys().next().value;
      if (!oldestKey) {
        break;
      }

      this.modelSnapshotCache.delete(oldestKey);
    }
  }

  private async createRequestContext(): Promise<CatalogRequestContext> {
    // A snapshot is linearized by HuggingFaceTokenService. The bounded loop only
    // covers a new mutation landing after that snapshot but before this service
    // observes it; never synthesize a token/revision pair after exhaustion.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const snapshot = await huggingFaceTokenService.getSnapshot();
      if (snapshot.revision !== this.authCacheVersion) {
        continue;
      }

      return {
        authToken: snapshot.token,
        hasAuthToken: Boolean(snapshot.token),
        authVersion: snapshot.revision,
      };
    }

    throw new StaleCatalogAuthError();
  }

  private assertRequestContextIsCurrent(requestContext: CatalogRequestContext): void {
    if (requestContext.hasAuthToken && this.authCacheVersion !== requestContext.authVersion) {
      throw new StaleCatalogAuthError();
    }
  }

  private assertCacheOperationIsCurrent(generation: number): void {
    if (this.isDisposed || generation !== this.cacheOperationGeneration) {
      throw new StaleCatalogRequestError();
    }
  }

  private assertRequestSignalIsCurrent(signal?: AbortSignal): void {
    if (this.isDisposed || signal?.aborted) {
      throw new StaleCatalogRequestError();
    }
  }

  /**
   * Fetch GGUF models from Hugging Face with caching and offline support.
   */
  public async searchModels(
    query: string = 'gguf',
    options?: ModelCatalogSearchOptions,
    session?: CatalogSearchSession,
  ): Promise<ModelCatalogSearchResult> {
    const searchScope = this.captureCatalogSearchRequestScope(session);
    const span = performanceMonitor.startSpan('catalog.search.session', {
      sessionId: searchScope.sessionId,
      generation: searchScope.generation,
      cursorType: options?.cursor ? 'cursor' : 'initial',
      pageSize: options?.pageSize ?? 20,
      metadataResolution: options?.metadataResolution ?? 'blocking',
    });
    let outcome: 'success' | 'cancelled' | 'error' = 'success';

    try {
      await this.waitForPersistentCacheHydrationAttempt();
      this.assertCatalogSearchIsCurrent(searchScope);
      return await this.searchModelsWithAuthRetry(query, options, 0, searchScope);
    } catch (error) {
      if (error instanceof StaleCatalogRequestError) {
        outcome = 'cancelled';
        throw new ModelCatalogError('cancelled', 'Catalog request was cancelled');
      }
      outcome = error instanceof ModelCatalogError && error.code === 'cancelled'
        ? 'cancelled'
        : 'error';
      throw error;
    } finally {
      span.end({ outcome });
    }
  }

  private async searchModelsWithAuthRetry(
    query: string,
    options: ModelCatalogSearchOptions | undefined,
    retryCount: number,
    searchScope: CatalogSearchRequestScope,
  ): Promise<ModelCatalogSearchResult> {
    try {
      return await this.searchModelsInternal(query, options, retryCount, searchScope);
    } catch (error) {
      if (
        error instanceof StaleCatalogAuthError
        && (options?.cursor ?? null) === null
        && retryCount < 1
      ) {
        this.assertCatalogSearchIsCurrent(searchScope);
        return this.searchModelsWithAuthRetry(query, options, retryCount + 1, searchScope);
      }
      if (error instanceof StaleCatalogAuthError) {
        throw new ModelCatalogError('network', 'Catalog auth context changed during request');
      }
      throw error;
    }
  }

  private async searchModelsInternal(
    query: string,
    options: ModelCatalogSearchOptions | undefined,
    retryCount: number,
    searchScope: CatalogSearchRequestScope,
  ): Promise<ModelCatalogSearchResult> {
    const requestContext = await this.createRequestContext();
    this.assertCatalogSearchIsCurrent(searchScope);
    const memoryFitContextPromise = this.getCurrentMemoryFitContext();
    const rawCursor = options?.cursor ?? null;
    const cursor = this.normalizeCatalogSearchCursor(rawCursor);
    if (rawCursor !== null && cursor === null) {
      throw new ModelCatalogError('network', 'Invalid Hugging Face catalog cursor');
    }
    const pageSize = options?.pageSize ?? 20;
    const sort = options?.sort ?? null;
    const forceRefresh = options?.forceRefresh === true && cursor === null;
    const gated = options?.gated;
    const metadataResolution = options?.metadataResolution ?? 'blocking';
    const normalizedQuery = this.normalizeQuery(query);
    const bufferedCursorAuthScope = this.getBufferedCursorAuthScope(cursor);
    const catalogSearchAuthPolicy = bufferedCursorAuthScope === 'anon'
      ? REQUEST_AUTH_POLICY.ANONYMOUS
      : requestContext.hasAuthToken
        ? REQUEST_AUTH_POLICY.OPTIONAL_AUTH
        : REQUEST_AUTH_POLICY.ANONYMOUS;
    const catalogSearchHasAuthScope = bufferedCursorAuthScope === null
      ? this.resolveRequestAuthScope(catalogSearchAuthPolicy, requestContext.authToken) === 'auth'
      : bufferedCursorAuthScope === 'auth';
    const cacheKey = this.buildMemorySearchCacheKey(
      normalizedQuery,
      cursor,
      pageSize,
      sort,
      catalogSearchHasAuthScope,
      gated,
      metadataResolution,
      requestContext.authVersion,
    );
    const cached = this.searchCache.get(cacheKey);
    const isBufferedCursor = this.isBufferedCursor(cursor);
    const cacheNow = Date.now();
    const cachedTimestamp = cached?.timestamp ?? 0;
    const isCacheFresh = Boolean(cached) && cacheNow - cachedTimestamp < CACHE_TTL;
    const isBufferedCursorFresh =
      Boolean(cached) && isBufferedCursor && cacheNow - cachedTimestamp < BUFFERED_SEARCH_CACHE_MAX_AGE;

    if (cached && isBufferedCursor && !isBufferedCursorFresh) {
      this.searchCache.delete(cacheKey);
    }

    if (cached && !isBufferedCursor && !isCacheFresh) {
      this.searchCache.delete(cacheKey);
    }

    if (!forceRefresh && cached && (isCacheFresh || isBufferedCursorFresh)) {
      const memoryFitContext = await memoryFitContextPromise;
      this.assertRequestContextIsCurrent(requestContext);
      this.assertCatalogSearchIsCurrent(searchScope);
      const currentCached = this.searchCache.get(cacheKey);
      const isCurrentCacheEntry = Boolean(currentCached) && (
        cached.requestId === undefined || currentCached?.requestId === cached.requestId
      );
      if (currentCached && isCurrentCacheEntry) {
        const filteredCachedModels = filterCatalogSearchModels(
          this.sanitizeCachedCatalogModelsResolvedFiles(currentCached.result.models),
        ).map((model) => this.toSearchResultModel(model));
        const attachedDeferredRequest = !currentCached.deferredMetadataPending || Boolean(
          currentCached.deferredMetadataRequestKey
          && this.attachDeferredMetadataConsumer(
            currentCached.deferredMetadataRequestKey,
            searchScope.signal,
          ),
        );
        if (!attachedDeferredRequest) {
          this.searchCache.delete(cacheKey);
        } else {
          this.touchSearchCacheEntry(cacheKey);
          const mergedCachedModels = this.mergeSearchModelsWithRegistry(
            filteredCachedModels,
            this.getAuthScope(catalogSearchHasAuthScope),
            memoryFitContext,
            metadataResolution,
          );
          return this.coerceCachedResultForConnectivity({
            ...this.sanitizeSearchResultCursor(currentCached.result),
            models: metadataResolution === 'deferred'
              ? this.copySizeResolutionStates(filteredCachedModels, mergedCachedModels)
              : mergedCachedModels,
          });
        }
      }
    }

    if (isBufferedCursor) {
      this.searchCache.delete(cacheKey);
      throw new ModelCatalogError('network', 'Buffered catalog page expired');
    }

    const isConnected = hardwareListenerService.getCurrentStatus().isConnected;

    if (!isConnected) {
      if (cursor !== null) {
        throw new ModelCatalogError('network', 'Cannot load more models while offline');
      }

      const memoryFitContext = await memoryFitContextPromise;
      this.assertRequestContextIsCurrent(requestContext);
      this.assertCatalogSearchIsCurrent(searchScope);
      const cachedSearch = (
        this.getCachedSearchResultForScope(query, options, catalogSearchHasAuthScope, memoryFitContext)
        ?? (catalogSearchHasAuthScope
          ? this.getCachedSearchResultForScope(query, options, false, memoryFitContext)
          : null)
      );
      if (cachedSearch) {
        if (process.env.NODE_ENV !== 'test') {
          console.log('[ModelCatalogService] Offline mode: using persisted catalog cache');
        }
        return this.toNonPaginatedFallback(cachedSearch);
      }

      if (process.env.NODE_ENV !== 'test') {
        console.log('[ModelCatalogService] Offline mode: fetching from local registry');
      }
      return this.getLocalSearchResults(query, memoryFitContext);
    }

    const authScope = this.getAuthScope(catalogSearchHasAuthScope);
    const now = Date.now();
    const rateLimitUntil = this.rateLimitUntilByAuthScope[authScope] ?? 0;

    if (rateLimitUntil > now) {
      const retryAfterMs = rateLimitUntil - now;
      const rateLimitError = new ModelCatalogError(
        'rate_limited',
        'Hugging Face rate limit reached.',
        { retryAfterMs },
      );

      if (cursor === null) {
        const memoryFitContext = await memoryFitContextPromise;
        this.assertRequestContextIsCurrent(requestContext);
        this.assertCatalogSearchIsCurrent(searchScope);
        const fallback = (
          this.getCachedSearchResultForScope(query, options, catalogSearchHasAuthScope, memoryFitContext)
          ?? (catalogSearchHasAuthScope
            ? this.getCachedSearchResultForScope(query, options, false, memoryFitContext)
            : null)
        );
        return {
          ...(fallback
            ? this.toNonPaginatedFallback(fallback)
            : this.getLocalSearchResults(query, memoryFitContext)),
          warning: rateLimitError,
        };
      }

      throw rateLimitError;
    }

    const searchRequestKey = `${cacheKey}::session:${searchScope.sessionId}:${searchScope.generation}`;
    const inFlight = this.searchRequestCache.get(searchRequestKey);
    const requestPromise = inFlight ?? (async (): Promise<ModelCatalogSearchResult> => {
      try {
        const memoryFitContext = await memoryFitContextPromise;
        this.assertRequestContextIsCurrent(requestContext);
        this.assertCatalogSearchIsCurrent(searchScope);
        const fetched = await this.fetchCatalogBatch(
          normalizedQuery,
          pageSize,
          memoryFitContext,
          requestContext,
          cursor,
          sort,
          gated,
          catalogSearchAuthPolicy,
          metadataResolution,
          searchScope,
        );
        this.assertRequestContextIsCurrent(requestContext);
        this.assertCatalogSearchIsCurrent(searchScope);
        const prepareResultsSpan = performanceMonitor.startSpan('catalog.prepareSearchResults', {
          fetchedModels: fetched.models.length,
          metadataResolution,
        });
        const filteredModels = filterCatalogSearchModels(fetched.models);
        const searchResultModels = filteredModels
          .map((model) => this.toSearchResultModel(model))
          .map((model) => metadataResolution === 'deferred'
            ? this.withPendingSizeResolution(model, requestContext)
            : model);
        const result = {
          models: searchResultModels,
          hasMore: fetched.nextCursor !== null,
          nextCursor: fetched.nextCursor,
        };
        prepareResultsSpan.end({ models: result.models.length });

        const cacheTimestamp = Date.now();
        this.searchRequestSequence += 1;
        const cacheRequestId = this.searchRequestSequence;
        const deferredMetadataRequestKey = `${cacheKey}::request:${cacheRequestId}`;
        this.searchCache.set(cacheKey, {
          result,
          timestamp: cacheTimestamp,
          isBufferedCursor,
          isReusableFirstPage: cursor === null,
          lastAccessSequence: this.nextSearchCacheAccessSequence(),
          requestId: cacheRequestId,
          ...(metadataResolution === 'deferred' ? {
            deferredMetadataPending: true,
            deferredMetadataRequestKey,
          } : {}),
        });
        this.pruneSearchCache(new Set(fetched.bufferedCacheKeys ?? []));
        if (metadataResolution === 'blocking') {
          const persistSpan = performanceMonitor.startSpan('catalog.persistFirstSearchPage', {
            models: result.models.length,
          });
          try {
            this.persistAnonymousFirstPageSearch({
              normalizedQuery,
              cursor,
              pageSize,
              sort,
              gated,
              catalogSearchHasAuthScope,
              result,
            });
          } finally {
            persistSpan.end();
          }
        }

        const searchAuthScope = this.getAuthScope(catalogSearchHasAuthScope);
        const mergeResultsSpan = performanceMonitor.startSpan('catalog.mergeSearchResults', {
          models: result.models.length,
          metadataResolution,
        });
        const mergedModels = this.mergeSearchModelsWithRegistry(
          result.models,
          searchAuthScope,
          memoryFitContext,
          metadataResolution,
        );
        const displayModels = metadataResolution === 'deferred'
          ? this.copySizeResolutionStates(result.models, mergedModels)
          : mergedModels;
        mergeResultsSpan.end({ models: displayModels.length });

        if (catalogSearchHasAuthScope && displayModels.length > 0) {
          this.reconcileAnonymousModelVisibility(displayModels);
        }

        if (metadataResolution === 'deferred') {
          this.scheduleDeferredMetadataResolution({
            cacheKey,
            cacheRequestId,
            cacheOperationGeneration: this.cacheOperationGeneration,
            signal: searchScope.signal,
            query,
            normalizedQuery,
            cursor,
            pageSize,
            sort,
            gated,
            catalogSearchHasAuthScope,
            memoryFitContext,
            requestContext,
            models: result.models,
          });
        }

        return {
          ...result,
          models: displayModels,
        };
      } catch (e) {
        if (e instanceof StaleCatalogAuthError || e instanceof StaleCatalogRequestError) {
          throw e;
        }

        if (e instanceof ModelCatalogError) {
          if (process.env.NODE_ENV !== 'test') {
            console.info('[ModelCatalogService] Search recovered with fallback', {
              code: e.code,
              hasRetryDelay: typeof e.retryAfterMs === 'number',
            });
          }
        } else {
          console.error('[ModelCatalogService] Search failed', getPrivacySafeErrorLogDetails(e));
        }

        if (e instanceof ModelCatalogError) {
          if (cursor === null) {
            const memoryFitContext = await memoryFitContextPromise;
            this.assertRequestContextIsCurrent(requestContext);
            this.assertCatalogSearchIsCurrent(searchScope);
            const fallback = (
              this.getCachedSearchResultForScope(query, options, catalogSearchHasAuthScope, memoryFitContext)
              ?? (catalogSearchHasAuthScope
                ? this.getCachedSearchResultForScope(query, options, false, memoryFitContext)
                : null)
            );
            return {
              ...(fallback
                ? this.toNonPaginatedFallback(fallback)
                : this.getLocalSearchResults(query, memoryFitContext)),
              warning: e,
            };
          }

          throw e;
        }

        const networkError = new ModelCatalogError('network', 'Model catalog request failed');
        if (cursor === null) {
          const memoryFitContext = await memoryFitContextPromise;
          this.assertRequestContextIsCurrent(requestContext);
          this.assertCatalogSearchIsCurrent(searchScope);
          const fallback = (
            this.getCachedSearchResultForScope(query, options, catalogSearchHasAuthScope, memoryFitContext)
            ?? (catalogSearchHasAuthScope
              ? this.getCachedSearchResultForScope(query, options, false, memoryFitContext)
              : null)
          );
          return {
            ...(fallback
              ? this.toNonPaginatedFallback(fallback)
              : this.getLocalSearchResults(query, memoryFitContext)),
            warning: networkError,
          };
        }

        throw networkError;
      }
    })();

    if (!inFlight) {
      this.searchRequestCache.set(searchRequestKey, requestPromise);
    }

    try {
      return await requestPromise;
    } catch (e) {
      if (e instanceof StaleCatalogAuthError) {
        if (this.searchRequestCache.get(searchRequestKey) === requestPromise) {
          this.searchRequestCache.delete(searchRequestKey);
        }

        if (cursor === null && retryCount < 1) {
          return this.searchModelsInternal(
            query,
            options,
            retryCount + 1,
            searchScope,
          );
        }

        throw new ModelCatalogError('network', 'Catalog auth context changed during request');
      }

      if (e instanceof StaleCatalogRequestError) {
        throw new ModelCatalogError('cancelled', 'Catalog request was cancelled');
      }

      throw e;
    } finally {
      if (!inFlight && this.searchRequestCache.get(searchRequestKey) === requestPromise) {
        this.searchRequestCache.delete(searchRequestKey);
      }
    }
  }

  public getCachedModel(modelId: string): ModelMetadata | null {
    const cachedSnapshot = this.getCachedModelSnapshot(modelId);
    if (cachedSnapshot) {
      const merged = this.mergeModelWithRegistry(cachedSnapshot.model, this.getRememberedMemoryFitContext());
      if (merged) {
        this.cacheModelSnapshotsInMemory([merged], cachedSnapshot.authScope);
        return merged;
      }
    }

    const localModel = registry.getModel(modelId);
    return localModel ? this.withResolvedMemoryFit(localModel, this.getRememberedMemoryFitContext()) : null;
  }

  private isSupportedResolvedCatalogFileName(fileName: string | undefined): boolean {
    const normalized = fileName?.trim();
    return Boolean(normalized && isSupportedGgufFileName(normalized));
  }

  private extractResolvedFileNameFromDownloadUrl(downloadUrl: string | undefined): string | undefined {
    const normalized = downloadUrl?.trim();
    if (!normalized) {
      return undefined;
    }

    try {
      const parsed = new URL(normalized);
      const pathSegments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
      const resolveIndex = pathSegments.indexOf('resolve');
      const fileSegments = resolveIndex >= 0 && pathSegments.length > resolveIndex + 2
        ? pathSegments.slice(resolveIndex + 2)
        : pathSegments.slice(-1);
      const decoded = fileSegments.map((segment) => decodeURIComponent(segment)).join('/').trim();
      return decoded.length > 0 ? decoded : undefined;
    } catch {
      const withoutQuery = normalized.split(/[?#]/)[0] ?? normalized;
      const fallback = withoutQuery.split(/[\\/]/).filter(Boolean).pop()?.trim();
      return fallback && fallback.length > 0 ? fallback : undefined;
    }
  }

  private sanitizeCachedCatalogModelResolvedFile(
    model: ModelMetadata,
    fallbackModel?: ModelMetadata,
  ): ModelMetadata {
    if (model.variants?.some(variant => isSplitOrManagedGgufFileName(variant.fileName))) {
      model = normalizePersistedModelMetadata(model);
    }
    const rejectedSelection = hasSplitOrManagedGgufSelection(model);
    if (rejectedSelection && (model.localPath || model.lifecycleStatus !== LifecycleStatus.AVAILABLE)) return model;
    if (rejectedSelection
      && !this.isSupportedResolvedCatalogFileName(model.resolvedFileName)
      && !this.isSupportedResolvedCatalogFileName(fallbackModel?.resolvedFileName)) {
      // Preserve registry ownership of installed files. A cached remote choice
      // can switch only to a real standalone sibling, never a fabricated path.
      return applyDefaultCatalogModelVariantSelection(model);
    }
    const resolvedFileName = model.resolvedFileName?.trim();
    const downloadFileName = this.extractResolvedFileNameFromDownloadUrl(model.downloadUrl);
    const fallbackFileName = this.isSupportedResolvedCatalogFileName(fallbackModel?.resolvedFileName)
      ? fallbackModel?.resolvedFileName
      : undefined;
    const hasSupportedResolvedFileName = this.isSupportedResolvedCatalogFileName(resolvedFileName);
    const hasUnsupportedDownloadFileName = Boolean(
      downloadFileName && !this.isSupportedResolvedCatalogFileName(downloadFileName),
    );

    if (!resolvedFileName && model.requiresTreeProbe !== true && !fallbackFileName && !hasUnsupportedDownloadFileName) {
      return model;
    }

    const hasMismatchedDownloadFileName = Boolean(
      hasSupportedResolvedFileName
      && downloadFileName
      && downloadFileName !== resolvedFileName,
    );

    if (
      (!resolvedFileName || hasSupportedResolvedFileName)
      && !hasUnsupportedDownloadFileName
      && !hasMismatchedDownloadFileName
    ) {
      return model;
    }

    const replacementFileName = fallbackFileName ?? (hasSupportedResolvedFileName ? resolvedFileName : undefined);
    const metadataSource = fallbackFileName ? fallbackModel : undefined;

    if (replacementFileName) {
      const hfRevision = metadataSource ? metadataSource.hfRevision : model.hfRevision;
      return normalizePersistedModelMetadata({
        ...model,
        size: metadataSource?.size ?? null,
        fitsInRam: metadataSource?.fitsInRam ?? null,
        memoryFitDecision: metadataSource?.memoryFitDecision,
        memoryFitConfidence: metadataSource?.memoryFitConfidence,
        metadataTrust: metadataSource?.metadataTrust,
        gguf: metadataSource?.gguf,
        capabilitySnapshot: metadataSource?.capabilitySnapshot,
        maxContextTokens: metadataSource?.maxContextTokens,
        hasVerifiedContextWindow: metadataSource?.hasVerifiedContextWindow === true,
        parameterSizeLabel: metadataSource?.parameterSizeLabel,
        variants: metadataSource?.variants ?? model.variants,
        activeVariantId: replacementFileName,
        hfRevision,
        resolvedFileName: replacementFileName,
        downloadUrl: buildHuggingFaceResolveUrl(model.id, replacementFileName, hfRevision),
        sha256: metadataSource?.sha256,
        requiresTreeProbe: metadataSource ? metadataSource.requiresTreeProbe === true : true,
      });
    }

    return normalizePersistedModelMetadata({
      ...model,
      size: null,
      fitsInRam: null,
      memoryFitDecision: undefined,
      memoryFitConfidence: undefined,
      metadataTrust: undefined,
      gguf: undefined,
      capabilitySnapshot: undefined,
      maxContextTokens: undefined,
      hasVerifiedContextWindow: false,
      parameterSizeLabel: undefined,
      variants: undefined,
      activeVariantId: undefined,
      resolvedFileName: undefined,
      downloadUrl: buildHuggingFaceResolveUrl(model.id, 'model.gguf', model.hfRevision),
      sha256: undefined,
      requiresTreeProbe: true,
    });
  }

  private createUnresolvedTreeProbeMissModel(model: ModelMetadata): ModelMetadata {
    return normalizePersistedModelMetadata({
      ...model,
      size: null,
      fitsInRam: null,
      memoryFitDecision: undefined,
      memoryFitConfidence: undefined,
      metadataTrust: undefined,
      gguf: undefined,
      capabilitySnapshot: undefined,
      maxContextTokens: undefined,
      hasVerifiedContextWindow: false,
      parameterSizeLabel: undefined,
      variants: undefined,
      activeVariantId: undefined,
      resolvedFileName: undefined,
      localPath: undefined,
      downloadedAt: undefined,
      downloadIntegrity: undefined,
      lifecycleStatus: LifecycleStatus.AVAILABLE,
      downloadProgress: 0,
      resumeData: undefined,
      downloadErrorCode: undefined,
      downloadErrorMessage: undefined,
      downloadErrorAt: undefined,
      downloadUrl: getHuggingFaceModelUrl(model.id),
      sha256: undefined,
      requiresTreeProbe: false,
      artifacts: undefined,
      chatModalities: ['text'],
      artifactRole: undefined,
      visionSource: undefined,
      visionConfidence: undefined,
      projectorCandidates: undefined,
      selectedProjectorId: undefined,
      multimodalReadiness: undefined,
    });
  }

  private finalizeUnresolvedTreeProbeMissModel(model: ModelMetadata): ModelMetadata {
    const unresolvedModel = this.createUnresolvedTreeProbeMissModel(model);
    this.evictModelFromCatalogCaches(model.id);

    if (registry.getModel(model.id)) {
      registry.updateModel(unresolvedModel);
    }

    return unresolvedModel;
  }

  private evictModelFromCatalogCaches(modelId: string, authScope?: CatalogCacheAuthScope): void {
    const scopes = authScope ? [authScope] : (['anon', 'auth'] as const);
    scopes.forEach((scope) => {
      this.modelSnapshotCache.delete(this.buildModelSnapshotCacheKey(modelId, scope));
      this.persistentCache.deleteModelSnapshots([modelId], scope);
    });

    for (const [key, entry] of this.searchCache.entries()) {
      const nextModels = entry.result.models.filter((model) => model.id !== modelId);
      if (nextModels.length === entry.result.models.length) {
        continue;
      }

      this.searchCache.set(key, {
        ...entry,
        result: {
          ...entry.result,
          models: nextModels,
        },
      });
    }
    this.persistentCache.deleteSearchModels([modelId], authScope);
  }

  private sanitizeCachedCatalogModelsResolvedFiles(models: ModelMetadata[]): ModelMetadata[] {
    return models.map((model) => this.sanitizeCachedCatalogModelResolvedFile(model, registry.getModel(model.id)));
  }

  private getCachedModelSnapshot(
    modelId: string,
  ): { model: ModelMetadata; authScope: CatalogCacheAuthScope } | null {
    for (const authScope of this.getSnapshotReadScopes()) {
      const cacheKey = this.buildModelSnapshotCacheKey(modelId, authScope);
      const inMemorySnapshot = this.getModelSnapshotFromMemory(cacheKey);
      if (inMemorySnapshot) {
        return { model: inMemorySnapshot, authScope };
      }

      const persistedSnapshot = this.persistentCache.getModelSnapshot(
        modelId,
        authScope,
        PERSISTENT_CACHE_MAX_AGE,
      );
      if (persistedSnapshot) {
        return { model: persistedSnapshot, authScope };
      }
    }

    return null;
  }

  private getSnapshotReadScopes(): CatalogCacheAuthScope[] {
    const currentScope = this.getCurrentSnapshotAuthScope();
    return currentScope === 'auth' ? ['auth', 'anon'] : ['anon'];
  }

  private getCurrentSnapshotAuthScope(): CatalogCacheAuthScope {
    return this.getAuthScope(huggingFaceTokenService.getCachedState().hasToken);
  }

  private buildModelSnapshotCacheKey(
    modelId: string,
    authScope: CatalogCacheAuthScope,
  ): string {
    return `${modelId}::${authScope}`;
  }

  private getModelSnapshotFromMemory(cacheKey: string): ModelMetadata | null {
    const cached = this.modelSnapshotCache.get(cacheKey);
    if (!cached) {
      return null;
    }

    // Map#set does not change insertion order when updating an existing key, so we
    // delete+set to keep the cache eviction order closer to LRU.
    this.modelSnapshotCache.delete(cacheKey);
    this.modelSnapshotCache.set(cacheKey, cached);
    return cached;
  }

  private setModelSnapshotInMemory(cacheKey: string, model: ModelMetadata): void {
    // Ensure insertion order reflects recency for eviction.
    if (this.modelSnapshotCache.has(cacheKey)) {
      this.modelSnapshotCache.delete(cacheKey);
    }
    this.modelSnapshotCache.set(cacheKey, model);
  }

  /** Check retained pagination without changing cache state or starting requests. */
  public isSearchCursorAvailable(query: string, options: ModelCatalogSearchOptions): boolean {
    const rawCursor = options.cursor ?? null;
    const cursor = this.normalizeCatalogSearchCursor(rawCursor);
    if (this.isDisposed || (rawCursor !== null && cursor === null)) {
      return false;
    }

    const authScope = this.getBufferedCursorAuthScope(cursor);
    if (authScope === null) {
      return true;
    }

    const hasAuthToken = authScope === 'auth';
    const authVersion = hasAuthToken ? this.authCacheVersion : 0;
    if (
      (hasAuthToken && !huggingFaceTokenService.getCachedState().hasToken)
      || Number(cursor!.split(':')[2]) !== authVersion
    ) {
      return false;
    }

    const cacheKey = this.buildMemorySearchCacheKey(
      this.normalizeQuery(query),
      cursor,
      options.pageSize ?? 20,
      options.sort ?? null,
      hasAuthToken,
      options.gated,
      options.metadataResolution ?? 'blocking',
      authVersion,
    );
    const cached = this.searchCache.get(cacheKey);
    return cached?.isBufferedCursor === true
      && Date.now() - cached.timestamp < BUFFERED_SEARCH_CACHE_MAX_AGE;
  }

  public getCachedSearchResult(
    query: string = 'gguf',
    options?: ModelCatalogSearchOptions,
  ): Omit<ModelCatalogSearchResult, 'warning'> | null {
    const cached = this.getCachedSearchResultForScope(
      query,
      options,
      false,
    );

    if (!cached) {
      return null;
    }

    return this.coerceCachedResultForConnectivity(cached);
  }

  private getCachedSearchResultForScope(
    query: string,
    options: ModelCatalogSearchOptions | undefined,
    hasToken: boolean,
    memoryFitContext: CatalogMemoryFitContext | null = this.getRememberedMemoryFitContext(),
  ): Omit<ModelCatalogSearchResult, 'warning'> | null {
    const cursor = options?.cursor ?? null;
    if (cursor !== null) {
      return null;
    }

    const pageSize = options?.pageSize ?? 20;
    const sort = options?.sort ?? null;
    const gated = options?.gated;
    const metadataResolution = options?.metadataResolution ?? 'blocking';
    const normalizedQuery = this.normalizeQuery(query);
    const memoryKey = this.buildMemorySearchCacheKey(
      normalizedQuery,
      cursor,
      pageSize,
      sort,
      hasToken,
      gated,
      metadataResolution,
    );
    const memoryEntry = this.searchCache.get(memoryKey);
    const isMemoryEntryFresh = Boolean(memoryEntry) && Date.now() - (memoryEntry?.timestamp ?? 0) < CACHE_TTL;

    if (memoryEntry && !isMemoryEntryFresh) {
      this.searchCache.delete(memoryKey);
    }

    if (isMemoryEntryFresh && memoryEntry) {
      this.touchSearchCacheEntry(memoryKey);
      const filteredMemoryModels = filterCatalogSearchModels(
        this.sanitizeCachedCatalogModelsResolvedFiles(memoryEntry.result.models),
      ).map((model) => this.toSearchResultModel(model));
      return {
        ...memoryEntry.result,
        models: this.mergeSearchModelsWithRegistry(
          filteredMemoryModels,
          this.getAuthScope(hasToken),
          memoryFitContext,
          metadataResolution,
        ),
      };
    }

    if (gated === true) {
      return null;
    }

    const persistentEntry = this.persistentCache.getSearch(
      this.buildPersistentSearchScope(normalizedQuery, pageSize, sort, hasToken, gated),
      PERSISTENT_CACHE_MAX_AGE,
    );
    if (!persistentEntry) {
      return null;
    }

    const filteredPersistedModels = filterCatalogSearchModels(
      this.sanitizeCachedCatalogModelsResolvedFiles(persistentEntry.models),
    ).map((model) => this.toSearchResultModel(model));
    const mergedModels = this.mergeSearchModelsWithRegistry(
      filteredPersistedModels,
      this.getAuthScope(hasToken),
      memoryFitContext,
      metadataResolution,
    );
      return {
        ...this.sanitizeSearchResultCursor(persistentEntry),
        models: mergedModels,
      };
  }

  private coerceCachedResultForConnectivity(
    result: Omit<ModelCatalogSearchResult, 'warning'>,
  ): Omit<ModelCatalogSearchResult, 'warning'> {
    const isConnected = hardwareListenerService.getCurrentStatus().isConnected;
    return isConnected ? result : this.toNonPaginatedFallback(result);
  }

  private toNonPaginatedFallback(
    result: Omit<ModelCatalogSearchResult, 'warning'>,
  ): Omit<ModelCatalogSearchResult, 'warning'> {
    return {
      ...result,
      hasMore: false,
      nextCursor: null,
      isFallback: true,
    };
  }

  private toSearchResultModel(model: ModelMetadata): ModelMetadata {
    const variants = limitModelVariants(model.variants, {
      limit: CATALOG_SEARCH_VARIANT_LIMIT,
      includeFileNames: [model.resolvedFileName, model.activeVariantId],
      includeVariantIds: [model.activeVariantId],
    });

    if (variants === model.variants) {
      return model;
    }

    const normalized = normalizePersistedModelMetadata({
      ...model,
      variants,
    });
    return model.sizeResolutionState
      ? { ...normalized, sizeResolutionState: model.sizeResolutionState }
      : normalized;
  }

  public createSearchSession(): CatalogSearchSession {
    let session!: CatalogSearchSession;
    session = {
      cancelPendingRequests: (reason = 'consumer') => {
        this.cancelPendingSearchRequests(session, reason);
      },
      dispose: () => {
        this.disposeCatalogSearchSession(session);
      },
    };

    this.catalogSearchSessionSequence += 1;
    this.catalogSearchGeneration += 1;
    this.catalogSearchSessions.set(session, {
      id: this.catalogSearchSessionSequence,
      generation: this.catalogSearchGeneration,
      controller: new AbortController(),
      disposed: false,
    });
    return session;
  }

  private getDefaultSearchSession(): CatalogSearchSession {
    if (!this.defaultCatalogSearchSession) {
      this.defaultCatalogSearchSession = this.createSearchSession();
    }
    return this.defaultCatalogSearchSession;
  }

  private captureCatalogSearchRequestScope(
    session: CatalogSearchSession | undefined,
  ): CatalogSearchRequestScope {
    const resolvedSession = session ?? this.getDefaultSearchSession();
    const state = this.catalogSearchSessions.get(resolvedSession);
    if (!state || state.disposed || state.controller.signal.aborted) {
      throw new ModelCatalogError('cancelled', 'Catalog search session is no longer active');
    }

    return {
      session: resolvedSession,
      sessionId: state.id,
      generation: state.generation,
      signal: state.controller.signal,
    };
  }

  private assertCatalogSearchIsCurrent(scope: CatalogSearchRequestScope): void {
    const state = this.catalogSearchSessions.get(scope.session);
    if (
      this.isDisposed
      || scope.signal.aborted
      || !state
      || state.disposed
      || state.generation !== scope.generation
    ) {
      throw new StaleCatalogRequestError();
    }
  }

  public cancelPendingSearchRequests(
    session?: CatalogSearchSession,
    reason: CatalogSearchCancellationReason = 'consumer',
  ): void {
    const targetSession = session ?? this.defaultCatalogSearchSession;
    if (!targetSession) {
      return;
    }

    const state = this.catalogSearchSessions.get(targetSession);
    if (!state || state.disposed) {
      return;
    }

    state.controller.abort();
    this.catalogSearchGeneration += 1;
    state.generation = this.catalogSearchGeneration;
    state.controller = new AbortController();
    performanceMonitor.incrementCounter('catalog.search.cancel', 1, { reason });
  }

  private disposeCatalogSearchSession(session: CatalogSearchSession): void {
    const state = this.catalogSearchSessions.get(session);
    if (!state || state.disposed) {
      return;
    }

    state.controller.abort();
    state.disposed = true;
    this.catalogSearchSessions.delete(session);
    if (this.defaultCatalogSearchSession === session) {
      this.defaultCatalogSearchSession = null;
    }
    performanceMonitor.incrementCounter('catalog.search.cancel', 1, { reason: 'unmount' });
  }

  private abortSharedCatalogRequests(
    requestMap: Map<string, SharedCatalogRequestEntry<unknown>>,
    predicate: (entry: SharedCatalogRequestEntry<unknown>) => boolean = () => true,
  ): void {
    for (const entry of requestMap.values()) {
      if (predicate(entry)) {
        entry.controller.abort();
      }
    }
  }

  private cancelAllPendingNetworkRequests(reason: CatalogSearchCancellationReason): void {
    this.catalogSearchGeneration += 1;
    this.cacheOperationGeneration += 1;
    for (const state of this.catalogSearchSessions.values()) {
      if (state.disposed) {
        continue;
      }
      state.controller.abort();
      this.catalogSearchGeneration += 1;
      state.generation = this.catalogSearchGeneration;
      state.controller = new AbortController();
    }
    performanceMonitor.incrementCounter('catalog.search.cancel', 1, { reason, scope: 'all' });

    this.abortSharedCatalogRequests(
      this.deferredMetadataRequestCache as Map<string, SharedCatalogRequestEntry<unknown>>,
    );
    this.abortSharedCatalogRequests(
      this.treeRequestCache as Map<string, SharedCatalogRequestEntry<unknown>>,
    );
    this.abortSharedCatalogRequests(
      this.readmeRequestCache as Map<string, SharedCatalogRequestEntry<unknown>>,
    );
    this.abortSharedCatalogRequests(
      this.resolvedFileProbeCache as Map<string, SharedCatalogRequestEntry<unknown>>,
    );
    for (const controller of this.activeNetworkRequestControllers.keys()) {
      controller.abort();
    }
    this.activeNetworkRequestControllers.clear();
  }

  private invalidateAuthScopedCatalogState(): void {
    const isStaleAuthEntry = (entry: SharedCatalogRequestEntry<unknown>) => (
      entry.authScope === 'auth' && entry.authVersion !== this.authCacheVersion
    );
    this.abortSharedCatalogRequests(
      this.deferredMetadataRequestCache as Map<string, SharedCatalogRequestEntry<unknown>>,
      isStaleAuthEntry,
    );
    this.abortSharedCatalogRequests(
      this.treeRequestCache as Map<string, SharedCatalogRequestEntry<unknown>>,
      isStaleAuthEntry,
    );
    this.abortSharedCatalogRequests(
      this.readmeRequestCache as Map<string, SharedCatalogRequestEntry<unknown>>,
      isStaleAuthEntry,
    );
    this.abortSharedCatalogRequests(
      this.resolvedFileProbeCache as Map<string, SharedCatalogRequestEntry<unknown>>,
      isStaleAuthEntry,
    );

    for (const [controller, request] of this.activeNetworkRequestControllers.entries()) {
      if (request.authScope === 'auth' && request.authVersion !== this.authCacheVersion) {
        controller.abort();
      }
    }
    for (const key of this.searchCache.keys()) {
      if (key.startsWith('auth::')) {
        this.searchCache.delete(key);
      }
    }
    for (const key of this.searchRequestCache.keys()) {
      if (key.startsWith('auth::')) {
        this.searchRequestCache.delete(key);
      }
    }
    // Anonymous snapshots can contain token-derived visibility reconciliation,
    // so invalidate snapshot state without cancelling compatible anonymous work.
    this.modelSnapshotCache.clear();
    this.resolvedFileProbeStateCache.clear();
    this.rateLimitUntilByAuthScope.auth = 0;
    this.rateLimitBackoffMsByAuthScope.auth = 0;
  }

  private createInterruptedCatalogRequestError(requestContext?: CatalogRequestContext): Error {
    return requestContext
      && requestContext.hasAuthToken
      && requestContext.authVersion !== this.authCacheVersion
      ? new StaleCatalogAuthError()
      : new StaleCatalogRequestError();
  }

  private async fetchCatalogResource<T = Response>(
    url: string,
    init: RequestInit = {},
    options: CatalogResourceFetchOptions<T> = {},
  ): Promise<T> {
    if (typeof AbortController === 'undefined') {
      const result = await fetchWithTimeout(url, init, options.timeoutMs, options.consume);
      if (init.signal?.aborted) {
        throw this.createInterruptedCatalogRequestError(options.requestContext);
      }
      return result;
    }

    const controller = new AbortController();
    const externalSignal = init.signal;
    const abortListener = () => controller.abort();
    let controllerAbortListener: (() => void) | undefined;
    const interruptedRequestPromise = new Promise<never>((_resolve, reject) => {
      controllerAbortListener = () => reject(
        this.createInterruptedCatalogRequestError(options.requestContext),
      );
      if (controller.signal.aborted) {
        controllerAbortListener();
      } else {
        controller.signal.addEventListener('abort', controllerAbortListener, { once: true });
      }
    });
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else if (typeof externalSignal.addEventListener === 'function') {
        externalSignal.addEventListener('abort', abortListener);
      }
    }

    const authScope = this.getAuthScope(options.requestContext?.hasAuthToken === true);
    const authVersion = options.requestContext?.authVersion ?? this.authCacheVersion;
    const requestScope = options.scope ?? 'background';
    this.activeNetworkRequestControllers.set(controller, { scope: requestScope, authScope, authVersion });
    performanceMonitor.incrementCounter('catalog.resource.request', 1, {
      scope: requestScope,
      authScope,
      activeRequests: this.activeNetworkRequestControllers.size,
    });
    try {
      const result = await Promise.race([
        fetchWithTimeout(
          url,
          { ...init, signal: controller.signal },
          options.timeoutMs,
          options.consume,
        ),
        interruptedRequestPromise,
      ]);
      if (controller.signal.aborted || externalSignal?.aborted) {
        throw this.createInterruptedCatalogRequestError(options.requestContext);
      }
      return result;
    } catch (error) {
      if (
        controller.signal.aborted
        && !(error instanceof ModelCatalogError && error.code === 'timeout')
      ) {
        throw this.createInterruptedCatalogRequestError(options.requestContext);
      }
      throw error;
    } finally {
      this.activeNetworkRequestControllers.delete(controller);
      if (controllerAbortListener) {
        controller.signal.removeEventListener('abort', controllerAbortListener);
      }
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', abortListener);
      }
    }
  }

  private fetchCatalogJson<T>(
    url: string,
    init: RequestInit = {},
    options: Omit<CatalogResourceFetchOptions<CatalogResponseBody<T>>, 'consume'> = {},
  ): Promise<CatalogResponseBody<T>> {
    return this.fetchCatalogResource(url, init, {
      ...options,
      consume: async (response) => ({
        response,
        body: response.ok ? await response.json() as T : undefined,
      }),
    });
  }

  private fetchCatalogText(
    url: string,
    init: RequestInit = {},
    options: Omit<CatalogResourceFetchOptions<CatalogResponseBody<string>>, 'consume'> = {},
  ): Promise<CatalogResponseBody<string>> {
    return this.fetchCatalogResource(url, init, {
      ...options,
      consume: async (response) => ({
        response,
        body: response.ok ? await response.text() : undefined,
      }),
    });
  }

  private hasKnownDisplaySize(model: ModelMetadata): boolean {
    const size = getModelDisplayArtifactSizeBytes(model);
    return typeof size === 'number' && Number.isFinite(size) && size > 0;
  }

  private withPendingSizeResolution(
    model: ModelMetadata,
    requestContext: CatalogRequestContext,
  ): ModelMetadata {
    if (this.hasKnownDisplaySize(model) || !this.shouldResolveDeferredMetadata(model, requestContext)) {
      return model;
    }

    return { ...model, sizeResolutionState: 'resolving' };
  }

  private withCompletedSizeResolution(model: ModelMetadata): ModelMetadata {
    return {
      ...model,
      sizeResolutionState: this.hasKnownDisplaySize(model) ? 'resolved' : 'unavailable',
    };
  }

  private copySizeResolutionStates(
    sources: ModelMetadata[],
    targets: ModelMetadata[],
  ): ModelMetadata[] {
    const states = new Map(sources.flatMap((model) => (
      model.sizeResolutionState ? [[model.id, model.sizeResolutionState] as const] : []
    )));
    if (states.size === 0) {
      return targets;
    }

    return targets.map((model) => {
      const sizeResolutionState = states.get(model.id);
      return sizeResolutionState ? { ...model, sizeResolutionState } : model;
    });
  }

  public async getModelDetails(
    modelId: string,
    options: CatalogRequestOptions = {},
  ): Promise<ModelMetadata> {
    const cacheOperationGeneration = this.cacheOperationGeneration;
    try {
      await this.waitForPersistentCacheHydrationAttempt();
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestSignalIsCurrent(options.signal);
      return await this.getModelDetailsInternal(
        modelId,
        0,
        cacheOperationGeneration,
        options.signal,
      );
    } catch (error) {
      if (error instanceof StaleCatalogRequestError) {
        throw new ModelCatalogError('cancelled', 'Catalog request was cancelled');
      }
      throw error;
    }
  }

  private async getModelDetailsInternal(
    modelId: string,
    retryCount: number,
    cacheOperationGeneration: number,
    signal?: AbortSignal,
  ): Promise<ModelMetadata> {
    try {
      const requestContext = await this.createRequestContext();
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestSignalIsCurrent(signal);
      const memoryFitContext = await this.getCurrentMemoryFitContext(cacheOperationGeneration);
      this.assertRequestContextIsCurrent(requestContext);
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestSignalIsCurrent(signal);
      const localAtStart = registry.getModel(modelId);
      const cachedModel = this.getCachedModel(modelId);
      const fallbackModel = cachedModel ?? createFallbackModel(modelId);
      const requiresAuthHint = fallbackModel.isGated
        || fallbackModel.isPrivate
        || fallbackModel.accessState !== ModelAccessState.PUBLIC;
      const detailsUrl = buildHuggingFaceModelApiUrl(modelId);
      let detailsAuthToken: string | null = null;
      let detailsResponse = await this.fetchCatalogJson<HuggingFaceModelSummary>(detailsUrl, {
        headers: buildHeaders(REQUEST_AUTH_POLICY.ANONYMOUS, requestContext.authToken),
        signal,
      }, {
        requestContext,
      });
      let { response, body: detailsPayload } = detailsResponse;
      this.assertRequestContextIsCurrent(requestContext);

      if (
        !response.ok
        && (response.status === 401 || response.status === 403 || response.status === 404)
        && requestContext.hasAuthToken
      ) {
        detailsAuthToken = requestContext.authToken;
        detailsResponse = await this.fetchCatalogJson<HuggingFaceModelSummary>(detailsUrl, {
          headers: buildHeaders(REQUEST_AUTH_POLICY.REQUIRED_AUTH, requestContext.authToken),
          signal,
        }, {
          requestContext,
        });
        ({ response, body: detailsPayload } = detailsResponse);
        this.assertRequestContextIsCurrent(requestContext);
      }
      let detailedModel = fallbackModel;
      let hasVerifiedContextWindow = fallbackModel.hasVerifiedContextWindow === true;

      if (response.ok) {
        const payload = detailsPayload;
        if (!payload) {
          throw new ModelCatalogError('network', 'HF model details returned an empty payload');
        }
        this.assertRequestContextIsCurrent(requestContext);
        const payloadMaxContextTokens = resolveSummaryMaxContextTokens(payload);
        detailedModel = buildModelMetadataFromPayload(
          payload,
          memoryFitContext,
          requestContext.authToken,
          fallbackModel,
          payloadMaxContextTokens,
        );
        const [resolvedModel] = await this.resolveMissingModelMetadata(
          [detailedModel],
          memoryFitContext,
          requestContext,
          { treeProbeMode: 'full', signal },
        );
        if (!resolvedModel && detailedModel.requiresTreeProbe === true) {
          this.assertRequestContextIsCurrent(requestContext);
          this.assertCacheOperationIsCurrent(cacheOperationGeneration);
          this.assertRequestSignalIsCurrent(signal);
          const current = registry.getModel(modelId);
          if (current && hasNewLocalFile(localAtStart, current)) {
            return this.withResolvedMemoryFit(current, memoryFitContext);
          }
          return this.finalizeUnresolvedTreeProbeMissModel(detailedModel);
        }

        detailedModel = resolvedModel ?? detailedModel;
        hasVerifiedContextWindow = detailedModel.hasVerifiedContextWindow === true || typeof payloadMaxContextTokens === 'number';
      } else if (response.status === 401 || response.status === 403) {
        detailedModel = normalizePersistedModelMetadata({
          ...fallbackModel,
          accessState: detailsAuthToken
            ? ModelAccessState.ACCESS_DENIED
            : ModelAccessState.AUTH_REQUIRED,
        });
      } else if (response.status === 404) {
        if (!requiresAuthHint) {
          throw new ModelCatalogError('network', `HF model details failed: ${response.status}`);
        }

        detailedModel = normalizePersistedModelMetadata({
          ...fallbackModel,
          accessState: detailsAuthToken
            ? ModelAccessState.ACCESS_DENIED
            : ModelAccessState.AUTH_REQUIRED,
        });
      } else {
        throw new ModelCatalogError('network', `HF model details failed: ${response.status}`);
      }

      const readmeData = await this.fetchModelReadmeData(
        modelId,
        detailedModel.hfRevision,
        requestContext,
        {
          retryNotFoundWithAuth: this.isAuthRestrictedModel(detailedModel),
          signal,
        },
      ).catch((error) => {
        if (error instanceof StaleCatalogAuthError || error instanceof StaleCatalogRequestError) {
          throw error;
        }

        console.warn(
          `[ModelCatalogService] Failed to load README summary for ${modelId}`,
          getPrivacySafeErrorLogDetails(error),
        );
        return undefined;
      });

      if (readmeData) {
        detailedModel = normalizePersistedModelMetadata({
          ...detailedModel,
          description: readmeData.description ?? detailedModel.description,
          roleEvidence: mergeModelRoleEvidence(detailedModel.roleEvidence,
            inferModelRoleEvidence(detailedModel, { cardData: readmeData.cardData })),
          maxContextTokens: resolveMergedMaxContextTokens(
            detailedModel.maxContextTokens,
            readmeData.maxContextTokens,
          ),
          modelType: resolveStringMetadata(
            detailedModel.modelType,
            readmeData.cardData?.model_type,
          ),
          baseModels: resolveStringArrayMetadata(
            detailedModel.baseModels,
            readmeData.cardData?.base_model,
          ),
          license: resolveStringMetadata(
            detailedModel.license,
            readmeData.cardData?.license,
          ),
          languages: resolveStringArrayMetadata(
            detailedModel.languages,
            readmeData.cardData?.language,
          ),
          datasets: resolveStringArrayMetadata(
            detailedModel.datasets,
            readmeData.cardData?.datasets,
          ),
          quantizedBy: resolveStringMetadata(
            detailedModel.quantizedBy,
            readmeData.cardData?.quantized_by,
          ),
          modelCreator: resolveStringMetadata(
            detailedModel.modelCreator,
            readmeData.cardData?.model_creator,
          ),
        });
      }

      if (typeof readmeData?.maxContextTokens === 'number') {
        hasVerifiedContextWindow = true;
      }

      detailedModel = normalizePersistedModelMetadata({
        ...detailedModel,
        hasVerifiedContextWindow,
      });

      this.assertRequestContextIsCurrent(requestContext);
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestSignalIsCurrent(signal);
      // A denied request or a response for a replaced file can only tell us
      // about repository access. Keep the current file and its companions.
      const currentLocal = registry.getModel(modelId);
      if (currentLocal && (!response.ok || hasNewLocalFile(localAtStart, currentLocal))) {
        detailedModel = {
          ...currentLocal,
          accessState: detailedModel.accessState,
          isPrivate: currentLocal.isPrivate || detailedModel.isPrivate,
          isGated: currentLocal.isGated || detailedModel.isGated,
        };
      }
      if (detailsAuthToken) {
        this.upsertModelSnapshots([detailedModel], 'auth');
        this.reconcileAnonymousModelVisibility([detailedModel]);
      } else {
        this.reconcileAnonymousModelVisibility([detailedModel]);
        if (
          detailedModel.accessState === ModelAccessState.AUTHORIZED
          || detailedModel.accessState === ModelAccessState.ACCESS_DENIED
        ) {
          this.upsertModelSnapshots([detailedModel], 'auth');
        }
      }
      return this.syncRegistryModelIfPresent(detailedModel);
    } catch (error) {
      if (error instanceof StaleCatalogAuthError && retryCount < 1) {
        this.assertCacheOperationIsCurrent(cacheOperationGeneration);
        this.assertRequestSignalIsCurrent(signal);
        return this.getModelDetailsInternal(
          modelId,
          retryCount + 1,
          cacheOperationGeneration,
          signal,
        );
      }

      throw error;
    }
  }

  public async refreshModelMetadata(
    model: ModelMetadata,
    options?: RefreshModelMetadataOptions,
  ): Promise<ModelMetadata> {
    const cacheOperationGeneration = this.cacheOperationGeneration;
    try {
      await this.waitForPersistentCacheHydrationAttempt();
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestSignalIsCurrent(options?.signal);
      return await this.refreshModelMetadataInternal(model, 0, {
        includeDetails: options?.includeDetails !== false,
        signal: options?.signal,
      }, cacheOperationGeneration);
    } catch (error) {
      if (error instanceof StaleCatalogRequestError) {
        throw new ModelCatalogError('cancelled', 'Catalog request was cancelled');
      }
      throw error;
    }
  }

  private async refreshModelMetadataInternal(
    model: ModelMetadata,
    retryCount: number,
    options: { includeDetails: boolean; signal?: AbortSignal },
    cacheOperationGeneration: number,
  ): Promise<ModelMetadata> {
    try {
      const requestContext = await this.createRequestContext();
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestSignalIsCurrent(options.signal);
      const canRefreshDetailsForContextWindow = (
        model.hasVerifiedContextWindow !== true
        && (
          model.accessState === ModelAccessState.PUBLIC
          || requestContext.hasAuthToken
        )
      );

      if (options.includeDetails && canRefreshDetailsForContextWindow) {
        return this.getModelDetailsInternal(
          model.id,
          retryCount,
          cacheOperationGeneration,
          options.signal,
        );
      }

      const memoryFitContext = await this.getCurrentMemoryFitContext(cacheOperationGeneration);
      this.assertRequestContextIsCurrent(requestContext);
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestSignalIsCurrent(options.signal);
      const localAtStart = registry.getModel(model.id);
      const [resolved] = await this.resolveMissingModelMetadata([model], memoryFitContext, requestContext, {
        treeProbeMode: options.includeDetails ? 'full' : 'bounded',
        signal: options.signal,
      });
      this.assertRequestContextIsCurrent(requestContext);
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestSignalIsCurrent(options.signal);
      // The caller may enqueue a transfer. Never redirect it to a different
      // file that was installed while the repository tree was being read.
      if (hasNewLocalFile(localAtStart, registry.getModel(model.id))) {
        throw new StaleCatalogRequestError();
      }
      if (!resolved && model.requiresTreeProbe === true) {
        return this.finalizeUnresolvedTreeProbeMissModel(model);
      }

      const refreshed = resolved ?? model;
      const snapshotAuthScope = this.getAuthScope(requestContext.hasAuthToken && (
        refreshed.accessState !== ModelAccessState.PUBLIC
        || refreshed.isGated
        || refreshed.isPrivate
      ));
      this.upsertModelSnapshots([refreshed], snapshotAuthScope);
      if (snapshotAuthScope === 'auth') {
        this.reconcileAnonymousModelVisibility([refreshed]);
      }
      return this.syncRegistryModelIfPresent(refreshed);
    } catch (error) {
      if (error instanceof StaleCatalogAuthError && retryCount < 1) {
        this.assertCacheOperationIsCurrent(cacheOperationGeneration);
        this.assertRequestSignalIsCurrent(options.signal);
        return this.refreshModelMetadataInternal(
          model,
          retryCount + 1,
          options,
          cacheOperationGeneration,
        );
      }

      throw error;
    }
  }

  public async getLocalModels(): Promise<ModelMetadata[]> {
    const cacheOperationGeneration = this.cacheOperationGeneration;
    await this.waitForPersistentCacheHydrationAttempt();
    await this.getCurrentMemoryFitContext(cacheOperationGeneration);
    const localModels = registry.getModels().map((model) => (
      this.getCachedModel(model.id) ?? model
    ));
    // A timed-out or failed hydration must not turn this registry-only fallback
    // into the mutation that hydrates and overwrites richer persisted snapshots.
    if (
      this.persistentCacheHydrated
      && cacheOperationGeneration === this.cacheOperationGeneration
      && !this.isDisposed
    ) {
      this.upsertModelSnapshots(localModels, 'anon');
    }
    return localModels;
  }

  private getLocalSearchResults(
    query: string,
    memoryFitContext: CatalogMemoryFitContext | null = this.getRememberedMemoryFitContext(),
  ): ModelCatalogSearchResult {
    const filtered = registry.getModels().filter((model) =>
      model.name.toLowerCase().includes(query.toLowerCase()) ||
      model.id.toLowerCase().includes(query.toLowerCase()),
    );
    const merged = filtered.map((model) => this.withResolvedMemoryFit(model, memoryFitContext));
    if (this.persistentCacheHydrated) {
      this.upsertModelSnapshots(merged, 'anon');
    }

    return this.toNonPaginatedFallback({
      models: merged,
      hasMore: false,
      nextCursor: null,
    });
  }

  private async getTotalMemory(): Promise<number | null> {
    try {
      const totalMemoryBytes = await DeviceInfo.getTotalMemory();
      return typeof totalMemoryBytes === 'number' && Number.isFinite(totalMemoryBytes) && totalMemoryBytes > 0
        ? totalMemoryBytes
        : null;
    } catch {
      return null;
    }
  }

  private async getCurrentMemoryFitContext(
    cacheOperationGeneration: number = this.cacheOperationGeneration,
  ): Promise<CatalogMemoryFitContext> {
    const remembered = this.lastMemoryFitContext;
    if (remembered && remembered.totalMemoryBytes !== null) {
      return remembered;
    }

    const deviceTotalMemoryBytes = await this.getTotalMemory();
    const totalMemoryBytes = deviceTotalMemoryBytes;
    const memoryFitContext = {
      totalMemoryBytes,
      systemMemorySnapshot: null,
    };
    if (cacheOperationGeneration === this.cacheOperationGeneration && !this.isDisposed) {
      this.lastMemoryFitContext = memoryFitContext;
    }
    return memoryFitContext;
  }

  private getRememberedMemoryFitContext(): CatalogMemoryFitContext | null {
    return this.lastMemoryFitContext;
  }

  // A manual companion change invalidates the old estimates for the whole picker.
  // Resolve the new selection before a pending download can pass its RAM warning.
  public reestimateSelection(model: ModelMetadata): ModelMetadata {
    let context = this.getRememberedMemoryFitContext();
    if (!context?.totalMemoryBytes) {
      // A cached card can be actionable before the first catalog request completes.
      try {
        const totalMemoryBytes = DeviceInfo.getTotalMemorySync();
        if (!Number.isFinite(totalMemoryBytes) || totalMemoryBytes <= 0) return model;
        context = { totalMemoryBytes, systemMemorySnapshot: null };
      } catch {
        return model;
      }
    }

    if (!model.variants?.length) return this.withResolvedMemoryFit(model, context);
    const enabledOverride = getModelLoadParametersForModel(model.id).mtpEnabled;
    const forVariant = (variant: ModelVariant) => ({
      ...model,
      activeVariantId: variant.variantId,
      resolvedFileName: variant.fileName,
      speculativeDecoding: variant.speculativeDecoding,
    });
    const variants = attachMemoryFitToVariants(model.variants, context, {
      resolveProjectorSizeBytes: variant => this.resolveActiveVariantProjectorMemoryFitSizeBytes(forVariant(variant)),
      resolveSpeculativeDraftSizeBytes: variant => getSpeculativeDraftMemoryFitSizeBytes(forVariant(variant), {
        enabledOverride,
      }),
    });
    return this.withResolvedMemoryFit({ ...model, variants }, context);
  }

  private resolveVariantProjectorMemoryFitSizeBytes(
    entries: HuggingFaceTreeEntry[],
    repoId: string,
    hfRevision: string | undefined,
    variant: ModelVariant,
  ): number {
    const projectorCandidates = buildProjectorCandidatesFromEntries(entries, {
      repoId,
      hfRevision,
      ownerModelId: repoId,
      ownerVariantId: variant.variantId,
      ownerFileName: variant.fileName,
    });

    return getProjectorMemoryFitSizeBytes(projectorCandidates, variant.selectedProjectorId);
  }

  private resolveActiveVariantKeys(
    model: Pick<ModelMetadata, 'activeVariantId' | 'resolvedFileName' | 'variants'>,
  ): Set<string> {
    return new Set(getEffectiveActiveVariantKeys(model));
  }

  private resolveActiveVariantProjectorMemoryFitSizeBytes(
    model: Pick<
      ModelMetadata,
      'id' | 'activeVariantId' | 'resolvedFileName' | 'variants' | 'projectorCandidates' | 'selectedProjectorId'
    >,
  ): number {
    const compatibleCandidates = getEffectiveActiveVariantProjectorCandidates(model);
    const selectedProjectorId = getEffectiveActiveVariantSelectedProjectorId(model, compatibleCandidates);
    return getProjectorMemoryFitSizeBytes(compatibleCandidates, selectedProjectorId);
  }

  private withActiveVariantResolvedMemoryFit(
    variants: ModelVariant[] | undefined,
    activeVariantId: string | undefined,
    resolvedMemoryFit: ReturnType<typeof resolveMemoryFitSummary>,
  ): ModelVariant[] | undefined {
    if (!variants?.length || !activeVariantId || !resolvedMemoryFit) {
      return variants;
    }

    let didUpdate = false;
    const nextVariants = variants.map((variant) => {
      const isActiveVariant = variant.variantId === activeVariantId || variant.fileName === activeVariantId;
      if (!isActiveVariant) {
        return variant;
      }

      if (
        variant.ramFit === resolvedMemoryFit.decision
        && variant.ramFitConfidence === resolvedMemoryFit.confidence
      ) {
        return variant;
      }

      didUpdate = true;
      return {
        ...variant,
        ramFit: resolvedMemoryFit.decision,
        ramFitConfidence: resolvedMemoryFit.confidence,
      };
    });

    return didUpdate ? nextVariants : variants;
  }

  private withResolvedMemoryFit(
    model: ModelMetadata,
    memoryFitContext: CatalogMemoryFitContext | null = this.getRememberedMemoryFitContext(),
  ): ModelMetadata {
    const resolvedMemoryFit = resolveMemoryFitSummary(model, memoryFitContext, {
      projectorSizeBytes: this.resolveActiveVariantProjectorMemoryFitSizeBytes(model),
      speculativeDraftSizeBytes: getSpeculativeDraftMemoryFitSizeBytes(model, {
        enabledOverride: getModelLoadParametersForModel(model.id).mtpEnabled,
      }),
    });
    const fitsInRam = resolvedMemoryFit?.fitsInRam ?? model.fitsInRam;
    const memoryFitDecision = resolvedMemoryFit?.decision ?? model.memoryFitDecision;
    const memoryFitConfidence = resolvedMemoryFit?.confidence ?? model.memoryFitConfidence;
    const variants = this.withActiveVariantResolvedMemoryFit(
      model.variants,
      model.activeVariantId ?? model.resolvedFileName,
      resolvedMemoryFit,
    );

    if (
      fitsInRam === model.fitsInRam
      && memoryFitDecision === model.memoryFitDecision
      && memoryFitConfidence === model.memoryFitConfidence
      && variants === model.variants
    ) {
      return model;
    }

    return normalizePersistedModelMetadata({
      ...model,
      fitsInRam,
      memoryFitDecision,
      memoryFitConfidence,
      variants,
    });
  }

  private isProjectorAwareModel(model: ModelMetadata): boolean {
    const nativeSupport = resolveModelNativeMultimodalSupport(model);
    return nativeSupport.vision
      || nativeSupport.audio
      || model.inputCapabilities?.declared.image === 'supported'
      || model.inputCapabilities?.declared.audio === 'supported'
      || Boolean(model.projectorCandidates?.length)
      || Boolean(model.selectedProjectorId)
      || model.multimodalReadiness?.support.includes('vision') === true
      || model.multimodalReadiness?.support.includes('audio') === true
      || model.visionSource !== undefined
      || model.visionConfidence !== undefined;
  }

  private async resolveMissingModelMetadata(
    models: ModelMetadata[],
    memoryFitContext: CatalogMemoryFitContext,
    requestContext: CatalogRequestContext,
    options: ResolveMissingModelMetadataOptions = {},
  ): Promise<ModelMetadata[]> {
    const batchSize = typeof options.batchSize === 'number' && Number.isFinite(options.batchSize)
      ? Math.max(1, Math.round(options.batchSize))
      : 5;
    const span = performanceMonitor.startSpan('catalog.resolveMissingModelMetadata', {
      count: models.length,
      hasAuthToken: requestContext.hasAuthToken,
      batchSize,
    });
    performanceMonitor.incrementCounter('catalog.resolveMissingModelMetadata.calls');

    const resolveModel = async (model: ModelMetadata): Promise<ModelMetadata | null> => {
      this.assertRequestSignalIsCurrent(options.signal);
      const hasKnownSize = typeof model.size === 'number' && model.size > 0;
      const shouldCollectProjectorCandidates = this.isProjectorAwareModel(model);
      const requiresAuthValidation = requestContext.hasAuthToken && (
        model.accessState !== ModelAccessState.PUBLIC ||
        model.isGated ||
        model.isPrivate
      );

      if (
        hasKnownSize
        && !requiresAuthValidation
        && model.requiresTreeProbe !== true
        && (!shouldCollectProjectorCandidates || options.resolveProjectorAwareModels === false)
      ) {
        return model;
      }

      if (
        hasKnownSize
        && requiresAuthValidation
        && model.requiresTreeProbe !== true
        && (!shouldCollectProjectorCandidates || options.resolveProjectorAwareModels === false)
      ) {
        const probedAccessState = await this.probeResolvedModelAccess(model, requestContext, {
          signal: options.signal,
        });
        if (probedAccessState) {
          return normalizePersistedModelMetadata({
            ...model,
            accessState: probedAccessState,
            requiresTreeProbe: false,
          });
        }
      }

      try {
        const treeAuthPolicy = (
          model.accessState !== ModelAccessState.PUBLIC
          || model.isGated
          || model.isPrivate
        )
          ? REQUEST_AUTH_POLICY.OPTIONAL_AUTH
          : REQUEST_AUTH_POLICY.ANONYMOUS;
        const useFullTreeProbe = options.treeProbeMode === 'full';
        const shouldScanForProjectorCandidates = useFullTreeProbe && shouldCollectProjectorCandidates;
        const treeResponse = await this.fetchHuggingFaceModelTree(
          model.id,
          model.hfRevision,
          requestContext,
          treeAuthPolicy,
          {
            expectedFileName: model.resolvedFileName,
            allowTargetEarlyStop: !shouldScanForProjectorCandidates,
            maxPages: shouldScanForProjectorCandidates
              ? HF_TREE_PROJECTOR_PAGINATION_MAX_PAGES
              : options.treeProbeMaxPages
                ?? (useFullTreeProbe ? HF_TREE_DETAIL_PAGINATION_MAX_PAGES : HF_TREE_SEARCH_PAGINATION_MAX_PAGES),
            signal: options.signal,
          },
        );
        const selectedEntry = selectTreeEntryForModel(model, treeResponse.entries);
        const treeProbeIsFinal = treeResponse.isComplete || (
          model.requiresTreeProbe !== true && (
            treeResponse.stopReason === 'target_found'
            || treeResponse.stopReason === 'preferred_found'
            || treeResponse.stopReason === 'lookahead'
          )
        );
        const shouldKeepTreeProbe = !treeProbeIsFinal && (
          model.requiresTreeProbe === true
          || shouldCollectProjectorCandidates
        );
        const accessState = this.resolveTreeAccessState(
          model,
          requestContext.authToken,
          treeResponse.status,
          {
            allowAuthorization: treeResponse.isComplete || selectedEntry !== undefined,
          },
        );

        if (!selectedEntry) {
          if (
            model.requiresTreeProbe &&
            treeProbeIsFinal &&
            treeResponse.status >= 200 &&
            treeResponse.status < 300
          ) {
            return null;
          }

          const projectorMetadataPatch = shouldCollectProjectorCandidates && !treeResponse.isComplete
            ? this.mergeProjectorMetadataWithLocalState(
              {
                ...model,
                projectorCandidates: model.projectorCandidates,
              },
              model,
              false,
            )
            : {};

          return normalizePersistedModelMetadata({
            ...model,
            accessState,
            requiresTreeProbe: shouldKeepTreeProbe,
            ...projectorMetadataPatch,
          });
        }

        const resolvedFileName = getFileName(selectedEntry);
        const expectedResolvedFileName = model.resolvedFileName?.trim();
        const selectedEntryMatchesExpectedFile = Boolean(
          expectedResolvedFileName && resolvedFileName === expectedResolvedFileName,
        );

        if (
          expectedResolvedFileName
          && !selectedEntryMatchesExpectedFile
          && !treeProbeIsFinal
        ) {
          return normalizePersistedModelMetadata({
            ...model,
            accessState,
            requiresTreeProbe: true,
          });
        }

        const discoveredSpeculativeDraft = buildMtpDraftArtifactFromEntries(treeResponse.entries, {
          repoId: model.id,
          hfRevision: model.hfRevision,
        });
        const effectiveSpeculativeDraft = discoveredSpeculativeDraft
          ?? (treeResponse.isComplete ? undefined : getConfiguredMtpDraftArtifact(model));
        const variants = attachMemoryFitToVariants(attachSpeculativeDecodingToVariants(
          buildCatalogModelVariants(treeResponse.entries, {
            limit: CATALOG_SEARCH_VARIANT_LIMIT,
            includeFileNames: [resolvedFileName, model.resolvedFileName, model.activeVariantId],
            includeVariantIds: [model.activeVariantId],
          }),
          {
            id: model.id,
            modelId: model.id,
            tags: model.tags,
            config: {
              model_type: model.modelType,
              architectures: model.architectures,
            },
            gguf: {
              architecture: model.gguf?.architecture,
            },
          },
          effectiveSpeculativeDraft,
          resolveEffectiveSpeculativeDecoding(model),
        ), memoryFitContext, {
          resolveProjectorSizeBytes: (variant) => this.resolveVariantProjectorMemoryFitSizeBytes(
            treeResponse.entries,
            model.id,
            model.hfRevision,
            variant,
          ),
          resolveSpeculativeDraftSizeBytes: (variant) => (
            variant.speculativeDecoding?.mode === 'draft_model'
              ? effectiveSpeculativeDraft?.sizeBytes
              : undefined
          ),
        });
        const discoveredProjectorCandidates = buildProjectorCandidatesFromEntries(treeResponse.entries, {
          repoId: model.id,
          hfRevision: model.hfRevision,
          ownerModelId: model.id,
          ownerFileName: resolvedFileName,
        });
        const projectorCandidates = discoveredProjectorCandidates
          ?? (useFullTreeProbe && treeResponse.isComplete ? [] : undefined);
        const hasAuthoritativeEmptyProjectorResult = treeResponse.isComplete
          && useFullTreeProbe
          && Array.isArray(projectorCandidates)
          && projectorCandidates.length === 0;
        const inferredInputCapabilities = inferDeclaredInputCapabilities({
          id: model.id,
          modelId: model.id,
          tags: model.tags,
          config: {
            model_type: model.modelType,
            architectures: model.architectures,
          },
          gguf: {
            architecture: model.gguf?.architecture,
          },
        }, treeResponse.entries, { detectedAt: model.lastModifiedAt ?? Date.now() });
        const inputCapabilities = mergeInputCapabilitySnapshots(
          model.inputCapabilities,
          inferredInputCapabilities.evidence.length > 0 ? inferredInputCapabilities : undefined,
        );
        const existingNativeChatModalities = model.chatModalities?.some((modality) => modality !== 'text') === true
          ? model.chatModalities
          : undefined;
        const inferredChatModalities = resolveModelChatModalities({
          ...model,
          chatModalities: existingNativeChatModalities,
          inputCapabilities,
          projectorCandidates: projectorCandidates ?? model.projectorCandidates,
        });
        const chatModalities = hasAuthoritativeEmptyProjectorResult
          ? inferredChatModalities.filter((modality) => modality !== 'audio')
          : inferredChatModalities;
        const projectorAwareArtifacts = hasAuthoritativeEmptyProjectorResult
          ? this.clearAudioProjectorArtifactsAfterAuthoritativeTreeMiss(model.artifacts)
          : model.artifacts;
        const persistedSpeculativeDrafts = projectorAwareArtifacts?.filter((artifact) => (
          isManagedCompanionArtifact(artifact)
          && (artifact.kind !== 'speculative_draft' || (
            discoveredSpeculativeDraft
              ? artifact.id === discoveredSpeculativeDraft.id
              : !treeResponse.isComplete
          ))
        ));
        const speculativeDraftArtifacts = mergeModelArtifacts(
          discoveredSpeculativeDraft ? [discoveredSpeculativeDraft] : [],
          persistedSpeculativeDrafts,
          { preferDerivedRuntimeState: true },
        );
        const artifacts = [
          ...(projectorAwareArtifacts?.filter((artifact) => !isManagedCompanionArtifact(artifact)) ?? []),
          ...speculativeDraftArtifacts,
        ];
        const hasRefreshedVisionSupport = chatModalities.includes('vision');
        const hasFreshProjectorMetadata = projectorCandidates !== undefined;
        const shouldClearVisionMetadata = hasFreshProjectorMetadata && !hasRefreshedVisionSupport;
        const visionSource = hasRefreshedVisionSupport
          ? projectorCandidates?.length ? 'tree_probe' as const : model.visionSource
          : shouldClearVisionMetadata ? undefined : model.visionSource;
        const visionConfidence = hasRefreshedVisionSupport
          ? projectorCandidates?.length ? 'trusted' as const : model.visionConfidence
          : shouldClearVisionMetadata ? undefined : model.visionConfidence;
        const treeEntrySha256 = getFileSha(selectedEntry);
        const treeEntrySize = getFileSize(selectedEntry);
        const {
          localVerifiedSha256,
          canUseLocalVerifiedMetadata,
          canPreserveDownloadIntegrity,
          shouldResetLocalDownloadState,
        } = resolveVerifiedLocalShaCompatibility(model, {
          sha256: treeEntrySha256,
          resolvedFileName,
          size: treeEntrySize,
        });
        const shouldPreserveVerifiedLocal = canUseLocalVerifiedMetadata;
        const localDownloadStatePatch = getCompatibleLocalDownloadStatePatch(model, {
          shouldResetLocalDownloadState,
          canPreserveDownloadIntegrity,
        });
        const size = shouldPreserveVerifiedLocal
          ? model.size ?? treeEntrySize
          : treeEntrySize;
        const treeEntryHasTrustedSize = typeof treeEntrySize === 'number'
          && Number.isFinite(treeEntrySize)
          && treeEntrySize > 0;
        const metadataTrust = shouldPreserveVerifiedLocal
          ? model.metadataTrust
          : treeEntryHasTrustedSize ? 'trusted_remote' as const : undefined;
        const { totalBytes: _staleTotalBytes, ...existingGguf } = model.gguf ?? {};
        const gguf = shouldPreserveVerifiedLocal
          ? model.gguf
          : treeEntryHasTrustedSize
            ? {
              ...existingGguf,
              totalBytes: Math.round(treeEntrySize),
            }
            : Object.keys(existingGguf).length > 0
              ? existingGguf
              : undefined;
        const canCarryForwardLocalSha256 = !shouldResetLocalDownloadState
          && model.metadataTrust !== 'verified_local';
        const sha256 = treeEntrySha256
          ?? (shouldPreserveVerifiedLocal
            ? localVerifiedSha256
            : canCarryForwardLocalSha256 ? model.sha256 : undefined);
        const projectorCandidatesForMerge = projectorCandidates
          ?? (shouldResetLocalDownloadState ? undefined : model.projectorCandidates);
        const projectorMetadataPatch = this.mergeProjectorMetadataWithLocalState(
          {
            ...model,
            resolvedFileName,
            activeVariantId: resolvedFileName,
            variants,
            inputCapabilities,
            artifacts,
            chatModalities,
            projectorCandidates: projectorCandidatesForMerge,
          },
          model,
          shouldResetLocalDownloadState,
          projectorCandidates !== undefined && !treeResponse.isComplete && !shouldResetLocalDownloadState,
        );
        const discoveredProjectorIds = new Set((projectorCandidates ?? []).map((projector) => projector.id));
        const fallbackProjectorIds = projectorCandidates !== undefined && !treeResponse.isComplete
          ? new Set((model.projectorCandidates ?? [])
            .map((projector) => projector.id)
            .filter((projectorId) => !discoveredProjectorIds.has(projectorId)))
          : undefined;
        const filteredProjectorMetadataPatch = this.filterProjectorMetadataMergeForChatModalities(
          projectorMetadataPatch,
          {
            ...model,
            resolvedFileName,
            activeVariantId: resolvedFileName,
            variants,
            artifacts,
            chatModalities,
            ...projectorMetadataPatch,
          },
          {
            artifactRequirements: artifacts,
            fallbackModel: model,
            fallbackProjectorIds,
          },
        );
        const memoryFitModel = {
          ...model,
          size,
          resolvedFileName,
          activeVariantId: resolvedFileName,
          variants,
          artifacts,
          projectorCandidates: filteredProjectorMetadataPatch.projectorCandidates,
          selectedProjectorId: filteredProjectorMetadataPatch.selectedProjectorId,
        };
        const resolvedMemoryFit = shouldPreserveVerifiedLocal
          ? null
          : resolveMemoryFitSummary({ size, metadataTrust, gguf }, memoryFitContext, {
            projectorSizeBytes: this.resolveActiveVariantProjectorMemoryFitSizeBytes(memoryFitModel),
            speculativeDraftSizeBytes: getSpeculativeDraftMemoryFitSizeBytes(memoryFitModel, {
              enabledOverride: getModelLoadParametersForModel(model.id).mtpEnabled,
            }),
          });
        const didChangeSize = size !== model.size;
        const fitsInRam = shouldPreserveVerifiedLocal
          ? model.fitsInRam
          : resolvedMemoryFit
            ? resolvedMemoryFit.fitsInRam
            : didChangeSize
              ? null
              : model.fitsInRam;
        const memoryFitDecision = shouldPreserveVerifiedLocal
          ? model.memoryFitDecision
          : resolvedMemoryFit
            ? resolvedMemoryFit.decision
            : didChangeSize
              ? undefined
              : model.memoryFitDecision;
        const memoryFitConfidence = shouldPreserveVerifiedLocal
          ? model.memoryFitConfidence
          : resolvedMemoryFit
            ? resolvedMemoryFit.confidence
            : didChangeSize
              ? undefined
              : model.memoryFitConfidence;
        const variantsWithResolvedActiveMemoryFit = this.withActiveVariantResolvedMemoryFit(
          variants,
          resolvedFileName,
          resolvedMemoryFit,
        );

        if (shouldKeepTreeProbe) {
          return this.preserveAuthoritativeEmptyProjectorResult(normalizePersistedModelMetadata({
            ...model,
            ...localDownloadStatePatch,
            size,
            fitsInRam,
            memoryFitDecision,
            memoryFitConfidence,
            metadataTrust,
            gguf,
            accessState,
            requiresTreeProbe: true,
            hfRevision: model.hfRevision,
            resolvedFileName,
            downloadUrl: buildHuggingFaceResolveUrl(model.id, resolvedFileName, model.hfRevision),
            sha256,
            variants: variantsWithResolvedActiveMemoryFit,
            activeVariantId: resolvedFileName,
            inputCapabilities,
            artifacts,
            chatModalities,
            artifactRole: 'primary_chat_model',
            visionSource,
            visionConfidence,
            ...filteredProjectorMetadataPatch,
          }), hasAuthoritativeEmptyProjectorResult, chatModalities);
        }

        return this.preserveAuthoritativeEmptyProjectorResult(normalizePersistedModelMetadata({
          ...model,
          ...localDownloadStatePatch,
          size,
          fitsInRam,
          memoryFitDecision,
          memoryFitConfidence,
          metadataTrust,
          gguf,
          accessState,
          requiresTreeProbe: false,
          hfRevision: model.hfRevision,
          resolvedFileName,
          downloadUrl: buildHuggingFaceResolveUrl(model.id, resolvedFileName, model.hfRevision),
          sha256,
          variants: variantsWithResolvedActiveMemoryFit,
          activeVariantId: resolvedFileName,
          inputCapabilities,
          artifacts,
          chatModalities,
          artifactRole: 'primary_chat_model',
          visionSource,
          visionConfidence,
          ...filteredProjectorMetadataPatch,
        }), hasAuthoritativeEmptyProjectorResult, chatModalities);
      } catch (error) {
        if (error instanceof StaleCatalogAuthError || error instanceof StaleCatalogRequestError) {
          throw error;
        }

        console.warn(
          `[ModelCatalogService] Failed to resolve tree metadata for ${model.id}`,
          getPrivacySafeErrorLogDetails(error),
        );
      }

      return model;
    };

    let results: ModelMetadata[] = [];
    let outcome: 'success' | 'stale' | 'error' = 'success';

    try {
      for (let index = 0; index < models.length; index += batchSize) {
        this.assertRequestSignalIsCurrent(options.signal);
        if (options.shouldContinue?.() === false) {
          outcome = 'stale';
          break;
        }
        const batch = models.slice(index, index + batchSize);
        const batchSpan = options.onBatchResolved
          ? performanceMonitor.startSpan('catalog.deferredMetadata.batch', {
            requested: batch.length,
            batchSize,
          })
          : null;
        let resolvedBatch: ModelMetadata[] = [];
        try {
          const batchResults = await Promise.all(batch.map(resolveModel));
          resolvedBatch = batchResults.filter((model): model is ModelMetadata => model !== null);
        } finally {
          batchSpan?.end({ resolved: resolvedBatch.length });
        }
        results.push(...resolvedBatch);
        options.onBatchResolved?.({
          requestedModelIds: batch.map((model) => model.id),
          models: resolvedBatch,
        });
      }

      return results;
    } catch (error) {
      outcome = 'error';
      throw error;
    } finally {
      span.end({ outcome, resolved: results.length });
    }
  }

  private persistAnonymousFirstPageSearch({
    normalizedQuery,
    cursor,
    pageSize,
    sort,
    gated,
    catalogSearchHasAuthScope,
    result,
  }: PersistAnonymousSearchInput): void {
    if (cursor !== null || gated === true || catalogSearchHasAuthScope) {
      return;
    }

    const persistableResult = this.toPersistableSearchResult(result);
    const publicModels = persistableResult.models.filter((model) => (
      model.accessState === ModelAccessState.PUBLIC
      && model.isGated !== true
      && model.isPrivate !== true
    ));

    this.persistentCache.putSearch(
      this.buildPersistentSearchScope(normalizedQuery, pageSize, sort, false, gated),
      {
        ...persistableResult,
        models: publicModels,
      },
    );
  }

  /** Resume enrichment of retained pages without replaying their (possibly expired) cursors. */
  public async resumeMetadataResolution(
    models: ModelMetadata[],
    session: CatalogSearchSession,
    onBatchResolved: (update: Pick<ModelCatalogMetadataUpdate, 'models' | 'removedModelIds'>) => void,
  ): Promise<void> {
    const searchScope = this.captureCatalogSearchRequestScope(session);
    const cacheOperationGeneration = this.cacheOperationGeneration;
    await this.waitForPersistentCacheHydrationAttempt();
    const requestContext = await this.createRequestContext();
    const memoryFitContext = await this.getCurrentMemoryFitContext(cacheOperationGeneration);
    const assertCurrent = () => {
      this.assertCatalogSearchIsCurrent(searchScope);
      this.assertCacheOperationIsCurrent(cacheOperationGeneration);
      this.assertRequestContextIsCurrent(requestContext);
    };
    assertCurrent();

    // Another consumer may have finished enrichment while these pages were hidden.
    const pending: ModelMetadata[] = [];
    const cachedUpdates: ModelMetadata[] = [];
    for (const model of models) {
      if (!this.shouldResolveDeferredMetadata(model, requestContext)) {
        continue;
      }
      const cached = this.getCachedModel(model.id);
      const current = cached && (!model.hfRevision || cached.hfRevision === model.hfRevision)
        ? cached
        : model;
      if (this.shouldResolveDeferredMetadata(current, requestContext)) {
        pending.push(current);
      } else {
        cachedUpdates.push(this.withCompletedSizeResolution(current));
      }
    }
    if (cachedUpdates.length > 0) {
      onBatchResolved({ models: cachedUpdates, removedModelIds: [] });
    }
    if (pending.length === 0) {
      return;
    }

    await this.resolveMissingModelMetadata(pending, memoryFitContext, requestContext, {
      treeProbeMode: 'bounded',
      treeProbeMaxPages: DEFERRED_METADATA_TREE_MAX_PAGES,
      resolveProjectorAwareModels: false,
      batchSize: DEFERRED_METADATA_BATCH_SIZE,
      signal: searchScope.signal,
      onBatchResolved: ({ requestedModelIds, models: resolvedModels }) => {
        assertCurrent();
        const completedModels = filterCatalogSearchModels(resolvedModels).map((model) => (
          this.withCompletedSizeResolution(this.toSearchResultModel(
            this.mergeModelWithRegistry(model, memoryFitContext) ?? model,
          ))
        ));
        const retainedIds = new Set(completedModels.map((model) => model.id));
        const removedModelIds = requestedModelIds.filter((id) => !retainedIds.has(id));
        removedModelIds.forEach((id) => this.evictModelFromCatalogCaches(id));
        this.upsertModelSnapshots(completedModels, this.getAuthScope(requestContext.hasAuthToken));
        if (requestContext.hasAuthToken) {
          this.reconcileAnonymousModelVisibility(completedModels);
        }
        onBatchResolved({ models: completedModels, removedModelIds });
      },
    });
    assertCurrent();
  }

  private shouldResolveDeferredMetadata(
    model: ModelMetadata,
    requestContext: CatalogRequestContext,
  ): boolean {
    const hasKnownSize = typeof model.size === 'number' && Number.isFinite(model.size) && model.size > 0;
    const requiresAuthValidation = requestContext.hasAuthToken && (
      model.accessState !== ModelAccessState.PUBLIC
      || model.isGated
      || model.isPrivate
    );

    return !hasKnownSize || model.requiresTreeProbe === true || requiresAuthValidation;
  }

  private scheduleDeferredMetadataResolution(input: DeferredMetadataResolutionInput): void {
    const models = input.models.filter((model) => this.shouldResolveDeferredMetadata(model, input.requestContext));
    if (!this.isDeferredMetadataInputCurrent(input)) {
      return;
    }

    const requestKey = `${input.cacheKey}::request:${input.cacheRequestId}`;
    void this.withInFlightDedup(
      this.deferredMetadataRequestCache,
      requestKey,
      async (sharedSignal) => {
        const sharedInput = { ...input, signal: sharedSignal, models };
        try {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (!this.isDeferredMetadataInputCurrent(sharedInput)) {
            throw new StaleCatalogRequestError();
          }

          if (models.length === 0) {
            this.completeDeferredSearchWithoutEnrichment(sharedInput);
            return;
          }

          await this.runDeferredMetadataResolution(sharedInput);
        } catch (error) {
          const isStale = sharedSignal.aborted
            || error instanceof StaleCatalogAuthError
            || error instanceof StaleCatalogRequestError;
          if (isStale) {
            this.discardCancelledDeferredSearch(sharedInput);
            if (
              !(error instanceof StaleCatalogAuthError)
              && !(error instanceof StaleCatalogRequestError)
            ) {
              throw new StaleCatalogRequestError();
            }
            throw error;
          }
          if (process.env.NODE_ENV !== 'test') {
            console.warn(
              '[ModelCatalogService] Deferred catalog metadata resolution failed',
              getPrivacySafeErrorLogDetails(error),
            );
          }
          throw error;
        }
      },
      {
        signal: input.signal,
        authScope: this.getAuthScope(input.catalogSearchHasAuthScope),
        authVersion: input.requestContext.authVersion,
      },
    ).catch(() => undefined);
  }

  private attachDeferredMetadataConsumer(requestKey: string, signal: AbortSignal): boolean {
    const entry = this.deferredMetadataRequestCache.get(requestKey);
    if (!entry || entry.settled || entry.controller.signal.aborted) {
      return false;
    }

    performanceMonitor.incrementCounter('catalog.resource.dedupHit', 1, {
      authScope: entry.authScope,
      resource: 'deferred_metadata',
    });
    void this.attachSharedCatalogRequestConsumer(entry, signal).catch(() => undefined);
    return true;
  }

  private isDeferredMetadataInputCurrent(input: DeferredMetadataResolutionInput): boolean {
    const currentEntry = this.searchCache.get(input.cacheKey);
    return !this.isDisposed
      && !input.signal.aborted
      && input.cacheOperationGeneration === this.cacheOperationGeneration
      && currentEntry?.requestId === input.cacheRequestId;
  }

  private completeDeferredSearchWithoutEnrichment(input: DeferredMetadataResolutionInput): void {
    const currentEntry = this.searchCache.get(input.cacheKey);
    if (!this.isDeferredMetadataInputCurrent(input) || currentEntry?.requestId !== input.cacheRequestId) {
      return;
    }

    const authScope = this.getAuthScope(input.catalogSearchHasAuthScope);
    this.upsertModelSnapshots(currentEntry.result.models, authScope);
    if (input.catalogSearchHasAuthScope && currentEntry.result.models.length > 0) {
      this.reconcileAnonymousModelVisibility(currentEntry.result.models);
    }
    this.persistAnonymousFirstPageSearch({
      normalizedQuery: input.normalizedQuery,
      cursor: input.cursor,
      pageSize: input.pageSize,
      sort: input.sort,
      gated: input.gated,
      catalogSearchHasAuthScope: input.catalogSearchHasAuthScope,
      result: currentEntry.result,
    });
    this.markDeferredMetadataComplete(input);
  }

  private markDeferredMetadataComplete(input: DeferredMetadataResolutionInput): void {
    const currentEntry = this.searchCache.get(input.cacheKey);
    if (currentEntry?.requestId !== input.cacheRequestId) {
      return;
    }
    this.searchCache.set(input.cacheKey, {
      ...currentEntry,
      deferredMetadataPending: false,
      deferredMetadataRequestKey: undefined,
    });
  }

  private discardCancelledDeferredSearch(input: DeferredMetadataResolutionInput): void {
    const currentEntry = this.searchCache.get(input.cacheKey);
    if (currentEntry?.requestId === input.cacheRequestId && currentEntry.deferredMetadataPending) {
      this.searchCache.delete(input.cacheKey);
    }
  }

  private async runDeferredMetadataResolution(input: DeferredMetadataResolutionInput): Promise<void> {
    const span = performanceMonitor.startSpan('catalog.resolveDeferredMetadata', {
      count: input.models.length,
      cursorType: input.cursor ? 'cursor' : 'initial',
      hasAuthToken: input.catalogSearchHasAuthScope,
    });
    performanceMonitor.incrementCounter('catalog.resolveDeferredMetadata.calls');
    let outcome: 'success' | 'stale' | 'error' = 'success';

    try {
      await this.resolveMissingModelMetadata(
        input.models,
        input.memoryFitContext,
        input.requestContext,
        {
          treeProbeMode: 'bounded',
          treeProbeMaxPages: DEFERRED_METADATA_TREE_MAX_PAGES,
          resolveProjectorAwareModels: false,
          batchSize: DEFERRED_METADATA_BATCH_SIZE,
          signal: input.signal,
          onBatchResolved: ({ requestedModelIds, models }) => {
            this.applyDeferredMetadataBatch(input, requestedModelIds, models);
          },
          shouldContinue: () => this.isDeferredMetadataInputCurrent(input),
        },
      );
      this.assertRequestContextIsCurrent(input.requestContext);
      this.assertRequestSignalIsCurrent(input.signal);
      this.assertCacheOperationIsCurrent(input.cacheOperationGeneration);

      const currentEntry = this.searchCache.get(input.cacheKey);
      if (!currentEntry || currentEntry.requestId !== input.cacheRequestId || this.isDisposed) {
        outcome = 'stale';
        return;
      }

      const authScope = this.getAuthScope(input.catalogSearchHasAuthScope);
      this.upsertModelSnapshots(currentEntry.result.models, authScope);
      if (input.catalogSearchHasAuthScope && currentEntry.result.models.length > 0) {
        this.reconcileAnonymousModelVisibility(currentEntry.result.models);
      }
      this.persistAnonymousFirstPageSearch({
        normalizedQuery: input.normalizedQuery,
        cursor: input.cursor,
        pageSize: input.pageSize,
        sort: input.sort,
        gated: input.gated,
        catalogSearchHasAuthScope: input.catalogSearchHasAuthScope,
        result: currentEntry.result,
      });
      this.markDeferredMetadataComplete(input);
    } catch (error) {
      const isStale = input.signal.aborted
        || error instanceof StaleCatalogAuthError
        || error instanceof StaleCatalogRequestError;
      outcome = isStale ? 'stale' : 'error';
      if (isStale) {
        this.discardCancelledDeferredSearch(input);
      } else {
        this.completeUnresolvedSizeStatesAfterFailure(input);
        this.markDeferredMetadataComplete(input);
      }
      throw error;
    } finally {
      span.end({ outcome });
    }
  }

  private applyDeferredMetadataBatch(
    input: DeferredMetadataResolutionInput,
    requestedModelIds: string[],
    resolvedModels: ModelMetadata[],
  ): void {
    this.assertRequestContextIsCurrent(input.requestContext);
    if (!this.isDeferredMetadataInputCurrent(input)) {
      return;
    }

    const currentEntry = this.searchCache.get(input.cacheKey);
    if (!currentEntry || currentEntry.requestId !== input.cacheRequestId) {
      return;
    }

    const mergedModels = filterCatalogSearchModels(resolvedModels).map((model) => (
      this.mergeModelWithRegistry(model, input.memoryFitContext) ?? model
    ));
    const completedModels = mergedModels.map((model) => (
      this.withCompletedSizeResolution(this.toSearchResultModel(model))
    ));
    const replacements = new Map(completedModels.map((model) => [model.id, model]));
    const requestedIds = new Set(requestedModelIds);
    const removedModelIds = requestedModelIds.filter((modelId) => !replacements.has(modelId));

    removedModelIds.forEach((modelId) => this.evictModelFromCatalogCaches(modelId));

    const latestEntry = this.searchCache.get(input.cacheKey);
    if (!latestEntry || latestEntry.requestId !== input.cacheRequestId) {
      return;
    }

    const nextModels = latestEntry.result.models.flatMap((model) => {
      if (!requestedIds.has(model.id)) {
        return [model];
      }

      const replacement = replacements.get(model.id);
      return replacement ? [replacement] : [];
    });
    this.searchCache.set(input.cacheKey, {
      ...latestEntry,
      result: {
        ...latestEntry.result,
        models: nextModels,
      },
    });

    const authScope = this.getAuthScope(input.catalogSearchHasAuthScope);
    this.cacheModelSnapshotsInMemory(mergedModels, authScope);
    const authScopedModels = mergedModels.filter((model) => (
      model.accessState === ModelAccessState.AUTHORIZED
      || model.accessState === ModelAccessState.ACCESS_DENIED
    ));
    if (authScopedModels.length > 0) {
      this.cacheModelSnapshotsInMemory(authScopedModels, 'auth');
    }

    this.emitMetadataUpdate({
      query: input.query,
      sort: input.sort,
      gated: input.gated,
      models: completedModels,
      removedModelIds,
    });
  }

  private completeUnresolvedSizeStatesAfterFailure(input: DeferredMetadataResolutionInput): void {
    const currentEntry = this.searchCache.get(input.cacheKey);
    if (!currentEntry || currentEntry.requestId !== input.cacheRequestId || this.isDisposed) {
      return;
    }

    const requestedIds = new Set(input.models.map((model) => model.id));
    const unresolvedModels = currentEntry.result.models.filter((model) => (
      requestedIds.has(model.id) && model.sizeResolutionState === 'resolving'
    ));
    if (unresolvedModels.length === 0) {
      return;
    }

    this.applyDeferredMetadataBatch(
      input,
      unresolvedModels.map((model) => model.id),
      unresolvedModels,
    );
  }

  private async fetchCatalogBatch(
    normalizedQuery: string,
    minimumResults: number,
    memoryFitContext: CatalogMemoryFitContext,
    requestContext: CatalogRequestContext,
    initialCursor: string | null,
    sort: CatalogServerSort | null,
    gated: boolean | undefined,
    catalogAuthPolicy: RequestAuthPolicy = REQUEST_AUTH_POLICY.ANONYMOUS,
    metadataResolution: CatalogMetadataResolution = 'blocking',
    searchScope?: CatalogSearchRequestScope,
  ): Promise<ModelCatalogBatchResult> {
    const catalogAuthToken = resolveRequestAuthToken(catalogAuthPolicy, requestContext.authToken);
    const hasAuthToken = Boolean(catalogAuthToken);
    const span = performanceMonitor.startSpan('catalog.fetchCatalogBatch', {
      query: normalizedQuery,
      minimumResults,
      hasAuthToken,
      sort: sort ?? undefined,
      metadataResolution,
    });
    performanceMonitor.incrementCounter('catalog.fetchCatalogBatch.calls');

    let models: ModelMetadata[] = [];
    let nextCursor = initialCursor;
    let exhausted = false;
    const visitedCursors = new Set<string>();
    const resolvedPageSize = Math.max(1, Math.round(minimumResults));
    const requestLimit = metadataResolution === 'deferred'
      ? resolvedPageSize
      : this.resolveCatalogRequestLimit(resolvedPageSize);
    let pagesFetched = 0;
    let outcome: 'success' | 'error' = 'success';

    try {
      while (models.length < resolvedPageSize && !exhausted) {
        if (searchScope) {
          this.assertCatalogSearchIsCurrent(searchScope);
        }
        pagesFetched += 1;
        const requestedCursor = nextCursor;
        if (requestedCursor !== null) {
          visitedCursors.add(requestedCursor);
        }

        const page = await this.fetchHuggingFaceModels(
          normalizedQuery,
          requestLimit,
          requestContext,
          catalogAuthPolicy,
          requestedCursor,
          sort,
          gated,
          searchScope?.signal,
        );
        const transformSpan = performanceMonitor.startSpan('catalog.transformSearchSummaries', {
          items: page.items.length,
          metadataResolution,
        });
        let baseModels: ModelMetadata[] = [];
        try {
          baseModels = transformHFResponse(page.items, memoryFitContext, requestContext.authToken);
        } finally {
          transformSpan.end({ models: baseModels.length });
        }
        const hydratedModels = metadataResolution === 'deferred'
          ? baseModels
          : await this.resolveMissingModelMetadata(
            baseModels,
            memoryFitContext,
            requestContext,
            {
              treeProbeMode: 'bounded',
              signal: searchScope?.signal,
              shouldContinue: searchScope === undefined
                ? undefined
                : () => {
                  try {
                    this.assertCatalogSearchIsCurrent(searchScope);
                    return true;
                  } catch {
                    return false;
                  }
                },
            },
          );
        // Merge with the local registry so downloaded entries don't disappear just because the
        // remote payload omitted some metadata or a tree lookup failed.
        const mergeSpan = performanceMonitor.startSpan('catalog.mergeSearchRegistry', {
          models: hydratedModels.length,
        });
        const mergedHydratedModels = hydratedModels.map((model) => (
          this.mergeModelWithRegistry(model, memoryFitContext) ?? model
        ));
        mergeSpan.end({ models: mergedHydratedModels.length });
        models = this.mergeUniqueModelsById([...models, ...mergedHydratedModels]);
        nextCursor = this.resolveNextCatalogCursor(requestedCursor, page.nextCursor, visitedCursors);
        exhausted = nextCursor === null;

        if (page.items.length === 0) {
          exhausted = true;
        }

        if (
          metadataResolution === 'deferred'
          && (models.length > 0 || pagesFetched >= DEFERRED_CATALOG_MAX_EMPTY_PAGES)
        ) {
          break;
        }
      }

      return this.createPaginatedCatalogBatchResult(
        normalizedQuery,
        models,
        nextCursor,
        resolvedPageSize,
        sort,
        hasAuthToken,
        gated,
        metadataResolution,
        requestContext,
      );
    } catch (error) {
      outcome = 'error';
      throw error;
    } finally {
      span.end({
        outcome,
        pagesFetched,
        models: models.length,
        hasMore: nextCursor !== null,
      });
    }
  }

  private resolveCatalogRequestLimit(pageSize: number): number {
    const resolvedPageSize = Math.max(1, Math.round(pageSize));
    const maxLimit = Math.max(CATALOG_PREFETCH_MAX_LIMIT, resolvedPageSize);
    const maxPages = Math.max(1, Math.floor(maxLimit / resolvedPageSize));
    const pagesToFetch = Math.min(CATALOG_PREFETCH_PAGES, maxPages);
    return resolvedPageSize * pagesToFetch;
  }

  private createPaginatedCatalogBatchResult(
    normalizedQuery: string,
    models: ModelMetadata[],
    nextCursor: string | null,
    pageSize: number,
    sort: CatalogServerSort | null,
    hasAuthToken: boolean,
    gated: boolean | undefined,
    metadataResolution: CatalogMetadataResolution,
    requestContext: CatalogRequestContext,
  ): ModelCatalogBatchResult {
    if (models.length <= pageSize) {
      return {
        models,
        nextCursor,
      };
    }

    const bufferedPages = this.cacheBufferedCursorPages(
      normalizedQuery,
      models.slice(pageSize),
      nextCursor,
      pageSize,
      sort,
      hasAuthToken,
      gated,
      metadataResolution,
      requestContext,
    );
    return {
      models: models.slice(0, pageSize),
      nextCursor: bufferedPages.nextCursor,
      bufferedCacheKeys: bufferedPages.cacheKeys,
    };
  }

  private cacheBufferedCursorPages(
    normalizedQuery: string,
    models: ModelMetadata[],
    finalNextCursor: string | null,
    pageSize: number,
    sort: CatalogServerSort | null,
    hasAuthToken: boolean,
    gated: boolean | undefined,
    metadataResolution: CatalogMetadataResolution,
    requestContext: CatalogRequestContext,
  ): { nextCursor: string; cacheKeys: string[] } {
    this.assertRequestContextIsCurrent(requestContext);
    const timestamp = Date.now();
    const authVersion = hasAuthToken
      ? requestContext.authVersion
      : 0;
    let nextCursor = finalNextCursor;
    const cacheKeys: string[] = [];

    for (let end = models.length; end > 0; end -= pageSize) {
      const start = Math.max(0, end - pageSize);
      const bufferedCursor = this.createBufferedCursorToken(
        this.getAuthScope(hasAuthToken),
        authVersion,
      );
      const cacheKey = this.buildMemorySearchCacheKey(
          normalizedQuery,
          bufferedCursor,
          pageSize,
          sort,
          hasAuthToken,
          gated,
          metadataResolution,
          authVersion,
        );
      this.searchCache.set(
        cacheKey,
        {
          result: {
            models: models.slice(start, end),
            hasMore: nextCursor !== null,
            nextCursor,
          },
          timestamp,
          isBufferedCursor: true,
          isReusableFirstPage: false,
          lastAccessSequence: this.nextSearchCacheAccessSequence(),
        },
      );
      cacheKeys.push(cacheKey);
      nextCursor = bufferedCursor;
    }

    const protectedKeys = new Set(cacheKeys);
    this.pruneSearchCache(protectedKeys);
    return {
      nextCursor: nextCursor ?? this.createBufferedCursorToken(
        this.getAuthScope(hasAuthToken),
        authVersion,
      ),
      cacheKeys,
    };
  }

  private createBufferedCursorToken(
    authScope: CatalogCacheAuthScope,
    authVersion: number = this.authCacheVersion,
  ): string {
    this.bufferedCursorSequence += 1;
    return `catalog-buffer:${authScope}:${authVersion}:${this.bufferedCursorSequence}`;
  }

  private async fetchHuggingFaceModels(
    normalizedQuery: string,
    limit: number,
    requestContext: CatalogRequestContext,
    authPolicy: RequestAuthPolicy,
    nextCursor: string | null = null,
    sort: CatalogServerSort | null = null,
    gated?: boolean,
    signal?: AbortSignal,
  ): Promise<HuggingFaceModelsPage> {
    const cursorType = nextCursor ? 'cursor' : 'initial';
    const authToken = resolveRequestAuthToken(authPolicy, requestContext.authToken);
    const hasAuthToken = Boolean(authToken);
    const span = performanceMonitor.startSpan('catalog.fetchHuggingFaceModels', {
      query: normalizedQuery,
      limit,
      hasAuthToken,
      cursorType,
      cursorHash: nextCursor ? this.hashForTrace(nextCursor) : undefined,
      sort: sort ?? undefined,
    });
    performanceMonitor.incrementCounter('catalog.fetchHuggingFaceModels.calls');

    let status = 0;
    let itemsCount = 0;
    let outcome: 'success' | 'error' = 'success';

    const url = nextCursor ?? this.buildSearchUrl(normalizedQuery, limit, sort, gated);

    try {
      const { response, body } = await this.fetchCatalogJson<HuggingFaceModelSummary[]>(url, {
        headers: buildHeaders(authPolicy, authToken),
        signal,
      }, {
        scope: 'search',
        timeoutMs: CATALOG_SEARCH_REQUEST_TIMEOUT_MS,
        requestContext,
      });
      status = response.status;
      this.assertRequestContextIsCurrent(requestContext);

      if (!response.ok) {
        if (response.status === 429) {
          const authScope = this.getAuthScope(hasAuthToken);
          const now = Date.now();
          const resolvedRetryAfterMs = resolveRetryAfterMs(response);
          const baseRetryAfterMs = resolvedRetryAfterMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
          const previousBackoffMs = this.rateLimitBackoffMsByAuthScope[authScope] ?? 0;
          const clampedRetryAfterMs = this.clampRetryAfterMs(Math.max(baseRetryAfterMs, previousBackoffMs));
          const until = now + clampedRetryAfterMs;

          this.rateLimitBackoffMsByAuthScope[authScope] = this.clampRetryAfterMs(clampedRetryAfterMs * 2);
          this.rateLimitUntilByAuthScope[authScope] = Math.max(
            this.rateLimitUntilByAuthScope[authScope] ?? 0,
            until,
          );

          throw new ModelCatalogError(
            'rate_limited',
            `HF Search rate limited: ${response.status}`,
            { retryAfterMs: this.rateLimitUntilByAuthScope[authScope] - now },
          );
        }

        throw new ModelCatalogError('network', `HF Search failed: ${response.status}`);
      }

      this.rateLimitBackoffMsByAuthScope[this.getAuthScope(hasAuthToken)] = 0;
      if (!Array.isArray(body)) {
        throw new ModelCatalogError('network', 'HF Search returned an invalid JSON payload');
      }
      const items = body;
      itemsCount = items.length;
      this.assertRequestContextIsCurrent(requestContext);

      return {
        items,
        nextCursor: this.resolveTrustedHuggingFaceApiCursor(parseNextCursor(
          typeof response.headers?.get === 'function'
            ? response.headers.get('link')
            : null,
        )),
      };
    } catch (error) {
      outcome = 'error';
      throw error;
    } finally {
      span.end({ outcome, status, items: itemsCount });
    }
  }

  private clampRetryAfterMs(value: number): number {
    if (!Number.isFinite(value) || value <= 0) {
      return DEFAULT_RATE_LIMIT_BACKOFF_MS;
    }

    return Math.min(
      Math.max(1_000, Math.round(value)),
      MAX_RATE_LIMIT_BACKOFF_MS,
    );
  }

  private hashForTrace(value: string): string {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    return (hash >>> 0).toString(16);
  }

  private buildSearchUrl(
    normalizedQuery: string,
    limit: number,
    sort: CatalogServerSort | null,
    gated?: boolean,
  ): string {
    const params = [
      `search=${encodeURIComponent(normalizedQuery)}`,
      `limit=${limit}`,
      'full=true',
      'config=true',
    ];

    if (sort) {
      params.push(`sort=${sort}`);
      params.push('direction=-1');
    }

    if (typeof gated === 'boolean') {
      params.push(`gated=${gated ? 'true' : 'false'}`);
    }

    return `${HF_BASE_URL}/api/models?${params.join('&')}`;
  }

  private normalizeQuery(query: string): string {
    const trimmed = query.trim();
    if (!trimmed) return 'gguf';
    return trimmed.toLowerCase().includes('gguf') ? trimmed : `${trimmed} gguf`;
  }

  private mergeWithRegistry(
    remoteModels: ModelMetadata[],
    authScope: CatalogCacheAuthScope = 'anon',
    memoryFitContext: CatalogMemoryFitContext | null = this.getRememberedMemoryFitContext(),
  ): ModelMetadata[] {
    const merged = remoteModels.map((model) => this.mergeModelWithRegistry(model, memoryFitContext) ?? model);
    this.upsertModelSnapshots(merged, authScope);
    const authScoped = merged.filter((model) => (
      model.accessState === ModelAccessState.AUTHORIZED
      || model.accessState === ModelAccessState.ACCESS_DENIED
    ));
    if (authScoped.length > 0) {
      this.upsertModelSnapshots(authScoped, 'auth');
    }
    return merged;
  }

  private mergeSearchModelsWithRegistry(
    remoteModels: ModelMetadata[],
    authScope: CatalogCacheAuthScope,
    memoryFitContext: CatalogMemoryFitContext | null,
    metadataResolution: CatalogMetadataResolution,
  ): ModelMetadata[] {
    if (metadataResolution === 'blocking') {
      return this.mergeWithRegistry(remoteModels, authScope, memoryFitContext);
    }

    const merged = remoteModels.map((model) => (
      this.mergeModelWithRegistry(model, memoryFitContext) ?? model
    ));
    // The search cache already owns these summary objects. Snapshot
    // normalization is deliberately deferred with tree enrichment so the
    // first catalog paint never pays the persisted-model migration cost.
    return merged;
  }

  private mergeProjectorMetadataWithLocalState(
    remoteModel: ModelMetadata,
    localModel: ModelMetadata,
    shouldResetLocalDownloadState: boolean,
    preserveUnmatchedLocalProjectors = false,
  ): ProjectorMetadataMerge {
    const remoteActiveVariant = resolveActiveModelVariant(remoteModel);
    const hasRemoteCandidateMetadata = remoteModel.projectorCandidates !== undefined
      || remoteActiveVariant?.projectorCandidates !== undefined;
    const remoteCandidates = hasRemoteCandidateMetadata
      ? getEffectiveActiveVariantProjectorCandidates(remoteModel)
      : undefined;
    const localCandidates = getEffectiveActiveVariantProjectorCandidates(localModel);
    const remoteSelectedProjectorId = getEffectiveActiveVariantSelectedProjectorId(
      remoteModel,
      remoteCandidates ?? [],
    );
    const localSelectedProjectorId = getEffectiveActiveVariantSelectedProjectorId(
      localModel,
      localCandidates,
    );

    if (shouldResetLocalDownloadState) {
      const remoteCandidateIds = new Set((remoteCandidates ?? []).map((projector) => projector.id));
      const selectedProjectorId = this.resolveMergedSelectedProjectorId(
        remoteSelectedProjectorId,
        undefined,
        remoteCandidateIds,
        new Map(),
      );

      return {
        projectorCandidates: remoteCandidates,
        selectedProjectorId,
        multimodalReadiness: this.resolveMergedMultimodalReadiness(
          remoteModel.id,
          remoteModel.multimodalReadiness,
          undefined,
          remoteCandidateIds,
          new Map(),
          selectedProjectorId,
        ),
      };
    }

    if (!remoteCandidates) {
      const runtimeVariantKeys = this.resolveProjectorRuntimeVariantKeys(remoteModel, localModel);
      const blockedLocalProjectorIds = new Set<string>();
      const compatibleLocalCandidates = localCandidates.filter((localProjector) => {
        const canPreserveLocalProjector = this.projectorAppliesToRuntimeVariant(
          localProjector,
          runtimeVariantKeys,
        );
        if (!canPreserveLocalProjector) {
          blockedLocalProjectorIds.add(localProjector.id);
        }

        return canPreserveLocalProjector;
      });
      const localCandidateIds = new Set(compatibleLocalCandidates.map((projector) => projector.id));
      const canonicalLocalProjectors = canonicalizeProjectorCandidateAliases([
        ...(localModel.projectorCandidates ?? []),
        ...(localModel.variants ?? []).flatMap((variant) => variant.projectorCandidates ?? []),
      ], localModel.artifacts, { activeVariantKeys: runtimeVariantKeys });
      canonicalLocalProjectors.blockedIds.forEach((projectorId) => {
        if (!localCandidateIds.has(projectorId)) {
          blockedLocalProjectorIds.add(projectorId);
        }
      });
      const selectedProjectorId = this.resolveMergedSelectedProjectorId(
        remoteSelectedProjectorId,
        localSelectedProjectorId,
        localCandidateIds,
        canonicalLocalProjectors.aliasToCanonicalId,
        blockedLocalProjectorIds,
        new Set(),
      );

      return {
        projectorCandidates: compatibleLocalCandidates.length > 0 ? compatibleLocalCandidates : remoteCandidates,
        selectedProjectorId,
        multimodalReadiness: this.resolveMergedMultimodalReadiness(
          remoteModel.id,
          remoteModel.multimodalReadiness,
          localModel.multimodalReadiness,
          localCandidateIds,
          canonicalLocalProjectors.aliasToCanonicalId,
          selectedProjectorId,
          new Set(),
          blockedLocalProjectorIds,
        ),
      };
    }

    const runtimeVariantKeys = this.resolveProjectorRuntimeVariantKeys(remoteModel, localModel);
    const runtimeMerge = mergeProjectorCandidatesWithRuntimeStateAndIdMap(
      remoteCandidates,
      localCandidates,
      {
        activeVariantIds: runtimeVariantKeys,
        emptyNextProjectorsAreAuthoritative: hasRemoteCandidateMetadata,
        nextIdentityCandidates: [
          ...(remoteModel.projectorCandidates ?? []),
          ...(remoteModel.variants ?? []).flatMap((variant) => variant.projectorCandidates ?? []),
        ],
        runtimeIdentityCandidates: [
          ...(localModel.projectorCandidates ?? []),
          ...(localModel.variants ?? []).flatMap((variant) => variant.projectorCandidates ?? []),
        ],
      },
    );
    let mergedCandidates = runtimeMerge.projectorCandidates ?? [];
    const localToRemoteProjectorIds = runtimeMerge.runtimeToNextProjectorIds;
    const blockedLocalProjectorIds = runtimeMerge.blockedRuntimeProjectorIds;
    const blockedRemoteProjectorIds = runtimeMerge.blockedNextProjectorIds;
    const incompatibleLocalReadinessProjectorIds = runtimeMerge.blockedRuntimeReadinessProjectorIds;
    const incompatibleRemoteReadinessProjectorIds = runtimeMerge.blockedNextReadinessProjectorIds;
    if (preserveUnmatchedLocalProjectors) {
      const unmatchedLocalProjectors = localCandidates.filter((localProjector) => (
        !localToRemoteProjectorIds.has(localProjector.id)
        && !blockedLocalProjectorIds.has(localProjector.id)
        && this.projectorAppliesToRuntimeVariant(localProjector, runtimeVariantKeys)
      ));
      mergedCandidates = mergeProjectorCandidatesWithRuntimeStateAndIdMap(
        [...mergedCandidates, ...unmatchedLocalProjectors],
        undefined,
      ).projectorCandidates ?? [];
    }
    const mergedCandidateIds = new Set(mergedCandidates.map((projector) => projector.id));
    const selectedProjectorId = this.resolveMergedSelectedProjectorId(
      remoteSelectedProjectorId,
      localSelectedProjectorId,
      mergedCandidateIds,
      localToRemoteProjectorIds,
      blockedLocalProjectorIds,
      blockedRemoteProjectorIds,
    );
    const blockedRemoteReadinessProjectorIds = new Set([
      ...incompatibleRemoteReadinessProjectorIds,
      ...blockedRemoteProjectorIds,
    ]);
    const blockedLocalReadinessProjectorIds = new Set([
      ...incompatibleLocalReadinessProjectorIds,
      ...blockedLocalProjectorIds,
    ]);
    const blockedLocalResolvedReadinessProjectorIds = new Set([
      ...incompatibleRemoteReadinessProjectorIds,
    ]);
    const shouldSuppressLocalReadinessFallback = (
      typeof remoteSelectedProjectorId === 'string'
      && blockedRemoteProjectorIds.has(remoteSelectedProjectorId)
      && selectedProjectorId === undefined
    );

    return {
      projectorCandidates: mergedCandidates,
      selectedProjectorId,
      multimodalReadiness: this.resolveMergedMultimodalReadiness(
        remoteModel.id,
        remoteModel.multimodalReadiness,
        localModel.multimodalReadiness,
        mergedCandidateIds,
        localToRemoteProjectorIds,
        selectedProjectorId,
        blockedRemoteReadinessProjectorIds,
        blockedLocalReadinessProjectorIds,
        blockedLocalResolvedReadinessProjectorIds,
        shouldSuppressLocalReadinessFallback,
      ),
    };
  }

  private resolveProjectorRuntimeVariantKeys(
    remoteModel: ModelMetadata,
    localModel: ModelMetadata,
  ): ReadonlySet<string> {
    const remoteKeys = getEffectiveActiveVariantKeys(remoteModel);
    return remoteKeys.size > 0 ? remoteKeys : getEffectiveActiveVariantKeys(localModel);
  }

  private normalizeProjectorVariantId(value: string | undefined): string | undefined {
    if (typeof value !== 'string') {
      return undefined;
    }

    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  private projectorAppliesToRuntimeVariant(
    projector: ProjectorArtifact,
    runtimeVariantKeys: ReadonlySet<string>,
  ): boolean {
    const projectorVariantId = this.normalizeProjectorVariantId(projector.ownerVariantId);
    return !projectorVariantId || runtimeVariantKeys.size === 0 || runtimeVariantKeys.has(projectorVariantId);
  }

  private resolveMergedSelectedProjectorId(
    remoteSelectedProjectorId: string | undefined,
    localSelectedProjectorId: string | undefined,
    candidateIds: Set<string>,
    localToRemoteProjectorIds: Map<string, string>,
    blockedLocalProjectorIds: Set<string> = new Set(),
    blockedRemoteProjectorIds: Set<string> = blockedLocalProjectorIds,
  ): string | undefined {
    const blockedRemoteSelectedProjectorId = remoteSelectedProjectorId
      && blockedRemoteProjectorIds.has(remoteSelectedProjectorId)
      ? remoteSelectedProjectorId
      : undefined;

    if (
      remoteSelectedProjectorId
      && candidateIds.has(remoteSelectedProjectorId)
      && !blockedRemoteSelectedProjectorId
    ) {
      return remoteSelectedProjectorId;
    }

    if (!localSelectedProjectorId) {
      return undefined;
    }

    if (blockedLocalProjectorIds.has(localSelectedProjectorId)) {
      return undefined;
    }

    const selectedProjectorId = localToRemoteProjectorIds.get(localSelectedProjectorId)
      ?? localSelectedProjectorId;

    if (blockedRemoteSelectedProjectorId) {
      return selectedProjectorId === blockedRemoteSelectedProjectorId
        && localSelectedProjectorId !== selectedProjectorId
        && candidateIds.has(selectedProjectorId)
        ? selectedProjectorId
        : undefined;
    }

    if (blockedRemoteProjectorIds.has(selectedProjectorId)) {
      return undefined;
    }

    return candidateIds.has(selectedProjectorId) ? selectedProjectorId : undefined;
  }

  private resolveMergedMultimodalReadiness(
    modelId: string,
    remoteReadiness: MultimodalReadinessState | undefined,
    localReadiness: MultimodalReadinessState | undefined,
    candidateIds: Set<string>,
    localToRemoteProjectorIds: Map<string, string>,
    selectedProjectorId?: string,
    blockedRemoteReadinessProjectorIds: Set<string> = new Set(),
    blockedLocalReadinessProjectorIds: Set<string> = blockedRemoteReadinessProjectorIds,
    blockedLocalResolvedReadinessProjectorIds: Set<string> = blockedLocalReadinessProjectorIds,
    suppressLocalReadinessFallback = false,
  ): MultimodalReadinessState | undefined {
    const remoteMergedReadiness = this.remapMultimodalReadiness(
      modelId,
      remoteReadiness,
      candidateIds,
      localToRemoteProjectorIds,
      selectedProjectorId,
      blockedRemoteReadinessProjectorIds,
      blockedRemoteReadinessProjectorIds,
    );

    if (remoteMergedReadiness || suppressLocalReadinessFallback) {
      return remoteMergedReadiness;
    }

    return this.remapMultimodalReadiness(
      modelId,
      localReadiness,
      candidateIds,
      localToRemoteProjectorIds,
      selectedProjectorId,
      blockedLocalReadinessProjectorIds,
      blockedLocalResolvedReadinessProjectorIds,
    );
  }

  private resolveProjectorArtifactSupport(
    projectorId: string,
    artifacts: ModelMetadata['artifacts'],
  ): MultimodalSupportModality[] | undefined {
    const artifact = artifacts?.find((candidate) => (
      candidate.kind === 'multimodal_projector' && candidate.id === projectorId
    ));
    if (!artifact) {
      return undefined;
    }

    return (['vision', 'audio'] as const).filter((modality) => (
      artifact.requiredFor.includes(modality === 'vision' ? 'image' : 'audio')
    ));
  }

  private fallbackProjectorMatchesActiveModalities(
    projector: ProjectorArtifact,
    metadata: ProjectorMetadataMerge,
    fallbackModel: ModelMetadata | undefined,
    allowedSupport: readonly MultimodalSupportModality[],
  ): boolean {
    if (!fallbackModel) {
      return false;
    }

    const fallbackSupport = resolveEffectiveActiveVariantNativeSupport(fallbackModel);
    const fallbackRequestedSupport = (['vision', 'audio'] as const).filter((modality) => (
      fallbackSupport[modality]
    ));
    const readiness = metadata.multimodalReadiness
      ? normalizeMultimodalReadinessState(metadata.multimodalReadiness)
      : undefined;
    const readinessSupportsProjector = readiness?.status === 'ready'
      && readiness.projectorId === projector.id
      && isMultimodalReadinessReusableForModel({
        model: fallbackModel,
        readiness,
        projectorId: projector.id,
        requestedSupport: fallbackRequestedSupport,
        projectorCandidates: [projector],
      });
    if (
      readinessSupportsProjector
      && readiness.support.some((modality) => allowedSupport.includes(modality))
    ) {
      return true;
    }

    const hasDownloadedPath = typeof projector.localPath === 'string'
      && projector.localPath.trim().length > 0
      && (projector.lifecycleStatus === 'downloaded' || projector.lifecycleStatus === 'active');
    return metadata.selectedProjectorId === projector.id
      && hasDownloadedPath
      && fallbackRequestedSupport.some((modality) => allowedSupport.includes(modality));
  }

  private filterProjectorMetadataMergeForChatModalities(
    metadata: ProjectorMetadataMerge,
    model: ModelMetadata,
    options: ProjectorMetadataFilterOptions = {},
  ): ProjectorMetadataMerge {
    const effectiveSupport = resolveEffectiveActiveVariantNativeSupport(model);
    const activeVariant = resolveActiveModelVariant(model);
    const hasAuthoritativeEmptyProjectorCandidates = Array.isArray(metadata.projectorCandidates)
      && metadata.projectorCandidates.length === 0;
    const hasExplicitEffectiveModalities = Array.isArray(activeVariant?.chatModalities)
      || Array.isArray(model.chatModalities);
    const requestedSupport = (['vision', 'audio'] as const).filter((modality) => (
      hasExplicitEffectiveModalities
        ? modelExplicitlySupportsActiveVariantModality(model, modality)
        : effectiveSupport[modality]
    ));
    if (requestedSupport.length === 0) {
      return {
        projectorCandidates: hasAuthoritativeEmptyProjectorCandidates ? [] : undefined,
        selectedProjectorId: undefined,
        multimodalReadiness: undefined,
      };
    }

    const projectorCandidates = metadata.projectorCandidates?.filter((projector) => {
      const artifactSupport = this.resolveProjectorArtifactSupport(
        projector.id,
        options.artifactRequirements,
      );
      if (artifactSupport !== undefined) {
        return artifactSupport.some((modality) => requestedSupport.includes(modality));
      }

      if (!options.fallbackProjectorIds?.has(projector.id)) {
        return true;
      }

      return this.fallbackProjectorMatchesActiveModalities(
        projector,
        metadata,
        options.fallbackModel,
        requestedSupport,
      );
    });
    const filteredProjectorCandidates = projectorCandidates && projectorCandidates.length > 0
      ? projectorCandidates
      : hasAuthoritativeEmptyProjectorCandidates
        ? []
        : undefined;
    const candidateIds = new Set((filteredProjectorCandidates ?? []).map((projector) => projector.id));
    const selectedProjectorId = metadata.selectedProjectorId
      && candidateIds.has(metadata.selectedProjectorId)
      ? metadata.selectedProjectorId
      : undefined;
    const normalizedReadiness = metadata.multimodalReadiness
      ? normalizeMultimodalReadinessState(metadata.multimodalReadiness)
      : undefined;
    const readinessProjectorId = selectedProjectorId
      ?? (normalizedReadiness?.projectorId && candidateIds.has(normalizedReadiness.projectorId)
        ? normalizedReadiness.projectorId
        : undefined);
    const readinessModel: ModelMetadata = {
      ...model,
      projectorCandidates: filteredProjectorCandidates,
      selectedProjectorId,
      multimodalReadiness: normalizedReadiness,
    };
    const multimodalReadiness = isMultimodalReadinessReusableForModel({
      model: readinessModel,
      readiness: normalizedReadiness,
      projectorId: readinessProjectorId,
      requestedSupport,
      projectorCandidates: filteredProjectorCandidates,
    })
      ? normalizedReadiness
      : undefined;

    return {
      projectorCandidates: filteredProjectorCandidates,
      selectedProjectorId,
      multimodalReadiness,
    };
  }

  private remapMultimodalReadiness(
    modelId: string,
    readiness: MultimodalReadinessState | undefined,
    candidateIds: Set<string>,
    localToRemoteProjectorIds: Map<string, string>,
    selectedProjectorId?: string,
    blockedSourceProjectorIds: Set<string> = new Set(),
    blockedResolvedProjectorIds: Set<string> = blockedSourceProjectorIds,
  ): MultimodalReadinessState | undefined {
    if (!readiness || readiness.modelId !== modelId) {
      return undefined;
    }

    if (!readiness.projectorId) {
      return readiness;
    }

    if (blockedSourceProjectorIds.has(readiness.projectorId)) {
      return undefined;
    }

    const projectorId = localToRemoteProjectorIds.get(readiness.projectorId)
      ?? readiness.projectorId;

    if (blockedResolvedProjectorIds.has(projectorId)) {
      return undefined;
    }

    if (!candidateIds.has(projectorId)) {
      return undefined;
    }

    if (selectedProjectorId && projectorId !== selectedProjectorId) {
      return undefined;
    }

    return projectorId === readiness.projectorId
      ? readiness
      : { ...readiness, projectorId };
  }

  private readinessIncludesModality(
    readiness: MultimodalReadinessState | undefined,
    modality: Exclude<ModelChatModality, 'text'>,
  ): boolean {
    return readiness?.support.includes(modality) === true
      || readiness?.requestedSupport?.includes(modality) === true;
  }

  private modelArtifactsRequireInput(
    model: Pick<ModelMetadata, 'artifacts'>,
    input: 'image' | 'audio',
  ): boolean {
    return model.artifacts?.some((artifact) => (
      artifact.kind === 'multimodal_projector' && artifact.requiredFor.includes(input)
    )) === true;
  }

  private hasAudioEvidence(model: ModelMetadata): boolean {
    const hasExplicitAudioModality = modelExplicitlySupportsActiveVariantModality(model, 'audio');
    const effectiveProjectorCandidates = getEffectiveActiveVariantProjectorCandidates(model);
    const hasProjectorPathEvidence = effectiveProjectorCandidates.length > 0
      || getEffectiveActiveVariantSelectedProjectorId(model, effectiveProjectorCandidates) !== undefined;
    const hasAudioCapabilityWithRuntimePath = model.inputCapabilities?.declared.audio === 'supported'
      && hasProjectorPathEvidence;

    return hasExplicitAudioModality
      || hasAudioCapabilityWithRuntimePath
      || this.modelArtifactsRequireInput(model, 'audio')
      || this.readinessIncludesModality(model.multimodalReadiness, 'audio');
  }

  private hasLocalAudioRuntimeMetadata(
    localModel: ModelMetadata,
    projectorMetadataPatch: ProjectorMetadataMerge,
  ): boolean {
    if (!this.hasAudioEvidence(localModel)) {
      return false;
    }

    const mergedProjectorCandidates = projectorMetadataPatch.projectorCandidates ?? [];
    const mergedProjectorIds = new Set(mergedProjectorCandidates.map((projector) => projector.id));
    const effectiveSupport = resolveEffectiveActiveVariantNativeSupport(localModel);
    if (!effectiveSupport.audio) {
      return false;
    }

    const requestedSupport = (['vision', 'audio'] as const).filter((modality) => effectiveSupport[modality]);
    const readiness = projectorMetadataPatch.multimodalReadiness
      ? normalizeMultimodalReadinessState(projectorMetadataPatch.multimodalReadiness)
      : undefined;
    const expectedReadinessProjectorId = projectorMetadataPatch.selectedProjectorId
      ?? readiness?.projectorId;
    if (
      readiness?.status === 'ready'
      && readiness.support.includes('audio')
      && typeof readiness.projectorId === 'string'
      && mergedProjectorIds.has(readiness.projectorId)
      && isMultimodalReadinessReusableForModel({
        model: localModel,
        readiness,
        projectorId: expectedReadinessProjectorId,
        requestedSupport,
        projectorCandidates: mergedProjectorCandidates,
      })
    ) {
      return true;
    }

    if (localModel.artifacts?.some((artifact) => {
      const candidate = mergedProjectorCandidates.find((projector) => projector.id === artifact.id);
      return artifact.kind === 'multimodal_projector'
        && artifact.requiredFor.includes('audio')
        && artifact.installState === 'installed'
        && typeof artifact.localPath === 'string'
        && artifact.localPath.trim().length > 0
        && candidate !== undefined
        && projectorArtifactMatchesCandidate(artifact, candidate);
    }) === true) {
      return true;
    }

    if (
      !modelExplicitlySupportsActiveVariantModality(localModel, 'audio')
      || !projectorMetadataPatch.selectedProjectorId
    ) {
      return false;
    }

    const selectedProjector = mergedProjectorCandidates.find((projector) => (
      projector.id === projectorMetadataPatch.selectedProjectorId
    ));
    return typeof selectedProjector?.localPath === 'string'
      && selectedProjector.localPath.trim().length > 0
      && (selectedProjector.lifecycleStatus === 'downloaded' || selectedProjector.lifecycleStatus === 'active');
  }

  private mergeChatModalitiesPreservingLocalNative(
    remoteModel: ModelMetadata,
    localModel: ModelMetadata,
    options: {
      canUseLocalFallback: boolean;
      preserveLocalVision: boolean;
      preserveLocalAudio: boolean;
    },
  ): ModelMetadata['chatModalities'] {
    const modalities = new Set<ModelChatModality>();
    const baseModalities = remoteModel.chatModalities
      ? resolveModelChatModalities(remoteModel)
      : options.canUseLocalFallback ? localModel.chatModalities : undefined;

    for (const modality of baseModalities ?? []) {
      modalities.add(modality);
    }

    // Preserve repository-wide vision only when it belongs to the repository
    // baseline. Explicit active-variant vision is merged into that variant
    // separately so it cannot widen sibling variants through parent fallback.
    if (options.preserveLocalVision && localModel.chatModalities?.includes('vision') === true) {
      modalities.add('vision');
    }

    if (options.preserveLocalAudio) {
      modalities.add('audio');
    }

    if ((modalities.has('vision') || modalities.has('audio')) && !modalities.has('text')) {
      modalities.add('text');
    }

    const orderedModalities = (['text', 'vision', 'audio'] as const)
      .filter((modality) => modalities.has(modality));

    return orderedModalities.length > 0 ? orderedModalities : undefined;
  }

  private mergeActiveLocalVariantMetadata(
    remoteModel: ModelMetadata,
    localModel: ModelMetadata,
    canUseLocalFallback: boolean,
  ): ModelMetadata['variants'] {
    if (!canUseLocalFallback) {
      return remoteModel.variants;
    }

    const localActiveVariant = resolveActiveModelVariant(localModel);
    if (!localActiveVariant) {
      return remoteModel.variants;
    }

    const remoteActiveVariantKeys = getEffectiveActiveVariantKeys(remoteModel);
    const localActiveVariantKeys = new Set([
      localActiveVariant.variantId,
      localActiveVariant.fileName,
    ]);
    if (
      remoteActiveVariantKeys.size === 0
      || ![...remoteActiveVariantKeys].some((key) => localActiveVariantKeys.has(key))
    ) {
      return remoteModel.variants;
    }

    const remoteActiveVariant = resolveActiveModelVariant(remoteModel);
    const remoteEffectiveProjectorCandidates = Array.isArray(remoteActiveVariant?.projectorCandidates)
      ? remoteActiveVariant.projectorCandidates
      : remoteModel.projectorCandidates;
    const hasAuthoritativeEmptyProjectorCandidates = Array.isArray(remoteEffectiveProjectorCandidates)
      && remoteEffectiveProjectorCandidates.length === 0;
    if (remoteActiveVariant && hasAuthoritativeEmptyProjectorCandidates) {
      const mergedActiveVariant: ModelVariant = {
        ...localActiveVariant,
        ...remoteActiveVariant,
        size: remoteActiveVariant.size ?? localActiveVariant.size,
        sha256: remoteActiveVariant.sha256 ?? localActiveVariant.sha256,
        ramFit: remoteActiveVariant.ramFit ?? localActiveVariant.ramFit,
        ramFitConfidence: remoteActiveVariant.ramFitConfidence ?? localActiveVariant.ramFitConfidence,
        isLocal: remoteActiveVariant.isLocal ?? localActiveVariant.isLocal,
        // A complete repository tree with no projector files owns projector
        // identity for every variant, even when the fresh variant has no
        // explicit modality metadata of its own.
        projectorCandidates: [],
        selectedProjectorId: undefined,
      };

      return remoteModel.variants?.map((variant) => (
        variant === remoteActiveVariant ? mergedActiveVariant : variant
      ));
    }

    if (remoteActiveVariant && Array.isArray(remoteActiveVariant.chatModalities)) {
      const remoteVariantSupportsVision = remoteActiveVariant.chatModalities.includes('vision');
      const canReuseLocalVisionMetadata = remoteVariantSupportsVision
        && (
          !Array.isArray(localActiveVariant.chatModalities)
          || localActiveVariant.chatModalities.includes('vision')
        );
      const mergedActiveVariant: ModelVariant = {
        ...localActiveVariant,
        ...remoteActiveVariant,
        size: remoteActiveVariant.size ?? localActiveVariant.size,
        sha256: remoteActiveVariant.sha256 ?? localActiveVariant.sha256,
        ramFit: remoteActiveVariant.ramFit ?? localActiveVariant.ramFit,
        ramFitConfidence: remoteActiveVariant.ramFitConfidence ?? localActiveVariant.ramFitConfidence,
        isLocal: remoteActiveVariant.isLocal ?? localActiveVariant.isLocal,
        // Fresh explicit catalog modalities own the native boundary. Projector
        // runtime state is reconciled separately, so stale local native fields
        // must not make the variant win dedupe and change modality scope.
        chatModalities: remoteActiveVariant.chatModalities,
        artifactRole: remoteActiveVariant.artifactRole,
        visionSource: remoteVariantSupportsVision
          ? remoteActiveVariant.visionSource ?? (
            canReuseLocalVisionMetadata ? localActiveVariant.visionSource : undefined
          )
          : undefined,
        visionConfidence: remoteVariantSupportsVision
          ? remoteActiveVariant.visionConfidence ?? (
            canReuseLocalVisionMetadata ? localActiveVariant.visionConfidence : undefined
          )
          : undefined,
        projectorCandidates: remoteActiveVariant.projectorCandidates,
        selectedProjectorId: remoteActiveVariant.selectedProjectorId,
      };

      return remoteModel.variants?.map((variant) => (
        variant === remoteActiveVariant ? mergedActiveVariant : variant
      ));
    }

    return dedupeModelVariantsByIdentity(
      [...(remoteModel.variants ?? []), localActiveVariant],
      {
        activeVariantId: remoteModel.activeVariantId ?? localModel.activeVariantId,
        resolvedFileName: remoteModel.resolvedFileName ?? localModel.resolvedFileName,
      },
    );
  }

  private mergeModelWithRegistry(
    remoteModel?: ModelMetadata,
    memoryFitContext: CatalogMemoryFitContext | null = this.getRememberedMemoryFitContext(),
  ): ModelMetadata | undefined {
    if (!remoteModel) {
      return undefined;
    }

    const localModel = registry.getModel(remoteModel.id);
    remoteModel = this.sanitizeCachedCatalogModelResolvedFile(remoteModel, localModel);
    if (!localModel) {
      // Search results and model snapshots are cached in memory (and persisted), but the local
      // registry is not. When a user offloads/deletes a model, cached results can still contain
      // stale "downloaded" runtime fields (localPath, lifecycleStatus, progress).
      // Clear these fields when the registry entry is missing so UI reflects the deletion without
      // requiring a forced network refresh.
      const needsRuntimeReset = (
        remoteModel.lifecycleStatus !== LifecycleStatus.AVAILABLE
        || typeof remoteModel.localPath === 'string'
        || typeof remoteModel.downloadedAt === 'number'
        || typeof remoteModel.downloadIntegrity === 'object'
        || remoteModel.thinkingCapability !== undefined
        || remoteModel.thinkingProbeBlocked !== undefined
        || remoteModel.downloadProgress > 0
        || typeof remoteModel.resumeData === 'string'
        || typeof remoteModel.downloadErrorAt === 'number'
        || typeof remoteModel.downloadErrorCode === 'string'
        || typeof remoteModel.downloadErrorMessage === 'string'
        || typeof remoteModel.selectedProjectorId === 'string'
        || remoteModel.multimodalReadiness !== undefined
        || (remoteModel.projectorCandidates?.some((projector) => (
          typeof projector.localPath === 'string'
          || projector.lifecycleStatus !== 'available'
          || projector.matchStatus === 'failed'
          || projector.matchStatus === 'user_selected'
        )) ?? false)
      );

      const sanitized = needsRuntimeReset
        ? sanitizeCatalogModelRuntimeState(remoteModel)
        : remoteModel;

      return this.withResolvedMemoryFit(sanitized, memoryFitContext);
    }

    // Anonymous snapshots of restricted repositories have no file metadata.
    // Their placeholder URL must never replace a downloaded file's identity:
    // doing so detaches its adapters and invalidates native receipts on restart.
    const redacted = remoteModel.accessState === ModelAccessState.AUTH_REQUIRED
      && !remoteModel.resolvedFileName && !remoteModel.hfRevision && !remoteModel.activeVariantId
      && !remoteModel.sha256 && remoteModel.size === null && !remoteModel.variants?.length
      && remoteModel.downloadUrl === buildHuggingFaceResolveUrl(remoteModel.id, 'model.gguf', undefined);
    if (redacted && localModel.localPath
      && (localModel.lifecycleStatus === LifecycleStatus.DOWNLOADED
        || localModel.lifecycleStatus === LifecycleStatus.ACTIVE)) {
      return this.withResolvedMemoryFit({
        ...localModel,
        accessState: remoteModel.accessState,
        isGated: remoteModel.isGated || localModel.isGated,
      }, memoryFitContext);
    }

    remoteModel = applyModelVariantSelectionIfAvailable(remoteModel, localModel, {
      // Catalog merges must remain conservative: if a fresh catalog payload selects a
      // same-size different file and the previous local record has no explicit
      // variant id, keep the remote identity so compatibility checks can clear stale
      // downloaded state. Exact catalog variant matches with distinct identity can
      // still preserve legacy downloaded non-default variants.
      allowResolvedFileNameFallback: false,
    });

    const {
      remoteSha256,
      localVerifiedSha256,
      canUseLocalVerifiedMetadata,
      canPreserveDownloadIntegrity,
      shouldResetLocalDownloadState,
    } = resolveVerifiedLocalShaCompatibility(localModel, {
      sha256: remoteModel.sha256,
      resolvedFileName: remoteModel.resolvedFileName,
      size: remoteModel.size,
    });
    const localHasVerifiedSize = canUseLocalVerifiedMetadata;
    const allowLocalVerifiedDerivedMetadata = !shouldResetLocalDownloadState
      && (localHasVerifiedSize || localModel.metadataTrust !== 'verified_local');
    const localDownloadStatePatch = getCompatibleLocalDownloadStatePatch(localModel, {
      shouldResetLocalDownloadState,
      canPreserveDownloadIntegrity,
    });
    const {
      maxContextTokens,
      hasVerifiedContextWindow,
    } = this.resolveMergedContextWindowMetadata(remoteModel, localModel, allowLocalVerifiedDerivedMetadata);
    const resolvedSize = localHasVerifiedSize
      ? localModel.size ?? remoteModel.size
      : remoteModel.size ?? (allowLocalVerifiedDerivedMetadata ? localModel.size : null);
    const fallbackLocalMetadataTrust = localModel.metadataTrust === 'verified_local'
      ? undefined
      : localModel.metadataTrust;
    const metadataTrust = localHasVerifiedSize
      ? localModel.metadataTrust
      : remoteModel.metadataTrust ?? fallbackLocalMetadataTrust;
    const gguf = remoteModel.gguf || (allowLocalVerifiedDerivedMetadata ? localModel.gguf : undefined)
      ? localHasVerifiedSize
        ? {
          ...(remoteModel.gguf ?? {}),
          ...(localModel.gguf ?? {}),
        }
        : {
          ...(allowLocalVerifiedDerivedMetadata ? (localModel.gguf ?? {}) : {}),
          ...(remoteModel.gguf ?? {}),
        }
      : undefined;
    const projectorMetadataPatch = this.mergeProjectorMetadataWithLocalState(
      remoteModel,
      localModel,
      shouldResetLocalDownloadState,
    );
    const remoteHasVisionEvidence = resolveEffectiveActiveVariantNativeSupport(remoteModel).vision
      || this.modelArtifactsRequireInput(remoteModel, 'image')
      || this.readinessIncludesModality(remoteModel.multimodalReadiness, 'vision')
      || remoteModel.visionSource !== undefined;
    const remoteHasAudioEvidence = this.hasAudioEvidence(remoteModel);
    const remoteExplicitlyExcludesVision = Array.isArray(remoteModel.chatModalities)
      && remoteModel.chatModalities.some((modality) => modality !== 'text')
      && !remoteModel.chatModalities.includes('vision');
    const remoteExplicitlyExcludesAudio = Array.isArray(remoteModel.chatModalities)
      && remoteModel.chatModalities.some((modality) => modality !== 'text')
      && !remoteModel.chatModalities.includes('audio');
    const localEffectiveNativeSupport = resolveEffectiveActiveVariantNativeSupport(localModel);
    const shouldPreserveLocalVisionMetadata = !shouldResetLocalDownloadState
      && !remoteHasVisionEvidence
      && !remoteExplicitlyExcludesVision
      && localEffectiveNativeSupport.vision;
    const shouldPreserveLocalAudioMetadata = !shouldResetLocalDownloadState
      && !remoteHasAudioEvidence
      && !remoteExplicitlyExcludesAudio
      && this.hasLocalAudioRuntimeMetadata(localModel, projectorMetadataPatch);
    const canUseLocalNativeFallback = !shouldResetLocalDownloadState;
    const chatModalities = this.mergeChatModalitiesPreservingLocalNative(remoteModel, localModel, {
      canUseLocalFallback: canUseLocalNativeFallback,
      preserveLocalVision: shouldPreserveLocalVisionMetadata,
      preserveLocalAudio: shouldPreserveLocalAudioMetadata,
    });
    const nativeVariants = this.mergeActiveLocalVariantMetadata(
      remoteModel,
      localModel,
      canUseLocalNativeFallback,
    );
    const remoteProjectorIds = new Set(
      getEffectiveActiveVariantProjectorCandidates(remoteModel).map((projector) => projector.id),
    );
    const fallbackProjectorIds = new Set(getEffectiveActiveVariantProjectorCandidates(localModel)
      .map((projector) => projector.id)
      .filter((projectorId) => !remoteProjectorIds.has(projectorId)));
    const remoteSpeculativeDrafts = remoteModel.artifacts?.filter((artifact) => (
      isManagedCompanionArtifact(artifact)
    )) ?? [];
    const remoteSpeculativeDraftIds = new Set(
      remoteSpeculativeDrafts.map((artifact) => artifact.id),
    );
    const localSpeculativeDrafts = shouldResetLocalDownloadState
      ? undefined
      : localModel.artifacts?.filter((artifact) => (
          isManagedCompanionArtifact(artifact)
          && (artifact.kind !== 'speculative_draft' || remoteSpeculativeDraftIds.size === 0 || remoteSpeculativeDraftIds.has(artifact.id))
        ));
    const speculativeDraftArtifacts = mergeModelArtifacts(
      remoteSpeculativeDrafts,
      localSpeculativeDrafts,
      { preservePersistedRuntimeState: true, preservePersistedCompanionSelection: true },
    );
    const mergedCatalogArtifacts = [
      ...(remoteModel.artifacts?.filter((artifact) => !isManagedCompanionArtifact(artifact)) ?? []),
      ...speculativeDraftArtifacts,
    ];
    const artifactRequirements = [
      ...(remoteModel.artifacts?.filter((artifact) => !isManagedCompanionArtifact(artifact)) ?? []),
      ...(localModel.artifacts?.filter((artifact) => !isManagedCompanionArtifact(artifact)) ?? []),
      ...speculativeDraftArtifacts,
    ];
    const filteredProjectorMetadataPatch = this.filterProjectorMetadataMergeForChatModalities(
      projectorMetadataPatch,
      {
        ...remoteModel,
        artifacts: artifactRequirements.length > 0 ? artifactRequirements : undefined,
        chatModalities,
        variants: nativeVariants,
        ...projectorMetadataPatch,
      },
      {
        artifactRequirements,
        fallbackModel: localModel,
        fallbackProjectorIds,
      },
    );
    const shouldPreserveLocalNativeMetadata = shouldPreserveLocalVisionMetadata || shouldPreserveLocalAudioMetadata;
    const artifactRole = shouldPreserveLocalNativeMetadata
      ? localModel.artifactRole ?? remoteModel.artifactRole
      : remoteModel.artifactRole ?? (canUseLocalNativeFallback ? localModel.artifactRole : undefined);
    const canUseLocalVisionFallback = canUseLocalNativeFallback
      && !remoteExplicitlyExcludesVision
      && localEffectiveNativeSupport.vision;
    const candidateVisionSource = shouldPreserveLocalVisionMetadata
      ? localModel.visionSource ?? remoteModel.visionSource
      : remoteModel.visionSource ?? (canUseLocalVisionFallback ? localModel.visionSource : undefined);
    const candidateVisionConfidence = shouldPreserveLocalVisionMetadata
      ? localModel.visionConfidence ?? remoteModel.visionConfidence
      : remoteModel.visionConfidence ?? (canUseLocalVisionFallback ? localModel.visionConfidence : undefined);
    const mergedEffectiveNativeSupport = resolveEffectiveActiveVariantNativeSupport({
      ...remoteModel,
      chatModalities,
      variants: nativeVariants,
      ...filteredProjectorMetadataPatch,
    });
    const visionSource = mergedEffectiveNativeSupport.vision
      ? candidateVisionSource
      : undefined;
    const visionConfidence = mergedEffectiveNativeSupport.vision
      ? candidateVisionConfidence
      : undefined;
    const memoryFitModel = {
      ...remoteModel,
      size: resolvedSize,
      resolvedFileName: remoteModel.resolvedFileName ?? localModel.resolvedFileName,
      variants: nativeVariants,
      artifacts: artifactRequirements.length > 0 ? artifactRequirements : undefined,
      speculativeDecoding: remoteModel.speculativeDecoding ?? localModel.speculativeDecoding,
      projectorCandidates: filteredProjectorMetadataPatch.projectorCandidates,
      selectedProjectorId: filteredProjectorMetadataPatch.selectedProjectorId,
    };
    const resolvedMemoryFit = resolveMemoryFitSummary({ size: resolvedSize, metadataTrust, gguf }, memoryFitContext, {
      projectorSizeBytes: this.resolveActiveVariantProjectorMemoryFitSizeBytes(memoryFitModel),
      speculativeDraftSizeBytes: getSpeculativeDraftMemoryFitSizeBytes(memoryFitModel, {
        enabledOverride: getModelLoadParametersForModel(remoteModel.id).mtpEnabled,
      }),
    });
    const fitsInRam = resolvedMemoryFit?.fitsInRam
      ?? remoteModel.fitsInRam
      ?? (allowLocalVerifiedDerivedMetadata ? localModel.fitsInRam : null);
    const memoryFitDecision = resolvedMemoryFit?.decision
      ?? remoteModel.memoryFitDecision
      ?? (allowLocalVerifiedDerivedMetadata ? localModel.memoryFitDecision : undefined);
    const memoryFitConfidence = resolvedMemoryFit?.confidence
      ?? remoteModel.memoryFitConfidence
      ?? (allowLocalVerifiedDerivedMetadata ? localModel.memoryFitConfidence : undefined);
    const variants = this.withActiveVariantResolvedMemoryFit(
      nativeVariants,
      remoteModel.activeVariantId ?? remoteModel.resolvedFileName,
      resolvedMemoryFit,
    );

    return normalizePersistedModelMetadata({
      ...remoteModel,
      ...localDownloadStatePatch,
      roleEvidence: mergeModelRoleEvidence(remoteModel.roleEvidence, localModel.roleEvidence),
      // Native receipts belong to the current registry record, never a catalog
      // snapshot. The normalizer below retains only the final exact file identity.
      roleValidation: localModel.roleValidation,
      thinkingCapability: shouldResetLocalDownloadState ? undefined : localModel.thinkingCapability,
      thinkingProbeBlocked: shouldResetLocalDownloadState ? undefined : localModel.thinkingProbeBlocked,
      decisionOnly: remoteModel.decisionOnly?.source === 'gguf' ? remoteModel.decisionOnly : localModel.decisionOnly,
      size: resolvedSize,
      hfRevision: remoteModel.hfRevision ?? localModel.hfRevision,
      resolvedFileName: remoteModel.resolvedFileName ?? localModel.resolvedFileName,
      localPath: shouldResetLocalDownloadState ? undefined : localModel.localPath,
      downloadedAt: shouldResetLocalDownloadState ? undefined : localModel.downloadedAt,
      lastModifiedAt: remoteModel.lastModifiedAt ?? localModel.lastModifiedAt,
      sha256: remoteSha256 ?? (localHasVerifiedSize ? localVerifiedSha256 : undefined),
      downloadIntegrity: canPreserveDownloadIntegrity ? localModel.downloadIntegrity : undefined,
      metadataTrust,
      gguf,
      fitsInRam,
      memoryFitDecision,
      memoryFitConfidence,
      variants,
      artifacts: mergedCatalogArtifacts.length > 0 ? mergedCatalogArtifacts : undefined,
      speculativeDecoding: remoteModel.speculativeDecoding
        ?? (shouldResetLocalDownloadState ? undefined : localModel.speculativeDecoding),
      accessState: remoteModel.accessState,
      isGated: remoteModel.isGated,
      isPrivate: remoteModel.isPrivate,
      lifecycleStatus: shouldResetLocalDownloadState ? LifecycleStatus.AVAILABLE : localModel.lifecycleStatus,
      downloadProgress: shouldResetLocalDownloadState ? 0 : localModel.downloadProgress,
      resumeData: shouldResetLocalDownloadState ? undefined : localModel.resumeData,
      downloadErrorAt: shouldResetLocalDownloadState ? undefined : localModel.downloadErrorAt,
      downloadErrorCode: shouldResetLocalDownloadState ? undefined : localModel.downloadErrorCode,
      downloadErrorMessage: shouldResetLocalDownloadState ? undefined : localModel.downloadErrorMessage,
      maxContextTokens,
      hasVerifiedContextWindow,
      parameterSizeLabel: remoteModel.parameterSizeLabel ?? localModel.parameterSizeLabel,
      pipelineTag: remoteModel.pipelineTag ?? localModel.pipelineTag,
      modelType: remoteModel.modelType ?? localModel.modelType,
      architectures: remoteModel.architectures ?? localModel.architectures,
      baseModels: remoteModel.baseModels ?? localModel.baseModels,
      license: remoteModel.license ?? localModel.license,
      languages: remoteModel.languages ?? localModel.languages,
      datasets: remoteModel.datasets ?? localModel.datasets,
      quantizedBy: remoteModel.quantizedBy ?? localModel.quantizedBy,
      modelCreator: remoteModel.modelCreator ?? localModel.modelCreator,
      downloads: remoteModel.downloads ?? localModel.downloads ?? null,
      likes: remoteModel.likes ?? localModel.likes ?? null,
      tags: remoteModel.tags ?? localModel.tags,
      description: remoteModel.description ?? localModel.description,
      chatModalities,
      artifactRole,
      visionSource,
      visionConfidence,
      ...filteredProjectorMetadataPatch,
    });
  }

  private clearAudioProjectorArtifactsAfterAuthoritativeTreeMiss(
    artifacts: ModelMetadata['artifacts'],
  ): ModelMetadata['artifacts'] {
    if (!artifacts) {
      return undefined;
    }

    const sanitizedArtifacts = artifacts.flatMap((artifact) => {
      if (artifact.kind !== 'multimodal_projector') {
        return [artifact];
      }

      const requiredFor = artifact.requiredFor.filter((input) => input !== 'audio');
      return requiredFor.length > 0 ? [{ ...artifact, requiredFor }] : [];
    });

    return sanitizedArtifacts.length > 0 ? sanitizedArtifacts : undefined;
  }

  private preserveAuthoritativeEmptyProjectorResult(
    model: ModelMetadata,
    isAuthoritativeEmpty: boolean,
    authoritativeChatModalities?: ModelMetadata['chatModalities'],
  ): ModelMetadata {
    if (!isAuthoritativeEmpty) {
      return model;
    }

    const activeVariant = resolveActiveModelVariant(model);
    const variants = activeVariant
      ? model.variants?.map((variant) => (
          variant.variantId === activeVariant.variantId || variant.fileName === activeVariant.fileName
            ? {
                ...variant,
                ...(authoritativeChatModalities ? { chatModalities: authoritativeChatModalities } : null),
                projectorCandidates: [],
                selectedProjectorId: undefined,
              }
            : variant
        ))
      : model.variants;

    return {
      ...model,
      ...(authoritativeChatModalities ? { chatModalities: authoritativeChatModalities } : null),
      variants,
      artifacts: model.artifacts?.filter((artifact) => artifact.kind !== 'multimodal_projector'),
      projectorCandidates: [],
      selectedProjectorId: undefined,
      multimodalReadiness: undefined,
    };
  }

  private resolveMergedContextWindowMetadata(
    remoteModel: ModelMetadata,
    localModel: ModelMetadata,
    allowLocalVerifiedContextWindow: boolean,
  ): Pick<ModelMetadata, 'maxContextTokens' | 'hasVerifiedContextWindow'> {
    const remoteHasVerifiedContextWindow = remoteModel.hasVerifiedContextWindow === true;
    const localHasVerifiedContextWindow = allowLocalVerifiedContextWindow && localModel.hasVerifiedContextWindow === true;

    if (remoteHasVerifiedContextWindow) {
      return {
        maxContextTokens: remoteModel.maxContextTokens ?? localModel.maxContextTokens,
        hasVerifiedContextWindow: true,
      };
    }

    if (localHasVerifiedContextWindow) {
      return {
        maxContextTokens: localModel.maxContextTokens ?? remoteModel.maxContextTokens,
        hasVerifiedContextWindow: true,
      };
    }

    return {
      maxContextTokens: resolveMergedMaxContextTokens(
        remoteModel.maxContextTokens,
        allowLocalVerifiedContextWindow ? localModel.maxContextTokens : undefined,
      ),
      hasVerifiedContextWindow: false,
    };
  }

  private syncRegistryModelIfPresent(model: ModelMetadata): ModelMetadata {
    const mergedModel = this.mergeModelWithRegistry(model) ?? model;
    if (registry.getModel(model.id)) {
      registry.updateModel(mergedModel);
    }

    return mergedModel;
  }

  private cacheModelSnapshotsInMemory(
    models: ModelMetadata[],
    authScope: CatalogCacheAuthScope,
  ) {
    const scopedModels = authScope === 'anon'
      ? models.flatMap((model) => {
        const sanitized = this.sanitizeAnonymousSnapshotModel(model);
        return sanitized ? [sanitized] : [];
      })
      : models;
    const normalizedModels = scopedModels.map((model) => this.limitSnapshotModelVariants(
      // Anonymous sanitization already returns normalized metadata. Re-running
      // the full normalizer here duplicated capability inference on the JS
      // thread whenever catalog snapshots were refreshed.
      authScope === 'anon' ? model : normalizePersistedModelMetadata(model),
    ));
    normalizedModels.forEach((model) => {
      this.setModelSnapshotInMemory(this.buildModelSnapshotCacheKey(model.id, authScope), model);
    });
    this.pruneModelSnapshotCache();
  }

  private upsertModelSnapshots(
    models: ModelMetadata[],
    authScope: CatalogCacheAuthScope = 'anon',
  ) {
    const modelIdsToDelete: string[] = [];
    const sanitizedModels = authScope === 'anon'
      ? models.flatMap((model) => {
        const sanitized = this.sanitizeAnonymousSnapshotModel(model);
        if (!sanitized) {
          modelIdsToDelete.push(model.id);
          return [];
        }

        return [sanitized];
      })
      : models;

    if (modelIdsToDelete.length > 0) {
      modelIdsToDelete.forEach((modelId) => {
        this.modelSnapshotCache.delete(this.buildModelSnapshotCacheKey(modelId, authScope));
      });
      this.persistentCache.deleteModelSnapshots(modelIdsToDelete, authScope);
    }

    const normalizedModels = sanitizedModels.map((model) => this.limitSnapshotModelVariants(
      // sanitizeAnonymousSnapshotModel normalizes both public and redacted
      // anonymous records, so only authenticated snapshots need this pass.
      authScope === 'anon' ? model : normalizePersistedModelMetadata(model),
    ));
    if (normalizedModels.length === 0) {
      return;
    }

    this.cacheModelSnapshotsInMemory(normalizedModels, authScope);
    this.persistentCache.putModelSnapshots(normalizedModels, authScope);
  }

  private reconcileAnonymousModelVisibility(models: ModelMetadata[]): void {
    if (models.length === 0) {
      return;
    }

    this.upsertModelSnapshots(models, 'anon');
    this.reconcileAnonymousSearchCacheEntries(models);
    this.persistentCache.reconcileAnonymousSearchModels(models);
  }

  private reconcileAnonymousSearchCacheEntries(models: ModelMetadata[]): void {
    const replacements = new Map<string, ModelMetadata | null>();
    models.forEach((model) => {
      replacements.set(model.id, this.sanitizeAnonymousSnapshotModel(model));
    });

    if (replacements.size === 0) {
      return;
    }

    for (const [key, entry] of this.searchCache.entries()) {
      if (!key.startsWith('anon::')) {
        continue;
      }

      let didChange = false;
      const modelsForEntry = entry.result.models.flatMap((model) => {
        if (!replacements.has(model.id)) {
          return [model];
        }

        didChange = true;
        const replacement = replacements.get(model.id) ?? null;
        return replacement ? [this.toSearchResultModel(replacement)] : [];
      });

      if (didChange) {
        this.searchCache.set(key, {
          ...entry,
          result: {
            ...entry.result,
            models: modelsForEntry,
          },
        });
      }
    }
  }

  private limitSnapshotModelVariants(model: ModelMetadata): ModelMetadata {
    const variants = limitModelVariants(model.variants, {
      limit: CATALOG_SEARCH_VARIANT_LIMIT,
      includeFileNames: [model.resolvedFileName, model.activeVariantId],
      includeVariantIds: [model.activeVariantId],
    });

    if (variants === model.variants) {
      return model;
    }

    return normalizePersistedModelMetadata({
      ...model,
      variants,
    });
  }

  private sanitizeAnonymousSnapshotModel(model: ModelMetadata): ModelMetadata | null {
    return sanitizeAnonymousCatalogModel(model);
  }

  private async fetchHuggingFaceModelTree(
    repoId: string,
    revision: string | undefined,
    requestContext: CatalogRequestContext,
    authPolicy: RequestAuthPolicy,
    options?: FetchModelTreeOptions,
  ): Promise<HuggingFaceTreeResponse> {
    this.assertRequestContextIsCurrent(requestContext);
    this.assertRequestSignalIsCurrent(options?.signal);
    const expectedFileName = typeof options?.expectedFileName === 'string'
      ? options.expectedFileName.trim()
      : '';
    const allowTargetEarlyStop = options?.allowTargetEarlyStop !== false;
    const maxPages = typeof options?.maxPages === 'number' && Number.isFinite(options.maxPages)
      ? Math.max(1, Math.round(options.maxPages))
      : HF_TREE_PAGINATION_MAX_PAGES;
    const expectedFileNameCacheSegment = expectedFileName.length > 0
      ? `target:${encodeURIComponent(expectedFileName)}`
      : 'target:__none__';
    const targetEarlyStopCacheSegment = allowTargetEarlyStop ? 'target-stop:early' : 'target-stop:full';
    const treeCacheSegment = `${expectedFileNameCacheSegment}:${targetEarlyStopCacheSegment}:max-pages:${maxPages}`;
    const requestAuthScope = this.resolveRequestAuthScope(authPolicy, requestContext.authToken);

    return this.withInFlightDedup(
      this.treeRequestCache,
      this.buildRequestCacheKey(
        'tree',
        repoId,
        revision,
        requestContext,
        authPolicy,
        treeCacheSegment,
      ),
      async (sharedSignal) => {
        const span = performanceMonitor.startSpan('catalog.fetchHuggingFaceModelTree', {
          repoId,
          revision: revision ?? 'main',
          hasAuthToken: this.resolveRequestAuthScope(authPolicy, requestContext.authToken) === 'auth',
        });
        performanceMonitor.incrementCounter('catalog.fetchHuggingFaceModelTree.calls');

        let expectedTargetKnownIneligible = expectedFileName.length > 0
          && !isSupportedGgufFileName(expectedFileName);
        let nextCursor: string | null = buildHuggingFaceTreeUrl(repoId, revision);
        const visitedCursors = new Set<string>();
        const entries: HuggingFaceTreeEntry[] = [];
        let status = 200;
        let isComplete = true;
        let pageCount = 0;
        let outcome: 'success' | 'error' = 'success';
        let stopReason: HuggingFaceTreeStopReason = 'complete';
        let firstEligibleGgufPage: number | null = null;

        try {
          while (nextCursor !== null) {
            this.assertRequestSignalIsCurrent(sharedSignal);
            if (pageCount >= maxPages) {
              isComplete = false;
              stopReason = 'max_pages';
              break;
            }

            pageCount += 1;
            const requestedCursor = nextCursor;
            visitedCursors.add(requestedCursor);

            const { response, body } = await this.fetchCatalogJson<HuggingFaceTreeEntry[]>(requestedCursor, {
              headers: buildHeaders(authPolicy, requestContext.authToken),
              signal: sharedSignal,
            }, {
              requestContext,
            });
            status = response.status;
            this.assertRequestContextIsCurrent(requestContext);

            if (!response.ok) {
              if (
                entries.length === 0
                && (response.status === 401 || response.status === 403)
                && authPolicy === REQUEST_AUTH_POLICY.ANONYMOUS
                && requestContext.hasAuthToken
              ) {
                // Retry once with an auth token only when the repo proves it needs it.
                return this.fetchHuggingFaceModelTree(
                  repoId,
                  revision,
                  requestContext,
                  REQUEST_AUTH_POLICY.REQUIRED_AUTH,
                  { ...options, signal: sharedSignal },
                );
              }

              if (entries.length > 0) {
                if (process.env.NODE_ENV !== 'test') {
                  console.warn(
                    `[ModelCatalogService] Tree pagination stopped early for ${repoId}: ${response.status}`,
                  );
                }
                isComplete = false;
                stopReason = 'http_error';
                break;
              }

              return {
                entries: [],
                status: response.status,
                isComplete: false,
                stopReason: 'http_error',
              };
            }

            if (!Array.isArray(body)) {
              throw new ModelCatalogError('network', 'HF tree returned an invalid JSON payload');
            }
            const pageEntries = body;
            entries.push(...pageEntries);
            this.assertRequestContextIsCurrent(requestContext);

            const parsedNextCursor = parseNextCursor(
              typeof response.headers?.get === 'function'
                ? response.headers.get('link')
                : null,
            );
            const resolvedNextCursor = this.resolveNextCatalogCursor(
              requestedCursor,
              parsedNextCursor,
              visitedCursors,
            );

            if (parsedNextCursor && !resolvedNextCursor && !this.isTrustedHuggingFaceApiCursor(parsedNextCursor)) {
              isComplete = false;
              stopReason = 'invalid_cursor';
              break;
            }

            const targetMatch = expectedFileName.length > 0 && !expectedTargetKnownIneligible
              ? pageEntries.find((entry) => getFileName(entry) === expectedFileName)
              : undefined;
            if (targetMatch) {
              if (isEligibleGgufEntry(targetMatch)) {
                if (allowTargetEarlyStop) {
                  isComplete = resolvedNextCursor === null;
                  stopReason = 'target_found';
                  break;
                }
              } else {
                expectedTargetKnownIneligible = true;
              }
            }

            const canUseFallbackStop = allowTargetEarlyStop && (
              expectedFileName.length === 0 || expectedTargetKnownIneligible
            );

            if (canUseFallbackStop && firstEligibleGgufPage === null) {
              const firstGguf = pageEntries.find((entry) => isEligibleGgufEntry(entry));
              if (firstGguf) {
                firstEligibleGgufPage = pageCount;
              }
            }

            if (canUseFallbackStop) {
              const preferred = pageEntries.find((entry) => (
                isEligibleGgufEntry(entry) && isPreferredQuantFileName(getFileName(entry))
              ));
              if (preferred) {
                isComplete = resolvedNextCursor === null;
                stopReason = 'preferred_found';
                break;
              }

              if (
                firstEligibleGgufPage !== null
                && pageCount - firstEligibleGgufPage >= HF_TREE_PREFERRED_LOOKAHEAD_PAGES
              ) {
                isComplete = resolvedNextCursor === null;
                stopReason = 'lookahead';
                break;
              }
            }

            nextCursor = resolvedNextCursor;
          }

          return {
            entries,
            status,
            isComplete,
            stopReason,
          };
        } catch (error) {
          outcome = 'error';
          throw error;
        } finally {
          span.end({
            outcome,
            status,
            pages: pageCount,
            entries: entries.length,
            isComplete,
            stopReason,
          });
        }
      },
      {
        signal: options?.signal,
        authScope: requestAuthScope,
        authVersion: requestContext.authVersion,
      },
    );
  }

  private async fetchModelReadmeData(
    repoId: string,
    revision: string | undefined,
    requestContext: CatalogRequestContext,
    options?: { retryNotFoundWithAuth?: boolean; signal?: AbortSignal },
  ): Promise<ReadmeModelData | undefined> {
    this.assertRequestContextIsCurrent(requestContext);
    this.assertRequestSignalIsCurrent(options?.signal);
    const authPolicy = requestContext.hasAuthToken
      ? REQUEST_AUTH_POLICY.OPTIONAL_AUTH
      : REQUEST_AUTH_POLICY.ANONYMOUS;
    const retryNotFoundWithAuth = options?.retryNotFoundWithAuth === true;
    const requestAuthScope = this.resolveRequestAuthScope(authPolicy, requestContext.authToken);
    return this.withInFlightDedup(
      this.readmeRequestCache,
      this.buildRequestCacheKey(
        'readme',
        repoId,
        revision,
        requestContext,
        authPolicy,
        retryNotFoundWithAuth ? 'hidden-404-auth-retry' : 'default',
      ),
      async (sharedSignal) => {
        const readmeUrl = buildHuggingFaceRawUrl(repoId, 'README.md', revision);
        let readmeResponse = await this.fetchCatalogText(readmeUrl, {
          headers: buildHeaders(REQUEST_AUTH_POLICY.ANONYMOUS, requestContext.authToken),
          signal: sharedSignal,
        }, {
          requestContext,
        });
        let { response, body: markdown } = readmeResponse;
        this.assertRequestContextIsCurrent(requestContext);

        if (
          !response.ok
          && (
            response.status === 401
            || response.status === 403
            || (response.status === 404 && retryNotFoundWithAuth)
          )
          && requestContext.hasAuthToken
        ) {
          readmeResponse = await this.fetchCatalogText(readmeUrl, {
            headers: buildHeaders(REQUEST_AUTH_POLICY.REQUIRED_AUTH, requestContext.authToken),
            signal: sharedSignal,
          }, {
            requestContext,
          });
          ({ response, body: markdown } = readmeResponse);
          this.assertRequestContextIsCurrent(requestContext);
        }

        if (!response.ok) {
          return undefined;
        }

        if (markdown === undefined) {
          return undefined;
        }
        this.assertRequestContextIsCurrent(requestContext);
        const readmeData = extractReadmeData(markdown);
        return (
          readmeData.description
          || readmeData.cardData
          || typeof readmeData.maxContextTokens === 'number'
        )
          ? readmeData
          : undefined;
      },
      {
        signal: options?.signal,
        authScope: requestAuthScope,
        authVersion: requestContext.authVersion,
      },
    );
  }

  private async probeResolvedModelAccess(
    model: Pick<ModelMetadata, 'id' | 'resolvedFileName' | 'hfRevision' | 'accessState' | 'isGated' | 'isPrivate'>,
    requestContext: CatalogRequestContext,
    options: { signal?: AbortSignal } = {},
  ): Promise<ModelAccessState | null> {
    this.assertRequestContextIsCurrent(requestContext);
    this.assertRequestSignalIsCurrent(options.signal);
    const resolvedFileName = model.resolvedFileName;
    if (!requestContext.authToken || !resolvedFileName) {
      return null;
    }

    const cacheKey = this.buildRequestCacheKey(
      'probe',
      model.id,
      model.hfRevision,
      requestContext,
      REQUEST_AUTH_POLICY.REQUIRED_AUTH,
      model.resolvedFileName,
    );
    const cachedState = this.getCachedResolvedFileProbeState(cacheKey);
    if (cachedState !== undefined) {
      return cachedState;
    }

    return this.withInFlightDedup(
      this.resolvedFileProbeCache,
      cacheKey,
      async (sharedSignal) => {
        const probeUrl = buildHuggingFaceResolveUrl(
          model.id,
          resolvedFileName,
          model.hfRevision,
        );
        const cacheResolvedProbeState = (state: ModelAccessState | null): ModelAccessState | null => {
          this.assertRequestContextIsCurrent(requestContext);
          this.assertRequestSignalIsCurrent(sharedSignal);
          if (state === ModelAccessState.AUTHORIZED && this.isAuthRestrictedModel(model)) {
            this.resolvedFileProbeStateCache.delete(cacheKey);
            return state;
          }

          this.setCachedResolvedFileProbeState(cacheKey, state);
          return state;
        };

        try {
          const headResponse = await this.fetchCatalogResource(probeUrl, {
            method: 'HEAD',
            headers: buildHeaders(REQUEST_AUTH_POLICY.REQUIRED_AUTH, requestContext.authToken),
            signal: sharedSignal,
          }, {
            requestContext,
          });
          this.assertRequestContextIsCurrent(requestContext);
          const headState = this.resolveResolvedFileProbeState(
            headResponse.status,
            requestContext.authToken,
            model,
          );
          if (headState) {
            return cacheResolvedProbeState(headState);
          }

          if (headResponse.ok) {
            return cacheResolvedProbeState(ModelAccessState.AUTHORIZED);
          }

          if (!this.shouldRetryResolvedFileProbe(headResponse.status)) {
            return cacheResolvedProbeState(null);
          }

          const getResponse = await this.fetchCatalogResource(probeUrl, {
            method: 'GET',
            headers: {
              ...(buildHeaders(REQUEST_AUTH_POLICY.REQUIRED_AUTH, requestContext.authToken) ?? {}),
              Range: 'bytes=0-0',
            },
            signal: sharedSignal,
          }, {
            requestContext,
          });
          this.assertRequestContextIsCurrent(requestContext);
          const getState = this.resolveResolvedFileProbeState(
            getResponse.status,
            requestContext.authToken,
            model,
          );
          if (getState) {
            return cacheResolvedProbeState(getState);
          }

          return cacheResolvedProbeState(getResponse.ok ? ModelAccessState.AUTHORIZED : null);
        } catch (error) {
          if (error instanceof StaleCatalogAuthError || error instanceof StaleCatalogRequestError) {
            throw error;
          }

          return cacheResolvedProbeState(null);
        }
      },
      {
        signal: options.signal,
        authScope: 'auth',
        authVersion: requestContext.authVersion,
      },
    );
  }

  private getCachedResolvedFileProbeState(key: string): ModelAccessState | null | undefined {
    const cachedEntry = this.resolvedFileProbeStateCache.get(key);
    if (!cachedEntry) {
      return undefined;
    }

    if (Date.now() - cachedEntry.timestamp > ACCESS_PROBE_CACHE_TTL) {
      this.resolvedFileProbeStateCache.delete(key);
      return undefined;
    }

    return cachedEntry.state;
  }

  private setCachedResolvedFileProbeState(
    key: string,
    state: ModelAccessState | null,
  ): void {
    this.resolvedFileProbeStateCache.set(key, {
      state,
      timestamp: Date.now(),
    });

    const now = Date.now();
    for (const [entryKey, entry] of this.resolvedFileProbeStateCache.entries()) {
      if (now - entry.timestamp > ACCESS_PROBE_CACHE_TTL) {
        this.resolvedFileProbeStateCache.delete(entryKey);
      }
    }

    if (this.resolvedFileProbeStateCache.size <= ACCESS_PROBE_CACHE_MAX_ENTRIES) {
      return;
    }

    const entries = Array.from(this.resolvedFileProbeStateCache.entries())
      .sort((a, b) => a[1].timestamp - b[1].timestamp);
    const toRemove = entries.length - ACCESS_PROBE_CACHE_MAX_ENTRIES;
    for (let index = 0; index < toRemove; index += 1) {
      const [entryKey] = entries[index];
      this.resolvedFileProbeStateCache.delete(entryKey);
    }
  }

  private buildRequestCacheKey(
    scope: 'tree' | 'readme' | 'probe',
    repoId: string,
    revision: string | undefined,
    requestContext: CatalogRequestContext,
    authPolicy: RequestAuthPolicy,
    extraSegment?: string,
  ): string {
    return [
      scope,
      repoId,
      revision ?? '__default__',
      extraSegment ?? '__none__',
      this.resolveRequestAuthScope(authPolicy, requestContext.authToken),
      requestContext.authVersion,
    ].join('::');
  }

  private async withInFlightDedup<T>(
    requestMap: Map<string, SharedCatalogRequestEntry<T>>,
    key: string,
    load: (signal: AbortSignal) => Promise<T>,
    options: {
      signal?: AbortSignal;
      authScope: CatalogCacheAuthScope;
      authVersion: number;
    },
  ): Promise<T> {
    let entry = requestMap.get(key);
    if (entry && (entry.settled || entry.controller.signal.aborted)) {
      if (requestMap.get(key) === entry) {
        requestMap.delete(key);
      }
      entry = undefined;
    }
    if (entry) {
      performanceMonitor.incrementCounter('catalog.resource.dedupHit', 1, {
        authScope: entry.authScope,
      });
      return this.attachSharedCatalogRequestConsumer(entry, options.signal);
    }

    const controller = new AbortController();
    const requestPromise = Promise.resolve().then(() => load(controller.signal));
    entry = {
      promise: requestPromise,
      controller,
      consumers: new Map(),
      settled: false,
      authScope: options.authScope,
      authVersion: options.authVersion,
    };
    const createdEntry = entry;
    requestMap.set(key, createdEntry);
    void requestPromise.then(
      () => {
        createdEntry.settled = true;
        if (requestMap.get(key) === createdEntry) {
          requestMap.delete(key);
        }
      },
      () => {
        createdEntry.settled = true;
        if (requestMap.get(key) === createdEntry) {
          requestMap.delete(key);
        }
      },
    );

    return this.attachSharedCatalogRequestConsumer(createdEntry, options.signal);
  }

  private attachSharedCatalogRequestConsumer<T>(
    entry: SharedCatalogRequestEntry<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (entry.settled || entry.controller.signal.aborted) {
      return Promise.reject(new StaleCatalogRequestError());
    }
    if (signal?.aborted) {
      if (entry.consumers.size === 0 && !entry.settled) {
        entry.controller.abort();
      }
      return Promise.reject(new StaleCatalogRequestError());
    }

    this.sharedRequestConsumerSequence += 1;
    const consumerId = this.sharedRequestConsumerSequence;

    return new Promise<T>((resolve, reject) => {
      let completed = false;
      const detach = (cancelledByConsumer: boolean) => {
        if (completed) {
          return;
        }
        completed = true;
        const consumer = entry.consumers.get(consumerId);
        if (consumer?.signal && consumer.abortListener) {
          consumer.signal.removeEventListener('abort', consumer.abortListener);
        }
        entry.consumers.delete(consumerId);
        if (cancelledByConsumer) {
          performanceMonitor.incrementCounter('catalog.resource.consumerDetached', 1, {
            authScope: entry.authScope,
          });
        }
        if (entry.consumers.size === 0 && !entry.settled) {
          entry.controller.abort();
        }
      };
      const abortListener = () => {
        detach(true);
        reject(new StaleCatalogRequestError());
      };
      entry.consumers.set(consumerId, { signal, abortListener: signal ? abortListener : undefined });
      signal?.addEventListener('abort', abortListener, { once: true });

      void entry.promise.then(
        (value) => {
          if (completed) {
            return;
          }
          detach(false);
          resolve(value);
        },
        (error) => {
          if (completed) {
            return;
          }
          detach(false);
          reject(error);
        },
      );
    });
  }

  private resolveNextCatalogCursor(
    requestedCursor: string | null,
    nextCursor: string | null,
    visitedCursors: Set<string>,
  ): string | null {
    const trustedNextCursor = this.resolveTrustedHuggingFaceApiCursor(nextCursor);
    if (!trustedNextCursor) {
      return null;
    }

    // Stop pagination if the API points back to the page we just fetched or to an
    // already-visited cursor, otherwise we can loop forever on duplicate pages.
    if (trustedNextCursor === requestedCursor || visitedCursors.has(trustedNextCursor)) {
      return null;
    }

    return trustedNextCursor;
  }

  private resolveTrustedHuggingFaceApiCursor(cursor: string | null): string | null {
    if (!cursor) {
      return null;
    }

    try {
      const baseUrl = new URL(HF_BASE_URL);
      const cursorUrl = new URL(cursor, baseUrl);
      if (
        cursorUrl.protocol !== 'https:'
        || cursorUrl.origin !== baseUrl.origin
        || !cursorUrl.pathname.startsWith('/api/models')
      ) {
        return null;
      }

      return cursorUrl.toString();
    } catch {
      return null;
    }
  }

  private isTrustedHuggingFaceApiCursor(cursor: string): boolean {
    return this.resolveTrustedHuggingFaceApiCursor(cursor) !== null;
  }

  private mergeUniqueModelsById(models: ModelMetadata[]): ModelMetadata[] {
    return uniqueByKey(models, (model) => model.id);
  }

  private resolveTreeAccessState(
    model: ModelMetadata,
    authToken: string | null,
    responseStatus: number,
    options?: ResolveTreeAccessStateOptions,
  ): ModelAccessState {
    if (responseStatus === 401 || responseStatus === 403) {
      return this.resolveDeniedAccessState(authToken);
    }

    if (responseStatus === 404 && this.isAuthRestrictedModel(model)) {
      return this.resolveDeniedAccessState(authToken);
    }

    if (
      options?.allowAuthorization !== false &&
      responseStatus >= 200 &&
      responseStatus < 300 &&
      authToken &&
      (model.isGated || model.isPrivate || model.accessState !== ModelAccessState.PUBLIC)
    ) {
      return ModelAccessState.AUTHORIZED;
    }

    return model.accessState;
  }

  private resolveResolvedFileProbeState(
    responseStatus: number,
    authToken: string | null,
    model: Pick<ModelMetadata, 'accessState' | 'isGated' | 'isPrivate'>,
  ): ModelAccessState | null {
    if (responseStatus === 401 || responseStatus === 403) {
      return this.resolveDeniedAccessState(authToken);
    }

    if (responseStatus === 404 && this.isAuthRestrictedModel(model)) {
      return this.resolveDeniedAccessState(authToken);
    }

    return null;
  }

  private isAuthRestrictedModel(model: Pick<ModelMetadata, 'accessState' | 'isGated' | 'isPrivate'>): boolean {
    return model.accessState !== ModelAccessState.PUBLIC
      || model.isGated === true
      || model.isPrivate === true;
  }

  private shouldRetryResolvedFileProbe(responseStatus: number): boolean {
    return responseStatus === 405 || responseStatus === 501;
  }

  private resolveDeniedAccessState(authToken: string | null): ModelAccessState {
    return authToken
      ? ModelAccessState.ACCESS_DENIED
      : ModelAccessState.AUTH_REQUIRED;
  }

  private buildMemorySearchCacheKey(
    normalizedQuery: string,
    cursor: string | null,
    pageSize: number,
    sort: CatalogServerSort | null,
    hasAuthToken: boolean,
    gated: boolean | undefined,
    metadataResolution: CatalogMetadataResolution = 'blocking',
    authVersion: number = this.authCacheVersion,
  ): string {
    const cursorKey = cursor ?? '__initial__';
    const sortKey = sort ?? '__default__';
    const gatedKey = typeof gated === 'boolean' ? String(gated) : '__any__';
    const authScope = this.getAuthScope(hasAuthToken);
    const cacheEpoch = authScope === 'auth' ? authVersion : 0;
    return `${authScope}::${cacheEpoch}::${normalizedQuery}::${cursorKey}::${pageSize}::${sortKey}::gated:${gatedKey}::metadata:${metadataResolution}`;
  }

  private isBufferedCursor(cursor: string | null): boolean {
    return this.getBufferedCursorAuthScope(cursor) !== null;
  }

  private getBufferedCursorAuthScope(cursor: string | null): CatalogCacheAuthScope | null {
    if (typeof cursor !== 'string') {
      return null;
    }

    const match = /^catalog-buffer:(anon|auth):\d+:\d+$/.exec(cursor);
    return match?.[1] === 'anon' || match?.[1] === 'auth' ? match[1] : null;
  }

  private normalizeCatalogSearchCursor(cursor: string | null): string | null {
    if (cursor === null) {
      return null;
    }

    if (this.isBufferedCursor(cursor)) {
      return cursor;
    }

    return this.resolveTrustedHuggingFaceApiCursor(cursor);
  }

  private sanitizeSearchResultCursor<T extends Omit<ModelCatalogSearchResult, 'warning'>>(result: T): T {
    const nextCursor = this.normalizeCatalogSearchCursor(result.nextCursor);
    if (result.nextCursor === nextCursor) {
      return result;
    }

    return {
      ...result,
      hasMore: nextCursor !== null,
      nextCursor,
    };
  }

  private toPersistableSearchResult(
    result: Omit<ModelCatalogSearchResult, 'warning'>,
  ): Omit<ModelCatalogSearchResult, 'warning'> {
    if (!this.isBufferedCursor(result.nextCursor)) {
      return result;
    }

    return {
      ...result,
      hasMore: false,
      nextCursor: null,
    };
  }

  private buildPersistentSearchScope(
    normalizedQuery: string,
    pageSize: number,
    sort: CatalogServerSort | null,
    hasAuthToken: boolean,
    gated: boolean | undefined = undefined,
  ): CatalogCacheScope {
    return {
      query: normalizedQuery,
      cursor: null,
      pageSize,
      sort,
      authScope: this.getAuthScope(hasAuthToken),
      gated: typeof gated === 'boolean' ? gated : null,
    };
  }

  private getAuthScope(hasAuthToken: boolean): CatalogCacheAuthScope {
    return hasAuthToken ? 'auth' : 'anon';
  }

  private resolveRequestAuthScope(
    policy: RequestAuthPolicy,
    authToken: string | null,
  ): CatalogCacheAuthScope {
    return policy !== REQUEST_AUTH_POLICY.ANONYMOUS && Boolean(authToken) ? 'auth' : 'anon';
  }
}

// Persistent catalog hydration parses user-controlled cache volume. Keep it off
// module evaluation and let AppBootstrap schedule it after the first painted frame.
export const modelCatalogService = new ModelCatalogService({
  hydratePersistentCacheOnCreate: process.env.NODE_ENV === 'test',
});
