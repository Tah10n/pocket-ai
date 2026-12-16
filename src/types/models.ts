import type {
  ModelArtifactRole,
  ModelChatModality,
  MultimodalDiagnosticsSummary,
  MultimodalReadinessState,
  ProjectorArtifact,
  VisionCapabilityConfidence,
  VisionCapabilitySource,
} from './multimodal';
import type { ModelInputCapabilitySnapshot } from './modelInputCapabilities';
import type { ModelRoleEvidence, ModelRoleValidation } from './modelRoles';

export enum LifecycleStatus {
  AVAILABLE = 'available',
  DOWNLOADING = 'downloading',
  FAILED = 'failed',
  PAUSED = 'paused',
  QUEUED = 'queued',
  VERIFYING = 'verifying',
  DOWNLOADED = 'downloaded',
  ACTIVE = 'active',
}

export enum ModelAccessState {
  PUBLIC = 'public',
  AUTH_REQUIRED = 'auth_required',
  AUTHORIZED = 'authorized',
  ACCESS_DENIED = 'access_denied',
}

export type ModelMetadataTrust = 'verified_local' | 'trusted_remote' | 'inferred' | 'unknown';
export type ModelSizeResolutionState = 'resolving' | 'resolved' | 'unavailable';

export type ModelMemoryFitDecision =
  | 'fits_high_confidence'
  | 'fits_low_confidence'
  | 'borderline'
  | 'likely_oom'
  | 'unknown';

export type ModelMemoryFitConfidence = 'high' | 'medium' | 'low';

export type ModelSpeculativeDecodingMode = 'embedded' | 'draft_model';

export interface ModelSpeculativeDecodingConfig {
  type: 'mtp';
  mode: ModelSpeculativeDecodingMode;
  enabled: boolean;
  maxDraftTokens: number;
  draftArtifactId?: string;
}

export type MtpFallbackReason =
  | 'configured_draft_artifact_missing'
  | 'draft_artifact_unavailable'
  | 'memory_budget'
  | 'initialization_failed'
  | 'completion_failed';

export interface MtpCompletionTelemetry {
  /** Undefined only for telemetry persisted before MTP capability tracking was added. */
  supported?: boolean;
  requested: boolean;
  attempted: boolean;
  fallbackUsed: boolean;
  draftTokens: number;
  draftTokensAccepted: number;
  acceptanceRate?: number;
  fallbackReason?: MtpFallbackReason;
}

export interface InferenceCompletionTelemetry {
  tokensPredicted: number;
  tokensEvaluated: number;
  predictedPerSecond?: number;
  promptPerSecond?: number;
  timeToFirstTokenMs?: number;
  mtp: MtpCompletionTelemetry;
}

export interface EngineSpeculativeDecodingMemoryDiagnostics {
  modelInitResidentDeltaBytes?: number;
  beforeLoadAppBytes?: number;
  afterModelInitAppBytes?: number;
  afterFirstTokenAppBytes?: number;
  modelInitAppDeltaBytes?: number;
  firstTokenAppDeltaBytes?: number;
  beforeLoadPssBytes?: number;
  afterModelInitPssBytes?: number;
  afterFirstTokenPssBytes?: number;
  modelInitPssDeltaBytes?: number;
  firstTokenPssDeltaBytes?: number;
}

export interface EngineSpeculativeDecodingDiagnostics {
  configured: boolean;
  enabled: boolean;
  active: boolean;
  mode?: ModelSpeculativeDecodingMode;
  maxDraftTokens?: number;
  draftArtifactId?: string;
  draftModelBytes?: number;
  fallbackReason?: MtpFallbackReason;
  memory?: EngineSpeculativeDecodingMemoryDiagnostics;
  lastCompletion?: InferenceCompletionTelemetry;
}

export interface ModelGgufMetadata {
  [key: string]: string | number | undefined;
  totalBytes?: number;
  contextLengthTokens?: number;
  architecture?: string;
  sizeLabel?: string;
  nLayers?: number;
  nHeadKv?: number;
  nEmbdHeadK?: number;
  nEmbdHeadV?: number;
  slidingWindowTokens?: number;
}

export interface ModelCapabilitySnapshot {
  heuristicVersion: number;
  modelLayerCount: number | null;
  gpuLayersCeiling: number;
  metadataTrust: ModelMetadataTrust;
  sizeBytes?: number;
  verifiedFileSizeBytes?: number;
  verifiedMaxContextTokens?: number;
  ggufCapabilityDigest?: string;
  sha256?: string;
  lastModifiedAt?: number;
}

export interface ModelVariant {
  roleEvidence?: ModelRoleEvidence[];
  variantId: string;
  fileName: string;
  quantizationLabel: string;
  size: number | null;
  sha256?: string;
  ramFit?: ModelMemoryFitDecision;
  ramFitConfidence?: ModelMemoryFitConfidence;
  isLocal?: boolean;
  chatModalities?: ModelChatModality[];
  artifactRole?: ModelArtifactRole;
  visionSource?: VisionCapabilitySource;
  visionConfidence?: VisionCapabilityConfidence;
  projectorCandidates?: ProjectorArtifact[];
  selectedProjectorId?: string;
  speculativeDecoding?: ModelSpeculativeDecodingConfig;
}

export interface ModelThinkingCapabilitySnapshot {
  /** Set when persisting the native result. Unscoped legacy results need a new probe. */
  fileIdentity?: string;
  runtimeVersion?: string;
  detectedAt: number;
  supportsThinking: boolean;
  canDisableThinking: boolean;
  thinkingStartTag?: string;
  thinkingEndTag?: string;
}

/**
 * Fail-closed marker persisted after an automatic thinking capability probe
 * had to be aborted by the ownership watchdog. While the marker matches the
 * current artifact/runtime/app identity, the optional probe must not run
 * again and block ordinary text chat; it resets when the GGUF artifact, the
 * llama.rn runtime version, or the app version changes, or when the user
 * explicitly retries loading the model.
 */
export interface ModelThinkingProbeBlockedMarker {
  status: 'blocked';
  failedAt: number;
  appVersion?: string;
  runtimeVersion?: string;
  artifactSha256?: string;
  artifactPath?: string;
  artifactSizeBytes?: number;
  artifactModifiedAt?: number;
}

export interface ModelFileIntegrityMarker {
  kind: 'sha256' | 'size';
  sizeBytes: number;
  checkedAt: number;
  sha256?: string;
}

export type ModelArtifactKind =
  | 'main_model'
  | 'multimodal_projector'
  | 'speculative_draft'
  | 'tts_codec'
  | 'lora_adapter';

export type ModelArtifactRequiredInput = 'text' | 'image' | 'audio';

export type ModelArtifactInstallState =
  | 'remote'
  | 'queued'
  | 'downloading'
  | 'verifying'
  | 'paused'
  | 'installed'
  | 'failed'
  | 'missing';

export interface ModelArtifactMetadata {
  id: string;
  kind: ModelArtifactKind;
  requiredFor: ModelArtifactRequiredInput[];
  /** Explicit optional-feature selection; never required for text. */
  selected?: boolean;
  boundToModelIdentity?: string;
  hfRevision?: string;
  remoteFileName: string;
  downloadUrl: string;
  sizeBytes: number | null;
  sha256?: string;
  localPath?: string;
  installState: ModelArtifactInstallState;
  downloadProgress?: number;
  resumeData?: string;
  integrity?: ModelFileIntegrityMarker;
  errorCode?: string;
  errorMessage?: string;
  updatedAt?: number;
}

export interface ModelMetadata {
  roleEvidence?: ModelRoleEvidence[];
  roleValidation?: ModelRoleValidation[];
  /** File-scoped text generation restriction. Runtime observations stay in the local registry. */
  decisionOnly?: { source: 'gguf' | 'runtime'; fileIdentity: string; runtimeVersion: string };
  id: string;
  name: string;
  author: string;
  size: number | null;
  /** Runtime-only catalog state; intentionally omitted from persistent normalization. */
  sizeResolutionState?: ModelSizeResolutionState;
  downloadUrl: string; // HF resolve URL
  allowUnknownSizeDownload?: boolean;
  requiresTreeProbe?: boolean;
  hfRevision?: string;
  resolvedFileName?: string;
  localPath?: string;
  downloadedAt?: number;
  lastModifiedAt?: number;
  sha256?: string;
  downloadIntegrity?: ModelFileIntegrityMarker;
  fitsInRam: boolean | null;
  memoryFitDecision?: ModelMemoryFitDecision;
  memoryFitConfidence?: ModelMemoryFitConfidence;
  metadataTrust?: ModelMetadataTrust;
  gguf?: ModelGgufMetadata;
  accessState: ModelAccessState;
  isGated: boolean;
  isPrivate: boolean;
  lifecycleStatus: LifecycleStatus;
  downloadProgress: number;
  resumeData?: string;
  downloadErrorCode?: string;
  downloadErrorMessage?: string;
  downloadErrorAt?: number;
  maxContextTokens?: number;
  hasVerifiedContextWindow?: boolean;
  capabilitySnapshot?: ModelCapabilitySnapshot;
  parameterSizeLabel?: string;
  /** Repository task for discovery. Independent of verified input modalities. */
  pipelineTag?: string;
  modelType?: string;
  architectures?: string[];
  baseModels?: string[];
  license?: string;
  languages?: string[];
  datasets?: string[];
  quantizedBy?: string;
  modelCreator?: string;
  downloads?: number | null;
  likes?: number | null;
  tags?: string[];
  description?: string;
  variants?: ModelVariant[];
  activeVariantId?: string;
  thinkingCapability?: ModelThinkingCapabilitySnapshot;
  thinkingProbeBlocked?: ModelThinkingProbeBlockedMarker;
  artifacts?: ModelArtifactMetadata[];
  chatModalities?: ModelChatModality[];
  inputCapabilities?: ModelInputCapabilitySnapshot;
  artifactRole?: ModelArtifactRole;
  visionSource?: VisionCapabilitySource;
  visionConfidence?: VisionCapabilityConfidence;
  projectorCandidates?: ProjectorArtifact[];
  selectedProjectorId?: string;
  multimodalReadiness?: MultimodalReadinessState;
  speculativeDecoding?: ModelSpeculativeDecodingConfig;
}

export enum EngineStatus {
  IDLE = 'idle',
  INITIALIZING = 'initializing',
  READY = 'ready',
  ERROR = 'error',
}

export type EngineBackendMode = 'cpu' | 'gpu' | 'npu' | 'unknown';

export type EngineBackendPolicy = 'auto' | 'cpu' | 'gpu' | 'npu';

export type EngineLifecycleEvent =
  | 'low_memory_unload_failed'
  | 'context_operation_unload_timeout'
  | 'context_operation_runtime_timeout'
  | 'thinking_capability_probe_timeout'
  | 'active_completion_unload_timeout'
  | 'model_init_watchdog_timeout';

export type EngineContextRecoveryStatus = 'idle' | 'required' | 'recovering' | 'failed';

export type EngineModelInitProfileSource =
  | 'requested'
  | 'conservative_probe'
  | 'autotune'
  | 'last_good'
  | 'oom_retry'
  | 'cpu_fallback'
  | 'speculative_fallback'
  | 'backend_discovery';

export type EngineModelInitFailureCategory =
  | 'out_of_memory'
  | 'backend_unavailable'
  | 'invalid_configuration'
  | 'model_incompatible'
  | 'cancelled'
  | 'native_error'
  | 'known_oom_upper_bound'
  | 'attempt_limit';

export type EngineBackendInitAttempt = {
  candidate: 'npu' | 'gpu' | 'cpu';
  nGpuLayers: number;
  deviceCount?: number;
  contextSize: number;
  nBatch?: number;
  nUbatch?: number;
  cacheTypeK: string;
  cacheTypeV: string;
  stateCacheBudgetMb: number;
  stateCacheMaxCheckpoints: number;
  stateCacheEnabled: boolean;
  stateCacheEligibility: 'eligible' | 'ineligible' | 'unknown';
  stateCachePolicyReason: string;
  stateCachePolicyVersion: number;
  promptStateCacheBytes: number;
  stateCacheArchitecture?: string;
  speculativeEnabled: boolean;
  profileSource: EngineModelInitProfileSource;
  probableOom: boolean;
  durationMs: number;
  outcome: 'success' | 'error' | 'skipped';
  failureCategory?: EngineModelInitFailureCategory;
  actualGpu?: boolean;
  reasonNoGPU?: string;
};

/** Method shape only: does not prove native bindings, model support, resources, or device validation. */
export interface LlamaRuntimeDiagnostics {
  packageVersion: string;
  moduleLoadState: 'not_loaded' | 'loaded' | 'load_failed' | 'unavailable_on_web';
  buildInfoSource: 'js_package';
  buildInfo?: { number?: string; commit?: string };
  nativeBinaryVersion: 'unverified';
  moduleApiShape: {
    status: 'not_checked' | 'available' | 'missing_methods';
    missingMethods: string[];
  };
  activeContextApiShape: {
    status: 'no_active_context' | 'available' | 'missing_methods';
    missingMethods: string[];
  };
}

export interface EngineDiagnostics {
  comparison?: import('../services/LLMEngineService.parallel').ComparisonMemoryProfile;
  generation?: {
    outputMode: 'text' | 'json_object' | 'json_schema' | 'gbnf';
    templateSource: 'custom' | 'model';
    formatter: 'jinja' | 'llama-chat' | 'unknown';
    nProbs: number;
    prefill: boolean;
    hasPrefillText: boolean;
    reusedPromptTokens?: number;
    probabilities?: { retainedTokens: number; truncated: boolean };
    timings?: Omit<InferenceCompletionTelemetry, 'mtp'>;
  };
  requestedAdvancedLoad?: ReturnType<typeof import('../utils/advancedLoadProfile').getAdvancedLoadDiagnostics>;
  effectiveAdvancedLoad?: ReturnType<typeof import('../utils/advancedLoadProfile').getAdvancedLoadDiagnostics>;
  runtime?: LlamaRuntimeDiagnostics;
  backendMode: EngineBackendMode;
  backendDevices: string[];
  backendDeviceCount?: number;
  reasonNoGPU?: string;
  systemInfo?: string;
  androidLib?: string;
  requestedGpuLayers?: number;
  loadedGpuLayers?: number;
  actualGpuAccelerated?: boolean;
  requestedBackendPolicy?: EngineBackendPolicy;
  effectiveBackendPolicy?: EngineBackendPolicy;
  backendPolicyReasons?: string[];
  backendInitAttempts?: EngineBackendInitAttempt[];
  initGpuLayers?: number;
  initDevices?: string[];
  initDeviceCount?: number;
  initCacheTypeK?: string;
  initCacheTypeV?: string;
  initFlashAttnType?: 'auto' | 'on' | 'off';
  initUseMmap?: boolean;
  initUseMlock?: boolean;
  initNParallel?: number;
  initNThreads?: number;
  initCpuMask?: string;
  initCpuStrict?: boolean;
  initNBatch?: number;
  initNUbatch?: number;
  initKvUnified?: boolean;
  stateCacheBudgetMb?: number;
  stateCacheMaxCheckpoints?: number;
  stateCacheEnabled?: boolean;
  stateCacheEligibility?: 'eligible' | 'ineligible' | 'unknown';
  stateCachePolicyReason?: string;
  stateCachePolicyVersion?: number;
  promptStateCacheBytes?: number;
  stateCacheArchitecture?: string;
  lastLifecycleEvent?: EngineLifecycleEvent;
  lastLifecycleError?: string;
  contextRecoveryStatus?: EngineContextRecoveryStatus;
  multimodal?: MultimodalDiagnosticsSummary;
  speculativeDecoding?: EngineSpeculativeDecodingDiagnostics;
}

export interface EngineState {
  /** A refused load leaves the engine idle. The draft can still retry its own model. */
  blockedLoadModelId?: string;
  /** Original chat owner during autotune. Null means no owner, undefined means no reservation. */
  autotuneOwnerModelId?: string | null;
  auxiliaryOperation?: boolean;
  auxiliaryRestoreError?: string;
  status: EngineStatus;
  activeModelId?: string;
  loadProgress: number;
  lastError?: string;
  diagnostics?: EngineDiagnostics;
}
