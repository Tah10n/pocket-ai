import React from 'react';
import { useTranslation } from 'react-i18next';
import { ModelAccessState, LifecycleStatus, type ModelMetadata } from '../../types/models';
import { useDownloadStore } from '../../store/downloadStore';
import { selectModelProjectorLifecycleState, type ModelProjectorLifecycleStatus } from '../../store/modelsStore';
import { Box } from './box';
import { ProgressBar } from './ProgressBar';
import { joinClassNames, ScreenActionPill, ScreenIconButton, ScreenIconTile, ScreenSurface } from './ScreenShell';
import type { SemanticForegroundRole } from '../../design-system/themes/foreground';
import { MaterialSymbols, type MaterialSymbolName } from './MaterialSymbols';
import { Text } from './text';
import { getSelectedMtpDraftArtifact } from '../../utils/modelSpeculativeDecoding';
import { isChatCatalogModel } from '../../utils/modelDiscovery';
import { shouldDownloadProjectorOnSelection } from '../../utils/modelProjectors';

type ModelSpeculativeDraftDownloadStatus = 'queued' | 'downloading' | 'paused' | 'verifying';

function getLifecycleColorRole(tone: 'neutral' | 'primary' | 'accent' | 'info' | 'success' | 'warning' | 'error'): SemanticForegroundRole {
  if (tone === 'primary' || tone === 'accent') return 'accent';
  if (tone === 'error') return 'danger';
  if (tone === 'neutral') return 'primary';
  return tone;
}

interface ModelLifecycleActionRowProps {
  model: ModelMetadata;
  onDownload: (model: ModelMetadata) => void;
  onConfigureToken: () => void;
  onOpenModelPage: (modelId: string) => void;
  onLoad: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onUnload: () => void;
  onDelete: (id: string) => void;
  onCancel: (id: string) => void;
  onChat: () => void;
  className?: string;
  pillClassName?: string;
}

function ActionPill({
  label,
  onPress,
  tone = 'soft',
  testID,
  className,
}: {
  label: string;
  onPress: () => void;
  tone?: 'primary' | 'soft';
  testID?: string;
  className?: string;
}) {
  return (
    <ScreenActionPill
      testID={testID}
      onPress={onPress}
      accessibilityLabel={label}
      tone={tone}
      size="md"
      hitSlop={{ top: 4, bottom: 4 }}
      className={className ?? 'min-w-0 basis-0 flex-1'}
    >
      <Text
        colorRole={tone === 'primary' ? 'onAccent' : 'softAction'}
        className="min-w-0 shrink text-center text-sm font-semibold"
      >
        {label}
      </Text>
    </ScreenActionPill>
  );
}

export function isModelDownloading(model: Pick<ModelMetadata, 'lifecycleStatus'> | null | undefined): boolean {
  return model?.lifecycleStatus === LifecycleStatus.DOWNLOADING
    || model?.lifecycleStatus === LifecycleStatus.QUEUED
    || model?.lifecycleStatus === LifecycleStatus.VERIFYING;
}

function getProjectorDownloadAction(model: ModelMetadata): { labelKey: string; testID: string } | null {
  if (
    model.lifecycleStatus !== LifecycleStatus.DOWNLOADED
    && model.lifecycleStatus !== LifecycleStatus.ACTIVE
  ) {
    return null;
  }

  const projectorState = selectModelProjectorLifecycleState(model);
  if (!projectorState.selectedProjector) {
    return null;
  }

  if (projectorState.status === 'available') {
    return {
      labelKey: 'models.multimodal.downloadProjector',
      testID: `model-projector-download-${model.id}`,
    };
  }

  if (projectorState.status === 'failed') {
    return {
      labelKey: 'models.multimodal.retryProjectorDownload',
      testID: `model-projector-retry-${model.id}`,
    };
  }

  if (projectorState.status === 'paused') {
    return {
      labelKey: 'models.multimodal.resumeProjectorDownload',
      testID: `model-projector-resume-${model.id}`,
    };
  }

  return null;
}

export function ModelDownloadProgress({
  density = 'comfortable',
  model,
  className,
}: {
  density?: 'compact' | 'comfortable';
  model: ModelMetadata;
  className?: string;
}) {
  if (
    !isModelDownloading(model)
    && model.lifecycleStatus !== LifecycleStatus.PAUSED
    && model.lifecycleStatus !== LifecycleStatus.FAILED
  ) {
    return null;
  }

  return (
    <ModelDownloadProgressInner
      model={model}
      density={density}
      className={className}
    />
  );
}

function ModelDownloadProgressInner({
  model,
  density,
  className,
}: {
  model: ModelMetadata;
  density: 'compact' | 'comfortable';
  className?: string;
}) {
  const { t } = useTranslation();
  const queuedModel = useDownloadStore((state) => state.queue.find((queuedItem) => queuedItem.id === model.id));
  const displayModel = queuedModel ?? model;
  const lifecycleStatus = displayModel.lifecycleStatus;
  const projectorState = selectModelProjectorLifecycleState(displayModel);
  const projectorDownloadStatus = projectorState.status === 'queued'
    || projectorState.status === 'downloading'
    || projectorState.status === 'paused'
    ? projectorState.status
    : undefined;
  const hasCompletedBaseProgress = typeof displayModel.downloadProgress === 'number'
    && displayModel.downloadProgress >= 1;
  const shouldShowProjectorProgress = Boolean(projectorDownloadStatus && hasCompletedBaseProgress);
  const speculativeDraft = getSelectedMtpDraftArtifact(displayModel);
  const speculativeDraftDownloadStatus: ModelSpeculativeDraftDownloadStatus | undefined = (() => {
    if (speculativeDraft?.installState === 'queued') {
      return lifecycleStatus === LifecycleStatus.PAUSED ? 'paused' : 'queued';
    }
    if (speculativeDraft?.installState === 'downloading' || speculativeDraft?.installState === 'verifying') {
      return speculativeDraft.installState;
    }
    return undefined;
  })();
  const shouldShowSpeculativeDraftProgress = Boolean(
    !shouldShowProjectorProgress
    && speculativeDraftDownloadStatus
    && hasCompletedBaseProgress,
  );
  const projectorDownloadProgress = projectorState.isDownloading
    ? projectorState.selectedProjector?.downloadProgress
    : undefined;
  const downloadProgress = shouldShowProjectorProgress
    ? (typeof projectorDownloadProgress === 'number' ? projectorDownloadProgress : 0)
    : shouldShowSpeculativeDraftProgress
      ? (typeof speculativeDraft?.downloadProgress === 'number' ? speculativeDraft.downloadProgress : 0)
      : displayModel.downloadProgress;

  const rawProgressPercent = Number.isFinite(downloadProgress)
    ? Math.round(downloadProgress * 100)
    : 0;
  const progressPercent = Math.max(0, Math.min(100, rawProgressPercent));
  const progressPresentation = getDownloadProgressPresentation(
    lifecycleStatus,
    t,
    shouldShowProjectorProgress ? projectorDownloadStatus : undefined,
    shouldShowSpeculativeDraftProgress ? speculativeDraftDownloadStatus : undefined,
  );
  const progressTone = progressPresentation.progressTone === 'primary' ? 'accent' : progressPresentation.progressTone;
  const progressColorRole = getLifecycleColorRole(progressTone);
  const isCompact = density === 'compact';

  return (
    <ScreenSurface
      testID={`model-download-progress-${model.id}`}
      tone={progressTone}
      withControlTint
      className={joinClassNames(
        'rounded-2xl',
        isCompact ? 'px-2.5 py-2' : 'px-3 py-2.5',
        className,
      )}
    >
      <Box className={joinClassNames('flex-row items-center justify-between gap-3', isCompact ? 'mb-1.5' : 'mb-2')}>
        <Box className={joinClassNames('min-w-0 flex-1 flex-row items-center', isCompact ? 'gap-1.5' : 'gap-2')}>
          <ScreenIconTile
            iconName={progressPresentation.iconName}
            tone={progressTone}
            iconSize="sm"
            size="sm"
            className={isCompact ? 'h-7 w-7 rounded-full' : 'h-8 w-8 rounded-full'}
          >
            <MaterialSymbols name={progressPresentation.iconName} size="sm" colorRole={progressColorRole} />
          </ScreenIconTile>
          <Text colorRole={progressColorRole} className="min-w-0 flex-1 text-xs font-semibold uppercase tracking-wide">
            {progressPresentation.label}
          </Text>
        </Box>

        <ScreenSurface material={{ role: 'control', variant: 'inline', tone: progressTone }} shape="full" className={isCompact ? 'px-2 py-0.5' : 'px-2.5 py-1'}>
          <Text colorRole={progressColorRole} className="text-xs font-bold">{progressPercent}%</Text>
        </ScreenSurface>
      </Box>
      <ProgressBar
        testID={`model-download-progress-track-${model.id}`}
        fillTestID={`model-download-progress-fill-${model.id}`}
        valuePercent={progressPercent}
        size={isCompact ? 'md' : 'lg'}
        tone={progressPresentation.progressTone}
        fillTone="primary"
        variant="framed"
      />
    </ScreenSurface>
  );
}

function getDownloadProgressPresentation(
  lifecycleStatus: LifecycleStatus,
  t: (key: string) => string,
  projectorDownloadStatus?: Extract<ModelProjectorLifecycleStatus, 'queued' | 'downloading' | 'paused'>,
  speculativeDraftDownloadStatus?: ModelSpeculativeDraftDownloadStatus,
): {
  iconName: MaterialSymbolName;
  label: string;
  progressTone: 'neutral' | 'primary' | 'success' | 'warning' | 'error';
} {
  if (projectorDownloadStatus) {
    const labelKey = projectorDownloadStatus === 'queued'
      ? 'models.multimodal.projectorQueued'
      : projectorDownloadStatus === 'paused'
        ? 'models.multimodal.projectorPaused'
        : 'models.multimodal.projectorDownloading';

    return {
      iconName: projectorDownloadStatus === 'paused' ? 'pause-circle-outline' : 'download',
      label: t(labelKey),
      progressTone: projectorDownloadStatus === 'paused' ? 'warning' : 'primary',
    };
  }

  if (speculativeDraftDownloadStatus) {
    const labelKey = speculativeDraftDownloadStatus === 'queued'
      ? 'models.mtp.draftQueued'
      : speculativeDraftDownloadStatus === 'paused'
        ? 'models.mtp.draftPaused'
        : speculativeDraftDownloadStatus === 'verifying'
          ? 'models.mtp.draftVerifying'
          : 'models.mtp.draftDownloading';

    return {
      iconName: speculativeDraftDownloadStatus === 'paused'
        ? 'pause-circle-outline'
        : speculativeDraftDownloadStatus === 'verifying'
          ? 'check-circle'
          : 'download',
      label: t(labelKey),
      progressTone: speculativeDraftDownloadStatus === 'paused'
        ? 'warning'
        : speculativeDraftDownloadStatus === 'verifying'
          ? 'success'
          : 'primary',
    };
  }

  if (lifecycleStatus === LifecycleStatus.FAILED) {
    return {
      iconName: 'error-outline',
      label: t('models.downloadFailed'),
      progressTone: 'error',
    };
  }

  if (lifecycleStatus === LifecycleStatus.VERIFYING) {
    return {
      iconName: 'check-circle',
      label: t('models.verifying'),
      progressTone: 'success',
    };
  }

  if (lifecycleStatus === LifecycleStatus.PAUSED) {
    return {
      iconName: 'pause-circle-outline',
      label: t('models.paused'),
      progressTone: 'warning',
    };
  }

  if (lifecycleStatus === LifecycleStatus.QUEUED) {
    return {
      iconName: 'schedule',
      label: t('models.statusQueued'),
      progressTone: 'primary',
    };
  }

  return {
    iconName: 'download',
    label: t('models.downloading'),
    progressTone: 'primary',
  };
}

function getProjectorStatusPresentation(
  status: ModelProjectorLifecycleStatus,
): {
  titleKey: string;
  descriptionKey?: string;
  iconName: MaterialSymbolName;
  tone: 'neutral' | 'primary' | 'success' | 'warning' | 'error' | 'info';
} {
  if (status === 'downloaded' || status === 'active') {
    return {
      titleKey: 'models.multimodal.projectorStatusReadyTitle',
      descriptionKey: status === 'downloaded' ? 'models.multimodal.projectorStatusReadyDescription' : undefined,
      iconName: 'check-circle',
      tone: 'success',
    };
  }

  if (status === 'ambiguous') {
    return {
      titleKey: 'models.multimodal.projectorStatusAmbiguousTitle',
      descriptionKey: 'models.multimodal.projectorStatusAmbiguousDescription',
      iconName: 'extension',
      tone: 'info',
    };
  }

  if (status === 'available') {
    return {
      titleKey: 'models.multimodal.projectorStatusAvailableTitle',
      iconName: 'extension',
      tone: 'info',
    };
  }

  if (status === 'queued') {
    return {
      titleKey: 'models.multimodal.projectorStatusQueuedTitle',
      iconName: 'schedule',
      tone: 'info',
    };
  }

  if (status === 'paused') {
    return {
      titleKey: 'models.multimodal.projectorStatusPausedTitle',
      iconName: 'pause-circle-outline',
      tone: 'warning',
    };
  }

  if (status === 'downloading') {
    return {
      titleKey: 'models.multimodal.projectorStatusDownloadingTitle',
      iconName: 'download',
      tone: 'info',
    };
  }

  if (status === 'failed') {
    return {
      titleKey: 'models.multimodal.projectorStatusFailedTitle',
      descriptionKey: 'models.multimodal.projectorStatusFailedDescription',
      iconName: 'error-outline',
      tone: 'error',
    };
  }

  return {
    titleKey: 'models.multimodal.projectorStatusMissingTitle',
    descriptionKey: 'models.multimodal.projectorStatusMissingDescription',
    iconName: 'extension',
    tone: 'warning',
  };
}

export function ModelProjectorStatus({
  model,
  onChooseProjector,
  className,
}: {
  model: ModelMetadata;
  onChooseProjector?: (model: ModelMetadata) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const projectorState = selectModelProjectorLifecycleState(model);

  if (projectorState.status === 'text_only') {
    return null;
  }

  const presentation = getProjectorStatusPresentation(projectorState.status);
  const colorRole = getLifecycleColorRole(presentation.tone);
  const { vision, audio } = projectorState.nativeSupport;
  const media = vision && audio
    ? t('models.multimodal.projectorMediaBoth')
    : t(vision ? 'models.multimodal.projectorMediaImages' : 'models.multimodal.projectorMediaAudio');
  // A choice on an installed model can initiate a download. Only offer changes
  // while choosing files for a model that has not been queued yet.
  const canChangeChoice = model.lifecycleStatus === LifecycleStatus.AVAILABLE
    && projectorState.status === 'available'
    && projectorState.candidates.length > 1;
  const choiceLabel = canChangeChoice
    ? 'models.multimodal.changeProjectorAction'
    : projectorState.candidates.some(file => shouldDownloadProjectorOnSelection(model, file))
      ? 'models.multimodal.chooseAndDownloadProjector'
      : 'models.multimodal.chooseProjectorAction';

  return (
    <ScreenSurface
      testID={`model-projector-status-${model.id}`}
      tone={presentation.tone}
      withControlTint
      className={joinClassNames('px-3 py-2.5', className)}
    >
      <Box className="flex-row items-start gap-3">
        <ScreenIconTile
          iconName={presentation.iconName}
          tone={presentation.tone}
          iconSize="sm"
          size="sm"
          className="h-8 w-8 rounded-full"
        >
          <MaterialSymbols name={presentation.iconName} size="sm" colorRole={colorRole} />
        </ScreenIconTile>
        <Box className="min-w-0 flex-1">
          <Text colorRole={colorRole} className="text-sm font-semibold">
            {t(presentation.titleKey, { media })}
          </Text>
          {presentation.descriptionKey ? (
            <Text colorRole="secondary" className="mt-1 text-xs leading-5">
              {t(presentation.descriptionKey)}
            </Text>
          ) : null}
          {canChangeChoice && projectorState.selectedProjector ? (
            <Text colorRole="secondary" className="mt-1 text-xs leading-5" numberOfLines={1} ellipsizeMode="middle">
              {projectorState.selectedProjector.fileName}
            </Text>
          ) : null}
        </Box>
      </Box>
      {(projectorState.shouldPromptForChoice || canChangeChoice) && onChooseProjector ? (
        <Box className="mt-3">
          <ActionPill
            label={t(choiceLabel)}
            tone="primary"
            onPress={() => onChooseProjector(model)}
            className="self-start"
            testID={`model-projector-choice-${model.id}`}
          />
        </Box>
      ) : null}
    </ScreenSurface>
  );
}

export function ModelLifecycleActionRow({
  model,
  onDownload,
  onConfigureToken,
  onOpenModelPage,
  onLoad,
  onOpenSettings,
  onUnload,
  onDelete,
  onCancel,
  onChat,
  className,
  pillClassName,
}: ModelLifecycleActionRowProps) {
  const { t } = useTranslation();
  const canChat = isChatCatalogModel(model);
  const active = model.lifecycleStatus === LifecycleStatus.ACTIVE;
  const installed = active || model.lifecycleStatus === LifecycleStatus.DOWNLOADED;
  const projectorDownloadAction = canChat ? getProjectorDownloadAction(model) : null;

  return (
    <Box className={className ?? 'flex-row items-center gap-2'}>
      {model.lifecycleStatus === LifecycleStatus.AVAILABLE ? (
        model.accessState === ModelAccessState.AUTH_REQUIRED ? (
          <ActionPill label={t('models.setToken')} tone="primary" onPress={onConfigureToken} className={pillClassName} />
        ) : model.accessState === ModelAccessState.ACCESS_DENIED ? (
          <ActionPill
            label={t('models.openOnHuggingFace')}
            tone="primary"
            onPress={() => onOpenModelPage(model.id)}
            className={pillClassName}
          />
        ) : (
          <ActionPill
            label={t('models.download')}
            tone="primary"
            onPress={() => onDownload(model)}
            className={pillClassName}
          />
        )
      ) : null}

      {model.lifecycleStatus === LifecycleStatus.FAILED ? (
        <ActionPill
          label={t('models.retryDownload')}
          tone="primary"
          onPress={() => onDownload(model)}
          className={pillClassName}
        />
      ) : null}

      {model.lifecycleStatus === LifecycleStatus.PAUSED ? (
        <ActionPill
          label={t('models.resume')}
          tone="primary"
          onPress={() => onDownload(model)}
          className={pillClassName}
        />
      ) : null}

      {isModelDownloading(model)
      || model.lifecycleStatus === LifecycleStatus.PAUSED
      || model.lifecycleStatus === LifecycleStatus.FAILED ? (
        <ActionPill
          label={t('models.cancel')}
          onPress={() => onCancel(model.id)}
          className={pillClassName}
        />
      ) : null}

      {installed && canChat ? (
        <>
          <ActionPill
            label={t(active ? 'models.chat' : 'models.load')}
            tone="primary"
            onPress={active ? onChat : () => onLoad(model.id)}
            className={pillClassName}
          />
          <ActionPill
            testID={`settings-${model.id}`}
            label={t('models.settings')}
            onPress={() => onOpenSettings(model.id)}
            className={pillClassName}
          />
        </>
      ) : null}

      {projectorDownloadAction ? (
        <ActionPill
          testID={projectorDownloadAction.testID}
          label={t(projectorDownloadAction.labelKey)}
          onPress={() => onDownload(model)}
          className={pillClassName}
        />
      ) : null}

      {model.lifecycleStatus === LifecycleStatus.DOWNLOADED && !canChat ? (
        <ActionPill
          label={t('models.openOnHuggingFace')}
          onPress={() => onOpenModelPage(model.id)}
          className={pillClassName}
        />
      ) : null}

      {active ? (
        <ActionPill
          label={t('models.unload')}
          onPress={onUnload}
          className={pillClassName}
        />
      ) : null}

      {installed ? (
        <ScreenIconButton
          onPress={() => onDelete(model.id)}
          accessibilityLabel={t('common.delete')}
          iconName="delete-outline"
          size="compact"
          tone="danger"
          className="shrink-0 border-0"
        />
      ) : null}
    </Box>
  );
}
