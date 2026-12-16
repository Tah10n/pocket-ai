import type { LlamaContext, LlamaSpeaker } from 'llama.rn';
import { TTS_LIMITS, sanitizeTtsTerminationDiagnostics, boundedTtsLatencyMs, TtsError, TtsCleanupError, type TtsFlow, type TtsObservation, type TtsOperation, type TtsFailureStage, type TtsPhase, type TtsVoiceSelection } from '../types/tts';
import { isTtsTextCompatible } from '../utils/ttsText';
import { getTtsVocoderParameters, type TtsExecutionProfile } from './TtsExecutionProfiles';
import { getCompletionPromptTokenCount } from './LlamaPromptTokenCount';
import { runCompletionOnContext, type LlamaCompletionResult } from './LlamaRuntimeAdapter';
import { phonemizeSpeech } from './TtsPhonemizer';
import { getBundledVoiceInfo } from './BundledVoiceCatalog';
import { getBundledSyntheticVoice } from './BundledSyntheticVoice';
import { resolveAndroidQaNeuFrontend, type AndroidQaNeuFrontend } from './AndroidQaNeuFrontend';

export interface TtsRuntimeOptions {
  qaFrontend?: AndroidQaNeuFrontend;
  text: string;
  language: string;
  speaker?: string;
  voice?: TtsVoiceSelection;
  referenceAudio?: { samples: number[]; sampleRate: number };
  codecPath: string;
  signal?: AbortSignal;
  assertCurrent: () => void;
  onPhase?: (phase: TtsPhase) => void;
  observe?: (event: TtsObservation) => void;
}
export interface TtsPcmResult {
  samples: number[];
  sampleRate: number;
  flow: TtsFlow;
  audioElements: number;
  promptTokens: number;
}

export function validateTtsCompletion(result: LlamaCompletionResult): void {
  // An interrupted codec loop may leave stopped_limit=false. Only EOS proves
  // natural termination. Hook errors can still return partial latent/code arrays.
  if (result.interrupted || result.context_full || result.truncated || result.stopped_limit
    || result.stopped_word || result.stopped_eos !== true) throw new TtsError('generation_incomplete');
}

export function validateTtsAudioPayload(
  result: LlamaCompletionResult, flow: TtsFlow, profile: TtsExecutionProfile, sampleRate: number,
): { elements: number[]; dimension?: number; frames: number } {
  let elements: number[] | undefined;
  let frames: number;
  let dimension: number | undefined;
  if (flow !== profile.flow || sampleRate !== profile.sampleRate) throw new TtsError('payload_invalid');
  if (flow === 'tokens' || flow === 'talker_embd') {
    elements = result.audio_tokens;
    const codebooks = profile.codebooks;
    if (result.audio_latents !== undefined || !codebooks || !profile.codebookSize || !Array.isArray(elements) || !elements.length
      || elements.length > profile.maxFrames * codebooks || elements.length % codebooks
      || elements.some(value => !Number.isSafeInteger(value) || value < 0 || value >= profile.codebookSize!)) {
      throw new TtsError('payload_invalid');
    }
    frames = elements.length / codebooks;
  } else {
    elements = result.audio_latents;
    dimension = profile.latentDimension;
    if (result.audio_tokens !== undefined || !Number.isSafeInteger(dimension) || !dimension || dimension < 1
      || !profile.latentFramesPerStep || !Array.isArray(elements) || !elements.length
      || elements.length > profile.maxFrames * dimension || elements.length % (dimension * profile.latentFramesPerStep)
      || elements.some(value => !Number.isFinite(value) || !Number.isFinite(Math.fround(value)))) throw new TtsError('payload_invalid');
    frames = elements.length / dimension;
  }
  // Known codec metadata bounds decode allocation before calling native, including Blue's
  // decode hop (1920 at 48k), which differs from its encoder hop (640 at 16k).
  const predictedSamples = frames * profile.samplesPerFrame;
  if (!Number.isSafeInteger(predictedSamples) || predictedSamples > TTS_LIMITS.pcmSamples
    || predictedSamples / sampleRate > TTS_LIMITS.durationSeconds) throw new TtsError('input_too_large');
  return { elements, dimension, frames };
}

type FormattedAudio = Awaited<ReturnType<LlamaContext['getFormattedAudioCompletion']>>;

// llama.rn 0.13.0 reports flow=tokens for all supported requests. The pinned codec
// determines the result layout. Only forward the formatter's documented controls.
function checkedCompletionParams(formatted: FormattedAudio, profile: TtsExecutionProfile) {
  const params = formatted?.completionParams;
  if (!params || formatted.flow !== 'tokens' || typeof params.prompt !== 'string' || !params.prompt.trim()
    || params.prompt !== formatted.prompt || params.prompt.length > TTS_LIMITS.promptCharacters
    || typeof params.embedding !== 'boolean' || params.embedding !== formatted.embedding
    || ((profile.flow !== 'tokens' || profile.family === 'chatterbox') && !params.embedding)
    || (profile.backboneEmbeddings === false && params.embedding)
    || ((profile.flow === 'talker_embd' || profile.family === 'chatterbox') && !params.prompt.includes('<__voice__>'))
    || params.grammar !== formatted.grammar
    || (params.grammar !== undefined && (typeof params.grammar !== 'string' || params.grammar.length > 1_000_000))) {
    throw new TtsError('codec_incompatible');
  }
  const { logit_bias: mask, n_min_predict: minimum } = params;
  if (minimum !== undefined && (!Number.isSafeInteger(minimum) || minimum < 0 || minimum >= profile.generationSteps)) {
    throw new TtsError('codec_incompatible');
  }
  if (mask !== undefined && (!(mask instanceof Float32Array) || !mask.length || mask.length > 1_000_000
    || !mask.includes(0) || mask.some(value => value !== 0 && value !== -Infinity))) {
    throw new TtsError('codec_incompatible');
  }
  // Neu's grammar holds back the end token. The mask independently limits the vocabulary.
  if (profile.family === 'neutts' && (!params.grammar || !minimum || !mask?.includes(-Infinity))) {
    throw new TtsError('codec_incompatible');
  }
  return {
    prompt: params.prompt, embedding: params.embedding,
    ...(params.grammar === undefined ? {} : { grammar: params.grammar }),
    ...(minimum === undefined ? {} : { n_min_predict: minimum }),
    ...(mask === undefined ? {} : { logit_bias: mask }),
  };
}

export async function synthesizeTtsOnContext(
  context: LlamaContext, profile: TtsExecutionProfile, options: TtsRuntimeOptions,
): Promise<TtsPcmResult> {
  const check = () => { options.assertCurrent(); if (options.signal?.aborted) throw new TtsError('cancelled'); };
  const observe = (event: TtsObservation) => { try { options.observe?.(event); } catch { /* Observation cannot alter ownership. */ } };
  let failureStage: TtsFailureStage = 'tts_setup';
  let failureObserved = false;
  const observeFailure = (stage: TtsFailureStage, error?: unknown) => {
    if (failureObserved) return;
    failureObserved = true;
    observe({ operation: 'first_failure', phase: 'failed', failureStage: stage,
      ...(stage === 'completion' && error instanceof Error && error.message === 'failed to parse grammar'
        ? { failureReason: 'grammar_parse_failed' as const } : {}) });
  };
  const observed = async <T>(operation: TtsOperation, call: () => Promise<T>): Promise<T> => {
    failureStage = operation === 'phonemizer_module_init' || operation === 'phonemizer_conversion' ? 'phonemizer' : operation;
    observe({ operation, phase: 'started' });
    try { return await call(); }
    catch (error) { observeFailure(failureStage); throw error; }
    finally { observe({ operation, phase: 'settled' }); }
  };
  check();
  resolveAndroidQaNeuFrontend(options.qaFrontend, profile.id, options.text, options.language, options.voice);
  if (!options.text.trim() || options.text.length > TTS_LIMITS.textCharacters) throw new TtsError('input_too_large');
  if (!profile.languages.includes(options.language) || !isTtsTextCompatible(options.text, options.language)) {
    throw new TtsError('language_unsupported');
  }
  const multilingual = profile.promptKind === 'chatterbox_multilingual';
  // The T3 codec does not use the phonemizer's language hint. Its tokenizer
  // expects a single language tag followed by lowercase, decomposed text.
  const normalized = multilingual ? options.text.toLowerCase().normalize('NFKD') : options.text;
  if (multilingual && /\[[a-z_]+\]|<__[^>]*__>/i.test(normalized)) throw new TtsError('language_unsupported');
  const input = multilingual ? `[${options.language}]${normalized}` : normalized;
  let initIssued = false;
  let primaryError: unknown;
  let stopFailed = false;
  let stopping: Promise<void> | undefined;
  let completionActive = false;
  let ownedSpeaker: LlamaSpeaker | undefined;
  const stop = () => {
    if (completionActive && !stopping) {
      stopping = Promise.resolve().then(() => observed('completion_stop', () => context.stopCompletion())).catch(() => { stopFailed = true; });
    }
  };
  options.signal?.addEventListener('abort', stop);
  try {
    options.onPhase?.('loading');
    check();
    initIssued = true;
    const initialized = await observed('vocoder_init', () => context.initVocoder({
      path: options.codecPath, ...getTtsVocoderParameters(profile),
    }));
    check();
    if (!initialized || !await context.isVocoderEnabled()) throw new TtsError('codec_incompatible');
    check();
    failureStage = 'getTTSCapabilities';
    const capabilities = await context.getTTSCapabilities();
    check();
    if (typeof capabilities.requiresPhonemes !== 'boolean') throw new TtsError('codec_incompatible');
    if (capabilities.requiresPhonemes && !profile.phonemizerLanguage) throw new TtsError('prerequisite_missing');
    if (capabilities.family !== profile.family || capabilities.promptKind !== profile.promptKind) throw new TtsError('codec_incompatible');
    if (Boolean(profile.phonemizerLanguage) !== capabilities.requiresPhonemes) throw new TtsError('codec_incompatible');
    const voice = options.voice ?? (options.speaker === undefined ? { kind: 'speakerless' as const }
      : { kind: 'builtin' as const, voice: options.speaker });
    const modes = profile.voiceModes ?? ['speakerless'];
    if (!modes.includes(voice.kind)) throw new TtsError('voice_unavailable');
    const phonemizer = profile.phonemizerLanguage ? async (text: string, language: string) => {
      const started = Date.now();
      observe({ operation: 'phonemizer', phase: 'started' });
      try { return await phonemizeSpeech(text, language, check, observe, options.signal); }
      catch (error) { observeFailure('phonemizer'); throw error; }
      finally { observe({ operation: 'phonemizer', phase: 'settled', elapsedMs: Math.max(0, Date.now() - started) }); }
    } : undefined;
    let speaker: string | LlamaSpeaker | undefined;
    let reference: { samples: Float32Array; sampleRate: number; refText?: string } | undefined;
    if (voice.kind === 'builtin' && !profile.builtinVoices?.includes(voice.voice)) {
      throw new TtsError('voice_unavailable');
    }
    if (voice.kind === 'reference') {
      const audio = options.referenceAudio;
      const policy = profile.reference;
      if (!policy || !audio || audio.sampleRate !== policy.sampleRate
        || !Array.isArray(audio.samples) || audio.samples.length < policy.sampleRate / 5
        || audio.samples.length > policy.maxSamples
        || audio.samples.some(value => !Number.isFinite(value) || value < -1 || value > 1)) {
        throw new TtsError('reference_invalid');
      }
      if (voice.source.kind === 'temporary' && voice.source.consent !== true) throw new TtsError('consent_required');
      reference = { samples: Float32Array.from(audio.samples), sampleRate: audio.sampleRate };
    } else if (voice.kind === 'builtin' && getBundledVoiceInfo(voice.voice)) {
      failureStage = 'builtin_voice_lookup';
      const clip = await getBundledSyntheticVoice(voice.voice);
      check();
      reference = { samples: clip.samples, sampleRate: clip.sampleRate };
      if (profile.family === 'neutts') {
        if (!phonemizer || !capabilities.usesRefText) throw new TtsError('prerequisite_missing');
        reference.refText = await phonemizer(clip.transcript, profile.phonemizerLanguage!);
        check();
        if (typeof reference.refText !== 'string' || !reference.refText.trim() || reference.refText.length > 4096) {
          throw new TtsError('prerequisite_missing');
        }
      }
    } else if (profile.codecVoice || voice.kind === 'builtin') {
      failureStage = 'builtin_voice_lookup';
      const name = profile.codecVoice ?? (voice.kind === 'builtin' ? voice.voice : undefined);
      if (!name || !Array.isArray(capabilities.builtinVoices)
        || !capabilities.builtinVoices.some(entry => entry.name === name)) throw new TtsError('voice_unavailable');
      speaker = name;
    } else if (capabilities.needsVoice) {
      throw new TtsError('voice_unavailable');
    }
    if (reference) {
      if (!capabilities.canSpeakerFromAudio) throw new TtsError('codec_incompatible');
      const config = { refAudio: reference.samples, refAudioSampleRate: reference.sampleRate,
        ...(reference.refText === undefined ? {} : { refText: reference.refText }) };
      try {
        check();
        ownedSpeaker = await observed('speaker_create', () => context.createSpeaker(config));
      } finally {
        // The bridge has finished copying the reference. Keep no reusable JS audio here.
        config.refAudio.fill(0);
      }
      check();
      if (!ownedSpeaker || !Number.isSafeInteger(ownedSpeaker.id) || ownedSpeaker.id < 0
        || ownedSpeaker.family !== profile.family || typeof ownedSpeaker.release !== 'function') {
        throw new TtsError('reference_invalid');
      }
      speaker = ownedSpeaker;
    }
    check();
    const speakerOption = speaker === undefined ? {} : { speaker };
    const format = async () => {
      failureStage = 'formatter';
      observe({ operation: 'formatter', phase: 'started' });
      let formatted = false;
      try {
        const result = await context.getFormattedAudioCompletion({ prompt: input,
          language: profile.phonemizerLanguage ?? profile.builtinLanguage ?? options.language,
          ...speakerOption, ...(phonemizer ? { phonemizer } : {}) });
        formatted = true;
        return result;
      } catch (error) { observeFailure('formatter'); throw error; }
      finally {
        observe({ operation: 'formatter', phase: 'settled',
          ...(formatted && ownedSpeaker ? { speakerPassed: speakerOption.speaker === ownedSpeaker } : {}) });
      }
    };
    const formatted = await format();
    check();
    const flow = profile.flow;
    const completion = checkedCompletionParams(formatted, profile);
    failureStage = 'prompt_prepare';
    const tokenized = await observed('prompt_prepare', () => context.tokenize(completion.prompt));
    check();
    const promptTokens = getCompletionPromptTokenCount(context, tokenized);
    // Include the codec voice prompt in the count. Qwen also expands its voice marker
    // into control rows. A shorter allocation may never force a partial decode.
    const room = profile.contextTokens - promptTokens - (multilingual ? 256 : flow === 'talker_embd' ? 32 : 0);
    const generationSteps = Math.min(room, profile.generationSteps);
    if (promptTokens > (profile.maxPromptTokens ?? TTS_LIMITS.promptTokens)
      || generationSteps < (profile.minimumGenerationRoom ?? profile.generationSteps)
      || (completion.n_min_predict ?? 0) >= generationSteps) throw new TtsError('input_too_large');
    const sampleRate = await context.getAudioSampleRate();
    check();
    if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000 || sampleRate !== profile.sampleRate) throw new TtsError('codec_incompatible');
    const params: Parameters<LlamaContext['completion']>[0] = {
      ...completion, ...speakerOption, n_predict: generationSteps, ...profile.sampling,
      n_threads: 4, seed: 42, min_p: profile.family === 'outetts' || multilingual ? 0.05 : 0, typical_p: 1,
      penalty_last_n: multilingual ? 1024 : 64, penalty_freq: 0, penalty_present: 0,
      mirostat: 0, mirostat_tau: 5, mirostat_eta: 0.1, xtc_probability: 0, xtc_threshold: 0.1,
      dry_multiplier: 0, dry_base: 1.75, dry_allowed_length: 2, dry_penalty_last_n: -1,
      dry_sequence_breakers: [], top_n_sigma: -1, ignore_eos: false, stop: [], n_probs: 0,
      chat_format: 0, chat_parser: '', generation_prompt: '', prefill_text: '', grammar_lazy: false,
      grammar_triggers: [], preserved_tokens: [], enable_thinking: false, reasoning_format: 'none',
      thinking_budget_tokens: -1, thinking_budget_message: '',
    };
    options.onPhase?.('synthesizing');
    check();
    completionActive = true;
    failureStage = 'completion';
    let result: LlamaCompletionResult;
    observe({ operation: 'completion', phase: 'started', flow, promptTokens, grammarPresent: Boolean(formatted.grammar) });
    try {
      result = await runCompletionOnContext({ context, params });
      const termination = profile.family === 'neutts'
        ? sanitizeTtsTerminationDiagnostics((result as unknown as { tts_diagnostics?: unknown }).tts_diagnostics) : undefined;
      observe({ operation: 'completion', phase: 'settled', flow, termination,
        ...(ownedSpeaker ? { speakerPassed: params.speaker === ownedSpeaker } : {}),
        elementCount: flow === 'continuous_embd' ? result.audio_latents?.length : result.audio_tokens?.length,
        tokensPredicted: result.tokens_predicted, tokensEvaluated: result.tokens_evaluated,
        nativePrefillMs: boundedTtsLatencyMs(result.timings?.prompt_ms),
        nativeGenerationMs: boundedTtsLatencyMs(result.timings?.predicted_ms),
        interrupted: result.interrupted, stoppedEos: result.stopped_eos });
    } catch (error) { observeFailure('completion', error); observe({ operation: 'completion', phase: 'settled', flow }); throw error; }
    finally { completionActive = false; await stopping; }
    failureStage = 'completion';
    check();
    if (stopFailed) throw new TtsError('native_failed');
    validateTtsCompletion(result);
    const payload = validateTtsAudioPayload(result, flow, profile, sampleRate);
    options.onPhase?.('decoding');
    check();
    failureStage = 'decode';
    observe({ operation: 'decode', phase: 'started', flow, elementCount: payload.elements.length });
    let samples: number[];
    try {
      samples = await (flow === 'continuous_embd' ? context.decodeAudioLatents(Float32Array.from(payload.elements))
        : context.decodeAudioTokens(Int32Array.from(payload.elements)));
    } catch (error) {
      observeFailure('decode');
      observe({ operation: 'decode', phase: 'settled', flow });
      throw error;
    }
    observe({ operation: 'decode', phase: 'settled', flow, elementCount: payload.elements.length,
      sampleRate, sampleCount: Array.isArray(samples) ? samples.length : undefined });
    check();
    if (!Array.isArray(samples) || !samples.length || samples.length > TTS_LIMITS.pcmSamples
      || samples.length / sampleRate > TTS_LIMITS.durationSeconds
      || samples.some(value => !Number.isFinite(value))) throw new TtsError('decode_failed');
    return { samples, sampleRate, flow, audioElements: payload.elements.length, promptTokens };
  } catch (error) {
    observeFailure(failureStage);
    primaryError = error instanceof TtsError ? error : new TtsError('native_failed');
    throw primaryError;
  } finally {
    options.signal?.removeEventListener('abort', stop);
    await stopping;
    let speakerCleanupFailed = false;
    if (ownedSpeaker) {
      // No reusable handle escapes this context epoch; release while the vocoder is live.
      try { await observed('speaker_release', () => ownedSpeaker!.release()); }
      catch { speakerCleanupFailed = true; }
      if (!speakerCleanupFailed) ownedSpeaker = undefined;
    }
    // An uncertain speaker release retains ownership for the engine's confirmed
    // context destruction. The guarded destructor clears its registry before codecs.
    if (initIssued && !speakerCleanupFailed) {
      options.onPhase?.('releasing');
      try { await observed('vocoder_release', () => context.releaseVocoder()); }
      catch {
        // Engine still confirms context.release (whose destructor destroys any retained codec).
        // A failed context teardown enters its existing quarantine. Preserve the original cause.
        if (primaryError instanceof TtsError) throw new TtsCleanupError(primaryError);
        throw new TtsError('release_failed');
      }
    }
    if (speakerCleanupFailed) {
      if (primaryError instanceof TtsError) throw new TtsCleanupError(primaryError);
      throw new TtsError('release_failed');
    }
    if (!primaryError) check();
  }
}
