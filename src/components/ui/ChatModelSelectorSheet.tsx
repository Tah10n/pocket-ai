import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ModelMetadata } from '@/types/models';
import { resolveQuantizationLabel } from '@/services/ModelCatalogFileSelector';
import { getShortModelLabel } from '@/utils/modelLabel';
import type { AndroidBlurTargetRef } from '@/utils/androidBlur';
import { ListPickerSheet, type ListPickerSheetItem } from './ListPickerSheet';

interface ChatModelSelectorSheetProps {
  visible: boolean;
  models: ModelMetadata[];
  currentModelId: string | null;
  canSelect?: boolean;
  androidContentBlurTargetRef?: AndroidBlurTargetRef | null;
  onClose: () => void;
  onSelectModel: (modelId: string) => void;
}

export function ChatModelSelectorSheet({
  visible,
  models,
  currentModelId,
  canSelect = true,
  androidContentBlurTargetRef,
  onClose,
  onSelectModel,
}: ChatModelSelectorSheetProps) {
  const { t } = useTranslation();

  const items = useMemo<ListPickerSheetItem[]>(() => (
    models.map((model) => {
      const isSelected = model.id === currentModelId;
      const title = model.name || getShortModelLabel(model.id) || model.id;
      const author = model.author || (model.id.includes('/') ? model.id.split('/')[0] : '');
      const quantization = model.resolvedFileName && resolveQuantizationLabel(model.resolvedFileName);
      const details = [author, quantization].filter(value => value && value !== title).join(' · ');

      return {
        key: model.id,
        title,
        description: details || undefined,
        accessibilityLabel: details ? `${title}, ${details}` : title,
        selected: isSelected,
        disabled: !canSelect,
        testID: `model-option-${model.id}`,
        onPress: () => {
          onSelectModel(model.id);
        },
      };
    })
  ), [canSelect, currentModelId, models, onSelectModel]);

  return (
    <ListPickerSheet
      visible={visible}
      onClose={onClose}
      title={t('chat.modelSelector.title')}
      subtitle={t('chat.modelSelector.subtitle')}
      androidContentBlurTargetRef={androidContentBlurTargetRef}
      items={items}
      emptyState={models.length === 0
        ? {
          title: t('chat.modelSelector.emptyTitle'),
          description: t('chat.modelSelector.emptyDescription'),
          iconName: 'memory',
          testID: 'model-selector-empty',
        }
        : undefined}
      testID="chat-model-selector-sheet"
    />
  );
}
