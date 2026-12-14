import React, { ComponentProps, useCallback, useMemo } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { Box } from '@/components/ui/box';
import { Text, composeTextRole } from '@/components/ui/text';
import { MaterialSymbols } from './MaterialSymbols';
import { useTranslation } from 'react-i18next';
import { useConversationIndex } from '../../hooks/useConversationIndex';
import { ConversationTimestamp } from './ConversationTimestamp';
import { ConversationIndexItem } from '../../types/chat';
import { Pressable } from '@/components/ui/pressable';
import { ScreenActionPill, ScreenCard, ScreenIconButton, ScreenIconTile, ScreenStack } from './ScreenShell';
import { getConversationModelLabel } from '../../utils/conversations';

type IconName = ComponentProps<typeof MaterialSymbols>['name'];

interface Conversation extends ConversationIndexItem {
  model: string;
  icon: IconName;
}

interface RecentConversationsListProps {
  disabled?: boolean;
  onDeleteConversation?: (conversation: ConversationIndexItem) => void;
  onOpenConversation?: (conversation: ConversationIndexItem) => void;
  onViewAllConversations?: () => void;
  maxVisible?: number;
}

const DEFAULT_MAX_VISIBLE_CONVERSATIONS = 5;

export const RecentConversationsList = ({
  disabled = false,
  onDeleteConversation,
  onOpenConversation,
  onViewAllConversations,
  maxVisible = DEFAULT_MAX_VISIBLE_CONVERSATIONS,
}: RecentConversationsListProps) => {
  const { t } = useTranslation();
  const isFocused = useIsFocused();
  const summaries = useConversationIndex({ enabled: isFocused, limit: maxVisible });

  const conversations: Conversation[] = useMemo(() => summaries.map((summary) => ({
    ...summary,
    model: getConversationModelLabel(summary.modelId),
    icon: 'chat-bubble',
  })), [summaries]);
  const visibleConversations = conversations;
  const canManageConversations = Boolean(onViewAllConversations);

  const renderConversation = useCallback((conv: Conversation) => (
    <ScreenCard className="flex-row items-center" padding="none">
      <Pressable
        testID={`recent-conversation-${conv.id}`}
        onPress={() => {
          onOpenConversation?.(conv);
        }}
        accessibilityRole="button"
        accessibilityLabel={conv.title}
        accessibilityState={{ disabled }}
        disabled={disabled}
        className={`flex-1 flex-row items-center gap-3 p-3 ${disabled ? 'opacity-55' : 'active:opacity-70'}`}
      >
        <ScreenIconTile iconName={conv.icon} tone="accent" iconSize="sm" className="shrink-0" />

        <Box className="min-w-0 flex-1 overflow-hidden">
          <Text colorRole="primary" className={composeTextRole('sectionTitle')} numberOfLines={1}>
            {conv.title}
          </Text>
          <Box className="mt-1 flex-row items-center gap-2">
            <Text colorRole="tertiary" className={composeTextRole('caption', 'min-w-0 shrink')}
              numberOfLines={1} ellipsizeMode="middle">
              {conv.model}
            </Text>
            <Box className="w-1 h-1 shrink-0 rounded-full bg-outline-400" />
            <Text colorRole="tertiary" className={composeTextRole('caption', 'shrink-0')}>
              <ConversationTimestamp timestamp={conv.updatedAt} />
            </Text>
          </Box>
        </Box>
      </Pressable>

      <Box className="mr-2.5 flex-row items-center gap-1.5">
        <ScreenIconButton
          testID={`delete-conversation-${conv.id}`}
          onPress={() => {
            onDeleteConversation?.(conv);
          }}
          accessibilityLabel={`${t('common.delete')} ${conv.title}`}
          disabled={disabled}
          iconName="delete-outline"
          size="compact"
          tone="danger"
          className="shrink-0 border-0"
        />
        <Box>
          <MaterialSymbols colorRole="tertiary" name="chevron-right" size="lg" className="" />
        </Box>
      </Box>
    </ScreenCard>
  ), [disabled, onDeleteConversation, onOpenConversation, t]);

  return (
    <ScreenStack gap="compact">
      <Box testID="recent-conversations-header" className="mb-2 flex-row flex-wrap items-center justify-between gap-3">
        <Text colorRole="primary" className={composeTextRole('sectionTitle')}>
          {t('home.recentConversations')}
        </Text>
        {canManageConversations ? (
          <ScreenActionPill
            testID="manage-conversations-button"
            onPress={onViewAllConversations}
            accessibilityLabel={t('common.manage')}
            disabled={disabled}
            size="sm"
            className="self-start"
          >
            <MaterialSymbols colorRole="accent" name="history" size="sm" className="" />
            <Text colorRole="accent" className="text-xs font-semibold uppercase tracking-wide ">
              {t('common.manage')}
            </Text>
          </ScreenActionPill>
        ) : null}
      </Box>

      <Box>
        {visibleConversations.length > 0 ? (
          <ScreenStack gap="compact">
            {visibleConversations.map((conversation) => (
              <React.Fragment key={conversation.id}>
                {renderConversation(conversation)}
              </React.Fragment>
            ))}
          </ScreenStack>
        ) : (
          <ScreenCard dashed padding="compact">
            <Text colorRole="primary" className={composeTextRole('sectionTitle', 'text-sm')}>
              {t('home.noConversationsTitle')}
            </Text>
            <Text colorRole="secondary" className={composeTextRole('bodyMuted', 'mt-2')}>
              {t('home.noConversationsDescription')}
            </Text>
          </ScreenCard>
        )}
      </Box>
    </ScreenStack>
  );
};
