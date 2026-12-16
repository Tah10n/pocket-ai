import { hasToolProtocol, type LocalToolRequest } from './LocalToolRequest';
import type {
  CompletionParams,
  LlamaContext,
  NativeBackendDeviceInfo,
  ParallelStatus,
} from 'llama.rn';
import DeviceInfo from 'react-native-device-info';
import { fileUriToNativePath } from '../utils/safeFilePath';
import { Platform } from 'react-native';
import appPackageJson from '../../package.json';
import { getLlamaRuntimeDiagnostics } from './llamaRnModule';
import { hardwareListenerService } from './HardwareListenerService';
import { exactPromptTokenCache } from './ExactPromptTokenCache';
import { getCompanionBindingIdentity } from '../utils/modelArtifacts';
import { PreparedLlamaRequestCache } from './PreparedLlamaRequest';
import { admitComparisonMemory, buildComparisonNativeProfile, supportsComparisonProfile, type ComparisonMemoryProfile } from './LLMEngineService.parallel';
import { getAdapterGguf } from '../utils/ggufSelection';
import { getDecisionOnlyGguf, getNativeDecisionOnlyMarker } from '../utils/modelRoles';
import { bindThinkingCapability, isSameModelFile } from '../utils/modelThinkingProbe';
import { ChatPromptSession, getReusedPromptTokens } from './ChatPromptSession';
import { startParallelCompletion, enableParallelContext, disableParallelContext,
  cancelParallelCompletions, hasPendingParallelRequests, getParallelContextStatus,
  subscribeParallelStatus, type ParallelRequestState } from './LlamaParallelRequests';
import { isPrivateStorageWritable } from './storage';
import { getCompletionPromptTokenCount } from './LlamaPromptTokenCount';
import { freezeGenerationParameters, resolveAdvancedSampling, type AdvancedGenerationParameters } from '../utils/generationControls';
import { prepareStructuredOutput, validateStructuredOutputResult } from '../utils/structuredOutput';
import {
  EngineBackendMode,
  type EngineBackendInitAttempt,
  type EngineContextRecoveryStatus,
  type EngineLifecycleEvent,
  type EngineBackendPolicy,
  type EngineModelInitFailureCategory,
  type EngineModelInitProfileSource,
  type EngineSpeculativeDecodingDiagnostics,
  EngineStatus,
  EngineState,
  type InferenceCompletionTelemetry,
  type MtpFallbackReason,
  type ModelMemoryFitConfidence,
  type ModelMetadata,
  type ModelSpeculativeDecodingConfig,
  type ModelThinkingCapabilitySnapshot,
  type ModelThinkingProbeBlockedMarker,
} from '../types/models';
import {
  LlmChatCompletionOptions,
  LlmChatMessage,
  type LlmTextContentPart,
} from '../types/chat';
import { registry } from './LocalStorageRegistry';
import {
  DEFAULT_MODEL_LOAD_PARAMETERS,
  getModelLoadParametersForModel,
  type ModelLoadParameters,
  UNKNOWN_MODEL_GPU_LAYERS_CEILING,
  updateSettings,
} from './SettingsStore';
import {
  AppError,
  getPrivacySafeErrorLogDetails,
  getSafeAppErrorCode,
  toAppError,
} from './AppError';
import { getFreshMemorySnapshot, type SystemMemorySnapshot } from './SystemMetricsService';
import {
  clampContextWindowTokens,
  CONTEXT_WINDOW_STEP_TOKENS,
  MIN_CONTEXT_WINDOW_TOKENS,
  resolveContextWindowCeiling,
} from '../utils/contextWindow';
import {
  FITS_IN_RAM_HEADROOM_RATIO,
  resolveConservativeAvailableMemoryBudget,
} from '../memory/budget';
import { estimateAccurateMemoryFit, estimateLoadedProfileBytes, estimateResidentBytes } from '../memory/estimator';
import type { EstimatorInput, MemoryFitResult, MemoryMetadataTrust } from '../memory/types';
import {
  applyFailedCalibrationObservation,
  applySuccessfulCalibrationObservation,
  createCalibrationKey,
  createEmptyCalibrationRecord,
  serializeCalibrationKey,
} from '../memory/calibration';
import { DECIMAL_GIGABYTE, UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES } from '../utils/modelSize';
import { isHighConfidenceLikelyOomMemoryFit } from '../utils/modelMemoryFitState';
import {
  resolveModelCapabilitySnapshot,
  resolveModelLayerCountFromGgufMetadata,
  resolveEffectiveActiveVariantNativeSupport,
} from '../utils/modelCapabilities';
import { isMultimodalReadinessReusableForModel } from '../utils/multimodalReadiness';
import { resolveKvCacheTypes } from '../utils/kvCache';
import { resolveLoraProfileForLoad, type ResolvedLoraProfile } from './LoraProfileResolver';
import {
  assertAdvancedLoadParameterCombinations, buildAdvancedNativeLoadParams, getAdvancedLoadDiagnostics,
  getAdvancedLoadProfileIdentity, getOptionalAdvancedLoadProfileIdentity, getEffectiveAdvancedLoadProfileIdentity,
  isPublicKvCacheType, sanitizeAdvancedLoadParameters, getLoraAdapterMemoryBytes, type LoraProfileAdapter,
} from '../utils/advancedLoadProfile';
import { inferenceBackendService } from './InferenceBackendService';
import { resolveInferenceProfileCandidates, type ResolvedInferenceProfile } from './resolveInferenceProfile';
import { readAutotuneResult } from './InferenceAutotuneStore';
import {
  getCurrentNativeModuleVersion,
  readLastGoodInferenceProfile,
  readModelInitFailureBound,
  reconcileModelInitFailureBoundSuccess,
  recordModelInitFailureBound,
  writeLastGoodInferenceProfile,
  type ModelInitFailureBoundIdentity,
} from './InferenceLastGoodProfileStore';
import {
  areThinkingCapabilitySnapshotsEqual,
  getErrorMessageText,
  getModelInfoString,
  getModelLoadRamIncrease,
  isConversationAlternationError,
  isProbableMemoryFailure,
  readNumericMetadata,
} from './LLMEngineService.helpers';
import {
  buildEngineDiagnosticsSnapshot,
  buildInferenceCompletionTelemetry,
  buildMultimodalDiagnosticsSummary,
} from './LLMEngineService.diagnostics';
import {
  hasNpuRuntimeSignal as hasNpuRuntimeSignalHelper,
  resolveBackendMode as resolveBackendModeHelper,
  resolveBackendTelemetry,
} from './LLMEngineService.backend';
import {
  resolveCompanionModelFilePathOrThrow,
  resolveModelFilePathOrThrow,
  resolveProjectorFilePathOrThrow,
} from './LLMEngineService.modelFile';
import {
  canRecalculateMemoryFitWithoutOptionalMtpDraft,
  getConfiguredMtpDraftArtifact,
  resolveSpeculativeDecodingWithEnabledOverride,
} from '../utils/modelSpeculativeDecoding';
import {
  resolveSafeLoadPolicyOrThrow,
} from './LLMEngineService.safeLoadPolicy';
import {
  buildIntermediateGpuLayerCandidates,
  chooseSafeLoadProfileCandidate,
} from './LLMEngineService.safeLoadSearch';
import {
  buildModelInitLayerRetryCandidates,
  classifyModelInitFailure,
  dedupeAndBoundModelInitProfiles,
  ModelInitAttemptGuard,
  type ModelInitAttemptDecision,
  type ModelInitAttemptIdentity,
} from './LLMEngineService.initRetryPolicy';
import {
  ActiveCompletionRunner,
  type ContextOperationCancellationToken,
  ContextOperationRunner,
  waitForPromiseWithTimeout,
  type ContextOperationDrainResult,
  type ContextOperationPriority,
} from './LLMEngineService.runners';
import { performanceMonitor } from './PerformanceMonitor';
import {
  addNativeLlamaLogListener,
  getFormattedChatFromContext,
  getLlamaBuildInfo,
  getMultimodalSupportFromContext,
  initMultimodalOnContext,
  initLlamaContext,
  loadLlamaModelInfo,
  releaseAllLlamaContexts,
  releaseLlamaContext,
  releaseMultimodalFromContext,
  runCompletionOnContext,
  tokenizeFormattedPrompt,
  toggleNativeLlamaLogs,
  LlamaRuntimeFeatureUnavailableError,
  type LlamaContextInitParams,
  type LlamaCompletionResult,
  type LlamaFormattedChatResult,
  type LlamaMultimodalSupport,
} from './LlamaRuntimeAdapter';
import {
  DISABLED_PROMPT_STATE_CACHE_BUDGET_MB,
  PROMPT_STATE_CACHE_MAX_CHECKPOINTS,
  PROMPT_STATE_CACHE_POLICY_VERSION,
  resolvePromptStateCachePolicy,
  type PromptStateCachePolicy,
} from './PromptStateCachePolicy';
import { getReadinessStatusForProjectorLifecycle, projectorArtifactService } from './ProjectorArtifactService';
import {
  MAX_CHAT_IMAGE_ATTACHMENTS,
  normalizeChatAttachmentMediaPath,
  summarizeChatImageAttachments,
} from '../utils/chatImageAttachments';
import { getChatVisionAttachmentMediaPaths } from '../utils/chatVideoAttachments';
import { assertMediaDecoderAdmission } from './VideoPreparationService';
import {
  sanitizeMultimodalFailureCategory,
  sanitizeMultimodalFailureReason,
} from '../utils/multimodalFailureReason';
import type {
  MultimodalDiagnosticsSummary,
  MultimodalReadinessState,
  MultimodalReadinessStatus,
  MultimodalSupportModality,
  ProjectorArtifact,
} from '../types/multimodal';

export interface LoadModelOptions {
  forceReload?: boolean;
  allowUnsafeMemoryLoad?: boolean;
  loadParamsOverride?: Partial<ModelLoadParameters>;
  /** Replace the complete requested profile; omitted fields use runtime defaults. */
  loadParamsMode?: 'patch' | 'replace';
  preferLastWorkingProfile?: boolean;
  /**
   * Explicit user retry from the separately named thinking-detection action.
   * The persisted fail-closed block is cleared only after load/recovery
   * barriers succeed and immediately before the optional probe is relaunched.
   */
  retryBlockedCapabilityProbes?: boolean;
}

type InitInferenceProfile = ResolvedInferenceProfile & {
  profileSource: EngineModelInitProfileSource;
};

export type BackendAvailability = {
  gpuBackendAvailable: boolean | null;
  npuBackendAvailable: boolean | null;
  discoveryUnavailable: boolean;
  devices: NativeBackendDeviceInfo[];
};

type StateListener = (state: EngineState) => void;
export type ComparisonCompletionOutcome = { status: 'success'; result: LlamaCompletionResult }
  | { status: 'cancelled' } | { status: 'error'; error: unknown };
export type ComparisonSamplingParams = Pick<CompletionParams,
  'temperature' | 'top_p' | 'top_k' | 'min_p' | 'penalty_repeat' | 'seed' | 'n_predict'
  | 'enable_thinking' | 'reasoning_format' | 'thinking_budget_tokens'>;
type ComparisonVariant = { params?: ComparisonSamplingParams; generation?: LlmChatCompletionOptions['generation'] };
const COMPARISON_SAMPLING_KEYS = new Set(['temperature', 'top_p', 'top_k', 'min_p', 'penalty_repeat',
  'seed', 'n_predict', 'enable_thinking', 'reasoning_format', 'thinking_budget_tokens']);
export interface CompareChatCompletionsOptions {
  messages: LlmChatMessage[];
  expectedModelId: string;
  variants: readonly [ComparisonVariant, ComparisonVariant];
  isCurrent: () => boolean;
  signal?: AbortSignal;
  onToken?: (index: 0 | 1, token: Parameters<NonNullable<LlmChatCompletionOptions['onToken']>>[0]) => void;
  onState?: (index: 0 | 1, state: ParallelRequestState) => void;
  onNativeStatus?: (status: ParallelStatus) => void;
}
type ChatCompletionReasoningFormat = NonNullable<NonNullable<LlmChatCompletionOptions['params']>['reasoning_format']>;
const APP_VERSION = typeof appPackageJson?.version === 'string' ? appPackageJson.version : 'unknown';
const DEFAULT_CONTEXT_SIZE = 4096;
const DEFAULT_LLAMA_NATIVE_MICRO_BATCH_TOKENS = 512;
const DEFAULT_LLAMA_NATIVE_MULTIMODAL_BATCH_TOKENS = 512;
const DEFAULT_LLAMA_NATIVE_MULTIMODAL_IMAGE_MAX_TOKENS = 512;
const MAX_NATIVE_LOG_COUNT = 120;
const MODEL_LOAD_PROGRESS_MIN_PERCENT_DELTA = 2;
const MODEL_LOAD_PROGRESS_MAX_PUBLISH_INTERVAL_MS = 250;
const CONTEXT_OPERATION_UNLOAD_DRAIN_TIMEOUT_MS = 5000;
const CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS = 5000;
// An active CPU batch can acknowledge Stop immediately but keep the slot
// until decode returns. Share the two existing waits across both signals.
const QUEUED_COMPLETION_INTERRUPT_TIMEOUT_MS = 2 * CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS;
const CONTEXT_OPERATION_UNLOAD_TIMEOUT_MESSAGE = 'Timed out waiting for active context operations during unload';
const ACTIVE_COMPLETION_UNLOAD_TIMEOUT_MESSAGE = 'Timed out waiting for active completion during unload';
const CONTEXT_OPERATION_STOP_MESSAGE = 'Prompt preparation was stopped before native completion started';
const CONTEXT_OPERATION_COMPLETION_DRAIN_TIMEOUT_MESSAGE = 'Timed out waiting for prompt preparation before native completion started';
const CONTEXT_OPERATION_PROMPT_COUNT_DRAIN_TIMEOUT_MESSAGE = 'Timed out waiting for background prompt preparation before counting prompt tokens';
const CONTEXT_OPERATION_STOP_TIMEOUT_MESSAGE = 'Timed out waiting for prompt preparation to stop';
const DETACHED_CONTEXT_CLEANUP_PENDING_MESSAGE = 'Detached model context cleanup is still in progress';
const DETACHED_CONTEXT_RELEASE_FAILURE_MESSAGE = 'Failed to release detached model context; restart the app to recover the engine';
const DETACHED_CONTEXT_RELEASE_STILL_OWNED_MESSAGE = 'A detached model context is still owned by an unresponsive native operation; restart the app to recover the engine';
const MODEL_INIT_WATCHDOG_TIMEOUT_MESSAGE = 'Model initialization stopped reporting progress; restart the app to recover the engine';
const BACKGROUND_CONTEXT_OPERATION_SOFT_TIMEOUT_MESSAGE = 'The background model operation took too long; its result was discarded';
// Runtime watchdogs are deliberately split per operation shape:
// - the thinking probe formats two tiny prompts, so a short hard limit is safe;
// - prompt token counting formats and tokenizes the full history (up to the
//   131k-token context allowance, potentially twice for strict-role retries),
//   so its hard limit scales with the prompt size;
// - multimodal readiness owns projector lookup plus native projector init, so
//   it gets its own generous limit.
const THINKING_CAPABILITY_PROBE_RUNTIME_TIMEOUT_MS = 15000;
const BACKGROUND_TOKEN_COUNT_SOFT_TIMEOUT_MS = 10000;
const BACKGROUND_TOKEN_COUNT_HARD_TIMEOUT_BASE_MS = 20000;
const BACKGROUND_TOKEN_COUNT_HARD_TIMEOUT_MAX_MS = 180000;
const BACKGROUND_TOKEN_COUNT_HARD_TIMEOUT_CHARS_PER_SECOND = 4000;
const BACKGROUND_TOKEN_COUNT_HARD_TIMEOUT_MEDIA_INPUT_ALLOWANCE_MS = 30000;
const MULTIMODAL_READINESS_RUNTIME_TIMEOUT_MS = 90000;
const MODEL_INIT_NO_PROGRESS_TIMEOUT_MS = 90000;
const MODEL_INIT_HARD_TIMEOUT_MS = 600000;
const THINKING_CAPABILITY_PROBE_TIMEOUT_MESSAGE = 'Automatic model capability detection stopped responding; context recovery is required';
const BACKGROUND_CONTEXT_OPERATION_TIMEOUT_MESSAGE = 'A background model operation stopped responding; context recovery is required';
const ACTIVE_COMPLETION_STOP_TIMEOUT_MESSAGE = 'Timed out waiting for active completion to stop';
const LOW_MEMORY_UNLOAD_FAILURE_MESSAGE = 'Failed to unload the model after a low-memory warning';
const MAX_UNLOAD_RECLAIM_FRACTION_OF_TOTAL_MEMORY = 0.25;
// Existing product budgets allow 8192 visible + 8192 reasoning tokens. Bound
// every native request, including probability buffers, while preserving prefill.
const MAX_COMPLETION_PREDICT_TOKENS = 16_384;
const FALLBACK_STOP_WORDS = [
  '</s>',
  '<|end|>',
  '<|eot_id|>',
  '<|end_of_text|>',
  '<|im_end|>',
  '<|EOT|>',
  '<|END_OF_TURN_TOKEN|>',
  '<|end_of_turn|>',
  '<|endoftext|>',
];

type StrictRoleSystemNormalization = 'plain' | 'llama';
type StopWordsResolutionSource = 'template' | 'fallback' | 'template_with_fallback';

type TemplateAdditionalStopWordsResolution = {
  stopWords: string[];
  strictRoleSystemNormalization: StrictRoleSystemNormalization;
  templateType: string | null;
};

type CompletionStopWordsResolution = {
  stopWords: string[];
  source: StopWordsResolutionSource;
  templateType: string | null;
  templateStopCount: number;
  fallbackStopCount: number;
};

// Display only. A verified adapter change replaces just the LoRA allocation.
// It invalidates calibration and process measurements for the old profile.
type ActiveMemoryEstimate = {
  modelId: string;
  projectorId: string | null;
  projectorBytes: number;
  bytesWithoutLora: number;
  loraBytes: number;
};

type CalibrationSession = {
  modelId: string;
  calibrationKey: string;
  predictedFit: MemoryFitResult | null;
  observedRawBudgetBytes: number | null;
  beforeLoadSnapshot: SystemMemorySnapshot | null;
  afterModelInitSnapshot: SystemMemorySnapshot | null;
  afterFirstTokenSnapshot: SystemMemorySnapshot | null;
  afterUnloadSnapshot: SystemMemorySnapshot | null;
  didRecordSuccess: boolean;
};

type SpeculativeMemorySession = {
  modelId: string;
  beforeLoadSnapshot: SystemMemorySnapshot | null;
  afterModelInitSnapshot: SystemMemorySnapshot | null;
  afterFirstTokenSnapshot: SystemMemorySnapshot | null;
};

type ModelUnloadReclaimEstimate = {
  previousModelId: string | null;
  source: 'observed_load_delta' | 'predicted_load_footprint';
  estimatedReclaimableBytes: number;
  budgetReclaimableBytes: number;
  observedFreedBytes: number;
  beforeUnloadSnapshot: SystemMemorySnapshot | null;
  afterUnloadSnapshot: SystemMemorySnapshot | null;
};

type LoadedModelArtifactIdentity = {
  localPath: string | null;
  resolvedPath: string | null;
  sizeBytes: number | null;
  modificationTime: number | null;
  fallbackDownloadMarker: number | null;
};

type ActiveMultimodalContext = {
  modelId: string;
  projectorId: string;
  projectorOwnerModelId: string | null;
  projectorRepoId: string | null;
  projectorOwnerVariantId: string | null;
  projectorFileName: string | null;
  projectorDownloadUrl: string | null;
  projectorHfRevision: string | null;
  projectorSha256: string | null;
  projectorLocalPath: string | null;
  projectorResolvedPath: string | null;
  projectorSizeBytes: number | null;
  projectorModificationTime: number | null;
  projectorFallbackMarker: string | null;
};

type ResolvedModelArtifactInfo = {
  modelPath: string;
  fileInfo: {
    size?: number | null;
    modificationTime?: number | null;
  };
};

type ResolvedProjectorArtifactInfo = {
  projectorPath: string;
  localPath: string;
  fileInfo: {
    size?: number | null;
    modificationTime?: number | null;
  };
};

type ProjectorResolutionOperationCache = Map<string, Promise<ResolvedProjectorArtifactInfo>>;

type MultimodalReadinessRefreshRequest = {
  readonly modelId: string;
  readonly context: LlamaContext;
  readonly useGpu: boolean;
};

type InternalLoadOptions = {
  readonly lifecycleOwned?: boolean;
  /** Only the active auxiliary transaction may restore its already cancelled tool owner. */
  readonly restoreAuxiliaryOwner?: boolean;
  /** Only the auxiliary transaction may restore the context held by this lease. */
  readonly runOwner?: symbol;
  readonly backgroundReadinessRefresh?: MultimodalReadinessRefreshRequest;
  readonly contextRecoveryAttempt?: number;
};

export interface AuxiliaryContextRequest {
  readonly modelId: string;
  readonly initParams: LlamaContextInitParams;
  readonly signal?: AbortSignal;
  readonly beforeInit?: () => Promise<void>;
  /** Explicit preparation budget; never changes local-tool action deadlines. */
  readonly nativeDrainTimeoutMs?: number;
  /** Includes chat selection, private-storage generation and artifact identity. */
  readonly isCurrent: () => boolean;
}

export type AuxiliaryFailureStage = 'detach' | 'before_init' | 'backbone_init' | 'native_callback' | 'context_release' | 'restore';
export interface AuxiliarySequenceRequest {
  /** Closed timing boundaries only; observers cannot affect the context transaction. */
  readonly observeTiming?: (stage: 'detach' | 'backbone_init' | 'context_release' | 'restore',
    phase: 'started' | 'settled') => void;
  /** Nonthrowing observation only; no error object or change to native ownership. */
  readonly observeFailure?: (stage: AuxiliaryFailureStage) => void;
  readonly runOwner?: symbol;
  readonly signal?: AbortSignal;
  /** Selection/permission check independent of the temporarily suspended chat context. */
  readonly isCurrent: () => boolean;
  /** Stable ownership, excluding Stop; permits exact-A restore only after confirmed drain. */
  readonly isSelectionCurrent?: () => boolean;
  /** Emitted only after a confirmed full-profile restore, including safe failure recovery. */
  readonly onRestored?: (receipt: AuxiliaryRestoreReceipt) => void;
}

export interface AuxiliaryRestoreReceipt {
  readonly previousContextIdentity: string;
  readonly restoredContextIdentity: string;
  readonly modelId: string;
}

export interface AuxiliaryContextSequence {
  /** Phases and their native calls must be awaited sequentially. */
  withContext: <T>(request: AuxiliaryContextRequest, operation: (context: LlamaContext) => Promise<T>) => Promise<T>;
}

/** Keeps the initial failure recoverable when native cleanup also fails closed. */
export class AuxiliaryContextCleanupError extends AppError {
  constructor(readonly operationError: unknown, readonly cleanupError: unknown) {
    super('engine_recovery_required', 'The auxiliary operation failed and its native context could not be released.', {
      cause: operationError,
    });
  }
}

type AuxiliaryOperationOwner = { modelId: string; cancelled: boolean; isCurrent?: () => boolean };

function auxiliaryLoadProfileIdentity(profile: ModelLoadParameters | null): string {
  return JSON.stringify(profile === null ? null : Object.fromEntries(
    Object.entries(profile).sort(([left], [right]) => left.localeCompare(right)),
  ));
}

function getDeviceModelForInitFailureIdentity(): string {
  try {
    const getModel = (DeviceInfo as unknown as { getModel?: () => string }).getModel;
    const model = typeof getModel === 'function' ? getModel.call(DeviceInfo) : '';
    return typeof model === 'string' && model.trim().length > 0 ? model.trim() : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function getDeviceAbisForInitFailureIdentity(): Promise<string[]> {
  try {
    const supportedAbis = (DeviceInfo as unknown as { supportedAbis?: () => Promise<string[]> }).supportedAbis;
    const abis = typeof supportedAbis === 'function'
      ? await supportedAbis.call(DeviceInfo)
      : [];
    return Array.isArray(abis)
      ? abis.filter((abi): abi is string => typeof abi === 'string' && abi.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

async function getOsBuildIdForInitFailureIdentity(): Promise<string> {
  try {
    const getBuildId = (DeviceInfo as unknown as { getBuildId?: () => Promise<string> }).getBuildId;
    const buildId = typeof getBuildId === 'function'
      ? await getBuildId.call(DeviceInfo)
      : '';
    return typeof buildId === 'string' && buildId.trim().length > 0 ? buildId.trim() : 'unknown';
  } catch {
    return 'unknown';
  }
}

function buildNativeRuntimeIdentity(buildInfo: unknown): string {
  if (!buildInfo || typeof buildInfo !== 'object') {
    return 'unknown';
  }
  const record = buildInfo as { number?: unknown; commit?: unknown };
  const number = typeof record.number === 'string' ? record.number.trim() : '';
  const commit = typeof record.commit === 'string' ? record.commit.trim() : '';
  return number.length > 0 || commit.length > 0
    ? JSON.stringify({ number, commit })
    : 'unknown';
}

function normalizeMediaPaths(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) {
    return [];
  }

  return Array.from(new Set(paths
    .map(normalizeMediaPathOrThrow)
    .filter((path) => path.length > 0)));
}

function normalizeMediaPathOccurrences(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) {
    return [];
  }

  return paths
    .map(normalizeMediaPathOrThrow)
    .filter((path) => path.length > 0);
}

function normalizeMediaPathOrThrow(path: string): string {
  const mediaPath = normalizeChatAttachmentMediaPath(path);
  if (!mediaPath) {
    throw new AppError('chat_attachment_not_ready', 'Image attachments must be copied into app storage before inference.', {
      details: {
        pathCategory: 'non_chat_attachment',
      },
    });
  }

  return mediaPath;
}

function getMessageContentPartImagePaths(message: LlmChatMessage): string[] {
  return normalizeMediaPaths(
    message.contentParts
      ?.filter((part) => part.type === 'image_url')
      .map((part) => part.image_url.url),
  );
}

function getMessageContentPartImagePathOccurrences(message: LlmChatMessage): string[] {
  return normalizeMediaPathOccurrences(
    message.contentParts
      ?.filter((part) => part.type === 'image_url')
      .map((part) => part.image_url.url),
  );
}

function countMessageAudioInputOccurrences(message: LlmChatMessage): number {
  return message.contentParts?.filter((part) => {
    if (part.type !== 'input_audio') {
      return false;
    }

    const url = part.input_audio.url?.trim() ?? '';
    const data = part.input_audio.data?.trim() ?? '';
    return url.length > 0 || data.length > 0;
  }).length ?? 0;
}

function getMessageTextContentParts(message: LlmChatMessage): LlmTextContentPart[] {
  return message.contentParts?.filter((part): part is LlmTextContentPart => (
    part.type === 'text' && part.text.trim().length > 0
  )) ?? [];
}

function countMessageTextContentOccurrences(message: LlmChatMessage): number {
  return getMessageTextContentParts(message).length;
}

function getMessageLegacyMediaPaths(message: LlmChatMessage): string[] {
  return normalizeMediaPaths([
    ...(message.mediaPaths ?? []),
    ...getChatVisionAttachmentMediaPaths(message.attachments),
  ]);
}

function getMessageMediaPaths(message: LlmChatMessage): string[] {
  return normalizeMediaPaths([
    ...getMessageLegacyMediaPaths(message),
    ...getMessageContentPartImagePaths(message),
  ]);
}

function getMessageMediaPathOccurrences(message: LlmChatMessage): string[] {
  const explicitMediaPaths = normalizeMediaPathOccurrences([
    ...(message.mediaPaths ?? []),
    ...getMessageContentPartImagePathOccurrences(message),
  ]);
  const attachmentMediaPaths = normalizeMediaPathOccurrences(
    getChatVisionAttachmentMediaPaths(message.attachments),
  );
  if (explicitMediaPaths.length === 0) {
    return attachmentMediaPaths;
  }
  if (attachmentMediaPaths.length === 0) {
    return explicitMediaPaths;
  }

  const explicitCounts = new Map<string, number>();
  for (const mediaPath of explicitMediaPaths) {
    explicitCounts.set(mediaPath, (explicitCounts.get(mediaPath) ?? 0) + 1);
  }

  const attachmentCounts = new Map<string, number>();
  const occurrences = [...explicitMediaPaths];
  for (const mediaPath of attachmentMediaPaths) {
    const attachmentCount = (attachmentCounts.get(mediaPath) ?? 0) + 1;
    attachmentCounts.set(mediaPath, attachmentCount);
    if (attachmentCount > (explicitCounts.get(mediaPath) ?? 0)) {
      occurrences.push(mediaPath);
    }
  }

  return occurrences;
}

function getMessagesMediaPaths(messages: readonly LlmChatMessage[]): string[] {
  return normalizeMediaPaths(messages.flatMap((message) => getMessageMediaPaths(message)));
}

function countMessageMediaPathOccurrences(messages: readonly LlmChatMessage[]): number {
  return messages.reduce(
    (count, message) => count + getMessageMediaPathOccurrences(message).length,
    0,
  );
}

function countMessageAudioInputOccurrencesInMessages(messages: readonly LlmChatMessage[]): number {
  return messages.reduce(
    (count, message) => count + countMessageAudioInputOccurrences(message),
    0,
  );
}

function countMergedRequestMediaPathOccurrences(
  originalMessages: readonly LlmChatMessage[],
  topLevelMediaPaths: readonly string[] | undefined,
): number {
  const latestUserMessageIndex = getLatestUserMessageIndex(originalMessages);
  if (latestUserMessageIndex < 0) {
    return countMessageMediaPathOccurrences(originalMessages);
  }

  const existingMessageMediaPaths = new Set(getMessagesMediaPaths(originalMessages));
  const appendedTopLevelMediaPathCount = normalizeMediaPathOccurrences(topLevelMediaPaths)
    .filter((mediaPath) => !existingMessageMediaPaths.has(mediaPath))
    .length;
  return countMessageMediaPathOccurrences(originalMessages) + appendedTopLevelMediaPathCount;
}

function getLatestUserMessageIndex(messages: readonly LlmChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') {
      return index;
    }
  }

  return -1;
}

function withResolvedMediaPaths(message: LlmChatMessage): LlmChatMessage {
  const mediaPaths = getMessageLegacyMediaPaths(message);
  const { mediaPaths: _mediaPaths, ...messageWithoutMediaPaths } = message;
  return {
    ...messageWithoutMediaPaths,
    ...(mediaPaths.length > 0 ? { mediaPaths } : null),
  };
}

function withoutMediaPaths(message: LlmChatMessage): LlmChatMessage {
  const {
    attachments: _attachments,
    contentParts,
    mediaPaths: _mediaPaths,
    ...messageWithoutMedia
  } = message;
  const textContentParts = getMessageTextContentParts({ ...message, contentParts });
  return {
    ...messageWithoutMedia,
    ...(textContentParts.length > 0 ? { contentParts: textContentParts } : null),
  };
}

function buildSafeErrorLogDetails(error: unknown): Record<string, unknown> {
  return {
    ...getPrivacySafeErrorLogDetails(error),
    errorCategory: classifyModelInitFailure(error, isProbableMemoryFailure(error)),
  };
}

const PRIVACY_SAFE_MODEL_LOAD_FAILURE_MESSAGE = 'Model initialization failed.';
const MAX_PRIVACY_SAFE_INIT_ATTEMPTS = 64;
const MAX_PRIVACY_SAFE_DEVICE_COUNT = 10;
const SAFE_MODEL_INIT_FAILURE_CATEGORIES = new Set<EngineModelInitFailureCategory>([
  'out_of_memory',
  'backend_unavailable',
  'invalid_configuration',
  'model_incompatible',
  'cancelled',
  'native_error',
  'known_oom_upper_bound',
  'attempt_limit',
]);
const SAFE_MEMORY_FIT_DECISIONS = new Set([
  'fits_high_confidence',
  'fits_low_confidence',
  'borderline',
  'likely_oom',
  'unknown',
]);
const SAFE_MEMORY_FIT_CONFIDENCE = new Set(['high', 'medium', 'low']);
const SAFE_INIT_PROFILE_SOURCES = new Set<EngineModelInitProfileSource>([
  'requested',
  'conservative_probe',
  'autotune',
  'last_good',
  'oom_retry',
  'cpu_fallback',
  'speculative_fallback',
  'backend_discovery',
]);
const SAFE_PROMPT_STATE_CACHE_ELIGIBILITY = new Set(['eligible', 'ineligible', 'unknown']);
const SAFE_PROMPT_STATE_CACHE_POLICY_REASONS = new Set([
  'maximum_safe_budget',
  'reduced_to_memory_fit',
  'no_safe_budget',
  'architecture_ineligible',
  'pure_swa_ineligible',
  'architecture_unknown',
  'unsupported_backend_architecture',
  'low_memory',
  'critical_memory_pressure',
  'base_fit_borderline',
  'base_fit_likely_oom',
  'base_fit_unknown',
  'insufficient_confidence',
  'safe_load_restricted',
  'memory_estimate_failed',
  'native_memory_bound_unverified',
]);

function getOwnDataProperty(record: Record<string, unknown>, key: string): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = getOwnDataProperty(record, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = getOwnDataProperty(record, key);
  return typeof value === 'boolean' ? value : undefined;
}

function sanitizeLoadProfile(value: unknown): Record<string, number> | undefined {
  const profile = asRecord(value);
  if (!profile) {
    return undefined;
  }

  const contextTokens = readFiniteNumber(profile, 'contextTokens');
  const gpuLayers = readFiniteNumber(profile, 'gpuLayers');
  if (contextTokens === undefined || gpuLayers === undefined) {
    return undefined;
  }

  return { contextTokens, gpuLayers };
}

function sanitizeNumericRecord(
  value: unknown,
  keys: readonly string[],
): Record<string, number> | undefined {
  const source = asRecord(value);
  if (!source) {
    return undefined;
  }

  const sanitized: Record<string, number> = {};
  for (const key of keys) {
    const numericValue = readFiniteNumber(source, key);
    if (numericValue !== undefined) {
      sanitized[key] = numericValue;
    }
  }

  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function sanitizeMemoryFit(value: unknown): Record<string, unknown> | undefined {
  const source = asRecord(value);
  if (!source) {
    return undefined;
  }

  const sanitized: Record<string, unknown> = {};
  const decision = getOwnDataProperty(source, 'decision');
  if (typeof decision === 'string' && SAFE_MEMORY_FIT_DECISIONS.has(decision)) {
    sanitized.decision = decision;
  }
  const confidence = getOwnDataProperty(source, 'confidence');
  if (typeof confidence === 'string' && SAFE_MEMORY_FIT_CONFIDENCE.has(confidence)) {
    sanitized.confidence = confidence;
  }

  for (const key of ['requiredBytes', 'effectiveBudgetBytes'] as const) {
    const numericValue = readFiniteNumber(source, key);
    if (numericValue !== undefined) {
      sanitized[key] = numericValue;
    }
  }

  const breakdown = sanitizeNumericRecord(getOwnDataProperty(source, 'breakdown'), [
    'weightsBytes',
    'kvCacheBytes',
    'promptStateCacheBytes',
    'computeBytes',
    'multimodalBytes',
    'overheadBytes',
    'safetyMarginBytes',
  ]);
  if (breakdown) {
    sanitized.breakdown = breakdown;
  }

  const budget = sanitizeNumericRecord(getOwnDataProperty(source, 'budget'), [
    'totalMemoryBytes',
    'liveAvailableBytes',
    'freeBytes',
    'processAvailableBytes',
    'advertisedMemoryBytes',
    'thresholdBytes',
    'appResidentBytes',
    'appPssBytes',
    'reclaimableBytes',
    'learnedSafeBudgetBytes',
    'effectiveBudgetBytes',
  ]);
  if (budget) {
    sanitized.budget = budget;
  }

  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function sanitizeBackendInitAttempt(value: unknown): EngineBackendInitAttempt | null {
  const source = asRecord(value);
  if (!source) {
    return null;
  }

  const candidate = getOwnDataProperty(source, 'candidate');
  const outcome = getOwnDataProperty(source, 'outcome');
  const profileSource = getOwnDataProperty(source, 'profileSource');
  const nGpuLayers = readFiniteNumber(source, 'nGpuLayers');
  const contextSize = readFiniteNumber(source, 'contextSize');
  const durationMs = readFiniteNumber(source, 'durationMs');
  const probableOom = readBoolean(source, 'probableOom');
  const speculativeEnabled = readBoolean(source, 'speculativeEnabled');
  if (
    (candidate !== 'cpu' && candidate !== 'gpu' && candidate !== 'npu')
    || (outcome !== 'success' && outcome !== 'error' && outcome !== 'skipped')
    || typeof profileSource !== 'string'
    || !SAFE_INIT_PROFILE_SOURCES.has(profileSource as EngineModelInitProfileSource)
    || nGpuLayers === undefined
    || contextSize === undefined
    || durationMs === undefined
    || probableOom === undefined
    || speculativeEnabled === undefined
  ) {
    return null;
  }

  const sanitized: EngineBackendInitAttempt = {
    candidate,
    nGpuLayers,
    contextSize,
    cacheTypeK: 'redacted',
    cacheTypeV: 'redacted',
    stateCacheBudgetMb: readFiniteNumber(source, 'stateCacheBudgetMb') ?? 0,
    stateCacheMaxCheckpoints:
      readFiniteNumber(source, 'stateCacheMaxCheckpoints')
      ?? PROMPT_STATE_CACHE_MAX_CHECKPOINTS,
    stateCacheEnabled: readBoolean(source, 'stateCacheEnabled') ?? false,
    stateCacheEligibility: 'unknown',
    stateCachePolicyReason: 'architecture_unknown',
    stateCachePolicyVersion: readFiniteNumber(source, 'stateCachePolicyVersion') ?? 0,
    promptStateCacheBytes: readFiniteNumber(source, 'promptStateCacheBytes') ?? 0,
    speculativeEnabled,
    profileSource: profileSource as EngineModelInitProfileSource,
    probableOom,
    durationMs,
    outcome,
  };
  const stateCacheEligibility = getOwnDataProperty(source, 'stateCacheEligibility');
  if (
    typeof stateCacheEligibility === 'string'
    && SAFE_PROMPT_STATE_CACHE_ELIGIBILITY.has(stateCacheEligibility)
  ) {
    sanitized.stateCacheEligibility =
      stateCacheEligibility as EngineBackendInitAttempt['stateCacheEligibility'];
  }
  const stateCachePolicyReason = getOwnDataProperty(source, 'stateCachePolicyReason');
  if (
    typeof stateCachePolicyReason === 'string'
    && SAFE_PROMPT_STATE_CACHE_POLICY_REASONS.has(stateCachePolicyReason)
  ) {
    sanitized.stateCachePolicyReason = stateCachePolicyReason;
  }
  const stateCacheArchitecture = getOwnDataProperty(source, 'stateCacheArchitecture');
  if (
    typeof stateCacheArchitecture === 'string'
    && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(stateCacheArchitecture)
  ) {
    sanitized.stateCacheArchitecture = stateCacheArchitecture;
  }
  for (const key of ['nBatch', 'nUbatch', 'deviceCount'] as const) {
    const numericValue = readFiniteNumber(source, key);
    if (numericValue !== undefined) {
      sanitized[key] = numericValue;
    }
  }
  const actualGpu = readBoolean(source, 'actualGpu');
  if (actualGpu !== undefined) {
    sanitized.actualGpu = actualGpu;
  }
  const failureCategory = getOwnDataProperty(source, 'failureCategory');
  if (typeof failureCategory === 'string' && SAFE_MODEL_INIT_FAILURE_CATEGORIES.has(failureCategory as EngineModelInitFailureCategory)) {
    sanitized.failureCategory = failureCategory as EngineModelInitFailureCategory;
  }
  const reasonNoGPU = getOwnDataProperty(source, 'reasonNoGPU');
  if (typeof reasonNoGPU === 'string' && SAFE_MODEL_INIT_FAILURE_CATEGORIES.has(reasonNoGPU as EngineModelInitFailureCategory)) {
    sanitized.reasonNoGPU = reasonNoGPU;
  }

  return sanitized;
}

function sanitizeModelLoadErrorDetails(
  ...sources: (Record<string, unknown> | null | undefined)[]
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  const numericKeys = [
    'fileSizeBytes',
    'totalMemoryBytes',
    'requestedModelSizeBytes',
    'resolvedContextSize',
    'requestedGpuLayers',
    'resolvedGpuLayers',
    'modelSizeBytes',
    'estimatedRuntimeBytes',
    'availableMemoryBytes',
    'freeMemoryBytes',
    'thresholdBytes',
    'reclaimableBytes',
    'totalBudgetBytes',
    'availableBudgetBytes',
    'effectiveAvailableBudgetBytes',
    'overBudgetRatio',
  ] as const;
  const booleanKeys = [
    'hasSystemMemorySnapshot',
    'lowMemorySignal',
    'autoSafeLoadProfile',
    'unsafeMemoryBypassedHardBlock',
    'didUseSafeLoadProfile',
    'lowMemory',
    'allowUnsafeMemoryLoad',
    'forceReload',
  ] as const;

  for (const source of sources) {
    if (!source) {
      continue;
    }

    for (const key of numericKeys) {
      const value = readFiniteNumber(source, key);
      if (value !== undefined) {
        sanitized[key] = value;
      }
    }
    for (const key of booleanKeys) {
      const value = readBoolean(source, key);
      if (value !== undefined) {
        sanitized[key] = value;
      }
    }

    for (const key of ['decision', 'confidence'] as const) {
      const value = getOwnDataProperty(source, key);
      const allowed = key === 'decision' ? SAFE_MEMORY_FIT_DECISIONS : SAFE_MEMORY_FIT_CONFIDENCE;
      if (typeof value === 'string' && allowed.has(value)) {
        sanitized[key] = value;
      }
    }

    for (const key of ['safeLoadProfile', 'requestedLoadProfile', 'attemptedLoadProfile'] as const) {
      const profile = sanitizeLoadProfile(getOwnDataProperty(source, key));
      if (profile) {
        sanitized[key] = profile;
      }
    }
    for (const key of ['memoryFit', 'safeMemoryFit', 'requestedMemoryFit'] as const) {
      const memoryFit = sanitizeMemoryFit(getOwnDataProperty(source, key));
      if (memoryFit) {
        sanitized[key] = memoryFit;
      }
    }

    const attempts = getOwnDataProperty(source, 'backendInitAttempts');
    if (Array.isArray(attempts)) {
      const sanitizedAttempts = attempts
        .slice(0, MAX_PRIVACY_SAFE_INIT_ATTEMPTS)
        .map(sanitizeBackendInitAttempt)
        .filter((attempt): attempt is EngineBackendInitAttempt => attempt !== null);
      if (sanitizedAttempts.length > 0) {
        sanitized.backendInitAttempts = sanitizedAttempts;
      }
    }
  }

  return sanitized;
}

function mergeTopLevelMediaPathsIntoLatestUserMessage(
  messages: readonly LlmChatMessage[],
  mediaPaths: readonly string[] | undefined,
): LlmChatMessage[] {
  const normalizedTopLevelMediaPaths = normalizeMediaPaths(mediaPaths);
  const resolvedMessages = messages.map(withResolvedMediaPaths);
  const latestUserMessageIndex = getLatestUserMessageIndex(resolvedMessages);

  if (latestUserMessageIndex < 0) {
    return resolvedMessages;
  }

  const existingMessageMediaPaths = new Set(getMessagesMediaPaths(resolvedMessages));
  const mediaPathsToAppend = normalizedTopLevelMediaPaths.filter(
    (mediaPath) => !existingMessageMediaPaths.has(mediaPath),
  );

  return resolvedMessages.map((message, index) => {
    if (index !== latestUserMessageIndex) {
      return message;
    }

    return withResolvedMediaPaths({
      ...message,
      mediaPaths: normalizeMediaPaths([
        ...getMessageLegacyMediaPaths(message),
        ...mediaPathsToAppend,
      ]),
    });
  });
}

function assertMultimodalReadyForMediaPaths(
  mediaPaths: readonly string[],
  readiness: LlmChatCompletionOptions['multimodalReadiness'],
  mediaPathOccurrenceCount = mediaPaths.length,
  expectedModelId?: string | null,
): void {
  if (mediaPathOccurrenceCount === 0) {
    return;
  }

  if (mediaPathOccurrenceCount > MAX_CHAT_IMAGE_ATTACHMENTS) {
    throw new AppError('chat_attachment_limit_exceeded', 'Too many image attachments.', {
      details: {
        mediaPathCount: mediaPathOccurrenceCount,
        limit: MAX_CHAT_IMAGE_ATTACHMENTS,
      },
    });
  }

  if (
    readiness?.status === 'ready'
    && readiness.support.includes('vision')
    && (!expectedModelId || readiness.modelId === expectedModelId)
  ) {
    return;
  }

  throw new AppError('multimodal_not_ready', 'Vision chat is not ready for image attachments.', {
    details: {
      readinessStatus: readiness?.status ?? 'unknown',
      readinessModelId: readiness?.modelId,
      expectedModelId: expectedModelId ?? undefined,
      mediaPathCount: mediaPathOccurrenceCount,
    },
  });
}

function assertMultimodalReadyForAudioInputs(
  audioInputCount: number,
  readiness: LlmChatCompletionOptions['multimodalReadiness'],
  expectedModelId?: string | null,
): void {
  if (audioInputCount === 0) {
    return;
  }

  if (
    readiness?.status === 'ready'
    && readiness.support.includes('audio')
    && (!expectedModelId || readiness.modelId === expectedModelId)
  ) {
    return;
  }

  throw new AppError('multimodal_not_ready', 'Audio chat is not ready for audio attachments.', {
    details: {
      readinessStatus: readiness?.status ?? 'unknown',
      readinessModelId: readiness?.modelId,
      expectedModelId: expectedModelId ?? undefined,
      audioInputCount,
    },
  });
}

function getSanitizedTemplateFormatterErrorMetadata(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const safeDetails = getPrivacySafeErrorLogDetails(error);
    return {
      errorType: safeDetails.errorName ?? 'Error',
      hasMessage: error.message.length > 0,
    };
  }

  return {
    errorType: typeof error,
  };
}

function normalizeArchitecturePrefix(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function resolveGgufArchitecturePrefixes(ggufMetadata?: Record<string, unknown>): string[] {
  if (!ggufMetadata) {
    return [];
  }

  const direct = normalizeArchitecturePrefix(ggufMetadata.architecture);
  const general = normalizeArchitecturePrefix(ggufMetadata['general.architecture']);
  const candidate = direct ?? general;
  if (!candidate) {
    return [];
  }

  const prefixes = new Set<string>();
  prefixes.add(candidate);
  const stripped = candidate.replace(/\d+$/u, '');
  if (stripped.length > 0) {
    prefixes.add(stripped);
  }

  return Array.from(prefixes);
}

function withPrefixes(prefixes: string[], suffixes: string[]): string[] {
  if (prefixes.length === 0 || suffixes.length === 0) {
    return [];
  }

  const keys: string[] = [];
  for (const prefix of prefixes) {
    for (const suffix of suffixes) {
      keys.push(`${prefix}.${suffix}`);
    }
  }
  return keys;
}

function resolveDerivedHeadDim({
  ggufMetadata,
  prefixes,
}: {
  ggufMetadata: Record<string, unknown> | undefined;
  prefixes: string[];
}): number | null {
  const embeddingLength = readNumericMetadata(
    ggufMetadata,
    ['nEmbd', 'n_embd', 'embedding_length', ...withPrefixes(prefixes, ['embedding_length'])],
  );
  const headCount = readNumericMetadata(
    ggufMetadata,
    ['nHead', 'n_head', 'attention.head_count', ...withPrefixes(prefixes, ['attention.head_count'])],
  );

  if (!embeddingLength || !headCount || embeddingLength <= 0 || headCount <= 0) {
    return null;
  }

  const raw = embeddingLength / headCount;
  if (!Number.isFinite(raw) || raw <= 0) {
    return null;
  }

  const rounded = Math.round(raw);
  if (rounded <= 0) {
    return null;
  }

  // Require near-integer to avoid wildly incorrect derivations.
  if (Math.abs(rounded - raw) > 1e-3) {
    return null;
  }

  return rounded;
}

function resolveKvCacheHeadDims(ggufMetadata?: Record<string, unknown>): { headDimK: number | null; headDimV: number | null } {
  const prefixes = resolveGgufArchitecturePrefixes(ggufMetadata);

  const headDimK = readNumericMetadata(
    ggufMetadata,
    [
      'nEmbdHeadK',
      'n_embd_head_k',
      'attention.key_length',
      ...withPrefixes(prefixes, ['attention.key_length']),
    ],
  ) ?? resolveDerivedHeadDim({ ggufMetadata, prefixes });

  const headDimV = readNumericMetadata(
    ggufMetadata,
    [
      'nEmbdHeadV',
      'n_embd_head_v',
      'attention.value_length',
      ...withPrefixes(prefixes, ['attention.value_length']),
    ],
  ) ?? headDimK;

  return {
    headDimK: headDimK && headDimK > 0 ? Math.round(headDimK) : null,
    headDimV: headDimV && headDimV > 0 ? Math.round(headDimV) : null,
  };
}

function mergeConsecutiveMessages(messages: LlmChatMessage[]): LlmChatMessage[] {
  const merged: LlmChatMessage[] = [];

  for (const message of messages) {
    const normalizedMessage = withResolvedMediaPaths(message);
    if (merged.length === 0) {
      merged.push(normalizedMessage);
      continue;
    }

    const lastMessage = merged[merged.length - 1];
    if (lastMessage.role === message.role) {
      const mediaPaths = normalizeMediaPaths([
        ...getMessageLegacyMediaPaths(lastMessage),
        ...getMessageLegacyMediaPaths(normalizedMessage),
      ]);
      const contentParts = [
        ...(lastMessage.contentParts ?? []),
        ...(normalizedMessage.contentParts ?? []),
      ];
      merged[merged.length - 1] = {
        ...lastMessage,
        role: lastMessage.role,
        content: `${lastMessage.content}\n\n${normalizedMessage.content}`,
        attachments: [
          ...(lastMessage.attachments ?? []),
          ...(normalizedMessage.attachments ?? []),
        ],
        ...(contentParts.length > 0 ? { contentParts } : null),
        ...(mediaPaths.length > 0 ? { mediaPaths } : null),
      };
      continue;
    }

    merged.push(normalizedMessage);
  }

  return merged;
}

function readFormattedChatType(formatted: unknown): string | null {
  if (!formatted || typeof formatted !== 'object') {
    return null;
  }

  const formattedType = (formatted as { type?: unknown }).type;
  if (typeof formattedType !== 'string') {
    return null;
  }

  const normalizedType = formattedType.trim();
  return normalizedType.length > 0 ? normalizedType : null;
}

function resolveStrictRoleSystemNormalization(formatted: unknown): StrictRoleSystemNormalization {
  if (!formatted || typeof formatted !== 'object') {
    return 'plain';
  }

  const formattedType = readFormattedChatType(formatted);
  if (formattedType === 'jinja') {
    return 'plain';
  }

  const formattedResult = formatted as { prompt?: unknown };
  const prompt = typeof formattedResult.prompt === 'string' ? formattedResult.prompt : '';
  const hasLlamaSystemBlock = /\[INST\][\s\S]*<<SYS>>[\s\S]*<<\/SYS>>/.test(prompt)
    || /^\s*<<SYS>>[\s\S]*<<\/SYS>>/.test(prompt);

  return hasLlamaSystemBlock
    ? 'llama'
    : 'plain';
}

function normalizeMessagesForStrictRoleAlternation(
  messages: LlmChatMessage[],
  options: { systemNormalization?: StrictRoleSystemNormalization } = {},
): LlmChatMessage[] {
  const systemNormalization = options.systemNormalization ?? 'plain';
  const systemParts: string[] = [];
  const nonSystemMessages: LlmChatMessage[] = [];

  for (const message of messages) {
    const content = message.content ?? '';
    const mediaInputCount = getMessageMediaPathOccurrences(message).length
      + countMessageAudioInputOccurrences(message);
    const textContentPartCount = countMessageTextContentOccurrences(message);
    if (content.trim().length === 0 && mediaInputCount === 0 && textContentPartCount === 0) {
      continue;
    }

    if (message.role === 'system') {
      if (content.trim().length > 0) {
        systemParts.push(content);
      }
      continue;
    }

    nonSystemMessages.push(withResolvedMediaPaths({ ...message, content }));
  }

  let merged = mergeConsecutiveMessages(nonSystemMessages);

  while (merged.length > 0 && merged[0].role === 'assistant') {
    merged = merged.slice(1);
  }

  const systemContent = systemParts.join('\n\n');
  const trimmedSystemContent = systemContent.trim();
  if (trimmedSystemContent.length > 0) {
    const normalizedSystemContent = systemNormalization === 'llama'
      ? (() => {
          const sysWrappedRegex = /^\s*<<SYS>>[\s\S]*<<\/SYS>>\s*$/;
          const isAlreadyWrapped = sysWrappedRegex.test(trimmedSystemContent);
          const cleanedSystemContent = isAlreadyWrapped
            ? trimmedSystemContent
            : trimmedSystemContent
                .replace(/<<SYS>>/g, '')
                .replace(/<<\/SYS>>/g, '')
                .trim();

          if (cleanedSystemContent.length === 0) {
            return '';
          }

          return isAlreadyWrapped
            ? cleanedSystemContent
            : `<<SYS>>\n${cleanedSystemContent}\n<</SYS>>`;
        })()
      : trimmedSystemContent;

    if (normalizedSystemContent.length === 0) {
      return mergeConsecutiveMessages(merged);
    }

    if (merged.length === 0) {
      merged = [{ role: 'user', content: normalizedSystemContent }];
    } else if (merged[0].role === 'user') {
      merged[0] = { ...merged[0], role: 'user', content: `${normalizedSystemContent}\n\n${merged[0].content}` };
    } else {
      merged.unshift({ role: 'user', content: normalizedSystemContent });
    }
  }

  return mergeConsecutiveMessages(merged);
}

class LLMEngineService {
  private context: LlamaContext | null = null;
  private queuedPromptCache: { threadId?: string } | null = null;
  private readonly promptSession = new ChatPromptSession();
  private activeNativeInitParams: LlamaContextInitParams | null = null;
  private nextParallelRequestId = 0;
  private comparisonDiagnostics: ComparisonMemoryProfile | undefined;
  private comparisonDiagnosticsOwner: { modelId: string; fileIdentity: string; profileIdentity: string } | undefined;
  private comparisonOperation: {
    controller: AbortController;
    phase: AuxiliaryContextRequest;
    cancelled: Set<0 | 1>;
    handles: Map<0 | 1, ReturnType<typeof startParallelCompletion>>;
    drains: Promise<unknown>[];
  } | null = null;
  private contextGeneration = 0;
  private activeContextSize = DEFAULT_CONTEXT_SIZE;
  private activeGpuLayers: number | null = null;
  private safeModeLoadLimits: {
    maxContextTokens: number;
    requestedGpuLayers: number;
    loadedGpuLayers: number;
  } | null = null;
  private activeBackendMode: EngineBackendMode = 'unknown';
  private activeBackendDevices: string[] = [];
  private activeBackendReasonNoGpu: string | null = null;
  private activeBackendSystemInfo: string | null = null;
  private activeBackendAndroidLib: string | null = null;
  private requestedGpuLayers: number | null = null;
  private actualGpuAccelerated: boolean | null = null;
  private requestedBackendPolicy: EngineBackendPolicy | null = null;
  private effectiveBackendPolicy: EngineBackendPolicy | null = null;
  private backendPolicyReasons: string[] = [];
  private backendInitAttemptsSnapshot: EngineBackendInitAttempt[] = [];
  private initGpuLayers: number | null = null;
  private initDevices: string[] | null = null;
  private initCacheTypeK: string | null = null;
  private initCacheTypeV: string | null = null;
  private requestedLoadParameters: ModelLoadParameters | null = null;
  private effectiveLoadParameters: ModelLoadParameters | null = null;
  private activeLoraAdapters: ResolvedLoraProfile['adapters'] = [];
  private uncertainLoraPaths = new Set<string>();
  private initFlashAttnType: 'auto' | 'on' | 'off' | null = null;
  private initUseMmap: boolean | null = null;
  private initUseMlock: boolean | null = null;
  private initNParallel: number | null = null;
  private initNThreads: number | null = null;
  private initCpuMask: string | null = null;
  private initCpuStrict: boolean | null = null;
  private initNBatch: number | null = null;
  private initNUbatch: number | null = null;
  private initKvUnified: boolean | null = null;
  private preparedRequestCache = new PreparedLlamaRequestCache();
  private state: EngineState = {
    status: EngineStatus.IDLE,
    loadProgress: 0,
    diagnostics: {
      backendMode: 'unknown',
      backendDevices: [],
    },
  };
  private lastModelLoadError: AppError | null = null;
  private lastModelLoadErrorScope: string | null = null;
  private listeners: Set<StateListener> = new Set();
  private hwUnsubscribe?: () => void;
  private initPromise: Promise<void> | null = null;
  private operationQueue: Promise<void> = Promise.resolve();
  private exclusiveOperationCount = 0;
  private localToolRun: {
    token: symbol; controller: AbortController; settled: Promise<void>;
    contextIdentity: string; loadIdentity: string; handoffActive: boolean;
    assertSelectionCanPublish: () => void;
  } | null = null;

  /** Reserve between completions without holding the non-reentrant native queue. */
  public beginLocalToolRun(expectedModelId: string) {
    if (this.localToolRun || this.auxiliaryOperation || this.autotuneReserved
      || this.exclusiveOperationCount > 0 || this.isUnloading || this.initPromise
      || this.hasActiveCompletion() || this.contextOperationRunner.hasActiveChatBlocking()) {
      throw new AppError('engine_busy', 'The engine is busy.');
    }
    this.assertExpectedCompletionModel(expectedModelId);
    this.getReadyContextOrThrow();
    const contextIdentity = this.getPromptContextIdentity();
    const modelAtStart = registry.getModel(expectedModelId);
    const modelIdentity = modelAtStart ? getCompanionBindingIdentity(modelAtStart) : null;
    const loadIdentity = auxiliaryLoadProfileIdentity(this.getEffectiveLoadParameters());
    const controller = new AbortController();
    let resolveSettled!: () => void;
    const settled = new Promise<void>(resolve => { resolveSettled = resolve; });
    const owner = { token: Symbol('local-tool-run'), controller, settled,
      contextIdentity, loadIdentity, handoffActive: false, assertSelectionCanPublish: (): void => undefined };
    // Preempt passive probes just like ordinary prompt preparation. The native
    // queue retains their raw work until it drains before admitting this owner.
    const release = this.beginPromptPreparation();
    this.localToolRun = owner;
    let finished = false;
    const assertSelectionCanPublish = () => {
      if (finished || this.localToolRun !== owner
        || (() => {
          const current = registry.getModel(expectedModelId);
          return (current ? getCompanionBindingIdentity(current) : null) !== modelIdentity;
        })()) {
        throw new AppError('engine_busy', 'The local tool run was cancelled.');
      }
    };
    owner.assertSelectionCanPublish = assertSelectionCanPublish;
    const assertCanPublish = () => {
      assertSelectionCanPublish();
      if (owner.handoffActive || this.getPromptContextIdentity() !== owner.contextIdentity
        || auxiliaryLoadProfileIdentity(this.getEffectiveLoadParameters()) !== owner.loadIdentity) {
        throw new AppError('engine_busy', 'The local tool run was cancelled.');
      }
      this.assertExpectedCompletionModel(expectedModelId);
    };
    return {
      token: owner.token,
      signal: controller.signal,
      // Stop prevents further actions, but a settled parsed reply still belongs
      // to this lease until its context/model identity changes or it finishes.
      assertCanPublish,
      // This check does not authorize native chat dispatch while A is suspended.
      assertSelectionCurrent: () => {
        assertSelectionCanPublish();
        if (controller.signal.aborted) throw new AppError('engine_busy', 'The local tool run was cancelled.');
      },
      assertRestorationSelectionCurrent: assertSelectionCanPublish,
      assertCurrent: () => {
        assertCanPublish();
        if (controller.signal.aborted) {
          throw new AppError('engine_busy', 'The local tool run was cancelled.');
        }
      },
      finish: () => {
        if (finished) return;
        finished = true;
        release();
        if (this.localToolRun === owner) this.localToolRun = null;
        resolveSettled();
      },
    };
  }

  private assertLocalToolRunOwner(token?: symbol, allowCancelledRestore = false): void {
    if (this.localToolRun && (this.localToolRun.token !== token
      || (this.localToolRun.controller.signal.aborted && !allowCancelledRestore))) {
      throw new AppError('engine_busy', 'A local tool run owns the engine.');
    }
    if (token && !this.localToolRun) throw new AppError('engine_busy', 'The local tool run has ended.');
  }

  private auxiliaryOperation: AuxiliaryOperationOwner | null = null;
  private auxiliaryRestoreError: string | undefined;
  private autotuneReserved = false;
  private contextOperationRunner = new ContextOperationRunner();
  private completionRunner = new ActiveCompletionRunner<LlamaCompletionResult>();
  private isUnloading = false;
  private activeCalibrationSession: CalibrationSession | null = null;
  private activeMemoryEstimate: ActiveMemoryEstimate | null = null;
  private loadedArtifactIdentity: LoadedModelArtifactIdentity | null = null;
  private activeMultimodalContext: ActiveMultimodalContext | null = null;
  private configuredSpeculativeDecoding: ModelSpeculativeDecodingConfig | null = null;
  private activeSpeculativeDecoding: ModelSpeculativeDecodingConfig | null = null;
  private activeSpeculativeDraftPath: string | null = null;
  private speculativeDecodingFallbackReason: MtpFallbackReason | null = null;
  private speculativeDraftSizeBytes: number | null = null;
  private speculativeMemorySession: SpeculativeMemorySession | null = null;
  private lastCompletionTelemetry: InferenceCompletionTelemetry | null = null;
  private lastGenerationDiagnostics: NonNullable<EngineState['diagnostics']>['generation'] | null = null;
  private activePromptStateCachePolicy: PromptStateCachePolicy | null = null;
  private loadedContextDisablesContextShiftForMultimodal = false;
  private pendingMultimodalReadinessRefresh: MultimodalReadinessRefreshRequest | null = null;
  private pendingMultimodalReadinessRefreshPromise: Promise<void> | null = null;
  private orphanedContextOperationDrains = new Set<Promise<void>>();
  private orphanedContextReleasePromise: Promise<void> | null = null;
  private orphanedContextReleaseError: AppError | null = null;
  private orphanedContextReleaseTerminalReason:
    | 'drain_timeout'
    | 'release_failed'
    | 'model_init_watchdog'
    | null = null;
  private orphanedContextReleaseWatchActive = false;
  private contextRecoveryStatus: EngineContextRecoveryStatus = 'idle';
  private contextRecoveryModelId: string | null = null;
  private contextRecoveryAttempt = 0;
  private contextRecoveryPromise: Promise<void> | null = null;
  private thinkingCapabilityProbeBlocksByModelId = new Map<string, ModelThinkingProbeBlockedMarker>();
  private lastLifecycleEvent: EngineLifecycleEvent | null = null;
  private lastLifecycleError: string | null = null;
  private recentMultimodalDiagnostics: MultimodalDiagnosticsSummary | null = null;

  private get contextOperationQueue(): Promise<void> {
    return this.contextOperationRunner.queue;
  }

  private set contextOperationQueue(value: Promise<void>) {
    this.contextOperationRunner.queue = value;
  }

  private get activeContextOperationPromises(): Set<Promise<unknown>> {
    return this.contextOperationRunner.activePromises;
  }

  private get activeContextOperationRejects(): Map<Promise<unknown>, (error: unknown) => void> {
    return this.contextOperationRunner.activeRejects;
  }

  private get contextOperationCancelGeneration(): number {
    return this.contextOperationRunner.cancelGeneration;
  }

  private set contextOperationCancelGeneration(value: number) {
    this.contextOperationRunner.cancelGeneration = value;
  }

  private get contextOperationGenerationOwnedCancelGeneration(): number {
    return this.contextOperationRunner.generationOwnedCancelGeneration;
  }

  private get contextOperationChatBlockingCancelGeneration(): number {
    return this.contextOperationRunner.chatBlockingCancelGeneration;
  }

  private get activeCompletionPromise(): Promise<LlamaCompletionResult> | null {
    return this.completionRunner.activePromise;
  }

  private get activeCompletionDriverPromise(): Promise<unknown> | null {
    return this.completionRunner.getActiveDriverPromise();
  }

  private set activeCompletionPromise(value: Promise<LlamaCompletionResult> | null) {
    this.completionRunner.activePromise = value;
    if (value === null) {
      this.completionRunner.activeDriverPromise = null;
    }
  }

  private get activeCompletionReject(): ((error: unknown) => void) | null {
    return this.completionRunner.activeReject;
  }

  private set activeCompletionReject(value: ((error: unknown) => void) | null) {
    this.completionRunner.activeReject = value;
  }

  private get completionInterruptGeneration(): number {
    return this.completionRunner.interruptGeneration;
  }

  private set completionInterruptGeneration(value: number) {
    this.completionRunner.interruptGeneration = value;
  }

  constructor() {
    this.hwUnsubscribe = hardwareListenerService.subscribe((status) => {
      if (status.isLowMemory && this.auxiliaryOperation) {
        // B's handle is local to the auxiliary transaction. Invalidate its
        // result/restore now; the native operation still owns memory until drain.
        this.invalidateAuxiliaryContextOperation();
      }
      if (status.isLowMemory && this.context) {
        this.handleLowMemoryUnload();
      }
    });
  }

  private handleLowMemoryUnload(): void {
    if (!this.context || this.isUnloading) {
      return;
    }

    if (process.env.NODE_ENV !== 'test') {
      console.warn('[LLMEngine] Low memory warning - unloading model');
    }

    void this.unload().catch((error) => {
      this.lastLifecycleEvent = 'low_memory_unload_failed';
      this.lastLifecycleError = LOW_MEMORY_UNLOAD_FAILURE_MESSAGE;
      this.updateState({
        ...this.state,
        status: EngineStatus.ERROR,
        lastError: LOW_MEMORY_UNLOAD_FAILURE_MESSAGE,
      });

      if (process.env.NODE_ENV !== 'test') {
        console.warn('[LLMEngine] Failed to unload model after low memory warning', buildSafeErrorLogDetails(error));
      }
    });
  }

  private setContext(context: LlamaContext | null): void {
    if (this.context !== context) {
      this.activeMemoryEstimate = null;
      this.activeMultimodalContext = null;
      this.activeSpeculativeDecoding = null;
      this.activeSpeculativeDraftPath = null;
      this.pendingMultimodalReadinessRefresh = null;
      this.loadedContextDisablesContextShiftForMultimodal = false;
    }
    this.context = context;
    this.queuedPromptCache = null;
    this.promptSession.reset();
    this.contextGeneration += 1;
    exactPromptTokenCache.invalidateContext();
    this.preparedRequestCache.clear();
  }

  private toPositiveByteCount(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.round(value)
      : null;
  }

  private normalizeArtifactString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }

    const normalized = value.trim();
    return normalized.length > 0 ? normalized : null;
  }

  private toArtifactTimestamp(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? value
      : null;
  }

  private resolveArtifactFallbackDownloadMarker(model: ModelMetadata): number | null {
    return this.toArtifactTimestamp(model.downloadIntegrity?.checkedAt)
      ?? this.toArtifactTimestamp(model.downloadedAt);
  }

  private buildLoadedModelArtifactIdentity({
    localPath,
    resolvedArtifactInfo,
    fallbackDownloadMarker,
  }: {
    localPath: string;
    resolvedArtifactInfo: ResolvedModelArtifactInfo;
    fallbackDownloadMarker: number | null;
  }): LoadedModelArtifactIdentity {
    const modificationTime = this.toArtifactTimestamp(resolvedArtifactInfo.fileInfo.modificationTime);

    return {
      localPath: this.normalizeArtifactString(localPath),
      resolvedPath: this.normalizeArtifactString(resolvedArtifactInfo.modelPath),
      sizeBytes: this.toPositiveByteCount(resolvedArtifactInfo.fileInfo.size),
      modificationTime,
      fallbackDownloadMarker: modificationTime === null ? fallbackDownloadMarker : null,
    };
  }

  private areLoadedModelArtifactIdentitiesEqual(
    previous: LoadedModelArtifactIdentity | null,
    current: LoadedModelArtifactIdentity,
  ): boolean {
    return previous !== null
      && previous.localPath === current.localPath
      && previous.resolvedPath === current.resolvedPath
      && previous.sizeBytes === current.sizeBytes
      && previous.modificationTime === current.modificationTime
      && previous.fallbackDownloadMarker === current.fallbackDownloadMarker;
  }

  private buildActiveMultimodalContext({
    modelId,
    projector,
    resolvedProjector,
  }: {
    modelId: string;
    projector: ProjectorArtifact;
    resolvedProjector: ResolvedProjectorArtifactInfo;
  }): ActiveMultimodalContext {
    const modificationTime = this.toArtifactTimestamp(resolvedProjector.fileInfo.modificationTime);

    return {
      modelId,
      projectorId: projector.id,
      projectorOwnerModelId: this.normalizeArtifactString(projector.ownerModelId),
      projectorRepoId: this.normalizeArtifactString(projector.repoId),
      projectorOwnerVariantId: this.normalizeArtifactString(projector.ownerVariantId),
      projectorFileName: this.normalizeArtifactString(projector.fileName),
      projectorDownloadUrl: this.normalizeArtifactString(projector.downloadUrl),
      projectorHfRevision: this.normalizeArtifactString(projector.hfRevision),
      projectorSha256: this.normalizeArtifactString(projector.sha256),
      projectorLocalPath: this.normalizeArtifactString(resolvedProjector.localPath),
      projectorResolvedPath: this.normalizeArtifactString(resolvedProjector.projectorPath),
      projectorSizeBytes: this.toPositiveByteCount(resolvedProjector.fileInfo.size),
      projectorModificationTime: modificationTime,
      projectorFallbackMarker: modificationTime === null
        ? this.resolveProjectorFallbackMarker(projector, resolvedProjector)
        : null,
    };
  }

  private resolveProjectorFallbackMarker(
    projector: ProjectorArtifact,
    resolvedProjector: ResolvedProjectorArtifactInfo,
  ): string {
    return JSON.stringify([
      this.normalizeArtifactString(projector.sha256),
      this.normalizeArtifactString(projector.downloadUrl),
      this.normalizeArtifactString(projector.hfRevision),
      this.normalizeArtifactString(projector.fileName),
      this.normalizeArtifactString(projector.repoId),
      this.normalizeArtifactString(projector.ownerModelId),
      this.normalizeArtifactString(projector.ownerVariantId),
      this.normalizeArtifactString(resolvedProjector.localPath),
      this.normalizeArtifactString(resolvedProjector.projectorPath),
    ]);
  }

  private resolvePersistedCompanionDownloadMarker({
    modificationTime,
    integrity,
    updatedAt,
    metadataParts,
  }: {
    modificationTime: unknown;
    integrity?: { kind: 'sha256' | 'size'; sizeBytes: number; checkedAt: number; sha256?: string };
    updatedAt?: number;
    metadataParts: readonly unknown[];
  }): string | null {
    const normalizedModificationTime = this.toArtifactTimestamp(modificationTime);
    if (normalizedModificationTime !== null) {
      return `mtime:${normalizedModificationTime}`;
    }

    const integrityCheckedAt = this.toArtifactTimestamp(integrity?.checkedAt);
    if (integrity && integrityCheckedAt !== null) {
      return `integrity:${JSON.stringify({
        kind: integrity.kind,
        sizeBytes: this.toPositiveByteCount(integrity.sizeBytes),
        sha256: this.normalizeArtifactString(integrity.sha256),
        checkedAt: integrityCheckedAt,
      })}`;
    }

    const normalizedUpdatedAt = this.toArtifactTimestamp(updatedAt);
    if (normalizedUpdatedAt !== null) {
      return `updated:${normalizedUpdatedAt}`;
    }

    const normalizedMetadata = metadataParts.map((part) => this.normalizeArtifactString(part));
    return normalizedMetadata.some((part) => part !== null)
      ? `metadata:${JSON.stringify(normalizedMetadata)}`
      : null;
  }

  private isActiveMultimodalContextForResolvedProjector({
    activeMultimodalContext,
    modelId,
    projector,
    resolvedProjector,
  }: {
    activeMultimodalContext: ActiveMultimodalContext | null;
    modelId: string;
    projector: ProjectorArtifact;
    resolvedProjector: ResolvedProjectorArtifactInfo;
  }): boolean {
    if (!activeMultimodalContext) {
      return false;
    }

    const current = this.buildActiveMultimodalContext({ modelId, projector, resolvedProjector });
    return activeMultimodalContext.modelId === current.modelId
      && activeMultimodalContext.projectorId === current.projectorId
      && activeMultimodalContext.projectorOwnerModelId === current.projectorOwnerModelId
      && activeMultimodalContext.projectorRepoId === current.projectorRepoId
      && activeMultimodalContext.projectorOwnerVariantId === current.projectorOwnerVariantId
      && activeMultimodalContext.projectorFileName === current.projectorFileName
      && activeMultimodalContext.projectorDownloadUrl === current.projectorDownloadUrl
      && activeMultimodalContext.projectorHfRevision === current.projectorHfRevision
      && activeMultimodalContext.projectorSha256 === current.projectorSha256
      && activeMultimodalContext.projectorLocalPath === current.projectorLocalPath
      && activeMultimodalContext.projectorResolvedPath === current.projectorResolvedPath
      && activeMultimodalContext.projectorSizeBytes === current.projectorSizeBytes
      && activeMultimodalContext.projectorModificationTime === current.projectorModificationTime
      && activeMultimodalContext.projectorFallbackMarker === current.projectorFallbackMarker;
  }

  private buildProjectorResolutionOperationCacheKey(modelId: string, projector: ProjectorArtifact): string {
    return JSON.stringify([
      modelId,
      this.normalizeArtifactString(projector.id),
      this.normalizeArtifactString(projector.localPath),
      this.normalizeArtifactString(projector.fileName),
      this.normalizeArtifactString(projector.sha256),
      this.normalizeArtifactString(projector.downloadUrl),
      this.normalizeArtifactString(projector.hfRevision),
      this.normalizeArtifactString(projector.repoId),
      this.normalizeArtifactString(projector.ownerModelId),
      this.normalizeArtifactString(projector.ownerVariantId),
    ]);
  }

  private resolveProjectorFilePathForOperation({
    modelId,
    projector,
    operationCache,
  }: {
    modelId: string;
    projector: ProjectorArtifact;
    operationCache?: ProjectorResolutionOperationCache;
  }): Promise<ResolvedProjectorArtifactInfo> {
    if (!operationCache) {
      return resolveProjectorFilePathOrThrow({ modelId, projector });
    }

    const cacheKey = this.buildProjectorResolutionOperationCacheKey(modelId, projector);
    const cachedResolution = operationCache.get(cacheKey);
    if (cachedResolution) {
      return cachedResolution;
    }

    let resolutionPromise!: Promise<ResolvedProjectorArtifactInfo>;
    resolutionPromise = resolveProjectorFilePathOrThrow({ modelId, projector }).catch((error) => {
      if (operationCache.get(cacheKey) === resolutionPromise) {
        operationCache.delete(cacheKey);
      }
      throw error;
    });
    operationCache.set(cacheKey, resolutionPromise);
    return resolutionPromise;
  }

  private isMultimodalReadinessInitializationCurrent({
    modelId,
    context,
    cancellation,
  }: {
    modelId: string;
    context: LlamaContext;
    cancellation?: ContextOperationCancellationToken;
  }): boolean {
    return cancellation?.isCancelled() !== true
      && !this.isUnloading
      && this.context === context
      && this.state.activeModelId === modelId
      && (
        this.state.status === EngineStatus.READY
        || this.state.status === EngineStatus.INITIALIZING
      );
  }

  private isMultimodalReadinessRefreshCurrent(refresh: {
    modelId: string;
    context: LlamaContext;
  }): boolean {
    return !this.isUnloading
      && this.context === refresh.context
      && this.state.activeModelId === refresh.modelId
      && this.state.status === EngineStatus.READY;
  }

  private shouldAbortBackgroundReadinessReloadBeforeUnload(
    refresh: MultimodalReadinessRefreshRequest | undefined,
  ): boolean {
    if (!refresh) {
      return false;
    }

    if (!this.isMultimodalReadinessRefreshCurrent(refresh)) {
      return true;
    }

    if (
      !this.activeCompletionPromise
      && this.contextOperationRunner.isAdmissionAllowed('passive_readiness')
    ) {
      return false;
    }

    this.queueMultimodalReadinessRefresh(refresh);
    return true;
  }

  private resolveSnapshotAppUsedBytes(snapshot: SystemMemorySnapshot | null): number | null {
    if (!snapshot) {
      return null;
    }

    return this.toPositiveByteCount(snapshot.appUsedBytes)
      ?? this.toPositiveByteCount(snapshot.appPssBytes)
      ?? this.toPositiveByteCount(snapshot.appResidentBytes);
  }

  private resolveObservedLoadResidentDelta(session: CalibrationSession | null): number | null {
    if (!session?.beforeLoadSnapshot) {
      return null;
    }

    const afterLoadSnapshot = session.afterFirstTokenSnapshot ?? session.afterModelInitSnapshot;
    const beforeLoadBytes = this.resolveSnapshotAppUsedBytes(session.beforeLoadSnapshot);
    const afterLoadBytes = this.resolveSnapshotAppUsedBytes(afterLoadSnapshot);
    if (beforeLoadBytes === null || afterLoadBytes === null) {
      return null;
    }

    return this.toPositiveByteCount(afterLoadBytes - beforeLoadBytes);
  }

  private resolvePredictedLoadResidentBytes(predictedFit: MemoryFitResult | null): number | null {
    if (!predictedFit) {
      return null;
    }

    const withoutSafetyMargin = predictedFit.requiredBytes - Math.max(0, predictedFit.breakdown.safetyMarginBytes);
    return this.toPositiveByteCount(withoutSafetyMargin);
  }

  private resolveActiveContextEstimatedReclaimableBytes(): {
    bytes: number;
    source: ModelUnloadReclaimEstimate['source'];
  } | null {
    const session = this.activeCalibrationSession;
    const observedBytes = this.resolveObservedLoadResidentDelta(session);
    if (observedBytes !== null) {
      return { bytes: observedBytes, source: 'observed_load_delta' };
    }

    const predictedBytes = this.resolvePredictedLoadResidentBytes(session?.predictedFit ?? null);
    if (predictedBytes !== null) {
      return { bytes: predictedBytes, source: 'predicted_load_footprint' };
    }

    return null;
  }

  private resolveObservedFreedBytes(
    beforeUnloadSnapshot: SystemMemorySnapshot | null,
    afterUnloadSnapshot: SystemMemorySnapshot | null,
  ): number {
    if (!beforeUnloadSnapshot || !afterUnloadSnapshot) {
      return 0;
    }

    const beforeAppBytes = this.resolveSnapshotAppUsedBytes(beforeUnloadSnapshot);
    const afterAppBytes = this.resolveSnapshotAppUsedBytes(afterUnloadSnapshot);
    const appDropBytes = beforeAppBytes !== null && afterAppBytes !== null
      ? Math.max(0, beforeAppBytes - afterAppBytes)
      : 0;
    const availableGainBytes = Math.max(0, afterUnloadSnapshot.availableBytes - beforeUnloadSnapshot.availableBytes);

    return Math.round(Math.max(appDropBytes, availableGainBytes));
  }

  private buildModelUnloadReclaimEstimate({
    previousModelId,
    estimatedReclaimableBytes,
    source,
    beforeUnloadSnapshot,
    afterUnloadSnapshot,
  }: {
    previousModelId: string | null;
    estimatedReclaimableBytes: number;
    source: ModelUnloadReclaimEstimate['source'];
    beforeUnloadSnapshot: SystemMemorySnapshot | null;
    afterUnloadSnapshot: SystemMemorySnapshot | null;
  }): ModelUnloadReclaimEstimate | null {
    if (!beforeUnloadSnapshot || !afterUnloadSnapshot) {
      return null;
    }

    if (afterUnloadSnapshot?.lowMemory === true || afterUnloadSnapshot?.pressureLevel === 'critical') {
      return null;
    }

    const totalBytes = this.toPositiveByteCount(afterUnloadSnapshot?.totalBytes)
      ?? this.toPositiveByteCount(beforeUnloadSnapshot?.totalBytes)
      ?? 0;
    const maxReclaimableBytes = totalBytes > 0
      ? Math.round(totalBytes * MAX_UNLOAD_RECLAIM_FRACTION_OF_TOTAL_MEMORY)
      : estimatedReclaimableBytes;
    const observedFreedBytes = this.resolveObservedFreedBytes(beforeUnloadSnapshot, afterUnloadSnapshot);
    const remainingReclaimableBytes = Math.max(0, estimatedReclaimableBytes - observedFreedBytes);
    const budgetReclaimableBytes = Math.min(remainingReclaimableBytes, maxReclaimableBytes);

    if (!Number.isFinite(budgetReclaimableBytes) || budgetReclaimableBytes <= 0) {
      return null;
    }

    return {
      previousModelId,
      source,
      estimatedReclaimableBytes: Math.round(estimatedReclaimableBytes),
      budgetReclaimableBytes: Math.round(budgetReclaimableBytes),
      observedFreedBytes,
      beforeUnloadSnapshot,
      afterUnloadSnapshot,
    };
  }

  private withRecentUnloadReclaimableBudget(
    snapshot: SystemMemorySnapshot | null,
    recentUnloadReclaim: ModelUnloadReclaimEstimate | null,
  ): SystemMemorySnapshot | null {
    if (!snapshot || !recentUnloadReclaim || recentUnloadReclaim.budgetReclaimableBytes <= 0) {
      return snapshot;
    }

    if (snapshot.lowMemory || snapshot.pressureLevel === 'critical') {
      return snapshot;
    }

    return {
      ...snapshot,
      reclaimableBytes: recentUnloadReclaim.budgetReclaimableBytes,
    };
  }

  private summarizeRecentUnloadReclaim(
    recentUnloadReclaim: ModelUnloadReclaimEstimate | null,
  ): Record<string, unknown> | undefined {
    if (!recentUnloadReclaim) {
      return undefined;
    }

    return {
      previousModelId: recentUnloadReclaim.previousModelId,
      source: recentUnloadReclaim.source,
      estimatedReclaimableBytes: recentUnloadReclaim.estimatedReclaimableBytes,
      budgetReclaimableBytes: recentUnloadReclaim.budgetReclaimableBytes,
      observedFreedBytes: recentUnloadReclaim.observedFreedBytes,
      hasBeforeUnloadSnapshot: recentUnloadReclaim.beforeUnloadSnapshot !== null,
      hasAfterUnloadSnapshot: recentUnloadReclaim.afterUnloadSnapshot !== null,
    };
  }

  private getReadyContextOrThrow(): { context: LlamaContext; generation: number } {
    if (this.isUnloading) {
      throw new AppError('engine_unloading', 'The model engine is unloading. Please wait a moment.');
    }

    this.assertContextRecoveryNotRequired();

    const context = this.context;
    if (!context || this.state.status !== EngineStatus.READY) {
      throw new AppError('engine_not_ready', 'Engine not ready');
    }

    return { context, generation: this.contextGeneration };
  }

  public assertContextRecoveryNotRequired(): void {
    if (this.contextRecoveryStatus !== 'idle') {
      throw new AppError('engine_recovery_required', THINKING_CAPABILITY_PROBE_TIMEOUT_MESSAGE);
    }
  }

  private assertExpectedCompletionModel(
    expectedModelId: string | undefined,
    { allowMatchingInitialization = false }: {
      allowMatchingInitialization?: boolean;
    } = {},
  ): void {
    if (expectedModelId === undefined) {
      return;
    }

    const normalizedExpectedModelId = expectedModelId.trim();
    const engineModelId = typeof this.state.activeModelId === 'string'
      ? this.state.activeModelId.trim()
      : '';
    const hasUsableModelState = this.state.status === EngineStatus.READY
      || (
        allowMatchingInitialization
        && this.state.status === EngineStatus.INITIALIZING
        && this.initPromise !== null
      );
    if (
      normalizedExpectedModelId.length === 0
      || engineModelId.length === 0
      || !hasUsableModelState
      || !this.context
    ) {
      performanceMonitor.incrementCounter('chat.modelMismatchBlocked');
      throw new AppError(
        'chat_model_not_loaded',
        'The conversation model is not loaded.',
        {
          details: {
            expectedThreadModelId: normalizedExpectedModelId || null,
            engineModelId: engineModelId || null,
          },
        },
      );
    }

    if (engineModelId !== normalizedExpectedModelId) {
      performanceMonitor.incrementCounter('chat.modelMismatchBlocked');
      throw new AppError(
        'chat_model_mismatch',
        'The loaded model does not match the conversation model.',
        {
          details: {
            expectedThreadModelId: normalizedExpectedModelId,
            engineModelId,
          },
        },
      );
    }
  }

  private assertContextStillCurrent(context: LlamaContext, generation: number): void {
    if (this.isUnloading) {
      throw new AppError('engine_unloading', 'The model engine is unloading. Please wait a moment.');
    }

    if (this.context !== context || this.contextGeneration !== generation || this.state.status !== EngineStatus.READY) {
      throw new AppError('engine_not_ready', 'Engine context changed during operation');
    }
  }

  private assertCompletionNotInterrupted(generation: number): void {
    this.completionRunner.assertNotInterrupted(
      generation,
      () => this.createCompletionInterruptedError(),
    );
  }

  private createCompletionInterruptedError(): AppError {
    return new AppError('engine_not_ready', 'Completion was interrupted before generation started');
  }

  private trackContextOperation<T>(
    operation: (cancellation: ContextOperationCancellationToken) => Promise<T>,
    options: {
      readonly chatBlocking?: boolean;
      readonly generationOwned?: boolean;
      readonly priority?: ContextOperationPriority;
      readonly startTimeoutMs?: number;
      readonly createStartTimeoutError?: () => unknown;
      readonly runtimeTimeoutMs?: number;
      readonly createRuntimeTimeoutError?: () => unknown;
      readonly onRuntimeTimeout?: (error: unknown) => void | Promise<void>;
      readonly softRuntimeTimeoutMs?: number;
      readonly createSoftRuntimeTimeoutError?: () => unknown;
    } = {},
  ): Promise<T> {
    return this.contextOperationRunner.track(
      operation,
      () => new AppError('engine_unloading', CONTEXT_OPERATION_UNLOAD_TIMEOUT_MESSAGE),
      {
        ...options,
        createPriorityPreemptionError: () => new AppError(
          'engine_busy',
          CONTEXT_OPERATION_STOP_MESSAGE,
        ),
      },
    );
  }

  private waitForActiveContextOperations(options: {
    timeoutMs?: number;
    chatBlocking?: boolean;
    generationOwned?: boolean;
  } = {}): Promise<ContextOperationDrainResult> {
    return this.contextOperationRunner.waitForActive(options);
  }

  public hasActiveContextOperation(): boolean {
    return this.localToolRun !== null || this.contextOperationRunner.hasActive() || this.orphanedContextOperationDrains.size > 0;
  }

  public hasActiveChatBlockingContextOperation(): boolean {
    return this.localToolRun !== null || this.contextOperationRunner.hasActiveChatBlocking();
  }

  public beginPromptPreparation(): () => void {
    if (this.isUnloading) {
      throw new AppError('engine_unloading', 'The model engine is unloading. Please wait a moment.');
    }

    return this.contextOperationRunner.reserve(
      'prompt_preparation',
      new AppError('engine_busy', CONTEXT_OPERATION_STOP_MESSAGE),
    );
  }

  public async cancelActiveContextOperations(options: { timeoutMs?: number; detachOnTimeout?: boolean } = {}): Promise<ContextOperationDrainResult> {
    const timeoutMs = options.timeoutMs ?? CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS;
    // Establish the cache boundary synchronously. Promise rejection propagates
    // through microtasks, so waiting for it alone leaves an immediate retry able
    // to join the cancelled in-flight entry.
    const toolRunAtCancellation = this.localToolRun;
    toolRunAtCancellation?.controller.abort();
    if (toolRunAtCancellation) void this.interruptActiveCompletion().catch(() => undefined);
    exactPromptTokenCache.detachInFlight();
    this.contextOperationRunner.cancelGenerationOwned(
      new AppError('engine_busy', CONTEXT_OPERATION_STOP_MESSAGE),
    );
    const chatBlockingDrainPromise = this.waitForActiveContextOperations({
      timeoutMs,
      chatBlocking: true,
      generationOwned: true,
    });
    const drainResult = await this.waitForActiveContextOperations({
      timeoutMs,
      generationOwned: true,
    });
    const chatBlockingDrainResult = await chatBlockingDrainPromise;
    if (chatBlockingDrainResult === 'timed_out' && options.detachOnTimeout !== false) {
      this.detachCurrentContextAfterTimedOutOperation(
        this.state.activeModelId ?? null,
        new AppError('engine_busy', CONTEXT_OPERATION_STOP_TIMEOUT_MESSAGE),
      );
    }
    if (toolRunAtCancellation
      && await this.waitForUnloadPromise(toolRunAtCancellation.settled, timeoutMs) === 'timed_out') {
      return 'timed_out';
    }
    return drainResult;
  }

  private async cancelActiveChatBlockingContextOperationsForCompletionStop(): Promise<ContextOperationDrainResult> {
    if (!this.hasActiveChatBlockingContextOperation()) {
      return 'drained';
    }

    this.contextOperationRunner.cancelActive(
      new AppError('engine_busy', CONTEXT_OPERATION_STOP_MESSAGE),
      { chatBlocking: true },
    );
    const drainResult = await this.waitForActiveContextOperations({
      timeoutMs: CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS,
      chatBlocking: true,
    });
    if (drainResult === 'timed_out') {
      const timeoutError = new AppError('engine_busy', CONTEXT_OPERATION_STOP_TIMEOUT_MESSAGE);
      this.detachCurrentContextAfterTimedOutOperation(this.state.activeModelId ?? null, timeoutError);
    }

    return drainResult;
  }

  private isContextOperationStopError(error: unknown): boolean {
    return error instanceof AppError
      && error.code === 'engine_busy'
      && error.message === CONTEXT_OPERATION_STOP_MESSAGE;
  }

  private waitForUnloadPromise(
    promise: Promise<unknown>,
    timeoutMs: number,
  ): Promise<ContextOperationDrainResult> {
    return waitForPromiseWithTimeout(promise, timeoutMs);
  }

  private trackOrphanedContextOperationDrain(drainPromise: Promise<void>): void {
    this.orphanedContextOperationDrains.add(drainPromise);
    void drainPromise.finally(() => {
      this.orphanedContextOperationDrains.delete(drainPromise);
    });
  }

  private async waitForOrphanedContextRelease(): Promise<void> {
    if (this.orphanedContextReleaseError) {
      throw this.orphanedContextReleaseError;
    }
    let pendingRelease = this.orphanedContextReleasePromise;
    while (pendingRelease) {
      const drainResult = await this.waitForUnloadPromise(
        pendingRelease.catch(() => undefined),
        CONTEXT_OPERATION_UNLOAD_DRAIN_TIMEOUT_MS,
      );
      if (drainResult === 'timed_out' && this.orphanedContextReleasePromise === pendingRelease) {
        throw this.recordOrphanedContextReleaseTerminalError({
          message: DETACHED_CONTEXT_RELEASE_STILL_OWNED_MESSAGE,
          reason: 'drain_timeout',
        });
      }
      pendingRelease = this.orphanedContextReleasePromise;
    }
    if (this.orphanedContextReleaseError) {
      throw this.orphanedContextReleaseError;
    }
  }

  private assertNoOrphanedContextReleasePending(): void {
    if (this.orphanedContextReleaseError) {
      throw this.orphanedContextReleaseError;
    }
    if (this.orphanedContextReleasePromise) {
      throw new AppError('engine_unloading', DETACHED_CONTEXT_CLEANUP_PENDING_MESSAGE);
    }
  }

  private beginBoundedOrphanedContextReleaseWatch(): void {
    // Every detach path must bound how long a never-settling raw owner keeps
    // the detached context pinned: the watch resolves the orphaned release
    // within the drain timeout so the engine reaches the terminal
    // restart-required state instead of blocking chat forever.
    if (this.orphanedContextReleaseWatchActive) {
      return;
    }
    this.orphanedContextReleaseWatchActive = true;
    const watchedRelease = this.orphanedContextReleasePromise;
    void this.waitForOrphanedContextRelease()
      .catch(() => undefined)
      .finally(() => {
        this.orphanedContextReleaseWatchActive = false;
        // Hand the bounded watch over only when a newer detach replaced the
        // release promise and no terminal state was recorded; otherwise the
        // watch has already fulfilled its purpose and must not re-arm.
        if (
          this.orphanedContextReleasePromise !== null
          && this.orphanedContextReleasePromise !== watchedRelease
          && this.orphanedContextReleaseError === null
        ) {
          this.beginBoundedOrphanedContextReleaseWatch();
        }
      });
  }

  private recordOrphanedContextReleaseTerminalError({
    message,
    cause,
    activeModelId = null,
    reason,
    lifecycleEvent = 'context_operation_unload_timeout',
  }: {
    message: string;
    cause?: unknown;
    activeModelId?: string | null;
    reason: 'drain_timeout' | 'release_failed' | 'model_init_watchdog';
    lifecycleEvent?: EngineLifecycleEvent;
  }): AppError {
    const existingError = this.orphanedContextReleaseError;
    if (existingError instanceof AppError && existingError.code === 'engine_recovery_required') {
      return existingError;
    }
    const terminalError = cause === undefined
      ? new AppError('engine_recovery_required', message)
      : new AppError('engine_recovery_required', message, { cause });
    this.orphanedContextReleaseError = terminalError;
    this.orphanedContextReleaseTerminalReason = reason;
    this.contextRecoveryStatus = 'failed';
    this.lastLifecycleEvent = lifecycleEvent;
    this.lastLifecycleError = terminalError.message;
    this.updateState({
      ...this.state,
      status: EngineStatus.ERROR,
      activeModelId: activeModelId ?? this.state.activeModelId,
      loadProgress: 0,
      lastError: terminalError.message,
    });
    return terminalError;
  }

  private clearRecoveredOrphanedContextTerminalState(): void {
    // A late successful drain plus targeted release proves the native ownership
    // that produced a drain-timeout terminal state is gone. Lift the stale
    // restart-required block so the user can load a model manually again.
    if (
      this.orphanedContextReleaseTerminalReason !== 'drain_timeout'
      || this.orphanedContextReleasePromise !== null
      || this.context !== null
      || this.isUnloading
      || this.contextRecoveryPromise !== null
      || this.contextRecoveryStatus === 'recovering'
    ) {
      return;
    }

    this.orphanedContextReleaseError = null;
    this.orphanedContextReleaseTerminalReason = null;
    this.contextRecoveryStatus = 'idle';
    this.contextRecoveryModelId = null;
    this.updateState({
      status: EngineStatus.IDLE,
      activeModelId: undefined,
      loadProgress: 0,
      lastError: undefined,
    });
  }

  private persistActiveModelIdSettingBestEffort(activeModelId: string | null): void {
    // Candidate contexts never replace the user's selection, even if restoring
    // the original model fails. Chat can retry it with the original drafts.
    if (this.auxiliaryOperation || this.autotuneReserved) return;
    try {
      updateSettings({ activeModelId });
    } catch (error) {
      // Persistence must not abort ownership transitions: memory ownership,
      // recovery state, and terminal state all have to move forward even when
      // the private storage is unavailable.
      if (process.env.NODE_ENV !== 'test') {
        console.warn('[LLMEngine] Failed to persist activeModelId', buildSafeErrorLogDetails(error));
      }
    }
  }

  private resolveBackgroundTokenCountHardTimeoutMs(messages: readonly LlmChatMessage[]): number {
    // Token counting formats and tokenizes the whole history, and strict-role
    // templates can repeat that pass once more. Native media tokenization also
    // does substantially more work than text alone, so budget every retained
    // image/audio occurrence before deciding that a READY context is hung.
    let totalChars = 0;
    for (const message of messages) {
      if (typeof message.content === 'string') {
        totalChars += message.content.length;
      }
      for (const textPart of getMessageTextContentParts(message)) {
        totalChars += textPart.text.length;
      }
    }

    const promptSizeAllowanceMs = Math.ceil(
      totalChars / BACKGROUND_TOKEN_COUNT_HARD_TIMEOUT_CHARS_PER_SECOND,
    ) * 1000;
    const mediaInputOccurrenceCount = countMessageMediaPathOccurrences(messages)
      + countMessageAudioInputOccurrencesInMessages(messages);
    const mediaInputAllowanceMs = mediaInputOccurrenceCount
      * BACKGROUND_TOKEN_COUNT_HARD_TIMEOUT_MEDIA_INPUT_ALLOWANCE_MS;
    const scaledTimeoutMs = BACKGROUND_TOKEN_COUNT_HARD_TIMEOUT_BASE_MS
      + promptSizeAllowanceMs
      + mediaInputAllowanceMs;
    return Math.min(scaledTimeoutMs, BACKGROUND_TOKEN_COUNT_HARD_TIMEOUT_MAX_MS);
  }

  private isModelInitWatchdogTerminalError(error: unknown): boolean {
    return error instanceof AppError
      && error.code === 'engine_recovery_required'
      && error.message === MODEL_INIT_WATCHDOG_TIMEOUT_MESSAGE;
  }

  private awaitModelInitWithProgressWatchdog(
    startInit: (progressListener: (progress: number) => void) => Promise<LlamaContext>,
    onProgress: (progress: number) => void,
  ): Promise<LlamaContext> {
    // Native model initialization has no cancellation API. A never-settling
    // init promise must not pin the engine in INITIALIZING forever (queueing
    // every later load/unload behind it), so a progress-aware inactivity timer
    // plus an absolute hard cap abort the await and move the engine into the
    // terminal restart-required state without releasing memory that the still
    // running native init may own.
    let inactivityTimerId: ReturnType<typeof setTimeout> | null = null;
    let hardTimerId: ReturnType<typeof setTimeout> | null = null;
    let watchdogFired = false;
    let lastProgress: number | null = null;
    let rawInitPromise!: Promise<LlamaContext>;

    const clearWatchdogTimers = () => {
      if (inactivityTimerId !== null) {
        clearTimeout(inactivityTimerId);
        inactivityTimerId = null;
      }
      if (hardTimerId !== null) {
        clearTimeout(hardTimerId);
        hardTimerId = null;
      }
    };

    return new Promise<LlamaContext>((resolve, reject) => {
      const fireWatchdog = () => {
        if (watchdogFired) {
          return;
        }
        watchdogFired = true;
        clearWatchdogTimers();
        this.recordOrphanedContextReleaseTerminalError({
          message: MODEL_INIT_WATCHDOG_TIMEOUT_MESSAGE,
          reason: 'model_init_watchdog',
          lifecycleEvent: 'model_init_watchdog_timeout',
        });
        this.persistActiveModelIdSettingBestEffort(null);
        // If the abandoned init ever finishes anyway, clean the orphaned
        // context best-effort; never release it while the init may still run.
        void rawInitPromise.then(
          (lateContext) => {
            void releaseLlamaContext(lateContext).catch(() => undefined);
          },
          () => undefined,
        );
        reject(new AppError('engine_recovery_required', MODEL_INIT_WATCHDOG_TIMEOUT_MESSAGE));
      };

      const resetInactivityTimer = () => {
        if (watchdogFired) {
          return;
        }
        if (inactivityTimerId !== null) {
          clearTimeout(inactivityTimerId);
        }
        inactivityTimerId = setTimeout(fireWatchdog, MODEL_INIT_NO_PROGRESS_TIMEOUT_MS);
      };

      const progressListener = (progress: number) => {
        if (watchdogFired) {
          return;
        }
        if (progress !== lastProgress) {
          lastProgress = progress;
          resetInactivityTimer();
        }
        onProgress(progress);
      };

      rawInitPromise = startInit(progressListener);
      resetInactivityTimer();
      hardTimerId = setTimeout(fireWatchdog, MODEL_INIT_HARD_TIMEOUT_MS);

      void rawInitPromise.then(
        (context) => {
          if (watchdogFired) {
            return;
          }
          clearWatchdogTimers();
          resolve(context);
        },
        (error) => {
          if (watchdogFired) {
            return;
          }
          clearWatchdogTimers();
          reject(error);
        },
      );
    });
  }

  private scheduleOrphanedContextRelease({
    activeModelId,
    context,
    drainPromise,
  }: {
    activeModelId: string | null;
    context: LlamaContext | null;
    drainPromise: Promise<void>;
  }): void {
    const previousRelease = this.orphanedContextReleasePromise;
    let releaseFailed = false;
    const orphanedRelease = this.runExclusiveOperation(async () => {
      if (previousRelease) {
        await previousRelease;
      }
      // llama.rn keeps a raw context pointer for in-flight JSI tasks. Its native
      // release timeout is not a proof that those tasks have stopped using the
      // pointer, so releasing before the captured raw operation settles can
      // create a use-after-free when another context is initialized.
      await drainPromise;
      if (context) {
        await releaseLlamaContext(context);
        if (this.context === null) {
          this.activeLoraAdapters = [];
          this.uncertainLoraPaths.clear();
        }
      }
    })
      .catch((error) => {
        releaseFailed = true;
        const releaseError = this.recordOrphanedContextReleaseTerminalError({
          message: DETACHED_CONTEXT_RELEASE_FAILURE_MESSAGE,
          cause: error,
          activeModelId,
          reason: 'release_failed',
        });
        if (process.env.NODE_ENV !== 'test') {
          console.warn(
            '[LLMEngine] Failed to release detached context after prompt preparation timeout',
            buildSafeErrorLogDetails(error),
          );
        }
        throw releaseError;
      })
      .finally(() => {
        if (this.orphanedContextReleasePromise === orphanedRelease) {
          this.orphanedContextReleasePromise = null;
        }
        if (!releaseFailed) {
          // Runs after the release pointer is cleared so the stale drain-timeout
          // terminal state can be lifted for a late but successful release.
          this.clearRecoveredOrphanedContextTerminalState();
        }
      });

    this.orphanedContextReleasePromise = orphanedRelease;
    void orphanedRelease.catch(() => undefined);
  }

  private detachCurrentContextAfterTimedOutOperation(
    activeModelId: string | null,
    timeoutError: AppError,
    options: {
      lifecycleEvent?: EngineLifecycleEvent;
      warningMessage?: string;
      drainPromise?: Promise<void>;
    } = {},
  ): void {
    const contextAtTimeout = this.context;
    const drainPromise = options.drainPromise
      ?? this.waitForActiveContextOperations().then(() => undefined);
    this.trackOrphanedContextOperationDrain(drainPromise);
    this.scheduleOrphanedContextRelease({
      activeModelId,
      context: contextAtTimeout,
      drainPromise,
    });
    // A single hard ownership watch bounds every detach: direct Stop, explicit
    // unload, active-completion unload, low-memory unload, and background
    // runtime timeouts all funnel through this method.
    this.beginBoundedOrphanedContextReleaseWatch();
    this.completionRunner.rejectActive(timeoutError);
    this.contextOperationRunner.cancelActive(timeoutError);
    this.completionRunner.reset();

    if (contextAtTimeout) {
      this.setContext(null);
      this.loadedArtifactIdentity = null;
      this.activeContextSize = DEFAULT_CONTEXT_SIZE;
      this.activeGpuLayers = null;
      this.safeModeLoadLimits = null;
      this.resetRuntimeTelemetry();
      this.persistActiveModelIdSettingBestEffort(null);
    }

    this.lastLifecycleEvent = options.lifecycleEvent ?? 'context_operation_unload_timeout';
    this.lastLifecycleError = timeoutError.message;
    this.updateState({
      status: EngineStatus.ERROR,
      activeModelId: activeModelId ?? undefined,
      loadProgress: 0,
      lastError: timeoutError.message,
    });

    if (process.env.NODE_ENV !== 'test') {
      console.warn(options.warningMessage ?? '[LLMEngine] Prompt preparation stop timed out; detached active context', {
        activeModelId,
      });
    }
  }

  private cancelScheduledContextRecovery(): void {
    if (this.contextRecoveryStatus === 'required'
      || this.contextRecoveryStatus === 'recovering'
      || this.contextRecoveryPromise) {
      this.contextRecoveryAttempt += 1;
    }
  }

  private handleTimedOutContextOperation({
    modelId,
    context,
    generation,
    timeoutError,
    lifecycleEvent,
    warningMessage,
    blockThinkingCapabilityProbe = false,
    allowInitializing = false,
  }: {
    modelId: string;
    context: LlamaContext;
    generation: number;
    timeoutError: AppError;
    lifecycleEvent: EngineLifecycleEvent;
    warningMessage: string;
    blockThinkingCapabilityProbe?: boolean;
    allowInitializing?: boolean;
  }): void {
    if (
      this.context !== context
      || this.contextGeneration !== generation
      || this.isUnloading
      || (
        this.state.status !== EngineStatus.READY
        && !(allowInitializing && this.state.status === EngineStatus.INITIALIZING)
      )
      || this.state.activeModelId !== modelId
      || this.contextRecoveryStatus !== 'idle'
      || this.contextRecoveryPromise !== null
    ) {
      return;
    }

    if (blockThinkingCapabilityProbe) {
      const marker = this.buildThinkingCapabilityProbeBlockedMarker();
      this.thinkingCapabilityProbeBlocksByModelId.set(modelId, marker);
      // Persist the fail-closed block so a restart does not re-run the same
      // hanging probe against the same artifact/runtime combination.
      this.persistThinkingCapabilityProbeBlockedMarker(modelId, marker);
    }
    this.contextRecoveryStatus = 'required';
    this.contextRecoveryModelId = modelId;
    this.contextRecoveryAttempt += 1;
    const recoveryAttempt = this.contextRecoveryAttempt;

    this.detachCurrentContextAfterTimedOutOperation(modelId, timeoutError, {
      lifecycleEvent,
      warningMessage,
    });

    let recoveryPromise!: Promise<void>;
    recoveryPromise = (async () => {
      await this.waitForOrphanedContextRelease();
      if (this.contextRecoveryAttempt !== recoveryAttempt) {
        return;
      }

      this.contextRecoveryStatus = 'recovering';
      this.updateState(this.state);
      await this.loadWithProjectorResolutionOperationCache(
        modelId,
        { forceReload: true },
        new Map(),
        { contextRecoveryAttempt: recoveryAttempt },
      );
    })()
      .catch((error) => {
        if (this.contextRecoveryAttempt !== recoveryAttempt) {
          return;
        }

        if (this.orphanedContextReleaseError) {
          // The bounded orphan release wait already recorded the terminal
          // recovery state and message; do not overwrite that honest failure.
          return;
        }

        this.contextRecoveryStatus = 'failed';
        this.updateState(this.state);
        if (process.env.NODE_ENV !== 'test') {
          console.warn('[LLMEngine] Failed to recover context after timed-out context operation', buildSafeErrorLogDetails(error));
        }
      })
      .finally(() => {
        if (this.contextRecoveryPromise === recoveryPromise) {
          this.contextRecoveryPromise = null;
        }
        this.clearRecoveredOrphanedContextTerminalState();
      });

    this.contextRecoveryPromise = recoveryPromise;
    void recoveryPromise.catch(() => undefined);
  }

  private handleThinkingCapabilityProbeTimeout({
    modelId,
    context,
    generation,
  }: {
    modelId: string;
    context: LlamaContext;
    generation: number;
  }): void {
    this.handleTimedOutContextOperation({
      modelId,
      context,
      generation,
      timeoutError: new AppError(
        'engine_recovery_required',
        THINKING_CAPABILITY_PROBE_TIMEOUT_MESSAGE,
      ),
      lifecycleEvent: 'thinking_capability_probe_timeout',
      warningMessage: '[LLMEngine] Thinking capability probe timed out; detached active context for recovery',
      blockThinkingCapabilityProbe: true,
    });
  }

  private recordContextOperationUnloadTimeout(activeModelId: string | null): AppError {
    this.lastLifecycleEvent = 'context_operation_unload_timeout';
    this.lastLifecycleError = CONTEXT_OPERATION_UNLOAD_TIMEOUT_MESSAGE;
    const timeoutError = new AppError('engine_unloading', CONTEXT_OPERATION_UNLOAD_TIMEOUT_MESSAGE);
    this.contextOperationRunner.cancelActive(timeoutError);
    this.updateState({
      ...this.state,
      status: EngineStatus.ERROR,
      activeModelId: activeModelId ?? this.state.activeModelId,
      loadProgress: 0,
      lastError: CONTEXT_OPERATION_UNLOAD_TIMEOUT_MESSAGE,
    });

    if (process.env.NODE_ENV !== 'test') {
      console.warn(`[LLMEngine] ${CONTEXT_OPERATION_UNLOAD_TIMEOUT_MESSAGE}`);
    }

    return timeoutError;
  }

  private recordActiveCompletionUnloadTimeout(activeModelId: string | null): AppError {
    this.lastLifecycleEvent = 'active_completion_unload_timeout';
    this.lastLifecycleError = ACTIVE_COMPLETION_UNLOAD_TIMEOUT_MESSAGE;
    const timeoutError = new AppError('engine_unloading', ACTIVE_COMPLETION_UNLOAD_TIMEOUT_MESSAGE);
    this.completionRunner.rejectActive(
      timeoutError,
    );
    this.updateState({
      ...this.state,
      status: EngineStatus.ERROR,
      activeModelId: activeModelId ?? this.state.activeModelId,
      loadProgress: 0,
      lastError: ACTIVE_COMPLETION_UNLOAD_TIMEOUT_MESSAGE,
    });

    if (process.env.NODE_ENV !== 'test') {
      console.warn(`[LLMEngine] ${ACTIVE_COMPLETION_UNLOAD_TIMEOUT_MESSAGE}`);
    }

    return timeoutError;
  }

  private cancelActiveContextOperationsForDeferredUnload(error: unknown): Promise<void> {
    this.contextOperationRunner.cancelActive(error);
    return this.waitForActiveContextOperations().then(() => undefined);
  }

  private normalizeAdditionalStopWords(stops: unknown[]): string[] {
    return Array.from(
      new Set(
        stops
          .filter((stop): stop is string => typeof stop === 'string')
          .filter((stop) => stop.length > 0),
      ),
    );
  }

  private shouldIncludeFallbackStopWords(templateType: string | null, templateStopCount: number): boolean {
    if (templateStopCount === 0) {
      return true;
    }

    if (templateType === null) {
      return true;
    }

    const normalizedType = templateType.toLowerCase();
    return normalizedType === 'llama' || normalizedType === 'llama-chat';
  }

  private resolveCompletionStopWords(
    templateStopResolution: TemplateAdditionalStopWordsResolution,
  ): CompletionStopWordsResolution {
    const templateStops = templateStopResolution.stopWords;
    const shouldIncludeFallbackStops = this.shouldIncludeFallbackStopWords(
      templateStopResolution.templateType,
      templateStops.length,
    );
    const stopWords = Array.from(
      new Set(
        [
          ...(shouldIncludeFallbackStops ? FALLBACK_STOP_WORDS : []),
          ...templateStops,
        ]
          .filter((stop) => stop.length > 0),
      ),
    );

    let source: StopWordsResolutionSource = 'template';
    if (shouldIncludeFallbackStops) {
      source = templateStops.length > 0 ? 'template_with_fallback' : 'fallback';
    }

    return {
      stopWords,
      source,
      templateType: templateStopResolution.templateType,
      templateStopCount: templateStops.length,
      fallbackStopCount: shouldIncludeFallbackStops ? FALLBACK_STOP_WORDS.length : 0,
    };
  }

  private recordResolvedCompletionStopWords(resolution: CompletionStopWordsResolution): void {
    performanceMonitor.mark('llm.stopWords.resolved', {
      modelId: this.state.activeModelId ?? 'unknown-model',
      source: resolution.source,
      templateType: resolution.templateType ?? 'unknown',
      templateStopCount: resolution.templateStopCount,
      fallbackStopCount: resolution.fallbackStopCount,
      stopCount: resolution.stopWords.length,
    });
  }

  public async getBackendAvailability(): Promise<BackendAvailability> {
    try {
      // Delegate discovery + caching to InferenceBackendService.
      return await inferenceBackendService.getBackendAvailability();
    } catch {
      return {
        gpuBackendAvailable: null,
        npuBackendAvailable: null,
        discoveryUnavailable: true,
        devices: [],
      };
    }
  }

  /**
   * Determine the number of GPU layers based on device RAM only.
   *
   * This is used as a fallback when we don't have enough metadata to do a
   * model-aware recommendation.
   */
  private suggestGpuLayersFromTotalMemory(totalMemoryBytes: number): number {
    const totalGB = totalMemoryBytes / DECIMAL_GIGABYTE;

    if (totalGB >= 12) return 35;
    if (totalGB >= 8) return 20;
    if (totalGB >= 6) return 10;
    return 0;
  }

  private suggestGpuLayersForModel({
    totalMemoryBytes,
    systemMemorySnapshot,
    modelSizeBytes,
    ggufMetadata,
  }: {
    totalMemoryBytes: number | null;
    systemMemorySnapshot: SystemMemorySnapshot | null;
    modelSizeBytes: number | null;
    ggufMetadata?: Record<string, unknown>;
  }): number {
    const fallback = typeof totalMemoryBytes === 'number' && Number.isFinite(totalMemoryBytes) && totalMemoryBytes > 0
      ? this.suggestGpuLayersFromTotalMemory(totalMemoryBytes)
      : 0;
    const nLayers = resolveModelLayerCountFromGgufMetadata(ggufMetadata);
    const normalizedFallback = nLayers ? Math.min(fallback, nLayers) : fallback;

    if (!nLayers) {
      return normalizedFallback;
    }

    const normalizedModelSizeBytes = typeof modelSizeBytes === 'number' && Number.isFinite(modelSizeBytes) && modelSizeBytes > 0
      ? modelSizeBytes
      : null;
    if (normalizedModelSizeBytes === null) {
      return normalizedFallback;
    }

    const observedRawBudgetBytes = this.resolveObservedRawBudgetBytes(systemMemorySnapshot)
      ?? (typeof totalMemoryBytes === 'number' && Number.isFinite(totalMemoryBytes) && totalMemoryBytes > 0
        ? Math.floor(totalMemoryBytes * FITS_IN_RAM_HEADROOM_RATIO)
        : null);

    if (observedRawBudgetBytes === null || observedRawBudgetBytes <= 0) {
      return normalizedFallback;
    }

    const bytesPerLayer = normalizedModelSizeBytes / nLayers;
    if (!Number.isFinite(bytesPerLayer) || bytesPerLayer <= 0) {
      return normalizedFallback;
    }

    // GPU offload typically requires additional resident buffers (and on some backends
    // effectively duplicates a portion of the weights). Keep headroom for KV cache
    // + runtime buffers by budgeting only a fraction of the observed allocatable memory.
    const offloadBudgetBytes = Math.floor(observedRawBudgetBytes * 0.5);
    if (!Number.isFinite(offloadBudgetBytes) || offloadBudgetBytes <= 0) {
      return normalizedFallback;
    }

    const maxLayersByBudget = Math.floor(offloadBudgetBytes / bytesPerLayer);
    const suggested = Math.max(0, Math.min(Math.round(maxLayersByBudget), nLayers));

    return suggested;
  }

  private resolveRecommendedLoadProfile({
    totalMemoryBytes,
    systemMemorySnapshot,
    modelSizeBytes,
    ggufMetadata,
    modelLayerCount,
    gpuLayersCeilingOverride,
  }: {
    totalMemoryBytes: number | null;
    systemMemorySnapshot: SystemMemorySnapshot | null;
    modelSizeBytes: number | null;
    ggufMetadata?: Record<string, unknown>;
    modelLayerCount?: number | null;
    gpuLayersCeilingOverride?: number | null;
  }): { recommendedGpuLayers: number; gpuLayersCeiling: number; modelLayerCount: number | null } {
    const resolvedModelLayerCount = typeof modelLayerCount === 'number'
      && Number.isFinite(modelLayerCount)
      && modelLayerCount > 0
      ? Math.round(modelLayerCount)
      : resolveModelLayerCountFromGgufMetadata(ggufMetadata);
    const suggestedGpuLayers = this.suggestGpuLayersForModel({
      totalMemoryBytes,
      systemMemorySnapshot,
      modelSizeBytes,
      ggufMetadata,
    });

    const availableBudgetBytes = systemMemorySnapshot ? resolveConservativeAvailableMemoryBudget(systemMemorySnapshot) : null;
    const lowMemoryRecommended = availableBudgetBytes !== null && availableBudgetBytes < 1.5 * 1024 * 1024 * 1024
      ? Math.min(suggestedGpuLayers, 10)
      : suggestedGpuLayers;

    const gpuLayersCeiling = typeof gpuLayersCeilingOverride === 'number'
      && Number.isFinite(gpuLayersCeilingOverride)
      && gpuLayersCeilingOverride >= 0
      ? Math.max(0, Math.round(gpuLayersCeilingOverride))
      : resolvedModelLayerCount ?? UNKNOWN_MODEL_GPU_LAYERS_CEILING;
    return {
      recommendedGpuLayers: Math.max(0, Math.min(Math.round(lowMemoryRecommended), gpuLayersCeiling)),
      gpuLayersCeiling,
      modelLayerCount: resolvedModelLayerCount,
    };
  }

  private resolveCalibrationDeviceModel(): string {
    try {
      const deviceId = DeviceInfo.getDeviceId();
      const normalized = typeof deviceId === 'string' ? deviceId.trim() : '';
      return normalized.length > 0 ? normalized : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  private resolveCalibrationOsMajor(): string {
    try {
      const version = DeviceInfo.getSystemVersion();
      const normalized = typeof version === 'string' ? version.trim() : '';
      const major = normalized.split('.')[0]?.trim() ?? '';
      const majorKey = major.length > 0 ? major : normalized.length > 0 ? normalized : 'unknown';
      const os = Platform.OS === 'android'
        ? 'android'
        : Platform.OS === 'ios'
          ? 'ios'
          : Platform.OS;
      return `${os}:${majorKey}`;
    } catch {
      const os = Platform.OS === 'android'
        ? 'android'
        : Platform.OS === 'ios'
          ? 'ios'
          : Platform.OS;
      return `${os}:unknown`;
    }
  }

  private resolveObservedRawBudgetBytes(snapshot: SystemMemorySnapshot | null): number | null {
    if (!snapshot) {
      return null;
    }

    const totalBytes = typeof snapshot.totalBytes === 'number' && Number.isFinite(snapshot.totalBytes) && snapshot.totalBytes > 0
      ? snapshot.totalBytes
      : 0;
    if (totalBytes <= 0) {
      return null;
    }

    const softTotalBudgetBytes = Math.floor(totalBytes * FITS_IN_RAM_HEADROOM_RATIO);
    const availableBudgetBytes = resolveConservativeAvailableMemoryBudget(snapshot);
    const rawBudgetBytes = Math.min(
      softTotalBudgetBytes,
      availableBudgetBytes === null ? softTotalBudgetBytes : availableBudgetBytes,
    );
    return rawBudgetBytes > 0 ? rawBudgetBytes : null;
  }

  private buildCalibrationKeyString({
    allocationIdentity,
    ggufMetadata,
    verifiedFileSizeBytes,
    contextTokens,
    gpuLayers,
    cacheTypeK,
    cacheTypeV,
    useMmap,
    hasMmproj,
    stateCacheBudgetMb = DISABLED_PROMPT_STATE_CACHE_BUDGET_MB,
    stateCacheMaxCheckpoints = PROMPT_STATE_CACHE_MAX_CHECKPOINTS,
    stateCachePolicyVersion = PROMPT_STATE_CACHE_POLICY_VERSION,
    nBatch,
    nUbatch,
  }: {
    allocationIdentity?: string;
    ggufMetadata?: Record<string, unknown>;
    verifiedFileSizeBytes: number;
    contextTokens: number;
    gpuLayers: number;
    cacheTypeK: string;
    cacheTypeV: string;
    useMmap: boolean;
    hasMmproj: boolean;
    stateCacheBudgetMb?: number;
    stateCacheMaxCheckpoints?: number;
    stateCachePolicyVersion?: number;
    nBatch?: number;
    nUbatch?: number;
  }): string | null {
    const key = createCalibrationKey({
      allocationIdentity,
      deviceModel: this.resolveCalibrationDeviceModel(),
      osMajor: this.resolveCalibrationOsMajor(),
      ggufMetadata,
      verifiedFileSizeBytes,
      contextTokens,
      gpuLayers,
      cacheTypeK,
      cacheTypeV,
      useMmap,
      hasMmproj,
      stateCacheBudgetMb,
      stateCacheMaxCheckpoints,
      stateCachePolicyVersion,
      nBatch,
      nUbatch,
    });
    return key ? serializeCalibrationKey(key) : null;
  }

  private resolveLowMemoryBatchParams(
    contextTokens: number,
    enabled: boolean,
  ): { nBatch: number; nUbatch: number } | null {
    if (!enabled) {
      return null;
    }

    const nBatch = Math.max(32, Math.min(256, contextTokens));
    const nUbatch = Math.max(32, Math.min(128, nBatch));
    return { nBatch, nUbatch };
  }

  private resolveMultimodalSafeBatchParams({
    configuredBatchParams,
    hasLoadTimeMmproj,
    contextTokens,
  }: {
    configuredBatchParams: { nBatch: number; nUbatch: number } | null;
    hasLoadTimeMmproj: boolean;
    contextTokens: number;
  }): { nBatch: number; nUbatch: number } | null {
    if (!hasLoadTimeMmproj) {
      return configuredBatchParams;
    }

    const roundedContextTokens = Math.max(32, Math.round(contextTokens));
    const targetBatchTokens = Math.min(
      DEFAULT_LLAMA_NATIVE_MULTIMODAL_BATCH_TOKENS,
      roundedContextTokens,
    );

    const configuredNBatch = configuredBatchParams?.nBatch;
    const nBatch = typeof configuredNBatch === 'number' && Number.isFinite(configuredNBatch) && configuredNBatch > 0
      ? Math.max(32, Math.round(configuredNBatch))
      : targetBatchTokens;
    // llama.rn's mtmd image path splits non-causal image decode by n_batch and then calls
    // llama_decode(). llama.cpp aborts the process if n_ubatch is smaller than that chunk.
    const nUbatch = Math.max(
      typeof configuredBatchParams?.nUbatch === 'number' && Number.isFinite(configuredBatchParams.nUbatch)
        ? Math.max(32, Math.round(configuredBatchParams.nUbatch))
        : nBatch,
      nBatch,
    );
    return { nBatch, nUbatch };
  }

  private resolveMultimodalNativeBatchSafety(): {
    isSafe: boolean;
    nBatch: number;
    nUbatch: number;
  } {
    const nBatch = typeof this.initNBatch === 'number'
      && Number.isFinite(this.initNBatch)
      && this.initNBatch > 0
      ? Math.round(this.initNBatch)
      : DEFAULT_LLAMA_NATIVE_MULTIMODAL_BATCH_TOKENS;
    const nUbatch = typeof this.initNUbatch === 'number'
      && Number.isFinite(this.initNUbatch)
      && this.initNUbatch > 0
      ? Math.round(this.initNUbatch)
      : DEFAULT_LLAMA_NATIVE_MICRO_BATCH_TOKENS;

    return {
      isSafe: nBatch > 0 && nUbatch >= nBatch,
      nBatch,
      nUbatch,
    };
  }

  private buildMultimodalNativeBatchFailureReason({
    nBatch,
    nUbatch,
  }: {
    nBatch: number;
    nUbatch: number;
  }): string {
    return `Native multimodal image decoding requires n_ubatch (${nUbatch}) to be at least n_batch (${nBatch}).`;
  }

  private persistHardBlockedMemoryFit(
    modelId: string,
    confidence: ModelMemoryFitConfidence = 'high',
  ): void {
    const model = registry.getModel(modelId);
    if (!model) {
      return;
    }

    if (
      model.fitsInRam === false
      && model.memoryFitDecision === 'likely_oom'
      && model.memoryFitConfidence === confidence
    ) {
      return;
    }

    registry.updateModel({
      ...model,
      fitsInRam: false,
      memoryFitDecision: 'likely_oom',
      memoryFitConfidence: confidence,
    });
  }

  private resolveMaxSafeLoadProfile({
    allocationIdentity,
    loraSizeBytes,
    ggufMetadata,
    resolvedModelSizeBytes,
    verifiedFileSizeBytes,
    metadataTrust,
    totalMemoryBytes,
    systemMemorySnapshot,
    contextCeilingTokens,
    gpuLayersCeiling,
    cacheTypeK,
    cacheTypeV,
    useMmap,
    multimodalSizeBytes,
    hasMmproj = false,
    preferGpuLayers = false,
  }: {
    allocationIdentity?: string;
    loraSizeBytes?: number;
    ggufMetadata?: Record<string, unknown>;
    resolvedModelSizeBytes: number;
    verifiedFileSizeBytes: number | null;
    metadataTrust: MemoryMetadataTrust;
    totalMemoryBytes: number | null;
    systemMemorySnapshot: SystemMemorySnapshot | null;
    contextCeilingTokens: number;
    gpuLayersCeiling: number;
    cacheTypeK: string;
    cacheTypeV: string;
    useMmap: boolean;
    multimodalSizeBytes?: number;
    hasMmproj?: boolean;
    preferGpuLayers?: boolean;
  }): { safeLoadProfile: { contextTokens: number; gpuLayers: number }; safeMemoryFit: MemoryFitResult } {
    const normalizedContextCeiling = clampContextWindowTokens(
      contextCeilingTokens,
      contextCeilingTokens,
    );
    const normalizedGpuCeiling = Math.max(0, Math.round(gpuLayersCeiling));

    const fitCache = new Map<string, MemoryFitResult>();
    const estimateFit = (contextTokens: number, gpuLayers: number): MemoryFitResult => {
      const normalizedContext = clampContextWindowTokens(contextTokens, normalizedContextCeiling);
      const normalizedGpuLayers = Math.max(0, Math.min(normalizedGpuCeiling, Math.round(gpuLayers)));
      const cacheKey = `${normalizedContext}:${normalizedGpuLayers}:${cacheTypeK}:${cacheTypeV}:${useMmap ? 'mmap' : 'nommap'}:${hasMmproj ? 'mmproj' : 'text'}:${multimodalSizeBytes ?? 0}`;
      const cached = fitCache.get(cacheKey);
      if (cached) {
        return cached;
      }

      const lowMemoryBatchParams = this.resolveLowMemoryBatchParams(
        normalizedContext,
        true,
      );
      const calibrationKey = verifiedFileSizeBytes !== null
        ? this.buildCalibrationKeyString({
            allocationIdentity,
            ggufMetadata,
            verifiedFileSizeBytes,
            contextTokens: normalizedContext,
            gpuLayers: normalizedGpuLayers,
            cacheTypeK,
            cacheTypeV,
            useMmap,
            hasMmproj,
            nBatch: lowMemoryBatchParams?.nBatch,
            nUbatch: lowMemoryBatchParams?.nUbatch,
          })
        : null;
      const calibrationRecord = calibrationKey ? registry.getCalibrationRecord(calibrationKey) : undefined;

      const fit = estimateAccurateMemoryFit({
        input: {
          loraSizeBytes,
          modelSizeBytes: resolvedModelSizeBytes,
          verifiedFileSizeBytes: verifiedFileSizeBytes ?? undefined,
          ...(multimodalSizeBytes ? { multimodalSizeBytes } : null),
          metadataTrust,
          ggufMetadata,
          runtimeParams: {
            contextTokens: normalizedContext,
            gpuLayers: normalizedGpuLayers,
            cacheTypeK,
            cacheTypeV,
            useMmap,
          },
          snapshot: systemMemorySnapshot ?? undefined,
          calibrationRecord,
        },
        totalMemoryBytes,
      });

      fitCache.set(cacheKey, fit);
      return fit;
    };

    const fitsBudget = (fit: MemoryFitResult): boolean => {
      if (!Number.isFinite(fit.requiredBytes) || fit.requiredBytes <= 0) {
        return false;
      }
      if (!Number.isFinite(fit.effectiveBudgetBytes) || fit.effectiveBudgetBytes <= 0) {
        return false;
      }
      return fit.requiredBytes <= fit.effectiveBudgetBytes;
    };

    const solveMaxContextForGpuLayers = (gpuLayers: number): number => {
      const minFit = estimateFit(MIN_CONTEXT_WINDOW_TOKENS, gpuLayers);
      if (!fitsBudget(minFit)) {
        return MIN_CONTEXT_WINDOW_TOKENS;
      }

      const maxIndex = Math.floor(
        (normalizedContextCeiling - MIN_CONTEXT_WINDOW_TOKENS) / CONTEXT_WINDOW_STEP_TOKENS,
      );
      let low = 0;
      let high = Math.max(0, maxIndex);
      let bestTokens = MIN_CONTEXT_WINDOW_TOKENS;

      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const candidateTokens = MIN_CONTEXT_WINDOW_TOKENS + mid * CONTEXT_WINDOW_STEP_TOKENS;
        const candidateFit = estimateFit(candidateTokens, gpuLayers);

        if (fitsBudget(candidateFit)) {
          bestTokens = candidateTokens;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }

      return clampContextWindowTokens(bestTokens, normalizedContextCeiling);
    };

    let bestGpuLayers = 0;
    let bestContextTokens = MIN_CONTEXT_WINDOW_TOKENS;

    if (preferGpuLayers && normalizedGpuCeiling > 0) {
      for (let gpuLayers = normalizedGpuCeiling; gpuLayers >= 1; gpuLayers -= 1) {
        const minFit = estimateFit(MIN_CONTEXT_WINDOW_TOKENS, gpuLayers);
        if (!fitsBudget(minFit)) {
          continue;
        }

        bestGpuLayers = gpuLayers;
        bestContextTokens = solveMaxContextForGpuLayers(gpuLayers);
        break;
      }
    }

    if (bestGpuLayers === 0) {
      const contextOptimizedCandidate = chooseSafeLoadProfileCandidate(
        buildIntermediateGpuLayerCandidates(normalizedGpuCeiling).map((gpuLayers) => ({
          contextTokens: solveMaxContextForGpuLayers(gpuLayers),
          gpuLayers,
        })),
      );
      bestContextTokens = contextOptimizedCandidate.contextTokens;

      if (normalizedGpuCeiling > 0) {
        for (let gpuLayers = normalizedGpuCeiling; gpuLayers >= 0; gpuLayers -= 1) {
          if (fitsBudget(estimateFit(bestContextTokens, gpuLayers))) {
            bestGpuLayers = gpuLayers;
            break;
          }
        }
      }
    }

    const safeLoadProfile = {
      contextTokens: bestContextTokens,
      gpuLayers: bestGpuLayers,
    };
    const safeMemoryFit = estimateFit(safeLoadProfile.contextTokens, safeLoadProfile.gpuLayers);

    return { safeLoadProfile, safeMemoryFit };
  }

  private persistCalibrationFailure({
    calibrationKey,
    observedRawBudgetBytes,
  }: {
    calibrationKey: string;
    observedRawBudgetBytes: number | null;
  }): void {
    const existing = registry.getCalibrationRecord(calibrationKey) ?? createEmptyCalibrationRecord(calibrationKey);
    const updated = applyFailedCalibrationObservation({
      record: existing,
      observedRawBudgetBytes,
    });
    registry.saveCalibrationRecord(updated);
  }

  private persistCalibrationSuccess({
    calibrationKey,
    predictedFit,
    beforeLoadSnapshot,
    observedSnapshot,
    observedRawBudgetBytes,
  }: {
    calibrationKey: string;
    predictedFit: MemoryFitResult | null;
    beforeLoadSnapshot: SystemMemorySnapshot | null;
    observedSnapshot: SystemMemorySnapshot | null;
    observedRawBudgetBytes: number | null;
  }): void {
    if (!predictedFit) {
      return;
    }

    const deltaCandidate = beforeLoadSnapshot && observedSnapshot
      ? observedSnapshot.appUsedBytes - beforeLoadSnapshot.appUsedBytes
      : null;
    const observedResidentDeltaBytes = typeof deltaCandidate === 'number' && Number.isFinite(deltaCandidate) && deltaCandidate > 0
      ? Math.round(deltaCandidate)
      : null;
    const existing = registry.getCalibrationRecord(calibrationKey) ?? createEmptyCalibrationRecord(calibrationKey);
    const updated = applySuccessfulCalibrationObservation({
      record: existing,
      predictedBreakdown: predictedFit.breakdown,
      observedResidentDeltaBytes,
      observedRawBudgetBytes,
    });
    registry.saveCalibrationRecord(updated);
  }

  private async captureAfterFirstTokenSnapshotIfNeeded(): Promise<void> {
    const calibrationSession = this.activeCalibrationSession;
    const speculativeMemorySession = this.speculativeMemorySession;
    const shouldCaptureCalibration = Boolean(
      calibrationSession
      && !calibrationSession.didRecordSuccess
      && calibrationSession.afterFirstTokenSnapshot === null,
    );
    const shouldCaptureSpeculativeMemory = Boolean(
      speculativeMemorySession
      && speculativeMemorySession.afterFirstTokenSnapshot === null,
    );
    if (!shouldCaptureCalibration && !shouldCaptureSpeculativeMemory) {
      return;
    }

    const snapshot = await getFreshMemorySnapshot(0, { afterInFlight: true }).catch(() => null);

    if (speculativeMemorySession && this.speculativeMemorySession === speculativeMemorySession) {
      speculativeMemorySession.afterFirstTokenSnapshot = snapshot;
    }

    if (calibrationSession && this.activeCalibrationSession === calibrationSession) {
      calibrationSession.afterFirstTokenSnapshot = snapshot;
      calibrationSession.didRecordSuccess = true;

      this.persistCalibrationSuccess({
        calibrationKey: calibrationSession.calibrationKey,
        predictedFit: calibrationSession.predictedFit,
        beforeLoadSnapshot: calibrationSession.beforeLoadSnapshot,
        observedSnapshot: snapshot,
        observedRawBudgetBytes: calibrationSession.observedRawBudgetBytes,
      });
    }

    this.updateState(this.state);
  }

  /**
   * Initialize the llama.rn engine and load a GGUF model from disk.
   */
  public async load(modelId: string, options?: LoadModelOptions): Promise<void> {
    this.assertLocalToolRunOwner();
    if (this.auxiliaryOperation) {
      throw new AppError('engine_busy', 'An auxiliary model check is using the engine. Please retry.');
    }
    this.cancelScheduledContextRecovery();
    const retryMarker = options?.retryBlockedCapabilityProbes === true
      ? this.captureThinkingCapabilityProbeBlockedMarker(modelId)
      : null;
    try {
      await this.loadWithProjectorResolutionOperationCache(modelId, options, new Map());
      if (this.state.status === EngineStatus.READY && this.state.activeModelId === modelId && this.auxiliaryRestoreError) {
        this.auxiliaryRestoreError = undefined;
        this.updateState(this.state);
      }
    } catch (error) {
      // A retry request is transactional: terminal recovery, lifecycle, memory,
      // or initialization failures must not consume the persisted consent gate.
      if (retryMarker) {
        this.restoreThinkingCapabilityProbeBlockedMarkerIfMissing(modelId, retryMarker);
      }
      throw error;
    }
  }

  public async retryThinkingCapabilityDetection(modelId: string): Promise<void> {
    await this.load(modelId, { retryBlockedCapabilityProbes: true });
  }

  private async loadWithProjectorResolutionOperationCache(
    modelId: string,
    options: LoadModelOptions | undefined,
    projectorResolutionOperationCache: ProjectorResolutionOperationCache,
    internalOptions: InternalLoadOptions = {},
  ): Promise<void> {
    const recoveryAttempt = internalOptions.contextRecoveryAttempt;
    if (recoveryAttempt !== undefined && this.contextRecoveryAttempt !== recoveryAttempt) {
      return;
    }

    await this.waitForOrphanedContextRelease();
    if (recoveryAttempt !== undefined && this.contextRecoveryAttempt !== recoveryAttempt) {
      return;
    }
    if (this.auxiliaryOperation && !internalOptions.lifecycleOwned) {
      throw new AppError('engine_busy', 'An auxiliary model check is using the engine. Please retry.');
    }

    const loadOperation = async () => {
      if (internalOptions.runOwner && (!internalOptions.lifecycleOwned || !this.auxiliaryOperation
        || this.localToolRun?.token !== internalOptions.runOwner || !this.localToolRun.handoffActive)) {
        throw new AppError('engine_busy', 'The local tool context handoff is unavailable.');
      }
      const restoringOwnedAuxiliary = internalOptions.restoreAuxiliaryOwner === true
        && internalOptions.lifecycleOwned === true && this.auxiliaryOperation !== null
        && this.localToolRun?.token === internalOptions.runOwner && this.localToolRun?.handoffActive === true;
      this.assertLocalToolRunOwner(internalOptions.runOwner, restoringOwnedAuxiliary);
      if (recoveryAttempt !== undefined && this.contextRecoveryAttempt !== recoveryAttempt) {
        return;
      }

      this.assertNoOrphanedContextReleasePending();
      const model = registry.getModel(modelId);
      if (!model || !model.localPath) {
        throw new AppError('model_not_found', `Model ${modelId} not found or not downloaded`, {
          details: { modelId },
        });
      }

      const forceReload = options?.forceReload === true;
      const allowUnsafeMemoryLoad = options?.allowUnsafeMemoryLoad === true;
      const persistedLoadParams = getModelLoadParametersForModel(modelId);
      const resolvedLoadParams = options?.loadParamsOverride
        ? { ...(options.loadParamsMode === 'replace' ? DEFAULT_MODEL_LOAD_PARAMETERS : persistedLoadParams), ...options.loadParamsOverride }
        : persistedLoadParams;
      const advancedProfileChanged = this.requestedLoadParameters !== null
        && getAdvancedLoadProfileIdentity(resolvedLoadParams) !== getAdvancedLoadProfileIdentity(this.requestedLoadParameters);
      const fallbackDownloadMarker = this.resolveArtifactFallbackDownloadMarker(model);
      let resolvedArtifactInfo: ResolvedModelArtifactInfo | null = null;
      let isCurrentLoadedArtifact = false;
      if (this.state.activeModelId === modelId && !forceReload) {
        resolvedArtifactInfo = await resolveModelFilePathOrThrow({ modelId, localPath: model.localPath });
        const currentArtifactIdentity = this.buildLoadedModelArtifactIdentity({
          localPath: model.localPath,
          resolvedArtifactInfo,
          fallbackDownloadMarker,
        });
        isCurrentLoadedArtifact = this.areLoadedModelArtifactIdentitiesEqual(
          this.loadedArtifactIdentity,
          currentArtifactIdentity,
        );
      }
      const hasStaleLoadedContext = Boolean(
        this.context && (this.state.status !== EngineStatus.READY || !this.state.activeModelId),
      );
      const shouldReloadLoadedContextForMultimodalContextShift = await this.shouldReloadLoadedContextForMultimodalContextShift(
        model,
        this.context,
        projectorResolutionOperationCache,
      );
      const shouldUnloadActiveModel = hasStaleLoadedContext || Boolean(
        this.state.activeModelId && (
          this.state.activeModelId !== modelId
          || forceReload
          || advancedProfileChanged
          || !isCurrentLoadedArtifact
          || shouldReloadLoadedContextForMultimodalContextShift
        ),
      );

      if (
        this.state.status === EngineStatus.READY &&
        this.state.activeModelId === modelId &&
        !forceReload &&
        !advancedProfileChanged &&
        isCurrentLoadedArtifact &&
        !shouldReloadLoadedContextForMultimodalContextShift
      ) {
        if (this.context) {
          const refreshRequest = {
            modelId,
            context: this.context,
            useGpu: this.actualGpuAccelerated === true,
          };
          if (this.activeCompletionPromise) {
            this.queueMultimodalReadinessRefresh(refreshRequest);
          } else {
            const refreshContextGeneration = this.contextGeneration;
            try {
              await this.trackContextOperation(async (cancellation) => {
                if (
                  cancellation.isCancelled()
                  || this.context !== refreshRequest.context
                  || this.state.activeModelId !== refreshRequest.modelId
                  || this.state.status !== EngineStatus.READY
                ) {
                  return;
                }

                await this.initializeMultimodalReadinessForLoadedContext(
                  refreshRequest,
                  cancellation,
                  projectorResolutionOperationCache,
                );
              }, {
                chatBlocking: false,
                priority: 'user_action',
                runtimeTimeoutMs: MULTIMODAL_READINESS_RUNTIME_TIMEOUT_MS,
                createRuntimeTimeoutError: () => new AppError(
                  'engine_recovery_required',
                  BACKGROUND_CONTEXT_OPERATION_TIMEOUT_MESSAGE,
                ),
                onRuntimeTimeout: (error: unknown) => {
                  this.handleTimedOutContextOperation({
                    modelId: refreshRequest.modelId,
                    context: refreshRequest.context,
                    generation: refreshContextGeneration,
                    timeoutError: toAppError(error),
                    lifecycleEvent: 'context_operation_runtime_timeout',
                    warningMessage: '[LLMEngine] Multimodal readiness refresh timed out; detached active context for recovery',
                  });
                },
              });
            } catch (error) {
              if (!this.isContextOperationStopError(error) || !this.activeCompletionPromise) {
                throw error;
              }

              this.queueMultimodalReadinessRefresh(refreshRequest);
            }
          }
        }
        if (
          options?.retryBlockedCapabilityProbes === true
          && model.thinkingCapability === undefined
        ) {
          // This READY context has already crossed the orphan and lifecycle
          // barriers. Consume explicit consent only immediately before the
          // separately requested probe.
          this.resetThinkingCapabilityProbeBlock(modelId);
          if (process.env.NODE_ENV !== 'test') {
            this.launchThinkingCapabilityProbe(modelId);
          }
        }
        return;
      }

      const canRetryWithoutOptionalSpeculativeDraft = canRecalculateMemoryFitWithoutOptionalMtpDraft(
        model,
        resolvedLoadParams.mtpEnabled,
      );
      if (
        isHighConfidenceLikelyOomMemoryFit(model)
        && !allowUnsafeMemoryLoad
        && !canRetryWithoutOptionalSpeculativeDraft
      ) {
        throw new AppError(
          'model_load_blocked',
          'Loading is disabled for this model because it is marked as "Won\'t fit RAM".',
          {
            details: {
              modelId,
              memoryFitDecision: model.memoryFitDecision,
              memoryFitConfidence: model.memoryFitConfidence,
              fitsInRam: model.fitsInRam,
              allowUnsafeMemoryLoad,
              forceReload,
            },
          },
        );
      }

      let recentUnloadReclaim: ModelUnloadReclaimEstimate | null = null;
      if (shouldUnloadActiveModel) {
        // Deferred readiness reloads are background work; they must not preempt a chat that
        // starts after the reload decision but before this load path reaches unloadInternal().
        if (this.shouldAbortBackgroundReadinessReloadBeforeUnload(
          internalOptions.backgroundReadinessRefresh,
        )) {
          return;
        }

        recentUnloadReclaim = await this.unloadInternal();
      }

      this.assertNoOrphanedContextReleasePending();
      this.initPromise = this.initializeModel(
        modelId,
        model.localPath,
        model.maxContextTokens,
        model.size ?? null,
        allowUnsafeMemoryLoad,
        resolvedLoadParams,
        options?.preferLastWorkingProfile === true,
        recentUnloadReclaim,
        fallbackDownloadMarker,
        resolvedArtifactInfo,
        projectorResolutionOperationCache,
        options?.retryBlockedCapabilityProbes === true,
      );
      await this.initPromise;
    };
    if (internalOptions.lifecycleOwned) await loadOperation();
    else await this.runExclusiveOperation(loadOperation);
  }

  public hasAuxiliaryContextOperation(): boolean {
    return this.auxiliaryOperation !== null;
  }

  /** Excludes auxiliary work through autotune's preparation and candidate gaps. */
  public reserveAutotuneContext(): () => void {
    this.assertLocalToolRunOwner();
    this.assertNoOrphanedContextReleasePending();
    if (this.auxiliaryOperation || this.autotuneReserved || this.exclusiveOperationCount > 0 || this.isUnloading) {
      throw new AppError('engine_busy', 'The engine is busy. Retry after the current operation finishes.');
    }
    this.autotuneReserved = true;
    // Candidate loads replace the native context but never own the chat draft.
    this.state = { ...this.state, autotuneOwnerModelId: this.state.activeModelId ?? null };
    this.notifyStateListeners();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.autotuneReserved = false;
      this.state = { ...this.state, autotuneOwnerModelId: undefined };
      this.notifyStateListeners();
    };
  }

  public invalidateAuxiliaryContextOperation(): void {
    if (this.auxiliaryOperation) this.auxiliaryOperation.cancelled = true;
  }

  /** History deletion and storage lock must not leave a resumable chat in the live slot. */
  public async clearLiveChatSession(threadId?: string): Promise<void> {
    // The two JS caches key by content and can include several conversations.
    // Only the live sequence has a single owner and needs a native operation.
    this.preparedRequestCache.clear();
    exactPromptTokenCache.invalidateContext();
    if (threadId !== undefined && this.queuedPromptCache?.threadId !== threadId) return;
    this.promptSession.reset();
    if (!this.context || !this.queuedPromptCache) return;
    this.assertContextRecoveryNotRequired();
    if (this.auxiliaryOperation || this.autotuneReserved || this.exclusiveOperationCount > 0
      || this.hasActiveCompletion() || this.hasActiveContextOperation() || this.isUnloading || this.initPromise) {
      throw new AppError('chat_history_busy', 'The chat model is still in use. Please retry after it finishes.');
    }
    const { context, generation } = this.getReadyContextOrThrow();
    const modelId = this.state.activeModelId ?? '';
    const owner: AuxiliaryOperationOwner = { modelId, cancelled: false };
    // Reserve synchronously. A load, prompt or auxiliary job may not race the native clear.
    this.auxiliaryOperation = owner;
    try {
      await this.runExclusiveOperation(async () => {
        this.assertContextStillCurrent(context, generation);
        const clearing = context.clearCache(true);
        const drainPromise = clearing.then(() => undefined, () => undefined);
        const outcome = await this.waitForUnloadPromise(drainPromise, 30_000);
        if (outcome === 'timed_out') {
          const error = new AppError('engine_recovery_required', 'The native chat cache is still being cleared.');
          this.detachCurrentContextAfterTimedOutOperation(modelId, error, { drainPromise });
          throw error;
        }
        await clearing;
        this.queuedPromptCache = null;
      });
    } finally {
      if (this.auxiliaryOperation === owner) this.auxiliaryOperation = null;
    }
  }

  /** File deletion must cross this barrier even while the visible chat is idle. */
  public assertModelResourcesIdle(resourcePaths?: readonly string[]): void {
    this.assertNoOrphanedContextReleasePending();
    let contextOwnsResources = Boolean(this.context);
    if (this.context && resourcePaths !== undefined) {
      // Compare native consumers' original paths, not mutable registry metadata.
      const main = this.loadedArtifactIdentity?.resolvedPath;
      const projector = this.activeMultimodalContext?.projectorResolvedPath;
      const draft = this.activeSpeculativeDraftPath;
      const unknownOwnership = !main
        || (this.activeMultimodalContext !== null && !projector)
        || (this.activeSpeculativeDecoding?.mode === 'draft_model' && !draft);
      const heldPaths = [main, projector, draft, ...this.activeLoraAdapters.map(adapter => adapter.path), ...this.uncertainLoraPaths].filter((path): path is string => Boolean(path))
        .map(fileUriToNativePath);
      contextOwnsResources = unknownOwnership || resourcePaths.some(path => heldPaths.includes(fileUriToNativePath(path)));
    }
    if (contextOwnsResources || this.initPromise || this.auxiliaryOperation || this.autotuneReserved || this.exclusiveOperationCount > 0 || this.isUnloading
      || this.hasActiveCompletion() || this.hasActiveContextOperation()) {
      throw new AppError('engine_busy', 'Model resources are still in use. Please retry after the operation finishes.');
    }
  }

  /** Holds the lifecycle queue until asynchronous file/storage mutation settles. */
  public async runWithIdleModelResources<T>(operation: () => Promise<T>, resourcePaths?: readonly string[]): Promise<T> {
    this.assertModelResourcesIdle(resourcePaths);
    // runExclusiveOperation reserves synchronously before its first await. Loads
    // admitted later queue behind deletion; auxiliary admission sees the lease.
    return this.runExclusiveOperation(operation);
  }

  public async runWithAuxiliaryContext<T>(
    request: AuxiliaryContextRequest,
    operation: (context: LlamaContext) => Promise<T>,
  ): Promise<T> {
    return this.runWithAuxiliarySequence(request, sequence => sequence.withContext(request, operation));
  }

  /** One lifecycle lease spans A -> B -> C -> A; phase changes never re-enter its queue. */
  public async runWithAuxiliarySequence<T>(
    request: AuxiliarySequenceRequest,
    operation: (sequence: AuxiliaryContextSequence) => Promise<T>,
  ): Promise<T> {
    this.assertLocalToolRunOwner(request.runOwner);
    this.assertNoOrphanedContextReleasePending();
    if (this.auxiliaryOperation || this.autotuneReserved || this.exclusiveOperationCount > 0 || this.hasActiveCompletion()
      || this.contextOperationRunner.hasActiveChatBlocking() || this.isUnloading || this.initPromise) {
      throw new AppError('engine_busy', 'The engine is busy. Retry after the current operation finishes.');
    }
    const toolOwner = request.runOwner ? this.localToolRun : null;
    if (toolOwner) {
      toolOwner.assertSelectionCanPublish();
      if (toolOwner.handoffActive || this.getPromptContextIdentity() !== toolOwner.contextIdentity
        || auxiliaryLoadProfileIdentity(this.getEffectiveLoadParameters()) !== toolOwner.loadIdentity) {
        throw new AppError('engine_busy', 'The local tool context changed before auxiliary work.');
      }
    }
    const owner: AuxiliaryOperationOwner = { modelId: '', cancelled: false };
    this.auxiliaryOperation = owner;
    this.auxiliaryRestoreError = undefined;
    this.cancelScheduledContextRecovery();
    const selectionCurrent = () => {
      try {
        if (owner.cancelled || !(request.isSelectionCurrent ?? request.isCurrent)()) return false;
        if (toolOwner) {
          if (this.localToolRun !== toolOwner || (!request.isSelectionCurrent && toolOwner.controller.signal.aborted)) return false;
          toolOwner.assertSelectionCanPublish();
        }
        return true;
      } catch { return false; }
    };
    const isCurrent = () => {
      try {
        return !request.signal?.aborted && !toolOwner?.controller.signal.aborted
          && selectionCurrent() && request.isCurrent();
      } catch { return false; }
    };
    const assertCurrent = () => {
      if (!isCurrent()) throw new AppError('engine_busy', 'The auxiliary model check was cancelled.');
    };
    owner.isCurrent = selectionCurrent;
    let failureObserved = false;
    const observeFailure = (stage: AuxiliaryFailureStage) => {
      if (failureObserved) return;
      failureObserved = true;
      try { request.observeFailure?.(stage); } catch { /* Diagnostics cannot change the transaction. */ }
    };
    const observeTiming = (stage: 'detach' | 'backbone_init' | 'context_release' | 'restore', phase: 'started' | 'settled') => {
      try { request.observeTiming?.(stage, phase); } catch { /* Diagnostics cannot change ownership. */ }
    };
    // Notify auto-load observers before detaching A. No native handles are published.
    this.updateState(this.state);
    try {
      return await this.runExclusiveOperation(async () => {
        assertCurrent();
        const previousModelId = this.context ? this.state.activeModelId : undefined;
        const previousContextIdentity = this.getPromptContextIdentity();
        const previousProfile = this.getEffectiveLoadParameters();
        const previousProfileIdentity = auxiliaryLoadProfileIdentity(previousProfile);
        const previousArtifact = this.loadedArtifactIdentity ? { ...this.loadedArtifactIdentity } : null;
        const previousMultimodal = this.activeMultimodalContext ? { ...this.activeMultimodalContext } : null;
        const previousLora = this.activeLoraAdapters.map(adapter => ({ ...adapter }));
        const previousModel = previousModelId ? registry.getModel(previousModelId) : undefined;
        const previousBinding = previousModel ? getCompanionBindingIdentity(previousModel) : null;
        // Restore the actual loaded profile, including temporary CPU/context
        // overrides. Saved defaults can describe a different allocation.
        const previousLoadParams = previousModelId ? previousProfile ?? {
          ...getModelLoadParametersForModel(previousModelId),
          contextSize: this.activeContextSize,
          gpuLayers: this.initGpuLayers ?? this.activeGpuLayers,
          backendPolicy: this.activeBackendMode === 'unknown' ? this.effectiveBackendPolicy ?? undefined : this.activeBackendMode,
          selectedBackendDevices: this.initDevices,
          mtpEnabled: this.activeSpeculativeDecoding !== null,
          ...(isPublicKvCacheType(this.initCacheTypeK) ? { cacheTypeK: this.initCacheTypeK } : {}),
          ...(isPublicKvCacheType(this.initCacheTypeV) ? { cacheTypeV: this.initCacheTypeV } : {}),
          ...(this.initFlashAttnType ? { flashAttention: this.initFlashAttnType } : {}),
          ...(this.initUseMmap !== null ? { useMmap: this.initUseMmap } : {}),
          ...(this.initUseMlock !== null ? { useMlock: this.initUseMlock } : {}),
          cpuThreads: this.initNThreads,
          cpuMask: this.initCpuMask,
          ...(this.initCpuStrict !== null ? { cpuStrict: this.initCpuStrict } : {}),
          nBatch: this.initNBatch,
          nUbatch: this.initNUbatch,
          kvUnified: this.initKvUnified,
          parallelSlots: 1,
        } satisfies ModelLoadParameters : undefined;
        let result!: T;
        let operationError: unknown;
        let restorationReceipt: AuxiliaryRestoreReceipt | undefined;
        let phaseActive = false;
        let sequenceFinished = false;
        let phaseDrain: Promise<unknown> | null = null;
        const withContext: AuxiliaryContextSequence['withContext'] = async <R>(
          phase: AuxiliaryContextRequest, nativeCallback: (context: LlamaContext) => Promise<R>,
        ): Promise<R> => {
          if (sequenceFinished || phaseActive) throw new AppError('engine_busy', 'Auxiliary phases must run sequentially.');
          assertCurrent();
          const nativeDrainTimeoutMs = phase.nativeDrainTimeoutMs ?? 30_000;
          if (!Number.isSafeInteger(nativeDrainTimeoutMs) || nativeDrainTimeoutMs < 1_000 || nativeDrainTimeoutMs > 600_000) {
            throw new AppError('action_failed', 'The auxiliary operation budget is invalid.');
          }
          phaseActive = true;
          owner.modelId = phase.modelId;
          let auxiliaryContext: LlamaContext | null = null;
          let initStarted = false;
          const assertPhaseCurrent = () => {
            assertCurrent();
            let phaseCurrent = false;
            try { phaseCurrent = phase.isCurrent(); } catch { /* Unknown selection ownership fails closed. */ }
            if (phase.signal?.aborted || !phaseCurrent) {
              // A pure Stop blocks phases but does not invalidate stable model/chat ownership.
              if (!phase.signal?.aborted && !request.signal?.aborted) owner.cancelled = true;
              throw new AppError('engine_busy', 'The auxiliary model operation was cancelled.');
            }
          };
          const work = (async () => {
            let phaseOperationFailed = false;
            let phaseOperationError: unknown;
            let failureStage: AuxiliaryFailureStage = 'before_init';
            try {
              assertPhaseCurrent();
              await phase.beforeInit?.();
              assertPhaseCurrent();
              this.assertNoOrphanedContextReleasePending();
              initStarted = true;
              failureStage = 'backbone_init';
              observeTiming('backbone_init', 'started');
              try {
                auxiliaryContext = await this.awaitModelInitWithProgressWatchdog(
                  progress => initLlamaContext({ ...phase.initParams,
                    n_parallel: this.comparisonOperation?.phase === phase ? 2 : 1,
                    state_cache_budget_mb: DISABLED_PROMPT_STATE_CACHE_BUDGET_MB,
                    state_cache_max_checkpoints: PROMPT_STATE_CACHE_MAX_CHECKPOINTS }, progress), () => undefined,
                );
              } finally { observeTiming('backbone_init', 'settled'); }
              assertPhaseCurrent();
              // Serial embedding and reranking have no stop method. Await the
              // actual callback, retaining native ownership throughout its drain.
              let value!: R;
              let nativeOperationError: unknown;
              failureStage = 'native_callback';
              const nativeOperation = Promise.resolve().then(() => nativeCallback(auxiliaryContext!)).then(
                next => { value = next; }, error => { nativeOperationError = error; },
              );
              const drain = await this.waitForUnloadPromise(nativeOperation, nativeDrainTimeoutMs);
              if (drain === 'timed_out') {
                this.scheduleOrphanedContextRelease({ activeModelId: null, context: auxiliaryContext,
                  drainPromise: nativeOperation });
                auxiliaryContext = null;
                const timeoutError = this.recordOrphanedContextReleaseTerminalError({
                  message: DETACHED_CONTEXT_RELEASE_STILL_OWNED_MESSAGE, reason: 'drain_timeout',
                });
                this.beginBoundedOrphanedContextReleaseWatch();
                throw timeoutError;
              }
              if (nativeOperationError) throw nativeOperationError;
              assertPhaseCurrent();
              return value;
            } catch (error) {
              observeFailure(failureStage);
              phaseOperationFailed = true;
              phaseOperationError = error;
              throw error;
            } finally {
              try {
                if (auxiliaryContext || (initStarted && !this.orphanedContextReleaseError)) {
                  observeTiming('context_release', 'started');
                  try {
                    if (auxiliaryContext) await this.releaseNativeContextsConfirmed(auxiliaryContext);
                    else await this.releaseNativeContextsConfirmed();
                  } finally { observeTiming('context_release', 'settled'); }
                }
              } catch (cleanupError) {
                observeFailure('context_release');
                if (phaseOperationFailed) throw new AuxiliaryContextCleanupError(phaseOperationError, cleanupError);
                throw cleanupError;
              } finally { phaseActive = false; }
            }
          })();
          phaseDrain = work;
          // If a caller forgets to await a phase, the transaction still owns and
          // drains it before restoration. Preserve the original phase rejection.
          void work.catch(() => undefined);
          return work;
        };
        let sequenceFailureStage: AuxiliaryFailureStage = 'detach';
        try {
          // Completion admission observes auxiliaryOperation synchronously, so no
          // new user generation can start between this check and the detach.
          if (this.hasActiveCompletion()) throw new AppError('engine_busy', 'A response is being generated.');
          if (toolOwner) toolOwner.handoffActive = true;
          if (this.context) {
            observeTiming('detach', 'started');
            try { await this.unloadInternal({ preservePromptPreparation: true }); }
            finally { observeTiming('detach', 'settled'); }
          }
          assertCurrent();
          sequenceFailureStage = 'native_callback';
          result = await operation({ withContext });
          assertCurrent();
        } catch (error) {
          observeFailure(sequenceFailureStage);
          operationError = error;
        } finally {
          sequenceFinished = true;
          if (phaseDrain) {
            try { await phaseDrain; } catch (error) { operationError ??= error; }
          }
        }
        if (previousModelId && selectionCurrent() && !this.orphanedContextReleaseError) {
          observeTiming('restore', 'started');
          try {
            const currentModel = registry.getModel(previousModelId);
            if ((currentModel ? getCompanionBindingIdentity(currentModel) : null) !== previousBinding) {
              throw new AppError('engine_busy', 'The previous chat model changed during auxiliary work.');
            }
            await this.loadWithProjectorResolutionOperationCache(previousModelId, {
              loadParamsOverride: previousLoadParams, loadParamsMode: 'replace',
              preferLastWorkingProfile: true,
            }, new Map(), { lifecycleOwned: true, runOwner: request.runOwner, restoreAuxiliaryOwner: true });
            if (!selectionCurrent() && this.context) {
              await this.unloadInternal({ preservePromptPreparation: true });
            } else {
              const restoreMatches = (!previousProfile || auxiliaryLoadProfileIdentity(this.getEffectiveLoadParameters()) === previousProfileIdentity)
                && (previousArtifact === null ? this.loadedArtifactIdentity === null
                  : this.loadedArtifactIdentity !== null && this.areLoadedModelArtifactIdentitiesEqual(previousArtifact, this.loadedArtifactIdentity))
                && JSON.stringify(previousMultimodal) === JSON.stringify(this.activeMultimodalContext)
                && JSON.stringify(previousLora) === JSON.stringify(this.activeLoraAdapters);
              if (!restoreMatches) {
                if (this.context) await this.unloadInternal({ preservePromptPreparation: true });
                throw new AppError('engine_recovery_required', 'The previous chat model profile could not be restored exactly.');
              }
              if (toolOwner) {
                // Only this verified internal handoff can move the lease to a
                // new epoch. Old token/prepared-request caches remain invalid.
                toolOwner.contextIdentity = this.getPromptContextIdentity();
                toolOwner.loadIdentity = previousProfileIdentity;
                toolOwner.handoffActive = false;
              }
              restorationReceipt = { previousContextIdentity,
                restoredContextIdentity: this.getPromptContextIdentity(), modelId: previousModelId };
            }
          } catch (error) {
            observeFailure('restore');
            if (this.orphanedContextReleaseError) throw error;
            this.auxiliaryRestoreError = 'The auxiliary check ended, but the previous chat model could not be restored.';
            this.updateState({ ...this.state, status: EngineStatus.ERROR, lastError: this.auxiliaryRestoreError });
            throw new AppError('model_load_failed', this.auxiliaryRestoreError, { details: { phase: 'auxiliary_restore' } });
          } finally { observeTiming('restore', 'settled'); }
        }
        if (restorationReceipt && isCurrent()) request.onRestored?.(restorationReceipt);
        // Stop must not replace an unconfirmed native teardown failure with cancellation.
        if (operationError instanceof AppError && operationError.code === 'engine_recovery_required') throw operationError;
        assertCurrent();
        if (operationError) throw operationError;
        return result;
      });
    } finally {
      this.auxiliaryOperation = null;
      this.updateState(this.state);
    }
  }

  public async unload(): Promise<void> {
    const toolRun = this.localToolRun;
    if (toolRun) {
      toolRun.controller.abort();
      await this.interruptActiveCompletion();
      if (await this.waitForUnloadPromise(toolRun.settled, CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS) === 'timed_out') {
        throw new AppError('engine_busy', 'Local document work is still stopping.');
      }
    }
    if (this.auxiliaryOperation) {
      this.invalidateAuxiliaryContextOperation();
      throw new AppError('engine_busy', 'An auxiliary model is still using native resources. Retry after it finishes.');
    }
    this.cancelScheduledContextRecovery();
    await this.waitForOrphanedContextRelease();
    await this.runExclusiveOperation(async () => {
      this.assertNoOrphanedContextReleasePending();
      await this.unloadInternal();
    });
    if (this.contextRecoveryStatus !== 'idle') {
      this.contextRecoveryStatus = 'idle';
      this.contextRecoveryModelId = null;
      this.updateState(this.state);
    }
  }

  /** Profile compatibility only. Request validation and fresh memory admission still run at start. */
  public supportsChatComparison(): boolean {
    const metadata = this.context?.model?.metadata;
    if (!metadata || typeof metadata !== 'object' || !('general.architecture' in metadata)) return false;
    return this.activeNativeInitParams !== null && !!this.effectiveLoadParameters
      && !!this.loadedArtifactIdentity?.sizeBytes
      && ['llama', 'qwen2', 'qwen3'].includes(String(metadata['general.architecture']))
      && !this.activeMultimodalContext && !this.activeSpeculativeDecoding
      && supportsComparisonProfile(this.activeNativeInitParams, this.activeContextSize);
  }

  /** An explicit transient same-model allocation; the existing auxiliary owner restores A exactly. */
  public async compareChatCompletions(options: CompareChatCompletionsOptions): Promise<readonly [ComparisonCompletionOutcome, ComparisonCompletionOutcome]> {
    if (!this.comparisonOperation) {
      this.comparisonDiagnostics = undefined;
      this.comparisonDiagnosticsOwner = undefined;
      this.updateState(this.state);
    }
    this.assertExpectedCompletionModel(options.expectedModelId);
    this.assertContextRecoveryNotRequired();
    const { context: originalContext } = this.getReadyContextOrThrow();
    const nativeProfile = this.activeNativeInitParams;
    const profile = this.getEffectiveLoadParameters();
    const artifact = this.loadedArtifactIdentity;
    const metadata: Record<string, unknown> = Object.fromEntries(Object.entries(originalContext.model?.metadata ?? {}));
    if (this.comparisonOperation || !nativeProfile || !profile || !artifact?.sizeBytes
      || !this.supportsChatComparison()
      || hasToolProtocol(options.messages)
      || options.messages.some(message => (message.attachments?.length ?? 0) > 0
        || (message.mediaPaths?.length ?? 0) > 0 || message.contentParts?.some(part => part.type !== 'text'))) {
      throw new AppError('action_failed', 'Comparison requires a supported CPU text model without media, tools, or speculative decoding.');
    }
    const loraBytes = getLoraAdapterMemoryBytes(profile.loraAdapters);
    if (loraBytes === null) throw new AppError('model_memory_insufficient', 'The selected adapters do not have verified memory sizes.');
    const originalModel = registry.getModel(options.expectedModelId);
    if (!originalModel) throw new AppError('chat_model_not_loaded', 'The comparison model is no longer available.');
    const capturedBinding = getCompanionBindingIdentity(originalModel);
    const capturedSavedProfile = JSON.stringify(getModelLoadParametersForModel(options.expectedModelId));
    const selectionCurrent = () => {
      const model = registry.getModel(options.expectedModelId);
      return isPrivateStorageWritable() && options.isCurrent() && Boolean(model)
        && getCompanionBindingIdentity(model!) === capturedBinding
        && JSON.stringify(getModelLoadParametersForModel(options.expectedModelId)) === capturedSavedProfile;
    };
    const messages = options.messages.map(message => ({ role: message.role, content: message.content,
      ...(message.contentParts ? { contentParts: message.contentParts.map(part => ({ ...part })) } : {}) }));
    const now = Math.floor(Date.now() / 1000);
    const variants = options.variants.map(variant => ({ params: { ...variant.params },
      generation: freezeGenerationParameters(variant.generation, now) }));
    for (const variant of variants) {
      // Formatting, parser, grammar and media fields belong only to PreparedLlamaRequest.
      if (Object.entries(variant.params).some(([key, value]) => !COMPARISON_SAMPLING_KEYS.has(key)
        || (typeof value === 'number' && !Number.isFinite(value)))) {
        throw new AppError('action_failed', 'Comparison accepts only finite request-local sampling parameters.');
      }
      const numericBounds: readonly [keyof ComparisonSamplingParams, number, number, boolean][] = [
        ['temperature', 0, 2, false], ['top_p', 0, 1, false], ['min_p', 0, 1, false],
        ['top_k', 0, 10_000, true], ['penalty_repeat', 0, 2, false],
        ['seed', -1, 0xffffffff, true], ['thinking_budget_tokens', -1, 512, true],
      ];
      if (numericBounds.some(([key, min, max, integer]) => {
        const value = variant.params[key];
        return value !== undefined && (typeof value !== 'number' || value < min || value > max
          || (integer && !Number.isSafeInteger(value)));
      }) || (variant.params.enable_thinking !== undefined && typeof variant.params.enable_thinking !== 'boolean')
        || (variant.params.reasoning_format !== undefined && !['none', 'auto', 'deepseek'].includes(variant.params.reasoning_format))) {
        throw new AppError('action_failed', 'The comparison sampling parameters are outside their supported bounds.');
      }
      const limit = variant.params.n_predict ?? 384;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 512) {
        throw new AppError('action_failed', 'Comparison answers must have a token limit from 1 to 512.');
      }
    }
    const initParams = buildComparisonNativeProfile({ ...nativeProfile,
      lora_list: this.activeLoraAdapters.map(adapter => ({ ...adapter })) }, this.activeContextSize);
    const controller = new AbortController();
    const phase: AuxiliaryContextRequest = { modelId: options.expectedModelId, initParams,
      signal: controller.signal, isCurrent: selectionCurrent, nativeDrainTimeoutMs: 120_000,
      beforeInit: async () => {
        this.comparisonDiagnostics = admitComparisonMemory({ params: initParams, metadata,
          modelBytes: artifact.sizeBytes!, loraBytes, snapshot: await getFreshMemorySnapshot(0) });
        this.comparisonDiagnosticsOwner = { modelId: options.expectedModelId, fileIdentity: capturedBinding,
          profileIdentity: auxiliaryLoadProfileIdentity(profile) };
        this.updateState(this.state);
      } };
    const owner = { controller, phase, cancelled: new Set<0 | 1>(),
      handles: new Map<0 | 1, ReturnType<typeof startParallelCompletion>>(), drains: [] as Promise<unknown>[] };
    this.comparisonOperation = owner;
    const abort = () => {
      controller.abort();
      for (const index of [0, 1] as const) {
        owner.cancelled.add(index);
        void owner.handles.get(index)?.cancel().catch(() => undefined);
      }
    };
    options.signal?.addEventListener('abort', abort);
    if (options.signal?.aborted) abort();
    try {
      return await this.runWithAuxiliarySequence({ isCurrent: selectionCurrent,
        isSelectionCurrent: selectionCurrent, signal: controller.signal }, sequence => sequence.withContext(phase, async context => {
        const epoch = this.contextGeneration;
        const assertCurrent = () => {
          if (controller.signal.aborted || !selectionCurrent()) throw new AppError('engine_busy', 'Comparison was cancelled.');
        };
        if (initParams.lora_list?.length) {
          const loaded = await context.getLoadedLoraAdapters();
          if (loaded.length !== initParams.lora_list.length || loaded.some((adapter, index) => {
            const expected = initParams.lora_list![index];
            return fileUriToNativePath(adapter.path) !== fileUriToNativePath(expected.path)
              || Math.fround(adapter.scaled ?? 1) !== Math.fround(expected.scaled ?? 1);
          })) throw new AppError('model_load_failed', 'Comparison could not confirm the selected adapters.');
        }
        const preparedVariants: { params: CompletionParams; output: ReturnType<typeof prepareStructuredOutput> }[] = [];
        // Both formatter/parser/tokenizer paths finish before native decode starts.
        for (const variant of variants) {
          assertCurrent();
          const output = prepareStructuredOutput(variant.generation.output);
          const enableThinking = output.mode === 'text' && (variant.params.enable_thinking ?? false);
          const reasoningFormat = output.mode === 'text'
            ? variant.generation.reasoningFormat ?? variant.params.reasoning_format ?? 'none' : 'none';
          const prepared = await this.preparedRequestCache.prepare({ context, epoch, messages,
            generation: variant.generation, enableThinking, reasoningFormat });
          assertCurrent();
          const tokenized = await tokenizeFormattedPrompt({ context, prompt: prepared.completion.prompt ?? '' });
          assertCurrent();
          const count = getCompletionPromptTokenCount(context, tokenized);
          const limit = variant.params.n_predict ?? 384;
          if (count + limit + 16 > (initParams.n_ctx ?? 0) / 2) {
            throw new AppError('message_too_long', 'The comparison prompt and answer exceed the per-request context budget.');
          }
          const sampling = resolveAdvancedSampling(variant.generation);
          if (sampling.ignore_eos && (prepared.completion.grammar || prepared.completion.json_schema)) {
            throw new AppError('action_failed', 'Ignoring EOS cannot be combined with an output grammar.');
          }
          const stops = this.resolveCompletionStopWords({
            stopWords: this.normalizeAdditionalStopWords(prepared.formatted.additional_stops),
            strictRoleSystemNormalization: resolveStrictRoleSystemNormalization(prepared.formatted),
            templateType: readFormattedChatType(prepared.formatted),
          });
          preparedVariants.push({ output, params: { ...prepared.completion, ...sampling,
            ...variant.params, n_predict: limit, enable_thinking: enableThinking, reasoning_format: reasoningFormat,
            temperature: variant.params.temperature ?? 0.7, top_p: variant.params.top_p ?? 0.9,
            top_k: variant.params.top_k ?? 40, min_p: variant.params.min_p ?? 0.05,
            penalty_repeat: variant.params.penalty_repeat ?? 1, seed: variant.params.seed ?? -1,
            thinking_budget_tokens: enableThinking
              ? variant.generation.thinkingBudgetTokens ?? variant.params.thinking_budget_tokens ?? -1 : -1,
            stop: [...new Set([...stops.stopWords, ...(variant.generation.stop ?? [])])] } });
        }
        assertCurrent();
        await enableParallelContext(context, { n_parallel: 2, n_batch: initParams.n_batch ?? 512 });
        let subscriptionCurrent = true;
        const subscription = subscribeParallelStatus(context, status => options.onNativeStatus?.(status),
          () => subscriptionCurrent && !controller.signal.aborted && selectionCurrent());
        void subscription.catch(() => undefined);
        const requestOwner = `comparison-${epoch}-${++this.nextParallelRequestId}`;
        const profileIdentity = JSON.stringify({ policy: 'text-comparison-v1', profile, initParams,
          slots: 2, perRequestContextTokens: (initParams.n_ctx ?? 0) / 2 });
        const outcomes: [ComparisonCompletionOutcome, ComparisonCompletionOutcome] = [{ status: 'cancelled' }, { status: 'cancelled' }];
        const jobs: Promise<void>[] = [];
        try {
          if ((await getParallelContextStatus(context)).n_parallel !== 2) {
            throw new AppError('action_failed', 'The runtime did not confirm two comparison slots.');
          }
          await subscription;
          assertCurrent();
          // Subscribing does not emit an initial queue snapshot.
          // Give native QA a pre-admission timing anchor without prompt content.
          const initialStatus = await getParallelContextStatus(context);
          try { options.onNativeStatus?.(initialStatus); } catch { /* Diagnostics cannot change ownership. */ }
          assertCurrent();
          for (const index of [0, 1] as const) {
            if (owner.cancelled.has(index)) { options.onState?.(index, 'cancelled'); continue; }
            const prepared = preparedVariants[index];
            const handle = startParallelCompletion({ context,
              identity: { id: `${requestOwner}-${index}`, ownerId: requestOwner, modelId: options.expectedModelId,
                fileIdentity: capturedBinding, contextEpoch: epoch, profileIdentity, outputMode: prepared.output.mode },
              params: prepared.params,
              onState: state => { if (selectionCurrent()) options.onState?.(index, state); },
              onToken: data => {
                if (owner.cancelled.has(index) || controller.signal.aborted || !selectionCurrent()) return;
                options.onToken?.(index, { token: data.token ?? '', content: data.content,
                  ...(data.content !== undefined ? { contentMode: 'cumulative' as const } : {}),
                  ...(data.reasoning_content !== undefined ? { reasoningContent: data.reasoning_content,
                    reasoningContentMode: 'cumulative' as const } : {}), accumulatedText: data.accumulated_text });
              } });
            owner.handles.set(index, handle);
            owner.drains.push(handle.promise);
            if (owner.cancelled.has(index) || controller.signal.aborted) void handle.cancel().catch(() => undefined);
            jobs.push(handle.promise.then(result => {
              if (owner.cancelled.has(index) || handle.state === 'cancelled' || !selectionCurrent()) return;
              const validation = prepared.output.mode === 'text' ? undefined : validateStructuredOutputResult(prepared.output, {
                content: result.content ?? (result.reasoning_content ? '' : result.text ?? ''),
                interrupted: result.interrupted, stoppedLimit: result.stopped_limit,
                truncated: result.truncated, contextFull: result.context_full });
              if (validation && (validation.status === 'invalid' || validation.status === 'incomplete'
                || result.interrupted || result.stopped_limit || result.truncated || result.context_full)) {
                outcomes[index] = { status: 'error', error: new AppError('action_failed', 'The comparison answer did not complete its output constraints.') };
                return;
              }
              outcomes[index] = { status: 'success', result: { ...result,
                ...(validation ? { structuredOutput: validation } : {}) } };
            }, error => { outcomes[index] = owner.cancelled.has(index) ? { status: 'cancelled' } : { status: 'error', error }; }));
          }
          const nativeDrain = Promise.all(jobs).then(() => undefined);
          const completion = nativeDrain.then((): LlamaCompletionResult => ({}));
          this.completionRunner.start(completion, () => undefined);
          this.completionRunner.attachDriver(completion, nativeDrain);
          try { await nativeDrain; }
          finally { this.completionRunner.clearIfActive(completion); }
          return outcomes;
        } finally {
          // Admission failures in a neighbouring request do not release an accepted native owner.
          await Promise.allSettled(jobs);
          subscriptionCurrent = false;
          await subscription.then(remove => remove(), () => undefined);
          await disableParallelContext(context);
        }
      }));
    } finally {
      options.signal?.removeEventListener('abort', abort);
      // A phase watchdog can return before a native job. Keep its individual Stop
      // handles available throughout quarantine, until the actual jobs settle.
      const clear = () => { if (this.comparisonOperation === owner) this.comparisonOperation = null; };
      if (owner.drains.length) void Promise.allSettled(owner.drains).then(clear);
      else clear();
    }
  }

  public async stopComparisonVariant(index: 0 | 1): Promise<void> {
    const owner = this.comparisonOperation;
    if (!owner) return;
    owner.cancelled.add(index);
    await owner.handles.get(index)?.cancel();
  }

  public async chatCompletion({
    messages,
    expectedModelId,
    mediaPaths,
    multimodalReadiness,
    onToken,
    params,
    generation,
    toolRequest,
    runOwner,
    promptTurn,
  }: LlmChatCompletionOptions): Promise<LlamaCompletionResult> {
    this.assertLocalToolRunOwner(runOwner);
    const predictTokens = params?.n_predict === undefined ? 512 : params.n_predict;
    if (!Number.isSafeInteger(predictTokens) || predictTokens < 0 || predictTokens > MAX_COMPLETION_PREDICT_TOKENS) {
      throw new AppError('action_failed', 'The completion token budget must be an integer from 0 to 16384.');
    }
    const requestGeneration = freezeGenerationParameters(generation);
    const sampling = resolveAdvancedSampling(requestGeneration);
    const output = prepareStructuredOutput(toolRequest?.phase === 'tools' ? undefined : requestGeneration.output);
    if (this.auxiliaryOperation) {
      throw new AppError('engine_busy', 'An auxiliary model check is using the engine. Please retry.');
    }
    if (this.isUnloading) {
      throw new AppError('engine_unloading', 'The model engine is unloading. Please wait a moment.');
    }

    this.assertContextRecoveryNotRequired();
    this.assertExpectedCompletionModel(expectedModelId, {
      // A matching model may still be completing projector initialization.
      // The completion driver waits on the same initPromise and validates the
      // fully READY model again before it touches the native context.
      allowMatchingInitialization: true,
    });

    if (this.completionRunner.hasActive()) {
      throw new AppError('engine_busy', 'A response is already being generated.');
    }

    const requestMessages = mergeTopLevelMediaPathsIntoLatestUserMessage(messages, mediaPaths);
    const requestMediaPaths = getMessagesMediaPaths(requestMessages);
    const requestMediaPathOccurrenceCount = countMergedRequestMediaPathOccurrences(messages, mediaPaths);
    const requestAudioInputOccurrenceCount = countMessageAudioInputOccurrencesInMessages(requestMessages);
    const requestMediaInputOccurrenceCount = requestMediaPathOccurrenceCount + requestAudioInputOccurrenceCount;
    const effectiveMultimodalReadiness = this.resolveLatestMultimodalReadinessForRequest(multimodalReadiness);
    const shouldRecordMultimodalDiagnostics = requestMediaInputOccurrenceCount > 0
      || (effectiveMultimodalReadiness !== undefined && effectiveMultimodalReadiness.status !== 'ready');
    if (shouldRecordMultimodalDiagnostics) {
      this.recordRecentMultimodalDiagnostics({
        messages: requestMessages,
        mediaPaths: requestMediaPaths,
        mediaPathOccurrenceCount: requestMediaInputOccurrenceCount,
        readiness: effectiveMultimodalReadiness,
      });
    }
    try {
      assertMultimodalReadyForMediaPaths(
        requestMediaPaths,
        effectiveMultimodalReadiness,
        requestMediaPathOccurrenceCount,
        this.state.activeModelId,
      );
      assertMultimodalReadyForAudioInputs(
        requestAudioInputOccurrenceCount,
        effectiveMultimodalReadiness,
        this.state.activeModelId,
      );
    } catch (error) {
      this.recordRecentMultimodalDiagnostics({
        messages: requestMessages,
        mediaPaths: requestMediaPaths,
        mediaPathOccurrenceCount: requestMediaInputOccurrenceCount,
        readiness: effectiveMultimodalReadiness,
        failureReason: effectiveMultimodalReadiness?.failureReason ?? getErrorMessageText(error),
      });
      throw error;
    }

    const releaseCompletionReservation = this.contextOperationRunner.reserve(
      'completion',
      new AppError('engine_busy', CONTEXT_OPERATION_STOP_MESSAGE),
    );

    let resolveCompletion!: (result: LlamaCompletionResult) => void;
    let rejectCompletion!: (error: unknown) => void;
    const completionTask = new Promise<LlamaCompletionResult>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });

    const interruptGeneration = this.completionRunner.start(completionTask, rejectCompletion);

    const completionDriver = (async () => {
      try {
        if (
          this.initPromise
          && (
            this.state.status === EngineStatus.INITIALIZING
            || requestMediaInputOccurrenceCount > 0
          )
        ) {
          await this.completionRunner.raceAgainstInterruption(
            this.initPromise,
            interruptGeneration,
            () => this.createCompletionInterruptedError(),
          );
          this.assertCompletionNotInterrupted(interruptGeneration);
        }

        this.assertExpectedCompletionModel(expectedModelId);
        const { context, generation: contextGeneration } = this.getReadyContextOrThrow();
        const activeSpeculativeConfig = this.activeSpeculativeDecoding
          ? { ...this.activeSpeculativeDecoding }
          : null;
        const configuredSpeculativeDecoding = this.configuredSpeculativeDecoding
          ? { ...this.configuredSpeculativeDecoding }
          : null;
        const completionStartedAtMs = Date.now();
        await assertMediaDecoderAdmission(requestMessages, requestMediaPaths, requestMediaPathOccurrenceCount, () => {
          this.assertCompletionNotInterrupted(interruptGeneration);
          this.assertContextStillCurrent(context, contextGeneration);
        });
        let firstTokenAtMs: number | null = null;
        let didUseSpeculativeCompletionFallback = false;
        try {
          this.assertActiveMultimodalRuntimeReadyForMediaPaths(
            requestMediaPaths,
            effectiveMultimodalReadiness,
            requestMediaPathOccurrenceCount,
          );
          this.assertActiveMultimodalRuntimeReadyForAudioInputs(
            requestAudioInputOccurrenceCount,
            effectiveMultimodalReadiness,
          );
        } catch (error) {
          this.recordRecentMultimodalDiagnostics({
            messages: requestMessages,
            mediaPaths: requestMediaPaths,
            mediaPathOccurrenceCount: requestMediaInputOccurrenceCount,
            readiness: effectiveMultimodalReadiness,
            failureReason: effectiveMultimodalReadiness?.failureReason ?? getErrorMessageText(error),
          });
          throw error;
        }

        let hasStreamedTokens = false;
        const markTokensStreamed = () => {
          if (!hasStreamedTokens) {
            firstTokenAtMs = Date.now();
            void this.captureAfterFirstTokenSnapshotIfNeeded();
          }
          hasStreamedTokens = true;
        };

        let strictRoleSystemNormalization: StrictRoleSystemNormalization = 'plain';
        const runCompletion = async (
          completionMessages: LlmChatMessage[],
          onTokensStreamed: () => void,
          disableSpeculative = false,
        ) => {
          this.assertCompletionNotInterrupted(interruptGeneration);
          const enableThinking = output.mode === 'text' && (params?.enable_thinking ?? false);
          const reasoningFormat: ChatCompletionReasoningFormat = output.mode === 'text'
            ? requestGeneration.reasoningFormat ?? params?.reasoning_format ?? 'none' : 'none';
          const prepared = await this.trackContextOperation(async (cancellation) => {
            cancellation.throwIfCancelled();
            this.assertCompletionNotInterrupted(interruptGeneration);
            const resolution = await this.preparedRequestCache.prepare({
              context,
              epoch: contextGeneration,
              messages: completionMessages,
              generation: requestGeneration,
              enableThinking,
              reasoningFormat,
              toolRequest,
            }).catch((error: unknown) => {
              if (process.env.NODE_ENV !== 'test') {
                console.warn('[LLMEngine] Failed to prepare chat template', getSanitizedTemplateFormatterErrorMetadata(error));
              }
              throw error;
            });
            this.assertContextStillCurrent(context, contextGeneration);
            cancellation.throwIfCancelled();
            this.assertCompletionNotInterrupted(interruptGeneration);
            return resolution;
          }, {
            priority: 'completion',
            startTimeoutMs: CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS,
            createStartTimeoutError: () => new AppError(
              'engine_busy',
              CONTEXT_OPERATION_COMPLETION_DRAIN_TIMEOUT_MESSAGE,
            ),
          });
          if (sampling.ignore_eos && (prepared.completion.grammar || prepared.completion.json_schema)) {
            throw new AppError('action_failed', 'Ignoring EOS cannot be combined with a template output grammar.');
          }
          const templateStopResolution: TemplateAdditionalStopWordsResolution = {
            stopWords: this.normalizeAdditionalStopWords(prepared.formatted.additional_stops),
            strictRoleSystemNormalization: resolveStrictRoleSystemNormalization(prepared.formatted),
            templateType: readFormattedChatType(prepared.formatted),
          };
          strictRoleSystemNormalization = templateStopResolution.strictRoleSystemNormalization;
          this.assertCompletionNotInterrupted(interruptGeneration);

          const resolvedStops = this.resolveCompletionStopWords(templateStopResolution);
          this.recordResolvedCompletionStopWords(resolvedStops);

          const completionParams: CompletionParams = {
            ...prepared.completion,
            ...sampling,
            n_predict: predictTokens,
            temperature: params?.temperature ?? 0.7,
            top_p: params?.top_p ?? 0.9,
            top_k: params?.top_k ?? 40,
            min_p: params?.min_p ?? 0.05,
            penalty_repeat: params?.penalty_repeat ?? 1,
            enable_thinking: enableThinking,
            reasoning_format: reasoningFormat,
            stop: Array.from(new Set([...resolvedStops.stopWords, ...(requestGeneration.stop ?? [])])),
            seed: -1,
          };

          if (activeSpeculativeConfig) {
            completionParams.speculative = disableSpeculative || requestMediaInputOccurrenceCount > 0
              ? false
              : {
                  type: 'draft-mtp',
                  n_max: activeSpeculativeConfig.maxDraftTokens,
                };
          }

          if (requestMediaPaths.length > 0 && !completionParams.media_paths) {
            completionParams.media_paths = requestMediaPaths;
          }

          if (typeof params?.seed === 'number' && Number.isFinite(params.seed)) {
            completionParams.seed = Math.round(params.seed);
          }

          // Explicitly clear the thinking budget whenever it is not set for this request so llama.rn never
          // reuses a previously-supplied value across completions. (`llama.rn` treats -1 as unset.)
          if (!enableThinking) {
            completionParams.thinking_budget_tokens = -1;
          } else if (requestGeneration.thinkingBudgetTokens !== undefined) {
            completionParams.thinking_budget_tokens = requestGeneration.thinkingBudgetTokens;
          } else if (typeof params?.thinking_budget_tokens === 'number' && Number.isFinite(params.thinking_budget_tokens)) {
            completionParams.thinking_budget_tokens = Math.max(0, Math.round(params.thinking_budget_tokens));
          } else {
            completionParams.thinking_budget_tokens = -1;
          }

          this.assertContextStillCurrent(context, contextGeneration);
          this.assertExpectedCompletionModel(expectedModelId);
          this.assertCompletionNotInterrupted(interruptGeneration);

          this.lastGenerationDiagnostics = {
            outputMode: output.mode,
            templateSource: requestGeneration.template?.chatTemplate ? 'custom' : 'model',
            formatter: prepared.formatted.type === 'jinja' || prepared.formatted.type === 'llama-chat'
              ? prepared.formatted.type : 'unknown',
            nProbs: sampling.n_probs ?? 0,
            prefill: completionParams.n_predict === 0,
            hasPrefillText: Boolean(requestGeneration.template?.prefillText),
          };
          this.updateState(this.state);
          const executeCompletion = async (request: Parameters<typeof runCompletionOnContext>[0]) => {
            // Keep prefill and probability probes on the exclusive decoder. Neither
            // must inherit sequence zero from a previously queued answer.
            if (request.params.n_predict === 0 || (request.params.n_probs ?? 0) > 0
              || runOwner || toolRequest || hasToolProtocol(requestMessages)
              || requestMediaInputOccurrenceCount > 0 || activeSpeculativeConfig) {
              // Slot zero overwrites the KV sequence without updating the serial
              // decoder's prefix and checkpoints. Invalidate both before reuse.
              this.promptSession.reset();
              if (this.queuedPromptCache) {
                await context.clearCache(true);
                this.assertContextStillCurrent(context, contextGeneration);
                this.assertExpectedCompletionModel(expectedModelId);
                this.assertCompletionNotInterrupted(interruptGeneration);
                this.queuedPromptCache = null;
              }
              return runCompletionOnContext(request);
            }
            await enableParallelContext(context, { n_parallel: 1, n_batch: this.initNBatch ?? 512 });
            // Bound silence, not total answer length: long CPU answers can keep
            // making progress well beyond the initial prompt-processing budget.
            let watchdog = setTimeout(() => this.quarantineQueuedCompletion(context), 120_000);
            try {
              this.assertContextStillCurrent(context, contextGeneration);
              this.assertCompletionNotInterrupted(interruptGeneration);
              const id = `chat-${contextGeneration}-${++this.nextParallelRequestId}`;
              this.queuedPromptCache = { threadId: promptTurn?.threadId };
              const session = this.promptSession.begin(this.activeBackendMode === 'cpu'
                && context.gpu === false && this.activeGpuLayers === 0 && this.initNParallel === 1
                && output.mode === 'text'
                && !requestGeneration.template?.prefillText && !requestGeneration.template?.chatTemplate
                ? promptTurn : undefined);
              const nativeParams = session ? { ...request.params, memory_session: session.key } : request.params;
              const queued = await startParallelCompletion({ ...request, params: nativeParams, context, onToken: data => {
                if (this.context !== context || this.contextGeneration !== contextGeneration) return;
                clearTimeout(watchdog);
                watchdog = setTimeout(() => this.quarantineQueuedCompletion(context), 120_000);
                request.onToken?.(data);
              }, identity: {
                id, ownerId: id, modelId: expectedModelId ?? this.state.activeModelId ?? '',
                fileIdentity: JSON.stringify(this.loadedArtifactIdentity), contextEpoch: contextGeneration,
                profileIdentity: auxiliaryLoadProfileIdentity(this.getEffectiveLoadParameters()), outputMode: output.mode,
              } }).promise;
              // An unload may have started while the native callback was draining.
              // Preserve its terminal result without publishing stale sequence ownership.
              if (!session || this.isUnloading || this.context !== context || this.contextGeneration !== contextGeneration
                || this.completionInterruptGeneration !== interruptGeneration) return queued;
              this.promptSession.finish(session, queued);
              if (this.lastGenerationDiagnostics) {
                const reusedPromptTokens = getReusedPromptTokens(queued);
                if (reusedPromptTokens !== undefined) {
                  this.lastGenerationDiagnostics = { ...this.lastGenerationDiagnostics, reusedPromptTokens };
                }
              }
              return queued;
            } finally {
              clearTimeout(watchdog);
              try { await disableParallelContext(context); }
              catch (cause) {
                throw this.recordOrphanedContextReleaseTerminalError({ reason: 'release_failed', cause,
                  message: 'The native queue could not confirm an idle shutdown. Reload requires recovery.',
                  activeModelId: expectedModelId ?? this.state.activeModelId ?? null });
              }
            }
          };
          return await executeCompletion({
            context,
            params: completionParams,
            onToken: (data) => {
              if (data.token || data.content !== undefined || data.reasoning_content !== undefined) {
                onTokensStreamed();
                onToken?.({
                  token: data.token ?? '',
                  content: data.content,
                  // llama.rn parses content and reasoning_content from accumulated text
                  // on every callback, so make their cumulative semantics explicit.
                  ...(data.content !== undefined
                    ? { contentMode: 'cumulative' as const }
                    : {}),
                  ...(data.reasoning_content !== undefined
                    ? {
                        reasoningContent: data.reasoning_content,
                        reasoningContentMode: 'cumulative' as const,
                      }
                    : {}),
                  accumulatedText: data.accumulated_text,
                });
              }
            },
          });
        };

        const runCompletionWithSpeculativeFallback = async (completionMessages: LlmChatMessage[]) => {
          try {
            return await runCompletion(completionMessages, markTokensStreamed);
          } catch (error) {
            if (
              toolRequest !== undefined
              || !activeSpeculativeConfig
              || requestMediaInputOccurrenceCount > 0
              || hasStreamedTokens
              || isConversationAlternationError(error)
            ) {
              throw error;
            }

            console.warn('[LLMEngine] MTP completion failed before streaming; retrying once without speculative decoding', {
              modelId: this.state.activeModelId,
              mode: activeSpeculativeConfig.mode,
              ...buildSafeErrorLogDetails(error),
            });
            hasStreamedTokens = false;
            didUseSpeculativeCompletionFallback = true;
            return runCompletion(completionMessages, markTokensStreamed, true);
          }
        };

        const finalizeCompletionResult = (result: LlamaCompletionResult): LlamaCompletionResult => {
          const probabilities = result.completion_probabilities;
          const maxProbabilityTokens = 64;
          const probabilityLimit = sampling.n_probs ?? 0;
          result = {
            ...result,
            ...(output.mode !== 'text' ? { structuredOutput: validateStructuredOutputResult(output, {
              content: result.content ?? (result.reasoning_content ? '' : result.text ?? ''),
              interrupted: result.interrupted,
              stoppedLimit: result.stopped_limit,
              truncated: result.truncated,
              contextFull: result.context_full,
            }) } : {}),
            ...(probabilities ? {
              completion_probabilities: probabilityLimit > 0
                ? probabilities.slice(0, maxProbabilityTokens).map((entry) => ({
                    content: entry.content.slice(0, 256),
                    probs: entry.probs.slice(0, probabilityLimit).map((item) => ({
                      tok_id: item.tok_id, tok_str: item.tok_str.slice(0, 256), prob: item.prob,
                    })),
                  })) : [],
              probabilitiesSummary: probabilityLimit > 0 ? {
                requested: probabilityLimit,
                retainedTokens: Math.min(probabilities.length, maxProbabilityTokens),
                totalTokens: probabilities.length,
                truncated: probabilities.length > maxProbabilityTokens,
              } : undefined,
            } : {}),
          };
          const telemetry = buildInferenceCompletionTelemetry({
            result,
            mtpSupported: configuredSpeculativeDecoding !== null,
            mtpRequested: configuredSpeculativeDecoding?.enabled === true,
            mtpAttempted: activeSpeculativeConfig !== null && requestMediaInputOccurrenceCount === 0,
            mtpFallbackUsed: didUseSpeculativeCompletionFallback,
            fallbackReason: didUseSpeculativeCompletionFallback
              ? 'completion_failed'
              : this.speculativeDecodingFallbackReason,
            timeToFirstTokenMs: firstTokenAtMs === null
              ? null
              : Math.max(0, firstTokenAtMs - completionStartedAtMs),
          });

          this.lastCompletionTelemetry = telemetry;
          if (this.lastGenerationDiagnostics) {
            this.lastGenerationDiagnostics = { ...this.lastGenerationDiagnostics,
              probabilities: result.probabilitiesSummary ? {
                retainedTokens: result.probabilitiesSummary.retainedTokens,
                truncated: result.probabilitiesSummary.truncated,
              } : undefined,
              timings: {
                tokensPredicted: telemetry.tokensPredicted, tokensEvaluated: telemetry.tokensEvaluated,
                predictedPerSecond: telemetry.predictedPerSecond, promptPerSecond: telemetry.promptPerSecond,
                timeToFirstTokenMs: telemetry.timeToFirstTokenMs,
              },
            };
          }
          performanceMonitor.mark('llm.mtp.completion', {
            requested: telemetry.mtp.requested,
            attempted: telemetry.mtp.attempted,
            fallbackUsed: telemetry.mtp.fallbackUsed,
            fallbackReason: telemetry.mtp.fallbackReason,
            draftTokens: telemetry.mtp.draftTokens,
            draftTokensAccepted: telemetry.mtp.draftTokensAccepted,
            acceptanceRate: telemetry.mtp.acceptanceRate,
            tokensPredicted: telemetry.tokensPredicted,
            tokensEvaluated: telemetry.tokensEvaluated,
            predictedPerSecond: telemetry.predictedPerSecond,
            promptPerSecond: telemetry.promptPerSecond,
            timeToFirstTokenMs: telemetry.timeToFirstTokenMs,
          });
          this.updateState(this.state);

          return result;
        };

        try {
          hasStreamedTokens = false;
          resolveCompletion(finalizeCompletionResult(
            await runCompletionWithSpeculativeFallback(requestMessages),
          ));
        } catch (error) {
          if (isConversationAlternationError(error) && !toolRequest && !hasToolProtocol(requestMessages)) {
            if (hasStreamedTokens && onToken) {
              console.warn(
                '[LLMEngine] Conversation alternation error after streaming started; skipping retry to avoid duplicate output',
              );
              throw error;
            }

            console.warn('[LLMEngine] Retrying completion after normalizing chat roles for strict templates');
            const normalizedMessages = normalizeMessagesForStrictRoleAlternation(requestMessages, {
              systemNormalization: strictRoleSystemNormalization,
            });
            hasStreamedTokens = false;
            resolveCompletion(finalizeCompletionResult(
              await runCompletionWithSpeculativeFallback(normalizedMessages),
            ));
            return;
          }

          throw error;
        }
      } catch (error) {
        if (requestMediaInputOccurrenceCount > 0) {
          this.recordRecentMultimodalDiagnostics({
            messages: requestMessages,
            mediaPaths: requestMediaPaths,
            mediaPathOccurrenceCount: requestMediaInputOccurrenceCount,
            readiness: effectiveMultimodalReadiness,
            failureReason: getErrorMessageText(error),
          });
        }
        rejectCompletion(error);
      } finally {
        releaseCompletionReservation();
        this.completionRunner.clearIfActive(completionTask);
        if (this.pendingMultimodalReadinessRefresh) {
          this.schedulePendingMultimodalReadinessRefresh();
        }
      }
    })();
    this.completionRunner.attachDriver(completionTask, completionDriver);

    return completionTask;
  }

  /** Evaluate the actual chat prompt without creating an assistant history item. */
  public async prefillPrompt(options: Omit<LlmChatCompletionOptions, 'onToken'>): Promise<LlamaCompletionResult> {
    return this.chatCompletion({ ...options, params: { ...options.params, n_predict: 0 } });
  }

  /** Active load settings commit only after this receipt; persistence belongs to the controller. */
  public async applyLoadProfileTransaction(
    modelId: string,
    options: LoadModelOptions,
    isCurrent: () => boolean,
  ): Promise<ModelLoadParameters> {
    this.assertContextRecoveryNotRequired();
    if (this.auxiliaryOperation || this.autotuneReserved || this.exclusiveOperationCount > 0
      || this.hasActiveCompletion() || this.hasActiveContextOperation() || this.isUnloading || this.initPromise) {
      throw new AppError('engine_busy', 'The engine is busy. Retry after the current operation finishes.');
    }
    this.assertExpectedCompletionModel(modelId);
    this.getReadyContextOrThrow();
    const previous = this.getEffectiveLoadParameters();
    const model = registry.getModel(modelId);
    if (!previous || !model) throw new AppError('engine_not_ready', 'The applied model profile is unavailable.');
    const identity = getCompanionBindingIdentity(model);
    const owner: { modelId: string; cancelled: boolean; isCurrent?: () => boolean } = { modelId, cancelled: false };
    const selectionCurrent = () => {
      try {
        const current = registry.getModel(modelId);
        return !owner.cancelled && isCurrent() && current !== undefined
          && getCompanionBindingIdentity(current) === identity;
      } catch { return false; }
    };
    const staleError = () => new AppError('engine_busy', 'The load settings change was cancelled because the model selection changed.');
    owner.isCurrent = selectionCurrent;
    this.auxiliaryOperation = owner;
    this.cancelScheduledContextRecovery();
    this.updateState(this.state);
    try {
      return await this.runExclusiveOperation(async () => {
        if (!selectionCurrent()) throw staleError();
        try {
          await this.loadWithProjectorResolutionOperationCache(modelId, {
            ...options, forceReload: true, loadParamsMode: 'replace',
            loadParamsOverride: options.loadParamsMode === 'replace'
              ? options.loadParamsOverride : { ...previous, ...options.loadParamsOverride },
          }, new Map(), { lifecycleOwned: true });
        } catch (loadError) {
          if (this.orphanedContextReleaseError || this.orphanedContextReleasePromise) {
            throw new AppError('engine_recovery_required', 'Native resources are still in use. Wait for recovery before changing the load profile.');
          }
          if (!selectionCurrent()) {
            if (this.context) await this.unloadInternal();
            throw staleError();
          }
          try {
            await this.loadWithProjectorResolutionOperationCache(modelId, {
              forceReload: true, loadParamsOverride: previous, loadParamsMode: 'replace', preferLastWorkingProfile: false,
            }, new Map(), { lifecycleOwned: true });
          } catch {
            this.updateState({ ...this.state, status: EngineStatus.ERROR,
              lastError: 'The previous load profile could not be restored. Reload the model.' });
            throw new AppError('engine_recovery_required', 'The previous load profile could not be restored. Reload the model.');
          }
          if (!selectionCurrent()) {
            if (this.context) await this.unloadInternal();
            throw staleError();
          }
          if (loadError instanceof AppError && (
            loadError.code === 'model_load_blocked' || loadError.code === 'model_memory_warning'
            || loadError.code === 'model_memory_insufficient'
          )) throw loadError;
          throw new AppError('model_load_failed', 'The new load profile failed. The previous effective profile was restored.');
        }
        if (!selectionCurrent()) {
          if (this.context) await this.unloadInternal();
          throw staleError();
        }
        const confirmed = this.getEffectiveLoadParameters();
        if (!confirmed || this.state.status !== EngineStatus.READY || this.state.activeModelId !== modelId) {
          throw new AppError('engine_recovery_required', 'The native load profile was not confirmed. Reload the model.');
        }
        return confirmed;
      });
    } finally {
      if (this.auxiliaryOperation === owner) this.auxiliaryOperation = null;
      this.updateState(this.state);
    }
  }

  /** Apply only verified artifact references while holding the sole native owner. */
  public async applyLoraConfiguration(
    modelId: string,
    selection: readonly LoraProfileAdapter[],
    options: { signal?: AbortSignal; isCurrent?: () => boolean } = {},
  ): Promise<LoraProfileAdapter[]> {
    this.assertContextRecoveryNotRequired();
    if (this.auxiliaryOperation || this.autotuneReserved || this.exclusiveOperationCount > 0
      || this.hasActiveCompletion() || this.hasActiveContextOperation() || this.isUnloading || this.initPromise) {
      throw new AppError('engine_busy', 'The engine is busy. Retry after the current operation finishes.');
    }
    this.assertExpectedCompletionModel(modelId);
    const { context, generation: contextGeneration } = this.getReadyContextOrThrow();
    const model = registry.getModel(modelId);
    const previousProfile = this.getEffectiveLoadParameters();
    if (!model || !previousProfile) throw new AppError('engine_not_ready', 'The applied model profile is unavailable.');
    const baseIdentity = getCompanionBindingIdentity(model);
    const owner: { modelId: string; cancelled: boolean; isCurrent?: () => boolean } = { modelId, cancelled: false };
    this.auxiliaryOperation = owner;
    this.cancelScheduledContextRecovery();
    const isCurrent = () => {
      try {
        const currentModel = registry.getModel(modelId);
        return !owner.cancelled && !options.signal?.aborted && (options.isCurrent?.() ?? true)
          && currentModel !== undefined && getCompanionBindingIdentity(currentModel) === baseIdentity;
      } catch { return false; }
    };
    owner.isCurrent = isCurrent;
    const assertCurrent = () => {
      if (!isCurrent()) throw new AppError('engine_busy', 'The adapter change was cancelled because the model selection changed.');
    };
    this.updateState(this.state);
    try {
      return await this.runExclusiveOperation(async () => {
        assertCurrent();
        this.assertContextStillCurrent(context, contextGeneration);
        const resolved = await resolveLoraProfileForLoad(model, selection);
        assertCurrent();
        this.assertContextStillCurrent(context, contextGeneration);
        if (resolved.sizeBytes > 0) {
          const snapshot = await getFreshMemorySnapshot(0).catch(() => null);
          const available = snapshot ? resolveConservativeAvailableMemoryBudget(snapshot, { strictFreeCap: true }) : null;
          const reserve = 2 * resolved.sizeBytes + 64 * 1024 * 1024;
          if (available === null || available < reserve || snapshot?.lowMemory || snapshot?.pressureLevel === 'critical') {
            throw new AppError('model_memory_insufficient', 'There is not enough verified free memory to apply these adapters safely.');
          }
          assertCurrent();
        }
        if (typeof context.applyLoraAdapters !== 'function' || typeof context.removeLoraAdapters !== 'function'
          || typeof context.getLoadedLoraAdapters !== 'function' || typeof context.clearCache !== 'function') {
          throw new AppError('model_incompatible', 'This native runtime does not expose adapter management.');
        }
        for (const adapter of [...this.activeLoraAdapters, ...resolved.adapters]) this.uncertainLoraPaths.add(adapter.path);
        this.updateState({ ...this.state, status: EngineStatus.INITIALIZING, lastError: undefined });
        let nativeError: unknown;
        // No cancellation race can release this owner before the raw native task
        // settles. apply may have removed/loaded only part of the previous set.
        const nativeOperation = (async () => {
          if (resolved.adapters.length === 0) await context.removeLoraAdapters();
          else await context.applyLoraAdapters(resolved.adapters.map(adapter => ({ ...adapter })));
          const loaded = await context.getLoadedLoraAdapters();
          if (!Array.isArray(loaded) || loaded.length !== resolved.adapters.length
            || !loaded.every((adapter, index) => {
              const expected = resolved.adapters[index];
              return typeof adapter.path === 'string' && fileUriToNativePath(adapter.path) === fileUriToNativePath(expected.path)
                && typeof (adapter.scaled ?? 1) === 'number'
                && Math.fround(adapter.scaled ?? 1) === Math.fround(expected.scaled);
            })) throw new Error('Adapter readback did not match the requested set.');
          this.promptSession.reset();
          await context.clearCache(true);
        })().catch((error: unknown) => { nativeError = error; });
        const outcome = await this.waitForUnloadPromise(nativeOperation, 30_000);
        if (outcome === 'timed_out') {
          const error = new AppError('engine_recovery_required', 'Adapter changes are still using native resources. Wait for recovery before retrying.');
          this.detachCurrentContextAfterTimedOutOperation(modelId, error, { drainPromise: nativeOperation });
          throw error;
        }
        if (nativeError || !isCurrent()) {
          // On cancellation never restore a now-obsolete chat/variant. On partial
          // failure rebuild the previously confirmed context instead of assuming
          // native apply/remove was atomic.
          try {
            await this.unloadInternal();
            if (isCurrent()) {
              await this.loadWithProjectorResolutionOperationCache(modelId, {
                forceReload: true, loadParamsOverride: previousProfile, loadParamsMode: 'replace', preferLastWorkingProfile: false,
              }, new Map(), { lifecycleOwned: true });
              if (!isCurrent() && this.context) await this.unloadInternal();
            }
          } catch {
            this.updateState({ ...this.state, status: EngineStatus.ERROR,
              lastError: 'The previous adapter configuration could not be restored. Reload the model.' });
            throw new AppError('engine_recovery_required', 'The previous adapter configuration could not be restored. Reload the model.');
          }
          if (!isCurrent()) throw new AppError('engine_busy', 'The adapter change was cancelled.');
          throw new AppError('model_load_failed', 'The adapter change failed. The previous model configuration was restored.');
        }
        this.activeLoraAdapters = resolved.adapters.map(adapter => ({ ...adapter }));
        this.uncertainLoraPaths.clear();
        const loraAdapters = resolved.profile.map(adapter => ({ ...adapter }));
        this.requestedLoadParameters = { ...(this.requestedLoadParameters ?? previousProfile), loraAdapters };
        this.effectiveLoadParameters = { ...previousProfile, loraAdapters };
        if (this.activeMemoryEstimate?.modelId === modelId) {
          this.activeMemoryEstimate.loraBytes = resolved.sizeBytes;
        }
        // Old observations do not prove the allocation or behavior of this set.
        this.activeCalibrationSession = null;
        this.speculativeMemorySession = null;
        this.lastCompletionTelemetry = null;
        this.lastGenerationDiagnostics = null;
        this.setContext(context);
        this.updateState({ ...this.state, status: EngineStatus.READY, lastError: undefined });
        return loraAdapters.map(adapter => ({ ...adapter }));
      });
    } finally {
      if (this.auxiliaryOperation === owner) this.auxiliaryOperation = null;
      this.updateState(this.state);
    }
  }

  /** Advanced private diagnostics, serialized with all other context operations. */
  public async inspectTokens(text: string, expectedModelId?: string): Promise<{
    tokenCount: number; tokens: number[]; detokenized: string; truncated: boolean;
  }> {
    this.assertLocalToolRunOwner();
    if (text.length > 16_384) throw new AppError('action_failed', 'Token inspection is limited to 16384 characters.');
    this.assertContextRecoveryNotRequired();
    this.assertExpectedCompletionModel(expectedModelId);
    if (this.activeCompletionPromise || this.auxiliaryOperation || this.isUnloading) {
      throw new AppError('engine_busy', 'Wait for the current model operation to finish.');
    }
    return this.trackContextOperation(async (cancellation) => {
      cancellation.throwIfCancelled();
      if (this.auxiliaryOperation || this.activeCompletionPromise || this.isUnloading) {
        throw new AppError('engine_busy', 'Wait for the current model operation to finish.');
      }
      this.assertExpectedCompletionModel(expectedModelId);
      const { context, generation: contextGeneration } = this.getReadyContextOrThrow();
      this.assertLocalToolRunOwner();
      const result = await tokenizeFormattedPrompt({ context, prompt: text });
      cancellation.throwIfCancelled();
      this.assertContextStillCurrent(context, contextGeneration);
      const tokens = result.tokens.slice(0, 4096);
      const detokenized = await context.detokenize(tokens);
      cancellation.throwIfCancelled();
      this.assertContextStillCurrent(context, contextGeneration);
      return { tokenCount: result.tokens.length, tokens, detokenized, truncated: tokens.length < result.tokens.length };
    }, { priority: 'prompt_preparation' });
  }

  private async probeThinkingCapability(
    context: LlamaContext,
    cancellation: ContextOperationCancellationToken,
  ): Promise<ModelThinkingCapabilitySnapshot | null> {
    const sampleMessages: LlmChatMessage[] = [{ role: 'user', content: 'ping' }];
    const shouldAbort = () => cancellation.isCancelled()
      || this.isUnloading
      || this.context !== context
      || this.activeCompletionPromise !== null;

    const safeFormat = async ({
      enableThinking,
      reasoningFormat,
    }: {
      enableThinking: boolean;
      reasoningFormat: 'none' | 'auto';
    }): Promise<LlamaFormattedChatResult | null> => {
      if (shouldAbort()) {
        return null;
      }

      try {
        cancellation.throwIfCancelled();
        const formatted = await getFormattedChatFromContext({
          context,
          messages: sampleMessages,
          options: {
            jinja: true,
            enable_thinking: enableThinking,
            reasoning_format: reasoningFormat,
            add_generation_prompt: true,
          },
        });

        cancellation.throwIfCancelled();
        if (shouldAbort()) {
          return null;
        }

        return formatted;
      } catch (error) {
        if (!shouldAbort() && process.env.NODE_ENV !== 'test') {
          console.warn('[LLMEngine] Failed to probe chat template thinking capability', buildSafeErrorLogDetails(error));
        }
        return null;
      }
    };

    const formattedOn = await safeFormat({ enableThinking: true, reasoningFormat: 'auto' });
    const formattedOff = await safeFormat({ enableThinking: false, reasoningFormat: 'none' });

    if (!formattedOn && !formattedOff) {
      return null;
    }

    const isJinjaResult = (value: LlamaFormattedChatResult | null): value is LlamaFormattedChatResult => {
      return value !== null && (
        value.type === 'jinja'
        || typeof value.thinking_start_tag === 'string'
        || typeof value.thinking_end_tag === 'string'
        || typeof value.thinking_forced_open === 'boolean'
      );
    };

    const detectThinkingTagsFromPrompt = (prompt: string) => {
      const candidates = [
        { start: '<think>', end: '</think>' },
        { start: '[THINK]', end: '[/THINK]' },
        { start: '<|start_thinking|>', end: '<|end_thinking|>' },
        { start: '<|channel>thought', end: '<channel|>' },
        { start: '<|channel|>thought', end: '<|end|>' },
      ] as const;

      for (const candidate of candidates) {
        if (prompt.includes(candidate.start)) {
          return candidate;
        }
      }

      return null;
    };

    const readPrompt = (value: LlamaFormattedChatResult | null): string | null => {
      return value ? value.prompt : null;
    };

    const promptOn = readPrompt(formattedOn);
    const promptOff = readPrompt(formattedOff);

    if (promptOn && promptOff) {
      const jinjaOn = isJinjaResult(formattedOn) ? formattedOn : null;
      const jinjaOff = isJinjaResult(formattedOff) ? formattedOff : null;

      if (jinjaOn && jinjaOff) {
        let thinkingStartTag = typeof jinjaOn?.thinking_start_tag === 'string' && jinjaOn.thinking_start_tag.trim().length > 0
          ? jinjaOn.thinking_start_tag
          : undefined;
        let thinkingEndTag = typeof jinjaOn?.thinking_end_tag === 'string' && jinjaOn.thinking_end_tag.trim().length > 0
          ? jinjaOn.thinking_end_tag
          : undefined;

        if (!thinkingStartTag && !thinkingEndTag) {
          const tagsFromPrompt = detectThinkingTagsFromPrompt(promptOn) ?? detectThinkingTagsFromPrompt(promptOff);
          if (tagsFromPrompt) {
            thinkingStartTag = tagsFromPrompt.start;
            thinkingEndTag = tagsFromPrompt.end;
          }
        }

        const supportsThinking = Boolean(thinkingStartTag) || Boolean(thinkingEndTag);
        if (!supportsThinking) {
          return null;
        }

        const canDisableThinking = typeof jinjaOff?.thinking_forced_open === 'boolean'
          ? !jinjaOff.thinking_forced_open
          : detectThinkingTagsFromPrompt(promptOff) === null;

        return {
          detectedAt: Date.now(),
          supportsThinking,
          canDisableThinking,
          ...(thinkingStartTag ? { thinkingStartTag } : {}),
          ...(thinkingEndTag ? { thinkingEndTag } : {}),
        };
      }

      const thinkingTagOn = detectThinkingTagsFromPrompt(promptOn);
      const thinkingTagOff = detectThinkingTagsFromPrompt(promptOff);

      if (thinkingTagOn || thinkingTagOff) {
        const resolvedThinkingTag = thinkingTagOn ?? thinkingTagOff!;

        return {
          detectedAt: Date.now(),
          supportsThinking: true,
          // For non-jinja formatting, infer whether thinking can be disabled by comparing the prompts.
          canDisableThinking: thinkingTagOff === null,
          thinkingStartTag: resolvedThinkingTag.start,
          thinkingEndTag: resolvedThinkingTag.end,
        };
      }
    }

    return null;
  }

  private getCurrentRuntimeIdentityForProbeMarker(): string {
    try {
      return buildNativeRuntimeIdentity(getLlamaBuildInfo());
    } catch {
      return 'unknown';
    }
  }

  private buildThinkingCapabilityProbeBlockedMarker(): ModelThinkingProbeBlockedMarker {
    const identity = this.loadedArtifactIdentity;
    const artifactPath = identity?.resolvedPath ?? identity?.localPath;
    const artifactModifiedAt = identity?.modificationTime ?? identity?.fallbackDownloadMarker;
    return {
      status: 'blocked',
      failedAt: Date.now(),
      appVersion: APP_VERSION,
      runtimeVersion: this.getCurrentRuntimeIdentityForProbeMarker(),
      ...(artifactPath ? { artifactPath } : null),
      ...(identity?.sizeBytes != null ? { artifactSizeBytes: identity.sizeBytes } : null),
      ...(artifactModifiedAt != null ? { artifactModifiedAt } : null),
    };
  }

  private captureThinkingCapabilityProbeBlockedMarker(
    modelId: string,
  ): ModelThinkingProbeBlockedMarker | null {
    try {
      const marker = registry.getModel(modelId)?.thinkingProbeBlocked;
      if (marker?.status === 'blocked') {
        return { ...marker };
      }
    } catch {
      // Fall back to the current-process identity below. The private registry
      // may be temporarily unavailable, but an in-memory fail-closed block is
      // still valid transaction state.
    }
    const inMemoryMarker = this.thinkingCapabilityProbeBlocksByModelId.get(modelId);
    return inMemoryMarker ? { ...inMemoryMarker } : null;
  }

  private persistThinkingCapabilityProbeBlockedMarker(
    modelId: string,
    marker: ModelThinkingProbeBlockedMarker = this.buildThinkingCapabilityProbeBlockedMarker(),
  ): void {
    try {
      const model = registry.getModel(modelId);
      if (!model) {
        return;
      }
      const persistedMarker = { ...marker };
      if (typeof model.sha256 === 'string' && model.sha256.trim().length > 0) {
        persistedMarker.artifactSha256 = model.sha256.trim().toLowerCase();
      }
      this.thinkingCapabilityProbeBlocksByModelId.set(modelId, persistedMarker);
      registry.updateModel({ ...model, thinkingProbeBlocked: persistedMarker });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.warn(
          '[LLMEngine] Failed to persist thinking capability probe block marker',
          buildSafeErrorLogDetails(error),
        );
      }
    }
  }

  private restoreThinkingCapabilityProbeBlockedMarkerIfMissing(
    modelId: string,
    marker: ModelThinkingProbeBlockedMarker,
  ): void {
    const restoredMarker = { ...marker };
    // Restore the current-process fail-closed identity before touching the
    // registry. A transient private-storage failure must not reopen the probe
    // in memory after an unsuccessful explicit retry.
    this.thinkingCapabilityProbeBlocksByModelId.set(modelId, restoredMarker);
    try {
      const model = registry.getModel(modelId);
      if (!model) {
        return;
      }
      if (model.thinkingProbeBlocked?.status === 'blocked') {
        this.thinkingCapabilityProbeBlocksByModelId.set(modelId, {
          ...model.thinkingProbeBlocked,
        });
        return;
      }
      registry.updateModel({ ...model, thinkingProbeBlocked: restoredMarker });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.warn(
          '[LLMEngine] Failed to restore thinking capability probe block marker',
          buildSafeErrorLogDetails(error),
        );
      }
    }
  }

  private clearThinkingCapabilityProbeBlockedMarker(model: ModelMetadata): void {
    if (!model.thinkingProbeBlocked) {
      return;
    }
    try {
      registry.updateModel({ ...model, thinkingProbeBlocked: undefined });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.warn(
          '[LLMEngine] Failed to clear thinking capability probe block marker',
          buildSafeErrorLogDetails(error),
        );
      }
    }
  }

  private thinkingProbeMarkerMatchesCurrentEnvironment(
    marker: ModelThinkingProbeBlockedMarker,
    model: ModelMetadata | null,
  ): boolean {
    if (marker.appVersion !== undefined && marker.appVersion !== APP_VERSION) {
      return false;
    }
    if (
      marker.runtimeVersion !== undefined
      && marker.runtimeVersion !== this.getCurrentRuntimeIdentityForProbeMarker()
    ) {
      return false;
    }
    let hasComparedArtifactSignal = false;
    if (marker.artifactSha256 !== undefined) {
      const currentSha256 = typeof model?.sha256 === 'string' ? model.sha256.trim().toLowerCase() : '';
      if (currentSha256.length === 0 || currentSha256 !== marker.artifactSha256.trim().toLowerCase()) {
        return false;
      }
      hasComparedArtifactSignal = true;
    }

    const identity = this.loadedArtifactIdentity;
    if (marker.artifactPath !== undefined) {
      const currentPath = identity?.resolvedPath ?? identity?.localPath ?? model?.localPath ?? null;
      if (currentPath === null || marker.artifactPath !== currentPath) {
        return false;
      }
      hasComparedArtifactSignal = true;
    }
    if (marker.artifactSizeBytes !== undefined) {
      const currentSize = identity?.sizeBytes ?? model?.size ?? null;
      if (currentSize === null || marker.artifactSizeBytes !== currentSize) {
        return false;
      }
      hasComparedArtifactSignal = true;
    }
    if (marker.artifactModifiedAt !== undefined) {
      const currentModified = identity?.modificationTime ?? identity?.fallbackDownloadMarker ?? null;
      if (currentModified === null || marker.artifactModifiedAt !== currentModified) {
        return false;
      }
      hasComparedArtifactSignal = true;
    }
    return hasComparedArtifactSignal;
  }

  private shouldSkipThinkingCapabilityProbe(
    model: ModelMetadata | null | undefined,
    modelId: string,
  ): boolean {
    const persistedMarker = model?.thinkingProbeBlocked;
    const inMemoryMarker = this.thinkingCapabilityProbeBlocksByModelId.get(modelId);

    if (inMemoryMarker) {
      if (this.thinkingProbeMarkerMatchesCurrentEnvironment(inMemoryMarker, model ?? null)) {
        return true;
      }
      this.thinkingCapabilityProbeBlocksByModelId.delete(modelId);
    }

    if (
      persistedMarker?.status === 'blocked'
      && this.thinkingProbeMarkerMatchesCurrentEnvironment(persistedMarker, model ?? null)
    ) {
      this.thinkingCapabilityProbeBlocksByModelId.set(modelId, { ...persistedMarker });
      return true;
    }

    if (persistedMarker?.status !== 'blocked') {
      return false;
    }

    // The GGUF artifact, native runtime, or app version changed since the
    // block was recorded, so the old fail-closed marker no longer applies.
    if (model) {
      this.clearThinkingCapabilityProbeBlockedMarker(model);
    }
    return false;
  }

  private resetThinkingCapabilityProbeBlock(modelId: string): void {
    this.thinkingCapabilityProbeBlocksByModelId.delete(modelId);
    const model = registry.getModel(modelId);
    if (model) {
      this.clearThinkingCapabilityProbeBlockedMarker(model);
    }
  }

  private launchThinkingCapabilityProbe(modelId: string): void {
    const probeModel = registry.getModel(modelId);
    if (!probeModel || this.shouldSkipThinkingCapabilityProbe(probeModel, modelId)) {
      return;
    }

    const contextAtProbeStart = this.context;
    const generationAtProbeStart = this.contextGeneration;

    if (!contextAtProbeStart) {
      return;
    }

    const isProbeStillCurrent = () => (
      this.context === contextAtProbeStart
      && this.contextGeneration === generationAtProbeStart
      && !this.isUnloading
      && this.state.status === EngineStatus.READY
      && this.state.activeModelId === modelId
    );

    void this.trackContextOperation(async (cancellation) => {
      if (cancellation.isCancelled() || !isProbeStillCurrent()) {
        return;
      }

      const thinkingCapability = await this.probeThinkingCapability(contextAtProbeStart, cancellation);
      cancellation.throwIfCancelled();

      if (thinkingCapability && isProbeStillCurrent()) {
        const model = registry.getModel(modelId);
        if (model && isProbeStillCurrent() && isSameModelFile(model, probeModel)
          && model.downloadedAt === probeModel.downloadedAt
          && !areThinkingCapabilitySnapshotsEqual(model.thinkingCapability, thinkingCapability)) {
          registry.updateModel({
            ...model,
            thinkingCapability: bindThinkingCapability(model, thinkingCapability),
          });
        }
      }
    }, {
      chatBlocking: false,
      priority: 'passive_readiness',
      runtimeTimeoutMs: THINKING_CAPABILITY_PROBE_RUNTIME_TIMEOUT_MS,
      createRuntimeTimeoutError: () => new AppError(
        'engine_recovery_required',
        THINKING_CAPABILITY_PROBE_TIMEOUT_MESSAGE,
      ),
      onRuntimeTimeout: () => {
        this.handleThinkingCapabilityProbeTimeout({
          modelId,
          context: contextAtProbeStart,
          generation: generationAtProbeStart,
        });
      },
    }).catch((error) => {
      if (this.isContextOperationStopError(error) || this.isUnloading) {
        return;
      }

      if (isProbeStillCurrent()) {
        console.warn('[LLMEngine] Failed to persist chat template thinking capability', buildSafeErrorLogDetails(error));
      }
    });
  }

  public async countPromptTokens({
    messages,
    params,
    generation,
    toolRequest,
    runOwner,
    multimodalReadiness,
    expectedModelId,
    chatBlocking = true,
    allowMediaFallback = false,
  }: {
    messages: LlmChatMessage[];
    generation?: AdvancedGenerationParameters;
    toolRequest?: LocalToolRequest;
    runOwner?: symbol;
    params?: {
      enable_thinking?: boolean;
      reasoning_format?: 'none' | 'auto' | 'deepseek';
      add_generation_prompt?: boolean;
    };
    multimodalReadiness?: MultimodalReadinessState;
    expectedModelId?: string | null;
    chatBlocking?: boolean;
    allowMediaFallback?: boolean;
  }): Promise<number> {
    this.assertLocalToolRunOwner(runOwner);
    if (this.auxiliaryOperation) {
      throw new AppError('engine_busy', 'An auxiliary model check is using the engine. Please retry.');
    }
    const requestGeneration = freezeGenerationParameters(generation);
    // Validate constraints before any native formatting/tokenization.
    prepareStructuredOutput(requestGeneration.output);
    if (this.isUnloading) {
      throw new AppError('engine_unloading', 'The model engine is unloading. Please wait a moment.');
    }

    this.assertContextRecoveryNotRequired();
    const generationOwnedCancelGenerationAtRequest = this.contextOperationGenerationOwnedCancelGeneration;
    const chatBlockingCancelGenerationAtRequest = this.contextOperationChatBlockingCancelGeneration;
    const initializationAtRequest = this.state.status === EngineStatus.INITIALIZING
      ? this.initPromise
      : null;
    if (initializationAtRequest) {
      this.assertExpectedCompletionModel(expectedModelId ?? undefined, {
        allowMatchingInitialization: true,
      });
      // Projector setup already owns the serialized native context. Await the
      // load barrier before admitting prompt preparation so its short queue
      // start deadline cannot expire behind healthy lifecycle work. Keep this
      // pre-admission wait on the same cancellation boundary as the operation
      // it will become so Stop can evict a stale exact-token promise promptly.
      await this.contextOperationRunner.raceAgainstCancellation(
        initializationAtRequest,
        () => new AppError('engine_busy', CONTEXT_OPERATION_STOP_MESSAGE),
        { chatBlocking, generationOwned: true },
      );
      if (this.isUnloading) {
        throw new AppError('engine_unloading', 'The model engine is unloading. Please wait a moment.');
      }
      this.assertContextRecoveryNotRequired();
      if (
        this.contextOperationGenerationOwnedCancelGeneration
        !== generationOwnedCancelGenerationAtRequest
        || (
          chatBlocking
          && this.contextOperationChatBlockingCancelGeneration
            !== chatBlockingCancelGenerationAtRequest
        )
      ) {
        throw new AppError('engine_busy', CONTEXT_OPERATION_STOP_MESSAGE);
      }
    }
    this.assertExpectedCompletionModel(expectedModelId ?? undefined);
    if (this.activeCompletionPromise) {
      throw new AppError('engine_busy', 'A response is already being generated.');
    }

    const mediaAwareMessages = messages.map(withResolvedMediaPaths);
    const mediaPaths = getMessagesMediaPaths(mediaAwareMessages);
    const mediaPathOccurrenceCount = countMessageMediaPathOccurrences(mediaAwareMessages);
    const audioInputOccurrenceCount = countMessageAudioInputOccurrencesInMessages(mediaAwareMessages);
    const mediaInputOccurrenceCount = mediaPathOccurrenceCount + audioInputOccurrenceCount;
    const effectiveMultimodalReadiness = this.resolveLatestMultimodalReadinessForRequest(
      multimodalReadiness,
      expectedModelId,
    );
    const shouldUseMediaPaths = (() => {
      if (mediaInputOccurrenceCount === 0) {
        return false;
      }

      try {
        assertMultimodalReadyForMediaPaths(
          mediaPaths,
          effectiveMultimodalReadiness,
          mediaPathOccurrenceCount,
          expectedModelId,
        );
        assertMultimodalReadyForAudioInputs(
          audioInputOccurrenceCount,
          effectiveMultimodalReadiness,
          expectedModelId,
        );
        return true;
      } catch (error) {
        if (!allowMediaFallback || toAppError(error).code === 'chat_attachment_limit_exceeded') {
          throw error;
        }

        return false;
      }
    })();
    const requestMessages = shouldUseMediaPaths
      ? mediaAwareMessages
      : mediaAwareMessages.map(withoutMediaPaths);

    let contextAtTokenCount: LlamaContext | null = null;
    let generationAtTokenCount: number | null = null;
    let modelIdAtTokenCount: string | null = null;

    return this.trackContextOperation(async (cancellation) => {
      cancellation.throwIfCancelled();
      this.assertLocalToolRunOwner(runOwner);

      if (this.activeCompletionPromise || this.auxiliaryOperation) {
        throw new AppError('engine_busy', 'A response is already being generated.');
      }

      this.assertExpectedCompletionModel(expectedModelId ?? undefined);
      const { context, generation: contextGeneration } = this.getReadyContextOrThrow();
      contextAtTokenCount = context;
      generationAtTokenCount = contextGeneration;
      modelIdAtTokenCount = this.state.activeModelId ?? null;

      let strictRoleSystemNormalization: StrictRoleSystemNormalization = 'plain';
      const countTokens = async (promptMessages: LlmChatMessage[]) => {
        this.assertContextStillCurrent(context, contextGeneration);
        await assertMediaDecoderAdmission(
          promptMessages, shouldUseMediaPaths ? mediaPaths : [], mediaPathOccurrenceCount, () => {
            cancellation.throwIfCancelled();
            this.assertContextStillCurrent(context, contextGeneration);
          },
        );
        let formatted: LlamaFormattedChatResult;
        try {
          const prepared = await this.preparedRequestCache.prepare({
            context,
            epoch: contextGeneration,
            messages: promptMessages,
            generation: requestGeneration,
            enableThinking: params?.enable_thinking ?? false,
            reasoningFormat: requestGeneration.reasoningFormat ?? params?.reasoning_format ?? 'none',
            addGenerationPrompt: params?.add_generation_prompt,
            toolRequest,
          });
          formatted = { ...prepared.formatted, prompt: prepared.completion.prompt ?? '' };
        } catch (error) {
          this.assertContextStillCurrent(context, contextGeneration);
          throw error;
        }

        cancellation.throwIfCancelled();
        strictRoleSystemNormalization = resolveStrictRoleSystemNormalization(formatted);
        this.assertContextStillCurrent(context, contextGeneration);
        let tokenized: Awaited<ReturnType<LlamaContext['tokenize']>>;
        try {
          tokenized = await tokenizeFormattedPrompt({
            context,
            prompt: formatted.prompt,
            mediaPaths: shouldUseMediaPaths
              ? formatted.media_paths && formatted.media_paths.length > 0
                ? formatted.media_paths
                : getMessagesMediaPaths(promptMessages)
              : undefined,
          });
        } catch (error) {
          this.assertContextStillCurrent(context, contextGeneration);
          throw error;
        }

        this.assertContextStillCurrent(context, contextGeneration);
        return getCompletionPromptTokenCount(context, tokenized);
      };

      try {
        return await countTokens(requestMessages);
      } catch (error) {
        if (isConversationAlternationError(error) && !toolRequest && !hasToolProtocol(requestMessages)) {
          console.warn('[LLMEngine] Retrying prompt token count after normalizing chat roles for strict templates');
          const normalizedMessages = normalizeMessagesForStrictRoleAlternation(requestMessages, {
            systemNormalization: strictRoleSystemNormalization,
          });
          return await countTokens(normalizedMessages);
        }

        throw error;
      }
    }, {
      chatBlocking,
      priority: chatBlocking === false ? 'background_probe' : 'prompt_preparation',
      ...(chatBlocking === false
        ? {
            runtimeTimeoutMs: this.resolveBackgroundTokenCountHardTimeoutMs(requestMessages),
            createRuntimeTimeoutError: () => new AppError(
              'engine_recovery_required',
              BACKGROUND_CONTEXT_OPERATION_TIMEOUT_MESSAGE,
            ),
            // The soft watchdog only discards the background result so a slow
            // but healthy count cannot keep its caller waiting; the raw native
            // owner keeps running and only the size-scaled hard watchdog above
            // may treat it as hung and detach the context.
            softRuntimeTimeoutMs: BACKGROUND_TOKEN_COUNT_SOFT_TIMEOUT_MS,
            createSoftRuntimeTimeoutError: () => new AppError(
              'engine_busy',
              BACKGROUND_CONTEXT_OPERATION_SOFT_TIMEOUT_MESSAGE,
            ),
            onRuntimeTimeout: (error: unknown) => {
              const timedOutContext = contextAtTokenCount;
              const timedOutGeneration = generationAtTokenCount;
              const timedOutModelId = modelIdAtTokenCount;
              if (timedOutContext === null || timedOutGeneration === null || timedOutModelId === null) {
                return;
              }

              this.handleTimedOutContextOperation({
                modelId: timedOutModelId,
                context: timedOutContext,
                generation: timedOutGeneration,
                timeoutError: toAppError(error),
                lifecycleEvent: 'context_operation_runtime_timeout',
                warningMessage: '[LLMEngine] Background prompt token count timed out; detached active context for recovery',
              });
            },
          }
        : {
            startTimeoutMs: CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS,
            createStartTimeoutError: () => new AppError(
              'engine_busy',
              CONTEXT_OPERATION_PROMPT_COUNT_DRAIN_TIMEOUT_MESSAGE,
            ),
          }),
    });
  }

  private invalidatePromptPreparationForStop(): void {
    // Prompt token counting may still be outside the context runner while it
    // awaits model initialization. Invalidate that pre-admission work as part
    // of the same stop boundary without touching lifecycle-owned warmup. Detach
    // cached in-flight work first so a same-tick retry cannot join it while the
    // cancellation rejection is still crossing the promise microtask queue.
    exactPromptTokenCache.detachInFlight();
    this.contextOperationRunner.invalidateChatBlocking();
  }

  public async stopCompletion(): Promise<void> {
    this.localToolRun?.controller.abort();
    this.invalidatePromptPreparationForStop();
    await this.stopCompletionInternal({ drainPromptPreparation: true });
  }

  private quarantineQueuedCompletion(context: LlamaContext): AppError | null {
    if (this.context !== context || !hasPendingParallelRequests(context)) return null;
    const rawDriver = this.activeCompletionDriverPromise;
    if (!rawDriver) return null;
    const modelId = this.state.activeModelId ?? null;
    const error = new AppError('engine_recovery_required', DETACHED_CONTEXT_RELEASE_STILL_OWNED_MESSAGE);
    // Mark request-local callbacks cancelled synchronously; acknowledgement is
    // still retained by the raw driver and cannot authorize an early release.
    void cancelParallelCompletions(context).catch(() => undefined);
    // The caller may settle now, but release stays behind the entire raw driver,
    // including its terminal/status/Stop acknowledgement and queue shutdown.
    this.detachCurrentContextAfterTimedOutOperation(modelId, error, {
      drainPromise: rawDriver.then(() => undefined, () => undefined),
      warningMessage: '[LLMEngine] Queued completion timed out; detached active context',
    });
    this.recordOrphanedContextReleaseTerminalError({ message: error.message,
      activeModelId: modelId, reason: 'drain_timeout' });
    return error;
  }

  private async stopCompletionInternal({
    drainPromptPreparation,
  }: {
    drainPromptPreparation: boolean;
  }): Promise<void> {
    if (this.comparisonOperation) {
      this.comparisonOperation.controller.abort();
      await Promise.all(([0, 1] as const).map(index => this.stopComparisonVariant(index)));
      return;
    }
    this.completionRunner.interruptIfActive();

    if (drainPromptPreparation && this.hasActiveChatBlockingContextOperation()) {
      const drainResult = await this.cancelActiveChatBlockingContextOperationsForCompletionStop();
      if (drainResult === 'timed_out') {
        return;
      }
    }

    if (this.context) {
      if (hasPendingParallelRequests(this.context)) {
        const context = this.context;
        const driver = this.activeCompletionDriverPromise;
        const stop = cancelParallelCompletions(context);
        if (!drainPromptPreparation) await stop; // Unload owns its existing stop/drain watchdog.
        else if (await this.waitForUnloadPromise(stop, CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS) === 'timed_out'
          && this.activeCompletionDriverPromise === driver) {
          const error = this.quarantineQueuedCompletion(context);
          if (error) throw error;
        }
      }
      else await this.context.stopCompletion();
    }
  }

  public async interruptActiveCompletion(): Promise<void> {
    this.localToolRun?.controller.abort();
    const activeCompletion = this.activeCompletionDriverPromise;
    if (!activeCompletion) {
      return;
    }

    if (this.hasActiveChatBlockingContextOperation()) {
      const drainResult = await this.cancelActiveChatBlockingContextOperationsForCompletionStop();
      if (drainResult === 'timed_out') {
        return;
      }
    }

    if (this.activeCompletionDriverPromise !== activeCompletion) return;
    const context = this.context;
    let drain = activeCompletion;
    let timeoutMs = CONTEXT_OPERATION_STOP_DRAIN_TIMEOUT_MS;
    if (context && !this.comparisonOperation && hasPendingParallelRequests(context)) {
      this.invalidatePromptPreparationForStop();
      this.completionRunner.interruptIfActive();
      // Cancellation closes callbacks now. Keep ownership through the terminal
      // event, native slot release, Stop acknowledgement and queue shutdown.
      drain = Promise.allSettled([cancelParallelCompletions(context), activeCompletion]);
      timeoutMs = QUEUED_COMPLETION_INTERRUPT_TIMEOUT_MS;
    } else {
      try {
        await this.stopCompletion();
      } catch (error) {
        console.warn('[LLMEngine] Failed to interrupt active completion', buildSafeErrorLogDetails(error));
      }
    }

    try {
      const stopResult = await this.waitForUnloadPromise(drain, timeoutMs);
      if (stopResult === 'timed_out' && this.activeCompletionDriverPromise === activeCompletion) {
        if (context && this.quarantineQueuedCompletion(context)) return;
        this.completionRunner.rejectActive(
          new AppError('engine_busy', ACTIVE_COMPLETION_STOP_TIMEOUT_MESSAGE),
        );
      }
    } catch {
      // Completion failures are handled by the chat flow that initiated them.
    }
  }

  public hasActiveCompletion(): boolean {
    return this.completionRunner.hasActive();
  }

  public getState(): EngineState {
    return this.state;
  }

  /** Read existing load measurements without probing the device or exposing the model path. */
  public getActiveModelUsage(modelId: string) {
    if (!modelId || this.state.activeModelId !== modelId || this.state.status !== EngineStatus.READY
      || !this.context || this.isUnloading || this.autotuneReserved || this.auxiliaryOperation) return null;
    const calibration = this.activeCalibrationSession;
    const session = calibration ?? this.speculativeMemorySession;
    // Mapped weights may first become resident on the first decode.
    const increase = session?.modelId === modelId
      ? getModelLoadRamIncrease(session.beforeLoadSnapshot, session.afterModelInitSnapshot, session.afterFirstTokenSnapshot)
      : null;
    // Process growth can be much smaller than the model even when positive.
    // Keep the estimate separate and require the actual projector to match.
    const projector = this.activeMultimodalContext;
    const estimate = this.activeMemoryEstimate;
    const estimatedRamBytes = estimate?.modelId === modelId
      && estimate.projectorId === (projector?.projectorId ?? null)
      && estimate.projectorBytes === (projector?.projectorSizeBytes ?? 0)
      ? this.toPositiveByteCount(estimate.bytesWithoutLora + estimate.loraBytes)
      : null;
    return {
      ramIncreaseBytes: increase?.bytes ?? null,
      ramIncreasePhase: increase?.phase ?? null,
      estimatedRamBytes,
      fileBytes: this.loadedArtifactIdentity?.sizeBytes ?? null,
    };
  }

  /**
   * Read-only identity for the native context that owns chat formatting and
   * tokenization. It changes on every context replacement, including same-model
   * reloads, without exposing the mutable native context itself.
   */
  public getPromptContextIdentity(): string {
    return [
      `generation:${this.contextGeneration}`,
      `model:${this.state.activeModelId ?? 'none'}`,
      `context:${this.context ? 'loaded' : 'none'}`,
      `status:${this.state.status}`,
    ].join('\u0001');
  }

  public getContextSize(): number {
    return this.activeContextSize;
  }

  public assertActiveMultimodalReadyForMediaPaths({
    mediaPaths,
    multimodalReadiness,
    expectedModelId,
    mediaPathOccurrenceCount = mediaPaths.length,
  }: {
    mediaPaths: readonly string[];
    multimodalReadiness?: MultimodalReadinessState;
    expectedModelId?: string | null;
    mediaPathOccurrenceCount?: number;
  }): MultimodalReadinessState | undefined {
    const effectiveReadiness = this.resolveLatestMultimodalReadinessForRequest(
      multimodalReadiness,
      expectedModelId,
      { requirePersistedReadinessForExpectedModel: true },
    );

    if (mediaPathOccurrenceCount === 0 && mediaPaths.length === 0) {
      return effectiveReadiness;
    }

    assertMultimodalReadyForMediaPaths(
      mediaPaths,
      effectiveReadiness,
      mediaPathOccurrenceCount,
      expectedModelId ?? this.state.activeModelId,
    );
    this.assertActiveMultimodalRuntimeReadyForMediaPaths(
      mediaPaths,
      effectiveReadiness,
      mediaPathOccurrenceCount,
    );

    return effectiveReadiness;
  }

  public requestActiveMultimodalReadinessRefresh(modelId: string): void {
    if (
      this.state.status !== EngineStatus.READY
      || this.state.activeModelId !== modelId
      || !this.context
      || this.isUnloading
    ) {
      return;
    }

    this.queueMultimodalReadinessRefresh({
      modelId,
      context: this.context,
      useGpu: this.actualGpuAccelerated === true,
    });
  }

  public getLoadedGpuLayers(): number | null {
    return this.activeGpuLayers;
  }

  public getSafeModeLoadLimits(): {
    maxContextTokens: number;
    requestedGpuLayers: number;
    loadedGpuLayers: number;
  } | null {
    return this.safeModeLoadLimits ? { ...this.safeModeLoadLimits } : null;
  }

  public ensurePersistedCapabilitySnapshot(
    model: ModelMetadata | undefined,
    measured?: Pick<ModelMetadata, 'gguf' | 'metadataTrust' | 'size'>,
  ): {
    modelLayerCount: number | null;
    gpuLayersCeiling: number;
  } | null {
    if (!model) {
      return null;
    }

    const resolvedCapability = resolveModelCapabilitySnapshot(measured ? { ...model, ...measured } : model);
    if (!resolvedCapability.isCurrentPersisted) {
      // The sheet may have opened before a download or a native probe finished.
      // Never write its older model object back over the live registry entry.
      const current = registry.getModel(model.id);
      if (current && isSameModelFile(model, current) && current.downloadedAt === model.downloadedAt) {
        const updated = measured ? { ...current, ...measured } : current;
        const latest = resolveModelCapabilitySnapshot(updated);
        if (!latest.isCurrentPersisted) {
          registry.updateModel({ ...updated, capabilitySnapshot: latest.snapshot });
        }
      }
    }

    return {
      modelLayerCount: resolvedCapability.snapshot.modelLayerCount,
      gpuLayersCeiling: resolvedCapability.snapshot.gpuLayersCeiling,
    };
  }

  public async getRecommendedLoadProfile(modelId: string | null): Promise<{
    recommendedGpuLayers: number;
    gpuLayersCeiling: number;
    modelLayerCount: number | null;
  }> {
    let totalMemoryBytes: number | null = null;

    try {
      totalMemoryBytes = await DeviceInfo.getTotalMemory();
    } catch (error) {
      console.warn('[LLMEngine] Failed to resolve total device memory for GPU layer recommendation', buildSafeErrorLogDetails(error));
    }

    const snapshot = await getFreshMemorySnapshot(350).catch(() => null);
    const model = modelId ? registry.getModel(modelId) : undefined;
    const stableCapability = this.ensurePersistedCapabilitySnapshot(model);
    const rawModelSizeBytes = typeof model?.size === 'number' && Number.isFinite(model.size) && model.size > 0
      ? model.size
      : null;
    const verifiedFileSizeBytes = model?.metadataTrust === 'verified_local'
      ? typeof model?.gguf?.totalBytes === 'number' && Number.isFinite(model.gguf.totalBytes) && model.gguf.totalBytes > 0
        ? model.gguf.totalBytes
        : rawModelSizeBytes
      : null;
    const modelSizeBytes = verifiedFileSizeBytes ?? rawModelSizeBytes;

    return this.resolveRecommendedLoadProfile({
      totalMemoryBytes,
      systemMemorySnapshot: snapshot,
      modelSizeBytes,
      ggufMetadata: model?.gguf as unknown as Record<string, unknown> | undefined,
      modelLayerCount: stableCapability?.modelLayerCount,
      gpuLayersCeilingOverride: stableCapability?.gpuLayersCeiling,
    });
  }

  public async getRecommendedGpuLayers(): Promise<number> {
    const { recommendedGpuLayers } = await this.getRecommendedLoadProfile(null);
    return recommendedGpuLayers;
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getLastModelLoadError(): { scope: string; error: AppError } | null {
    if (!this.lastModelLoadError || !this.lastModelLoadErrorScope) {
      return null;
    }

    return { scope: this.lastModelLoadErrorScope, error: this.lastModelLoadError };
  }

  public clearLastModelLoadError(): void {
    this.lastModelLoadError = null;
    this.lastModelLoadErrorScope = null;
  }

  public getLastCompletionTelemetry(): InferenceCompletionTelemetry | null {
    return this.lastCompletionTelemetry
      ? {
          ...this.lastCompletionTelemetry,
          mtp: { ...this.lastCompletionTelemetry.mtp },
        }
      : null;
  }

  /**
   * Internal functional selectors for autotune restore/promotion.
   * Public diagnostics intentionally expose only safe categories and counts.
   */
  public getLastInitDeviceSelectorsForAutotune(): string[] {
    return Array.isArray(this.initDevices) ? [...this.initDevices] : [];
  }

  /** Private native configuration for controlled QA phases; never include it in diagnostics or evidence. */
  public getEffectiveNativeInitParameters(): LlamaContextInitParams | null {
    return this.activeNativeInitParams ? JSON.parse(JSON.stringify({
      ...this.activeNativeInitParams, lora_list: this.activeLoraAdapters.map(adapter => ({ ...adapter })),
    })) as LlamaContextInitParams : null;
  }

  /** Private configuration snapshot for transactional restore and response provenance. */
  public getEffectiveLoadParameters(): ModelLoadParameters | null {
    return this.effectiveLoadParameters ? {
      ...this.effectiveLoadParameters,
      ...sanitizeAdvancedLoadParameters(this.effectiveLoadParameters),
      ...(this.effectiveLoadParameters.selectedBackendDevices
        ? { selectedBackendDevices: [...this.effectiveLoadParameters.selectedBackendDevices] } : {}),
    } : null;
  }

  private buildSpeculativeDecodingDiagnostics(): EngineSpeculativeDecodingDiagnostics | null {
    const configured = this.configuredSpeculativeDecoding;
    if (!configured) {
      return null;
    }

    const memorySession = this.speculativeMemorySession;
    const toBytes = (value: unknown): number | undefined => (
      typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.round(value)
        : undefined
    );
    const before = memorySession?.beforeLoadSnapshot;
    const after = memorySession?.afterModelInitSnapshot;
    const beforeRss = toBytes(before?.appResidentBytes);
    const afterRss = toBytes(after?.appResidentBytes);
    const beforeLoadAppBytes = toBytes(before?.appUsedBytes);
    const afterModelInitAppBytes = toBytes(memorySession?.afterModelInitSnapshot?.appUsedBytes);
    const afterFirstTokenAppBytes = toBytes(memorySession?.afterFirstTokenSnapshot?.appUsedBytes);
    const beforeLoadPssBytes = toBytes(memorySession?.beforeLoadSnapshot?.appPssBytes);
    const afterModelInitPssBytes = toBytes(memorySession?.afterModelInitSnapshot?.appPssBytes);
    const afterFirstTokenPssBytes = toBytes(memorySession?.afterFirstTokenSnapshot?.appPssBytes);
    const memory = {
      // Android can reuse a PSS sample for multiple loads. Compare two
      // distinct RSS readings when available, including a signed decrease.
      ...(before && after && after.timestampMs > before.timestampMs && beforeRss && afterRss
        ? { modelInitResidentDeltaBytes: afterRss - beforeRss }
        : null),
      beforeLoadAppBytes,
      afterModelInitAppBytes,
      afterFirstTokenAppBytes,
      ...(beforeLoadAppBytes !== undefined && afterModelInitAppBytes !== undefined
        ? { modelInitAppDeltaBytes: afterModelInitAppBytes - beforeLoadAppBytes }
        : null),
      ...(beforeLoadAppBytes !== undefined && afterFirstTokenAppBytes !== undefined
        ? { firstTokenAppDeltaBytes: afterFirstTokenAppBytes - beforeLoadAppBytes }
        : null),
      beforeLoadPssBytes,
      afterModelInitPssBytes,
      afterFirstTokenPssBytes,
      ...(beforeLoadPssBytes !== undefined && afterModelInitPssBytes !== undefined
        ? { modelInitPssDeltaBytes: afterModelInitPssBytes - beforeLoadPssBytes }
        : null),
      ...(beforeLoadPssBytes !== undefined && afterFirstTokenPssBytes !== undefined
        ? { firstTokenPssDeltaBytes: afterFirstTokenPssBytes - beforeLoadPssBytes }
        : null),
    };
    const hasMemoryTelemetry = Object.values(memory).some((value) => typeof value === 'number');

    return {
      configured: true,
      enabled: configured.enabled,
      active: this.activeSpeculativeDecoding !== null,
      mode: configured.mode,
      maxDraftTokens: configured.maxDraftTokens,
      draftArtifactId: configured.draftArtifactId,
      draftModelBytes: this.speculativeDraftSizeBytes ?? undefined,
      fallbackReason: this.speculativeDecodingFallbackReason ?? undefined,
      memory: hasMemoryTelemetry ? memory : undefined,
      lastCompletion: this.lastCompletionTelemetry
        ? {
            ...this.lastCompletionTelemetry,
            mtp: { ...this.lastCompletionTelemetry.mtp },
          }
        : undefined,
    };
  }

  private buildDiagnosticsSnapshot(): NonNullable<EngineState['diagnostics']> {
    const diagnostics = buildEngineDiagnosticsSnapshot({
      activeBackendMode: this.activeBackendMode,
      activeBackendDevices: this.activeBackendDevices,
      activeBackendReasonNoGpu: this.activeBackendReasonNoGpu,
      activeBackendSystemInfo: this.activeBackendSystemInfo,
      activeBackendAndroidLib: this.activeBackendAndroidLib,
      requestedGpuLayers: this.requestedGpuLayers,
      activeGpuLayers: this.activeGpuLayers,
      actualGpuAccelerated: this.actualGpuAccelerated,
      requestedBackendPolicy: this.requestedBackendPolicy,
      effectiveBackendPolicy: this.effectiveBackendPolicy,
      backendPolicyReasons: this.backendPolicyReasons,
      backendInitAttemptsSnapshot: this.backendInitAttemptsSnapshot,
      initGpuLayers: this.initGpuLayers,
      initDevices: this.initDevices,
      initCacheTypeK: this.initCacheTypeK,
      initCacheTypeV: this.initCacheTypeV,
      initFlashAttnType: this.initFlashAttnType,
      initUseMmap: this.initUseMmap,
      initUseMlock: this.initUseMlock,
      initNParallel: this.initNParallel,
      initNThreads: this.initNThreads,
      initCpuMask: this.initCpuMask,
      initCpuStrict: this.initCpuStrict,
      initNBatch: this.initNBatch,
      initNUbatch: this.initNUbatch,
      initKvUnified: this.initKvUnified,
      lastLifecycleEvent: this.lastLifecycleEvent,
      lastLifecycleError: this.lastLifecycleError,
      contextRecoveryStatus: this.contextRecoveryStatus,
      multimodalDiagnostics: this.recentMultimodalDiagnostics,
      speculativeDecodingDiagnostics: this.buildSpeculativeDecodingDiagnostics(),
      activePromptStateCachePolicy: this.activePromptStateCachePolicy,
    });
    const comparisonModel = this.comparisonDiagnosticsOwner
      ? registry.getModel(this.comparisonDiagnosticsOwner.modelId) : undefined;
    const comparisonCurrent = this.comparisonDiagnosticsOwner && comparisonModel
      && (this.comparisonOperation || (this.state.activeModelId === this.comparisonDiagnosticsOwner.modelId
        && auxiliaryLoadProfileIdentity(this.getEffectiveLoadParameters()) === this.comparisonDiagnosticsOwner.profileIdentity))
      && getCompanionBindingIdentity(comparisonModel) === this.comparisonDiagnosticsOwner.fileIdentity;
    return { ...diagnostics, runtime: getLlamaRuntimeDiagnostics(this.context),
      comparison: this.comparisonDiagnostics && comparisonCurrent ? { ...this.comparisonDiagnostics } : undefined,
      generation: this.lastGenerationDiagnostics ? {
        ...this.lastGenerationDiagnostics,
        probabilities: this.lastGenerationDiagnostics.probabilities ? { ...this.lastGenerationDiagnostics.probabilities } : undefined,
        timings: this.lastGenerationDiagnostics.timings ? { ...this.lastGenerationDiagnostics.timings } : undefined,
      } : undefined,
      requestedAdvancedLoad: getAdvancedLoadDiagnostics(this.requestedLoadParameters),
      effectiveAdvancedLoad: getAdvancedLoadDiagnostics(this.effectiveLoadParameters),
    };
  }

  private recordRecentMultimodalDiagnostics({
    messages,
    mediaPaths,
    mediaPathOccurrenceCount,
    readiness,
    failureReason,
  }: {
    messages: readonly LlmChatMessage[];
    mediaPaths: readonly string[];
    mediaPathOccurrenceCount?: number;
    readiness: MultimodalReadinessState | undefined;
    failureReason?: string | null;
  }): void {
    const attachmentSummary = summarizeChatImageAttachments(
      messages.flatMap((message) => message.attachments ?? []),
    );
    const multimodalDiagnostics = buildMultimodalDiagnosticsSummary({
      readiness,
      attachmentCount: Math.max(attachmentSummary.count, mediaPathOccurrenceCount ?? mediaPaths.length),
      attachmentTotalBytes: attachmentSummary.totalBytes,
      failureReason,
    });

    if (!multimodalDiagnostics) {
      return;
    }

    this.recentMultimodalDiagnostics = multimodalDiagnostics;
    this.updateState(this.state);
  }

  private getMultimodalVariantId(model: ModelMetadata): string | undefined {
    return model.activeVariantId ?? model.resolvedFileName;
  }

  private resolveRequestedNativeMultimodalSupport(model: ModelMetadata): { vision: boolean; audio: boolean } {
    return resolveEffectiveActiveVariantNativeSupport(model);
  }

  private hasRequestedNativeMultimodalSupport(model: ModelMetadata): boolean {
    const support = this.resolveRequestedNativeMultimodalSupport(model);
    return support.vision || support.audio;
  }

  private async resolveLoadTimeProjectorMemoryInfo(
    model: ModelMetadata | null | undefined,
    projectorResolutionOperationCache?: ProjectorResolutionOperationCache,
  ): Promise<{
    projectorId: string;
    sizeBytes: number | null;
    sha256: string | null;
    downloadMarker: string | null;
    memoryFitSizeBytes: number;
  } | null> {
    if (!model || !this.hasRequestedNativeMultimodalSupport(model)) {
      return null;
    }

    const resolution = projectorArtifactService.resolveProjectorForModel(model);
    const projector = resolution.selectedProjector;
    if (!projector || (projector.lifecycleStatus !== 'downloaded' && projector.lifecycleStatus !== 'active')) {
      return null;
    }

    try {
      const resolvedProjector = await this.resolveProjectorFilePathForOperation({
        modelId: model.id,
        projector,
        operationCache: projectorResolutionOperationCache,
      });
      const sizeBytes = this.toPositiveByteCount(resolvedProjector.fileInfo.size)
        ?? this.toPositiveByteCount(projector.size);
      const projectorArtifact = model.artifacts?.find((artifact) => (
        artifact.kind === 'multimodal_projector' && artifact.id === projector.id
      ));
      const verifiedSha256 = this.normalizeArtifactString(projectorArtifact?.integrity?.sha256)
        ?? this.normalizeArtifactString(projectorArtifact?.sha256)
        ?? this.normalizeArtifactString(projector.sha256);

      return {
        projectorId: projector.id,
        sizeBytes,
        sha256: verifiedSha256,
        downloadMarker: this.resolvePersistedCompanionDownloadMarker({
          modificationTime: resolvedProjector.fileInfo.modificationTime,
          integrity: projectorArtifact?.integrity,
          updatedAt: projectorArtifact?.updatedAt,
          metadataParts: [
            projector.hfRevision,
            projector.fileName,
            projector.repoId,
            projector.ownerModelId,
            projector.ownerVariantId,
          ],
        }),
        memoryFitSizeBytes: sizeBytes ?? UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES,
      };
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.warn('[LLMEngine] Failed to resolve projector size for load-time memory fit', {
          modelId: model.id,
          projectorId: projector.id,
          ...getPrivacySafeErrorLogDetails(error),
        });
      }
      return null;
    }
  }

  private async shouldReloadLoadedContextForMultimodalContextShift(
    model: ModelMetadata | null | undefined,
    expectedContext: LlamaContext | null = this.context,
    projectorResolutionOperationCache?: ProjectorResolutionOperationCache,
  ): Promise<boolean> {
    if (
      !model
      || !expectedContext
      || this.context !== expectedContext
      || this.state.activeModelId !== model.id
      || this.state.status !== EngineStatus.READY
      || this.activeCompletionPromise
    ) {
      return false;
    }

    const loadParams = getModelLoadParametersForModel(model.id);
    const configuredSpeculativeDecoding = resolveSpeculativeDecodingWithEnabledOverride(
      model,
      loadParams.mtpEnabled,
    );
    const selectedSpeculativeDraft = getConfiguredMtpDraftArtifact(model);
    const desiredSpeculativeDecoding = configuredSpeculativeDecoding?.enabled === true
      && (
        configuredSpeculativeDecoding.mode === 'embedded'
        || (
          selectedSpeculativeDraft?.installState === 'installed'
          && typeof selectedSpeculativeDraft.localPath === 'string'
          && selectedSpeculativeDraft.localPath.trim().length > 0
        )
      )
      ? configuredSpeculativeDecoding
      : null;
    const speculativeDecodingChanged = desiredSpeculativeDecoding === null
      ? this.activeSpeculativeDecoding !== null
      : this.activeSpeculativeDecoding === null
        ? this.speculativeDecodingFallbackReason !== 'memory_budget'
          && this.speculativeDecodingFallbackReason !== 'initialization_failed'
        : this.activeSpeculativeDecoding.type !== desiredSpeculativeDecoding.type
          || this.activeSpeculativeDecoding.mode !== desiredSpeculativeDecoding.mode
          || this.activeSpeculativeDecoding.maxDraftTokens !== desiredSpeculativeDecoding.maxDraftTokens
          || this.activeSpeculativeDecoding.draftArtifactId !== desiredSpeculativeDecoding.draftArtifactId;
    const loadTimeProjector = await this.resolveLoadTimeProjectorMemoryInfo(model, projectorResolutionOperationCache);
    const shouldDisableContextShiftForMultimodal = loadTimeProjector !== null;
    return (
      speculativeDecodingChanged
      || this.loadedContextDisablesContextShiftForMultimodal !== shouldDisableContextShiftForMultimodal
    )
      && this.context === expectedContext
      && this.state.activeModelId === model.id
      && this.state.status === EngineStatus.READY
      && !this.activeCompletionPromise
      && !this.isUnloading;
  }

  private async shouldReloadLoadedContextForMultimodalContextShiftByModelId(
    modelId: string,
    expectedContext: LlamaContext | null,
    projectorResolutionOperationCache?: ProjectorResolutionOperationCache,
  ): Promise<boolean> {
    return this.shouldReloadLoadedContextForMultimodalContextShift(
      registry.getModel(modelId),
      expectedContext,
      projectorResolutionOperationCache,
    );
  }

  private resolveLatestMultimodalReadinessForRequest(
    readiness?: MultimodalReadinessState,
    expectedModelId?: string | null,
    options: { requirePersistedReadinessForExpectedModel?: boolean } = {},
  ): MultimodalReadinessState | undefined {
    const modelId = expectedModelId ?? readiness?.modelId ?? this.state.activeModelId;
    if (!modelId) {
      return readiness;
    }

    const currentModel = registry.getModel(modelId);
    if (!currentModel) {
      return readiness;
    }

    const candidateReadiness = currentModel.multimodalReadiness
      ?? (options.requirePersistedReadinessForExpectedModel && expectedModelId ? undefined : readiness);
    if (!candidateReadiness) {
      return undefined;
    }

    const requestedNativeSupport = this.resolveRequestedNativeMultimodalSupport(currentModel);
    const requestedSupport = [
      ...(requestedNativeSupport.vision ? ['vision' as const] : []),
      ...(requestedNativeSupport.audio ? ['audio' as const] : []),
    ];
    const resolution = projectorArtifactService.resolveProjectorForModel(currentModel);
    const projectorId = requestedSupport.length > 0
      ? resolution.selectedProjector?.id
      : undefined;

    return isMultimodalReadinessReusableForModel({
      model: currentModel,
      readiness: candidateReadiness,
      projectorId,
      requestedSupport,
      projectorCandidates: resolution.candidates,
    })
      ? candidateReadiness
      : undefined;
  }

  private buildMultimodalReadinessState(
    model: ModelMetadata,
    status: MultimodalReadinessStatus,
    options: {
      projector?: Pick<ProjectorArtifact, 'id' | 'size'> | null;
      projectorSize?: number | null;
      requestedSupport?: readonly MultimodalSupportModality[];
      support?: readonly MultimodalSupportModality[];
      failureReason?: string | null;
      failureReasonPrivacy?: 'safe' | 'runtime';
    } = {},
  ): MultimodalReadinessState {
    const projectorSize = this.toPositiveByteCount(options.projectorSize)
      ?? this.toPositiveByteCount(options.projector?.size);
    const support = Array.from(new Set(options.support ?? []));
    const requestedSupport = Array.from(new Set(options.requestedSupport ?? []));
    const failureReason = options.failureReasonPrivacy === 'runtime'
      ? sanitizeMultimodalFailureCategory(options.failureReason)
      : sanitizeMultimodalFailureReason(options.failureReason);

    return {
      modelId: model.id,
      ...(this.getMultimodalVariantId(model) ? { variantId: this.getMultimodalVariantId(model) } : null),
      status,
      ...(options.projector?.id ? { projectorId: options.projector.id } : null),
      ...(projectorSize ? { projectorSize } : null),
      support,
      ...(requestedSupport.length > 0 ? { requestedSupport } : null),
      ...(failureReason ? { failureReason } : null),
      checkedAt: Date.now(),
    };
  }

  private persistMultimodalReadiness(modelId: string, readiness: MultimodalReadinessState): void {
    const currentModel = registry.getModel(modelId);
    if (!currentModel) {
      return;
    }

    registry.updateModel({
      ...currentModel,
      multimodalReadiness: readiness,
    });

    this.recordRecentMultimodalDiagnostics({
      messages: [],
      mediaPaths: [],
      readiness,
      failureReason: readiness.failureReason,
    });
  }

  private resolveMultimodalSupportList(support: LlamaMultimodalSupport): MultimodalSupportModality[] {
    return [
      ...(support.vision ? ['vision' as const] : []),
      ...(support.audio ? ['audio' as const] : []),
    ];
  }

  private resolveRequestedMultimodalSupportList(
    requestedSupport: { vision: boolean; audio: boolean },
  ): MultimodalSupportModality[] {
    return [
      ...(requestedSupport.vision ? ['vision' as const] : []),
      ...(requestedSupport.audio ? ['audio' as const] : []),
    ];
  }

  private resolveEffectiveRequestedMultimodalSupport(
    runtimeSupport: readonly MultimodalSupportModality[],
    requestedSupport: { vision: boolean; audio: boolean },
  ): MultimodalSupportModality[] {
    return runtimeSupport.filter((modality) => (
      (modality === 'vision' && requestedSupport.vision)
      || (modality === 'audio' && requestedSupport.audio)
    ));
  }

  private buildMissingRequestedMultimodalSupportReason(requestedSupport: { vision: boolean; audio: boolean }): string {
    const requested = [
      ...(requestedSupport.vision ? ['vision'] : []),
      ...(requestedSupport.audio ? ['audio'] : []),
    ].join('/');
    return `Runtime did not report ${requested || 'requested'} multimodal support for the active projector.`;
  }

  private getMultimodalRuntimeFailureStatus(error: unknown): MultimodalReadinessStatus {
    return error instanceof LlamaRuntimeFeatureUnavailableError ? 'unsupported' : 'failed';
  }

  private queueMultimodalReadinessRefresh(refresh: MultimodalReadinessRefreshRequest): void {
    this.pendingMultimodalReadinessRefresh = refresh;
    const activeCompletion = this.activeCompletionPromise;
    if (activeCompletion) {
      void activeCompletion.catch(() => undefined).then(() => {
        this.schedulePendingMultimodalReadinessRefresh();
      });
      return;
    }

    this.schedulePendingMultimodalReadinessRefresh();
  }

  private schedulePendingMultimodalReadinessRefresh(): void {
    if (this.pendingMultimodalReadinessRefreshPromise) {
      return;
    }

    const refreshPromise = this.contextOperationRunner
      .waitUntilAllowed('passive_readiness')
      .then(() => this.runPendingMultimodalReadinessRefresh());
    this.pendingMultimodalReadinessRefreshPromise = refreshPromise;
    void refreshPromise.finally(() => {
      if (this.pendingMultimodalReadinessRefreshPromise === refreshPromise) {
        this.pendingMultimodalReadinessRefreshPromise = null;
      }

      if (this.pendingMultimodalReadinessRefresh && !this.activeCompletionPromise && !this.isUnloading) {
        this.schedulePendingMultimodalReadinessRefresh();
      }
    });
  }

  private async runPendingMultimodalReadinessRefresh(): Promise<void> {
    const pendingRefresh = this.pendingMultimodalReadinessRefresh;
    if (!pendingRefresh || this.activeCompletionPromise || this.isUnloading) {
      return;
    }

    this.pendingMultimodalReadinessRefresh = null;
    const projectorResolutionOperationCache: ProjectorResolutionOperationCache = new Map();

    try {
      const shouldReloadForMultimodalContextShift = await this.shouldReloadLoadedContextForMultimodalContextShiftByModelId(
        pendingRefresh.modelId,
        pendingRefresh.context,
        projectorResolutionOperationCache,
      );

      if (this.activeCompletionPromise) {
        if (this.isMultimodalReadinessRefreshCurrent(pendingRefresh)) {
          this.queueMultimodalReadinessRefresh(pendingRefresh);
        }
        return;
      }

      if (!this.isMultimodalReadinessRefreshCurrent(pendingRefresh)) {
        return;
      }

      if (shouldReloadForMultimodalContextShift) {
        await this.loadWithProjectorResolutionOperationCache(
          pendingRefresh.modelId,
          undefined,
          projectorResolutionOperationCache,
          { backgroundReadinessRefresh: pendingRefresh },
        );
        return;
      }

      const contextGenerationAtReadiness = this.contextGeneration;
      await this.trackContextOperation(async (cancellation) => {
        if (this.activeCompletionPromise) {
          this.queueMultimodalReadinessRefresh(pendingRefresh);
          return;
        }

        if (
          cancellation.isCancelled()
          || !this.isMultimodalReadinessRefreshCurrent(pendingRefresh)
        ) {
          return;
        }

        await this.initializeMultimodalReadinessForLoadedContext(
          pendingRefresh,
          cancellation,
          projectorResolutionOperationCache,
        );
      }, {
        chatBlocking: false,
        priority: 'passive_readiness',
        runtimeTimeoutMs: MULTIMODAL_READINESS_RUNTIME_TIMEOUT_MS,
        createRuntimeTimeoutError: () => new AppError(
          'engine_recovery_required',
          BACKGROUND_CONTEXT_OPERATION_TIMEOUT_MESSAGE,
        ),
        onRuntimeTimeout: (error: unknown) => {
          this.handleTimedOutContextOperation({
            modelId: pendingRefresh.modelId,
            context: pendingRefresh.context,
            generation: contextGenerationAtReadiness,
            timeoutError: toAppError(error),
            lifecycleEvent: 'context_operation_runtime_timeout',
            warningMessage: '[LLMEngine] Deferred multimodal readiness timed out; detached active context for recovery',
          });
        },
      });
    } catch (error) {
      if (this.isContextOperationStopError(error)) {
        if (this.isMultimodalReadinessRefreshCurrent(pendingRefresh)) {
          this.queueMultimodalReadinessRefresh(pendingRefresh);
        }
        return;
      }

      if (process.env.NODE_ENV !== 'test') {
        console.warn('[LLMEngine] Deferred multimodal readiness refresh failed', {
          modelId: pendingRefresh.modelId,
          ...getPrivacySafeErrorLogDetails(error),
        });
      }
    }
  }

  private async initializeMultimodalReadinessForLoadedContext({
    modelId,
    context,
    useGpu,
  }: {
    modelId: string;
    context: LlamaContext;
    useGpu: boolean;
  },
  cancellation?: ContextOperationCancellationToken,
  projectorResolutionOperationCache?: ProjectorResolutionOperationCache,
  ): Promise<void> {
    const model = registry.getModel(modelId);
    if (!model) {
      return;
    }

    const isCurrent = () => this.isMultimodalReadinessInitializationCurrent({
      modelId,
      context,
      cancellation,
    });
    if (!isCurrent()) {
      return;
    }

    const requestedNativeModalities = this.resolveRequestedNativeMultimodalSupport(model);
    if (!requestedNativeModalities.vision && !requestedNativeModalities.audio) {
      if (!isCurrent()) {
        return;
      }
      if (model.multimodalReadiness) {
        this.persistMultimodalReadiness(
          model.id,
          this.buildMultimodalReadinessState(model, 'text_only'),
        );
      }
      await this.releaseActiveMultimodalContext({ modelId: model.id, context });
      return;
    }
    const requestedNativeSupportList = this.resolveRequestedMultimodalSupportList(requestedNativeModalities);

    const resolution = projectorArtifactService.resolveProjectorForModel(model);
    const projector = resolution.selectedProjector;
    if (!projector) {
      if (!isCurrent()) {
        return;
      }
      const status: MultimodalReadinessStatus = resolution.status === 'ambiguous'
        ? 'ambiguous_projector'
        : resolution.status === 'failed'
          ? 'failed'
          : 'missing_projector';
      this.persistMultimodalReadiness(
        model.id,
        this.buildMultimodalReadinessState(model, status, {
          requestedSupport: requestedNativeSupportList,
          failureReason: resolution.reason,
        }),
      );
      await this.releaseActiveMultimodalContext({ modelId: model.id, context });
      return;
    }

    const lifecycleReadiness = getReadinessStatusForProjectorLifecycle(projector);
    if (lifecycleReadiness) {
      if (!isCurrent()) {
        return;
      }
      this.persistMultimodalReadiness(
        model.id,
        this.buildMultimodalReadinessState(model, lifecycleReadiness, {
          projector,
          requestedSupport: requestedNativeSupportList,
          failureReason: lifecycleReadiness === 'failed' ? projector.matchReason ?? 'projector_download_failed' : undefined,
        }),
      );
      await this.releaseActiveMultimodalContext({ modelId: model.id, context });
      return;
    }

    let resolvedProjector: ResolvedProjectorArtifactInfo;
    try {
      resolvedProjector = await this.resolveProjectorFilePathForOperation({
        modelId: model.id,
        projector,
        operationCache: projectorResolutionOperationCache,
      });
    } catch (error) {
      if (!isCurrent()) {
        return;
      }
      this.persistMultimodalReadiness(
        model.id,
        this.buildMultimodalReadinessState(model, 'failed', {
          projector,
          requestedSupport: requestedNativeSupportList,
          failureReason: getErrorMessageText(error),
        }),
      );
      await this.releaseActiveMultimodalContext({ modelId: model.id, context });
      return;
    }

    if (!isCurrent()) {
      return;
    }

    const nativeBatchSafety = this.resolveMultimodalNativeBatchSafety();
    if (!nativeBatchSafety.isSafe) {
      this.persistMultimodalReadiness(
        model.id,
        this.buildMultimodalReadinessState(model, 'unsupported', {
          projector,
          projectorSize: resolvedProjector.fileInfo.size,
          requestedSupport: requestedNativeSupportList,
          failureReason: this.buildMultimodalNativeBatchFailureReason(nativeBatchSafety),
        }),
      );
      await this.releaseActiveMultimodalContext({ modelId: model.id, context });
      return;
    }

    const hasActiveMatchingProjectorArtifact = this.isActiveMultimodalContextForResolvedProjector({
      activeMultimodalContext: this.activeMultimodalContext,
      modelId: model.id,
      projector,
      resolvedProjector,
    });

    if (hasActiveMatchingProjectorArtifact) {
      if (
        model.multimodalReadiness?.status === 'ready'
        && isMultimodalReadinessReusableForModel({
          model,
          readiness: model.multimodalReadiness,
          projectorId: projector.id,
          requestedSupport: requestedNativeSupportList,
          projectorCandidates: resolution.candidates,
        })
      ) {
        return;
      }

      try {
        const support = this.resolveMultimodalSupportList(await getMultimodalSupportFromContext(context));
        if (!isCurrent()) {
          return;
        }
        const effectiveSupport = this.resolveEffectiveRequestedMultimodalSupport(support, requestedNativeModalities);
        const readiness = effectiveSupport.length > 0
          ? this.buildMultimodalReadinessState(model, 'ready', {
            projector,
            requestedSupport: requestedNativeSupportList,
            support: effectiveSupport,
          })
          : this.buildMultimodalReadinessState(model, 'unsupported', {
            projector,
            requestedSupport: requestedNativeSupportList,
            support: effectiveSupport,
            failureReason: this.buildMissingRequestedMultimodalSupportReason(requestedNativeModalities),
            failureReasonPrivacy: 'runtime',
          });

        this.persistMultimodalReadiness(model.id, readiness);
        if (readiness.status !== 'ready') {
          await this.releaseActiveMultimodalContext({ modelId: model.id, context });
        }
      } catch (error) {
        if (!isCurrent()) {
          return;
        }
        this.persistMultimodalReadiness(
          model.id,
          this.buildMultimodalReadinessState(model, this.getMultimodalRuntimeFailureStatus(error), {
            projector,
            requestedSupport: requestedNativeSupportList,
            failureReason: getErrorMessageText(error),
            failureReasonPrivacy: 'runtime',
          }),
        );
        await this.releaseActiveMultimodalContext({ modelId: model.id, context });
      }
      return;
    }

    if (
      this.activeMultimodalContext
      && this.activeMultimodalContext.modelId === model.id
      && !hasActiveMatchingProjectorArtifact
    ) {
      const didReleasePreviousProjector = await this.releaseActiveMultimodalContext({ modelId: model.id, context });
      if (!isCurrent()) {
        return;
      }
      if (!didReleasePreviousProjector) {
        this.persistMultimodalReadiness(
          model.id,
          this.buildMultimodalReadinessState(model, 'failed', {
            projector,
            requestedSupport: requestedNativeSupportList,
            failureReason: 'Failed to release the previously initialized multimodal projector.',
          }),
        );
        return;
      }
    }

    let initializedMultimodalContext: ActiveMultimodalContext | undefined;
    const releaseActiveInitializedMultimodalContext = () => this.releaseActiveMultimodalContext({
      modelId: model.id,
      context,
      ...(initializedMultimodalContext ? { activeMultimodalContext: initializedMultimodalContext } : {}),
    });

    try {
      const didInitialize = await initMultimodalOnContext({
        context,
        path: resolvedProjector.projectorPath,
        useGpu,
        imageMaxTokens: DEFAULT_LLAMA_NATIVE_MULTIMODAL_IMAGE_MAX_TOKENS,
      });

      if (!didInitialize) {
        if (!isCurrent()) {
          return;
        }

        this.persistMultimodalReadiness(
          model.id,
          this.buildMultimodalReadinessState(model, 'failed', {
            projector,
            projectorSize: resolvedProjector.fileInfo.size,
            requestedSupport: requestedNativeSupportList,
            failureReason: 'llama.rn did not initialize the multimodal projector.',
            failureReasonPrivacy: 'runtime',
          }),
        );
        await this.releaseActiveMultimodalContext({ modelId: model.id, context });
        return;
      }

      initializedMultimodalContext = this.buildActiveMultimodalContext({
        modelId: model.id,
        projector,
        resolvedProjector,
      });
      this.activeMultimodalContext = initializedMultimodalContext;

      if (!isCurrent()) {
        await releaseActiveInitializedMultimodalContext();
        return;
      }

      const support = this.resolveMultimodalSupportList(await getMultimodalSupportFromContext(context));
      if (!isCurrent()) {
        await releaseActiveInitializedMultimodalContext();
        return;
      }
      const effectiveSupport = this.resolveEffectiveRequestedMultimodalSupport(support, requestedNativeModalities);
      const readiness = effectiveSupport.length > 0
        ? this.buildMultimodalReadinessState(model, 'ready', {
          projector,
          projectorSize: resolvedProjector.fileInfo.size,
          requestedSupport: requestedNativeSupportList,
          support: effectiveSupport,
        })
        : this.buildMultimodalReadinessState(model, 'unsupported', {
          projector,
          projectorSize: resolvedProjector.fileInfo.size,
          requestedSupport: requestedNativeSupportList,
          support: effectiveSupport,
          failureReason: this.buildMissingRequestedMultimodalSupportReason(requestedNativeModalities),
          failureReasonPrivacy: 'runtime',
        });

      this.persistMultimodalReadiness(model.id, readiness);
      if (readiness.status !== 'ready') {
        await this.releaseActiveMultimodalContext({ modelId: model.id, context });
      }
    } catch (error) {
      if (!isCurrent()) {
        await releaseActiveInitializedMultimodalContext();
        return;
      }
      this.persistMultimodalReadiness(
        model.id,
        this.buildMultimodalReadinessState(model, this.getMultimodalRuntimeFailureStatus(error), {
          projector,
          projectorSize: resolvedProjector.fileInfo.size,
          requestedSupport: requestedNativeSupportList,
          failureReason: getErrorMessageText(error),
          failureReasonPrivacy: 'runtime',
        }),
      );
      await this.releaseActiveMultimodalContext({ modelId: model.id, context });
    }
  }

  private assertActiveMultimodalRuntimeReadyForMediaPaths(
    mediaPaths: readonly string[],
    readiness: MultimodalReadinessState | undefined,
    mediaPathOccurrenceCount = mediaPaths.length,
  ): void {
    if (mediaPaths.length === 0) {
      return;
    }

    const activeMultimodal = this.activeMultimodalContext;
    if (!activeMultimodal || activeMultimodal.modelId !== this.state.activeModelId) {
      throw new AppError('multimodal_not_ready', 'Multimodal runtime is not initialized for the active model.', {
        details: {
          activeModelId: this.state.activeModelId,
          readinessStatus: readiness?.status,
          mediaPathCount: mediaPathOccurrenceCount,
        },
      });
    }

    if (readiness?.modelId && readiness.modelId !== activeMultimodal.modelId) {
      throw new AppError('multimodal_not_ready', 'Multimodal readiness belongs to a different model.', {
        details: {
          activeModelId: this.state.activeModelId,
          readinessModelId: readiness.modelId,
          mediaPathCount: mediaPathOccurrenceCount,
        },
      });
    }

    if (readiness?.projectorId && readiness.projectorId !== activeMultimodal.projectorId) {
      throw new AppError('multimodal_not_ready', 'Multimodal runtime is initialized with a different projector.', {
        details: {
          activeModelId: this.state.activeModelId,
          readinessProjectorId: readiness.projectorId,
          runtimeProjectorId: activeMultimodal.projectorId,
          mediaPathCount: mediaPathOccurrenceCount,
        },
      });
    }

    const nativeBatchSafety = this.resolveMultimodalNativeBatchSafety();
    if (!nativeBatchSafety.isSafe) {
      const currentModel = this.state.activeModelId ? registry.getModel(this.state.activeModelId) : null;
      const failureReason = this.buildMultimodalNativeBatchFailureReason(nativeBatchSafety);
      if (currentModel && currentModel.id === activeMultimodal.modelId) {
        const requestedSupport = this.resolveRequestedMultimodalSupportList(
          this.resolveRequestedNativeMultimodalSupport(currentModel),
        );
        this.persistMultimodalReadiness(
          currentModel.id,
          this.buildMultimodalReadinessState(currentModel, 'unsupported', {
            projector: {
              id: activeMultimodal.projectorId,
              size: activeMultimodal.projectorSizeBytes,
            },
            projectorSize: activeMultimodal.projectorSizeBytes,
            requestedSupport,
            failureReason,
          }),
        );
      }

      throw new AppError('multimodal_not_ready', 'Multimodal runtime is not safe for image decoding on the active load profile.', {
        details: {
          activeModelId: this.state.activeModelId,
          readinessStatus: readiness?.status,
          runtimeProjectorId: activeMultimodal.projectorId,
          mediaPathCount: mediaPathOccurrenceCount,
          nBatch: nativeBatchSafety.nBatch,
          nUbatch: nativeBatchSafety.nUbatch,
        },
      });
    }
  }

  private assertActiveMultimodalRuntimeReadyForAudioInputs(
    audioInputCount: number,
    readiness: MultimodalReadinessState | undefined,
  ): void {
    if (audioInputCount === 0) {
      return;
    }

    const activeMultimodal = this.activeMultimodalContext;
    if (!activeMultimodal || activeMultimodal.modelId !== this.state.activeModelId) {
      throw new AppError('multimodal_not_ready', 'Multimodal runtime is not initialized for the active model.', {
        details: {
          activeModelId: this.state.activeModelId,
          readinessStatus: readiness?.status,
          audioInputCount,
        },
      });
    }

    if (readiness?.modelId && readiness.modelId !== activeMultimodal.modelId) {
      throw new AppError('multimodal_not_ready', 'Multimodal readiness belongs to a different model.', {
        details: {
          activeModelId: this.state.activeModelId,
          readinessModelId: readiness.modelId,
          audioInputCount,
        },
      });
    }

    if (readiness?.projectorId && readiness.projectorId !== activeMultimodal.projectorId) {
      throw new AppError('multimodal_not_ready', 'Multimodal runtime is initialized with a different projector.', {
        details: {
          activeModelId: this.state.activeModelId,
          readinessProjectorId: readiness.projectorId,
          runtimeProjectorId: activeMultimodal.projectorId,
          audioInputCount,
        },
      });
    }
  }

  private async releaseActiveMultimodalContext(expected?: {
    modelId?: string;
    context?: LlamaContext;
    activeMultimodalContext?: ActiveMultimodalContext;
  }): Promise<boolean> {
    const activeMultimodal = this.activeMultimodalContext;
    if (!activeMultimodal) {
      return true;
    }

    if (expected?.activeMultimodalContext && activeMultimodal !== expected.activeMultimodalContext) {
      return true;
    }

    if (expected?.modelId && activeMultimodal.modelId !== expected.modelId) {
      return true;
    }

    const context = this.context;
    if (expected?.context && context !== expected.context) {
      if (expected.activeMultimodalContext && activeMultimodal === expected.activeMultimodalContext) {
        this.activeMultimodalContext = null;
      }
      return true;
    }

    if (!context) {
      this.activeMultimodalContext = null;
      return true;
    }

    this.activeMultimodalContext = null;
    try {
      const rawRelease = releaseMultimodalFromContext(context);
      let releaseFailed = false;
      let releaseError: unknown;
      const releaseSettlement = rawRelease.catch((error: unknown) => {
        releaseFailed = true;
        releaseError = error;
      });
      const outcome = await this.waitForUnloadPromise(releaseSettlement, CONTEXT_OPERATION_UNLOAD_DRAIN_TIMEOUT_MS);
      if (outcome === 'timed_out') {
        const timeoutError = this.recordOrphanedContextReleaseTerminalError({
          message: DETACHED_CONTEXT_RELEASE_STILL_OWNED_MESSAGE,
          reason: 'drain_timeout',
          activeModelId: activeMultimodal.modelId,
        });
        // A late settled projector release permits targeted context cleanup, but
        // never global release or B initialization while that native call runs.
        if (this.auxiliaryOperation) {
          this.auxiliaryRestoreError = 'The previous chat model needs an explicit reload after resource cleanup.';
        }
        this.detachCurrentContextAfterTimedOutOperation(activeMultimodal.modelId, timeoutError, {
          drainPromise: rawRelease.catch(() => undefined),
          warningMessage: '[LLMEngine] Multimodal release timed out; retaining detached ownership',
        });
        throw timeoutError;
      }
      // The drain helper reports settlement for both fulfillment and rejection.
      // A settled native failure must preserve projector ownership/diagnostics.
      if (releaseFailed) throw releaseError;
      return true;
    } catch (error) {
      if (this.orphanedContextReleaseError) throw error;
      if (this.context === context && this.state.activeModelId === activeMultimodal.modelId) {
        this.activeMultimodalContext = activeMultimodal;
      }
      if (process.env.NODE_ENV !== 'test') {
        console.warn('[LLMEngine] Failed to release multimodal context', {
          modelId: activeMultimodal.modelId,
          projectorId: activeMultimodal.projectorId,
          ...getPrivacySafeErrorLogDetails(error),
        });
      }
      return false;
    }
  }

  private async releaseActiveContextsAfterFailedInitialize({
    modelId,
    context,
  }: {
    modelId: string;
    context: LlamaContext;
  }): Promise<void> {
    try {
      const didReleaseMultimodal = await this.releaseActiveMultimodalContext({ modelId, context });
      if (!didReleaseMultimodal) {
        console.warn('[LLMEngine] Failed to release active multimodal context after failed initialize', {
          modelId,
        });
      }
    } catch (cleanupError) {
      console.warn('[LLMEngine] Failed to release active multimodal context after failed initialize', {
        modelId,
        ...buildSafeErrorLogDetails(cleanupError),
      });
    }

    await this.releaseNativeContextsConfirmed();
  }

  /** A JS timeout never releases native ownership. Failed cleanup stays blocked. */
  private async releaseNativeContextsConfirmed(context?: LlamaContext): Promise<void> {
    this.assertNoOrphanedContextReleasePending();
    let releaseFailed = false;
    let releaseError: unknown;
    const rawRelease = (context ? releaseLlamaContext(context) : releaseAllLlamaContexts())
      .catch(error => { releaseFailed = true; releaseError = error; });
    const outcome = await this.waitForUnloadPromise(rawRelease, CONTEXT_OPERATION_UNLOAD_DRAIN_TIMEOUT_MS);
    if (outcome === 'timed_out' || releaseFailed) {
      throw this.recordOrphanedContextReleaseTerminalError({
        message: DETACHED_CONTEXT_RELEASE_FAILURE_MESSAGE,
        cause: releaseError,
        reason: 'release_failed',
      });
    }
    this.activeLoraAdapters = [];
    this.uncertainLoraPaths.clear();
  }

  private updateState(newState: EngineState): void {
    if (this.comparisonDiagnosticsOwner && !this.comparisonOperation && !this.auxiliaryOperation
      && newState.activeModelId !== this.comparisonDiagnosticsOwner.modelId) {
      this.comparisonDiagnostics = undefined;
      this.comparisonDiagnosticsOwner = undefined;
    }
    let canPublishReady = true;
    if (this.auxiliaryOperation?.isCurrent) {
      try { canPublishReady = this.auxiliaryOperation.isCurrent(); }
      catch { canPublishReady = false; }
    }
    this.state = {
      ...newState,
      ...(newState.status === EngineStatus.READY && !canPublishReady ? { status: EngineStatus.INITIALIZING } : {}),
      autotuneOwnerModelId: this.autotuneReserved ? this.state.autotuneOwnerModelId ?? null : undefined,
      auxiliaryOperation: this.auxiliaryOperation !== null,
      auxiliaryRestoreError: this.auxiliaryRestoreError,
      diagnostics: this.buildDiagnosticsSnapshot(),
    };
    this.notifyStateListeners();
  }

  private notifyStateListeners(): void {
    this.listeners.forEach((listener) => {
      try {
        listener(this.state);
      } catch (error) {
        // State observers are outside the engine's ownership boundary. A UI
        // listener must not interrupt detach, recovery, or terminal-state
        // transitions after the native owner has already changed.
        if (process.env.NODE_ENV !== 'test') {
          console.warn('[LLMEngine] State listener failed', buildSafeErrorLogDetails(error));
        }
      }
    });
  }

  private resetBackendTelemetry(): void {
    this.activeBackendMode = 'unknown';
    this.activeBackendDevices = [];
    this.activeBackendReasonNoGpu = null;
    this.activeBackendSystemInfo = null;
    this.activeBackendAndroidLib = null;
    this.actualGpuAccelerated = null;
  }

  private resetRuntimeTelemetry(): void {
    this.activeNativeInitParams = null;
    this.resetBackendTelemetry();
    this.recentMultimodalDiagnostics = null;
    this.requestedGpuLayers = null;
    this.requestedBackendPolicy = null;
    this.effectiveBackendPolicy = null;
    this.backendPolicyReasons = [];
    this.backendInitAttemptsSnapshot = [];
    this.initGpuLayers = null;
    this.initDevices = null;
    this.initCacheTypeK = null;
    this.initCacheTypeV = null;
    this.requestedLoadParameters = null;
    this.effectiveLoadParameters = null;
    this.initFlashAttnType = null;
    this.initUseMmap = null;
    this.initUseMlock = null;
    this.initNParallel = null;
    this.initNThreads = null;
    this.initCpuMask = null;
    this.initCpuStrict = null;
    this.initNBatch = null;
    this.initNUbatch = null;
    this.initKvUnified = null;
    this.lastLifecycleEvent = null;
    this.lastLifecycleError = null;
    this.configuredSpeculativeDecoding = null;
    this.activeSpeculativeDecoding = null;
    this.speculativeDecodingFallbackReason = null;
    this.speculativeDraftSizeBytes = null;
    this.speculativeMemorySession = null;
    this.lastCompletionTelemetry = null;
    this.lastGenerationDiagnostics = null;
    this.activePromptStateCachePolicy = null;
  }

  private resolveReportedLoadedGpuLayers(resolvedGpuLayers: number | null): number {
    const normalizedResolvedGpuLayers = typeof resolvedGpuLayers === 'number' && Number.isFinite(resolvedGpuLayers)
      ? Math.max(0, Math.round(resolvedGpuLayers))
      : 0;

    return this.actualGpuAccelerated === true ? normalizedResolvedGpuLayers : 0;
  }

  private hasNpuRuntimeSignal(context: LlamaContext): boolean {
    return hasNpuRuntimeSignalHelper(context);
  }

  private resolveBackendMode(context: LlamaContext): EngineBackendMode {
    return resolveBackendModeHelper(context);
  }

  private captureBackendTelemetry(
    context: LlamaContext,
    initProfile?: ResolvedInferenceProfile | null,
    initGpuLayers?: number | null,
  ): void {
    const devices = Array.isArray(context.devices)
      ? context.devices
          .filter((device): device is string => typeof device === 'string')
          .map((device) => device.trim())
          .filter((device) => device.length > 0)
      : [];
    const reasonNoGPU = typeof context.reasonNoGPU === 'string' ? context.reasonNoGPU.trim() : '';
    const systemInfo = typeof context.systemInfo === 'string' ? context.systemInfo.trim() : '';
    const androidLib = typeof context.androidLib === 'string' ? context.androidLib.trim() : '';

    const resolvedInitGpuLayers = typeof initGpuLayers === 'number' && Number.isFinite(initGpuLayers)
      ? Math.max(0, Math.round(initGpuLayers))
      : null;
    const resolvedProfileLayers = typeof initProfile?.nGpuLayers === 'number' && Number.isFinite(initProfile.nGpuLayers)
      ? Math.max(0, Math.round(initProfile.nGpuLayers))
      : 0;
    const resolvedProfileBackendMode: EngineBackendMode | null = initProfile?.backendMode === 'cpu'
      ? 'cpu'
      : initProfile?.backendMode === 'gpu'
        ? 'gpu'
        : initProfile?.backendMode === 'npu'
          ? 'npu'
          : null;
    const telemetry = resolveBackendTelemetry({
      context,
      initProfileBackendMode: resolvedProfileBackendMode,
      resolvedInitGpuLayers,
      resolvedProfileLayers,
    });

    this.activeBackendMode = telemetry.activeBackendMode;
    this.actualGpuAccelerated = telemetry.actualGpuAccelerated;
    this.activeBackendDevices = devices
      .slice(0, MAX_PRIVACY_SAFE_DEVICE_COUNT)
      .map(() => telemetry.activeBackendMode);
    this.activeBackendReasonNoGpu = reasonNoGPU.length > 0
      ? classifyModelInitFailure(reasonNoGPU, isProbableMemoryFailure(reasonNoGPU))
      : null;
    this.activeBackendSystemInfo = systemInfo.length > 0 ? 'available' : null;
    this.activeBackendAndroidLib = androidLib.length > 0 ? 'available' : null;
  }

  /**
   * Helper to calculate if model fits in RAM.
   */
  public async fitsInRam(modelSize: number): Promise<MemoryFitResult> {
    let totalMemoryBytes: number | null = null;
    try {
      totalMemoryBytes = await DeviceInfo.getTotalMemory();
    } catch (error) {
      console.warn('[LLMEngine] Failed to resolve total device memory for fit estimate', buildSafeErrorLogDetails(error));
    }

    // This is a cheap UI-facing estimate: it must never depend on live "available memory" snapshots.
    return estimateAccurateMemoryFit({
      input: {
        modelSizeBytes: modelSize,
        metadataTrust: 'unknown',
        runtimeParams: {},
      },
      totalMemoryBytes,
    });
  }

  private async runExclusiveOperation<T>(operation: () => Promise<T>): Promise<T> {
    this.exclusiveOperationCount += 1;
    const previousOperation = this.operationQueue;
    let releaseQueue: () => void = () => undefined;

    this.operationQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });

    await previousOperation.catch(() => undefined);

    try {
      return await operation();
    } finally {
      this.exclusiveOperationCount -= 1;
      releaseQueue();
    }
  }

  private async initializeModel(
    modelId: string,
    localPath: string,
    modelMaxContextTokens?: number,
    modelSizeBytes?: number | null,
    allowUnsafeMemoryLoad = false,
    resolvedLoadParams?: ModelLoadParameters,
    preferLastWorkingProfile = false,
    recentUnloadReclaim: ModelUnloadReclaimEstimate | null = null,
    fallbackDownloadMarker: number | null = null,
    resolvedArtifactInfo: ResolvedModelArtifactInfo | null = null,
    projectorResolutionOperationCache: ProjectorResolutionOperationCache = new Map(),
    retryBlockedCapabilityProbes = false,
  ): Promise<void> {
    const initTotalSpan = performanceMonitor.startSpan('model.init.total', { modelId });
    let initTotalOutcome: 'success' | 'error' = 'error';
    const isDev = typeof __DEV__ !== 'undefined' && __DEV__;
    let nativeLogCount = 0;
    let nativeLogListener: { remove: () => void } | null = null;
    let didEnableNativeLogs = false;
    let initDiagnostics: Record<string, unknown> | null = null;
    let gpuInitError: unknown | null = null;
    let cpuInitError: unknown | null = null;
    const shouldBridgeNativeLogs = (
      isDev
      && process.env.NODE_ENV !== 'test'
      && process.env.EXPO_PUBLIC_LLAMA_NATIVE_LOGS === '1'
    );

    try {
      this.lastModelLoadError = null;
      this.lastModelLoadErrorScope = null;
      this.isUnloading = false;
      this.activeCalibrationSession = null;
      this.activeMemoryEstimate = null;
      this.loadedArtifactIdentity = null;
      this.safeModeLoadLimits = null;
      this.resetRuntimeTelemetry();
      this.updateState({
        status: EngineStatus.INITIALIZING,
        activeModelId: modelId,
        loadProgress: 0,
        lastError: undefined,
      });

      const resolvedArtifact = resolvedArtifactInfo ?? (await resolveModelFilePathOrThrow({ modelId, localPath }));
      const { modelPath, fileInfo } = resolvedArtifact;
      const loadedArtifactIdentity = this.buildLoadedModelArtifactIdentity({
        localPath,
        resolvedArtifactInfo: resolvedArtifact,
        fallbackDownloadMarker,
      });

      const loadParams = resolvedLoadParams ?? getModelLoadParametersForModel(modelId);
      const advancedLoadParams = sanitizeAdvancedLoadParameters(loadParams);
      const modelAtLoadStart = registry.getModel(modelId);
      const resolvedLora = modelAtLoadStart
        ? await resolveLoraProfileForLoad(modelAtLoadStart, advancedLoadParams.loraAdapters)
        : { adapters: [], sizeBytes: 0, profile: [] };
      if (advancedLoadParams.loraAdapters !== undefined) advancedLoadParams.loraAdapters = resolvedLora.profile;
      let allocationIdentity = getOptionalAdvancedLoadProfileIdentity(advancedLoadParams);
      const loraSizeBytes = resolvedLora.sizeBytes;
      const rawSystemMemorySnapshot = recentUnloadReclaim?.afterUnloadSnapshot
        ?? await getFreshMemorySnapshot(recentUnloadReclaim ? 0 : 1500).catch(() => null);
      const systemMemorySnapshot = this.withRecentUnloadReclaimableBudget(
        rawSystemMemorySnapshot,
        recentUnloadReclaim,
      );
      const lowMemorySignal = systemMemorySnapshot?.lowMemory
        ?? hardwareListenerService.getCurrentStatus().isLowMemory;
      const observedRawBudgetBytes = this.resolveObservedRawBudgetBytes(rawSystemMemorySnapshot);
      let totalMemoryBytes: number | null = null;
      try {
        totalMemoryBytes = await DeviceInfo.getTotalMemory();
      } catch (error) {
        console.warn('[LLMEngine] Failed to resolve total device memory', buildSafeErrorLogDetails(error));
      }

      const resolvedTotalMemoryBytes = systemMemorySnapshot?.totalBytes ?? totalMemoryBytes;
      const deviceModelForInitFailureIdentity = getDeviceModelForInitFailureIdentity();
      const deviceAbisForInitFailureIdentity = await getDeviceAbisForInitFailureIdentity();
      const osBuildIdForInitFailureIdentity = await getOsBuildIdForInitFailureIdentity();
      const llamaRuntimeBuildInfo = getLlamaBuildInfo();
      const nativeRuntimeBuildForInitFailureIdentity = buildNativeRuntimeIdentity(llamaRuntimeBuildInfo);
      const resolvedModelSizeBytes = typeof fileInfo.size === 'number' ? fileInfo.size : modelSizeBytes ?? null;
      const kvCacheAvailableBudgetBytes = systemMemorySnapshot ? resolveConservativeAvailableMemoryBudget(systemMemorySnapshot) : null;
      let { cacheTypeK, cacheTypeV } = resolveKvCacheTypes({
        kvCacheType: loadParams.kvCacheType,
        cacheTypeK: advancedLoadParams.cacheTypeK,
        cacheTypeV: advancedLoadParams.cacheTypeV,
        requestedContextTokens: loadParams.contextSize,
        totalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number' && Number.isFinite(resolvedTotalMemoryBytes) && resolvedTotalMemoryBytes > 0
          ? resolvedTotalMemoryBytes
          : null,
        availableBudgetBytes: kvCacheAvailableBudgetBytes,
      });

      const resolveEffectiveFlashAttnType = (value: 'auto' | 'on' | 'off', layers: number): 'auto' | 'on' | 'off' => {
        const base = layers > 0 ? value : 'off';
        return cacheTypeV !== 'f16' && cacheTypeV !== 'f32' && base === 'off'
          ? 'auto'
          : base;
      };
      let memoryFit: MemoryFitResult | null = null;
      let safeLoadProfile: { contextTokens: number; gpuLayers: number } | null = null;
      let safeMemoryFit: MemoryFitResult | null = null;
      let shouldAutoUseSafeLoadProfile = false;
      let shouldUseSafeLoadProfile = false;
      let finalContextSize = DEFAULT_CONTEXT_SIZE;
      let gpuLayers = 0;
      let shouldUseLowMemoryContextParams = false;
      let validateSafeLoadBudgetOrThrow: ((input: {
        predictedFitForLoad: MemoryFitResult | null;
        requestedMemoryFit: MemoryFitResult | null;
      }) => { unsafeMemoryBypassedHardBlock: boolean }) | null = null;

      let modelInfo: Record<string, unknown> | null = null;
      try {
        modelInfo = await loadLlamaModelInfo(modelPath);
      } catch (error) {
        if (process.env.NODE_ENV !== 'test') {
          console.warn('[LLMEngine] Failed to read GGUF metadata', buildSafeErrorLogDetails(error));
        }
      }

      const rejectDecisionOnly = (): never => {
        // A metadata read or native init can outlive a registry update. Never
        // attach a negative capability to a replacement file or an unverified download.
        try {
          const current = registry.getModel(modelId);
          const decisionOnly = modelAtLoadStart && getNativeDecisionOnlyMarker(modelAtLoadStart);
          if (decisionOnly && current?.localPath === localPath && modelAtLoadStart?.localPath === localPath
            && current.size === fileInfo.size && current.downloadedAt === modelAtLoadStart.downloadedAt
            && getNativeDecisionOnlyMarker(current)?.fileIdentity === decisionOnly.fileIdentity) {
            registry.updateModel({ ...current, decisionOnly });
          }
        } catch (error) {
          if (process.env.NODE_ENV !== 'test') {
            console.warn('[LLMEngine] Failed to record model incompatibility', buildSafeErrorLogDetails(error));
          }
        }
        throw new AppError('model_incompatible', 'This model cannot generate text.');
      };
      if (getDecisionOnlyGguf(modelInfo)) rejectDecisionOnly();
      const ggufArchitecture = getModelInfoString(modelInfo, 'general.architecture')?.toLowerCase() ?? null;
      const ggufType = getModelInfoString(modelInfo, 'general.type')?.toLowerCase() ?? null;
      if (getAdapterGguf(modelInfo)) {
        throw new AppError('model_incompatible', 'An adapter requires a separate base model.');
      }
      if (ggufType === 'mmproj' || ggufArchitecture === 'clip') {
        // mmproj/CLIP projector GGUFs need a separate multimodal lifecycle. Never load them as
        // the primary language model context.
        throw new AppError(
          'model_incompatible',
          'CLIP projector models (mmproj) cannot be used as the main model. Download the base language model GGUF instead.',
          {
            details: {
              modelId,
              ggufType,
              ggufArchitecture,
            },
          },
        );
      }

      initDiagnostics = {
        modelId,
        llamaRnBuild: llamaRuntimeBuildInfo,
        fileSizeBytes: typeof fileInfo.size === 'number' ? fileInfo.size : null,
        totalMemoryBytes: resolvedTotalMemoryBytes,
        hasSystemMemorySnapshot: systemMemorySnapshot !== null,
        lowMemorySignal: systemMemorySnapshot?.lowMemory ?? hardwareListenerService.getCurrentStatus().isLowMemory,
        requestedModelSizeBytes: resolvedModelSizeBytes,
        recentUnloadReclaim: this.summarizeRecentUnloadReclaim(recentUnloadReclaim),
        ggufInfo: {
          architecture: ggufArchitecture,
          type: ggufType,
        },
        loadParams: { ...loadParams, loraAdapters: undefined },
      };

      const cachedModel = registry.getModel(modelId);
      const configuredSpeculativeDecoding = cachedModel
        ? resolveSpeculativeDecodingWithEnabledOverride(cachedModel, loadParams.mtpEnabled)
        : undefined;
      assertAdvancedLoadParameterCombinations(advancedLoadParams, configuredSpeculativeDecoding?.enabled);
      if (configuredSpeculativeDecoding && advancedLoadParams.specDraftNMax !== undefined) {
        configuredSpeculativeDecoding.maxDraftTokens = advancedLoadParams.specDraftNMax;
      }
      this.configuredSpeculativeDecoding = configuredSpeculativeDecoding
        ? { ...configuredSpeculativeDecoding }
        : null;
      this.speculativeMemorySession = configuredSpeculativeDecoding?.enabled === true
        ? {
            modelId,
            beforeLoadSnapshot: systemMemorySnapshot,
            afterModelInitSnapshot: null,
            afterFirstTokenSnapshot: null,
          }
        : null;
      let speculativeDecodingForLoad: ModelSpeculativeDecodingConfig | null =
        configuredSpeculativeDecoding?.enabled === true
          ? { ...configuredSpeculativeDecoding }
          : null;
      let speculativeDraftPath: string | undefined;
      let speculativeDraftCacheTypeK = advancedLoadParams.specDraftCacheTypeK ?? 'f16';
      let speculativeDraftCacheTypeV = advancedLoadParams.specDraftCacheTypeV ?? 'f16';
      let draftProfile: EstimatorInput | null = null;
      let draftAdmissionBytes = 0;
      const draftGpuLayersFor = (layers: number) => {
        const limit = advancedLoadParams.specDraftNGpuLayers;
        const target = Math.max(0, Math.round(layers));
        return limit === undefined || limit === -1 ? target : Math.max(0, Math.min(target, limit));
      };
      const configuredDraftArtifact = cachedModel && speculativeDecodingForLoad?.mode === 'draft_model'
        ? getConfiguredMtpDraftArtifact(cachedModel)
        : undefined;
      let speculativeDraftSizeBytes: number | null = typeof configuredDraftArtifact?.sizeBytes === 'number'
        && Number.isFinite(configuredDraftArtifact.sizeBytes)
        && configuredDraftArtifact.sizeBytes > 0
        ? Math.round(configuredDraftArtifact.sizeBytes)
        : null;
      let speculativeDraftDownloadMarker: string | null = null;
      this.speculativeDraftSizeBytes = speculativeDraftSizeBytes;
      if (speculativeDecodingForLoad?.mode === 'draft_model' && cachedModel) {
        const draftArtifact = configuredDraftArtifact;
        if (!draftArtifact) {
          this.speculativeDecodingFallbackReason = 'configured_draft_artifact_missing';
          speculativeDecodingForLoad = null;
        } else {
          try {
            const resolvedDraft = await resolveCompanionModelFilePathOrThrow({
              modelId,
              artifact: draftArtifact,
            });
            // A restore makes the f16 defaults explicit. Both paths need the same draft allocation.
            const draftMetadata = await loadLlamaModelInfo(resolvedDraft.artifactPath);
            const { headDimK } = resolveKvCacheHeadDims(draftMetadata);
            if (speculativeDraftCacheTypeK !== 'f16' && speculativeDraftCacheTypeK !== 'f32'
              && (headDimK === null || headDimK % 32 !== 0)) {
              speculativeDraftCacheTypeK = 'f16';
            }
            // Quantized draft V requires FA; this runtime does not expose a draft FA policy.
            if (speculativeDraftCacheTypeV !== 'f16' && speculativeDraftCacheTypeV !== 'f32') speculativeDraftCacheTypeV = 'f16';
            speculativeDraftSizeBytes = typeof resolvedDraft.fileInfo.size === 'number'
              && Number.isFinite(resolvedDraft.fileInfo.size)
              && resolvedDraft.fileInfo.size > 0
              ? Math.round(resolvedDraft.fileInfo.size)
              : draftArtifact.sizeBytes;
            const draftContext = typeof modelMaxContextTokens === 'number' && modelMaxContextTokens > 0
              ? Math.min(loadParams.contextSize, modelMaxContextTokens)
              : loadParams.contextSize;
            draftProfile = {
              modelSizeBytes: speculativeDraftSizeBytes,
              verifiedFileSizeBytes: resolvedDraft.fileInfo.size ?? undefined,
              metadataTrust: 'verified_local', ggufMetadata: draftMetadata,
              runtimeParams: {
                contextTokens: draftContext,
                gpuLayers: draftGpuLayersFor(loadParams.backendPolicy === 'cpu' ? 0 : loadParams.gpuLayers ?? 0),
                cacheTypeK: speculativeDraftCacheTypeK, cacheTypeV: speculativeDraftCacheTypeV,
              },
            };
            const { breakdown } = estimateAccurateMemoryFit({ input: draftProfile, totalMemoryBytes: resolvedTotalMemoryBytes });
            if (breakdown.weightsBytes <= 0 || breakdown.safetyMarginBytes <= 0) throw new Error('Draft allocation is unknown');
            draftAdmissionBytes = estimateResidentBytes(breakdown) + breakdown.safetyMarginBytes;
            speculativeDraftPath = resolvedDraft.artifactPath;
            speculativeDraftDownloadMarker = this.resolvePersistedCompanionDownloadMarker({
              modificationTime: resolvedDraft.fileInfo.modificationTime,
              integrity: draftArtifact.integrity,
              updatedAt: draftArtifact.updatedAt,
              metadataParts: [
                draftArtifact.hfRevision,
                draftArtifact.remoteFileName,
                draftArtifact.id,
              ],
            });
            this.speculativeDraftSizeBytes = speculativeDraftSizeBytes;
          } catch (error) {
            this.speculativeDecodingFallbackReason = 'draft_artifact_unavailable';
            speculativeDecodingForLoad = null;
            speculativeDraftSizeBytes = null;
            speculativeDraftDownloadMarker = null;
            this.speculativeDraftSizeBytes = null;
            console.warn('[LLMEngine] Gemma MTP draft is unavailable; loading the base model without speculative decoding', {
              modelId,
              artifactKind: 'speculative_draft',
              ...buildSafeErrorLogDetails(error),
            });
          }
        }
      }
      initDiagnostics = {
        ...initDiagnostics,
        speculativeDecoding: {
          requested: configuredSpeculativeDecoding?.enabled === true,
          mode: configuredSpeculativeDecoding?.mode ?? null,
          draftArtifactReady: speculativeDraftPath !== undefined,
          maxDraftTokens: configuredSpeculativeDecoding?.maxDraftTokens ?? null,
          fallbackReason: this.speculativeDecodingFallbackReason,
        },
      };
      const loadTimeProjectorMemory = await this.resolveLoadTimeProjectorMemoryInfo(
        cachedModel,
        projectorResolutionOperationCache,
      );
      const loadTimeProjectorSizeBytes = loadTimeProjectorMemory?.memoryFitSizeBytes;
      let loadTimeCompanionSizeBytes = (loadTimeProjectorSizeBytes ?? 0)
        + (speculativeDecodingForLoad?.mode === 'draft_model' ? draftAdmissionBytes : 0);
      const hasLoadTimeMmproj = loadTimeProjectorMemory !== null;
      const shouldDisableContextShiftForMultimodal = hasLoadTimeMmproj;
      const ggufMetadata = modelInfo !== null || cachedModel?.gguf
        ? {
          ...(cachedModel?.gguf ?? {}),
          ...(modelInfo ?? {}),
        }
        : undefined;

      // KV cache quantization is experimental in llama.cpp and can crash llama.rn when the native
      // context fails to initialize (llama.rn currently checks for a loaded model but may
      // dereference a null context pointer). Guard against known init-time incompatibilities.
      //
      // In particular, quantized KV cache types require the per-head key/value dimensions to be
      // divisible by the quantization block size.
      if ((cacheTypeK !== 'f16' && cacheTypeK !== 'f32') || (cacheTypeV !== 'f16' && cacheTypeV !== 'f32')) {
        const { headDimK, headDimV } = resolveKvCacheHeadDims(ggufMetadata as unknown as Record<string, unknown> | undefined);
        const quantBlockSize = 32;
        const quantizedK = cacheTypeK !== 'f16' && cacheTypeK !== 'f32';
        const quantizedV = cacheTypeV !== 'f16' && cacheTypeV !== 'f32';
        const missingK = quantizedK && headDimK === null;
        const missingV = quantizedV && headDimV === null;
        const incompatibleK = quantizedK && headDimK !== null && headDimK % quantBlockSize !== 0;
        const incompatibleV = quantizedV && headDimV !== null && headDimV % quantBlockSize !== 0;
        const shouldFallback = missingK || missingV || incompatibleK || incompatibleV;

        if (shouldFallback) {
          const previous = { cacheTypeK, cacheTypeV };
          cacheTypeK = 'f16';
          cacheTypeV = 'f16';

          if (initDiagnostics) {
            initDiagnostics = {
              ...initDiagnostics,
              kvCacheCompatibilityFallback: {
                previous,
                resolved: { cacheTypeK, cacheTypeV },
                headDimK,
                headDimV,
                quantBlockSize,
                missingK,
                missingV,
                incompatibleK,
                incompatibleV,
              },
            };
          }

           if (process.env.NODE_ENV !== 'test') {
             console.warn('[LLMEngine] KV cache quantization is incompatible with this model; falling back to f16', {
               modelId,
               previous,
               resolved: { cacheTypeK, cacheTypeV },
               headDimK,
               headDimV,
               quantBlockSize,
               missingK,
               missingV,
               incompatibleK,
               incompatibleV,
             });
           }
         }
       }
      const verifiedFileSizeBytes = typeof fileInfo.size === 'number' && Number.isFinite(fileInfo.size) && fileInfo.size > 0
        ? Math.round(fileInfo.size)
        : null;
      const stableCapability = cachedModel
        ? this.ensurePersistedCapabilitySnapshot(cachedModel, {
          gguf: ggufMetadata as ModelMetadata['gguf'],
          metadataTrust: modelInfo !== null ? 'verified_local' : cachedModel.metadataTrust,
          size: verifiedFileSizeBytes ?? cachedModel.size,
        })
        : null;
      const baseLoadProfileModelSizeBytes = verifiedFileSizeBytes ?? resolvedModelSizeBytes;
      allocationIdentity = getEffectiveAdvancedLoadProfileIdentity(advancedLoadParams, {
        ...advancedLoadParams, cacheTypeK, cacheTypeV,
        specDraftCacheTypeK: speculativeDraftCacheTypeK,
        specDraftCacheTypeV: speculativeDraftCacheTypeV,
      });

      const allocationIdentityForBuffers = (noExtraBufts: boolean) => getEffectiveAdvancedLoadProfileIdentity(
        advancedLoadParams, {
          ...advancedLoadParams, cacheTypeK, cacheTypeV,
          specDraftCacheTypeK: speculativeDraftCacheTypeK,
          specDraftCacheTypeV: speculativeDraftCacheTypeV,
          noExtraBufts,
        },
      );

      const lastGoodProfile = preferLastWorkingProfile
        ? readLastGoodInferenceProfile({
            allocationIdentity,
            modelId,
            contextSize: loadParams.contextSize,
            kvCacheType: loadParams.kvCacheType,
            modelFileSizeBytes: verifiedFileSizeBytes,
            modelSha256: cachedModel?.sha256,
          })
        : null;

      // Do not override user settings with last-good. Last-good is used only to reorder
      // already-safe init candidates later (crash recovery / warmup).
      const selectedBackendDevices = Array.isArray(loadParams.selectedBackendDevices) && loadParams.selectedBackendDevices.length > 0
        ? loadParams.selectedBackendDevices
        : null;
      const requestedUseMmap = typeof loadParams.useMmap === 'boolean' ? loadParams.useMmap : true;
      const requestedUseMlock = typeof loadParams.useMlock === 'boolean' ? loadParams.useMlock : false;
      const requestedFlashAttention = loadParams.flashAttention === 'on' || loadParams.flashAttention === 'off'
        ? loadParams.flashAttention
        : 'auto';
      const requestedCpuThreads = typeof loadParams.cpuThreads === 'number' && Number.isFinite(loadParams.cpuThreads) && loadParams.cpuThreads > 0
        ? Math.max(1, Math.round(loadParams.cpuThreads))
        : undefined;
      const requestedCpuMask = typeof loadParams.cpuMask === 'string' && loadParams.cpuMask.trim().length > 0
        ? loadParams.cpuMask.trim()
        : undefined;
      const requestedCpuStrict = typeof loadParams.cpuStrict === 'boolean' ? loadParams.cpuStrict : undefined;
      const requestedKvUnified = typeof loadParams.kvUnified === 'boolean' ? loadParams.kvUnified : undefined;
      const configuredBatchParams = typeof loadParams.nBatch === 'number'
        && Number.isFinite(loadParams.nBatch)
        && loadParams.nBatch > 0
        && typeof loadParams.nUbatch === 'number'
        && Number.isFinite(loadParams.nUbatch)
        && loadParams.nUbatch > 0
        ? {
            nBatch: Math.max(1, Math.round(loadParams.nBatch)),
            nUbatch: Math.max(1, Math.round(loadParams.nUbatch)),
          }
        : null;

      const requestedBackendPolicy = loadParams.backendPolicy;

      const explicitGpuLayers = typeof loadParams.gpuLayers === 'number'
        && Number.isFinite(loadParams.gpuLayers)
        && loadParams.gpuLayers >= 0
        ? Math.round(loadParams.gpuLayers)
        : null;
      const metadataTrustForEstimator = modelInfo !== null
        ? 'verified_local' as const
        : cachedModel?.metadataTrust ?? 'unknown';
      const resolveRequestedLoadPlan = (companionSizeBytes: number): {
        requestedGpuLayers: number;
        resolvedContextSize: number;
        requestedCalibrationKey: string | null;
        requestedEstimatorInput: EstimatorInput;
      } => {
        const loadProfileModelSizeBytes = typeof baseLoadProfileModelSizeBytes === 'number'
          && Number.isFinite(baseLoadProfileModelSizeBytes)
          && baseLoadProfileModelSizeBytes > 0
          ? baseLoadProfileModelSizeBytes + companionSizeBytes
            + loraSizeBytes
          : baseLoadProfileModelSizeBytes;
        const { recommendedGpuLayers, gpuLayersCeiling } = this.resolveRecommendedLoadProfile({
          totalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number'
            && Number.isFinite(resolvedTotalMemoryBytes)
            && resolvedTotalMemoryBytes > 0
            ? resolvedTotalMemoryBytes
            : null,
          systemMemorySnapshot,
          modelSizeBytes: loadProfileModelSizeBytes,
          ggufMetadata,
          modelLayerCount: stableCapability?.modelLayerCount,
          gpuLayersCeilingOverride: stableCapability?.gpuLayersCeiling,
        });
        const requestedGpuLayersCandidate = requestedBackendPolicy === 'cpu'
          ? 0
          : explicitGpuLayers !== null
            ? explicitGpuLayers
            : recommendedGpuLayers;
        const requestedGpuLayers = Math.max(
          0,
          Math.min(gpuLayersCeiling, Math.round(requestedGpuLayersCandidate)),
        );
        const resolvedContextSize = resolveContextWindowCeiling({
          modelMaxContextTokens,
          totalMemoryBytes: resolvedTotalMemoryBytes,
          appMaxContextTokens: loadParams.contextSize,
          input: {
            modelSizeBytes: resolvedModelSizeBytes,
            loraSizeBytes,
            verifiedFileSizeBytes: verifiedFileSizeBytes ?? undefined,
            ...(companionSizeBytes > 0 ? { multimodalSizeBytes: companionSizeBytes } : null),
            metadataTrust: metadataTrustForEstimator,
            ggufMetadata,
            runtimeParams: {
              gpuLayers: requestedGpuLayers,
              cacheTypeK,
              cacheTypeV,
              useMmap: requestedUseMmap,
            },
            snapshot: systemMemorySnapshot ?? undefined,
          },
        });
        const requestedCalibrationKey = verifiedFileSizeBytes !== null
          ? this.buildCalibrationKeyString({
            allocationIdentity,
            ggufMetadata,
            verifiedFileSizeBytes,
            contextTokens: resolvedContextSize,
            gpuLayers: requestedGpuLayers,
            cacheTypeK,
            cacheTypeV,
            useMmap: requestedUseMmap,
            hasMmproj: hasLoadTimeMmproj,
            nBatch: configuredBatchParams?.nBatch,
            nUbatch: configuredBatchParams?.nUbatch,
          })
          : null;
        const requestedCalibrationRecord = requestedCalibrationKey
          ? registry.getCalibrationRecord(requestedCalibrationKey)
          : undefined;
        const requestedEstimatorInput: EstimatorInput = {
          loraSizeBytes,
          modelSizeBytes: resolvedModelSizeBytes,
          verifiedFileSizeBytes: verifiedFileSizeBytes ?? undefined,
          ...(companionSizeBytes > 0 ? { multimodalSizeBytes: companionSizeBytes } : null),
          metadataTrust: metadataTrustForEstimator,
          ggufMetadata,
          runtimeParams: {
            contextTokens: resolvedContextSize,
            gpuLayers: requestedGpuLayers,
            cacheTypeK,
            cacheTypeV,
            useMmap: requestedUseMmap,
            ...(configuredBatchParams
              ? {
                  nBatch: configuredBatchParams.nBatch,
                  nUbatch: configuredBatchParams.nUbatch,
                }
              : null),
          },
          snapshot: systemMemorySnapshot ?? undefined,
          calibrationRecord: requestedCalibrationRecord,
        };

        return {
          requestedGpuLayers,
          resolvedContextSize,
          requestedCalibrationKey,
          requestedEstimatorInput,
        };
      };
      let {
        requestedGpuLayers,
        resolvedContextSize,
        requestedCalibrationKey,
        requestedEstimatorInput,
      } = resolveRequestedLoadPlan(loadTimeCompanionSizeBytes);

      // Default to the requested load profile. The safe-load policy (if it runs)
      // may override these values.
      finalContextSize = resolvedContextSize;
      gpuLayers = requestedGpuLayers;

      if (typeof resolvedModelSizeBytes === 'number' && Number.isFinite(resolvedModelSizeBytes) && resolvedModelSizeBytes > 0) {
        memoryFit = estimateAccurateMemoryFit({
          input: requestedEstimatorInput,
          totalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number' && Number.isFinite(resolvedTotalMemoryBytes) && resolvedTotalMemoryBytes > 0
            ? resolvedTotalMemoryBytes
            : null,
        });

        if (
          speculativeDecodingForLoad?.mode === 'draft_model'
          && speculativeDraftSizeBytes !== null
          && speculativeDraftSizeBytes > 0
          && memoryFit.requiredBytes > 0
          && (
            !Number.isFinite(memoryFit.effectiveBudgetBytes)
            || memoryFit.effectiveBudgetBytes <= 0
            || memoryFit.requiredBytes > memoryFit.effectiveBudgetBytes
          )
        ) {
          const projectorOnlyCompanionSizeBytes = loadTimeProjectorSizeBytes ?? 0;
          speculativeDecodingForLoad = null;
          this.speculativeDecodingFallbackReason = 'memory_budget';
          loadTimeCompanionSizeBytes = projectorOnlyCompanionSizeBytes;
          ({
            requestedGpuLayers,
            resolvedContextSize,
            requestedCalibrationKey,
            requestedEstimatorInput,
          } = resolveRequestedLoadPlan(loadTimeCompanionSizeBytes));
          finalContextSize = resolvedContextSize;
          gpuLayers = requestedGpuLayers;
          memoryFit = estimateAccurateMemoryFit({
            input: requestedEstimatorInput,
            totalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number'
              && Number.isFinite(resolvedTotalMemoryBytes)
              && resolvedTotalMemoryBytes > 0
              ? resolvedTotalMemoryBytes
              : null,
          });
          initDiagnostics = {
            ...initDiagnostics,
            speculativeDecoding: {
              requested: configuredSpeculativeDecoding?.enabled === true,
              mode: configuredSpeculativeDecoding?.mode ?? null,
              draftArtifactReady: speculativeDraftPath !== undefined,
              maxDraftTokens: configuredSpeculativeDecoding?.maxDraftTokens ?? null,
              fallbackReason: this.speculativeDecodingFallbackReason,
            },
          };
          if (process.env.NODE_ENV !== 'test') {
            console.warn('[LLMEngine] Gemma MTP draft exceeds the safe memory budget; loading the base model without speculative decoding', {
              modelId,
              artifactKind: 'speculative_draft',
            });
          }
        }

        if (initDiagnostics) {
          initDiagnostics = {
            ...initDiagnostics,
            memoryFit,
          };
        }

        const configuredContextCeilingTokens = (
          typeof loadParams.contextSize === 'number'
          && Number.isFinite(loadParams.contextSize)
          && loadParams.contextSize > 0
        )
          ? Math.round(loadParams.contextSize)
          : DEFAULT_CONTEXT_SIZE;
        const modelContextCeilingTokens = (
          typeof modelMaxContextTokens === 'number'
          && Number.isFinite(modelMaxContextTokens)
          && modelMaxContextTokens > 0
        )
          ? Math.round(modelMaxContextTokens)
          : null;

        const safeLoadDecision = resolveSafeLoadPolicyOrThrow({
          modelId,
          allowUnsafeMemoryLoad,
          memoryFit,
          resolvedModelSizeBytes,
          resolvedTotalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number' && Number.isFinite(resolvedTotalMemoryBytes) && resolvedTotalMemoryBytes > 0
            ? resolvedTotalMemoryBytes
            : null,
          systemMemorySnapshot,
          lowMemorySignal,
          resolvedContextSize,
          requestedGpuLayers,
          configuredContextCeilingTokens,
          modelContextCeilingTokens,
          computeSafeProfile: () => this.resolveMaxSafeLoadProfile({
            allocationIdentity: allocationIdentityForBuffers(true),
            loraSizeBytes,
            ggufMetadata,
            resolvedModelSizeBytes,
            verifiedFileSizeBytes,
            metadataTrust: metadataTrustForEstimator,
            totalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number' && Number.isFinite(resolvedTotalMemoryBytes) && resolvedTotalMemoryBytes > 0
              ? resolvedTotalMemoryBytes
              : null,
            systemMemorySnapshot,
            contextCeilingTokens: resolvedContextSize,
            gpuLayersCeiling: requestedGpuLayers,
            cacheTypeK,
            cacheTypeV,
            useMmap: requestedUseMmap,
            ...(loadTimeCompanionSizeBytes > 0 ? { multimodalSizeBytes: loadTimeCompanionSizeBytes } : null),
            hasMmproj: hasLoadTimeMmproj,
            preferGpuLayers: requestedBackendPolicy === 'gpu' || requestedBackendPolicy === 'npu',
          }),
          onHardBlock: (confidence) => this.persistHardBlockedMemoryFit(modelId, confidence),
        });

        safeLoadProfile = safeLoadDecision.safeLoadProfile;
        safeMemoryFit = safeLoadDecision.safeMemoryFit;
        shouldAutoUseSafeLoadProfile = safeLoadDecision.shouldAutoUseSafeLoadProfile;
        shouldUseSafeLoadProfile = safeLoadDecision.shouldUseSafeLoadProfile;
        finalContextSize = safeLoadDecision.finalContextSize;
        gpuLayers = safeLoadDecision.gpuLayers;
        shouldUseLowMemoryContextParams = safeLoadDecision.shouldUseLowMemoryContextParams;
        validateSafeLoadBudgetOrThrow = safeLoadDecision.validateBudgetOrThrow;

        if (shouldAutoUseSafeLoadProfile && initDiagnostics) {
          initDiagnostics = {
            ...initDiagnostics,
            safeLoadProfile,
            safeMemoryFit: safeMemoryFit ?? undefined,
            autoSafeLoadProfile: true,
          };
        }
      }

      this.requestedGpuLayers = requestedGpuLayers;
      // shouldUseLowMemoryContextParams is decided by the safe-load policy.
      // Ordinary loads keep one queued slot. Only the explicit comparison auxiliary phase allocates two.
      const resolvedParallelSlots = 1;
      const lowMemoryBatchParams = this.resolveLowMemoryBatchParams(
        finalContextSize,
        shouldUseLowMemoryContextParams,
      );
      const lowMemoryBatchSize = lowMemoryBatchParams?.nBatch ?? null;
      const lowMemoryMicroBatchSize = lowMemoryBatchParams?.nUbatch ?? null;
      const effectiveBatchParams = shouldUseLowMemoryContextParams && lowMemoryBatchSize !== null && lowMemoryMicroBatchSize !== null
        ? this.resolveMultimodalSafeBatchParams({
            configuredBatchParams: {
              nBatch: lowMemoryBatchSize,
              nUbatch: lowMemoryMicroBatchSize,
            },
            hasLoadTimeMmproj,
            contextTokens: finalContextSize,
          })
        : this.resolveMultimodalSafeBatchParams({
            configuredBatchParams,
            hasLoadTimeMmproj,
            contextTokens: finalContextSize,
          });

      if (process.env.NODE_ENV !== 'test' && memoryFit) {
        const shouldWarnNearLimit = (
          shouldUseSafeLoadProfile
          || memoryFit.decision === 'fits_low_confidence'
          || memoryFit.decision === 'borderline'
          || memoryFit.decision === 'likely_oom'
        );

        if (shouldWarnNearLimit) {
          const overBudgetRatio = memoryFit.effectiveBudgetBytes > 0
            ? memoryFit.requiredBytes / memoryFit.effectiveBudgetBytes
            : null;

          console.warn('[LLMEngine] Loading model near RAM limit', {
            modelId,
            decision: memoryFit.decision,
            confidence: memoryFit.confidence,
            overBudgetRatio,
            allowUnsafeMemoryLoad,
            requestedLoadProfile: {
              contextTokens: resolvedContextSize,
              gpuLayers: requestedGpuLayers,
            },
            effectiveLoadProfile: {
              contextTokens: finalContextSize,
              gpuLayers,
            },
            effectiveContextParams: {
              n_parallel: resolvedParallelSlots,
              ...(effectiveBatchParams
                ? {
                    ...(shouldUseLowMemoryContextParams ? { no_extra_bufts: true } : null),
                    n_batch: effectiveBatchParams.nBatch,
                    n_ubatch: effectiveBatchParams.nUbatch,
                  }
                : null),
              flash_attn_type: (
                resolveEffectiveFlashAttnType(requestedFlashAttention, gpuLayers)
              ),
              use_mmap: requestedUseMmap,
              use_mlock: requestedUseMlock,
              ...(typeof requestedCpuThreads === 'number' ? { n_threads: requestedCpuThreads } : null),
              ...(requestedCpuMask ? { cpu_mask: requestedCpuMask } : null),
              ...(typeof requestedCpuStrict === 'boolean' ? { cpu_strict: requestedCpuStrict } : null),
              ...(typeof requestedKvUnified === 'boolean' ? { kv_unified: requestedKvUnified } : null),
            },
            memoryFit,
            safeLoadProfile: safeLoadProfile ?? undefined,
            safeMemoryFit: safeMemoryFit ?? undefined,
          });
        }
      }
      let calibrationKeyForLoad = verifiedFileSizeBytes !== null
        ? this.buildCalibrationKeyString({
          allocationIdentity: allocationIdentityForBuffers(advancedLoadParams.noExtraBufts === true
            || (shouldUseLowMemoryContextParams && effectiveBatchParams !== null)),
          ggufMetadata,
          verifiedFileSizeBytes,
          contextTokens: finalContextSize,
          gpuLayers,
          cacheTypeK,
          cacheTypeV,
          useMmap: requestedUseMmap,
          hasMmproj: hasLoadTimeMmproj,
          nBatch: effectiveBatchParams?.nBatch,
          nUbatch: effectiveBatchParams?.nUbatch,
        })
        : null;
      let calibrationRecordForLoad = calibrationKeyForLoad
        ? registry.getCalibrationRecord(calibrationKeyForLoad)
        : undefined;
      let predictedFitForLoad = (
        typeof resolvedModelSizeBytes === 'number'
        && Number.isFinite(resolvedModelSizeBytes)
        && resolvedModelSizeBytes > 0
        && calibrationKeyForLoad
        && (
          shouldUseSafeLoadProfile
          || calibrationKeyForLoad !== requestedCalibrationKey
        )
      )
        ? estimateAccurateMemoryFit({
          input: {
            ...requestedEstimatorInput,
            runtimeParams: {
              ...requestedEstimatorInput.runtimeParams,
              contextTokens: finalContextSize,
              gpuLayers,
              useMmap: requestedUseMmap,
              ...(effectiveBatchParams
                ? {
                    nBatch: effectiveBatchParams.nBatch,
                    nUbatch: effectiveBatchParams.nUbatch,
                  }
                : null),
            },
            calibrationRecord: calibrationRecordForLoad,
          },
          totalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number' && Number.isFinite(resolvedTotalMemoryBytes) && resolvedTotalMemoryBytes > 0
            ? resolvedTotalMemoryBytes
            : null,
        })
        : memoryFit;
      let resolvedGpuLayers = gpuLayers;
      const safeLoadValidation = validateSafeLoadBudgetOrThrow
        ? validateSafeLoadBudgetOrThrow({
            predictedFitForLoad: predictedFitForLoad ?? memoryFit,
            requestedMemoryFit: memoryFit,
          })
        : { unsafeMemoryBypassedHardBlock: false };

      if (safeLoadValidation.unsafeMemoryBypassedHardBlock && initDiagnostics) {
        initDiagnostics = {
          ...initDiagnostics,
          unsafeMemoryBypassedHardBlock: true,
        };
      }

       if (initDiagnostics) {
         initDiagnostics = {
           ...initDiagnostics,
           resolvedContextSize: finalContextSize,
           requestedGpuLayers,
           resolvedGpuLayers: gpuLayers,
           didUseSafeLoadProfile: shouldUseSafeLoadProfile,
         };
       }

       if (shouldBridgeNativeLogs) {
         try {
           nativeLogListener = addNativeLlamaLogListener(() => {
            nativeLogCount = Math.min(MAX_NATIVE_LOG_COUNT, nativeLogCount + 1);
          });
          await toggleNativeLlamaLogs(true);
          didEnableNativeLogs = true;
        } catch (error) {
          console.warn('[LLMEngine] Failed to enable native llama logs', buildSafeErrorLogDetails(error));
        }
      }

      const normalizedBackendPolicy = requestedBackendPolicy && requestedBackendPolicy !== 'auto'
        ? requestedBackendPolicy
        : 'auto';
      const shouldDiscoverBackendCapabilities = gpuLayers > 0 && (
        normalizedBackendPolicy === 'auto'
        || normalizedBackendPolicy === 'npu'
        || normalizedBackendPolicy === 'gpu'
      );
      const backendCapabilities = shouldDiscoverBackendCapabilities
        ? await inferenceBackendService.getCapabilitiesSummary().catch(() => null)
        : null;

      const backendInitAttempts: EngineBackendInitAttempt[] = [];
      const initAttemptGuard = new ModelInitAttemptGuard();
      const profileUsesNoExtraBufts = (profile: InitInferenceProfile): boolean => (
        advancedLoadParams.noExtraBufts === true || (shouldUseLowMemoryContextParams
        && typeof profile.nBatch === 'number'
        && Number.isFinite(profile.nBatch)
        && typeof profile.nUbatch === 'number'
        && Number.isFinite(profile.nUbatch))
      );
      const publishBackendInitAttempts = () => {
        this.backendInitAttemptsSnapshot = backendInitAttempts;
        if (initDiagnostics) {
          initDiagnostics = {
            ...initDiagnostics,
            backendInitAttempts,
          };
        }
      };

      const buildInitAttemptIdentity = (
        profile: InitInferenceProfile,
        layers: number,
        speculativeEnabled: boolean,
        promptStateCachePolicy: PromptStateCachePolicy,
      ): ModelInitAttemptIdentity => ({
        allocationIdentity,
        backendMode: profile.backendMode,
        devices: profile.devices,
        nGpuLayers: Math.max(0, Math.round(layers)),
        nThreads: profile.nThreads,
        cpuMask: profile.cpuMask,
        cpuStrict: profile.cpuStrict,
        flashAttnType: resolveEffectiveFlashAttnType(profile.flashAttnType, layers),
        useMmap: profile.useMmap,
        useMlock: profile.useMlock,
        nBatch: profile.nBatch,
        nUbatch: profile.nUbatch,
        noExtraBufts: profileUsesNoExtraBufts(profile),
        kvUnified: profile.kvUnified,
        nParallel: profile.nParallel,
        contextSize: finalContextSize,
        cacheTypeK,
        cacheTypeV,
        speculativeEnabled,
        stateCacheBudgetMb: promptStateCachePolicy.budgetMb,
        stateCacheMaxCheckpoints: promptStateCachePolicy.maxCheckpoints,
        stateCachePolicyVersion: promptStateCachePolicy.policyVersion,
      });

      const buildPersistentFailureBoundIdentity = (
        profile: InitInferenceProfile,
        layers: number,
        speculativeConfig: ModelSpeculativeDecodingConfig | null,
        promptStateCachePolicy: PromptStateCachePolicy,
      ): ModelInitFailureBoundIdentity => ({
        allocationIdentity,
        modelId,
        modelFileSizeBytes: verifiedFileSizeBytes,
        modelSha256: cachedModel?.downloadIntegrity?.sha256 ?? cachedModel?.sha256,
        modelDownloadMarker: loadedArtifactIdentity.modificationTime
          ?? loadedArtifactIdentity.fallbackDownloadMarker,
        modelVariantId: cachedModel?.activeVariantId,
        modelResolvedFileName: cachedModel?.resolvedFileName,
        modelRevision: cachedModel?.hfRevision,
        deviceModel: deviceModelForInitFailureIdentity,
        deviceAbis: deviceAbisForInitFailureIdentity,
        totalMemoryBytes: resolvedTotalMemoryBytes,
        platform: Platform.OS,
        platformVersion: String(Platform.Version ?? 'unknown'),
        osBuildId: osBuildIdForInitFailureIdentity,
        appVersion: APP_VERSION,
        nativeModuleVersion: getCurrentNativeModuleVersion(),
        nativeRuntimeBuild: nativeRuntimeBuildForInitFailureIdentity,
        backendMode: profile.backendMode,
        devices: profile.devices,
        contextSize: finalContextSize,
        cacheTypeK,
        cacheTypeV,
        nThreads: profile.nThreads,
        cpuMask: profile.cpuMask,
        cpuStrict: profile.cpuStrict,
        flashAttnType: resolveEffectiveFlashAttnType(profile.flashAttnType, layers),
        useMmap: profile.useMmap,
        useMlock: profile.useMlock,
        nBatch: profile.nBatch,
        nUbatch: profile.nUbatch,
        noExtraBufts: profileUsesNoExtraBufts(profile),
        kvUnified: profile.kvUnified,
        nParallel: profile.nParallel,
        stateCacheBudgetMb: promptStateCachePolicy.budgetMb,
        stateCacheMaxCheckpoints: promptStateCachePolicy.maxCheckpoints,
        stateCachePolicyVersion: promptStateCachePolicy.policyVersion,
        projector: loadTimeProjectorMemory
          ? {
              id: loadTimeProjectorMemory.projectorId,
              sizeBytes: loadTimeProjectorMemory.sizeBytes,
              sha256: loadTimeProjectorMemory.sha256,
              downloadMarker: loadTimeProjectorMemory.downloadMarker,
            }
          : null,
        speculative: speculativeConfig
          ? {
              mode: speculativeConfig.mode,
              maxDraftTokens: speculativeConfig.maxDraftTokens,
              draft: speculativeConfig.mode === 'draft_model' && configuredDraftArtifact
                ? {
                    id: configuredDraftArtifact.id,
                    sizeBytes: speculativeDraftSizeBytes,
                    sha256: configuredDraftArtifact.integrity?.sha256
                      ?? configuredDraftArtifact.sha256,
                    downloadMarker: speculativeDraftDownloadMarker,
                  }
                : null,
            }
          : null,
      });

      const readPersistentFailureBound = (
        identity: ModelInitFailureBoundIdentity,
      ): number | null => {
        try {
          return readModelInitFailureBound(identity)?.oomUpperBoundGpuLayers ?? null;
        } catch {
          performanceMonitor.incrementCounter('model.init.failureBoundReadFailed');
          return null;
        }
      };

      const persistFailureBound = (
        identity: ModelInitFailureBoundIdentity,
        oomUpperBoundGpuLayers: number,
      ): void => {
        try {
          const persisted = recordModelInitFailureBound(identity, oomUpperBoundGpuLayers);
          if (persisted) {
            performanceMonitor.incrementCounter('model.init.failureBoundLearned');
          }
        } catch {
          performanceMonitor.incrementCounter('model.init.failureBoundWriteFailed');
        }
      };

      const reconcileSuccessfulFailureBound = (
        identity: ModelInitFailureBoundIdentity,
        successfulGpuLayers: number,
      ): void => {
        try {
          if (reconcileModelInitFailureBoundSuccess(identity, successfulGpuLayers)) {
            performanceMonitor.incrementCounter('model.init.failureBoundCleared');
          }
        } catch {
          performanceMonitor.incrementCounter('model.init.failureBoundWriteFailed');
        }
      };

      const buildInitAttemptTelemetryBase = (
        profile: InitInferenceProfile,
        layers: number,
        speculativeEnabled: boolean,
        profileSource: EngineModelInitProfileSource,
        promptStateCachePolicy: PromptStateCachePolicy,
      ) => ({
        modelId,
        backendMode: profile.backendMode,
        gpuLayers: Math.max(0, Math.round(layers)),
        deviceCount: Array.isArray(profile.devices)
          ? Math.min(profile.devices.length, MAX_PRIVACY_SAFE_DEVICE_COUNT)
          : 0,
        contextSize: finalContextSize,
        batch: profile.nBatch ?? null,
        ubatch: profile.nUbatch ?? null,
        kvCacheTypeK: cacheTypeK,
        kvCacheTypeV: cacheTypeV,
        speculativeEnabled,
        profileSource,
        stateCacheBudgetMb: promptStateCachePolicy.budgetMb,
        stateCacheMaxCheckpoints: promptStateCachePolicy.maxCheckpoints,
        stateCacheEnabled: promptStateCachePolicy.enabled,
        stateCacheEligibility: promptStateCachePolicy.eligibility,
        stateCachePolicyReason: promptStateCachePolicy.reason,
        stateCachePolicyVersion: promptStateCachePolicy.policyVersion,
        promptStateCacheBytes:
          promptStateCachePolicy.finalMemoryFit?.breakdown.promptStateCacheBytes ?? 0,
        stateCacheArchitecture: promptStateCachePolicy.architecture,
      });

      const createInitAttemptRecord = ({
        profile,
        layers,
        speculativeEnabled,
        profileSource,
        outcome,
        probableOom,
        durationMs,
        failureCategory,
        promptStateCachePolicy,
      }: {
        profile: InitInferenceProfile;
        layers: number;
        speculativeEnabled: boolean;
        profileSource: EngineModelInitProfileSource;
        outcome: EngineBackendInitAttempt['outcome'];
        probableOom: boolean;
        durationMs: number;
        failureCategory?: EngineBackendInitAttempt['failureCategory'];
        promptStateCachePolicy: PromptStateCachePolicy;
      }): EngineBackendInitAttempt => ({
        candidate: profile.backendMode,
        nGpuLayers: Math.max(0, Math.round(layers)),
        ...(Array.isArray(profile.devices) && profile.devices.length > 0
          ? { deviceCount: Math.min(profile.devices.length, MAX_PRIVACY_SAFE_DEVICE_COUNT) }
          : null),
        contextSize: finalContextSize,
        ...(typeof profile.nBatch === 'number' ? { nBatch: Math.round(profile.nBatch) } : null),
        ...(typeof profile.nUbatch === 'number' ? { nUbatch: Math.round(profile.nUbatch) } : null),
        cacheTypeK,
        cacheTypeV,
        stateCacheBudgetMb: promptStateCachePolicy.budgetMb,
        stateCacheMaxCheckpoints: promptStateCachePolicy.maxCheckpoints,
        stateCacheEnabled: promptStateCachePolicy.enabled,
        stateCacheEligibility: promptStateCachePolicy.eligibility,
        stateCachePolicyReason: promptStateCachePolicy.reason,
        stateCachePolicyVersion: promptStateCachePolicy.policyVersion,
        promptStateCacheBytes:
          promptStateCachePolicy.finalMemoryFit?.breakdown.promptStateCacheBytes ?? 0,
        ...(promptStateCachePolicy.architecture
          ? { stateCacheArchitecture: promptStateCachePolicy.architecture }
          : null),
        speculativeEnabled,
        profileSource,
        probableOom,
        durationMs: Math.max(0, durationMs),
        outcome,
        ...(failureCategory ? { failureCategory } : null),
      });

      const recordSkippedInitAttempt = (
        profile: InitInferenceProfile,
        failureCategory: 'backend_unavailable' | 'known_oom_upper_bound' | 'attempt_limit',
        probableOom = false,
        explicitPromptStateCachePolicy?: PromptStateCachePolicy,
      ) => {
        performanceMonitor.incrementCounter('model.init.profileSkipped');
        const speculativeEnabled = speculativeDecodingForLoad !== null;
        const promptStateCachePolicy = explicitPromptStateCachePolicy
          ?? resolvePromptStateCachePolicyForInitProfile(profile, profile.nGpuLayers);
        const attempt = createInitAttemptRecord({
          profile,
          layers: profile.nGpuLayers,
          speculativeEnabled,
          profileSource: profile.profileSource,
          outcome: 'skipped',
          probableOom,
          durationMs: 0,
          failureCategory,
          promptStateCachePolicy,
        });
        backendInitAttempts.push(attempt);
        performanceMonitor.mark('model.init.attempt', {
          ...buildInitAttemptTelemetryBase(
            profile,
            profile.nGpuLayers,
            speculativeEnabled,
            profile.profileSource,
            promptStateCachePolicy,
          ),
          durationMs: 0,
          outcome: 'skipped',
          probableOom,
          failureCategory,
        });
      };

      const estimateMemoryFitForInitProfile = ({
        profile,
        layers,
        stateCacheBudgetMb,
      }: {
        profile: InitInferenceProfile;
        layers: number;
        stateCacheBudgetMb: number;
      }): MemoryFitResult | null => {
        if (
          typeof resolvedModelSizeBytes !== 'number'
          || !Number.isFinite(resolvedModelSizeBytes)
          || resolvedModelSizeBytes <= 0
        ) {
          return null;
        }

        const normalizedLayers = Math.max(0, Math.round(layers));
        const calibrationKey = verifiedFileSizeBytes !== null
          ? this.buildCalibrationKeyString({
              allocationIdentity: allocationIdentityForBuffers(profileUsesNoExtraBufts(profile)),
              ggufMetadata,
              verifiedFileSizeBytes,
              contextTokens: finalContextSize,
              gpuLayers: normalizedLayers,
              cacheTypeK,
              cacheTypeV,
              useMmap: profile.useMmap,
              hasMmproj: hasLoadTimeMmproj,
              stateCacheBudgetMb,
              stateCacheMaxCheckpoints: PROMPT_STATE_CACHE_MAX_CHECKPOINTS,
              stateCachePolicyVersion: PROMPT_STATE_CACHE_POLICY_VERSION,
              nBatch: profile.nBatch,
              nUbatch: profile.nUbatch,
            })
          : null;
        const calibrationRecord = calibrationKey
          ? registry.getCalibrationRecord(calibrationKey)
          : undefined;

        return estimateAccurateMemoryFit({
          input: {
            ...requestedEstimatorInput,
            runtimeParams: {
              ...requestedEstimatorInput.runtimeParams,
              contextTokens: finalContextSize,
              gpuLayers: normalizedLayers,
              useMmap: profile.useMmap,
              stateCacheBudgetMb,
              ...(typeof profile.nBatch === 'number' && typeof profile.nUbatch === 'number'
                ? {
                    nBatch: profile.nBatch,
                    nUbatch: profile.nUbatch,
                  }
                : null),
            },
            calibrationRecord,
          },
          totalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number'
            && Number.isFinite(resolvedTotalMemoryBytes)
            && resolvedTotalMemoryBytes > 0
            ? resolvedTotalMemoryBytes
            : null,
        });
      };

      const resolvePromptStateCachePolicyForInitProfile = (
        profile: InitInferenceProfile,
        layers: number,
      ): PromptStateCachePolicy => {
        const baseMemoryFit = estimateMemoryFitForInitProfile({
          profile,
          layers,
          stateCacheBudgetMb: 0,
        });

        return resolvePromptStateCachePolicy({
          ggufMetadata,
          backendMode: profile.backendMode,
          backendDevices: profile.devices,
          baseMemoryFit,
          lowMemory: lowMemorySignal,
          pressureLevel: systemMemorySnapshot?.pressureLevel ?? null,
          allowAdditionalMemory: !shouldUseSafeLoadProfile
            && !shouldUseLowMemoryContextParams
            && !safeLoadValidation.unsafeMemoryBypassedHardBlock,
          estimateCandidateMemoryFit: (stateCacheBudgetMb) => (
            estimateMemoryFitForInitProfile({
              profile,
              layers,
              stateCacheBudgetMb,
            }) ?? baseMemoryFit!
          ),
        });
      };

      const loadedRuntimeParams = (profile: InitInferenceProfile, layers: number, stateCacheBudgetMb: number) => ({
        ...requestedEstimatorInput.runtimeParams,
        contextTokens: finalContextSize,
        gpuLayers: layers,
        useMmap: profile.useMmap,
        stateCacheBudgetMb,
        nBatch: profile.nBatch,
        nUbatch: profile.nUbatch,
      });

      const applyCalibrationForGpuLayers = (
        nextGpuLayers: number,
        promptStateCachePolicy: PromptStateCachePolicy,
        profile: InitInferenceProfile,
      ) => {
        const normalized = Math.max(0, Math.round(nextGpuLayers));
        resolvedGpuLayers = normalized;
        calibrationKeyForLoad = verifiedFileSizeBytes !== null
          ? this.buildCalibrationKeyString({
              allocationIdentity: allocationIdentityForBuffers(profileUsesNoExtraBufts(profile)),
              ggufMetadata,
              verifiedFileSizeBytes,
              contextTokens: finalContextSize,
              gpuLayers: normalized,
              cacheTypeK,
              cacheTypeV,
              useMmap: profile.useMmap,
              hasMmproj: hasLoadTimeMmproj,
              stateCacheBudgetMb: promptStateCachePolicy.budgetMb,
              stateCacheMaxCheckpoints: promptStateCachePolicy.maxCheckpoints,
              stateCachePolicyVersion: promptStateCachePolicy.policyVersion,
              nBatch: profile.nBatch,
              nUbatch: profile.nUbatch,
            })
          : null;
        calibrationRecordForLoad = calibrationKeyForLoad
          ? registry.getCalibrationRecord(calibrationKeyForLoad)
          : undefined;

        if (
          typeof resolvedModelSizeBytes === 'number'
          && Number.isFinite(resolvedModelSizeBytes)
          && resolvedModelSizeBytes > 0
          && calibrationKeyForLoad
        ) {
          predictedFitForLoad = estimateAccurateMemoryFit({
            input: {
              ...requestedEstimatorInput,
              runtimeParams: loadedRuntimeParams(profile, normalized, promptStateCachePolicy.budgetMb),
              calibrationRecord: calibrationRecordForLoad,
            },
            totalMemoryBytes: typeof resolvedTotalMemoryBytes === 'number' && Number.isFinite(resolvedTotalMemoryBytes) && resolvedTotalMemoryBytes > 0
              ? resolvedTotalMemoryBytes
              : null,
          });
        } else {
          predictedFitForLoad = promptStateCachePolicy.finalMemoryFit ?? memoryFit;
        }
      };

      const initLlamaWithRetry = async (profile: InitInferenceProfile): Promise<{
        context: LlamaContext;
        resolvedGpuLayers: number;
        successfulAttempt: EngineBackendInitAttempt;
        successfulFailureBoundIdentity: ModelInitFailureBoundIdentity;
        promptStateCachePolicy: PromptStateCachePolicy;
      } | null> => {
        const {
          backendMode: candidate,
          devices,
          nGpuLayers,
          nThreads,
          cpuMask,
          cpuStrict,
          flashAttnType,
          useMmap,
          useMlock,
          nBatch,
          nUbatch,
          kvUnified,
          nParallel,
        } = profile;

        const buildOptions = (
          layers: number,
          speculativeConfig: ModelSpeculativeDecodingConfig | null,
          promptStateCachePolicy: PromptStateCachePolicy,
        ): LlamaContextInitParams => {
          // llama.cpp requires Flash Attention when using quantized V cache.
          // Some candidate profiles force flashAttnType='off' (e.g., CPU fallback). When
          // combined with cache_type_v=q8_0/q4_0, llama.cpp returns a null context and
          // llama.rn can crash before surfacing the error.
          const resolvedFlashAttnType = resolveEffectiveFlashAttnType(flashAttnType, layers);
          const nativeAdvanced = buildAdvancedNativeLoadParams(advancedLoadParams);

          return {
            model: modelPath,
            ...(resolvedLora.adapters.length > 0 ? { lora_list: resolvedLora.adapters } : {}),
            ...(nativeAdvanced.rope_freq_base !== undefined ? { rope_freq_base: nativeAdvanced.rope_freq_base } : {}),
            ...(nativeAdvanced.rope_freq_scale !== undefined ? { rope_freq_scale: nativeAdvanced.rope_freq_scale } : {}),
            ...(nativeAdvanced.swa_full !== undefined ? { swa_full: nativeAdvanced.swa_full } : {}),
            ...(nativeAdvanced.n_cpu_moe !== undefined ? { n_cpu_moe: nativeAdvanced.n_cpu_moe } : {}),
            ...(advancedLoadParams.noExtraBufts !== undefined || profileUsesNoExtraBufts(profile)
              ? { no_extra_bufts: profileUsesNoExtraBufts(profile) } : {}),
            state_cache_budget_mb: promptStateCachePolicy.budgetMb,
            state_cache_max_checkpoints: promptStateCachePolicy.maxCheckpoints,
            ...(speculativeConfig
              ? {
                  speculative: {
                    type: 'draft-mtp' as const,
                    n_max: speculativeConfig.maxDraftTokens,
                    ...(advancedLoadParams.specDraftNMin !== undefined ? { n_min: advancedLoadParams.specDraftNMin } : {}),
                    ...(advancedLoadParams.specDraftPMin !== undefined ? { p_min: advancedLoadParams.specDraftPMin } : {}),
                    ...(advancedLoadParams.specDraftPSplit !== undefined ? { p_split: advancedLoadParams.specDraftPSplit } : {}),
                  },
                  ...(speculativeConfig.mode === 'draft_model' && speculativeDraftPath
                    ? {
                        model_draft: speculativeDraftPath,
                        // llama.rn defaults separate draft models to -1 (all GPU layers).
                        // Keep the optional drafter inside the same backend/safe-load plan as
                        // the target model instead of allowing an implicit full offload.
                        spec_draft_n_gpu_layers: draftGpuLayersFor(layers),
                        // Explicit draft cache formats were checked against the draft metadata.
                        spec_draft_cache_type_k: speculativeDraftCacheTypeK,
                        spec_draft_cache_type_v: speculativeDraftCacheTypeV,
                      }
                    : null),
                }
              : null),
            n_ctx: finalContextSize,
            n_gpu_layers: layers,
            n_parallel: nParallel,
            ...(shouldDisableContextShiftForMultimodal ? { ctx_shift: false } : null),
            // llama.rn supports `no_gpu_devices` (iOS-only, deprecated). Prefer controlling
            // acceleration via `n_gpu_layers` and explicit `devices` when needed.
            ...(typeof nThreads === 'number' && Number.isFinite(nThreads) && nThreads > 0
              ? { n_threads: Math.max(1, Math.round(nThreads)) }
              : null),
            ...(typeof cpuMask === 'string' && cpuMask.trim().length > 0
              ? { cpu_mask: cpuMask.trim() }
              : null),
            ...(typeof cpuStrict === 'boolean' ? { cpu_strict: cpuStrict } : null),
            use_mmap: useMmap,
            use_mlock: useMlock,
            cache_type_k: cacheTypeK,
            cache_type_v: cacheTypeV,
            flash_attn_type: resolvedFlashAttnType,
            ...(typeof kvUnified === 'boolean' ? { kv_unified: kvUnified } : null),
            ...(devices ? { devices } : null),
            ...(typeof nBatch === 'number'
            && Number.isFinite(nBatch)
            && typeof nUbatch === 'number'
            && Number.isFinite(nUbatch)
              ? {
                  ...(profileUsesNoExtraBufts(profile) ? { no_extra_bufts: true } : null),
                  n_batch: Math.round(nBatch),
                  n_ubatch: Math.round(nUbatch),
                }
              : null),
          };
        };

        let lastPublishedProgress = 0;
        let lastPublishedProgressAtMs = Date.now();
        const onProgress = (progress: number) => {
          if (
            !Number.isFinite(progress)
            || this.state.status !== EngineStatus.INITIALIZING
            || this.state.activeModelId !== modelId
          ) {
            return;
          }

          const normalizedProgress = Math.max(lastPublishedProgress, Math.min(100, progress));
          const nowMs = Date.now();
          const shouldPublish = normalizedProgress >= 100
            || normalizedProgress - lastPublishedProgress >= MODEL_LOAD_PROGRESS_MIN_PERCENT_DELTA
            || nowMs - lastPublishedProgressAtMs >= MODEL_LOAD_PROGRESS_MAX_PUBLISH_INTERVAL_MS;
          if (!shouldPublish || normalizedProgress === lastPublishedProgress) {
            return;
          }

          lastPublishedProgress = normalizedProgress;
          lastPublishedProgressAtMs = nowMs;
          this.updateState({ ...this.state, loadProgress: normalizedProgress });
        };
        type NativeInitAttemptResult =
          | {
              status: 'success';
              context: LlamaContext;
              attempt: EngineBackendInitAttempt;
              failureBoundIdentity: ModelInitFailureBoundIdentity;
              promptStateCachePolicy: PromptStateCachePolicy;
            }
          | { status: 'skipped'; decision: Exclude<ModelInitAttemptDecision, 'started'> };

        const runNativeInitAttempt = async ({
          layers,
          speculativeConfig,
          profileSource,
          allowBeyondAttemptLimit = false,
        }: {
          layers: number;
          speculativeConfig: ModelSpeculativeDecodingConfig | null;
          profileSource: EngineModelInitProfileSource;
          allowBeyondAttemptLimit?: boolean;
        }): Promise<NativeInitAttemptResult> => {
          const normalizedAttemptLayers = Math.max(0, Math.round(layers));
          const speculativeEnabled = speculativeConfig !== null;
          const promptStateCachePolicy = resolvePromptStateCachePolicyForInitProfile(
            profile,
            normalizedAttemptLayers,
          );
          const identity = buildInitAttemptIdentity(
            profile,
            normalizedAttemptLayers,
            speculativeEnabled,
            promptStateCachePolicy,
          );
          const persistentIdentity = buildPersistentFailureBoundIdentity(
            profile,
            normalizedAttemptLayers,
            speculativeConfig,
            promptStateCachePolicy,
          );
          const shouldUsePersistentFailureBound = normalizedAttemptLayers > 0
            || speculativeEnabled
            || promptStateCachePolicy.enabled;
          if (shouldUsePersistentFailureBound) {
            const persistedUpperBound = readPersistentFailureBound(persistentIdentity);
            if (persistedUpperBound !== null) {
              initAttemptGuard.recordKnownOomUpperBound(identity, persistedUpperBound);
            }
          }
          const decision = initAttemptGuard.tryStart(identity, {
            allowBeyondLimit: allowBeyondAttemptLimit,
          });
          if (decision !== 'started') {
            if (decision === 'duplicate') {
              performanceMonitor.incrementCounter('model.init.profileSkipped');
              performanceMonitor.incrementCounter('model.init.profileDuplicate');
            }
            if (decision === 'known_oom_upper_bound' || decision === 'attempt_limit') {
              recordSkippedInitAttempt(
                { ...profile, nGpuLayers: normalizedAttemptLayers, profileSource },
                decision,
                decision === 'known_oom_upper_bound',
                promptStateCachePolicy,
              );
            }
            if (decision === 'known_oom_upper_bound') {
              performanceMonitor.incrementCounter('model.init.failureBoundSkipped');
            }
            return { status: 'skipped', decision };
          }

          const startedAtMs = Date.now();
          const attemptSpan = performanceMonitor.startSpan(
            'model.init.attempt',
            buildInitAttemptTelemetryBase(
              profile,
              normalizedAttemptLayers,
              speculativeEnabled,
              profileSource,
              promptStateCachePolicy,
            ),
          );
          try {
            this.assertNoOrphanedContextReleasePending();
            this.activeLoraAdapters = resolvedLora.adapters.map(adapter => ({ ...adapter }));
            const nativeInitParams = buildOptions(normalizedAttemptLayers, speculativeConfig, promptStateCachePolicy);
            const context = await this.awaitModelInitWithProgressWatchdog(
              (progressListener) => initLlamaContext(nativeInitParams, progressListener),
              onProgress,
            );
            this.activeNativeInitParams = nativeInitParams;
            if (resolvedLora.adapters.length > 0) {
              const loaded = await context.getLoadedLoraAdapters();
              if (loaded.length !== resolvedLora.adapters.length || loaded.some((item, index) => (
                fileUriToNativePath(item.path) !== fileUriToNativePath(resolvedLora.adapters[index].path)
                || typeof (item.scaled ?? 1) !== 'number'
                || Math.fround(item.scaled ?? 1) !== Math.fround(resolvedLora.adapters[index].scaled)
              ))) throw new AppError('model_load_failed', 'The runtime did not confirm the requested adapter configuration.');
            }
            const durationMs = Math.max(0, Date.now() - startedAtMs);
            const attempt = createInitAttemptRecord({
              profile,
              layers: normalizedAttemptLayers,
              speculativeEnabled,
              profileSource,
              outcome: 'success',
              probableOom: false,
              durationMs,
              promptStateCachePolicy,
            });
            backendInitAttempts.push(attempt);
            attemptSpan.end({
              durationMs,
              outcome: 'success',
              probableOom: false,
            });
            return {
              status: 'success',
              context,
              attempt,
              failureBoundIdentity: persistentIdentity,
              promptStateCachePolicy,
            };
          } catch (error) {
            if (this.isModelInitWatchdogTerminalError(error)) {
              // The engine already entered the terminal restart-required state;
              // do not classify this as a retryable attempt failure.
              throw error;
            }
            const durationMs = Math.max(0, Date.now() - startedAtMs);
            const probableOom = isProbableMemoryFailure(error);
            if (probableOom) {
              initAttemptGuard.recordProbableOom(identity);
              const calibrationKey = verifiedFileSizeBytes !== null
                ? this.buildCalibrationKeyString({
                    allocationIdentity: allocationIdentityForBuffers(profileUsesNoExtraBufts(profile)),
                    ggufMetadata,
                    verifiedFileSizeBytes,
                    contextTokens: finalContextSize,
                    gpuLayers: normalizedAttemptLayers,
                    cacheTypeK,
                    cacheTypeV,
                    useMmap: profile.useMmap,
                    hasMmproj: hasLoadTimeMmproj,
                    stateCacheBudgetMb: promptStateCachePolicy.budgetMb,
                    stateCacheMaxCheckpoints: promptStateCachePolicy.maxCheckpoints,
                    stateCachePolicyVersion: promptStateCachePolicy.policyVersion,
                    nBatch: profile.nBatch,
                    nUbatch: profile.nUbatch,
                  })
                : null;
              // A speculative context can fail because of draft/MTP memory while
              // the same base profile still loads successfully. Keep that proof
              // in the speculative failure-bound identity instead of poisoning
              // the base model's calibration record.
              if (calibrationKey && !speculativeEnabled) {
                this.persistCalibrationFailure({
                  calibrationKey,
                  observedRawBudgetBytes,
                });
              }
              if (shouldUsePersistentFailureBound) {
                persistFailureBound(persistentIdentity, normalizedAttemptLayers);
              }
            }
            const failureCategory = classifyModelInitFailure(error, probableOom);
            const attempt = createInitAttemptRecord({
              profile,
              layers: normalizedAttemptLayers,
              speculativeEnabled,
              profileSource,
              outcome: 'error',
              probableOom,
              durationMs,
              failureCategory,
              promptStateCachePolicy,
            });
            backendInitAttempts.push(attempt);
            attemptSpan.end({
              durationMs,
              outcome: 'error',
              probableOom,
              failureCategory,
            });
            throw error;
          }
        };

        const initOnce = async (
          layers: number,
          profileSource: EngineModelInitProfileSource,
        ): Promise<NativeInitAttemptResult> => {
          const attemptedSpeculativeConfig = speculativeDecodingForLoad;
          if (!attemptedSpeculativeConfig) {
            return runNativeInitAttempt({
              layers,
              speculativeConfig: null,
              profileSource,
            });
          }

          try {
            const speculativeResult = await runNativeInitAttempt({
              layers,
              speculativeConfig: attemptedSpeculativeConfig,
              profileSource,
            });
            if (speculativeResult.status === 'success' || speculativeResult.decision !== 'known_oom_upper_bound') {
              return speculativeResult;
            }

            speculativeDecodingForLoad = null;
            this.speculativeDecodingFallbackReason = 'initialization_failed';
            initDiagnostics = {
              ...initDiagnostics,
              speculativeDecoding: {
                requested: true,
                mode: attemptedSpeculativeConfig.mode,
                draftArtifactReady: speculativeDraftPath !== undefined,
                maxDraftTokens: attemptedSpeculativeConfig.maxDraftTokens,
                fallbackReason: this.speculativeDecodingFallbackReason,
                initializationError: 'known_oom_upper_bound',
              },
            };
            return runNativeInitAttempt({
              layers,
              speculativeConfig: null,
              profileSource: 'speculative_fallback',
            });
          } catch (error) {
            if (this.isModelInitWatchdogTerminalError(error)) {
              // Never release memory out from under a possibly running native
              // init; the terminal state already blocks further loading.
              throw error;
            }
            await this.releaseNativeContextsConfirmed();
            speculativeDecodingForLoad = null;
            this.speculativeDecodingFallbackReason = 'initialization_failed';
            initDiagnostics = {
              ...initDiagnostics,
              speculativeDecoding: {
                requested: true,
                mode: attemptedSpeculativeConfig.mode,
                draftArtifactReady: speculativeDraftPath !== undefined,
                maxDraftTokens: attemptedSpeculativeConfig.maxDraftTokens,
                fallbackReason: this.speculativeDecodingFallbackReason,
                initializationError: classifyModelInitFailure(error, isProbableMemoryFailure(error)),
              },
            };
            console.warn('[LLMEngine] MTP initialization failed; retrying the same load profile without speculative decoding', {
              modelId,
              mode: attemptedSpeculativeConfig.mode,
              ...buildSafeErrorLogDetails(error),
            });
            return runNativeInitAttempt({
              layers,
              speculativeConfig: null,
              profileSource: 'speculative_fallback',
              // Preserve the one same-profile fallback even when the speculative attempt
              // consumed the final accelerator-attempt slot.
              allowBeyondAttemptLimit: true,
            });
          }
        };

        const normalizedLayers = Math.max(0, Math.round(nGpuLayers));
        if (normalizedLayers <= 0) {
          const result = await initOnce(0, profile.profileSource);
          if (result.status === 'skipped') {
            return null;
          }
          applyCalibrationForGpuLayers(0, result.promptStateCachePolicy, profile);
          return {
            context: result.context,
            resolvedGpuLayers: 0,
            successfulAttempt: result.attempt,
            successfulFailureBoundIdentity: result.failureBoundIdentity,
            promptStateCachePolicy: result.promptStateCachePolicy,
          };
        }

        let retryUpperBound: number | null = null;
        let lastError: unknown | null = null;
        let initialFailureForLog: unknown | null = null;
        try {
          const result = await initOnce(normalizedLayers, profile.profileSource);
          if (result.status === 'skipped') {
            if (result.decision !== 'known_oom_upper_bound') {
              return null;
            }

            const retryPromptStateCachePolicy = resolvePromptStateCachePolicyForInitProfile(
              profile,
              normalizedLayers,
            );
            const activeSpeculativeIdentity = buildInitAttemptIdentity(
              profile,
              normalizedLayers,
              speculativeDecodingForLoad !== null,
              retryPromptStateCachePolicy,
            );
            const baseOnlyIdentity = buildInitAttemptIdentity(
              profile,
              normalizedLayers,
              false,
              retryPromptStateCachePolicy,
            );
            retryUpperBound = Math.min(
              normalizedLayers,
              initAttemptGuard.getKnownOomUpperBound(activeSpeculativeIdentity)
                ?? initAttemptGuard.getKnownOomUpperBound(baseOnlyIdentity)
                ?? normalizedLayers,
            );
          } else {
            applyCalibrationForGpuLayers(
              normalizedLayers,
              result.promptStateCachePolicy,
              profile,
            );
            return {
              context: result.context,
              resolvedGpuLayers: normalizedLayers,
              successfulAttempt: result.attempt,
              successfulFailureBoundIdentity: result.failureBoundIdentity,
              promptStateCachePolicy: result.promptStateCachePolicy,
            };
          }
        } catch (error) {
          const isOomLikely = isProbableMemoryFailure(error);

          if (!isOomLikely) {
            if (process.env.NODE_ENV !== 'test') {
              console.warn(`[LLMEngine] ${candidate.toUpperCase()} init failed`, buildSafeErrorLogDetails(error));
            }
            throw error;
          }

          retryUpperBound = normalizedLayers;
          lastError = error;
          initialFailureForLog = error;
        }

        const retryCandidates = retryUpperBound !== null
          ? buildModelInitLayerRetryCandidates(retryUpperBound)
          : [];

        if (process.env.NODE_ENV !== 'test') {
          if (initialFailureForLog) {
            const logLabel = retryCandidates.length > 0
              ? `[LLMEngine] ${candidate.toUpperCase()} init failed, retrying with fewer layers`
              : `[LLMEngine] ${candidate.toUpperCase()} init failed`;
            console.warn(logLabel, buildSafeErrorLogDetails(initialFailureForLog));
          } else if (retryCandidates.length > 0) {
            console.warn(`[LLMEngine] ${candidate.toUpperCase()} known OOM profile skipped, retrying below the persisted bound`, {
              modelId,
              retryUpperBound,
            });
          }
        }

        for (const candidateLayers of retryCandidates) {
          try {
            const result = await initOnce(candidateLayers, 'oom_retry');
            if (result.status === 'skipped') {
              continue;
            }
            applyCalibrationForGpuLayers(
              candidateLayers,
              result.promptStateCachePolicy,
              profile,
            );
            return {
              context: result.context,
              resolvedGpuLayers: candidateLayers,
              successfulAttempt: result.attempt,
              successfulFailureBoundIdentity: result.failureBoundIdentity,
              promptStateCachePolicy: result.promptStateCachePolicy,
            };
          } catch (retryError) {
            lastError = retryError;
          }
        }

        if (lastError !== null) {
          throw lastError;
        }
        return null;
      };

      const baseInferenceProfile: Omit<ResolvedInferenceProfile, 'backendMode' | 'devices' | 'nGpuLayers'> = {
        flashAttnType: requestedFlashAttention,
        useMmap: requestedUseMmap,
        useMlock: requestedUseMlock,
        nParallel: resolvedParallelSlots,
        ...(typeof requestedCpuThreads === 'number' ? { nThreads: requestedCpuThreads } : null),
        ...(requestedCpuMask ? { cpuMask: requestedCpuMask } : null),
        ...(typeof requestedCpuStrict === 'boolean' ? { cpuStrict: requestedCpuStrict } : null),
        ...(typeof requestedKvUnified === 'boolean' ? { kvUnified: requestedKvUnified } : null),
        ...(effectiveBatchParams
          ? {
              nBatch: effectiveBatchParams.nBatch,
              nUbatch: effectiveBatchParams.nUbatch,
            }
          : null),
      };

      const autotuneResult = normalizedBackendPolicy === 'auto'
        ? readAutotuneResult({
            allocationIdentity,
            modelId,
            contextSize: loadParams.contextSize,
            kvCacheType: loadParams.kvCacheType,
            modelFileSizeBytes: verifiedFileSizeBytes,
            modelSha256: cachedModel?.sha256,
          })
        : null;
      const autotuneBestStableProfile = (() => {
        const best = autotuneResult?.bestStable;
        if (!best) {
          return null;
        }
        if (best.backendMode !== 'cpu' && best.backendMode !== 'gpu' && best.backendMode !== 'npu') {
          return null;
        }
        if (!Number.isFinite(best.nGpuLayers) || best.nGpuLayers < 0) {
          return null;
        }

        const devices = Array.isArray(best.devices)
          ? best.devices
              .filter((device): device is string => typeof device === 'string')
              .map((device) => device.trim())
              .filter((device) => device.length > 0)
          : undefined;

        return {
          backendMode: best.backendMode,
          nGpuLayers: Math.max(0, Math.round(best.nGpuLayers)),
          ...(devices && devices.length > 0 ? { devices } : null),
        };
      })();
      const autotuneBenchmarkedAccelerators = Array.isArray(autotuneResult?.candidates)
        && autotuneResult.candidates.some((candidate) => {
          const mode = candidate?.profile?.backendMode;
          return mode === 'gpu' || mode === 'npu';
        });

      const preferConservativeGpuProbe = normalizedBackendPolicy === 'auto'
        && explicitGpuLayers === null
        && !autotuneBestStableProfile;
      let {
        effectiveBackendPolicy,
        candidates: resolvedInferenceCandidates,
        reasons: backendPolicyReasons,
      } = resolveInferenceProfileCandidates({
        capabilities: backendCapabilities,
        loadParams: {
          backendPolicy: requestedBackendPolicy,
          selectedBackendDevices,
        },
        gpuLayers,
        baseProfile: baseInferenceProfile,
        preferConservativeGpuProbe,
      });

      let inferenceCandidatesForInit: InitInferenceProfile[] = resolvedInferenceCandidates.map((profile) => ({
        ...profile,
        profileSource: profile.backendMode === 'cpu'
          ? (normalizedBackendPolicy === 'cpu' || gpuLayers <= 0 ? 'requested' : 'cpu_fallback')
          : preferConservativeGpuProbe
            && profile.backendMode === 'gpu'
            && profile.nGpuLayers < gpuLayers
            ? 'conservative_probe'
            : 'requested',
      }));
      let resolvedBackendPolicyReasons = backendPolicyReasons;

      const capabilitiesKnown = Boolean(backendCapabilities && backendCapabilities.discoveryUnavailable !== true);

      if (normalizedBackendPolicy === 'auto' && autotuneBestStableProfile) {
        const preferredBackendMode = autotuneBestStableProfile.backendMode;
        const preferredGpuLayers = Math.max(0, Math.round(autotuneBestStableProfile.nGpuLayers));
        const clampedGpuLayers = preferredBackendMode === 'cpu' ? 0 : Math.min(gpuLayers, preferredGpuLayers);
        const acceleratorsCurrentlyAvailable = backendCapabilities?.gpu.available === true
          || backendCapabilities?.npu.available === true;
        const savedCpuProfileLooksFallbackOnly = preferredBackendMode === 'cpu'
          && acceleratorsCurrentlyAvailable
          && (
            autotuneResult?.backendDiscoveryKnown === false
            || (autotuneResult?.backendDiscoveryKnown === undefined && !autotuneBenchmarkedAccelerators)
          );

        const canApplyPreferred = preferredBackendMode === 'cpu'
          ? !savedCpuProfileLooksFallbackOnly
          : (
            clampedGpuLayers > 0
            && (
              (preferredBackendMode === 'gpu' && backendCapabilities?.gpu.available === true)
              || (preferredBackendMode === 'npu' && backendCapabilities?.npu.available === true)
            )
          );

        if (canApplyPreferred) {
          const fallbackNpuDevices = preferredBackendMode === 'npu'
            ? (() => {
                const discovered = Array.isArray(backendCapabilities?.npu.deviceNames)
                  ? backendCapabilities.npu.deviceNames
                      .filter((device): device is string => typeof device === 'string')
                      .map((device) => device.trim())
                      .filter((device) => device.length > 0 && !/\s/.test(device))
                  : [];
                const unique = Array.from(new Set(discovered));
                return unique.length > 0 ? unique : ['HTP*'];
              })()
            : null;

          const savedNpuDevices = preferredBackendMode === 'npu' && Array.isArray(autotuneBestStableProfile.devices)
            ? autotuneBestStableProfile.devices
                .filter((device): device is string => typeof device === 'string')
                .map((device) => device.trim())
                .filter((device) => device.length > 0 && !/\s/.test(device))
            : [];
          const uniqueSavedNpuDevices = Array.from(new Set(savedNpuDevices));
          const didUseSavedNpuDevices = preferredBackendMode === 'npu' && uniqueSavedNpuDevices.length > 0;
          const preferredNpuDevices = preferredBackendMode === 'npu'
            ? (didUseSavedNpuDevices ? uniqueSavedNpuDevices : (fallbackNpuDevices ?? ['HTP*']))
            : null;

          // Only honor stored device selectors for NPU. GPU device strings can be human-readable
          // labels (with whitespace) and may not be safe to feed back into init.
          const preferredCandidate: InitInferenceProfile = {
            ...baseInferenceProfile,
            backendMode: preferredBackendMode,
            nGpuLayers: clampedGpuLayers,
            profileSource: 'autotune',
            ...(preferredBackendMode === 'npu'
              ? { devices: preferredNpuDevices ?? ['HTP*'] }
              : null),
          };

          inferenceCandidatesForInit = [
            preferredCandidate,
            ...(didUseSavedNpuDevices && fallbackNpuDevices
              ? [
                  {
                    ...baseInferenceProfile,
                    backendMode: 'npu',
                    nGpuLayers: clampedGpuLayers,
                    devices: fallbackNpuDevices,
                    profileSource: 'autotune',
                  } satisfies InitInferenceProfile,
                ]
              : []),
            ...inferenceCandidatesForInit,
          ];

          if (inferenceCandidatesForInit[0]?.backendMode !== resolvedInferenceCandidates[0]?.backendMode) {
            resolvedBackendPolicyReasons = [
              ...backendPolicyReasons,
              preferredBackendMode === 'cpu'
                ? 'inference.backendPolicyReason.autotunePreferringCpu'
                : preferredBackendMode === 'npu'
                  ? 'inference.backendPolicyReason.autotunePreferringNpu'
                  : 'inference.backendPolicyReason.autotunePreferringGpu',
            ];
          }
        }
      }

      if (preferLastWorkingProfile && lastGoodProfile) {
        const storedBackendMode = lastGoodProfile.backendMode;
        const storedGpuLayers = Math.max(0, Math.round(lastGoodProfile.nGpuLayers));
        const targetBackendMode: ResolvedInferenceProfile['backendMode'] = storedBackendMode !== 'cpu' && storedGpuLayers > 0
          ? storedBackendMode
          : 'cpu';

        const baseWarmupCandidate = inferenceCandidatesForInit.find((candidate) => candidate.backendMode === targetBackendMode) ?? null;
        if (baseWarmupCandidate) {
          const warmupCandidate: InitInferenceProfile = (() => {
            if (targetBackendMode === 'cpu') {
              return {
                ...baseWarmupCandidate,
                backendMode: 'cpu',
                nGpuLayers: 0,
                flashAttnType: 'off',
                profileSource: 'last_good',
              };
            }

            const clampedGpuLayers = Math.max(
              0,
              Math.min(baseWarmupCandidate.nGpuLayers, storedGpuLayers),
            );
            if (clampedGpuLayers <= 0) {
              return {
                ...baseWarmupCandidate,
                backendMode: 'cpu',
                nGpuLayers: 0,
                flashAttnType: 'off',
                profileSource: 'last_good',
              };
            }

            return {
              ...baseWarmupCandidate,
              backendMode: targetBackendMode,
              nGpuLayers: clampedGpuLayers,
              profileSource: 'last_good',
              ...(targetBackendMode === 'npu' && Array.isArray(lastGoodProfile.devices) && lastGoodProfile.devices.length > 0
                ? { devices: lastGoodProfile.devices }
                : null),
            };
          })();

          const previousFirstKey = inferenceCandidatesForInit[0]
            ? `${inferenceCandidatesForInit[0].backendMode}:${Array.isArray(inferenceCandidatesForInit[0].devices) ? inferenceCandidatesForInit[0].devices.join('|') : '*'}`
            : '';

          inferenceCandidatesForInit = [warmupCandidate, ...inferenceCandidatesForInit];

          const nextFirstKey = inferenceCandidatesForInit[0]
            ? `${inferenceCandidatesForInit[0].backendMode}:${Array.isArray(inferenceCandidatesForInit[0].devices) ? inferenceCandidatesForInit[0].devices.join('|') : '*'}`
            : '';

          if (nextFirstKey.length > 0 && nextFirstKey !== previousFirstKey) {
            resolvedBackendPolicyReasons = [
              ...resolvedBackendPolicyReasons,
              'inference.backendPolicyReason.warmupPreferringLastGood',
            ];
          }
        }
      }

      inferenceCandidatesForInit = dedupeAndBoundModelInitProfiles(inferenceCandidatesForInit);

      this.requestedBackendPolicy = normalizedBackendPolicy;
      this.effectiveBackendPolicy = effectiveBackendPolicy as EngineBackendPolicy;
      this.backendPolicyReasons = resolvedBackendPolicyReasons;
      this.initCacheTypeK = cacheTypeK;
      this.initCacheTypeV = cacheTypeV;
      const candidateModes = new Set(inferenceCandidatesForInit.map((candidate) => candidate.backendMode));

      // Record a skipped init attempt when the requested policy could not be attempted due to a
      // known device discovery result.
      if (capabilitiesKnown && gpuLayers > 0) {
        if (requestedBackendPolicy === 'npu' && !candidateModes.has('npu')) {
          recordSkippedInitAttempt({
            ...baseInferenceProfile,
            backendMode: 'npu',
            nGpuLayers: gpuLayers,
            devices: selectedBackendDevices ?? ['HTP*'],
            profileSource: 'backend_discovery',
          }, 'backend_unavailable');
        }

        if (requestedBackendPolicy === 'gpu' && !candidateModes.has('gpu')) {
          recordSkippedInitAttempt({
            ...baseInferenceProfile,
            backendMode: 'gpu',
            nGpuLayers: gpuLayers,
            profileSource: 'backend_discovery',
          }, 'backend_unavailable');
        }
      }

      if (initDiagnostics) {
        initDiagnostics = {
          ...initDiagnostics,
          effectiveBackendPolicy,
          backendPolicyReasons: resolvedBackendPolicyReasons,
        };
      }

      let resolvedInitProfile: InitInferenceProfile | null = null;
      let resolvedInitGpuLayers: number | null = null;
      let resolvedRuntimeDevices: string[] | null = null;
      let resolvedInitActualGpu: boolean | null = null;
      let resolvedPromptStateCachePolicy: PromptStateCachePolicy | null = null;
      let lastBackendInitError: unknown | null = null;
      for (let i = 0; i < inferenceCandidatesForInit.length; i += 1) {
        const profile = inferenceCandidatesForInit[i];
        const { backendMode: candidate } = profile;
        const hasAcceleratorCandidateAfter = inferenceCandidatesForInit.slice(i + 1).some((next) => next.backendMode !== 'cpu');

        try {
          const initResult = await initLlamaWithRetry(profile);
          if (!initResult) {
            continue;
          }
          const {
            context,
            resolvedGpuLayers: candidateGpuLayers,
            successfulAttempt,
            successfulFailureBoundIdentity,
            promptStateCachePolicy,
          } = initResult;
          const reasonNoGPU = typeof context.reasonNoGPU === 'string' ? context.reasonNoGPU.trim() : '';
          const runtimeAccelerationEnabled = candidate === 'npu'
            ? (Boolean(context.gpu) || (this.hasNpuRuntimeSignal(context) && reasonNoGPU.length === 0))
            : Boolean(context.gpu);
          const actualGpu = candidateGpuLayers > 0 && runtimeAccelerationEnabled;
          successfulAttempt.actualGpu = actualGpu;
          if (reasonNoGPU) {
            successfulAttempt.reasonNoGPU = classifyModelInitFailure(
              reasonNoGPU,
              isProbableMemoryFailure(reasonNoGPU),
            );
          }

          // If an accelerator candidate initializes but the runtime reports CPU mode,
          // treat this as a degraded init and continue to the next candidate.
          // This ensures we eventually land on a true CPU profile (n_gpu_layers=0) with a
          // crash-safe flash attention setting (e.g., V-cache quantization requires flash_attn != off).
          // and also allows switching to the next accelerator candidate when AUTO prefers one.
          if (candidate !== 'cpu' && !actualGpu) {
            if (process.env.NODE_ENV !== 'test') {
              const fallbackLabel = hasAcceleratorCandidateAfter
                ? 'retrying next accelerator candidate'
                : 'falling back to CPU profile';
              console.warn(`[LLMEngine] ${candidate.toUpperCase()} init returned CPU runtime, ${fallbackLabel}`);
            }
            await this.releaseNativeContextsConfirmed();
            lastBackendInitError = new Error(
              reasonNoGPU || `${candidate.toUpperCase()} acceleration was not enabled.`,
            );
            continue;
          }

          if (
            actualGpu
            || successfulAttempt.speculativeEnabled
            || promptStateCachePolicy.enabled
          ) {
            reconcileSuccessfulFailureBound(
              successfulFailureBoundIdentity,
              candidateGpuLayers,
            );
          }

          resolvedInitProfile = profile;
          resolvedInitGpuLayers = candidateGpuLayers;
          resolvedInitActualGpu = actualGpu;
          resolvedPromptStateCachePolicy = promptStateCachePolicy;
          this.activePromptStateCachePolicy = {
            ...promptStateCachePolicy,
            evaluatedBudgetsMb: [...promptStateCachePolicy.evaluatedBudgetsMb],
          };
          resolvedRuntimeDevices = Array.isArray(context.devices)
            ? context.devices
                .filter((device): device is string => typeof device === 'string')
                .map((device) => device.trim())
                .filter((device) => device.length > 0)
            : null;

          if (!actualGpu) {
            applyCalibrationForGpuLayers(0, promptStateCachePolicy, profile);
          } else if (candidateGpuLayers !== resolvedGpuLayers) {
            applyCalibrationForGpuLayers(candidateGpuLayers, promptStateCachePolicy, profile);
          }

          this.setContext(context);
          this.activeSpeculativeDecoding = speculativeDecodingForLoad
            ? { ...speculativeDecodingForLoad }
            : null;
          this.activeSpeculativeDraftPath = speculativeDecodingForLoad?.mode === 'draft_model'
            ? speculativeDraftPath ?? null : null;
          this.loadedContextDisablesContextShiftForMultimodal = shouldDisableContextShiftForMultimodal;
          gpuInitError = null;
          break;
        } catch (error) {
          if (this.isModelInitWatchdogTerminalError(error) || this.orphanedContextReleaseError) {
            // Terminal restart-required state: stop the candidate loop without
            // releasing memory a hung native init may still own.
            throw error;
          }
          lastBackendInitError = error;

          if (candidate === 'cpu') {
            cpuInitError = error;
          } else {
            gpuInitError = error;
          }

          await this.releaseNativeContextsConfirmed();
        }
      }

      publishBackendInitAttempts();

      if (!this.context) {
        throw lastBackendInitError ?? new Error('Failed to initialize inference backend');
      }
      // The native check also covers legacy rank heads without a typed declaration.
      // Fail outside the backend retry loop so normal cleanup releases this context.
      if (this.context.model?.decision?.textGeneration === false) rejectDecisionOnly();

      // If the user explicitly requested an accelerator but we ended up initializing a CPU profile,
      // reflect that in the effective backend policy so diagnostics/UI make the fallback obvious.
      if (
        resolvedInitProfile?.backendMode === 'cpu'
        && (normalizedBackendPolicy === 'gpu' || normalizedBackendPolicy === 'npu')
      ) {
        this.effectiveBackendPolicy = 'cpu';
      }

      if (resolvedInitProfile) {
        this.initGpuLayers = resolvedInitGpuLayers;
        this.initDevices = Array.isArray(resolvedRuntimeDevices) && resolvedRuntimeDevices.length > 0
          ? [...resolvedRuntimeDevices]
          : Array.isArray(resolvedInitProfile.devices)
            ? [...resolvedInitProfile.devices]
            : null;
        this.initFlashAttnType = resolveEffectiveFlashAttnType(
          resolvedInitProfile.flashAttnType,
          resolvedInitGpuLayers ?? resolvedInitProfile.nGpuLayers,
        );
        this.initUseMmap = resolvedInitProfile.useMmap;
        this.initUseMlock = resolvedInitProfile.useMlock;
        this.initNParallel = resolvedInitProfile.nParallel;
        this.initNThreads = typeof resolvedInitProfile.nThreads === 'number' && Number.isFinite(resolvedInitProfile.nThreads)
          ? Math.round(resolvedInitProfile.nThreads)
          : null;
        this.initCpuMask = typeof resolvedInitProfile.cpuMask === 'string' && resolvedInitProfile.cpuMask.trim().length > 0
          ? resolvedInitProfile.cpuMask.trim()
          : null;
        this.initCpuStrict = typeof resolvedInitProfile.cpuStrict === 'boolean' ? resolvedInitProfile.cpuStrict : null;
        this.initNBatch = typeof resolvedInitProfile.nBatch === 'number' && Number.isFinite(resolvedInitProfile.nBatch)
          ? Math.round(resolvedInitProfile.nBatch)
          : null;
        this.initNUbatch = typeof resolvedInitProfile.nUbatch === 'number' && Number.isFinite(resolvedInitProfile.nUbatch)
          ? Math.round(resolvedInitProfile.nUbatch)
          : null;
        this.initKvUnified = typeof resolvedInitProfile.kvUnified === 'boolean' ? resolvedInitProfile.kvUnified : null;
      }

      if (initDiagnostics) {
        initDiagnostics = {
          ...initDiagnostics,
          resolvedGpuLayers,
          ...(resolvedPromptStateCachePolicy
            ? {
                promptStateCachePolicy: {
                  budgetMb: resolvedPromptStateCachePolicy.budgetMb,
                  maxCheckpoints: resolvedPromptStateCachePolicy.maxCheckpoints,
                  enabled: resolvedPromptStateCachePolicy.enabled,
                  eligibility: resolvedPromptStateCachePolicy.eligibility,
                  reason: resolvedPromptStateCachePolicy.reason,
                  policyVersion: resolvedPromptStateCachePolicy.policyVersion,
                  architecture: resolvedPromptStateCachePolicy.architecture,
                  backendMode: resolvedPromptStateCachePolicy.backendMode,
                  promptStateCacheBytes:
                    resolvedPromptStateCachePolicy.finalMemoryFit?.breakdown.promptStateCacheBytes ?? 0,
                },
              }
            : null),
        };
      }

      const afterModelInitSnapshot = await getFreshMemorySnapshot(0, { afterInFlight: true }).catch(() => null);

      if (this.speculativeMemorySession?.modelId === modelId) {
        this.speculativeMemorySession.afterModelInitSnapshot = afterModelInitSnapshot;
      }

      if (calibrationKeyForLoad && predictedFitForLoad) {
        const draftActive = this.activeSpeculativeDecoding?.mode === 'draft_model';
        const draftBytes = draftActive && draftProfile
          ? estimateLoadedProfileBytes({
              ...draftProfile,
              runtimeParams: {
                ...draftProfile.runtimeParams, contextTokens: finalContextSize, gpuLayers: draftGpuLayersFor(resolvedGpuLayers),
              },
            })
          : 0;
        const { breakdown } = predictedFitForLoad;
        const admittedCompanions = (loadTimeProjectorSizeBytes ?? 0) + (draftActive ? draftAdmissionBytes : 0);
        // Restoring the same allocation after speech or retrieval can select a different
        // calibration record. Drop the draft reserve before computing companion overhead.
        const bytesWithoutLora = resolvedInitProfile && resolvedPromptStateCachePolicy
          && breakdown.multimodalBytes === admittedCompanions && (!draftActive || draftBytes > 0)
          ? estimateLoadedProfileBytes({
              ...requestedEstimatorInput,
              runtimeParams: loadedRuntimeParams(resolvedInitProfile, resolvedGpuLayers, resolvedPromptStateCachePolicy.budgetMb),
              multimodalSizeBytes: (loadTimeProjectorSizeBytes ?? 0) + draftBytes,
              loraSizeBytes: 0,
            })
          : 0;
        this.activeMemoryEstimate = bytesWithoutLora > 0
          ? {
              modelId,
              projectorId: loadTimeProjectorMemory?.projectorId ?? null,
              projectorBytes: loadTimeProjectorSizeBytes ?? 0,
              bytesWithoutLora,
              loraBytes: loraSizeBytes,
            }
          : null;
        this.activeCalibrationSession = {
          modelId,
          calibrationKey: calibrationKeyForLoad,
          predictedFit: predictedFitForLoad,
          observedRawBudgetBytes,
          beforeLoadSnapshot: systemMemorySnapshot,
          afterModelInitSnapshot,
          afterFirstTokenSnapshot: null,
          afterUnloadSnapshot: null,
          didRecordSuccess: false,
        };
      } else {
        this.activeCalibrationSession = null;
      }

      if (this.context) {
        this.captureBackendTelemetry(this.context, resolvedInitProfile, resolvedInitGpuLayers);
      } else {
        this.resetBackendTelemetry();
      }

      const reportedLoadedGpuLayers = this.resolveReportedLoadedGpuLayers(resolvedGpuLayers);
      this.requestedLoadParameters = { ...loadParams, ...sanitizeAdvancedLoadParameters(loadParams) };
      this.effectiveLoadParameters = {
        ...this.requestedLoadParameters,
        ...advancedLoadParams,
        contextSize: finalContextSize,
        gpuLayers: resolvedInitGpuLayers ?? reportedLoadedGpuLayers,
        backendPolicy: this.activeBackendMode === 'unknown' ? loadParams.backendPolicy : this.activeBackendMode,
        selectedBackendDevices: this.initDevices ? [...this.initDevices] : null,
        cacheTypeK, cacheTypeV,
        noExtraBufts: resolvedInitProfile ? profileUsesNoExtraBufts(resolvedInitProfile) : advancedLoadParams.noExtraBufts,
        mtpEnabled: this.activeSpeculativeDecoding !== null,
        ...(this.activeSpeculativeDecoding?.mode === 'draft_model' ? {
          specDraftNGpuLayers: draftGpuLayersFor(resolvedInitGpuLayers ?? 0),
          specDraftCacheTypeK: speculativeDraftCacheTypeK, specDraftCacheTypeV: speculativeDraftCacheTypeV,
        } : {}),
        flashAttention: this.initFlashAttnType ?? undefined,
        useMmap: this.initUseMmap ?? undefined, useMlock: this.initUseMlock ?? undefined,
        cpuThreads: this.initNThreads, cpuMask: this.initCpuMask, cpuStrict: this.initCpuStrict ?? undefined,
        nBatch: this.initNBatch, nUbatch: this.initNUbatch, kvUnified: this.initKvUnified, parallelSlots: 1,
      };
      this.activeContextSize = finalContextSize;
      this.activeGpuLayers = reportedLoadedGpuLayers;
      this.safeModeLoadLimits = shouldUseSafeLoadProfile
        ? { maxContextTokens: finalContextSize, requestedGpuLayers, loadedGpuLayers: reportedLoadedGpuLayers }
        : null;

      if (resolvedInitProfile) {
        const isAcceleratorRequested = normalizedBackendPolicy === 'auto'
          || normalizedBackendPolicy === 'gpu'
          || normalizedBackendPolicy === 'npu';
        const didActuallyAccelerate = resolvedInitProfile.backendMode !== 'cpu' && resolvedInitActualGpu === true;
        const shouldPersistCpuFallback = resolvedInitProfile.backendMode === 'cpu'
          && (!isAcceleratorRequested || !lastGoodProfile || lastGoodProfile.backendMode === 'cpu');

        // Persist only profiles that are known-good.
        // - Accelerator modes: only when runtime reports acceleration actually enabled.
        // - CPU mode: persist when CPU was the intended policy, or when no accelerator last-good exists.
        if (didActuallyAccelerate || shouldPersistCpuFallback) {
          writeLastGoodInferenceProfile({
            allocationIdentity: getEffectiveAdvancedLoadProfileIdentity(advancedLoadParams, this.effectiveLoadParameters),
            createdAtMs: Date.now(),
            modelId,
            contextSize: loadParams.contextSize,
            kvCacheType: loadParams.kvCacheType,
            modelFileSizeBytes: verifiedFileSizeBytes,
            modelSha256: cachedModel?.sha256,
            backendMode: resolvedInitProfile.backendMode === 'gpu' || resolvedInitProfile.backendMode === 'npu'
              ? resolvedInitProfile.backendMode
              : 'cpu',
            nGpuLayers: resolvedInitProfile.backendMode === 'cpu'
              ? 0
              : (resolvedInitGpuLayers ?? resolvedInitProfile.nGpuLayers),
            stateCacheBudgetMb:
              resolvedPromptStateCachePolicy?.budgetMb
              ?? DISABLED_PROMPT_STATE_CACHE_BUDGET_MB,
            stateCacheMaxCheckpoints:
              resolvedPromptStateCachePolicy?.maxCheckpoints
              ?? PROMPT_STATE_CACHE_MAX_CHECKPOINTS,
            stateCachePolicyVersion: resolvedPromptStateCachePolicy?.policyVersion ?? 0,
            ...(resolvedInitProfile.backendMode === 'npu' ? { devices: resolvedInitProfile.devices } : null),
          });
        }
      }
      this.loadedArtifactIdentity = loadedArtifactIdentity;
      // A successful initialization establishes the only usable context,
      // regardless of whether it came from automatic recovery or an explicit
      // switch to another model. Do not leave stale recovery state blocking it.
      if (this.contextRecoveryStatus !== 'idle') {
        this.contextRecoveryStatus = 'idle';
        this.contextRecoveryModelId = null;
      }

      // Keep the engine INITIALIZING while the optional projector owns the raw
      // native context. Publishing READY earlier lets a text completion queue
      // behind this owner and exhaust its much shorter start deadline.
      const multimodalContextAtLoad = this.context;
      const multimodalGenerationAtLoad = this.contextGeneration;
      if (multimodalContextAtLoad) {
        try {
          await this.trackContextOperation(async (cancellation) => {
            if (
              this.context !== multimodalContextAtLoad
              || this.contextGeneration !== multimodalGenerationAtLoad
            ) {
              return;
            }

            await this.initializeMultimodalReadinessForLoadedContext({
              modelId,
              context: multimodalContextAtLoad,
              useGpu: resolvedInitActualGpu === true,
            }, cancellation, projectorResolutionOperationCache);
          }, {
            chatBlocking: false,
            generationOwned: false,
            // Initial projector ownership belongs to model loading, not to a
            // chat generation. Stop/Clear must leave it running, while unload
            // and the hard watchdog still observe the serialized raw owner.
            // Chat and prompt preparation wait on initPromise before entering
            // the context queue.
            priority: 'completion',
            runtimeTimeoutMs: MULTIMODAL_READINESS_RUNTIME_TIMEOUT_MS,
            createRuntimeTimeoutError: () => new AppError(
              'engine_recovery_required',
              BACKGROUND_CONTEXT_OPERATION_TIMEOUT_MESSAGE,
            ),
            onRuntimeTimeout: (error: unknown) => {
              this.handleTimedOutContextOperation({
                modelId,
                context: multimodalContextAtLoad,
                generation: multimodalGenerationAtLoad,
                timeoutError: toAppError(error),
                lifecycleEvent: 'context_operation_runtime_timeout',
                warningMessage: '[LLMEngine] Multimodal projector initialization timed out; detached active context for recovery',
                allowInitializing: true,
              });
            },
          });
        } catch (error) {
          if (!this.isContextOperationStopError(error)) {
            throw error;
          }
          // Cancellation only rejects the caller-facing result. Do not publish
          // READY until the raw native owner has actually drained; its runtime
          // watchdog remains responsible for detaching a hung context.
          const drainResult = await this.waitForActiveContextOperations({
            timeoutMs: MULTIMODAL_READINESS_RUNTIME_TIMEOUT_MS,
          });
          if (drainResult !== 'drained') {
            throw new AppError(
              'engine_recovery_required',
              BACKGROUND_CONTEXT_OPERATION_TIMEOUT_MESSAGE,
            );
          }
        }
      }

      if (
        !this.context
        || this.state.status !== EngineStatus.INITIALIZING
        || this.state.activeModelId !== modelId
      ) {
        throw new AppError(
          'engine_recovery_required',
          this.state.lastError ?? BACKGROUND_CONTEXT_OPERATION_TIMEOUT_MESSAGE,
        );
      }

      this.updateState({ ...this.state, status: EngineStatus.READY, loadProgress: 1 });
      if (!this.auxiliaryOperation && !this.autotuneReserved) updateSettings({ activeModelId: modelId });

      const modelForThinkingProbe = registry.getModel(modelId);
      // File inspection may have filled in the missing size. A different
      // download under this model ID must not consume the retry or the result.
      if (modelAtLoadStart?.localPath === localPath && modelForThinkingProbe
        && modelAtLoadStart.downloadedAt === modelForThinkingProbe.downloadedAt
        && (isSameModelFile(modelAtLoadStart, modelForThinkingProbe)
          || (verifiedFileSizeBytes !== null
            && isSameModelFile({ ...modelAtLoadStart, size: verifiedFileSizeBytes }, modelForThinkingProbe)))) {
        const retry = retryBlockedCapabilityProbes && modelForThinkingProbe.thinkingCapability === undefined;
        if (retry) {
          this.resetThinkingCapabilityProbeBlock(modelId);
        }
        const blocked = this.shouldSkipThinkingCapabilityProbe(
          retry ? { ...modelForThinkingProbe, thinkingProbeBlocked: undefined } : modelForThinkingProbe,
          modelId,
        );
        // The passive probe cannot overtake the completion-priority projector operation.
        if (!blocked && !modelForThinkingProbe.thinkingCapability && process.env.NODE_ENV !== 'test') {
          this.launchThinkingCapabilityProbe(modelId);
        }
      }
      initTotalOutcome = 'success';
    } catch (error) {
      if (
        this.isModelInitWatchdogTerminalError(error)
        || (error instanceof AppError && error.code === 'engine_recovery_required')
      ) {
        // Terminal ownership state is already managed by the init watchdog or
        // the timed-out context operation recovery path; the generic failure
        // handling would only overwrite the honest restart-required message.
        throw error;
      }
      const baseError = toAppError(error, 'model_load_failed');
      const safeErrorCode = getSafeAppErrorCode(baseError.code, 'model_load_failed');
      const extraDetails = sanitizeModelLoadErrorDetails(initDiagnostics, baseError.details);

      if (gpuInitError) {
        extraDetails.gpuInitFailureCategory = classifyModelInitFailure(
          gpuInitError,
          isProbableMemoryFailure(gpuInitError),
        );
      }

      if (cpuInitError) {
        extraDetails.cpuInitFailureCategory = classifyModelInitFailure(
          cpuInitError,
          isProbableMemoryFailure(cpuInitError),
        );
      }

      if (isDev && nativeLogCount > 0) {
        extraDetails.nativeLogCount = nativeLogCount;
      }

      const appError = new AppError(safeErrorCode, PRIVACY_SAFE_MODEL_LOAD_FAILURE_MESSAGE, {
        ...(Object.keys(extraDetails).length > 0 ? { details: extraDetails } : null),
      });

      const contextToReleaseAfterFailedInitialize = this.context;
      if (contextToReleaseAfterFailedInitialize) {
        await this.releaseActiveContextsAfterFailedInitialize({
          modelId: this.state.activeModelId ?? modelId,
          context: contextToReleaseAfterFailedInitialize,
        });
      }

      if (
        appError.code === 'model_memory_warning'
        || appError.code === 'model_load_blocked'
        || appError.code === 'model_memory_insufficient'
      ) {
        const logLabel = appError.code === 'model_load_blocked'
          ? '[LLMEngine] Model load blocked during initialize'
          : appError.code === 'model_memory_insufficient'
            ? '[LLMEngine] Insufficient memory during initialize'
            : '[LLMEngine] Memory warning during initialize';
        console.warn(logLabel, buildSafeErrorLogDetails(appError));
        this.setContext(null);
        this.loadedArtifactIdentity = null;
        this.activeContextSize = DEFAULT_CONTEXT_SIZE;
        this.activeGpuLayers = null;
        this.safeModeLoadLimits = null;
        this.resetRuntimeTelemetry();
        this.updateState({
          status: EngineStatus.IDLE,
          blockedLoadModelId: modelId,
          activeModelId: undefined,
          loadProgress: 0,
          lastError: undefined,
        });
        throw appError;
      }

      console.error('[LLMEngine] Failed to initialize', buildSafeErrorLogDetails(appError));
      this.lastModelLoadError = appError;
      this.lastModelLoadErrorScope = 'LLMEngineService.load';
      this.setContext(null);
      this.loadedArtifactIdentity = null;
      this.activeContextSize = DEFAULT_CONTEXT_SIZE;
      this.activeGpuLayers = null;
      this.safeModeLoadLimits = null;
      this.resetRuntimeTelemetry();
      this.persistActiveModelIdSettingBestEffort(null);
      this.updateState({
        status: EngineStatus.ERROR,
        activeModelId: undefined,
        loadProgress: 0,
        lastError: appError.message,
      });
      throw appError;
    } finally {
      if (nativeLogListener) {
        nativeLogListener.remove();
      }

      if (didEnableNativeLogs) {
        await toggleNativeLlamaLogs(false).catch(() => undefined);
      }

      this.initPromise = null;
      initTotalSpan.end({ outcome: initTotalOutcome });
    }
  }

  private async unloadInternal(options: { preservePromptPreparation?: boolean } = {}): Promise<ModelUnloadReclaimEstimate | null> {
    const previousModelId = this.state.activeModelId ?? null;
    const activeContextReclaimEstimate = this.context
      ? this.resolveActiveContextEstimatedReclaimableBytes()
      : null;
    let beforeUnloadSnapshot: SystemMemorySnapshot | null = null;
    let unloadReclaimEstimate: ModelUnloadReclaimEstimate | null = null;
    let deferredContextReleaseError: AppError | null = null;
    this.isUnloading = true;
    this.resetRuntimeTelemetry();
    this.updateState({
      status: EngineStatus.IDLE,
      activeModelId: undefined,
      loadProgress: 0,
      lastError: undefined,
    });
    if (!options.preservePromptPreparation) this.contextOperationRunner.clearReservations('prompt_preparation');

    try {
      const activeCompletion = this.activeCompletionDriverPromise;
      if (activeCompletion) {
        let stopCompletionError: unknown;
        const stopCompletionPromise = this.stopCompletionInternal({ drainPromptPreparation: false }).catch((error) => {
          stopCompletionError = error;
        });
        const completionAndStopDrainPromise = Promise.all([
          stopCompletionPromise,
          activeCompletion.catch(() => undefined),
        ]).then(() => undefined);
        const stopCompletionResult = await this.waitForUnloadPromise(
          stopCompletionPromise,
          CONTEXT_OPERATION_UNLOAD_DRAIN_TIMEOUT_MS,
        );
        if (stopCompletionResult === 'timed_out') {
          deferredContextReleaseError = this.recordActiveCompletionUnloadTimeout(previousModelId);
        } else if (stopCompletionError) {
          console.warn('[LLMEngine] Failed to stop completion before unload', buildSafeErrorLogDetails(stopCompletionError));
        }

        if (!deferredContextReleaseError) {
          const activeCompletionResult = await this.waitForUnloadPromise(
            activeCompletion.catch(() => undefined),
            CONTEXT_OPERATION_UNLOAD_DRAIN_TIMEOUT_MS,
          );
          if (activeCompletionResult === 'timed_out') {
            deferredContextReleaseError = this.recordActiveCompletionUnloadTimeout(previousModelId);
          }
        }

        if (deferredContextReleaseError && this.context) {
          const contextOperationDrainPromise = this.cancelActiveContextOperationsForDeferredUnload(
            deferredContextReleaseError,
          );
          const orphanedContextDrainPromise = Promise.all([
            completionAndStopDrainPromise,
            contextOperationDrainPromise,
          ]).then(() => undefined);
          this.detachCurrentContextAfterTimedOutOperation(previousModelId, deferredContextReleaseError, {
            lifecycleEvent: 'active_completion_unload_timeout',
            warningMessage: '[LLMEngine] Active completion unload timed out; detached active context',
            drainPromise: orphanedContextDrainPromise,
          });
        }
      }

      if (!deferredContextReleaseError) {
        this.contextOperationRunner.cancelActive(
          new AppError('engine_unloading', CONTEXT_OPERATION_UNLOAD_TIMEOUT_MESSAGE),
          { chatBlocking: false },
        );
        const contextOperationDrainPromise = this.waitForActiveContextOperations().then(() => undefined);
        const contextDrainResult = await this.waitForUnloadPromise(
          contextOperationDrainPromise,
          CONTEXT_OPERATION_UNLOAD_DRAIN_TIMEOUT_MS,
        );
        if (contextDrainResult === 'timed_out') {
          deferredContextReleaseError = this.recordContextOperationUnloadTimeout(previousModelId);
          if (this.context) {
            this.detachCurrentContextAfterTimedOutOperation(previousModelId, deferredContextReleaseError, {
              warningMessage: '[LLMEngine] Context operation unload timed out; detached active context',
              drainPromise: contextOperationDrainPromise,
            });
          }
        } else if (this.context) {
          if (activeContextReclaimEstimate) {
            beforeUnloadSnapshot = await getFreshMemorySnapshot(0).catch(() => null);
          }
          await this.releaseActiveMultimodalContext();
          // This is a coordinated global teardown: the lifecycle queue owns the
          // sole context, and setContext(null) invalidates its generation below.
          await this.releaseNativeContextsConfirmed();
        }
      }
    } catch (error) {
      deferredContextReleaseError = this.orphanedContextReleaseError ?? toAppError(error);
      throw error;
    } finally {
      if (!deferredContextReleaseError) {
        const calibrationSession = this.activeCalibrationSession;
        this.activeCalibrationSession = null;

        if (calibrationSession && !calibrationSession.didRecordSuccess) {
          this.persistCalibrationSuccess({
            calibrationKey: calibrationSession.calibrationKey,
            predictedFit: calibrationSession.predictedFit,
            beforeLoadSnapshot: calibrationSession.beforeLoadSnapshot,
            observedSnapshot: calibrationSession.afterModelInitSnapshot,
            observedRawBudgetBytes: calibrationSession.observedRawBudgetBytes,
          });
          calibrationSession.didRecordSuccess = true;
        }

        if (calibrationSession || activeContextReclaimEstimate) {
          const afterUnloadSnapshot = await getFreshMemorySnapshot(0, { afterInFlight: true }).catch(() => null);
          if (calibrationSession) {
            calibrationSession.afterUnloadSnapshot = afterUnloadSnapshot;
          }
          if (activeContextReclaimEstimate) {
            unloadReclaimEstimate = this.buildModelUnloadReclaimEstimate({
              previousModelId,
              estimatedReclaimableBytes: activeContextReclaimEstimate.bytes,
              source: activeContextReclaimEstimate.source,
              beforeUnloadSnapshot,
              afterUnloadSnapshot,
            });
          }
        }

        this.setContext(null);
        this.loadedArtifactIdentity = null;
        this.activeContextSize = DEFAULT_CONTEXT_SIZE;
        this.activeGpuLayers = null;
        this.safeModeLoadLimits = null;
        this.resetRuntimeTelemetry();
        this.persistActiveModelIdSettingBestEffort(null);
        hardwareListenerService.resetLowMemoryFlag();
      }

      this.initPromise = null;
      if (!deferredContextReleaseError || !this.activeCompletionDriverPromise) {
        this.completionRunner.reset();
      }
      this.isUnloading = false;
    }

    if (deferredContextReleaseError) {
      throw deferredContextReleaseError;
    }

    return unloadReclaimEstimate;
  }
}

export const llmEngineService = new LLMEngineService();
