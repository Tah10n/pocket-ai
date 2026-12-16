import i18n from '../../src/i18n';
import {
  formatConversationUpdatedAt,
  getConversationModelLabel,
  matchesConversationSearch,
  nextConversationUpdateAt,
} from '../../src/utils/conversations';

describe('conversations utils', () => {
  const now = new Date(2026, 11, 12, 12).getTime();
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  it.each([
    [-minute, 'Just now', 'Только что'],
    [2_000, 'Just now', 'Только что'],
    [minute, '1 min ago', '1 мин назад'],
    [hour - 1, '59 min ago', '59 мин назад'],
    [hour, '1 hr ago', '1 ч назад'],
    [day - 1, '23 hr ago', '23 ч назад'],
    [day, '1 day ago', '1 день назад'],
    [day * 2, '2 days ago', '2 дня назад'],
    [day * 4, '4 days ago', '4 дня назад'],
    [day * 5, '5 days ago', '5 дней назад'],
    [day * 7 - 1, '6 days ago', '6 дней назад'],
  ] as const)('formats both languages at an age of %i ms', (age, en, ru) => {
    expect(formatConversationUpdatedAt(now - age, i18n.getFixedT('en'), 'en', now)).toBe(en);
    expect(formatConversationUpdatedAt(now - age, i18n.getFixedT('ru'), 'ru', now)).toBe(ru);
  });

  it.each(['en', 'ru'])('uses the selected %s locale for dates from a week ago', language => {
    const oldTimestamp = now - 7 * day;
    expect(formatConversationUpdatedAt(oldTimestamp, i18n.getFixedT(language), language, now))
      .toBe(new Date(oldTimestamp).toLocaleDateString(language));
  });

  it.each([
    [minute - 500, 500],
    [hour - 1, 1],
    [hour, hour],
    [hour + minute, hour - minute],
    [day, day],
    [7 * day - 1, 1],
    [7 * day, null],
  ] as const)('refreshes at the next visible change after %i ms', (age, delay) => {
    expect(nextConversationUpdateAt(now - age, now)).toBe(delay === null ? null : now + delay);
  });

  it('derives model labels from the last path segment', () => {
    expect(getConversationModelLabel('author/model-q4')).toBe('model-q4');
  });

  it('falls back to the raw model id when there is no short model label', () => {
    expect(getConversationModelLabel('')).toBe('');
  });

  it('matches conversations by title, preview, or model identifiers', () => {
    const conversation = {
      id: 'thread-1',
      title: 'Shopping ideas',
      lastMessagePreview: 'Groceries and meal prep',
      modelId: 'author/model-q4',
      updatedAt: 0,
      messageCount: 1,
      presetId: null,
    } as any;

    expect(matchesConversationSearch(conversation, '')).toBe(true);
    expect(matchesConversationSearch(conversation, '  SHOPPING ')).toBe(true);
    expect(matchesConversationSearch(conversation, 'meal')).toBe(true);
    expect(matchesConversationSearch(conversation, 'model-q4')).toBe(true);
    expect(matchesConversationSearch(conversation, 'does-not-match')).toBe(false);
  });
});

