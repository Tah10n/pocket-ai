import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ModelResourcesSection } from '../../src/components/model-details/ModelResourcesSection';
import { AppError } from '../../src/services/AppError';
import { checkAuxiliaryModel, selectAuxiliaryModel } from '../../src/services/AuxiliaryModelService';
import { getModelDownloadManager } from '../../src/services/ModelDownloadManager';
import { registry } from '../../src/services/LocalStorageRegistry';
import { ttsService } from '../../src/services/TtsService';
import type { AppSettings, AuxiliaryModelRole } from '../../src/services/SettingsStore';
import { LifecycleStatus, ModelAccessState, type ModelMetadata } from '../../src/types/models';
import { TtsError } from '../../src/types/tts';
import { bindManagedCompanion } from '../../src/utils/modelArtifacts';
import { getModelFileIdentity } from '../../src/utils/modelRoles';

jest.mock('../../src/providers/ThemeProvider', () => {
  const { resolveTheme } = jest.requireActual('../../src/design-system/themes/resolver');
  return { useTheme: () => {
    const resolvedTheme = resolveTheme('default', 'light');
    return { resolvedTheme, colors: resolvedTheme.colors };
  } };
});
jest.mock('../../src/components/ui/MaterialSymbols', () => ({ MaterialSymbols: () => null }));
jest.mock('../../src/components/model-details/ModelLoraControls', () => ({ ModelLoraControls: () => null }));

let mockSettings: Pick<AppSettings, 'auxiliaryModels' | 'showAdvancedInferenceControls' | 'autoSelectTtsModel'>;
let mockQueue: ModelMetadata[];
let mockResolvedModels: Partial<Record<AuxiliaryModelRole, ModelMetadata>>;
const mockSettingsListeners = new Set<(settings: typeof mockSettings) => void>();
const mockModelsListeners = new Set<() => void>();
jest.mock('../../src/services/SettingsStore', () => ({
  getSettings: () => ({ ...mockSettings }), subscribeSettings: (listener: (settings: typeof mockSettings) => void) => {
    mockSettingsListeners.add(listener); return () => mockSettingsListeners.delete(listener);
  },
}));
jest.mock('../../src/store/downloadStore', () => ({
  useDownloadStore: (selector: (state: { queue: ModelMetadata[] }) => unknown) => selector({ queue: mockQueue }),
}));
jest.mock('../../src/services/LocalStorageRegistry', () => ({ registry: {
  updateModel: jest.fn(), subscribeModels: (listener: () => void) => {
    mockModelsListeners.add(listener); return () => mockModelsListeners.delete(listener);
  },
} }));
jest.mock('../../src/services/ModelDownloadManager', () => ({ getModelDownloadManager: jest.fn() }));
jest.mock('../../src/services/AuxiliaryModelService', () => ({
  AuxiliaryModelError: class extends Error {
    readonly code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  },
  checkAuxiliaryModel: jest.fn(), selectAuxiliaryModel: jest.fn(),
  getAuxiliarySelection: (role: AuxiliaryModelRole) => mockResolvedModels[role],
  resolveModelForResourceEdit: (model: ModelMetadata) => model,
}));
jest.mock('../../src/services/TtsService', () => ({ ttsService: {
  checkFiles: jest.fn(), cancelAndClear: jest.fn(), start: jest.fn(),
} }));

function preparedModel(role: AuxiliaryModelRole): ModelMetadata {
  const model: ModelMetadata = {
    id: `model-${role}`, name: 'Resource model', author: 'test', size: 1000,
    downloadUrl: `https://example.test/${role}.gguf`, resolvedFileName: `${role}.gguf`,
    sha256: 'a'.repeat(64), fitsInRam: null, accessState: ModelAccessState.PUBLIC,
    isGated: false, isPrivate: false, lifecycleStatus: LifecycleStatus.DOWNLOADED,
    downloadProgress: 1, localPath: `${role}.gguf`,
    roleEvidence: [{ role, source: 'pipeline_tag', confidence: 'declared' }],
  };
  if (role !== 'tts') return model;
  const bound = bindManagedCompanion(model, { kind: 'tts_codec',
    downloadUrl: 'https://example.test/codec.gguf', sizeBytes: 100, sha256: 'b'.repeat(64) });
  return { ...bound, artifacts: bound.artifacts!.map(artifact => ({ ...artifact,
    installState: 'installed' as const, localPath: 'codec.gguf' })) };
}

function select(model: ModelMetadata, role: AuxiliaryModelRole): void {
  mockResolvedModels[role] = model;
  mockSettings = { auxiliaryModels: {
    [role]: { modelId: model.id, fileIdentity: getModelFileIdentity(model) },
  } };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSettings = { auxiliaryModels: {} };
  mockQueue = [];
  mockResolvedModels = {};
  mockSettingsListeners.clear();
  mockModelsListeners.clear();
  jest.mocked(ttsService.checkFiles).mockReset().mockResolvedValue(undefined);
  jest.mocked(ttsService.cancelAndClear).mockReset().mockResolvedValue(undefined);
  jest.mocked(checkAuxiliaryModel).mockReset().mockResolvedValue({ operation: 'load', memoryConfidence: 'low' });
});

it('checks TTS files without offering generic load checks or claiming verified speech', async () => {
  const model = preparedModel('tts');
  select(model, 'tts');
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.queryByTestId('resource-check-tts')).toBeNull();
  expect(view.queryByText('resources.checkLoad')).toBeNull();
  expect(view.getByTestId('resource-check-tts-files')).toBeEnabled();
  expect(view.getByText('resources.futureFunctions')).toBeTruthy();
  expect(view.queryByText('resources.prepareRetry')).toBeNull();
  expect(view.queryByText('resources.downloadBytes')).toBeNull();
  fireEvent.press(view.getByTestId('resource-check-tts-files'));
  await waitFor(() => expect(view.getByText('tts.filesChecked')).toBeTruthy());
  expect(view.queryByText('resources.futureFunctions')).toBeNull();
  expect(view.queryByText('resources.prepareRetry')).toBeNull();
  expect(view.getByText('common.delete')).toBeEnabled();
  expect(ttsService.checkFiles).toHaveBeenCalledTimes(1);
  expect(checkAuxiliaryModel).not.toHaveBeenCalled();
  expect(ttsService.start).not.toHaveBeenCalled();
  expect(getModelDownloadManager).not.toHaveBeenCalled();
  expect(view.queryByText(/resources.loadUnverified/)).toBeNull();
  expect(view.queryByText(/resources.loadVerified/)).toBeNull();
});

it('keeps manual codec setup reachable without putting a form under a working voice', () => {
  const model = preparedModel('tts');
  select(model, 'tts');
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.queryByLabelText('resources.url')).toBeNull();
  fireEvent.press(view.getByText('resources.changeCodec'));
  expect(view.getByLabelText('resources.url')).toBeTruthy();
  expect(view.getByText('resources.bindCodec')).toBeDisabled();
  fireEvent.press(view.getByText('resources.hideCodecForm'));
  expect(view.queryByLabelText('resources.url')).toBeNull();
});

it('keeps installation and native load status distinct in the advanced voice view', () => {
  const model = preparedModel('tts');
  select(model, 'tts');
  mockSettings = { ...mockSettings, showAdvancedInferenceControls: true };
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.getByText(/resources.loadUnverified/)).toBeTruthy();
  expect(view.getByText('resources.profileReady')).toBeTruthy();
  expect(view.getByText('resources.bindCodec')).toBeTruthy();
  expect(view.queryByText('resources.prepareRetry')).toBeNull();
});

it('clears a successful check when the selected codec changes even if the voice stays the same', async () => {
  const model = preparedModel('tts');
  select(model, 'tts');
  const view = render(<ModelResourcesSection model={model} />);
  fireEvent.press(view.getByTestId('resource-check-tts-files'));
  await waitFor(() => expect(view.getByText('tts.filesChecked')).toBeTruthy());
  const next = bindManagedCompanion(model, { kind: 'tts_codec',
    downloadUrl: 'https://example.test/second.gguf', sizeBytes: 150, sha256: 'd'.repeat(64) });
  select(next, 'tts');
  view.rerender(<ModelResourcesSection model={next} />);
  expect(view.queryByText('tts.filesChecked')).toBeNull();
  expect(view.getByText('resources.prepareRetry')).toBeEnabled();
  expect(view.getByText('resources.downloadBytes')).toBeTruthy();
  expect(view.getByText('resources.bindCodec')).toBeTruthy();
  expect(view.getByTestId('resource-check-tts-files')).toBeDisabled();
});

it('lets users retry a paused codec without offering a second download for an installed one', () => {
  const model = preparedModel('tts');
  select(model, 'tts');
  mockQueue = [{ ...model, lifecycleStatus: LifecycleStatus.PAUSED,
    artifacts: model.artifacts!.map(file => ({ ...file, installState: 'paused' })) }];
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.getByText('resources.prepareRetry')).toBeEnabled();
  expect(view.getByText('models.cancel')).toBeTruthy();
});

it.each(['unselected', 'missing codec', 'queued'] as const)('blocks TTS file checking when %s', reason => {
  const prepared = preparedModel('tts');
  const model = reason === 'missing codec' ? { ...prepared, artifacts: [] } : prepared;
  if (reason !== 'unselected') select(model, 'tts');
  if (reason === 'queued') mockQueue = [{ ...model, lifecycleStatus: LifecycleStatus.QUEUED }];
  const view = render(<ModelResourcesSection model={model} />);
  const button = view.getByTestId('resource-check-tts-files');
  expect(button).toBeDisabled();
  fireEvent.press(button);
  expect(ttsService.checkFiles).not.toHaveBeenCalled();
  expect(checkAuxiliaryModel).not.toHaveBeenCalled();
});

it('keeps a busy engine distinct from damaged voice files and allows a fresh check', async () => {
  const model = preparedModel('tts');
  select(model, 'tts');
  jest.mocked(ttsService.checkFiles).mockRejectedValueOnce(new AppError('engine_busy', 'Still generating'));
  const view = render(<ModelResourcesSection model={model} />);
  await act(async () => { fireEvent.press(view.getByTestId('resource-check-tts-files')); });
  expect(view.getByText('tts.errors.busy')).toBeTruthy();
  expect(view.queryByText('tts.errors.integrity_failed')).toBeNull();
  expect(view.queryByText('resources.prepareRetry')).toBeNull();
  expect(view.getByText('resources.profileReady')).toBeTruthy();
  await act(async () => { fireEvent.press(view.getByTestId('resource-check-tts-files')); });
  expect(view.queryByText('tts.errors.busy')).toBeNull();
  expect(view.getByText('tts.filesChecked')).toBeTruthy();
  expect(getModelDownloadManager).not.toHaveBeenCalled();
});

it('reports failed TTS file integrity without routing to a generic load check', async () => {
  const model = preparedModel('tts');
  select(model, 'tts');
  jest.mocked(ttsService.checkFiles).mockRejectedValueOnce(new TtsError('integrity_failed'));
  const view = render(<ModelResourcesSection model={model} />);
  fireEvent.press(view.getByTestId('resource-check-tts-files'));
  await waitFor(() => expect(view.getByText('tts.errors.integrity_failed')).toBeTruthy());
  expect(view.queryByText('tts.filesChecked')).toBeNull();
  expect(view.queryByText('resources.futureFunctions')).toBeNull();
  const prepareCompanion = jest.fn().mockResolvedValue(undefined);
  jest.mocked(getModelDownloadManager).mockReturnValue({ prepareCompanion } as never);
  await act(async () => { fireEvent.press(view.getByText('resources.prepareRetry')); });
  expect(prepareCompanion).toHaveBeenCalledWith(model, model.artifacts![0].id);
  expect(checkAuxiliaryModel).not.toHaveBeenCalled();
});

it.each(['embedding', 'reranker'] as const)('retains the native load check for %s', async role => {
  const model = preparedModel(role);
  select(model, role);
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.queryByText('resources.companions')).toBeNull();
  expect(view.queryByText('resources.futureFunctions')).toBeNull();
  expect(view.queryByText('resources.bindDescription')).toBeNull();
  expect(view.queryByText(/resources.sources.pipeline_tag/)).toBeNull();
  expect(view.getByText('resources.checkLoadHint')).toBeTruthy();
  expect(view.queryByTestId('resource-check-tts-files')).toBeNull();
  expect(view.getByTestId(`resource-check-${role}`)).toBeEnabled();
  fireEvent.press(view.getByTestId(`resource-check-${role}`));
  await waitFor(() => expect(view.getByText('resources.checkPassed')).toBeTruthy());
  expect(checkAuxiliaryModel).toHaveBeenCalledWith(role, { signal: expect.any(AbortSignal) });
  expect(ttsService.checkFiles).not.toHaveBeenCalled();
});

function chatModel(): ModelMetadata {
  return { ...preparedModel('tts'), id: 'org/generic', name: 'Generic',
    artifacts: [], downloadUrl: 'https://example.test/chat.gguf', resolvedFileName: 'chat.gguf',
    roleEvidence: [{ role: 'chat', source: 'model_card', confidence: 'declared' }] };
}

it('keeps chat adapter controls compact and preserves an unfinished form across folding', () => {
  const view = render(<ModelResourcesSection model={chatModel()} />);
  const toggle = view.getByRole('button', { name: 'resources.chatFiles' });
  expect(toggle.props.accessibilityState.expanded).toBe(false);
  expect(view.queryByLabelText('resources.url')).toBeNull();
  fireEvent.press(toggle);
  const url = 'https://example.test/base-Repair-LoRA.gguf';
  fireEvent.changeText(view.getByLabelText('resources.url'), url);
  fireEvent.press(toggle);
  expect(view.queryByLabelText('resources.url')).toBeNull();
  fireEvent.press(toggle);
  expect(view.getByLabelText('resources.url').props.value).toBe(url);
});

it('makes interrupted companion downloads actionable even on a compact chat card', async () => {
  const model = bindManagedCompanion(chatModel(), {
    kind: 'lora_adapter', downloadUrl: 'https://example.test/adapter.gguf', sizeBytes: 100,
  });
  mockQueue = [{ ...model, lifecycleStatus: LifecycleStatus.PAUSED,
    artifacts: model.artifacts!.map(file => ({ ...file, installState: 'paused' })) }];
  const cancelDownload = jest.fn().mockResolvedValue(undefined);
  jest.mocked(getModelDownloadManager).mockReturnValue({ cancelDownload } as never);
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.getByTestId('model-resources-toggle').props.accessibilityState.expanded).toBe(true);
  await act(async () => { fireEvent.press(view.getByText('models.cancel')); });
  expect(cancelDownload).toHaveBeenCalledWith(model.id);
});

it.each(['url', 'size', 'sha'])('keeps the focused %s input on screen when a download finishes', field => {
  const model = bindManagedCompanion(chatModel(), {
    kind: 'lora_adapter', downloadUrl: 'https://example.test/first.gguf', sizeBytes: 100,
  });
  mockQueue = [{ ...model, lifecycleStatus: LifecycleStatus.DOWNLOADING,
    artifacts: model.artifacts!.map(file => ({ ...file, installState: 'downloading' })) }];
  const view = render(<ModelResourcesSection model={model} />);
  fireEvent(view.getByLabelText(`resources.${field}`), 'focus');
  mockQueue = [];
  view.rerender(<ModelResourcesSection model={model} />);
  expect(view.getByTestId('model-resources-toggle').props.accessibilityState.expanded).toBe(true);
  expect(view.getByLabelText(`resources.${field}`)).toBeVisible();
});

it('explains each invalid field and waits for a valid direct link, byte count and optional checksum', async () => {
  const view = render(<ModelResourcesSection model={chatModel()} />);
  fireEvent.press(view.getByTestId('model-resources-toggle'));
  const type = (field: string, value: string) => fireEvent.changeText(view.getByLabelText('resources.' + field), value);
  const submit = async () => { await act(async () => { fireEvent.press(view.getByText('resources.bindLora')); }); };
  type('size', '10');
  for (const invalid of [
    'https://huggingface.co/org/demo/blob/main/adapter.gguf', 'http://example.test/file.gguf',
    'https://example.test/file-00001-of-00002.gguf', 'https://example.test/file.gguf#part',
  ]) {
    type('url', invalid);
    await submit();
    expect(view.getByText('resources.invalidUrl')).toBeTruthy();
  }
  type('url', 'https://huggingface.co/org/demo/resolve/main/adapter.gguf?download=true');
  expect(view.queryByText('resources.invalidUrl')).toBeNull();
  for (const invalid of ['0', '0.5', '1e3', '9007199254740992']) {
    type('size', invalid);
    await submit();
    expect(view.getByText('resources.invalidSize')).toBeTruthy();
  }
  type('size', '1234');
  type('sha', 'invalid');
  await submit();
  expect(view.getByText('resources.invalidSha')).toBeTruthy();
  expect(registry.updateModel).not.toHaveBeenCalled();
  type('sha', '');
  await submit();
  expect(view.queryByText('resources.invalidSha')).toBeNull();
  expect(registry.updateModel).toHaveBeenCalledWith(expect.objectContaining({
    artifacts: expect.arrayContaining([expect.objectContaining({ sizeBytes: 1234, kind: 'lora_adapter' })]),
  }));
});

it.each(['file', 'role'] as const)('clears the manual binding draft on a %s change', change => {
  const model = chatModel();
  const view = render(<ModelResourcesSection model={model} />);
  fireEvent.press(view.getByTestId('model-resources-toggle'));
  fireEvent.changeText(view.getByLabelText('resources.url'), 'https://example.test/adapter.gguf');
  fireEvent.changeText(view.getByLabelText('resources.size'), '1000');
  fireEvent.changeText(view.getByLabelText('resources.sha'), 'e'.repeat(64));
  expect(view.getByText('resources.bindLora')).toBeEnabled();
  view.rerender(<ModelResourcesSection model={{ ...model, downloadProgress: 0.8 }} />);
  expect(view.getByText('resources.bindLora')).toBeEnabled();
  const next: ModelMetadata = change === 'file'
    ? { ...model, resolvedFileName: 'other.gguf', sha256: 'c'.repeat(64) }
    : { ...model, roleEvidence: [{ role: 'tts', source: 'model_card', confidence: 'declared' }] };
  view.rerender(<ModelResourcesSection model={next} />);
  if (change === 'file') {
    expect(view.queryByLabelText('resources.url')).toBeNull();
    fireEvent.press(view.getByTestId('model-resources-toggle'));
  }
  expect(view.getByText(change === 'file' ? 'resources.bindLora' : 'resources.bindCodec')).toBeDisabled();
  for (const label of ['resources.url', 'resources.size', 'resources.sha']) {
    expect(view.getByLabelText(label).props.value).toBe('');
  }
});

it('retains both bindings for a declared mixed chat and speech model', () => {
  const model = preparedModel('tts');
  model.roleEvidence = [...model.roleEvidence!, { role: 'chat', source: 'model_card', confidence: 'declared' }];
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.getByText('resources.bindCodec')).toBeTruthy();
  expect(view.getByText('resources.bindLora')).toBeTruthy();
  expect(view.queryByText('resources.prepareRetry')).toBeNull();
  expect(view.getByTestId('resource-check-tts-files')).toBeTruthy();
});

it.each(['lora_adapter', 'speculative_draft', 'tts_codec'] as const)('only allows cleanup of an incompatible %s after a role or file change', async kind => {
  const model = bindManagedCompanion(preparedModel('embedding'), {
    kind, downloadUrl: 'https://example.test/prior.gguf', sizeBytes: 100, sha256: 'b'.repeat(64),
  });
  select(model, 'embedding');
  const removeCompanion = jest.fn().mockResolvedValue(undefined);
  jest.mocked(getModelDownloadManager).mockReturnValue({ removeCompanion } as never);
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.queryByText('resources.bindLora')).toBeNull();
  expect(view.getByText('resources.companions')).toBeTruthy();
  expect(view.queryByText('resources.prepareRetry')).toBeNull();
  expect(view.queryByText('resources.downloadBytes')).toBeNull();
  const changedFile = { ...model, sha256: 'c'.repeat(64), resolvedFileName: 'other.gguf' };
  select(changedFile, 'embedding');
  view.rerender(<ModelResourcesSection model={changedFile} />);
  expect(view.queryByText('resources.select')).toBeNull();
  expect(view.queryByText('resources.prepareRetry')).toBeNull();
  await act(async () => { fireEvent.press(view.getByText('common.delete')); });
  expect(removeCompanion).toHaveBeenCalledWith(model.id, model.artifacts![0].id);
});

it('keeps cancellation available when the queued companion no longer fits the model role', async () => {
  const model = bindManagedCompanion(preparedModel('reranker'), {
    kind: 'lora_adapter', downloadUrl: 'https://example.test/prior.gguf', sizeBytes: 100,
  });
  mockQueue = [{ ...model, lifecycleStatus: LifecycleStatus.PAUSED,
    artifacts: model.artifacts!.map(file => ({ ...file, installState: 'paused' })) }];
  const cancelDownload = jest.fn().mockResolvedValue(undefined);
  jest.mocked(getModelDownloadManager).mockReturnValue({ cancelDownload } as never);
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.queryByText('resources.prepareRetry')).toBeNull();
  await act(async () => { fireEvent.press(view.getByText('models.cancel')); });
  expect(cancelDownload).toHaveBeenCalledWith(model.id);
});

it('shows the resolved automatic TTS model as selected and allows explicit unselect', async () => {
  const model = preparedModel('tts');
  mockSettings = { auxiliaryModels: {}, autoSelectTtsModel: true };
  mockResolvedModels.tts = model;
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.getByText('resources.unselect')).toBeTruthy();
  expect(view.getByTestId('resource-check-tts-files')).toBeEnabled();
  fireEvent.press(view.getByText('resources.unselect'));
  await waitFor(() => expect(selectAuxiliaryModel).toHaveBeenCalledWith('tts', null));
  act(() => {
    mockSettings = { auxiliaryModels: {}, autoSelectTtsModel: false };
    delete mockResolvedModels.tts;
    mockSettingsListeners.forEach(listener => listener(mockSettings));
  });
  expect(view.queryByText('resources.unselect')).toBeNull();
  expect(view.getByTestId('resource-check-tts-files')).toBeDisabled();
});

it('refreshes automatic selection on registry changes and unsubscribes on unmount', () => {
  const model = preparedModel('tts');
  const view = render(<ModelResourcesSection model={model} />);
  expect(view.queryByText('resources.unselect')).toBeNull();
  act(() => {
    mockResolvedModels.tts = model;
    mockModelsListeners.forEach(listener => listener());
  });
  expect(view.getByText('resources.unselect')).toBeTruthy();
  act(() => {
    delete mockResolvedModels.tts;
    mockModelsListeners.forEach(listener => listener());
  });
  expect(view.queryByText('resources.unselect')).toBeNull();
  expect(mockModelsListeners.size).toBe(1);
  view.unmount();
  expect(mockModelsListeners.size).toBe(0);
  expect(mockSettingsListeners.size).toBe(0);
});
