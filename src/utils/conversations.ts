import type { TFunction } from 'i18next';
import type { ConversationIndexItem } from '../types/chat';
import { getShortModelLabel } from './modelLabel';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function nextConversationUpdateAt(timestamp: number, now: number): number | null {
  const age = now - timestamp;
  if (!Number.isFinite(age) || age >= 7 * DAY) return null;
  const unit = age < HOUR ? MINUTE : age < DAY ? HOUR : DAY;
  return now + unit - Math.max(0, age) % unit;
}

export function formatConversationUpdatedAt(timestamp: number, t: TFunction, language: string, now: number) {
  const diffMs = now - timestamp;
  if (diffMs >= 7 * DAY) {
    return new Date(timestamp).toLocaleDateString(language);
  }

  const diffMinutes = Math.floor(diffMs / MINUTE);
  if (diffMinutes < 1) {
    return t('conversations.updated.now');
  }
  if (diffMinutes < 60) {
    return t('conversations.updated.minutes', { count: diffMinutes });
  }

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return t('conversations.updated.hours', { count: diffHours });
  }

  return t('conversations.updated.days', { count: Math.floor(diffHours / 24) });
}

export function getConversationModelLabel(modelId: string) {
  return getShortModelLabel(modelId) || modelId;
}

export function matchesConversationSearch(
  conversation: ConversationIndexItem,
  searchQuery: string,
) {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  if (!normalizedQuery) {
    return true;
  }

  return [
    conversation.title,
    conversation.lastMessagePreview,
    conversation.modelId,
    getConversationModelLabel(conversation.modelId),
  ]
    .filter(Boolean)
    .some((value) => value!.toLowerCase().includes(normalizedQuery));
}
