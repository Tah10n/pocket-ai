import React, { useCallback, useMemo, useRef, useState } from 'react';
import type { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import {
  DetailValueCard,
  ModelDetailsHeroCard,
  ModelDetailsMetadataSection,
  ModelDetailsTagsSection,
  ModelDetailsUnavailableState,
  SectionCard,
} from '@/components/model-details';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { HeaderBar } from '@/components/ui/HeaderBar';
import {
  isModelDownloading,
  ModelDownloadProgress,
  ModelLifecycleActionRow,
  ModelProjectorStatus,
} from '@/components/ui/ModelLifecycleControls';
import { MaterialSymbols } from '@/components/ui/MaterialSymbols';
import { useKeyboardViewportMode } from '@/components/ui/ModalKeyboardBoundary';
import { ErrorReportSheet } from '@/components/ui/ErrorReportSheet';
import { ModelVariantPickerSheet } from '@/components/ui/ModelVariantPickerSheet';
import { ProjectorChoiceSheet } from '@/components/ui/ProjectorChoiceSheet';
import { MODEL_WARMUP_BANNER_RESERVED_HEIGHT, ModelWarmupBanner } from '@/components/ui/ModelWarmupBanner';
import { ModelParametersSheet } from '@/components/ui/ModelParametersSheet';
import { ScreenAndroidContentBlurTarget, ScreenBadge, ScreenCard, ScreenContent, ScreenRoot, ScreenStack } from '@/components/ui/ScreenShell';
import { ScrollView } from '@/components/ui/scroll-view';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { ValueSelectorRow } from '@/components/ui/ValueSelectorRow';
import { useModelDetailsController } from '@/hooks/useModelDetailsController';
import { EngineStatus, LifecycleStatus, ModelAccessState } from '@/types/models';
import {
  getModelAudioCapabilityBadgePresentation,
  getModelVisionCapabilityBadgePresentation,
} from '@/utils/modelCapabilities';
import { getVariantMemoryBadgePresentation } from '@/utils/modelMemoryBadgePresentation';
import { isChatCatalogModel } from '@/utils/modelDiscovery';
import { getModelDisplayTitle } from '@/utils/modelLabel';
import {
  formatModelFileSize,
  formatModelSizeBreakdown,
  getModelDisplayArtifactSizeBytes,
  getModelDisplayFileSizeBytes,
  getModelDisplayProjectorCandidates,
  getModelDisplaySelectedProjectorId,
} from '@/utils/modelSize';
import {
  formatModelDetailsDescription,
  getModelDetailsTagTone,
} from '@/utils/modelDetailsPresentation';
import { canSelectModelVariant, getActiveModelVariant } from '@/utils/modelVariants';
import {
  getConfiguredMtpDraftArtifact,
  resolveEffectiveSpeculativeDecoding,
} from '@/utils/modelSpeculativeDecoding';
import { selectModelProjectorLifecycleState } from '@/store/modelsStore';
import { ModelResourcesSection } from '@/components/model-details/ModelResourcesSection';

// Android scrolls the focused field to the very edge of the visible viewport.
// Leave room for its outline when the keyboard is docked, including in split screen.
function ModelDetailsScroll({ children }: { children: React.ReactNode }) {
  const mode = useKeyboardViewportMode();
  return (
    <ScrollView
      testID="model-details-scroll"
      className="flex-1"
      keyboardShouldPersistTaps="handled"
      style={{ marginBottom: mode === 'normal' ? 0 : 8 }}
    >
      {children}
    </ScrollView>
  );
}

export function ModelDetailsScreen() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const params = useLocalSearchParams<{ modelId?: string; variantId?: string; catalog?: string }>();
  const modelId = typeof params.modelId === 'string' ? params.modelId : '';
  const variantId = typeof params.variantId === 'string' ? params.variantId : undefined;
  const {
    accessBadge,
    cancelDownload,
    displayModel,
    engineState,
    errorReportSheetProps,
    errorMessage,
    dismissEngineError,
    handleChat,
    handleDelete,
    handleDownload,
    handleLoad,
    handleOpenModelPage,
    handleOpenTokenSettings,
    handleSelectProjector,
    handleSelectVariant,
    handleUnload,
    heroMetrics,
    isProjectorChoiceVisible,
    loading,
    metadataMetrics,
    modelParametersSheetProps,
    openModelParameters,
    openProjectorChoice,
    projectorChoiceModel,
    projectorDownloadRequested,
    closeProjectorChoice,
    reportEngineError,
  } = useModelDetailsController(modelId, variantId, params.catalog === 'chat');
  const modelDescription = useMemo(
    () => formatModelDetailsDescription(displayModel?.description),
    [displayModel?.description],
  );
  const warmupContentBlurTargetRef = useRef<View | null>(null);
  const [isVariantPickerVisible, setVariantPickerVisible] = useState(false);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/models');
  }, [router]);

  const openOnHuggingFaceButton = modelId ? (
    <Button action="softPrimary" onPress={() => { void handleOpenModelPage(modelId); }}>
      <MaterialSymbols colorRole="accent" name="open-in-new" size={18} className=" " />
      <ButtonText>
        {t('models.openOnHuggingFace')}
      </ButtonText>
    </Button>
  ) : null;

  const metadataItems = metadataMetrics.map((item) => ({
    ...item,
    tone: 'neutral' as const,
    compact: true,
  }));

  const tagChips = displayModel?.tags?.slice(0, 16).map((tag) => ({
    key: tag,
    label: tag,
    tone: getModelDetailsTagTone(tag, displayModel.datasets),
    size: 'default' as const,
    className: 'max-w-full',
  })) ?? [];
  const activeVariant = displayModel ? getActiveModelVariant(displayModel) : undefined;
  const canChat = Boolean(displayModel && isChatCatalogModel(displayModel));
  const detailsProjectorCandidates = displayModel
    ? getModelDisplayProjectorCandidates(displayModel)
    : undefined;
  const detailsSelectedProjectorId = displayModel
    ? getModelDisplaySelectedProjectorId(displayModel, detailsProjectorCandidates)
    : undefined;
  const detailsPresentationModel = displayModel
    ? {
        ...displayModel,
        chatModalities: activeVariant?.chatModalities ?? displayModel.chatModalities,
        artifactRole: activeVariant?.artifactRole ?? displayModel.artifactRole,
        visionSource: activeVariant?.visionSource ?? displayModel.visionSource,
        visionConfidence: activeVariant?.visionConfidence ?? displayModel.visionConfidence,
        projectorCandidates: detailsProjectorCandidates,
        selectedProjectorId: detailsSelectedProjectorId,
      }
    : null;
  const detailsMemoryBadge = displayModel && canChat
    ? getVariantMemoryBadgePresentation(displayModel, activeVariant, { useModelFallback: true })
    : null;
  const detailsMemoryDecision = activeVariant?.ramFit ?? displayModel?.memoryFitDecision;
  const fileSize = displayModel ? getModelDisplayFileSizeBytes(displayModel, activeVariant) : null;
  const detailsDisplaySize = displayModel
    ? getModelDisplayArtifactSizeBytes(
      displayModel,
      fileSize,
      detailsProjectorCandidates,
      detailsSelectedProjectorId,
    )
    : null;
  const shouldShowDetailsMemoryBadge = detailsMemoryBadge !== null && (
    detailsMemoryBadge.tone !== 'neutral'
    || (detailsMemoryDecision === 'unknown' && detailsDisplaySize !== null)
  );
  const detailsQuantizationLabel = activeVariant?.quantizationLabel ?? displayModel?.gguf?.sizeLabel?.trim();
  const { fileLabel, combinedLabel } = formatModelSizeBreakdown(
    fileSize,
    detailsDisplaySize,
    t('models.sizeUnknown'),
    i18n?.language,
  );
  const variantSelectorValue = detailsQuantizationLabel
    ? `${detailsQuantizationLabel} - ${fileLabel}`
    : null;
  const shouldShowStandaloneDetailsMemoryBadge = !variantSelectorValue && shouldShowDetailsMemoryBadge;
  const detailsVisionBadge = detailsPresentationModel ? getModelVisionCapabilityBadgePresentation(detailsPresentationModel) : null;
  const detailsAudioBadge = detailsPresentationModel ? getModelAudioCapabilityBadgePresentation(detailsPresentationModel) : null;
  const detailsProjectorLifecycle = detailsPresentationModel && canChat
    ? selectModelProjectorLifecycleState(detailsPresentationModel)
    : null;
  const shouldShowProjectorStatus = detailsProjectorLifecycle !== null && detailsProjectorLifecycle.status !== 'text_only';
  const speculativeDecoding = displayModel && canChat
    ? resolveEffectiveSpeculativeDecoding(displayModel)
    : undefined;
  const speculativeDraftArtifact = displayModel
    ? getConfiguredMtpDraftArtifact(displayModel)
    : undefined;
  const isSpeculativeDraftBusy = speculativeDraftArtifact?.installState === 'queued'
    || speculativeDraftArtifact?.installState === 'downloading'
    || speculativeDraftArtifact?.installState === 'verifying';
  const isSpeculativeDraftReady = speculativeDraftArtifact?.installState === 'installed';
  const isActive = displayModel?.lifecycleStatus === LifecycleStatus.ACTIVE;
  const installed = isActive || displayModel?.lifecycleStatus === LifecycleStatus.DOWNLOADED;
  const canDownloadSpeculativeDraft = speculativeDecoding?.mode === 'draft_model'
    && !isSpeculativeDraftReady
    && !isSpeculativeDraftBusy
    && installed;
  const shouldShowDownloadProgress = Boolean(displayModel && (
    isModelDownloading(displayModel)
    || displayModel.lifecycleStatus === LifecycleStatus.PAUSED
    || displayModel.lifecycleStatus === LifecycleStatus.FAILED
  ));
  const canOpenVariantPicker = displayModel ? canSelectModelVariant(displayModel) : false;
  const closeVariantPicker = useCallback(() => {
    setVariantPickerVisible(false);
  }, []);
  const selectVariant = useCallback((variantId: string) => {
    if (!displayModel || !canOpenVariantPicker) {
      setVariantPickerVisible(false);
      return;
    }

    handleSelectVariant(variantId);
    router.setParams({ modelId, variantId });
    setVariantPickerVisible(false);
  }, [canOpenVariantPicker, displayModel, handleSelectVariant, modelId, router]);

  return (
    <ScreenRoot avoidKeyboard>
      <ScreenAndroidContentBlurTarget
        blurTargetRef={warmupContentBlurTargetRef}
        style={{ flex: 1 }}
        testID="model-details-warmup-content-blur-target"
      >
        <HeaderBar
          title={t('models.detailTitle')}
          subtitle={displayModel ? undefined : modelId}
          onBack={handleBack}
          backAccessibilityLabel={t('chat.headerBackAccessibilityLabel')}
        />

        {engineState.status === EngineStatus.ERROR && engineState.lastError ? (
          <ScreenContent className="pb-0" topSpacing="compact">
            <ScreenCard padding="compact" tone="error">
              <Text colorRole="danger" className="text-sm font-semibold  ">
                {t('common.errors.modelLoadFailed')}
              </Text>
              <Text colorRole="danger" selectable className="mt-1 text-sm  ">
                {engineState.auxiliaryRestoreError ? t('resources.errors.restore_failed') : engineState.lastError}
              </Text>
              <Box className="mt-3 flex-row gap-2">
                <Button action="secondary" size="sm" onPress={dismissEngineError} className="flex-1">
                  <ButtonText>{t('common.close')}</ButtonText>
                </Button>
                <Button action="softPrimary" size="sm" onPress={reportEngineError} className="flex-1">
                  <ButtonText>{t('models.errorReport.reportButton')}</ButtonText>
                </Button>
              </Box>
            </ScreenCard>
          </ScreenContent>
        ) : null}

        <ModelDetailsScroll>
          <ScreenContent
            testID="model-details-content"
            className="flex-1"
            extraBottomInset={engineState.status === EngineStatus.INITIALIZING ? MODEL_WARMUP_BANNER_RESERVED_HEIGHT : 0}
            includeBottomSafeArea
            topSpacing="compact"
          >
            <ScreenStack gap="compact" testID="model-details-content-stack">
            {loading && !displayModel ? (
              <Box className="items-center justify-center pt-16">
                <Spinner size="large" />
                <Text colorRole="tertiary" className="mt-3 ">{t('common.loading')}</Text>
              </Box>
            ) : null}

            {!loading && !displayModel ? (
              <ModelDetailsUnavailableState
                title={t('models.detailUnavailable')}
                message={errorMessage ?? t('models.detailMissingModel')}
                openOnHuggingFaceButton={openOnHuggingFaceButton ?? undefined}
              />
            ) : null}

            {displayModel ? (
              <>
                {errorMessage ? (
                  <SectionCard tone="warning">
                    <Text colorRole="warning" className="text-sm leading-6  ">{errorMessage}</Text>
                  </SectionCard>
                ) : null}

                <ModelDetailsHeroCard
                  badges={(
                    <>
                      {installed ? (
                        <ScreenBadge tone="success" size="micro">
                          {t(isActive ? 'common.active' : 'models.statusDownloaded')}
                        </ScreenBadge>
                      ) : (
                        <ScreenBadge tone={accessBadge.tone} size="micro" iconName={accessBadge.iconName}>
                          {accessBadge.label}
                        </ScreenBadge>
                      )}
                      {detailsVisionBadge ? (
                        <ScreenBadge tone={detailsVisionBadge.tone} size="micro" iconName={detailsVisionBadge.iconName}>
                          {t(detailsVisionBadge.labelKey)}
                        </ScreenBadge>
                      ) : null}
                      {detailsAudioBadge ? (
                        <ScreenBadge tone={detailsAudioBadge.tone} size="micro" iconName={detailsAudioBadge.iconName}>
                          {t(detailsAudioBadge.labelKey)}
                        </ScreenBadge>
                      ) : null}
                      {shouldShowStandaloneDetailsMemoryBadge && detailsMemoryBadge ? (
                        <ScreenBadge tone={detailsMemoryBadge.tone} size="micro" iconName={detailsMemoryBadge.iconName}>
                          {t(detailsMemoryBadge.labelKey)}
                        </ScreenBadge>
                      ) : null}
                    </>
                  )}
                  title={getModelDisplayTitle(displayModel)}
                  modelId={displayModel.id}
                  actions={(
                    <ModelLifecycleActionRow
                      model={displayModel}
                      onDownload={handleDownload}
                      onConfigureToken={handleOpenTokenSettings}
                      onOpenModelPage={(id) => {
                        void handleOpenModelPage(id);
                      }}
                      onLoad={() => { void handleLoad(); }}
                      onOpenSettings={() => { openModelParameters(displayModel.id); }}
                      onUnload={() => { void handleUnload(); }}
                      onDelete={() => { handleDelete(); }}
                      onCancel={cancelDownload}
                      onChat={handleChat}
                      className="flex-row flex-wrap items-center gap-2"
                      pillClassName="min-w-[124px] flex-1"
                    />
                  )}
                  progress={shouldShowProjectorStatus || shouldShowDownloadProgress ? (
                    <Box className="gap-2.5">
                      {shouldShowProjectorStatus && detailsPresentationModel ? (
                        <ModelProjectorStatus model={detailsPresentationModel} onChooseProjector={openProjectorChoice} />
                      ) : null}
                      {shouldShowDownloadProgress ? <ModelDownloadProgress model={displayModel} /> : null}
                    </Box>
                  ) : undefined}
                  variantSelector={variantSelectorValue ? (
                    <ValueSelectorRow
                      value={variantSelectorValue}
                      supportingText={combinedLabel ? t('models.sizeWithCompanions', { size: combinedLabel }) : undefined}
                      badges={detailsMemoryBadge ? (
                        <ScreenBadge
                          tone={detailsMemoryBadge.tone}
                          size="micro"
                          iconName={detailsMemoryBadge.iconName}
                        >
                          {t(detailsMemoryBadge.labelKey)}
                        </ScreenBadge>
                      ) : undefined}
                      onPress={canOpenVariantPicker ? () => setVariantPickerVisible(true) : undefined}
                      showChevron={canOpenVariantPicker}
                      accessibilityLabel={t('models.variantSelectorAccessibilityLabel', {
                        modelName: displayModel.name,
                        value: variantSelectorValue,
                      })}
                      accessibilityHint={canOpenVariantPicker
                        ? t('models.variantSelectorAccessibilityHint')
                        : t('models.variantSelectorReadOnlyAccessibilityHint')}
                      testID={`model-details-variant-selector-${displayModel.id}`}
                    />
                  ) : undefined}
                  openOnHuggingFaceButton={
                    (displayModel.lifecycleStatus === LifecycleStatus.AVAILABLE && displayModel.accessState === ModelAccessState.ACCESS_DENIED)
                    || (displayModel.lifecycleStatus === LifecycleStatus.DOWNLOADED && !canChat)
                      ? undefined : (openOnHuggingFaceButton ?? undefined)
                  }
                />

                {!canChat ? <ModelResourcesSection model={displayModel} /> : null}
                <Box className="flex-row flex-wrap gap-2.5">
                  {heroMetrics.map((item) => (
                    <DetailValueCard
                      key={item.label}
                      label={item.label}
                      value={item.value}
                      iconName={item.iconName}
                      tone={item.tone}
                    />
                  ))}
                </Box>

                {canChat ? <ModelResourcesSection model={displayModel} /> : null}

                <SectionCard
                  title={t('models.descriptionLabel')}
                  iconName="description"
                  tone="info"
                >
                  <Text colorRole="secondary" selectable className="text-sm leading-6">
                    {modelDescription ?? t('models.descriptionUnavailable')}
                  </Text>
                </SectionCard>

                {speculativeDecoding ? (
                  <SectionCard
                    title={t('models.mtp.title')}
                    iconName="bolt"
                    tone="primary"
                  >
                    <Box className="gap-2.5">
                      <Box className="flex-row flex-wrap items-center gap-2">
                        <ScreenBadge
                          tone={speculativeDecoding.mode === 'embedded' || isSpeculativeDraftReady
                            ? 'success'
                            : speculativeDraftArtifact?.installState === 'failed'
                              ? 'warning'
                              : 'neutral'}
                          size="micro"
                        >
                          {speculativeDecoding.mode === 'embedded'
                            ? t('models.mtp.embeddedBadge')
                            : isSpeculativeDraftReady
                              ? t('models.mtp.readyBadge')
                              : isSpeculativeDraftBusy
                                ? t('models.mtp.downloadingBadge')
                                : speculativeDraftArtifact?.installState === 'failed'
                                  ? t('models.mtp.failedBadge')
                                  : t('models.mtp.availableBadge')}
                        </ScreenBadge>
                        <ScreenBadge tone="neutral" size="micro">
                          {t('models.mtp.maxDraftTokens', { count: speculativeDecoding.maxDraftTokens })}
                        </ScreenBadge>
                      </Box>
                      <Text colorRole="secondary" className="text-sm leading-6  ">
                        {speculativeDecoding.mode === 'embedded'
                          ? t('models.mtp.embeddedDescription')
                          : isSpeculativeDraftReady
                            ? t('models.mtp.readyDescription')
                            : isSpeculativeDraftBusy
                              ? t('models.mtp.downloadingDescription')
                              : speculativeDraftArtifact?.installState === 'failed'
                                ? t('models.mtp.failedDescription')
                                : t('models.mtp.availableDescription')}
                      </Text>
                      {speculativeDraftArtifact ? (
                        <Text colorRole="tertiary" className="text-xs  ">
                          {speculativeDraftArtifact.remoteFileName} · {formatModelFileSize(
                            speculativeDraftArtifact.sizeBytes,
                            t('models.sizeUnknown'),
                            i18n?.language,
                          )}
                        </Text>
                      ) : null}
                      {canDownloadSpeculativeDraft && displayModel ? (
                        <Button
                          action="softPrimary"
                          size="sm"
                          onPress={() => handleDownload(displayModel, { includeOptionalMtpDraft: true })}
                          testID="model-details-download-mtp-draft"
                        >
                          <MaterialSymbols colorRole="accent" name="download" size={18} className=" " />
                          <ButtonText>
                            {speculativeDraftArtifact?.installState === 'failed'
                              ? t('models.mtp.retryDraft')
                              : t('models.mtp.downloadDraft')}
                          </ButtonText>
                        </Button>
                      ) : null}
                    </Box>
                  </SectionCard>
                ) : null}

                <ModelDetailsMetadataSection
                  items={metadataItems}
                  title={t('models.metadataLabel')}
                  iconName="hub"
                  tone="primary"
                />

                <ModelDetailsTagsSection
                  chips={tagChips}
                  emptyLabel={t('models.tagsUnavailable')}
                  title={t('models.tagsLabel')}
                  iconName="sell"
                  tone="success"
                />
              </>
            ) : null}
            </ScreenStack>
          </ScreenContent>
        </ModelDetailsScroll>
      </ScreenAndroidContentBlurTarget>

      <ModelWarmupBanner androidContentBlurTargetRef={warmupContentBlurTargetRef} engineState={engineState} />
      <ModelParametersSheet
        {...modelParametersSheetProps}
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
      />
      <ModelVariantPickerSheet
        visible={isVariantPickerVisible}
        model={displayModel}
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
        onSelectVariant={selectVariant}
        onClose={closeVariantPicker}
      />
      <ProjectorChoiceSheet
        visible={isProjectorChoiceVisible}
        model={projectorChoiceModel ?? displayModel}
        downloadRequested={projectorDownloadRequested}
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
        onSelectProjector={handleSelectProjector}
        onClose={closeProjectorChoice}
      />
      <ErrorReportSheet
        {...errorReportSheetProps}
        androidContentBlurTargetRef={warmupContentBlurTargetRef}
      />
    </ScreenRoot>
  );
}
