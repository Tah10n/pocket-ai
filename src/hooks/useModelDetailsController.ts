import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Linking } from 'react-native';
import { useRouter } from 'expo-router';
import { confirmChatModelSwitch } from '@/hooks/useChatModelSwitchGuard';
import { prepareChatForActiveModel } from '@/services/ChatThreadActivationService';
import { useTranslation } from 'react-i18next';
import { useLLMEngine } from '@/hooks/useLLMEngine';
import { useModelParametersSheetController } from '@/hooks/useModelParametersSheetController';
import { useModelDownload } from '@/hooks/useModelDownload';
import { useModelRegistryRevision } from '@/hooks/useModelRegistryRevision';
import { useErrorReportSheetController, type ErrorReportContext } from '@/hooks/useErrorReportSheetController';
import { useDownloadStore } from '@/store/downloadStore';
import { llmEngineService, type LoadModelOptions } from '@/services/LLMEngineService';
import { registry } from '@/services/LocalStorageRegistry';
import {
  getHuggingFaceModelUrl,
  getModelCatalogErrorMessage,
  modelCatalogService,
} from '@/services/ModelCatalogService';
import { projectorArtifactService } from '@/services/ProjectorArtifactService';
import { offloadModel } from '@/services/StorageManagerService';
import { getManagedTtsRepository } from '@/services/TtsExecutionProfiles';
import { LifecycleStatus, type ModelMetadata } from '@/types/models';
import type { ModelDownloadRequestOptions } from '@/types/downloads';
import { getReportedErrorMessage, toAppError } from '../services/AppError';
import {
  buildModelDetailsHeroMetrics,
  buildModelDetailsMetadataMetrics,
  createModelDetailsPlaceholder,
  getModelDetailsAccessBadge,
} from '../utils/modelDetailsPresentation';
import { handleModelLoadMemoryPolicyError, promptModelLoadMemoryPolicyIfNeeded } from '../utils/modelLoadMemoryPolicyPrompt';
import { startModelDownloadFlow } from '../utils/modelDownloadFlow';
import { mergeModelWithRuntimeState } from '../utils/modelRuntimeState';
import { clearProjectorScopedMemoryFit, shouldClearProjectorScopedMemoryFit } from '../utils/projectorMemoryFitInvalidation';
import { applyModelVariantSelection, canSelectModelVariant } from '../utils/modelVariants';
import { getChatCatalogModel } from '../utils/chatCatalog';
import { clearModelProjectorLocalState, selectModelProjectorLifecycleState } from '../store/modelsStore';
import {
  getEffectiveActiveVariantKeys,
  getEffectiveActiveVariantProjectorCandidates,
  getEffectiveActiveVariantSelectedProjectorId,
} from '../utils/modelCapabilities';

function shouldApplyVariantSelection(model: ModelMetadata, variantId: string | null): variantId is string {
  if (!variantId) {
    return false;
  }

  if (canSelectModelVariant(model)) {
    return true;
  }

  return model.activeVariantId === variantId || model.resolvedFileName === variantId;
}

function applyVariantSelectionIfAllowed(model: ModelMetadata, variantId: string | null): ModelMetadata {
  return shouldApplyVariantSelection(model, variantId)
    ? applyModelVariantSelection(model, variantId)
    : model;
}

function preserveFreshProjectorSelection(
  modelWithRuntimeState: ModelMetadata,
  freshSelectedModel: ModelMetadata,
): ModelMetadata {
  const freshProjectorsById = new Map(
    (freshSelectedModel.projectorCandidates ?? []).map((projector) => [projector.id, projector]),
  );

  return {
    ...modelWithRuntimeState,
    artifactRole: freshSelectedModel.artifactRole,
    chatModalities: freshSelectedModel.chatModalities,
    variants: freshSelectedModel.variants ?? modelWithRuntimeState.variants,
    projectorCandidates: modelWithRuntimeState.projectorCandidates?.map((projector) => {
      const freshProjector = freshProjectorsById.get(projector.id);
      if (!freshProjector) {
        return projector;
      }

      return {
        ...projector,
        matchStatus: freshProjector.matchStatus,
        matchReason: freshProjector.matchReason,
      };
    }),
    selectedProjectorId: freshSelectedModel.selectedProjectorId,
    multimodalReadiness: freshSelectedModel.multimodalReadiness,
    visionSource: freshSelectedModel.visionSource,
    visionConfidence: freshSelectedModel.visionConfidence,
  };
}

type ProjectorCandidate = NonNullable<ModelMetadata['projectorCandidates']>[number];

function normalizeChoiceScopeKey(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function getProjectorChoiceVariantScopeKeys(model: ModelMetadata): Set<string> {
  return new Set(getEffectiveActiveVariantKeys(model));
}

function isProjectorOutsideChoiceVariantScope(projector: ProjectorCandidate, activeVariantKeys: Set<string>): boolean {
  const ownerVariantId = normalizeChoiceScopeKey(projector.ownerVariantId);
  return ownerVariantId !== undefined && activeVariantKeys.size > 0 && !activeVariantKeys.has(ownerVariantId);
}

function mergeSelectedModelWithPersistedOutOfScopeProjectors(
  selectedModel: ModelMetadata,
  persistedModel: ModelMetadata | undefined,
  sourceModel: ModelMetadata,
): ModelMetadata {
  if (!persistedModel?.projectorCandidates?.length) {
    return selectedModel;
  }

  const selectedProjectorCandidates = selectedModel.projectorCandidates ?? [];
  const selectedProjectorIds = new Set(selectedProjectorCandidates.map((projector) => projector.id));
  const activeVariantKeys = getProjectorChoiceVariantScopeKeys(sourceModel);
  const outOfScopePersistedProjectors = persistedModel.projectorCandidates.filter((projector) => (
    !selectedProjectorIds.has(projector.id)
    && isProjectorOutsideChoiceVariantScope(projector, activeVariantKeys)
  ));

  if (outOfScopePersistedProjectors.length === 0) {
    return selectedModel;
  }

  return {
    ...selectedModel,
    projectorCandidates: [
      ...selectedProjectorCandidates,
      ...outOfScopePersistedProjectors,
    ],
  };
}

function isDownloadedOrActiveModel(model: Pick<ModelMetadata, 'lifecycleStatus'>): boolean {
  return model.lifecycleStatus === LifecycleStatus.DOWNLOADED
    || model.lifecycleStatus === LifecycleStatus.ACTIVE;
}

function shouldStartProjectorDownloadAfterDetailsSelection(model: ModelMetadata): boolean {
  if (!isDownloadedOrActiveModel(model)) {
    return false;
  }

  const projectorState = selectModelProjectorLifecycleState(model);
  if (!projectorState.selectedProjector) {
    return false;
  }

  return projectorState.status === 'available'
    || projectorState.status === 'failed'
    || projectorState.status === 'paused';
}

function normalizeReusedSelectedProjectorState(model: ModelMetadata): ModelMetadata {
  if (!model.selectedProjectorId || !model.projectorCandidates?.length) {
    return model;
  }

  let didUpdate = false;
  const projectorCandidates = model.projectorCandidates.map((projector) => {
    if (
      projector.id !== model.selectedProjectorId
      || (projector.lifecycleStatus !== 'downloaded' && projector.lifecycleStatus !== 'active')
    ) {
      return projector;
    }

    const nextProjector = {
      ...projector,
      resumeData: undefined,
      downloadProgress: 1,
    };
    didUpdate = didUpdate
      || projector.resumeData !== undefined
      || projector.downloadProgress !== 1;

    return nextProjector;
  });

  return didUpdate ? { ...model, projectorCandidates } : model;
}

function getSelectedProjector(model: ModelMetadata) {
  const candidates = getEffectiveActiveVariantProjectorCandidates(model);
  const selectedProjectorId = getEffectiveActiveVariantSelectedProjectorId(model, candidates);
  return candidates.find((projector) => projector.id === selectedProjectorId);
}

function isDownloadedProjector(projector: ReturnType<typeof getSelectedProjector>): boolean {
  return projector?.lifecycleStatus === 'downloaded' || projector?.lifecycleStatus === 'active';
}

function getReadinessSignature(model: ModelMetadata): string | undefined {
  const readiness = model.multimodalReadiness;
  if (!readiness) {
    return undefined;
  }

  return JSON.stringify({
    failureReason: readiness.failureReason,
    modelId: readiness.modelId,
    projectorId: readiness.projectorId,
    status: readiness.status,
    support: readiness.support,
    variantId: readiness.variantId,
  });
}

function shouldRequestReadinessRefreshAfterProjectorSelection({
  activeModelId,
  nextModel,
  sourceModel,
}: {
  activeModelId?: string;
  nextModel: ModelMetadata;
  sourceModel: ModelMetadata;
}): boolean {
  if (activeModelId !== sourceModel.id) {
    return false;
  }

  if (!isDownloadedProjector(getSelectedProjector(nextModel))) {
    return false;
  }

  return getEffectiveActiveVariantSelectedProjectorId(sourceModel)
      !== getEffectiveActiveVariantSelectedProjectorId(nextModel)
    || getReadinessSignature(sourceModel) !== getReadinessSignature(nextModel);
}

export function useModelDetailsController(modelId: string, initialVariantId?: string, chatOnly = false) {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const missingModelMessage = t('models.detailMissingModel');
  const normalizedInitialVariantId = typeof initialVariantId === 'string' && initialVariantId.trim().length > 0
    ? initialVariantId.trim()
    : null;
  const previousModelIdRef = useRef<string | null>(null);
  const selectedVariantIdRef = useRef<string | null>(normalizedInitialVariantId);
  const [model, setModel] = useState<ModelMetadata | null>(
    () => {
      if (!modelId) {
        return null;
      }

      const cachedModel = modelCatalogService.getCachedModel(modelId) ?? createModelDetailsPlaceholder(modelId);
      return applyVariantSelectionIfAllowed(cachedModel, normalizedInitialVariantId);
    },
  );
  const [loading, setLoading] = useState(Boolean(modelId));
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [projectorChoiceModel, setProjectorChoiceModel] = useState<ModelMetadata | null>(null);
  const pendingProjectorDownloadRequestRef = useRef<{
    model: ModelMetadata;
    downloadOptions?: ModelDownloadRequestOptions;
  } | null>(null);
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const modelsRegistryRevision = useModelRegistryRevision();
  const { startDownload, cancelDownload } = useModelDownload();
  const queuedItem = useDownloadStore((state) => state.queue.find((item) => item.id === modelId));
  const { loadModel, unloadModel, state: engineState } = useLLMEngine();
  const { openErrorReport, sheetProps: errorReportSheetProps } = useErrorReportSheetController();

  useEffect(() => {
    let cancelled = false;

    if (!modelId) {
      setLoading(false);
      setErrorMessage(missingModelMessage);
      return () => {
        cancelled = true;
      };
    }

    if (getManagedTtsRepository(modelId)) {
      // The guided download uses a local alias. Never send that id to the catalog.
      previousModelIdRef.current = modelId;
      selectedVariantIdRef.current = null;
      setModel(registry.getModel(modelId) ?? null);
      setErrorMessage(null);
      setLoading(false);
      return;
    }

    const requestController = new AbortController();
    setLoading(true);
    setErrorMessage(null);
    const previousModelId = previousModelIdRef.current;
    if (previousModelId !== modelId) {
      previousModelIdRef.current = modelId;
      selectedVariantIdRef.current = normalizedInitialVariantId;
      const cachedModel = modelCatalogService.getCachedModel(modelId) ?? createModelDetailsPlaceholder(modelId);
      setModel(applyVariantSelectionIfAllowed(cachedModel, normalizedInitialVariantId));
    }

    void modelCatalogService.getModelDetails(modelId, { signal: requestController.signal })
      .then((resolvedModel) => {
        if (cancelled) {
          return;
        }

        setModel((current) => {
          const selectedVariantId = selectedVariantIdRef.current;
          if (!selectedVariantId || current?.id !== resolvedModel.id) {
            return resolvedModel;
          }

          const variantsById = new Map((resolvedModel.variants ?? []).map((variant) => [variant.variantId, variant]));
          for (const variant of current.variants ?? []) {
            if (!variantsById.has(variant.variantId)) {
              variantsById.set(variant.variantId, variant);
            }
          }
          const variants = Array.from(variantsById.values());

          if (!variants.some((variant) => variant.variantId === selectedVariantId)) {
            return resolvedModel;
          }

          return applyVariantSelectionIfAllowed({
            ...resolvedModel,
            variants,
          }, selectedVariantId);
        });
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }

        setErrorMessage(getModelCatalogErrorMessage(error));
        setModel(modelCatalogService.getCachedModel(modelId));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      requestController.abort();
    };
  }, [missingModelMessage, modelId, normalizedInitialVariantId]);

  useEffect(() => {
    if (selectedVariantIdRef.current === normalizedInitialVariantId) {
      return;
    }

    selectedVariantIdRef.current = normalizedInitialVariantId;
    setModel((current) => {
      if (!current) {
        return current;
      }

      if (!normalizedInitialVariantId) {
        return modelCatalogService.getCachedModel(modelId) ?? current;
      }

      return applyVariantSelectionIfAllowed(current, normalizedInitialVariantId);
    });
  }, [modelId, normalizedInitialVariantId]);

  const displayModel = useMemo(() => {
    if (!model) {
      return null;
    }

    void runtimeRevision;
    void modelsRegistryRevision;

    const runtimeModel = normalizeReusedSelectedProjectorState(mergeModelWithRuntimeState(model, {
      activeModelId: engineState.activeModelId,
      localModel: registry.getModel(model.id),
      queuedItem: queuedItem?.id === model.id ? queuedItem : undefined,
    }));

    const selectedVariantId = selectedVariantIdRef.current;
    const selected = shouldApplyVariantSelection(runtimeModel, selectedVariantId)
      ? applyModelVariantSelection(runtimeModel, selectedVariantId)
      : runtimeModel;
    return chatOnly ? getChatCatalogModel(selected) ?? null : selected;
  }, [chatOnly, engineState.activeModelId, model, modelsRegistryRevision, queuedItem, runtimeRevision]);

  const getConfigurableModelById = useCallback((targetModelId: string | null) => {
    if (!targetModelId) {
      return undefined;
    }

    void runtimeRevision;
    void modelsRegistryRevision;

    return targetModelId === displayModel?.id
      ? displayModel
      : registry.getModel(targetModelId);
  }, [displayModel, modelsRegistryRevision, runtimeRevision]);

  const accessBadge = useMemo(
    () => getModelDetailsAccessBadge(displayModel?.accessState, t),
    [displayModel?.accessState, t],
  );

  const heroMetrics = useMemo(
    () => (displayModel ? buildModelDetailsHeroMetrics(displayModel, t, i18n?.language) : []),
    [displayModel, i18n?.language, t],
  );

  const metadataMetrics = useMemo(
    () => (displayModel ? buildModelDetailsMetadataMetrics(displayModel, t) : []),
    [displayModel, t],
  );

  const showModelActionError = useCallback((scope: string, error: unknown, reportContext?: ErrorReportContext) => {
    const message = getReportedErrorMessage(scope, error, t);
    const appError = toAppError(error);
    const isReportable = (
      appError.code === 'model_load_failed'
      || appError.code === 'model_memory_insufficient'
      || appError.code === 'model_incompatible'
    );

    if (!isReportable) {
      Alert.alert(t('models.actionFailedTitle'), message);
      return;
    }

    Alert.alert(
      t('models.actionFailedTitle'),
      message,
      [
        { text: t('common.close'), style: 'cancel' },
        {
          text: t('models.errorReport.reportButton'),
          onPress: () => {
            openErrorReport({
              scope,
              error,
              context: reportContext,
            });
          },
        },
      ],
    );
  }, [openErrorReport, t]);

  const {
    openModelParameters,
    closeModelParameters,
    sheetProps: modelParametersSheetProps,
  } = useModelParametersSheetController({
    getModelById: getConfigurableModelById,
    showError: showModelActionError,
    applyReloadErrorScope: 'ModelDetailsScreen.handleApplyLoadParams',
    onAfterActiveModelReload: () => {
      setRuntimeRevision((current) => current + 1);
    },
  });

  const handleOpenModelPage = useCallback(async (targetModelId?: string) => {
    const resolvedModelId = targetModelId ?? modelId;
    if (!resolvedModelId) {
      return;
    }

    try {
      const repository = getManagedTtsRepository(resolvedModelId) ?? resolvedModelId;
      await Linking.openURL(getHuggingFaceModelUrl(repository));
    } catch (error) {
      showModelActionError('ModelDetailsScreen.handleOpenModelPage', error);
    }
  }, [modelId, showModelActionError]);

  const handleOpenTokenSettings = useCallback(() => {
    router.push('/huggingface-token');
  }, [router]);

  const handleChat = useCallback(() => {
    confirmChatModelSwitch(t, modelId, () => {
      try {
        prepareChatForActiveModel(modelId);
        router.push('/chat');
      } catch (error) {
        showModelActionError('ModelDetailsScreen.handleChat', error);
      }
    });
  }, [modelId, router, showModelActionError, t]);

  const reportEngineError = useCallback(() => {
    const lastError = llmEngineService.getLastModelLoadError();
    const lastErrorDetails = lastError?.error.details;
    const modelIdFromError = typeof lastErrorDetails?.modelId === 'string'
      ? lastErrorDetails.modelId
      : engineState.activeModelId;
    const model = modelIdFromError ? registry.getModel(modelIdFromError) : undefined;
    const allowUnsafeMemoryLoad = typeof lastErrorDetails?.allowUnsafeMemoryLoad === 'boolean'
      ? lastErrorDetails.allowUnsafeMemoryLoad
      : undefined;
    const forceReload = typeof lastErrorDetails?.forceReload === 'boolean'
      ? lastErrorDetails.forceReload
      : undefined;

    openErrorReport({
      scope: lastError?.scope ?? 'LLMEngineService.load',
      error: lastError?.error ?? new Error(engineState.lastError ?? 'Model load failed'),
      context: {
        model: model ? {
          id: model.id,
          name: model.name,
          author: model.author,
          size: model.size,
          localPath: model.localPath,
          downloadUrl: model.downloadUrl,
          memoryFitDecision: model.memoryFitDecision,
          memoryFitConfidence: model.memoryFitConfidence,
          fitsInRam: model.fitsInRam,
          lifecycleStatus: model.lifecycleStatus,
          accessState: model.accessState,
          gguf: model.gguf,
        } : modelIdFromError ? { id: modelIdFromError } : undefined,
        engine: {
          status: engineState.status,
          activeModelId: engineState.activeModelId,
          loadProgress: engineState.loadProgress,
          lastError: engineState.lastError,
          diagnostics: engineState.diagnostics,
        },
        options: allowUnsafeMemoryLoad !== undefined || forceReload !== undefined
          ? {
              allowUnsafeMemoryLoad,
              forceReload,
            }
          : undefined,
      },
    });
  }, [
    engineState.activeModelId,
    engineState.diagnostics,
    engineState.lastError,
    engineState.loadProgress,
    engineState.status,
    openErrorReport,
  ]);

  const dismissEngineError = useCallback(() => {
    llmEngineService.clearLastModelLoadError();
    void unloadModel()
      .catch(() => undefined)
      .finally(() => {
        setRuntimeRevision((current) => current + 1);
      });
  }, [unloadModel]);

  const openProjectorChoice = useCallback((targetModel?: ModelMetadata) => {
    const nextModel = targetModel ?? displayModel;
    if (nextModel) {
      pendingProjectorDownloadRequestRef.current = null;
      setProjectorChoiceModel(nextModel);
    }
  }, [displayModel]);

  const closeProjectorChoice = useCallback(() => {
    pendingProjectorDownloadRequestRef.current = null;
    setProjectorChoiceModel(null);
  }, []);

  const handleProjectorChoiceRequired = useCallback((
    resolvedModel: ModelMetadata,
    downloadOptions?: ModelDownloadRequestOptions,
  ) => {
    setModel((current) => (current ? { ...current, ...resolvedModel } : resolvedModel));
    pendingProjectorDownloadRequestRef.current = {
      model: resolvedModel,
      downloadOptions,
    };
    setProjectorChoiceModel(resolvedModel);
  }, []);

  const handleSelectProjector = useCallback((projectorId: string) => {
    const sourceModel = projectorChoiceModel ?? displayModel;
    if (!sourceModel) {
      setProjectorChoiceModel(null);
      return;
    }

    const selection = projectorArtifactService.selectProjectorForModel(sourceModel, projectorId);
    if (!selection.model) {
      Alert.alert(t('models.actionFailedTitle'), t('models.multimodal.projectorChoiceFailedMessage'));
      return;
    }

    const pendingDownloadRequest = pendingProjectorDownloadRequestRef.current;
    const persistedModelBeforeSelection = registry.getModel(sourceModel.id);
    let persistedModelAfterSelection: ModelMetadata | undefined;
    if (persistedModelBeforeSelection) {
      const persistedSelection = projectorArtifactService.selectProjector(sourceModel.id, projectorId);
      const selectedPersistedModel = registry.getModel(sourceModel.id);
      persistedModelAfterSelection = persistedSelection.status === 'user_selected'
        && selectedPersistedModel?.selectedProjectorId === projectorId
        ? selectedPersistedModel
        : persistedModelBeforeSelection;
    }
    const selectedModelForRuntimeState = mergeSelectedModelWithPersistedOutOfScopeProjectors(
      selection.model,
      persistedModelAfterSelection,
      sourceModel,
    );
    const nextModelWithRuntimeState = normalizeReusedSelectedProjectorState(preserveFreshProjectorSelection(
      persistedModelAfterSelection
        ? mergeModelWithRuntimeState(selectedModelForRuntimeState, {
          activeModelId: engineState.activeModelId,
          localModel: persistedModelAfterSelection,
          queuedItem: queuedItem?.id === selectedModelForRuntimeState.id ? queuedItem : undefined,
        })
        : selection.model,
      selection.model,
    ));
    const selectedProjectorChangedForMemoryFit = shouldClearProjectorScopedMemoryFit(sourceModel, nextModelWithRuntimeState)
      || (persistedModelBeforeSelection
        ? shouldClearProjectorScopedMemoryFit(persistedModelBeforeSelection, nextModelWithRuntimeState)
        : false);
    const nextModel = selectedProjectorChangedForMemoryFit
      ? clearProjectorScopedMemoryFit(nextModelWithRuntimeState)
      : nextModelWithRuntimeState;
    if (persistedModelBeforeSelection) {
      registry.updateModel(nextModel);
    }

    setModel((current) => (current?.id === sourceModel.id ? { ...current, ...nextModel } : current));
    pendingProjectorDownloadRequestRef.current = null;
    setProjectorChoiceModel(null);
    setRuntimeRevision((current) => current + 1);

    if (shouldRequestReadinessRefreshAfterProjectorSelection({
      activeModelId: engineState.activeModelId,
      nextModel,
      sourceModel,
    })) {
      llmEngineService.requestActiveMultimodalReadinessRefresh(sourceModel.id);
    }

    const shouldContinuePendingDownload = pendingDownloadRequest?.model.id === sourceModel.id;
    const shouldStartDetailsProjectorDownload = !shouldContinuePendingDownload
      && shouldStartProjectorDownloadAfterDetailsSelection(nextModel);

    if (!shouldContinuePendingDownload && !shouldStartDetailsProjectorDownload) {
      return;
    }

    startModelDownloadFlow({
      model: nextModel,
      chatOnly,
      t,
      startDownload,
      downloadOptions: pendingDownloadRequest?.downloadOptions,
      openTokenSettings: handleOpenTokenSettings,
      openModelPage: handleOpenModelPage,
      onResolvedModel: (resolvedModel) => {
        setModel((current) => (current ? { ...current, ...resolvedModel } : resolvedModel));
      },
      onProjectorChoiceRequired: (resolvedModel) => {
        handleProjectorChoiceRequired(resolvedModel, pendingDownloadRequest?.downloadOptions);
      },
      onError: (error) => {
        showModelActionError('ModelDetailsScreen.handleDownload', error);
      },
    });
  }, [
    chatOnly,
    displayModel,
    engineState.activeModelId,
    handleOpenModelPage,
    handleOpenTokenSettings,
    handleProjectorChoiceRequired,
    projectorChoiceModel,
    queuedItem,
    showModelActionError,
    startDownload,
    t,
  ]);

  const handleDownload = useCallback((
    targetModel: ModelMetadata,
    downloadOptions?: ModelDownloadRequestOptions,
  ) => {
    startModelDownloadFlow({
      model: targetModel,
      chatOnly,
      t,
      startDownload,
      downloadOptions,
      openTokenSettings: handleOpenTokenSettings,
      openModelPage: handleOpenModelPage,
      onResolvedModel: (resolvedModel) => {
        setModel((current) => (current ? { ...current, ...resolvedModel } : resolvedModel));
      },
      onProjectorChoiceRequired: (resolvedModel) => {
        handleProjectorChoiceRequired(resolvedModel, downloadOptions);
      },
      onError: (error) => {
        showModelActionError('ModelDetailsScreen.handleDownload', error);
      },
    });
  }, [
    chatOnly,
    handleOpenModelPage,
    handleOpenTokenSettings,
    handleProjectorChoiceRequired,
    showModelActionError,
    startDownload,
    t,
  ]);

  const handleSelectVariant = useCallback((variantId: string) => {
    if (!displayModel || !canSelectModelVariant(displayModel)
      || !displayModel.variants?.some(variant => variant.variantId === variantId)) {
      return;
    }

    selectedVariantIdRef.current = variantId;
    setModel((current) => {
      if (!current) {
        return current;
      }

      return applyModelVariantSelection(current, variantId);
    });
  }, [displayModel]);

  const performLoad = useCallback(async (targetModelId: string, options?: LoadModelOptions) => {
    try {
      await loadModel(targetModelId, options);
      setRuntimeRevision((current) => current + 1);
    } catch (error) {
      const appError = toAppError(error);

      if (handleModelLoadMemoryPolicyError({
        t,
        appError,
        options,
        onBlocked: () => {
          setRuntimeRevision((current) => current + 1);
        },
        onRetry: (nextOptions) => {
          void performLoad(targetModelId, nextOptions);
        },
      })) {
        return;
      }

      if (
        appError.code === 'model_load_failed'
        || appError.code === 'model_incompatible'
      ) {
        return;
      }

      const model = targetModelId === displayModel?.id
        ? displayModel
        : registry.getModel(targetModelId);
      const reportContext: ErrorReportContext = {
        model: model ? {
          id: model.id,
          name: model.name,
          author: model.author,
          size: model.size,
          localPath: model.localPath,
          downloadUrl: model.downloadUrl,
          memoryFitDecision: model.memoryFitDecision,
          memoryFitConfidence: model.memoryFitConfidence,
          fitsInRam: model.fitsInRam,
          lifecycleStatus: model.lifecycleStatus,
          accessState: model.accessState,
          gguf: model.gguf,
        } : { id: targetModelId },
        engine: {
          status: engineState.status,
          activeModelId: engineState.activeModelId,
          loadProgress: engineState.loadProgress,
          diagnostics: engineState.diagnostics,
        },
        options: options ? {
          allowUnsafeMemoryLoad: options.allowUnsafeMemoryLoad,
          forceReload: options.forceReload,
        } : undefined,
      };

      showModelActionError('ModelDetailsScreen.performLoad', error, reportContext);
    }
  }, [displayModel, engineState.activeModelId, engineState.diagnostics, engineState.loadProgress, engineState.status, loadModel, showModelActionError, t]);

  const handleLoad = useCallback(async () => {
    if (!displayModel) {
      return;
    }

    const loadWithConfirmation = (options?: LoadModelOptions) => (
      confirmChatModelSwitch(t, displayModel.id, () => performLoad(displayModel.id, options), 'load')
    );
    if (promptModelLoadMemoryPolicyIfNeeded({
      t,
      model: displayModel,
      onProceed: (nextOptions) => {
        void loadWithConfirmation(nextOptions);
      },
    })) {
      return;
    }

    await loadWithConfirmation();
  }, [displayModel, performLoad, t]);

  const handleUnload = useCallback(async () => {
    await confirmChatModelSwitch(t, modelId, async () => {
      try {
        await unloadModel();
        setRuntimeRevision((current) => current + 1);
      } catch (error) {
        showModelActionError('ModelDetailsScreen.handleUnload', error);
      }
    }, 'unload');
  }, [modelId, showModelActionError, t, unloadModel]);

  const handleDelete = useCallback(() => {
    if (!displayModel) {
      return;
    }

    const applyDeletedState = () => {
      closeModelParameters();
      setModel((current) => (current ? clearModelProjectorLocalState({
        ...current,
        lifecycleStatus: LifecycleStatus.AVAILABLE,
        downloadProgress: 0,
        localPath: undefined,
        downloadedAt: undefined,
        downloadIntegrity: undefined,
        resumeData: undefined,
        downloadErrorAt: undefined,
        downloadErrorCode: undefined,
        downloadErrorMessage: undefined,
        metadataTrust: current.metadataTrust === 'verified_local' ? undefined : current.metadataTrust,
      }) : current));
      setRuntimeRevision((current) => current + 1);
    };

    const remove = (preserveSettings: boolean) => (
      confirmChatModelSwitch(t, displayModel.id, async () => {
        try {
          await offloadModel(displayModel.id, { preserveSettings });
          applyDeletedState();
        } catch (error) {
          showModelActionError(
            preserveSettings ? 'ModelDetailsScreen.handleDelete.keepSettings' : 'ModelDetailsScreen.handleDelete.resetSettings',
            error,
          );
        }
      }, 'unload')
    );

    Alert.alert(
      t('models.deleteTitle'),
      t('models.deleteMessage'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('models.deleteKeepSettings'), onPress: () => remove(true) },
        { text: t('models.deleteResetSettings'), style: 'destructive', onPress: () => remove(false) },
      ],
    );
  }, [closeModelParameters, displayModel, showModelActionError, t]);

  return {
    accessBadge,
    cancelDownload,
    displayModel,
    engineState,
    errorMessage: chatOnly && model && !displayModel ? t('models.chatCatalogHint') : errorMessage,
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
    isProjectorChoiceVisible: projectorChoiceModel !== null,
    loading,
    metadataMetrics,
    dismissEngineError,
    errorReportSheetProps,
    modelParametersSheetProps,
    openModelParameters,
    openProjectorChoice,
    projectorChoiceModel,
    closeProjectorChoice,
    reportEngineError,
  };
}
