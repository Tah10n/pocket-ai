import type { ChatThread } from '../types/chat';
import type { LlamaCompletionResult } from './LlamaRuntimeAdapter';

/** A continuation must follow the exact assistant message that produced the live sequence. */
export interface ChatPromptTurn {
  readonly threadId: string;
  readonly assistantId: string;
  readonly previousAssistantId?: string;
}

export function getChatPromptTurn(thread: Pick<ChatThread, 'id' | 'messages'>, assistantId: string): ChatPromptTurn | undefined {
  const current = thread.messages.at(-1);
  const user = thread.messages.at(-2);
  if (current?.role !== 'assistant' || current.id !== assistantId || current.regeneratesMessageId
    || user?.role !== 'user' || thread.messages.some(item => item.attachments?.length || item.toolRun)) {
    return undefined;
  }
  const previous = thread.messages.at(-3);
  return { threadId: thread.id, assistantId,
    ...(previous?.role === 'assistant' && previous.state === 'complete'
      ? { previousAssistantId: previous.id } : {}) };
}

type LiveSequence = Pick<ChatPromptTurn, 'threadId' | 'assistantId'> & { key: number };

/** One live sequence per engine. Only an opaque number crosses the bridge.
 * A failed, cancelled or unconfirmed turn consumes the previous marker.
 * Native code independently checks the evaluated KV frontier and exact token prefix.
 */
export class ChatPromptSession {
  private serial = 0;
  private previous?: LiveSequence;
  private inFlight?: LiveSequence;

  reset() {
    this.previous = undefined;
    this.inFlight = undefined;
  }

  begin(turn?: ChatPromptTurn): LiveSequence | undefined {
    const previous = this.previous;
    this.reset();
    if (!turn?.threadId || !turn.assistantId) return undefined;
    const resume = previous?.threadId === turn.threadId && previous.assistantId === turn.previousAssistantId
      && previous.assistantId !== turn.assistantId;
    if (!resume && this.serial >= 0x7fffffff) return undefined;
    this.inFlight = { threadId: turn.threadId, assistantId: turn.assistantId, key: resume ? previous.key : ++this.serial };
    return this.inFlight;
  }

  finish(sequence: LiveSequence | undefined, result: LlamaCompletionResult) {
    if (!sequence || this.inFlight !== sequence) return;
    this.inFlight = undefined;
    if (!result.interrupted && !result.context_full && !result.truncated &&
        (result.stopped_eos || result.stopped_limit || result.stopped_word)) this.previous = sequence;
  }
}

export function getReusedPromptTokens(result: LlamaCompletionResult): number | undefined {
  const reused = result.timings?.cache_n;
  const evaluated = result.timings?.prompt_n;
  if (typeof reused !== 'number' || !Number.isSafeInteger(reused) || reused < 0 || reused > 65536
    || typeof evaluated !== 'number' || !Number.isSafeInteger(evaluated) || evaluated < 1
    || reused + evaluated !== result.tokens_evaluated) return undefined;
  return reused;
}
