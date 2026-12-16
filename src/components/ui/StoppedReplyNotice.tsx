import React from 'react';
import { useTranslation } from 'react-i18next';
import { Box } from './box';
import { MaterialSymbols } from './MaterialSymbols';
import { Text } from './text';

export function StoppedReplyNotice({ current, hasOutput = false }: {
  current: boolean;
  hasOutput?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Box className={`min-w-0 flex-row items-start gap-1.5 ${hasOutput ? 'mt-2' : ''}`}>
      <MaterialSymbols name="pause-circle-outline" size="sm" colorRole="secondary" className="mt-0.5" />
      <Text
        testID={current ? 'chat-stopped-banner' : undefined}
        accessibilityLiveRegion={current ? 'polite' : 'none'}
        colorRole="secondary"
        className="min-w-0 flex-shrink text-sm leading-5"
      >
        {t(hasOutput ? 'chat.statusStopped' : 'chat.generationStopped')}
      </Text>
    </Box>
  );
}
