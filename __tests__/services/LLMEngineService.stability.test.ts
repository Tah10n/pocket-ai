import { llmEngineService } from '../../src/services/LLMEngineService';
import { hardwareListenerService } from '../../src/services/HardwareListenerService';
import { registry } from '../../src/services/LocalStorageRegistry';
import { inferenceBackendService } from '../../src/services/InferenceBackendService';
import { createStorage } from '../../src/services/storage';
import DeviceInfo from 'react-native-device-info';
import { initLlama, releaseAllLlama } from 'llama.rn';
import { updateSettings } from '../../src/services/SettingsStore';
import { EngineStatus } from '../../src/types/models';
import { installQueuedCompletionContextFixture } from '../fixtures/queuedCompletionContext';

beforeEach(installQueuedCompletionContextFixture);

jest.mock('../../src/services/LocalStorageRegistry', () => ({
    registry: {
        getModel: jest.fn(),
        updateModel: jest.fn(),
        getModels: jest.fn(),
        saveModels: jest.fn(),
    }
}));

jest.mock('react-native-device-info', () => ({
    getTotalMemory: jest.fn(),
}));

jest.mock('llama.rn', () => ({
    initLlama: jest.fn(),
    releaseAllLlama: jest.fn().mockResolvedValue(undefined),
    toggleNativeLog: jest.fn().mockResolvedValue(undefined),
    addNativeLogListener: jest.fn().mockReturnValue({ remove: jest.fn() }),
    loadLlamaModelInfo: jest.fn().mockResolvedValue({}),
    getBackendDevicesInfo: jest.fn().mockResolvedValue([
        {
            type: 'gpu',
            backend: 'OpenCL',
            deviceName: 'QUALCOMM Adreno(TM) 740',
            maxMemorySize: 0,
        },
    ]),
    BuildInfo: { number: 'test', commit: 'test' },
}));

jest.mock('expo-file-system/legacy', () => ({
    getInfoAsync: jest.fn().mockResolvedValue({ exists: true }),
    documentDirectory: '/mock/',
}));

jest.mock('../../src/services/SettingsStore', () => ({
    getModelLoadParametersForModel: jest.fn().mockReturnValue({
        contextSize: 2048,
        gpuLayers: null,
    }),
    updateSettings: jest.fn(),
}));

jest.mock('react-native-fs', () => ({
    DocumentDirectoryPath: '/mock/path',
    exists: jest.fn().mockResolvedValue(true),
}));

function createMockContext(options?: { n_gpu_layers?: number }) {
    const layers = options?.n_gpu_layers ?? 0;
    const accelerated = layers > 0;

    return {
        model: { metadata: { 'general.architecture': 'qwen2', 'tokenizer.ggml.model': 'gpt2', 'tokenizer.ggml.pre': 'qwen2' } },
        completion: jest.fn().mockResolvedValue({ text: '' }),
        getFormattedChat: jest.fn().mockResolvedValue({ prompt: 'Formatted prompt', additional_stops: [] }),
        tokenize: jest.fn().mockResolvedValue({ tokens: [] }),
        stopCompletion: jest.fn().mockResolvedValue(undefined),
        gpu: accelerated,
        devices: accelerated ? ['Adreno GPU'] : [],
        reasonNoGPU: accelerated ? '' : 'GPU disabled',
        systemInfo: 'Android test device',
        androidLib: accelerated ? 'libOpenCL.so' : null,
    };
}

async function waitForMockCall(mock: jest.Mock, maxTicks = 50): Promise<void> {
    for (let i = 0; i < maxTicks && mock.mock.calls.length === 0; i += 1) {
        await Promise.resolve();
    }
    expect(mock).toHaveBeenCalled();
}

describe('LLMEngineService Stability', () => {
    const mockModel = {
        id: 'repo/model',
        name: 'model',
        parameters: '3B',
        contextWindow: 2048,
        sizeBytes: 1024,
        downloadUrl: 'url',
    };

    beforeEach(() => {
        jest.clearAllMocks();
        createStorage('pocket-ai-last-good-profiles', { tier: 'private' }).clearAll();
        (initLlama as jest.Mock).mockReset();
        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => createMockContext(options));
        (releaseAllLlama as jest.Mock).mockResolvedValue(undefined);
        (registry.getModel as jest.Mock).mockReturnValue({
            id: mockModel.id,
            localPath: 'model.gguf',
            lifecycleStatus: 'downloaded'
        });
        (registry.getModels as jest.Mock).mockReturnValue([]);
        inferenceBackendService.clearCache();
        // Reset singleton state
        (llmEngineService as any).state = {
            status: 'idle',
            loadProgress: 0,
        };
        (llmEngineService as any).context = null;
        (llmEngineService as any).initPromise = null;
        (llmEngineService as any).operationQueue = Promise.resolve();
        (llmEngineService as any).exclusiveOperationCount = 0;
        (llmEngineService as any).auxiliaryOperation = null;
        (llmEngineService as any).auxiliaryRestoreError = undefined;
        (llmEngineService as any).autotuneReserved = false;
        (llmEngineService as any).contextOperationQueue = Promise.resolve();
        (llmEngineService as any).activeCompletionPromise = null;
        (llmEngineService as any).activeCompletionReject = null;
        (llmEngineService as any).contextOperationRunner?.reset?.(new Error('test reset'));
        (llmEngineService as any).orphanedContextOperationDrains?.clear?.();
        (llmEngineService as any).orphanedContextReleasePromise = null;
        (llmEngineService as any).orphanedContextReleaseError = null;
        (llmEngineService as any).orphanedContextReleaseTerminalReason = null;
        (llmEngineService as any).orphanedContextReleaseWatchActive = false;
        (llmEngineService as any).contextRecoveryAttempt += 1;
        (llmEngineService as any).contextRecoveryPromise = null;
        (llmEngineService as any).contextRecoveryStatus = 'idle';
        (llmEngineService as any).contextRecoveryModelId = null;
        (llmEngineService as any).thinkingCapabilityProbeBlocksByModelId?.clear?.();
        (llmEngineService as any).activeContextOperationPromises?.clear?.();
        (llmEngineService as any).activeContextOperationRejects?.clear?.();
        (llmEngineService as any).completionInterruptGeneration = 0;
        (llmEngineService as any).additionalStopWordsCache?.clear?.();
        (llmEngineService as any).isUnloading = false;
        (llmEngineService as any).activeContextSize = 2048;
        (llmEngineService as any).activeGpuLayers = null;
        (llmEngineService as any).safeModeLoadLimits = null;
        (llmEngineService as any).lastLifecycleEvent = null;
        (llmEngineService as any).lastLifecycleError = null;
        hardwareListenerService.resetLowMemoryFlag();
    });

    const auxiliaryRequest = () => ({
        modelId: 'repo/embedding',
        initParams: { model: '/mock/embedding.gguf', embedding: true, n_ctx: 512, n_gpu_layers: 0 },
        isCurrent: () => true,
    });

    it('reserves deletion until it settles before queued model initialization', async () => {
        let finishDelete!: () => void;
        const remove = jest.fn(() => new Promise<void>(resolve => { finishDelete = resolve; }));
        const deleting = llmEngineService.runWithIdleModelResources(remove);
        await waitForMockCall(remove);
        const loading = llmEngineService.load(mockModel.id);
        await expect(llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => true)).rejects.toMatchObject({ code: 'engine_busy' });
        await Promise.resolve();
        expect(initLlama).not.toHaveBeenCalled();
        finishDelete();
        await deleting;
        await loading;
        expect(initLlama).toHaveBeenCalledTimes(1);
        await llmEngineService.unload();
    });

    it('releases the deletion lease after filesystem failure', async () => {
        await expect(llmEngineService.runWithIdleModelResources(async () => { throw new Error('disk failure'); })).rejects.toThrow('disk failure');
        await llmEngineService.load(mockModel.id);
        expect(llmEngineService.getState().status).toBe('ready');
        await llmEngineService.unload();
    });

    it('temporarily uses B and restores A without writing chat selection settings', async () => {
        await llmEngineService.load(mockModel.id);
        (updateSettings as jest.Mock).mockClear();
        const release = jest.fn().mockResolvedValue(undefined);
        const aux = { ...createMockContext(), release };
        (initLlama as jest.Mock).mockImplementation(async (options) => options.embedding ? aux : createMockContext(options));
        const beforeInit = jest.fn(async () => {
            expect(llmEngineService.getState().activeModelId).toBeUndefined();
            expect(releaseAllLlama).toHaveBeenCalledTimes(1);
        });
        const result = await llmEngineService.runWithAuxiliaryContext({ ...auxiliaryRequest(), beforeInit }, async context => {
            expect(context).toBe(aux);
            expect(llmEngineService.getState().auxiliaryOperation).toBe(true);
            return { dimensions: 384 };
        });
        expect(result).toEqual({ dimensions: 384 });
        expect(beforeInit).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledTimes(1);
        expect(llmEngineService.getState()).toMatchObject({ activeModelId: mockModel.id, status: 'ready', auxiliaryOperation: false });
        expect(updateSettings).not.toHaveBeenCalled();
        await llmEngineService.unload();
    });

    it('rejects auxiliary work during generation without stopping or releasing chat', async () => {
        await llmEngineService.load(mockModel.id);
        const context = (llmEngineService as any).context;
        (llmEngineService as any).activeCompletionPromise = new Promise(() => undefined);
        await expect(llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => true)).rejects.toMatchObject({ code: 'engine_busy' });
        expect(context.stopCompletion).not.toHaveBeenCalled();
        expect(releaseAllLlama).not.toHaveBeenCalled();
        (llmEngineService as any).activeCompletionPromise = null;
        await llmEngineService.unload();
    });

    it('restores through the actual internal load path without deadlock inside a genuine local-tool lease', async () => {
        await llmEngineService.load(mockModel.id);
        const previous = llmEngineService.getEffectiveLoadParameters();
        const identity = llmEngineService.getPromptContextIdentity();
        const lease = llmEngineService.beginLocalToolRun(mockModel.id);
        (updateSettings as jest.Mock).mockClear();
        (initLlama as jest.Mock).mockClear().mockImplementation(async options => ({
            ...createMockContext(options), release: jest.fn().mockResolvedValue(undefined),
        }));
        try {
            const result = await llmEngineService.runWithAuxiliarySequence({ runOwner: lease.token, isCurrent: () => true }, async sequence => {
                await sequence.withContext(auxiliaryRequest(), async () => 1);
                return sequence.withContext({ ...auxiliaryRequest(), modelId: 'repo/reranker',
                    initParams: { ...auxiliaryRequest().initParams, pooling_type: 'rank' } }, async () => 2);
            });
            expect(result).toBe(2);
            expect(initLlama).toHaveBeenCalledTimes(3);
            expect(llmEngineService.getEffectiveLoadParameters()).toEqual(previous);
            expect(llmEngineService.getPromptContextIdentity()).not.toBe(identity);
            expect(updateSettings).not.toHaveBeenCalled();
            lease.assertCurrent();
            await expect(llmEngineService.countPromptTokens({ messages: [], runOwner: lease.token })).resolves.toBe(0);
            await expect(llmEngineService.chatCompletion({ messages: [], runOwner: lease.token })).resolves.toEqual({ text: '' });
        } finally { lease.finish(); await llmEngineService.unload(); }
    });

    it('safely restores the actual loaded A profile after a cancelled tool-owned native callback drains', async () => {
        await llmEngineService.load(mockModel.id);
        const previous = llmEngineService.getEffectiveLoadParameters();
        const lease = llmEngineService.beginLocalToolRun(mockModel.id);
        const abort = new AbortController();
        let resolveDrain!: () => void;
        const drain = new Promise<void>(resolve => { resolveDrain = resolve; });
        let started = false;
        const receipt = jest.fn();
        (initLlama as jest.Mock).mockClear().mockImplementation(async options => ({
            ...createMockContext(options), release: jest.fn().mockResolvedValue(undefined),
        }));
        try {
            const transaction = llmEngineService.runWithAuxiliarySequence({ runOwner: lease.token, signal: abort.signal,
                isCurrent: () => !abort.signal.aborted, isSelectionCurrent: () => true, onRestored: receipt },
            sequence => sequence.withContext({ ...auxiliaryRequest(), signal: abort.signal }, async () => {
                started = true; await drain; return 1;
            }));
            const rejected = expect(transaction).rejects.toMatchObject({ code: 'engine_busy' });
            for (let attempt = 0; attempt < 200 && !started; attempt++) await Promise.resolve();
            expect(started).toBe(true);
            abort.abort(); await llmEngineService.stopCompletion();
            expect(initLlama).toHaveBeenCalledTimes(1);
            resolveDrain(); await rejected;
            expect(initLlama).toHaveBeenCalledTimes(2);
            expect(llmEngineService.getEffectiveLoadParameters()).toEqual(previous);
            expect(llmEngineService.getState()).toMatchObject({ status: EngineStatus.READY, activeModelId: mockModel.id });
            expect(receipt).not.toHaveBeenCalled();
            expect(() => lease.assertCurrent()).toThrow();
            lease.finish();
            await expect(llmEngineService.chatCompletion({ messages: [] })).resolves.toEqual({ text: '' });
        } finally { resolveDrain(); lease.finish(); await llmEngineService.unload(); }
    });

    it('reserves the shared lifecycle during pending init and releases late cancelled B before another init', async () => {
        let resolveInit!: (context: any) => void;
        (initLlama as jest.Mock).mockImplementation(() => new Promise(resolve => { resolveInit = resolve; }));
        const abort = new AbortController();
        const check = jest.fn(async () => true);
        const pending = llmEngineService.runWithAuxiliaryContext({ ...auxiliaryRequest(), signal: abort.signal }, check);
        const rejected = expect(pending).rejects.toMatchObject({ code: 'engine_busy' });
        await waitForMockCall(initLlama as jest.Mock);
        expect(() => llmEngineService.reserveAutotuneContext()).toThrow();
        await expect(llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), check)).rejects.toMatchObject({ code: 'engine_busy' });
        await expect(llmEngineService.load(mockModel.id)).rejects.toMatchObject({ code: 'engine_busy' });
        expect(() => llmEngineService.assertModelResourcesIdle()).toThrow();
        abort.abort();
        expect(llmEngineService.hasAuxiliaryContextOperation()).toBe(true);
        const release = jest.fn().mockResolvedValue(undefined);
        resolveInit({ ...createMockContext(), release });
        await rejected;
        expect(check).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
        expect(llmEngineService.hasAuxiliaryContextOperation()).toBe(false);
        expect(() => llmEngineService.assertModelResourcesIdle()).not.toThrow();
    });

    it('does not restore A after chat selection or private state changes', async () => {
        await llmEngineService.load(mockModel.id);
        let current = true;
        const release = jest.fn().mockResolvedValue(undefined);
        (initLlama as jest.Mock).mockClear().mockResolvedValue({ ...createMockContext(), release });
        await expect(llmEngineService.runWithAuxiliaryContext({ ...auxiliaryRequest(), isCurrent: () => current }, async () => {
            current = false;
            return true;
        })).rejects.toMatchObject({ code: 'engine_busy' });
        expect(initLlama).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledTimes(1);
        expect(llmEngineService.getState().activeModelId).toBeUndefined();
        expect(() => llmEngineService.assertModelResourcesIdle()).not.toThrow();
    });

    it('retains ownership after B release fails and does not restore or allow a new load', async () => {
        await llmEngineService.load(mockModel.id);
        const release = jest.fn().mockRejectedValue(new Error('/private/path should not escape'));
        (initLlama as jest.Mock).mockClear().mockResolvedValue({ ...createMockContext(), release });
        await expect(llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => true)).rejects.toMatchObject({ code: 'engine_recovery_required' });
        expect(initLlama).toHaveBeenCalledTimes(1);
        await expect(llmEngineService.load(mockModel.id)).rejects.toMatchObject({ code: 'engine_recovery_required' });
        expect(() => llmEngineService.assertModelResourcesIdle()).toThrow();
        expect(JSON.stringify(llmEngineService.getState())).not.toContain('/private/path');
    });

    it('keeps memory blocked after B release times out even when the release completes late', async () => {
        jest.useFakeTimers();
        try {
            let resolveRelease!: () => void;
            const release = jest.fn(() => new Promise<void>(resolve => { resolveRelease = resolve; }));
            (initLlama as jest.Mock).mockResolvedValue({ ...createMockContext(), release });
            const pending = llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => true);
            const rejected = expect(pending).rejects.toMatchObject({ code: 'engine_recovery_required' });
            await waitForMockCall(release);
            await jest.advanceTimersByTimeAsync(60_000);
            await rejected;
            expect(() => llmEngineService.assertModelResourcesIdle()).toThrow();
            resolveRelease();
            await Promise.resolve();
            await expect(llmEngineService.load(mockModel.id)).rejects.toMatchObject({ code: 'engine_recovery_required' });
            expect(initLlama).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    it('reports a failed A restore and retains its saved selection', async () => {
        await llmEngineService.load(mockModel.id);
        (updateSettings as jest.Mock).mockClear();
        (initLlama as jest.Mock).mockResolvedValue({ ...createMockContext(), release: jest.fn().mockResolvedValue(undefined) });
        await expect(llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => {
            (registry.getModel as jest.Mock).mockReturnValue(undefined);
            return true;
        })).rejects.toMatchObject({ code: 'model_load_failed' });
        expect(llmEngineService.getState()).toMatchObject({ status: 'error', auxiliaryRestoreError: expect.any(String) });
        expect(updateSettings).not.toHaveBeenCalled();
        (registry.getModel as jest.Mock).mockReturnValue({ ...mockModel, localPath: 'model.gguf', lifecycleStatus: 'downloaded' });
        await llmEngineService.load(mockModel.id);
        expect(llmEngineService.getState().auxiliaryRestoreError).toBeUndefined();
        expect(llmEngineService.getState().status).toBe('ready');
        await llmEngineService.unload();
    });

    it('retains ownership until a timed-out multimodal release settles and requires explicit chat retry', async () => {
        jest.useFakeTimers();
        try {
            await llmEngineService.load(mockModel.id);
            let finishProjectorRelease!: () => void;
            const releaseMultimodal = jest.fn(() => new Promise<void>(resolve => { finishProjectorRelease = resolve; }));
            const release = jest.fn().mockResolvedValue(undefined);
            const context = (llmEngineService as any).context;
            context.releaseMultimodal = releaseMultimodal;
            context.release = release;
            (llmEngineService as any).activeMultimodalContext = { modelId: mockModel.id, projectorId: 'projector' };
            (initLlama as jest.Mock).mockClear();
            const pending = llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => true);
            const rejected = expect(pending).rejects.toMatchObject({ code: 'engine_recovery_required' });
            await waitForMockCall(releaseMultimodal);
            await jest.advanceTimersByTimeAsync(10_000);
            await rejected;
            expect(initLlama).not.toHaveBeenCalled();
            expect(releaseAllLlama).not.toHaveBeenCalled();
            expect(release).not.toHaveBeenCalled();
            expect(() => llmEngineService.assertModelResourcesIdle()).toThrow();
            finishProjectorRelease();
            await waitForMockCall(release);
            for (let i = 0; i < 30; i += 1) await Promise.resolve();
            expect(release).toHaveBeenCalledTimes(1);
            expect(() => llmEngineService.assertModelResourcesIdle()).not.toThrow();
            expect(llmEngineService.getState().auxiliaryRestoreError).toBeDefined();
            await llmEngineService.load(mockModel.id);
            expect(llmEngineService.getState().auxiliaryRestoreError).toBeUndefined();
            await llmEngineService.unload();
        } finally {
            jest.useRealTimers();
        }
    });

    it('does not initialize B if release of idle A fails', async () => {
        await llmEngineService.load(mockModel.id);
        (initLlama as jest.Mock).mockClear();
        (releaseAllLlama as jest.Mock).mockRejectedValueOnce(new Error('release failed'));
        await expect(llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => true)).rejects.toMatchObject({ code: 'engine_recovery_required' });
        expect(initLlama).not.toHaveBeenCalled();
        expect(() => llmEngineService.assertModelResourcesIdle()).toThrow();
    });

    it('holds the chat owner across autotune candidate loads and publishes release exactly once', async () => {
        await llmEngineService.load(mockModel.id);
        const candidate = 'repo/candidate';
        (registry.getModel as jest.Mock).mockImplementation((id: string) => ({
            id, localPath: id === candidate ? 'candidate.gguf' : 'model.gguf', lifecycleStatus: 'downloaded',
        }));
        (updateSettings as jest.Mock).mockClear();
        const owners: (string | null | undefined)[] = [];
        const unsubscribe = llmEngineService.subscribe(state => { owners.push(state.autotuneOwnerModelId); });
        const release = llmEngineService.reserveAutotuneContext();
        try {
            expect(owners).toEqual([undefined, mockModel.id]);
            await llmEngineService.unload();
            expect(llmEngineService.getState().activeModelId).toBeUndefined();
            await llmEngineService.load(candidate);
            expect(llmEngineService.getState().activeModelId).toBe(candidate);
            await llmEngineService.unload();
            await llmEngineService.load(mockModel.id);
            expect(owners.slice(1).every(owner => owner === mockModel.id)).toBe(true);
            const beforeRelease = owners.length;
            release();
            release();
            expect(owners).toHaveLength(beforeRelease + 1);
            expect(updateSettings).not.toHaveBeenCalledWith(expect.objectContaining({ activeModelId: expect.anything() }));
            expect(updateSettings).not.toHaveBeenCalledWith(expect.objectContaining({ activeModelId: null }));
            expect(llmEngineService.getState().autotuneOwnerModelId).toBeUndefined();
            expect(llmEngineService.getState().activeModelId).toBe(mockModel.id);
        } finally {
            unsubscribe();
            release();
            await llmEngineService.unload();
        }
    });

    it('keeps the original selection when autotune cannot reload the previous model', async () => {
        await llmEngineService.load(mockModel.id);
        (updateSettings as jest.Mock).mockClear();
        const release = llmEngineService.reserveAutotuneContext();
        try {
            await llmEngineService.unload();
            (registry.getModel as jest.Mock).mockReturnValue(undefined);
            await expect(llmEngineService.load(mockModel.id)).rejects.toThrow();
        } finally {
            release();
        }
        expect(llmEngineService.getState().autotuneOwnerModelId).toBeUndefined();
        expect(llmEngineService.getState().activeModelId).toBeUndefined();
        expect(updateSettings).not.toHaveBeenCalled();
    });

    it('clears a no-model reservation after an error without allowing stale release to break the next run', () => {
        const unsubscribe = llmEngineService.subscribe(state => {
            if (state.autotuneOwnerModelId !== undefined) throw new Error('failed observer');
        });
        try {
            const first = llmEngineService.reserveAutotuneContext();
            try {
                expect(llmEngineService.getState().autotuneOwnerModelId).toBeNull();
                expect(() => llmEngineService.reserveAutotuneContext()).toThrow();
            } finally {
                first();
            }
            const second = llmEngineService.reserveAutotuneContext();
            try {
                first();
                expect(llmEngineService.getState().autotuneOwnerModelId).toBeNull();
                expect(() => llmEngineService.reserveAutotuneContext()).toThrow();
            } finally {
                second();
            }
            expect(llmEngineService.getState().autotuneOwnerModelId).toBeUndefined();
        } finally {
            unsubscribe();
        }
    });

    it('excludes auxiliary loads and file deletion throughout autotune gaps then resumes after lease release', async () => {
        const release = llmEngineService.reserveAutotuneContext();
        expect(() => llmEngineService.reserveAutotuneContext()).toThrow();
        await expect(llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => true)).rejects.toMatchObject({ code: 'engine_busy' });
        expect(() => llmEngineService.assertModelResourcesIdle()).toThrow();
        expect(initLlama).not.toHaveBeenCalled();
        release();
        release();
        await expect(llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), async () => true)).resolves.toBe(true);
    });

    it('invalidates B on memory pressure during native init and releases late success without restoring A', async () => {
        await llmEngineService.load(mockModel.id);
        let resolveInit!: (context: any) => void;
        (initLlama as jest.Mock).mockClear().mockImplementation(() => new Promise(resolve => { resolveInit = resolve; }));
        const operation = jest.fn(async () => true);
        const pending = llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), operation);
        const rejected = expect(pending).rejects.toMatchObject({ code: 'engine_busy' });
        await waitForMockCall(initLlama as jest.Mock);
        const release = jest.fn().mockResolvedValue(undefined);
        // @ts-ignore - native warning entry point used by existing low-memory tests.
        hardwareListenerService.updateStatus({ isLowMemory: true });
        expect(release).not.toHaveBeenCalled();
        resolveInit({ ...createMockContext(), release });
        await rejected;
        expect(operation).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
        expect(initLlama).toHaveBeenCalledTimes(1);
        expect(llmEngineService.getState().activeModelId).toBeUndefined();
    });

    it('does not release B under an unsettled native check and only cleans up after the raw operation settles', async () => {
        jest.useFakeTimers();
        try {
            let resolveNative!: (value: boolean) => void;
            const operation = jest.fn(() => new Promise<boolean>(resolve => { resolveNative = resolve; }));
            const release = jest.fn().mockResolvedValue(undefined);
            (initLlama as jest.Mock).mockResolvedValue({ ...createMockContext(), release });
            const pending = llmEngineService.runWithAuxiliaryContext(auxiliaryRequest(), operation);
            const rejected = expect(pending).rejects.toMatchObject({ code: 'engine_recovery_required' });
            await waitForMockCall(operation);
            await jest.advanceTimersByTimeAsync(30_000);
            await rejected;
            expect(release).not.toHaveBeenCalled();
            expect(() => llmEngineService.assertModelResourcesIdle()).toThrow();
            resolveNative(true);
            await waitForMockCall(release);
            for (let i = 0; i < 20; i += 1) await Promise.resolve();
            expect(release).toHaveBeenCalledTimes(1);
            expect(() => llmEngineService.assertModelResourcesIdle()).not.toThrow();
        } finally {
            jest.useRealTimers();
        }
    });

    it('loads a model even when total-memory resolution fails', async () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

        (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValueOnce(new Error('E_TOTAL_MEM'));
        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => createMockContext(options));

        try {
            await expect(llmEngineService.load(mockModel.id)).resolves.toBeUndefined();
            expect(initLlama).toHaveBeenCalled();
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('clears stale multimodal diagnostics before a fresh model load', async () => {
        (llmEngineService as any).recentMultimodalDiagnostics = {
            visionCapability: 'vision_capable',
            projectorPresence: 'failed',
            projectorPathCategory: 'models',
            readinessStatus: 'failed',
            failureReason: 'Previous projector failure',
            attachmentCount: 1,
        };

        await llmEngineService.load(mockModel.id);

        expect(llmEngineService.getState().diagnostics?.multimodal).toBeUndefined();
    });

    it('returns unknown for fitsInRam checks when total-memory resolution fails', async () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

        (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValueOnce(new Error('E_TOTAL_MEM'));

        try {
            await expect(llmEngineService.fitsInRam(1_700_000_000)).resolves.toMatchObject({
                decision: 'unknown',
                confidence: 'low',
            });
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('uses 0 GPU layers on low-end devices (e.g. 4GB RAM)', async () => {
        // Mock 4GB RAM
        (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(4 * 1024 * 1024 * 1024);
        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => createMockContext(options));

        await llmEngineService.load(mockModel.id);

        expect(initLlama).toHaveBeenCalledWith(
            expect.objectContaining({
                n_gpu_layers: 0,
            }),
            expect.any(Function)
        );
    });

    it('falls back to CPU if GPU initialization fails', async () => {
        // Mock 12GB RAM -> should try 35 GPU layers first
        (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(12 * 1024 * 1024 * 1024);
        
        // Fail any GPU init attempt, succeed on CPU fallback.
        (initLlama as jest.Mock).mockImplementation(async (options: { n_gpu_layers?: number }) => {
            if ((options?.n_gpu_layers ?? 0) > 0) {
                throw new Error('GPU OOM');
            }
            return createMockContext(options);
        });

        await llmEngineService.load(mockModel.id);

        expect((initLlama as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(2);
        
        const firstInitOptions = (initLlama as jest.Mock).mock.calls[0]?.[0] as { n_gpu_layers?: number } | undefined;
        expect(firstInitOptions?.n_gpu_layers ?? 0).toBeGreaterThan(0);
        
        const lastInitOptions = (initLlama as jest.Mock).mock.calls.at(-1)?.[0] as { n_gpu_layers?: number } | undefined;
        expect(lastInitOptions?.n_gpu_layers ?? 0).toBe(0);
    });

    it('unloads model automatically when system issues memory warning', async () => {
        (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1024 * 1024 * 1024);
        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => createMockContext(options));

        await llmEngineService.load(mockModel.id);
        expect(llmEngineService.getState().status).toBe('ready');

        // Simulate OS memory warning via hardwareListenerService
        // @ts-ignore - access private method for testing or use the public setter if we made one
        hardwareListenerService.updateStatus({ isLowMemory: true });

        // Unload is asynchronous, wait a tick
        await new Promise(process.nextTick);

        expect(releaseAllLlama).toHaveBeenCalled();
        expect(llmEngineService.getState().status).toBe('idle');
        
        // Ensure flag is reset after unload
        expect(hardwareListenerService.getCurrentStatus().isLowMemory).toBe(false);
    });

    it('reports low-memory unload failures without an unhandled rejection', async () => {
        (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1024 * 1024 * 1024);
        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => createMockContext(options));
        const nativeFailureSentinel = 'hf_PRIVATE_LOW_MEMORY_UNLOAD_SENTINEL';
        (releaseAllLlama as jest.Mock).mockRejectedValueOnce(
            new Error(`native release failed ${nativeFailureSentinel} at C:\\Users\\private\\model.gguf`),
        );

        await llmEngineService.load(mockModel.id);
        expect(llmEngineService.getState().status).toBe('ready');

        // @ts-ignore - drive the same service update used by the native memory warning event.
        hardwareListenerService.updateStatus({ isLowMemory: true });

        for (let i = 0; i < 10 && llmEngineService.getState().status !== 'error'; i += 1) {
            await new Promise(process.nextTick);
        }

        expect(llmEngineService.getState()).toEqual(expect.objectContaining({
            status: 'error',
            lastError: 'Failed to unload the model after a low-memory warning',
            diagnostics: expect.objectContaining({
                lastLifecycleEvent: 'low_memory_unload_failed',
                lastLifecycleError: 'Failed to unload the model after a low-memory warning',
            }),
        }));
        expect(JSON.stringify(llmEngineService.getState())).not.toContain(nativeFailureSentinel);
        expect(JSON.stringify(llmEngineService.getState())).not.toContain('C:\\Users\\private');
    });

    it('serializes concurrent load requests and leaves the newest model active', async () => {
        (registry.getModel as jest.Mock).mockImplementation((modelId: string) => ({
            id: modelId,
            localPath: `${modelId.replace('/', '_')}.gguf`,
            lifecycleStatus: 'downloaded',
        }));

        let resolveFirstLoad: (() => void) | undefined;
        (initLlama as jest.Mock)
            .mockImplementationOnce((options?: { n_gpu_layers?: number }) => new Promise((resolve) => {
                resolveFirstLoad = () => resolve(createMockContext(options));
            }))
            .mockImplementationOnce(async (options?: { n_gpu_layers?: number }) => createMockContext(options));

        const firstLoad = llmEngineService.load('repo/model-a');
        const secondLoad = llmEngineService.load('repo/model-b');

        while ((initLlama as jest.Mock).mock.calls.length === 0) {
            await Promise.resolve();
        }
        resolveFirstLoad?.();
        await Promise.all([firstLoad, secondLoad]);

        expect(initLlama).toHaveBeenCalledTimes(2);
        expect(releaseAllLlama).toHaveBeenCalledTimes(1);
        expect(llmEngineService.getState()).toEqual(
            expect.objectContaining({
                status: 'ready',
                activeModelId: 'repo/model-b',
            }),
        );
    });

    it('stops an in-flight completion before unloading the model', async () => {
        let resolveCompletion: ((value: { text: string }) => void) | undefined;
        const stopCompletion = jest.fn().mockImplementation(async () => {
            resolveCompletion?.({ text: 'Stopped during unload' });
        });
        const completion = jest.fn(() => new Promise((resolve) => {
            resolveCompletion = resolve;
        }));

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            completion,
            stopCompletion,
        }));

        await llmEngineService.load(mockModel.id);
        const completionPromise = llmEngineService.chatCompletion({
            messages: [{ role: 'user', content: 'Hello' }],
            params: { n_predict: 16 },
        });

        await waitForMockCall(completion);

        await llmEngineService.unload();

        await expect(completionPromise).resolves.toEqual({ text: 'Stopped during unload', interrupted: true });
        expect(stopCompletion).toHaveBeenCalled();
        expect(llmEngineService.getState().status).toBe('idle');
    });

    it('waits for a completion task that has not reached native completion before releasing llama', async () => {
        let resolveFormatted: (() => void) | undefined;
        const getFormattedChat = jest.fn(() => new Promise((resolve) => {
            resolveFormatted = () => resolve({ prompt: 'Formatted prompt', additional_stops: [] });
        }));
        const completion = jest.fn().mockResolvedValue({ text: 'Should not run during unload' });
        const stopCompletion = jest.fn().mockResolvedValue(undefined);

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            completion,
            getFormattedChat,
            stopCompletion,
        }));

        await llmEngineService.load(mockModel.id);
        const completionPromise = llmEngineService.chatCompletion({
            messages: [{ role: 'user', content: 'Hello' }],
            params: { n_predict: 16 },
        });

        for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
            await Promise.resolve();
        }
        expect(getFormattedChat).toHaveBeenCalled();

        const unloadPromise = llmEngineService.unload();
        for (let i = 0; i < 5 && stopCompletion.mock.calls.length === 0; i += 1) {
            await Promise.resolve();
        }

        expect(stopCompletion).toHaveBeenCalled();
        expect(releaseAllLlama).not.toHaveBeenCalled();

        resolveFormatted?.();
        await Promise.resolve();
        expect(completion).not.toHaveBeenCalled();
        await expect(completionPromise).rejects.toMatchObject({ code: 'engine_unloading' });
        await unloadPromise;

        expect(releaseAllLlama).toHaveBeenCalled();
        expect(llmEngineService.getState().status).toBe('idle');
    });

    it.each(['terminal', 'stop_ack'] as const)('keeps the CPU context when queued Stop receives a late %s within its drain budget', async late => {
        jest.useFakeTimers();
        let finish!: () => void;
        let acknowledge!: () => void;
        const completion = jest.fn((_params, _callback) => Promise.resolve({ text: 'next' }))
            .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ text: '' }); }));
        const stopCompletion = jest.fn(() => new Promise<void>(resolve => { acknowledge = resolve; }));
        (initLlama as jest.Mock).mockImplementation(async () => ({ ...createMockContext(), completion, stopCompletion }));
        try {
            await llmEngineService.load(mockModel.id);
            const identity = llmEngineService.getPromptContextIdentity();
            const onToken = jest.fn();
            (releaseAllLlama as jest.Mock).mockClear();
            const messages = [{ role: 'user' as const, content: 'four documents' }];
            const result = llmEngineService.chatCompletion({ messages, onToken }).catch(error => error);
            await waitForMockCall(completion);
            const drained = jest.fn();
            const stop = llmEngineService.interruptActiveCompletion().then(drained);
            await waitForMockCall(stopCompletion);
            if (late === 'terminal') acknowledge();
            else finish();
            await jest.advanceTimersByTimeAsync(6_031);
            expect(drained).not.toHaveBeenCalled();
            expect(llmEngineService.hasActiveCompletion()).toBe(true);
            expect(llmEngineService.getPromptContextIdentity()).toBe(identity);
            completion.mock.calls[0][1]({ token: 'discard me' });
            if (late === 'terminal') finish();
            else acknowledge();
            await stop;
            await expect(result).resolves.toMatchObject({ interrupted: true });
            expect(onToken).not.toHaveBeenCalled();
            expect(stopCompletion).toHaveBeenCalledTimes(1);
            await expect(llmEngineService.chatCompletion({ messages })).resolves.toMatchObject({ text: 'next' });
            expect(llmEngineService.getPromptContextIdentity()).toBe(identity);
            expect(releaseAllLlama).not.toHaveBeenCalled();
        } finally {
            acknowledge?.(); finish?.();
            await jest.advanceTimersByTimeAsync(0);
            jest.useRealTimers();
        }
    });

    it.each(['terminal', 'stop_ack', 'shutdown', 'silence'] as const)('quarantines queued chat missing %s without releasing its raw owner', async missing => {
        jest.useFakeTimers();
        let finish!: () => void;
        let acknowledge!: () => void;
        let shutdown: (() => void) | undefined;
        const completion = jest.fn((_params, _callback) => new Promise(resolve => { finish = () => resolve({ text: 'late' }); }));
        const stopCompletion = jest.fn(() => missing === 'stop_ack'
            ? new Promise<void>(resolve => { acknowledge = resolve; }) : Promise.resolve());
        const context = { ...createMockContext(), completion, stopCompletion };
        (initLlama as jest.Mock).mockResolvedValue(context);
        try {
            await llmEngineService.load(mockModel.id);
            const disable = (context as typeof context & { parallel: { disable: jest.Mock } }).parallel.disable;
            if (missing === 'shutdown') {
                disable.mockClear().mockImplementationOnce(() => new Promise(resolve => { shutdown = () => resolve(true); }));
            }
            const onToken = jest.fn();
            (releaseAllLlama as jest.Mock).mockClear();
            const result = llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'hello' }], params: { n_predict: 32 }, onToken });
            const observed = result.catch(error => error);
            await waitForMockCall(completion);
            let stop: Promise<unknown> | undefined;
            if (missing !== 'silence') {
                stop = llmEngineService.interruptActiveCompletion();
                await waitForMockCall(stopCompletion);
                if (missing === 'shutdown' || missing === 'stop_ack') finish();
                if (missing === 'shutdown') await waitForMockCall(disable);
            }
            await jest.advanceTimersByTimeAsync(missing === 'silence' ? 120_001 : 10_001);
            await stop;
            await expect(observed).resolves.toMatchObject({ code: 'engine_recovery_required' });
            expect(llmEngineService.getState().diagnostics?.contextRecoveryStatus).toBe('failed');
            expect(releaseAllLlama).not.toHaveBeenCalled();
            completion.mock.calls[0][1]({ token: 'late token' });
            expect(onToken).not.toHaveBeenCalled();
            expect(() => llmEngineService.assertModelResourcesIdle(['model.gguf'])).toThrow();
            shutdown?.(); acknowledge?.(); finish();
            await waitForMockCall(releaseAllLlama as jest.Mock, 150);
        } finally {
            shutdown?.(); acknowledge?.(); finish?.();
            for (let i = 0; i < 150; i++) await Promise.resolve();
            jest.useRealTimers();
        }
    });

    it('keeps a queued CPU answer alive while tokens make progress beyond two minutes', async () => {
        jest.useFakeTimers();
        let finish!: () => void;
        const completion = jest.fn((_params, _callback) => new Promise(resolve => { finish = () => resolve({ text: 'done' }); }));
        (initLlama as jest.Mock).mockImplementation(async () => ({ ...createMockContext(), completion }));
        try {
            await llmEngineService.load(mockModel.id);
            const result = llmEngineService.chatCompletion({ messages: [{ role: 'user', content: 'hello' }] });
            (releaseAllLlama as jest.Mock).mockClear();
            await waitForMockCall(completion);
            await jest.advanceTimersByTimeAsync(100_000);
            completion.mock.calls[0][1]({ token: 'progress' });
            await jest.advanceTimersByTimeAsync(100_000);
            expect(llmEngineService.getState().status).toBe(EngineStatus.READY);
            expect(releaseAllLlama).not.toHaveBeenCalled();
            finish(); await expect(result).resolves.toMatchObject({ text: 'done' });
        } finally { finish?.(); jest.useRealTimers(); }
    });

    it('bounds unload when stopping active native completion does not settle', async () => {
        jest.useFakeTimers();
        let resolveCompletion: (() => void) | undefined;
        let resolveStopCompletion: (() => void) | undefined;
        const completion = jest.fn(() => new Promise((resolve) => {
            resolveCompletion = () => resolve({ text: 'Interrupted by unload' });
        }));
        const stopCompletion = jest.fn(() => new Promise<void>((resolve) => {
            resolveStopCompletion = () => resolve();
        }));

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            completion,
            stopCompletion,
        }));

        try {
            await llmEngineService.load(mockModel.id);
            const completionPromise = llmEngineService.chatCompletion({
                messages: [{ role: 'user', content: 'Hello' }],
                params: { n_predict: 16 },
            });
            const observedCompletion = completionPromise.catch((error) => error);

            await waitForMockCall(completion);

            const unloadPromise = llmEngineService.unload();
            const observedUnload = unloadPromise.catch((error) => error);
            for (let i = 0; i < 5 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }
            await waitForMockCall(stopCompletion);

            await jest.advanceTimersByTimeAsync(5000);
            for (let i = 0; i < 5 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }
            await jest.advanceTimersByTimeAsync(5000);

            await expect(observedUnload).resolves.toMatchObject({ code: 'engine_unloading' });
            await expect(observedCompletion).resolves.toMatchObject({ code: 'engine_unloading' });
            // The detach's bounded ownership watch must drive the engine into
            // the terminal restart-required state on its own, without waiting
            // for a subsequent load()/unload() call.
            expect(llmEngineService.getState()).toEqual(expect.objectContaining({
                status: 'error',
                lastError: expect.stringMatching(/restart the app/i),
                diagnostics: expect.objectContaining({
                    contextRecoveryStatus: 'failed',
                }),
            }));
            expect(() => llmEngineService.assertContextRecoveryNotRequired()).toThrow(
                expect.objectContaining({ code: 'engine_recovery_required' }),
            );
            expect(llmEngineService.hasActiveCompletion()).toBe(false);
            // Elapsed drain timeouts and runner resets are not proof that the raw
            // native completion/stopCompletion owners are gone, so the detached
            // context must stay unreleased while either raw promise is pending.
            expect(llmEngineService.hasActiveContextOperation()).toBe(true);
            expect(releaseAllLlama).not.toHaveBeenCalled();

            resolveStopCompletion?.();
            resolveStopCompletion = undefined;
            resolveCompletion?.();
            resolveCompletion = undefined;
            for (let i = 0; i < 50 && (releaseAllLlama as jest.Mock).mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(releaseAllLlama).toHaveBeenCalledTimes(1);
            expect(llmEngineService.hasActiveContextOperation()).toBe(false);
            // Once the late drain and targeted release succeed, the stale
            // terminal block is lifted and manual loading works again.
            for (let i = 0; i < 50 && llmEngineService.getState().status !== 'idle'; i += 1) {
                await Promise.resolve();
            }
            expect(llmEngineService.getState()).toEqual(expect.objectContaining({
                status: 'idle',
                lastError: undefined,
            }));
            expect(() => llmEngineService.assertContextRecoveryNotRequired()).not.toThrow();
            await expect(llmEngineService.load(mockModel.id)).resolves.toBeUndefined();
        } finally {
            resolveStopCompletion?.();
            resolveCompletion?.();
            for (let i = 0; i < 50; i += 1) {
                await Promise.resolve();
            }
            jest.useRealTimers();
        }
    });

    it('bounds unload when a queued completion is blocked behind an unsettled context operation', async () => {
        jest.useFakeTimers();
        const getFormattedChat = jest.fn(() => new Promise(() => undefined));
        const completion = jest.fn().mockResolvedValue({ text: 'Should not run during unload' });
        const stopCompletion = jest.fn().mockResolvedValue(undefined);

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            completion,
            getFormattedChat,
            stopCompletion,
        }));

        try {
            await llmEngineService.load(mockModel.id);
            const blockedCount = llmEngineService.countPromptTokens({
                messages: [{ role: 'user', content: 'Count first' }],
            });
            const observedBlockedCount = blockedCount.catch((error) => error);

            for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(getFormattedChat).toHaveBeenCalled();

            const completionPromise = llmEngineService.chatCompletion({
                messages: [{ role: 'user', content: 'Hello' }],
                params: { n_predict: 16 },
            });
            const observedCompletion = completionPromise.catch((error) => error);

            const unloadPromise = llmEngineService.unload();
            const observedUnload = unloadPromise.catch((error) => error);
            for (let i = 0; i < 5 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }

            await jest.advanceTimersByTimeAsync(5000);
            for (let i = 0; i < 5 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }
            await jest.advanceTimersByTimeAsync(5000);

            await expect(observedUnload).resolves.toMatchObject({ code: 'engine_unloading' });
            await expect(observedCompletion).resolves.toMatchObject({ code: 'engine_busy' });
            await expect(observedBlockedCount).resolves.toMatchObject({ code: 'engine_busy' });
            expect(completion).not.toHaveBeenCalled();
            expect(releaseAllLlama).not.toHaveBeenCalled();
            expect(llmEngineService.hasActiveContextOperation()).toBe(true);
            expect(llmEngineService.hasActiveCompletion()).toBe(false);
            expect(llmEngineService.getState()).toEqual(expect.objectContaining({
                diagnostics: expect.objectContaining({
                    lastLifecycleEvent: 'context_operation_unload_timeout',
                    lastLifecycleError: 'Timed out waiting for active context operations during unload',
                }),
            }));
        } finally {
            jest.useRealTimers();
        }
    });

    it('does not start native completion after stop is requested during template formatting', async () => {
        let resolveFormatted: (() => void) | undefined;
        const getFormattedChat = jest.fn(() => new Promise((resolve) => {
            resolveFormatted = () => resolve({ prompt: 'Formatted prompt', additional_stops: [] });
        }));
        const completion = jest.fn().mockResolvedValue({ text: 'Should not run after interrupt' });
        const stopCompletion = jest.fn().mockResolvedValue(undefined);

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            completion,
            getFormattedChat,
            stopCompletion,
        }));

        await llmEngineService.load(mockModel.id);
        const completionPromise = llmEngineService.chatCompletion({
            messages: [{ role: 'user', content: 'Hello' }],
            params: { n_predict: 16 },
        });
        const observedCompletion = completionPromise.catch((error) => error);

        for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
            await Promise.resolve();
        }
        expect(getFormattedChat).toHaveBeenCalled();

        const stopPromise = llmEngineService.stopCompletion();
        await Promise.resolve();
        expect(stopCompletion).not.toHaveBeenCalled();
        await expect(observedCompletion).resolves.toMatchObject({ code: 'engine_busy' });

        resolveFormatted?.();
        await expect(stopPromise).resolves.toBeUndefined();
        expect(stopCompletion).toHaveBeenCalled();

        expect(completion).not.toHaveBeenCalled();
    });

    it('waits for prompt token counting before releasing llama during unload', async () => {
        let resolveFormatted: (() => void) | undefined;
        const getFormattedChat = jest.fn(() => new Promise((resolve) => {
            resolveFormatted = () => resolve({ prompt: 'Formatted prompt' });
        }));
        const tokenize = jest.fn().mockResolvedValue({ tokens: [1, 2, 3] });

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
            tokenize,
        }));

        await llmEngineService.load(mockModel.id);
        const countPromise = llmEngineService.countPromptTokens({
            messages: [{ role: 'user', content: 'Hello' }],
        });

        for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
            await Promise.resolve();
        }
        expect(getFormattedChat).toHaveBeenCalled();

        const unloadPromise = llmEngineService.unload();
        await Promise.resolve();

        expect(releaseAllLlama).not.toHaveBeenCalled();

        resolveFormatted?.();
        await expect(countPromise).rejects.toMatchObject({ code: 'engine_unloading' });
        await unloadPromise;

        expect(tokenize).not.toHaveBeenCalled();
        expect(releaseAllLlama).toHaveBeenCalled();
    });

    it('bounds unload when an active context operation does not settle', async () => {
        jest.useFakeTimers();
        const getFormattedChat = jest.fn(() => new Promise(() => undefined));
        const tokenize = jest.fn().mockResolvedValue({ tokens: [1, 2, 3] });

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
            tokenize,
        }));

        try {
            await llmEngineService.load(mockModel.id);
            const countPromise = llmEngineService.countPromptTokens({
                messages: [{ role: 'user', content: 'Hello' }],
            });
            const observedCount = countPromise.catch((error) => error);

            for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(getFormattedChat).toHaveBeenCalled();

            const unloadPromise = llmEngineService.unload();
            const observedUnload = unloadPromise.catch((error) => error);
            for (let i = 0; i < 5 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }
            expect(releaseAllLlama).not.toHaveBeenCalled();

            expect(jest.getTimerCount()).toBeGreaterThan(0);
            await jest.advanceTimersByTimeAsync(5000);

            await expect(observedUnload).resolves.toMatchObject({ code: 'engine_unloading' });
            await expect(observedCount).resolves.toMatchObject({ code: 'engine_unloading' });
            expect(releaseAllLlama).not.toHaveBeenCalled();
            expect(tokenize).not.toHaveBeenCalled();
            expect(llmEngineService.hasActiveContextOperation()).toBe(true);
            expect(llmEngineService.getState()).toEqual(expect.objectContaining({
                status: 'error',
                activeModelId: mockModel.id,
                lastError: 'Timed out waiting for active context operations during unload',
                diagnostics: expect.objectContaining({
                    lastLifecycleEvent: 'context_operation_unload_timeout',
                    lastLifecycleError: 'Timed out waiting for active context operations during unload',
                }),
            }));

            // The original unload itself owns the bounded terminal watch. A
            // second load()/unload() call is not required to surface the
            // restart-required state for a permanently hung native owner.
            await jest.advanceTimersByTimeAsync(5000);
            expect(llmEngineService.getState()).toEqual(expect.objectContaining({
                status: 'error',
                lastError: expect.stringMatching(/restart the app/i),
                diagnostics: expect.objectContaining({
                    contextRecoveryStatus: 'failed',
                    lastLifecycleEvent: 'context_operation_unload_timeout',
                }),
            }));
            expect(() => llmEngineService.assertContextRecoveryNotRequired()).toThrow(
                expect.objectContaining({ code: 'engine_recovery_required' }),
            );
        } finally {
            jest.useRealTimers();
        }
    });

    it('rejects queued context operations so they cannot run against a reloaded context after unload timeout', async () => {
        jest.useFakeTimers();
        let resolveFirstFormat: (() => void) | undefined;
        const getFormattedChat = jest
            .fn()
            .mockImplementationOnce(() => new Promise((resolve) => {
                resolveFirstFormat = () => resolve({ prompt: 'First prompt' });
            }))
            .mockResolvedValue({ prompt: 'Fresh prompt' });
        const tokenize = jest.fn().mockResolvedValue({ tokens: [1, 2, 3] });

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
            tokenize,
        }));

        try {
            await llmEngineService.load(mockModel.id);
            const firstCount = llmEngineService.countPromptTokens({
                messages: [{ role: 'user', content: 'First' }],
            });
            const observedFirstCount = firstCount.catch((error) => error);

            for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(getFormattedChat).toHaveBeenCalledTimes(1);

            const queuedCount = llmEngineService.countPromptTokens({
                messages: [{ role: 'user', content: 'Queued' }],
            });
            const observedQueuedCount = queuedCount.catch((error) => error);
            await Promise.resolve();
            expect(getFormattedChat).toHaveBeenCalledTimes(1);

            const unloadPromise = llmEngineService.unload();
            const observedUnload = unloadPromise.catch((error) => error);
            for (let i = 0; i < 5 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }
            await jest.advanceTimersByTimeAsync(5000);
            await expect(observedUnload).resolves.toMatchObject({ code: 'engine_unloading' });

            await expect(observedFirstCount).resolves.toMatchObject({ code: 'engine_unloading' });
            await expect(observedQueuedCount).resolves.toMatchObject({ code: 'engine_busy' });
            expect(releaseAllLlama).not.toHaveBeenCalled();
            expect(llmEngineService.hasActiveContextOperation()).toBe(true);

            resolveFirstFormat?.();
            for (let i = 0; i < 20 && llmEngineService.hasActiveContextOperation(); i += 1) {
                await Promise.resolve();
            }

            expect(getFormattedChat).toHaveBeenCalledTimes(1);
            expect(tokenize).not.toHaveBeenCalled();
            expect(llmEngineService.hasActiveContextOperation()).toBe(false);
            for (let i = 0; i < 20 && llmEngineService.hasActiveCompletion(); i += 1) {
                await Promise.resolve();
            }
            expect(llmEngineService.hasActiveCompletion()).toBe(false);

            for (let i = 0; i < 20 && (releaseAllLlama as jest.Mock).mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(releaseAllLlama).toHaveBeenCalledTimes(1);
            await expect(llmEngineService.unload()).resolves.toBeUndefined();
            expect(releaseAllLlama).toHaveBeenCalledTimes(1);
            await llmEngineService.load(mockModel.id);

            await expect(llmEngineService.countPromptTokens({
                messages: [{ role: 'user', content: 'Fresh' }],
            })).resolves.toBe(3);

            expect(getFormattedChat).toHaveBeenCalledTimes(2);
            expect(tokenize).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    it('does not reload the same model over a stale context after unload timeout', async () => {
        jest.useFakeTimers();
        let resolveFirstFormat: (() => void) | undefined;
        const getFormattedChat = jest
            .fn()
            .mockImplementationOnce(() => new Promise((resolve) => {
                resolveFirstFormat = () => resolve({ prompt: 'First prompt' });
            }))
            .mockResolvedValue({ prompt: 'Fresh prompt' });
        const tokenize = jest.fn().mockResolvedValue({ tokens: [1, 2, 3] });

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
            tokenize,
        }));

        let observedCount: Promise<unknown> | undefined;
        let observedUnload: Promise<unknown> | undefined;
        let observedReload: Promise<unknown> | undefined;
        try {
            await llmEngineService.load(mockModel.id);
            const countPromise = llmEngineService.countPromptTokens({
                messages: [{ role: 'user', content: 'First' }],
            });
            observedCount = countPromise.catch((error) => error);

            for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(getFormattedChat).toHaveBeenCalledTimes(1);

            const unloadPromise = llmEngineService.unload();
            observedUnload = unloadPromise.catch((error) => error);
            for (let i = 0; i < 5 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }
            await jest.advanceTimersByTimeAsync(5000);
            await expect(observedUnload).resolves.toMatchObject({ code: 'engine_unloading' });
            await expect(observedCount).resolves.toMatchObject({ code: 'engine_unloading' });
            expect(initLlama).toHaveBeenCalledTimes(1);
            expect(releaseAllLlama).not.toHaveBeenCalled();
            expect(llmEngineService.hasActiveContextOperation()).toBe(true);

            const reloadWhileRawContextOperationIsActive = llmEngineService.load(mockModel.id);
            observedReload = reloadWhileRawContextOperationIsActive.catch((error) => error);
            for (let i = 0; i < 10 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }
            await jest.advanceTimersByTimeAsync(5000);

            await expect(observedReload).resolves.toMatchObject({
                code: 'engine_recovery_required',
                message: expect.stringMatching(/restart the app/i),
            });
            expect(initLlama).toHaveBeenCalledTimes(1);
            expect(releaseAllLlama).not.toHaveBeenCalled();

            resolveFirstFormat?.();
            resolveFirstFormat = undefined;
            for (let i = 0; i < 50 && llmEngineService.hasActiveContextOperation(); i += 1) {
                await Promise.resolve();
            }
            for (let i = 0; i < 50 && (releaseAllLlama as jest.Mock).mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }

            expect(llmEngineService.hasActiveContextOperation()).toBe(false);
            expect(releaseAllLlama).toHaveBeenCalledTimes(1);
            await expect(llmEngineService.load(mockModel.id)).rejects.toMatchObject({
                code: 'engine_recovery_required',
                message: expect.stringMatching(/restart the app/i),
            });
            expect(initLlama).toHaveBeenCalledTimes(1);
            expect(tokenize).not.toHaveBeenCalled();
        } finally {
            resolveFirstFormat?.();
            await jest.advanceTimersByTimeAsync(5000);
            await observedCount?.catch(() => undefined);
            await observedUnload?.catch(() => undefined);
            await observedReload?.catch(() => undefined);
            jest.useRealTimers();
        }
    });

    it('cancels and drains active prompt token context operations during prompt-preparation stop', async () => {
        jest.useFakeTimers();
        let resolveFormatted: (() => void) | undefined;
        const getFormattedChat = jest.fn(() => new Promise((resolve) => {
            resolveFormatted = () => resolve({ prompt: 'Prompt after stop' });
        }));
        const tokenize = jest.fn().mockResolvedValue({ tokens: [1, 2, 3] });

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
            tokenize,
        }));

        try {
            await llmEngineService.load(mockModel.id);
            const countPromise = llmEngineService.countPromptTokens({
                messages: [{ role: 'user', content: 'Stop this prompt prep' }],
            });
            const observedCount = countPromise.catch((error) => error);

            for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(true);

            const drainPromise = llmEngineService.cancelActiveContextOperations({ timeoutMs: 1 });
            await expect(observedCount).resolves.toMatchObject({ code: 'engine_busy' });
            expect(tokenize).not.toHaveBeenCalled();

            resolveFormatted?.();
            await jest.advanceTimersByTimeAsync(1);
            await expect(drainPromise).resolves.toMatch(/^(drained|timed_out)$/u);
            for (let i = 0; i < 20 && llmEngineService.hasActiveContextOperation(); i += 1) {
                await Promise.resolve();
            }
            expect(llmEngineService.hasActiveContextOperation()).toBe(false);
            expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(false);
            expect(tokenize).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it('keeps timed-out prompt token cleanup active until the native operation settles', async () => {
        jest.useFakeTimers();
        let resolveFormatted: (() => void) | undefined;
        const getFormattedChat = jest.fn(() => new Promise((resolve) => {
            resolveFormatted = () => resolve({ prompt: 'Late prompt', additional_stops: [] });
        }));
        const tokenize = jest.fn().mockResolvedValue({ tokens: [1, 2, 3] });
        const stopCompletion = jest.fn().mockResolvedValue(undefined);

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
            stopCompletion,
            tokenize,
        }));

        try {
            await llmEngineService.load(mockModel.id);
            const countPromise = llmEngineService.countPromptTokens({
                messages: [{ role: 'user', content: 'Stop token prep' }],
            });
            const observedCount = countPromise.catch((error) => error);

            for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(getFormattedChat).toHaveBeenCalled();
            expect(llmEngineService.hasActiveCompletion()).toBe(false);
            expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(true);

            const stopPromise = llmEngineService.stopCompletion();

            await expect(observedCount).resolves.toMatchObject({ code: 'engine_busy' });
            expect(stopCompletion).not.toHaveBeenCalled();
            await jest.advanceTimersByTimeAsync(5000);
            await expect(stopPromise).resolves.toBeUndefined();

            expect(llmEngineService.hasActiveCompletion()).toBe(false);
            expect(llmEngineService.hasActiveContextOperation()).toBe(true);
            expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(true);
            expect(releaseAllLlama).not.toHaveBeenCalled();
            expect(tokenize).not.toHaveBeenCalled();

            resolveFormatted?.();
            resolveFormatted = undefined;
            for (let i = 0; i < 50 && (
                llmEngineService.hasActiveContextOperation()
                || llmEngineService.hasActiveChatBlockingContextOperation()
            ); i += 1) {
                await Promise.resolve();
            }

            expect(llmEngineService.hasActiveContextOperation()).toBe(false);
            expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(false);
            for (let i = 0; i < 50 && (releaseAllLlama as jest.Mock).mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(releaseAllLlama).toHaveBeenCalledTimes(1);
            expect(tokenize).not.toHaveBeenCalled();
        } finally {
            resolveFormatted?.();
            for (let i = 0; i < 50; i += 1) {
                await Promise.resolve();
            }
            jest.useRealTimers();
        }
    });

    it('rejects new background work while completion owns the context without detaching it', async () => {
        let resolvePromptPreparation: (() => void) | undefined;
        const getFormattedChat = jest.fn(() => new Promise((resolve) => {
            resolvePromptPreparation = () => resolve({ prompt: 'Prompt after stop', additional_stops: [] });
        }));
        const completion = jest.fn().mockResolvedValue({ text: 'Should not run after stop' });
        const stopCompletion = jest.fn().mockResolvedValue(undefined);

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            completion,
            getFormattedChat,
            stopCompletion,
        }));

        await llmEngineService.load(mockModel.id);
        const loadedContext = (llmEngineService as any).context;

        const completionPromise = llmEngineService.chatCompletion({
            messages: [{ role: 'user', content: 'Stop while prompt prep is active' }],
            params: { n_predict: 16 },
        });
        const observedCompletion = completionPromise.catch((error) => error);

        for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
            await Promise.resolve();
        }
        expect(getFormattedChat).toHaveBeenCalled();
        expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(true);

        void (llmEngineService as any).trackContextOperation(
            () => {
                return new Promise(() => undefined);
            },
            { chatBlocking: false },
        ).catch(() => undefined);
        expect(llmEngineService.hasActiveContextOperation()).toBe(true);

        const stopPromise = llmEngineService.stopCompletion();
        await expect(observedCompletion).resolves.toMatchObject({ code: 'engine_busy' });
        expect(completion).not.toHaveBeenCalled();

        resolvePromptPreparation?.();
        await expect(stopPromise).resolves.toBeUndefined();

        expect(stopCompletion).toHaveBeenCalled();
        expect(completion).not.toHaveBeenCalled();
        expect((llmEngineService as any).context).toBe(loadedContext);
        expect(llmEngineService.getState()).toEqual(expect.objectContaining({
            status: 'ready',
            activeModelId: mockModel.id,
        }));
        expect(llmEngineService.hasActiveChatBlockingContextOperation()).toBe(false);
        expect(llmEngineService.hasActiveContextOperation()).toBe(false);
        expect(releaseAllLlama).not.toHaveBeenCalled();
    });

    it('bounds completion startup when a cancelled background context operation does not drain', async () => {
        jest.useFakeTimers();
        const completion = jest.fn().mockResolvedValue({ text: 'Should not run' });
        let markBackgroundStarted: () => void = () => undefined;
        const backgroundStarted = new Promise<void>((resolve) => {
            markBackgroundStarted = resolve;
        });
        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            completion,
        }));

        try {
            await llmEngineService.load(mockModel.id);
            void (llmEngineService as any).trackContextOperation(
                () => {
                    markBackgroundStarted();
                    return new Promise(() => undefined);
                },
                { chatBlocking: false },
            ).catch(() => undefined);
            await backgroundStarted;

            const completionPromise = llmEngineService.chatCompletion({
                messages: [{ role: 'user', content: 'Hello' }],
                params: { n_predict: 16 },
            });
            const observedCompletion = completionPromise.catch((error) => error);
            for (let i = 0; i < 5 && !llmEngineService.hasActiveCompletion(); i += 1) {
                await Promise.resolve();
            }

            expect(llmEngineService.hasActiveCompletion()).toBe(true);
            expect(completion).not.toHaveBeenCalled();
            for (let i = 0; i < 5 && jest.getTimerCount() === 0; i += 1) {
                await Promise.resolve();
            }
            await jest.advanceTimersByTimeAsync(5000);

            await expect(observedCompletion).resolves.toMatchObject({ code: 'engine_busy' });
            expect(llmEngineService.hasActiveCompletion()).toBe(false);
            expect(llmEngineService.hasActiveContextOperation()).toBe(true);
            expect(completion).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it('preempts and drains a background prompt token count before native completion starts', async () => {
        let resolveBackgroundFormat: (() => void) | undefined;
        const getFormattedChat = jest
            .fn()
            .mockImplementationOnce(() => new Promise((resolve) => {
                resolveBackgroundFormat = () => resolve({ prompt: 'Background prompt' });
            }))
            .mockResolvedValue({ prompt: 'Completion prompt', additional_stops: [] });
        const tokenize = jest.fn().mockResolvedValue({ tokens: [1, 2, 3] });
        const completion = jest.fn().mockResolvedValue({ text: 'done' });

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
            tokenize,
            completion,
        }));

        await llmEngineService.load(mockModel.id);
        const backgroundCount = llmEngineService.countPromptTokens({
            messages: [{ role: 'user', content: 'Background' }],
            chatBlocking: false,
        });
        const observedBackgroundCount = backgroundCount.catch((error) => error);

        for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
            await Promise.resolve();
        }
        expect(getFormattedChat).toHaveBeenCalledTimes(1);

        const completionPromise = llmEngineService.chatCompletion({
            messages: [{ role: 'user', content: 'Hello' }],
            params: { n_predict: 16 },
        });
        const observedCompletion = completionPromise.catch((error) => error);
        await expect(observedBackgroundCount).resolves.toMatchObject({ code: 'engine_busy' });
        expect(completion).not.toHaveBeenCalled();

        resolveBackgroundFormat?.();

        await expect(completionPromise).resolves.toEqual({ text: 'done' });
        expect(tokenize).not.toHaveBeenCalled();
        expect(completion).toHaveBeenCalled();
    });

  it('serializes prompt token counting operations on the native context', async () => {
        let resolveFirstFormat: (() => void) | undefined;
        const getFormattedChat = jest
            .fn()
            .mockImplementationOnce(() => new Promise((resolve) => {
                resolveFirstFormat = () => resolve({ prompt: 'First prompt' });
            }))
            .mockResolvedValue({ prompt: 'Second prompt' });
        const tokenize = jest.fn().mockResolvedValue({ tokens: [1, 2, 3] });

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
            tokenize,
        }));

        await llmEngineService.load(mockModel.id);
        const firstCount = llmEngineService.countPromptTokens({
            messages: [{ role: 'user', content: 'First' }],
        });
        for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
            await Promise.resolve();
        }
        expect(getFormattedChat).toHaveBeenCalledTimes(1);

        const secondCount = llmEngineService.countPromptTokens({
            messages: [{ role: 'user', content: 'Second' }],
        });
        await Promise.resolve();
        expect(getFormattedChat).toHaveBeenCalledTimes(1);

        resolveFirstFormat?.();
        await expect(firstCount).resolves.toBe(3);
        await expect(secondCount).resolves.toBe(3);

        expect(getFormattedChat).toHaveBeenCalledTimes(2);
        expect(tokenize).toHaveBeenCalledTimes(2);
    });

    it('waits for the tracked thinking capability probe before releasing llama during unload', async () => {
        const previousEnv = process.env.NODE_ENV;
        (process.env as any).NODE_ENV = 'development';

        let resolveProbeFormat: (() => void) | undefined;
        const getFormattedChat = jest.fn(() => new Promise((resolve) => {
            resolveProbeFormat = () => resolve({
                prompt: 'Formatted prompt <think>reasoning</think>',
                thinking_start_tag: '<think>',
                thinking_end_tag: '</think>',
            });
        }));

        (initLlama as jest.Mock).mockImplementation(async (options?: { n_gpu_layers?: number }) => ({
            ...createMockContext(options),
            getFormattedChat,
        }));

        try {
            await llmEngineService.load(mockModel.id);
            for (let i = 0; i < 5 && getFormattedChat.mock.calls.length === 0; i += 1) {
                await Promise.resolve();
            }
            expect(getFormattedChat).toHaveBeenCalled();
            (registry.updateModel as jest.Mock).mockClear();

            const unloadPromise = llmEngineService.unload();
            await Promise.resolve();

            expect(releaseAllLlama).not.toHaveBeenCalled();

            resolveProbeFormat?.();
            await unloadPromise;

            expect(releaseAllLlama).toHaveBeenCalled();

            expect(registry.updateModel).not.toHaveBeenCalledWith(expect.objectContaining({
                thinkingCapability: expect.anything(),
            }));
        } finally {
            (process.env as any).NODE_ENV = previousEnv;
        }
    });
});
