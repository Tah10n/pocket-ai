import React from 'react';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Keyboard, Modal, Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as keyboardViewport from '../../src/components/ui/ModalKeyboardBoundary';
import { ConversationsScreen } from '../../src/ui/screens/ConversationsScreen';
import { useChatSession } from '../../src/hooks/useChatSession';
import { useConversationIndex } from '../../src/hooks/useConversationIndex';
import { notificationService } from '../../src/services/NotificationService';
import { documentSessionContextCache } from '../../src/services/DocumentSessionContextCache';
import { getSettings, updateSettings } from '../../src/services/SettingsStore';
import { useChatStore } from '../../src/store/chatStore';
import ru from '../../src/i18n/locales/ru.json';

const mockScrollToOffset = jest.fn();
const mockRouterPush = jest.fn();
const mockRouterReplace = jest.fn();
const mockRouterBack = jest.fn();
let pruneExpiredThreadsSpy: jest.SpyInstance | null = null;
let dismissInferenceNotificationSpy: jest.SpyInstance | null = null;
let clearDocumentSessionsSpy: jest.SpyInstance | null = null;

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockRouterPush,
    replace: mockRouterReplace,
    back: mockRouterBack,
    canGoBack: () => true,
  }),
}));

jest.mock('@shopify/flash-list', () => {
  const mockReact = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');

  return {
    FlashList: mockReact.forwardRef(function MockFlashList({
      data, renderItem, keyExtractor, ItemSeparatorComponent, ListHeaderComponent, ListEmptyComponent, testID,
    }: any, ref: any) {
      mockReact.useImperativeHandle(ref, () => ({ scrollToOffset: mockScrollToOffset }), []);
      return mockReact.createElement(
        View,
        { testID },
        ListHeaderComponent,
        data.length > 0
          ? data.map((item: any, index: number) =>
              mockReact.createElement(
                mockReact.Fragment,
                { key: keyExtractor ? keyExtractor(item, index) : index },
                renderItem({ item, index }),
                index < data.length - 1 && ItemSeparatorComponent
                  ? mockReact.createElement(ItemSeparatorComponent)
                  : null,
              ),
            )
          : ListEmptyComponent,
      );
    }),
  };
});

jest.mock('../../src/hooks/useChatSession', () => ({
  useChatSession: jest.fn(),
}));

jest.mock('../../src/hooks/useConversationIndex', () => ({
  useConversationIndex: jest.fn(),
}));

jest.mock('../../src/services/SettingsStore', () => ({
  getSettings: jest.fn(),
  subscribeSettings: jest.fn(() => jest.fn()),
  updateSettings: jest.fn(),
}));

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');

  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

jest.mock('@/components/ui/box', () => {
  const mockReact = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');

  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('@/components/ui/text', () => {
  const mockReact = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');

  return {
    Text: ({ children, ...props }: any) => mockReact.createElement(Text, props, children),
    composeTextRole: (_role: string, className = '') => className,
  };
});

jest.mock('@/components/ui/pressable', () => {
  const mockReact = jest.requireActual('react');
  const { Pressable } = jest.requireActual('react-native');

  return {
    Pressable: ({ children, ...props }: any) => mockReact.createElement(Pressable, props, children),
  };
});

jest.mock('@/components/ui/input', () => {
  const mockReact = jest.requireActual('react');
  const { View, TextInput } = jest.requireActual('react-native');

  return {
    Input: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    InputField: (props: any) => mockReact.createElement(TextInput, props),
  };
});

const mockGetSettings = getSettings as jest.MockedFunction<typeof getSettings>;
const mockUpdateSettings = updateSettings as jest.MockedFunction<typeof updateSettings>;
const mockUseChatSession = useChatSession as jest.MockedFunction<typeof useChatSession>;
const mockUseConversationIndex = useConversationIndex as jest.MockedFunction<typeof useConversationIndex>;

type ChatSessionState = ReturnType<typeof useChatSession>;

function createMockChatSession(overrides: Partial<ChatSessionState> = {}): ChatSessionState {
  return {
    activeThread: null,
    messages: [],
    messageListRevision: 0,
    isGenerating: false,
    isStoppingGeneration: false,
    isPreparingDocuments: false,
    hasPendingDocumentPreparation: () => false,
    shouldOfferSummary: false,
    truncatedMessageCount: 0,
    appendUserMessage: jest.fn(),
    deleteMessage: jest.fn(),
    deleteThread: jest.fn(),
    renameThread: jest.fn(),
    openThread: jest.fn(),
    stopGeneration: jest.fn(),
    regenerateFromUserMessage: jest.fn(),
    regenerateLastResponse: jest.fn(),
    createSummaryPlaceholder: jest.fn(),
    startNewChat: jest.fn(),
    ...overrides,
  };
}

describe('ConversationsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRouterPush.mockReset();
    mockRouterReplace.mockReset();
    mockRouterBack.mockReset();

    useChatStore.setState({ threads: {}, activeThreadId: null });
    pruneExpiredThreadsSpy?.mockRestore();
    pruneExpiredThreadsSpy = jest
      .spyOn(useChatStore.getState(), 'pruneExpiredThreads')
      .mockReturnValue({ count: 0, threadIds: [] });
    dismissInferenceNotificationSpy?.mockRestore();
    dismissInferenceNotificationSpy = jest
      .spyOn(notificationService, 'dismissInferenceNotificationForThread')
      .mockResolvedValue(undefined);
    clearDocumentSessionsSpy?.mockRestore();
    clearDocumentSessionsSpy = jest
      .spyOn(documentSessionContextCache, 'clearThreads')
      .mockResolvedValue(undefined);
    mockGetSettings.mockReturnValue({
      chatRetentionDays: 90,
    } as any);
    mockUseConversationIndex.mockReturnValue([]);
    mockUseChatSession.mockReturnValue(createMockChatSession());
  });

  it('wraps conversations content in a blur target for modal sheets', () => {
    const { getByTestId } = render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ConversationsScreen />
      </SafeAreaProvider>,
    );

    expect(getByTestId('conversations-content-blur-target')).toBeTruthy();
  });

  it('localizes the relative time in saved conversations', () => {
    const translations = jest.requireMock('react-i18next');
    mockUseConversationIndex.mockReturnValue([{
      id: 'thread-time', title: 'Schedule', updatedAt: Date.now() - 3 * 60 * 60_000,
      modelId: 'author/model-a', presetId: null, messageCount: 1,
    }]);
    try {
      translations.__setMockLanguage('ru');
      translations.__setTranslationOverride('conversations.updated.hours', ru.conversations.updated.hours, 'ru');
      const { getByText } = render(
        <SafeAreaProvider initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}>
          <ConversationsScreen />
        </SafeAreaProvider>,
      );
      expect(getByText(/3 ч назад/)).toBeTruthy();
    } finally {
      translations.__resetTranslations();
    }
  });

  it('filters conversations and saves a renamed title', () => {
    const renameThread = jest.fn();

    mockUseConversationIndex.mockReturnValue([
        {
          id: 'thread-1',
          title: 'Shopping ideas',
          updatedAt: 1_000_000,
          modelId: 'author/model-a',
          presetId: null,
          messageCount: 3,
          lastMessagePreview: 'Groceries and meal prep',
        },
        {
          id: 'thread-2',
          title: 'Sprint retro notes',
          updatedAt: 900_000,
          modelId: 'author/model-b',
          presetId: null,
          messageCount: 5,
          lastMessagePreview: 'Action items for next week',
        },
      ] as any);
    mockUseChatSession.mockReturnValue(createMockChatSession({ renameThread }));

    const { getByTestId, getByText, queryByText, UNSAFE_getByType } = render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ConversationsScreen />
      </SafeAreaProvider>,
    );

    fireEvent.changeText(getByTestId('conversation-search-input'), 'sprint');

    expect(getByText('Sprint retro notes')).toBeTruthy();
    expect(queryByText('Shopping ideas')).toBeNull();

    fireEvent.press(getByTestId('rename-conversation-thread-2'));
    const sheet = getByTestId('rename-conversation-scroll');
    expect(sheet.props.keyboardShouldPersistTaps).toBe('handled');
    expect(within(sheet).getByTestId('save-rename-thread-2')).toBeTruthy();
    fireEvent.changeText(within(sheet).getByTestId('rename-input-thread-2'), 'Renamed Retro');
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    try {
      fireEvent(UNSAFE_getByType(Modal), 'requestClose', {});
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(getByTestId('rename-input-thread-2').props.value).toBe('Renamed Retro');
      expect(renameThread).not.toHaveBeenCalled();
    } finally {
      platform.restore();
      visible.mockRestore();
      dismiss.mockRestore();
    }
    fireEvent.press(getByTestId('save-rename-thread-2'));

    expect(renameThread).toHaveBeenCalledWith('thread-2', 'Renamed Retro');
  });

  it('updates chat retention and dismisses every pruned thread notification', async () => {
    pruneExpiredThreadsSpy?.mockReturnValue({
      count: 2,
      threadIds: ['thread-expired-1', 'thread-expired-2'],
    });
    const { getByTestId } = render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ConversationsScreen />
      </SafeAreaProvider>,
    );

    fireEvent.press(getByTestId('retention-toggle'));
    fireEvent.press(getByTestId('retention-option-forever'));

    expect(mockUpdateSettings).toHaveBeenCalledWith({ chatRetentionDays: null });
    expect(pruneExpiredThreadsSpy).toHaveBeenCalledWith(null);
    await waitFor(() => {
      expect(clearDocumentSessionsSpy).toHaveBeenCalledWith([
        'thread-expired-1',
        'thread-expired-2',
      ]);
      expect(dismissInferenceNotificationSpy).toHaveBeenCalledTimes(2);
    });
    expect(dismissInferenceNotificationSpy).toHaveBeenNthCalledWith(1, 'thread-expired-1');
    expect(dismissInferenceNotificationSpy).toHaveBeenNthCalledWith(2, 'thread-expired-2');
  });

  it('does not dismiss any notification when retention removes no threads', async () => {
    const { getByTestId } = render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ConversationsScreen />
      </SafeAreaProvider>,
    );

    fireEvent.press(getByTestId('retention-toggle'));
    fireEvent.press(getByTestId('retention-option-forever'));
    await Promise.resolve();

    expect(pruneExpiredThreadsSpy).toHaveBeenCalledWith(null);
    expect(dismissInferenceNotificationSpy).not.toHaveBeenCalled();
  });

  it('keeps chat retention collapsed until the user expands it', () => {
    const { getByTestId, queryByTestId } = render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ConversationsScreen />
      </SafeAreaProvider>,
    );

    expect(queryByTestId('retention-option-forever')).toBeNull();

    fireEvent.press(getByTestId('retention-toggle'));

    const list = within(getByTestId('conversations-list'));
    expect(list.getByTestId('retention-option-forever')).toBeTruthy();
    expect(list.getByTestId('retention-option-365')).toBeTruthy();
    mockScrollToOffset.mockClear();
    fireEvent.changeText(getByTestId('conversation-search-input'), 'sprint');
    expect(queryByTestId('retention-toggle')).toBeNull();
    expect(mockScrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
    mockScrollToOffset.mockClear();
    fireEvent.changeText(getByTestId('conversation-search-input'), 'notes');
    expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
    mockScrollToOffset.mockClear();
    fireEvent.changeText(getByTestId('conversation-search-input'), '');
    expect(mockScrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
    expect(list.getByTestId('retention-toggle')).toBeTruthy();
    expect(queryByTestId('retention-option-365')).toBeNull();
  });

  it('keeps search mounted above the keyboard with room for results in a short viewport', () => {
    const short = jest.spyOn(keyboardViewport, 'useShortKeyboardViewport').mockReturnValue(false);
    const screen = () => (
      <SafeAreaProvider initialMetrics={{
        frame: { x: 0, y: 0, width: 360, height: 440 },
        insets: { top: 24, left: 0, right: 0, bottom: 20 },
      }}>
        <ConversationsScreen />
      </SafeAreaProvider>
    );
    try {
      const view = render(screen());
      const input = view.getByTestId('conversation-search-input');
      expect(view.getByTestId('screen-keyboard-boundary')).toBeTruthy();
      expect(view.getByTestId('conversations-header')).toBeTruthy();
      short.mockReturnValue(true);
      view.rerender(screen());
      expect(view.queryByTestId('conversations-header')).toBeNull();
      expect(view.queryByTestId('retention-toggle')).toBeNull();
      expect(view.getByTestId('conversation-search-input')).toBe(input);
      fireEvent.changeText(input, 'test');
      short.mockReturnValue(false);
      view.rerender(screen());
      expect(view.getByTestId('conversations-header')).toBeTruthy();
      expect(view.getByTestId('conversation-search-input').props.value).toBe('test');
    } finally {
      short.mockRestore();
    }
  });

  it('pushes chat so the conversations screen stays in the navigation stack', () => {
    const openThread = jest.fn();
    const startNewChat = jest.fn();

    mockUseConversationIndex.mockReturnValue([
        {
          id: 'thread-1',
          title: 'Shopping ideas',
          updatedAt: 1_000_000,
          modelId: 'author/model-a',
          presetId: null,
          messageCount: 3,
          lastMessagePreview: 'Groceries and meal prep',
        },
      ] as any);
    mockUseChatSession.mockReturnValue(createMockChatSession({ openThread, startNewChat }));

    const { getByTestId } = render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ConversationsScreen />
      </SafeAreaProvider>,
    );

    fireEvent.press(getByTestId('conversation-row-thread-1'));
    fireEvent.press(getByTestId('start-new-chat'));

    expect(openThread).toHaveBeenCalledWith('thread-1');
    expect(startNewChat).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).toHaveBeenNthCalledWith(1, '/(tabs)/chat');
    expect(mockRouterPush).toHaveBeenNthCalledWith(2, '/(tabs)/chat');
  });
});
