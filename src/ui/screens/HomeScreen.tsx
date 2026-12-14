import React, { useEffect } from 'react';
import { Alert } from 'react-native';
import { ScrollView } from '@/components/ui/scroll-view';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { useRouter } from 'expo-router';
import { HeaderBar } from '@/components/ui/HeaderBar';
import { ScreenActionPill, ScreenBanner, ScreenContent, ScreenRoot, ScreenStack } from '@/components/ui/ScreenShell';
import { ActiveModelCard } from '@/components/ui/ActiveModelCard';
import { RecentConversationsList } from '@/components/ui/RecentConversationsList';
import { MaterialSymbols } from '@/components/ui/MaterialSymbols';
import { useTranslation } from 'react-i18next';
import { useChatSession } from '../../hooks/useChatSession';
import { ConversationIndexItem } from '../../types/chat';
import { useLLMEngine } from '@/hooks/useLLMEngine';
import { useModelRegistryRevision } from '@/hooks/useModelRegistryRevision';
import { registry } from '@/services/LocalStorageRegistry';
import { performanceMonitor } from '@/services/PerformanceMonitor';
import { getReportedErrorMessage } from '../../services/AppError';
import { createModelsCatalogRoute } from '@/store/modelsCatalogTabs';
import { useBootstrapStore } from '@/store/bootstrapStore';
import { useTabListInsets } from '../../hooks/useTabBarContentInset';
import { screenLayoutMetrics } from '../../utils/themeTokens';

let hasMarkedFirstUsableScreen = false;

const HomeScreenContent = () => {
  const { t } = useTranslation();
  const router = useRouter();
  const {
    deleteThread,
    isGenerating,
    isPreparingDocuments,
    isStoppingGeneration,
    openThread,
    startNewChat,
  } = useChatSession();
  const isGenerationBusy = isGenerating || isStoppingGeneration || isPreparingDocuments;
  const { state: engineState } = useLLMEngine();
  const { paddingTop: headerInset, paddingBottom, marginBottom } = useTabListInsets();
  const floatingBannerTopStyle = headerInset > 0 ? { marginTop: headerInset + 8 } : undefined;
  useModelRegistryRevision();
  const bootstrapBackgroundState = useBootstrapStore((state) => state.backgroundState);
  const bootstrapBackgroundError = useBootstrapStore((state) => state.backgroundError);

  useEffect(() => {
    if (!hasMarkedFirstUsableScreen) {
      hasMarkedFirstUsableScreen = true;
      performanceMonitor.mark('startup.firstUsableScreen');
    }
  }, []);

  const handleOpenModelPicker = () => {
    if (!engineState.activeModelId) {
      const hasDownloadedModels = registry.getDownloadedChatModelsCount() > 0;
      router.navigate(createModelsCatalogRoute(hasDownloadedModels ? 'downloaded' : 'all'));
      return;
    }

    router.navigate('/(tabs)/models');
  };

  const handleOpenConversation = (conversation: ConversationIndexItem) => {
    try {
      openThread(conversation.id);
      router.navigate('/(tabs)/chat');
    } catch (error: any) {
      Alert.alert(
        t('home.openConversationErrorTitle'),
        getReportedErrorMessage('HomeScreen.handleOpenConversation', error, t),
      );
    }
  };

  const handleDeleteConversation = (conversation: ConversationIndexItem) => {
    Alert.alert(
      t('home.deleteConversationTitle'),
      t('home.deleteConversationMessage', { title: conversation.title }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: () => {
            try {
              deleteThread(conversation.id);
            } catch (error: any) {
              Alert.alert(
                t('home.deleteConversationErrorTitle'),
                getReportedErrorMessage('HomeScreen.handleDeleteConversation', error, t),
              );
            }
          },
        },
      ],
    );
  };

  const handleStartNewChat = () => {
    try {
      startNewChat();
      router.navigate('/(tabs)/chat');
    } catch (error: any) {
      Alert.alert(
        t('conversations.startNewChatErrorTitle'),
        getReportedErrorMessage('HomeScreen.handleStartNewChat', error, t),
      );
    }
  };

  return (
    <>
      <HeaderBar testID="home-header" title="Pocket AI" showBrand />

      {bootstrapBackgroundState === 'running' ? (
        <ScreenBanner className="mx-4 mt-2 flex-row items-center gap-2 py-2" tone="neutral" style={floatingBannerTopStyle}>
          <Spinner size="small" />
          <Text colorRole="secondary" className="text-sm  ">
            {t('home.initializing')}
          </Text>
        </ScreenBanner>
      ) : null}

      {bootstrapBackgroundState === 'error' ? (
        <ScreenBanner className="mx-4 mt-2" tone="error" style={floatingBannerTopStyle}>
          <Text colorRole="danger" className="text-sm font-semibold  ">
            {t('home.initializationFailedTitle')}
          </Text>
          <Text colorRole="danger" className="mt-1 text-sm  ">
            {t('home.initializationFailedMessage')}
          </Text>
          {__DEV__ && bootstrapBackgroundError ? (
            <Text colorRole="danger" className="mt-2 text-xs  ">{bootstrapBackgroundError}</Text>
          ) : null}
        </ScreenBanner>
      ) : null}

      <ScreenContent testID="home-screen-content" className="flex-1" respectFloatingHeader={false} style={{ paddingBottom: 0 }}>
        <ScrollView
          testID="home-scroll-view"
          className="flex-1"
          style={{ marginBottom }}
          contentContainerStyle={{
            paddingTop: headerInset,
            paddingBottom: screenLayoutMetrics.contentBottomInset + paddingBottom,
          }}
          showsVerticalScrollIndicator={false}
        >
          <ScreenStack className="pt-3" gap="loose">
            <ActiveModelCard disabled={isGenerationBusy} onSwapModel={handleOpenModelPicker} />

            <ScreenActionPill
              onPress={handleStartNewChat}
              accessibilityRole="button"
              accessibilityLabel={t('home.newChat')}
              disabled={isGenerationBusy}
              tone="primary"
              size="lg"
              className="w-full gap-3"
            >
              <MaterialSymbols name="add-comment" size="xl" colorRole="onAccent" />
              <Text colorRole="onAccent" className="text-base font-bold">{t('home.newChat')}</Text>
            </ScreenActionPill>

            <RecentConversationsList
              disabled={isGenerationBusy}
              onOpenConversation={handleOpenConversation}
              onDeleteConversation={handleDeleteConversation}
              onViewAllConversations={() => router.push('/conversations')}
            />
          </ScreenStack>
        </ScrollView>
      </ScreenContent>
    </>
  );
};

export const HomeScreen = () => (
  <ScreenRoot>
    <HomeScreenContent />
  </ScreenRoot>
);
