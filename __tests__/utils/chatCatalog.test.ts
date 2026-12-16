import { normalizePersistedModelMetadata } from '../../src/services/ModelMetadataNormalizer';
import { transformHFResponse } from '../../src/services/ModelCatalogTransformer';
import { VERIFIED_RETRIEVAL_PROFILES } from '../../src/services/DocumentRetrievalProfiles';
import { RETIRED_TTS_SHA256, TTS_EXECUTION_PROFILES } from '../../src/services/TtsExecutionProfiles';
import { LifecycleStatus, type ModelMetadata } from '../../src/types/models';
import { getChatCatalogModel } from '../../src/utils/chatCatalog';
import { getModelDiscovery, isChatCatalogModel } from '../../src/utils/modelDiscovery';
import { getModelRoleEvidence, getNativeDecisionOnlyMarker, isChatModelEligible } from '../../src/utils/modelRoles';
import { mergeModelWithRuntimeState } from '../../src/utils/modelRuntimeState';
import { sanitizeCatalogModelRuntimeState } from '../../src/services/ModelCatalogCacheStore';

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
    ['Qwen3-ASR-1.7B', 'qwen3_asr'], ['parakeet-ultra', 'parakeet'], ['speech-model', 'unknown'],
  ])('hides the %s transcriber and its quantizations without creating a speech synthesis resource', (name, architecture) => {
    const [result] = transformHFResponse([{
      id: 'org/' + name + '-gguf', pipeline_tag: 'automatic-speech-recognition',
      tags: ['gguf', 'asr', 'conversational'], gguf: { architecture },
      siblings: ['Q4_K_M', 'F16'].map(q => ({ rfilename: name + '-' + q + '.gguf', size: 512 * 1024 * 1024 })),
    }], null, null);
    expect(result.variants).toHaveLength(2);
    const cached = normalizePersistedModelMetadata(JSON.parse(JSON.stringify(sanitizeCatalogModelRuntimeState(result))));
    for (const source of [result, cached, { ...cached, lifecycleStatus: LifecycleStatus.DOWNLOADED }]) {
      expect(getModelDiscovery(source)).toEqual({ chat: false, roles: new Set() });
      expect(getChatCatalogModel(source)).toBeUndefined();
    }
  });

  it.each(['qwen3_asr', 'whisper', 'parakeet'])('hides the dedicated %s architecture under a generic chat label', architecture => {
    expect(isChatCatalogModel(model({ roleEvidence: [chat], gguf: { 'general.architecture': architecture } }))).toBe(false);
  });

  it('retains the only transcription clue across sibling files in an old repository snapshot', () => {
    const source = model({ activeVariantId: primary.variantId, variants: [primary, alternate],
      gguf: { architecture: 'whisper' } });
    const cached = sanitizeCatalogModelRuntimeState(source);
    expect(getChatCatalogModel(cached)).toBeUndefined();
    const mixed = { ...cached, variants: [primary, { ...alternate, roleEvidence: [chat] }] };
    expect(getChatCatalogModel(mixed)?.variants?.map(v => v.fileName)).toEqual([alternate.fileName]);
    expect(isChatCatalogModel(model({ gguf: { architecture: 'whisper', 'general.architecture': 'llama' } }))).toBe(true);
  });

  it('keeps a model card task after caching without a projector and respects later task changes', () => {
    const [source] = transformHFResponse([{
      id: 'org/generic-gguf', cardData: { pipeline_tag: 'automatic-speech-recognition' },
      siblings: [{ rfilename: 'small.gguf', size: 512 * 1024 * 1024 }],
    }], null, null);
    const cached = sanitizeCatalogModelRuntimeState(source);
    expect(getChatCatalogModel(cached)).toBeUndefined();
    expect(getChatCatalogModel({ ...cached, pipelineTag: 'audio-text-to-text' })).toBeDefined();
  });

  it.each(['Qwen3-ASR-0.6B', 'whisper-large-v3', 'parakeet-tdt', 'speech-to-text'])(
    'checks the %s filename from either direction in a mixed repository', name => {
      const file = name + '-Q4_K_M.gguf';
      const specialist = { ...alternate, fileName: file };
      for (const selected of [primary, specialist]) {
        const mixed = model({ roleEvidence: [chat], activeVariantId: selected.variantId,
          resolvedFileName: selected.fileName, size: selected.size,
          downloadUrl: 'https://huggingface.co/org/model/resolve/revision1/' + selected.fileName,
          variants: [primary, specialist] });
        const visible = getChatCatalogModel(mixed);
        expect(visible?.variants?.map(v => v.fileName)).toEqual([primary.fileName]);
        expect(visible?.downloadUrl).toContain('/model.gguf');
        expect(mixed.variants).toHaveLength(2);
      }
    });

  it('keeps an explicitly conversational sibling in a speech recognition repository', () => {
    const mixed = model({ id: 'org/Qwen3-ASR-GGUF', activeVariantId: primary.variantId,
      variants: [primary, { ...alternate, roleEvidence: [chat] }] });
    expect(getChatCatalogModel(mixed)?.variants?.map(v => v.fileName)).toEqual([alternate.fileName]);
  });

  it('keeps audio chat, including models with transcription tags or a nested Whisper encoder', () => {
    const [audio] = transformHFResponse([{
      id: 'org/Ultravox-GGUF', pipeline_tag: 'automatic-speech-recognition',
      tags: ['gguf', 'asr'], config: { audio_config: { model_type: 'whisper_encoder' } },
      siblings: [{ rfilename: 'Ultravox-Q4_K_M.gguf', size: 512 * 1024 * 1024 },
        { rfilename: 'mmproj-F16.gguf', size: 128 * 1024 * 1024 }],
    }], null, null);
    for (const source of [audio, model({ roleEvidence: [chat], tags: ['asr', 'automatic-speech-recognition'] }),
      model({ id: 'asr/Whispering-Chat', resolvedFileName: 'ASR/Whispering-Chat.gguf' })]) {
      expect(getChatCatalogModel(source)).toBeDefined();
    }
  });

  it.each(['laya', 'kev', 'clef', 'cloudflare-clef-omni', 'lfm2-d1-omni', 'vllm-decision2', 'openbmb-minicpm-ocr-jev'])(
    'excludes %s even with declared chat and a pooling head, including after a catalog restart', type => {
      const source = model({ roleEvidence: [chat], gguf: {
        'general.architecture': 'qwen2', 'qwen2.decision.type': type, 'qwen2.pooling_type': 4,
      } });
      const restored = normalizePersistedModelMetadata(JSON.parse(JSON.stringify(sanitizeCatalogModelRuntimeState(source))));
      for (const subject of [source, restored]) {
        expect(isChatModelEligible(subject)).toBe(false);
        expect(getModelRoleEvidence(subject)).toEqual([]);
        expect(getModelDiscovery(subject)).toEqual({ chat: false, roles: new Set() });
        expect(getChatCatalogModel(subject)).toBeUndefined();
      }
    },
  );

  it.each(['lev', 'openjev', 'nimble', 'lfm2-d1', 'lfm3-d1-omni', 'vllm-d3', 'pplx-decider', 'unknown',
    'CLEF', 'clef ', 'prefix-clef'])('keeps text-capable and unconfirmed decision types (%s)', type => {
    const subject = model({ roleEvidence: [chat], gguf: {
      architecture: 'qwen2', 'qwen2.decision.type': type, 'qwen2.pooling_type': 1,
    } });
    expect(isChatCatalogModel(subject)).toBe(true);
  });

  it('requires the exact architecture key and keeps a chat sibling selectable', () => {
    const gguf = { architecture: 'qwen2', 'qwen2.decision.type': 'clef' };
    expect(isChatCatalogModel(model({ gguf: { ...gguf, 'general.architecture': 'llama' } }))).toBe(true);
    expect(isChatCatalogModel(model({ gguf: { architecture: 'qwen2', 'qwen.decision.type': 'clef' } }))).toBe(true);
    const mixed = model({ activeVariantId: primary.variantId, roleEvidence: [chat], variants: [primary, alternate], gguf });
    expect(isChatCatalogModel(mixed)).toBe(false);
    const visible = getChatCatalogModel(mixed);
    expect(visible?.resolvedFileName).toBe(alternate.fileName);
    expect(visible?.variants?.map(variant => variant.fileName)).toEqual([alternate.fileName]);
    expect(visible?.decisionOnly).toBeUndefined();
    expect(isChatCatalogModel(normalizePersistedModelMetadata({ ...mixed, hfRevision: 'new' }))).toBe(true);
    expect(isChatCatalogModel(normalizePersistedModelMetadata({ ...mixed, sha256: 'a'.repeat(64) }))).toBe(true);
  });

  it('uses an unambiguous GGUF summary without guessing a file in a multi-file repository', () => {
    const summary = { id: 'org/model', pipeline_tag: 'text-generation',
      gguf: { architecture: 'qwen2', 'qwen2.decision.type': 'kev' },
      siblings: [{ rfilename: 'model.Q4_K_M.gguf', size: 128 * 1024 * 1024 }] };
    const [single] = transformHFResponse([summary], null, null);
    expect(isChatCatalogModel(single)).toBe(false);
    const [multi] = transformHFResponse([{ ...summary, siblings: [
      ...summary.siblings, { rfilename: 'chat.Q8_0.gguf', size: 256 * 1024 * 1024 },
    ] }], null, null);
    expect(getChatCatalogModel(multi)?.variants).toHaveLength(2);
  });

  it('keeps native evidence local and bound to the verified file, revision and runtime', () => {
    const sha256 = 'a'.repeat(64);
    const downloaded = model({ localPath: 'model.gguf', sha256, lifecycleStatus: LifecycleStatus.DOWNLOADED,
      metadataTrust: 'verified_local', downloadIntegrity: { kind: 'sha256', sha256, checkedAt: 1, sizeBytes: 1024 } });
    const decisionOnly = getNativeDecisionOnlyMarker(downloaded)!;
    expect(decisionOnly.source).toBe('runtime');
    const local = normalizePersistedModelMetadata(JSON.parse(JSON.stringify({ ...downloaded, decisionOnly })));
    expect(isChatCatalogModel(local)).toBe(false);
    const cached = sanitizeCatalogModelRuntimeState(local);
    expect(cached.decisionOnly).toBeUndefined();
    const localDeclaration = normalizePersistedModelMetadata({
      ...downloaded, gguf: { architecture: 'qwen2', 'qwen2.decision.type': 'clef' },
    });
    expect(isChatCatalogModel(localDeclaration)).toBe(false);
    expect(sanitizeCatalogModelRuntimeState(localDeclaration).decisionOnly).toBeUndefined();
    expect(isChatCatalogModel(cached)).toBe(true);
    const remote = model({ sha256, roleEvidence: [chat] });
    expect(isChatCatalogModel(mergeModelWithRuntimeState(remote, { localModel: local }))).toBe(false);
    for (const change of [
      { hfRevision: 'other' }, { resolvedFileName: 'other.gguf' }, { size: 2048 }, { sha256: 'b'.repeat(64) },
      { localPath: undefined }, { downloadIntegrity: undefined }, { decisionOnly: { ...decisionOnly, runtimeVersion: 'old' } },
    ]) expect(isChatCatalogModel(normalizePersistedModelMetadata({ ...local, ...change }))).toBe(true);
    expect(isChatCatalogModel(mergeModelWithRuntimeState({ ...remote, hfRevision: 'other' }, { localModel: local }))).toBe(true);
    const raw = model({ sha256, gguf: { architecture: 'qwen2', 'qwen2.decision.type': 'clef' } });
    expect(isChatCatalogModel(mergeModelWithRuntimeState(remote, { localModel: raw }))).toBe(false);
  });

  it.each([
    ['Qwen3-Embedding-0.6B-GGUF', 'embedding'], ['bge-reranker-v2-m3', 'reranker'],
    ['umt5-xxl-encoder-gguf', 'embedding'],
    ['PocketTTS-Q4', 'tts'], ['Qwen3TTS-0.6B', 'tts'], ['OuteTTS-1.0', 'tts'], ['Qwen3-TTS', 'tts'], ['Multilingual-E5-small', 'embedding'],
  ])('recognizes a specialist without a task tag in %s', (name, role) => {
    const [result] = transformHFResponse([{
      id: 'org/' + name, tags: ['gguf'], siblings: [{ rfilename: 'model.gguf', size: 512 * 1024 * 1024 }],
    }], null, null);
    expect(result).toBeDefined();
    expect(getModelDiscovery(result)).toEqual({ chat: false, roles: new Set([role]) });
    expect(getChatCatalogModel(result)).toBeUndefined();
  });

  it.each([
    ['pockettts', 'tts'], ['qwen3tts', 'tts'], ['cosyvoice', 'tts'], ['zonos3', 'tts'],
    ['tiny-voca', 'tts'], ['kokoro', 'tts'], ['wavtokenizer-dec', 'tts'],
    ['bert', 'embedding'], ['modern-bert', 'embedding'], ['nomic-bert-moe', 'embedding'],
    ['gemma-embedding2', 'embedding'], ['llama-embed', 'embedding'], ['t5encoder', 'embedding'],
  ])('hides the dedicated %s architecture even under a generic chat tag', (architecture, role) => {
    const source = model({ roleEvidence: [chat], gguf: { 'general.architecture': architecture } });
    expect(getModelDiscovery(source)).toEqual({ chat: false, roles: new Set([role]) });
    expect(getChatCatalogModel(normalizePersistedModelMetadata(source))).toBeUndefined();
    expect(getChatCatalogModel(normalizePersistedModelMetadata({ ...source, hfRevision: 'new' }))).toBeDefined();
    expect(source.roleValidation).toBeUndefined();
  });

  it('keeps pooling head evidence more specific than a generic encoder hint', () => {
    const ranked = model({ roleEvidence: [chat], gguf: { architecture: 'bert', 'bert.pooling_type': 4 } });
    expect(getModelDiscovery(ranked)).toEqual({ chat: false, roles: new Set(['reranker']) });
    expect(isChatCatalogModel(model({ gguf: { architecture: 'bert', 'general.architecture': 'llama' } }))).toBe(true);
    expect(isChatCatalogModel(model({ gguf: { architecture: 'qwen3' } }))).toBe(true);
    expect(isChatCatalogModel(model({ gguf: { architecture: 'pangu-embedded' } }))).toBe(true);
  });

  it('separates a verified resource file from its chat sibling and retains repository hints across quantizations', () => {
    const mixed = model({ activeVariantId: primary.variantId, variants: [primary, alternate],
      roleEvidence: [chat], gguf: { architecture: 'pockettts' } });
    expect(getChatCatalogModel(mixed)?.variants?.map(item => item.fileName)).toEqual([alternate.fileName]);
    const [specialized] = transformHFResponse([{ id: 'org/model', pipeline_tag: 'text-generation',
      gguf: { architecture: 'pockettts' }, siblings: ['a.Q4_K_M.gguf', 'a.Q8_0.gguf']
        .map(rfilename => ({ rfilename, size: 128 * 1024 * 1024 })) }], null, null);
    expect(specialized.variants?.length).toBe(2);
    expect(getChatCatalogModel(specialized)).toBeUndefined();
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
    for (const sha256 of RETIRED_TTS_SHA256) {
      const previous = model({ sha256, lifecycleStatus: LifecycleStatus.DOWNLOADED, roleEvidence: [chat] });
      expect(getModelDiscovery(previous)).toEqual({ chat: false, roles: new Set(['tts']) });
      expect(getChatCatalogModel(previous)).toBeUndefined();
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

  it.each([primary, alternate])('only offers the explicit chat file starting from $fileName', selected => {
    const mixed = model({ id: 'org/Foo-Embedding-GGUF', activeVariantId: selected.variantId,
      resolvedFileName: selected.fileName, size: selected.size,
      downloadUrl: `https://huggingface.co/org/Foo-Embedding-GGUF/resolve/revision1/${selected.fileName}`,
      variants: [primary, { ...alternate, roleEvidence: [chat] }] });
    const visible = getChatCatalogModel(mixed);
    expect(visible?.activeVariantId).toBe(alternate.variantId);
    expect(visible?.variants?.map(variant => variant.fileName)).toEqual([alternate.fileName]);
    expect(mixed.variants).toHaveLength(2);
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
