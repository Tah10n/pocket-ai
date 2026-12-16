import React from 'react';
import { fireEvent, render, within } from '@testing-library/react-native';
import { View } from 'react-native';
import { SearchHeader } from '../../../src/components/ui/SearchHeader';

jest.mock('react-native-css-interop', () => {
  const mockReact = require('react');
  return {
    createInteropElement: mockReact.createElement,
  };
});

jest.mock('../../../src/components/ui/ScreenShell', () => {
  const mockReact = require('react');
  const { Pressable, Text, TextInput, View } = require('react-native');

  return {
    joinClassNames: (...values: Array<string | undefined | false>) => values.filter(Boolean).join(' '),
    ScreenHeaderShell: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    ScreenChromeBar: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    HeaderActionButton: ({ accessibilityLabel, onPress }: any) =>
      mockReact.createElement(Pressable, { accessibilityLabel, onPress }, mockReact.createElement(Text, null, 'action')),
    HeaderActionPlaceholder: () => mockReact.createElement(View, { testID: 'header-action-placeholder' }),
    HeaderBackButton: ({ accessibilityLabel, onPress }: any) =>
      mockReact.createElement(Pressable, { accessibilityLabel, onPress }, mockReact.createElement(Text, null, 'back')),
    ScreenInlineInput: ({ containerTestID, leadingAccessory, trailingAccessory, ...props }: any) =>
      mockReact.createElement(
        View,
        { ...props, testID: containerTestID },
        leadingAccessory,
        mockReact.createElement(TextInput, props),
        trailingAccessory,
      ),
    ScreenIconButton: ({ accessibilityLabel, onPress, testID }: any) =>
      mockReact.createElement(
        Pressable,
        { accessibilityLabel, onPress, testID },
        mockReact.createElement(Text, null, 'icon'),
      ),
    ScreenSegmentedControl: ({ options, activeKey, onChange, testID, ...props }: any) =>
      mockReact.createElement(
        View,
        { ...props, testID },
        options.map((option: any) => mockReact.createElement(
          Pressable,
          {
            key: option.key,
            testID: option.testID,
            accessibilityRole: 'tab',
            accessibilityState: { selected: activeKey === option.key },
            onPress: () => onChange(option.key),
          },
          mockReact.createElement(Text, null, option.label),
        )),
      ),
    useFloatingHeaderInset: () => 64,
  };
});

jest.mock('../../../src/components/ui/box', () => {
  const mockReact = require('react');
  const { View } = require('react-native');
  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('../../../src/components/ui/text', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    Text: ({ children, ...props }: any) => mockReact.createElement(Text, props, children),
    composeTextRole: (_role: string, className = '') => className,
  };
});

jest.mock('../../../src/components/ui/input', () => {
  const mockReact = require('react');
  const { TextInput, View } = require('react-native');
  return {
    Input: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    InputField: (props: any) => mockReact.createElement(TextInput, props),
  };
});

jest.mock('../../../src/components/ui/pressable', () => {
  const mockReact = require('react');
  const { Pressable } = require('react-native');
  return {
    Pressable: ({ children, ...props }: any) => mockReact.createElement(Pressable, props, children),
  };
});

jest.mock('../../../src/components/ui/MaterialSymbols', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

describe('SearchHeader', () => {
  it.each(['all', 'downloaded'] as const)('preserves exact model identifiers in %s search', activeTab => {
    const { getByTestId } = render(
      <SearchHeader searchQuery="" activeTab={activeTab} onTabChange={jest.fn()} onSearchChange={jest.fn()} />,
    );
    const { autoCapitalize, autoCorrect, spellCheck } = getByTestId('models-search-input').props;
    expect({ autoCapitalize, autoCorrect, spellCheck }).toEqual({
      autoCapitalize: 'none', autoCorrect: false, spellCheck: false,
    });
  });

  it('labels the downloaded search as local, including for screen readers', () => {
    const { getByTestId } = render(
      <SearchHeader searchQuery="" activeTab="downloaded" onTabChange={jest.fn()} onSearchChange={jest.fn()} />,
    );
    expect(getByTestId('models-search-input').props).toMatchObject({
      accessibilityLabel: 'models.searchDownloadedPlaceholder',
      placeholder: 'models.searchDownloadedPlaceholder',
    });
  });

  it('keeps only the title and storage action in the blurred header', () => {
    const androidContentBlurTargetRef = { current: null };
    const onControlsContentOffsetChange = jest.fn();
    const screen = render(
      <SearchHeader
        androidContentBlurTargetRef={androidContentBlurTargetRef}
        searchQuery=""
        onSearchChange={jest.fn()}
        activeTab="all"
        onTabChange={jest.fn()}
        onOpenStorage={jest.fn()}
        floatingControls={<View testID="floating-filter-controls" />}
        onControlsContentOffsetChange={onControlsContentOffsetChange}
      />,
    );

    const header = screen.getByTestId('models-catalog-header');
    expect(header.props.androidBlurTargetRef).toBe(androidContentBlurTargetRef);
    expect(header.props.floating).toBe(true);
    expect(within(header).queryByTestId('models-search-input')).toBeNull();
    expect(within(header).queryByTestId('models-tab-control')).toBeNull();
    expect(screen.getByTestId('models-catalog-controls').props).toEqual(expect.objectContaining({
      className: expect.stringContaining('absolute'),
      style: expect.objectContaining({ top: 72, zIndex: 30 }),
    }));

    expect(screen.getByTestId('models-search-glass').props).toEqual(expect.objectContaining({
      androidBlurTargetRef: androidContentBlurTargetRef,
      shape: 'full',
    }));
    expect(screen.getByTestId('models-search-input').props).toEqual(expect.objectContaining({
      embedded: true,
      variant: 'composer',
    }));
    expect(screen.getByTestId('models-search-glass').props.className.split(' ')).toContain('min-h-12');
    expect(screen.getByTestId('models-tabs-glass').props.className.split(' ')).toContain('min-h-10');
    expect(screen.getByTestId('models-tab-control').props.className.split(' ')).not.toContain('h-full');
    expect(screen.getByTestId('models-tabs-glass').props.androidBlurTargetRef)
      .toBe(androidContentBlurTargetRef);
    expect(screen.getByTestId('models-tab-control').props).toEqual(expect.objectContaining({
      density: 'compact',
      embedded: true,
    }));
    expect(within(screen.getByTestId('models-catalog-controls')).getByTestId('floating-filter-controls'))
      .toBeTruthy();

    fireEvent(screen.getByTestId('models-catalog-controls-base'), 'layout', {
      nativeEvent: { layout: { height: 94 } },
    });
    expect(onControlsContentOffsetChange).toHaveBeenCalledWith(152);
    fireEvent(screen.getByTestId('models-catalog-controls-base'), 'layout', {
      nativeEvent: { layout: { height: 112 } },
    });
    expect(onControlsContentOffsetChange).toHaveBeenLastCalledWith(170);
  });

  it('keeps the catalog inset fixed when a filter popover expands the floating controls', () => {
    const onControlsContentOffsetChange = jest.fn();
    const props = {
      searchQuery: '',
      onSearchChange: jest.fn(),
      activeTab: 'all' as const,
      onTabChange: jest.fn(),
      onControlsContentOffsetChange,
    };
    const screen = render(
      <SearchHeader {...props} floatingControls={<View style={{ minHeight: 36 }} />} />,
    );
    fireEvent(screen.getByTestId('models-catalog-controls-base'), 'layout', {
      nativeEvent: { layout: { height: 94 } },
    });
    expect(onControlsContentOffsetChange).toHaveBeenLastCalledWith(152);

    screen.rerender(
      <SearchHeader
        {...props}
        floatingControls={<View style={{ minHeight: 36 }}><View testID="open-sort-panel" style={{ height: 240 }} /></View>}
      />,
    );
    expect(within(screen.getByTestId('models-catalog-controls')).getByTestId('open-sort-panel')).toBeTruthy();
    expect(within(screen.getByTestId('models-catalog-controls-base')).queryByTestId('open-sort-panel')).toBeNull();
    fireEvent(screen.getByTestId('models-catalog-controls'), 'layout', {
      nativeEvent: { layout: { height: 376 } },
    });
    expect(onControlsContentOffsetChange).toHaveBeenCalledTimes(1);
    // A later measurement of the permanent chrome still produces the same inset.
    fireEvent(screen.getByTestId('models-catalog-controls-base'), 'layout', {
      nativeEvent: { layout: { height: 94 } },
    });
    expect(onControlsContentOffsetChange).toHaveBeenLastCalledWith(152);
  });

  it('renders a shared tab control and switches between all and downloaded tabs', () => {
    const onTabChange = jest.fn();
    const { getByTestId } = render(
      <SearchHeader
        searchQuery=""
        onSearchChange={jest.fn()}
        activeTab="all"
        onTabChange={onTabChange}
        onOpenStorage={jest.fn()}
      />,
    );

    expect(getByTestId('models-tab-control')).toBeTruthy();
    expect(getByTestId('models-tab-all').props.accessibilityState.selected).toBe(true);
    expect(getByTestId('models-tab-downloaded').props.accessibilityState.selected).toBe(false);

    fireEvent.press(getByTestId('models-tab-downloaded'));
    expect(onTabChange).toHaveBeenCalledWith('downloaded');
  });

  it('clears the search query from the header clear action', () => {
    const onSearchChange = jest.fn();
    const { getByLabelText } = render(
      <SearchHeader
        searchQuery="llama"
        onSearchChange={onSearchChange}
        activeTab="all"
        onTabChange={jest.fn()}
      />,
    );

    fireEvent.press(getByLabelText('common.clear'));
    expect(onSearchChange).toHaveBeenCalledWith('');
  });
});
