import React from 'react';
import { Box } from '../ui/box';
import { Text, composeTextRole } from '../ui/text';
import { ScreenStack } from '../ui/ScreenShell';
import { SectionCard } from './ModelDetailsPrimitives';

export interface ModelDetailsHeroCardProps {
  badges?: React.ReactNode;
  title: React.ReactNode;
  modelId: React.ReactNode;
  actions?: React.ReactNode;
  variantSelector?: React.ReactNode;
  progress?: React.ReactNode;
  openOnHuggingFaceButton?: React.ReactNode;
  className?: string;
}

export function ModelDetailsHeroCard({
  badges,
  title,
  modelId,
  actions,
  variantSelector,
  progress,
  openOnHuggingFaceButton,
  className,
}: ModelDetailsHeroCardProps) {
  return (
    <SectionCard className={className}>
      <ScreenStack gap="compact" testID="model-details-hero-content">
        {badges ? (
          <Box className="flex-row flex-wrap gap-2">
            {badges}
          </Box>
        ) : null}

        <Text
          colorRole="primary"
          numberOfLines={2}
          ellipsizeMode="tail"
          textBreakStrategy="balanced"
          className={composeTextRole('screenTitle', 'tracking-tight')}
        >
          {title}
        </Text>

        <Text colorRole="secondary" selectable className="text-sm">
          {modelId}
        </Text>

        {variantSelector}

        {actions}

        {progress}

        {openOnHuggingFaceButton ? (
          <Box className="self-start">
            {openOnHuggingFaceButton}
          </Box>
        ) : null}
      </ScreenStack>
    </SectionCard>
  );
}
