import { getAndroidQaLocalToolsHistoryMarker, subscribeAndroidQaLocalToolsHistory, getAndroidQaLocalToolsEvidence, subscribeAndroidQaLocalTools, runAndroidQaLocalTools } from '../../services/AndroidQaLocalTools';
import { ChatToolsControl } from '@/components/ui/ChatToolsControl';
import { ChatDocumentRetrievalControl } from '@/components/ui/ChatDocumentRetrievalControl';
import { isInstalledSearchModel, useChatSearchSetup } from '@/hooks/useChatSearchSetup';
import { sanitizeLocalToolSettings, type LocalToolSettings } from '@/types/localTools';
import { sanitizeDocumentRetrievalSettings, type DocumentRetrievalSettings } from '@/types/documentRetrieval';
import { getAuxiliarySelection } from '@/services/AuxiliaryModelService';
import { cancelDocumentRetrievalPreparation, getDocumentRetrievalPreparationDocuments,
    prepareDocumentRetrieval, refreshDocumentRetrievalPreparationMetadata } from '@/services/DocumentRetrievalPreparation';
import { getDocumentRetrievalStatus, subscribeDocumentRetrievalStatus } from '@/services/DocumentRetrievalStatus';
import { checkAndroidQaDocumentRetrievalAfterColdReopen, getAndroidQaDocumentRetrievalEvidence,
    runAndroidQaDocumentRetrieval, subscribeAndroidQaDocumentRetrieval } from '@/services/AndroidQaDocumentRetrieval';
import { checkAndroidQaDocumentIndexPublicationAfterColdReopen, getAndroidQaDocumentIndexPublicationEvidence,
    runAndroidQaDocumentIndexPublication, subscribeAndroidQaDocumentIndexPublication, type AndroidQaDocumentIndexHookActions } from '@/services/AndroidQaDocumentIndexPublication';
import { advancedGenerationIdentity } from '@/utils/generationControls';
import { isThreadLoraProfileReady, loraExecutionIdentity } from '@/utils/chatLoraProfile';
import { runPromptDiagnostic } from '@/services/PromptDiagnosticsService';
import type { LoraProfileAdapter } from '@/utils/advancedLoadProfile';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
    Alert,
    AppState,
    BackHandler,
    Dimensions,
    Keyboard,
    KeyboardAvoidingView,
    LayoutChangeEvent,
    KeyboardEvent,
    NativeScrollEvent,
    NativeSyntheticEvent,
    Platform,
    StyleSheet,
    View,
} from 'react-native';
import { useBottomTabBarHeight } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { observeAndroidKeyboardInsets } from '../../utils/androidKeyboardInsets';
import { useFloatingKeyboardComposer } from '@/hooks/useFloatingKeyboardComposer';
import { useFocusEffect, useIsFocused, usePreventRemove } from '@react-navigation/native';
import { FlashList, FlashListRef } from '@shopify/flash-list';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { ChatActionBar, type ChatActionPanel } from '@/components/ui/ChatActionBar';
import { ScrollView } from '@/components/ui/scroll-view';
import { ChatHeader } from '@/components/ui/ChatHeader';
import { ChatStatusBanner } from '@/components/ui/ChatStatusBanner';
import { StoppedReplyNotice } from '@/components/ui/StoppedReplyNotice';
import { ChatMessageBubble } from '@/components/ui/ChatMessageBubble';
import { TtsPreviewSheet, getTtsQaPlaybackMarker } from '@/components/ui/TtsPreviewSheet';
import { AudioRecordingSheet } from '@/components/ui/AudioRecordingSheet';
import { AndroidQaAudioStage7Panel } from '@/components/ui/AndroidQaAudioStage7Panel';
import { ttsService } from '@/services/TtsService';
import { getAndroidQaAudioStage7Evidence, isAndroidQaAudioStage7Enabled, subscribeAndroidQaAudioStage7 } from '@/services/AndroidQaAudioStage7';
import { getAndroidQaTtsEvidence, subscribeAndroidQaTts, runAndroidQaTts, runAndroidQaTtsPlayback, continueAndroidQaTts } from '@/services/AndroidQaTts';
import { prepareSpeechText, type PreparedSpeechText } from '@/utils/ttsText';
import { TtsError, type TtsErrorCode, type TtsFlow } from '@/types/tts';
import ttsQaFixtures from '../../../docs/validation/llama-rn-stage6/tts-fixtures.json';
import { ChatSystemEventRow } from '@/components/ui/ChatSystemEventRow';
import { ChatModelSelectorSheet } from '@/components/ui/ChatModelSelectorSheet';
import {
    ChatInputBar,
    markChatInputDraftConsumedError,
    markChatInputErrorReported,
} from '@/components/ui/ChatInputBar';
import { ErrorReportSheet } from '@/components/ui/ErrorReportSheet';
import {
    MODEL_WARMUP_BANNER_RESERVED_HEIGHT,
    ModelWarmupBanner,
    resolveModelWarmupProgressPercent,
} from '@/components/ui/ModelWarmupBanner';
import { ModelParametersSheet } from '@/components/ui/ModelParametersSheet';
import { MaterialSymbols } from '@/components/ui/MaterialSymbols';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { ScreenAndroidContentBlurTarget, ScreenCard, ScreenIconTile, ScreenRoot, ScreenSurface } from '@/components/ui/ScreenShell';
import { useTranslation } from 'react-i18next';
import { PresetSelectorSheet } from '@/components/ui/PresetSelectorSheet';
import { resolvePresetSnapshot, useChatSession } from '../../hooks/useChatSession';
import { comparisonUnavailableReason, useChatComparison } from '../../hooks/useChatComparison';
import { ChatComparisonPanel } from '../../components/ui/ChatComparisonPanel';
import { AndroidQaParallelRequestsPanel } from '../../components/ui/AndroidQaParallelRequestsPanel';
import { useLLMEngine } from '../../hooks/useLLMEngine';
import { useErrorReportSheetController, type ErrorReportContext } from '@/hooks/useErrorReportSheetController';
import { useFloatingScrollInsets } from '../../hooks/useTabBarContentInset';
import { useChatTabBarVisibility } from '../../hooks/useChatTabBarVisibility';
import { useChatImageAttachments } from '../../hooks/useChatImageAttachments';
import { useChatDocumentAttachments } from '../../hooks/useChatDocumentAttachments';
import { useChatMediaAttachments } from '../../hooks/useChatMediaAttachments';
import { confirmChatModelSwitch, useChatModelSwitchGuard } from '../../hooks/useChatModelSwitchGuard';
import { useModelParametersSheetController } from '@/hooks/useModelParametersSheetController';
import { useModelRegistryRevision } from '@/hooks/useModelRegistryRevision';
import { useRouter } from 'expo-router';
import { EngineStatus, LifecycleStatus, type ModelMetadata } from '../../types/models';
import {
    ChatMessage,
    getThreadActiveModelId,
    type GenerationParamsSnapshot,
} from '../../types/chat';
import type { ChatDocumentAttachmentDraft, ChatMediaAttachmentDraft } from '../../types/attachments';
import { isPreparedVideoAttachment } from '../../utils/chatVideoAttachments';
import { isVideoPreparationAvailable } from '../../services/VideoPreparationService';
import type {
    AttachmentDraft,
    MultimodalReadinessState,
    MultimodalReadinessStatus,
    MultimodalSupportModality,
} from '../../types/multimodal';
import { getChatHardwareBannerInputs, hardwareListenerService } from '../../services/HardwareListenerService';
import { llmEngineService } from '../../services/LLMEngineService';
import { performanceMonitor } from '../../services/PerformanceMonitor';
import { registry } from '../../services/LocalStorageRegistry';
import { presetManager } from '../../services/PresetManager';
import { useChatStore } from '../../store/chatStore';
import { createModelsCatalogRoute } from '../../store/modelsCatalogTabs';
import { getShortModelLabel } from '@/utils/modelLabel';
import { AppError, getErrorMessage, getReportedErrorMessage, toAppError } from '../../services/AppError';
import {
    getGenerationParametersForModel,
    getModelLoadParametersForModel,
    getSettings,
    resetGenerationParametersForModel,
    sanitizeGenerationParameters,
    subscribeSettings,
    updateGenerationParametersForModel,
} from '../../services/SettingsStore';
import { screenLayoutMetrics } from '../../utils/themeTokens';
import { handleModelLoadMemoryPolicyError } from '../../utils/modelLoadMemoryPolicyPrompt';
import { resolveEffectiveActiveVariantNativeSupport } from '../../utils/modelCapabilities';
import { isMultimodalReadinessReusableForModel } from '../../utils/multimodalReadiness';
import type { LoadModelOptions } from '../../services/LLMEngineService';
import { useTheme } from '../../providers/ThemeProvider';
import { getReadinessStatusForProjectorLifecycle, projectorArtifactService } from '../../services/ProjectorArtifactService';
import {
    armAndroidQaGenerationGate,
    getAndroidQaGenerationEvidenceSnapshot,
    isAndroidQaGenerationEvidenceEnabled,
    isAndroidQaUiControlsVisible,
    subscribeAndroidQaGenerationEvidence,
} from '../../services/AndroidQaGenerationEvidence';
import {
    getAndroidQaInferenceSmokeEvidence,
    runAndroidQaInferenceSmoke,
    subscribeAndroidQaInferenceSmoke,
} from '../../services/AndroidQaInferenceSmoke';
import { isAndroidQaDocumentModelBootstrapEnabled } from '../../services/AndroidQaDocumentModelBootstrap';
import { isChatCatalogModel } from '@/utils/modelDiscovery';
import { getAndroidQaModelResourcesEvidence, subscribeAndroidQaModelResources, runAndroidQaModelResources } from '../../services/AndroidQaModelResources';
import { getAndroidQaStage3Evidence, subscribeAndroidQaStage3, runAndroidQaStage3 } from '../../services/AndroidQaStage3';
import { checkAndroidQaLocalToolsRecoveryAfterColdReopen, getAndroidQaLocalToolsRecoveryEvidence,
    runAndroidQaLocalToolsRecovery, subscribeAndroidQaLocalToolsRecovery, type AndroidQaLocalToolsHookActions } from '../../services/AndroidQaLocalToolsRecovery';
import { hasActiveChatGenerationWork } from '../../services/ChatGenerationService';
import { selectActiveChatPreset } from '../../services/ActiveChatPresetService';
import {
    backgroundTaskService,
    type ForegroundServiceStartFailureCategory,
    type ForegroundServiceStartStatus,
} from '../../services/BackgroundTaskService';

const AUTO_SCROLL_REARM_THRESHOLD_PX = 32;
const AUTO_SCROLL_DISARM_THRESHOLD_PX = 64;
const FALLBACK_FLASH_LIST_AUTO_SCROLL_BOTTOM_THRESHOLD_RATIO = 0.02;
const FALLBACK_TOP_K = 40;
const FALLBACK_MIN_P = 0.05;
const FALLBACK_REPETITION_PENALTY = 1;
const KEYBOARD_SPACER_SETTLE_EPSILON = 0.5;
const VISION_READINESS_TRANSLATION_KEYS: Record<MultimodalReadinessStatus, string> = {
    ready: 'chat.visionReadiness.ready',
    text_only: 'chat.visionReadiness.textOnly',
    missing_projector: 'chat.visionReadiness.missingProjector',
    ambiguous_projector: 'chat.visionReadiness.ambiguousProjector',
    projector_downloading: 'chat.visionReadiness.projectorDownloading',
    initializing: 'chat.visionReadiness.initializing',
    failed: 'chat.visionReadiness.failed',
    unsupported: 'chat.visionReadiness.unsupported',
};

function areGenerationParamsSnapshotsEqual(
    left: GenerationParamsSnapshot,
    right: GenerationParamsSnapshot,
): boolean {
    return (
        left.temperature === right.temperature
        && advancedGenerationIdentity(left) === advancedGenerationIdentity(right)
        && left.topP === right.topP
        && (left.topK ?? FALLBACK_TOP_K) === (right.topK ?? FALLBACK_TOP_K)
        && (left.minP ?? FALLBACK_MIN_P) === (right.minP ?? FALLBACK_MIN_P)
        && (
            left.repetitionPenalty ?? FALLBACK_REPETITION_PENALTY
        ) === (
            right.repetitionPenalty ?? FALLBACK_REPETITION_PENALTY
        )
        && left.maxTokens === right.maxTokens
        && (left.reasoningEffort ?? 'auto') === (right.reasoningEffort ?? 'auto')
        && (left.seed ?? null) === (right.seed ?? null)
    );
}

function getMissingAttachmentDraftIdsFromPreAppendFailure(error: unknown): Set<string> | null {
    const appError = toAppError(error);
    if (appError.code !== 'chat_attachment_missing') {
        return null;
    }

    const details = appError.details;
    const ids = new Set<string>();
    const attachmentIds = details?.attachmentIds;
    if (Array.isArray(attachmentIds)) {
        attachmentIds.forEach((attachmentId) => {
            if (typeof attachmentId === 'string' && attachmentId.length > 0) {
                ids.add(attachmentId);
            }
        });
    }

    if (typeof details?.attachmentId === 'string' && details.attachmentId.length > 0) {
        ids.add(details.attachmentId);
    }

    return ids;
}

function splitAttachmentDraftsById<T extends { id?: string }>(
    drafts: readonly T[],
    idsToMatch: ReadonlySet<string>,
): { matchedDrafts: T[]; remainingDrafts: T[] } {
    const matchedDrafts: T[] = [];
    const remainingDrafts: T[] = [];

    drafts.forEach((draft) => {
        if (draft.id && idsToMatch.has(draft.id)) {
            matchedDrafts.push(draft);
        } else {
            remainingDrafts.push(draft);
        }
    });

    return { matchedDrafts, remainingDrafts };
}

export function sanitizeDocumentFailureDisplayName(
    value: string | null | undefined,
    fallback: string,
): string {
    const normalized = (value ?? '').normalize('NFKC')
        .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
    const bounded = Array.from(normalized).slice(0, 160).join('').trimEnd();
    return bounded || fallback;
}
const IMAGE_ATTACHMENTS_NO_MODEL_REASON_KEY = 'chat.visionReadiness.noModel';
const NO_LORA_ADAPTERS: LoraProfileAdapter[] = [];
const IMAGE_ATTACHMENTS_EDITING_REASON_KEY = 'chat.visionReadiness.editingMessage';
const DOCUMENT_ATTACHMENTS_EDITING_REASON_KEY = 'chat.attachments.documentEditingDisabled';
const MEDIA_ATTACHMENTS_EDITING_REASON_KEY = 'chat.attachments.mediaEditingDisabled';
const MEDIA_ATTACHMENTS_RUNTIME_UNAVAILABLE_REASON_KEY = 'chat.attachments.mediaRuntimeUnavailable';
const VIDEO_ATTACHMENTS_REGENERATE_UNSUPPORTED_REASON_KEY = 'chat.attachments.videoRegenerateUnsupported';

function isVisionReadinessReady(readiness: MultimodalReadinessState): boolean {
    return readiness.status === 'ready' && readiness.support.includes('vision');
}

function isAudioReadinessReady(readiness: MultimodalReadinessState): boolean {
    return readiness.status === 'ready' && readiness.support.includes('audio');
}

function canSendRetainedAttachment(
    attachment: NonNullable<ChatMessage['attachments']>[number],
    readiness: MultimodalReadinessState,
): boolean {
    if (!('kind' in attachment)) {
        return isVisionReadinessReady(readiness);
    }

    switch (attachment.kind) {
        case 'audio':
            return isAudioReadinessReady(readiness);
        case 'document':
            return true;
        case 'image':
            return isVisionReadinessReady(readiness);
        case 'video':
            return isVisionReadinessReady(readiness)
                && isPreparedVideoAttachment(attachment) && isVideoPreparationAvailable();
        default:
            return false;
    }
}

type ScrollMetrics = Pick<NativeScrollEvent, 'contentOffset' | 'contentSize' | 'layoutMeasurement'>;
type AndroidKeyboardMetrics =
    | { rootTop: number }
    | { height: number; reportedScreenY: number };

function getVisionReadinessTranslationKey(status: MultimodalReadinessStatus): string {
    return VISION_READINESS_TRANSLATION_KEYS[status];
}

function resolveImageAttachmentReadinessReason({
    activeModelId,
    displayedModelId,
    isEngineReady,
    readiness,
}: {
    activeModelId?: string | null;
    displayedModelId?: string | null;
    isEngineReady: boolean;
    readiness: MultimodalReadinessState;
}): string {
    if (!displayedModelId) {
        return IMAGE_ATTACHMENTS_NO_MODEL_REASON_KEY;
    }

    if (!isEngineReady || activeModelId !== displayedModelId) {
        return 'chat.visionReadiness.initializing';
    }

    if (readiness.status === 'ready' && !readiness.support.includes('vision')) {
        return 'chat.visionReadiness.unsupported';
    }

    return getVisionReadinessTranslationKey(readiness.status);
}

function resolveAudioAttachmentReadinessReason({
    activeModelId,
    displayedModelId,
    hasDisplayedModel,
    isAudioSupported,
    isEngineReady,
    readiness,
}: {
    activeModelId?: string | null;
    displayedModelId?: string | null;
    hasDisplayedModel: boolean;
    isAudioSupported: boolean;
    isEngineReady: boolean;
    readiness: MultimodalReadinessState;
}): string | undefined {
    if (!displayedModelId || !hasDisplayedModel) {
        return 'chat.attachments.audioPickerDisabled';
    }

    if (!isAudioSupported) {
        return 'chat.attachments.audioModelUnsupported';
    }

    if (
        !isEngineReady
        || activeModelId !== displayedModelId
        || !isAudioReadinessReady(readiness)
    ) {
        return 'chat.attachments.audioRuntimeUnavailable';
    }

    return undefined;
}

function resolveRetainedRegenerateAttachmentBlockedReason({
    audioReadinessReason,
    imageReadinessReason,
    readiness,
    retainedAttachments,
}: {
    audioReadinessReason: string | undefined;
    imageReadinessReason: string;
    readiness: MultimodalReadinessState;
    retainedAttachments: ChatMessage['attachments'];
}): string {
    let hasBlockedAudio = false;
    let hasBlockedVideo = false;
    let hasBlockedVision = false;

    for (const attachment of retainedAttachments ?? []) {
        if (canSendRetainedAttachment(attachment, readiness)) {
            continue;
        }

        if ('kind' in attachment && attachment.kind === 'audio') {
            hasBlockedAudio = true;
        } else if ('kind' in attachment && attachment.kind === 'video') {
            hasBlockedVideo = true;
        } else if (!('kind' in attachment) || attachment.kind !== 'document') {
            hasBlockedVision = true;
        }
    }

    if (hasBlockedVideo) {
        return VIDEO_ATTACHMENTS_REGENERATE_UNSUPPORTED_REASON_KEY;
    }

    if (hasBlockedAudio && hasBlockedVision) {
        return MEDIA_ATTACHMENTS_RUNTIME_UNAVAILABLE_REASON_KEY;
    }

    if (hasBlockedAudio) {
        return audioReadinessReason ?? 'chat.attachments.audioRuntimeUnavailable';
    }

    return imageReadinessReason;
}

function resolveRequestedSupportFromNativeModalities(
    requestedNativeModalities: { vision: boolean; audio: boolean },
): MultimodalSupportModality[] {
    return [
        ...(requestedNativeModalities.vision ? ['vision' as const] : []),
        ...(requestedNativeModalities.audio ? ['audio' as const] : []),
    ];
}

export function resolveFallbackMultimodalReadiness(
    model: ModelMetadata | undefined,
    modelId: string | null,
): MultimodalReadinessState {
    const resolvedModelId = modelId ?? model?.id ?? '';

    if (!model) {
        return {
            modelId: resolvedModelId,
            status: 'text_only',
            support: [],
            checkedAt: 0,
        };
    }

    const requestedNativeModalities = resolveEffectiveActiveVariantNativeSupport(model);
    if (!requestedNativeModalities.vision && !requestedNativeModalities.audio) {
        return {
            modelId: resolvedModelId,
            status: 'text_only',
            support: [],
            checkedAt: 0,
        };
    }
    const requestedSupport = resolveRequestedSupportFromNativeModalities(requestedNativeModalities);
    const requestedSupportPayload = requestedSupport.length > 0 ? { requestedSupport } : null;

    const resolution = projectorArtifactService.resolveProjectorForModel(model);
    const selectedProjector = resolution.selectedProjector;
    const persistedReadiness = model.multimodalReadiness;

    if (!selectedProjector) {
        const fallbackReadiness: MultimodalReadinessState = {
            modelId: resolvedModelId,
            status: resolution.status === 'ambiguous'
                ? 'ambiguous_projector'
                : resolution.status === 'failed'
                    ? 'failed'
                    : 'missing_projector',
            support: [],
            ...requestedSupportPayload,
            failureReason: resolution.status === 'failed' ? resolution.reason : undefined,
            checkedAt: 0,
        };

        return fallbackReadiness;
    }

    const lifecycleReadiness = getReadinessStatusForProjectorLifecycle(selectedProjector);
    const status = lifecycleReadiness ?? 'initializing';

    const fallbackReadiness: MultimodalReadinessState = {
        modelId: resolvedModelId,
        status,
        projectorId: selectedProjector.id,
        projectorSize: selectedProjector.size ?? undefined,
        support: [],
        ...requestedSupportPayload,
        failureReason: status === 'failed'
            ? selectedProjector.matchReason ?? resolution.reason
            : undefined,
        checkedAt: 0,
    };

    const canReusePersistedReadiness = isMultimodalReadinessReusableForModel({
        model,
        readiness: persistedReadiness,
        projectorId: selectedProjector.id,
        requestedSupport,
        projectorCandidates: resolution.candidates,
    });
    if (
        canReusePersistedReadiness
        && lifecycleReadiness === null
        && (persistedReadiness?.status === 'ready' || persistedReadiness?.status === 'unsupported')
    ) {
        return persistedReadiness;
    }

    if (
        persistedReadiness?.status === 'failed'
        && canReusePersistedReadiness
        && status === 'initializing'
    ) {
        return persistedReadiness;
    }

    return fallbackReadiness;
}

function snapshotScrollMetrics(metrics: ScrollMetrics): ScrollMetrics {
    return {
        contentOffset: { x: metrics.contentOffset.x, y: metrics.contentOffset.y },
        contentSize: { width: metrics.contentSize.width, height: metrics.contentSize.height },
        layoutMeasurement: { width: metrics.layoutMeasurement.width, height: metrics.layoutMeasurement.height },
    };
}

export function getAndroidKeyboardOverlapCompensation({
    baseWindowHeight,
    currentWindowHeight,
    keyboardHeight,
    coveredBottomInset = 0,
    gap = screenLayoutMetrics.keyboardComposerGap,
}: {
    baseWindowHeight: number;
    currentWindowHeight: number;
    keyboardHeight: number;
    coveredBottomInset?: number;
    gap?: number;
}) {
    const resizedBySystem = Math.max(0, baseWindowHeight - currentWindowHeight);
    const reservedInsetAdjustment = Math.max(0, coveredBottomInset - gap);
    const compensation = Math.max(0, keyboardHeight - resizedBySystem - reservedInsetAdjustment);

    if (coveredBottomInset > 0) {
        return Math.max(gap, compensation);
    }

    return compensation;
}

export function getAndroidKeyboardSpacerHeight({
    viewportCompensation,
    currentSpacerHeight = 0,
    viewportBottomY,
    keyboardTopY,
    gap = screenLayoutMetrics.keyboardComposerGap,
}: {
    viewportCompensation: number;
    currentSpacerHeight?: number;
    viewportBottomY?: number | null;
    keyboardTopY?: number | null;
    gap?: number;
}) {
    if (typeof viewportBottomY === 'number' && Number.isFinite(viewportBottomY)
        && typeof keyboardTopY === 'number' && Number.isFinite(keyboardTopY)) {
        // Both edges are in React root coordinates. The viewport never includes
        // a translation from a previously committed composer offset.
        const overlap = Math.max(0, viewportBottomY + gap - keyboardTopY);

        if (Math.abs(overlap - currentSpacerHeight) < KEYBOARD_SPACER_SETTLE_EPSILON) {
            return Math.max(0, currentSpacerHeight);
        }

        return overlap;
    }

    return Math.max(viewportCompensation, currentSpacerHeight);
}

export function getAndroidKeyboardTopY({
    screenHeight,
    keyboardHeight,
    reportedScreenY,
    bottomInset = 0,
}: {
    screenHeight: number;
    keyboardHeight: number;
    reportedScreenY?: number | null;
    bottomInset?: number;
}) {
    // Compatibility path for builds without the root-relative native observer.
    // RN on Android 11+ excludes the navigation bar from the reported height.
    const height = Number.isFinite(keyboardHeight) ? Math.max(0, keyboardHeight) : 0;
    const heightDerivedTopY = Math.max(0, screenHeight - height);
    if (typeof reportedScreenY !== 'number' || !Number.isFinite(reportedScreenY)
        || reportedScreenY <= 0 || reportedScreenY >= screenHeight) {
        return Math.max(0, heightDerivedTopY - Math.max(0, bottomInset));
    }
    return Math.min(reportedScreenY, heightDerivedTopY);
}

export function isAndroidKeyboardMeasurementCurrent({
    isKeyboardVisible,
    activeMetrics,
    measuredMetrics,
}: {
    isKeyboardVisible: boolean;
    activeMetrics: AndroidKeyboardMetrics | null;
    measuredMetrics: AndroidKeyboardMetrics;
}) {
    return isKeyboardVisible && activeMetrics === measuredMetrics;
}

export function shouldFloatAndroidComposerOverContent({
    platform,
    composerPresentation,
}: {
    platform: typeof Platform.OS;
    composerPresentation: 'inline' | 'capsule';
    isKeyboardVisible: boolean;
}) {
    // Keep the focused TextInput in one native layout mode while Android opens
    // the IME. Some OEM builds drop input focus when its ancestor switches from
    // absolute positioning to normal flow during the keyboard transition.
    return platform === 'android' && composerPresentation === 'capsule';
}

export function getAndroidFloatingComposerBottomOffset({
    tabBarInset,
    androidKeyboardInset,
    isKeyboardVisible,
    gap = screenLayoutMetrics.keyboardComposerGap,
}: {
    tabBarInset: number;
    androidKeyboardInset: number;
    isKeyboardVisible: boolean;
    gap?: number;
}) {
    return isKeyboardVisible
        ? Math.max(androidKeyboardInset, gap)
        : tabBarInset;
}

export function getChatListBottomChromeInset({
    composerContainerHeight,
    tabBarInset,
    androidKeyboardInset,
    shouldFloatComposerOverContent,
    isKeyboardVisible,
}: {
    composerContainerHeight: number;
    tabBarInset: number;
    androidKeyboardInset: number;
    shouldFloatComposerOverContent: boolean;
    isKeyboardVisible: boolean;
}) {
    if (!shouldFloatComposerOverContent) {
        return tabBarInset;
    }

    return composerContainerHeight + getAndroidFloatingComposerBottomOffset({
        tabBarInset,
        androidKeyboardInset,
        isKeyboardVisible,
    }) + screenLayoutMetrics.floatingComposerListGap;
}

export function shouldRenderAndroidKeyboardSpacer({
    platform,
    shouldFloatComposerOverContent,
    androidKeyboardInset,
}: {
    platform: typeof Platform.OS;
    shouldFloatComposerOverContent: boolean;
    androidKeyboardInset: number;
}) {
    return platform === 'android' && !shouldFloatComposerOverContent && androidKeyboardInset > 0;
}

export function getChatWarmupBannerBottomOffset({
    composerContainerHeight,
    tabBarInset,
    androidKeyboardInset,
    shouldFloatComposerOverContent,
    isKeyboardVisible = false,
}: {
    composerContainerHeight: number;
    tabBarInset: number;
    androidKeyboardInset: number;
    shouldFloatComposerOverContent: boolean;
    isKeyboardVisible?: boolean;
}) {
    return composerContainerHeight + (shouldFloatComposerOverContent
        ? getAndroidFloatingComposerBottomOffset({
            tabBarInset,
            androidKeyboardInset,
            isKeyboardVisible,
        })
        : androidKeyboardInset);
}

export function getNextShouldStickToBottom(
    currentValue: boolean,
    metrics: ScrollMetrics,
    isUserInteracting: boolean,
) {
    if (!isUserInteracting) {
        return currentValue;
    }

    const contentHeight = metrics.contentSize.height;
    const viewportHeight = metrics.layoutMeasurement.height;
    const offsetY = metrics.contentOffset.y;

    if (!Number.isFinite(contentHeight) || !Number.isFinite(viewportHeight) || !Number.isFinite(offsetY)) {
        return currentValue;
    }

    const distanceFromBottom = Math.max(
        contentHeight - viewportHeight - offsetY,
        0,
    );

    if (distanceFromBottom <= AUTO_SCROLL_REARM_THRESHOLD_PX) {
        return true;
    }

    if (distanceFromBottom >= AUTO_SCROLL_DISARM_THRESHOLD_PX) {
        return false;
    }

    // Hysteresis band: keep the previous value to avoid jitter.
    return currentValue;
}

export function getFlashListAutoScrollBottomThreshold(viewportHeight: number) {
    if (viewportHeight <= 0) {
        return FALLBACK_FLASH_LIST_AUTO_SCROLL_BOTTOM_THRESHOLD_RATIO;
    }

    return Math.min(1, AUTO_SCROLL_REARM_THRESHOLD_PX / viewportHeight);
}

export function handleAndroidBackNavigation({
    canGoBack,
    onGoBack,
}: {
    canGoBack: boolean;
    onGoBack: () => void;
}) {
    if (!canGoBack) {
        return false;
    }

    onGoBack();
    return true;
}

function AndroidQaGenerationEvidenceSurface({
    documentDraftCount,
    topInset,
    getHookActions,
    isDocumentPreparationActive,
    onOpenTtsPreview,
    isTtsPreviewOpen,
}: {
    documentDraftCount: number;
    topInset: number;
    getHookActions: () => AndroidQaLocalToolsHookActions & AndroidQaDocumentIndexHookActions;
    isDocumentPreparationActive?: boolean;
    onOpenTtsPreview: (flow: TtsFlow) => void;
    isTtsPreviewOpen: boolean;
}) {
    if (!isAndroidQaGenerationEvidenceEnabled()) {
        return null;
    }
    return (
        <EnabledAndroidQaGenerationEvidenceSurface
            documentDraftCount={documentDraftCount}
            topInset={topInset}
            getHookActions={getHookActions}
            isDocumentPreparationActive={isDocumentPreparationActive}
            onOpenTtsPreview={onOpenTtsPreview}
            isTtsPreviewOpen={isTtsPreviewOpen}
        />
    );
}

function EnabledAndroidQaGenerationEvidenceSurface({
    documentDraftCount,
    topInset,
    getHookActions,
    isDocumentPreparationActive = false,
    onOpenTtsPreview,
    isTtsPreviewOpen,
}: {
    documentDraftCount: number;
    topInset: number;
    getHookActions: () => AndroidQaLocalToolsHookActions & AndroidQaDocumentIndexHookActions;
    isDocumentPreparationActive?: boolean;
    onOpenTtsPreview: (flow: TtsFlow) => void;
    isTtsPreviewOpen: boolean;
}) {
    const { t } = useTranslation();
    const inferenceEvidence = useSyncExternalStore(
        subscribeAndroidQaInferenceSmoke,
        getAndroidQaInferenceSmokeEvidence,
        getAndroidQaInferenceSmokeEvidence,
    );
    const resourceEvidence = useSyncExternalStore(
        subscribeAndroidQaModelResources, getAndroidQaModelResourcesEvidence, getAndroidQaModelResourcesEvidence,
    );
    const localToolsHistoryMarker = useSyncExternalStore(subscribeAndroidQaLocalToolsHistory, getAndroidQaLocalToolsHistoryMarker, getAndroidQaLocalToolsHistoryMarker);
    const localToolsEvidence = useSyncExternalStore(subscribeAndroidQaLocalTools, getAndroidQaLocalToolsEvidence, getAndroidQaLocalToolsEvidence);
    const recoveryEvidence = useSyncExternalStore(subscribeAndroidQaLocalToolsRecovery, getAndroidQaLocalToolsRecoveryEvidence, getAndroidQaLocalToolsRecoveryEvidence);
    const stage3Evidence = useSyncExternalStore(subscribeAndroidQaStage3, getAndroidQaStage3Evidence, getAndroidQaStage3Evidence);
    const documentRetrievalQaEvidence = useSyncExternalStore(subscribeAndroidQaDocumentRetrieval,
        getAndroidQaDocumentRetrievalEvidence, getAndroidQaDocumentRetrievalEvidence);
    const documentIndexPublicationQaEvidence = useSyncExternalStore(subscribeAndroidQaDocumentIndexPublication,
        getAndroidQaDocumentIndexPublicationEvidence, getAndroidQaDocumentIndexPublicationEvidence);
    const ttsQaEvidence = useSyncExternalStore(subscribeAndroidQaTts, getAndroidQaTtsEvidence, getAndroidQaTtsEvidence);
    const ttsPlaybackState = useSyncExternalStore(ttsService.subscribe, ttsService.getState, ttsService.getState);
    const isRetrievalQaBusy = documentRetrievalQaEvidence.status === 'running'
        || documentIndexPublicationQaEvidence.status === 'running' || isDocumentPreparationActive;
    const isAnyNativeQaBusy = isRetrievalQaBusy || recoveryEvidence.status === 'running' || localToolsEvidence.status === 'running'
        || stage3Evidence.status === 'running' || resourceEvidence.status === 'running' || inferenceEvidence.status === 'running'
        || ttsQaEvidence.status === 'running' || ttsQaEvidence.requiresForceStop;
    const [backgroundTaskState, setBackgroundTaskState] = useState<
        'idle' | 'starting' | ForegroundServiceStartStatus
    >('idle');
    const [backgroundTaskFailureCategory, setBackgroundTaskFailureCategory] = useState<
        ForegroundServiceStartFailureCategory | null
    >(null);
    const [isHiddenForVisualCapture, setIsHiddenForVisualCapture] = useState(false);
    const qaBackgroundRequest = useRef<symbol | null>(null);
    const evidence = useSyncExternalStore(
        subscribeAndroidQaGenerationEvidence,
        getAndroidQaGenerationEvidenceSnapshot,
        getAndroidQaGenerationEvidenceSnapshot,
    );

    const startQaBackgroundTask = useCallback(async () => {
        if (qaBackgroundRequest.current || backgroundTaskService.isTaskActive('inference')) return;
        const request = Symbol();
        qaBackgroundRequest.current = request;
        setBackgroundTaskState('starting');
        setBackgroundTaskFailureCategory(null);
        const outcome = await backgroundTaskService.startBackgroundInference(
            'Android QA foreground service',
            { requireServiceStart: true },
        );
        if (qaBackgroundRequest.current !== request) return;
        setBackgroundTaskState(outcome.status);
        setBackgroundTaskFailureCategory(outcome.failureCategory ?? null);
        if (!outcome.requirementSatisfied) {
            qaBackgroundRequest.current = null;
            if (outcome.status !== 'skipped_no_active_task') await backgroundTaskService.stopBackgroundTask('inference');
        }
    }, []);

    const stopQaBackgroundTask = useCallback(async () => {
        if (!qaBackgroundRequest.current) return;
        qaBackgroundRequest.current = null;
        await backgroundTaskService.stopBackgroundTask('inference');
        if (qaBackgroundRequest.current) return;
        setBackgroundTaskState('idle');
        setBackgroundTaskFailureCategory(null);
    }, []);

    useEffect(() => () => {
        if (!qaBackgroundRequest.current) return;
        qaBackgroundRequest.current = null;
        if (backgroundTaskService.isTaskActive('inference')) void backgroundTaskService.stopBackgroundTask('inference');
    }, []);

    useFocusEffect(useCallback(() => () => {
        setIsHiddenForVisualCapture(false);
    }, []));

    if (isHiddenForVisualCapture) {
        return null;
    }

    return (
        <View
            testID="chat-qa-generation-evidence"
            style={[styles.androidQaEvidenceSurface, { marginTop: topInset }]}
        >
            <View
                accessible
                accessibilityLabel={`chat-qa-document-draft-count-${documentDraftCount}`}
                collapsable={false}
                testID={`chat-qa-document-draft-count-${documentDraftCount}`}
                style={styles.androidQaEvidenceMarker}
            />
            {!isTtsPreviewOpen ? <View accessible collapsable={false} testID="chat-qa-tts-playback-state"
                accessibilityLabel={getTtsQaPlaybackMarker(ttsPlaybackState)} style={styles.androidQaEvidenceMarker} /> : null}
            {isAndroidQaUiControlsVisible() ? <View style={styles.androidQaEvidenceActions}>
                <AndroidQaParallelRequestsPanel />
                {isAndroidQaDocumentModelBootstrapEnabled() ? (
                    <>
                        <Button
                            size="xs"
                            action="secondary"
                            testID="chat-qa-run-inference-smoke"
                            disabled={isAnyNativeQaBusy || resourceEvidence.status === 'running' || inferenceEvidence.status === 'running'}
                            onPress={() => void runAndroidQaInferenceSmoke()}
                        >
                            <ButtonText>QA inference</ButtonText>
                        </Button>
                        <View
                            accessible
                            collapsable={false}
                            testID="chat-qa-inference-smoke-evidence"
                            accessibilityLabel={JSON.stringify(inferenceEvidence)}
                            style={styles.androidQaEvidenceMarker}
                        />
                        <Button size="xs" action="secondary" testID="chat-qa-run-model-resources"
                            disabled={isAnyNativeQaBusy || resourceEvidence.status === 'running' || inferenceEvidence.status === 'running'}
                            onPress={() => void runAndroidQaModelResources()}>
                            <ButtonText>{t('resources.qaCheck')}</ButtonText>
                        </Button>
                        <View accessible collapsable={false} testID="chat-qa-model-resources-evidence"
                            accessibilityLabel={JSON.stringify(resourceEvidence)} style={styles.androidQaEvidenceMarker} />
                        <Button size="xs" action="secondary" testID="chat-qa-run-stage3"
                            disabled={isAnyNativeQaBusy || stage3Evidence.status === 'running' || resourceEvidence.status === 'running' || inferenceEvidence.status === 'running'}
                            onPress={() => void runAndroidQaStage3()}><ButtonText>QA Stage 3</ButtonText></Button>
                        <AndroidQaAudioStage7Panel />
                        <Button size="xs" action="secondary" testID="chat-qa-run-local-tools"
                            disabled={isAnyNativeQaBusy || localToolsEvidence.status === 'running' || stage3Evidence.status === 'running' || resourceEvidence.status === 'running' || inferenceEvidence.status === 'running'}
                            onPress={() => void runAndroidQaLocalTools()}><ButtonText>QA Local Tools</ButtonText></Button>
                        <View accessible collapsable={false} testID="chat-qa-local-tools-history"
                            accessibilityLabel={localToolsHistoryMarker} style={styles.androidQaEvidenceMarker} />
                        <View accessible collapsable={false} testID="chat-qa-local-tools-evidence"
                            accessibilityLabel={JSON.stringify(localToolsEvidence)} style={styles.androidQaEvidenceMarker} />
                        <Button size="xs" action="secondary" testID="chat-qa-run-local-tools-recovery"
                            disabled={isAnyNativeQaBusy || recoveryEvidence.status !== 'idle' || localToolsEvidence.status === 'running' || stage3Evidence.status === 'running' || resourceEvidence.status === 'running' || inferenceEvidence.status === 'running'}
                            onPress={() => void runAndroidQaLocalToolsRecovery(getHookActions)}><ButtonText>QA tool recovery</ButtonText></Button>
                        <Button size="xs" action="secondary" testID="chat-qa-check-local-tools-cold-recovery"
                            disabled={isAnyNativeQaBusy || recoveryEvidence.status !== 'idle'}
                            onPress={() => void checkAndroidQaLocalToolsRecoveryAfterColdReopen()}><ButtonText>QA cold recovery</ButtonText></Button>
                        <View accessible collapsable={false} testID="chat-qa-local-tools-recovery-evidence"
                            accessibilityLabel={JSON.stringify(recoveryEvidence)} style={styles.androidQaEvidenceMarker} />
                        <View accessible collapsable={false} testID="chat-qa-stage3-evidence"
                            accessibilityLabel={JSON.stringify(stage3Evidence)} style={styles.androidQaEvidenceMarker} />
                        <Button size="xs" action="secondary" testID="chat-qa-run-tts-tokens"
                            disabled={isAnyNativeQaBusy || ttsQaEvidence.requiresForceStop
                                || !['idle', 'native_passed', 'failed'].includes(ttsQaEvidence.status)}
                            onPress={() => void runAndroidQaTts('tokens')}><ButtonText>QA TTS tokens</ButtonText></Button>
                        <Button size="xs" action="secondary" testID="chat-qa-run-tts-continuous"
                            disabled={isAnyNativeQaBusy || ttsQaEvidence.requiresForceStop
                                || !['idle', 'native_passed', 'failed'].includes(ttsQaEvidence.status)}
                            onPress={() => void runAndroidQaTts('continuous_embd')}><ButtonText>QA TTS continuous</ButtonText></Button>
                        <Button size="xs" action="secondary" testID="chat-qa-run-tts-playback"
                            disabled={isAnyNativeQaBusy || ttsQaEvidence.requiresForceStop}
                            onPress={() => void runAndroidQaTtsPlayback()}><ButtonText>QA TTS playback</ButtonText></Button>
                        <Button size="xs" action="secondary" testID="chat-qa-continue-tts-clip"
                            disabled={ttsQaEvidence.status !== 'running' || ttsQaEvidence.phase !== 'awaiting_clip_copy'}
                            onPress={continueAndroidQaTts}><ButtonText>QA continue clip copy</ButtonText></Button>
                        <Button size="xs" action="secondary" testID="chat-qa-continue-tts-playback"
                            disabled={ttsQaEvidence.status !== 'running' || ttsQaEvidence.phase !== 'awaiting_public_controls'}
                            onPress={continueAndroidQaTts}><ButtonText>QA finish playback controls</ButtonText></Button>
                        <View accessible collapsable={false} testID="chat-qa-tts-evidence"
                            accessibilityLabel={JSON.stringify(ttsQaEvidence)} style={styles.androidQaEvidenceMarker} />
                        {(ttsQaEvidence.status === 'native_passed' || ttsQaEvidence.phase === 'awaiting_public_controls') && ttsQaEvidence.flow ? (
                            <Button size="xs" action="secondary" testID="chat-qa-open-tts-preview"
                                disabled={(isAnyNativeQaBusy && ttsQaEvidence.phase !== 'awaiting_public_controls') || ttsQaEvidence.requiresForceStop}
                                onPress={() => onOpenTtsPreview(ttsQaEvidence.flow!)}>
                                <ButtonText>QA ordinary speech preview</ButtonText>
                            </Button>
                        ) : null}
                        <Button size="xs" action="secondary" testID="chat-qa-run-document-retrieval"
                            disabled={documentRetrievalQaEvidence.status !== 'idle' || isAnyNativeQaBusy}
                            onPress={() => void runAndroidQaDocumentRetrieval()}><ButtonText>QA Document Search</ButtonText></Button>
                        <Button size="xs" action="secondary" testID="chat-qa-check-document-retrieval-cold"
                            disabled={documentRetrievalQaEvidence.status !== 'idle' || isAnyNativeQaBusy}
                            onPress={() => void checkAndroidQaDocumentRetrievalAfterColdReopen()}><ButtonText>QA search cold reuse</ButtonText></Button>
                        <View accessible collapsable={false} testID="chat-qa-document-retrieval-evidence"
                            accessibilityLabel={JSON.stringify(documentRetrievalQaEvidence)} style={styles.androidQaEvidenceMarker} />
                        <Button size="xs" action="secondary" testID="chat-qa-run-document-index-publication"
                            disabled={documentIndexPublicationQaEvidence.status !== 'idle' || isAnyNativeQaBusy}
                            onPress={() => void runAndroidQaDocumentIndexPublication(getHookActions)}><ButtonText>QA index publication</ButtonText></Button>
                        <Button size="xs" action="secondary" testID="chat-qa-check-document-index-publication-cold"
                            disabled={documentIndexPublicationQaEvidence.status !== 'idle' || isAnyNativeQaBusy}
                            onPress={() => void checkAndroidQaDocumentIndexPublicationAfterColdReopen(getHookActions)}><ButtonText>QA index cold retention</ButtonText></Button>
                        <View accessible collapsable={false} testID="chat-qa-document-index-publication-evidence"
                            accessibilityLabel={JSON.stringify(documentIndexPublicationQaEvidence)} style={styles.androidQaEvidenceMarker} />
                    </>
                ) : null}
                <Button
                    size="xs"
                    action="secondary"
                    accessibilityLabel="chat-qa-hide-generation-evidence-action"
                    testID="chat-qa-hide-generation-evidence"
                    onPress={() => setIsHiddenForVisualCapture(true)}
                >
                    <ButtonText>QA hide</ButtonText>
                </Button>
                <Button
                    size="xs"
                    action="secondary"
                    testID="chat-qa-arm-during-document-preparation"
                    onPress={() => armAndroidQaGenerationGate('during-document-preparation')}
                >
                    <ButtonText>QA document</ButtonText>
                </Button>
                <Button
                    size="xs"
                    action="secondary"
                    testID="chat-qa-arm-before-first-output"
                    onPress={() => armAndroidQaGenerationGate('before-first-output')}
                >
                    <ButtonText>QA pre-output</ButtonText>
                </Button>
                <Button
                    size="xs"
                    action="secondary"
                    testID="chat-qa-arm-after-first-durable-output"
                    onPress={() => armAndroidQaGenerationGate('after-first-durable-output')}
                >
                    <ButtonText>QA first patch</ButtonText>
                </Button>
                {Platform.OS === 'android' ? (
                    <>
                        <Button
                            size="xs"
                            action="secondary"
                            testID="chat-qa-start-background-task"
                            onPress={() => void startQaBackgroundTask()}
                        >
                            <ButtonText>QA start FGS</ButtonText>
                        </Button>
                        <Button
                            size="xs"
                            action="secondary"
                            testID="chat-qa-stop-background-task"
                            onPress={() => void stopQaBackgroundTask()}
                        >
                            <ButtonText>QA stop FGS</ButtonText>
                        </Button>
                    </>
                ) : null}
            </View> : null}
            {Platform.OS === 'android' ? (
                <>
                    <View
                        accessible
                        accessibilityLabel={`chat-qa-background-task-state-${backgroundTaskState}`}
                        collapsable={false}
                        testID={`chat-qa-background-task-state-${backgroundTaskState}`}
                        style={styles.androidQaEvidenceMarker}
                    />
                    {backgroundTaskFailureCategory ? (
                        <View
                            accessible
                            accessibilityLabel={`chat-qa-background-task-failure-${backgroundTaskFailureCategory}`}
                            collapsable={false}
                            testID={`chat-qa-background-task-failure-${backgroundTaskFailureCategory}`}
                            style={styles.androidQaEvidenceMarker}
                        />
                    ) : null}
                </>
            ) : null}
            {evidence.armedGate ? (
                <View
                    accessible
                    accessibilityLabel={`chat-qa-generation-armed-${evidence.armedGate}`}
                    collapsable={false}
                    testID={`chat-qa-generation-armed-${evidence.armedGate}`}
                    style={styles.androidQaEvidenceMarker}
                />
            ) : null}
            {evidence.activeGate ? (
                <View
                    accessible
                    accessibilityLabel={`chat-qa-generation-gate-${evidence.activeGate.phase}-${evidence.activeGate.operationId}`}
                    collapsable={false}
                    testID={`chat-qa-generation-gate-${evidence.activeGate.phase}-${evidence.activeGate.operationId}`}
                    style={styles.androidQaEvidenceMarker}
                />
            ) : null}
            {evidence.preparedGeneration ? (
                <>
                    <View
                        accessible
                        accessibilityLabel={`chat-prepared-generation-${evidence.preparedGeneration.userMessageId}-${evidence.preparedGeneration.assistantMessageId}`}
                        collapsable={false}
                        testID={`chat-prepared-generation-${evidence.preparedGeneration.userMessageId}-${evidence.preparedGeneration.assistantMessageId}`}
                        style={styles.androidQaEvidenceMarker}
                    />
                    {evidence.preparedGeneration.attachments.map((attachment) => (
                        <View
                            key={`${attachment.kind}:${attachment.id}`}
                            accessible
                            accessibilityLabel={`chat-prepared-attachment-${evidence.preparedGeneration?.assistantMessageId}-${attachment.kind}-${attachment.id}`}
                            collapsable={false}
                            testID={`chat-prepared-attachment-${evidence.preparedGeneration?.assistantMessageId}-${attachment.kind}-${attachment.id}`}
                            style={styles.androidQaEvidenceMarker}
                        />
                    ))}
                    {(evidence.preparedGeneration.documentSentinelIds ?? []).map((sentinelId) => (
                        <View
                            key={sentinelId}
                            accessible
                            accessibilityLabel={`chat-prepared-document-sentinel-${sentinelId}`}
                            collapsable={false}
                            testID={`chat-prepared-document-sentinel-${sentinelId}`}
                            style={styles.androidQaEvidenceMarker}
                        />
                    ))}
                </>
            ) : null}
        </View>
    );
}

function subscribeAndroidQaSpeechOwnership(listener: () => void): () => void {
    const releaseTts = subscribeAndroidQaTts(listener);
    const releaseStage7 = subscribeAndroidQaAudioStage7(listener);
    return () => { releaseTts(); releaseStage7(); };
}

function isAndroidQaTtsBlockingPublicSpeech(): boolean {
    const stage7 = getAndroidQaAudioStage7Evidence();
    if (isAndroidQaAudioStage7Enabled() && (stage7.status === 'running' || stage7.requiresForceStop)) return true;
    if (!isAndroidQaGenerationEvidenceEnabled()) return false;
    const evidence = getAndroidQaTtsEvidence();
    return evidence.status === 'running' || evidence.phase === 'awaiting_clip_copy' || evidence.requiresForceStop;
}

function isAndroidQaThreadModelReserved(ttsBusy?: boolean): boolean {
    if (!isAndroidQaDocumentModelBootstrapEnabled()) return false;
    // A cold reopen resets the inference smoke state. The tool recovery hook
    // reloads its fixture before changing the active thread, so check it directly.
    const tools = getAndroidQaLocalToolsEvidence();
    const recovery = getAndroidQaLocalToolsRecoveryEvidence();
    const retrieval = getAndroidQaDocumentRetrievalEvidence();
    const publication = getAndroidQaDocumentIndexPublicationEvidence();
    return (ttsBusy ?? isAndroidQaTtsBlockingPublicSpeech())
        || getAndroidQaInferenceSmokeEvidence().status !== 'idle'
        || tools.status !== 'idle' || tools.requiresForceStop
        || recovery.status !== 'idle' || recovery.requiresForceStop
        || retrieval.status !== 'idle' || retrieval.requiresForceStop
        || publication.status !== 'idle' || publication.requiresForceStop;
}

type SpeechPreview = {
    id: number; text: string; reason?: PreparedSpeechText['reason'];
    source?: { threadId: string; messageId: string }; originalContent?: string;
};

type SpeechReturn = {
    preview: Omit<SpeechPreview, 'id'>;
    threadId: string | null;
    newThreadRevision: number;
    blurred: boolean;
};

function isSpeechReturnCurrent(pending: SpeechReturn): boolean {
    const chat = useChatStore.getState();
    if (chat.activeThreadId !== pending.threadId || chat.newThreadRevision !== pending.newThreadRevision) return false;
    const thread = pending.threadId ? chat.threads[pending.threadId] : undefined;
    if (pending.threadId && !thread) return false;
    const { source, originalContent } = pending.preview;
    if (!source) return true;
    const message = thread?.messages.find(item => item.id === source.messageId);
    return source.threadId === pending.threadId && message?.role === 'assistant'
        && message.state === 'complete' && message.content === originalContent;
}

const ChatScreenContent = () => {
    const {
        activeThread,
        messages,
        messageListRevision,
        isGenerating,
        isStoppingGeneration,
        isPreparingDocuments,
        hasPendingDocumentPreparation,
        shouldOfferSummary,
        truncatedMessageCount,
        appendUserMessage,
        deleteMessage,
        stopGeneration,
        regenerateFromUserMessage,
        regenerateLastResponse,
        startNewChat,
    } = useChatSession();
    const qaHookActions = useRef<AndroidQaLocalToolsHookActions & AndroidQaDocumentIndexHookActions>({ appendUserMessage, regenerateFromUserMessage,
        regenerateLastResponse, stopGeneration });
    qaHookActions.current = { appendUserMessage, regenerateFromUserMessage, regenerateLastResponse, stopGeneration };
    const getQaHookActions = useCallback(() => qaHookActions.current, []);
    const getRetrievalStatus = useCallback(() => getDocumentRetrievalStatus(activeThread?.id ?? ''), [activeThread?.id]);
    const retrievalStatus = useSyncExternalStore(subscribeDocumentRetrievalStatus, getRetrievalStatus, getRetrievalStatus);
    const [retrievalPreparationOwner, setRetrievalPreparationOwner] = useState<string | null>(null);
    const retrievalPreparationOwnerRef = useRef<string | null>(null);
    const isPreparingRetrieval = retrievalPreparationOwner !== null
        || retrievalStatus.preparation?.phase === 'preparing' || retrievalStatus.preparation?.phase === 'cancelling';
    const [actionPanel, setActionPanel] = useState<ChatActionPanel>(null);
    const comparisonController = useChatComparison();
    const closeComparison = comparisonController.close;
    const comparisonThreadReason = useMemo(() => comparisonUnavailableReason(activeThread), [activeThread]);
    const isGenerationBusy = isGenerating || isStoppingGeneration || isPreparingDocuments || isPreparingRetrieval
        || comparisonController.isBusy;
    usePreventRemove(isPreparingDocuments || isPreparingRetrieval, () => undefined);
    useEffect(() => () => {
        if (activeThread?.id) cancelDocumentRetrievalPreparation(activeThread.id);
    }, [activeThread?.id]);
    const { state: engineState, loadModel } = useLLMEngine();
    const { t } = useTranslation();
    const { resolvedTheme } = useTheme();
    const modelRegistryRevision = useModelRegistryRevision();
    const router = useRouter();
    const { openErrorReport, sheetProps: errorReportSheetProps } = useErrorReportSheetController();
    const { paddingTop: headerInset, paddingBottom: tabBarInset } = useFloatingScrollInsets();
    const tabBarHeight = useBottomTabBarHeight();
    const { bottom: systemBottomInset } = useSafeAreaInsets();
    const isScreenFocused = useIsFocused();
    useFocusEffect(useCallback(() => closeComparison, [closeComparison]));
    const isTtsQaBusy = useSyncExternalStore(subscribeAndroidQaSpeechOwnership,
        isAndroidQaTtsBlockingPublicSpeech, isAndroidQaTtsBlockingPublicSpeech);
    const newThreadRevision = useChatStore((state) => state.newThreadRevision);
    const [speechPreview, setSpeechPreview] = useState<SpeechPreview | null>(null);
    const speechReturn = useRef<SpeechReturn | null>(null);
    const [speechCleanupPending, setSpeechCleanupPending] = useState(false);
    const [speechUiError, setSpeechUiError] = useState<TtsErrorCode | 'unsafe_content'>();
    const speechVersion = useRef(0);
    const referencePickerHandoff = useRef<{
        onAppState: (next: string) => void; revoke: () => void;
    } | null>(null);
    const speechMounted = useRef(true);
    const speechCleanupFailed = useRef(false);
    const speechFocused = useRef(isScreenFocused);
    speechFocused.current = isScreenFocused;
    const onSpeechCleanupFailure = useCallback(() => {
        speechReturn.current = null;
        speechCleanupFailed.current = true;
        if (speechMounted.current) setSpeechUiError('storage_failed');
    }, []);
    const cancelSpeech = useCallback((reason?: 'blur') => {
        const pending = speechReturn.current;
        if (reason === 'blur' && pending && !pending.blurred) pending.blurred = true;
        else speechReturn.current = null;
        referencePickerHandoff.current?.revoke();
        const version = ++speechVersion.current;
        if (speechMounted.current) {
            setSpeechPreview(null);
            setSpeechCleanupPending(true);
        }
        const work = ttsService.cancelAndClear();
        void work.then(() => {
            if (speechMounted.current && version === speechVersion.current && !speechCleanupFailed.current) {
                setSpeechCleanupPending(false);
            }
        }, onSpeechCleanupFailure);
        return work;
    }, [onSpeechCleanupFailure]);
    useEffect(() => {
        speechMounted.current = true;
        // A rapid switch away and back can be batched into a single render.
        const unsubscribe = useChatStore.subscribe(() => {
            if (speechReturn.current && !isSpeechReturnCurrent(speechReturn.current)) speechReturn.current = null;
        });
        const listener = AppState.addEventListener('change', next => {
            if (next !== 'active') speechReturn.current = null;
            if (referencePickerHandoff.current) referencePickerHandoff.current.onAppState(next);
            else if (next !== 'active') void cancelSpeech().catch(() => undefined);
        });
        return () => {
            speechMounted.current = false;
            unsubscribe();
            listener.remove();
            void cancelSpeech().catch(() => undefined);
        };
    }, [cancelSpeech]);
    const beginReferencePickerHandoff = useCallback(() => {
        if (!speechMounted.current || !speechFocused.current || speechCleanupFailed.current
            || speechPreview?.id !== speechVersion.current || AppState.currentState !== 'active'
            || referencePickerHandoff.current) throw new TtsError('cancelled');
        const version = speechVersion.current;
        const threadId = useChatStore.getState().activeThreadId;
        const source = speechPreview.source;
        const originalContent = speechPreview.originalContent;
        let live = true;
        let drain = Promise.resolve();
        let finish: ((error?: TtsError) => void) | undefined;
        const assertCurrent = () => {
            if (!live || !speechMounted.current || !speechFocused.current || speechCleanupFailed.current
                || version !== speechVersion.current || useChatStore.getState().activeThreadId !== threadId) throw new TtsError('cancelled');
            if (source) {
                const message = useChatStore.getState().threads[source.threadId]?.messages.find(item => item.id === source.messageId);
                if (message?.role !== 'assistant' || message.state !== 'complete' || message.content !== originalContent) throw new TtsError('cancelled');
            }
        };
        const token = {
            revoke: () => {
                if (!live) return;
                live = false;
                if (referencePickerHandoff.current === token) referencePickerHandoff.current = null;
                finish?.(new TtsError('cancelled'));
            },
            onAppState: (next: string) => {
                if (next === 'active') finish?.();
                else {
                    // The picker keeps only its editor. Native speech is still cancelled.
                    drain = ttsService.cancelAndClear();
                    void drain.catch(() => { onSpeechCleanupFailure(); token.revoke(); });
                }
            },
        };
        referencePickerHandoff.current = token;
        return {
            release: token.revoke,
            waitForForeground: async () => {
                assertCurrent();
                if (AppState.currentState !== 'active') {
                    await new Promise<void>((resolve, reject) => {
                        const timer = setTimeout(() => finish?.(new TtsError('cancelled')), 5000);
                        finish = error => {
                            clearTimeout(timer);
                            finish = undefined;
                            if (error) reject(error); else resolve();
                        };
                        // The screen's existing AppState listener owns notifications.
                        if (AppState.currentState === 'active') finish();
                    });
                }
                await drain;
                assertCurrent();
                if (AppState.currentState !== 'active') throw new TtsError('cancelled');
            },
        };
    }, [onSpeechCleanupFailure, speechPreview]);
    useFocusEffect(useCallback(() => () => {
        // Only the first blur after opening voice settings may keep the editor text.
        void cancelSpeech('blur').catch(() => undefined);
    }, [cancelSpeech]));
    useEffect(() => {
        const pending = speechReturn.current;
        if (!pending?.blurred || !isScreenFocused || speechCleanupPending) return;
        speechReturn.current = null;
        if (!speechMounted.current || speechCleanupFailed.current || AppState.currentState !== 'active'
            || isGenerationBusy || isTtsQaBusy || !isSpeechReturnCurrent(pending)) return;
        setSpeechPreview({ ...pending.preview, id: ++speechVersion.current });
    }, [isGenerationBusy, isScreenFocused, isTtsQaBusy, speechCleanupPending]);
    useEffect(() => {
        const threadId = activeThread?.id ?? null;
        return () => {
            const chat = useChatStore.getState();
            if (chat.activeThreadId !== threadId || chat.newThreadRevision !== newThreadRevision) {
                void cancelSpeech().catch(() => undefined);
            }
        };
    }, [activeThread?.id, cancelSpeech, newThreadRevision]);
    useEffect(() => {
        if (!speechPreview?.source) return;
        const message = messages.find(item => item.id === speechPreview.source?.messageId);
        if (activeThread?.id !== speechPreview.source.threadId || message?.state !== 'complete'
            || message.role !== 'assistant' || message.content !== speechPreview.originalContent) {
            void cancelSpeech().catch(() => undefined);
        }
    }, [activeThread?.id, cancelSpeech, messages, speechPreview]);
    const openSpeechPreview = useCallback((messageId?: string, qaFlow?: TtsFlow) => {
        speechReturn.current = null;
        if (isGenerationBusy || isAndroidQaTtsBlockingPublicSpeech()
            || speechCleanupFailed.current || !speechFocused.current) return;
        const qaSeedCurrent = () => !qaFlow || (isAndroidQaGenerationEvidenceEnabled()
            && getAndroidQaTtsEvidence().status === 'native_passed' && getAndroidQaTtsEvidence().flow === qaFlow);
        if (!qaSeedCurrent()) return;
        const qaTexts = qaFlow ? ttsQaFixtures.fixtures.find(fixture => fixture.flow === qaFlow)?.acceptanceTexts : undefined;
        // UI hierarchy reads take time. A short paragraph leaves time to tap
        // Pause before EOF while keeping the same reviewed synthetic inputs.
        const qaSeed = qaTexts?.slice(0, qaFlow === 'tokens' ? 3 : 2).map(item => item.text).join(' ');
        if (qaFlow && (!qaSeed || qaSeed.length > 240)) return;
        const chat = useChatStore.getState();
        const thread = chat.activeThreadId ? chat.threads[chat.activeThreadId] : undefined;
        const message = messageId ? thread?.messages.find(item => item.id === messageId) : undefined;
        if (messageId && (!message || message.role !== 'assistant' || message.state !== 'complete')) return;
        let prepared: PreparedSpeechText;
        try {
            prepared = prepareSpeechText(qaSeed ?? message?.content ?? '', {
                structured: Boolean(message?.structuredOutput && ['json_object', 'json_schema', 'gbnf'].includes(message.structuredOutput.mode)),
            });
        } catch {
            setSpeechUiError('unsafe_content');
            return;
        }
        const work = cancelSpeech();
        const captured = speechVersion.current;
        const threadId = chat.activeThreadId;
        setSpeechUiError(undefined);
        void work.then(() => {
            if (!speechMounted.current || captured !== speechVersion.current || !speechFocused.current
                || isAndroidQaTtsBlockingPublicSpeech() || speechCleanupFailed.current
                || !qaSeedCurrent() || useChatStore.getState().activeThreadId !== threadId) return;
            if (message && threadId) {
                const live = useChatStore.getState().threads[threadId]?.messages.find(item => item.id === message.id);
                if (live?.state !== 'complete' || live.content !== message.content) return;
            }
            setSpeechPreview({ id: captured, text: prepared.text, reason: prepared.requiresReview ? prepared.reason : undefined,
                ...(message && threadId ? { source: { threadId, messageId: message.id }, originalContent: message.content } : {}) });
        }, onSpeechCleanupFailure);
    }, [cancelSpeech, isGenerationBusy, onSpeechCleanupFailure]);
    const openQaSpeechPreview = useCallback((flow: TtsFlow) => {
        speechReturn.current = null;
        const evidence = getAndroidQaTtsEvidence();
        if (isAndroidQaGenerationEvidenceEnabled() && evidence.status === 'running'
            && evidence.mode === 'playback_start' && evidence.phase === 'awaiting_public_controls' && flow === 'tokens') {
            if (!speechFocused.current || speechCleanupFailed.current || !ttsService.getState().clipAvailable) return;
            // This QA-only action renders the clip already synthesized once. Ordinary openings clear their owner.
            const text = ttsQaFixtures.fixtures.find(fixture => fixture.flow === flow)?.acceptanceTexts[1]?.text;
            if (!text) return;
            setSpeechUiError(undefined);
            setSpeechPreview({ id: ++speechVersion.current, text });
            return;
        }
        openSpeechPreview(undefined, flow);
    }, [openSpeechPreview]);
    const closeSpeechPreview = useCallback(() => {
        ++speechVersion.current;
        setSpeechPreview(null);
    }, []);
    const isSpeechPreviewCurrent = useCallback(() => speechFocused.current && speechPreview?.id === speechVersion.current,
        [speechPreview?.id]);
    const [hardwareStatus, setHardwareStatus] = useState(() => hardwareListenerService.getCurrentStatus());
    const [composerDraft, setComposerDraft] = useState('');
    const [diagnosticBusy, setDiagnosticBusy] = useState(false);
    const diagnosticAbortRef = useRef<AbortController | null>(null);
    useEffect(() => () => diagnosticAbortRef.current?.abort(), []);
    const [androidKeyboardInset, setAndroidKeyboardInset] = useState(0);
    const [isAndroidKeyboardVisible, setIsAndroidKeyboardVisible] = useState(false);
    const [composerContainerHeight, setComposerContainerHeight] = useState(0);
    const [isAutoScrollPaused, setIsAutoScrollPaused] = useState(false);
    const [isListTouching, setIsListTouching] = useState(false);
    const [listViewportHeight, setListViewportHeight] = useState(0);
    const [isPresetSelectorOpen, setPresetSelectorOpen] = useState(false);
    const [isModelSelectorOpen, setModelSelectorOpen] = useState(false);
    const [pendingModelSelection, setPendingModelSelection] = useState<{
        threadId: string | null;
        modelId: string;
    } | null>(null);
    const [, setModelSyncRevision] = useState(0);
    const [settings, setSettings] = useState(() => getSettings());
    const [pendingRegenerateMessage, setPendingRegenerateMessage] = useState<{
        messageId: string;
        originalContent: string;
        attachments: ChatMessage['attachments'];
    } | null>(null);
    const [draftParameters, setDraftParameters] = useState<{
        owner: string;
        params: GenerationParamsSnapshot;
    } | null>(null);
    const updateThreadPresetSnapshot = useChatStore((state) => state.updateThreadPresetSnapshot);
    const updateThreadParamsSnapshot = useChatStore((state) => state.updateThreadParamsSnapshot);
    const listRef = useRef<FlashListRef<ChatMessage> | null>(null);
    const autoScrollFrameRef = useRef<number | null>(null);
    const keyboardMeasureFrameRef = useRef<number | null>(null);
    const endDragFinalizeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const endDragMetricsRef = useRef<ScrollMetrics | null>(null);
    const touchEndFinalizeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const didDeferAutoScrollWhileTouchingRef = useRef(false);
    const forcedScrollTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
    const forcedFollowPassesRef = useRef(0);
    const baseWindowHeightRef = useRef(Dimensions.get('window').height);
    const isKeyboardVisibleRef = useRef(false);
    const androidKeyboardMetricsRef = useRef<AndroidKeyboardMetrics | null>(null);
    const refreshKeyboardInsetsRef = useRef<(() => void) | null>(null);
    const keyboardViewportRef = useRef<View | null>(null);
    const warmupContentBlurTargetRef = useRef<View | null>(null);
    const isUserInteractingRef = useRef(false);
    const isListTouchingRef = useRef(false);
    const isMomentumScrollingRef = useRef(false);
    const dragStartOffsetYRef = useRef<number | null>(null);
    const momentumStartOffsetYRef = useRef<number | null>(null);
    const shouldStickToBottomRef = useRef(true);
    const sendMessageInFlightRef = useRef(false);
    const modelSelectionRequestIdRef = useRef(0);
    const isScreenActiveRef = useRef(true);
    const documentPreparationInFlightRef = useRef(false);
    const previousActiveThreadIdRef = useRef(activeThread?.id ?? null);
    const autoModelLoadTargetKeyRef = useRef<string | null>(null);
    const hasActiveModel = Boolean(engineState.activeModelId);
    const isEngineReady = engineState.status === EngineStatus.READY;
    const isModelInitializing = engineState.status === EngineStatus.INITIALIZING;
    const warmupProgressPercent = useMemo(
        () => resolveModelWarmupProgressPercent(engineState.loadProgress),
        [engineState.loadProgress],
    );
    const activeThreadId = activeThread?.id ?? null;
    const isAutotuning = engineState.autotuneOwnerModelId !== undefined;
    const draftModel = useRef<{ revision: number; id: string } | null>(null);
    // A failed reload can clear the stored selection. Keep the failed draft
    // attached to its own model until a retry, removal, or explicit switch.
    const draftOwner = draftModel.current?.revision === newThreadRevision ? draftModel.current.id : null;
    const failedDraftModelId = draftOwner
        && (engineState.status === EngineStatus.ERROR
            || (engineState.status === EngineStatus.IDLE && engineState.blockedLoadModelId === draftOwner))
        && registry.getModel(draftOwner)?.localPath ? draftOwner : null;
    const currentChatActiveModelId = activeThread
        ? getThreadActiveModelId(activeThread)
        : isAutotuning
            ? engineState.autotuneOwnerModelId ?? settings.activeModelId ?? null
            : settings.activeModelId ?? engineState.activeModelId ?? failedDraftModelId;
    const isModelSelectionPending = pendingModelSelection != null;
    const isPendingModelSelectionForCurrentThread = pendingModelSelection != null
        && pendingModelSelection.threadId === activeThreadId;
    const isCurrentChatModelReady = Boolean(currentChatActiveModelId)
        && isEngineReady
        && engineState.activeModelId === currentChatActiveModelId
        && (!activeThread || isThreadLoraProfileReady(activeThread, llmEngineService.getEffectiveLoadParameters?.()));
    const comparisonReason = comparisonThreadReason
        ?? (actionPanel !== null && isCurrentChatModelReady
            && !llmEngineService.supportsChatComparison() ? 'compatibility' : null);
    // Search and speech may temporarily borrow the chat model's memory. Keep
    // its identity visible without asking the user to restore it during the handoff.
    const isModelTemporarilyDetached = isAutotuning || Boolean(engineState.auxiliaryOperation
        && currentChatActiveModelId && !engineState.auxiliaryRestoreError);
    const isInputDisabled = !isCurrentChatModelReady
        || isAutotuning
        || Boolean(engineState.auxiliaryOperation)
        || diagnosticBusy
        || isPendingModelSelectionForCurrentThread
        || isGenerationBusy;
    const disabledPlaceholder = (() => {
        if (!isInputDisabled) return undefined;
        if (isStoppingGeneration) return t('chat.inputStopping');
        if (isPreparingDocuments || isPreparingRetrieval) return t('chat.inputReading');
        if (isGenerating && activeThread) {
            const reply = activeThread.messages.at(-1);
            const request = activeThread.messages.at(-2);
            if (reply?.role === 'assistant' && !reply.content && !reply.thoughtContent
                && request?.role === 'user' && request.attachments?.some(file => 'kind' in file && file.kind === 'video')) {
                return t('chat.inputAnalyzingVideo');
            }
        }
        if (isGenerating || comparisonController.isBusy) return t('chat.inputAnswering');
        if (isAutotuning) return t('chat.inputTuning');
        if (engineState.auxiliaryOperation || diagnosticBusy) return t('chat.inputBusy');
        if (isModelInitializing || isPendingModelSelectionForCurrentThread) return t('chat.inputStarting');
        return undefined;
    })();
    const statusLabel = activeThread?.status === 'error' ? t('chat.statusError') : undefined;
    const statusTone = activeThread?.status === 'error'
            ? 'warning'
            : 'neutral';
    const hardwareBannerInputs = getChatHardwareBannerInputs(
        // T013: keep the chat banner contract scoped to banner-ready inputs.
        // T049 can render low-memory / overheating UI from this adapter without
        // coupling the screen to unrelated HardwareStatus fields.
        hardwareStatus,
    );
    const isAndroidKeyboardOpen = Platform.OS === 'android' && isAndroidKeyboardVisible;
    const attachmentThreadOwnerKey = activeThreadId ?? `new-thread:${newThreadRevision}`;
    const { isComposerRaised, moveComposer, setInputFocused, setVisibleWithoutBottomInset } = useFloatingKeyboardComposer(
        Platform.OS === 'android' && isScreenFocused && !isInputDisabled,
        attachmentThreadOwnerKey,
    );
    const shouldFloatComposerOverContent = !isComposerRaised && shouldFloatAndroidComposerOverContent({
        platform: Platform.OS,
        composerPresentation: resolvedTheme.components.chat.composerPresentation,
        isKeyboardVisible: isAndroidKeyboardVisible,
    });
    // Android can move the whole window above the IME in split screen.
    // Attached tabs would still occupy a row there, even with zero overlap.
    useChatTabBarVisibility(isScreenFocused && isAndroidKeyboardOpen);
    const androidFloatingComposerBottomOffset = getAndroidFloatingComposerBottomOffset({
        tabBarInset,
        androidKeyboardInset,
        isKeyboardVisible: isAndroidKeyboardOpen,
    });
    const bottomChromeInset = getChatListBottomChromeInset({
        composerContainerHeight,
        tabBarInset,
        androidKeyboardInset,
        shouldFloatComposerOverContent,
        isKeyboardVisible: isAndroidKeyboardOpen,
    });
    const listBottomPadding =
        (hardwareBannerInputs.showLowMemoryWarning || hardwareBannerInputs.showThermalWarning ? 22 : 14)
        + (isModelInitializing && !isModelTemporarilyDetached ? MODEL_WARMUP_BANNER_RESERVED_HEIGHT : 0)
        + bottomChromeInset;

    const downloadedModels = useMemo(() => {
        // Force recompute on registry revision changes.
        void modelRegistryRevision;

        return registry.getModels()
            .filter(isChatCatalogModel)
            .filter((model) => (
                model.lifecycleStatus === LifecycleStatus.DOWNLOADED
                || model.lifecycleStatus === LifecycleStatus.ACTIVE
            ))
            .sort((left, right) => (left.name ?? left.id).localeCompare(right.name ?? right.id));
    }, [modelRegistryRevision]);

    const displayedChatActiveModelId = isPendingModelSelectionForCurrentThread
        ? pendingModelSelection.modelId
        : currentChatActiveModelId;
    const activeChatModel = useMemo(() => {
        void modelRegistryRevision;

        return displayedChatActiveModelId ? registry.getModel(displayedChatActiveModelId) : undefined;
    }, [displayedChatActiveModelId, modelRegistryRevision]);
    const currentThreadModelArtifact = useMemo(() => {
        void modelRegistryRevision;
        return currentChatActiveModelId ? registry.getModel(currentChatActiveModelId) : undefined;
    }, [currentChatActiveModelId, modelRegistryRevision]);
    const canLoadCurrentThreadModel = Boolean(
        activeThread
        && currentChatActiveModelId
        && currentThreadModelArtifact?.localPath
        && (
            currentThreadModelArtifact.lifecycleStatus === LifecycleStatus.DOWNLOADED
            || currentThreadModelArtifact.lifecycleStatus === LifecycleStatus.ACTIVE
        ),
    );
    const multimodalReadiness = useMemo(
        () => resolveFallbackMultimodalReadiness(activeChatModel, displayedChatActiveModelId),
        [activeChatModel, displayedChatActiveModelId],
    );
    const hasReadyVisionSupport = isVisionReadinessReady(multimodalReadiness);
    const audioAttachmentsSupported = activeChatModel
        ? resolveEffectiveActiveVariantNativeSupport(activeChatModel).audio
        : false;
    const visionAttachmentReadinessReason = resolveImageAttachmentReadinessReason({
        activeModelId: engineState.activeModelId,
        displayedModelId: displayedChatActiveModelId,
        isEngineReady,
        readiness: multimodalReadiness,
    });
    const imageAttachmentsDisabledReason = pendingRegenerateMessage
        ? IMAGE_ATTACHMENTS_EDITING_REASON_KEY
        : visionAttachmentReadinessReason;
    const imageAttachmentsEnabled =
        !isInputDisabled
        && !pendingRegenerateMessage
        && engineState.activeModelId === displayedChatActiveModelId
        && hasReadyVisionSupport;
    // The temporary model shown while a selection loads does not own drafts.
    // Keep the existing owner until the selection is committed or the thread changes.
    const attachmentOwnerKey = [
        attachmentThreadOwnerKey,
        currentChatActiveModelId ?? 'no-displayed-model',
    ].join('|');
    const preserveDraftsWhileDisabled = isInputDisabled && !pendingRegenerateMessage && Boolean(currentChatActiveModelId);
    const imageAttachmentDrafts = useChatImageAttachments({
        enabled: imageAttachmentsEnabled,
        disabledReason: imageAttachmentsDisabledReason,
        ownerKey: attachmentOwnerKey,
        preserveDraftsWhileDisabled,
        preserveFailedDraftsOnNewThreadCommit: true,
    });
    const documentAttachmentsDisabledReason = pendingRegenerateMessage
        ? DOCUMENT_ATTACHMENTS_EDITING_REASON_KEY
        : undefined;
    const documentAttachmentsEnabled =
        !isInputDisabled
        && !pendingRegenerateMessage
        && engineState.activeModelId === displayedChatActiveModelId;
    const documentAttachmentDrafts = useChatDocumentAttachments({
        enabled: documentAttachmentsEnabled,
        disabledReason: documentAttachmentsDisabledReason,
        ownerKey: attachmentOwnerKey,
        preserveDraftsWhileDisabled,
        preserveFailedDraftsOnNewThreadCommit: true,
    });
    const openDocumentAttachmentPicker = documentAttachmentDrafts.attachDocuments;
    const audioAttachmentReadinessReason = resolveAudioAttachmentReadinessReason({
        activeModelId: engineState.activeModelId,
        displayedModelId: displayedChatActiveModelId,
        hasDisplayedModel: Boolean(activeChatModel),
        isAudioSupported: audioAttachmentsSupported,
        isEngineReady,
        readiness: multimodalReadiness,
    });
    const audioAttachmentsEnabled =
        !isInputDisabled
        && !pendingRegenerateMessage
        && audioAttachmentReadinessReason === undefined;
    const audioAttachmentsDisabledReason = pendingRegenerateMessage
        ? MEDIA_ATTACHMENTS_EDITING_REASON_KEY
        : audioAttachmentReadinessReason;
    const videoAttachmentsEnabled = useMemo(() => imageAttachmentsEnabled
        && multimodalReadiness.modelId === displayedChatActiveModelId
        && isVideoPreparationAvailable(), [displayedChatActiveModelId, imageAttachmentsEnabled, multimodalReadiness.modelId]);
    const mediaAttachmentDrafts = useChatMediaAttachments({
        audioEnabled: audioAttachmentsEnabled,
        videoEnabled: videoAttachmentsEnabled,
        audioDisabledReason: audioAttachmentsDisabledReason,
        ownerKey: attachmentOwnerKey,
        onAudioCleanupFailure: onSpeechCleanupFailure,
    });
    const hasDraftFiles = Boolean(imageAttachmentDrafts.drafts.length
        || documentAttachmentDrafts.drafts.length || mediaAttachmentDrafts.drafts.length);
    useLayoutEffect(() => {
        draftModel.current = !activeThreadId && hasDraftFiles && currentChatActiveModelId
            ? { revision: newThreadRevision, id: currentChatActiveModelId } : null;
    }, [activeThreadId, currentChatActiveModelId, hasDraftFiles, newThreadRevision]);
    const retryDraftModelId = !activeThreadId && hasDraftFiles && !isCurrentChatModelReady
        && currentThreadModelArtifact?.localPath && downloadedModels.some(model => model.id === currentChatActiveModelId)
        ? currentChatActiveModelId : null;
    useChatModelSwitchGuard(
        activeThreadId,
        newThreadRevision,
        currentChatActiveModelId,
        imageAttachmentDrafts.drafts,
        documentAttachmentDrafts.drafts,
        mediaAttachmentDrafts.drafts,
    );
    const [recordingOwner, setRecordingOwner] = useState<string | null>(null);
    const recordingDisabledReason = speechUiError === 'storage_failed'
        ? 'audioRecording.errors.storage_failed'
        : speechCleanupPending ? 'audioRecording.cleanupPending' : undefined;
    useEffect(() => {
        if (!isScreenFocused || (recordingOwner && recordingOwner !== attachmentOwnerKey)) setRecordingOwner(null);
    }, [isScreenFocused, attachmentOwnerKey, recordingOwner]);
    const openAudioRecording = useCallback(() => {
        if (audioAttachmentsEnabled && !speechCleanupFailed.current && !recordingDisabledReason) {
            setRecordingOwner(attachmentOwnerKey);
        }
    }, [audioAttachmentsEnabled, attachmentOwnerKey, recordingDisabledReason]);
    const retainedRegenerateAttachments = pendingRegenerateMessage?.attachments ?? [];
    const canSendRetainedRegenerateAttachments = retainedRegenerateAttachments.length > 0
        && !isInputDisabled
        && engineState.activeModelId === displayedChatActiveModelId
        && retainedRegenerateAttachments.every((attachment) => canSendRetainedAttachment(attachment, multimodalReadiness));
    const retainedRegenerateAttachmentsSendBlocked = retainedRegenerateAttachments.length > 0
        && !canSendRetainedRegenerateAttachments;
    const retainedRegenerateAttachmentsBlockedReason = retainedRegenerateAttachmentsSendBlocked
        ? resolveRetainedRegenerateAttachmentBlockedReason({
            audioReadinessReason: audioAttachmentReadinessReason,
            imageReadinessReason: visionAttachmentReadinessReason,
            readiness: multimodalReadiness,
            retainedAttachments: retainedRegenerateAttachments,
        })
        : undefined;
    const retainedRegenerateAttachmentsTray = retainedRegenerateAttachments.length > 0 ? (
        <Text
            testID="chat-regenerate-retained-attachments"
            role="status"
            accessibilityLiveRegion="polite"
            colorRole={retainedRegenerateAttachmentsSendBlocked ? 'danger' : 'accent'}
            className="mt-0.5 text-xs font-semibold leading-4"
        >
            {retainedRegenerateAttachmentsSendBlocked
                ? t('chat.attachments.retainedForRegenerateBlockedDescription', {
                    reason: t(retainedRegenerateAttachmentsBlockedReason ?? visionAttachmentReadinessReason),
                })
                : t('chat.attachments.retainedForRegenerate', { count: retainedRegenerateAttachments.length })}
        </Text>
    ) : undefined;

    const headerTitle = activeThread?.title ?? t('chat.newChatTitle');
    const configurableModelId = currentChatActiveModelId;
    const draftParametersOwner = JSON.stringify([configurableModelId, settings.activePresetId, newThreadRevision]);
    const [draftToolSettings, setDraftToolSettings] = useState<{ owner: string; settings: LocalToolSettings } | null>(null);
    const toolSettings = sanitizeLocalToolSettings(activeThread?.toolSettings
        ?? (!activeThread && draftToolSettings?.owner === draftParametersOwner ? draftToolSettings.settings : undefined));
    const [draftRetrievalSettings, setDraftRetrievalSettings] = useState<{
        owner: string; settings: DocumentRetrievalSettings;
    } | null>(null);
    const retrievalSettings = sanitizeDocumentRetrievalSettings(activeThread?.documentRetrieval
        ?? (!activeThread && draftRetrievalSettings?.owner === draftParametersOwner ? draftRetrievalSettings.settings : undefined));
    const retrievalThreadId = activeThread?.id;
    const retrievalDocuments = useMemo(() => retrievalThreadId
        ? getDocumentRetrievalPreparationDocuments(retrievalThreadId).map(document => ({ ...document,
            cancelling: retrievalStatus.preparation?.phase === 'cancelling'
                && retrievalStatus.preparation.attachmentId === document.attachmentId,
        })) : [],
    // Ownership, encrypted manifests and selected model files are read by the service; their revisions invalidate this snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [retrievalThreadId, messageListRevision, retrievalStatus, settings.auxiliaryModels, modelRegistryRevision]);
    const embeddingModel = getAuxiliarySelection('embedding');
    const rerankerModel = getAuxiliarySelection('reranker');
    useEffect(() => { setDraftParameters(null); }, [draftParametersOwner, activeThread?.id]);
    const presetGeneration = !activeThread && settings.activePresetId
        ? presetManager.getPreset(settings.activePresetId)?.generationParameters : undefined;
    const rawCurrentParams = !activeThread && draftParameters?.owner === draftParametersOwner
        ? draftParameters.params : presetGeneration ?? getGenerationParametersForModel(configurableModelId);
    const currentParams = {
        ...rawCurrentParams,
        topK: rawCurrentParams.topK ?? FALLBACK_TOP_K,
        minP: rawCurrentParams.minP ?? FALLBACK_MIN_P,
        repetitionPenalty: rawCurrentParams.repetitionPenalty ?? FALLBACK_REPETITION_PENALTY,
        reasoningEffort: rawCurrentParams.reasoningEffort ?? 'auto',
    };
    const rawDefaultParams = getGenerationParametersForModel(null);
    const defaultParams = {
        ...rawDefaultParams,
        topK: rawDefaultParams.topK ?? FALLBACK_TOP_K,
        minP: rawDefaultParams.minP ?? FALLBACK_MIN_P,
        repetitionPenalty: rawDefaultParams.repetitionPenalty ?? FALLBACK_REPETITION_PENALTY,
        reasoningEffort: rawDefaultParams.reasoningEffort ?? 'auto',
    };
    const displayMessages = messages;
    const hasMessages = displayMessages.length > 0;
    const lastMessage = messages[messages.length - 1];
    const lastStoppedTurn = activeThread?.status === 'stopped'
        ? messages.findLast(message => message.kind !== 'model_switch')
        : undefined;
    const stoppedReplyId = lastStoppedTurn?.role === 'assistant' && lastStoppedTurn.state === 'stopped'
        ? lastStoppedTurn.id
        : undefined;
    const lastMessageSignature = lastMessage
        ? `${lastMessage.id}:${lastMessage.state}:${lastMessage.content.length}:${lastMessage.tokensPerSec ?? -1}:${messageListRevision}`
        : `empty:${messageListRevision}`;
    const modelLabel = displayedChatActiveModelId
        ? (getShortModelLabel(displayedChatActiveModelId) || displayedChatActiveModelId)
        : t('chat.modelUnavailable');
    const rawParamsSource = activeThread?.paramsSnapshot ?? currentParams;
    const paramsSource = {
        ...rawParamsSource,
        topK: rawParamsSource.topK ?? FALLBACK_TOP_K,
        minP: rawParamsSource.minP ?? FALLBACK_MIN_P,
        repetitionPenalty: rawParamsSource.repetitionPenalty ?? FALLBACK_REPETITION_PENALTY,
        reasoningEffort: rawParamsSource.reasoningEffort ?? 'auto',
    };
    const handleUsePlainText = () => {
        if (!isScreenActiveRef.current || isInputDisabled || sendMessageInFlightRef.current
            || hasActiveChatGenerationWork() || !paramsSource.output || paramsSource.output.mode === 'text') return;
        const state = useChatStore.getState();
        if (state.activeThreadId !== activeThreadId) return;
        // Limit the shortcut to the current conversation. The preset and the
        // model's saved schema or grammar are still available for new chats.
        const output = { mode: 'text' } as const;
        if (activeThread) {
            const current = state.threads[activeThread.id];
            if (current?.paramsSnapshot !== activeThread.paramsSnapshot
                || getThreadActiveModelId(current) !== configurableModelId) return;
            try {
                updateThreadParamsSnapshot(activeThread.id, { ...current.paramsSnapshot, output });
            } catch (error) {
                showAlertForError('common.actionFailed', 'ChatScreen.usePlainText', error);
            }
        } else if (state.newThreadRevision === newThreadRevision) {
            setDraftParameters({ owner: draftParametersOwner, params: { ...currentParams, output } });
        }
    };
    const thermalWarningMessage = hardwareBannerInputs.thermalState === 'critical'
        ? t('chat.thermalDescriptionCritical')
        : t('chat.thermalDescriptionElevated');
    const activeThreadNeedsItsModel = Boolean(activeThread || retryDraftModelId) && !isCurrentChatModelReady;
    const activeThreadModelUnavailable = activeThreadNeedsItsModel && !canLoadCurrentThreadModel && !retryDraftModelId;
    const hasDownloadedModels = downloadedModels.length > 0;
    const recoveryTitle = activeThreadModelUnavailable
        ? t('chat.threadModelUnavailableTitle')
        : activeThreadNeedsItsModel
            ? (isModelInitializing ? t('chat.threadModelLoadingTitle') : t('chat.threadModelRequiredTitle'))
            : hasActiveModel
                ? t('chat.warmingUp')
                : t('chat.loadModelWarning');
    const recoveryDescription = activeThreadModelUnavailable
        ? t('chat.threadModelUnavailableDescription')
        : activeThreadNeedsItsModel
            ? t('chat.threadModelRequiredDescription', { model: modelLabel })
            : hasActiveModel
                ? t('chat.warmingUpDescription')
                : hasDownloadedModels
                    ? t('chat.chooseDownloadedDescription')
                    : t('chat.loadModelDescription');
    const selectedPreset = activeThread?.presetSnapshot
        ?? (settings.activePresetId ? resolvePresetSnapshot(settings.activePresetId) : null);
    const activePresetLabel = selectedPreset?.id ? selectedPreset.name : t('common.default');
    const shouldShowModelRecovery = !isModelTemporarilyDetached
        && (!isCurrentChatModelReady || isPendingModelSelectionForCurrentThread);
    const shouldShowRecoveryBanner = shouldShowModelRecovery && hasMessages;
    const shouldShowRecoveryCard = shouldShowModelRecovery && !hasMessages;
    const shouldShowFloatingWarmupBanner = isModelInitializing && !isModelTemporarilyDetached && !shouldShowRecoveryCard;
    const shouldReserveComposerTabBarInset = !isComposerRaised && !shouldFloatComposerOverContent && !isAndroidKeyboardOpen;
    const composerBottomInsetStyle = shouldReserveComposerTabBarInset && tabBarInset > 0
        ? { paddingBottom: tabBarInset }
        : undefined;
    const androidComposerContainerStyle = shouldFloatComposerOverContent
        ? [styles.androidFloatingComposer, { bottom: androidFloatingComposerBottomOffset }]
        : composerBottomInsetStyle;
    const shouldRenderAndroidKeyboardSpacerAfterComposer = shouldRenderAndroidKeyboardSpacer({
        platform: Platform.OS,
        shouldFloatComposerOverContent,
        androidKeyboardInset,
    });
    const warmupBannerBottomOffset = getChatWarmupBannerBottomOffset({
        composerContainerHeight,
        tabBarInset,
        androidKeyboardInset,
        shouldFloatComposerOverContent,
        isKeyboardVisible: isAndroidKeyboardOpen,
    });
    const canOpenModelSelector = hasDownloadedModels && !isGenerationBusy && !isAutotuning;
    const openModelSelector = useCallback(() => {
        if (!canOpenModelSelector) return;
        setActionPanel(null);
        setModelSelectorOpen(true);
    }, [canOpenModelSelector]);
    const resolvedModelRecoveryActionLabel = canLoadCurrentThreadModel || retryDraftModelId
        ? t('chat.loadThreadModel')
        : hasActiveModel
            ? t('chat.openModels')
            : hasDownloadedModels
                ? t('chat.loadModel')
                : t('chat.downloadModel');
    const modelRecoveryIcon = canLoadCurrentThreadModel
        ? 'play-arrow'
        : hasDownloadedModels ? 'list' : 'download';
    const headerModelLabel = shouldShowRecoveryCard && !hasActiveModel && !retryDraftModelId
        ? undefined
        : activeChatModel?.name?.trim() || modelLabel;
    const listMaintainVisibleContentPosition = useMemo(() => {
        // NOTE: FlashList auto-scroll uses autoscrollToBottomThreshold. Some versions ignore the
        // `disabled` flag, so we set the threshold negative to truly disable auto-follow.
        // NOTE: `maintainVisibleContentPosition` is most reliable on RN New Architecture.
        // We keep manual scroll scheduling (scrollToEnd bursts) as a fallback.
        // While the user is pressing the list during streaming, temporarily suspend auto-follow
        // without changing the underlying stickiness state.
        const shouldDisableAutoScroll = isAutoScrollPaused || (isGenerating && isListTouching);
        const autoscrollToBottomThreshold = shouldDisableAutoScroll
            ? -1
            : getFlashListAutoScrollBottomThreshold(listViewportHeight);

        return {
            autoscrollToBottomThreshold,
            animateAutoScrollToBottom: false,
            startRenderingFromBottom: true,
        };
    }, [isAutoScrollPaused, isGenerating, isListTouching, listViewportHeight]);

    const setShouldFollowLatestMessage = useCallback((shouldFollow: boolean) => {
        shouldStickToBottomRef.current = shouldFollow;
        setIsAutoScrollPaused((currentValue) => {
            const nextValue = !shouldFollow;
            return currentValue === nextValue ? currentValue : nextValue;
        });
    }, []);

    const showAlertForError = useCallback((titleKey: string, scope: string, error: unknown) => {
        Alert.alert(t(titleKey), getReportedErrorMessage(scope, error, t));
    }, [t]);

    const showAlertForModelLoadError = useCallback((titleKey: string, scope: string, error: unknown) => {
        const message = getReportedErrorMessage(scope, error, t);
        Alert.alert(
            t(titleKey),
            message,
            [
                { text: t('common.close'), style: 'cancel' },
                {
                    text: t('models.errorReport.reportButton'),
                    onPress: () => {
                        const model = configurableModelId ? registry.getModel(configurableModelId) : undefined;
                        const reportContext: ErrorReportContext = {
                            model: model ? {
                                id: model.id,
                                name: model.name,
                                author: model.author,
                                size: model.size,
                                localPath: model.localPath,
                                downloadUrl: model.downloadUrl,
                                lifecycleStatus: model.lifecycleStatus,
                                accessState: model.accessState,
                            } : configurableModelId ? { id: configurableModelId } : undefined,
                            engine: {
                                status: engineState.status,
                                activeModelId: engineState.activeModelId,
                                loadProgress: engineState.loadProgress,
                                lastError: engineState.lastError,
                                diagnostics: engineState.diagnostics,
                            },
                        };

                        openErrorReport({ scope, error, context: reportContext });
                    },
                },
            ],
        );
    }, [
        configurableModelId,
        engineState.activeModelId,
        engineState.diagnostics,
        engineState.lastError,
        engineState.loadProgress,
        engineState.status,
        openErrorReport,
        t,
    ]);

    const executeThreadModelLoad = useCallback(async ({
        targetModelId,
        threadId,
        expectedThreadModelId,
        applySelection,
        options,
    }: {
        targetModelId: string;
        threadId: string | null;
        expectedThreadModelId: string | null;
        applySelection: boolean;
        options?: LoadModelOptions;
    }): Promise<
        | { status: 'applied' }
        | { status: 'stale' }
        | { status: 'failed'; error: unknown }
    > => {
        if (applySelection && hasActiveChatGenerationWork()) {
            return {
                status: 'failed',
                error: new AppError(
                    'engine_busy',
                    'Wait for the current chat work to finish before switching models.',
                ),
            };
        }
        const requestId = modelSelectionRequestIdRef.current + 1;
        modelSelectionRequestIdRef.current = requestId;
        if (applySelection && isScreenActiveRef.current) {
            setPendingModelSelection({ threadId, modelId: targetModelId });
        }

        const isLatestRequest = () => (
            isScreenActiveRef.current
            && modelSelectionRequestIdRef.current === requestId
        );
        const clearPendingSelection = () => {
            if (!isScreenActiveRef.current) {
                return;
            }
            setPendingModelSelection((currentValue) => (
                modelSelectionRequestIdRef.current === requestId
                && currentValue?.threadId === threadId
                && currentValue.modelId === targetModelId
                    ? null
                    : currentValue
            ));
        };
        const invalidateAsStale = () => {
            if (applySelection) {
                performanceMonitor.incrementCounter('chat.modelSelection.stale');
            }
            if (isScreenActiveRef.current) {
                setModelSyncRevision((revision) => revision + 1);
            }
            return { status: 'stale' as const };
        };
        const failSelection = (error: unknown) => {
            if (applySelection) {
                performanceMonitor.incrementCounter('chat.modelSelection.failed');
            }
            return { status: 'failed' as const, error };
        };
        const recoverAuthoritativeThreadModel = async (): Promise<
            | { status: 'recovered' }
            | { status: 'stale' }
            | { status: 'failed'; error: unknown }
        > => {
            if (!applySelection || !threadId || !isLatestRequest()) {
                return { status: 'stale' };
            }

            const recoveryState = useChatStore.getState();
            const authoritativeThread = recoveryState.getThread(threadId);
            if (
                recoveryState.activeThreadId !== threadId
                || !authoritativeThread
            ) {
                return { status: 'stale' };
            }
            const authoritativeModelId = getThreadActiveModelId(authoritativeThread);
            if (!authoritativeModelId) {
                return {
                    status: 'failed',
                    error: new Error(
                        'The conversation does not have an authoritative model to restore.',
                    ),
                };
            }
            const currentEngineState = llmEngineService.getState();
            if (
                currentEngineState.status === EngineStatus.READY
                && currentEngineState.activeModelId === authoritativeModelId
                && isThreadLoraProfileReady(authoritativeThread, llmEngineService.getEffectiveLoadParameters?.())
            ) {
                return { status: 'recovered' };
            }

            try {
                await loadModel(authoritativeModelId, {
                    preferLastWorkingProfile: true,
                    loadParamsOverride: { ...getModelLoadParametersForModel(authoritativeModelId), loraAdapters: authoritativeThread.loraSnapshot ?? [] },
                });
            } catch {
                if (!isLatestRequest()) {
                    return { status: 'stale' };
                }
                autoModelLoadTargetKeyRef.current =
                    `${threadId}:${authoritativeModelId}:${loraExecutionIdentity(authoritativeThread.loraSnapshot)}`;
                return {
                    status: 'failed',
                    error: new Error(
                        'The authoritative conversation model could not be restored.',
                    ),
                };
            }

            if (!isLatestRequest()) {
                return { status: 'stale' };
            }
            const postRecoveryState = useChatStore.getState();
            const postRecoveryThread = postRecoveryState.getThread(threadId);
            const postRecoveryEngineState = llmEngineService.getState();
            if (
                postRecoveryState.activeThreadId !== threadId
                || !postRecoveryThread
                || getThreadActiveModelId(postRecoveryThread) !== authoritativeModelId
            ) {
                return { status: 'stale' };
            }
            if (
                postRecoveryEngineState.status !== EngineStatus.READY
                || postRecoveryEngineState.activeModelId !== authoritativeModelId
            ) {
                autoModelLoadTargetKeyRef.current =
                    `${threadId}:${authoritativeModelId}:${loraExecutionIdentity(authoritativeThread.loraSnapshot)}`;
                return {
                    status: 'failed',
                    error: new Error(
                        'The authoritative conversation model did not become ready.',
                    ),
                };
            }
            return { status: 'recovered' };
        };
        let targetModelLoadCompleted = false;

        try {
            const targetThread = threadId ? useChatStore.getState().getThread(threadId) : undefined;
            await loadModel(targetModelId, !applySelection && targetThread ? {
                ...options,
                loadParamsOverride: { ...getModelLoadParametersForModel(targetModelId), ...options?.loadParamsOverride,
                    loraAdapters: targetThread.loraSnapshot ?? [] },
            } : options);
            targetModelLoadCompleted = true;

            if (!isLatestRequest()) {
                return invalidateAsStale();
            }

            const chatState = useChatStore.getState();
            const freshThread = threadId ? chatState.getThread(threadId) : undefined;
            const threadIntentIsCurrent = threadId === null
                ? chatState.activeThreadId === null
                : (
                    chatState.activeThreadId === threadId
                    && freshThread != null
                    && getThreadActiveModelId(freshThread) === expectedThreadModelId
                );
            const freshEngineState = llmEngineService.getState();
            const engineLoadedRequestedModel = freshEngineState.status === EngineStatus.READY
                && freshEngineState.activeModelId === targetModelId;

            if (!threadIntentIsCurrent) {
                return invalidateAsStale();
            }
            if (!engineLoadedRequestedModel) {
                return failSelection(
                    new Error('The requested model did not become the active ready context.'),
                );
            }

            let expectedParamsSnapshot: GenerationParamsSnapshot | null = null;
            if (
                applySelection
                && freshThread
                && threadId
                && expectedThreadModelId !== null
            ) {
                if (hasActiveChatGenerationWork()) {
                    return failSelection(new AppError(
                        'engine_busy',
                        'Wait for the current chat work to finish before switching models.',
                    ));
                }
                expectedParamsSnapshot = getGenerationParametersForModel(targetModelId);
                const commitResult = useChatStore.getState().commitThreadModelSelection({
                    threadId,
                    expectedCurrentModelId: expectedThreadModelId,
                    nextModelId: targetModelId,
                    loraSnapshot: llmEngineService.getEffectiveLoadParameters?.()?.loraAdapters ?? [],
                    paramsSnapshot: expectedParamsSnapshot,
                });

                if (
                    commitResult.status === 'missing'
                    || (
                        commitResult.status === 'stale'
                        && useChatStore.getState().activeThreadId !== threadId
                    )
                ) {
                    return invalidateAsStale();
                }
                if (
                    commitResult.status === 'busy'
                    || commitResult.status === 'persistence_failed'
                    || commitResult.status === 'stale'
                ) {
                    if (!isLatestRequest()) {
                        return invalidateAsStale();
                    }
                    const recoveryResult = await recoverAuthoritativeThreadModel();
                    if (recoveryResult.status === 'stale') {
                        return invalidateAsStale();
                    }
                    if (recoveryResult.status === 'failed') {
                        return failSelection(recoveryResult.error);
                    }
                    if (commitResult.status === 'stale') {
                        return invalidateAsStale();
                    }
                    return failSelection(
                        commitResult.status === 'persistence_failed'
                            ? new Error('The selected conversation model could not be saved.')
                            : new Error('The conversation is busy and cannot change models.'),
                    );
                }
            }

            if (!isLatestRequest()) {
                return invalidateAsStale();
            }
            const postCommitState = useChatStore.getState();
            const postCommitThread = threadId
                ? postCommitState.getThread(threadId)
                : undefined;
            const postCommitEngineState = llmEngineService.getState();
            const threadPostconditionHolds = threadId === null
                ? postCommitState.activeThreadId === null
                : (
                    postCommitState.activeThreadId === threadId
                    && postCommitThread != null
                    && getThreadActiveModelId(postCommitThread) === targetModelId
                    && (
                        !applySelection
                        || (
                            expectedParamsSnapshot != null
                            && areGenerationParamsSnapshotsEqual(
                                postCommitThread.paramsSnapshot,
                                expectedParamsSnapshot,
                            )
                        )
                    )
                );
            const enginePostconditionHolds =
                postCommitEngineState.status === EngineStatus.READY
                && postCommitEngineState.activeModelId === targetModelId;
            if (!threadPostconditionHolds || !enginePostconditionHolds) {
                const recoveryResult = await recoverAuthoritativeThreadModel();
                if (recoveryResult.status === 'stale') {
                    return invalidateAsStale();
                }
                if (recoveryResult.status === 'failed') {
                    return failSelection(recoveryResult.error);
                }
                return failSelection(
                    new Error('The model selection postcondition was not satisfied.'),
                );
            }

            autoModelLoadTargetKeyRef.current = null;
            if (applySelection) {
                performanceMonitor.incrementCounter('chat.modelSelection.applied');
            }
            if (isScreenActiveRef.current) {
                setModelSyncRevision((revision) => revision + 1);
            }
            return { status: 'applied' };
        } catch (error) {
            if (!isLatestRequest()) {
                return invalidateAsStale();
            }
            if (applySelection && threadId) {
                try {
                    const recoveryResult = await recoverAuthoritativeThreadModel();
                    if (recoveryResult.status === 'stale') {
                        return invalidateAsStale();
                    }
                    if (recoveryResult.status === 'failed') {
                        return failSelection(recoveryResult.error);
                    }
                } catch {
                    const recoveryState = useChatStore.getState();
                    const recoveryThread = recoveryState.getThread(threadId);
                    if (
                        recoveryState.activeThreadId === threadId
                        && recoveryThread
                    ) {
                        autoModelLoadTargetKeyRef.current =
                            `${threadId}:${getThreadActiveModelId(recoveryThread)}:${loraExecutionIdentity(recoveryThread.loraSnapshot)}`;
                    }
                    return failSelection(
                        new Error(
                            'The authoritative conversation model recovery failed unexpectedly.',
                        ),
                    );
                }
            }
            return failSelection(
                targetModelLoadCompleted && applySelection
                    ? new Error('The model selection could not be completed safely.')
                    : error,
            );
        } finally {
            clearPendingSelection();
        }
    }, [loadModel]);

    const handleSelectModelFromHeader = useCallback(async (nextModelId: string) => {
        if (isGenerationBusy || hasActiveChatGenerationWork()) {
            return;
        }

        const chatState = useChatStore.getState();
        const selectionThreadId = chatState.activeThreadId;
        const selectionThread = selectionThreadId
            ? chatState.getThread(selectionThreadId)
            : undefined;
        const expectedThreadModelId = selectionThread
            ? getThreadActiveModelId(selectionThread)
            : null;

        // A memory warning at startup can leave a saved selection without a live model.
        if (nextModelId === expectedThreadModelId || (
            selectionThreadId === null && nextModelId === currentChatActiveModelId && isCurrentChatModelReady
        )) {
            modelSelectionRequestIdRef.current += 1;
            autoModelLoadTargetKeyRef.current = null;
            performanceMonitor.incrementCounter('chat.modelSelection.invalidated');
            setPendingModelSelection(null);
            setModelSyncRevision((revision) => revision + 1);
            setModelSelectorOpen(false);
            return;
        }

        setModelSelectorOpen(false);
        const attemptLoadSelectedModel = async (options?: LoadModelOptions): Promise<void> => {
            const result = await executeThreadModelLoad({
                targetModelId: nextModelId,
                threadId: selectionThreadId,
                expectedThreadModelId,
                applySelection: true,
                options,
            });
            if (result.status !== 'failed') {
                return;
            }

            const appError = toAppError(result.error, 'model_load_failed');
            const handledByMemoryPolicy = handleModelLoadMemoryPolicyError({
                t,
                appError,
                options,
                onRetry: (nextOptions) => {
                    void attemptLoadSelectedModel(nextOptions).catch((error) => {
                        try {
                            showAlertForError(
                                'common.actionFailed',
                                'ChatScreen.retryModelSelection',
                                toAppError(error, 'model_load_failed'),
                            );
                        } catch {
                            performanceMonitor.incrementCounter(
                                'chat.modelSelection.errorHandlerFailed',
                            );
                        }
                    });
                },
            });
            if (!handledByMemoryPolicy) {
                showAlertForError('common.actionFailed', 'ChatScreen.loadModel', appError);
            }
        };

        await attemptLoadSelectedModel();
    }, [
        currentChatActiveModelId,
        executeThreadModelLoad,
        isCurrentChatModelReady,
        isGenerationBusy,
        showAlertForError,
        t,
    ]);

    const handleModelRecoveryAction = useCallback(async () => {
        try {
            const chatState = useChatStore.getState();
            const threadId = chatState.activeThreadId;
            const thread = threadId ? chatState.getThread(threadId) : undefined;
            const draftId = threadId === null && newThreadRevision === chatState.newThreadRevision
                ? retryDraftModelId : null;
            const threadModelId = thread ? getThreadActiveModelId(thread) : draftId;
            const model = threadModelId ? registry.getModel(threadModelId) : undefined;
            const canLoadModel = Boolean(
                model?.localPath
                && (thread || (draftId && isChatCatalogModel(model)))
                && (
                    model.lifecycleStatus === LifecycleStatus.DOWNLOADED
                    || model.lifecycleStatus === LifecycleStatus.ACTIVE
                ),
            );
            if (!threadModelId || !canLoadModel) {
                if (hasDownloadedModels && !hasActiveModel) {
                    openModelSelector();
                } else {
                    router.navigate(createModelsCatalogRoute(hasDownloadedModels ? 'downloaded' : 'all'));
                }
                return;
            }

            autoModelLoadTargetKeyRef.current = null;
            const result = await executeThreadModelLoad({
                targetModelId: threadModelId,
                threadId,
                expectedThreadModelId: thread ? threadModelId : null,
                applySelection: false,
                options: {
                    preferLastWorkingProfile: true,
                },
            });
            if (result.status === 'failed') {
                showAlertForError(
                    'chat.threadModelLoadErrorTitle',
                    'ChatScreen.loadThreadModel',
                    toAppError(result.error, 'model_load_failed'),
                );
            }
        } catch {
            try {
                showAlertForError(
                    'chat.threadModelLoadErrorTitle',
                    'ChatScreen.loadThreadModel',
                    new Error('The conversation model recovery action failed.'),
                );
            } catch {
                performanceMonitor.incrementCounter(
                    'chat.modelSelection.errorHandlerFailed',
                );
            }
        }
    }, [
        executeThreadModelLoad,
        hasActiveModel,
        hasDownloadedModels,
        newThreadRevision,
        openModelSelector,
        retryDraftModelId,
        router,
        showAlertForError,
    ]);

    const getConfigurableModelById = useCallback((modelId: string | null) => {
        if (!modelId) {
            return undefined;
        }

        return registry.getModel(modelId);
    }, []);

    const {
        openModelParameters,
        closeModelParameters,
        sheetProps: modelParametersSheetProps,
    } = useModelParametersSheetController({
        getModelById: getConfigurableModelById,
        showError: (scope, error) => {
            showAlertForModelLoadError('chat.applyModelSettingsErrorTitle', scope, error);
        },
        applyReloadErrorScope: 'ChatScreen.handleApplyLoadParams',
        activeModelId: currentChatActiveModelId,
        canApplyReload: !isGenerationBusy && !diagnosticBusy,
        modelLabelOverride: modelLabel,
        paramsOverride: paramsSource,
        loraOverride: activeThread?.loraSnapshot ?? (activeThread ? NO_LORA_ADAPTERS : undefined),
        defaultParamsOverride: defaultParams,
        onChangeParams: (modelId, partial) => {
            const nextParams = {
                ...(activeThread && getThreadActiveModelId(activeThread) === modelId
                    ? activeThread.paramsSnapshot : currentParams),
                ...partial,
            };

            updateGenerationParametersForModel(modelId, partial);

            if (activeThread && getThreadActiveModelId(activeThread) === modelId) {
                updateThreadParamsSnapshot(activeThread.id, nextParams);
            } else if (!activeThread && modelId === configurableModelId) {
                setDraftParameters({ owner: draftParametersOwner, params: sanitizeGenerationParameters(nextParams) });
            }
        },
        onResetParamField: (modelId, field) => {
            const resetParams = getGenerationParametersForModel(null);
            const partial = { [field]: resetParams[field] } as Partial<typeof resetParams>;
            const nextParams = {
                ...(activeThread && getThreadActiveModelId(activeThread) === modelId
                    ? activeThread.paramsSnapshot : currentParams),
                ...partial,
            };

            updateGenerationParametersForModel(modelId, partial);

            if (activeThread && getThreadActiveModelId(activeThread) === modelId) {
                updateThreadParamsSnapshot(activeThread.id, nextParams);
            } else if (!activeThread && modelId === configurableModelId) {
                setDraftParameters({ owner: draftParametersOwner, params: sanitizeGenerationParameters(nextParams) });
            }
        },
        onResetAllParams: (modelId) => {
            resetGenerationParametersForModel(modelId);
            const resetParams = getGenerationParametersForModel(modelId);

            if (activeThread && getThreadActiveModelId(activeThread) === modelId) {
                updateThreadParamsSnapshot(activeThread.id, resetParams);
            } else if (!activeThread && modelId === configurableModelId) {
                setDraftParameters({ owner: draftParametersOwner, params: resetParams });
            }
        },
    });

    const runDiagnostic = async (kind: 'prefill' | 'tokens') => {
        if (!currentChatActiveModelId || !isCurrentChatModelReady || diagnosticAbortRef.current) return;
        const controller = new AbortController();
        diagnosticAbortRef.current = controller;
        setDiagnosticBusy(true);
        try {
            const result = await runPromptDiagnostic({ kind, modelId: currentChatActiveModelId, text: composerDraft,
                systemPrompt: activeThread?.presetSnapshot.systemPrompt ?? resolvePresetSnapshot(settings.activePresetId).systemPrompt,
                generation: paramsSource, signal: controller.signal });
            Alert.alert(t('advancedGeneration.diagnosticTitle'), result.kind === 'prefill'
                ? t('advancedGeneration.prefillResult', { tokens: result.tokenCount, duration: result.durationMs })
                : t('advancedGeneration.tokenResult', { tokens: result.tokenCount, text: result.detokenized,
                    suffix: result.truncated ? t('advancedGeneration.tokenTruncated') : '' }));
        } catch (error) {
            if (!controller.signal.aborted) Alert.alert(t('advancedGeneration.diagnosticTitle'), getReportedErrorMessage('PromptDiagnostics', error, t));
        } finally {
            if (diagnosticAbortRef.current === controller) { diagnosticAbortRef.current = null; setDiagnosticBusy(false); }
        }
    };

    const clearForcedScrollTimeouts = useCallback(() => {
        forcedScrollTimeoutsRef.current.forEach((timeoutId) => {
            clearTimeout(timeoutId);
        });
        forcedScrollTimeoutsRef.current = [];
    }, []);

    const clearEndDragFinalizeTimeout = useCallback(() => {
        if (endDragFinalizeTimeoutRef.current === null) {
            return;
        }

        clearTimeout(endDragFinalizeTimeoutRef.current);
        endDragFinalizeTimeoutRef.current = null;
    }, []);

    const clearTouchEndFinalizeTimeout = useCallback(() => {
        if (touchEndFinalizeTimeoutRef.current === null) {
            return;
        }

        clearTimeout(touchEndFinalizeTimeoutRef.current);
        touchEndFinalizeTimeoutRef.current = null;
    }, []);

    const scheduleForcedScrollBurst = useCallback(() => {
        clearForcedScrollTimeouts();

        [32, 96, 192].forEach((delayMs) => {
            const timeoutId = setTimeout(() => {
                listRef.current?.scrollToEnd({ animated: false });
            }, delayMs);

            forcedScrollTimeoutsRef.current.push(timeoutId);
        });
    }, [clearForcedScrollTimeouts]);

    const scrollToLatestMessage = useCallback((animated: boolean) => {
        listRef.current?.scrollToEnd({ animated });
    }, []);

    const scheduleScrollToLatestMessage = useCallback((animated: boolean, force = false) => {
        if (!messages.length || autoScrollFrameRef.current !== null || isUserInteractingRef.current) {
            return;
        }

        if (isListTouchingRef.current) {
            if (force || shouldStickToBottomRef.current) {
                didDeferAutoScrollWhileTouchingRef.current = true;
            }

            return;
        }

        if (!force && !shouldStickToBottomRef.current) {
            return;
        }

        autoScrollFrameRef.current = requestAnimationFrame(() => {
            autoScrollFrameRef.current = null;

            if (!force && !shouldStickToBottomRef.current) {
                return;
            }

            scrollToLatestMessage(animated);

            if (force && forcedFollowPassesRef.current > 0) {
                forcedFollowPassesRef.current -= 1;
            }
        });
    }, [messages.length, scrollToLatestMessage]);

    const handleListTouchStart = useCallback(() => {
        isListTouchingRef.current = true;
        setIsListTouching(true);
        clearEndDragFinalizeTimeout();
        clearTouchEndFinalizeTimeout();
        forcedFollowPassesRef.current = 0;
        clearForcedScrollTimeouts();

        // Clear any stale drag/momentum bookkeeping so a simple tap cannot inherit a previous gesture.
        dragStartOffsetYRef.current = null;
        momentumStartOffsetYRef.current = null;
        endDragMetricsRef.current = null;
        isMomentumScrollingRef.current = false;
        isUserInteractingRef.current = false;

        if (autoScrollFrameRef.current !== null) {
            cancelAnimationFrame(autoScrollFrameRef.current);
            autoScrollFrameRef.current = null;
        }

        // Do not change stickiness here: a tap should not permanently disable auto-follow.
        // Auto-scroll is temporarily suspended via maintainVisibleContentPosition while the
        // list is touched.
    }, [clearEndDragFinalizeTimeout, clearForcedScrollTimeouts, clearTouchEndFinalizeTimeout]);

    const handleListTouchEnd = useCallback(() => {
        isListTouchingRef.current = false;
        setIsListTouching(false);

        if (!didDeferAutoScrollWhileTouchingRef.current) {
            return;
        }

        clearTouchEndFinalizeTimeout();
        touchEndFinalizeTimeoutRef.current = setTimeout(() => {
            touchEndFinalizeTimeoutRef.current = null;

            if (!didDeferAutoScrollWhileTouchingRef.current) {
                return;
            }

            didDeferAutoScrollWhileTouchingRef.current = false;

            if (!shouldStickToBottomRef.current) {
                return;
            }

            scheduleScrollToLatestMessage(false, true);
        }, 0);
    }, [clearTouchEndFinalizeTimeout, scheduleScrollToLatestMessage]);

    const handleListTouchCancel = useCallback(() => {
        isListTouchingRef.current = false;
        setIsListTouching(false);

        if (!didDeferAutoScrollWhileTouchingRef.current) {
            return;
        }

        clearTouchEndFinalizeTimeout();
        touchEndFinalizeTimeoutRef.current = setTimeout(() => {
            touchEndFinalizeTimeoutRef.current = null;

            if (!didDeferAutoScrollWhileTouchingRef.current) {
                return;
            }

            didDeferAutoScrollWhileTouchingRef.current = false;

            if (!shouldStickToBottomRef.current) {
                return;
            }

            scheduleScrollToLatestMessage(false, true);
        }, 0);
    }, [clearTouchEndFinalizeTimeout, scheduleScrollToLatestMessage]);

    const updateStickinessFromNativeEvent = (
        nativeEvent: ScrollMetrics,
        options: { allowRearmToBottom?: boolean } = {},
    ) => {
        const allowRearmToBottom = options.allowRearmToBottom ?? true;
        const currentValue = shouldStickToBottomRef.current;
        const nextValue = getNextShouldStickToBottom(
            currentValue,
            nativeEvent,
            isUserInteractingRef.current,
        );

        if (!allowRearmToBottom && !currentValue && nextValue) {
            return;
        }

        setShouldFollowLatestMessage(nextValue);
    };

    const updateStickinessFromScrollEvent = (
        event: NativeSyntheticEvent<NativeScrollEvent>,
        options: { allowRearmToBottom?: boolean } = {},
    ) => {
        updateStickinessFromNativeEvent(event.nativeEvent, options);
    };

    const handleListScrollBeginDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        clearEndDragFinalizeTimeout();
        clearTouchEndFinalizeTimeout();
        isMomentumScrollingRef.current = false;
        dragStartOffsetYRef.current = event.nativeEvent.contentOffset.y;
        momentumStartOffsetYRef.current = null;
        isListTouchingRef.current = true;
        setIsListTouching(true);
        isUserInteractingRef.current = true;
        setShouldFollowLatestMessage(false);
        forcedFollowPassesRef.current = 0;
        clearForcedScrollTimeouts();

        if (autoScrollFrameRef.current !== null) {
            cancelAnimationFrame(autoScrollFrameRef.current);
            autoScrollFrameRef.current = null;
        }
    };

    const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        updateStickinessFromScrollEvent(event, { allowRearmToBottom: false });
    };

    const handleListScrollEndDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        // Drag end implies the user's touch has ended.
        isListTouchingRef.current = false;
        setIsListTouching(false);

        // Snapshot the scroll metrics we need because we reference them asynchronously.
        endDragMetricsRef.current = snapshotScrollMetrics(event.nativeEvent);

        // If momentum scrolling begins, we must keep auto-follow disabled until momentum ends.
        // We delay deciding whether to re-arm until after the JS loop yields so that
        // `onMomentumScrollBegin` (if any) can flip the momentum flag.
        isUserInteractingRef.current = true;
        clearEndDragFinalizeTimeout();

        endDragFinalizeTimeoutRef.current = setTimeout(() => {
            endDragFinalizeTimeoutRef.current = null;

            if (isMomentumScrollingRef.current) {
                return;
            }

            const nativeEvent = endDragMetricsRef.current;
            if (nativeEvent) {
                const startOffsetY = dragStartOffsetYRef.current ?? nativeEvent.contentOffset.y;
                const endOffsetY = nativeEvent.contentOffset.y;

                // If the user's swipe moved away from the bottom (opposite of auto-follow direction),
                // keep auto-follow disabled even when still near the bottom.
                if (endOffsetY >= startOffsetY) {
                    updateStickinessFromNativeEvent(nativeEvent);
                }
            }

            dragStartOffsetYRef.current = null;
            endDragMetricsRef.current = null;

            isUserInteractingRef.current = false;
        }, 0);
    };

    const handleListMomentumScrollBegin = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        clearEndDragFinalizeTimeout();
        clearTouchEndFinalizeTimeout();
        isMomentumScrollingRef.current = true;
        isUserInteractingRef.current = true;
        // Momentum implies the user's touch has ended.
        isListTouchingRef.current = false;
        setIsListTouching(false);
        dragStartOffsetYRef.current = null;
        momentumStartOffsetYRef.current = event.nativeEvent?.contentOffset?.y
            ?? endDragMetricsRef.current?.contentOffset?.y
            ?? null;
        setShouldFollowLatestMessage(false);
        forcedFollowPassesRef.current = 0;
        clearForcedScrollTimeouts();

        if (autoScrollFrameRef.current !== null) {
            cancelAnimationFrame(autoScrollFrameRef.current);
            autoScrollFrameRef.current = null;
        }
    };

    const handleListMomentumScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        clearEndDragFinalizeTimeout();
        clearTouchEndFinalizeTimeout();
        isMomentumScrollingRef.current = false;
        isListTouchingRef.current = false;
        setIsListTouching(false);
        const startOffsetY = momentumStartOffsetYRef.current;
        const endOffsetY = event.nativeEvent.contentOffset.y;

        // If the inertial scroll moved away from the bottom overall, keep auto-follow disabled.
        if (startOffsetY === null || endOffsetY >= startOffsetY) {
            updateStickinessFromScrollEvent(event);
        }

        momentumStartOffsetYRef.current = null;
        endDragMetricsRef.current = null;
        isUserInteractingRef.current = false;
    };

    const handleListViewportLayout = (event: LayoutChangeEvent) => {
        const nextViewportHeight = event.nativeEvent.layout.height;
        setListViewportHeight((currentValue) => (
            Math.abs(currentValue - nextViewportHeight) < 1 ? currentValue : nextViewportHeight
        ));

        const hasForcedFollowPass = forcedFollowPassesRef.current > 0;

        if (!messages.length || (!shouldStickToBottomRef.current && !hasForcedFollowPass)) {
            return;
        }

        scheduleScrollToLatestMessage(false, hasForcedFollowPass);
    };

    const resetAndroidKeyboardState = useCallback((visibleWithoutBottomInset = false) => {
        if (Platform.OS !== 'android') {
            return;
        }

        if (keyboardMeasureFrameRef.current !== null) {
            cancelAnimationFrame(keyboardMeasureFrameRef.current);
            keyboardMeasureFrameRef.current = null;
        }

        isKeyboardVisibleRef.current = false;
        androidKeyboardMetricsRef.current = null;
        setVisibleWithoutBottomInset(visibleWithoutBottomInset);
        setIsAndroidKeyboardVisible(false);
        setAndroidKeyboardInset(0);
        baseWindowHeightRef.current = Dimensions.get('window').height;
    }, [setVisibleWithoutBottomInset]);

    const updateAndroidKeyboardInsetFromLayout = useCallback(() => {
        if (Platform.OS !== 'android') {
            return;
        }

        if (!androidKeyboardMetricsRef.current) return;

        // Each layout or IME change supersedes outstanding async measure callbacks.
        const keyboardMetrics = { ...androidKeyboardMetricsRef.current };
        androidKeyboardMetricsRef.current = keyboardMetrics;
        const viewport = keyboardViewportRef.current;

        const viewportCompensation = 'rootTop' in keyboardMetrics ? 0 : getAndroidKeyboardOverlapCompensation({
            baseWindowHeight: baseWindowHeightRef.current,
            currentWindowHeight: Dimensions.get('window').height,
            keyboardHeight: keyboardMetrics.height,
            coveredBottomInset: tabBarHeight,
        });

        if (!viewport || typeof viewport.measure !== 'function') {
            setAndroidKeyboardInset(viewportCompensation);
            return;
        }

        if (keyboardMeasureFrameRef.current !== null) {
            cancelAnimationFrame(keyboardMeasureFrameRef.current);
        }

        keyboardMeasureFrameRef.current = requestAnimationFrame(() => {
            keyboardMeasureFrameRef.current = null;

            viewport.measure((_x, _y, _width, height, _pageX, pageY) => {
                if (!isAndroidKeyboardMeasurementCurrent({
                    isKeyboardVisible: isKeyboardVisibleRef.current,
                    activeMetrics: androidKeyboardMetricsRef.current,
                    measuredMetrics: keyboardMetrics,
                })) {
                    return;
                }

                const keyboardTopY = 'rootTop' in keyboardMetrics ? keyboardMetrics.rootTop : getAndroidKeyboardTopY({
                    screenHeight: Dimensions.get('screen').height,
                    keyboardHeight: keyboardMetrics.height,
                    reportedScreenY: keyboardMetrics.reportedScreenY,
                    bottomInset: Number(Platform.Version) >= 30 ? systemBottomInset : 0,
                });
                setAndroidKeyboardInset(currentSpacerHeight => getAndroidKeyboardSpacerHeight({
                    viewportCompensation,
                    currentSpacerHeight,
                    viewportBottomY: pageY + height,
                    keyboardTopY,
                }));
                // A cold Fabric mount can outlast the native lookup. Reconnect once
                // the fallback can measure its viewport, even if the IME was
                // already open on focus and there is no keyboardDidShow event.
                if ('height' in keyboardMetrics && height > 0) refreshKeyboardInsetsRef.current?.();
            });
        });
    }, [systemBottomInset, tabBarHeight]);

    const handleComposerContainerLayout = useCallback((event: LayoutChangeEvent) => {
        const nextHeight = event.nativeEvent.layout.height;
        setComposerContainerHeight((currentValue) => (
            Math.abs(currentValue - nextHeight) < 1 ? currentValue : nextHeight
        ));
    }, []);

    const handleAttachDocuments = useCallback(async () => {
        if (Platform.OS !== 'android') {
            await openDocumentAttachmentPicker();
            return;
        }

        Keyboard.dismiss();
        resetAndroidKeyboardState();
        try {
            await openDocumentAttachmentPicker();
        } finally {
            // The picker can swallow a hide, or restore the IME at the same height.
            // Drop stale RN events and request a snapshot even if the edge didn't move.
            resetAndroidKeyboardState();
            refreshKeyboardInsetsRef.current?.();
        }
    }, [openDocumentAttachmentPicker, resetAndroidKeyboardState]);

    const handleListContentSizeChange = () => {
        const hasForcedFollowPass = forcedFollowPassesRef.current > 0;

        if (!messages.length || (!shouldStickToBottomRef.current && !hasForcedFollowPass)) {
            return;
        }

        scheduleScrollToLatestMessage(false, hasForcedFollowPass);
    };

    const handleLastMessageLayout = useCallback((_event: LayoutChangeEvent) => {
        const hasForcedFollowPass = forcedFollowPassesRef.current > 0;

        if (!messages.length || (!shouldStickToBottomRef.current && !hasForcedFollowPass)) {
            return;
        }

        scheduleScrollToLatestMessage(false, hasForcedFollowPass);
    }, [messages.length, scheduleScrollToLatestMessage]);

    const armFollowLatestMessage = useCallback((burst = false) => {
        setShouldFollowLatestMessage(true);
        isUserInteractingRef.current = false;
        forcedFollowPassesRef.current = burst ? 6 : 1;
        clearForcedScrollTimeouts();

        if (autoScrollFrameRef.current !== null) {
            cancelAnimationFrame(autoScrollFrameRef.current);
            autoScrollFrameRef.current = null;
        }

        if (messages.length || activeThread) {
            scrollToLatestMessage(false);
            scheduleScrollToLatestMessage(false, true);

            if (burst) {
                scheduleForcedScrollBurst();
            }
        }
    }, [
        activeThread,
        clearForcedScrollTimeouts,
        messages.length,
        scheduleForcedScrollBurst,
        scheduleScrollToLatestMessage,
        scrollToLatestMessage,
        setShouldFollowLatestMessage,
    ]);

    const handleSendMessage = async (content: string) => {
        if (sendMessageInFlightRef.current || retrievalPreparationOwnerRef.current || isPreparingRetrieval) {
            return;
        }

        sendMessageInFlightRef.current = true;
        armFollowLatestMessage(false);
        try {
            if (pendingRegenerateMessage) {
                const targetMessage = pendingRegenerateMessage;
                const hasRetainedAttachments = (targetMessage.attachments?.length ?? 0) > 0;

                if (hasRetainedAttachments && !canSendRetainedRegenerateAttachments) {
                    return;
                }

                setPendingRegenerateMessage(null);
                setComposerDraft('');

                const restoreEdit = () => {
                    const current = useChatStore.getState().getActiveThread();
                    if (current?.id !== activeThreadId || !current?.messages.some(message => (
                        message.id === targetMessage.messageId && message.content === targetMessage.originalContent
                    ))) return false;
                    setPendingRegenerateMessage(targetMessage);
                    setComposerDraft(content);
                    return true;
                };
                try {
                    const accepted = hasRetainedAttachments
                        ? await regenerateFromUserMessage(targetMessage.messageId, content, { multimodalReadiness })
                        : await regenerateFromUserMessage(targetMessage.messageId, content);
                    // Stop restores the original turn. Only an unsaved change needs the editor again.
                    if (accepted === false && content.trim() !== targetMessage.originalContent.trim()) {
                        restoreEdit();
                    }
                } catch (error) {
                    if (!restoreEdit()) throw markChatInputDraftConsumedError(error);
                    throw error;
                }

                return;
            }

            const shouldSendAttachmentDrafts = imageAttachmentDrafts.drafts.length > 0 && imageAttachmentsEnabled;
            const shouldSendDocumentAttachmentDrafts = documentAttachmentDrafts.drafts.length > 0 && documentAttachmentsEnabled;
            const shouldSendMediaAttachmentDrafts = mediaAttachmentDrafts.drafts.length > 0;
            const hasFailedAttachmentDrafts = shouldSendAttachmentDrafts
                && imageAttachmentDrafts.drafts.some((draft) => draft.copyStatus === 'failed');
            const hasFailedDocumentAttachmentDrafts = shouldSendDocumentAttachmentDrafts
                && documentAttachmentDrafts.drafts.some((draft) => draft.copyStatus === 'failed');
            const hasFailedMediaAttachmentDrafts = shouldSendMediaAttachmentDrafts
                && mediaAttachmentDrafts.drafts.some((draft) => draft.copyStatus === 'failed');
            const attachmentDrafts = shouldSendAttachmentDrafts
                ? imageAttachmentDrafts.consumeDraftsForSend()
                : [];
            const documentDrafts = shouldSendDocumentAttachmentDrafts
                ? documentAttachmentDrafts.consumeDraftsForSend()
                : [];
            const mediaDrafts = shouldSendMediaAttachmentDrafts
                ? mediaAttachmentDrafts.consumeDraftsForSend({
                    includeAudio: audioAttachmentsEnabled,
                    includeVideo: videoAttachmentsEnabled,
                })
                : [];
            const hasSendableAttachmentDrafts = attachmentDrafts.length > 0;
            const hasSendableDocumentAttachmentDrafts = documentDrafts.length > 0;
            const hasSendableMediaAttachmentDrafts = mediaDrafts.length > 0;
            documentPreparationInFlightRef.current = hasSendableDocumentAttachmentDrafts;
            const restoreAttachmentDraftsForRetry = (draftsToRestore: readonly AttachmentDraft[]) => {
                if (draftsToRestore.length === 0) {
                    return;
                }

                const retryThread = attachmentThreadOwnerKey.startsWith('new-thread:')
                    ? useChatStore.getState().getActiveThread()
                    : null;
                const retryOwnerKey = retryThread
                    ? [retryThread.id, getThreadActiveModelId(retryThread)].join('|')
                    : null;

                if (retryOwnerKey) {
                    imageAttachmentDrafts.restoreDraftsForRetry(draftsToRestore, { preserveOwnerKey: retryOwnerKey });
                } else {
                    imageAttachmentDrafts.restoreDraftsForRetry(draftsToRestore);
                }
            };
            const restoreDocumentDraftsForRetry = (draftsToRestore: readonly ChatDocumentAttachmentDraft[]) => {
                if (draftsToRestore.length === 0) {
                    return;
                }

                const retryThread = attachmentThreadOwnerKey.startsWith('new-thread:')
                    ? useChatStore.getState().getActiveThread()
                    : null;
                const retryOwnerKey = retryThread
                    ? [retryThread.id, getThreadActiveModelId(retryThread)].join('|')
                    : null;

                if (retryOwnerKey) {
                    documentAttachmentDrafts.restoreDraftsForRetry(draftsToRestore, { preserveOwnerKey: retryOwnerKey });
                } else {
                    documentAttachmentDrafts.restoreDraftsForRetry(draftsToRestore);
                }
            };
            const restoreMediaDraftsForRetry = (draftsToRestore: readonly ChatMediaAttachmentDraft[]) => {
                if (draftsToRestore.length === 0) {
                    return;
                }

                mediaAttachmentDrafts.restoreDraftsForRetry(draftsToRestore);
            };

            let userMessageAppended = false;
            let documentFailureAlertCoversSendError = false;
            const restoredFailedDocumentDraftKeys = new Set<string>();
            setComposerDraft('');
            try {
                await appendUserMessage(
                    content,
                    {
                        ...(!activeThread && configurableModelId ? {
                            newThreadToolSettings: toolSettings,
                            newThreadDocumentRetrieval: retrievalSettings,
                            newThreadParameters: { modelId: configurableModelId, presetId: settings.activePresetId,
                                revision: newThreadRevision, paramsSnapshot: sanitizeGenerationParameters(paramsSource) },
                        } : {}),
                        ...(hasSendableAttachmentDrafts
                            ? {
                                attachmentDrafts,
                                multimodalReadiness,
                            }
                            : null),
                        ...(hasSendableDocumentAttachmentDrafts
                            ? {
                                documentAttachmentDrafts: documentDrafts,
                            }
                            : null),
                        ...(hasSendableMediaAttachmentDrafts
                            ? {
                                mediaAttachmentDrafts: mediaDrafts,
                                multimodalReadiness,
                            }
                            : null),
                        onUserMessageAppended: () => {
                            userMessageAppended = true;
                            documentPreparationInFlightRef.current = false;
                        },
                        onDocumentAttachmentFailures: (failures) => {
                            const failedDrafts = failures.map((failure) => failure.draft)
                                .filter((draft, index, entries) => entries.findIndex((candidate) => (
                                    candidate === draft || (draft.id && candidate.id === draft.id)
                                )) === index);
                            failedDrafts.forEach((draft) => {
                                restoredFailedDocumentDraftKeys.add(draft.id || draft.localUri || draft.pickerUri);
                            });
                            documentFailureAlertCoversSendError = documentDrafts.length > 0
                                && documentDrafts.every((draft) => restoredFailedDocumentDraftKeys.has(
                                    draft.id || draft.localUri || draft.pickerUri,
                                ));
                            restoreDocumentDraftsForRetry(failedDrafts);
                            const details = failures.map(({ draft, errorCode }) => {
                                const displayName = sanitizeDocumentFailureDisplayName(
                                    draft.displayName ?? draft.fileName,
                                    t('chat.attachments.attachDocument'),
                                );
                                return `${displayName}: ${getErrorMessage(new AppError(errorCode, errorCode), t)}`;
                            }).join('\n');
                            Alert.alert(
                                t('common.actionFailed'),
                                `${t('chat.attachments.documentPartialFailure')}\n\n${details}`,
                            );
                        },
                        onPreparationCancelled: () => {
                            const current = useChatStore.getState();
                            if (current.activeThreadId !== activeThreadId
                                || (!activeThreadId && current.newThreadRevision !== newThreadRevision)) {
                                // Only the original conversation can receive a cancelled draft.
                                if (attachmentDrafts.length) imageAttachmentDrafts.discardDrafts(attachmentDrafts, 'cancelled send after chat change');
                                if (documentDrafts.length) documentAttachmentDrafts.discardDrafts(documentDrafts, 'cancelled send after chat change');
                                if (mediaDrafts.length) mediaAttachmentDrafts.discardDrafts(mediaDrafts, 'cancelled send after chat change');
                                return;
                            }
                            setComposerDraft(content);
                            restoreAttachmentDraftsForRetry(attachmentDrafts);
                            restoreDocumentDraftsForRetry(documentDrafts);
                            restoreMediaDraftsForRetry(mediaDrafts);
                        },
                    },
                );
                if (hasFailedAttachmentDrafts) {
                    imageAttachmentDrafts.clearFailedDrafts();
                }
                if (hasFailedDocumentAttachmentDrafts) {
                    documentAttachmentDrafts.clearFailedDrafts();
                }
                if (hasFailedMediaAttachmentDrafts) {
                    mediaAttachmentDrafts.clearFailedDrafts();
                }
            } catch (error) {
                if (userMessageAppended) {
                    if (hasFailedAttachmentDrafts) {
                        imageAttachmentDrafts.clearFailedDrafts();
                    }
                    if (hasFailedDocumentAttachmentDrafts) {
                        documentAttachmentDrafts.clearFailedDrafts();
                    }
                    if (hasFailedMediaAttachmentDrafts) {
                        mediaAttachmentDrafts.clearFailedDrafts();
                    }
                    throw markChatInputDraftConsumedError(error);
                }

                const missingAttachmentDraftIds = getMissingAttachmentDraftIdsFromPreAppendFailure(error);
                if (attachmentDrafts.length > 0 && missingAttachmentDraftIds) {
                    if (missingAttachmentDraftIds.size > 0) {
                        const { matchedDrafts, remainingDrafts } = splitAttachmentDraftsById(
                            attachmentDrafts,
                            missingAttachmentDraftIds,
                        );
                        if (matchedDrafts.length > 0) {
                            imageAttachmentDrafts.discardDrafts(matchedDrafts, 'missing copied drafts after failed send');
                        }
                        if (remainingDrafts.length > 0) {
                            restoreAttachmentDraftsForRetry(remainingDrafts);
                        }
                    } else {
                        // Missing-attachment errors can omit ids for legacy or id-less drafts. Do not
                        // restore consumed drafts that are known to point at unavailable copied files,
                        // otherwise each retry can fail on the same stale attachment forever.
                        imageAttachmentDrafts.discardDrafts(attachmentDrafts, 'missing copied drafts after failed send');
                    }
                } else if (attachmentDrafts.length > 0) {
                    restoreAttachmentDraftsForRetry(attachmentDrafts);
                }
                const retryableDocumentDrafts = documentDrafts.filter((draft) => (
                    !restoredFailedDocumentDraftKeys.has(draft.id || draft.localUri || draft.pickerUri)
                ));
                if (retryableDocumentDrafts.length > 0 && missingAttachmentDraftIds) {
                    if (missingAttachmentDraftIds.size > 0) {
                        const { matchedDrafts, remainingDrafts } = splitAttachmentDraftsById(
                            retryableDocumentDrafts,
                            missingAttachmentDraftIds,
                        );
                        if (matchedDrafts.length > 0) {
                            documentAttachmentDrafts.discardDrafts(matchedDrafts, 'missing copied document drafts after failed send');
                        }
                        if (remainingDrafts.length > 0) {
                            restoreDocumentDraftsForRetry(remainingDrafts);
                        }
                    } else {
                        documentAttachmentDrafts.discardDrafts(retryableDocumentDrafts, 'missing copied document drafts after failed send');
                    }
                } else if (retryableDocumentDrafts.length > 0) {
                    restoreDocumentDraftsForRetry(retryableDocumentDrafts);
                }
                if (mediaDrafts.length > 0 && missingAttachmentDraftIds) {
                    if (missingAttachmentDraftIds.size > 0) {
                        const { matchedDrafts, remainingDrafts } = splitAttachmentDraftsById(
                            mediaDrafts,
                            missingAttachmentDraftIds,
                        );
                        if (matchedDrafts.length > 0) {
                            mediaAttachmentDrafts.discardDrafts(matchedDrafts, 'missing copied media drafts after failed send');
                        }
                        if (remainingDrafts.length > 0) {
                            restoreMediaDraftsForRetry(remainingDrafts);
                        }
                    } else {
                        mediaAttachmentDrafts.discardDrafts(mediaDrafts, 'missing copied media drafts after failed send');
                    }
                } else if (mediaDrafts.length > 0) {
                    restoreMediaDraftsForRetry(mediaDrafts);
                }

                setComposerDraft(content);
                throw documentFailureAlertCoversSendError
                    ? markChatInputErrorReported(error)
                    : error;
            }
        } finally {
            documentPreparationInFlightRef.current = false;
            sendMessageInFlightRef.current = false;
        }
    };

    const handleBeginRegenerateFromMessage = useCallback((messageId: string) => {
        const activeThread = useChatStore.getState().getActiveThread();
        const message = activeThread?.messages.find((entry) => entry.id === messageId);
        if (!message) {
            return;
        }

        setPendingRegenerateMessage({
            messageId: message.id,
            originalContent: message.content,
            attachments: message.attachments ?? [],
        });
        setComposerDraft(message.content);
        imageAttachmentDrafts.clearDrafts();
        documentAttachmentDrafts.clearDrafts();
        mediaAttachmentDrafts.clearDrafts();
    }, [documentAttachmentDrafts, imageAttachmentDrafts, mediaAttachmentDrafts]);

    const handleCancelComposerMode = useCallback(() => {
        setPendingRegenerateMessage(null);
        setComposerDraft('');
        imageAttachmentDrafts.clearDrafts();
        documentAttachmentDrafts.clearDrafts();
        mediaAttachmentDrafts.clearDrafts();
    }, [documentAttachmentDrafts, imageAttachmentDrafts, mediaAttachmentDrafts]);

    const handleDeleteMessage = useCallback((messageId: string) => {
        const activeThread = useChatStore.getState().getActiveThread();
        const message = activeThread?.messages.find((entry) => entry.id === messageId);
        if (!message) {
            return;
        }

        Alert.alert(
            t('chat.deleteMessageTitle'),
            message.role === 'user'
                ? t('chat.deleteUserMessageDescription')
                : t('chat.deleteAssistantMessageDescription'),
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: t('common.delete'),
                    style: 'destructive',
                    onPress: () => {
                        try {
                            const deletedMessageIndex = activeThread?.messages.findIndex((entry) => entry.id === messageId) ?? -1;
                            const pendingRegenerateMessageIndex = pendingRegenerateMessage
                                ? activeThread?.messages.findIndex((entry) => entry.id === pendingRegenerateMessage.messageId) ?? -1
                                : -1;
                            const deleted = deleteMessage(messageId);
                            const didDeletePendingRegenerateTarget = pendingRegenerateMessageIndex >= 0
                                && deletedMessageIndex >= 0
                                && pendingRegenerateMessageIndex >= deletedMessageIndex;

                            if (deleted && didDeletePendingRegenerateTarget) {
                                handleCancelComposerMode();
                            }
                        } catch (error: any) {
                            showAlertForError('chat.deleteMessageErrorTitle', 'ChatScreen.handleDeleteMessage', error);
                        }
                    },
                },
            ],
        );
    }, [deleteMessage, pendingRegenerateMessage, showAlertForError, t, handleCancelComposerMode]);

    useEffect(() => {
        return hardwareListenerService.subscribe((nextStatus) => {
            setHardwareStatus(nextStatus);
        });
    }, []);

    useEffect(() => {
        return subscribeSettings((nextSettings) => {
            setSettings(nextSettings);
        });
    }, []);

    useFocusEffect(
        useCallback(() => {
            isScreenActiveRef.current = true;
            return () => {
                isScreenActiveRef.current = false;
                const threadId = useChatStore.getState().activeThreadId;
                if (threadId) cancelDocumentRetrievalPreparation(threadId);
                modelSelectionRequestIdRef.current += 1;
                autoModelLoadTargetKeyRef.current = null;
                performanceMonitor.incrementCounter('chat.modelSelection.invalidated');
                setPendingModelSelection(null);
                if (documentPreparationInFlightRef.current || hasPendingDocumentPreparation()) {
                    // A tab or route transition must invalidate document preparation before its
                    // late native result can be attached to whichever conversation becomes active.
                    void stopGeneration().catch(() => {
                        performanceMonitor.incrementCounter('chat.documentPreparation.blurStopFailed');
                    });
                }
            };
        }, [hasPendingDocumentPreparation, stopGeneration]),
    );

    useEffect(() => {
        if (previousActiveThreadIdRef.current === activeThreadId) {
            return;
        }

        previousActiveThreadIdRef.current = activeThreadId;
        modelSelectionRequestIdRef.current += 1;
        autoModelLoadTargetKeyRef.current = null;
        performanceMonitor.incrementCounter('chat.modelSelection.invalidated');
        setPendingModelSelection(null);
    }, [activeThreadId]);

    useEffect(() => {
        // A stopped native batch can still own the old context. Its eventual
        // release publishes idle, at which point this chat can try again.
        const recovery = engineState.diagnostics?.contextRecoveryStatus;
        if (recovery && recovery !== 'idle') {
            autoModelLoadTargetKeyRef.current = null;
            return;
        }
        // Explicit native QA owns unload/reload until process restart, including
        // cold-reopen checkpoints and failed drains.
        if (isAndroidQaThreadModelReserved(isTtsQaBusy)) {
            autoModelLoadTargetKeyRef.current = null;
            return;
        }
        if (
            isAutotuning
            || engineState.auxiliaryOperation
            || engineState.auxiliaryRestoreError
            || !isScreenFocused
            || !activeThreadId
            || !currentChatActiveModelId
            || isGenerationBusy
            || isPendingModelSelectionForCurrentThread
        ) {
            return;
        }

        if (
            engineState.status === EngineStatus.READY
            && engineState.activeModelId === currentChatActiveModelId
            && isCurrentChatModelReady
        ) {
            autoModelLoadTargetKeyRef.current = null;
            return;
        }

        void modelRegistryRevision;
        const threadModel = registry.getModel(currentChatActiveModelId);
        const canAutoLoadThreadModel = threadModel?.localPath
            && (
                threadModel.lifecycleStatus === LifecycleStatus.DOWNLOADED
                || threadModel.lifecycleStatus === LifecycleStatus.ACTIVE
            );
        if (!canAutoLoadThreadModel) {
            return;
        }

        const targetKey = `${activeThreadId}:${currentChatActiveModelId}:${loraExecutionIdentity(activeThread?.loraSnapshot)}`;
        if (autoModelLoadTargetKeyRef.current === targetKey) {
            return;
        }
        autoModelLoadTargetKeyRef.current = targetKey;

        // The owner can change before React renders the next engine snapshot.
        const isCurrentAutoLoad = () => autoModelLoadTargetKeyRef.current === targetKey
            && !isAndroidQaThreadModelReserved();
        void executeThreadModelLoad({
            targetModelId: currentChatActiveModelId,
            threadId: activeThreadId,
            expectedThreadModelId: currentChatActiveModelId,
            applySelection: false,
            options: { preferLastWorkingProfile: true },
        }).then((result) => {
            if (result.status === 'failed' && isCurrentAutoLoad()) {
                showAlertForError(
                    'chat.threadModelLoadErrorTitle',
                    'ChatScreen.autoLoadThreadModel',
                    toAppError(result.error, 'model_load_failed'),
                );
            }
            if (
                result.status === 'stale'
                && autoModelLoadTargetKeyRef.current === targetKey
            ) {
                autoModelLoadTargetKeyRef.current = null;
            }
        }).catch((error) => {
            if (!isCurrentAutoLoad()) return;
            try {
                showAlertForError(
                    'chat.threadModelLoadErrorTitle',
                    'ChatScreen.autoLoadThreadModel',
                    toAppError(error, 'model_load_failed'),
                );
            } catch {
                performanceMonitor.incrementCounter(
                    'chat.modelSelection.errorHandlerFailed',
                );
            }
        });
    }, [
        activeThreadId,
        currentChatActiveModelId,
        engineState.activeModelId,
        isAutotuning,
        engineState.auxiliaryOperation,
        engineState.auxiliaryRestoreError,
        engineState.diagnostics?.contextRecoveryStatus,
        engineState.status,
        executeThreadModelLoad,
        isGenerationBusy,
        isPendingModelSelectionForCurrentThread,
        isScreenFocused,
        modelRegistryRevision,
        showAlertForError,
        activeThread,
        isCurrentChatModelReady,
        isTtsQaBusy,
    ]);

    useEffect(() => {
        if (!pendingModelSelection) {
            return;
        }

        if (pendingModelSelection.threadId !== activeThreadId) {
            return;
        }

        if (currentChatActiveModelId === pendingModelSelection.modelId) {
            setPendingModelSelection(null);
        }
    }, [activeThreadId, currentChatActiveModelId, pendingModelSelection]);

    useEffect(() => {
        if (!isScreenFocused) {
            if (Platform.OS === 'android') resetAndroidKeyboardState();
            return;
        }
        if (Platform.OS !== 'android') {
            const show = Keyboard.addListener('keyboardWillShow', () => setActionPanel(null));
            return () => show.remove();
        }

        baseWindowHeightRef.current = Dimensions.get('window').height;

        const dimensionsSubscription = Dimensions.addEventListener('change', ({ window }) => {
            if (!isKeyboardVisibleRef.current) {
                baseWindowHeightRef.current = window.height;
                return;
            }

            updateAndroidKeyboardInsetFromLayout();
        });

        const showKeyboard = (metrics: AndroidKeyboardMetrics) => {
            if (!isKeyboardVisibleRef.current) setActionPanel(null);
            isKeyboardVisibleRef.current = true;
            setVisibleWithoutBottomInset(false);
            setIsAndroidKeyboardVisible(true);
            androidKeyboardMetricsRef.current = metrics;
            updateAndroidKeyboardInsetFromLayout();
        };

        // RN does not send frame changes on Android. Once the window has reported
        // its own insets, late RN show/hide events must not overwrite them.
        let hasNativeSnapshot = false;
        const onKeyboardInsets = (top: number | null, visibleWithoutBottomInset = false) => {
            hasNativeSnapshot = true;
            if (top === null) resetAndroidKeyboardState(visibleWithoutBottomInset);
            else showKeyboard({ rootTop: top });
        };
        let stopObserving = observeAndroidKeyboardInsets(keyboardViewportRef.current, onKeyboardInsets);
        refreshKeyboardInsetsRef.current = () => {
            stopObserving?.();
            hasNativeSnapshot = false;
            stopObserving = observeAndroidKeyboardInsets(keyboardViewportRef.current, onKeyboardInsets);
        };
        const keyboardShowSubscription = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }: KeyboardEvent) => {
            if (!hasNativeSnapshot) {
                showKeyboard({ height: endCoordinates.height, reportedScreenY: endCoordinates.screenY });
            }
        });
        const keyboardHideSubscription = Keyboard.addListener('keyboardDidHide', () => {
            if (!hasNativeSnapshot) resetAndroidKeyboardState();
        });
        // Focus can return while the IME is already visible, without another show event.
        const current = Keyboard.metrics?.();
        if (!hasNativeSnapshot && current) {
            showKeyboard({ height: current.height, reportedScreenY: current.screenY });
        }

        return () => {
            if (keyboardMeasureFrameRef.current !== null) {
                cancelAnimationFrame(keyboardMeasureFrameRef.current);
                keyboardMeasureFrameRef.current = null;
            }
            dimensionsSubscription.remove();
            refreshKeyboardInsetsRef.current = null;
            stopObserving?.();
            androidKeyboardMetricsRef.current = null;
            keyboardShowSubscription.remove();
            keyboardHideSubscription.remove();
        };
    }, [isScreenFocused, resetAndroidKeyboardState, setVisibleWithoutBottomInset, updateAndroidKeyboardInsetFromLayout]);

    useEffect(() => {
        return () => {
            if (autoScrollFrameRef.current !== null) {
                cancelAnimationFrame(autoScrollFrameRef.current);
                autoScrollFrameRef.current = null;
            }

            if (keyboardMeasureFrameRef.current !== null) {
                cancelAnimationFrame(keyboardMeasureFrameRef.current);
                keyboardMeasureFrameRef.current = null;
            }

            clearEndDragFinalizeTimeout();
            clearTouchEndFinalizeTimeout();
            clearForcedScrollTimeouts();
        };
    }, [clearEndDragFinalizeTimeout, clearForcedScrollTimeouts, clearTouchEndFinalizeTimeout]);

    useEffect(() => {
        setShouldFollowLatestMessage(true);
        isUserInteractingRef.current = false;
        forcedFollowPassesRef.current = 0;
        clearForcedScrollTimeouts();
        setPendingRegenerateMessage(null);
        setComposerDraft('');
        setActionPanel(null);
        setPresetSelectorOpen(false);
        setModelSelectorOpen(false);
        closeModelParameters();
    }, [
        activeThread?.id,
        clearForcedScrollTimeouts,
        closeModelParameters,
        newThreadRevision,
        setShouldFollowLatestMessage,
    ]);

    useFocusEffect(
        useCallback(() => {
            if (Platform.OS !== 'android') {
                return undefined;
            }

            const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
                if (actionPanel) {
                    setActionPanel(null);
                    return true;
                }
                return isGenerationBusy
                    ? true
                    : handleAndroidBackNavigation({
                        canGoBack: router.canGoBack(),
                        onGoBack: () => {
                            router.back();
                        },
                    });
            });

            return () => {
                subscription.remove();
            };
        }, [actionPanel, isGenerationBusy, router]),
    );

    useEffect(() => {
        const hasForcedFollowPass = forcedFollowPassesRef.current > 0;

        if (!messages.length || (!shouldStickToBottomRef.current && !hasForcedFollowPass)) {
            return;
        }

        scheduleScrollToLatestMessage(false, hasForcedFollowPass);
    }, [lastMessageSignature, messages.length, scheduleScrollToLatestMessage]);

    const renderChatMessage = useCallback(({ item: msg, index }: { item: ChatMessage; index: number }) => {
        if (msg.kind === 'model_switch') {
            return (
                <ChatSystemEventRow
                    id={msg.id}
                    fromModelId={msg.switchFromModelId ?? ''}
                    toModelId={msg.switchToModelId ?? msg.modelId ?? ''}
                    onLayout={index === messages.length - 1 ? handleLastMessageLayout : undefined}
                />
            );
        }

        return (
            <ChatMessageBubble
                id={msg.id}
                createdAt={msg.createdAt}
                isUser={msg.role === 'user'}
                content={msg.content}
                attachments={msg.attachments}
                thoughtContent={msg.thoughtContent}
                errorMessage={msg.errorMessage}
                errorCode={msg.errorCode}
                structuredOutput={msg.structuredOutput}
                toolRun={msg.toolRun}
                isStreaming={msg.state === 'streaming'}
                messageState={msg.state}
                isCurrentStop={msg.id === stoppedReplyId}
                tokensPerSec={settings.showAdvancedInferenceControls ? msg.tokensPerSec : undefined}
                inferenceMetrics={settings.showAdvancedInferenceControls ? msg.inferenceMetrics : undefined}
                canDelete={msg.state !== 'streaming' && !isGenerationBusy}
                canRegenerate={
                    msg.role === 'user'
                    && msg.state === 'complete'
                    && !isGenerationBusy
                    && !isInputDisabled
                }
                canSpeak={msg.role === 'assistant' && msg.state === 'complete' && !isGenerationBusy
                    && !speechCleanupPending && !isTtsQaBusy}
                onSpeak={openSpeechPreview}
                onDelete={handleDeleteMessage}
                onRegenerate={handleBeginRegenerateFromMessage}
                onLayout={index === messages.length - 1 ? handleLastMessageLayout : undefined}
            />
        );
    }, [
        handleBeginRegenerateFromMessage,
        handleDeleteMessage,
        handleLastMessageLayout,
        isGenerationBusy,
        isInputDisabled,
        isTtsQaBusy,
        messages.length,
        openSpeechPreview,
        settings.showAdvancedInferenceControls,
        speechCleanupPending,
        stoppedReplyId,
    ]);

    const canConfigureSearch = () => {
        const chat = useChatStore.getState();
        return !isGenerationBusy && !isModelSelectionPending && !retrievalPreparationOwnerRef.current
            && !hasActiveChatGenerationWork() && chat.activeThreadId === (activeThread?.id ?? null)
            && (activeThread ? Boolean(chat.threads[activeThread.id]) : chat.newThreadRevision === newThreadRevision);
    };
    const changeSearch = (next: DocumentRetrievalSettings) => {
        if (!canConfigureSearch()) return false;
        if (activeThread) {
            useChatStore.getState().updateThreadDocumentRetrieval(activeThread.id, next);
            const saved = useChatStore.getState().threads[activeThread.id]?.documentRetrieval;
            return saved?.mode === next.mode && saved.rerank === next.rerank;
        }
        setDraftRetrievalSettings({ owner: draftParametersOwner, settings: next });
        return true;
    };
    const beginSearchSetup = useChatSearchSetup(
        activeThread ? `thread:${activeThread.id}` : `draft:${draftParametersOwner}`,
        isScreenFocused, canConfigureSearch, () => {
            if (!isInstalledSearchModel('embedding', getAuxiliarySelection('embedding'))) return false;
            return changeSearch({ ...retrievalSettings, mode: 'hybrid' });
        },
    );
    const showDocumentShortcut = documentAttachmentDrafts.drafts.length > 0 || retrievalDocuments.length > 0
        || retrievalSettings.mode !== 'lexical' || retrievalSettings.rerank || isPreparingRetrieval
        || Boolean(retrievalStatus.lastSearch || retrievalStatus.cacheFailures?.length);

    return (
        <>
            {Platform.OS === 'android' ? (
                <View
                    ref={keyboardViewportRef}
                    testID="chat-android-keyboard-viewport"
                    style={StyleSheet.absoluteFill}
                    pointerEvents="none"
                    accessible={false}
                    collapsable={false}
                    onLayout={updateAndroidKeyboardInsetFromLayout}
                />
            ) : null}
            <ChatHeader
                androidContentBlurTargetRef={warmupContentBlurTargetRef}
                title={headerTitle}
                presetLabel={activePresetLabel}
                modelLabel={headerModelLabel}
                modelSelectable={hasDownloadedModels}
                statusLabel={statusLabel}
                statusTone={statusTone}
                actionsExpanded={actionPanel !== null}
                onMoveInput={moveComposer}
                inputRaised={isComposerRaised}
                onToggleActions={comparisonController.comparison ? undefined : () => {
                    if (!actionPanel) Keyboard.dismiss();
                    setActionPanel(current => current ? null : 'menu');
                }}
                canStartNewChat={!isGenerationBusy}
                onStartNewChat={() => {
                    try {
                        startNewChat();
                        handleCancelComposerMode();
                    } catch (error: any) {
                        showAlertForError('conversations.startNewChatErrorTitle', 'ChatScreen.startNewChat', error);
                    }
                }}
                onOpenModelControls={() => {
                    setActionPanel(null);
                    openModelParameters(configurableModelId);
                }}
                onOpenPresetSelector={() => {
                    setActionPanel(null);
                    setPresetSelectorOpen(true);
                }}
                canOpenPresetSelector={!isGenerationBusy}
                onOpenModelSelector={hasDownloadedModels ? openModelSelector : undefined}
                canOpenModelSelector={canOpenModelSelector}
                canOpenModelControls={Boolean(configurableModelId) && !isGenerationBusy && !isModelSelectionPending && !isAutotuning}
                onBack={!isGenerationBusy && router.canGoBack() ? () => router.back() : undefined}
            />

            <Box testID="chat-document-controls-region" style={{ paddingTop: headerInset }}>
                {comparisonController.comparison ? (
                    <ChatComparisonPanel comparison={comparisonController.comparison}
                        question={messages.findLast(message => message.role === 'user')?.content}
                        onStop={(index) => { void comparisonController.stop(index); }}
                        onChoose={comparisonController.choose} onClose={comparisonController.close} />
                ) : actionPanel || toolSettings.enabled || showDocumentShortcut ? (
                    <ChatActionBar
                        panel={actionPanel}
                        toolsEnabled={toolSettings.enabled}
                        showDocuments={showDocumentShortcut}
                        documentMode={retrievalSettings.rerank ? `${retrievalSettings.mode}+rerank` : retrievalSettings.mode}
                        compareDisabled={isInputDisabled || isTtsQaBusy || speechCleanupPending || Boolean(speechPreview)}
                        speechDisabled={isGenerationBusy || isTtsQaBusy || speechCleanupPending || speechUiError === 'storage_failed'}
                        onCompare={() => {
                            if (comparisonReason) {
                                setActionPanel(actionPanel === 'comparison' ? 'menu' : 'comparison');
                                return;
                            }
                            setActionPanel(null);
                            Keyboard.dismiss();
                            void comparisonController.start().catch((error) => {
                                showAlertForError('common.actionFailed', 'ChatScreen.compare', error);
                            });
                        }}
                        onSpeak={() => {
                            setActionPanel(null);
                            openSpeechPreview();
                        }}
                        onTools={() => {
                            if (!actionPanel) Keyboard.dismiss();
                            setActionPanel(actionPanel === 'tools' ? 'menu' : 'tools');
                        }}
                        onDocuments={() => {
                            if (!actionPanel) Keyboard.dismiss();
                            if (actionPanel !== 'documents' && activeThread && useChatStore.getState().activeThreadId === activeThread.id) {
                                void refreshDocumentRetrievalPreparationMetadata(activeThread.id);
                            }
                            setActionPanel(actionPanel === 'documents' ? 'menu' : 'documents');
                        }}
                    />
                ) : null}
                {actionPanel === 'comparison' && comparisonReason ? (
                    <Text colorRole="secondary" className="mx-4 mb-2 text-sm" accessibilityLiveRegion="polite">
                        {t(`comparison.${comparisonReason}`)}
                    </Text>
                ) : null}
                {speechUiError ? <Text className="mx-4 mb-2" colorRole="danger" accessibilityLiveRegion="polite">{t('tts.errors.' + speechUiError)}</Text> : null}
                {actionPanel === 'tools' ? (
                    <ScrollView className="max-h-64" keyboardShouldPersistTaps="handled">
                        <ChatToolsControl settings={toolSettings}
                            disabled={isModelSelectionPending || isPreparingRetrieval || (isGenerationBusy && !toolSettings.enabled)}
                            onChange={(next) => {
                                const chatState = useChatStore.getState();
                                try {
                                    if (activeThread) {
                                        if (chatState.activeThreadId === activeThread.id) chatState.updateThreadToolSettings(activeThread.id, next);
                                    } else if (chatState.activeThreadId === null && chatState.newThreadRevision === newThreadRevision) {
                                        setDraftToolSettings({ owner: draftParametersOwner, settings: next });
                                    }
                                } catch (error) {
                                    showAlertForError('common.actionFailed', 'ChatScreen.toolSettings', error);
                                }
                            }} />
                    </ScrollView>
                ) : null}
                <ChatDocumentRetrievalControl key={activeThread?.id ?? draftParametersOwner}
                    toolbarExpanded={actionPanel === 'documents'}
                    settings={retrievalSettings} disabled={isGenerationBusy || isModelSelectionPending}
                    embeddingModelName={isInstalledSearchModel('embedding', embeddingModel) ? embeddingModel?.name : undefined}
                    rerankerModelName={isInstalledSearchModel('reranker', rerankerModel) ? rerankerModel?.name : undefined}
                    documents={retrievalDocuments} actualMode={retrievalStatus.lastSearch?.actualMode}
                    fallbackReason={retrievalStatus.lastSearch?.fallbackReason}
                    cacheFailures={retrievalStatus.cacheFailures}
                    onManageModels={() => {
                        if (!isScreenActiveRef.current || !canConfigureSearch()) return;
                        router.push({ pathname: '/document-search', params: { chatSetup: beginSearchSetup() } });
                    }}
                    onChange={(next) => {
                        try {
                            if (isScreenActiveRef.current) changeSearch(next);
                        } catch (error) {
                            showAlertForError('common.actionFailed', 'ChatScreen.documentRetrieval', error);
                        }
                    }}
                    onPrepare={(attachmentId) => {
                        if (!activeThread || !isScreenActiveRef.current || useChatStore.getState().activeThreadId !== activeThread.id
                            || isGenerationBusy || isModelSelectionPending || retrievalPreparationOwnerRef.current) return;
                        const threadId = activeThread.id;
                        retrievalPreparationOwnerRef.current = threadId;
                        setRetrievalPreparationOwner(threadId);
                        void prepareDocumentRetrieval(threadId, [attachmentId])
                            .catch(() => undefined) // The preparation service exposes a localized failure state.
                            .finally(() => {
                                if (retrievalPreparationOwnerRef.current === threadId) retrievalPreparationOwnerRef.current = null;
                                setRetrievalPreparationOwner(owner => owner === threadId ? null : owner);
                            });
                    }}
                    onCancel={() => {
                        if (activeThread) cancelDocumentRetrievalPreparation(activeThread.id);
                    }} />
            </Box>
            {/* Keep the same input mounted and focused when moving it above the messages. */}
            <Box
                testID="chat-composer-layout"
                className="flex-1"
                style={isComposerRaised ? styles.raisedComposerLayout : undefined}
            >
            <ScreenAndroidContentBlurTarget
                blurTargetRef={warmupContentBlurTargetRef}
                style={styles.warmupContentBlurTarget}
                testID="chat-warmup-content-blur-target"
            >
                <Box className="flex-1">
                <Box className="flex-1 px-3 pt-1.5">
                    {shouldShowRecoveryBanner ? (
                        <Box className="mb-3">
                            <ChatStatusBanner
                                title={recoveryTitle}
                                description={recoveryDescription}
                                actionLabel={resolvedModelRecoveryActionLabel}
                                onAction={() => {
                                    void handleModelRecoveryAction();
                                }}
                                tone="warning"
                                iconName={hasActiveModel ? 'hourglass-empty' : modelRecoveryIcon}
                                testID="chat-recovery-banner"
                            />
                        </Box>
                    ) : null}

                    {activeThread?.status === 'stopped' && !stoppedReplyId ? (
                        <Box className="mb-2 px-1">
                            <StoppedReplyNotice current />
                        </Box>
                    ) : null}

                    {shouldOfferSummary ? (
                        <Box className="mb-3">
                            <ChatStatusBanner
                                title={t('chat.summaryUnavailableTitle')}
                                description={t('chat.summaryUnavailableDescription', { count: truncatedMessageCount })}
                                tone="info"
                                iconName="notes"
                            />
                        </Box>
                    ) : null}

                    {activeThread?.summary && !activeThread.summary.isPlaceholder ? (
                        <Box className="mb-3">
                            <ChatStatusBanner
                                title={t('chat.summarySavedTitle')}
                                description={activeThread.summary.content}
                                tone="neutral"
                                iconName="notes"
                            />
                        </Box>
                    ) : null}

                    {hardwareBannerInputs.showLowMemoryWarning ? (
                        <Box className="mb-3">
                            <ChatStatusBanner
                                title={t('chat.memoryPressureTitle')}
                                description={t('chat.memoryPressureDescription')}
                                tone="warning"
                                iconName="memory"
                            />
                        </Box>
                    ) : null}

                    {hardwareBannerInputs.showThermalWarning ? (
                        <Box className="mb-3">
                            <ChatStatusBanner
                                title={t('chat.thermalTitle')}
                                description={thermalWarningMessage}
                                tone="warning"
                                iconName="whatshot"
                            />
                        </Box>
                    ) : null}

                    <AndroidQaGenerationEvidenceSurface
                        documentDraftCount={documentAttachmentDrafts.drafts.length}
                        topInset={0}
                        onOpenTtsPreview={openQaSpeechPreview}
                        isTtsPreviewOpen={Boolean(speechPreview)}
                        getHookActions={getQaHookActions}
                        isDocumentPreparationActive={isPreparingDocuments || isPreparingRetrieval}
                    />

                    <Box testID="chat-list-viewport" className="flex-1" onLayout={handleListViewportLayout}>
                        {hasMessages ? (
                            <FlashList
                                key={activeThread?.id ?? 'no-thread'}
                                ref={listRef}
                                data={displayMessages}
                                extraData={`${lastMessageSignature}:${pendingRegenerateMessage?.messageId ?? 'none'}:${isInputDisabled ? 'disabled' : 'enabled'}`}
                                showsVerticalScrollIndicator={false}
                                scrollEventThrottle={16}
                                keyboardShouldPersistTaps="handled"
                                onTouchStart={handleListTouchStart}
                                onTouchEnd={handleListTouchEnd}
                                onTouchCancel={handleListTouchCancel}
                                contentContainerStyle={{ paddingTop: 4, paddingBottom: listBottomPadding, flexGrow: 1 }}
                                maintainVisibleContentPosition={listMaintainVisibleContentPosition}
                                onContentSizeChange={handleListContentSizeChange}
                                onLoad={handleListContentSizeChange}
                                onScroll={handleListScroll}
                                onScrollBeginDrag={handleListScrollBeginDrag}
                                onScrollEndDrag={handleListScrollEndDrag}
                                onMomentumScrollBegin={handleListMomentumScrollBegin}
                                onMomentumScrollEnd={handleListMomentumScrollEnd}
                                ItemSeparatorComponent={() => <Box className="h-2" />}
                                ListHeaderComponent={isAndroidQaGenerationEvidenceEnabled() ? (
                                    <View
                                        accessible
                                        accessibilityLabel="chat-history-start-anchor"
                                        collapsable={false}
                                        testID="chat-history-start-anchor"
                                        style={styles.chatHistoryStartAnchor}
                                    />
                                ) : null}
                                keyExtractor={(item) => item.id}
                                renderItem={renderChatMessage}
                            />
                        ) : shouldShowRecoveryCard ? (
                            <Box
                                className="flex-1 justify-center px-3 pb-10"
                                style={{
                                    paddingBottom: 40 + tabBarInset,
                                }}
                            >
                                <ScreenCard
                                    testID="chat-recovery-card"
                                    tone="warning"
                                    padding="none"
                                    className="items-center px-6 py-8"
                                >
                                    <ScreenIconTile
                                        iconName={retryDraftModelId && !isModelInitializing ? 'refresh' : hasActiveModel ? 'hourglass-empty' : modelRecoveryIcon}
                                        tone="warning"
                                        size="lg"
                                        iconSize="xl"
                                        className="h-16 w-16 rounded-full"
                                    />

                                    {hasActiveModel ? (
                                        <ScreenSurface material={{ role: 'control', variant: 'inline' }} shape="full" className="mt-4 px-3 py-1.5">
                                            <Text colorRole="secondary" className="text-xs font-semibold uppercase tracking-wide">
                                                {modelLabel}
                                            </Text>
                                        </ScreenSurface>
                                    ) : null}

                                    <Text colorRole="primary"
                                        className="mt-5 text-center text-xl font-semibold leading-7  "
                                    >
                                        {recoveryTitle}
                                    </Text>

                                    {isModelInitializing ? (
                                        <ScreenSurface tone="accent" withControlTint className="mt-4 w-full px-3 py-2.5">
                                            <Box className="mb-2 flex-row items-center justify-end">
                                                <ScreenSurface material={{ role: 'control', variant: 'inline', tone: 'accent' }} shape="full" className="px-2.5 py-1">
                                                    <Text colorRole="accent" className="text-xs font-bold">
                                                        {warmupProgressPercent}%
                                                    </Text>
                                                </ScreenSurface>
                                            </Box>
                                            <ProgressBar
                                                testID="chat-recovery-warmup-progress-track"
                                                fillTestID="chat-recovery-warmup-progress-fill"
                                                valuePercent={warmupProgressPercent}
                                                size="lg"
                                                tone="primary"
                                                variant="framed"
                                            />
                                        </ScreenSurface>
                                    ) : null}

                                    <Text colorRole="secondary"
                                        className="mt-3 text-center text-sm leading-6  "
                                    >
                                        {recoveryDescription}
                                    </Text>

                                    <Button
                                        size="md"
                                        className="mt-6 self-stretch"
                                        onPress={() => {
                                            void handleModelRecoveryAction();
                                        }}
                                    >
                                        <MaterialSymbols
                                            name={retryDraftModelId ? 'refresh' : hasActiveModel ? 'tune' : modelRecoveryIcon}
                                            size={18}
                                            colorRole="onAccent"
                                        />
                                        <ButtonText>{resolvedModelRecoveryActionLabel}</ButtonText>
                                    </Button>

                                </ScreenCard>
                            </Box>
                        ) : (
                            <Box
                                testID="chat-empty-state"
                                className="flex-1 px-6 pb-8"
                            >
                                <Box className="items-center pt-14">
                                    <Text colorRole="primary" className="text-xl font-semibold  ">
                                        {t('chat.noMessages')}
                                    </Text>
                                    <Text colorRole="tertiary" className="mt-2 text-center text-sm leading-6  ">
                                        {activeThread
                                            ? t('chat.emptyExistingThread')
                                            : t('chat.emptyNewThread')}
                                    </Text>
                                </Box>
                            </Box>
                        )}
                    </Box>
                </Box>

                </Box>
            </ScreenAndroidContentBlurTarget>

            {Platform.OS === 'ios' ? (
                    <View
                        testID="chat-keyboard-avoiding-view"
                        onLayout={handleComposerContainerLayout}
                        style={composerBottomInsetStyle}
                    >
                        <KeyboardAvoidingView
                            behavior="padding"
                            keyboardVerticalOffset={tabBarHeight}
                        >
                            <ChatInputBar
                                draft={composerDraft}
                                responseFormat={paramsSource.output?.mode}
                                onUsePlainText={handleUsePlainText}
                                onDraftChange={setComposerDraft}
                                allowEmptyMessageSend={canSendRetainedRegenerateAttachments}
                                onSendMessage={handleSendMessage}
                                sendDisabled={retainedRegenerateAttachmentsSendBlocked}
                                onStopGeneration={stopGeneration}
                                disabled={isInputDisabled}
                                disabledPlaceholder={disabledPlaceholder}
                                isSending={isGenerating || isPreparingDocuments}
                                androidContentBlurTargetRef={warmupContentBlurTargetRef}
                                attachmentDrafts={imageAttachmentDrafts.drafts}
                                documentAttachmentDrafts={documentAttachmentDrafts.drafts}
                                mediaAttachmentDrafts={mediaAttachmentDrafts.drafts}
                                onAttachImages={imageAttachmentDrafts.attachImages}
                                onAttachDocuments={handleAttachDocuments}
                                onAttachAudio={mediaAttachmentDrafts.attachAudio}
                                onAttachVideo={mediaAttachmentDrafts.attachVideo}
                                videoAttachmentsEnabled={videoAttachmentsEnabled}
                                isVideoAttachmentActionBusy={mediaAttachmentDrafts.isPickingVideo}
                                onRecordAudio={openAudioRecording}
                                recordingDisabledReason={recordingDisabledReason}
                                onRemoveAttachmentDraft={imageAttachmentDrafts.removeDraft}
                                onRemoveDocumentAttachmentDraft={documentAttachmentDrafts.removeDraft}
                                onRemoveMediaAttachmentDraft={mediaAttachmentDrafts.removeDraft}
                                imageAttachmentsEnabled={imageAttachmentsEnabled}
                                documentAttachmentsEnabled={documentAttachmentsEnabled}
                                audioAttachmentsSupported={audioAttachmentsSupported}
                                audioAttachmentsEnabled={audioAttachmentsEnabled}
                                imageAttachmentsDisabledReason={imageAttachmentsDisabledReason}
                                documentAttachmentsDisabledReason={documentAttachmentsDisabledReason}
                                audioAttachmentsDisabledReason={audioAttachmentsDisabledReason}
                                isImageAttachmentActionBusy={imageAttachmentDrafts.isPicking}
                                isDocumentAttachmentActionBusy={documentAttachmentDrafts.isPicking || isPreparingDocuments}
                                isAudioAttachmentActionBusy={mediaAttachmentDrafts.isPickingAudio}
                                attachmentsTray={retainedRegenerateAttachmentsTray}
                                modeLabel={pendingRegenerateMessage ? t('chat.editEarlierMessage') : undefined}
                                modeDescription={pendingRegenerateMessage
                                    ? t('chat.editEarlierMessageDescription')
                                    : undefined}
                                onCancelMode={pendingRegenerateMessage ? handleCancelComposerMode : undefined}
                            />
                        </KeyboardAvoidingView>
                    </View>
                ) : (
                    <View
                        testID="chat-keyboard-avoiding-view"
                        style={androidComposerContainerStyle}
                    >
                        <View onLayout={handleComposerContainerLayout}>
                            <ChatInputBar
                                draft={composerDraft}
                                responseFormat={paramsSource.output?.mode}
                                onUsePlainText={handleUsePlainText}
                                onInputFocusChange={setInputFocused}
                                onDraftChange={setComposerDraft}
                                allowEmptyMessageSend={canSendRetainedRegenerateAttachments}
                                onSendMessage={handleSendMessage}
                                sendDisabled={retainedRegenerateAttachmentsSendBlocked}
                                onStopGeneration={stopGeneration}
                                disabled={isInputDisabled}
                                disabledPlaceholder={disabledPlaceholder}
                                isSending={isGenerating || isPreparingDocuments}
                                androidContentBlurTargetRef={warmupContentBlurTargetRef}
                                attachmentDrafts={imageAttachmentDrafts.drafts}
                                documentAttachmentDrafts={documentAttachmentDrafts.drafts}
                                mediaAttachmentDrafts={mediaAttachmentDrafts.drafts}
                                onAttachImages={imageAttachmentDrafts.attachImages}
                                onAttachDocuments={handleAttachDocuments}
                                onAttachAudio={mediaAttachmentDrafts.attachAudio}
                                onAttachVideo={mediaAttachmentDrafts.attachVideo}
                                videoAttachmentsEnabled={videoAttachmentsEnabled}
                                isVideoAttachmentActionBusy={mediaAttachmentDrafts.isPickingVideo}
                                onRecordAudio={openAudioRecording}
                                recordingDisabledReason={recordingDisabledReason}
                                onRemoveAttachmentDraft={imageAttachmentDrafts.removeDraft}
                                onRemoveDocumentAttachmentDraft={documentAttachmentDrafts.removeDraft}
                                onRemoveMediaAttachmentDraft={mediaAttachmentDrafts.removeDraft}
                                imageAttachmentsEnabled={imageAttachmentsEnabled}
                                documentAttachmentsEnabled={documentAttachmentsEnabled}
                                audioAttachmentsSupported={audioAttachmentsSupported}
                                audioAttachmentsEnabled={audioAttachmentsEnabled}
                                imageAttachmentsDisabledReason={imageAttachmentsDisabledReason}
                                documentAttachmentsDisabledReason={documentAttachmentsDisabledReason}
                                audioAttachmentsDisabledReason={audioAttachmentsDisabledReason}
                                isImageAttachmentActionBusy={imageAttachmentDrafts.isPicking}
                                isDocumentAttachmentActionBusy={documentAttachmentDrafts.isPicking || isPreparingDocuments}
                                isAudioAttachmentActionBusy={mediaAttachmentDrafts.isPickingAudio}
                                attachmentsTray={retainedRegenerateAttachmentsTray}
                                modeLabel={pendingRegenerateMessage ? t('chat.editEarlierMessage') : undefined}
                                modeDescription={pendingRegenerateMessage
                                    ? t('chat.editEarlierMessageDescription')
                                    : undefined}
                                onCancelMode={pendingRegenerateMessage ? handleCancelComposerMode : undefined}
                            />
                        </View>
                        {shouldRenderAndroidKeyboardSpacerAfterComposer ? (
                            <Box testID="chat-android-keyboard-spacer" style={{ height: androidKeyboardInset }} />
                        ) : null}
                    </View>
            )}
            </Box>

            {shouldShowFloatingWarmupBanner ? (
                <ModelWarmupBanner
                    androidContentBlurTargetRef={warmupContentBlurTargetRef}
                    engineState={engineState}
                    multimodalReadiness={multimodalReadiness}
                    bottomOffset={warmupBannerBottomOffset}
                />
            ) : null}

            <ChatModelSelectorSheet
                visible={isModelSelectorOpen}
                models={downloadedModels}
                currentModelId={displayedChatActiveModelId}
                canSelect={!isGenerationBusy && !isAutotuning}
                androidContentBlurTargetRef={warmupContentBlurTargetRef}
                onClose={() => setModelSelectorOpen(false)}
                onSelectModel={(modelId) => confirmChatModelSwitch(t, modelId, () => {
                    void handleSelectModelFromHeader(modelId).catch((error) => {
                        try {
                            showAlertForError(
                                'common.actionFailed',
                                'ChatScreen.selectModel',
                                toAppError(error, 'model_load_failed'),
                            );
                        } catch {
                            performanceMonitor.incrementCounter(
                                'chat.modelSelection.errorHandlerFailed',
                            );
                        }
                    });
                })}
            />

            <PresetSelectorSheet
                visible={isPresetSelectorOpen}
                canSelect={!isGenerationBusy}
                activePresetId={selectedPreset?.id ?? null}
                androidContentBlurTargetRef={warmupContentBlurTargetRef}
                onClose={() => setPresetSelectorOpen(false)}
                onSelectPreset={(presetId: string | null) => {
                    if (isGenerationBusy || hasActiveChatGenerationWork()) {
                        return;
                    }
                    const presetSnapshot = resolvePresetSnapshot(presetId);
                    selectActiveChatPreset(presetId);

                    if (activeThread) {
                        updateThreadPresetSnapshot(activeThread.id, presetId, presetSnapshot);
                    }
                }}
                onManagePresets={() => {
                    if (isGenerationBusy || hasActiveChatGenerationWork()) {
                        return;
                    }
                    router.push('/presets');
                }}
            />

            <ModelParametersSheet
                {...modelParametersSheetProps}
                generationScopeKey={activeThread?.id ?? configurableModelId ?? 'defaults'}
                diagnosticBusy={diagnosticBusy}
                onPrefill={() => void runDiagnostic('prefill')}
                onInspectTokens={() => void runDiagnostic('tokens')}
                onCancelDiagnostics={() => diagnosticAbortRef.current?.abort()}
                androidContentBlurTargetRef={warmupContentBlurTargetRef}
            />
            {speechPreview ? <TtsPreviewSheet key={speechPreview.id}
                initialText={speechPreview.text} reviewReason={speechPreview.reason} source={speechPreview.source}
                isPreviewCurrent={isSpeechPreviewCurrent} onClose={closeSpeechPreview}
                onCleanupFailure={onSpeechCleanupFailure} onReferencePickerHandoff={beginReferencePickerHandoff}
                onOpenModels={(draft) => {
                    if (!isSpeechPreviewCurrent()) return;
                    closeSpeechPreview();
                    if (!speechMounted.current || speechCleanupFailed.current) return;
                    const { reason, source, originalContent } = speechPreview;
                    const pending = {
                        preview: { text: draft, reason, source, originalContent },
                        threadId: activeThread?.id ?? null, newThreadRevision, blurred: false,
                    };
                    if (!isSpeechReturnCurrent(pending)) return;
                    speechReturn.current = pending;
                    router.push('/speech');
                }} /> : null}
            {recordingOwner ? <AudioRecordingSheet key={recordingOwner} ownerKey={recordingOwner} purpose="chat"
                isCurrent={() => isScreenFocused && recordingOwner === attachmentOwnerKey && audioAttachmentsEnabled}
                onAttach={(prepared, _source, options) => mediaAttachmentDrafts.attachRecordedAudio(prepared, options)}
                onClose={() => setRecordingOwner(null)} onCleanupFailure={onSpeechCleanupFailure} /> : null}
            <ErrorReportSheet
                {...errorReportSheetProps}
                androidContentBlurTargetRef={warmupContentBlurTargetRef}
            />
        </>
    );
};

export const ChatScreen = () => (
    <ScreenRoot className="w-full max-w-2xl mx-auto">
        <ChatScreenContent />
    </ScreenRoot>
);

const styles = StyleSheet.create({
    androidQaEvidenceSurface: {
        gap: 2,
        paddingHorizontal: 4,
        paddingVertical: 2,
    },
    androidQaEvidenceActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 4,
    },
    androidQaEvidenceMarker: {
        height: 1,
        width: 1,
    },
    chatHistoryStartAnchor: {
        height: 1,
        width: 1,
    },
    warmupContentBlurTarget: {
        flex: 1,
    },
    raisedComposerLayout: {
        flexDirection: 'column-reverse',
    },
    androidFloatingComposer: {
        position: 'absolute',
        left: 0,
        right: 0,
        zIndex: 20,
        elevation: 20,
    },
});
