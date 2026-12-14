import { EN_SYNTHETIC_VOICE, RU_SYNTHETIC_VOICE } from '../../src/services/BundledVoiceCatalog';
import { getBundledSyntheticVoice } from '../../src/services/BundledSyntheticVoice';
import { phonemizeSpeech } from '../../src/services/TtsPhonemizer';
import type { LlamaContext, LlamaSpeaker, NativeCompletionResult, TTSCapabilities } from 'llama.rn';
import { synthesizeTtsOnContext, validateTtsAudioPayload, validateTtsCompletion } from '../../src/services/TtsSynthesisRuntime';
import { selectTtsWindow, TTS_EXECUTION_PROFILES, type TtsExecutionProfile } from '../../src/services/TtsExecutionProfiles';
import { TTS_LIMITS, TtsError, type TtsObservation, type TtsPhase } from '../../src/types/tts';
import type { LlamaCompletionResult } from '../../src/services/LlamaRuntimeAdapter';

jest.mock('../../src/services/TtsPhonemizer', () => ({ phonemizeSpeech: jest.fn(async (text: string) => 'phones:' + text) }));
jest.mock('../../src/services/BundledSyntheticVoice', () => ({ getBundledSyntheticVoice: jest.fn() }));
type FormattedAudio = Awaited<ReturnType<LlamaContext['getFormattedAudioCompletion']>>;
const tokensProfile = TTS_EXECUTION_PROFILES.find(profile => profile.flow === 'tokens')!;
const continuousProfile = TTS_EXECUTION_PROFILES.find(profile => profile.flow === 'continuous_embd')!;
const neuProfile = TTS_EXECUTION_PROFILES.find(profile => profile.family === 'neutts')!;
const qwenProfile = TTS_EXECUTION_PROFILES.find(profile => profile.family === 'qwen3_tts')!;
const russianProfile = TTS_EXECUTION_PROFILES.find(profile => profile.promptKind === 'chatterbox_multilingual')!;

function completed(overrides: Partial<NativeCompletionResult> = {}): NativeCompletionResult {
  return {
    text: '<|c1_1|><|c2_2|>', content: '', reasoning_content: '', tool_calls: [], chat_format: 0,
    tokens_predicted: 4, tokens_evaluated: 3, draft_tokens: 0, draft_tokens_accepted: 0,
    truncated: false, stopped_eos: true, stopped_word: '', stopped_limit: 0, stopping_word: '',
    context_full: false, interrupted: false, tokens_cached: 0,
    timings: { cache_n: 0, prompt_n: 3, prompt_ms: 1, prompt_per_token_ms: 1,
      prompt_per_second: 3, predicted_n: 4, predicted_ms: 1, predicted_per_token_ms: 1, predicted_per_second: 4 },
    audio_tokens: [1, 2, 3, 4], ...overrides,
  };
}

function capabilities(profile: TtsExecutionProfile): TTSCapabilities {
  const fromAudio = ['neutts', 'qwen3_tts', 'chatterbox'].includes(profile.family);
  return { type: 1, family: profile.family, promptKind: profile.promptKind,
    requiresPhonemes: Boolean(profile.phonemizerLanguage), defaultLanguage: profile.languages[0],
    canSpeakerFromAudio: fromAudio, usesRefText: fromAudio, needsVoice: fromAudio, canTakeInstruct: false,
    builtinVoices: profile.codecVoice ? [{ name: profile.codecVoice, isDefault: true, refText: 'fixed' }] : [] };
}

function formatted(profile = tokensProfile): FormattedAudio {
  const core = { prompt: profile === qwenProfile ? '<__voice__><__codec:text__>hello' : 'native speech prompt',
    embedding: profile.flow !== 'tokens', grammar: 'native audio grammar' };
  return { ...core, flow: 'tokens', completionParams: { ...core,
    ...(profile === neuProfile ? { logit_bias: new Float32Array([0, -Infinity, 0]), n_min_predict: 25 } : {}) } };
}

function nativeContext(profile: TtsExecutionProfile = tokensProfile) {
  const speaker = { id: 7, family: profile.family, release: jest.fn(async () => undefined) };
  const native = {
    model: { metadata: { 'general.architecture': 'qwen2', 'tokenizer.ggml.model': 'gpt2', 'tokenizer.ggml.pre': 'qwen2' } },
    initVocoder: jest.fn(async (_params: Parameters<LlamaContext['initVocoder']>[0]) => true),
    isVocoderEnabled: jest.fn(async () => true),
    getTTSCapabilities: jest.fn(async () => capabilities(profile)),
    getFormattedAudioCompletion: jest.fn(async (_options: Parameters<LlamaContext['getFormattedAudioCompletion']>[0]) => formatted(profile)),
    tokenize: jest.fn(async (_text: string) => ({ tokens: [5, 6, 7], has_media: false })),
    getAudioSampleRate: jest.fn(async () => profile.sampleRate),
    completion: jest.fn(async (_params: Parameters<LlamaContext['completion']>[0]) => completed()),
    stopCompletion: jest.fn(async () => undefined),
    decodeAudioTokens: jest.fn(async (_codes: Int32Array) => [0.25, -0.5, 0.75]),
    decodeAudioLatents: jest.fn(async (_values: Float32Array) => [0.25, -0.5, 0.75]),
    releaseVocoder: jest.fn(async () => undefined),
    createSpeaker: jest.fn(async (_config: Parameters<LlamaContext['createSpeaker']>[0]) => speaker as unknown as LlamaSpeaker),
  };
  const context = native as unknown as LlamaContext;
  return { native, context, speaker };
}

function options(profile: TtsExecutionProfile = tokensProfile) {
  const text = profile.languages[0] === 'zh-tw' ? '請朗讀這句話。' : profile.languages[0] === 'ru' ? 'Добрый день!' : 'Please speak this exact text.';
  return { text, language: profile.languages[0], codecPath: '/private/codec.gguf', assertCurrent: jest.fn(),
    ...(profile === russianProfile ? { voice: { kind: 'builtin' as const, voice: RU_SYNTHETIC_VOICE.id } } : {}) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((next, fail) => { resolve = next; reject = fail; });
  return { promise, resolve, reject };
}

async function until(predicate: () => boolean) {
  for (let index = 0; index < 200 && !predicate(); index++) await Promise.resolve();
  expect(predicate()).toBe(true);
}

async function flush() {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(phonemizeSpeech).mockImplementation(async text => 'phones:' + text);
  jest.mocked(getBundledSyntheticVoice).mockImplementation(async name => {
    const voice = name === RU_SYNTHETIC_VOICE.id ? RU_SYNTHETIC_VOICE : EN_SYNTHETIC_VOICE;
    return { samples: new Float32Array(voice.sampleCount).fill(0.125), sampleRate: voice.sampleRate, transcript: voice.transcript };
  });
});

function referenceOptions() {
  return { ...options(qwenProfile), referenceAudio: { samples: Array(4800).fill(0.25), sampleRate: 24000 },
    voice: { kind: 'reference' as const, source: { kind: 'temporary' as const, sourceUri: 'file:///reference.wav',
      sourceSha256: 'c'.repeat(64), durationMs: 200, consent: true as const } } };
}
function qwenContext() {
  const { native, context, speaker } = nativeContext(qwenProfile);
  const receipt = formatted(qwenProfile);
  native.getFormattedAudioCompletion.mockResolvedValue(receipt);
  native.completion.mockResolvedValue(completed({ audio_tokens: Array(16).fill(2) }));
  return { native, context, speaker, receipt };
}

it.each(['temporary', 'synthetic'])('uses the same %s speaker in formatting and inference and releases it before the codec', async mode => {
  const { native, context, speaker, receipt } = qwenContext();
  const observe = jest.fn();
  const request = mode === 'temporary' ? referenceOptions()
    : { ...options(qwenProfile), voice: { kind: 'builtin' as const, voice: EN_SYNTHETIC_VOICE.id } };
  const expected = mode === 'temporary' ? 0.25 : 0.125;
  let firstSample: number | undefined;
  native.createSpeaker.mockImplementation(async config => {
    firstSample = config.refAudio[0];
    return speaker as unknown as LlamaSpeaker;
  });
  await synthesizeTtsOnContext(context, qwenProfile, { ...request, observe });
  expect(firstSample).toBe(expected);
  expect(native.createSpeaker).toHaveBeenCalledWith({ refAudio: expect.any(Float32Array), refAudioSampleRate: 24000 });
  expect(native.createSpeaker.mock.calls[0][0].refAudio[0]).toBe(0);
  expect(native.getFormattedAudioCompletion.mock.calls[0][0].speaker).toBe(speaker);
  expect(native.completion.mock.calls[0][0].speaker).toBe(speaker);
  expect(native.tokenize).toHaveBeenCalledWith(receipt.prompt);
  expect(native.completion).toHaveBeenCalledWith(expect.objectContaining({ prompt: receipt.prompt, embedding: true, n_predict: 201 }), undefined);
  expect(native.decodeAudioTokens).toHaveBeenCalledWith(new Int32Array(16).fill(2));
  expect(speaker.release.mock.invocationCallOrder[0]).toBeLessThan(native.releaseVocoder.mock.invocationCallOrder[0]);
  for (const operation of ['formatter', 'completion']) {
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({ operation, phase: 'settled', speakerPassed: true }));
  }
  expect(JSON.stringify(observe.mock.calls)).not.toMatch(/speakerId|speakerRows|speakerBaked|reference\.wav|refAudio/u);
});

it.each([{ id: -1 }, { id: 1.5 }, { family: 'neutts' }])('rejects invalid owned handles %j and releases them', async change => {
  const { native, context, speaker } = qwenContext();
  native.createSpeaker.mockResolvedValue({ ...speaker, ...change } as unknown as LlamaSpeaker);
  await expect(synthesizeTtsOnContext(context, qwenProfile, referenceOptions())).rejects.toMatchObject({ code: 'reference_invalid' });
  expect(native.getFormattedAudioCompletion).not.toHaveBeenCalled();
  expect(native.completion).not.toHaveBeenCalled();
  expect(speaker.release).toHaveBeenCalledTimes(1);
});

it('refuses a Qwen Base receipt without a voice marker', async () => {
  const { native, context, speaker, receipt } = qwenContext();
  native.getFormattedAudioCompletion.mockResolvedValue({ ...receipt, prompt: 'silence',
    completionParams: { ...receipt.completionParams, prompt: 'silence' } });
  await expect(synthesizeTtsOnContext(context, qwenProfile, referenceOptions())).rejects.toMatchObject({ code: 'codec_incompatible' });
  expect(native.completion).not.toHaveBeenCalled();
  expect(speaker.release).toHaveBeenCalledTimes(1);
});

it('retains an uncertain speaker for confirmed context destruction and never explicitly frees its codec first', async () => {
  const { native, context, speaker } = qwenContext();
  speaker.release.mockRejectedValue(new Error('native release uncertainty'));
  await expect(synthesizeTtsOnContext(context, qwenProfile, referenceOptions())).rejects.toMatchObject({ code: 'release_failed' });
  expect(speaker.release).toHaveBeenCalledTimes(1);
  expect(native.releaseVocoder).not.toHaveBeenCalled();
});

it('preserves the controlled cause when both reference processing and speaker release fail', async () => {
  const { native, context, speaker } = qwenContext();
  native.getFormattedAudioCompletion.mockRejectedValue(new TtsError('reference_invalid'));
  speaker.release.mockRejectedValue(new Error('native release uncertainty'));
  await expect(synthesizeTtsOnContext(context, qwenProfile, referenceOptions()))
    .rejects.toMatchObject({ code: 'reference_invalid', cleanupError: { code: 'release_failed' } });
  expect(native.releaseVocoder).not.toHaveBeenCalled();
});

it.each(['create', 'formatter'] as const)('drains late %s on cancellation and releases its real speaker before vocoder', async stage => {
  const { native, context, speaker, receipt } = qwenContext();
  const gate = deferred<void>();
  if (stage === 'create') native.createSpeaker.mockImplementation(async () => { await gate.promise; return speaker as unknown as LlamaSpeaker; });
  if (stage === 'formatter') native.getFormattedAudioCompletion.mockImplementation(async () => { await gate.promise; return receipt as unknown as FormattedAudio; });
  const controller = new AbortController();
  const work = synthesizeTtsOnContext(context, qwenProfile, { ...referenceOptions(), signal: controller.signal });
  const rejected = expect(work).rejects.toMatchObject({ code: 'cancelled' });
  await until(() => stage === 'create' ? native.createSpeaker.mock.calls.length > 0
    : native.getFormattedAudioCompletion.mock.calls.length > 0);
  controller.abort(); await flush();
  expect(native.releaseVocoder).not.toHaveBeenCalled();
  gate.resolve(); await rejected;
  expect(native.completion).not.toHaveBeenCalled();
  expect(speaker.release.mock.invocationCallOrder[0]).toBeLessThan(native.releaseVocoder.mock.invocationCallOrder[0]);
});

it('conditions a single Russian T3 sequence on the same ephemeral speaker through format and decode', async () => {
  const { native, context, speaker } = nativeContext(russianProfile);
  const text = 'Ёлка у реки. Версия API 2.0.';
  const tagged = '[ru]' + text.toLowerCase().normalize('NFKD');
  const core = { prompt: '<__voice__>' + tagged.replace(/ /gu, '[SPACE]'), embedding: true };
  native.getFormattedAudioCompletion.mockResolvedValue({ ...core, flow: 'tokens', completionParams: core });
  native.completion.mockResolvedValue(completed({ audio_tokens: [0, 6560] }));
  await synthesizeTtsOnContext(context, russianProfile, { ...options(russianProfile), text });
  expect(native.initVocoder).toHaveBeenCalledWith({ path: '/private/codec.gguf', use_gpu: false, n_batch: 512,
    kv_overrides: ['codec.lm.chatterbox.sampling.cfg_weight=float:0'] });
  expect(native.getFormattedAudioCompletion).toHaveBeenCalledWith({ prompt: tagged, language: 'ru', speaker });
  expect(native.tokenize).toHaveBeenCalledWith(core.prompt);
  expect(native.completion.mock.calls[0][0]).toMatchObject({ ...core, n_predict: 401, temperature: 0.8, penalty_repeat: 1.2 });
  expect(native.completion.mock.calls[0][0].speaker).toBe(speaker);
  expect(native.decodeAudioTokens).toHaveBeenCalledWith(new Int32Array([0, 6560]));
  expect(getBundledSyntheticVoice).toHaveBeenCalledWith(RU_SYNTHETIC_VOICE.id);
  expect(native.createSpeaker).toHaveBeenCalledWith({ refAudio: expect.any(Float32Array), refAudioSampleRate: 16000 });
  const reference = native.createSpeaker.mock.calls[0][0].refAudio!;
  expect(reference).toHaveLength(61_147);
  expect(reference.every(sample => sample === 0)).toBe(true);
  expect(phonemizeSpeech).not.toHaveBeenCalled();
  expect(speaker.release).toHaveBeenCalledTimes(1);
});

it.each([undefined, { kind: 'builtin' as const, voice: EN_SYNTHETIC_VOICE.id }])(
  'refuses missing or mismatched Russian conditioning without switching to the codec default', async voice => {
    const { native, context } = nativeContext(russianProfile);
    await expect(synthesizeTtsOnContext(context, russianProfile, { ...options(russianProfile), voice }))
      .rejects.toMatchObject({ code: 'voice_unavailable' });
    expect(native.createSpeaker).not.toHaveBeenCalled();
    expect(native.completion).not.toHaveBeenCalled();
    expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
  });

it('stops before generation if the bundled Russian clip is unavailable', async () => {
  const { native, context } = nativeContext(russianProfile);
  jest.mocked(getBundledSyntheticVoice).mockRejectedValueOnce(new TtsError('voice_unavailable'));
  await expect(synthesizeTtsOnContext(context, russianProfile, options(russianProfile)))
    .rejects.toMatchObject({ code: 'voice_unavailable' });
  expect(native.createSpeaker).not.toHaveBeenCalled();
  expect(native.completion).not.toHaveBeenCalled();
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it.each(['[ru]привет', 'текст [EN] ещё', '［ｒｕ］текст', '<__voice__>текст', 'текст <__codec:text__>', 'Only English'])(
  'refuses a spoofed T3 marker or incompatible text before native initialization: %s', async text => {
    const { native, context } = nativeContext(russianProfile);
    await expect(synthesizeTtsOnContext(context, russianProfile, { ...options(russianProfile), text }))
      .rejects.toMatchObject({ code: 'language_unsupported' });
    expect(native.initVocoder).not.toHaveBeenCalled();
  });

it('rejects an unlisted speech language even when the script is ambiguous', async () => {
  const { native, context } = nativeContext(russianProfile);
  await expect(synthesizeTtsOnContext(context, russianProfile, { ...options(russianProfile), language: 'en', text: '1, 2, 3' }))
    .rejects.toMatchObject({ code: 'language_unsupported' });
  expect(native.initVocoder).not.toHaveBeenCalled();
});

it.each([{ prompt: '[ru]текст', embedding: true }, { prompt: '<__voice__>[ru]текст', embedding: false }])(
  'refuses T3 formatting without its conditioning or hidden-state flag %j', async core => {
    const { native, context, speaker } = nativeContext(russianProfile);
    native.getFormattedAudioCompletion.mockResolvedValue({ ...core, flow: 'tokens', completionParams: core });
    await expect(synthesizeTtsOnContext(context, russianProfile, options(russianProfile)))
      .rejects.toMatchObject({ code: 'codec_incompatible' });
    expect(speaker.release).toHaveBeenCalledTimes(1);
    expect(native.completion).not.toHaveBeenCalled();
    expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
  });

it('bounds T3 speech codes to 400 frames at 25 Hz before native decoding', () => {
  const validate = (audio_tokens: number[]) => validateTtsAudioPayload({ audio_tokens }, 'tokens', russianProfile, 24000);
  expect(validate(Array(400).fill(6560)).frames).toBe(400);
  expect(() => validate(Array(401).fill(0))).toThrow('payload_invalid');
  expect(() => validate([6561])).toThrow('payload_invalid');
});

it('bounds Qwen16 codebook frames to 16 seconds before native decoding', () => {
  expect(validateTtsAudioPayload({ audio_tokens: Array(3200).fill(2) }, 'talker_embd', qwenProfile, 24000).frames).toBe(200);
  expect(() => validateTtsAudioPayload({ audio_tokens: Array(3216).fill(2) }, 'talker_embd', qwenProfile, 24000)).toThrow('payload_invalid');
  expect(() => validateTtsAudioPayload({ audio_tokens: [2048, ...Array(15).fill(2)] }, 'talker_embd', qwenProfile, 24000)).toThrow('payload_invalid');
});

it('phonemizes the bundled reference and target independently and preserves both native constraints', async () => {
  const { native, context, speaker } = nativeContext(neuProfile);
  const receipt = formatted(neuProfile);
  native.getFormattedAudioCompletion.mockImplementation(async config => {
    expect(config.speaker).toBe(speaker);
    expect(await config.phonemizer?.(config.prompt, config.language!)).toBe('phones:' + options(neuProfile).text);
    return receipt;
  });
  await synthesizeTtsOnContext(context, neuProfile, { ...options(neuProfile), voice: { kind: 'builtin', voice: EN_SYNTHETIC_VOICE.id } });
  const transcript = 'The quiet river flows beside the old bridge.';
  expect(jest.mocked(phonemizeSpeech).mock.calls.map(call => call[0])).toEqual([transcript, options(neuProfile).text]);
  expect(native.createSpeaker).toHaveBeenCalledWith({ refText: 'phones:' + transcript,
    refAudio: expect.any(Float32Array), refAudioSampleRate: 24000 });
  const params = native.completion.mock.calls[0][0];
  expect(params.speaker).toBe(speaker);
  expect(params.logit_bias).toBe(receipt.completionParams.logit_bias);
  expect(params).toMatchObject({ grammar: receipt.grammar, n_min_predict: 25, n_predict: 801 });
  expect(speaker.release).toHaveBeenCalledTimes(1);
  await expect(synthesizeTtsOnContext(context, neuProfile, { ...options(neuProfile), language: 'de', voice: { kind: 'builtin', voice: EN_SYNTHETIC_VOICE.id } }))
    .rejects.toMatchObject({ code: 'language_unsupported' });
});

it.each([
  { n_min_predict: -1 }, { n_min_predict: 0 }, { n_min_predict: 1.5 }, { n_min_predict: 801 },
  { logit_bias: undefined }, { logit_bias: [0, -Infinity] }, { logit_bias: new Float32Array([NaN, 0, -Infinity]) },
  { logit_bias: new Float32Array([0, Infinity, -Infinity]) }, { logit_bias: new Float32Array([-Infinity]) },
  { logit_bias: new Float32Array([0]) }, { grammar: undefined }, { prompt: 'changed' }, { embedding: true },
])('rejects invalid Neu completion controls %j before inference', async change => {
  const { native, context, speaker } = nativeContext(neuProfile);
  const receipt = formatted(neuProfile);
  native.getFormattedAudioCompletion.mockResolvedValue({ ...receipt,
    completionParams: { ...receipt.completionParams, ...change } } as FormattedAudio);
  await expect(synthesizeTtsOnContext(context, neuProfile,
    { ...options(neuProfile), voice: { kind: 'builtin', voice: EN_SYNTHETIC_VOICE.id } }))
    .rejects.toMatchObject({ code: 'codec_incompatible' });
  expect(native.completion).not.toHaveBeenCalled();
  expect(speaker.release).toHaveBeenCalledTimes(1);
});

it('does not let undocumented formatter fields override the bounded completion', async () => {
  const { native, context } = nativeContext();
  const receipt = formatted();
  Object.assign(receipt.completionParams, { n_predict: -1, temperature: 999, speaker: 'unknown', tools: [{}] });
  native.getFormattedAudioCompletion.mockResolvedValue(receipt);
  await synthesizeTtsOnContext(context, tokensProfile, options());
  expect(native.completion.mock.calls[0][0]).toMatchObject({ n_predict: tokensProfile.generationSteps,
    temperature: tokensProfile.sampling.temperature, speaker: tokensProfile.codecVoice });
  expect(native.completion.mock.calls[0][0]).not.toHaveProperty('tools');
});

it('passes the paired Oute0.3 codec voice and sampling policy through the native adapter', async () => {
  const profile = TTS_EXECUTION_PROFILES.find(value => value.promptKind === 'outetts_v0_3')!;
  const { native, context } = nativeContext(profile);
  await synthesizeTtsOnContext(context, profile, { ...options(profile), voice: { kind: 'builtin', voice: 'default' } });
  expect(native.getFormattedAudioCompletion).toHaveBeenCalledWith(expect.objectContaining({ speaker: 'en_male_1', language: 'en-us' }));
  expect(native.completion).toHaveBeenCalledTimes(1);
  expect(native.completion.mock.calls[0][0]).toMatchObject({ speaker: 'en_male_1', temperature: 0.1, penalty_repeat: 1.1,
    top_k: 4, top_p: 0.9, min_p: 0.05, seed: 42, n_threads: 4 });
});

it('maps the formatter prompt/grammar/embedding to one completion and decodes only its actual audio_tokens', async () => {
  const { native, context } = nativeContext();
  const source = completed({ text: '<|c1_999|><|c2_998|>', audio_tokens: [11, 12, 13, 14] });
  native.completion.mockResolvedValue(source);
  const phases: TtsPhase[] = [];
  const request = options();
  const result = await synthesizeTtsOnContext(context, tokensProfile, { ...request, onPhase: phase => phases.push(phase) });

  expect(native.getFormattedAudioCompletion).toHaveBeenCalledWith({ prompt: request.text, language: request.language, speaker: 'en_female_1_neutral' });
  expect(native.completion).toHaveBeenCalledTimes(1);
  expect(native.completion.mock.calls[0][0]).toMatchObject({
    prompt: 'native speech prompt', grammar: 'native audio grammar', embedding: false,
    n_predict: tokensProfile.generationSteps, temperature: tokensProfile.sampling.temperature,
    stop: [], speaker: tokensProfile.codecVoice, ignore_eos: false, n_probs: 0, prefill_text: '', enable_thinking: false,
  });
  expect(native.completion.mock.calls[0][0]).not.toHaveProperty('messages');
  expect(native.completion.mock.calls[0][0]).not.toHaveProperty('tools');
  expect(native.decodeAudioTokens).toHaveBeenCalledWith(Int32Array.from(source.audio_tokens!));
  expect(native.decodeAudioLatents).not.toHaveBeenCalled();
  expect(result).toEqual({ samples: [0.25, -0.5, 0.75], sampleRate: 24000, flow: 'tokens', audioElements: 4, promptTokens: 3 });
  expect(phases).toEqual(['loading', 'synthesizing', 'decoding', 'releasing']);
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it('passes frame-major BlueMagpie audio latents unchanged to the typed decoder', async () => {
  const { native, context } = nativeContext(continuousProfile);
  const latents = Array.from({ length: 256 }, (_, index) => index % 2 ? -4 : 5);
  native.completion.mockResolvedValue(completed({ audio_tokens: undefined, audio_latents: latents }));
  const result = await synthesizeTtsOnContext(context, continuousProfile, options(continuousProfile));
  expect(native.completion.mock.calls[0][0]).toMatchObject({ embedding: true, prompt: 'native speech prompt', grammar: 'native audio grammar' });
  expect(native.decodeAudioLatents).toHaveBeenCalledWith(Float32Array.from(latents));
  expect(native.decodeAudioTokens).not.toHaveBeenCalled();
  expect(result).toMatchObject({ flow: 'continuous_embd', audioElements: latents.length, sampleRate: 48000 });
});

it('does not manufacture grammar when the formatter omits it', async () => {
  const { native, context } = nativeContext();
  const core = { prompt: 'exact prompt', embedding: false };
  native.getFormattedAudioCompletion.mockResolvedValue({ ...core, flow: 'tokens', completionParams: core });
  await synthesizeTtsOnContext(context, tokensProfile, options());
  expect(native.completion.mock.calls[0][0]).not.toHaveProperty('grammar');
});

it('requires the voice bundled with the pinned Oute codec', async () => {
  const { native, context } = nativeContext();
  native.getTTSCapabilities.mockResolvedValue({ ...capabilities(tokensProfile), builtinVoices: [] });
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'voice_unavailable' });
  expect(native.createSpeaker).not.toHaveBeenCalled();
  expect(native.getFormattedAudioCompletion).not.toHaveBeenCalled();
  expect(native.completion).not.toHaveBeenCalled();
});

it('fails requiresPhonemes before formatting or completion without a ready phonemizer', async () => {
  const { native, context } = nativeContext();
  native.getTTSCapabilities.mockResolvedValue({ ...capabilities(tokensProfile), requiresPhonemes: true });
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'prerequisite_missing' });
  expect(native.getFormattedAudioCompletion).not.toHaveBeenCalled();
  expect(native.completion).not.toHaveBeenCalled();
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it.each(['', 'unknown', 'continuous_embd'])('rejects unknown or profile-incompatible formatter flow %s', async flow => {
  const { native, context } = nativeContext();
  native.getFormattedAudioCompletion.mockResolvedValue({ ...formatted(), flow } as FormattedAudio);
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'codec_incompatible' });
  expect(native.completion).not.toHaveBeenCalled();
  expect(native.decodeAudioTokens).not.toHaveBeenCalled();
});

it('rejects continuous flow without the formatter embedding flag', async () => {
  const { native, context } = nativeContext(continuousProfile);
  native.getFormattedAudioCompletion.mockResolvedValue(formatted());
  await expect(synthesizeTtsOnContext(context, continuousProfile, options(continuousProfile))).rejects.toMatchObject({ code: 'codec_incompatible' });
  expect(native.completion).not.toHaveBeenCalled();
});

it.each([
  { stopped_eos: false, stopped_limit: false },
  { stopped_eos: undefined }, { interrupted: true }, { context_full: true },
  { truncated: true }, { stopped_limit: true }, { stopped_word: true },
] satisfies LlamaCompletionResult[])('rejects partial completion flags %j before decode', async flags => {
  expect(() => validateTtsCompletion({ ...completed(), ...flags })).toThrow('generation_incomplete');
});

it('rejects limit-like completion with all stop flags false when EOS is absent', async () => {
  const { native, context } = nativeContext();
  native.completion.mockResolvedValue(completed({ stopped_eos: false, stopped_limit: 0, stopped_word: '' }));
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'generation_incomplete' });
  expect(native.decodeAudioTokens).not.toHaveBeenCalled();
});

it.each([undefined, [], [1], [-1, 1], [1024, 1], [0.5, 1], [Number.NaN, 1], [Number.POSITIVE_INFINITY, 1]])
('rejects invalid token payload %j without decoder repair', audio_tokens => {
  expect(() => validateTtsAudioPayload({ audio_tokens }, 'tokens', tokensProfile, tokensProfile.sampleRate)).toThrow('payload_invalid');
});

it.each([
  { audio_latents: [] }, { audio_latents: [1] }, { audio_latents: Array(64).fill(1) },
  { audio_latents: Array(256).fill(NaN) }, { audio_latents: Array(256).fill(Infinity) },
  { audio_latents: Array(256).fill(Number.MAX_VALUE) }, { audio_latents: Array(256).fill(1), audio_tokens: [1] },
  { audio_latents: Array(25600 + 256).fill(1) },
] satisfies LlamaCompletionResult[])('rejects malformed continuous payload %#', result => {
  expect(() => validateTtsAudioPayload(result, 'continuous_embd', continuousProfile, continuousProfile.sampleRate)).toThrow('payload_invalid');
});

it('rejects a native non-array audio payload through the real completion adapter', async () => {
  const { native, context } = nativeContext();
  native.completion.mockResolvedValue({ ...completed(), audio_tokens: '1,2,3,4' } as unknown as NativeCompletionResult);
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'native_failed' });
  expect(native.decodeAudioTokens).not.toHaveBeenCalled();
});

it('bounds code count before native decode', async () => {
  const { native, context } = nativeContext();
  native.completion.mockResolvedValue(completed({ audio_tokens: Array((tokensProfile.maxFrames + 1) * tokensProfile.codebooks!).fill(1) }));
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'payload_invalid' });
  expect(native.decodeAudioTokens).not.toHaveBeenCalled();
});

it('bounds predicted PCM and duration from frame count before decoder allocation', async () => {
  const profile = { ...continuousProfile, maxFrames: 500 };
  const { native, context } = nativeContext(profile);
  native.completion.mockResolvedValue(completed({ audio_tokens: undefined, audio_latents: Array(profile.latentDimension! * 404).fill(0.25) }));
  await expect(synthesizeTtsOnContext(context, profile, options(profile))).rejects.toMatchObject({ code: 'input_too_large' });
  expect(native.decodeAudioLatents).not.toHaveBeenCalled();
});

it.each([8000, 16000, 44100, 96000])('uses codec-reported sample rate %s when the execution profile agrees', async sampleRate => {
  const profile = { ...tokensProfile, sampleRate };
  const { context } = nativeContext(profile);
  await expect(synthesizeTtsOnContext(context, profile, options(profile))).resolves.toMatchObject({ sampleRate });
});

it.each([0, Number.NaN, 24000.5, 48000, 192001])('rejects invalid or profile-mismatched sample rate %s before generation', async sampleRate => {
  const { native, context } = nativeContext();
  native.getAudioSampleRate.mockResolvedValue(sampleRate);
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'codec_incompatible' });
  expect(native.completion).not.toHaveBeenCalled();
});

it.each([[], [Number.NaN], [Number.POSITIVE_INFINITY], new Array(TTS_LIMITS.pcmSamples + 1)].map(samples => ({ samples })))
('rejects empty, nonfinite or oversized decoded PCM', async ({ samples }) => {
  const { native, context } = nativeContext();
  native.decodeAudioTokens.mockResolvedValue(samples);
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'decode_failed' });
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it('rejects decoded duration beyond the current sample rate bound', async () => {
  const profile = { ...tokensProfile, sampleRate: 8000 };
  const { native, context } = nativeContext(profile);
  native.decodeAudioTokens.mockResolvedValue(new Array(profile.sampleRate * TTS_LIMITS.durationSeconds + 1));
  await expect(synthesizeTtsOnContext(context, profile, options(profile))).rejects.toMatchObject({ code: 'decode_failed' });
});

it.each(['', 'a'.repeat(TTS_LIMITS.textCharacters + 1)])('rejects empty or oversized text before init', async text => {
  const { native, context } = nativeContext();
  await expect(synthesizeTtsOnContext(context, tokensProfile, { ...options(), text })).rejects.toMatchObject({ code: 'input_too_large' });
  expect(native.initVocoder).not.toHaveBeenCalled();
});

it('rejects unsupported language before init', async () => {
  const { native, context } = nativeContext();
  await expect(synthesizeTtsOnContext(context, tokensProfile, { ...options(), language: 'ru' })).rejects.toMatchObject({ code: 'language_unsupported' });
  expect(native.initVocoder).not.toHaveBeenCalled();
});

it('checks the complete formatted token budget before completion', async () => {
  const { native, context } = nativeContext();
  native.tokenize.mockResolvedValue({ tokens: Array(tokensProfile.maxPromptTokens! + 1).fill(1), has_media: false });
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'input_too_large' });
  expect(native.completion).not.toHaveBeenCalled();
});


it('counts the full codec prompt before allocating the rest of a smaller context and still requires EOS', async () => {
  const profile = selectTtsWindow(tokensProfile, options().text, 2_361_303_040);
  const { context, native } = nativeContext(profile);
  native.tokenize.mockResolvedValue({ tokens: Array(2048).fill(1), has_media: false });
  native.completion.mockResolvedValueOnce(completed({ stopped_eos: false, stopped_limit: 1 }));
  await expect(synthesizeTtsOnContext(context, profile, options())).rejects.toMatchObject({ code: 'generation_incomplete' });
  expect(native.completion.mock.calls[0][0].n_predict).toBe(1280);
  expect(native.decodeAudioTokens).not.toHaveBeenCalled();
  native.tokenize.mockResolvedValue({ tokens: Array(2305).fill(1), has_media: false });
  await expect(synthesizeTtsOnContext(context, profile, options())).rejects.toMatchObject({ code: 'input_too_large' });
  expect(native.completion).toHaveBeenCalledTimes(1);
});

it('keeps Stop during codec init pending until the real init and release settle', async () => {
  const { native, context } = nativeContext();
  const init = deferred<boolean>();
  native.initVocoder.mockReturnValueOnce(init.promise);
  const abort = new AbortController();
  const result = synthesizeTtsOnContext(context, tokensProfile, { ...options(), signal: abort.signal });
  const rejected = expect(result).rejects.toMatchObject({ code: 'cancelled' });
  await until(() => native.initVocoder.mock.calls.length === 1);
  abort.abort(); await flush();
  expect(native.releaseVocoder).not.toHaveBeenCalled();
  expect(native.stopCompletion).not.toHaveBeenCalled();
  init.resolve(true); await rejected;
  expect(native.completion).not.toHaveBeenCalled();
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it('uses native completion Stop and drains both completion and stop before releasing codec', async () => {
  const { native, context } = nativeContext();
  const completion = deferred<NativeCompletionResult>();
  const stopping = deferred<undefined>();
  native.completion.mockReturnValueOnce(completion.promise);
  native.stopCompletion.mockReturnValueOnce(stopping.promise);
  const abort = new AbortController();
  const result = synthesizeTtsOnContext(context, tokensProfile, { ...options(), signal: abort.signal });
  const rejected = expect(result).rejects.toMatchObject({ code: 'cancelled' });
  await until(() => native.completion.mock.calls.length === 1);
  abort.abort(); await until(() => native.stopCompletion.mock.calls.length === 1);
  completion.resolve(completed()); await flush();
  expect(native.releaseVocoder).not.toHaveBeenCalled();
  stopping.resolve(undefined); await rejected;
  expect(native.decodeAudioTokens).not.toHaveBeenCalled();
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it('awaits a noncancellable decode after Stop, discards late PCM and allows a later fresh synthesis', async () => {
  const { native, context } = nativeContext();
  const decoding = deferred<number[]>();
  native.decodeAudioTokens.mockReturnValueOnce(decoding.promise);
  const abort = new AbortController();
  const result = synthesizeTtsOnContext(context, tokensProfile, { ...options(), signal: abort.signal });
  const rejected = expect(result).rejects.toMatchObject({ code: 'cancelled' });
  await until(() => native.decodeAudioTokens.mock.calls.length === 1);
  abort.abort(); await flush();
  expect(native.releaseVocoder).not.toHaveBeenCalled();
  expect(native.stopCompletion).not.toHaveBeenCalled();
  decoding.resolve([0.8, -0.8]); await rejected;
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).resolves.toMatchObject({ samples: [0.25, -0.5, 0.75] });
  expect(native.releaseVocoder).toHaveBeenCalledTimes(2);
});

it('retains codec release ownership and rejects a late ready result after Stop during release', async () => {
  const { native, context } = nativeContext();
  const releasing = deferred<undefined>();
  native.releaseVocoder.mockReturnValueOnce(releasing.promise);
  const abort = new AbortController();
  let settled = false;
  const result = synthesizeTtsOnContext(context, tokensProfile, { ...options(), signal: abort.signal });
  void result.then(() => { settled = true; }, () => { settled = true; });
  const rejected = expect(result).rejects.toMatchObject({ code: 'cancelled' });
  await until(() => native.releaseVocoder.mock.calls.length === 1);
  abort.abort(); await flush();
  expect(settled).toBe(false);
  expect(native.stopCompletion).not.toHaveBeenCalled();
  releasing.resolve(undefined); await rejected;
});

it('invalidates stale request selection during decode without returning a clip', async () => {
  const { native, context } = nativeContext();
  const decoding = deferred<number[]>();
  native.decodeAudioTokens.mockReturnValueOnce(decoding.promise);
  let selected = true;
  const assertCurrent = () => { if (!selected) throw new TtsError('selection_changed'); };
  const result = synthesizeTtsOnContext(context, tokensProfile, { ...options(), assertCurrent });
  const rejected = expect(result).rejects.toMatchObject({ code: 'selection_changed' });
  await until(() => native.decodeAudioTokens.mock.calls.length === 1);
  selected = false;
  decoding.resolve([0.7]); await rejected;
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it('retains the primary controlled failure when codec release also rejects', async () => {
  const { native, context } = nativeContext();
  const primary = new TtsError('payload_invalid');
  native.completion.mockRejectedValue(primary);
  native.releaseVocoder.mockRejectedValue(new Error('private native cleanup detail'));
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({
    code: 'payload_invalid', operationError: primary, cleanupError: { code: 'release_failed' },
  });
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it('sanitizes an unexpected native failure and reports release failure when synthesis otherwise succeeded', async () => {
  const { native, context } = nativeContext();
  native.completion.mockRejectedValueOnce(new Error('private text /private/path'));
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'native_failed', message: 'native_failed' });
  native.releaseVocoder.mockRejectedValueOnce(new Error('private native cleanup detail'));
  await expect(synthesizeTtsOnContext(context, tokensProfile, options())).rejects.toMatchObject({ code: 'release_failed', message: 'release_failed' });
});

it.each([
  ['initVocoder', 'vocoder_init'], ['getTTSCapabilities', 'getTTSCapabilities'],
  ['getFormattedAudioCompletion', 'formatter'], ['tokenize', 'prompt_prepare'],
  ['completion', 'completion'], ['decodeAudioTokens', 'decode'],
] as const)('preserves first failure from %s before failed codec cleanup without treating settled as success', async (method, stage) => {
  const { native, context } = nativeContext();
  native[method].mockRejectedValueOnce(new Error('synthetic private native detail'));
  native.releaseVocoder.mockRejectedValueOnce(new Error('synthetic cleanup detail'));
  let releaseCallsAtFailure: number | undefined;
  const observe = jest.fn((event: TtsObservation) => {
    if (event.operation === 'first_failure') releaseCallsAtFailure = native.releaseVocoder.mock.calls.length;
  });
  await expect(synthesizeTtsOnContext(context, tokensProfile, { ...options(), observe }))
    .rejects.toMatchObject({ code: 'native_failed', cleanupError: { code: 'release_failed' } });
  const failures = observe.mock.calls.map(([event]) => event).filter(event => event.operation === 'first_failure');
  expect(failures).toEqual([{ operation: 'first_failure', phase: 'failed', failureStage: stage }]);
  expect(releaseCallsAtFailure).toBe(0);
  expect(JSON.stringify(failures)).not.toContain('detail');
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it('keeps the nested phonemizer failure ahead of its formatter and release catches', async () => {
  jest.mocked(phonemizeSpeech).mockResolvedValueOnce('reference phones').mockRejectedValueOnce(new TtsError('language_unsupported'));
  const { native, context } = nativeContext(neuProfile);
  native.getTTSCapabilities.mockResolvedValue({ ...capabilities(neuProfile), requiresPhonemes: true });
  native.getFormattedAudioCompletion.mockImplementation(async config => {
    await config.phonemizer?.(config.prompt, 'de');
    return formatted(neuProfile);
  });
  const observe = jest.fn();
  await expect(synthesizeTtsOnContext(context, neuProfile, {
    ...options(neuProfile), voice: { kind: 'builtin', voice: EN_SYNTHETIC_VOICE.id }, observe,
  })).rejects.toMatchObject({ code: 'language_unsupported' });
  expect(observe.mock.calls.map(([event]) => event).filter(event => event.operation === 'first_failure'))
    .toEqual([{ operation: 'first_failure', phase: 'failed', failureStage: 'phonemizer' }]);
  expect(native.completion).not.toHaveBeenCalled();
});

it('reports a deferred formatter failure before release drains and does not replace it with a later cleanup failure', async () => {
  const { native, context } = nativeContext();
  const formatter = deferred<FormattedAudio>(); const release = deferred<undefined>();
  native.getFormattedAudioCompletion.mockReturnValueOnce(formatter.promise);
  native.releaseVocoder.mockReturnValueOnce(release.promise);
  const observe = jest.fn();
  const work = synthesizeTtsOnContext(context, tokensProfile, { ...options(), observe });
  const rejected = expect(work).rejects.toMatchObject({ code: 'native_failed', cleanupError: { code: 'release_failed' } });
  await until(() => native.getFormattedAudioCompletion.mock.calls.length === 1);
  formatter.reject(new Error('synthetic formatter detail'));
  await until(() => native.releaseVocoder.mock.calls.length === 1);
  expect(observe.mock.calls.map(([event]) => event).filter(event => event.operation === 'first_failure'))
    .toEqual([{ operation: 'first_failure', phase: 'failed', failureStage: 'formatter' }]);
  release.reject(new Error('synthetic late cleanup detail'));
  await rejected;
  expect(observe.mock.calls.filter(([event]) => event.operation === 'first_failure')).toHaveLength(1);
});

it('allows a throwing diagnostic observer without changing successful synthesis or release', async () => {
  const { native, context } = nativeContext();
  await expect(synthesizeTtsOnContext(context, tokensProfile, {
    ...options(), observe: () => { throw new Error('ignored observer'); },
  })).resolves.toMatchObject({ samples: [0.25, -0.5, 0.75], sampleRate: tokensProfile.sampleRate });
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});


it('reports actual native prefill and generation counters separately from formatter/completion wall time', async () => {
  const { native, context } = nativeContext();
  const observe = jest.fn();
  native.completion.mockResolvedValue(completed({ timings: { ...completed().timings, prompt_ms: 21.2, predicted_ms: 88.7 } }));
  await synthesizeTtsOnContext(context, tokensProfile, { ...options(), observe });
  expect(observe.mock.calls.map(([event]) => event)).toContainEqual(expect.objectContaining({
    operation: 'completion', phase: 'settled', nativePrefillMs: 21, nativeGenerationMs: 89,
  }));
});


it.each(['failed to parse grammar', 'failed to parse grammar /private/voice.wav'])('only classifies the exact native grammar rejection: %s', async message => {
  const { native, context } = nativeContext();
  native.completion.mockRejectedValueOnce(new Error(message));
  const observe = jest.fn();
  await expect(synthesizeTtsOnContext(context, tokensProfile, { ...options(), observe })).rejects.toMatchObject({ code: 'native_failed' });
  const events = observe.mock.calls.map(([event]) => event);
  expect(events).toContainEqual(expect.objectContaining({ operation: 'completion', phase: 'started', grammarPresent: true, promptTokens: 3 }));
  const failure = events.find(event => event.operation === 'first_failure');
  expect(failure?.failureReason).toBe(message === 'failed to parse grammar' ? 'grammar_parse_failed' : undefined);
  expect(JSON.stringify(events)).not.toContain('/private/');
  expect(native.decodeAudioTokens).not.toHaveBeenCalled();
  expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
});

it.each(['expected_speech_end', 'other_eog'] as const)('retains closed Neu %s telemetry through the real completion adapter without changing decoding', async stopTokenKind => {
  const { native, context } = nativeContext(neuProfile);
  native.getTTSCapabilities.mockResolvedValue({ ...capabilities(neuProfile), requiresPhonemes: true });
  const termination = { schemaVersion: 1, sampledTokenCount: 5, audioTokenCount: 4, stopTokenKind };
  const result = { ...completed(), tts_diagnostics: { ...termination, tokenId: 128261, text: 'private', path: '/private' } };
  native.completion.mockResolvedValue(result);
  const observe = jest.fn();
  await synthesizeTtsOnContext(context, neuProfile, { ...options(neuProfile), voice: { kind: 'builtin', voice: EN_SYNTHETIC_VOICE.id }, observe });
  const event = observe.mock.calls.map(([value]) => value).find(value => value.operation === 'completion' && value.phase === 'settled');
  expect(event.termination).toEqual(termination);
  expect(JSON.stringify(event)).not.toContain('private'); expect(event.termination).not.toHaveProperty('tokenId');
  expect(native.decodeAudioTokens).toHaveBeenCalledWith(Int32Array.from(result.audio_tokens!));
  expect(native.completion.mock.calls[0][0]).toMatchObject({ n_predict: 801, seed: 42, temperature: 1, top_k: 50, top_p: 1, ignore_eos: false });
});

it('does not expose Neu diagnostics for an ordinary non-Neu TTS profile', async () => {
  const { native, context } = nativeContext();
  const result = { ...completed(), tts_diagnostics: { schemaVersion: 1, sampledTokenCount: 5, audioTokenCount: 4, stopTokenKind: 'other_eog' } };
  native.completion.mockResolvedValue(result);
  const observe = jest.fn();
  await synthesizeTtsOnContext(context, tokensProfile, { ...options(), observe });
  expect(observe.mock.calls.map(([value]) => value).find(value => value.operation === 'completion' && value.phase === 'settled').termination).toBeUndefined();
});

it('rejects the closed canonical diagnostic outside its exact Neu fixture before native initialization', async () => {
  const { native, context } = nativeContext();
  const request = { ...options(), qaFrontend: 'neu-canonical-frontend-v1' as const };
  await expect(synthesizeTtsOnContext(context, tokensProfile, request)).rejects.toMatchObject({ code: 'prerequisite_missing' });
  expect(native.initVocoder).not.toHaveBeenCalled();
  expect(native.completion).not.toHaveBeenCalled();
});

it.each(['neu-canonical-frontend-v1', 'neu-canonical-reference-v1', 'neu-canonical-target-v1'] as const)(
  'rejects retired %s before native initialization even for the new voice', async qaFrontend => {
    const { native, context } = nativeContext(neuProfile);
    await expect(synthesizeTtsOnContext(context, neuProfile, { ...options(neuProfile), qaFrontend,
      voice: { kind: 'builtin', voice: EN_SYNTHETIC_VOICE.id } })).rejects.toMatchObject({ code: 'prerequisite_missing' });
    expect(native.initVocoder).not.toHaveBeenCalled();
  });
it('keeps cancellation pending until reference frontend drain and never formats a late result', async () => {
  const { native, context } = nativeContext(neuProfile);
  native.getTTSCapabilities.mockResolvedValue({ ...capabilities(neuProfile), requiresPhonemes: true });
  const gate = deferred<string>(); const controller = new AbortController();
  jest.mocked(phonemizeSpeech).mockReturnValueOnce(gate.promise);
  const work = synthesizeTtsOnContext(context, neuProfile, { ...options(neuProfile), signal: controller.signal,
    voice: { kind: 'builtin', voice: EN_SYNTHETIC_VOICE.id } });
  const rejection = expect(work).rejects.toMatchObject({ code: 'cancelled' });
  await until(() => jest.mocked(phonemizeSpeech).mock.calls.length === 1);
  controller.abort(); await flush(); expect(native.releaseVocoder).not.toHaveBeenCalled();
  gate.resolve('late phones'); await rejection;
  expect(native.getFormattedAudioCompletion).not.toHaveBeenCalled(); expect(native.releaseVocoder).toHaveBeenCalledTimes(1);
  expect(jest.mocked(phonemizeSpeech).mock.calls[0][4]).toBe(controller.signal);
});
it.each(['jo', 'default', 'dave', 'greta', 'juliette'])('rejects removed voice %s rather than relabeling it', async voice => {
  const { native, context } = nativeContext(neuProfile);
  native.getTTSCapabilities.mockResolvedValue({ ...capabilities(neuProfile), requiresPhonemes: true });
  await expect(synthesizeTtsOnContext(context, neuProfile, { ...options(neuProfile), voice: { kind: 'builtin', voice } }))
    .rejects.toMatchObject({ code: 'voice_unavailable' });
  expect(native.completion).not.toHaveBeenCalled();
});
