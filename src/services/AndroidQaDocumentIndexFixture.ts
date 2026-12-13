import type { ChatDocumentAttachmentDraft } from '../types/attachments';

type AttachmentRef = { id: string; kind?: string; localUri: string };
type History = { messages: readonly { attachments?: readonly AttachmentRef[] }[] };

export async function copyQuotaDraft(
  existing: boolean,
  threads: readonly History[],
  copy: () => Promise<ChatDocumentAttachmentDraft>,
) {
  // The ID is part of both prompt boundaries. Keep the generated storage path unique.
  const id = existing ? 'qa-cedar-workshop-2' : 'qa-cedar-workshop-1';
  if (threads.some(thread => thread.messages.some(message =>
    message.attachments?.some(attachment => attachment.id === id)))) {
    throw new Error('The document quota fixture is already in use.');
  }
  return { ...await copy(), id };
}

export function matchesQuotaDraft(attachment: AttachmentRef, draft: ChatDocumentAttachmentDraft) {
  return attachment.kind === 'document' && attachment.id === draft.id && attachment.localUri === draft.localUri;
}
