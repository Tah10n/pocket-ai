import React from 'react';
import { useTranslation } from 'react-i18next';
import { Box } from '@/components/ui/box';
import { Text, composeTextRole } from '@/components/ui/text';
import { screenChromeTokens } from '../../utils/themeTokens';
import {
  HeaderActionButton,
  HeaderActionPlaceholder,
  HeaderBackButton,
  ScreenChip,
  ScreenHeaderShell,
  ScreenIconButton,
} from './ScreenShell';
import type { AndroidBlurTargetRef } from '../../utils/androidBlur';
import type { SemanticForegroundRole } from '../../design-system/themes/foreground';

interface ChatHeaderProps {
  androidContentBlurTargetRef?: AndroidBlurTargetRef | null;
  title: string;
  presetLabel?: string;
  modelLabel?: string;
  modelSelectable?: boolean;
  statusLabel?: string;
  statusTone?: 'neutral' | 'accent' | 'warning';
  canStartNewChat?: boolean;
  onStartNewChat?: () => void;
  onOpenPresetSelector?: () => void;
  canOpenPresetSelector?: boolean;
  onOpenModelSelector?: () => void;
  canOpenModelSelector?: boolean;
  onOpenModelControls?: () => void;
  canOpenModelControls?: boolean;
  onToggleActions?: () => void;
  actionsExpanded?: boolean;
  onMoveInput?: () => void;
  inputRaised?: boolean;
  onBack?: () => void;
}

function HeaderStatus({
  label,
  tone = 'neutral',
}: {
  label: string;
  tone?: 'neutral' | 'accent' | 'warning';
}) {
  const dotClassName = tone === 'accent'
    ? 'bg-primary-500'
    : tone === 'warning'
      ? 'bg-warning-500'
      : 'bg-typography-400 dark:bg-typography-500';
  const textColorRole: SemanticForegroundRole = tone === 'accent'
    ? 'statusAccent'
    : tone === 'warning'
      ? 'statusWarning'
      : 'tertiary';

  return (
    <Box className="flex-row items-center gap-1">
      <Box className={`h-1.5 w-1.5 rounded-full ${dotClassName}`} />
      <Text colorRole={textColorRole} numberOfLines={1} className={composeTextRole('caption')}>
        {label}
      </Text>
    </Box>
  );
}

export const ChatHeader = ({
  androidContentBlurTargetRef,
  title,
  presetLabel,
  modelLabel,
  modelSelectable = false,
  statusLabel,
  statusTone = 'neutral',
  canStartNewChat = true,
  onStartNewChat,
  onOpenPresetSelector,
  canOpenPresetSelector = true,
  onOpenModelSelector,
  canOpenModelSelector = true,
  onOpenModelControls,
  canOpenModelControls = true,
  onToggleActions,
  actionsExpanded = false,
  onMoveInput,
  inputRaised = false,
  onBack,
}: ChatHeaderProps) => {
  const { t } = useTranslation();
  const isModelUnavailable = modelLabel === t('chat.modelUnavailable');
  const shouldShowPills = Boolean(presetLabel || modelLabel || onMoveInput);

  return (
    <ScreenHeaderShell androidBlurTargetRef={androidContentBlurTargetRef}>
      <Box className={screenChromeTokens.headerContentVerticalPaddingCompactClassName}>
        <Box className={`flex-row items-center ${screenChromeTokens.headerContentGapClassName} ${screenChromeTokens.headerHorizontalPaddingClassName}`}>
          <HeaderBackButton
            onPress={onBack}
            accessibilityLabel={t('chat.headerBackAccessibilityLabel')}
          />

          <Box className="min-w-0 flex-1">
            <Text colorRole="primary"
              testID="chat-header-title"
              numberOfLines={2}
              className={composeTextRole('screenTitle')}
            >
              {title}
            </Text>
          </Box>

          <Box className="shrink-0 flex-row items-center gap-2">
            {onOpenModelControls ? (
              <HeaderActionButton
                testID="chat-header-model-controls"
                iconName="tune"
                accessibilityLabel={t('chat.headerModelControlsAccessibilityLabel')}
                onPress={onOpenModelControls}
                disabled={!canOpenModelControls}
                tone="neutral"
              />
            ) : null}

            {onStartNewChat ? (
              <HeaderActionButton
                iconName="edit-square"
                accessibilityLabel={t('chat.headerNewChatAccessibilityLabel')}
                onPress={onStartNewChat}
                disabled={!canStartNewChat}
                tone="accent"
              />
            ) : (
              <HeaderActionPlaceholder />
            )}
            {onToggleActions ? (
              <ScreenIconButton
                testID="chat-header-actions"
                iconName={actionsExpanded ? 'close' : 'more-horiz'}
                tone={actionsExpanded ? 'primary' : 'neutral'}
                accessibilityLabel={t('chat.actions.menu')}
                accessibilityHint={actionsExpanded ? undefined : t('chat.actions.menuHint')}
                accessibilityState={{ expanded: actionsExpanded }}
                onPress={onToggleActions}
              />
            ) : null}
          </Box>
        </Box>

        {(shouldShowPills || statusLabel) ? (
          <Box className={`mt-1.5 gap-1.5 ${screenChromeTokens.headerHorizontalPaddingClassName}`}>
            {shouldShowPills ? (
              <Box testID="chat-header-pill-row" className="min-w-0 flex-row items-center gap-2">
                {presetLabel ? (
                  <ScreenChip
                    label={presetLabel}
                    tone="accent"
                    onPress={onOpenPresetSelector}
                    disabled={!canOpenPresetSelector}
                    accessibilityLabel={`${t('chat.headerPresetAccessibilityLabel')}, ${presetLabel}`}
                    trailingIconName="keyboard-arrow-down"
                    className={onMoveInput ? 'min-w-0 max-w-[30%] shrink-0' : modelLabel ? 'min-w-0 max-w-[40%] shrink-0' : 'min-w-0'}
                  />
                ) : null}

                {modelLabel ? (
                  <ScreenChip
                    testID="chat-header-model-selector"
                    label={modelLabel}
                    tone={isModelUnavailable ? 'warning' : 'neutral'}
                    leadingIconName={isModelUnavailable ? 'warning' : onMoveInput ? undefined : 'memory'}
                    onPress={onOpenModelSelector}
                    accessibilityLabel={modelLabel}
                    accessibilityHint={onOpenModelSelector ? t('chat.modelSelector.subtitle') : undefined}
                    disabled={!canOpenModelSelector}
                    trailingIconName={modelSelectable || Boolean(onOpenModelSelector) ? 'keyboard-arrow-down' : undefined}
                    className="min-w-0"
                  />
                ) : null}
                {onMoveInput ? (
                  <ScreenChip
                    testID="chat-move-input"
                    label={t('chat.inputPosition')}
                    tone="accent"
                    leadingIconName={inputRaised ? 'keyboard-arrow-down' : 'keyboard-arrow-up'}
                    accessibilityLabel={inputRaised ? t('chat.lowerInput') : t('chat.raiseInput')}
                    onPress={onMoveInput}
                    className="ml-auto max-w-[32%] shrink-0"
                  />
                ) : null}
              </Box>
            ) : null}

            {statusLabel ? (
              <HeaderStatus label={statusLabel} tone={statusTone} />
            ) : null}
          </Box>
        ) : null}
      </Box>
    </ScreenHeaderShell>
  );
};
