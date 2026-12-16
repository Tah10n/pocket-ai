import { VERIFIED_RETRIEVAL_PROFILES } from '../services/DocumentRetrievalProfiles';
import { isSupportedGgufFileName } from '../services/ModelCatalogFileSelector';
import { RETIRED_TTS_SHA256, TTS_EXECUTION_PROFILES } from '../services/TtsExecutionProfiles';
import type { ModelMetadata } from '../types/models';
import type { ModelRole } from '../types/modelRoles';
import { resolveActiveModelVariant } from './activeModelVariant';
import { isKnownAudioInputProfileSignal } from './modelInputCapabilities';
import {
  getModelRoleEvidence, getResourceArchitectureHint, getResourceNameHint, hasTranscriptionName,
  isChatModelEligibleWithEvidence, isDecisionOnlyModel, isTranscriptionArchitecture,
} from './modelRoles';
import { normalizeSha256Digest } from './sha256';
import { hasNonStandaloneGgufSelection } from './ggufSelection';

type AuxiliaryRole = Exclude<ModelRole, 'chat'>;

// A pinned resource can predate role metadata, or have a generic text-generation tag.
const resourceDigests = new Map<string, AuxiliaryRole>();
const resourceRepositories = new Map<string, AuxiliaryRole>();
for (const profile of VERIFIED_RETRIEVAL_PROFILES) {
  resourceDigests.set(profile.modelSha256, profile.role);
  resourceRepositories.set(profile.modelRepository.toLowerCase(), profile.role);
}
for (const digest of RETIRED_TTS_SHA256) resourceDigests.set(digest, 'tts');
for (const profile of TTS_EXECUTION_PROFILES) {
  resourceDigests.set(profile.backbone.sha256, 'tts');
  resourceDigests.set(profile.codec.sha256, 'tts');
  resourceRepositories.set(profile.backbone.repository.toLowerCase(), 'tts');
  resourceRepositories.set(profile.codec.repository.toLowerCase(), 'tts');
}

export function getPinnedResourceRole(sha256?: string): AuxiliaryRole | undefined {
  const digest = normalizeSha256Digest(sha256);
  return digest ? resourceDigests.get(digest) : undefined;
}

// Transcription models can have a chat template for audio prompts. A generic
// conversational tag does not make them text chat or speech synthesis models.
function isTranscriptionOnly(model: ModelMetadata, file: string | undefined, fileDeclaresChat: boolean): boolean {
  if (isTranscriptionArchitecture(model.gguf?.['general.architecture'])
    || model.gguf?.['general.task'] === 'automatic-speech-recognition') return true;
  if (fileDeclaresChat) return false;
  if (isTranscriptionArchitecture(model.gguf?.['general.architecture'] ?? model.gguf?.architecture ?? model.modelType)
    || hasTranscriptionName(file) || hasTranscriptionName(model.id)) return true;
  const signals = model.inputCapabilities?.evidence ?? [];
  const task = model.pipelineTag ?? signals.find(entry => entry.source === 'pipeline_tag')?.value;
  if (task !== 'automatic-speech-recognition') return false;
  // A supported multimodal family with a matching model file and projector
  // may advertise recognition as its main task while also supporting chat.
  return !signals.some(entry => entry.source === 'repository_tree' && entry.confidence === 'high'
    && isKnownAudioInputProfileSignal(entry.value));
}

export function getModelDiscovery(model: ModelMetadata) {
  if (hasNonStandaloneGgufSelection(model) || isDecisionOnlyModel(model)) return { chat: false, roles: new Set<AuxiliaryRole>() };
  const variant = resolveActiveModelVariant(model);
  const pinned = getPinnedResourceRole(variant?.sha256 ?? model.sha256);
  const evidence = getModelRoleEvidence(model);
  const roles = new Set<AuxiliaryRole>();
  for (const entry of evidence) {
    if (entry.role !== 'chat') roles.add(entry.role);
  }
  const file = variant?.fileName ?? model.resolvedFileName;
  const fileHint = getResourceNameHint(file ?? '');
  const repoHint = resourceRepositories.get(model.id?.toLowerCase())
    ?? getResourceNameHint(model.id?.split('/').pop() ?? '')
    ?? getResourceNameHint(model.name ?? '');
  const declaredChat = evidence.some(entry => entry.role === 'chat' && entry.confidence === 'declared');
  const declaredMixed = declaredChat && evidence.some(entry => entry.role !== 'chat' && entry.confidence === 'declared');
  const fileDeclaresChat = declaredChat && (variant?.roleEvidence !== undefined
    || evidence.some(entry => entry.role === 'chat' && entry.confidence === 'declared' && entry.fileIdentity));
  const dedicated = getResourceArchitectureHint(model.gguf?.['general.architecture'] ?? model.gguf?.architecture)
    ?? (fileDeclaresChat ? undefined : evidence.find(entry => entry.source === 'architecture'
      && getResourceArchitectureHint(entry.value) === entry.role)?.role);
  const hint = pinned ?? fileHint ?? (fileDeclaresChat ? undefined : repoHint);
  if (hint) roles.add(hint);
  if (dedicated === 'embedding' && roles.has('reranker')
    && !evidence.some(entry => entry.role === 'embedding' && entry.confidence === 'declared')) {
    roles.delete('embedding');
  }
  const eligible = variant?.artifactRole !== 'projector_companion'
    && (!file || isSupportedGgufFileName(file))
    && !isTranscriptionOnly(model, file, fileDeclaresChat)
    && isChatModelEligibleWithEvidence(model, evidence);
  // Keep older chat files with incomplete metadata. A specialized hint alone
  // removes a file from discovery without invalidating existing conversations.
  const chat = eligible && !pinned && !dedicated && (roles.size === 0 || declaredMixed || (declaredChat && !hint));
  return { chat, roles };
}

export function isChatCatalogModel(model: ModelMetadata): boolean {
  return getModelDiscovery(model).chat;
}
