import { useChatStore } from '../store/chatStore';
import { getThreadActiveModelId } from '../types/chat';
import { EngineStatus } from '../types/models';
import { isThreadLoraProfileReady } from '../utils/chatLoraProfile';
import {
  areThreadGenerationParametersEqual,
  resolveThreadGenerationParameters,
} from '../utils/chatThreadParameters';
import { AppError } from './AppError';
import { hasActiveChatGenerationWork } from './ChatGenerationService';
import { llmEngineService } from './LLMEngineService';
import { getGenerationParametersForModel } from './SettingsStore';

function assertActiveModelReady(modelId: string): void {
  const engine = llmEngineService.getState();
  const recovery = engine.diagnostics?.contextRecoveryStatus;
  if (engine.auxiliaryOperation || engine.autotuneOwnerModelId !== undefined || (recovery && recovery !== 'idle')) {
    throw new AppError('engine_busy');
  }
  if (engine.status !== EngineStatus.READY || engine.activeModelId !== modelId) {
    throw new AppError('chat_model_mismatch');
  }
}

/**
 * Only the explicit Chat action on a loaded model selects it in an existing
 * thread. Commit before navigation so the focus effect sees the new owner.
 */
export function prepareChatForActiveModel(modelId: string | undefined): void {
  if (!modelId) throw new AppError('chat_model_not_loaded');
  assertActiveModelReady(modelId);
  const state = useChatStore.getState();
  const threadId = state.activeThreadId;
  if (!threadId) return;
  const thread = state.threads[threadId];
  if (!thread) throw new AppError('chat_model_mismatch');

  const expectedCurrentModelId = getThreadActiveModelId(thread);
  // Reopening the same conversation preserves its settings and adapter choice.
  if (expectedCurrentModelId === modelId) return;
  if (
    thread.status === 'generating'
    || hasActiveChatGenerationWork()
    || llmEngineService.hasActiveCompletion()
    || llmEngineService.hasActiveChatBlockingContextOperation()
  ) {
    throw new AppError('engine_busy');
  }

  const paramsSnapshot = getGenerationParametersForModel(modelId);
  const profile = llmEngineService.getEffectiveLoadParameters();
  if (!profile) throw new AppError('chat_model_mismatch');
  const result = state.commitThreadModelSelection({
    threadId,
    expectedCurrentModelId,
    nextModelId: modelId,
    loraSnapshot: profile.loraAdapters ?? [],
    paramsSnapshot,
  });
  if (result.status === 'busy') throw new AppError('engine_busy');
  if (result.status === 'persistence_failed') throw new AppError('action_failed');
  if (result.status !== 'applied') throw new AppError('chat_model_mismatch');

  const committed = useChatStore.getState();
  const updated = committed.threads[threadId];
  assertActiveModelReady(modelId);
  if (
    committed.activeThreadId !== threadId
    || !updated
    || getThreadActiveModelId(updated) !== modelId
    || !areThreadGenerationParametersEqual(updated.paramsSnapshot, paramsSnapshot)
    || !isThreadLoraProfileReady(updated, llmEngineService.getEffectiveLoadParameters())
  ) {
    throw new AppError('chat_model_mismatch');
  }
}

export type ChatThreadActivationResult =
  | { status: 'opened'; threadId: string }
  | { status: 'already_active'; threadId: string }
  | { status: 'missing' }
  | { status: 'generation_busy' }
  | { status: 'stale' }
  | { status: 'persistence_failed'; error: unknown };

export function activateThreadForNavigation(
  requestedThreadId: string,
): ChatThreadActivationResult {
  const threadId = typeof requestedThreadId === 'string'
    ? requestedThreadId.trim()
    : '';
  if (!threadId) {
    return { status: 'missing' };
  }

  const snapshot = useChatStore.getState();
  const targetThread = snapshot.threads[threadId];
  if (!targetThread) {
    return { status: 'missing' };
  }

  if (snapshot.activeThreadId === threadId) {
    return { status: 'already_active', threadId };
  }

  const activeThread = snapshot.activeThreadId
    ? snapshot.threads[snapshot.activeThreadId]
    : null;
  if (
    hasActiveChatGenerationWork()
    || activeThread?.status === 'generating'
  ) {
    return { status: 'generation_busy' };
  }

  try {
    const paramsSnapshot = resolveThreadGenerationParameters(targetThread);
    const commitResult = snapshot.commitThreadActivation({
      threadId,
      expectedActiveThreadId: snapshot.activeThreadId,
      paramsSnapshot,
    });

    if (commitResult.status !== 'applied') {
      return commitResult;
    }

    const committedState = useChatStore.getState();
    const committedThread = committedState.threads[threadId];
    if (
      !committedThread
      || committedState.activeThreadId !== threadId
      || getThreadActiveModelId(committedThread) !== getThreadActiveModelId(targetThread)
      || !areThreadGenerationParametersEqual(
        committedThread.paramsSnapshot,
        paramsSnapshot,
      )
    ) {
      return { status: 'stale' };
    }

    return { status: 'opened', threadId };
  } catch (error) {
    return { status: 'persistence_failed', error };
  }
}
