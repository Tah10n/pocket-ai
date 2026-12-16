import React from 'react';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Alert, KeyboardAvoidingView, Linking, NativeModules, Platform, StyleSheet } from 'react-native';
import { observeAndroidKeyboardInsets } from '../../src/utils/androidKeyboardInsets';
import { HuggingFaceTokenScreen } from '../../src/ui/screens/HuggingFaceTokenScreen';
import { HUGGING_FACE_TOKEN_SETTINGS_URL } from '../../src/services/ModelCatalogService';

jest.mock('../../src/utils/androidKeyboardInsets', () => ({ observeAndroidKeyboardInsets: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, left: 0, right: 0, bottom: 20 }),
}));

const mockRouter = {
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  replace: jest.fn(),
};

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
}));

jest.mock('../../src/components/ui/box', () => {
  const mockReact = require('react');
  const { View } = require('react-native');
  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('../../src/components/ui/button', () => {
  const mockReact = require('react');
  const { Pressable, Text } = require('react-native');
  return {
    Button: ({ children, onPress, disabled, ...props }: any) =>
      mockReact.createElement(Pressable, { onPress, disabled, ...props }, children),
    ButtonText: ({ children, ...props }: any) => mockReact.createElement(Text, props, children),
  };
});

jest.mock('../../src/components/ui/input', () => {
  const mockReact = require('react');
  const { TextInput, View } = require('react-native');
  return {
    Input: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    InputField: ({ ...props }: any) => mockReact.createElement(TextInput, props),
  };
});

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

jest.mock('../../src/components/ui/pressable', () => {
  const mockReact = require('react');
  const { Pressable } = require('react-native');
  return {
    Pressable: ({ children, ...props }: any) => mockReact.createElement(Pressable, props, children),
  };
});

jest.mock('../../src/components/ui/ScreenShell', () => ({
  joinClassNames: (...values: Array<string | undefined | false>) => values.filter(Boolean).join(' '),
  ScreenHeaderShell: ({ children }: any) => children,
  ScreenRoot: ({ children, avoidKeyboard }: any) => {
    const mockReact = require('react');
    const { KeyboardViewport } = require('../../src/components/ui/ModalKeyboardBoundary');
    return avoidKeyboard ? mockReact.createElement(KeyboardViewport, { surface: 'screen' }, children) : children;
  },
  ScreenContent: ({ children, ...props }: any) => {
    const mockReact = require('react');
    const { View } = require('react-native');
    return mockReact.createElement(View, props, children);
  },
  ScreenStack: ({ children }: any) => children,
  ScreenCard: ({ children }: any) => children,
  ScreenSheet: ({ children }: any) => children,
  ScreenTextField: ({ label, helperText, ...props }: any) => {
    const mockReact = require('react');
    const { TextInput, Text, View } = require('react-native');
    return mockReact.createElement(
      View,
      null,
      label ? mockReact.createElement(Text, null, label) : null,
      mockReact.createElement(TextInput, props),
      helperText ? mockReact.createElement(Text, null, helperText) : null,
    );
  },
  HeaderBackButton: ({ children, ...props }: any) => {
    const mockReact = require('react');
    const { Pressable, Text } = require('react-native');
    return mockReact.createElement(Pressable, props, children ?? mockReact.createElement(Text, null, 'back'));
  },
  HeaderActionPlaceholder: () => {
    const mockReact = require('react');
    const { View } = require('react-native');
    return mockReact.createElement(View, null);
  },
  HeaderTitleBlock: ({ title, subtitle }: any) => {
    const mockReact = require('react');
    const { Text, View } = require('react-native');
    return mockReact.createElement(
      View,
      null,
      mockReact.createElement(Text, null, title),
      subtitle ? mockReact.createElement(Text, null, subtitle) : null,
    );
  },
}));

jest.mock('../../src/components/ui/scroll-view', () => {
  const mockReact = require('react');
  const { ScrollView } = require('react-native');
  return {
    ScrollView: ({ children, ...props }: any) => mockReact.createElement(ScrollView, props, children),
  };
});

jest.mock('../../src/components/ui/text', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    Text: ({ children, ...props }: any) => mockReact.createElement(Text, props, children),
    composeTextRole: (...classNames: Array<string | undefined>) => classNames.filter(Boolean).join(' '),
  };
});

jest.mock('../../src/services/HuggingFaceTokenService', () => ({
  huggingFaceTokenService: {
    getCachedState: jest.fn(() => ({ hasToken: false, updatedAt: 0 })),
    subscribe: jest.fn(() => jest.fn()),
    refreshState: jest.fn().mockResolvedValue({ hasToken: false, updatedAt: 0 }),
    saveToken: jest.fn().mockResolvedValue(undefined),
    clearToken: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('../../src/services/ModelCatalogService', () => ({
  HUGGING_FACE_TOKEN_SETTINGS_URL: 'https://huggingface.co/settings/tokens',
}));

const { huggingFaceTokenService: mockTokenService } = require('../../src/services/HuggingFaceTokenService');

describe('HuggingFaceTokenScreen', () => {
  let openUrlSpy: jest.SpiedFunction<typeof Linking.openURL>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRouter.canGoBack.mockReturnValue(true);
    mockTokenService.getCachedState.mockReturnValue({ hasToken: false, updatedAt: 0 });
    mockTokenService.refreshState.mockResolvedValue({ hasToken: false, updatedAt: 0 });
    mockTokenService.subscribe.mockReturnValue(jest.fn());
    mockTokenService.saveToken.mockResolvedValue(undefined);
    mockTokenService.clearToken.mockResolvedValue(undefined);
    openUrlSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    openUrlSpy.mockRestore();
  });

  it('keeps the masked input mounted when the Android keyboard leaves only a short viewport', () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const bridge = Object.getOwnPropertyDescriptor(NativeModules, 'PocketKeyboardInsets');
    Object.defineProperty(NativeModules, 'PocketKeyboardInsets', { configurable: true, value: { observe: jest.fn() } });
    const screen = render(<HuggingFaceTokenScreen />);
    try {
      const boundary = screen.getByTestId('screen-keyboard-boundary');
      expect(within(boundary).getByText('settings.huggingFaceToken')).toBeTruthy();
      const field = screen.getByPlaceholderText('settings.huggingFaceTokenInputPlaceholder');
      expect(field.props.secureTextEntry).toBe(true);
      fireEvent.changeText(field, 'test-only');
      const change = jest.mocked(observeAndroidKeyboardInsets).mock.calls[0][1];
      fireEvent(boundary, 'layout', { nativeEvent: { layout: { height: 440 } } });
      act(() => change(121));
      expect(StyleSheet.flatten(boundary.props.style).paddingBottom).toBe(319);
      expect(screen.queryByText('settings.huggingFaceToken')).toBeNull();
      const form = within(screen.getByTestId('hugging-face-token-scroll'));
      expect(form.getByTestId('hugging-face-token-input')).toBe(field);
      const labels = form.getAllByText(/^(common\.(save|clear)|settings\.huggingFaceToken(Helper|EducationTitle))$/);
      expect(labels.map(node => node.props.children)).toEqual([
        'common.save', 'common.clear', 'settings.huggingFaceTokenHelper', 'settings.huggingFaceTokenEducationTitle',
      ]);
      act(() => change(null));
      expect(StyleSheet.flatten(boundary.props.style).paddingBottom).toBe(0);
      expect(screen.getByText('settings.huggingFaceToken')).toBeTruthy();
      expect(form.queryByText('common.save')).toBeNull();
      expect(screen.getByTestId('hugging-face-token-input')).toBe(field);
      expect(field.props.value).toBe('test-only');
      expect(field.props.secureTextEntry).toBe(true);
      expect(mockTokenService.saveToken).not.toHaveBeenCalled();
    } finally {
      screen.unmount();
      if (bridge) Object.defineProperty(NativeModules, 'PocketKeyboardInsets', bridge);
      else Reflect.deleteProperty(NativeModules, 'PocketKeyboardInsets');
      platform.restore();
    }
  });

  it('keeps the token form and footer inside a single padding boundary on iOS', () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'ios');
    const screen = render(<HuggingFaceTokenScreen />);
    try {
      const keyboardBoundary = screen.UNSAFE_getByType(KeyboardAvoidingView);
      expect(keyboardBoundary.props.behavior).toBe('padding');
      expect(StyleSheet.flatten(keyboardBoundary.props.style)).toMatchObject({ flex: 1 });
      expect(within(keyboardBoundary).getByText('common.save')).toBeTruthy();
    } finally {
      screen.unmount();
      platform.restore();
    }
  });

  it('keeps the token form separated from the header without offsetting the footer', () => {
    const screen = render(<HuggingFaceTokenScreen />);

    expect(screen.getByTestId('hugging-face-token-content').props.topSpacing).toBe('default');
    const screenContentNodes = screen.UNSAFE_getAllByType(require('react-native').View)
      .filter((node) => node.props.includeBottomSafeArea);
    expect(screenContentNodes).toHaveLength(1);
    expect(screenContentNodes[0].props.respectFloatingHeader).toBe(false);
  });

  it('opens the Hugging Face token settings page from the helper CTA', async () => {
    const screen = render(<HuggingFaceTokenScreen />);

    expect(screen.getByText('settings.huggingFaceTokenEducationTitle')).toBeTruthy();

    fireEvent.press(screen.getByText('settings.huggingFaceTokenGetToken'));

    await waitFor(() => {
      expect(Linking.openURL).toHaveBeenCalledWith(HUGGING_FACE_TOKEN_SETTINGS_URL);
    });
  });

  it('trims and saves the token input, then clears the draft', async () => {
    const screen = render(<HuggingFaceTokenScreen />);

    fireEvent.changeText(
      screen.getByPlaceholderText('settings.huggingFaceTokenInputPlaceholder'),
      '  hf_secret_token  ',
    );
    fireEvent.press(screen.getByText('common.save'));

    await waitFor(() => {
      expect(mockTokenService.saveToken).toHaveBeenCalledWith('hf_secret_token');
    });

    expect(screen.getByPlaceholderText('settings.huggingFaceTokenInputPlaceholder').props.value).toBe('');
  });

  it('shows an alert when saving the token fails', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockTokenService.saveToken.mockRejectedValueOnce(new Error('save failed'));

    try {
      const screen = render(<HuggingFaceTokenScreen />);

      fireEvent.changeText(
        screen.getByPlaceholderText('settings.huggingFaceTokenInputPlaceholder'),
        'hf_error_token',
      );
      fireEvent.press(screen.getByText('common.save'));

      await waitFor(() => {
        expect(alertSpy).toHaveBeenCalledWith('models.actionFailedTitle', expect.any(String));
      });
    } finally {
      consoleErrorSpy.mockRestore();
      alertSpy.mockRestore();
    }
  });

  it('clears a saved token and resets the draft', async () => {
    mockTokenService.getCachedState.mockReturnValue({ hasToken: true, updatedAt: 1 });
    mockTokenService.refreshState.mockResolvedValue({ hasToken: true, updatedAt: 1 });

    const screen = render(<HuggingFaceTokenScreen />);

    fireEvent.changeText(
      screen.getByPlaceholderText('settings.huggingFaceTokenInputPlaceholder'),
      'hf_token_to_clear',
    );
    fireEvent.press(screen.getByText('common.clear'));

    await waitFor(() => {
      expect(mockTokenService.clearToken).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByPlaceholderText('settings.huggingFaceTokenInputPlaceholder').props.value).toBe('');
  });

  it('navigates back when possible and falls back to settings when there is no back stack', () => {
    const firstScreen = render(<HuggingFaceTokenScreen />);

    fireEvent.press(firstScreen.getByLabelText('chat.headerBackAccessibilityLabel'));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);

    firstScreen.unmount();
    mockRouter.canGoBack.mockReturnValue(false);

    const secondScreen = render(<HuggingFaceTokenScreen />);
    fireEvent.press(secondScreen.getByLabelText('chat.headerBackAccessibilityLabel'));

    expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/settings');
  });

  it('shows an alert when opening token settings fails', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    openUrlSpy.mockRejectedValueOnce(new Error('browser unavailable'));

    try {
      const screen = render(<HuggingFaceTokenScreen />);

      fireEvent.press(screen.getByText('settings.huggingFaceTokenGetToken'));

      await waitFor(() => {
        expect(alertSpy).toHaveBeenCalledWith('models.actionFailedTitle', expect.any(String));
      });
    } finally {
      consoleErrorSpy.mockRestore();
      alertSpy.mockRestore();
    }
  });
});
