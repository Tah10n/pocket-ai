import { useChatStore } from '../store/chatStore';
import { getAppStorage } from '../store/storage';
import { isAndroidQaDocumentModelBootstrapEnabled } from './AndroidQaDocumentModelBootstrap';

export const QA_TOOL_THREAD_TITLE = 'Android local tools QA';
const THREAD_KEY = 'android-qa:local-tools-thread:v1';

// Successful runs retain their chats. A title alone cannot identify the run
// being checked or authorize recovery to modify one of those chats.
export function getAndroidQaLocalToolsThread(modelId: string) {
  if (!isAndroidQaDocumentModelBootstrapEnabled() || !useChatStore.persist.hasHydrated()) return undefined;
  let id: string | undefined;
  try {
    id = getAppStorage().getString(THREAD_KEY);
  } catch {
    // The marker is read during render. Unavailable storage must fail the check, not the screen.
    return undefined;
  }
  if (!id) return undefined;
  const thread = useChatStore.getState().threads[id];
  return thread?.id === id && thread.title === QA_TOOL_THREAD_TITLE && thread.modelId === modelId
    ? thread : undefined;
}

export function setAndroidQaLocalToolsThreadId(id: string | null) {
  if (!isAndroidQaDocumentModelBootstrapEnabled()) return;
  if (id === null) getAppStorage().remove(THREAD_KEY);
  else getAppStorage().set(THREAD_KEY, id);
}
