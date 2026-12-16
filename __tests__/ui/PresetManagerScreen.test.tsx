import React from 'react';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { Keyboard, KeyboardAvoidingView, Modal, NativeModules, Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PresetManagerScreen } from '../../src/ui/screens/PresetManagerScreen';
import { presetManager } from '../../src/services/PresetManager';
import { getGenerationParametersForModel, getSettings, updateSettings } from '../../src/services/SettingsStore';

import { observeAndroidKeyboardInsets } from '../../src/utils/androidKeyboardInsets';

jest.mock('../../src/utils/androidKeyboardInsets', () => ({ observeAndroidKeyboardInsets: jest.fn() }));

const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockCanGoBack = true;

jest.mock('expo-router', () => ({
  useRouter: () => ({
    back: mockBack,
    replace: mockReplace,
    canGoBack: () => mockCanGoBack,
  }),
}));

jest.mock('@shopify/flash-list', () => {
  const mockReact = require('react');
  const { View } = require('react-native');

  return {
    FlashList: ({ data, renderItem, keyExtractor }: any) =>
      mockReact.createElement(
        View,
        null,
        (data ?? []).map((item: any, index: number) =>
          mockReact.createElement(
            mockReact.Fragment,
            { key: keyExtractor ? keyExtractor(item, index) : index },
            renderItem({ item, index }),
          ),
        ),
      ),
  };
});

jest.mock('../../src/services/PresetManager', () => ({
  presetManager: {
    getPresets: jest.fn(),
    addPreset: jest.fn(),
    updatePreset: jest.fn(),
    deletePreset: jest.fn(),
  },
}));

jest.mock('../../src/services/SettingsStore', () => ({
  getGenerationParametersForModel: jest.fn(),
  getSettings: jest.fn(),
  subscribeSettings: jest.fn(() => jest.fn()),
  updateSettings: jest.fn(),
}));

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');

  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

const mockPresetManager = presetManager as jest.Mocked<typeof presetManager>;
const mockGetSettings = getSettings as jest.MockedFunction<typeof getSettings>;
const mockUpdateSettings = updateSettings as jest.MockedFunction<typeof updateSettings>;

async function renderScreen() {
  const result = render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <PresetManagerScreen />
    </SafeAreaProvider>,
  );

  await act(async () => {
    await Promise.resolve();
  });

  return result;
}

describe('PresetManagerScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCanGoBack = true;

    mockGetSettings.mockReturnValue({ activePresetId: null } as any);
    mockPresetManager.getPresets.mockReturnValue([
      { id: 'preset-1', name: 'Preset 1', systemPrompt: 'Prompt 1', isBuiltIn: false },
    ] as any);
    mockPresetManager.addPreset.mockReturnValue({
      id: 'preset-new',
      name: 'My Preset',
      systemPrompt: 'Be concise.',
      isBuiltIn: false,
    } as any);
    mockPresetManager.updatePreset.mockImplementation((_id, updates) => ({
      id: 'preset-1',
      name: updates.name,
      systemPrompt: updates.systemPrompt,
      isBuiltIn: false,
    }) as any);
  });

  it('keeps the preset list separated from the header', async () => {
    const screen = await renderScreen();

    expect(StyleSheet.flatten(screen.getByTestId('preset-manager-content').props.style)).toMatchObject({
      paddingTop: 16,
    });
  });

  it('navigates back when possible', async () => {
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('preset-manager-back-button'));

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('replaces the route when there is no back stack', async () => {
    mockCanGoBack = false;
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('preset-manager-back-button'));

    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/settings');
  });

  it('creates and activates a new preset from the editor modal', async () => {
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('preset-manager-add-preset'));

    fireEvent.changeText(getByTestId('preset-editor-name'), 'My Preset');
    fireEvent.changeText(getByTestId('preset-editor-prompt'), 'Be concise.');

    await act(async () => {
      fireEvent.press(getByTestId('preset-editor-save'));
      await Promise.resolve();
    });

    expect(mockPresetManager.addPreset).toHaveBeenCalledWith('My Preset', 'Be concise.', undefined);
    expect(mockUpdateSettings).toHaveBeenCalledWith({ activePresetId: 'preset-new' });
  });

  it.each([false, true])('captures optional generation settings and can explicitly clear them before save (clear=%s)', async clear => {
    const generation = { temperature: 0.7, topP: 0.9, topK: 40, minP: 0.05, repetitionPenalty: 1,
      maxTokens: 512, reasoningEffort: 'auto' as const, seed: null, nProbs: 0, stop: [],
      template: { jinja: false }, output: { mode: 'json_object' as const } };
    jest.mocked(getGenerationParametersForModel).mockReturnValue(generation);
    const screen = await renderScreen();
    fireEvent.press(screen.getByTestId('preset-manager-add-preset'));
    fireEvent.changeText(screen.getByTestId('preset-editor-name'), 'Captured');
    fireEvent.changeText(screen.getByTestId('preset-editor-prompt'), 'Be concise.');
    fireEvent.press(screen.getByTestId('preset-capture-generation'));
    expect(screen.getByTestId('preset-clear-generation')).toBeTruthy();
    if (clear) fireEvent.press(screen.getByTestId('preset-clear-generation'));
    await act(async () => { fireEvent.press(screen.getByTestId('preset-editor-save')); });
    expect(mockPresetManager.addPreset).toHaveBeenCalledWith('Captured', 'Be concise.', clear ? undefined : generation);
  });

  it('places name and instructions before the optional generation controls', async () => {
    const screen = await renderScreen();
    fireEvent.press(screen.getByTestId('preset-manager-add-preset'));
    const fields = within(screen.getByTestId('preset-editor-scroll'))
      .getAllByTestId(/^(preset-editor-name|preset-editor-prompt|preset-capture-generation)$/);
    expect(fields.map(field => field.props.testID)).toEqual([
      'preset-editor-name', 'preset-editor-prompt', 'preset-capture-generation',
    ]);
  });

  it('keeps the Android draft on keyboard Back and moves the whole form only by the covered height', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const bridge = Object.getOwnPropertyDescriptor(NativeModules, 'PocketKeyboardInsets');
    Object.defineProperty(NativeModules, 'PocketKeyboardInsets', { configurable: true, value: { observe: jest.fn() } });
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    const screen = await renderScreen();
    try {
      fireEvent.press(screen.getByTestId('preset-manager-add-preset'));
      fireEvent.changeText(screen.getByTestId('preset-editor-prompt'), 'Still editing');
      const boundary = screen.getByTestId('modal-keyboard-boundary');
      expect(within(boundary).getByTestId('preset-editor-content')).toBeTruthy();
      expect(within(boundary).getByTestId('preset-editor-save')).toBeTruthy();
      expect(within(boundary).getByTestId('preset-editor-cancel')).toBeTruthy();
      expect(screen.getByTestId('preset-editor-scroll').props.keyboardShouldPersistTaps).toBe('handled');
      expect(screen.getByTestId('preset-editor-scroll').props.keyboardDismissMode).toBe('on-drag');
      const change = jest.mocked(observeAndroidKeyboardInsets).mock.calls[0][1];
      const layout = (height: number) => fireEvent(boundary, 'layout', { nativeEvent: { layout: { height } } });
      const footer = () => screen.UNSAFE_getAllByType(require('../../src/components/ui/ScreenShell').ScreenContent)
        .find(node => node.props.testID === 'preset-editor-footer');
      layout(844);
      act(() => change(544));
      expect(StyleSheet.flatten(boundary.props.style).paddingBottom).toBe(300);
      expect(footer()?.props.includeBottomSafeArea).toBe(false);
      layout(544);
      expect(StyleSheet.flatten(boundary.props.style).paddingBottom).toBe(0);
      const input = screen.getByTestId('preset-editor-prompt');
      act(() => change(140));
      const scroll = within(screen.getByTestId('preset-editor-scroll'));
      expect(scroll.getAllByTestId(/^(preset-editor-save|preset-capture-generation)$/).map(node => node.props.testID))
        .toEqual(['preset-editor-save', 'preset-capture-generation']);
      expect(scroll.getByTestId('preset-editor-prompt')).toBe(input);
      expect(scroll.getByTestId('preset-editor-prompt').props.value).toBe('Still editing');
      act(() => change(544));
      expect(scroll.queryByTestId('preset-editor-save')).toBeNull();
      expect(scroll.getByTestId('preset-editor-prompt')).toBe(input);
      const back = () => fireEvent(screen.UNSAFE_getByType(Modal), 'requestClose', {});
      back();
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('preset-editor-prompt').props.value).toBe('Still editing');
      act(() => change(null));
      expect(footer()?.props.includeBottomSafeArea).toBe(true);
      back();
      expect(screen.queryByTestId('preset-editor-save')).toBeNull();
      expect(mockPresetManager.addPreset).not.toHaveBeenCalled();
    } finally {
      screen.unmount();
      dismiss.mockRestore();
      if (bridge) Object.defineProperty(NativeModules, 'PocketKeyboardInsets', bridge);
      else Reflect.deleteProperty(NativeModules, 'PocketKeyboardInsets');
      platform.restore();
    }
  });

  it('keeps iOS keyboard padding and the footer safe area without a duplicate header inset', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'ios');
    const screen = await renderScreen();
    try {
      fireEvent.press(screen.getByTestId('preset-manager-add-preset'));
      expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe('padding');
      expect(screen.getByTestId('preset-editor-scroll').props.keyboardDismissMode).toBe('interactive');
      const footer = screen.UNSAFE_getAllByType(require('../../src/components/ui/ScreenShell').ScreenContent)
        .find((node) => node.props.testID === 'preset-editor-footer');
      expect(footer?.props.includeBottomSafeArea).toBe(true);
      expect(footer?.props.respectFloatingHeader).toBe(false);
    } finally {
      screen.unmount();
      platform.restore();
    }
  });

  it('edits presets when selecting an existing card', async () => {
    const { getByTestId } = await renderScreen();

    fireEvent.press(getByTestId('preset-card-preset-1'));

    fireEvent.changeText(getByTestId('preset-editor-name'), 'Preset 1 Updated');
    fireEvent.changeText(getByTestId('preset-editor-prompt'), 'Updated prompt');

    await act(async () => {
      fireEvent.press(getByTestId('preset-editor-save'));
      await Promise.resolve();
    });

    expect(mockPresetManager.updatePreset).toHaveBeenCalledWith('preset-1', {
      name: 'Preset 1 Updated',
      systemPrompt: 'Updated prompt',
    });
  });
});

