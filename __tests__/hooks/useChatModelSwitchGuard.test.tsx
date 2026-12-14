import { renderHook } from '@testing-library/react-native';
import type { TFunction } from 'i18next';
import { Alert } from 'react-native';
import { confirmChatModelSwitch, useChatModelSwitchGuard } from '../../src/hooks/useChatModelSwitchGuard';

const mockState = {
  activeThreadId: 'chat' as string | null,
  newThreadRevision: 1,
  threads: { chat: { modelId: 'org/a' } },
};

jest.mock('../../src/store/chatStore', () => ({
  useChatStore: { getState: () => mockState },
}));

const t = ((key: string) => key) as unknown as TFunction;
const empty: readonly unknown[] = [];

function mountGuard(images = empty, documents = empty, media = empty) {
  const threadId = mockState.activeThreadId;
  return renderHook(
    (props: { images: readonly unknown[]; documents: readonly unknown[]; media: readonly unknown[] }) => (
      useChatModelSwitchGuard(threadId, 1, 'org/a', props.images, props.documents, props.media)
    ),
    { initialProps: { images, documents, media } },
  );
}

describe('confirmChatModelSwitch', () => {
  let alert: jest.SpiedFunction<typeof Alert.alert>;
  const proceed = jest.fn();

  beforeEach(() => {
    proceed.mockClear();
    mockState.activeThreadId = 'chat';
    mockState.newThreadRevision = 1;
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });

  afterEach(() => { alert.mockRestore(); });

  it('skips the dialog for text-only drafts and the current model', () => {
    confirmChatModelSwitch(t, 'org/b', proceed);
    mountGuard([{}]);
    confirmChatModelSwitch(t, 'org/a', proceed);
    expect(proceed).toHaveBeenCalledTimes(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it('requires explicit confirmation to switch an existing conversation', () => {
    mountGuard(empty, [{}]);
    confirmChatModelSwitch(t, 'org/b', proceed);
    expect(alert).toHaveBeenCalledWith(
      'chat.modelSelector.discardAttachmentsTitle',
      'chat.modelSelector.discardAttachmentsMessage',
      expect.any(Array),
    );
    const buttons = alert.mock.calls[0]?.[2];
    expect(buttons?.[0].style).toBe('cancel');
    expect(proceed).not.toHaveBeenCalled();
    buttons?.[1].onPress?.();
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it('invalidates confirmation if the draft is replaced at the same length or unmounted', () => {
    const view = mountGuard([{}]);
    confirmChatModelSwitch(t, 'org/b', proceed);
    view.rerender({ images: [{}], documents: empty, media: empty });
    alert.mock.calls[0]?.[2]?.[1].onPress?.();
    confirmChatModelSwitch(t, 'org/b', proceed);
    view.unmount();
    alert.mock.calls[1]?.[2]?.[1].onPress?.();
    expect(proceed).not.toHaveBeenCalled();
  });

  it('checks the current chat and new-thread revision even before React updates', () => {
    mountGuard(empty, empty, [{}]);
    confirmChatModelSwitch(t, 'org/b', proceed);
    mockState.activeThreadId = 'other';
    alert.mock.calls[0]?.[2]?.[1].onPress?.();
    mockState.activeThreadId = 'chat';
    confirmChatModelSwitch(t, 'org/b', proceed);
    mockState.newThreadRevision += 1;
    alert.mock.calls[1]?.[2]?.[1].onPress?.();
    expect(proceed).not.toHaveBeenCalled();
  });

  it('only prompts on the explicit Chat action when an existing thread keeps its draft', () => {
    mountGuard(empty, empty, [{}]);
    confirmChatModelSwitch(t, 'org/b', proceed, 'load');
    confirmChatModelSwitch(t, 'org/a', proceed, 'unload');
    expect(alert).not.toHaveBeenCalled();
    confirmChatModelSwitch(t, 'org/b', proceed);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(proceed).toHaveBeenCalledTimes(2);
  });

  it('protects a new draft before loading another model, unloading or removing its owner', () => {
    mockState.activeThreadId = null;
    mountGuard([{}]);
    confirmChatModelSwitch(t, 'org/b', proceed, 'unload');
    expect(alert).not.toHaveBeenCalled();
    confirmChatModelSwitch(t, 'org/b', proceed, 'load');
    expect(proceed).toHaveBeenCalledTimes(1);
    alert.mock.calls[0]?.[2]?.[1].onPress?.();
    expect(proceed).toHaveBeenCalledTimes(2);

    confirmChatModelSwitch(t, 'org/a', proceed, 'unload');
    expect(alert.mock.calls[1]?.[0]).toBe('chat.modelSelector.discardAttachmentsUnloadTitle');
    mockState.newThreadRevision += 1;
    alert.mock.calls[1]?.[2]?.[1].onPress?.();
    expect(proceed).toHaveBeenCalledTimes(2);
  });
});
