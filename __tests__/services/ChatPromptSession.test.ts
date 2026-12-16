import type { ChatMessage } from '../../src/types/chat';
import { ChatPromptSession, getChatPromptTurn, getReusedPromptTokens } from '../../src/services/ChatPromptSession';

const previous = { id: 'a', role: 'assistant', state: 'complete', content: 'First', createdAt: 1 } as const;
const next: ChatMessage[] = [
  { id: 'u', role: 'user', state: 'complete', content: 'Next', createdAt: 2 },
  { id: 'b', role: 'assistant', state: 'streaming', content: '', createdAt: 3 },
];
const owner = { threadId: 'private', assistantId: previous.id };
const continuation = { threadId: 'private', assistantId: 'b', previousAssistantId: previous.id };

describe('live prompt ownership', () => {
  it('only resumes the same thread immediately after its last completed assistant message', () => {
    const session = new ChatPromptSession();
    const a = session.begin(owner)!;
    session.finish(a, { stopped_eos: true });
    expect(getChatPromptTurn({ id: 'private', messages: [previous, ...next] }, 'b')).toEqual(continuation);
    const b = session.begin(continuation)!;
    expect(b.key).toEqual(a.key);
    expect(Number.isSafeInteger(a.key)).toBe(true);
    session.finish(b, { stopped_limit: true });
    expect(session.begin({ ...continuation, threadId: 'different', previousAssistantId: 'b', assistantId: 'c' })?.key)
      .not.toBe(b.key);
  });

  it('rejects regeneration, mismatched positions and earlier incomplete answers', () => {
    expect(getChatPromptTurn({ id: 'private', messages: next }, 'missing')).toBeUndefined();
    expect(getChatPromptTurn({ id: 'private', messages: [next[0], { ...next[1], regeneratesMessageId: 'a' }] }, 'b'))
      .toBeUndefined();
    expect(getChatPromptTurn({ id: 'private', messages: [{ ...previous, state: 'stopped' }, ...next] }, 'b'))
      .toEqual({ threadId: 'private', assistantId: 'b' });
  });

  it.each([{}, { interrupted: true, stopped_eos: true }, { stopped_eos: true, truncated: true },
    { stopped_eos: true, context_full: true }])('does not keep incomplete state %j', (result) => {
    const session = new ChatPromptSession();
    const a = session.begin(owner)!;
    session.finish(a, result);
    expect(session.begin(continuation)?.key).not.toBe(a.key);
  });

  it('invalidates stale markers on an ownerless request, rejected request or a context reset', () => {
    const session = new ChatPromptSession();
    for (const action of [() => session.begin(), () => session.begin(continuation), () => session.reset()]) {
      const a = session.begin(owner)!;
      session.finish(a, { stopped_word: true });
      action();
      expect(session.begin(continuation)?.key).not.toBe(a.key);
    }
  });

  it('ignores late and duplicate callbacks without disturbing the latest owner', () => {
    const session = new ChatPromptSession();
    const a = session.begin(owner)!;
    session.reset();
    session.finish(a, { stopped_limit: true });
    expect(session.begin(continuation)?.key).not.toBe(a.key);
    const b = session.begin(owner)!;
    const current = session.begin(owner)!;
    session.finish(b, { stopped_eos: true });
    session.finish(current, { stopped_eos: true });
    session.finish(b, { stopped_eos: true });
    expect(session.begin(continuation)?.key).toBe(current.key);
    const failed = session.begin(owner)!;
    session.finish(failed, { interrupted: true });
    session.finish(failed, { stopped_eos: true });
    expect(session.begin(continuation)?.key).not.toBe(failed.key);
  });

  it('reports only the native prefix count reconciled with total and newly evaluated tokens', () => {
    expect(getReusedPromptTokens({ tokens_evaluated: 100, tokens_cached: 199, timings: { cache_n: 80, prompt_n: 20 } })).toBe(80);
    expect(getReusedPromptTokens({ tokens_evaluated: 100, tokens_cached: 199 })).toBeUndefined();
    for (const cache_n of [0, 10.5, 81, -1, 1_000_000, NaN]) {
      expect(getReusedPromptTokens({ tokens_evaluated: 100, timings: { cache_n, prompt_n: 20 } })).toBeUndefined();
    }
  });
});
