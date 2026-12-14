import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { ModelsCatalogScreen } from '../../src/ui/screens/ModelsCatalogScreen';

let mockHoldDeferredCatalogSnapshot = false;
let mockDeferredCatalogSnapshot: unknown;
let mockModelsListStates: string[] = [];
let mockModelsListScrollSnapshotRefs: unknown[] = [];
const mockChangeStaleFilters = jest.fn();
const mockOpenStaleRemoteModel = jest.fn();
const mockRequestAndroidLiquidGlassSceneRefresh = jest.fn();

jest.mock('react', () => {
  const actualReact = jest.requireActual('react');
  return {
    ...actualReact,
    useDeferredValue: (value: unknown) => {
      if (mockHoldDeferredCatalogSnapshot) {
        return mockDeferredCatalogSnapshot ?? value;
      }

      mockDeferredCatalogSnapshot = value;
      return value;
    },
  };
});

jest.mock('react-native-css-interop', () => {
  const mockReact = require('react');
  return {
    createInteropElement: mockReact.createElement,
  };
});

const mockPush = jest.fn();
let mockPickerRequest: string | undefined;
let mockInitialTab: string | undefined = 'downloaded';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useLocalSearchParams: () => ({ initialTab: mockInitialTab, pickerRequest: mockPickerRequest }),
}));

jest.mock('../../src/components/ui/box', () => {
  const mockReact = require('react');
  const { View } = require('react-native');
  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('../../src/components/ui/ScreenShell', () => {
  const mockReact = require('react');
  const { View } = require('react-native');
  return {
    joinClassNames: (...values: Array<string | undefined | false>) => values.filter(Boolean).join(' '),
    useAndroidLiquidGlassSceneRefresh: () => mockRequestAndroidLiquidGlassSceneRefresh,
    ScreenAndroidContentBlurTarget: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    ScreenRoot: ({ children, ...props }: any) => mockReact.createElement(
      View,
      { ...props, testID: props.testID ?? 'models-screen-root' },
      children,
    ),
    ScreenContent: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('../../src/components/ui/SearchHeader', () => {
  const mockReact = require('react');
  const { Pressable, Text, View } = require('react-native');
  return {
    SearchHeader: ({ activeTab, androidContentBlurTargetRef, floatingControls, onControlsContentOffsetChange, onOpenStorage, onSearchChange, onTabChange }: any) => mockReact.createElement(
      View,
      {
        testID: 'models-search-header',
        androidContentBlurTargetRef,
        onLayout: (event: any) => onControlsContentOffsetChange?.(event.nativeEvent.layout.height),
      },
      mockReact.createElement(Text, { testID: 'models-active-tab' }, activeTab),
      mockReact.createElement(
        Pressable,
        { testID: 'switch-to-all', onPress: () => onTabChange('all') },
        mockReact.createElement(Text, null, 'All'),
      ),
      mockReact.createElement(
        Pressable,
        { testID: 'switch-to-downloaded', onPress: () => onTabChange('downloaded') },
        mockReact.createElement(Text, null, 'Downloaded'),
      ),
      mockReact.createElement(
        Pressable,
        { testID: 'search-llama', onPress: () => onSearchChange('llama') },
        mockReact.createElement(Text, null, 'Search llama'),
      ),
      mockReact.createElement(
        Pressable,
        { testID: 'search-llama-again', onPress: () => onSearchChange('llama') },
        mockReact.createElement(Text, null, 'Search llama again'),
      ),
      mockReact.createElement(
        Pressable,
        { testID: 'search-mistral', onPress: () => onSearchChange('mistral') },
        mockReact.createElement(Text, null, 'Search mistral'),
      ),
      mockReact.createElement(
        Pressable,
        { testID: 'open-storage', onPress: () => onOpenStorage?.() },
        mockReact.createElement(Text, null, 'Open storage'),
      ),
      floatingControls,
    ),
  };
});

jest.mock('../../src/components/models/ModelsList', () => {
  const mockReact = require('react');
  const { Pressable, Text, View } = require('react-native');
  return {
    ModelsList: ({ activeTab, androidContentBlurTargetRef, catalogContentTopOffset, catalogScrollSnapshotRef, onOpenFeatureSettings, renderContentContainer, searchQuery, searchSessionKey }: any) => {
      const state = `${activeTab}:${searchQuery}:${searchSessionKey}`;
      mockModelsListStates.push(state);
      mockModelsListScrollSnapshotRefs.push(catalogScrollSnapshotRef);
      const content = mockReact.createElement(
        View,
        { testID: 'models-list-props', androidContentBlurTargetRef, catalogContentTopOffset },
        mockReact.createElement(Text, { testID: 'models-list-state' }, state),
        mockReact.createElement(
          Pressable,
          { testID: 'stale-models-filter', onPress: mockChangeStaleFilters },
          mockReact.createElement(Text, null, 'Change stale filters'),
        ),
        mockReact.createElement(
          Pressable,
          { testID: 'stale-remote-model', onPress: mockOpenStaleRemoteModel },
          mockReact.createElement(Text, null, 'Open stale remote model'),
        ),
        ...['document-search', 'speech'].map(feature => mockReact.createElement(
          Pressable,
          { key: feature, testID: `settings-${feature}`, onPress: () => onOpenFeatureSettings(`/${feature}`) },
          mockReact.createElement(Text, null, feature),
        )),
      );

      return mockReact.createElement(
        mockReact.Fragment,
        null,
        renderContentContainer
          ? renderContentContainer(
            content,
            mockReact.createElement(View, { testID: 'models-floating-filter-row' }),
          )
          : content,
        mockReact.createElement(View, { testID: 'models-list-overlay' }),
      );
    },
  };
});

function hasAncestorWithTestId(node: any, testID: string): boolean {
  let ancestor = node.parent;
  while (ancestor) {
    if (ancestor.props?.testID === testID) {
      return true;
    }
    ancestor = ancestor.parent;
  }
  return false;
}

describe('ModelsCatalogScreen', () => {
  afterEach(() => {
    mockInitialTab = 'downloaded';
    mockPickerRequest = undefined;
    mockHoldDeferredCatalogSnapshot = false;
    mockDeferredCatalogSnapshot = undefined;
    mockModelsListStates = [];
    mockModelsListScrollSnapshotRefs = [];
    mockChangeStaleFilters.mockClear();
    mockOpenStaleRemoteModel.mockClear();
    mockRequestAndroidLiquidGlassSceneRefresh.mockClear();
    mockPush.mockClear();
  });

  it('opens on the downloaded tab from route params and keeps tab changes on one screen', () => {
    const { getByTestId, queryByTestId } = render(<ModelsCatalogScreen />);

    expect(getByTestId('models-screen-content').props.style).toMatchObject({ paddingBottom: 0 });
    expect(queryByTestId('models-catalog-content-blur-target')).toBeTruthy();
    expect(getByTestId('models-list-props').props.androidContentBlurTargetRef)
      .toBe(getByTestId('models-catalog-content-blur-target').props.blurTargetRef);
    expect(getByTestId('models-search-header').props.androidContentBlurTargetRef)
      .toBe(getByTestId('models-catalog-content-blur-target').props.blurTargetRef);
    expect(getByTestId('models-floating-filter-row')).toBeTruthy();
    expect(getByTestId('models-list-props').props.catalogContentTopOffset).toBe(152);
    expect(getByTestId('models-active-tab').props.children).toBe('downloaded');
    expect(getByTestId('models-list-state').props.children).toBe('downloaded::0');
    const initialCatalogScrollSnapshotRef = mockModelsListScrollSnapshotRefs.at(-1);

    fireEvent.press(getByTestId('switch-to-all'));

    expect(getByTestId('models-active-tab').props.children).toBe('all');
    expect(getByTestId('models-list-state').props.children).toBe('all::0');
    expect(mockModelsListScrollSnapshotRefs.at(-1)).toBe(initialCatalogScrollSnapshotRef);

    fireEvent(getByTestId('models-search-header'), 'layout', {
      nativeEvent: { layout: { height: 136 } },
    });
    expect(getByTestId('models-list-props').props.catalogContentTopOffset).toBe(136);
  });

  it('defaults invalid route params to all and resyncs when params change', () => {
    mockInitialTab = 'unexpected';

    const { getByTestId, rerender } = render(<ModelsCatalogScreen />);

    expect(getByTestId('models-active-tab').props.children).toBe('all');
    expect(getByTestId('models-list-state').props.children).toBe('all::0');

    mockInitialTab = 'downloaded';
    rerender(<ModelsCatalogScreen />);

    expect(getByTestId('models-active-tab').props.children).toBe('downloaded');
    expect(getByTestId('models-list-state').props.children).toBe('downloaded::0');
  });

  it('resets a stale query and tab on each explicit picker request while preserving normal browsing', () => {
    mockPickerRequest = 'first';
    const { getByTestId, rerender } = render(<ModelsCatalogScreen />);
    const state = () => getByTestId('models-list-state').props.children;
    fireEvent.press(getByTestId('search-llama'));
    fireEvent.press(getByTestId('switch-to-all'));
    rerender(<ModelsCatalogScreen />);
    expect(state()).toBe('all:llama:1');

    mockPickerRequest = 'second';
    rerender(<ModelsCatalogScreen />);
    expect(state()).toBe('downloaded::2');
    fireEvent.press(getByTestId('search-mistral'));
    rerender(<ModelsCatalogScreen />);
    expect(state()).toBe('downloaded:mistral:3');

    mockInitialTab = 'all';
    mockPickerRequest = 'third';
    rerender(<ModelsCatalogScreen />);
    expect(state()).toBe('all::4');
  });

  it('updates the search session only when the query changes and opens storage from the header', () => {
    const { getByTestId } = render(<ModelsCatalogScreen />);

    fireEvent.press(getByTestId('search-llama'));
    expect(getByTestId('models-list-state').props.children).toBe('downloaded:llama:1');

    fireEvent.press(getByTestId('search-llama-again'));
    expect(getByTestId('models-list-state').props.children).toBe('downloaded:llama:1');

    fireEvent.press(getByTestId('search-mistral'));
    expect(getByTestId('models-list-state').props.children).toBe('downloaded:mistral:2');

    fireEvent.press(getByTestId('open-storage'));
    expect(mockPush).toHaveBeenCalledWith('/storage');
  });

  it.each(['document-search', 'speech'])('opens %s settings from the current list', feature => {
    const { getByTestId } = render(<ModelsCatalogScreen />);
    fireEvent.press(getByTestId(`settings-${feature}`));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith(`/${feature}`);
  });

  it('keeps Android catalog overlays at screen level instead of inside their blur target', () => {
    const { getByTestId } = render(<ModelsCatalogScreen />);

    expect(hasAncestorWithTestId(getByTestId('models-list-props'), 'models-catalog-content-blur-target'))
      .toBe(true);
    expect(hasAncestorWithTestId(getByTestId('models-list-overlay'), 'models-catalog-content-blur-target'))
      .toBe(false);
    expect(hasAncestorWithTestId(getByTestId('models-list-overlay'), 'models-screen-root'))
      .toBe(true);
  });

  it('switches the tab chrome immediately without displaying the deferred previous tab', () => {
    mockInitialTab = 'all';
    const { getByTestId, queryByTestId, rerender } = render(<ModelsCatalogScreen />);

    expect(getByTestId('models-list-state').props.children).toBe('all::0');
    expect(mockModelsListStates).toEqual(['all::0']);
    mockHoldDeferredCatalogSnapshot = true;

    fireEvent.press(getByTestId('switch-to-downloaded'));

    expect(getByTestId('models-active-tab').props.children).toBe('downloaded');
    expect(getByTestId('models-list-state', { includeHiddenElements: true }).props.children).toBe('all::0');
    expect(mockModelsListStates).toEqual(['all::0']);
    expect(StyleSheet.flatten(
      getByTestId('models-deferred-catalog-content', { includeHiddenElements: true }).props.style,
    )).toEqual(expect.objectContaining({ display: 'none' }));
    expect(getByTestId('models-deferred-catalog-content', { includeHiddenElements: true }).props).toEqual(expect.objectContaining({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
      pointerEvents: 'none',
    }));
    expect(getByTestId('models-tab-transition-placeholder')).toBeTruthy();
    expect(getByTestId('models-floating-controls-transition-placeholder')).toBeTruthy();
    expect(queryByTestId('models-floating-filter-row')).toBeNull();

    fireEvent.press(getByTestId('search-mistral'));
    expect(getByTestId('models-list-state', { includeHiddenElements: true }).props.children).toBe('all::0');
    expect(mockModelsListStates).toEqual(['all::0']);
    expect(getByTestId('models-deferred-catalog-content', { includeHiddenElements: true }).props).toEqual(expect.objectContaining({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
      pointerEvents: 'none',
    }));

    fireEvent.press(getByTestId('stale-models-filter', { includeHiddenElements: true }));
    fireEvent.press(getByTestId('stale-remote-model', { includeHiddenElements: true }));
    fireEvent.press(getByTestId('settings-speech', { includeHiddenElements: true }));
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockChangeStaleFilters).not.toHaveBeenCalled();
    expect(mockOpenStaleRemoteModel).not.toHaveBeenCalled();

    mockHoldDeferredCatalogSnapshot = false;
    rerender(<ModelsCatalogScreen />);

    expect(getByTestId('models-list-state').props.children).toBe('downloaded:mistral:1');
    expect(mockModelsListStates).toEqual(['all::0', 'downloaded:mistral:1']);
    expect(queryByTestId('models-tab-transition-placeholder')).toBeNull();
    expect(queryByTestId('models-floating-controls-transition-placeholder')).toBeNull();
    expect(getByTestId('models-floating-filter-row')).toBeTruthy();
    expect(getByTestId('models-deferred-catalog-content').props).toEqual(expect.objectContaining({
      accessibilityElementsHidden: false,
      importantForAccessibility: 'auto',
      pointerEvents: 'auto',
    }));
  });

  it('refreshes the Android liquid glass scene at both tab transition boundaries', () => {
    mockInitialTab = 'all';
    const { getByTestId, rerender } = render(<ModelsCatalogScreen />);
    mockRequestAndroidLiquidGlassSceneRefresh.mockClear();
    mockHoldDeferredCatalogSnapshot = true;

    fireEvent.press(getByTestId('switch-to-downloaded'));

    expect(mockRequestAndroidLiquidGlassSceneRefresh).toHaveBeenCalledTimes(1);

    mockHoldDeferredCatalogSnapshot = false;
    rerender(<ModelsCatalogScreen />);

    expect(mockRequestAndroidLiquidGlassSceneRefresh).toHaveBeenCalledTimes(2);
  });
});
