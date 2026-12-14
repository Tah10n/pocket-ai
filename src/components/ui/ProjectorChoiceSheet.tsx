import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ModelMetadata } from '../../types/models';
import type { ProjectorArtifact, ProjectorLifecycleStatus } from '../../types/multimodal';
import type { AndroidBlurTargetRef } from '../../utils/androidBlur';
import { formatModelFileSize } from '../../utils/modelSize';
import { resolveQuantizationLabel } from '../../services/ModelCatalogFileSelector';
import { projectorArtifactService } from '../../services/ProjectorArtifactService';
import { shouldDownloadProjectorOnSelection } from '../../utils/modelProjectors';
import { ListPickerSheet, type ListPickerSheetBadge, type ListPickerSheetItem } from './ListPickerSheet';
import type { MaterialSymbolsProps } from './MaterialSymbols';

interface ProjectorChoiceSheetProps {
  visible: boolean;
  model: ModelMetadata | null;
  downloadRequested?: boolean;
  androidContentBlurTargetRef?: AndroidBlurTargetRef | null;
  onSelectProjector: (projectorId: string) => void;
  onClose: () => void;
}

function getProjectorLifecycleBadge(
  projector: ProjectorArtifact,
  t: (key: string) => string,
): ListPickerSheetBadge {
  const presentationByStatus: Record<
    ProjectorLifecycleStatus,
    {
      labelKey: string;
      tone: ListPickerSheetBadge['tone'];
      iconName: MaterialSymbolsProps['name'];
    }
  > = {
    available: {
      labelKey: 'models.multimodal.projectorAvailable',
      tone: 'neutral',
      iconName: 'extension',
    },
    queued: {
      labelKey: 'models.multimodal.projectorQueued',
      tone: 'info',
      iconName: 'schedule',
    },
    downloading: {
      labelKey: 'models.multimodal.projectorDownloading',
      tone: 'info',
      iconName: 'download',
    },
    paused: {
      labelKey: 'models.multimodal.projectorPaused',
      tone: 'warning',
      iconName: 'pause-circle-outline',
    },
    failed: {
      labelKey: 'models.multimodal.projectorFailed',
      tone: 'error',
      iconName: 'error-outline',
    },
    downloaded: {
      labelKey: 'models.multimodal.projectorDownloaded',
      tone: 'success',
      iconName: 'check-circle',
    },
    active: {
      labelKey: 'models.multimodal.projectorActive',
      tone: 'success',
      iconName: 'visibility',
    },
  };
  const presentation = presentationByStatus[projector.lifecycleStatus];

  return {
    key: 'lifecycle',
    label: t(presentation.labelKey),
    tone: presentation.tone,
    iconName: presentation.iconName,
    testID: `projector-choice-${projector.id}-lifecycle`,
  };
}

export function ProjectorChoiceSheet({
  visible,
  model,
  downloadRequested = false,
  androidContentBlurTargetRef,
  onSelectProjector,
  onClose,
}: ProjectorChoiceSheetProps) {
  const { t, i18n } = useTranslation();
  const { items, subtitleKey } = useMemo(() => {
    if (!visible || !model) {
      return { items: [], subtitleKey: 'models.multimodal.projectorChoiceSubtitle' };
    }

    const resolution = projectorArtifactService.resolveProjectorForModel(model);
    const selectedProjectorId = resolution.selectedProjector?.id;
    const sizes = resolution.candidates.map(candidate => candidate.size);
    // No recommendation of compatibility. Only compare known download sizes.
    const smallest = sizes.length > 1 && sizes.every((size): size is number =>
      typeof size === 'number' && Number.isFinite(size) && size > 0)
      ? Math.min(...sizes)
      : null;
    const uniqueSmallest = smallest !== null && sizes.filter(size => size === smallest).length === 1;
    const choices = resolution.candidates.map<ListPickerSheetItem>((projector) => {
      const sizeLabel = formatModelFileSize(projector.size, t('models.sizeUnknown'), i18n?.language);
      const quantization = resolveQuantizationLabel(projector.fileName);
      const title = quantization ? `${quantization} · ${sizeLabel}` : sizeLabel;
      const source = projector.ownerVariantId ?? projector.repoId;
      const isSmallest = uniqueSmallest && projector.size === smallest;
      const available = projector.lifecycleStatus === 'available';
      const selected = projector.id === selectedProjectorId;
      const hintKey = selected
        ? 'models.multimodal.projectorChoiceItemSelectedAccessibilityHint'
        : downloadRequested
          ? 'models.multimodal.projectorContinueHint'
          : shouldDownloadProjectorOnSelection(model, projector)
            ? 'models.multimodal.projectorDownloadHint'
            : 'models.multimodal.projectorChoiceItemAccessibilityHint';
      return {
        key: projector.id,
        title,
        description: projector.repoId === model.id && !projector.ownerVariantId ? undefined : source,
        supportingText: projector.fileName,
        badges: !available
          ? [getProjectorLifecycleBadge(projector, t)]
          : isSmallest
            ? [{ key: 'size', label: t('models.multimodal.projectorSmallest'), tone: 'info' as const }]
            : [],
        selected,
        accessibilityLabel: t('models.multimodal.projectorChoiceItemAccessibilityLabel', {
          modelName: model.name,
          title: isSmallest && available ? `${title}, ${t('models.multimodal.projectorSmallest')}` : title,
          fileName: projector.fileName,
        }),
        accessibilityHint: t(hintKey),
        accessibilityState: { selected },
        onPress: () => {
          if (selected) {
            onClose();
          } else {
            onSelectProjector(projector.id);
          }
        },
        testID: `projector-choice-${model.id}-${projector.id}`,
      };
    });
    const subtitle = downloadRequested
      ? 'models.multimodal.projectorContinueSubtitle'
      : resolution.candidates.some(file => file.id !== selectedProjectorId && shouldDownloadProjectorOnSelection(model, file))
        ? 'models.multimodal.projectorDownloadSubtitle'
        : 'models.multimodal.projectorChoiceSubtitle';
    return { items: choices, subtitleKey: subtitle };
  }, [downloadRequested, i18n?.language, model, onClose, onSelectProjector, t, visible]);

  return (
    <ListPickerSheet
      visible={visible}
      title={t('models.multimodal.projectorChoiceTitle')}
      selectedLabel={t('resources.selected')}
      subtitle={t(subtitleKey)}
      items={items}
      onClose={onClose}
      androidContentBlurTargetRef={androidContentBlurTargetRef}
      testID="projector-choice-sheet"
      emptyState={{
        title: t('models.multimodal.projectorChoiceEmptyTitle'),
        description: t('models.multimodal.projectorChoiceEmptyDescription'),
        iconName: 'extension',
      }}
    />
  );
}
