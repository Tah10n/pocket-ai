import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Text as NativeText } from 'react-native';

const mockDimensions = { width: 412, height: 860, scale: 2.625, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockDimensions,
}));

const mockMaterialSymbols = jest.fn(({ name, ...props }: any) => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return mockReact.createElement(Text, props, name);
});

jest.mock('../../../src/components/ui/box', () => {
  const mockReact = require('react');
  const { View } = require('react-native');
  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('../../../src/components/ui/MaterialSymbols', () => ({
  MaterialSymbols: (props: any) => mockMaterialSymbols(props),
}));

jest.mock('../../../src/components/ui/ScreenShell', () => {
  const mockReact = require('react');
  const { Pressable, Text, View } = require('react-native');
  return {
    ScreenActionPill: Pressable,
    ScreenHeaderShell: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    HeaderActionPlaceholder: (props: any) => mockReact.createElement(View, { testID: 'header-action-placeholder', ...props }),
    ScreenIconTile: ({ iconName, iconSize }: any) => {
      mockMaterialSymbols({ name: iconName, size: iconSize });
      return mockReact.createElement(Text, null, iconName);
    },
    HeaderBackButton: ({ onPress, accessibilityLabel, testID }: any) => mockReact.createElement(
      Pressable,
      { onPress, accessibilityLabel, testID: testID ?? 'header-back-button' },
      mockReact.createElement(Text, null, 'back'),
    ),
    HeaderTitleBlock: ({ title, subtitle, titleLines }: any) => mockReact.createElement(
      View,
      { testID: 'header-title-block', titleLines },
      mockReact.createElement(Text, null, title),
      subtitle ? mockReact.createElement(Text, null, subtitle) : null,
    ),
  };
});

import { HeaderBar, HeaderCreateAction } from '../../../src/components/ui/HeaderBar';

describe('HeaderBar', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    { width: 412, fontScale: 1, showLabel: true },
    { width: 360, fontScale: 1, showLabel: false },
    { width: 412, fontScale: 2, showLabel: false },
  ])('keeps the create action accessible without squeezing the title at $width dp and $fontScale scale', ({ width, fontScale, showLabel }) => {
    Object.assign(mockDimensions, { width, fontScale });
    const add = jest.fn();
    const action = (disabled: boolean) => (
      <HeaderCreateAction label="Добавить шаблон" icon="add" testID="create" onPress={add} disabled={disabled} />
    );
    const screen = render(action(false));
    expect(Boolean(screen.queryByText('Добавить шаблон'))).toBe(showLabel);
    expect(screen.getByText('add')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Добавить шаблон'));
    screen.rerender(action(true));
    fireEvent.press(screen.getByTestId('create'));
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('renders placeholder actions when back, brand, and accessory are absent', () => {
    const screen = render(<HeaderBar title="Pocket AI" />);

    expect(screen.getByText('Pocket AI')).toBeTruthy();
    expect(screen.getAllByTestId('header-action-placeholder')).toHaveLength(2);
  });

  it('renders the brand icon branch when requested', () => {
    const screen = render(
      <HeaderBar title="Pocket AI" showBrand brandIconName="settings" />,
    );

    expect(screen.getByText('Pocket AI')).toBeTruthy();
    expect(mockMaterialSymbols).toHaveBeenCalledWith(expect.objectContaining({
      name: 'settings',
      size: 'xl',
    }));
  });

  it('uses the provided back label and custom right accessory', () => {
    const onBack = jest.fn();
    const screen = render(
      <HeaderBar
        title="Pocket AI"
        subtitle="Subtitle"
        onBack={onBack}
        backAccessibilityLabel="Go back custom"
        backButtonTestID="custom-back-button"
        rightAccessory={<NativeText>Accessory</NativeText>}
      />,
    );

    fireEvent.press(screen.getByLabelText('Go back custom'));

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Accessory')).toBeTruthy();
    expect(screen.getByText('Subtitle')).toBeTruthy();
  });
});
