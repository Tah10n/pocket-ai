import React, { useCallback, useState } from 'react';
import { Keyboard, Modal, ScrollView, type LayoutChangeEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Box } from '@/components/ui/box';
import { MaterialSymbols, type MaterialSymbolName } from '@/components/ui/MaterialSymbols';
import { Pressable } from '@/components/ui/pressable';
import {
  joinClassNames,
  ScreenActionPill,
  ScreenBadge,
  ScreenIconButton,
  ScreenModalOverlay,
  ScreenSheet,
  ScreenSurface,
  useAndroidLiquidGlassSceneRefresh,
} from '@/components/ui/ScreenShell';
import { Text } from '@/components/ui/text';
import { ModelFilterCriteria, ModelSizeRange, ModelSortField, ModelSortPreference } from '@/store/modelsStore';
import { useTheme } from '@/providers/ThemeProvider';
import { EffectPressableSurface, EffectSurface } from '@/design-system/materials/EffectSurface';
import type { AndroidBlurTargetRef } from '@/utils/androidBlur';

interface ModelsFilterProps {
  androidContentBlurTargetRef?: AndroidBlurTargetRef | null;
  availableHeight?: number;
  onTriggerRowLayout?: (event: LayoutChangeEvent) => void;
  filters: ModelFilterCriteria;
  sort: ModelSortPreference;
  onFitsInRamToggle: (enabled: boolean) => void;
  onNoTokenRequiredToggle: (enabled: boolean) => void;
  onSizeRangeToggle: (sizeRange: ModelSizeRange) => void;
  onSortChange: (sort: ModelSortPreference) => void;
  onClear: () => void;
}

type OpenPanel = 'filter' | 'sort' | null;

type TriggerButtonProps = {
  androidContentBlurTargetRef?: AndroidBlurTargetRef | null;
  testID: string;
  iconName: MaterialSymbolName;
  label: string;
  summary?: string;
  spokenSummary?: string;
  badge?: string;
  isOpen: boolean;
  onPress: () => void;
};

type OptionRowProps = {
  role?: 'checkbox' | 'radio';
  testID: string;
  label: string;
  active: boolean;
  onPress: () => void;
  trailingLabel?: string;
  spokenLabel?: string;
};

const SIZE_OPTIONS: { labelKey: string; value: ModelSizeRange }[] = [
  { labelKey: 'models.sizeRangeSmall', value: 'small' },
  { labelKey: 'models.sizeRangeMedium', value: 'medium' },
  { labelKey: 'models.sizeRangeLarge', value: 'large' },
];

const SORT_OPTIONS: { labelKey: string; field: ModelSortField }[] = [
  { labelKey: 'models.sortMostDownloaded', field: 'downloads' },
  { labelKey: 'models.sortMostPopular', field: 'likes' },
  { labelKey: 'models.sortLastModified', field: 'lastModified' },
  { labelKey: 'models.sortName', field: 'name' },
  { labelKey: 'models.sortDownloadedFirst', field: 'downloaded' },
];

function TriggerButton({
  androidContentBlurTargetRef,
  testID,
  iconName,
  label,
  summary,
  badge,
  spokenSummary = summary ?? badge,
  isOpen,
  onPress,
}: TriggerButtonProps) {
  return (
    <EffectPressableSurface
      testID={testID}
      androidBlurTargetRef={androidContentBlurTargetRef}
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={spokenSummary ? `${label}: ${spokenSummary}` : label}
      accessibilityState={{ expanded: isOpen }}
      material={{
        role: 'control',
        variant: 'floating',
        tone: isOpen ? 'primary' : 'neutral',
      }}
      shape="full"
      className="min-h-9 min-w-0 flex-1 justify-center rounded-full active:opacity-80"
    >
      <Box className="w-full flex-row items-center gap-1.5 px-2.5 py-1">
        <Box className="min-w-0 flex-1 flex-row items-center gap-2">
          <MaterialSymbols
            name={iconName}
            size="sm"
            colorRole={isOpen ? 'accent' : 'tertiary'}
          />

          <Text colorRole="primary" maxFontSizeMultiplier={1.4} className="min-w-0 flex-1 font-semibold text-sm">
            {summary ?? label}
          </Text>
        </Box>

        <Box className="flex-row items-center gap-1.5">
          {badge ? (
            <ScreenBadge tone="accent" size="micro">
              {badge}
            </ScreenBadge>
          ) : null}
          <MaterialSymbols
            name={isOpen ? 'keyboard-arrow-up' : 'keyboard-arrow-down'}
            size="sm"
            colorRole={isOpen ? 'accent' : 'tertiary'}
          />
        </Box>
      </Box>
    </EffectPressableSurface>
  );
}

function OptionRow({
  role = 'checkbox',
  testID,
  label,
  active,
  onPress,
  trailingLabel,
  spokenLabel = label,
}: OptionRowProps) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole={role}
      accessibilityLabel={spokenLabel}
      accessibilityState={{ checked: active }}
      className={joinClassNames(
        'flex-row items-center justify-between rounded-xl px-3 py-2 active:opacity-80',
      )}
    >
      <Box className="min-w-0 flex-1 flex-row items-center gap-2">
        <ScreenSurface
          material={{
            role: 'control',
            variant: active ? 'selected' : 'inline',
            tone: active ? 'primary' : 'neutral',
          }}
          shape="full"
          className="h-5 w-5 items-center justify-center"
        >
          {active ? (
            <MaterialSymbols name="check" size={12} colorRole="onAccent" />
          ) : null}
        </ScreenSurface>
        <Text colorRole="primary" className="shrink text-sm  ">{label}</Text>
      </Box>

      {trailingLabel ? (
        <Text colorRole="tertiary" className="ml-3 text-2xs font-semibold  ">
          {trailingLabel}
        </Text>
      ) : null}
    </Pressable>
  );
}

function getActiveFilterCount(filters: ModelFilterCriteria) {
  return (
    (filters.fitsInRamOnly ? 1 : 0)
    + (filters.noTokenRequiredOnly ? 1 : 0)
    + filters.sizeRanges.length
  );
}

function getSortSummary(t: (key: string) => string, sort: ModelSortPreference) {
  const activeOption = SORT_OPTIONS.find((option) => option.field === sort.field);
  if (!activeOption) {
    return '';
  }

  if (sort.field !== 'name') {
    return t(activeOption.labelKey);
  }

  return `${t(activeOption.labelKey)} ${sort.direction === 'asc' ? '↑' : '↓'}`;
}

// Below three comfortable rows, give the options their own sheet instead
// of leaving a narrow strip between the search controls and navigation.
const MIN_POPOVER_HEIGHT = 168;
const POPOVER_VERTICAL_INSET = 20;

function OptionsPanel({
  panel,
  availableHeight,
  androidContentBlurTargetRef,
  onClose,
  children,
}: Pick<ModelsFilterProps, 'availableHeight' | 'androidContentBlurTargetRef'> & {
  panel: NonNullable<OpenPanel>;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const refreshScene = useAndroidLiquidGlassSceneRefresh();
  const handleLayout = useCallback(() => refreshScene(), [refreshScene]);
  const compact = availableHeight !== undefined && availableHeight < MIN_POPOVER_HEIGHT;
  const testID = `models-${panel}-panel`;
  const options = (
    <ScrollView
      testID={`models-${panel}-scroll`}
      keyboardShouldPersistTaps="handled"
      persistentScrollbar
      style={{
        flexGrow: 0,
        maxHeight: compact || availableHeight === undefined ? undefined : availableHeight - POPOVER_VERTICAL_INSET,
      }}
    >
      {children}
    </ScrollView>
  );

  if (compact) {
    return (
      <Modal testID="models-options-modal" visible transparent animationType="fade" onRequestClose={onClose}>
        <ScreenModalOverlay>
          <Pressable className="flex-1" onPress={onClose} accessible={false} />
          <ScreenSheet testID={testID} androidBlurTargetRef={androidContentBlurTargetRef}>
            <Box className="mb-2 flex-row items-center gap-2">
              <Text colorRole="primary" className="min-w-0 flex-1 text-lg font-semibold">
                {t(panel === 'filter' ? 'models.filtersTitle' : 'models.sortTitle')}
              </Text>
              <ScreenIconButton
                testID="models-options-close"
                onPress={onClose}
                accessibilityLabel={t('common.close')}
                iconName="close"
              />
            </Box>
            {options}
          </ScreenSheet>
        </ScreenModalOverlay>
      </Modal>
    );
  }

  return (
    <EffectSurface
      testID={testID}
      androidBlurTargetRef={androidContentBlurTargetRef}
      material={{ role: 'overlay', variant: 'popover', tone: 'neutral' }}
      shape="md"
      className="mt-1.5 p-1.5"
      onLayout={handleLayout}
    >
      {options}
    </EffectSurface>
  );
}

export const ModelsFilter = ({
  availableHeight,
  androidContentBlurTargetRef,
  onTriggerRowLayout,
  filters,
  sort,
  onFitsInRamToggle,
  onNoTokenRequiredToggle,
  onSizeRangeToggle,
  onSortChange,
  onClear,
}: ModelsFilterProps) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [openPanel, setOpenPanel] = useState<OpenPanel>(null);
  const activeFilterCount = getActiveFilterCount(filters);
  const hasActiveFilters = activeFilterCount > 0;
  const sortSummary = getSortSummary(t, sort);
  const spokenSort = sort.field === 'name'
    ? t(sort.direction === 'asc' ? 'models.sortNameAscending' : 'models.sortNameDescending')
    : sortSummary;
  const closePanel = () => setOpenPanel(null);
  const togglePanel = (panel: NonNullable<OpenPanel>) => {
    Keyboard.dismiss();
    setOpenPanel((current) => current === panel ? null : panel);
  };
  return (
    <Box>
      <Box testID="models-filter-triggers" onLayout={onTriggerRowLayout} className="flex-row gap-1.5">
        <TriggerButton
          androidContentBlurTargetRef={androidContentBlurTargetRef}
          testID="models-filter-toggle"
          iconName="filter-list"
          label={t('models.filtersTitle')}
          badge={hasActiveFilters ? String(activeFilterCount) : undefined}
          isOpen={openPanel === 'filter'}
          onPress={() => togglePanel('filter')}
        />
        <TriggerButton
          androidContentBlurTargetRef={androidContentBlurTargetRef}
          testID="models-sort-toggle"
          iconName="sort"
          label={t('models.sortTitle')}
          summary={sortSummary}
          spokenSummary={spokenSort}
          isOpen={openPanel === 'sort'}
          onPress={() => togglePanel('sort')}
        />
      </Box>

      {openPanel === 'filter' ? (
        <OptionsPanel
          panel="filter"
          availableHeight={availableHeight}
          androidContentBlurTargetRef={androidContentBlurTargetRef}
          onClose={closePanel}
        >
          {hasActiveFilters ? (
            <Box className="mb-1.5 flex-row justify-end">
              <ScreenActionPill
                testID="models-filter-clear"
                onPress={onClear}
                tone="soft"
                size="sm"
              >
                <Text colorRole="accent" className="text-xs font-semibold ">{t('common.clear')}</Text>
              </ScreenActionPill>
            </Box>
          ) : null}

          <Box className="gap-1">
            <OptionRow
              testID="filter-option-fits-in-ram"
              label={t('models.fitsInRam')}
              active={filters.fitsInRamOnly}
              onPress={() => onFitsInRamToggle(!filters.fitsInRamOnly)}
            />

            <OptionRow
              testID="filter-option-no-token-required"
              label={t('models.noTokenRequired')}
              active={filters.noTokenRequiredOnly}
              onPress={() => onNoTokenRequiredToggle(!filters.noTokenRequiredOnly)}
            />

            <Box className="my-1 h-px border-t" style={{ borderColor: colors.divider }} />

            {SIZE_OPTIONS.map((option) => (
              <OptionRow
                key={option.value}
                testID={`filter-option-size-${option.value}`}
                label={t(option.labelKey)}
                active={filters.sizeRanges.includes(option.value)}
                onPress={() => onSizeRangeToggle(option.value)}
              />
            ))}
          </Box>
        </OptionsPanel>
      ) : null}

      {openPanel === 'sort' ? (
        <OptionsPanel
          panel="sort"
          availableHeight={availableHeight}
          androidContentBlurTargetRef={androidContentBlurTargetRef}
          onClose={closePanel}
        >
          <Box className="gap-1">
            {SORT_OPTIONS.map((option) => {
              const isActive = sort.field === option.field;
              const byName = option.field === 'name';
              const nextDirection = byName && (!isActive || sort.direction !== 'asc') ? 'asc' : 'desc';
              const trailingLabel = byName && isActive ? (sort.direction === 'asc' ? '↑' : '↓') : undefined;

              return (
                <OptionRow
                  key={option.field}
                  role="radio"
                  testID={`sort-option-${option.field}`}
                  label={t(option.labelKey)}
                  active={isActive}
                  trailingLabel={trailingLabel}
                  spokenLabel={isActive ? spokenSort : undefined}
                  onPress={() => {
                    onSortChange({
                      field: option.field,
                      direction: nextDirection,
                    });
                    closePanel();
                  }}
                />
              );
            })}
          </Box>
        </OptionsPanel>
      ) : null}
    </Box>
  );
};
