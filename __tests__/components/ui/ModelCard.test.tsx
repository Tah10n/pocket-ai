import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { LifecycleStatus, ModelAccessState, type ModelMetadata } from '../../../src/types/models';
import { ModelCard } from '../../../src/components/ui/ModelCard';

const mockScreenBadge = jest.fn();
const mockT = jest.fn((key: string, options?: Record<string, unknown>) => {
  if (key === 'models.sizeWithCompanions') {
    return `${String(options?.size)} including companion files`;
  }
  if (key === 'models.variantSelectorAccessibilityLabel') {
    return `${key}:${String(options?.modelName ?? '')}:${String(options?.value ?? '')}`;
  }

  return key;
});

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
  }),
}));

jest.mock('../../../src/components/ui/box', () => {
  const mockReact = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Box: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
  };
});

jest.mock('../../../src/components/ui/text', () => {
  const mockReact = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');
  return {
    Text: ({ children, ...props }: any) => mockReact.createElement(Text, props, children),
    composeTextRole: (_role: string, className = '') => className,
  };
});

jest.mock('../../../src/components/ui/button', () => {
  const mockReact = jest.requireActual('react');
  const { Pressable, Text } = jest.requireActual('react-native');
  return {
    Button: ({ children, onPress, ...props }: any) => mockReact.createElement(Pressable, { onPress, ...props }, children),
    ButtonText: ({ children, ...props }: any) => mockReact.createElement(Text, props, children),
  };
});

jest.mock('../../../src/components/ui/ScreenShell', () => {
  const mockReact = jest.requireActual('react');
  const { Pressable, Text, View } = jest.requireActual('react-native');
  return {
    joinClassNames: (...values: (string | undefined | false)[]) => values.filter(Boolean).join(' '),
    ScreenCard: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    ScreenSurface: ({ children, ...props }: any) => mockReact.createElement(View, props, children),
    ScreenPressableSurface: ({ children, onPress, ...props }: any) =>
      mockReact.createElement(Pressable, { onPress, ...props }, children),
    ScreenActionPill: ({ children, onPress, ...props }: any) =>
      mockReact.createElement(Pressable, { onPress, ...props }, children),
    ScreenIconButton: ({ onPress, ...props }: any) =>
      mockReact.createElement(Pressable, { onPress, ...props }),
    ScreenIconTile: ({ children, iconName, ...props }: any) =>
      mockReact.createElement(View, props, children ?? mockReact.createElement(Text, null, iconName)),
    ScreenBadge: (props: any) => {
      mockScreenBadge(props);
      return mockReact.createElement(Text, props, props.children);
    },
  };
});

jest.mock('../../../src/components/ui/pressable', () => {
  const mockReact = jest.requireActual('react');
  const { Pressable } = jest.requireActual('react-native');
  return {
    Pressable: ({ children, ...props }: any) => mockReact.createElement(Pressable, props, children),
  };
});

jest.mock('../../../src/components/ui/MaterialSymbols', () => {
  const mockReact = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');
  return {
    MaterialSymbols: ({ name }: any) => mockReact.createElement(Text, null, name),
  };
});

function buildModel(accessState: ModelAccessState): ModelMetadata {
  return {
    id: 'org/model',
    name: 'Model',
    author: 'org',
    size: 1024,
    downloadUrl: 'https://huggingface.co/org/model/resolve/main/model.gguf',
    fitsInRam: true,
    accessState,
    isGated: accessState !== ModelAccessState.PUBLIC,
    isPrivate: false,
    lifecycleStatus: LifecycleStatus.AVAILABLE,
    downloadProgress: 0,
  };
}

function buildModelCardHandlers(overrides: Partial<React.ComponentProps<typeof ModelCard>> = {}) {
  return {
    onOpenDetails: jest.fn(),
    onDownload: jest.fn(),
    onConfigureToken: jest.fn(),
    onOpenModelPage: jest.fn(),
    onLoad: jest.fn(),
    onOpenSettings: jest.fn(),
    onUnload: jest.fn(),
    onDelete: jest.fn(),
    onCancel: jest.fn(),
    onChat: jest.fn(),
    ...overrides,
  };
}

describe('ModelCard', () => {
  beforeEach(() => {
    mockScreenBadge.mockClear();
    mockT.mockClear();
  });

  it('omits a trailing format marker visually and announces the full chat model name', () => {
    const name = 'SmolVLM2-256M-Video-Instruct-GGUF';
    const screen = render(
      <ModelCard model={{ ...buildModel(ModelAccessState.PUBLIC), name }} {...buildModelCardHandlers()} isActive={false} />,
    );
    expect(screen.getByText('SmolVLM2-256M-Video-Instruct').props.accessibilityLabel).toContain(name);
  });

  it('announces text chat in the title and keeps the distinct reasoning badge visible', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          name: 'DeepSeek R1',
          modelType: 'deepseek-r1',
          tags: ['reasoning'],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.text.badge')).toBeNull();
    expect(screen.getByText('DeepSeek R1').props.accessibilityLabel)
      .toBe('DeepSeek R1. models.text.capabilityLabel');
    expect(screen.getByText('models.reasoning.badge').props.accessibilityLabel)
      .toBe('models.reasoning.capabilityLabel');
  });

  it.each(['embedding', 'reranker', 'tts'] as const)('keeps downloads but omits chat claims for a declared %s model', (role) => {
    const handlers = buildModelCardHandlers();
    const model: ModelMetadata = {
      ...buildModel(ModelAccessState.PUBLIC),
      tags: ['text-generation', 'reasoning'],
      modelType: 'deepseek-r1',
      memoryFitDecision: 'fits_high_confidence',
      roleEvidence: [{ role, source: 'pipeline_tag', confidence: 'declared' }],
    };
    const screen = render(<ModelCard model={model} {...handlers} isActive={false} />);

    expect(screen.getByText(`resources.roles.${role}`)).toBeTruthy();
    expect(screen.queryByText('resources.roles.chat')).toBeNull();
    expect(screen.queryByText('models.ramFitYes')).toBeNull();
    expect(screen.queryByText('models.text.badge')).toBeNull();
    expect(screen.getByText(model.name).props.accessibilityLabel).toBeUndefined();
    expect(screen.queryByText('models.reasoning.badge')).toBeNull();
    fireEvent.press(screen.getByText('models.download'));
    expect(handlers.onDownload).toHaveBeenCalledWith(model);
  });

  it('does not promise chat or reasoning from the family name of a likely embedding model', () => {
    const handlers = buildModelCardHandlers();
    const model: ModelMetadata = {
      ...buildModel(ModelAccessState.PUBLIC),
      name: 'Qwen3-Embedding-0.6B-GGUF',
      resolvedFileName: 'Qwen3-Embedding-0.6B-Q8_0.gguf',
      tags: ['feature-extraction'],
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
    };
    const screen = render(<ModelCard model={model} {...handlers} isActive={false} />);

    expect(screen.getByText('resources.roles.embedding')).toBeTruthy();
    expect(screen.queryByText('models.text.badge')).toBeNull();
    expect(screen.queryByText('models.reasoning.badge')).toBeNull();
    // New chat actions follow the catalog filter. Existing conversations are independent.
    expect(screen.queryByText('models.load')).toBeNull();
    expect(handlers.onLoad).not.toHaveBeenCalled();
  });

  it('keeps the chat badge implicit while updating capabilities and loading when roles change', () => {
    const handlers = buildModelCardHandlers();
    const model = { ...buildModel(ModelAccessState.PUBLIC), lifecycleStatus: LifecycleStatus.DOWNLOADED };
    const card = (roleEvidence: ModelMetadata['roleEvidence']) => (
      <ModelCard model={{ ...model, roleEvidence }} {...handlers} isActive={false} />
    );
    const chat = { role: 'chat', source: 'model_card', confidence: 'declared' } as const;
    const embedding = { role: 'embedding', source: 'pipeline_tag', confidence: 'declared' } as const;
    const screen = render(card([chat]));
    expect(screen.queryByText('resources.roles.chat')).toBeNull();
    expect(screen.getByText(model.name).props.accessibilityLabel).toContain('models.text.capabilityLabel');
    expect(screen.getByText('models.load')).toBeTruthy();

    screen.rerender(card([embedding]));
    expect(screen.getByText(model.name).props.accessibilityLabel).toBeUndefined();
    expect(screen.getByText('resources.roles.embedding')).toBeTruthy();
    expect(screen.queryByText('resources.roles.chat')).toBeNull();
    expect(screen.queryByText('models.text.badge')).toBeNull();
    expect(screen.queryByText('models.load')).toBeNull();

    screen.rerender(card([embedding, chat]));
    expect(screen.getByText('resources.roles.embedding')).toBeTruthy();
    expect(screen.queryByText('resources.roles.chat')).toBeNull();
    expect(screen.queryByText('models.text.badge')).toBeNull();
    expect(screen.getByText(model.name).props.accessibilityLabel).toContain('models.text.capabilityLabel');
    expect(screen.getByText('models.load')).toBeTruthy();
  });

  it('honors a role change for the same file even when the repository declares chat', () => {
    const handlers = buildModelCardHandlers();
    const variant = { variantId: 'q4', fileName: 'model.gguf', quantizationLabel: 'Q4', size: 1024 };
    const model: ModelMetadata = {
      ...buildModel(ModelAccessState.PUBLIC),
      activeVariantId: variant.variantId,
      resolvedFileName: variant.fileName,
      variants: [variant],
      roleEvidence: [{ role: 'chat', source: 'pipeline_tag', confidence: 'declared' }],
    };
    const screen = render(<ModelCard model={model} {...handlers} isActive={false} />);
    expect(screen.queryByText('resources.roles.chat')).toBeNull();

    const speech: ModelMetadata = {
      ...model,
      variants: [{ ...variant, roleEvidence: [{ role: 'tts', source: 'model_card', confidence: 'declared' }] }],
    };
    screen.rerender(<ModelCard model={speech} {...handlers} isActive={false} />);
    expect(screen.getByText('resources.roles.tts')).toBeTruthy();
    expect(screen.queryByText('resources.roles.chat')).toBeNull();
    expect(screen.queryByText('models.text.badge')).toBeNull();
  });

  it('rechecks chat eligibility when a GGUF probe only adds a pooling head', () => {
    const handlers = buildModelCardHandlers();
    const model = { ...buildModel(ModelAccessState.PUBLIC), gguf: { architecture: 'llama' } };
    const screen = render(<ModelCard model={model} {...handlers} isActive={false} />);
    expect(screen.getByText(model.name).props.accessibilityLabel).toContain('models.text.capabilityLabel');

    const probed = { ...model, gguf: { ...model.gguf, 'llama.pooling_type': 4 } };
    screen.rerender(<ModelCard model={probed} {...handlers} isActive={false} />);
    expect(screen.getByText('resources.roles.reranker')).toBeTruthy();
    expect(screen.getByText(model.name).props.accessibilityLabel).toBeUndefined();
    expect(screen.queryByText('models.text.badge')).toBeNull();
  });

  it('rerenders when probe metadata discovers reasoning capability', () => {
    const handlers = buildModelCardHandlers();
    const createModel = (supportsThinking: boolean): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      modelType: 'custom',
      thinkingCapability: {
        detectedAt: supportsThinking ? 2 : 1,
        supportsThinking,
        canDisableThinking: true,
      },
    });
    const screen = render(<ModelCard model={createModel(false)} {...handlers} isActive={false} />);

    expect(screen.queryByText('models.reasoning.badge')).toBeNull();

    screen.rerender(<ModelCard model={createModel(true)} {...handlers} isActive={false} />);

    expect(screen.getByText('models.reasoning.badge')).toBeTruthy();
  });

  it.each([
    [LifecycleStatus.DOWNLOADED, ModelAccessState.AUTH_REQUIRED, 'models.load'],
    [LifecycleStatus.ACTIVE, ModelAccessState.ACCESS_DENIED, 'models.chat'],
  ] as const)('keeps remote access warnings off local model cards (%s)', (lifecycleStatus, accessState, action) => {
    const screen = render(
      <ModelCard {...buildModelCardHandlers()} isActive={lifecycleStatus === LifecycleStatus.ACTIVE}
        model={{ ...buildModel(accessState), lifecycleStatus, localPath: 'base.gguf', downloadProgress: 1 }} />,
    );
    expect(screen.getByText(action)).toBeTruthy();
    expect(screen.queryByText('models.requiresToken')).toBeNull();
    expect(screen.queryByText('models.accessDenied')).toBeNull();
    expect(screen.queryByText('models.setToken')).toBeNull();
  });

  it('renders a token CTA for auth-required models', () => {
    const onConfigureToken = jest.fn();
    const onOpenDetails = jest.fn();
    const screen = render(
      <ModelCard
        model={buildModel(ModelAccessState.AUTH_REQUIRED)}
        onOpenDetails={onOpenDetails}
        onDownload={jest.fn()}
        onConfigureToken={onConfigureToken}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.getByText('models.requiresToken')).toBeTruthy();
    fireEvent.press(screen.getByText('models.setToken'));
    expect(onConfigureToken).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByTestId('model-details-org/model'));
    expect(onOpenDetails).toHaveBeenCalledWith('org/model');
  });

  it('renders an open-on-hf CTA for access-denied models', () => {
    const onOpenModelPage = jest.fn();
    const screen = render(
      <ModelCard
        model={buildModel(ModelAccessState.ACCESS_DENIED)}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={onOpenModelPage}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.getByText('models.accessDenied')).toBeTruthy();
    fireEvent.press(screen.getByText('models.openOnHuggingFace'));
    expect(onOpenModelPage).toHaveBeenCalledWith('org/model');
  });

  it('rerenders visible model text when name or author changes', () => {
    const screen = render(
      <ModelCard
        model={buildModel(ModelAccessState.PUBLIC)}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.getByText('Model')).toBeTruthy();
    expect(screen.getByText('org')).toBeTruthy();

    screen.rerender(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          name: 'Updated Model',
          author: 'updated-org',
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.getByText('Updated Model')).toBeTruthy();
    expect(screen.getByText('updated-org')).toBeTruthy();
  });

  it('renders a settings CTA for downloaded models', () => {
    const onOpenSettings = jest.fn();
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          lifecycleStatus: LifecycleStatus.DOWNLOADED,
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={onOpenSettings}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    fireEvent.press(screen.getByText('models.settings'));

    expect(onOpenSettings).toHaveBeenCalledWith('org/model');
  });

  it('keeps a settings CTA for active models', () => {
    const onOpenSettings = jest.fn();
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          lifecycleStatus: LifecycleStatus.ACTIVE,
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={onOpenSettings}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive
      />,
    );

    fireEvent.press(screen.getByText('models.settings'));

    expect(onOpenSettings).toHaveBeenCalledWith('org/model');
  });

  it('renders the active badge with success tone', () => {
    render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          lifecycleStatus: LifecycleStatus.ACTIVE,
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive
      />,
    );

    expect(
      mockScreenBadge.mock.calls.some(([props]) => props.tone === 'success' && props.children === 'common.active'),
    ).toBe(true);
  });

  it('renders vision capability as informational even when its projector is not downloaded', () => {
    render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          chatModalities: ['text', 'vision'],
          artifactRole: 'primary_chat_model',
          projectorCandidates: [{
            id: 'projector-org-model-main-mmproj-model-f16.gguf',
            ownerModelId: 'org/model',
            repoId: 'org/model',
            fileName: 'mmproj-model-f16.gguf',
            downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-model-f16.gguf',
            size: 536_870_912,
            lifecycleStatus: 'available',
            matchStatus: 'matched',
          }],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(
      mockScreenBadge.mock.calls.some(([props]) => (
        props.tone === 'info'
        && props.iconName === 'visibility'
        && props.children === 'models.vision.badge'
      )),
    ).toBe(true);
  });

  it('keeps chat primary and shows both file and total sizes when an active model has an optional projector', () => {
    const handlers = buildModelCardHandlers();
    const model: ModelMetadata = {
      ...buildModel(ModelAccessState.PUBLIC),
      size: 3_800_000_000,
      lifecycleStatus: LifecycleStatus.ACTIVE,
      downloadProgress: 1,
      chatModalities: ['text', 'vision'],
      artifactRole: 'primary_chat_model',
      projectorCandidates: [{
        id: 'projector',
        ownerModelId: 'org/model',
        repoId: 'org/model',
        fileName: 'mmproj-model-f16.gguf',
        downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-model-f16.gguf',
        size: 200_000_000,
        lifecycleStatus: 'available',
        matchStatus: 'matched',
      }],
    };
    const screen = render(<ModelCard model={model} {...handlers} isActive />);

    expect(screen.getByText('common.active')).toBeTruthy();
    expect(screen.getByText('3.80 GB')).toBeTruthy();
    expect(screen.getByText('4.00 GB including companion files')).toBeTruthy();
    expect(screen.getByText('models.chat').props.colorRole).toBe('onAccent');
    const projector = screen.getByText('models.multimodal.downloadProjector');
    expect(projector.props.colorRole).toBe('softAction');
    expect(projector.props.numberOfLines).toBeUndefined();
    fireEvent.press(screen.getByLabelText('models.chat'));
    expect(handlers.onChat).toHaveBeenCalledTimes(1);
    expect(handlers.onDownload).not.toHaveBeenCalled();
    fireEvent.press(projector);
    expect(handlers.onDownload).toHaveBeenCalledWith(model);
  });

  it('renders an audio badge for native-audio primary chat models', () => {
    const audioProjector = {
      id: 'audio-projector',
      ownerModelId: 'org/model',
      repoId: 'org/model',
      fileName: 'mmproj-audio.gguf',
      downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-audio.gguf',
      size: 536_870_912,
      lifecycleStatus: 'available' as const,
      matchStatus: 'matched' as const,
    };
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          chatModalities: ['text', 'audio'],
          artifactRole: 'primary_chat_model',
          projectorCandidates: [audioProjector],
          artifacts: [{
            id: audioProjector.id,
            kind: 'multimodal_projector',
            requiredFor: ['audio'],
            remoteFileName: audioProjector.fileName,
            downloadUrl: audioProjector.downloadUrl,
            sizeBytes: audioProjector.size,
            installState: 'remote',
          }],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(
      mockScreenBadge.mock.calls.some(([props]) => (
        props.tone === 'info'
        && props.iconName === 'graphic-eq'
        && props.children === 'models.audio.badge'
      )),
    ).toBe(true);
    expect(screen.queryByText('models.vision.badge')).toBeNull();
  });

  it.each(['chat', 'embedding'] as const)('labels vision and audio inputs for the %s role', (role) => {
    const dualProjector = {
      id: 'dual-projector',
      ownerModelId: 'org/model',
      repoId: 'org/model',
      fileName: 'mmproj-vision-audio.gguf',
      downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-vision-audio.gguf',
      size: 536_870_912,
      lifecycleStatus: 'available' as const,
      matchStatus: 'matched' as const,
    };
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          chatModalities: ['text', 'vision', 'audio'],
          artifactRole: 'primary_chat_model',
          roleEvidence: [{ role, source: 'pipeline_tag', confidence: 'declared' }],
          projectorCandidates: [dualProjector],
          artifacts: [{
            id: dualProjector.id,
            kind: 'multimodal_projector',
            requiredFor: ['image', 'audio'],
            remoteFileName: dualProjector.fileName,
            downloadUrl: dualProjector.downloadUrl,
            sizeBytes: dualProjector.size,
            installState: 'remote',
          }],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    const visionBadge = screen.getByText('models.vision.badge');
    const audioBadge = screen.getByText('models.audio.badge');
    const labelKey = role === 'chat' ? 'capabilityLabel' : 'badge';
    expect(visionBadge.props.accessibilityLabel).toBe(`models.vision.${labelKey}`);
    expect(audioBadge.props.accessibilityLabel).toBe(`models.audio.${labelKey}`);
  });

  it('rerenders when discovered audio capability changes the model card badge', () => {
    const handlers = buildModelCardHandlers();
    const createModel = (audio: 'unknown' | 'supported'): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      artifactRole: 'primary_chat_model',
      inputCapabilities: {
        detectedAt: audio === 'supported' ? 2 : 1,
        declared: {
          image: 'unknown',
          audio,
          video: 'unknown',
        },
        evidence: audio === 'supported'
          ? [{ source: 'tag', value: 'audio', confidence: 'medium' }]
          : [],
      },
      projectorCandidates: audio === 'supported'
        ? [{
          id: 'audio-projector',
          ownerModelId: 'org/model',
          repoId: 'org/model',
          fileName: 'mmproj-audio-model-f16.gguf',
          downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-audio-model-f16.gguf',
          size: 1024,
          lifecycleStatus: 'available',
          matchStatus: 'matched',
        }]
        : undefined,
    });
    const screen = render(
      <ModelCard
        model={createModel('unknown')}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.audio.badge')).toBeNull();

    screen.rerender(
      <ModelCard
        model={createModel('supported')}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.getByText('models.audio.badge')).toBeTruthy();
  });

  it('does not inherit a top-level audio badge for an active text-only variant', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          chatModalities: ['text', 'audio'],
          activeVariantId: 'model.Q4_K_M.gguf',
          resolvedFileName: 'model.Q4_K_M.gguf',
          variants: [{
            variantId: 'model.Q4_K_M.gguf',
            fileName: 'model.Q4_K_M.gguf',
            quantizationLabel: 'Q4_K_M',
            size: 4_000_000_000,
            chatModalities: ['text'],
          }],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.audio.badge')).toBeNull();
  });

  it('shows only audio capability for an active audio-only variant with parent vision metadata', () => {
    const audioProjector = {
      id: 'audio-projector',
      ownerModelId: 'org/model',
      ownerVariantId: 'audio-variant',
      repoId: 'org/model',
      fileName: 'mmproj-audio.gguf',
      downloadUrl: 'https://example.com/mmproj-audio.gguf',
      size: 1,
      lifecycleStatus: 'available' as const,
      matchStatus: 'matched' as const,
    };
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          chatModalities: ['text', 'vision'],
          activeVariantId: 'audio-variant',
          resolvedFileName: 'audio.gguf',
          variants: [{
            variantId: 'audio-variant',
            fileName: 'audio.gguf',
            quantizationLabel: 'Q4_K_M',
            size: 1,
            chatModalities: ['text', 'audio'],
            projectorCandidates: [audioProjector],
          }],
          projectorCandidates: [audioProjector],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(screen.getByText('models.audio.badge')).toBeTruthy();
    expect(screen.queryByText('models.vision.badge')).toBeNull();
  });

  it('counts only the audio projector in active audio-only variant display size', () => {
    const audioProjector = {
      id: 'audio-projector',
      ownerModelId: 'org/model',
      ownerVariantId: 'audio-variant',
      repoId: 'org/model',
      fileName: 'mmproj-audio.gguf',
      downloadUrl: 'https://example.com/mmproj-audio.gguf',
      hfRevision: 'main',
      size: 200_000_000,
      lifecycleStatus: 'available' as const,
      matchStatus: 'matched' as const,
    };
    const visionProjector = {
      ...audioProjector,
      id: 'vision-projector',
      fileName: 'mmproj-vision.gguf',
      downloadUrl: 'https://example.com/mmproj-vision.gguf',
      size: 500_000_000,
      matchStatus: 'user_selected' as const,
    };
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 1_000_000_000,
          chatModalities: ['text', 'vision'],
          activeVariantId: 'audio-variant',
          resolvedFileName: 'audio.gguf',
          selectedProjectorId: visionProjector.id,
          variants: [{
            variantId: 'audio-variant',
            fileName: 'audio.gguf',
            quantizationLabel: 'Q4_K_M',
            size: 1_000_000_000,
            chatModalities: ['text', 'audio'],
            projectorCandidates: [audioProjector, visionProjector],
          }],
          projectorCandidates: [audioProjector, visionProjector],
          artifacts: [
            {
              id: audioProjector.id,
              kind: 'multimodal_projector',
              requiredFor: ['audio'],
              hfRevision: 'main',
              remoteFileName: audioProjector.fileName,
              downloadUrl: audioProjector.downloadUrl,
              sizeBytes: audioProjector.size,
              installState: 'remote',
            },
            {
              id: visionProjector.id,
              kind: 'multimodal_projector',
              requiredFor: ['image'],
              hfRevision: 'main',
              remoteFileName: visionProjector.fileName,
              downloadUrl: visionProjector.downloadUrl,
              sizeBytes: visionProjector.size,
              installState: 'remote',
            },
          ],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(screen.getByText('Q4_K_M - 1.00 GB')).toBeTruthy();
    expect(screen.getByText('1.20 GB including companion files')).toBeTruthy();
    expect(screen.getByText('models.audio.badge')).toBeTruthy();
    expect(screen.queryByText('models.vision.badge')).toBeNull();
  });

  it('includes matched projector bytes in the displayed vision model size', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 3_800_000_000,
          gguf: {
            sizeLabel: 'Q4_K_M',
          },
          chatModalities: ['text', 'vision'],
          artifactRole: 'primary_chat_model',
          projectorCandidates: [{
            id: 'projector-org-model-main-mmproj-model-f16.gguf',
            ownerModelId: 'org/model',
            repoId: 'org/model',
            fileName: 'mmproj-model-f16.gguf',
            downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-model-f16.gguf',
            size: 200_000_000,
            lifecycleStatus: 'available',
            matchStatus: 'matched',
          }],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(screen.getByText('Q4_K_M - 3.80 GB')).toBeTruthy();
    expect(screen.getByText('4.00 GB including companion files')).toBeTruthy();
    expect(screen.getByTestId('model-variant-selector-org/model').props.accessibilityLabel)
      .toContain('Q4_K_M - 3.80 GB. 4.00 GB including companion files');
  });

  it('rerenders when the selected projector id changes the displayed size', () => {
    const createVisionModel = (selectedProjectorId: string): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      size: 3_800_000_000,
      gguf: {
        sizeLabel: 'Q4_K_M',
      },
      chatModalities: ['text', 'vision'],
      artifactRole: 'primary_chat_model',
      selectedProjectorId,
      projectorCandidates: [
        {
          id: 'projector-small',
          ownerModelId: 'org/model',
          repoId: 'org/model',
          fileName: 'mmproj-small.gguf',
          downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-small.gguf',
          size: 100_000_000,
          lifecycleStatus: 'available',
          matchStatus: 'matched',
        },
        {
          id: 'projector-large',
          ownerModelId: 'org/model',
          repoId: 'org/model',
          fileName: 'mmproj-large.gguf',
          downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-large.gguf',
          size: 300_000_000,
          lifecycleStatus: 'available',
          matchStatus: 'matched',
        },
      ],
    });
    const handlers = buildModelCardHandlers();
    const screen = render(
      <ModelCard
        model={createVisionModel('projector-small')}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.getByText('3.90 GB including companion files')).toBeTruthy();

    screen.rerender(
      <ModelCard
        model={createVisionModel('projector-large')}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.queryByText('3.90 GB including companion files')).toBeNull();
    expect(screen.getByText('4.10 GB including companion files')).toBeTruthy();
    expect(screen.getByText('Q4_K_M - 3.80 GB')).toBeTruthy();
  });

  it('uses active variant projector bytes and rerenders when projector size changes', () => {
    const createVisionModel = (projectorSize: number): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      size: 3_800_000_000,
      activeVariantId: 'model.Q4_K_M.gguf',
      chatModalities: ['text', 'vision'],
      artifactRole: 'primary_chat_model',
      variants: [{
        variantId: 'model.Q4_K_M.gguf',
        fileName: 'model.Q4_K_M.gguf',
        quantizationLabel: 'Q4_K_M',
        size: 3_800_000_000,
        projectorCandidates: [{
          id: 'projector-org-model-main-mmproj-model-f16.gguf',
          ownerModelId: 'org/model',
          ownerVariantId: 'model.Q4_K_M.gguf',
          repoId: 'org/model',
          fileName: 'mmproj-model-f16.gguf',
          downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-model-f16.gguf',
          size: projectorSize,
          lifecycleStatus: 'available',
          matchStatus: 'matched',
        }],
      }],
    });

    const handlers = buildModelCardHandlers();
    const screen = render(
      <ModelCard
        model={createVisionModel(100_000_000)}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.getByText('3.90 GB including companion files')).toBeTruthy();

    screen.rerender(
      <ModelCard
        model={createVisionModel(200_000_000)}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.queryByText('3.90 GB including companion files')).toBeNull();
    expect(screen.getByText('4.00 GB including companion files')).toBeTruthy();
    expect(screen.getByText('Q4_K_M - 3.80 GB')).toBeTruthy();
  });

  it('ignores a stale selected projector id from another variant when displaying active variant size', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 3_800_000_000,
          activeVariantId: 'model.Q4_K_M.gguf',
          resolvedFileName: 'model.Q4_K_M.gguf',
          selectedProjectorId: 'projector-q8',
          chatModalities: ['text', 'vision'],
          artifactRole: 'primary_chat_model',
          variants: [
            {
              variantId: 'model.Q4_K_M.gguf',
              fileName: 'model.Q4_K_M.gguf',
              quantizationLabel: 'Q4_K_M',
              size: 3_800_000_000,
            },
            {
              variantId: 'model.Q8_0.gguf',
              fileName: 'model.Q8_0.gguf',
              quantizationLabel: 'Q8_0',
              size: 7_200_000_000,
            },
          ],
          projectorCandidates: [
            {
              id: 'projector-q4',
              ownerModelId: 'org/model',
              ownerVariantId: 'model.Q4_K_M.gguf',
              repoId: 'org/model',
              fileName: 'mmproj-q4.gguf',
              downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-q4.gguf',
              size: 200_000_000,
              lifecycleStatus: 'available',
              matchStatus: 'matched',
            },
            {
              id: 'projector-q8',
              ownerModelId: 'org/model',
              ownerVariantId: 'model.Q8_0.gguf',
              repoId: 'org/model',
              fileName: 'mmproj-q8.gguf',
              downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-q8.gguf',
              size: 500_000_000,
              lifecycleStatus: 'available',
              matchStatus: 'user_selected',
            },
          ],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(screen.getByText('4.00 GB including companion files')).toBeTruthy();
    expect(screen.queryByText('4.30 GB including companion files')).toBeNull();
    expect(screen.getByText('Q4_K_M - 3.80 GB')).toBeTruthy();
  });

  it('rerenders when only selected projector runtime progress changes', () => {
    const createVisionDownloadModel = (projectorProgress: number): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      lifecycleStatus: LifecycleStatus.DOWNLOADING,
      downloadProgress: 1,
      chatModalities: ['text', 'vision'],
      artifactRole: 'primary_chat_model',
      selectedProjectorId: 'projector-org-model-main-mmproj-model-f16.gguf',
      projectorCandidates: [{
        id: 'projector-org-model-main-mmproj-model-f16.gguf',
        ownerModelId: 'org/model',
        repoId: 'org/model',
        fileName: 'mmproj-model-f16.gguf',
        downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-model-f16.gguf',
        sha256: 'projector-sha',
        size: 200_000_000,
        localPath: '/models/mmproj-model-f16.gguf.partial',
        resumeData: 'resume-token',
        downloadProgress: projectorProgress,
        lifecycleStatus: 'downloading',
        matchStatus: 'matched',
        matchReason: 'selected projector',
      }],
    });

    const handlers = buildModelCardHandlers();
    const screen = render(
      <ModelCard
        model={createVisionDownloadModel(0.25)}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.getByText('models.multimodal.projectorDownloading')).toBeTruthy();
    expect(screen.getByText('25%')).toBeTruthy();

    screen.rerender(
      <ModelCard
        model={createVisionDownloadModel(0.5)}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.queryByText('25%')).toBeNull();
    expect(screen.getByText('50%')).toBeTruthy();
  });

  it('passes updated model resume data after a token-only rerender', () => {
    const createPausedModel = (resumeData: string): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      lifecycleStatus: LifecycleStatus.PAUSED,
      downloadProgress: 0.5,
      resumeData,
    });
    const handlers = buildModelCardHandlers();
    const screen = render(
      <ModelCard
        model={createPausedModel('resume-token-old')}
        {...handlers}
        isActive={false}
      />,
    );

    screen.rerender(
      <ModelCard
        model={createPausedModel('resume-token-new')}
        {...handlers}
        isActive={false}
      />,
    );

    fireEvent.press(screen.getByText('models.resume'));

    expect(handlers.onDownload).toHaveBeenCalledWith(expect.objectContaining({
      resumeData: 'resume-token-new',
    }));
  });

  it('passes updated projector resume data after a token-only rerender', () => {
    const createDownloadedVisionModel = (projectorResumeData: string): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      downloadProgress: 1,
      chatModalities: ['text', 'vision'],
      artifactRole: 'primary_chat_model',
      selectedProjectorId: 'projector-org-model-main-mmproj-model-f16.gguf',
      projectorCandidates: [{
        id: 'projector-org-model-main-mmproj-model-f16.gguf',
        ownerModelId: 'org/model',
        repoId: 'org/model',
        fileName: 'mmproj-model-f16.gguf',
        downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-model-f16.gguf',
        sha256: 'projector-sha',
        size: 200_000_000,
        resumeData: projectorResumeData,
        downloadProgress: 0.5,
        lifecycleStatus: 'paused',
        matchStatus: 'matched',
      }],
    });
    const handlers = buildModelCardHandlers();
    const screen = render(
      <ModelCard
        model={createDownloadedVisionModel('projector-resume-old')}
        {...handlers}
        isActive={false}
      />,
    );

    screen.rerender(
      <ModelCard
        model={createDownloadedVisionModel('projector-resume-new')}
        {...handlers}
        isActive={false}
      />,
    );

    fireEvent.press(screen.getByTestId('model-projector-resume-org/model'));

    expect(handlers.onDownload).toHaveBeenCalledWith(expect.objectContaining({
      projectorCandidates: [expect.objectContaining({
        resumeData: 'projector-resume-new',
      })],
    }));
  });

  it('rerenders when projector ownership changes active variant compatibility', () => {
    const createDownloadedVisionModel = (ownerVariantId: string): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      lifecycleStatus: LifecycleStatus.DOWNLOADED,
      downloadProgress: 1,
      activeVariantId: 'model-q4',
      resolvedFileName: 'model-q4.gguf',
      chatModalities: ['text', 'vision'],
      artifactRole: 'primary_chat_model',
      selectedProjectorId: 'projector-org-model-main-mmproj-model-f16.gguf',
      projectorCandidates: [{
        id: 'projector-org-model-main-mmproj-model-f16.gguf',
        ownerModelId: 'org/model',
        ownerVariantId,
        repoId: 'org/model',
        fileName: 'mmproj-model-f16.gguf',
        downloadUrl: 'https://huggingface.co/org/model/resolve/main/mmproj-model-f16.gguf',
        sha256: 'projector-sha',
        size: 200_000_000,
        lifecycleStatus: 'available',
        matchStatus: 'matched',
      }],
    });
    const handlers = buildModelCardHandlers();
    const screen = render(
      <ModelCard
        model={createDownloadedVisionModel('model-q4')}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.getByTestId('model-projector-download-org/model')).toBeTruthy();

    screen.rerender(
      <ModelCard
        model={createDownloadedVisionModel('model-q8')}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.queryByTestId('model-projector-download-org/model')).toBeNull();
  });

  it('does not render a vision badge for projector companion artifacts', () => {
    render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          chatModalities: ['vision'],
          artifactRole: 'projector_companion',
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(
      mockScreenBadge.mock.calls.some(([props]) => props.children === 'models.vision.badge'),
    ).toBe(false);
  });

  it('does not let multimodal readiness reconstruct vision capability without a projector path', () => {
    const handlers = buildModelCardHandlers();
    const createModel = (ready: boolean): ModelMetadata => ({
      ...buildModel(ModelAccessState.PUBLIC),
      multimodalReadiness: ready
        ? {
            modelId: 'org/model',
            variantId: 'model.Q4_K_M.gguf',
            status: 'ready',
            projectorId: 'projector-q4',
            support: ['vision'],
            checkedAt: 2,
          }
        : {
            modelId: 'org/model',
            variantId: 'model.Q4_K_M.gguf',
            status: 'text_only',
            support: [],
            checkedAt: 1,
          },
    });
    const screen = render(
      <ModelCard
        model={createModel(false)}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.vision.badge')).toBeNull();

    screen.rerender(
      <ModelCard
        model={createModel(true)}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.vision.badge')).toBeNull();
  });

  it('renders the active quantization memory badge on the model card row', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 3_800_000_000,
          fitsInRam: false,
          memoryFitDecision: 'borderline',
          gguf: {
            sizeLabel: 'Q4_K_M',
            totalBytes: 3_800_000_000,
          },
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.quantizationLabel')).toBeNull();
    expect(screen.getByText('Q4_K_M - 3.80 GB').props.numberOfLines).toBeUndefined();
    expect(screen.getByTestId('model-variant-selector-org/model').props.accessibilityValue)
      .toEqual({ text: 'models.ramBorderline' });
    expect(
      mockScreenBadge.mock.calls.some(([props]) => props.tone === 'warning' && props.children === 'models.ramBorderline'),
    ).toBe(true);
  });

  it('keeps RAM warning visible when quantization metadata is unavailable', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 3_800_000_000,
          fitsInRam: false,
          memoryFitDecision: 'likely_oom',
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.quantizationLabel')).toBeNull();
    expect(
      mockScreenBadge.mock.calls.some(([props]) => props.tone === 'error' && props.children === 'models.ramLikelyOom'),
    ).toBe(true);
  });

  it('does not render a separate quantization badge for downloaded models', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          lifecycleStatus: LifecycleStatus.DOWNLOADED,
          size: 3_800_000_000,
          gguf: {
            sizeLabel: 'Q4_K_M',
          },
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.getByText('Q4_K_M - 3.80 GB')).toBeTruthy();
    expect(screen.queryByText('models.quantizationLabel')).toBeNull();
    expect(
      mockScreenBadge.mock.calls.some(([props]) => props.tone === 'neutral' && props.children === 'Q4_K_M'),
    ).toBe(false);
  });

  it('renders a quantization and size row when GGUF metadata is complete', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 3_800_000_000,
          gguf: {
            sizeLabel: 'Q4_K_M',
          },
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.quantizationLabel')).toBeNull();
    expect(screen.getByText('Q4_K_M - 3.80 GB')).toBeTruthy();
    expect(screen.queryByText('chevron-right')).toBeNull();
  });

  it('shows file size as accessible metadata without a separate size or text badge', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 3_800_000_000,
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.queryByText('models.quantizationLabel')).toBeNull();
    expect(screen.queryByText('Q4_K_M - 3.80 GB')).toBeNull();
    expect(screen.getByText('3.80 GB').props.accessibilityLabel).toBe('models.sizeLabel 3.80 GB');
    expect(screen.getByText('org')).toBeTruthy();
    expect(screen.queryByText('models.text.badge')).toBeNull();
    expect(mockScreenBadge.mock.calls.some(([props]) => String(props.children).includes('3.80 GB'))).toBe(false);
  });

  it('shows both file sizes on a downloaded card and drops the total when an adapter is removed', () => {
    const model = {
      ...buildModel(ModelAccessState.PUBLIC), size: 144_811_552, localPath: 'base.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED, downloadProgress: 1,
    };
    const handlers = buildModelCardHandlers();
    const adapter = {
      id: 'adapter', kind: 'lora_adapter' as const, requiredFor: [], remoteFileName: 'adapter.gguf',
      localPath: 'adapter.gguf', downloadUrl: 'https://example.com/adapter.gguf',
      sizeBytes: 4_899_520, installState: 'installed' as const,
    };
    const screen = render(<ModelCard model={{ ...model, artifacts: [adapter] }} {...handlers} isActive={false} />);
    expect(screen.getByText('145 MB')).toBeTruthy();
    expect(screen.getByText('150 MB including companion files')).toBeTruthy();
    screen.rerender(<ModelCard model={model} {...handlers} isActive={false} />);
    expect(screen.getByText('145 MB')).toBeTruthy();
    expect(screen.queryByText('150 MB including companion files')).toBeNull();
  });

  it('keeps the unknown and resolving states until the size is available without quantization', () => {
    const handlers = buildModelCardHandlers();
    const model = { ...buildModel(ModelAccessState.PUBLIC), size: null };
    const card = (item: ModelMetadata) => <ModelCard model={item} {...handlers} isActive={false} />;
    const screen = render(card(model));
    expect(screen.getByText('models.sizeUnknownBadge')).toBeTruthy();
    screen.rerender(card({ ...model, sizeResolutionState: 'resolving' }));
    expect(screen.queryByText('models.sizeUnknownBadge')).toBeNull();
    expect(screen.getByText('models.sizeResolvingBadge')).toBeTruthy();
    screen.rerender(card({ ...model, size: 800_000_000 }));
    expect(screen.queryByText('models.sizeResolvingBadge')).toBeNull();
    expect(screen.getByText('800 MB')).toBeTruthy();
  });

  it('does not show a chevron when variants exist but no selector handler is wired', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 3_800_000_000,
          gguf: {
            sizeLabel: 'Q4_K_M',
          },
          variants: [
            { variantId: 'q4', fileName: 'model.Q4_K_M.gguf', quantizationLabel: 'Q4_K_M', size: 3_800_000_000 },
            { variantId: 'q6', fileName: 'model.Q6_K.gguf', quantizationLabel: 'Q6_K', size: 4_100_000_000 },
          ],
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    expect(screen.queryByText('chevron-right')).toBeNull();
    const selectorRow = screen.getByTestId('model-variant-selector-org/model');
    expect(selectorRow.props.accessibilityLabel).toBe('models.variantSelectorAccessibilityLabel:Model:Q4_K_M - 3.80 GB');
    expect(selectorRow.props.accessibilityHint).toBe('models.variantSelectorReadOnlyAccessibilityHint');
  });

  it('opens the variant selector when multiple variants are available', () => {
    const onOpenVariantSelector = jest.fn();
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: 3_800_000_000,
          resolvedFileName: 'model.Q4_K_M.gguf',
          activeVariantId: 'model.Q4_K_M.gguf',
          gguf: {
            sizeLabel: 'Q4_K_M',
          },
          variants: [
            { variantId: 'model.Q4_K_M.gguf', fileName: 'model.Q4_K_M.gguf', quantizationLabel: 'Q4_K_M', size: 3_800_000_000 },
            { variantId: 'model.Q8_0.gguf', fileName: 'model.Q8_0.gguf', quantizationLabel: 'Q8_0', size: 7_200_000_000 },
          ],
        }}
        onOpenDetails={jest.fn()}
        onDownload={jest.fn()}
        onConfigureToken={jest.fn()}
        onOpenVariantSelector={onOpenVariantSelector}
        onOpenModelPage={jest.fn()}
        onLoad={jest.fn()}
        onOpenSettings={jest.fn()}
        onUnload={jest.fn()}
        onDelete={jest.fn()}
        onCancel={jest.fn()}
        onChat={jest.fn()}
        isActive={false}
      />,
    );

    const selectorRow = screen.getByTestId('model-variant-selector-org/model');
    expect(selectorRow.props.accessibilityLabel).toBe('models.variantSelectorAccessibilityLabel:Model:Q4_K_M - 3.80 GB');
    expect(selectorRow.props.accessibilityHint).toBe('models.variantSelectorAccessibilityHint');
    expect(mockT).toHaveBeenCalledWith('models.variantSelectorAccessibilityLabel', {
      modelName: 'Model',
      value: 'Q4_K_M - 3.80 GB',
    });

    fireEvent.press(selectorRow);

    expect(screen.getByText('chevron-right')).toBeTruthy();
    expect(onOpenVariantSelector).toHaveBeenCalledWith('org/model');
  });

  it.each([
    LifecycleStatus.PAUSED,
    LifecycleStatus.FAILED,
  ])('keeps the variant selector read-only for %s models', (lifecycleStatus) => {
    const onOpenVariantSelector = jest.fn();
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          lifecycleStatus,
          size: 3_800_000_000,
          resolvedFileName: 'model.Q4_K_M.gguf',
          activeVariantId: 'model.Q4_K_M.gguf',
          gguf: {
            sizeLabel: 'Q4_K_M',
          },
          variants: [
            { variantId: 'model.Q4_K_M.gguf', fileName: 'model.Q4_K_M.gguf', quantizationLabel: 'Q4_K_M', size: 3_800_000_000 },
            { variantId: 'model.Q8_0.gguf', fileName: 'model.Q8_0.gguf', quantizationLabel: 'Q8_0', size: 7_200_000_000 },
          ],
        }}
        {...buildModelCardHandlers({ onOpenVariantSelector })}
        isActive={false}
      />,
    );

    const selectorRow = screen.getByTestId('model-variant-selector-org/model');
    expect(selectorRow.props.accessibilityHint).toBe('models.variantSelectorReadOnlyAccessibilityHint');

    fireEvent.press(selectorRow);
    expect(screen.queryByText('chevron-right')).toBeNull();
    expect(onOpenVariantSelector).not.toHaveBeenCalled();
  });

  it('keeps the variant selector available when the active variant size is unknown', () => {
    const onOpenVariantSelector = jest.fn();
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: null,
          resolvedFileName: 'model.Q4_K_M.gguf',
          activeVariantId: 'model.Q4_K_M.gguf',
          variants: [
            { variantId: 'model.Q4_K_M.gguf', fileName: 'model.Q4_K_M.gguf', quantizationLabel: 'Q4_K_M', size: null },
            { variantId: 'model.Q8_0.gguf', fileName: 'model.Q8_0.gguf', quantizationLabel: 'Q8_0', size: 7_200_000_000 },
          ],
        }}
        {...buildModelCardHandlers({ onOpenVariantSelector })}
        isActive={false}
      />,
    );

    expect(screen.getByText('Q4_K_M - models.sizeUnknown')).toBeTruthy();
    expect(screen.queryByText('models.sizeUnknownBadge')).toBeNull();

    fireEvent.press(screen.getByTestId('model-variant-selector-org/model'));
    expect(onOpenVariantSelector).toHaveBeenCalledWith('org/model');
  });

  it('shows a loading label while deferred catalog size metadata is resolving', () => {
    const screen = render(
      <ModelCard
        model={{
          ...buildModel(ModelAccessState.PUBLIC),
          size: null,
          sizeResolutionState: 'resolving',
          resolvedFileName: 'model.Q4_K_M.gguf',
          activeVariantId: 'model.Q4_K_M.gguf',
          variants: [
            { variantId: 'model.Q4_K_M.gguf', fileName: 'model.Q4_K_M.gguf', quantizationLabel: 'Q4_K_M', size: null },
          ],
        }}
        {...buildModelCardHandlers()}
        isActive={false}
      />,
    );

    expect(screen.getByText('Q4_K_M - models.sizeResolving')).toBeTruthy();
    expect(screen.queryByText('Q4_K_M - models.sizeUnknown')).toBeNull();
  });

  it('rerenders when catalog refresh changes active variant metadata without changing variant count', () => {
    const handlers = buildModelCardHandlers({ onOpenVariantSelector: jest.fn() });
    const baseModel = {
      ...buildModel(ModelAccessState.PUBLIC),
      size: 3_800_000_000,
      resolvedFileName: 'model.Q4_K_M.gguf',
      activeVariantId: 'model.Q4_K_M.gguf',
      variants: [
        { variantId: 'model.Q4_K_M.gguf', fileName: 'model.Q4_K_M.gguf', quantizationLabel: 'Q4_K_M', size: 3_800_000_000 },
        { variantId: 'model.Q8_0.gguf', fileName: 'model.Q8_0.gguf', quantizationLabel: 'Q8_0', size: 7_200_000_000 },
      ],
    } satisfies ModelMetadata;
    const screen = render(
      <ModelCard
        model={baseModel}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.getByText('Q4_K_M - 3.80 GB')).toBeTruthy();

    screen.rerender(
      <ModelCard
        model={{
          ...baseModel,
          variants: [
            { variantId: 'model.Q4_K_M.gguf', fileName: 'model.Q4_K_M.gguf', quantizationLabel: 'Q4_K_M', size: 4_100_000_000 },
            { variantId: 'model.Q8_0.gguf', fileName: 'model.Q8_0.gguf', quantizationLabel: 'Q8_0', size: 7_200_000_000 },
          ],
        }}
        {...handlers}
        isActive={false}
      />,
    );

    expect(screen.queryByText('Q4_K_M - 3.80 GB')).toBeNull();
    expect(screen.getByText('Q4_K_M - 4.10 GB')).toBeTruthy();
  });
});
