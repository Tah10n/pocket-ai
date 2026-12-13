import { normalizePersistedModelMetadata } from '../../src/services/ModelMetadataNormalizer';
import { transformHFResponse } from '../../src/services/ModelCatalogTransformer';
import { VERIFIED_RETRIEVAL_PROFILES } from '../../src/services/DocumentRetrievalProfiles';
import { TTS_EXECUTION_PROFILES } from '../../src/services/TtsExecutionProfiles';
import { LifecycleStatus, type ModelMetadata } from '../../src/types/models';
import { getChatCatalogModel } from '../../src/utils/chatCatalog';
import { getModelDiscovery, isChatCatalogModel } from '../../src/utils/modelDiscovery';
import { isChatModelEligible } from '../../src/utils/modelRoles';

const chat = { role: 'chat', source: 'pipeline_tag', confidence: 'declared' } as const;
const speech = { role: 'tts', source: 'model_card', confidence: 'declared' } as const;
function model(overrides: Partial<ModelMetadata> = {}): ModelMetadata {
  return normalizePersistedModelMetadata({
    id: 'org/model', resolvedFileName: 'model.gguf', hfRevision: 'revision1',
    downloadUrl: 'https://huggingface.co/org/model/resolve/revision1/model.gguf',
    size: 1024, ...overrides,
  });
}
const primary = { variantId: 'main', fileName: 'model.gguf', quantizationLabel: 'Q4_K_M', size: 1024 };
const alternate = { variantId: 'alternative', fileName: 'other.gguf', quantizationLabel: 'Q8_0', size: 2048 };

describe('chat discovery', () => {
  it.each([
    ['Qwen3-Embedding-0.6B-GGUF', 'embedding'], ['bge-reranker-v2-m3', 'reranker'],
    ['OuteTTS-1.0', 'tts'], ['Qwen3-TTS', 'tts'], ['Multilingual-E5-small', 'embedding'],
  ])('recognizes a specialist without a task tag in %s', (name, role) => {
    const [result] = transformHFResponse([{
      id: 'org/' + name, tags: ['gguf'], siblings: [{ rfilename: 'model.gguf', size: 512 * 1024 * 1024 }],
    }], null, null);
    expect(result).toBeDefined();
    expect(getModelDiscovery(result)).toEqual({ chat: false, roles: new Set([role]) });
    expect(getChatCatalogModel(result)).toBeUndefined();
  });

  it('keeps supported older chat files, chat with another declared use, and embedded MTP', () => {
    for (const subject of [model(), model({ tags: ['text-generation'] }),
      model({ resolvedFileName: 'Model-Embedded-MTP.gguf' }),
      model({ roleEvidence: [chat, speech] }), model({ lifecycleStatus: LifecycleStatus.DOWNLOADED })]) {
      expect(getChatCatalogModel(subject)).toBe(subject);
    }
  });

  it('does not promote a hint into an execution restriction or let a generic tag expose a specialist', () => {
    const embedding = model({ tags: ['feature-extraction', 'text-generation'] });
    expect(isChatCatalogModel(embedding)).toBe(false);
    expect(isChatModelEligible(embedding)).toBe(true);
    expect(isChatCatalogModel(model({ roleEvidence: [chat], resolvedFileName: 'Qwen3-Embedding.gguf' }))).toBe(false);
    expect(isChatCatalogModel(model({ gguf: { architecture: 'bert', 'bert.pooling_type': 4 } }))).toBe(false);
    expect(isChatCatalogModel(model({ resolvedFileName: 'codec.gguf' }))).toBe(false);
    expect(isChatCatalogModel(model({ resolvedFileName: 'mmproj-model.gguf' }))).toBe(false);
  });

  it('recognizes pinned downloads by digest even when renamed or marked for generation', () => {
    for (const profile of VERIFIED_RETRIEVAL_PROFILES) {
      expect(isChatCatalogModel(model({ id: profile.modelRepository }))).toBe(false);
      expect(isChatCatalogModel(model({ sha256: profile.modelSha256, roleEvidence: [chat] }))).toBe(false);
    }
    for (const profile of TTS_EXECUTION_PROFILES) {
      expect(isChatCatalogModel(model({ id: profile.backbone.repository }))).toBe(false);
      expect(isChatCatalogModel(model({ sha256: profile.codec.sha256 }))).toBe(false);
      expect(isChatCatalogModel(model({ sha256: profile.backbone.sha256.toUpperCase() }))).toBe(false);
    }
  });

  it('keeps only conversational variants without editing the source or using a hidden default', () => {
    const mixed = model({ activeVariantId: primary.variantId,
      variants: [{ ...primary, roleEvidence: [speech] }, { ...alternate, roleEvidence: [chat] }] });
    const visible = getChatCatalogModel(mixed);
    expect(visible?.activeVariantId).toBe(alternate.variantId);
    expect(visible?.resolvedFileName).toBe(alternate.fileName);
    expect(visible?.downloadUrl).toContain('/other.gguf');
    expect(visible?.variants).toHaveLength(1);
    expect(mixed.variants).toHaveLength(2);
    expect(mixed.activeVariantId).toBe(primary.variantId);
    expect(getChatCatalogModel({ ...mixed, lifecycleStatus: LifecycleStatus.DOWNLOADED, localPath: 'file.gguf' }))
      .toBeUndefined();
  });

  it('prefers an explicit chat variant over the repository name, including after download', () => {
    const mixed = model({ id: 'org/Foo-Embedding-GGUF', activeVariantId: 'main',
      variants: [primary, { ...alternate, roleEvidence: [chat] }] });
    const visible = getChatCatalogModel(mixed);
    expect(visible?.activeVariantId).toBe(alternate.variantId);
    expect(visible?.variants).toHaveLength(1);
    expect(isChatCatalogModel({ ...visible!, lifecycleStatus: LifecycleStatus.DOWNLOADED })).toBe(true);
  });

  it('checks combined words as well as delimited names before showing the file picker', () => {
    const mixed = model({ activeVariantId: 'main', variants: [primary, { ...alternate, fileName: 'Qwen3Embedding-Q4.gguf' }] });
    expect(getChatCatalogModel(mixed)?.variants?.map(v => v.fileName)).toEqual([primary.fileName]);
  });

  it('filters secondary purposes by file evidence, filename and digest', () => {
    for (const variant of [
      { ...alternate, roleEvidence: [speech] }, { ...alternate, fileName: 'Qwen3-Embedding.gguf' },
      { ...alternate, sha256: TTS_EXECUTION_PROFILES[0].backbone.sha256 },
    ]) {
      const mixed = model({ roleEvidence: [chat], activeVariantId: 'main', variants: [primary, variant] });
      expect(getChatCatalogModel(mixed)?.variants?.map(v => v.fileName)).toEqual([primary.fileName]);
    }
  });
});
