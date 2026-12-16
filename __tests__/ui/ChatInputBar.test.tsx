import React from 'react';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { AccessibilityInfo, Alert, Keyboard, Platform, Text as RNText } from 'react-native';
import {
  ChatInputBar,
  markChatInputDraftConsumedError,
  markChatInputErrorReported,
} from '../../src/components/ui/ChatInputBar';
import { screenChromeTokens } from '../../src/utils/themeTokens';
import { getSendableDraftImageAttachments } from '../../src/utils/chatImageAttachments';
import type { AttachmentDraft } from '../../src/types/multimodal';
import type { ChatDocumentAttachmentDraft, ChatMediaAttachmentDraft } from '../../src/types/attachments';
import { copiedDraftImageAttachment } from '../fixtures/chatImageAttachmentFixtures';
import { copiedVideoDraft } from '../fixtures/chatVideoAttachmentFixtures';
import { getInteractiveWorkRevision } from '../../src/utils/idleTask';
import { StaticThemeProvider } from '../../src/providers/ThemeProvider';
import { resolveTheme } from '../../src/design-system/themes/resolver';
import { withMaterialPaintOpacity } from '../../src/design-system/materials/style';
import ru from '../../src/i18n/locales/ru.json';

const reactI18nextMock = jest.requireMock('react-i18next') as {
  __setMockLanguage: (language: string) => void;
  __setTranslationOverride: (key: string, value: string, nextLanguage?: string) => void;
  __resetTranslations: () => void;
};

jest.mock('react-native-css-interop', () => {
  const mockReact = require('react');
  return {
    createInteropElement: mockReact.createElement,
  };
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('@/components/ui/box', () => {
  const mockReact = require('react');
  const { View } = require('react-native');
  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('@/components/ui/input', () => {
  const mockReact = require('react');
  const { TextInput, View } = require('react-native');
  return {
    Input: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    InputField: (props: any) => mockReact.createElement(TextInput, props),
  };
});

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  const mockReact = require('react');
  const { Text } = require('react-native');
  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

describe('ChatInputBar', () => {
  afterEach(() => {
    reactI18nextMock.__resetTranslations();
    (AccessibilityInfo.announceForAccessibility as jest.Mock).mockClear();
  });

  function mockPlatformOS(nextPlatform: 'android' | 'ios') {
    const originalPlatform = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => nextPlatform });

    return () => {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalPlatform });
    };
  }

  function flattenStyle(style: unknown) {
    if (!Array.isArray(style)) {
      return style as Record<string, unknown>;
    }

    return style.reduce<Record<string, unknown>>((acc, entry) => {
      if (entry && typeof entry === 'object') {
        Object.assign(acc, entry);
      }

      return acc;
    }, {});
  }

  it.each(['json_schema', 'json_object', 'gbnf'] as const)('identifies %s before sending and disables clearing while busy', (mode) => {
    reactI18nextMock.__setMockLanguage('ru');
    reactI18nextMock.__setTranslationOverride(`advancedGeneration.choices.${mode}`, ru.advancedGeneration.choices[mode], 'ru');
    reactI18nextMock.__setTranslationOverride('structuredOutput.activeFormat', 'Формат ответа · {{format}}', 'ru');
    reactI18nextMock.__setTranslationOverride('structuredOutput.clearFormat', 'Выключить {{format}} в этом чате', 'ru');
    const format = ru.advancedGeneration.choices[mode];
    const onUsePlainText = jest.fn();
    const props = { onSendMessage: jest.fn(), responseFormat: mode, onUsePlainText, draft: 'Keep this draft' };
    const view = render(<ChatInputBar {...props} />);
    const button = () => view.getByTestId('chat-response-format');
    expect(within(button()).getByText(`Формат ответа · ${format}`)).toBeTruthy();
    expect(button().props.accessibilityLabel).toBe(`Выключить ${format} в этом чате`);
    fireEvent.press(button());
    expect(onUsePlainText).toHaveBeenCalledTimes(1);
    expect(props.onSendMessage).not.toHaveBeenCalled();
    for (const state of [{ isSending: true }, { disabled: true }]) {
      view.rerender(<ChatInputBar {...props} {...state} />);
      fireEvent.press(button());
      expect(onUsePlainText).toHaveBeenCalledTimes(1);
    }
    view.rerender(<ChatInputBar {...props} responseFormat="text" />);
    expect(view.queryByTestId('chat-response-format')).toBeNull();
    view.rerender(<ChatInputBar onSendMessage={props.onSendMessage} />);
    expect(view.queryByTestId('chat-response-format')).toBeNull();
  });

  it('exposes stable native ids for the composer, regeneration mode, send, and stop actions', () => {
    const { getByTestId, rerender } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        modeLabel="Regenerate"
        modeDescription="Replace this branch"
      />,
    );

    expect(getByTestId('chat-message-input')).toBeTruthy();
    expect(getByTestId('chat-regeneration-mode')).toBeTruthy();
    expect(getByTestId('chat-primary-action-send')).toBeTruthy();

    rerender(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onStopGeneration={jest.fn()}
        isSending
        modeLabel="Regenerate"
        modeDescription="Replace this branch"
      />,
    );
    expect(getByTestId('chat-primary-action-stop')).toBeTruthy();
  });

  it('reports focus and blur of the message field independently of draft edits', () => {
    const onInputFocusChange = jest.fn();
    const view = render(<ChatInputBar onSendMessage={jest.fn()} onInputFocusChange={onInputFocusChange} />);
    const field = view.getByTestId('chat-message-input');
    const before = getInteractiveWorkRevision();
    fireEvent(field, 'focus');
    expect(getInteractiveWorkRevision()).toBeGreaterThan(before);
    fireEvent.changeText(field, 'Draft');
    fireEvent(field, 'blur');
    expect(onInputFocusChange.mock.calls).toEqual([[true], [false]]);
  });

  it('reserves the missing-model prompt for an idle disabled composer', () => {
    const props = { onSendMessage: jest.fn(), disabled: true };
    const view = render(<ChatInputBar {...props} />);
    const placeholder = () => view.getByTestId('chat-message-input').props.placeholder;
    expect(placeholder()).toBe('chat.inputPlaceholderDisabled');
    view.rerender(<ChatInputBar {...props} isSending />);
    expect(placeholder()).toBe('chat.inputAnswering');
    view.rerender(<ChatInputBar {...props} isSending disabledPlaceholder="Reading documents" />);
    expect(placeholder()).toBe('Reading documents');
    view.rerender(<ChatInputBar {...props} disabled={false} disabledPlaceholder="Stale" />);
    expect(placeholder()).toBe('chat.inputPlaceholder');
  });

  it('keeps the send and stop actions the same size as the attachment action', () => {
    const actionProps = {
      draft: 'Ready',
      imageAttachmentsEnabled: true,
      onAttachImages: jest.fn(),
      onSendMessage: jest.fn(),
    };
    const { getByTestId, rerender } = render(<ChatInputBar {...actionProps} />);
    const attachmentClassName = getByTestId('chat-attach-menu-button').props.className as string;

    expect(attachmentClassName).toEqual(expect.stringContaining('h-10 w-10'));
    expect(getByTestId('chat-primary-action-send').props.className).toEqual(
      expect.stringContaining('h-10 w-10'),
    );

    rerender(
      <ChatInputBar
        {...actionProps}
        isSending
        onStopGeneration={jest.fn()}
      />,
    );

    expect(getByTestId('chat-primary-action-stop').props.className).toEqual(
      expect.stringContaining('h-10 w-10'),
    );
  });

  it('selects composer chrome from theme presentation without changing the default layout', () => {
    const defaultComposer = render(
      <StaticThemeProvider themeId="default" resolvedMode="light">
        <ChatInputBar onSendMessage={jest.fn()} />
      </StaticThemeProvider>,
    );

    expect(defaultComposer.queryByTestId('chat-input-bar-capsule')).toBeNull();
    defaultComposer.unmount();

    const glassComposer = render(
      <StaticThemeProvider themeId="glass" resolvedMode="light">
        <ChatInputBar onSendMessage={jest.fn()} />
      </StaticThemeProvider>,
    );

    expect(glassComposer.getByTestId('chat-input-bar-capsule')).toBeTruthy();
    expect(glassComposer.getByTestId('chat-input-bar-capsule').props.className).toContain('min-h-[48px]');
    expect(glassComposer.getByTestId('chat-input-bar-row').props.className).not.toContain('h-full');
    expect(glassComposer.getByTestId('chat-message-input').props.multiline).toBe(true);
    glassComposer.unmount();

    const resolvedGlassTheme = resolveTheme('glass', 'dark');
    const darkGlassComposer = render(
      <StaticThemeProvider themeId="glass" resolvedMode="dark">
        <ChatInputBar
          draft="Ready"
          modeLabel="Regenerate"
          onSendMessage={jest.fn()}
        />
      </StaticThemeProvider>,
    );

    expect(flattenStyle(darkGlassComposer.getByTestId('chat-input-bar-capsule').props.style)).toMatchObject({
      backgroundColor: resolvedGlassTheme.materials.chrome.composer.neutral.accessibilityFallback.fill.color,
      borderColor: withMaterialPaintOpacity(resolvedGlassTheme.colors.borderSubtle, 0.16),
      boxShadow: [{
        blurRadius: 5,
        color: withMaterialPaintOpacity(resolvedGlassTheme.colors.borderSubtle, 0.26),
        inset: true,
      }],
    });
    expect(flattenStyle(darkGlassComposer.getByTestId('chat-primary-action-send').props.style)).toMatchObject({
      backgroundColor: resolvedGlassTheme.colors.primarySoft,
      borderWidth: 1,
    });
    expect(flattenStyle(darkGlassComposer.getByTestId('chat-regeneration-mode').props.style)).toMatchObject({
      backgroundColor: resolvedGlassTheme.colors.primarySoft,
      borderWidth: 0,
    });
  });

  it('sends the message when the input submits', async () => {
    const onSendMessage = jest.fn().mockResolvedValue(undefined);
    const dismissKeyboardSpy = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
    try {
      const { getByPlaceholderText } = render(
        <ChatInputBar onSendMessage={onSendMessage} />,
      );

      const input = getByPlaceholderText('chat.inputPlaceholder');
      expect(input.props.submitBehavior).toBe('blurAndSubmit');

      fireEvent.changeText(input, 'Hello from enter');
      fireEvent(input, 'submitEditing', {
        nativeEvent: {
          text: 'Hello from enter',
        },
      });

      await waitFor(() => {
        expect(onSendMessage).toHaveBeenCalledWith('Hello from enter');
      });

      expect(dismissKeyboardSpy).toHaveBeenCalledTimes(1);
      expect(getByPlaceholderText('chat.inputPlaceholder').props.value).toBe('');
    } finally {
      dismissKeyboardSpy.mockRestore();
    }
  });

  it('reports real composer typing and attachment selection as interactive work', () => {
    const onAttachImages = jest.fn();
    const { getByLabelText, getByPlaceholderText, getByTestId } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={onAttachImages}
        imageAttachmentsEnabled
      />,
    );
    const revisionBeforeTyping = getInteractiveWorkRevision();

    fireEvent.changeText(getByPlaceholderText('chat.inputPlaceholder'), 'Recent typing');
    const revisionAfterTyping = getInteractiveWorkRevision();
    expect(revisionAfterTyping).toBeGreaterThan(revisionBeforeTyping);

    fireEvent.press(getByTestId('chat-attach-menu-button'));
    const revisionAfterMenuOpen = getInteractiveWorkRevision();
    expect(revisionAfterMenuOpen).toBeGreaterThan(revisionAfterTyping);

    fireEvent.press(getByLabelText('chat.attachments.attachImageAccessibilityLabel'));
    expect(onAttachImages).toHaveBeenCalledTimes(1);
    expect(getInteractiveWorkRevision()).toBeGreaterThan(revisionAfterMenuOpen);
  });

  it('clears the input immediately while an async send is still pending', async () => {
    let resolveSend!: () => void;
    const onSendMessage = jest.fn().mockImplementation(() => new Promise<void>((resolve) => {
      resolveSend = resolve;
    }));

    const { getByPlaceholderText } = render(
      <ChatInputBar onSendMessage={onSendMessage} />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');

    fireEvent.changeText(input, 'Hold while sending');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Hold while sending',
      },
    });

    expect(getByPlaceholderText('chat.inputPlaceholder').props.value).toBe('');

    resolveSend();
    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('Hold while sending');
    });
  });

  it('allows Stop during a pending submit as soon as document preparation starts', async () => {
    let resolveSend!: () => void;
    const onSendMessage = jest.fn(() => new Promise<void>(resolve => { resolveSend = resolve; }));
    const onStopGeneration = jest.fn(() => resolveSend());
    const view = render(<ChatInputBar onSendMessage={onSendMessage} onStopGeneration={onStopGeneration} />);
    fireEvent.changeText(view.getByTestId('chat-message-input'), 'What is the deadline?');
    fireEvent.press(view.getByTestId('chat-primary-action-send'));
    expect(view.getByTestId('chat-submit-progress').props.accessibilityState.busy).toBe(true);
    expect(view.queryByTestId('chat-primary-action-send')).toBeNull();
    view.rerender(<ChatInputBar onSendMessage={onSendMessage} onStopGeneration={onStopGeneration} disabled isSending />);
    expect(view.queryByTestId('chat-submit-progress')).toBeNull();
    expect(view.getByTestId('chat-primary-action-stop')).toBeEnabled();
    fireEvent.press(view.getByTestId('chat-primary-action-stop'));
    await waitFor(() => expect(onStopGeneration).toHaveBeenCalledTimes(1));
    expect(onSendMessage).toHaveBeenCalledTimes(1);
  });

  it('blocks duplicate submits while the first attachment send is still pending', async () => {
    let resolveSend!: () => void;
    const onSendMessage = jest.fn().mockImplementation(() => new Promise<void>((resolve) => {
      resolveSend = resolve;
    }));
    const copiedDraft: AttachmentDraft = {
      ...copiedDraftImageAttachment,
    };

    const { getByPlaceholderText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        onAttachImages={jest.fn()}
        attachmentDrafts={[copiedDraft]}
        imageAttachmentsEnabled
      />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');

    fireEvent.changeText(input, 'Describe this image');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Describe this image',
      },
    });
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Describe this image',
      },
    });

    expect(onSendMessage).toHaveBeenCalledTimes(1);
    expect(input.props.editable).toBe(false);

    resolveSend();
    await waitFor(() => {
      expect(getByPlaceholderText('chat.inputPlaceholder').props.editable).toBe(true);
    });
  });

  it('does not restore a draft when the send error says the message was consumed', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const onSendMessage = jest.fn().mockRejectedValue(markChatInputDraftConsumedError(new Error('generation failed')));

    try {
      const { getByPlaceholderText } = render(
        <ChatInputBar onSendMessage={onSendMessage} />,
      );

      const input = getByPlaceholderText('chat.inputPlaceholder');
      fireEvent.changeText(input, 'Already sent');
      fireEvent(input, 'submitEditing', {
        nativeEvent: {
          text: 'Already sent',
        },
      });

      await waitFor(() => {
        expect(onSendMessage).toHaveBeenCalledWith('Already sent');
      });
      expect(getByPlaceholderText('chat.inputPlaceholder').props.value).toBe('');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('restores a retryable draft without showing a second alert for an already-reported error', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(jest.fn());
    const onSendMessage = jest.fn().mockRejectedValue(
      markChatInputErrorReported(new Error('document failure already reported')),
    );

    try {
      const { getByPlaceholderText, getByTestId } = render(
        <ChatInputBar onSendMessage={onSendMessage} />,
      );
      const input = getByPlaceholderText('chat.inputPlaceholder');
      fireEvent.changeText(input, 'Retry with the restored document');
      fireEvent.press(getByTestId('chat-primary-action-send'));

      await waitFor(() => {
        expect(onSendMessage).toHaveBeenCalledWith('Retry with the restored document');
      });
      expect(getByPlaceholderText('chat.inputPlaceholder').props.value)
        .toBe('Retry with the restored document');
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('uses standardized chrome padding tokens for the composer container', () => {
    const onSendMessage = jest.fn();
    const { getByTestId } = render(
      <ChatInputBar onSendMessage={onSendMessage} />,
    );
    const container = getByTestId('chat-input-bar-container');

    expect(container.props.className).toContain(screenChromeTokens.contentHorizontalPaddingClassName);
    expect(container.props.className).toContain(screenChromeTokens.bottomBarVerticalPaddingClassName);
    expect(flattenStyle(container.props.style)).toBeUndefined();
  });

  it('does not render a full-width shaded chrome strip behind the composer', () => {
    const onSendMessage = jest.fn();
    const { getByTestId } = render(
      <ChatInputBar onSendMessage={onSendMessage} />,
    );
    const container = getByTestId('chat-input-bar-container');

    expect(container.props.className).not.toContain('bg-background');
    expect(container.props.className).not.toContain('border-t');
  });

  it('wraps long drafts within a bounded field and keeps the send action at the bottom', () => {
    const onSendMessage = jest.fn();
    const { getByPlaceholderText, getByTestId } = render(
      <ChatInputBar onSendMessage={onSendMessage} />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');
    const draft = 'One paragraph.\nA second sentence. '.repeat(12);
    fireEvent.changeText(input, draft);
    expect(getByTestId('chat-message-input').props.value).toBe(draft);
    expect(getByTestId('chat-input-bar-trailing-actions').props.className).toContain('self-end');
    expect(input.props.multiline).toBe(true);
    expect(input.props.submitBehavior).toBe('blurAndSubmit');
    expect(input.props.textAlignVertical).toBe('center');
    expect(input.props.className).toContain('max-h-32');
    expect(input.props.className).not.toContain('h-full');
    expect(input.props.className).toContain('py-0');
    expect(input.props.className).not.toContain('leading-5');
  });

  it('renders optional leading, trailing, and attachments slots for structural preview states', () => {
    const onSendMessage = jest.fn();
    const { getByTestId, queryByText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        leadingActions={<RNText testID="leading-action">leading</RNText>}
        trailingActions={<RNText testID="custom-trailing">custom</RNText>}
        attachmentsTray={<RNText testID="attachments-tray">attachments</RNText>}
      />,
    );

    expect(getByTestId('chat-input-bar-leading-actions')).toBeTruthy();
    expect(getByTestId('chat-input-bar-trailing-actions')).toBeTruthy();
    expect(getByTestId('chat-input-bar-attachments-tray')).toBeTruthy();
    expect(getByTestId('chat-input-bar-row').props.className).toContain('flex-row');
    expect(queryByText('arrow-upward')).toBeNull();
  });

  it('keeps the retained attachment notice inside edit mode and explains disabled actions in the menu', () => {
    const imageReason = 'chat.visionReadiness.editingMessage';
    const documentReason = 'chat.attachments.documentEditingDisabled';
    const audioReason = 'chat.attachments.mediaEditingDisabled';
    const view = render(
      <ChatInputBar onSendMessage={jest.fn()} modeLabel="Edit message" modeDescription="Replace later replies"
        onAttachImages={jest.fn()} onAttachDocuments={jest.fn()} onAttachAudio={jest.fn()}
        imageAttachmentsEnabled={false} imageAttachmentsDisabledReason={imageReason}
        documentAttachmentsEnabled={false} documentAttachmentsDisabledReason={documentReason}
        audioAttachmentsSupported audioAttachmentsEnabled={false} audioAttachmentsDisabledReason={audioReason}
        attachmentsTray={<RNText testID="retained">Reusing one attachment</RNText>} />,
    );
    expect(view.queryByTestId('chat-image-attachment-readiness-text')).toBeNull();
    expect(view.queryByTestId('chat-input-bar-attachments-tray')).toBeNull();
    expect(within(view.getByTestId('chat-regeneration-mode')).getByTestId('retained')).toBeTruthy();
    fireEvent.press(view.getByTestId('chat-attach-menu-button'));
    for (const [type, reason] of [['image', imageReason], ['document', documentReason], ['audio', audioReason]]) {
      const action = view.getByTestId(`chat-attach-${type}-button`);
      expect(action.props.accessibilityState.disabled).toBe(true);
      expect(action.props.accessibilityHint).toBe(reason);
      expect(view.getAllByText(reason).length).toBeGreaterThan(0);
    }
  });

  it('collapses built-in attachment actions behind a single menu button', () => {
    const onAttachImages = jest.fn();
    const onAttachDocuments = jest.fn();
    const onAttachAudio = jest.fn();
    const { getByTestId, queryByTestId } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={onAttachImages}
        onAttachDocuments={onAttachDocuments}
        onAttachAudio={onAttachAudio}
        imageAttachmentsEnabled
        documentAttachmentsEnabled
        audioAttachmentsSupported
        audioAttachmentsEnabled
      />,
    );

    expect(getByTestId('chat-attach-menu-button')).toBeTruthy();
    expect(queryByTestId('chat-attach-image-button')).toBeNull();
    expect(queryByTestId('chat-attach-document-button')).toBeNull();
    expect(queryByTestId('chat-attach-audio-button')).toBeNull();
    expect(queryByTestId('chat-attach-video-button')).toBeNull();

    fireEvent.press(getByTestId('chat-attach-menu-button'));

    expect(getByTestId('chat-attachment-menu-sheet')).toBeTruthy();
    expect(getByTestId('chat-attach-image-button')).toBeTruthy();
    expect(getByTestId('chat-attach-document-button')).toBeTruthy();
    expect(getByTestId('chat-attach-audio-button')).toBeTruthy();
    expect(queryByTestId('chat-attach-video-button')).toBeNull();

    fireEvent.press(getByTestId('chat-attach-image-button'));

    expect(onAttachImages).toHaveBeenCalledTimes(1);
    expect(onAttachDocuments).not.toHaveBeenCalled();
    expect(onAttachAudio).not.toHaveBeenCalled();
    expect(queryByTestId('chat-attachment-menu-sheet')).toBeNull();
  });

  it('shows video limits, allows a clip alone, and blocks sending if vision becomes unavailable', async () => {
    const props = {
      onSendMessage: jest.fn(), onAttachVideo: jest.fn(), onAttachImages: jest.fn(),
      imageAttachmentsEnabled: true, videoAttachmentsEnabled: true,
    };
    const view = render(<ChatInputBar {...props} />);
    fireEvent.press(view.getByTestId('chat-attach-menu-button'));
    const video = view.getByTestId('chat-attach-video-button');
    expect(video.props.accessibilityHint).toBe('chat.attachments.videoLimits');
    fireEvent.press(video);
    expect(props.onAttachVideo).toHaveBeenCalledTimes(1);
    const mediaAttachmentDrafts = [copiedVideoDraft()];
    view.rerender(<ChatInputBar {...props} mediaAttachmentDrafts={mediaAttachmentDrafts} />);
    expect(view.getByText('chat.attachments.videoSilent').props.numberOfLines).toBe(2);
    fireEvent.press(view.getByLabelText('chat.sendAccessibilityLabel'));
    await waitFor(() => expect(props.onSendMessage).toHaveBeenCalledWith(''));
    view.rerender(<ChatInputBar {...props} mediaAttachmentDrafts={mediaAttachmentDrafts} draft="Explain" videoAttachmentsEnabled={false} />);
    fireEvent.press(view.getByLabelText('chat.sendAccessibilityLabel'));
    expect(props.onSendMessage).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByTestId('chat-attach-menu-button'));
    expect(view.queryByTestId('chat-attach-video-button')).toBeNull();
    expect(view.getByTestId('chat-attach-image-button').props.accessibilityState.disabled).toBe(true);
  });

  it('renders document attachment chips and allows attachment-only sends', async () => {
    const onSendMessage = jest.fn().mockResolvedValue(undefined);
    const onAttachDocuments = jest.fn();
    const onRemoveDocumentAttachmentDraft = jest.fn();
    const documentDraft: ChatDocumentAttachmentDraft = {
      id: 'document-1',
      pickerUri: 'content://documents/document-1.txt',
      localUri: 'test-dir/chat-attachments/document-1.txt',
      pathCategory: 'chat_attachment',
      fileName: 'document-1.txt',
      displayName: 'Meeting notes.txt',
      mimeType: 'text/plain',
      sizeBytes: 1536,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
    };

    const { getByLabelText, getByTestId, getByText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        documentAttachmentDrafts={[documentDraft]}
        onAttachDocuments={onAttachDocuments}
        onRemoveDocumentAttachmentDraft={onRemoveDocumentAttachmentDraft}
        documentAttachmentsEnabled
      />,
    );

    fireEvent.press(getByTestId('chat-attach-menu-button'));
    fireEvent.press(getByLabelText('chat.attachments.attachDocumentAccessibilityLabel'));
    expect(onAttachDocuments).toHaveBeenCalledTimes(1);
    expect(getByTestId('chat-document-attachment-chip-0')).toBeTruthy();
    expect(getByText('Meeting notes.txt')).toBeTruthy();
    expect(getByText('1.5 KB')).toBeTruthy();

    fireEvent.press(getByTestId('chat-document-attachment-remove-0'));
    expect(onRemoveDocumentAttachmentDraft).toHaveBeenCalledWith(documentDraft, 0);

    fireEvent.press(getByLabelText('chat.sendAccessibilityLabel'));
    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('');
    });
  });

  function copiedAudioDraft(): ChatMediaAttachmentDraft {
    return {
      id: 'audio-1',
      kind: 'audio',
      pickerUri: 'content://audio/audio-1.mp3',
      localUri: 'test-dir/chat-attachments/audio-1.mp3',
      pathCategory: 'chat_attachment',
      fileName: 'audio-1.mp3',
      displayName: 'Meeting audio.mp3',
      mimeType: 'audio/mpeg',
      sizeBytes: 4096,
      source: 'document_picker',
      createdAt: 1,
      copyStatus: 'copied',
      audio: {
        format: 'mp3',
      },
    };
  }

  it('shows the same localized decimal sizes as storage for documents and audio', () => {
    reactI18nextMock.__setMockLanguage('ru-RU');
    const view = render(<ChatInputBar onSendMessage={jest.fn()} documentAttachmentsEnabled
      documentAttachmentDrafts={[
        { pickerUri: 'content://docs/park', displayName: 'park.txt', sizeBytes: 101, copyStatus: 'copied' },
        { pickerUri: 'content://docs/paper', displayName: 'paper.pdf', sizeBytes: 1_500_000, copyStatus: 'copied' },
      ]}
      audioAttachmentsSupported audioAttachmentsEnabled mediaAttachmentDrafts={[copiedAudioDraft()]} />);
    expect(view.getByText('101 Б')).toBeTruthy();
    expect(view.getByText('1,5 МБ')).toBeTruthy();
    expect(view.getByText('4,1 КБ')).toBeTruthy();
  });

  it('uses translated file types for unnamed attachments without displaying internal identifiers', () => {
    reactI18nextMock.__setMockLanguage('ru');
    for (const key of ['documentLabel', 'audioLabel', 'documentReady'] as const) {
      reactI18nextMock.__setTranslationOverride(`chat.attachments.${key}`, ru.chat.attachments[key], 'ru');
    }
    const view = render(<ChatInputBar onSendMessage={jest.fn()} documentAttachmentsEnabled
      documentAttachmentDrafts={[{ pickerUri: 'content://docs/1', id: 'draft-doc', copyStatus: 'copied' }]}
      audioAttachmentsSupported audioAttachmentsEnabled
      mediaAttachmentDrafts={[{ ...copiedAudioDraft(), displayName: ' ', fileName: undefined }]} />);
    expect(view.getByText('Документ')).toBeTruthy();
    expect(view.getByText('Готово')).toBeTruthy();
    expect(view.getByText('Аудио')).toBeTruthy();
    expect(view.queryByText(/draft-doc|audio-1/)).toBeNull();
  });

  it('explains the one-audio limit on import and recording without cluttering a valid audio draft', () => {
    const record = jest.fn();
    const view = render(<ChatInputBar onSendMessage={jest.fn()} onAttachAudio={jest.fn()} onRecordAudio={record}
      onAttachImages={jest.fn()} imageAttachmentsDisabledReason="chat.visionReadiness.unsupported"
      audioAttachmentsSupported audioAttachmentsEnabled mediaAttachmentDrafts={[copiedAudioDraft()]} />);
    expect(view.queryByText('chat.visionReadiness.unsupported')).toBeNull();
    expect(view.queryByText('chat.attachments.audioLimitReached')).toBeNull();
    fireEvent.press(view.getByTestId('chat-attach-menu-button'));
    expect(view.getAllByText('chat.attachments.audioLimitReached').length).toBeGreaterThan(0);
    for (const id of ['chat-attach-audio-button', 'chat-record-audio-button']) {
      expect(view.getByTestId(id).props.accessibilityState.disabled).toBe(true);
      expect(view.getByTestId(id).props.accessibilityHint).toBe('chat.attachments.audioLimitReached');
    }
    expect(view.queryByText('chat.attachments.audioModelUnsupported')).toBeNull();
    fireEvent.press(view.getByTestId('chat-record-audio-button'));
    expect(record).not.toHaveBeenCalled();
  });

  it.each(['audioRecording.cleanupPending', 'audioRecording.errors.storage_failed'])(
    'explains %s on the recorder without blocking file selection', reason => {
      const record = jest.fn();
      const view = render(<ChatInputBar onSendMessage={jest.fn()} onAttachAudio={jest.fn()} onRecordAudio={record}
        audioAttachmentsSupported audioAttachmentsEnabled recordingDisabledReason={reason} />);
      fireEvent.press(view.getByTestId('chat-attach-menu-button'));
      expect(view.getByTestId('chat-attach-audio-button').props.accessibilityState.disabled).toBe(false);
      const item = view.getByTestId('chat-record-audio-button');
      expect(item.props.accessibilityHint).toBe(reason);
      expect(item.props.accessibilityState.disabled).toBe(true);
      fireEvent.press(item);
      expect(record).not.toHaveBeenCalled();
      expect(view.getByTestId('chat-attachment-menu-sheet')).toBeTruthy();
    });

  it('blocks media attachment-only sends while preserving text fallback when the draft modality is disabled', async () => {
    const onSendMessage = jest.fn().mockResolvedValue(undefined);
    const audioDraft = copiedAudioDraft();

    const { getByPlaceholderText, getByLabelText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        mediaAttachmentDrafts={[audioDraft]}
        onAttachAudio={jest.fn()}
        audioAttachmentsSupported
        audioAttachmentsEnabled={false}
        audioAttachmentsDisabledReason="chat.attachments.audioRuntimeUnavailable"
      />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: '',
      },
    });
    fireEvent.press(getByLabelText('chat.sendAccessibilityLabel'));

    expect(onSendMessage).not.toHaveBeenCalled();

    fireEvent.changeText(input, 'Send text without audio');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Send text without audio',
      },
    });

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('Send text without audio');
    });
  });

  it('shows a disabled explicit recorder with the model reason without starting a microphone', () => {
    const record = jest.fn();
    const view = render(<ChatInputBar onSendMessage={jest.fn()} onAttachAudio={jest.fn()} onRecordAudio={record}
      audioAttachmentsSupported={false} audioAttachmentsEnabled={false}
      audioAttachmentsDisabledReason="chat.attachments.audioModelUnsupported" />);
    fireEvent.press(view.getByTestId('chat-attach-menu-button'));
    expect(view.getByTestId('chat-record-audio-button').props.accessibilityState.disabled).toBe(true);
    expect(view.getByText('chat.attachments.audioModelUnsupported')).toBeTruthy();
    fireEvent.press(view.getByTestId('chat-record-audio-button'));
    expect(record).not.toHaveBeenCalled();
  });

  it('opens the explicit recorder from the existing attachment menu when audio is ready', async () => {
    const record = jest.fn(async () => undefined);
    const view = render(<ChatInputBar onSendMessage={jest.fn()} onAttachAudio={jest.fn()} onRecordAudio={record}
      audioAttachmentsSupported audioAttachmentsEnabled />);
    expect(record).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('chat-attach-menu-button'));
    fireEvent.press(view.getByTestId('chat-record-audio-button'));
    await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    expect(view.queryByTestId('chat-attachment-menu-sheet')).toBeNull();
  });

  it('keeps supported-but-not-ready audio hints scoped to the audio menu action', () => {
    const { getByLabelText, getByTestId, getByText, queryByTestId, queryByText } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachAudio={jest.fn()}
        audioAttachmentsSupported
        audioAttachmentsEnabled={false}
        audioAttachmentsDisabledReason="chat.attachments.audioRuntimeUnavailable"
      />,
    );

    expect(queryByTestId('chat-image-attachment-readiness-text')).toBeNull();
    expect(queryByText('chat.attachments.audioRuntimeUnavailable')).toBeNull();

    fireEvent.press(getByTestId('chat-attach-menu-button'));

    expect(getByLabelText('chat.attachments.attachAudioAccessibilityLabel').props.accessibilityHint)
      .toBe('chat.attachments.audioRuntimeUnavailable');
    expect(getByText('chat.attachments.audioRuntimeUnavailable')).toBeTruthy();
    expect(queryByTestId('chat-image-attachment-readiness-text')).toBeNull();
  });

  it('hides audio actions and audio readiness copy for models without audio capability', () => {
    const { getByTestId, queryByTestId, queryByText } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        onAttachDocuments={jest.fn()}
        onAttachAudio={jest.fn()}
        imageAttachmentsEnabled
        documentAttachmentsEnabled
        audioAttachmentsSupported={false}
        audioAttachmentsEnabled={false}
        audioAttachmentsDisabledReason="chat.attachments.audioModelUnsupported"
      />,
    );

    expect(queryByTestId('chat-image-attachment-readiness-text')).toBeNull();
    expect(queryByText('chat.attachments.audioModelUnsupported')).toBeNull();

    fireEvent.press(getByTestId('chat-attach-menu-button'));

    expect(getByTestId('chat-attach-image-button')).toBeTruthy();
    expect(getByTestId('chat-attach-document-button')).toBeTruthy();
    expect(queryByTestId('chat-attach-audio-button')).toBeNull();
    expect(queryByText('chat.attachments.audioModelUnsupported')).toBeNull();
  });

  it('renders a retained attachments tray and allows blank sends when explicitly enabled', async () => {
    const onSendMessage = jest.fn();
    const { getByPlaceholderText, getByTestId, getByText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        allowEmptyMessageSend
        attachmentsTray={<RNText testID="retained-attachments-tray">Retained attachments stay attached</RNText>}
      />,
    );

    expect(getByTestId('chat-input-bar-attachments-tray')).toBeTruthy();
    expect(getByTestId('retained-attachments-tray')).toBeTruthy();
    expect(getByText('Retained attachments stay attached')).toBeTruthy();

    fireEvent(getByPlaceholderText('chat.inputPlaceholder'), 'submitEditing', {
      nativeEvent: {
        text: '',
      },
    });

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('');
    });
  });

  it('blocks retained attachment sends while the parent marks send disabled', () => {
    const onSendMessage = jest.fn();
    const { getByPlaceholderText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        allowEmptyMessageSend
        sendDisabled
        attachmentsTray={<RNText testID="retained-attachments-tray">Retained attachments wait for vision</RNText>}
      />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: '',
      },
    });
    fireEvent.changeText(input, 'Text while image is retained');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Text while image is retained',
      },
    });

    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('renders image attachment previews and removes a selected draft', () => {
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.previewIndexedAccessibilityLabel',
      'Attached image {{index}} of {{count}} preview',
    );
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.removeImageIndexedAccessibilityLabel',
      'Remove attached image {{index}} of {{count}}',
    );
    const onRemoveAttachmentDraft = jest.fn();
    const drafts: AttachmentDraft[] = [
      {
        id: 'draft-1',
        pickerUri: 'ph://library-image-1',
        previewUri: 'file:///document/chat-attachments/draft-1.jpg',
        thumbnailUri: 'file:///document/chat-attachments/draft-1-thumb.jpg',
        mediaType: 'image/jpeg',
        width: 1024,
        height: 768,
        copyStatus: 'copied',
      },
    ];

    const { getByTestId, getByLabelText } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        onRemoveAttachmentDraft={onRemoveAttachmentDraft}
        attachmentDrafts={drafts}
        imageAttachmentsEnabled
      />,
    );

    expect(getByTestId('chat-image-attachments-tray')).toBeTruthy();
    expect(getByTestId('chat-image-attachment-preview-0').props.source).toEqual({
      uri: 'file:///document/chat-attachments/draft-1-thumb.jpg',
    });
    expect(getByLabelText('Attached image 1 of 1 preview')).toBeTruthy();

    fireEvent.press(getByLabelText('Remove attached image 1 of 1'));

    expect(onRemoveAttachmentDraft).toHaveBeenCalledWith(drafts[0], 0);
  });

  it('falls back from a corrupt thumbnail to preview and local attachment URIs', () => {
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.previewUnavailableIndexedAccessibilityLabel',
      'Attached image {{index}} of {{count}} preview unavailable',
    );
    const drafts: AttachmentDraft[] = [
      {
        id: 'draft-fallback',
        pickerUri: 'ph://library-image-fallback',
        thumbnailUri: 'file:///document/chat-attachments/draft-fallback-thumb.jpg',
        previewUri: 'file:///document/chat-attachments/draft-fallback-preview.jpg',
        localUri: 'file:///document/chat-attachments/draft-fallback-local.jpg',
        mediaType: 'image/jpeg',
        copyStatus: 'copied',
      },
    ];

    const { getByLabelText, getByTestId, queryByTestId } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        attachmentDrafts={drafts}
        imageAttachmentsEnabled
      />,
    );

    expect(getByTestId('chat-image-attachment-preview-0').props.source).toEqual({
      uri: 'file:///document/chat-attachments/draft-fallback-thumb.jpg',
    });

    fireEvent(getByTestId('chat-image-attachment-preview-0'), 'error');

    expect(getByTestId('chat-image-attachment-preview-0').props.source).toEqual({
      uri: 'file:///document/chat-attachments/draft-fallback-preview.jpg',
    });

    fireEvent(getByTestId('chat-image-attachment-preview-0'), 'error');

    expect(getByTestId('chat-image-attachment-preview-0').props.source).toEqual({
      uri: 'file:///document/chat-attachments/draft-fallback-local.jpg',
    });

    fireEvent(getByTestId('chat-image-attachment-preview-0'), 'error');

    expect(queryByTestId('chat-image-attachment-preview-0')).toBeNull();
    expect(getByTestId('chat-image-attachment-unavailable-preview-0').props.accessibilityState).toEqual({ disabled: true });
    expect(getByLabelText('Attached image 1 of 1 preview unavailable')).toBeTruthy();
  });

  it('skips empty preview candidates and collapses duplicate attachment URIs', () => {
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.previewUnavailableIndexedAccessibilityLabel',
      'Attached image {{index}} of {{count}} preview unavailable',
    );
    const drafts: AttachmentDraft[] = [
      {
        id: 'draft-duplicate',
        pickerUri: 'ph://library-image-duplicate',
        thumbnailUri: ' ',
        previewUri: 'file:///document/chat-attachments/draft-duplicate.jpg',
        localUri: 'file:///document/chat-attachments/draft-duplicate.jpg',
        mediaType: 'image/jpeg',
        copyStatus: 'copied',
      },
      {
        id: 'draft-local-only',
        pickerUri: 'ph://library-image-local-only',
        thumbnailUri: '',
        previewUri: '',
        localUri: 'file:///document/chat-attachments/draft-local-only.jpg',
        mediaType: 'image/jpeg',
        copyStatus: 'copied',
      },
      {
        id: 'draft-empty',
        pickerUri: 'ph://library-image-empty',
        thumbnailUri: '',
        previewUri: ' ',
        mediaType: 'image/jpeg',
        copyStatus: 'copied',
      },
    ];

    const { getByLabelText, getByTestId, queryByTestId } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        attachmentDrafts={drafts}
        imageAttachmentsEnabled
      />,
    );

    expect(getByTestId('chat-image-attachment-preview-0').props.source).toEqual({
      uri: 'file:///document/chat-attachments/draft-duplicate.jpg',
    });
    expect(getByTestId('chat-image-attachment-preview-1').props.source).toEqual({
      uri: 'file:///document/chat-attachments/draft-local-only.jpg',
    });
    expect(queryByTestId('chat-image-attachment-preview-2')).toBeNull();
    expect(getByLabelText('Attached image 3 of 3 preview unavailable')).toBeTruthy();

    fireEvent(getByTestId('chat-image-attachment-preview-0'), 'error');

    expect(queryByTestId('chat-image-attachment-preview-0')).toBeNull();
    expect(getByLabelText('Attached image 1 of 3 preview unavailable')).toBeTruthy();
  });

  it('marks failed attachment previews with a distinct id, localized label, and disabled state', () => {
    reactI18nextMock.__setTranslationOverride('chat.attachments.tooLarge', 'Attachment is too large');
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.failedPreviewIndexedAccessibilityLabel',
      'Failed attached image {{index}} of {{count}}: {{reason}}',
    );
    const failedDraft: AttachmentDraft = {
      id: 'draft-too-large',
      pickerUri: 'ph://library-image-too-large',
      previewUri: 'ph://library-image-too-large',
      mediaType: 'image/jpeg',
      copyStatus: 'failed',
      errorReason: 'too_large',
    };

    const { getByLabelText, getByTestId, getByText, queryByTestId } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        attachmentDrafts={[failedDraft]}
        imageAttachmentsEnabled
      />,
    );

    const failedPreview = getByTestId('chat-image-attachment-failed-preview-0');

    expect(queryByTestId('chat-image-attachment-preview-0')).toBeNull();
    expect(getByLabelText('Failed attached image 1 of 1: Attachment is too large')).toBe(failedPreview);
    expect(failedPreview.props.accessibilityRole).toBe('image');
    expect(failedPreview.props.accessibilityState).toEqual({ disabled: true });
    expect(getByText('Attachment is too large')).toBeTruthy();
  });

  it('uses distinct indexed accessibility labels for multiple failed attachment previews', () => {
    reactI18nextMock.__setTranslationOverride('chat.attachments.copyFailed', 'Copy failed');
    reactI18nextMock.__setTranslationOverride('chat.attachments.tooLarge', 'Attachment is too large');
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.failedPreviewIndexedAccessibilityLabel',
      'Failed attached image {{index}} of {{count}}: {{reason}}',
    );
    const failedCopyDraft: AttachmentDraft = {
      id: 'draft-copy-failed',
      pickerUri: 'ph://library-image-copy-failed',
      previewUri: 'ph://library-image-copy-failed',
      mediaType: 'image/jpeg',
      copyStatus: 'failed',
      errorReason: 'copy_failed',
    };
    const failedTooLargeDraft: AttachmentDraft = {
      id: 'draft-too-large',
      pickerUri: 'ph://library-image-too-large',
      previewUri: 'ph://library-image-too-large',
      mediaType: 'image/jpeg',
      copyStatus: 'failed',
      errorReason: 'too_large',
    };

    const { getByLabelText, getByTestId, queryByLabelText } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        attachmentDrafts={[failedCopyDraft, failedTooLargeDraft]}
        imageAttachmentsEnabled
      />,
    );

    expect(getByLabelText('Failed attached image 1 of 2: Copy failed')).toBe(getByTestId('chat-image-attachment-failed-preview-0'));
    expect(getByLabelText('Failed attached image 2 of 2: Attachment is too large')).toBe(getByTestId('chat-image-attachment-failed-preview-1'));
    expect(queryByLabelText('Copy failed')).toBeNull();
    expect(queryByLabelText('Attachment is too large')).toBeNull();
  });

  it('surfaces both too-large and copy failures when persistent drafts fail for mixed reasons', () => {
    reactI18nextMock.__setTranslationOverride(
      'chat.attachments.mixedFailures',
      'Attachment is too large. Copy failed.',
    );
    const failedCopyDraft: AttachmentDraft = {
      id: 'draft-copy-failed',
      pickerUri: 'ph://library-image-copy-failed',
      previewUri: 'ph://library-image-copy-failed',
      mediaType: 'image/jpeg',
      copyStatus: 'failed',
      errorReason: 'copy_failed',
    };
    const failedTooLargeDraft: AttachmentDraft = {
      id: 'draft-too-large',
      pickerUri: 'ph://library-image-too-large',
      previewUri: 'ph://library-image-too-large',
      mediaType: 'image/jpeg',
      copyStatus: 'failed',
      errorReason: 'too_large',
    };

    const { getByText, queryByText } = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        attachmentDrafts={[failedCopyDraft, failedTooLargeDraft]}
        imageAttachmentsEnabled
      />,
    );

    expect(getByText('Attachment is too large. Copy failed.')).toBeTruthy();
    expect(queryByText('chat.attachments.tooLarge')).toBeNull();
    expect(queryByText('chat.attachments.copyFailed')).toBeNull();
  });

  it('disables image picking and shows the limit once four drafts are selected', () => {
    const restorePlatform = mockPlatformOS('android');
    const onAttachImages = jest.fn();
    const drafts: AttachmentDraft[] = Array.from({ length: 4 }, (_, index) => ({
      id: `draft-${index}`,
      pickerUri: `ph://library-image-${index}`,
      previewUri: `file:///document/chat-attachments/draft-${index}.jpg`,
      copyStatus: 'copied',
    }));

    try {
      const { getByLabelText, getByTestId, getAllByText } = render(
        <ChatInputBar
          onSendMessage={jest.fn()}
          onAttachImages={onAttachImages}
          attachmentDrafts={drafts}
          imageAttachmentsEnabled
        />,
      );

      fireEvent.press(getByTestId('chat-attach-menu-button'));
      const attachButton = getByLabelText('chat.attachments.attachImageAccessibilityLabel');

      expect(attachButton.props.accessibilityState).toEqual({ selected: false, disabled: true });
      expect(attachButton.props.accessibilityHint).toBe('chat.attachments.limitReached');
      expect(getByTestId('chat-image-attachment-readiness-text').props.accessibilityLiveRegion).toBe('polite');
      expect(getByTestId('chat-image-attachment-readiness-text').props.role).toBe('status');
      expect(getAllByText('chat.attachments.limitReached').length).toBeGreaterThan(0);

      fireEvent.press(attachButton);

      expect(onAttachImages).not.toHaveBeenCalled();
    } finally {
      restorePlatform();
    }
  });

  it.each([
    'chat.visionReadiness.noModel',
    'chat.visionReadiness.unsupported',
  ])('defers %s advice until the attachment menu opens', (reason) => {
    const screen = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        imageAttachmentsEnabled={false}
        imageAttachmentsDisabledReason={reason}
      />,
    );
    expect(screen.queryByText(reason)).toBeNull();
    fireEvent.press(screen.getByTestId('chat-attach-menu-button'));
    expect(screen.getByLabelText('chat.attachments.attachImageAccessibilityLabel').props.accessibilityHint)
      .toBe(reason);
    expect(screen.getAllByText(reason).length).toBeGreaterThan(0);
  });

  it('keeps attachment controls disabled with every non-ready readiness explanation', () => {
    const restorePlatform = mockPlatformOS('android');
    const readinessKeys = [
      'chat.visionReadiness.missingProjector',
      'chat.visionReadiness.ambiguousProjector',
      'chat.visionReadiness.projectorDownloading',
      'chat.visionReadiness.failed',
      'chat.visionReadiness.noModel',
      'chat.visionReadiness.editingMessage',
      'chat.visionReadiness.unsupported',
    ];

    try {
      for (const readinessKey of readinessKeys) {
        const onAttachImages = jest.fn();
        const { getByLabelText, getByTestId, getAllByText, unmount } = render(
          <ChatInputBar
            onSendMessage={jest.fn()}
            onAttachImages={onAttachImages}
            imageAttachmentsEnabled={false}
            imageAttachmentsDisabledReason={readinessKey}
          />,
        );

        fireEvent.press(getByTestId('chat-attach-menu-button'));
        const attachButton = getByLabelText('chat.attachments.attachImageAccessibilityLabel');

        expect(attachButton.props.accessibilityState).toEqual({ selected: false, disabled: true });
        expect(attachButton.props.accessibilityHint).toBe(readinessKey);
        expect(getByTestId('chat-image-attachment-readiness-text')).toBeTruthy();
        expect(getByTestId('chat-image-attachment-readiness-text').props.accessibilityLiveRegion).toBe('polite');
        expect(getByTestId('chat-image-attachment-readiness-text').props.role).toBe('status');
        expect(getAllByText(readinessKey).length).toBeGreaterThan(0);

        fireEvent.press(attachButton);

        expect(onAttachImages).not.toHaveBeenCalled();
        unmount();
      }
    } finally {
      restorePlatform();
    }
  });

  it.each([
    'chat.visionReadiness.ready',
    'chat.visionReadiness.textOnly',
    'chat.visionReadiness.initializing',
  ])('keeps passive image readiness %s out of persistent composer space', (readinessKey) => {
    const screen = render(
      <ChatInputBar
        onSendMessage={jest.fn()}
        onAttachImages={jest.fn()}
        imageAttachmentsEnabled={false}
        imageAttachmentsDisabledReason={readinessKey}
      />,
    );

    expect(screen.queryByTestId('chat-image-attachment-readiness-text')).toBeNull();

    fireEvent.press(screen.getByTestId('chat-attach-menu-button'));
    expect(screen.getByLabelText('chat.attachments.attachImageAccessibilityLabel').props.accessibilityHint)
      .toBe(readinessKey);
  });

  it.each([
    'chat.visionReadiness.initializing',
    'chat.visionReadiness.unsupported',
  ])('keeps the %s warning visible for a selected image', (reason) => {
    const screen = render(
      <ChatInputBar onSendMessage={jest.fn()} onAttachImages={jest.fn()}
        attachmentDrafts={[{ id: 'selected', pickerUri: 'file:///a.jpg', previewUri: 'file:///a.jpg', copyStatus: 'copied' }]}
        imageAttachmentsEnabled={false} imageAttachmentsDisabledReason={reason} />,
    );
    expect(screen.getByTestId('chat-image-attachment-readiness-text').props.children)
      .toBe(reason);
  });

  it.each([
    ['image', 'isImageAttachmentActionBusy', 'preparingImage'],
    ['document', 'isDocumentAttachmentActionBusy', 'preparingDocument'],
    ['audio', 'isAudioAttachmentActionBusy', 'preparingAudio'],
    ['video', 'isVideoAttachmentActionBusy', 'preparingVideo'],
  ] as const)('explicitly clears the Android busy state when the %s picker finishes', (kind, busyProp, hint) => {
    const restorePlatform = mockPlatformOS('android');
    try {
      const props = {
        onSendMessage: jest.fn(),
        onAttachImages: jest.fn(),
        onAttachDocuments: jest.fn(),
        onAttachAudio: jest.fn(),
        onAttachVideo: jest.fn(),
        videoAttachmentsEnabled: true,
        imageAttachmentsEnabled: true,
        documentAttachmentsEnabled: true,
        audioAttachmentsSupported: true,
        audioAttachmentsEnabled: true,
      };
      const view = render(<ChatInputBar {...props} {...{ [busyProp]: true }} />);
      const menu = () => view.getByTestId('chat-attach-menu-button');
      expect(menu().props.accessibilityState).toMatchObject({ busy: true });
      expect(menu().props.accessibilityHint).toBe(`chat.attachments.${hint}`);

      view.rerender(<ChatInputBar {...props} />);
      expect(menu().props.accessibilityState).toMatchObject({ busy: false });
      expect(menu().props.accessibilityHint).toBeUndefined();
      expect(view.queryByTestId(`chat-${kind}-attachment-busy-indicator`)).toBeNull();
      fireEvent.press(menu());
      expect(view.getByTestId(`chat-attach-${kind}-button`).props.accessibilityState.disabled).toBe(false);
    } finally {
      restorePlatform();
    }
  });

  it('shows a busy attachment affordance while the image picker or copy is running', () => {
    const restorePlatform = mockPlatformOS('android');
    const onAttachImages = jest.fn();

    try {
      const { getByLabelText, getByTestId, getAllByText } = render(
        <ChatInputBar
          onSendMessage={jest.fn()}
          onAttachImages={onAttachImages}
          imageAttachmentsEnabled
          isImageAttachmentActionBusy
        />,
      );

      fireEvent.press(getByTestId('chat-attach-menu-button'));
      const attachButton = getByLabelText('chat.attachments.attachImageAccessibilityLabel');

      expect(attachButton.props.accessibilityHint).toBe('chat.attachments.preparingImage');
      expect(attachButton.props.accessibilityState).toEqual({ selected: false, disabled: true, busy: true });
      expect(getByTestId('chat-image-attachment-busy-indicator')).toBeTruthy();
      expect(getByTestId('chat-image-attachment-busy-indicator').props.accessibilityLiveRegion).toBe('polite');
      expect(getByTestId('chat-image-attachment-busy-indicator').props.accessibilityState).toEqual({ busy: true });
      expect(getByTestId('chat-image-attachment-busy-spinner')).toBeTruthy();
      expect(getAllByText('chat.attachments.preparingImage').length).toBeGreaterThan(0);

      fireEvent.press(attachButton);

      expect(onAttachImages).not.toHaveBeenCalled();
    } finally {
      restorePlatform();
    }
  });

  it('announces attachment helper and busy changes on iOS without duplicate rerender announcements', () => {
    const restorePlatform = mockPlatformOS('ios');
    const drafts: AttachmentDraft[] = Array.from({ length: 4 }, (_, index) => ({
      id: `draft-${index}`,
      pickerUri: `ph://library-image-${index}`,
      previewUri: `file:///document/chat-attachments/draft-${index}.jpg`,
      copyStatus: 'copied',
    }));

    try {
      const screen = render(
        <ChatInputBar
          onSendMessage={jest.fn()}
          onAttachImages={jest.fn()}
          imageAttachmentsEnabled={false}
          imageAttachmentsDisabledReason="chat.visionReadiness.missingProjector"
        />,
      );

      expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledTimes(1);
      expect(AccessibilityInfo.announceForAccessibility)
        .toHaveBeenLastCalledWith('chat.visionReadiness.missingProjector');

      screen.rerender(
        <ChatInputBar
          onSendMessage={jest.fn()}
          onAttachImages={jest.fn()}
          imageAttachmentsEnabled={false}
          imageAttachmentsDisabledReason="chat.visionReadiness.missingProjector"
        />,
      );

      expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledTimes(1);

      screen.rerender(
        <ChatInputBar
          onSendMessage={jest.fn()}
          onAttachImages={jest.fn()}
          imageAttachmentsEnabled
          isImageAttachmentActionBusy
        />,
      );

      expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledTimes(2);
      expect(AccessibilityInfo.announceForAccessibility)
        .toHaveBeenLastCalledWith('chat.attachments.preparingImage');

      screen.rerender(
        <ChatInputBar
          onSendMessage={jest.fn()}
          onAttachImages={jest.fn()}
          attachmentDrafts={drafts}
          imageAttachmentsEnabled
        />,
      );

      expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledTimes(3);
      expect(AccessibilityInfo.announceForAccessibility)
        .toHaveBeenLastCalledWith('chat.attachments.limitReached');
      expect(screen.getByTestId('chat-image-attachment-readiness-text').props.accessibilityLiveRegion).toBeUndefined();
    } finally {
      restorePlatform();
    }
  });

  it('blocks send and keeps the draft while an image attachment action is busy', () => {
    const onSendMessage = jest.fn();
    const { getByPlaceholderText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        isImageAttachmentActionBusy
      />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');
    fireEvent.changeText(input, 'Describe this pending image');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Describe this pending image',
      },
    });

    expect(onSendMessage).not.toHaveBeenCalled();
    expect(getByPlaceholderText('chat.inputPlaceholder').props.value).toBe('Describe this pending image');
  });

  it('allows text-only send when copied drafts exist after vision readiness turns off', async () => {
    const onSendMessage = jest.fn();
    const copiedDraft: AttachmentDraft = {
      ...copiedDraftImageAttachment,
    };

    const { getByPlaceholderText, queryByTestId } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        onAttachImages={jest.fn()}
        attachmentDrafts={[copiedDraft]}
        imageAttachmentsEnabled={false}
        imageAttachmentsDisabledReason="chat.visionReadiness.textOnly"
      />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');
    fireEvent.changeText(input, 'Send text only');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Send text only',
      },
    });

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('Send text only');
    });
    expect(queryByTestId('chat-image-attachment-readiness-text')).toBeNull();
    expect(getByPlaceholderText('chat.inputPlaceholder').props.value).toBe('');
  });

  it('allows text-only send when disabled stale failed or unsendable drafts exist', async () => {
    const onSendMessage = jest.fn();
    const failedDraft: AttachmentDraft = {
      pickerUri: 'ph://library-image-failed',
      previewUri: 'ph://library-image-failed',
      mediaType: 'image/jpeg',
      copyStatus: 'failed',
      errorReason: 'copy_failed',
    };
    const unsendableDraft: AttachmentDraft = {
      id: 'draft-unsendable',
      pickerUri: 'ph://library-image-unsendable',
      previewUri: 'test-dir/chat-attachments/draft-unsendable.jpg',
      mediaType: 'image/jpeg',
      copyStatus: 'copied',
    };

    const { getByPlaceholderText, queryByTestId } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        onAttachImages={jest.fn()}
        attachmentDrafts={[failedDraft, unsendableDraft]}
        imageAttachmentsEnabled={false}
        imageAttachmentsDisabledReason="chat.visionReadiness.textOnly"
      />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');
    fireEvent.changeText(input, 'Send text only');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Send text only',
      },
    });

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('Send text only');
    });
    expect(queryByTestId('chat-image-attachment-readiness-text')).toBeNull();
    expect(getByPlaceholderText('chat.inputPlaceholder').props.value).toBe('');
  });

  it('does not send image-only drafts when image attachments are disabled', async () => {
    const onSendMessage = jest.fn();
    const copiedDraft: AttachmentDraft = {
      id: 'draft-1',
      pickerUri: 'ph://library-image-1',
      previewUri: 'test-dir/chat-attachments/draft-1.jpg',
      localUri: 'test-dir/chat-attachments/draft-1.jpg',
      pathCategory: 'chat_attachment',
      fileName: 'draft-1.jpg',
      mediaType: 'image/jpeg',
      copyStatus: 'copied',
    };

    const { getByPlaceholderText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        onAttachImages={jest.fn()}
        attachmentDrafts={[copiedDraft]}
        imageAttachmentsEnabled={false}
        imageAttachmentsDisabledReason="chat.visionReadiness.textOnly"
      />,
    );

    fireEvent(getByPlaceholderText('chat.inputPlaceholder'), 'submitEditing', {
      nativeEvent: {
        text: '',
      },
    });

    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('allows sending ready image drafts without text when vision is enabled', async () => {
    const onSendMessage = jest.fn();
    const copiedDraft: AttachmentDraft = {
      ...copiedDraftImageAttachment,
    };
    expect(getSendableDraftImageAttachments([copiedDraft])).toHaveLength(1);

    const { getByPlaceholderText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        onAttachImages={jest.fn()}
        attachmentDrafts={[copiedDraft]}
        imageAttachmentsEnabled
      />,
    );

    fireEvent(getByPlaceholderText('chat.inputPlaceholder'), 'submitEditing', {
      nativeEvent: {
        text: '',
      },
    });

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('');
    });
  });

  it('allows text send while failed-only image drafts remain visible', async () => {
    const onSendMessage = jest.fn();
    const failedDraft: AttachmentDraft = {
      pickerUri: 'ph://library-image-failed',
      previewUri: 'ph://library-image-failed',
      mediaType: 'image/jpeg',
      copyStatus: 'failed',
      errorReason: 'copy_failed',
    };

    const { getByPlaceholderText, getByText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        onAttachImages={jest.fn()}
        attachmentDrafts={[failedDraft]}
        imageAttachmentsEnabled
      />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');
    fireEvent.changeText(input, 'Describe this image');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Describe this image',
      },
    });

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('Describe this image');
    });
    expect(getByText('chat.attachments.copyFailed')).toBeTruthy();
    expect(getByPlaceholderText('chat.inputPlaceholder').props.value).toBe('');
  });

  it('allows copied image sends when failed drafts are also present', async () => {
    const onSendMessage = jest.fn();
    const copiedDraft: AttachmentDraft = {
      ...copiedDraftImageAttachment,
    };
    const failedDraft: AttachmentDraft = {
      pickerUri: 'ph://library-image-failed',
      previewUri: 'ph://library-image-failed',
      mediaType: 'image/jpeg',
      copyStatus: 'failed',
      errorReason: 'copy_failed',
    };

    const { getByPlaceholderText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        onAttachImages={jest.fn()}
        attachmentDrafts={[copiedDraft, failedDraft]}
        imageAttachmentsEnabled
      />,
    );

    fireEvent(getByPlaceholderText('chat.inputPlaceholder'), 'submitEditing', {
      nativeEvent: {
        text: '',
      },
    });

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('');
    });
  });

  it('blocks text send while a nonfailed image draft is not sendable yet', async () => {
    const onSendMessage = jest.fn();
    const pendingDraft: AttachmentDraft = {
      id: 'draft-pending',
      pickerUri: 'ph://library-image-pending',
      previewUri: 'ph://library-image-pending',
      mediaType: 'image/jpeg',
      copyStatus: 'pending',
    };

    const { getByPlaceholderText } = render(
      <ChatInputBar
        onSendMessage={onSendMessage}
        onAttachImages={jest.fn()}
        attachmentDrafts={[pendingDraft]}
        imageAttachmentsEnabled
      />,
    );

    const input = getByPlaceholderText('chat.inputPlaceholder');
    fireEvent.changeText(input, 'Wait for this image');
    fireEvent(input, 'submitEditing', {
      nativeEvent: {
        text: 'Wait for this image',
      },
    });

    expect(onSendMessage).not.toHaveBeenCalled();
    expect(getByPlaceholderText('chat.inputPlaceholder').props.value).toBe('Wait for this image');
  });

});
