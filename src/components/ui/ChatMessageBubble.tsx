import { AppError, getErrorMessage, resolveSavedAssistantErrorCode } from '../../services/AppError';
import React, { useEffect, useRef, useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatDisplayDecimal, getDisplayGenerationSpeed, getDraftAcceptancePercent } from '../../utils/displayNumbers';
import * as Clipboard from 'expo-clipboard';
import { Box } from '@/components/ui/box';
import { Image } from '@/components/ui/image';
import { Pressable } from '@/components/ui/pressable';
import { Text } from '@/components/ui/text';
import type { ChatAttachment } from '@/types/attachments';
import type { ChatMessage, ChatMessageState } from '@/types/chat';
import type { InferenceCompletionTelemetry } from '@/types/models';
import type { ChatImageAttachment } from '@/types/multimodal';
import { MaterialSymbols } from './MaterialSymbols';
import { ScreenBadge, ScreenIconButton, ScreenIconTile } from './ScreenShell';
import { Surface } from '../../design-system/materials/Surface';
import { useTheme } from '../../providers/ThemeProvider';
import { StreamingCursor } from './StreamingCursor';
import { ReplyActivity } from './ReplyActivity';
import { StoppedReplyNotice } from './StoppedReplyNotice';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ThinkingPulse } from './ThinkingPulse';
import { getAssistantPresentation } from '../../utils/chatPresentation';
import { shouldReduceAndroidQaStreamingMotion } from '../../services/AndroidQaGenerationEvidence';

const ASSISTANT_MESSAGE_MATERIAL = { role: 'content', variant: 'message', tone: 'neutral' } as const;
const USER_PRIMARY_MESSAGE_MATERIAL = { role: 'content', variant: 'message', tone: 'primary' } as const;
const USER_MESSAGE_MATERIAL_BY_TONE = { primary: USER_PRIMARY_MESSAGE_MATERIAL } as const;
const THOUGHT_CONTENT_MATERIAL = { role: 'content', variant: 'messageThought' } as const;
const ERROR_CONTENT_MATERIAL = { role: 'content', variant: 'messageError' } as const;

export interface ChatMessageBubbleProps {
  id: string;
  createdAt?: number;
  isUser: boolean;
  content: string;
  attachments?: (ChatImageAttachment | ChatAttachment)[];
  thoughtContent?: string;
  errorMessage?: string;
  isStreaming?: boolean;
  messageState?: ChatMessageState;
  isCurrentStop?: boolean;
  tokensPerSec?: number;
  inferenceMetrics?: InferenceCompletionTelemetry;
  structuredOutput?: ChatMessage['structuredOutput'];
  toolRun?: ChatMessage['toolRun'];
  errorCode?: string;
  canDelete?: boolean;
  canRegenerate?: boolean;
  canSpeak?: boolean;
  onSpeak?: (messageId: string) => void;
  onDelete?: (messageId: string) => void;
  onRegenerate?: (messageId: string) => void;
  onLayout?: (event: LayoutChangeEvent) => void;
}

function areChatImageAttachmentPropsEqual(
  prev: (ChatImageAttachment | ChatAttachment)[] | undefined,
  next: (ChatImageAttachment | ChatAttachment)[] | undefined,
) {
  if (prev === next) {
    return true;
  }

  if (!prev || !next || prev.length !== next.length) {
    return false;
  }

  return prev.every((attachment, index) => {
    const nextAttachment = next[index];
    return (
      attachment.id === nextAttachment.id
      && ('kind' in attachment ? attachment.kind : 'image') === ('kind' in nextAttachment ? nextAttachment.kind : 'image')
      && attachment.localUri === nextAttachment.localUri
      && getAttachmentPreferredPreviewUri(attachment) === getAttachmentPreferredPreviewUri(nextAttachment)
      && attachment.fileName === nextAttachment.fileName
      && ('kind' in attachment ? attachment.displayName : undefined) === ('kind' in nextAttachment ? nextAttachment.displayName : undefined)
    );
  });
}

function isImageMessageAttachment(
  attachment: ChatImageAttachment | ChatAttachment,
): boolean {
  return !('kind' in attachment) || attachment.kind === 'image';
}

function getAttachmentPreferredPreviewUri(attachment: ChatImageAttachment | ChatAttachment): string {
  if ('kind' in attachment) {
    return attachment.kind === 'image'
      ? attachment.image?.thumbnailUri ?? attachment.localUri
      : attachment.localUri;
  }

  return attachment.thumbnailUri ?? attachment.localUri;
}

function getAttachmentPreviewUriCandidates(attachment: ChatImageAttachment | ChatAttachment): string[] {
  const previewUri = 'kind' in attachment && attachment.kind !== 'image'
    ? undefined
    : 'kind' in attachment
      ? attachment.image?.thumbnailUri
      : attachment.thumbnailUri;

  return Array.from(new Set([
    previewUri,
    attachment.localUri,
  ].filter((uri): uri is string => typeof uri === 'string' && uri.length > 0)));
}

function getAttachmentIconName(attachment: ChatAttachment): React.ComponentProps<typeof MaterialSymbols>['name'] {
  switch (attachment.kind) {
    case 'audio':
      return 'graphic-eq';
    case 'document':
      return 'description';
    case 'video':
      return 'movie';
    case 'image':
    default:
      return 'image';
  }
}

function getAttachmentLabelKey(attachment: ChatAttachment): string {
  switch (attachment.kind) {
    case 'audio': return 'chat.attachments.audioLabel';
    case 'document': return 'chat.attachments.documentLabel';
    case 'video': return 'chat.attachments.videoSilent';
    default: return 'chat.attachments.imageLabel';
  }
}

function areAttachmentPreviewUriMapsEqual(
  prev: Record<string, string | null>,
  next: Record<string, string | null>,
) {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);

  return prevKeys.length === nextKeys.length
    && nextKeys.every((key) => prev[key] === next[key]);
}

function areChatMessageBubblePropsEqual(prev: ChatMessageBubbleProps, next: ChatMessageBubbleProps) {
  return (
    prev.id === next.id
    && prev.createdAt === next.createdAt
    && prev.isUser === next.isUser
    && prev.content === next.content
    && areChatImageAttachmentPropsEqual(prev.attachments, next.attachments)
    && prev.thoughtContent === next.thoughtContent
    && prev.errorMessage === next.errorMessage
    && prev.isStreaming === next.isStreaming
    && prev.messageState === next.messageState
    && prev.isCurrentStop === next.isCurrentStop
    && prev.tokensPerSec === next.tokensPerSec
    && prev.inferenceMetrics === next.inferenceMetrics
    && prev.structuredOutput === next.structuredOutput
    && prev.toolRun === next.toolRun
    && prev.errorCode === next.errorCode
    && prev.canDelete === next.canDelete
    && prev.canRegenerate === next.canRegenerate
    && prev.canSpeak === next.canSpeak
    && prev.onSpeak === next.onSpeak
    && prev.onDelete === next.onDelete
    && prev.onRegenerate === next.onRegenerate
    && prev.onLayout === next.onLayout
  );
}

function IconActionButton({
  testID,
  iconName,
  label,
  onPress,
  isDestructive = false,
}: {
  testID: string;
  iconName: React.ComponentProps<typeof MaterialSymbols>['name'];
  label: string;
  onPress: () => void;
  isDestructive?: boolean;
}) {
  return (
    <ScreenIconButton
      testID={testID}
      onPress={onPress}
      accessibilityLabel={label}
      iconName={iconName}
      iconSize="sm"
      size="compact"
      hitSlop={6}
      tone={isDestructive ? 'danger' : 'neutral'}
      className="border-0"
    />
  );
}

const ChatMessageBubbleComponent = ({
  id,
  createdAt,
  isUser,
  content,
  attachments,
  thoughtContent: explicitThoughtContent,
  errorMessage,
  isStreaming,
  messageState,
  isCurrentStop = false,
  tokensPerSec,
  inferenceMetrics,
  structuredOutput,
  toolRun,
  errorCode,
  canDelete = false,
  canRegenerate = false,
  canSpeak = false,
  onSpeak,
  onDelete,
  onRegenerate,
  onLayout,
}: ChatMessageBubbleProps) => {
  const [copied, setCopied] = useState(false);
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [isThoughtExpanded, setThoughtExpanded] = useState(false);
  const [attachmentPreviewUris, setAttachmentPreviewUris] = useState<Record<string, string | null>>({});
  const failedAttachmentPreviewUrisRef = useRef<Record<string, Set<string>>>({});
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const isJsonOutput = !isUser && (structuredOutput?.mode === 'json_object' || structuredOutput?.mode === 'json_schema');
  const isConstrainedOutput = isJsonOutput || (!isUser && structuredOutput?.mode === 'gbnf');
  const hasExplicitThoughtContent = explicitThoughtContent !== undefined;
  const assistantPresentation = isUser || isConstrainedOutput
    ? null
    : hasExplicitThoughtContent
      ? null
      : getAssistantPresentation(content, {
          isStreaming: Boolean(isStreaming),
        });
  const reduceAndroidQaStreamingMotion = shouldReduceAndroidQaStreamingMotion();
  const assistantMessageState = messageState
    ?? (isStreaming ? 'streaming' : errorMessage ? 'error' : 'complete');
  const isAssistantStreaming = !isUser && assistantMessageState === 'streaming' && Boolean(isStreaming);
  const thoughtContent = hasExplicitThoughtContent
    ? explicitThoughtContent ?? ''
    : assistantPresentation?.thoughtContent ?? '';
  // An incomplete reasoning tag is not yet something the user can expand.
  const hasThought = /\S/.test(thoughtContent);
  const sanitizedExplicitAssistantContent = hasExplicitThoughtContent && !isConstrainedOutput
    ? getAssistantPresentation(content, { isStreaming: isAssistantStreaming }).finalContent
    : content;
  const finalContent = hasExplicitThoughtContent
    ? sanitizedExplicitAssistantContent
    : assistantPresentation?.finalContent ?? content;
  const awaitingAnswer = isAssistantStreaming && !/\S/.test(finalContent);
  const stopped = !isUser && assistantMessageState === 'stopped';
  const stoppedBeforeOutput = stopped && !hasThought && !/\S/.test(finalContent);
  const shouldAnimateThought = awaitingAnswer && hasThought && !errorMessage;
  const displayedTokensPerSecond = getDisplayGenerationSpeed(inferenceMetrics, tokensPerSec);
  const showPerformanceLabel = !isUser && !stoppedBeforeOutput && displayedTokensPerSecond !== undefined;
  const mtpTelemetryLabel = (() => {
    const mtp = inferenceMetrics?.mtp;
    if (!mtp) {
      return null;
    }

    const hasLegacyCapabilityEvidence = mtp.requested
      || mtp.attempted
      || mtp.fallbackUsed
      || mtp.fallbackReason !== undefined
      || mtp.draftTokens > 0
      || mtp.draftTokensAccepted > 0;
    if (
      mtp.supported === false
      || (mtp.supported !== true && !hasLegacyCapabilityEvidence)
    ) {
      return null;
    }

    if (!mtp.requested) {
      return t('chat.inferenceMetrics.mtpOff');
    }

    if (mtp.fallbackUsed || mtp.fallbackReason) {
      return t('chat.inferenceMetrics.mtpFallback');
    }

    const acceptancePercent = getDraftAcceptancePercent(mtp);
    if (acceptancePercent === undefined) {
      return t('chat.inferenceMetrics.mtpNotUsed');
    }

    return t('chat.inferenceMetrics.mtpAccepted', {
      accepted: mtp.draftTokensAccepted,
      drafted: mtp.draftTokens,
      percent: acceptancePercent,
    });
  })();
  const showInferenceTelemetry = !isUser && !stoppedBeforeOutput && (
    mtpTelemetryLabel !== null
    || typeof inferenceMetrics?.timeToFirstTokenMs === 'number'
  );
  const copyableContent = isUser || isConstrainedOutput
    ? content
    : hasExplicitThoughtContent
      ? sanitizedExplicitAssistantContent
      : (assistantPresentation?.hasThought ? assistantPresentation.finalContent : content);
  const hasCopyableContent = copyableContent.trim().length > 0;
  const shouldShowActionRow = !isStreaming && (
    hasCopyableContent
    || (canRegenerate && Boolean(onRegenerate))
    || (canDelete && Boolean(onDelete))
  );
  const shouldShowMetadataRow = shouldShowActionRow || showPerformanceLabel || showInferenceTelemetry;

  useEffect(() => {
    if (!copied) {
      return;
    }

    const timeout = setTimeout(() => {
      setCopied(false);
    }, 1500);

    return () => clearTimeout(timeout);
  }, [copied]);

  const handleCopy = async () => {
    await Clipboard.setStringAsync(copyableContent);
    setCopied(true);
  };

  const metadataRowClassName = isUser ? 'self-end mr-1' : 'self-start ml-1';
  const bubbleAlignmentClassName = isUser ? 'self-end' : 'self-start';
  // Chat bubbles keep asymmetric radii as a deliberate visual affordance between user and assistant turns.
  const bubbleClassName = isUser ? 'px-3.5 py-2' : 'px-3 py-1.5';
  const bubbleShapeStyle = isUser
    ? { borderRadius: 24, borderBottomRightRadius: 8 }
    : { borderRadius: 22, borderBottomLeftRadius: 8 };
  const bubbleMaterial = isUser
    ? USER_MESSAGE_MATERIAL_BY_TONE[theme.resolvedTheme.components.chat.userBubbleTone]
    : ASSISTANT_MESSAGE_MATERIAL;
  const shouldShowThoughtSection = !isUser && hasThought;
  const thoughtLabel = shouldAnimateThought ? t('chat.thinkingTitle') : t('chat.thoughtTitle');
  const thoughtDescription = shouldAnimateThought
    ? t('chat.thinkingDescription')
    : t('chat.thoughtDescription');
  const assistantBodyContent = isUser ? content : finalContent;
  const savedError = resolveSavedAssistantErrorCode(errorCode, errorMessage);
  const displayErrorMessage = savedError
    ? getErrorMessage(new AppError(savedError), t)
    : errorCode === 'structured_output_invalid' ? t('structuredOutput.validationFailed') : errorMessage;
  const hasErrorMessage = !isUser && typeof displayErrorMessage === 'string' && displayErrorMessage.trim().length > 0;
  const jsonStatus = isStreaming ? 'streaming'
    : structuredOutput?.status === 'invalid' ? 'invalid'
      : messageState === 'stopped' || messageState === 'error' || structuredOutput?.status === 'incomplete' ? 'incomplete'
        : structuredOutput?.status === 'valid' ? 'valid' : 'unvalidated';
  const shouldShowStreamingPlaceholder = awaitingAnswer && !shouldShowThoughtSection && !hasErrorMessage;
  // Thought containers keep a minimum width so the collapsible panel does not jitter while content streams in.
  const thoughtBubbleClassName = 'min-w-[220px] max-w-full px-3 py-2';
  const userAttachments = React.useMemo(
    () => (isUser ? attachments ?? [] : []),
    [attachments, isUser],
  );

  useEffect(() => {
    const nextAttachmentsById = new Map(userAttachments.map((attachment) => [attachment.id, attachment]));
    failedAttachmentPreviewUrisRef.current = Object.fromEntries(
      Object.entries(failedAttachmentPreviewUrisRef.current)
        .filter(([attachmentId]) => nextAttachmentsById.has(attachmentId)),
    );

    if (userAttachments.length === 0) {
      failedAttachmentPreviewUrisRef.current = {};
      setAttachmentPreviewUris((current) => (
        areAttachmentPreviewUriMapsEqual(current, {}) ? current : {}
      ));
      return;
    }

    setAttachmentPreviewUris((current) => {
      const nextPreviewUris: Record<string, string | null> = {};

      for (const [attachmentId, currentUri] of Object.entries(current)) {
        const attachment = nextAttachmentsById.get(attachmentId);
        if (!attachment) {
          continue;
        }

        const candidates = getAttachmentPreviewUriCandidates(attachment);
        const failedUris = failedAttachmentPreviewUrisRef.current[attachmentId];
        const nextPreviewUri = candidates.find((uri) => !failedUris?.has(uri)) ?? null;

        if (currentUri === null) {
          if (nextPreviewUri === null) {
            nextPreviewUris[attachmentId] = null;
          }
          continue;
        }

        nextPreviewUris[attachmentId] = nextPreviewUri;
      }

      return areAttachmentPreviewUriMapsEqual(current, nextPreviewUris) ? current : nextPreviewUris;
    });

  }, [userAttachments]);

  const handleAttachmentPreviewError = (attachment: ChatImageAttachment | ChatAttachment, attemptedUri: string) => {
    failedAttachmentPreviewUrisRef.current[attachment.id] ??= new Set<string>();
    failedAttachmentPreviewUrisRef.current[attachment.id].add(attemptedUri);

    const nextPreviewUri = getAttachmentPreviewUriCandidates(attachment)
      .find((previewUri) => !failedAttachmentPreviewUrisRef.current[attachment.id]?.has(previewUri)) ?? null;

    setAttachmentPreviewUris((current) => {
      const currentUri = current[attachment.id];
      if (currentUri !== undefined && currentUri !== attemptedUri) {
        return current;
      }

      return currentUri === nextPreviewUri ? current : { ...current, [attachment.id]: nextPreviewUri };
    });
  };

  return (
    <Box
      testID={isUser
        ? `user-message-state-${messageState}-${id}`
        : `assistant-message-state-${assistantMessageState}-${id}`}
      className={`w-full flex-col gap-0.5 ${isUser ? 'items-end' : 'items-start'}`}
      onLayout={onLayout}
    >
      <Box className={`w-full flex-row ${isUser ? 'items-end justify-end pl-8' : 'items-start justify-start pr-8'}`}>
        <Surface
          testID={`message-bubble-shell-${id}`}
          material={bubbleMaterial}
          shape="lg"
          className={`max-w-full min-w-0 flex-shrink ${bubbleAlignmentClassName} ${bubbleClassName}`}
          style={bubbleShapeStyle}
        >
          {!isUser && toolRun && (toolRun.status !== 'completed' || toolRun.rounds.some(round => round.calls.length > 0)) ? (
            <Box className="mb-2 gap-2">
              <Pressable testID={`tool-run-toggle-${id}`} accessibilityRole="button"
                accessibilityLabel={t('chat.tools.steps')} accessibilityState={{ expanded: toolsExpanded }}
                className="min-h-11 justify-center" onPress={() => setToolsExpanded(!toolsExpanded)}>
                <Text colorRole="primary" className="text-sm font-medium">{t('chat.tools.steps')} · {t(`chat.tools.status.${toolRun.status}`)}</Text>
              </Pressable>
              {toolsExpanded ? toolRun.rounds.map(round => {
                return (
                <Box key={round.index} className="gap-2">
                  {round.calls.map(call => <Box key={call.id} testID={`tool-call-${call.id}`} className="rounded-lg border border-outline-200 p-2">
                    <Text colorRole="primary" className="text-sm font-medium">{call.name} · {t(`chat.tools.status.${call.status}`)}</Text>
                    <Text selectable colorRole="secondary" className="text-xs">{call.arguments}</Text>
                    {call.result !== undefined ? <Text selectable colorRole="primary" className="mt-1 text-xs">{call.result}</Text> : null}
                  </Box>)}
                </Box>
                );
              }) : null}
            </Box>
          ) : null}
          {shouldShowThoughtSection ? (
            <Surface
              material={THOUGHT_CONTENT_MATERIAL}
              shape="lg"
              className={`${assistantBodyContent ? 'mb-1.5 ' : ''}${thoughtBubbleClassName}`}
            >
              <Pressable
                testID={`thought-toggle-${id}`}
                onPress={() => {
                  setThoughtExpanded((current) => !current);
                }}
                accessibilityRole="button"
                accessibilityLabel={isThoughtExpanded
                  ? t('chat.thoughtCollapseAccessibilityLabel')
                  : t('chat.thoughtExpandAccessibilityLabel')}
                className="active:opacity-80"
              >
                <Box className="flex-row items-center gap-2.5">
                  <ScreenIconTile iconName="psychology-alt" tone="accent" size="sm" iconSize="sm" className="h-7 w-7 rounded-full">
                    {shouldAnimateThought ? (
                      <ThinkingPulse reduceMotion={reduceAndroidQaStreamingMotion} />
                    ) : (
                      <MaterialSymbols colorRole="accent" name="psychology-alt" size="sm" className="" />
                    )}
                  </ScreenIconTile>

                  <Box className="min-w-0 flex-1">
                    <Text colorRole="primary" className="text-xs font-semibold  ">
                      {thoughtLabel}
                    </Text>
                    <Text colorRole="tertiary" className="mt-0.5 text-xs leading-4  ">
                      {thoughtDescription}
                    </Text>
                  </Box>

                  <MaterialSymbols colorRole="tertiary"
                    name={isThoughtExpanded ? 'keyboard-arrow-up' : 'keyboard-arrow-down'}
                    size="sm"
                    className=" "
                  />
                </Box>
              </Pressable>

              {isThoughtExpanded ? (
                <Box
                  testID={`thought-panel-${id}`}
                  className="mt-1.5 border-t pt-1.5"
                  style={{ borderColor: theme.colors.divider }}
                >
                  {thoughtContent ? (
                    shouldAnimateThought && (hasExplicitThoughtContent || assistantPresentation?.isThoughtStreaming) ? (
                      <Text colorRole="secondary" className="text-sm leading-6  ">
                        {thoughtContent}
                        <StreamingCursor reduceMotion={reduceAndroidQaStreamingMotion} />
                      </Text>
                    ) : (
                      <MarkdownRenderer content={thoughtContent} selectable />
                    )
                  ) : (
                    <Text colorRole="tertiary" className="text-sm leading-6  ">
                      {t('chat.thinkingWaiting')}
                    </Text>
                  )}
                </Box>
              ) : null}
            </Surface>
          ) : null}

          {isUser ? (
            <>
              {userAttachments.length > 0 ? (
                <Box
                  testID={`message-attachments-${id}`}
                  className={`${content ? 'mb-2 ' : ''}flex-row flex-wrap gap-1.5`}
                >
                  {userAttachments.map((attachment, index) => {
                    const attachmentLabelOptions = {
                      index: index + 1,
                      count: userAttachments.length,
                    };
                    if (!isImageMessageAttachment(attachment) && 'kind' in attachment) {
                      const displayName = attachment.displayName ?? attachment.fileName;
                      const label = t(getAttachmentLabelKey(attachment));
                      return (
                        <Box
                          key={attachment.id}
                          testID={`message-attachment-${attachment.kind}-${id}-${attachment.id}`}
                          accessible
                          accessibilityRole="summary"
                          accessibilityLabel={t('chat.attachments.messageFileIndexedAccessibilityLabel', {
                            ...attachmentLabelOptions,
                            kind: label,
                            name: displayName,
                          })}
                          className={userAttachments.length === 1
                            ? 'w-64 max-w-full flex-row items-center gap-2 px-2.5 py-2'
                            : 'w-44 max-w-full flex-row items-center gap-2 px-2.5 py-2'}
                        >
                          <ScreenIconTile iconName={getAttachmentIconName(attachment)} tone="neutral" size="sm" iconSize="sm" className="h-8 w-8" />
                          <Box className="min-w-0 flex-1">
                            <Text colorRole="onAccent" numberOfLines={1} ellipsizeMode="middle" className="text-xs font-semibold">
                              {displayName}
                            </Text>
                            <Text colorRole="onAccent" numberOfLines={2} className="mt-0.5 text-xs leading-4">
                              {label}
                            </Text>
                          </Box>
                        </Box>
                      );
                    }

                    const resolvedPreviewUri = attachmentPreviewUris[attachment.id];
                    const previewUri = resolvedPreviewUri ?? getAttachmentPreferredPreviewUri(attachment);
                    return resolvedPreviewUri !== null ? (
                      <Image
                        key={attachment.id}
                        testID={`message-attachment-image-${id}-${attachment.id}`}
                        source={{ uri: previewUri }}
                        onError={() => handleAttachmentPreviewError(attachment, previewUri)}
                        accessibilityLabel={t('chat.attachments.messagePreviewIndexedAccessibilityLabel', attachmentLabelOptions)}
                        resizeMode="cover"
                        className="h-[72px] w-[72px] rounded-lg"
                      />
                    ) : (
                      <Box
                        key={attachment.id}
                        testID={`message-attachment-unavailable-${id}-${attachment.id}`}
                        accessible
                        accessibilityRole="image"
                        accessibilityLabel={t('chat.attachments.messageUnavailableIndexedAccessibilityLabel', attachmentLabelOptions)}
                        accessibilityState={{ disabled: true }}
                        className="w-36 flex-row items-center gap-1.5 px-2 py-1.5"
                      >
                        <MaterialSymbols colorRole="onAccent" name="broken-image" size="sm" className=" " />
                        <Text colorRole="onAccent" className="min-w-0 flex-1 text-xs leading-4  ">
                          {t('chat.attachments.unavailable')}
                        </Text>
                      </Box>
                    );
                  })}
                </Box>
              ) : null}
              {content ? (
                <Text selectable colorRole="onAccent" className="text-base leading-relaxed">
                  {content}
                </Text>
              ) : null}
            </>
          ) : shouldShowStreamingPlaceholder ? (
            <ReplyActivity testID={`assistant-waiting-${id}`} label={t('chat.preparingReply')} startedAt={createdAt} />
          ) : stoppedBeforeOutput ? null : isJsonOutput ? (
            <Box className="gap-2" testID={`assistant-message-content-${id}`}>
              <Text testID={`structured-output-status-${id}`} accessibilityRole="text"
                colorRole={jsonStatus === 'invalid' ? 'danger' : jsonStatus === 'valid' ? 'success' : 'secondary'}
                className="text-xs">
                {t(`structuredOutput.${jsonStatus}`)}
              </Text>
              <Text testID={`structured-output-content-${id}`} selectable colorRole="primary" className="font-mono text-sm leading-5">
                {content}
              </Text>
              {isAssistantStreaming ? <StreamingCursor reduceMotion={reduceAndroidQaStreamingMotion} /> : null}
            </Box>
          ) : isConstrainedOutput ? (
            <Box testID={`assistant-message-content-${id}`}>
              <Text testID={`structured-output-content-${id}`} selectable colorRole="primary" className="font-mono text-sm leading-5">
                {content}
              </Text>
              {isAssistantStreaming ? <StreamingCursor reduceMotion={reduceAndroidQaStreamingMotion} /> : null}
            </Box>
          ) : isAssistantStreaming && !awaitingAnswer ? (
            <Text colorRole="primary"
              testID={`assistant-message-content-${id}`}
              className="text-base leading-relaxed  "
            >
              {assistantBodyContent}
              <StreamingCursor reduceMotion={reduceAndroidQaStreamingMotion} />
            </Text>
          ) : !awaitingAnswer && assistantBodyContent ? (
            <Box testID={`assistant-message-content-${id}`}>
              <MarkdownRenderer content={assistantBodyContent} selectable />
            </Box>
          ) : null}

          {stopped && !hasErrorMessage ? (
            <StoppedReplyNotice current={isCurrentStop} hasOutput={!stoppedBeforeOutput || Boolean(toolRun)} />
          ) : null}
          {hasErrorMessage ? (
            <Surface
              material={ERROR_CONTENT_MATERIAL}
              shape="md"
              className="mt-2 flex-row items-start gap-2 px-2.5 py-2"
            >
              <MaterialSymbols colorRole="danger" name="error-outline" size="sm" className="mt-0.5  " />
              <Text colorRole="danger" selectable className="min-w-0 flex-shrink text-sm leading-5  ">
                {displayErrorMessage}
              </Text>
            </Surface>
          ) : null}
        </Surface>
      </Box>

      {shouldShowMetadataRow ? (
        <Box
          testID={`message-metadata-${id}`}
          className={`max-w-full flex-row flex-wrap items-center gap-x-3 gap-y-1 py-1.5 ${metadataRowClassName}`}
        >
          {showPerformanceLabel ? (
            <ScreenBadge
              testID={`performance-label-${id}`}
              size="micro"
              textColorRole="secondary"
            >
              {t('chat.modelControls.tokenSpeedShort', {
                value: formatDisplayDecimal(displayedTokensPerSecond, 1, i18n?.language),
              })}
            </ScreenBadge>
          ) : null}
          {showInferenceTelemetry && mtpTelemetryLabel ? (
            <ScreenBadge
              testID={`mtp-telemetry-${id}`}
              size="micro"
              textColorRole="secondary"
            >
              {mtpTelemetryLabel}
            </ScreenBadge>
          ) : null}
          {showInferenceTelemetry && typeof inferenceMetrics?.timeToFirstTokenMs === 'number' ? (
            <ScreenBadge
              testID={`ttft-telemetry-${id}`}
              size="micro"
              textColorRole="secondary"
            >
              {t('chat.inferenceMetrics.ttft', {
                milliseconds: Math.round(inferenceMetrics.timeToFirstTokenMs),
              })}
            </ScreenBadge>
          ) : null}
          {shouldShowActionRow ? (
            <Box testID={`message-actions-${id}`} className="max-w-full flex-row flex-wrap items-center gap-x-3 gap-y-1">
              {hasCopyableContent ? (
                <IconActionButton
                  testID={`copy-message-${id}`}
                  iconName={copied ? 'check' : 'content-copy'}
                  label={t('chat.messageActionCopyAccessibilityLabel')}
                  onPress={() => {
                    void handleCopy();
                  }}
                />
              ) : null}
              {!isUser && assistantMessageState === 'complete' && canSpeak && onSpeak && hasCopyableContent ? (
                <IconActionButton testID={`speak-message-${id}`} iconName="volume-up"
                  label={t('tts.speakAnswer')} onPress={() => onSpeak(id)} />
              ) : null}
              {canRegenerate && onRegenerate ? (
                <IconActionButton
                  testID={`regenerate-message-${id}`}
                  iconName="refresh"
                  label={t('chat.messageActionRegenerateAccessibilityLabel')}
                  onPress={() => onRegenerate(id)}
                />
              ) : null}
              {canDelete && onDelete ? (
                <IconActionButton
                  testID={`delete-message-${id}`}
                  iconName="delete-outline"
                  label={t('chat.messageActionDeleteAccessibilityLabel')}
                  onPress={() => onDelete(id)}
                  isDestructive
                />
              ) : null}
            </Box>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
};

ChatMessageBubbleComponent.displayName = 'ChatMessageBubble';

export const ChatMessageBubble = React.memo(ChatMessageBubbleComponent, areChatMessageBubblePropsEqual);
ChatMessageBubble.displayName = 'ChatMessageBubble';
