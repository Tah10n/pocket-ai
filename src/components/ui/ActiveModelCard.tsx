import React from 'react';
import { useTranslation } from 'react-i18next';
import { Box } from '@/components/ui/box';
import { Text } from '@/components/ui/text';
import { useLLMEngine } from '@/hooks/useLLMEngine';
import { useModelRegistryRevision } from '@/hooks/useModelRegistryRevision';
import { registry } from '@/services/LocalStorageRegistry';
import { EngineStatus } from '@/types/models';
import { formatDeviceBytes, getModelStoredArtifactsSizeBytes, normalizePositiveByteSize } from '@/utils/modelSize';
import { MaterialSymbols } from './MaterialSymbols';
import { ScreenActionPill, ScreenCard, ScreenPressableCard } from './ScreenShell';

interface ActiveModelCardProps {
  disabled?: boolean;
  onSwapModel?: () => void;
}

export const ActiveModelCard = ({ disabled = false, onSwapModel }: ActiveModelCardProps) => {
  const { t, i18n } = useTranslation();
  const { state } = useLLMEngine();
  useModelRegistryRevision();
  const modelId = state.activeModelId;
  const isLoading = state.status === EngineStatus.INITIALIZING;

  if (!modelId) {
    const count = registry.getDownloadedChatModelsCount();
    const title = isLoading ? t('chat.warmingUp')
      : count > 0 ? t('home.activeModelStatusIdle') : t('home.activeModelEmptyTitle');
    const description = count > 0
      ? t('home.activeModelDownloadedCount', { count })
      : t('home.activeModelEmptyDescription');
    const action = count > 0 ? t('home.chooseModel') : t('home.browseModels');
    return (
      <ScreenPressableCard
        testID="active-model-card"
        accessibilityLabel={action}
        accessibilityHint={`${title}. ${description}`}
        disabled={disabled}
        onPress={onSwapModel}
        padding="compact"
      >
        <Text textRole="sectionTitle">{title}</Text>
        <Text textRole="bodyMuted" className="mt-1">{description}</Text>
        <Box className="mt-2 flex-row items-center gap-1">
          <Text textRole="action" colorRole="accent" className="min-w-0 shrink">{action}</Text>
          <MaterialSymbols name="chevron-right" colorRole="accent" size="md" />
        </Box>
      </ScreenPressableCard>
    );
  }

  const model = registry.getModel(modelId);
  const name = model?.name?.trim() || modelId.split('/').pop() || modelId;
  const author = model?.author?.trim() || (modelId.includes('/') ? modelId.split('/')[0] : '');
  const size = model && normalizePositiveByteSize(model.size) !== null
    ? t('home.activeModelStorage', { size: formatDeviceBytes(getModelStoredArtifactsSizeBytes(model), i18n?.language) })
    : t('models.sizeUnknown');
  const isReady = state.status === EngineStatus.READY;
  const status = isReady
    ? t('home.activeModelStatusReady')
    : isLoading ? t('chat.warmingUp') : t('home.activeModelStatusIdle');

  return (
    <ScreenCard padding="compact">
      <Text textRole="screenTitle">{name}</Text>
      <Text textRole="bodyMuted" className="mt-1">{author ? `${author} · ${size}` : size}</Text>
      <Box className="mt-2 flex-row flex-wrap items-center justify-between gap-2">
        <Text
          textRole="action"
          colorRole={isReady ? 'success' : isLoading ? 'statusWarning' : 'secondary'}
          accessibilityLiveRegion="polite"
        >
          {status}
        </Text>
        <ScreenActionPill
          testID="active-model-card"
          accessibilityLabel={t('home.swapModel')}
          disabled={disabled}
          onPress={onSwapModel}
          tone="soft"
          size="md"
          hitSlop={6}
          className="max-w-full"
        >
          <Text textRole="action" colorRole="softAction" className="min-w-0 shrink text-center">
            {t('home.swapModel')}
          </Text>
        </ScreenActionPill>
      </Box>
    </ScreenCard>
  );
};
