import React from 'react';
import { render } from '@testing-library/react-native';
import { ProjectorChoiceSheet } from '../../../src/components/ui/ProjectorChoiceSheet';
import { LifecycleStatus, ModelAccessState, type ModelMetadata } from '../../../src/types/models';
import type { ProjectorArtifact } from '../../../src/types/multimodal';

let mockLastListPickerProps: any = null;
const mockT = jest.fn((key: string) => key);

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
  }),
}));

jest.mock('../../../src/components/ui/ListPickerSheet', () => ({
  ListPickerSheet: (props: any) => {
    mockLastListPickerProps = props;
    return null;
  },
}));

function buildProjector(overrides: Partial<ProjectorArtifact> = {}): ProjectorArtifact {
  const repoId = overrides.repoId ?? 'org/model';
  const fileName = overrides.fileName ?? 'mmproj-a.gguf';
  const hfRevision = overrides.hfRevision ?? 'main';
  return {
    id: 'projector-org-model-main-mmproj-a.gguf',
    ownerModelId: 'org/model',
    repoId,
    fileName,
    downloadUrl: `https://huggingface.co/${repoId}/resolve/${hfRevision}/${fileName}`,
    size: 512_000_000,
    lifecycleStatus: 'available',
    matchStatus: 'ambiguous',
    ...overrides,
  };
}

function buildModel(): ModelMetadata {
  return {
    id: 'org/model',
    name: 'Model',
    author: 'org',
    size: 4_000_000_000,
    downloadUrl: 'https://huggingface.co/org/model/resolve/main/model.gguf',
    resolvedFileName: 'model.gguf',
    fitsInRam: true,
    accessState: ModelAccessState.PUBLIC,
    isGated: false,
    isPrivate: false,
    lifecycleStatus: LifecycleStatus.AVAILABLE,
    downloadProgress: 0,
    activeVariantId: 'model.gguf',
    chatModalities: ['text', 'vision'],
    projectorCandidates: [
      buildProjector(),
      buildProjector({
        id: 'projector-org-model-main-mmproj-b.gguf',
        fileName: 'mmproj-b.gguf',
        size: 256_000_000,
      }),
    ],
  };
}

describe('ProjectorChoiceSheet', () => {
  beforeEach(() => {
    mockLastListPickerProps = null;
    mockT.mockClear();
  });

  it('renders compatible projector choices and persists a selection through the callback', () => {
    const onSelectProjector = jest.fn();
    const onClose = jest.fn();

    render(
      <ProjectorChoiceSheet
        visible
        model={buildModel()}
        onSelectProjector={onSelectProjector}
        onClose={onClose}
      />,
    );

    const [firstItem, secondItem] = mockLastListPickerProps.items;

    expect(mockLastListPickerProps.title).toBe('models.multimodal.projectorChoiceTitle');
    expect(mockLastListPickerProps.testID).toBe('projector-choice-sheet');
    expect(mockLastListPickerProps.selectedLabel).toBe('resources.selected');
    expect(firstItem.title).toBe('512 MB');
    expect(secondItem.title).toBe('256 MB');
    expect(firstItem.badges).toEqual([]);
    expect(secondItem.badges).toEqual([
      expect.objectContaining({ key: 'size', label: 'models.multimodal.projectorSmallest' }),
    ]);
    expect(firstItem.accessibilityLabel).toBe('models.multimodal.projectorChoiceItemAccessibilityLabel');
    expect(mockT).toHaveBeenCalledWith('models.multimodal.projectorChoiceItemAccessibilityLabel', {
      modelName: 'Model',
      title: '512 MB',
      fileName: 'mmproj-a.gguf',
    });

    firstItem.onPress();
    expect(onSelectProjector).toHaveBeenCalledWith('projector-org-model-main-mmproj-a.gguf');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps precision and size ahead of long filenames and skips comparisons with unknown sizes', () => {
    const model = buildModel();
    const name = 'mmproj-SmolVLM2-256M-Video-Instruct-Q8_0.gguf';
    model.projectorCandidates = [
      buildProjector({ fileName: name, size: 103_769_856 }),
      buildProjector({ id: 'other', fileName: 'mmproj-SmolVLM2-256M-Video-Instruct-BF16.gguf', size: null }),
    ];
    render(<ProjectorChoiceSheet visible model={model} onSelectProjector={jest.fn()} onClose={jest.fn()} />);
    const item = mockLastListPickerProps.items.find((value: { supportingText?: string }) => value.supportingText === name);
    expect(item).toMatchObject({ title: 'Q8_0 · 104 MB', badges: [] });
  });

  it('marks an automatic filename match as selected until the user chooses another file', () => {
    const model = buildModel();
    model.resolvedFileName = 'sparrow-Q4_K_M.gguf';
    model.activeVariantId = model.resolvedFileName;
    model.projectorCandidates = [
      buildProjector({ fileName: 'mmproj-sparrow-F16.gguf' }),
      buildProjector({ id: 'alternative', fileName: 'mmproj-other-F16.gguf' }),
    ];
    const onSelectProjector = jest.fn();
    const onClose = jest.fn();
    render(<ProjectorChoiceSheet visible model={model} onSelectProjector={onSelectProjector} onClose={onClose} />);
    const selected = mockLastListPickerProps.items.filter((item: { selected: boolean }) => item.selected);
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({
      supportingText: 'mmproj-sparrow-F16.gguf',
      accessibilityState: { selected: true },
    });
    selected[0].onPress();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelectProjector).not.toHaveBeenCalled();
  });

  it('distinguishes selection, continuing a download and downloading a missing add-on', () => {
    const model = buildModel();
    const props = { visible: true, model, onSelectProjector: jest.fn(), onClose: jest.fn() };
    const view = render(<ProjectorChoiceSheet {...props} />);
    expect(mockLastListPickerProps.subtitle).toBe('models.multimodal.projectorChoiceSubtitle');
    expect(mockLastListPickerProps.items[0].accessibilityHint).toBe('models.multimodal.projectorChoiceItemAccessibilityHint');
    view.rerender(<ProjectorChoiceSheet {...props} downloadRequested />);
    expect(mockLastListPickerProps.subtitle).toBe('models.multimodal.projectorContinueSubtitle');
    expect(mockLastListPickerProps.items[0].accessibilityHint).toBe('models.multimodal.projectorContinueHint');
    const installed = {
      ...model, lifecycleStatus: LifecycleStatus.DOWNLOADED,
      projectorCandidates: [
        buildProjector({ lifecycleStatus: 'downloaded', localPath: 'mmproj-a.gguf' }),
        buildProjector({ id: 'alternative', fileName: 'mmproj-b.gguf' }),
      ],
    };
    view.rerender(<ProjectorChoiceSheet {...props} model={installed} />);
    expect(mockLastListPickerProps.subtitle).toBe('models.multimodal.projectorDownloadSubtitle');
    expect(mockLastListPickerProps.items[0].accessibilityHint).toBe('models.multimodal.projectorChoiceItemAccessibilityHint');
    expect(mockLastListPickerProps.items[1].accessibilityHint).toBe('models.multimodal.projectorDownloadHint');
  });

  it('closes without selecting when the current projector is reselected', () => {
    const model = buildModel();
    model.selectedProjectorId = 'projector-org-model-main-mmproj-b.gguf';
    model.projectorCandidates = model.projectorCandidates?.map((projector) => (
      projector.id === model.selectedProjectorId
        ? { ...projector, matchStatus: 'user_selected' }
        : projector
    ));
    const onSelectProjector = jest.fn();
    const onClose = jest.fn();

    render(
      <ProjectorChoiceSheet
        visible
        model={model}
        onSelectProjector={onSelectProjector}
        onClose={onClose}
      />,
    );

    const selectedItem = mockLastListPickerProps.items[1];
    expect(selectedItem.selected).toBe(true);

    selectedItem.onPress();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelectProjector).not.toHaveBeenCalled();
  });

  it('marks a projector selected when selection is stored only on the active variant', () => {
    const model = buildModel();
    const variantProjectors = model.projectorCandidates!.map((projector) => ({ ...projector }));
    model.projectorCandidates = undefined;
    model.selectedProjectorId = undefined;
    model.activeVariantId = 'audio-variant';
    model.resolvedFileName = 'model-audio.gguf';
    model.chatModalities = ['text', 'vision'];
    model.variants = [{
      variantId: 'audio-variant',
      fileName: 'model-audio.gguf',
      quantizationLabel: 'Q4_K_M',
      size: model.size,
      chatModalities: ['text', 'vision'],
      projectorCandidates: variantProjectors,
      selectedProjectorId: variantProjectors[1].id,
    }];
    const onSelectProjector = jest.fn();
    const onClose = jest.fn();

    render(
      <ProjectorChoiceSheet
        visible
        model={model}
        onSelectProjector={onSelectProjector}
        onClose={onClose}
      />,
    );

    expect(mockLastListPickerProps.items[1]).toEqual(expect.objectContaining({
      key: variantProjectors[1].id,
      selected: true,
      accessibilityState: { selected: true },
    }));

    mockLastListPickerProps.items[1].onPress();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelectProjector).not.toHaveBeenCalled();
  });

  it('prefers the active variant selection over a stale user-selected marker', () => {
    const model = buildModel();
    const variantProjectors = model.projectorCandidates!.map((projector, index) => ({
      ...projector,
      matchStatus: index === 0 ? 'user_selected' as const : 'matched' as const,
    }));
    model.projectorCandidates = undefined;
    model.selectedProjectorId = undefined;
    model.activeVariantId = 'audio-variant';
    model.resolvedFileName = 'model-audio.gguf';
    model.variants = [{
      variantId: 'audio-variant',
      fileName: 'model-audio.gguf',
      quantizationLabel: 'Q4_K_M',
      size: model.size,
      chatModalities: ['text', 'vision'],
      projectorCandidates: variantProjectors,
      selectedProjectorId: variantProjectors[1].id,
    }];

    render(
      <ProjectorChoiceSheet
        visible
        model={model}
        onSelectProjector={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(mockLastListPickerProps.items[0].selected).toBe(false);
    expect(mockLastListPickerProps.items[1].selected).toBe(true);
  });

  it('does not build picker rows while hidden', () => {
    render(
      <ProjectorChoiceSheet
        visible={false}
        model={buildModel()}
        onSelectProjector={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(mockLastListPickerProps.items).toEqual([]);
  });
});
