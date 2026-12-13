import { LifecycleStatus, type ModelMetadata } from '../types/models';
import { getSelectedManagedCompanions, hasMatchingDownloadReceipt, isUninstalledModelRecord } from '../utils/modelArtifacts';
import { getModelDiscovery } from '../utils/modelDiscovery';
import { getModelFileIdentity } from '../utils/modelRoles';
import { isValidLocalFileName } from '../utils/safeFilePath';
import { normalizeSha256Digest } from '../utils/sha256';
import { getRetrievalModelMetadata, VERIFIED_RETRIEVAL_PROFILES } from './DocumentRetrievalProfiles';
import type { AuxiliaryModelRole } from './SettingsStore';
import { DEFAULT_TTS_PROFILE_ID, TTS_EXECUTION_PROFILES, type TtsExecutionProfile } from './TtsExecutionProfiles';
import { getTtsSetupModelMetadata } from './TtsModelSetupService';

export type ModelFeature = 'search' | 'speech';
export type FeatureModelOption = {
  role: AuxiliaryModelRole;
  source: ModelMetadata;
  voice?: TtsExecutionProfile;
  installed?: ModelMetadata;
  queued?: ModelMetadata;
  conflict?: ModelMetadata;
  selected: boolean;
  complete: boolean;
  needsCheck: boolean;
};
export type FeatureSelection = { id: string; model?: ModelMetadata };
export type FeatureSelections = Partial<Record<AuxiliaryModelRole, FeatureSelection>>;
export const rolesByFeature: Record<ModelFeature, AuxiliaryModelRole[]> = {
  search: ['embedding', 'reranker'], speech: ['tts'],
};

function matchesSource(model: ModelMetadata, source: ModelMetadata) {
  return model.size === source.size && normalizeSha256Digest(model.sha256) === source.sha256;
}

function hasLocalFile(model: ModelMetadata) {
  return (model.lifecycleStatus === LifecycleStatus.DOWNLOADED || model.lifecycleStatus === LifecycleStatus.ACTIVE)
    && isValidLocalFileName(model.localPath);
}

function matchingCodec(model: ModelMetadata, voice: TtsExecutionProfile) {
  const codec = getSelectedManagedCompanions(model).find(artifact => artifact.kind === 'tts_codec');
  return codec?.installState === 'installed' && isValidLocalFileName(codec.localPath)
    && codec.sizeBytes === voice.codec.bytes && normalizeSha256Digest(codec.sha256) === voice.codec.sha256
    ? codec : undefined;
}

/** Metadata for display only. Runtime checks still own validation of bytes and memory. */
export function getFeatureModelInventory(
  feature: ModelFeature,
  models: readonly ModelMetadata[],
  queue: readonly ModelMetadata[],
  selections: FeatureSelections,
) {
  const represented = new Set<string>();
  const options: FeatureModelOption[] = [];
  const makeOption = (role: AuxiliaryModelRole, source: ModelMetadata, voice?: TtsExecutionProfile) => {
    const selection = selections[role]?.model;
    const matches = models.filter(model => matchesSource(model, source) && hasLocalFile(model));
    const installed = matches.find(item => item.id === selection?.id)
      ?? matches.find(item => (!voice || matchingCodec(item, voice))
        && hasMatchingDownloadReceipt(item.downloadIntegrity, source.sha256, source.size)) ?? matches[0];
    const queued = queue.find(item => item.id === (installed?.id ?? source.id) && matchesSource(item, source))
      ?? (!installed ? queue.find(item => matchesSource(item, source)) : undefined);
    const occupied = queue.find(item => item.id === (installed?.id ?? source.id) && item.id !== queued?.id)
      ?? (!installed ? models.find(item => item.id === source.id && !isUninstalledModelRecord(item)
        && (item.localPath || getModelFileIdentity(item) !== getModelFileIdentity(source))) : undefined);
    const selected = Boolean(installed && selection && installed.id === selection.id
      && getModelFileIdentity(installed) === getModelFileIdentity(selection));
    const codec = installed && voice && matchingCodec(installed, voice);
    const complete = Boolean(installed && (!voice || codec));
    const needsCheck = Boolean(installed && (!hasMatchingDownloadReceipt(installed.downloadIntegrity, source.sha256, source.size)
      || (codec && voice && !hasMatchingDownloadReceipt(codec.integrity, voice.codec.sha256, voice.codec.bytes))));
    if (installed) represented.add(installed.id);
    if (queued) represented.add(queued.id);
    if (occupied) represented.add(occupied.id);
    options.push({ role, source, voice, installed, queued, conflict: occupied, selected, complete, needsCheck });
  };

  if (feature === 'search') {
    for (const profile of VERIFIED_RETRIEVAL_PROFILES) makeOption(profile.role, getRetrievalModelMetadata(profile));
  } else {
    for (const profile of TTS_EXECUTION_PROFILES) makeOption('tts', getTtsSetupModelMetadata(profile), profile);
    // The selected voice must remain visible when the alternatives are collapsed.
    const priority = (item: FeatureModelOption) => item.selected ? 0
      : item.voice?.id === DEFAULT_TTS_PROFILE_ID ? 1 : item.installed || item.queued ? 2 : 3;
    options.sort((a, b) => priority(a) - priority(b));
  }

  const roles = rolesByFeature[feature];
  const unresolved = roles.filter(role => selections[role] && !options.some(item => item.role === role && item.selected));
  const other = [...new Map([...models, ...queue].map(model => [model.id, model])).values()].filter(model => {
    if (represented.has(model.id) || unresolved.some(role => selections[role]?.id === model.id)) return false;
    if (!model.localPath && !queue.some(entry => entry.id === model.id)
      && !model.artifacts?.some(entry => entry.localPath)) return false;
    const discovery = getModelDiscovery(model);
    return roles.some(role => discovery.roles.has(role));
  });
  return { options, unresolved, other };
}
