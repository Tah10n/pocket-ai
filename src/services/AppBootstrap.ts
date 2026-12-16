import { sanitizeAdvancedGenerationParameters } from '../utils/generationControls';
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

import i18n from '../i18n';
import { presetManager } from './PresetManager';
import {
  AppSettings,
  ChatHistoryEntry,
  clearLegacyChatHistory,
  getChatHistoryEntries,
  getSettings,
  repairChatHistoryIndex,
  updateSettings,
} from './SettingsStore';
import { getModelsDir, setupFileSystem } from './FileSystemSetup';
import { registry } from './LocalStorageRegistry';
import { getQueuedDownloadFileNames, useDownloadStore } from '../store/downloadStore';
import { llmEngineService } from './LLMEngineService';
import { useChatStore } from '../store/chatStore';
import { useModelsStore } from '../store/modelsStore';
import { performanceMonitor } from './PerformanceMonitor';
import { huggingFaceTokenService } from './HuggingFaceTokenService';
import {
  getPrivateStorageHealthSnapshot,
  initializePrivateStorageEncryption,
  type PrivateStorageHealthSnapshot,
} from './storage';
import { toAppError } from './AppError';
import { stopPrivateRuntimeWorkForStorageBlocked } from './PrivateStorageRecovery';
import { ttsService } from './TtsService';
import { referenceVoiceStore } from './ReferenceVoiceStore';
import { cleanupColdPreparedAudio } from './AudioPreparationService';
import { audioRecordingService } from './AudioRecordingService';
import { EngineStatus } from '../types/models';
import { isHighConfidenceLikelyOomMemoryFit } from '../utils/modelMemoryFitState';
import { safeJoinModelPath } from '../utils/safeFilePath';
import { canRecalculateMemoryFitWithoutOptionalMtpDraft } from '../utils/modelSpeculativeDecoding';
import { notificationService } from './NotificationService';
import { documentSessionContextCache } from './DocumentSessionContextCache';
import { collectCommittedRetrievalDocumentScopes } from './DocumentRetrievalOwnership';
import {
  ChatMessage,
  ChatThread,
  DEFAULT_PRESET_SNAPSHOT,
  DEFAULT_SYSTEM_PROMPT,
  deriveThreadTitle,
} from '../types/chat';
import {
  ANDROID_QA_DOCUMENT_MODEL_ID,
  provisionAndroidQaDocumentModel,
} from './AndroidQaDocumentModelBootstrap';

function isRuntimeTestEnvironment(): boolean {
  return process.env.NODE_ENV === 'test'
    || typeof process.env.JEST_WORKER_ID === 'string'
    || process.env.EXPO_OS === 'web';
}

function resolveMigratedPresetSnapshot(presetId: string | null) {
  if (!presetId) {
    return { ...DEFAULT_PRESET_SNAPSHOT };
  }

  const preset = presetManager.getPreset(presetId);
  if (!preset) {
    return {
      id: presetId,
      name: 'Missing Preset',
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
    };
  }

  return {
    id: preset.id,
    name: preset.name,
    systemPrompt: preset.systemPrompt,
  };
}

function buildMigratedMessages(entry: ChatHistoryEntry): ChatMessage[] {
  return entry.messages
    .filter((message) => message.content.trim().length > 0)
    .map((message, index) => ({
      id: `${entry.id}-legacy-${index}`,
      role: message.role,
      content: message.content,
      createdAt: entry.createdAt + index,
      state: 'complete' as const,
    }));
}

function buildThreadFromLegacyHistory(entry: ChatHistoryEntry, settings: AppSettings): ChatThread {
  const messages = buildMigratedMessages(entry);

  return {
    id: entry.id,
    title: deriveThreadTitle(messages),
    modelId: entry.modelId,
    presetId: entry.presetId,
    presetSnapshot: resolveMigratedPresetSnapshot(entry.presetId),
    paramsSnapshot: {
      ...sanitizeAdvancedGenerationParameters(settings),
      temperature: settings.temperature,
      topP: settings.topP,
      topK: settings.topK ?? 40,
      minP: settings.minP ?? 0.05,
      repetitionPenalty: settings.repetitionPenalty ?? 1,
      maxTokens: settings.maxTokens,
      reasoningEffort: settings.reasoningEffort ?? 'auto',
      seed: settings.seed ?? null,
    },
    messages,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    lastGeneratedAt: entry.updatedAt,
    status: 'idle',
  };
}

function migrateLegacyChatHistory(settings: AppSettings) {
  const legacyEntries = getChatHistoryEntries();
  if (legacyEntries.length === 0) {
    return 0;
  }

  const importedCount = useChatStore.getState().mergeImportedThreads(
    legacyEntries.map((entry) => buildThreadFromLegacyHistory(entry, settings)),
  );

  clearLegacyChatHistory();

  return importedCount;
}

type BootstrapOutcome = 'success' | 'active_model_missing' | 'active_model_blocked' | 'storage_blocked' | 'error';
type BootstrapCriticalResult =
  | { outcome: Exclude<BootstrapOutcome, 'storage_blocked'> }
  | { outcome: 'storage_blocked'; storageHealth: PrivateStorageHealthSnapshot };
export type BootstrapBackgroundResult =
  | { outcome: 'success' }
  | { outcome: 'storage_blocked'; storageHealth: PrivateStorageHealthSnapshot };

function sanitizePrivateStorageHealthSnapshot(
  storageHealth: PrivateStorageHealthSnapshot,
): PrivateStorageHealthSnapshot {
  return {
    status: storageHealth.status,
    ...(storageHealth.reason ? { reason: storageHealth.reason } : {}),
    retryable: storageHealth.retryable === true,
    requiresExplicitReset: storageHealth.requiresExplicitReset === true,
    ...(storageHealth.messageKey ? { messageKey: storageHealth.messageKey } : {}),
    lastUpdatedAt: Number.isFinite(storageHealth.lastUpdatedAt) ? storageHealth.lastUpdatedAt : Date.now(),
  };
}

function buildStorageBlockedCriticalResult(
  storageHealth: PrivateStorageHealthSnapshot,
): BootstrapCriticalResult {
  return {
    outcome: 'storage_blocked',
    storageHealth: sanitizePrivateStorageHealthSnapshot(storageHealth),
  };
}

function buildStorageBlockedBackgroundResult(
  storageHealth: PrivateStorageHealthSnapshot,
): BootstrapBackgroundResult {
  return {
    outcome: 'storage_blocked',
    storageHealth: sanitizePrivateStorageHealthSnapshot(storageHealth),
  };
}

async function stopPrivateRuntimeWorkForStorageBlockedSafely(): Promise<void> {
  try {
    await stopPrivateRuntimeWorkForStorageBlocked();
  } catch (error) {
    if (!isRuntimeTestEnvironment()) {
      console.warn('[bootstrapApp] Failed to stop runtime work after private storage blocked', error);
    }
  }
}

function getBlockedPrivateStorageHealthSnapshot(): PrivateStorageHealthSnapshot | null {
  const storageHealth = getPrivateStorageHealthSnapshot();
  return storageHealth.status === 'blocked' ? storageHealth : null;
}

async function hydratePersistedStores(): Promise<PrivateStorageHealthSnapshot | null> {
  const span = performanceMonitor.startSpan('bootstrap.hydratePersistedStores');
  let outcome: 'success' | 'storage_blocked' | 'error' = 'success';
  const errors: { scope: string; error: unknown }[] = [];

  const hydrate = async (scope: string, rehydrate: () => unknown) => {
    const hydrateSpan = performanceMonitor.startSpan(`bootstrap.hydrate.${scope}`);
    try {
      await Promise.resolve(rehydrate());
      const blockedStorageHealth = getBlockedPrivateStorageHealthSnapshot();
      if (blockedStorageHealth) {
        outcome = 'storage_blocked';
        hydrateSpan.end({ outcome: 'storage_blocked' });
        return blockedStorageHealth;
      }

      hydrateSpan.end({ outcome: 'success' });
      return null;
    } catch (error) {
      errors.push({ scope, error });
      const blockedStorageHealth = getBlockedPrivateStorageHealthSnapshot();
      if (blockedStorageHealth) {
        outcome = 'storage_blocked';
        hydrateSpan.end({ outcome: 'storage_blocked' });
        return blockedStorageHealth;
      }

      hydrateSpan.end({ outcome: 'error' });
      if (!isRuntimeTestEnvironment()) {
        console.warn(`[bootstrapApp] Failed to hydrate persisted store: ${scope}`, error);
      }
      return null;
    }
  };

  try {
    const chatStorageHealth = await hydrate('chatStore', () => useChatStore.persist.rehydrate());
    if (chatStorageHealth) {
      return chatStorageHealth;
    }

    const downloadStorageHealth = await hydrate('downloadStore', () => useDownloadStore.persist.rehydrate());
    if (downloadStorageHealth) {
      return downloadStorageHealth;
    }

    const modelsStorageHealth = await hydrate('modelsStore', () => useModelsStore.persist.rehydrate());
    if (modelsStorageHealth) {
      return modelsStorageHealth;
    }

    return null;
  } catch (error) {
    outcome = 'error';
    throw error;
  } finally {
    span.end({ outcome, errors: errors.length });
  }
}

async function hydrateHuggingFaceTokenState(): Promise<void> {
  const span = performanceMonitor.startSpan('bootstrap.hydrate.huggingFaceToken');
  let outcome: 'success' | 'error' = 'success';

  try {
    await huggingFaceTokenService.refreshState();
  } catch (error) {
    outcome = 'error';
    if (!isRuntimeTestEnvironment()) {
      console.warn('[bootstrapApp] Failed to hydrate Hugging Face token state', error);
    }
  } finally {
    span.end({ outcome });
  }
}

function scheduleAfterFirstFrame(task: () => void): void {
  if (process.env.NODE_ENV === 'test') {
    setTimeout(task, 0);
    return;
  }

  const requestIdleCallback = (
    globalThis as unknown as {
      requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => void;
    }
  ).requestIdleCallback;

  const nativeIdleDelayMs = 750;
  let didRun = false;
  let fallbackTimeout: ReturnType<typeof setTimeout> | null = null;

  const runOnce = () => {
    if (didRun) {
      return;
    }

    didRun = true;
    if (fallbackTimeout) {
      clearTimeout(fallbackTimeout);
      fallbackTimeout = null;
    }

    task();
  };

  const scheduleWhenIdle = () => {
    try {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(runOnce, { timeout: 2000 });
        return;
      }
    } catch {
      // ignore
    }

    const delayMs = Platform.OS === 'web' ? 0 : nativeIdleDelayMs;
    setTimeout(runOnce, delayMs);
  };

  const scheduleAfterPaint = () => {
    try {
      if (typeof globalThis.requestAnimationFrame === 'function') {
        globalThis.requestAnimationFrame(() => {
          globalThis.requestAnimationFrame(() => {
            setTimeout(scheduleWhenIdle, 0);
          });
        });
        return;
      }
    } catch {
      // ignore
    }

    scheduleWhenIdle();
  };

  fallbackTimeout = setTimeout(runOnce, 3000);
  scheduleAfterPaint();
}

const MODEL_CATALOG_CACHE_HYDRATION_MAX_ATTEMPTS = 3;
const MODEL_CATALOG_CACHE_HYDRATION_RETRY_DELAY_MS = 1000;
const MODEL_CATALOG_CACHE_MODEL_INIT_WAIT_TIMEOUT_MS = 15_000;

function waitForActiveModelInitialization(): Promise<void> {
  if (llmEngineService.getState().status !== EngineStatus.INITIALIZING) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve();
    };
    const timeout = setTimeout(finish, MODEL_CATALOG_CACHE_MODEL_INIT_WAIT_TIMEOUT_MS);
    unsubscribe = llmEngineService.subscribe((state) => {
      if (state.status !== EngineStatus.INITIALIZING) {
        finish();
      }
    });
    if (settled) {
      unsubscribe();
    }
  });
}

async function hydrateModelCatalogCacheWithRetry(attempt: number = 1): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const module = require('./ModelCatalogService') as typeof import('./ModelCatalogService');
    await module.modelCatalogService.hydratePersistentCacheIncrementally();
  } catch (error) {
    const hasRetryRemaining = attempt < MODEL_CATALOG_CACHE_HYDRATION_MAX_ATTEMPTS;
    if (!isRuntimeTestEnvironment()) {
      console.warn(
        hasRetryRemaining
          ? '[bootstrapApp] Failed to hydrate model catalog cache; retry scheduled'
          : '[bootstrapApp] Failed to hydrate model catalog cache after bounded retries',
        {
          attempt,
          maxAttempts: MODEL_CATALOG_CACHE_HYDRATION_MAX_ATTEMPTS,
          retryDelayMs: hasRetryRemaining
            ? MODEL_CATALOG_CACHE_HYDRATION_RETRY_DELAY_MS * attempt
            : undefined,
        },
        error,
      );
    }

    if (hasRetryRemaining) {
      setTimeout(
        () => {
          void hydrateModelCatalogCacheWithRetry(attempt + 1);
        },
        MODEL_CATALOG_CACHE_HYDRATION_RETRY_DELAY_MS * attempt,
      );
    }
  }
}

export function scheduleModelCatalogCacheHydrationAfterFirstFrame(): void {
  scheduleAfterFirstFrame(() => {
    // Cache-tier hydration can parse a bounded JSON payload. Load it only
    // after the app shell has committed its first frame and active-model restore
    // has released its CPU/memory pressure. A short bounded retry window
    // recovers transient private-storage readiness failures without competing
    // with model initialization or moving parsing onto the critical path.
    if (llmEngineService.getState().status === EngineStatus.INITIALIZING) {
      void waitForActiveModelInitialization().then(() => hydrateModelCatalogCacheWithRetry());
      return;
    }

    void hydrateModelCatalogCacheWithRetry();
  });
}

type BootRestoreSkipReason =
  | 'settings_changed'
  | 'auxiliary_restore_failed'
  | 'engine_ready_other'
  | 'engine_initializing_other'
  | 'engine_already_target'
  | 'engine_unknown';

function resolveBootRestoreTarget(requestedModelId: string): { modelId: string | null; reason?: BootRestoreSkipReason } {
  const settingsModelId = getSettings().activeModelId;
  if (settingsModelId !== requestedModelId) {
    return { modelId: null, reason: 'settings_changed' };
  }

  try {
    const engineState = llmEngineService.getState();
    if (engineState.auxiliaryRestoreError) {
      return { modelId: null, reason: 'auxiliary_restore_failed' };
    }
    if (
      (engineState.status === EngineStatus.READY || engineState.status === EngineStatus.INITIALIZING)
      && engineState.activeModelId
      && engineState.activeModelId !== requestedModelId
    ) {
      return {
        modelId: null,
        reason: engineState.status === EngineStatus.READY ? 'engine_ready_other' : 'engine_initializing_other',
      };
    }

    if (
      (engineState.status === EngineStatus.READY || engineState.status === EngineStatus.INITIALIZING)
      && engineState.activeModelId === requestedModelId
    ) {
      return { modelId: null, reason: 'engine_already_target' };
    }
  } catch {
    return { modelId: null, reason: 'engine_unknown' };
  }

  return { modelId: requestedModelId };
}

function scheduleActiveModelRestore(
  activeModelId: string,
  options: { allowUnsafeMemoryLoad?: boolean } = {},
): void {
  scheduleAfterFirstFrame(() => {
    const restoreSpan = performanceMonitor.startSpan('bootstrap.restoreActiveModel', {
      modelId: activeModelId,
    });

    const restore = async () => {
      try {
        if (llmEngineService.getState().auxiliaryOperation) {
          // Startup restoration waits for the actual resource owner to finish,
          // then rechecks the user's selection below. The timer only abandons
          // this optional restore; it never releases a native context.
          const released = await new Promise<boolean>((resolve) => {
            let unsubscribe = () => {};
            const timer = setTimeout(() => { unsubscribe(); resolve(false); }, 120_000);
            unsubscribe = llmEngineService.subscribe((state) => {
              if (!state.auxiliaryOperation) { clearTimeout(timer); unsubscribe(); resolve(true); }
            });
            if (!llmEngineService.getState().auxiliaryOperation) {
              clearTimeout(timer); unsubscribe(); resolve(true);
            }
          });
          if (!released) {
            restoreSpan.end({ outcome: 'skipped', reason: 'auxiliary_owner_busy' });
            return;
          }
        }
        const decision = resolveBootRestoreTarget(activeModelId);
        if (!decision.modelId) {
          restoreSpan.end({ outcome: 'skipped', reason: `skipped_stale_restore:${decision.reason ?? 'unknown'}` });
          return;
        }

        await llmEngineService.load(decision.modelId, {
          preferLastWorkingProfile: true,
          ...(options.allowUnsafeMemoryLoad ? { allowUnsafeMemoryLoad: true } : {}),
        });
        restoreSpan.end({ outcome: 'success' });
      } catch (error) {
        const appError = toAppError(error);
        if (appError.code === 'model_memory_warning' || appError.code === 'model_load_blocked') {
          // Do not auto-override memory policy during bootstrap. Preserve the user's selection
          // and let the UI prompt if they explicitly want to load anyway.
          restoreSpan.end({ outcome: 'skipped', reason: appError.code });
          return;
        }

        console.warn('[bootstrapApp] Failed to restore active model', error);
        restoreSpan.end({ outcome: 'error', reason: appError.code });
      }
    };

    void restore();
  });
}

export async function bootstrapAppCritical(): Promise<BootstrapCriticalResult> {
  const bootstrapSpan = performanceMonitor.startSpan('bootstrap.critical');
  let outcome: BootstrapOutcome = 'success';

  try {
    // A cold process never reconstructs a previous audio player or clip. A failed cleanup
    // keeps speech unavailable, while the existing text chat can still initialize.
    try { await ttsService.cleanupCold(); } catch { /* Sanitized failure remains in TTS state. */ }
    try { await referenceVoiceStore.cleanupCold(); } catch { /* A later reference action fails closed on leftover files. */ }
    try { await cleanupColdPreparedAudio(); } catch { /* Audio preparation retains a fail-closed cleanup error. */ }
    try { await audioRecordingService.cleanupCold(); } catch { /* Failed source cleanup blocks new recordings only. */ }
    const encryptionSpan = performanceMonitor.startSpan('bootstrap.initializePrivateStorageEncryption');
    try {
      const currentStorageHealth = getPrivateStorageHealthSnapshot();
      if (currentStorageHealth.status === 'blocked') {
        outcome = 'storage_blocked';
        encryptionSpan.end({ outcome });
        return buildStorageBlockedCriticalResult(currentStorageHealth);
      }

      const initializedStorageHealth = await initializePrivateStorageEncryption();
      if (initializedStorageHealth.status === 'blocked') {
        outcome = 'storage_blocked';
        encryptionSpan.end({ outcome });
        return buildStorageBlockedCriticalResult(initializedStorageHealth);
      }

      encryptionSpan.end({ outcome: 'success' });
    } catch (error) {
      const currentStorageHealth = getPrivateStorageHealthSnapshot();
      if (currentStorageHealth.status === 'blocked') {
        outcome = 'storage_blocked';
        encryptionSpan.end({ outcome });
        return buildStorageBlockedCriticalResult(currentStorageHealth);
      }

      encryptionSpan.end({ outcome: 'error' });
      throw error;
    }

    const hydrationBlockedStorageHealth = await hydratePersistedStores();
    if (hydrationBlockedStorageHealth) {
      outcome = 'storage_blocked';
      return buildStorageBlockedCriticalResult(hydrationBlockedStorageHealth);
    }

    const provisionedAndroidQaDocumentModel = await provisionAndroidQaDocumentModel();

    const settings = getSettings();

    try {
      if (i18n.language !== settings.language) {
        await i18n.changeLanguage(settings.language);
      }
    } catch (e) {
      console.warn('[bootstrapApp] Failed to set language', e);
    }

    if (settings.activeModelId) {
      const activeModelId = settings.activeModelId;
      const activeModel = registry.getModel(activeModelId);
      if (!activeModel?.localPath) {
        updateSettings({ activeModelId: null });
        outcome = 'active_model_missing';
        return { outcome };
      }

      try {
        await setupFileSystem();
      } catch (e) {
        console.warn('[bootstrapApp] Failed to setup filesystem for active model validation', e);
      }

      const modelsDir = getModelsDir();
      const activeModelUri = modelsDir ? safeJoinModelPath(modelsDir, activeModel.localPath) : null;
      if (!activeModelUri) {
        updateSettings({ activeModelId: null });
        outcome = 'active_model_missing';
        return { outcome };
      }

      try {
        const activeModelInfo = await FileSystem.getInfoAsync(activeModelUri);
        if (activeModelInfo.exists === false) {
          updateSettings({ activeModelId: null });
          outcome = 'active_model_missing';
          return { outcome };
        }
      } catch (e) {
        console.warn('[bootstrapApp] Failed to validate active model file, skipping cleanup', e);
      }

      const mtpEnabledOverride = settings.modelLoadParamsByModelId?.[activeModelId]?.mtpEnabled;
      if (
        isHighConfidenceLikelyOomMemoryFit(activeModel)
        && !canRecalculateMemoryFitWithoutOptionalMtpDraft(activeModel, mtpEnabledOverride)
      ) {
        outcome = 'active_model_blocked';
        return { outcome };
      }

      scheduleActiveModelRestore(activeModelId, {
        // The document pack runs in a dedicated, shipping-guarded QA build and
        // provisions one small, hash-pinned public model. Android emulators can
        // report a transiently conservative free-memory budget during startup;
        // do not let that heuristic turn a runnable hosted pack into a no-model
        // precondition skip. Normal app boot keeps the safe default.
        allowUnsafeMemoryLoad: provisionedAndroidQaDocumentModel
          && activeModelId === ANDROID_QA_DOCUMENT_MODEL_ID,
      });
    }

    return { outcome };
  } catch (error) {
    const blockedStorageHealth = getBlockedPrivateStorageHealthSnapshot();
    if (blockedStorageHealth) {
      outcome = 'storage_blocked';
      return buildStorageBlockedCriticalResult(blockedStorageHealth);
    }

    outcome = 'error';
    throw error;
  } finally {
    bootstrapSpan.end({ outcome });
  }
}

export async function bootstrapAppBackground(): Promise<BootstrapBackgroundResult> {
  const bootstrapSpan = performanceMonitor.startSpan('bootstrap.background');
  let outcome: 'success' | 'storage_blocked' | 'error' = 'success';
  const errors: { scope: string; error: unknown }[] = [];

  const recordError = (scope: string, error: unknown) => {
    errors.push({ scope, error });
    if (!isRuntimeTestEnvironment()) {
      console.warn(`[bootstrapApp] Background bootstrap failed: ${scope}`, error);
    }
  };

  const buildBlockedResultIfNeeded = async (): Promise<BootstrapBackgroundResult | null> => {
    const blockedStorageHealth = getBlockedPrivateStorageHealthSnapshot();
    if (!blockedStorageHealth) {
      return null;
    }

    outcome = 'storage_blocked';
    await stopPrivateRuntimeWorkForStorageBlockedSafely();
    return buildStorageBlockedBackgroundResult(blockedStorageHealth);
  };

  try {
    const currentStorageHealth = getPrivateStorageHealthSnapshot();
    if (currentStorageHealth.status === 'blocked') {
      outcome = 'storage_blocked';
      await stopPrivateRuntimeWorkForStorageBlockedSafely();
      return buildStorageBlockedBackgroundResult(currentStorageHealth);
    }

    await hydrateHuggingFaceTokenState();

    const settings = getSettings();

    try {
      await setupFileSystem();
    } catch (e) {
      recordError('setupFileSystem', e);
    }
    const blockedAfterFileSystem = await buildBlockedResultIfNeeded();
    if (blockedAfterFileSystem) {
      return blockedAfterFileSystem;
    }

    try {
      await registry.validateRegistry(getQueuedDownloadFileNames());
    } catch (e) {
      recordError('validateRegistry', e);
    }
    const blockedAfterRegistry = await buildBlockedResultIfNeeded();
    if (blockedAfterRegistry) {
      return blockedAfterRegistry;
    }

    if (!isRuntimeTestEnvironment() && Platform.OS !== 'web') {
      scheduleAfterFirstFrame(() => {
        if (getPrivateStorageHealthSnapshot().status !== 'ready') {
          return;
        }

        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const module = require('./ModelDownloadManager') as typeof import('./ModelDownloadManager');
          module.resumeModelDownloadQueueIfStorageReady();
        } catch (e) {
          if (!isRuntimeTestEnvironment()) {
            console.warn('[bootstrapApp] Failed to warm modelDownloadManager', e);
          }
        }
      });
    }

    try {
      presetManager.getPresets();
    } catch (e) {
      recordError('presetManager.getPresets', e);
    }
    const blockedAfterPresets = await buildBlockedResultIfNeeded();
    if (blockedAfterPresets) {
      return blockedAfterPresets;
    }

    try {
      repairChatHistoryIndex();
      migrateLegacyChatHistory(settings);
      const cleanupResult = useChatStore.getState().pruneExpiredThreads(
        settings.chatRetentionDays,
      );
      await documentSessionContextCache.clearThreads(cleanupResult.threadIds);
      // Recover deletions committed before a crash and attachments dropped during hydration.
      // Only manifests/scopes are inspected; no startup indexing or native probe.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require('./DocumentIndexStore') as typeof import('./DocumentIndexStore')).documentIndexStore.reconcile(
        useChatStore.persist.hasHydrated()
          ? collectCommittedRetrievalDocumentScopes(useChatStore.getState().threads) : undefined,
      );
      await notificationService.dismissInferenceNotificationsForThreads(
        cleanupResult.threadIds,
      );
    } catch (e) {
      recordError('chatHistory', e);
    }
    const blockedAfterChatHistory = await buildBlockedResultIfNeeded();
    if (blockedAfterChatHistory) {
      return blockedAfterChatHistory;
    }

    if (errors.length > 0) {
      const firstError = errors[0];
      const errorMessage = firstError?.error instanceof Error ? firstError.error.message : String(firstError?.error);
      const aggregateError = new Error(
        `[bootstrapApp] Background bootstrap encountered errors (${firstError?.scope ?? 'unknown'}): ${errorMessage}`,
      );
      (aggregateError as unknown as { cause?: unknown }).cause = firstError?.error;
      throw aggregateError;
    }

    return { outcome: 'success' };
  } catch (error) {
    const blockedStorageHealth = getBlockedPrivateStorageHealthSnapshot();
    if (blockedStorageHealth) {
      outcome = 'storage_blocked';
      await stopPrivateRuntimeWorkForStorageBlockedSafely();
      return buildStorageBlockedBackgroundResult(blockedStorageHealth);
    }

    outcome = 'error';
    throw error;
  } finally {
    bootstrapSpan.end({ outcome, errors: errors.length });
  }
}

export async function bootstrapApp() {
  const bootstrapSpan = performanceMonitor.startSpan('bootstrap.app');
  let outcome: BootstrapOutcome = 'success';

  try {
    const critical = await bootstrapAppCritical();
    outcome = critical.outcome;

    if (critical.outcome === 'storage_blocked') {
      return;
    }

    const background = await bootstrapAppBackground();
    if (background.outcome === 'storage_blocked') {
      outcome = 'storage_blocked';
    }
  } catch (error) {
    outcome = 'error';
    throw error;
  } finally {
    bootstrapSpan.end({ outcome });
  }
}
