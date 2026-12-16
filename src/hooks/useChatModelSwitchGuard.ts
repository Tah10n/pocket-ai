import { useLayoutEffect } from 'react';
import { Alert } from 'react-native';
import type { TFunction } from 'i18next';
import { useChatStore } from '../store/chatStore';
import { getThreadActiveModelId } from '../types/chat';

type DraftOwner = {
  threadId: string | null;
  newThreadRevision: number;
  modelId: string | null;
};

// The composer stays mounted behind the catalog. Expose only its owner and
// a revision (object identity), never the draft text, files or their paths.
let pendingDraft: DraftOwner | null = null;

export function useChatModelSwitchGuard(
  threadId: string | null,
  newThreadRevision: number,
  modelId: string | null,
  images: readonly unknown[],
  documents: readonly unknown[],
  media: readonly unknown[],
): void {
  useLayoutEffect(() => {
    if (!images.length && !documents.length && !media.length) return;

    const owner = { threadId, newThreadRevision, modelId };
    pendingDraft = owner;
    return () => {
      if (pendingDraft === owner) pendingDraft = null;
    };
  }, [threadId, newThreadRevision, modelId, images, documents, media]);
}

function isCurrent(owner: DraftOwner): boolean {
  const state = useChatStore.getState();
  const thread = owner.threadId && state.threads[owner.threadId];
  return pendingDraft === owner
    && state.activeThreadId === owner.threadId
    && state.newThreadRevision === owner.newThreadRevision
    && (!owner.threadId || Boolean(thread && getThreadActiveModelId(thread) === owner.modelId));
}

/** Reset and force-unload affect whichever model currently owns the new chat. */
export function confirmActiveModelUnload<T>(t: TFunction, proceed: () => T): T | undefined {
  return confirmChatModelSwitch(t, pendingDraft?.modelId ?? undefined, proceed, 'unload');
}

export function confirmChatModelSwitch<T>(
  t: TFunction,
  modelId: string | undefined,
  proceed: () => T,
  action: 'switch' | 'load' | 'unload' = 'switch',
): T | undefined {
  const owner = pendingDraft;
  // Existing threads keep their own model until the explicit Chat action.
  // A draft without a thread follows the engine, including the unload step.
  if (!owner || !modelId || (owner.threadId && action !== 'switch')) return proceed();
  const unload = action === 'unload';
  if (unload ? owner.modelId !== modelId : owner.modelId === modelId) return proceed();
  if (!isCurrent(owner)) return;

  Alert.alert(
    t(unload ? 'chat.modelSelector.discardAttachmentsUnloadTitle' : 'chat.modelSelector.discardAttachmentsTitle'),
    t('chat.modelSelector.discardAttachmentsMessage'),
    [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t(unload ? 'chat.modelSelector.discardAttachmentsUnloadConfirm' : 'chat.modelSelector.discardAttachmentsConfirm'),
        style: 'destructive',
        onPress: () => {
          if (isCurrent(owner)) void proceed();
        },
      },
    ],
  );
}
