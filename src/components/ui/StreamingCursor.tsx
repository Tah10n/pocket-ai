import React, { useEffect } from 'react';
import { Text } from '@/components/ui/text';
import Animated, {
  cancelAnimation,
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import { useMotionPreferences } from '../../hooks/useDeviceMetrics';

/**
 * Smooth blinking cursor appended to streaming AI text.
 * Uses react-native-reanimated for performant 60fps animation.
 */
const AnimatedText = Animated.createAnimatedComponent(Text);

export const StreamingCursor = ({ reduceMotion = false }: { reduceMotion?: boolean }) => {
  const opacity = useSharedValue(1);
  const motion = useMotionPreferences();
  const isStatic = reduceMotion || motion.motionPreset === 'minimal';

  useEffect(() => {
    if (isStatic) {
      opacity.value = 1;
      return;
    }

    opacity.value = withRepeat(
      withTiming(0, { duration: 500, easing: Easing.inOut(Easing.ease) }),
      -1, // infinite repeat
      true  // reverse each cycle
    );
    return () => cancelAnimation(opacity);
  }, [opacity, isStatic]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
  }));

  return (
    <AnimatedText
      colorRole="tertiary"
      accessible={false}
      importantForAccessibility="no"
      className="text-sm leading-6 opacity-70"
      style={animatedStyle}
    >
      ▏
    </AnimatedText>
  );
};
