import type {
  ModelCapabilitySnapshot,
  ModelGgufMetadata,
  ModelMetadata,
  ModelMetadataTrust,
} from '../types/models';
import type { ModelChatModality } from '../types/multimodal';
import { getActiveModelVariantKeys, resolveActiveModelVariant } from './activeModelVariant';
import {
  hasConsistentRemoteProjectorIdentity,
  hasHuggingFaceHostname,
  remoteProjectorIdentitiesEqual,
  remoteProjectorIdentityKey,
  resolveHuggingFaceResolveIdentity,
  resolveRemoteProjectorIdentity,
} from './huggingFaceUrls';
import { UNKNOWN_MODEL_GPU_LAYERS_CEILING } from './modelLimits';
import { inputCapabilityEvidenceSupportsModality } from './modelInputCapabilities';
import { resolveModelReasoningCapability } from './modelReasoningCapabilities';
import {
  buildLegacyProjectorArtifactId,
  buildProjectorArtifactId,
  normalizeProjectorArtifactPath,
} from './modelProjectors';
import { mergeProjectorCandidatesWithRuntimeStateAndIdMap } from './projectorRuntimeState';
import {
  canonicalizeProjectorCandidateAliases,
  getProjectorExactScopeKey,
  type CanonicalProjectorCandidatesResult,
} from './projectorIdentity';
import { getValidatedMultimodalReadinessForResolvedScope } from './multimodalReadinessCore';
import { normalizeSha256Digest } from './sha256';

export const MODEL_CAPABILITY_HEURISTIC_VERSION = 1;

// Capability badges answer what input a model supports. Projector installation
// and runtime readiness are separate statuses and must not change this tone.
export type ModelNativeCapabilityBadgeTone = 'info';

export interface ModelNativeCapabilityBadgePresentation {
  labelKey: string;
  tone: ModelNativeCapabilityBadgeTone;
  iconName: 'visibility' | 'graphic-eq';
}

export type ModelVisionCapabilityBadgeTone = ModelNativeCapabilityBadgeTone;
export type ModelVisionCapabilityBadgePresentation = ModelNativeCapabilityBadgePresentation;
export type ModelAudioCapabilityBadgePresentation = ModelNativeCapabilityBadgePresentation;

export type ModelNativeMultimodalSupport = {
  vision: boolean;
  audio: boolean;
};

export type ModelNativeCapabilityInput = Partial<Pick<
  ModelMetadata,
  | 'artifactRole'
  | 'activeVariantId'
  | 'artifacts'
  | 'chatModalities'
  | 'id'
  | 'inputCapabilities'
  | 'projectorCandidates'
  | 'resolvedFileName'
  | 'selectedProjectorId'
  | 'multimodalReadiness'
  | 'variants'
>>;

type ModelVisionCapabilityInput = ModelNativeCapabilityInput;

type ModelCapabilityInput = Pick<
  ModelMetadata,
  | 'capabilitySnapshot'
  | 'gguf'
  | 'hasVerifiedContextWindow'
  | 'lastModifiedAt'
  | 'maxContextTokens'
  | 'metadataTrust'
  | 'sha256'
  | 'size'
>;

function normalizeArchitecturePrefix(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function toPositiveIntegerOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  return Math.round(value);
}

function toNonNegativeIntegerOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }

  return Math.round(value);
}

function normalizeMetadataTrust(value: unknown): ModelMetadataTrust {
  return value === 'verified_local'
    || value === 'trusted_remote'
    || value === 'inferred'
    || value === 'unknown'
    ? value
    : 'unknown';
}

function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function extractCapabilityDigestEntries(
  ggufMetadata?: ModelGgufMetadata | Record<string, unknown>,
): Record<string, string | number> {
  if (!ggufMetadata) {
    return {};
  }

  const directArchitecture = normalizeArchitecturePrefix(ggufMetadata.architecture);
  const generalArchitecture = normalizeArchitecturePrefix(ggufMetadata['general.architecture']);
  const architecture = directArchitecture ?? generalArchitecture;
  const prefixes = architecture
    ? Array.from(new Set([architecture, architecture.replace(/\d+$/u, '')].filter((value) => value.length > 0)))
    : [];
  const relevantKeys = [
    'general.architecture',
    'architecture',
    'general.type',
    'context_length',
    'sliding_window',
    'nLayers',
    'n_layers',
    'n_layer',
    'block_count',
    ...prefixes.map((prefix) => `${prefix}.block_count`),
  ];

  return relevantKeys.reduce<Record<string, string | number>>((acc, key) => {
    const raw = ggufMetadata[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      acc[key] = raw;
    } else {
      const normalized = normalizeOptionalString(raw);
      if (normalized !== null) {
        acc[key] = normalized;
      }
    }
    return acc;
  }, {});
}

export function resolveModelLayerCountFromGgufMetadata(
  ggufMetadata?: ModelGgufMetadata | Record<string, unknown>,
): number | null {
  if (!ggufMetadata) {
    return null;
  }

  const directArchitecture = normalizeArchitecturePrefix(ggufMetadata.architecture);
  const generalArchitecture = normalizeArchitecturePrefix(ggufMetadata['general.architecture']);
  const architecture = directArchitecture ?? generalArchitecture;
  const prefixes = architecture
    ? Array.from(new Set([architecture, architecture.replace(/\d+$/u, '')].filter((value) => value.length > 0)))
    : [];
  const candidates = [
    'nLayers',
    'n_layers',
    'n_layer',
    'block_count',
    ...prefixes.map((prefix) => `${prefix}.block_count`),
  ];

  for (const key of candidates) {
    const raw = ggufMetadata[key];
    const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isFinite(numeric) || numeric <= 0) {
      continue;
    }

    const rounded = Math.round(numeric);
    if (rounded > 0) {
      return rounded;
    }
  }

  return null;
}

function resolveSizeBytes(input: ModelCapabilityInput): number | null {
  return toPositiveIntegerOrNull(input.size);
}

function resolveVerifiedFileSizeBytes(input: ModelCapabilityInput): number | null {
  if (input.metadataTrust !== 'verified_local') {
    return null;
  }

  return toPositiveIntegerOrNull(input.gguf?.totalBytes) ?? resolveSizeBytes(input);
}

function resolveVerifiedMaxContextTokens(input: ModelCapabilityInput): number | null {
  if (input.hasVerifiedContextWindow !== true) {
    return null;
  }

  return toPositiveIntegerOrNull(input.maxContextTokens);
}

function buildGgufCapabilityDigest(
  ggufMetadata?: ModelGgufMetadata | Record<string, unknown>,
): string | null {
  const entries = Object.entries(extractCapabilityDigestEntries(ggufMetadata))
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey));
  if (entries.length === 0) {
    return null;
  }

  return JSON.stringify(entries);
}

export function buildModelCapabilitySnapshot(
  input: Omit<ModelCapabilityInput, 'capabilitySnapshot'>,
): ModelCapabilitySnapshot {
  const modelLayerCount = resolveModelLayerCountFromGgufMetadata(input.gguf);
  const gpuLayersCeiling = modelLayerCount ?? UNKNOWN_MODEL_GPU_LAYERS_CEILING;
  const metadataTrust = normalizeMetadataTrust(input.metadataTrust);
  const sizeBytes = resolveSizeBytes(input);
  const verifiedFileSizeBytes = resolveVerifiedFileSizeBytes(input);
  const verifiedMaxContextTokens = resolveVerifiedMaxContextTokens(input);
  const ggufCapabilityDigest = buildGgufCapabilityDigest(input.gguf);
  const sha256 = normalizeSha256Digest(input.sha256);
  const lastModifiedAt = toPositiveIntegerOrNull(input.lastModifiedAt);

  return {
    heuristicVersion: MODEL_CAPABILITY_HEURISTIC_VERSION,
    modelLayerCount,
    gpuLayersCeiling,
    metadataTrust,
    ...(sizeBytes !== null ? { sizeBytes } : {}),
    ...(verifiedFileSizeBytes !== null ? { verifiedFileSizeBytes } : {}),
    ...(verifiedMaxContextTokens !== null ? { verifiedMaxContextTokens } : {}),
    ...(ggufCapabilityDigest !== null ? { ggufCapabilityDigest } : {}),
    ...(sha256 !== undefined ? { sha256 } : {}),
    ...(lastModifiedAt !== null ? { lastModifiedAt } : {}),
  };
}

function normalizeCapabilitySnapshot(
  snapshot: unknown,
): ModelCapabilitySnapshot | null {
  if (!snapshot || typeof snapshot !== 'object') {
    return null;
  }

  const candidate = snapshot as Partial<ModelCapabilitySnapshot>;
  const heuristicVersion = toPositiveIntegerOrNull(candidate.heuristicVersion);
  const gpuLayersCeiling = toNonNegativeIntegerOrNull(candidate.gpuLayersCeiling);
  const modelLayerCount = candidate.modelLayerCount === null
    ? null
    : toPositiveIntegerOrNull(candidate.modelLayerCount);
  const sizeBytes = toPositiveIntegerOrNull(candidate.sizeBytes);
  const verifiedFileSizeBytes = toPositiveIntegerOrNull(candidate.verifiedFileSizeBytes);
  const verifiedMaxContextTokens = toPositiveIntegerOrNull(candidate.verifiedMaxContextTokens);
  const ggufCapabilityDigest = normalizeOptionalString(candidate.ggufCapabilityDigest);
  const sha256 = normalizeSha256Digest(candidate.sha256);
  const lastModifiedAt = toPositiveIntegerOrNull(candidate.lastModifiedAt);

  if (heuristicVersion === null || gpuLayersCeiling === null) {
    return null;
  }

  return {
    heuristicVersion,
    modelLayerCount,
    gpuLayersCeiling,
    metadataTrust: normalizeMetadataTrust(candidate.metadataTrust),
    ...(sizeBytes !== null ? { sizeBytes } : {}),
    ...(verifiedFileSizeBytes !== null ? { verifiedFileSizeBytes } : {}),
    ...(verifiedMaxContextTokens !== null ? { verifiedMaxContextTokens } : {}),
    ...(ggufCapabilityDigest !== null ? { ggufCapabilityDigest } : {}),
    ...(sha256 !== undefined ? { sha256 } : {}),
    ...(lastModifiedAt !== null ? { lastModifiedAt } : {}),
  };
}

function areOptionalValuesEqual<T extends string | number | null | undefined>(
  left: T,
  right: T,
): boolean {
  return left === right;
}

export function isModelCapabilitySnapshotCurrent(
  input: Omit<ModelCapabilityInput, 'capabilitySnapshot'>,
  snapshot: ModelCapabilitySnapshot,
): boolean {
  const derivedSnapshot = buildModelCapabilitySnapshot(input);

  return (
    snapshot.heuristicVersion === derivedSnapshot.heuristicVersion
    && snapshot.modelLayerCount === derivedSnapshot.modelLayerCount
    && snapshot.gpuLayersCeiling === derivedSnapshot.gpuLayersCeiling
    && snapshot.metadataTrust === derivedSnapshot.metadataTrust
    && areOptionalValuesEqual(snapshot.sizeBytes, derivedSnapshot.sizeBytes)
    && areOptionalValuesEqual(snapshot.verifiedFileSizeBytes, derivedSnapshot.verifiedFileSizeBytes)
    && areOptionalValuesEqual(snapshot.verifiedMaxContextTokens, derivedSnapshot.verifiedMaxContextTokens)
    && areOptionalValuesEqual(snapshot.ggufCapabilityDigest, derivedSnapshot.ggufCapabilityDigest)
    && areOptionalValuesEqual(snapshot.sha256, derivedSnapshot.sha256)
    && areOptionalValuesEqual(snapshot.lastModifiedAt, derivedSnapshot.lastModifiedAt)
  );
}

export function normalizePersistedModelCapabilitySnapshot(
  input: Omit<ModelCapabilityInput, 'capabilitySnapshot'>,
  snapshot: unknown,
): ModelCapabilitySnapshot | undefined {
  const normalizedSnapshot = normalizeCapabilitySnapshot(snapshot);
  if (!normalizedSnapshot) {
    return undefined;
  }

  return isModelCapabilitySnapshotCurrent(input, normalizedSnapshot)
    ? normalizedSnapshot
    : undefined;
}

export function resolveModelCapabilitySnapshot(
  input: ModelCapabilityInput,
): { snapshot: ModelCapabilitySnapshot; isCurrentPersisted: boolean } {
  const normalizedInput = {
    gguf: input.gguf,
    hasVerifiedContextWindow: input.hasVerifiedContextWindow,
    lastModifiedAt: input.lastModifiedAt,
    maxContextTokens: input.maxContextTokens,
    metadataTrust: input.metadataTrust,
    sha256: input.sha256,
    size: input.size,
  };
  const persistedSnapshot = normalizePersistedModelCapabilitySnapshot(
    normalizedInput,
    input.capabilitySnapshot,
  );

  if (persistedSnapshot) {
    return {
      snapshot: persistedSnapshot,
      isCurrentPersisted: true,
    };
  }

  return {
    snapshot: buildModelCapabilitySnapshot(normalizedInput),
    isCurrentPersisted: false,
  };
}

function hasPersistedVisionReadinessEvidence(
  readiness: ModelVisionCapabilityInput['multimodalReadiness'],
  options: { allowLegacyEvidence: boolean },
): boolean {
  if (!readiness) {
    return false;
  }

  if (readiness.support.includes('vision') || readiness.requestedSupport?.includes('vision') === true) {
    return true;
  }

  if (!options.allowLegacyEvidence || readiness.requestedSupport !== undefined) {
    return false;
  }

  return typeof readiness.projectorId === 'string' || readiness.status !== 'text_only';
}

function hasImageSpecificCapabilityEvidence(
  inputCapabilities: ModelNativeCapabilityInput['inputCapabilities'],
): boolean {
  return inputCapabilities?.evidence.some((entry) => (
    inputCapabilityEvidenceSupportsModality(entry, 'image')
  )) === true;
}

function hasDeclaredImageInputSupport(
  model: ModelNativeCapabilityInput,
  options: { allowProjectorOnlyEvidence: boolean },
): boolean {
  if (model.inputCapabilities?.declared.image !== 'supported') {
    return false;
  }

  return options.allowProjectorOnlyEvidence || hasImageSpecificCapabilityEvidence(model.inputCapabilities);
}

function hasAudioOnlyDeclaredCapabilityEvidence(model: ModelNativeCapabilityInput): boolean {
  return model.inputCapabilities?.declared.audio === 'supported'
    && model.inputCapabilities.declared.image !== 'supported'
    && !hasImageSpecificCapabilityEvidence(model.inputCapabilities);
}

function hasCompatibleArtifactInputEvidence(
  model: ModelNativeCapabilityInput,
  input: 'image' | 'audio',
): boolean {
  const artifacts = model.artifacts?.filter((artifact) => (
    artifact.kind === 'multimodal_projector' && artifact.requiredFor.includes(input)
  )) ?? [];
  if (artifacts.length === 0) {
    return false;
  }

  const candidates = model.projectorCandidates ?? [];
  return candidates.length === 0 || artifacts.some((artifact) => (
    candidates.some((candidate) => projectorArtifactMatchesCandidate(artifact, candidate))
  ));
}

function hasPersistedAudioReadinessEvidence(
  readiness: ModelNativeCapabilityInput['multimodalReadiness'],
): boolean {
  return readiness?.support.includes('audio') === true
    || readiness?.requestedSupport?.includes('audio') === true;
}

function hasAudioOnlyReadyProbeEvidence(
  readiness: ModelNativeCapabilityInput['multimodalReadiness'],
): boolean {
  const requestedSupport = readiness?.requestedSupport;
  return readiness?.status === 'ready'
    && readiness.support.includes('audio')
    && !readiness.support.includes('vision')
    && requestedSupport?.includes('audio') === true
    && !requestedSupport.includes('vision');
}

function hasProjectorPathEvidence(model: ModelNativeCapabilityInput): boolean {
  return Boolean(model.projectorCandidates?.length)
    || (typeof model.selectedProjectorId === 'string' && model.selectedProjectorId.trim().length > 0);
}

export function resolveModelNativeMultimodalSupport(model: ModelNativeCapabilityInput): ModelNativeMultimodalSupport {
  if (model.artifactRole === 'projector_companion') {
    return { vision: false, audio: false };
  }

  const chatSupportsVision = model.chatModalities?.includes('vision') === true;
  const chatSupportsAudio = model.chatModalities?.includes('audio') === true;
  const hasExplicitChatModalities = Array.isArray(model.chatModalities);
  const hasExplicitNativeChatModalities = chatSupportsVision || chatSupportsAudio;
  const canUseNativeCapabilityEvidence = !hasExplicitChatModalities || hasExplicitNativeChatModalities;
  const canUseAudioReadinessEvidence = !hasExplicitChatModalities || chatSupportsAudio;
  const canUseLegacyVisionEvidence = (!hasExplicitChatModalities || chatSupportsVision)
    && !hasAudioOnlyDeclaredCapabilityEvidence(model)
    && !hasAudioOnlyReadyProbeEvidence(model.multimodalReadiness);
  const hasExplicitNativeModalityExcludingVision = hasExplicitNativeChatModalities && !chatSupportsVision;
  const hasImageArtifactEvidence = hasCompatibleArtifactInputEvidence(model, 'image');
  const hasAudioArtifactEvidence = hasCompatibleArtifactInputEvidence(model, 'audio');
  const hasAudioReadinessEvidence = canUseAudioReadinessEvidence
    && hasPersistedAudioReadinessEvidence(model.multimodalReadiness);
  const hasAudioCatalogDeclaration = chatSupportsAudio || model.inputCapabilities?.declared.audio === 'supported';
  const vision = chatSupportsVision
    || (canUseNativeCapabilityEvidence && hasDeclaredImageInputSupport(model, {
      allowProjectorOnlyEvidence: !hasExplicitNativeModalityExcludingVision,
    }))
    || (canUseNativeCapabilityEvidence && hasImageArtifactEvidence)
    || (canUseLegacyVisionEvidence && (
      Boolean(model.projectorCandidates?.length)
      || (typeof model.selectedProjectorId === 'string' && model.selectedProjectorId.trim().length > 0)
      || hasPersistedVisionReadinessEvidence(model.multimodalReadiness, {
        allowLegacyEvidence: canUseLegacyVisionEvidence,
      })
    ));
  const audio = chatSupportsAudio
    || (canUseNativeCapabilityEvidence && (
      hasAudioArtifactEvidence
      || hasAudioReadinessEvidence
      || (hasAudioCatalogDeclaration && hasProjectorPathEvidence(model))
    ));

  return { vision, audio };
}

export function modelExplicitlySupportsActiveVariantModality(
  model: ModelNativeCapabilityInput,
  modality: Exclude<ModelChatModality, 'text'>,
): boolean {
  const activeVariant = resolveActiveModelVariant(model);
  if (Array.isArray(activeVariant?.chatModalities)) {
    return activeVariant.chatModalities.includes(modality);
  }

  return model.chatModalities?.includes(modality) === true;
}

export function getEffectiveActiveVariantKeys(model: ModelNativeCapabilityInput): ReadonlySet<string> {
  return getActiveModelVariantKeys(model);
}

function normalizeComparableProjectorSize(size: number | null | undefined): number | undefined {
  return typeof size === 'number' && Number.isFinite(size) && size > 0
    ? Math.round(size)
    : undefined;
}

function normalizeComparableProjectorDownloadUrl(downloadUrl: string | undefined): string | undefined {
  const normalized = normalizeOptionalString(downloadUrl);
  if (normalized === null) {
    return undefined;
  }

  try {
    const parsed = new URL(normalized);
    parsed.hash = '';
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString();
  } catch {
    return normalized;
  }
}

function projectorComparableValuesConflict<T>(
  artifactValue: T | undefined,
  candidateValue: T | undefined,
): boolean {
  return artifactValue !== undefined
    && candidateValue !== undefined
    && artifactValue !== candidateValue;
}

export function projectorArtifactMatchesCandidate(
  artifact: NonNullable<ModelMetadata['artifacts']>[number],
  candidate: NonNullable<ModelMetadata['projectorCandidates']>[number],
): boolean {
  const candidateIdentity = {
    repoId: candidate.repoId,
    hfRevision: candidate.hfRevision,
    fileName: candidate.fileName,
    ownerVariantId: candidate.ownerVariantId,
  };
  const currentCandidateId = buildProjectorArtifactId(candidateIdentity);
  const legacyCandidateId = buildLegacyProjectorArtifactId(candidateIdentity);
  const candidateIdDeclaresLegacyAlias = candidate.id === legacyCandidateId
    && candidate.id !== currentCandidateId;
  const hasExactCandidateId = artifact.id === currentCandidateId || (
    artifact.id === candidate.id && !candidateIdDeclaresLegacyAlias
  );
  const hasLegacyAliasId = artifact.id !== currentCandidateId
    && artifact.id === legacyCandidateId;
  const candidateArtifactPath = normalizeProjectorArtifactPath(candidate.fileName);
  const artifactPath = normalizeProjectorArtifactPath(artifact.remoteFileName);
  const hasExactArtifactPath = candidateArtifactPath !== null
    && artifactPath === candidateArtifactPath;
  const candidateRemoteIdentity = resolveRemoteProjectorIdentity({
    repoId: candidate.repoId,
    revision: candidate.hfRevision,
    filePath: candidate.fileName,
    downloadUrl: candidate.downloadUrl,
  });
  const artifactRemoteIdentity = resolveHuggingFaceResolveIdentity(artifact.downloadUrl);
  const hasHuggingFaceUrl = hasHuggingFaceHostname(candidate.downloadUrl)
    || hasHuggingFaceHostname(artifact.downloadUrl);
  const candidateHasConsistentRemoteIdentity = hasConsistentRemoteProjectorIdentity({
    repoId: candidate.repoId,
    revision: candidate.hfRevision,
    filePath: candidate.fileName,
    downloadUrl: candidate.downloadUrl,
  });
  const artifactHasConsistentRemoteIdentity = hasConsistentRemoteProjectorIdentity({
    repoId: candidate.repoId,
    revision: artifact.hfRevision,
    filePath: artifact.remoteFileName,
    downloadUrl: artifact.downloadUrl,
  });
  const hasCompatibleRemoteIdentity = candidateRemoteIdentity && artifactRemoteIdentity
    ? remoteProjectorIdentitiesEqual(candidateRemoteIdentity, artifactRemoteIdentity)
    : !hasHuggingFaceUrl
      && normalizeComparableProjectorDownloadUrl(artifact.downloadUrl)
        === normalizeComparableProjectorDownloadUrl(candidate.downloadUrl);

  if (
    artifact.kind !== 'multimodal_projector'
    || (!hasExactCandidateId && !hasLegacyAliasId)
    || !hasExactArtifactPath
    || !candidateHasConsistentRemoteIdentity
    || !artifactHasConsistentRemoteIdentity
    || !hasCompatibleRemoteIdentity
    || (normalizeOptionalString(artifact.hfRevision) ?? 'main')
      !== (normalizeOptionalString(candidate.hfRevision) ?? 'main')
  ) {
    return false;
  }

  return !projectorComparableValuesConflict(
    normalizeSha256Digest(artifact.sha256),
    normalizeSha256Digest(candidate.sha256),
  ) && !projectorComparableValuesConflict(
    normalizeComparableProjectorSize(artifact.sizeBytes),
    normalizeComparableProjectorSize(candidate.size),
  );
}

export function projectorArtifactUsesLegacyAlias(
  artifact: NonNullable<ModelMetadata['artifacts']>[number],
  candidate: NonNullable<ModelMetadata['projectorCandidates']>[number],
): boolean {
  const identity = {
    repoId: candidate.repoId,
    hfRevision: candidate.hfRevision,
    fileName: candidate.fileName,
    ownerVariantId: candidate.ownerVariantId,
  };
  return artifact.id === buildLegacyProjectorArtifactId(identity)
    && artifact.id !== buildProjectorArtifactId(identity);
}

function getProjectorCandidateScopeKey(
  candidate: NonNullable<ModelMetadata['projectorCandidates']>[number],
): string {
  const identity = resolveRemoteProjectorIdentity({
    repoId: candidate.repoId,
    revision: candidate.hfRevision,
    filePath: candidate.fileName,
    downloadUrl: candidate.downloadUrl,
  });
  return identity
    ? JSON.stringify([
      remoteProjectorIdentityKey(identity),
      candidate.ownerVariantId?.trim() ?? '',
    ])
    : JSON.stringify([
      null,
      candidate.repoId.trim(),
      candidate.hfRevision?.trim() || 'main',
      candidate.fileName.trim(),
      candidate.ownerVariantId?.trim() ?? '',
      normalizeComparableProjectorDownloadUrl(candidate.downloadUrl),
    ]);
}

function hasAmbiguousProjectorId(
  model: ModelNativeCapabilityInput,
  candidate: NonNullable<ModelMetadata['projectorCandidates']>[number],
  buildId: typeof buildProjectorArtifactId,
): boolean {
  if (normalizeProjectorArtifactPath(candidate.fileName) === null) {
    return false;
  }

  const candidateId = buildId({
    repoId: candidate.repoId,
    hfRevision: candidate.hfRevision,
    fileName: candidate.fileName,
    ownerVariantId: candidate.ownerVariantId,
  });

  const scopedCandidates = [
    candidate,
    ...(model.projectorCandidates ?? []),
    ...(model.variants ?? []).flatMap((variant) => variant.projectorCandidates ?? []),
  ];
  const currentIds = new Set<string>();

  for (const scopedCandidate of scopedCandidates) {
    const identity = {
      repoId: scopedCandidate.repoId,
      hfRevision: scopedCandidate.hfRevision,
      fileName: scopedCandidate.fileName,
      ownerVariantId: scopedCandidate.ownerVariantId,
    };
    if (
      buildId(identity) !== candidateId
    ) {
      continue;
    }

    currentIds.add(getProjectorCandidateScopeKey(scopedCandidate));
    if (currentIds.size > 1) {
      return true;
    }
  }

  return false;
}

export function hasAmbiguousLegacyProjectorAlias(
  model: ModelNativeCapabilityInput,
  candidate: NonNullable<ModelMetadata['projectorCandidates']>[number],
): boolean {
  return hasAmbiguousProjectorId(model, candidate, buildLegacyProjectorArtifactId);
}

export function hasAmbiguousCurrentProjectorId(
  model: ModelNativeCapabilityInput,
  candidate: NonNullable<ModelMetadata['projectorCandidates']>[number],
): boolean {
  return hasAmbiguousProjectorId(model, candidate, buildProjectorArtifactId);
}

function getCandidateProjectorArtifactMatch(
  model: ModelNativeCapabilityInput,
  candidate: NonNullable<ModelMetadata['projectorCandidates']>[number],
  canonicalCandidates?: CanonicalProjectorCandidatesResult,
): {
  artifacts: NonNullable<ModelMetadata['artifacts']>;
  hasIdentityConflict: boolean;
} {
  const scopeKey = getProjectorExactScopeKey(candidate);
  if (!scopeKey) {
    return { artifacts: [], hasIdentityConflict: true };
  }

  const modelId = normalizeOptionalString(model.id);
  const sourceCandidates = [
    candidate,
    ...(model.projectorCandidates ?? []),
    ...(model.variants ?? []).flatMap((variant) => variant.projectorCandidates ?? []),
  ].filter((entry) => (
    modelId === null || normalizeOptionalString(entry.ownerModelId) === modelId
  ));
  const canonical = canonicalCandidates
    ?? canonicalizeProjectorCandidateAliases(sourceCandidates, model.artifacts);
  const canonicalCandidate = canonical.candidates.find((entry) => (
    getProjectorExactScopeKey(entry) === scopeKey
  ));
  if (!canonicalCandidate) {
    return { artifacts: [], hasIdentityConflict: true };
  }

  return {
    artifacts: canonical.artifacts.filter((artifact) => artifact.id === canonicalCandidate.id),
    hasIdentityConflict: canonical.blockedScopeKeys.has(scopeKey),
  };
}

function candidateHasTrustedActiveVariantModality(
  model: ModelNativeCapabilityInput,
  candidate: NonNullable<ModelMetadata['projectorCandidates']>[number],
  modality: 'vision' | 'audio',
  canonicalCandidates?: CanonicalProjectorCandidatesResult,
): boolean {
  if (getProjectorExactScopeKey(candidate) === null) {
    return false;
  }

  const activeVariant = resolveActiveModelVariant(model);
  const { artifacts, hasIdentityConflict } = getCandidateProjectorArtifactMatch(
    model,
    candidate,
    canonicalCandidates,
  );
  if (hasIdentityConflict) {
    return false;
  }
  if (artifacts.length > 0) {
    const requiredInput = modality === 'vision' ? 'image' : 'audio';
    return artifacts.some((artifact) => artifact.requiredFor.includes(requiredInput));
  }

  if (!activeVariant || !Array.isArray(activeVariant.chatModalities)) {
    return true;
  }

  const isVariantOwned = activeVariant.projectorCandidates?.some((entry) => entry === candidate || entry.id === candidate.id)
    || candidate.ownerVariantId === activeVariant.variantId
    || candidate.ownerVariantId === activeVariant.fileName;
  return isVariantOwned === true;
}

export function filterProjectorCandidatesForEffectiveActiveVariant(
  model: ModelNativeCapabilityInput,
  candidates: NonNullable<ModelMetadata['projectorCandidates']>,
): NonNullable<ModelMetadata['projectorCandidates']> {
  const activeVariant = resolveActiveModelVariant(model);
  const activeVariantKeys = getEffectiveActiveVariantKeys(model);
  const modelId = normalizeOptionalString(model.id);
  const sourceCandidates = [
    ...candidates,
    ...(model.projectorCandidates ?? []),
    ...(model.variants ?? []).flatMap((variant) => variant.projectorCandidates ?? []),
  ].filter((candidate) => (
    modelId === null || normalizeOptionalString(candidate.ownerModelId) === modelId
  ));
  const canonical = canonicalizeProjectorCandidateAliases(
    sourceCandidates,
    model.artifacts,
    { activeVariantKeys },
  );
  const effectiveModalities = activeVariant?.chatModalities ?? model.chatModalities;
  // Artifact matching uses exact owner-variant scopes. Compute that view once
  // for the whole candidate set instead of rebuilding it for every modality
  // check inside the filter.
  const exactCanonical = Array.isArray(effectiveModalities)
    && (effectiveModalities.includes('vision') || effectiveModalities.includes('audio'))
    ? canonicalizeProjectorCandidateAliases(sourceCandidates, model.artifacts)
    : undefined;
  const eligibleCandidates = candidates.filter((candidate) => {
    if (modelId !== null && candidate.ownerModelId !== modelId) {
      return false;
    }

    if (!hasConsistentRemoteProjectorIdentity({
      repoId: candidate.repoId,
      revision: candidate.hfRevision,
      filePath: candidate.fileName,
      downloadUrl: candidate.downloadUrl,
    })) {
      return false;
    }

    const ownerVariantId = normalizeOptionalString(candidate.ownerVariantId);
    const hasCompatibleOwner = ownerVariantId === null
      || activeVariantKeys.size === 0
      || activeVariantKeys.has(ownerVariantId);
    if (!hasCompatibleOwner) {
      return false;
    }

    if (Array.isArray(effectiveModalities)) {
      const hasCompatibleModality = (
        effectiveModalities.includes('vision')
        && candidateHasTrustedActiveVariantModality(model, candidate, 'vision', exactCanonical)
      ) || (
        effectiveModalities.includes('audio')
        && candidateHasTrustedActiveVariantModality(model, candidate, 'audio', exactCanonical)
      );
      if (!hasCompatibleModality) {
        return false;
      }
    }

    return true;
  });
  const eligibleScopeKeys = new Set(eligibleCandidates.flatMap((candidate) => {
    const scopeKey = getProjectorExactScopeKey(candidate, activeVariantKeys);
    return scopeKey ? [scopeKey] : [];
  }));
  return canonical.candidates.filter((candidate) => {
    const scopeKey = getProjectorExactScopeKey(candidate, activeVariantKeys);
    return scopeKey !== null && eligibleScopeKeys.has(scopeKey);
  });
}

export function getEffectiveActiveVariantProjectorCandidates(
  model: ModelNativeCapabilityInput,
): NonNullable<ModelMetadata['projectorCandidates']> {
  return resolveEffectiveActiveVariantProjectorCandidates(model).candidates;
}

// Reports whether the effective scope supplied candidate metadata itself,
// including an explicit [] that must clear stale runtime fallback state.
export function hasExplicitEffectiveActiveVariantProjectorCandidates(
  model: ModelNativeCapabilityInput,
): boolean {
  const activeVariant = resolveActiveModelVariant(model);
  return Array.isArray(activeVariant?.projectorCandidates)
    || Array.isArray(model.projectorCandidates);
}

type EffectiveActiveVariantProjectorResolution = {
  candidates: NonNullable<ModelMetadata['projectorCandidates']>;
  runtimeToEffectiveProjectorIds: ReadonlyMap<string, string>;
};

type EffectiveActiveVariantProjectorCacheEntry = {
  modelId: ModelNativeCapabilityInput['id'];
  activeVariantId: ModelNativeCapabilityInput['activeVariantId'];
  resolvedFileName: ModelNativeCapabilityInput['resolvedFileName'];
  variants: ModelNativeCapabilityInput['variants'];
  projectorCandidates: ModelNativeCapabilityInput['projectorCandidates'];
  artifacts: ModelNativeCapabilityInput['artifacts'];
  chatModalities: ModelNativeCapabilityInput['chatModalities'];
  resolution: EffectiveActiveVariantProjectorResolution;
};

// Catalog, registry, and queue updates replace model/array references. Cache
// the exact effective projector resolution for a stable immutable snapshot so
// callers such as selected-projector and memory-fit resolution do not repeat
// canonicalization several times in one render.
const effectiveActiveVariantProjectorCache = new WeakMap<
  ModelNativeCapabilityInput,
  EffectiveActiveVariantProjectorCacheEntry
>();

function getCachedEffectiveActiveVariantProjectorResolution(
  model: ModelNativeCapabilityInput,
): EffectiveActiveVariantProjectorResolution | undefined {
  const cached = effectiveActiveVariantProjectorCache.get(model);
  return cached
    && cached.modelId === model.id
    && cached.activeVariantId === model.activeVariantId
    && cached.resolvedFileName === model.resolvedFileName
    && cached.variants === model.variants
    && cached.projectorCandidates === model.projectorCandidates
    && cached.artifacts === model.artifacts
    && cached.chatModalities === model.chatModalities
    ? cached.resolution
    : undefined;
}

function cacheEffectiveActiveVariantProjectorResolution(
  model: ModelNativeCapabilityInput,
  resolution: EffectiveActiveVariantProjectorResolution,
): EffectiveActiveVariantProjectorResolution {
  effectiveActiveVariantProjectorCache.set(model, {
    modelId: model.id,
    activeVariantId: model.activeVariantId,
    resolvedFileName: model.resolvedFileName,
    variants: model.variants,
    projectorCandidates: model.projectorCandidates,
    artifacts: model.artifacts,
    chatModalities: model.chatModalities,
    resolution,
  });
  return resolution;
}

function resolveEffectiveActiveVariantProjectorCandidates(
  model: ModelNativeCapabilityInput,
): EffectiveActiveVariantProjectorResolution {
  const cached = getCachedEffectiveActiveVariantProjectorResolution(model);
  if (cached) {
    return cached;
  }

  const activeVariant = resolveActiveModelVariant(model);
  const activeVariantCandidates = activeVariant?.projectorCandidates;
  const modelCandidates = model.projectorCandidates;
  if (Array.isArray(activeVariantCandidates) && activeVariantCandidates.length === 0) {
    return cacheEffectiveActiveVariantProjectorResolution(model, {
      candidates: [],
      runtimeToEffectiveProjectorIds: new Map(),
    });
  }

  if (!activeVariantCandidates) {
    return cacheEffectiveActiveVariantProjectorResolution(model, {
      candidates: filterProjectorCandidatesForEffectiveActiveVariant(model, modelCandidates ?? []),
      runtimeToEffectiveProjectorIds: new Map(),
    });
  }

  const activeVariantKeys = getEffectiveActiveVariantKeys(model);
  const runtimeMerge = mergeProjectorCandidatesWithRuntimeStateAndIdMap(
    activeVariantCandidates,
    modelCandidates,
    { activeVariantIds: activeVariantKeys },
  );
  const blockedEffectiveProjectorIds = new Set([
    ...runtimeMerge.blockedNextProjectorIds,
    ...runtimeMerge.blockedNextReadinessProjectorIds,
  ]);
  const representedModelProjectorIds = new Set(runtimeMerge.runtimeToNextProjectorIds.keys());
  const activeVariantProjectorIds = new Set(activeVariantCandidates.map((candidate) => candidate.id));
  const compatibleModelWideCandidates = (modelCandidates ?? []).filter((candidate) => (
    !representedModelProjectorIds.has(candidate.id)
    && !activeVariantProjectorIds.has(candidate.id)
    && !runtimeMerge.blockedRuntimeProjectorIds.has(candidate.id)
    && !runtimeMerge.blockedRuntimeReadinessProjectorIds.has(candidate.id)
  ));
  const mergedCandidates = [
    ...(runtimeMerge.projectorCandidates ?? activeVariantCandidates),
    ...compatibleModelWideCandidates,
  ].filter((candidate) => !blockedEffectiveProjectorIds.has(candidate.id));

  return cacheEffectiveActiveVariantProjectorResolution(model, {
    candidates: filterProjectorCandidatesForEffectiveActiveVariant(model, mergedCandidates),
    runtimeToEffectiveProjectorIds: runtimeMerge.runtimeToNextProjectorIds,
  });
}

export function getEffectiveActiveVariantSelectedProjectorId(
  model: ModelNativeCapabilityInput,
  candidates?: NonNullable<ModelMetadata['projectorCandidates']>,
): string | undefined {
  const activeVariant = resolveActiveModelVariant(model);
  const resolution = resolveEffectiveActiveVariantProjectorCandidates(model);
  const effectiveCandidates = candidates ?? resolution.candidates;
  const selectedProjectorId = normalizeOptionalString(activeVariant?.selectedProjectorId)
    ?? normalizeOptionalString(model.selectedProjectorId);
  const effectiveSelectedProjectorId = selectedProjectorId === null
    ? null
    : resolution.runtimeToEffectiveProjectorIds.get(selectedProjectorId)
      ?? remapProjectorIdToEffectiveCandidate(model, selectedProjectorId, effectiveCandidates)
      ?? selectedProjectorId;
  return effectiveSelectedProjectorId !== null
    && effectiveCandidates.some((candidate) => candidate.id === effectiveSelectedProjectorId)
    ? effectiveSelectedProjectorId
    : undefined;
}

export function remapProjectorIdToEffectiveCandidate(
  model: ModelNativeCapabilityInput,
  projectorId: string | null | undefined,
  effectiveCandidates: NonNullable<ModelMetadata['projectorCandidates']>,
): string | undefined {
  const normalizedProjectorId = normalizeOptionalString(projectorId);
  if (normalizedProjectorId === null) {
    return undefined;
  }
  if (effectiveCandidates.some((candidate) => candidate.id === normalizedProjectorId)) {
    return normalizedProjectorId;
  }

  const activeVariant = resolveActiveModelVariant(model);
  const sourceCandidates = [
    ...(activeVariant?.projectorCandidates ?? []),
    ...(model.projectorCandidates ?? []),
  ];
  const canonical = canonicalizeProjectorCandidateAliases(sourceCandidates, model.artifacts, {
    activeVariantKeys: getEffectiveActiveVariantKeys(model),
  });
  const canonicalId = canonical.aliasToCanonicalId.get(normalizedProjectorId)
    ?? normalizedProjectorId;
  return effectiveCandidates.some((candidate) => candidate.id === canonicalId)
    ? canonicalId
    : undefined;
}

function resolveTrustedReadinessForEffectiveCapabilityInference(
  model: ModelNativeCapabilityInput,
  projectorCandidates: NonNullable<ModelMetadata['projectorCandidates']>,
): ModelNativeCapabilityInput['multimodalReadiness'] {
  const readiness = model.multimodalReadiness;
  if (!readiness) {
    return undefined;
  }

  const activeVariantKeys = getEffectiveActiveVariantKeys(model);
  const readinessProjectorId = remapProjectorIdToEffectiveCandidate(
    model,
    readiness.projectorId,
    projectorCandidates,
  );
  if (!readinessProjectorId) {
    return undefined;
  }
  const canonicalReadiness = readiness.projectorId === readinessProjectorId
    ? readiness
    : { ...readiness, projectorId: readinessProjectorId };
  const validatedReadiness = getValidatedMultimodalReadinessForResolvedScope({
    modelId: normalizeOptionalString(model.id) ?? undefined,
    readiness: canonicalReadiness,
    projectorId: readinessProjectorId,
    activeVariantKeys,
    variantCount: model.variants?.length ?? 0,
    projectorCandidates,
  });
  if (validatedReadiness?.status !== 'ready') {
    return undefined;
  }

  // Capability inference may trust only support actually reported by a valid
  // ready probe. Requested-but-unavailable modalities remain diagnostic state,
  // not positive runtime/UI capability evidence.
  return {
    ...validatedReadiness,
    requestedSupport: [...validatedReadiness.support],
  };
}

/**
 * Resolves native support for runtime and presentation surfaces. Unlike
 * resolveModelNativeMultimodalSupport(), explicit active-variant modalities
 * are authoritative and cannot be widened by parent metadata.
 */
export function resolveEffectiveActiveVariantNativeSupport(
  model: ModelNativeCapabilityInput,
): ModelNativeMultimodalSupport {
  const activeVariant = resolveActiveModelVariant(model);
  const effectiveArtifactRole = activeVariant?.artifactRole ?? model.artifactRole;
  if (effectiveArtifactRole === 'projector_companion') {
    return { vision: false, audio: false };
  }

  if (Array.isArray(activeVariant?.chatModalities)) {
    const projectorCandidates = getEffectiveActiveVariantProjectorCandidates(model);
    return {
      vision: activeVariant.chatModalities.includes('vision'),
      audio: activeVariant.chatModalities.includes('audio') && projectorCandidates.some((candidate) => (
        candidateHasTrustedActiveVariantModality(model, candidate, 'audio')
      )),
    };
  }

  const projectorCandidates = getEffectiveActiveVariantProjectorCandidates(model);
  const effectiveSelectedProjectorId = getEffectiveActiveVariantSelectedProjectorId(model, projectorCandidates);
  const readiness = resolveTrustedReadinessForEffectiveCapabilityInference(model, projectorCandidates);
  const effectiveProjectorIds = new Set(projectorCandidates.map((candidate) => candidate.id));
  const canonicalEvidence = canonicalizeProjectorCandidateAliases([
    ...(model.projectorCandidates ?? []),
    ...(model.variants ?? []).flatMap((variant) => variant.projectorCandidates ?? []),
  ], model.artifacts, {
    activeVariantKeys: getEffectiveActiveVariantKeys(model),
  });
  const scopedCapabilityInput = {
    ...model,
    projectorCandidates,
    artifacts: [
      ...(model.artifacts?.filter((artifact) => artifact.kind !== 'multimodal_projector') ?? []),
      ...canonicalEvidence.artifacts.filter((artifact) => effectiveProjectorIds.has(artifact.id)),
    ],
  };
  const hasScopedImageArtifactEvidence = hasCompatibleArtifactInputEvidence(scopedCapabilityInput, 'image');
  const hasScopedAudioArtifactEvidence = hasCompatibleArtifactInputEvidence(scopedCapabilityInput, 'audio');
  const hasScopedProjectorArtifactEvidence = hasScopedImageArtifactEvidence || hasScopedAudioArtifactEvidence;
  const hasSparseActiveVariantModalities = activeVariant !== undefined
    && !Array.isArray(activeVariant.chatModalities);

  const support = resolveModelNativeMultimodalSupport({
    ...scopedCapabilityInput,
    artifactRole: effectiveArtifactRole,
    selectedProjectorId: effectiveSelectedProjectorId,
    multimodalReadiness: readiness,
  });
  return {
    vision: support.vision && (
      !hasSparseActiveVariantModalities
      || !hasScopedProjectorArtifactEvidence
      || hasScopedImageArtifactEvidence
      || readiness?.support.includes('vision') === true
    ),
    audio: support.audio
      && projectorCandidates.some((candidate) => (
        candidateHasTrustedActiveVariantModality(model, candidate, 'audio')
      ))
      && (
        !hasSparseActiveVariantModalities
        || hasScopedAudioArtifactEvidence
        || readiness?.support.includes('audio') === true
      ),
  };
}

export function modelSupportsVision(model: ModelVisionCapabilityInput): boolean {
  return resolveEffectiveActiveVariantNativeSupport(model).vision;
}

export function modelSupportsAudio(model: ModelNativeCapabilityInput): boolean {
  return resolveEffectiveActiveVariantNativeSupport(model).audio;
}

export function resolveModelChatModalities(model: ModelNativeCapabilityInput): ModelChatModality[] {
  const support = resolveModelNativeMultimodalSupport(model);
  return [
    'text',
    ...(support.vision ? ['vision' as const] : []),
    ...(support.audio ? ['audio' as const] : []),
  ];
}

function hasReadyProjectorCandidate(
  model: ModelVisionCapabilityInput,
): boolean {
  const candidates = getEffectiveActiveVariantProjectorCandidates(model);
  const selectedProjectorId = getEffectiveActiveVariantSelectedProjectorId(model, candidates);
  const readyCandidates = candidates.filter((candidate) => (
    candidate.lifecycleStatus === 'downloaded' || candidate.lifecycleStatus === 'active'
  ));

  return selectedProjectorId
    ? readyCandidates.some((candidate) => candidate.id === selectedProjectorId)
    : readyCandidates.length > 0;
}

export function getModelVisionCapabilityStatusLabelKey(
  model: ModelVisionCapabilityInput,
): string | null {
  if (!resolveEffectiveActiveVariantNativeSupport(model).vision) {
    return null;
  }

  if (hasReadyProjectorCandidate(model)) {
    return 'models.vision.capabilityReady';
  }

  return getEffectiveActiveVariantProjectorCandidates(model).length > 0
    ? 'models.vision.capabilityNeedsProjector'
    : 'models.vision.projectorMissing';
}

const visionBadge = { labelKey: 'models.vision.badge', tone: 'info', iconName: 'visibility' } as const;
const audioBadge = { labelKey: 'models.audio.badge', tone: 'info', iconName: 'graphic-eq' } as const;
const reasoningBadge = { labelKey: 'models.reasoning.badge', tone: 'accent', iconName: 'psychology' } as const;

export function getModelVisionCapabilityBadgePresentation(
  model: ModelVisionCapabilityInput,
): ModelVisionCapabilityBadgePresentation | null {
  return resolveEffectiveActiveVariantNativeSupport(model).vision ? { ...visionBadge } : null;
}

export function getModelAudioCapabilityBadgePresentation(
  model: ModelNativeCapabilityInput,
): ModelAudioCapabilityBadgePresentation | null {
  return resolveEffectiveActiveVariantNativeSupport(model).audio ? { ...audioBadge } : null;
}

type ModelCapabilityBadge = (typeof visionBadge | typeof audioBadge | typeof reasoningBadge)
  & { accessibilityKey: string };

export function getModelCapabilityBadges(
  model: ModelMetadata,
  canChat: boolean,
  variantFileName?: string,
): ModelCapabilityBadge[] {
  const { vision, audio } = resolveEffectiveActiveVariantNativeSupport(model);
  const badges: ModelCapabilityBadge[] = [];
  if (vision) {
    badges.push({ ...visionBadge, accessibilityKey: canChat ? 'models.vision.capabilityLabel' : visionBadge.labelKey });
  }
  if (audio) {
    badges.push({ ...audioBadge, accessibilityKey: canChat ? 'models.audio.capabilityLabel' : audioBadge.labelKey });
  }
  if (canChat && resolveModelReasoningCapability(model, variantFileName).supportsReasoning) {
    badges.push({ ...reasoningBadge, accessibilityKey: 'models.reasoning.capabilityLabel' });
  }
  return badges;
}
