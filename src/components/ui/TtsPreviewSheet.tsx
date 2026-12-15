import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Keyboard, View, useWindowDimensions } from 'react-native';
import { formatAudioClock } from '../../utils/audioDuration';
import { formatDeviceBytes } from '../../utils/modelSize';
import { KeyboardAwareModal, useDockedModalKeyboard } from './ModalKeyboardBoundary';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { useTranslation } from 'react-i18next';
import { formatDisplayDecimal } from '@/utils/displayNumbers';
import { useTheme } from '../../providers/ThemeProvider';
import { Box } from './box';
import { Text } from './text';
import { Pressable } from './pressable';
import { ScrollView } from './scroll-view';
import { Input, InputField } from './input';
import { Button, ButtonText } from './button';
import { ScreenCard, ScreenIconButton, ScreenModalOverlay, ScreenPressableCard, ScreenSegmentedControl, ScreenSheet } from './ScreenShell';
import { MaterialSymbols } from './MaterialSymbols';
import { getTtsSelectionStatus, ttsService, type TtsRequest, type TtsServiceState } from '../../services/TtsService';
import { isAndroidQaGenerationEvidenceEnabled } from '../../services/AndroidQaGenerationEvidence';
import { subscribeSettings } from '../../services/SettingsStore';
import { registry } from '../../services/LocalStorageRegistry';
import { getTtsTextCompatibility, isTtsTextCompatible, prepareSpeechText, type PreparedSpeechText } from '../../utils/ttsText';
import { getBundledVoiceInfo } from '../../services/BundledVoiceCatalog';
import { TTS_LIMITS, TtsError, sanitizeTtsLatency, sanitizeTtsNativeCompletion, type TtsErrorCode } from '../../types/tts';
import { AudioRecordingSheet } from './AudioRecordingSheet';
import { referenceVoiceStore, type TemporaryReferenceSource } from '../../services/ReferenceVoiceStore';
import { prepareManagedAudio, discardPreparedAudio, waitForAudioPreparationDrain, audioPreparationErrorDisplayCode, type PreparedAudio } from '../../services/AudioPreparationService';
import { audioSamplePreviewService } from '../../services/AudioSamplePreviewService';
import phonemizerNotices from '../../thirdParty/phonemize-notices.json';
import { getTtsVoiceRecommendation, TtsModelSetupService } from '../../services/TtsModelSetupService';

export interface TtsPreviewSheetProps {
  initialText: string;
  reviewReason?: PreparedSpeechText['reason'];
  source?: TtsRequest['source'];
  isPreviewCurrent: () => boolean;
  onClose: () => void;
  onOpenModels: (draft: string) => void;
  onCleanupFailure: () => void;
  onReferencePickerHandoff?: () => { waitForForeground: () => Promise<void>; release: () => void };
}

/** QA-only bounded status: never serialize the full service state or speech content. */
export function getTtsQaPlaybackMarker(state: TtsServiceState): string {
  const seconds = (value: number | undefined) => typeof value === 'number' && Number.isFinite(value)
    && value >= 0 && value <= TTS_LIMITS.durationSeconds;
  const bytes = (value: number | undefined) => typeof value === 'number' && Number.isSafeInteger(value)
    && value >= 0 && value <= 64 * 1024 ** 3 ? value : undefined;
  const admission = state.memoryAdmission;
  const nativeCompletion = sanitizeTtsNativeCompletion(state.nativeCompletion);
  const latency = sanitizeTtsLatency(state.latency);
  const normalization = state.pcmNormalization;
  const pcmNormalization = normalization && typeof normalization.sourcePeakAbs === 'number'
    && Number.isFinite(normalization.sourcePeakAbs) && normalization.sourcePeakAbs >= 0
    && typeof normalization.outOfRangeSamples === 'number' && Number.isSafeInteger(normalization.outOfRangeSamples)
    && normalization.outOfRangeSamples >= 0 && normalization.outOfRangeSamples <= TTS_LIMITS.pcmSamples
    && (state.sampleCount === undefined || (Number.isSafeInteger(state.sampleCount)
      && state.sampleCount > 0 && state.sampleCount <= TTS_LIMITS.pcmSamples && normalization.outOfRangeSamples <= state.sampleCount))
    && typeof normalization.gain === 'number' && Number.isFinite(normalization.gain)
    && normalization.gain > 0 && normalization.gain <= 1
    && normalization.gain === 1 / Math.max(1, normalization.sourcePeakAbs)
    && (normalization.sourcePeakAbs > 1) === (normalization.outOfRangeSamples > 0)
    ? { sourcePeakAbs: normalization.sourcePeakAbs, outOfRangeSamples: normalization.outOfRangeSamples,
        gain: normalization.gain } : undefined;
  return JSON.stringify({
    phase: state.phase,
    ...(seconds(state.position) ? { position: state.position } : {}),
    ...(seconds(state.duration) ? { duration: state.duration } : {}),
    ...(typeof state.sampleCount === 'number' && Number.isSafeInteger(state.sampleCount)
      && state.sampleCount >= 0 && state.sampleCount <= TTS_LIMITS.pcmSamples ? { sampleCount: state.sampleCount } : {}),
    ...(typeof state.sampleRate === 'number' && Number.isSafeInteger(state.sampleRate)
      && state.sampleRate >= 8_000 && state.sampleRate <= 192_000 ? { sampleRate: state.sampleRate } : {}),
    ...(admission ? { memoryAdmission: {
      availableBytes: bytes(admission.availableBytes), freeBytes: bytes(admission.freeBytes),
      processAvailableBytes: bytes(admission.processAvailableBytes), thresholdBytes: bytes(admission.thresholdBytes),
      budgetBytes: bytes(admission.budgetBytes), requiredBytes: bytes(admission.requiredBytes),
      lowMemory: typeof admission.lowMemory === 'boolean' ? admission.lowMemory : undefined,
      pressureLevel: ['normal', 'warning', 'critical', 'unknown'].includes(admission.pressureLevel ?? '')
        ? admission.pressureLevel : undefined,
    } } : {}),
    ...(pcmNormalization ? { pcmNormalization } : {}),
    ...(nativeCompletion ? { nativeCompletion } : {}),
    ...(latency ? { latency } : {}),
    errorCode: state.errorCode ?? null,
  });
}

// A script match is enough for a recommendation, never a reason to rewrite text.
// Keep Latin abbreviations in Russian speech and defer other alphabets to settings.
function recommendedLanguage(text: string, locale: string): 'ru' | 'en' | undefined {
  if (/\p{Script=Cyrillic}/u.test(text)) return 'ru';
  if (/\p{Script=Latin}/u.test(text)) return 'en';
  if (/\p{L}/u.test(text)) return undefined;
  return /^ru(?:[-_]|$)/iu.test(locale) ? 'ru' : 'en';
}

// Keep the changing clock out of the live region and the rest of the editor.
function SpeechElapsedTime() {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = setInterval(() => setElapsed(performance.now() - start), 1000);
    return () => clearInterval(timer);
  }, []);
  if (elapsed < 5000) return null;
  return (
    <Text testID="tts-elapsed" accessible={false} importantForAccessibility="no"
      colorRole="secondary" style={{ fontVariant: ['tabular-nums'] }}>
      {formatAudioClock(elapsed)}
    </Text>
  );
}

// The dialog owns the keyboard insets. Keep the input mounted when Android
// hides the keyboard without blurring it or the user edits a saved voice name.
function DraftKeyboardLayout({ focused, children }: {
  focused: boolean;
  children: (editing: boolean) => React.ReactElement;
}) {
  const docked = useDockedModalKeyboard();
  return children(focused && docked);
}

export function TtsPreviewSheet({ initialText, reviewReason, source, isPreviewCurrent,
  onClose, onOpenModels, onCleanupFailure, onReferencePickerHandoff }: TtsPreviewSheetProps) {
  const { t, i18n } = useTranslation();
  const { height } = useWindowDimensions();
  const { colors } = useTheme();
  const state = useSyncExternalStore(ttsService.subscribe, ttsService.getState, ttsService.getState);
  const samplePreview = useSyncExternalStore(audioSamplePreviewService.subscribe, audioSamplePreviewService.getState, audioSamplePreviewService.getState);
  const [selection, setSelection] = useState(getTtsSelectionStatus);
  const [modelSetup] = useState(() => new TtsModelSetupService());
  const setup = useSyncExternalStore(modelSetup.subscribe, modelSetup.getState, modelSetup.getState);
  const [draft, setDraft] = useState(initialText);
  const [draftFocused, setDraftFocused] = useState(false);
  const [language, setLanguage] = useState(() => getTtsSelectionStatus().languages?.[0] ?? 'en');
  const saved = useSyncExternalStore(referenceVoiceStore.subscribe, referenceVoiceStore.getState, referenceVoiceStore.getState);
  const [voiceMode, setVoiceMode] = useState<'speakerless' | 'builtin' | 'reference'>(() => getTtsSelectionStatus().voiceModes?.[0] ?? 'speakerless');
  const [builtinVoice, setBuiltinVoice] = useState(() => getTtsSelectionStatus().builtinVoices?.[0] ?? '');
  const [temporary, setTemporary] = useState<TemporaryReferenceSource>();
  const [consent, setConsent] = useState(false);
  const [voiceName, setVoiceName] = useState('');
  const [recording, setRecording] = useState(false);
  const [showNotices, setShowNotices] = useState(false);
  const [showVoiceOptions, setShowVoiceOptions] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showSaveVoice, setShowSaveVoice] = useState(false);
  const [activeVoice, setActiveVoice] = useState<ReturnType<typeof getTtsVoiceRecommendation>>();
  const [referencePreviewOwner] = useState(() => 'tts-reference-preview:' + Date.now() + ':' + Math.random());
  const temporaryOwner = useRef<TemporaryReferenceSource | undefined>(undefined);
  const previewDerivative = useRef<PreparedAudio | undefined>(undefined);
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState(false);
  const [sampleStopping, setSampleStopping] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [filesChecked, setFilesChecked] = useState(false);
  const [localError, setLocalError] = useState<TtsErrorCode | 'unsafe_content' | 'audio_size_limit' | 'audio_duration_limit'>();
  const mounted = useRef(true);
  const current = useRef(true);
  const revision = useRef(0);
  const referencePickerHandoff = useRef<ReturnType<NonNullable<TtsPreviewSheetProps['onReferencePickerHandoff']>> | null>(null);
  const restoreVersion = useRef(0);
  const voiceRevision = useRef(0);
  const busy = useRef(false);
  const clearDrain = useRef<Promise<void> | null>(null);
  const sampleStopDrain = useRef<Promise<void> | null>(null);
  const cleanupFailed = useRef(false);
  const selectionIdentity = useRef(JSON.stringify(selection));

  const clear = useCallback((): Promise<void> => {
    referencePickerHandoff.current?.release();
    referencePickerHandoff.current = null;
    ++revision.current; // Invalidate the visible request before waiting for native drain.
    if (clearDrain.current) return clearDrain.current;
    if (mounted.current) setClearing(true);
    const work = (async () => {
      await ttsService.cancelAndClear();
      await audioSamplePreviewService.stop(referencePreviewOwner);
      await sampleStopDrain.current;
      await waitForAudioPreparationDrain();
      if (previewDerivative.current) { await discardPreparedAudio(previewDerivative.current); previewDerivative.current = undefined; }
    })();
    clearDrain.current = work;
    void work.then(() => {
      clearDrain.current = null;
      if (mounted.current) setClearing(false);
    }, () => {
      cleanupFailed.current = true;
      clearDrain.current = null;
      if (mounted.current) setLocalError('storage_failed');
      onCleanupFailure();
    });
    return work;
  }, [onCleanupFailure, referencePreviewOwner]);

  const drainForClose = useCallback(async (): Promise<void> => {
    const settled = await Promise.allSettled([clear(), modelSetup.cancel()]);
    const failed = settled.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }, [clear, modelSetup]);

  useEffect(() => {
    mounted.current = true;
    current.current = true;
    const refresh = () => {
      const next = getTtsSelectionStatus();
      const identity = JSON.stringify(next);
      if (identity === selectionIdentity.current) return;
      selectionIdentity.current = identity;
      ++restoreVersion.current;
      setSelection(next);
      setFilesChecked(false);
      setReviewed(false);
      setLanguage(previous => next.languages?.includes(previous) ? previous : next.languages?.[0] ?? 'en');
      setVoiceMode(previous => next.voiceModes?.includes(previous) ? previous : next.voiceModes?.[0] ?? 'speakerless');
      setBuiltinVoice(previous => next.builtinVoices?.includes(previous) ? previous : next.builtinVoices?.[0] ?? '');
      void clear().catch(() => undefined); // clear records a persistent, fail-closed UI error.
    };
    const removeSettings = subscribeSettings(refresh);
    const removeModels = registry.subscribeModels(refresh);
    refresh();
    return () => {
      current.current = false;
      mounted.current = false;
      removeSettings();
      removeModels();
      void drainForClose().then(async () => { await temporaryOwner.current?.release(); temporaryOwner.current = undefined; })
        .catch(() => onCleanupFailure());
    };
  }, [clear, drainForClose, onCleanupFailure]);
  useEffect(() => { try { referenceVoiceStore.hydrate(); } catch { setLocalError('storage_failed'); } }, []);

  let prepared: PreparedSpeechText | undefined;
  let inputError: 'unsafe_content' | undefined;
  let reason = reviewReason;
  try {
    // Edits are literal. This exact trimmed input is also displayed below.
    prepared = prepareSpeechText(draft, { structured: true });
    const detected = prepareSpeechText(draft);
    if (detected.requiresReview) reason = detected.reason;
  } catch {
    inputError = 'unsafe_content';
  }
  const tooLong = (prepared?.text.length ?? draft.length) > TTS_LIMITS.textCharacters;
  const textForLanguage = tooLong ? '' : prepared?.text ?? '';
  const compatibility = selection.errorCode ? 'compatible' : getTtsTextCompatibility(textForLanguage, language);
  const mismatch = compatibility === 'incompatible';
  const alternativeLanguage = mismatch ? selection.languages?.find(value => isTtsTextCompatible(textForLanguage, value)) : undefined;
  const needsReview = Boolean(reason);
  const fatalCleanup = cleanupFailed.current || ['release_failed', 'restore_failed', 'storage_failed'].includes(state.errorCode ?? '');
  const setupActive = ['checking', 'downloading_model', 'downloading_codec', 'selecting', 'cancelling'].includes(setup.phase);
  const blocked = pending || clearing || sampleStopping || fatalCleanup || setupActive;
  const error = localError ?? inputError ?? (selection.errorCode === 'selection_missing' ? undefined : selection.errorCode)
    ?? (state.errorCode === 'selection_missing' ? undefined : state.errorCode);
  const audioReady = !fatalCleanup && Boolean(state.sampleCount)
    && (state.clipAvailable || ['ready', 'playing', 'paused', 'stopped'].includes(state.phase ?? ''));
  const finished = audioReady && state.phase === 'stopped' && !error
    && typeof state.duration === 'number' && state.duration > 0 && state.position === state.duration;
  const playing = state.phase === 'playing';
  const paused = state.phase === 'paused';
  const playbackAction = playing
    ? { id: 'tts-pause', label: t('tts.pause'), run: () => ttsService.pause() }
    : state.phase === 'stopped'
      ? { id: 'tts-replay', label: t('tts.replay'), run: () => ttsService.replay() }
      : { id: 'tts-play', label: t(paused ? 'tts.resume' : 'tts.play'), run: () => ttsService.play() };
  const seconds = (value: number) => formatDisplayDecimal(value, 1, i18n.language);
  const invoke = async (action: () => Promise<void>, fallback: TtsErrorCode = 'native_failed') => {
    if (busy.current || clearDrain.current || sampleStopDrain.current || cleanupFailed.current) return;
    busy.current = true;
    setPending(true);
    setLocalError(undefined);
    try { await action(); }
    catch (failure) {
      const uncertainCleanup = failure && typeof failure === 'object' && 'code' in failure && failure.code === 'cleanup_failed';
      if (uncertainCleanup) {
        cleanupFailed.current = true;
        onCleanupFailure();
      }
      const preparationCode = audioPreparationErrorDisplayCode(failure);
      if (mounted.current) setLocalError(uncertainCleanup ? 'storage_failed'
        : preparationCode === 'audio_size_limit' || preparationCode === 'audio_duration_limit' ? preparationCode
          : failure instanceof TtsError ? failure.code : fallback);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  };
  const close = (next: () => void) => {
    current.current = false;
    void drainForClose().then(async () => { await temporaryOwner.current?.release(); temporaryOwner.current = undefined; next(); },
      () => { onCleanupFailure(); next(); }).catch(() => { onCleanupFailure(); next(); });
  };
  const assertReferenceCurrent = (captured: number) => {
    if (!current.current || !mounted.current || revision.current !== captured || !isPreviewCurrent()) throw new TtsError('cancelled');
  };
  const stopReferencePreview = () => {
    ++revision.current;
    if (sampleStopDrain.current) return;
    setSampleStopping(true);
    const work = (async () => {
      await audioSamplePreviewService.stop(referencePreviewOwner);
      await waitForAudioPreparationDrain();
      if (previewDerivative.current) { await discardPreparedAudio(previewDerivative.current); previewDerivative.current = undefined; }
    })();
    sampleStopDrain.current = work;
    void work.catch(() => {
      cleanupFailed.current = true;
      if (mounted.current) setLocalError('storage_failed');
      onCleanupFailure();
    }).finally(() => {
      if (sampleStopDrain.current === work) sampleStopDrain.current = null;
      if (mounted.current) setSampleStopping(false);
    });
  };
  const retainReference = async (preparedAudio: PreparedAudio, sourceUri: string, sourceMimeType: 'audio/wav' | 'audio/mpeg' | 'audio/mp4',
    assertRecordingCurrent?: () => void) => {
    // The store admits one temporary owner. Drain its native consumers and release the
    // previous immutable source before making a replacement copy.
    const drain = clear();
    const captured = revision.current;
    await drain;
    const check = () => { assertReferenceCurrent(captured); assertRecordingCurrent?.(); };
    check();
    await temporaryOwner.current?.release();
    temporaryOwner.current = undefined;
    setTemporary(undefined);
    check();
    const next = await referenceVoiceStore.retainTemporarySource({ sourceUri, sourceSha256: preparedAudio.sourceSha256,
      durationMs: preparedAudio.durationMs, sourceMimeType }, { assertCurrent: check });
    try {
      check();
      temporaryOwner.current = next;
      setTemporary(next);
      setConsent(false);
      setShowSaveVoice(false);
      setVoiceName('');
      referenceVoiceStore.select(null);
      ++voiceRevision.current;
    } catch (failure) { await next.release(); throw failure; }
  };
  const selectedSavedVoice = saved.voices.find(item => item.id === saved.selectedVoiceId);
  const referenceReady = Boolean(selectedSavedVoice || (temporary?.isCurrent() && consent));
  const changeText = (text: string) => {
    if (text !== draft) ++restoreVersion.current;
    setDraft(text); // No maxLength: pasted input is never silently cut.
    setReviewed(false);
    setFilesChecked(false);
    setLocalError(undefined);
    void clear().catch(() => undefined);
  };

  const languageLabel = (value: string) => value === 'en' ? t('tts.english')
    : value === 'ru' ? t('tts.russian') : value === 'zh-tw' ? t('tts.mandarin') : value;
  const changeLanguage = (value: string) => {
    if (value === language) return;
    ++restoreVersion.current;
    setLanguage(value);
    setReviewed(false);
    void clear().catch(() => undefined);
  };
  const builtinLabel = (value: string) => getBundledVoiceInfo(value) ? t('tts.syntheticVoice')
    : value === 'default' ? t('tts.modes.speakerless') : value.charAt(0).toUpperCase() + value.slice(1);
  const voiceLabel = voiceMode === 'builtin' ? builtinLabel(builtinVoice) : voiceMode === 'reference'
    ? selectedSavedVoice?.name ?? t(temporary ? 'tts.sampleSelected' : 'tts.modes.reference') : t('tts.modes.speakerless');
  const openVoiceSettings = () => close(() => onOpenModels(draft));
  const multipleLanguages = (selection.languages?.length ?? 0) > 1;
  const multipleBuiltins = (selection.builtinVoices?.length ?? 0) > 1;
  const hasVoiceOptions = multipleLanguages || multipleBuiltins
    || (selection.voiceModes?.length ?? 0) > 1 || voiceMode === 'reference';
  const speechActive = Boolean(state.phase && !['ready', 'stopped', 'error'].includes(state.phase));
  const working = speechActive && !playing && !paused;
  const showModelRecovery = ['selection_missing', 'files_missing', 'codec_incompatible', 'profile_unverified'].includes(selection.errorCode ?? state.errorCode ?? '');
  const requireVoice = showModelRecovery || (mismatch && !alternativeLanguage) || setupActive;
  const targetLanguage = recommendedLanguage(prepared?.text ?? '', i18n.language);
  const recommendation = setupActive && activeVoice ? activeVoice
    : requireVoice && targetLanguage ? getTtsVoiceRecommendation(targetLanguage) : undefined;
  const installed = recommendation?.downloadBytes === 0;
  const voiceSize = recommendation
    ? formatDeviceBytes(recommendation.downloadBytes || recommendation.totalBytes, i18n.language)
    : undefined;
  const exampleLanguage = requireVoice ? targetLanguage : language;
  const offerExample = !source && !draft && !speechActive && !audioReady
    && (exampleLanguage === 'en' || exampleLanguage === 'ru' || exampleLanguage === 'zh-tw');
  const openModelsForError = Boolean(error && ['files_missing', 'memory_insufficient', 'codec_incompatible', 'profile_unverified'].includes(error));
  const setupCleanupFailed = () => {
    cleanupFailed.current = true;
    if (mounted.current) setLocalError('storage_failed');
    onCleanupFailure();
  };
  const startVoiceSetup = () => {
    if (!recommendation || blocked || speechActive || busy.current || clearDrain.current || cleanupFailed.current) return;
    Keyboard.dismiss();
    const drain = clear();
    const captured = revision.current;
    void drain.then(() => {
      const isCurrent = () => current.current && mounted.current && isPreviewCurrent();
      if (!isCurrent() || captured !== revision.current) return;
      setActiveVoice(recommendation);
      return modelSetup.startProfile(recommendation.profileId, isCurrent, recommendation.downloadBytes);
    }).catch(failure => {
      if (failure && typeof failure === 'object' && 'code' in failure && failure.code === 'cleanup_failed') setupCleanupFailed();
    });
  };

  const finishFirst = requireVoice || compatibility !== 'compatible' || Boolean(error) || needsReview
    || tooLong || !prepared?.text || (voiceMode === 'reference' && !referenceReady)
    || (voiceMode === 'builtin' && !builtinVoice);
  const characterCount = (
    <Text testID="tts-character-count" colorRole={tooLong ? 'danger' : 'secondary'}>{t('tts.characters', {
      count: prepared?.text.length ?? draft.length, max: TTS_LIMITS.textCharacters,
    })}</Text>
  );
  const renderSheet = (editing: boolean) => (
    <ScreenModalOverlay>
      <Pressable className="flex-1" testID="tts-backdrop" accessibilityLabel={t(editing ? 'tts.finishEditing' : 'common.close')}
        onPress={editing ? Keyboard.dismiss : () => close(onClose)} />
      <ScreenSheet testID="tts-preview-sheet" style={{ maxHeight: height * 0.86 }}>
        {isAndroidQaGenerationEvidenceEnabled() ? <View accessible collapsable={false}
          testID="chat-qa-tts-playback-state" accessibilityLabel={getTtsQaPlaybackMarker(state)}
          style={{ height: 1, width: 1 }} /> : null}
        <Box className="flex-row items-center justify-between gap-3 pb-3">
          <Box className="flex-1 gap-1"><Text colorRole="primary" className="text-xl font-semibold">{t('tts.title')}</Text>
            {!editing ? <Text colorRole="secondary">{t('tts.subtitle')}</Text>
              : !requireVoice && !mismatch ? <Text colorRole="secondary" numberOfLines={1}>
                {languageLabel(language)} · {voiceLabel}
              </Text> : null}
          </Box>
          <ScreenIconButton iconName="close" testID="tts-close" accessibilityLabel={t('common.close')} onPress={() => close(onClose)} />
        </Box>
        <ScrollView testID="tts-preview-scroll" style={{ maxHeight: height * 0.6, flexShrink: 1 }} keyboardShouldPersistTaps="handled">
          <Box className="gap-4 pb-3">
            <ScreenCard variant="inset" className="gap-2">
              <Box testID="tts-editor-heading" className="flex-row flex-wrap items-center justify-between gap-2">
                {editing ? characterCount : <Text colorRole="primary" className="font-semibold">{t('tts.editText')}</Text>}
                {offerExample ? <Button size="sm" action="secondary" testID="tts-insert-example"
                  disabled={blocked} onPress={() => changeText(t(`tts.examples.${exampleLanguage}`))}>
                  <ButtonText>{t('tts.example')}</ButtonText>
                </Button> : null}
              </Box>
              <Input><InputField testID="tts-text-input" multiline autoCorrect={false} spellCheck={false} value={draft} onChangeText={changeText}
                onFocus={() => setDraftFocused(true)} onBlur={() => setDraftFocused(false)}
                accessibilityLabel={t('tts.editText')} placeholder={t('tts.enterText')} textAlignVertical="top"
                className="min-h-24 max-h-40 px-3 py-3" /></Input>
              {!editing ? characterCount : null}
              {!editing && tooLong ? <Text colorRole="danger">{t('tts.errors.input_too_large')}</Text> : null}
              {!editing && (needsReview || tooLong) ? <Box className="gap-1">
                <Text colorRole="secondary">{t('tts.exactPreview')}</Text>
                <Text colorRole="primary" selectable testID="tts-exact-preview">{prepared?.text ?? ''}</Text>
              </Box> : null}
              {!editing && needsReview ? <Box className="gap-2">
                <Text colorRole="warning">{t('tts.review.' + reason)}</Text>
                <Button action="secondary" size="sm" testID="tts-confirm-review" onPress={() => setReviewed(value => !value)}>
                  <ButtonText>{t(reviewed ? 'tts.reviewConfirmed' : 'tts.confirmReview')}</ButtonText>
                </Button>
              </Box> : null}

            </ScreenCard>
            {!editing ? <>
              {!requireVoice ? <ScreenPressableCard testID={hasVoiceOptions ? 'tts-voice-options' : 'tts-other-voices'}
                padding="compact" accessibilityRole="button"
                accessibilityState={hasVoiceOptions ? { expanded: showVoiceOptions } : undefined}
                accessibilityHint={hasVoiceOptions ? undefined : t('tts.setup.other')}
                onPress={hasVoiceOptions ? () => setShowVoiceOptions(value => !value) : openVoiceSettings}>
                <Box className="flex-row items-center gap-3"><MaterialSymbols name="record-voice-over" colorRole="accent" />
                  <Box className="flex-1 gap-1">
                    <Text colorRole="primary" className="font-semibold">{selection.modelName ?? t('tts.chooseModel')}</Text>
                    <Text colorRole="secondary">{languageLabel(language)} · {voiceLabel}</Text>
                  </Box>
                  <MaterialSymbols name={hasVoiceOptions ? (showVoiceOptions ? 'expand-less' : 'expand-more') : 'chevron-right'} colorRole="secondary" />
                </Box>
              </ScreenPressableCard> : null}
              {compatibility !== 'compatible' && !setupActive ? <ScreenCard variant="inset" className="gap-2">
                <Text colorRole="warning" accessibilityLiveRegion="polite" testID="tts-language-notice">
                  {t(mismatch ? recommendation ? 'tts.voiceMismatch' : 'tts.languageMismatch' : 'tts.mixedLanguage')}
                </Text>
                {alternativeLanguage ? <Button action="secondary" size="sm" disabled={blocked || speechActive}
                  testID="tts-change-language" onPress={() => changeLanguage(alternativeLanguage)}>
                  <ButtonText>{t('tts.useLanguage', { language: languageLabel(alternativeLanguage) })}</ButtonText>
                </Button> : null}
              </ScreenCard> : null}
              {recommendation ? <ScreenCard variant="inset" className="gap-2" testID="tts-recommended-voice-card">
                <Box className="flex-row items-center gap-3">
                  <MaterialSymbols name="record-voice-over" colorRole="accent" />
                  <Box className="flex-1 gap-1">
                    <Text colorRole="primary" className="font-semibold">{t('tts.setup.title')}</Text>
                    <Text testID="tts-recommended-description" colorRole="primary">{t('tts.setup.description',
                      { model: recommendation.name, language: languageLabel(recommendation.language) })}</Text>
                  </Box>
                </Box>
                {!setupActive ? <Text colorRole="secondary">{t(installed ? 'tts.setup.installed' : 'tts.setup.local',
                  { size: voiceSize })}</Text> : null}
                {!setupActive && !openModelsForError ? <Button action="secondary" testID="tts-other-voices"
                  onPress={openVoiceSettings}><ButtonText>{t('tts.setup.other')}</ButtonText></Button> : null}
              </ScreenCard> : null}
              {setup.errorCode ? <Text testID="tts-setup-error" colorRole="danger" accessibilityLiveRegion="polite">{t('tts.setup.errors.' + setup.errorCode)}</Text> : null}
              {!requireVoice && hasVoiceOptions && showVoiceOptions ? <Box testID="tts-voice-options-content" className="gap-3">
                <Button action="secondary" testID="tts-other-voices" onPress={openVoiceSettings}>
                  <ButtonText>{t('tts.setup.other')}</ButtonText>
                </Button>
                {multipleLanguages ? <>
                  <Text colorRole="primary" className="font-semibold">{t('tts.language')}</Text>
                  <Box className="flex-row flex-wrap gap-2">
                    {selection.languages?.map(value => <Button key={value} size="sm" disabled={clearing || fatalCleanup}
                      action={language === value ? 'primary' : 'secondary'} accessibilityState={{ selected: language === value }}
                      testID={'tts-language-' + value} onPress={() => changeLanguage(value)}>
                      <ButtonText>{languageLabel(value)}</ButtonText>
                    </Button>)}
                  </Box>
                </> : null}

              {(selection.voiceModes ?? ['speakerless']).length > 1 ? <ScreenSegmentedControl
                activeKey={voiceMode} disabled={clearing || fatalCleanup} testID="tts-voice-modes"
                options={(selection.voiceModes ?? ['speakerless']).map(mode => ({ key: mode, label: t('tts.modes.' + mode), testID: 'tts-mode-' + mode }))}
                onChange={value => {
                  if (value === voiceMode) return;
                  ++voiceRevision.current;
                  setVoiceMode(value as typeof voiceMode);
                  void clear().catch(() => undefined);
                }} /> : null}
              {voiceMode === 'builtin' && multipleBuiltins ? <Box className="gap-2">
                {selection.builtinVoices?.map(voice => <ScreenPressableCard key={voice} padding="compact"
                  accessibilityRole="radio" testID={'tts-builtin-' + voice} tone={builtinVoice === voice ? 'accent' : 'default'}
                  accessibilityState={{ checked: builtinVoice === voice, selected: builtinVoice === voice }} disabled={clearing || fatalCleanup}
                  onPress={() => {
                    if (voice === builtinVoice) return;
                    ++voiceRevision.current;
                    setBuiltinVoice(voice);
                    void clear().catch(() => undefined);
                  }}>
                  <Box className="flex-row items-center justify-between gap-3">
                    <Text colorRole="primary" className="font-semibold">{builtinLabel(voice)}</Text>
                    <MaterialSymbols name={builtinVoice === voice ? 'radio-button-checked' : 'radio-button-unchecked'} colorRole={builtinVoice === voice ? 'accent' : 'secondary'} />
                  </Box>
                </ScreenPressableCard>)}
              </Box> : null}

              {voiceMode === 'reference' ? <Box className="gap-2">
                <Text colorRole="secondary">{t('tts.sampleHint')}</Text>
                <Box className="flex-row flex-wrap gap-2">
                  <Button size="sm" action="secondary" disabled={blocked} testID="tts-reference-record"
                    onPress={() => {
                      const drain = clear();
                      const captured = revision.current;
                      void drain.then(() => { assertReferenceCurrent(captured); setRecording(true); }).catch(() => undefined);
                    }}>
                    <ButtonText>{t('tts.recordReference')}</ButtonText>
                  </Button>
                  <Button size="sm" action="secondary" disabled={blocked} testID="tts-reference-import"
                    onPress={() => void invoke(async () => {
                      const drain = clear();
                      const captured = revision.current;
                      await drain;
                      assertReferenceCurrent(captured);
                      const handoff = onReferencePickerHandoff?.();
                      referencePickerHandoff.current = handoff ?? null;
                      try {
                        const picked = await DocumentPicker.getDocumentAsync({ type: ['audio/wav', 'audio/wave', 'audio/x-wav', 'audio/mpeg', 'audio/mp4'],
                          copyToCacheDirectory: true, multiple: false });
                        const asset = picked.canceled ? undefined : picked.assets[0];
                        let preparedAudio: PreparedAudio | undefined;
                        try {
                          await handoff?.waitForForeground();
                          assertReferenceCurrent(captured);
                          handoff?.release();
                          if (referencePickerHandoff.current === handoff) referencePickerHandoff.current = null;
                          if (!asset) return;
                          preparedAudio = await prepareManagedAudio({ sourceUri: asset.uri, purpose: 'reference', sampleRate: 24000,
                            assertCurrent: () => assertReferenceCurrent(captured) });
                          const mime = asset.mimeType === 'audio/wav' || asset.mimeType === 'audio/wave' || asset.mimeType === 'audio/x-wav' ? 'audio/wav'
                            : asset.mimeType === 'audio/mpeg' ? 'audio/mpeg' : 'audio/mp4';
                          await retainReference(preparedAudio, asset.uri, mime);
                        } finally {
                          if (preparedAudio) await discardPreparedAudio(preparedAudio);
                          if (asset && FileSystem.cacheDirectory && asset.uri.startsWith(FileSystem.cacheDirectory)) {
                            await FileSystem.deleteAsync(asset.uri, { idempotent: true });
                            if ((await FileSystem.getInfoAsync(asset.uri)).exists) throw new TtsError('storage_failed');
                          }
                        }
                      } finally {
                        handoff?.release();
                        if (referencePickerHandoff.current === handoff) referencePickerHandoff.current = null;
                      }
                    }, 'reference_invalid')}><ButtonText>{t('tts.importReference')}</ButtonText></Button>
                </Box>
                {temporary && !selectedSavedVoice ? <ScreenCard variant="inset" className="gap-3">
                  <Text colorRole="primary" className="font-semibold">{t('tts.temporaryReference', { seconds: seconds(temporary.durationMs / 1000) })}</Text>
                  <Button size="sm" action="secondary" disabled={blocked} testID="tts-reference-preview"
                    onPress={() => void invoke(async () => {
                      const captured = revision.current;
                      await ttsService.stop();
                      assertReferenceCurrent(captured);
                      await audioSamplePreviewService.stop();
                      assertReferenceCurrent(captured);
                      if (previewDerivative.current) { await discardPreparedAudio(previewDerivative.current); previewDerivative.current = undefined; }
                      const derivative = await prepareManagedAudio({ sourceUri: temporary.uri, purpose: 'reference', sampleRate: 24000,
                        assertCurrent: () => assertReferenceCurrent(captured) });
                      try {
                        assertReferenceCurrent(captured);
                        if (!temporary.isCurrent()) throw new TtsError('selection_changed');
                        previewDerivative.current = derivative;
                        await audioSamplePreviewService.play({ uri: derivative.uri, sampleRate: derivative.sampleRate,
                          sampleCount: derivative.sampleCount, ownerKey: referencePreviewOwner,
                          isCurrent: () => current.current && revision.current === captured && temporary.isCurrent() });
                      } catch (failure) {
                        if (previewDerivative.current === derivative) {
                          await audioSamplePreviewService.stop(referencePreviewOwner); previewDerivative.current = undefined;
                        }
                        await discardPreparedAudio(derivative); throw failure;
                      }
                    }, 'playback_failed')}><ButtonText>{t('tts.previewReference')}</ButtonText></Button>
                  {['starting', 'playing', 'paused'].includes(samplePreview.phase) ? <Button size="sm" action="secondary"
                    testID="tts-reference-preview-stop" disabled={sampleStopping || clearing}
                    onPress={stopReferencePreview}><ButtonText>{t('tts.stop')}</ButtonText></Button> : null}
                  <Button size="sm" action="secondary" disabled={blocked} testID="tts-reference-remove"
                    onPress={() => void invoke(async () => {
                      ++voiceRevision.current; await clear(); await temporaryOwner.current?.release();
                      temporaryOwner.current = undefined; setTemporary(undefined); setConsent(false);
                    }, 'storage_failed')}><ButtonText>{t('tts.removeReference')}</ButtonText></Button>
                  <Pressable className="min-h-12 flex-row items-center gap-3 py-2" accessibilityRole="checkbox" disabled={clearing || fatalCleanup} testID="tts-reference-consent"
                    accessibilityState={{ checked: consent }} onPress={() => { ++voiceRevision.current; setConsent(value => !value); void clear().catch(() => undefined); }}>
                    <MaterialSymbols name={consent ? 'check-box' : 'check-box-outline-blank'} colorRole={consent ? 'accent' : 'secondary'} />
                    <Text colorRole="primary" className="flex-1">{t('tts.referenceConsent')}</Text>
                  </Pressable>
                  <Text colorRole="secondary">{t('tts.temporaryHint')}</Text>
                  <Pressable testID="tts-save-options" className="min-h-12 flex-row items-center justify-between gap-3 py-2"
                    accessibilityRole="button" accessibilityState={{ expanded: showSaveVoice }} onPress={() => setShowSaveVoice(value => !value)}>
                    <Text colorRole="primary">{t('tts.saveForLater')}</Text><MaterialSymbols name={showSaveVoice ? 'expand-less' : 'expand-more'} colorRole="secondary" />
                  </Pressable>
                  {showSaveVoice ? <Box className="gap-2">
                  <Input><InputField value={voiceName} onChangeText={setVoiceName} maxLength={60}
                    testID="tts-reference-name" placeholder={t('tts.voiceName')} accessibilityLabel={t('tts.voiceName')} /></Input>
                  <Button size="sm" action="secondary" disabled={blocked || !consent || !voiceName.trim()} testID="tts-reference-save"
                    onPress={() => void invoke(async () => {
                      await clear(); const captured = revision.current;
                      const voice = await referenceVoiceStore.save({ sourceUri: temporary.uri, sourceSha256: temporary.sourceSha256,
                        durationMs: temporary.durationMs, sourceMimeType: temporary.sourceMimeType, name: voiceName,
                        consent: true, language }, { assertCurrent: () => assertReferenceCurrent(captured) });
                      assertReferenceCurrent(captured); referenceVoiceStore.select(voice.id); ++voiceRevision.current;
                    }, 'storage_failed')}><ButtonText>{t('tts.saveReference')}</ButtonText></Button>
                  </Box> : null}
                </ScreenCard> : null}
                {saved.voices.length ? <Text colorRole="primary" className="font-semibold">{t('tts.savedVoices')}</Text> : null}
                {saved.voices.map(voice => <Box key={voice.id} className="gap-2">
                  <ScreenPressableCard padding="compact" accessibilityRole="radio" accessibilityState={{ checked: saved.selectedVoiceId === voice.id, selected: saved.selectedVoiceId === voice.id }}
                    tone={saved.selectedVoiceId === voice.id ? 'accent' : 'default'} disabled={clearing || fatalCleanup}
                    testID={'tts-saved-' + voice.id} onPress={() => {
                      ++voiceRevision.current; referenceVoiceStore.select(voice.id); void clear().catch(() => undefined);
                    }}><Box className="flex-row items-center justify-between gap-3"><Text colorRole="primary" className="font-semibold flex-1">{voice.name}</Text>
                      <MaterialSymbols name={saved.selectedVoiceId === voice.id ? 'radio-button-checked' : 'radio-button-unchecked'} colorRole="secondary" />
                    </Box></ScreenPressableCard>
                  {saved.selectedVoiceId === voice.id ? <Button size="sm" action="softDestructive" disabled={blocked} testID={'tts-delete-' + voice.id}
                    onPress={() => void invoke(async () => { ++voiceRevision.current; await clear(); await referenceVoiceStore.delete(voice.id); }, 'storage_failed')}>
                    <ButtonText>{t('tts.deleteReference')}</ButtonText>
                  </Button> : null}
                </Box>)}
                {temporary && selectedSavedVoice ? <Button size="sm" action="secondary" disabled={blocked}
                  onPress={() => { ++voiceRevision.current; referenceVoiceStore.select(null); void clear().catch(() => undefined); }}>
                  <ButtonText>{t('tts.useTemporary')}</ButtonText></Button> : null}
              </Box> : null}

              </Box> : null}
              {audioReady ? <ScreenCard variant="inset" className="gap-3">
                <Text colorRole="primary" className="font-semibold">{t('tts.listen')}</Text>
                <Box className="flex-row gap-2">
                  <Button className="flex-1" testID={playbackAction.id} accessibilityLabel={playbackAction.label}
                    disabled={blocked || state.phase === 'starting' || state.phase === 'stopping'}
                    onPress={() => void invoke(playbackAction.run, 'playback_failed')}>
                    <ButtonText className="shrink">{playbackAction.label}</ButtonText>
                  </Button>
                  {playing || paused ? <Button action="secondary" testID="tts-replay" disabled={blocked}
                    accessibilityLabel={t('tts.fromStart')} className="flex-1"
                    onPress={() => void invoke(() => ttsService.replay(), 'playback_failed')}>
                    <ButtonText className="shrink">{t('tts.fromStart')}</ButtonText>
                  </Button> : null}
                </Box>
                {typeof state.duration === 'number' ? <Text testID="tts-progress" colorRole="secondary">{t('tts.progress', {
                  position: seconds(state.position ?? 0), duration: seconds(state.duration),
                })}</Text> : null}
              </ScreenCard> : null}

              {error ? <ScreenCard tone="error" padding="compact" className="gap-2">
                <Text testID="tts-error" colorRole="danger" accessibilityLiveRegion="polite">{t(
                  error === 'audio_size_limit' || error === 'audio_duration_limit'
                    ? 'audioRecording.errors.' + error : 'tts.errors.' + error,
                )}</Text>
                {openModelsForError && (!requireVoice || recommendation)
                  ? <Button action="secondary" testID="tts-error-models" onPress={openVoiceSettings}><ButtonText>{t('tts.openModels')}</ButtonText></Button> : null}
              </ScreenCard> : null}
              {!requireVoice && voiceMode === 'reference' && !referenceReady ? <Text colorRole="secondary">{t('tts.sampleRequired')}</Text> : null}
              {!requireVoice ? <Pressable testID="tts-advanced-toggle" accessibilityRole="button" accessibilityState={{ expanded: showAdvanced }}
                className="min-h-12 flex-row items-center justify-between gap-3" onPress={() => setShowAdvanced(value => !value)}>
                <Text colorRole="secondary">{t('tts.advanced')}</Text><MaterialSymbols name={showAdvanced ? 'expand-less' : 'expand-more'} colorRole="secondary" />
              </Pressable> : null}
              {!requireVoice && showAdvanced ? <ScreenCard variant="inset" className="gap-3" testID="tts-advanced-content">
                <Text colorRole="secondary">{t('tts.experimental')}</Text>
                {selection.profileId?.startsWith('bluemagpie') ? <Text colorRole="warning">{t('tts.researchOnly')}</Text> : null}
                {selection.profileId?.startsWith('neutts') ? <Text colorRole="warning">{t('tts.neuttsLicense')}</Text> : null}
                {selection.requiredBytes ? <Text colorRole="secondary">{t('tts.memoryEstimate', {
                  gb: formatDisplayDecimal(selection.requiredBytes / (1024 ** 3), 1, i18n.language),
                })}</Text> : null}

                {selection.profileId?.startsWith('neutts') ? <Box className="gap-2"><Text colorRole="secondary">{t('tts.localPhonemizer')}</Text>
                  <Button action="secondary" onPress={() => setShowNotices(value => !value)}><ButtonText>{t('tts.phonemizerNotices')}</ButtonText></Button>
                  {showNotices ? <Text colorRole="primary" selectable>{phonemizerNotices.notices.map(item => item.component + '\n' + item.license).join('\n\n')}</Text> : null}</Box> : null}
                <Box className="flex-row flex-wrap gap-2">
                  <Button action="secondary" size="sm" testID="tts-check-files" disabled={blocked || Boolean(selection.errorCode)}
                    onPress={() => void invoke(async () => {
                      const captured = revision.current;
                      await ttsService.checkFiles();
                      if (mounted.current && captured === revision.current) setFilesChecked(true);
                    })}><ButtonText>{t('tts.checkFiles')}</ButtonText></Button>
                  <Button action="secondary" size="sm" onPress={openVoiceSettings}>
                    <ButtonText>{t('tts.openModels')}</ButtonText>
                  </Button>

                </Box>
                {filesChecked ? <Text testID="tts-files-checked" colorRole="secondary">{t('tts.filesChecked')}</Text> : null}
              </ScreenCard> : null}
            </> : null}
          </Box>
        </ScrollView>
        <Box className="gap-2 pt-3">
          {!editing && state.phase && (state.phase !== 'error' || error) ? <Box className="flex-row items-center gap-2">
            {working ? <ActivityIndicator testID="tts-working"
              size="small" color={colors.primaryStrong} accessible={false} /> : null}
            <Text testID="tts-phase" className="flex-1" colorRole="secondary" accessibilityLiveRegion="polite">
              {t(finished ? 'tts.playbackComplete' : 'tts.phases.' + state.phase)}
            </Text>
            {working ? <SpeechElapsedTime /> : null}
          </Box> : null}
          {setupActive ? <Text testID="tts-setup-phase" colorRole="secondary" accessibilityLiveRegion="polite">
            {t('tts.setup.phases.' + setup.phase)} · {t('tts.setup.progress', { percent: Math.round(setup.progress * 100) })}
          </Text> : null}
          {editing && finishFirst ? <Button size="lg" action="primary" testID="tts-finish-editing" onPress={Keyboard.dismiss}>
            <ButtonText>{t('tts.finishEditing')}</ButtonText>
          </Button> : speechActive ? <Box>
              <Button size="lg" className="w-full" action="primary" testID="tts-stop" onPress={() => {
                void ttsService.stop().catch(() => { if (mounted.current) setLocalError('release_failed'); onCleanupFailure(); });
              }}><ButtonText>{t('tts.stop')}</ButtonText></Button>
          </Box> : setupActive ? <Button action="secondary" size="lg" testID="tts-cancel-model-setup" disabled={setup.phase === 'cancelling'}
            onPress={() => void modelSetup.cancel().catch(setupCleanupFailed)}><ButtonText>{t('tts.setup.cancel')}</ButtonText></Button>
            : recommendation ? <Button action="primary" size="lg" testID="tts-use-recommended-voice" disabled={blocked} onPress={startVoiceSetup}>
              <ButtonText>{t(installed ? 'tts.setup.use' : 'tts.setup.download', { size: voiceSize })}</ButtonText>
            </Button> : requireVoice ? <Button action="primary" size="lg" testID="tts-choose-model" onPress={openVoiceSettings}>
              <ButtonText>{t('tts.chooseModel')}</ButtonText>
            </Button> : <Box>
              <Button size="lg" className="w-full" action={audioReady ? 'secondary' : 'primary'} testID="tts-synthesize" disabled={speechActive || blocked || Boolean(selection.errorCode) || Boolean(inputError)
                || !prepared?.text || tooLong || mismatch || (needsReview && !reviewed)
                || (voiceMode === 'builtin' && !builtinVoice) || (voiceMode === 'reference' && !referenceReady)}
                onPress={() => {
                  if (!prepared || mismatch || busy.current || clearDrain.current || cleanupFailed.current) return;
                  Keyboard.dismiss();
                  const captured = revision.current;
                  const capturedRestoreVersion = restoreVersion.current;
                  const capturedVoiceVersion = voiceRevision.current;
                  const capturedSelectionIdentity = selectionIdentity.current;
                  const capturedTemporary = voiceMode === 'reference' && !selectedSavedVoice ? temporary : undefined;
                  const voice = voiceMode === 'reference' ? { kind: 'reference' as const, source: selectedSavedVoice
                    ? { kind: 'saved' as const, voiceId: selectedSavedVoice.id, sourceSha256: selectedSavedVoice.sourceSha256 }
                    : { kind: 'temporary' as const, sourceUri: temporary!.uri, sourceSha256: temporary!.sourceSha256,
                        durationMs: temporary!.durationMs, consent: true as const } }
                    : voiceMode === 'builtin' ? { kind: 'builtin' as const, voice: builtinVoice } : { kind: 'speakerless' as const };
                  void invoke(() => ttsService.start({ text: prepared.text, language, source,
                    voice, isTextCurrent: () => current.current && revision.current === captured && isPreviewCurrent()
                      && capturedTemporary?.isCurrent() !== false,
                    isVoiceCurrent: () => voiceRevision.current === capturedVoiceVersion && capturedTemporary?.isCurrent() !== false,
                    // Closing/hiding blocks playback but does not change stable text or selection.
                    isRestoreCurrent: () => restoreVersion.current === capturedRestoreVersion
                      && JSON.stringify(getTtsSelectionStatus()) === capturedSelectionIdentity,
                    playAfterSynthesis: true }));
                }}><ButtonText>{t(audioReady ? 'tts.createAgain' : 'tts.synthesize')}</ButtonText></Button>

          </Box>}
        </Box>
      </ScreenSheet>
    </ScreenModalOverlay>
  );

  return (
    <KeyboardAwareModal visible transparent animationType="fade" onRequestClose={() => close(onClose)}>
      <DraftKeyboardLayout focused={draftFocused && !speechActive && !setupActive}>
        {renderSheet}
      </DraftKeyboardLayout>
      {recording ? <AudioRecordingSheet ownerKey="tts-reference" purpose="reference"
        isCurrent={() => current.current && isPreviewCurrent()} onCleanupFailure={onCleanupFailure}
        onClose={() => setRecording(false)} onAttach={(audio, recorded, ownership) => retainReference(audio, recorded.uri, 'audio/mp4', ownership.assertCurrent)} /> : null}
    </KeyboardAwareModal>
  );
}
