import fixture from '../../docs/validation/llama-rn-stage3/lora-fixture.json';
import { assertAndroidQaCancelledReceipt, assertAndroidQaGeneratedReceipt, assertAndroidQaProbabilityReceipt, getAndroidQaCompletionReceipt, getAndroidQaEffectiveProfileIdentity,
  getAndroidQaStage3Evidence, getAndroidQaStage3FailureCode, resetAndroidQaStage3ForTests, runAndroidQaStage3, runAndroidQaDisabledGrammarProbe } from '../../src/services/AndroidQaStage3';
import { AuxiliaryModelError } from '../../src/services/AuxiliaryModelService';
import type { ModelLoadParameters } from '../../src/services/SettingsStore';
import type { LlmChatCompletionOptions } from '../../src/types/chat';
import type { LlamaCompletionResult } from '../../src/services/LlamaRuntimeAdapter';

const mockAuxiliary = jest.fn();
const mockReleaseNative = jest.fn();
const mockRunNative = jest.fn();
const mockResolveModel = jest.fn();
jest.mock('../../src/services/LlamaRuntimeAdapter', () => ({
  runCompletionOnContext: (...args: unknown[]) => mockRunNative(...args),
}));
jest.mock('../../src/services/LLMEngineService.modelFile', () => ({
  resolveModelFilePathOrThrow: (...args: unknown[]) => mockResolveModel(...args),
}));
const mockEnabled = jest.fn(() => true);
const mockStage1 = jest.fn(() => ({ status: 'passed' }));
const mockStage2 = jest.fn(() => ({ status: 'passed' }));
const mockLoad = jest.fn<Promise<void>, unknown[]>(async () => undefined);
const mockUnload = jest.fn(async () => undefined);
const mockGetState = jest.fn(() => ({ activeModelId: 'qa-chat', status: 'error', diagnostics: {} }));
const mockRestoreThread = jest.fn();
let mockActiveThread = 'original';
const mockHistory: string[] = [];
const mockUpdateSettings = jest.fn();
const mockGetModel = jest.fn(() => ({ id: 'qa-chat', localPath: 'qa.gguf', downloadIntegrity: { sha256: fixture.base.sha256 } }));
const mockCompletion = jest.fn<Promise<LlamaCompletionResult>, [LlmChatCompletionOptions]>();
jest.mock('../../src/services/AndroidQaDocumentModelBootstrap', () => ({
  ANDROID_QA_DOCUMENT_MODEL_ID: 'qa-chat', isAndroidQaDocumentModelBootstrapEnabled: () => mockEnabled(),
}));
jest.mock('../../src/services/AndroidQaInferenceSmoke', () => ({ getAndroidQaInferenceSmokeEvidence: () => mockStage1() }));
jest.mock('../../src/services/AndroidQaModelResources', () => ({
  ...jest.requireActual('../../src/services/AndroidQaModelResources'),
  getAndroidQaModelResourcesEvidence: () => mockStage2(),
}));
jest.mock('../../src/services/FileSystemSetup', () => ({}));
jest.mock('../../src/services/StorageManagerService', () => ({}));
jest.mock('../../src/services/AuxiliaryModelService', () => ({
  AuxiliaryModelError: class extends Error {
    readonly code: string;
    constructor(code: string) { super('PRIVATE path or prompt'); this.code = code; }
  },
}));
jest.mock('../../src/services/ModelDownloadManager', () => ({}));
jest.mock('../../src/store/downloadStore', () => ({}));
jest.mock('../../src/services/LocalStorageRegistry', () => ({ registry: { getModel: () => mockGetModel() } }));
jest.mock('../../src/services/SettingsStore', () => ({ getSettings: () => ({ auxiliaryModels: {} }), updateSettings: (value: unknown) => mockUpdateSettings(value) }));
jest.mock('../../src/store/chatStore', () => ({ useChatStore: { getState: () => ({ activeThreadId: mockActiveThread, setActiveThread: mockRestoreThread,
  threads: { 'qa-owned': { messages: mockHistory } },
  beginNewThread: () => true, createThread: () => { mockActiveThread = 'qa-owned'; return mockActiveThread; }, deleteThread: () => undefined,
}) } }));
jest.mock('../../src/services/LLMEngineService', () => ({ llmEngineService: {
  runWithAuxiliaryContext: (...args: unknown[]) => mockAuxiliary(...args),
  load: (...args: unknown[]) => mockLoad(...args), unload: () => mockUnload(),
  getEffectiveLoadParameters: () => ({ contextSize: 512 }), getState: () => mockGetState(),
  hasActiveCompletion: () => false, hasAuxiliaryContextOperation: () => false,
  countPromptTokens: async () => 12, chatCompletion: (options: LlmChatCompletionOptions) => mockCompletion(options),
} }));

describe('Stage 3 QA lifecycle contract (unit tests are not native acceptance)', () => {
  beforeEach(() => {
    jest.clearAllMocks(); jest.useRealTimers(); resetAndroidQaStage3ForTests();
    mockActiveThread = 'original'; mockHistory.length = 0; mockCompletion.mockReset();
    mockEnabled.mockReturnValue(true); mockStage1.mockReturnValue({ status: 'passed' }); mockStage2.mockReturnValue({ status: 'passed' });
    mockLoad.mockImplementation(async () => undefined);
    mockGetState.mockReturnValue({ activeModelId: 'qa-chat', status: 'error', diagnostics: {} });
    mockGetModel.mockReturnValue({ id: 'qa-chat', localPath: 'qa.gguf', downloadIntegrity: { sha256: fixture.base.sha256 } });
  });
  afterEach(() => jest.useRealTimers());
  it.each(['memory_insufficient', 'memory_unknown', 'selection_missing', 'restore_failed'] as const)(
    'reports the safe auxiliary %s code only during LoRA restoration', code => {
      const error = new AuxiliaryModelError(code);
      expect(getAndroidQaStage3FailureCode('lora_auxiliary_restore', error)).toBe(`auxiliary_${code}`);
      expect(getAndroidQaStage3FailureCode('prepare_embedding', error)).toBe('operation_failed');
    },
  );
  it('does not copy unknown codes, errors with a similar shape or their private messages into evidence', () => {
    for (const error of [Object.assign(new AuxiliaryModelError('busy'), { code: '/PRIVATE/file' }),
      Object.assign(new Error('PRIVATE'), { code: 'memory_insufficient' }), new Error('auxiliary_memory_insufficient')]) {
      expect(getAndroidQaStage3FailureCode('lora_auxiliary_restore', error)).toBe('operation_failed');
    }
  });
  it('direct native disabled-backend probe is gated before any native or file work', async () => {
    mockEnabled.mockReturnValue(false);
    await expect(runAndroidQaDisabledGrammarProbe()).rejects.toThrow('precondition');
    expect(mockResolveModel).not.toHaveBeenCalled(); expect(mockUnload).not.toHaveBeenCalled();
    expect(mockAuxiliary).not.toHaveBeenCalled();
  });
  const nativeFixture = () => {
    const context = { completion: jest.fn(), stopCompletion: jest.fn() };
    mockResolveModel.mockResolvedValue({ modelPath: 'file:///PRIVATE/qa.gguf' });
    mockReleaseNative.mockResolvedValue(undefined);
    mockAuxiliary.mockImplementation(async (_request, operation) => {
      try { return await operation(context); } finally { await mockReleaseNative(context); }
    });
    mockRunNative.mockReset();
    return context;
  };
  it('requires the disabled-branch error, then real output on the SAME native context and release', async () => {
    const context = nativeFixture();
    mockRunNative.mockRejectedValueOnce(new Error('failed to parse grammar: llguidance is not enabled'));
    mockRunNative.mockImplementationOnce(async ({ onToken }) => {
      onToken({ token: 'PRIVATE OUTPUT' });
      return { text: 'PRIVATE OUTPUT', tokens_predicted: 1, tokens_evaluated: 4, interrupted: false };
    });
    const receipt = await runAndroidQaDisabledGrammarProbe();
    expect(mockUnload).not.toHaveBeenCalled();
    expect(mockAuxiliary).toHaveBeenCalledWith(expect.objectContaining({ modelId: 'qa-chat', isCurrent: expect.any(Function),
      initParams: expect.objectContaining({ n_ctx: 512, n_gpu_layers: 0,
        n_parallel: 1, state_cache_budget_mb: 0, state_cache_max_checkpoints: 8 }) }), expect.any(Function));
    expect(mockRunNative.mock.calls.map(([args]) => args.context)).toEqual([context, context]);
    expect(mockRunNative.mock.calls[0][0].params.grammar).toBe('%llguidance');
    expect(mockRunNative.mock.calls[1][0].params.grammar).toBeUndefined();
    expect(mockReleaseNative).toHaveBeenCalledWith(context);
    expect(receipt).toMatchObject({ valid: true, nativeErrorMatched: true, contextReleased: true, callbacks: 1, completionDrained: true });
    expect(JSON.stringify(receipt)).not.toMatch(/PRIVATE|llguidance/);
  });
  it.each(['Unsupported grammar backend: llguidance is not enabled', 'failed to parse grammar', 'llguidance is not enabled'])(
    'does not count a partial or pre-stable backend error as a matching native receipt (%s)', async message => {
      const context = nativeFixture();
      mockRunNative.mockRejectedValueOnce(new Error(message));
      await expect(runAndroidQaDisabledGrammarProbe()).rejects.toThrow();
      expect(mockRunNative).toHaveBeenCalledTimes(1);
      expect(mockReleaseNative).toHaveBeenCalledWith(context);
    });
  it.each(['wrong-error', 'unexpected-success', 'recovery-error'])('releases settled native context after %s and refuses acceptance', async failure => {
    const context = nativeFixture();
    if (failure === 'unexpected-success') mockRunNative.mockResolvedValueOnce({ text: 'x' });
    else mockRunNative.mockRejectedValueOnce(new Error(failure === 'wrong-error' ? 'PRIVATE native failure'
      : 'failed to parse grammar: llguidance is not enabled'));
    mockRunNative.mockRejectedValueOnce(new Error('PRIVATE recovery error'));
    await expect(runAndroidQaDisabledGrammarProbe()).rejects.toThrow();
    expect(mockReleaseNative).toHaveBeenCalledWith(context);
    expect(mockRunNative).toHaveBeenCalledTimes(failure === 'recovery-error' ? 2 : 1);
  });
  it('requires force-stop if a direct native operation times out, without release or replacement overlap', async () => {
    jest.useFakeTimers(); nativeFixture();
    mockRunNative.mockImplementationOnce(() => new Promise(() => undefined));
    const pending = runAndroidQaDisabledGrammarProbe(20);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout', requiresForceStop: true });
    await jest.advanceTimersByTimeAsync(21); await assertion;
    expect(mockRunNative).toHaveBeenCalledTimes(1); expect(mockReleaseNative).not.toHaveBeenCalled();
  });
  it('refuses acceptance when owned native context release fails', async () => {
    nativeFixture(); mockRunNative.mockRejectedValueOnce(new Error('PRIVATE failure'));
    mockReleaseNative.mockRejectedValueOnce(new Error('PRIVATE release failure'));
    await expect(runAndroidQaDisabledGrammarProbe()).rejects.toThrow('PRIVATE release failure');
  });
  it('preserves native first-token zero and exports only safe completion metrics', () => {
    const receipt = getAndroidQaCompletionReceipt({ text: 'PRIVATE', content: 'PRIVATE', tokens_predicted: 0,
      tokens_evaluated: 12, stopped_eos: true, stopped_limit: false, interrupted: false }, 1, true);
    expect(() => assertAndroidQaGeneratedReceipt(receipt)).not.toThrow();
    expect(receipt).toMatchObject({ tokensPredicted: 0, callbacks: 1, outputCharacters: 7, contentCharacters: 7,
      stoppedEos: true, stoppedLimit: false, completionDrained: true });
    expect(JSON.stringify(receipt)).not.toContain('PRIVATE');
    const missingFlags = getAndroidQaCompletionReceipt({ text: 'x', tokens_predicted: 0 }, 1, true);
    expect(missingFlags.stoppedLimit).toBeUndefined();
    expect(missingFlags.interrupted).toBeUndefined();
    expect(missingFlags.truncated).toBeUndefined();
    expect(missingFlags.contextFull).toBeUndefined();
    for (const invalid of [{ callbacks: 0 }, { outputCharacters: 0 }, { tokensPredicted: -1 }, { tokensPredicted: undefined }, { completionDrained: false }]) {
      expect(() => assertAndroidQaGeneratedReceipt({ ...receipt, ...invalid })).toThrow('assertion');
    }
  });
  const probabilityResult = (): LlamaCompletionResult => ({
    text: '<', content: '<', tokens_predicted: 0, tokens_evaluated: 59,
    stopped_limit: true, stopped_eos: false, stopped_word: false, interrupted: false, truncated: false, context_full: false,
    probabilitiesSummary: { requested: 10, retainedTokens: 1, totalTokens: 1, truncated: false },
    completion_probabilities: [{ content: '<', probs: Array.from({ length: 10 }, (_, index) => ({ tok_id: index, tok_str: `PRIVATE-${index}`, prob: 0.05 })) }],
  });
  it('accepts a real final one-token distribution without a visible callback only in probability diagnostics', () => {
    const result = probabilityResult();
    const receipt = assertAndroidQaProbabilityReceipt(result, 0, true);
    expect(receipt).toMatchObject({ callbacks: 0, tokensPredicted: 0, sampledTokens: 1, stoppedLimit: true, completionDrained: true, probabilitiesValidated: true });
    expect(JSON.stringify(receipt)).not.toContain('PRIVATE');
    expect(getAndroidQaCompletionReceipt(result, 0, true).probabilitiesValidated).toBeUndefined();
    expect(() => assertAndroidQaGeneratedReceipt(receipt)).toThrow('assertion');
    expect(() => assertAndroidQaProbabilityReceipt({ ...result, text: '', content: '', tokens_predicted: 1 }, 0, true)).not.toThrow();
    expect(() => assertAndroidQaProbabilityReceipt(result, 0, false)).toThrow('assertion');
  });
  it('rejects missing, stale, malformed or non-finite native probability samples even with visible output', () => {
    const result = probabilityResult();
    for (const completion_probabilities of [undefined, [], [...result.completion_probabilities!, ...result.completion_probabilities!]]) {
      expect(() => assertAndroidQaProbabilityReceipt({ ...result, completion_probabilities }, 1, true)).toThrow();
    }
    for (const probability of [NaN, Infinity, -0.1, 1.1, 0]) {
      const invalid = probabilityResult();
      invalid.completion_probabilities![0].probs = invalid.completion_probabilities![0].probs.map(item => ({ ...item, prob: probability }));
      expect(() => assertAndroidQaProbabilityReceipt(invalid, 0, true)).toThrow();
    }
    const incomplete = probabilityResult(); incomplete.completion_probabilities![0].probs.pop();
    expect(() => assertAndroidQaProbabilityReceipt(incomplete, 0, true)).toThrow();
    for (const probabilitiesSummary of [undefined,
      { requested: 0, retainedTokens: 1, totalTokens: 1, truncated: false },
      { requested: 10, retainedTokens: 0, totalTokens: 1, truncated: false },
      { requested: 10, retainedTokens: 1, totalTokens: 2, truncated: false },
      { requested: 10, retainedTokens: 1, totalTokens: 1, truncated: true }]) {
      expect(() => assertAndroidQaProbabilityReceipt({ ...result, probabilitiesSummary }, 0, true)).toThrow();
    }
  });
  it('requires the exact native terminal flags and bounded raw prediction counter for probability proof', () => {
    const result = probabilityResult();
    for (const tokens_predicted of [undefined, -1, 2, 0.5, NaN, Infinity]) {
      expect(() => assertAndroidQaProbabilityReceipt({ ...result, tokens_predicted }, 0, true)).toThrow('assertion');
    }
    for (const key of ['stopped_limit', 'stopped_eos', 'stopped_word', 'interrupted', 'truncated', 'context_full'] as const) {
      expect(() => assertAndroidQaProbabilityReceipt({ ...result, [key]: !result[key] }, 0, true)).toThrow('assertion');
      expect(() => assertAndroidQaProbabilityReceipt({ ...result, [key]: undefined }, 0, true)).toThrow('assertion');
    }
  });
  it('requires native interruption and drained ownership instead of treating normal completion or errors as cancellation', () => {
    const result: LlamaCompletionResult = { text: 'PRIVATE PARTIAL', tokens_predicted: 0, interrupted: true,
      structuredOutput: { mode: 'json_schema', status: 'incomplete', error: 'interrupted' } };
    const receipt = assertAndroidQaCancelledReceipt(result, 1, true, true);
    expect(receipt).toMatchObject({ interrupted: true, completionDrained: true, callbacks: 1, tokensPredicted: 0, structuredIncomplete: true });
    expect(JSON.stringify(receipt)).not.toContain('PRIVATE');
    expect(assertAndroidQaCancelledReceipt(result, 1, true, false).structuredIncomplete).toBeUndefined();
    expect(getAndroidQaCompletionReceipt(result, 1, true).structuredIncomplete).toBeUndefined();
    expect(() => assertAndroidQaCancelledReceipt(null, 1, true, true)).toThrow('assertion');
    for (const interrupted of [false, undefined]) {
      expect(() => assertAndroidQaCancelledReceipt({ ...result, interrupted }, 1, true, false)).toThrow('assertion');
      expect(() => assertAndroidQaCancelledReceipt({ ...result, interrupted }, 1, true, true)).toThrow('assertion');
    }
    expect(() => assertAndroidQaCancelledReceipt(result, 0, true, true)).toThrow('assertion');
    expect(() => assertAndroidQaCancelledReceipt(result, 1, false, true)).toThrow('assertion');
  });
  it('requires incomplete JSON Schema validation for structured cancellation, never missing or GBNF metadata', () => {
    const result: LlamaCompletionResult = { text: 'PARTIAL', tokens_predicted: 0, interrupted: true };
    expect(() => assertAndroidQaCancelledReceipt(result, 1, true, true)).toThrow('assertion');
    for (const structuredOutput of [
      { mode: 'json_schema', status: 'valid' }, { mode: 'json_schema', status: 'invalid' },
      { mode: 'gbnf', status: 'not_applicable' }, { mode: 'json_object', status: 'incomplete' },
    ] as const) {
      expect(() => assertAndroidQaCancelledReceipt({ ...result, structuredOutput }, 1, true, true)).toThrow('assertion');
    }
  });
  it('retains zero-counter failure receipts before refusing a completion without callbacks', async () => {
    mockGetState.mockReturnValue({ activeModelId: 'qa-chat', status: 'ready', diagnostics: {
      backendMode: 'cpu', actualGpuAccelerated: false, loadedGpuLayers: 0, initNParallel: 1,
      stateCacheBudgetMb: 0, stateCacheMaxCheckpoints: 8,
    } });
    mockCompletion.mockResolvedValueOnce({ text: 'PRIVATE', content: 'PRIVATE', tokens_predicted: 0,
      tokens_evaluated: 12, stopped_eos: true, stopped_limit: false, interrupted: false });
    await runAndroidQaStage3();
    expect(getAndroidQaStage3Evidence()).toMatchObject({ status: 'failed', phase: 'text', failureCode: 'assertion' });
    expect(getAndroidQaStage3Evidence().steps.find(step => step.id === 'text')).toMatchObject({ status: 'failed',
      callbacks: 0, tokensPredicted: 0, outputCharacters: 7, contentCharacters: 7, completionDrained: true, stoppedEos: true });
    expect(JSON.stringify(getAndroidQaStage3Evidence())).not.toContain('PRIVATE');
  });
  const sessionFixture = (modify?: (turn: number, result: LlamaCompletionResult) => void) => {
    mockGetState.mockReturnValue({ activeModelId: 'qa-chat', status: 'ready', diagnostics: {
      backendMode: 'cpu', actualGpuAccelerated: false, loadedGpuLayers: 0, initNParallel: 1,
      stateCacheBudgetMb: 0, stateCacheMaxCheckpoints: 8,
    } });
    mockCompletion.mockImplementation(async options => {
      const turn = mockCompletion.mock.calls.length;
      if (turn > 3) throw new Error('End test before cancellation probe');
      const text = turn === 1 ? 'PRIVATE first answer' : 'PRIVATE one, two,';
      const result: LlamaCompletionResult = {
        text, content: text, tokens_predicted: 4, tokens_evaluated: turn === 1 ? 12 : 24, tokens_cached: 50,
        timings: { cache_n: turn === 2 ? 14 : 0, prompt_n: [12, 10, 24][turn - 1] },
        stopped_limit: true, interrupted: false, truncated: false, context_full: false,
      };
      modify?.(turn, result);
      options.onToken?.(text);
      return result;
    });
  };
  it('continues the real text turn and replays the same short prompt across owners without recording the conversation', async () => {
    sessionFixture();
    await runAndroidQaStage3();
    const [first, warm, cold] = mockCompletion.mock.calls.map(([request]) => request);
    expect(first.promptTurn).toMatchObject({ threadId: 'qa-owned', assistantId: expect.any(String) });
    expect(first.promptTurn?.previousAssistantId).toBeUndefined();
    expect(warm.promptTurn).toMatchObject({ threadId: 'qa-owned', previousAssistantId: first.promptTurn?.assistantId });
    expect(warm.promptTurn?.assistantId).not.toBe(first.promptTurn?.assistantId);
    expect(cold.promptTurn?.threadId).not.toBe(warm.promptTurn?.threadId);
    expect(cold.promptTurn?.previousAssistantId).toBe(warm.promptTurn?.assistantId);
    expect(cold.promptTurn?.assistantId).not.toBe(warm.promptTurn?.assistantId);
    expect(warm.messages).toEqual([...first.messages, { role: 'assistant', content: 'PRIVATE first answer' },
      { role: 'user', content: expect.any(String) }]);
    expect(warm.params).toMatchObject({ n_predict: 4, temperature: 0, enable_thinking: false });
    expect(cold.messages).toEqual(warm.messages);
    expect(cold.params).toEqual(warm.params);
    const evidence = getAndroidQaStage3Evidence();
    expect(evidence.phase).toBe('stop');
    expect(evidence.steps[2]).toMatchObject({ id: 'session_resume', status: 'passed', initialCacheTokens: 0,
      warmCacheTokens: 14, warmPromptTokens: 10, tokensEvaluated: 24, coldCacheTokens: 0, coldPromptTokens: 24,
      coldTokensEvaluated: 24, answersMatched: true, historyUnchanged: true });
    expect(JSON.stringify(evidence)).not.toMatch(/PRIVATE|qa-owned|qa-first|qa-next|qa-cold|messages|tokens_cached/);
  });
  it('suppresses early EOS only for the two fixed-length session comparisons', async () => {
    sessionFixture();
    await runAndroidQaStage3();
    const [first, warm, cold, stop] = mockCompletion.mock.calls.map(([request]) => request);
    expect(first.generation?.ignoreEos).not.toBe(true);
    expect(warm.generation?.ignoreEos).toBe(true);
    expect(cold.generation).toEqual(warm.generation);
    expect(stop.generation?.ignoreEos).not.toBe(true);
  });
  it.each([
    [1, { timings: { cache_n: 1, prompt_n: 11 } }],
    [2, { timings: { cache_n: 1, prompt_n: 23 } }], [2, { timings: { cache_n: 11, prompt_n: 13 } }],
    [2, { timings: undefined }], [2, { timings: { prompt_n: 24 } }],
    [2, { timings: { cache_n: 0, prompt_n: 24 } }], [2, { timings: { cache_n: 14, prompt_n: 9 } }],
    [3, { timings: { cache_n: 1, prompt_n: 23 } }], [3, { timings: { cache_n: 0, prompt_n: 20 } }],
    [3, { text: 'PRIVATE other' }], [3, { content: 'PRIVATE other' }], [3, { interrupted: true }],
  ] as const)('refuses an invalid session result on turn %s (%j)', async (target, patch) => {
    sessionFixture((turn, result) => { if (turn === target) Object.assign(result, patch); });
    await runAndroidQaStage3();
    const evidence = getAndroidQaStage3Evidence();
    expect(evidence).toMatchObject({ status: 'failed', phase: 'session_resume', failureCode: 'assertion' });
    expect(evidence.steps[3]).toMatchObject({ id: 'stop', status: 'not_run' });
    expect(JSON.stringify(evidence)).not.toMatch(/PRIVATE|qa-owned|tokens_cached/);
  });
  it.each([
    [1, { timings: { cache_n: 1, prompt_n: 11 } }, { initialCacheTokens: 1 }],
    [2, { stopped_eos: true, stopped_limit: false, tokens_predicted: 1 },
      { initialCacheTokens: 0, warmCacheTokens: 14, warmPromptTokens: 10, tokensPredicted: 1, stoppedEos: true, stoppedLimit: false }],
    [3, { stopped_eos: true, stopped_limit: false, tokens_predicted: 2 },
      { warmCacheTokens: 14, coldCacheTokens: 0, coldPromptTokens: 24, repeatedTokensPredicted: 2, coldStoppedEos: true, coldStoppedLimit: false }],
  ] as const)('keeps safe diagnostics when session turn %s fails before comparison', async (target, patch, metrics) => {
    sessionFixture((turn, result) => { if (turn === target) Object.assign(result, patch); });
    await runAndroidQaStage3();
    const evidence = getAndroidQaStage3Evidence();
    expect(evidence.steps[2]).toMatchObject({ id: 'session_resume', status: 'failed', ...metrics });
    expect(mockCompletion).toHaveBeenCalledTimes(target);
    expect(JSON.stringify(evidence)).not.toMatch(/PRIVATE|qa-owned|qa-first|qa-next|qa-cold|messages|tokens_cached/);
  });
  it('does not accept a successful cache comparison if the probe modified persisted history', async () => {
    sessionFixture(turn => { if (turn === 3) mockHistory.push('PRIVATE'); });
    await runAndroidQaStage3();
    const evidence = getAndroidQaStage3Evidence();
    expect(evidence.steps[2]).toMatchObject({ id: 'session_resume', status: 'failed', historyUnchanged: false });
    expect(JSON.stringify(evidence)).not.toContain('PRIVATE');
  });
  it('compares the complete applied profile across auxiliary restore, preserving values and adapter order', () => {
    const adapter = { artifactId: 'qa', artifactIdentity: 'source', baseModelIdentity: 'base', scale: 0.5, sizeBytes: 64 };
    const profile: ModelLoadParameters = { contextSize: 512, gpuLayers: 0, kvCacheType: 'f16', backendPolicy: 'cpu',
      cpuThreads: 4, nBatch: 128, selectedBackendDevices: [], noExtraBufts: false, loraAdapters: [adapter, { ...adapter, artifactId: 'second' }] };
    const identity = getAndroidQaEffectiveProfileIdentity(profile);
    expect(getAndroidQaEffectiveProfileIdentity({ ...profile, cpuMask: undefined,
      loraAdapters: [{ sizeBytes: 64, scale: 0.5, baseModelIdentity: 'base', artifactIdentity: 'source', artifactId: 'qa' }, { ...adapter, artifactId: 'second' }] })).toBe(identity);
    const changes: Partial<ModelLoadParameters>[] = [
      { contextSize: 1024 }, { gpuLayers: 1 }, { backendPolicy: 'gpu' }, { cpuThreads: 2 }, { nBatch: 64 },
      { selectedBackendDevices: null }, { noExtraBufts: undefined }, { noExtraBufts: true },
      { loraAdapters: [{ ...adapter, scale: 1 }, { ...adapter, artifactId: 'second' }] },
      { loraAdapters: [{ ...adapter, artifactId: 'second' }, adapter] },
    ];
    for (const change of changes) expect(getAndroidQaEffectiveProfileIdentity({ ...profile, ...change })).not.toBe(identity);
    expect(() => getAndroidQaEffectiveProfileIdentity(null)).toThrow('assertion');
  });
  it('is inert outside the isolated QA gate', async () => {
    mockEnabled.mockReturnValue(false);
    await runAndroidQaStage3();
    expect(getAndroidQaStage3Evidence().status).toBe('idle'); expect(mockLoad).not.toHaveBeenCalled();
  });
  it.each(['stage1', 'stage2', 'identity'])('does not touch the context before the %s precondition is confirmed', async failure => {
    if (failure === 'stage1') mockStage1.mockReturnValue({ status: 'failed' });
    if (failure === 'stage2') mockStage2.mockReturnValue({ status: 'running' });
    if (failure === 'identity') mockGetModel.mockReturnValue({ id: 'qa-chat', localPath: 'qa.gguf', downloadIntegrity: { sha256: 'unverified' } });
    await runAndroidQaStage3();
    expect(getAndroidQaStage3Evidence()).toMatchObject({ status: 'failed', failureCode: 'precondition' });
    expect(getAndroidQaStage3Evidence().steps.every(step => step.status === 'not_run')).toBe(true);
    expect(mockLoad).not.toHaveBeenCalled(); expect(mockUnload).not.toHaveBeenCalled(); expect(mockRestoreThread).not.toHaveBeenCalled();
  });
  it('holds uncertain native work after timeout and ignores a late successful settlement', async () => {
    jest.useFakeTimers();
    let resolveLoad: () => void = () => undefined;
    mockLoad.mockImplementationOnce(() => new Promise<void>(resolve => { resolveLoad = resolve; }));
    const pending = runAndroidQaStage3({ operationTimeoutMs: 20 });
    expect(runAndroidQaStage3()).toBe(pending);
    await jest.advanceTimersByTimeAsync(21); await pending;
    expect(getAndroidQaStage3Evidence()).toMatchObject({ status: 'failed', phase: 'cpu_load', requiresForceStop: true, failureCode: 'timeout' });
    expect(mockLoad).toHaveBeenCalledTimes(1); expect(mockUnload).not.toHaveBeenCalled(); expect(mockRestoreThread).not.toHaveBeenCalled();
    resolveLoad(); await Promise.resolve(); await Promise.resolve();
    expect(getAndroidQaStage3Evidence().status).toBe('failed');
    expect(mockLoad).toHaveBeenCalledTimes(1); expect(mockUpdateSettings).not.toHaveBeenCalled();
  });
  it('restores the original confirmed load profile after a settled assertion failure', async () => {
    await runAndroidQaStage3();
    expect(getAndroidQaStage3Evidence()).toMatchObject({ status: 'failed', failureCode: 'assertion', requiresForceStop: false });
    expect(mockLoad).toHaveBeenLastCalledWith('qa-chat', { forceReload: true, loadParamsMode: 'replace', loadParamsOverride: { contextSize: 512 } });
    expect(mockRestoreThread).toHaveBeenCalledWith('original');
    expect(mockUpdateSettings).toHaveBeenCalledWith({ auxiliaryModels: {} });
  });
});
