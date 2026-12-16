#!/usr/bin/env node
const { sanitizeLocalToolsHistory, validateColdLocalToolsHistory, sanitizeLocalToolsEvidence, waitForLocalToolsEvidence,
  sanitizeLocalToolsRecoveryEvidence, waitForLocalToolsRecoveryEvidence } = require("./lib/local-tools-evidence");
const { sanitizeDocumentRetrievalEvidence, waitForDocumentRetrievalEvidence } = require("./lib/document-retrieval-evidence");
const { sanitizeDocumentIndexPublicationEvidence, waitForDocumentIndexPublicationEvidence } = require("./lib/document-index-publication-evidence");
const { sanitizeTtsEvidence, validateTtsEvidence, validateTtsPlaybackEvidence } = require("./lib/tts-evidence");
const { validateStage7CopiedClips, sanitizeAudioStage7Evidence, validateAudioStage7Evidence, validateStage7MicInjectionReceipt } = require('./lib/audio-stage7-evidence');
const { createTtsPublicSnapshotReader, getTtsControlIds, getTtsControlTap, runTtsPublicControls } = require("./lib/tts-public-controls");
const { resolveExternalTtsDirectory, exportLocalTtsClip, assertTtsPrivateFileAccess } = require("./lib/tts-local-export");
const { normalizeAndroidQaInstance } = require("./android-qa-application-id");

const { randomBytes } = require("crypto");
const fs = require("fs");
const path = require("path");
const { sanitizeModelResourcesEvidence, waitForModelResourcesEvidence } = require("./lib/model-resources-evidence");
const { sanitizeStage3Evidence, waitForStage3Evidence } = require("./lib/stage3-evidence");
const { spawnSync } = require("child_process");
const {
  buildGradleAssembleArgs,
  captureAndroidUiHierarchy,
  captureOwnedProcessOwnership,
  dismissExternalLauncherAnrDialog,
  ensureMetroServer,
  resolveAndroidQaApplicationId,
  spawnOwnedProcess,
  stopOwnedMetroProcessOrThrow,
  stopOwnedProcessTreeByPid,
} = require("./android-smoke");
const {
  ANDROID_UNIVERSAL_ABIS,
  BUILD_PROVENANCE_SCHEMA_VERSION,
  collectAndroidEffectiveBuildContext,
  collectBuildProvenance,
  collectGitProvenance,
  collectPrebuildInputState,
  createIsolatedAndroidBuildEnvironment,
  hashCanonicalJson,
} = require("./android-build-provenance");
const {
  describeAndroidQaError,
  sanitizeAndroidQaText,
} = require("./android-qa-sanitization");
const { isCompletePngBuffer } = require("./png-validation");
const {
  DOCUMENT_BENCHMARK_CASES,
  DOCUMENT_QA_SCENARIOS,
  DOCUMENT_QA_SENTINELS,
  resolveDocumentQaFixture,
  resolveDocumentQaStagedExtension,
  validateDocumentQaCorpus,
} = require("./document-qa-fixtures");
const DEFAULT_SCENARIO_PACK = "core";
const DEFAULT_TAP_SAFE_BOTTOM_INSET_RATIO = 0.14;
const DEFAULT_TAP_SAFE_BOTTOM_INSET_MIN_PX = 220;
// Native and extended keep the stable secondary surface; live catalog smokes stay targeted, in catalog, or behind all.
const STABLE_SECONDARY_SCENARIOS = [
  "swap-model-cta",
  "hf-token-education",
  "conversations-management",
];
const CORE_SCENARIOS = [
  "home-smoke",
  "bottom-tabs",
  "new-chat-cta",
];
const CATALOG_SCENARIOS = [
  "variant-picker-smoke",
];
const STATE_MUTATING_CATALOG_SCENARIOS = [
  "variant-picker-smoke",
  "hf-catalog-hardening",
  "model-files-keyboard",
  "memory-fit-badges",
  "memory-fit-download-warning",
];
const STORAGE_SCENARIOS = [
  "storage-cache-clear",
];
const ATTACHMENT_SCENARIOS = [
  "chat-attachment-current-state-smoke",
];
const PRECONDITIONED_ATTACHMENT_SCENARIOS = [
  "chat-attachment-text-only-fallback",
];
const PREPARED_ATTACHMENT_SCENARIOS = [
  "chat-attachment-preview-remove",
];
const PREPARED_ATTACHMENT_SEND_SCENARIOS = [
  "chat-attachment-prepared-send",
];
const BRANCH_REGENERATION_SCENARIOS = [
  "branch-regeneration-01-fixture",
  "branch-regeneration-02-trailing-model-switch",
  "branch-regeneration-03-force-stop-before-token",
  "branch-regeneration-04-relaunch-old-branch",
  "branch-regeneration-05-force-stop-after-partial",
  "branch-regeneration-06-relaunch-partial-branch",
  "branch-regeneration-07-success",
  "branch-regeneration-08-stop-before-output",
  "branch-regeneration-09-stop-after-partial",
  "branch-regeneration-10-reasoning-clear",
  "branch-regeneration-11-image-attachment",
  "branch-regeneration-12-document-attachment",
  "branch-regeneration-13-audio-attachment",
  "branch-regeneration-14-delete-conversation",
  "branch-regeneration-15-clear-history-relaunch",
];
const DOCUMENT_SCENARIOS = DOCUMENT_QA_SCENARIOS.map((scenario) => scenario.id);
const DOCUMENT_BENCHMARK_SCENARIOS = DOCUMENT_BENCHMARK_CASES.map(
  (benchmarkCase) => `document-benchmark-${benchmarkCase.id}`
);
const SCENARIO_PACK_SCENARIOS = {
  core: CORE_SCENARIOS,
  catalog: CATALOG_SCENARIOS,
  storage: STORAGE_SCENARIOS,
  attachments: ATTACHMENT_SCENARIOS,
  "attachments-preconditioned": PRECONDITIONED_ATTACHMENT_SCENARIOS,
  "attachments-prepared": PREPARED_ATTACHMENT_SCENARIOS,
  "attachments-prepared-send": PREPARED_ATTACHMENT_SEND_SCENARIOS,
  "branch-regeneration": BRANCH_REGENERATION_SCENARIOS,
  documents: DOCUMENT_SCENARIOS,
  inference: ["runtime-inference-lifecycle", "runtime-model-resources", "runtime-stage3", "runtime-local-tools"],
  retrieval: ["runtime-inference-lifecycle", "runtime-model-resources", "runtime-stage3", "runtime-local-tools", "runtime-document-retrieval"],
  "retrieval-publication": ["runtime-inference-lifecycle", "runtime-model-resources", "runtime-stage3", "runtime-local-tools", "runtime-document-index-publication"],
  tts: ["runtime-inference-lifecycle", "runtime-model-resources", "runtime-stage3", "runtime-local-tools", "runtime-document-index-publication", "runtime-local-tts-tokens", "runtime-local-tts-continuous"],
  "audio-voices": ['runtime-stage7-recording', 'runtime-stage7-audio-input', 'runtime-stage7-voices'],
  "document-benchmark": DOCUMENT_BENCHMARK_SCENARIOS,
  "dependency-ui": [
    ...CORE_SCENARIOS,
    "style-screenshots",
  ],
  runtime: [
    ...CORE_SCENARIOS,
    "language-switch",
    "conversations-management",
  ],
  native: [
    ...CORE_SCENARIOS,
    ...STABLE_SECONDARY_SCENARIOS,
    "native-glass-theme-matrix",
    "foreground-service-notification-states",
  ],
  extended: [
    ...CORE_SCENARIOS,
    ...STABLE_SECONDARY_SCENARIOS,
  ],
};
const SCENARIO_PACKS = new Set([...Object.keys(SCENARIO_PACK_SCENARIOS), "all"]);
const SUPPORTED_ANDROID_PROVENANCE_ABIS = new Set([
  "universal",
  ...ANDROID_UNIVERSAL_ABIS,
]);

const cliOptions = require.main === module
  ? parseCliOptions(process.argv.slice(2))
  : parseCliOptions([]);
const projectRoot = path.resolve(__dirname, "..");
const appConfigPath = path.join(projectRoot, "app.json");
const artifactsRoot = path.join(projectRoot, "artifacts", "android-scenarios");
const androidRoot = path.join(projectRoot, "android");
const expoConfig = readExpoConfig();
const appPackageName = resolveAndroidQaApplicationId(
  expoConfig.packageName,
  cliOptions.isolatedQaInstall,
  cliOptions.qaInstance ?? (require.main === module ? process.env.POCKET_AI_ANDROID_QA_INSTANCE : null)
);
const appSchemeName = expoConfig.scheme;
const homeLauncherLabel = "Pocket AI";
const APP_TITLE_LABELS = ["Pocket AI"];
const HOME_SECTION_LABELS = ["Recent Conversations", "Недавние разговоры"];
const HOME_TAB_LABELS = ["Home", "Главная"];
const CHAT_TAB_LABELS = ["Chat", "Чат"];
const POST_NOTIFICATIONS_PERMISSION = "android.permission.POST_NOTIFICATIONS";
const BACKGROUND_ACTIONS_CHANNEL_ID = "RN_BACKGROUND_ACTIONS_CHANNEL";
const BACKGROUND_ACTIONS_SERVICE_CLASS = "com.asterinet.react.bgactions.RNBackgroundActionsTask";
const QA_BACKGROUND_TASK_START_RESOURCE_ID = "chat-qa-start-background-task";
const QA_BACKGROUND_TASK_STOP_RESOURCE_ID = "chat-qa-stop-background-task";
const CHAT_QA_EVIDENCE_RESOURCE_ID = "chat-qa-generation-evidence";
const CHAT_QA_HIDE_EVIDENCE_ACCESSIBILITY_LABEL =
  "chat-qa-hide-generation-evidence-action";
const BOTTOM_TAB_RESOURCE_IDS = {
  home: "bottom-tab-home",
  chat: "bottom-tab-chat",
  models: "bottom-tab-models",
  settings: "bottom-tab-settings",
};
const TAB_DESTINATION_RESOURCE_IDS = {
  home: "home-screen-content",
  chat: "chat-list-viewport",
  models: "models-screen-content",
  settings: "settings-screen-content",
};
const QA_BACKGROUND_TASK_OUTCOME_STATUSES = [
  "started",
  "already_running",
  "start_failed",
  "skipped_android_background",
  "skipped_ios_foreground",
  "skipped_no_active_task",
];
const QA_BACKGROUND_TASK_FAILURE_CATEGORIES = [
  "foreground_service_start_not_allowed",
  "security_exception",
  "native_rejection",
  "unknown",
];
const CLOSE_APP_LABELS = ["Close app", "Закрыть приложение"];
const WAIT_LABELS = ["Wait", "Подождать"];
const APP_NOT_RESPONDING_LABEL_FRAGMENTS = ["isn't responding", "не отвечает"];
const NEW_CHAT_LABELS = ["New Chat", "Новый чат"];
const ANDROID_UI_LOCALES = [
  require("../src/i18n/locales/en.json"),
  require("../src/i18n/locales/ru.json"),
];
const CHAT_EMPTY_LABELS = [
  "No messages yet",
  "Сообщений пока нет",
  ...ANDROID_UI_LOCALES.map(({ chat }) => chat.loadModelWarning),
];
const CHAT_ROUTE_LABELS = [
  ...CHAT_EMPTY_LABELS,
  "Start a new chat",
  "Начать новый чат",
  "Open model controls",
  "Открыть параметры модели",
  ...ANDROID_UI_LOCALES.map((locale) => locale.chat.headerPresetAccessibilityLabel),
  "Ask local AI...",
  "Спросите локальный ИИ...",
  "Chat message input",
  "Поле ввода сообщения",
];
const CHAT_INPUT_LABELS = [
  "Chat message input",
  "Поле ввода сообщения",
];
const ATTACH_IMAGE_LABELS = [
  "Attach an image from the photo library",
  "Прикрепить изображение из медиатеки",
];
const ATTACH_MENU_LABELS = [
  "Attach file",
  "Прикрепить файл",
];
const ATTACH_MENU_BUTTON_RESOURCE_ID = "chat-attach-menu-button";
const ATTACH_IMAGE_BUTTON_RESOURCE_ID = "chat-attach-image-button";
const ATTACH_DOCUMENT_BUTTON_RESOURCE_ID = "chat-attach-document-button";
const CHAT_DOCUMENT_BUSY_RESOURCE_ID = "chat-document-attachment-busy-indicator";
const CHAT_PRIMARY_SEND_RESOURCE_ID = "chat-primary-action-send";
const CHAT_PRIMARY_STOP_RESOURCE_ID = "chat-primary-action-stop";
const CHAT_MESSAGE_INPUT_RESOURCE_ID = "chat-message-input";
const CHAT_MODEL_SELECTOR_RESOURCE_ID = "chat-header-model-selector";
const CHAT_MODEL_SELECTOR_SHEET_RESOURCE_ID = "chat-model-selector-sheet";
const CHAT_QA_ARM_DOCUMENT_PREPARATION_RESOURCE_ID = "chat-qa-arm-during-document-preparation";
const CHAT_QA_DOCUMENT_PREPARATION_ARMED_RESOURCE_ID =
  "chat-qa-generation-armed-during-document-preparation";
const CHAT_QA_DOCUMENT_PREPARATION_GATE_PREFIX =
  "chat-qa-generation-gate-during-document-preparation-";
const CHAT_PREPARED_GENERATION_PREFIX = "chat-prepared-generation-";
const CHAT_PREPARED_ATTACHMENT_PREFIX = "chat-prepared-attachment-";
const DOCUMENT_EVIDENCE_POLICY = "sentinel-only";
// Keep stale-result QA aligned with the published 30-second native conversion wall limit.
// The margin covers delivery from the native queue back to the replacement JS/UI context.
const DOCUMENT_NATIVE_CONVERSION_DEADLINE_MS = 30_000;
const DOCUMENT_RACE_SETTLEMENT_MARGIN_MS = 5_000;
const DOCUMENT_RACE_POST_CANCEL_HORIZON_MS =
  DOCUMENT_NATIVE_CONVERSION_DEADLINE_MS + DOCUMENT_RACE_SETTLEMENT_MARGIN_MS;
const DOCUMENT_RACE_SENTINEL_POLL_INTERVAL_MS = 1_000;
const DOCUMENT_PICKER_SEARCH_RESOURCE_IDS = ["option_menu_search", "action_search"];
const DOCUMENT_PICKER_SEARCH_LABELS = ["Search", "Поиск"];
const DOCUMENT_PICKER_CONFIRM_LABELS = ["Open", "Открыть", "Select", "Выбрать"];
const DOCUMENT_PICKER_SHOW_ROOTS_LABELS = ["Show roots", "Показать корни"];
const DOCUMENT_PICKER_DOWNLOAD_LABELS = ["Download", "Downloads", "Загрузки"];
const DOCUMENT_ERROR_KEYS = {
  corrupt_document: "chatAttachmentDocumentCorrupt",
  encrypted_document: "chatAttachmentDocumentEncrypted",
  resource_limit: "chatAttachmentDocumentResourceLimit",
};
const MODELS_FILTER_TOGGLE_RESOURCE_ID = "models-filter-toggle";
const MODELS_FILTER_PANEL_RESOURCE_ID = "models-filter-panel";
const MODELS_FILTER_CLEAR_RESOURCE_ID = "models-filter-clear";
const MODELS_SORT_TOGGLE_RESOURCE_ID = "models-sort-toggle";
const MODELS_SORT_PANEL_RESOURCE_ID = "models-sort-panel";
const MODEL_WARMUP_BANNER_RESOURCE_ID = "model-warmup-banner-container";
const MODEL_WARMUP_LABEL_FRAGMENTS = [
  "Initializing",
  "Инициализация",
  "Warming up model",
  "Загрузка модели",
];
const CHAT_LIST_VIEWPORT_RESOURCE_ID = "chat-list-viewport";
const ATTACH_IMAGE_ACTION_SETTLE_TIMEOUT_MS = 8_000;
const ATTACHMENT_ACTION_BUSY_LABEL_FRAGMENTS = [
  "busy",
  "занят",
  "занято",
];
const ATTACHMENT_PREVIEW_LABELS = [
  "Attached image 1 of 1 preview",
  "Предпросмотр прикрепленного изображения 1 из 1",
];
const MESSAGE_ATTACHMENT_PREVIEW_LABELS = [
  "Message image 1 of 1 preview",
  "Предпросмотр изображения 1 из 1 в сообщении",
];
const CHAT_SEND_LABELS = ["Send message", "Отправить сообщение"];
const PREPARED_ATTACHMENT_SEND_PROMPT_PREFIX =
  "Read the exact text in the image and reply with the words you see ignore test id";
const TEXT_ONLY_FALLBACK_SEND_PROMPT_PREFIX = "Text fallback smoke";
const REMOVE_ATTACHMENT_LABELS = [
  "Remove attached image 1 of 1",
  "Удалить прикрепленное изображение 1 из 1",
];
const VISION_READINESS_MESSAGES = ANDROID_UI_LOCALES.map((locale) => locale.chat.visionReadiness);
const IMAGE_ATTACHMENT_TEXT_ONLY_FALLBACK_LABELS = VISION_READINESS_MESSAGES.flatMap((labels) => [
  labels.textOnly,
  labels.missingProjector,
  labels.ambiguousProjector,
  labels.projectorDownloading,
  labels.initializing,
  labels.failed,
  labels.noModel,
  labels.editingMessage,
  labels.unsupported,
]);
const LOADED_TEXT_ATTACHMENT_FALLBACK_LABELS = VISION_READINESS_MESSAGES.flatMap((labels) => [
  labels.textOnly,
  labels.missingProjector,
  labels.ambiguousProjector,
  labels.failed,
  labels.unsupported,
]);
const PREPARED_ASSISTANT_RESPONSE_ERROR_LABELS = [
  "Action failed",
  "Something went wrong",
  "Unknown chat generation error",
  "Engine not ready",
  "Model is not loaded",
  "Engine context changed during operation",
  "Completion was interrupted before generation started",
  "Private storage is unavailable.",
  "Load a local model before continuing.",
  "Finish or stop the current operation before starting another one.",
  "The current model is unloading. Wait a moment and try again.",
  "The selected model is no longer available on this device.",
  "The model could not be loaded. Try again or choose a different profile.",
  "This GGUF file cannot be loaded as a text model",
  "Not enough memory to load this model.",
  "This model may not fit in memory with the current settings.",
  "There is not enough free storage to finish this download.",
  "This model does not expose a reliable file size yet.",
  "This model metadata could not be resolved yet.",
  "The download failed because the remote server returned an error.",
  "The downloaded file could not be verified.",
  "The downloaded file could not be found on disk.",
  "Type a message before sending.",
  "This message is too long for the current context window.",
  "The image could not be copied into app storage.",
  "You can attach up to 4 images.",
  "One attached image is no longer available on device.",
  "Finish preparing or remove failed image attachments before sending.",
  "Не удалось выполнить действие",
  "Неизвестная ошибка генерации чата",
  "Модель не готова",
  "Модель не загружена",
  "Приватное хранилище недоступно.",
  "Загрузите локальную модель, прежде чем продолжить.",
  "Завершите или остановите текущую операцию, прежде чем запускать новую.",
  "Текущая модель выгружается. Подождите немного и повторите попытку.",
  "Выбранная модель больше недоступна на этом устройстве.",
  "Не удалось загрузить модель. Повторите попытку или выберите другой профиль.",
  "Этот GGUF-файл нельзя загрузить как текстовую модель",
  "Недостаточно памяти для загрузки этой модели.",
  "Эта модель может не поместиться в память с текущими настройками.",
  "Недостаточно свободного места, чтобы завершить загрузку.",
  "Для этой модели пока не удалось получить надежный размер файла.",
  "Не удалось получить метаданные модели.",
  "Загрузка не удалась из-за ошибки удаленного сервера.",
  "Не удалось проверить скачанный файл.",
  "Скачанный файл не найден на диске.",
  "Введите сообщение перед отправкой.",
  "Сообщение слишком длинное для текущего окна контекста.",
  "Не удалось скопировать изображение в хранилище приложения.",
  "Можно прикрепить не больше 4 изображений.",
  "Одно из прикрепленных изображений больше недоступно на устройстве.",
  "Дождитесь подготовки изображений или удалите неудачные вложения перед отправкой.",
];
const PREPARED_ASSISTANT_RESPONSE_NON_ANSWER_LABEL_FRAGMENTS = [
  ...CHAT_INPUT_LABELS,
  ...CHAT_SEND_LABELS,
  ...ATTACH_IMAGE_LABELS,
  ...ATTACHMENT_PREVIEW_LABELS,
  ...MESSAGE_ATTACHMENT_PREVIEW_LABELS,
  ...REMOVE_ATTACHMENT_LABELS,
  ...IMAGE_ATTACHMENT_TEXT_ONLY_FALLBACK_LABELS,
  ...LOADED_TEXT_ATTACHMENT_FALLBACK_LABELS,
  ...PREPARED_ASSISTANT_RESPONSE_ERROR_LABELS,
  "Ask local AI",
  "Спросите локальный ИИ",
  "Copy message",
  "Regenerate response",
  "Delete message",
  "Stop generating",
  "Thinking",
  "Thinking...",
  "Generating response",
  "Response failed",
  "Something went wrong",
  "Vision chat is not ready",
  "Vision support could not start",
  "Копировать сообщение",
  "Повторить ответ",
  "Удалить сообщение",
  "Остановить генерацию",
  "Думаю",
  "Генерация ответа",
  "Не удалось получить ответ",
  "Что-то пошло не так",
  "Чат с изображениями не готов",
].map(normalizeUiLabel).filter(Boolean);
const ASSISTANT_MESSAGE_CONTENT_RESOURCE_ID_FRAGMENT = "assistant-message-content-";
const ASSISTANT_MESSAGE_COMPLETE_RESOURCE_ID_FRAGMENT = "assistant-message-state-complete-";
const NO_MODEL_STATE_LABELS = [
  "NO MODEL LOADED",
  "МОДЕЛЬ НЕ ЗАГРУЖЕНА",
  ...ANDROID_UI_LOCALES.map(({ chat }) => chat.loadModelWarning),
  "Choose a local model",
  "Выберите локальную модель",
  ...ANDROID_UI_LOCALES.map(({ chat }) => chat.loadModel),
  "Download Model",
  "Скачать модель",
  "Browse Models",
  "Открыть каталог",
];
const MODELS_TAB_LABELS = ["Models", "Модели"];
const MODEL_CATALOG_LABELS = ["Chat models", "Модели для чата", "Model Catalog", "Каталог моделей"];
const ALL_MODELS_LABELS = ["All Models", "Все модели"];
const DOWNLOADED_TAB_LABELS = ["Downloaded", "Загруженные"];
const CLEAR_FILTERS_LABELS = ["Clear filters", "Очистить фильтры"];
const MOST_DOWNLOADED_LABELS = ANDROID_UI_LOCALES.map((locale) => locale.models.sortMostDownloaded);
const MOST_POPULAR_LABELS = ANDROID_UI_LOCALES.map((locale) => locale.models.sortMostPopular);
const SETTINGS_TAB_LABELS = ["Settings", "Настройки"];
const SETTINGS_TITLE_LABELS = ["Settings", "Настройки"];
const THEME_STYLE_LABELS = ["Visual Style", "Визуальный стиль"];
const THEME_MODE_RESOURCE_IDS = {
  light: "settings-theme-mode-light",
  system: "settings-theme-mode-system",
  dark: "settings-theme-mode-dark",
};
const THEME_STYLE_RESOURCE_IDS = {
  default: "settings-theme-style-default",
  glass: "settings-theme-style-glass",
};
const THEME_STYLE_CONTAINER_RESOURCE_ID = "settings-visual-style-container";
const THEME_STYLE_CONTROL_RESOURCE_ID = "settings-theme-style-control";
const THEME_STYLE_SHEET_RESOURCE_ID = "settings-theme-style-sheet";
const THEME_MODE_CONTROL_RESOURCE_ID = "settings-theme-mode-control";
const LANGUAGE_ROW_LABELS = ["Language", "Язык"];
const STORAGE_MANAGER_LABELS = ["Storage Manager", "Управление хранилищем"];
const CLEAR_ACTIVE_CACHE_LABELS = ANDROID_UI_LOCALES.map((locale) => locale.storageManager.clearCacheTitle);
const STORAGE_CLEAR_CACHE_RESOURCE_ID = "storage-manager-clear-cache";
const STORAGE_CLEAR_CHAT_RESOURCE_ID = "storage-manager-clear-chat";
const ANDROID_DIALOG_POSITIVE_BUTTON_RESOURCE_ID = "android:id/button1";
const STORAGE_CACHE_QA_DIRECTORY = "cache/pocket-ai-storage-qa";
const STORAGE_CACHE_QA_SENTINEL = `${STORAGE_CACHE_QA_DIRECTORY}/sentinel.bin`;
const PERFORMANCE_COPY_TRACE_LABELS = ["Copy trace", "Копировать трассу"];
const PERFORMANCE_DUMP_TO_LOGCAT_LABELS = ["Dump to logcat", "Выгрузить в logcat"];
const PERFORMANCE_ENABLE_INSTRUMENTATION_LABELS = ["Enable instrumentation", "Включить инструментацию"];
const HF_TOKEN_LABELS = ["Hugging Face Token", "Токен Hugging Face"];
const ACCESS_TOKEN_LABELS = ANDROID_UI_LOCALES.map((locale) => locale.settings.huggingFaceTokenInputLabel);
const TOKEN_PURPOSE_LABELS = ["What this token does", "Что делает этот токен"];
const GET_TOKEN_LABELS = ["Get token", "Получить токен"];
const ACTIVE_MODEL_CTA_LABELS = [
  "Swap Model",
  "Choose Model",
  "Browse Models",
  "Сменить модель",
  "Выбрать модель",
  "Открыть каталог",
];
const CONVERSATIONS_TITLE_LABELS = ["All Conversations", "Все разговоры"];
const MANAGE_CONVERSATIONS_LABELS = ["Manage", "Управлять"];
const CONVERSATIONS_SEARCH_LABELS = ["Search conversations", "Поиск по разговорам"];
const DELETE_LABELS = ["Delete", "Удалить"];
const APP_FOREGROUND_MARKER_LABELS = [
  "NO MODEL LOADED",
  "МОДЕЛЬ НЕ ЗАГРУЖЕНА",
  "Active model",
  "Активная модель",
  "Choose a local model",
  "Выберите локальную модель",
  ...ACTIVE_MODEL_CTA_LABELS,
  ...HOME_SECTION_LABELS,
  ...NEW_CHAT_LABELS,
  "No conversations yet",
  "Разговоров пока нет",
];
const MODEL_DETAILS_TITLE_LABELS = ["Model details", "Детали модели"];
const MODEL_DETAILS_BACK_LABELS = ["Go back", "Вернуться назад"];
const MODEL_DETAILS_CTA_LABELS = ["Details", "Детали"];
const OPEN_ON_HF_LABELS = ["Open on HF", "Открыть на HF"];
const VARIANT_PICKER_TITLE_LABELS = ["Choose GGUF file", "Выберите GGUF-файл"];
const MODEL_CATALOG_LOADING_LABELS = ["Searching Hugging Face...", "Поиск в Hugging Face..."];
const MODEL_CATALOG_EMPTY_OR_ERROR_LABELS = [
  "No models found",
  "Модели не найдены",
  "The model could not be loaded",
  "Не удалось загрузить модель",
];
const RAM_FIT_RISK_BADGE_LABELS = [
  ...ANDROID_UI_LOCALES.flatMap(({ models }) => [
    models.ramLikelyOom,
    models.ramBorderline,
    models.ramFitUnknown,
    models.ramWarning,
  ]),
  "Likely OOM",
  "Вероятен OOM",
];
const RAM_FIT_BADGE_LABELS = [
  ...ANDROID_UI_LOCALES.map(({ models }) => models.ramFitYes),
  ...RAM_FIT_RISK_BADGE_LABELS,
];
const DOWNLOAD_CTA_LABELS = [
  "Download",
  "Скачать",
];
const DOWNLOAD_WARNING_TITLE_LABELS = [
  "Memory Warning",
  "Size could not be verified",
  "Предупреждение о памяти",
  "Размер не удалось подтвердить",
];
const DOWNLOAD_WARNING_CANCEL_LABELS = [
  "Cancel",
  "CANCEL",
  "Отмена",
  "ОТМЕНА",
];
const INITIAL_APP_VISIBLE_TIMEOUT_MS = 60_000;
const HOME_ROUTE_TIMEOUT_MS = 90_000;
const CHAT_ROUTE_TIMEOUT_MS = 120_000;
const SETTINGS_ROUTE_TIMEOUT_MS = 60_000;
const CLEAR_TEXT_INPUT_PRIMARY_TIMEOUT_MS = 2_000;
const CLEAR_TEXT_INPUT_FALLBACK_TIMEOUT_MS = 2_000;
const CLEAR_TEXT_INPUT_FALLBACK_TOTAL_TIMEOUT_MS = 5_000;
const DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT = 128;
const ADB_INPUT_TEXT_TIMEOUT_MS = 5_000;
const ADB_INPUT_TEXT_MAX_ATTEMPTS = 3;
const ADB_INPUT_TEXT_CONFIRM_TIMEOUT_MS = 5_000;
const DOCUMENT_PROMPT_KEYEVENT_BATCH_SIZE = 16;
const ENABLED_ACTION_SETTLE_TIMEOUT_MS = 10_000;
const TRANSIENT_SURFACE_BACK_MAX_ATTEMPTS = 3;
const TRANSIENT_SURFACE_BACK_QUIET_DELAY_MS = 5_000;
const TRANSIENT_SURFACE_BACK_TIMEOUT_MS = 0;
// Catalog tree metadata calls can occupy the device for up to 20 seconds. Waiting beyond that
// boundary avoids queuing duplicate taps that later toggle the requested filter state back again.
const CATALOG_FILTER_PANEL_SETTLE_TIMEOUT_MS = 30_000;
const CATALOG_FILTER_ACTION_QUIET_DELAY_MS = 5_000;
const CATALOG_FILTER_POLL_INTERVAL_MS = 2_000;
// A live HF enrichment pass can keep React/Accessibility from applying a filter mutation while
// uiautomator is polling. Keep this path completely quiet, then take one authoritative snapshot.
const CATALOG_FILTER_MUTATION_QUIET_DELAY_MS = 75_000;
const CATALOG_FILTER_MUTATION_SETTLE_TIMEOUT_MS = 0;
const ROUTE_ACTION_QUIET_DELAY_MS = 5_000;
const ROUTE_POLL_INTERVAL_MS = 2_000;
const BOTTOM_TAB_ACTION_QUIET_DELAY_MS = 5_000;
const MODEL_CATALOG_EXIT_QUIET_DELAY_MS = 75_000;
const MODEL_DETAILS_ROUTE_TIMEOUT_MS = 25_000;
const DOWNLOAD_WARNING_QUIET_DELAY_MS = 75_000;
const DOWNLOAD_WARNING_SETTLE_TIMEOUT_MS = 0;
const MODEL_WARMUP_DETECTION_TIMEOUT_MS = 2_000;
const MODEL_WARMUP_SETTLE_TIMEOUT_MS = 180_000;
const UI_HIERARCHY_DUMP_COMMAND_TIMEOUT_MS = 5_000;
const ADB_COMMAND_TIMEOUT_MS = 15_000;
const LOGCAT_EVIDENCE_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const LOGCAT_COLLECTOR_START_TIMEOUT_MS = 10_000;
const LOGCAT_COLLECTOR_STOP_TIMEOUT_MS = 10_000;
const LOGCAT_COLLECTOR_FORCE_STOP_TIMEOUT_MS = 5_000;
const SCREENSHOT_CAPTURE_MAX_ATTEMPTS = 4;
const SCREENSHOT_CAPTURE_RETRY_DELAY_MS = 350;
// Keep physical screenshot transfers bounded so an interrupted ADB transport can resume from
// one independently validated chunk instead of repeating the whole PNG.
const PHYSICAL_SCREENSHOT_CHUNK_SIZE_BYTES = 32 * 1024;
// Accessibility nodes can become visible before SurfaceFlinger has committed the final frame.
// Give successful routes a short visual-settle window so QA evidence does not capture a
// transient black surface immediately after navigation.
const PASSED_SCENARIO_SCREENSHOT_SETTLE_MS = 1_000;
const REPORT_ARTIFACT_PATH_FIELDS = [
  "screenshotPath",
  "uiDumpPath",
  "logcatPath",
  "provenancePath",
];
const REPORT_PRIVATE_FIELDS = new Set([
  "rawLogPath",
  "rawLogPaths",
  "systemRawLogPath",
  "privateLogcatPath",
  "logcatCollector",
]);
const REPORT_MAX_DEPTH = 8;
const REPORT_MAX_COLLECTION_ENTRIES = 100;
const REPORT_MAX_STRING_LENGTH = 2_048;
const QA_PROVENANCE_PATH = path.join(artifactsRoot, "build-provenance-latest.json");
const BRANCH_EVIDENCE_DIRECTORY = "branch-regeneration";
const PRIVATE_LOGCAT_DIRECTORY = path.join(
  projectRoot,
  "node_modules",
  ".cache",
  "pocket-ai-android",
  "scenario-logcat"
);
const BRANCH_GENERATION_TIMEOUT_MS = 240_000;
const BRANCH_PARTIAL_TIMEOUT_MS = 120_000;
const BRANCH_FIXTURE_SCAN_LIMIT = 24;
const BRANCH_TOPOLOGY_SWIPE_MAX_DISTANCE_PX = 480;
const FATAL_LOG_PATTERNS = [
  /FATAL EXCEPTION/i,
  /Fatal signal\s+\d+|SIGABRT|SIGBUS|SIGFPE|SIGILL|SIGSEGV/i,
  /ANR in com\.github\.tah10n\.pocketai/i,
  /Unhandled JS Exception/i,
  /Unable to load script/i,
  /JSApplicationIllegalArgumentException/i,
  /ReactNativeJS.*(?:Invariant Violation|ReferenceError|TypeError)/i,
];
let activeQaProvenance = null;
const DOCUMENT_FAILURE_CODES_BY_STAGE = Object.freeze({
  "not-applicable": "document_not_applicable",
  precondition: "document_precondition_failed",
  runner: "document_runner_failed",
  scenario: "document_scenario_failed",
  skip: "document_scenario_skipped",
});
const DOCUMENT_FAILURE_STAGES = new Set(Object.keys(DOCUMENT_FAILURE_CODES_BY_STAGE));
const DOCUMENT_REPORT_IDS = new Set([
  ...DOCUMENT_SCENARIOS,
  ...DOCUMENT_BENCHMARK_SCENARIOS,
  "current-head-provenance",
  "current-head-provenance-final",
  "runner-failure",
]);
const DOCUMENT_QA_HOST_CHECKPOINTS = new Set([
  "fixtures-staged",
  "home-ready",
  "warmup-ready",
  "chat-ready",
  "attachment-picker-start",
  "attachment-picker-selected",
  "attachment-count-confirmed",
  "attachment-idle",
  "attachment-ready",
  "document-gate-armed",
  "document-gate-active",
  "prompt-focus-start",
  "prompt-focused",
  "prompt-primer-cleared",
  "prompt-injected",
  "keyboard-dismissed",
  "send-tapped",
  "turn-confirmed",
  "stop-check",
  "stop-tapped",
  "cancel-settled",
  "thread-switch-tapped",
  "navigation-blocked",
  "model-selector-tapped",
  "model-switch-blocked",
  "stale-window-cleared",
]);

function recordDocumentQaHostCheckpoint(adbPath, serial, stage, options = {}) {
  if (!DOCUMENT_QA_HOST_CHECKPOINTS.has(stage)) {
    throw new Error("Unknown document QA host checkpoint.");
  }
  const runCommand = options.runCommand ?? runChecked;
  const writeLog = options.logFn ?? log;
  runCommand(adbPath, [
    "-s", serial, "shell", "log", "-p", "i", "-t", "PocketAnyDocQaHost", `stage=${stage}`,
  ], { stdio: "ignore" });
  writeLog(`Document QA checkpoint: ${stage}.`);
}

function buildDocumentFailureFields(_error, stage) {
  const failureStage = DOCUMENT_FAILURE_STAGES.has(stage) ? stage : "scenario";
  return {
    errorCode: DOCUMENT_FAILURE_CODES_BY_STAGE[failureStage],
    failureStage,
  };
}

function markDocumentScenarioFailureRecorded(error, stage) {
  const fields = buildDocumentFailureFields(error, stage);
  const safeError = new Error(fields.errorCode);
  safeError.code = fields.errorCode;
  safeError.failureStage = fields.failureStage;
  return markScenarioFailureRecorded(safeError);
}

function isDocumentEvidenceInvocation(options = {}) {
  return options.pack === "documents"
    || options.pack === "document-benchmark"
    || DOCUMENT_REPORT_IDS.has(options.scenario);
}

function describeDocumentScenarioConsoleError(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return Object.values(DOCUMENT_FAILURE_CODES_BY_STAGE).includes(code)
    ? code
    : "document_scenario_run_failed";
}

if (require.main === module) {
  main().catch((error) => {
    const description = isDocumentEvidenceInvocation(cliOptions)
      ? describeDocumentScenarioConsoleError(error)
      : describeAndroidQaError(error, "scenario-run-failed");
    console.error(`[android-scenarios] ${description}`);
    process.exit(1);
  });
}

async function main() {
  const scenarios = buildScenarios();

  if (cliOptions.list) {
    printScenarioList(scenarios);
    return;
  }

  const selectedScenarios = selectScenarios(scenarios, cliOptions);
  const sentinelOnlyRun = selectedScenarios.length > 0 && selectedScenarios.every(
    (scenario) => scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY
  );
  const requiresCurrentHeadProvenance = selectedScenarios.some(
    (scenario) => scenario.requiresCurrentHeadProvenance
  );

  if (selectedScenarios.length === 0) {
    throw new Error(
      cliOptions.scenario
        ? `Unknown scenario "${cliOptions.scenario}". Run with --list to see available scenarios.`
        : "No scenarios were selected."
    );
  }

  fs.mkdirSync(artifactsRoot, { recursive: true });
  try {
    validateScenarioExecutionOptions(selectedScenarios, cliOptions);
    configureScenarioBuildEnvironment(cliOptions, requiresCurrentHeadProvenance);
  } catch (error) {
    const results = [{
      id: "current-head-provenance",
      status: "failed",
      failureKind: "precondition",
      durationMs: 0,
      ...(sentinelOnlyRun
        ? {
            evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
            ...buildDocumentFailureFields(error, "precondition"),
          }
        : { error: error instanceof Error ? error.message : String(error) }),
    }];
    writeReport(results);
    throw sentinelOnlyRun
      ? markDocumentScenarioFailureRecorded(error, "precondition")
      : markScenarioFailureRecorded(error);
  }

  const adbPath = resolveAdbPath();
  const launchPlan = buildScenarioLaunchPlan(cliOptions, () => resolveTargetSerial(adbPath, cliOptions));
  let scenarioMetro = null;
  let activeLogcatCollector = null;
  let removeResourceSignalHandlers = () => {};
  let mainError = null;

  try {
    if (launchPlan.shouldLaunch) {
      if (shouldPrepareMetroForScenarioLaunch()) {
        scenarioMetro = await ensureMetroServer({
          foreground: false,
          preferredPort: cliOptions.port ?? undefined,
        });
        if (scenarioMetro.started) {
          removeResourceSignalHandlers = installScenarioResourceSignalHandlers(
            () => ({
              metro: scenarioMetro,
              logcatCollector: activeLogcatCollector,
            })
          );
          scenarioMetro.removeSignalHandlers?.();
        }
      }
      launchApp(launchPlan.serialBeforeLaunch, scenarioMetro?.port ?? cliOptions.port);
    }

    if (!scenarioMetro?.started) {
      removeResourceSignalHandlers = installScenarioResourceSignalHandlers(
        () => ({
          metro: scenarioMetro,
          logcatCollector: activeLogcatCollector,
        })
      );
    }

    const serial = launchPlan.serialBeforeLaunch || resolveTargetSerial(adbPath, cliOptions);
    const context = createScenarioContext(adbPath, serial);
    const results = [];

    try {
      await context.ensureAppVisible();
      await dismissDebuggerBannerIfPresent(adbPath, serial);

      try {
        if (requiresCurrentHeadProvenance && cliOptions.preserveRunningApp) {
          throw new ScenarioPreconditionFailureError(
            "Current-head scenarios cannot use --preserve-running-app because the live JS surface would not be relaunched from verified source."
          );
        }
        activeQaProvenance = requiresCurrentHeadProvenance
          ? readAndValidateQaProvenance(adbPath, serial)
          : null;
      } catch (error) {
        results.push({
          id: "current-head-provenance",
          status: "failed",
          failureKind: "precondition",
          durationMs: 0,
          ...(sentinelOnlyRun
            ? {
                evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
                ...buildDocumentFailureFields(error, "precondition"),
              }
            : { error: error instanceof Error ? error.message : String(error) }),
        });
        writeReport(results);
        throw sentinelOnlyRun
          ? markDocumentScenarioFailureRecorded(error, "precondition")
          : markScenarioFailureRecorded(error);
      }

      for (const scenario of selectedScenarios) {
        if (activeLogcatCollector) {
          cleanupAndroidLogcatCollector(activeLogcatCollector);
          activeLogcatCollector = null;
        }
        const startedAt = Date.now();
        log(`Running scenario: ${scenario.id} [${scenario.tier}]`);
        context.resetStepEvidence(scenario.id);
        let logcatCollector = null;

        try {
          if (scenario.captureFullEvidence) {
            logcatCollector = await startAndroidLogcatCollector(
              {
                adbPath,
                serial,
                packageName: appPackageName,
                stem: scenario.id,
              },
              {
                onCollectorCreated: (collector) => {
                  activeLogcatCollector = collector;
                },
              }
            );
            context.setStepLogcatCollector(logcatCollector);
          }

          const outcome = await scenario.run(context);

          if (outcome && outcome.status === "skipped") {
            await stopAndroidLogcatCollector(logcatCollector);
            recordScenarioSkip({
              scenario,
              results,
              startedAt,
              reason: outcome.reason,
              context,
            });
            writeReport(results);
            continue;
          }

          if (outcome && outcome.status === "not_applicable") {
            if (scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY) {
              await stopAndroidLogcatCollector(logcatCollector);
              results.push({
                id: scenario.id,
                tier: scenario.tier,
                step: scenario.step,
                status: "not_applicable",
                durationMs: Date.now() - startedAt,
                evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
                ...buildDocumentFailureFields(null, "not-applicable"),
              });
              log(`NOT APPLICABLE ${scenario.id}: document_not_applicable`);
              writeReport(results);
              continue;
            }
            const screenshotPath = await captureSettledScenarioScreenshot(
              context,
              path.join(BRANCH_EVIDENCE_DIRECTORY, `${scenario.id}.png`)
            );
            await stopAndroidLogcatCollector(logcatCollector);
            const evidence = captureScenarioEvidence({
              adbPath,
              serial,
              scenario,
              screenshotPath,
              checkpoints: context.consumeStepCheckpoints(),
              logcatCollector,
            });
            results.push({
              id: scenario.id,
              tier: scenario.tier,
              step: scenario.step,
              status: "not_applicable",
              durationMs: Date.now() - startedAt,
              ...evidence,
              reason: outcome.reason,
              ...(outcome.details ? { details: outcome.details } : {}),
            });
            log(`NOT APPLICABLE ${scenario.id}: ${outcome.reason}`);
            writeReport(results);
            continue;
          }

          const sentinelOnlyEvidence = scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY;
          const outcomeScreenshotPath = getScenarioOutcomeScreenshotPath(outcome);
          const screenshotPath = sentinelOnlyEvidence
            ? null
            : outcomeScreenshotPath ?? await captureSettledScenarioScreenshot(
                context,
                scenario.captureFullEvidence
                  ? path.join(BRANCH_EVIDENCE_DIRECTORY, `${scenario.id}.png`)
                  : `${scenario.id}.png`
              );
          await stopAndroidLogcatCollector(logcatCollector);
          const evidence = sentinelOnlyEvidence
            ? { evidencePolicy: DOCUMENT_EVIDENCE_POLICY }
            : scenario.captureFullEvidence
            ? captureScenarioEvidence({
                adbPath,
                serial,
                scenario,
                screenshotPath,
                checkpoints: context.consumeStepCheckpoints(),
                logcatCollector,
              })
            : { screenshotPath };
          results.push({
            id: scenario.id,
            tier: scenario.tier,
            step: scenario.step,
            status: "passed",
            durationMs: Date.now() - startedAt,
            ...evidence,
            ...(outcome?.details ? { details: outcome.details } : {}),
          });
          log(`PASS ${scenario.id}`);
          writeReport(results);
        } catch (caughtError) {
          let error = caughtError;
          if (logcatCollector && !logcatCollector.stopAttempted) {
            try {
              await stopAndroidLogcatCollector(logcatCollector);
            } catch (collectorError) {
              error = combineScenarioErrors(error, collectorError);
            }
          }

          if (error instanceof ScenarioSkipFailureError) {
            throw error;
          }

          if (error instanceof ScenarioSkipError) {
            recordScenarioSkip({
              scenario,
              results,
              startedAt,
              reason: error.message,
              context,
            });
            writeReport(results);
            continue;
          }

          const evidence = captureFailedScenarioEvidence({
            adbPath,
            serial,
            scenario,
            context,
            logcatCollector,
            error,
          });
          results.push({
            id: scenario.id,
            tier: scenario.tier,
            step: scenario.step,
            status: "failed",
            durationMs: Date.now() - startedAt,
            ...evidence,
            ...(scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY
              ? buildDocumentFailureFields(error, "scenario")
              : { error: error instanceof Error ? error.message : String(error) }),
            ...(error instanceof ScenarioPreconditionFailureError
              ? { failureKind: "precondition" }
              : {}),
          });
          writeReport(results);
          throw scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY
            ? markDocumentScenarioFailureRecorded(error, "scenario")
            : markScenarioFailureRecorded(error);
        } finally {
          context.setStepLogcatCollector(null);
          if (logcatCollector) {
            let cleanupSucceeded = false;
            try {
              cleanupAndroidLogcatCollector(logcatCollector);
              cleanupSucceeded = true;
            } catch (cleanupError) {
              log(scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY
                ? `Could not remove private document QA evidence for ${scenario.id}: document_cleanup_failed`
                : `Could not remove private logcat capture for ${scenario.id}: ${describeAndroidQaError(cleanupError, "logcat-cleanup-failed")}`);
            } finally {
              if (cleanupSucceeded && activeLogcatCollector === logcatCollector) {
                activeLogcatCollector = null;
              }
            }
          }
        }
      }

      if (requiresCurrentHeadProvenance) {
        try {
          activeQaProvenance = readAndValidateQaProvenance(adbPath, serial);
        } catch (error) {
          results.push({
            id: "current-head-provenance-final",
            status: "failed",
            failureKind: "precondition",
            durationMs: 0,
            ...(sentinelOnlyRun
              ? {
                  evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
                  ...buildDocumentFailureFields(error, "precondition"),
                }
              : { error: error instanceof Error ? error.message : String(error) }),
          });
          writeReport(results);
          throw sentinelOnlyRun
            ? markDocumentScenarioFailureRecorded(error, "precondition")
            : markScenarioFailureRecorded(error);
        }
      }

      writeReport(results);
      log(`Completed ${results.length} basic scenario(s).`);
    } catch (error) {
      if (!shouldAppendRunnerFailure(error)) {
        throw error;
      }

      if (sentinelOnlyRun) {
        results.push({
          id: "runner-failure",
          status: "failed",
          durationMs: 0,
          evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
          ...buildDocumentFailureFields(error, "runner"),
        });
        writeReport(results);
        throw markDocumentScenarioFailureRecorded(error, "runner");
      }

      try {
        const evidence = captureRunnerFailureEvidence({ adbPath, serial, context, selectedScenarios });

        results.push({
          id: "runner-failure",
          status: "failed",
          durationMs: 0,
          ...evidence,
          error: error instanceof Error ? error.message : String(error),
        });
        writeReport(results);
      } catch (captureError) {
        results.push({
          id: "runner-failure",
          status: "failed",
          durationMs: 0,
          error: error instanceof Error ? error.message : String(error),
          captureError: captureError instanceof Error ? captureError.message : String(captureError),
        });
        writeReport(results);
      }

      throw error;
    }
  } catch (error) {
    mainError = error;
    throw error;
  } finally {
    let logcatCleanupError = null;
    if (activeLogcatCollector) {
      try {
        cleanupAndroidLogcatCollector(activeLogcatCollector);
        activeLogcatCollector = null;
      } catch (cleanupError) {
        logcatCleanupError = cleanupError;
      }
    }
    let metroCleanupError = null;
    try {
      cleanupScenarioOwnedMetro(scenarioMetro);
      scenarioMetro = null;
    } catch (cleanupError) {
      metroCleanupError = cleanupError;
    }
    const cleanupErrors = [logcatCleanupError, metroCleanupError].filter(Boolean);
    if (cleanupErrors.length === 0) {
      removeResourceSignalHandlers();
    }
    if (cleanupErrors.length > 0) {
      if (!mainError && cleanupErrors.length === 1) {
        throw cleanupErrors[0];
      }
      throw new AggregateError(
        [mainError, ...cleanupErrors].filter(Boolean),
        mainError
          ? `Android scenario run failed (${mainError.message}) and owned-resource cleanup also failed.`
          : "Android scenario owned-resource cleanup failed."
      );
    }
  }
}

function isRuntimeScenario(scenario) {
  return scenario.id.startsWith("runtime-");
}

function captureRunnerFailureEvidence({ adbPath, serial, context, selectedScenarios }) {
  // Report I/O and cleanup can also fail after a runtime check has closed the
  // app. No fallback path may dump the next foreground window or its XML.
  if (selectedScenarios.some(isRuntimeScenario)) {
    return { screenshotPath: null };
  }
  const screenshotPath = context.captureScreenshot("run-failed.png");
  const uiDumpPath = path.join(artifactsRoot, "run-failed.xml");
  fs.writeFileSync(uiDumpPath, dumpUiHierarchy(adbPath, serial));

  const logcatPath = path.join(artifactsRoot, "run-failed-logcat.txt");
  const packageUid = resolveAndroidPackageUid(adbPath, serial, appPackageName);
  const logcat = runCapture(adbPath, [
    "-s",
    serial,
    "logcat",
    "-b",
    "all",
    `--uid=${packageUid}`,
    "-d",
    "-t",
    "400",
    "-v",
    "threadtime",
  ], {
    allowFailure: true,
  });
  fs.writeFileSync(logcatPath, sanitizeQaLogcat(logcat));
  return { screenshotPath, uiDumpPath, logcatPath };
}

function captureFailedScenarioEvidence({
  adbPath,
  serial,
  scenario,
  context,
  logcatCollector = null,
  error = null,
}) {
  if (scenario.id === "native-glass-theme-matrix" && error?.themeFailureEvidence) {
    return error.themeFailureEvidence;
  }
  try {
    if (scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY) {
      return { evidencePolicy: DOCUMENT_EVIDENCE_POLICY };
    }
    // The runtime checks force-stop their package on error. The next window
    // can be the user's launcher. Keep the sanitized step report only.
    if (isRuntimeScenario(scenario)) {
      return { screenshotPath: null };
    }
    if (!scenario.captureFullEvidence) {
      return { screenshotPath: context.captureScreenshot(`${scenario.id}-failed.png`) };
    }

    return captureScenarioEvidence({
      adbPath,
      serial,
      scenario,
      screenshotPath: context.captureScreenshot(
        path.join(BRANCH_EVIDENCE_DIRECTORY, `${scenario.id}-failed.png`)
      ),
      checkpoints: context.consumeStepCheckpoints(),
      allowFatalMatches: true,
      logcatCollector,
    });
  } catch (captureError) {
    return {
      evidenceCaptureError: captureError instanceof Error
        ? captureError.message
        : String(captureError),
    };
  }
}

function createScenarioContext(adbPath, serial) {
  let activeStepId = "scenario";
  let stepCheckpoints = [];
  let stepLogcatCollector = null;

  return {
    serial,
    resetStepEvidence: (stepId = "scenario") => {
      activeStepId = sanitizeArtifactStem(stepId);
      stepCheckpoints = [];
      stepLogcatCollector = null;
    },
    setStepLogcatCollector: (collector) => {
      stepLogcatCollector = collector;
    },
    captureCheckpoint: (label, options = {}) => {
      const checkpoint = captureCheckpointEvidence({
        adbPath,
        serial,
        stem: `${activeStepId}-${sanitizeArtifactStem(label)}`,
        expectedJsSurface: options.expectedJsSurface || "foreground",
        logcatCollector: stepLogcatCollector,
      });
      stepCheckpoints.push(checkpoint);
      return checkpoint;
    },
    consumeStepCheckpoints: () => [...stepCheckpoints],
    ensureAppVisible: async () => {
      const startedAt = Date.now();

      while (Date.now() - startedAt < INITIAL_APP_VISIBLE_TIMEOUT_MS) {
        const dismissedBlockingDialog = await dismissBlockingSystemDialogIfPresent(adbPath, serial);
        if (dismissedBlockingDialog) {
          continue;
        }

        const resumedActivityOutput = runCapture(adbPath, [
          "-s",
          serial,
          "shell",
          "dumpsys",
          "activity",
          "activities",
        ], { allowFailure: true });
        const resumedPackageName = parseResumedActivityPackage(resumedActivityOutput);

        if (resumedPackageName === appPackageName) {
          return;
        }

        const snapshot = createUiSnapshot(adbPath, serial);

        if (isScenarioAppForegroundEvidence(resumedActivityOutput, snapshot, appPackageName)) {
          return;
        }

        const homeNode = findAnyNodeInSnapshot(snapshot, HOME_SECTION_LABELS, {
          visibleOnly: true,
        });

        if (!resumedPackageName && homeNode) {
          return;
        }

        const launcherNode = findNodeInSnapshot(snapshot, homeLauncherLabel, {
          visibleOnly: true,
        });

        if (launcherNode?.bounds) {
          tapBounds(adbPath, serial, launcherNode.bounds);
          await delay(1_500);
          continue;
        }

        await delay(1_000);
      }

      throw new Error(withUiSummary(adbPath, serial, "Timed out waiting for the app to become visible after launch."));
    },
    pressHome: async () => {
      runChecked(adbPath, ["-s", serial, "shell", "input", "keyevent", "3"]);
      await delay(900);
    },
    dismissDebuggerBanner: async () => {
      await dismissDebuggerBannerIfPresent(adbPath, serial);
    },
    tapText: async (label, options = {}) => {
      await dismissDebuggerBannerIfPresent(adbPath, serial);

      const { node } = await waitForAnyTappableNode(adbPath, serial, [label], {
        timeoutMs: options.timeoutMs,
        allowBottomOverlay: options.allowBottomOverlay,
      });

      if (!node.bounds) {
        throw new Error(`"${label}" was found but has no tap bounds.`);
      }

      const { centerX, centerY } = node.bounds;
      runChecked(adbPath, [
        "-s",
        serial,
        "shell",
        "input",
        "tap",
        `${centerX}`,
        `${centerY}`,
      ]);

      await delay(options.afterTapDelayMs ?? 800);
    },
    expectText: async (label, options = {}) => {
      await waitForNode(adbPath, serial, label, {
        timeoutMs: options.timeoutMs,
        visibleOnly: true,
      });
    },
    expectAnyText: async (labels, options = {}) => {
      await waitForAnyNode(adbPath, serial, labels, {
        timeoutMs: options.timeoutMs,
        visibleOnly: true,
      });
    },
    expectResourceId: async (resourceId, options = {}) => {
      await waitForResourceId(adbPath, serial, resourceId, {
        timeoutMs: options.timeoutMs,
        visibleOnly: true,
      });
    },
    tapAnyText: async (labels, options = {}) => {
      await dismissDebuggerBannerIfPresent(adbPath, serial);

      const { label, node } = await waitForAnyTappableNode(adbPath, serial, labels, {
        timeoutMs: options.timeoutMs,
        allowBottomOverlay: options.allowBottomOverlay,
      });

      if (!node.bounds) {
        throw new Error(`"${label}" was found but has no tap bounds.`);
      }

      const { centerX, centerY } = node.bounds;
      runChecked(adbPath, [
        "-s",
        serial,
        "shell",
        "input",
        "tap",
        `${centerX}`,
        `${centerY}`,
      ]);

      await delay(options.afterTapDelayMs ?? 800);
      return label;
    },
    tapBottomTab: async (labels, options = {}) => {
      await dismissDebuggerBannerIfPresent(adbPath, serial);

      const { match, snapshot } = await waitForSnapshotMatch(
        adbPath,
        serial,
        {
          timeoutMs: options.timeoutMs,
          visibleOnly: true,
        },
        (candidateSnapshot) => findBottomTabNodeInSnapshot(candidateSnapshot, labels)
      );
      if (!match) {
        throw new Error(
          withUiSnapshotSummary(
            snapshot,
            `Timed out waiting for a bottom tab matching any of: ${labels.map((label) => `"${label}"`).join(", ")}.`
          )
        );
      }

      const { label, node } = match;

      if (!node.bounds) {
        throw new Error(`"${label}" was found but has no tap bounds.`);
      }

      const tapPoint = getBottomTabTapPoint(node);

      runChecked(adbPath, [
        "-s",
        serial,
        "shell",
        "input",
        "tap",
        `${tapPoint.centerX}`,
        `${tapPoint.centerY}`,
      ]);

      await delay(options.afterTapDelayMs ?? BOTTOM_TAB_ACTION_QUIET_DELAY_MS);
      return label;
    },
    pressBack: async () => {
      runChecked(adbPath, ["-s", serial, "shell", "input", "keyevent", "4"]);
      await delay(700);
    },
    swipeUp: async (options = {}) => {
      const gesture = resolveScenarioVerticalSwipeGesture(options.snapshot, "up", options);
      runChecked(adbPath, [
        "-s",
        serial,
        "shell",
        "input",
        "swipe",
        `${gesture.startX}`,
        `${gesture.startY}`,
        `${gesture.endX}`,
        `${gesture.endY}`,
        "250",
      ]);
      await delay(900);
    },
    swipeDown: async (options = {}) => {
      const gesture = resolveScenarioVerticalSwipeGesture(options.snapshot, "down", options);
      runChecked(adbPath, [
        "-s",
        serial,
        "shell",
        "input",
        "swipe",
        `${gesture.startX}`,
        `${gesture.startY}`,
        `${gesture.endX}`,
        `${gesture.endY}`,
        "250",
      ]);
      await delay(900);
    },
    captureScreenshot: (fileName) => {
      const screenshotPath = path.join(artifactsRoot, fileName);
      return captureAndroidScreenshot(adbPath, serial, screenshotPath);
    },
  };
}

function settingsViewport(snapshot) {
  const route = resolveSelectedBottomTabDestination(snapshot, "bottom-tab-settings", "settings-screen-content");
  const header = findResourceIdInSnapshot(snapshot, "settings-header", { visibleOnly: true });
  const viewport = snapshot.viewportBounds;
  if (!route || !header || !viewport
    || findResourceIdInSnapshot(snapshot, THEME_STYLE_SHEET_RESOURCE_ID, { visibleOnly: true })) {
    return null;
  }
  const content = route.destination.bounds;
  const scroll = findResourceIdInSnapshot(snapshot, "settings-scroll", { visibleOnly: true })?.bounds ?? content;
  return {
    top: Math.max(content.top, scroll.top, viewport.top, header.bounds.bottom),
    bottom: Math.min(content.bottom, scroll.bottom, route.tab.bounds.top,
      viewport.bottom - resolveTapSafeBottomInsetPx(viewport)),
    left: Math.max(content.left, scroll.left, viewport.left),
    right: Math.min(content.right, scroll.right, viewport.right),
  };
}

function resolveSettingsSwipe(snapshot, direction, maxDistancePx) {
  const area = settingsViewport(snapshot);
  if (!area) throw new Error("Settings swipe requires its selected tab, destination and header bounds.");
  const { top, bottom, left, right } = area;
  if (bottom - top < 320 || right - left < 80) {
    throw new Error("Settings viewport cannot provide a safe swipe distance.");
  }
  const inset = Math.min(120, Math.floor((bottom - top) * 0.2));
  const upper = top + inset;
  const lower = bottom - inset;
  const distance = Math.min(lower - upper, maxDistancePx);
  // On a busy emulator a short input swipe can register as a tap. Keep both
  // endpoints clear of actions, including the search and speech cards.
  const actions = snapshot.nodes.filter((n) => n.clickable && n.enabled && hasPositiveBounds(n.bounds));
  const margin = Math.max(4, Math.round((right - left) / 120));
  const safe = (x, y) => !actions.some(({ bounds }) => x >= bounds.left - margin && x <= bounds.right + margin
    && y >= bounds.top - margin && y <= bounds.bottom + margin);
  for (let offset = 0; offset <= lower - upper - distance; offset += margin) {
    const startY = direction === "up" ? lower - offset : upper + offset;
    const endY = direction === "up" ? startY - distance : startY + distance;
    for (const ratio of [0.5, 0.02, 0.98, 0.25, 0.75]) {
      const x = Math.round(left + (right - left) * ratio);
      if (safe(x, startY) && safe(x, endY)) return { startX: x, endX: x, startY, endY };
    }
  }
  throw new Error("No safe Settings swipe outside clickable controls.");
}

function resolveScenarioVerticalSwipeGesture(snapshot, direction, options = {}) {
  if (direction !== "up" && direction !== "down") {
    throw new Error(`Unsupported scenario swipe direction "${direction}".`);
  }

  const fallback = {
    startX: 540,
    startY: direction === "up" ? 1700 : 700,
    endX: 540,
    endY: direction === "up" ? 700 : 1700,
  };
  if (!snapshot) {
    return fallback;
  }

  const settingsHeader = findResourceIdInSnapshot(snapshot, "settings-header", { visibleOnly: true });
  const settingsContent = findResourceIdInSnapshot(snapshot, "settings-screen-content", { visibleOnly: true });
  if (settingsHeader || settingsContent) {
    return resolveSettingsSwipe(snapshot, direction, options.maxDistancePx ?? 480);
  }

  const viewport = findResourceIdInSnapshot(snapshot, CHAT_LIST_VIEWPORT_RESOURCE_ID, {
    visibleOnly: true,
  });
  if (!viewport) {
    return fallback;
  }
  if (!viewport.bounds) {
    throw new Error("The visible chat list viewport has no bounds for a safe swipe.");
  }

  const composer = findResourceIdInSnapshot(snapshot, "chat-input-bar-container", {
    visibleOnly: true,
  });
  const visibleBottom = composer?.bounds?.top > viewport.bounds.top
    ? Math.min(viewport.bounds.bottom, composer.bounds.top)
    : viewport.bounds.bottom;
  const visibleHeight = visibleBottom - viewport.bounds.top;
  if (visibleHeight < 320) {
    throw new Error(
      `The visible chat list viewport is too short for a safe swipe (${visibleHeight}px).`
    );
  }

  const verticalInset = Math.min(160, Math.max(80, Math.floor(visibleHeight * 0.2)));
  const upperY = viewport.bounds.top + verticalInset;
  const lowerY = visibleBottom - verticalInset;
  const availableDistance = lowerY - upperY;
  if (availableDistance < 160) {
    throw new Error("The visible chat list viewport cannot provide a safe swipe distance.");
  }
  const requestedMaxDistance = Number(options.maxDistancePx);
  const swipeDistance = Number.isFinite(requestedMaxDistance) && requestedMaxDistance >= 160
    ? Math.min(availableDistance, Math.floor(requestedMaxDistance))
    : availableDistance;

  const centerX = Math.round((viewport.bounds.left + viewport.bounds.right) / 2);
  return {
    startX: centerX,
    startY: direction === "up" ? lowerY : upperY,
    endX: centerX,
    endY: direction === "up"
      ? lowerY - swipeDistance
      : upperY + swipeDistance,
  };
}

async function captureSettledScenarioScreenshot(context, fileName, options = {}) {
  const wait = options.delayFn ?? delay;
  const settleDelayMs = options.settleDelayMs ?? PASSED_SCENARIO_SCREENSHOT_SETTLE_MS;

  await wait(settleDelayMs);
  return context.captureScreenshot(fileName);
}

function readExpoConfig() {
  const raw = fs.readFileSync(appConfigPath, "utf8");
  const config = JSON.parse(raw);
  const expo = config.expo || {};

  return {
    packageName: expo.android && expo.android.package,
    scheme: expo.scheme,
  };
}

function buildAppRouteDeepLinkArgs(serial, route, options = {}) {
  const packageName = options.packageName || appPackageName;
  const scheme = options.scheme || appSchemeName;
  const normalizedRoute = `${route || ""}`.replace(/^\/+/, "");

  if (!serial || !packageName || !scheme || !normalizedRoute) {
    throw new Error("Android route deep links require a serial, package, scheme, and route.");
  }

  return [
    "-s",
    serial,
    "shell",
    "am",
    "start",
    "-W",
    "-a",
    "android.intent.action.VIEW",
    "-d",
    `${scheme}://${normalizedRoute}`,
    packageName,
  ];
}

async function dismissBlockingSystemDialogIfPresent(adbPath, serial) {
  const snapshot = createUiSnapshot(adbPath, serial);
  const action = findBlockingSystemDialogAction(snapshot);

  if (!action?.node?.bounds) {
    return action ? "detected" : null;
  }

  tapBounds(adbPath, serial, action.node.bounds);
  await delay(action.kind === "wait" ? 2_000 : 1_200);
  return action.kind;
}

function findBlockingSystemDialogAction(snapshot) {
  const hasAppNotRespondingDialog = snapshot.nodes.some((node) =>
    APP_NOT_RESPONDING_LABEL_FRAGMENTS.some((fragment) => matchesUiFragment(node, fragment))
  );

  if (!hasAppNotRespondingDialog) {
    return null;
  }

  const waitAction = findAnyNodeInSnapshot(snapshot, WAIT_LABELS, { visibleOnly: true });
  if (waitAction) {
    return { ...waitAction, kind: "wait" };
  }

  const closeAppAction = findAnyNodeInSnapshot(snapshot, CLOSE_APP_LABELS, { visibleOnly: true });
  if (closeAppAction) {
    return { ...closeAppAction, kind: "close-app" };
  }

  return { kind: "detected", label: null, node: null };
}

function tapBounds(adbPath, serial, bounds) {
  runChecked(adbPath, [
    "-s",
    serial,
    "shell",
    "input",
    "tap",
    `${bounds.centerX}`,
    `${bounds.centerY}`,
  ]);
}

function escapeAdbInputText(value) {
  const normalized = String(value).trim();
  if (!/^[A-Za-z0-9 ]+$/.test(normalized)) {
    throw new Error(`ADB text input supports only ASCII letters, numbers, and spaces: ${normalized}`);
  }

  return normalized
    .replace(/%/g, "%25")
    .replace(/\s+/g, "%s");
}

function buildPreparedAttachmentSendPrompt() {
  const timestampSuffix = Date.now().toString(36).slice(-6);
  const randomSuffix = Math.floor(Math.random() * (36 ** 4)).toString(36).padStart(4, "0");
  return `${PREPARED_ATTACHMENT_SEND_PROMPT_PREFIX} qa${timestampSuffix}${randomSuffix}`;
}

function buildAdbKeyEventBatches(value, batchSize = DOCUMENT_PROMPT_KEYEVENT_BATCH_SIZE) {
  const normalized = String(value).trim();
  if (!/^[A-Za-z0-9 ]+$/.test(normalized)) {
    throw new Error(`ADB key-event input supports only ASCII letters, numbers, and spaces: ${normalized}`);
  }
  const boundedBatchSize = Number.isInteger(batchSize) && batchSize > 0
    ? batchSize
    : DOCUMENT_PROMPT_KEYEVENT_BATCH_SIZE;
  const keyEvents = [...normalized].map((character) => {
    if (character === " ") {
      return "KEYCODE_SPACE";
    }
    return `KEYCODE_${character.toUpperCase()}`;
  });
  const batches = [];
  for (let index = 0; index < keyEvents.length; index += boundedBatchSize) {
    batches.push(keyEvents.slice(index, index + boundedBatchSize));
  }
  return batches;
}

function buildDocumentQaPromptSentinel(...parts) {
  const normalized = parts
    .map((part) => String(part).trim())
    .filter(Boolean)
    .join(" ")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized || !/^[A-Za-z0-9 ]+$/.test(normalized)) {
    throw new Error("Document QA prompt parts must contain only ASCII letters, numbers, spaces, hyphens, or underscores.");
  }
  return `PQA ${normalized.toUpperCase()}`;
}

function buildDocumentQaRetrievalPrompt(promptSentinel, sentinelIds) {
  const normalizedPrompt = String(promptSentinel).trim();
  if (!/^PQA [A-Z0-9 ]+$/.test(normalizedPrompt)) {
    throw new Error("Document QA retrieval prompt must start with a constrained PQA sentinel.");
  }
  if (!Array.isArray(sentinelIds) || sentinelIds.length === 0) {
    throw new Error("Document QA retrieval prompt requires at least one known sentinel.");
  }

  const retrievalTerms = [...new Set(sentinelIds)].sort().map((sentinelId) => {
    const sentinelValue = DOCUMENT_QA_SENTINELS[sentinelId];
    if (typeof sentinelValue !== "string") {
      throw new Error("Document QA retrieval prompt contains an unknown sentinel.");
    }
    return sentinelValue.replace(/[-_]+/g, " ").toUpperCase();
  });
  const prompt = [normalizedPrompt, ...retrievalTerms]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  escapeAdbInputText(prompt);
  return prompt;
}

function buildTextOnlyFallbackSendPrompt() {
  return `${TEXT_ONLY_FALLBACK_SEND_PROMPT_PREFIX} ${Date.now()} ${Math.floor(Math.random() * 1_000_000)} Reply with hello only`;
}

function clearFocusedTextInput(
  adbPath,
  serial,
  maxDeleteCount = DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT,
  runCommand = runChecked
) {
  const primaryCommandOptions = { timeout: CLEAR_TEXT_INPUT_PRIMARY_TIMEOUT_MS };
  try {
    runCommand(adbPath, ["-s", serial, "shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_A"], primaryCommandOptions);
    runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", "KEYCODE_DEL"], primaryCommandOptions);
    return;
  } catch (error) {
    log(
      `Focused text select-all clear failed; falling back to repeated delete: ${describeAndroidQaError(error, "focused-text-clear-failed")}`
    );
  }

  const boundedMaxDeleteCount = Number.isFinite(maxDeleteCount)
    ? Math.max(0, Math.trunc(maxDeleteCount))
    : DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT;
  const fallbackStartedAt = Date.now();
  const buildFallbackCommandOptions = () => {
    const remainingTimeoutMs = CLEAR_TEXT_INPUT_FALLBACK_TOTAL_TIMEOUT_MS - (Date.now() - fallbackStartedAt);
    if (remainingTimeoutMs <= 0) {
      return null;
    }

    return {
      timeout: Math.min(CLEAR_TEXT_INPUT_FALLBACK_TIMEOUT_MS, remainingTimeoutMs),
    };
  };

  const moveEndCommandOptions = buildFallbackCommandOptions();
  if (!moveEndCommandOptions) {
    return;
  }

  runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", "KEYCODE_MOVE_END"], moveEndCommandOptions);
  for (let index = 0; index < boundedMaxDeleteCount; index += 1) {
    const fallbackCommandOptions = buildFallbackCommandOptions();
    if (!fallbackCommandOptions) {
      break;
    }

    runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", "KEYCODE_DEL"], fallbackCommandOptions);
  }
}

async function inputFocusedTextAndConfirm(adbPath, serial, value, options = {}) {
  const normalizedValue = String(value).trim();
  const escapedValue = escapeAdbInputText(normalizedValue);
  const maxAttempts = options.maxAttempts ?? ADB_INPUT_TEXT_MAX_ATTEMPTS;
  const confirmTimeoutMs = options.confirmTimeoutMs ?? ADB_INPUT_TEXT_CONFIRM_TIMEOUT_MS;
  const focusSettleMs = options.focusSettleMs ?? 250;
  const retryDelayMs = options.retryDelayMs ?? 350;
  const runCommand = options.runCommand ?? runChecked;
  const clearInput = options.clearInput ?? clearFocusedTextInput;
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const wait = options.delayFn ?? delay;
  let lastSnapshot = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    clearInput(adbPath, serial, DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT, runCommand);
    await wait(focusSettleMs);
    runCommand(adbPath, [
      "-s",
      serial,
      "shell",
      "input",
      "text",
      escapedValue,
    ], { timeout: ADB_INPUT_TEXT_TIMEOUT_MS });
    const result = await waitForSnapshotMatch(
      adbPath,
      serial,
      {
        timeoutMs: confirmTimeoutMs,
        pollIntervalMs: options.pollIntervalMs,
        createSnapshot,
        delayFn: wait,
      },
      (snapshot) => findPromptInComposerInputNode(snapshot, normalizedValue)
    );
    lastSnapshot = result.snapshot;

    if (result.match) {
      return result.match;
    }

    if (attempt < maxAttempts) {
      log(`ADB text input read-back mismatch on attempt ${attempt}; retrying the full value.`);
      await wait(retryDelayMs);
    }
  }

  throw new Error(
    withUiSnapshotSummary(
      lastSnapshot,
      `Timed out confirming the exact text prompt "${normalizedValue}" in the focused chat input after ${maxAttempts} attempts.`
    )
  );
}

async function waitForEnabledAnyNode(adbPath, serial, labels, options = {}) {
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    {
      ...options,
      timeoutMs: options.timeoutMs ?? ENABLED_ACTION_SETTLE_TIMEOUT_MS,
    },
    (candidateSnapshot) => {
      const candidate = findAnyNodeInSnapshot(candidateSnapshot, labels, {
        ...options,
        visibleOnly: true,
      });
      if (!candidate || candidate.node.enabled === false || candidate.node.clickable !== true) {
        return null;
      }
      return candidate;
    }
  );

  if (match) {
    return match;
  }

  throw new Error(
    withUiSnapshotSummary(
      snapshot,
      `Timed out waiting for an enabled action matching any of: ${labels.map((label) => `"${label}"`).join(", ")}.`
    )
  );
}

function findCatalogRiskModelCard(adbPath, serial, snapshot = null) {
  const resolvedSnapshot = snapshot || createUiSnapshot(adbPath, serial);
  const riskBadges = findNodesForLabelsInSnapshot(resolvedSnapshot, RAM_FIT_RISK_BADGE_LABELS, {
    visibleOnly: true,
  }).filter((node) => isBoundsClearOfBottomOverlay(node.bounds, resolvedSnapshot.viewportBounds));
  const detailNodes = findNodesForLabelsInSnapshot(resolvedSnapshot, MODEL_DETAILS_CTA_LABELS, {
    visibleOnly: true,
  }).filter((node) => isBoundsClearOfBottomOverlay(node.bounds, resolvedSnapshot.viewportBounds));

  if (riskBadges.length === 0 || detailNodes.length === 0) {
    return null;
  }

  const pair = pickClosestNodePair(riskBadges, detailNodes);
  if (!pair) {
    return null;
  }

  return {
    riskBadgeNode: pair.sourceNode,
    detailsNode: pair.targetNode,
  };
}

class ScenarioSkipError extends Error {}

class ScenarioSkipFailureError extends Error {}

class ScenarioPreconditionFailureError extends Error {}

function shouldAppendRunnerFailure(error) {
  return !(
    error instanceof ScenarioSkipFailureError
    || error?.scenarioFailureRecorded === true
  );
}

function markScenarioFailureRecorded(error) {
  const normalizedError = error instanceof Error ? error : new Error(String(error));
  Object.defineProperty(normalizedError, "scenarioFailureRecorded", {
    configurable: true,
    value: true,
  });
  return normalizedError;
}

function combineScenarioErrors(primaryError, secondaryError) {
  const primary = primaryError instanceof Error
    ? primaryError
    : new Error(String(primaryError));
  const secondary = secondaryError instanceof Error
    ? secondaryError
    : new Error(String(secondaryError));
  const message = `${primary.message} Android logcat evidence also failed: ${secondary.message}`;
  const CombinedError = (
    primary instanceof ScenarioPreconditionFailureError
    || secondary instanceof ScenarioPreconditionFailureError
  )
    ? ScenarioPreconditionFailureError
    : Error;
  const combined = new CombinedError(message, { cause: primary });
  combined.errors = [primary, secondary];
  return combined;
}

function recordScenarioSkip({
  scenario,
  results,
  startedAt,
  reason,
  context,
}) {
  const durationMs = Date.now() - startedAt;
  const sentinelOnlyEvidence = scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY;

  if (cliOptions.failOnSkip) {
    const screenshotPath = sentinelOnlyEvidence
      ? null
      : context.captureScreenshot(`${scenario.id}-skipped.png`);
    const message = sentinelOnlyEvidence
      ? "document_skip_forbidden"
      : `Scenario ${scenario.id} skipped while --fail-on-skip is enabled: ${reason}`;
    results.push({
      id: scenario.id,
      tier: scenario.tier,
      status: "failed",
      durationMs,
      ...(screenshotPath ? { screenshotPath } : { evidencePolicy: DOCUMENT_EVIDENCE_POLICY }),
      ...(sentinelOnlyEvidence
        ? buildDocumentFailureFields(null, "skip")
        : { error: message, skipReason: reason }),
    });
    writeReport(results);
    log(`FAIL ${scenario.id}: ${message}`);
    throw new ScenarioSkipFailureError(message);
  }

  results.push({
    id: scenario.id,
    tier: scenario.tier,
    status: "skipped",
    durationMs,
    ...(sentinelOnlyEvidence
      ? {
          evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
          ...buildDocumentFailureFields(null, "skip"),
        }
      : { reason }),
  });
  log(sentinelOnlyEvidence
    ? `SKIP ${scenario.id}: document_scenario_skipped`
    : `SKIP ${scenario.id}: ${reason}`);
}

function assertAttachmentPreviewRemovePreconditions({
  fallbackNode = null,
  previewNode = null,
  removeNode = null,
} = {}) {
  if (fallbackNode) {
    throw new ScenarioSkipError(
      "Prepared image attachment preview/remove precondition failed: the composer is still showing text-only fallback copy. Open a running vision-ready chat composer, attach a gallery image, then rerun this scenario with --preserve-running-app."
    );
  }

  if (!previewNode || !removeNode) {
    const missingParts = [
      !previewNode ? "attached image preview" : null,
      !removeNode ? "remove attached image action" : null,
    ].filter(Boolean).join(" and ");

    throw new ScenarioSkipError(
      `Prepared image attachment preview/remove precondition failed: missing ${missingParts}. Open a running vision-ready chat composer, attach a gallery image, then rerun this scenario with --preserve-running-app.`
    );
  }

}

function assertAttachmentTextOnlyFallbackState({
  fallbackNode = null,
  attachNode = null,
} = {}) {
  if (!fallbackNode) {
    throw new ScenarioSkipError(
      "Loaded text-only attachment fallback was not visible; prepare a loaded text-only model or a loaded vision model with missing/failed/ambiguous projector state."
    );
  }

  assertAttachmentActionBlocked(attachNode);
}

function isResourceId(node, resourceId) {
  const candidateResourceId = node?.resourceId || "";
  return candidateResourceId === resourceId || candidateResourceId.endsWith(`:id/${resourceId}`);
}

function findResourceIdInSnapshot(snapshot, resourceId, options = {}) {
  const viewportBounds = options.visibleOnly ? snapshot.viewportBounds : null;
  const matches = snapshot.nodes.filter((node) => {
    if (!isResourceId(node, resourceId)) {
      return false;
    }

    if (!options.visibleOnly) {
      return true;
    }

    return Boolean(node.bounds)
      && (!viewportBounds || isBoundsInViewport(node.bounds, viewportBounds));
  });

  return pickBestNode(matches) || null;
}

function findAttachImageActionInSnapshot(snapshot, options = {}) {
  const node = findResourceIdInSnapshot(snapshot, ATTACH_IMAGE_BUTTON_RESOURCE_ID, options);
  if (!node) {
    return findAnyNodeInSnapshot(snapshot, ATTACH_IMAGE_LABELS, options);
  }

  return {
    label: ATTACH_IMAGE_LABELS[0],
    node,
  };
}

function findAttachMenuActionInSnapshot(snapshot, options = {}) {
  const node = findResourceIdInSnapshot(snapshot, ATTACH_MENU_BUTTON_RESOURCE_ID, options);
  if (!node) {
    return findAnyNodeInSnapshot(snapshot, ATTACH_MENU_LABELS, options);
  }

  return {
    label: ATTACH_MENU_LABELS[0],
    node,
  };
}

function isAttachmentActionBusy(attachNode) {
  const node = attachNode && attachNode.node ? attachNode.node : attachNode;
  if (!node) {
    return false;
  }

  const contentDesc = normalizeUiLabel(node.contentDesc);
  return ATTACHMENT_ACTION_BUSY_LABEL_FRAGMENTS.some((fragment) => (
    contentDesc.includes(normalizeUiLabel(fragment))
  ));
}

function dismissAttachmentMenu(adbPath, serial) {
  runChecked(adbPath, [
    "-s",
    serial,
    "shell",
    "input",
    "keyevent",
    "KEYCODE_BACK",
  ]);
}

async function waitForSettledAttachImageAction(adbPath, serial, options = {}) {
  const timeoutMs = options.timeoutMs ?? ATTACH_IMAGE_ACTION_SETTLE_TIMEOUT_MS;
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const tap = options.tapBounds ?? tapBounds;
  const dismissMenu = options.dismissAttachmentMenu ?? dismissAttachmentMenu;
  const wait = options.delayFn ?? delay;
  const maxMenuTapAttempts = options.maxMenuTapAttempts ?? 3;
  const menuTapRetryIntervalMs = options.menuTapRetryIntervalMs ?? 1_200;
  const pollIntervalMs = options.pollIntervalMs ?? 600;
  const startedAt = Date.now();
  let lastMatch = null;
  let openedAttachmentMenu = false;
  let menuSurfaceObserved = false;
  let menuTapAttempts = 0;
  let lastMenuTapAt = 0;

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = createSnapshot(adbPath, serial);
    const match = findAttachImageActionInSnapshot(snapshot, { visibleOnly: true });
    menuSurfaceObserved = menuSurfaceObserved || Boolean(match);
    if (match && !isAttachmentActionBusy(match.node)) {
      // Read related menu evidence from this same settled snapshot before closing it.
      options.onSettledSnapshot?.(snapshot);
      if (openedAttachmentMenu) {
        dismissMenu(adbPath, serial);
        await wait(options.afterMenuDismissDelayMs ?? 300);
      }
      return match;
    }

    if (!match) {
      const menuMatch = findAttachMenuActionInSnapshot(snapshot, { visibleOnly: true });
      const shouldTapMenu = menuMatch?.node?.bounds
        && menuTapAttempts < maxMenuTapAttempts
        && (!openedAttachmentMenu || Date.now() - lastMenuTapAt >= menuTapRetryIntervalMs);

      if (shouldTapMenu) {
        tap(adbPath, serial, menuMatch.node.bounds);
        openedAttachmentMenu = true;
        menuTapAttempts += 1;
        lastMenuTapAt = Date.now();
        await wait(options.afterMenuOpenDelayMs ?? 600);
        continue;
      }

      if (openedAttachmentMenu) {
        // The attachment sheet is rendered asynchronously. Keep polling after the menu tap
        // instead of treating the first stale hierarchy as authoritative.
        await wait(pollIntervalMs);
        continue;
      }

      return null;
    }

    lastMatch = match;
    await wait(pollIntervalMs);
  }

  if (openedAttachmentMenu && menuSurfaceObserved) {
    dismissMenu(adbPath, serial);
    await wait(options.afterMenuDismissDelayMs ?? 300);
  }

  return lastMatch;
}

function assertAttachmentActionBlocked(attachNode, options = {}) {
  const node = attachNode && attachNode.node ? attachNode.node : attachNode;
  const stateDescription = options.stateDescription || "text-only fallback state";

  if (!node) {
    throw new Error(`Image attachment action was not visible in the ${stateDescription}.`);
  }

  if (isAttachmentActionBusy(node)) {
    throw new Error(`Image attachment action is still busy in the ${stateDescription}.`);
  }

  if (node.clickable && node.enabled !== false) {
    throw new Error("Image attachment action is still enabled while the text-only fallback is visible.");
  }
}

function assertAttachmentActionAvailable(attachNode) {
  const node = attachNode && attachNode.node ? attachNode.node : attachNode;

  if (!node) {
    throw new Error("Image attachment action was not visible in the vision-ready composer state.");
  }

  if (isAttachmentActionBusy(node)) {
    throw new Error("Image attachment action is still busy in the vision-ready composer state.");
  }

  if (node.enabled === false) {
    throw new Error("Image attachment action is disabled while no text-only fallback is visible.");
  }

  if (!node.clickable) {
    throw new Error("Image attachment action is not actionable while no text-only fallback is visible.");
  }
}

function getScenarioOutcomeScreenshotPath(outcome) {
  if (!outcome || typeof outcome.screenshotPath !== "string") {
    return null;
  }

  const screenshotPath = outcome.screenshotPath.trim();
  return screenshotPath.length > 0 ? screenshotPath : null;
}

function readAndroidSdkLevel(adbPath, serial) {
  const raw = runCapture(adbPath, ["-s", serial, "shell", "getprop", "ro.build.version.sdk"]).trim();
  const sdkLevel = Number.parseInt(raw, 10);
  if (!Number.isInteger(sdkLevel) || sdkLevel <= 0) {
    throw new Error(`Could not resolve Android SDK level from "${raw}".`);
  }
  return sdkLevel;
}

function isBackgroundActionsServicePresent(dumpsysOutput) {
  return String(dumpsysOutput || "").includes(BACKGROUND_ACTIONS_SERVICE_CLASS);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseAndroidRuntimePermission(dumpsysOutput, userId, permission) {
  const output = String(dumpsysOutput || "");
  const userHeader = new RegExp(`^\\s*User ${escapeRegex(userId)}:\\s`, "mu");
  const userMatch = userHeader.exec(output);
  if (!userMatch) {
    throw new Error(`Android package state does not contain user ${userId}.`);
  }

  const userSectionStart = userMatch.index + userMatch[0].length;
  const remainingOutput = output.slice(userSectionStart);
  const nextUserMatch = /^\s*User \d+:\s/mu.exec(remainingOutput);
  const userSection = nextUserMatch
    ? remainingOutput.slice(0, nextUserMatch.index)
    : remainingOutput;
  const permissionLine = new RegExp(
    `^\\s*${escapeRegex(permission)}:\\s+granted=(true|false)(?:,|\\s*$)`,
    "mu"
  ).exec(userSection);
  if (!permissionLine) {
    throw new Error(`Android package state does not expose ${permission} for user ${userId}.`);
  }
  return permissionLine[1] === "true";
}

function readAndroidCurrentUserId(adbPath, serial, options = {}) {
  const capture = options.runCapture || runCapture;
  const raw = capture(adbPath, ["-s", serial, "shell", "am", "get-current-user"]).trim();
  if (!/^\d+$/u.test(raw)) {
    throw new Error(`Could not resolve the current Android user from "${raw}".`);
  }
  return raw;
}

function readPostNotificationsPermission(adbPath, serial, userId) {
  const output = runCapture(adbPath, [
    "-s",
    serial,
    "shell",
    "dumpsys",
    "package",
    appPackageName,
  ]);
  return parseAndroidRuntimePermission(output, userId, POST_NOTIFICATIONS_PERMISSION);
}

function parseAndroidNotificationChannelEnabled(
  dumpsysOutput,
  packageName,
  packageUid,
  channelId
) {
  return parseAndroidNotificationChannelState(
    dumpsysOutput,
    packageName,
    packageUid,
    channelId
  ).enabled;
}

function parseAndroidNotificationChannelState(
  dumpsysOutput,
  packageName,
  packageUid,
  channelId
) {
  const lines = String(dumpsysOutput).split(/\r?\n/u);
  const headerPattern = new RegExp(
    `^\\s*AppSettings: ${escapeRegex(packageName)} \\(${escapeRegex(packageUid)}\\)(?:\\s.*)?$`,
    "u"
  );
  const sectionStart = lines.findIndex((line) => headerPattern.test(line));
  if (sectionStart < 0) {
    throw new Error(`Android notification state has no AppSettings block for ${packageName} (${packageUid}).`);
  }
  const nextSectionOffset = lines
    .slice(sectionStart + 1)
    .findIndex((line) => /^\s*AppSettings: /u.test(line));
  const sectionEnd = nextSectionOffset < 0
    ? lines.length
    : sectionStart + 1 + nextSectionOffset;
  const section = lines.slice(sectionStart + 1, sectionEnd).join("\n");

  const channelLinePattern = new RegExp(
    `NotificationChannel\\{mId='${escapeRegex(channelId)}'[^\\r\\n]*`,
    "u"
  );
  const channelLine = section.match(channelLinePattern)?.[0];
  const importance = channelLine?.match(/\bmImportance=(\d+)/u)?.[1];
  const name = channelLine?.match(/\bmName=(.*?)(?=,\s+m(?:Description|Importance)=)/u)?.[1]?.trim();
  if (importance === undefined || !name) {
    throw new Error(`Android notification state has no ${channelId} channel for ${packageName}.`);
  }
  return {
    enabled: Number.parseInt(importance, 10) > 0,
    importance: Number.parseInt(importance, 10),
    name,
  };
}

function readBackgroundActionsChannelState(adbPath, serial, userId = null) {
  const currentUserId = userId ?? readAndroidCurrentUserId(adbPath, serial);
  const packageUid = resolveAndroidPackageUid(adbPath, serial, appPackageName, {
    userId: currentUserId,
  });
  const output = runCapture(adbPath, [
    "-s",
    serial,
    "shell",
    "dumpsys",
    "notification",
    "--noredact",
  ]);
  return parseAndroidNotificationChannelState(
    output,
    appPackageName,
    packageUid,
    BACKGROUND_ACTIONS_CHANNEL_ID
  );
}

function resolveNotificationChannelSettingsUi(snapshot, channelName) {
  const matches = findMatchingNodes(snapshot, channelName, { visibleOnly: true })
    .filter((node) => Boolean(node.bounds));
  const title = matches.find((node) => node.bounds.top < 320);
  if (title) {
    return { ready: true, target: null };
  }
  return { ready: false, target: pickBestNode(matches) };
}

function resolveNotificationChannelToggle(snapshot) {
  const matches = snapshot.nodes
    .filter((node) => (
      isResourceId(node, "switch_widget")
      && Boolean(node.bounds)
      && (!snapshot.viewportBounds || isBoundsInViewport(node.bounds, snapshot.viewportBounds))
    ))
    .sort((left, right) => {
      const verticalDelta = left.bounds.top - right.bounds.top;
      if (verticalDelta !== 0) {
        return verticalDelta;
      }

      const clickableDelta = Number(right.clickable) - Number(left.clickable);
      if (clickableDelta !== 0) {
        return clickableDelta;
      }

      return left.bounds.area - right.bounds.area;
    });

  // ChannelNotificationSettings uses a main switch above optional per-channel
  // preferences such as vibration. Choosing the smallest generic switch can
  // toggle one of those secondary preferences on Android 13.
  return matches[0] || null;
}

async function ensureNotificationChannelSettingsVisible(adbPath, serial, channelName) {
  const initialSnapshot = createUiSnapshot(adbPath, serial);
  const initialState = resolveNotificationChannelSettingsUi(initialSnapshot, channelName);
  if (initialState.ready) {
    return;
  }
  if (!initialState.target?.bounds) {
    throw new Error(withUiSnapshotSummary(
      initialSnapshot,
      `Android notification settings did not expose channel "${channelName}".`
    ));
  }

  tapBounds(adbPath, serial, initialState.target.bounds);
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    { timeoutMs: 10_000, pollIntervalMs: 250 },
    (candidateSnapshot) => (
      resolveNotificationChannelSettingsUi(candidateSnapshot, channelName).ready
        ? true
        : null
    )
  );
  if (!match) {
    throw new Error(withUiSnapshotSummary(
      snapshot,
      `Android notification settings did not open channel "${channelName}".`
    ));
  }
}

async function waitForBackgroundActionsService(adbPath, serial, shouldBeRunning, options = {}) {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const deadline = Date.now() + timeoutMs;
  let lastOutput = "";
  while (Date.now() < deadline) {
    lastOutput = runCapture(adbPath, [
      "-s",
      serial,
      "shell",
      "dumpsys",
      "activity",
      "services",
      appPackageName,
    ], { allowFailure: true });
    if (isBackgroundActionsServicePresent(lastOutput) === shouldBeRunning) {
      return;
    }
    await delay(250);
  }
  throw new Error(
    `Android background-actions service did not become ${shouldBeRunning ? "running" : "stopped"}. `
    + `Last dumpsys excerpt: ${lastOutput.slice(-1_000)}`
  );
}

async function setAppNotificationsEnabled(ctx, enabled, userId) {
  const adbPath = resolveAdbPath();
  runChecked(adbPath, [
    "-s",
    ctx.serial,
    "shell",
    "am",
    "start",
    "-a",
    "android.settings.APP_NOTIFICATION_SETTINGS",
    "--es",
    "android.provider.extra.APP_PACKAGE",
    appPackageName,
  ]);

  const notificationSwitch = await waitForResourceId(adbPath, ctx.serial, "switch_widget", {
    timeoutMs: 15_000,
    visibleOnly: true,
  });
  if (!notificationSwitch.bounds) {
    throw new Error("Android app-notification switch has no tap bounds.");
  }
  const previouslyEnabled = notificationSwitch.checked;
  if (notificationSwitch.checked !== enabled) {
    tapBounds(adbPath, ctx.serial, notificationSwitch.bounds);
    const { match } = await waitForSnapshotMatch(
      adbPath,
      ctx.serial,
      { timeoutMs: 10_000, pollIntervalMs: 250 },
      (snapshot) => {
        const candidate = findResourceIdInSnapshot(snapshot, "switch_widget", { visibleOnly: true });
        return candidate?.checked === enabled ? candidate : null;
      }
    );
    if (!match) {
      throw new Error(`Android app notifications did not become ${enabled ? "enabled" : "disabled"}.`);
    }
  }

  const permissionGranted = readPostNotificationsPermission(adbPath, ctx.serial, userId);
  if (permissionGranted !== enabled) {
    throw new Error(
      `Android app notification UI and ${POST_NOTIFICATIONS_PERMISSION} disagree after the toggle.`
    );
  }

  runChecked(adbPath, ["-s", ctx.serial, "shell", "input", "keyevent", "4"]);
  // Some OEM settings apps keep their notification screen resumed after Back.
  // Bring the tested package to the foreground explicitly before continuing.
  await relaunchScenarioApp(ctx);
  return previouslyEnabled;
}

async function setBackgroundActionsChannelEnabled(ctx, enabled, userId = null) {
  const adbPath = resolveAdbPath();
  const currentUserId = userId ?? readAndroidCurrentUserId(adbPath, ctx.serial);
  const originalState = readBackgroundActionsChannelState(adbPath, ctx.serial, currentUserId);
  if (originalState.enabled === enabled) {
    return originalState.enabled;
  }
  runChecked(adbPath, [
    "-s",
    ctx.serial,
    "shell",
    "am",
    "start",
    "-a",
    "android.settings.CHANNEL_NOTIFICATION_SETTINGS",
    "--es",
    "android.provider.extra.APP_PACKAGE",
    appPackageName,
    "--es",
    "android.provider.extra.CHANNEL_ID",
    BACKGROUND_ACTIONS_CHANNEL_ID,
  ]);

  await ensureNotificationChannelSettingsVisible(
    adbPath,
    ctx.serial,
    originalState.name
  );

  const { match: initialChannelSwitch, snapshot: initialChannelSnapshot } = await waitForSnapshotMatch(
    adbPath,
    ctx.serial,
    { timeoutMs: 15_000, pollIntervalMs: 250 },
    (snapshot) => resolveNotificationChannelToggle(snapshot)
  );
  const channelSwitch = initialChannelSwitch;
  if (!channelSwitch?.bounds) {
    throw new Error(withUiSnapshotSummary(
      initialChannelSnapshot,
      "Android notification-channel switch has no tap bounds."
    ));
  }
  if (channelSwitch.checked !== originalState.enabled) {
    throw new Error(withUiSnapshotSummary(
      initialChannelSnapshot,
      "Android notification-channel UI and dumpsys disagree before the toggle."
    ));
  }
  const previouslyEnabled = originalState.enabled;
  let currentChannelSwitch = channelSwitch;
  let lastChannelSnapshot = initialChannelSnapshot;
  for (let attempt = 1; attempt <= 3 && currentChannelSwitch.checked !== enabled; attempt += 1) {
    tapBounds(adbPath, ctx.serial, currentChannelSwitch.bounds);
    const { match, snapshot } = await waitForSnapshotMatch(
      adbPath,
      ctx.serial,
      { timeoutMs: 4_000, pollIntervalMs: 250 },
      (candidateSnapshot) => {
        const candidate = resolveNotificationChannelToggle(candidateSnapshot);
        return candidate?.checked === enabled ? candidate : null;
      }
    );
    lastChannelSnapshot = snapshot;
    if (match) {
      currentChannelSwitch = match;
      break;
    }

    const retrySwitch = resolveNotificationChannelToggle(snapshot);
    if (!retrySwitch?.bounds) {
      throw new Error(withUiSnapshotSummary(
        snapshot,
        "Android notification-channel switch disappeared after the toggle."
      ));
    }
    currentChannelSwitch = retrySwitch;
  }
  if (currentChannelSwitch.checked !== enabled) {
    throw new Error(withUiSnapshotSummary(
      lastChannelSnapshot,
      `Android notification-channel switch did not become ${enabled ? "enabled" : "blocked"}.`
    ));
  }

  const deadline = Date.now() + 10_000;
  let confirmed = false;
  let lastState = originalState;
  while (Date.now() < deadline) {
    lastState = readBackgroundActionsChannelState(adbPath, ctx.serial, currentUserId);
    if (lastState.enabled === enabled) {
      confirmed = true;
      break;
    }
    await delay(250);
  }
  if (!confirmed) {
    throw new Error(
      `Android notification channel did not become ${enabled ? "enabled" : "blocked"}; `
      + `the system UI changed, but dumpsys still reports importance ${lastState.importance}.`
    );
  }

  runChecked(adbPath, ["-s", ctx.serial, "shell", "input", "keyevent", "4"]);
  // OxygenOS can keep channel settings resumed after Back while UIAutomator
  // returns a stale app hierarchy, so explicitly foreground the QA package.
  await relaunchScenarioApp(ctx);
  return previouslyEnabled;
}

function assertForegroundServiceNotificationState(
  adbPath,
  serial,
  userId,
  { permissionGranted, channelEnabled }
) {
  const actualPermissionGranted = readPostNotificationsPermission(adbPath, serial, userId);
  if (actualPermissionGranted !== permissionGranted) {
    throw new Error(
      `Expected ${POST_NOTIFICATIONS_PERMISSION} granted=${permissionGranted}, `
      + `observed granted=${actualPermissionGranted}.`
    );
  }

  const channelState = readBackgroundActionsChannelState(adbPath, serial, userId);
  if (channelState.enabled !== channelEnabled) {
    throw new Error(
      `Expected ${BACKGROUND_ACTIONS_CHANNEL_ID} enabled=${channelEnabled}, `
      + `observed enabled=${channelState.enabled}.`
    );
  }
}

async function runWithBestEffortCleanup(run, cleanupSteps) {
  let result;
  let primaryError = null;
  try {
    result = await run();
  } catch (error) {
    primaryError = error;
  }

  const cleanupErrors = [];
  for (const { label, run: cleanup } of cleanupSteps) {
    try {
      await cleanup();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      cleanupErrors.push(new Error(`${label}: ${message}`, { cause: error }));
    }
  }

  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      primaryError ? [primaryError, ...cleanupErrors] : cleanupErrors,
      primaryError
        ? "Android scenario and one or more cleanup steps failed."
        : "One or more Android scenario cleanup steps failed."
    );
  }
  if (primaryError) {
    throw primaryError;
  }
  return result;
}

async function ensureBackgroundActionsChannelCreated(ctx) {
  const adbPath = resolveAdbPath();
  await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, {
    timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
  });
  await tapVisibleResource(ctx, QA_BACKGROUND_TASK_START_RESOURCE_ID, { timeoutMs: 15_000 });
  await waitForQaForegroundServiceStartOutcome(adbPath, ctx.serial);
  await waitForBackgroundActionsService(adbPath, ctx.serial, true);
  await tapVisibleResource(ctx, QA_BACKGROUND_TASK_STOP_RESOURCE_ID, { timeoutMs: 15_000 });
  await waitForResourceId(adbPath, ctx.serial, "chat-qa-background-task-state-idle", {
    timeoutMs: 15_000,
    visibleOnly: true,
  });
  await waitForBackgroundActionsService(adbPath, ctx.serial, false);
}

async function exerciseQaForegroundService(ctx, evidenceLabel) {
  const adbPath = resolveAdbPath();
  await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, {
    timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
  });
  await tapVisibleResource(ctx, QA_BACKGROUND_TASK_START_RESOURCE_ID, { timeoutMs: 15_000 });
  await waitForQaForegroundServiceStartOutcome(adbPath, ctx.serial);
  await waitForBackgroundActionsService(adbPath, ctx.serial, true);
  ctx.captureScreenshot(`foreground-service-${evidenceLabel}.png`);
  await tapVisibleResource(ctx, QA_BACKGROUND_TASK_STOP_RESOURCE_ID, { timeoutMs: 15_000 });
  await waitForResourceId(adbPath, ctx.serial, "chat-qa-background-task-state-idle", {
    timeoutMs: 15_000,
    visibleOnly: true,
  });
  await waitForBackgroundActionsService(adbPath, ctx.serial, false);
}

function resolveQaForegroundServiceStartOutcome(snapshot) {
  for (const status of QA_BACKGROUND_TASK_OUTCOME_STATUSES) {
    const marker = findResourceIdInSnapshot(
      snapshot,
      `chat-qa-background-task-state-${status}`,
      { visibleOnly: true }
    );
    if (!marker) {
      continue;
    }

    const failureCategory = QA_BACKGROUND_TASK_FAILURE_CATEGORIES.find((category) => (
      Boolean(findResourceIdInSnapshot(
        snapshot,
        `chat-qa-background-task-failure-${category}`,
        { visibleOnly: true }
      ))
    ));
    return { status, failureCategory: failureCategory ?? null };
  }

  return null;
}

async function waitForQaForegroundServiceStartOutcome(adbPath, serial) {
  const { match: outcome, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    { timeoutMs: 15_000, pollIntervalMs: 100 },
    resolveQaForegroundServiceStartOutcome
  );
  if (!outcome) {
    throw new Error(withUiSnapshotSummary(
      snapshot,
      "Timed out waiting for the QA foreground-service start outcome."
    ));
  }
  if (outcome.status === "start_failed") {
    throw new Error(
      `QA foreground-service start failed (${outcome.failureCategory ?? "unknown"}).`
    );
  }
  if (outcome.status.startsWith("skipped_")) {
    throw new Error(`QA foreground-service start was ${outcome.status}.`);
  }
  return outcome;
}

function findThemeAction(snapshot, resourceId, parentId, area) {
  if (!area) return null;
  const parent = findResourceIdInSnapshot(snapshot, parentId, { visibleOnly: true });
  const node = findResourceIdInSnapshot(snapshot, resourceId, { visibleOnly: true });
  if (!parent || !node?.enabled || !node.clickable) return null;
  // UIAutomator clips the reported bounds. A sliver can have a center outside
  // the actual button even though the parent is visible.
  const b = node.bounds;
  const minSize = Math.ceil(Math.min(snapshot.viewportBounds.width, snapshot.viewportBounds.height) / 24);
  return b.width >= minSize && b.height >= minSize && containsBounds(parent.bounds, b)
    && b.top >= area.top && b.bottom <= area.bottom && b.left >= area.left && b.right <= area.right
    ? node : null;
}

function findThemeOption(snapshot, ids, parentId, area, requested) {
  for (const [key, id] of Object.entries(ids)) {
    if (requested && requested !== key) continue;
    const node = findThemeAction(snapshot, id, parentId, area);
    if (node && (requested || node.selected)) return { key, node };
  }
  return null;
}

function findReadyThemeModeOption(snapshot, mode) {
  return findThemeOption(snapshot, THEME_MODE_RESOURCE_IDS, THEME_MODE_CONTROL_RESOURCE_ID,
    settingsViewport(snapshot), mode);
}

function findThemeStyleControl(snapshot) {
  return findThemeAction(snapshot, THEME_STYLE_CONTROL_RESOURCE_ID, THEME_STYLE_CONTAINER_RESOURCE_ID,
    settingsViewport(snapshot));
}

async function revealThemeControl(ctx, parentId, findControl, options) {
  const adbPath = options.adbPath ?? resolveAdbPath();
  // Reopening the Settings tab scrolls to the top. Keep the current position
  // when the previous theme step already left this screen visible.
  const snapshot = (options.createSnapshot ?? createUiSnapshot)(adbPath, ctx.serial);
  const onSettings = Boolean(settingsViewport(snapshot));
  if (!onSettings) await (options.goToSettings ?? goToSettings)(ctx);
  // At a retained position the mode can be just above the style picker.
  const belowTarget = onSettings && (
    (parentId === THEME_MODE_CONTROL_RESOURCE_ID
      && findResourceIdInSnapshot(snapshot, THEME_STYLE_CONTAINER_RESOURCE_ID, { visibleOnly: true }))
    || findAnyNodeInSnapshot(snapshot, LANGUAGE_ROW_LABELS, { visibleOnly: true })
  );
  let control;
  await scrollToResourceId(ctx, parentId, {
    adbPath,
    createSnapshot: options.createSnapshot,
    initialSnapshot: onSettings ? snapshot : null,
    initialDirection: belowTarget ? "down" : "up",
    timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS,
    isReady: (current) => {
      control = findControl(current);
      return Boolean(control);
    },
  });
  return control;
}

async function readSelectedThemeMode(ctx, options = {}) {
  const selected = await revealThemeControl(ctx, THEME_MODE_CONTROL_RESOURCE_ID, findReadyThemeModeOption, options);
  return selected.key;
}

async function waitForThemeTarget(ctx, findTarget, message, options) {
  const { match, snapshot } = await waitForSnapshotMatch(
    options.adbPath ?? resolveAdbPath(), ctx.serial,
    { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS, pollIntervalMs: 250, createSnapshot: options.createSnapshot },
    findTarget
  );
  if (!match) {
    const error = new Error(withUiSnapshotSummary(snapshot, message));
    error.uiSnapshot = snapshot;
    throw error;
  }
  return match;
}

async function selectThemeMode(ctx, mode, options = {}) {
  if (!THEME_MODE_RESOURCE_IDS[mode]) throw new Error(`Unsupported theme mode ${mode}.`);
  const option = await revealThemeControl(ctx, THEME_MODE_CONTROL_RESOURCE_ID,
    (snapshot) => findReadyThemeModeOption(snapshot, mode), options);
  (options.tapBounds ?? tapBounds)(options.adbPath ?? resolveAdbPath(), ctx.serial, option.node.bounds);
  await waitForThemeTarget(ctx, (snapshot) => findReadyThemeModeOption(snapshot, mode)?.node.selected,
    `Theme mode ${mode} did not become selected.`, options);
}

async function openThemeStyleSheet(ctx, options = {}) {
  const control = await revealThemeControl(ctx, THEME_STYLE_CONTAINER_RESOURCE_ID, findThemeStyleControl, options);
  (options.tapBounds ?? tapBounds)(options.adbPath ?? resolveAdbPath(), ctx.serial, control.bounds);
  return waitForThemeTarget(ctx,
    (snapshot) => findThemeOption(snapshot, THEME_STYLE_RESOURCE_IDS, THEME_STYLE_SHEET_RESOURCE_ID,
      snapshot.viewportBounds, options.themeStyle),
    `Could not resolve the ${options.themeStyle ?? "selected"} theme style in the picker.`, options);
}

function findResourceIdClearOfOverlays(snapshot, resourceId) {
  const node = findResourceIdInSnapshot(snapshot, resourceId, { visibleOnly: true });
  return settingsNodeClearOfOverlays(snapshot, node);
}

function settingsNodeClearOfOverlays(snapshot, node) {
  if (!node || !isBoundsClearOfBottomOverlay(node.bounds, snapshot.viewportBounds)) {
    return null;
  }

  // Settings retains its scroll position when switching to Glass. Accessibility can
  // still expose the mode control beneath the floating header (or status bar).
  const header = findResourceIdInSnapshot(snapshot, "settings-header", { visibleOnly: true });
  if (header?.bounds && node.bounds.centerY <= header.bounds.bottom) {
    return null;
  }
  return node;
}

async function scrollToResourceId(ctx, resourceId, options = {}) {
  return scrollToSettingsItem(ctx, `resource id "${resourceId}"`,
    (snapshot, visibleOnly) => findResourceIdInSnapshot(snapshot, resourceId, { visibleOnly }), options);
}

async function scrollToSettingsLabel(ctx, labels, options = {}) {
  const node = await scrollToSettingsItem(ctx, `settings row "${labels.join(' / ')}"`,
    (snapshot, visibleOnly) => findAnyNodeInSnapshot(snapshot, labels, { visibleOnly })?.node, options);
  return { node, label: labels.find((label) => matchesLabel(node, label)) };
}

async function scrollToSettingsItem(ctx, description, findTarget, options) {
  const timeoutMs = options.timeoutMs ?? 20_000;
  // Retain the thirteen-gesture total budget, but do not reverse after only three
  // progressing gestures when Settings restored a scroll position below the target.
  const limits = { down: options.maxSwipesDown ?? 10, up: options.maxSwipesUp ?? 10 };
  const maxSwipes = options.maxSwipes ?? 13;
  const adbPath = options.adbPath ?? resolveAdbPath();
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const startedAt = Date.now();
  const counts = { down: 0, up: 0 };
  const exhausted = new Set();
  let direction = options.initialDirection === "up" ? "up" : "down";
  let unchanged = 0;
  let snapshot = options.initialSnapshot ?? createSnapshot(adbPath, ctx.serial);
  // Live memory and disk meters change width even at the top of the list.
  // Only movement along the scroll axis is evidence of vertical progress.
  const fingerprint = (value) => JSON.stringify(value.nodes
    .filter((node) => !/^settings-(memory|storage)-.*-fill$/.test(node.resourceId))
    .map((node) => [node.resourceId, node.className, node.bounds?.top, node.bounds?.bottom]));

  for (let attempt = 0; attempt <= maxSwipes; attempt += 1) {
    const area = settingsViewport(snapshot);
    if (!area) {
      const error = new Error(withUiSnapshotSummary(snapshot, "Settings navigation was lost before scrolling."));
      error.uiSnapshot = snapshot;
      throw error;
    }
    const node = settingsNodeClearOfOverlays(snapshot, findTarget(snapshot, true));
    const ready = node && (!options.isReady || options.isReady(snapshot));
    if (ready) return node;
    if (attempt === maxSwipes || Date.now() - startedAt >= timeoutMs) break;
    const target = findTarget(snapshot, false);
    if (hasPositiveBounds(target?.bounds)) {
      // A clipped parent may be exposed without its selectable children. Reveal
      // it from the nearest edge instead of accepting the parent's tiny sliver.
      const boundary = node && options.isReady ? (area.top + area.bottom) / 2 : area.top;
      direction = target.bounds.centerY <= boundary ? "down" : "up";
    }
    if (counts[direction] >= limits[direction]) exhausted.add(direction);
    if (exhausted.has(direction)) direction = direction === "down" ? "up" : "down";
    if (counts[direction] >= limits[direction] || exhausted.has(direction)) break;
    const before = fingerprint(snapshot);
    await ctx[direction === "down" ? "swipeDown" : "swipeUp"]({ snapshot, maxDistancePx: 480 });
    counts[direction] += 1;
    snapshot = createSnapshot(adbPath, ctx.serial);
    unchanged = fingerprint(snapshot) === before ? unchanged + 1 : 0;
    if (unchanged >= 2) {
      exhausted.add(direction);
      direction = direction === "down" ? "up" : "down";
      unchanged = 0;
    }
  }
  const error = new Error(withUiSnapshotSummary(snapshot,
    `Timed out waiting for ${description} outside the header and bottom overlays. `
      + `Bounded swipes: down=${counts.down}, up=${counts.up}.`));
  error.uiSnapshot = snapshot;
  throw error;
}

async function readSelectedThemeStyle(ctx) {
  const { key: selected } = await openThemeStyleSheet(ctx);
  await ctx.pressBack();
  await waitForNoResourceId(resolveAdbPath(), ctx.serial, THEME_STYLE_SHEET_RESOURCE_ID, {
    timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS,
  });
  return selected;
}

async function selectThemeStyle(ctx, themeStyle) {
  const resourceId = THEME_STYLE_RESOURCE_IDS[themeStyle];
  if (!resourceId) {
    throw new Error(`Unsupported theme style ${themeStyle}.`);
  }
  const option = await openThemeStyleSheet(ctx, { themeStyle });
  tapBounds(resolveAdbPath(), ctx.serial, option.node.bounds);
  await waitForNoResourceId(resolveAdbPath(), ctx.serial, THEME_STYLE_SHEET_RESOURCE_ID, {
    timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS,
  });
  const selected = await readSelectedThemeStyle(ctx);
  if (selected !== themeStyle) {
    throw new Error(`Theme style ${themeStyle} did not become selected.`);
  }
}

function resolveSelectedBottomTabDestination(snapshot, tabResourceId, destinationResourceId) {
  const tab = findResourceIdInSnapshot(snapshot, tabResourceId, { visibleOnly: true });
  if (!tab?.selected) {
    return null;
  }

  const destination = findResourceIdInSnapshot(snapshot, destinationResourceId, {
    visibleOnly: true,
  });
  return destination ? { tab, destination } : null;
}

async function waitForSelectedBottomTabDestination(
  ctx,
  tabResourceId,
  destinationResourceId,
  options = {}
) {
  const adbPath = options.adbPath ?? resolveAdbPath();
  const waitForSnapshot = options.waitForSnapshotMatch ?? waitForSnapshotMatch;
  const { match, snapshot } = await waitForSnapshot(
    adbPath,
    ctx.serial,
    {
      timeoutMs: options.timeoutMs ?? CHAT_ROUTE_TIMEOUT_MS,
      pollIntervalMs: options.pollIntervalMs ?? 250,
    },
    (candidateSnapshot) => resolveSelectedBottomTabDestination(
      candidateSnapshot,
      tabResourceId,
      destinationResourceId
    )
  );
  if (!match) {
    throw new Error(withUiSnapshotSummary(
      snapshot,
      `Timed out waiting for selected bottom tab "${tabResourceId}" and destination "${destinationResourceId}".`
    ));
  }
  return match;
}

async function tapBottomTabResourceUntilSelected(
  ctx,
  tabResourceId,
  destinationResourceId,
  options = {}
) {
  const tapResource = options.tapVisibleResource ?? tapVisibleResource;
  await tapResource(ctx, tabResourceId, {
    timeoutMs: options.timeoutMs ?? CHAT_ROUTE_TIMEOUT_MS,
  });
  return waitForSelectedBottomTabDestination(
    ctx,
    tabResourceId,
    destinationResourceId,
    options
  );
}

async function hideChatQaEvidenceForVisualCapture(ctx, options = {}) {
  const adbPath = options.adbPath ?? resolveAdbPath();
  const waitForResource = options.waitForResourceId ?? waitForResourceId;
  const tapAccessibilityAction = options.tapAnyText ?? ctx.tapAnyText;
  const waitForNoResource = options.waitForNoResourceId ?? waitForNoResourceId;

  await waitForResource(adbPath, ctx.serial, CHAT_QA_EVIDENCE_RESOURCE_ID, {
    timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
    visibleOnly: true,
  });
  await tapAccessibilityAction([CHAT_QA_HIDE_EVIDENCE_ACCESSIBILITY_LABEL], {
    timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
  });
  await waitForNoResource(adbPath, ctx.serial, CHAT_QA_EVIDENCE_RESOURCE_ID, {
    timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
  });
  await waitForSelectedBottomTabDestination(
    ctx,
    BOTTOM_TAB_RESOURCE_IDS.chat,
    TAB_DESTINATION_RESOURCE_IDS.chat,
    options
  );
}

async function captureCoreSurfaceScreenshots(
  ctx,
  prefix,
  settingsFocusLabels = LANGUAGE_ROW_LABELS,
  options = {}
) {
  const navigateBottomTab = options.tapBottomTabResourceUntilSelected
    ?? tapBottomTabResourceUntilSelected;
  const scrollToText = options.scrollToAnyText ?? scrollToAnyText;
  const scrollToResource = options.scrollToResourceId ?? scrollToResourceId;
  const hideQaEvidence = options.hideChatQaEvidenceForVisualCapture
    ?? hideChatQaEvidenceForVisualCapture;

  await navigateBottomTab(
    ctx,
    BOTTOM_TAB_RESOURCE_IDS.home,
    TAB_DESTINATION_RESOURCE_IDS.home,
    { timeoutMs: HOME_ROUTE_TIMEOUT_MS }
  );
  ctx.captureScreenshot(`${prefix}-home.png`);

  await navigateBottomTab(
    ctx,
    BOTTOM_TAB_RESOURCE_IDS.chat,
    TAB_DESTINATION_RESOURCE_IDS.chat,
    { timeoutMs: CHAT_ROUTE_TIMEOUT_MS }
  );
  if (options.hideChatQaEvidence) {
    await hideQaEvidence(ctx);
  }
  ctx.captureScreenshot(`${prefix}-chat.png`);

  await navigateBottomTab(
    ctx,
    BOTTOM_TAB_RESOURCE_IDS.settings,
    TAB_DESTINATION_RESOURCE_IDS.settings,
    { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS }
  );
  if (options.settingsFocusResourceId) {
    await scrollToResource(ctx, options.settingsFocusResourceId, {
      initialDirection: "up",
      isReady: options.settingsFocusResourceId === THEME_STYLE_CONTAINER_RESOURCE_ID ? findThemeStyleControl : undefined,
      timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS,
    });
  } else {
    await scrollToText(ctx, settingsFocusLabels, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });
  }
  ctx.captureScreenshot(`${prefix}-settings.png`);

  await navigateBottomTab(
    ctx,
    BOTTOM_TAB_RESOURCE_IDS.models,
    TAB_DESTINATION_RESOURCE_IDS.models
  );
  const screenshotPath = ctx.captureScreenshot(`${prefix}-models.png`);
  await navigateBottomTab(
    ctx,
    BOTTOM_TAB_RESOURCE_IDS.home,
    TAB_DESTINATION_RESOURCE_IDS.home,
    { timeoutMs: HOME_ROUTE_TIMEOUT_MS }
  );
  return { screenshotPath };
}

function recordThemeFailure(ctx, capture, phase, error) {
  try {
    return capture(ctx, phase, error?.uiSnapshot);
  } catch (captureError) {
    return { failurePhase: phase, evidenceCaptureError: String(captureError) };
  }
}

async function restoreThemePreferences(ctx, { mode, themeStyle }, options = {}) {
  const failures = [];
  const messages = [];
  let evidence;
  const steps = [
    ["restore-style", () => (options.selectThemeStyle ?? selectThemeStyle)(ctx, themeStyle)],
    ["restore-mode", () => (options.selectThemeMode ?? selectThemeMode)(ctx, mode)],
    ["restore-home", () => (options.goToHome ?? goToHome)(ctx)],
  ];
  for (const [phase, restore] of steps) {
    try {
      await restore();
    } catch (error) {
      if (failures.length === 0) {
        evidence = recordThemeFailure(ctx, options.captureThemeFailureEvidence ?? captureThemeFailureEvidence,
          phase, error);
      }
      failures.push(error);
      messages.push(`${phase}: ${error?.message ?? String(error)}`);
    }
  }
  if (failures.length) {
    const error = new AggregateError(failures,
      `Failed to restore Android theme preferences after native QA. ${messages.join("; ")}`,
      { cause: failures[0] });
    error.themeFailureEvidence = evidence;
    throw error;
  }
}

function captureThemeFailureEvidence(ctx, phase, failureSnapshot = null, options = {}) {
  const evidence = { failurePhase: phase };
  const suffix = phase.startsWith("restore-") ? "during-restore" : "before-restore";
  const failures = [];
  const root = options.outputRoot ?? artifactsRoot;
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  try {
    const snapshot = failureSnapshot ?? createSnapshot(resolveAdbPath(), ctx.serial);
    const uiDumpPath = path.join(root, `native-glass-theme-matrix-${suffix}.xml`);
    (options.mkdirSync ?? fs.mkdirSync)(root, { recursive: true });
    (options.writeFileSync ?? fs.writeFileSync)(uiDumpPath, snapshot.xml);
    evidence.uiDumpPath = uiDumpPath;
    evidence.failureBounds = {
      viewport: snapshot.viewportBounds,
      header: findResourceIdInSnapshot(snapshot, "settings-header")?.bounds ?? null,
      target: findResourceIdInSnapshot(snapshot, THEME_STYLE_CONTAINER_RESOURCE_ID)?.bounds ?? null,
      selectedSettings: Boolean(resolveSelectedBottomTabDestination(snapshot,
        "bottom-tab-settings", "settings-screen-content")),
    };
  } catch (error) { failures.push(error instanceof Error ? error.message : String(error)); }
  try {
    evidence.screenshotPath = ctx.captureScreenshot(`native-glass-theme-matrix-${suffix}.png`);
  } catch (error) { failures.push(error instanceof Error ? error.message : String(error)); }
  if (failures.length) evidence.evidenceCaptureError = failures.join("; ");
  return evidence;
}

async function runNativeGlassThemeMatrix(ctx, options = {}) {
  const readMode = options.readSelectedThemeMode ?? readSelectedThemeMode;
  const readStyle = options.readSelectedThemeStyle ?? readSelectedThemeStyle;
  const selectStyle = options.selectThemeStyle ?? selectThemeStyle;
  const selectMode = options.selectThemeMode ?? selectThemeMode;
  const capture = options.captureCoreSurfaceScreenshots ?? captureCoreSurfaceScreenshots;
  const captureFailure = options.captureThemeFailureEvidence ?? captureThemeFailureEvidence;
  const restore = options.restoreThemePreferences ?? restoreThemePreferences;
  let originalPreferences = null;
  let result;
  let primaryError = null;
  let evidence;
  let phase = "read-theme-mode";
  try {
    const mode = await readMode(ctx);
    phase = "read-theme-style";
    originalPreferences = { mode, themeStyle: await readStyle(ctx) };
    phase = "select-glass";
    await selectStyle(ctx, "glass");
    for (const mode of ["light", "dark"]) {
      phase = `select-${mode}`;
      await selectMode(ctx, mode);
      phase = `capture-${mode}`;
      result = await capture(ctx, `native-glass-${mode}`, THEME_STYLE_LABELS, {
        hideChatQaEvidence: true,
        settingsFocusResourceId: THEME_STYLE_CONTAINER_RESOURCE_ID,
      });
    }
  } catch (error) {
    primaryError = error instanceof Error ? error : new Error(String(error));
    evidence = recordThemeFailure(ctx, captureFailure, phase, primaryError);
  }
  let restoreError = null;
  if (originalPreferences) {
    try { await restore(ctx, originalPreferences, options); } catch (error) { restoreError = error; }
  }
  if (primaryError) {
    const error = restoreError
      ? new AggregateError([primaryError, restoreError],
          `${primaryError.message} Theme restoration also failed: ${restoreError.message ?? String(restoreError)}`,
          { cause: primaryError })
      : primaryError;
    error.themeFailureEvidence = restoreError?.themeFailureEvidence
      ? { ...evidence, restoreEvidence: restoreError.themeFailureEvidence }
      : evidence;
    throw error;
  }
  if (restoreError) throw restoreError;
  return result;
}

function readKeyboardFrame(displayDump, densityOutput, packageName) {
  // A dialog and its activity can have different root sizes. Read the real
  // display edge, independently of the app's own inset bookkeeping.
  const primary = displayDump.split(/^\s*Display: mDisplayId=[1-9]\d*\b/mu, 1)[0];
  const focus = primary.match(/mCurrentFocus=Window\{[^\r\n]*?\bu\d+\s+([\w.]+)\//u);
  if (!packageName || focus?.[1] !== packageName) {
    throw new Error("The isolated app must own the focused window for the keyboard check.");
  }
  const screenDensity = [...densityOutput.matchAll(/(?:Physical|Override) density:\s*(\d+)/gu)];
  const density = Number(screenDensity.at(-1)?.[1]) / 160;
  const source = primary.match(/\bm?type=(?:itype_)?ime\b[^\r\n]*?\bm?frame=\[\s*(-?\d+),\s*(-?\d+)\]\[\s*(\d+),\s*(\d+)\][^\r\n]*?\bm?visible=(true|false)\b/iu);
  if (!source || !(density > 0)) {
    throw new ScenarioPreconditionFailureError("Android did not report the IME frame and display density.");
  }
  const [, left, top, right, bottom, visible] = source;
  const screen = primary.match(/\bcur=(\d+)x(\d+)\b/u)
    ?? primary.match(/mDisplayFrame=Rect\(0,\s*0\s*-\s*(\d+),\s*(\d+)\)/u)
    ?? primary.match(/DisplayFrames[^\r\n]*?\bw=(\d+)\s+h=(\d+)/u);
  const docked = Boolean(screen) && Number(left) === 0 && Number(top) > 0
    && Number(right) === Number(screen?.[1]) && Number(bottom) === Number(screen?.[2])
    && Number(bottom) > Number(top);
  return { density, top: Number(top), visible: visible.toLowerCase() === "true", docked };
}

function measureKeyboardGap(snapshot, frame, kind) {
  if (!frame.visible || !frame.docked) {
    throw new ScenarioPreconditionFailureError("Enable a docked software keyboard on the primary display.");
  }
  const bounds = id => findResourceIdInSnapshot(snapshot, id, { visibleOnly: true })?.bounds;
  const chat = kind === "chat";
  const input = bounds(chat ? CHAT_MESSAGE_INPUT_RESOURCE_ID : "tts-text-input");
  const action = chat ? bounds("chat-input-bar-row")
    : bounds("tts-synthesize") ?? bounds("tts-finish-editing") ?? bounds("tts-use-recommended-voice") ?? bounds("tts-choose-model");
  if (!input || !action || input.bottom - input.top < 24 * frame.density
    || action.bottom - action.top < 32 * frame.density
    || Math.max(input.bottom, action.bottom) > frame.top) {
    throw new Error(kind + " input or action is missing, clipped or covered by the keyboard.");
  }
  const gapPx = frame.top - action.bottom;
  const maxGapDp = chat ? 14 : 18;
  if (gapPx > maxGapDp * frame.density) {
    throw new Error(kind + " keyboard gap exceeds " + maxGapDp + " dp (" + gapPx + " px).");
  }
  // A docked action alone can conceal a far-away text field. Allow room
  // for the primary action and larger text in the speech editor.
  const inputGapPx = frame.top - input.bottom;
  const maxInputGapDp = chat ? 24 : 144;
  if (inputGapPx > maxInputGapDp * frame.density) {
    throw new Error(kind + " text field gap exceeds " + maxInputGapDp + " dp (" + inputGapPx + " px).");
  }
  return { topPx: frame.top, gapPx, gapDp: Number((gapPx / frame.density).toFixed(2)),
    inputGapPx, inputGapDp: Number((inputGapPx / frame.density).toFixed(2)) };
}

// The scenario runner saves the final state after Back under the scenario ID.
// Keep a separate image of the keyboard that was actually measured.
function captureOpenKeyboard(ctx, surface, geometry) {
  const screenshot = `${surface}-keyboard-open.png`;
  ctx.captureScreenshot(screenshot);
  return { ...geometry, screenshot };
}

async function runKeyboardCheck(ctx) {
  const adbPath = resolveAdbPath();
  const capture = () => createUiSnapshot(adbPath, ctx.serial);
  const display = () => runCapture(adbPath, ["-s", ctx.serial, "shell", "dumpsys", "window", "displays"]);
  const density = runCapture(adbPath, ["-s", ctx.serial, "shell", "wm", "density"]);
  const frame = () => readKeyboardFrame(display(), density, appPackageName);

  await goToHome(ctx);
  await waitForModelWarmupToSettleIfPresent(adbPath, ctx.serial);
  await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
  await hideOptionalChatQaControls(ctx, adbPath);
  const composer = await waitForResourceId(adbPath, ctx.serial, CHAT_MESSAGE_INPUT_RESOURCE_ID, { visibleOnly: true });
  if (!composer.enabled || !composer.bounds || frame().visible) {
    throw new ScenarioPreconditionFailureError("Start with a loaded chat model and a closed keyboard.");
  }
  const check = async (kind, inputId) => {
    await tapVisibleResource(ctx, inputId, { afterTapDelayMs: 750 });
    const snapshot = capture();
    const geometry = captureOpenKeyboard(ctx, kind, measureKeyboardGap(snapshot, frame(), kind));
    await ctx.pressBack();
    const restored = await waitForResourceId(adbPath, ctx.serial, inputId, { visibleOnly: true, timeoutMs: 5_000 });
    const after = frame();
    if (after.visible) throw new Error("Back did not dismiss the " + kind + " keyboard.");
    if (kind === "chat" && Math.abs(restored.bounds.bottom - composer.bounds.bottom) > 4 * after.density) {
      throw new Error("The composer did not return to its resting position.");
    }
    return geometry;
  };

  const chat = await check("chat", CHAT_MESSAGE_INPUT_RESOURCE_ID);
  await tapVisibleResource(ctx, "chat-header-actions");
  await tapVisibleResource(ctx, "chat-speech-preview");
  const speech = await check("speech", "tts-text-input");
  await ctx.pressBack();
  await waitForNoResourceId(adbPath, ctx.serial, "tts-preview-sheet");
  await waitForResourceId(adbPath, ctx.serial, CHAT_MESSAGE_INPUT_RESOURCE_ID, { visibleOnly: true });
  return { details: { chat, speech } };
}

const MODEL_CHECKSUM_INPUT = "model-files-checksum-input";
const MODEL_FILE_MIN_HEIGHT_DP = 44;
const MODEL_FILE_KEYBOARD_GAP_DP = 8;

function measureModelFileOutline(snapshot, field) {
  const outline = findResourceIdInSnapshot(snapshot, MODEL_CHECKSUM_INPUT + "-frame", { visibleOnly: true })?.bounds;
  // The focused input must include both edges of the visible frame. Allow one
  // physical pixel for rounding when Android maps layouts to screen coordinates.
  if (!outline || Math.abs(outline.top - field.top) > 1 || Math.abs(outline.bottom - field.bottom) > 1) {
    throw new Error("The model file outline is missing, clipped or outside the focused field.");
  }
  return outline;
}

function measureModelFileKeyboard(snapshot, frame, before) {
  if (before.resourceId !== MODEL_CHECKSUM_INPUT) {
    throw new ScenarioPreconditionFailureError("The model file checksum input must be the target.");
  }
  if (!frame.visible || !frame.docked || before.bounds.bottom <= frame.top) {
    throw new ScenarioPreconditionFailureError("Focus a low model file field with a docked software keyboard.");
  }
  const field = findResourceIdInSnapshot(snapshot, before.resourceId, { visibleOnly: true });
  const bounds = field?.bounds;
  if (!field?.focused || !bounds || bounds.bottom > frame.top
    || bounds.bottom - bounds.top < Math.max(MODEL_FILE_MIN_HEIGHT_DP * frame.density, before.bounds.bottom - before.bounds.top) - 1) {
    throw new Error("The focused model file field is clipped, missing or covered by the keyboard.");
  }
  const outline = measureModelFileOutline(snapshot, bounds);
  const gap = frame.top - outline.bottom;
  if (gap < MODEL_FILE_KEYBOARD_GAP_DP * frame.density - 1) {
    throw new Error("The model file field needs visible spacing above the keyboard.");
  }
  return {
    field: before.resourceId, beforeBottomPx: before.bounds.bottom, afterBottomPx: bounds.bottom,
    topPx: frame.top, gapDp: Number((gap / frame.density).toFixed(2)),
    frameHeightPx: outline.bottom - outline.top, fieldHeightPx: bounds.bottom - bounds.top,
  };
}

async function runModelFileKeyboardCheck(ctx) {
  const adbPath = resolveAdbPath();
  const capture = () => createUiSnapshot(adbPath, ctx.serial);
  const density = runCapture(adbPath, ["-s", ctx.serial, "shell", "wm", "density"]);
  const frame = () => readKeyboardFrame(
    runCapture(adbPath, ["-s", ctx.serial, "shell", "dumpsys", "window", "displays"]), density, appPackageName,
  );

  await goToModelCatalog(ctx);
  await prepareCatalogForUnfilteredResults(ctx);
  await ctx.tapAnyText(MODEL_DETAILS_CTA_LABELS, { timeoutMs: 15_000 });
  await ctx.expectAnyText(MODEL_DETAILS_TITLE_LABELS);
  await tapVisibleResource(ctx, "model-resources-toggle", { allowScroll: true, maxSwipes: 5 });
  const initial = frame();
  if (initial.visible) throw new ScenarioPreconditionFailureError("Start with the keyboard closed.");

  // Put a complete field near the bottom so the original layout would be covered.
  // Use a short, slow drag. A full fling can skip this entire form on small screens.
  let target;
  for (let attempt = 0; attempt < 9; attempt += 1) {
    const snapshot = capture();
    const view = snapshot.viewportBounds;
    if (!view || !view.height) throw new Error("Missing model details viewport.");
    const field = findResourceIdInSnapshot(snapshot, MODEL_CHECKSUM_INPUT, { visibleOnly: true });
    const position = field ? (field.bounds.centerY - view.top) / view.height : 1;
    if (field?.enabled && field.bounds.height >= MODEL_FILE_MIN_HEIGHT_DP * initial.density - 1
      && position >= 0.76 && position <= 0.90) {
      measureModelFileOutline(snapshot, field.bounds);
      target = field;
      break;
    }
    const moveDown = position < 0.76;
    const x = String(view.centerX);
    const end = Math.round(view.centerY + (moveDown ? 0.12 : -0.12) * view.height);
    runChecked(adbPath, ["-s", ctx.serial, "shell", "input", "swipe", x, String(view.centerY), x, String(end), "460"]);
    await delay(500);
  }
  if (!target) throw new ScenarioPreconditionFailureError("Could not position a complete field low in the model files form.");
  tapBounds(adbPath, ctx.serial, target.bounds);
  await delay(750);
  const geometry = captureOpenKeyboard(ctx, "model-files", measureModelFileKeyboard(capture(), frame(), target));
  await ctx.pressBack();
  await waitForResourceId(adbPath, ctx.serial, target.resourceId, { visibleOnly: true, timeoutMs: 5_000 });
  if (frame().visible) throw new Error("Back did not dismiss the model files keyboard.");
  return { details: geometry };
}

function buildScenarios() {
  return [
    {
      id: "home-smoke",
      tier: "core",
      description: "Verify the home screen loads and key call-to-actions are visible.",
      run: async (ctx) => {
        await goToHome(ctx);
        await ctx.expectAnyText(APP_TITLE_LABELS);
        await ctx.expectAnyText(NEW_CHAT_LABELS);
        await ctx.expectAnyText(HOME_SECTION_LABELS);
        await ctx.expectAnyText(ACTIVE_MODEL_CTA_LABELS);
      },
    },
    {
      id: "bottom-tabs",
      tier: "core",
      description: "Verify bottom tab navigation across Home, Chat, Models, and Settings.",
      run: async (ctx) => {
        await goToHome(ctx);
        await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, {
          timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
        });

        await tapBottomTabUntilVisible(ctx, MODELS_TAB_LABELS, MODEL_CATALOG_LABELS);
        await ctx.expectAnyText(ALL_MODELS_LABELS);
        await ctx.expectAnyText(DOWNLOADED_TAB_LABELS);

        await tapBottomTabUntilVisible(ctx, SETTINGS_TAB_LABELS, SETTINGS_TITLE_LABELS, {
          timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS,
        });

        await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, HOME_SECTION_LABELS, {
          timeoutMs: HOME_ROUTE_TIMEOUT_MS,
        });
      },
    },
    {
      id: "chat-keyboard",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Check chat and speech spacing with a loaded model and an on-screen keyboard. Verify Android Back.",
      run: runKeyboardCheck,
    },
    {
      id: "runtime-inference-lifecycle",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Run real CPU generation, cancellation, chat isolation, and model reload.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        fs.rmSync(path.join(artifactsRoot, "inference-lifecycle-evidence.json"), { force: true });
        try {
          await goToHome(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, {
            timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
          });
          const action = await waitForResourceId(adbPath, ctx.serial, "chat-qa-run-inference-smoke", {
            timeoutMs: 180_000,
            visibleOnly: true,
          });
          if (!action.bounds) throw new Error("Inference QA action is not tappable.");
          tapBounds(adbPath, ctx.serial, action.bounds);
          const details = await waitForInferenceSmokeEvidence(() => {
            const node = findResourceIdInSnapshot(
              createUiSnapshot(adbPath, ctx.serial), "chat-qa-inference-smoke-evidence"
            );
            if (!node) return null;
            let observed;
            try { observed = JSON.parse(node.contentDesc || node.text); } catch { return null; }
            const safeEvidence = sanitizeInferenceSmokeEvidence(observed);
            fs.writeFileSync(path.join(artifactsRoot, "inference-lifecycle-evidence.json"),
              `${JSON.stringify(safeEvidence, null, 2)}\n`);
            return safeEvidence;
          });
          return { details };
        } catch (error) {
          // A timed-out native operation must never be followed by another context.
          // This scenario requires the isolated package and owns its app launch.
          forceStopScenarioApp(adbPath, ctx.serial);
          throw error;
        }
      },
    },
    {
      id: "runtime-model-resources",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Generate with chat A, prepare and check embedding B, restore A, and generate again.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        const evidencePath = path.join(artifactsRoot, "model-resources-evidence.json");
        fs.rmSync(evidencePath, { force: true });
        try {
          await goToHome(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const action = await waitForResourceId(adbPath, ctx.serial, "chat-qa-run-model-resources", {
            timeoutMs: 180_000, visibleOnly: true,
          });
          if (!action.bounds) throw new Error("Model resource QA action is not tappable.");
          tapBounds(adbPath, ctx.serial, action.bounds);
          const details = await waitForModelResourcesEvidence(() => {
            const node = findResourceIdInSnapshot(createUiSnapshot(adbPath, ctx.serial), "chat-qa-model-resources-evidence");
            if (!node) return null;
            let observed;
            try { observed = JSON.parse(node.contentDesc || node.text); } catch { return null; }
            const safeEvidence = sanitizeModelResourcesEvidence(observed);
            fs.writeFileSync(evidencePath, `${JSON.stringify(safeEvidence, null, 2)}\n`);
            return safeEvidence;
          });
          return { details };
        } catch (error) {
          forceStopScenarioApp(adbPath, ctx.serial);
          throw error;
        }
      },
    },
    ...["tokens", "continuous_embd"].map(flow => ({
      id: flow === "tokens" ? "runtime-local-tts-tokens" : "runtime-local-tts-continuous",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: `Synthesize/decode ${flow}, exercise playback and restore A with LoRA; retain synthetic clips only for local independent ASR.`,
      run: ctx => runTtsAcceptanceScenario(ctx, flow),
    })),
    {
      id: 'runtime-stage7-recording', tier: 'critical', requiresCurrentHeadProvenance: true, requiresIsolatedQaInstall: true,
      description: 'Capture controlled emulator microphone audio, finalize/prepare/preview/discard, retry and prove native background no-resume.',
      run: ctx => runAudioStage7AcceptanceScenario(ctx, 'recording'),
    },
    {
      id: 'runtime-stage7-import', tier: 'critical', requiresCurrentHeadProvenance: true, requiresIsolatedQaInstall: true,
      description: 'Verify managed WAV/MP3 import, send materialization, durable storage, owner cancellation and cold hydration; UI Send/inference are separate.',
      run: ctx => runAudioImportAcceptanceScenario(ctx),
    },
    {
      id: 'runtime-stage7-audio-input', tier: 'critical', requiresCurrentHeadProvenance: true, requiresIsolatedQaInstall: true,
      description: 'Use the real audio-input projector for imported and emulator-recorded controlled speech separately.',
      run: ctx => runAudioStage7AcceptanceScenario(ctx, 'input'),
    },
    {
      id: 'runtime-stage7-voices', tier: 'critical', requiresCurrentHeadProvenance: true, requiresIsolatedQaInstall: true,
      description: 'Run Neu builtin/phonemizer and Qwen eager/lazy/speakerless, restore A+LoRA, cold-open saved voice and delete.',
      run: ctx => runAudioStage7AcceptanceScenario(ctx, 'voices'),
    },
    ...['phonemizer', 'reference'].map(mode => ({
      id: `runtime-stage7-${mode}`, tier: 'critical', requiresCurrentHeadProvenance: true, requiresIsolatedQaInstall: true,
      description: mode === 'phonemizer'
        ? 'Run required Neu phonemization, synthesis/decode and A+LoRA restoration independently of reference voices.'
        : 'Run Qwen eager/lazy/speakerless and saved cold voice independently of Neu phonemization.',
      run: ctx => runAudioStage7AcceptanceScenario(ctx, mode),
    })),
    {
      id: "runtime-local-tts-playback",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Synthesize one token-TTS clip, use its rendered playback controls, clear on background, and generate with restored A and LoRA.",
      run: ctx => runTtsPlaybackAcceptanceScenario(ctx),
    },
    {
      id: "runtime-stage3",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Validate structured generation, exact prefill and real LoRA probability changes after the Stage 1 and 2 CPU pack.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        const evidencePath = path.join(artifactsRoot, "stage3-evidence.json");
        fs.rmSync(evidencePath, { force: true });
        try {
          await goToHome(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const action = await waitForResourceId(adbPath, ctx.serial, "chat-qa-run-stage3", {
            timeoutMs: 180_000, visibleOnly: true,
          });
          if (!action.bounds) throw new Error("Stage 3 QA action is not tappable.");
          tapBounds(adbPath, ctx.serial, action.bounds);
          const details = await waitForStage3Evidence(() => {
            const node = findResourceIdInSnapshot(createUiSnapshot(adbPath, ctx.serial), "chat-qa-stage3-evidence");
            if (!node) return null;
            let observed;
            try { observed = JSON.parse(node.contentDesc || node.text); } catch { return null; }
            const safeEvidence = sanitizeStage3Evidence(observed);
            fs.writeFileSync(evidencePath, `${JSON.stringify(safeEvidence, null, 2)}\n`);
            return safeEvidence;
          });
          return { details };
        } catch (error) {
          // Timeout is not native completion. This isolated launch must end before another scenario.
          forceStopScenarioApp(adbPath, ctx.serial);
          throw error;
        }
      },
    },
    {
      id: "runtime-local-tools",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Verify real local tool calls, document scope, structured final output and Stop after the Stage 1–3 CPU baseline.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        const evidencePath = path.join(artifactsRoot, "local-tools-evidence.json");
        fs.rmSync(evidencePath, { force: true });
        try {
          await goToHome(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const action = await waitForResourceId(adbPath, ctx.serial, "chat-qa-run-local-tools", { timeoutMs: 180000, visibleOnly: true });
          if (!action.bounds) throw new Error("Local tools QA action is not tappable.");
          tapBounds(adbPath, ctx.serial, action.bounds);
          const details = await waitForLocalToolsEvidence(() => {
            const node = findResourceIdInSnapshot(createUiSnapshot(adbPath, ctx.serial), "chat-qa-local-tools-evidence");
            if (!node) return null;
            let observed;
            try { observed = JSON.parse(node.contentDesc || node.text); } catch { return null; }
            const safeEvidence = sanitizeLocalToolsEvidence(observed);
            fs.writeFileSync(evidencePath, `${JSON.stringify(safeEvidence, null, 2)}\n`);
            return safeEvidence;
          });
          const readHistory = async () => {
            const node = await waitForResourceId(adbPath, ctx.serial, "chat-qa-local-tools-history", { timeoutMs: 120000, visibleOnly: false });
            return sanitizeLocalToolsHistory(JSON.parse(node.contentDesc || node.text));
          };
          const before = await readHistory();
          if (!before.hydrated) throw new Error("Chat history is not hydrated before cold reopen.");
          forceStopScenarioApp(adbPath, ctx.serial);
          await relaunchScenarioApp(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          let after = await readHistory();
          const hydrationDeadline = Date.now() + 30000;
          while (!after.hydrated && Date.now() < hydrationDeadline) {
            await new Promise(resolve => setTimeout(resolve, 250)); after = await readHistory();
          }
          const coldReopen = validateColdLocalToolsHistory(before, after);
          await new Promise(resolve => setTimeout(resolve, 2000));
          validateColdLocalToolsHistory(before, await readHistory());
          fs.writeFileSync(path.join(artifactsRoot, "local-tools-cold-reopen.json"), `${JSON.stringify(coldReopen, null, 2)}\n`);
          const recoveryPath = path.join(artifactsRoot, "local-tools-recovery-evidence.json");
          fs.rmSync(recoveryPath, { force: true });
          const recoveryAction = await waitForResourceId(adbPath, ctx.serial, "chat-qa-run-local-tools-recovery", { timeoutMs: 120000, visibleOnly: true });
          if (!recoveryAction.bounds) throw new Error("Hook tool recovery action is not tappable.");
          tapBounds(adbPath, ctx.serial, recoveryAction.bounds);
          const readRecovery = () => {
            const node = findResourceIdInSnapshot(createUiSnapshot(adbPath, ctx.serial), "chat-qa-local-tools-recovery-evidence");
            if (!node) return null;
            let observed;
            try { observed = JSON.parse(node.contentDesc || node.text); } catch { return null; }
            const safe = sanitizeLocalToolsRecoveryEvidence(observed);
            fs.writeFileSync(recoveryPath, `${JSON.stringify(safe, null, 2)}\n`);
            return safe;
          };
          await waitForLocalToolsRecoveryEvidence(readRecovery, { readyForColdReopen: true });
          ctx.captureScreenshot("local-tools-partial-and-rollback.png");
          forceStopScenarioApp(adbPath, ctx.serial);
          await relaunchScenarioApp(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const coldRecoveryAction = await waitForResourceId(adbPath, ctx.serial, "chat-qa-check-local-tools-cold-recovery", { timeoutMs: 120000, visibleOnly: true });
          if (!coldRecoveryAction.bounds) throw new Error("Cold hook tool recovery action is not tappable.");
          tapBounds(adbPath, ctx.serial, coldRecoveryAction.bounds);
          const recovery = await waitForLocalToolsRecoveryEvidence(readRecovery);
          await new Promise(resolve => setTimeout(resolve, 2000));
          const afterRecovery = await readHistory();
          if (afterRecovery.processRunStarts !== 0 || afterRecovery.busy !== false || afterRecovery.pendingCalls !== 0
            || afterRecovery.runningRuns !== 0) throw new Error("Cold replacement recovery started new tool work.");
          return { details: { ...details, coldReopen, recovery } };
        } catch (error) {
          forceStopScenarioApp(adbPath, ctx.serial);
          throw error;
        }
      },
    },
    {
      id: "runtime-document-retrieval",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Measure the fixed RU/EN retrieval corpus, native LoRA/tool handoff, Stop, cold index reuse and deletion after the Stage 1–4 baseline.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        const evidencePath = path.join(artifactsRoot, "document-retrieval-evidence.json");
        const coldPath = path.join(artifactsRoot, "document-retrieval-cold-evidence.json");
        const deletedPath = path.join(artifactsRoot, "document-retrieval-deleted-evidence.json");
        fs.rmSync(evidencePath, { force: true }); fs.rmSync(coldPath, { force: true }); fs.rmSync(deletedPath, { force: true });
        try {
          await goToHome(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const action = await waitForResourceId(adbPath, ctx.serial, "chat-qa-run-document-retrieval", { timeoutMs: 180000, visibleOnly: true });
          if (!action.bounds) throw new Error("Document retrieval QA action is not tappable.");
          tapBounds(adbPath, ctx.serial, action.bounds);
          const readEvidence = (outputPath) => () => {
            const snapshot = createUiSnapshot(adbPath, ctx.serial, { dumpUiHierarchy: dumpRetrievalUiHierarchy });
            const node = findResourceIdInSnapshot(snapshot, "chat-qa-document-retrieval-evidence");
            if (!node) return null;
            let observed; try { observed = JSON.parse(node.contentDesc || node.text); } catch { return null; }
            const safe = sanitizeDocumentRetrievalEvidence(observed);
            fs.writeFileSync(outputPath, `${JSON.stringify(safe, null, 2)}\n`);
            return safe;
          };
          const details = await waitForDocumentRetrievalEvidence(readEvidence(evidencePath), { readyForColdReopen: true });
          ctx.captureScreenshot("document-retrieval-warm.png");
          forceStopScenarioApp(adbPath, ctx.serial);
          await relaunchScenarioApp(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const coldAction = await waitForResourceId(adbPath, ctx.serial, "chat-qa-check-document-retrieval-cold", { timeoutMs: 180000, visibleOnly: true });
          if (!coldAction.bounds) throw new Error("Cold document retrieval action is not tappable.");
          tapBounds(adbPath, ctx.serial, coldAction.bounds);
          const cold = await waitForDocumentRetrievalEvidence(readEvidence(coldPath), { readyForDeletedReopen: true, timeoutMs: 1200000 });
          if (JSON.stringify(cold.cases) !== JSON.stringify(details.cases)) throw new Error("Cold reopen changed the recorded frozen-corpus rankings.");
          forceStopScenarioApp(adbPath, ctx.serial);
          await relaunchScenarioApp(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const deletedAction = await waitForResourceId(adbPath, ctx.serial, "chat-qa-check-document-retrieval-cold", { timeoutMs: 180000, visibleOnly: true });
          if (!deletedAction.bounds) throw new Error("Deleted document retrieval action is not tappable.");
          tapBounds(adbPath, ctx.serial, deletedAction.bounds);
          const deleted = await waitForDocumentRetrievalEvidence(readEvidence(deletedPath), { timeoutMs: 1200000 });
          if (JSON.stringify(deleted.cases) !== JSON.stringify(details.cases)) throw new Error("Deletion reopen changed the recorded frozen-corpus rankings.");
          return { details: { ...deleted, coldReopen: true, deletionColdReopen: true } };
        } catch (error) {
          forceStopScenarioApp(adbPath, ctx.serial);
          throw error;
        }
      },
    },
    {
      id: "runtime-document-index-publication",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Send a fifth Hybrid document through the actual hook at global cache quota, then verify Stop and cold history/index retention.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        const evidencePath = path.join(artifactsRoot, "document-index-publication-evidence.json");
        const coldPath = path.join(artifactsRoot, "document-index-publication-cold-evidence.json");
        fs.rmSync(evidencePath, { force: true }); fs.rmSync(coldPath, { force: true });
        const readEvidence = outputPath => () => {
          const node = findResourceIdInSnapshot(createUiSnapshot(adbPath, ctx.serial), "chat-qa-document-index-publication-evidence");
          if (!node) return null;
          let observed; try { observed = JSON.parse(node.contentDesc || node.text); } catch { return null; }
          const safe = sanitizeDocumentIndexPublicationEvidence(observed);
          fs.writeFileSync(outputPath, `${JSON.stringify(safe, null, 2)}\n`); return safe;
        };
        try {
          await goToHome(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const action = await waitForResourceId(adbPath, ctx.serial, "chat-qa-run-document-index-publication", { timeoutMs: 180000, visibleOnly: true });
          if (!action.bounds) throw new Error("Document index publication action is not tappable.");
          tapBounds(adbPath, ctx.serial, action.bounds);
          const details = await waitForDocumentIndexPublicationEvidence(readEvidence(evidencePath), { readyForColdReopen: true });
          ctx.captureScreenshot("document-index-publication-warm.png");
          forceStopScenarioApp(adbPath, ctx.serial); await relaunchScenarioApp(ctx);
          await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
          const coldAction = await waitForResourceId(adbPath, ctx.serial, "chat-qa-check-document-index-publication-cold", { timeoutMs: 180000, visibleOnly: true });
          if (!coldAction.bounds) throw new Error("Cold publication action is not tappable.");
          tapBounds(adbPath, ctx.serial, coldAction.bounds);
          const cold = await waitForDocumentIndexPublicationEvidence(readEvidence(coldPath));
          ctx.captureScreenshot("document-index-publication-cold.png");
          return { details: { ...cold, warmStepCount: details.steps.length, processPhases: 2, coldReopens: 1 } };
        } catch (error) { forceStopScenarioApp(adbPath, ctx.serial); throw error; }
      },
    },
    {
      id: "native-glass-theme-matrix",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Verify Glass across Home, Chat, Models, and Settings in light and dark modes.",
      run: runNativeGlassThemeMatrix,
    },
    {
      id: "foreground-service-notification-states",
      tier: "critical",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Verify the Android foreground service starts with granted, denied, and blocked notification states.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        const sdkLevel = readAndroidSdkLevel(adbPath, ctx.serial);

        if (sdkLevel < 33) {
          await exerciseQaForegroundService(ctx, `api-${sdkLevel}-legacy`);
          return;
        }

        const userId = readAndroidCurrentUserId(adbPath, ctx.serial);
        const originalNotificationsEnabled = readPostNotificationsPermission(
          adbPath,
          ctx.serial,
          userId
        );
        await ensureBackgroundActionsChannelCreated(ctx);
        const originalChannelEnabled = readBackgroundActionsChannelState(
          adbPath,
          ctx.serial,
          userId
        ).enabled;

        return runWithBestEffortCleanup(async () => {
          await setBackgroundActionsChannelEnabled(ctx, true, userId);

          forceStopScenarioApp(adbPath, ctx.serial);
          await relaunchScenarioApp(ctx);
          await setAppNotificationsEnabled(ctx, true, userId);
          assertForegroundServiceNotificationState(adbPath, ctx.serial, userId, {
            permissionGranted: true,
            channelEnabled: true,
          });
          await exerciseQaForegroundService(ctx, `api-${sdkLevel}-permission-granted`);

          forceStopScenarioApp(adbPath, ctx.serial);
          await relaunchScenarioApp(ctx);
          await setAppNotificationsEnabled(ctx, false, userId);
          assertForegroundServiceNotificationState(adbPath, ctx.serial, userId, {
            permissionGranted: false,
            channelEnabled: true,
          });
          await exerciseQaForegroundService(ctx, `api-${sdkLevel}-permission-denied`);

          forceStopScenarioApp(adbPath, ctx.serial);
          await relaunchScenarioApp(ctx);
          await setAppNotificationsEnabled(ctx, true, userId);
          await setBackgroundActionsChannelEnabled(ctx, false, userId);
          assertForegroundServiceNotificationState(adbPath, ctx.serial, userId, {
            permissionGranted: true,
            channelEnabled: false,
          });
          return exerciseQaForegroundService(ctx, `api-${sdkLevel}-channel-blocked`);
        }, [
          {
            label: "force-stop before notification-state restore",
            run: async () => forceStopScenarioApp(adbPath, ctx.serial),
          },
          {
            label: "relaunch before notification-state restore",
            run: async () => relaunchScenarioApp(ctx),
          },
          {
            label: "temporarily enable app notifications for channel restore",
            run: async () => setAppNotificationsEnabled(ctx, true, userId),
          },
          {
            label: "restore the background-actions notification channel",
            run: async () => setBackgroundActionsChannelEnabled(
              ctx,
              originalChannelEnabled,
              userId
            ),
          },
          {
            label: "restore the app notification permission",
            run: async () => setAppNotificationsEnabled(
              ctx,
              originalNotificationsEnabled,
              userId
            ),
          },
        ]);
      },
    },
    {
      id: "style-screenshots",
      tier: "secondary",
      description: "Capture stable Home, Chat, Models, and Settings screenshots for styling dependency checks.",
      run: async (ctx) => captureCoreSurfaceScreenshots(ctx, "style"),
    },
    {
      id: "storage-cache-clear",
      tier: "secondary",
      description: "Verify Storage Manager removes a real private-cache file through the user-facing flow.",
      run: async (ctx) => {
        await goToHome(ctx);
        await tapBottomTabUntilVisible(ctx, SETTINGS_TAB_LABELS, SETTINGS_TITLE_LABELS, {
          timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS,
        });

        const adbPath = resolveAdbPath();
        seedPrivateStorageCacheSentinel(adbPath, ctx.serial);
        if (!appPrivatePathExists(adbPath, ctx.serial, STORAGE_CACHE_QA_SENTINEL)) {
          throw new Error("Failed to prepare the private-cache sentinel before opening Storage Manager.");
        }

        await scrollToAnyText(ctx, STORAGE_MANAGER_LABELS, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });
        await ctx.tapAnyText(STORAGE_MANAGER_LABELS);
        await ctx.expectAnyText(STORAGE_MANAGER_LABELS, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });
        await ctx.expectAnyText(CLEAR_ACTIVE_CACHE_LABELS, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });

        const clearButton = await waitForResourceId(
          adbPath,
          ctx.serial,
          STORAGE_CLEAR_CACHE_RESOURCE_ID,
          { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS, visibleOnly: true }
        );
        if (!clearButton.bounds) {
          throw new Error("The Storage Manager cache-clear control has no tap bounds.");
        }
        tapBounds(adbPath, ctx.serial, clearButton.bounds);
        await delay(500);
        const confirmButton = await waitForResourceId(
          adbPath,
          ctx.serial,
          ANDROID_DIALOG_POSITIVE_BUTTON_RESOURCE_ID,
          { timeoutMs: 5_000, visibleOnly: true }
        );
        if (!confirmButton.bounds) {
          throw new Error("The Android cache-clear confirmation has no tap bounds.");
        }
        tapBounds(adbPath, ctx.serial, confirmButton.bounds);

        for (let attempt = 0; attempt < 20; attempt += 1) {
          if (!appPrivatePathExists(adbPath, ctx.serial, STORAGE_CACHE_QA_SENTINEL)) {
            break;
          }
          await delay(500);
        }
        if (appPrivatePathExists(adbPath, ctx.serial, STORAGE_CACHE_QA_SENTINEL)) {
          throw new Error("Storage Manager reported success but the private-cache sentinel still exists.");
        }

        await ctx.expectAnyText(STORAGE_MANAGER_LABELS, { timeoutMs: 5_000 });
        const screenshotPath = ctx.captureScreenshot("storage-cache-clear.png");
        await ctx.pressBack();
        await ctx.expectAnyText(SETTINGS_TITLE_LABELS, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });
        await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, HOME_SECTION_LABELS, {
          timeoutMs: HOME_ROUTE_TIMEOUT_MS,
        });
        return { screenshotPath };
      },
    },
    {
      id: "new-chat-cta",
      tier: "core",
      description: "Verify the Home screen New Chat button opens the chat screen empty state.",
      run: async (ctx) => {
        await goToHome(ctx);
        await waitForModelWarmupToSettleIfPresent(resolveAdbPath(), ctx.serial);
        await ctx.tapAnyText(NEW_CHAT_LABELS);
        await ctx.expectResourceId(CHAT_LIST_VIEWPORT_RESOURCE_ID, {
          timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
        });
        await ctx.expectAnyText(CHAT_EMPTY_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
        const screenshotPath = ctx.captureScreenshot("new-chat-cta.png");
        await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, NEW_CHAT_LABELS, {
          timeoutMs: HOME_ROUTE_TIMEOUT_MS,
        });
        return { screenshotPath };
      },
    },
    {
      id: "chat-attachment-current-state-smoke",
      tier: "secondary",
      description: "Verify image attachment composer affordance matches the current model state without requiring prepared storage.",
      run: async (ctx) => {
        await goToHome(ctx);
        await waitForModelWarmupToSettleIfPresent(resolveAdbPath(), ctx.serial);
        await ctx.tapAnyText(NEW_CHAT_LABELS);
        await ctx.expectAnyText(CHAT_EMPTY_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });

        const adbPath = resolveAdbPath();
        const noModelNode = await findAnyNodeNow(
          adbPath,
          ctx.serial,
          NO_MODEL_STATE_LABELS,
          { visibleOnly: true }
        );
        let fallbackNode = null;
        const attachNode = await waitForSettledAttachImageAction(adbPath, ctx.serial, {
          onSettledSnapshot: (snapshot) => {
            fallbackNode = findAnyNodeInSnapshot(
              snapshot,
              IMAGE_ATTACHMENT_TEXT_ONLY_FALLBACK_LABELS,
              { visibleOnly: true, matchMode: "fragment" }
            );
          },
        });

        if (noModelNode) {
          assertAttachmentActionBlocked(attachNode, { stateDescription: "no-model chat state" });
          log(
            "INFO chat-attachment-current-state-smoke: no loaded model detected; "
            + "validated no-model image attachment affordance. Prepare a loaded text-only model "
            + "or a loaded vision model with missing/failed/ambiguous projector state and run "
            + "android:scenarios:attachments-preconditioned for required fallback-send coverage."
          );
        } else if (fallbackNode) {
          assertAttachmentTextOnlyFallbackState({ fallbackNode, attachNode });
          await sendTextOnlyFallbackSmokeMessage(ctx, adbPath, buildTextOnlyFallbackSendPrompt());
          log(
            "INFO chat-attachment-current-state-smoke: image attachment fallback detected; "
            + "validated blocked image affordance and text-only fallback send."
          );
        } else {
          assertAttachmentActionAvailable(attachNode);
        }

        const screenshotPath = ctx.captureScreenshot("chat-attachment-current-state-smoke.png");
        await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, HOME_SECTION_LABELS, {
          timeoutMs: HOME_ROUTE_TIMEOUT_MS,
        });
        return { screenshotPath };
      },
    },
    {
      id: "chat-attachment-text-only-fallback",
      tier: "secondary",
      description: "Preconditioned check: verify a loaded text-capable non-vision chat blocks images while preserving assistant text responses.",
      run: async (ctx) => {
        await ensureLoadedModelTextFallbackPrecondition(ctx);
        await ctx.tapAnyText(NEW_CHAT_LABELS);
        await ctx.expectAnyText(CHAT_EMPTY_LABELS);

        const adbPath = resolveAdbPath();
        let fallbackNode = null;
        const attachNode = await waitForSettledAttachImageAction(adbPath, ctx.serial, {
          onSettledSnapshot: (snapshot) => {
            fallbackNode = findAnyNodeInSnapshot(
              snapshot,
              LOADED_TEXT_ATTACHMENT_FALLBACK_LABELS,
              { visibleOnly: true, matchMode: "fragment" }
            );
          },
        });

        assertAttachmentTextOnlyFallbackState({ fallbackNode, attachNode });
        await sendTextOnlyFallbackSmokeMessage(ctx, adbPath, buildTextOnlyFallbackSendPrompt());

        await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, HOME_SECTION_LABELS, {
          timeoutMs: HOME_ROUTE_TIMEOUT_MS,
        });
      },
    },
    {
      id: "chat-attachment-preview-remove",
      tier: "optional",
      description: "Verify a prepared running vision-ready image attachment draft can be previewed and removed without restarting the app.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        const fallbackNode = await findAnyNodeNow(
          adbPath,
          ctx.serial,
          LOADED_TEXT_ATTACHMENT_FALLBACK_LABELS,
          { visibleOnly: true, matchMode: "fragment" }
        );
        const previewNode = await findAnyNodeNow(
          adbPath,
          ctx.serial,
          ATTACHMENT_PREVIEW_LABELS,
          { visibleOnly: true }
        );
        const removeNode = await findAnyNodeNow(
          adbPath,
          ctx.serial,
          REMOVE_ATTACHMENT_LABELS,
          { visibleOnly: true }
        );

        assertAttachmentPreviewRemovePreconditions({
          fallbackNode,
          previewNode,
          removeNode,
        });

        await ctx.tapAnyText(REMOVE_ATTACHMENT_LABELS, {
          allowBottomOverlay: true,
          timeoutMs: 5_000,
        });
        await waitForNoAnyNode(adbPath, ctx.serial, ATTACHMENT_PREVIEW_LABELS, { timeoutMs: 5_000 });
        await waitForNoAnyNode(adbPath, ctx.serial, REMOVE_ATTACHMENT_LABELS, { timeoutMs: 5_000 });
        const restoredAttachNode = await waitForSettledAttachImageAction(adbPath, ctx.serial, { timeoutMs: 5_000 });
        assertAttachmentActionAvailable(restoredAttachNode);
      },
    },
    {
      id: "chat-attachment-prepared-send",
      tier: "optional",
      description: "Verify a manually prepared vision-ready image attachment draft can be sent without restarting the app.",
      run: async (ctx) => {
        const preparedAttachmentSendPrompt = buildPreparedAttachmentSendPrompt();

        const adbPath = resolveAdbPath();
        const fallbackNode = await findAnyNodeNow(
          adbPath,
          ctx.serial,
          LOADED_TEXT_ATTACHMENT_FALLBACK_LABELS,
          { visibleOnly: true, matchMode: "fragment" }
        );
        const previewNode = await findAnyNodeNow(
          adbPath,
          ctx.serial,
          ATTACHMENT_PREVIEW_LABELS,
          { visibleOnly: true }
        );
        const removeNode = await findAnyNodeNow(
          adbPath,
          ctx.serial,
          REMOVE_ATTACHMENT_LABELS,
          { visibleOnly: true }
        );

        assertAttachmentPreviewRemovePreconditions({
          fallbackNode,
          previewNode,
          removeNode,
        });

        await ctx.tapAnyText(CHAT_INPUT_LABELS, {
          allowBottomOverlay: true,
          timeoutMs: 5_000,
        });
        await inputFocusedTextAndConfirm(adbPath, ctx.serial, preparedAttachmentSendPrompt);

        await waitForEnabledAnyNode(
          adbPath,
          ctx.serial,
          CHAT_SEND_LABELS,
          { timeoutMs: ENABLED_ACTION_SETTLE_TIMEOUT_MS }
        );

        await ctx.tapAnyText(CHAT_SEND_LABELS, {
          allowBottomOverlay: true,
          timeoutMs: 5_000,
          afterTapDelayMs: 1_500,
        });
        await waitForNoAnyNode(adbPath, ctx.serial, ATTACHMENT_PREVIEW_LABELS, { timeoutMs: 8_000 });
        await waitForNoAnyNode(adbPath, ctx.serial, REMOVE_ATTACHMENT_LABELS, { timeoutMs: 8_000 });
        await waitForPreparedSentMessageContext(adbPath, ctx.serial, preparedAttachmentSendPrompt, {
          timeoutMs: 10_000,
        }).then((sentContext) => waitForPreparedAssistantResponse(adbPath, ctx.serial, sentContext, preparedAttachmentSendPrompt, {
          timeoutMs: 30_000,
        }));
        await ctx.expectAnyText([preparedAttachmentSendPrompt], { timeoutMs: 10_000 });
      },
    },
    {
      id: "variant-picker-smoke",
      tier: "optional",
      requiresIsolatedQaInstall: true,
      description: "Verify the model catalog opens the GGUF file variant picker.",
      run: async (ctx) => {
        await goToModelCatalog(ctx);
        await prepareCatalogForVariantPickerSmokeScenario(ctx);

        await openFirstVisibleVariantPicker(ctx);
        await ctx.expectAnyText(VARIANT_PICKER_TITLE_LABELS, { timeoutMs: 15_000 });
        const screenshotPath = ctx.captureScreenshot("variant-picker-smoke.png");
        assertStandalonePickerRows(createUiSnapshot(resolveAdbPath(), ctx.serial));

        const adbPath = resolveAdbPath();
        await dismissTransientSurfaceWithBack(
          ctx,
          adbPath,
          ctx.serial,
          VARIANT_PICKER_TITLE_LABELS,
          MODEL_CATALOG_LABELS
        );
        await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, HOME_SECTION_LABELS, {
          timeoutMs: HOME_ROUTE_TIMEOUT_MS,
        });
        return { screenshotPath };
      },
    },
    {
      id: "swap-model-cta",
      tier: "secondary",
      description: "Verify the Home screen active-model CTA opens the model catalog.",
      run: async (ctx) => {
        await goToHome(ctx);
        await ctx.tapAnyText(ACTIVE_MODEL_CTA_LABELS);
        await ctx.expectAnyText(MODEL_CATALOG_LABELS);
        await ctx.expectAnyText(ALL_MODELS_LABELS);
        await ctx.expectAnyText(DOWNLOADED_TAB_LABELS);
        const screenshotPath = ctx.captureScreenshot("swap-model-cta.png");
        await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, ACTIVE_MODEL_CTA_LABELS, {
          timeoutMs: HOME_ROUTE_TIMEOUT_MS,
        });
        return { screenshotPath };
      },
    },
    {
      id: "hf-catalog-hardening",
      tier: "optional",
      requiresIsolatedQaInstall: true,
      description: "Verify guided discovery, new HF catalog controls, and routed model details.",
      run: async (ctx) => {
        await goToModelCatalog(ctx);
        await prepareCatalogForUnfilteredResults(ctx);

        const adbPath = resolveAdbPath();
        const catalogResultsStartedAt = Date.now();
        await waitForAnyTappableNode(adbPath, ctx.serial, MODEL_DETAILS_CTA_LABELS, {
          timeoutMs: 12_000,
        });
        log(`Catalog model cards became interactive in ${Date.now() - catalogResultsStartedAt}ms.`);

        await setCatalogFilterPanelOpen(adbPath, ctx.serial, true);
        await setCatalogFilterPanelOpen(adbPath, ctx.serial, false);

        await verifyCatalogSortSelection(ctx);

        await ctx.tapAnyText(MODEL_DETAILS_CTA_LABELS, { timeoutMs: 5_000 });
        await ctx.expectAnyText(MODEL_DETAILS_TITLE_LABELS);
        await ctx.expectAnyText(OPEN_ON_HF_LABELS);
      },
    },
    {
      id: "model-files-keyboard",
      tier: "optional",
      requiresCurrentHeadProvenance: true,
      requiresIsolatedQaInstall: true,
      description: "Check a low model file input with a docked keyboard in ordinary chat model details.",
      run: runModelFileKeyboardCheck,
    },
    {
      id: "memory-fit-badges",
      tier: "optional",
      requiresIsolatedQaInstall: true,
      description: "Verify memory-fit badges show up in quantization picker rows.",
      run: async (ctx) => {
        await goToModelCatalog(ctx);
        await prepareCatalogForUnfilteredResults(ctx);

        await openFirstVisibleVariantPicker(ctx);
        await ctx.expectAnyText(VARIANT_PICKER_TITLE_LABELS, { timeoutMs: 10_000 });
        await ctx.expectAnyText(RAM_FIT_BADGE_LABELS, { timeoutMs: 10_000 });
        ctx.captureScreenshot("memory-fit-variant-picker.png");
      },
    },
    {
      id: "memory-fit-download-warning",
      tier: "optional",
      requiresIsolatedQaInstall: true,
      description: "Verify download flows warn for RAM risk or limited verification.",
      run: async (ctx) => {
        await goToModelCatalog(ctx);
        await prepareCatalogForRamWarningScenario(ctx);

        const adbPath = resolveAdbPath();

        for (let attempt = 0; attempt < 6; attempt += 1) {
          const riskModelCard = findCatalogRiskModelCard(adbPath, ctx.serial);

          if (!riskModelCard) {
            await ctx.swipeUp();
            continue;
          }

          await tapBoundsUntilAnyNode(
            adbPath,
            ctx.serial,
            riskModelCard.detailsNode.bounds,
            MODEL_DETAILS_TITLE_LABELS,
            {
              timeoutMs: MODEL_DETAILS_ROUTE_TIMEOUT_MS,
              sourceLabels: MODEL_CATALOG_LABELS,
            }
          );

          await ctx.tapAnyText(DOWNLOAD_CTA_LABELS, {
            timeoutMs: 12_000,
            afterTapDelayMs: DOWNLOAD_WARNING_QUIET_DELAY_MS,
          });
          await waitForAnyNode(adbPath, ctx.serial, DOWNLOAD_WARNING_TITLE_LABELS, {
            timeoutMs: DOWNLOAD_WARNING_SETTLE_TIMEOUT_MS,
            visibleOnly: true,
          });

          await ctx.tapAnyText(DOWNLOAD_WARNING_CANCEL_LABELS, {
            timeoutMs: 5_000,
            allowBottomOverlay: true,
          });
          await waitForNoAnyNode(adbPath, ctx.serial, DOWNLOAD_WARNING_TITLE_LABELS, {
            timeoutMs: 10_000,
          });
          await ctx.tapAnyText(MODEL_DETAILS_BACK_LABELS, {
            timeoutMs: 5_000,
            afterTapDelayMs: 30_000,
          });
          const returnedToCatalog = await findAnyNodeNow(
            adbPath,
            ctx.serial,
            MODEL_CATALOG_LABELS,
            { visibleOnly: true }
          );
          if (!returnedToCatalog) {
            log(
              "INFO memory-fit-download-warning: warning and Cancel were verified; "
              + "model-details cleanup is still settling and was left for the next scenario precondition."
            );
          }
          return;
        }

        throw new ScenarioSkipError(
          "No RAM-risk model was found to validate the download warning flow."
        );
      },
    },
    {
      id: "hf-token-education",
      tier: "secondary",
      description: "Verify the token education screen and external-token CTA are reachable from Settings.",
      run: async (ctx) => {
        await goToSettings(ctx);
        await scrollToAnyText(ctx, HF_TOKEN_LABELS, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });
        await ctx.tapAnyText(HF_TOKEN_LABELS);
        await ctx.expectAnyText(ACCESS_TOKEN_LABELS);
        await ctx.swipeUp();
        await ctx.expectAnyText(TOKEN_PURPOSE_LABELS);
        await ctx.expectAnyText(GET_TOKEN_LABELS);
      },
    },
    {
      id: "language-switch",
      tier: "secondary",
      description: "Verify language switching updates navigation and home copy, then restores the original language.",
      run: async (ctx) => {
        await goToSettings(ctx);
        await scrollToAnyText(ctx, LANGUAGE_ROW_LABELS, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });

        const adbPath = resolveAdbPath();
        const englishRow = await findAnyNodeNow(adbPath, ctx.serial, ["Language"], {
          visibleOnly: true,
        });
        const russianRow = englishRow
          ? null
          : await findAnyNodeNow(adbPath, ctx.serial, ["Язык"], {
              visibleOnly: true,
            });

        if (!englishRow && !russianRow) {
          throw new Error("Could not detect the current language row before toggling language.");
        }

        const startedInEnglish = Boolean(englishRow);
        const currentLanguageLabel = startedInEnglish ? ["Language"] : ["Язык"];
        const nextLanguageLabel = startedInEnglish ? ["Язык"] : ["Language"];
        const nextHomeLabel = startedInEnglish ? ["Недавние разговоры"] : ["Recent Conversations"];
        const restoredHomeLabel = startedInEnglish ? ["Recent Conversations"] : ["Недавние разговоры"];

        let languageToggled = false;
        let scenarioError = null;
        let screenshotPath = null;

        try {
          await ctx.tapAnyText(currentLanguageLabel, { afterTapDelayMs: 1_200 });
          languageToggled = true;
          await ctx.expectAnyText(nextLanguageLabel, { timeoutMs: 10_000 });
          await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, nextHomeLabel, {
            timeoutMs: 10_000,
          });
          screenshotPath = ctx.captureScreenshot("language-switch.png");
        } catch (error) {
          scenarioError = error;
          throw error;
        } finally {
          if (languageToggled) {
            try {
              await restoreLanguageAfterScenario(ctx, currentLanguageLabel, nextLanguageLabel, restoredHomeLabel);
            } catch (restoreError) {
              if (!scenarioError) {
                throw restoreError;
              }

              log(
                `WARN language restore failed after scenario error: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`
              );
            }
          }
        }

        return screenshotPath ? { screenshotPath } : undefined;
      },
    },
    {
      id: "conversations-management",
      tier: "secondary",
      description: "Verify the conversation management route is reachable from Home.",
      run: async (ctx) => {
        await goToConversationManagement(ctx);
        await ctx.expectAnyText(CONVERSATIONS_TITLE_LABELS);
        await ctx.expectAnyText(CONVERSATIONS_SEARCH_LABELS);
        await ctx.expectAnyText(NEW_CHAT_LABELS);
      },
    },
    {
      id: "performance-logcat",
      tier: "optional",
      description: "Verify the Performance screen can dump a trace to logcat in dev builds.",
      run: async (ctx) => {
        const adbPath = resolveAdbPath();
        runChecked(adbPath, buildAppRouteDeepLinkArgs(ctx.serial, "performance"), {
          stdio: "ignore",
        });
        await ctx.expectAnyText(PERFORMANCE_COPY_TRACE_LABELS);

        const enableInstrumentation = await findAnyNodeNow(adbPath, ctx.serial, PERFORMANCE_ENABLE_INSTRUMENTATION_LABELS, {
          visibleOnly: true,
        });

        if (enableInstrumentation) {
          await scrollToAnyText(ctx, PERFORMANCE_ENABLE_INSTRUMENTATION_LABELS, {
            timeoutMs: 5_000,
            maxSwipesDown: 0,
          });
          await ctx.tapAnyText(PERFORMANCE_ENABLE_INSTRUMENTATION_LABELS);
        }

        const packageUid = resolveAndroidPackageUid(adbPath, ctx.serial, appPackageName);
        const logcatStartEpoch = readAndroidLogcatStartEpoch(adbPath, ctx.serial);

        await scrollToAnyText(ctx, PERFORMANCE_DUMP_TO_LOGCAT_LABELS, {
          timeoutMs: 5_000,
          maxSwipesDown: 0,
        });
        await ctx.tapAnyText(PERFORMANCE_DUMP_TO_LOGCAT_LABELS);

        let logs = "";
        for (let attempt = 0; attempt < 4; attempt += 1) {
          await delay(1_500 + attempt * 1_000);
          logs = runCapture(adbPath, [
            "-s",
            ctx.serial,
            "logcat",
            "-b",
            "all",
            `--uid=${packageUid}`,
            "-T",
            logcatStartEpoch,
            "-d",
            "-v",
            "threadtime",
          ]);
          if (logs.includes("POCKET_AI_PERF_TRACE")) {
            break;
          }
        }

        if (!logs.includes("POCKET_AI_PERF_TRACE")) {
          throw new Error("Expected POCKET_AI_PERF_TRACE output in logcat.");
        }
      },
    },
    ...buildDocumentQaScenarios(),
    ...buildDocumentBenchmarkScenarios(),
    ...buildBranchRegenerationScenarios(),
  ];
}

function buildDocumentQaScenarios() {
  validateDocumentQaCorpus();
  return DOCUMENT_QA_SCENARIOS.map((definition) => ({
    id: definition.id,
    tier: "critical",
    description: describeDocumentScenario(definition),
    evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
    requiresCurrentHeadProvenance: true,
    run: async (ctx) => runDocumentQaScenario(ctx, definition),
  }));
}

function buildDocumentBenchmarkScenarios() {
  validateDocumentQaCorpus();
  return DOCUMENT_BENCHMARK_CASES.map((definition) => ({
    id: `document-benchmark-${definition.id}`,
    tier: "critical",
    description: `Measure the synthetic ${definition.id} document workload on a release build.`,
    evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
    requiresCurrentHeadProvenance: true,
    run: async (ctx) => runAndroidDocumentBenchmarkCase(ctx, definition),
  }));
}

function describeDocumentScenario(definition) {
  switch (definition.kind) {
    case "success":
      return `Attach and send the synthetic ${definition.fixtureIds.join(", ")} fixture flow.`;
    case "error":
      return `Verify the synthetic ${definition.fixtureIds[0]} fixture fails with its privacy-safe error.`;
    case "session-follow-up":
      return "Reuse one prepared native document for a second question without attaching or parsing it again.";
    case "stop-race":
      return "Stop a queued four-document parse before stale context can reach generation.";
    case "thread-race":
      return "Switch threads during a queued four-document parse and reject its stale result.";
    case "model-race":
      return "Switch models during a queued four-document parse and reject its stale result.";
    default:
      throw new Error(`Unsupported document scenario kind: ${definition.kind}.`);
  }
}

async function runDocumentQaScenario(ctx, definition) {
  return withDocumentQaFixtures(ctx, definition.fixtureIds, async (session) => {
    if (definition.kind === "success") {
      const iteration = await runDocumentSuccessIteration(ctx, session, {
        promptSentinel: buildDocumentQaPromptSentinel(session.marker, definition.id),
      });
      return {
        details: {
          fixtureIds: [...definition.fixtureIds],
          sentinelIds: iteration.sentinelIds,
          performance: omitBenchmarkWarmup(iteration),
        },
      };
    }
    if (definition.kind === "session-follow-up") {
      const iteration = await runDocumentSessionFollowUpIteration(ctx, session, {
        promptSentinel: buildDocumentQaPromptSentinel(session.marker, definition.id),
      });
      return {
        details: {
          fixtureIds: [...definition.fixtureIds],
          sentinelIds: iteration.sentinelIds,
          nativeSession: iteration.nativeSession,
          performance: {
            initial: omitBenchmarkWarmup(iteration.initial),
            followUp: omitBenchmarkWarmup(iteration.followUp),
          },
        },
      };
    }
    if (definition.kind === "error") {
      const iteration = await runDocumentErrorIteration(ctx, session, {
        promptSentinel: buildDocumentQaPromptSentinel(session.marker, definition.id),
      });
      return {
        details: {
          fixtureIds: [...definition.fixtureIds],
          sentinelIds: [],
          performance: omitBenchmarkWarmup(iteration),
        },
      };
    }
    const performance = await runDocumentRaceScenario(ctx, session, definition.kind);
    return {
      details: {
        fixtureIds: [...definition.fixtureIds],
        sentinelIds: [],
        performance,
      },
    };
  });
}

async function runAndroidDocumentBenchmarkCase(ctx, definition) {
  const iterations = [];
  const totalIterations = definition.warmupIterations + definition.iterations;
  for (let index = 0; index < totalIterations; index += 1) {
    const iteration = await withDocumentQaFixtures(ctx, definition.fixtureIds, async (session) => {
      const hasExpectedError = session.fixtures.some((entry) => entry.fixture.expectedErrorCode);
      const result = hasExpectedError
        ? await runDocumentErrorIteration(ctx, session, {
            promptSentinel: buildDocumentQaPromptSentinel(session.marker, "bench", definition.id, index),
          })
        : await runDocumentSuccessIteration(ctx, session, {
            promptSentinel: buildDocumentQaPromptSentinel(session.marker, "bench", definition.id, index),
          });
      return {
        ...result,
        iteration: index,
        warmup: index < definition.warmupIterations,
      };
    });
    iterations.push(iteration);
  }
  return {
    details: {
      documentBenchmark: {
        schemaVersion: 1,
        caseId: definition.id,
        workload: definition.workload,
        fixtureIds: [...definition.fixtureIds],
        iterations,
      },
    },
  };
}

async function withDocumentQaFixtures(ctx, fixtureIds, operation) {
  const adbPath = resolveAdbPath();
  const { stagedFixtures, marker, cleanup } = stageDocumentQaFixtures(adbPath, ctx.serial, fixtureIds);
  let baselineThreadIds = null;
  let primaryError = null;
  try {
    recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "fixtures-staged");
    baselineThreadIds = await openFreshDocumentQaChat(ctx);
    recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "chat-ready");
    let promptControls = null;
    for (let index = 0; index < stagedFixtures.length; index += 1) {
      promptControls = await attachStagedDocumentFixture(ctx, stagedFixtures[index], index);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "attachment-ready");
    }
    return await operation({ fixtures: stagedFixtures, marker, promptControls });
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await restoreDocumentQaAppForCleanup(ctx);
      if (baselineThreadIds !== null) await cleanupDocumentQaThreads(ctx, baselineThreadIds, marker);
    } catch (cleanupError) {
      if (!primaryError) {
        throw new Error("Document QA thread cleanup failed.", { cause: cleanupError });
      }
      log("Document QA thread cleanup failed after the scenario failure.");
    } finally {
      cleanup();
    }
  }
}

function stageDocumentQaFixtures(adbPath, serial, fixtureIds, options = {}) {
  validateDocumentQaCorpus();
  const runCommand = options.runCommand ?? runChecked;
  const capture = options.capture ?? runCapture;
  const marker = randomBytes(6).toString("hex");
  const directoryName = `PQA-${marker}`;
  const directory = `/sdcard/Download/${directoryName}`;
  const stagedFixtures = [];
  const stagedPaths = [];
  // Never reuse or clean an existing folder, even if it has the expected name.
  runCommand(adbPath, ["-s", serial, "shell", "mkdir", directory], { stdio: "ignore" });
  const cleanup = () => {
    const commands = stagedPaths.map((remotePath) => ["rm", "-f", remotePath]);
    commands.push(["rmdir", directory]);
    let failed = false;
    for (const command of commands) {
      try {
        runCommand(adbPath, ["-s", serial, "shell", ...command], { stdio: "ignore" });
      } catch {
        failed = true;
      }
    }
    if (failed) throw new Error("Document QA file cleanup failed.");
  };
  try {
    for (const fixtureId of fixtureIds) {
      const fixture = resolveDocumentQaFixture(fixtureId);
      const extension = resolveDocumentQaStagedExtension(fixture);
      const remoteName = `pqa-${fixture.id}-${fixture.sha256.slice(0, 8)}${extension}`;
      const remotePath = `${directory}/${remoteName}`;
      // A failed transfer can leave a partial file.
      stagedPaths.push(remotePath);
      runCommand(adbPath, ["-s", serial, "push", fixture.absolutePath, remotePath], {
        stdio: "ignore",
        timeout: 30_000,
      });
      capture(adbPath, [
        "-s", serial, "shell", "am", "broadcast",
        "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
        "-d", `file://${remotePath}`,
      ], { allowFailure: true });
      stagedFixtures.push({ fixture, directoryName, remoteName });
    }
    return { stagedFixtures, marker, cleanup };
  } catch (error) {
    cleanup();
    throw new Error("Failed to stage one synthetic document QA fixture.", { cause: error });
  }
}

async function openFreshDocumentQaChat(ctx) {
  await goToHome(ctx);
  const adbPath = resolveAdbPath();
  const baselineThreadIds = readVisibleRecentConversationIds(adbPath, ctx.serial);
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "home-ready");
  await waitForModelWarmupToSettleIfPresent(adbPath, ctx.serial);
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "warmup-ready");
  await ctx.tapAnyText(NEW_CHAT_LABELS);
  await ctx.expectResourceId(CHAT_LIST_VIEWPORT_RESOURCE_ID, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
  const noModelNode = await findAnyNodeNow(adbPath, ctx.serial, NO_MODEL_STATE_LABELS, {
    visibleOnly: true,
  });
  if (noModelNode) {
    throw new ScenarioPreconditionFailureError(
      "Document QA requires a loaded local model before attaching fixtures."
    );
  }
  const menuButton = await waitForResourceId(adbPath, ctx.serial, ATTACH_MENU_BUTTON_RESOURCE_ID, {
    timeoutMs: 10_000,
    visibleOnly: true,
  });
  tapRequiredNode(adbPath, ctx.serial, menuButton, "document attachment menu");
  const documentButton = await waitForResourceId(
    adbPath,
    ctx.serial,
    ATTACH_DOCUMENT_BUTTON_RESOURCE_ID,
    { timeoutMs: 10_000, visibleOnly: true }
  );
  if (!documentButton.enabled || !documentButton.clickable) {
    throw new ScenarioPreconditionFailureError(
      "Document QA requires the document attachment action to be enabled."
    );
  }
  await ctx.pressBack();
  await waitForNoResourceId(adbPath, ctx.serial, "chat-attachment-menu-sheet", { timeoutMs: 5_000 });
  return baselineThreadIds;
}

async function attachStagedDocumentFixture(ctx, staged, index) {
  const adbPath = resolveAdbPath();
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "attachment-picker-start");
  const menuButton = await waitForResourceId(adbPath, ctx.serial, ATTACH_MENU_BUTTON_RESOURCE_ID, {
    timeoutMs: 10_000,
    visibleOnly: true,
  });
  tapRequiredNode(adbPath, ctx.serial, menuButton, "document attachment menu");
  const documentButton = await waitForResourceId(
    adbPath,
    ctx.serial,
    ATTACH_DOCUMENT_BUTTON_RESOURCE_ID,
    { timeoutMs: 10_000, visibleOnly: true }
  );
  tapRequiredNode(adbPath, ctx.serial, documentButton, "document attachment action");
  await selectDocumentPickerFile(adbPath, ctx.serial, staged.remoteName, staged.directoryName);
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "attachment-picker-selected");
  await waitForResourceId(adbPath, ctx.serial, `chat-qa-document-draft-count-${index + 1}`, {
    timeoutMs: 20_000,
    visibleOnly: true,
  });
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "attachment-count-confirmed");
  const readySnapshot = await waitForNoResourceId(adbPath, ctx.serial, CHAT_DOCUMENT_BUSY_RESOURCE_ID, {
    timeoutMs: 20_000,
  });
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "attachment-idle");
  const promptInput = findResourceIdInSnapshot(
    readySnapshot,
    CHAT_MESSAGE_INPUT_RESOURCE_ID,
    { visibleOnly: true }
  );
  if (!promptInput?.bounds) {
    throw new Error("Document QA attachment-ready snapshot has no prompt input bounds.");
  }
  const sendAction = findResourceIdInSnapshot(
    readySnapshot,
    CHAT_PRIMARY_SEND_RESOURCE_ID,
    { visibleOnly: true }
  );
  if (!sendAction?.bounds) {
    throw new Error("Document QA attachment-ready snapshot has no send action bounds.");
  }
  return {
    inputBounds: promptInput.bounds,
    sendBounds: sendAction.bounds,
    previousGenerationIds: visiblePreparedGenerationIds(readySnapshot),
  };
}

async function selectDocumentPickerFile(adbPath, serial, remoteName, directoryName) {
  await enterDocumentQaPickerDirectory(adbPath, serial, remoteName, { directoryName });
  const directFile = await findAnyNodeNow(adbPath, serial, [remoteName], { visibleOnly: true });
  if (!directFile) {
    let searchNode = null;
    for (const resourceId of DOCUMENT_PICKER_SEARCH_RESOURCE_IDS) {
      searchNode = findResourceIdInSnapshot(createUiSnapshot(adbPath, serial), resourceId, {
        visibleOnly: true,
      });
      if (searchNode) {
        break;
      }
    }
    if (!searchNode) {
      const searchMatch = await waitForAnyNode(
        adbPath,
        serial,
        DOCUMENT_PICKER_SEARCH_LABELS,
        { timeoutMs: 10_000, visibleOnly: true }
      );
      searchNode = searchMatch.node;
    }
    tapRequiredNode(adbPath, serial, searchNode, "document picker search");
    clearFocusedTextInput(adbPath, serial);
    runChecked(adbPath, [
      "-s", serial, "shell", "input", "text",
      escapeAdbInputText(resolveDocumentQaPickerSearchToken(remoteName)),
    ], { stdio: "ignore" });
  }

  const fileMatch = await waitForAnyNode(adbPath, serial, [remoteName], {
    timeoutMs: 20_000,
    visibleOnly: true,
  });
  tapRequiredNode(adbPath, serial, fileMatch.node, "synthetic document picker result");
  try {
    await waitForResourceId(adbPath, serial, CHAT_LIST_VIEWPORT_RESOURCE_ID, {
      timeoutMs: 8_000,
      visibleOnly: true,
    });
  } catch {
    const confirm = await waitForAnyNode(adbPath, serial, DOCUMENT_PICKER_CONFIRM_LABELS, {
      timeoutMs: 5_000,
      visibleOnly: true,
    });
    tapRequiredNode(adbPath, serial, confirm.node, "document picker confirmation");
    await waitForResourceId(adbPath, serial, CHAT_LIST_VIEWPORT_RESOURCE_ID, {
      timeoutMs: 10_000,
      visibleOnly: true,
    });
  }
}

async function enterDocumentQaPickerDirectory(adbPath, serial, remoteName, options = {}) {
  const { directoryName } = options;
  if (!/^PQA-[a-f0-9]{12}$/.test(directoryName)) throw new Error("Unknown document QA directory.");
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const wait = options.delayFn ?? delay;
  const tapNode = options.tapRequiredNode ?? tapRequiredNode;
  const runCommand = options.runCommand ?? runChecked;
  const waitForNode = options.waitForAnyNode ?? waitForAnyNode;
  const waitForTitleNode = options.waitForDocumentPickerTitleNode
    ?? waitForDocumentPickerTitleNode;
  const isQaDirectoryOpen = (snapshot) => snapshot.nodes.some((node) => (
    isResourceId(node, "breadcrumb_text")
    && node.text === directoryName
  ));
  let snapshot = createSnapshot(adbPath, serial);
  let qaDirectoryOpen = isQaDirectoryOpen(snapshot);

  if (
    qaDirectoryOpen
    && findAnyNodeInSnapshot(snapshot, [remoteName], { visibleOnly: true })
  ) {
    return;
  }

  if (findResourceIdInSnapshot(snapshot, "search_src_text", { visibleOnly: true })) {
    runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", "KEYCODE_BACK"], {
      stdio: "ignore",
    });
    await wait(500);
    snapshot = createSnapshot(adbPath, serial);
    qaDirectoryOpen = isQaDirectoryOpen(snapshot);
    if (
      qaDirectoryOpen
      && findAnyNodeInSnapshot(snapshot, [remoteName], { visibleOnly: true })
    ) {
      return;
    }
  }

  const visibleQaDirectory = qaDirectoryOpen
    ? null
    : findAnyNodeInSnapshot(
        snapshot,
        [directoryName],
        { visibleOnly: true }
      );
  if (visibleQaDirectory) {
    tapNode(adbPath, serial, visibleQaDirectory.node, "document QA picker directory");
  } else {
    const rootsMatch = await waitForNode(
      adbPath,
      serial,
      DOCUMENT_PICKER_SHOW_ROOTS_LABELS,
      { timeoutMs: 10_000, visibleOnly: true }
    );
    tapNode(adbPath, serial, rootsMatch.node, "document picker roots");
    const downloadMatch = await waitForTitleNode(
      adbPath,
      serial,
      DOCUMENT_PICKER_DOWNLOAD_LABELS,
      { timeoutMs: 10_000, visibleOnly: true }
    );
    tapNode(adbPath, serial, downloadMatch.node, "document picker Download root");
    const directoryMatch = await waitForTitleNode(
      adbPath,
      serial,
      [directoryName],
      { timeoutMs: 10_000, visibleOnly: true }
    );
    tapNode(adbPath, serial, directoryMatch.node, "document QA picker directory");
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < 10_000) {
    if (isQaDirectoryOpen(createSnapshot(adbPath, serial))) {
      return;
    }
    await wait(250);
  }
  throw new Error("DocumentsUI did not enter the synthetic document QA directory.");
}

async function waitForDocumentPickerTitleNode(adbPath, serial, labels, options = {}) {
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const wait = options.delayFn ?? delay;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = createSnapshot(adbPath, serial);
    const matches = snapshot.nodes.filter((node) => (
      isResourceId(node, "title")
      && labels.includes(node.text)
      && node.enabled !== false
      && Boolean(node.bounds)
    ));
    const node = pickBestNode(matches);
    if (node) {
      return { label: node.text, node };
    }
    await wait(250);
  }
  throw new Error("DocumentsUI did not expose the required navigation item.");
}

function resolveDocumentQaPickerSearchToken(remoteName) {
  const match = String(remoteName).match(/-([a-f0-9]{8})\.[a-z0-9]+$/u);
  if (!match) {
    throw new Error("Synthetic document picker names must end with a pinned SHA-256 prefix.");
  }
  return match[1];
}

async function restoreDocumentQaAppForCleanup(ctx, options = {}) {
  const resolveAdb = options.resolveAdbPath ?? resolveAdbPath;
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const isForeground = options.isAppForegroundSnapshot ?? isAppForegroundSnapshot;
  const wait = options.delayFn ?? delay;
  const maxBackAttempts = options.maxBackAttempts ?? 6;
  const adbPath = resolveAdb();
  for (let attempt = 0; attempt < maxBackAttempts; attempt += 1) {
    if (isForeground(createSnapshot(adbPath, ctx.serial))) {
      return;
    }
    await ctx.pressBack();
    await wait(350);
  }
  await ctx.ensureAppVisible();
}

async function runDocumentSuccessIteration(ctx, session, { promptSentinel }) {
  const adbPath = resolveAdbPath();
  const expectedSentinelIds = [...new Set(
    session.fixtures.flatMap((entry) => entry.fixture.sentinelIds)
  )].sort();
  const expected = {
    previousGenerationIds: session.promptControls.previousGenerationIds,
    attachmentCount: session.fixtures.length,
    sentinelIds: expectedSentinelIds,
  };
  const measured = await measureAndroidDocumentOperation(ctx, async () => {
    await sendDocumentPromptImmediately(
      ctx,
      buildDocumentQaRetrievalPrompt(promptSentinel, expectedSentinelIds),
      session.promptControls
    );
    const { match } = await waitForSnapshotMatch(
      adbPath, ctx.serial, { timeoutMs: 30_000, createSnapshot: createDocumentUiSnapshot },
      (snapshot) => matchesPreparedDocumentTurn(snapshot, expected)
    );
    if (!match) throw new Error("The new document turn did not expose complete preparation evidence.");
    return { sentinelIds: expectedSentinelIds };
  });
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "turn-confirmed");
  await stopDocumentGenerationIfActive(ctx);
  return {
    outcome: "success",
    elapsedMs: measured.elapsedMs,
    peakRssBytes: measured.peakRssBytes,
    uiProbeCount: measured.uiProbeCount,
    uiProbeMaxLatencyMs: measured.uiProbeMaxLatencyMs,
    sentinelIds: measured.value.sentinelIds,
  };
}

function summarizePocketAnydocSessionQaLog(logcat) {
  const summary = {
    prepareStart: 0,
    prepareOk: 0,
    prepareOther: 0,
    selectStart: 0,
    selectOk: 0,
    selectOther: 0,
  };
  const pattern = /\[PocketAnyDocQa\] stage=(prepare|select) code=([a-z0-9_]+)/gu;
  for (const match of String(logcat).matchAll(pattern)) {
    const [, stage, code] = match;
    const key = `${stage}${code === "start" ? "Start" : code === "ok" ? "Ok" : "Other"}`;
    summary[key] += 1;
  }
  return summary;
}

function hasExpectedPocketAnydocSessionReuse(summary) {
  return summary.prepareStart === 1
    && summary.prepareOk === 1
    && summary.prepareOther === 0
    && summary.selectStart === 2
    && summary.selectOk === 2
    && summary.selectOther === 0;
}

function readPocketAnydocSessionQaSummary(adbPath, serial, packageUid, logcatStartEpoch) {
  const logcat = runCapture(adbPath, [
    "-s",
    serial,
    "logcat",
    "-b",
    "all",
    `--uid=${packageUid}`,
    "-T",
    logcatStartEpoch,
    "-d",
    "-v",
    "brief",
  ]);
  return summarizePocketAnydocSessionQaLog(logcat);
}

async function waitForPocketAnydocSessionReuseEvidence(
  adbPath,
  serial,
  packageUid,
  logcatStartEpoch,
  options = {}
) {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const pollIntervalMs = options.pollIntervalMs ?? 250;
  const readSummary = options.readSummary ?? readPocketAnydocSessionQaSummary;
  const wait = options.delayFn ?? delay;
  const startedAt = Date.now();
  let summary = readSummary(adbPath, serial, packageUid, logcatStartEpoch);
  while (!hasExpectedPocketAnydocSessionReuse(summary) && Date.now() - startedAt < timeoutMs) {
    await wait(pollIntervalMs);
    summary = readSummary(adbPath, serial, packageUid, logcatStartEpoch);
  }
  if (!hasExpectedPocketAnydocSessionReuse(summary)) {
    throw new Error(
      "Document session reuse evidence did not contain exactly one prepare and two successful selections "
      + `(prepare=${summary.prepareStart}/${summary.prepareOk}/${summary.prepareOther}, `
      + `select=${summary.selectStart}/${summary.selectOk}/${summary.selectOther}).`
    );
  }
  return summary;
}

function visiblePreparedGenerationIds(snapshot) {
  return new Set(
    findResourcePrefixNodesInSnapshot(
      snapshot,
      CHAT_PREPARED_GENERATION_PREFIX,
      { visibleOnly: true }
    ).map((node) => normalizeAndroidResourceId(node.resourceId))
  );
}

async function inputFocusedTextForImmediateSend(adbPath, serial, value, options = {}) {
  const keyEventBatches = buildAdbKeyEventBatches(value);
  const focusInput = options.focusInput;
  if (typeof focusInput !== "function") {
    throw new Error("Immediate Android text send requires an explicit focused-input tap.");
  }
  const runCommand = options.runCommand ?? runChecked;
  const wait = options.delayFn ?? delay;
  const onProgress = options.onProgress ?? (() => undefined);

  await focusInput();
  onProgress("prompt-focused");
  await wait(options.focusSettleMs ?? 250);
  // Prime Android's focused-input path with a direct key event, then delete exactly that primer.
  // Document QA owns a fresh composer at attachment-ready/follow-up boundaries. Direct bounded
  // key-event batches avoid the hosted emulator's intermittent long `input text` IME stall.
  runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", "KEYCODE_X"], {
    timeout: ADB_COMMAND_TIMEOUT_MS,
  });
  await wait(options.primerSettleMs ?? 100);
  runCommand(adbPath, [
    "-s",
    serial,
    "shell",
    "input",
    "keyevent",
    "KEYCODE_DEL",
    "KEYCODE_DEL",
  ], {
    timeout: ADB_COMMAND_TIMEOUT_MS,
  });
  onProgress("prompt-primer-cleared");
  await wait(options.clearSettleMs ?? 100);
  for (const batch of keyEventBatches) {
    runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", ...batch], {
      timeout: ADB_COMMAND_TIMEOUT_MS,
    });
  }
  onProgress("prompt-injected");
  runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", "KEYCODE_BACK"], {
    timeout: ADB_COMMAND_TIMEOUT_MS,
  });
  onProgress("keyboard-dismissed");
  await wait(options.keyboardDismissSettleMs ?? 500);
}

async function waitForNewPreparedGenerationWithoutDocumentAttachment(
  adbPath,
  serial,
  previousGenerationIds,
  options = {}
) {
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    options,
    (candidate) => findResourcePrefixNodesInSnapshot(
      candidate,
      CHAT_PREPARED_GENERATION_PREFIX,
      { visibleOnly: true }
    ).find((node) => !previousGenerationIds.has(normalizeAndroidResourceId(node.resourceId))) ?? null
  );
  if (!match) {
    throw new Error("The document follow-up did not reach a new prepared generation.");
  }
  const duplicatedDocumentAttachment = findResourcePrefixNodesInSnapshot(
    snapshot,
    CHAT_PREPARED_ATTACHMENT_PREFIX,
    { visibleOnly: true }
  ).some((node) => normalizeAndroidResourceId(node.resourceId).includes("-document-"));
  if (duplicatedDocumentAttachment) {
    throw new Error("The document follow-up duplicated a persisted document attachment.");
  }
}

async function runDocumentSessionFollowUpIteration(ctx, session, { promptSentinel }) {
  if (session.fixtures.length !== 1) {
    throw new Error("Document session follow-up QA requires exactly one fixture.");
  }
  const adbPath = resolveAdbPath();
  const packageUid = resolveAndroidPackageUid(adbPath, ctx.serial, appPackageName);
  const logcatStartEpoch = readAndroidLogcatStartEpoch(adbPath, ctx.serial);
  const sentinelIds = [...new Set(session.fixtures[0].fixture.sentinelIds)].sort();
  const initial = await runDocumentSuccessIteration(ctx, session, { promptSentinel });
  const previousGenerationIds = visiblePreparedGenerationIds(createDocumentUiSnapshot(adbPath, ctx.serial));
  if (previousGenerationIds.size === 0) {
    throw new Error("The initial document turn did not expose prepared-generation evidence.");
  }

  const followUp = await measureAndroidDocumentOperation(ctx, async () => {
    await sendDocumentPromptImmediately(
      ctx,
      buildDocumentQaRetrievalPrompt(
        buildDocumentQaPromptSentinel("session", "followup"),
        sentinelIds
      )
    );
    await waitForNewPreparedGenerationWithoutDocumentAttachment(
      adbPath,
      ctx.serial,
      previousGenerationIds,
      { timeoutMs: 30_000, createSnapshot: createDocumentUiSnapshot }
    );
    return null;
  });
  await stopDocumentGenerationIfActive(ctx);
  const nativeSession = await waitForPocketAnydocSessionReuseEvidence(
    adbPath,
    ctx.serial,
    packageUid,
    logcatStartEpoch
  );
  return {
    sentinelIds,
    initial,
    followUp: {
      outcome: "success",
      elapsedMs: followUp.elapsedMs,
      peakRssBytes: followUp.peakRssBytes,
      uiProbeCount: followUp.uiProbeCount,
      uiProbeMaxLatencyMs: followUp.uiProbeMaxLatencyMs,
    },
    nativeSession,
  };
}

async function runDocumentErrorIteration(ctx, session, { promptSentinel }) {
  const expectedCodes = [...new Set(
    session.fixtures.map((entry) => entry.fixture.expectedErrorCode).filter(Boolean)
  )];
  if (expectedCodes.length !== 1) {
    throw new Error("Document error scenario must route exactly one expected error code.");
  }
  const expectedErrorCode = expectedCodes[0];
  if (!Object.hasOwn(DOCUMENT_ERROR_KEYS, expectedErrorCode)) {
    throw new Error("Document error scenario has no privacy-safe UI assertion.");
  }
  const adbPath = resolveAdbPath();
  const measured = await measureAndroidDocumentOperation(ctx, async () => {
    await sendDocumentPromptImmediately(ctx, promptSentinel, session.promptControls);
    const { match } = await waitForSnapshotMatch(
      adbPath, ctx.serial, { timeoutMs: 30_000, createSnapshot: createDocumentUiSnapshot },
      (snapshot) => resolveDocumentQaErrorConfirmation(snapshot, expectedErrorCode)
    );
    if (!match) throw new Error("The expected document failure dialog did not appear.");
    return expectedErrorCode;
  });
  const confirm = resolveDocumentQaErrorConfirmation(
    createDocumentUiSnapshot(adbPath, ctx.serial), expectedErrorCode
  );
  tapRequiredNode(adbPath, ctx.serial, confirm, "document error confirmation");
  await waitForResourceId(
    adbPath,
    ctx.serial,
    `chat-qa-document-draft-count-${session.fixtures.length}`,
    { timeoutMs: 10_000, visibleOnly: true }
  );
  return {
    outcome: "expected-error",
    errorCode: measured.value,
    elapsedMs: measured.elapsedMs,
    peakRssBytes: measured.peakRssBytes,
    uiProbeCount: measured.uiProbeCount,
    uiProbeMaxLatencyMs: measured.uiProbeMaxLatencyMs,
    sentinelIds: [],
  };
}

async function runDocumentRaceScenario(ctx, session, kind) {
  const adbPath = resolveAdbPath();
  const expectedSentinelIds = [...new Set(
    session.fixtures.flatMap((entry) => entry.fixture.sentinelIds)
  )].sort();
  const modelSelectorTapPoint = kind === "model-race"
    ? await resolveModelSelectorTapPoint(ctx)
    : null;
  const threadSwitchTapPoint = kind === "thread-race"
    ? resolveBottomTabTapPoint(adbPath, ctx.serial, HOME_TAB_LABELS)
    : null;
  const measured = await measureAndroidDocumentOperation(ctx, async () => {
    await armDocumentPreparationQaGate(ctx);
    recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "document-gate-armed");
    const sendActionBounds = await sendDocumentPromptImmediately(
      ctx,
      buildDocumentQaPromptSentinel(session.marker, kind),
      session.promptControls
    );
    await waitForActiveDocumentPreparationQaGate(adbPath, ctx.serial);
    recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "document-gate-active");
    if (kind === "stop-race") {
      // Reuse the primary action bounds immediately. Waiting for a full uiautomator dump can
      // take longer than these synthetic documents need to parse on a release-mode phone,
      // turning a stop-during-parse check into a stop-after-prompt-preparation check.
      tapBounds(adbPath, ctx.serial, sendActionBounds);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "stop-tapped");
      await waitForDocumentCancellationSettlement(adbPath, ctx.serial);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "cancel-settled");
    } else if (kind === "thread-race") {
      tapBottomTabImmediately(adbPath, ctx.serial, threadSwitchTapPoint);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "thread-switch-tapped");
      await ctx.expectResourceId(CHAT_LIST_VIEWPORT_RESOURCE_ID, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "navigation-blocked");
      tapBounds(adbPath, ctx.serial, sendActionBounds);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "stop-tapped");
      await waitForDocumentCancellationSettlement(adbPath, ctx.serial);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "cancel-settled");
    } else if (kind === "model-race") {
      tapBounds(adbPath, ctx.serial, modelSelectorTapPoint);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "model-selector-tapped");
      await delay(250);
      await waitForNoResourceId(adbPath, ctx.serial, CHAT_MODEL_SELECTOR_SHEET_RESOURCE_ID, {
        timeoutMs: 5_000,
      });
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "model-switch-blocked");
      tapBounds(adbPath, ctx.serial, sendActionBounds);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "stop-tapped");
      await waitForDocumentCancellationSettlement(adbPath, ctx.serial);
      recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "cancel-settled");
    } else {
      throw new Error(`Unsupported document race kind: ${kind}.`);
    }
    await assertDocumentSentinelsStayAbsent(adbPath, ctx.serial, expectedSentinelIds);
    recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "stale-window-cleared");
    return null;
  });
  return {
    outcome: "cancelled",
    elapsedMs: measured.elapsedMs,
    peakRssBytes: measured.peakRssBytes,
    uiProbeCount: measured.uiProbeCount,
    uiProbeMaxLatencyMs: measured.uiProbeMaxLatencyMs,
  };
}

async function armDocumentPreparationQaGate(ctx) {
  const adbPath = resolveAdbPath();
  const armAction = await waitForResourceId(
    adbPath,
    ctx.serial,
    CHAT_QA_ARM_DOCUMENT_PREPARATION_RESOURCE_ID,
    { timeoutMs: 5_000, visibleOnly: true }
  );
  tapRequiredNode(adbPath, ctx.serial, armAction, "document preparation QA gate action");
  await waitForResourceId(
    adbPath,
    ctx.serial,
    CHAT_QA_DOCUMENT_PREPARATION_ARMED_RESOURCE_ID,
    { timeoutMs: 5_000, visibleOnly: true }
  );
}

async function waitForActiveDocumentPreparationQaGate(adbPath, serial) {
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    { timeoutMs: 10_000 },
    (candidate) => findResourcePrefixNodesInSnapshot(
      candidate,
      CHAT_QA_DOCUMENT_PREPARATION_GATE_PREFIX,
      { visibleOnly: true }
    )[0] ?? null
  );
  if (!match) {
    throw new Error(withUiSnapshotSummary(
      snapshot,
      "Document preparation QA gate did not activate."
    ));
  }
}

async function sendDocumentPromptImmediately(ctx, promptSentinel, capturedControls = null) {
  const adbPath = resolveAdbPath();
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "prompt-focus-start");
  let controls = capturedControls;
  if (!controls) {
    const snapshot = createUiSnapshot(adbPath, ctx.serial);
    const input = findResourceIdInSnapshot(snapshot, CHAT_MESSAGE_INPUT_RESOURCE_ID, {
      visibleOnly: true,
    });
    const send = findResourceIdInSnapshot(snapshot, CHAT_PRIMARY_SEND_RESOURCE_ID, {
      visibleOnly: true,
    });
    if (!input?.bounds || !send?.bounds) {
      throw new Error("Document QA prompt controls have no stable tap bounds.");
    }
    controls = { inputBounds: input.bounds, sendBounds: send.bounds };
  }
  await inputFocusedTextForImmediateSend(adbPath, ctx.serial, promptSentinel, {
    focusInput: () => tapBounds(adbPath, ctx.serial, controls.inputBounds),
    onProgress: (stage) => recordDocumentQaHostCheckpoint(adbPath, ctx.serial, stage),
  });
  tapBounds(adbPath, ctx.serial, controls.sendBounds);
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "send-tapped");
  return controls.sendBounds;
}

async function stopDocumentGenerationIfActive(ctx) {
  const adbPath = resolveAdbPath();
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "stop-check");
  const { match } = await waitForSnapshotMatch(
    adbPath, ctx.serial, { timeoutMs: 10_000, createSnapshot: createDocumentUiSnapshot },
    (snapshot) => findResourceIdInSnapshot(snapshot, CHAT_PRIMARY_STOP_RESOURCE_ID, { visibleOnly: true })
      ?? findSettledDocumentCancellationSendAction(snapshot)
  );
  if (!match) throw new Error("Document QA could not confirm the generation controls.");
  if (isResourceId(match, CHAT_PRIMARY_SEND_RESOURCE_ID)) return;
  tapRequiredNode(adbPath, ctx.serial, match, "post-evidence generation stop action");
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "stop-tapped");
  await waitForDocumentCancellationSettlement(adbPath, ctx.serial);
  recordDocumentQaHostCheckpoint(adbPath, ctx.serial, "cancel-settled");
}

async function waitForDocumentCancellationSettlement(adbPath, serial) {
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    { timeoutMs: 30_000, createSnapshot: createDocumentUiSnapshot },
    findSettledDocumentCancellationSendAction
  );
  if (!match) {
    throw new Error(withUiSnapshotSummary(snapshot, "Document cancellation did not settle."));
  }
}

function findSettledDocumentCancellationSendAction(snapshot) {
  const sendRestored = findResourceIdInSnapshot(snapshot, CHAT_PRIMARY_SEND_RESOURCE_ID, {
    visibleOnly: true,
  });
  const inputRestored = findResourceIdInSnapshot(snapshot, CHAT_MESSAGE_INPUT_RESOURCE_ID, {
    visibleOnly: true,
  });
  const busy = findResourceIdInSnapshot(snapshot, CHAT_DOCUMENT_BUSY_RESOURCE_ID, {
    visibleOnly: true,
  });
  return sendRestored && inputRestored?.enabled && !busy ? sendRestored : null;
}

function resolveDocumentQaErrorConfirmation(snapshot, code) {
  if (!Object.hasOwn(DOCUMENT_ERROR_KEYS, code)) return null;
  const visible = { visibleOnly: true };
  const message = findResourceIdInSnapshot(snapshot, "android:id/message", visible);
  const confirm = findResourceIdInSnapshot(snapshot, ANDROID_DIALOG_POSITIVE_BUTTON_RESOURCE_ID, visible);
  if (message?.packageName !== appPackageName || confirm?.packageName !== appPackageName
    || !confirm.enabled || !confirm.clickable || !["ok", "ок"].includes(normalizeUiLabel(confirm.text))) {
    return null;
  }
  // Each error fixture sends one document. Match both parts of its alert in the same
  // language, without accepting a phrase from the chat or recording the filename.
  const body = normalizeUiLabel(message.text);
  const matches = ANDROID_UI_LOCALES.some((locale) => {
    const heading = normalizeUiLabel(locale.chat.attachments.documentPartialFailure);
    const reason = normalizeUiLabel(locale.common.errors[DOCUMENT_ERROR_KEYS[code]]);
    return heading && reason && body.startsWith(heading + " ") && body.endsWith(": " + reason);
  });
  return matches ? confirm : null;
}

async function resolveModelSelectorTapPoint(ctx) {
  const adbPath = resolveAdbPath();
  const selector = await waitForResourceId(adbPath, ctx.serial, CHAT_MODEL_SELECTOR_RESOURCE_ID, {
    timeoutMs: 5_000,
    visibleOnly: true,
  });
  if (!selector.bounds) {
    throw new ScenarioPreconditionFailureError(
      "Document model-switch QA requires a visible model selector tap target."
    );
  }
  return selector.bounds;
}

function matchesPreparedDocumentTurn(snapshot, { previousGenerationIds, attachmentCount, sentinelIds }) {
  // Adjacent fixtures can share sentinels. Require one new generation and
  // all its attachment markers in the same observation.
  const visible = { visibleOnly: true };
  const nodes = findResourcePrefixNodesInSnapshot(snapshot, "chat-prepared-", visible)
    .filter((node) => node.packageName === appPackageName);
  const ids = nodes.map((node) => normalizeAndroidResourceId(node.resourceId));
  const generations = ids.filter((id) => id.startsWith(CHAT_PREPARED_GENERATION_PREFIX));
  if (generations.length !== 1 || previousGenerationIds.has(generations[0])) return false;
  const documents = ids.filter((id) => id.startsWith(CHAT_PREPARED_ATTACHMENT_PREFIX)
    && id.includes("-document-"));
  return documents.length === attachmentCount && new Set(documents).size === attachmentCount
    && documents.every((id) => {
      const assistantId = id.slice(CHAT_PREPARED_ATTACHMENT_PREFIX.length, id.indexOf("-document-"));
      return assistantId && generations[0].endsWith(`-${assistantId}`);
    })
    && sentinelIds.every((id) => ids.includes(`chat-prepared-document-sentinel-${id}`));
}

async function assertDocumentSentinelsStayAbsent(adbPath, serial, sentinelIds, options = {}) {
  const durationMs = options.durationMs ?? DOCUMENT_RACE_POST_CANCEL_HORIZON_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DOCUMENT_RACE_SENTINEL_POLL_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const createSnapshot = options.createSnapshot ?? createDocumentUiSnapshot;
  const wait = options.delayFn ?? delay;
  const reportFailure = options.reportFailure ?? ((reason) => {
    log(`Document QA stale-window failure: ${reason}.`);
  });
  const startedAt = now();
  while (true) {
    let snapshot;
    try {
      snapshot = createSnapshot(adbPath, serial);
    } catch (error) {
      reportFailure('ui_hierarchy_unavailable');
      throw error;
    }
    for (const sentinelId of sentinelIds) {
      if (findResourceIdInSnapshot(
        snapshot,
        `chat-prepared-document-sentinel-${sentinelId}`,
        { visibleOnly: true }
      )) {
        reportFailure('stale_sentinel_detected');
        throw new Error("A stale document prompt sentinel reached a replacement chat context.");
      }
    }
    const panelVisible = findResourcePrefixNodesInSnapshot(
      snapshot, "chat-qa-document-draft-count-", { visibleOnly: true }
    ).some((node) => node.packageName === appPackageName
      && /^chat-qa-document-draft-count-\d+$/.test(normalizeAndroidResourceId(node.resourceId)));
    if (!panelVisible) {
      reportFailure("evidence_surface_unavailable");
      throw new Error("Document QA panel is no longer visible.");
    }
    const elapsedMs = Math.max(0, now() - startedAt);
    if (elapsedMs >= durationMs) {
      return;
    }
    await wait(Math.min(pollIntervalMs, durationMs - elapsedMs));
  }
}

function resolveBottomTabTapPoint(adbPath, serial, labels) {
  const snapshot = createUiSnapshot(adbPath, serial);
  const match = findBottomTabNodeInSnapshot(snapshot, labels);
  if (!match?.node) {
    throw new Error("Document race could not find the requested bottom tab.");
  }
  return getBottomTabTapPoint(match.node);
}

function tapBottomTabImmediately(adbPath, serial, tapPoint) {
  runChecked(adbPath, [
    "-s", serial, "shell", "input", "tap", `${tapPoint.centerX}`, `${tapPoint.centerY}`,
  ], { stdio: "ignore" });
}

function tapRequiredNode(adbPath, serial, node, description) {
  if (!node?.bounds) {
    throw new Error(`The ${description} has no tap bounds.`);
  }
  tapBounds(adbPath, serial, node.bounds);
}

async function measureAndroidDocumentOperation(ctx, operation) {
  const sampler = startAndroidDocumentSampler(resolveAdbPath(), ctx.serial);
  const startedAt = Date.now();
  try {
    const value = await operation();
    const samples = await sampler.stop();
    if (samples.peakRssBytes <= 0 || samples.uiProbeCount < 1) {
      throw new Error("Document benchmark could not collect bounded RSS and UI responsiveness evidence.");
    }
    return { value, elapsedMs: Date.now() - startedAt, ...samples };
  } catch (error) {
    await sampler.stop();
    throw error;
  }
}

function startAndroidDocumentSampler(adbPath, serial) {
  let active = true;
  let stopped = false;
  let peakRssBytes = 0;
  let uiProbeCount = 0;
  let uiProbeMaxLatencyMs = 0;
  const loop = (async () => {
    while (active) {
      const rssBytes = readAndroidProcessRssBytes(adbPath, serial);
      peakRssBytes = Math.max(peakRssBytes, rssBytes || 0);
      const probeStartedAt = Date.now();
      try {
        const snapshot = createDocumentUiSnapshot(adbPath, serial);
        if (snapshot.nodes.length > 0) {
          uiProbeCount += 1;
          uiProbeMaxLatencyMs = Math.max(uiProbeMaxLatencyMs, Date.now() - probeStartedAt);
        }
      } catch {
        // A transient probe failure is recorded by the missing-success count, never with UI text.
      }
      if (active) {
        await delay(250);
      }
    }
  })();
  return {
    stop: async () => {
      if (!stopped) {
        stopped = true;
        active = false;
        await loop;
      }
      return { peakRssBytes, uiProbeCount, uiProbeMaxLatencyMs };
    },
  };
}

function readAndroidProcessRssBytes(adbPath, serial, run = runCapture) {
  const output = run(adbPath, [
    "-s", serial, "shell", "dumpsys", "meminfo", "--local", appPackageName,
  ], { allowFailure: true, maxBuffer: 2 * 1024 * 1024 });
  const match = String(output).match(/TOTAL RSS:\s*([\d,]+)\s*(?:K?B)?/iu);
  if (!match) {
    return null;
  }
  const kibibytes = Number.parseInt(match[1].replace(/,/gu, ""), 10);
  return Number.isSafeInteger(kibibytes) && kibibytes > 0 ? kibibytes * 1024 : null;
}

function resolveDocumentQaDeleteTarget(snapshot, baselineThreadIds, marker) {
  if (!Array.isArray(baselineThreadIds) || !/^[a-f0-9]{12}$/.test(marker)) return null;
  // The home screen shows only a few recent chats. A row appearing after a scroll
  // or refresh is not proof that this scenario created it.
  const prefix = "recent-conversation-";
  const rows = findResourcePrefixNodesInSnapshot(snapshot, prefix, { visibleOnly: true })
    .filter((row) => row.packageName === appPackageName
      && normalizeUiLabel(row.contentDesc).startsWith(`pqa ${marker} `));
  if (!rows.length) return null;
  const threadId = normalizeAndroidResourceId(rows[0].resourceId).slice(prefix.length);
  const title = normalizeUiLabel(rows[0].contentDesc);
  const button = findResourceIdInSnapshot(snapshot, `delete-conversation-${threadId}`, {
    visibleOnly: true,
  });
  if (rows.length !== 1 || !threadId || baselineThreadIds.includes(threadId)
    || button?.packageName !== appPackageName || !button.enabled || !button.clickable
    || !normalizeUiLabel(button.contentDesc).endsWith(` ${title}`)) {
    throw new Error("Unable to confirm document QA chat ownership.");
  }
  return { threadId, title, button };
}

function resolveDocumentQaDeleteConfirmation(snapshot, title) {
  const visible = { visibleOnly: true };
  const message = findResourceIdInSnapshot(snapshot, "android:id/message", visible);
  const confirm = findResourceIdInSnapshot(snapshot, ANDROID_DIALOG_POSITIVE_BUTTON_RESOURCE_ID, visible);
  if (message?.packageName !== appPackageName || !normalizeUiLabel(message.text).includes(`"${title}"`)
    || confirm?.packageName !== appPackageName || !confirm.enabled || !confirm.clickable
    || !DELETE_LABELS.some((label) => normalizeUiLabel(confirm.text) === normalizeUiLabel(label))) {
    throw new Error("Unable to confirm document QA dialog ownership.");
  }
  return confirm;
}

async function cleanupDocumentQaThreads(ctx, baselineThreadIds, marker) {
  await goToHome(ctx);
  const adbPath = resolveAdbPath();
  const target = resolveDocumentQaDeleteTarget(
    createUiSnapshot(adbPath, ctx.serial), baselineThreadIds, marker
  );
  if (!target) return;
  tapRequiredNode(adbPath, ctx.serial, target.button, "document QA chat deletion");
  const { snapshot } = await waitForSnapshotMatch(adbPath, ctx.serial, { timeoutMs: 5_000 }, (current) =>
    findResourceIdInSnapshot(current, ANDROID_DIALOG_POSITIVE_BUTTON_RESOURCE_ID, { visibleOnly: true })
  );
  const confirm = resolveDocumentQaDeleteConfirmation(snapshot, target.title);
  tapRequiredNode(adbPath, ctx.serial, confirm, "document QA deletion confirmation");
  await assertRecentConversationAbsent(ctx, target.threadId);
  log("Removed the current document QA chat.");
}

function omitBenchmarkWarmup(iteration) {
  const { warmup: _warmup, iteration: _iteration, ...rest } = iteration;
  return rest;
}

function buildBranchRegenerationScenarios() {
  const state = {
    initialized: false,
    threadId: null,
    sentinelThreadId: null,
    audioSupported: false,
    targets: null,
    trailingModelSwitchId: null,
    stableMainAssistantId: null,
    forceStoppedBeforeAssistantId: null,
    partialAssistantId: null,
    successfulAssistantId: null,
  };
  const scenario = (step, id, description, run, expectedJsSurface = "foreground") => ({
    id,
    step,
    tier: "critical",
    description,
    captureFullEvidence: true,
    requiresCurrentHeadProvenance: true,
    expectedJsSurface,
    run,
  });

  return [
    scenario(
      1,
      BRANCH_REGENERATION_SCENARIOS[0],
      "Validate the prepared branch-regeneration conversation, sentinel conversation, and loaded model.",
      async (ctx) => {
        const adbPath = resolveAdbPath();
        await goToHome(ctx);
        await waitForModelWarmupToSettleIfPresent(adbPath, ctx.serial);
        const recentThreadIds = readVisibleRecentConversationIds(adbPath, ctx.serial);
        if (recentThreadIds.length < 2) {
          throw new ScenarioPreconditionFailureError(
            "Branch-regeneration requires two prepared recent conversations: the fixture conversation and a clear-history sentinel."
          );
        }

        state.threadId = recentThreadIds[0];
        state.sentinelThreadId = recentThreadIds[1];
        await openConversationByThreadId(ctx, state.threadId);
        assertLoadedChatPrecondition(adbPath, ctx.serial);

        const topology = await scanConversationTopology(ctx);
        state.audioSupported = await detectAudioAttachmentSupport(ctx);
        const fixture = resolveBranchFixture(topology, {
          audioSupported: state.audioSupported,
        });
        state.targets = fixture.targets;
        state.trailingModelSwitchId = fixture.trailingModelSwitchId;
        state.stableMainAssistantId = fixture.targets.main.assistantId;
        state.initialized = true;

        return {
          details: {
            fixtureThreadId: state.threadId,
            sentinelThreadId: state.sentinelThreadId,
            audioSupported: state.audioSupported,
            orderedMessageCount: topology.order.length,
            targetIds: Object.fromEntries(
              Object.entries(state.targets)
                .filter(([, target]) => Boolean(target))
                .map(([kind, target]) => [kind, {
                  userId: target.userId,
                  assistantId: target.assistantId,
                }])
            ),
            trailingModelSwitchId: state.trailingModelSwitchId,
          },
        };
      }
    ),
    scenario(
      2,
      BRANCH_REGENERATION_SCENARIOS[1],
      "Confirm that the prepared main turn ends in a completed assistant response followed by a model-switch marker.",
      async (ctx) => {
        requireBranchFixtureState(state, 2);
        await ensureBranchThreadOpen(ctx, state.threadId);
        const topology = await scanConversationTopology(ctx);
        assertTrailingModelSwitchTopology(topology, state.targets.main, state.trailingModelSwitchId);
        return {
          details: {
            mainUserId: state.targets.main.userId,
            stableAssistantId: state.stableMainAssistantId,
            trailingModelSwitchId: state.trailingModelSwitchId,
          },
        };
      }
    ),
    scenario(
      3,
      BRANCH_REGENERATION_SCENARIOS[2],
      "Start main-turn regeneration and force-stop the app before the first generated output.",
      async (ctx) => {
        requireBranchFixtureState(state, 3);
        await ensureBranchThreadOpen(ctx, state.threadId);
        const beforeTopology = await scanConversationTopology(ctx);
        const baseline = createBranchRegenerationBaseline(
          beforeTopology,
          state.targets.main.userId
        );
        await armAndroidQaGenerationGate(ctx, "before-first-output");
        await startBranchRegeneration(ctx, state.targets.main);
        const interruption = await interruptObservedBranchGeneration(ctx, {
          baselineAssistantIds: baseline.assistantIds,
          evidenceLabel: "force-stopped-before-first-output",
          mode: "force-stop",
          phase: "before-first-output",
        });
        state.forceStoppedBeforeAssistantId = interruption.assistantId;
        ctx.captureCheckpoint("force-stopped-before-first-token", { expectedJsSurface: "stopped" });
        return {
          details: {
            stableAssistantId: state.stableMainAssistantId,
            interruptedAssistantId: interruption.assistantId,
            interruptionEvidence: interruption,
          },
        };
      },
      "stopped"
    ),
    scenario(
      4,
      BRANCH_REGENERATION_SCENARIOS[3],
      "Relaunch after the pre-token force-stop and verify the original assistant branch remains intact.",
      async (ctx) => {
        requireBranchFixtureState(state, 4);
        await relaunchScenarioAppAndOpenThread(ctx, state.threadId);
        const topology = await scanConversationTopology(ctx);
        assertTrailingModelSwitchTopology(topology, state.targets.main, state.trailingModelSwitchId);
        assertAssistantState(topology, state.stableMainAssistantId, "complete");
        assertMessageIdAbsent(topology, state.forceStoppedBeforeAssistantId);
        assertNoDuplicateMessageIds(topology);
        return {
          details: {
            restoredAssistantId: state.stableMainAssistantId,
            restoredModelSwitchId: state.trailingModelSwitchId,
          },
        };
      }
    ),
    scenario(
      5,
      BRANCH_REGENERATION_SCENARIOS[4],
      "Start main-turn regeneration, persist real partial output, and force-stop the app.",
      async (ctx) => {
        requireBranchFixtureState(state, 5);
        await ensureBranchThreadOpen(ctx, state.threadId);
        const beforeTopology = await scanConversationTopology(ctx);
        const baseline = createBranchRegenerationBaseline(
          beforeTopology,
          state.targets.main.userId
        );
        await armAndroidQaGenerationGate(ctx, "after-first-durable-output");
        await startBranchRegeneration(ctx, state.targets.main);
        const partial = await interruptObservedBranchGeneration(ctx, {
          baselineAssistantIds: baseline.assistantIds,
          evidenceLabel: "force-stopped-after-first-durable-output",
          mode: "force-stop",
          phase: "after-first-durable-output",
        });
        state.partialAssistantId = partial.assistantId;
        ctx.captureCheckpoint("force-stopped-after-partial", { expectedJsSurface: "stopped" });
        return {
          details: {
            partialAssistantId: state.partialAssistantId,
            partialSurface: partial.surface,
          },
        };
      },
      "stopped"
    ),
    scenario(
      6,
      BRANCH_REGENERATION_SCENARIOS[5],
      "Relaunch after partial output and verify one stopped replacement branch without duplicates.",
      async (ctx) => {
        requireBranchFixtureState(state, 6);
        if (!state.partialAssistantId) {
          throw new ScenarioPreconditionFailureError("Step 6 requires the partial assistant id recorded by step 5.");
        }
        await relaunchScenarioAppAndOpenThread(ctx, state.threadId);
        await waitForExactAssistantState(ctx, state.partialAssistantId, "stopped");
        const topology = await scanConversationTopology(ctx);
        assertAssistantState(topology, state.partialAssistantId, "stopped");
        assertMessageIdAbsent(topology, state.stableMainAssistantId);
        assertMessageIdAbsent(topology, state.trailingModelSwitchId);
        assertNoDuplicateMessageIds(topology);
        await ctx.expectResourceId("chat-stopped-banner", { timeoutMs: 10_000 });
        return {
          details: {
            stoppedAssistantId: state.partialAssistantId,
            duplicateCount: 0,
          },
        };
      }
    ),
    scenario(
      7,
      BRANCH_REGENERATION_SCENARIOS[6],
      "Complete main-turn branch regeneration and verify the stopped branch is replaced atomically.",
      async (ctx) => {
        requireBranchFixtureState(state, 7);
        await ensureBranchThreadOpen(ctx, state.threadId);
        const completed = await completeBranchRegeneration(ctx, state.targets.main);
        state.successfulAssistantId = completed.assistantId;
        const topology = completed.topology;
        assertAssistantState(topology, state.successfulAssistantId, "complete");
        assertMessageIdAbsent(topology, state.partialAssistantId);
        assertNoDuplicateMessageIds(topology);
        return {
          details: {
            completedAssistantId: state.successfulAssistantId,
          },
        };
      }
    ),
    scenario(
      8,
      BRANCH_REGENERATION_SCENARIOS[7],
      "Stop main-turn regeneration before output and verify the completed branch remains authoritative.",
      async (ctx) => {
        requireBranchFixtureState(state, 8);
        if (!state.successfulAssistantId) {
          throw new ScenarioPreconditionFailureError("Step 8 requires the successful assistant id recorded by step 7.");
        }
        await ensureBranchThreadOpen(ctx, state.threadId);
        const beforeTopology = await scanConversationTopology(ctx);
        const baseline = createBranchRegenerationBaseline(
          beforeTopology,
          state.targets.main.userId
        );
        await armAndroidQaGenerationGate(ctx, "before-first-output");
        await startBranchRegeneration(ctx, state.targets.main);
        const interruption = await interruptObservedBranchGeneration(ctx, {
          baselineAssistantIds: baseline.assistantIds,
          evidenceLabel: "stopped-before-first-output",
          mode: "tap-stop",
          phase: "before-first-output",
        });
        await waitForRegenerationModeToClose(ctx);
        const topology = await scanConversationTopology(ctx);
        assertAssistantState(topology, state.successfulAssistantId, "complete");
        assertMessageIdAbsent(topology, interruption.assistantId);
        assertNoDuplicateMessageIds(topology);
        return {
          details: {
            preservedAssistantId: state.successfulAssistantId,
            interruptionEvidence: interruption,
          },
        };
      }
    ),
    scenario(
      9,
      BRANCH_REGENERATION_SCENARIOS[8],
      "Stop main-turn regeneration after partial output and verify one stopped replacement branch.",
      async (ctx) => {
        requireBranchFixtureState(state, 9);
        await ensureBranchThreadOpen(ctx, state.threadId);
        const beforeTopology = await scanConversationTopology(ctx);
        const baseline = createBranchRegenerationBaseline(
          beforeTopology,
          state.targets.main.userId
        );
        await armAndroidQaGenerationGate(ctx, "after-first-durable-output");
        await startBranchRegeneration(ctx, state.targets.main);
        const partial = await interruptObservedBranchGeneration(ctx, {
          baselineAssistantIds: baseline.assistantIds,
          evidenceLabel: "stopped-after-first-durable-output",
          mode: "tap-stop",
          phase: "after-first-durable-output",
        });
        await waitForExactAssistantState(ctx, partial.assistantId, "stopped");
        const topology = await scanConversationTopology(ctx);
        assertAssistantState(topology, partial.assistantId, "stopped");
        assertMessageIdAbsent(topology, state.successfulAssistantId);
        assertNoDuplicateMessageIds(topology);
        return {
          details: {
            stoppedAssistantId: partial.assistantId,
          },
        };
      }
    ),
    scenario(
      10,
      BRANCH_REGENERATION_SCENARIOS[9],
      "Regenerate the reasoning turn and verify stale reasoning from the replaced assistant is authoritatively removed.",
      async (ctx) => {
        requireBranchFixtureState(state, 10);
        await ensureBranchThreadOpen(ctx, state.threadId);
        const reasoningConfiguration = await disableReasoningForAuthoritativeClear(ctx);
        const completed = await completeBranchRegeneration(ctx, state.targets.reasoning);
        const settledThoughtClear = assertAuthoritativeThoughtClear({
          beforeTopology: completed.beforeTopology,
          topology: completed.topology,
          baseline: completed.baseline,
          replacementAssistantId: completed.assistantId,
        });
        assertNoDuplicateMessageIds(completed.topology);

        await relaunchScenarioAppAndOpenThread(ctx, state.threadId);
        const rehydratedTopology = await scanConversationTopology(ctx);
        const rehydratedThoughtClear = assertAuthoritativeThoughtClear({
          beforeTopology: completed.beforeTopology,
          topology: rehydratedTopology,
          baseline: completed.baseline,
          replacementAssistantId: completed.assistantId,
        });
        assertNoDuplicateMessageIds(rehydratedTopology);
        return {
          details: {
            replacedReasoningAssistantId: completed.baseline.previousAssistantId,
            authoritativeAssistantId: completed.assistantId,
            reasoningConfiguration,
            staleThoughtResourceRemoved: rehydratedThoughtClear.replacedThoughtAbsent,
            authoritativeThoughtCleared: settledThoughtClear.replacementThoughtAbsent,
            rehydratedThoughtClearVerified: rehydratedThoughtClear.replacementThoughtAbsent,
          },
        };
      }
    ),
    scenario(
      11,
      BRANCH_REGENERATION_SCENARIOS[10],
      "Regenerate the prepared image-attached turn and verify attachment identity survives branch replacement.",
      async (ctx) => {
        requireBranchFixtureState(state, 11);
        await ensureBranchThreadOpen(ctx, state.threadId);
        const completed = await completeBranchRegeneration(ctx, state.targets.image);
        const topology = completed.topology;
        assertTargetAttachment(topology, state.targets.image, "image");
        assertAssistantState(topology, completed.assistantId, "complete");
        const preparedAttachmentIds = assertPreparedAttachmentGenerationEvidence(
          createUiSnapshot(resolveAdbPath(), ctx.serial),
          state.targets.image,
          completed.assistantId,
          "image"
        );
        return {
          details: {
            userId: state.targets.image.userId,
            completedAssistantId: completed.assistantId,
            attachmentKind: "image",
            preparedAttachmentIds,
          },
        };
      }
    ),
    scenario(
      12,
      BRANCH_REGENERATION_SCENARIOS[11],
      "Regenerate the prepared document-attached turn and verify attachment identity survives branch replacement.",
      async (ctx) => {
        requireBranchFixtureState(state, 12);
        await ensureBranchThreadOpen(ctx, state.threadId);
        const completed = await completeBranchRegeneration(ctx, state.targets.document);
        const topology = completed.topology;
        assertTargetAttachment(topology, state.targets.document, "document");
        assertAssistantState(topology, completed.assistantId, "complete");
        const preparedAttachmentIds = assertPreparedAttachmentGenerationEvidence(
          createUiSnapshot(resolveAdbPath(), ctx.serial),
          state.targets.document,
          completed.assistantId,
          "document"
        );
        return {
          details: {
            userId: state.targets.document.userId,
            completedAssistantId: completed.assistantId,
            attachmentKind: "document",
            preparedAttachmentIds,
          },
        };
      }
    ),
    scenario(
      13,
      BRANCH_REGENERATION_SCENARIOS[12],
      "Regenerate the prepared audio-attached turn when the installed runtime exposes audio attachments.",
      async (ctx) => {
        requireBranchFixtureState(state, 13);
        if (!state.audioSupported) {
          return {
            status: "not_applicable",
            reason: "The installed runtime does not expose the audio attachment action.",
            details: {
              audioSupported: false,
              verifiedBy: "chat-attach-audio-button absence",
            },
          };
        }
        if (!state.targets.audio) {
          throw new ScenarioPreconditionFailureError(
            "Audio is supported, but the prepared conversation has no audio-attached regeneration turn."
          );
        }
        await ensureBranchThreadOpen(ctx, state.threadId);
        const completed = await completeBranchRegeneration(ctx, state.targets.audio);
        const topology = completed.topology;
        assertTargetAttachment(topology, state.targets.audio, "audio");
        assertAssistantState(topology, completed.assistantId, "complete");
        const preparedAttachmentIds = assertPreparedAttachmentGenerationEvidence(
          createUiSnapshot(resolveAdbPath(), ctx.serial),
          state.targets.audio,
          completed.assistantId,
          "audio"
        );
        return {
          details: {
            audioSupported: true,
            userId: state.targets.audio.userId,
            completedAssistantId: completed.assistantId,
            preparedAttachmentIds,
          },
        };
      }
    ),
    scenario(
      14,
      BRANCH_REGENERATION_SCENARIOS[13],
      "Delete the final fixture conversation through the user-facing conversation control.",
      async (ctx) => {
        requireBranchFixtureState(state, 14);
        await goToHome(ctx);
        await tapConversationDelete(ctx, state.threadId);
        await assertRecentConversationAbsent(ctx, state.threadId);
        return {
          details: {
            deletedThreadId: state.threadId,
          },
        };
      }
    ),
    scenario(
      15,
      BRANCH_REGENERATION_SCENARIOS[14],
      "Clear chat history through Storage Manager, relaunch, and verify the sentinel conversation stays deleted.",
      async (ctx) => {
        requireBranchFixtureState(state, 15);
        await goToSettings(ctx);
        await scrollToAnyText(ctx, STORAGE_MANAGER_LABELS, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });
        await ctx.tapAnyText(STORAGE_MANAGER_LABELS);
        await ctx.expectAnyText(STORAGE_MANAGER_LABELS, { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS });
        await tapVisibleResource(ctx, STORAGE_CLEAR_CHAT_RESOURCE_ID, {
          allowScroll: true,
        });
        await confirmAndroidDialog(ctx);
        await delay(1_000);
        forceStopScenarioApp(resolveAdbPath(), ctx.serial);
        ctx.captureCheckpoint("history-cleared-force-stop", { expectedJsSurface: "stopped" });
        await relaunchScenarioApp(ctx);
        await goToHome(ctx);
        const remainingThreadIds = readVisibleRecentConversationIds(resolveAdbPath(), ctx.serial);
        if (remainingThreadIds.length > 0) {
          throw new Error(
            `Conversation history still contains ${remainingThreadIds.length} visible thread(s) after clear and relaunch.`
          );
        }
        return {
          details: {
            deletedFixtureThreadId: state.threadId,
            deletedSentinelThreadId: state.sentinelThreadId,
            remainingVisibleConversationCount: remainingThreadIds.length,
          },
        };
      }
    ),
  ];
}

function requireBranchFixtureState(state, step) {
  if (!state.initialized || !state.threadId || !state.sentinelThreadId || !state.targets) {
    throw new ScenarioPreconditionFailureError(
      `Branch-regeneration step ${step} requires the ordered pack to start successfully at step 1.`
    );
  }
}

const INFERENCE_SMOKE_STEP_IDS = ["backend_discovery", "cpu_load", "generate", "stop_after_token",
  "generate_after_stop", "new_chat_isolation", "unload", "cpu_reload", "generate_after_reload"];
const INFERENCE_SMOKE_FAILURE_CODES = new Set(["actual_backend", "backend_discovery_unavailable",
  "chat_model_identity", "completion_failed", "completion_not_drained", "engine_busy", "model_identity",
  "new_chat_blocked", "new_chat_history", "new_chat_identity", "no_real_generation", "no_real_tokens",
  "operation_failed", "runtime_policy", "stop_not_during_generation", "timeout", "unload_incomplete",
  "verified_model_missing"]);

async function runAudioImportAcceptanceScenario(ctx) {
  const adbPath = resolveAdbPath();
  assertTtsPrivateFileAccess(adbPath, ctx.serial, appPackageName);
  const open = async () => {
    await goToHome(ctx);
    await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
    await tapVisibleResource(ctx, 'chat-qa-stage7-panel-toggle', { timeoutMs: 180000 });
  };
  const wait = async expected => {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const node = findResourceIdInSnapshot(createUiSnapshot(adbPath, ctx.serial), 'chat-qa-stage7-import-evidence');
      let value; try { value = JSON.parse(node?.contentDesc || node?.text || 'null'); } catch { value = null; }
      if (value?.status === 'failed') {
        const phase = typeof value.phase === 'string' && /^[a-z_]{1,64}$/u.test(value.phase) ? value.phase : 'unknown';
        throw new Error(`Isolated audio import QA failed: ${phase}.`);
      }
      if (value?.status === expected) {
        const names = ['over-four-MiB.wav', 'forty-seconds.wav', 'legacy-import.mp3'];
        if (value.uiSend !== 'not_run' || value.inference !== 'not_run' || !Array.isArray(value.fixtures)
          || value.fixtures.length !== 3 || !Array.isArray(value.steps) || value.steps.length > 8) throw new Error('Invalid import QA evidence.');
        const fixtures = names.map(name => {
          const item = value.fixtures.find(fixture => fixture.name === name);
          if (!item || !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes <= 0 || item.sizeBytes > 25 * 1024 * 1024
            || !/^[a-f0-9]{64}$/u.test(item.sha256)) throw new Error('Invalid import fixture evidence.');
          return { name, sizeBytes: item.sizeBytes, sha256: item.sha256 };
        });
        if (!value.steps.every(step => typeof step === 'string' && /^[a-z_]{1,64}$/u.test(step))) throw new Error('Invalid import QA step.');
        return { status: expected, fixtures, steps: value.steps, uiSend: 'not_run', inference: 'not_run' };
      }
      await delay(500);
    }
    throw new Error('Audio import QA timed out.');
  };
  try {
    await open(); await tapVisibleResource(ctx, 'chat-qa-stage7-import', { timeoutMs: 30000 });
    const imported = await wait('awaiting_restart');
    fs.writeFileSync(path.join(artifactsRoot, 'stage7-import-evidence.json'), `${JSON.stringify({ imported, cold: 'not_run' }, null, 2)}\n`);
    forceStopScenarioApp(adbPath, ctx.serial);
    await relaunchScenarioApp(ctx); await open();
    await tapVisibleResource(ctx, 'chat-qa-stage7-import-cold', { timeoutMs: 30000 });
    const cold = await wait('passed');
    const details = { imported, cold };
    fs.writeFileSync(path.join(artifactsRoot, 'stage7-import-evidence.json'), `${JSON.stringify(details, null, 2)}\n`);
    await tapVisibleResource(ctx, 'chat-qa-stage7-close', { timeoutMs: 30000, allowScroll: true });
    return { details };
  } catch (error) { forceStopScenarioApp(adbPath, ctx.serial); throw error; }
}

async function runAudioStage7AcceptanceScenario(ctx, mode) {
  const adbPath = resolveAdbPath();
  assertTtsPrivateFileAccess(adbPath, ctx.serial, appPackageName);
  const output = process.env.POCKET_AI_TTS_AUDIO_OUTPUT_DIR;
  if (!output || !path.isAbsolute(output)) throw new Error('Stage7 requires an explicit external local clip export directory.');
  const directory = resolveExternalTtsDirectory(output, projectRoot);
  const injectionFile = process.env.POCKET_AI_STAGE7_MIC_INJECTION_RECEIPT;
  if (mode === 'recording' && (!injectionFile || !path.isAbsolute(injectionFile))) {
    throw new Error('Controlled recording requires an absolute host injection receipt path.');
  }
  const evidencePath = path.join(artifactsRoot, `stage7-${mode}-evidence.json`);
  const exports = []; const copied = new Set(); const handled = new Set();
  let injection;
  const read = () => {
    const snapshot = createUiSnapshot(adbPath, ctx.serial);
    const node = findResourceIdInSnapshot(snapshot, 'chat-qa-stage7-evidence');
    let value; try { value = node ? JSON.parse(node.contentDesc || node.text) : null; } catch { return null; }
    return value ? sanitizeAudioStage7Evidence(value) : null;
  };
  const open = async () => {
    await goToHome(ctx);
    await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
    await tapVisibleResource(ctx, 'chat-qa-stage7-panel-toggle', { timeoutMs: 180000 });
  };
  try {
    await open();
    if (mode === 'recording') {
      const userId = readAndroidCurrentUserId(adbPath, ctx.serial);
      const packageState = runCapture(adbPath, ['-s', ctx.serial, 'shell', 'dumpsys', 'package', appPackageName]);
      if (parseAndroidRuntimePermission(packageState, userId, 'android.permission.RECORD_AUDIO') !== false) {
        throw new Error('First controlled recording requires microphone permission ungranted before Record.');
      }
      const initialSnapshot = createUiSnapshot(adbPath, ctx.serial);
      if (findResourceIdInSnapshot(initialSnapshot, 'com.android.permissioncontroller:id/permission_allow_foreground_only_button', { visibleOnly: true })) {
        throw new Error('Unexpected OS microphone prompt before explicit Record.');
      }
    }
    const startedAt = Date.now();
    await tapVisibleResource(ctx, `chat-qa-stage7-${mode === 'input' ? 'input' : mode}`, { timeoutMs: 30000 });
    const deadline = Date.now() + 3600000;
    while (Date.now() < deadline) {
      // The OS active window hides our marker; process its prompt before looking for QA evidence.
      if (mode === 'recording') grantStage7MicrophoneAfterExplicitRecord(adbPath, ctx.serial, { explicitRecordIssued: true });
      const safe = read();
      if (!safe) { await delay(1000); continue; }
      fs.writeFileSync(evidencePath, `${JSON.stringify({ ...safe, localClipExports: exports, ...(injection ? { microphoneInjection: injection } : {}) }, null, 2)}\n`);
      if (safe.status === 'failed') throw new Error(`Native Stage7 failed: phase=${safe.phase}, code=${safe.failureCode || 'unknown'}.`);
      if (safe.phase === 'recording_awaiting_controlled_sound' && !handled.has(safe.phase)) {
        if (!fs.existsSync(injectionFile)) { await delay(500); continue; }
        const bytes = fs.readFileSync(injectionFile);
        if (bytes.length > 4096) throw new Error('Host microphone injection receipt exceeds its bound.');
        let value; try { value = JSON.parse(bytes.toString('utf8')); } catch { await delay(500); continue; }
        injection = validateStage7MicInjectionReceipt(value, startedAt);
        await delay(500); // Explicitly allow recorder encoder drain after streamed PCM EOF.
        handled.add(safe.phase);
        await tapVisibleResource(ctx, 'chat-qa-stage7-continue', { timeoutMs: 30000 });
      }
      if (safe.phase === 'awaiting_clip_copy' && safe.clipId && !copied.has(safe.clipId)) {
        const step = safe.steps.find(item => item.id === (safe.clipId === 'recorded' ? 'recording_prepared' : safe.clipId));
        if (!step?.sampleRate || !step.sampleCount) throw new Error('Stage7 clip has no bounded decode receipt.');
        const privatePath = safe.clipId === 'recorded' ? 'cache/stage7-fixtures/recorded.wav' : 'cache/tts-clips/clip.wav';
        const result = spawnSync(adbPath, ['-s', ctx.serial, 'exec-out', 'run-as', appPackageName, 'cat', privatePath], {
          encoding: null, timeout: 30000, maxBuffer: 1600000, stdio: ['ignore', 'pipe', 'pipe'] });
        if (result.error || result.status !== 0) throw new Error('Controlled Stage7 clip cannot be exported from isolated storage.');
        exports.push({ ...exportLocalTtsClip(directory, safe.clipId, result.stdout,
          { ...step, duration: step.sampleCount / step.sampleRate }), copyPid: result.pid });
        copied.add(safe.clipId);
        ctx.captureScreenshot(`stage7-${safe.clipId}.png`);
        await tapVisibleResource(ctx, 'chat-qa-stage7-continue', { timeoutMs: 30000 });
      }
      if (safe.phase === 'recording_awaiting_background' && !handled.has(safe.phase)) {
        // A second real capture exists; allow enough audio frames for its native stop.
        await delay(800);
        runChecked(adbPath, ['-s', ctx.serial, 'shell', 'input', 'keyevent', '3']);
        await delay(1200);
        await relaunchScenarioApp(ctx);
        handled.add(safe.phase);
        await tapVisibleResource(ctx, 'chat-qa-stage7-continue', { timeoutMs: 30000 });
      }
      if (safe.status === 'native_passed') {
        validateAudioStage7Evidence(safe, mode);
        if (mode === 'recording' && !injection) throw new Error('Controlled capture provenance missing.');
        validateStage7CopiedClips(copied, mode);
        let cold;
        if (mode === 'voices' || mode === 'reference') {
          forceStopScenarioApp(adbPath, ctx.serial);
          await relaunchScenarioApp(ctx); await open();
          await tapVisibleResource(ctx, 'chat-qa-stage7-cold-voice', { timeoutMs: 30000 });
          const coldDeadline = Date.now() + 600000;
          while (Date.now() < coldDeadline) {
            cold = read();
            if (cold?.status === 'failed') throw new Error(`Saved voice cold proof failed: ${cold.failureCode || 'unknown'}.`);
            if (cold?.phase === 'awaiting_clip_copy' && cold.clipId === 'qwen-saved-cold' && !copied.has(cold.clipId)) {
              const step = cold.steps.find(item => item.id === cold.clipId);
              if (!step?.sampleRate || !step.sampleCount) throw new Error('Saved voice clip lacks native decode proof.');
              const result = spawnSync(adbPath, ['-s', ctx.serial, 'exec-out', 'run-as', appPackageName, 'cat', 'cache/tts-clips/clip.wav'], {
                encoding: null, timeout: 30000, maxBuffer: 1600000, stdio: ['ignore', 'pipe', 'pipe'] });
              if (result.error || result.status !== 0) throw new Error('Cold saved voice clip export failed.');
              exports.push({ ...exportLocalTtsClip(directory, cold.clipId, result.stdout,
                { ...step, duration: step.sampleCount / step.sampleRate }), copyPid: result.pid });
              copied.add(cold.clipId);
              await tapVisibleResource(ctx, 'chat-qa-stage7-continue', { timeoutMs: 30000 });
            }
            if (cold?.status === 'native_passed') break;
            await delay(500);
          }
          validateAudioStage7Evidence(cold, 'cold_voice');
          if (!copied.has('qwen-saved-cold')) throw new Error('Cold saved source content clip missing.');
        }
        await tapVisibleResource(ctx, 'chat-qa-stage7-close', { timeoutMs: 30000, allowScroll: true });
        const details = { ...safe, localClipExports: exports, ...(injection ? { microphoneInjection: injection } : {}), ...(cold ? { cold } : {}) };
        fs.writeFileSync(evidencePath, `${JSON.stringify(details, null, 2)}\n`);
        return { details };
      }
      await delay(1000);
    }
    throw new Error('Native Stage7 deadline expired; isolated teardown required.');
  } catch (error) { forceStopScenarioApp(adbPath, ctx.serial); throw error; }
}

function grantStage7MicrophoneAfterExplicitRecord(adbPath, serial, options = {}) {
  if (options.explicitRecordIssued !== true) return false;
  const snapshot = (options.createSnapshot || createUiSnapshot)(adbPath, serial);
  const allow = findResourceIdInSnapshot(snapshot, 'com.android.permissioncontroller:id/permission_allow_foreground_only_button', { visibleOnly: true });
  if (!allow?.bounds) return false;
  (options.tapBounds || tapBounds)(adbPath, serial, allow.bounds);
  return true;
}

async function runTtsAcceptanceScenario(ctx, flow) {
  const audioOutput = process.env.POCKET_AI_TTS_AUDIO_OUTPUT_DIR;
  if (!audioOutput || !path.isAbsolute(audioOutput)) {
    throw new Error("TTS acceptance requires an explicit local POCKET_AI_TTS_AUDIO_OUTPUT_DIR for independent ASR; speech is never uploaded by this scenario.");
  }
  const targetDirectory = resolveExternalTtsDirectory(audioOutput, projectRoot);
  const adbPath = resolveAdbPath();
  assertTtsPrivateFileAccess(adbPath, ctx.serial, appPackageName);
  const evidencePath = path.join(artifactsRoot, `tts-${flow}-evidence.json`);
  const exports = [];
  const copied = new Set();
  try {
    await goToHome(ctx);
    await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
    const actionId = flow === "tokens" ? "chat-qa-run-tts-tokens" : "chat-qa-run-tts-continuous";
    const action = await waitForResourceId(adbPath, ctx.serial, actionId, { timeoutMs: 180000, visibleOnly: true });
    if (!action.bounds) throw new Error("TTS QA action is not tappable.");
    tapBounds(adbPath, ctx.serial, action.bounds);
    const deadline = Date.now() + 3600000;
    while (Date.now() < deadline) {
      const snapshot = createUiSnapshot(adbPath, ctx.serial);
      const node = findResourceIdInSnapshot(snapshot, "chat-qa-tts-evidence");
      let observed; try { observed = node ? JSON.parse(node.contentDesc || node.text) : null; } catch { observed = null; }
      if (!observed) { await delay(1500); continue; }
      const safe = sanitizeTtsEvidence(observed);
      fs.writeFileSync(evidencePath, `${JSON.stringify({ ...safe, localClipExports: exports }, null, 2)}\n`);
      if (safe.status === "failed") throw new Error(`Native TTS failed: phase=${safe.phase}, code=${safe.failureCode || "unknown"}.`);
      if (safe.phase === "awaiting_clip_copy" && safe.clipId && !copied.has(safe.clipId)) {
        const step = safe.steps.find(item => item.id === safe.clipId);
        if (!step || step.flow !== flow) throw new Error("Clip has no matching native decode receipt.");
        const command = spawnSync(adbPath, ["-s", ctx.serial, "exec-out", "run-as", appPackageName,
          "cat", "cache/tts-clips/clip.wav"], { cwd: projectRoot, encoding: null, timeout: 30000,
          maxBuffer: 1600000, stdio: ["ignore", "pipe", "pipe"] });
        if (command.error || command.status !== 0) throw new Error("Could not read isolated QA clip for local content verification.");
        const receipt = exportLocalTtsClip(targetDirectory, safe.clipId, command.stdout, step);
        exports.push({ ...receipt, copyPid: command.pid });
        copied.add(safe.clipId);
        ctx.captureScreenshot(`tts-${safe.clipId}-playback.png`);
        const next = await waitForResourceId(adbPath, ctx.serial, "chat-qa-continue-tts-clip", { timeoutMs: 30000, visibleOnly: true });
        if (!next.bounds) throw new Error("TTS clip continuation is not tappable.");
        tapBounds(adbPath, ctx.serial, next.bounds);
      }
      if (safe.status === "native_passed") {
        validateTtsEvidence(safe, flow);
        if (copied.size !== 3) throw new Error("Local ASR clips are incomplete.");
        const publicControls = await runTtsPublicControlsAndColdRestart(ctx);
        const details = { ...safe, publicControls, localClipExports: exports };
        fs.writeFileSync(evidencePath, `${JSON.stringify(details, null, 2)}\n`);
        return { details };
      }
      await delay(1500);
    }
    throw new Error("Native TTS acceptance timed out; isolated app teardown is required.");
  } catch (error) { forceStopScenarioApp(adbPath, ctx.serial); throw error; }
}

async function runTtsPlaybackAcceptanceScenario(ctx) {
  const adbPath = resolveAdbPath();
  assertTtsPrivateFileAccess(adbPath, ctx.serial, appPackageName);
  const evidencePath = path.join(artifactsRoot, 'tts-playback-start-evidence.json');
  const readNative = () => {
    const node = findResourceIdInSnapshot(createUiSnapshot(adbPath, ctx.serial), 'chat-qa-tts-evidence');
    let observed; try { observed = node ? JSON.parse(node.contentDesc || node.text) : null; } catch { return null; }
    return observed ? sanitizeTtsEvidence(observed) : null;
  };
  const waitNative = async predicate => {
    const deadline = Date.now() + 600000;
    while (Date.now() < deadline) {
      const native = readNative();
      if (native) {
        fs.writeFileSync(evidencePath, `${JSON.stringify({ native }, null, 2)}\n`);
        if (native.status === 'failed') throw new Error(`Native TTS playback acceptance failed: code=${native.failureCode || 'unknown'}.`);
        if (predicate(native)) return native;
      }
      await delay(1000);
    }
    throw new Error('Single-clip TTS acceptance deadline expired; isolated teardown required.');
  };
  const readClipHash = () => {
    const result = spawnSync(adbPath, ['-s', ctx.serial, 'shell', 'run-as', appPackageName,
      'sha256sum', 'cache/tts-clips/clip.wav'], { timeout: 15000, encoding: 'utf8', maxBuffer: 4096 });
    const digest = /^([a-f0-9]{64})\s/u.exec(result.stdout || '')?.[1];
    if (result.error || result.status !== 0 || !digest) throw new Error('Could not verify the retained private clip identity.');
    return digest;
  };
  const rawSnapshot = () => readTtsPublicSnapshot(createUiSnapshot(adbPath, ctx.serial, {
    dumpUiHierarchy: dumpStreamingUiHierarchy,
  }));
  const readSnapshot = createTtsPublicSnapshotReader({ readSnapshot: rawSnapshot,
    bringControlsIntoView: () => scrollTtsPublicControlsIntoView(ctx) });
  const tap = point => runChecked(adbPath, ['-s', ctx.serial, 'shell', 'input', 'tap', `${point.x}`, `${point.y}`], { stdio: 'ignore' });
  const fastCapture = name => {
    const result = spawnSync(adbPath, ['-s', ctx.serial, 'exec-out', 'screencap', '-p'], {
      timeout: 1000, maxBuffer: 20 * 1024 * 1024,
    });
    if (result.error || result.status !== 0 || !isCompletePngBuffer(result.stdout)) throw new Error('TTS playback screenshot failed.');
    fs.writeFileSync(path.join(artifactsRoot, name), result.stdout);
  };
  try {
    await goToHome(ctx);
    await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
    await tapVisibleResource(ctx, 'chat-qa-run-tts-playback', { timeoutMs: 180000 });
    const prepared = await waitNative(native => native.phase === 'awaiting_public_controls');
    if (prepared.mode !== 'playback_start' || prepared.synthesisCount !== 1) throw new Error('Expected exactly one real synthesis.');
    const before = readClipHash();
    await tapVisibleResource(ctx, 'chat-qa-open-tts-preview', { timeoutMs: 30000 });
    await waitForResourceId(adbPath, ctx.serial, 'tts-preview-sheet', { timeoutMs: 30000, visibleOnly: true });
    const ready = readTtsPublicSnapshot(await scrollTtsPublicControlsIntoView(ctx));
    if (ready.state?.phase !== 'ready' || ready.state.errorCode) throw new Error('Generated clip is not ready for explicit Play.');
    tap(getTtsControlTap(ready.controls['tts-play'], ready.viewport));
    const publicControls = await runTtsPublicControls({ readSnapshot, tap, captureScreenshot: fastCapture, delay,
      initialTimeoutMs: 30000, settleTimeoutMs: 30000,
      isTransientObservationError: error => /^Failed to dump Android UI hierarchy /u.test(error?.message ?? '') });
    const after = readClipHash();
    if (before !== after) throw new Error('Playback controls changed the private clip.');
    const stopped = await readSnapshot();
    tap(getTtsControlTap(stopped.controls['tts-replay'], stopped.viewport));
    await delay(Math.min(400, Math.floor(stopped.state.duration * 1000 / 4)));
    fastCapture('tts-playback-before-background.png');
    await ctx.pressHome();
    ctx.captureScreenshot('tts-playback-background.png');
    await relaunchScenarioApp(ctx);
    const deadline = Date.now() + 30000;
    let cleared;
    while (Date.now() < deadline) {
      const snapshot = rawSnapshot();
      if (snapshot.state?.phase === null && !snapshot.state.sampleCount && !snapshot.state.position
        && !snapshot.state.errorCode && !snapshot.previewOpen) { cleared = snapshot; break; }
      await delay(250);
    }
    if (!cleared || appPrivatePathExists(adbPath, ctx.serial, 'cache/tts-clips/clip.wav')) {
      throw new Error('Background did not remove the clip and close the preview.');
    }
    await delay(1500);
    const returned = rawSnapshot();
    if (returned.state?.phase !== null || returned.state.sampleCount || returned.state.position || returned.state.errorCode) {
      throw new Error('Background return resumed playback.');
    }
    ctx.captureScreenshot('tts-playback-background-return.png');
    await tapVisibleResource(ctx, 'chat-qa-continue-tts-playback', { timeoutMs: 30000 });
    const native = await waitNative(value => value.status === 'native_passed');
    const details = validateTtsPlaybackEvidence({ native, publicControls, sameClip: { before, after },
      background: { playingObserved: true, clipRemoved: true, previewClosed: true, noAutoplay: true } });
    // Source/APK/build identities are verified by the enclosing current-head runner.
    details.expoAudioPatchSha256 = require('crypto').createHash('sha256').update(fs.readFileSync(
      path.join(projectRoot, 'patches/expo-audio-55.0.18.js'), 'utf8').replace(/\r\n/gu, '\n')).digest('hex');
    fs.writeFileSync(evidencePath, `${JSON.stringify(details, null, 2)}\n`);
    return { details };
  } catch (error) { forceStopScenarioApp(adbPath, ctx.serial); throw error; }
}

function readTtsPublicSnapshot(snapshot) {
  const contains = (outer, inner) => outer && inner && outer.left >= 0 && outer.top >= 0
    && outer.right > outer.left && outer.bottom > outer.top
    && ['left', 'top', 'right', 'bottom'].every(key => Number.isSafeInteger(outer[key]) && Number.isSafeInteger(inner[key]))
    && inner.left >= outer.left && inner.top >= outer.top
    && inner.right <= outer.right && inner.bottom <= outer.bottom
    && inner.right > inner.left && inner.bottom > inner.top;
  const marker = findResourceIdInSnapshot(snapshot, 'chat-qa-tts-playback-state');
  let state; try { state = JSON.parse(marker?.contentDesc || marker?.text); } catch { state = null; }
  const sheet = findResourceIdInSnapshot(snapshot, 'tts-preview-sheet', { visibleOnly: true });
  const viewport = snapshot.viewportBounds;
  // Android can expose a short, non-scrolling ScrollView as a generic ViewGroup.
  const tagged = snapshot.nodes.filter(node => isResourceId(node, 'tts-preview-scroll'));
  const views = tagged.length ? tagged : snapshot.nodes.filter(node =>
    /ScrollView$/u.test(node.className) && contains(sheet?.bounds, node.bounds));
  const scroll = contains(viewport, sheet?.bounds) && views.length === 1 && views[0].enabled
    && contains(sheet.bounds, views[0].bounds) ? views[0].bounds : null;
  const controls = {};
  if (scroll) {
    for (const id of getTtsControlIds(state?.phase)) {
      const node = findResourceIdInSnapshot(snapshot, id, { visibleOnly: true });
      // Stop is fixed below the scroll area. Offscreen content can sit behind it.
      if (id === 'tts-stop'
        ? contains(sheet.bounds, node?.bounds) && node.bounds.top >= scroll.bottom
        : contains(scroll, node?.bounds)) controls[id] = node;
    }
  }
  return { state, viewport, controls, scroll, previewOpen: Boolean(sheet) };
}

async function scrollTtsPublicControlsIntoView(ctx, options = {}) {
  const adbPath = options.adbPath ?? resolveAdbPath();
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const now = options.now ?? Date.now;
  const deadline = now() + 20000;
  const swipe = options.swipe ?? (async gesture => {
    runChecked(adbPath, ['-s', ctx.serial, 'shell', 'input', 'swipe',
      `${gesture.startX}`, `${gesture.startY}`, `${gesture.endX}`, `${gesture.endY}`, '250']);
    await delay(900);
  });
  for (let attempt = 0; attempt <= 4 && now() < deadline; attempt += 1) {
    const snapshot = await createSnapshot(adbPath, ctx.serial);
    const { state, controls, scroll: b, viewport } = readTtsPublicSnapshot(snapshot);
    if (!['ready', 'paused', 'stopped'].includes(state?.phase) || state.errorCode
      || !Number.isSafeInteger(state.sampleCount) || state.sampleCount < 1 || state.sampleCount > 768000) {
      throw new Error('TTS controls scrolling requires a static generated clip.');
    }
    if (!b || b.right - b.left < 100 || b.bottom - b.top < 200) {
      throw new Error('TTS Modal scroll viewport is missing, ambiguous, or clipped.');
    }
    // A swipe cannot repair a missing or occluded fixed footer.
    if (state.phase === 'paused') getTtsControlTap(controls['tts-stop'], viewport);
    if (getTtsControlIds(state.phase).every(id => {
      try { getTtsControlTap(controls[id], viewport); return true; } catch { return false; }
    })) return snapshot;
    if (attempt === 4) break;
    const inset = Math.floor((b.bottom - b.top) / 4);
    const centerX = Math.floor((b.left + b.right) / 2);
    await swipe({ startX: centerX, endX: centerX,
      startY: b.bottom - inset, endY: b.top + inset });
  }
  throw new Error('TTS controls remain outside the observed Modal scroll viewport.');
}

async function runTtsPublicControlsAndColdRestart(ctx) {
  const adbPath = resolveAdbPath();
  await tapVisibleResource(ctx, 'chat-qa-open-tts-preview', { timeoutMs: 30000 });
  await waitForResourceId(adbPath, ctx.serial, 'tts-preview-sheet', { timeoutMs: 30000, visibleOnly: true });
  await tapVisibleResource(ctx, 'tts-synthesize', { timeoutMs: 30000 });
  const readSnapshot = createTtsPublicSnapshotReader({
    readSnapshot: () => readTtsPublicSnapshot(createUiSnapshot(adbPath, ctx.serial, {
      dumpUiHierarchy: dumpStreamingUiHierarchy,
    })),
    bringControlsIntoView: () => scrollTtsPublicControlsIntoView(ctx),
  });
  const publicControls = await runTtsPublicControls({
    readSnapshot, delay,
    isTransientObservationError: error => /^Failed to dump Android UI hierarchy /u.test(error?.message ?? ''),
    tap: point => runChecked(adbPath, ['-s', ctx.serial, 'shell', 'input', 'tap', `${point.x}`, `${point.y}`], {
      stdio: 'ignore',
    }),
    captureScreenshot: name => {
      // No hierarchy/idle wait or remote-file retries may consume this short playing window.
      const result = spawnSync(adbPath, ['-s', ctx.serial, 'exec-out', 'screencap', '-p'], {
        timeout: 1000, maxBuffer: 20 * 1024 * 1024,
      });
      if (result.error || result.status !== 0 || !isCompletePngBuffer(result.stdout)) {
        throw new Error('Direct TTS playback screenshot failed.');
      }
      fs.writeFileSync(path.join(artifactsRoot, name), result.stdout);
    },
  });
  const waitForState = async (predicate, timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { state } = await readSnapshot();
      if (state?.errorCode) throw new Error('Public TTS controls reported an error after a cold restart.');
      if (state && predicate(state)) return state;
      await delay(250);
    }
    throw new Error('Public TTS player did not settle after a cold restart.');
  };
  ctx.captureScreenshot('tts-public-controls.png');
  if (!appPrivatePathExists(adbPath, ctx.serial, 'cache/tts-clips/clip.wav')) {
    throw new Error('Cold restart did not begin with the real retained clip.');
  }
  forceStopScenarioApp(adbPath, ctx.serial);
  await relaunchScenarioApp(ctx);
  await goToHome(ctx);
  await tapBottomTabUntilVisible(ctx, CHAT_TAB_LABELS, CHAT_ROUTE_LABELS, { timeoutMs: CHAT_ROUTE_TIMEOUT_MS });
  await waitForState(state => state.phase === null && !state.sampleCount && !state.position);
  await delay(1500);
  if (appPrivatePathExists(adbPath, ctx.serial, 'cache/tts-clips/clip.wav')) throw new Error('Cold launch retained the plaintext clip.');
  await waitForState(state => state.phase === null && !state.sampleCount && !state.position);
  ctx.captureScreenshot('tts-cold-launch.png');
  return { ...publicControls, coldRestart: 'passed', coldAutoplay: false, coldClipRemoved: true };
}

function sanitizeInferenceSmokeEvidence(evidence) {
  const numericFields = ["callbacks", "outputCharacters", "tokensPredicted", "tokensEvaluated",
    "inputMessages", "loadedGpuLayers", "discoveredDeviceCount"];
  return {
    schemaVersion: evidence?.schemaVersion === 1 ? 1 : null,
    status: ["idle", "running", "passed", "failed"].includes(evidence?.status) ? evidence.status : "unknown",
    phase: [...INFERENCE_SMOKE_STEP_IDS, "idle", "preconditions", "complete"].includes(evidence?.phase)
      ? evidence.phase : "unknown",
    requiresForceStop: typeof evidence?.requiresForceStop === "boolean" ? evidence.requiresForceStop : null,
    ...(INFERENCE_SMOKE_FAILURE_CODES.has(evidence?.failureCode)
      ? { failureCode: evidence.failureCode } : {}),
    steps: Array.isArray(evidence?.steps) ? evidence.steps.map((step) => ({
      id: INFERENCE_SMOKE_STEP_IDS.includes(step?.id) ? step.id : "unknown",
      status: step?.status === "passed" ? "passed" : "unknown",
      ...Object.fromEntries(numericFields.filter((field) => Number.isSafeInteger(step?.[field]))
        .map((field) => [field, step[field]])),
      ...(["cpu", "gpu", "npu", "unknown"].includes(step?.backendMode) ? { backendMode: step.backendMode } : {}),
      ...(typeof step?.actualGpuAccelerated === "boolean" ? { actualGpuAccelerated: step.actualGpuAccelerated } : {}),
    })) : [],
  };
}

function validateInferenceSmokeEvidence(evidence) {
  const ids = INFERENCE_SMOKE_STEP_IDS;
  if (evidence?.schemaVersion !== 1 || evidence.status !== "passed"
    || evidence.requiresForceStop !== false || evidence.phase !== "complete"
    || !Array.isArray(evidence.steps) || evidence.steps.length !== ids.length) {
    throw new Error("Incomplete or failed native inference evidence.");
  }
  const positive = (value) => Number.isSafeInteger(value) && value > 0;
  evidence.steps.forEach((step, index) => {
    if (step.id !== ids[index] || step.status !== "passed") {
      throw new Error("Native inference lifecycle sequence is incomplete.");
    }
    if (["generate", "generate_after_stop", "new_chat_isolation", "generate_after_reload"].includes(step.id)
      && ![step.callbacks, step.outputCharacters, step.tokensPredicted, step.tokensEvaluated, step.inputMessages].every(positive)) {
      throw new Error("Native inference evidence has no real generation.");
    }
    if (step.id === "stop_after_token" && ![step.callbacks, step.outputCharacters].every(positive)) {
      throw new Error("Native cancellation did not follow real token callbacks.");
    }
    if (["cpu_load", "cpu_reload"].includes(step.id)
      && (step.backendMode !== "cpu" || step.loadedGpuLayers !== 0 || step.actualGpuAccelerated !== false)) {
      throw new Error("Native inference did not verify the actual CPU backend.");
    }
    if (step.id === "backend_discovery"
      && (!Number.isSafeInteger(step.discoveredDeviceCount) || step.discoveredDeviceCount < 0)) {
      throw new Error("Native backend discovery evidence is missing.");
    }
  });
  return evidence;
}

async function waitForInferenceSmokeEvidence(readEvidence, options = {}) {
  const now = options.now || Date.now;
  const wait = options.wait || delay;
  const deadline = now() + (options.timeoutMs ?? 900_000);
  while (now() < deadline) {
    const evidence = await readEvidence();
    if (evidence?.status === "failed") {
      const safeLabel = (value) => typeof value === "string" && /^[a-z_]{1,64}$/.test(value) ? value : "unknown";
      throw new Error(`Native inference smoke failed: phase=${safeLabel(evidence.phase)}, code=${safeLabel(evidence.failureCode)}.`);
    }
    if (evidence?.status === "passed") return validateInferenceSmokeEvidence(evidence);
    await wait(1000);
  }
  throw new Error("Native inference smoke timed out without complete evidence.");
}

function configureScenarioBuildEnvironment(options, requiresCurrentHeadProvenance, env = process.env) {
  const qaInstance = normalizeAndroidQaInstance(options.qaInstance ?? env.POCKET_AI_ANDROID_QA_INSTANCE);
  if (qaInstance !== null) {
    if (!options.isolatedQaInstall) throw new ScenarioPreconditionFailureError("--qa-instance requires --isolated-qa-install.");
    env.POCKET_AI_ANDROID_QA_INSTANCE = qaInstance;
  }
  if (options.apkVariant) {
    env.ANDROID_SMOKE_APK_VARIANT = options.apkVariant;
  } else if (["documents", "native", "inference", "retrieval"].includes(options.pack) && !env.ANDROID_SMOKE_APK_VARIANT) {
    // Current-head packs are self-contained and always exercise
    // the embedded release bundle plus the universal native-library contract.
    env.ANDROID_SMOKE_APK_VARIANT = "release";
  }
  const effectiveApkVariant = (env.ANDROID_SMOKE_APK_VARIANT || "debug")
    .trim()
    .toLowerCase();
  if (requiresCurrentHeadProvenance) {
    if (effectiveApkVariant !== "release") {
      throw new ScenarioPreconditionFailureError(
        "Current-head Android scenarios require --apk-variant release so the verified APK contains the tested JS bundle."
      );
    }
    env.EXPO_PUBLIC_ANDROID_QA = "1";
    if (["documents", "inference", "retrieval", "retrieval-publication", "tts", "audio-voices"].includes(options.pack) || ["runtime-inference-lifecycle", "runtime-model-resources", "runtime-stage3", "runtime-local-tools", "runtime-document-retrieval", "runtime-document-index-publication", "runtime-local-tts-tokens", "runtime-local-tts-continuous", "runtime-local-tts-playback", "runtime-stage7-recording", "runtime-stage7-import", "runtime-stage7-audio-input", "runtime-stage7-voices", "runtime-stage7-phonemizer", "runtime-stage7-reference"].includes(options.scenario)) {
      env.EXPO_PUBLIC_ANDROID_QA_DOCUMENTS = "1";
    }
    env.POCKET_AI_ALLOW_DEBUG_RELEASE_SIGNING =
      env.POCKET_AI_ALLOW_DEBUG_RELEASE_SIGNING || "true";
    if (["tts", "audio-voices"].includes(options.pack) || ["runtime-local-tts-tokens", "runtime-local-tts-continuous", "runtime-local-tts-playback", "runtime-stage7-recording", "runtime-stage7-import", "runtime-stage7-audio-input", "runtime-stage7-voices", "runtime-stage7-phonemizer", "runtime-stage7-reference"].includes(options.scenario)) {
      if (!options.isolatedQaInstall) throw new ScenarioPreconditionFailureError("Private speech verification requires --isolated-qa-install.");
      env.POCKET_AI_QA_PRIVATE_FILE_ACCESS = "1";
    }
  }
  return {
    androidQaEvidence: env.EXPO_PUBLIC_ANDROID_QA === "1",
    apkVariant: effectiveApkVariant,
  };
}

function validateScenarioExecutionOptions(selectedScenarios, options) {
  const isolatedScenarioIds = selectedScenarios
    .filter((scenario) => scenario.requiresIsolatedQaInstall)
    .map((scenario) => scenario.id);
  if (isolatedScenarioIds.length > 0 && !options.isolatedQaInstall) {
    throw new ScenarioPreconditionFailureError(
      `State-mutating Android scenarios require --isolated-qa-install: ${isolatedScenarioIds.join(", ")}.`
    );
  }
}

function normalizeAndroidResourceId(resourceId) {
  const raw = `${resourceId || ""}`;
  const androidIdIndex = raw.lastIndexOf(":id/");
  if (androidIdIndex >= 0) {
    return raw.slice(androidIdIndex + 4);
  }
  return raw;
}

function findResourcePrefixNodesInSnapshot(snapshot, prefix, options = {}) {
  const viewportBounds = options.visibleOnly ? snapshot.viewportBounds : null;
  return snapshot.nodes.filter((node) => {
    if (!normalizeAndroidResourceId(node.resourceId).startsWith(prefix)) {
      return false;
    }
    if (!options.visibleOnly) {
      return true;
    }
    return Boolean(node.bounds)
      && (!viewportBounds || isBoundsInViewport(node.bounds, viewportBounds));
  });
}

function readVisibleRecentConversationIds(adbPath, serial) {
  const snapshot = createUiSnapshot(adbPath, serial);
  return findResourcePrefixNodesInSnapshot(snapshot, "recent-conversation-", {
    visibleOnly: true,
  })
    .sort((left, right) => (left.bounds?.top ?? 0) - (right.bounds?.top ?? 0))
    .map((node) => normalizeAndroidResourceId(node.resourceId).slice("recent-conversation-".length))
    .filter((threadId, index, all) => threadId && all.indexOf(threadId) === index);
}

async function openConversationByThreadId(ctx, threadId) {
  const adbPath = resolveAdbPath();
  const resourceId = `recent-conversation-${threadId}`;
  const node = await waitForResourceId(adbPath, ctx.serial, resourceId, {
    timeoutMs: HOME_ROUTE_TIMEOUT_MS,
    visibleOnly: true,
  });
  if (!node.bounds) {
    throw new ScenarioPreconditionFailureError(
      `Prepared conversation ${threadId} is present but has no tappable bounds.`
    );
  }
  tapBounds(adbPath, ctx.serial, node.bounds);
  await waitForResourceId(adbPath, ctx.serial, CHAT_LIST_VIEWPORT_RESOURCE_ID, {
    timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
    visibleOnly: true,
  });
  await waitForModelWarmupToSettleIfPresent(adbPath, ctx.serial);
}

function assertLoadedChatPrecondition(adbPath, serial) {
  const snapshot = createUiSnapshot(adbPath, serial);
  const noModel = findAnyNodeInSnapshot(snapshot, NO_MODEL_STATE_LABELS, {
    visibleOnly: true,
  });
  const input = findResourceIdInSnapshot(snapshot, "chat-message-input", {
    visibleOnly: true,
  });
  const modelSelector = findResourceIdInSnapshot(snapshot, "chat-header-model-selector", {
    visibleOnly: true,
  });
  if (noModel || !input || !input.enabled || !modelSelector || !modelSelector.enabled) {
    throw new ScenarioPreconditionFailureError(
      "Branch-regeneration requires a prepared conversation with a loaded, selectable local model and an enabled chat input."
    );
  }
}

async function ensureBranchThreadOpen(ctx, threadId) {
  await goToHome(ctx);
  await waitForModelWarmupToSettleIfPresent(resolveAdbPath(), ctx.serial);
  await openConversationByThreadId(ctx, threadId);
  assertLoadedChatPrecondition(resolveAdbPath(), ctx.serial);
}

function extractConversationToken(node) {
  const resourceId = normalizeAndroidResourceId(node.resourceId);
  const messageMatch = resourceId.match(
    /^(user|assistant)-message-state-(complete|streaming|stopped|error)-(.+)$/
  );
  if (messageMatch) {
    return {
      key: `${messageMatch[1]}:${messageMatch[3]}`,
      kind: messageMatch[1],
      state: messageMatch[2],
      id: messageMatch[3],
      resourceId,
    };
  }
  if (resourceId.startsWith("chat-model-switch-row-")) {
    const id = resourceId.slice("chat-model-switch-row-".length);
    return {
      key: `model_switch:${id}`,
      kind: "model_switch",
      state: "complete",
      id,
      resourceId,
    };
  }
  return null;
}

function extractVisibleConversationTokens(snapshot) {
  const tokens = snapshot.nodes
    .filter((node) => (
      Boolean(node.bounds)
      && (!snapshot.viewportBounds || isBoundsInViewport(node.bounds, snapshot.viewportBounds))
    ))
    .map((node) => ({ node, token: extractConversationToken(node) }))
    .filter((entry) => Boolean(entry.token))
    .sort((left, right) => {
      const topDelta = left.node.bounds.top - right.node.bounds.top;
      if (topDelta !== 0) {
        return topDelta;
      }
      return left.node.bounds.left - right.node.bounds.left;
    })
    .map((entry) => entry.token);

  const counts = new Map();
  for (const token of tokens) {
    counts.set(token.key, (counts.get(token.key) || 0) + 1);
  }
  const duplicateKeys = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([key]) => key);
  if (duplicateKeys.length > 0) {
    throw new Error(`Duplicate rendered message ids detected: ${duplicateKeys.join(", ")}.`);
  }
  return tokens;
}

function mergeOlderConversationOrder(olderTokens, currentOrder) {
  if (currentOrder.length === 0) {
    return [...olderTokens];
  }
  if (olderTokens.length === 0) {
    return [...currentOrder];
  }

  const currentIndexByKey = new Map(
    currentOrder.map((token, index) => [token.key, index])
  );
  let previousCurrentIndex = -1;
  for (const token of olderTokens) {
    const currentIndex = currentIndexByKey.get(token.key);
    if (currentIndex === undefined) {
      continue;
    }
    if (currentIndex < previousCurrentIndex) {
      const currentKeys = new Set(currentIndexByKey.keys());
      return [
        ...olderTokens.filter((candidate) => !currentKeys.has(candidate.key)),
        ...currentOrder,
      ];
    }
    previousCurrentIndex = currentIndex;
  }

  const lcsLengths = Array.from(
    { length: olderTokens.length + 1 },
    () => new Array(currentOrder.length + 1).fill(0)
  );
  for (let olderIndex = olderTokens.length - 1; olderIndex >= 0; olderIndex -= 1) {
    for (let currentIndex = currentOrder.length - 1; currentIndex >= 0; currentIndex -= 1) {
      lcsLengths[olderIndex][currentIndex] = (
        olderTokens[olderIndex].key === currentOrder[currentIndex].key
          ? 1 + lcsLengths[olderIndex + 1][currentIndex + 1]
          : Math.max(
            lcsLengths[olderIndex + 1][currentIndex],
            lcsLengths[olderIndex][currentIndex + 1]
          )
      );
    }
  }

  const merged = [];
  let olderIndex = 0;
  let currentIndex = 0;
  while (olderIndex < olderTokens.length && currentIndex < currentOrder.length) {
    if (olderTokens[olderIndex].key === currentOrder[currentIndex].key) {
      merged.push(currentOrder[currentIndex]);
      olderIndex += 1;
      currentIndex += 1;
    } else if (
      lcsLengths[olderIndex + 1][currentIndex]
      >= lcsLengths[olderIndex][currentIndex + 1]
    ) {
      merged.push(olderTokens[olderIndex]);
      olderIndex += 1;
    } else {
      merged.push(currentOrder[currentIndex]);
      currentIndex += 1;
    }
  }
  merged.push(...olderTokens.slice(olderIndex), ...currentOrder.slice(currentIndex));
  return merged;
}

function buildConversationTopology(order, snapshots) {
  const users = new Map();
  const assistants = new Map();
  const modelSwitches = new Map();
  for (const token of order) {
    const destination = token.kind === "user"
      ? users
      : token.kind === "assistant"
        ? assistants
        : modelSwitches;
    destination.set(token.id, token);
  }

  const userIdsByLength = [...users.keys()].sort((left, right) => right.length - left.length);
  const attachmentResourceIds = new Set();
  const regenerateUserIds = new Set();
  const thoughtAssistantIds = new Set();
  const maxRenderedCounts = new Map();
  for (const snapshot of snapshots) {
    const snapshotCounts = new Map();
    for (const node of snapshot.nodes) {
      const resourceId = normalizeAndroidResourceId(node.resourceId);
      if (!resourceId) {
        continue;
      }
      snapshotCounts.set(resourceId, (snapshotCounts.get(resourceId) || 0) + 1);
      if (/^message-attachment-(?:image|document|audio)-/.test(resourceId)) {
        attachmentResourceIds.add(resourceId);
      } else if (resourceId.startsWith("regenerate-message-")) {
        regenerateUserIds.add(resourceId.slice("regenerate-message-".length));
      } else if (resourceId.startsWith("thought-toggle-")) {
        thoughtAssistantIds.add(resourceId.slice("thought-toggle-".length));
      }
    }
    for (const [resourceId, count] of snapshotCounts) {
      maxRenderedCounts.set(resourceId, Math.max(maxRenderedCounts.get(resourceId) || 0, count));
    }
  }

  const attachmentsByUser = new Map([...users.keys()].map((userId) => [userId, new Map()]));
  const unresolvedAttachments = [];
  for (const resourceId of attachmentResourceIds) {
    const kindMatch = resourceId.match(/^message-attachment-(image|document|audio)-/);
    const kind = kindMatch?.[1] || null;
    const userId = kind
      ? userIdsByLength.find((candidate) => resourceId.startsWith(`message-attachment-${kind}-${candidate}-`))
      : null;
    if (!kind || !userId) {
      unresolvedAttachments.push(resourceId);
      continue;
    }
    const byKind = attachmentsByUser.get(userId);
    if (!byKind.has(kind)) {
      byKind.set(kind, []);
    }
    byKind.get(kind).push(resourceId);
  }

  return {
    order,
    users,
    assistants,
    modelSwitches,
    attachmentsByUser,
    regenerateUserIds,
    thoughtAssistantIds,
    unresolvedAttachments,
    duplicateResourceIds: [...maxRenderedCounts.entries()]
      .filter(([resourceId, count]) => (
        count > 1
        && /^(?:user|assistant)-message-state-|^chat-model-switch-row-/.test(resourceId)
      ))
      .map(([resourceId]) => resourceId),
  };
}

async function scanConversationTopology(ctx, options = {}) {
  const adbPath = resolveAdbPath();
  await ctx.expectResourceId(CHAT_LIST_VIEWPORT_RESOURCE_ID, {
    timeoutMs: CHAT_ROUTE_TIMEOUT_MS,
  });
  const snapshots = [];
  let order = [];
  let swipeCount = 0;
  let reachedHistoryStart = false;
  const scanLimit = options.scanLimit || BRANCH_FIXTURE_SCAN_LIMIT;

  for (let attempt = 0; attempt < scanLimit; attempt += 1) {
    const snapshot = createUiSnapshot(adbPath, ctx.serial);
    snapshots.push(snapshot);
    const visibleTokens = extractVisibleConversationTokens(snapshot);
    order = mergeOlderConversationOrder(visibleTokens, order);
    if (hasConversationHistoryStartAnchor(snapshot)) {
      reachedHistoryStart = true;
      break;
    }
    if (attempt < scanLimit - 1) {
      await ctx.swipeDown({
        snapshot,
        maxDistancePx: BRANCH_TOPOLOGY_SWIPE_MAX_DISTANCE_PX,
      });
      swipeCount += 1;
    }
  }

  if (options.restoreBottom !== false) {
    const viewportSnapshot = snapshots.at(-1);
    for (let index = 0; index < swipeCount + 1; index += 1) {
      await ctx.swipeUp({
        snapshot: viewportSnapshot,
        maxDistancePx: BRANCH_TOPOLOGY_SWIPE_MAX_DISTANCE_PX,
      });
    }
  }
  if (!reachedHistoryStart) {
    throw new ScenarioPreconditionFailureError(
      `Conversation topology scan did not reach chat-history-start-anchor within ${scanLimit} viewports.`
    );
  }
  return buildConversationTopology(order, snapshots);
}

function hasConversationHistoryStartAnchor(snapshot) {
  return Boolean(findResourceIdInSnapshot(snapshot, "chat-history-start-anchor", {
    visibleOnly: true,
  }));
}

function findPrecedingUserToken(order, assistantIndex) {
  for (let index = assistantIndex - 1; index >= 0; index -= 1) {
    if (order[index].kind === "user") {
      return order[index];
    }
    if (order[index].kind === "assistant") {
      break;
    }
  }
  return null;
}

function findFollowingAssistantToken(order, userIndex) {
  for (let index = userIndex + 1; index < order.length; index += 1) {
    if (order[index].kind === "assistant") {
      return order[index];
    }
    if (order[index].kind === "user") {
      break;
    }
  }
  return null;
}

function createBranchTarget(topology, userToken, assistantToken, attachmentKind = null) {
  if (!userToken || !assistantToken) {
    return null;
  }
  const attachmentResourceIds = attachmentKind
    ? topology.attachmentsByUser.get(userToken.id)?.get(attachmentKind) || []
    : [];
  return {
    userId: userToken.id,
    assistantId: assistantToken.id,
    userState: userToken.state,
    assistantState: assistantToken.state,
    attachmentKind,
    attachmentResourceIds,
  };
}

function resolveBranchFixture(topology, options = {}) {
  if (topology.unresolvedAttachments.length > 0) {
    throw new ScenarioPreconditionFailureError(
      `Prepared attachment ids could not be associated with user turns: ${topology.unresolvedAttachments.join(", ")}.`
    );
  }
  if (topology.order.length === 0) {
    throw new ScenarioPreconditionFailureError("The prepared fixture conversation has no rendered messages.");
  }

  const trailingSwitchIndex = topology.order.length - 1;
  const trailingSwitch = topology.order[trailingSwitchIndex];
  if (trailingSwitch.kind !== "model_switch") {
    throw new ScenarioPreconditionFailureError(
      "The prepared fixture conversation must end with a trailing model-switch marker."
    );
  }
  const mainAssistant = topology.order[trailingSwitchIndex - 1];
  const mainUser = findPrecedingUserToken(topology.order, trailingSwitchIndex - 1);
  if (!mainAssistant || mainAssistant.kind !== "assistant" || !mainUser) {
    throw new ScenarioPreconditionFailureError(
      "The trailing model-switch marker must follow a completed main assistant turn."
    );
  }
  const main = createBranchTarget(topology, mainUser, mainAssistant);

  let reasoning = null;
  for (let index = trailingSwitchIndex - 2; index >= 0; index -= 1) {
    const candidate = topology.order[index];
    if (candidate.kind !== "assistant" || !topology.thoughtAssistantIds.has(candidate.id)) {
      continue;
    }
    reasoning = createBranchTarget(
      topology,
      findPrecedingUserToken(topology.order, index),
      candidate
    );
    if (reasoning) {
      break;
    }
  }

  const findAttachmentTarget = (kind) => {
    for (let index = topology.order.length - 1; index >= 0; index -= 1) {
      const user = topology.order[index];
      if (user.kind !== "user") {
        continue;
      }
      const resourceIds = topology.attachmentsByUser.get(user.id)?.get(kind) || [];
      if (resourceIds.length === 0) {
        continue;
      }
      const assistant = findFollowingAssistantToken(topology.order, index);
      return createBranchTarget(topology, user, assistant, kind);
    }
    return null;
  };

  const targets = {
    main,
    reasoning,
    image: findAttachmentTarget("image"),
    document: findAttachmentTarget("document"),
    audio: findAttachmentTarget("audio"),
  };
  const requiredTargets = ["main", "reasoning", "image", "document"];
  if (options.audioSupported) {
    requiredTargets.push("audio");
  }
  const missingTargets = requiredTargets.filter((kind) => !targets[kind]);
  if (missingTargets.length > 0) {
    throw new ScenarioPreconditionFailureError(
      `Prepared branch-regeneration fixture is missing required turns: ${missingTargets.join(", ")}.`
    );
  }

  for (const kind of requiredTargets) {
    const target = targets[kind];
    if (
      target.userState !== "complete"
      || target.assistantState !== "complete"
      || !topology.regenerateUserIds.has(target.userId)
    ) {
      throw new ScenarioPreconditionFailureError(
        `Prepared ${kind} turn must contain a completed user message, a completed assistant response, and a regeneration action.`
      );
    }
  }

  const indexByUserId = new Map(
    topology.order.map((token, index) => [token.kind === "user" ? token.id : null, index])
      .filter(([id]) => Boolean(id))
  );
  const orderedKinds = [
    ...(options.audioSupported ? ["audio"] : []),
    "document",
    "image",
    "reasoning",
    "main",
  ];
  const targetIndexes = orderedKinds.map((kind) => indexByUserId.get(targets[kind].userId));
  if (targetIndexes.some((index) => !Number.isInteger(index))) {
    throw new ScenarioPreconditionFailureError("Prepared fixture target ordering could not be resolved.");
  }
  for (let index = 1; index < targetIndexes.length; index += 1) {
    if (targetIndexes[index] <= targetIndexes[index - 1]) {
      throw new ScenarioPreconditionFailureError(
        `Prepared fixture order must be ${orderedKinds.join(" -> ")} -> model_switch.`
      );
    }
  }

  assertNoDuplicateMessageIds(topology);
  return {
    targets,
    trailingModelSwitchId: trailingSwitch.id,
  };
}

async function detectAudioAttachmentSupport(ctx) {
  const adbPath = resolveAdbPath();
  const menuButton = await waitForResourceId(adbPath, ctx.serial, ATTACH_MENU_BUTTON_RESOURCE_ID, {
    timeoutMs: 10_000,
    visibleOnly: true,
  });
  if (!menuButton.bounds) {
    throw new ScenarioPreconditionFailureError("The prepared chat attachment menu is not tappable.");
  }
  tapBounds(adbPath, ctx.serial, menuButton.bounds);
  await waitForResourceId(adbPath, ctx.serial, "chat-attachment-menu-sheet", {
    timeoutMs: 10_000,
    visibleOnly: true,
  });
  const snapshot = createUiSnapshot(adbPath, ctx.serial);
  const audioSupported = Boolean(findResourceIdInSnapshot(snapshot, "chat-attach-audio-button", {
    visibleOnly: true,
  }));
  await ctx.pressBack();
  await waitForNoResourceId(adbPath, ctx.serial, "chat-attachment-menu-sheet", {
    timeoutMs: 10_000,
  });
  return audioSupported;
}

async function findChatResourceWithScroll(ctx, resourceId, options = {}) {
  const adbPath = options.adbPath || resolveAdbPath();
  const readSnapshot = options.readSnapshot
    || (() => createUiSnapshot(adbPath, ctx.serial));
  const observeNow = () => {
    const snapshot = readSnapshot();
    const candidate = findResourceIdInSnapshot(snapshot, resourceId, { visibleOnly: true });
    return {
      node: candidate && (
        options.requireTapSafe !== true
        || isChatResourceTapSafe(snapshot, candidate)
      )
        ? candidate
        : null,
      snapshot,
    };
  };
  let observation = observeNow();
  if (observation.node) {
    return observation.node;
  }

  const maxSwipes = options.maxSwipes ?? BRANCH_FIXTURE_SCAN_LIMIT;
  for (let attempt = 0; attempt < maxSwipes; attempt += 1) {
    await ctx.swipeDown({ snapshot: observation.snapshot });
    observation = observeNow();
    if (observation.node) {
      return observation.node;
    }
  }
  for (let attempt = 0; attempt < maxSwipes; attempt += 1) {
    await ctx.swipeUp({ snapshot: observation.snapshot });
    observation = observeNow();
    if (observation.node) {
      return observation.node;
    }
  }
  throw new Error(
    withUiSummary(adbPath, ctx.serial, `Could not find chat resource id "${resourceId}" while scanning the conversation.`)
  );
}

function isChatResourceTapSafe(snapshot, node) {
  if (!hasPositiveBounds(node?.bounds)) {
    return false;
  }
  const viewport = findResourceIdInSnapshot(snapshot, CHAT_LIST_VIEWPORT_RESOURCE_ID, {
    visibleOnly: true,
  });
  if (!hasPositiveBounds(viewport?.bounds)) {
    return false;
  }
  const composer = findResourceIdInSnapshot(snapshot, "chat-input-bar-container", {
    visibleOnly: true,
  });
  const safeBottom = composer?.bounds?.top > viewport.bounds.top
    ? Math.min(viewport.bounds.bottom, composer.bounds.top)
    : viewport.bounds.bottom;
  return (
    node.bounds.left >= viewport.bounds.left
    && node.bounds.right <= viewport.bounds.right
    && node.bounds.top >= viewport.bounds.top
    && node.bounds.bottom <= safeBottom
  );
}

async function verifyCatalogSortSelection(ctx, options = {}) {
  const adbPath = options.adbPath ?? resolveAdbPath();
  const tapResource = options.tapVisibleResource ?? tapVisibleResource;
  // Establish one known selection, then change it. This also works when a previous run
  // left either preference selected; merely closing the panel cannot satisfy both checks.
  for (const [resourceId, labels] of [
    ["sort-option-downloads", MOST_DOWNLOADED_LABELS],
    ["sort-option-likes", MOST_POPULAR_LABELS],
  ]) {
    await tapResource(ctx, MODELS_SORT_TOGGLE_RESOURCE_ID);
    await tapResource(ctx, resourceId);
    const { match, snapshot } = await waitForSnapshotMatch(
      adbPath,
      ctx.serial,
      options,
      (candidateSnapshot) => {
        // Check closure using the entire hierarchy so inverted Glass bounds cannot
        // masquerade as a closed panel. The selected value itself must be visible.
        if (findResourceIdInSnapshot(candidateSnapshot, MODELS_SORT_PANEL_RESOURCE_ID)) {
          return null;
        }
        const toggle = findResourceIdInSnapshot(candidateSnapshot, MODELS_SORT_TOGGLE_RESOURCE_ID, {
          visibleOnly: true,
        });
        return toggle && labels.some((label) => matchesUiFragment(toggle, label)) ? toggle : null;
      }
    );
    if (!match) {
      throw new Error(withUiSnapshotSummary(
        snapshot,
        `Sort selection did not update after tapping "${resourceId}".`
      ));
    }
  }
}

async function tapVisibleResource(ctx, resourceId, options = {}) {
  const adbPath = resolveAdbPath();
  let node;
  if (options.allowScroll) {
    const maxSwipes = options.maxSwipes ?? 12;
    for (let attempt = 0; attempt <= maxSwipes; attempt += 1) {
      const snapshot = createUiSnapshot(adbPath, ctx.serial);
      node = findResourceIdInSnapshot(snapshot, resourceId, { visibleOnly: true });
      if (node) {
        break;
      }
      if (attempt < maxSwipes) {
        await ctx.swipeUp();
      }
    }
  } else {
    node = await waitForResourceId(adbPath, ctx.serial, resourceId, {
      timeoutMs: options.timeoutMs ?? 15_000,
      visibleOnly: true,
    });
  }
  if (!node?.bounds || !node.enabled) {
    throw new Error(`Resource id "${resourceId}" is not enabled and tappable.`);
  }
  tapBounds(adbPath, ctx.serial, node.bounds);
  await delay(options.afterTapDelayMs ?? 250);
}

async function startBranchRegeneration(ctx, target) {
  const regenerateResourceId = `regenerate-message-${target.userId}`;
  const regenerateButton = await findChatResourceWithScroll(ctx, regenerateResourceId, {
    requireTapSafe: true,
  });
  if (!regenerateButton.bounds || !regenerateButton.enabled) {
    throw new Error(`Regeneration action for user message ${target.userId} is not enabled.`);
  }
  tapBounds(resolveAdbPath(), ctx.serial, regenerateButton.bounds);
  await waitForResourceId(resolveAdbPath(), ctx.serial, "chat-regeneration-mode", {
    timeoutMs: 15_000,
    visibleOnly: true,
  });
  await tapVisibleResource(ctx, "chat-primary-action-send", {
    timeoutMs: 15_000,
    afterTapDelayMs: 0,
  });
}

function findVisibleAssistantTokens(snapshot) {
  return findResourcePrefixNodesInSnapshot(snapshot, "assistant-message-state-", {
    visibleOnly: true,
  })
    .map(extractConversationToken)
    .filter(Boolean);
}

function hasAssistantPartialSurface(snapshot, assistantId) {
  const content = findResourceIdInSnapshot(snapshot, `assistant-message-content-${assistantId}`, {
    visibleOnly: true,
  });
  if (content && `${content.text || content.contentDesc || ""}`.trim()) {
    return "content";
  }
  const thought = findResourceIdInSnapshot(snapshot, `thought-toggle-${assistantId}`, {
    visibleOnly: true,
  });
  return thought ? "thought" : null;
}

function resolveAndroidQaGenerationGateObservation(snapshot, options) {
  const phase = options.phase;
  const markerPrefix = `chat-qa-generation-gate-${phase}-`;
  const markerNodes = findResourcePrefixNodesInSnapshot(snapshot, markerPrefix, {
    visibleOnly: true,
  });
  if (markerNodes.length === 0) {
    return null;
  }
  if (markerNodes.length !== 1) {
    throw new ScenarioPreconditionFailureError(
      `Expected one active ${phase} QA gate marker, observed ${markerNodes.length}.`
    );
  }
  const markerResourceId = normalizeAndroidResourceId(markerNodes[0].resourceId);
  const assistantId = markerResourceId.slice(markerPrefix.length);
  if (!assistantId || options.baselineAssistantIds.has(assistantId)) {
    throw new ScenarioPreconditionFailureError(
      `The ${phase} QA gate is not tied to a new branch assistant.`
    );
  }

  const assistant = findVisibleAssistantTokens(snapshot).find((token) => token.id === assistantId);
  const stopButton = findResourceIdInSnapshot(snapshot, "chat-primary-action-stop", {
    visibleOnly: true,
  });
  if (!assistant || assistant.state !== "streaming" || !stopButton?.bounds || !stopButton.enabled) {
    return null;
  }

  const surface = hasAssistantPartialSurface(snapshot, assistantId);
  if (phase === "before-first-output" && surface) {
    throw new ScenarioPreconditionFailureError(
      `Assistant ${assistantId} exposed ${surface} while the before-first-output QA gate was active.`
    );
  }
  const waiting = findResourceIdInSnapshot(snapshot, `assistant-waiting-${assistantId}`, {
    visibleOnly: true,
  });
  if (phase === "before-first-output" && (!waiting?.bounds || !waiting.contentDesc?.trim())) {
    return null;
  }
  if (phase === "after-first-durable-output" && (!surface || waiting)) {
    return null;
  }

  return {
    assistantId,
    markerResourceId,
    observedAt: new Date().toISOString(),
    phase,
    snapshot,
    stopBounds: stopButton.bounds,
    surface,
    waitingVisible: Boolean(waiting),
  };
}

async function armAndroidQaGenerationGate(ctx, phase) {
  const resourceId = `chat-qa-arm-${phase}`;
  try {
    await tapVisibleResource(ctx, resourceId, {
      timeoutMs: 10_000,
      afterTapDelayMs: 0,
    });
    await waitForResourceId(
      resolveAdbPath(),
      ctx.serial,
      `chat-qa-generation-armed-${phase}`,
      { timeoutMs: 10_000, visibleOnly: true }
    );
  } catch (error) {
    throw new ScenarioPreconditionFailureError(
      `The installed APK does not expose the required ${phase} Android QA generation gate: ${error.message}`
    );
  }
}

function persistBranchObservationSnapshot(label, snapshot) {
  const evidenceRoot = path.join(artifactsRoot, BRANCH_EVIDENCE_DIRECTORY);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const uiDumpPath = path.join(
    evidenceRoot,
    `${sanitizeArtifactStem(label)}-observation.xml`
  );
  fs.writeFileSync(uiDumpPath, snapshot.xml);
  return uiDumpPath;
}

async function interruptObservedBranchGeneration(ctx, options) {
  const adbPath = resolveAdbPath();
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    ctx.serial,
    {
      timeoutMs: options.timeoutMs
        ?? (options.phase === "after-first-durable-output" ? BRANCH_PARTIAL_TIMEOUT_MS : 30_000),
      pollIntervalMs: 200,
    },
    (candidateSnapshot) => resolveAndroidQaGenerationGateObservation(candidateSnapshot, options)
  );
  if (!match) {
    throw new ScenarioPreconditionFailureError(
      withUiSnapshotSummary(
        snapshot,
        `The required ${options.phase} Android QA generation gate was not observed.`
      )
    );
  }

  if (options.mode === "force-stop") {
    forceStopScenarioApp(adbPath, ctx.serial);
  } else if (options.mode === "tap-stop") {
    tapBounds(adbPath, ctx.serial, match.stopBounds);
  } else {
    throw new Error(`Unsupported branch interruption mode ${options.mode}.`);
  }

  const uiDumpPath = persistBranchObservationSnapshot(
    options.evidenceLabel,
    match.snapshot
  );
  if (options.mode === "tap-stop") {
    await delay(250);
  }
  return {
    assistantId: match.assistantId,
    interruptedAt: new Date().toISOString(),
    markerResourceId: match.markerResourceId,
    uiDumpPath,
    observedAt: match.observedAt,
    phase: match.phase,
    surface: match.surface,
    waitingVisible: match.waitingVisible,
  };
}

function resolveReasoningAuthoritativeClearConfiguration(snapshot) {
  const reasoningOff = findResourceIdInSnapshot(
    snapshot,
    "reasoning-effort-off",
    { visibleOnly: true }
  );
  if (!reasoningOff) {
    throw new Error("reasoning-effort-off is not visible");
  }
  if (!reasoningOff.bounds) {
    throw new Error("reasoning-effort-off has no tap bounds");
  }

  if (!reasoningOff.enabled) {
    return {
      reasoningEffort: "unsupported",
      requiresSelection: false,
      verifiedSelected: false,
      verifiedUnsupported: true,
    };
  }

  return {
    reasoningEffort: "off",
    requiresSelection: !reasoningOff.selected,
    verifiedSelected: reasoningOff.selected,
    verifiedUnsupported: false,
  };
}

async function disableReasoningForAuthoritativeClear(ctx, options = {}) {
  const adbPath = options.adbPath ?? resolveAdbPath();
  const tapResource = options.tapVisibleResource ?? tapVisibleResource;
  const waitForResource = options.waitForResourceId ?? waitForResourceId;
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const tap = options.tapBounds ?? tapBounds;
  const waitForMatch = options.waitForSnapshotMatch ?? waitForSnapshotMatch;
  const waitForAbsent = options.waitForNoResourceId ?? waitForNoResourceId;
  try {
    await tapResource(ctx, "chat-header-model-controls", {
      timeoutMs: 10_000,
    });
    await waitForResource(adbPath, ctx.serial, "model-parameters-sheet", {
      timeoutMs: 10_000,
      visibleOnly: true,
    });
    await waitForResource(adbPath, ctx.serial, "reasoning-effort-off", {
      timeoutMs: 10_000,
      visibleOnly: true,
    });
    const snapshot = createSnapshot(adbPath, ctx.serial);
    const configuration = resolveReasoningAuthoritativeClearConfiguration(snapshot);
    if (configuration.requiresSelection) {
      const reasoningOff = findResourceIdInSnapshot(
        snapshot,
        "reasoning-effort-off",
        { visibleOnly: true }
      );
      tap(adbPath, ctx.serial, reasoningOff.bounds);
      const { match, snapshot: settledSnapshot } = await waitForMatch(
        adbPath,
        ctx.serial,
        { timeoutMs: 10_000, pollIntervalMs: 250 },
        (candidateSnapshot) => {
          const candidate = findResourceIdInSnapshot(
            candidateSnapshot,
            "reasoning-effort-off",
            { visibleOnly: true }
          );
          return candidate?.selected ? candidate : null;
        }
      );
      if (!match) {
        throw new Error(withUiSnapshotSummary(settledSnapshot, "Reasoning-off selection did not settle."));
      }
    }
    await tapResource(ctx, "model-parameters-sheet-close-button", {
      timeoutMs: 10_000,
    });
    await waitForAbsent(adbPath, ctx.serial, "model-parameters-sheet", {
      timeoutMs: 10_000,
    });
    return configuration.reasoningEffort === "off"
      ? {
          reasoningEffort: "off",
          verifiedSelected: true,
          verifiedUnsupported: false,
        }
      : {
          reasoningEffort: "unsupported",
          verifiedSelected: false,
          verifiedUnsupported: true,
        };
  } catch (error) {
    throw new ScenarioPreconditionFailureError(
      `Reasoning authoritative-clear requires an optional reasoning-off control: ${error.message}`
    );
  }
}

function createBranchRegenerationBaseline(topology, targetUserId) {
  const targetUserIndex = topology.order.findIndex(
    (token) => token.kind === "user" && token.id === targetUserId
  );
  if (targetUserIndex < 0) {
    throw new ScenarioPreconditionFailureError(
      `Branch-regeneration target user ${targetUserId} is missing from the pre-operation topology.`
    );
  }

  const previousAssistant = topology.order[targetUserIndex + 1];
  if (!previousAssistant || previousAssistant.kind !== "assistant") {
    throw new ScenarioPreconditionFailureError(
      `Branch-regeneration target user ${targetUserId} has no directly adjacent assistant before regeneration.`
    );
  }

  return {
    targetUserId,
    previousAssistantId: previousAssistant.id,
    assistantIds: new Set(topology.assistants.keys()),
  };
}

function resolveBranchRegenerationReplacement(topology, baseline) {
  const targetUserIndex = topology.order.findIndex(
    (token) => token.kind === "user" && token.id === baseline.targetUserId
  );
  if (targetUserIndex < 0) {
    throw new Error(
      `Branch-regeneration target user ${baseline.targetUserId} disappeared after regeneration.`
    );
  }

  const replacement = topology.order[targetUserIndex + 1];
  if (!replacement || replacement.kind !== "assistant") {
    throw new Error(
      `Branch regeneration did not create an assistant directly adjacent to target user ${baseline.targetUserId}.`
    );
  }
  if (baseline.assistantIds.has(replacement.id)) {
    throw new Error(
      `Branch regeneration reused pre-operation assistant ${replacement.id} for target user ${baseline.targetUserId}.`
    );
  }
  if (replacement.state !== "complete") {
    throw new Error(
      `Branch-regeneration assistant ${replacement.id} ended in ${replacement.state} instead of complete.`
    );
  }

  assertMessageIdAbsent(topology, baseline.previousAssistantId);
  return replacement;
}

function assertAuthoritativeThoughtClear({
  beforeTopology,
  topology,
  baseline,
  replacementAssistantId,
}) {
  if (!beforeTopology.thoughtAssistantIds.has(baseline.previousAssistantId)) {
    throw new ScenarioPreconditionFailureError(
      `Reasoning-clear target assistant ${baseline.previousAssistantId} has no thought surface before regeneration.`
    );
  }

  const replacement = resolveBranchRegenerationReplacement(topology, baseline);
  if (replacement.id !== replacementAssistantId) {
    throw new Error(
      `Expected authoritative reasoning assistant ${replacementAssistantId}, observed ${replacement.id}.`
    );
  }
  if (topology.thoughtAssistantIds.has(replacementAssistantId)) {
    throw new Error(
      `Authoritative reasoning assistant ${replacementAssistantId} still exposes thought content after clear.`
    );
  }

  return {
    replacedThoughtAbsent: !topology.thoughtAssistantIds.has(baseline.previousAssistantId),
    replacementThoughtAbsent: !topology.thoughtAssistantIds.has(replacementAssistantId),
  };
}

async function prepareBranchRegeneration(ctx, target, options = {}) {
  // Scan from the latest turn. Locating an old attachment can scroll its reply
  // below the viewport, and the history scan only reads towards older turns.
  const scan = options.scan || scanConversationTopology;
  const beforeTopology = await scan(ctx);
  const baseline = createBranchRegenerationBaseline(beforeTopology, target.userId);
  if (target.attachmentKind) {
    const verifyVisible = options.verifyVisible || assertTargetAttachmentVisible;
    await verifyVisible(ctx, target, target.attachmentKind);
  }
  return { beforeTopology, baseline };
}

async function completeBranchRegeneration(ctx, target) {
  const { beforeTopology, baseline } = await prepareBranchRegeneration(ctx, target);
  await startBranchRegeneration(ctx, target);
  await waitForRegenerationModeToClose(ctx, {
    timeoutMs: BRANCH_GENERATION_TIMEOUT_MS,
  });
  const topology = await scanConversationTopology(ctx);
  const replacement = resolveBranchRegenerationReplacement(topology, baseline);
  return {
    assistantId: replacement.id,
    baseline,
    beforeTopology,
    topology,
  };
}

async function waitForRegenerationModeToClose(ctx, options = {}) {
  const adbPath = resolveAdbPath();
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    ctx.serial,
    { timeoutMs: options.timeoutMs ?? 30_000, pollIntervalMs: 500 },
    (candidateSnapshot) => {
      const mode = findResourceIdInSnapshot(candidateSnapshot, "chat-regeneration-mode", {
        visibleOnly: true,
      });
      const send = findResourceIdInSnapshot(candidateSnapshot, "chat-primary-action-send", {
        visibleOnly: true,
      });
      return !mode && send ? { settled: true } : null;
    }
  );
  if (!match) {
    throw new Error(withUiSnapshotSummary(snapshot, "Regeneration mode did not settle back to the composer."));
  }
}

async function waitForExactAssistantState(ctx, assistantId, state) {
  const resourceId = `assistant-message-state-${state}-${assistantId}`;
  await waitForResourceId(resolveAdbPath(), ctx.serial, resourceId, {
    timeoutMs: 30_000,
    visibleOnly: true,
  });
}

function forceStopScenarioApp(adbPath, serial) {
  runChecked(adbPath, ["-s", serial, "shell", "am", "force-stop", appPackageName]);
  sleepSync(500);
  const pid = runCapture(adbPath, ["-s", serial, "shell", "pidof", appPackageName], {
    allowFailure: true,
  }).trim();
  if (pid) {
    throw new Error(`App process is still running after force-stop (${pid}).`);
  }
}

async function relaunchScenarioApp(ctx) {
  const adbPath = resolveAdbPath();
  runChecked(adbPath, [
    "-s",
    ctx.serial,
    "shell",
    "monkey",
    "-p",
    appPackageName,
    "-c",
    "android.intent.category.LAUNCHER",
    "1",
  ]);
  await ctx.ensureAppVisible();
  await ctx.dismissDebuggerBanner();
  await waitForModelWarmupToSettleIfPresent(adbPath, ctx.serial);
}

async function relaunchScenarioAppAndOpenThread(ctx, threadId) {
  await relaunchScenarioApp(ctx);
  await ensureBranchThreadOpen(ctx, threadId);
}

function assertAssistantState(topology, assistantId, expectedState) {
  const assistant = assistantId ? topology.assistants.get(assistantId) : null;
  if (!assistant || assistant.state !== expectedState) {
    throw new Error(
      `Expected assistant ${assistantId} in state ${expectedState}, observed ${assistant?.state || "absent"}.`
    );
  }
}

function assertMessageIdAbsent(topology, messageId) {
  if (!messageId) {
    return;
  }
  if (
    topology.users.has(messageId)
    || topology.assistants.has(messageId)
    || topology.modelSwitches.has(messageId)
    || topology.thoughtAssistantIds.has(messageId)
  ) {
    throw new Error(`Replaced message ${messageId} is still present in the conversation.`);
  }
}

function assertNoDuplicateMessageIds(topology) {
  if (topology.duplicateResourceIds.length > 0) {
    throw new Error(
      `Duplicate message resources are visible: ${topology.duplicateResourceIds.join(", ")}.`
    );
  }
  const keys = topology.order.map((token) => token.key);
  const duplicateKeys = keys.filter((key, index) => keys.indexOf(key) !== index);
  if (duplicateKeys.length > 0) {
    throw new Error(`Duplicate message ids are present in conversation order: ${[...new Set(duplicateKeys)].join(", ")}.`);
  }
}

function assertTrailingModelSwitchTopology(topology, mainTarget, modelSwitchId) {
  const switchIndex = topology.order.findIndex(
    (token) => token.kind === "model_switch" && token.id === modelSwitchId
  );
  if (switchIndex !== topology.order.length - 1) {
    throw new Error(`Model-switch ${modelSwitchId} is not the trailing conversation item.`);
  }
  const assistant = topology.order[switchIndex - 1];
  const user = findPrecedingUserToken(topology.order, switchIndex - 1);
  if (
    assistant?.kind !== "assistant"
    || assistant.id !== mainTarget.assistantId
    || assistant.state !== "complete"
    || user?.id !== mainTarget.userId
  ) {
    throw new Error("The original main assistant branch before the trailing model-switch is not intact.");
  }
}

function assertTargetAttachment(topology, target, kind) {
  const resourceIds = topology.attachmentsByUser.get(target.userId)?.get(kind) || [];
  if (resourceIds.length === 0) {
    throw new Error(`Prepared ${kind} attachment disappeared from user message ${target.userId}.`);
  }
  const expected = target.attachmentResourceIds || [];
  if (expected.length > 0 && !expected.every((resourceId) => resourceIds.includes(resourceId))) {
    throw new Error(`Prepared ${kind} attachment identity changed during branch regeneration.`);
  }
}

function resolveTargetAttachmentIds(target, kind) {
  const prefix = `message-attachment-${kind}-${target.userId}-`;
  const attachmentIds = (target.attachmentResourceIds || []).map((resourceId) => {
    if (!resourceId.startsWith(prefix) || resourceId.length === prefix.length) {
      throw new ScenarioPreconditionFailureError(
        `Prepared ${kind} attachment resource ${resourceId} does not encode a stable attachment identity.`
      );
    }
    return resourceId.slice(prefix.length);
  });
  if (attachmentIds.length === 0) {
    throw new ScenarioPreconditionFailureError(
      `Prepared ${kind} target ${target.userId} has no attachment identities.`
    );
  }
  return attachmentIds;
}

function assertPreparedAttachmentGenerationEvidence(snapshot, target, assistantId, kind) {
  const generationResourceId = `chat-prepared-generation-${target.userId}-${assistantId}`;
  if (!findResourceIdInSnapshot(snapshot, generationResourceId, { visibleOnly: true })) {
    throw new ScenarioPreconditionFailureError(
      `Prepared-generation evidence for user ${target.userId} and assistant ${assistantId} is absent or stale.`
    );
  }

  const attachmentIds = resolveTargetAttachmentIds(target, kind);
  const evidencePrefix = `chat-prepared-attachment-${assistantId}-`;
  const expectedMarkers = attachmentIds
    .map((attachmentId) => `${kind}-${attachmentId}`)
    .sort((left, right) => left.localeCompare(right));
  const observedMarkers = [...new Set(
    findResourcePrefixNodesInSnapshot(snapshot, evidencePrefix, { visibleOnly: true })
      .map((node) => normalizeAndroidResourceId(node.resourceId).slice(evidencePrefix.length))
      .filter(Boolean)
  )].sort((left, right) => left.localeCompare(right));
  if (!areExactStringArraysEqual(observedMarkers, expectedMarkers)) {
    throw new ScenarioPreconditionFailureError(
      `Final prepared request for assistant ${assistantId} has non-exact attachment evidence; expected ${expectedMarkers.join(", ")}, observed ${observedMarkers.join(", ") || "none"}.`
    );
  }
  return attachmentIds;
}

async function assertTargetAttachmentVisible(ctx, target, kind) {
  const resourceId = target.attachmentResourceIds?.[0];
  if (!resourceId) {
    throw new ScenarioPreconditionFailureError(
      `Prepared ${kind} target has no stable attachment resource id.`
    );
  }
  await findChatResourceWithScroll(ctx, resourceId);
}

async function confirmAndroidDialog(ctx) {
  const button = await waitForResourceId(
    resolveAdbPath(),
    ctx.serial,
    ANDROID_DIALOG_POSITIVE_BUTTON_RESOURCE_ID,
    { timeoutMs: 10_000, visibleOnly: true }
  );
  if (!button.bounds || !button.enabled) {
    throw new Error("Android confirmation dialog is not enabled and tappable.");
  }
  tapBounds(resolveAdbPath(), ctx.serial, button.bounds);
  await delay(500);
}

async function tapConversationDelete(ctx, threadId) {
  const adbPath = resolveAdbPath();
  const deleteResourceId = `delete-conversation-${threadId}`;
  const button = await waitForResourceId(adbPath, ctx.serial, deleteResourceId, {
    timeoutMs: HOME_ROUTE_TIMEOUT_MS,
    visibleOnly: true,
  });
  if (!button.bounds || !button.enabled) {
    throw new Error(`Delete control for conversation ${threadId} is not enabled and tappable.`);
  }
  tapBounds(adbPath, ctx.serial, button.bounds);
  const snapshot = createUiSnapshot(adbPath, ctx.serial);
  const resourceConfirm = findResourceIdInSnapshot(
    snapshot,
    ANDROID_DIALOG_POSITIVE_BUTTON_RESOURCE_ID,
    { visibleOnly: true }
  );
  if (resourceConfirm) {
    await confirmAndroidDialog(ctx);
    return;
  }
  await ctx.tapAnyText(DELETE_LABELS, { timeoutMs: 10_000 });
}

async function assertRecentConversationAbsent(ctx, threadId) {
  const resourceId = `recent-conversation-${threadId}`;
  await waitForNoResourceId(resolveAdbPath(), ctx.serial, resourceId, {
    timeoutMs: 15_000,
  });
}

function selectScenarios(scenarios, options) {
  if (options.scenario) {
    return scenarios.filter((scenario) => scenario.id === options.scenario);
  }

  const requestedPack = options.pack || DEFAULT_SCENARIO_PACK;
  if (requestedPack === "all") {
    // Prepared scenarios depend on in-memory app state set up manually by the tester, so keep
    // them out of broad automated packs. They remain available by direct id or pack name.
    const explicitStateMutationScenarioIds = new Set([
      ...PREPARED_ATTACHMENT_SCENARIOS,
      ...PREPARED_ATTACHMENT_SEND_SCENARIOS,
      ...STORAGE_SCENARIOS,
      ...BRANCH_REGENERATION_SCENARIOS,
      ...DOCUMENT_SCENARIOS,
      ...DOCUMENT_BENCHMARK_SCENARIOS,
      ...STATE_MUTATING_CATALOG_SCENARIOS,
      "chat-keyboard",
      "runtime-inference-lifecycle",
      "runtime-model-resources",
      "runtime-stage3",
      "runtime-local-tools",
      "runtime-document-retrieval",
      "runtime-document-index-publication",
      "runtime-local-tts-tokens",
      "runtime-local-tts-continuous",
      "runtime-local-tts-playback",
      "runtime-stage7-recording",
      "runtime-stage7-import",
      "runtime-stage7-audio-input",
      "runtime-stage7-voices",
      "runtime-stage7-phonemizer",
      "runtime-stage7-reference",
      "native-glass-theme-matrix",
      "foreground-service-notification-states",
    ]);
    return scenarios.filter((scenario) => !explicitStateMutationScenarioIds.has(scenario.id));
  }

  const scenarioIds = SCENARIO_PACK_SCENARIOS[requestedPack];
  if (!scenarioIds) {
    return [];
  }

  const scenariosById = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  return scenarioIds
    .map((scenarioId) => scenariosById.get(scenarioId))
    .filter(Boolean);
}

async function goToHome(ctx, options = {}) {
  await ctx.ensureAppVisible();
  await ctx.dismissDebuggerBanner();

  const resolveAdb = options.resolveAdbPath || resolveAdbPath;
  const findNodeNow = options.findAnyNodeNow || findAnyNodeNow;
  const reachHome = options.tryReachHome || tryReachHome;
  const adbPath = resolveAdb();
  const homeVisibleNow = await findNodeNow(adbPath, ctx.serial, HOME_SECTION_LABELS, {
    visibleOnly: true,
  });

  if (homeVisibleNow) {
    await ctx.expectAnyText(APP_TITLE_LABELS, { timeoutMs: 5_000 });
    return;
  }

  try {
    await ctx.expectAnyText(HOME_SECTION_LABELS, { timeoutMs: 8_000 });
  } catch {
    const reachedHome = await reachHome(ctx);

    if (!reachedHome) {
      const finalHomeVisible = await findNodeNow(adbPath, ctx.serial, HOME_SECTION_LABELS, {
        visibleOnly: true,
      });
      if (finalHomeVisible) {
        return;
      }

      throw new Error(withUiSummary(adbPath, ctx.serial, "Timed out returning to Home from the current route."));
    }

    await ctx.expectAnyText(HOME_SECTION_LABELS, { timeoutMs: 15_000 });
  }

  await ctx.expectAnyText(APP_TITLE_LABELS);
}

async function ensureLoadedModelTextFallbackPrecondition(ctx) {
  await goToHome(ctx);

  const adbPath = resolveAdbPath();
  await waitForModelWarmupToSettleIfPresent(adbPath, ctx.serial);
  const noModelNode = await findAnyNodeNow(
    adbPath,
    ctx.serial,
    NO_MODEL_STATE_LABELS,
    { visibleOnly: true }
  );

  if (noModelNode) {
    throw new ScenarioSkipError(
      "Loaded text-only attachment fallback smoke requires an already loaded text-only model or a loaded vision model with missing/failed/ambiguous projector state. The no-model fallback is covered separately and is not sufficient for this vision gate."
    );
  }
}

async function hideOptionalChatQaControls(ctx, adbPath) {
  // A fast reply can push the sent bubble above the viewport under the QA controls.
  // Some QA builds expose only markers and have no hide action.
  const hide = findResourceIdInSnapshot(
    createUiSnapshot(adbPath, ctx.serial),
    "chat-qa-hide-generation-evidence",
    { visibleOnly: true }
  );
  if (hide?.enabled && hide.clickable && matchesLabel(hide, CHAT_QA_HIDE_EVIDENCE_ACCESSIBILITY_LABEL)) {
    await hideChatQaEvidenceForVisualCapture(ctx, { adbPath });
  }
}

async function sendTextOnlyFallbackSmokeMessage(ctx, adbPath, prompt) {
  await hideOptionalChatQaControls(ctx, adbPath);
  await ctx.tapAnyText(CHAT_INPUT_LABELS, {
    allowBottomOverlay: true,
    timeoutMs: 5_000,
  });
  await inputFocusedTextAndConfirm(adbPath, ctx.serial, prompt);
  await waitForEnabledAnyNode(
    adbPath,
    ctx.serial,
    CHAT_SEND_LABELS,
    { timeoutMs: ENABLED_ACTION_SETTLE_TIMEOUT_MS }
  );

  await ctx.tapAnyText(CHAT_SEND_LABELS, {
    allowBottomOverlay: true,
    timeoutMs: 5_000,
    afterTapDelayMs: 0,
  });
  await waitForTextOnlyFallbackReply(ctx, adbPath, prompt);
}

async function waitForTextOnlyFallbackReply(ctx, adbPath, prompt) {
  const { serial } = ctx;
  let deadline = Date.now() + 10_000;
  let assistantId = null;
  let sent = false;
  let swipes = 0;
  while (Date.now() < deadline) {
    const snapshot = createUiSnapshot(adbPath, serial);
    const visiblePrompt = findTextOnlySentMessageNode(snapshot, prompt);
    if (!sent && visiblePrompt && !findPromptInComposerInputNode(snapshot, prompt)) {
      sent = true;
      deadline = Date.now() + 45_000;
    }
    if (sent) {
      const observation = observeTextOnlyFallbackReply(snapshot, prompt, assistantId);
      if (observation.response) return observation.response;
      assistantId = observation.assistantId;
    }
    // A fast reply can finish between dumps. Scroll back to prove the pair,
    // never accept an unbound answer or the chat title as a substitute.
    if (!assistantId && !visiblePrompt && swipes < 3
      && findResourceIdInSnapshot(snapshot, CHAT_LIST_VIEWPORT_RESOURCE_ID, { visibleOnly: true })
      && findVisibleAssistantTokens(snapshot).some((token) => token.state === "complete")) {
      await ctx.swipeDown({ snapshot });
      swipes += 1;
      continue;
    }

    await delay(sent ? 800 : 500);
  }

  throw new Error(
    withUiSummary(
      adbPath,
      serial,
      sent ? `Timed out waiting for a non-empty assistant response after text-only fallback prompt "${prompt}".`
        : `Timed out waiting for text-only fallback prompt "${prompt}" to appear as a sent chat message with the composer cleared.`
    )
  );
}

function findTextOnlySentMessageNode(snapshot, prompt) {
  return findMatchingNodes(snapshot, prompt, { visibleOnly: true })
    .find((node) => !isComposerInputNode(node)
      && !isResourceId(node, "chat-header-title")
      && node.clickable !== true) ?? null;
}

function observeTextOnlyFallbackReply(snapshot, prompt, assistantId = null) {
  if (findPromptInComposerInputNode(snapshot, prompt)) return { assistantId, response: null };
  const sent = findTextOnlySentMessageNode(snapshot, prompt);
  // Bind only while both bubbles are visible in this new chat. A long answer
  // may push the prompt out of view before its final frame.
  if (!assistantId && sent) {
    const replies = findResourcePrefixNodesInSnapshot(snapshot, "assistant-message-state-", { visibleOnly: true })
      .filter((node) => node.bounds.top > sent.bounds.bottom)
      .map(extractConversationToken)
      .filter((token) => token && (token.state === "streaming" || token.state === "complete"));
    if (replies.length === 1) assistantId = replies[0].id;
  }
  if (!assistantId) return { assistantId, response: null };
  const complete = findResourceIdInSnapshot(snapshot, `assistant-message-state-complete-${assistantId}`, { visibleOnly: true });
  const content = findResourceIdInSnapshot(snapshot, `assistant-message-content-${assistantId}`, { visibleOnly: true });
  if (!complete || !content || !containsBounds(complete.bounds, content.bounds)) return { assistantId, response: null };
  const response = findPreparedAssistantResponseNode(snapshot, { promptMatch: { node: sent } }, prompt);
  return { assistantId, response: response && containsBounds(content.bounds, response.bounds) ? response : null };
}

function findPromptInComposerInputNode(snapshot, prompt) {
  return findMatchingNodes(snapshot, prompt, { visibleOnly: true })
    .find(isComposerInputNode) ?? null;
}

function isComposerInputNode(node) {
  const contentDescription = normalizeUiLabel(node?.contentDesc);
  return CHAT_INPUT_LABELS.some((label) => contentDescription.includes(normalizeUiLabel(label)));
}

async function tryReachHome(ctx, maxAttempts = 4) {
  const adbPath = resolveAdbPath();

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const blockingDialogAction = await dismissBlockingSystemDialogIfPresent(adbPath, ctx.serial);
    if (blockingDialogAction) {
      if (blockingDialogAction === "close-app") {
        await ctx.pressHome();
        await ctx.ensureAppVisible();
      }
      continue;
    }

    const downloadWarning = await findAnyNodeNow(adbPath, ctx.serial, DOWNLOAD_WARNING_TITLE_LABELS, {
      visibleOnly: true,
    });
    if (downloadWarning) {
      await ctx.tapAnyText(DOWNLOAD_WARNING_CANCEL_LABELS, {
        timeoutMs: 5_000,
        allowBottomOverlay: true,
      });
      continue;
    }

    const homeSectionNode = await findAnyNodeNow(adbPath, ctx.serial, HOME_SECTION_LABELS, {
      visibleOnly: true,
    });
    if (homeSectionNode) {
      return true;
    }

    const pocketAiLauncherNode = await findNodeNow(adbPath, ctx.serial, "Pocket AI", {
      visibleOnly: true,
    });
    if (pocketAiLauncherNode) {
      await ctx.tapAnyText(APP_TITLE_LABELS, { afterTapDelayMs: 1_500, timeoutMs: 5_000 });
      continue;
    }

    const homeNode = await findAnyNodeNow(adbPath, ctx.serial, HOME_TAB_LABELS, {
      visibleOnly: true,
    });
    if (homeNode) {
      const modelCatalogVisible = await findAnyNodeNow(adbPath, ctx.serial, MODEL_CATALOG_LABELS, {
        visibleOnly: true,
      });
      await ctx.tapBottomTab(HOME_TAB_LABELS, {
        afterTapDelayMs: modelCatalogVisible
          ? MODEL_CATALOG_EXIT_QUIET_DELAY_MS
          : BOTTOM_TAB_ACTION_QUIET_DELAY_MS,
      });
      continue;
    }

    if (attempt < maxAttempts - 1) {
      await ctx.pressBack();
      await ctx.dismissDebuggerBanner();
    }
  }

  return false;
}

async function goToSettings(ctx, options = {}) {
  const goHome = options.goToHome || goToHome;
  const navigateBottomTab = options.tapBottomTabResourceUntilSelected
    || tapBottomTabResourceUntilSelected;
  const waitForWarmup = options.waitForModelWarmup || (async (targetCtx) => {
    await waitForModelWarmupToSettleIfPresent(resolveAdbPath(), targetCtx.serial);
  });

  await goHome(ctx);
  await waitForWarmup(ctx);
  await navigateBottomTab(
    ctx,
    BOTTOM_TAB_RESOURCE_IDS.settings,
    TAB_DESTINATION_RESOURCE_IDS.settings,
    { timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS }
  );
}

async function goToModelCatalog(ctx, options = {}) {
  const goHome = options.goToHome || goToHome;
  const waitForWarmup = options.waitForModelWarmup || (async (targetCtx) => {
    await waitForModelWarmupToSettleIfPresent(resolveAdbPath(), targetCtx.serial);
  });

  await goHome(ctx);
  await waitForWarmup(ctx);
  await tapBottomTabUntilVisible(ctx, MODELS_TAB_LABELS, MODEL_CATALOG_LABELS);
}

async function restoreLanguageAfterScenario(
  ctx,
  originalLanguageLabel,
  alternateLanguageLabel,
  restoredHomeLabel,
  options = {}
) {
  const goSettings = options.goToSettings || goToSettings;
  const resolveAdb = options.resolveAdbPath || resolveAdbPath;
  const findNodeNow = options.findAnyNodeNow || findAnyNodeNow;
  const scrollToText = options.scrollToAnyText || scrollToAnyText;

  await goSettings(ctx);
  await scrollToText(ctx, [...originalLanguageLabel, ...alternateLanguageLabel], {
    timeoutMs: SETTINGS_ROUTE_TIMEOUT_MS,
  });

  const adbPath = resolveAdb();
  const originalLanguageRow = await findNodeNow(adbPath, ctx.serial, originalLanguageLabel, {
    visibleOnly: true,
  });

  if (!originalLanguageRow) {
    await ctx.tapAnyText(alternateLanguageLabel, { afterTapDelayMs: 1_200 });
    await ctx.expectAnyText(originalLanguageLabel, { timeoutMs: 10_000 });
  }

  await tapBottomTabUntilVisible(ctx, HOME_TAB_LABELS, restoredHomeLabel, {
    timeoutMs: 10_000,
  });
}

async function goToConversationManagement(ctx) {
  await goToHome(ctx);
  await ctx.tapAnyText(MANAGE_CONVERSATIONS_LABELS);
  await ctx.expectAnyText(CONVERSATIONS_TITLE_LABELS);
}

async function prepareCatalogForUnfilteredResults(ctx, options = {}) {
  const resolveAdb = options.resolveAdbPath || resolveAdbPath;
  const setFilterPanelOpen = options.setCatalogFilterPanelOpen || setCatalogFilterPanelOpen;
  const clearFilters = options.clearCatalogFiltersIfPresent || clearCatalogFiltersIfPresent;
  const clearEmptyFilters = options.clearEmptyCatalogFiltersIfPresent
    || clearEmptyCatalogFiltersIfPresent;
  const adbPath = resolveAdb();

  await setFilterPanelOpen(adbPath, ctx.serial, true);
  await clearFilters(adbPath, ctx.serial);
  await setFilterPanelOpen(adbPath, ctx.serial, false);
  await clearEmptyFilters(ctx, adbPath);
  await ctx.expectAnyText(MODEL_CATALOG_LABELS);
}

async function prepareCatalogForVariantPickerSmokeScenario(ctx, options = {}) {
  const resolveAdb = options.resolveAdbPath || resolveAdbPath;
  const findNodeNow = options.findAnyNodeNow || findAnyNodeNow;
  const setFilterPanelOpen = options.setCatalogFilterPanelOpen || setCatalogFilterPanelOpen;
  const clearFilters = options.clearCatalogFiltersIfPresent || clearCatalogFiltersIfPresent;
  const adbPath = resolveAdb();

  const allModelsTab = await findNodeNow(adbPath, ctx.serial, ALL_MODELS_LABELS, {
    visibleOnly: true,
  });
  if (allModelsTab?.node?.bounds) {
    await ctx.tapAnyText(ALL_MODELS_LABELS, {
      afterTapDelayMs: 600,
      timeoutMs: 5_000,
    });
  }

  await setFilterPanelOpen(adbPath, ctx.serial, true);
  await clearFilters(adbPath, ctx.serial);
  await setFilterPanelOpen(adbPath, ctx.serial, false);

  const emptyStateClear = await findNodeNow(adbPath, ctx.serial, CLEAR_FILTERS_LABELS, {
    visibleOnly: true,
  });
  if (emptyStateClear?.node?.bounds) {
    await ctx.tapAnyText(CLEAR_FILTERS_LABELS, {
      afterTapDelayMs: CATALOG_FILTER_MUTATION_QUIET_DELAY_MS,
      timeoutMs: 5_000,
    });
  }

  await ctx.expectAnyText(MODEL_CATALOG_LABELS, { timeoutMs: 8_000 });
}

async function openFirstVisibleVariantPicker(ctx, options = {}) {
  const resolveAdb = options.resolveAdbPath || resolveAdbPath;
  const createSnapshot = options.createUiSnapshot || createUiSnapshot;
  const findNodeNow = options.findAnyNodeNow || findAnyNodeNow;
  const waitForAny = options.waitForAnyNode || waitForAnyNode;
  const tap = options.tapBounds || tapBounds;
  const waitAfterTapTimeoutMs = options.waitAfterTapTimeoutMs ?? 5_000;
  const adbPath = resolveAdb();
  const maxAttempts = 8;
  let taps = 0;

  const initialPickerAlreadyOpen = await findNodeNow(adbPath, ctx.serial, VARIANT_PICKER_TITLE_LABELS, {
    visibleOnly: true,
  });
  if (initialPickerAlreadyOpen) {
    return;
  }

  await waitForVariantPickerCatalogScanTarget(adbPath, ctx.serial, {
    createSnapshot,
    timeoutMs: options.catalogReadyTimeoutMs,
    pollIntervalMs: options.catalogReadyPollIntervalMs,
    delayFn: options.delayFn,
    swipeUp: ctx.swipeUp,
  });

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const pickerAlreadyOpen = await findNodeNow(adbPath, ctx.serial, VARIANT_PICKER_TITLE_LABELS, {
      visibleOnly: true,
    });
    if (pickerAlreadyOpen) {
      return;
    }

    const snapshot = createSnapshot(adbPath, ctx.serial);
    const quantizationNode = findVisibleVariantSelector(snapshot);

    if (quantizationNode?.node.bounds) {
      taps += 1;
      tap(adbPath, ctx.serial, quantizationNode.node.bounds);

      try {
        await waitForAny(adbPath, ctx.serial, VARIANT_PICKER_TITLE_LABELS, {
          timeoutMs: waitAfterTapTimeoutMs,
          visibleOnly: true,
        });
        return;
      } catch (error) {
        if (!isWaitForAnyNodeTimeout(error)) {
          throw error;
        }
        // Keep scanning; the tapped quantization text may have belonged to a non-interactive row.
      }
    }

    await ctx.swipeUp();
  }

  throw new Error(withUiSummary(
    adbPath, ctx.serial,
    `Timed out opening a visible quantization picker after ${maxAttempts} scans and ${taps} taps.`
  ));
}

async function waitForVariantPickerCatalogScanTarget(adbPath, serial, options = {}) {
  const createSnapshot = options.createSnapshot || createUiSnapshot;
  const timeoutMs = options.timeoutMs ?? 45_000;
  const pollIntervalMs = options.pollIntervalMs ?? 600;
  const wait = options.delayFn || delay;
  const swipeUp = options.swipeUp;
  const startedAt = Date.now();
  let lastState = "waiting for catalog content";
  let scanSwipes = 0;

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = createSnapshot(adbPath, serial);

    const pickerAlreadyOpen = findAnyNodeInSnapshot(snapshot, VARIANT_PICKER_TITLE_LABELS, {
      visibleOnly: true,
    });
    if (pickerAlreadyOpen) {
      return;
    }

    if (findVisibleVariantSelector(snapshot)) {
      return;
    }

    const emptyOrError = findAnyNodeInSnapshot(snapshot, MODEL_CATALOG_EMPTY_OR_ERROR_LABELS, {
      visibleOnly: true,
    });
    if (emptyOrError) {
      throw new Error(withUiSummary(
        adbPath,
        serial,
        `Catalog reached ${emptyOrError.label || "an empty/error state"} before a variant picker row appeared.`
      ));
    }

    const loading = findAnyNodeInSnapshot(snapshot, MODEL_CATALOG_LOADING_LABELS, {
      visibleOnly: true,
    });
    lastState = loading ? "catalog still loading" : "waiting for catalog rows";
    if (!loading && typeof swipeUp === "function" && scanSwipes < 8) {
      await swipeUp();
      scanSwipes += 1;
    }
    await wait(pollIntervalMs);
  }

  throw new Error(withUiSummary(
    adbPath,
    serial,
    `Timed out waiting for catalog rows before opening a variant picker (${lastState}).`
  ));
}

function isWaitForAnyNodeTimeout(error) {
  return error instanceof Error
    && error.message.includes("Timed out waiting for any of:");
}

const catalogTopControlIds = [
  "models-catalog-header", "models-catalog-controls", "models-search-input",
  "models-floating-filter-row", "models-filter-triggers",
  MODELS_FILTER_TOGGLE_RESOURCE_ID, MODELS_SORT_TOGGLE_RESOURCE_ID,
];

function assertStandalonePickerRows(snapshot) {
  // Exercise the rendered rows. The sheet title alone can hide an empty list
  // or a small adapter with a misleading positive RAM badge.
  const rows = snapshot.nodes.filter(node =>
    /^(?:[^:]+:id\/)?model-variant-.*\.gguf$/iu.test(node.resourceId)
    && isBoundsInViewport(node.bounds, snapshot.viewportBounds));
  if (!rows.length) throw new Error("No visible GGUF file rows in variant picker.");
  for (const row of rows) {
    if (/[._ -](?:lora|adapter(?:[._ -]model)?)\.gguf$/iu.test(row.resourceId)
      && !/[._ -](?:merged|full)[._ -]lora\.gguf$/iu.test(row.resourceId)) {
      throw new Error("An adapter was offered as a standalone model in the variant picker.");
    }
  }
}

function findVisibleVariantSelector(snapshot) {
  // Android reports recycled cards behind the floating search bar as clickable.
  // Measure the current controls on every scan, including wrapped sort labels.
  let headerBottom = 0;
  const selectors = [];
  for (const node of snapshot.nodes) {
    if (/^(?:[^:]+:id\/)?model-variant-selector-/u.test(node.resourceId)) {
      selectors.push(node);
    }
    if (!isBoundsInViewport(node.bounds, snapshot.viewportBounds)) continue;
    if (isResourceId(node, MODELS_SORT_PANEL_RESOURCE_ID) || isResourceId(node, MODELS_FILTER_PANEL_RESOURCE_ID)) {
      return null;
    }
    if (catalogTopControlIds.some((id) => isResourceId(node, id))) {
      headerBottom = Math.max(headerBottom, node.bounds.bottom);
    }
  }
  const rows = selectors.length ? selectors : snapshot.nodes.filter(isLikelyQuantizationSelectorNode);
  const node = rows.find((row) => row.enabled && row.clickable
    && isBoundsClearOfBottomOverlay(row.bounds, snapshot.viewportBounds)
    && row.bounds.top >= headerBottom);
  return node ? { label: "quantization-value", node } : null;
}

function isLikelyQuantizationSelectorNode(node) {
  const normalizedLabel = normalizeUiLabel(`${node.text || ""} ${node.contentDesc || ""}`);
  const hasQuantizationValue = /\b(?:(?:i?q|tq)\d(?:_[a-z0-9]+){0,3}|bf16|f16|fp16)\b/.test(normalizedLabel);
  const hasSizeContext = normalizedLabel.includes(" gb")
    || normalizedLabel.includes("unknown")
    || normalizedLabel.includes("неизвестно");
  return hasQuantizationValue && hasSizeContext;
}

async function prepareCatalogForRamWarningScenario(ctx) {
  await prepareCatalogForUnfilteredResults(ctx);
  // Clearing persisted filters (especially "Fits in RAM") exposes the live catalog's real risk
  // cards. The scenario does not need to mutate another toggle before validating the warning.
}

async function clearEmptyCatalogFiltersIfPresent(ctx, adbPath = resolveAdbPath()) {
  const clearAction = await findAnyNodeNow(adbPath, ctx.serial, CLEAR_FILTERS_LABELS, {
    visibleOnly: true,
  });
  if (!clearAction?.node?.bounds) {
    return false;
  }

  await ctx.tapAnyText(CLEAR_FILTERS_LABELS, {
    afterTapDelayMs: CATALOG_FILTER_MUTATION_QUIET_DELAY_MS,
    timeoutMs: 5_000,
  });
  return true;
}

async function scrollToAnyText(ctx, labels, options = {}) {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxSwipesDown = options.maxSwipesDown ?? 3;
  const maxSwipesUp = options.maxSwipesUp ?? 10;
  const requireClearTapArea = options.requireClearTapArea !== false;
  const adbPath = resolveAdbPath();
  const startedAt = Date.now();

  const findNow = async () => {
    const snapshot = createUiSnapshot(adbPath, ctx.serial);

    if (!requireClearTapArea) {
      return findAnyNodeInSnapshot(snapshot, labels, { visibleOnly: true });
    }

    return findAnyNodeClearOfBottomOverlay(snapshot, labels, options);
  };

  let match = await findNow();
  if (match) {
    return match;
  }

  for (let attempt = 0; attempt < maxSwipesDown && Date.now() - startedAt < timeoutMs; attempt += 1) {
    await ctx.swipeDown();
    match = await findNow();
    if (match) {
      return match;
    }
  }

  for (let attempt = 0; attempt < maxSwipesUp && Date.now() - startedAt < timeoutMs; attempt += 1) {
    await ctx.swipeUp();
    match = await findNow();
    if (match) {
      return match;
    }
  }

  throw new Error(
    withUiSummary(
      adbPath,
      ctx.serial,
      `Timed out waiting for any of: ${labels.map((label) => `"${label}"`).join(", ")}.`
    )
  );
}

function seedPrivateStorageCacheSentinel(adbPath, serial) {
  runChecked(adbPath, [
    "-s",
    serial,
    "shell",
    "run-as",
    appPackageName,
    "mkdir",
    "-p",
    STORAGE_CACHE_QA_DIRECTORY,
  ], { stdio: "ignore" });
  runChecked(adbPath, [
    "-s",
    serial,
    "shell",
    "run-as",
    appPackageName,
    "dd",
    "if=/dev/zero",
    `of=${STORAGE_CACHE_QA_SENTINEL}`,
    "bs=1024",
    "count=64",
  ], { stdio: "ignore" });
}

function appPrivatePathExists(adbPath, serial, relativePath, options = {}) {
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const result = runSpawnSync(adbPath, [
    "-s",
    serial,
    "shell",
    "run-as",
    appPackageName,
    "ls",
    "-d",
    relativePath,
  ], {
    cwd: projectRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeout ?? ADB_COMMAND_TIMEOUT_MS,
  });

  if (result.error) {
    throw new Error(
      `Could not verify private path ${relativePath}: ${result.error.message || String(result.error)}`
    );
  }

  const stdout = result.stdout || "";
  const stderr = result.stderr || "";
  if (result.status === 0) {
    if (stdout.split(/\r?\n/u).some((line) => line.trim() === relativePath)) {
      return true;
    }
    throw new Error(`Could not verify private path ${relativePath}: adb returned an unexpected response.`);
  }

  const failureOutput = `${stdout}\n${stderr}`.trim();
  if (/no such file or directory|cannot access .+: no such file/iu.test(failureOutput)) {
    return false;
  }

  throw new Error(
    `Could not verify private path ${relativePath}: ${failureOutput || `adb exited with status ${result.status}`}`
  );
}

function shouldPrepareMetroForScenarioLaunch(env = process.env) {
  const apkVariant = (env.ANDROID_SMOKE_APK_VARIANT ?? "debug").trim().toLowerCase();
  return env.ANDROID_SMOKE_SKIP_METRO !== "1" && apkVariant !== "release";
}

function launchApp(resolvedSerial, metroPort) {
  const args = buildSmokeLaunchArgs({
    ...cliOptions,
    port: metroPort === null || metroPort === undefined
      ? cliOptions.port
      : String(metroPort),
  }, resolvedSerial);

  const result = spawnSync(process.execPath, args, {
    cwd: projectRoot,
    stdio: "inherit",
    env: process.env,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error("Failed to launch the Android app before running scenarios.");
  }
}

function cleanupScenarioOwnedMetro(metro, options = {}) {
  if (!metro?.started) {
    return;
  }

  metro.removeSignalHandlers?.();
  if (!metro.lifecycle) {
    throw new Error("Scenario-owned Metro is missing its process lifecycle.");
  }

  const stopMetro = options.stopOwnedMetroProcessOrThrow ?? stopOwnedMetroProcessOrThrow;
  stopMetro(metro.lifecycle);
}

function installScenarioResourceSignalHandlers(
  getResources,
  processRef = process,
  options = {}
) {
  let isHandlingSignal = false;
  let cleanedLogcatCollector = null;
  let cleanedMetro = null;
  const cleanupLogcat = options.cleanupAndroidLogcatCollector
    ?? cleanupAndroidLogcatCollector;
  const cleanupMetro = options.cleanupScenarioOwnedMetro
    ?? cleanupScenarioOwnedMetro;
  const add = () => {
    processRef.once("SIGINT", onSigint);
    processRef.once("SIGTERM", onSigterm);
  };
  const remove = () => {
    processRef.removeListener("SIGINT", onSigint);
    processRef.removeListener("SIGTERM", onSigterm);
  };
  const handle = (signal) => {
    if (isHandlingSignal) {
      return;
    }
    isHandlingSignal = true;
    let resources = {};
    let cleanupFailed = false;
    try {
      resources = getResources() || {};
    } catch (error) {
      cleanupFailed = true;
      console.error(
        `[android-scenarios] Resource lookup after ${signal} failed: ${describeAndroidQaError(error, "resource-lookup-failed")}`
      );
    }
    try {
      if (
        resources.logcatCollector
        && resources.logcatCollector !== cleanedLogcatCollector
      ) {
        cleanupLogcat(resources.logcatCollector);
        cleanedLogcatCollector = resources.logcatCollector;
      }
    } catch (error) {
      cleanupFailed = true;
      console.error(
        `[android-scenarios] Logcat cleanup after ${signal} failed: ${describeAndroidQaError(error, "logcat-cleanup-failed")}`
      );
    }
    try {
      if (resources.metro && resources.metro !== cleanedMetro) {
        cleanupMetro(resources.metro);
        cleanedMetro = resources.metro;
      }
    } catch (error) {
      cleanupFailed = true;
      console.error(
        `[android-scenarios] Metro cleanup after ${signal} failed: ${describeAndroidQaError(error, "metro-cleanup-failed")}`
      );
    }
    if (cleanupFailed) {
      remove();
      isHandlingSignal = false;
      add();
      return;
    }
    remove();
    processRef.kill(processRef.pid, signal);
  };
  const onSigint = () => handle("SIGINT");
  const onSigterm = () => handle("SIGTERM");
  add();
  return remove;
}

function readTransferredMetroOwnership(ownershipPath) {
  if (!ownershipPath || !fs.existsSync(ownershipPath)) {
    return null;
  }

  const ownership = JSON.parse(fs.readFileSync(ownershipPath, "utf8"));
  if (!Number.isSafeInteger(ownership.pid) || ownership.pid <= 0) {
    throw new Error("Android smoke returned an invalid Metro ownership record.");
  }
  if (!ownership.processIdentity?.startMarker) {
    throw new Error("Android smoke returned a Metro ownership record without process identity.");
  }
  if (
    !Array.isArray(ownership.processTreeIdentities)
    || !ownership.processTreeIdentities.some((identity) => (
      identity?.pid === ownership.pid
      && identity?.startMarker === ownership.processIdentity.startMarker
      && identity?.depth === 0
    ))
  ) {
    throw new Error("Android smoke returned a Metro ownership record without a valid process-tree identity snapshot.");
  }
  const expectedOwnershipBoundary = process.platform === "win32"
    ? "windows-job"
    : "posix-process-group";
  if (ownership.ownershipBoundary !== expectedOwnershipBoundary) {
    throw new Error(
      `Android smoke returned an incompatible Metro ownership boundary: ${ownership.ownershipBoundary || "missing"}.`
    );
  }

  return { ...ownership, ownershipPath };
}

function cleanupTransferredMetroOwnership(ownership, options = {}) {
  if (!ownership) {
    return;
  }

  const stopProcessTree = options.stopProcessTree ?? stopOwnedProcessTreeByPid;
  if (!stopProcessTree(ownership.pid, {
    expectedIdentity: ownership.processIdentity,
    expectedProcessTreeIdentities: ownership.processTreeIdentities,
    ownershipBoundary: ownership.ownershipBoundary,
  })) {
    throw new Error(`Failed to stop scenario-owned Metro process tree ${ownership.pid}.`);
  }
  fs.rmSync(ownership.ownershipPath, { force: true });
}

function buildSmokeLaunchArgs(options, resolvedSerial) {
  const args = [path.join(__dirname, "android-smoke.js")];

  if (options.bootstrapScreenshot) {
    args.push(
      "--screenshot",
      path.join("artifacts", "android-scenarios", "bootstrap.png")
    );
  }

  if (options.emulator) {
    args.push("--emulator");
  }

  if (options.avd) {
    args.push("--avd", options.avd);
  }

  const serial = options.serial || resolvedSerial;
  if (serial) {
    args.push("--serial", serial);
  }

  if (options.skipBuild) {
    args.push("--skip-build");
  }

  if (options.isolatedQaInstall) {
    args.push("--isolated-qa-install");
  }

  if (options.qaInstance != null) {
    args.push("--qa-instance", normalizeAndroidQaInstance(options.qaInstance));
  }

  if (options.apkVariant) {
    args.push("--apk-variant", options.apkVariant);
  }

  if (options.port) {
    args.push("--port", options.port);
  }

  if (options.transferMetroOwnership) {
    args.push("--transfer-metro-ownership", options.transferMetroOwnership);
  }

  return args;
}

function buildScenarioLaunchPlan(options, resolveSerial) {
  if (options.preserveRunningApp) {
    return {
      shouldLaunch: false,
      serialBeforeLaunch: resolveSerial(),
    };
  }

  if (options.emulator) {
    return {
      shouldLaunch: true,
      serialBeforeLaunch: null,
    };
  }

  return {
    shouldLaunch: true,
    serialBeforeLaunch: resolveSerial(),
  };
}

function resolveAdbPath() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    readSdkDirFromLocalProperties(),
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "Android", "Sdk")
      : null,
  ]
    .filter(Boolean)
    .map((candidate) => path.resolve(candidate));

  const adbName = process.platform === "win32" ? "adb.exe" : "adb";

  for (const sdkRoot of candidates) {
    const adbPath = path.join(sdkRoot, "platform-tools", adbName);
    if (fs.existsSync(adbPath)) {
      return adbPath;
    }
  }

  throw new Error("Could not resolve adb. Ensure the Android SDK is installed.");
}

function readSdkDirFromLocalProperties() {
  const localPropertiesPath = path.join(projectRoot, "android", "local.properties");
  if (!fs.existsSync(localPropertiesPath)) {
    return null;
  }

  const content = fs.readFileSync(localPropertiesPath, "utf8");
  const match = content.match(/^sdk\.dir=(.+)$/m);
  return match ? match[1].trim().replace(/\\/g, "/") : null;
}

function resolveTargetSerial(adbPath, options) {
  const devices = listConnectedDevices(adbPath);

  if (options.serial) {
    const requested = devices.find((device) => device.serial === options.serial);
    if (!requested) {
      throw new Error(`Target device ${options.serial} is not connected.`);
    }
    return requested.serial;
  }

  if (options.emulator) {
    const emulator = devices.find((device) => device.serial.startsWith("emulator-"));
    if (!emulator) {
      throw new Error("No running emulator was found after launch.");
    }
    return emulator.serial;
  }

  const physicalDevices = devices.filter(
    (device) => !isEmulatorSerial(device.serial)
  );

  if (physicalDevices.length === 0) {
    throw new Error("Connect a phone and try again. No physical Android device is connected.");
  }

  if (physicalDevices.length > 1) {
    log(
      `Multiple Android phones are connected; defaulting to ${physicalDevices[0].serial}. Use --serial to override.`
    );
  }

  return physicalDevices[0].serial;
}

function listConnectedDevices(adbPath) {
  const output = runCapture(adbPath, ["devices", "-l"]);
  return output
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^(\S+)\s+(\S+)(?:\s+(.*))?$/);
      if (!match || match[2] !== "device") {
        return null;
      }

      return {
        serial: match[1],
      };
    })
    .filter(Boolean);
}

async function waitForNode(adbPath, serial, label, options = {}) {
  const { match: node, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    options,
    (candidateSnapshot) => findNodeInSnapshot(candidateSnapshot, label, options)
  );
  if (node) {
    return node;
  }

  throw new Error(withUiSnapshotSummary(snapshot, `Timed out waiting for text "${label}".`));
}

async function waitForAnyNode(adbPath, serial, labels, options = {}) {
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    options,
    (candidateSnapshot) => findAnyNodeInSnapshot(candidateSnapshot, labels, options)
  );
  if (match) {
    return match;
  }

  throw new Error(
    withUiSnapshotSummary(
      snapshot,
      `Timed out waiting for any of: ${labels.map((label) => `"${label}"`).join(", ")}.`
    )
  );
}

async function waitForResourceId(adbPath, serial, resourceId, options = {}) {
  const { match: node, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    options,
    (candidateSnapshot) => findResourceIdInSnapshot(candidateSnapshot, resourceId, options)
  );
  if (node) {
    return node;
  }

  throw new Error(
    withUiSnapshotSummary(snapshot, `Timed out waiting for resource id "${resourceId}".`)
  );
}

async function waitForNoResourceId(adbPath, serial, resourceId, options = {}) {
  const visibleOnly = options.visibleOnly ?? true;
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    options,
    (candidateSnapshot) => (
      findResourceIdInSnapshot(candidateSnapshot, resourceId, { visibleOnly })
        ? null
        : { absent: true }
    )
  );

  if (match) {
    return snapshot;
  }

  throw new Error(
    withUiSnapshotSummary(snapshot, `Timed out waiting for resource id "${resourceId}" to disappear.`)
  );
}

async function waitForModelWarmupToSettleIfPresent(adbPath, serial, options = {}) {
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const findWarmupMarker = (snapshot) => (
    findResourceIdInSnapshot(snapshot, MODEL_WARMUP_BANNER_RESOURCE_ID, { visibleOnly: true })
    ?? findAnyNodeInSnapshot(snapshot, MODEL_WARMUP_LABEL_FRAGMENTS, {
      visibleOnly: true,
      matchMode: "fragment",
    })
  );

  // Engine initialization may begin a few frames after the Home route becomes visible. Give the
  // marker a short observation window so a pre-render snapshot cannot incorrectly declare the UI
  // ready, then wait for the same observable state to disappear before interacting with the chat.
  const { match: warmupMarker } = await waitForSnapshotMatch(
    adbPath,
    serial,
    {
      timeoutMs: options.detectionTimeoutMs ?? MODEL_WARMUP_DETECTION_TIMEOUT_MS,
      pollIntervalMs: options.pollIntervalMs,
      createSnapshot,
      delayFn: options.delayFn,
    },
    findWarmupMarker
  );
  if (!warmupMarker) {
    return false;
  }

  const { match: settled, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    {
      timeoutMs: options.timeoutMs ?? MODEL_WARMUP_SETTLE_TIMEOUT_MS,
      pollIntervalMs: options.pollIntervalMs,
      createSnapshot,
      delayFn: options.delayFn,
    },
    (candidateSnapshot) => (findWarmupMarker(candidateSnapshot) ? null : { settled: true })
  );
  if (settled) {
    return true;
  }

  throw new Error(withUiSnapshotSummary(snapshot, "Timed out waiting for model warmup to settle."));
}

async function setCatalogFilterPanelOpen(adbPath, serial, shouldBeOpen, options = {}) {
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const tap = options.tapBounds ?? tapBounds;
  const wait = options.delayFn ?? delay;
  const maxAttempts = options.maxAttempts ?? 2;
  const timeoutMs = options.timeoutMs ?? CATALOG_FILTER_PANEL_SETTLE_TIMEOUT_MS;
  let lastSnapshot = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const snapshot = createSnapshot(adbPath, serial);
    lastSnapshot = snapshot;
    // Android can report inverted/clipped bounds for the native Liquid Glass panel even
    // while it is visibly open. The stable panel testID is absent when closed, so its
    // presence is the reliable state signal here; requiring positive bounds creates a
    // false timeout on physical devices.
    const panel = findResourceIdInSnapshot(snapshot, MODELS_FILTER_PANEL_RESOURCE_ID);
    if (Boolean(panel) === shouldBeOpen) {
      return panel;
    }

    // Compact layouts host the filter in a separate Android dialog. The main
    // toggle may be absent from the hierarchy or visible behind the overlay.
    const close = panel && findResourceIdInSnapshot(snapshot, "models-options-close", { visibleOnly: true });
    const toggle = close || findResourceIdInSnapshot(snapshot, MODELS_FILTER_TOGGLE_RESOURCE_ID, { visibleOnly: true });
    if (!toggle?.bounds || !toggle.enabled) {
      throw new Error(
        withUiSnapshotSummary(snapshot, "Catalog filter action is unavailable while changing panel state.")
      );
    }

    log(
      `Catalog filter panel is ${panel ? "open" : "closed"}; tapping ${toggle.bounds.centerX},${toggle.bounds.centerY} `
      + `to make it ${shouldBeOpen ? "open" : "closed"} (attempt ${attempt}/${maxAttempts}).`
    );
    tap(adbPath, serial, toggle.bounds);
    await wait(options.afterTapDelayMs ?? CATALOG_FILTER_ACTION_QUIET_DELAY_MS);
    const result = await waitForSnapshotMatch(
      adbPath,
      serial,
      {
        timeoutMs,
        pollIntervalMs: options.pollIntervalMs ?? CATALOG_FILTER_POLL_INTERVAL_MS,
        createSnapshot,
        delayFn: wait,
      },
      (candidateSnapshot) => {
        const candidatePanel = findResourceIdInSnapshot(
          candidateSnapshot,
          MODELS_FILTER_PANEL_RESOURCE_ID
        );
        return Boolean(candidatePanel) === shouldBeOpen
          ? { panel: candidatePanel, isOpen: shouldBeOpen }
          : null;
      }
    );
    lastSnapshot = result.snapshot;
    if (result.match) {
      return result.match.panel;
    }

    log(
      `Catalog filter panel did not settle ${shouldBeOpen ? "open" : "closed"} within ${timeoutMs}ms `
      + `after attempt ${attempt}/${maxAttempts}.`
    );
  }

  throw new Error(
    withUiSnapshotSummary(
      lastSnapshot,
      `Catalog filter panel did not become ${shouldBeOpen ? "open" : "closed"} after ${maxAttempts} bounded attempts.`
    )
  );
}

async function clearCatalogFiltersIfPresent(adbPath, serial, options = {}) {
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const tap = options.tapBounds ?? tapBounds;
  const wait = options.delayFn ?? delay;
  // Clear changes the panel layout. Do not queue a second tap at coordinates that may point to a
  // filter option by the time Android handles it under catalog enrichment load.
  const maxAttempts = options.maxAttempts ?? 1;
  let lastSnapshot = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const snapshot = createSnapshot(adbPath, serial);
    lastSnapshot = snapshot;
    const clearButton = findResourceIdInSnapshot(snapshot, MODELS_FILTER_CLEAR_RESOURCE_ID, { visibleOnly: true });
    if (!clearButton) {
      return;
    }
    if (!clearButton.bounds) {
      throw new Error(withUiSnapshotSummary(snapshot, "Catalog clear-filters action has no tap bounds."));
    }

    tap(adbPath, serial, clearButton.bounds);
    await wait(options.afterTapDelayMs ?? CATALOG_FILTER_MUTATION_QUIET_DELAY_MS);
    const result = await waitForSnapshotMatch(
      adbPath,
      serial,
      {
        timeoutMs: options.timeoutMs ?? CATALOG_FILTER_MUTATION_SETTLE_TIMEOUT_MS,
        pollIntervalMs: options.pollIntervalMs ?? CATALOG_FILTER_POLL_INTERVAL_MS,
        createSnapshot,
        delayFn: wait,
      },
      (candidateSnapshot) => (
        findResourceIdInSnapshot(candidateSnapshot, MODELS_FILTER_CLEAR_RESOURCE_ID, { visibleOnly: true })
          ? null
          : { cleared: true }
      )
    );
    lastSnapshot = result.snapshot;
    if (result.match) {
      return;
    }
  }

  throw new Error(
    withUiSnapshotSummary(lastSnapshot, `Catalog filters did not clear after ${maxAttempts} bounded attempts.`)
  );
}

async function activateClearedCatalogFilterOption(adbPath, serial, resourceId, options = {}) {
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const tap = options.tapBounds ?? tapBounds;
  const wait = options.delayFn ?? delay;
  // Option rows are toggles, so a late duplicate would undo the requested state.
  const maxAttempts = options.maxAttempts ?? 1;
  let lastSnapshot = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const snapshot = createSnapshot(adbPath, serial);
    lastSnapshot = snapshot;
    const activeFilterMarker = findResourceIdInSnapshot(
      snapshot,
      MODELS_FILTER_CLEAR_RESOURCE_ID,
      { visibleOnly: true }
    );
    if (activeFilterMarker) {
      return;
    }

    const optionNode = findResourceIdInSnapshot(snapshot, resourceId, { visibleOnly: true });
    if (!optionNode?.bounds) {
      throw new Error(
        withUiSnapshotSummary(snapshot, `Catalog filter option "${resourceId}" is not visible or tappable.`)
      );
    }

    tap(adbPath, serial, optionNode.bounds);
    await wait(options.afterTapDelayMs ?? CATALOG_FILTER_MUTATION_QUIET_DELAY_MS);
    const result = await waitForSnapshotMatch(
      adbPath,
      serial,
      {
        timeoutMs: options.timeoutMs ?? CATALOG_FILTER_MUTATION_SETTLE_TIMEOUT_MS,
        pollIntervalMs: options.pollIntervalMs ?? CATALOG_FILTER_POLL_INTERVAL_MS,
        createSnapshot,
        delayFn: wait,
      },
      (candidateSnapshot) => findResourceIdInSnapshot(
        candidateSnapshot,
        MODELS_FILTER_CLEAR_RESOURCE_ID,
        { visibleOnly: true }
      )
    );
    lastSnapshot = result.snapshot;
    if (result.match) {
      return;
    }
  }

  throw new Error(
    withUiSnapshotSummary(
      lastSnapshot,
      `Catalog filter option "${resourceId}" did not become active after ${maxAttempts} bounded attempts.`
    )
  );
}

async function tapBoundsUntilAnyNode(adbPath, serial, bounds, targetLabels, options = {}) {
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const tap = options.tapBounds ?? tapBounds;
  const wait = options.delayFn ?? delay;
  const maxAttempts = options.maxAttempts ?? 2;
  const timeoutMs = options.timeoutMs ?? MODEL_DETAILS_ROUTE_TIMEOUT_MS;
  let lastSnapshot = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const snapshot = createSnapshot(adbPath, serial);
    lastSnapshot = snapshot;
    const targetAlreadyVisible = findAnyNodeInSnapshot(snapshot, targetLabels, { visibleOnly: true });
    if (targetAlreadyVisible) {
      return targetAlreadyVisible;
    }
    if (
      attempt > 1
      && options.sourceLabels
      && !findAnyNodeInSnapshot(snapshot, options.sourceLabels, { visibleOnly: true })
    ) {
      break;
    }

    tap(adbPath, serial, bounds);
    await wait(options.afterTapDelayMs ?? ROUTE_ACTION_QUIET_DELAY_MS);
    const result = await waitForSnapshotMatch(
      adbPath,
      serial,
      {
        timeoutMs,
        pollIntervalMs: options.pollIntervalMs ?? ROUTE_POLL_INTERVAL_MS,
        createSnapshot,
        delayFn: wait,
      },
      (candidateSnapshot) => findAnyNodeInSnapshot(candidateSnapshot, targetLabels, { visibleOnly: true })
    );
    lastSnapshot = result.snapshot;
    if (result.match) {
      return result.match;
    }
  }

  throw new Error(
    withUiSnapshotSummary(
      lastSnapshot,
      `Timed out after tapping for any of: ${targetLabels.map((label) => `"${label}"`).join(", ")}.`
    )
  );
}

async function dismissTransientSurfaceWithBack(ctx, adbPath, serial, surfaceLabels, destinationLabels, options = {}) {
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const wait = options.delayFn ?? delay;
  const maxAttempts = options.maxAttempts ?? TRANSIENT_SURFACE_BACK_MAX_ATTEMPTS;
  const timeoutMs = options.timeoutMs ?? TRANSIENT_SURFACE_BACK_TIMEOUT_MS;
  let lastSnapshot = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const snapshot = createSnapshot(adbPath, serial);
    lastSnapshot = snapshot;
    const destination = findAnyNodeInSnapshot(snapshot, destinationLabels, { visibleOnly: true });
    if (destination) {
      return destination;
    }

    const surface = findAnyNodeInSnapshot(snapshot, surfaceLabels, { visibleOnly: true });
    if (!surface && attempt > 1) {
      break;
    }

    await ctx.pressBack();
    await wait(options.afterBackDelayMs ?? TRANSIENT_SURFACE_BACK_QUIET_DELAY_MS);
    const result = await waitForSnapshotMatch(
      adbPath,
      serial,
      {
        timeoutMs,
        pollIntervalMs: options.pollIntervalMs,
        createSnapshot,
        delayFn: wait,
      },
      (candidateSnapshot) => findAnyNodeInSnapshot(
        candidateSnapshot,
        destinationLabels,
        { visibleOnly: true }
      )
    );
    lastSnapshot = result.snapshot;
    if (result.match) {
      return result.match;
    }
  }

  throw new Error(
    withUiSnapshotSummary(
      lastSnapshot,
      `Timed out dismissing ${surfaceLabels.map((label) => `"${label}"`).join(", ")} and returning to ${destinationLabels.map((label) => `"${label}"`).join(", ")}.`
    )
  );
}

async function tapBottomTabUntilVisible(ctx, tabLabels, destinationLabels, options = {}) {
  const maxAttempts = options.maxAttempts ?? 3;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await ctx.tapBottomTab(tabLabels);
    try {
      if (options.timeoutMs === undefined) {
        await ctx.expectAnyText(destinationLabels);
      } else {
        await ctx.expectAnyText(destinationLabels, { timeoutMs: options.timeoutMs });
      }
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error(
    `Timed out navigating to bottom-tab destination: ${destinationLabels.join(", ")}.`
  );
}

async function waitForNoAnyNode(adbPath, serial, labels, options = {}) {
  const { match: absence, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    options,
    (candidateSnapshot) => (
      findAnyNodeInSnapshot(candidateSnapshot, labels, {
        ...options,
        visibleOnly: true,
      })
        ? null
        : { absent: true }
    )
  );
  if (absence) {
    return;
  }

  throw new Error(
    withUiSnapshotSummary(
      snapshot,
      `Timed out waiting for all of these nodes to disappear: ${labels.map((label) => `"${label}"`).join(", ")}.`
    )
  );
}

async function waitForSnapshotMatch(adbPath, serial, options, matchSnapshot) {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const pollIntervalMs = options.pollIntervalMs ?? 600;
  const createSnapshot = options.createSnapshot ?? createUiSnapshot;
  const wait = options.delayFn ?? delay;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = createSnapshot(adbPath, serial);
    const match = matchSnapshot(snapshot);
    if (match) {
      return { match, snapshot };
    }

    await wait(pollIntervalMs);
  }

  // UI hierarchy capture is synchronous and may itself cross the timeout boundary. Take one
  // final authoritative snapshot so a node that became visible during that last capture is not
  // reported as missing while a second diagnostic dump immediately shows it on screen.
  const snapshot = createSnapshot(adbPath, serial);
  return {
    match: matchSnapshot(snapshot),
    snapshot,
  };
}

async function waitForPreparedSentMessageContext(adbPath, serial, prompt, options = {}) {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = createUiSnapshot(adbPath, serial);
    const sentContext = findPreparedSentMessageContext(snapshot, prompt);

    if (sentContext) {
      return sentContext;
    }

    await delay(600);
  }

  throw new Error(
    withUiSummary(
      adbPath,
      serial,
      `Timed out waiting for sent message context containing prompt "${prompt}" and an image preview.`
    )
  );
}

async function waitForPreparedAssistantResponse(adbPath, serial, sentContext, prompt, options = {}) {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = createUiSnapshot(adbPath, serial);
    const responseNode = findPreparedAssistantResponseNode(snapshot, sentContext, prompt);
    if (responseNode) {
      return responseNode;
    }

    await delay(800);
  }

  throw new Error(
    withUiSummary(
      adbPath,
      serial,
      `Timed out waiting for a meaningful assistant response after prepared image prompt "${prompt}".`
    )
  );
}

function findPreparedAssistantResponseNode(snapshot, sentContext, prompt) {
  const sentBottom = Math.max(
    sentContext?.promptMatch?.node?.bounds?.bottom ?? 0,
    sentContext?.messagePreviewMatch?.node?.bounds?.bottom ?? 0
  );
  const viewportBottom = snapshot.viewportBounds?.bottom ?? Number.POSITIVE_INFINITY;

  return snapshot.nodes.find((node) => {
    if (!node.bounds || node.bounds.top <= sentBottom) {
      return false;
    }

    if (node.bounds.top > viewportBottom - DEFAULT_TAP_SAFE_BOTTOM_INSET_MIN_PX) {
      return false;
    }

    if (!isPreparedAssistantResponseCandidateNode(node)) {
      return false;
    }

    const hasResponseLabel = isPreparedAssistantResponseLabel(node.text, prompt)
      || isPreparedAssistantResponseLabel(node.contentDesc, prompt);
    return hasResponseLabel && isInsidePreparedAssistantResponseContent(snapshot, node, sentBottom);
  }) ?? null;
}

function isInsidePreparedAssistantResponseContent(snapshot, node, sentBottom) {
  if (!node.bounds) {
    return false;
  }

  const isInsideContentContainer = snapshot.nodes.some((container) => (
    isPreparedAssistantResponseContentContainerNode(container)
    && container.bounds
    && container.bounds.top > sentBottom
    && containsBounds(container.bounds, node.bounds)
  ));
  if (!isInsideContentContainer) {
    return false;
  }

  return snapshot.nodes.some((container) => (
    isPreparedAssistantCompleteMessageContainerNode(container)
    && container.bounds
    && container.bounds.top > sentBottom
    && containsBounds(container.bounds, node.bounds)
  ));
}

function isPreparedAssistantResponseContentContainerNode(node) {
  return [node.resourceId, node.contentDesc]
    .map(normalizeUiLabel)
    .some((label) => label.includes(ASSISTANT_MESSAGE_CONTENT_RESOURCE_ID_FRAGMENT));
}

function isPreparedAssistantCompleteMessageContainerNode(node) {
  return [node.resourceId, node.contentDesc]
    .map(normalizeUiLabel)
    .some((label) => label.includes(ASSISTANT_MESSAGE_COMPLETE_RESOURCE_ID_FRAGMENT));
}

function containsBounds(containerBounds, childBounds) {
  const tolerancePx = 2;
  return childBounds.left >= containerBounds.left - tolerancePx
    && childBounds.right <= containerBounds.right + tolerancePx
    && childBounds.top >= containerBounds.top - tolerancePx
    && childBounds.bottom <= containerBounds.bottom + tolerancePx;
}

function isPreparedAssistantResponseCandidateNode(node) {
  if (node.clickable === true) {
    return false;
  }

  const normalizedClassName = normalizeUiLabel(node.className);
  const normalizedResourceId = normalizeUiLabel(node.resourceId);
  const normalizedContentDesc = normalizeUiLabel(node.contentDesc);
  const structuralLabel = `${normalizedClassName} ${normalizedResourceId}`;
  const compactStructuralLabel = structuralLabel.replace(/[^a-z0-9]+/giu, "");
  if (
    /\b(?:tab|tabwidget|navigation|navbar|toolbar|actionbar|button|menu)\b/iu.test(structuralLabel)
    || compactStructuralLabel.includes("bottomnavigation")
    || compactStructuralLabel.includes("actionbar")
  ) {
    return false;
  }

  const navigationLabels = [
    ...HOME_TAB_LABELS,
    ...CHAT_TAB_LABELS,
    ...MODELS_TAB_LABELS,
    ...SETTINGS_TAB_LABELS,
  ].map(normalizeUiLabel).filter(Boolean);
  if (
    /\btab\b/iu.test(normalizedContentDesc)
    && navigationLabels.some((label) => normalizedContentDesc.includes(label))
  ) {
    return false;
  }

  return true;
}

function isPreparedAssistantResponseLabel(value, prompt) {
  const label = normalizeUiLabel(value);
  if (label.length < 2) {
    return false;
  }

  const normalizedPrompt = normalizeUiLabel(prompt);
  if (label === normalizedPrompt || label.includes(normalizedPrompt)) {
    return false;
  }

  if (/^\d+(?:\.\d+)?\s*t\/s$/iu.test(label)) {
    return false;
  }

  const letters = label.match(/\p{L}/gu) ?? [];
  if (letters.length < 4 || !/\p{L}{2,}/u.test(label)) {
    return false;
  }

  return !PREPARED_ASSISTANT_RESPONSE_NON_ANSWER_LABEL_FRAGMENTS.some((excludedLabel) => (
    label === excludedLabel || label.includes(excludedLabel)
  ));
}

function findPreparedSentMessageContext(snapshot, prompt) {
  const promptNodes = findMatchingNodes(snapshot, prompt, { visibleOnly: true });
  const previewMatches = MESSAGE_ATTACHMENT_PREVIEW_LABELS.flatMap((label) => (
    findMatchingNodes(snapshot, label, { visibleOnly: true }).map((node) => ({ label, node }))
  ));
  let bestMatch = null;

  for (const promptNode of promptNodes) {
    for (const previewMatch of previewMatches) {
      const score = scorePreparedSentMessagePair(promptNode.bounds, previewMatch.node.bounds);
      if (score === null) {
        continue;
      }

      if (!bestMatch || score < bestMatch.score) {
        bestMatch = {
          score,
          promptMatch: { label: prompt, node: promptNode },
          messagePreviewMatch: previewMatch,
        };
      }
    }
  }

  return bestMatch
    ? {
        promptMatch: bestMatch.promptMatch,
        messagePreviewMatch: bestMatch.messagePreviewMatch,
      }
    : null;
}

function scorePreparedSentMessagePair(promptBounds, previewBounds) {
  if (!promptBounds || !previewBounds) {
    return null;
  }

  const overlapWidth = Math.max(
    0,
    Math.min(promptBounds.right, previewBounds.right) - Math.max(promptBounds.left, previewBounds.left)
  );
  const minWidth = Math.max(1, Math.min(promptBounds.width, previewBounds.width));
  const horizontalOverlapRatio = overlapWidth / minWidth;
  if (horizontalOverlapRatio < 0.35) {
    return null;
  }

  const verticalGap = previewBounds.bottom <= promptBounds.top
    ? promptBounds.top - previewBounds.bottom
    : promptBounds.bottom <= previewBounds.top
      ? previewBounds.top - promptBounds.bottom
      : 0;
  if (verticalGap > 320) {
    return null;
  }

  const centerXDelta = Math.abs(promptBounds.centerX - previewBounds.centerX);
  const maxAllowedCenterXDelta = Math.max(promptBounds.width, previewBounds.width) * 0.75;
  if (centerXDelta > maxAllowedCenterXDelta) {
    return null;
  }

  const expectedImageAboveTextPenalty = previewBounds.bottom <= promptBounds.top ? 0 : 100;
  return (verticalGap * 10) + centerXDelta + expectedImageAboveTextPenalty;
}

async function waitForAnyTappableNode(adbPath, serial, labels, options = {}) {
  const { match, snapshot } = await waitForSnapshotMatch(
    adbPath,
    serial,
    options,
    (candidateSnapshot) => (
      options.allowBottomOverlay
        ? findAnyNodeInSnapshot(candidateSnapshot, labels, { visibleOnly: true })
        : findAnyNodeClearOfBottomOverlay(candidateSnapshot, labels, options)
    )
  );
  if (match) {
    return match;
  }

  throw new Error(
    withUiSnapshotSummary(
      snapshot,
      `Timed out waiting for a tappable node matching any of: ${labels.map((label) => `"${label}"`).join(", ")}.`
    )
  );
}


async function findAnyNodeNow(adbPath, serial, labels, options = {}) {
  return findAnyNodeInSnapshot(createUiSnapshot(adbPath, serial), labels, options);
}

async function findNodeNow(adbPath, serial, label, options = {}) {
  return findNodeInSnapshot(createUiSnapshot(adbPath, serial), label, options);
}

function dumpRetrievalUiHierarchy(adbPath, serial, options = {}) {
  return dumpUiHierarchy(adbPath, serial, { ...options, retrievalPoll: true });
}

function dumpStreamingUiHierarchy(adbPath, serial, options = {}) {
  // During synthesis or streaming the device can still own UiAutomation after a short
  // host-side timeout. Let its idle wait finish before starting a new dump.
  return dumpUiHierarchy(adbPath, serial, {
    ...options, streamingProbe: true, retrievalPoll: false, maxAttempts: 2,
  });
}

function createDocumentUiSnapshot(adbPath, serial, options = {}) {
  const snapshot = createUiSnapshot(adbPath, serial, {
    ...options, dumpUiHierarchy: options.dumpUiHierarchy ?? dumpStreamingUiHierarchy,
  });
  if (!snapshot.nodes.some((node) => node.packageName === appPackageName && hasPositiveBounds(node.bounds))) {
    throw new Error("Document QA could not observe the app.");
  }
  return snapshot;
}

function dumpUiHierarchy(adbPath, serial, options = {}) {
  const maxAttempts = options.maxAttempts ?? SCREENSHOT_CAPTURE_MAX_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? SCREENSHOT_CAPTURE_RETRY_DELAY_MS;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const runSleepSync = options.sleepSync ?? sleepSync;
  const failures = [];
  let timeouts = 0;
  // Use the full probe budget from the start. Killing the first local ADB client
  // while ranking is busy can leave the device-side dump competing with retries.
  const commandTimeoutMs = options.streamingProbe || options.retrievalPoll
    ? ADB_COMMAND_TIMEOUT_MS : UI_HIERARCHY_DUMP_COMMAND_TIMEOUT_MS;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const { result, xml } = captureAndroidUiHierarchy(adbPath, serial, {
      spawnSync: runSpawnSync, commandTimeoutMs,
    });
    if (xml) return xml;

    if (result.error) {
      if (!isRetryableSpawnError(result.error)) throw result.error;
      timeouts += 1;
      failures.push(describeSpawnError("uiautomator dump", result.error));
    } else {
      // Only report the fixed Android diagnostic, never raw XML or stderr.
      const busy = [result.stdout, result.stderr].some(value => /^\s*ERROR:\s*could not get idle state\.?\s*$/im.test(value ?? ""));
      failures.push(busy
        ? "uiautomator could not get idle state"
        : `uiautomator returned no complete UI hierarchy (status=${result.status})`);
    }

    if (attempt < maxAttempts) {
      if (!result.error && isAdbDeviceUnavailableResult(result)) {
        const waitResult = waitForAdbDevice(adbPath, serial, runSpawnSync);
        failures.push(describeSpawnResult("adb wait-for-device", waitResult));
      }
      log(`UI hierarchy dump attempt ${attempt} failed; retrying.`);
      runSleepSync(retryDelayMs);
    }
  }

  if (options.retrievalPoll && timeouts === maxAttempts && timeouts > 0) {
    // The evidence reader treats a missing node as pending. Its original deadline still applies.
    log("Retrieval UI probes timed out; waiting for a fresh observation.");
    return "";
  }
  throw new Error(
    `Failed to dump Android UI hierarchy after ${maxAttempts} attempts. `
    + failures.slice(-6).join(" | ")
  );
}

function createUiSnapshot(adbPath, serial, options = {}) {
  const dumpHierarchy = options.dumpUiHierarchy ?? dumpUiHierarchy;
  const dismissLauncherAnr =
    options.dismissExternalLauncherAnrDialog ?? dismissExternalLauncherAnrDialog;
  const pause = options.sleepSync ?? sleepSync;
  let hierarchy = dumpHierarchy(adbPath, serial);

  if (dismissLauncherAnr(adbPath, serial, appPackageName, hierarchy, options)) {
    log("Dismissed an external emulator launcher ANR dialog before reading scenario UI state.");
    pause(options.launcherAnrSettleMs ?? 250);
    hierarchy = dumpHierarchy(adbPath, serial);
  }

  return parseUiSnapshot(hierarchy);
}

function parseUiSnapshot(xml) {
  const nodes = parseUiNodes(xml);
  return {
    xml,
    nodes,
    viewportBounds: resolveViewportBounds(nodes),
  };
}

function parseUiNodes(xml) {
  const nodes = [];
  const nodeRegex = /<node\b([^>]*?)(?:\/>|>)/g;
  let match = nodeRegex.exec(xml);

  while (match) {
    const rawAttributes = match[1];
    const attributes = {};
    const attrRegex = /([\w:-]+)=(?:"([^"]*)"|'([^']*)')/g;
    let attrMatch = attrRegex.exec(rawAttributes);

    while (attrMatch) {
      attributes[attrMatch[1]] = decodeXmlEntities(attrMatch[2] ?? attrMatch[3]);
      attrMatch = attrRegex.exec(rawAttributes);
    }

    nodes.push({
      text: attributes.text || "",
      contentDesc: attributes["content-desc"] || "",
      className: attributes.class || "",
      resourceId: attributes["resource-id"] || "",
      packageName: attributes.package || "",
      clickable: attributes.clickable === "true",
      checked: attributes.checked === "true",
      focused: attributes.focused === "true",
      enabled: attributes.enabled !== "false",
      selected: attributes.selected === "true",
      bounds: parseBounds(attributes.bounds),
    });

    match = nodeRegex.exec(xml);
  }

  return nodes;
}

function matchesLabel(node, label) {
  const normalizedLabel = normalizeUiLabel(label);
  const normalizedText = normalizeUiLabel(node.text);
  const normalizedContentDesc = normalizeUiLabel(node.contentDesc);

  return (
    node.text === label
    || node.contentDesc === label
    || node.contentDesc.endsWith(`, ${label}`)
    || node.contentDesc.includes(`, ${label},`)
    || normalizedText === normalizedLabel
    || normalizedContentDesc === normalizedLabel
    || normalizedContentDesc.endsWith(`, ${normalizedLabel}`)
    || normalizedContentDesc.includes(`, ${normalizedLabel},`)
  );
}

function matchesUiFragment(node, fragment) {
  const normalizedFragment = normalizeUiLabel(fragment);
  const normalizedText = normalizeUiLabel(node.text);
  const normalizedContentDesc = normalizeUiLabel(node.contentDesc);

  return normalizedText.includes(normalizedFragment)
    || normalizedContentDesc.includes(normalizedFragment);
}

function findAnyNodeInSnapshot(snapshot, labels, options = {}, picker = pickBestNode) {
  for (const label of labels) {
    const matches = findMatchingNodes(snapshot, label, options);
    if (matches.length > 0) {
      return { label, node: picker(matches) };
    }
  }

  return null;
}

function findNodeInSnapshot(snapshot, label, options = {}) {
  const matches = findMatchingNodes(snapshot, label, options);
  if (matches.length === 0) {
    return null;
  }

  return pickBestNode(matches);
}

function isAppForegroundSnapshot(snapshot) {
  if (!appPackageName) {
    return false;
  }

  if (snapshot.nodes.some((node) => node.packageName === appPackageName)) {
    return true;
  }

  const hasAppTitle = findAnyNodeInSnapshot(snapshot, APP_TITLE_LABELS, {
    visibleOnly: true,
  });
  const hasAppForegroundMarker = findAnyNodeInSnapshot(snapshot, APP_FOREGROUND_MARKER_LABELS, {
    visibleOnly: true,
  });

  return Boolean(hasAppTitle && hasAppForegroundMarker);
}

function isPackageResumedActivity(dumpsysOutput, packageName) {
  return Boolean(packageName && parseResumedActivityPackage(dumpsysOutput) === packageName);
}

function parseResumedActivityPackage(dumpsysOutput) {
  return String(dumpsysOutput).match(
    /(?:topResumedActivity|mResumedActivity)=[^\r\n]*\bu\d+\s+([a-zA-Z0-9._]+)\//u
  )?.[1] || null;
}

function isScenarioAppForegroundEvidence(dumpsysOutput, snapshot, packageName) {
  const resumedPackageName = parseResumedActivityPackage(dumpsysOutput);
  if (resumedPackageName) {
    return resumedPackageName === packageName;
  }
  return isAppForegroundSnapshot(snapshot);
}

function findNodesForLabelsInSnapshot(snapshot, labels, options = {}) {
  const results = [];

  for (const label of labels) {
    results.push(...findMatchingNodes(snapshot, label, options));
  }

  return dedupeNodes(results);
}

function findMatchingNodes(snapshot, label, options = {}) {
  const viewportBounds = options.visibleOnly ? snapshot.viewportBounds : null;
  const matchNode = options.matchMode === "fragment" ? matchesUiFragment : matchesLabel;

  return snapshot.nodes.filter((node) => {
    if (!matchNode(node, label)) {
      return false;
    }

    if (options.visibleOnly) {
      if (!node.bounds) {
        return false;
      }

      if (viewportBounds && !isBoundsInViewport(node.bounds, viewportBounds)) {
        return false;
      }
    }

    return true;
  });
}

function dedupeNodes(nodes) {
  const seen = new Set();
  const results = [];

  for (const node of nodes) {
    const bounds = node.bounds
      ? `${node.bounds.left}:${node.bounds.top}:${node.bounds.right}:${node.bounds.bottom}`
      : "no-bounds";
    const key = `${normalizeUiLabel(node.text)}|${normalizeUiLabel(node.contentDesc)}|${bounds}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    results.push(node);
  }

  return results;
}

function pickClosestNodePair(sourceNodes, targetNodes) {
  let bestPair = null;

  for (const sourceNode of sourceNodes) {
    if (!sourceNode.bounds) {
      continue;
    }

    for (const targetNode of targetNodes) {
      if (!targetNode.bounds) {
        continue;
      }

      const verticalDistance = Math.abs(sourceNode.bounds.centerY - targetNode.bounds.centerY);
      const horizontalDistance = Math.abs(sourceNode.bounds.centerX - targetNode.bounds.centerX);
      const score = verticalDistance * 10 + horizontalDistance;

      if (!bestPair || score < bestPair.score) {
        bestPair = {
          sourceNode,
          targetNode,
          score,
        };
      }
    }
  }

  return bestPair;
}

function normalizeUiLabel(value) {
  return (value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function resolveViewportBounds(nodes) {
  if (!nodes || nodes.length === 0) {
    return null;
  }

  const candidates = nodes
    .map((node) => node.bounds)
    .filter(Boolean);

  if (candidates.length === 0) {
    return null;
  }

  return candidates.reduce((best, next) => (next.area > best.area ? next : best));
}

function isBoundsInViewport(bounds, viewportBounds) {
  if (!hasPositiveBounds(bounds) || !hasPositiveBounds(viewportBounds)) {
    return false;
  }

  return (
    bounds.centerX >= viewportBounds.left
    && bounds.centerX <= viewportBounds.right
    && bounds.centerY >= viewportBounds.top
    && bounds.centerY <= viewportBounds.bottom
  );
}

function hasPositiveBounds(bounds) {
  return Boolean(bounds)
    && Number.isFinite(bounds.width)
    && Number.isFinite(bounds.height)
    && bounds.width > 0
    && bounds.height > 0;
}

function findAnyNodeClearOfBottomOverlay(snapshot, labels, options = {}) {
  for (const label of labels) {
    const nodes = findMatchingNodes(snapshot, label, { visibleOnly: true })
      .filter((node) => isBoundsClearOfBottomOverlay(node.bounds, snapshot.viewportBounds, options));

    const node = pickBestNode(nodes);
    if (node) {
      return { label, node };
    }
  }

  return null;
}

function isBoundsClearOfBottomOverlay(bounds, viewportBounds, options = {}) {
  if (!isBoundsInViewport(bounds, viewportBounds)) {
    return false;
  }

  const bottomInsetPx = resolveTapSafeBottomInsetPx(viewportBounds, options);
  return bounds.centerY <= viewportBounds.bottom - bottomInsetPx;
}

function resolveTapSafeBottomInsetPx(viewportBounds, options = {}) {
  if (Number.isFinite(options.bottomSafeInsetPx) && options.bottomSafeInsetPx >= 0) {
    return options.bottomSafeInsetPx;
  }

  const ratio = Number.isFinite(options.bottomSafeInsetRatio)
    ? options.bottomSafeInsetRatio
    : DEFAULT_TAP_SAFE_BOTTOM_INSET_RATIO;
  const minPx = Number.isFinite(options.minBottomSafeInsetPx)
    ? options.minBottomSafeInsetPx
    : DEFAULT_TAP_SAFE_BOTTOM_INSET_MIN_PX;

  return Math.max(minPx, Math.round(viewportBounds.height * ratio));
}

function pickBestNode(nodes) {
  return [...nodes].sort((left, right) => {
    const clickableDelta = Number(right.clickable) - Number(left.clickable);
    if (clickableDelta !== 0) {
      return clickableDelta;
    }

    const leftArea = left.bounds ? left.bounds.area : Number.MAX_SAFE_INTEGER;
    const rightArea = right.bounds ? right.bounds.area : Number.MAX_SAFE_INTEGER;
    return leftArea - rightArea;
  })[0];
}

function pickBottomMostNode(nodes) {
  return [...nodes].sort((left, right) => {
    const clickableDelta = Number(right.clickable) - Number(left.clickable);
    if (clickableDelta !== 0) {
      return clickableDelta;
    }

    const leftY = left.bounds ? left.bounds.centerY : -1;
    const rightY = right.bounds ? right.bounds.centerY : -1;
    if (leftY !== rightY) {
      return rightY - leftY;
    }

    const leftArea = left.bounds ? left.bounds.area : Number.MAX_SAFE_INTEGER;
    const rightArea = right.bounds ? right.bounds.area : Number.MAX_SAFE_INTEGER;
    return leftArea - rightArea;
  })[0];
}

function findBottomTabNodeInSnapshot(snapshot, labels) {
  return findAnyNodeInSnapshot(
    snapshot,
    labels,
    { visibleOnly: true },
    pickBottomMostNode
  );
}

function getBottomTabTapPoint(node) {
  if (!node?.bounds) {
    return null;
  }

  // React Native's collapsed warning banner can cover the lower half of the floating tab bar.
  // The tab root remains fully clickable, so prefer its upper quarter instead of the center.
  const upperInset = Math.max(8, Math.min(32, Math.round(node.bounds.height * 0.25)));
  return {
    centerX: node.bounds.centerX,
    centerY: Math.min(node.bounds.bottom - 1, node.bounds.top + upperInset),
  };
}

function parseBounds(rawBounds) {
  if (!rawBounds) {
    return null;
  }

  const match = rawBounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  if (!match) {
    return null;
  }

  const [, left, top, right, bottom] = match.map(Number);
  const width = right - left;
  const height = bottom - top;

  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
    area: width * height,
    centerX: Math.round(left + width / 2),
    centerY: Math.round(top + height / 2),
  };
}

async function dismissDebuggerBannerIfPresent(adbPath, serial) {
  const { nodes } = createUiSnapshot(adbPath, serial);
  const hasDevMenu = nodes.some(
    (node) =>
      node.text === "React Native Dev Menu"
      || node.contentDesc.includes("React Native Dev Menu")
  );

  if (hasDevMenu) {
    runChecked(adbPath, ["-s", serial, "shell", "input", "keyevent", "4"]);
    await delay(600);
    return;
  }

  const hasDebuggerBanner = nodes.some(
    (node) =>
      node.text === "Open debugger to view warnings."
      || node.contentDesc.includes("Open debugger to view warnings.")
  );

  if (!hasDebuggerBanner) {
    return;
  }

  const closeButton = [...nodes]
    .filter(
      (node) =>
        node.clickable
        && node.bounds
        && node.bounds.top > 2000
        && node.bounds.width <= 120
        && node.bounds.height <= 120
    )
    .sort((left, right) => right.bounds.centerX - left.bounds.centerX)[0];

  if (!closeButton) {
    return;
  }

  runChecked(adbPath, [
    "-s",
    serial,
    "shell",
    "input",
    "tap",
    `${closeButton.bounds.centerX}`,
    `${closeButton.bounds.centerY}`,
  ]);

  await delay(600);
}

function decodeXmlEntities(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#10;/g, "\n");
}

function summarizeUiSnapshot(snapshot, options = {}) {
  const maxItems = options.maxItems ?? 10;
  const maxLabelLength = options.maxLabelLength ?? 80;

  try {
    const { nodes, viewportBounds } = snapshot;
    const seen = new Set();

    const visibleNodes = nodes
      .filter((node) => {
        if (!node.bounds) {
          return false;
        }

        if (viewportBounds && !isBoundsInViewport(node.bounds, viewportBounds)) {
          return false;
        }

        return Boolean((node.text || node.contentDesc || "").trim());
      })
      .sort((left, right) => {
        if (left.bounds.top !== right.bounds.top) {
          return left.bounds.top - right.bounds.top;
        }

        return left.bounds.left - right.bounds.left;
      });

    const items = [];

    for (const node of visibleNodes) {
      const raw = node.text || node.contentDesc;
      if (!raw) {
        continue;
      }

      let label = raw.replace(/\s+/g, " ").trim();
      if (!label) {
        continue;
      }

      if (label.length > maxLabelLength) {
        label = `${label.slice(0, Math.max(0, maxLabelLength - 3))}...`;
      }

      const key = normalizeUiLabel(label);
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      items.push(label);

      if (items.length >= maxItems) {
        break;
      }
    }

    if (items.length === 0) {
      return "<no visible text>";
    }

    return items.join(" | ");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `<ui dump unavailable: ${message}>`;
  }
}

function summarizeCurrentUi(adbPath, serial, options = {}) {
  try {
    return summarizeUiSnapshot(createUiSnapshot(adbPath, serial), options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `<ui dump unavailable: ${message}>`;
  }
}

function withUiSummary(adbPath, serial, message) {
  return `${message}\nVisible UI: ${summarizeCurrentUi(adbPath, serial)}`;
}

function withUiSnapshotSummary(snapshot, message) {
  return `${message}\nVisible UI: ${summarizeUiSnapshot(snapshot)}`;
}

function sanitizeArtifactStem(value) {
  return `${value || "artifact"}`.replace(/[^a-zA-Z0-9._-]+/g, "-");
}

function parseExactAndroidPackageListUid(output, packageName) {
  const matchingUids = new Set();
  for (const rawLine of `${output}`.split(/\r?\n/)) {
    const match = rawLine.trim().match(/^package:(\S+)\s+uid:(\d+)$/);
    if (match?.[1] === packageName) {
      matchingUids.add(match[2]);
    }
  }
  return matchingUids.size === 1 ? [...matchingUids][0] : null;
}

const ANDROID_UID_PER_USER_RANGE = 100_000;

function isAndroidUidForUser(uid, userId) {
  const numericUid = Number.parseInt(uid, 10);
  const numericUserId = Number.parseInt(userId, 10);
  return Number.isInteger(numericUid)
    && Number.isInteger(numericUserId)
    && Math.floor(numericUid / ANDROID_UID_PER_USER_RANGE) === numericUserId;
}

function isAndroidPackageInstalledForUser(packageDump, userId) {
  const userLine = new RegExp(
    `^\\s*User ${escapeRegex(userId)}:\\s+([^\\r\\n]*)$`,
    "mu"
  ).exec(String(packageDump || ""))?.[1];
  return Boolean(userLine && /\binstalled=true\b/u.test(userLine));
}

function resolveAndroidPackageUid(adbPath, serial, packageName, options = {}) {
  const capture = options.runCapture || runCapture;
  const currentUserId = options.userId ?? readAndroidCurrentUserId(adbPath, serial, {
    runCapture: capture,
  });
  let packageList = null;
  let packageListError = null;
  try {
    packageList = capture(
      adbPath,
      [
        "-s",
        serial,
        "shell",
        "cmd",
        "package",
        "list",
        "packages",
        "--user",
        currentUserId,
        "-U",
        packageName,
      ]
    );
  } catch (error) {
    packageListError = error;
  }

  const packageListUid = parseExactAndroidPackageListUid(packageList || "", packageName);
  if (packageListUid && isAndroidUidForUser(packageListUid, currentUserId)) {
    return packageListUid;
  }

  let packageDump = null;
  let packageDumpError = null;
  try {
    packageDump = capture(
      adbPath,
      ["-s", serial, "shell", "dumpsys", "package", packageName]
    );
  } catch (error) {
    packageDumpError = error;
  }

  const packageAppId = packageDump?.match(/(?:^|\s)(?:userId|appId)=(\d+)\b/m)?.[1] || null;
  if (packageAppId && isAndroidPackageInstalledForUser(packageDump, currentUserId)) {
    const appId = Number.parseInt(packageAppId, 10) % ANDROID_UID_PER_USER_RANGE;
    return String(Number.parseInt(currentUserId, 10) * ANDROID_UID_PER_USER_RANGE + appId);
  }

  const bothInspectionsFailed = packageDumpError && packageListError;
  const detail = bothInspectionsFailed
    ? "both package inspection commands failed"
    : `installed package metadata has no unambiguous exact-package UID for user ${currentUserId}`;
  throw new ScenarioPreconditionFailureError(
    `Could not resolve the Android UID for ${packageName}; ${detail}.`,
    { cause: packageListError || packageDumpError || undefined }
  );
}

function readAndroidLogcatStartEpoch(adbPath, serial, options = {}) {
  const capture = options.runCapture || runCapture;
  let output;
  try {
    output = capture(adbPath, ["-s", serial, "shell", "date", "+%s.%3N"]);
  } catch (error) {
    throw new ScenarioPreconditionFailureError(
      `Could not establish the Android logcat start boundary: ${error.message}`,
      { cause: error }
    );
  }
  const epoch = output.trim().match(/^(\d{9,})\.(\d{3,6})$/);
  if (!epoch) {
    throw new ScenarioPreconditionFailureError(
      `Android returned an unsupported logcat start timestamp: ${JSON.stringify(output.trim())}.`
    );
  }
  return `${epoch[1]}.${epoch[2]}`;
}

function awaitWithTimeout(promise, timeoutMs, message) {
  let timeoutId;
  const timeoutPromise = new Promise((resolve, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
}

function escapeAndroidLogcatRegex(value) {
  return `${value}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function synchronizeAndroidLogcatCollector(collector) {
  const streams = collector.streams || [];
  collector.started = streams.length === collector.expectedStreamCount
    && streams.every((stream) => stream.started);
  collector.closed = streams.length === collector.expectedStreamCount
    && streams.every((stream) => stream.closed);
  collector.stopped = streams.length === collector.expectedStreamCount
    && streams.every((stream) => stream.stopped);
  collector.error = streams.find((stream) => stream.error)?.error || collector.error || null;
  return collector;
}

function spawnAndroidLogcatStream(collector, definition, dependencies) {
  const { fsImpl, spawnProcess, captureOwnership, requireOwnership } = dependencies;
  let rawLogFd;
  try {
    rawLogFd = fsImpl.openSync(definition.rawLogPath, "wx");
  } catch (error) {
    throw new Error(`Could not prepare one private Android logcat stream: ${error.code || "filesystem error"}.`);
  }

  let child;
  try {
    child = spawnProcess(collector.adbPath, definition.args, {
      stdio: ["ignore", rawLogFd, rawLogFd],
      windowsHide: true,
    });
  } catch (error) {
    fsImpl.closeSync(rawLogFd);
    try {
      fsImpl.rmSync(definition.rawLogPath, { force: true });
    } catch {
      // The generic collector failure below must not expose the private path.
    }
    throw error;
  }

  let resolveStarted;
  let rejectStarted;
  let resolveClosed;
  const startedPromise = new Promise((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
  });
  const closedPromise = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  const stream = {
    ...definition,
    child,
    started: false,
    closed: false,
    stopped: false,
    stopRequested: false,
    error: null,
    close: null,
    startedPromise,
    closedPromise,
    resolveClosed,
    ownership: null,
    ownershipBoundary: child.pocketAiOwnershipBoundary || null,
  };
  collector.streams.push(stream);

  child.once("spawn", () => {
    try {
      if (Number.isSafeInteger(child.pid) && child.pid > 0) {
        stream.ownership = captureOwnership(child.pid, {
          ownershipBoundary: stream.ownershipBoundary,
        });
      }
      if (requireOwnership && !stream.ownership?.processIdentity?.startMarker) {
        throw new Error(`Could not authenticate ownership of the Android ${stream.kind} logcat process.`);
      }
      stream.started = true;
      synchronizeAndroidLogcatCollector(collector);
      resolveStarted();
    } catch (error) {
      stream.error = error;
      synchronizeAndroidLogcatCollector(collector);
      rejectStarted(error);
    }
  });
  child.once("error", (error) => {
    stream.error = error;
    synchronizeAndroidLogcatCollector(collector);
    if (!stream.started) {
      rejectStarted(error);
    }
  });
  child.once("close", (code, signal) => {
    stream.closed = true;
    stream.close = { code, signal };
    resolveClosed();
    synchronizeAndroidLogcatCollector(collector);
    if (!stream.started) {
      rejectStarted(new Error(
        `Android ${stream.kind} logcat exited before capture began (code=${code}, signal=${signal || "none"}).`
      ));
    }
  });
  fsImpl.closeSync(rawLogFd);
  return stream;
}

function forceTerminateAndroidLogcatStream(collector, stream, options = {}) {
  if (stream.closed) {
    return true;
  }

  const processId = stream.child?.pid;
  if (!Number.isSafeInteger(processId) || processId <= 0) {
    return false;
  }

  stream.stopRequested = true;
  const stopOwnedProcessTree = options.stopOwnedProcessTreeByPid
    || collector.stopOwnedProcessTreeByPid
    || stopOwnedProcessTreeByPid;
  const ownership = stream.ownership || {};
  let stopped = false;
  try {
    stopped = stopOwnedProcessTree(processId, {
      expectedIdentity: ownership.processIdentity,
      expectedProcessTreeIdentities: ownership.processTreeIdentities,
      ownershipBoundary: ownership.ownershipBoundary || stream.ownershipBoundary,
      trustedChildHandle: true,
      killRoot: () => stream.child.kill("SIGKILL"),
      gracefulTimeoutMs: options.gracefulTimeoutMs ?? LOGCAT_COLLECTOR_FORCE_STOP_TIMEOUT_MS,
      forcefulTimeoutMs: options.forcefulTimeoutMs ?? LOGCAT_COLLECTOR_FORCE_STOP_TIMEOUT_MS,
    });
  } catch {
    stopped = false;
  }
  if (!stopped) {
    return false;
  }

  stream.closed = true;
  stream.forcedTermination = true;
  stream.close = stream.close || { code: null, signal: "OWNERSHIP_FALLBACK" };
  stream.resolveClosed?.();
  synchronizeAndroidLogcatCollector(collector);
  return true;
}

function forceTerminateAndroidLogcatCollector(collector, options = {}) {
  if (!collector) {
    return true;
  }
  collector.stopRequested = true;
  for (const stream of collector.streams || []) {
    if (!stream.closed) {
      forceTerminateAndroidLogcatStream(collector, stream, options);
    }
  }
  synchronizeAndroidLogcatCollector(collector);
  return (collector.streams || []).every((stream) => stream.closed);
}

async function startAndroidLogcatCollector({
  adbPath,
  serial,
  packageName,
  stem,
}, options = {}) {
  const fsImpl = options.fs || fs;
  const spawnProcess = options.spawn || ((command, args, spawnOptions) => spawnOwnedProcess(
    command,
    args,
    {
      ...spawnOptions,
      cwd: projectRoot,
      detached: process.platform !== "win32",
    }
  ));
  const captureOwnership = options.captureOwnership || captureOwnedProcessOwnership;
  const requireOwnership = options.requireOwnership ?? !options.spawn;
  const privateRoot = path.resolve(options.privateRoot || PRIVATE_LOGCAT_DIRECTORY);
  const runCaptureForCollector = options.runCapture || runCapture;
  const uid = options.packageUid || resolveAndroidPackageUid(adbPath, serial, packageName, {
    runCapture: runCaptureForCollector,
    userId: options.userId,
  });
  const startEpoch = readAndroidLogcatStartEpoch(adbPath, serial, {
    runCapture: runCaptureForCollector,
  });
  const rawStem = `${sanitizeArtifactStem(stem)}-${process.pid}-${Date.now()}`;
  const rawLogPath = path.join(privateRoot, `${rawStem}.app.raw.log`);
  const systemRawLogPath = path.join(privateRoot, `${rawStem}.system-anr.raw.log`);
  try {
    fsImpl.mkdirSync(privateRoot, { recursive: true });
  } catch (error) {
    throw new ScenarioPreconditionFailureError(
      `Could not prepare private Android logcat storage: ${error.code || "filesystem error"}.`,
      { cause: error }
    );
  }

  const collector = {
    adbPath,
    packageName,
    uid,
    startEpoch,
    rawLogPath,
    systemRawLogPath,
    rawLogPaths: [rawLogPath, systemRawLogPath],
    fs: fsImpl,
    streams: [],
    expectedStreamCount: 2,
    started: false,
    closed: false,
    stopped: false,
    stopAttempted: false,
    stopRequested: false,
    stopPromise: null,
    error: null,
    startError: null,
    stopOwnedProcessTreeByPid: options.stopOwnedProcessTreeByPid || stopOwnedProcessTreeByPid,
  };
  options.onCollectorCreated?.(collector);

  const sharedArgs = [
    "-s",
    serial,
    "logcat",
    "-b",
    "all",
  ];
  const streamDefinitions = [
    {
      kind: "app",
      rawLogPath,
      args: [
        ...sharedArgs,
        `--uid=${uid}`,
        "-T",
        startEpoch,
        "-v",
        "threadtime",
      ],
    },
    {
      kind: "system-anr",
      rawLogPath: systemRawLogPath,
      args: [
        ...sharedArgs,
        "--uid=1000",
        "-T",
        startEpoch,
        "-v",
        "threadtime",
        "--regex",
        `ANR in ${escapeAndroidLogcatRegex(packageName)}`,
        "ActivityManager:V",
        "*:S",
      ],
    },
  ];

  try {
    for (const definition of streamDefinitions) {
      spawnAndroidLogcatStream(collector, definition, {
        fsImpl,
        spawnProcess,
        captureOwnership,
        requireOwnership,
      });
    }
    await awaitWithTimeout(
      Promise.all(collector.streams.map((stream) => stream.startedPromise)),
      options.startTimeoutMs ?? LOGCAT_COLLECTOR_START_TIMEOUT_MS,
      "Timed out waiting for the app/system-scoped Android logcat collectors to start."
    );
    const earlyExit = collector.streams.find((stream) => stream.closed);
    if (earlyExit) {
      throw new Error(
        `Android ${earlyExit.kind} logcat exited before the scenario began (code=${earlyExit.close?.code}, signal=${earlyExit.close?.signal || "none"}).`
      );
    }
    synchronizeAndroidLogcatCollector(collector);
    if (!collector.started) {
      throw new Error("Android logcat collectors did not reach their complete owned-start state.");
    }
  } catch (error) {
    collector.startError = error;
    collector.stopRequested = true;
    for (const stream of collector.streams) {
      stream.stopRequested = true;
      if (!stream.closed) {
        try {
          stream.child.kill("SIGKILL");
        } catch {
          // Authenticated ownership cleanup below remains authoritative.
        }
      }
    }
    await Promise.all(collector.streams.map(async (stream) => {
      if (stream.closed) {
        return;
      }
      try {
        await awaitWithTimeout(
          stream.closedPromise,
          options.forceStopTimeoutMs ?? LOGCAT_COLLECTOR_FORCE_STOP_TIMEOUT_MS,
          "Timed out terminating an Android logcat collector that failed to start."
        );
      } catch {
        forceTerminateAndroidLogcatStream(collector, stream, options);
      }
    }));
    synchronizeAndroidLogcatCollector(collector);
    const allOwnedProcessesReleased = collector.streams.every((stream) => stream.closed);
    if (allOwnedProcessesReleased) {
      for (const privatePath of collector.rawLogPaths) {
        try {
          fsImpl.rmSync(privatePath, { force: true });
        } catch {
          // The generic collector failure below must not expose the private path.
        }
      }
      options.onCollectorCreated?.(null);
    }
    const cleanupSuffix = allOwnedProcessesReleased
      ? ""
      : " One or more owned collector processes remain retained for a later authenticated cleanup retry.";
    throw new ScenarioPreconditionFailureError(
      `Could not start the app/system-scoped Android logcat collectors: ${error.message}${cleanupSuffix}`,
      { cause: error }
    );
  }

  return collector;
}

async function stopAndroidLogcatStream(collector, stream, options = {}) {
  if (!stream.started) {
    throw new Error(`The Android ${stream.kind} logcat collector never started.`);
  }
  if (stream.closed && !stream.stopRequested) {
    throw new Error(
      `Android ${stream.kind} logcat exited before the step completed (code=${stream.close?.code}, signal=${stream.close?.signal || "none"}).`
    );
  }

  stream.stopRequested = true;
  let stopFailure = stream.error;
  if (!stream.closed) {
    // ChildProcess.kill() can return false when the process exits between the
    // closed-state check above and signal delivery. The close event, bounded
    // wait, and authenticated ownership fallback are the authoritative stop
    // proof; the advisory return value must not poison an otherwise complete
    // evidence interval.
    stream.child.kill();
    try {
      await awaitWithTimeout(
        stream.closedPromise,
        options.stopTimeoutMs ?? LOGCAT_COLLECTOR_STOP_TIMEOUT_MS,
        `Timed out waiting for the Android ${stream.kind} logcat collector to stop.`
      );
    } catch (error) {
      stopFailure = stopFailure || error;
      stream.child.kill("SIGKILL");
      try {
        await awaitWithTimeout(
          stream.closedPromise,
          options.forceStopTimeoutMs ?? LOGCAT_COLLECTOR_FORCE_STOP_TIMEOUT_MS,
          `Timed out force-stopping the Android ${stream.kind} logcat collector.`
        );
      } catch (forceStopError) {
        const ownershipFallbackStopped = forceTerminateAndroidLogcatStream(
          collector,
          stream,
          options
        );
        const ownershipSuffix = ownershipFallbackStopped
          ? " The owned collector was terminated by its authenticated process boundary."
          : "";
        throw new Error(`${stopFailure.message} ${forceStopError.message}${ownershipSuffix}`);
      }
    }
  }

  stopFailure = stopFailure || stream.error;
  if (stopFailure) {
    throw new Error(`Android ${stream.kind} logcat collection failed: ${stopFailure.message}`);
  }
  stream.stopped = true;
  synchronizeAndroidLogcatCollector(collector);
}

async function stopAndroidLogcatCollector(collector, options = {}) {
  if (!collector) {
    return;
  }
  if (collector.stopPromise) {
    return collector.stopPromise;
  }

  collector.stopAttempted = true;
  collector.stopRequested = true;
  collector.stopPromise = (async () => {
    const failures = [];
    if (collector.streams.length !== collector.expectedStreamCount) {
      failures.push(new Error("Android logcat evidence is missing one or more required collectors."));
    }
    const results = await Promise.allSettled(
      collector.streams.map((stream) => stopAndroidLogcatStream(collector, stream, options))
    );
    for (const result of results) {
      if (result.status === "rejected") {
        failures.push(result.reason);
      }
    }
    synchronizeAndroidLogcatCollector(collector);
    if (failures.length > 0) {
      throw new ScenarioPreconditionFailureError(
        failures.map((failure) => failure.message).join(" "),
        { cause: failures[0] }
      );
    }
    collector.stopped = true;
  })();
  return collector.stopPromise;
}

function readBoundedAndroidLogcatFile(collector, rawLogPath, stat) {
  let descriptor;
  try {
    descriptor = collector.fs.openSync(rawLogPath, "r");
    const snapshot = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < snapshot.length) {
      const bytesRead = collector.fs.readSync(
        descriptor,
        snapshot,
        offset,
        snapshot.length - offset,
        offset
      );
      if (bytesRead === 0) {
        break;
      }
      offset += bytesRead;
    }
    return snapshot.subarray(0, offset).toString("utf8");
  } finally {
    if (descriptor != null) {
      collector.fs.closeSync(descriptor);
    }
  }
}

function extractTargetSystemAnrLines(rawLog, packageName) {
  const targetAnr = new RegExp(
    `\\bANR in ${escapeAndroidLogcatRegex(packageName)}(?=\\s|:|$)`,
    "i"
  );
  const targetLines = [];
  for (const rawLine of `${rawLog || ""}`.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^-+\s+beginning of\s+/i.test(line)) {
      continue;
    }
    if (!targetAnr.test(line)) {
      throw new ScenarioPreconditionFailureError(
        "The system Android logcat stream contained unrelated output; refusing to publish it."
      );
    }
    if (!/\bActivityManager\s*:/i.test(line)) {
      throw new ScenarioPreconditionFailureError(
        "The system Android logcat stream contained output outside the ActivityManager ANR contract."
      );
    }
    targetLines.push(rawLine);
  }
  return targetLines;
}

function readAndroidLogcatCollector(collector, options = {}) {
  if (!collector?.started || collector.streams.length !== collector.expectedStreamCount) {
    throw new ScenarioPreconditionFailureError(
      "Android logcat evidence is unavailable because both required collectors were not started."
    );
  }
  const streamError = collector.streams.find((stream) => stream.error)?.error || collector.error;
  if (streamError) {
    throw new ScenarioPreconditionFailureError(
      `Android logcat evidence collection failed: ${streamError.message}`,
      { cause: streamError }
    );
  }
  const earlyExit = collector.streams.find((stream) => stream.closed && !stream.stopRequested);
  if (earlyExit) {
    throw new ScenarioPreconditionFailureError(
      `Android ${earlyExit.kind} logcat collector exited before the step completed (code=${earlyExit.close?.code}, signal=${earlyExit.close?.signal || "none"}).`
    );
  }
  const requireStopped = options.requireStopped !== false;
  if (requireStopped && !collector.stopped) {
    throw new ScenarioPreconditionFailureError(
      "Android logcat evidence is incomplete because its collectors have not stopped cleanly."
    );
  }

  let streamStats;
  try {
    streamStats = collector.streams.map((stream) => ({
      stream,
      stat: collector.fs.statSync(stream.rawLogPath),
    }));
  } catch (error) {
    throw new ScenarioPreconditionFailureError(
      `Could not read private Android logcat evidence: ${error.code || "filesystem error"}.`,
      { cause: error }
    );
  }
  const maxBytes = options.maxBytes ?? LOGCAT_EVIDENCE_MAX_BUFFER_BYTES;
  const totalBytes = streamStats.reduce((total, entry) => total + entry.stat.size, 0);
  if (totalBytes > maxBytes) {
    throw new ScenarioPreconditionFailureError(
      `Android logcat evidence exceeded the ${maxBytes}-byte safety limit.`
    );
  }

  let outputs;
  try {
    outputs = Object.fromEntries(streamStats.map(({ stream, stat }) => [
      stream.kind,
      readBoundedAndroidLogcatFile(collector, stream.rawLogPath, stat),
    ]));
  } catch (error) {
    throw new ScenarioPreconditionFailureError(
      `Could not read private Android logcat evidence: ${error.code || "filesystem error"}.`,
      { cause: error }
    );
  }
  const systemAnrLines = extractTargetSystemAnrLines(outputs["system-anr"], collector.packageName);
  const appOutput = outputs.app || "";
  if (systemAnrLines.length === 0) {
    return appOutput;
  }
  const separator = appOutput && !appOutput.endsWith("\n") ? "\n" : "";
  return `${appOutput}${separator}${systemAnrLines.join("\n")}\n`;
}

function cleanupAndroidLogcatCollector(collector) {
  if (!collector) {
    return;
  }
  if ((collector.streams || []).some((stream) => !stream.closed)) {
    if (!forceTerminateAndroidLogcatCollector(collector)) {
      throw new ScenarioPreconditionFailureError(
        "Refusing to remove private Android logcat files while a collector may still be running."
      );
    }
  }
  let removalError = null;
  for (const privatePath of collector.rawLogPaths || [collector.rawLogPath]) {
    try {
      collector.fs.rmSync(privatePath, { force: true });
    } catch (error) {
      removalError = removalError || error;
    }
  }
  if (removalError) {
    throw new ScenarioPreconditionFailureError(
      `Could not remove private Android logcat evidence: ${removalError.code || "filesystem error"}.`,
      { cause: removalError }
    );
  }
}

function sanitizeQaLogcat(logcat) {
  return sanitizeAndroidQaText(logcat, {
    maxChars: LOGCAT_EVIDENCE_MAX_BUFFER_BYTES,
    sensitiveRoots: [projectRoot],
  });
}

function scanFatalAndroidLogs(logcat, patterns = FATAL_LOG_PATTERNS) {
  return patterns
    .map((pattern) => ({ pattern: pattern.source, matched: pattern.test(logcat) }))
    .filter((entry) => entry.matched)
    .map((entry) => entry.pattern);
}

function resolveObservedJsSurface(snapshot) {
  return isAppForegroundSnapshot(snapshot) ? "foreground" : "stopped";
}

function captureEvidenceArtifacts({
  adbPath,
  serial,
  stem,
  screenshotPath = null,
  expectedJsSurface = "foreground",
  allowValidationFailure = false,
  logcatCollector = null,
  requireCompleteLogInterval = true,
}) {
  const evidenceRoot = path.join(artifactsRoot, BRANCH_EVIDENCE_DIRECTORY);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const resolvedStem = sanitizeArtifactStem(stem);
  const resolvedScreenshotPath = screenshotPath || captureAndroidScreenshot(
    adbPath,
    serial,
    path.join(evidenceRoot, `${resolvedStem}.png`)
  );
  const uiXml = dumpUiHierarchy(adbPath, serial);
  const uiDumpPath = path.join(evidenceRoot, `${resolvedStem}.xml`);
  fs.writeFileSync(uiDumpPath, uiXml);
  const rawLogcat = readAndroidLogcatCollector(logcatCollector, {
    requireStopped: requireCompleteLogInterval,
  });
  const sanitizedLogcat = sanitizeQaLogcat(rawLogcat);
  const logcatPath = path.join(evidenceRoot, `${resolvedStem}-logcat.txt`);
  fs.writeFileSync(logcatPath, sanitizedLogcat);
  const fatalMatches = scanFatalAndroidLogs(sanitizedLogcat);
  const observedJsSurface = resolveObservedJsSurface(parseUiSnapshot(uiXml));
  const evidence = {
    screenshotPath: resolvedScreenshotPath,
    uiDumpPath,
    logcatPath,
    jsSurface: {
      expected: expectedJsSurface,
      observed: observedJsSurface,
      verified: observedJsSurface === expectedJsSurface,
    },
    fatalScan: {
      checked: true,
      intervalComplete: requireCompleteLogInterval,
      matchCount: fatalMatches.length,
      matchedPatterns: fatalMatches,
    },
  };

  if (!allowValidationFailure && !evidence.jsSurface.verified) {
    const error = new Error(
      `Expected Android JS surface ${expectedJsSurface}, observed ${observedJsSurface}.`
    );
    error.evidence = evidence;
    throw error;
  }
  if (!allowValidationFailure && fatalMatches.length > 0) {
    const error = new Error(
      `Fatal Android/React Native log markers detected: ${fatalMatches.join(", ")}.`
    );
    error.evidence = evidence;
    throw error;
  }

  return evidence;
}

function captureCheckpointEvidence({
  adbPath,
  serial,
  stem,
  expectedJsSurface,
  logcatCollector,
}) {
  return {
    label: stem,
    ...captureEvidenceArtifacts({
      adbPath,
      serial,
      stem: `${stem}-checkpoint`,
      expectedJsSurface,
      logcatCollector,
      requireCompleteLogInterval: false,
    }),
  };
}

function captureScenarioEvidence({
  adbPath,
  serial,
  scenario,
  screenshotPath,
  checkpoints = [],
  allowFatalMatches = false,
  logcatCollector = null,
}) {
  return {
    ...captureEvidenceArtifacts({
      adbPath,
      serial,
      stem: scenario.id,
      screenshotPath,
      expectedJsSurface: scenario.expectedJsSurface || "foreground",
      allowValidationFailure: allowFatalMatches,
      logcatCollector,
    }),
    checkpoints,
    provenancePath: QA_PROVENANCE_PATH,
  };
}

function readQaProvenanceIfPresent() {
  if (!fs.existsSync(QA_PROVENANCE_PATH)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(QA_PROVENANCE_PATH, "utf8"));
  } catch {
    return null;
  }
}

function readAndValidateQaProvenance(adbPath, serial) {
  const provenance = readQaProvenanceIfPresent();
  if (!provenance) {
    throw new ScenarioPreconditionFailureError(
      "Current-head Android QA provenance is missing or unreadable; rebuild and reinstall through android-smoke."
    );
  }
  const gitBeforeDeviceVerification = collectGitProvenance(projectRoot);
  const buildBeforeDeviceVerification = collectCurrentQaBuildProvenance(
    provenance,
    gitBeforeDeviceVerification
  );
  const installedIdentity = readInstalledScenarioPackageIdentity(adbPath, serial, appPackageName);
  const currentGit = collectGitProvenance(projectRoot);
  const currentBuildProvenance = collectCurrentQaBuildProvenance(provenance, currentGit);
  if (!areExactGitProvenancesEqual(gitBeforeDeviceVerification, currentGit)) {
    throw new ScenarioPreconditionFailureError(
      "Current source HEAD/tree/dirty digest changed while Android package provenance was being verified."
    );
  }
  if (buildBeforeDeviceVerification.digest !== currentBuildProvenance.digest) {
    throw new ScenarioPreconditionFailureError(
      "Android build inputs changed while installed-package provenance was being verified."
    );
  }
  return validateQaProvenance({
    provenance,
    currentGit,
    currentBuildProvenance,
    installedIdentity,
    serial,
    packageName: appPackageName,
  });
}

function collectCurrentQaBuildProvenance(provenance, currentGit, options = {}) {
  const storedManifest = provenance?.build?.provenance;
  const variant = provenance?.variant;
  const abi = provenance?.abi;
  if (!storedManifest || !variant || !abi) {
    throw new ScenarioPreconditionFailureError(
      "Android QA provenance cannot be recomputed because its build identity is incomplete."
    );
  }
  const nodeEnv = storedManifest.buildContext?.effectiveBuild?.javascript?.nodeEnv
    || (variant === "release" ? "production" : "development");
  const env = createIsolatedAndroidBuildEnvironment(
    projectRoot,
    options.env ?? process.env,
    { NODE_ENV: nodeEnv }
  );
  Object.assign(env, require("./llama-hexagon-sdk").verifyLlamaHexagonSdk(projectRoot, { abi, env }).env);
  const assembleTask = `app:assemble${variant[0].toUpperCase()}${variant.slice(1)}`;
  const gradleArgs = buildGradleAssembleArgs(assembleTask, abi, {
    applicationId: options.applicationId ?? appPackageName,
    env,
  });
  const prebuildInputState = collectPrebuildInputState(projectRoot, {
    variant,
    nodeEnv,
    env,
    hmacKeyPath: options.hmacKeyPath,
  });
  const buildContext = {
    ...(storedManifest.buildContext || {}),
    androidQaEvidence: storedManifest.buildContext?.androidQaEvidence === true,
    effectiveBuild: collectAndroidEffectiveBuildContext(projectRoot, {
      variant,
      gradleArgs,
      env,
    }),
    prebuildInputDigest: prebuildInputState.digest,
  };
  return collectBuildProvenance(projectRoot, {
    variant,
    abi,
    includeBundleInputs: storedManifest.embeddedBundle === true,
    androidRoot,
    env,
    gradleArgs,
    git: currentGit,
    buildContext,
    hmacKeyPath: options.hmacKeyPath,
    toolchains: options.toolchains,
  });
}

function areExactGitProvenancesEqual(left, right) {
  return Boolean(
    left
    && right
    && left.headSha === right.headSha
    && left.treeSha === right.treeSha
    && left.dirty === right.dirty
    && left.dirtyDigest === right.dirtyDigest
    && left.dirtyEntryCount === right.dirtyEntryCount
  );
}

function validateQaProvenance({
  provenance,
  currentGit,
  currentBuildProvenance,
  installedIdentity,
  serial,
  packageName,
}) {
  const build = provenance?.build;
  const install = provenance?.install;
  const buildManifest = build?.provenance;
  const effectiveVersion = buildManifest?.buildContext?.effectiveBuild?.version;
  const packagedAbis = build?.apk?.packagedAbis;
  const installPackagedAbis = install?.packagedAbis;
  const matchedAbi = build?.apk?.matchedAbi;
  const manifestDigest = buildManifest?.digest;
  const manifestWithoutDigest = buildManifest
    ? Object.fromEntries(Object.entries(buildManifest).filter(([key]) => key !== "digest"))
    : null;
  if (
    provenance?.schemaVersion !== BUILD_PROVENANCE_SCHEMA_VERSION
    || !SUPPORTED_ANDROID_PROVENANCE_ABIS.has(provenance?.abi)
    || build?.schemaVersion !== BUILD_PROVENANCE_SCHEMA_VERSION
    || install?.schemaVersion !== BUILD_PROVENANCE_SCHEMA_VERSION
    || !manifestDigest
    || hashCanonicalJson(manifestWithoutDigest) !== manifestDigest
    || currentBuildProvenance?.digest !== manifestDigest
    || build.provenanceDigest !== manifestDigest
    || build.provenanceDigest !== install.buildProvenanceDigest
    || build.variant !== "release"
    || buildManifest.embeddedBundle !== true
    || buildManifest.buildContext?.androidQaEvidence !== true
    || !build.apk?.sha256
    || build.apk.sha256 !== install.apkSha256
    || build.apk.sha256 !== install.installedApkSha256
    || !Array.isArray(packagedAbis)
    || packagedAbis.length === 0
    || !areExactStringArraysEqual(packagedAbis, installPackagedAbis)
    || !matchedAbi
    || matchedAbi !== install.matchedAbi
    || !install.versionCode
    || !install.versionName
    || `${effectiveVersion?.code ?? ""}` !== `${install.versionCode}`
    || `${effectiveVersion?.name ?? ""}` !== `${install.versionName}`
  ) {
    throw new ScenarioPreconditionFailureError(
      "Android QA build/install provenance chain is stale, tampered, or incomplete."
    );
  }

  if (
    provenance.serial !== serial
    || install.serial !== serial
    || provenance.packageName !== packageName
    || install.packageName !== packageName
    || provenance.variant !== build.variant
    || build.variant !== install.variant
    || provenance.abi !== build.abi
    || build.abi !== install.abi
  ) {
    throw new ScenarioPreconditionFailureError(
      "Android QA provenance belongs to a different device, package, variant, or ABI."
    );
  }

  if (
    !installedIdentity?.installed
    || !installedIdentity.packagePath
    || !installedIdentity.apkSha256
    || installedIdentity.apkSha256 !== build.apk.sha256
    || installedIdentity.versionCode !== install.versionCode
    || installedIdentity.versionName !== install.versionName
    || (install.packagePath && installedIdentity.packagePath !== install.packagePath)
  ) {
    throw new ScenarioPreconditionFailureError(
      "The APK currently installed on the Android target does not match the verified QA artifact."
    );
  }

  const supportedAbis = Array.isArray(installedIdentity.supportedAbis)
    ? installedIdentity.supportedAbis
    : [];
  if (!supportedAbis.includes(matchedAbi)) {
    throw new ScenarioPreconditionFailureError(
      `The current Android target does not advertise the APK ABI ${matchedAbi} selected during verification.`
    );
  }
  if (provenance.abi === "universal") {
    if (!areExactStringArraysEqual(packagedAbis, [...ANDROID_UNIVERSAL_ABIS].sort())) {
      throw new ScenarioPreconditionFailureError(
        "Universal APK provenance must package exactly the canonical Android ABI set."
      );
    }
    if (!packagedAbis.includes(matchedAbi)) {
      throw new ScenarioPreconditionFailureError(
        "Universal APK provenance does not bind its selected device ABI to an actually packaged ABI."
      );
    }
  } else if (
    !areExactStringArraysEqual(packagedAbis, [provenance.abi])
    || matchedAbi !== provenance.abi
  ) {
    throw new ScenarioPreconditionFailureError(
      `Targeted APK provenance must package and select exactly requested ABI ${provenance.abi}.`
    );
  }

  const builtGit = buildManifest.git;
  if (
    !builtGit
    || builtGit.headSha !== currentGit.headSha
    || builtGit.treeSha !== currentGit.treeSha
    || builtGit.dirtyDigest !== currentGit.dirtyDigest
  ) {
    throw new ScenarioPreconditionFailureError(
      "Installed Android APK provenance does not match the current source HEAD/tree/dirty digest."
    );
  }

  return provenance;
}

function areExactStringArraysEqual(left, right) {
  return Array.isArray(left)
    && Array.isArray(right)
    && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

function readInstalledScenarioPackageIdentity(adbPath, serial, packageName) {
  const packagePaths = runCapture(
    adbPath,
    ["-s", serial, "shell", "pm", "path", packageName],
    { allowFailure: true }
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("package:"))
    .map((line) => line.slice("package:".length));
  const packagePath = packagePaths.find((candidate) => candidate.endsWith("/base.apk"))
    || packagePaths[0]
    || null;
  if (!packagePath) {
    return {
      installed: false,
      packagePath: null,
      apkSha256: null,
      versionCode: null,
      versionName: null,
      supportedAbis: readScenarioDeviceAbis(adbPath, serial),
    };
  }

  let apkSha256 = null;
  for (const command of [
    ["shell", "sha256sum", packagePath],
    ["shell", "toybox", "sha256sum", packagePath],
  ]) {
    const output = runCapture(adbPath, ["-s", serial, ...command], { allowFailure: true });
    const match = output.match(/(?:^|\r?\n)\s*([a-fA-F0-9]{64})(?:\s+|$)/);
    if (match) {
      apkSha256 = match[1].toLowerCase();
      break;
    }
  }

  const dumpsys = runCapture(
    adbPath,
    ["-s", serial, "shell", "dumpsys", "package", packageName],
    { allowFailure: true }
  );
  const versionCode = dumpsys.match(/versionCode=(\d+)/)?.[1] || null;
  const versionName = dumpsys.match(/versionName=([^\r\n]+)/)?.[1]?.trim() || null;
  return {
    installed: true,
    packagePath,
    apkSha256,
    versionCode,
    versionName,
    supportedAbis: readScenarioDeviceAbis(adbPath, serial),
  };
}

function readScenarioDeviceAbis(adbPath, serial) {
  const abiList = runCapture(
    adbPath,
    ["-s", serial, "shell", "getprop", "ro.product.cpu.abilist"],
    { allowFailure: true }
  ).trim();
  if (abiList) {
    return abiList.split(",").map((abi) => abi.trim()).filter(Boolean);
  }
  return ["ro.product.cpu.abi", "ro.product.cpu.abi2"]
    .map((property) => runCapture(
      adbPath,
      ["-s", serial, "shell", "getprop", property],
      { allowFailure: true }
    ).trim())
    .filter(Boolean);
}

function summarizeQaProvenance(provenance) {
  if (!provenance) {
    return null;
  }
  const build = provenance.build || {};
  const install = provenance.install || {};
  return {
    schemaVersion: provenance.schemaVersion,
    provenancePath: normalizeReportPath(path.relative(artifactsRoot, QA_PROVENANCE_PATH)),
    packageName: provenance.packageName,
    variant: provenance.variant,
    abi: provenance.abi,
    embeddedBundle: build.provenance?.embeddedBundle === true,
    androidQaEvidence: build.provenance?.buildContext?.androidQaEvidence === true,
    provenanceDigest: build.provenanceDigest,
    apkSha256: build.apk?.sha256 || null,
    packagedAbis: build.apk?.packagedAbis || [],
    matchedAbi: build.apk?.matchedAbi || null,
    installedApkSha256: install.installedApkSha256 || null,
    versionCode: install.versionCode || null,
    versionName: install.versionName || null,
    source: build.provenance?.git || null,
    device: provenance.device || {
      serial: provenance.serial || null,
      model: null,
      abis: [],
    },
  };
}

function writeReport(results) {
  const reportPath = path.join(artifactsRoot, "latest-report.json");
  const summary = results.reduce((accumulator, result) => {
    accumulator[result.status] = (accumulator[result.status] || 0) + 1;
    return accumulator;
  }, {});
  const serializedResults = serializeReportResults(results);
  const report = JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        pack: cliOptions.scenario ? null : cliOptions.pack,
        selectedScenario: cliOptions.scenario,
        scenarioCount: results.length,
        summary,
        provenance: summarizeQaProvenance(activeQaProvenance),
        results: serializedResults,
      },
      null,
      2
    );
  writeScenarioReportAtomically(reportPath, report);
  log("Wrote machine-readable Android scenario report.");
}

function writeScenarioReportAtomically(reportPath, report, options = {}) {
  const { platform = process.platform, rename = fs.renameSync, pause = sleepSync } = options;
  const temporaryPath = `${reportPath}.${process.pid}.${Date.now()}.tmp`;
  const file = fs.openSync(temporaryPath, "wx");
  try {
    try {
      fs.writeFileSync(file, report);
    } finally {
      fs.closeSync(file);
    }
    // Windows readers can briefly block replacement. Retry only the rename so
    // readers always have one complete report and a scenario cannot run twice.
    for (let attempt = 0; ; attempt += 1) {
      try {
        rename(temporaryPath, reportPath);
        return;
      } catch (error) {
        if (platform !== "win32" || attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(error?.code)) {
          throw error;
        }
        pause(25 * 2 ** attempt);
      }
    }
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath);
    } catch {
      // Preserve the publication failure.
    }
    throw error;
  }
}

function serializeReportResults(results, roots = {}) {
  const resolvedArtifactsRoot = path.resolve(roots.artifactsRoot || artifactsRoot);
  const resolvedProjectRoot = path.resolve(roots.projectRoot || projectRoot);
  const pathRoots = {
    artifactsRoot: resolvedArtifactsRoot,
    projectRoot: resolvedProjectRoot,
  };

  const sanitizeReportString = (value) => sanitizeAndroidQaText(value, {
    maxChars: REPORT_MAX_STRING_LENGTH,
    sensitiveRoots: [resolvedArtifactsRoot, resolvedProjectRoot],
  });

  const serializeValue = (value, fieldName = null, depth = 0) => {
    if (depth > REPORT_MAX_DEPTH) {
      return "<max-depth>";
    }
    if (Array.isArray(value)) {
      return value
        .slice(0, REPORT_MAX_COLLECTION_ENTRIES)
        .map((entry) => serializeValue(entry, null, depth + 1));
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => !REPORT_PRIVATE_FIELDS.has(key))
          .slice(0, REPORT_MAX_COLLECTION_ENTRIES)
          .map(([key, entry]) => [key, serializeValue(entry, key, depth + 1)])
      );
    }
    if (
      typeof value === "string"
      && fieldName
      && REPORT_ARTIFACT_PATH_FIELDS.includes(fieldName)
    ) {
      return sanitizeReportString(toReportRelativePath(value, pathRoots));
    }
    if (typeof value === "string") {
      return sanitizeReportString(value);
    }
    return value;
  };

  const serializeDocumentResult = (result) => {
    const status = ["failed", "not_applicable", "passed", "skipped"].includes(result?.status)
      ? result.status
      : "failed";
    const failureStage = DOCUMENT_FAILURE_STAGES.has(result?.failureStage)
      ? result.failureStage
      : status === "skipped"
      ? "skip"
      : status === "not_applicable"
      ? "not-applicable"
      : "scenario";
    const expectedFailureCode = DOCUMENT_FAILURE_CODES_BY_STAGE[failureStage];
    const safeResult = {
      id: DOCUMENT_REPORT_IDS.has(result?.id) ? result.id : "document-scenario-failure",
      ...(result?.tier === "critical" ? { tier: "critical" } : {}),
      status,
      durationMs: Number.isSafeInteger(result?.durationMs) && result.durationMs >= 0
        ? result.durationMs
        : 0,
      evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
      ...(result?.failureKind === "precondition" ? { failureKind: "precondition" } : {}),
      ...(status === "passed" && result?.details ? { details: result.details } : {}),
      ...(status !== "passed"
        ? { errorCode: expectedFailureCode, failureStage }
        : {}),
    };
    return serializeValue(safeResult);
  };

  return results.map((result) => (
    result?.evidencePolicy === DOCUMENT_EVIDENCE_POLICY
      ? serializeDocumentResult(result)
      : serializeValue(result)
  ));
}

function toReportRelativePath(filePath, roots) {
  if (!path.isAbsolute(filePath)) {
    return normalizeReportPath(filePath);
  }

  const resolvedPath = path.resolve(filePath);
  const isInsideArtifacts = isPathInsideOrEqual(resolvedPath, roots.artifactsRoot);
  const isInsideProject = isPathInsideOrEqual(resolvedPath, roots.projectRoot);
  if (!isInsideArtifacts && !isInsideProject) {
    return "<external-artifact>";
  }
  const baseRoot = isInsideArtifacts ? roots.artifactsRoot : roots.projectRoot;
  const relativePath = path.relative(baseRoot, resolvedPath);

  if (!relativePath || path.isAbsolute(relativePath) || /^[A-Za-z]:[\\/]/.test(relativePath)) {
    return path.basename(resolvedPath);
  }

  return normalizeReportPath(relativePath);
}

function isPathInsideOrEqual(targetPath, rootPath) {
  const relativePath = path.relative(rootPath, targetPath);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

function normalizeReportPath(reportPath) {
  return reportPath.replace(/\\/g, "/");
}

function printScenarioList(scenarios) {
  console.log(`Available Android scenario packs: ${[...SCENARIO_PACKS].join(", ")}`);
  console.log("");
  console.log("Available Android scenarios:");
  for (const scenario of scenarios) {
    console.log(`- ${scenario.id} [${scenario.tier}]: ${scenario.description}`);
  }
}

function parseCliOptions(argv) {
  const options = {
    emulator: false,
    skipBuild: false,
    failOnSkip: false,
    preserveRunningApp: false,
    bootstrapScreenshot: false,
    list: false,
    pack: DEFAULT_SCENARIO_PACK,
    apkVariant: null,
    avd: null,
    serial: null,
    scenario: null,
    port: null,
    isolatedQaInstall: false,
    qaInstance: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--emulator") {
      options.emulator = true;
      continue;
    }

    if (arg === "--skip-build") {
      options.skipBuild = true;
      continue;
    }

    if (arg === "--fail-on-skip") {
      options.failOnSkip = true;
      continue;
    }

    if (arg === "--preserve-running-app") {
      options.preserveRunningApp = true;
      continue;
    }

    if (arg === "--bootstrap-screenshot") {
      options.bootstrapScreenshot = true;
      continue;
    }

    if (arg === "--isolated-qa-install") {
      options.isolatedQaInstall = true;
      continue;
    }

    if (arg === "--qa-instance") {
      options.qaInstance = normalizeAndroidQaInstance(readCliValue(argv, ++index, "--qa-instance"));
      continue;
    }

    if (arg === "--list") {
      options.list = true;
      continue;
    }

    if (arg === "--avd") {
      options.avd = readCliValue(argv, ++index, "--avd");
      continue;
    }

    if (arg === "--apk-variant") {
      const apkVariant = readCliValue(argv, ++index, "--apk-variant").trim().toLowerCase();
      if (apkVariant !== "debug" && apkVariant !== "release") {
        throw new Error(`Unsupported Android APK variant "${apkVariant}". Expected debug or release.`);
      }
      options.apkVariant = apkVariant;
      continue;
    }

    if (arg === "--serial") {
      options.serial = readCliValue(argv, ++index, "--serial");
      continue;
    }

    if (arg === "--pack") {
      const pack = readCliValue(argv, ++index, "--pack");
      if (!SCENARIO_PACKS.has(pack)) {
        throw new Error(
          `Unknown scenario pack "${pack}". Expected one of: ${[...SCENARIO_PACKS].join(", ")}.`
        );
      }
      options.pack = pack;
      continue;
    }

    if (arg === "--scenario") {
      options.scenario = readCliValue(argv, ++index, "--scenario");
      continue;
    }

    if (arg === "--port") {
      options.port = readCliValue(argv, ++index, "--port");
      continue;
    }

    if (arg === "--help") {
      printHelp();
      process.exit(0);
    }

    throw new Error(`Unknown option: ${arg}`);
  }

  if (["catalog", "documents", "native"].includes(options.pack)) {
    options.isolatedQaInstall = true;
  }

  if (options.qaInstance !== null && !options.isolatedQaInstall) {
    throw new Error("--qa-instance requires --isolated-qa-install.");
  }

  return options;
}

function readCliValue(argv, index, flagName) {
  const value = argv[index];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flagName} requires a value.`);
  }

  return value;
}

function printHelp() {
  console.log("Usage: node ./scripts/android-scenarios.js [options]");
  console.log("");
  console.log("Options:");
  console.log("  --emulator                 Run scenarios on an Android emulator instead of a connected phone");
  console.log("  --avd <name>               Use a specific AVD when starting an emulator");
  console.log("  --serial <serial>          Target a specific connected device");
  console.log("  --apk-variant <variant>    Build/install debug or release APK (current-head packs require release)");
  console.log(`  --pack <${[...SCENARIO_PACKS].join("|")}> Run a scenario pack (default: ${DEFAULT_SCENARIO_PACK})`);
  console.log("  --scenario <id>            Run only one scenario");
  console.log("  --skip-build               Reuse the existing debug APK");
  console.log("  --fail-on-skip             Treat skipped scenarios as verification failures");
  console.log("  --preserve-running-app     Do not bootstrap or restart the app before scenarios");
  console.log("  --bootstrap-screenshot     Save a smoke bootstrap screenshot before scenarios");
  console.log("  --isolated-qa-install      Install and target the repository-owned side-by-side .qa package");
  console.log("  --qa-instance <name>       Select a single lowercase named QA instance (requires isolated QA)");
  console.log("  --port <number>            Forward a specific Metro port to android-smoke");
  console.log("  --list                     Print available scenarios");
}

function runCapture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeout ?? ADB_COMMAND_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? LOGCAT_EVIDENCE_MAX_BUFFER_BYTES,
  });

  if (result.error) {
    if (options.allowFailure) {
      return result.error.message || String(result.error);
    }

    throw result.error;
  }

  if (result.status !== 0) {
    const stderr = (result.stderr || "").trim();
    if (options.allowFailure) {
      return result.stdout || stderr || "";
    }

    throw new Error(
      `Command failed: ${command} ${args.join(" ")}${stderr ? `\n${stderr}` : ""}`
    );
  }

  return result.stdout || "";
}

function captureAndroidScreenshot(adbPath, serial, screenshotPath, options = {}) {
  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });

  const failures = [];
  const maxAttempts = options.maxAttempts ?? SCREENSHOT_CAPTURE_MAX_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? SCREENSHOT_CAPTURE_RETRY_DELAY_MS;
  const runSpawnSync = options.spawnSync ?? spawnSync;
  const runSleepSync = options.sleepSync ?? sleepSync;
  const preferRemoteFile = options.preferRemoteFile ?? !isEmulatorSerial(serial);
  const copyRemoteFileInChunks = options.copyRemoteFileInChunks ?? preferRemoteFile;
  const remoteChunkSizeBytes = options.remoteChunkSizeBytes
    ?? PHYSICAL_SCREENSHOT_CHUNK_SIZE_BYTES;
  const commandTimeoutMs = options.commandTimeoutMs ?? ADB_COMMAND_TIMEOUT_MS;

  const copyRemoteScreenshotInChunks = (remotePath) => {
    const statResult = runSpawnSync(
      adbPath,
      ["-s", serial, "shell", "stat", "-c", "%s", remotePath],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: commandTimeoutMs,
      }
    );
    const remoteSizeBytes = Number.parseInt(String(statResult.stdout || "").trim(), 10);
    if (statResult.error || statResult.status !== 0 || !Number.isSafeInteger(remoteSizeBytes) || remoteSizeBytes <= 0) {
      return {
        ok: false,
        deviceUnavailable: isAdbDeviceUnavailableResult(statResult),
        failure: statResult.error
          ? describeSpawnError("stat remote screenshot", statResult.error)
          : describeSpawnResult("stat remote screenshot", statResult),
      };
    }

    const chunks = [];
    const chunkCount = Math.ceil(remoteSizeBytes / remoteChunkSizeBytes);
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
      const expectedChunkBytes = Math.min(
        remoteChunkSizeBytes,
        remoteSizeBytes - chunkIndex * remoteChunkSizeBytes
      );
      let chunkBuffer = null;
      let lastChunkFailure = null;
      let sawChunkDeviceUnavailable = false;

      for (let chunkAttempt = 1; chunkAttempt <= 3; chunkAttempt += 1) {
        const chunkResult = runSpawnSync(
          adbPath,
          [
            "-s",
            serial,
            "exec-out",
            "dd",
            `if=${remotePath}`,
            `bs=${remoteChunkSizeBytes}`,
            `skip=${chunkIndex}`,
            "count=1",
            "status=none",
          ],
          {
            maxBuffer: remoteChunkSizeBytes * 2,
            timeout: commandTimeoutMs,
          }
        );

        if (!chunkResult.error && chunkResult.status === 0 && chunkResult.stdout?.length === expectedChunkBytes) {
          chunkBuffer = chunkResult.stdout;
          break;
        }

        sawChunkDeviceUnavailable = isAdbDeviceUnavailableResult(chunkResult);
        const sawShortChunk = !chunkResult.error
          && chunkResult.status === 0
          && chunkResult.stdout?.length !== expectedChunkBytes;
        lastChunkFailure = chunkResult.error
          ? describeSpawnError(`read screenshot chunk ${chunkIndex + 1}/${chunkCount}`, chunkResult.error)
          : chunkResult.status === 0
            ? `read screenshot chunk ${chunkIndex + 1}/${chunkCount} returned ${chunkResult.stdout?.length ?? 0}/${expectedChunkBytes} bytes`
            : describeSpawnResult(`read screenshot chunk ${chunkIndex + 1}/${chunkCount}`, chunkResult);

        if (sawChunkDeviceUnavailable || sawShortChunk) {
          waitForAdbDevice(adbPath, serial, runSpawnSync);
        }
        if (chunkAttempt < 3) {
          runSleepSync(retryDelayMs);
        }
      }

      if (!chunkBuffer) {
        return {
          ok: false,
          deviceUnavailable: sawChunkDeviceUnavailable,
          failure: lastChunkFailure || `Failed to read screenshot chunk ${chunkIndex + 1}/${chunkCount}`,
        };
      }
      chunks.push(chunkBuffer);
    }

    const screenshotBuffer = Buffer.concat(chunks, remoteSizeBytes);
    fs.writeFileSync(screenshotPath, screenshotBuffer);
    if (isCompletePngBuffer(screenshotBuffer)) {
      return { ok: true, deviceUnavailable: false };
    }

    return {
      ok: false,
      deviceUnavailable: false,
      failure: `chunked screenshot was incomplete or invalid (${screenshotBuffer.length} bytes)`,
    };
  };

  const captureDirect = () => {
    const result = runSpawnSync(
      adbPath,
      ["-s", serial, "exec-out", "screencap", "-p"],
      {
        maxBuffer: 20 * 1024 * 1024,
        timeout: commandTimeoutMs,
      }
    );

    if (result.error) {
      return {
        ok: false,
        deviceUnavailable: false,
        failure: describeSpawnError("exec-out screencap", result.error),
      };
    }

    if (result.status === 0 && isCompletePngBuffer(result.stdout)) {
      fs.writeFileSync(screenshotPath, result.stdout);
      return { ok: true, deviceUnavailable: false };
    }

    return {
      ok: false,
      deviceUnavailable: isAdbDeviceUnavailableResult(result),
      failure: result.status === 0
        ? `exec-out screencap returned an incomplete or invalid PNG (${result.stdout?.length ?? 0} bytes)`
        : describeSpawnResult("exec-out screencap", result),
    };
  };

  const captureViaRemoteFile = (attempt) => {
    const remotePath = `/data/local/tmp/pocket-ai-qa-${process.pid}-${Date.now()}-${attempt}.png`;

    try {
      const remoteCapture = runSpawnSync(
        adbPath,
        ["-s", serial, "shell", "screencap", "-p", remotePath],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: commandTimeoutMs,
        }
      );

      if (remoteCapture.error) {
        return {
          ok: false,
          deviceUnavailable: false,
          failure: describeSpawnError("remote screencap", remoteCapture.error),
        };
      }

      if (remoteCapture.status !== 0) {
        return {
          ok: false,
          deviceUnavailable: isAdbDeviceUnavailableResult(remoteCapture),
          failure: describeSpawnResult("remote screencap", remoteCapture),
        };
      }

      if (copyRemoteFileInChunks) {
        return copyRemoteScreenshotInChunks(remotePath);
      }

      const pullResult = runSpawnSync(
        adbPath,
        ["-s", serial, "pull", remotePath, screenshotPath],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: commandTimeoutMs,
        }
      );

      if (pullResult.error) {
        return {
          ok: false,
          deviceUnavailable: false,
          failure: describeSpawnError("adb pull screenshot", pullResult.error),
        };
      }

      if (pullResult.status !== 0) {
        return {
          ok: false,
          deviceUnavailable: isAdbDeviceUnavailableResult(pullResult),
          failure: describeSpawnResult("adb pull screenshot", pullResult),
        };
      }

      const screenshotBuffer = fs.readFileSync(screenshotPath);
      if (isCompletePngBuffer(screenshotBuffer)) {
        return { ok: true, deviceUnavailable: false };
      }

      return {
        ok: false,
        deviceUnavailable: false,
        failure: `pulled screenshot was incomplete or invalid (${screenshotBuffer.length} bytes)`,
      };
    } finally {
      runSpawnSync(
        adbPath,
        ["-s", serial, "shell", "rm", "-f", remotePath],
        { stdio: "ignore", timeout: commandTimeoutMs }
      );
    }
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let sawAdbDeviceUnavailable = false;

    try {
      fs.rmSync(screenshotPath, { force: true });
      const strategies = preferRemoteFile
        ? [captureViaRemoteFile, captureDirect]
        : [captureDirect, captureViaRemoteFile];

      for (let strategyIndex = 0; strategyIndex < strategies.length; strategyIndex += 1) {
        const result = strategies[strategyIndex](attempt);
        if (result.ok) {
          return screenshotPath;
        }

        failures.push(result.failure);
        sawAdbDeviceUnavailable = sawAdbDeviceUnavailable || result.deviceUnavailable;
        if (result.deviceUnavailable) {
          break;
        }

        if (strategyIndex === 0) {
          log(preferRemoteFile
            ? "Remote-file screencap failed; retrying direct screenshot capture."
            : "Direct screencap failed; retrying screenshot capture via a temporary device file.");
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(message);
      sawAdbDeviceUnavailable = sawAdbDeviceUnavailable || isAdbDeviceUnavailableMessage(message);
    }

    if (attempt < maxAttempts) {
      if (sawAdbDeviceUnavailable) {
        const waitResult = waitForAdbDevice(adbPath, serial, runSpawnSync);
        failures.push(describeSpawnResult("adb wait-for-device", waitResult));
      }
      log(`Screenshot capture attempt ${attempt} failed; retrying.`);
      runSleepSync(retryDelayMs);
    }
  }

  throw new Error(
    `Failed to capture an Android screenshot after ${maxAttempts} attempts. `
    + failures.slice(-6).join(" | ")
  );
}

function describeSpawnResult(label, result) {
  const stdoutLength = Buffer.isBuffer(result.stdout)
    ? result.stdout.length
    : String(result.stdout || "").length;
  const stderr = String(result.stderr || "").trim();
  return `${label} status=${result.status} stdout=${stdoutLength} stderr=${stderr || "<empty>"}`;
}

function describeSpawnError(label, error) {
  const code = typeof error?.code === "string" && error.code.length > 0 ? error.code : "unknown";
  const message = typeof error?.message === "string" && error.message.length > 0 ? error.message : String(error);
  return `${label} error=${code} message=${message}`;
}

function isRetryableSpawnError(error) {
  return error?.code === "ETIMEDOUT";
}

function isAdbDeviceUnavailableResult(result) {
  return isAdbDeviceUnavailableMessage(String(result.stderr || ""))
    || isAdbDeviceUnavailableMessage(String(result.stdout || ""));
}

function isAdbDeviceUnavailableMessage(message) {
  return /device ['"].+['"] not found/i.test(message)
    || /device offline/i.test(message)
    || /no devices?\/emulators? found/i.test(message);
}

function waitForAdbDevice(adbPath, serial, runSpawnSync = spawnSync) {
  return runSpawnSync(
    adbPath,
    ["-s", serial, "wait-for-device"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    }
  );
}

function isEmulatorSerial(serial) {
  return serial.startsWith("emulator-");
}

function runChecked(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || projectRoot,
    stdio: options.stdio || "inherit",
    env: options.env || process.env,
    timeout: options.timeout ?? ADB_COMMAND_TIMEOUT_MS,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`Command failed: ${command} ${args.join(" ")}`);
  }
}

function log(message) {
  console.log(`[android-scenarios] ${message}`);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

module.exports = {
  readKeyboardFrame,
  measureKeyboardGap,
  measureModelFileKeyboard,
  captureOpenKeyboard,
  findReadyThemeModeOption,
  readSelectedThemeMode,
  selectThemeMode,
  grantStage7MicrophoneAfterExplicitRecord,
  sanitizeInferenceSmokeEvidence,
  validateInferenceSmokeEvidence,
  waitForInferenceSmokeEvidence,
  BRANCH_REGENERATION_SCENARIOS,
  DOCUMENT_BENCHMARK_SCENARIOS,
  DOCUMENT_EVIDENCE_POLICY,
  DOCUMENT_NATIVE_CONVERSION_DEADLINE_MS,
  DOCUMENT_RACE_POST_CANCEL_HORIZON_MS,
  DOCUMENT_SCENARIOS,
  STATE_MUTATING_CATALOG_SCENARIOS,
  areExactGitProvenancesEqual,
  assertAuthoritativeThoughtClear,
  assertDocumentSentinelsStayAbsent,
  assertPreparedAttachmentGenerationEvidence,
  buildAppRouteDeepLinkArgs,
  buildAdbKeyEventBatches,
  buildConversationTopology,
  buildScenarios,
  buildDocumentQaPromptSentinel,
  buildDocumentQaRetrievalPrompt,
  buildPreparedAttachmentSendPrompt,
  buildScenarioLaunchPlan,
  buildSmokeLaunchArgs,
  captureCoreSurfaceScreenshots,
  captureThemeFailureEvidence,
  captureFailedScenarioEvidence,
  captureRunnerFailureEvidence,
  runNativeGlassThemeMatrix,
  cleanupScenarioOwnedMetro,
  cleanupTransferredMetroOwnership,
  cleanupAndroidLogcatCollector,
  configureScenarioBuildEnvironment,
  collectCurrentQaBuildProvenance,
  buildDocumentFailureFields,
  createDocumentUiSnapshot,
  createUiSnapshot,
  createBranchRegenerationBaseline,
  prepareBranchRegeneration,
  captureAndroidScreenshot,
  captureSettledScenarioScreenshot,
  getScenarioOutcomeScreenshotPath,
  activateClearedCatalogFilterOption,
  appPrivatePathExists,
  clearCatalogFiltersIfPresent,
  clearFocusedTextInput,
  CLEAR_TEXT_INPUT_FALLBACK_TOTAL_TIMEOUT_MS,
  DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT,
  dumpStreamingUiHierarchy,
  dumpRetrievalUiHierarchy,
  matchesPreparedDocumentTurn,
  dumpUiHierarchy,
  enterDocumentQaPickerDirectory,
  describeDocumentScenarioConsoleError,
  dismissTransientSurfaceWithBack,
  findCatalogRiskModelCard,
  findChatResourceWithScroll,
  assertStandalonePickerRows,
  findVisibleVariantSelector,
  openFirstVisibleVariantPicker,
  prepareCatalogForUnfilteredResults,
  prepareCatalogForVariantPickerSmokeScenario,
  findAnyNodeInSnapshot,
  findAttachImageActionInSnapshot,
  findAttachMenuActionInSnapshot,
  findAnyNodeClearOfBottomOverlay,
  findBottomTabNodeInSnapshot,
  findPreparedSentMessageContext,
  findPreparedAssistantResponseNode,
  findTextOnlySentMessageNode,
  observeTextOnlyFallbackReply,
  findSettledDocumentCancellationSendAction,
  findNodeInSnapshot,
  findResourceIdInSnapshot,
  findResourceIdClearOfOverlays,
  hideChatQaEvidenceForVisualCapture,
  hasConversationHistoryStartAnchor,
  isBoundsClearOfBottomOverlay,
  getBottomTabTapPoint,
  goToHome,
  goToModelCatalog,
  inputFocusedTextAndConfirm,
  inputFocusedTextForImmediateSend,
  installScenarioResourceSignalHandlers,
  isAppForegroundSnapshot,
  isPackageResumedActivity,
  isScenarioAppForegroundEvidence,
  isBackgroundActionsServicePresent,
  findBlockingSystemDialogAction,
  escapeAdbInputText,
  extractVisibleConversationTokens,
  mergeOlderConversationOrder,
  markScenarioFailureRecorded,
  normalizeAndroidResourceId,
  openThemeStyleSheet,
  parseAndroidRuntimePermission,
  parseAndroidNotificationChannelEnabled,
  resolveNotificationChannelSettingsUi,
  resolveNotificationChannelToggle,
  resolveQaForegroundServiceStartOutcome,
  resolveSelectedBottomTabDestination,
  pickClosestNodePair,
  selectScenarios,
  scrollTtsPublicControlsIntoView,
  readTtsPublicSnapshot,
  scrollToResourceId,
  scrollToSettingsLabel,
  parseCliOptions,
  readAndroidProcessRssBytes,
  summarizePocketAnydocSessionQaLog,
  recordDocumentQaHostCheckpoint,
  parseUiSnapshot,
  readAndroidLogcatCollector,
  readAndroidLogcatStartEpoch,
  readTransferredMetroOwnership,
  resolveAndroidPackageUid,
  resolveBranchRegenerationReplacement,
  resolveDocumentQaDeleteConfirmation,
  resolveDocumentQaDeleteTarget,
  resolveDocumentQaErrorConfirmation,
  resolveDocumentQaPickerSearchToken,
  resolveReasoningAuthoritativeClearConfiguration,
  disableReasoningForAuthoritativeClear,
  resolveAndroidQaGenerationGateObservation,
  resolveScenarioVerticalSwipeGesture,
  resolveTargetAttachmentIds,
  restoreDocumentQaAppForCleanup,
  restoreLanguageAfterScenario,
  runWithBestEffortCleanup,
  runCapture,
  runChecked,
  sanitizeQaLogcat,
  scanFatalAndroidLogs,
  ScenarioPreconditionFailureError,
  ScenarioSkipError,
  ScenarioSkipFailureError,
  serializeReportResults,
  writeScenarioReportAtomically,
  stageDocumentQaFixtures,
  startAndroidLogcatCollector,
  stopAndroidLogcatCollector,
  setCatalogFilterPanelOpen,
  shouldPrepareMetroForScenarioLaunch,
  shouldAppendRunnerFailure,
  validateQaProvenance,
  validateScenarioExecutionOptions,
  verifyCatalogSortSelection,
  waitForAnyNode,
  waitForEnabledAnyNode,
  waitForNoResourceId,
  waitForModelWarmupToSettleIfPresent,
  waitForSettledAttachImageAction,
  tapBottomTabUntilVisible,
  tapBottomTabResourceUntilSelected,
  tapBoundsUntilAnyNode,
  assertAttachmentActionBlocked,
  assertAttachmentActionAvailable,
  assertAttachmentPreviewRemovePreconditions,
  assertAttachmentTextOnlyFallbackState,
  isAttachmentActionBusy,
  isPreparedAssistantResponseLabel,
  resolveBranchFixture,
};
