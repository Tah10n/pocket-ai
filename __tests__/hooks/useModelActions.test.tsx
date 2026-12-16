import React, { useEffect } from 'react';
import { act, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import { useModelActions } from '../../src/hooks/useModelActions';
import { EngineStatus, type EngineState, type ModelMetadata } from '../../src/types/models';

const mockStartModelDownloadFlow = jest.fn();
const mockPrepareChat = jest.fn();

jest.mock('../../src/services/ChatThreadActivationService', () => ({
  prepareChatForActiveModel: (modelId: string) => mockPrepareChat(modelId),
}));

jest.mock('../../src/utils/modelDownloadFlow', () => ({
  startModelDownloadFlow: (...args: any[]) => mockStartModelDownloadFlow(...args),
}));

function renderHookHarness(
  models: ModelMetadata[] = [],
  overrides: Partial<Parameters<typeof useModelActions>[0]> = {},
) {
  let currentValue: ReturnType<typeof useModelActions> | null = null;
  const startDownload = jest.fn();
  const openProjectorChoice = jest.fn();

  const engineState: EngineState = {
    activeModelId: undefined,
    lastError: undefined,
    loadProgress: 0,
    status: EngineStatus.IDLE,
  };

  const Harness = () => {
    const value = useModelActions({
      activeTab: 'all',
      models,
      engineState,
      loadModel: jest.fn(),
      unloadModel: jest.fn(),
      startDownload,
      cancelDownload: jest.fn(),
      openProjectorChoice,
      refreshDownloadedModels: jest.fn(),
      requestCatalogRefresh: jest.fn(),
      showError: jest.fn(),
      t: ((key: string) => key) as any,
      ...overrides,
    });

    useEffect(() => {
      currentValue = value;
    }, [value]);

    return null;
  };

  const rendered = render(<Harness />);

  return {
    getCurrentValue: () => currentValue,
    openProjectorChoice,
    startDownload,
    ...rendered,
  };
}

describe('useModelActions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('prepares only the explicitly opened active card before navigating to chat', () => {
    const showError = jest.fn();
    const { getCurrentValue } = renderHookHarness([], {
      engineState: { status: EngineStatus.READY, loadProgress: 1, activeModelId: 'org/ready-b' },
      showError,
    });
    expect(mockPrepareChat).not.toHaveBeenCalled();

    const error = new Error('busy');
    mockPrepareChat.mockImplementationOnce(() => { throw error; });
    act(() => { getCurrentValue()?.openChat(); });
    expect(mockPrepareChat).toHaveBeenCalledWith('org/ready-b');
    expect(showError).toHaveBeenCalledWith('ModelsList.openChat', error);
    expect(router.push).not.toHaveBeenCalled();

    act(() => { getCurrentValue()?.openChat(); });
    expect(router.push).toHaveBeenCalledWith('/chat');
  });

  it('passes the active variant id to the model details route', () => {
    const { getCurrentValue } = renderHookHarness();

    act(() => {
      getCurrentValue()?.openModelDetails('org/model', {
        activeVariantId: ' model.Q8_0.gguf ',
      } as ModelMetadata);
    });

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/model-details',
      params: {
        modelId: 'org/model',
        catalog: 'chat',
        variantId: 'model.Q8_0.gguf',
      },
    });
  });

  it('omits the variant route param when no active variant is available', () => {
    const { getCurrentValue } = renderHookHarness();

    act(() => {
      getCurrentValue()?.openModelDetails('org/model', {} as ModelMetadata);
    });

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/model-details',
      params: { modelId: 'org/model', catalog: 'chat' },
    });
  });

  it('omits blank active variant ids from the model details route', () => {
    const { getCurrentValue } = renderHookHarness();

    act(() => {
      getCurrentValue()?.openModelDetails('org/model', {
        activeVariantId: '   ',
      } as ModelMetadata);
    });

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/model-details',
      params: { modelId: 'org/model', catalog: 'chat' },
    });
  });

  it('passes projector-choice handling into the download flow', () => {
    const { getCurrentValue, openProjectorChoice, startDownload } = renderHookHarness();
    const model = { id: 'org/model' } as ModelMetadata;

    act(() => {
      getCurrentValue()?.handleDownload(model);
    });

    expect(mockStartModelDownloadFlow).toHaveBeenCalledWith(expect.objectContaining({
      chatOnly: true,
      model,
      startDownload,
      onProjectorChoiceRequired: openProjectorChoice,
    }));
  });
});
