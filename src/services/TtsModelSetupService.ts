import { AppState } from 'react-native';
import { useDownloadStore } from '../store/downloadStore';
import { LifecycleStatus, ModelAccessState, type ModelArtifactMetadata, type ModelMetadata } from '../types/models';
import { bindManagedCompanion, getSelectedManagedCompanions, hasMatchingDownloadReceipt, isUninstalledModelRecord } from '../utils/modelArtifacts';
import { getModelFileIdentity, mergeModelRoleEvidence } from '../utils/modelRoles';
import { isValidLocalFileName } from '../utils/safeFilePath';
import { normalizeSha256Digest } from '../utils/sha256';
import { resolveModelForResourceEdit, selectAuxiliaryModel } from './AuxiliaryModelService';
import { registry } from './LocalStorageRegistry';
import { getModelDownloadManager } from './ModelDownloadManager';
import { getSettings, subscribeSettings } from './SettingsStore';
import { assertPrivateStorageWritable, isPrivateStorageWritable } from './storage';
import {
  DEFAULT_TTS_PROFILE as recommended, DEFAULT_TTS_PROFILE_ID, RECOMMENDED_TTS_MODEL_ID, TTS_EXECUTION_PROFILES,
  getTtsSetupModelId, RUSSIAN_TTS_PROFILE_ID,
  type TtsExecutionProfile, type TtsSourceIdentity,
} from './TtsExecutionProfiles';

export { RECOMMENDED_TTS_MODEL_ID };
const SETUP_TIMEOUT_MS = 30 * 60 * 1000;
const DRAIN_TIMEOUT_MS = 30 * 1000;
export const RECOMMENDED_TTS_DOWNLOAD_MIB = Math.round((recommended.backbone.bytes + recommended.codec.bytes) / (1024 * 1024));

export type TtsModelSetupPhase = 'idle' | 'checking' | 'downloading_model' | 'downloading_codec'
  | 'selecting' | 'ready' | 'cancelling' | 'cancelled' | 'error';
export type TtsModelSetupErrorCode = 'download_failed' | 'timeout' | 'conflict' | 'selection_changed'
  | 'storage_failed' | 'cleanup_failed';
export interface TtsModelSetupState {
  readonly phase: TtsModelSetupPhase;
  readonly progress: number;
  readonly errorCode?: TtsModelSetupErrorCode;
}
export class TtsModelSetupError extends Error {
  constructor(readonly code: TtsModelSetupErrorCode | 'cancelled') { super(code); this.name = 'TtsModelSetupError'; }
}
type OwnedJob = { modelId: string; fileIdentity: string; companionArtifactId?: string; removed: boolean };
type Request = {
  profile: TtsExecutionProfile;
  remainingDownloadBytes?: number;
  binding: string; isCurrent: () => boolean; deadline: number; owned: OwnedJob[];
  cancelled?: 'cancelled' | 'selection_changed'; committing?: boolean; wake?: () => void;
};
const sourceUrl = (source: TtsSourceIdentity) =>
  `https://huggingface.co/${source.repository}/resolve/${source.revision}/${source.filename}?download=true`;
const bindingIdentity = () => JSON.stringify([getSettings().auxiliaryModels?.tts ?? null, getSettings().autoSelectTtsModel ?? true]);

/** Pinned public weights. Merely reading this metadata never queues a download. */
export function getRecommendedTtsModelMetadata(): ModelMetadata {
  return getTtsSetupModelMetadata(recommended);
}

export function getTtsSetupModelMetadata(profile: TtsExecutionProfile): ModelMetadata {
  const isDefault = profile.id === DEFAULT_TTS_PROFILE_ID;
  const names: Record<string, string> = {
    outetts: isDefault ? 'OuteTTS 1.0 (0.6B)' : 'OuteTTS 0.3 (500M)',
    chatterbox: 'Chatterbox Multilingual',
    neutts: 'NeuTTS Nano', qwen3_tts: 'Qwen3-TTS (0.6B)', bluemagpie: 'BlueMagpie Barbet (1B)',
  };
  return { id: getTtsSetupModelId(profile),
    name: names[profile.family] ?? profile.backbone.filename, author: profile.backbone.repository.split('/')[0],
    size: profile.backbone.bytes, sha256: profile.backbone.sha256, downloadUrl: sourceUrl(profile.backbone),
    resolvedFileName: profile.backbone.filename, hfRevision: profile.backbone.revision,
    lifecycleStatus: LifecycleStatus.AVAILABLE, fitsInRam: null, downloadProgress: 0, metadataTrust: 'trusted_remote',
    accessState: ModelAccessState.PUBLIC, isPrivate: false, isGated: false,
    languages: [...profile.languages], ...(profile.family === 'chatterbox' ? { license: 'mit' } : {}), ...(isDefault ? { parameterSizeLabel: '0.6B', license: 'apache-2.0' } : {}),
    roleEvidence: [{ role: 'tts', source: 'model_card', confidence: 'declared' }] };
}
function verifiedBackbone(model: ModelMetadata, profile: TtsExecutionProfile): boolean {
  return [LifecycleStatus.DOWNLOADED, LifecycleStatus.ACTIVE].includes(model.lifecycleStatus)
    && isValidLocalFileName(model.localPath) && model.size === profile.backbone.bytes
    && normalizeSha256Digest(model.sha256) === profile.backbone.sha256
    && hasMatchingDownloadReceipt(model.downloadIntegrity, profile.backbone.sha256, profile.backbone.bytes);
}
function verifiedCodec(codec: ModelArtifactMetadata | undefined, profile: TtsExecutionProfile): boolean {
  return codec?.kind === 'tts_codec' && codec.installState === 'installed' && isValidLocalFileName(codec.localPath)
    && codec.sizeBytes === profile.codec.bytes && normalizeSha256Digest(codec.sha256) === profile.codec.sha256
    && hasMatchingDownloadReceipt(codec.integrity, profile.codec.sha256, profile.codec.bytes);
}
function selectedCodec(model: ModelMetadata): ModelArtifactMetadata | undefined {
  return getSelectedManagedCompanions(model).find(artifact => artifact.kind === 'tts_codec');
}
/** Installed metadata lookup only; TtsService still verifies files and admits memory. */
export function getInstalledRecommendedTtsModel(): ModelMetadata | undefined {
  return getTtsProfileFiles(recommended).installed;
}
function getTtsProfileFiles(profile: TtsExecutionProfile) {
  const models = isPrivateStorageWritable() ? registry.getModels().filter(model => verifiedBackbone(model, profile))
    .sort((left, right) => left.id.localeCompare(right.id)) : [];
  const installed = models.find(model => verifiedCodec(selectedCodec(model), profile));
  const backbone = models[0];
  const totalBytes = profile.backbone.bytes + profile.codec.bytes;
  return { installed, backbone, totalBytes, downloadBytes: installed ? 0 : backbone ? profile.codec.bytes : totalBytes };
}

/** Only the two pinned, sample-free profiles are offered for first use. */
export function getTtsVoiceRecommendation(language: 'en' | 'ru') {
  const profile = language === 'ru'
    ? TTS_EXECUTION_PROFILES.find(entry => entry.id === RUSSIAN_TTS_PROFILE_ID) : recommended;
  if (!profile?.languages.includes(language)) return undefined;
  const { totalBytes, downloadBytes } = getTtsProfileFiles(profile);
  return {
    profileId: profile.id, language, name: getTtsSetupModelMetadata(profile).name,
    downloadBytes, sizeMiB: Math.round((downloadBytes || totalBytes) / (1024 * 1024)),
  };
}
function withTtsEvidence(model: ModelMetadata): ModelMetadata {
  return { ...model, roleEvidence: mergeModelRoleEvidence(
    [{ role: 'tts', source: 'model_card', confidence: 'declared', fileIdentity: getModelFileIdentity(model) }], model.roleEvidence) };
}

/** One explicit setup owner per screen or sheet. Existing jobs retain their owner. */
export class TtsModelSetupService {
  private state: TtsModelSetupState = { phase: 'idle', progress: 0 };
  private readonly listeners = new Set<() => void>();
  private active: Promise<void> | null = null;
  private request: Request | null = null;
  readonly getState = (): TtsModelSetupState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener); return () => this.listeners.delete(listener);
  };
  private publish(state: TtsModelSetupState): void {
    if (JSON.stringify(state) === JSON.stringify(this.state)) return;
    this.state = state; this.listeners.forEach(listener => listener());
  }
  startRecommended(isCurrent: () => boolean): Promise<void> {
    return this.startProfile(DEFAULT_TTS_PROFILE_ID, isCurrent);
  }
  startProfile(profileId: string, isCurrent: () => boolean, downloadLimitBytes?: number): Promise<void> {
    const profile = TTS_EXECUTION_PROFILES.find(entry => entry.id === profileId);
    if (!profile || (this.active && this.request?.profile.id !== profileId)) {
      return Promise.reject(new TtsModelSetupError('conflict'));
    }
    if (this.active) return this.active;
    if (this.state.errorCode === 'cleanup_failed') return Promise.reject(new TtsModelSetupError('cleanup_failed'));
    const request: Request = { profile, remainingDownloadBytes: downloadLimitBytes, binding: bindingIdentity(), isCurrent,
      deadline: Date.now() + SETUP_TIMEOUT_MS, owned: [] };
    this.request = request;
    this.publish({ phase: 'checking', progress: 0 });
    const work = Promise.resolve().then(() => this.execute(request));
    this.active = work.finally(() => { if (this.request === request) { this.request = null; this.active = null; } });
    return this.active;
  }
  async cancel(): Promise<void> {
    const request = this.request;
    if (!request || !this.active) return;
    request.cancelled ??= 'cancelled';
    this.publish({ phase: 'cancelling', progress: this.state.progress });
    request.wake?.();
    try { await this.active; }
    catch (error) { if (error instanceof TtsModelSetupError && error.code === 'cleanup_failed') throw error; }
  }
  private assertCurrent(request: Request): void {
    if (!request.cancelled && bindingIdentity() !== request.binding) request.cancelled = 'selection_changed';
    if (request.cancelled) throw new TtsModelSetupError(request.cancelled);
    if (!request.isCurrent()) throw new TtsModelSetupError('cancelled');
    if (AppState.currentState && AppState.currentState !== 'active') throw new TtsModelSetupError('cancelled');
    if (Date.now() >= request.deadline) throw new TtsModelSetupError('timeout');
    assertPrivateStorageWritable();
  }
  private matchingQueue(model: ModelMetadata, companionArtifactId?: string): ModelMetadata | undefined {
    const state = useDownloadStore.getState();
    const queued = state.queue.find(item => item.id === model.id);
    if (queued && (getModelFileIdentity(queued) !== getModelFileIdentity(model)
      || state.downloadOptionsByModelId[model.id]?.companionArtifactId !== companionArtifactId)) {
      throw new TtsModelSetupError('conflict');
    }
    return queued;
  }
  private async waitFor(request: Request, model: ModelMetadata, companionArtifactId?: string): Promise<ModelMetadata> {
    const { profile } = request;
    const totalBytes = profile.backbone.bytes + profile.codec.bytes;
    while (true) {
      this.assertCurrent(request);
      const queued = this.matchingQueue(model, companionArtifactId);
      const current = registry.getModel(model.id);
      if (current && getModelFileIdentity(current) !== getModelFileIdentity(model)) throw new TtsModelSetupError('conflict');
      const codec = current && selectedCodec(current);
      if (companionArtifactId && codec?.id !== companionArtifactId) throw new TtsModelSetupError('selection_changed');
      const ready = current && verifiedBackbone(current, profile) && (!companionArtifactId || verifiedCodec(codec, profile));
      if (ready && !queued) return current;
      if (!queued || [LifecycleStatus.FAILED, LifecycleStatus.PAUSED].includes(queued.lifecycleStatus)
        || (companionArtifactId && codec?.installState === 'failed')) throw new TtsModelSetupError('download_failed');
      const progress = companionArtifactId
        ? (profile.backbone.bytes + Math.max(0, Math.min(1, queued.artifacts?.find(item => item.id === companionArtifactId)?.downloadProgress ?? 0)) * profile.codec.bytes) / totalBytes
        : Math.max(0, Math.min(1, queued.downloadProgress)) * profile.backbone.bytes / totalBytes;
      this.publish({ phase: companionArtifactId ? 'downloading_codec' : 'downloading_model', progress });
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 250);
        request.wake = () => { clearTimeout(timer); resolve(); };
      });
      request.wake = undefined;
    }
  }
  private claim(request: Request, model: ModelMetadata, companionArtifactId?: string): boolean {
    this.assertCurrent(request);
    if (this.matchingQueue(model, companionArtifactId)) return false;
    // Check again after joining an existing job: it may have replaced the installed companion.
    if (request.remainingDownloadBytes !== undefined) {
      const bytes = companionArtifactId ? request.profile.codec.bytes : request.profile.backbone.bytes;
      if (bytes > request.remainingDownloadBytes) throw new TtsModelSetupError('selection_changed');
      request.remainingDownloadBytes -= bytes;
    }
    request.owned.push({ modelId: model.id, fileIdentity: getModelFileIdentity(model), companionArtifactId, removed: false });
    return true;
  }
  private async cleanup(request: Request): Promise<void> {
    for (const job of [...request.owned].reverse()) {
      const state = useDownloadStore.getState();
      const queued = state.queue.find(item => item.id === job.modelId);
      if (job.removed || !queued) continue;
      // A replacement belongs to its new queue owner, even when this request fails.
      if (getModelFileIdentity(queued) !== job.fileIdentity
        || state.downloadOptionsByModelId[job.modelId]?.companionArtifactId !== job.companionArtifactId) continue;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([getModelDownloadManager().cancelDownload(job.modelId, { waitForDrain: true }),
          new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new TtsModelSetupError('cleanup_failed')), DRAIN_TIMEOUT_MS); })]);
        if (useDownloadStore.getState().queue.some(item => item.id === job.modelId)) throw new TtsModelSetupError('cleanup_failed');
      } finally { if (timer) clearTimeout(timer); }
    }
  }
  private async execute(request: Request): Promise<void> {
    const { profile } = request;
    const removeSettings = subscribeSettings(() => {
      if (!request.committing && bindingIdentity() !== request.binding) {
        request.cancelled = 'selection_changed'; request.wake?.();
      }
    });
    const removeQueue = useDownloadStore.subscribe(state => {
      request.owned.forEach(job => { if (!state.queue.some(item => item.id === job.modelId)) job.removed = true; });
    });
    const appState = AppState.addEventListener('change', next => {
      if (next !== 'active') void this.cancel().catch(() => undefined);
    });
    try {
      this.assertCurrent(request);
      const { installed, backbone, downloadBytes } = getTtsProfileFiles(profile);
      // A tap on Use must never turn into a download if a file vanished while audio drained.
      if (request.remainingDownloadBytes !== undefined && (!Number.isSafeInteger(request.remainingDownloadBytes)
        || downloadBytes > request.remainingDownloadBytes)) {
        throw new TtsModelSetupError('selection_changed');
      }
      const manager = getModelDownloadManager(); // Start the ordinary queue consumer before adding a backbone.
      let model = installed ?? backbone;
      if (!model) {
        const desired = getTtsSetupModelMetadata(profile);
        const persisted = registry.getModel(desired.id);
        const different = persisted && getModelFileIdentity(persisted) !== getModelFileIdentity(desired);
        if (persisted && ((different && !isUninstalledModelRecord(persisted))
          || ([LifecycleStatus.DOWNLOADED, LifecycleStatus.ACTIVE].includes(persisted.lifecycleStatus) && !verifiedBackbone(persisted, profile)))) {
          throw new TtsModelSetupError('conflict');
        }
        if (different && useDownloadStore.getState().queue.some(item => item.id === desired.id)) {
          throw new TtsModelSetupError('conflict');
        }
        model = different ? resolveModelForResourceEdit(desired) : persisted ?? desired;
        if (this.claim(request, model)) {
          if (!persisted || different) registry.updateModel(model);
          this.assertCurrent(request);
          useDownloadStore.getState().addToQueue(model);
        }
        model = await this.waitFor(request, model);
      }
      this.assertCurrent(request);
      const queuedBase = useDownloadStore.getState().queue.find(item => item.id === model!.id);
      if (queuedBase && !useDownloadStore.getState().downloadOptionsByModelId[model.id]?.companionArtifactId) {
        model = await this.waitFor(request, model); // Wait for an existing backbone job to release its queue slot.
      }
      this.assertCurrent(request);
      // Exact installed bytes remain compatible even if their resolve URL omits ?download=true.
      const bound = verifiedCodec(selectedCodec(model), profile) ? withTtsEvidence(model)
        : bindManagedCompanion(withTtsEvidence(model), { kind: 'tts_codec', downloadUrl: sourceUrl(profile.codec),
          sizeBytes: profile.codec.bytes, sha256: profile.codec.sha256 });
      const codec = selectedCodec(bound)!;
      const previousCodec = model.artifacts?.find(item => item.id === codec.id);
      if (previousCodec?.installState === 'installed' && !verifiedCodec(previousCodec, profile)) throw new TtsModelSetupError('conflict');
      const existingCodecJob = this.matchingQueue(bound, codec.id);
      this.assertCurrent(request);
      if (!existingCodecJob && !verifiedCodec(codec, profile)) {
        // Preserve existing queue metadata while observing a job this sheet did not create.
        registry.updateModel(bound);
        if (this.claim(request, bound, codec.id)) {
          manager.prepareCompanion(bound, codec.id);
        }
      }
      const ready = await this.waitFor(request, bound, codec.id);
      this.publish({ phase: 'selecting', progress: 1 });
      this.assertCurrent(request);
      request.committing = true; // The synchronous commit's own settings notification is expected.
      selectAuxiliaryModel('tts', withTtsEvidence(ready));
      this.publish({ phase: 'ready', progress: 1 });
    } catch (error) {
      try { await this.cleanup(request); }
      catch { this.publish({ phase: 'error', progress: this.state.progress, errorCode: 'cleanup_failed' }); throw new TtsModelSetupError('cleanup_failed'); }
      const code = error instanceof TtsModelSetupError ? error.code : 'storage_failed';
      this.publish(code === 'cancelled' ? { phase: 'cancelled', progress: this.state.progress }
        : { phase: 'error', progress: this.state.progress, errorCode: code });
      throw new TtsModelSetupError(code);
    } finally { request.wake?.(); removeSettings(); removeQueue(); appState.remove(); }
  }
}
