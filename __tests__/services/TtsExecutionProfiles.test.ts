import { DEFAULT_TTS_PROFILE_ID, RUSSIAN_TTS_PROFILE_ID, TTS_EXECUTION_PROFILES, estimateTtsPeakBytes,
  getTtsExecutionProfile, getTtsInitParameters, getTtsVocoderParameters, getTtsProfileIdentity,
  selectTtsWindow, RETIRED_TTS_SHA256 } from '../../src/services/TtsExecutionProfiles';
import { TTS_LIMITS } from '../../src/types/tts';

const preferred = TTS_EXECUTION_PROFILES.find(profile => profile.id === DEFAULT_TTS_PROFILE_ID)!;
const legacy = TTS_EXECUTION_PROFILES.find(profile => profile.promptKind === 'outetts_v0_3')!;
const russian = TTS_EXECUTION_PROFILES.find(profile => profile.id === RUSSIAN_TTS_PROFILE_ID)!;

it.each([preferred, legacy])('keeps the complete $promptKind prompt and generation in one CPU context', profile => {
  expect(getTtsInitParameters(profile, '/managed/voice.gguf')).toMatchObject({ n_ctx: profile.contextTokens,
    n_batch: 128, n_ubatch: 128, n_gpu_layers: 0, embedding: false,
    cache_type_k: 'f16', cache_type_v: 'f16', no_extra_bufts: true,
    use_mmap: true, use_mlock: false, ctx_shift: false, n_parallel: 1,
    state_cache_budget_mb: 0, state_cache_max_checkpoints: 8 });
  expect(profile.contextTokens).toBe((profile.maxPromptTokens ?? 512) + profile.generationSteps);
  expect(profile.generationSteps).toBe(2304);
  expect(profile.maxFrames).toBe(1200);
  expect(TTS_LIMITS).toMatchObject({ textCharacters: 240, durationSeconds: 16 });
});

it('pins the paired Oute1.0 assets, codec voice and sampler for the stable runtime', () => {
  expect(preferred).toMatchObject({ id: 'outetts-1.0-0.6b-q4_k_m-dac-speech-f16',
    family: 'outetts', promptKind: 'outetts_v1_0', flow: 'tokens', languages: ['en'],
    sampleRate: 24000, samplesPerFrame: 320, codebooks: 2, codebookSize: 1024,
    contextTokens: 4864, maxPromptTokens: 2560, codecVoice: 'en_female_1_neutral', hiddenDimension: 1024, layers: 28, codecStoredCopies: 1,
    sampling: { temperature: 0.4, top_k: 40, top_p: 0.9, penalty_repeat: 1.1 },
    backbone: { repository: 'BricksDisplay/OuteTTS-1.0-0.6B-GGUF',
      revision: 'e22030103411c5168ab2462bcf1e291d018ae3a3', filename: 'OuteTTS-1.0-0.6B-Q4_K_M.gguf',
      sha256: 'b3fe6c5e1fee47f7c9a904592bd0ba7f59dcfd27b894c943863f70d9d9823033', bytes: 401742176 },
    codec: { repository: 'BricksDisplay/OuteTTS-1.0-0.6B-GGUF', revision: 'e22030103411c5168ab2462bcf1e291d018ae3a3',
      filename: 'codec-f16.gguf',
      sha256: '68411c7f2e605403e48f5db966f9686dfdfd602fc9cffdaadff92df2153be892', bytes: 147794080 } });
  expect(preferred.voiceModes).toBeUndefined();
  expect(preferred.builtinLanguage).toBeUndefined();
  expect(preferred.kvCache).toEqual({ heads: 8, keyDimension: 128, valueDimension: 128 });
  expect(preferred.graphReserveBytes).toBe(768 * 1024 * 1024);
  expect(estimateTtsPeakBytes(preferred)).toBe(2_510_381_888);
  expect(estimateTtsPeakBytes({ ...preferred, codecStoredCopies: 2 }))
    .toBe(estimateTtsPeakBytes(preferred) + preferred.codec.bytes);
});

it.each([undefined, false])('restores both full-file backbone allowances without the native opt-in: %s', flag => {
  for (const profile of [preferred, legacy]) {
    const fallback = { ...profile, backboneNoExtraBufferTypes: flag };
    expect(getTtsInitParameters(fallback, '/managed/voice.gguf')).not.toHaveProperty('no_extra_bufts');
    expect(estimateTtsPeakBytes(fallback) - estimateTtsPeakBytes(profile)).toBe(profile.backbone.bytes);
  }
  expect(estimateTtsPeakBytes({ ...preferred, backboneNoExtraBufferTypes: flag })).toBe(2_912_124_064);
  expect(estimateTtsPeakBytes({ ...legacy, backboneNoExtraBufferTypes: flag })).toBe(2_403_961_312);
});

it('limits CPU mapping opt-in to the two Oute profiles and the paired Chatterbox model', () => {
  for (const profile of TTS_EXECUTION_PROFILES.filter(value => ![preferred, legacy, russian].includes(value))) {
    expect(profile.backboneNoExtraBufferTypes).toBeUndefined();
    expect(getTtsInitParameters(profile, '/managed/voice.gguf')).not.toHaveProperty('no_extra_bufts');
  }
});

it('uses the paired Russian T3 assets with one sequence and the local synthetic voice', () => {
  expect(russian).toMatchObject({
    family: 'chatterbox', promptKind: 'chatterbox_multilingual', flow: 'tokens', languages: ['ru'],
    backbone: { sha256: 'bc2024ce075661f14b59289d365053899590ee934d3f4b400030aec70009d18c', bytes: 304406976 },
    codec: { sha256: '007cd458cca84f8237b3933da2ca84adcc1877ead0a1db29aba84f3699a69d29', bytes: 191850368 },
    codebooks: 1, codebookSize: 6561, sampleRate: 24000, samplesPerFrame: 960,
    maxFrames: 400, generationSteps: 401, maxPromptTokens: 768, contextTokens: 1536,
    kvCache: { heads: 16, keyDimension: 64, valueDimension: 64 },
  });
  expect(russian.reference).toBeUndefined();
  expect(russian.voiceModes).toEqual(['builtin']);
  expect(russian.builtinVoices).toEqual(['pocket-synthetic-ru-v1']);
  expect(estimateTtsPeakBytes(russian) - estimateTtsPeakBytes({ ...russian, builtinVoices: [] }))
    .toBe(61_147 * 64 + 64 * 1024 * 1024);
  expect(getTtsInitParameters(russian, '/voice.gguf')).toMatchObject({
    n_ctx: 1536, n_batch: 128, embedding: true, no_extra_bufts: true, n_parallel: 1,
    cache_type_k: 'f16', cache_type_v: 'f16', n_gpu_layers: 0, ctx_shift: false,
  });
  const override = 'codec.lm.chatterbox.sampling.cfg_weight=float:0';
  expect(getTtsVocoderParameters(russian)).toEqual({ n_batch: 512, use_gpu: false, kv_overrides: [override] });
  expect(getTtsProfileIdentity(russian, 'test')).toContain(override);
  expect(selectTtsWindow(russian, 'Привет!', 1)).toBe(russian);
  for (const profile of TTS_EXECUTION_PROFILES.filter(value => value !== russian)) {
    expect(getTtsVocoderParameters(profile)).not.toHaveProperty('kv_overrides');
  }
});

it('retains the legacy builtin artifacts and exact Qwen2 geometry separately from the default', () => {
  expect(legacy).toMatchObject({ voiceModes: ['builtin'], builtinLanguage: 'en-us', builtinVoices: ['default'], codecVoice: 'en_male_1',
    maxPromptTokens: 1536, contextTokens: 3840, codebooks: 1, codebookSize: 4096,
    hiddenDimension: 896, layers: 24, codecStoredCopies: 1, backboneNoExtraBufferTypes: true,
    sampling: { temperature: 0.1, top_k: 4, top_p: 0.9, penalty_repeat: 1.1 } });
  expect(legacy.kvCache).toEqual({ heads: 2, keyDimension: 64, valueDimension: 64 });
  expect(estimateTtsPeakBytes(legacy)).toBe(2_046_207_456);
});

it.each([preferred, legacy, russian])('admits $promptKind only for its exact backbone and codec hashes', profile => {
  expect(getTtsExecutionProfile(profile.backbone.sha256, profile.codec.sha256)).toBe(profile);
  expect(getTtsExecutionProfile(profile.backbone.sha256, '0'.repeat(64))).toBeNull();
  expect(getTtsExecutionProfile('0'.repeat(64), profile.codec.sha256)).toBeNull();
});

it('reserves a bounded smaller context only for short default utterances under pressure', () => {
  const full = estimateTtsPeakBytes(preferred);
  const compact = selectTtsWindow(preferred, 'a'.repeat(64), full - 1);
  expect(estimateTtsPeakBytes(compact)).toBe(2_334_221_120);
  expect(getTtsInitParameters(compact, '/voice.gguf')).toMatchObject({ n_ctx: 3328, ctx_shift: false });
  expect(compact.contextTokens - compact.maxPromptTokens!).toBe(compact.minimumGenerationRoom);
  expect(selectTtsWindow(preferred, 'a'.repeat(65), full - 1)).toBe(preferred);
  expect(selectTtsWindow(preferred, 'Hello.', full)).toBe(preferred);
  expect(selectTtsWindow(preferred, 'Hello.', null)).toBe(preferred);
  expect(selectTtsWindow(legacy, 'Hello.', 0)).toBe(legacy);
});

it('refuses old and mixed codec pairs without removing their registry records', () => {
  expect(RETIRED_TTS_SHA256).toHaveLength(8);
  for (let i = 0; i < RETIRED_TTS_SHA256.length; i += 2) {
    expect(getTtsExecutionProfile(RETIRED_TTS_SHA256[i], RETIRED_TTS_SHA256[i + 1])).toBeNull();
    expect(getTtsExecutionProfile(RETIRED_TTS_SHA256[i], preferred.codec.sha256)).toBeNull();
  }
});

it('retains existing conservative allocation and hidden-state policies for other families', () => {
  for (const profile of TTS_EXECUTION_PROFILES.filter(value => value.family !== 'outetts' && value !== russian)) {
    expect(profile.kvCache).toBeUndefined();
    expect(profile.codecStoredCopies).toBeUndefined();
    expect(getTtsInitParameters(profile, '/managed/voice.gguf')).toMatchObject({
      n_ctx: 4096, n_batch: 512, embedding: true });
  }
});
