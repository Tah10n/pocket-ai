import * as FileSystem from 'expo-file-system/legacy';
import * as RNFS from 'react-native-fs';
import { LifecycleStatus, type ModelMetadata } from '../types/models';
import { getThreadActiveModelId } from '../types/chat';
import { useChatStore } from '../store/chatStore';
import { useDownloadStore } from '../store/downloadStore';
import { getModelFileIdentity, getModelRoleEvidence, mergeModelRoleEvidence } from '../utils/modelRoles';
import { getSelectedManagedCompanions, isManagedCompanionArtifact, isUninstalledModelRecord, mergeModelArtifacts } from '../utils/modelArtifacts';
import { fileUriToNativePath, isValidLocalFileName, safeJoinModelPath } from '../utils/safeFilePath';
import { validateGgufFileHeader } from '../utils/ggufValidation';
import { normalizeSha256Digest } from '../utils/sha256';
import { validateAuxiliaryModelBeforeInit } from './AuxiliaryModelAdmission';
import { AppError } from './AppError';
import { registry } from './LocalStorageRegistry';
import { llmEngineService } from './LLMEngineService';
import { runWithIdleModelDownloads } from './ModelDownloadManager';
import { getModelsDir } from './FileSystemSetup';
import { assertPrivateStorageWritable, isPrivateStorageWritable } from './storage';
import { DEFAULT_TTS_PROFILE_ID, TTS_EXECUTION_PROFILES } from './TtsExecutionProfiles';
import {
  getSettings, subscribeSettings, updateSettings,
  type AuxiliaryModelRole,
} from './SettingsStore';

export type AuxiliaryCheckCode = 'selection_missing' | 'selection_changed' | 'role_unknown'
  | 'files_missing' | 'integrity_failed' | 'memory_unknown' | 'memory_insufficient'
  | 'busy' | 'cancelled' | 'native_failed' | 'restore_failed';

export class AuxiliaryModelError extends Error {
  constructor(readonly code: AuxiliaryCheckCode) { super(code); this.name = 'AuxiliaryModelError'; }
}

/** Resolve an explicit resource edit without replacing installed or queued bytes. */
export function resolveModelForResourceEdit(model: ModelMetadata): ModelMetadata {
  assertPrivateStorageWritable();
  if (useDownloadStore.getState().queue.some((entry) => entry.id === model.id)) {
    throw new AuxiliaryModelError('busy');
  }
  const persisted = registry.getModel(model.id);
  if (!persisted) return model;
  if (getModelFileIdentity(persisted) === getModelFileIdentity(model)) return persisted;
  if (!isUninstalledModelRecord(persisted) || !isUninstalledModelRecord(model)) {
    throw new AuxiliaryModelError('selection_changed');
  }
  // Keep retained companion files owned by this record; their old binding stays
  // inactive until the user explicitly binds them to the new base variant.
  return {
    ...persisted, ...model,
    artifacts: mergeModelArtifacts(model.artifacts ?? [], persisted.artifacts?.filter(isManagedCompanionArtifact), {
      preservePersistedRuntimeState: true,
    }),
    roleEvidence: mergeModelRoleEvidence(model.roleEvidence, persisted.roleEvidence),
    roleValidation: undefined,
  };
}

export function selectAuxiliaryModel(role: AuxiliaryModelRole, model: ModelMetadata | null): void {
  assertPrivateStorageWritable();
  const auxiliaryModels = { ...getSettings().auxiliaryModels };
  if (!model) delete auxiliaryModels[role];
  else {
    if (!getModelRoleEvidence(model).some((evidence) => evidence.role === role)) {
      throw new AuxiliaryModelError('role_unknown');
    }
    // The catalog selection is persisted without changing chat settings or loading a context.
    const selected = resolveModelForResourceEdit(model);
    if (selected !== registry.getModel(model.id)) registry.updateModel(selected);
    auxiliaryModels[role] = { modelId: model.id, fileIdentity: getModelFileIdentity(selected) };
  }
  updateSettings({ auxiliaryModels, ...(role === 'tts' ? { autoSelectTtsModel: false } : {}) });
}

/** Resolve installed metadata only; file integrity and memory admission remain with TtsService. */
function getPreferredInstalledTtsModel(): ModelMetadata | undefined {
  const profile = TTS_EXECUTION_PROFILES.find(entry => entry.id === DEFAULT_TTS_PROFILE_ID);
  if (!profile) return undefined;
  const candidates = registry.getModels().filter(model => {
    if (![LifecycleStatus.DOWNLOADED, LifecycleStatus.ACTIVE].includes(model.lifecycleStatus)
      || !isValidLocalFileName(model.localPath) || model.size !== profile.backbone.bytes
      || normalizeSha256Digest(model.sha256) !== profile.backbone.sha256
      || !getModelRoleEvidence(model).some(entry => entry.role === 'tts')) return false;
    // Match the same first selected codec that TtsService resolves, including its base binding.
    const codec = getSelectedManagedCompanions(model).find(artifact => artifact.kind === 'tts_codec');
    return codec?.installState === 'installed' && isValidLocalFileName(codec.localPath)
      && codec.sizeBytes === profile.codec.bytes && normalizeSha256Digest(codec.sha256) === profile.codec.sha256;
  });
  // Catalog/registry ordering changes must not change the automatic selection.
  return candidates.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)[0];
}

export function getAuxiliarySelection(role: AuxiliaryModelRole): ModelMetadata | undefined {
  const settings = getSettings();
  const binding = settings.auxiliaryModels?.[role];
  if (binding) {
    const model = registry.getModel(binding.modelId);
    return model && getModelFileIdentity(model) === binding.fileIdentity ? model : undefined;
  }
  return role === 'tts' && settings.autoSelectTtsModel !== false ? getPreferredInstalledTtsModel() : undefined;
}

// Small CPU embedding/rank checks use a bounded context and explicit workspace reserve.
// This is a conservative, low-confidence admission policy, not a chat-profile estimate.
export function estimateAuxiliaryCheckBytes(model: ModelMetadata, role: AuxiliaryModelRole): number | null {
  if (role === 'tts' || !model.size || model.size <= 0 || model.size > 512 * 1024 * 1024) return null;
  return Math.ceil(model.size * 2 + 256 * 1024 * 1024);
}

export async function validateAuxiliaryFile(model: ModelMetadata): Promise<string> {
  const modelsDir = getModelsDir();
  const uri = modelsDir && model.localPath ? safeJoinModelPath(modelsDir, model.localPath) : null;
  if (!uri || ![LifecycleStatus.DOWNLOADED, LifecycleStatus.ACTIVE].includes(model.lifecycleStatus)) {
    throw new AuxiliaryModelError('files_missing');
  }
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists || info.isDirectory || !model.size || info.size !== model.size) {
      throw new AuxiliaryModelError('integrity_failed');
    }
    await validateGgufFileHeader(uri, info);
    const expectedHash = normalizeSha256Digest(model.sha256);
    if (expectedHash && normalizeSha256Digest(await RNFS.hash(fileUriToNativePath(uri), 'sha256')) !== expectedHash) {
      throw new AuxiliaryModelError('integrity_failed');
    }
    return fileUriToNativePath(uri);
  } catch (error) {
    if (error instanceof AuxiliaryModelError) throw error;
    throw new AuxiliaryModelError('integrity_failed');
  }
}

// The pinned serial native embedding implementation captures its first dimension
// in a function-static variable. A process restart is required to change it safely.
let nativePooledEmbeddingDimension: number | undefined;
export function claimNativePooledEmbeddingDimension(dimensions: number): void {
  if (!Number.isSafeInteger(dimensions) || dimensions < 1 || dimensions > 4096
    || (nativePooledEmbeddingDimension !== undefined && nativePooledEmbeddingDimension !== dimensions)) {
    throw new AuxiliaryModelError('native_failed');
  }
  nativePooledEmbeddingDimension = dimensions;
}

function selectionSnapshot(): string {
  const state = useChatStore.getState();
  const thread = state.activeThreadId ? state.threads[state.activeThreadId] : undefined;
  const settings = getSettings();
  return JSON.stringify([state.activeThreadId, thread ? getThreadActiveModelId(thread) : null,
    settings.activeModelId, settings.modelLoadParamsByModelId, settings.modelParamsByModelId, settings.auxiliaryModels]);
}

export async function checkAuxiliaryModel(
  role: AuxiliaryModelRole,
  options: { signal?: AbortSignal; verifyEmbedding?: boolean } = {},
): Promise<{ operation: 'load' | 'embedding'; dimensions?: number; memoryConfidence: 'low' }> {
  assertPrivateStorageWritable();
  if (llmEngineService.hasAuxiliaryContextOperation()) throw new AuxiliaryModelError('busy');
  const model = getAuxiliarySelection(role);
  if (!model) throw new AuxiliaryModelError('selection_missing');
  if (!getModelRoleEvidence(model).some((entry) => entry.role === role)) throw new AuxiliaryModelError('role_unknown');
  const requiredBytes = estimateAuxiliaryCheckBytes(model, role);
  if (requiredBytes === null) throw new AuxiliaryModelError('memory_unknown');
  const identity = getModelFileIdentity(model);
  const initialSelection = selectionSnapshot();
  const previousModelId = llmEngineService.getState().activeModelId;
  const previousModel = previousModelId ? registry.getModel(previousModelId) : undefined;
  const previousIdentity = previousModel ? getModelFileIdentity(previousModel) : undefined;
  let invalidated = false;
  const checkSelection = () => {
    if (!isPrivateStorageWritable() || selectionSnapshot() !== initialSelection) invalidated = true;
  };
  const unsubscribers = [subscribeSettings(checkSelection), useChatStore.subscribe(checkSelection),
    registry.subscribeModels(() => {
      const current = registry.getModel(model.id);
      if (!current || getModelFileIdentity(current) !== identity || current.localPath !== model.localPath) invalidated = true;
      if (previousModel) {
        const currentPrevious = registry.getModel(previousModel.id);
        if (!currentPrevious || getModelFileIdentity(currentPrevious) !== previousIdentity
          || currentPrevious.localPath !== previousModel.localPath) invalidated = true;
      }
    })];
  const isCurrent = () => !invalidated && isPrivateStorageWritable();
  try {
    // Reading/hash verification owns files too. Keep the loaded chat intact,
    // while excluding native lifecycle changes and download/deletion mutations.
    const path = await runWithIdleModelDownloads(() => llmEngineService.runWithIdleModelResources(
      () => validateAuxiliaryFile(model), [],
    ));
    if (!isCurrent()) throw new AuxiliaryModelError('selection_changed');
    const result = await llmEngineService.runWithAuxiliaryContext({
      modelId: model.id,
      signal: options.signal,
      isCurrent,
      initParams: {
        model: path, n_ctx: 512, n_batch: 512, n_ubatch: 512, n_gpu_layers: 0,
        embedding: true, ...(role === 'reranker' ? { pooling_type: 'rank' as const } : {}),
        n_parallel: 1, use_mmap: true, use_mlock: false,
        state_cache_budget_mb: 0, state_cache_max_checkpoints: 8,
      },
      beforeInit: () => validateAuxiliaryModelBeforeInit({
        requiredBytes,
        assertCurrent: () => {
          if (options.signal?.aborted) throw new AuxiliaryModelError('cancelled');
          if (!isCurrent()) throw new AuxiliaryModelError('selection_changed');
          const live = getAuxiliarySelection(role);
          if (!live || live.id !== model.id || getModelFileIdentity(live) !== identity
            || live.localPath !== model.localPath) throw new AuxiliaryModelError('selection_changed');
        },
        validateFile: () => validateAuxiliaryFile(model),
        memoryError: code => new AuxiliaryModelError(code),
      }),
    }, async (context) => {
      if (options.verifyEmbedding && role === 'embedding') {
        claimNativePooledEmbeddingDimension(context.model.nEmbd);
        const { embedding } = await context.embedding('Resource compatibility check.');
        if (!embedding.length || embedding.some((value) => !Number.isFinite(value))
          || (context.model.nEmbd > 0 && embedding.length !== context.model.nEmbd)) {
          throw new AuxiliaryModelError('native_failed');
        }
        return { operation: 'embedding' as const, dimensions: embedding.length, memoryConfidence: 'low' as const };
      }
      return { operation: 'load' as const, memoryConfidence: 'low' as const };
    });
    if (!isCurrent() || options.signal?.aborted) throw new AuxiliaryModelError(options.signal?.aborted ? 'cancelled' : 'selection_changed');
    const current = registry.getModel(model.id);
    if (current && getModelFileIdentity(current) === identity) {
      registry.updateModel({ ...current, roleValidation: [
        ...(current.roleValidation ?? []).filter((entry) => entry.role !== role),
        { role, fileIdentity: identity, runtimeVersion: '0.13.0-rc.3', checkedAt: Date.now(),
          operation: result.operation, status: 'passed' },
      ] });
    }
    return result;
  } catch (error) {
    if (error instanceof AuxiliaryModelError) throw error;
    // Stop still permits restoration. Only report a restore failure from this transaction.
    if (error instanceof AppError && error.code === 'model_load_failed' && error.details?.phase === 'auxiliary_restore') {
      throw new AuxiliaryModelError('restore_failed');
    }
    if (options.signal?.aborted) throw new AuxiliaryModelError('cancelled');
    // Native diagnostics can contain paths or input; expose only a bounded error category.
    const code = (error as { code?: string })?.code;
    throw new AuxiliaryModelError(code === 'engine_busy' || code === 'action_failed' ? 'busy' : 'native_failed');
  } finally {
    unsubscribers.forEach((unsubscribe) => unsubscribe());
  }
}
