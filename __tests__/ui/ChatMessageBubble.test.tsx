import en from '../../src/i18n/locales/en.json';
import ru from '../../src/i18n/locales/ru.json';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import { ChatMessageBubble } from '../../src/components/ui/ChatMessageBubble';
import { StaticThemeProvider } from '../../src/providers/ThemeProvider';
import { copiedImageAttachment, secondCopiedImageAttachment } from '../fixtures/chatImageAttachmentFixtures';
import { MaterialEnvironmentProvider } from '../../src/design-system/materials/MaterialEnvironmentProvider';
import { createMaterialEnvironment } from '../../src/design-system/materials/environment';
import type { ChatAttachment } from '../../src/types/attachments';

const reactI18nextMock = jest.requireMock('react-i18next') as {
  __setTranslationOverride: (key: string, value: string, nextLanguage?: string) => void;
  __resetTranslations: () => void;
  __setMockLanguage: (language: string) => void;
};

jest.mock('react-native-css-interop', () => {
  const mockReact = require('react');
  return {
    createInteropElement: mockReact.createElement,
  };
});

jest.mock('../../src/components/ui/MarkdownRenderer', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    MarkdownRenderer: ({ content, selectable }: any) => mockReact.createElement(
      Text,
      {
        testID: 'markdown-renderer',
        selectableProp: selectable,
      },
      content,
    ),
  };
});

jest.mock('../../src/components/ui/StreamingCursor', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    StreamingCursor: ({ reduceMotion }: { reduceMotion?: boolean }) => mockReact.createElement(
      Text,
      { testID: 'streaming-cursor', reduceMotion },
      '|',
    ),
  };
});

jest.mock('../../src/components/ui/ThinkingPulse', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    ThinkingPulse: ({ reduceMotion }: { reduceMotion?: boolean }) => mockReact.createElement(
      Text,
      { testID: 'thinking-pulse', reduceMotion },
      'pulse',
    ),
  };
});

jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    MaterialSymbols: ({ name, colorRole }: any) => mockReact.createElement(Text, { colorRole }, name),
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
    composeTextRole: (_role: string, className = '') => className,
  };
});

jest.mock('@/components/ui/pressable', () => {
  const mockReact = require('react');
  const { Pressable } = require('react-native');
  return {
    Pressable: ({ children, ...props }: any) => mockReact.createElement(Pressable, props, children),
  };
});

describe('ChatMessageBubble', () => {
  it('offers speech only for completed assistant content and refreshes the memoized action', () => {
    const first = jest.fn(), second = jest.fn();
    const view = render(<ChatMessageBubble id="speech" isUser={false} content="Visible answer."
      messageState="complete" canSpeak onSpeak={first} />);
    fireEvent.press(view.getByTestId('speak-message-speech'));
    expect(first).toHaveBeenCalledWith('speech');
    view.rerender(<ChatMessageBubble id="speech" isUser={false} content="Visible answer."
      messageState="complete" canSpeak onSpeak={second} />);
    fireEvent.press(view.getByTestId('speak-message-speech'));
    expect(second).toHaveBeenCalledWith('speech');
    view.rerender(<ChatMessageBubble id="speech" isUser={false} content="Visible answer."
      messageState="stopped" canSpeak onSpeak={second} />);
    expect(view.queryByTestId('speak-message-speech')).toBeNull();
    view.rerender(<ChatMessageBubble id="speech" isUser content="Visible answer."
      messageState="complete" canSpeak onSpeak={second} />);
    expect(view.queryByTestId('speak-message-speech')).toBeNull();
  });

  it.each(['<think>\n\n</think>\n\n', '<think>private reasoning</think>Visible plan', '<|im_start|>assistant\nVisible plan'])(
    'hides intermediate tool-round text while preserving canonical content %s', content => {
      const toolRun = { id: 'r', threadId: 't', settings: { enabled: true, allowedTools: ['calculate' as const] },
        phase: 'final' as const, status: 'completed' as const,
        rounds: [{ index: 0, content, calls: [{ id: 'c', name: 'calculate', arguments: '{"expression":"17+25"}',
          status: 'completed' as const, result: '{"value":42}' }] }],
      };
      const view = render(<ChatMessageBubble id="tool-presentation" isUser={false} content="The result is 42." toolRun={toolRun} />);
      fireEvent.press(view.getByTestId('tool-run-toggle-tool-presentation'));
      expect(view.queryByText(/<think>|private reasoning|<\|im_start\|>|Visible plan/)).toBeNull();
      expect(view.getByText('{"expression":"17+25"}')).toBeTruthy();
      expect(view.getByText(/calculate/)).toBeTruthy();
      expect(view.getByText('{"value":42}')).toBeTruthy();
      expect(toolRun.rounds[0].content).toBe(content);
    });

  it('hides an empty completed tool run after showing its running preparation state', () => {
    const toolRun = { id: 'r', threadId: 't', settings: { enabled: true, allowedTools: ['calculate' as const] },
      phase: 'tools' as const, status: 'running' as const, rounds: [],
    };
    const view = render(<ChatMessageBubble id="no-calls" isUser={false} content="" toolRun={toolRun} />);
    expect(view.getByTestId('tool-run-toggle-no-calls')).toBeTruthy();
    view.rerender(<ChatMessageBubble id="no-calls" isUser={false} content="An ordinary answer."
      toolRun={{ ...toolRun, status: 'completed' }} />);
    expect(view.queryByTestId('tool-run-toggle-no-calls')).toBeNull();
    expect(view.getByTestId('markdown-renderer')).toBeTruthy();
  });

  it('keeps requested tool work distinct from executed work and updates the collapsed run', () => {
    const toolRun = { id: 'r', threadId: 't', settings: { enabled: true, allowedTools: ['calculate' as const] },
      phase: 'tools' as const, status: 'running' as const,
      rounds: [{ index: 0, content: '', calls: [{ id: 'c', name: 'calculate', arguments: '{"expression":"2+2"}', status: 'proposed' as const }] }],
    };
    const view = render(<ChatMessageBubble id="tools" isUser={false} content="" toolRun={toolRun} />);
    expect(view.queryByTestId('tool-call-c')).toBeNull();
    fireEvent.press(view.getByTestId('tool-run-toggle-tools'));
    expect(view.getByText(/chat.tools.status.proposed/)).toBeTruthy();
    view.rerender(<ChatMessageBubble id="tools" isUser={false} content="" toolRun={{ ...toolRun,
      rounds: [{ ...toolRun.rounds[0], calls: [{ ...toolRun.rounds[0].calls[0], status: 'completed', result: '{"value":4}' }] }],
    }} />);
    expect(view.getByText(/chat.tools.status.completed/)).toBeTruthy();
    expect(view.getByText('{"value":4}')).toBeTruthy();
    expect(view.queryByTestId('markdown-renderer')).toBeNull();
  });

  it('displays and copies exact JSON without stripping literal thinking tags or whitespace', async () => {
    const raw = '  {"value":"<think>literal</think>", "ok": true}\n';
    const view = render(<ChatMessageBubble id="json-exact" isUser={false} content={raw}
      thoughtContent="Separate reasoning" structuredOutput={{ mode: 'json_schema', status: 'valid' }} />);
    expect(view.getByTestId('structured-output-content-json-exact').props.children).toBe(raw);
    expect(view.getByTestId('structured-output-content-json-exact').props.selectable).toBe(true);
    expect(view.queryByTestId('markdown-renderer')).toBeNull();
    expect(view.getByTestId('structured-output-status-json-exact').props.children).toBe('structuredOutput.valid');
    fireEvent.press(view.getByTestId('copy-message-json-exact'));
    await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith(raw));
  });

  it('renders incomplete streaming JSON and never presents it as validated', () => {
    const view = render(<ChatMessageBubble id="json-stream" isUser={false} content={'{"value":'} isStreaming
      structuredOutput={{ mode: 'json_object', status: 'valid' }} />);
    expect(view.getByTestId('structured-output-status-json-stream').props.children).toBe('structuredOutput.streaming');
    expect(view.getByTestId('structured-output-content-json-stream').props.children).toBe('{"value":');
    expect(view.queryByTestId('copy-message-json-stream')).toBeNull();
    view.rerender(<ChatMessageBubble id="json-stream" isUser={false} content={'{"value":'} messageState="stopped"
      structuredOutput={{ mode: 'json_object', status: 'incomplete', error: 'interrupted' }} />);
    expect(view.getByTestId('structured-output-status-json-stream').props.children).toBe('structuredOutput.incomplete');
    expect(view.getByTestId('copy-message-json-stream')).toBeTruthy();
  });

  it.each([undefined, 'Separate reasoning'])('preserves literal GBNF content and exact copy with explicit thought=%s', async thoughtContent => {
    const raw = '  <think>x</think>\n';
    const view = render(<ChatMessageBubble id="gbnf-exact" isUser={false} content={raw}
      thoughtContent={thoughtContent} structuredOutput={{ mode: 'gbnf', status: 'not_applicable' }} />);
    expect(view.getByTestId('structured-output-content-gbnf-exact').props.children).toBe(raw);
    expect(view.getByTestId('structured-output-content-gbnf-exact').props.selectable).toBe(true);
    expect(view.queryByTestId('markdown-renderer')).toBeNull();
    expect(view.queryByTestId('structured-output-status-gbnf-exact')).toBeNull();
    fireEvent.press(view.getByTestId('copy-message-gbnf-exact'));
    await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith(raw));
  });

  it('updates validation status without changing content and localizes the structured error', () => {
    const raw = '{"ok": false}';
    const view = render(<ChatMessageBubble id="json-invalid" isUser={false} content={raw}
      structuredOutput={{ mode: 'json_schema', status: 'valid' }} />);
    view.rerender(<ChatMessageBubble id="json-invalid" isUser={false} content={raw} messageState="error"
      errorCode="structured_output_invalid" errorMessage="generic error"
      structuredOutput={{ mode: 'json_schema', status: 'invalid', error: 'schema_mismatch' }} />);
    expect(view.getByTestId('structured-output-status-json-invalid').props.children).toBe('structuredOutput.invalid');
    expect(view.getByText('structuredOutput.validationFailed')).toBeTruthy();
    expect(view.queryByText('generic error')).toBeNull();
    expect(view.getByTestId('structured-output-content-json-invalid').props.children).toBe(raw);
  });

  it('keeps ordinary text and user JSON-looking messages on their existing presentation paths', () => {
    const view = render(<ChatMessageBubble id="legacy-json" isUser={false} content={'{"ok": true}'} />);
    expect(view.getByTestId('markdown-renderer')).toBeTruthy();
    expect(view.queryByTestId('structured-output-status-legacy-json')).toBeNull();
    view.rerender(<ChatMessageBubble id="legacy-json" isUser content={'{"ok": true}'}
      structuredOutput={{ mode: 'json_object', status: 'valid' }} />);
    expect(view.queryByTestId('structured-output-status-legacy-json')).toBeNull();
    expect(view.queryByTestId('markdown-renderer')).toBeNull();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    reactI18nextMock.__resetTranslations();
    reactI18nextMock.__setTranslationOverride(
      'chat.inferenceMetrics.mtpAccepted',
      'MTP {{accepted}}/{{drafted}} · {{percent}}%',
    );
    reactI18nextMock.__setTranslationOverride('chat.inferenceMetrics.mtpNotUsed', 'MTP not used');
    reactI18nextMock.__setTranslationOverride('chat.inferenceMetrics.mtpOff', 'MTP off');
    reactI18nextMock.__setTranslationOverride('chat.inferenceMetrics.ttft', 'TTFT {{milliseconds}} ms');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.tokenSpeedShort', en.chat.modelControls.tokenSpeedShort);
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, size: 1024 });
  });

  it('keeps user messages as plain text', () => {
    const { getByText, queryByTestId } = render(
      <ChatMessageBubble id="user-1" isUser content="Hello user" />,
    );

    expect(getByText('Hello user')).toBeTruthy();
    expect(queryByTestId('markdown-renderer')).toBeNull();
  });

  it('renders glass user messages as dense semantic primary surfaces', () => {
    const { getByTestId, getByText } = render(
      <StaticThemeProvider themeId="glass" resolvedMode="dark">
        <ChatMessageBubble id="glass-user" isUser content="Hello glass" />
      </StaticThemeProvider>,
    );
    const shell = getByTestId('message-bubble-shell-glass-user');
    const text = getByText('Hello glass');

    expect(shell.props.className).not.toContain('relative overflow-hidden');
    expect(shell.props.className).not.toContain('bg-primary-500/22');
    expect(shell.props.className).not.toContain('bg-primary-500/80');
    expect(shell.props.className).not.toContain('bg-primary-600');
    expect(StyleSheet.flatten(shell.props.style)).toMatchObject({
      borderBottomRightRadius: 8,
      borderRadius: 24,
      borderWidth: 0,
      elevation: 0,
      shadowOpacity: 0,
    });
    expect(StyleSheet.flatten(shell.props.style)?.backgroundColor).toMatch(/^rgba/);
    expect(text.props.colorRole).toBe('onAccent');
  });

  it.each(['audio', 'document'] as const)('shows the original %s attachment name after Send', (kind) => {
    reactI18nextMock.__setTranslationOverride('chat.attachments.messageFileIndexedAccessibilityLabel', en.chat.attachments.messageFileIndexedAccessibilityLabel);
    const base = {
      id: 'imported', state: 'ready' as const, threadId: 'thread-name', messageId: 'user-name',
      localUri: 'test-dir/chat-attachments/draft-managed', pathCategory: 'chat_attachment' as const,
      fileName: 'draft-managed', displayName: 'Original import', sizeBytes: 1024,
      source: 'document_picker' as const, createdAt: 1,
    };
    const attachment: ChatAttachment = kind === 'audio'
      ? { ...base, kind, mimeType: 'audio/wav', audio: { format: 'wav' } }
      : { ...base, kind, mimeType: 'text/plain', document: { processorId: 'text', processorVersion: 1 } };
    const { getByTestId, queryByText } = render(
      <ChatMessageBubble id="user-name" isUser content="" attachments={[attachment]} />,
    );
    const card = getByTestId(`message-attachment-${kind}-user-name-imported`);
    expect(within(card).getByText('Original import')).toBeTruthy();
    expect(card.props.accessibilityLabel).toContain('Original import');
    expect(queryByText('draft-managed')).toBeNull();
  });

  it('refreshes the memoized visible and accessible name when only displayName changes', () => {
    reactI18nextMock.__setTranslationOverride('chat.attachments.messageFileIndexedAccessibilityLabel', en.chat.attachments.messageFileIndexedAccessibilityLabel);
    const attachment: ChatAttachment = {
      id: 'audio-name', kind: 'audio', state: 'ready', threadId: 'thread-name', messageId: 'user-name',
      localUri: 'test-dir/chat-attachments/draft-managed.wav', pathCategory: 'chat_attachment',
      fileName: 'draft-managed.wav', mimeType: 'audio/wav', audio: { format: 'wav' },
      sizeBytes: 1024, source: 'document_picker', createdAt: 1,
    };
    const { getByTestId, getByText, queryByText, rerender } = render(
      <ChatMessageBubble id="user-name" isUser content="" attachments={[attachment]} />,
    );
    const cardId = 'message-attachment-audio-user-name-audio-name';
    expect(getByText('draft-managed.wav')).toBeTruthy();
    expect(getByTestId(cardId).props.accessibilityLabel).toContain('draft-managed.wav');
    rerender(
      <ChatMessageBubble id="user-name" isUser content="" attachments={[{ ...attachment, displayName: 'recorded.wav' }]} />,
    );
    expect(getByText('recorded.wav')).toBeTruthy();
    expect(getByTestId(cardId).props.accessibilityLabel).toContain('recorded.wav');
    expect(queryByText('draft-managed.wav')).toBeNull();
  });

  it.each([
    ['default', 'light'], ['default', 'dark'], ['glass', 'light'], ['glass', 'dark'],
  ] as const)('keeps attachment labels on the user bubble foreground in %s %s', (themeId, resolvedMode) => {
    const base = {
      state: 'ready' as const,
      threadId: 'thread-attachments',
      messageId: 'user-files',
      localUri: 'test-dir/attachment',
      pathCategory: 'chat_attachment' as const,
      sizeBytes: 1024,
      source: 'document_picker' as const,
      createdAt: 1,
    };
    const attachments: ChatAttachment[] = [
      { ...base, id: 'document', kind: 'document', fileName: 'note.txt', mimeType: 'text/plain', document: { processorId: 'text', processorVersion: 1 } },
      { ...base, id: 'audio', kind: 'audio', fileName: 'speech.wav', mimeType: 'audio/wav', audio: { format: 'wav' } },
    ];
    const { getByTestId, getByText } = render(
      <StaticThemeProvider themeId={themeId} resolvedMode={resolvedMode}>
        <ChatMessageBubble id="user-files" isUser content="Attached prompt" attachments={attachments} />
      </StaticThemeProvider>,
    );

    for (const attachment of attachments) {
      const card = getByTestId(`message-attachment-${attachment.kind}-user-files-${attachment.id}`);
      expect(StyleSheet.flatten(card.props.style)?.backgroundColor).toBeUndefined();
      expect(getByText(attachment.fileName).props.colorRole).toBe('onAccent');
      expect(within(card).getByText(`chat.attachments.${attachment.kind}Label`).props.colorRole).toBe('onAccent');
      expect(card.props.accessibilityRole).toBe('summary');
    }
    expect(getByText('Attached prompt').props.colorRole).toBe('onAccent');
  });

  it('keeps the silent-video label readable and preserves the filename extension in a user bubble', () => {
    const attachment: ChatAttachment = {
      id: 'file', kind: 'video', state: 'ready', threadId: 'thread', messageId: 'user',
      fileName: 'long-file-name-using-special-characters.mp4', mimeType: 'video/mp4',
      localUri: 'test-dir/sample.mp4', pathCategory: 'chat_attachment',
      source: 'document_picker', sizeBytes: 1024, createdAt: 1,
      video: { samplingVersion: 1, derivedAttachmentIds: [] },
    };
    const view = render(<ChatMessageBubble id="user" isUser content="" attachments={[attachment]} />);
    expect(view.getByText('chat.attachments.videoSilent').props.numberOfLines).toBe(2);
    expect(view.getByText(attachment.fileName).props.ellipsizeMode).toBe('middle');
  });

  it.each([
    ['default', 'light'], ['default', 'dark'], ['glass', 'light'], ['glass', 'dark'],
  ] as const)('keeps a failed image preview on the user bubble foreground in %s %s', (themeId, resolvedMode) => {
    const { getByTestId, getByText } = render(
      <StaticThemeProvider themeId={themeId} resolvedMode={resolvedMode}>
        <ChatMessageBubble id="user-failed-image" isUser content="" attachments={[copiedImageAttachment]} />
      </StaticThemeProvider>,
    );
    fireEvent(getByTestId(`message-attachment-image-user-failed-image-${copiedImageAttachment.id}`), 'error');

    const fallback = getByTestId(`message-attachment-unavailable-user-failed-image-${copiedImageAttachment.id}`);
    expect(StyleSheet.flatten(fallback.props.style)?.backgroundColor).toBeUndefined();
    expect(getByText('chat.attachments.unavailable').props.colorRole).toBe('onAccent');
    expect(getByText('broken-image').props.colorRole).toBe('onAccent');
    expect(fallback.props.accessibilityState).toEqual({ disabled: true });
  });

  it('never mounts a live effect renderer inside a message row', () => {
    const environment = createMaterialEnvironment('ios', {
      blurViewAvailable: true,
      liquidGlassApiAvailable: true,
      liquidGlassComponentAvailable: true,
      transparencyState: 'allowed',
    });
    const { UNSAFE_getAllByType } = render(
      <MaterialEnvironmentProvider environment={environment}>
        <StaticThemeProvider themeId="glass" resolvedMode="light">
          <ChatMessageBubble
            id="dense-row"
            isUser={false}
            content="Final answer"
            thoughtContent="Reasoning"
            tokensPerSec={12}
          />
        </StaticThemeProvider>
      </MaterialEnvironmentProvider>,
    );

    expect(UNSAFE_getAllByType(View).some((node) => (
      Object.prototype.hasOwnProperty.call(node.props, 'intensity')
    ))).toBe(false);
  });

  it('renders assistant messages through the markdown renderer when stable', () => {
    const { getByTestId } = render(
      <ChatMessageBubble id="assistant-1" isUser={false} content={'**formatted**'} isStreaming={false} />,
    );

    expect(getByTestId('markdown-renderer')).toBeTruthy();
    expect(getByTestId('markdown-renderer').props.selectableProp).toBe(true);
    expect(getByTestId('message-bubble-shell-assistant-1').props.className).toContain('px-3 py-1.5');
  });

  it('exposes the assistant terminal state for native scenario verification', () => {
    const { getByTestId, rerender } = render(
      <ChatMessageBubble
        id="assistant-state"
        isUser={false}
        content="Read"
        isStreaming
        messageState="streaming"
      />,
    );

    expect(getByTestId('assistant-message-state-streaming-assistant-state')).toBeTruthy();

    rerender(
      <ChatMessageBubble
        id="assistant-state"
        isUser={false}
        content="Read the prepared text"
        isStreaming={false}
        messageState="complete"
      />,
    );
    expect(getByTestId('assistant-message-state-complete-assistant-state')).toBeTruthy();
  });

  it('exposes the user terminal state for exact native branch targeting', () => {
    const { getByTestId } = render(
      <ChatMessageBubble
        id="user-state"
        isUser
        content="Prepared prompt"
        messageState="complete"
      />,
    );

    expect(getByTestId('user-message-state-complete-user-state')).toBeTruthy();
  });

  it('disables streaming animations in explicit Android QA evidence builds', () => {
    const originalAndroidQa = process.env.EXPO_PUBLIC_ANDROID_QA;
    process.env.EXPO_PUBLIC_ANDROID_QA = '1';
    try {
      const { getByTestId } = render(
        <ChatMessageBubble
          id="assistant-qa-motion"
          isUser={false}
          content="<think>QA reasoning"
          isStreaming
        />,
      );

      expect(getByTestId('thinking-pulse').props.reduceMotion).toBe(true);
      fireEvent.press(getByTestId('thought-toggle-assistant-qa-motion'));
      expect(getByTestId('streaming-cursor').props.reduceMotion).toBe(true);
    } finally {
      if (originalAndroidQa === undefined) {
        delete process.env.EXPO_PUBLIC_ANDROID_QA;
      } else {
        process.env.EXPO_PUBLIC_ANDROID_QA = originalAndroidQa;
      }
    }
  });

  it('renders a persisted thought disclosure and copies only the final markdown', async () => {
    const content = '<think>internal chain</think>\n\n**Visible answer**\n\n- bullet';
    const finalContent = '**Visible answer**\n\n- bullet';
    const { getByTestId, getByText, queryByTestId } = render(
      <ChatMessageBubble id="assistant-2" isUser={false} content={content} />,
    );

    expect(getByText(finalContent)).toBeTruthy();
    expect(queryByTestId('thought-panel-assistant-2')).toBeNull();

    fireEvent.press(getByTestId('thought-toggle-assistant-2'));

    expect(getByTestId('thought-panel-assistant-2')).toBeTruthy();
    expect(getByText('internal chain')).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByTestId('copy-message-assistant-2'));
    });

    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(finalContent);
  });

  it('renders a thinking-tag disclosure and keeps tags out of the visible answer', async () => {
    const content = '<thinking>internal chain</thinking>\n\n**Visible answer**\n\n- bullet';
    const finalContent = '**Visible answer**\n\n- bullet';
    const { getByTestId, getByText, queryByText } = render(
      <ChatMessageBubble id="assistant-thinking" isUser={false} content={content} />,
    );

    expect(getByText(finalContent)).toBeTruthy();
    expect(queryByText(/<thinking>/i)).toBeNull();

    fireEvent.press(getByTestId('thought-toggle-assistant-thinking'));

    expect(getByText('internal chain')).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByTestId('copy-message-assistant-thinking'));
    });

    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(finalContent);
  });

  it('keeps explicit thought content out of the main assistant message', async () => {
    const { getByTestId, getByText, queryByText } = render(
      <ChatMessageBubble
        id="assistant-explicit"
        isUser={false}
        content="<think>Hidden reasoning</think>Visible answer"
        thoughtContent="Hidden reasoning"
      />,
    );

    expect(getByText('Visible answer')).toBeTruthy();
    expect(queryByText('Hidden reasoning')).toBeNull();

    fireEvent.press(getByTestId('thought-toggle-assistant-explicit'));

    expect(getByText('Hidden reasoning')).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByTestId('copy-message-assistant-explicit'));
    });

    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('Visible answer');
  });

  it('shows a live thought panel while the assistant is still reasoning', () => {
    const content = '<think>Planning the answer step by step';
    const { getByTestId, getByText, queryByTestId } = render(
      <ChatMessageBubble id="assistant-3" isUser={false} content={content} isStreaming />,
    );

    expect(getByTestId('thinking-pulse')).toBeTruthy();
    expect(queryByTestId('copy-message-assistant-3')).toBeNull();

    fireEvent.press(getByTestId('thought-toggle-assistant-3'));

    expect(getByTestId('thought-panel-assistant-3')).toBeTruthy();
    expect(getByText(/Planning the answer step by step/)).toBeTruthy();
    expect(getByTestId('streaming-cursor')).toBeTruthy();
  });

  it('shows a live thought panel for an unclosed thinking tag while streaming', () => {
    const content = '<thinking>Planning the answer step by step';
    const { getByTestId, getByText, queryByText } = render(
      <ChatMessageBubble id="assistant-thinking-stream" isUser={false} content={content} isStreaming />,
    );

    expect(queryByText(/<thinking>/i)).toBeNull();

    fireEvent.press(getByTestId('thought-toggle-assistant-thinking-stream'));

    expect(getByText(/Planning the answer step by step/)).toBeTruthy();
    expect(getByTestId('streaming-cursor')).toBeTruthy();
  });

  it('keeps a normal streaming bubble when no reasoning trace is present', () => {
    const { queryByTestId, getByText } = render(
      <ChatMessageBubble id="assistant-4" isUser={false} content="Drafting the answer" isStreaming />,
    );

    expect(getByText(/Drafting the answer/)).toBeTruthy();
    expect(queryByTestId('thinking-pulse')).toBeNull();
    expect(queryByTestId('thought-toggle-assistant-4')).toBeNull();
    expect(queryByTestId('thought-panel-assistant-4')).toBeNull();
  });

  it.each(['', '  \n', '<thi', '<think>', '<think>  </think>'])(
    'shows one non-message activity indicator before a visible token for %j', content => {
      const props = { id: 'empty', isUser: false, isStreaming: true };
      const view = render(<ChatMessageBubble {...props} content={content} />);
      const status = view.getByTestId('assistant-waiting-empty');
      expect(status.props.accessibilityRole).toBe('progressbar');
      expect(status.props.accessibilityLabel).toBe('chat.preparingReply');
      expect(status.props.accessibilityLiveRegion).toBe('polite');
      expect(status.props.accessibilityState.busy).toBe(true);
      expect(view.getByTestId('thinking-pulse').props.reduceMotion).toBe(false);
      expect(view.queryByTestId('streaming-cursor')).toBeNull();
      expect(view.queryByTestId('thought-toggle-empty')).toBeNull();
      expect(view.queryByTestId('assistant-message-content-empty')).toBeNull();
      expect(view.queryByTestId('copy-message-empty')).toBeNull();
      expect(view.getByTestId('message-bubble-shell-empty').props.className).toContain('px-3 py-1.5');
      view.rerender(<ChatMessageBubble {...props} content="A" />);
      expect(view.queryByTestId('assistant-waiting-empty')).toBeNull();
      expect(view.queryByTestId('thinking-pulse')).toBeNull();
      expect(view.getByTestId('assistant-message-content-empty')).toBeTruthy();
      expect(view.getByTestId('streaming-cursor')).toBeTruthy();
    },
  );

  it('hands activity off to reasoning and then to a single answer cursor', () => {
    const props = { id: 'flow', isUser: false, isStreaming: true };
    const view = render(<ChatMessageBubble {...props} content="<thi" thoughtContent="" />);
    expect(view.getByTestId('assistant-waiting-flow')).toBeTruthy();
    view.rerender(<ChatMessageBubble {...props} content="" thoughtContent="Planning" />);
    expect(view.queryByTestId('assistant-waiting-flow')).toBeNull();
    expect(view.getByTestId('thinking-pulse')).toBeTruthy();
    fireEvent.press(view.getByTestId('thought-toggle-flow'));
    expect(view.getByTestId('streaming-cursor')).toBeTruthy();
    view.rerender(<ChatMessageBubble {...props} content="Answer" thoughtContent="Planning" />);
    expect(view.queryByTestId('thinking-pulse')).toBeNull();
    expect(view.getByTestId('streaming-cursor')).toBeTruthy();
    expect(view.getByText('Planning')).toBeTruthy();
    expect(view.getByText(/Answer/)).toBeTruthy();
  });

  it.each(['json_object', 'json_schema', 'gbnf'] as const)(
    'keeps early whitespace out of the %s preview until there is visible output', mode => {
      const props = { id: 'structured', isUser: false, isStreaming: true,
        structuredOutput: { mode, status: 'incomplete' as const } };
      const view = render(<ChatMessageBubble {...props} content="  " />);
      expect(view.getByTestId('assistant-waiting-structured')).toBeTruthy();
      expect(view.queryByTestId('assistant-message-content-structured')).toBeNull();
      view.rerender(<ChatMessageBubble {...props} content="  {" />);
      expect(view.queryByTestId('assistant-waiting-structured')).toBeNull();
      expect(view.getByTestId('structured-output-content-structured').props.children).toBe('  {');
    },
  );

  it('times long waits silently, survives remounts, resets on recycling and stops with the reply', () => {
    jest.useFakeTimers();
    try {
      const props = { id: 'timed', isUser: false, content: '', isStreaming: true, createdAt: Date.now() };
      const view = render(<ChatMessageBubble {...props} />);
      act(() => jest.advanceTimersByTime(4999));
      expect(view.queryByTestId('assistant-waiting-timed-elapsed')).toBeNull();
      act(() => jest.advanceTimersByTime(1));
      const clock = view.getByTestId('assistant-waiting-timed-elapsed');
      expect(clock.props.children).toBe('00:05');
      expect(clock.props.importantForAccessibility).toBe('no');
      view.rerender(<ChatMessageBubble {...props} id="fresh" createdAt={Date.now()} />);
      expect(view.queryByText('00:05')).toBeNull();
      act(() => jest.advanceTimersByTime(2000));
      view.rerender(<ChatMessageBubble {...props} />);
      expect(view.getByText('00:07')).toBeTruthy();
      view.rerender(<ChatMessageBubble {...props} content="Hi" />);
      expect(view.queryByTestId('assistant-waiting-timed-elapsed')).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['stopped', 'error', 'complete'] as const)('removes early activity when the message becomes %s', state => {
    const props = { id: 'halt', isUser: false, content: '' };
    const view = render(<ChatMessageBubble {...props} isStreaming />);
    view.rerender(<ChatMessageBubble {...props} messageState={state} errorMessage={state === 'error' ? 'Failed' : undefined} />);
    expect(view.queryByTestId('assistant-waiting-halt')).toBeNull();
    expect(view.queryByTestId('thinking-pulse')).toBeNull();
    expect(view.queryByTestId('streaming-cursor')).toBeNull();
  });

  it.each(['', '  \n '])('replaces the waiting row with a hint when stopped before output (%p)', content => {
    const view = render(<ChatMessageBubble id="cancelled" isUser={false} content={content}
      messageState="stopped" isCurrentStop canDelete onDelete={jest.fn()} tokensPerSec={0}
      inferenceMetrics={{ tokensPredicted: 0, tokensEvaluated: 32, timeToFirstTokenMs: 0,
        mtp: { requested: true, attempted: false, fallbackUsed: false, draftTokens: 0, draftTokensAccepted: 0 } }}
    />);
    const bubble = within(view.getByTestId('message-bubble-shell-cancelled'));
    expect(bubble.getByText('chat.generationStopped')).toBeTruthy();
    expect(bubble.getByTestId('chat-stopped-banner').props.accessibilityLiveRegion).toBe('polite');
    expect(bubble.queryByText('chat.statusStopped')).toBeNull();
    for (const prefix of ['assistant-waiting', 'performance-label', 'mtp-telemetry', 'ttft-telemetry', 'copy-message']) {
      expect(view.queryByTestId(prefix + '-cancelled')).toBeNull();
    }
    expect(view.getByTestId('delete-message-cancelled')).toBeTruthy();
  });

  it('keeps a single quiet stop label with the saved partial text when the conversation continues', () => {
    const props = { id: 'part', isUser: false, content: 'Partial answer', messageState: 'stopped' as const };
    const view = render(<ChatMessageBubble {...props} isCurrentStop />);
    expect(view.getByTestId('chat-stopped-banner')).toBeTruthy();
    expect(view.getByText('Partial answer')).toBeTruthy();
    expect(view.queryByText('chat.generationStopped')).toBeNull();
    view.rerender(<ChatMessageBubble {...props} />);
    expect(view.queryByTestId('chat-stopped-banner')).toBeNull();
    expect(view.getByText('chat.statusStopped').props.accessibilityLiveRegion).toBe('none');
    expect(view.getByTestId('copy-message-part')).toBeTruthy();
    view.rerender(<ChatMessageBubble {...props} messageState="complete" />);
    expect(view.queryByText('chat.statusStopped')).toBeNull();
  });

  it('treats leading blank lines as empty visible content while streaming', () => {
    const { getByTestId, queryByText } = render(
      <ChatMessageBubble id="assistant-blank-lines" isUser={false} content={'\n\n'} isStreaming />,
    );

    expect(getByTestId('message-bubble-shell-assistant-blank-lines').props.className).toContain('px-3 py-1.5');
    expect(queryByText(/\n/)).toBeNull();
  });

  it('wraps actions as a group and keeps them unavailable while telemetry is streaming', () => {
    const props = {
      id: 'measuring', isUser: false, tokensPerSec: 9, content: 'In progress',
      canDelete: true, onDelete: jest.fn(), canSpeak: true, onSpeak: jest.fn(),
    };
    const view = render(<ChatMessageBubble {...props} isStreaming />);
    expect(view.getByTestId('performance-label-measuring')).toBeTruthy();
    expect(view.queryByTestId('copy-message-measuring')).toBeNull();
    expect(view.queryByTestId('delete-message-measuring')).toBeNull();
    view.rerender(<ChatMessageBubble {...props} content="Ready" messageState="complete" />);
    const actions = within(view.getByTestId('message-actions-measuring'));
    for (const id of ['copy', 'speak', 'delete']) expect(actions.getByTestId(`${id}-message-measuring`)).toBeTruthy();
    expect(actions.queryByTestId('performance-label-measuring')).toBeNull();
  });

  it('keeps the performance label in the metadata row after assistant generation completes', () => {
    const { getByTestId } = render(
      <ChatMessageBubble
        id="assistant-5"
        isUser={false}
        content="Done"
        isStreaming={false}
        canDelete
        onDelete={jest.fn()}
        tokensPerSec={12.34}
      />,
    );

    const metadataRow = getByTestId('message-metadata-assistant-5');

    expect(within(metadataRow).getByTestId('delete-message-assistant-5')).toBeTruthy();
    expect(within(metadataRow).getByTestId('performance-label-assistant-5')).toBeTruthy();
    expect(within(metadataRow).getByText('12.3 tok/s')).toBeTruthy();
  });

  it('uses the selected app language for token speed while retaining the measured value', () => {
    reactI18nextMock.__setMockLanguage('ru');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.tokenSpeedShort', ru.chat.modelControls.tokenSpeedShort, 'ru');
    const view = render(<ChatMessageBubble id="speed" isUser={false} content="Привет" isStreaming={false} tokensPerSec={6.5} />);
    expect(view.getByTestId('performance-label-speed')).toHaveTextContent('6,5 ток/с');
  });

  it.each([0, 1])('keeps latency but omits misleading rates for %i generated tokens', (tokensPredicted) => {
    const view = render(<ChatMessageBubble id="one" isUser={false} content="Yes" tokensPerSec={3}
      inferenceMetrics={{ tokensPredicted, tokensEvaluated: 42, predictedPerSecond: 894.5, timeToFirstTokenMs: 1200,
        mtp: { requested: false, attempted: false, fallbackUsed: false, draftTokens: 0, draftTokensAccepted: 0 } }}
    />);
    expect(view.queryByTestId('performance-label-one')).toBeNull();
    expect(view.getByTestId('ttft-telemetry-one')).toBeTruthy();
  });

  it('prefers native throughput and shows MTP acceptance with TTFT', () => {
    const { getByTestId, getByText } = render(
      <ChatMessageBubble
        id="assistant-mtp"
        isUser={false}
        content="Done"
        tokensPerSec={4.2}
        inferenceMetrics={{
          tokensPredicted: 100,
          tokensEvaluated: 20,
          predictedPerSecond: 6.5,
          timeToFirstTokenMs: 910,
          mtp: {
            supported: true,
            requested: true,
            attempted: true,
            fallbackUsed: false,
            draftTokens: 40,
            draftTokensAccepted: 18,
            acceptanceRate: 0.45,
          },
        }}
      />,
    );

    expect(getByText('6.5 tok/s')).toBeTruthy();
    expect(getByTestId('mtp-telemetry-assistant-mtp')).toBeTruthy();
    expect(getByText('MTP 18/40 · 45%')).toBeTruthy();
    expect(getByTestId('ttft-telemetry-assistant-mtp')).toBeTruthy();
    expect(getByText('TTFT 910 ms')).toBeTruthy();
  });

  it.each([false, true])('omits zero draft counters when no draft was proposed (attempted=%s)', (attempted) => {
    const { getByText, queryByText } = render(
      <ChatMessageBubble
        id="assistant-mtp-not-used"
        isUser={false}
        content="Done with media"
        inferenceMetrics={{
          tokensPredicted: 12,
          tokensEvaluated: 8,
          predictedPerSecond: 3.5,
          mtp: {
            supported: true,
            requested: true,
            attempted,
            fallbackUsed: false,
            draftTokens: 0,
            draftTokensAccepted: 0,
          },
        }}
      />,
    );

    expect(getByText('MTP not used')).toBeTruthy();
    expect(queryByText('MTP 0/0 · 0%')).toBeNull();
  });

  it('shows MTP off only when the selected model supports MTP', () => {
    const supported = render(
      <ChatMessageBubble
        id="assistant-mtp-off-supported"
        isUser={false}
        content="Done"
        inferenceMetrics={{
          tokensPredicted: 12,
          tokensEvaluated: 8,
          predictedPerSecond: 3.5,
          mtp: {
            supported: true,
            requested: false,
            attempted: false,
            fallbackUsed: false,
            draftTokens: 0,
            draftTokensAccepted: 0,
          },
        }}
      />,
    );

    expect(supported.getByText('MTP off')).toBeTruthy();
    expect(supported.getByTestId('mtp-telemetry-assistant-mtp-off-supported')).toBeTruthy();

    supported.rerender(
      <ChatMessageBubble
        id="assistant-mtp-unsupported"
        isUser={false}
        content="Done"
        inferenceMetrics={{
          tokensPredicted: 12,
          tokensEvaluated: 8,
          predictedPerSecond: 3.5,
          mtp: {
            supported: false,
            requested: false,
            attempted: false,
            fallbackUsed: false,
            draftTokens: 0,
            draftTokensAccepted: 0,
          },
        }}
      />,
    );

    expect(supported.queryByText('MTP off')).toBeNull();
    expect(supported.queryByTestId('mtp-telemetry-assistant-mtp-unsupported')).toBeNull();
    expect(supported.getByText('3.5 tok/s')).toBeTruthy();
  });

  it('renders regenerate and delete actions for eligible user messages', () => {
    const onRegenerate = jest.fn();
    const onDelete = jest.fn();
    const { getByTestId } = render(
      <ChatMessageBubble
        id="user-1"
        isUser
        content="Try again"
        canRegenerate
        canDelete
        onRegenerate={onRegenerate}
        onDelete={onDelete}
      />,
    );

    fireEvent.press(getByTestId('regenerate-message-user-1'));
    fireEvent.press(getByTestId('delete-message-user-1'));

    expect(onRegenerate).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('renders persisted user attachment thumbnails from local storage', async () => {
    const { __setTranslationOverride } = jest.requireMock('react-i18next') as {
      __setTranslationOverride: (key: string, value: string) => void;
    };
    __setTranslationOverride(
      'chat.attachments.messagePreviewIndexedAccessibilityLabel',
      'Message image {{index}} of {{count}} preview',
    );
    const attachmentWithThumbnail = {
      ...copiedImageAttachment,
      thumbnailUri: 'test-dir/chat-attachments/thread-vision-1/attachment-image-1-thumb.jpg',
    };
    const { findByTestId, getByLabelText, getByText } = render(
      <ChatMessageBubble
        id="user-attachment"
        isUser
        content="Describe this"
        attachments={[attachmentWithThumbnail]}
      />,
    );

    expect(getByText('Describe this')).toBeTruthy();
    expect((await findByTestId(`message-attachment-image-user-attachment-${copiedImageAttachment.id}`)).props.source).toEqual({
      uri: attachmentWithThumbnail.thumbnailUri,
    });
    expect(getByLabelText('Message image 1 of 1 preview')).toBeTruthy();
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
  });

  it('falls back to the original persisted attachment when thumbnail decoding fails', async () => {
    const attachmentWithCorruptThumbnail = {
      ...copiedImageAttachment,
      thumbnailUri: 'test-dir/chat-attachments/thread-vision-1/attachment-image-1-thumb.jpg',
    };

    const { findByTestId, getByTestId, queryByTestId } = render(
      <ChatMessageBubble
        id="user-attachment-thumbnail-corrupt"
        isUser
        content="Describe this"
        attachments={[attachmentWithCorruptThumbnail]}
      />,
    );

    const imageTestId = `message-attachment-image-user-attachment-thumbnail-corrupt-${copiedImageAttachment.id}`;
    expect((await findByTestId(imageTestId)).props.source).toEqual({
      uri: attachmentWithCorruptThumbnail.thumbnailUri,
    });

    fireEvent(getByTestId(imageTestId), 'error');

    await waitFor(() => {
      expect(getByTestId(imageTestId).props.source).toEqual({
        uri: copiedImageAttachment.localUri,
      });
    });

    expect(queryByTestId(`message-attachment-unavailable-user-attachment-thumbnail-corrupt-${copiedImageAttachment.id}`)).toBeNull();
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
  });

  it('does not re-probe equivalent persisted attachment props after rerender', async () => {
    const attachmentWithThumbnail = {
      ...copiedImageAttachment,
      thumbnailUri: 'test-dir/chat-attachments/thread-vision-1/attachment-image-1-thumb.jpg',
    };
    const { findByTestId, rerender } = render(
      <ChatMessageBubble
        id="user-attachment-stable"
        isUser
        content="Describe this"
        attachments={[attachmentWithThumbnail]}
      />,
    );

    await findByTestId(`message-attachment-image-user-attachment-stable-${copiedImageAttachment.id}`);
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();

    rerender(
      <ChatMessageBubble
        id="user-attachment-stable"
        isUser
        content="Describe this again"
        attachments={[{ ...attachmentWithThumbnail }]}
      />,
    );

    await act(async () => {});

    expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
  });

  it('renders indexed localized unavailable states when persisted attachment files fail to load', async () => {
    const { __setTranslationOverride } = jest.requireMock('react-i18next') as {
      __setTranslationOverride: (key: string, value: string) => void;
    };
    __setTranslationOverride(
      'chat.attachments.messageUnavailableIndexedAccessibilityLabel',
      'Message image {{index}} of {{count}} unavailable',
    );
    const { getAllByText, getByLabelText, getByTestId, queryByTestId } = render(
      <ChatMessageBubble
        id="user-missing-attachment"
        isUser
        content="Describe this"
        attachments={[copiedImageAttachment, secondCopiedImageAttachment]}
      />,
    );

    fireEvent(getByTestId(`message-attachment-image-user-missing-attachment-${copiedImageAttachment.id}`), 'error');
    fireEvent(getByTestId(`message-attachment-image-user-missing-attachment-${secondCopiedImageAttachment.id}`), 'error');

    await waitFor(() => {
      expect(queryByTestId(`message-attachment-image-user-missing-attachment-${copiedImageAttachment.id}`)).toBeNull();
      expect(queryByTestId(`message-attachment-image-user-missing-attachment-${secondCopiedImageAttachment.id}`)).toBeNull();
    });

    const firstUnavailable = getByTestId(`message-attachment-unavailable-user-missing-attachment-${copiedImageAttachment.id}`);
    const secondUnavailable = getByTestId(`message-attachment-unavailable-user-missing-attachment-${secondCopiedImageAttachment.id}`);

    expect(firstUnavailable).toBeTruthy();
    expect(secondUnavailable.props.accessibilityRole).toBe('image');
    expect(secondUnavailable.props.accessibilityState).toEqual({ disabled: true });
    expect(getByLabelText('Message image 1 of 2 unavailable')).toBeTruthy();
    expect(getByLabelText('Message image 2 of 2 unavailable')).toBeTruthy();
    expect(getAllByText('chat.attachments.unavailable')).toHaveLength(2);
    expect(FileSystem.getInfoAsync).not.toHaveBeenCalled();
  });
});

it.each([
  ['audio_decoder_memory_insufficient', 'common.errors.audioDecoderMemoryInsufficient', ru.common.errors.audioDecoderMemoryInsufficient],
  ['video_decoder_busy', 'chat.attachments.videoBusy', ru.chat.attachments.videoBusy],
  ['chat_attachment_missing', 'common.errors.chatAttachmentMissing', ru.common.errors.chatAttachmentMissing],
  ['chat_model_mismatch', 'common.errors.chatModelMismatch', ru.common.errors.chatModelMismatch],
])('translates the retained chat failure %s instead of showing a technical message', (code, key, localized) => {
  reactI18nextMock.__setMockLanguage('ru');
  reactI18nextMock.__setTranslationOverride(key, localized, 'ru');
  try {
    const view = render(<ChatMessageBubble id="failed-chat" isUser={false} content="" messageState="error"
      errorCode={code} errorMessage="Technical fallback" />);
    expect(view.getByText(localized)).toBeTruthy();
    expect(view.queryByText('Technical fallback')).toBeNull();
  } finally { reactI18nextMock.__resetTranslations(); }
});

it.each([
  ['There is not enough verified free memory to decode audio safely.', 'audioDecoderMemoryInsufficient'],
  ['Video memory could not be verified.', 'videoDecoderMemoryInsufficient'],
  ['Not enough memory to decode the video and accompanying inputs.', 'videoDecoderMemoryInsufficient'],
  ['Another video is still processing.', 'videoBusy'],
  ['The private clip could not be verified.', 'chatAttachmentCorrupt'],
  ['Audio exceeds the decoder input size limit.', 'audioDecoderSizeLimit'],
  ['Audio changed before decoding.', 'chatAttachmentCorrupt'],
  ['Audio file is unavailable.', 'chatAttachmentMissing'],
  ['Audio input is not valid base64.', 'chatAttachmentCorrupt'],
  ['Audio input requires exactly one source.', 'chatAttachmentCorrupt'],
  ['Audio decoder requires a local file.', 'chatAttachmentUnsupportedType'],
] as const)('localizes an older saved decoder error without changing the conversation (%s)', (message, field) => {
  const [key, localized] = field === 'videoBusy'
    ? ['chat.attachments.videoBusy', ru.chat.attachments.videoBusy]
    : [`common.errors.${field}`, ru.common.errors[field]];
  reactI18nextMock.__setMockLanguage('ru');
  reactI18nextMock.__setTranslationOverride(key, localized, 'ru');
  try {
    const view = render(<ChatMessageBubble id="legacy" isUser={false} content="" messageState="error"
      errorCode="generation_failed" errorMessage={message} />);
    expect(view.getByText(localized)).toBeTruthy();
    expect(view.queryByText(message)).toBeNull();
    view.rerender(<ChatMessageBubble id="legacy" isUser={false} content="" messageState="error"
      errorCode="generation_failed" errorMessage={`Other: ${message}`} />);
    expect(view.getByText(`Other: ${message}`)).toBeTruthy();
    view.rerender(<ChatMessageBubble id="legacy" isUser={false} content="" messageState="error"
      errorCode="different_error" errorMessage={message} />);
    expect(view.getByText(message)).toBeTruthy();
  } finally { reactI18nextMock.__resetTranslations(); }
});

it.each(['generation_failed', 'audio_decoder_unknown', 'constructor', 'toString', 'download_file_missing'])(
  'keeps the saved fallback for non-chat code %s', code => {
    const view = render(<ChatMessageBubble id="legacy" isUser={false} content="" messageState="error"
      errorCode={code} errorMessage="Technical fallback" />);
    expect(view.getByText('Technical fallback')).toBeTruthy();
  },
);

it.each([['en', en.common.errors.localToolRoundLimit], ['ru', ru.common.errors.localToolRoundLimit]])(
  'renders a persisted tool termination in the active %s locale', (language, localized) => {
    reactI18nextMock.__setMockLanguage(language);
    reactI18nextMock.__setTranslationOverride('common.errors.localToolRoundLimit', localized, language);
    try {
      const view = render(<ChatMessageBubble id="limited-tool" isUser={false} content="" messageState="error"
        errorCode="local_tool_round_limit" errorMessage="Local tool run could not complete." />);
      expect(view.getByText(localized)).toBeTruthy();
      expect(view.queryByText('Local tool run could not complete.')).toBeNull();
    } finally { reactI18nextMock.__resetTranslations(); }
  },
);
it.each(['', 'Partial assistant response retained.'])(
  'keeps a long error intrinsically measurable and shrinkable with body %j', async (content) => {
    const error = 'Not enough memory is available to process this audio. Close other applications and try again. '.repeat(3).trim();
    const screen = render(<ChatMessageBubble id="memory-error-layout" isUser={false}
      content={content} messageState="error" errorCode="memory_insufficient" errorMessage={error} />);
    const errorNode = screen.getByText(error);
    expect(errorNode.props.selectable).toBe(true);
    // Compile the actual rendered classes through Tailwind and NativeWind's native
    // CSS parser. A text child with a zero basis cannot size its auto-width row.
    const postcss = require('postcss');
    const tailwind = require('tailwindcss');
    const { cssToReactNativeRuntime } = require('react-native-css-interop/css-to-rn');
    const css = await postcss([tailwind({
      content: [{ raw: errorNode.props.className, extension: 'html' }],
      corePlugins: { preflight: false },
    })]).process('@tailwind utilities;', { from: undefined });
    const compiled = cssToReactNativeRuntime(css.css) as {
      rules: Record<string, { n?: { d?: [Record<string, unknown>][] }[] }>;
    };
    const nativeStyle: Record<string, unknown> = {};
    for (const rule of Object.values(compiled.rules)) {
      for (const normal of rule.n ?? []) {
        for (const [declaration] of normal.d ?? []) Object.assign(nativeStyle, declaration);
      }
    }
    expect(nativeStyle.flexGrow ?? 0).toBe(0);
    expect(nativeStyle.flexBasis ?? 'auto').toBe('auto');
    expect(nativeStyle.flexShrink).toBe(1);
    expect(nativeStyle.minWidth).toBe(0);
    expect(screen.getByTestId('assistant-message-state-error-memory-error-layout')).toBeTruthy();
    if (content) expect(screen.getByTestId('markdown-renderer').props.children).toBe(content);
    else expect(screen.queryByTestId('assistant-message-content-memory-error-layout')).toBeNull();
  },
);
