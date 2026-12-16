import type { ModelArtifactRole, ProjectorArtifact } from '../types/multimodal';
import { LifecycleStatus, type ModelMetadata } from '../types/models';
import { normalizeHuggingFaceFilePath } from './huggingFaceUrls';

const PROJECTOR_FILE_NAME_PATTERN =
  /(^|[._-])(mmproj|mm_projector|clip-projector|clip_projector)([._-]|$)/u;
const GGUF_EXTENSION_PATTERN = /\.gguf$/iu;
const QUANTIZATION_TOKEN_PATTERN =
  /^(q\d(?:_[a-z0-9]+)*|iq\d(?:_[a-z0-9]+)*|f16|fp16|bf16|q8(?:_[a-z0-9]+)?)$/iu;
const SIMPLE_PROJECTOR_IDENTITY_PATTERN = /^[a-z0-9._-]+$/u;
const RESERVED_EXACT_IDENTITY_SUFFIX_PATTERN = /-exact-path-[0-9a-f]+(?:_[0-9a-f]+)*$/u;

/** A standalone choice only starts a transfer when the base model is already installed. */
export function shouldDownloadProjectorOnSelection(
  model: Pick<ModelMetadata, 'lifecycleStatus'>,
  file: Pick<ProjectorArtifact, 'lifecycleStatus'> | undefined,
): boolean {
  return (model.lifecycleStatus === LifecycleStatus.DOWNLOADED || model.lifecycleStatus === LifecycleStatus.ACTIVE)
    && (file?.lifecycleStatus === 'available' || file?.lifecycleStatus === 'failed' || file?.lifecycleStatus === 'paused');
}

function getBaseFileName(fileName: string): string {
  const normalizedPath = fileName.trim();
  return normalizedPath.split(/[\\/]/u).pop() ?? normalizedPath;
}

function normalizeFileName(fileName: string): string {
  return getBaseFileName(fileName).trim().toLowerCase();
}

function encodeProjectorPathIdentity(normalizedPath: string): string {
  const encodedPath = Array.from(normalizedPath)
    .map((character) => character.codePointAt(0)?.toString(16).padStart(2, '0') ?? '')
    .join('_');

  return `path-${encodedPath}`;
}

export function normalizeProjectorArtifactPath(fileName: string): string | null {
  return normalizeHuggingFaceFilePath(fileName);
}

function normalizeProjectorArtifactFileIdentity(fileName: string): string | null {
  const normalized = normalizeProjectorArtifactPath(fileName);
  if (normalized === null) {
    return null;
  }

  const caseFolded = normalized.toLowerCase();
  const baseIdentity = caseFolded.includes('/')
    ? encodeProjectorPathIdentity(caseFolded)
    : caseFolded;
  const needsExactPunctuationIdentity = !caseFolded.includes('/') && (
    !SIMPLE_PROJECTOR_IDENTITY_PATTERN.test(caseFolded)
    || RESERVED_EXACT_IDENTITY_SUFFIX_PATTERN.test(caseFolded)
  );

  // Hugging Face paths and Android app storage are case-sensitive. Preserve
  // established IDs for simple lowercase names, while adding an exact suffix
  // whenever case-folding or the final ID sanitizer would otherwise collapse
  // two physical artifacts. The reserved suffix check prevents a deliberately
  // named safe file from impersonating an encoded punctuation identity.
  return normalized === caseFolded && !needsExactPunctuationIdentity
    ? baseIdentity
    : `${baseIdentity}-exact-${encodeProjectorPathIdentity(normalized)}`;
}

function normalizeLegacyProjectorArtifactFileIdentity(fileName: string): string | null {
  const normalized = normalizeProjectorArtifactPath(fileName)?.toLowerCase() ?? null;
  if (normalized === null) {
    return null;
  }

  return normalized.includes('/') ? encodeProjectorPathIdentity(normalized) : normalized;
}

function toMatchTokens(fileName: string): string[] {
  const withoutExtension = normalizeFileName(fileName).replace(GGUF_EXTENSION_PATTERN, '');
  return withoutExtension
    .replace(/mm_projector|clip-projector|clip_projector|mmproj/giu, ' ')
    .split(/[^a-z0-9]+/iu)
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0 && !QUANTIZATION_TOKEN_PATTERN.test(token));
}

function intersectCount(left: Set<string>, right: Set<string>): number {
  let count = 0;
  left.forEach((token) => {
    if (right.has(token)) {
      count += 1;
    }
  });
  return count;
}

export function normalizeProjectorFileName(fileName: string): string | null {
  const normalized = normalizeFileName(fileName);
  return normalized.length > 0 ? normalized : null;
}

export function isProjectorFileName(fileName: string): boolean {
  const normalized = normalizeProjectorFileName(fileName);
  return normalized !== null
    && GGUF_EXTENSION_PATTERN.test(normalized)
    && PROJECTOR_FILE_NAME_PATTERN.test(normalized);
}

// llama-imatrix writes a GGUF too. Quantized model files often mention
// the calibration method, including after the quantization label.
function isCalibrationMatrix(stem: string): boolean {
  if (!/^imatrix(?:$|[._ -])|[._ -]imatrix$/u.test(stem)) return false;
  return !/(?:^|[._ -])(?:i?q\d|[a-z]*fp\d|bf16|f16|f32|tq\d|[1-8]bit)/u.test(stem);
}

/** Filename evidence identifies a possible companion, not native compatibility.
 * Keep merged model names eligible: a LoRA-trained full model is still a model.
 */
export function isManagedCompanionFileName(fileName: string, options?: { allowDraft?: boolean }): boolean {
  const normalized = normalizeFileName(fileName);
  if (!GGUF_EXTENSION_PATTERN.test(normalized)) return false;
  const base = normalized.replace(GGUF_EXTENSION_PATTERN, '');
  if (isCalibrationMatrix(base)
    || /^(?:ggml[._ -])?vocab(?:[._ -]|$)|[._ -]vocab$/u.test(base)
    || /(?:^|[._ -])patch[._ -]all[._ -]\d+$/u.test(base)
    || /(?:^|[._ -])dflash\d*(?:[._ -]|$)/u.test(base)) return true;
  const stem = base
    .replace(/[._-](?:q\d(?:_[a-z0-9]+)*|iq\d(?:_[a-z0-9]+)*|f16|fp16|bf16|f32|fp32)$/iu, '')
    // An adapter's rank may sit between its role and its precision (LoRA-r2-F16).
    .replace(/((?:^|[._ -])(?:lora|adapter(?:[._ -]model)?))[._ -]r(?:ank)?[._ -]?\d+$/u, '$1');
  // Only a terminal, delimited token is evidence. Many full models use a
  // LoRA training name, including explicitly merged weights in either order.
  if (/(?:^|[._ -])(?:merged|full)[._ -]lora$/u.test(stem)) return false;
  return /(?:^|[._ -])(?:lora|adapter(?:[._ -]model)?|codec|vocoder)$/u.test(stem)
    || /(?:^|[._ -])(?:vision[._ -]encoder|control[._ -]vector|refusal[._ -]direction)$/u.test(stem)
    || (!options?.allowDraft && /(?:^|[._ -])draft$/u.test(stem))
    || /^(?:wavtokenizer|encodec)(?:[-_.]|$)/u.test(stem);
}

export function resolveModelArtifactRole(fileName: string): ModelArtifactRole {
  return isProjectorFileName(fileName) ? 'projector_companion' : 'primary_chat_model';
}

export function buildProjectorArtifactId({
  repoId,
  hfRevision,
  fileName,
  ownerVariantId,
}: {
  repoId: string;
  hfRevision?: string;
  fileName: string;
  ownerVariantId?: string;
}): string {
  const parts = [
    repoId.trim().toLowerCase(),
    (hfRevision ?? 'main').trim().toLowerCase(),
    ownerVariantId ? normalizeProjectorArtifactFileIdentity(ownerVariantId) ?? '' : '',
    normalizeProjectorArtifactFileIdentity(fileName)
      ?? normalizeProjectorFileName(fileName)
      ?? fileName.trim().toLowerCase(),
  ];
  const stable = parts.join('|').replace(/[^a-z0-9._-]+/giu, '-').replace(/^-+|-+$/gu, '');
  return `projector-${stable}`;
}

// Keep the pre-exact identity available only as a migration alias. It is
// intentionally collision-prone for case- or punctuation-distinct identities
// and must be paired with exact artifact metadata plus ambiguity checks before
// it is trusted.
export function buildLegacyProjectorArtifactId({
  repoId,
  hfRevision,
  fileName,
  ownerVariantId,
}: {
  repoId: string;
  hfRevision?: string;
  fileName: string;
  ownerVariantId?: string;
}): string {
  const parts = [
    repoId.trim().toLowerCase(),
    (hfRevision ?? 'main').trim().toLowerCase(),
    ownerVariantId?.trim().toLowerCase() ?? '',
    normalizeLegacyProjectorArtifactFileIdentity(fileName)
      ?? normalizeProjectorFileName(fileName)
      ?? fileName.trim().toLowerCase(),
  ];
  const stable = parts.join('|').replace(/[^a-z0-9._-]+/giu, '-').replace(/^-+|-+$/gu, '');
  return `projector-${stable}`;
}

export function getProjectorMatchKey(fileName: string): string {
  return toMatchTokens(fileName).join('-');
}

export function scoreProjectorCandidateForModel(
  modelFileName: string,
  projectorFileName: string,
): number {
  if (!isProjectorFileName(projectorFileName)) {
    return 0;
  }

  const modelTokens = new Set(toMatchTokens(modelFileName));
  const projectorTokens = new Set(toMatchTokens(projectorFileName));
  if (modelTokens.size === 0 || projectorTokens.size === 0) {
    return 1;
  }

  const sharedTokens = intersectCount(modelTokens, projectorTokens);
  if (sharedTokens === 0) {
    return 1;
  }

  return 1 + sharedTokens * 10;
}

export function rankProjectorCandidatesForModel<T extends Pick<ProjectorArtifact, 'fileName'>>(
  modelFileName: string,
  candidates: readonly T[],
): T[] {
  return [...candidates].sort((left, right) => {
    const rightScore = scoreProjectorCandidateForModel(modelFileName, right.fileName);
    const leftScore = scoreProjectorCandidateForModel(modelFileName, left.fileName);
    if (rightScore !== leftScore) {
      return rightScore - leftScore;
    }

    return left.fileName.localeCompare(right.fileName);
  });
}

export function resolveDeterministicProjectorCandidate<T extends Pick<ProjectorArtifact, 'fileName'>>(
  modelFileName: string,
  candidates: readonly T[],
): T | null {
  const ranked = rankProjectorCandidatesForModel(modelFileName, candidates);
  const first = ranked[0];
  if (!first) {
    return null;
  }

  const firstScore = scoreProjectorCandidateForModel(modelFileName, first.fileName);
  const second = ranked[1];
  const secondScore = second ? scoreProjectorCandidateForModel(modelFileName, second.fileName) : 0;
  return firstScore > 1 && firstScore > secondScore ? first : null;
}
