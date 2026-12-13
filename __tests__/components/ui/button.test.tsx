import React from 'react';
import { render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { Button, ButtonText } from '../../../src/components/ui/button';
import { resolveTheme } from '../../../src/design-system/themes/resolver';
import { semanticColorTokens } from '../../../src/design-system/themes/legacyTheme';
import { resolveThemeForeground } from '../../../src/design-system/themes/foreground';
import { compositePaint, contrastRatio } from '../../../testUtils/contrast';

let mockResolvedTheme = resolveTheme('default', 'light');

jest.mock('nativewind', () => ({
  cssInterop: (component: unknown) => component,
}));

jest.mock('@/components/ui/box', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const { View: MockView } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(MockView, props, children),
  };
});

jest.mock('@/components/ui/pressable', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const { Pressable: MockPressable } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Pressable: ({ children, ...props }: any) => mockReact.createElement(MockPressable, props, children),
  };
});

jest.mock('../../../src/providers/ThemeProvider', () => ({
  useTheme: () => ({
    colors: mockResolvedTheme.colors,
    resolvedMode: mockResolvedTheme.mode,
    resolvedTheme: mockResolvedTheme,
  }),
}));

const actionCases = [
  ['primary', semanticColorTokens.primary[600]],
  ['positive', semanticColorTokens.success[700]],
  ['negative', semanticColorTokens.error[600]],
] as const;

describe('Button semantic action contrast', () => {
  it.each([
    ['xs', 12, 32, 12, 6],
    ['sm', 16, 36, 12, 8],
    ['md', 16, 40, 16, 10],
    ['lg', 28, 44, 20, 12],
  ] as const)('preserves the %s host geometry contract', (size, borderRadius, minHeight, paddingHorizontal, paddingVertical) => {
    const screen = render(
      <Button testID={`${size}-button`} size={size}>
        <ButtonText>{size}</ButtonText>
      </Button>,
    );

    expect(StyleSheet.flatten(screen.getByTestId(`${size}-button`).props.style)).toMatchObject({
      borderRadius,
      minHeight,
      paddingHorizontal,
      paddingVertical,
    });
  });

  it.each(['light', 'dark'] as const)('keeps selected actions AA-readable in %s mode', (mode) => {
    mockResolvedTheme = resolveTheme('default', mode);

    for (const [action, expectedFill] of actionCases) {
      const screen = render(
        <Button testID={`${action}-button`} action={action}>
          <ButtonText>{action}</ButtonText>
        </Button>,
      );
      const fill = StyleSheet.flatten(screen.getByTestId(`${action}-button`).props.style).backgroundColor;
      const foreground = StyleSheet.flatten(screen.getByText(action).props.style).color;

      expect(fill).toBe(expectedFill);
      expect(foreground).toBe(semanticColorTokens.typography[0]);
      expect(contrastRatio(fill, foreground)).toBeGreaterThanOrEqual(4.5);
      screen.unmount();
    }
  });

  it.each(['light', 'dark'] as const)('keeps default user-message foreground AA-readable in %s mode', (mode) => {
    const theme = resolveTheme('default', mode);
    const messageRecipe = theme.materials.content.message.primary?.preferredByPlatform.web;

    expect(messageRecipe).toBeDefined();
    expect(contrastRatio(messageRecipe!.fill.color, theme.colors.textOnPrimary)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['light', 'dark'] as const)('keeps inline danger copy AA-readable in %s mode', (mode) => {
    const theme = resolveTheme('default', mode);
    const errorFrame = theme.materials.content.messageError.neutral.accessibilityFallback.fill.color;

    expect(errorFrame).toBeDefined();
    expect(contrastRatio(
      theme.colors.textDanger,
      compositePaint(errorFrame!, theme.colors.background),
    )).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['light', 'dark'] as const)('keeps semantic tone copy AA-readable in %s mode', (mode) => {
    const theme = resolveTheme('default', mode);
    const cases = [
      ['neutral', 'toneNeutral'],
      ['accent', 'toneAccent'],
      ['info', 'info'],
      ['success', 'success'],
      ['warning', 'warning'],
      ['error', 'danger'],
    ] as const;

    for (const [tone, colorRole] of cases) {
      const fill = theme.materials.control.inline[tone]?.accessibilityFallback.fill.color;
      expect(fill).toBeDefined();
      expect(contrastRatio(
        resolveThemeForeground(theme.colors, colorRole),
        compositePaint(fill!, theme.colors.background),
      )).toBeGreaterThanOrEqual(4.5);
    }
  });
});
