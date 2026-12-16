import React, { useEffect, useState } from 'react';
import { formatAudioClock } from '../../utils/audioDuration';
import { Text } from './text';

// Only this label ticks. Do not announce each second or re-render the chat list.
export function GenerationElapsedTime({ startedAt, testID }: { startedAt?: number; testID: string }) {
  // Restore the elapsed time when a waiting message scrolls back into view.
  const [initialElapsed] = useState(() => startedAt == null ? 0 : Math.max(0, Date.now() - startedAt));
  const [elapsed, setElapsed] = useState(initialElapsed);
  useEffect(() => {
    const start = performance.now() - initialElapsed;
    const timer = setInterval(() => setElapsed(performance.now() - start), 1000);
    return () => clearInterval(timer);
  }, [initialElapsed]);
  if (elapsed < 5000) return null;
  return (
    <Text testID={testID} accessible={false} importantForAccessibility="no"
      colorRole="secondary" style={{ fontVariant: ['tabular-nums'] }}>
      {formatAudioClock(elapsed)}
    </Text>
  );
}
