import type { ContextParams, TTSCapabilities } from 'llama.rn';
import { normalizeSha256Digest } from '../utils/sha256';
import { TTS_LIMITS, type TtsFlow } from '../types/tts';
import { EN_SYNTHETIC_VOICE, getBundledVoiceInfo, RU_SYNTHETIC_VOICE } from './BundledVoiceCatalog';

export interface TtsSourceIdentity {
  readonly repository: string;
  readonly revision: string;
  readonly filename: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** Exact artifact compatibility and conservative allocation policy; not a speech receipt. */
export interface TtsExecutionProfile {
  readonly id: string;
  readonly backbone: TtsSourceIdentity;
  readonly codec: TtsSourceIdentity;
  readonly family: TTSCapabilities['family'];
  readonly promptKind: TTSCapabilities['promptKind'];
  readonly flow: TtsFlow;
  readonly languages: readonly string[];
  readonly voiceModes?: readonly ('speakerless' | 'builtin' | 'reference')[];
  /** Only allow the pinned decoder voice, even if the codec advertises more voices. */
  readonly codecVoice?: string;
  /** Language hints for the formatter and offline phonemizer. */
  readonly builtinLanguage?: string;
  readonly phonemizerLanguage?: string;
  readonly builtinVoices?: readonly string[];
  readonly maxPromptTokens?: number;
  readonly reference?: Readonly<{ sampleRate: number; maxSeconds: number; maxSamples: number }>;
  readonly sampleRate: number;
  readonly samplesPerFrame: number;
  readonly codebooks?: number;
  readonly codebookSize?: number;
  readonly latentDimension?: number;
  readonly latentFramesPerStep?: number;
  readonly generationSteps: number;
  /** Only the smaller Oute window can spend the remaining context on a short utterance. */
  readonly minimumGenerationRoom?: number;
  readonly maxFrames: number;
  readonly contextTokens: number;
  readonly hiddenDimension: number;
  readonly layers: number;
  /** Exact GGUF attention dimensions; the init below pins both caches to F16. */
  readonly kvCache?: Readonly<{ heads: number; keyDimension: number; valueDimension: number }>;
  readonly backboneEmbeddings?: boolean;
  readonly backboneBatchTokens?: number;
  /** Disable native extra buffer types for the validated CPU mmap backbone policy. */
  readonly backboneNoExtraBufferTypes?: boolean;
  /** Stored codec owners in the guarded native build, separate from decode casts. */
  readonly codecStoredCopies?: 1 | 2;
  readonly graphReserveBytes: number;
  readonly sampling: Readonly<{ temperature: number; top_k: number; top_p: number; penalty_repeat?: number }>;
}

const MiB = 1024 * 1024;
export const RUSSIAN_TTS_PROFILE_ID = 'chatterbox-mtl-q4_k_m-s3g-q4_k_m';
export const DEFAULT_TTS_PROFILE_ID = 'outetts-1.0-0.6b-q4_k_m-dac-speech-f16';
/** Registry identity for the guided install. This is not a Hugging Face repository. */
export const RECOMMENDED_TTS_MODEL_ID = 'pocket-ai/default-tts-outetts-1.0-q4_k_m-v2';

// Keep incompatible downloads out of chat discovery while the user chooses a replacement.
export const RETIRED_TTS_SHA256: readonly string[] = Object.freeze([
  'a0e2afa131b8a5029de0c653d55b71aab99744226234fcf1d80c55dade21020b',
  'f58e57eabef8d574f4d08828f0116d93341bd91a26413390b780c6f1e8491337',
  '086667b32948d618c4ddc3a36d2bdb5f40f7afbb721e51cd32b318680543965f',
  '9b08679358a172b1bf1d4f3394c8bad2779a077a9395d7cd0148dff989feb99f',
  '14049f27cd9fac6bc703d06bbfd2580ec6fdc2b23780533bb416ddaf236d993f',
  '9972d7cabd38582f0425ba898abffc6f92166154ce046a4f392654dbdad5fafa',
  'e3ba7aed5d7147dea8745da98218f2a57d5ca5b4ee408ac2146bead0b4c62f30',
  'c10e65ef981e8452c841b008892f35e1dca9cf18abd47843acad4316d5bb9b8c',
]);

export const TTS_EXECUTION_PROFILES: readonly TtsExecutionProfile[] = Object.freeze([
  Object.freeze({
    id: 'outetts-1.0-0.6b-q4_k_m-dac-speech-f16',
    backbone: Object.freeze({ repository: 'BricksDisplay/OuteTTS-1.0-0.6B-GGUF',
      revision: 'e22030103411c5168ab2462bcf1e291d018ae3a3', filename: 'OuteTTS-1.0-0.6B-Q4_K_M.gguf',
      sha256: 'b3fe6c5e1fee47f7c9a904592bd0ba7f59dcfd27b894c943863f70d9d9823033', bytes: 401742176 }),
    codec: Object.freeze({ repository: 'BricksDisplay/OuteTTS-1.0-0.6B-GGUF',
      revision: 'e22030103411c5168ab2462bcf1e291d018ae3a3', filename: 'codec-f16.gguf',
      sha256: '68411c7f2e605403e48f5db966f9686dfdfd602fc9cffdaadff92df2153be892', bytes: 147794080 }),
    family: 'outetts' as const, promptKind: 'outetts_v1_0' as const, flow: 'tokens' as const,
    languages: Object.freeze(['en']), sampleRate: 24000, samplesPerFrame: 320,
    codebooks: 2, codebookSize: 1024, generationSteps: 2304, maxFrames: 1200,
    // The paired codec adds about 1,800 prompt tokens before the user's text.
    codecVoice: 'en_female_1_neutral', maxPromptTokens: 2560, contextTokens: 4864, hiddenDimension: 1024, layers: 28,
    kvCache: Object.freeze({ heads: 8, keyDimension: 128, valueDimension: 128 }),
    // CODEC_CODES uses sampled codes, not retained backbone hidden states.
    backboneEmbeddings: false, backboneBatchTokens: 128,
    // The exact plain-code CPU profile uses mmap without an additional repacked owner.
    backboneNoExtraBufferTypes: true,
    codecStoredCopies: 1,
    graphReserveBytes: 768 * MiB,
    sampling: Object.freeze({ temperature: 0.4, top_k: 40, top_p: 0.9, penalty_repeat: 1.1 }),
  }),
  Object.freeze({
    id: RUSSIAN_TTS_PROFILE_ID,
    backbone: Object.freeze({ repository: 'BricksDisplay/Chatterbox-Multilingual-TTS-GGUF',
      revision: 'fe6b7d973a511d869b2a11ccd1d06d3d2483f0b3', filename: 'chatterbox-mtl-q4_k_m.gguf',
      sha256: 'bc2024ce075661f14b59289d365053899590ee934d3f4b400030aec70009d18c', bytes: 304406976 }),
    codec: Object.freeze({ repository: 'BricksDisplay/Chatterbox-Multilingual-TTS-GGUF',
      revision: 'fe6b7d973a511d869b2a11ccd1d06d3d2483f0b3', filename: 'codec-q4_k_m.gguf',
      sha256: '007cd458cca84f8237b3933da2ca84adcc1877ead0a1db29aba84f3699a69d29', bytes: 191850368 }),
    family: 'chatterbox' as const, promptKind: 'chatterbox_multilingual' as const, flow: 'tokens' as const,
    languages: Object.freeze(['ru']), sampleRate: 24000, samplesPerFrame: 960,
    voiceModes: Object.freeze(['builtin'] as const), builtinVoices: Object.freeze([RU_SYNTHETIC_VOICE.id]),
    // The local Russian clip conditions a single T3 sequence at 25 Hz.
    maxPromptTokens: 768, codebooks: 1, codebookSize: 6561, generationSteps: 401, maxFrames: 400,
    contextTokens: 1536, hiddenDimension: 1024, layers: 30,
    kvCache: Object.freeze({ heads: 16, keyDimension: 64, valueDimension: 64 }),
    backboneBatchTokens: 128, backboneNoExtraBufferTypes: true, graphReserveBytes: 1024 * MiB,
    sampling: Object.freeze({ temperature: 0.8, top_k: 0, top_p: 1, penalty_repeat: 1.2 }),
  }),
  Object.freeze({
    id: 'outetts-0.3-500m-q4_0-wavtokenizer-large-f16',
    backbone: Object.freeze({ repository: 'BricksDisplay/OuteTTS-0.3-500M-GGUF',
      revision: 'f30bddab2573dc33fab415f0975f2fc745e27ef1', filename: 'OuteTTS-0.3-500M-Q4_0.gguf',
      sha256: '3ce62f0b90c47aea641911ccdcee6f691701eb4bce0980700be6f6c61dc07f5a', bytes: 357753856 }),
    codec: Object.freeze({ repository: 'BricksDisplay/OuteTTS-0.3-500M-GGUF',
      revision: 'f30bddab2573dc33fab415f0975f2fc745e27ef1', filename: 'codec-f16.gguf',
      sha256: 'eb0a993d49b63b59e8d25e3b7659d4ed801b0c8c88e61b84865d143c25c2c8e3', bytes: 177950880 }),
    family: 'outetts' as const, promptKind: 'outetts_v0_3' as const, flow: 'tokens' as const,
    languages: Object.freeze(['en']), voiceModes: Object.freeze(['builtin'] as const),
    builtinLanguage: 'en-us', builtinVoices: Object.freeze(['default']), codecVoice: 'en_male_1',
    maxPromptTokens: 1536, sampleRate: 24000, samplesPerFrame: 320,
    codebooks: 1, codebookSize: 4096, generationSteps: 2304, maxFrames: 1200,
    // Pinned Qwen2 metadata: 896 hidden dimensions, 24 layers, 14 heads and 2 KV heads.
    // The complete legacy builtin prompt allowance (1536) plus generation (2304) fits exactly.
    contextTokens: 3840, hiddenDimension: 896, layers: 24,
    kvCache: Object.freeze({ heads: 2, keyDimension: 64, valueDimension: 64 }),
    backboneEmbeddings: false, backboneBatchTokens: 128,
    backboneNoExtraBufferTypes: true,
    codecStoredCopies: 1, graphReserveBytes: 768 * MiB,
    // OuteTTS 0.3.2 examples recommend temperature=0.1 and repetition_penalty=1.1.
    // https://github.com/edwko/OuteTTS/blob/0.3.2/docs/interface_v2_usage.md
    sampling: Object.freeze({ temperature: 0.1, top_k: 4, top_p: 0.9, penalty_repeat: 1.1 }),
  }),
  Object.freeze({
    id: 'bluemagpie-barbet-1b-q4_k_m-audiovae-q8_0',
    backbone: Object.freeze({ repository: 'BricksDisplay/BlueMagpie-TTS-GGUF',
      revision: '1f195f06506314c1de4a4d35cad2e77b28cfe7db', filename: 'BlueMagpie-Barbet-1B-q4_k_m.gguf',
      sha256: '5bfa46f44936cad36eaf670da4b7a162c5d5ab44cf75827d1c09e78a03d82bde', bytes: 693008608 }),
    codec: Object.freeze({ repository: 'BricksDisplay/BlueMagpie-TTS-GGUF',
      revision: '1f195f06506314c1de4a4d35cad2e77b28cfe7db', filename: 'BlueMagpie-AudioVAE-q8_0.gguf',
      sha256: '7b4c9ac08723984616e5d132ebcf99f57fec2d8aff181c24bb351a72943930f1', bytes: 1089523904 }),
    family: 'bluemagpie' as const, promptKind: 'bluemagpie' as const, flow: 'continuous_embd' as const,
    languages: Object.freeze(['zh-tw']), sampleRate: 48000, samplesPerFrame: 1920,
    latentDimension: 64, latentFramesPerStep: 4, generationSteps: 100, maxFrames: 400,
    contextTokens: 4096, hiddenDimension: 1536, layers: 28,
    graphReserveBytes: 1536 * MiB,
    sampling: Object.freeze({ temperature: 1, top_k: 40, top_p: 0.9, penalty_repeat: 1 }),
  }),
  Object.freeze({
    id: 'neutts-nano-q4_k_m-neucodec-q8_0',
    backbone: Object.freeze({ repository: 'BricksDisplay/NeuTTS-Nano-GGUF',
      revision: '3f4e5848dcfdf1a64b35e62cc609dc909c1579ce', filename: 'neutts-nano-q4_k_m.gguf',
      sha256: '37b2ef7fa05d79e32ac2161125a3a2440d5e86830b47f98b953fcefeeb39dbe2', bytes: 209571936 }),
    codec: Object.freeze({ repository: 'BricksDisplay/NeuTTS-Nano-GGUF',
      revision: '3f4e5848dcfdf1a64b35e62cc609dc909c1579ce', filename: 'codec-q8_0.gguf',
      sha256: '6d144b31b757906c15b4fca8d9637d9fbc5366d67cbc3e8421c07c2118ccb9be', bytes: 380840000 }),
    family: 'neutts' as const, promptKind: 'neutts' as const, flow: 'tokens' as const,
    languages: Object.freeze(['en']), voiceModes: Object.freeze(['builtin'] as const),
    builtinLanguage: 'en-us', phonemizerLanguage: 'en-us', builtinVoices: Object.freeze([EN_SYNTHETIC_VOICE.id]),
    // Include the reference transcript and the codec-generated speech prompt.
    maxPromptTokens: 1536, sampleRate: 24000, samplesPerFrame: 480,
    codebooks: 1, codebookSize: 65536, generationSteps: 801, maxFrames: 800,
    // Pinned GGUF metadata: llama.embedding_length=576 and llama.block_count=24.
    contextTokens: 4096, hiddenDimension: 576, layers: 24, graphReserveBytes: 768 * MiB,
    sampling: Object.freeze({ temperature: 1, top_k: 50, top_p: 1, penalty_repeat: 1 }),
  }),
  Object.freeze({
    id: 'qwen3-tts-0.6b-q4_k_m-tokenizer-q8_0',
    backbone: Object.freeze({ repository: 'BricksDisplay/Qwen3-TTS-12Hz-0.6B-GGUF',
      revision: '9e8a80cfb3b3ecf273e3f4f6ae6f634c88d5787b', filename: 'qwen3-tts-0.6b-q4_k_m.gguf',
      sha256: '59036db33f3313c6cadc1c2c544ddb85c5b4d4b378e83f6f19008f10614fb15e', bytes: 396700384 }),
    codec: Object.freeze({ repository: 'BricksDisplay/Qwen3-TTS-12Hz-0.6B-GGUF',
      revision: '9e8a80cfb3b3ecf273e3f4f6ae6f634c88d5787b', filename: 'codec-q8_0.gguf',
      sha256: '61cc5da5a10b9c87cf2339e755adbc3711b3e4ab0d1868586fa3b810dfda5fd9', bytes: 1309648960 }),
    family: 'qwen3_tts' as const, promptKind: 'qwen3_tts' as const, flow: 'talker_embd' as const,
    languages: Object.freeze(['en']), voiceModes: Object.freeze(['builtin', 'reference'] as const),
    builtinVoices: Object.freeze([EN_SYNTHETIC_VOICE.id]),
    reference: Object.freeze({ sampleRate: 24000, maxSeconds: 8, maxSamples: 192000 }),
    sampleRate: 24000, samplesPerFrame: 1920, codebooks: 16, codebookSize: 2048,
    generationSteps: 201, maxFrames: 200, contextTokens: 4096, hiddenDimension: 1024,
    layers: 28, graphReserveBytes: 1536 * MiB,
    sampling: Object.freeze({ temperature: 0.9, top_k: 50, top_p: 1, penalty_repeat: 1.05 }),
  }),
]);

export const DEFAULT_TTS_PROFILE = TTS_EXECUTION_PROFILES.find(entry => entry.id === DEFAULT_TTS_PROFILE_ID)!;

const shortOuteProfile = Object.freeze({ ...DEFAULT_TTS_PROFILE,
  maxPromptTokens: 2304, contextTokens: 3328, minimumGenerationRoom: 1024 });

/** Only change the actual KV allocation, never the OS budget or the other reserves. */
export function selectTtsWindow(profile: TtsExecutionProfile, text: string, budget: number | null): TtsExecutionProfile {
  if (profile !== DEFAULT_TTS_PROFILE || budget === null || !Number.isFinite(budget)
    || text.length > 64 || budget >= estimateTtsPeakBytes(profile)) return profile;
  return shortOuteProfile;
}

// A versioned local id lets a new pair coexist with an older installation until its
// owner removes it. Keep ordinary catalog ids for models with no conflicting download.
export function getTtsSetupModelId(profile: TtsExecutionProfile): string {
  if (profile.id === DEFAULT_TTS_PROFILE_ID) return RECOMMENDED_TTS_MODEL_ID;
  if (profile.family === 'neutts' || profile.family === 'qwen3_tts') return `pocket-ai/${profile.id}-v2`;
  return profile.backbone.repository;
}

/** Resolve only local aliases. An actual catalog repository keeps its normal lookup. */
export function getManagedTtsRepository(id: string): string | undefined {
  if (id === 'pocket-ai/default-tts-outetts-1.0-q4_k_m') return 'OuteAI/OuteTTS-1.0-0.6B-GGUF';
  return TTS_EXECUTION_PROFILES.find(profile =>
    profile.backbone.repository !== id && getTtsSetupModelId(profile) === id)?.backbone.repository;
}

export function getTtsExecutionProfile(backboneSha: unknown, codecSha: unknown): TtsExecutionProfile | null {
  const backbone = typeof backboneSha === 'string' ? normalizeSha256Digest(backboneSha) : null;
  const codec = typeof codecSha === 'string' ? normalizeSha256Digest(codecSha) : null;
  return TTS_EXECUTION_PROFILES.find(profile => profile.backbone.sha256 === backbone && profile.codec.sha256 === codec) ?? null;
}

export function getTtsInitParameters(profile: TtsExecutionProfile, path: string): ContextParams {
  // Codec-LM and continuous backbones need hidden states. Plain Oute DAC uses codes.
  return { model: path, n_ctx: profile.contextTokens, n_batch: profile.backboneBatchTokens ?? 512, n_ubatch: 128, n_threads: 4,
    n_gpu_layers: 0, embedding: profile.backboneEmbeddings ?? true, embd_normalize: -1, pooling_type: 'none', ctx_shift: false,
    ...(profile.kvCache ? { cache_type_k: 'f16' as const, cache_type_v: 'f16' as const } : {}),
    ...(profile.backboneNoExtraBufferTypes === true ? { no_extra_bufts: true } : {}),
    use_mmap: true, use_mlock: false, n_parallel: 1,
    state_cache_budget_mb: 0, state_cache_max_checkpoints: 8 };
}

export function estimateTtsPeakBytes(profile: TtsExecutionProfile): number {
  // Budget one codec for plain DAC/WavTokenizer and a second owner for other paths.
  // Reserve full-file F32 casts in addition to stored F16 weights for DAC decode,
  // working graphs, KV/hidden states, native output + JS number[] + encoded WAV + player buffers.
  // This is deliberately low-confidence; unknown artifact pairs receive no estimate/admission.
  const initParams = getTtsInitParameters(profile, '<managed-backbone>');
  const backboneCopies = profile.backboneNoExtraBufferTypes === true
    && initParams.no_extra_bufts === true && initParams.n_gpu_layers === 0
    && initParams.use_mmap === true && initParams.use_mlock === false ? 1 : 2;
  const kvAndHiddens = profile.kvCache
    ? profile.contextTokens * profile.layers * profile.kvCache.heads
      * (profile.kvCache.keyDimension + profile.kvCache.valueDimension) * 2
      + (profile.backboneEmbeddings === false ? 0
        : (profile.contextTokens + profile.generationSteps) * profile.hiddenDimension * 16)
    : profile.contextTokens * profile.hiddenDimension * profile.layers * 8;
  const payload = TTS_LIMITS.pcmSamples * (4 + 8 + 2 + 8) + 16 * MiB;
  // Saved materialization/preparation can overlap A and is admitted separately. During
  // TTS, account for retained PCM, the F32 bridge and the speaker encoder workspace.
  // The profile graph reserve still covers full codec/LM working graphs and possible F32 weights.
  const referenceSamples = Math.max(profile.reference?.maxSamples ?? 0,
    ...(profile.builtinVoices ?? []).map(id => getBundledVoiceInfo(id)?.sampleCount ?? 0));
  const reference = referenceSamples ? referenceSamples * 64 + 64 * MiB : 0;
  return Math.ceil(profile.backbone.bytes * backboneCopies + profile.codec.bytes * ((profile.codecStoredCopies ?? 2) + 2)
    + profile.graphReserveBytes + kvAndHiddens + payload + reference + 256 * MiB);
}

export function getTtsVocoderParameters(profile: TtsExecutionProfile) {
  return {
    use_gpu: false, n_batch: 512,
    // Disable T3 guidance so generation fits one sequence and one KV cache.
    ...(profile.promptKind === 'chatterbox_multilingual'
      ? { kv_overrides: ['codec.lm.chatterbox.sampling.cfg_weight=float:0'] } : {}),
  };
}

export function getTtsProfileIdentity(profile: TtsExecutionProfile, runtimeIdentity: unknown): string {
  return JSON.stringify([profile, getTtsInitParameters(profile, '<managed-backbone>'),
    getTtsVocoderParameters(profile), TTS_LIMITS, runtimeIdentity]);
}
