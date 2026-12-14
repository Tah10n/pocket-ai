import { sanitizeLocalToolRun, sanitizeLocalToolSettings, type LocalToolRun, type LocalToolSettings, type LlmToolCall } from './localTools';
import { getVisibleMessageContent } from '../utils/chatPresentation';
import type {
  ChatImageAttachment,
  MultimodalReadinessState,
} from './multimodal';
import type { InferenceCompletionTelemetry } from './models';
import type { ChatAttachment, ChatDocumentAttachmentDraft, ChatMediaAttachmentDraft } from './attachments';
import { normalizeReasoningEffort, type ReasoningEffort } from './reasoning';
import { sanitizeAdvancedGenerationParameters, type AdvancedGenerationParameters } from '../utils/generationControls';
import type { StructuredOutputValidation } from '../utils/structuredOutput';
import { sanitizeLoraProfileAdapters, type LoraProfileAdapter } from '../utils/advancedLoadProfile';
import type { ModelLoadParameters } from '../services/SettingsStore';
import { sanitizeDocumentRetrievalSettings, type DocumentRetrievalSettings } from './documentRetrieval';

export type ChatMessageRole = 'system' | 'user' | 'assistant';
export type ChatMessageState = 'complete' | 'streaming' | 'stopped' | 'error';
export type ChatMessageKind = 'message' | 'model_switch';
export type ChatThreadStatus = 'idle' | 'generating' | 'stopped' | 'error';

export const DOCUMENT_ATTACHMENT_MESSAGE_PLACEHOLDER = '[Document attachment]';

export interface GenerationParamsSnapshot extends AdvancedGenerationParameters {
  temperature: number;
  topP: number;
  topK?: number;
  minP?: number;
  repetitionPenalty?: number;
  maxTokens: number;
  reasoningEffort?: ReasoningEffort;
  seed: number | null;
}

export interface PresetSnapshot {
  id: string | null;
  name: string;
  systemPrompt: string;
}

export interface ChatSummary {
  content: string;
  createdAt: number;
  sourceMessageIds: string[];
  isPlaceholder?: boolean;
}

export interface ChatMessage {
  id: string;
  role: ChatMessageRole;
  content: string;
  thoughtContent?: string;
  createdAt: number;
  state: ChatMessageState;
  tokensPerSec?: number;
  inferenceMetrics?: InferenceCompletionTelemetry;
  generationSnapshot?: GenerationParamsSnapshot;
  loadProfileSnapshot?: ModelLoadParameters;
  structuredOutput?: StructuredOutputValidation;
  toolRun?: LocalToolRun;
  errorCode?: string;
  errorMessage?: string;
  regeneratesMessageId?: string;
  kind?: ChatMessageKind;
  modelId?: string | null;
  switchFromModelId?: string | null;
  switchToModelId?: string | null;
  attachments?: (ChatImageAttachment | ChatAttachment)[];
  contentParts?: LlmContentPart[];
}

export interface ChatThread {
  id: string;
  title: string;
  titleSource?: 'derived' | 'manual';
  modelId: string;
  activeModelId?: string;
  presetId: string | null;
  presetSnapshot: PresetSnapshot;
  paramsSnapshot: GenerationParamsSnapshot;
  loraSnapshot?: LoraProfileAdapter[];
  toolSettings?: LocalToolSettings;
  documentRetrieval?: DocumentRetrievalSettings;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  lastGeneratedAt?: number;
  summary?: ChatSummary;
  status: ChatThreadStatus;
}

export interface ConversationIndexItem {
  id: string;
  title: string;
  updatedAt: number;
  modelId: string;
  presetId: string | null;
  messageCount: number;
  lastMessagePreview?: string;
}

export interface LlmChatMessage {
  role: ChatMessageRole | 'tool';
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
  content: string;
  attachments?: (ChatImageAttachment | ChatAttachment)[];
  mediaPaths?: string[];
  contentParts?: LlmContentPart[];
}

export type LlmTextContentPart = {
  type: 'text';
  text: string;
};

export type LlmImageContentPart = {
  type: 'image_url';
  image_url: {
    url: string;
  };
};

export type LlmInputAudioContentPart = {
  type: 'input_audio';
  input_audio: {
    format: 'wav' | 'mp3';
    url?: string;
    data?: string;
  };
};

export type LlmContentPart =
  | LlmTextContentPart
  | LlmImageContentPart
  | LlmInputAudioContentPart;

export interface LlmChatCompletionOptions {
  promptTurn?: import('../services/ChatPromptSession').ChatPromptTurn;
  toolRequest?: import('../services/LocalToolRequest').LocalToolRequest;
  runOwner?: symbol;
  messages: LlmChatMessage[];
  generation?: AdvancedGenerationParameters;
  /**
   * Model identity that must still own the native context when completion
   * starts. Chat callers pass the thread model so the service can enforce the
   * invariant again at the native boundary.
   */
  expectedModelId?: string;
  mediaPaths?: string[];
  multimodalReadiness?: MultimodalReadinessState;
  onToken?: (token: string | {
    token: string;
    content?: string;
    contentMode?: 'snapshot' | 'cumulative';
    reasoningContent?: string;
    reasoningContentMode?: 'snapshot' | 'cumulative' | 'delta';
    accumulatedText?: string;
  }) => void;
  params?: {
    temperature?: number;
    top_p?: number;
    top_k?: number;
    min_p?: number;
    penalty_repeat?: number;
    n_predict?: number;
    seed?: number;
    enable_thinking?: boolean;
    thinking_budget_tokens?: number;
    reasoning_format?: 'none' | 'auto' | 'deepseek';
  };
}

export type AppendableChatDocumentAttachmentDraft = ChatDocumentAttachmentDraft;
export type AppendableChatMediaAttachmentDraft = ChatMediaAttachmentDraft;

export const DEFAULT_SYSTEM_PROMPT = 'You are a helpful AI assistant. Answer concisely and accurately.';
export const DEFAULT_PRESET_SNAPSHOT: PresetSnapshot = {
  id: null,
  name: 'Default',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
};

export function createChatId(prefix: 'thread' | 'message' = 'message') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function deriveThreadTitle(messages: Pick<ChatMessage, 'role' | 'content'>[]) {
  const firstUserMessage = messages.find(
    (message) => message.role === 'user' && message.content.trim().length > 0,
  );

  if (!firstUserMessage) {
    return 'New Conversation';
  }

  const normalized = firstUserMessage.content.replace(/\s+/g, ' ').trim();
  return normalized.length > 48 ? `${normalized.slice(0, 45)}...` : normalized;
}

export function normalizeConversationTitle(title: string) {
  return title.replace(/\s+/g, ' ').trim();
}

export function getThreadActiveModelId(
  thread: Pick<ChatThread, 'modelId' | 'activeModelId'>,
): string {
  const activeModelId = typeof thread.activeModelId === 'string'
    ? thread.activeModelId.trim()
    : '';
  if (activeModelId.length > 0) {
    return activeModelId;
  }

  return typeof thread.modelId === 'string' ? thread.modelId.trim() : '';
}

export function deriveThreadActiveModelIdFromMessages(
  thread: Pick<ChatThread, 'modelId' | 'messages'>,
): string {
  let currentModelId = thread.modelId;

  for (const message of thread.messages) {
    const kind = message.kind ?? 'message';

    if (kind === 'model_switch') {
      currentModelId = message.switchToModelId ?? message.modelId ?? currentModelId;
      continue;
    }

    if (typeof message.modelId === 'string' && message.modelId.length > 0) {
      currentModelId = message.modelId;
    }
  }

  return currentModelId;
}

export function isModelSwitchMessage(message: Pick<ChatMessage, 'kind'>): boolean {
  return message.kind === 'model_switch';
}

export function toConversationIndexItem(thread: ChatThread): ConversationIndexItem {
  let lastMessage: ChatMessage | undefined;

  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index];
    if (isModelSwitchMessage(message)) {
      continue;
    }
    if (getVisibleMessageContent(message.role, message.content, message.structuredOutput?.mode).trim().length > 0) {
      lastMessage = message;
      break;
    }
  }

  const lastMessagePreview = lastMessage
    ? getVisibleMessageContent(lastMessage.role, lastMessage.content, lastMessage.structuredOutput?.mode)
    : undefined;

  return {
    id: thread.id,
    title: thread.title,
    updatedAt: thread.updatedAt,
    modelId: getThreadActiveModelId(thread),
    presetId: thread.presetId,
    messageCount: thread.messages.reduce(
      (count, message) => (isModelSwitchMessage(message) ? count : count + 1),
      0,
    ),
    lastMessagePreview: lastMessagePreview?.slice(0, 80),
  };
}

export function buildConversationIndex(
  threads: Record<string, ChatThread>,
  options: { limit?: number } = {},
): ConversationIndexItem[] {
  const limit = options.limit;
  const normalizedLimit = typeof limit === 'number' && Number.isFinite(limit)
    ? Math.max(0, Math.round(limit))
    : null;

  if (normalizedLimit === 0) {
    return [];
  }

  if (normalizedLimit === 1) {
    let mostRecent: ChatThread | null = null;
    for (const thread of Object.values(threads)) {
      if (!mostRecent || thread.updatedAt > mostRecent.updatedAt) {
        mostRecent = thread;
      }
    }

    return mostRecent ? [toConversationIndexItem(mostRecent)] : [];
  }

  const items = Object.values(threads)
    .map(toConversationIndexItem)
    .sort((left, right) => right.updatedAt - left.updatedAt);

  if (typeof normalizedLimit === 'number') {
    return items.slice(0, normalizedLimit);
  }

  return items;
}

export function sanitizeHydratedThread(thread: ChatThread): ChatThread {
  const sanitizedMessages = thread.messages.filter(
    (message) => message.state !== 'streaming' || Boolean(message.toolRun),
  );
  const legacyThread = thread as ChatThread & {
    modelId?: unknown;
    activeModelId?: unknown;
  };
  const persistedModelId = typeof legacyThread.modelId === 'string'
    ? legacyThread.modelId.trim()
    : '';
  const persistedActiveModelId = typeof legacyThread.activeModelId === 'string'
    ? legacyThread.activeModelId.trim()
    : '';
  let messageModelId = '';
  for (const message of sanitizedMessages) {
    const kind = message.kind ?? 'message';
    const candidate = kind === 'model_switch'
      ? message.switchFromModelId ?? message.modelId ?? message.switchToModelId
      : message.modelId;
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      messageModelId = candidate.trim();
      break;
    }
  }
  // Legacy records could predate the required thread model. Recover only from
  // persisted thread/message evidence; never adopt the mutable global setting.
  // An empty identity remains explicitly unavailable and keeps generation
  // blocked until the user deliberately selects a model for the thread.
  const baseModelId = persistedModelId || persistedActiveModelId || messageModelId;

  const hasModelSwitchMessages = sanitizedMessages.some(
    (message) => (message.kind ?? 'message') === 'model_switch',
  );
  let currentModelId = hasModelSwitchMessages
    ? baseModelId
    : persistedActiveModelId || baseModelId;
  const migratedMessages = sanitizedMessages.map((message): ChatMessage => {
    const kind = message.kind ?? 'message';

    if (kind === 'model_switch') {
      const resolvedSwitchFromModelId = message.switchFromModelId ?? currentModelId;
      const resolvedSwitchToModelId = message.switchToModelId ?? message.modelId ?? currentModelId;
      currentModelId = resolvedSwitchToModelId;

      return {
        ...message,
        kind,
        modelId: resolvedSwitchToModelId,
        switchFromModelId: resolvedSwitchFromModelId,
        switchToModelId: resolvedSwitchToModelId,
      };
    }

    return {
      ...message,
      kind,
      modelId: message.modelId ?? (currentModelId || undefined),
      ...(message.toolRun ? { toolRun: message.toolRun.threadId === thread.id ? sanitizeLocalToolRun(message.toolRun, true) : undefined, state: message.state === 'streaming' ? 'stopped' : message.state } : {}),
    };
  });

  const activeModelId = deriveThreadActiveModelIdFromMessages({
    modelId: baseModelId,
    messages: migratedMessages,
  });

  const removedStreamingMessages = sanitizedMessages.length !== thread.messages.length;
  const recoveredStreamingMessages = thread.messages.some(message => message.state === 'streaming' && message.toolRun);
  const legacyReasoningEnabled = (thread.paramsSnapshot as { reasoningEnabled?: unknown }).reasoningEnabled;

  return {
    ...thread,
    modelId: baseModelId,
    activeModelId,
    loraSnapshot: sanitizeLoraProfileAdapters(thread.loraSnapshot),
    ...(thread.toolSettings ? { toolSettings: sanitizeLocalToolSettings(thread.toolSettings) } : {}),
    ...(thread.documentRetrieval ? { documentRetrieval: sanitizeDocumentRetrievalSettings(thread.documentRetrieval) } : {}),
    presetSnapshot: thread.presetSnapshot ?? {
      ...DEFAULT_PRESET_SNAPSHOT,
      id: thread.presetId ?? null,
    },
    paramsSnapshot: {
      ...sanitizeAdvancedGenerationParameters(thread.paramsSnapshot),
      temperature: thread.paramsSnapshot.temperature,
      topP: thread.paramsSnapshot.topP,
      topK: thread.paramsSnapshot.topK ?? 40,
      minP: thread.paramsSnapshot.minP ?? 0.05,
      repetitionPenalty: thread.paramsSnapshot.repetitionPenalty ?? 1,
      maxTokens: thread.paramsSnapshot.maxTokens,
      reasoningEffort: normalizeReasoningEffort(thread.paramsSnapshot.reasoningEffort, legacyReasoningEnabled),
      seed: thread.paramsSnapshot.seed ?? null,
    },
    titleSource: thread.titleSource === 'manual' ? 'manual' : 'derived',
    messages: migratedMessages,
    status: (removedStreamingMessages || recoveredStreamingMessages) && thread.status === 'generating' ? 'stopped' : thread.status,
    updatedAt: removedStreamingMessages || recoveredStreamingMessages ? Date.now() : thread.updatedAt,
  };
}
