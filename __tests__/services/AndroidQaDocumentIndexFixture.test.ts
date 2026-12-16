import * as FileSystem from 'expo-file-system/legacy';
import fixture from '../../docs/validation/llama-rn-stage5/retrieval-fixtures.json';
import { copyQuotaDraft, matchesQuotaDraft } from '../../src/services/AndroidQaDocumentIndexFixture';
import { chatAttachmentStorageService, materializeDocumentDraftsForProcessing } from '../../src/services/ChatAttachmentStorageService';
import { selectDocumentContext } from '../../src/services/DocumentContextService';
import type { ChatDocumentAttachmentDraft } from '../../src/types/attachments';

const cedar = fixture.corpus.documents[0];
function copied(id: string) {
  return { id, copyStatus: 'copied' as const, displayName: cedar.filename,
    pickerUri: `file:///cache/${id}.txt`, localUri: `test-dir/chat-attachments/${id}.txt`, fileName: `${id}.txt`,
    pathCategory: 'chat_attachment' as const, mimeType: 'text/plain', sizeBytes: 120 };
}

async function prompt(draft: ChatDocumentAttachmentDraft) {
  const selection = await selectDocumentContext({
    question: 'Copy the first sentence.',
    documents: [{ attachmentId: draft.id!, displayName: draft.displayName!, canonicalFormat: 'txt',
      chunks: [{ index: 0, kind: 'paragraph', text: cedar.paragraphs[0].text }] }],
    maxChars: 16000, maxChunks: 64,
  });
  return selection.contentParts[0].text;
}

describe('Android document index quota fixture', () => {
  it.each([false, true])('keeps document boundaries stable while preserving independent files (existing=%s)', async existing => {
    const first = await copyQuotaDraft(existing, [], async () => copied('storage-a'));
    const second = await copyQuotaDraft(existing, [], async () => copied('storage-b'));
    const text = await prompt(first);
    expect(text).toContain(`[BEGIN DOCUMENT id=${first.id}]`);
    expect(text).toContain(`[END DOCUMENT id=${first.id}]`);
    expect(text).toContain(cedar.paragraphs[0].text);
    expect(await prompt(second)).toBe(text);
    expect(first).toEqual({ ...copied('storage-a'), id: second.id });
    expect(second).toEqual({ ...copied('storage-b'), id: first.id });
  });

  it('uses distinct IDs for the two turns and refuses a collision even in an inactive thread before copying', async () => {
    const first = await copyQuotaDraft(false, [], async () => copied('a'));
    const threads = [{ messages: [{ attachments: [{ id: first.id!, localUri: 'file:///foreign.txt' }] }] }, { messages: [] }];
    const second = await copyQuotaDraft(true, threads, async () => copied('b'));
    expect(second.id).not.toBe(first.id);
    const copy = jest.fn(async () => copied('c'));
    await expect(copyQuotaDraft(false, threads, copy)).rejects.toThrow();
    expect(copy).not.toHaveBeenCalled();
  });

  it('materializes with the stable ID and discards an uncommitted copy by its original path', async () => {
    const file = copied('random-copy');
    const draft = await copyQuotaDraft(false, [], async () => file);
    const [attachment] = materializeDocumentDraftsForProcessing({
      threadId: 'thread', messageId: 'message', drafts: [draft],
    });
    expect(attachment.id).not.toBe(file.id);
    expect(matchesQuotaDraft(attachment, draft)).toBe(true);
    expect(attachment.fileName).toBe(file.fileName);
    await chatAttachmentStorageService.discardDocumentDraft(draft);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(file.localUri, { idempotent: true });
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(1);
  });

  it('only claims the precise document copy', () => {
    const draft = copied('same');
    const attachment = { kind: 'document', id: draft.id, localUri: draft.localUri };
    expect(matchesQuotaDraft(attachment, draft)).toBe(true);
    expect(matchesQuotaDraft({ ...attachment, id: 'other' }, draft)).toBe(false);
    expect(matchesQuotaDraft({ ...attachment, localUri: 'file:///different.txt' }, draft)).toBe(false);
    expect(matchesQuotaDraft({ ...attachment, kind: 'image' }, draft)).toBe(false);
  });
});
