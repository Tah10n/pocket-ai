import React, { useState } from 'react';
import { Alert, Linking } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DocumentIndexCacheCard } from '@/components/models/DocumentIndexCacheCard';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { HeaderBar } from '@/components/ui/HeaderBar';
import { ScreenCard, ScreenContent, ScreenRoot, ScreenStack } from '@/components/ui/ScreenShell';
import { ScrollView } from '@/components/ui/scroll-view';
import { Text } from '@/components/ui/text';
import { useFeatureModels } from '@/hooks/useFeatureModels';
import { getChatSearchSetup } from '@/hooks/useChatSearchSetup';
import type { FeatureModelOption, ModelFeature } from '@/services/FeatureModelInventory';
import { DEFAULT_TTS_PROFILE_ID, RUSSIAN_TTS_PROFILE_ID } from '@/services/TtsExecutionProfiles';
import { useDownloadStore } from '@/store/downloadStore';
import { LifecycleStatus, type ModelMetadata } from '@/types/models';
import { getHuggingFaceModelUrl } from '@/utils/huggingFaceUrls';

type Controller = ReturnType<typeof useFeatureModels>;

function DetailsButton({ id, disabled }: { id: string; disabled: boolean }) {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <Button testID={`feature-details-${id}`} action="secondary" disabled={disabled}
      onPress={() => router.push({ pathname: '/model-details', params: { modelId: id } })}>
      <ButtonText>{t('models.details')}</ButtonText>
    </Button>
  );
}

function QueueControls({ item, controller }: { item: ModelMetadata; controller: Controller }) {
  const { t } = useTranslation();
  const companion = useDownloadStore(state => state.downloadOptionsByModelId[item.id]?.companionArtifactId);
  const status = item.lifecycleStatus;
  const retry = status === LifecycleStatus.FAILED || status === LifecycleStatus.PAUSED;
  const progress = Math.round(Math.max(0, Math.min(1, item.downloadProgress || 0)) * 100);
  return (
    <Box className="gap-2" testID={`feature-queue-${item.id}`}>
      <Text colorRole={status === LifecycleStatus.FAILED ? 'danger' : 'secondary'} accessibilityLiveRegion="polite">
        {t(`resources.states.${status}`)}
        {status === LifecycleStatus.DOWNLOADING && !companion ? ` · ${progress}%` : ''}
      </Text>
      {companion ? <DetailsButton id={item.id} disabled={controller.busy} /> : (
        <Box className="flex-row flex-wrap gap-2">
          {retry || status === LifecycleStatus.DOWNLOADING ? (
            <Button action="secondary" disabled={controller.busy} testID={retry ? 'feature-resume' : 'feature-pause'}
              onPress={() => controller.manageJob(item, retry ? 'resume' : 'pause')}>
              <ButtonText>{t(!retry ? 'resources.pause' : status === LifecycleStatus.FAILED ? 'models.retryDownload' : 'models.resume')}</ButtonText>
            </Button>
          ) : null}
          <Button action="secondary" testID="feature-cancel" disabled={controller.busy}
            onPress={() => controller.manageJob(item, 'cancel')}>
            <ButtonText>{t('common.cancel')}</ButtonText>
          </Button>
        </Box>
      )}
    </Box>
  );
}

function recommendedVoiceId(language?: string) {
  return language?.toLowerCase().startsWith('ru') ? RUSSIAN_TTS_PROFILE_ID : DEFAULT_TTS_PROFILE_ID;
}

function FeatureOption({ option, controller, onEnableForChat }: {
  option: FeatureModelOption;
  controller: Controller;
  onEnableForChat?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { role, source, installed, selected, complete, voice, queued, conflict } = option;
  const { busy, setupId, setupState, choose, download, cancelSetup } = controller;
  const id = voice?.id ?? role;
  const isSetup = Boolean(voice && setupId === voice.id);
  const installing = isSetup && busy;
  const aboutVoice = voice?.family === 'chatterbox' ? 'russianVoice'
    : voice?.family === 'bluemagpie' ? 'researchVoice' : voice?.family === 'neutts' ? 'syntheticVoice'
    : voice?.family === 'qwen3_tts' ? 'sampleVoice' : voice?.id === DEFAULT_TTS_PROFILE_ID ? 'recommendedVoice' : 'builtinVoice';
  const bytes = (source.size ?? 0) + (voice?.codec.bytes ?? 0);
  const size = bytes >= 1024 ** 3
    ? t('featureModels.sizeGiB', { gib: (bytes / 1024 ** 3).toLocaleString(i18n?.language, { maximumFractionDigits: 2 }) })
    : t('featureModels.size', { mib: Math.round(bytes / 1024 ** 2) });
  const canChoose = !option.needsCheck && complete && !onEnableForChat && !selected;
  const warning = voice && (voice.family === 'neutts' || voice.family === 'bluemagpie');
  const hasFailure = isSetup && setupState.errorCode;
  return (
    <ScreenCard className="gap-3" testID={`feature-model-${id}`}>
      <Box className="gap-1">
        {voice ? (
          <>
            {voice.id === recommendedVoiceId(i18n?.language) ? (
              <Text textRole="eyebrow" colorRole="accent">{t('tts.setup.title')}</Text>
            ) : null}
            <Text textRole="sectionTitle" colorRole="primary">{source.name}</Text>
          </>
        ) : (
          <>
            <Text textRole="sectionTitle" colorRole="primary">{t(`featureModels.${role}Title`)}</Text>
            <Box className="flex-row flex-wrap items-center gap-x-2">
              <Text textRole="caption" colorRole="primary" className="max-w-full">{source.name}</Text>
              <Text textRole="caption" colorRole="secondary" testID={`feature-search-size-${role}`}>{size}</Text>
            </Box>
          </>
        )}
        <Text textRole="bodyMuted" colorRole="secondary">
          {t(`featureModels.${voice ? aboutVoice : role}`)}
        </Text>
        {voice ? <Text textRole="caption" colorRole="secondary">{t('featureModels.voiceSize', { size })}</Text> : null}
        {selected && complete && (voice || !option.needsCheck) ? (
          <Text testID={`feature-selected-${role}`} colorRole="success" textRole="action" accessibilityLiveRegion="polite">
            {t('featureModels.selected')}
          </Text>
        ) : null}
      </Box>
      {warning ? (
        <Button action="secondary" size="sm" accessibilityRole="link" className="self-start max-w-full" disabled={busy}
          onPress={() => void Linking.openURL(getHuggingFaceModelUrl(voice.backbone.repository)).catch(() =>
            Alert.alert(t('models.actionFailedTitle'), t('resources.actionFailed')))}>
          <ButtonText>{t('featureModels.modelTerms')}</ButtonText>
        </Button>
      ) : null}
      {hasFailure ? (
        <Text colorRole="danger" accessibilityLiveRegion="polite">{t(`tts.setup.errors.${setupState.errorCode}`)}</Text>
      ) : null}
      {installing ? (
        <Box className="gap-2">
          <Text colorRole="secondary" accessibilityLiveRegion="polite" testID="feature-setup-progress">
            {t(`tts.setup.phases.${setupState.phase}`)} · {Math.round(setupState.progress * 100)}%
          </Text>
          <Button action="secondary" testID="feature-stop-setup" onPress={cancelSetup} disabled={setupState.phase === 'cancelling'}>
            <ButtonText>{t('tts.setup.cancel')}</ButtonText>
          </Button>
        </Box>
      ) : queued ? (
        <QueueControls item={queued} controller={controller} />
      ) : conflict ? (
        <Box className="gap-2">
          <Text colorRole="secondary">{t('featureModels.conflict')}</Text>
          <DetailsButton id={conflict.id} disabled={busy} />
        </Box>
      ) : (
        <Box className="gap-2">
          {option.needsCheck ? (
            <Text colorRole="secondary" textRole="bodyMuted">{t('featureModels.needsCheck')}</Text>
          ) : !complete ? (
            <Button testID={`feature-download-${id}`} disabled={busy || setupState.errorCode === 'cleanup_failed'}
              action={role === 'reranker' ? 'secondary' : 'primary'}
              onPress={() => download(option)}>
              <ButtonText>{t(voice ? 'featureModels.installVoice' : 'models.download')}</ButtonText>
            </Button>
          ) : onEnableForChat ? (
            <Button testID="feature-enable-chat-search" disabled={busy} onPress={onEnableForChat}>
              <ButtonText>{t('featureModels.enableForChat')}</ButtonText>
            </Button>
          ) : null}
          {canChoose || installed ? (
            <Box testID={`feature-actions-${id}`} className="flex-row flex-wrap gap-2">
              {canChoose ? (
                <Button className="grow max-w-full" testID={`feature-use-${id}`} disabled={busy}
                  onPress={() => choose(role, option)}>
                  <ButtonText className="shrink">{t(voice ? 'tts.setup.use' : 'featureModels.use')}</ButtonText>
                </Button>
              ) : null}
              {selected ? (
                <Button action="secondary" testID={`feature-clear-${role}`} disabled={busy} onPress={() => choose(role)}>
                  <ButtonText>{t('resources.unselect')}</ButtonText>
                </Button>
              ) : null}
              {installed ? <DetailsButton id={installed.id} disabled={busy} /> : null}
            </Box>
          ) : null}
        </Box>
      )}
    </ScreenCard>
  );
}

export function AuxiliaryModelsScreen({ feature }: { feature: ModelFeature }) {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const [expanded, setExpanded] = useState(false);
  const controller = useFeatureModels(feature);
  const { options, unresolved, selections, choose, busy, other, setupId } = controller;
  const speech = feature === 'speech';
  const { chatSetup } = useLocalSearchParams<{ chatSetup?: string }>();
  const [target] = useState(() => !speech && router.canGoBack() ? getChatSearchSetup(chatSetup) : undefined);
  const enableForChat = (option: FeatureModelOption) => {
    if (busy || option.role !== 'embedding' || !target) return;
    try {
      if (router.canGoBack() && target.current()) {
        if (!choose('embedding', option)) return;
        if (target.enable()) {
          router.back();
          return;
        }
      }
      Alert.alert(t('chat.retrieval.title'), t('featureModels.chatChanged'));
    } catch {
      Alert.alert(t('models.actionFailedTitle'), t('resources.actionFailed'));
    }
  };
  const visible = options.filter(item => !speech || expanded || item.selected || item.installed || item.queued
    || item.voice?.id === DEFAULT_TTS_PROFILE_ID || item.voice?.family === 'chatterbox' || item.voice?.id === setupId || item.conflict);
  if (speech) {
    const recommended = recommendedVoiceId(i18n?.language);
    // Sort only the filtered copy. Keep an installed selection easy to reach.
    const rank = (item: FeatureModelOption) => item.selected ? 0 : item.voice?.id === recommended ? 1 : 2;
    visible.sort((a, b) => rank(a) - rank(b));
  }
  const searchForChat = target && visible.find(item => item.role === 'embedding');
  const title = t(speech ? 'tts.title' : 'chat.retrieval.title');
  const speechIntro = visible.some(option => option.complete) ? 'featureModels.speechReady' : 'featureModels.speechIntro';
  return (
    <ScreenRoot>
      <HeaderBar title={title} titleLines={2} backButtonTestID="feature-models-back"
        backAccessibilityLabel={target ? t('featureModels.backToChat') : undefined}
        onBack={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/settings')} />
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
        <ScreenContent testID={`feature-models-${feature}`} topSpacing="default" style={{ paddingBottom: insets.bottom + 32 }}>
          <ScreenStack gap="loose">
            <Text colorRole="secondary" textRole="body">
              {t(speech ? speechIntro : target ? 'featureModels.chatSearchIntro' : 'featureModels.searchIntro')}
            </Text>
            {searchForChat ? <FeatureOption option={searchForChat} controller={controller}
              onEnableForChat={() => enableForChat(searchForChat)} /> : null}
            {unresolved.map(role => {
              const selection = selections[role]!;
              return (
                <ScreenCard key={role} className="gap-2" testID={`feature-unresolved-${role}`}>
                  <Text colorRole="primary" textRole="sectionTitle">{t(`resources.roles.${role}`)}</Text>
                  <Text colorRole="secondary">{selection.model?.name ?? selection.id}</Text>
                  <Text colorRole="secondary" textRole="bodyMuted">{t('featureModels.unavailable')}</Text>
                  <Box className="flex-row flex-wrap gap-2">
                    <Button action="secondary" testID={`feature-clear-${role}`} disabled={busy} onPress={() => choose(role)}>
                      <ButtonText>{t('resources.unselect')}</ButtonText>
                    </Button>
                    <DetailsButton id={selection.id} disabled={busy} />
                  </Box>
                </ScreenCard>
              );
            })}
            {visible.map(item => item === searchForChat ? null : (
              <FeatureOption key={item.source.id} option={item} controller={controller} />
            ))}
            {!speech ? <DocumentIndexCacheCard /> : null}
            {speech && visible.length < options.length ? (
              <Button action="secondary" testID="feature-more-voices" disabled={busy} onPress={() => setExpanded(true)}>
                <ButtonText>{t('featureModels.moreVoices')}</ButtonText>
              </Button>
            ) : null}
            {other.length ? (
              <ScreenCard className="gap-3">
                <Text colorRole="primary" textRole="sectionTitle">{t('featureModels.other')}</Text>
                <Text colorRole="secondary" textRole="bodyMuted">{t('featureModels.otherHint')}</Text>
                {other.map(model => (
                  <Box className="gap-2" key={model.id}>
                    <Text colorRole="primary">{model.name}</Text>
                    <DetailsButton id={model.id} disabled={busy} />
                  </Box>
                ))}
              </ScreenCard>
            ) : null}
          </ScreenStack>
        </ScreenContent>
      </ScrollView>
    </ScreenRoot>
  );
}
