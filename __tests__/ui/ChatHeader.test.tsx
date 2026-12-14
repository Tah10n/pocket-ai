import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ChatHeader } from '../../src/components/ui/ChatHeader';

const reactI18nextMock = jest.requireMock('react-i18next') as {
  __setTranslationOverride: (key: string, value: string, nextLanguage?: string) => void;
  __resetTranslations: () => void;
};

const mockScreenChip = jest.fn(({ label, ...props }: any) => {
  const mockReact = require('react');
  const { Pressable, Text } = require('react-native');
  return mockReact.createElement(
    Pressable,
    {
      ...props,
      testID: props.testID ?? `screen-chip-${label}`,
    },
    mockReact.createElement(Text, { numberOfLines: 1, className: props.textClassName }, label),
  );
});

const mockHeaderActionButton = jest.fn(({ children, ...props }: any) => {
  const mockReact = require('react');
  const { Pressable } = require('react-native');
  return mockReact.createElement(Pressable, props, children);
});

jest.mock('react-native-css-interop', () => {
  const mockReact = require('react');
  return {
    createInteropElement: mockReact.createElement,
  };
});

jest.mock('../../src/components/ui/ScreenShell', () => {
  const mockReact = require('react');
  const { Pressable, Text, View } = require('react-native');
  return {
    joinClassNames: (...values: Array<string | undefined | false>) => values.filter(Boolean).join(' '),
    ScreenHeaderShell: ({ children }: any) => mockReact.createElement(View, null, children),
    ScreenChip: (props: any) => mockScreenChip(props),
    HeaderActionButton: (props: any) => mockHeaderActionButton(props),
    ScreenIconButton: (props: any) => mockReact.createElement(Pressable, props),
    HeaderActionPlaceholder: () => mockReact.createElement(View, null),
    HeaderBackButton: ({ accessibilityLabel, ...props }: any) =>
      mockReact.createElement(Pressable, { accessibilityLabel, ...props }, mockReact.createElement(Text, null, 'back')),
  };
});

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

jest.mock('@/components/ui/box', () => {
  const mockReact = require('react');
  const { View } = require('react-native');
  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('@/components/ui/text', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    Text: ({ children, ...props }: any) => mockReact.createElement(Text, props, children),
    composeTextRole: (...classNames: Array<string | undefined>) => classNames.filter(Boolean).join(' '),
  };
});

jest.mock('@/components/ui/pressable', () => {
  const mockReact = require('react');
  const { Pressable } = require('react-native');
  return {
    Pressable: ({ children, ...props }: any) => mockReact.createElement(Pressable, props, children),
  };
});

describe('ChatHeader', () => {
  beforeEach(() => {
    mockScreenChip.mockClear();
    mockHeaderActionButton.mockClear();
    reactI18nextMock.__resetTranslations();
  });

  it('truncates the model label to a single line to keep the header compact', () => {
    const modelLabel = 'Qwen3.5-4B-Claude-4.6-Opus-Reasoning-Distilled-v2-GGUF';
    const { getByText } = render(
      <ChatHeader
        title="Hi"
        presetLabel="Helpful Assistant"
        modelLabel={modelLabel}
        onOpenPresetSelector={jest.fn()}
      />,
    );

    expect(getByText(modelLabel).props.numberOfLines).toBe(1);
    expect(mockScreenChip.mock.calls[0][0]).toEqual(expect.objectContaining({
      label: 'Helpful Assistant',
      accessibilityLabel: expect.stringContaining('Helpful Assistant'),
      className: expect.stringContaining('shrink-0'),
    }));
  });

  it('exposes stable native ids for the title and model selector', () => {
    const { getByTestId } = render(
      <ChatHeader
        title="Prepared fixture"
        modelLabel="Qwen 3 4B"
        modelSelectable
        onOpenModelSelector={jest.fn()}
      />,
    );

    expect(getByTestId('chat-header-title')).toBeTruthy();
    expect(getByTestId('chat-header-model-selector').props.accessibilityLabel).toBe('Qwen 3 4B');
    expect(getByTestId('chat-header-model-selector').props.accessibilityHint).toBe('chat.modelSelector.subtitle');
  });

  it('offers an accessible move action while preserving the model and preset selectors', () => {
    const onMoveInput = jest.fn();
    const header = (inputRaised: boolean) => (
      <ChatHeader title="Chat" modelLabel="Model" presetLabel="Preset" inputRaised={inputRaised} onMoveInput={onMoveInput} />
    );
    const view = render(header(false));
    const button = view.getByTestId('chat-move-input');
    expect(button.props.accessibilityLabel).toBe('chat.raiseInput');
    expect(button.props.leadingIconName).toBe('keyboard-arrow-up');
    expect(view.getByText('Model')).toBeTruthy();
    expect(view.getByText('Preset')).toBeTruthy();
    fireEvent.press(button);
    expect(onMoveInput).toHaveBeenCalledTimes(1);
    view.rerender(header(true));
    expect(view.getByTestId('chat-move-input').props.accessibilityLabel).toBe('chat.lowerInput');
    expect(view.getByTestId('chat-move-input').props.leadingIconName).toBe('keyboard-arrow-down');
    view.rerender(<ChatHeader title="Chat" />);
    expect(view.queryByTestId('chat-move-input')).toBeNull();
  });

  it('announces the actions menu and offers a close button only while expanded', () => {
    const onToggleActions = jest.fn();
    const header = (expanded: boolean) => (
      <ChatHeader title="Chat" onToggleActions={onToggleActions} actionsExpanded={expanded} />
    );
    const view = render(header(false));
    const toggle = view.getByTestId('chat-header-actions');
    expect(toggle.props.iconName).toBe('more-horiz');
    expect(toggle.props.accessibilityLabel).toBe('chat.actions.menu');
    expect(toggle.props.accessibilityHint).toBe('chat.actions.menuHint');
    expect(toggle.props.accessibilityState.expanded).toBe(false);
    fireEvent.press(toggle);
    expect(onToggleActions).toHaveBeenCalledTimes(1);
    view.rerender(header(true));
    expect(view.getByTestId('chat-header-actions').props.accessibilityState.expanded).toBe(true);
    expect(view.getByTestId('chat-header-actions').props.iconName).toBe('close');
    view.rerender(<ChatHeader title="Comparison" />);
    expect(view.queryByTestId('chat-header-actions')).toBeNull();
  });

  it('keeps preset and model pills on one row without stretching them evenly', () => {
    const modelLabel = 'Qwen 3 4B';
    const presetLabel = 'Helpful Assistant';
    const { getByTestId } = render(
      <ChatHeader
        title="Hi"
        presetLabel={presetLabel}
        modelLabel={modelLabel}
        onOpenPresetSelector={jest.fn()}
      />,
    );

    expect(getByTestId('chat-header-pill-row').props.className).not.toContain('flex-wrap');
    expect(getByTestId(`screen-chip-${presetLabel}`).props.className).not.toContain('flex-1');
    expect(getByTestId('chat-header-model-selector').props.className).not.toContain('flex-1');
    expect(getByTestId(`screen-chip-${presetLabel}`).props.textClassName).toBeUndefined();
    expect(getByTestId('chat-header-model-selector').props.textClassName).toBeUndefined();
  });

  it('supports a selectable preview state for the model chip without forcing a tap handler', () => {
    const modelLabel = 'Qwen 3 4B';
    const { getByTestId } = render(
      <ChatHeader
        title="Hi"
        modelLabel={modelLabel}
        modelSelectable
      />,
    );

    expect(getByTestId('chat-header-model-selector').props.trailingIconName).toBe('keyboard-arrow-down');
    expect(getByTestId('chat-header-model-selector').props.onPress).toBeUndefined();
  });

  it('renders the unavailable model chip with warning presentation', () => {
    const modelLabel = 'chat.modelUnavailable';
    const { getByTestId } = render(
      <ChatHeader
        title="Hi"
        modelLabel={modelLabel}
      />,
    );

    expect(getByTestId('chat-header-model-selector').props.tone).toBe('warning');
    expect(getByTestId('chat-header-model-selector').props.leadingIconName).toBe('warning');
    expect(getByTestId('chat-header-model-selector').props.textClassName).toBeUndefined();
  });

  it.each([
    ['neutral', 'tertiary'],
    ['accent', 'statusAccent'],
    ['warning', 'statusWarning'],
  ] as const)('renders %s status styling', (tone, expectedColorRole) => {
    const { getByText } = render(
      <ChatHeader
        title="Hi"
        statusLabel="Ready"
        statusTone={tone}
      />,
    );

    expect(getByText('Ready').props.colorRole).toBe(expectedColorRole);
  });

  it('shows status without pill row when only a status is provided', () => {
    const { getByText, queryByTestId } = render(
      <ChatHeader
        title="Hi"
        statusLabel="Ready"
      />,
    );

    expect(getByText('Ready')).toBeTruthy();
    expect(queryByTestId('chat-header-pill-row')).toBeNull();
  });

  it('omits the pills and status section entirely when nothing supplemental is provided', () => {
    const { queryByTestId, queryByText } = render(
      <ChatHeader title="Hi" />,
    );

    expect(queryByTestId('chat-header-pill-row')).toBeNull();
    expect(queryByText('Ready')).toBeNull();
  });

  it('renders only the preset pill when no model label is provided', () => {
    const { getByTestId, queryByTestId } = render(
      <ChatHeader
        title="Hi"
        presetLabel="Helpful Assistant"
        onOpenPresetSelector={jest.fn()}
      />,
    );

    expect(getByTestId('screen-chip-Helpful Assistant')).toBeTruthy();
    expect(queryByTestId('screen-chip-Qwen 3 4B')).toBeNull();
  });

  it('renders the model controls action only when a handler is provided', () => {
    const { rerender } = render(
      <ChatHeader
        title="Hi"
        onOpenModelControls={jest.fn()}
      />,
    );

    expect(mockHeaderActionButton.mock.calls.some(
      ([props]) => (
        props.accessibilityLabel === 'chat.headerModelControlsAccessibilityLabel'
        && props.testID === 'chat-header-model-controls'
      ),
    )).toBe(true);

    mockHeaderActionButton.mockClear();

    rerender(
      <ChatHeader title="Hi" />,
    );

    expect(mockHeaderActionButton.mock.calls.some(
      ([props]) => props.accessibilityLabel === 'chat.headerModelControlsAccessibilityLabel',
    )).toBe(false);
  });

  it('applies disabled states to the available header actions', () => {
    render(
      <ChatHeader
        title="Hi"
        presetLabel="Helpful Assistant"
        modelLabel="Qwen 3 4B"
        onStartNewChat={jest.fn()}
        canStartNewChat={false}
        onOpenPresetSelector={jest.fn()}
        canOpenPresetSelector={false}
        onOpenModelSelector={jest.fn()}
        canOpenModelSelector={false}
        onOpenModelControls={jest.fn()}
        canOpenModelControls={false}
      />,
    );

    const newChatButtonProps = mockHeaderActionButton.mock.calls.find(
      ([props]) => props.accessibilityLabel === 'chat.headerNewChatAccessibilityLabel',
    )?.[0];
    const modelControlsButtonProps = mockHeaderActionButton.mock.calls.find(
      ([props]) => props.accessibilityLabel === 'chat.headerModelControlsAccessibilityLabel',
    )?.[0];
    const presetChipProps = mockScreenChip.mock.calls.find(
      ([props]) => props.label === 'Helpful Assistant',
    )?.[0];
    const modelChipProps = mockScreenChip.mock.calls.find(
      ([props]) => props.label === 'Qwen 3 4B',
    )?.[0];

    expect(newChatButtonProps?.disabled).toBe(true);
    expect(modelControlsButtonProps?.disabled).toBe(true);
    expect(presetChipProps?.disabled).toBe(true);
    expect(modelChipProps?.disabled).toBe(true);
  });

  it('hides the new chat action when no handler is provided', () => {
    render(
      <ChatHeader title="Hi" />,
    );

    expect(mockHeaderActionButton.mock.calls.some(
      ([props]) => props.accessibilityLabel === 'chat.headerNewChatAccessibilityLabel',
    )).toBe(false);
  });
});
