import DeviceInfo from 'react-native-device-info';
import { AppState } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as RNFS from 'react-native-fs';
import { useDownloadStore } from '../store/downloadStore';
import { hasNonStandaloneGgufSelection, isSplitGgufDownloadUrl, isSplitGgufFileName } from '../utils/ggufSelection';
import {
  ModelAccessState,
  type ModelMemoryFitConfidence,
  type ModelMemoryFitDecision,
  type ModelArtifactMetadata,
  ModelMetadata,
  LifecycleStatus,
} from '../types/models';
import type { ProjectorArtifact, ProjectorMatchStatus } from '../types/multimodal';
import type { ModelDownloadRequestOptions } from '../types/downloads';
import { registry } from './LocalStorageRegistry';
import { getModelsDir } from './FileSystemSetup';
import { AppError, toAppError } from './AppError';
import { huggingFaceTokenService } from './HuggingFaceTokenService';
import { isHuggingFaceUrl, resolveHuggingFaceResolveIdentity } from '../utils/huggingFaceUrls';
import {
  getCandidateCompanionArtifactDownloadFileNames,
  getCandidateModelDownloadFileNames,
  getCandidateProjectorDownloadFileNames,
} from '../utils/modelFiles';
import { estimateFastMemoryFit } from '../memory/estimator';
import { fileUriToNativePath, isValidLocalFileName, safeJoinModelPath } from '../utils/safeFilePath';
import { DECIMAL_GIGABYTE, isStoredProjectorArtifact, normalizePositiveByteSize } from '../utils/modelSize';
import { getModelMemoryFitInputSizeBytes } from '../utils/memoryFit';
import { hardwareListenerService, type HardwareStatus } from './HardwareListenerService';
import { getModelLoadParametersForModel, getSettings, subscribeSettings } from './SettingsStore';
import { backgroundTaskService } from './BackgroundTaskService';
import { notificationService, type DownloadErrorReason } from './NotificationService';
import { PrivateStorageUnavailableError, getPrivateStorageHealthSnapshot, isPrivateStorageWritable } from './storage';
import { GgufValidationError, validateGgufFileHeader } from '../utils/ggufValidation';
import { normalizeSha256Digest } from '../utils/sha256';
import { getInstalledThinkingCapability, isSameModelFile } from '../utils/modelThinkingProbe';
import { normalizeDownloadResumeData } from '../utils/downloadResumeData';
import { getCompanionSourceIdentity, getManagedCompanionArtifacts, isManagedCompanionArtifact, getCompanionBindingIdentity,
  deriveArtifactsFromLegacyModel,
  getProjectorArtifacts,
} from '../utils/modelArtifacts';
import {
  getConfiguredMtpDraftArtifact,
  getSelectedMtpDraftArtifact,
} from '../utils/modelSpeculativeDecoding';
import { canonicalizeProjectorCandidateAliases } from '../utils/projectorIdentity';
import { resolveActiveModelVariant } from '../utils/activeModelVariant';
import {
  getEffectiveActiveVariantProjectorCandidates,
  getEffectiveActiveVariantSelectedProjectorId,
} from '../utils/modelCapabilities';
import {
  getAllModelProjectorCandidates,
  getProjectorStateUpdates,
  updateEffectiveProjectorCandidate,
} from '../utils/effectiveProjectorState';
import { projectorArtifactService } from './ProjectorArtifactService';
import { llmEngineService } from './LLMEngineService';

/** A concrete file lease blocked this mutation; ordinary download failures remain distinct. */
export class ModelFileLeaseBusyError extends AppError {
  constructor() {
    super('action_failed', 'Model files are in use by another operation. Retry after it finishes.');
    this.name = 'ModelFileLeaseBusyError';
  }
}

function ignorePrivateStorageUnavailableDuringDownloadStop(error: unknown, scope: string): boolean {
  if (isPrivateStorageUnavailableError(error)) {
    console.warn(`[ModelDownloadManager] Skipped persisting ${scope} while private storage is blocked`, summarizeErrorForLog(error));
    return true;
  }

  return false;
}

function setDownloadRuntimeStateForStorageStop(
  nextState: Partial<ReturnType<typeof useDownloadStore.getState>>,
  scope: string,
): void {
  try {
    useDownloadStore.setState(nextState);
  } catch (error) {
    if (!ignorePrivateStorageUnavailableDuringDownloadStop(error, scope)) {
      throw error;
    }
  }
}

function isPrivateStorageUnavailableError(error: unknown): error is PrivateStorageUnavailableError {
  return error instanceof PrivateStorageUnavailableError
    || (error instanceof Error && error.name === 'PrivateStorageUnavailableError');
}

function assertPrivateStorageWritableForDownloadMutation(): void {
  if (isPrivateStorageWritable()) {
    return;
  }

  const health = getPrivateStorageHealthSnapshot();
  throw new PrivateStorageUnavailableError(health.reason ?? 'unknown', health);
}

function safeNormalizeResumeSnapshotValue(
  snapshot: unknown,
  {
    modelId,
    scope,
  }: {
    modelId: string;
    scope: string;
  },
): string | undefined {
  const resumeData = normalizeDownloadResumeData(snapshot);
  if (!resumeData && snapshot != null) {
    try {
      console.warn(`[ModelDownloadManager] Dropped unsafe or empty resume snapshot for ${modelId} (${scope})`);
    } catch {
      // ignore secondary logging errors
    }
  }

  return resumeData;
}

function safeNormalizeResumeSnapshot(
  resumable: { savable?: () => unknown } | null | undefined,
  {
    modelId,
    scope,
  }: {
    modelId: string;
    scope: string;
  },
): string | undefined {
  if (!resumable || typeof resumable.savable !== 'function') {
    return undefined;
  }

  let snapshot: unknown;
  try {
    snapshot = resumable.savable();
  } catch (error) {
    try {
      console.warn(`[ModelDownloadManager] Failed to snapshot resumable state for ${modelId} (${scope})`, summarizeErrorForLog(error));
    } catch {
      // ignore secondary logging errors
    }
    return undefined;
  }

  return safeNormalizeResumeSnapshotValue(snapshot, { modelId, scope });
}

function decodeUrlPathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function splitRepoIdPath(repoId: string): string[] {
  return repoId
    .trim()
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function isTrustedHuggingFaceResolveUrlForRepo(url: string, repoId: string): boolean {
  if (!isHuggingFaceUrl(url)) {
    return false;
  }

  const expectedRepoSegments = splitRepoIdPath(repoId);
  if (expectedRepoSegments.length === 0) {
    return false;
  }

  try {
    const parsed = new URL(url);
    const pathSegments = parsed.pathname
      .split('/')
      .filter((segment) => segment.length > 0)
      .map(decodeUrlPathSegment);

    if (pathSegments.some((segment) => segment === null)) {
      return false;
    }

    if (pathSegments.length < expectedRepoSegments.length + 2) {
      return false;
    }

    const repoMatches = expectedRepoSegments.every((segment, index) => (
      pathSegments[index] === segment
    ));

    return repoMatches && pathSegments[expectedRepoSegments.length] === 'resolve';
  } catch {
    return false;
  }
}

type ActiveDownloadJob = {
  modelId: string;
  jobToken: number;
  resumable: ReturnType<typeof FileSystem.createDownloadResumable> | null;
  activeArtifact?: 'model' | 'projector' | 'speculative_draft';
  activeProjectorId?: string;
  activeProjector?: ProjectorArtifact;
  activeModelArtifactId?: string;
  activeModelArtifact?: ModelArtifactMetadata;
  stopReason: 'pause' | 'cancel' | null;
  /** Native file reads/hashing cannot be cancelled by dropping queue state. */
  verificationCount?: number;
  verificationSettled?: Promise<void>;
  /** Actual job callback settlement, including deferred cancel cleanup. */
  settled?: Promise<void>;
  deferredCancelCleanupFileNames?: string[];
};

type DownloadVerificationResult = {
  integrity: 'sha256' | 'size' | 'unverified';
  sha256?: string;
  sizeBytes: number;
};

type CorruptedDownloadProtectionOptions = {
  excludeModelId?: string;
  excludeProjector?: Pick<ProjectorArtifact, 'ownerModelId' | 'id'>;
  excludeModelArtifact?: { ownerModelId: string; id: string };
};

type VerifyChecksumOptions = {
  cleanupProtection?: CorruptedDownloadProtectionOptions;
};

type ProjectorDownloadResult = {
  projector: ProjectorArtifact;
  sizeBytes: number | null;
};

type ModelArtifactDownloadResult = {
  artifact: ModelArtifactMetadata;
  sizeBytes: number | null;
};

type DownloadMemoryFitSummary = {
  fitsInRam: boolean | null;
  decision: ModelMemoryFitDecision;
  confidence: ModelMemoryFitConfidence;
};

type ReusableModelDownloadFile = {
  fileName: string;
  localUri: string;
  verification: DownloadVerificationResult;
};

type ReusableProjectorDownloadFile = {
  fileName: string;
  sizeBytes: number | null;
};

type ReusableModelArtifactDownloadFile = {
  fileName: string;
  sizeBytes: number | null;
};

type ResumeDiskPlanning = {
  requiredBytes: number;
  resumeData: string | undefined;
};

type PartialDownloadInspectionResult =
  | { status: 'valid'; sizeBytes: number }
  | { status: 'invalid' }
  | { status: 'missing' };

const SENSITIVE_ERROR_DETAIL_KEYS = new Set([
  'uri',
  'localuri',
  'path',
  'localpath',
  'nativepath',
  'filepath',
  'absolutepath',
  'filename',
  'filenames',
  'candidate',
  'candidates',
  'projectorid',
  'artifactid',
  'ownervariantid',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSensitiveErrorDetailKey(key: string): boolean {
  const normalizedKey = key.toLowerCase();
  return SENSITIVE_ERROR_DETAIL_KEYS.has(normalizedKey)
    || normalizedKey.endsWith('uri')
    || normalizedKey.endsWith('path');
}

function isSensitivePathLikeString(value: string): boolean {
  const normalizedValue = value.replace(/\\/g, '/');
  return /^file:\/\//i.test(normalizedValue)
    || normalizedValue.includes('/models/')
    || normalizedValue.includes('test-dir/models')
    || /^[A-Za-z]:\//.test(normalizedValue);
}

function sanitizeDownloadErrorMessage(value: string): string {
  return value
    .replace(/file:\/\/[^'"),;\r\n]+?\.(?:gguf|bin|safetensors|tmp|part|download)\b/giu, '[path]')
    .replace(/[A-Za-z]:[\\/][^'"),;\r\n]+?\.(?:gguf|bin|safetensors|tmp|part|download)\b/gu, '[path]')
    .replace(/(?:\/data\/user|\/storage\/emulated|\/private|\/var\/mobile|test-dir\/models|test-cache\/models|[^\s'"),;]+\/models\/)[^'"),;\r\n]+?\.(?:gguf|bin|safetensors|tmp|part|download)\b/giu, '[path]')
    .replace(/file:\/\/[^\s'"),]+/giu, '[path]')
    .replace(/[A-Za-z]:[\\/][^\s'"),]+/gu, '[path]')
    .replace(/(?:\/data\/user|\/storage\/emulated|\/private|\/var\/mobile|test-dir\/models|test-cache\/models|[^\s'"),]+\/models\/)[^\s'"),]+/giu, '[path]');
}

function sanitizeErrorLogValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const sanitizedValue = sanitizeDownloadErrorMessage(value);
    return isSensitivePathLikeString(sanitizedValue) ? '[redacted-path]' : sanitizedValue;
  }

  if (Array.isArray(value)) {
    return value.map(sanitizeErrorLogValue);
  }

  if (isPlainObject(value)) {
    return sanitizeErrorDetails(value);
  }

  return value;
}

function sanitizeErrorDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!details) {
    return undefined;
  }

  const sanitizedDetails: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (isSensitiveErrorDetailKey(key)) {
      continue;
    }

    sanitizedDetails[key] = sanitizeErrorLogValue(value);
  }

  return Object.keys(sanitizedDetails).length > 0 ? sanitizedDetails : undefined;
}

function getPathCategory(localUri: string): 'model_storage' | 'local_file' {
  const modelsDir = getModelsDir();
  return modelsDir && localUri.startsWith(modelsDir) ? 'model_storage' : 'local_file';
}

function buildVerificationErrorDetails(
  artifact: Pick<ModelMetadata, 'id'>,
  localUri: string,
  details?: Record<string, unknown>,
): Record<string, unknown> {
  const projector = artifact as Partial<Pick<ProjectorArtifact, 'ownerModelId' | 'ownerVariantId'>>;
  const isProjector = typeof projector.ownerModelId === 'string' && projector.ownerModelId.length > 0;
  return {
    modelId: projector.ownerModelId ?? artifact.id,
    artifactKind: isProjector ? 'projector' : 'model',
    ...(isProjector ? {} : { artifactId: artifact.id }),
    pathCategory: getPathCategory(localUri),
    ...(sanitizeErrorDetails(details) ?? {}),
  };
}

function toSanitizedDownloadAppError(
  error: unknown,
  fallbackCode: Parameters<typeof toAppError>[1] = 'action_failed',
): AppError {
  const appError = toAppError(error, fallbackCode);
  return new AppError(appError.code, sanitizeDownloadErrorMessage(appError.message), {
    details: sanitizeErrorDetails(appError.details),
  });
}

function summarizeErrorForLog(error: unknown): Record<string, unknown> {
  const appError = toSanitizedDownloadAppError(error);
  const details = appError.details;
  return {
    name: error instanceof Error ? error.name : appError.name,
    code: appError.code,
    message: sanitizeErrorLogValue(appError.message),
    ...(details ? { details } : {}),
  };
}

function buildDownloadIntegrityMarker(
  verification: DownloadVerificationResult,
): ModelMetadata['downloadIntegrity'] {
  if (verification.integrity === 'unverified') {
    return undefined;
  }

  return {
    kind: verification.integrity,
    sizeBytes: verification.sizeBytes,
    checkedAt: Date.now(),
    ...(verification.sha256 ? { sha256: verification.sha256 } : {}),
  };
}

function shouldDeleteInvalidGgufDownload(reason: GgufValidationError['reason']): boolean {
  return reason !== 'read_failed';
}

function isFileSystemDirectory(info: { isDirectory?: boolean }): boolean {
  return info.isDirectory === true;
}

const REQUIRED_DOWNLOAD_BUFFER_BYTES = DECIMAL_GIGABYTE; // 1 GB

export class ModelDownloadManager {
  private static instance: ModelDownloadManager | undefined;
  private static modelFileMutationCount = 0;
  private activeJob: ActiveDownloadJob | null = null;
  private nextJobToken = 0;
  private isProcessing = false;
  private queueProcessingHoldCount = 0;
  private downloadStoreUnsubscribe?: () => void;
  private hwUnsubscribe?: () => void;
  private settingsUnsubscribe?: () => void;

  private constructor() {
    // Subscribe to store changes to trigger queue processing
    this.downloadStoreUnsubscribe = useDownloadStore.subscribe(
      (state) => `${state.activeDownloadId ?? ''}|${state.queue.map((model) => `${model.id}:${model.lifecycleStatus}`).join(',')}`,
      () => { void this.processQueue(); },
    );

    let lastAllowCellularDownloads = getSettings().allowCellularDownloads;
    this.settingsUnsubscribe = subscribeSettings((settings) => {
      if (settings.allowCellularDownloads === lastAllowCellularDownloads) {
        return;
      }

      lastAllowCellularDownloads = settings.allowCellularDownloads;
      const status = hardwareListenerService.getCurrentStatus();

      if (status.networkType === 'cellular' && settings.allowCellularDownloads === false) {
        void this.handleHardwareStatusChange(status);
        return;
      }

      void this.processQueue();
    });

    this.hwUnsubscribe = hardwareListenerService.subscribe((status) => {
      void this.handleHardwareStatusChange(status);
    });
    // Initial check
    void this.processQueue();
  }

  /** A published file or an empty queue does not guarantee that the last job has released its lease. */
  public static hasPendingModelFileWork(): boolean {
    const instance = ModelDownloadManager.instance;
    return ModelDownloadManager.modelFileMutationCount > 0 || Boolean(instance?.activeJob || instance?.isProcessing)
      || (instance?.queueProcessingHoldCount ?? 0) > 0;
  }

  public static async runWithIdleModelDownloads<T>(operation: () => Promise<T>): Promise<T> {
    if (ModelDownloadManager.hasPendingModelFileWork()) {
      if (ModelDownloadManager.modelFileMutationCount > 0) throw new ModelFileLeaseBusyError();
      throw new AppError('action_failed', 'Model files are in use by another operation. Retry after it finishes.');
    }
    ModelDownloadManager.modelFileMutationCount += 1;
    try {
      return await operation();
    } finally {
      ModelDownloadManager.modelFileMutationCount -= 1;
      void ModelDownloadManager.instance?.processQueue();
    }
  }

  public static getInstance(): ModelDownloadManager {
    if (!ModelDownloadManager.instance) {
      ModelDownloadManager.instance = new ModelDownloadManager();
    }
    return ModelDownloadManager.instance;
  }

  public static async resetRuntimeForPrivateStorageReset(): Promise<void> {
    if (!ModelDownloadManager.instance) {
      return;
    }

    const instance = ModelDownloadManager.instance;
    await instance.stopActiveJobForPrivateStorageReset({ clearQueue: true });
    instance.dispose();
    ModelDownloadManager.instance = undefined;
  }

  public static async stopRuntimeForPrivateStorageBlocked(): Promise<void> {
    if (!ModelDownloadManager.instance) {
      return;
    }

    await ModelDownloadManager.instance.stopActiveJobForPrivateStorageReset({ clearQueue: false });
  }

  public resumeQueueIfStorageReady(): void {
    void this.processQueue();
  }

  public dispose(): void {
    this.downloadStoreUnsubscribe?.();
    this.downloadStoreUnsubscribe = undefined;
    this.settingsUnsubscribe?.();
    this.settingsUnsubscribe = undefined;
    this.hwUnsubscribe?.();
    this.hwUnsubscribe = undefined;
  }

  private getDownloadFailureUpdates(error: unknown, resumeData?: string): Partial<ModelMetadata> {
    const appError = toSanitizedDownloadAppError(error);
    const shouldDiscardResumeData = appError.code === 'download_verification_failed'
      || appError.code === 'download_file_missing';

    return {
      lifecycleStatus: LifecycleStatus.FAILED,
      resumeData: shouldDiscardResumeData ? undefined : resumeData,
      ...(shouldDiscardResumeData ? { downloadProgress: 0, downloadIntegrity: undefined } : {}),
      downloadErrorCode: appError.code,
      downloadErrorMessage: appError.message,
      downloadErrorAt: Date.now(),
    };
  }

  private resolveProjectorForDownload(model: ModelMetadata): ProjectorArtifact | null {
    const resolution = projectorArtifactService.resolveProjectorForModel(model);

    return resolution.selectedProjector
      ? {
        ...resolution.selectedProjector,
        matchReason: resolution.reason,
      }
      : null;
  }

  private resolveSpeculativeDraftForDownload(
    model: ModelMetadata,
    downloadOptions?: ModelDownloadRequestOptions,
  ): ModelArtifactMetadata | null {
    if (downloadOptions?.companionArtifactId) {
      const artifact = getManagedCompanionArtifacts(model).find(item => item.id === downloadOptions.companionArtifactId);
      return artifact ? { ...artifact } : null;
    }
    if (downloadOptions?.includeOptionalMtpDraft === true) {
      const configuredArtifact = getConfiguredMtpDraftArtifact(model);
      return configuredArtifact ? { ...configuredArtifact } : null;
    }

    const mtpEnabledOverride = getModelLoadParametersForModel(model.id).mtpEnabled;
    const artifact = getSelectedMtpDraftArtifact(model, mtpEnabledOverride);
    return artifact ? { ...artifact } : null;
  }

  private getCompanionArtifactDownloadFileNameCandidates(
    modelId: string,
    artifact: Pick<ModelArtifactMetadata, 'id' | 'remoteFileName' | 'hfRevision' | 'localPath'>,
  ): string[] {
    return getCandidateCompanionArtifactDownloadFileNames(modelId, artifact);
  }

  private getProjectorDownloadFileNameCandidates(
    projector: Pick<ProjectorArtifact, 'id' | 'repoId' | 'fileName' | 'hfRevision' | 'ownerModelId' | 'ownerVariantId' | 'localPath'>,
  ): string[] {
    return Array.from(new Set([
      ...(isValidLocalFileName(projector.localPath) ? [projector.localPath] : []),
      ...getCandidateProjectorDownloadFileNames(projector, { includeRawFileName: false }),
    ]));
  }

  private getProjectorFileNameCandidatesForProtection(
    projector: Pick<ProjectorArtifact, 'id' | 'repoId' | 'fileName' | 'hfRevision' | 'ownerModelId' | 'ownerVariantId' | 'localPath'>,
  ): string[] {
    return Array.from(new Set([
      ...(isValidLocalFileName(projector.localPath) ? [projector.localPath] : []),
      ...getCandidateProjectorDownloadFileNames(projector),
    ]));
  }

  private isActiveQueuedModelFileOwner(model: Pick<ModelMetadata, 'lifecycleStatus'>): boolean {
    return model.lifecycleStatus === LifecycleStatus.QUEUED
      || model.lifecycleStatus === LifecycleStatus.PAUSED
      || model.lifecycleStatus === LifecycleStatus.DOWNLOADING
      || model.lifecycleStatus === LifecycleStatus.VERIFYING;
  }

  private isActiveQueuedProjectorFileOwner(projector: Pick<ProjectorArtifact, 'lifecycleStatus'>): boolean {
    return projector.lifecycleStatus === 'queued'
      || projector.lifecycleStatus === 'paused'
      || projector.lifecycleStatus === 'downloading';
  }

  private isActiveQueuedModelArtifactFileOwner(
    artifact: Pick<ModelArtifactMetadata, 'installState'>,
  ): boolean {
    return artifact.installState === 'queued'
      || artifact.installState === 'downloading'
      || artifact.installState === 'verifying'
      || artifact.installState === 'failed';
  }

  private getProtectedQueuedDownloadFileNames(options: {
    excludeModelId?: string;
    excludeProjector?: Pick<ProjectorArtifact, 'ownerModelId' | 'id'>;
    excludeModelArtifact?: { ownerModelId: string; id: string };
  } = {}): Set<string> {
    const protectedFileNames = new Set<string>();

    for (const model of useDownloadStore.getState().queue) {
      if (this.isActiveQueuedModelFileOwner(model) && model.id !== options.excludeModelId) {
        for (const fileName of this.getDownloadFileNameCandidates(model)) {
          protectedFileNames.add(fileName);
        }
      }

      for (const projector of getAllModelProjectorCandidates(model)) {
        if (model.id === options.excludeModelId) {
          continue;
        }

        const isExcludedProjector = options.excludeProjector
          && projector.ownerModelId === options.excludeProjector.ownerModelId
          && projector.id === options.excludeProjector.id;
        if (isExcludedProjector || !this.isActiveQueuedProjectorFileOwner(projector)) {
          continue;
        }

        for (const fileName of this.getProjectorFileNameCandidatesForProtection(projector)) {
          protectedFileNames.add(fileName);
        }
      }

      for (const artifact of getManagedCompanionArtifacts(model)) {
        const isExcludedArtifact = options.excludeModelArtifact
          && model.id === options.excludeModelArtifact.ownerModelId
          && artifact.id === options.excludeModelArtifact.id;
        if (isExcludedArtifact || !this.isActiveQueuedModelArtifactFileOwner(artifact)) {
          continue;
        }

        for (const fileName of this.getCompanionArtifactDownloadFileNameCandidates(model.id, artifact)) {
          protectedFileNames.add(fileName);
        }
      }
    }

    return protectedFileNames;
  }

  private getUnsafeResumeDownloadFileNames(options: {
    excludeModelId?: string;
    excludeProjector?: Pick<ProjectorArtifact, 'ownerModelId' | 'id'>;
    excludeModelArtifact?: { ownerModelId: string; id: string };
  } = {}): Set<string> {
    return new Set([
      ...this.getProtectedCompletedModelFileNames(options),
      ...this.getProtectedQueuedDownloadFileNames(options),
    ]);
  }

  private updateProjectorState(
    model: ModelMetadata,
    projector: ProjectorArtifact,
    updates: Partial<ProjectorArtifact>,
  ): Partial<ModelMetadata> {
    const nextModel = updateEffectiveProjectorCandidate(model, projector.id, updates, projector);
    return getProjectorStateUpdates(model, nextModel);
  }

  private updateModelArtifactState(
    model: ModelMetadata,
    artifactId: string,
    updates: Partial<ModelArtifactMetadata>,
  ): Partial<ModelMetadata> {
    let didUpdate = false;
    const artifacts = model.artifacts?.map((artifact) => {
      if (artifact.id !== artifactId || !isManagedCompanionArtifact(artifact)) {
        return artifact;
      }

      didUpdate = true;
      return { ...artifact, ...updates, updatedAt: Date.now() };
    });

    return didUpdate ? { artifacts } : {};
  }

  private updateQueuedModelArtifact(
    modelId: string,
    fallbackModel: ModelMetadata,
    artifact: Pick<ModelArtifactMetadata, 'id'>,
    updates: Partial<ModelArtifactMetadata>,
  ): void {
    const { updateModelInQueue } = useDownloadStore.getState();
    const queuedModel = this.getQueuedModel(modelId, fallbackModel);
    const artifactUpdates = this.updateModelArtifactState(queuedModel, artifact.id, updates);
    if (Object.keys(artifactUpdates).length > 0) {
      updateModelInQueue(modelId, artifactUpdates);
    }
  }

  private getQueuedModel(modelId: string, fallbackModel: ModelMetadata): ModelMetadata {
    return useDownloadStore.getState().queue.find((queuedModel) => queuedModel.id === modelId) ?? fallbackModel;
  }

  private getSafePartialDownloadSizeBytes(info: { exists?: boolean; isDirectory?: boolean; size?: number }): number | null {
    if (!info.exists || isFileSystemDirectory(info)) {
      return null;
    }

    return typeof info.size === 'number' && Number.isFinite(info.size) && info.size > 0
      ? Math.round(info.size)
      : null;
  }

  private async findExistingPartialDownloadSizeBytes(
    modelsDir: string,
    fileNameCandidates: string[],
    unsafeFileNames: ReadonlySet<string> = new Set<string>(),
  ): Promise<PartialDownloadInspectionResult> {
    let foundUnsafeExistingPartial = false;

    for (const fileName of Array.from(new Set(fileNameCandidates))) {
      const localUri = safeJoinModelPath(modelsDir, fileName);
      if (!localUri) {
        continue;
      }

      try {
        const info = await FileSystem.getInfoAsync(localUri);
        const partialSizeBytes = this.getSafePartialDownloadSizeBytes(info);
        if (partialSizeBytes !== null) {
          if (unsafeFileNames.has(fileName)) {
            foundUnsafeExistingPartial = true;
            continue;
          }

          return { status: 'valid', sizeBytes: partialSizeBytes };
        }
      } catch (error) {
        console.warn('[ModelDownloadManager] Failed to inspect resumable partial during disk planning', {
          artifactKind: 'model',
          pathCategory: 'model_storage',
          ...summarizeErrorForLog(error),
        });
      }
    }

    return foundUnsafeExistingPartial ? { status: 'invalid' } : { status: 'missing' };
  }

  private async planResumeDiskRequirement({
    expectedSizeBytes,
    fileNameCandidates,
    modelsDir,
    resumeData,
    unsafeFileNames = new Set<string>(),
  }: {
    expectedSizeBytes: number | null;
    fileNameCandidates: string[];
    modelsDir: string;
    resumeData: unknown;
    unsafeFileNames?: ReadonlySet<string>;
  }): Promise<ResumeDiskPlanning> {
    const fullRequiredBytes = expectedSizeBytes ?? 0;
    const normalizedResumeData = normalizeDownloadResumeData(resumeData);
    if (!normalizedResumeData) {
      return { requiredBytes: fullRequiredBytes, resumeData: undefined };
    }

    const partialInspection = await this.findExistingPartialDownloadSizeBytes(modelsDir, fileNameCandidates, unsafeFileNames);
    if (
      partialInspection.status !== 'valid'
      || (expectedSizeBytes !== null && partialInspection.sizeBytes > expectedSizeBytes)
    ) {
      return { requiredBytes: fullRequiredBytes, resumeData: undefined };
    }

    return {
      requiredBytes: expectedSizeBytes === null
        ? 0
        : Math.max(0, expectedSizeBytes - partialInspection.sizeBytes),
      resumeData: normalizedResumeData,
    };
  }

  private hasPartialResumeOrProgressState(artifact: {
    resumeData?: unknown;
    downloadProgress?: number;
  }): boolean {
    return artifact.resumeData != null
      || (
        typeof artifact.downloadProgress === 'number'
        && Number.isFinite(artifact.downloadProgress)
        && artifact.downloadProgress > 0
        && artifact.downloadProgress < 1
      );
  }

  private async resolveReusableModelFile(
    model: Pick<ModelMetadata, 'id' | 'localPath' | 'size' | 'sha256' | 'downloadProgress' | 'downloadIntegrity' | 'metadataTrust'>,
    modelsDir: string,
  ): Promise<ReusableModelDownloadFile | null> {
    if (!isValidLocalFileName(model.localPath)) {
      return null;
    }

    const hasVerifiedCheckpoint = model.downloadProgress === 1
      || model.downloadIntegrity !== undefined
      || model.metadataTrust === 'verified_local';
    if (!hasVerifiedCheckpoint) {
      return null;
    }

    const localUri = safeJoinModelPath(modelsDir, model.localPath);
    if (!localUri) {
      return null;
    }

    const fileInfo = await FileSystem.getInfoAsync(localUri);
    if (!fileInfo.exists || isFileSystemDirectory(fileInfo)) {
      return null;
    }

    try {
      return {
        fileName: model.localPath,
        localUri,
        verification: await this.verifyChecksum(model, localUri),
      };
    } catch (error) {
      console.warn(`[ModelDownloadManager] Existing model artifact for ${model.id} cannot be reused`, summarizeErrorForLog(error));
      return null;
    }
  }

  private buildBaseModelCheckpointUpdates({
    model,
    fileName,
    downloadedSize,
    verification,
    preserveExistingVerifiedLocalMetadata,
  }: {
    model: ModelMetadata;
    fileName: string;
    downloadedSize: number | null;
    verification: DownloadVerificationResult;
    preserveExistingVerifiedLocalMetadata: boolean;
  }): Partial<ModelMetadata> {
    const hasTrustedIntegrity = verification.integrity === 'sha256';
    const hasPositiveDownloadedSize = typeof downloadedSize === 'number' && Number.isFinite(downloadedSize) && downloadedSize > 0;
    const existingVerifiedLocalSha256 = preserveExistingVerifiedLocalMetadata && model.metadataTrust === 'verified_local'
      ? normalizeSha256Digest(model.downloadIntegrity?.sha256)
      : undefined;
    const metadataTrust = hasTrustedIntegrity && hasPositiveDownloadedSize
      ? 'verified_local' as const
      : preserveExistingVerifiedLocalMetadata && model.metadataTrust === 'verified_local'
        ? 'verified_local' as const
        : model.metadataTrust === 'verified_local'
          ? undefined
          : model.metadataTrust;
    const shouldCarryForwardGgufMetadata = hasTrustedIntegrity
      || model.metadataTrust === 'trusted_remote'
      || (preserveExistingVerifiedLocalMetadata && model.metadataTrust === 'verified_local');
    const ggufMetadata = shouldCarryForwardGgufMetadata ? model.gguf : undefined;
    const downloadIntegrity = buildDownloadIntegrityMarker(verification);
    const strongestDownloadIntegrity = preserveExistingVerifiedLocalMetadata
      && model.downloadIntegrity?.kind === 'sha256'
      && verification.integrity !== 'sha256'
      ? model.downloadIntegrity
      : downloadIntegrity ?? (preserveExistingVerifiedLocalMetadata ? model.downloadIntegrity : undefined);

    return {
      size: downloadedSize ?? null,
      metadataTrust,
      downloadIntegrity: strongestDownloadIntegrity,
      // A mutable source can return different bytes of the same size without a
      // published digest. Only reuse retains a previous native operation check.
      roleValidation: preserveExistingVerifiedLocalMetadata ? model.roleValidation : undefined,
      thinkingCapability: undefined,
      thinkingProbeBlocked: undefined,
      gguf: shouldCarryForwardGgufMetadata && hasPositiveDownloadedSize
        ? {
          ...(ggufMetadata ?? {}),
          totalBytes: Math.round(downloadedSize),
        }
        : ggufMetadata,
      localPath: fileName,
      downloadProgress: 1,
      allowUnknownSizeDownload: false,
      resumeData: undefined,
      downloadErrorAt: undefined,
      downloadErrorCode: undefined,
      downloadErrorMessage: undefined,
      sha256: verification.sha256 ?? normalizeSha256Digest(model.sha256) ?? existingVerifiedLocalSha256,
    };
  }

  private buildProjectorQueueUpdates(
    model: ModelMetadata,
    projector: ProjectorArtifact,
    updates: Partial<ProjectorArtifact>,
  ): Partial<ModelMetadata> {
    return this.updateProjectorState(model, projector, {
      matchStatus: projector.matchStatus,
      matchReason: projector.matchReason,
      ...updates,
    });
  }

  private updateQueuedProjector(
    modelId: string,
    fallbackModel: ModelMetadata,
    projector: ProjectorArtifact,
    updates: Partial<ProjectorArtifact>,
  ): void {
    const { updateModelInQueue } = useDownloadStore.getState();
    const queuedModel = this.getQueuedModel(modelId, fallbackModel);
    const queueUpdates = this.buildProjectorQueueUpdates(queuedModel, projector, updates);
    if (Object.keys(queueUpdates).length > 0) {
      updateModelInQueue(modelId, queueUpdates);
    }
  }

  private getProjectorFailureUpdates(
    model: ModelMetadata,
    projector: ProjectorArtifact | undefined,
    error: unknown,
    resumeData?: string,
  ): Partial<ModelMetadata> {
    if (!projector) {
      return {};
    }

    const appError = toSanitizedDownloadAppError(error);
    const shouldDiscardResumeData = appError.code === 'download_verification_failed'
      || appError.code === 'download_file_missing';
    const normalizedResumeData = shouldDiscardResumeData ? undefined : resumeData;
    const shouldClearLocalPath = shouldDiscardResumeData
      || (appError.code === 'download_disk_space_low' && normalizedResumeData === undefined);
    return this.updateProjectorState(model, projector, {
      lifecycleStatus: 'failed',
      matchStatus: 'failed',
      matchReason: appError.code,
      resumeData: normalizedResumeData,
      ...(normalizedResumeData
        ? {}
        : {
          ...(shouldClearLocalPath ? { localPath: undefined } : {}),
          downloadProgress: undefined,
        }),
    });
  }

  private buildTextReadyModelAfterProjectorFailure({
    model,
    projectorFailureUpdates,
    memoryFit,
  }: {
    model: ModelMetadata;
    projectorFailureUpdates: Partial<ModelMetadata>;
    memoryFit: DownloadMemoryFitSummary;
  }): ModelMetadata {
    return {
      ...model,
      ...projectorFailureUpdates,
      fitsInRam: memoryFit.fitsInRam,
      memoryFitDecision: memoryFit.decision,
      memoryFitConfidence: memoryFit.confidence,
      downloadedAt: Date.now(),
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      downloadProgress: 1,
      resumeData: undefined,
      downloadErrorAt: undefined,
      downloadErrorCode: undefined,
      downloadErrorMessage: undefined,
    };
  }

  private buildInstalledModelAfterCompanionFailure({
    model,
    companionFailureUpdates,
    reusableModelFile,
  }: {
    model: ModelMetadata;
    companionFailureUpdates: Partial<ModelMetadata>;
    reusableModelFile: ReusableModelDownloadFile;
  }): ModelMetadata {
    return {
      ...model,
      ...companionFailureUpdates,
      localPath: reusableModelFile.fileName,
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      downloadProgress: 1,
      resumeData: undefined,
      downloadErrorAt: undefined,
      downloadErrorCode: undefined,
      downloadErrorMessage: undefined,
    };
  }

  private publishDownloadedModel(model: ModelMetadata, reusedBase: boolean): void {
    const current = reusedBase ? registry.getModel(model.id) : undefined;
    registry.updateModel({
      ...model,
      downloadedAt: current && isSameModelFile(model, current) ? current.downloadedAt : model.downloadedAt,
      thinkingCapability: getInstalledThinkingCapability(model, current),
      // The engine checks recovery markers against the actual file at load.
      thinkingProbeBlocked: current?.localPath === model.localPath ? current?.thinkingProbeBlocked : undefined,
    });
  }

  private withSynchronizedArtifacts(model: ModelMetadata): ModelMetadata {
    const activeVariant = resolveActiveModelVariant(model);
    const projectorCandidates = getEffectiveActiveVariantProjectorCandidates(model);
    const selectedProjectorId = getEffectiveActiveVariantSelectedProjectorId(model, projectorCandidates);
    const canonicalAllProjectors = canonicalizeProjectorCandidateAliases(
      getAllModelProjectorCandidates(model),
      model.artifacts,
    );
    const effectiveProjectorIds = new Set(projectorCandidates.map((candidate) => candidate.id));
    const canonicalScopedArtifacts = [
      ...(model.artifacts?.filter((artifact) => artifact.kind !== 'multimodal_projector') ?? []),
      ...canonicalAllProjectors.artifacts.filter((artifact) => effectiveProjectorIds.has(artifact.id)),
    ];
    const hasExplicitActiveVariantModalities = Array.isArray(activeVariant?.chatModalities);
    const artifactProjection: ModelMetadata = {
      ...model,
      chatModalities: activeVariant?.chatModalities ?? model.chatModalities,
      ...(hasExplicitActiveVariantModalities
        ? { inputCapabilities: undefined, multimodalReadiness: undefined }
        : null),
      projectorCandidates,
      selectedProjectorId,
      artifacts: canonicalScopedArtifacts.length > 0 ? canonicalScopedArtifacts : undefined,
    };
    let artifacts = deriveArtifactsFromLegacyModel(artifactProjection, { preferLegacyRuntimeState: true });
    if (hasExplicitActiveVariantModalities) {
      const requiredFor = [
        ...(activeVariant.chatModalities?.includes('vision') ? ['image' as const] : []),
        ...(activeVariant.chatModalities?.includes('audio') ? ['audio' as const] : []),
      ];
      artifacts = artifacts.flatMap((artifact) => {
        if (artifact.kind !== 'multimodal_projector') {
          return [artifact];
        }

        const projector = projectorCandidates.find((candidate) => artifact.id === candidate.id);
        if (!projector || requiredFor.length === 0) {
          return [];
        }

        const preferredPersistedArtifact = canonicalAllProjectors.artifacts.find((candidate) => (
          candidate.id === projector.id
        ));
        const persistedRequiredFor = preferredPersistedArtifact?.requiredFor.filter((requiredInput) => (
          requiredInput !== 'text' && requiredFor.includes(requiredInput)
        ));

        return [{
          ...artifact,
          requiredFor: persistedRequiredFor?.length ? persistedRequiredFor : requiredFor,
        }];
      });
    }
    const artifactIds = new Set(artifacts.map((artifact) => artifact.id));
    artifacts.push(...canonicalAllProjectors.artifacts.filter((artifact) => (
      !artifactIds.has(artifact.id)
      && !effectiveProjectorIds.has(artifact.id)
    )));
    if (artifacts.length > 0) {
      return { ...model, artifacts };
    }

    return model.artifacts?.length ? { ...model, artifacts: undefined } : model;
  }

  private async stopActiveJobForPrivateStorageReset(options: { clearQueue: boolean }): Promise<void> {
    const job = this.activeJob;

    this.queueProcessingHoldCount += 1;
    this.isProcessing = true;

    try {
      if (job) {
        job.stopReason = 'cancel';
      }

      if ((job?.verificationCount ?? 0) > 0 && job?.verificationSettled) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            job.verificationSettled,
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new AppError('action_failed',
                'Model file verification is still running. Retry storage reset after it finishes.')), 10_000);
            }),
          ]);
        } finally {
          if (timeout !== undefined) clearTimeout(timeout);
        }
      }

      this.nextJobToken += 1;
      if (!job || this.activeJob === job) {
        this.activeJob = null;
      }

      if (options.clearQueue) {
        setDownloadRuntimeStateForStorageStop({
          queue: [],
          activeDownloadId: null,
          downloadOptionsByModelId: {},
        }, 'download reset state');
      } else if (job) {
        const currentState = useDownloadStore.getState();
        setDownloadRuntimeStateForStorageStop({
          activeDownloadId: null,
          queue: currentState.queue.map((model) => (
            model.id === job.modelId && (
              model.lifecycleStatus === LifecycleStatus.DOWNLOADING
              || model.lifecycleStatus === LifecycleStatus.VERIFYING
            )
              ? { ...model, lifecycleStatus: LifecycleStatus.QUEUED, downloadProgress: 0 }
              : model
          )),
        }, 'download blocked state');
      } else {
        setDownloadRuntimeStateForStorageStop({ activeDownloadId: null }, 'download blocked idle state');
      }

      if (job?.resumable) {
        try {
          await job.resumable.pauseAsync();
        } catch (error) {
          console.warn(`[ModelDownloadManager] Failed to pause active download during private storage reset for ${job.modelId}`, summarizeErrorForLog(error));
        }
      }

      if (backgroundTaskService.isTaskActive('download')) {
        await backgroundTaskService.stopBackgroundTask('download').catch((error) => {
          console.warn('[ModelDownloadManager] Failed to stop background download task during private storage reset', summarizeErrorForLog(error));
        });
      }
    } finally {
      this.queueProcessingHoldCount = Math.max(0, this.queueProcessingHoldCount - 1);
      if (!job || this.activeJob !== job) {
        this.isProcessing = false;
      }
    }
  }

  /**
   * Check the queue and start next download if idle.
   */
  private async processQueue() {
    if (ModelDownloadManager.modelFileMutationCount > 0 || this.queueProcessingHoldCount > 0) return;
    if (this.isProcessing) return;

    if (!isPrivateStorageWritable()) {
      return;
    }
    
    const {
      queue,
      activeDownloadId,
      downloadOptionsByModelId,
      setActiveDownload,
      updateModelInQueue,
    } = useDownloadStore.getState();
    
    // If already downloading something, stay idle
    if (activeDownloadId) return;

    const next = queue.find((m) => m.lifecycleStatus === LifecycleStatus.QUEUED);

    if (!next) {
      const hasPausedDownloads = queue.some((m) => m.lifecycleStatus === LifecycleStatus.PAUSED);

      // Keep the foreground-service notification around when downloads are paused,
      // so the user can understand why downloads aren't progressing.
      if (hasPausedDownloads) {
        return;
      }

      if (backgroundTaskService.isTaskActive('download')) {
        await backgroundTaskService.stopBackgroundTask('download');
      }
      return;
    }

    const settings = getSettings();
    const hardwareStatus = hardwareListenerService.getCurrentStatus();
    if (hardwareStatus.networkType === 'cellular' && settings.allowCellularDownloads === false) {
      if (next.lifecycleStatus !== LifecycleStatus.QUEUED) {
        const didPersist = await this.persistDownloadStoreMutation(() => {
          updateModelInQueue(next.id, { lifecycleStatus: LifecycleStatus.QUEUED });
        });
        if (!didPersist) {
          return;
        }
      }

      return;
    }

    const jobToken = ++this.nextJobToken;
    let settleJob!: () => void;
    const settled = new Promise<void>(resolve => { settleJob = resolve; });
    this.activeJob = { modelId: next.id, jobToken, resumable: null, stopReason: null, settled };

    this.isProcessing = true;
    try {
      const didPersistActiveDownload = await this.persistDownloadStoreMutation(() => {
        setActiveDownload(next.id);
      });
      if (!didPersistActiveDownload) {
        this.clearFailedQueueStart(next.id, jobToken);
        settleJob();
        return;
      }
    } catch (error) {
      this.clearFailedQueueStart(next.id, jobToken);
      settleJob();
      throw error;
    }
    void this.runDownloadJob(next, jobToken, downloadOptionsByModelId[next.id]).finally(settleJob);
  }

  private isCurrentJob(modelId: string, jobToken: number): boolean {
    return this.activeJob?.modelId === modelId && this.activeJob.jobToken === jobToken;
  }

  private getStopReason(modelId: string, jobToken: number): ActiveDownloadJob['stopReason'] {
    if (!this.isCurrentJob(modelId, jobToken)) {
      return null;
    }

    return this.activeJob?.stopReason ?? null;
  }

  private clearFailedQueueStart(modelId: string, jobToken: number): void {
    if (this.isCurrentJob(modelId, jobToken)) {
      this.activeJob = null;
      this.isProcessing = false;
    }

    if (useDownloadStore.getState().activeDownloadId !== modelId) {
      return;
    }

    this.queueProcessingHoldCount += 1;
    try {
      useDownloadStore.setState({ activeDownloadId: null });
    } catch (error) {
      console.warn(`[ModelDownloadManager] Failed to clear active download after queue start failure for ${modelId}`, summarizeErrorForLog(error));
    } finally {
      this.queueProcessingHoldCount = Math.max(0, this.queueProcessingHoldCount - 1);
    }
  }

  private async handlePrivateStorageUnavailable(error: unknown): Promise<boolean> {
    if (!isPrivateStorageUnavailableError(error)) {
      return false;
    }

    await this.stopActiveJobForPrivateStorageReset({ clearQueue: false });
    return true;
  }

  private async canPersistDownloadMutation(): Promise<boolean> {
    try {
      assertPrivateStorageWritableForDownloadMutation();
      return true;
    } catch (error) {
      if (await this.handlePrivateStorageUnavailable(error)) {
        return false;
      }

      throw error;
    }
  }

  private async persistDownloadStoreMutation(mutation: () => void): Promise<boolean> {
    try {
      assertPrivateStorageWritableForDownloadMutation();
      mutation();
      return true;
    } catch (error) {
      if (await this.handlePrivateStorageUnavailable(error)) {
        return false;
      }

      throw error;
    }
  }

  private async runDownloadJob(
    model: ModelMetadata,
    jobToken: number,
    downloadOptions?: ModelDownloadRequestOptions,
  ): Promise<void> {
    const { setActiveDownload, updateModelInQueue } = useDownloadStore.getState();

    try {
      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      await backgroundTaskService.startBackgroundDownload({
        type: 'downloadProgress',
        modelName: model.name,
        progressPercent: Math.round((model.downloadProgress ?? 0) * 100),
      });

      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      await this.downloadModel(model, jobToken, downloadOptions);
    } catch (e) {
      console.error(`[ModelDownloadManager] Failed to download ${model.id}`, summarizeErrorForLog(e));

      if (this.isCurrentJob(model.id, jobToken)) {
        await this.persistDownloadStoreMutation(() => {
          const currentQueueEntry = useDownloadStore
            .getState()
            .queue
            .find((queuedModel) => queuedModel.id === model.id);
          if (currentQueueEntry?.lifecycleStatus !== LifecycleStatus.FAILED) {
            updateModelInQueue(model.id, this.getDownloadFailureUpdates(e));
          }
          setActiveDownload(null);
        });
      }
    } finally {
      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      const deferredCancelCleanupFileNames = this.activeJob?.stopReason === 'cancel'
        ? this.activeJob.deferredCancelCleanupFileNames
        : undefined;
      if (deferredCancelCleanupFileNames?.length) {
        try {
          await this.deleteDownloadFiles(deferredCancelCleanupFileNames, model.id);
        } catch (error) {
          console.error(`[ModelDownloadManager] Failed to delete deferred canceled partial file for ${model.id}`, summarizeErrorForLog(error));
        }
      }

      this.activeJob = null;
      this.isProcessing = false;

      // Trigger next check
      void this.processQueue();
    }
  }

  private handleHardwareStatusChange = async (status: HardwareStatus) => {
    if (status.networkType === 'cellular') {
      const settings = getSettings();
      if (settings.allowCellularDownloads === true) {
        return;
      }

      const { activeDownloadId, queue } = useDownloadStore.getState();
      if (!activeDownloadId) {
        return;
      }

      const activeModel = queue.find((model) => model.id === activeDownloadId);
      if (!activeModel || activeModel.lifecycleStatus !== LifecycleStatus.DOWNLOADING) {
        return;
      }

      try {
        await this.pauseDownload(activeDownloadId);
      } catch (error) {
        console.warn('[ModelDownloadManager] Failed to pause download after cellular transition', summarizeErrorForLog(error));
      }

      // Update the foreground-service notification (Android) / cached notification details (iOS)
      // so the paused state is reflected even if the app is currently active.
      await backgroundTaskService.startBackgroundDownload({ type: 'downloadPaused' });

      if (AppState.currentState !== 'active') {
        void notificationService.sendPausedNotification();
      }

      return;
    }

    void this.processQueue();
  };

  private async downloadModel(
    model: ModelMetadata,
    jobToken: number,
    downloadOptions?: ModelDownloadRequestOptions,
  ) {
    const { updateModelInQueue, removeFromQueue, setActiveDownload } = useDownloadStore.getState();
    let resumable: ActiveDownloadJob['resumable'] = null;
    const modelsDir = getModelsDir();
    const selectedProjector = downloadOptions?.companionArtifactId ? null : this.resolveProjectorForDownload(model);
    const selectedSpeculativeDraft = this.resolveSpeculativeDraftForDownload(model, downloadOptions);
    let reusableModelFile: ReusableModelDownloadFile | null = null;
    let reusableProjectorFile: ReusableProjectorDownloadFile | null = null;
    let reusableSpeculativeDraftFile: ReusableModelArtifactDownloadFile | null = null;
    let baseModelMemoryFit: DownloadMemoryFitSummary | null = null;
    let downloadStage: 'base' | 'projector' | 'speculative_draft' | 'finalizing' = 'base';
    let modelResumeDiskPlanning: ResumeDiskPlanning | null = null;
    let projectorResumeDiskPlanning: ResumeDiskPlanning | null = null;
    let speculativeDraftResumeDiskPlanning: ResumeDiskPlanning | null = null;

    try {
      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      if (this.getStopReason(model.id, jobToken)) {
        return;
      }

      if ((model.requiresTreeProbe && !model.resolvedFileName)
        || hasNonStandaloneGgufSelection(model)
        || isSplitGgufFileName(selectedProjector?.fileName)
        || isSplitGgufDownloadUrl(selectedProjector?.downloadUrl)
        || isSplitGgufFileName(selectedSpeculativeDraft?.remoteFileName)
        || isSplitGgufDownloadUrl(selectedSpeculativeDraft?.downloadUrl)) {
        throw new AppError('download_metadata_unavailable', 'MODEL_METADATA_UNAVAILABLE', {
          details: { modelId: model.id },
        });
      }

      if (!modelsDir) {
        throw new AppError('action_failed', 'Local file system is unavailable on this platform.', {
          details: { modelId: model.id },
        });
      }

      reusableModelFile = await this.resolveReusableModelFile(model, modelsDir);
      modelResumeDiskPlanning = reusableModelFile
        ? { requiredBytes: 0, resumeData: undefined }
        : await this.planResumeDiskRequirement({
          expectedSizeBytes: normalizePositiveByteSize(model.size),
          fileNameCandidates: this.getDownloadFileNameCandidates(model),
          modelsDir,
          resumeData: model.resumeData,
          unsafeFileNames: this.getUnsafeResumeDownloadFileNames({ excludeModelId: model.id }),
        });
      if (!reusableModelFile && model.size === null && !model.allowUnknownSizeDownload) {
        throw new AppError('download_size_unknown', 'MODEL_SIZE_UNKNOWN', {
          details: { modelId: model.id },
        });
      }

      if (selectedProjector) {
        reusableProjectorFile = await this.resolveReusableProjectorFile(selectedProjector, modelsDir);
        projectorResumeDiskPlanning = reusableProjectorFile
          ? { requiredBytes: 0, resumeData: undefined }
          : await this.planResumeDiskRequirement({
            expectedSizeBytes: normalizePositiveByteSize(selectedProjector.size),
            fileNameCandidates: this.getProjectorDownloadFileNameCandidates(selectedProjector),
            modelsDir,
            resumeData: selectedProjector.resumeData,
            unsafeFileNames: this.getUnsafeResumeDownloadFileNames({ excludeProjector: selectedProjector }),
          });

        if (!this.isCurrentJob(model.id, jobToken)) {
          return;
        }

        if (this.getStopReason(model.id, jobToken)) {
          return;
        }
      }

      if (selectedSpeculativeDraft) {
        reusableSpeculativeDraftFile = await this.resolveReusableModelArtifactFile(
          selectedSpeculativeDraft,
          modelsDir,
        );
        speculativeDraftResumeDiskPlanning = reusableSpeculativeDraftFile
          ? { requiredBytes: 0, resumeData: undefined }
          : await this.planResumeDiskRequirement({
            expectedSizeBytes: normalizePositiveByteSize(selectedSpeculativeDraft.sizeBytes),
            fileNameCandidates: this.getCompanionArtifactDownloadFileNameCandidates(
              model.id,
              selectedSpeculativeDraft,
            ),
            modelsDir,
            resumeData: selectedSpeculativeDraft.resumeData,
            unsafeFileNames: this.getUnsafeResumeDownloadFileNames({
              excludeModelArtifact: { ownerModelId: model.id, id: selectedSpeculativeDraft.id },
            }),
          });
        if (
          !reusableSpeculativeDraftFile
          && normalizePositiveByteSize(selectedSpeculativeDraft.sizeBytes) === null
          && !model.allowUnknownSizeDownload
        ) {
          throw new AppError('download_size_unknown', 'MODEL_SIZE_UNKNOWN', {
            details: {
              modelId: model.id,
              artifactKind: selectedSpeculativeDraft?.kind ?? 'speculative_draft',
              artifactId: selectedSpeculativeDraft.id,
            },
          });
        }
      }

      const freeSpace = await FileSystem.getFreeDiskStorageAsync();
      if (this.getStopReason(model.id, jobToken)) {
        return;
      }
      const requiredModelBytes = modelResumeDiskPlanning?.requiredBytes ?? (reusableModelFile ? 0 : model.size ?? 0);
      const selectedProjectorSizeBytes = selectedProjector
        ? normalizePositiveByteSize(selectedProjector.size)
        : null;
      const hasUnknownProjectorDiskRequirement = selectedProjector !== null
        && !reusableProjectorFile
        && selectedProjectorSizeBytes === null;
      const requiredProjectorBytes = projectorResumeDiskPlanning?.requiredBytes ?? (
        selectedProjector && !reusableProjectorFile
          ? selectedProjectorSizeBytes ?? 0
          : 0
      );
      const selectedSpeculativeDraftSizeBytes = selectedSpeculativeDraft
        ? normalizePositiveByteSize(selectedSpeculativeDraft.sizeBytes)
        : null;
      const hasUnknownSpeculativeDraftDiskRequirement = selectedSpeculativeDraft !== null
        && !reusableSpeculativeDraftFile
        && selectedSpeculativeDraftSizeBytes === null;
      const requiredSpeculativeDraftBytes = speculativeDraftResumeDiskPlanning?.requiredBytes ?? (
        selectedSpeculativeDraft && !reusableSpeculativeDraftFile
          ? selectedSpeculativeDraftSizeBytes ?? 0
          : 0
      );
      const projectorNeedsSpace = selectedProjector !== null
        && !reusableProjectorFile
        && (requiredProjectorBytes > 0 || hasUnknownProjectorDiskRequirement);
      const speculativeDraftNeedsSpace = selectedSpeculativeDraft !== null
        && !reusableSpeculativeDraftFile
        && (
          requiredSpeculativeDraftBytes > 0
          || hasUnknownSpeculativeDraftDiskRequirement
        );
      const requiredBytes = requiredModelBytes
        + requiredProjectorBytes
        + requiredSpeculativeDraftBytes
        + REQUIRED_DOWNLOAD_BUFFER_BYTES;
      const hasKnownDiskRequirement = requiredModelBytes > 0
        || projectorNeedsSpace
        || speculativeDraftNeedsSpace;
      if (hasKnownDiskRequirement && freeSpace !== undefined && freeSpace < requiredBytes) {
        throw new AppError('download_disk_space_low', 'DISK_SPACE_LOW', {
          details: {
            modelId: model.id,
            ...(projectorNeedsSpace
              ? { artifactKind: 'projector' }
              : speculativeDraftNeedsSpace
                ? { artifactKind: 'speculative_draft' }
                : null),
            freeSpace,
            requiredBytes,
          },
        });
      }
    } catch (e: any) {
      console.error(`[ModelDownloadManager] Pre-download check failed for ${model.id}:`, summarizeErrorForLog(e));

      const stopReason = this.getStopReason(model.id, jobToken);
      if (stopReason) {
        return;
      }

      if (await this.handlePrivateStorageUnavailable(e)) {
        return;
      }

      if (this.isCurrentJob(model.id, jobToken)) {
        try {
          assertPrivateStorageWritableForDownloadMutation();
          const currentModel = this.getQueuedModel(model.id, model);
          const preflightError = toSanitizedDownloadAppError(e);
          const reportedArtifactKind = preflightError.details?.artifactKind;
          const failedArtifactKind = reportedArtifactKind === 'projector'
            || reportedArtifactKind === 'speculative_draft'
            || reportedArtifactKind === 'tts_codec'
            || reportedArtifactKind === 'lora_adapter'
            ? reportedArtifactKind
            : undefined;
          const failedProjectorId = failedArtifactKind === 'projector'
            ? selectedProjector?.id
            : undefined;
          const failedSpeculativeDraftId = (failedArtifactKind === 'speculative_draft' || failedArtifactKind === 'tts_codec' || failedArtifactKind === 'lora_adapter')
            ? selectedSpeculativeDraft?.id
            : undefined;
          const currentFailedProjector = failedProjectorId
            ? getEffectiveActiveVariantProjectorCandidates(currentModel)
              .find((projector) => projector.id === failedProjectorId)
            : undefined;
          const currentFailedSpeculativeDraft = failedSpeculativeDraftId
            ? getManagedCompanionArtifacts(currentModel)
              .find((artifact) => artifact.id === failedSpeculativeDraftId)
            : undefined;
          const modelResumeDataForFailure = modelResumeDiskPlanning
            ? modelResumeDiskPlanning.resumeData
            : normalizeDownloadResumeData(currentModel.resumeData);
          const projectorResumeDataForFailure = projectorResumeDiskPlanning
            ? projectorResumeDiskPlanning.resumeData
            : normalizeDownloadResumeData(currentFailedProjector?.resumeData);
          const speculativeDraftResumeDataForFailure = speculativeDraftResumeDiskPlanning
            ? speculativeDraftResumeDiskPlanning.resumeData
            : normalizeDownloadResumeData(currentFailedSpeculativeDraft?.resumeData);
          const shouldClearInvalidModelPartialState = modelResumeDiskPlanning !== null
            && modelResumeDiskPlanning.resumeData === undefined
            && this.hasPartialResumeOrProgressState(currentModel);
          const shouldClearInvalidSpeculativeDraftPartialState = speculativeDraftResumeDiskPlanning !== null
            && speculativeDraftResumeDiskPlanning.resumeData === undefined
            && currentFailedSpeculativeDraft !== undefined
            && this.hasPartialResumeOrProgressState(currentFailedSpeculativeDraft);
          const projectorFailureUpdates = this.getProjectorFailureUpdates(
            currentModel,
            failedProjectorId ? selectedProjector ?? undefined : undefined,
            e,
            projectorResumeDataForFailure,
          );
          const speculativeDraftFailureUpdates = failedSpeculativeDraftId
            ? this.updateModelArtifactState(currentModel, failedSpeculativeDraftId, {
              installState: 'failed',
              resumeData: speculativeDraftResumeDataForFailure,
              ...(shouldClearInvalidSpeculativeDraftPartialState
                ? { localPath: undefined, downloadProgress: 0 }
                : {}),
              errorCode: preflightError.code,
              errorMessage: preflightError.message,
            })
            : {};
          const companionFailedWithReusableBase = reusableModelFile !== null
            && (failedProjectorId !== undefined || failedSpeculativeDraftId !== undefined);

          if (companionFailedWithReusableBase && reusableModelFile) {
            this.publishDownloadedModel(this.withSynchronizedArtifacts(
              this.buildInstalledModelAfterCompanionFailure({
                model: currentModel,
                companionFailureUpdates: {
                  ...projectorFailureUpdates,
                  ...speculativeDraftFailureUpdates,
                },
                reusableModelFile,
              }),
            ), true);
            removeFromQueue(model.id);
          } else {
            updateModelInQueue(model.id, {
              ...this.getDownloadFailureUpdates(e, modelResumeDataForFailure),
              ...(shouldClearInvalidModelPartialState ? { localPath: undefined, downloadProgress: 0 } : {}),
              ...projectorFailureUpdates,
              ...speculativeDraftFailureUpdates,
            });
          }
          setActiveDownload(null);
        } catch (storageError) {
          if (await this.handlePrivateStorageUnavailable(storageError)) {
            return;
          }

          throw storageError;
        }
      }
      throw e;
    }

    if (this.getStopReason(model.id, jobToken)) {
      return;
    }

    const fileName = reusableModelFile?.fileName ?? await this.resolveDownloadFileName(model, modelsDir);
    if (this.getStopReason(model.id, jobToken)) {
      return;
    }

    const localUri = reusableModelFile?.localUri ?? safeJoinModelPath(modelsDir, fileName);
    if (!localUri) {
      throw new AppError('action_failed', 'Invalid download file name', {
        details: { modelId: model.id, artifactKind: 'model' },
      });
    }

    const PROGRESS_UPDATE_MIN_INTERVAL_MS = 500;
    const PROGRESS_UPDATE_MIN_DELTA = 0.005;
    let lastProgressUpdatedAt = 0;
    let lastProgress = -1;

    const NOTIFICATION_UPDATE_MIN_INTERVAL_MS = 2000;
    const NOTIFICATION_UPDATE_MIN_DELTA_PERCENT = 1;
    let lastNotificationUpdatedAt = 0;
    let lastNotifiedPercent = -1;

    let lastSpeedSampleWrittenBytes = 0;
    let lastSpeedSampleAt = 0;
    let lastSpeedBytesPerSec = 0;

    const callback = (downloadProgress: any) => {
      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      const writtenBytes = typeof downloadProgress?.totalBytesWritten === 'number'
        ? downloadProgress.totalBytesWritten
        : 0;
      const expectedBytes = typeof downloadProgress?.totalBytesExpectedToWrite === 'number'
        ? downloadProgress.totalBytesExpectedToWrite
        : 0;
      const progress = expectedBytes > 0 ? writtenBytes / expectedBytes : 0;
      const clampedProgress = Math.min(Math.max(progress, 0), 1);
      const now = Date.now();
      const delta = Math.abs(clampedProgress - lastProgress);
      const percent = Math.round(clampedProgress * 100);

      if (lastSpeedSampleAt === 0) {
        lastSpeedSampleAt = now;
        lastSpeedSampleWrittenBytes = writtenBytes;
      } else {
        const sampleDeltaMs = now - lastSpeedSampleAt;
        if (sampleDeltaMs >= 1000 && writtenBytes >= lastSpeedSampleWrittenBytes) {
          const deltaBytes = writtenBytes - lastSpeedSampleWrittenBytes;
          lastSpeedBytesPerSec = sampleDeltaMs > 0 ? (deltaBytes * 1000) / sampleDeltaMs : lastSpeedBytesPerSec;
          lastSpeedSampleAt = now;
          lastSpeedSampleWrittenBytes = writtenBytes;
        }
      }

      if (
        clampedProgress === 1 ||
        now - lastProgressUpdatedAt >= PROGRESS_UPDATE_MIN_INTERVAL_MS ||
        delta >= PROGRESS_UPDATE_MIN_DELTA
      ) {
        lastProgressUpdatedAt = now;
        lastProgress = clampedProgress;
        if (isPrivateStorageWritable()) {
          try {
            assertPrivateStorageWritableForDownloadMutation();
            updateModelInQueue(model.id, { downloadProgress: clampedProgress });
          } catch (error) {
            void this.handlePrivateStorageUnavailable(error).then((handled) => {
              if (!handled) {
                console.warn(`[ModelDownloadManager] Failed to persist progress for ${model.id}`, summarizeErrorForLog(error));
              }
            });
          }
        }
      }

      if (
        (percent === 100 && lastNotifiedPercent !== 100) ||
        (
          now - lastNotificationUpdatedAt >= NOTIFICATION_UPDATE_MIN_INTERVAL_MS
          && percent - lastNotifiedPercent >= NOTIFICATION_UPDATE_MIN_DELTA_PERCENT
        )
      ) {
        lastNotificationUpdatedAt = now;
        lastNotifiedPercent = percent;
        void backgroundTaskService.startBackgroundDownload({
          type: 'downloadProgress',
          modelName: model.name,
          progressPercent: percent,
          speedBytesPerSec: lastSpeedBytesPerSec,
        });
      }
    };

    const resumeString = modelResumeDiskPlanning?.resumeData;

    if (!reusableModelFile) {
      // Prepare DownloadResumable
      resumable = FileSystem.createDownloadResumable(
        model.downloadUrl,
        localUri,
        await this.buildDownloadOptions(model, model.downloadUrl, model.id),
        callback,
        resumeString
      );

      if (this.isCurrentJob(model.id, jobToken) && this.activeJob) {
        this.activeJob.resumable = resumable;
        this.activeJob.activeArtifact = 'model';
        this.activeJob.activeProjectorId = undefined;
        this.activeJob.activeProjector = undefined;
        this.activeJob.activeModelArtifactId = undefined;
        this.activeJob.activeModelArtifact = undefined;
      }
    }

    try {
      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      if (this.getStopReason(model.id, jobToken)) {
        return;
      }

      assertPrivateStorageWritableForDownloadMutation();
      const latestQueuedModel = this.getQueuedModel(model.id, model);
      const shouldClearModelPartialStateForCleanStart = !reusableModelFile
        && resumeString === undefined
        && this.hasPartialResumeOrProgressState(latestQueuedModel);
      const queuedProjectorUpdates = selectedProjector
        ? this.buildProjectorQueueUpdates(latestQueuedModel, selectedProjector, { lifecycleStatus: 'queued' })
        : {};
      const queuedSpeculativeDraftUpdates = selectedSpeculativeDraft
        ? this.updateModelArtifactState(
          { ...latestQueuedModel, ...queuedProjectorUpdates },
          selectedSpeculativeDraft.id,
          {
            installState: reusableSpeculativeDraftFile ? 'installed' : 'queued',
            errorCode: undefined,
            errorMessage: undefined,
          },
        )
        : {};
      updateModelInQueue(model.id, {
        lifecycleStatus: LifecycleStatus.DOWNLOADING,
        ...(resumeString !== undefined
          ? { resumeData: resumeString }
          : shouldClearModelPartialStateForCleanStart
            ? { resumeData: undefined, localPath: undefined, downloadProgress: 0 }
            : {}),
        ...(reusableModelFile ? {} : { downloadIntegrity: undefined }),
        downloadErrorAt: undefined,
        downloadErrorCode: undefined,
        downloadErrorMessage: undefined,
        ...queuedProjectorUpdates,
        ...queuedSpeculativeDraftUpdates,
      });
      
      let verification = reusableModelFile?.verification ?? null;
      if (!reusableModelFile) {
        const result = await resumable?.downloadAsync();

        if (!this.isCurrentJob(model.id, jobToken)) {
          return;
        }

        if (this.getStopReason(model.id, jobToken)) {
          return;
        }

        if (!result) {
          console.warn(`[ModelDownloadManager] downloadAsync returned undefined. Marking ${model.id} as paused to avoid a stuck queue.`);

          const updates: Partial<ModelMetadata> = { lifecycleStatus: LifecycleStatus.PAUSED };
          const resumeData = safeNormalizeResumeSnapshot(resumable as any, { modelId: model.id, scope: 'downloadAsync(undefined)' });
          if (resumeData) {
            updates.resumeData = resumeData;
          }

          assertPrivateStorageWritableForDownloadMutation();
          updateModelInQueue(model.id, updates);
          setActiveDownload(null);

          void backgroundTaskService.startBackgroundDownload({ type: 'downloadPaused' }).catch((error) => {
            console.warn('[ModelDownloadManager] Failed to update paused download notification', summarizeErrorForLog(error));
          });

          return;
        }

        // On some Android environments, status might be missing from result
        if (result.status && result.status >= 400) {
          throw new AppError('download_http_error', `Download failed with HTTP status ${result.status}`, {
            details: { modelId: model.id, status: result.status },
          });
        }

        assertPrivateStorageWritableForDownloadMutation();
        updateModelInQueue(model.id, { lifecycleStatus: LifecycleStatus.VERIFYING });

        if (!this.isCurrentJob(model.id, jobToken)) {
          return;
        }

        if (this.getStopReason(model.id, jobToken)) {
          return;
        }

        verification = await this.verifyChecksum(model, localUri);
      }

      if (!verification) {
        throw new AppError('download_verification_failed', 'Download verification result is unavailable', {
          details: { modelId: model.id },
        });
      }

      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      if (this.getStopReason(model.id, jobToken)) {
        return;
      }

      const downloadedFileInfo = await FileSystem.getInfoAsync(localUri);

      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }
      if (this.getStopReason(model.id, jobToken)) {
        return;
      }
      if (!downloadedFileInfo.exists || isFileSystemDirectory(downloadedFileInfo)) {
        throw new AppError(
          'download_file_missing',
          downloadedFileInfo.exists
            ? 'Downloaded path became a directory before completion'
            : 'Downloaded file disappeared before completion',
          {
            details: buildVerificationErrorDetails(model, localUri),
          },
        );
      }
      const downloadedSize = (
        downloadedFileInfo.exists &&
        !isFileSystemDirectory(downloadedFileInfo) &&
        typeof downloadedFileInfo.size === 'number' &&
        Number.isFinite(downloadedFileInfo.size) &&
        downloadedFileInfo.size > 0
      )
        ? Math.round(downloadedFileInfo.size)
        : model.size;
      const latestBaseQueueModel = this.getQueuedModel(model.id, model);
      const baseCheckpointUpdates = this.buildBaseModelCheckpointUpdates({
        model: latestBaseQueueModel,
        fileName,
        downloadedSize,
        verification,
        preserveExistingVerifiedLocalMetadata: reusableModelFile !== null,
      });

      assertPrivateStorageWritableForDownloadMutation();
      updateModelInQueue(model.id, {
        ...baseCheckpointUpdates,
        lifecycleStatus: selectedProjector || selectedSpeculativeDraft
          ? LifecycleStatus.DOWNLOADING
          : LifecycleStatus.VERIFYING,
      });

      const metadataTrust = baseCheckpointUpdates.metadataTrust;
      const ggufMetadata = baseCheckpointUpdates.gguf;
      baseModelMemoryFit = await this.resolveMemoryFit(downloadedSize, metadataTrust, ggufMetadata);

      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      if (this.getStopReason(model.id, jobToken)) {
        return;
      }

      if (selectedProjector) {
        downloadStage = 'projector';

        if (!this.isCurrentJob(model.id, jobToken)) {
          return;
        }

        if (this.getStopReason(model.id, jobToken)) {
          return;
        }
      }

      const projectorResult = selectedProjector
        ? await this.downloadProjectorArtifact(
          this.getQueuedModel(model.id, model),
          selectedProjector,
          modelsDir,
          jobToken,
          await this.buildDownloadOptions(model, selectedProjector.downloadUrl, selectedProjector.repoId),
          reusableProjectorFile,
          projectorResumeDiskPlanning,
        )
        : null;

      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }
      if (this.getStopReason(model.id, jobToken)) {
        return;
      }
      if (selectedProjector && projectorResult === null) {
        return;
      }

      let speculativeDraftResult: ModelArtifactDownloadResult | null = null;
      if (selectedSpeculativeDraft) {
        downloadStage = 'speculative_draft';
        try {
          await this.assertSufficientDiskSpaceForModelArtifactDownload(
            model,
            selectedSpeculativeDraft,
            speculativeDraftResumeDiskPlanning,
            reusableSpeculativeDraftFile,
          );
          speculativeDraftResult = await this.downloadSpeculativeDraftArtifact(
            this.getQueuedModel(model.id, model),
            selectedSpeculativeDraft,
            modelsDir,
            jobToken,
            await this.buildDownloadOptions(
              { ...model, accessState: ModelAccessState.AUTH_REQUIRED },
              selectedSpeculativeDraft.downloadUrl,
              resolveHuggingFaceResolveIdentity(selectedSpeculativeDraft.downloadUrl)?.repoId ?? model.id,
            ),
            reusableSpeculativeDraftFile,
            speculativeDraftResumeDiskPlanning,
          );
          if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
            return;
          }
          if (speculativeDraftResult === null) {
            return;
          }
        } catch (draftError) {
          if (await this.handlePrivateStorageUnavailable(draftError)) {
            return;
          }
          if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
            return;
          }

          const appError = toSanitizedDownloadAppError(draftError);
          const resumeData = safeNormalizeResumeSnapshot(this.activeJob?.resumable as any, {
            modelId: model.id,
            scope: 'speculativeDraftDownloadError',
          }) ?? normalizeDownloadResumeData(selectedSpeculativeDraft.resumeData);
          const shouldClearLocalPath = appError.code === 'download_verification_failed'
            || appError.code === 'download_file_missing';
          const currentModel = this.getQueuedModel(model.id, model);
          assertPrivateStorageWritableForDownloadMutation();
          updateModelInQueue(model.id, {
            lifecycleStatus: LifecycleStatus.VERIFYING,
            ...this.updateModelArtifactState(currentModel, selectedSpeculativeDraft.id, {
              installState: 'failed',
              resumeData: shouldClearLocalPath ? undefined : resumeData,
              ...(shouldClearLocalPath ? { localPath: undefined, downloadProgress: 0 } : {}),
              errorCode: appError.code,
              errorMessage: appError.message,
            }),
          });
          console.warn('[ModelDownloadManager] Speculative draft unavailable; keeping the base model text-ready', {
            modelId: model.id,
            artifactKind: selectedSpeculativeDraft?.kind ?? 'speculative_draft',
            ...summarizeErrorForLog(draftError),
          });
        }
      }

      downloadStage = 'finalizing';
      const normalizedProjectorMemoryFitSize = projectorResult
        ? normalizePositiveByteSize(projectorResult.sizeBytes)
        : null;
      const normalizedSpeculativeDraftMemoryFitSize = speculativeDraftResult?.artifact.kind === 'speculative_draft'
        ? normalizePositiveByteSize(speculativeDraftResult.sizeBytes)
        : null;
      const memoryFitInputSize = typeof downloadedSize === 'number'
        ? getModelMemoryFitInputSizeBytes({
          modelSizeBytes: downloadedSize,
          projectorSizeBytes: projectorResult ? normalizedProjectorMemoryFitSize : undefined,
          hasUnknownSizeProjector: projectorResult !== null && normalizedProjectorMemoryFitSize === null,
          speculativeDraftSizeBytes: speculativeDraftResult?.artifact.kind === 'speculative_draft'
            ? normalizedSpeculativeDraftMemoryFitSize
            : undefined,
          hasUnknownSizeSpeculativeDraft: speculativeDraftResult?.artifact.kind === 'speculative_draft'
            && normalizedSpeculativeDraftMemoryFitSize === null,
        }) ?? downloadedSize
        : downloadedSize;
      const memoryFit = projectorResult || speculativeDraftResult
        ? await this.resolveMemoryFit(memoryFitInputSize, metadataTrust, ggufMetadata)
        : baseModelMemoryFit ?? await this.resolveMemoryFit(memoryFitInputSize, metadataTrust, ggufMetadata);

      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      if (this.getStopReason(model.id, jobToken)) {
        return;
      }

      // Success
      const latestCompletedQueueModel = this.getQueuedModel(model.id, model);
      const completedProjectorUpdates = projectorResult
        ? this.updateProjectorState(latestCompletedQueueModel, projectorResult.projector, projectorResult.projector)
        : {};
      const completedModelAfterProjector = {
        ...latestCompletedQueueModel,
        ...completedProjectorUpdates,
      };
      const completedSpeculativeDraftUpdates = speculativeDraftResult
        ? this.updateModelArtifactState(
          completedModelAfterProjector,
          speculativeDraftResult.artifact.id,
          speculativeDraftResult.artifact,
        )
        : {};
      const completedModel: ModelMetadata = this.withSynchronizedArtifacts({
        ...completedModelAfterProjector,
        ...completedSpeculativeDraftUpdates,
        ...baseCheckpointUpdates,
        fitsInRam: memoryFit.fitsInRam,
        memoryFitDecision: memoryFit.decision,
        memoryFitConfidence: memoryFit.confidence,
        downloadedAt: Date.now(),
        lifecycleStatus: LifecycleStatus.DOWNLOADED,
      });

      assertPrivateStorageWritableForDownloadMutation();
      this.publishDownloadedModel(completedModel, reusableModelFile !== null);
      assertPrivateStorageWritableForDownloadMutation();
      removeFromQueue(model.id);
      if (projectorResult || speculativeDraftResult) {
        try {
          llmEngineService.requestActiveMultimodalReadinessRefresh(model.id);
        } catch (refreshError) {
          console.warn('[ModelDownloadManager] Failed to request active runtime readiness refresh', {
            modelId: model.id,
            ...summarizeErrorForLog(refreshError),
          });
        }
      }

      if (AppState.currentState !== 'active') {
        void notificationService.sendCompletionNotification('download', { modelName: model.name });
      }
      console.log(`[ModelDownloadManager] Downloaded and verified: ${model.id}`);

    } catch (e: any) {
      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      const stopReason = this.getStopReason(model.id, jobToken);
      if (stopReason) {
        return;
      }

      if (await this.handlePrivateStorageUnavailable(e)) {
        return;
      }

      console.error(`[ModelDownloadManager] Download error for ${model.id}`, summarizeErrorForLog(e));

      // If it fails, keep the entry in the queue with explicit failed state.
      // This avoids infinite retry loops while preserving retry and resume context.
      const failedProjectorId = this.activeJob?.activeArtifact === 'projector'
        ? this.activeJob.activeProjectorId
        : undefined;
      const isProjectorFailure = this.activeJob?.activeArtifact === 'projector';
      const resumeData = isProjectorFailure
        ? undefined
        : safeNormalizeResumeSnapshot(resumable as any, { modelId: model.id, scope: 'downloadError' });
      const projectorResumeData = isProjectorFailure
        ? safeNormalizeResumeSnapshot(this.activeJob?.resumable as any, { modelId: model.id, scope: 'projectorDownloadError' })
        : undefined;
      try {
        assertPrivateStorageWritableForDownloadMutation();
        const currentModel = this.getQueuedModel(model.id, model);
        const failureProjectorId = failedProjectorId ?? (downloadStage === 'projector' ? selectedProjector?.id : undefined);
        const currentFailedProjector = failureProjectorId
          ? getEffectiveActiveVariantProjectorCandidates(currentModel)
            .find((projector) => projector.id === failureProjectorId)
          : undefined;
        const resumeDataForFailure = resumeData ?? normalizeDownloadResumeData(currentModel.resumeData);
        const projectorResumeDataForFailure = projectorResumeData
          ?? normalizeDownloadResumeData(currentFailedProjector?.resumeData);
        const projectorStageFailedAfterBaseVerified = downloadStage === 'projector'
          && selectedProjector !== null
          && baseModelMemoryFit !== null;
        const projectorFailureUpdates = this.getProjectorFailureUpdates(
          currentModel,
          failureProjectorId || projectorStageFailedAfterBaseVerified
            ? this.activeJob?.activeProjector ?? selectedProjector ?? currentFailedProjector
            : undefined,
          e,
          projectorResumeDataForFailure,
        );

        if (projectorStageFailedAfterBaseVerified && baseModelMemoryFit) {
          this.publishDownloadedModel(this.withSynchronizedArtifacts(this.buildTextReadyModelAfterProjectorFailure({
            model: currentModel,
            projectorFailureUpdates,
            memoryFit: baseModelMemoryFit,
          })), reusableModelFile !== null);
          removeFromQueue(model.id);
        } else {
          updateModelInQueue(model.id, {
            ...this.getDownloadFailureUpdates(e, resumeDataForFailure),
            ...projectorFailureUpdates,
          });
        }
        setActiveDownload(null);
      } catch (storageError) {
        if (await this.handlePrivateStorageUnavailable(storageError)) {
          return;
        }

        throw storageError;
      }

      if (AppState.currentState !== 'active') {
        const appError = toSanitizedDownloadAppError(e);
        const reason: DownloadErrorReason = appError.code === 'download_disk_space_low'
          ? 'storageFull'
          : appError.code === 'download_verification_failed'
            ? 'verificationFailed'
            : appError.code === 'download_http_error'
              ? 'connectionLost'
              : 'unknown';

        void notificationService.sendErrorNotification({ modelName: model.name, reason });
      }

      throw e;
    } finally {
      if (this.isCurrentJob(model.id, jobToken) && this.activeJob) {
        this.activeJob.resumable = null;
        this.activeJob.activeArtifact = undefined;
        this.activeJob.activeProjectorId = undefined;
        this.activeJob.activeProjector = undefined;
        this.activeJob.activeModelArtifactId = undefined;
        this.activeJob.activeModelArtifact = undefined;
      }
    }
    }

  private async resolveReusableProjectorFile(
    projector: ProjectorArtifact,
    modelsDir: string,
  ): Promise<ReusableProjectorDownloadFile | null> {
    if (!isStoredProjectorArtifact(projector) || !isValidLocalFileName(projector.localPath)) {
      return null;
    }

    const localUri = safeJoinModelPath(modelsDir, projector.localPath);
    if (!localUri) {
      return null;
    }

    const fileInfo = await FileSystem.getInfoAsync(localUri);
    if (!fileInfo.exists || isFileSystemDirectory(fileInfo)) {
      return null;
    }

    const sizeBytes = typeof fileInfo.size === 'number' && Number.isFinite(fileInfo.size) && fileInfo.size > 0
      ? Math.round(fileInfo.size)
      : null;

    return {
      fileName: projector.localPath,
      sizeBytes,
    };
  }

  private async assertSufficientDiskSpaceForProjectorDownload(
    model: ModelMetadata,
    projector: ProjectorArtifact,
  ): Promise<void> {
    const expectedProjectorBytes = normalizePositiveByteSize(projector.size);
    const modelsDir = getModelsDir();
    const resumeDiskPlanning = modelsDir
      ? await this.planResumeDiskRequirement({
        expectedSizeBytes: expectedProjectorBytes,
        fileNameCandidates: this.getProjectorDownloadFileNameCandidates(projector),
        modelsDir,
        resumeData: projector.resumeData,
        unsafeFileNames: this.getUnsafeResumeDownloadFileNames({ excludeProjector: projector }),
      })
      : null;
    const requiredProjectorBytes = resumeDiskPlanning?.requiredBytes ?? expectedProjectorBytes ?? 0;
    const hasUnknownProjectorDiskRequirement = expectedProjectorBytes === null;
    if (requiredProjectorBytes <= 0 && !hasUnknownProjectorDiskRequirement) {
      return;
    }

    const freeSpace = await FileSystem.getFreeDiskStorageAsync();
    const requiredBytes = requiredProjectorBytes + REQUIRED_DOWNLOAD_BUFFER_BYTES;
    if (freeSpace !== undefined && freeSpace < requiredBytes) {
      throw new AppError('download_disk_space_low', 'DISK_SPACE_LOW', {
        details: {
          modelId: model.id,
          artifactKind: 'projector',
          freeSpace,
          requiredBytes,
        },
      });
    }
  }

  private async assertSufficientDiskSpaceForModelArtifactDownload(
    model: ModelMetadata,
    artifact: ModelArtifactMetadata,
    resumeDiskPlanning: ResumeDiskPlanning | null,
    reusableArtifactFile: ReusableModelArtifactDownloadFile | null,
  ): Promise<void> {
    if (reusableArtifactFile) {
      return;
    }

    const expectedBytes = normalizePositiveByteSize(artifact.sizeBytes);
    const requiredArtifactBytes = resumeDiskPlanning?.requiredBytes ?? expectedBytes ?? 0;
    const hasUnknownDiskRequirement = expectedBytes === null;
    if (requiredArtifactBytes <= 0 && !hasUnknownDiskRequirement) {
      return;
    }

    const freeSpace = await FileSystem.getFreeDiskStorageAsync();
    const requiredBytes = requiredArtifactBytes + REQUIRED_DOWNLOAD_BUFFER_BYTES;
    if (freeSpace !== undefined && freeSpace < requiredBytes) {
      throw new AppError('download_disk_space_low', 'DISK_SPACE_LOW', {
        details: {
          modelId: model.id,
          artifactKind: artifact.kind,
          freeSpace,
          requiredBytes,
        },
      });
    }
  }

  private createProjectorProgressCallback(
    model: ModelMetadata,
    projector: ProjectorArtifact,
    jobToken: number,
  ): (downloadProgress: any) => void {
    const PROGRESS_UPDATE_MIN_INTERVAL_MS = 500;
    const PROGRESS_UPDATE_MIN_DELTA = 0.005;
    const NOTIFICATION_UPDATE_MIN_INTERVAL_MS = 2000;
    const NOTIFICATION_UPDATE_MIN_DELTA_PERCENT = 1;
    let lastProgressUpdatedAt = 0;
    let lastProgress = -1;
    let lastNotificationUpdatedAt = 0;
    let lastNotifiedPercent = -1;
    let lastSpeedSampleWrittenBytes = 0;
    let lastSpeedSampleAt = 0;
    let lastSpeedBytesPerSec = 0;

    return (downloadProgress: any) => {
      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      const writtenBytes = typeof downloadProgress?.totalBytesWritten === 'number'
        ? downloadProgress.totalBytesWritten
        : 0;
      const expectedBytes = typeof downloadProgress?.totalBytesExpectedToWrite === 'number'
        ? downloadProgress.totalBytesExpectedToWrite
        : 0;
      const progress = expectedBytes > 0 ? writtenBytes / expectedBytes : 0;
      const clampedProgress = Math.min(Math.max(progress, 0), 1);
      const now = Date.now();
      const delta = Math.abs(clampedProgress - lastProgress);
      const percent = Math.round(clampedProgress * 100);

      if (lastSpeedSampleAt === 0) {
        lastSpeedSampleAt = now;
        lastSpeedSampleWrittenBytes = writtenBytes;
      } else {
        const sampleDeltaMs = now - lastSpeedSampleAt;
        if (sampleDeltaMs >= 1000 && writtenBytes >= lastSpeedSampleWrittenBytes) {
          const deltaBytes = writtenBytes - lastSpeedSampleWrittenBytes;
          lastSpeedBytesPerSec = sampleDeltaMs > 0 ? (deltaBytes * 1000) / sampleDeltaMs : lastSpeedBytesPerSec;
          lastSpeedSampleAt = now;
          lastSpeedSampleWrittenBytes = writtenBytes;
        }
      }

      if (
        clampedProgress === 1 ||
        now - lastProgressUpdatedAt >= PROGRESS_UPDATE_MIN_INTERVAL_MS ||
        delta >= PROGRESS_UPDATE_MIN_DELTA
      ) {
        lastProgressUpdatedAt = now;
        lastProgress = clampedProgress;
        if (isPrivateStorageWritable()) {
          try {
            assertPrivateStorageWritableForDownloadMutation();
            const currentModel = this.getQueuedModel(model.id, model);
            this.updateQueuedProjector(model.id, currentModel, projector, { downloadProgress: clampedProgress });
          } catch (error) {
            void this.handlePrivateStorageUnavailable(error).then((handled) => {
              if (!handled) {
                console.warn(`[ModelDownloadManager] Failed to persist projector progress for ${model.id}`, summarizeErrorForLog(error));
              }
            });
          }
        }
      }

      if (
        (percent === 100 && lastNotifiedPercent !== 100) ||
        (
          now - lastNotificationUpdatedAt >= NOTIFICATION_UPDATE_MIN_INTERVAL_MS
          && percent - lastNotifiedPercent >= NOTIFICATION_UPDATE_MIN_DELTA_PERCENT
        )
      ) {
        lastNotificationUpdatedAt = now;
        lastNotifiedPercent = percent;
        void backgroundTaskService.startBackgroundDownload({
          type: 'downloadProgress',
          modelName: model.name,
          progressPercent: percent,
          speedBytesPerSec: lastSpeedBytesPerSec,
        });
      }
    };
  }

  private createModelArtifactProgressCallback(
    model: ModelMetadata,
    artifact: ModelArtifactMetadata,
    jobToken: number,
  ): (downloadProgress: any) => void {
    const PROGRESS_UPDATE_MIN_INTERVAL_MS = 500;
    const PROGRESS_UPDATE_MIN_DELTA = 0.005;
    const NOTIFICATION_UPDATE_MIN_INTERVAL_MS = 2000;
    let lastProgressUpdatedAt = 0;
    let lastProgress = -1;
    let lastNotificationUpdatedAt = 0;

    return (downloadProgress: any) => {
      if (!this.isCurrentJob(model.id, jobToken)) {
        return;
      }

      const writtenBytes = typeof downloadProgress?.totalBytesWritten === 'number'
        ? downloadProgress.totalBytesWritten
        : 0;
      const expectedBytes = typeof downloadProgress?.totalBytesExpectedToWrite === 'number'
        ? downloadProgress.totalBytesExpectedToWrite
        : 0;
      const clampedProgress = expectedBytes > 0
        ? Math.min(Math.max(writtenBytes / expectedBytes, 0), 1)
        : 0;
      const now = Date.now();
      if (
        clampedProgress === 1
        || now - lastProgressUpdatedAt >= PROGRESS_UPDATE_MIN_INTERVAL_MS
        || Math.abs(clampedProgress - lastProgress) >= PROGRESS_UPDATE_MIN_DELTA
      ) {
        lastProgressUpdatedAt = now;
        lastProgress = clampedProgress;
        if (isPrivateStorageWritable()) {
          try {
            assertPrivateStorageWritableForDownloadMutation();
            this.updateQueuedModelArtifact(model.id, model, artifact, {
              installState: 'downloading',
              downloadProgress: clampedProgress,
            });
          } catch (error) {
            void this.handlePrivateStorageUnavailable(error).then((handled) => {
              if (!handled) {
                console.warn('[ModelDownloadManager] Failed to persist speculative draft progress', {
                  modelId: model.id,
                  artifactKind: artifact.kind,
                  ...summarizeErrorForLog(error),
                });
              }
            });
          }
        }
      }

      if (now - lastNotificationUpdatedAt >= NOTIFICATION_UPDATE_MIN_INTERVAL_MS || clampedProgress === 1) {
        lastNotificationUpdatedAt = now;
        void backgroundTaskService.startBackgroundDownload({
          type: 'downloadProgress',
          modelName: model.name,
          progressPercent: Math.round(clampedProgress * 100),
        });
      }
    };
  }

  private async resolveReusableModelArtifactFile(
    artifact: ModelArtifactMetadata,
    modelsDir: string,
  ): Promise<ReusableModelArtifactDownloadFile | null> {
    const sourceIdentity = getCompanionSourceIdentity(artifact);
    const reusable = artifact.installState === 'installed' && isValidLocalFileName(artifact.localPath) ? artifact
      : registry.getModels().flatMap(getManagedCompanionArtifacts).find(candidate => candidate.installState === 'installed'
        && isValidLocalFileName(candidate.localPath) && getCompanionSourceIdentity(candidate) === sourceIdentity);
    if (!reusable || !isValidLocalFileName(reusable.localPath)) return null;

    const localUri = safeJoinModelPath(modelsDir, reusable.localPath);
    if (!localUri) {
      return null;
    }

    const info = await FileSystem.getInfoAsync(localUri);
    if (!info.exists || isFileSystemDirectory(info)) {
      return null;
    }

    return {
      fileName: reusable.localPath,
      sizeBytes: normalizePositiveByteSize(info.size) ?? normalizePositiveByteSize(artifact.sizeBytes),
    };
  }

  private async resolveCompanionArtifactDownloadFileName(
    modelId: string,
    artifact: ModelArtifactMetadata,
    modelsDir: string,
  ): Promise<string> {
    const candidates = this.getCompanionArtifactDownloadFileNameCandidates(modelId, artifact);
    const exclusion = { ownerModelId: modelId, id: artifact.id };
    const protectedCompletedFileNames = this.getProtectedCompletedModelFileNames({
      excludeModelArtifact: exclusion,
    });
    const protectedQueuedFileNames = this.getProtectedQueuedDownloadFileNames({
      excludeModelArtifact: exclusion,
    });
    let firstAvailableCandidate: string | undefined;

    for (const candidate of candidates) {
      if (protectedCompletedFileNames.has(candidate) || protectedQueuedFileNames.has(candidate)) {
        continue;
      }

      const candidatePath = safeJoinModelPath(modelsDir, candidate);
      if (!candidatePath) {
        continue;
      }

      const info = await FileSystem.getInfoAsync(candidatePath);
      if (!info.exists) {
        firstAvailableCandidate ??= candidate;
        continue;
      }
      if (!isFileSystemDirectory(info)) {
        return candidate;
      }
    }

    if (firstAvailableCandidate) {
      return firstAvailableCandidate;
    }

    throw new AppError('download_file_missing', 'No safe speculative draft download target is available', {
      details: { modelId, artifactKind: artifact.kind, candidateCount: candidates.length },
    });
  }

  private async downloadSpeculativeDraftArtifact(
    model: ModelMetadata,
    artifact: ModelArtifactMetadata,
    modelsDir: string,
    jobToken: number,
    downloadOptions: { headers?: Record<string, string> },
    reusableArtifactFile: ReusableModelArtifactDownloadFile | null,
    resumeDiskPlanning: ResumeDiskPlanning | null,
  ): Promise<ModelArtifactDownloadResult | null> {
    const verificationTarget = {
      id: model.id,
      size: artifact.sizeBytes,
      sha256: artifact.sha256,
    };
    const cleanupProtection = {
      excludeModelArtifact: { ownerModelId: model.id, id: artifact.id },
    };

    if (reusableArtifactFile) {
      const reusableLocalUri = safeJoinModelPath(modelsDir, reusableArtifactFile.fileName);
      if (reusableLocalUri) {
        if (this.isCurrentJob(model.id, jobToken) && this.activeJob) {
          this.activeJob.resumable = null;
          this.activeJob.activeArtifact = 'speculative_draft';
          this.activeJob.activeModelArtifactId = artifact.id;
          this.activeJob.activeModelArtifact = artifact;
          this.activeJob.activeProjectorId = undefined;
          this.activeJob.activeProjector = undefined;
        }
        const verification = await this.verifyChecksum(verificationTarget, reusableLocalUri, {
          cleanupProtection,
        });
        if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) return null;
        const installedArtifact: ModelArtifactMetadata = {
          ...artifact,
          localPath: reusableArtifactFile.fileName,
          sizeBytes: verification.sizeBytes,
          installState: 'installed',
          downloadProgress: 1,
          resumeData: undefined,
          errorCode: undefined,
          errorMessage: undefined,
          integrity: buildDownloadIntegrityMarker(verification),
        };
        this.updateQueuedModelArtifact(model.id, model, artifact, installedArtifact);
        return { artifact: installedArtifact, sizeBytes: verification.sizeBytes };
      }
    }

    if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
      return null;
    }

    const fileName = await this.resolveCompanionArtifactDownloadFileName(model.id, artifact, modelsDir);
    const localUri = safeJoinModelPath(modelsDir, fileName);
    if (!localUri) {
      throw new AppError('action_failed', 'Invalid speculative draft download file name', {
        details: { modelId: model.id, artifactKind: 'speculative_draft' },
      });
    }

    const resumeData = resumeDiskPlanning?.resumeData;
    this.updateQueuedModelArtifact(model.id, model, artifact, {
      installState: 'downloading',
      localPath: fileName,
      downloadProgress: resumeData ? artifact.downloadProgress ?? 0 : 0,
      resumeData,
      errorCode: undefined,
      errorMessage: undefined,
    });

    const resumable = FileSystem.createDownloadResumable(
      artifact.downloadUrl,
      localUri,
      downloadOptions,
      this.createModelArtifactProgressCallback(model, artifact, jobToken),
      resumeData,
    );
    if (this.isCurrentJob(model.id, jobToken) && this.activeJob) {
      this.activeJob.resumable = resumable;
      this.activeJob.activeArtifact = 'speculative_draft';
      this.activeJob.activeModelArtifactId = artifact.id;
      this.activeJob.activeModelArtifact = artifact;
      this.activeJob.activeProjectorId = undefined;
      this.activeJob.activeProjector = undefined;
    }

    const result = await resumable.downloadAsync();
    if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
      return null;
    }
    if (!result) {
      const snapshot = safeNormalizeResumeSnapshot(resumable as any, {
        modelId: model.id,
        scope: 'speculativeDraftDownloadAsync(undefined)',
      });
      this.updateQueuedModelArtifact(model.id, model, artifact, {
        installState: 'queued',
        resumeData: snapshot,
      });
      useDownloadStore.getState().updateModelInQueue(model.id, { lifecycleStatus: LifecycleStatus.PAUSED });
      useDownloadStore.getState().setActiveDownload(null);
      return null;
    }
    if (result.status && result.status >= 400) {
      throw new AppError('download_http_error', `Speculative draft download failed with HTTP status ${result.status}`, {
        details: { modelId: model.id, artifactKind: artifact.kind, status: result.status },
      });
    }

    if (this.activeJob) {
      this.activeJob.resumable = null;
    }
    this.updateQueuedModelArtifact(model.id, model, artifact, {
      installState: 'verifying',
      localPath: fileName,
      downloadProgress: 1,
      resumeData: undefined,
    });
    const verification = await this.verifyChecksum(verificationTarget, localUri, { cleanupProtection });
    if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
      return null;
    }

    const installedArtifact: ModelArtifactMetadata = {
      ...artifact,
      localPath: fileName,
      sizeBytes: verification.sizeBytes,
      installState: 'installed',
      downloadProgress: 1,
      resumeData: undefined,
      errorCode: undefined,
      errorMessage: undefined,
      integrity: buildDownloadIntegrityMarker(verification),
    };
    this.updateQueuedModelArtifact(model.id, model, artifact, installedArtifact);
    return { artifact: installedArtifact, sizeBytes: verification.sizeBytes };
  }

  private async resolveProjectorDownloadFileName(
    projector: ProjectorArtifact,
    modelsDir: string,
  ): Promise<string> {
    const candidates = this.getProjectorDownloadFileNameCandidates(projector);
    const protectedCompletedFileNames = this.getProtectedCompletedModelFileNames({
      excludeProjector: projector,
    });
    const protectedQueuedFileNames = this.getProtectedQueuedDownloadFileNames({
      excludeProjector: projector,
    });
    let firstAvailableCandidate: string | undefined;

    for (const candidate of candidates) {
      if (protectedCompletedFileNames.has(candidate)) {
        console.warn('[ModelDownloadManager] Projector download candidate is already completed, skipping overwrite', {
          artifactKind: 'projector',
          pathCategory: 'model_storage',
        });
        continue;
      }
      if (protectedQueuedFileNames.has(candidate)) {
        console.warn('[ModelDownloadManager] Projector download candidate is already owned by another queued download, skipping', {
          artifactKind: 'projector',
          pathCategory: 'model_storage',
        });
        continue;
      }

      const candidatePath = safeJoinModelPath(modelsDir, candidate);
      if (!candidatePath) {
        continue;
      }

      const info = await FileSystem.getInfoAsync(candidatePath);
      if (!info.exists) {
        firstAvailableCandidate ??= candidate;
        continue;
      }
      if (isFileSystemDirectory(info)) {
        console.warn('[ModelDownloadManager] Projector download candidate is a directory, skipping', {
          artifactKind: 'projector',
          pathCategory: 'model_storage',
        });
        continue;
      }

      return candidate;
    }

    if (firstAvailableCandidate) {
      return firstAvailableCandidate;
    }

    throw new AppError('download_file_missing', 'No safe projector download file target is available', {
      details: { artifactKind: 'projector', candidateCount: candidates.length },
    });
  }

  private async downloadProjectorArtifact(
    model: ModelMetadata,
    projector: ProjectorArtifact,
    modelsDir: string,
    jobToken: number,
    downloadOptions: { headers?: Record<string, string> },
    reusableProjectorFile: ReusableProjectorDownloadFile | null,
    projectorResumeDiskPlanning: ResumeDiskPlanning | null,
  ): Promise<ProjectorDownloadResult | null> {
    let reusableProjectorRejected = false;

    if (reusableProjectorFile) {
      if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
        return null;
      }

      const reusableLocalUri = safeJoinModelPath(modelsDir, reusableProjectorFile.fileName);
      if (reusableLocalUri) {
        try {
          if (this.isCurrentJob(model.id, jobToken) && this.activeJob) {
            this.activeJob.resumable = null;
            this.activeJob.activeArtifact = 'projector';
            this.activeJob.activeProjectorId = projector.id;
            this.activeJob.activeProjector = projector;
          }

          const verification = await this.verifyChecksum(projector, reusableLocalUri, {
            cleanupProtection: { excludeProjector: projector },
          });

          if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
            return null;
          }

          return {
            projector: {
              ...projector,
              localPath: reusableProjectorFile.fileName,
              size: verification.sizeBytes,
              resumeData: undefined,
              downloadProgress: 1,
              lifecycleStatus: 'downloaded',
            },
            sizeBytes: verification.sizeBytes,
          };
        } catch (error) {
          if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
            return null;
          }

          console.warn('[ModelDownloadManager] Existing projector artifact cannot be reused', {
            artifactKind: 'projector',
            ...summarizeErrorForLog(error),
          });
          reusableProjectorRejected = true;
        }
      }
    }

    if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
      return null;
    }

    if (reusableProjectorRejected) {
      await this.assertSufficientDiskSpaceForProjectorDownload(model, projector);

      if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
        return null;
      }
    }

    const fileName = await this.resolveProjectorDownloadFileName(projector, modelsDir);
    const localUri = safeJoinModelPath(modelsDir, fileName);
    if (!localUri) {
      throw new AppError('action_failed', 'Invalid projector download file name', {
        details: { modelId: model.id, artifactKind: 'projector' },
      });
    }

    const projectorResumeData = projector.lifecycleStatus === 'paused'
      ? projectorResumeDiskPlanning?.resumeData
      : undefined;
    const shouldClearProjectorPartialStateForCleanStart = projector.lifecycleStatus === 'paused'
      && projectorResumeData === undefined
      && this.hasPartialResumeOrProgressState(projector);

    this.updateQueuedProjector(model.id, model, projector, {
      lifecycleStatus: 'downloading',
      localPath: fileName,
      downloadProgress: 0,
      ...(projectorResumeData !== undefined
        ? { resumeData: projectorResumeData }
        : shouldClearProjectorPartialStateForCleanStart
          ? { resumeData: undefined }
          : {}),
    });

    if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
      return null;
    }

    const projectorResumable = FileSystem.createDownloadResumable(
      projector.downloadUrl,
      localUri,
      downloadOptions,
      this.createProjectorProgressCallback(model, projector, jobToken),
      projectorResumeData,
    );

    if (this.isCurrentJob(model.id, jobToken) && this.activeJob) {
      this.activeJob.resumable = projectorResumable;
      this.activeJob.activeArtifact = 'projector';
      this.activeJob.activeProjectorId = projector.id;
      this.activeJob.activeProjector = projector;
    }

    const result = await projectorResumable.downloadAsync();

    if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
      return null;
    }

    if (!result) {
      console.warn(`[ModelDownloadManager] projector downloadAsync returned undefined. Marking ${model.id} as paused to avoid a stuck queue.`);

      const { updateModelInQueue, setActiveDownload } = useDownloadStore.getState();
      const currentModel = this.getQueuedModel(model.id, model);
      const resumeData = safeNormalizeResumeSnapshot(projectorResumable as any, { modelId: model.id, scope: 'projectorDownloadAsync(undefined)' });
      assertPrivateStorageWritableForDownloadMutation();
      updateModelInQueue(model.id, {
        lifecycleStatus: LifecycleStatus.PAUSED,
        ...this.buildProjectorQueueUpdates(currentModel, projector, {
          lifecycleStatus: 'paused',
          resumeData,
        }),
      });
      setActiveDownload(null);

      void backgroundTaskService.startBackgroundDownload({ type: 'downloadPaused' }).catch((error) => {
        console.warn('[ModelDownloadManager] Failed to update paused projector download notification', summarizeErrorForLog(error));
      });

      return null;
    }

    if (result.status && result.status >= 400) {
      throw new AppError('download_http_error', `Projector download failed with HTTP status ${result.status}`, {
        details: { modelId: model.id, artifactKind: 'projector', status: result.status },
      });
    }

    if (this.isCurrentJob(model.id, jobToken) && this.activeJob) {
      // Projector bytes are fully downloaded now; checksum/GGUF validation is not
      // resumable. Keep activeArtifact metadata so verification failures are
      // recorded against the projector, but clear the resumable and move the
      // queue into VERIFYING so pause requests are ignored instead of persisting
      // stale resume data for an already-complete artifact.
      this.activeJob.resumable = null;
      this.activeJob.activeArtifact = 'projector';
      this.activeJob.activeProjectorId = projector.id;
      this.activeJob.activeProjector = projector;
    }

    assertPrivateStorageWritableForDownloadMutation();
    const currentModelBeforeVerification = this.getQueuedModel(model.id, model);
    const { updateModelInQueue } = useDownloadStore.getState();
    updateModelInQueue(model.id, {
      lifecycleStatus: LifecycleStatus.VERIFYING,
      ...this.buildProjectorQueueUpdates(currentModelBeforeVerification, projector, {
        localPath: fileName,
        resumeData: undefined,
        downloadProgress: 1,
      }),
    });

    const verification = await this.verifyChecksum(projector, localUri, {
      cleanupProtection: { excludeProjector: projector },
    });

    if (!this.isCurrentJob(model.id, jobToken) || this.getStopReason(model.id, jobToken)) {
      return null;
    }

    const downloadedProjector: ProjectorArtifact = {
      ...projector,
      size: verification.sizeBytes,
      localPath: fileName,
      resumeData: undefined,
      downloadProgress: 1,
      lifecycleStatus: 'downloaded',
      matchStatus: projector.matchStatus as ProjectorMatchStatus,
    };

    this.updateQueuedProjector(model.id, model, downloadedProjector, downloadedProjector);

    return {
      projector: downloadedProjector,
      sizeBytes: verification.sizeBytes,
    };
  }

  public async verifyChecksum(
    model: Pick<ModelMetadata, 'id' | 'size' | 'sha256'>,
    localUri: string,
    options: VerifyChecksumOptions = {},
  ): Promise<DownloadVerificationResult> {
    const cleanupProtection = options.cleanupProtection ?? { excludeModelId: model.id };
    const verificationOwnerId = cleanupProtection.excludeProjector?.ownerModelId
      ?? cleanupProtection.excludeModelArtifact?.ownerModelId ?? model.id;
    const verificationJob = this.activeJob?.modelId === verificationOwnerId ? this.activeJob : null;
    let releaseVerification: (() => void) | undefined;
    if (verificationJob) {
      verificationJob.verificationCount = (verificationJob.verificationCount ?? 0) + 1;
      const currentVerification = new Promise<void>((resolve) => { releaseVerification = resolve; });
      verificationJob.verificationSettled = Promise.all([
        verificationJob.verificationSettled, currentVerification,
      ]).then(() => undefined);
    }
    try {
      const fileInfo = await FileSystem.getInfoAsync(localUri);
      if (!fileInfo.exists) {
        throw new AppError('download_file_missing', 'File does not exist after download', {
          details: buildVerificationErrorDetails(model, localUri),
        });
      }
      if (isFileSystemDirectory(fileInfo)) {
        throw new AppError('download_file_missing', 'Downloaded path is a directory, not a model file', {
          details: buildVerificationErrorDetails(model, localUri),
        });
      }

      const downloadedSize = fileInfo.size ?? 0;
      const expectedSize = model.size;

      if (typeof expectedSize === 'number' && expectedSize > 0 && downloadedSize !== expectedSize) {
        await this.deleteCorruptedDownload(localUri, model.id, cleanupProtection);
        throw new AppError(
          'download_verification_failed',
          `Size mismatch: Expected ${expectedSize} but got ${downloadedSize}`,
          {
            details: buildVerificationErrorDetails(model, localUri, { expectedSize, downloadedSize }),
          },
        );
      }

      // SHA-256 proves byte-for-byte integrity against upstream metadata, but it does
      // not prove that the bytes are a loadable GGUF payload. Keep this validation
      // outside the hash branch so every completed download passes the same file
      // format gate before it can be marked DOWNLOADED/verified_local.
      try {
        await validateGgufFileHeader(localUri, fileInfo);
      } catch (error) {
        if (error instanceof GgufValidationError) {
          if (shouldDeleteInvalidGgufDownload(error.reason)) {
            await this.deleteCorruptedDownload(localUri, model.id, cleanupProtection);
          }
          throw new AppError(
            'download_verification_failed',
            error.message,
            {
              details: {
                ...buildVerificationErrorDetails(model, localUri),
                reason: error.reason,
                ...(sanitizeErrorDetails(error.details) ?? {}),
              },
            },
          );
        }

        throw error;
      }

      const expectedHash = normalizeSha256Digest(model.sha256);
      if (!expectedHash) {
        return {
          integrity: typeof expectedSize === 'number' && expectedSize > 0 ? 'size' : 'unverified',
          sizeBytes: downloadedSize,
        };
      }

      const actualHash = normalizeSha256Digest(
        await RNFS.hash(this.toNativeFilePath(localUri), 'sha256'),
      );
      if (!actualHash || actualHash !== expectedHash) {
        await this.deleteCorruptedDownload(localUri, model.id, cleanupProtection);
        throw new AppError(
          'download_verification_failed',
          `Checksum mismatch for ${model.id}`,
          {
            details: buildVerificationErrorDetails(model, localUri, { expectedHash, actualHash }),
          },
        );
      }

      return { integrity: 'sha256', sha256: actualHash, sizeBytes: downloadedSize };
    } catch (error) {
      throw toSanitizedDownloadAppError(error, 'download_verification_failed');
    } finally {
      if (verificationJob) verificationJob.verificationCount = Math.max(0, (verificationJob.verificationCount ?? 1) - 1);
      releaseVerification?.();
    }
  }

  private async buildDownloadOptions(
    model: ModelMetadata,
    targetUrl: string,
    expectedRepoId: string,
  ): Promise<{ headers?: Record<string, string> }> {
    const requiresAuth = model.accessState !== ModelAccessState.PUBLIC || model.isGated || model.isPrivate;
    const isTrustedHuggingFaceDownload = isTrustedHuggingFaceResolveUrlForRepo(targetUrl, expectedRepoId);

    if (!requiresAuth || !isTrustedHuggingFaceDownload) {
      return {};
    }

    const token = await huggingFaceTokenService.getToken();
    if (!token) {
      return {};
    }

    return {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    };
  }

  /** Explicit preparation also serves as retry/resume; the existing queue owns lifecycle. */
  public prepareCompanion(model: ModelMetadata, artifactId: string): void {
    const artifact = getManagedCompanionArtifacts(model).find(item => item.id === artifactId);
    if (!artifact || (artifact.boundToModelIdentity && artifact.boundToModelIdentity !== getCompanionBindingIdentity(model))) {
      throw new AppError('action_failed', 'Companion binding does not match this model');
    }
    const persistedBase = registry.getModel(model.id);
    const installedBase = persistedBase && getCompanionBindingIdentity(persistedBase) === getCompanionBindingIdentity(model)
      ? persistedBase : model;
    if (!installedBase.localPath || (installedBase.lifecycleStatus !== LifecycleStatus.DOWNLOADED && installedBase.lifecycleStatus !== LifecycleStatus.ACTIVE)) {
      throw new AppError('action_failed', 'Download the base model before preparing optional resources');
    }
    const queued = useDownloadStore.getState().queue.find(item => item.id === model.id);
    if (queued && [LifecycleStatus.DOWNLOADING, LifecycleStatus.VERIFYING, LifecycleStatus.QUEUED].includes(queued.lifecycleStatus)) {
      throw new AppError('action_failed', 'A resource download is already in progress');
    }
    useDownloadStore.getState().addToQueue(model, { companionArtifactId: artifactId });
  }

  public async removeCompanion(modelId: string, artifactId: string): Promise<void> {
    if (this.activeJob?.modelId === modelId || useDownloadStore.getState().queue.some(item => item.id === modelId)) {
      throw new AppError('action_failed', 'Cancel the resource download before removing it');
    }
    await ModelDownloadManager.runWithIdleModelDownloads(() => {
      const paths = registry.getModelResourcePathsForRemoval(modelId, artifactId);
      return llmEngineService.runWithIdleModelResources(() => registry.removeCompanion(modelId, artifactId, paths), paths);
    });
  }

  public async pauseDownload(modelId: string) {
    const { queue, updateModelInQueue, setActiveDownload } = useDownloadStore.getState();
    const queuedModel = queue.find((model) => model.id === modelId) ?? null;
    if (queuedModel?.lifecycleStatus === LifecycleStatus.VERIFYING) {
      // Verifying is not a resumable operation. Use "Cancel" to stop and clean up.
      console.warn(`[ModelDownloadManager] pauseDownload(${modelId}) ignored during VERIFYING`);
      return;
    }

    const activeJobForPauseGuard = this.activeJob?.modelId === modelId
      ? this.activeJob
      : null;
    if (
      (activeJobForPauseGuard?.activeArtifact === 'projector'
        || activeJobForPauseGuard?.activeArtifact === 'speculative_draft')
      && activeJobForPauseGuard.resumable === null
    ) {
      // Reusable projector checksum/GGUF verification is not resumable, even if
      // the owning model queue row still says DOWNLOADING after the base model
      // phase. Treat it like VERIFYING so pause cannot persist stale resume data.
      console.warn(`[ModelDownloadManager] pauseDownload(${modelId}) ignored during companion artifact verification`);
      return;
    }

    if (!(await this.canPersistDownloadMutation())) {
      return;
    }

    const job = this.activeJob;
    if (!job || job.modelId !== modelId) {
      // Best-effort: allow pausing a queued download before it becomes active.
      await this.persistDownloadStoreMutation(() => {
        const queuedProjector = queuedModel ? this.resolveProjectorForDownload(queuedModel) : null;
        updateModelInQueue(modelId, {
          lifecycleStatus: LifecycleStatus.PAUSED,
          ...(queuedModel && queuedProjector
            ? this.buildProjectorQueueUpdates(queuedModel, queuedProjector, { lifecycleStatus: 'paused' })
            : {}),
        });
      });
      return;
    }

    const jobToken = job.jobToken;
    const activeArtifact = job.activeArtifact;
    const activeProjectorId = job.activeProjectorId;
    const activeProjector = job.activeProjector;
    const activeModelArtifactId = job.activeModelArtifactId;
    const activeModelArtifact = job.activeModelArtifact;
    let resumeSnapshot: unknown | null = null;

    try {
      job.stopReason = 'pause';
      if (job.resumable) {
        try {
          resumeSnapshot = await job.resumable.pauseAsync();
        } catch (error) {
          console.warn(`[ModelDownloadManager] pauseAsync failed for ${modelId}`, summarizeErrorForLog(error));

          try {
            resumeSnapshot = job.resumable.savable?.() ?? null;
          } catch {
            resumeSnapshot = null;
          }
        }
      }

      // No resumable yet (pre-download checks). Mark as paused and drop the active state.
    } finally {
      if (this.isCurrentJob(modelId, jobToken)) {
        const latestQueuedModel = useDownloadStore.getState().queue.find((model) => model.id === modelId) ?? queuedModel;
        const updates: Partial<ModelMetadata> = { lifecycleStatus: LifecycleStatus.PAUSED };
        const resumeData = safeNormalizeResumeSnapshotValue(resumeSnapshot, { modelId, scope: 'pauseDownload' });
        if (resumeData && activeArtifact === 'model') {
          updates.resumeData = resumeData;
        }
        const currentActiveProjector = activeProjectorId && latestQueuedModel
          ? getEffectiveActiveVariantProjectorCandidates(latestQueuedModel)
            .find((projector) => projector.id === activeProjectorId)
          : undefined;
        const fallbackQueuedProjector = !activeProjectorId && latestQueuedModel
          ? this.resolveProjectorForDownload(latestQueuedModel)
          : null;
        const projectorToPause = activeProjector
          ?? currentActiveProjector
          ?? (fallbackQueuedProjector?.lifecycleStatus === 'queued' ? fallbackQueuedProjector : undefined);
        if (latestQueuedModel && projectorToPause) {
          const projectorResumeData = activeArtifact === 'projector' && activeProjectorId ? resumeData : undefined;
          const projectorUpdates = this.updateProjectorState(latestQueuedModel, projectorToPause, {
            lifecycleStatus: 'paused',
            resumeData: projectorResumeData,
          });
          Object.assign(updates, projectorUpdates);
        }
        if (latestQueuedModel && activeArtifact === 'speculative_draft' && activeModelArtifactId) {
          Object.assign(updates, this.updateModelArtifactState(
            latestQueuedModel,
            activeModelArtifact?.id ?? activeModelArtifactId,
            {
              installState: activeModelArtifact?.kind === 'speculative_draft' ? 'queued' : 'paused',
              resumeData,
            },
          ));
        }

        await this.persistDownloadStoreMutation(() => {
          updateModelInQueue(modelId, updates);
          setActiveDownload(null);
        });
      }
    }
  }

  public async cancelDownload(modelId: string, options: { waitForDrain?: boolean } = {}) {
    const { queue, removeFromQueue, activeDownloadId, setActiveDownload } = useDownloadStore.getState();
    const queuedModel = queue.find((model) => model.id === modelId);
    const companionArtifactId = useDownloadStore.getState().downloadOptionsByModelId[modelId]?.companionArtifactId;
    let shouldProcessAfterCleanup = false;
    let shouldDeletePartialFiles = false;
    let safeToDeletePartialFiles = true;
    let shouldWaitForActiveJobToSettle = false;
    let cancelJob: ActiveDownloadJob | null = null;
    let cancelActiveArtifact: ActiveDownloadJob['activeArtifact'] = undefined;

    this.queueProcessingHoldCount += 1;
    try {
      if (!(await this.canPersistDownloadMutation())) {
        return;
      }

      const job = this.activeJob?.modelId === modelId
        ? this.activeJob
        : null;
      cancelJob = job;
      cancelActiveArtifact = job?.activeArtifact;
      const hasPendingVerification = (job?.verificationCount ?? 0) > 0;
      const canInvalidateActiveJobImmediately = job !== null && job.resumable === null && !hasPendingVerification;
      if (job) {
        job.stopReason = 'cancel';
        if (hasPendingVerification) {
          // Keep the file owner until native hashing and any verification cleanup
          // settle. A retry must not reuse a path still read by this generation.
          shouldWaitForActiveJobToSettle = true;
          safeToDeletePartialFiles = false;
          job.deferredCancelCleanupFileNames = this.getCancelCleanupFileNameCandidates(queuedModel, modelId, {
            activeArtifact: job.activeArtifact, companionArtifactId,
          });
          this.isProcessing = true;
        }
      }

      if (job?.resumable) {
        job.deferredCancelCleanupFileNames = this.getCancelCleanupFileNameCandidates(queuedModel, modelId, {
          activeArtifact: job.activeArtifact,
        });
        try {
          await job.resumable.pauseAsync(); // Stop active one
          job.deferredCancelCleanupFileNames = undefined;
        } catch (error) {
          console.warn(`[ModelDownloadManager] Failed to pause active download during cancel for ${modelId}`, summarizeErrorForLog(error));
          const activeJobStillCurrent = this.activeJob === job && this.isCurrentJob(modelId, job.jobToken);
          safeToDeletePartialFiles = !activeJobStillCurrent;
          shouldWaitForActiveJobToSettle = activeJobStillCurrent;
          if (activeJobStillCurrent) {
            this.isProcessing = true;
          }
        }
      }

      if (activeDownloadId === modelId) {
        const didPersistActiveClear = await this.persistDownloadStoreMutation(() => {
          setActiveDownload(null);
        });
        if (!didPersistActiveClear) {
          return;
        }
      }

      shouldProcessAfterCleanup = !shouldWaitForActiveJobToSettle;

      // Remove from queue first to stop UI
      const didPersistQueueRemoval = await this.persistDownloadStoreMutation(() => {
        removeFromQueue(modelId);
      });
      if (!didPersistQueueRemoval) {
        return;
      }
      if (canInvalidateActiveJobImmediately && job !== null && this.activeJob === job && this.isCurrentJob(modelId, job.jobToken)) {
        this.activeJob = null;
        this.isProcessing = false;
      }
      shouldDeletePartialFiles = safeToDeletePartialFiles;

    } finally {
      try {
        if (shouldDeletePartialFiles) {
          // Delete the partial file to free up disk space before allowing any requeued
          // item for the same filename to create a new resumable.
          await this.deleteDownloadFiles(
            this.getCancelCleanupFileNameCandidates(queuedModel, modelId, {
              activeArtifact: cancelActiveArtifact,
              companionArtifactId,
            }),
            modelId,
          );
        }
      } catch (error) {
        console.error(`[ModelDownloadManager] Failed to delete partial file for ${modelId}`, summarizeErrorForLog(error));
      } finally {
        this.queueProcessingHoldCount = Math.max(0, this.queueProcessingHoldCount - 1);
        const activeCancelJobStillCurrent = shouldWaitForActiveJobToSettle
          && cancelJob !== null
          && this.activeJob === cancelJob
          && this.isCurrentJob(modelId, cancelJob.jobToken);
        if (shouldProcessAfterCleanup || (shouldWaitForActiveJobToSettle && !activeCancelJobStillCurrent)) {
          void this.processQueue();
        }
        if (options.waitForDrain) await cancelJob?.settled;
      }
    }
  }

  private getDownloadFileNameCandidates(
    model: Pick<ModelMetadata, 'id' | 'resolvedFileName' | 'hfRevision' | 'localPath'>,
  ): string[] {
    const candidates = getCandidateModelDownloadFileNames(model);
    return model.localPath && isValidLocalFileName(model.localPath)
      ? Array.from(new Set([model.localPath, ...candidates]))
      : candidates;
  }

  private getCancelCleanupFileNameCandidates(
    queuedModel: ModelMetadata | undefined,
    modelId: string,
    options?: { activeArtifact?: ActiveDownloadJob['activeArtifact']; companionArtifactId?: string },
  ): string[] {
    const modelCandidates = queuedModel
      ? this.getDownloadFileNameCandidates(queuedModel)
      : getCandidateModelDownloadFileNames({
        id: modelId,
        resolvedFileName: undefined,
        hfRevision: undefined,
      });
    const selectedProjector = queuedModel ? this.resolveProjectorForDownload(queuedModel) : null;
    const projectorCandidates = selectedProjector
      ? this.getProjectorDownloadFileNameCandidates(selectedProjector)
      : [];
    // Cleanup follows the queued artifact association rather than today's MTP
    // preference. Otherwise switching MTP off after pausing/canceling a draft
    // could leave its partial file orphaned.
    const configuredSpeculativeDraft = queuedModel
      ? this.resolveSpeculativeDraftForDownload(queuedModel, options?.companionArtifactId ? { companionArtifactId: options.companionArtifactId } : useDownloadStore.getState().downloadOptionsByModelId[modelId]) ?? getConfiguredMtpDraftArtifact(queuedModel) ?? null
      : null;
    const speculativeDraftCandidates = configuredSpeculativeDraft
      ? this.getCompanionArtifactDownloadFileNameCandidates(modelId, configuredSpeculativeDraft)
      : [];
    const protectedBaseCheckpointFileName = queuedModel
      && this.hasVerifiedQueuedBaseCheckpoint(queuedModel)
      && (
        options?.activeArtifact === 'projector'
        || options?.activeArtifact === 'speculative_draft'
        || selectedProjector !== null
        || configuredSpeculativeDraft !== null
      )
      ? queuedModel.localPath
      : undefined;
    const safeModelCandidates = protectedBaseCheckpointFileName
      ? modelCandidates.filter((candidate) => candidate !== protectedBaseCheckpointFileName)
      : modelCandidates;
    const safeProjectorCandidates = protectedBaseCheckpointFileName
      ? projectorCandidates.filter((candidate) => candidate !== protectedBaseCheckpointFileName)
      : projectorCandidates;

    const safeSpeculativeDraftCandidates = protectedBaseCheckpointFileName
      ? speculativeDraftCandidates.filter((candidate) => candidate !== protectedBaseCheckpointFileName)
      : speculativeDraftCandidates;

    return Array.from(new Set([
      ...safeModelCandidates,
      ...safeProjectorCandidates,
      ...safeSpeculativeDraftCandidates,
    ]));
  }

  private hasVerifiedQueuedBaseCheckpoint(
    model: Pick<ModelMetadata, 'localPath' | 'downloadProgress' | 'downloadIntegrity' | 'metadataTrust'>,
  ): model is typeof model & { localPath: string } {
    return isValidLocalFileName(model.localPath)
      && model.downloadProgress === 1
      && (model.downloadIntegrity !== undefined || model.metadataTrust === 'verified_local');
  }

  private getProtectedCompletedModelFileNames(options: CorruptedDownloadProtectionOptions = {}): Set<string> {
    return new Set(
      registry.getModels()
        .flatMap((model) => [
          ...(
            model.lifecycleStatus === LifecycleStatus.DOWNLOADED
            || model.lifecycleStatus === LifecycleStatus.ACTIVE
              ? [model.localPath]
              : []
          ),
          ...getAllModelProjectorCandidates(model)
            .filter((projector) => isStoredProjectorArtifact(projector))
            .filter((projector) => !(
              options.excludeProjector
              && projector.ownerModelId === options.excludeProjector.ownerModelId
              && projector.id === options.excludeProjector.id
            ))
            .map((projector) => projector.localPath),
          ...getProjectorArtifacts(model)
            .filter((artifact) => artifact.installState === 'installed')
            .filter((artifact) => !(
              options.excludeProjector
              && model.id === options.excludeProjector.ownerModelId
              && artifact.id === options.excludeProjector.id
            ))
            .map((artifact) => artifact.localPath),
          ...getManagedCompanionArtifacts(model)
            .filter((artifact) => artifact.installState === 'installed')
            .filter((artifact) => !(
              options.excludeModelArtifact
              && model.id === options.excludeModelArtifact.ownerModelId
              && artifact.id === options.excludeModelArtifact.id
            ))
            .map((artifact) => artifact.localPath),
        ])
        .filter((fileName): fileName is string => typeof fileName === 'string' && isValidLocalFileName(fileName)),
    );
  }

  private async resolveDownloadFileName(
    model: Pick<ModelMetadata, 'id' | 'resolvedFileName' | 'hfRevision' | 'localPath'>,
    modelsDir: string,
  ): Promise<string> {
    const candidates = this.getDownloadFileNameCandidates(model);
    const protectedCompletedFileNames = this.getProtectedCompletedModelFileNames();
    const protectedQueuedFileNames = this.getProtectedQueuedDownloadFileNames({ excludeModelId: model.id });
    let firstAvailableCandidate: string | undefined;

    for (const candidate of candidates) {
      if (protectedCompletedFileNames.has(candidate)) {
        console.warn('[ModelDownloadManager] Download candidate is a completed model file, skipping', {
          artifactKind: 'model',
          pathCategory: 'model_storage',
        });
        continue;
      }
      if (protectedQueuedFileNames.has(candidate)) {
        console.warn('[ModelDownloadManager] Download candidate is still owned by another queued download, skipping', {
          artifactKind: 'model',
          pathCategory: 'model_storage',
        });
        continue;
      }

      const candidatePath = safeJoinModelPath(modelsDir, candidate);
      if (!candidatePath) {
        continue;
      }
      const info = await FileSystem.getInfoAsync(candidatePath);
      if (!info.exists) {
        firstAvailableCandidate ??= candidate;
        continue;
      }
      if (isFileSystemDirectory(info)) {
        console.warn('[ModelDownloadManager] Download candidate is a directory, skipping', {
          artifactKind: 'model',
          pathCategory: 'model_storage',
        });
        continue;
      }
      if (info.exists) {
        return candidate;
      }
    }

    if (firstAvailableCandidate) {
      return firstAvailableCandidate;
    }

    throw new AppError('download_file_missing', `No safe download file target is available for ${model.id}`, {
      details: { modelId: model.id, artifactKind: 'model', candidateCount: candidates.length },
    });
  }

  private async deleteDownloadFiles(fileNames: string[], modelId: string): Promise<void> {
    const modelsDir = getModelsDir();
    if (!modelsDir) {
      return;
    }

    let deletedAnyFile = false;
    const protectedCompletedFileNames = this.getProtectedCompletedModelFileNames();
    const protectedQueuedFileNames = this.getProtectedQueuedDownloadFileNames({ excludeModelId: modelId });

    for (const fileName of Array.from(new Set(fileNames))) {
      if (protectedCompletedFileNames.has(fileName)) {
        console.warn('[ModelDownloadManager] Partial download candidate is a completed model file, skipping', {
          artifactKind: 'model',
          pathCategory: 'model_storage',
        });
        continue;
      }
      if (protectedQueuedFileNames.has(fileName)) {
        console.warn('[ModelDownloadManager] Partial download candidate is still owned by another queued download, skipping', {
          artifactKind: 'model',
          pathCategory: 'model_storage',
        });
        continue;
      }

      const localUri = safeJoinModelPath(modelsDir, fileName);
      if (!localUri) {
        continue;
      }
      const fileInfo = await FileSystem.getInfoAsync(localUri);
      if (!fileInfo.exists) {
        continue;
      }
      if (isFileSystemDirectory(fileInfo)) {
        console.warn('[ModelDownloadManager] Partial download candidate is a directory, skipping', {
          artifactKind: 'model',
          pathCategory: 'model_storage',
        });
        continue;
      }

      await FileSystem.deleteAsync(localUri, { idempotent: true });
      deletedAnyFile = true;
    }

    if (deletedAnyFile) {
      console.log(`[ModelDownloadManager] Deleted partial download for ${modelId}`);
    }
  }

  private toNativeFilePath(fileUri: string): string {
    return fileUriToNativePath(fileUri);
  }

  private async resolveMemoryFit(
    size: number | null,
    metadataTrust: ModelMetadata['metadataTrust'],
    gguf?: ModelMetadata['gguf'],
  ): Promise<{
    fitsInRam: boolean | null;
    decision: ModelMemoryFitDecision;
    confidence: ModelMemoryFitConfidence;
  }> {
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
      return { fitsInRam: null, decision: 'unknown', confidence: 'low' };
    }

    let totalMemoryBytes: number | null = null;
    try {
      totalMemoryBytes = await DeviceInfo.getTotalMemory();
    } catch {
      totalMemoryBytes = null;
    }
    const fit = estimateFastMemoryFit({
      modelSizeBytes: size,
      totalMemoryBytes,
      metadataTrust,
      ggufMetadata: gguf as Record<string, unknown> | undefined,
    });

    return {
      fitsInRam: fit.decision === 'unknown'
        ? null
        : fit.decision === 'fits_high_confidence' || fit.decision === 'fits_low_confidence',
      decision: fit.decision,
      confidence: fit.confidence,
    };
  }

  private async deleteCorruptedDownload(
    localUri: string,
    modelId: string,
    protectionOptions: CorruptedDownloadProtectionOptions = { excludeModelId: modelId },
  ): Promise<void> {
    try {
      const modelsDir = getModelsDir();
      const protectedCompletedUris = modelsDir
        ? new Set(
          Array.from(this.getProtectedCompletedModelFileNames(protectionOptions))
            .map((fileName) => safeJoinModelPath(modelsDir, fileName))
            .filter((uri): uri is string => typeof uri === 'string'),
        )
        : new Set<string>();
      const protectedQueuedUris = modelsDir
        ? new Set(
          Array.from(this.getProtectedQueuedDownloadFileNames(protectionOptions))
            .map((fileName) => safeJoinModelPath(modelsDir, fileName))
            .filter((uri): uri is string => typeof uri === 'string'),
        )
        : new Set<string>();
      if (protectedCompletedUris.has(localUri)) {
        console.warn(`[ModelDownloadManager] Corrupted download path for ${modelId} is a completed model file, skipping delete`);
        return;
      }
      if (protectedQueuedUris.has(localUri)) {
        console.warn(`[ModelDownloadManager] Corrupted download path for ${modelId} is still owned by another queued download, skipping delete`);
        return;
      }

      const fileInfo = await FileSystem.getInfoAsync(localUri);
      if (!fileInfo.exists || isFileSystemDirectory(fileInfo)) {
        if (fileInfo.exists) {
          console.warn(`[ModelDownloadManager] Corrupted download path for ${modelId} is a directory, skipping delete`);
        }
        return;
      }
      await FileSystem.deleteAsync(localUri, { idempotent: true });
    } catch (error) {
      console.warn(`[ModelDownloadManager] Failed to delete corrupted download for ${modelId}`, summarizeErrorForLog(error));
    }
  }
}

export function getModelDownloadManager(): ModelDownloadManager {
  return ModelDownloadManager.getInstance();
}

export function resumeModelDownloadQueueIfStorageReady(): void {
  ModelDownloadManager.getInstance().resumeQueueIfStorageReady();
}

export async function resetModelDownloadManagerForPrivateStorageReset(): Promise<void> {
  await ModelDownloadManager.resetRuntimeForPrivateStorageReset();
}

export async function stopModelDownloadManagerForPrivateStorageBlocked(): Promise<void> {
  await ModelDownloadManager.stopRuntimeForPrivateStorageBlocked();
}

/** Serializes model-file removal against downloads, including shared companion verification. */
export function runWithIdleModelDownloads<T>(operation: () => Promise<T>): Promise<T> {
  return ModelDownloadManager.runWithIdleModelDownloads(operation);
}
