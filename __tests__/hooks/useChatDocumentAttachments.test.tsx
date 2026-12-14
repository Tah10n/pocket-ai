import React, { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import * as DocumentPicker from 'expo-document-picker';
import {
  useChatDocumentAttachments,
  type UseChatDocumentAttachmentsResult,
} from '../../src/hooks/useChatDocumentAttachments';
import { chatAttachmentStorageService } from '../../src/services/ChatAttachmentStorageService';

jest.mock('../../src/services/ChatAttachmentStorageService', () => {
  const actual = jest.requireActual('../../src/services/ChatAttachmentStorageService');
  return {
    ...actual,
    chatAttachmentStorageService: {
      copyDocumentAssetToDraft: jest.fn(),
      discardDocumentDraft: jest.fn().mockResolvedValue(undefined),
      discardDocumentDrafts: jest.fn().mockResolvedValue(undefined),
    },
  };
});

describe('useChatDocumentAttachments', () => {
  let latestHook: UseChatDocumentAttachmentsResult | null = null;
  let consoleWarnSpy: jest.SpyInstance;

  const copiedDraft = {
    id: 'document-retry-1',
    pickerUri: 'content://picked/report.txt',
    localUri: 'test-dir/chat-attachments/document-retry-1.txt',
    pathCategory: 'chat_attachment' as const,
    fileName: 'document-retry-1.txt',
    displayName: 'report.txt',
    mimeType: 'text/plain',
    sizeBytes: 128,
    source: 'document_picker' as const,
    createdAt: 1,
    copyStatus: 'copied' as const,
  };

  const Harness = ({ ownerKey, busy = false }: { ownerKey: string; busy?: boolean }) => {
    const value = useChatDocumentAttachments({
      enabled: !busy,
      preserveDraftsWhileDisabled: busy,
      ownerKey,
      preserveFailedDraftsOnNewThreadCommit: true,
    });
    useEffect(() => {
      latestHook = value;
    }, [value]);
    return null;
  };

  function renderHarness(ownerKey: string) {
    return render(<Harness ownerKey={ownerKey} />);
  }

  beforeEach(() => {
    latestHook = null;
    jest.clearAllMocks();
    consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValue({
      canceled: false,
      assets: [{
        uri: copiedDraft.pickerUri,
        name: copiedDraft.displayName,
        mimeType: copiedDraft.mimeType,
        size: copiedDraft.sizeBytes,
      }],
    });
    (chatAttachmentStorageService.copyDocumentAssetToDraft as jest.Mock).mockResolvedValue(copiedDraft);
  });

  afterEach(() => {
    consoleWarnSpy.mockRestore();
  });

  it('keeps a document during temporary engine work and disposes it on ownership change', async () => {
    const view = renderHarness('a');
    await act(async () => { await latestHook!.attachDocuments(); });
    view.rerender(<Harness ownerKey="a" busy />);
    expect(latestHook!.drafts).toEqual([copiedDraft]);
    view.rerender(<Harness ownerKey="a" />);
    expect(latestHook!.drafts).toEqual([copiedDraft]);
    expect(chatAttachmentStorageService.discardDocumentDrafts).not.toHaveBeenCalled();
    view.rerender(<Harness ownerKey="b" busy />);
    expect(latestHook!.drafts).toEqual([]);
    view.unmount();
    expect(chatAttachmentStorageService.discardDocumentDrafts).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale document picker even after input is enabled for the same owner again', async () => {
    let finish!: (result: unknown) => void;
    (DocumentPicker.getDocumentAsync as jest.Mock).mockImplementationOnce(() =>
      new Promise(resolve => { finish = resolve; }));
    const view = renderHarness('a');
    let pending!: Promise<void>;
    act(() => { pending = latestHook!.attachDocuments(); });
    view.rerender(<Harness ownerKey="a" busy />);
    view.rerender(<Harness ownerKey="a" />);
    await act(async () => {
      finish({ canceled: false, assets: [{ uri: copiedDraft.pickerUri, name: 'report.txt' }] });
      await pending;
    });
    expect(latestHook!.drafts).toEqual([]);
    expect(chatAttachmentStorageService.copyDocumentAssetToDraft).not.toHaveBeenCalled();
  });

  it('preserves an explicitly restored retry draft for the exact new-thread commit owner', async () => {
    const { rerender } = renderHarness('new-thread:1|model-text');

    await act(async () => {
      await latestHook?.attachDocuments();
    });
    let consumed = [] as typeof copiedDraft[];
    await act(async () => {
      consumed = latestHook?.consumeDraftsForSend() as typeof copiedDraft[];
      latestHook?.restoreDraftsForRetry(consumed, {
        preserveOwnerKey: 'created-thread|model-text',
      });
    });

    rerender(<Harness ownerKey="created-thread|model-text" />);

    await waitFor(() => {
      expect(latestHook?.drafts).toEqual([copiedDraft]);
    });
    expect(chatAttachmentStorageService.discardDocumentDrafts).not.toHaveBeenCalled();
  });

  it('discards an armed retry draft when the owner transition is not the expected commit', async () => {
    const { rerender } = renderHarness('new-thread:1|model-text');

    await act(async () => {
      await latestHook?.attachDocuments();
    });
    await act(async () => {
      const consumed = latestHook?.consumeDraftsForSend() as typeof copiedDraft[];
      latestHook?.restoreDraftsForRetry(consumed, {
        preserveOwnerKey: 'created-thread|model-text',
      });
    });

    rerender(<Harness ownerKey="unrelated-thread|model-text" />);

    await waitFor(() => {
      expect(latestHook?.drafts).toHaveLength(0);
    });
    expect(chatAttachmentStorageService.discardDocumentDrafts).toHaveBeenCalledWith([copiedDraft]);
  });

  it('discards a restored retry draft when an uncommitted new chat is explicitly restarted', async () => {
    const { rerender } = renderHarness('new-thread:1|model-text');

    await act(async () => {
      await latestHook?.attachDocuments();
    });
    await act(async () => {
      const consumed = latestHook?.consumeDraftsForSend() as typeof copiedDraft[];
      latestHook?.restoreDraftsForRetry(consumed);
    });

    rerender(<Harness ownerKey="new-thread:2|model-text" />);

    await waitFor(() => {
      expect(latestHook?.drafts).toHaveLength(0);
    });
    expect(chatAttachmentStorageService.discardDocumentDrafts).toHaveBeenCalledWith([copiedDraft]);
  });
});
