import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render, renderHook, waitFor, within } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuxiliaryModelsScreen } from '../../src/ui/screens/AuxiliaryModelsScreen';
import { useFeatureModels } from '../../src/hooks/useFeatureModels';
import { useChatSearchSetup } from '../../src/hooks/useChatSearchSetup';
import * as generation from '../../src/services/ChatGenerationService';
import { documentIndexStore } from '../../src/services/DocumentIndexStore';
import { registry } from '../../src/services/LocalStorageRegistry';
import { getAuxiliarySelection, selectAuxiliaryModel } from '../../src/services/AuxiliaryModelService';
import { getRetrievalModelMetadata, VERIFIED_RETRIEVAL_PROFILES } from '../../src/services/DocumentRetrievalProfiles';
import { getSettings, resetSettings, updateSettings } from '../../src/services/SettingsStore';
import { DEFAULT_TTS_PROFILE_ID, RUSSIAN_TTS_PROFILE_ID, TTS_EXECUTION_PROFILES } from '../../src/services/TtsExecutionProfiles';
import { TtsModelSetupService, getRecommendedTtsModelMetadata } from '../../src/services/TtsModelSetupService';
import { useDownloadStore } from '../../src/store/downloadStore';
import { LifecycleStatus, type ModelMetadata } from '../../src/types/models';
import { bindManagedCompanion } from '../../src/utils/modelArtifacts';
import { getModelFileIdentity } from '../../src/utils/modelRoles';
import { resolveTheme } from '../../src/design-system/themes/resolver';

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockPause = jest.fn(async () => undefined);
const mockCancel = jest.fn(async () => undefined);
const mockNetworkType = jest.fn(() => 'wifi');
let mockCanGoBack = true;
let mockChatSetup: string | undefined;
let mockTheme = resolveTheme('default', 'light');
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ chatSetup: mockChatSetup }),
  useRouter: () => ({ back: mockBack, push: mockPush, replace: mockReplace, canGoBack: () => mockCanGoBack }),
}));
jest.mock('../../src/providers/ThemeProvider', () => ({
  useTheme: () => ({ mode: 'system', themeId: mockTheme.id, resolvedMode: mockTheme.mode,
    resolvedTheme: mockTheme, colors: mockTheme.colors }),
}));
jest.mock('../../src/services/LLMEngineService', () => ({ llmEngineService: { getState: jest.fn() } }));
jest.mock('../../src/services/NotificationService', () => ({
  notificationService: { areUserNotificationsEnabled: async () => true },
}));
jest.mock('../../src/services/ModelDownloadManager', () => ({
  getModelDownloadManager: () => ({ pauseDownload: mockPause, cancelDownload: mockCancel }),
}));
jest.mock('../../src/services/HardwareListenerService', () => ({
  hardwareListenerService: { getCurrentStatus: () => ({ networkType: mockNetworkType() }) },
}));

const voice = TTS_EXECUTION_PROFILES.find(item => item.id === DEFAULT_TTS_PROFILE_ID)!;
const embedding = getRetrievalModelMetadata(VERIFIED_RETRIEVAL_PROFILES[0]);
const reranker = getRetrievalModelMetadata(VERIFIED_RETRIEVAL_PROFILES[1]);
function installed(model: ModelMetadata): ModelMetadata {
  return { ...model, lifecycleStatus: LifecycleStatus.DOWNLOADED, localPath: model.resolvedFileName, downloadProgress: 1,
    downloadIntegrity: { kind: 'sha256', sizeBytes: model.size!, sha256: model.sha256, checkedAt: 1 } };
}
function installedVoice() {
  const model = bindManagedCompanion(installed(getRecommendedTtsModelMetadata()), {
    kind: 'tts_codec', sizeBytes: voice.codec.bytes, sha256: voice.codec.sha256,
    downloadUrl: `https://huggingface.co/${voice.codec.repository}/resolve/${voice.codec.revision}/${voice.codec.filename}`,
  });
  return { ...model, artifacts: model.artifacts?.map(item => ({ ...item, installState: 'installed' as const,
    localPath: 'codec.gguf', integrity: { kind: 'sha256' as const, sizeBytes: voice.codec.bytes,
      sha256: voice.codec.sha256, checkedAt: 1 } })) };
}
function screen(feature: 'search' | 'speech') {
  return <SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 },
  }}>
    <AuxiliaryModelsScreen feature={feature} />
  </SafeAreaProvider>;
}
describe('model settings by feature', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTheme = resolveTheme('default', 'light');
    mockCanGoBack = true;
    mockChatSetup = undefined;
    mockNetworkType.mockReturnValue('wifi');
    resetSettings();
    updateSettings({ activeModelId: 'chat/current' });
    registry.saveModels([]);
    useDownloadStore.setState({ queue: [], activeDownloadId: null, downloadOptionsByModelId: {} });
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  function mockIndexes() {
    const usage = jest.spyOn(documentIndexStore, 'getCacheUsage').mockReturnValue({ count: 4, hasData: true });
    const clearIfUnchanged = jest.fn(() => {
      usage.mockReturnValue({ count: 0, hasData: false });
      return true;
    });
    const prepare = jest.spyOn(documentIndexStore, 'prepareCacheClear').mockReturnValue({ count: 4, clearIfUnchanged });
    const busy = jest.spyOn(generation, 'hasActiveChatGenerationWork').mockReturnValue(false);
    return { usage, prepare, clearIfUnchanged, busy };
  }
  function confirmIndexes() {
    const [title, message, buttons] = jest.mocked(Alert.alert).mock.calls.slice(-1)[0];
    expect(title).toBe('featureModels.clearIndexesTitle');
    expect(message).toBe('featureModels.clearIndexesBody');
    expect(buttons?.some(button => button.style === 'cancel')).toBe(true);
    const confirm = buttons?.find(button => button.style === 'destructive')!.onPress!;
    act(() => { confirm(); });
  }

  it('only manages indexes in search settings and clears them after an explicit confirmation', () => {
    const { usage, clearIfUnchanged } = mockIndexes();
    const speech = render(screen('speech'));
    expect(speech.queryByTestId('feature-clear-indexes')).toBeNull();
    expect(usage).not.toHaveBeenCalled();
    speech.unmount();
    const view = render(screen('search'));
    expect(view.getByText('featureModels.indexesFull')).toBeTruthy();
    fireEvent.press(view.getByTestId('feature-clear-indexes'));
    expect(clearIfUnchanged).not.toHaveBeenCalled();
    confirmIndexes();
    expect(clearIfUnchanged).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('feature-clear-indexes')).toBeNull();
    expect(view.getByText('featureModels.indexesCleared')).toBeTruthy();
    expect(getSettings().activeModelId).toBe('chat/current');
  });

  it('does not clear during generation or if a confirmation outlives its screen', () => {
    const { busy, clearIfUnchanged, prepare } = mockIndexes();
    const view = render(screen('search'));
    busy.mockReturnValue(true);
    fireEvent.press(view.getByTestId('feature-clear-indexes'));
    expect(prepare).not.toHaveBeenCalled();
    expect(view.getByText('featureModels.indexesBusy')).toBeTruthy();
    busy.mockReturnValue(false);
    fireEvent.press(view.getByTestId('feature-clear-indexes'));
    busy.mockReturnValue(true);
    confirmIndexes();
    expect(clearIfUnchanged).not.toHaveBeenCalled();
    busy.mockReturnValue(false);
    fireEvent.press(view.getByTestId('feature-clear-indexes'));
    view.unmount();
    confirmIndexes();
    expect(clearIfUnchanged).not.toHaveBeenCalled();
  });

  it('refreshes a changed cache and lets the user retry partial cleanup without exposing private details', () => {
    const { clearIfUnchanged, usage, prepare } = mockIndexes();
    const view = render(screen('search'));
    prepare.mockReturnValueOnce(null);
    fireEvent.press(view.getByTestId('feature-clear-indexes'));
    expect(view.getByText('featureModels.indexesBusy')).toBeTruthy();
    fireEvent.press(view.getByTestId('feature-clear-indexes'));
    clearIfUnchanged.mockReturnValueOnce(false);
    confirmIndexes();
    expect(view.getByText('featureModels.indexesChanged')).toBeTruthy();
    fireEvent.press(view.getByTestId('feature-clear-indexes'));
    usage.mockReturnValue({ count: 0, hasData: true });
    clearIfUnchanged.mockImplementationOnce(() => { throw new Error('private document name'); });
    confirmIndexes();
    expect(view.getByText('featureModels.indexesFailed')).toBeTruthy();
    expect(JSON.stringify(view.toJSON())).not.toContain('private document name');
    expect(view.getByTestId('feature-clear-indexes')).toBeTruthy();
  });

  it.each([['default', 'light'], ['default', 'dark'], ['glass', 'light'], ['glass', 'dark']] as const)
    ('keeps the model title readable in %s %s and opens without downloads', (theme, mode) => {
      mockTheme = resolveTheme(theme, mode);
      const view = render(screen('search'));
      for (const model of [embedding, reranker]) {
        expect(StyleSheet.flatten(view.getByText(model.name).props.style)?.color).toBe(mockTheme.colors.text);
      }
      expect(view.queryByText(getRecommendedTtsModelMetadata().name)).toBeNull();
      expect(useDownloadStore.getState().queue).toEqual([]);
      expect(getSettings().auxiliaryModels).toEqual({});
      fireEvent.press(view.getByTestId('feature-models-back'));
      expect(mockBack).toHaveBeenCalled();
    });

  it('requests E5 separately and returns to the chat only after an explicit verified selection', async () => {
    const enable = jest.fn(() => true);
    const owner = renderHook(() => useChatSearchSetup('draft', true, () => true, enable));
    mockChatSetup = owner.result.current();
    const view = render(screen('search'));
    expect(view.getByText('featureModels.chatSearchIntro')).toBeTruthy();
    expect(view.getByTestId('feature-search-size-embedding')).toHaveTextContent('132 MB');
    expect(view.getByTestId('feature-search-size-reranker')).toHaveTextContent('438 MB');
    expect(view.queryByTestId('feature-enable-chat-search')).toBeNull();
    expect(useDownloadStore.getState().queue).toEqual([]);
    fireEvent.press(view.getByTestId('feature-download-embedding'));
    await waitFor(() => expect(useDownloadStore.getState().queue).toHaveLength(1));
    expect(useDownloadStore.getState().queue[0]).toMatchObject({ id: embedding.id, size: embedding.size, sha256: embedding.sha256 });
    act(() => {
      registry.saveModels([installed(embedding)]);
      useDownloadStore.setState({ queue: [] });
    });
    expect(getAuxiliarySelection('embedding')).toBeUndefined();
    expect(enable).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('feature-enable-chat-search'));
    expect(getAuxiliarySelection('embedding')?.id).toBe(embedding.id);
    expect(getAuxiliarySelection('reranker')).toBeUndefined();
    expect(enable).toHaveBeenCalledTimes(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(getSettings().activeModelId).toBe('chat/current');
  });

  it('ignores unknown setup links and refuses activation if the initiating chat is gone', () => {
    registry.saveModels([installed(embedding)]);
    mockChatSetup = 'unknown';
    const direct = render(screen('search'));
    expect(direct.queryByTestId('feature-enable-chat-search')).toBeNull();
    direct.unmount();
    const enable = jest.fn(() => true);
    const owner = renderHook(() => useChatSearchSetup('thread', true, () => true, enable));
    mockChatSetup = owner.result.current();
    const view = render(screen('search'));
    owner.unmount();
    fireEvent.press(view.getByTestId('feature-enable-chat-search'));
    expect(enable).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
    expect(getAuxiliarySelection('embedding')).toBeUndefined();
    expect(Alert.alert).toHaveBeenCalledWith('chat.retrieval.title', 'featureModels.chatChanged');
  });

  it('rechecks the stored search receipt before acting on a previously valid choice', () => {
    const ready = installed(embedding);
    registry.saveModels([ready]);
    const { result } = renderHook(() => useFeatureModels('search'));
    const option = result.current.options.find(item => item.role === 'embedding')!;
    const choose = result.current.choose;
    act(() => { registry.saveModels([{ ...ready, downloadIntegrity: undefined }]); });
    act(() => { expect(choose('embedding', option)).toBe(false); });
    expect(getAuxiliarySelection('embedding')).toBeUndefined();
  });

  it('queues only the pinned search file and preserves the active chat through selection and clear', async () => {
    const view = render(screen('search'));
    fireEvent.press(view.getByTestId('feature-download-embedding'));
    await waitFor(() => expect(useDownloadStore.getState().queue).toHaveLength(1));
    const queued = useDownloadStore.getState().queue[0];
    expect(getModelFileIdentity(queued)).toBe(getModelFileIdentity(embedding));
    expect(getAuxiliarySelection('embedding')).toBeUndefined();
    act(() => {
      registry.saveModels([installed(embedding)]);
      useDownloadStore.setState({ queue: [] });
    });
    fireEvent.press(view.getByTestId('feature-use-embedding'));
    expect(getAuxiliarySelection('embedding')?.id).toBe(embedding.id);
    expect(view.getByTestId('feature-selected-embedding')).toBeTruthy();
    fireEvent.press(view.getByTestId('feature-clear-embedding'));
    expect(getAuxiliarySelection('embedding')).toBeUndefined();
    expect(registry.getModel(embedding.id)?.localPath).toBe(embedding.resolvedFileName);
    expect(getSettings().activeModelId).toBe('chat/current');
  });

  it('resumes, pauses and cancels an existing download without changing its file or binding', () => {
    useDownloadStore.setState({ queue: [{ ...reranker, lifecycleStatus: LifecycleStatus.PAUSED, downloadProgress: 0.3 }] });
    const view = render(screen('search'));
    fireEvent.press(view.getByTestId('feature-resume'));
    expect(useDownloadStore.getState().queue[0]).toMatchObject({ lifecycleStatus: LifecycleStatus.QUEUED, id: reranker.id });
    act(() => { useDownloadStore.setState({ queue: [{ ...reranker, lifecycleStatus: LifecycleStatus.DOWNLOADING }] }); });
    fireEvent.press(view.getByTestId('feature-pause'));
    expect(mockPause).toHaveBeenCalledWith(reranker.id);
    fireEvent.press(view.getByTestId('feature-cancel'));
    expect(mockCancel).toHaveBeenCalledWith(reranker.id);
    expect(getAuxiliarySelection('reranker')).toBeUndefined();
  });

  it('lets a pinned search download replace only metadata from an older uninstalled selection', async () => {
    const old = { ...embedding, sha256: undefined, hfRevision: 'older' };
    selectAuxiliaryModel('embedding', old);
    const view = render(screen('search'));
    fireEvent.press(view.getByTestId('feature-clear-embedding'));
    fireEvent.press(view.getByTestId('feature-download-embedding'));
    await waitFor(() => expect(useDownloadStore.getState().queue).toHaveLength(1));
    expect(getModelFileIdentity(useDownloadStore.getState().queue[0])).toBe(getModelFileIdentity(embedding));
  });

  it('does not offer a mismatched integrity receipt as a ready search file', () => {
    const stale = installed(reranker);
    registry.saveModels([{ ...stale, downloadIntegrity: { ...stale.downloadIntegrity!, sha256: 'f'.repeat(64) } }]);
    const view = render(screen('search'));
    expect(view.queryByTestId('feature-use-reranker')).toBeNull();
    expect(view.getByText('featureModels.needsCheck')).toBeTruthy();
    expect(view.getByTestId(`feature-details-${stale.id}`)).toBeTruthy();
  });

  it('does not replace another file from the same repository or offer it as the pinned profile', () => {
    const other = installed({ ...embedding, sha256: '1'.repeat(64), name: 'Different weights' });
    registry.saveModels([other]);
    const view = render(screen('search'));
    expect(view.queryByTestId('feature-download-embedding')).toBeNull();
    expect(view.queryByTestId('feature-use-embedding')).toBeNull();
    expect(view.getByText('featureModels.conflict')).toBeTruthy();
    expect(useDownloadStore.getState().queue).toEqual([]);
    expect(registry.getModel(embedding.id)?.sha256).toBe(other.sha256);
  });

  it('retains separate management for unlisted downloads and an unresolved selection', () => {
    const other = installed({ ...embedding, id: 'other/embed', sha256: '2'.repeat(64), name: 'Older helper' });
    registry.saveModels([other, installed(getRecommendedTtsModelMetadata())]);
    updateSettings({ auxiliaryModels: { reranker: { modelId: 'other/old', fileIdentity: 'stale' } } });
    const view = render(screen('search'));
    expect(view.getByText(other.name)).toBeTruthy();
    expect(view.queryByText(getRecommendedTtsModelMetadata().name)).toBeNull();
    fireEvent.press(view.getByTestId('feature-details-other/embed'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/model-details', params: { modelId: other.id } });
    expect(view.getByTestId('feature-unresolved-reranker')).toBeTruthy();
    fireEvent.press(view.getByTestId('feature-clear-reranker'));
    expect(getSettings().auxiliaryModels?.reranker).toBeUndefined();
  });

  it.each(['en', 'ru'])('recommends an appropriate first voice for %s without starting a download', language => {
    const translation = jest.requireMock('react-i18next');
    translation.__setMockLanguage(language);
    translation.__setTranslationOverride('featureModels.voiceSize', 'Total · {{size}}');
    const id = language === 'ru' ? RUSSIAN_TTS_PROFILE_ID : DEFAULT_TTS_PROFILE_ID;
    try {
      const view = render(screen('speech'));
      const cards = view.getAllByTestId(/^feature-model-/u);
      expect(cards[0]).toBe(view.getByTestId(`feature-model-${id}`));
      expect(within(cards[0]).getByText('tts.setup.title')).toBeTruthy();
      expect(within(cards[0]).getByText(language === 'ru' ? 'Total · 496 МБ' : 'Total · 550 MB')).toBeTruthy();
      expect(view.getAllByText('tts.setup.title')).toHaveLength(1);
      expect(useDownloadStore.getState().queue).toEqual([]);
      view.unmount();
    } finally {
      translation.__resetTranslations();
    }
  });

  it('respects the cellular setting before either install', () => {
    mockNetworkType.mockReturnValue('cellular');
    updateSettings({ allowCellularDownloads: false });
    const start = jest.spyOn(TtsModelSetupService.prototype, 'startProfile').mockResolvedValue();
    const view = render(screen('search'));
    fireEvent.press(view.getByTestId('feature-download-embedding'));
    view.unmount();
    const speech = render(screen('speech'));
    fireEvent.press(speech.getByTestId(`feature-download-${voice.id}`));
    expect(Alert.alert).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
    expect(useDownloadStore.getState().queue).toEqual([]);
  });

  it('updates automatic selection when a voice arrives, allows clearing and restores it explicitly', () => {
    const ready = installedVoice();
    registry.saveModels([installed(embedding)]);
    const view = render(screen('speech'));
    expect(view.queryByText(embedding.name)).toBeNull();
    expect(view.getByText('featureModels.speechIntro')).toBeTruthy();
    expect(view.queryByTestId('feature-selected-tts')).toBeNull();
    act(() => { registry.saveModels([ready]); });
    expect(view.getByTestId('feature-selected-tts')).toBeTruthy();
    fireEvent.press(view.getByTestId(`feature-details-${ready.id}`));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/model-details', params: { modelId: ready.id } });
    fireEvent.press(view.getByTestId('feature-clear-tts'));
    expect(getSettings().autoSelectTtsModel).toBe(false);
    expect(view.getByText('featureModels.speechReady')).toBeTruthy();
    const actions = within(view.getByTestId(`feature-actions-${voice.id}`));
    expect(actions.getByTestId(`feature-details-${ready.id}`)).toBeTruthy();
    expect(actions.getByTestId(`feature-use-${voice.id}`)).toHaveTextContent('tts.setup.use');
    fireEvent.press(view.getByTestId(`feature-use-${voice.id}`));
    expect(getAuxiliarySelection('tts')?.id).toBe(ready.id);
    expect(getSettings().activeModelId).toBe('chat/current');
  });

  it('keeps a missing voice binding explicit until the user clears it', () => {
    updateSettings({ auxiliaryModels: { tts: { modelId: 'voice/missing', fileIdentity: 'stale' } } });
    registry.saveModels([installedVoice()]);
    const view = render(screen('speech'));
    expect(view.getByTestId('feature-unresolved-tts')).toBeTruthy();
    fireEvent.press(view.getByTestId('feature-details-voice/missing'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/model-details', params: { modelId: 'voice/missing' } });
    fireEvent.press(view.getByTestId('feature-clear-tts'));
    expect(getAuxiliarySelection('tts')).toBeUndefined();
    expect(getSettings().autoSelectTtsModel).toBe(false);
  });

  it('offers alternative voices on request and cancels a pending setup when leaving the screen', () => {
    const start = jest.spyOn(TtsModelSetupService.prototype, 'startProfile').mockResolvedValue();
    const cancel = jest.spyOn(TtsModelSetupService.prototype, 'cancel').mockResolvedValue();
    const alternate = TTS_EXECUTION_PROFILES.find(item => item.family === 'qwen3_tts')!;
    const view = render(screen('speech'));
    expect(view.queryByTestId(`feature-download-${alternate.id}`)).toBeNull();
    fireEvent.press(view.getByTestId('feature-more-voices'));
    expect(start).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId(`feature-download-${alternate.id}`));
    expect(start).toHaveBeenCalledWith(alternate.id, expect.any(Function));
    const isActive = start.mock.calls[0][1];
    expect(isActive()).toBe(true);
    view.unmount();
    expect(isActive()).toBe(false);
    expect(cancel).toHaveBeenCalled();
  });

  it('returns to settings after direct entry', () => {
    mockCanGoBack = false;
    const view = render(screen('search'));
    fireEvent.press(view.getByTestId('feature-models-back'));
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/settings');
  });

  it('does not clear a newly changed selection from a stale control', () => {
    const chosen = installed(embedding);
    registry.saveModels([chosen]);
    selectAuxiliaryModel('embedding', chosen);
    const { result } = renderHook(() => useFeatureModels('search'));
    const onClear = result.current.choose;
    const replacement = { ...chosen, id: 'backup/embed' };
    act(() => { selectAuxiliaryModel('embedding', replacement); });
    act(() => { onClear('embedding'); });
    expect(getAuxiliarySelection('embedding')?.id).toBe(replacement.id);
  });
});
