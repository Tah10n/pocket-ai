import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, type View } from 'react-native';
import { useRouter } from 'expo-router';
import { FlashList, type FlashListRef, type ListRenderItem } from '@shopify/flash-list';
import { useIsFocused } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { ScrollView } from '@/components/ui/scroll-view';
import { KeyboardAwareModal, useShortKeyboardViewport } from '@/components/ui/ModalKeyboardBoundary';
import { HeaderBar, HeaderCreateAction } from '@/components/ui/HeaderBar';
import { MaterialSymbols } from '@/components/ui/MaterialSymbols';
import { Pressable } from '@/components/ui/pressable';
import {
  ScreenAndroidContentBlurTarget,
  ScreenBadge,
  ScreenCard,
  ScreenContent,
  ScreenIconButton,
  ScreenIconTile,
  ScreenInlineInput,
  ScreenModalOverlay,
  ScreenPressableCard,
  ScreenRoot,
  ScreenSheet,
  ScreenStack,
  useFloatingHeaderInset,
} from '@/components/ui/ScreenShell';
import { Text, composeTextRole } from '@/components/ui/text';
import { useChatSession } from '../../hooks/useChatSession';
import { useConversationIndex } from '../../hooks/useConversationIndex';
import { ConversationTimestamp } from '@/components/ui/ConversationTimestamp';
import { ConversationIndexItem } from '../../types/chat';
import {
  getConversationModelLabel,
  matchesConversationSearch,
} from '../../utils/conversations';
import { getSettings, subscribeSettings, updateSettings } from '../../services/SettingsStore';
import { getPrivacySafeErrorLogDetails, getReportedErrorMessage } from '../../services/AppError';
import { notificationService } from '../../services/NotificationService';
import { documentSessionContextCache } from '../../services/DocumentSessionContextCache';
import { useChatStore } from '../../store/chatStore';
import { useTheme } from '../../providers/ThemeProvider';

const CHAT_RETENTION_OPTIONS = [
  {
    labelKey: 'conversations.retention.foreverLabel',
    descriptionKey: 'conversations.retention.foreverDescription',
    days: null,
  },
  {
    labelKey: 'conversations.retention.days30Label',
    descriptionKey: 'conversations.retention.days30Description',
    days: 30,
  },
  {
    labelKey: 'conversations.retention.days90Label',
    descriptionKey: 'conversations.retention.days90Description',
    days: 90,
  },
  {
    labelKey: 'conversations.retention.year1Label',
    descriptionKey: 'conversations.retention.year1Description',
    days: 365,
  },
] as const;

function formatRetentionLabel(days: number | null, t: (key: string, options?: Record<string, unknown>) => string) {
  if (days == null) {
    return t('conversations.retention.foreverShort');
  }

  if (days === 365) {
    return t('conversations.retention.year1Short');
  }

  return t('conversations.retention.daysShort', { count: days });
}

function RenameHeader({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  if (useShortKeyboardViewport()) return null;
  return (
    <Box className="mb-3 flex-row items-start justify-between gap-4">
      <Text colorRole="primary" className="min-w-0 flex-1 text-lg font-semibold">
        {t('conversations.renameTitle')}
      </Text>

      <ScreenIconButton
        onPress={onClose}
        accessibilityLabel={t('common.cancel')}
        iconName="close"
      />
    </Box>
  );
}

function ConversationsScreenContent() {
  const short = useShortKeyboardViewport();
  const { t, i18n: { language } } = useTranslation();
  const { colors } = useTheme();
  const headerInset = useFloatingHeaderInset();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const router = useRouter();
  const canGoBack = router.canGoBack();
  const conversationIndex = useConversationIndex({ enabled: isFocused });
  const activeThreadId = useChatStore((state) => state.activeThreadId);
  const {
    deleteThread,
    isGenerating,
    isPreparingDocuments,
    isStoppingGeneration,
    openThread,
    renameThread,
    startNewChat,
  } = useChatSession();
  const isGenerationBusy = isGenerating || isStoppingGeneration || isPreparingDocuments;
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [chatRetentionDays, setChatRetentionDays] = useState<number | null>(() => getSettings().chatRetentionDays);
  const [isRetentionExpanded, setRetentionExpanded] = useState(false);
  const contentBlurTargetRef = useRef<View | null>(null);
  const listRef = useRef<FlashListRef<ConversationIndexItem>>(null);
  const handleBack = useCallback(() => {
    if (canGoBack) {
      router.back();
      return;
    }

    router.replace('/');
  }, [canGoBack, router]);

  const filteredConversations = useMemo(() => (
    conversationIndex.filter((conversation) =>
      matchesConversationSearch(conversation, deferredSearchQuery),
    )
  ), [conversationIndex, deferredSearchQuery]);

  // A new query or collapsing the retention panel can remove a tall list header.
  // Show the first match even when the previous content was scrolled far down.
  useEffect(() => {
    if (!isRetentionExpanded) {
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    }
  }, [deferredSearchQuery, isRetentionExpanded]);

  const activeRetentionOption = useMemo(
    () => CHAT_RETENTION_OPTIONS.find((option) => option.days === chatRetentionDays) ?? CHAT_RETENTION_OPTIONS[0],
    [chatRetentionDays],
  );

  useEffect(() => {
    return subscribeSettings((settings) => {
      setChatRetentionDays(settings.chatRetentionDays);
    });
  }, []);

  const resetRenameState = useCallback(() => {
    setEditingThreadId(null);
    setEditingTitle('');
  }, []);

  const handleOpenConversation = useCallback((threadId: string) => {
    try {
      openThread(threadId);
      router.push('/(tabs)/chat');
    } catch (error: any) {
      Alert.alert(
        t('conversations.openErrorTitle'),
        getReportedErrorMessage('ConversationsScreen.handleOpenConversation', error, t),
      );
    }
  }, [openThread, router, t]);

  const handleStartNewChat = useCallback(() => {
    try {
      startNewChat();
      router.push('/(tabs)/chat');
    } catch (error: any) {
      Alert.alert(
        t('conversations.startNewChatErrorTitle'),
        getReportedErrorMessage('ConversationsScreen.startNewChat', error, t),
      );
    }
  }, [router, startNewChat, t]);

  const handleDeleteConversation = useCallback((conversation: ConversationIndexItem) => {
    Alert.alert(
      t('conversations.deleteTitle'),
      t('conversations.deleteMessage', { title: conversation.title }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: () => {
            try {
              deleteThread(conversation.id);
              if (editingThreadId === conversation.id) {
                resetRenameState();
              }
            } catch (error: any) {
              Alert.alert(
                t('conversations.deleteErrorTitle'),
                getReportedErrorMessage('ConversationsScreen.handleDeleteConversation', error, t),
              );
            }
          },
        },
      ],
    );
  }, [deleteThread, editingThreadId, resetRenameState, t]);

  const handleSaveRename = useCallback(() => {
    if (!editingThreadId) {
      return;
    }

    const normalizedTitle = editingTitle.trim();
    if (!normalizedTitle) {
      Alert.alert(t('conversations.renameTitle'), t('conversations.renamePrompt'));
      return;
    }

    try {
      renameThread(editingThreadId, normalizedTitle);
      resetRenameState();
    } catch (error: any) {
      Alert.alert(
        t('conversations.renameErrorTitle'),
        getReportedErrorMessage('ConversationsScreen.handleSaveRename', error, t),
      );
    }
  }, [editingThreadId, editingTitle, renameThread, resetRenameState, t]);

  const applyChatRetention = (days: number | null) => {
    updateSettings({ chatRetentionDays: days });
    const cleanupResult = useChatStore.getState().pruneExpiredThreads(days);
    setRetentionExpanded(false);
    void Promise.all([
      documentSessionContextCache.clearThreads(cleanupResult.threadIds),
      notificationService.dismissInferenceNotificationsForThreads(cleanupResult.threadIds),
    ]).catch((error) => {
      console.warn('[ConversationsScreen] Failed to finish retention cleanup', {
        ...getPrivacySafeErrorLogDetails(error),
      });
    });

    if (cleanupResult.count > 0) {
      Alert.alert(
        t('conversations.retention.cleanupTitle'),
        t('conversations.retention.cleanupMessage', { count: cleanupResult.count }),
      );
    }
  };

  const handleChatRetentionPress = (days: number | null) => {
    if (days === chatRetentionDays) {
      return;
    }

    if (days == null) {
      applyChatRetention(days);
      return;
    }

    Alert.alert(
      t('conversations.retention.confirmTitle'),
      t('conversations.retention.confirmMessage', { retention: formatRetentionLabel(days, t) }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.apply'),
          style: 'destructive',
          onPress: () => {
            applyChatRetention(days);
          },
        },
      ],
    );
  };

  const renderRetentionCard = () => (
    <ScreenCard padding="compact">
      <Pressable
        testID="retention-toggle"
        onPress={() => {
          setRetentionExpanded((current) => !current);
        }}
        accessibilityRole="button"
        accessibilityLabel={t('conversations.retention.title')}
        accessibilityState={{ disabled: isGenerationBusy, expanded: isRetentionExpanded }}
        disabled={isGenerationBusy}
        className="active:opacity-80"
      >
        <Box className="flex-row items-start gap-3">
          <ScreenIconTile iconName="history" tone="accent" className="mt-0.5" />

          <Box className="min-w-0 flex-1">
            <Box className="flex-row flex-wrap items-center justify-between gap-2">
              <Text colorRole="primary" className={composeTextRole('sectionTitle')}>
                {t('conversations.retention.title')}
              </Text>

              <Box className="flex-row items-center gap-2">
                <ScreenBadge tone="accent" size="micro">
                  {formatRetentionLabel(chatRetentionDays, t)}
                </ScreenBadge>
                <MaterialSymbols colorRole="tertiary"
                  name={isRetentionExpanded ? 'keyboard-arrow-up' : 'keyboard-arrow-down'}
                  size="lg"
                  className=" "
                />
              </Box>
            </Box>

            <Text colorRole="tertiary" className="mt-1 text-sm  ">
              {t(activeRetentionOption.descriptionKey)}
            </Text>
          </Box>
        </Box>
      </Pressable>

      {isRetentionExpanded ? (
        <Box className="mt-3 gap-2 border-t pt-3" style={{ borderColor: colors.divider }}>
          <Text colorRole="tertiary" className="text-sm  ">
            {t('conversations.retention.description')}
          </Text>

          {CHAT_RETENTION_OPTIONS.map((option) => {
            const isActive = option.days === chatRetentionDays;

            return (
              <ScreenPressableCard
                key={option.labelKey}
                testID={`retention-option-${option.days == null ? 'forever' : option.days}`}
                onPress={() => {
                  handleChatRetentionPress(option.days);
                }}
                accessibilityLabel={t(option.labelKey)}
                accessibilityState={{ selected: isActive }}
                disabled={isGenerationBusy}
                variant="inset"
                padding="compact"
                tone={isActive ? 'accent' : 'default'}
              >
                <Box className="flex-row items-start justify-between gap-3">
                  <Box className="min-w-0 flex-1">
                    <Text colorRole={isActive ? 'accent' : 'primary'} className="text-sm font-semibold">
                      {t(option.labelKey)}
                    </Text>
                    <Text colorRole="tertiary" className="mt-1 text-xs leading-5  ">
                      {t(option.descriptionKey)}
                    </Text>
                  </Box>

                  <ScreenBadge tone={isActive ? 'success' : 'neutral'} size="micro">
                    {isActive ? t('common.active') : formatRetentionLabel(option.days, t)}
                  </ScreenBadge>
                </Box>
              </ScreenPressableCard>
            );
          })}
        </Box>
      ) : null}
    </ScreenCard>
  );

  const renderItem = useCallback<ListRenderItem<ConversationIndexItem>>(({ item }) => {
    const isActive = activeThreadId === item.id;

    return (
      <ScreenCard padding="compact">
        <Box className="flex-row items-start justify-between gap-3">
          <Pressable
            testID={`conversation-row-${item.id}`}
            onPress={() => {
              handleOpenConversation(item.id);
            }}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            accessibilityState={{ disabled: isGenerationBusy }}
            disabled={isGenerationBusy}
            className={`flex-1 ${isGenerationBusy ? 'opacity-55' : 'active:opacity-80'}`}
          >
            <Box className="flex-row items-center gap-2">
              <Text colorRole="primary"
                numberOfLines={1}
                className={composeTextRole('sectionTitle', 'flex-1')}
              >
                {item.title}
              </Text>
              {isActive ? (
                <ScreenBadge tone="success" size="micro">
                  {t('common.active')}
                </ScreenBadge>
              ) : null}
            </Box>

            <Text colorRole="tertiary" className={composeTextRole('caption', 'mt-1.5')}>
              {getConversationModelLabel(item.modelId)} • {t('chat.messageCount', { count: item.messageCount })} • <ConversationTimestamp timestamp={item.updatedAt} />
            </Text>

            {item.lastMessagePreview ? (
              <Text colorRole="primary" numberOfLines={2} className={composeTextRole('body', 'mt-2')}>
                {item.lastMessagePreview}
              </Text>
            ) : (
              <Text colorRole="secondary" className={composeTextRole('bodyMuted', 'mt-2')}>
                {t('conversations.noMessagesYet')}
              </Text>
            )}
          </Pressable>

          <Box className="flex-row items-center gap-2">
            <ScreenIconButton
              testID={`rename-conversation-${item.id}`}
              onPress={() => {
                setEditingThreadId(item.id);
                setEditingTitle(item.title);
              }}
              accessibilityLabel={`${t('conversations.renameLabel')} ${item.title}`}
              disabled={isGenerationBusy}
              iconName="edit"
            />

            <ScreenIconButton
              testID={`delete-conversation-${item.id}`}
              onPress={() => {
                handleDeleteConversation(item);
              }}
              accessibilityLabel={`${t('common.delete')} ${item.title}`}
              disabled={isGenerationBusy}
              iconName="delete-outline"
              size="compact"
              tone="danger"
              className="shrink-0 border-0"
            />
          </Box>
        </Box>
      </ScreenCard>
    );
  }, [activeThreadId, handleDeleteConversation, handleOpenConversation, isGenerationBusy, t]);

  return (
    <>
      <ScreenAndroidContentBlurTarget
        blurTargetRef={contentBlurTargetRef}
        style={{ flex: 1 }}
        testID="conversations-content-blur-target"
      >
        {!short ? (
          <HeaderBar
            testID="conversations-header"
            title={t('conversations.title')}
            subtitle={t('conversations.subtitle')}
            onBack={isGenerationBusy ? undefined : handleBack}
            backAccessibilityLabel={t('chat.headerBackAccessibilityLabel')}
            rightAccessory={(
              <HeaderCreateAction
                icon="edit-square"
                testID="start-new-chat"
                onPress={handleStartNewChat}
                label={t('conversations.newChat')}
                disabled={isGenerationBusy}
              />
            )}
          />
        ) : null}

        <ScreenContent
          className="flex-1"
          respectFloatingHeader={false}
          style={{ paddingTop: (short ? insets.top : headerInset) + 8, paddingBottom: 0 }}
        >
          <ScreenStack className="flex-1" gap="compact">
            <ScreenInlineInput
              variant="search"
              testID="conversation-search-input"
              accessibilityLabel={t('conversations.searchPlaceholder')}
              placeholder={t('conversations.searchPlaceholder')}
              value={searchQuery}
              onChangeText={text => {
                setSearchQuery(text);
                if (text) setRetentionExpanded(false);
              }}
              leadingAccessory={<MaterialSymbols colorRole="tertiary" name="search" size="sm" className=" " />}
              trailingAccessory={searchQuery.length > 0 ? (
                <ScreenIconButton
                  testID="clear-conversation-search"
                  onPress={() => {
                    setSearchQuery('');
                  }}
                  accessibilityLabel={t('common.clear')}
                  iconName="close"
                  size="compact"
                  className="border-0 bg-transparent dark:bg-transparent"
                  iconColorRole="tertiary"
                />
              ) : null}
            />

            <Box className="flex-1">
              <FlashList
                ref={listRef}
                testID="conversations-list"
                data={filteredConversations}
                keyExtractor={(item) => item.id}
                renderItem={renderItem}
                extraData={language}
                keyboardShouldPersistTaps="handled"
                maintainVisibleContentPosition={{ disabled: true }}
                contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
                ItemSeparatorComponent={() => <Box className="h-2" />}
                ListHeaderComponent={!short && !searchQuery ? (
                  <Box className="mb-2">{renderRetentionCard()}</Box>
                ) : null}
                ListEmptyComponent={(
                  <Box className="pt-4">
                    <ScreenCard padding="compact">
                      <ScreenIconTile
                        iconName={conversationIndex.length === 0 ? 'forum' : 'search'}
                        tone="accent"
                        size="lg"
                        iconSize="xl"
                        className="h-10 w-10 rounded-xl"
                      />

                      <Text colorRole="primary" className={composeTextRole('screenTitle', 'mt-3')}>
                        {conversationIndex.length === 0 ? t('conversations.emptyTitle') : t('conversations.emptySearchTitle')}
                      </Text>

                      <Text colorRole="secondary" className={composeTextRole('bodyMuted', 'mt-2')}>
                        {conversationIndex.length === 0
                          ? t('conversations.emptyDescription')
                          : t('conversations.emptySearchDescription')}
                      </Text>

                      {conversationIndex.length === 0 ? null : (
                        <Button action="secondary" size="sm" className="mt-5 self-start" onPress={() => setSearchQuery('')}>
                          <ButtonText>{t('common.clear')}</ButtonText>
                        </Button>
                      )}
                    </ScreenCard>
                  </Box>
                )}
              />
            </Box>
          </ScreenStack>
        </ScreenContent>
      </ScreenAndroidContentBlurTarget>

      <KeyboardAwareModal visible={editingThreadId !== null} animationType="fade" transparent onRequestClose={resetRenameState}>
        <ScreenModalOverlay>
          <Pressable className="flex-1" onPress={resetRenameState} />
          <ScreenSheet androidBlurTargetRef={contentBlurTargetRef}>
            <ScrollView
              testID="rename-conversation-scroll"
              style={{ flexGrow: 0, flexShrink: 1 }}
              keyboardShouldPersistTaps="handled"
            >
              <RenameHeader onClose={resetRenameState} />
              <ScreenInlineInput
                testID={editingThreadId ? `rename-input-${editingThreadId}` : 'rename-input'}
                accessibilityLabel={t('conversations.renamePlaceholder')}
                placeholder={t('conversations.renamePlaceholder')}
                value={editingTitle}
                onChangeText={setEditingTitle}
                autoFocus
                returnKeyType="done"
                blurOnSubmit
                onSubmitEditing={handleSaveRename}
              />

              <Box className="mt-4 flex-row gap-3">
                <Button action="secondary" className="flex-1" onPress={resetRenameState}>
                  <ButtonText>{t('common.cancel')}</ButtonText>
                </Button>
                <Button
                  testID={editingThreadId ? `save-rename-${editingThreadId}` : 'save-rename'}
                  className="flex-1"
                  onPress={handleSaveRename}
                >
                  <ButtonText>{t('common.save')}</ButtonText>
                </Button>
              </Box>
            </ScrollView>
          </ScreenSheet>
        </ScreenModalOverlay>
      </KeyboardAwareModal>
    </>
  );
}

export function ConversationsScreen() {
  return (
    <ScreenRoot avoidKeyboard>
      <ConversationsScreenContent />
    </ScreenRoot>
  );
}
