import React from 'react';
import { Keyboard } from 'react-native';
import * as modalKeyboard from '../../src/components/ui/ModalKeyboardBoundary';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { TtsPreviewSheet, getTtsQaPlaybackMarker } from '../../src/components/ui/TtsPreviewSheet';
import { ttsService, getTtsSelectionStatus, type TtsServiceState } from '../../src/services/TtsService';
import * as DocumentPicker from 'expo-document-picker';
import { referenceVoiceStore, type TemporaryReferenceSource } from '../../src/services/ReferenceVoiceStore';
import { AudioPreparationError, prepareManagedAudio, discardPreparedAudio, waitForAudioPreparationDrain, type PreparedAudio } from '../../src/services/AudioPreparationService';
import { audioSamplePreviewService } from '../../src/services/AudioSamplePreviewService';
import type { AudioRecordingSheet } from '../../src/components/ui/AudioRecordingSheet';
import en from '../../src/i18n/locales/en.json';
import ru from '../../src/i18n/locales/ru.json';
import type { TtsModelSetupState } from '../../src/services/TtsModelSetupService';

it('allowlists three valid PCM normalization scalars without exposing native samples or extra fields', () => {
  const pcmNormalization = { sourcePeakAbs: 4, outOfRangeSamples: 3, gain: 0.25,
    samples: [2, -4, 4], sourcePath: '/private/audio.wav', text: 'private speech' };
  const marker = getTtsQaPlaybackMarker({ phase: 'ready', sampleRate: 24_000, sampleCount: 5, pcmNormalization });
  expect(JSON.parse(marker)).toEqual({ phase: 'ready', sampleRate: 24_000, sampleCount: 5, errorCode: null,
    pcmNormalization: { sourcePeakAbs: 4, outOfRangeSamples: 3, gain: 0.25 } });
  expect(marker).not.toContain('samples'); expect(marker).not.toContain('private');
});

it.each([
  { sourcePeakAbs: NaN, outOfRangeSamples: 1, gain: 0.25 },
  { sourcePeakAbs: Infinity, outOfRangeSamples: 1, gain: 0.25 },
  { sourcePeakAbs: -4, outOfRangeSamples: 1, gain: 0.25 },
  { sourcePeakAbs: '4', outOfRangeSamples: 1, gain: 0.25 },
  { sourcePeakAbs: 4, outOfRangeSamples: -1, gain: 0.25 },
  { sourcePeakAbs: 4, outOfRangeSamples: 1.5, gain: 0.25 },
  { sourcePeakAbs: 4, outOfRangeSamples: Infinity, gain: 0.25 },
  { sourcePeakAbs: 4, outOfRangeSamples: 768_001, gain: 0.25 },
  { sourcePeakAbs: 4, outOfRangeSamples: 6, gain: 0.25 },
  { sourcePeakAbs: 4, outOfRangeSamples: 0, gain: 0.25 },
  { sourcePeakAbs: 0.5, outOfRangeSamples: 1, gain: 1 },
  { sourcePeakAbs: 4, outOfRangeSamples: 1, gain: NaN },
  { sourcePeakAbs: 4, outOfRangeSamples: 1, gain: Infinity },
  { sourcePeakAbs: 4, outOfRangeSamples: 1, gain: 0 },
  { sourcePeakAbs: 4, outOfRangeSamples: 1, gain: -0.25 },
  { sourcePeakAbs: 4, outOfRangeSamples: 1, gain: 1.1 },
  { sourcePeakAbs: 4, outOfRangeSamples: 1, gain: 0.5 },
  { sourcePeakAbs: 4, outOfRangeSamples: 1, gain: '0.25' },
])('rejects malformed or inconsistent PCM normalization diagnostic %j', pcmNormalization => {
  const marker = getTtsQaPlaybackMarker({ phase: 'ready', sampleCount: 5,
    pcmNormalization: pcmNormalization as unknown as NonNullable<TtsServiceState['pcmNormalization']> });
  expect(JSON.parse(marker)).not.toHaveProperty('pcmNormalization');
});

it('retains valid unity gain and finite extreme PCM normalization evidence', () => {
  expect(JSON.parse(getTtsQaPlaybackMarker({ phase: 'ready', sampleCount: 1,
    pcmNormalization: { sourcePeakAbs: 0, outOfRangeSamples: 0, gain: 1 } })).pcmNormalization)
    .toEqual({ sourcePeakAbs: 0, outOfRangeSamples: 0, gain: 1 });
  expect(JSON.parse(getTtsQaPlaybackMarker({ phase: 'ready', sampleCount: 1,
    pcmNormalization: { sourcePeakAbs: Number.MAX_VALUE, outOfRangeSamples: 1, gain: 1 / Number.MAX_VALUE } })).pcmNormalization)
    .toEqual({ sourcePeakAbs: Number.MAX_VALUE, outOfRangeSamples: 1, gain: 1 / Number.MAX_VALUE });
  expect(JSON.parse(getTtsQaPlaybackMarker({ phase: null }))).not.toHaveProperty('pcmNormalization');
});

it('allowlists bounded native completion scalars including zero and exact diagnostic limits', () => {
  const nativeCompletion = { tokensPredicted: 0, tokensEvaluated: 1_000_000, elapsedMs: 300_000,
    tokens: [1, 2], sourcePath: '/private/model.gguf', text: 'private speech' };
  const marker = getTtsQaPlaybackMarker({ phase: 'ready', nativeCompletion });
  expect(JSON.parse(marker)).toEqual({ phase: 'ready', errorCode: null,
    nativeCompletion: { tokensPredicted: 0, tokensEvaluated: 1_000_000, elapsedMs: 300_000 } });
  expect(marker).not.toContain('private'); expect(marker).not.toContain('tokens"');
});

it.each([NaN, Infinity, -1, 1.5, '12', false])('omits forged native completion numbers %s', invalid => {
  const marker = getTtsQaPlaybackMarker({ phase: 'ready', nativeCompletion: {
    tokensPredicted: invalid, tokensEvaluated: invalid, elapsedMs: invalid,
  } as unknown as NonNullable<TtsServiceState['nativeCompletion']> });
  expect(JSON.parse(marker)).not.toHaveProperty('nativeCompletion');
});

it('omits exceeded native completion bounds while retaining other valid scalars', () => {
  expect(JSON.parse(getTtsQaPlaybackMarker({ phase: 'ready', nativeCompletion: {
    tokensPredicted: 1_000_001, tokensEvaluated: 1_000_001, elapsedMs: 300_001,
  } }))).not.toHaveProperty('nativeCompletion');
  expect(JSON.parse(getTtsQaPlaybackMarker({ phase: 'ready', nativeCompletion: {
    tokensPredicted: 1_000_001, tokensEvaluated: 0, elapsedMs: 0,
  } })).nativeCompletion).toEqual({ tokensEvaluated: 0, elapsedMs: 0 });
});

it('serializes only bounded admission fields from the existing QA playback marker', () => {
  const memoryAdmission = { availableBytes: 2_440_790_016, freeBytes: 211_845_120,
    thresholdBytes: 268_435_456, budgetBytes: 2_172_354_560, requiredBytes: 2_378_644_640,
    lowMemory: false, pressureLevel: 'normal' as const, modelPath: '/private/voice.gguf', text: 'private speech' };
  const marker = getTtsQaPlaybackMarker({ phase: 'error', errorCode: 'memory_insufficient',
    profileId: 'private-profile', memoryAdmission });
  expect(JSON.parse(marker)).toEqual({ phase: 'error', errorCode: 'memory_insufficient', memoryAdmission: {
    availableBytes: 2_440_790_016, freeBytes: 211_845_120, thresholdBytes: 268_435_456,
    budgetBytes: 2_172_354_560, requiredBytes: 2_378_644_640, lowMemory: false, pressureLevel: 'normal',
  } });
  expect(marker).not.toContain('private');
});

it('omits invalid admission values while retaining valid zero and 64 GiB bounds', () => {
  const marker = getTtsQaPlaybackMarker({ phase: 'error', memoryAdmission: {
    availableBytes: 64 * 2 ** 30, freeBytes: 0, processAvailableBytes: 64 * 2 ** 30 + 1,
    thresholdBytes: -1, budgetBytes: Number.NaN, requiredBytes: Number.POSITIVE_INFINITY,
  } });
  expect(JSON.parse(marker)).toEqual({ phase: 'error', errorCode: null,
    memoryAdmission: { availableBytes: 64 * 2 ** 30, freeBytes: 0 } });
  expect(JSON.parse(getTtsQaPlaybackMarker({ phase: null }))).not.toHaveProperty('memoryAdmission');
});

jest.mock('react-native-css-interop', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return { createInteropElement: mockReact.createElement };
});
jest.mock('../../src/components/ui/ScreenShell', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const { Pressable, Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  const Container = ({ children, ...props }: any) => mockReact.createElement(View, props, children);
  const Action = ({ children, iconName, ...props }: any) => mockReact.createElement(Pressable, props, children);
  const Segmented = ({ options, activeKey, onChange, disabled, ...props }: any) => mockReact.createElement(View, props,
    options.map((option: any) => mockReact.createElement(Pressable, { key: option.key, testID: option.testID,
      disabled, accessibilityState: { selected: activeKey === option.key, disabled }, onPress: () => onChange(option.key) },
    mockReact.createElement(Text, {}, option.label))));
  return { ScreenModalOverlay: Container, ScreenSheet: Container, ScreenCard: Container,
    ScreenPressableCard: Action, ScreenIconButton: Action, ScreenSegmentedControl: Segmented };
});
jest.mock('../../src/components/ui/MaterialSymbols', () => ({ MaterialSymbols: () => null }));
const mockSettingsListeners = new Set<() => void>();
jest.mock('../../src/services/SettingsStore', () => ({ subscribeSettings: (listener: () => void) => {
  mockSettingsListeners.add(listener); return () => mockSettingsListeners.delete(listener);
} }));
jest.mock('../../src/services/LocalStorageRegistry', () => ({ registry: { subscribeModels: () => () => undefined } }));
let mockSetupState: TtsModelSetupState = { phase: 'idle', progress: 0 };
let mockRecommendedInstalled = false;
let mockRemainingVoiceBytes: number | undefined;
const mockSetupListeners = new Set<() => void>();
const mockStartProfile = jest.fn();
const mockCancelModelSetup = jest.fn();
jest.mock('../../src/services/TtsModelSetupService', () => ({
  getTtsVoiceRecommendation: (language: string) => {
    const totalBytes = language === 'ru' ? 496_257_344 : 549_536_256;
    return { language, profileId: 'pinned-' + language, totalBytes,
      name: language === 'ru' ? 'Chatterbox Multilingual' : 'OuteTTS 1.0 (0.6B)',
      downloadBytes: mockRecommendedInstalled ? 0 : (mockRemainingVoiceBytes ?? totalBytes) };
  },
  TtsModelSetupService: class {
    getState = () => mockSetupState;
    subscribe = (listener: () => void) => { mockSetupListeners.add(listener); return () => mockSetupListeners.delete(listener); };
    startProfile = (...args: unknown[]) => mockStartProfile(...args);
    cancel = () => mockCancelModelSetup();
  },
}));

let mockSavedState = { voices: [] as any[], selectedVoiceId: null as string | null };
const mockSavedListeners = new Set<() => void>();
jest.mock('../../src/services/ReferenceVoiceStore', () => ({ referenceVoiceStore: {
  getState: () => mockSavedState,
  subscribe: (listener: () => void) => { mockSavedListeners.add(listener); return () => mockSavedListeners.delete(listener); },
  hydrate: jest.fn(), retainTemporarySource: jest.fn(), save: jest.fn(), delete: jest.fn(), select: jest.fn(),
} }));
jest.mock('../../src/services/AudioPreparationService', () => ({
  ...jest.requireActual('../../src/services/AudioPreparationService'),
  prepareManagedAudio: jest.fn(), discardPreparedAudio: jest.fn(), waitForAudioPreparationDrain: jest.fn(),
}));
let mockSampleState = { phase: 'idle' };
const mockSampleListeners = new Set<() => void>();
jest.mock('../../src/services/AudioSamplePreviewService', () => ({ audioSamplePreviewService: {
  getState: () => mockSampleState,
  subscribe: (listener: () => void) => { mockSampleListeners.add(listener); return () => mockSampleListeners.delete(listener); },
  play: jest.fn(), stop: jest.fn(),
} }));
let mockRecordingProps: React.ComponentProps<typeof AudioRecordingSheet> | undefined;
jest.mock('../../src/components/ui/AudioRecordingSheet', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { AudioRecordingSheet: (props: any) => { mockRecordingProps = props;
    return mockReact.createElement(View, { testID: 'reference-recording-sheet' }); } };
});

let mockSelection: ReturnType<typeof getTtsSelectionStatus> = { profileId: 'outetts-1.0', modelName: 'Oute', languages: ['en'], requiredBytes: 1 };
let mockState: Record<string, unknown> = { phase: null };
const mockListeners = new Set<() => void>();
jest.mock('../../src/services/TtsService', () => ({
  getTtsSelectionStatus: () => mockSelection,
  ttsService: {
    getState: () => mockState,
    subscribe: (listener: () => void) => { mockListeners.add(listener); return () => mockListeners.delete(listener); },
    start: jest.fn(), checkFiles: jest.fn(), cancelAndClear: jest.fn(),
    play: jest.fn(), pause: jest.fn(), replay: jest.fn(), stop: jest.fn(),
  },
}));
const service = ttsService as jest.Mocked<typeof ttsService>;
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function props(overrides: Partial<React.ComponentProps<typeof TtsPreviewSheet>> = {}) {
  return { initialText: 'The blue door is open.', isPreviewCurrent: () => true,
    onClose: jest.fn(), onOpenModels: jest.fn(), onCleanupFailure: jest.fn(), ...overrides };
}
function renderSheet(options: React.ComponentProps<typeof TtsPreviewSheet>) {
  const view = render(<TtsPreviewSheet {...options} />);
  const optionsButton = view.queryByTestId('tts-voice-options');
  if (optionsButton) fireEvent.press(optionsButton);
  return view;
}
beforeEach(() => {
  mockSelection = { profileId: 'outetts-1.0', modelName: 'Oute', languages: ['en'], requiredBytes: 1 };
  mockState = { phase: null };
  mockListeners.clear();
  mockSettingsListeners.clear();
  mockSetupState = { phase: 'idle', progress: 0 };
  mockRecommendedInstalled = false;
  mockRemainingVoiceBytes = undefined;
  mockSetupListeners.clear();
  mockSavedState = { voices: [], selectedVoiceId: null };
  mockSavedListeners.clear();
  mockSampleState = { phase: 'idle' };
  mockSampleListeners.clear();
  mockRecordingProps = undefined;
  jest.clearAllMocks();
  mockStartProfile.mockReset().mockResolvedValue(undefined);
  mockCancelModelSetup.mockReset().mockResolvedValue(undefined);
  for (const method of ['start', 'checkFiles', 'cancelAndClear', 'play', 'pause', 'replay', 'stop'] as const) {
    service[method].mockResolvedValue(undefined);
  }
  jest.mocked(discardPreparedAudio).mockReset().mockResolvedValue(undefined);
  jest.mocked(waitForAudioPreparationDrain).mockReset().mockResolvedValue(undefined);
  jest.mocked(prepareManagedAudio).mockReset().mockResolvedValue(preparedReference);
  jest.mocked(audioSamplePreviewService.stop).mockReset().mockResolvedValue(undefined);
  jest.mocked(audioSamplePreviewService.play).mockReset().mockResolvedValue(undefined);
  jest.mocked(referenceVoiceStore.retainTemporarySource).mockReset().mockResolvedValue(temporaryReference());
  jest.mocked(referenceVoiceStore.save).mockReset();
  jest.mocked(referenceVoiceStore.select).mockReset();
  jest.mocked(referenceVoiceStore.delete).mockReset().mockResolvedValue(undefined);
  jest.mocked(DocumentPicker.getDocumentAsync).mockReset().mockResolvedValue({ canceled: true, assets: null });
});

describe('the speech editor with a docked keyboard', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps the same field and ready action, then restores the selected controls even without blur', async () => {
    const keyboard = jest.spyOn(modalKeyboard, 'useDockedModalKeyboard').mockReturnValue(false);
    const options = props();
    const view = render(<TtsPreviewSheet {...options} />);
    fireEvent.press(view.getByTestId('tts-advanced-toggle'));
    const input = view.getByTestId('tts-text-input');
    fireEvent(input, 'focus');
    expect(view.getByTestId('tts-advanced-content')).toBeTruthy();
    keyboard.mockReturnValue(true);
    view.rerender(<TtsPreviewSheet {...options} />);
    expect(view.queryByTestId('tts-advanced-content')).toBeNull();
    expect(view.queryByTestId('tts-other-voices')).toBeNull();
    expect(view.getByTestId('tts-text-input')).toBe(input);
    expect(view.getByTestId('tts-editor-heading')).toContainElement(view.getByTestId('tts-character-count'));
    await act(async () => fireEvent.changeText(input, 'An updated draft.'));
    expect(view.getByTestId('tts-synthesize')).toBeTruthy();
    expect(view.queryByTestId('tts-finish-editing')).toBeNull();
    keyboard.mockReturnValue(false);
    view.rerender(<TtsPreviewSheet {...options} />);
    expect(view.getByTestId('tts-advanced-content')).toBeTruthy();
    expect(view.getByTestId('tts-text-input').props.value).toBe('An updated draft.');
    expect(service.start).not.toHaveBeenCalled();
  });

  it('never starts a download or closes a draft when only the text editor is visible', () => {
    mockSelection = { errorCode: 'selection_missing' };
    jest.spyOn(modalKeyboard, 'useDockedModalKeyboard').mockReturnValue(true);
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    const options = props();
    const view = render(<TtsPreviewSheet {...options} />);
    const input = view.getByTestId('tts-text-input');
    fireEvent(input, 'focus');
    expect(view.queryByTestId('tts-use-recommended-voice')).toBeNull();
    expect(view.queryByTestId('tts-recommended-voice-card')).toBeNull();
    fireEvent.press(view.getByTestId('tts-finish-editing'));
    fireEvent.press(view.getByTestId('tts-backdrop'));
    expect(dismiss).toHaveBeenCalledTimes(2);
    expect(mockStartProfile).not.toHaveBeenCalled();
    expect(options.onClose).not.toHaveBeenCalled();
    fireEvent(input, 'blur');
    expect(view.getByTestId('tts-use-recommended-voice')).toBeTruthy();
    expect(view.getByTestId('tts-recommended-voice-card')).toBeTruthy();
  });

  it('requires review before synthesizing edited structured text', () => {
    jest.spyOn(modalKeyboard, 'useDockedModalKeyboard').mockReturnValue(true);
    const view = render(<TtsPreviewSheet {...props({ initialText: '{"secret":"value"}' })} />);
    const input = view.getByTestId('tts-text-input');
    fireEvent(input, 'focus');
    expect(view.queryByTestId('tts-synthesize')).toBeNull();
    expect(view.getByTestId('tts-finish-editing')).toBeTruthy();
    fireEvent(input, 'blur');
    expect(view.getByTestId('tts-confirm-review')).toBeTruthy();
    expect(service.start).not.toHaveBeenCalled();
  });
});

const preparedReference: PreparedAudio = { uri: 'file:///test-cache/audio-preparation/preview.wav',
  sourceSha256: 'a'.repeat(64), identity: 'private-reference-profile', sampleRate: 24000,
  sampleCount: 24000, durationMs: 1000, channels: 1, sizeBytes: 48044 };
function temporaryReference(): TemporaryReferenceSource {
  return { uri: 'file:///test-cache/audio-reference/immutable.wav', sourceSha256: 'a'.repeat(64),
    durationMs: 1000, sourceMimeType: 'audio/wav', isCurrent: jest.fn(() => true), release: jest.fn(async () => undefined) };
}
async function useRecordedReference(view: ReturnType<typeof render>) {
  fireEvent.press(view.getByTestId('tts-reference-record'));
  await waitFor(() => expect(view.getByTestId('reference-recording-sheet')).toBeTruthy());
  await act(async () => { await mockRecordingProps!.onAttach(preparedReference, {
    uri: 'file:///test-cache/recorder/source.m4a', container: 'm4a', byteSize: 4096, durationMillis: 1000,
    recorderId: 'recording-owner', requestId: 1,
  }, { assertCurrent: () => undefined }); mockRecordingProps!.onClose(); });
  await waitFor(() => expect(view.getByTestId('tts-reference-preview')).toBeTruthy());
}

it('keeps file checking separate from speech and submits only the exact visible preview', async () => {
  const source = { threadId: 'thread', messageId: 'answer' };
  const view = renderSheet(props({ source }));
  expect(service.start).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-advanced-toggle'));
  fireEvent.press(view.getByTestId('tts-check-files'));
  await waitFor(() => expect(view.getByTestId('tts-files-checked')).toBeTruthy());
  expect(service.start).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledTimes(1));
  expect(service.start.mock.calls[0][0]).toMatchObject({
    text: 'The blue door is open.', language: 'en', source, playAfterSynthesis: true,
  });
  expect(service.start.mock.calls[0][0].isTextCurrent?.()).toBe(true);
  expect(service.start.mock.calls[0][0].isRestoreCurrent?.()).toBe(true);
});

it('preserves pasted over-limit input and disables synthesis without silent truncation', async () => {
  const view = renderSheet(props());
  const input = view.getByTestId('tts-text-input');
  expect(input.props.maxLength).toBeUndefined();
  const pasted = 'x'.repeat(241);
  fireEvent.changeText(input, pasted);
  await act(async () => undefined);
  expect(view.getByTestId('tts-text-input').props.value).toBe(pasted);
  expect(view.getByTestId('tts-exact-preview').props.children).toBe(pasted);
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  expect(service.start).not.toHaveBeenCalled();
});

it('invalidates an in-flight request on edits and blocks new starts until cleanup settles', async () => {
  const synthesis = deferred(), cleanup = deferred();
  service.start.mockReturnValueOnce(synthesis.promise);
  const view = renderSheet(props());
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledTimes(1));
  const request = service.start.mock.calls[0][0];
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  fireEvent.changeText(view.getByTestId('tts-text-input'), 'A different sentence.');
  expect(request.isTextCurrent?.()).toBe(false);
  expect(request.isRestoreCurrent?.()).toBe(false);
  expect(service.cancelAndClear).toHaveBeenCalled();
  await act(async () => { synthesis.resolve(); await synthesis.promise; });
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  await act(async () => { cleanup.resolve(); await cleanup.promise; });
  expect(view.getByTestId('tts-synthesize')).toBeEnabled();
});

it('preserves structured input and requires explicit review', async () => {
  const text = '{\n  "value": 42\n}';
  const view = renderSheet(props({ initialText: text, reviewReason: 'structured' }));
  expect(view.getByTestId('tts-exact-preview').props.children).toBe(text);
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  fireEvent.press(view.getByTestId('tts-confirm-review'));
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledTimes(1));
  expect(service.start.mock.calls[0][0].text).toBe(text);
});

it('rejects protocol and private paths without exposing them as a speech request', () => {
  const view = renderSheet(props({ initialText: 'file:///data/user/0/private.wav' }));
  expect(view.getByTestId('tts-error').props.children).toBe('tts.errors.unsafe_content');
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  expect(service.start).not.toHaveBeenCalled();
});

it('offers only Play for a ready clip without invoking synthesis', async () => {
  mockState = { phase: 'ready', sampleCount: 24000, duration: 1, position: 0 };
  const view = renderSheet(props());
  expect(view.queryByTestId('tts-replay')).toBeNull();
  expect(view.queryByTestId('tts-stop')).toBeNull();
  fireEvent.press(view.getByTestId('tts-play'));
  await waitFor(() => expect(service.play).toHaveBeenCalledTimes(1));
  expect(service.start).not.toHaveBeenCalled();
});

it.each([[1, 'tts.playbackComplete'], [0, 'tts.phases.stopped'], [0.99, 'tts.phases.stopped']] as const)(
  'offers a single Replay after stop at %s and treats only exact EOF as complete', async (position, phase) => {
    mockState = { phase: 'stopped', sampleCount: 24000, duration: 1, position };
    const view = renderSheet(props());
    expect(view.getByTestId('tts-phase')).toHaveTextContent(phase);
    expect(view.queryByTestId('tts-play')).toBeNull();
    expect(view.queryByTestId('tts-stop')).toBeNull();
    expect(view.getByLabelText('tts.replay')).toBeEnabled();
    fireEvent.press(view.getByTestId('tts-replay'));
    await waitFor(() => expect(service.replay).toHaveBeenCalledTimes(1));
    expect(service.play).not.toHaveBeenCalled();
    expect(service.start).not.toHaveBeenCalled();
  },
);

it('keeps Pause and Resume first with a separate restart control during playback', async () => {
  mockState = { phase: 'playing', sampleCount: 24000, duration: 1, position: 0.4 };
  const view = renderSheet(props());
  expect(view.getByLabelText('tts.pause')).toBeEnabled();
  expect(view.getByLabelText('tts.fromStart')).toBeEnabled();
  expect(view.getByTestId('tts-stop')).toBeEnabled();
  await act(async () => { fireEvent.press(view.getByTestId('tts-pause')); });
  expect(service.pause).toHaveBeenCalledTimes(1);
  act(() => {
    mockState = { ...mockState, phase: 'paused' };
    mockListeners.forEach(listener => listener());
  });
  expect(view.queryByTestId('tts-pause')).toBeNull();
  expect(view.getByLabelText('tts.resume')).toBeEnabled();
  expect(view.getByLabelText('tts.fromStart')).toBeEnabled();
  await act(async () => { fireEvent.press(view.getByTestId('tts-play')); });
  expect(service.play).toHaveBeenCalledTimes(1);
  fireEvent.press(view.getByTestId('tts-replay'));
  await waitFor(() => expect(service.replay).toHaveBeenCalledTimes(1));
  expect(service.start).not.toHaveBeenCalled();
});

it.each([['ru-RU', ru.tts.progress, '0,4 / 3,1 с'], ['en', en.tts.progress, '0.4 / 3.1 s']])(
  'formats playback seconds using UI language %s independently of the voice', (locale, template, expected) => {
    const translations = jest.requireMock('react-i18next');
    translations.__setMockLanguage(locale);
    translations.__setTranslationOverride('tts.progress', template);
    try {
      mockState = { phase: 'paused', sampleCount: 74400, duration: 3.1, position: 0.4 };
      const view = renderSheet(props());
      expect(view.getByTestId('tts-progress')).toHaveTextContent(expected);
    } finally { translations.__resetTranslations(); }
  },
);

it('closes only after clearing and draining the player/native owner', async () => {
  const cleanup = deferred();
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  const onClose = jest.fn();
  const view = renderSheet(props({ onClose }));
  fireEvent.press(view.getByTestId('tts-close'));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => { cleanup.resolve(); await cleanup.promise; });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('keeps stable restoration current after close/unmount while deferred cleanup blocks late playback', async () => {
  const synthesis = deferred(), cleanup = deferred();
  service.start.mockReturnValueOnce(synthesis.promise);
  let visible = true;
  const view = renderSheet(props({ isPreviewCurrent: () => visible }));
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledTimes(1));
  const request = service.start.mock.calls[0][0];
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  fireEvent.press(view.getByTestId('tts-close'));
  visible = false;
  expect(request.isTextCurrent?.()).toBe(false);
  expect(request.isRestoreCurrent?.()).toBe(true);
  view.unmount();
  expect(request.isTextCurrent?.()).toBe(false);
  expect(request.isRestoreCurrent?.()).toBe(true);
  // Selection changes still invalidate restoration after the sheet unsubscribes.
  mockSelection = { ...mockSelection, profileId: 'changed' };
  expect(request.isRestoreCurrent?.()).toBe(false);
  await act(async () => { synthesis.resolve(); cleanup.resolve(); await Promise.all([synthesis.promise, cleanup.promise]); });
});

it.each(['language', 'selection'] as const)('invalidates stable restoration on a %s change before deferred drain', async change => {
  mockSelection = { ...mockSelection, languages: ['en', 'zh-tw'] };
  const synthesis = deferred(), cleanup = deferred();
  service.start.mockReturnValueOnce(synthesis.promise);
  const view = renderSheet(props());
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledTimes(1));
  const request = service.start.mock.calls[0][0];
  expect(request.isRestoreCurrent?.()).toBe(true);
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  if (change === 'language') fireEvent.press(view.getByTestId('tts-language-zh-tw'));
  else await act(async () => {
    mockSelection = { ...mockSelection, profileId: 'changed' };
    mockSettingsListeners.forEach(listener => listener());
  });
  expect(request.isTextCurrent?.()).toBe(false);
  expect(request.isRestoreCurrent?.()).toBe(false);
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  await act(async () => { synthesis.resolve(); cleanup.resolve(); await Promise.all([synthesis.promise, cleanup.promise]); });
  expect(request.isRestoreCurrent?.()).toBe(false);
});

it('records cleanup failure and keeps synthesis blocked', async () => {
  const onCleanupFailure = jest.fn();
  const view = renderSheet(props({ onCleanupFailure }));
  service.cancelAndClear.mockRejectedValueOnce(new Error('private native details'));
  fireEvent.changeText(view.getByTestId('tts-text-input'), 'Changed.');
  await waitFor(() => expect(onCleanupFailure).toHaveBeenCalled());
  expect(view.getByTestId('tts-error').props.children).toBe('tts.errors.storage_failed');
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  expect(view.queryByText('private native details')).toBeNull();
});

it('defines every speech phase and sanitized error in both UI languages', () => {
  expect(Object.keys(en.tts.phases).sort()).toEqual(Object.keys(ru.tts.phases).sort());
  expect(Object.keys(en.tts.errors).sort()).toEqual(Object.keys(ru.tts.errors).sort());
  expect(en.tts.errors.storage_failed).toBeTruthy();
  expect(ru.tts.errors.memory_unknown).toBeTruthy();
});


it.each(['audio_focus_failed', 'audio_focus_delayed', 'playback_start_timeout'])('shows %s with explicit Play retry on the retained WAV', async errorCode => {
  mockState = { phase: 'error', errorCode, sampleCount: 24000, duration: 1, position: 0, clipAvailable: true };
  const view = renderSheet(props());
  expect(view.getByTestId('tts-error').props.children).toBe('tts.errors.' + errorCode);
  expect(view.getByTestId('tts-phase').props.children).toBe('tts.phases.error');
  expect(view.getByTestId('tts-play')).toBeEnabled();
  expect(view.queryByTestId('tts-replay')).toBeNull();
  fireEvent.press(view.getByTestId('tts-play'));
  await waitFor(() => expect(service.play).toHaveBeenCalledTimes(1));
  expect(service.start).not.toHaveBeenCalled();
});

it('shows elapsed time only for slow speech, across phases, and stops the clock on completion', () => {
  jest.useFakeTimers();
  try {
    mockState = { phase: 'loading' };
    const view = renderSheet(props());
    act(() => jest.advanceTimersByTime(4000));
    expect(view.queryByTestId('tts-elapsed')).toBeNull();
    act(() => {
      mockState = { phase: 'synthesizing' };
      mockListeners.forEach(listener => listener());
    });
    act(() => jest.advanceTimersByTime(61000));
    expect(view.getByTestId('tts-elapsed').props.children).toBe('01:05');
    expect(view.getByTestId('tts-elapsed').props.importantForAccessibility).toBe('no');
    expect(view.getByTestId('tts-stop')).toBeEnabled();
    act(() => {
      mockState = { phase: 'ready', sampleCount: 24000, clipAvailable: true };
      mockListeners.forEach(listener => listener());
    });
    expect(view.queryByTestId('tts-elapsed')).toBeNull();
    view.unmount();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

it('keeps pending native startup separate from Playing and Stop available', () => {
  mockState = { phase: 'starting', sampleCount: 24000, clipAvailable: true };
  const view = renderSheet(props());
  expect(view.getByTestId('tts-phase').props.children).toBe('tts.phases.starting');
  expect(view.getByTestId('tts-working')).toBeTruthy();
  expect(view.queryByTestId('tts-pause')).toBeNull();
  expect(view.getByTestId('tts-stop')).toBeTruthy();
});

it.each([
  ['neutts-nano', 'NeuTTS', 'en', 'pocket-synthetic-en-v1', 'Good morning!'],
  ['chatterbox-mtl', 'Chatterbox Multilingual', 'ru', 'pocket-synthetic-ru-v1', 'Доброе утро!'],
])('automatically uses the only local voice for %s without redundant controls', async (profileId, modelName, language, voice, text) => {
  mockSelection = { profileId, modelName, languages: [language], voiceModes: ['builtin'], builtinVoices: [voice] };
  const view = renderSheet(props({ initialText: text }));
  const summary = within(view.getByTestId('tts-other-voices'));
  expect(summary.getByText(modelName)).toBeTruthy();
  expect(summary.getByText((language === 'ru' ? 'tts.russian' : 'tts.english') + ' · tts.syntheticVoice')).toBeTruthy();
  expect(view.queryByTestId('tts-voice-options')).toBeNull();
  expect(view.queryByTestId('tts-language-' + language)).toBeNull();
  expect(view.queryByTestId('tts-builtin-' + voice)).toBeNull();
  expect(view.queryByText(voice)).toBeNull();
  await waitFor(() => expect(view.getByTestId('tts-synthesize')).toBeEnabled());
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledWith(expect.objectContaining({
    language, text, voice: { kind: 'builtin', voice },
  })));
});

it('opens other voices in one tap with the full edited draft for a fixed profile', async () => {
  const onOpenModels = jest.fn();
  const view = renderSheet(props({ initialText: 'Before', onOpenModels }));
  fireEvent.changeText(view.getByTestId('tts-text-input'), '  An edited sentence.  ');
  fireEvent.press(view.getByTestId('tts-other-voices'));
  await waitFor(() => expect(onOpenModels).toHaveBeenCalledWith('  An edited sentence.  '));
  expect(service.start).not.toHaveBeenCalled();
});

it('invalidates voice synthesis while preserving unchanged chat restoration when voice mode changes', async () => {
  mockSelection = { profileId: 'qwen3-tts', modelName: 'Qwen', languages: ['en'], voiceModes: ['builtin', 'reference'], builtinVoices: ['pocket-synthetic-en-v1'] };
  const synthesis = deferred(), cleanup = deferred(); service.start.mockReturnValueOnce(synthesis.promise);
  const view = renderSheet(props());
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledTimes(1));
  const request = service.start.mock.calls[0][0];
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  fireEvent.press(view.getByTestId('tts-mode-reference'));
  expect(request.isTextCurrent?.()).toBe(false); expect(request.isRestoreCurrent?.()).toBe(true);
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  await act(async () => { synthesis.resolve(); cleanup.resolve(); await Promise.all([synthesis.promise, cleanup.promise]); });
  expect(view.getByTestId('tts-synthesize')).toBeDisabled(); // No sample/permission means no reference request.
});

it('offers Qwen sample capture without obsolete preparation, transcript or emotion controls', () => {
  mockSelection = { profileId: 'qwen3-tts', modelName: 'Qwen', languages: ['en'], voiceModes: ['reference'] };
  const view = renderSheet(props());
  fireEvent.press(view.getByTestId('tts-advanced-toggle'));
  expect(view.queryByTestId('tts-bake-eager')).toBeNull(); expect(view.queryByTestId('tts-bake-lazy')).toBeNull();
  expect(view.getByTestId('tts-reference-record')).toBeTruthy(); expect(view.getByTestId('tts-reference-import')).toBeTruthy();
  expect(view.queryByTestId('tts-ref-text')).toBeNull(); expect(view.queryByTestId('tts-emotion')).toBeNull();
  expect(service.start).not.toHaveBeenCalled(); expect(view.getByTestId('tts-synthesize')).toBeDisabled();
});

it('opens reference recording only after an explicit action and audio drain, with a temporary consent-gated sample', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const cleanup = deferred();
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  const view = renderSheet(props());
  expect(mockRecordingProps).toBeUndefined();
  expect(prepareManagedAudio).not.toHaveBeenCalled();
  expect(referenceVoiceStore.retainTemporarySource).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-reference-record'));
  expect(mockRecordingProps).toBeUndefined();
  await act(async () => { cleanup.resolve(); });
  await waitFor(() => expect(mockRecordingProps?.purpose).toBe('reference'));
  await act(async () => { await mockRecordingProps!.onAttach(preparedReference, {
    uri: 'file:///test-cache/recording.m4a', container: 'm4a', byteSize: 4096,
    durationMillis: 1000, recorderId: 'owner', requestId: 1,
  }, { assertCurrent: () => undefined }); mockRecordingProps!.onClose(); });
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  expect(referenceVoiceStore.save).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-reference-consent'));
  await waitFor(() => expect(view.getByTestId('tts-synthesize')).toBeEnabled());
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledWith(expect.objectContaining({
    voice: { kind: 'reference', source: { kind: 'temporary',
      sourceUri: 'file:///test-cache/audio-reference/immutable.wav', sourceSha256: 'a'.repeat(64), durationMs: 1000, consent: true } },
  })));
  expect(referenceVoiceStore.save).not.toHaveBeenCalled();
});

it('offers all supported WAV MIME aliases to the reference document provider', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const view = renderSheet(props());
  fireEvent.press(view.getByTestId('tts-reference-import'));
  await waitFor(() => expect(DocumentPicker.getDocumentAsync).toHaveBeenCalledWith({
    type: ['audio/wav', 'audio/wave', 'audio/x-wav', 'audio/mpeg', 'audio/mp4'],
    copyToCacheDirectory: true, multiple: false,
  }));
  expect(prepareManagedAudio).not.toHaveBeenCalled();
  expect(referenceVoiceStore.retainTemporarySource).not.toHaveBeenCalled();
});

it.each(['audio/wav', 'audio/wave', 'audio/x-wav'])('retains imported %s as WAV after bounded reference preparation and requires consent', async mimeType => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const sourceUri = 'file:///picker/reference.wav';
  jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValueOnce({
    canceled: false, assets: [{ uri: sourceUri, name: 'reference.wav', mimeType, lastModified: 1 }],
  });
  const view = renderSheet(props());
  fireEvent.press(view.getByTestId('tts-reference-import'));
  await waitFor(() => expect(view.getByTestId('tts-reference-preview')).toBeEnabled());
  expect(prepareManagedAudio).toHaveBeenCalledWith({ sourceUri, purpose: 'reference', sampleRate: 24000,
    assertCurrent: expect.any(Function) });
  expect(referenceVoiceStore.retainTemporarySource).toHaveBeenCalledWith({ sourceUri,
    sourceSha256: preparedReference.sourceSha256, durationMs: preparedReference.durationMs, sourceMimeType: 'audio/wav',
  }, { assertCurrent: expect.any(Function) });
  expect(discardPreparedAudio).toHaveBeenCalledWith(preparedReference);
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  expect(referenceVoiceStore.save).not.toHaveBeenCalled();
  expect(service.start).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-reference-consent'));
  await waitFor(() => expect(view.getByTestId('tts-synthesize')).toBeEnabled());
});

it.each([
  ['source_size', 'audio_size_limit'],
  ['duration_limit', 'audio_duration_limit'],
] as const)('shows a distinct reference import error for %s', async (reason, displayCode) => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValueOnce({
    canceled: false, assets: [{ uri: 'file:///picker/reference.wav', name: 'reference.wav', mimeType: 'audio/wav', lastModified: 1 }],
  });
  jest.mocked(prepareManagedAudio).mockRejectedValueOnce(new AudioPreparationError('audio_limit', reason));
  const view = renderSheet(props());
  fireEvent.press(view.getByTestId('tts-reference-import'));
  await waitFor(() => expect(view.getByTestId('tts-error').props.children).toBe(`audioRecording.errors.${displayCode}`));
  expect(referenceVoiceStore.retainTemporarySource).not.toHaveBeenCalled();
  expect(service.start).not.toHaveBeenCalled();
});

it('does not open an audio picker after close invalidates a deferred initial cleanup', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const cleanup = deferred();
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  const options = props();
  const view = renderSheet(options);
  fireEvent.press(view.getByTestId('tts-reference-import'));
  fireEvent.press(view.getByTestId('tts-close'));
  await act(async () => { cleanup.resolve(); });
  await waitFor(() => expect(options.onClose).toHaveBeenCalled());
  expect(DocumentPicker.getDocumentAsync).not.toHaveBeenCalled();
  expect(prepareManagedAudio).not.toHaveBeenCalled();
});

it.each(['record', 'import'] as const)('does not open stale reference %s after selection changes during initial audio drain', async action => {
  mockSelection = { profileId: 'qwen3-tts', modelName: 'Original', languages: ['en'], voiceModes: ['reference'] };
  const cleanup = deferred();
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  const view = renderSheet(props());
  fireEvent.press(view.getByTestId('tts-reference-' + action));
  await act(async () => {
    mockSelection = { profileId: 'outetts-1.0', modelName: 'Changed', languages: ['en'], voiceModes: ['speakerless'] };
    mockSettingsListeners.forEach(listener => listener());
  });
  await act(async () => { cleanup.resolve(); });
  expect(view.queryByTestId('reference-recording-sheet')).toBeNull();
  expect(DocumentPicker.getDocumentAsync).not.toHaveBeenCalled();
});

it('drains a late reference preparation on unmount and disposes its derivative without starting playback', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const temporary = temporaryReference();
  jest.mocked(referenceVoiceStore.retainTemporarySource).mockResolvedValueOnce(temporary);
  const view = renderSheet(props());
  await useRecordedReference(view);
  const preparation = deferred<PreparedAudio>();
  jest.mocked(prepareManagedAudio).mockReturnValueOnce(preparation.promise);
  fireEvent.press(view.getByTestId('tts-reference-preview'));
  await waitFor(() => expect(prepareManagedAudio).toHaveBeenCalled());
  jest.mocked(waitForAudioPreparationDrain).mockReturnValueOnce(preparation.promise.then(() => undefined));
  view.unmount();
  expect(temporary.release).not.toHaveBeenCalled();
  await act(async () => { preparation.resolve(preparedReference); });
  await waitFor(() => expect(temporary.release).toHaveBeenCalled());
  expect(discardPreparedAudio).toHaveBeenCalledWith(preparedReference);
  expect(audioSamplePreviewService.play).not.toHaveBeenCalled();
});

it('stops a reference preview and confirms player disposal before deleting its derivative', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const view = renderSheet(props());
  await useRecordedReference(view);
  fireEvent.press(view.getByTestId('tts-reference-preview'));
  await waitFor(() => expect(audioSamplePreviewService.play).toHaveBeenCalled());
  await act(async () => { mockSampleState = { phase: 'playing' }; mockSampleListeners.forEach(listener => listener()); });
  const disposal = deferred();
  jest.mocked(audioSamplePreviewService.stop).mockReturnValueOnce(disposal.promise);
  fireEvent.press(view.getByTestId('tts-reference-preview-stop'));
  expect(discardPreparedAudio).not.toHaveBeenCalled();
  await act(async () => { disposal.resolve(); });
  await waitFor(() => expect(discardPreparedAudio).toHaveBeenCalledWith(preparedReference));
});

it('keeps reference Stop usable during deferred native Starting and drains before derivative deletion', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const view = renderSheet(props());
  await useRecordedReference(view);
  const starting = deferred(), disposal = deferred();
  jest.mocked(audioSamplePreviewService.play).mockReturnValueOnce(starting.promise);
  fireEvent.press(view.getByTestId('tts-reference-preview'));
  await waitFor(() => expect(audioSamplePreviewService.play).toHaveBeenCalled());
  await act(async () => { mockSampleState = { phase: 'starting' }; mockSampleListeners.forEach(listener => listener()); });
  const owner = jest.mocked(audioSamplePreviewService.play).mock.calls[0][0].ownerKey;
  const stop = view.getByTestId('tts-reference-preview-stop');
  expect(stop).toBeEnabled();
  jest.mocked(audioSamplePreviewService.stop).mockReturnValueOnce(disposal.promise);
  fireEvent.press(stop);
  expect(audioSamplePreviewService.stop).toHaveBeenLastCalledWith(owner);
  expect(discardPreparedAudio).not.toHaveBeenCalled();
  expect(view.getByTestId('tts-reference-preview')).toBeDisabled();
  await act(async () => { starting.resolve(); disposal.resolve(); });
  await waitFor(() => expect(discardPreparedAudio).toHaveBeenCalledWith(preparedReference));
});

it('invalidates reference preview preparation on model selection change and discards the late result', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const view = renderSheet(props());
  await useRecordedReference(view);
  const preparation = deferred<PreparedAudio>();
  jest.mocked(prepareManagedAudio).mockReturnValueOnce(preparation.promise);
  fireEvent.press(view.getByTestId('tts-reference-preview'));
  await waitFor(() => expect(prepareManagedAudio).toHaveBeenCalled());
  const operation = jest.mocked(prepareManagedAudio).mock.calls[0][0];
  jest.mocked(waitForAudioPreparationDrain).mockReturnValueOnce(preparation.promise.then(() => undefined));
  await act(async () => { mockSelection = { ...mockSelection, modelName: 'Changed model' }; mockSettingsListeners.forEach(listener => listener()); });
  expect(() => operation.assertCurrent?.()).toThrow();
  await act(async () => { preparation.resolve(preparedReference); });
  await waitFor(() => expect(discardPreparedAudio).toHaveBeenCalledWith(preparedReference));
  expect(audioSamplePreviewService.play).not.toHaveBeenCalled();
});

it('releases the prior immutable temporary source before retaining a replacement', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const previous = temporaryReference();
  jest.mocked(referenceVoiceStore.retainTemporarySource).mockResolvedValueOnce(previous);
  const view = renderSheet(props());
  await useRecordedReference(view);
  const release = deferred();
  jest.mocked(previous.release).mockReturnValueOnce(release.promise);
  fireEvent.press(view.getByTestId('tts-reference-record'));
  await waitFor(() => expect(view.getByTestId('reference-recording-sheet')).toBeTruthy());
  let attach!: Promise<void>;
  act(() => { attach = mockRecordingProps!.onAttach(preparedReference, {
    uri: 'file:///test-cache/recording-second.m4a', container: 'm4a', byteSize: 4096,
    durationMillis: 1000, recorderId: 'second-owner', requestId: 2,
  }, { assertCurrent: () => undefined }); });
  await waitFor(() => expect(previous.release).toHaveBeenCalled());
  expect(referenceVoiceStore.retainTemporarySource).toHaveBeenCalledTimes(1);
  await act(async () => { release.resolve(); await attach; });
  expect(referenceVoiceStore.retainTemporarySource).toHaveBeenCalledTimes(2);
});

it('requires explicit Save and drains synthesis before deleting a saved voice', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const view = renderSheet(props());
  await useRecordedReference(view);
  fireEvent.press(view.getByTestId('tts-save-options'));
  fireEvent.changeText(view.getByTestId('tts-reference-name'), 'Allowed sample');
  expect(view.getByTestId('tts-reference-save')).toBeDisabled();
  fireEvent.press(view.getByTestId('tts-reference-consent'));
  await waitFor(() => expect(view.getByTestId('tts-reference-save')).toBeEnabled());
  const savedVoice = { id: 'saved-voice', name: 'Allowed sample', sourceSha256: 'a'.repeat(64),
    sourceBytes: 4096, durationMs: 1000, sourceMimeType: 'audio/wav' as const, createdAt: 1, consentRecordedAt: 1 };
  jest.mocked(referenceVoiceStore.save).mockResolvedValueOnce(savedVoice);
  fireEvent.press(view.getByTestId('tts-reference-save'));
  await waitFor(() => expect(referenceVoiceStore.save).toHaveBeenCalledWith(expect.objectContaining({
    name: 'Allowed sample', consent: true, sourceUri: 'file:///test-cache/audio-reference/immutable.wav',
  }), { assertCurrent: expect.any(Function) }));
  await act(async () => { mockSavedState = { voices: [savedVoice], selectedVoiceId: savedVoice.id }; mockSavedListeners.forEach(listener => listener()); });
  const cleanup = deferred();
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  fireEvent.press(view.getByTestId('tts-delete-saved-voice'));
  expect(referenceVoiceStore.delete).not.toHaveBeenCalled();
  await act(async () => { cleanup.resolve(); });
  await waitFor(() => expect(referenceVoiceStore.delete).toHaveBeenCalledWith(savedVoice.id));
});

it('scopes a closed reference sheet delayed preview cleanup to its owner after another sheet previews', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const previous = renderSheet(props());
  await useRecordedReference(previous);
  fireEvent.press(previous.getByTestId('tts-reference-preview'));
  await waitFor(() => expect(audioSamplePreviewService.play).toHaveBeenCalledTimes(1));
  const previousOwner = jest.mocked(audioSamplePreviewService.play).mock.calls[0][0].ownerKey;
  expect(previousOwner).toBeTruthy();
  const cleanup = deferred();
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  previous.unmount();
  const next = renderSheet(props());
  await useRecordedReference(next);
  fireEvent.press(next.getByTestId('tts-reference-preview'));
  await waitFor(() => expect(audioSamplePreviewService.play).toHaveBeenCalledTimes(2));
  const nextOwner = jest.mocked(audioSamplePreviewService.play).mock.calls[1][0].ownerKey;
  expect(nextOwner).not.toBe(previousOwner);
  await act(async () => { cleanup.resolve(); });
  await waitFor(() => expect(audioSamplePreviewService.stop).toHaveBeenLastCalledWith(previousOwner));
});

it('fails closed on uncertain reference preparation cleanup instead of offering a preview retry', async () => {
  mockSelection = { profileId: 'qwen3-tts', languages: ['en'], voiceModes: ['reference'] };
  const options = props();
  const view = renderSheet(options);
  await useRecordedReference(view);
  jest.mocked(prepareManagedAudio).mockRejectedValueOnce(Object.assign(new Error('private preparation cleanup'), { code: 'cleanup_failed' }));
  fireEvent.press(view.getByTestId('tts-reference-preview'));
  await waitFor(() => expect(options.onCleanupFailure).toHaveBeenCalled());
  expect(view.getByTestId('tts-reference-preview')).toBeDisabled();
  expect(view.getByTestId('tts-reference-import')).toBeDisabled();
  expect(view.getByTestId('tts-error').props.children).toBe('tts.errors.storage_failed');
  expect(audioSamplePreviewService.play).not.toHaveBeenCalled();
});

it('keeps voice management and advanced settings collapsed until explicitly opened', async () => {
  mockSelection = { ...mockSelection, voiceModes: ['builtin', 'reference'], builtinVoices: ['pocket-synthetic-en-v1'] };
  const view = render(<TtsPreviewSheet {...props()} />);
  expect(view.getByTestId('tts-text-input').props).toMatchObject({ autoCorrect: false, spellCheck: false });
  expect(view.getByTestId('tts-synthesize')).toBeEnabled();
  expect(view.queryByTestId('tts-reference-record')).toBeNull();
  expect(view.queryByTestId('tts-check-files')).toBeNull();
  expect(service.start).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-voice-options'));
  expect(view.getByTestId('tts-other-voices')).toBeEnabled();
  expect(view.queryByTestId('tts-use-recommended-voice')).toBeNull();
  await act(async () => { fireEvent.press(view.getByTestId('tts-mode-reference')); });
  expect(view.getByTestId('tts-reference-record')).toBeTruthy();
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  fireEvent.press(view.getByTestId('tts-advanced-toggle'));
  expect(view.getByTestId('tts-check-files')).toBeTruthy();
  expect(view.queryByText('tts.localPhonemizer')).toBeNull();
});

it('offers a matching language and keeps the original text until the user explicitly changes it', async () => {
  mockSelection = { ...mockSelection, languages: ['en', 'ru'] };
  const view = renderSheet(props({ initialText: 'Добрый день!' }));
  expect(view.getByTestId('tts-language-ru')).toHaveTextContent('tts.russian');
  expect(view.getByTestId('tts-synthesize')).toBeDisabled();
  expect(view.getByTestId('tts-language-notice')).toHaveTextContent('tts.languageMismatch');
  expect(view.queryByTestId('tts-use-recommended-voice')).toBeNull();
  expect(service.start).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-change-language'));
  await waitFor(() => expect(view.getByTestId('tts-synthesize')).toBeEnabled());
  expect(view.queryByTestId('tts-language-notice')).toBeNull();
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledWith(expect.objectContaining({ language: 'ru', text: 'Добрый день!' })));
});

it('routes an incompatible voice to speech settings without starting a download or inference', async () => {
  const onOpenModels = jest.fn();
  const view = render(<TtsPreviewSheet {...props({ initialText: 'Привет!', onOpenModels })} />);
  expect(view.queryByTestId('tts-synthesize')).toBeNull();
  expect(view.getByTestId('tts-use-recommended-voice')).toBeEnabled();
  expect(view.getByTestId('tts-language-notice')).toHaveTextContent('tts.voiceMismatch');
  fireEvent.press(view.getByTestId('tts-other-voices'));
  await waitFor(() => expect(onOpenModels).toHaveBeenCalledTimes(1));
  expect(mockStartProfile).not.toHaveBeenCalled();
  expect(service.start).not.toHaveBeenCalled();
});

it('leaves synthesis available for Russian text with Latin abbreviations', () => {
  mockSelection = { ...mockSelection, languages: ['ru'] };
  const view = render(<TtsPreviewSheet {...props({ initialText: 'Проверка API 2.0' })} />);
  expect(view.getByTestId('tts-language-notice')).toHaveTextContent('tts.mixedLanguage');
  expect(view.queryByTestId('tts-change-language')).toBeNull();
  expect(view.getByTestId('tts-synthesize')).toBeEnabled();
});

it('shows unknown language keys without relabeling or normalizing their payload', async () => {
  mockSelection = { ...mockSelection, languages: ['en-us'] };
  const view = renderSheet(props());
  expect(within(view.getByTestId('tts-other-voices')).getByText('en-us · tts.modes.speakerless')).toBeTruthy();
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalled());
  expect(service.start.mock.calls[0][0].language).toBe('en-us');
});

it('opens other voices from the first screen without a disabled action, empty options or a red error', async () => {
  mockSelection = { errorCode: 'selection_missing' };
  const onOpenModels = jest.fn();
  const view = render(<TtsPreviewSheet {...props({ onOpenModels })} />);
  expect(view.queryByTestId('tts-synthesize')).toBeNull();
  expect(view.queryByTestId('tts-error')).toBeNull();
  expect(view.queryByTestId('tts-error-models')).toBeNull();
  expect(view.queryByTestId('tts-exact-preview')).toBeNull();
  expect(view.queryByText('tts.exactPreview')).toBeNull();
  expect(view.queryByTestId('tts-advanced-toggle')).toBeNull();
  expect(view.queryByTestId('tts-voice-options')).toBeNull();
  expect(view.getByTestId('tts-use-recommended-voice')).toBeEnabled();
  fireEvent.press(view.getByTestId('tts-other-voices'));
  await waitFor(() => expect(onOpenModels).toHaveBeenCalledTimes(1));
  expect(mockStartProfile).not.toHaveBeenCalled();
  expect(service.start).not.toHaveBeenCalled();
});

const translations = jest.requireMock('react-i18next') as {
  __setMockLanguage: (value: string) => void;
  __setTranslationOverride: (key: string, value: string) => void;
  __resetTranslations: () => void;
};

it('renders the estimated memory in the interface language regardless of voice language', () => {
  translations.__setMockLanguage('ru');
  translations.__setTranslationOverride('tts.memoryEstimate', 'Оценка {{gb}} ГиБ');
  mockSelection = { ...mockSelection, requiredBytes: 1.5 * 1024 ** 3 };
  try {
    const view = renderSheet(props());
    fireEvent.press(view.getByTestId('tts-advanced-toggle'));
    expect(view.getByText('Оценка 1,5 ГиБ')).toBeTruthy();
  } finally {
    translations.__resetTranslations();
  }
});

it.each([
  ['The sky is blue.', 'ru', 'en', 'OuteTTS 1.0 (0.6B)', 549_536_256, '550 МБ'],
  ['Привет!', 'en', 'ru', 'Chatterbox Multilingual', 496_257_344, '496 MB'],
  ['Проверка API 2.0', 'en', 'ru', 'Chatterbox Multilingual', 496_257_344, '496 MB'],
  ['', 'ru-RU', 'ru', 'Chatterbox Multilingual', 496_257_344, '496 МБ'],
  ['', 'en', 'en', 'OuteTTS 1.0 (0.6B)', 549_536_256, '550 MB'],
] as const)('offers only the matching explicit download for "%s" under %s', async (initialText, locale, language, name, bytes, label) => {
  mockSelection = { errorCode: 'selection_missing' };
  translations.__setMockLanguage(locale);
  translations.__setTranslationOverride('tts.setup.description', '{{model}} · {{language}}');
  translations.__setTranslationOverride('tts.setup.download', 'Download · {{size}}');
  try {
    const view = render(<TtsPreviewSheet {...props({ initialText })} />);
    expect(view.getByTestId('tts-recommended-description')).toHaveTextContent(
      name + ' · ' + (language === 'ru' ? 'tts.russian' : 'tts.english'),
    );
    const setup = view.getByTestId('tts-use-recommended-voice');
    expect(setup).toHaveTextContent('Download · ' + label);
    expect(mockStartProfile).not.toHaveBeenCalled();
    fireEvent.press(setup);
    await waitFor(() => expect(mockStartProfile).toHaveBeenCalledTimes(1));
    expect(mockStartProfile).toHaveBeenCalledWith('pinned-' + language, expect.any(Function), bytes);
    expect(mockStartProfile.mock.calls[0][1]()).toBe(true);
    expect(service.cancelAndClear).toHaveBeenCalled();
    expect(service.start).not.toHaveBeenCalled();
  } finally { translations.__resetTranslations(); }
});

it.each(['en', 'ru'])('inserts an editable %s example only into empty text, without synthesis or a download', async language => {
  mockSelection = { errorCode: 'selection_missing' };
  translations.__setMockLanguage(language);
  const sample = language === 'ru' ? 'Доброе утро.' : 'Good morning.';
  translations.__setTranslationOverride('tts.examples.' + language, sample);
  try {
    const view = render(<TtsPreviewSheet {...props({ initialText: '' })} />);
    await act(async () => fireEvent.press(view.getByTestId('tts-insert-example')));
    expect(view.getByTestId('tts-text-input').props.value).toBe(sample);
    expect(view.queryByTestId('tts-insert-example')).toBeNull();
    await act(async () => fireEvent.changeText(view.getByTestId('tts-text-input'), 'A user edit'));
    expect(view.queryByTestId('tts-insert-example')).toBeNull();
    expect(mockStartProfile).not.toHaveBeenCalled();
    expect(service.start).not.toHaveBeenCalled();
  } finally { translations.__resetTranslations(); }
});

it('changes the offer as the text changes, without starting a stale download during cleanup', async () => {
  mockSelection = { errorCode: 'selection_missing' };
  const cleanup = deferred();
  service.cancelAndClear.mockReturnValueOnce(cleanup.promise);
  const view = render(<TtsPreviewSheet {...props()} />);
  fireEvent.press(view.getByTestId('tts-use-recommended-voice'));
  fireEvent.changeText(view.getByTestId('tts-text-input'), 'Добрый день!');
  await act(async () => { cleanup.resolve(); await cleanup.promise; });
  expect(mockStartProfile).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-use-recommended-voice'));
  await waitFor(() => expect(mockStartProfile).toHaveBeenCalledWith('pinned-ru', expect.any(Function), expect.any(Number)));
});

it.each([
  [false, 'tts.setup.download', '148 MB'],
  [true, 'tts.setup.installed', '550 MB'],
] as const)('distinguishes remaining download from installed voice size (installed %s)', (installed, key, expected) => {
  mockRecommendedInstalled = installed;
  mockRemainingVoiceBytes = 147_794_080;
  mockSelection = { errorCode: 'selection_missing' };
  translations.__setMockLanguage('en');
  translations.__setTranslationOverride(key, 'Voice · {{size}}');
  try {
    const view = render(<TtsPreviewSheet {...props({ initialText: 'The sky is blue.' })} />);
    expect(view.getByText('Voice · ' + expected)).toBeTruthy();
    expect(mockStartProfile).not.toHaveBeenCalled();
  } finally { translations.__resetTranslations(); }
});

it('selects the installed Russian voice without permission to download and waits for a separate speech tap', async () => {
  mockRecommendedInstalled = true;
  mockSelection = { errorCode: 'selection_missing' };
  const view = render(<TtsPreviewSheet {...props({ initialText: 'Добрый день!' })} />);
  expect(view.getByTestId('tts-use-recommended-voice')).toHaveTextContent('tts.setup.use');
  expect(view.getByText('tts.setup.installed')).toBeTruthy();
  expect(mockStartProfile).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-use-recommended-voice'));
  await waitFor(() => expect(mockStartProfile).toHaveBeenCalledWith('pinned-ru', expect.any(Function), 0));
  await act(async () => {
    mockSelection = { profileId: 'pinned-ru', modelName: 'Chatterbox Multilingual', languages: ['ru'] };
    mockSettingsListeners.forEach(listener => listener());
    mockSetupState = { phase: 'ready', progress: 1 };
    mockSetupListeners.forEach(listener => listener());
  });
  await waitFor(() => expect(view.getByTestId('tts-synthesize')).toBeEnabled());
  expect(view.queryByTestId('tts-use-recommended-voice')).toBeNull();
  expect(view.queryByTestId('tts-recommended-voice-card')).toBeNull();
  expect(service.start).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('tts-synthesize'));
  await waitFor(() => expect(service.start).toHaveBeenCalledWith(expect.objectContaining({ language: 'ru', text: 'Добрый день!' })));
});

it('sends other scripts to voice settings without recommending a mismatched download', async () => {
  mockSelection = { errorCode: 'selection_missing' };
  const options = props({ initialText: '你好' });
  const view = render(<TtsPreviewSheet {...options} />);
  expect(view.queryByTestId('tts-use-recommended-voice')).toBeNull();
  expect(view.queryByTestId('tts-synthesize')).toBeNull();
  fireEvent.press(view.getByTestId('tts-choose-model'));
  await waitFor(() => expect(options.onOpenModels).toHaveBeenCalledTimes(1));
  expect(mockStartProfile).not.toHaveBeenCalled();
});

it('retains an actual setup failure and keeps retry explicit', () => {
  mockSelection = { errorCode: 'selection_missing' };
  mockSetupState = { phase: 'error', progress: 0, errorCode: 'download_failed' };
  const view = render(<TtsPreviewSheet {...props()} />);
  expect(view.getByTestId('tts-setup-error')).toHaveTextContent('tts.setup.errors.download_failed');
  expect(view.getByTestId('tts-use-recommended-voice')).toBeEnabled();
  expect(mockStartProfile).not.toHaveBeenCalled();
});

it('offers recommended setup when a runtime file check reports missing files', () => {
  mockState = { phase: 'error', errorCode: 'files_missing' };
  const view = render(<TtsPreviewSheet {...props()} />);
  expect(view.getByTestId('tts-use-recommended-voice')).toBeEnabled();
  expect(view.getByTestId('tts-error-models')).toBeTruthy();
  expect(mockStartProfile).not.toHaveBeenCalled();
});

it('shows setup progress and cancellation and blocks synthesis until setup completes', async () => {
  mockSetupState = { phase: 'downloading_codec', progress: 0.85 };
  const view = render(<TtsPreviewSheet {...props()} />);
  expect(view.getByTestId('tts-setup-phase')).toHaveTextContent('tts.setup.phases.downloading_codec · tts.setup.progress');
  expect(view.queryByTestId('tts-synthesize')).toBeNull();
  expect(view.queryByTestId('tts-use-recommended-voice')).toBeNull();
  fireEvent.press(view.getByTestId('tts-cancel-model-setup'));
  await waitFor(() => expect(mockCancelModelSetup).toHaveBeenCalledTimes(1));
});

it('invalidates its setup guard immediately and waits for setup drain before closing', async () => {
  const options = props();
  mockSelection = { errorCode: 'selection_missing' };
  const view = render(<TtsPreviewSheet {...options} />);
  fireEvent.press(view.getByTestId('tts-use-recommended-voice'));
  await waitFor(() => expect(mockStartProfile).toHaveBeenCalledTimes(1));
  const guard = mockStartProfile.mock.calls[0][1];
  const drain = deferred(); mockCancelModelSetup.mockReturnValueOnce(drain.promise);
  fireEvent.press(view.getByTestId('tts-close'));
  expect(guard()).toBe(false); expect(options.onClose).not.toHaveBeenCalled();
  await act(async () => { drain.resolve(); });
  await waitFor(() => expect(options.onClose).toHaveBeenCalledTimes(1));
});

it('waits for setup cancellation before closing even when audio cleanup rejects first', async () => {
  const options = props();
  const view = render(<TtsPreviewSheet {...options} />);
  const drain = deferred();
  mockCancelModelSetup.mockReturnValueOnce(drain.promise);
  service.cancelAndClear.mockRejectedValueOnce(new Error('audio cleanup failed'));
  fireEvent.press(view.getByTestId('tts-close'));
  await act(async () => { await Promise.resolve(); });
  expect(mockCancelModelSetup).toHaveBeenCalledTimes(1);
  expect(options.onClose).not.toHaveBeenCalled();
  await act(async () => { drain.resolve(); });
  await waitFor(() => expect(options.onClose).toHaveBeenCalledTimes(1));
  expect(options.onCleanupFailure).toHaveBeenCalled();
});

it('cancels its setup owner when the sheet unmounts', async () => {
  const view = render(<TtsPreviewSheet {...props()} />);
  view.unmount();
  await waitFor(() => expect(mockCancelModelSetup).toHaveBeenCalledTimes(1));
});

it('reports uncertain setup cleanup and disables further speech actions', async () => {
  mockSetupState = { phase: 'downloading_model', progress: 0.1 };
  mockCancelModelSetup.mockRejectedValueOnce({ code: 'cleanup_failed' });
  const options = props(); const view = render(<TtsPreviewSheet {...options} />);
  fireEvent.press(view.getByTestId('tts-cancel-model-setup'));
  await waitFor(() => expect(options.onCleanupFailure).toHaveBeenCalled());
  expect(view.queryByTestId('tts-synthesize')).toBeNull();
  expect(view.getByTestId('tts-error')).toHaveTextContent('tts.errors.storage_failed');
});

it('localizes setup stages and failures in English and Russian', () => {
  expect(en.tts.setup.download).toContain('up to {{size}}');
  expect(ru.tts.setup.download).toContain('до {{size}}');

  expect(Object.keys(en.tts.setup.phases)).toEqual(Object.keys(ru.tts.setup.phases));
  expect(Object.keys(en.tts.setup.errors)).toEqual(Object.keys(ru.tts.setup.errors));
  for (const messages of [en.tts.setup, ru.tts.setup]) {
    expect(messages.description).toContain('{{model}}');
    expect(messages.description).toContain('{{language}}');
    expect(messages.download).toContain('{{size}}');
    expect(messages.installed).toContain('{{size}}');
    expect(messages.local).toBeTruthy();
    expect(messages.other).toBeTruthy();
    expect(messages.progress).toContain('{{percent}}');
    expect(Object.values(messages.phases).every(value => value.length > 0)).toBe(true);
    expect(Object.values(messages.errors).every(value => value.length > 0)).toBe(true);
  }
});

it('exposes the checked builtin radio state to assistive technology', async () => {
  mockSelection = { ...mockSelection, voiceModes: ['builtin'], builtinVoices: ['dave', 'jo'] };
  const view = renderSheet(props());
  expect(view.getByTestId('tts-builtin-dave').props.accessibilityState.checked).toBe(true);
  expect(view.getByTestId('tts-builtin-jo').props.accessibilityState.checked).toBe(false);
  fireEvent.press(view.getByTestId('tts-builtin-jo'));
  await waitFor(() => expect(view.getByTestId('tts-builtin-jo').props.accessibilityState.checked).toBe(true));
  expect(view.getByTestId('tts-builtin-dave').props.accessibilityState.checked).toBe(false);
});


it('exports only the closed bounded latency receipt without private stage labels or payloads', () => {
  const latency = { runKind: 'repeat_in_process' as const, stagesMs: { completion: 123, decode: 20, '/private': 3 },
    nativePrefillMs: 12, nativeGenerationMs: 100, actionToFirstPlaybackMs: 500, playToPlayingMs: 25,
    audioDurationMs: 1000, text: 'private', pcm: [1] };
  const marker = getTtsQaPlaybackMarker({ phase: 'playing', latency });
  expect(JSON.parse(marker).latency).toEqual({ runKind: 'repeat_in_process', stagesMs: { completion: 123, decode: 20 },
    nativePrefillMs: 12, nativeGenerationMs: 100, actionToFirstPlaybackMs: 500, playToPlayingMs: 25, audioDurationMs: 1000 });
  expect(marker).not.toMatch(/private|pcm|text/);
});
