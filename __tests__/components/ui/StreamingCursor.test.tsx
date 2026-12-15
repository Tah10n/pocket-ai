import React from 'react';
import { render } from '@testing-library/react-native';

const mockWithTiming = jest.fn((value, _config) => value);
const mockWithRepeat = jest.fn((animation, count, reverse) => ({ animation, count, reverse }));
const mockCancelAnimation = jest.fn();
const mockUseMotionPreferences = jest.fn();

jest.mock('../../../src/hooks/useDeviceMetrics', () => ({
  useMotionPreferences: () => mockUseMotionPreferences(),
}));

jest.mock('../../../src/components/ui/text', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    Text: ({ children, ...props }: any) => mockReact.createElement(Text, props, children),
  };
});

jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: {
    createAnimatedComponent: (Component: any) => Component,
  },
  useSharedValue: (value: unknown) => ({ value }),
  useAnimatedStyle: (updater: () => unknown) => updater(),
  cancelAnimation: (value: unknown) => mockCancelAnimation(value),
  withRepeat: (animation: unknown, count: number, reverse: boolean) => mockWithRepeat(animation, count, reverse),
  withTiming: (value: unknown, config: unknown) => mockWithTiming(value, config),
  Easing: {
    inOut: (value: unknown) => value,
    ease: 'ease',
  },
}));

import { StreamingCursor } from '../../../src/components/ui/StreamingCursor';

describe('StreamingCursor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseMotionPreferences.mockReturnValue({ motionPreset: 'full' });
  });

  it('renders the default cursor style and starts the blink animation', () => {
    const screen = render(<StreamingCursor />);

    expect(screen.getByText('▏').props.className).toBe('text-sm leading-6 opacity-70');
    expect(screen.getByText('▏').props.colorRole).toBe('tertiary');
    expect(screen.getByText('▏').props.accessible).toBe(false);
    expect(screen.getByText('▏').props.importantForAccessibility).toBe('no');
    expect(mockWithTiming).toHaveBeenCalledWith(0, expect.objectContaining({ duration: 500 }));
    expect(mockWithRepeat).toHaveBeenCalledWith(mockWithTiming.mock.results[0]?.value, -1, true);
    screen.unmount();
    expect(mockCancelAnimation).toHaveBeenCalledTimes(1);
  });

  it('leaves the cursor visible without blinking with reduced system motion', () => {
    mockUseMotionPreferences.mockReturnValue({ motionPreset: 'minimal' });
    const screen = render(<StreamingCursor />);
    expect(screen.getByText('▏').props.style.opacity).toBe(1);
    expect(mockWithRepeat).not.toHaveBeenCalled();
  });

  it('keeps the decorative cursor static when deterministic QA motion is required', () => {
    render(<StreamingCursor reduceMotion />);

    expect(mockWithTiming).not.toHaveBeenCalled();
    expect(mockWithRepeat).not.toHaveBeenCalled();
  });
});
