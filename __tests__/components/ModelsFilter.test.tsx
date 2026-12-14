import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ModelsFilter } from '../../src/components/models/ModelsFilter';
import { resolveTheme } from '../../src/design-system/themes/resolver';
import type { ModelFilterCriteria, ModelSortPreference } from '../../src/store/modelsStore';

let mockThemeContext: any;
const mockAndroidBlurTargetRef = { current: null };
const mockRequestAndroidLiquidGlassSceneRefresh = jest.fn();

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 27, right: 0, bottom: 24, left: 0 }),
}));

jest.mock('../../src/components/ui/ScreenShell', () => ({
  ...jest.requireActual('../../src/components/ui/ScreenShell'),
  useAndroidLiquidGlassSceneRefresh: () => mockRequestAndroidLiquidGlassSceneRefresh,
}));

jest.mock('../../src/design-system/materials/EffectSurface', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const { Pressable, View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    EffectPressableSurface: ({ children, ...props }: any) => mockReact.createElement(Pressable, props, children),
    EffectSurface: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('../../src/providers/ThemeProvider', () => ({
  useTheme: () => mockThemeContext,
}));

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MaterialSymbols: ({ name, ...props }: any) => mockReact.createElement(Text, props, name),
  };
});

const filters: ModelFilterCriteria = {
  fitsInRamOnly: false,
  noTokenRequiredOnly: false,
  sizeRanges: [],
};

const sort: ModelSortPreference = {
  direction: 'desc',
  field: 'downloads',
};

function renderModelsFilter(
  onTriggerRowLayout = jest.fn(),
  availableHeight?: number,
  currentSort = sort,
  currentFilters = filters,
) {
  return render(
    <ModelsFilter
      onTriggerRowLayout={onTriggerRowLayout}
      availableHeight={availableHeight}
      androidContentBlurTargetRef={mockAndroidBlurTargetRef}
      filters={currentFilters}
      sort={currentSort}
      onFitsInRamToggle={jest.fn()}
      onNoTokenRequiredToggle={jest.fn()}
      onSizeRangeToggle={jest.fn()}
      onSortChange={jest.fn()}
      onClear={jest.fn()}
    />,
  );
}

describe('ModelsFilter', () => {
  beforeEach(() => {
    const resolvedTheme = resolveTheme('default', 'light');
    mockThemeContext = {
      colors: resolvedTheme.colors,
      resolvedMode: 'light',
      resolvedTheme,
      themeId: 'default',
    };
    mockRequestAndroidLiquidGlassSceneRefresh.mockClear();
  });

  it('keeps the filter bar background owned by semantic trigger surfaces', () => {
    const screen = renderModelsFilter();

    expect(screen.toJSON()?.props.className).toBeUndefined();
    expect(screen.getByTestId('models-filter-toggle').props.className).toContain('min-h-9');
    expect(screen.getByTestId('models-filter-toggle').props.className).toContain('rounded-full');
    expect(screen.getByTestId('models-filter-toggle').props.androidBlurTargetRef)
      .toBe(mockAndroidBlurTargetRef);
    expect(screen.getByTestId('models-filter-toggle').props.material).toEqual({
      role: 'control',
      variant: 'floating',
      tone: 'neutral',
    });
    expect(screen.getByTestId('models-sort-toggle').props.accessibilityLabel)
      .toBe('models.sortTitle: models.sortMostDownloaded');
    expect(screen.getByTestId('models-sort-toggle').props.accessibilityState)
      .toEqual({ expanded: false });
  });

  it('lets long localized summaries wrap and grow both controls with the system font', () => {
    const screen = renderModelsFilter();

    for (const trigger of ['models-filter-toggle', 'models-sort-toggle']) {
      const classes = screen.getByTestId(trigger).props.className.split(/\s+/);
      expect(classes).toContain('min-h-9');
      expect(classes).not.toContain('h-9');
    }
    expect(screen.getByText('models.sortMostDownloaded').props.numberOfLines).toBeUndefined();
  });

  it('reports the button row height independently of the open sort panel', () => {
    const onTriggerRowLayout = jest.fn();
    const screen = renderModelsFilter(onTriggerRowLayout);
    const measurement = { nativeEvent: { layout: { height: 52 } } };
    fireEvent(screen.getByTestId('models-filter-triggers'), 'layout', measurement);
    fireEvent.press(screen.getByTestId('models-sort-toggle'));
    fireEvent(screen.getByTestId('models-sort-panel'), 'layout', {
      nativeEvent: { layout: { height: 220 } },
    });
    expect(onTriggerRowLayout).toHaveBeenCalledTimes(1);
    expect(onTriggerRowLayout).toHaveBeenCalledWith(measurement);
  });

  it('does not paint a full-width glass rectangle behind trigger buttons', () => {
    const resolvedTheme = resolveTheme('glass', 'light');
    mockThemeContext = {
      colors: resolvedTheme.colors,
      resolvedMode: 'light',
      resolvedTheme,
      themeId: 'glass',
    };

    const screen = renderModelsFilter();

    expect(screen.toJSON()?.props.className).toBeUndefined();
    expect(screen.toJSON()?.props.className ?? '').not.toContain('bg-background');
    expect(screen.getByTestId('models-sort-toggle').props.className).toContain('rounded-full');
  });

  it.each(['sort', 'filter'])('keeps the %s options scrollable above the tab bar', (panel) => {
    const screen = renderModelsFilter(jest.fn(), 226);
    fireEvent.press(screen.getByTestId(`models-${panel}-toggle`));
    const scroll = screen.getByTestId(`models-${panel}-scroll`);
    expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
    expect(scroll.props.style.maxHeight).toBeGreaterThan(160);
    expect(scroll.props.style.maxHeight).toBeLessThan(226);
    expect(screen.queryByTestId('models-options-modal')).toBeNull();
  });

  it('shows scrollable options in a sheet when there is no room under the triggers', () => {
    const screen = renderModelsFilter(jest.fn(), 74);
    fireEvent.press(screen.getByTestId('models-filter-toggle'));
    expect(screen.getByTestId('models-filter-scroll')).toBeTruthy();
    expect(screen.getByTestId('filter-option-size-large').props.accessibilityRole).toBe('checkbox');
    fireEvent.press(screen.getByTestId('filter-option-size-large'));
    expect(screen.getByTestId('models-filter-panel')).toBeTruthy();
    fireEvent.press(screen.getByTestId('models-options-close'));
    expect(screen.queryByTestId('models-options-modal')).toBeNull();

    fireEvent.press(screen.getByTestId('models-sort-toggle'));
    expect(screen.getByTestId('models-sort-scroll')).toBeTruthy();
    expect(screen.getByTestId('sort-option-downloads').props.accessibilityState).toEqual({ checked: true });
    fireEvent.press(screen.getByTestId('sort-option-downloaded'));
    expect(screen.queryByTestId('models-sort-panel')).toBeNull();

    fireEvent.press(screen.getByTestId('models-sort-toggle'));
    fireEvent(screen.getByTestId('models-options-modal'), 'requestClose');
    expect(screen.queryByTestId('models-options-modal')).toBeNull();
  });

  it.each([
    ['asc', 'models.sortNameAscending'],
    ['desc', 'models.sortNameDescending'],
  ] as const)('announces the %s order and filter count without reading decorative icons', (direction, label) => {
    const screen = renderModelsFilter(jest.fn(), 360, { field: 'name', direction }, {
      ...filters, fitsInRamOnly: true, noTokenRequiredOnly: true,
    });
    expect(screen.getByTestId('models-sort-toggle').props.accessibilityLabel).toBe(`models.sortTitle: ${label}`);
    expect(screen.getByTestId('models-filter-toggle').props.accessibilityLabel).toBe('models.filtersTitle: 2');
    fireEvent.press(screen.getByTestId('models-sort-toggle'));
    expect(screen.getByTestId('sort-option-name').props.accessibilityLabel).toBe(label);
    fireEvent.press(screen.getByTestId('models-filter-toggle'));
    expect(screen.getByTestId('filter-option-fits-in-ram').props.accessibilityLabel).toBe('models.fitsInRam');
  });

  it('uses the catalog blur target for expanded filter chrome', () => {
    const screen = renderModelsFilter();

    fireEvent.press(screen.getByTestId('models-filter-toggle'));

    expect(screen.getByTestId('models-filter-panel').props.androidBlurTargetRef)
      .toBe(mockAndroidBlurTargetRef);
    expect(screen.getByTestId('models-filter-panel').props.material).toEqual({
      role: 'overlay',
      variant: 'popover',
      tone: 'neutral',
    });
    expect(screen.getByTestId('models-filter-toggle').props.material).toEqual({
      role: 'control',
      variant: 'floating',
      tone: 'primary',
    });

    fireEvent(screen.getByTestId('models-filter-panel'), 'layout', {
      nativeEvent: { layout: { height: 160 } },
    });
    expect(mockRequestAndroidLiquidGlassSceneRefresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the expanded sort trigger glass-backed and refreshes its popover scene', () => {
    const screen = renderModelsFilter();

    fireEvent.press(screen.getByTestId('models-sort-toggle'));

    expect(screen.getByTestId('models-sort-toggle').props.material).toEqual({
      role: 'control',
      variant: 'floating',
      tone: 'primary',
    });
    fireEvent(screen.getByTestId('models-sort-panel'), 'layout', {
      nativeEvent: { layout: { height: 160 } },
    });
    expect(mockRequestAndroidLiquidGlassSceneRefresh).toHaveBeenCalledTimes(1);
  });
});
