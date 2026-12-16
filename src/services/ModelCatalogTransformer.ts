import { estimateFastMemoryFit } from '../memory/estimator';
import { getAdapterGguf, hasNonStandaloneGgufSelection, isSplitGgufFileName, isUnsupportedMtpDraft } from '../utils/ggufSelection';
import { filterModelRoleEvidenceForFile, getDecisionOnlyGguf, getModelFileIdentity, hasStaleModelGgufRoleEvidence, inferModelRoleEvidence, mergeModelRoleEvidence, withoutModelGgufRoleMetadata } from '../utils/modelRoles';
import {
  LifecycleStatus,
  ModelAccessState,
  type ModelMemoryFitConfidence,
  type ModelMemoryFitDecision,
  type ModelArtifactMetadata,
  type ModelMetadata,
  type ModelSpeculativeDecodingConfig,
  type ModelVariant,
} from '../types/models';
import type {
  ProjectorArtifact,
  VisionCapabilitySource,
} from '../types/multimodal';
import type {
  CreateTreeProbeCandidateOptions,
  HuggingFaceModelCardData,
  HuggingFaceModelConfig,
  HuggingFaceModelSummary,
  HuggingFaceSibling,
  HuggingFaceTreeEntry,
} from '../types/huggingFace';
import { buildHuggingFaceResolveUrl } from '../utils/huggingFaceUrls';
import { getShortModelLabel } from '../utils/modelLabel';
import {
  buildProjectorArtifactId,
  isManagedCompanionFileName,
  resolveDeterministicProjectorCandidate,
} from '../utils/modelProjectors';
import { normalizeSha256Digest } from '../utils/sha256';
import { getModelMemoryFitInputSizeBytes } from '../utils/memoryFit';
import { getProjectorMemoryFitSizeBytes } from '../utils/modelSize';
import { inferDeclaredInputCapabilities } from '../utils/modelInputCapabilities';
import { deriveArtifactsFromLegacyModel, mergeModelArtifacts } from '../utils/modelArtifacts';
import { resolveModelChatModalities } from '../utils/modelCapabilities';
import {
  buildDraftModelMtpConfig,
  buildEmbeddedMtpConfig,
  buildMtpDraftArtifactId,
  hasMtpMetadata,
  hasMtpSignal,
} from '../utils/modelSpeculativeDecoding';
import {
  buildCatalogModelVariantsFromRankedEntries,
  CATALOG_SEARCH_VARIANT_LIMIT,
  getFileName,
  getFileSha,
  getFileSize,
  getMtpDraftCompanionEntries,
  getProjectorCompanionEntries,
  isMtpDraftCompanionEntry,
  isMtpDraftCompanionFileName,
  isMtpFileName,
  isProjectorFileName,
  isCatalogSummarySupported,
  rankCatalogGgufEntries,
  shouldRevalidateCatalogSummarySelection,
} from './ModelCatalogFileSelector';
import {
  getCompatibleLocalDownloadStatePatch,
  resolveVerifiedLocalShaCompatibility,
} from './ModelIntegrityMetadata';
import { normalizePersistedModelMetadata } from './ModelMetadataNormalizer';

type MemoryFitContext = { totalMemoryBytes: number | null } | null;

export function parseHuggingFaceLastModifiedAt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    return Math.round(ms);
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : Math.round(parsed);
}

export function resolveMemoryFitSummary(
  model: Pick<ModelMetadata, 'size' | 'metadataTrust' | 'gguf'>,
  memoryFitContext: MemoryFitContext,
  options: {
    projectorSizeBytes?: number | null;
    speculativeDraftSizeBytes?: number | null;
    hasUnknownSizeSpeculativeDraft?: boolean;
  } = {},
): {
  fitsInRam: boolean | null;
  decision: ModelMemoryFitDecision;
  confidence: ModelMemoryFitConfidence;
} | null {
  const size = model.size;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    return null;
  }

  if (!memoryFitContext) {
    return null;
  }

  const memoryFitInputSize = getModelMemoryFitInputSizeBytes({
    modelSizeBytes: size,
    projectorSizeBytes: options.projectorSizeBytes,
    speculativeDraftSizeBytes: options.speculativeDraftSizeBytes,
    hasUnknownSizeSpeculativeDraft: options.hasUnknownSizeSpeculativeDraft,
  }) ?? size;

  const fit = estimateFastMemoryFit({
    modelSizeBytes: memoryFitInputSize,
    totalMemoryBytes: memoryFitContext.totalMemoryBytes,
    metadataTrust: model.metadataTrust,
    ggufMetadata: model.gguf as Record<string, unknown> | undefined,
  });

  return {
    fitsInRam: fit.decision === 'unknown'
      ? null
      : fit.decision === 'fits_high_confidence' || fit.decision === 'fits_low_confidence',
    decision: fit.decision,
    confidence: fit.confidence,
  };
}

export function attachMemoryFitToVariants(
  variants: ModelVariant[],
  memoryFitContext: MemoryFitContext,
  options: {
    resolveProjectorSizeBytes?: (variant: ModelVariant) => number | null | undefined;
    resolveSpeculativeDraftSizeBytes?: (variant: ModelVariant) => number | null | undefined;
  } = {},
): ModelVariant[] {
  if (!memoryFitContext) {
    return variants;
  }

  return variants.map((variant) => {
    const speculativeDraftSizeBytes = options.resolveSpeculativeDraftSizeBytes?.(variant);
    const resolvedMemoryFit = resolveMemoryFitSummary(
      {
        size: variant.size,
        metadataTrust: typeof variant.size === 'number' && Number.isFinite(variant.size) && variant.size > 0
          ? 'trusted_remote'
          : undefined,
      },
      memoryFitContext,
      {
        projectorSizeBytes: options.resolveProjectorSizeBytes?.(variant),
        speculativeDraftSizeBytes,
        hasUnknownSizeSpeculativeDraft: speculativeDraftSizeBytes === null,
      },
    );

    return resolvedMemoryFit
      ? {
          ...variant,
          ramFit: resolvedMemoryFit.decision,
          ramFitConfidence: resolvedMemoryFit.confidence,
        }
      : variant;
  });
}

export function normalizeContextTokenValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 256) {
    return Math.round(value);
  }

  if (typeof value === 'string') {
    const normalizedValue = value.trim().toLowerCase().replace(/[_\s,]/g, '');
    const shorthandMatch = normalizedValue.match(/^(\d+(?:\.\d+)?)([km])?(?:tokens?)?$/);
    const multiplier = shorthandMatch?.[2] === 'm'
      ? 1024 * 1024
      : shorthandMatch?.[2] === 'k'
        ? 1024
        : 1;
    const normalized = shorthandMatch
      ? Number(shorthandMatch[1]) * multiplier
      : Number(normalizedValue);
    if (Number.isFinite(normalized) && normalized >= 256) {
      return Math.round(normalized);
    }
  }

  return undefined;
}

export function resolveLargestContextTokenValue(values: unknown[]): number | undefined {
  let resolved: number | undefined;

  for (const value of values) {
    const normalized = normalizeContextTokenValue(value);
    if (normalized === undefined) {
      continue;
    }

    resolved = resolved === undefined ? normalized : Math.max(resolved, normalized);
  }

  return resolved;
}

export function resolveCardDataMaxContextTokens(cardData?: Partial<HuggingFaceModelCardData>): number | undefined {
  if (!cardData) {
    return undefined;
  }

  return resolveLargestContextTokenValue([
    cardData.context_length,
    cardData.max_position_embeddings,
    cardData.n_positions,
    cardData.max_sequence_length,
    cardData.seq_length,
    cardData.sliding_window,
    cardData.model_max_length,
    cardData.n_ctx,
    cardData.n_ctx_train,
    cardData.num_ctx,
  ]);
}

export function resolveMaxContextTokens(config?: HuggingFaceModelConfig): number | undefined {
  return resolveLargestContextTokenValue([
    config?.max_position_embeddings,
    config?.n_positions,
    config?.max_sequence_length,
    config?.seq_length,
    config?.sliding_window,
    config?.context_length,
    config?.model_max_length,
    config?.n_ctx,
    config?.n_ctx_train,
    config?.num_ctx,
    config?.original_max_position_embeddings,
    config?.rope_scaling?.original_max_position_embeddings,
    config?.rope_scaling?.max_position_embeddings,
    config?.text_config?.max_position_embeddings,
    config?.text_config?.n_positions,
    config?.text_config?.max_sequence_length,
    config?.text_config?.seq_length,
    config?.text_config?.sliding_window,
    config?.text_config?.context_length,
    config?.text_config?.model_max_length,
    config?.text_config?.n_ctx,
    config?.text_config?.n_ctx_train,
    config?.text_config?.num_ctx,
    config?.text_config?.original_max_position_embeddings,
    config?.text_config?.rope_scaling?.original_max_position_embeddings,
    config?.text_config?.rope_scaling?.max_position_embeddings,
  ]);
}

export function resolveSummaryMaxContextTokens(
  summary?: Pick<HuggingFaceModelSummary, 'config' | 'cardData' | 'gguf'>,
): number | undefined {
  if (!summary) {
    return undefined;
  }

  return resolveLargestContextTokenValue([
    resolveMaxContextTokens(summary.config),
    resolveCardDataMaxContextTokens(summary.cardData),
    summary.gguf?.context_length,
  ]);
}

export function resolveMergedMaxContextTokens(...values: (number | undefined)[]): number | undefined {
  return resolveLargestContextTokenValue(values);
}

export function resolveDetailAccessState(requiresAuth: boolean, authToken: string | null): ModelAccessState {
  if (!requiresAuth) {
    return ModelAccessState.PUBLIC;
  }

  if (!authToken) {
    return ModelAccessState.AUTH_REQUIRED;
  }

  // Treat gated/private repos as authorized when a token is configured. We
  // avoid attaching Authorization to public catalog endpoints; later probe/tree
  // checks can still downgrade this to access denied.
  return ModelAccessState.AUTHORIZED;
}

export function hasGgufCatalogSignal(repoId: string, tags?: string[]): boolean {
  if (repoId.toLowerCase().includes('gguf')) {
    return true;
  }

  return Array.isArray(tags) && tags.some((tag) => typeof tag === 'string' && tag.toLowerCase().includes('gguf'));
}

export function resolveStringMetadata(primaryValue: string | undefined, fallbackValue: string | undefined): string | undefined {
  return typeof primaryValue === 'string' && primaryValue.trim().length > 0
    ? primaryValue.trim()
    : typeof fallbackValue === 'string' && fallbackValue.trim().length > 0
      ? fallbackValue.trim()
      : undefined;
}

export function resolveStringArrayMetadata(
  primaryValue: string[] | undefined,
  fallbackValue: string | string[] | undefined,
): string[] | undefined {
  const normalizedPrimary = normalizeStringArrayMetadata(primaryValue);
  if (normalizedPrimary) {
    return normalizedPrimary;
  }

  return normalizeStringArrayMetadata(fallbackValue);
}

function normalizeStringArrayMetadata(value: string | string[] | undefined): string[] | undefined {
  const rawValues = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? [value]
      : [];

  if (rawValues.length === 0) {
    return undefined;
  }

  const normalized = rawValues
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  return normalized.length > 0 ? normalized : undefined;
}

function normalizeVisionSignal(value: string | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function hasVisionCatalogSignal(item: HuggingFaceModelSummary): boolean {
  const signals = [
    item.pipeline_tag,
    item.config?.model_type,
    item.cardData?.model_type,
    item.gguf?.architecture,
    ...(item.tags ?? []),
    ...(item.config?.architectures ?? []),
    item.id,
    item.modelId,
  ].map(normalizeVisionSignal).filter((value): value is string => value !== null);

  return signals.some((signal) => (
    signal === 'image-text-to-text'
    || signal === 'visual-question-answering'
    || signal.includes('vision')
    || signal.includes('vlm')
    || signal.includes('llava')
    || signal.includes('bakllava')
    || signal.includes('moondream')
    || signal.includes('pixtral')
    || signal.includes('qwen2-vl')
    || signal.includes('qwen2.5-vl')
  ));
}

export function buildProjectorCandidatesFromEntries(
  entries: (HuggingFaceSibling | HuggingFaceTreeEntry)[],
  options: {
    repoId: string;
    hfRevision?: string;
    ownerModelId: string;
    ownerVariantId?: string;
    ownerFileName?: string;
  },
): ProjectorArtifact[] | undefined {
  const projectorEntries = getProjectorCompanionEntries(entries);
  if (projectorEntries.length === 0) {
    return undefined;
  }

  const candidates = projectorEntries.map((entry): ProjectorArtifact => {
    const fileName = getFileName(entry);
    const id = buildProjectorArtifactId({
      repoId: options.repoId,
      hfRevision: options.hfRevision,
      fileName,
      ownerVariantId: options.ownerVariantId,
    });

    return {
      id,
      ownerModelId: options.ownerModelId,
      ...(options.ownerVariantId
        ? { ownerVariantId: options.ownerVariantId }
        : {}),
      repoId: options.repoId,
      fileName,
      downloadUrl: buildHuggingFaceResolveUrl(options.repoId, fileName, options.hfRevision),
      ...(options.hfRevision ? { hfRevision: options.hfRevision } : {}),
      sha256: getFileSha(entry),
      size: getFileSize(entry),
      lifecycleStatus: 'available',
      matchStatus: 'missing',
    };
  });

  const deterministicCandidate = options.ownerFileName
    ? resolveDeterministicProjectorCandidate(options.ownerFileName, candidates)
    : null;
  const matchStatus = candidates.length === 1 || deterministicCandidate ? 'matched' : 'ambiguous';
  const matchReason = candidates.length === 1
    ? 'single_projector_candidate'
    : deterministicCandidate
      ? 'deterministic_filename_affinity'
      : 'multiple_projector_candidates';

  return candidates.map((candidate) => ({
    ...candidate,
    matchStatus: deterministicCandidate && candidate.id !== deterministicCandidate.id
      ? 'ambiguous'
      : matchStatus,
    matchReason,
  }));
}

function resolveMtpDraftSizeForConfig(
  config: ModelSpeculativeDecodingConfig | undefined,
  artifact: ModelArtifactMetadata | undefined,
): number | null | undefined {
  return config?.enabled === true
    && config.mode === 'draft_model'
    && artifact !== undefined
    && artifact.id === config.draftArtifactId
    ? artifact.sizeBytes
    : undefined;
}

function getMtpDraftEntryRank(entry: HuggingFaceSibling | HuggingFaceTreeEntry): number {
  const fileName = getFileName(entry).replace(/\\/gu, '/');
  const baseName = fileName.split('/').filter(Boolean).at(-1)?.toUpperCase() ?? '';
  if (!fileName.includes('/') && /^(?:MTP|NEXTN)[-_.]/u.test(baseName)) {
    return 0;
  }
  if (/(?:^|[._-])Q8_0(?:[._-]|$)/u.test(baseName)) {
    return 1;
  }
  if (/(?:^|[._-])Q4_0(?:[._-]|$)/u.test(baseName)) {
    return 2;
  }
  if (/(?:^|[._-])(?:BF16|F16|FP16)(?:[._-]|$)/u.test(baseName)) {
    return 3;
  }

  return 4;
}

export function buildMtpDraftArtifactFromEntries(
  entries: (HuggingFaceSibling | HuggingFaceTreeEntry)[],
  options: {
    repoId: string;
    hfRevision?: string;
  },
): ModelArtifactMetadata | undefined {
  const draftEntry = [...getMtpDraftCompanionEntries(entries)]
    .sort((left, right) => {
      const rankDelta = getMtpDraftEntryRank(left) - getMtpDraftEntryRank(right);
      if (rankDelta !== 0) {
        return rankDelta;
      }

      const leftSize = getFileSize(left) ?? Number.MAX_SAFE_INTEGER;
      const rightSize = getFileSize(right) ?? Number.MAX_SAFE_INTEGER;
      return leftSize - rightSize || getFileName(left).localeCompare(getFileName(right));
    })[0];
  if (!draftEntry) {
    return undefined;
  }

  const remoteFileName = getFileName(draftEntry);
  return {
    id: buildMtpDraftArtifactId({
      repoId: options.repoId,
      hfRevision: options.hfRevision,
      fileName: remoteFileName,
    }),
    kind: 'speculative_draft',
    requiredFor: ['text'],
    ...(options.hfRevision ? { hfRevision: options.hfRevision } : {}),
    remoteFileName,
    downloadUrl: buildHuggingFaceResolveUrl(options.repoId, remoteFileName, options.hfRevision),
    sizeBytes: getFileSize(draftEntry),
    ...(getFileSha(draftEntry) ? { sha256: getFileSha(draftEntry) } : {}),
    installState: 'remote',
  };
}

function hasMtpSummarySignal(item: HuggingFaceModelSummary): boolean {
  return hasMtpMetadata(item.config)
    || [
      item.id,
      item.modelId,
      item.config?.model_type,
      item.cardData?.model_type,
      item.gguf?.architecture,
      ...(item.tags ?? []),
      ...(item.config?.architectures ?? []),
    ].some((value) => hasMtpSignal(value));
}

export function attachSpeculativeDecodingToVariants(
  variants: ModelVariant[],
  item: HuggingFaceModelSummary,
  draftArtifact?: ModelArtifactMetadata,
  fallback?: ModelSpeculativeDecodingConfig,
): ModelVariant[] {
  const summaryHasEmbeddedMtp = hasMtpSummarySignal(item);
  const hasExplicitMtpVariant = variants.some((variant) => isMtpFileName(variant.fileName));
  const preserveEnabledPreference = (
    config: ModelSpeculativeDecodingConfig,
  ): ModelSpeculativeDecodingConfig => (
    fallback?.type === config.type
    && fallback.mode === config.mode
    && fallback.draftArtifactId === config.draftArtifactId
      ? { ...config, enabled: fallback.enabled }
      : config
  );
  return variants.map((variant) => {
    if (variant.speculativeDecoding) {
      return variant;
    }
    if (draftArtifact) {
      return {
        ...variant,
        speculativeDecoding: preserveEnabledPreference(buildDraftModelMtpConfig(draftArtifact)),
      };
    }
    if (
      isMtpFileName(variant.fileName)
      || (summaryHasEmbeddedMtp && !hasExplicitMtpVariant)
    ) {
      return {
        ...variant,
        speculativeDecoding: preserveEnabledPreference(buildEmbeddedMtpConfig(variant.fileName)),
      };
    }

    return variant;
  });
}

function resolveSelectedSpeculativeDecoding(
  variants: ModelVariant[],
  selectedFileName: string | undefined,
  fallback?: ModelSpeculativeDecodingConfig,
): ModelSpeculativeDecodingConfig | undefined {
  const resolved = variants.find((variant) => (
    variant.variantId === selectedFileName || variant.fileName === selectedFileName
  ))?.speculativeDecoding;
  if (!resolved) {
    return fallback;
  }
  if (
    fallback?.type === resolved.type
    && fallback.mode === resolved.mode
    && fallback.draftArtifactId === resolved.draftArtifactId
  ) {
    return { ...resolved, enabled: fallback.enabled };
  }

  return resolved;
}

function resolveVariantProjectorMemoryFitSizeBytes({
  entries,
  repoId,
  hfRevision,
  ownerModelId,
  variant,
}: {
  entries: (HuggingFaceSibling | HuggingFaceTreeEntry)[];
  repoId: string;
  hfRevision?: string;
  ownerModelId: string;
  variant: ModelVariant;
}): number {
  const projectorCandidates = buildProjectorCandidatesFromEntries(entries, {
    repoId,
    hfRevision,
    ownerModelId,
    ownerVariantId: variant.variantId,
    ownerFileName: variant.fileName,
  });

  return getProjectorMemoryFitSizeBytes(projectorCandidates, variant.selectedProjectorId);
}

function getVisionMetadataPatch(options: {
  item: HuggingFaceModelSummary;
  inputCapabilities?: ModelMetadata['inputCapabilities'];
  projectorCandidates?: ProjectorArtifact[];
  source: VisionCapabilitySource;
}): Pick<ModelMetadata, 'artifactRole' | 'chatModalities' | 'visionSource' | 'visionConfidence' | 'projectorCandidates'> {
  const hasProjectorCandidates = Boolean(options.projectorCandidates?.length);
  const hasAudioOnlyDeclaredCapability = options.inputCapabilities?.declared.audio === 'supported'
    && options.inputCapabilities.declared.image !== 'supported';
  const hasVisionSignal = options.inputCapabilities?.declared.image === 'supported'
    || (!hasAudioOnlyDeclaredCapability && (
      hasVisionCatalogSignal(options.item) || hasProjectorCandidates
    ));
  const baseChatModalities = hasVisionSignal ? ['text' as const, 'vision' as const] : ['text' as const];

  return {
    artifactRole: 'primary_chat_model',
    chatModalities: resolveModelChatModalities({
      artifactRole: 'primary_chat_model',
      chatModalities: hasVisionSignal ? baseChatModalities : undefined,
      inputCapabilities: options.inputCapabilities,
      projectorCandidates: options.projectorCandidates,
    }),
    ...(hasVisionSignal ? { visionSource: options.source } : {}),
    ...(hasVisionSignal ? { visionConfidence: hasProjectorCandidates ? 'trusted' : 'inferred' } : {}),
    ...(options.projectorCandidates ? { projectorCandidates: options.projectorCandidates } : {}),
  };
}

function getInputCapabilityMetadataPatch(options: {
  item: HuggingFaceModelSummary;
  entries?: (HuggingFaceSibling | HuggingFaceTreeEntry)[];
  detectedAt?: number;
}): Partial<Pick<ModelMetadata, 'inputCapabilities' | 'pipelineTag'>> {
  // The cache can discard input evidence without a matching projector. Keep
  // the repository task independent so a transcriber stays out of chat.
  const pipelineTag = resolveStringMetadata(options.item.pipeline_tag, options.item.cardData?.pipeline_tag)?.toLowerCase();
  const inputCapabilities = inferDeclaredInputCapabilities(options.item, options.entries ?? [], {
    detectedAt: options.detectedAt ?? 0,
  });

  return {
    ...(pipelineTag ? { pipelineTag } : {}),
    ...(inputCapabilities.evidence.length > 0 ? { inputCapabilities } : {}),
  };
}

function buildArtifactMetadataPatch(options: {
  chatModalities?: ModelMetadata['chatModalities'];
  id: string;
  downloadUrl: string;
  hfRevision?: string;
  inputCapabilities?: ModelMetadata['inputCapabilities'];
  lifecycleStatus?: LifecycleStatus;
  localPath?: string;
  projectorCandidates?: ProjectorArtifact[];
  resolvedFileName?: string;
  selectedProjectorId?: string;
  sha256?: string;
  size: number | null;
  speculativeDraftArtifact?: ModelArtifactMetadata;
  persistedArtifacts?: ModelArtifactMetadata[];
}): Pick<ModelMetadata, 'artifacts'> {
  const derivedArtifacts = deriveArtifactsFromLegacyModel({
    artifacts: undefined,
    downloadErrorAt: undefined,
    downloadErrorCode: undefined,
    downloadErrorMessage: undefined,
    downloadIntegrity: undefined,
    downloadProgress: 0,
    downloadUrl: options.downloadUrl,
    hfRevision: options.hfRevision,
    id: options.id,
    chatModalities: options.chatModalities,
    inputCapabilities: options.inputCapabilities,
    lifecycleStatus: options.lifecycleStatus ?? LifecycleStatus.AVAILABLE,
    localPath: options.localPath,
    multimodalReadiness: undefined,
    projectorCandidates: options.projectorCandidates,
    resolvedFileName: options.resolvedFileName,
    resumeData: undefined,
    selectedProjectorId: options.selectedProjectorId,
    sha256: options.sha256,
    size: options.size,
  }, { includeRemoteMain: true });
  const persistedArtifacts = options.persistedArtifacts?.filter((artifact) => (
    artifact.kind === 'tts_codec' || artifact.kind === 'lora_adapter' || artifact.kind === 'speculative_draft'
    && (
      options.speculativeDraftArtifact === undefined
      || artifact.id === options.speculativeDraftArtifact.id
    )
  ));

  return {
    artifacts: mergeModelArtifacts(options.speculativeDraftArtifact
      ? [...derivedArtifacts, options.speculativeDraftArtifact]
      : derivedArtifacts, persistedArtifacts, { preferDerivedRuntimeState: true }),
  };
}

export function createFallbackModel(modelId: string): ModelMetadata {
  return {
    id: modelId,
    name: getShortModelLabel(modelId) || modelId,
    author: modelId.split('/')[0] || 'unknown',
    size: null,
    downloadUrl: buildHuggingFaceResolveUrl(modelId, 'model.gguf', undefined),
    fitsInRam: null,
    accessState: ModelAccessState.PUBLIC,
    isGated: false,
    isPrivate: false,
    lifecycleStatus: LifecycleStatus.AVAILABLE,
    downloadProgress: 0,
  };
}

function createTreeProbeCandidate(
  item: HuggingFaceModelSummary,
  repoId: string,
  memoryFitContext: MemoryFitContext,
  authToken: string | null,
  options?: CreateTreeProbeCandidateOptions,
): ModelMetadata | null {
  const requiresAuth = Boolean(item.gated) || item.private === true;
  if (!hasGgufCatalogSignal(repoId, item.tags)) {
    return null;
  }

  if (!requiresAuth && options?.allowPublic !== true) {
    return null;
  }

  const size = typeof item.gguf?.total === 'number' && Number.isFinite(item.gguf.total) && item.gguf.total > 0
    ? Math.round(item.gguf.total)
    : null;
  const metadataTrust = typeof size === 'number' && Number.isFinite(size) && size > 0
    ? 'inferred' as const
    : undefined;
  const maxContextTokens = resolveSummaryMaxContextTokens(item);
  const slidingWindowTokens = resolveLargestContextTokenValue([
    item.cardData?.sliding_window,
    item.config?.sliding_window,
    item.config?.text_config?.sliding_window,
  ]);
  const gguf = {
    ...(typeof size === 'number' && Number.isFinite(size) && size > 0 ? { totalBytes: Math.round(size) } : {}),
    ...(typeof item.gguf?.context_length === 'number' && Number.isFinite(item.gguf.context_length) && item.gguf.context_length > 0
      ? { contextLengthTokens: Math.round(item.gguf.context_length) }
      : {}),
    ...(typeof item.gguf?.architecture === 'string' && item.gguf.architecture.trim().length > 0
      ? { architecture: item.gguf.architecture.trim() }
      : {}),
    ...(typeof item.gguf?.size_label === 'string' && item.gguf.size_label.trim().length > 0
      ? { sizeLabel: item.gguf.size_label.trim() }
      : {}),
    ...(typeof slidingWindowTokens === 'number' && Number.isFinite(slidingWindowTokens) && slidingWindowTokens > 0
      ? { slidingWindowTokens }
      : {}),
  };
  const resolvedMemoryFit = resolveMemoryFitSummary({ size, metadataTrust }, memoryFitContext);
  const fitsInRam = resolvedMemoryFit?.fitsInRam ?? null;
  const lastModifiedAt = parseHuggingFaceLastModifiedAt(item.lastModified);
  const inputCapabilityMetadata = getInputCapabilityMetadataPatch({
    item,
    detectedAt: lastModifiedAt,
  });
  const visionMetadata = getVisionMetadataPatch({
    item,
    inputCapabilities: inputCapabilityMetadata.inputCapabilities,
    source: 'catalog_metadata',
  });

  return {
    id: repoId,
    name: getShortModelLabel(repoId) || repoId,
    author: item.author || repoId.split('/')[0],
    size,
    downloadUrl: buildHuggingFaceResolveUrl(repoId, 'model.gguf', item.sha ?? undefined),
    lastModifiedAt,
    fitsInRam,
    memoryFitDecision: resolvedMemoryFit?.decision,
    memoryFitConfidence: resolvedMemoryFit?.confidence,
    metadataTrust,
    gguf: Object.keys(gguf).length > 0 ? gguf : undefined,
    accessState: resolveDetailAccessState(requiresAuth, authToken),
    isGated: Boolean(item.gated),
    isPrivate: item.private === true,
    lifecycleStatus: LifecycleStatus.AVAILABLE,
    downloadProgress: 0,
    requiresTreeProbe: true,
    roleEvidence: inferModelRoleEvidence({}, item),
    hfRevision: item.sha ?? undefined,
    maxContextTokens,
    downloads: item.downloads ?? null,
    likes: item.likes ?? null,
    ...visionMetadata,
    ...inputCapabilityMetadata,
  };
}

function makesSummaryAmbiguous(entry: HuggingFaceSibling | HuggingFaceTreeEntry): boolean {
  const name = getFileName(entry);
  return isManagedCompanionFileName(name)
    || (isSplitGgufFileName(name) && !isProjectorFileName(name) && !isMtpDraftCompanionFileName(name));
}

function getSingleFileDeclaration(item: HuggingFaceModelSummary) {
  const adapter = getAdapterGguf(item.gguf);
  if (adapter && item.siblings?.filter(entry => /\.gguf$/iu.test(getFileName(entry).trim())).length === 1) {
    return adapter;
  }
  return getDecisionOnlyGguf(item.gguf);
}

function hasOnlyCompanionsOrSplitParts(
  siblings: (HuggingFaceSibling | HuggingFaceTreeEntry)[],
): boolean {
  const ggufEntries = siblings.filter((entry) => getFileName(entry).trim().toLowerCase().endsWith('.gguf'));

  return ggufEntries.length > 0 && ggufEntries.every((entry) => (
    isProjectorFileName(getFileName(entry)) || isMtpDraftCompanionEntry(entry, siblings)
      || isManagedCompanionFileName(getFileName(entry))
      || isSplitGgufFileName(getFileName(entry))
  ));
}

export function transformHFResponse(
  data: HuggingFaceModelSummary[],
  memoryFitContext: MemoryFitContext,
  authToken: string | null,
): ModelMetadata[] {
  const results: ModelMetadata[] = [];

  for (const item of data) {
    const repoId = item.id || item.modelId;
    if (!repoId) continue;
    if (!isCatalogSummarySupported(item)) {
      continue;
    }

    const hasSiblingMetadata = Array.isArray(item.siblings) && item.siblings.length > 0;
    const probeCandidate = createTreeProbeCandidate(item, repoId, memoryFitContext, authToken, {
      allowPublic: !hasSiblingMetadata,
    });
    if (!hasSiblingMetadata) {
      if (probeCandidate) {
        results.push(probeCandidate);
      }
      continue;
    }

    const siblings = item.siblings ?? [];
    const hfRevision = item.sha ?? undefined;
    const speculativeDraftArtifact = buildMtpDraftArtifactFromEntries(siblings, {
      repoId,
      hfRevision,
    });
    const rankedGgufSiblings = rankCatalogGgufEntries(siblings);
    const hasOnlyCompanionSiblings = hasOnlyCompanionsOrSplitParts(siblings);
    const variants = attachMemoryFitToVariants(attachSpeculativeDecodingToVariants(
      buildCatalogModelVariantsFromRankedEntries(rankedGgufSiblings, {
        limit: CATALOG_SEARCH_VARIANT_LIMIT,
      }),
      item,
      speculativeDraftArtifact,
    ), memoryFitContext, {
      resolveProjectorSizeBytes: (variant) => resolveVariantProjectorMemoryFitSizeBytes({
        entries: siblings,
        repoId,
        hfRevision: item.sha ?? undefined,
        ownerModelId: repoId,
        variant,
      }),
      resolveSpeculativeDraftSizeBytes: (variant) => resolveMtpDraftSizeForConfig(
        variant.speculativeDecoding,
        speculativeDraftArtifact,
      ),
    });
    const ggufSibling = rankedGgufSiblings[0];
    if (!ggufSibling) {
      if (!hasOnlyCompanionSiblings && probeCandidate) {
        results.push(probeCandidate);
      }
      continue;
    }

    const selectedEntrySize = getFileSize(ggufSibling);
    const ambiguousSummary = siblings.some(makesSummaryAmbiguous);
    const size = selectedEntrySize ?? (ambiguousSummary ? null : item.gguf?.total ?? null);
    const metadataTrust = typeof selectedEntrySize === 'number' && Number.isFinite(selectedEntrySize) && selectedEntrySize > 0
      ? 'trusted_remote' as const
      : !ambiguousSummary && typeof item.gguf?.total === 'number' && Number.isFinite(item.gguf.total) && item.gguf.total > 0
        ? 'inferred' as const
        : undefined;
    const maxContextTokens = resolveSummaryMaxContextTokens(item);
    const slidingWindowTokens = resolveLargestContextTokenValue([
      item.cardData?.sliding_window,
      item.config?.sliding_window,
      item.config?.text_config?.sliding_window,
    ]);
    const gguf = {
      // A repository summary does not identify a particular file in a mixed repository.
      ...(rankedGgufSiblings.length === 1 && !ambiguousSummary ? getSingleFileDeclaration(item) : undefined),
      ...(typeof size === 'number' && Number.isFinite(size) && size > 0 ? { totalBytes: Math.round(size) } : {}),
      ...(typeof item.gguf?.context_length === 'number' && Number.isFinite(item.gguf.context_length) && item.gguf.context_length > 0
        ? { contextLengthTokens: Math.round(item.gguf.context_length) }
        : {}),
      ...(typeof item.gguf?.architecture === 'string' && item.gguf.architecture.trim().length > 0
        ? { architecture: item.gguf.architecture.trim() }
        : {}),
      ...(typeof item.gguf?.size_label === 'string' && item.gguf.size_label.trim().length > 0
        ? { sizeLabel: item.gguf.size_label.trim() }
        : {}),
      ...(typeof slidingWindowTokens === 'number' && Number.isFinite(slidingWindowTokens) && slidingWindowTokens > 0
        ? { slidingWindowTokens }
        : {}),
    };
    const fileName = getFileName(ggufSibling) || 'model.gguf';
    const projectorCandidates = buildProjectorCandidatesFromEntries(siblings, {
      repoId,
      hfRevision,
      ownerModelId: repoId,
      ownerFileName: fileName,
    });
    const speculativeDecoding = resolveSelectedSpeculativeDecoding(variants, fileName);
    const speculativeDraftSizeBytes = resolveMtpDraftSizeForConfig(
      speculativeDecoding,
      speculativeDraftArtifact,
    );
    const resolvedMemoryFit = resolveMemoryFitSummary(
      { size, metadataTrust },
      memoryFitContext,
      {
        projectorSizeBytes: getProjectorMemoryFitSizeBytes(projectorCandidates),
        speculativeDraftSizeBytes,
        hasUnknownSizeSpeculativeDraft: speculativeDraftSizeBytes === null,
      },
    );
    const fitsInRam = resolvedMemoryFit?.fitsInRam ?? null;
    const lastModifiedAt = parseHuggingFaceLastModifiedAt(item.lastModified);
    const inputCapabilityMetadata = getInputCapabilityMetadataPatch({
      item,
      entries: siblings,
      detectedAt: lastModifiedAt,
    });
    const visionMetadata = getVisionMetadataPatch({
      item,
      inputCapabilities: inputCapabilityMetadata.inputCapabilities,
      projectorCandidates,
      source: 'catalog_metadata',
    });
    const requiresAuth = Boolean(item.gated) || item.private === true;
    const requiresTreeProbe = shouldRevalidateCatalogSummarySelection(ggufSibling);
    const accessState = resolveDetailAccessState(requiresAuth, authToken);
    const downloadUrl = buildHuggingFaceResolveUrl(repoId, fileName, hfRevision);
    const artifactMetadata = buildArtifactMetadataPatch({
      id: repoId,
      downloadUrl,
      hfRevision,
      chatModalities: visionMetadata.chatModalities,
      inputCapabilities: inputCapabilityMetadata.inputCapabilities,
      projectorCandidates,
      resolvedFileName: fileName,
      sha256: getFileSha(ggufSibling),
      size,
      speculativeDraftArtifact,
    });
    const runtimeArtifacts = artifactMetadata.artifacts?.map((artifact) => ({
      ...artifact,
      requiredFor: [...artifact.requiredFor].sort(),
    }));
    // These values are built from the validated HF response above. The full
    // persisted-model normalizer is intentionally reserved for disk/cache
    // boundaries; running its migration and projector-repair passes here made
    // a 20-card cold catalog render block the JS thread for more than 10s.
    results.push({
      roleEvidence: inferModelRoleEvidence({
        id: repoId, downloadUrl, hfRevision, resolvedFileName: fileName,
        sha256: getFileSha(ggufSibling), size, gguf,
      }, item),
      id: repoId,
      name: getShortModelLabel(repoId) || repoId,
      author: item.author || repoId.split('/')[0],
      size,
      downloadUrl,
      hfRevision,
      resolvedFileName: fileName,
      lastModifiedAt,
      fitsInRam,
      memoryFitDecision: resolvedMemoryFit?.decision,
      memoryFitConfidence: resolvedMemoryFit?.confidence,
      metadataTrust,
      gguf: Object.keys(gguf).length > 0 ? gguf : undefined,
      accessState,
      isGated: Boolean(item.gated),
      isPrivate: item.private === true,
      requiresTreeProbe,
      lifecycleStatus: LifecycleStatus.AVAILABLE,
      downloadProgress: 0,
      sha256: getFileSha(ggufSibling),
      maxContextTokens,
      parameterSizeLabel: undefined,
      downloads: item.downloads ?? null,
      likes: item.likes ?? null,
      variants,
      activeVariantId: fileName,
      ...(speculativeDecoding ? { speculativeDecoding } : {}),
      ...visionMetadata,
      ...inputCapabilityMetadata,
      artifacts: runtimeArtifacts,
    });
  }

  return results;
}

export function buildModelMetadataFromPayload(
  payload: HuggingFaceModelSummary,
  memoryFitContext: MemoryFitContext,
  authToken: string | null,
  fallbackModel: ModelMetadata,
  payloadMaxContextTokens?: number,
): ModelMetadata {
  const repoId = payload.id || payload.modelId || fallbackModel.id;
  const hfRevision = payload.sha ?? fallbackModel.hfRevision;
  const payloadRevision = payload.sha?.trim();
  const fallbackRevision = fallbackModel.hfRevision?.trim();
  const canPreserveFallbackSpeculativeDecoding = !payloadRevision
    || !fallbackRevision
    || payloadRevision === fallbackRevision;
  const siblings = payload.siblings ?? [];
  const speculativeDraftArtifact = buildMtpDraftArtifactFromEntries(siblings, {
    repoId,
    hfRevision,
  });
  const rankedGgufSiblings = rankCatalogGgufEntries(siblings);
  const ambiguousSummary = siblings.some(makesSummaryAmbiguous);
  if (!rankedGgufSiblings.length && ambiguousSummary && hasOnlyCompanionsOrSplitParts(siblings)
    && !fallbackModel.localPath && fallbackModel.lifecycleStatus === LifecycleStatus.AVAILABLE) {
    // A stale detail snapshot must not reintroduce a file the repository no longer offers.
    return normalizePersistedModelMetadata({
      ...fallbackModel, id: repoId, hfRevision, size: null, fitsInRam: null,
      isGated: Boolean(payload.gated), isPrivate: payload.private === true,
      accessState: resolveDetailAccessState(Boolean(payload.gated) || payload.private === true, authToken),
      resolvedFileName: undefined, activeVariantId: undefined, variants: undefined,
      downloadUrl: buildHuggingFaceResolveUrl(repoId, 'model.gguf', hfRevision),
      metadataTrust: undefined, sha256: undefined, gguf: undefined,
      maxContextTokens: undefined, hasVerifiedContextWindow: false, capabilitySnapshot: undefined,
      roleEvidence: undefined, decisionOnly: undefined, multimodalReadiness: undefined,
      artifacts: undefined, speculativeDecoding: undefined, requiresTreeProbe: true,
      allowUnknownSizeDownload: false, projectorCandidates: undefined, selectedProjectorId: undefined,
    });
  }
  const variants = attachMemoryFitToVariants(attachSpeculativeDecodingToVariants(
    buildCatalogModelVariantsFromRankedEntries(rankedGgufSiblings, {
      limit: CATALOG_SEARCH_VARIANT_LIMIT,
      includeFileNames: [fallbackModel.resolvedFileName, fallbackModel.activeVariantId],
      includeVariantIds: [fallbackModel.activeVariantId],
    }),
    payload,
    speculativeDraftArtifact,
    canPreserveFallbackSpeculativeDecoding ? fallbackModel.speculativeDecoding : undefined,
  ), memoryFitContext, {
    resolveProjectorSizeBytes: (variant) => resolveVariantProjectorMemoryFitSizeBytes({
      entries: siblings,
      repoId,
      hfRevision,
      ownerModelId: repoId,
      variant,
    }),
    resolveSpeculativeDraftSizeBytes: (variant) => resolveMtpDraftSizeForConfig(
      variant.speculativeDecoding,
      speculativeDraftArtifact,
    ),
  });
  const fallbackSelectedEntry = fallbackModel.resolvedFileName
    ? rankedGgufSiblings.find((entry) => getFileName(entry) === fallbackModel.resolvedFileName)
    : undefined;
  const selectedEntry = fallbackSelectedEntry ?? rankedGgufSiblings[0];
  const selectedEntrySize = getFileSize(selectedEntry);
  const selectedEntrySha256 = selectedEntry ? getFileSha(selectedEntry) : undefined;
  const selectedEntryFileName = selectedEntry ? getFileName(selectedEntry) : undefined;
  const projectorCandidates = buildProjectorCandidatesFromEntries(siblings, {
    repoId,
    hfRevision,
    ownerModelId: repoId,
    ownerFileName: selectedEntryFileName ?? fallbackModel.resolvedFileName,
  });
  const inputCapabilityMetadata = getInputCapabilityMetadataPatch({
    item: payload,
    entries: siblings,
    detectedAt: parseHuggingFaceLastModifiedAt(payload.lastModified),
  });
  const visionMetadata = getVisionMetadataPatch({
    item: payload,
    inputCapabilities: inputCapabilityMetadata.inputCapabilities,
    projectorCandidates,
    source: 'catalog_metadata',
  });
  const fallbackSha256 = normalizeSha256Digest(fallbackModel.sha256);
  const fallbackShaCompatibility = resolveVerifiedLocalShaCompatibility(fallbackModel, selectedEntry
    ? {
      sha256: selectedEntrySha256,
      resolvedFileName: selectedEntryFileName,
      size: selectedEntrySize,
    }
    : {});
  const shouldPreserveFallbackVerifiedLocal = fallbackShaCompatibility.canUseLocalVerifiedMetadata;
  const replacingCompanion = selectedEntryFileName !== undefined
    && selectedEntryFileName !== fallbackModel.resolvedFileName && hasNonStandaloneGgufSelection(fallbackModel);
  const canUseFallbackVerifiedDerivedMetadata = !replacingCompanion
    && !fallbackShaCompatibility.shouldResetLocalDownloadState
    && (fallbackModel.metadataTrust !== 'verified_local' || shouldPreserveFallbackVerifiedLocal);
  const localDownloadStatePatch = getCompatibleLocalDownloadStatePatch(fallbackModel, fallbackShaCompatibility);
  const fallbackMetadataTrust = canUseFallbackVerifiedDerivedMetadata
    ? fallbackModel.metadataTrust
    : undefined;
  const resolvedFileName = selectedEntryFileName ?? fallbackModel.resolvedFileName;
  const remotePayloadSize = selectedEntrySize ?? (ambiguousSummary ? undefined : payload.gguf?.total);
  const size = shouldPreserveFallbackVerifiedLocal
    ? fallbackModel.size ?? remotePayloadSize ?? null
    : remotePayloadSize ?? (canUseFallbackVerifiedDerivedMetadata ? fallbackModel.size : null);
  const downloadUrl = resolvedFileName
    ? buildHuggingFaceResolveUrl(repoId, resolvedFileName, hfRevision)
    : fallbackModel.downloadUrl;
  const sha256 = selectedEntry
    ? selectedEntrySha256 ?? (shouldPreserveFallbackVerifiedLocal ? fallbackShaCompatibility.localVerifiedSha256 : undefined)
    : canUseFallbackVerifiedDerivedMetadata ? fallbackSha256 : undefined;
  const fileIdentity = { id: repoId, downloadUrl, hfRevision, resolvedFileName, sha256, size };
  // Raw GGUF declarations describe the previous bytes too. Dropping only their
  // derived evidence would let normalization recreate them for a new revision.
  const canPreserveFallbackGguf = canUseFallbackVerifiedDerivedMetadata
    && getModelFileIdentity(fileIdentity) === getModelFileIdentity(fallbackModel)
    && !hasStaleModelGgufRoleEvidence(fallbackModel.roleEvidence, fileIdentity);
  const fallbackGguf = canPreserveFallbackGguf
    ? fallbackModel.gguf : withoutModelGgufRoleMetadata(fallbackModel.gguf);
  const metadataTrustFromPayload = shouldPreserveFallbackVerifiedLocal
    ? 'verified_local' as const
    : typeof selectedEntrySize === 'number' && Number.isFinite(selectedEntrySize) && selectedEntrySize > 0
      ? 'trusted_remote' as const
      : !ambiguousSummary && typeof payload.gguf?.total === 'number' && Number.isFinite(payload.gguf.total) && payload.gguf.total > 0
        ? 'inferred' as const
        : fallbackMetadataTrust;
  const slidingWindowTokens = resolveLargestContextTokenValue([
    payload.cardData?.sliding_window,
    payload.config?.sliding_window,
    payload.config?.text_config?.sliding_window,
  ]);
  const ggufFromPayload = {
    ...(rankedGgufSiblings.length === 1 && !ambiguousSummary ? getSingleFileDeclaration(payload) : undefined),
    ...(typeof size === 'number' && Number.isFinite(size) && size > 0 ? { totalBytes: Math.round(size) } : {}),
    ...(typeof payload.gguf?.context_length === 'number' && Number.isFinite(payload.gguf.context_length) && payload.gguf.context_length > 0
      ? { contextLengthTokens: Math.round(payload.gguf.context_length) }
      : {}),
    ...(typeof payload.gguf?.architecture === 'string' && payload.gguf.architecture.trim().length > 0
      ? { architecture: payload.gguf.architecture.trim() }
      : {}),
    ...(typeof payload.gguf?.size_label === 'string' && payload.gguf.size_label.trim().length > 0
      ? { sizeLabel: payload.gguf.size_label.trim() }
      : {}),
    ...(typeof slidingWindowTokens === 'number' && Number.isFinite(slidingWindowTokens) && slidingWindowTokens > 0
      ? { slidingWindowTokens }
      : {}),
  };
  const gguf = Object.keys(ggufFromPayload).length > 0
    ? shouldPreserveFallbackVerifiedLocal
      ? {
        ...ggufFromPayload,
        ...(fallbackGguf ?? {}),
      }
      : {
        ...(canUseFallbackVerifiedDerivedMetadata ? (fallbackGguf ?? {}) : {}),
        ...ggufFromPayload,
      }
    : canUseFallbackVerifiedDerivedMetadata ? fallbackGguf : undefined;
  const speculativeDecoding = resolveSelectedSpeculativeDecoding(
    variants,
    resolvedFileName ?? fallbackModel.activeVariantId,
    canPreserveFallbackSpeculativeDecoding ? fallbackModel.speculativeDecoding : undefined,
  );
  const effectiveSpeculativeDraftArtifact = speculativeDraftArtifact
    ?? (canPreserveFallbackSpeculativeDecoding ? fallbackModel.artifacts?.find((artifact) => (
      artifact.kind === 'speculative_draft'
      && artifact.id === speculativeDecoding?.draftArtifactId
      && !isUnsupportedMtpDraft(artifact)
    )) : undefined);
  const speculativeDraftSizeBytes = resolveMtpDraftSizeForConfig(
    speculativeDecoding,
    effectiveSpeculativeDraftArtifact,
  );
  const resolvedMemoryFit = resolveMemoryFitSummary(
    { size, metadataTrust: metadataTrustFromPayload },
    memoryFitContext,
    {
      projectorSizeBytes: getProjectorMemoryFitSizeBytes(projectorCandidates, fallbackModel.selectedProjectorId),
      speculativeDraftSizeBytes,
      hasUnknownSizeSpeculativeDraft: speculativeDraftSizeBytes === null,
    },
  );
  const fitsInRam = resolvedMemoryFit?.fitsInRam ?? (canUseFallbackVerifiedDerivedMetadata ? fallbackModel.fitsInRam : null);
  const memoryFitDecision = resolvedMemoryFit?.decision ?? (canUseFallbackVerifiedDerivedMetadata ? fallbackModel.memoryFitDecision : undefined);
  const memoryFitConfidence = resolvedMemoryFit?.confidence ?? (canUseFallbackVerifiedDerivedMetadata ? fallbackModel.memoryFitConfidence : undefined);
  const lastModifiedAt = parseHuggingFaceLastModifiedAt(payload.lastModified) ?? fallbackModel.lastModifiedAt;
  const requiresAuth = Boolean(payload.gated) || payload.private === true;
  const requiresTreeProbe = selectedEntry
    ? selectedEntrySize === null
    : fallbackModel.requiresTreeProbe === true;
  const artifactMetadata = buildArtifactMetadataPatch({
    id: repoId,
    downloadUrl,
    hfRevision,
    chatModalities: visionMetadata.chatModalities,
    inputCapabilities: inputCapabilityMetadata.inputCapabilities,
    lifecycleStatus: localDownloadStatePatch.lifecycleStatus ?? fallbackModel.lifecycleStatus,
    localPath: localDownloadStatePatch.localPath ?? fallbackModel.localPath,
    projectorCandidates,
    resolvedFileName,
    selectedProjectorId: fallbackModel.selectedProjectorId,
    sha256,
    size,
    speculativeDraftArtifact,
    persistedArtifacts: canPreserveFallbackSpeculativeDecoding
      ? fallbackModel.artifacts
      : undefined,
  });
  return normalizePersistedModelMetadata({
    ...fallbackModel,
    ...localDownloadStatePatch,
    decisionOnly: canPreserveFallbackGguf ? fallbackModel.decisionOnly : undefined,
    roleEvidence: mergeModelRoleEvidence(
      inferModelRoleEvidence({ ...fileIdentity, gguf }, payload),
      filterModelRoleEvidenceForFile(fallbackModel.roleEvidence, fileIdentity),
    ),
    id: repoId,
    name: getShortModelLabel(repoId) || repoId,
    author: payload.author || repoId.split('/')[0],
    size,
    downloadUrl,
    hfRevision,
    resolvedFileName,
    lastModifiedAt,
    fitsInRam,
    memoryFitDecision,
    memoryFitConfidence,
    metadataTrust: metadataTrustFromPayload,
    gguf,
    accessState: resolveDetailAccessState(requiresAuth, authToken),
    isGated: Boolean(payload.gated),
    isPrivate: payload.private === true,
    requiresTreeProbe,
    parameterSizeLabel: resolveStringMetadata(fallbackModel.parameterSizeLabel, payload.gguf?.size_label),
    sha256,
    downloadIntegrity: fallbackShaCompatibility.canPreserveDownloadIntegrity
      ? fallbackModel.downloadIntegrity
      : undefined,
    maxContextTokens: shouldPreserveFallbackVerifiedLocal
      ? fallbackModel.maxContextTokens ?? payloadMaxContextTokens
      : payloadMaxContextTokens ?? (canUseFallbackVerifiedDerivedMetadata ? fallbackModel.maxContextTokens : undefined),
    hasVerifiedContextWindow: canUseFallbackVerifiedDerivedMetadata && fallbackModel.hasVerifiedContextWindow === true,
    modelType: payload.config?.model_type ?? payload.cardData?.model_type ?? fallbackModel.modelType,
    architectures: payload.config?.architectures ?? fallbackModel.architectures,
    baseModels: resolveStringArrayMetadata(fallbackModel.baseModels, payload.cardData?.base_model),
    license: resolveStringMetadata(fallbackModel.license, payload.cardData?.license),
    languages: resolveStringArrayMetadata(fallbackModel.languages, payload.cardData?.language),
    datasets: resolveStringArrayMetadata(fallbackModel.datasets, payload.cardData?.datasets),
    quantizedBy: resolveStringMetadata(fallbackModel.quantizedBy, payload.cardData?.quantized_by),
    modelCreator: resolveStringMetadata(fallbackModel.modelCreator, payload.cardData?.model_creator),
    downloads: payload.downloads ?? fallbackModel.downloads ?? null,
    likes: payload.likes ?? fallbackModel.likes ?? null,
    tags: payload.tags ?? fallbackModel.tags,
    variants: variants.length > 0 ? variants : fallbackModel.variants,
    activeVariantId: resolvedFileName ?? fallbackModel.activeVariantId,
    ...(speculativeDecoding ? { speculativeDecoding } : { speculativeDecoding: undefined }),
    ...visionMetadata,
    ...inputCapabilityMetadata,
    ...artifactMetadata,
  });
}
