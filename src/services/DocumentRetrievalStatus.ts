import type { DocumentRetrievalIssue, DocumentIndexCacheFailure } from '../types/documentRetrieval';

export type DocumentRetrievalStatus = {
  cacheFailures?: DocumentIndexCacheFailure[];
  preparation?: { phase: 'preparing' | 'cancelling' | 'ready' | 'cancelled' | 'error'; attachmentId?: string; processed: number; total: number; reason?: DocumentRetrievalIssue };
  lastSearch?: { actualMode: 'lexical' | 'hybrid' | 'lexical+rerank' | 'hybrid+rerank'; fallbackReason?: DocumentRetrievalIssue };
  searchedAttachmentIds?: readonly string[];
};
let emptyStatus: DocumentRetrievalStatus = Object.freeze({});
const states = new Map<string, DocumentRetrievalStatus>();
const listeners = new Set<() => void>();

export function getDocumentRetrievalStatus(threadId: string): DocumentRetrievalStatus { return states.get(threadId) ?? emptyStatus; }
export function subscribeDocumentRetrievalStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function updateDocumentRetrievalStatus(threadId: string, patch: DocumentRetrievalStatus): void {
  states.set(threadId, { ...getDocumentRetrievalStatus(threadId), ...patch });
  while (states.size > 8) states.delete(states.keys().next().value!);
  listeners.forEach(listener => listener());
}
export function clearDocumentRetrievalStatus(threadId?: string): void {
  if (threadId) states.delete(threadId); else states.clear();
  listeners.forEach(listener => listener());
}

/** Refresh readiness even in a restored chat with no process-local search result. */
export function resetDocumentIndexStatus(): void {
  emptyStatus = Object.freeze({});
  for (const [threadId, { lastSearch, searchedAttachmentIds }] of states) {
    if (lastSearch) states.set(threadId, { lastSearch, searchedAttachmentIds });
    else states.delete(threadId);
  }
  listeners.forEach(listener => listener());
}

/** A legacy or overview question has no auxiliary search result to display. */
export function clearDocumentSearchResult(threadId: string): void {
  const state = states.get(threadId);
  if (!state || (!state.lastSearch && !state.cacheFailures?.length)) return;
  if (!state.preparation) return clearDocumentRetrievalStatus(threadId);
  updateDocumentRetrievalStatus(threadId, { lastSearch: undefined, searchedAttachmentIds: undefined, cacheFailures: [] });
}

export function retainDocumentRetrievalStatus(threadId: string, attachmentIds: ReadonlySet<string>): void {
  const state = states.get(threadId);
  if (!state) return;
  if (!attachmentIds.size) return clearDocumentRetrievalStatus(threadId);
  const patch: DocumentRetrievalStatus = {};
  if (state.preparation?.attachmentId && !attachmentIds.has(state.preparation.attachmentId)) {
    patch.preparation = undefined;
  }
  if (state.cacheFailures?.some(item => !attachmentIds.has(item.attachmentId))) {
    patch.cacheFailures = state.cacheFailures.filter(item => attachmentIds.has(item.attachmentId));
  }
  if (state.lastSearch && (!state.searchedAttachmentIds || state.searchedAttachmentIds.some(id => !attachmentIds.has(id)))) {
    patch.lastSearch = undefined;
    patch.searchedAttachmentIds = undefined;
  }
  if (Object.keys(patch).length) updateDocumentRetrievalStatus(threadId, patch);
}
