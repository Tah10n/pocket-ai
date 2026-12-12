import { useChatStore } from '../store/chatStore';
import { loadOwnedRetrievalDocuments } from './DocumentRetrievalDocuments';
import { distributeDocumentCandidates, type DocumentRetrievalCandidate } from './DocumentRetrievalRanking';
import { retrieveDocumentCandidates } from './DocumentRetrievalService';
import { getOwnedRetrievalDocuments, retrievalDocumentOwnershipIdentity } from './DocumentRetrievalOwnership';
import { LOCAL_TOOL_LIMITS, utf8Bytes } from './LocalToolLimits';
import { DocumentRetrievalError, sanitizeDocumentRetrievalSettings, type DocumentRetrievalIssue } from '../types/documentRetrieval';

export interface DocumentToolSearchContext {
  threadId: string;
  signal: AbortSignal;
  assertCurrent: () => void;
  runOwner?: symbol;
  assertSelectionCurrent?: () => void;
  assertRestorationSelectionCurrent?: () => void;
}

export class DocumentToolSearchError extends Error {
  constructor(readonly category: 'document_unavailable' | 'cancelled') {
    super(category === 'cancelled' ? 'Tool operation was cancelled.' : 'Attached document is unavailable.');
    this.name = 'DocumentToolSearchError';
  }
}

const normalizeForSearch = (text: string) => text.normalize('NFKC').toLowerCase();

function firstTermCenter(text: string, terms: ReadonlySet<string>): number | undefined {
  for (const match of normalizeForSearch(text).matchAll(/[\p{L}\p{N}]+/gu)) {
    if (terms.has(match[0])) return match.index + Math.floor(match[0].length / 2);
  }
  return undefined;
}

// A normalized match index is in UTF-16 units and can shift after ligature
// expansion or accent composition. Locate it on the original code point boundaries.
function sourcePointAt(points: readonly string[], normalizedOffset: number): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (normalizeForSearch(points.slice(0, mid).join('')).length <= normalizedOffset) low = mid;
    else high = mid - 1;
  }
  return low;
}

function buildMatch({ attachmentId, chunk, center }: DocumentRetrievalCandidate & { center?: number }) {
  const points = Array.from(chunk.text);
  let focus: number | undefined;
  return (limit: number) => {
    if (points.length > limit && center !== undefined) focus ??= sourcePointAt(points, center);
    const start = Math.max(0, Math.min(points.length - limit, (focus ?? 0) - Math.floor(limit / 2)));
    const text = points.slice(start, start + limit).join('');
    const sourceStart = chunk.sourceStart !== undefined && chunk.sourceEnd !== undefined
      && Number.isSafeInteger(chunk.sourceStart) && chunk.sourceStart >= 0 && Number.isSafeInteger(chunk.sourceEnd)
      && chunk.sourceEnd - chunk.sourceStart === chunk.text.length
      ? chunk.sourceStart + points.slice(0, start).join('').length : undefined;
    return { documentId: attachmentId, chunkIndex: chunk.index, text,
      ...(chunk.pageNumber === undefined ? {} : { pageNumber: chunk.pageNumber }),
      ...(chunk.slideNumber === undefined ? {} : { slideNumber: chunk.slideNumber }),
      ...(chunk.sheetName === undefined ? {} : { sheetName: chunk.sheetName }),
      ...(sourceStart === undefined ? {} : { sourceStart, sourceEnd: sourceStart + text.length }),
    };
  };
}

export async function searchAttachedDocuments(
  query: string, documentIds: readonly string[] | undefined, context: DocumentToolSearchContext,
): Promise<{ untrusted: true; matches: object[]; truncated: boolean; retrievalMode?: string; fallbackReason?: DocumentRetrievalIssue }> {
  const initial = getOwnedRetrievalDocuments(context.threadId);
  const selected = initial.filter(document => !documentIds || documentIds.includes(document.id)).slice(0, LOCAL_TOOL_LIMITS.documentCount);
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.signal.addEventListener('abort', abort);
  const assertCurrent = () => {
    (context.assertSelectionCurrent ?? context.assertCurrent)();
    if (context.signal.aborted || controller.signal.aborted) throw new DocumentToolSearchError('cancelled');
    const live = getOwnedRetrievalDocuments(context.threadId);
    if (selected.some(document => !live.some(item => retrievalDocumentOwnershipIdentity(item) === retrievalDocumentOwnershipIdentity(document)))) {
      throw new DocumentToolSearchError('document_unavailable');
    }
  };
  const unsubscribe = useChatStore.subscribe(() => { try { assertCurrent(); } catch { controller.abort(); } });
  const assertRestorationSelectionCurrent = () => {
    (context.assertRestorationSelectionCurrent ?? context.assertSelectionCurrent ?? context.assertCurrent)();
    const live = getOwnedRetrievalDocuments(context.threadId);
    if (selected.some(document => !live.some(item => retrievalDocumentOwnershipIdentity(item) === retrievalDocumentOwnershipIdentity(document)))) {
      throw new DocumentToolSearchError('document_unavailable');
    }
  };
  let loaded: Awaited<ReturnType<typeof loadOwnedRetrievalDocuments>> | undefined;
  try {
    assertCurrent();
    const settings = sanitizeDocumentRetrievalSettings(useChatStore.getState().getThread(context.threadId)?.documentRetrieval);
    loaded = await loadOwnedRetrievalDocuments(context.threadId, documentIds, {
      query, maxChars: LOCAL_TOOL_LIMITS.documentExcerptCharacters * LOCAL_TOOL_LIMITS.documentChunks,
      maxChunks: LOCAL_TOOL_LIMITS.documentChunks, maxFileBytes: LOCAL_TOOL_LIMITS.documentFileBytes,
      signal: controller.signal, assertCurrent,
    });
    const retrieval = await retrieveDocumentCandidates(query, loaded.entries, settings, {
      threadId: context.threadId, signal: controller.signal, assertCurrent, assertSelectionCurrent: assertRestorationSelectionCurrent,
      runOwner: context.runOwner, prepareMissing: false,
    });
    assertCurrent();
    const queryTerms = new Set(normalizeForSearch(query).match(/[\p{L}\p{N}]+/gu) ?? []);
    const eligible = retrieval.candidates.map(candidate => ({
      ...candidate, center: firstTermCenter(candidate.chunk.text, queryTerms),
    })).filter(candidate => retrieval.actualMode !== 'lexical' || candidate.center !== undefined);
    const selected = distributeDocumentCandidates(eligible, LOCAL_TOOL_LIMITS.documentChunks);
    const excerpts = selected.map(buildMatch);
    let limit: number = LOCAL_TOOL_LIMITS.documentExcerptCharacters;
    let matches = excerpts.map(excerpt => excerpt(limit));
    let truncated = loaded.truncated || loaded.entries.some(entry => entry.result.truncated)
      || eligible.length > selected.length || matches.some((match, i) => match.text.length < selected[i].chunk.text.length);
    const metadata = settings.mode === 'hybrid' || settings.rerank
      ? { retrievalMode: retrieval.actualMode, ...(retrieval.fallbackReason ? { fallbackReason: retrieval.fallbackReason } : {}) } : {};
    // Share the byte budget across sources before dropping any whole result.
    while (matches.length && utf8Bytes(JSON.stringify({ untrusted: true, matches, truncated, ...metadata })) > LOCAL_TOOL_LIMITS.resultBytes - 64) {
      truncated = true;
      if (limit > LOCAL_TOOL_LIMITS.documentQueryCharacters) {
        limit = Math.max(LOCAL_TOOL_LIMITS.documentQueryCharacters, Math.floor(limit / 2));
        matches = excerpts.map(excerpt => excerpt(limit));
      } else {
        // Large sheet labels can exhaust the budget even with short excerpts.
        const ids = matches.map(match => match.documentId);
        const extra = ids.findLastIndex((id, index) => ids.indexOf(id) < index);
        matches.splice(extra, 1); // -1 drops the last hit only when every source is distinct.
      }
    }
    assertCurrent();
    return { untrusted: true, matches, truncated, ...metadata };
  } catch (error) {
    if (error instanceof DocumentRetrievalError && error.code === 'ownership_changed') throw new DocumentToolSearchError('document_unavailable');
    if (controller.signal.aborted || (error instanceof DocumentRetrievalError && error.code === 'cancelled')) throw new DocumentToolSearchError('cancelled');
    throw error;
  } finally {
    unsubscribe();
    context.signal.removeEventListener('abort', abort);
    await loaded?.release();
  }
}
