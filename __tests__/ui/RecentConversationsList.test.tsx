import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import en from '../../src/i18n/locales/en.json';
import ru from '../../src/i18n/locales/ru.json';
import { RecentConversationsList } from '../../src/components/ui/RecentConversationsList';
import { useChatStore } from '../../src/store/chatStore';
import { ChatThread, GenerationParamsSnapshot } from '../../src/types/chat';

jest.mock('@shopify/flash-list', () => {
  const mockReact = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');

  return {
    FlashList: ({ data, renderItem, keyExtractor, ItemSeparatorComponent }: any) =>
      mockReact.createElement(
        View,
        null,
        data.map((item: any, index: number) =>
          mockReact.createElement(
            mockReact.Fragment,
            { key: keyExtractor ? keyExtractor(item, index) : index },
            renderItem({ item, index }),
            index < data.length - 1 && ItemSeparatorComponent
              ? mockReact.createElement(ItemSeparatorComponent)
              : null,
          ),
        ),
      ),
  };
});

jest.mock('../../src/store/chatStore', () => ({
  useChatStore: jest.fn(),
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

const mockUseChatStore = useChatStore as jest.MockedFunction<typeof useChatStore>;

function createGenerationParamsSnapshot(
  overrides: Partial<GenerationParamsSnapshot> = {},
): GenerationParamsSnapshot {
  return {
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    minP: 0.05,
    repetitionPenalty: 1,
    maxTokens: 1024,
    seed: null,
    ...overrides,
  };
}

function createThread(index: number, updatedAt: number): ChatThread {
  return {
    id: `thread-${index}`,
    title: `Conversation ${index}`,
    modelId: `openai/model-${index}`,
    presetId: null,
    presetSnapshot: {
      id: null,
      name: 'Default',
      systemPrompt: '',
    },
    paramsSnapshot: createGenerationParamsSnapshot({ maxTokens: 512 }),
    messages: [
      {
        id: `message-${index}`,
        role: 'user',
        content: `Message ${index}`,
        createdAt: updatedAt,
        state: 'complete',
      },
    ],
    createdAt: updatedAt,
    updatedAt,
    status: 'idle',
  };
}

describe('RecentConversationsList', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('refreshes the time label after changing language without replacing the conversation index', () => {
    const translations = jest.requireMock('react-i18next');
    const thread = createThread(1, Date.now() - 12 * 60_000);
    const threads = { [thread.id]: thread };
    mockUseChatStore.mockImplementation((selector: any) => selector({ threads }));
    try {
      translations.__setTranslationOverride('conversations.updated.minutes', en.conversations.updated.minutes, 'en');
      translations.__setTranslationOverride('conversations.updated.minutes', ru.conversations.updated.minutes, 'ru');
      const { getByText, queryByText, rerender } = render(<RecentConversationsList />);
      expect(getByText('12 min ago')).toBeTruthy();
      translations.__setMockLanguage('ru');
      rerender(<RecentConversationsList />);
      expect(getByText('12 мин назад')).toBeTruthy();
      expect(queryByText('12 min ago')).toBeNull();
    } finally {
      translations.__resetTranslations();
    }
  });

  it('refreshes each visible time at its own boundary and stops while the list is hidden', () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const navigation = jest.requireMock('@react-navigation/native');
    try {
      const thread = createThread(1, Date.now());
      const earlier = createThread(2, Date.now() - 59_000);
      const threads = { [thread.id]: thread, [earlier.id]: earlier };
      mockUseChatStore.mockImplementation((selector: any) => selector({ threads }));
      const baseline = jest.getTimerCount();
      const { getAllByText, getByText, rerender, unmount } = render(<RecentConversationsList />);
      expect(getAllByText('conversations.updated.now')).toHaveLength(2);
      act(() => { jest.advanceTimersByTime(1000); });
      expect(getByText('conversations.updated.now')).toBeTruthy();
      expect(getByText('conversations.updated.minutes')).toBeTruthy();
      navigation.__setIsFocused(false);
      rerender(<RecentConversationsList />);
      expect(jest.getTimerCount()).toBe(baseline);
      act(() => { jest.advanceTimersByTime(60_000); });
      navigation.__setIsFocused(true);
      rerender(<RecentConversationsList />);
      expect(getAllByText('conversations.updated.minutes')).toHaveLength(2);
      unmount();
      expect(jest.getTimerCount()).toBe(baseline);
    } finally {
      navigation.__setIsFocused(true);
      jest.useRealTimers();
    }
  });

  it('keeps a long model name on one line without displacing the timestamp', () => {
    const thread = { ...createThread(1, Date.now()), modelId: 'org/Qwen3-Long-model-with-configuration-Q4_K_M' };
    const threads = { [thread.id]: thread };
    mockUseChatStore.mockImplementation((selector: any) => selector({ threads }));
    const { getByText } = render(<RecentConversationsList />);
    expect(getByText('Qwen3-Long-model-with-configuration-Q4_K_M').props)
      .toMatchObject({ numberOfLines: 1, ellipsizeMode: 'middle' });
    expect(getByText('conversations.updated.now')).toBeTruthy();
  });

  it('renders only the recent slice and shows the manage button next to the section title', () => {
    const threads = Object.fromEntries(
      Array.from({ length: 6 }, (_, index) => {
        const thread = createThread(index + 1, 1_000_000 - index * 60_000);
        return [thread.id, thread];
      }),
    );

    mockUseChatStore.mockImplementation((selector: any) =>
      selector({
        threads,
      }),
    );

    const { getByText, queryByText } = render(<RecentConversationsList onViewAllConversations={jest.fn()} />);

    expect(getByText('Conversation 1')).toBeTruthy();
    expect(getByText('Conversation 2')).toBeTruthy();
    expect(getByText('Conversation 3')).toBeTruthy();
    expect(getByText('Conversation 4')).toBeTruthy();
    expect(getByText('Conversation 5')).toBeTruthy();
    expect(queryByText('Conversation 6')).toBeNull();
    expect(getByText('common.manage')).toBeTruthy();
  });

  it('keeps the manage button available even when every conversation already fits in the preview', () => {
    const thread = createThread(1, 1_000_000);
    const onViewAllConversations = jest.fn();

    mockUseChatStore.mockImplementation((selector: any) =>
      selector({
        threads: {
          [thread.id]: thread,
        },
      }),
    );

    const { getByTestId } = render(
      <RecentConversationsList onViewAllConversations={onViewAllConversations} />,
    );

    fireEvent.press(getByTestId('manage-conversations-button'));

    expect(onViewAllConversations).toHaveBeenCalledTimes(1);
  });

  it('renders the empty state when there is nothing to show and no manage handler is provided', () => {
    mockUseChatStore.mockImplementation((selector: any) =>
      selector({
        threads: {},
      }),
    );

    const { getByText, queryByTestId } = render(<RecentConversationsList />);

    expect(getByText('home.noConversationsTitle')).toBeTruthy();
    expect(getByText('home.noConversationsDescription')).toBeTruthy();
    expect(queryByTestId('manage-conversations-button')).toBeNull();
  });

  it('opens and deletes conversations through the row action callbacks', () => {
    const thread = createThread(1, 1_000_000);
    const onOpenConversation = jest.fn();
    const onDeleteConversation = jest.fn();

    mockUseChatStore.mockImplementation((selector: any) =>
      selector({
        threads: {
          [thread.id]: thread,
        },
      }),
    );

    const { getByTestId } = render(
      <RecentConversationsList
        onOpenConversation={onOpenConversation}
        onDeleteConversation={onDeleteConversation}
      />,
    );

    fireEvent.press(getByTestId('recent-conversation-thread-1'));
    fireEvent.press(getByTestId('delete-conversation-thread-1'));

    expect(onOpenConversation).toHaveBeenCalledWith(expect.objectContaining({
      id: 'thread-1',
      title: 'Conversation 1',
    }));
    expect(onDeleteConversation).toHaveBeenCalledWith(expect.objectContaining({
      id: 'thread-1',
      title: 'Conversation 1',
    }));
  });
});

