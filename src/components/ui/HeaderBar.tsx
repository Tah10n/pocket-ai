import React from 'react';
import { useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Box } from '@/components/ui/box';
import { Text } from './text';
import { MaterialSymbols } from './MaterialSymbols';
import {
  HeaderActionPlaceholder,
  HeaderBackButton,
  HeaderTitleBlock,
  ScreenActionPill,
  ScreenHeaderShell,
  ScreenIconTile,
} from './ScreenShell';
import { screenChromeTokens } from '../../utils/themeTokens';

interface HeaderCreateActionProps {
  label: string;
  icon: 'add' | 'edit-square';
  onPress: () => void;
  testID: string;
  disabled?: boolean;
}

export function HeaderCreateAction({ label, icon, ...props }: HeaderCreateActionProps) {
  const { width, fontScale } = useWindowDimensions();
  // Reserve room for the two-line title as system text gets larger.
  const showLabel = width >= 380 * Math.max(1, fontScale);
  return (
    <ScreenActionPill {...props} accessibilityLabel={label} tone="primary" size="lg" className="shrink-0">
      <MaterialSymbols name={icon} size={showLabel ? 'sm' : 'lg'} colorRole="onAccent" />
      {showLabel ? <Text colorRole="onAccent" className="text-sm font-semibold">{label}</Text> : null}
    </ScreenActionPill>
  );
}

interface HeaderBarProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backAccessibilityLabel?: string;
  backButtonTestID?: string;
  rightAccessory?: React.ReactNode;
  showBrand?: boolean;
  brandIconName?: React.ComponentProps<typeof MaterialSymbols>['name'];
  titleLines?: number;
  testID?: string;
}

export const HeaderBar = ({
  title,
  subtitle,
  onBack,
  backAccessibilityLabel,
  backButtonTestID,
  rightAccessory,
  showBrand = false,
  brandIconName = 'terminal',
  titleLines = 2,
  testID,
}: HeaderBarProps) => {
  const { t } = useTranslation();
  const resolvedBackAccessibilityLabel = backAccessibilityLabel ?? t('chat.headerBackAccessibilityLabel');
  return (
    <ScreenHeaderShell testID={testID} contentClassName={screenChromeTokens.headerHorizontalPaddingClassName}>
      <Box className={`${screenChromeTokens.headerContentMinHeightClassName} flex-row items-center ${screenChromeTokens.headerContentGapClassName} ${screenChromeTokens.headerContentVerticalPaddingClassName}`}>
        {onBack ? (
          <HeaderBackButton
            testID={backButtonTestID}
            onPress={onBack}
            accessibilityLabel={resolvedBackAccessibilityLabel}
          />
        ) : showBrand ? (
          <ScreenIconTile iconName={brandIconName} tone="accent" iconSize="xl" className={screenChromeTokens.headerActionClassName} />
        ) : (
          <HeaderActionPlaceholder />
        )}

        <HeaderTitleBlock title={title} subtitle={subtitle} titleLines={titleLines} />

        {rightAccessory ?? <HeaderActionPlaceholder />}
      </Box>
    </ScreenHeaderShell>
  );
};
