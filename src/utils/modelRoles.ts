import llamaPackageJson from 'llama.rn/package.json';
import type { HuggingFaceModelSummary } from '../types/huggingFace';
import type { ModelRole, ModelRoleEvidence, ModelRoleValidation } from '../types/modelRoles';
import type { ModelGgufMetadata, ModelMetadata } from '../types/models';
import { resolveActiveModelVariant } from './activeModelVariant';
import { resolveHuggingFaceResolveIdentity } from './huggingFaceUrls';
import { normalizeSha256Digest } from './sha256';
import { hasNonStandaloneGgufSelection } from './ggufSelection';

export const MODEL_ROLES: readonly ModelRole[] = ['chat', 'embedding', 'reranker', 'tts'];
const sources = new Set<ModelRoleEvidence['source']>([
  'pipeline_tag', 'model_card', 'gguf_metadata', 'architecture', 'tag', 'filename', 'manual',
]);
const fileSources = new Set<ModelRoleEvidence['source']>(['filename', 'gguf_metadata']);

export function normalizeModelRoleEvidence(value: unknown): ModelRoleEvidence[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const result: ModelRoleEvidence[] = [];
  for (const entry of value.slice(0, 64)) {
    if (!entry || typeof entry !== 'object' || !MODEL_ROLES.includes(entry.role)
      || !sources.has(entry.source)
      || (entry.confidence !== 'declared' && entry.confidence !== 'inferred')) continue;
    // User choices and name/tag matches must never acquire metadata authority.
    const confidence = ['manual', 'filename', 'tag'].includes(entry.source)
      ? 'inferred' : entry.confidence;
    const fileIdentity = typeof entry.fileIdentity === 'string' && entry.fileIdentity.trim()
      && entry.fileIdentity.length <= 4096 ? entry.fileIdentity : undefined;
    // Legacy file evidence has no provable scope. Recompute from current file
    // data instead of promoting it to repository evidence or rebinding it.
    if (fileSources.has(entry.source) && !fileIdentity) continue;
    const key = `${entry.role}:${entry.source}:${confidence}:${fileIdentity ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ role: entry.role, source: entry.source, confidence,
      ...(fileIdentity ? { fileIdentity } : {}),
      ...(typeof entry.value === 'string' ? { value: entry.value.slice(0, 160) } : {}) });
  }
  return result.length ? result : undefined;
}

export function mergeModelRoleEvidence(...values: unknown[]): ModelRoleEvidence[] | undefined {
  const seenSources = new Set<string>();
  const merged: ModelRoleEvidence[] = [];
  for (const value of values) {
    const entries = normalizeModelRoleEvidence(value) ?? [];
    const scopeKey = (entry: ModelRoleEvidence) => `${entry.source}:${entry.fileIdentity ?? ''}`;
    merged.push(...entries.filter((entry) => !seenSources.has(scopeKey(entry))));
    entries.forEach((entry) => seenSources.add(scopeKey(entry)));
  }
  return normalizeModelRoleEvidence(merged);
}

/** Remote source identity, never a display name or private device path. */
export function getModelFileIdentity(model: Pick<ModelMetadata,
  'id' | 'downloadUrl' | 'hfRevision' | 'resolvedFileName' | 'sha256' | 'size'>): string {
  const remote = resolveHuggingFaceResolveIdentity(model.downloadUrl);
  return JSON.stringify([
    remote?.repoId ?? model.id,
    remote?.revision ?? null,
    remote?.filePath ?? model.downloadUrl,
    model.hfRevision ?? remote?.revision ?? 'main',
    model.resolvedFileName ?? remote?.filePath ?? model.downloadUrl,
    normalizeSha256Digest(model.sha256) ?? null,
    model.size ?? null,
  ]);
}

// Exact declarations in llama.rn 0.13.0 common_get_decision_type and
// llama_rn_decision_context::can_generate_text. Other decision heads can also generate text.
const decisionOnlyTypes = new Set([
  'laya', 'kev', 'clef', 'cloudflare-clef-omni', 'lfm2-d1-omni', 'vllm-decision2', 'openbmb-minicpm-ocr-jev',
]);

export function getDecisionOnlyGguf(gguf?: Record<string, unknown> | null): ModelGgufMetadata | undefined {
  const architecture = gguf?.['general.architecture'] ?? gguf?.architecture;
  if (typeof architecture !== 'string' || !architecture || architecture.trim() !== architecture) return undefined;
  const key = `${architecture}.decision.type`;
  const type = gguf?.[key];
  return typeof type === 'string' && decisionOnlyTypes.has(type)
    ? { 'general.architecture': architecture, [key]: type } : undefined;
}

type DecisionFile = Parameters<typeof getModelFileIdentity>[0]
  & Pick<ModelMetadata, 'localPath' | 'downloadIntegrity' | 'gguf'>;

export function getNativeDecisionOnlyMarker(model: DecisionFile): ModelMetadata['decisionOnly'] {
  const receipt = model.downloadIntegrity;
  const digest = normalizeSha256Digest(model.sha256);
  if (!model.localPath || !digest || receipt?.kind !== 'sha256' || !(receipt.sizeBytes > 0)
    || normalizeSha256Digest(receipt.sha256) !== digest || receipt.sizeBytes !== model.size) return undefined;
  return { source: 'runtime', fileIdentity: getModelFileIdentity(model), runtimeVersion: llamaPackageJson.version };
}

export function resolveDecisionOnlyMarker(
  model: DecisionFile,
  marker: ModelMetadata['decisionOnly'],
): ModelMetadata['decisionOnly'] {
  if (getDecisionOnlyGguf(model.gguf)) {
    return { source: 'gguf', fileIdentity: getModelFileIdentity(model), runtimeVersion: llamaPackageJson.version };
  }
  if (marker?.source !== 'runtime' || marker.runtimeVersion !== llamaPackageJson.version) return undefined;
  const current = getNativeDecisionOnlyMarker(model);
  return current && marker.fileIdentity === current.fileIdentity ? current : undefined;
}

export function isDecisionOnlyModel(model: ModelMetadata): boolean {
  if (model.decisionOnly?.source === 'gguf' && model.decisionOnly.fileIdentity !== getModelFileIdentity(model)) return false;
  return Boolean(resolveDecisionOnlyMarker(model, model.decisionOnly));
}

export function normalizeModelRoleValidation(
  value: unknown,
  model: Parameters<typeof getModelFileIdentity>[0],
): ModelRoleValidation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const identity = getModelFileIdentity(model);
  const result = value.slice(0, 16).flatMap((entry): ModelRoleValidation[] => {
    if (!entry || typeof entry !== 'object' || !MODEL_ROLES.includes(entry.role)
      || entry.status !== 'passed' || entry.fileIdentity !== identity
      || typeof entry.runtimeVersion !== 'string' || entry.runtimeVersion.length > 80
      || !entry.runtimeVersion.trim() || !Number.isFinite(entry.checkedAt) || entry.checkedAt < 0
      || (entry.operation !== 'load' && entry.operation !== 'embedding')
      || (entry.operation === 'embedding' && entry.role !== 'embedding')) return [];
    return [{ role: entry.role, fileIdentity: identity, runtimeVersion: entry.runtimeVersion,
      checkedAt: entry.checkedAt, operation: entry.operation, status: 'passed' }];
  });
  return result.length ? result : undefined;
}

export function filterModelRoleEvidenceForFile(
  value: unknown, model: Parameters<typeof getModelFileIdentity>[0],
): ModelRoleEvidence[] | undefined {
  const identity = getModelFileIdentity(model);
  return normalizeModelRoleEvidence(normalizeModelRoleEvidence(value)?.filter((entry) => (
    entry.fileIdentity === undefined || entry.fileIdentity === identity
  )));
}

export function hasStaleModelGgufRoleEvidence(
  value: unknown, model: Parameters<typeof getModelFileIdentity>[0],
): boolean {
  if (!Array.isArray(value)) return false;
  // Inspect legacy entries before normalization drops missing identities. Raw
  // metadata beside those entries has no stronger provenance than the entries.
  const entries = value.filter((entry) => entry && typeof entry === 'object'
    && entry.source === 'gguf_metadata');
  const identity = getModelFileIdentity(model);
  return entries.length > 0 && !entries.some((entry) => entry.fileIdentity === identity);
}

function taskRole(value: string): ModelRole | undefined {
  switch (value.toLowerCase()) {
    case 'text-generation': case 'conversational': return 'chat';
    case 'feature-extraction': case 'sentence-similarity': case 'embedding': return 'embedding';
    case 'text-ranking': case 'reranking': case 'reranker': return 'reranker';
    case 'text-to-speech': case 'text-to-audio': case 'tts': return 'tts';
    default: return undefined;
  }
}

// Exact GGUF architectures that lack an autoregressive text head for this chat path.
// Generic families such as llama and qwen3 can also serve embeddings. Keep them neutral.
const speechArchitectures = new Set([
  'qwen3tts', 'pockettts', 'zonos3', 'kokoro', 'tiny-voca', 'cosyvoice', 'wavtokenizer-dec',
]);
const encoderArchitectures = new Set([
  'bert', 'modern-bert', 'nomic-bert', 'nomic-bert-moe', 'neo-bert', 'jina-bert-v2', 'jina-bert-v3',
  'eurobert', 't5encoder', 'gemma-embedding', 'gemma-embedding2', 'llama-embed',
]);

export function isTranscriptionArchitecture(value: unknown): boolean {
  return typeof value === 'string' && /^(?:qwen3[-_]?asr|parakeet|whisper)$/iu.test(value.trim());
}

export function hasTranscriptionName(value?: string): boolean {
  const name = value?.split(/[\\/]/u).pop();
  return !!name && /(?:^|[._ -])(?:asr|qwen3asr|parakeet|whisper|cohere[._ -]transcribe|speech[._ -]?to[._ -]?text)(?:$|[._ -])/iu.test(name);
}

export function getResourceArchitectureHint(value: unknown): 'embedding' | 'tts' | undefined {
  if (typeof value !== 'string') return undefined;
  const key = value.trim().toLowerCase();
  return speechArchitectures.has(key) ? 'tts' : encoderArchitectures.has(key) ? 'embedding' : undefined;
}

/** A name is a discovery hint, never proof of file compatibility. */
export function getResourceNameHint(name: string): Exclude<ModelRole, 'chat'> | undefined {
  if (/(?:^|[\s/_.-])(?:u?m)?t5(?:[._ -](?:small|base|large|xl|xxl))?[._ -]encoder(?:$|[\s/_.-])/iu.test(name)) return 'embedding';
  if (/(?:^|[\s/_.-])(?:rerank(?:er|ing)?|cross[-_ ]encoder)(?:$|[\s/_.-])/i.test(name)) return 'reranker';
  if (/(?:^|[\s/_.-])(?:embed(?:dings?)?|sentence[-_ ]?transformers?|multilingual-e5)(?:$|[\s/_.-])/i.test(name)) return 'embedding';
  if (/(?:^|[\s/_.-])(?:(?:oute|neu|pocket|qwen3)?tts|cosyvoice|zonos3|text[-_ ]?to[-_ ]?speech)(?:$|[\s/_.-])/i.test(name)) return 'tts';
  return nameRole(name);
}

// Discovery aliases such as OuteTTS must not grant automatic voice selection.
function nameRole(value: string): Exclude<ModelRole, 'chat'> | undefined {
  return /rerank/iu.test(value) ? 'reranker'
    : /embed(?!ded)|sentence[-_ ]?transformer/iu.test(value) ? 'embedding'
      : /(?:^|[-_ ])tts(?:[-_ .]|$)|texttospeech/iu.test(value) ? 'tts' : undefined;
}

/** Preserve unrelated GGUF metadata without recycling file-specific purpose. */
export function withoutModelGgufRoleMetadata(gguf: ModelGgufMetadata | undefined): ModelGgufMetadata | undefined {
  if (!gguf) return undefined;
  return Object.fromEntries(Object.entries(gguf).filter(([key, value]) => (
    key !== 'general.type' && !key.startsWith('adapter.')
    && key !== 'general.task' && key !== 'general.finetune' && !key.endsWith('.pooling_type') && !key.endsWith('.decision.type')
    && !((key === 'architecture' || key === 'general.architecture')
      && typeof value === 'string' && (nameRole(value) || getResourceArchitectureHint(value) || isTranscriptionArchitecture(value)))
  )));
}

export function inferModelRoleEvidence(
  model: Partial<ModelMetadata>,
  summary?: HuggingFaceModelSummary,
): ModelRoleEvidence[] | undefined {
  const evidence: ModelRoleEvidence[] = [];
  const addTask = (value: unknown, source: ModelRoleEvidence['source'], confidence: ModelRoleEvidence['confidence']) => {
    if (typeof value !== 'string') return;
    const role = taskRole(value);
    if (role) evidence.push({ role, source, confidence, value });
  };
  addTask(summary?.pipeline_tag, 'pipeline_tag', 'declared');
  addTask(summary?.cardData?.pipeline_tag, 'model_card', 'declared');
  addTask(model.gguf?.['general.finetune'], 'gguf_metadata', 'inferred');
  // Only an explicit GGUF task declaration is authoritative; architecture alone
  // cannot distinguish, for example, a chat decoder from its embedding variant.
  addTask(model.gguf?.['general.task'], 'gguf_metadata', 'declared');
  const architecture = model.gguf?.['general.architecture'] ?? model.gguf?.architecture;
  const poolingType = typeof architecture === 'string' ? model.gguf?.[`${architecture}.pooling_type`] : undefined;
  // llama.rn 0.13.0 bundles these llama_pooling_type values in vendor/llama.cpp/include/llama.h.
  // A declared pooling head establishes purpose, not successful native execution.
  if (!getDecisionOnlyGguf(model.gguf) && (poolingType === 1 || poolingType === 2 || poolingType === 3 || poolingType === 4)) {
    evidence.push({ role: poolingType === 4 ? 'reranker' : 'embedding',
      source: 'gguf_metadata', confidence: 'declared', value: `${architecture}.pooling_type=${poolingType}` });
  }
  // File observations expire on replacement. A remote summary describes the repository
  // and stays a discovery hint for sibling quantizations without their own role.
  const fileRole = getResourceArchitectureHint(architecture);
  if (fileRole && typeof architecture === 'string' && !evidence.some(entry => entry.source === 'gguf_metadata'
    && entry.confidence === 'declared' && entry.role !== 'chat')) {
    evidence.push({ role: fileRole, source: 'gguf_metadata', confidence: 'inferred', value: architecture });
  }
  const repositoryArchitecture = summary?.gguf?.architecture;
  const repositoryRole = getResourceArchitectureHint(repositoryArchitecture);
  if (repositoryRole && typeof repositoryArchitecture === 'string') {
    evidence.push({ role: repositoryRole, source: 'architecture', confidence: 'inferred', value: repositoryArchitecture });
  }
  for (const tag of summary?.tags ?? model.tags ?? []) addTask(tag, 'tag', 'inferred');
  const names: [unknown, ModelRoleEvidence['source']][] = [
    [model.resolvedFileName, 'filename'],
    ...((summary?.config?.architectures ?? model.architectures ?? []).map((name) => [name, 'architecture'] as [string, 'architecture'])),
    [summary?.cardData?.model_type ?? model.modelType, 'model_card'],
    [architecture, 'gguf_metadata'],
  ];
  for (const [value, source] of names) {
    if (typeof value !== 'string') continue;
    const role = nameRole(value);
    if (role) evidence.push({ role, source, confidence: 'inferred', value });
  }
  const fileIdentity = model.id && model.downloadUrl ? getModelFileIdentity({
    id: model.id, downloadUrl: model.downloadUrl, hfRevision: model.hfRevision,
    resolvedFileName: model.resolvedFileName, sha256: model.sha256, size: model.size ?? null,
  }) : undefined;
  return normalizeModelRoleEvidence(evidence.map((entry) => (
    fileIdentity && (entry.source === 'gguf_metadata' || entry.source === 'filename')
      ? { ...entry, fileIdentity } : entry
  )));
}

export function getModelRoleEvidence(model: ModelMetadata): ModelRoleEvidence[] {
  if (isDecisionOnlyModel(model)) return [];
  const variant = resolveActiveModelVariant(model);
  // Explicit variant evidence is more specific than the repository purpose.
  return filterModelRoleEvidenceForFile(
    mergeModelRoleEvidence(filterModelRoleEvidenceForFile(variant?.roleEvidence ?? model.roleEvidence, model),
      inferModelRoleEvidence(model)), model,
  ) ?? [];
}

export function isChatModelEligibleWithEvidence(
  model: ModelMetadata,
  evidence: readonly ModelRoleEvidence[],
): boolean {
  if (isDecisionOnlyModel(model) || model.artifactRole === 'projector_companion') return false;
  if (hasNonStandaloneGgufSelection(model)) return false;
  if (evidence.some((entry) => entry.role === 'chat' && entry.confidence === 'declared')) return true;
  return !evidence.some((entry) => entry.role !== 'chat' && entry.confidence === 'declared');
}

export function isChatModelEligible(model: ModelMetadata): boolean {
  return isChatModelEligibleWithEvidence(model, getModelRoleEvidence(model));
}
