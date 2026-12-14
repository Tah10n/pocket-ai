import type { ProjectorArtifact } from '../types/multimodal';
import type { ModelArtifactMetadata, ModelMetadata, ModelVariant } from '../types/models';
import { getActiveModelVariantKeys, resolveActiveModelVariant } from './activeModelVariant';
import {
  filterProjectorCandidatesForEffectiveActiveVariant,
  getEffectiveActiveVariantProjectorCandidates,
  remapProjectorIdToEffectiveCandidate,
} from './modelCapabilities';
import { mergeProjectorCandidatesWithRuntimeStateAndIdMap } from './projectorRuntimeState';
import { getSelectedMtpDraftArtifact } from './modelSpeculativeDecoding';
import { getAllModelProjectorCandidates } from './effectiveProjectorState';
import { isValidLocalFileName } from './safeFilePath';

type ProjectorArtifactSizeIdentity = Pick<ProjectorArtifact, 'size'> & Partial<Pick<ProjectorArtifact, 'id' | 'localPath'>>;
type ProjectorArtifactDisplayIdentity = ProjectorArtifactSizeIdentity & Partial<Pick<ProjectorArtifact, 'ownerVariantId'>>;
type ModelDisplayArtifactSizeInput = Pick<ModelMetadata, 'size' | 'projectorCandidates' | 'selectedProjectorId'> & Partial<Pick<
  ModelMetadata,
  | 'activeVariantId'
  | 'artifacts'
  | 'chatModalities'
  | 'id'
  | 'lifecycleStatus'
  | 'localPath'
  | 'resolvedFileName'
  | 'speculativeDecoding'
  | 'variants'
>>;
type ModelDisplayProjectorCandidatesResult = {
  candidates: ModelMetadata['projectorCandidates'];
  runtimeToDisplayProjectorIds: Map<string, string>;
};
type ModelDisplayProjectorCacheEntry = {
  modelId: ModelDisplayArtifactSizeInput['id'];
  activeVariantId: ModelDisplayArtifactSizeInput['activeVariantId'];
  resolvedFileName: ModelDisplayArtifactSizeInput['resolvedFileName'];
  variants: ModelDisplayArtifactSizeInput['variants'];
  projectorCandidates: ModelDisplayArtifactSizeInput['projectorCandidates'];
  artifacts: ModelDisplayArtifactSizeInput['artifacts'];
  chatModalities: ModelDisplayArtifactSizeInput['chatModalities'];
  defaultResolution?: ModelDisplayProjectorCandidatesResult;
  explicitResolutions: WeakMap<
    NonNullable<ModelMetadata['projectorCandidates']>,
    ModelDisplayProjectorCandidatesResult
  >;
};

const modelDisplayProjectorCache = new WeakMap<object, ModelDisplayProjectorCacheEntry>();

export const DECIMAL_GIGABYTE = 1000 * 1000 * 1000;
export const UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES = DECIMAL_GIGABYTE;
export const UNKNOWN_SPECULATIVE_DRAFT_MEMORY_FIT_FALLBACK_BYTES = DECIMAL_GIGABYTE;

export function normalizePositiveByteSize(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;
}

const DEVICE_UNITS = {
  en: ['B', 'KB', 'MB', 'GB', 'TB'],
  ru: ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'],
} as const;

export function formatDeviceBytes(
  value: number,
  language?: string,
  style: 'capacity' | 'compact' = 'capacity',
): string {
  if (!Number.isFinite(value) || value < 0) return '—';
  const ru = /^ru(?:[-_]|$)/i.test(language ?? '');
  const units = ru ? DEVICE_UNITS.ru : DEVICE_UNITS.en;
  if (value === 0) return `0 ${units[2]}`;
  let amount = value;
  let index = 0;
  while (amount >= 1000 && index < units.length - 1) {
    amount /= 1000;
    index += 1;
  }
  const precision = index > 0 && (amount < 10 || (style === 'capacity' && index >= 3)) ? 1 : 0;
  const label = amount.toFixed(precision);
  return `${ru ? label.replace('.', ',') : label} ${units[index]}`;
}

export function formatModelFileSize(
  value: number | null | undefined,
  unknownLabel: string,
  language?: string,
): string {
  const normalizedValue = normalizePositiveByteSize(value);
  if (normalizedValue === null) {
    return unknownLabel;
  }

  if (normalizedValue < DECIMAL_GIGABYTE) {
    return formatDeviceBytes(normalizedValue, language);
  }

  const ru = /^ru(?:[-_]|$)/i.test(language ?? '');
  const valueLabel = (normalizedValue / DECIMAL_GIGABYTE).toFixed(2);
  return ru ? `${valueLabel.replace('.', ',')} ГБ` : `${valueLabel} GB`;
}

/** Only reuse a resolved size for the same file, as in applyModelVariantSelection. */
export function getModelDisplayFileSizeBytes(
  model: Pick<ModelMetadata, 'size' | 'resolvedFileName'>,
  activeVariant: Pick<ModelVariant, 'size' | 'fileName'> | undefined,
): number | null {
  const canUseResolvedSize = !activeVariant || activeVariant.fileName === model.resolvedFileName;
  return normalizePositiveByteSize(activeVariant?.size ?? (canUseResolvedSize ? model.size : null));
}

/** Keep the GGUF amount comparable with the picker even when a companion is selected. */
export function formatModelSizeBreakdown(
  fileBytes: number | null | undefined,
  totalBytes: number | null,
  unknownLabel: string,
  language?: string,
) {
  const file = normalizePositiveByteSize(fileBytes);
  const total = normalizePositiveByteSize(totalBytes);
  return {
    fileLabel: formatModelFileSize(file, unknownLabel, language),
    combinedLabel: file !== null && total !== null && total > file
      ? formatModelFileSize(total, unknownLabel, language)
      : null,
  };
}

export function isStoredProjectorArtifact(
  projector: Pick<ProjectorArtifact, 'lifecycleStatus'>,
): boolean {
  return projector.lifecycleStatus === 'downloaded' || projector.lifecycleStatus === 'active';
}

export function hasTrackableProjectorLocalFile(
  projector: Pick<ProjectorArtifact, 'lifecycleStatus' | 'localPath'>,
): boolean {
  return (
    typeof projector.localPath === 'string'
    && projector.localPath.trim().length > 0
    && (
      projector.lifecycleStatus === 'downloaded'
      || projector.lifecycleStatus === 'active'
      || projector.lifecycleStatus === 'queued'
      || projector.lifecycleStatus === 'downloading'
      || projector.lifecycleStatus === 'paused'
      || projector.lifecycleStatus === 'failed'
    )
  );
}

function getProjectorArtifactIdentity(projector: Partial<Pick<ProjectorArtifact, 'id' | 'localPath'>>, fallbackIndex: number): string {
  return typeof projector.localPath === 'string' && projector.localPath.trim().length > 0
    ? `path:${projector.localPath.trim()}`
    : `id:${projector.id ?? `anonymous:${fallbackIndex}`}`;
}

function sumUniqueProjectorArtifactSizes(
  projectors: readonly ProjectorArtifactSizeIdentity[],
  options: { includeUnknownSizeFallback?: boolean } = {},
): number {
  const seen = new Set<string>();
  return projectors.reduce((sum, projector, index) => {
    const identity = getProjectorArtifactIdentity(projector, index);
    if (seen.has(identity)) {
      return sum;
    }

    seen.add(identity);
    const size = normalizePositiveByteSize(projector.size);
    if (size === null) {
      return options.includeUnknownSizeFallback === true
        ? sum + UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES
        : sum;
    }

    return sum + size;
  }, 0);
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function getVariantIdentityKeys(
  model: ModelDisplayArtifactSizeInput,
): Set<string> {
  return new Set(getActiveModelVariantKeys(model));
}

function isProjectorCompatibleWithVariant(
  projector: ProjectorArtifactDisplayIdentity,
  activeVariantKeys: Set<string>,
): boolean {
  const ownerVariantId = normalizeOptionalString(projector.ownerVariantId);
  return ownerVariantId === null || activeVariantKeys.size === 0 || activeVariantKeys.has(ownerVariantId);
}

function filterProjectorsForActiveVariant(
  candidates: ModelMetadata['projectorCandidates'],
  model: ModelDisplayArtifactSizeInput,
  activeVariant: ModelVariant | undefined,
): ModelMetadata['projectorCandidates'] {
  if (!activeVariant || !candidates || candidates.length === 0) {
    return candidates;
  }

  const activeVariantKeys = getVariantIdentityKeys(model);
  return candidates.filter((projector) => isProjectorCompatibleWithVariant(projector, activeVariantKeys));
}

function filterDisplayProjectorsForEffectiveModality(
  candidates: ModelMetadata['projectorCandidates'],
  model: ModelDisplayArtifactSizeInput,
): ModelMetadata['projectorCandidates'] {
  if (!candidates?.length) {
    return undefined;
  }

  const filtered = filterProjectorCandidatesForEffectiveActiveVariant(model, candidates);
  return filtered.length > 0 ? filtered : undefined;
}

function resolveModelDisplayProjectorCandidatesUncached(
  model: ModelDisplayArtifactSizeInput,
  projectorCandidates?: ModelMetadata['projectorCandidates'],
): ModelDisplayProjectorCandidatesResult {
  const activeVariant = resolveActiveModelVariant(model);
  const emptyIdMap = new Map<string, string>();

  if (projectorCandidates) {
    const mergedProjectorIds = activeVariant && model.projectorCandidates?.length
      ? mergeProjectorCandidatesWithRuntimeStateAndIdMap(
        projectorCandidates,
        model.projectorCandidates,
        { activeVariantIds: getVariantIdentityKeys(model) },
      ).runtimeToNextProjectorIds
      : emptyIdMap;

    return {
      candidates: filterDisplayProjectorsForEffectiveModality(
        filterProjectorsForActiveVariant(projectorCandidates, model, activeVariant),
        model,
      ),
      runtimeToDisplayProjectorIds: mergedProjectorIds,
    };
  }

  if (activeVariant?.projectorCandidates?.length) {
    const mergedProjectors = mergeProjectorCandidatesWithRuntimeStateAndIdMap(
      activeVariant.projectorCandidates,
      model.projectorCandidates,
      { activeVariantIds: getVariantIdentityKeys(model) },
    );
    const effectiveCandidates = getEffectiveActiveVariantProjectorCandidates(model);

    return {
      // The effective set can contain both variant-owned projectors and
      // independently compatible model-wide projectors. The merge above is
      // still needed for runtime-id remapping, but its candidate list contains
      // only the variant-owned side and would hide a valid model-wide choice.
      candidates: effectiveCandidates.length > 0 ? effectiveCandidates : undefined,
      runtimeToDisplayProjectorIds: mergedProjectors.runtimeToNextProjectorIds,
    };
  }

  return {
    candidates: filterDisplayProjectorsForEffectiveModality(
      filterProjectorsForActiveVariant(model.projectorCandidates, model, activeVariant),
      model,
    ),
    runtimeToDisplayProjectorIds: emptyIdMap,
  };
}

function getModelDisplayProjectorCacheEntry(
  model: ModelDisplayArtifactSizeInput,
): ModelDisplayProjectorCacheEntry {
  const cached = modelDisplayProjectorCache.get(model);
  if (
    cached
    && cached.modelId === model.id
    && cached.activeVariantId === model.activeVariantId
    && cached.resolvedFileName === model.resolvedFileName
    && cached.variants === model.variants
    && cached.projectorCandidates === model.projectorCandidates
    && cached.artifacts === model.artifacts
    && cached.chatModalities === model.chatModalities
  ) {
    return cached;
  }

  const entry: ModelDisplayProjectorCacheEntry = {
    modelId: model.id,
    activeVariantId: model.activeVariantId,
    resolvedFileName: model.resolvedFileName,
    variants: model.variants,
    projectorCandidates: model.projectorCandidates,
    artifacts: model.artifacts,
    chatModalities: model.chatModalities,
    explicitResolutions: new WeakMap(),
  };
  modelDisplayProjectorCache.set(model, entry);
  return entry;
}

function resolveModelDisplayProjectorCandidates(
  model: ModelDisplayArtifactSizeInput,
  projectorCandidates?: ModelMetadata['projectorCandidates'],
): ModelDisplayProjectorCandidatesResult {
  const cache = getModelDisplayProjectorCacheEntry(model);
  if (projectorCandidates) {
    if (cache.defaultResolution?.candidates === projectorCandidates) {
      return cache.defaultResolution;
    }
    const cached = cache.explicitResolutions.get(projectorCandidates);
    if (cached) {
      return cached;
    }
  } else if (cache.defaultResolution) {
    return cache.defaultResolution;
  }

  const resolution = resolveModelDisplayProjectorCandidatesUncached(model, projectorCandidates);
  if (projectorCandidates) {
    cache.explicitResolutions.set(projectorCandidates, resolution);
  } else {
    cache.defaultResolution = resolution;
  }
  return resolution;
}

export function getModelDisplayProjectorCandidates(
  model: ModelDisplayArtifactSizeInput,
  projectorCandidates?: ModelMetadata['projectorCandidates'],
): ModelMetadata['projectorCandidates'] {
  return resolveModelDisplayProjectorCandidates(model, projectorCandidates).candidates;
}

function resolveDisplaySelectedProjectorId(
  model: ModelDisplayArtifactSizeInput,
  candidates: ModelMetadata['projectorCandidates'],
  selectedProjectorId?: string,
  runtimeToDisplayProjectorIds: Map<string, string> = new Map(),
): string | undefined {
  const effectiveCandidates = candidates ?? [];
  const resolveCanonicalSelection = (projectorId: string): string => (
    runtimeToDisplayProjectorIds.get(projectorId)
    ?? remapProjectorIdToEffectiveCandidate(model, projectorId, effectiveCandidates)
    ?? projectorId
  );
  const activeVariant = resolveActiveModelVariant(model);
  if (!activeVariant) {
    const normalizedSelectedProjectorId = normalizeOptionalString(selectedProjectorId ?? model.selectedProjectorId);
    return normalizedSelectedProjectorId
      ? resolveCanonicalSelection(normalizedSelectedProjectorId)
      : undefined;
  }

  const activeVariantSelectedProjectorId = normalizeOptionalString(activeVariant.selectedProjectorId);
  const activeVariantKeys = getVariantIdentityKeys(model);
  if (activeVariantSelectedProjectorId !== null) {
    const effectiveActiveVariantSelectedProjectorId = resolveCanonicalSelection(activeVariantSelectedProjectorId);
    const activeVariantSelectedProjector = candidates?.find(
      (projector) => projector.id === effectiveActiveVariantSelectedProjectorId,
    );
    if (
      activeVariantSelectedProjector
      && isProjectorCompatibleWithVariant(activeVariantSelectedProjector, activeVariantKeys)
    ) {
      return effectiveActiveVariantSelectedProjectorId;
    }
  }

  const normalizedRuntimeSelectedProjectorId = normalizeOptionalString(selectedProjectorId ?? model.selectedProjectorId);
  if (normalizedRuntimeSelectedProjectorId === null) {
    return undefined;
  }

  const normalizedSelectedProjectorId = resolveCanonicalSelection(normalizedRuntimeSelectedProjectorId);
  const selectedProjector = candidates?.find((projector) => projector.id === normalizedSelectedProjectorId);
  return selectedProjector && isProjectorCompatibleWithVariant(selectedProjector, activeVariantKeys)
    ? normalizedSelectedProjectorId
    : undefined;
}

export function getModelDisplaySelectedProjectorId(
  model: ModelDisplayArtifactSizeInput,
  projectorCandidates?: ModelMetadata['projectorCandidates'],
): ModelMetadata['selectedProjectorId'] {
  const displayProjectors = resolveModelDisplayProjectorCandidates(model, projectorCandidates);
  return resolveDisplaySelectedProjectorId(
    model,
    displayProjectors.candidates,
    undefined,
    displayProjectors.runtimeToDisplayProjectorIds,
  );
}

export function getProjectorArtifactsSizeBytes(
  projectors: readonly Pick<ProjectorArtifact, 'size'>[] | null | undefined,
): number {
  return (projectors ?? []).reduce(
    (sum, projector) => sum + (normalizePositiveByteSize(projector.size) ?? 0),
    0,
  );
}

export function getStoredProjectorArtifactsSizeBytes(
  projectors: readonly (ProjectorArtifactSizeIdentity & Pick<ProjectorArtifact, 'lifecycleStatus'>)[] | null | undefined,
): number {
  return sumUniqueProjectorArtifactSizes((projectors ?? []).filter(isStoredProjectorArtifact));
}

export function getStoredProjectorMemoryFitSizeBytes(
  projectors: readonly (ProjectorArtifactSizeIdentity & Pick<ProjectorArtifact, 'lifecycleStatus'>)[] | null | undefined,
): number {
  return sumUniqueProjectorArtifactSizes((projectors ?? []).filter(isStoredProjectorArtifact), {
    includeUnknownSizeFallback: true,
  });
}

export function getProjectorMemoryFitSizeBytes(
  projectors: readonly (ProjectorArtifactSizeIdentity & Pick<ProjectorArtifact, 'lifecycleStatus' | 'matchStatus'>)[] | null | undefined,
  selectedProjectorId?: string,
  options: { includeUnknownSizeFallback?: boolean } = { includeUnknownSizeFallback: true },
): number {
  const candidates = projectors ?? [];
  const normalizedSelectedProjectorId = typeof selectedProjectorId === 'string' && selectedProjectorId.trim().length > 0
    ? selectedProjectorId.trim()
    : undefined;
  const selectedProjector = normalizedSelectedProjectorId
    ? candidates.find((projector) => projector.id === normalizedSelectedProjectorId)
    : undefined;
  if (selectedProjector) {
    return sumUniqueProjectorArtifactSizes([selectedProjector], options);
  }

  const selectedProjectors = candidates.filter((projector) => projector.matchStatus === 'user_selected');
  if (selectedProjectors.length > 0) {
    return sumUniqueProjectorArtifactSizes(selectedProjectors, options);
  }

  const storedProjectors = candidates.filter(isStoredProjectorArtifact);
  if (storedProjectors.length > 0) {
    return sumUniqueProjectorArtifactSizes(storedProjectors, options);
  }

  const matchedProjectors = candidates.filter((projector) => projector.matchStatus === 'matched');
  if (matchedProjectors.length === 1) {
    return sumUniqueProjectorArtifactSizes(matchedProjectors, options);
  }

  return 0;
}

export function hasTrackableCompanionFile(
  artifact: Pick<ModelArtifactMetadata, 'installState' | 'localPath'>,
): boolean {
  return isValidLocalFileName(artifact.localPath)
    && (artifact.installState === 'installed' || artifact.installState === 'queued' || artifact.installState === 'downloading'
      || artifact.installState === 'verifying' || artifact.installState === 'paused' || artifact.installState === 'failed');
}

/**
 * The registry knows installed file sizes. In-progress entries may still list
 * the full download size, so only a measured storage snapshot can count them.
 * Share the set across rows to count common files once in the app total.
 */
export function getModelStoredArtifactsSizeBytes(
  model: Pick<ModelMetadata, 'size' | 'localPath' | 'projectorCandidates' | 'variants' | 'artifacts'>,
  { countedFiles = new Set<string>(), partialsMeasured = false }: {
    countedFiles?: Set<string>;
    partialsMeasured?: boolean;
  } = {},
): number {
  let bytes = 0;
  const count = (size: number | null | undefined, localPath?: string, id?: string) => {
    const amount = normalizePositiveByteSize(size);
    if (amount === null) return;
    const key = isValidLocalFileName(localPath) ? `path:${localPath}` : id ? `id:${id}` : null;
    if (key) {
      if (countedFiles.has(key)) return;
      countedFiles.add(key);
    }
    bytes += amount;
  };

  count(model.size, model.localPath);
  for (const projector of getAllModelProjectorCandidates(model)) {
    if (isStoredProjectorArtifact(projector)
      || (partialsMeasured && hasTrackableProjectorLocalFile(projector) && isValidLocalFileName(projector.localPath))) {
      count(projector.size, projector.localPath, projector.id);
    }
  }
  for (const artifact of model.artifacts ?? []) {
    if (artifact.kind === 'main_model') continue;
    if (artifact.installState === 'installed' || (partialsMeasured && hasTrackableCompanionFile(artifact))) {
      count(artifact.sizeBytes, artifact.localPath, artifact.id);
    }
  }
  return bytes;
}

export function getModelStoredMemoryFitSizeBytes(
  model: ModelDisplayArtifactSizeInput,
  options: { mtpEnabledOverride?: boolean } = {},
): number | null {
  const normalizedModelSize = normalizePositiveByteSize(model.size);
  if (normalizedModelSize === null) {
    return null;
  }

  return normalizedModelSize
    + getStoredProjectorMemoryFitSizeBytes(model.projectorCandidates)
    + getSpeculativeDraftMemoryFitSizeBytes(model, {
      requireInstalled: true,
      enabledOverride: options.mtpEnabledOverride,
    });
}

export function getSpeculativeDraftMemoryFitSizeBytes(
  model: ModelDisplayArtifactSizeInput,
  options: {
    enabledOverride?: boolean;
    includeUnknownSizeFallback?: boolean;
    requireInstalled?: boolean;
  } = { includeUnknownSizeFallback: true },
): number {
  const artifact = getSelectedMtpDraftArtifact(model, options.enabledOverride);
  if (!artifact || (options.requireInstalled === true && artifact.installState !== 'installed')) {
    return 0;
  }

  return normalizePositiveByteSize(artifact.sizeBytes)
    ?? (options.includeUnknownSizeFallback !== false
      ? UNKNOWN_SPECULATIVE_DRAFT_MEMORY_FIT_FALLBACK_BYTES
      : 0);
}

export function getModelDisplayArtifactSizeBytes(
  model: ModelDisplayArtifactSizeInput,
  baseSizeBytes?: number | null,
  projectorCandidates?: ModelMetadata['projectorCandidates'],
  selectedProjectorId?: ModelMetadata['selectedProjectorId'],
  mtpEnabledOverride?: boolean,
): number | null {
  const activeVariant = resolveActiveModelVariant(model);
  const resolvedBaseSizeBytes = baseSizeBytes !== undefined
    ? baseSizeBytes
    : (activeVariant?.size ?? model.size);
  const normalizedBaseSize = normalizePositiveByteSize(
    resolvedBaseSizeBytes,
  );
  if (normalizedBaseSize === null) {
    return null;
  }

  const displayProjectors = resolveModelDisplayProjectorCandidates(model, projectorCandidates);
  const displaySelectedProjectorId = resolveDisplaySelectedProjectorId(
    model,
    displayProjectors.candidates,
    selectedProjectorId,
    displayProjectors.runtimeToDisplayProjectorIds,
  );

  // The selected projector and MTP draft are accounted for below. Only show
  // local add-ons for the installed GGUF, never for a preview of another variant.
  const activeId = model.activeVariantId?.trim();
  const sameFile = (!activeVariant || activeVariant.fileName === model.resolvedFileName)
    && (!activeId || activeId === model.resolvedFileName || activeId === activeVariant?.variantId);
  const installed = sameFile && model.size === normalizedBaseSize && isValidLocalFileName(model.localPath)
    && (model.lifecycleStatus === 'downloaded' || model.lifecycleStatus === 'active');
  const extras = installed ? model.artifacts?.filter(artifact =>
    (artifact.kind === 'lora_adapter' || artifact.kind === 'tts_codec')
    && artifact.installState === 'installed' && isValidLocalFileName(artifact.localPath)) : undefined;
  const baseWithExtras = extras?.length
    ? getModelStoredArtifactsSizeBytes({ size: normalizedBaseSize, localPath: model.localPath, artifacts: extras })
    : normalizedBaseSize;

  return baseWithExtras
    + getProjectorMemoryFitSizeBytes(displayProjectors.candidates, displaySelectedProjectorId, {
      includeUnknownSizeFallback: false,
    })
    + getSpeculativeDraftMemoryFitSizeBytes(model, {
      includeUnknownSizeFallback: false,
      enabledOverride: mtpEnabledOverride,
    });
}
