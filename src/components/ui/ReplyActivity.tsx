import React from 'react';
import { shouldReduceAndroidQaStreamingMotion } from '../../services/AndroidQaGenerationEvidence';
import { Box } from './box';
import { GenerationElapsedTime } from './GenerationElapsedTime';
import { Text } from './text';
import { ThinkingPulse } from './ThinkingPulse';

export function ReplyActivity({ label, testID, startedAt }: {
  label: string;
  testID: string;
  startedAt?: number;
}) {
  const deterministic = shouldReduceAndroidQaStreamingMotion();
  return (
    <Box className="max-w-full min-w-0 flex-row items-center gap-2 self-start">
      <Box testID={testID} accessible accessibilityRole="progressbar" accessibilityState={{ busy: true }}
        accessibilityLabel={label} accessibilityLiveRegion="polite"
        className="min-w-0 flex-shrink flex-row items-center gap-2">
        <ThinkingPulse reduceMotion={deterministic} />
        <Text colorRole="primary" className="min-w-0 flex-shrink text-sm font-medium leading-5">
          {label}
        </Text>
      </Box>
      {!deterministic ? (
        <GenerationElapsedTime key={`${testID}-${startedAt}`} testID={`${testID}-elapsed`} startedAt={startedAt} />
      ) : null}
    </Box>
  );
}
