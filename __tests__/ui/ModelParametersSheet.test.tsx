import React from 'react';
import type { EngineBackendInitAttempt, EngineDiagnostics } from '../../src/types/models';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { ModelParametersSheet } from '../../src/components/ui/ModelParametersSheet';
import russian from '../../src/i18n/locales/ru.json';
import english from '../../src/i18n/locales/en.json';
import * as keyboard from '../../src/components/ui/ModalKeyboardBoundary';
import { getNativeBottomSafeAreaInset, getNativeSafeAreaInset } from '../../src/utils/safeArea';
import { motionTokens, screenLayoutMetrics } from '../../src/utils/themeTokens';

let mockSafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const mockScrollTo = jest.fn();

jest.mock('../../src/components/ui/scroll-view', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const { ScrollView } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ScrollView: R.forwardRef(function MockParametersScroll(props: import('react-native').ScrollViewProps, ref) {
      R.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }), []);
      return R.createElement(ScrollView, props);
    }),
  };
});

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');

  Object.defineProperty(actual, 'useWindowDimensions', {
    configurable: true,
    value: jest.fn(() => ({
      width: 390,
      height: 800,
      scale: 1,
      fontScale: 1,
    })),
  });

  return actual;
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mockSafeAreaInsets,
}));

jest.mock('../../src/providers/ThemeProvider', () => {
  const { resolveTheme } = jest.requireActual('../../src/design-system/themes/resolver');

  return {
    useTheme: () => {
      const resolvedTheme = resolveTheme('default', 'light');
      return {
        resolvedTheme,
        colors: {
          ...resolvedTheme.colors,
        primaryStrong: '#3211d4',
        borderStrong: '#cbd5e1',
        },
      };
    },
  };
});

jest.mock('../../src/components/ui/MaterialSymbols', () => {
  return {
    MaterialSymbols: () => null,
  };
});

jest.mock('../../src/services/GpuInfoService', () => ({
  getAndroidGpuInfo: jest.fn(() => new Promise(() => {})),
}));

const reactI18nextMock = jest.requireMock('react-i18next') as {
  __setMockLanguage: (language: string) => void;
  __setTranslationOverride: (key: string, value: string, nextLanguage?: string) => void;
  __resetTranslations: () => void;
};
const useWindowDimensionsMock = useWindowDimensions as jest.MockedFunction<typeof useWindowDimensions>;

interface TestInstanceWithParent {
  props: { testID?: string };
  parent: TestInstanceWithParent | null;
}

function hasAncestorWithTestId(instance: TestInstanceWithParent, testID: string) {
  let parent = instance.parent;

  while (parent) {
    if (parent.props.testID === testID) {
      return true;
    }

    parent = parent.parent;
  }

  return false;
}

const baseGenerationParams = {
  temperature: 0.7,
  topP: 0.9,
  topK: 40,
  minP: 0.05,
  repetitionPenalty: 1,
  maxTokens: 512,
  reasoningEffort: 'auto' as const,
  seed: null,
};

const baseLoadParams = {
  contextSize: 4096,
  gpuLayers: 12,
  kvCacheType: 'f16' as const,
  backendPolicy: undefined,
};

function renderSheet(overrides: Partial<React.ComponentProps<typeof ModelParametersSheet>> = {}) {
  return render(
    <ModelParametersSheet
      visible
      modelId="author/model-q4"
      modelLabel="Test Model"
      params={baseGenerationParams}
      defaultParams={baseGenerationParams}
      loadParamsDraft={baseLoadParams}
      defaultLoadParams={baseLoadParams}
      recommendedGpuLayers={12}
      applyAction="reload"
      applyButtonLabel="Apply & reload"
      canApplyReload
      isApplyingReload={false}
      showApplyReload={false}
      showAdvancedInferenceControls
      onClose={jest.fn()}
      onChangeParams={jest.fn()}
      onChangeLoadParams={jest.fn()}
      onResetParamField={jest.fn()}
      onResetLoadField={jest.fn()}
      onReset={jest.fn()}
      onApplyReload={jest.fn()}
      {...overrides}
    />,
  );
}

function setRussianUnitsForTest() {
  reactI18nextMock.__setMockLanguage('ru');
  for (const unit of ['tokenCountShort', 'tokenSpeedShort', 'millisecondsShort'] as const) {
    reactI18nextMock.__setTranslationOverride(`chat.modelControls.${unit}`, russian.chat.modelControls[unit], 'ru');
  }
}

describe('ModelParametersSheet', () => {
  beforeEach(() => {
    mockSafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
    useWindowDimensionsMock.mockReturnValue({
      width: 390,
      height: 800,
      scale: 1,
      fontScale: 1,
    });
    reactI18nextMock.__resetTranslations();
    reactI18nextMock.__setTranslationOverride('chat.modelControls.reasoningUnsupported', 'Reasoning unavailable');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.reasoningRequired', 'Reasoning required');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.gpuLayersValue', 'GPU {{count}}');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.tokenCountShort', '{{value}} tok');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.gpuLayersDisabledDescription', 'GPU layers disabled on CPU');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.runtimeLoadedValue', 'Loaded context {{contextSize}} gpu {{gpuLayers}}');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.backendBenchmarkProgressLoading', 'Loading {{backend}} {{index}}/{{total}}');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpStatusNextLoad', 'Enabled for next load');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpStatusActive', 'Active');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpStatusMemoryFallback', 'Memory fallback');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpStatusValue', 'Status: {{status}}');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpDraftAcceptance', 'Accepted {{accepted}}/{{drafted}} ({{percent}}%)');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpNativeSpeed', 'Native {{speed}} tok/s');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpTtft', 'TTFT {{milliseconds}} ms');
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpMemoryDelta', 'Memory {{memory}}');
  });

  it('keeps the five reasoning labels readable instead of fitting them into equal slices', () => {
    const screen = renderSheet({ supportsReasoning: true });
    for (const key of ['off', 'auto', 'low', 'medium', 'high']) {
      const option = screen.getByTestId(`reasoning-effort-${key}`);
      expect(StyleSheet.flatten(option.props.style).minHeight).toBeGreaterThanOrEqual(44);
      expect(option.props.accessibilityLabel).toBeTruthy();
    }
  });

  describe('CPU selection and accelerator diagnostics', () => {
    const cpu: EngineBackendInitAttempt = {
      candidate: 'cpu', nGpuLayers: 0, contextSize: 4096, cacheTypeK: 'f16', cacheTypeV: 'f16',
      stateCacheBudgetMb: 0, stateCacheMaxCheckpoints: 0, stateCacheEnabled: false, stateCacheEligibility: 'unknown',
      stateCachePolicyReason: 'unknown', stateCachePolicyVersion: 1, promptStateCacheBytes: 0, speculativeEnabled: true,
      profileSource: 'cpu_fallback', probableOom: false, durationMs: 123, outcome: 'success',
      actualGpu: false, reasonNoGPU: 'native_error',
    };
    const diagnostics: EngineDiagnostics = {
      backendMode: 'cpu', backendDevices: [], requestedBackendPolicy: 'auto', requestedGpuLayers: 25,
      loadedGpuLayers: 0, actualGpuAccelerated: false, backendInitAttempts: [cpu], reasonNoGPU: 'native_error',
    };
    const base = {
      isGpuBackendAvailable: false, isNpuBackendAvailable: false, isBackendDiscoveryUnavailable: false,
      loadedContextSize: 4096, loadedGpuLayers: 0, engineDiagnostics: diagnostics,
    };
    it('explains an automatic CPU choice once and avoids suggesting that a successful load failed', () => {
      const screen = renderSheet(base);
      expect(screen.getByTestId('model-parameters-auto-cpu')).toBeTruthy();
      expect(screen.queryByText('chat.modelControls.runtimeBackendRequestedLayers')).toBeNull();
      expect(screen.queryByText('chat.modelControls.runtimeBackendLoadedLayers')).toBeNull();
      expect(screen.queryByText('chat.modelControls.runtimeGpuMismatchTitle')).toBeNull();
      expect(screen.queryByText('chat.modelControls.runtimeBackendReason')).toBeNull();
      expect(screen.queryByText(/native_error|layers=|gpu=no/)).toBeNull();
    });
    it.each([
      { isSafeModeActive: true },
      { isBackendDiscoveryUnavailable: true },
      { isGpuBackendAvailable: true },
      { isNpuBackendAvailable: true },
      { engineDiagnostics: { ...diagnostics, requestedBackendPolicy: 'gpu' as const } },
    ])('preserves the warning for an unexpected change or unknown device list (%#)', overrides => {
      const screen = renderSheet({ ...base, ...overrides });
      expect(screen.queryByTestId('model-parameters-auto-cpu')).toBeNull();
      expect(screen.getByText('chat.modelControls.runtimeGpuMismatchTitle')).toBeTruthy();
    });
    it('keeps a failed accelerator attempt visible in the selected language', () => {
      reactI18nextMock.__setMockLanguage('ru');
      const failure = 'Недостаточно памяти';
      reactI18nextMock.__setTranslationOverride('chat.modelControls.backendFailure.out_of_memory', failure, 'ru');
      const screen = renderSheet({ ...base, engineDiagnostics: { ...diagnostics, backendInitAttempts: [
        { ...cpu, candidate: 'gpu', nGpuLayers: 25, outcome: 'error', failureCategory: 'out_of_memory' }, cpu,
      ] } });
      expect(screen.getByText('chat.modelControls.runtimeGpuMismatchTitle')).toBeTruthy();
      expect(screen.getByText(new RegExp(failure))).toBeTruthy();
    });
  });

  it('shows backend policy controls on GPU-only devices', () => {
    const screen = renderSheet({
      isGpuBackendAvailable: true,
      isNpuBackendAvailable: false,
      isBackendDiscoveryUnavailable: false,
    });

    expect(screen.getByTestId('backend-policy-auto')).toBeTruthy();
    expect(screen.getByTestId('backend-policy-cpu')).toBeTruthy();
    expect(screen.getByTestId('backend-policy-gpu')).toBeTruthy();
    expect(screen.queryByTestId('backend-policy-npu')).toBeNull();
  });

  it('jumps to the measured load section after expansion and follows manual scrolling', () => {
    const screen = renderSheet();
    const load = screen.getByTestId('model-parameters-load');
    const responses = screen.getByTestId('model-parameters-responses');
    const loadSection = screen.getByTestId('model-parameters-load-section');
    const scroll = screen.getByTestId('model-parameters-sheet-scroll');
    expect(hasAncestorWithTestId(load, 'model-parameters-sheet-fixed-header')).toBe(true);
    expect(hasAncestorWithTestId(loadSection, 'model-parameters-sheet-scroll')).toBe(true);
    expect(responses.props.accessibilityState.selected).toBe(true);
    mockScrollTo.mockClear();
    fireEvent.press(load);
    expect(mockScrollTo).not.toHaveBeenCalled();
    for (const y of [825, 1650]) {
      fireEvent(loadSection, 'layout', { nativeEvent: { layout: { y } } });
      fireEvent.press(load);
      expect(mockScrollTo).toHaveBeenLastCalledWith({ y, animated: false });
      fireEvent.scroll(scroll, { nativeEvent: { contentOffset: { y } } });
      expect(load.props.accessibilityState.selected).toBe(true);
      fireEvent.press(responses);
      expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
      fireEvent.scroll(scroll, { nativeEvent: { contentOffset: { y: 10 } } });
      expect(responses.props.accessibilityState.selected).toBe(true);
    }
  });

  it('uses the field name on individual reset buttons and only resets the chosen field', () => {
    const onResetParamField = jest.fn();
    reactI18nextMock.__setTranslationOverride('chat.modelControls.resetField', 'Reset {{field}}');
    const screen = renderSheet({
      params: { ...baseGenerationParams, reasoningEffort: 'low' }, onResetParamField,
    });
    fireEvent.press(screen.getByLabelText('Reset chat.modelControls.reasoning'));
    expect(onResetParamField).toHaveBeenCalledTimes(1);
    expect(onResetParamField).toHaveBeenCalledWith('reasoningEffort');
  });

  it.each(['docked', 'short'] as const)('keeps space to edit with a %s keyboard and pending changes', mode => {
    const keyboardMode = jest.spyOn(keyboard, 'useKeyboardViewportMode').mockReturnValue(mode);
    try {
      const screen = renderSheet({ showApplyReload: true });
      expect(screen.queryByTestId('model-parameter-sections')).toBeNull();
      expect(Boolean(screen.queryByTestId('model-parameters-sheet-fixed-header'))).toBe(mode !== 'short');
      expect(hasAncestorWithTestId(screen.getByTestId('model-apply-footer'), 'model-parameters-sheet-scroll')).toBe(true);
      const scroll = screen.getByTestId('model-parameters-sheet-scroll');
      expect(StyleSheet.flatten(scroll.props.style).minHeight).toBe(0);
      expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
      expect(StyleSheet.flatten(scroll.props.style).maxHeight).toBeUndefined();
    } finally {
      keyboardMode.mockRestore();
    }
  });

  it('never reserves stale fixed header height after the keyboard shortens the dialog', () => {
    const keyboardMode = jest.spyOn(keyboard, 'useKeyboardViewportMode').mockReturnValue('normal');
    try {
      const view = renderSheet();
      const header = view.getByTestId('model-parameters-sheet-fixed-header');
      fireEvent(header, 'layout', { nativeEvent: { layout: { height: 160 } } });
      keyboardMode.mockReturnValue('short');
      mockSafeAreaInsets = { top: 24, bottom: 0, left: 0, right: 0 };
      useWindowDimensionsMock.mockReturnValue({ width: 640, height: 220, scale: 1, fontScale: 1 });
      fireEvent(header, 'layout', { nativeEvent: { layout: { height: 161 } } });
      expect(view.queryByTestId('model-parameters-sheet-fixed-header')).toBeNull();
      const style = StyleSheet.flatten(view.getByTestId('model-parameters-sheet-scroll').props.style);
      expect(style).toMatchObject({ minHeight: 0, flexShrink: 1 });
      expect(style.maxHeight).toBeUndefined();
    } finally {
      keyboardMode.mockRestore();
    }
  });

  it.each([
    ['en', english, 'Save load profile'],
    ['ru', russian, 'Сохранить настройки'],
  ] as const)('shows the active model and the current load action in %s', (language, locale, action) => {
    reactI18nextMock.__setMockLanguage(language);
    const pattern = locale.chat.modelControls.descriptionForModel;
    reactI18nextMock.__setTranslationOverride('chat.modelControls.descriptionForModel', pattern, language);
    const screen = renderSheet({
      applyAction: 'save',
      applyButtonLabel: action,
    });

    expect(screen.getAllByText('Test Model')).toHaveLength(1);
    const description = screen.getByText(pattern.replace('{{loadAction}}', action));
    expect(hasAncestorWithTestId(description, 'model-parameters-load-section')).toBe(true);
  });

  it.each([
    ['en', english, 'Tokens evaluated: 91 · generated: 1', 'Tokens reused from the previous turn: 1',
      'Tokens with saved probabilities: 1.'],
    ['ru', russian, 'Токенов обработано — 91 · создано — 1', 'Токенов из предыдущего запроса — 1',
      'Токенов с сохранёнными вероятностями — 1.'],
  ] as const)('labels a single generated token and reused prefix in %s', (language, locale, total, reused, saved) => {
    reactI18nextMock.__setMockLanguage(language);
    for (const key of ['tokens', 'reusedPrompt', 'retained'] as const) {
      reactI18nextMock.__setTranslationOverride(`generationDiagnostics.${key}`, locale.generationDiagnostics[key], language);
    }
    const screen = renderSheet({
      engineDiagnostics: { backendMode: 'cpu', backendDevices: [],
        generation: {
          outputMode: 'text', templateSource: 'model', formatter: 'jinja', nProbs: 1,
          prefill: false, hasPrefillText: false, probabilities: { retainedTokens: 1, truncated: false },
          reusedPromptTokens: 1, timings: { tokensEvaluated: 91, tokensPredicted: 1 },
        },
      },
    });
    expect(screen.getByTestId('generation-runtime-tokens')).toHaveTextContent(total);
    expect(screen.getByTestId('generation-runtime-reused')).toHaveTextContent(reused);
    expect(screen.getByTestId('generation-runtime-retained')).toHaveTextContent(saved);
  });

  it('shows the last runtime generation independently of newly selected controls', () => {
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.format', '{{mode}} / {{source}} / {{formatter}}');
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.probabilities', 'Candidates {{count}}');
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.retained', 'Retained {{count}} {{suffix}}');
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.tokens', 'Prompt {{prompt}}, generated {{generated}}');
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.promptSpeed', 'Prompt {{speed}} tokens/s');
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.generationSpeed', 'Generation {{speed}} tokens/s');
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.ttft', 'First token {{milliseconds}} ms');
    const screen = renderSheet({ params: { ...baseGenerationParams, nProbs: 0, output: { mode: 'text' } },
      engineDiagnostics: { backendMode: 'cpu', backendDevices: [], generation: {
        outputMode: 'json_schema', templateSource: 'custom', formatter: 'jinja', nProbs: 10,
        prefill: false, hasPrefillText: true, probabilities: { retainedTokens: 128, truncated: true },
        timings: { tokensEvaluated: 33, tokensPredicted: 140, promptPerSecond: 21.5, predictedPerSecond: 0, timeToFirstTokenMs: 0 },
      } } });
    expect(screen.getByTestId('generation-runtime-format')).toHaveTextContent('advancedGeneration.choices.json_schema / generationDiagnostics.source.custom / generationDiagnostics.formatter.jinja');
    expect(screen.getByTestId('generation-runtime-probabilities')).toHaveTextContent('Candidates 10');
    expect(screen.getByTestId('generation-runtime-retained')).toHaveTextContent('Retained 128 generationDiagnostics.truncated');
    expect(screen.getByTestId('generation-runtime-tokens')).toHaveTextContent('Prompt 33, generated 140');
    expect(screen.getByTestId('generation-runtime-prompt-speed')).toHaveTextContent('Prompt 21.50 tokens/s');
    expect(screen.getByTestId('generation-runtime-generation-speed')).toHaveTextContent('Generation 0.00 tokens/s');
    expect(screen.getByTestId('generation-runtime-ttft')).toHaveTextContent('First token 0 ms');
    expect(screen.getByRole('header', { name: 'generationDiagnostics.title' })).toBeTruthy();
  });

  it('does not infer completed runtime diagnostics from selected generation controls', () => {
    const screen = renderSheet({ params: { ...baseGenerationParams, nProbs: 10, output: { mode: 'json_object' } },
      engineDiagnostics: { backendMode: 'cpu', backendDevices: [] } });
    expect(screen.queryByTestId('generation-runtime-diagnostics')).toBeNull();
  });

  it('shows the MTP control only for supported models and forwards On/Off changes', () => {
    const onChangeMtpEnabled = jest.fn();
    const screen = renderSheet({
      mtpSupported: true,
      mtpArtifactReady: true,
      mtpEnabled: true,
      onChangeMtpEnabled,
    });

    expect(screen.getByTestId('mtp-toggle-on')).toBeTruthy();
    expect(screen.getByText('Enabled for next load')).toBeTruthy();

    fireEvent.press(screen.getByTestId('mtp-toggle-off'));
    expect(onChangeMtpEnabled).toHaveBeenCalledWith(false);

    const unsupported = renderSheet({ mtpSupported: false });
    expect(unsupported.queryByTestId('mtp-toggle-on')).toBeNull();
  });

  it('prefers measured resident memory over a frozen PSS and skips single-token rates', () => {
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.ttft', 'First token {{milliseconds}} ms');
    const timings = { tokensPredicted: 1, tokensEvaluated: 33, timeToFirstTokenMs: 850, predictedPerSecond: 894.5 };
    const screen = renderSheet({
      mtpSupported: true, mtpArtifactReady: true, mtpEnabled: true, onChangeMtpEnabled: jest.fn(),
      engineDiagnostics: { backendMode: 'cpu', backendDevices: [],
        generation: { outputMode: 'gbnf', formatter: 'jinja', templateSource: 'model', nProbs: 0,
          prefill: false, hasPrefillText: false, timings },
        speculativeDecoding: {
          configured: true, enabled: true, active: true, mode: 'draft_model', maxDraftTokens: 3,
          memory: { modelInitPssDeltaBytes: 0, modelInitResidentDeltaBytes: 128 * 1024 * 1024 },
          lastCompletion: { ...timings, mtp: { requested: true, attempted: true, fallbackUsed: false,
            draftTokens: 1, draftTokensAccepted: 0 } },
        },
      },
    });
    expect(screen.getByTestId('mtp-runtime-memory-delta')).toHaveTextContent('Memory 128.0 MiB');
    expect(screen.queryByTestId('generation-runtime-generation-speed')).toBeNull();
    expect(screen.queryByTestId('mtp-runtime-native-speed')).toBeNull();
    expect(screen.getByTestId('generation-runtime-ttft')).toHaveTextContent('First token 850 ms');
    expect(screen.getByTestId('mtp-runtime-ttft')).toHaveTextContent('TTFT 850 ms');
  });

  it('distinguishes active MTP from a media reply that did not use it', () => {
    reactI18nextMock.__setTranslationOverride('chat.modelControls.mtpLastNotUsed', 'No MTP in the last reply');
    const screen = renderSheet({
      mtpSupported: true, mtpArtifactReady: true, mtpEnabled: true, onChangeMtpEnabled: jest.fn(),
      engineDiagnostics: { backendMode: 'cpu', backendDevices: [],
        speculativeDecoding: {
          configured: true, enabled: true, active: true, mode: 'draft_model', maxDraftTokens: 3,
          lastCompletion: { tokensEvaluated: 50, tokensPredicted: 12, mtp: {
            requested: true, attempted: false, fallbackUsed: false, draftTokens: 0, draftTokensAccepted: 0,
          } },
        },
      },
    });
    expect(screen.getByTestId('mtp-runtime-status')).toHaveTextContent('Status: Active');
    expect(screen.getByTestId('mtp-runtime-draft-counters')).toHaveTextContent('No MTP in the last reply');
  });

  it('renders native MTP counters, throughput, TTFT, and measured memory delta', () => {
    const screen = renderSheet({
      mtpSupported: true,
      mtpArtifactReady: true,
      mtpEnabled: true,
      onChangeMtpEnabled: jest.fn(),
      engineDiagnostics: {
        backendMode: 'cpu',
        backendDevices: [],
        speculativeDecoding: {
          configured: true,
          enabled: true,
          active: true,
          mode: 'draft_model',
          maxDraftTokens: 3,
          memory: {
            modelInitPssDeltaBytes: 64 * 1024 * 1024,
          },
          lastCompletion: {
            tokensPredicted: 100,
            tokensEvaluated: 20,
            predictedPerSecond: 6.5,
            timeToFirstTokenMs: 910,
            mtp: {
              requested: true,
              attempted: true,
              fallbackUsed: false,
              draftTokens: 40,
              draftTokensAccepted: 18,
              acceptanceRate: 0.45,
            },
          },
        },
      },
    });

    expect(screen.getByTestId('mtp-runtime-status')).toHaveTextContent('Status: Active');
    expect(screen.getByTestId('mtp-runtime-draft-counters')).toHaveTextContent('Accepted 18/40 (45%)');
    expect(screen.getByTestId('mtp-runtime-native-speed')).toHaveTextContent('Native 6.50 tok/s');
    expect(screen.getByTestId('mtp-runtime-ttft')).toHaveTextContent('TTFT 910 ms');
    expect(screen.getByTestId('mtp-runtime-memory-delta')).toHaveTextContent('Memory 64.0 MiB');
  });

  it('displays localized numbers for model settings, throughput and MTP memory', () => {
    setRussianUnitsForTest();
    for (const key of ['mtpMemoryDelta', 'mtpDraftSize', 'mtpNativeSpeed'] as const) {
      reactI18nextMock.__setTranslationOverride(`chat.modelControls.${key}`, russian.chat.modelControls[key], 'ru');
    }
    reactI18nextMock.__setTranslationOverride('generationDiagnostics.promptSpeed', russian.generationDiagnostics.promptSpeed, 'ru');
    const screen = renderSheet({
      mtpSupported: true, mtpArtifactReady: true, mtpEnabled: true, onChangeMtpEnabled: jest.fn(),
      engineDiagnostics: { backendMode: 'cpu', backendDevices: [],
        generation: {
          outputMode: 'text', templateSource: 'custom', formatter: 'jinja', nProbs: 0,
          prefill: false, hasPrefillText: false,
          timings: { tokensEvaluated: 33, tokensPredicted: 40, promptPerSecond: 21.5, predictedPerSecond: 6.5, timeToFirstTokenMs: 123 },
        },
        speculativeDecoding: {
          configured: true, enabled: true, active: true, mode: 'draft_model', maxDraftTokens: 3,
          draftModelBytes: 8 * 1024 * 1024, memory: { modelInitPssDeltaBytes: 64.5 * 1024 * 1024 },
          lastCompletion: {
            tokensPredicted: 40, tokensEvaluated: 33, predictedPerSecond: 6.5, timeToFirstTokenMs: 123,
            mtp: { requested: true, attempted: true, fallbackUsed: false, draftTokens: 10, draftTokensAccepted: 6, acceptanceRate: 0.6 },
          },
        },
      },
    });
    expect(screen.getByText('0,7')).toBeTruthy();
    expect(screen.getByTestId('generation-runtime-prompt-speed')).toHaveTextContent('Обработка запроса — 21,50 ток/с');
    expect(screen.getByTestId('mtp-runtime-native-speed')).toHaveTextContent('Нативная скорость генерации: 6,50 ток/с');
    expect(screen.getByTestId('mtp-runtime-memory-delta')).toHaveTextContent('Изменение ОЗУ при запуске модели — 64,5 МиБ');
    expect(screen.getByText(/8,0 МиБ/)).toBeTruthy();
  });

  it('reports a memory fallback instead of claiming MTP is active', () => {
    const screen = renderSheet({
      mtpSupported: true,
      mtpArtifactReady: true,
      mtpEnabled: true,
      onChangeMtpEnabled: jest.fn(),
      engineDiagnostics: {
        backendMode: 'cpu',
        backendDevices: [],
        speculativeDecoding: {
          configured: true,
          enabled: true,
          active: false,
          fallbackReason: 'memory_budget',
        },
      },
    });

    expect(screen.getByTestId('mtp-runtime-status')).toHaveTextContent('Status: Memory fallback');
  });

  it('disables reasoning controls when the model does not support reasoning', () => {
    const onChangeParams = jest.fn();
    const screen = renderSheet({
      supportsReasoning: false,
      onChangeParams,
    });

    expect(screen.getByText('Reasoning unavailable')).toBeTruthy();

    fireEvent.press(screen.getByTestId('reasoning-effort-low'));

    expect(onChangeParams).not.toHaveBeenCalled();
  });

  it('removes the off reasoning option when reasoning is required', () => {
    const screen = renderSheet({ requiresReasoning: true });

    expect(screen.queryByTestId('reasoning-effort-off')).toBeNull();
    expect(screen.getByText('Reasoning required')).toBeTruthy();
  });

  it('switches from random to a fixed default seed', () => {
    const onChangeParams = jest.fn();
    const screen = renderSheet({ onChangeParams });

    fireEvent.press(screen.getByLabelText('chat.modelControls.seedFixed'));

    expect(onChangeParams).toHaveBeenCalledWith({ seed: 42 });
  });

  it('restores the previous seed when editing ends with blank or invalid text', () => {
    const screen = renderSheet({
      params: { ...baseGenerationParams, seed: 7 },
    });
    const input = screen.getByPlaceholderText('chat.modelControls.seedValue');

    fireEvent.changeText(input, '');
    fireEvent(input, 'endEditing', { nativeEvent: { text: '' } });
    expect(screen.getByDisplayValue('7')).toBeTruthy();

    fireEvent.changeText(input, 'abc');
    fireEvent(input, 'endEditing', { nativeEvent: { text: 'abc' } });
    expect(screen.getByDisplayValue('7')).toBeTruthy();
  });

  it('clamps fixed seed input to the supported integer range', () => {
    const onChangeParams = jest.fn();
    const screen = renderSheet({
      params: { ...baseGenerationParams, seed: 5 },
      onChangeParams,
    });
    const input = screen.getByPlaceholderText('chat.modelControls.seedValue');

    fireEvent.changeText(input, '999999999999');
    fireEvent(input, 'endEditing', { nativeEvent: { text: '999999999999' } });

    expect(onChangeParams).toHaveBeenCalledWith({ seed: 2147483647 });
    expect(screen.getByDisplayValue('2147483647')).toBeTruthy();
  });

  it('hides backend controls when backend discovery is unavailable', () => {
    const screen = renderSheet({
      isGpuBackendAvailable: false,
      isNpuBackendAvailable: false,
      isBackendDiscoveryUnavailable: true,
    });

    expect(screen.queryByTestId('backend-policy-auto')).toBeNull();
    expect(screen.queryByText('chat.modelControls.gpuLayers')).toBeNull();
  });

  it('keeps GPU backend controls visible when runtime diagnostics report GPU support', () => {
    const screen = renderSheet({
      isGpuBackendAvailable: false,
      isNpuBackendAvailable: false,
      isBackendDiscoveryUnavailable: true,
      engineDiagnostics: {
        backendMode: 'gpu',
        backendDevices: ['opencl'],
        loadedGpuLayers: 4,
      } as any,
    });

    expect(screen.getByTestId('backend-policy-gpu')).toBeTruthy();
    expect(screen.getByText('chat.modelControls.gpuLayers')).toBeTruthy();
  });

  it('uses the loaded load profile when there are no pending reload changes', () => {
    const screen = renderSheet({
      loadParamsDraft: {
        ...baseLoadParams,
        contextSize: 8192,
        gpuLayers: 20,
      },
      loadedContextSize: 2048,
      loadedGpuLayers: 3,
      showApplyReload: false,
    });

    expect(screen.getByText('Loaded context 2048 gpu 3')).toBeTruthy();
    expect(screen.getByText('2048 tok')).toBeTruthy();
    expect(screen.getByText('GPU 3')).toBeTruthy();
    expect(screen.queryByText('8192 tok')).toBeNull();
    expect(screen.queryByText('GPU 20')).toBeNull();
  });

  it('uses the same localized token unit for output and loaded context limits', () => {
    setRussianUnitsForTest();
    const screen = renderSheet({ loadedContextSize: 2048, loadedGpuLayers: 3, showApplyReload: false });

    expect(screen.getByText('512 ток.')).toBeTruthy();
    expect(screen.getByText('2048 ток.')).toBeTruthy();
  });

  it('bounds the scroll area so load controls and the apply footer remain reachable', () => {
    const screen = renderSheet({
      showApplyReload: true,
      showAdvancedInferenceControls: true,
    });

    const sheet = screen.getByTestId('model-parameters-sheet');
    const fixedHeader = screen.getByTestId('model-parameters-sheet-fixed-header');
    const scroll = screen.getByTestId('model-parameters-sheet-scroll');
    const fixedFooter = screen.getByTestId('model-apply-footer');
    const resetButton = screen.getByTestId('reset-model-settings-button');
    const applyButton = screen.getByTestId('apply-model-settings-button');

    fireEvent(fixedHeader, 'layout', { nativeEvent: { layout: { height: 76 } } });

    const sheetStyle = StyleSheet.flatten(sheet.props.style);
    const scrollStyle = StyleSheet.flatten(scroll.props.style);

    expect(sheetStyle).toMatchObject({
      minHeight: 0,
      flexShrink: 1,
    });
    expect(sheetStyle.maxHeight).toBeGreaterThan(0);
    expect(fixedHeader).toBeTruthy();
    expect(scrollStyle).toMatchObject({
      alignSelf: 'stretch',
      backgroundColor: 'transparent',
      flexGrow: 0,
      minHeight: screenLayoutMetrics.sheetMinimumScrollableContentHeight,
      flexShrink: 1,
    });
    expect(scrollStyle.maxHeight).toBeGreaterThan(0);
    expect(StyleSheet.flatten(scroll.props.contentContainerStyle)).toMatchObject({
      backgroundColor: 'transparent',
      paddingBottom: screenLayoutMetrics.sheetBottomInset,
    });
    expect(screen.getByText('chat.modelControls.kvCache')).toBeTruthy();
    expect(screen.getByTestId('model-parameters-sheet-close-button')).toBeTruthy();
    expect(typeof fixedFooter.props.onLayout).toBe('function');
    expect(applyButton.props.hitSlop).toMatchObject({ top: 4, right: 4, bottom: 4, left: 4 });
    expect(resetButton.props.hitSlop).toMatchObject({ top: 4, right: 4, bottom: 4, left: 4 });
  });

  it('does not force the scroll area beyond the remaining sheet height on compact screens', () => {
    useWindowDimensionsMock.mockReturnValue({
      width: 360,
      height: 480,
      scale: 1,
      fontScale: 1,
    });
    const screen = renderSheet({
      showApplyReload: true,
      showAdvancedInferenceControls: true,
    });

    fireEvent(screen.getByTestId('model-parameters-sheet-fixed-header'), 'layout', { nativeEvent: { layout: { height: 76 } } });
    const fixedFooter = screen.getByTestId('model-apply-footer');

    fireEvent(fixedFooter, 'layout', { nativeEvent: { layout: { height: 110 } } });

    const sheetStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet').props.style);
    const scrollStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet-scroll').props.style);
    const fixedChromeHeight = screenLayoutMetrics.sheetContentTopInset
      + screenLayoutMetrics.sheetBottomInset
      + 76
      + 110
      + screenLayoutMetrics.sheetFooterTopGap;

    expect(scrollStyle.maxHeight).toBe(sheetStyle.maxHeight - fixedChromeHeight);
    expect(fixedChromeHeight + scrollStyle.maxHeight).toBeLessThanOrEqual(sheetStyle.maxHeight);
  });

  it('reserves top safe area and a backdrop touch target on very compact screens', () => {
    useWindowDimensionsMock.mockReturnValue({
      width: 360,
      height: 220,
      scale: 1,
      fontScale: 1,
    });
    mockSafeAreaInsets = { top: 44, right: 0, bottom: 0, left: 0 };
    const screen = renderSheet({
      showApplyReload: false,
      showAdvancedInferenceControls: true,
    });

    fireEvent(screen.getByTestId('model-parameters-sheet-fixed-header'), 'layout', { nativeEvent: { layout: { height: 72 } } });

    const sheetStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet').props.style);
    const scrollStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet-scroll').props.style);
    const expectedSheetMaxHeight = 220
      - getNativeSafeAreaInset(mockSafeAreaInsets.top)
      - motionTokens.minimumTouchTargetPx;
    const fixedChromeWithoutFooterHeight = screenLayoutMetrics.sheetContentTopInset
      + 72
      + screenLayoutMetrics.sheetBottomInset;

    expect(sheetStyle.maxHeight).toBe(expectedSheetMaxHeight);
    expect(sheetStyle.maxHeight).toBeLessThanOrEqual(220 - motionTokens.minimumTouchTargetPx);
    expect(scrollStyle.maxHeight).toBe(expectedSheetMaxHeight - fixedChromeWithoutFooterHeight);
    expect(scrollStyle.minHeight).toBe(Math.min(
      screenLayoutMetrics.sheetMinimumScrollableContentHeight,
      scrollStyle.maxHeight,
    ));
  });

  it('keeps the saved-profile confirmation fixed and reserves scroll space for it', () => {
    const screen = renderSheet({
      didSaveLoadProfile: true,
      showApplyReload: false,
      showAdvancedInferenceControls: true,
    });

    fireEvent(screen.getByTestId('model-parameters-sheet-fixed-header'), 'layout', { nativeEvent: { layout: { height: 76 } } });
    const fixedFooter = screen.getByTestId('model-save-confirmation-footer');

    expect(screen.queryByTestId('model-apply-footer')).toBeNull();
    expect(typeof fixedFooter.props.onLayout).toBe('function');
    expect(screen.getByText('chat.modelControls.kvCache')).toBeTruthy();

    fireEvent(fixedFooter, 'layout', { nativeEvent: { layout: { height: 82 } } });

    const sheetStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet').props.style);
    const scrollStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet-scroll').props.style);
    const fixedChromeHeight = screenLayoutMetrics.sheetContentTopInset
      + screenLayoutMetrics.sheetBottomInset
      + 76
      + 82
      + screenLayoutMetrics.sheetFooterTopGap;

    expect(scrollStyle.maxHeight).toBe(sheetStyle.maxHeight - fixedChromeHeight);
    expect(fixedChromeHeight + scrollStyle.maxHeight).toBeLessThanOrEqual(sheetStyle.maxHeight);
  });

  it('keeps a usable scroll area when footer chrome is taller than the compact sheet budget', () => {
    useWindowDimensionsMock.mockReturnValue({
      width: 360,
      height: 260,
      scale: 1,
      fontScale: 2,
    });
    mockSafeAreaInsets = { top: 0, right: 0, bottom: 24, left: 0 };
    const screen = renderSheet({
      showApplyReload: true,
      showAdvancedInferenceControls: true,
    });

    fireEvent(screen.getByTestId('model-parameters-sheet-fixed-header'), 'layout', { nativeEvent: { layout: { height: 76 } } });
    fireEvent(screen.getByTestId('model-apply-footer'), 'layout', { nativeEvent: { layout: { height: 280 } } });

    const sheetStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet').props.style);
    const scrollStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet-scroll').props.style);
    const fixedChromeWithoutFooterHeight = screenLayoutMetrics.sheetContentTopInset
      + screenLayoutMetrics.sheetBottomInset
      + 76
      + getNativeBottomSafeAreaInset(mockSafeAreaInsets.bottom);
    const expectedMinimumScrollHeight = Math.min(
      screenLayoutMetrics.sheetMinimumScrollableContentHeight,
      sheetStyle.maxHeight - fixedChromeWithoutFooterHeight,
    );

    expect(scrollStyle.minHeight).toBe(expectedMinimumScrollHeight);
    expect(scrollStyle.maxHeight).toBe(sheetStyle.maxHeight - fixedChromeWithoutFooterHeight);
    expect(scrollStyle.maxHeight).toBeGreaterThanOrEqual(scrollStyle.minHeight);
    expect(fixedChromeWithoutFooterHeight + scrollStyle.maxHeight).toBeLessThanOrEqual(sheetStyle.maxHeight);
  });

  it('moves the apply footer into the scroll area when measured height exceeds the fixed footer budget', () => {
    useWindowDimensionsMock.mockReturnValue({
      width: 360,
      height: 430,
      scale: 1,
      fontScale: 1,
    });
    const screen = renderSheet({
      showApplyReload: true,
      showAdvancedInferenceControls: true,
    });

    fireEvent(screen.getByTestId('model-parameters-sheet-fixed-header'), 'layout', { nativeEvent: { layout: { height: 76 } } });
    const fixedFooter = screen.getByTestId('model-apply-footer');

    expect(hasAncestorWithTestId(fixedFooter, 'model-parameters-sheet-scroll')).toBe(false);

    fireEvent(fixedFooter, 'layout', { nativeEvent: { layout: { height: 180 } } });

    const inlineFooter = screen.getByTestId('model-apply-footer');
    const sheetStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet').props.style);
    const scrollStyle = StyleSheet.flatten(screen.getByTestId('model-parameters-sheet-scroll').props.style);
    const fixedChromeWithoutFooterHeight = screenLayoutMetrics.sheetContentTopInset
      + 76
      + screenLayoutMetrics.sheetBottomInset;

    expect(hasAncestorWithTestId(inlineFooter, 'model-parameters-sheet-scroll')).toBe(true);
    expect(scrollStyle.maxHeight).toBe(sheetStyle.maxHeight - fixedChromeWithoutFooterHeight);
  });

  it('shows a CPU-specific GPU layers description when CPU backend is selected', () => {
    const screen = renderSheet({
      isGpuBackendAvailable: true,
      loadParamsDraft: {
        ...baseLoadParams,
        backendPolicy: 'cpu',
      },
    });

    expect(screen.getByText('GPU layers disabled on CPU')).toBeTruthy();
  });

  it('shows blocked thinking detection as a separate explicit retry action', () => {
    const onRetryThinkingCapabilityDetection = jest.fn();
    const screen = renderSheet({
      showThinkingCapabilityRetry: true,
      canRetryThinkingCapabilityDetection: true,
      onRetryThinkingCapabilityDetection,
    });

    expect(screen.getByTestId('thinking-capability-retry-card')).toBeTruthy();
    expect(screen.getByText('chat.modelControls.thinkingDetectionRetry')).toBeTruthy();

    fireEvent.press(screen.getByTestId('retry-thinking-capability-detection-button'));

    expect(onRetryThinkingCapabilityDetection).toHaveBeenCalledTimes(1);
  });

  it('shows cancelled autotune results and runs autotune when requested', () => {
    setRussianUnitsForTest();
    const onRunAutotune = jest.fn();
    const screen = renderSheet({
      canRunAutotune: true,
      onRunAutotune,
      autotuneResult: {
        cancelled: true,
        bestStable: {
          backendMode: 'gpu',
          nGpuLayers: 8,
        },
        candidates: [
          {
            success: true,
            profile: { backendMode: 'gpu', nGpuLayers: 8 },
            tokensPerSec: 25,
            ttftMs: 123,
            durationMs: 456,
          },
        ],
      } as any,
    });

    expect(screen.getByText('chat.modelControls.backendBenchmarkCancelledNote')).toBeTruthy();
    expect(screen.getByText('chat.modelControls.backendBenchmarkResultsTitle')).toBeTruthy();
    expect(screen.getByText(/25 ток\/с.*123 мс.*456 мс/)).toBeTruthy();
    expect(screen.getByTestId('backend-benchmark-run-button').props.hitSlop)
      .toMatchObject({ top: 4, right: 4, bottom: 4, left: 4 });

    fireEvent.press(screen.getByText('chat.modelControls.backendBenchmarkRun'));

    expect(onRunAutotune).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ru', russian, 'Не удалось запустить', 'Устройств — 2'],
    ['en', english, 'Failed', 'Devices — 2'],
  ] as const)('localizes autotune results in %s without rendering raw diagnostics', (language, locale, failed, devices) => {
    reactI18nextMock.__setMockLanguage(language);
    for (const key of ['benchmarkFailed', 'runtimeBackendDevices'] as const) {
      reactI18nextMock.__setTranslationOverride(`chat.modelControls.${key}`, locale.chat.modelControls[key], language);
    }
    const sentinel = 'hf_PRIVATE_LEGACY_AUTOTUNE_SENTINEL';
    const screen = renderSheet({
      autotuneResult: {
        candidates: [{
          success: false,
          profile: {
            backendMode: 'npu',
            nGpuLayers: 8,
            deviceCount: 1,
            devices: [sentinel],
          },
          initDeviceCount: 2,
          initDevices: [sentinel],
          error: sentinel,
          reasonNoGPU: sentinel,
        }],
      } as any,
    });

    const serializedTree = JSON.stringify(screen.toJSON());
    expect(serializedTree).not.toContain(sentinel);
    expect(screen.getByText(new RegExp(failed))).toBeTruthy();
    expect(screen.getByText(devices)).toBeTruthy();
  });

  it('shows running autotune progress and allows cancelling', () => {
    const onCancelAutotune = jest.fn();
    const screen = renderSheet({
      isAutotuneRunning: true,
      onCancelAutotune,
      autotuneProgress: {
        stage: 'loadingCandidate',
        step: 2,
        totalSteps: 4,
        candidate: { backendMode: 'npu' },
        candidateIndex: 1,
        candidateCount: 3,
      } as any,
    });

    expect(screen.getByText('Loading chat.modelControls.backendModeNpu 1/3 50%')).toBeTruthy();
    expect(screen.getByTestId('backend-benchmark-cancel-button').props.hitSlop)
      .toMatchObject({ top: 4, right: 4, bottom: 4, left: 4 });

    fireEvent.press(screen.getByText('chat.modelControls.backendBenchmarkCancel'));

    expect(onCancelAutotune).toHaveBeenCalledTimes(1);
  });
});
