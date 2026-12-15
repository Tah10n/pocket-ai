import type { TFunction } from 'i18next';
import { sanitizeErrorForReport, sanitizeErrorReportContext } from './ErrorReportSanitizer';

export const LOCAL_TOOL_RUN_ERROR_CODES = Object.freeze({
  unsupported: 'local_tool_unsupported',
  cancelled: 'local_tool_cancelled',
  timeout: 'local_tool_timeout',
  round_limit: 'local_tool_round_limit',
  call_limit: 'local_tool_call_limit',
  token_limit: 'local_tool_token_limit',
  result_limit: 'local_tool_result_limit',
  invalid_proposal: 'local_tool_invalid_proposal',
  duplicate_id: 'local_tool_duplicate_id',
  conflicting_id: 'local_tool_conflicting_id',
  context_limit: 'local_tool_context_limit',
} as const);
export type LocalToolRunErrorReason = keyof typeof LOCAL_TOOL_RUN_ERROR_CODES;
export type LocalToolRunErrorCode = typeof LOCAL_TOOL_RUN_ERROR_CODES[LocalToolRunErrorReason];
export function isLocalToolRunErrorCode(code: unknown): code is LocalToolRunErrorCode {
  return Object.values(LOCAL_TOOL_RUN_ERROR_CODES).some(value => value === code);
}
export type AppErrorCode =
  | LocalToolRunErrorCode
  | 'action_failed'
  | 'engine_not_ready'
  | 'engine_busy'
  | 'engine_recovery_required'
  | 'engine_unloading'
  | 'model_not_found'
  | 'model_load_blocked'
  | 'model_load_failed'
  | 'model_incompatible'
  | 'model_memory_insufficient'
  | 'model_memory_warning'
  | 'download_disk_space_low'
  | 'download_size_unknown'
  | 'download_metadata_unavailable'
  | 'download_http_error'
  | 'download_verification_failed'
  | 'download_file_missing'
  | 'storage_private_unavailable'
  | 'message_empty'
  | 'message_too_long'
  | 'chat_model_not_loaded'
  | 'chat_model_mismatch'
  | 'chat_history_busy'
  | 'multimodal_not_ready'
  | 'chat_attachment_copy_failed'
  | 'chat_attachment_limit_exceeded'
  | 'audio_decoder_size_limit'
  | 'audio_decoder_duration_limit'
  | 'audio_decoder_memory_insufficient'
  | 'video_decoder_memory_insufficient'
  | 'video_decoder_busy'
  | 'chat_attachment_missing'
  | 'chat_attachment_not_ready'
  | 'chat_attachment_unsupported_type'
  | 'chat_attachment_corrupt'
  | 'chat_attachment_document_corrupt'
  | 'chat_attachment_parse_failed'
  | 'chat_attachment_too_large_for_context'
  | 'chat_attachment_document_encrypted'
  | 'chat_attachment_document_no_extractable_text'
  | 'chat_attachment_document_too_large'
  | 'chat_attachment_document_resource_limit'
  | 'chat_attachment_document_semantic_spreadsheet'
  | 'chat_attachment_native_unavailable'
  | 'chat_attachment_native_failed'
  | 'chat_attachment_processing_cancelled'
  | 'chat_attachment_assets_skipped'
  | 'chat_attachment_context_truncated';

const GENERAL_ERROR_MESSAGE_KEYS = {
  engine_not_ready: 'common.errors.engineNotReady',
  engine_busy: 'common.errors.engineBusy',
  engine_recovery_required: 'common.errors.engineRecoveryRequired',
  engine_unloading: 'common.errors.engineUnloading',
  model_not_found: 'common.errors.modelNotFound',
  model_load_blocked: 'models.loadMemoryBlockedMessage',
  model_load_failed: 'common.errors.modelLoadFailed',
  model_incompatible: 'common.errors.modelIncompatible',
  model_memory_insufficient: 'common.errors.modelMemoryInsufficient',
  model_memory_warning: 'common.errors.modelMemoryWarning',
  download_disk_space_low: 'common.errors.downloadDiskSpaceLow',
  download_size_unknown: 'common.errors.downloadSizeUnknown',
  download_metadata_unavailable: 'common.errors.downloadMetadataUnavailable',
  download_http_error: 'common.errors.downloadHttpError',
  download_verification_failed: 'common.errors.downloadVerificationFailed',
  download_file_missing: 'common.errors.downloadFileMissing',
  storage_private_unavailable: 'common.errors.storagePrivateUnavailable',
  message_empty: 'common.errors.messageEmpty',
  message_too_long: 'common.errors.messageTooLong',
  chat_history_busy: 'common.errors.chatHistoryBusy',
} satisfies Partial<Record<AppErrorCode, string>>;

// Save the reason, not the current language. Only known chat errors may
// override the fallback message when rendering a restored conversation.
const ASSISTANT_ERROR_MESSAGE_KEYS = {
  chat_model_not_loaded: 'common.errors.chatModelNotLoaded',
  chat_model_mismatch: 'common.errors.chatModelMismatch',
  local_tool_unsupported: 'common.errors.localToolUnsupported',
  local_tool_cancelled: 'common.errors.localToolCancelled',
  local_tool_timeout: 'common.errors.localToolTimeout',
  local_tool_round_limit: 'common.errors.localToolRoundLimit',
  local_tool_call_limit: 'common.errors.localToolCallLimit',
  local_tool_token_limit: 'common.errors.localToolTokenLimit',
  local_tool_result_limit: 'common.errors.localToolResultLimit',
  local_tool_invalid_proposal: 'common.errors.localToolInvalidProposal',
  local_tool_duplicate_id: 'common.errors.localToolDuplicateId',
  local_tool_conflicting_id: 'common.errors.localToolConflictingId',
  local_tool_context_limit: 'common.errors.localToolContextLimit',
  multimodal_not_ready: 'common.errors.multimodalNotReady',
  chat_attachment_copy_failed: 'common.errors.chatAttachmentCopyFailed',
  chat_attachment_limit_exceeded: 'common.errors.chatAttachmentLimitExceeded',
  audio_decoder_size_limit: 'common.errors.audioDecoderSizeLimit',
  audio_decoder_duration_limit: 'common.errors.audioDecoderDurationLimit',
  audio_decoder_memory_insufficient: 'common.errors.audioDecoderMemoryInsufficient',
  video_decoder_memory_insufficient: 'common.errors.videoDecoderMemoryInsufficient',
  video_decoder_busy: 'chat.attachments.videoBusy',
  chat_attachment_missing: 'common.errors.chatAttachmentMissing',
  chat_attachment_not_ready: 'common.errors.chatAttachmentNotReady',
  chat_attachment_unsupported_type: 'common.errors.chatAttachmentUnsupportedType',
  chat_attachment_corrupt: 'common.errors.chatAttachmentCorrupt',
  chat_attachment_document_corrupt: 'common.errors.chatAttachmentDocumentCorrupt',
  chat_attachment_parse_failed: 'common.errors.chatAttachmentParseFailed',
  chat_attachment_too_large_for_context: 'common.errors.chatAttachmentTooLargeForContext',
  chat_attachment_document_encrypted: 'common.errors.chatAttachmentDocumentEncrypted',
  chat_attachment_document_no_extractable_text: 'common.errors.chatAttachmentDocumentNoExtractableText',
  chat_attachment_document_too_large: 'common.errors.chatAttachmentDocumentTooLarge',
  chat_attachment_document_resource_limit: 'common.errors.chatAttachmentDocumentResourceLimit',
  chat_attachment_document_semantic_spreadsheet: 'common.errors.chatAttachmentDocumentSemanticSpreadsheet',
  chat_attachment_native_unavailable: 'common.errors.chatAttachmentNativeUnavailable',
  chat_attachment_native_failed: 'common.errors.chatAttachmentNativeFailed',
  chat_attachment_processing_cancelled: 'common.errors.chatAttachmentProcessingCancelled',
  chat_attachment_assets_skipped: 'common.errors.chatAttachmentAssetsSkipped',
  chat_attachment_context_truncated: 'common.errors.chatAttachmentContextTruncated',
} satisfies Partial<Record<AppErrorCode, string>>;

export function isAssistantErrorCode(code: unknown): code is keyof typeof ASSISTANT_ERROR_MESSAGE_KEYS {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ASSISTANT_ERROR_MESSAGE_KEYS, code);
}

// Older chats retained a generic code and the exact diagnostic from the
// decoder. Only translate those fixed messages, leaving other failures intact.
const legacyDecoderErrors = new Map<string, keyof typeof ASSISTANT_ERROR_MESSAGE_KEYS>([
  ['There is not enough verified free memory to decode audio safely.', 'audio_decoder_memory_insufficient'],
  ['Video memory could not be verified.', 'video_decoder_memory_insufficient'],
  ['Not enough memory to decode the video and accompanying inputs.', 'video_decoder_memory_insufficient'],
  ['Another video is still processing.', 'video_decoder_busy'],
  ['The private clip could not be verified.', 'chat_attachment_corrupt'],
  ['Audio exceeds the decoder input size limit.', 'audio_decoder_size_limit'],
  ['Audio changed before decoding.', 'chat_attachment_corrupt'],
  ['Audio file is unavailable.', 'chat_attachment_missing'],
  ['Audio input is not valid base64.', 'chat_attachment_corrupt'],
  ['Audio input requires exactly one source.', 'chat_attachment_corrupt'],
  ['Audio decoder requires a local file.', 'chat_attachment_unsupported_type'],
]);

export function resolveSavedAssistantErrorCode(code?: string, message?: string) {
  if (isAssistantErrorCode(code)) return code;
  return code === 'generation_failed' && message ? legacyDecoderErrors.get(message) : undefined;
}

const ERROR_MESSAGE_KEYS: Partial<Record<AppErrorCode, string>> = {
  ...GENERAL_ERROR_MESSAGE_KEYS,
  ...ASSISTANT_ERROR_MESSAGE_KEYS,
};

const ERROR_PATTERNS: { pattern: RegExp; code: AppErrorCode }[] = [
  { pattern: /\baudio_decoder_size_limit\b/u, code: 'audio_decoder_size_limit' },
  { pattern: /\baudio_decoder_duration_limit\b/u, code: 'audio_decoder_duration_limit' },
  { pattern: /\baudio_decoder_invalid_format\b/u, code: 'chat_attachment_unsupported_type' },
  { pattern: /DISK_SPACE_LOW/i, code: 'download_disk_space_low' },
  { pattern: /MODEL_SIZE_UNKNOWN/i, code: 'download_size_unknown' },
  { pattern: /MODEL_METADATA_UNAVAILABLE/i, code: 'download_metadata_unavailable' },
  { pattern: /HTTP status/i, code: 'download_http_error' },
  { pattern: /Size mismatch|checksum/i, code: 'download_verification_failed' },
  { pattern: /File does not exist after download|Model file not found/i, code: 'download_file_missing' },
  { pattern: /Private storage is unavailable/i, code: 'storage_private_unavailable' },
  { pattern: /Engine not ready|Model is not loaded/i, code: 'engine_not_ready' },
  { pattern: /already being generated|Stop the current response/i, code: 'engine_busy' },
  { pattern: /unloading/i, code: 'engine_unloading' },
  { pattern: /not found or not downloaded/i, code: 'model_not_found' },
  { pattern: /out of memory|not enough memory|std::bad_alloc|ENOMEM/i, code: 'model_memory_insufficient' },
  { pattern: /Message cannot be empty/i, code: 'message_empty' },
  { pattern: /message is too long|too long to fit|context window/i, code: 'message_too_long' },
];

export class AppError extends Error {
  public readonly code: AppErrorCode;
  public readonly details?: Record<string, unknown>;
  public override readonly cause?: unknown;

  constructor(
    code: AppErrorCode,
    message?: string,
    options?: {
      cause?: unknown;
      details?: Record<string, unknown>;
    },
  ) {
    super(message ?? code);
    this.name = 'AppError';
    this.code = code;
    this.details = options?.details;
    this.cause = options?.cause;
  }
}

const SAFE_ERROR_NAMES = new Set([
  'AbortError',
  'AggregateError',
  'DirectorySizeTraversalLimitError',
  'Error',
  'EvalError',
  'NetworkError',
  'PrivateStorageUnavailableError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TimeoutError',
  'TypeError',
  'URIError',
]);

const SAFE_APP_ERROR_CODES: ReadonlySet<string> = new Set<AppErrorCode>([
  ...Object.values(LOCAL_TOOL_RUN_ERROR_CODES),
  'action_failed',
  'engine_not_ready',
  'engine_busy',
  'engine_recovery_required',
  'engine_unloading',
  'model_not_found',
  'model_load_blocked',
  'model_load_failed',
  'model_incompatible',
  'model_memory_insufficient',
  'model_memory_warning',
  'download_disk_space_low',
  'download_size_unknown',
  'download_metadata_unavailable',
  'download_http_error',
  'download_verification_failed',
  'download_file_missing',
  'storage_private_unavailable',
  'message_empty',
  'message_too_long',
  'chat_model_not_loaded',
  'chat_model_mismatch',
  'chat_history_busy',
  'multimodal_not_ready',
  'chat_attachment_copy_failed',
  'chat_attachment_limit_exceeded',
  'audio_decoder_size_limit',
  'audio_decoder_duration_limit',
  'audio_decoder_memory_insufficient',
  'video_decoder_memory_insufficient',
  'video_decoder_busy',
  'chat_attachment_missing',
  'chat_attachment_not_ready',
  'chat_attachment_unsupported_type',
  'chat_attachment_corrupt',
  'chat_attachment_document_corrupt',
  'chat_attachment_parse_failed',
  'chat_attachment_too_large_for_context',
  'chat_attachment_document_encrypted',
  'chat_attachment_document_no_extractable_text',
  'chat_attachment_document_too_large',
  'chat_attachment_document_resource_limit',
  'chat_attachment_document_semantic_spreadsheet',
  'chat_attachment_native_unavailable',
  'chat_attachment_native_failed',
  'chat_attachment_processing_cancelled',
  'chat_attachment_assets_skipped',
  'chat_attachment_context_truncated',
]);

const SAFE_PRIVACY_REPORT_CATEGORIES = new Set([
  'storage_metrics_load_failed',
]);

function getSafeErrorName(error: Error): string {
  return SAFE_ERROR_NAMES.has(error.name) ? error.name : 'Error';
}

function getSafePrivacyReportCategory(category: string): string {
  return SAFE_PRIVACY_REPORT_CATEGORIES.has(category) ? category : 'operation_failed';
}

export function getSafeAppErrorCode(
  code: unknown,
  fallbackCode: AppErrorCode = 'action_failed',
): AppErrorCode {
  if (typeof code === 'string' && SAFE_APP_ERROR_CODES.has(code)) {
    return code as AppErrorCode;
  }

  return SAFE_APP_ERROR_CODES.has(fallbackCode) ? fallbackCode : 'action_failed';
}

export function getPrivacySafeErrorLogDetails(error: unknown): Record<string, string> {
  if (error instanceof AppError) {
    return {
      errorCode: getSafeAppErrorCode(error.code),
      errorName: 'AppError',
    };
  }

  if (error instanceof Error) {
    return {
      errorName: getSafeErrorName(error),
    };
  }

  return { errorType: typeof error };
}

function inferErrorCode(message: string): AppErrorCode | null {
  const normalizedMessage = message.trim();
  if (!normalizedMessage) {
    return null;
  }

  const match = ERROR_PATTERNS.find(({ pattern }) => pattern.test(normalizedMessage));
  return match?.code ?? null;
}

export function toAppError(error: unknown, fallbackCode: AppErrorCode = 'action_failed'): AppError {
  if (error instanceof AppError) {
    return error;
  }

  if (error instanceof Error) {
    return new AppError(inferErrorCode(error.message) ?? fallbackCode, error.message, {
      cause: error,
    });
  }

  if (typeof error === 'string') {
    return new AppError(inferErrorCode(error) ?? fallbackCode, error);
  }

  return new AppError(fallbackCode);
}

export function reportError(
  scope: string,
  error: unknown,
  context?: Record<string, unknown>,
): AppError {
  const appError = toAppError(error);
  const safeCode = getSafeAppErrorCode(appError.code);
  const sanitizedReport = sanitizeErrorForReport(appError, { includeStack: true });
  const sanitizedError = new AppError(safeCode, sanitizedReport.message, {
    cause: sanitizedReport.cause,
    details: sanitizedReport.details,
  });
  sanitizedError.name = 'AppError';
  if (sanitizedReport.stack) {
    sanitizedError.stack = sanitizedReport.stack;
  }
  const reporter = (globalThis as { Sentry?: { captureException?: (...args: unknown[]) => void } }).Sentry;
  const isDev = typeof __DEV__ === 'boolean' ? __DEV__ : process.env.NODE_ENV !== 'production';
  const extra = sanitizeErrorReportContext({
    ...appError.details,
    ...context,
  }) ?? {};

  if (!isDev && reporter?.captureException) {
    reporter.captureException(sanitizedError, {
      tags: { scope, code: safeCode },
      extra,
    });
    return sanitizedError;
  }

  console.error(`[${scope}]`, sanitizedError, Object.keys(extra).length > 0 ? extra : undefined);
  return sanitizedError;
}

export function reportPrivacySafeError(
  scope: string,
  error: unknown,
  category: string,
  fallbackCode: AppErrorCode = 'action_failed',
): AppError {
  const safeFallbackCode = getSafeAppErrorCode(fallbackCode);
  return reportError(
    scope,
    new AppError(safeFallbackCode, safeFallbackCode, {
      details: {
        category: getSafePrivacyReportCategory(category),
        ...getPrivacySafeErrorLogDetails(error),
      },
    }),
  );
}

export function getErrorMessage(
  error: unknown,
  t: TFunction,
  fallbackKey = 'common.actionFailed',
): string {
  const appError = toAppError(error);
  const translationKey = ERROR_MESSAGE_KEYS[appError.code];

  if (translationKey) {
    return t(translationKey);
  }

  if (appError.message && appError.message !== appError.code) {
    return appError.message;
  }

  return t(fallbackKey);
}

export function getReportedErrorMessage(
  scope: string,
  error: unknown,
  t: TFunction,
  fallbackKey = 'common.actionFailed',
): string {
  return getErrorMessage(reportError(scope, error), t, fallbackKey);
}
