import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Image, Keyboard, Platform, ScrollView, StyleSheet } from 'react-native';
import { Box } from '@/components/ui/box';
import { Text } from '@/components/ui/text';
import { ScreenActionPill, ScreenIconButton, ScreenIconTile, ScreenInlineInput, ScreenSurface } from './ScreenShell';
import { MaterialSymbols } from './MaterialSymbols';
import { ThinkingPulse } from './ThinkingPulse';
import { shouldReduceAndroidQaStreamingMotion } from '../../services/AndroidQaGenerationEvidence';
import type { StructuredOutputOptions } from '../../utils/structuredOutput';
import { screenChromeTokens } from '../../utils/themeTokens';
import { useTheme } from '../../providers/ThemeProvider';
import { useTranslation } from 'react-i18next';
import { getReportedErrorMessage } from '../../services/AppError';
import { ListPickerSheet, type ListPickerSheetItem } from './ListPickerSheet';
import {
    MAX_CHAT_IMAGE_ATTACHMENTS,
    getSendableDraftImageAttachments,
    hasFailedDraftImageAttachments,
} from '../../utils/chatImageAttachments';
import {
    MAX_CHAT_ATTACHMENTS_BY_KIND,
    getSendableDraftMediaAttachments,
    getSendableDraftDocumentAttachments,
    hasFailedDraftDocumentAttachments,
} from '../../utils/chatAttachments';
import type { AttachmentDraft } from '../../types/multimodal';
import type { ChatDocumentAttachmentDraft, ChatMediaAttachmentDraft } from '../../types/attachments';
import type { AndroidBlurTargetRef } from '../../utils/androidBlur';
import { markInteractiveWorkStarted } from '../../utils/idleTask';
import { formatDeviceBytes } from '../../utils/displayNumbers';
import { EffectSurface } from '../../design-system/materials/EffectSurface';
import { Surface } from '../../design-system/materials/Surface';

const CHAT_COMPOSER_MATERIAL = { role: 'chrome', variant: 'composer' } as const;
const CHAT_PRIMARY_ACTION_MATERIAL = { role: 'control', variant: 'selected', tone: 'primary' } as const;
const CHAT_DISABLED_ACTION_MATERIAL = { role: 'control', variant: 'inline', tone: 'neutral' } as const;
const CHAT_MODE_MATERIAL = { role: 'content', variant: 'composerMode' } as const;
const CHAT_COMPOSER_ACTION_SIZE = 'default' as const;
const CHAT_COMPOSER_ACTION_ICON_SIZE = 'md' as const;

interface ChatInputBarProps {
    onSendMessage: (content: string) => Promise<void> | void;
    onStopGeneration?: () => Promise<void> | void;
    disabled?: boolean;
    disabledPlaceholder?: string;
    sendDisabled?: boolean;
    isSending?: boolean;
    draft?: string;
    onDraftChange?: (value: string) => void;
    onInputFocusChange?: (focused: boolean) => void;
    allowEmptyMessageSend?: boolean;
    androidContentBlurTargetRef?: AndroidBlurTargetRef | null;
    modeLabel?: string;
    responseFormat?: StructuredOutputOptions['mode'];
    onUsePlainText?: () => void;
    modeDescription?: string;
    onCancelMode?: () => void;
    leadingActions?: React.ReactNode;
    trailingActions?: React.ReactNode;
    attachmentsTray?: React.ReactNode;
    attachmentDrafts?: AttachmentDraft[];
    documentAttachmentDrafts?: ChatDocumentAttachmentDraft[];
    mediaAttachmentDrafts?: ChatMediaAttachmentDraft[];
    onAttachImages?: () => Promise<void> | void;
    onAttachDocuments?: () => Promise<void> | void;
    onAttachAudio?: () => Promise<void> | void;
    onAttachVideo?: () => Promise<void> | void;
    onRecordAudio?: () => Promise<void> | void;
    onRemoveAttachmentDraft?: (draft: AttachmentDraft, index: number) => void;
    onRemoveDocumentAttachmentDraft?: (draft: ChatDocumentAttachmentDraft, index: number) => void;
    onRemoveMediaAttachmentDraft?: (draft: ChatMediaAttachmentDraft, index: number) => void;
    imageAttachmentsEnabled?: boolean;
    documentAttachmentsEnabled?: boolean;
    audioAttachmentsSupported?: boolean;
    audioAttachmentsEnabled?: boolean;
    videoAttachmentsEnabled?: boolean;
    imageAttachmentsDisabledReason?: string;
    documentAttachmentsDisabledReason?: string;
    audioAttachmentsDisabledReason?: string;
    recordingDisabledReason?: string;
    isImageAttachmentActionBusy?: boolean;
    isDocumentAttachmentActionBusy?: boolean;
    isAudioAttachmentActionBusy?: boolean;
    isVideoAttachmentActionBusy?: boolean;
}

const CHAT_INPUT_DRAFT_CONSUMED_ERROR_KEY = 'chatInputDraftConsumed';
const reportedChatInputErrors = new WeakSet<object>();

type ChatInputDraftConsumedError = Error & {
    [CHAT_INPUT_DRAFT_CONSUMED_ERROR_KEY]?: true;
};

export function markChatInputDraftConsumedError(error: unknown): unknown {
    if (error && typeof error === 'object') {
        (error as ChatInputDraftConsumedError)[CHAT_INPUT_DRAFT_CONSUMED_ERROR_KEY] = true;
        return error;
    }

    const wrapped = new Error(typeof error === 'string' ? error : 'Message send failed after the draft was consumed.');
    (wrapped as ChatInputDraftConsumedError)[CHAT_INPUT_DRAFT_CONSUMED_ERROR_KEY] = true;
    return wrapped;
}

export function isChatInputDraftConsumedError(error: unknown): boolean {
    return Boolean(
        error
        && typeof error === 'object'
        && (error as ChatInputDraftConsumedError)[CHAT_INPUT_DRAFT_CONSUMED_ERROR_KEY] === true,
    );
}

export function markChatInputErrorReported(error: unknown): unknown {
    if (error && typeof error === 'object') {
        reportedChatInputErrors.add(error);
        return error;
    }

    const wrapped = new Error(typeof error === 'string' ? error : 'Message send failed after its error was reported.');
    reportedChatInputErrors.add(wrapped);
    return wrapped;
}

export function isChatInputErrorReported(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && reportedChatInputErrors.has(error));
}

function getAttachmentDraftPreviewCandidates(draft: AttachmentDraft): string[] {
    const seen = new Set<string>();

    return [draft.thumbnailUri, draft.previewUri, draft.localUri].filter((uri): uri is string => {
        if (!uri || uri.trim().length === 0 || seen.has(uri)) {
            return false;
        }

        seen.add(uri);
        return true;
    });
}

type AttachmentDraftPreviewProps = {
    draft: AttachmentDraft;
    index: number;
    accessibilityLabel: string;
    unavailableAccessibilityLabel: string;
};

function AttachmentDraftUnavailablePreview({ index, accessibilityLabel }: Pick<AttachmentDraftPreviewProps, 'index' | 'accessibilityLabel'>) {
    const { t } = useTranslation();

    return (
        <Box
            testID={`chat-image-attachment-unavailable-preview-${index}`}
            accessibilityRole="image"
            accessibilityLabel={accessibilityLabel}
            accessibilityState={{ disabled: true }}
            className="h-full w-full items-center justify-center rounded-xl"
        >
            <ScreenIconTile
                iconName="broken-image"
                tone="neutral"
                iconSize="sm"
                size="sm"
                className="h-8 w-8"
            />
            <Text role="status" className="sr-only">
                {t('chat.attachments.unavailable')}
            </Text>
        </Box>
    );
}

function AttachmentDraftPreview({ draft, index, accessibilityLabel, unavailableAccessibilityLabel }: AttachmentDraftPreviewProps) {
    const previewCandidates = getAttachmentDraftPreviewCandidates(draft);
    const previewCandidatesKey = previewCandidates.join('\u0000');
    const [candidateIndex, setCandidateIndex] = useState(0);
    const isUnavailable = previewCandidates.length === 0 || candidateIndex >= previewCandidates.length;
    const previewUri = isUnavailable ? '' : previewCandidates[candidateIndex] ?? '';

    useEffect(() => {
        setCandidateIndex(0);
    }, [previewCandidatesKey]);

    if (isUnavailable) {
        return (
            <AttachmentDraftUnavailablePreview
                index={index}
                accessibilityLabel={unavailableAccessibilityLabel}
            />
        );
    }

    return (
        <Image
            testID={`chat-image-attachment-preview-${index}`}
            accessibilityLabel={accessibilityLabel}
            source={{ uri: previewUri }}
            style={styles.attachmentPreviewImage}
            onError={() => {
                setCandidateIndex((currentIndex) => {
                    if (currentIndex >= previewCandidates.length - 1) {
                        return previewCandidates.length;
                    }

                    return currentIndex + 1;
                });
            }}
        />
    );
}

function formatAttachmentSize(sizeBytes: number | undefined, language?: string): string | null {
    return typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes > 0
        ? formatDeviceBytes(sizeBytes, language)
        : null;
}

function joinUniqueHelperTexts(entries: (string | null)[]): string | null {
    const uniqueEntries = Array.from(new Set(entries.filter((entry): entry is string => Boolean(entry))));
    return uniqueEntries.join(' ') || null;
}

export const ChatInputBar = ({
    onSendMessage,
    onStopGeneration,
    disabled = false,
    disabledPlaceholder,
    sendDisabled = false,
    isSending = false,
    draft,
    onDraftChange,
    onInputFocusChange,
    allowEmptyMessageSend = false,
    androidContentBlurTargetRef,
    modeLabel,
    responseFormat,
    onUsePlainText,
    modeDescription,
    onCancelMode,
    leadingActions,
    trailingActions,
    attachmentsTray,
    attachmentDrafts = [],
    documentAttachmentDrafts = [],
    mediaAttachmentDrafts = [],
    onAttachImages,
    onAttachDocuments,
    onAttachAudio,
    onAttachVideo,
    onRecordAudio,
    onRemoveAttachmentDraft,
    onRemoveDocumentAttachmentDraft,
    onRemoveMediaAttachmentDraft,
    imageAttachmentsEnabled = false,
    documentAttachmentsEnabled = false,
    audioAttachmentsSupported = false,
    audioAttachmentsEnabled = false,
    videoAttachmentsEnabled = false,
    imageAttachmentsDisabledReason,
    documentAttachmentsDisabledReason,
    audioAttachmentsDisabledReason,
    recordingDisabledReason,
    isImageAttachmentActionBusy = false,
    isDocumentAttachmentActionBusy = false,
    isAudioAttachmentActionBusy = false,
    isVideoAttachmentActionBusy = false,
}: ChatInputBarProps) => {
    const [internalMessage, setInternalMessage] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isAttachmentMenuVisible, setIsAttachmentMenuVisible] = useState(false);
    const submitLockRef = useRef(false);
    const lastIosAttachmentAnnouncementRef = useRef<string | null>(null);
    const { t, i18n } = useTranslation();
    const theme = useTheme();
    const isCapsuleComposer = theme.resolvedTheme.components.chat.composerPresentation === 'capsule';
    const isControlled = typeof draft === 'string';
    const message = isControlled ? draft : internalMessage;
    const hasAttachmentCopyFailures = imageAttachmentsEnabled && hasFailedDraftImageAttachments(attachmentDrafts);
    const hasDocumentAttachmentCopyFailures = documentAttachmentsEnabled
        && hasFailedDraftDocumentAttachments(documentAttachmentDrafts);
    const hasTooLargeAttachmentFailures = imageAttachmentsEnabled
        && attachmentDrafts.some((attachmentDraft) => (
            attachmentDraft.copyStatus === 'failed'
            && attachmentDraft.errorReason === 'too_large'
        ));
    const hasTooLargeDocumentAttachmentFailures = documentAttachmentsEnabled
        && documentAttachmentDrafts.some((attachmentDraft) => (
            attachmentDraft.copyStatus === 'failed'
            && attachmentDraft.errorReason === 'too_large'
        ));
    const hasUnsupportedDocumentAttachmentFailures = documentAttachmentsEnabled
        && documentAttachmentDrafts.some((attachmentDraft) => (
            attachmentDraft.copyStatus === 'failed'
            && attachmentDraft.errorReason === 'unsupported_type'
        ));
    const hasCopyOrStorageAttachmentFailures = imageAttachmentsEnabled
        && attachmentDrafts.some((attachmentDraft) => (
            attachmentDraft.copyStatus === 'failed'
            && attachmentDraft.errorReason !== 'too_large'
        ));
    const hasCopyOrParseDocumentAttachmentFailures = documentAttachmentsEnabled
        && documentAttachmentDrafts.some((attachmentDraft) => (
            attachmentDraft.copyStatus === 'failed'
            && attachmentDraft.errorReason !== 'too_large'
            && attachmentDraft.errorReason !== 'unsupported_type'
        ));
    const audioMediaAttachmentDrafts = mediaAttachmentDrafts.filter((attachmentDraft) => attachmentDraft.kind === 'audio');
    const hasVideo = mediaAttachmentDrafts.some((item) => item.kind === 'video');
    const attachmentCount = attachmentDrafts.length + documentAttachmentDrafts.length + mediaAttachmentDrafts.length;
    const fileChipClassName = attachmentCount === 1
        ? 'relative min-h-16 w-64 justify-center rounded-2xl px-3 py-2'
        : 'relative min-h-16 w-44 justify-center rounded-2xl px-3 py-2';
    const videoOnly = hasVideo || isVideoAttachmentActionBusy;
    const hasTooLargeAudioAttachmentFailures = audioMediaAttachmentDrafts.some((attachmentDraft) => (
        attachmentDraft.copyStatus === 'failed'
        && attachmentDraft.errorReason === 'too_large'
    ));
    const hasUnsupportedAudioAttachmentFailures = audioMediaAttachmentDrafts.some((attachmentDraft) => (
        attachmentDraft.copyStatus === 'failed'
        && attachmentDraft.errorReason === 'unsupported_type'
    ));
    const hasAudioAttachmentCopyFailures = audioMediaAttachmentDrafts.some((attachmentDraft) => (
        attachmentDraft.copyStatus === 'failed'
        && attachmentDraft.errorReason !== 'too_large'
        && attachmentDraft.errorReason !== 'unsupported_type'
    ));
    const sendableAttachmentDrafts = imageAttachmentsEnabled
        ? getSendableDraftImageAttachments(attachmentDrafts)
        : [];
    const sendableDocumentAttachmentDrafts = documentAttachmentsEnabled
        ? getSendableDraftDocumentAttachments(documentAttachmentDrafts)
        : [];
    const mediaAttachmentDraftsWithEnabledCapability = mediaAttachmentDrafts.filter((attachmentDraft) => (
        (attachmentDraft.kind === 'audio' && audioAttachmentsEnabled)
        || (attachmentDraft.kind === 'video' && videoAttachmentsEnabled)
    ));
    const sendableMediaAttachmentDrafts = getSendableDraftMediaAttachments(mediaAttachmentDraftsWithEnabledCapability);
    const nonFailedAttachmentDrafts = imageAttachmentsEnabled
        ? attachmentDrafts.filter((attachmentDraft) => attachmentDraft.copyStatus !== 'failed')
        : [];
    const nonFailedDocumentAttachmentDrafts = documentAttachmentsEnabled
        ? documentAttachmentDrafts.filter((attachmentDraft) => attachmentDraft.copyStatus !== 'failed')
        : [];
    const nonFailedMediaAttachmentDrafts = mediaAttachmentDraftsWithEnabledCapability
        .filter((attachmentDraft) => attachmentDraft.copyStatus !== 'failed');
    const hasNonFailedAttachmentDraftsBlockedFromSend = imageAttachmentsEnabled
        && nonFailedAttachmentDrafts.length > 0
        && sendableAttachmentDrafts.length !== nonFailedAttachmentDrafts.length;
    const hasNonFailedDocumentAttachmentDraftsBlockedFromSend = documentAttachmentsEnabled
        && nonFailedDocumentAttachmentDrafts.length > 0
        && sendableDocumentAttachmentDrafts.length !== nonFailedDocumentAttachmentDrafts.length;
    const hasNonFailedMediaAttachmentDraftsBlockedFromSend = nonFailedMediaAttachmentDrafts.length > 0
        && sendableMediaAttachmentDrafts.length !== nonFailedMediaAttachmentDrafts.length;
    const hasReadyAttachmentDrafts = imageAttachmentsEnabled
        && sendableAttachmentDrafts.length > 0
        && sendableAttachmentDrafts.length === nonFailedAttachmentDrafts.length;
    const hasReadyDocumentAttachmentDrafts = documentAttachmentsEnabled
        && sendableDocumentAttachmentDrafts.length > 0
        && sendableDocumentAttachmentDrafts.length === nonFailedDocumentAttachmentDrafts.length;
    const hasReadyMediaAttachmentDrafts = sendableMediaAttachmentDrafts.length > 0
        && sendableMediaAttachmentDrafts.length === nonFailedMediaAttachmentDrafts.length;
    const canSend = !disabled
        && !sendDisabled
        && !isSending
        && !isSubmitting
        && !isImageAttachmentActionBusy
        && !isDocumentAttachmentActionBusy
        && !isAudioAttachmentActionBusy
        && !isVideoAttachmentActionBusy
        && (!hasVideo || (attachmentCount === 1 && hasReadyMediaAttachmentDrafts))
        && !hasNonFailedAttachmentDraftsBlockedFromSend
        && !hasNonFailedDocumentAttachmentDraftsBlockedFromSend
        && !hasNonFailedMediaAttachmentDraftsBlockedFromSend
        && (message.trim().length > 0 || hasReadyAttachmentDrafts || hasReadyDocumentAttachmentDrafts || hasReadyMediaAttachmentDrafts || allowEmptyMessageSend);
    const placeholder = (disabled || isSending) && disabledPlaceholder
        ? disabledPlaceholder
        : isSending
            ? t('chat.inputAnswering')
            : disabled ? t('chat.inputPlaceholderDisabled') : t('chat.inputPlaceholder');
    const attachmentLimitReached = imageAttachmentsEnabled && attachmentDrafts.length >= MAX_CHAT_IMAGE_ATTACHMENTS;
    const documentAttachmentLimitReached = documentAttachmentsEnabled
        && documentAttachmentDrafts.length >= MAX_CHAT_ATTACHMENTS_BY_KIND.document;
    const audioAttachmentLimitReached = audioMediaAttachmentDrafts.length >= MAX_CHAT_ATTACHMENTS_BY_KIND.audio;
    const canAttachImages = Boolean(onAttachImages)
        && !videoOnly
        && imageAttachmentsEnabled
        && !disabled
        && !isSending
        && !isSubmitting
        && !isImageAttachmentActionBusy
        && !attachmentLimitReached;
    const canAttachDocuments = Boolean(onAttachDocuments)
        && !videoOnly
        && documentAttachmentsEnabled
        && !disabled
        && !isSending
        && !isSubmitting
        && !isDocumentAttachmentActionBusy
        && !documentAttachmentLimitReached;
    const canAddAudio = audioAttachmentsSupported
        && !videoOnly
        && audioAttachmentsEnabled
        && !disabled
        && !isSending
        && !isSubmitting
        && !isAudioAttachmentActionBusy
        && !audioAttachmentLimitReached;
    const canAttachAudio = Boolean(onAttachAudio) && canAddAudio;
    const canRecordAudio = canAddAudio && !recordingDisabledReason;
    const canAttachVideo = Boolean(onAttachVideo) && videoAttachmentsEnabled && !attachmentCount
        && !disabled && !isSending && !isSubmitting && !isImageAttachmentActionBusy
        && !isAudioAttachmentActionBusy && !isDocumentAttachmentActionBusy && !isVideoAttachmentActionBusy;
    const setMessage = (value: string) => {
        if (isControlled) {
            onDraftChange?.(value);
            return;
        }

        setInternalMessage(value);
    };

    const handleMessageChange = (value: string) => {
        markInteractiveWorkStarted();
        setMessage(value);
    };

    const handleSend = async () => {
        if (!canSend || submitLockRef.current) {
            return;
        }

        submitLockRef.current = true;
        setIsSubmitting(true);
        Keyboard.dismiss();
        const nextMessage = message.trim();
        setMessage('');

        try {
            await onSendMessage(nextMessage);
        } catch (error) {
            if (!isChatInputDraftConsumedError(error)) {
                setMessage(nextMessage);
            }
            throw error;
        } finally {
            submitLockRef.current = false;
            setIsSubmitting(false);
        }
    };

    const handlePrimaryAction = async () => {
        markInteractiveWorkStarted();
        try {
            if (isSending) {
                await onStopGeneration?.();
                return;
            }

            await handleSend();
        } catch (error: any) {
            if (!isChatInputErrorReported(error)) {
                Alert.alert(
                    t('chat.sendErrorTitle'),
                    getReportedErrorMessage('ChatInputBar.handlePrimaryAction', error, t),
                );
            }
        }
    };

    const handleAttachImages = async () => {
        if (!canAttachImages) {
            return;
        }

        markInteractiveWorkStarted();
        try {
            await onAttachImages?.();
        } catch (error: any) {
            Alert.alert(
                t('chat.attachments.attachImage'),
                getReportedErrorMessage('ChatInputBar.handleAttachImages', error, t),
            );
        }
    };

    const handleAttachDocuments = async () => {
        if (!canAttachDocuments) {
            return;
        }

        markInteractiveWorkStarted();
        try {
            await onAttachDocuments?.();
        } catch (error: any) {
            Alert.alert(
                t('chat.attachments.attachDocument'),
                getReportedErrorMessage('ChatInputBar.handleAttachDocuments', error, t),
            );
        }
    };

    const handleAttachAudio = async () => {
        if (!canAttachAudio) {
            return;
        }

        markInteractiveWorkStarted();
        try {
            await onAttachAudio?.();
        } catch (error: any) {
            Alert.alert(
                t('chat.attachments.attachAudio'),
                getReportedErrorMessage('ChatInputBar.handleAttachAudio', error, t),
            );
        }
    };

    const handleAttachVideo = async () => {
        if (!canAttachVideo) return;
        markInteractiveWorkStarted();
        try {
            await onAttachVideo?.();
        } catch {
            Alert.alert(t('chat.attachments.attachVideo'), t('chat.attachments.videoImportFailed'));
        }
    };

    const closeAttachmentMenu = () => {
        markInteractiveWorkStarted();
        setIsAttachmentMenuVisible(false);
    };

    const selectAttachmentMenuAction = (handler: () => Promise<void>) => {
        setIsAttachmentMenuVisible(false);
        void handler();
    };

    const primaryActionEnabled = isSending || canSend;
    // Files can take time to check before the assistant row exists. Always
    // yield this space to Stop as soon as the request can be interrupted.
    const resolvedTrailingActions = trailingActions ?? (isSubmitting && !isSending ? (
        <Box
            testID="chat-submit-progress"
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={t('chat.preparingReply')}
            accessibilityState={{ busy: true }}
        >
            <ThinkingPulse reduceMotion={shouldReduceAndroidQaStreamingMotion()} />
        </Box>
    ) : (
        <ScreenIconButton
            testID={isSending ? 'chat-primary-action-stop' : 'chat-primary-action-send'}
            onPress={handlePrimaryAction}
            disabled={!isSending && !canSend}
            accessibilityLabel={isSending ? t('chat.stopAccessibilityLabel') : t('chat.sendAccessibilityLabel')}
            iconName={isSending ? 'stop' : 'arrow-upward'}
            iconSize={CHAT_COMPOSER_ACTION_ICON_SIZE}
            size={CHAT_COMPOSER_ACTION_SIZE}
            material={primaryActionEnabled ? CHAT_PRIMARY_ACTION_MATERIAL : CHAT_DISABLED_ACTION_MATERIAL}
            tone={primaryActionEnabled ? 'primary' : 'neutral'}
            iconColorRole={primaryActionEnabled ? 'onAccent' : 'tertiary'}
        />
    ));
    const imageAttachmentDisabledReasonText = !imageAttachmentsEnabled && imageAttachmentsDisabledReason
        ? t(imageAttachmentsDisabledReason)
        : null;
    const imageAttachmentHelperText = (() => {
        if (hasTooLargeAttachmentFailures && hasCopyOrStorageAttachmentFailures) {
            return t('chat.attachments.mixedFailures');
        }

        if (hasTooLargeAttachmentFailures) {
            return t('chat.attachments.tooLarge');
        }

        if (hasAttachmentCopyFailures) {
            return t('chat.attachments.copyFailed');
        }

        if (attachmentLimitReached) {
            return t('chat.attachments.limitReached', { count: MAX_CHAT_IMAGE_ATTACHMENTS });
        }

        const explainInMenu = imageAttachmentsDisabledReason === 'chat.visionReadiness.noModel'
            || imageAttachmentsDisabledReason === 'chat.visionReadiness.editingMessage'
            || imageAttachmentsDisabledReason === 'chat.visionReadiness.unsupported';
        if (
            imageAttachmentDisabledReasonText
            && (!explainInMenu || isAttachmentMenuVisible || attachmentDrafts.length > 0)
            && imageAttachmentsDisabledReason !== 'chat.visionReadiness.ready'
            && imageAttachmentsDisabledReason !== 'chat.visionReadiness.textOnly'
            && (attachmentDrafts.length > 0 || imageAttachmentsDisabledReason !== 'chat.visionReadiness.initializing')
        ) {
            return imageAttachmentDisabledReasonText;
        }

        return null;
    })();
    const documentAttachmentHelperText = (() => {
        if (hasTooLargeDocumentAttachmentFailures) {
            return t('chat.attachments.documentTooLarge');
        }

        if (hasUnsupportedDocumentAttachmentFailures) {
            return t('chat.attachments.documentUnsupported');
        }

        if (hasDocumentAttachmentCopyFailures || hasCopyOrParseDocumentAttachmentFailures) {
            return t('chat.attachments.documentCopyFailed');
        }

        if (documentAttachmentLimitReached) {
            return t('chat.attachments.documentLimitReached', { count: MAX_CHAT_ATTACHMENTS_BY_KIND.document });
        }

        if (!documentAttachmentsEnabled && documentAttachmentsDisabledReason
            && (documentAttachmentsDisabledReason !== 'chat.attachments.documentEditingDisabled'
                || isAttachmentMenuVisible || documentAttachmentDrafts.length > 0)) {
            return t(documentAttachmentsDisabledReason);
        }

        return null;
    })();
    const audioAttachmentIssueText = (() => {
        if (hasTooLargeAudioAttachmentFailures) {
            return t('chat.attachments.audioTooLarge');
        }

        if (hasUnsupportedAudioAttachmentFailures) {
            return t('chat.attachments.audioUnsupported');
        }

        if (hasAudioAttachmentCopyFailures) {
            return t('chat.attachments.audioCopyFailed');
        }

        return null;
    })();
    const audioAttachmentHelperText = (() => {
        if (audioAttachmentIssueText) {
            return audioAttachmentIssueText;
        }

        if (audioAttachmentLimitReached) {
            return t('chat.attachments.audioLimitReached', { count: MAX_CHAT_ATTACHMENTS_BY_KIND.audio });
        }

        if (audioAttachmentsSupported && !audioAttachmentsEnabled && audioAttachmentsDisabledReason) {
            return t(audioAttachmentsDisabledReason);
        }

        return null;
    })();
    // Readiness for an optional modality belongs to that menu action. The
    // composer-level status is reserved for an attachment the user already
    // selected or an actionable preparation/validation failure.
    const mediaAttachmentHelperText = hasVideo && !videoAttachmentsEnabled
        ? t('chat.attachments.videoRegenerateUnsupported') : audioAttachmentIssueText;
    const otherAttachmentHint = videoOnly ? t('chat.attachments.videoSeparate') : null;
    const videoHint = attachmentCount ? t('chat.attachments.videoSeparate') : t('chat.attachments.videoLimits');
    const attachmentHelperText = joinUniqueHelperTexts([imageAttachmentHelperText, documentAttachmentHelperText, mediaAttachmentHelperText]);
    const attachImageDisabledContext = [
        otherAttachmentHint,
        isImageAttachmentActionBusy ? t('chat.attachments.preparingImage') : null,
        imageAttachmentHelperText ?? imageAttachmentDisabledReasonText,
        disabled ? placeholder : null,
    ]
        .filter((entry): entry is string => Boolean(entry))
        .join(' ');
    const attachDocumentDisabledContext = [
        otherAttachmentHint,
        isDocumentAttachmentActionBusy ? t('chat.attachments.preparingDocument') : null,
        documentAttachmentHelperText,
        disabled ? placeholder : null,
    ]
        .filter((entry): entry is string => Boolean(entry))
        .join(' ');
    const attachAudioDisabledContext = [
        otherAttachmentHint,
        isAudioAttachmentActionBusy ? t('chat.attachments.preparingAudio') : null,
        audioAttachmentHelperText,
        disabled ? placeholder : null,
    ]
        .filter((entry): entry is string => Boolean(entry))
        .join(' ');
    const recordingHint = (() => {
        if (canRecordAudio) return undefined;
        if (recordingDisabledReason) return t(recordingDisabledReason);
        if (attachAudioDisabledContext) return attachAudioDisabledContext;
        if (audioAttachmentsDisabledReason) return t(audioAttachmentsDisabledReason);
        return audioAttachmentsSupported ? undefined : t('chat.attachments.audioModelUnsupported');
    })();
    const attachImageAccessibilityState = isImageAttachmentActionBusy
        ? { disabled: !canAttachImages, busy: true }
        : { disabled: !canAttachImages };
    const attachDocumentAccessibilityState = isDocumentAttachmentActionBusy
        ? { disabled: !canAttachDocuments, busy: true }
        : { disabled: !canAttachDocuments };
    const attachAudioAccessibilityState = isAudioAttachmentActionBusy
        ? { disabled: !canAttachAudio, busy: true }
        : { disabled: !canAttachAudio };
    const isSupportedAudioAttachmentActionBusy = audioAttachmentsSupported && isAudioAttachmentActionBusy;
    const mediaBusyLabel = isVideoAttachmentActionBusy
        ? t('chat.attachments.preparingVideo') : t('chat.attachments.preparingAudio');
    // Android keeps the previous content description if the busy state is dropped instead of cleared.
    const isAnyAttachmentActionBusy = isImageAttachmentActionBusy
        || isDocumentAttachmentActionBusy
        || isVideoAttachmentActionBusy
        || isSupportedAudioAttachmentActionBusy;
    const attachmentStatusAnnouncement = isImageAttachmentActionBusy
        ? t('chat.attachments.preparingImage')
        : isDocumentAttachmentActionBusy
            ? t('chat.attachments.preparingDocument')
            : isSupportedAudioAttachmentActionBusy || isVideoAttachmentActionBusy
                ? mediaBusyLabel
                : attachmentHelperText;

    useEffect(() => {
        if (Platform.OS !== 'ios') {
            return;
        }

        const announcement = attachmentStatusAnnouncement?.trim() || null;
        if (!announcement) {
            lastIosAttachmentAnnouncementRef.current = null;
            return;
        }

        if (lastIosAttachmentAnnouncementRef.current === announcement) {
            return;
        }

        lastIosAttachmentAnnouncementRef.current = announcement;
        AccessibilityInfo.announceForAccessibility(announcement);
    }, [attachmentStatusAnnouncement]);

    const attachmentMenuItems = ([
        onAttachImages ? {
            key: 'image',
            title: t('chat.attachments.attachImage'),
            description: !canAttachImages && attachImageDisabledContext ? attachImageDisabledContext : undefined,
            iconName: 'image',
            disabled: !canAttachImages,
            onPress: () => selectAttachmentMenuAction(handleAttachImages),
            accessibilityLabel: t('chat.attachments.attachImageAccessibilityLabel'),
            accessibilityHint: !canAttachImages && attachImageDisabledContext ? attachImageDisabledContext : undefined,
            accessibilityState: attachImageAccessibilityState,
            testID: 'chat-attach-image-button',
        } : null,
        onAttachVideo && videoAttachmentsEnabled ? {
            key: 'video',
            title: t('chat.attachments.attachVideo'),
            description: videoHint,
            iconName: 'movie',
            disabled: !canAttachVideo,
            onPress: () => selectAttachmentMenuAction(handleAttachVideo),
            accessibilityLabel: t('chat.attachments.attachVideo'),
            accessibilityHint: videoHint,
            accessibilityState: { disabled: !canAttachVideo, busy: isVideoAttachmentActionBusy },
            testID: 'chat-attach-video-button',
        } : null,
        onAttachDocuments ? {
            key: 'document',
            title: t('chat.attachments.attachDocument'),
            description: !canAttachDocuments && attachDocumentDisabledContext ? attachDocumentDisabledContext : undefined,
            iconName: 'description',
            disabled: !canAttachDocuments,
            onPress: () => selectAttachmentMenuAction(handleAttachDocuments),
            accessibilityLabel: t('chat.attachments.attachDocumentAccessibilityLabel'),
            accessibilityHint: !canAttachDocuments && attachDocumentDisabledContext ? attachDocumentDisabledContext : undefined,
            accessibilityState: attachDocumentAccessibilityState,
            testID: 'chat-attach-document-button',
        } : null,
        onAttachAudio && audioAttachmentsSupported ? {
            key: 'audio',
            title: t('chat.attachments.attachAudio'),
            description: !canAttachAudio && attachAudioDisabledContext ? attachAudioDisabledContext : undefined,
            iconName: 'graphic-eq',
            disabled: !canAttachAudio,
            onPress: () => selectAttachmentMenuAction(handleAttachAudio),
            accessibilityLabel: t('chat.attachments.attachAudioAccessibilityLabel'),
            accessibilityHint: !canAttachAudio && attachAudioDisabledContext ? attachAudioDisabledContext : undefined,
            accessibilityState: attachAudioAccessibilityState,
            testID: 'chat-attach-audio-button',
        } : null,
        onRecordAudio ? {
            key: 'record-audio',
            title: t('audioRecording.record'),
            description: recordingHint,
            iconName: 'mic',
            disabled: !canRecordAudio,
            onPress: () => selectAttachmentMenuAction(async () => { await onRecordAudio(); }),
            accessibilityLabel: t('audioRecording.record'),
            accessibilityHint: recordingHint,
            accessibilityState: { ...attachAudioAccessibilityState, disabled: !canRecordAudio },
            testID: 'chat-record-audio-button',
        } : null,
    ] as (ListPickerSheetItem | null)[]).filter((item): item is ListPickerSheetItem => item !== null);
    const hasAttachmentMenuItems = attachmentMenuItems.length > 0;
    const attachmentAction = hasAttachmentMenuItems ? (
        <ScreenIconButton
            onPress={() => {
                markInteractiveWorkStarted();
                setIsAttachmentMenuVisible(true);
            }}
            accessibilityLabel={t('chat.attachments.attachMenuAccessibilityLabel')}
            accessibilityHint={attachmentStatusAnnouncement ?? undefined}
            accessibilityState={{ busy: isAnyAttachmentActionBusy }}
            iconName="attach-file"
            iconSize={CHAT_COMPOSER_ACTION_ICON_SIZE}
            size={CHAT_COMPOSER_ACTION_SIZE}
            testID="chat-attach-menu-button"
        />
    ) : null;
    const attachmentMenuSheet = hasAttachmentMenuItems && isAttachmentMenuVisible ? (
        <ListPickerSheet
            visible={isAttachmentMenuVisible}
            onClose={closeAttachmentMenu}
            title={t('chat.attachments.attachMenuTitle')}
            androidContentBlurTargetRef={androidContentBlurTargetRef}
            items={attachmentMenuItems}
            testID="chat-attachment-menu-sheet"
            sheetClassName="max-h-[76%]"
        />
    ) : null;
    const inputRow = (
        <Box
            testID="chat-input-bar-row"
            className="min-h-[48px] flex-row items-center gap-1"
        >
            {attachmentAction || leadingActions ? (
                <Box testID="chat-input-bar-leading-actions" className="min-h-[48px] min-w-[48px] flex-row self-end items-center justify-center gap-2">
                    {attachmentAction}
                    {leadingActions}
                </Box>
            ) : null}

            <ScreenInlineInput
                testID="chat-message-input"
                variant="composer"
                embedded={isCapsuleComposer}
                className={disabled
                    ? 'flex-1 opacity-60'
                    : isCapsuleComposer
                        ? 'flex-1 border-0 bg-transparent'
                        : 'flex-1'}
                style={isCapsuleComposer ? styles.transparentInlineInput : undefined}
                accessibilityLabel={t('chat.inputAccessibilityLabel')}
                placeholder={placeholder}
                multiline
                keyboardType="default"
                returnKeyType="send"
                enterKeyHint="send"
                submitBehavior="blurAndSubmit"
                textAlignVertical="center"
                value={message}
                onChangeText={handleMessageChange}
                onFocus={() => {
                    markInteractiveWorkStarted();
                    onInputFocusChange?.(true);
                }}
                onBlur={() => onInputFocusChange?.(false)}
                onSubmitEditing={() => {
                    void handlePrimaryAction();
                }}
                editable={!disabled && !isSending && !isSubmitting}
            />

            <Box testID="chat-input-bar-trailing-actions" className="min-h-[48px] min-w-[48px] flex-row self-end items-center justify-center gap-2">
                {resolvedTrailingActions}
            </Box>
        </Box>
    );

    const builtInAttachmentsTray = attachmentDrafts.length > 0
        || documentAttachmentDrafts.length > 0
        || mediaAttachmentDrafts.length > 0
        || attachmentHelperText
        || isImageAttachmentActionBusy
        || isDocumentAttachmentActionBusy
        || isSupportedAudioAttachmentActionBusy || isVideoAttachmentActionBusy ? (
        <Box testID="chat-image-attachments-tray" className="gap-2">
            {isImageAttachmentActionBusy ? (
                <Box
                    testID="chat-image-attachment-busy-indicator"
                    accessibilityRole="progressbar"
                    accessibilityLabel={t('chat.attachments.preparingImage')}
                    accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
                    accessibilityState={{ busy: true }}
                    className="flex-row items-center gap-2 self-start rounded-full border border-primary-500/20 bg-primary-500/10 px-3 py-1.5"
                >
                    <ScreenIconTile
                        testID="chat-image-attachment-busy-spinner"
                        iconName="hourglass-empty"
                        iconSize="xs"
                        size="sm"
                        tone="accent"
                        className="h-6 w-6 border-0 bg-transparent"
                    />
                    <Text colorRole="accent" className="text-xs font-semibold  ">
                        {t('chat.attachments.preparingImage')}
                    </Text>
                </Box>
            ) : null}

            {isDocumentAttachmentActionBusy ? (
                <Box
                    testID="chat-document-attachment-busy-indicator"
                    accessibilityRole="progressbar"
                    accessibilityLabel={t('chat.attachments.preparingDocument')}
                    accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
                    accessibilityState={{ busy: true }}
                    className="flex-row items-center gap-2 self-start rounded-full border border-primary-500/20 bg-primary-500/10 px-3 py-1.5"
                >
                    <ScreenIconTile
                        testID="chat-document-attachment-busy-spinner"
                        iconName="hourglass-empty"
                        iconSize="xs"
                        size="sm"
                        tone="accent"
                        className="h-6 w-6 border-0 bg-transparent"
                    />
                    <Text colorRole="accent" className="text-xs font-semibold  ">
                        {t('chat.attachments.preparingDocument')}
                    </Text>
                </Box>
            ) : null}

            {isSupportedAudioAttachmentActionBusy || isVideoAttachmentActionBusy ? (
                <Box
                    testID={isVideoAttachmentActionBusy ? 'chat-video-attachment-busy-indicator' : 'chat-audio-attachment-busy-indicator'}
                    accessibilityRole="progressbar"
                    accessibilityLabel={mediaBusyLabel}
                    accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
                    accessibilityState={{ busy: true }}
                    className="flex-row items-center gap-2 self-start rounded-full border border-primary-500/20 bg-primary-500/10 px-3 py-1.5"
                >
                    <ScreenIconTile
                        iconName="hourglass-empty"
                        iconSize="xs"
                        size="sm"
                        tone="accent"
                        className="h-6 w-6 border-0 bg-transparent"
                    />
                    <Text colorRole="accent" className="text-xs font-semibold  ">
                        {mediaBusyLabel}
                    </Text>
                </Box>
            ) : null}

            {attachmentDrafts.length > 0 || documentAttachmentDrafts.length > 0 || mediaAttachmentDrafts.length > 0 ? (
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.attachmentsScrollContent}
                >
                    {attachmentDrafts.map((draft, index) => {
                        const draftKey = draft.id ?? draft.localUri ?? draft.previewUri ?? draft.pickerUri;
                        const isFailed = draft.copyStatus === 'failed';
                        const attachmentLabelOptions = { index: index + 1, count: attachmentDrafts.length };
                        const failedAttachmentReason = draft.errorReason === 'too_large'
                            ? t('chat.attachments.tooLarge')
                            : t('chat.attachments.copyFailed');
                        const failedAttachmentLabel = t('chat.attachments.failedPreviewIndexedAccessibilityLabel', {
                            ...attachmentLabelOptions,
                            reason: failedAttachmentReason,
                        });

                        return (
                            <Box key={`${draftKey}-${index}`} className="mr-2">
                                <ScreenSurface
                                    material={{ role: 'content', variant: isFailed ? 'messageError' : 'messageAttachment' }}
                                    shape="md"
                                    className="relative h-16 w-16 overflow-hidden rounded-2xl p-1"
                                >
                                    {isFailed ? (
                                        <Box
                                            testID={`chat-image-attachment-failed-preview-${index}`}
                                            accessibilityRole="image"
                                            accessibilityLabel={failedAttachmentLabel}
                                            accessibilityState={{ disabled: true }}
                                            className="h-full w-full items-center justify-center rounded-xl"
                                        >
                                            <ScreenIconTile
                                                iconName="warning"
                                                tone="error"
                                                iconSize="sm"
                                                size="sm"
                                                className="h-8 w-8"
                                            />
                                        </Box>
                                    ) : (
                                        <AttachmentDraftPreview
                                            draft={draft}
                                            index={index}
                                            accessibilityLabel={t('chat.attachments.previewIndexedAccessibilityLabel', attachmentLabelOptions)}
                                            unavailableAccessibilityLabel={t('chat.attachments.previewUnavailableIndexedAccessibilityLabel', attachmentLabelOptions)}
                                        />
                                    )}
                                </ScreenSurface>

                                {onRemoveAttachmentDraft ? (
                                    <Box className="absolute -right-1 -top-1">
                                        <ScreenIconButton
                                            onPress={() => {
                                                markInteractiveWorkStarted();
                                                onRemoveAttachmentDraft(draft, index);
                                            }}
                                            accessibilityLabel={t('chat.attachments.removeImageIndexedAccessibilityLabel', attachmentLabelOptions)}
                                            iconName="close"
                                            iconSize="xs"
                                            size="micro"
                                            testID={`chat-image-attachment-remove-${index}`}
                                        />
                                    </Box>
                                ) : null}
                            </Box>
                        );
                    })}
                    {documentAttachmentDrafts.map((draft, index) => {
                        const title = draft.displayName?.trim() || draft.fileName?.trim() || t('chat.attachments.documentLabel');
                        const draftKey = draft.id ?? title;
                        const isFailed = draft.copyStatus === 'failed';
                        const attachmentLabelOptions = { index: index + 1, count: documentAttachmentDrafts.length };
                        const failedAttachmentReason = draft.errorReason === 'too_large'
                            ? t('chat.attachments.documentTooLarge')
                            : draft.errorReason === 'unsupported_type'
                                ? t('chat.attachments.documentUnsupported')
                                : t('chat.attachments.documentCopyFailed');
                        const subtitle = isFailed
                            ? failedAttachmentReason
                            : formatAttachmentSize(draft.sizeBytes, i18n?.language) ?? t('chat.attachments.documentReady');
                        const accessibilityLabel = isFailed
                            ? t('chat.attachments.failedDocumentPreviewIndexedAccessibilityLabel', {
                                ...attachmentLabelOptions,
                                reason: failedAttachmentReason,
                            })
                            : t('chat.attachments.documentPreviewIndexedAccessibilityLabel', {
                                ...attachmentLabelOptions,
                                name: title,
                            });

                        return (
                            <Box key={`${draftKey}-${index}`} className="mr-2">
                                <ScreenSurface
                                    material={{ role: 'content', variant: isFailed ? 'messageError' : 'messageAttachment' }}
                                    shape="md"
                                    className={fileChipClassName}
                                    accessibilityRole="summary"
                                    accessibilityLabel={accessibilityLabel}
                                    testID={`chat-document-attachment-chip-${index}`}
                                >
                                    <Box className="min-w-0 flex-row items-center gap-2">
                                        <ScreenIconTile
                                            iconName={isFailed ? 'warning' : 'description'}
                                            tone={isFailed ? 'error' : 'neutral'}
                                            iconSize="sm"
                                            size="sm"
                                            className="h-8 w-8"
                                        />
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" numberOfLines={1} ellipsizeMode="middle" className="text-xs font-semibold">
                                                {title}
                                            </Text>
                                            <Text colorRole="secondary" numberOfLines={2} className="mt-0.5 text-xs leading-4">
                                                {subtitle}
                                            </Text>
                                        </Box>
                                    </Box>
                                </ScreenSurface>

                                {onRemoveDocumentAttachmentDraft ? (
                                    <Box className="absolute -right-1 -top-1">
                                        <ScreenIconButton
                                            onPress={() => {
                                                markInteractiveWorkStarted();
                                                onRemoveDocumentAttachmentDraft(draft, index);
                                            }}
                                            accessibilityLabel={t('chat.attachments.removeDocumentIndexedAccessibilityLabel', attachmentLabelOptions)}
                                            iconName="close"
                                            iconSize="xs"
                                            size="micro"
                                            testID={`chat-document-attachment-remove-${index}`}
                                        />
                                    </Box>
                                ) : null}
                            </Box>
                        );
                    })}
                    {mediaAttachmentDrafts.map((draft, index) => {
                        const isVideo = draft.kind === 'video';
                        const kind = t(isVideo ? 'chat.attachments.videoLabel' : 'chat.attachments.audioLabel');
                        const title = draft.displayName?.trim() || draft.fileName?.trim() || kind;
                        const draftKey = draft.id ?? title;
                        const isFailed = draft.copyStatus === 'failed';
                        const attachmentLabelOptions = { index: index + 1, count: mediaAttachmentDrafts.length };
                        const failedAttachmentReason = isVideo ? t('chat.attachments.videoImportFailed')
                            : draft.errorReason === 'too_large' ? t('chat.attachments.audioTooLarge')
                            : draft.errorReason === 'unsupported_type'
                                ? t('chat.attachments.audioUnsupported')
                                : t('chat.attachments.audioCopyFailed');
                        const subtitle = isFailed
                            ? failedAttachmentReason
                            : isVideo ? t('chat.attachments.videoSilent')
                                : formatAttachmentSize(draft.sizeBytes, i18n?.language) ?? t('chat.attachments.audioReady');
                        const accessibilityLabel = isFailed
                            ? t('chat.attachments.failedMediaPreviewIndexedAccessibilityLabel', {
                                ...attachmentLabelOptions,
                                kind,
                                reason: failedAttachmentReason,
                            })
                            : t('chat.attachments.mediaPreviewIndexedAccessibilityLabel', {
                                ...attachmentLabelOptions,
                                kind: isVideo ? subtitle : kind,
                                name: title,
                            });

                        return (
                            <Box key={`${draftKey}-${index}`} className="mr-2">
                                <ScreenSurface
                                    material={{ role: 'content', variant: isFailed ? 'messageError' : 'messageAttachment' }}
                                    shape="md"
                                    className={fileChipClassName}
                                    accessibilityRole="summary"
                                    accessibilityLabel={accessibilityLabel}
                                    testID={`chat-media-attachment-chip-${index}`}
                                >
                                    <Box className="min-w-0 flex-row items-center gap-2">
                                        <ScreenIconTile
                                            iconName={isFailed ? 'warning' : isVideo ? 'movie' : 'graphic-eq'}
                                            tone={isFailed ? 'error' : 'neutral'}
                                            iconSize="sm"
                                            size="sm"
                                            className="h-8 w-8"
                                        />
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" numberOfLines={1} ellipsizeMode="middle" className="text-xs font-semibold">
                                                {title}
                                            </Text>
                                            <Text colorRole="secondary" numberOfLines={2} className="mt-0.5 text-xs leading-4">
                                                {subtitle}
                                            </Text>
                                        </Box>
                                    </Box>
                                </ScreenSurface>

                                {onRemoveMediaAttachmentDraft ? (
                                    <Box className="absolute -right-1 -top-1">
                                        <ScreenIconButton
                                            onPress={() => {
                                                markInteractiveWorkStarted();
                                                onRemoveMediaAttachmentDraft(draft, index);
                                            }}
                                            accessibilityLabel={t('chat.attachments.removeMediaIndexedAccessibilityLabel', {
                                                ...attachmentLabelOptions,
                                                kind,
                                            })}
                                            iconName="close"
                                            iconSize="xs"
                                            size="micro"
                                            testID={`chat-media-attachment-remove-${index}`}
                                        />
                                    </Box>
                                ) : null}
                            </Box>
                        );
                    })}
                </ScrollView>
            ) : null}

            {attachmentHelperText ? (
                <Text colorRole="secondary"
                    testID="chat-image-attachment-readiness-text"
                    accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
                    role="status"
                    className="text-xs leading-4  "
                >
                    {attachmentHelperText}
                </Text>
            ) : null}
        </Box>
    ) : null;

    const modeBanner = modeLabel ? (
        <Surface
            testID="chat-regeneration-mode"
            material={CHAT_MODE_MATERIAL}
            shape="md"
            className="mb-1.5 px-3 py-2"
        >
            <Box className="flex-row items-start justify-between gap-3">
                <Box className="min-w-0 flex-1 flex-row items-start gap-3">
                    <ScreenIconTile
                        iconName="edit"
                        tone="accent"
                        size="sm"
                        iconSize="xs"
                        className="mt-0.5 h-6 w-6"
                    />
                    <Box className="min-w-0 flex-1">
                        <Text colorRole="accent" numberOfLines={1} className="text-sm font-semibold  ">
                            {modeLabel}
                        </Text>
                        {modeDescription ? (
                            <Text colorRole="accent" className="mt-0.5 text-xs leading-4">
                                {modeDescription}
                            </Text>
                        ) : null}
                        {attachmentsTray}
                    </Box>
                </Box>

                {onCancelMode ? (
                    <ScreenIconButton
                        onPress={() => {
                            markInteractiveWorkStarted();
                            onCancelMode();
                        }}
                        accessibilityLabel={t('common.cancel')}
                        iconName="close"
                        iconSize="xs"
                        size="micro"
                        className="border-0"
                    />
                ) : null}
            </Box>
        </Surface>
    ) : null;
    // During editing the retained attachment notice belongs with the edit
    // instructions. New drafts, including any errors, still have their own tray.
    const standaloneTray = modeLabel ? null : attachmentsTray;
    const attachmentsContent = standaloneTray || builtInAttachmentsTray ? (
        <Box testID="chat-input-bar-attachments-tray" className="mb-2">
            {builtInAttachmentsTray}
            {standaloneTray}
        </Box>
    ) : null;

    const formatLabel = responseFormat && responseFormat !== 'text'
        ? t(`advancedGeneration.choices.${responseFormat}`) : null;
    const formatControl = formatLabel && onUsePlainText ? (
        <ScreenActionPill
            testID="chat-response-format"
            className="mb-1.5 max-w-full self-start"
            hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
            accessibilityLabel={t('structuredOutput.clearFormat', { format: formatLabel })}
            disabled={disabled || isSending || isSubmitting}
            onPress={() => {
                if (disabled || isSending || submitLockRef.current) return;
                markInteractiveWorkStarted();
                onUsePlainText();
            }}
        >
            <Text colorRole="accent" className="min-w-0 shrink text-sm font-semibold">
                {t('structuredOutput.activeFormat', { format: formatLabel })}
            </Text>
            <MaterialSymbols name="close" size="sm" colorRole="accent" />
        </ScreenActionPill>
    ) : null;

    if (!isCapsuleComposer) {
        return (
            <Box
                testID="chat-input-bar-container"
                className={`${screenChromeTokens.contentHorizontalPaddingClassName} ${screenChromeTokens.bottomBarVerticalPaddingClassName}`}
            >
                {modeBanner}
                {attachmentsContent}
                {formatControl}
                {inputRow}
                {attachmentMenuSheet}
            </Box>
        );
    }

    return (
        <Box
            testID="chat-input-bar-container"
            className={`${screenChromeTokens.contentHorizontalPaddingClassName} ${screenChromeTokens.bottomBarVerticalPaddingClassName}`}
        >
            {modeBanner}
            {attachmentsContent}
            {formatControl}
            <EffectSurface
                testID="chat-input-bar-capsule"
                androidBlurTargetRef={androidContentBlurTargetRef}
                material={CHAT_COMPOSER_MATERIAL}
                shape="xl"
                className="min-h-[48px] justify-center px-0.5"
            >
                {inputRow}
            </EffectSurface>
            {attachmentMenuSheet}
        </Box>
    );
};

const styles = StyleSheet.create({
    attachmentPreviewImage: {
        width: 56,
        height: 56,
        borderRadius: 12,
    },
    attachmentsScrollContent: {
        paddingTop: 4,
        paddingRight: 4,
    },
    transparentInlineInput: {
        backgroundColor: 'transparent',
        borderWidth: 0,
    },
});
