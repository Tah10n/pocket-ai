import React, { useEffect, useState } from 'react';
import { StyleSheet, useWindowDimensions, type ScrollView as NativeScrollView } from 'react-native';
import { KeyboardAwareModal, useKeyboardViewportMode } from './ModalKeyboardBoundary';
import Slider from '@react-native-community/slider';
import { formatDisplayDecimal, formatMebibytes } from '@/utils/displayNumbers';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { Pressable } from '@/components/ui/pressable';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { ScrollView } from '@/components/ui/scroll-view';
import {
  joinClassNames,
  ScreenBadge,
  ScreenCard,
  ScreenIconButton,
  ScreenInlineInput,
  ScreenModalOverlay,
  ScreenSegmentedControl,
  ScreenSheet,
  ScreenStack,
} from '@/components/ui/ScreenShell';
import { Text } from '@/components/ui/text';
import { AdvancedGenerationControls } from './AdvancedGenerationControls';
import { AdvancedLoadControls } from './AdvancedLoadControls';
import { GenerationRuntimeDiagnostics } from './GenerationRuntimeDiagnostics';
import type { EngineDiagnostics } from '@/types/models';
import type { AndroidBlurTargetRef } from '@/utils/androidBlur';
import { getNativeSafeAreaInset } from '@/utils/safeArea';
import { motionTokens, screenLayoutMetrics, screenLayoutTokens } from '@/utils/themeTokens';
import {
  GenerationParameters,
  ModelLoadParameters,
  ModelLoadProfileField,
  UNKNOWN_MODEL_GPU_LAYERS_CEILING,
} from '../../services/SettingsStore';
import type { AutotuneResult } from '../../services/InferenceAutotuneStore';
import type { AutotuneProgressSnapshot } from '../../services/InferenceAutotuneService';
import type { AndroidGpuInfoSnapshot } from '../../services/GpuInfoService';
import { getAndroidGpuInfo } from '../../services/GpuInfoService';
import { useTheme } from '../../providers/ThemeProvider';
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  MAX_CONTEXT_WINDOW_TOKENS,
  MIN_CONTEXT_WINDOW_TOKENS,
} from '../../utils/contextWindow';

interface ModelParametersSheetProps {
  visible: boolean;
  modelId: string | null;
  modelLabel: string;
  androidContentBlurTargetRef?: AndroidBlurTargetRef | null;
  params: GenerationParameters;
  defaultParams: GenerationParameters;
  supportsReasoning?: boolean;
  requiresReasoning?: boolean;
  contextWindowCeiling?: number;
  gpuLayersCeiling?: number;
  isSafeModeActive?: boolean;
  loadParamsDraft: ModelLoadParameters;
  defaultLoadParams: ModelLoadParameters;
  recommendedGpuLayers: number;
  isGpuBackendAvailable?: boolean | null;
  isNpuBackendAvailable?: boolean | null;
  isBackendDiscoveryUnavailable?: boolean | null;
  didSaveLoadProfile?: boolean;
  showThinkingCapabilityRetry?: boolean;
  canRetryThinkingCapabilityDetection?: boolean;
  isRetryingThinkingCapabilityDetection?: boolean;
  applyAction: 'reload' | 'save';
  applyButtonLabel: string;
  canApplyReload: boolean;
  isApplyingReload: boolean;
  showApplyReload: boolean;
  mtpSupported?: boolean;
  mtpArtifactReady?: boolean;
  mtpEnabled?: boolean;
  mtpHasPendingChange?: boolean;
  loadedContextSize?: number | null;
  loadedGpuLayers?: number | null;
  engineDiagnostics?: EngineDiagnostics | null;
  showAdvancedInferenceControls?: boolean;
  canRunAutotune?: boolean;
  isAutotuneRunning?: boolean;
  autotuneResult?: AutotuneResult | null;
  autotuneProgress?: AutotuneProgressSnapshot | null;
  onRunAutotune?: () => void;
  onCancelAutotune?: () => void;
  onRetryThinkingCapabilityDetection?: () => void;
  onClose: () => void;
  onChangeParams: (partial: Partial<GenerationParameters>) => void;
  onChangeLoadParams: (partial: Partial<ModelLoadParameters>) => void;
  onChangeMtpEnabled?: (enabled: boolean) => void;
  onResetParamField: (field: keyof GenerationParameters) => void;
  onResetLoadField: (field: ModelLoadProfileField) => void;
  onReset: () => void;
  onApplyReload: () => void;
  onPrefill?: () => void;
  onInspectTokens?: () => void;
  diagnosticBusy?: boolean;
  onCancelDiagnostics?: () => void;
  generationScopeKey?: string;
  hasSpeculativeDraft?: boolean;
  supportsMoe?: boolean;
}

interface SliderRowProps {
  label: string;
  description: string;
  valueLabel: string;
  minLabel: string;
  maxLabel: string;
  minimumValue: number;
  maximumValue: number;
  step: number;
  value: number;
  onValueChange: (value: number) => void;
  onReset?: () => void;
  isResetDisabled?: boolean;
  variant?: 'standalone' | 'embedded';
  disabled?: boolean;
}

interface ParameterControlCardProps {
  label: string;
  description: string;
  badge?: React.ReactNode;
  resetAction?: React.ReactNode;
  children: React.ReactNode;
  variant?: 'standalone' | 'embedded';
  disabled?: boolean;
  helperText?: string;
}

const accentEyebrowClassName = 'text-xs font-semibold uppercase tracking-wider';
const cardTitleClassName = 'text-base font-semibold';
const cardDescriptionClassName = 'text-sm leading-5';
const modelParametersSheetFooterFallbackHeightByKind = {
  apply: 104,
  saveConfirmation: 88,
} as const;
const safeAutotuneFailureCategories = new Set([
  'attempt_limit',
  'backend_unavailable',
  'cancelled',
  'invalid_configuration',
  'known_oom_upper_bound',
  'model_incompatible',
  'native_error',
  'out_of_memory',
]);

const modelParametersSheetFixedHeaderFallbackHeight = 76;
const modelParametersSheetButtonHitSlopBySize = {
  xs: { top: 6, right: 6, bottom: 6, left: 6 },
  sm: { top: 4, right: 4, bottom: 4, left: 4 },
  md: { top: 2, right: 2, bottom: 2, left: 2 },
  lg: undefined,
} as const;

function ModelParametersSheetButton({
  size = 'md',
  hitSlop,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      size={size}
      hitSlop={hitSlop ?? modelParametersSheetButtonHitSlopBySize[size]}
      {...props}
    />
  );
}

function ModelParametersSheetStatusFooter({
  testID,
  titleTone,
  title,
  description,
  descriptionNumberOfLines,
  action,
  onMeasuredHeight,
}: {
  testID: string;
  titleTone: 'accent' | 'success';
  title: string;
  description: string;
  descriptionNumberOfLines?: number;
  action?: React.ReactNode;
  onMeasuredHeight: (height: number) => void;
}) {
  const { colors } = useTheme();

  return (
    <Box
      testID={testID}
      className="mt-2 border-t pt-2"
      style={{ borderColor: colors.divider }}
      onLayout={(event) => {
        onMeasuredHeight(Math.ceil(event.nativeEvent.layout.height));
      }}
    >
      <ScreenCard className="mb-2 px-3 py-2" tone="accent" variant="inset" padding="none">
        <Text colorRole={titleTone} className={accentEyebrowClassName}>
          {title}
        </Text>
        <Text colorRole="secondary"
          numberOfLines={descriptionNumberOfLines}
          className="mt-0.5 text-xs leading-4  "
        >
          {description}
        </Text>
      </ScreenCard>

      {action}
    </Box>
  );
}

function ResetAction({
  onPress,
  label,
  disabled = false,
}: {
  onPress: () => void;
  label: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();

  return (
    <ScreenIconButton
      iconName="restart-alt"
      accessibilityLabel={t('chat.modelControls.resetField', { field: label })}
      onPress={onPress}
      size="compact"
      tone={disabled ? 'neutral' : 'primary'}
      disabled={disabled}
    />
  );
}

function ParameterControlCard({
  label,
  description,
  badge,
  resetAction,
  children,
  variant = 'standalone',
  disabled = false,
  helperText,
}: ParameterControlCardProps) {
  return (
    <ScreenCard
      variant={variant === 'embedded' ? 'inset' : 'surface'}
      padding="default"
      className={disabled ? 'opacity-60' : undefined}
    >
      <ScreenStack gap="default">
        <Box>
          <Box className="flex-row flex-wrap items-center gap-2">
            <Text colorRole="primary" className={joinClassNames('min-w-0 grow shrink basis-1/3', cardTitleClassName)}>
              {label}
            </Text>
            {badge != null ? (
              <ScreenBadge tone={disabled ? 'neutral' : 'accent'} className="px-3 py-1.5">
                {badge}
              </ScreenBadge>
            ) : null}
            {resetAction}
          </Box>
          <Text colorRole="tertiary" className={`mt-1 ${cardDescriptionClassName}`}>
            {description}
          </Text>
          {helperText ? (
            <Text colorRole="secondary" className="mt-2 text-sm leading-5">
              {helperText}
            </Text>
          ) : null}
        </Box>

        {children}
      </ScreenStack>
    </ScreenCard>
  );
}

function SliderRow({
  label,
  description,
  valueLabel,
  minLabel,
  maxLabel,
  minimumValue,
  maximumValue,
  step,
  value,
  onValueChange,
  onReset,
  isResetDisabled = false,
  variant = 'standalone',
  disabled = false,
}: SliderRowProps) {
  const { colors } = useTheme();

  return (
    <ParameterControlCard
      label={label}
      description={description}
      badge={valueLabel}
      resetAction={onReset ? (
        <ResetAction label={label} onPress={onReset} disabled={disabled || isResetDisabled} />
      ) : undefined}
      variant={variant}
      disabled={disabled}
    >
      <Box className="gap-2.5">
        <Slider
          style={{ width: '100%', height: 40 }}
          minimumValue={minimumValue}
          maximumValue={maximumValue}
          step={step}
          value={value}
          onValueChange={onValueChange}
          disabled={disabled}
          minimumTrackTintColor={colors.primaryStrong}
          maximumTrackTintColor={colors.borderStrong}
          thumbTintColor={colors.primaryStrong}
        />

        <Box className="flex-row items-center justify-between">
          <Text colorRole="tertiary" className="text-xs font-medium  ">
            {minLabel}
          </Text>
          <Text colorRole="tertiary" className="text-xs font-medium  ">
            {maxLabel}
          </Text>
        </Box>
      </Box>
    </ParameterControlCard>
  );
}

interface SegmentedControlRowOption {
  key: string;
  label: string;
  testID?: string;
  accessibilityLabel?: string;
}

interface SegmentedControlRowProps {
  label: string;
  description: string;
  options: SegmentedControlRowOption[];
  activeKey: string;
  onChange: (key: string) => void;
  onReset?: () => void;
  isResetDisabled?: boolean;
  variant?: 'standalone' | 'embedded';
  disabled?: boolean;
  helperText?: string;
}

function SegmentedControlRow({
  label,
  description,
  options,
  activeKey,
  onChange,
  onReset,
  isResetDisabled = false,
  variant = 'standalone',
  disabled = false,
  helperText,
}: SegmentedControlRowProps) {
  return (
    <ParameterControlCard
      label={label}
      description={description}
      resetAction={onReset ? (
        <ResetAction label={label} onPress={onReset} disabled={disabled || isResetDisabled} />
      ) : undefined}
      variant={variant}
      disabled={disabled}
      helperText={helperText}
    >
      <ScreenSegmentedControl
        wrap
        options={options.map((option) => ({
          key: option.key,
          label: option.label,
          testID: option.testID,
          accessibilityLabel: option.accessibilityLabel,
        }))}
        activeKey={activeKey}
        onChange={onChange}
        disabled={disabled}
      />
    </ParameterControlCard>
  );
}

export function ModelParametersSheet(props: ModelParametersSheetProps) {
  return (
    <KeyboardAwareModal visible={props.visible} animationType="fade" transparent onRequestClose={props.onClose}>
      <ModelParametersContent {...props} />
    </KeyboardAwareModal>
  );
}

function ModelParametersContent({
  visible,
  modelId,
  modelLabel,
  androidContentBlurTargetRef,
  params,
  defaultParams,
  supportsReasoning = true,
  requiresReasoning = false,
  contextWindowCeiling,
  gpuLayersCeiling,
  isSafeModeActive = false,
  loadParamsDraft,
  defaultLoadParams,
  recommendedGpuLayers,
  isGpuBackendAvailable,
  isNpuBackendAvailable,
  isBackendDiscoveryUnavailable,
  didSaveLoadProfile = false,
  showThinkingCapabilityRetry = false,
  canRetryThinkingCapabilityDetection = false,
  isRetryingThinkingCapabilityDetection = false,
  applyAction,
  applyButtonLabel,
  canApplyReload,
  isApplyingReload,
  showApplyReload,
  mtpSupported = false,
  mtpArtifactReady = false,
  mtpEnabled = false,
  mtpHasPendingChange = false,
  loadedContextSize,
  loadedGpuLayers,
  engineDiagnostics,
  showAdvancedInferenceControls = false,
  canRunAutotune = false,
  isAutotuneRunning = false,
  autotuneResult,
  autotuneProgress,
  onRunAutotune,
  onCancelAutotune,
  onRetryThinkingCapabilityDetection,
  onClose,
  onChangeParams,
  onChangeLoadParams,
  onChangeMtpEnabled,
  onResetParamField,
  onResetLoadField,
  onReset,
  onApplyReload,
  onPrefill,
  onInspectTokens,
  diagnosticBusy,
  onCancelDiagnostics,
  generationScopeKey,
  hasSpeculativeDraft,
  supportsMoe,
}: ModelParametersSheetProps) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const formatDecimal = (value: number) => formatDisplayDecimal(value, 2, language).replace(/[.,]?0+$/, '');
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const keyboardMode = useKeyboardViewportMode();
  const editing = keyboardMode !== 'normal';
  const [seedInput, setSeedInput] = useState(() => (params.seed === null ? '' : String(params.seed)));
  const [androidGpuInfo, setAndroidGpuInfo] = useState<AndroidGpuInfoSnapshot | null>(null);
  const [fixedHeaderHeight, setFixedHeaderHeight] = useState(0);
  const scrollRef = React.useRef<NativeScrollView>(null);
  const loadOffset = React.useRef<number | null>(null);
  const [section, setSection] = useState<'responses' | 'load'>('responses');
  const [fixedApplyFooterHeight, setFixedApplyFooterHeight] = useState(0);
  const [fixedSaveConfirmationFooterHeight, setFixedSaveConfirmationFooterHeight] = useState(0);
  const runtimeReportsNpuBackend = engineDiagnostics?.backendMode === 'npu';
  const runtimeReportsGpuBackend = engineDiagnostics?.backendMode === 'gpu';
  const runtimeReportsAnyBackend = runtimeReportsNpuBackend || runtimeReportsGpuBackend;
  const backendDiscoveryUnavailable = isBackendDiscoveryUnavailable === true && !runtimeReportsAnyBackend;
  const mtpDiagnostics = engineDiagnostics?.speculativeDecoding;
  const mtpStatusText = mtpHasPendingChange
    ? t('chat.modelControls.mtpStatusPending')
    : !mtpEnabled
      ? t('chat.modelControls.mtpStatusDisabled')
      : mtpDiagnostics?.fallbackReason === 'memory_budget'
        ? t('chat.modelControls.mtpStatusMemoryFallback')
        : mtpDiagnostics?.fallbackReason === 'initialization_failed'
          ? t('chat.modelControls.mtpStatusInitializationFallback')
          : mtpDiagnostics?.fallbackReason
            ? t('chat.modelControls.mtpStatusFallback')
            : mtpDiagnostics?.active
              ? t('chat.modelControls.mtpStatusActive')
              : !mtpArtifactReady
                ? t('chat.modelControls.mtpStatusUnavailable')
                : t('chat.modelControls.mtpStatusNextLoad');
  const mtpLastCompletion = mtpDiagnostics?.lastCompletion;
  const mtpMemoryDeltaBytes = mtpDiagnostics?.memory?.modelInitPssDeltaBytes
    ?? mtpDiagnostics?.memory?.modelInitAppDeltaBytes;
  const isReasoningEffortDisabled = !supportsReasoning;
  const reasoningHelperText = !supportsReasoning
    ? t('chat.modelControls.reasoningUnsupported')
    : requiresReasoning
      ? t('chat.modelControls.reasoningRequired')
      : undefined;

  useEffect(() => {
    if (!visible) {
      setSection('responses');
      return;
    }

    setSeedInput(params.seed === null ? '' : String(params.seed));
  }, [modelId, params.seed, visible]);

  useEffect(() => {
    let cancelled = false;

    if (!visible) {
      setAndroidGpuInfo(null);
      return () => {
        cancelled = true;
      };
    }

    getAndroidGpuInfo()
      .then((snapshot) => {
        if (!cancelled) {
          setAndroidGpuInfo(snapshot);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAndroidGpuInfo(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [visible]);
  const resolvedContextWindowCeiling = contextWindowCeiling
    ? Math.max(MIN_CONTEXT_WINDOW_TOKENS, Math.min(MAX_CONTEXT_WINDOW_TOKENS, contextWindowCeiling))
    : DEFAULT_CONTEXT_WINDOW_TOKENS;
  const resolvedGpuLayersCeiling = typeof gpuLayersCeiling === 'number' && Number.isFinite(gpuLayersCeiling)
    ? Math.max(0, Math.round(gpuLayersCeiling))
    : UNKNOWN_MODEL_GPU_LAYERS_CEILING;
  const resolvedLoadedContextSize = typeof loadedContextSize === 'number'
    && Number.isFinite(loadedContextSize)
    && loadedContextSize > 0
    ? Math.min(
        resolvedContextWindowCeiling,
        Math.max(MIN_CONTEXT_WINDOW_TOKENS, Math.round(loadedContextSize)),
      )
    : null;
  const resolvedLoadedGpuLayers = typeof loadedGpuLayers === 'number'
    && Number.isFinite(loadedGpuLayers)
    && loadedGpuLayers >= 0
    ? Math.min(
        resolvedGpuLayersCeiling,
        Math.max(0, Math.round(loadedGpuLayers)),
      )
    : null;
  const resolvedDiagnosticLoadedGpuLayers = typeof engineDiagnostics?.loadedGpuLayers === 'number'
    && Number.isFinite(engineDiagnostics.loadedGpuLayers)
    && engineDiagnostics.loadedGpuLayers >= 0
    ? Math.min(
        resolvedGpuLayersCeiling,
        Math.max(0, Math.round(engineDiagnostics.loadedGpuLayers)),
      )
    : null;
  const reportedLoadedGpuLayers = resolvedDiagnosticLoadedGpuLayers ?? resolvedLoadedGpuLayers;
  const showLoadedLoadProfile = !showApplyReload && resolvedLoadedContextSize !== null;
  const displayedContextSize = showLoadedLoadProfile
    ? resolvedLoadedContextSize
    : Math.min(
        resolvedContextWindowCeiling,
        Math.max(MIN_CONTEXT_WINDOW_TOKENS, Math.round(loadParamsDraft.contextSize)),
      );
  const displayedGpuLayers = showLoadedLoadProfile && reportedLoadedGpuLayers !== null
    ? reportedLoadedGpuLayers
    : Math.min(
        resolvedGpuLayersCeiling,
        Math.max(0, Math.round(loadParamsDraft.gpuLayers ?? recommendedGpuLayers)),
      );
  const defaultContextSize = Math.min(
    resolvedContextWindowCeiling,
    Math.max(MIN_CONTEXT_WINDOW_TOKENS, Math.round(defaultLoadParams.contextSize)),
  );
  const defaultGpuLayers = Math.min(
    resolvedGpuLayersCeiling,
    Math.max(0, Math.round(defaultLoadParams.gpuLayers ?? recommendedGpuLayers)),
  );
  const displayedKvCacheType = loadParamsDraft.kvCacheType;
  const defaultKvCacheType = defaultLoadParams.kvCacheType;
  const resolvedGpuBackendAvailable = typeof isGpuBackendAvailable === 'boolean'
    ? isGpuBackendAvailable
    : null;
  const showGpuControls = !backendDiscoveryUnavailable && (resolvedGpuBackendAvailable !== false || runtimeReportsGpuBackend);
  const resolvedNpuBackendAvailable = !backendDiscoveryUnavailable && (isNpuBackendAvailable === true || runtimeReportsNpuBackend);
  const normalizedBackendPolicy = loadParamsDraft.backendPolicy && loadParamsDraft.backendPolicy !== 'auto'
    ? loadParamsDraft.backendPolicy
    : undefined;
  const normalizedDefaultBackendPolicy = defaultLoadParams.backendPolicy && defaultLoadParams.backendPolicy !== 'auto'
    ? defaultLoadParams.backendPolicy
    : undefined;
  const showOffloadLayerControls = !backendDiscoveryUnavailable && (
    showGpuControls
    || resolvedNpuBackendAvailable
    || normalizedBackendPolicy === 'npu'
    || normalizedDefaultBackendPolicy === 'npu'
  );
  const shouldShowBackendPolicyControls = showGpuControls
    || resolvedNpuBackendAvailable
    || normalizedBackendPolicy !== undefined
    || normalizedDefaultBackendPolicy !== undefined;
  const displayedBackendPolicy = normalizedBackendPolicy ?? 'auto';
  const backendPolicyOptions = [
    {
      key: 'auto',
      label: t('chat.modelControls.backendPolicyAuto'),
      testID: 'backend-policy-auto',
    },
    ...((resolvedNpuBackendAvailable || normalizedBackendPolicy === 'npu' || normalizedDefaultBackendPolicy === 'npu')
      ? [{ key: 'npu', label: t('chat.modelControls.backendPolicyNpu'), testID: 'backend-policy-npu' }]
      : []),
    {
      key: 'cpu',
      label: t('chat.modelControls.backendPolicyCpu'),
      testID: 'backend-policy-cpu',
    },
    ...((showGpuControls || normalizedBackendPolicy === 'gpu' || normalizedDefaultBackendPolicy === 'gpu')
      ? [{ key: 'gpu', label: t('chat.modelControls.backendPolicyGpu'), testID: 'backend-policy-gpu' }]
      : []),
  ];
  const isGpuLayersDisabled = normalizedBackendPolicy === 'cpu';
  const gpuLayersRowDescription = isGpuLayersDisabled
    ? t('chat.modelControls.gpuLayersDisabledDescription')
    : t('chat.modelControls.gpuLayersDescription', { count: recommendedGpuLayers });
  const maxTokensFloor = Math.min(128, displayedContextSize);
  const maxTokensCeiling = Math.max(
    maxTokensFloor,
    Math.min(displayedContextSize, resolvedContextWindowCeiling),
  );
  const backendLabel = engineDiagnostics?.backendMode === 'cpu'
    ? t('chat.modelControls.backendModeCpu')
    : engineDiagnostics?.backendMode === 'gpu'
      ? t('chat.modelControls.backendModeGpu')
      : engineDiagnostics?.backendMode === 'npu'
        ? t('chat.modelControls.backendModeNpu')
        : t('chat.modelControls.backendModeUnknown');
  const autotuneBestStable = autotuneResult?.bestStable ?? null;
  const autotuneCandidates = Array.isArray(autotuneResult?.candidates)
    ? autotuneResult!.candidates
    : [];
  const formatAutotuneCandidateSpeed = (tokensPerSec: number | undefined) => {
    if (typeof tokensPerSec !== 'number' || !Number.isFinite(tokensPerSec) || tokensPerSec <= 0) {
      return '—';
    }

    const rounded = formatDisplayDecimal(tokensPerSec, tokensPerSec >= 10 ? 0 : 1, language);
    return t('chat.modelControls.tokenSpeedShort', { value: rounded });
  };
  const formatAutotuneCandidateMs = (value: number | undefined) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return '—';
    }

    return t('chat.modelControls.millisecondsShort', { value: Math.round(value) });
  };
  const formatAutotuneCandidateBackendLabel = (mode: string | undefined) => {
    if (mode === 'cpu') {
      return t('chat.modelControls.backendModeCpu');
    }

    if (mode === 'gpu') {
      return t('chat.modelControls.backendModeGpu');
    }

    if (mode === 'npu') {
      return t('chat.modelControls.backendModeNpu');
    }

    return t('chat.modelControls.backendModeUnknown');
  };
  const autotuneBestStableBackendLabel = autotuneBestStable?.backendMode === 'cpu'
    ? t('chat.modelControls.backendModeCpu')
    : autotuneBestStable?.backendMode === 'gpu'
      ? t('chat.modelControls.backendModeGpu')
      : autotuneBestStable?.backendMode === 'npu'
        ? t('chat.modelControls.backendModeNpu')
        : t('chat.modelControls.backendModeUnknown');
  const autotuneProgressPercent = (() => {
    if (!autotuneProgress || autotuneProgress.totalSteps <= 0) {
      return null;
    }

    const ratio = autotuneProgress.totalSteps > 0 ? autotuneProgress.step / autotuneProgress.totalSteps : 0;
    const normalized = Number.isFinite(ratio) ? ratio : 0;
    return Math.max(0, Math.min(100, Math.round(normalized * 100)));
  })();
  const autotuneProgressBackendLabel = autotuneProgress?.candidate?.backendMode === 'cpu'
    ? t('chat.modelControls.backendModeCpu')
    : autotuneProgress?.candidate?.backendMode === 'gpu'
      ? t('chat.modelControls.backendModeGpu')
      : autotuneProgress?.candidate?.backendMode === 'npu'
        ? t('chat.modelControls.backendModeNpu')
        : t('chat.modelControls.backendModeUnknown');
  const autotuneProgressStageLabel = (() => {
    if (!autotuneProgress) {
      return null;
    }

    const index = typeof autotuneProgress.candidateIndex === 'number' && Number.isFinite(autotuneProgress.candidateIndex)
      ? autotuneProgress.candidateIndex
      : 0;
    const total = typeof autotuneProgress.candidateCount === 'number' && Number.isFinite(autotuneProgress.candidateCount)
      ? autotuneProgress.candidateCount
      : 0;

    switch (autotuneProgress.stage) {
      case 'preparing':
        return t('chat.modelControls.backendBenchmarkProgressPreparing');
      case 'cancelling':
        return t('chat.modelControls.backendBenchmarkProgressCancelling');
      case 'unloadingPrevious':
        return t('chat.modelControls.backendBenchmarkProgressUnloadingPrevious');
      case 'loadingCandidate':
        return t('chat.modelControls.backendBenchmarkProgressLoading', {
          backend: autotuneProgressBackendLabel,
          index,
          total,
        });
      case 'benchmarkingCandidate':
        return t('chat.modelControls.backendBenchmarkProgressBenchmarking', {
          backend: autotuneProgressBackendLabel,
          index,
          total,
        });
      case 'unloadingCandidate':
        return t('chat.modelControls.backendBenchmarkProgressUnloadingCandidate', {
          backend: autotuneProgressBackendLabel,
          index,
          total,
        });
      case 'saving':
        return t('chat.modelControls.backendBenchmarkProgressSaving');
      case 'restoringPrevious':
        return t('chat.modelControls.backendBenchmarkProgressRestoring');
      case 'cancelled':
        return t('chat.modelControls.backendBenchmarkProgressCancelled');
      case 'done':
        return t('chat.modelControls.backendBenchmarkProgressDone');
      default:
        return t('chat.modelControls.backendBenchmarkRunning');
    }
  })();
  const requestedBackendPolicyLabel = engineDiagnostics?.requestedBackendPolicy === 'cpu'
    ? t('chat.modelControls.backendPolicyCpu')
    : engineDiagnostics?.requestedBackendPolicy === 'gpu'
      ? t('chat.modelControls.backendPolicyGpu')
      : engineDiagnostics?.requestedBackendPolicy === 'npu'
        ? t('chat.modelControls.backendPolicyNpu')
        : t('chat.modelControls.backendPolicyAuto');
  const effectiveBackendPolicyLabel = engineDiagnostics?.effectiveBackendPolicy === 'cpu'
    ? t('chat.modelControls.backendPolicyCpu')
    : engineDiagnostics?.effectiveBackendPolicy === 'gpu'
      ? t('chat.modelControls.backendPolicyGpu')
      : engineDiagnostics?.effectiveBackendPolicy === 'npu'
        ? t('chat.modelControls.backendPolicyNpu')
          : t('chat.modelControls.backendPolicyAuto');
  const backendPolicyReasons = Array.isArray(engineDiagnostics?.backendPolicyReasons)
    ? engineDiagnostics.backendPolicyReasons.filter((reason) => typeof reason === 'string' && reason.trim().length > 0)
    : [];
  const initGpuLayers = typeof engineDiagnostics?.initGpuLayers === 'number' && Number.isFinite(engineDiagnostics.initGpuLayers)
    ? Math.max(0, Math.round(engineDiagnostics.initGpuLayers))
    : null;
  const initDeviceCount = typeof engineDiagnostics?.initDeviceCount === 'number'
    && Number.isFinite(engineDiagnostics.initDeviceCount)
    && engineDiagnostics.initDeviceCount > 0
    ? Math.round(engineDiagnostics.initDeviceCount)
    : null;
  const backendDeviceCount = typeof engineDiagnostics?.backendDeviceCount === 'number'
    && Number.isFinite(engineDiagnostics.backendDeviceCount)
    && engineDiagnostics.backendDeviceCount > 0
    ? Math.round(engineDiagnostics.backendDeviceCount)
    : null;
  const initCacheTypeK = typeof engineDiagnostics?.initCacheTypeK === 'string' ? engineDiagnostics.initCacheTypeK.trim() : '';
  const initCacheTypeV = typeof engineDiagnostics?.initCacheTypeV === 'string' ? engineDiagnostics.initCacheTypeV.trim() : '';
  const initFlashAttnType = typeof engineDiagnostics?.initFlashAttnType === 'string'
    ? engineDiagnostics.initFlashAttnType.trim()
    : '';
  const initUseMmap = typeof engineDiagnostics?.initUseMmap === 'boolean' ? engineDiagnostics.initUseMmap : null;
  const initUseMlock = typeof engineDiagnostics?.initUseMlock === 'boolean' ? engineDiagnostics.initUseMlock : null;
  const initNParallel = typeof engineDiagnostics?.initNParallel === 'number' && Number.isFinite(engineDiagnostics.initNParallel)
    ? Math.max(1, Math.round(engineDiagnostics.initNParallel))
    : null;
  const initNThreads = typeof engineDiagnostics?.initNThreads === 'number' && Number.isFinite(engineDiagnostics.initNThreads)
    ? Math.max(1, Math.round(engineDiagnostics.initNThreads))
    : null;
  const initCpuMask = typeof engineDiagnostics?.initCpuMask === 'string' ? engineDiagnostics.initCpuMask.trim() : '';
  const initCpuStrict = typeof engineDiagnostics?.initCpuStrict === 'boolean' ? engineDiagnostics.initCpuStrict : null;
  const initNBatch = typeof engineDiagnostics?.initNBatch === 'number' && Number.isFinite(engineDiagnostics.initNBatch)
    ? Math.max(1, Math.round(engineDiagnostics.initNBatch))
    : null;
  const initNUbatch = typeof engineDiagnostics?.initNUbatch === 'number' && Number.isFinite(engineDiagnostics.initNUbatch)
    ? Math.max(1, Math.round(engineDiagnostics.initNUbatch))
    : null;
  const initKvUnified = typeof engineDiagnostics?.initKvUnified === 'boolean' ? engineDiagnostics.initKvUnified : null;
  const backendInitAttempts = Array.isArray(engineDiagnostics?.backendInitAttempts)
    ? engineDiagnostics.backendInitAttempts
    : [];
  const runtimeRequestedGpuLayers = typeof engineDiagnostics?.requestedGpuLayers === 'number'
    && Number.isFinite(engineDiagnostics.requestedGpuLayers)
    ? Math.max(0, Math.round(engineDiagnostics.requestedGpuLayers))
    : null;
  const runtimeLoadedGpuLayers = reportedLoadedGpuLayers;
  // A requested layer count can be a recommendation from Auto, even when
  // discovery found no accelerator. Preserve real failures and partial loads.
  const automaticCpu = engineDiagnostics?.backendMode === 'cpu'
    && engineDiagnostics.requestedBackendPolicy === 'auto'
    && runtimeLoadedGpuLayers === 0 && !isSafeModeActive
    && !backendDiscoveryUnavailable && isGpuBackendAvailable === false && isNpuBackendAvailable === false
    && backendInitAttempts.every(attempt => attempt.candidate === 'cpu' && attempt.outcome === 'success'
      && attempt.nGpuLayers === 0 && !attempt.failureCategory);
  const failureReason = (value: unknown) => typeof value === 'string' && safeAutotuneFailureCategories.has(value)
    ? t(`chat.modelControls.backendFailure.${value}`) : null;
  // A successful CPU context can return a generic no-GPU reason. That is
  // not a failed CPU initialization. Accelerator attempts keep their reasons.
  const runtimeReason = engineDiagnostics?.backendMode === 'cpu' && runtimeLoadedGpuLayers === 0
    && engineDiagnostics.reasonNoGPU === 'native_error'
    ? null : failureReason(engineDiagnostics?.reasonNoGPU);
  const shouldHighlightNoGpu = Boolean(
    !automaticCpu && runtimeRequestedGpuLayers !== null
      && runtimeRequestedGpuLayers > 0
      && (engineDiagnostics?.actualGpuAccelerated === false || engineDiagnostics?.backendMode === 'cpu'),
  );
  const applyProgressLabel = isApplyingReload
    ? applyAction === 'save'
      ? t('chat.modelControls.saving')
      : t('chat.modelControls.reloading')
    : applyButtonLabel;
  const resolvedWindowHeight = Number.isFinite(windowHeight) && windowHeight > 0
    ? windowHeight
    : 720;
  const nativeTopInset = getNativeSafeAreaInset(insets.top);
  const nativeBottomInset = getNativeSafeAreaInset(insets.bottom);
  const desiredSheetMaxHeight = Math.max(
    240,
    Math.floor(resolvedWindowHeight * screenLayoutMetrics.sheetExpandedMaxHeightRatio),
  );
  const safeSheetMaxHeight = Math.max(
    0,
    resolvedWindowHeight - nativeTopInset - motionTokens.minimumTouchTargetPx,
  );
  const sheetMaxHeight = Math.min(desiredSheetMaxHeight, safeSheetMaxHeight);
  const sectionLinks = (
    <ScreenSegmentedControl
      testID="model-parameter-sections"
      options={[
        { key: 'responses', label: t('chat.modelControls.responsesTab'), testID: 'model-parameters-responses' },
        { key: 'load', label: t('chat.modelControls.loadTab'), testID: 'model-parameters-load' },
      ]}
      activeKey={section}
      onChange={key => {
        const y = key === 'load' ? loadOffset.current : 0;
        if (y === null) return;
        scrollRef.current?.scrollTo({ y, animated: false });
      }}
    />
  );
  const fixedHeaderReservedHeight = fixedHeaderHeight > 0
    ? fixedHeaderHeight
    : modelParametersSheetFixedHeaderFallbackHeight;
  const fixedChromeWithoutFooterHeight = screenLayoutMetrics.sheetContentTopInset
    + screenLayoutMetrics.sheetBottomInset
    + fixedHeaderReservedHeight
    + nativeBottomInset;
  const effectiveMinimumScrollHeight = Math.min(
    screenLayoutMetrics.sheetMinimumScrollableContentHeight,
    Math.max(0, sheetMaxHeight - fixedChromeWithoutFooterHeight),
  );
  const fixedFooterRequestedReservedHeight = showApplyReload
    ? (fixedApplyFooterHeight > 0
      ? fixedApplyFooterHeight
      : modelParametersSheetFooterFallbackHeightByKind.apply) + screenLayoutMetrics.sheetFooterTopGap
    : didSaveLoadProfile
      ? (fixedSaveConfirmationFooterHeight > 0
        ? fixedSaveConfirmationFooterHeight
        : modelParametersSheetFooterFallbackHeightByKind.saveConfirmation) + screenLayoutMetrics.sheetFooterTopGap
      : 0;
  const fixedFooterMaximumReservedHeight = Math.max(
    0,
    sheetMaxHeight - fixedChromeWithoutFooterHeight - effectiveMinimumScrollHeight,
  );
  const shouldInlineFooterInScroll = editing || fixedFooterRequestedReservedHeight > fixedFooterMaximumReservedHeight;
  const fixedFooterReservedHeight = Math.min(
    shouldInlineFooterInScroll ? 0 : fixedFooterRequestedReservedHeight,
    fixedFooterMaximumReservedHeight,
  );
  const availableScrollMaxHeight = sheetMaxHeight
    - fixedChromeWithoutFooterHeight
    - fixedFooterReservedHeight;
  const sheetScrollMaxHeight = Math.max(effectiveMinimumScrollHeight, availableScrollMaxHeight);
  const handleFixedHeaderMeasuredHeight = React.useCallback((nextHeight: number) => {
    setFixedHeaderHeight((currentHeight) => (
      currentHeight === nextHeight ? currentHeight : nextHeight
    ));
  }, []);
  const handleApplyFooterMeasuredHeight = React.useCallback((nextHeight: number) => {
    setFixedApplyFooterHeight((currentHeight) => (
      currentHeight === nextHeight ? currentHeight : nextHeight
    ));
  }, []);
  const handleSaveConfirmationFooterMeasuredHeight = React.useCallback((nextHeight: number) => {
    setFixedSaveConfirmationFooterHeight((currentHeight) => (
      currentHeight === nextHeight ? currentHeight : nextHeight
    ));
  }, []);
  const footerContent = showApplyReload ? (
    <ModelParametersSheetStatusFooter
      testID="model-apply-footer"
      titleTone="accent"
      title={t('chat.modelControls.pendingLoadProfileTitle')}
      description={t('chat.modelControls.pendingLoadProfileDescription')}
      descriptionNumberOfLines={1}
      onMeasuredHeight={handleApplyFooterMeasuredHeight}
      action={(
        <ModelParametersSheetButton
          testID="apply-model-settings-button"
          onPress={onApplyReload}
          action="softPrimary"
          size="sm"
          disabled={!canApplyReload || isApplyingReload || !modelId}
          className="w-full rounded-2xl"
        >
          <ButtonText>{applyProgressLabel}</ButtonText>
        </ModelParametersSheetButton>
      )}
    />
  ) : didSaveLoadProfile ? (
    <ModelParametersSheetStatusFooter
      testID="model-save-confirmation-footer"
      titleTone="success"
      title={t('chat.modelControls.savedLoadProfileTitle')}
      description={t('chat.modelControls.savedLoadProfileDescription')}
      onMeasuredHeight={handleSaveConfirmationFooterMeasuredHeight}
    />
  ) : null;

  return (
      <ScreenModalOverlay>
        <Pressable className="flex-1" onPress={onClose} />
        <ScreenSheet
          testID="model-parameters-sheet"
          className={joinClassNames('min-h-0', screenLayoutTokens.sheetMaxHeightExpandedClassName)}
          style={[styles.sheet, { maxHeight: sheetMaxHeight }]}
          androidBlurTargetRef={androidContentBlurTargetRef}
        >
          {keyboardMode !== 'short' ? <Box
            testID="model-parameters-sheet-fixed-header"
            className="gap-3 pb-3"
            onLayout={(event) => {
              handleFixedHeaderMeasuredHeight(Math.ceil(event.nativeEvent.layout.height));
            }}
          >
            <Box className="flex-row items-start justify-between gap-4">
              <Box className="min-w-0 flex-1">
                <Text colorRole="primary" className="text-lg font-semibold  ">
                  {t('chat.modelControls.title')}
                </Text>
                <Text testID="model-parameters-sheet-active-profile" colorRole="secondary"
                  numberOfLines={modelId ? 1 : undefined} ellipsizeMode="middle" className="mt-1 text-sm leading-5">
                  {modelId ? modelLabel : t('chat.modelControls.descriptionNoModel')}
                </Text>
              </Box>

              <ScreenIconButton
                testID="model-parameters-sheet-close-button"
                onPress={onClose}
                accessibilityLabel={t('common.cancel')}
                iconName="close"
              />
            </Box>
            {!editing && sheetMaxHeight >= 400 ? sectionLinks : null}
          </Box> : null}

          <ScrollView
            ref={scrollRef}
            testID="model-parameters-sheet-scroll"
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={80}
            onScroll={({ nativeEvent }) => {
              const y = nativeEvent.contentOffset.y;
              const atLoad = loadOffset.current !== null && y >= loadOffset.current - 2;
              const next = atLoad ? 'load' : 'responses';
              if (next !== section) setSection(next);
            }}
            className="min-h-0 flex-shrink"
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            style={[
              styles.scroll,
              {
                // The dialog already shrinks around the keyboard. Its old
                // header measurement may exceed the entire remaining viewport.
                maxHeight: editing ? undefined : sheetScrollMaxHeight,
                minHeight: editing ? 0 : effectiveMinimumScrollHeight,
              },
            ]}
          >
            {!editing && sheetMaxHeight < 400 ? <Box className="mb-3">{sectionLinks}</Box> : null}

            {showThinkingCapabilityRetry ? (
              <ScreenCard testID="thinking-capability-retry-card" className="mb-3" tone="warning" padding="compact">
                <Text colorRole="primary" className="text-sm font-semibold  ">
                  {t('chat.modelControls.thinkingDetectionPausedTitle')}
                </Text>
                <Text colorRole="secondary" className="mt-1 text-sm leading-5  ">
                  {t('chat.modelControls.thinkingDetectionPausedDescription')}
                </Text>
                <ModelParametersSheetButton
                  testID="retry-thinking-capability-detection-button"
                  className="mt-3 self-start"
                  action="softPrimary"
                  size="sm"
                  disabled={!canRetryThinkingCapabilityDetection || isRetryingThinkingCapabilityDetection}
                  onPress={onRetryThinkingCapabilityDetection}
                >
                  <ButtonText>
                    {isRetryingThinkingCapabilityDetection
                      ? t('chat.modelControls.thinkingDetectionRetrying')
                      : t('chat.modelControls.thinkingDetectionRetry')}
                  </ButtonText>
                </ModelParametersSheetButton>
              </ScreenCard>
            ) : null}

            <ScreenStack gap="default" className="pb-2">
              <ScreenCard tone="accent">
                <ScreenStack gap="default">
                  <Box className="flex-row flex-wrap items-center justify-between gap-2">
                    <Box className="min-w-0 grow shrink basis-1/2">
                      <Text colorRole="accent" className={accentEyebrowClassName}>
                        {t('chat.modelControls.liveSampling')}
                      </Text>
                      <Text colorRole="secondary" className="mt-1 text-sm leading-5">
                        {t('chat.modelControls.liveSamplingDescription')}
                      </Text>
                    </Box>
                    <ModelParametersSheetButton testID="reset-model-settings-button" onPress={onReset}
                      action="softPrimary" size="sm" disabled={!modelId}>
                      <ButtonText>{t('common.resetAll')}</ButtonText>
                    </ModelParametersSheetButton>
                  </Box>

                  <SegmentedControlRow
                    label={t('chat.modelControls.reasoning')}
                    description={t('chat.modelControls.reasoningDescription')}
                    options={[
                      ...(requiresReasoning ? [] : [
                        {
                          key: 'off',
                          label: t('chat.modelControls.reasoningEffortOff'),
                          testID: 'reasoning-effort-off',
                        },
                      ]),
                      {
                        key: 'auto',
                        label: t('chat.modelControls.reasoningEffortAuto'),
                        testID: 'reasoning-effort-auto',
                      },
                      {
                        key: 'low',
                        label: t('chat.modelControls.reasoningEffortLow'),
                        testID: 'reasoning-effort-low',
                      },
                      {
                        key: 'medium',
                        label: t('chat.modelControls.reasoningEffortMedium'),
                        testID: 'reasoning-effort-medium',
                      },
                      {
                        key: 'high',
                        label: t('chat.modelControls.reasoningEffortHigh'),
                        testID: 'reasoning-effort-high',
                      },
                    ]}
                    activeKey={params.reasoningEffort ?? 'auto'}
                    onChange={(value) => onChangeParams({ reasoningEffort: value as GenerationParameters['reasoningEffort'] })}
                    onReset={() => onResetParamField('reasoningEffort')}
                    isResetDisabled={(params.reasoningEffort ?? 'auto') === (defaultParams.reasoningEffort ?? 'auto')}
                    variant="embedded"
                    disabled={isReasoningEffortDisabled}
                    helperText={reasoningHelperText}
                  />

                  <ParameterControlCard
                    label={t('chat.modelControls.seed')}
                    description={t('chat.modelControls.seedDescription')}
                    badge={params.seed === null
                      ? t('chat.modelControls.seedRandom')
                      : String(params.seed)}
                    resetAction={(
                      <ResetAction
                        label={t('chat.modelControls.seed')}
                        onPress={() => onResetParamField('seed')}
                        disabled={params.seed === defaultParams.seed}
                      />
                    )}
                    variant="embedded"
                  >
                    <ScreenStack gap="default">
                      <ScreenSegmentedControl
                        wrap
                        options={[
                          { key: 'random', label: t('chat.modelControls.seedRandom') },
                          { key: 'fixed', label: t('chat.modelControls.seedFixed') },
                        ]}
                        activeKey={params.seed === null ? 'random' : 'fixed'}
                        onChange={(key) => {
                          if (key === 'random') {
                            onChangeParams({ seed: null });
                            return;
                          }

                          const nextSeed = params.seed ?? 42;
                          setSeedInput(String(nextSeed));
                          onChangeParams({ seed: nextSeed });
                        }}
                      />

                      {params.seed !== null ? (
                        <ScreenInlineInput
                          variant="search"
                          placeholder={t('chat.modelControls.seedValue')}
                          keyboardType="number-pad"
                          value={seedInput}
                          onChangeText={(text) => {
                            setSeedInput(text);

                            const normalized = text.trim();
                            if (normalized.length === 0) {
                              return;
                            }

                            const parsed = Number(normalized);
                            if (!Number.isFinite(parsed)) {
                              return;
                            }

                            const nextSeed = Math.min(2_147_483_647, Math.max(0, Math.round(parsed)));
                            if (nextSeed !== params.seed) {
                              onChangeParams({ seed: nextSeed });
                            }
                          }}
                          onEndEditing={(event) => {
                            const normalized = String(event.nativeEvent?.text ?? seedInput).trim();
                            if (normalized.length === 0) {
                              setSeedInput(String(params.seed ?? 42));
                              return;
                            }

                            const parsed = Number(normalized);
                            if (!Number.isFinite(parsed)) {
                              setSeedInput(String(params.seed ?? 42));
                              return;
                            }

                            const nextSeed = Math.min(2_147_483_647, Math.max(0, Math.round(parsed)));
                            setSeedInput(String(nextSeed));
                            if (nextSeed !== params.seed) {
                              onChangeParams({ seed: nextSeed });
                            }
                          }}
                        />
                      ) : null}
                    </ScreenStack>
                  </ParameterControlCard>

                  <SliderRow
                    label={t('chat.modelControls.temperature')}
                    description={t('chat.modelControls.temperatureDescription')}
                    valueLabel={formatDecimal(params.temperature)}
                    minLabel={t('chat.modelControls.temperatureMin')}
                    maxLabel={t('chat.modelControls.temperatureMax')}
                    minimumValue={0}
                    maximumValue={2}
                    step={0.05}
                    value={params.temperature}
                    onValueChange={(value) => onChangeParams({ temperature: Number(value.toFixed(2)) })}
                    onReset={() => onResetParamField('temperature')}
                    isResetDisabled={params.temperature === defaultParams.temperature}
                    variant="embedded"
                  />

                  <SliderRow
                    label={t('chat.modelControls.topP')}
                    disabled={(params.mirostat ?? 0) !== 0}
                    description={t('chat.modelControls.topPDescription')}
                    valueLabel={formatDecimal(params.topP)}
                    minLabel={t('chat.modelControls.topPMin')}
                    maxLabel={t('chat.modelControls.topPMax')}
                    minimumValue={0}
                    maximumValue={1}
                    step={0.05}
                    value={params.topP}
                    onValueChange={(value) => onChangeParams({ topP: Number(value.toFixed(2)) })}
                    onReset={() => onResetParamField('topP')}
                    isResetDisabled={params.topP === defaultParams.topP}
                    variant="embedded"
                  />

                  <SliderRow
                    label={t('chat.modelControls.topK')}
                    disabled={(params.mirostat ?? 0) !== 0}
                    description={t('chat.modelControls.topKDescription')}
                    valueLabel={`${Math.round(params.topK)}`}
                    minLabel={t('chat.modelControls.topKMin')}
                    maxLabel={t('chat.modelControls.topKMax')}
                    minimumValue={0}
                    maximumValue={200}
                    step={1}
                    value={params.topK}
                    onValueChange={(value) => onChangeParams({ topK: Math.round(value) })}
                    onReset={() => onResetParamField('topK')}
                    isResetDisabled={params.topK === defaultParams.topK}
                    variant="embedded"
                  />

                  <SliderRow
                    label={t('chat.modelControls.minP')}
                    disabled={(params.mirostat ?? 0) !== 0}
                    description={t('chat.modelControls.minPDescription')}
                    valueLabel={formatDecimal(params.minP)}
                    minLabel={t('chat.modelControls.minPMin')}
                    maxLabel={t('chat.modelControls.minPMax')}
                    minimumValue={0}
                    maximumValue={1}
                    step={0.01}
                    value={params.minP}
                    onValueChange={(value) => onChangeParams({ minP: Number(value.toFixed(2)) })}
                    onReset={() => onResetParamField('minP')}
                    isResetDisabled={params.minP === defaultParams.minP}
                    variant="embedded"
                  />

                  <SliderRow
                    label={t('chat.modelControls.repetitionPenalty')}
                    disabled={(params.mirostat ?? 0) !== 0}
                    description={t('chat.modelControls.repetitionPenaltyDescription')}
                    valueLabel={formatDecimal(params.repetitionPenalty)}
                    minLabel={t('chat.modelControls.repetitionPenaltyMin')}
                    maxLabel={t('chat.modelControls.repetitionPenaltyMax')}
                    minimumValue={0}
                    maximumValue={2}
                    step={0.05}
                    value={params.repetitionPenalty}
                    onValueChange={(value) => onChangeParams({ repetitionPenalty: Number(value.toFixed(2)) })}
                    onReset={() => onResetParamField('repetitionPenalty')}
                    isResetDisabled={params.repetitionPenalty === defaultParams.repetitionPenalty}
                    variant="embedded"
                  />

                  <SliderRow
                    label={t('chat.modelControls.maxTokens')}
                    description={t('chat.modelControls.maxTokensDescription')}
                    valueLabel={t('chat.modelControls.tokenCountShort', { value: Math.round(params.maxTokens) })}
                    minLabel={`${maxTokensFloor}`}
                    maxLabel={`${maxTokensCeiling}`}
                    minimumValue={maxTokensFloor}
                    maximumValue={maxTokensCeiling}
                    step={128}
                    value={Math.min(Math.max(params.maxTokens, maxTokensFloor), maxTokensCeiling)}
                    onValueChange={(value) => onChangeParams({ maxTokens: Math.round(value) })}
                    onReset={() => onResetParamField('maxTokens')}
                    isResetDisabled={params.maxTokens === defaultParams.maxTokens}
                    variant="embedded"
                  />
                </ScreenStack>
              </ScreenCard>

              <AdvancedGenerationControls key={`${generationScopeKey ?? modelId}:${visible}`} params={params}
                supportsReasoning={supportsReasoning} disabled={isApplyingReload || isAutotuneRunning}
                onChange={onChangeParams} onPrefill={onPrefill} onInspectTokens={onInspectTokens}
                diagnosticBusy={diagnosticBusy} onCancelDiagnostics={onCancelDiagnostics} />
            </ScreenStack>

            <Box testID="model-parameters-load-section" className="pb-2"
              onLayout={({ nativeEvent }) => { loadOffset.current = nativeEvent.layout.y; }}>
              <ScreenCard tone="accent">
                <ScreenStack gap="default">
                  <Box>
                    <Text colorRole="accent" className={accentEyebrowClassName}>
                      {t('chat.modelControls.runtimeReload')}
                    </Text>
                    <Text colorRole="secondary" className="mt-2 text-sm leading-5  ">
                      {modelId
                        ? t('chat.modelControls.descriptionForModel', { loadAction: applyButtonLabel })
                        : t('chat.modelControls.runtimeReloadDescription')}
                    </Text>
                  </Box>

                  <AdvancedLoadControls key={`${modelId}:${visible}`} value={loadParamsDraft}
                    onChange={onChangeLoadParams} disabled={isApplyingReload || isAutotuneRunning}
                    mtpEnabled={mtpEnabled} hasSpeculativeDraft={hasSpeculativeDraft} supportsMoe={supportsMoe}
                    diagnostics={engineDiagnostics} />

                  {typeof loadedContextSize === 'number' && Number.isFinite(loadedContextSize) ? (
                    <ScreenCard tone="default" variant="inset" padding="compact">
                      <Text colorRole="accent" className={accentEyebrowClassName}>
                        {engineDiagnostics && engineDiagnostics.backendMode !== 'unknown'
                          ? t('chat.modelControls.runtimeLoadedBackend', { backend: backendLabel })
                          : t('chat.modelControls.runtimeLoadedTitle')}
                      </Text>
                      <Text colorRole="secondary" className="mt-1 text-sm leading-5  ">
                        {t('chat.modelControls.runtimeLoadedValue', {
                          contextSize: Math.round(loadedContextSize),
                          gpuLayers: Math.round(reportedLoadedGpuLayers ?? 0),
                        })}
                      </Text>
                      {automaticCpu ? (
                        <Text testID="model-parameters-auto-cpu" colorRole="secondary" className="mt-1 text-sm leading-5">
                          {t('chat.modelControls.automaticCpu')}
                        </Text>
                      ) : null}
                    </ScreenCard>
                  ) : null}

                  {showAdvancedInferenceControls ? (
                    <ScreenCard tone="default" variant="inset" padding="compact">
                      <Text colorRole="accent" className={accentEyebrowClassName}>
                        {t('chat.modelControls.backendBenchmarkTitle')}
                      </Text>
                      <Text colorRole="secondary" className="mt-1 text-sm leading-5  ">
                        {t('chat.modelControls.backendBenchmarkDescription')}
                      </Text>

                      {autotuneBestStable ? (
                        <Text colorRole="secondary" className="mt-2 text-sm leading-5  ">
                          {t('chat.modelControls.backendBenchmarkBestStable', {
                            backend: autotuneBestStableBackendLabel,
                            layers: Math.max(0, Math.round(autotuneBestStable.nGpuLayers)),
                          })}
                        </Text>
                      ) : (
                        <Text colorRole="secondary" className="mt-2 text-sm leading-5  ">
                          {t('chat.modelControls.backendBenchmarkNoResult')}
                        </Text>
                      )}

                      {showApplyReload ? (
                        <Text colorRole="tertiary" className="mt-2 text-xs leading-5  ">
                          {t('chat.modelControls.backendBenchmarkPendingChangesHint')}
                        </Text>
                      ) : null}

                      {!isAutotuneRunning && autotuneResult?.cancelled ? (
                        <Text colorRole="tertiary" className="mt-2 text-xs leading-5  ">
                          {t('chat.modelControls.backendBenchmarkCancelledNote')}
                        </Text>
                      ) : null}

                      {!isAutotuneRunning && autotuneCandidates.length > 0 ? (
                        <Box className="mt-3 gap-2">
                          <Text colorRole="tertiary" className="text-xs font-semibold uppercase tracking-wider  ">
                            {t('chat.modelControls.backendBenchmarkResultsTitle')}
                          </Text>

                          {autotuneCandidates.map((candidate, index) => {
                            const candidateKey = `${candidate.profile?.backendMode ?? candidate.actualBackendMode ?? 'unknown'}-${index}`;
                            const requestedBackend = formatAutotuneCandidateBackendLabel(candidate.profile?.backendMode);
                            const requestedLayers = Math.max(0, Math.round(candidate.profile?.nGpuLayers ?? 0));
                            const actualBackend = formatAutotuneCandidateBackendLabel(candidate.actualBackendMode);
                            const failureLabel = candidate.error === 'Cancelled'
                              ? t('chat.modelControls.benchmarkCancelled')
                              : t('chat.modelControls.benchmarkFailed');
                            const failureCategory = candidate.success && candidate.actualBackendMode === 'cpu'
                              && candidate.reasonNoGPU === 'native_error' ? null : failureReason(candidate.reasonNoGPU);
                            const loadedLayers = typeof candidate.loadedGpuLayers === 'number' && Number.isFinite(candidate.loadedGpuLayers)
                              ? Math.max(0, Math.round(candidate.loadedGpuLayers))
                              : null;
                            const initLayers = typeof candidate.initGpuLayers === 'number' && Number.isFinite(candidate.initGpuLayers)
                              ? Math.max(0, Math.round(candidate.initGpuLayers))
                              : null;
                            const deviceCount = typeof candidate.initDeviceCount === 'number'
                              && Number.isFinite(candidate.initDeviceCount)
                              && candidate.initDeviceCount > 0
                              ? Math.round(candidate.initDeviceCount)
                              : typeof candidate.profile?.deviceCount === 'number'
                                && Number.isFinite(candidate.profile.deviceCount)
                                && candidate.profile.deviceCount > 0
                                ? Math.round(candidate.profile.deviceCount)
                                : null;

                            const primaryLine = candidate.success
                              ? `✓ ${requestedBackend} (${requestedLayers}) · ${formatAutotuneCandidateSpeed(candidate.tokensPerSec)} · TTFT ${formatAutotuneCandidateMs(candidate.ttftMs)} · ${formatAutotuneCandidateMs(candidate.durationMs)}`
                              : `✗ ${requestedBackend} (${requestedLayers}) · ${failureLabel}`;

                            const details = [
                              candidate.actualBackendMode ? t('chat.modelControls.runtimeBackendBackend', { backend: actualBackend }) : null,
                              loadedLayers !== null ? t('chat.modelControls.runtimeBackendLoadedLayers', { count: loadedLayers }) : null,
                              initLayers !== null && initLayers !== loadedLayers
                                ? t('chat.modelControls.runtimeBackendInitLayers', { count: initLayers }) : null,
                              deviceCount !== null ? t('chat.modelControls.runtimeBackendDevices', { devices: deviceCount }) : null,
                            ].filter((value): value is string => typeof value === 'string' && value.length > 0);

                            return (
                              <Box key={candidateKey} className="gap-0.5">
                                <Text colorRole="secondary" className="text-sm leading-5  ">
                                  {primaryLine}
                                </Text>

                                {details.length > 0 ? (
                                  <Text colorRole="tertiary" className="text-xs leading-5  ">
                                    {details.join(' • ')}
                                  </Text>
                                ) : null}

                                {failureCategory ? (
                                  <Text colorRole="tertiary" className="text-xs leading-5  ">
                                    {failureCategory}
                                  </Text>
                                ) : null}
                              </Box>
                            );
                          })}
                        </Box>
                      ) : null}

                      {isAutotuneRunning ? (
                        <Box className="mt-3 gap-2">
                          {autotuneProgressStageLabel ? (
                            <Text colorRole="secondary" className="text-sm leading-5  ">
                              {autotuneProgressPercent !== null
                                ? `${autotuneProgressStageLabel} ${autotuneProgressPercent}%`
                                : autotuneProgressStageLabel}
                            </Text>
                          ) : (
                            <Text colorRole="secondary" className="text-sm leading-5  ">
                              {t('chat.modelControls.backendBenchmarkRunning')}
                            </Text>
                          )}

                          {autotuneProgressPercent !== null ? (
                            <ProgressBar valuePercent={autotuneProgressPercent} tone="primary" />
                          ) : null}
                        </Box>
                      ) : null}

                      <Box className="mt-3 flex-row justify-end gap-2">
                        {isAutotuneRunning ? (
                          <ModelParametersSheetButton
                            testID="backend-benchmark-cancel-button"
                            onPress={() => onCancelAutotune?.()}
                            action="secondary"
                            size="sm"
                            disabled={!onCancelAutotune}
                          >
                            <ButtonText>{t('chat.modelControls.backendBenchmarkCancel')}</ButtonText>
                          </ModelParametersSheetButton>
                        ) : (
                          <ModelParametersSheetButton
                            testID="backend-benchmark-run-button"
                            onPress={() => onRunAutotune?.()}
                            action="softPrimary"
                            size="sm"
                            disabled={!canRunAutotune || isAutotuneRunning || !onRunAutotune}
                          >
                            <ButtonText>{t('chat.modelControls.backendBenchmarkRun')}</ButtonText>
                          </ModelParametersSheetButton>
                        )}
                      </Box>
                    </ScreenCard>
                  ) : null}

                  {showAdvancedInferenceControls && engineDiagnostics ? (
                    <ScreenCard tone={shouldHighlightNoGpu ? 'warning' : 'default'} variant="inset" padding="compact">
                      <Text
                        colorRole={shouldHighlightNoGpu ? 'warning' : 'accent'}
                        className="text-xs font-semibold uppercase tracking-wider"
                      >
                        {t('chat.modelControls.runtimeBackendTitle')}
                      </Text>
                      <Box className="mt-1 gap-1">
                      <Text colorRole="secondary" className="text-sm leading-5  ">
                        {t('chat.modelControls.runtimeBackendBackend', { backend: backendLabel })}
                      </Text>

                      {engineDiagnostics.generation ? <GenerationRuntimeDiagnostics value={engineDiagnostics.generation} /> : null}

                      {resolvedLoadedContextSize === null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendNotLoaded')}
                        </Text>
                      ) : null}

                      {engineDiagnostics.requestedBackendPolicy ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendRequestedPolicy', { policy: requestedBackendPolicyLabel })}
                        </Text>
                      ) : null}

                      {engineDiagnostics.effectiveBackendPolicy &&
                      engineDiagnostics.effectiveBackendPolicy !== engineDiagnostics.requestedBackendPolicy ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendEffectivePolicy', { policy: effectiveBackendPolicyLabel })}
                        </Text>
                      ) : null}

                      {!automaticCpu && runtimeRequestedGpuLayers !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendRequestedLayers', { count: runtimeRequestedGpuLayers })}
                        </Text>
                      ) : null}

                      {!automaticCpu && runtimeLoadedGpuLayers !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendLoadedLayers', { count: runtimeLoadedGpuLayers })}
                        </Text>
                      ) : null}

                      {initGpuLayers !== null && initGpuLayers !== runtimeLoadedGpuLayers ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendInitLayers', { count: initGpuLayers })}
                        </Text>
                      ) : null}

                      {initDeviceCount !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendInitDevices', { devices: initDeviceCount })}
                        </Text>
                      ) : null}

                      {backendDeviceCount !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendDevices', { devices: backendDeviceCount })}
                        </Text>
                      ) : null}

                      {initCacheTypeK && initCacheTypeV ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendKvCacheTypes', { k: initCacheTypeK, v: initCacheTypeV })}
                        </Text>
                      ) : null}

                      {initFlashAttnType ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendFlashAttn', {
                            value: initFlashAttnType === 'auto' ? t('chat.modelControls.backendPolicyAuto')
                              : t(initFlashAttnType === 'on' ? 'chat.modelControls.runtimeBackendEnabled' : 'chat.modelControls.runtimeBackendDisabled'),
                          })}
                        </Text>
                      ) : null}

                      {initUseMmap !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendMmap', { value: initUseMmap ? t('chat.modelControls.runtimeBackendEnabled') : t('chat.modelControls.runtimeBackendDisabled') })}
                        </Text>
                      ) : null}

                      {initUseMlock !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendMlock', { value: initUseMlock ? t('chat.modelControls.runtimeBackendEnabled') : t('chat.modelControls.runtimeBackendDisabled') })}
                        </Text>
                      ) : null}

                      {initNParallel !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendParallelSlots', { count: initNParallel })}
                        </Text>
                      ) : null}

                      {initNThreads !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendThreads', { count: initNThreads })}
                        </Text>
                      ) : null}

                      {initCpuMask ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendCpuMask', { mask: initCpuMask })}
                        </Text>
                      ) : null}

                      {initCpuStrict !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendCpuStrict', { value: initCpuStrict ? t('chat.modelControls.runtimeBackendEnabled') : t('chat.modelControls.runtimeBackendDisabled') })}
                        </Text>
                      ) : null}

                      {initNBatch !== null && initNUbatch !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendBatch', { batch: initNBatch, ubatch: initNUbatch })}
                        </Text>
                      ) : null}

                      {initKvUnified !== null ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendKvUnified', { value: initKvUnified ? t('chat.modelControls.runtimeBackendEnabled') : t('chat.modelControls.runtimeBackendDisabled') })}
                        </Text>
                      ) : null}

                      {backendPolicyReasons.length > 0 ? backendPolicyReasons.map((reason, index) => {
                        const localizedReason = t(reason, { defaultValue: reason });
                        return (
                          <Text colorRole="secondary" key={`backend-policy-reason-${index}`} className="text-sm leading-5  ">
                            {t('chat.modelControls.runtimeBackendPolicyReason', { reason: localizedReason })}
                          </Text>
                        );
                      }) : null}

                      {androidGpuInfo?.glRenderer ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendGlRenderer', { value: androidGpuInfo.glRenderer })}
                        </Text>
                      ) : null}

                      {androidGpuInfo?.glVendor ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendGlVendor', { value: androidGpuInfo.glVendor })}
                        </Text>
                      ) : null}

                      {androidGpuInfo?.socModel ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendSocModel', { value: androidGpuInfo.socModel })}
                        </Text>
                      ) : null}

                      {runtimeReason ? (
                        <Text colorRole="secondary" className="text-sm leading-5  ">
                          {t('chat.modelControls.runtimeBackendReason', { reason: runtimeReason })}
                        </Text>
                      ) : null}

                      {backendInitAttempts.length > 0 ? (
                        <Box className="mt-2 gap-1">
                          <Text colorRole="accent" className={accentEyebrowClassName}>
                            {t('chat.modelControls.runtimeBackendAttemptsTitle')}
                          </Text>
                          {backendInitAttempts.map((attempt, index) => {
                            const attemptBackend = attempt.candidate === 'cpu'
                              ? t('chat.modelControls.backendModeCpu')
                              : attempt.candidate === 'gpu'
                                ? t('chat.modelControls.backendModeGpu')
                                : t('chat.modelControls.backendModeNpu');
                            const attemptOutcome = attempt.outcome === 'success'
                              ? t('chat.modelControls.runtimeBackendAttemptOutcomeSuccess')
                              : attempt.outcome === 'error'
                                ? t('chat.modelControls.runtimeBackendAttemptOutcomeError')
                                : t('chat.modelControls.runtimeBackendAttemptOutcomeSkipped');
                            const cpu = attempt.candidate === 'cpu';
                            const attemptDetails = [
                              attemptBackend, attemptOutcome,
                              !cpu ? t('chat.modelControls.runtimeBackendInitLayers', { count: attempt.nGpuLayers }) : null,
                              attempt.deviceCount ? t('chat.modelControls.runtimeBackendDevices', { devices: attempt.deviceCount }) : null,
                              !cpu && typeof attempt.actualGpu === 'boolean'
                                ? t(attempt.actualGpu ? 'chat.modelControls.accelerated' : 'chat.modelControls.unaccelerated') : null,
                              cpu && attempt.outcome === 'success' ? null : failureReason(attempt.failureCategory ?? attempt.reasonNoGPU),
                            ].filter(Boolean).join(' · ');

                            return (
                              <Text colorRole="tertiary" key={`backend-init-attempt-${index}`} className="text-xs leading-5  ">
                                {`${index + 1}. ${attemptDetails}`}
                              </Text>
                            );
                          })}
                        </Box>
                      ) : null}

                      </Box>
                    </ScreenCard>
                  ) : null}

                  {typeof loadedContextSize === 'number' &&
                  Number.isFinite(loadedContextSize) &&
                  !showApplyReload &&
                  loadedContextSize < loadParamsDraft.contextSize ? (
                    <ScreenCard tone="warning" variant="inset" padding="compact">
                      <Text colorRole="warning" className="text-xs font-semibold uppercase tracking-wider  ">
                        {t('chat.modelControls.runtimeMismatchTitle')}
                      </Text>
                      <Text colorRole="secondary" className="mt-1 text-sm leading-5  ">
                        {isSafeModeActive
                          ? t('chat.modelControls.runtimeMismatchDescriptionSafe', {
                              requested: Math.round(loadParamsDraft.contextSize),
                              loaded: Math.round(loadedContextSize),
                            })
                          : t('chat.modelControls.runtimeMismatchDescription', {
                              requested: Math.round(loadParamsDraft.contextSize),
                              loaded: Math.round(loadedContextSize),
                            })}
                      </Text>
                    </ScreenCard>
                  ) : null}

                  {!automaticCpu && runtimeRequestedGpuLayers !== null &&
                  runtimeRequestedGpuLayers > 0 &&
                  runtimeLoadedGpuLayers !== null &&
                  runtimeLoadedGpuLayers < runtimeRequestedGpuLayers &&
                  !showApplyReload ? (
                    <ScreenCard tone="warning" variant="inset" padding="compact">
                      <Text colorRole="warning" className="text-xs font-semibold uppercase tracking-wider  ">
                        {t('chat.modelControls.runtimeGpuMismatchTitle')}
                      </Text>
                      <Text colorRole="secondary" className="mt-1 text-sm leading-5  ">
                        {isSafeModeActive
                          ? t('chat.modelControls.runtimeGpuMismatchDescriptionSafe', {
                              requested: Math.round(runtimeRequestedGpuLayers),
                              loaded: Math.round(runtimeLoadedGpuLayers),
                            })
                          : t('chat.modelControls.runtimeGpuMismatchDescription', {
                              requested: Math.round(runtimeRequestedGpuLayers),
                              loaded: Math.round(runtimeLoadedGpuLayers),
                            })}
                      </Text>
                    </ScreenCard>
                  ) : null}

                  <ScreenStack gap="default">
                    {mtpSupported ? (
                      <>
                        <SegmentedControlRow
                          label={t('chat.modelControls.mtp')}
                          description={t('chat.modelControls.mtpDescription')}
                          options={[
                            {
                              key: 'off',
                              label: t('chat.modelControls.mtpOff'),
                              testID: 'mtp-toggle-off',
                            },
                            {
                              key: 'on',
                              label: t('chat.modelControls.mtpOn'),
                              testID: 'mtp-toggle-on',
                            },
                          ]}
                          activeKey={mtpEnabled ? 'on' : 'off'}
                          onChange={(key) => onChangeMtpEnabled?.(key === 'on')}
                          variant="embedded"
                          disabled={!onChangeMtpEnabled || isApplyingReload}
                          helperText={mtpStatusText}
                        />

                        {mtpDiagnostics ? (
                          <ScreenCard
                            testID="mtp-runtime-telemetry-card"
                            tone={mtpDiagnostics.fallbackReason ? 'warning' : 'default'}
                            variant="inset"
                            padding="compact"
                          >
                            <Text colorRole="accent" className={accentEyebrowClassName}>
                              {t('chat.modelControls.mtpTelemetryTitle')}
                            </Text>
                            <Text colorRole="secondary"
                              testID="mtp-runtime-status"
                              className="mt-1 text-sm leading-5  "
                            >
                              {t('chat.modelControls.mtpStatusValue', { status: mtpStatusText })}
                            </Text>
                            {mtpLastCompletion ? (
                              <Box className="mt-1 gap-1">
                                <Text colorRole="secondary" testID="mtp-runtime-draft-counters" className="text-sm leading-5  ">
                                  {t('chat.modelControls.mtpDraftAcceptance', {
                                    accepted: mtpLastCompletion.mtp.draftTokensAccepted,
                                    drafted: mtpLastCompletion.mtp.draftTokens,
                                    percent: typeof mtpLastCompletion.mtp.acceptanceRate === 'number'
                                      ? Math.round(mtpLastCompletion.mtp.acceptanceRate * 100)
                                      : 0,
                                  })}
                                </Text>
                                {typeof mtpLastCompletion.predictedPerSecond === 'number' ? (
                                  <Text colorRole="secondary" testID="mtp-runtime-native-speed" className="text-sm leading-5  ">
                                    {t('chat.modelControls.mtpNativeSpeed', {
                                      speed: formatDisplayDecimal(mtpLastCompletion.predictedPerSecond, 2, language),
                                    })}
                                  </Text>
                                ) : null}
                                {typeof mtpLastCompletion.timeToFirstTokenMs === 'number' ? (
                                  <Text colorRole="secondary" testID="mtp-runtime-ttft" className="text-sm leading-5  ">
                                    {t('chat.modelControls.mtpTtft', {
                                      milliseconds: Math.round(mtpLastCompletion.timeToFirstTokenMs),
                                    })}
                                  </Text>
                                ) : null}
                              </Box>
                            ) : null}
                            {typeof mtpMemoryDeltaBytes === 'number' ? (
                              <Text colorRole="secondary" testID="mtp-runtime-memory-delta" className="mt-1 text-sm leading-5  ">
                                {t('chat.modelControls.mtpMemoryDelta', {
                                  memory: formatMebibytes(mtpMemoryDeltaBytes, language),
                                })}
                              </Text>
                            ) : null}
                            {typeof mtpDiagnostics.draftModelBytes === 'number' ? (
                              <Text colorRole="tertiary" className="mt-1 text-xs leading-5  ">
                                {t('chat.modelControls.mtpDraftSize', {
                                  memory: formatMebibytes(mtpDiagnostics.draftModelBytes, language),
                                })}
                              </Text>
                            ) : null}
                          </ScreenCard>
                        ) : null}
                      </>
                    ) : null}

                    <SliderRow
                      label={t('chat.modelControls.contextWindow')}
                      description={t('chat.modelControls.contextWindowDescription')}
                      valueLabel={t('chat.modelControls.tokenCountShort', { value: Math.round(displayedContextSize) })}
                      minLabel="512"
                      maxLabel={`${resolvedContextWindowCeiling}`}
                      minimumValue={MIN_CONTEXT_WINDOW_TOKENS}
                      maximumValue={resolvedContextWindowCeiling}
                      step={512}
                      value={displayedContextSize}
                      onValueChange={(value) => onChangeLoadParams({ contextSize: Math.round(value) })}
                      onReset={() => onResetLoadField('contextSize')}
                      isResetDisabled={displayedContextSize === defaultContextSize}
                      variant="embedded"
                    />

                    {showOffloadLayerControls ? (
                      <SliderRow
                        label={t('chat.modelControls.gpuLayers')}
                        description={gpuLayersRowDescription}
                        valueLabel={t('chat.modelControls.gpuLayersValue', { count: Math.round(displayedGpuLayers) })}
                        minLabel="0"
                        maxLabel={`${resolvedGpuLayersCeiling}`}
                        minimumValue={0}
                        maximumValue={resolvedGpuLayersCeiling}
                        step={1}
                        value={displayedGpuLayers}
                        onValueChange={(value) => onChangeLoadParams({ gpuLayers: Math.round(value) })}
                        onReset={() => onResetLoadField('gpuLayers')}
                        isResetDisabled={displayedGpuLayers === defaultGpuLayers}
                        disabled={isGpuLayersDisabled}
                        variant="embedded"
                      />
                    ) : null}

                    {shouldShowBackendPolicyControls ? (
                      <SegmentedControlRow
                        label={t('chat.modelControls.backendPolicy')}
                        description={t('chat.modelControls.backendPolicyDescription')}
                        options={backendPolicyOptions}
                        activeKey={displayedBackendPolicy}
                        onChange={(key) => onChangeLoadParams({
                          backendPolicy: key === 'auto' ? undefined : (key as ModelLoadParameters['backendPolicy']),
                        })}
                        onReset={() => onResetLoadField('backendPolicy')}
                        isResetDisabled={normalizedBackendPolicy === normalizedDefaultBackendPolicy}
                        variant="embedded"
                      />
                    ) : null}

                    <SegmentedControlRow
                      label={t('chat.modelControls.kvCache')}
                      description={t('chat.modelControls.kvCacheDescription')}
                      options={[
                        { key: 'auto', label: t('chat.modelControls.kvCacheAuto') },
                        { key: 'f16', label: 'f16' },
                        { key: 'q8_0', label: 'q8_0' },
                        { key: 'q4_0', label: 'q4_0' },
                      ]}
                      activeKey={displayedKvCacheType}
                      onChange={(key) => onChangeLoadParams({ kvCacheType: key as ModelLoadParameters['kvCacheType'] })}
                      onReset={() => onResetLoadField('kvCacheType')}
                      isResetDisabled={displayedKvCacheType === defaultKvCacheType}
                      variant="embedded"
                    />
                  </ScreenStack>
                </ScreenStack>
              </ScreenCard>
            </Box>

            {shouldInlineFooterInScroll ? footerContent : null}
          </ScrollView>

          {shouldInlineFooterInScroll ? null : footerContent}
        </ScreenSheet>
      </ScreenModalOverlay>
  );
}

const styles = StyleSheet.create({
  sheet: {
    minHeight: 0,
    flexShrink: 1,
  },
  scroll: {
    alignSelf: 'stretch',
    backgroundColor: 'transparent',
    flexGrow: 0,
    minHeight: screenLayoutMetrics.sheetMinimumScrollableContentHeight,
    flexShrink: 1,
  },
  scrollContent: {
    backgroundColor: 'transparent',
    paddingBottom: screenLayoutMetrics.sheetBottomInset,
  },
});
