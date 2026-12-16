const path = require('path');
const fs = require('fs');
const os = require('os');
const { EventEmitter } = require('events');
const { isCompletePngBuffer } = require('../../scripts/png-validation');
const {
  describeAndroidQaError,
  sanitizeAndroidQaText,
} = require('../../scripts/android-qa-sanitization');
const {
  BUILD_PROVENANCE_SCHEMA_VERSION,
  collectAndroidEffectiveBuildContext,
  collectBuildProvenance,
  collectPrebuildInputState,
  createIsolatedAndroidBuildEnvironment,
  hashCanonicalJson,
  withAndroidProvenanceGradleExecutionArgs,
} = require('../../scripts/android-build-provenance');

const {
  BRANCH_REGENERATION_SCENARIOS,
  DOCUMENT_BENCHMARK_SCENARIOS,
  DOCUMENT_SCENARIOS,
  STATE_MUTATING_CATALOG_SCENARIOS,
  assertDocumentSentinelsStayAbsent,
  assertAuthoritativeThoughtClear,
  assertPreparedAttachmentGenerationEvidence,
  buildAppRouteDeepLinkArgs,
  buildAdbKeyEventBatches,
  buildConversationTopology,
  buildDocumentQaPromptSentinel,
  buildDocumentQaRetrievalPrompt,
  buildScenarios,
  readKeyboardFrame,
  measureKeyboardGap,
  measureModelFileKeyboard,
  captureOpenKeyboard,
  buildPreparedAttachmentSendPrompt,
  buildScenarioLaunchPlan,
  buildSmokeLaunchArgs,
  captureAndroidScreenshot,
  captureCoreSurfaceScreenshots,
  captureThemeFailureEvidence,
  captureFailedScenarioEvidence,
  captureRunnerFailureEvidence,
  runNativeGlassThemeMatrix,
  captureSettledScenarioScreenshot,
  getScenarioOutcomeScreenshotPath,
  cleanupAndroidLogcatCollector,
  cleanupScenarioOwnedMetro,
  cleanupTransferredMetroOwnership,
  collectCurrentQaBuildProvenance,
  configureScenarioBuildEnvironment,
  createUiSnapshot,
  createBranchRegenerationBaseline,
  prepareBranchRegeneration,
  activateClearedCatalogFilterOption,
  appPrivatePathExists,
  CLEAR_TEXT_INPUT_FALLBACK_TOTAL_TIMEOUT_MS,
  clearCatalogFiltersIfPresent,
  clearFocusedTextInput,
  DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT,
  dumpRetrievalUiHierarchy,
  dumpStreamingUiHierarchy,
  dumpUiHierarchy,
  dismissTransientSurfaceWithBack,
  findCatalogRiskModelCard,
  assertStandalonePickerRows,
  findVisibleVariantSelector,
  findBlockingSystemDialogAction,
  findChatResourceWithScroll,
  escapeAdbInputText,
  extractVisibleConversationTokens,
  findAttachImageActionInSnapshot,
  findAttachMenuActionInSnapshot,
  findAnyNodeClearOfBottomOverlay,
  findBottomTabNodeInSnapshot,
  findAnyNodeInSnapshot,
  findPreparedAssistantResponseNode,
  findPreparedSentMessageContext,
  findResourceIdInSnapshot,
  findResourceIdClearOfOverlays,
  findReadyThemeModeOption,
  readSelectedThemeMode,
  selectThemeMode,
  findSettledDocumentCancellationSendAction,
  hasConversationHistoryStartAnchor,
  hideChatQaEvidenceForVisualCapture,
  findTextOnlySentMessageNode,
  observeTextOnlyFallbackReply,
  findNodeInSnapshot,
  isBoundsClearOfBottomOverlay,
  getBottomTabTapPoint,
  goToHome,
  goToModelCatalog,
  inputFocusedTextAndConfirm,
  inputFocusedTextForImmediateSend,
  installScenarioResourceSignalHandlers,
  isAppForegroundSnapshot,
  isPackageResumedActivity,
  isScenarioAppForegroundEvidence,
  isBackgroundActionsServicePresent,
  openFirstVisibleVariantPicker,
  parseAndroidNotificationChannelEnabled,
  parseAndroidRuntimePermission,
  parseCliOptions,
  parseUiSnapshot,
  pickClosestNodePair,
  prepareCatalogForUnfilteredResults,
  prepareCatalogForVariantPickerSmokeScenario,
  readAndroidLogcatCollector,
  readTransferredMetroOwnership,
  recordDocumentQaHostCheckpoint,
  resolveBranchRegenerationReplacement,
  resolveReasoningAuthoritativeClearConfiguration,
  disableReasoningForAuthoritativeClear,
  resolveAndroidPackageUid,
  resolveNotificationChannelSettingsUi,
  resolveNotificationChannelToggle,
  resolveQaForegroundServiceStartOutcome,
  resolveSelectedBottomTabDestination,
  runWithBestEffortCleanup,
  resolveAndroidQaGenerationGateObservation,
  resolveScenarioVerticalSwipeGesture,
  resolveTargetAttachmentIds,
  selectScenarios,
  scrollToResourceId,
  ScenarioSkipError,
  restoreLanguageAfterScenario,
  assertAttachmentPreviewRemovePreconditions,
  assertAttachmentActionBlocked,
  assertAttachmentActionAvailable,
  assertAttachmentTextOnlyFallbackState,
  isAttachmentActionBusy,
  isPreparedAssistantResponseLabel,
  markScenarioFailureRecorded,
  mergeOlderConversationOrder,
  normalizeAndroidResourceId,
  openThemeStyleSheet,
  resolveBranchFixture,
  sanitizeQaLogcat,
  scanFatalAndroidLogs,
  ScenarioPreconditionFailureError,
  ScenarioSkipFailureError,
  serializeReportResults,
  writeScenarioReportAtomically,
  setCatalogFilterPanelOpen,
  shouldPrepareMetroForScenarioLaunch,
  shouldAppendRunnerFailure,
  startAndroidLogcatCollector,
  stopAndroidLogcatCollector,
  tapBottomTabUntilVisible,
  tapBoundsUntilAnyNode,
  validateQaProvenance,
  validateScenarioExecutionOptions,
  verifyCatalogSortSelection,
  areExactGitProvenancesEqual,
  waitForAnyNode,
  waitForEnabledAnyNode,
  waitForNoResourceId,
  waitForModelWarmupToSettleIfPresent,
  waitForSettledAttachImageAction,
} = require('../../scripts/android-scenarios');

describe('Android runtime failure evidence', () => {
  it('also suppresses fallback screenshots and XML if writing a runtime failure report fails', () => {
    const captureScreenshot = jest.fn();
    const context = { captureScreenshot };
    const selectedScenarios = [{ id: 'home-smoke' }, { id: 'runtime-stage3' }];
    expect(captureRunnerFailureEvidence({ context, selectedScenarios })).toEqual({ screenshotPath: null });
    expect(captureScreenshot).not.toHaveBeenCalled();
  });
  it.each(['runtime-stage3', 'runtime-inference-lifecycle', 'runtime-local-tools'])(
    'does not photograph the launcher after %s has stopped the isolated app', id => {
      const captureScreenshot = jest.fn();
      expect(captureFailedScenarioEvidence({ scenario: { id }, context: { captureScreenshot } })).toEqual({ screenshotPath: null });
      expect(captureScreenshot).not.toHaveBeenCalled();
    },
  );
});

describe('chat keyboard geometry on the primary Android display', () => {
  const app = 'com.example.qa';
  const focus = 'Display: mDisplayId=0\n  init=1080x2400 cur=1080x2400\nmCurrentFocus=Window{123 u0 com.example.qa/.MainActivity}\n';
  const ime = 'InsetsSource id=3 type=ime frame=[0,1517][1080,2400] visibleFrame=[0,1580][1080,2400] visible=true';
  const density = 'Physical density: 480\nOverride density: 420';
  const frame = readKeyboardFrame(focus + ime, density, app);
  const row = (resourceId, bottom, height = 110) => ({
    resourceId, bounds: { top: bottom - height, bottom, left: 14, right: 1050 },
  });

  it('requires a named isolated run and provenance', () => {
    const scenario = buildScenarios().find(entry => entry.id === 'chat-keyboard');
    expect(scenario.requiresCurrentHeadProvenance).toBe(true);
    expect(() => validateScenarioExecutionOptions([scenario], {})).toThrow(/isolated-qa-install/u);
  });

  it('keeps the model file keyboard check explicit, isolated and tied to the installed build', () => {
    const scenario = buildScenarios().find(entry => entry.id === 'model-files-keyboard');
    expect(scenario.requiresCurrentHeadProvenance).toBe(true);
    expect(STATE_MUTATING_CATALOG_SCENARIOS).toContain(scenario.id);
    expect(() => validateScenarioExecutionOptions([scenario], {})).toThrow(/isolated-qa-install/u);
  });

  it('keeps every open keyboard screenshot when the runner saves the final state after Back', () => {
    const files = new Map();
    const ctx = { captureScreenshot: name => files.set(name, 'open') };
    const checks = ['chat', 'speech', 'model-files'].map(surface => captureOpenKeyboard(ctx, surface, { gapDp: 8 }));
    for (const scenario of ['chat-keyboard', 'model-files-keyboard']) files.set(`${scenario}.png`, 'closed');
    expect(files.size).toBe(5);
    for (const check of checks) {
      expect(check.gapDp).toBe(8);
      expect(files.get(check.screenshot)).toBe('open');
    }
  });

  it('requires the same complete model file field to move above the keyboard', () => {
    const id = 'model-files-checksum-input';
    const outline = id + '-frame';
    const before = row(id, 1990, 116);
    const check = (bottom, height = 116, focused = true, initial = before, box = row(outline, bottom, height)) =>
      measureModelFileKeyboard({ nodes: [{ ...row(id, bottom, height), focused }, box] }, frame, initial);
    expect(() => check(1990)).toThrow(/covered/u);
    const wrong = { ...before, resourceId: 'model-files-url-input' };
    expect(() => measureModelFileKeyboard({ nodes: [{ ...row(wrong.resourceId, 1480), focused: true }] }, frame, wrong))
      .toThrow(/checksum/u);
    expect(() => check(1517, 62)).toThrow(/clipped/u);
    expect(() => check(1517, 116, false)).toThrow(/focused/u);
    expect(() => check(1517)).toThrow(/spacing/u);
    expect(() => check(1514)).toThrow(/spacing/u);
    expect(() => check(1501)).toThrow(/spacing/u);
    expect(() => check(1497, 115)).not.toThrow();
    expect(() => check(1496, 113)).toThrow(/clipped/u);
    expect(() => check(1500, 116, true, row(id, 1410))).toThrow(/low model file/u);
    expect(() => measureModelFileKeyboard({ nodes: [] }, { ...frame, docked: false }, before)).toThrow(/docked/u);
    expect(check(1496)).toEqual({
      field: id, beforeBottomPx: 1990, afterBottomPx: 1496, topPx: 1517, gapDp: 8,
      frameHeightPx: 116, fieldHeightPx: 116,
    });
  });

  it('rejects a clipped model file outline even when the editable text has an 8 dp gap', () => {
    const id = 'model-files-checksum-input';
    const input = { ...row(id, 1496, 116), focused: true };
    const check = (...boxes) => measureModelFileKeyboard({ nodes: [input, ...boxes] }, frame, row(id, 1990, 116));
    expect(() => check()).toThrow(/outline/u);
    expect(() => check(row(id + '-frame', 1496, 113))).toThrow(/outline/u);
    expect(() => check(row(id + '-frame', 1499, 122))).toThrow(/outline/u);
    expect(() => check(row(id + '-frame', 1493, 116))).toThrow(/outline/u);
    expect(() => check(row(id + '-frame', 1496, 116))).not.toThrow();
  });

  it('uses frame rather than visibleFrame and respects an overridden display density', () => {
    expect(frame).toEqual({ density: 2.625, visible: true, docked: true, top: 1517 });
    const nodes = [row('chat-input-bar-row', 1498), row('chat-message-input', 1487)];
    expect(measureKeyboardGap({ nodes }, frame, 'chat')).toEqual({ gapPx: 19, gapDp: 7.24, inputGapPx: 30, inputGapDp: 11.43, topPx: 1517 });
    const legacy = 'mType=ime mFrame=[0,1517][1080,2400] mVisible=true';
    expect(readKeyboardFrame(focus + legacy, density, app)).toEqual(frame);
  });

  it('does not pass on a foreign window, missing density, secondary display or hidden or floating IME', () => {
    expect(() => readKeyboardFrame(focus + ime, density, 'com.example')).toThrow(/focused/u);
    expect(() => readKeyboardFrame(focus + ime, '', app)).toThrow(/density/u);
    expect(() => readKeyboardFrame(focus + 'Display: mDisplayId=1\n' + ime, density, app)).toThrow(/IME frame/u);
    for (const source of [ime.replace('true', 'false'), ime.replace('[0,1517][1080,2400]', '[0,0][0,0]'),
      ime.replace('[1080,2400]', '[300,1900]'), ime.replace('[1080,2400]', '[1080,1750]')]) {
      const hidden = readKeyboardFrame(focus + source, density, app);
      expect(() => measureKeyboardGap({ nodes: [] }, hidden, 'chat')).toThrow(/docked/u);
    }
  });

  it.each([
    ['chat', 'chat-message-input', 'chat-input-bar-row'],
    ['speech', 'tts-text-input', 'tts-synthesize'],
    ['speech', 'tts-text-input', 'tts-finish-editing'],
    ['speech', 'tts-text-input', 'tts-use-recommended-voice'],
    ['speech', 'tts-text-input', 'tts-choose-model'],
  ])('rejects double compensation and covered controls in %s with %s and %s', (kind, input, action) => {
    const check = (a, b) => measureKeyboardGap({ nodes: [row(input, a), row(action, b)] }, frame, kind);
    expect(check(1470, 1490).gapPx).toBe(27);
    expect(() => check(kind === 'chat' ? 1440 : 644, 1486)).toThrow(/text field gap exceeds/u);
    expect(() => check(630, 670)).toThrow(/gap exceeds/u);
    expect(() => check(1680, 1500)).toThrow(/covered/u);
    expect(() => check(1320, 1670)).toThrow(/covered/u);
    expect(() => measureKeyboardGap({ nodes: [row(input, 1517, 1), row(action, 1517)] }, frame, kind))
      .toThrow(/clipped/u);
    expect(() => measureKeyboardGap({ nodes: [row(input, 1500), row(action, 1517, 1)] }, frame, kind))
      .toThrow(/clipped/u);
  });
});

describe('theme mode semantic visibility', () => {
  // Exact relevant geometry/attributes from the API 32 before-restore XML.
  // The selected option is absent, although five pixels of its parent remain.
  const clippedXml = `<hierarchy>
    <node bounds="[0,0][1080,2400]" />
    <node resource-id="settings-header" bounds="[0,63][1080,192]" />
    <node resource-id="settings-screen-content" bounds="[0,194][1080,2080]" />
    <node resource-id="settings-theme-mode-control" content-desc="Light, System, Dark"
      clickable="false" enabled="true" selected="false" bounds="[67,194][1013,199]" />
    <node resource-id="settings-visual-style-container" bounds="[37,247][1043,608]" />
    <node resource-id="bottom-tab-settings" content-desc="Settings" selected="true"
      bounds="[810,2115][1080,2233]" />
  </hierarchy>`;
  const clipped = () => parseUiSnapshot(clippedXml);
  // Synthetic next snapshot models a successful bounded downward scroll.
  const exposed = (selected = true, optionBounds = '[80,460][380,560]') => parseUiSnapshot(
    clippedXml.replace('[67,194][1013,199]', '[67,450][1013,582]')
      .replace('</hierarchy>', `<node resource-id="settings-theme-mode-light"
        clickable="true" selected="${selected}" bounds="${optionBounds}" /></hierarchy>`),
  );
  const context = () => ({ serial: 'device-1', swipeDown: jest.fn(), swipeUp: jest.fn() });
  const hasSelectedOption = (snapshot) => Boolean(findResourceIdInSnapshot(
    snapshot, 'settings-theme-mode-light', { visibleOnly: true },
  )?.selected);

  it('semantic-ready scroll reveals the selected child instead of accepting the actual API 32 sliver', async () => {
    const ctx = context();
    const createSnapshot = jest.fn().mockReturnValueOnce(clipped()).mockReturnValue(exposed());
    const node = await scrollToResourceId(ctx, 'settings-theme-mode-control', {
      adbPath: 'adb', createSnapshot, isReady: hasSelectedOption,
    });
    expect(node.bounds.top).toBe(450);
    expect(ctx.swipeDown).toHaveBeenCalledTimes(1);
    expect(ctx.swipeUp).not.toHaveBeenCalled();
    expect(createSnapshot).toHaveBeenCalledTimes(2);
  });

  it('semantic-ready scroll reveals an incomplete lower-edge control upward', async () => {
    const bottom = parseUiSnapshot(clippedXml.replace('[67,194][1013,199]', '[67,2050][1013,2055]'));
    const ctx = context();
    await scrollToResourceId(ctx, 'settings-theme-mode-control', {
      adbPath: 'adb', createSnapshot: jest.fn().mockReturnValueOnce(bottom).mockReturnValue(exposed()),
      isReady: hasSelectedOption,
    });
    expect(ctx.swipeUp).toHaveBeenCalledTimes(1);
    expect(ctx.swipeDown).not.toHaveBeenCalled();
  });

  it('semantic-ready scroll fails closed within the existing stall and gesture limits', async () => {
    const ctx = context();
    const createSnapshot = jest.fn().mockReturnValue(clipped());
    await expect(scrollToResourceId(ctx, 'settings-theme-mode-control', {
      adbPath: 'adb', createSnapshot, isReady: hasSelectedOption, maxSwipes: 4,
    })).rejects.toThrow('Bounded swipes: down=2, up=2');
    expect(ctx.swipeDown).toHaveBeenCalledTimes(2);
    expect(ctx.swipeUp).toHaveBeenCalledTimes(2);
    expect(createSnapshot).toHaveBeenCalledTimes(5);
  });

  it('reads the selected mode from the exact ready snapshot after revealing the clipped control', async () => {
    const ctx = context();
    const goToSettings = jest.fn();
    const createSnapshot = jest.fn().mockReturnValueOnce(clipped()).mockReturnValueOnce(exposed());
    await expect(readSelectedThemeMode(ctx, { adbPath: 'adb', createSnapshot, goToSettings }))
      .resolves.toBe('light');
    expect(goToSettings).not.toHaveBeenCalled();
    expect(ctx.swipeDown).toHaveBeenCalledTimes(1);
    expect(createSnapshot).toHaveBeenCalledTimes(2);
  });

  it('requires the selected option when reading and the requested option when selecting', () => {
    expect(findReadyThemeModeOption(clipped())).toBeNull();
    expect(findReadyThemeModeOption(exposed(false))).toBeNull();
    expect(findReadyThemeModeOption(exposed(false), 'light')?.key).toBe('light');
    expect(findReadyThemeModeOption(exposed(), 'dark')).toBeNull();
  });

  it('looks above a retained style picker when the mode is completely outside the viewport', async () => {
    const below = parseUiSnapshot(clippedXml.replace('settings-theme-mode-control', 'unrelated'));
    const ctx = context();
    const createSnapshot = jest.fn().mockReturnValueOnce(below).mockReturnValueOnce(exposed());
    await expect(readSelectedThemeMode(ctx, { adbPath: 'adb', createSnapshot })).resolves.toBe('light');
    expect(ctx.swipeDown).toHaveBeenCalledTimes(1);
    expect(ctx.swipeUp).not.toHaveBeenCalled();
  });

  it.each(['[80,185][380,250]', '[80,2020][380,2090]', '[-1,460][380,560]',
    '[80,450][380,451]', '[80,577][380,582]', '[80,600][380,700]'])(
    'rejects a selected option whose full geometry intersects chrome or the viewport: %s', (bounds) => {
      expect(findReadyThemeModeOption(exposed(true, bounds))).toBeNull();
    },
  );

  it.each(['clickable="false"', 'clickable="true" enabled="false"'])(
    'does not tap a mode in a non-interactive state (%s)', (attrs) => {
      const snapshot = parseUiSnapshot(exposed(false).xml.replace('clickable="true"', attrs));
      expect(findReadyThemeModeOption(snapshot, 'light')).toBeNull();
    },
  );

  it('honors the actual tab edge even above the estimated bottom inset', () => {
    const snapshot = parseUiSnapshot(exposed().xml.replace('[810,2115]', '[810,525]'));
    expect(findReadyThemeModeOption(snapshot, 'light')).toBeNull();
  });

  it('searches below the resource cards, taps the verified child and then checks selection', async () => {
    const top = parseUiSnapshot(clippedXml.replace('settings-theme-mode-control', 'settings-speech'));
    const before = exposed(false);
    const after = exposed();
    const ctx = context();
    const home = parseUiSnapshot('<hierarchy><node bounds="[0,0][1080,2400]" /></hierarchy>');
    const goToSettings = jest.fn();
    const createSnapshot = jest.fn().mockReturnValueOnce(home).mockReturnValueOnce(top).mockReturnValueOnce(before)
      .mockReturnValueOnce(after);
    const tapBounds = jest.fn(() => expect(createSnapshot).toHaveBeenCalledTimes(3));
    await selectThemeMode(ctx, 'light', {
      adbPath: 'adb', goToSettings, createSnapshot, tapBounds,
    });
    expect(goToSettings).toHaveBeenCalledWith(ctx);
    expect(ctx.swipeDown).not.toHaveBeenCalled();
    expect(ctx.swipeUp).toHaveBeenCalledTimes(1);
    expect(tapBounds).toHaveBeenCalledWith('adb', ctx.serial, findReadyThemeModeOption(before, 'light').node.bounds);
    expect(createSnapshot).toHaveBeenCalledTimes(4);
  });
});

describe('catalog sort selection smoke', () => {
  function sortSnapshot(label, { panelBounds, toggleBounds = '[500,100][1000,200]' } = {}) {
    return parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node resource-id="models-sort-toggle" content-desc="Sort: ${label}" bounds="${toggleBounds}" />
        ${panelBounds ? `<node resource-id="models-sort-panel" bounds="${panelBounds}" />` : ''}
      </hierarchy>
    `);
  }

  it.each([
    ['en', require('../../src/i18n/locales/en.json').models],
    ['ru', require('../../src/i18n/locales/ru.json').models],
  ])('selects two distinct options and observes both updated summaries in %s', async (_language, labels) => {
    let selected = labels.sortMostPopular;
    const tapVisibleResource = jest.fn(async (_ctx, resourceId) => {
      if (resourceId === 'sort-option-downloads') selected = labels.sortMostDownloaded;
      if (resourceId === 'sort-option-likes') selected = labels.sortMostPopular;
    });
    const createSnapshot = jest.fn(() => sortSnapshot(selected));
    const ctx = { serial: 'device-1' };

    await verifyCatalogSortSelection(ctx, {
      adbPath: 'adb', tapVisibleResource, createSnapshot, timeoutMs: 0,
    });

    expect(tapVisibleResource.mock.calls).toEqual([
      [ctx, 'models-sort-toggle'],
      [ctx, 'sort-option-downloads'],
      [ctx, 'models-sort-toggle'],
      [ctx, 'sort-option-likes'],
    ]);
    expect(createSnapshot).toHaveBeenCalledTimes(2);
  });

  it('fails when an option tap only closes the panel without changing the selected value', async () => {
    const tapVisibleResource = jest.fn();
    await expect(verifyCatalogSortSelection({ serial: 'device-1' }, {
      adbPath: 'adb',
      tapVisibleResource,
      createSnapshot: () => sortSnapshot('Most downloaded'),
      timeoutMs: 0,
    })).rejects.toThrow('Sort selection did not update after tapping "sort-option-likes"');
  });

  it.each([
    ['an inverted panel remains open', { panelBounds: '[42,643][1038,627]' }],
    ['the selected summary has inverted bounds', { toggleBounds: '[500,200][1000,100]' }],
    ['the selected summary is outside the viewport', { toggleBounds: '[500,2500][1000,2600]' }],
  ])('rejects a matching summary when %s', async (_description, bounds) => {
    await expect(verifyCatalogSortSelection({ serial: 'device-1' }, {
      adbPath: 'adb',
      tapVisibleResource: jest.fn(),
      createSnapshot: () => sortSnapshot('Most downloaded', bounds),
      timeoutMs: 0,
    })).rejects.toThrow('Sort selection did not update after tapping "sort-option-downloads"');
  });
});

describe('android-scenarios external launcher ANR recovery', () => {
  it('re-reads the hierarchy after dismissing a confirmed launcher ANR', () => {
    const blockedHierarchy = [
      '<hierarchy>',
      '<node package="android" resource-id="android:id/aerr_wait" text="Wait" bounds="[100,200][300,300]" />',
      '</hierarchy>',
    ].join('');
    const homeHierarchy = [
      '<hierarchy>',
      '<node package="com.github.tah10n.pocketai" resource-id="home-root" text="Pocket AI" bounds="[0,0][1080,2400]" />',
      '</hierarchy>',
    ].join('');
    const dumpUiHierarchy = jest.fn()
      .mockReturnValueOnce(blockedHierarchy)
      .mockReturnValueOnce(homeHierarchy);
    const dismissLauncherAnr = jest.fn(() => true);
    const sleepSync = jest.fn();

    const snapshot = createUiSnapshot('adb', 'device-1', {
      dumpUiHierarchy,
      dismissExternalLauncherAnrDialog: dismissLauncherAnr,
      sleepSync,
      launcherAnrSettleMs: 0,
    });

    expect(dismissLauncherAnr).toHaveBeenCalledWith(
      'adb',
      'device-1',
      'com.github.tah10n.pocketai',
      blockedHierarchy,
      expect.any(Object),
    );
    expect(dumpUiHierarchy).toHaveBeenCalledTimes(2);
    expect(sleepSync).toHaveBeenCalledWith(0);
    expect(snapshot.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ resourceId: 'home-root', text: 'Pocket AI' }),
    ]));
  });
});

const withAndroidReleaseConfig = require('../../plugins/withAndroidReleaseConfig');

describe('Android private-path verification', () => {
  const relativePath = 'cache/storage-qa/sentinel.bin';

  it('distinguishes a confirmed missing path from a successful lookup', () => {
    const existsSpawn = jest.fn(() => ({
      status: 0,
      stdout: `${relativePath}\n`,
      stderr: '',
    }));
    const missingSpawn = jest.fn(() => ({
      status: 1,
      stdout: '',
      stderr: `ls: ${relativePath}: No such file or directory`,
    }));

    expect(appPrivatePathExists('adb', 'device-1', relativePath, { spawnSync: existsSpawn })).toBe(true);
    expect(appPrivatePathExists('adb', 'device-1', relativePath, { spawnSync: missingSpawn })).toBe(false);
    expect(existsSpawn.mock.calls[0][2]).toEqual(expect.objectContaining({ timeout: 15_000 }));
  });

  it('fails closed when adb cannot verify the path', () => {
    expect(() => appPrivatePathExists('adb', 'device-1', relativePath, {
      spawnSync: () => ({ status: 1, stdout: '', stderr: 'error: device offline' }),
    })).toThrow('device offline');
    expect(() => appPrivatePathExists('adb', 'device-1', relativePath, {
      spawnSync: () => ({ error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }),
    })).toThrow('timed out');
  });
});

describe('Android scenario Metro ownership', () => {
  const ownershipBoundary = process.platform === 'win32'
    ? 'windows-job'
    : 'posix-process-group';

  it('reads identity-bound ownership and removes only that process tree', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-metro-owner-'));
    const ownershipPath = path.join(tempDir, 'owner.json');
    fs.writeFileSync(ownershipPath, JSON.stringify({
      pid: 4242,
      port: 8081,
      processIdentity: { startMarker: '638885000000000000' },
      processTreeIdentities: [{
        pid: 4242,
        parentPid: null,
        startMarker: '638885000000000000',
        depth: 0,
      }],
      ownershipBoundary,
    }));
    const ownership = readTransferredMetroOwnership(ownershipPath);
    const stopProcessTree = jest.fn(() => true);

    cleanupTransferredMetroOwnership(ownership, { stopProcessTree });

    expect(stopProcessTree).toHaveBeenCalledWith(4242, {
      expectedIdentity: { startMarker: '638885000000000000' },
      expectedProcessTreeIdentities: [{
        pid: 4242,
        parentPid: null,
        startMarker: '638885000000000000',
        depth: 0,
      }],
      ownershipBoundary,
    });
    expect(fs.existsSync(ownershipPath)).toBe(false);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects ownership records without a process identity', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-metro-owner-'));
    const ownershipPath = path.join(tempDir, 'owner.json');
    fs.writeFileSync(ownershipPath, JSON.stringify({ pid: 4242, port: 8081 }));

    expect(() => readTransferredMetroOwnership(ownershipPath)).toThrow('without process identity');
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects ownership records without a matching process-tree snapshot', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-metro-owner-'));
    const ownershipPath = path.join(tempDir, 'owner.json');
    fs.writeFileSync(ownershipPath, JSON.stringify({
      pid: 4242,
      port: 8081,
      processIdentity: { startMarker: '638885000000000000' },
      processTreeIdentities: [],
    }));

    expect(() => readTransferredMetroOwnership(ownershipPath)).toThrow(
      'without a valid process-tree identity snapshot',
    );
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects ownership records without the platform kernel boundary', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-metro-owner-'));
    const ownershipPath = path.join(tempDir, 'owner.json');
    fs.writeFileSync(ownershipPath, JSON.stringify({
      pid: 4242,
      port: 8081,
      processIdentity: { startMarker: '638885000000000000' },
      processTreeIdentities: [{
        pid: 4242,
        parentPid: null,
        startMarker: '638885000000000000',
        depth: 0,
      }],
    }));

    expect(() => readTransferredMetroOwnership(ownershipPath)).toThrow(
      'incompatible Metro ownership boundary: missing',
    );
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('retains identity-bound ownership when cleanup fails so it can be retried safely', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-metro-owner-'));
    const ownershipPath = path.join(tempDir, 'owner.json');
    fs.writeFileSync(ownershipPath, JSON.stringify({
      pid: 4242,
      port: 8081,
      processIdentity: { startMarker: '638885000000000000' },
      processTreeIdentities: [{
        pid: 4242,
        parentPid: null,
        startMarker: '638885000000000000',
        depth: 0,
      }],
      ownershipBoundary,
    }));
    const ownership = readTransferredMetroOwnership(ownershipPath);

    expect(() => cleanupTransferredMetroOwnership(ownership, {
      stopProcessTree: () => false,
    })).toThrow('Failed to stop scenario-owned Metro process tree 4242.');
    expect(fs.existsSync(ownershipPath)).toBe(true);

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('stops only a Metro instance started and owned by the scenario runner', () => {
    const lifecycle = { process: { pid: 4242 } };
    const removeSignalHandlers = jest.fn();
    const stopOwnedMetroProcessOrThrow = jest.fn();

    cleanupScenarioOwnedMetro({
      started: true,
      lifecycle,
      removeSignalHandlers,
    }, { stopOwnedMetroProcessOrThrow });

    expect(removeSignalHandlers).toHaveBeenCalledTimes(1);
    expect(stopOwnedMetroProcessOrThrow).toHaveBeenCalledWith(lifecycle);

    cleanupScenarioOwnedMetro({ started: false, port: 8081 }, { stopOwnedMetroProcessOrThrow });
    cleanupScenarioOwnedMetro(null, { stopOwnedMetroProcessOrThrow });
    expect(stopOwnedMetroProcessOrThrow).toHaveBeenCalledTimes(1);
  });

  it('fails closed when an owned Metro has no lifecycle handle', () => {
    const removeSignalHandlers = jest.fn();

    expect(() => cleanupScenarioOwnedMetro({
      started: true,
      removeSignalHandlers,
    })).toThrow('missing its process lifecycle');
    expect(removeSignalHandlers).toHaveBeenCalledTimes(1);
  });

  it('cleans up the active logcat collector and Metro through one signal owner', () => {
    const processRef = new EventEmitter();
    processRef.pid = 5151;
    processRef.kill = jest.fn();
    const metro = { started: true, lifecycle: {} };
    const logcatCollector = { started: true, closed: false };
    const cleanupLogcat = jest.fn();
    const cleanupMetro = jest.fn();

    installScenarioResourceSignalHandlers(
      () => ({ metro, logcatCollector }),
      processRef,
      {
        cleanupAndroidLogcatCollector: cleanupLogcat,
        cleanupScenarioOwnedMetro: cleanupMetro,
      },
    );
    processRef.emit('SIGINT');

    expect(cleanupLogcat).toHaveBeenCalledWith(logcatCollector);
    expect(cleanupMetro).toHaveBeenCalledWith(metro);
    expect(processRef.kill).toHaveBeenCalledWith(5151, 'SIGINT');
    expect(processRef.listenerCount('SIGINT')).toBe(0);
    expect(processRef.listenerCount('SIGTERM')).toBe(0);
  });

  it('does not terminate the runner while an owned logcat process is still unsafe to release', () => {
    const processRef = new EventEmitter();
    processRef.pid = 5152;
    processRef.kill = jest.fn();
    const cleanupLogcat = jest
      .fn()
      .mockImplementationOnce(() => {
        const error = new Error(
          'owned collector PROMPT_SENTINEL hf_private_token C:\\Users\\private\\model.gguf'
        );
        error.name = 'PROMPT_SENTINEL';
        error.code = 'hf_private_token';
        throw error;
      })
      .mockImplementationOnce(() => undefined);
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    installScenarioResourceSignalHandlers(
      () => ({ logcatCollector: { started: true }, metro: null }),
      processRef,
      {
        cleanupAndroidLogcatCollector: cleanupLogcat,
        cleanupScenarioOwnedMetro: jest.fn(),
      },
    );

    processRef.emit('SIGTERM');
    expect(processRef.kill).not.toHaveBeenCalled();
    expect(processRef.listenerCount('SIGINT')).toBe(1);
    expect(processRef.listenerCount('SIGTERM')).toBe(1);

    processRef.emit('SIGTERM');
    expect(cleanupLogcat).toHaveBeenCalledTimes(2);
    expect(processRef.kill).toHaveBeenCalledWith(5152, 'SIGTERM');
    expect(processRef.listenerCount('SIGINT')).toBe(0);
    expect(processRef.listenerCount('SIGTERM')).toBe(0);
    const logged = consoleError.mock.calls.flat().join('\n');
    expect(logged).toContain('logcat-cleanup-failed');
    expect(logged).toContain('name=Error');
    expect(logged).toContain('code=unknown');
    expect(logged).not.toContain('PROMPT_SENTINEL');
    expect(logged).not.toContain('hf_private_token');
    expect(logged).not.toContain('C:\\Users\\private\\model.gguf');
    consoleError.mockRestore();
  });

  it('prepares Metro only for debug launches that need a development bundle', () => {
    expect(shouldPrepareMetroForScenarioLaunch({})).toBe(true);
    expect(shouldPrepareMetroForScenarioLaunch({ ANDROID_SMOKE_APK_VARIANT: 'release' })).toBe(false);
    expect(shouldPrepareMetroForScenarioLaunch({ ANDROID_SMOKE_SKIP_METRO: '1' })).toBe(false);
    expect(shouldPrepareMetroForScenarioLaunch({ ANDROID_SMOKE_APK_VARIANT: ' DEBUG ' })).toBe(true);
  });
});

describe('Android scenario route deep links', () => {
  it('builds a deterministic app-route intent for diagnostics screens', () => {
    expect(
      buildAppRouteDeepLinkArgs('device-1', '/performance', {
        packageName: 'com.example.app',
        scheme: 'example',
      })
    ).toEqual([
      '-s',
      'device-1',
      'shell',
      'am',
      'start',
      '-W',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      'example://performance',
      'com.example.app',
    ]);
  });
});

describe('app image picker configuration', () => {
  const appConfig = require('../../app.json');

  it('preserves gallery/camera restrictions while allowing only explicit recorder microphone permission', () => {
    const imagePickerPlugin = appConfig.expo.plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-image-picker'
    );
    const audioPlugin = appConfig.expo.plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-audio'
    );

    expect(imagePickerPlugin).toEqual([
      'expo-image-picker',
      expect.objectContaining({
        photosPermission: expect.stringContaining('attach images'),
        cameraPermission: false,
        microphonePermission: audioPlugin[1].microphonePermission,
      }),
    ]);
    expect(imagePickerPlugin[1].microphonePermission).toContain('tap Record');
    expect(appConfig.expo.plugins).toContain('./plugins/withIosPhotoLibraryPermissionLocalization');
    expect(appConfig.expo.android.permissions).not.toContain('CAMERA');
    expect(appConfig.expo.android.permissions).toContain('RECORD_AUDIO');
    expect(appConfig.expo.android.permissions).toContain('READ_EXTERNAL_STORAGE');
    expect(appConfig.expo.android.permissions).not.toContain('WRITE_EXTERNAL_STORAGE');
    expect(appConfig.expo.android.blockedPermissions).toEqual(
      expect.arrayContaining([
        'android.permission.CAMERA',
        'android.permission.WRITE_EXTERNAL_STORAGE',
      ])
    );
    expect(appConfig.expo.android.blockedPermissions).not.toContain('android.permission.READ_EXTERNAL_STORAGE');
    expect(appConfig.expo.android.blockedPermissions).not.toContain('android.permission.RECORD_AUDIO');
  });

  it('release config keeps explicit microphone permission, removes blocked camera/write permissions and caps legacy gallery read', () => {
    const nextConfig = {
      modResults: {
        manifest: {
          application: [{ $: {} }],
          'uses-permission': [
            { $: { 'android:name': 'android.permission.INTERNET' } },
            { $: { 'android:name': 'android.permission.CAMERA' } },
            { $: { 'android:name': 'android.permission.CAMERA', 'tools:node': 'remove' } },
            { $: { 'android:name': 'android.permission.RECORD_AUDIO' } },
            { $: { 'android:name': 'android.permission.READ_EXTERNAL_STORAGE' } },
            { $: { 'android:name': 'android.permission.WRITE_EXTERNAL_STORAGE' } },
          ],
        },
      },
    };

    const result = withAndroidReleaseConfig._internal.applyAndroidManifestReleaseConfig(nextConfig);
    const permissionNames = result.modResults.manifest['uses-permission'].map(
      (permission) => permission.$['android:name']
    );

    expect(result.modResults.manifest.application[0].$['android:allowBackup']).toBe('false');
    expect(permissionNames).toEqual([
      'android.permission.INTERNET',
      'android.permission.CAMERA',
      'android.permission.RECORD_AUDIO',
      'android.permission.READ_EXTERNAL_STORAGE',
    ]);
    expect(result.modResults.manifest['uses-permission']).toEqual([
      { $: { 'android:name': 'android.permission.INTERNET' } },
      { $: { 'android:name': 'android.permission.CAMERA', 'tools:node': 'remove' } },
      { $: { 'android:name': 'android.permission.RECORD_AUDIO' } },
      {
        $: {
          'android:name': 'android.permission.READ_EXTERNAL_STORAGE',
          'android:maxSdkVersion': '32',
        },
      },
    ]);
  });

  it('release config plugin restricts application id overrides to the isolated QA package', () => {
    const source = `def projectRoot = rootDir.getAbsoluteFile().getParentFile().getAbsolutePath()
android {
  defaultConfig {
    applicationId 'com.github.tah10n.pocketai'
    versionCode 20
    versionName '1.6.3'
  }
  signingConfigs {
    debug {}
  }
  buildTypes {
    release {
      signingConfig signingConfigs.debug
    }
  }
}`;

    const result = withAndroidReleaseConfig._internal.applyBuildGradleReleaseConfig(source, {
      fallbackApplicationId: 'com.github.tah10n.pocketai',
      fallbackVersionCode: 20,
      fallbackVersionName: '1.6.3',
    });

    expect(result).toContain('def pocketAiIsolatedQaApplicationId = "com.github.tah10n.pocketai.qa"');
    expect(result).toContain('applicationId appApplicationId');
    expect(result).toContain('appApplicationId in [pocketAiDefaultApplicationId, pocketAiIsolatedQaApplicationId]');
    expect(result).not.toContain("applicationId 'com.github.tah10n.pocketai'");
  });
});

describe('android-scenarios smoke bootstrap args', () => {
  it('enables app-private clip verification only for explicitly isolated TTS acceptance', () => {
    const env = {};
    configureScenarioBuildEnvironment({ pack: 'tts', apkVariant: 'release', isolatedQaInstall: true }, true, env);
    expect(env).toMatchObject({ POCKET_AI_QA_PRIVATE_FILE_ACCESS: '1', EXPO_PUBLIC_ANDROID_QA: '1',
      EXPO_PUBLIC_ANDROID_QA_DOCUMENTS: '1', POCKET_AI_ALLOW_DEBUG_RELEASE_SIGNING: 'true' });
    expect(() => configureScenarioBuildEnvironment({ pack: 'tts', apkVariant: 'release' }, true, {}))
      .toThrow(ScenarioPreconditionFailureError);
    const nativeEnv = {};
    configureScenarioBuildEnvironment({ pack: 'native', apkVariant: 'release', isolatedQaInstall: true }, true, nativeEnv);
    expect(nativeEnv.POCKET_AI_QA_PRIVATE_FILE_ACCESS).toBeUndefined();
    const playbackEnv = {};
    configureScenarioBuildEnvironment({ scenario: 'runtime-local-tts-playback', apkVariant: 'release', isolatedQaInstall: true }, true, playbackEnv);
    expect(playbackEnv).toMatchObject({ POCKET_AI_QA_PRIVATE_FILE_ACCESS: '1', EXPO_PUBLIC_ANDROID_QA_DOCUMENTS: '1' });
    expect(() => configureScenarioBuildEnvironment({ scenario: 'runtime-local-tts-playback', apkVariant: 'release' }, true, {}))
      .toThrow(ScenarioPreconditionFailureError);
  });
  it('configures release and the QA seam before current-head launch, and rejects debug', () => {
    const releaseEnv = {};
    expect(configureScenarioBuildEnvironment({ apkVariant: 'release' }, true, releaseEnv)).toEqual({
      androidQaEvidence: true,
      apkVariant: 'release',
    });
    expect(releaseEnv).toEqual({
      ANDROID_SMOKE_APK_VARIANT: 'release',
      EXPO_PUBLIC_ANDROID_QA: '1',
      POCKET_AI_ALLOW_DEBUG_RELEASE_SIGNING: 'true',
    });
    expect(() => configureScenarioBuildEnvironment(
      { apkVariant: 'debug' },
      true,
      {},
    )).toThrow(ScenarioPreconditionFailureError);

    const documentEnv = {};
    expect(configureScenarioBuildEnvironment(
      { pack: 'documents' },
      true,
      documentEnv,
    )).toEqual({
      androidQaEvidence: true,
      apkVariant: 'release',
    });
    expect(documentEnv).toEqual({
      ANDROID_SMOKE_APK_VARIANT: 'release',
      EXPO_PUBLIC_ANDROID_QA: '1',
      EXPO_PUBLIC_ANDROID_QA_DOCUMENTS: '1',
      POCKET_AI_ALLOW_DEBUG_RELEASE_SIGNING: 'true',
    });
    expect(() => configureScenarioBuildEnvironment(
      { apkVariant: 'debug', pack: 'documents' },
      true,
      {},
    )).toThrow(ScenarioPreconditionFailureError);

    const nativeEnv = {};
    expect(configureScenarioBuildEnvironment(
      { pack: 'native' },
      true,
      nativeEnv,
    )).toEqual({
      androidQaEvidence: true,
      apkVariant: 'release',
    });
    expect(nativeEnv).toEqual({
      ANDROID_SMOKE_APK_VARIANT: 'release',
      EXPO_PUBLIC_ANDROID_QA: '1',
      POCKET_AI_ALLOW_DEBUG_RELEASE_SIGNING: 'true',
    });
  });

  it('parses Android runtime notification permission state for the current user', () => {
    const dumpsys = [
      '    User 0: ceDataInode=100 installed=true',
      '      runtime permissions:',
      '        android.permission.POST_NOTIFICATIONS: granted=true, flags=[ USER_SET ]',
      '    User 10: ceDataInode=200 installed=true',
      '      runtime permissions:',
      '        android.permission.POST_NOTIFICATIONS: granted=false, flags=[ USER_SET ]',
    ].join('\n');

    expect(parseAndroidRuntimePermission(
      dumpsys,
      '0',
      'android.permission.POST_NOTIFICATIONS',
    )).toBe(true);
    expect(parseAndroidRuntimePermission(
      dumpsys,
      '10',
      'android.permission.POST_NOTIFICATIONS',
    )).toBe(false);
    expect(() => parseAndroidRuntimePermission(
      dumpsys,
      '11',
      'android.permission.POST_NOTIFICATIONS',
    )).toThrow(/does not contain user 11/);
    expect(() => parseAndroidRuntimePermission(
      dumpsys,
      '0',
      'android.permission.CAMERA',
    )).toThrow(/does not expose android\.permission\.CAMERA/);
  });

  it('recognizes the scenario package as the top resumed Android activity', () => {
    const dumpsys = [
      'ACTIVITY MANAGER ACTIVITIES (dumpsys activity activities)',
      '  topResumedActivity=ActivityRecord{b93201a u0 com.github.tah10n.pocketai.qa/com.github.tah10n.pocketai.MainActivity t576}',
    ].join('\n');

    expect(isPackageResumedActivity(
      dumpsys,
      'com.github.tah10n.pocketai.qa',
    )).toBe(true);
    expect(isPackageResumedActivity(
      dumpsys,
      'com.github.tah10n.pocketai',
    )).toBe(false);
    expect(isPackageResumedActivity('', 'com.github.tah10n.pocketai.qa')).toBe(false);
  });

  it('rejects a stale app hierarchy when Android reports Settings as resumed', () => {
    const staleAppSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="Pocket AI" package="com.github.tah10n.pocketai" bounds="[0,0][1080,2400]" />
        <node text="Home" package="com.github.tah10n.pocketai" bounds="[0,100][300,200]" />
      </hierarchy>
    `);
    const settingsResumed = [
      'ACTIVITY MANAGER ACTIVITIES (dumpsys activity activities)',
      '  topResumedActivity=ActivityRecord{cafe123 u0 com.oplus.notificationmanager/.ChannelNotificationSettings t581}',
    ].join('\n');

    expect(isScenarioAppForegroundEvidence(
      settingsResumed,
      staleAppSnapshot,
      'com.github.tah10n.pocketai',
    )).toBe(false);
    expect(isScenarioAppForegroundEvidence(
      '',
      staleAppSnapshot,
      'com.github.tah10n.pocketai',
    )).toBe(true);
  });

  it('reads the notification channel for the current package UID only', () => {
    const dumpsys = [
      '  AppSettings: com.github.tah10n.pocketai.qa (10326)',
      "    NotificationChannel{mId='RN_BACKGROUND_ACTIONS_CHANNEL', mName=Generating response..., mImportance=0, mOriginalImp=2}",
      '  AppSettings: com.github.tah10n.pocketai.qa (10332) importance=NONE userSet=true',
      "    NotificationChannel{mId='downloads', mName=Downloads, mImportance=4, mOriginalImp=4}",
      "    NotificationChannel{mId='RN_BACKGROUND_ACTIONS_CHANNEL', mName=Generating response..., mImportance=2, mOriginalImp=2}",
      '  AppSettings: com.android.settings (1000)',
    ].join('\n');

    expect(parseAndroidNotificationChannelEnabled(
      dumpsys,
      'com.github.tah10n.pocketai.qa',
      '10332',
      'RN_BACKGROUND_ACTIONS_CHANNEL',
    )).toBe(true);
    expect(parseAndroidNotificationChannelEnabled(
      dumpsys,
      'com.github.tah10n.pocketai.qa',
      '10326',
      'RN_BACKGROUND_ACTIONS_CHANNEL',
    )).toBe(false);
  });

  it('navigates an OEM app-notification redirect into the requested channel', () => {
    const appNotificationSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" bounds="[0,0][1080,2400]" />
        <node text="Pocket AI" bounds="[168,169][1059,242]" />
        <node text="Generating response..." resource-id="android:id/title" bounds="[96,1911][529,1969]" />
        <node text="On" resource-id="android:id/switch_widget" checked="true" bounds="[870,353][984,425]" />
      </hierarchy>
    `);
    const channelSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" bounds="[0,0][1080,2400]" />
        <node text="Generating response..." bounds="[168,169][1059,242]" />
        <node text="On" resource-id="android:id/switch_widget" checked="true" bounds="[870,353][984,425]" />
      </hierarchy>
    `);

    expect(resolveNotificationChannelSettingsUi(
      appNotificationSnapshot,
      'Generating response...',
    )).toEqual(expect.objectContaining({
      ready: false,
      target: expect.objectContaining({ resourceId: 'android:id/title' }),
    }));
    expect(resolveNotificationChannelSettingsUi(
      channelSnapshot,
      'Generating response...',
    )).toEqual({ ready: true, target: null });
  });

  it('selects the main notification-channel switch above secondary channel preferences', () => {
    const channelSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node text="Generating response..." bounds="[168,169][1059,242]" />
        <node text="All notifications" resource-id="android:id/switch_widget" checked="true" clickable="false" bounds="[870,353][984,425]" />
        <node text="Vibrate" resource-id="android:id/switch_widget" checked="false" clickable="true" bounds="[900,640][970,700]" />
      </hierarchy>
    `);

    expect(resolveNotificationChannelToggle(channelSnapshot)).toEqual(expect.objectContaining({
      text: 'All notifications',
      checked: true,
    }));
  });

  it('uses fast smoke reuse flags when skip-build is enabled', () => {
    const args = buildSmokeLaunchArgs(
      {
        emulator: true,
        skipBuild: true,
        bootstrapScreenshot: false,
        avd: 'Pixel_9',
        serial: null,
        port: '8088',
      },
      null
    );

    expect(args[0].endsWith(path.join('scripts', 'android-smoke.js'))).toBe(true);
    expect(args).toEqual(
      expect.arrayContaining([
        '--emulator',
        '--avd',
        'Pixel_9',
        '--skip-build',
        '--port',
        '8088',
      ])
    );
    expect(args).not.toContain('--transfer-metro-ownership');
    expect(args).not.toContain('--screenshot');
    expect(args).not.toContain('--launch-delay-ms');
    expect(args).not.toContain('--reuse-install');
  });

  it('adds bootstrap screenshot only when explicitly requested', () => {
    const args = buildSmokeLaunchArgs(
      {
        emulator: false,
        skipBuild: false,
        bootstrapScreenshot: true,
        avd: null,
        serial: 'emulator-5554',
        port: null,
      },
      null
    );

    expect(args).toEqual(
      expect.arrayContaining([
        '--screenshot',
        path.join('artifacts', 'android-scenarios', 'bootstrap.png'),
        '--serial',
        'emulator-5554',
      ])
    );
  });

  it('forwards the isolated QA package flag to the smoke bootstrap', () => {
    const options = parseCliOptions(['--isolated-qa-install']);

    expect(options).toEqual(expect.objectContaining({ isolatedQaInstall: true }));
    expect(buildSmokeLaunchArgs(options, 'physical-device')).toEqual(
      expect.arrayContaining(['--isolated-qa-install', '--serial', 'physical-device']),
    );
  });
});

describe('android-scenarios command capture', () => {
  it('returns captured output instead of throwing for allowed command failures', () => {
    const spawnSync = jest.fn(() => ({
      status: 1,
      stdout: 'partial logcat output',
      stderr: 'logcat read failed',
    }));
    let isolatedRunCapture;

    jest.isolateModules(() => {
      jest.doMock('child_process', () => ({ spawnSync }));
      ({ runCapture: isolatedRunCapture } = require('../../scripts/android-scenarios'));
    });

    try {
      expect(isolatedRunCapture('adb', ['-s', 'device-1', 'logcat', '-d'], { allowFailure: true })).toBe(
        'partial logcat output'
      );
      expect(() => isolatedRunCapture('adb', ['-s', 'device-1', 'logcat', '-d'])).toThrow('Command failed');
    } finally {
      jest.dontMock('child_process');
    }
  });
});

describe('android-scenarios screenshot capture', () => {
  const pngBuffer = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );

  it('requires a complete PNG stream rather than accepting the signature alone', () => {
    expect(isCompletePngBuffer(pngBuffer)).toBe(true);
    expect(isCompletePngBuffer(pngBuffer.subarray(0, pngBuffer.length - 1))).toBe(false);
    expect(isCompletePngBuffer(pngBuffer.subarray(0, 9))).toBe(false);
    expect(isCompletePngBuffer(Buffer.concat([pngBuffer, Buffer.from([0x00])]))).toBe(false);

    const corruptedImageData = Buffer.from(pngBuffer);
    let chunkOffset = 8;
    while (chunkOffset + 12 <= corruptedImageData.length) {
      const dataLength = corruptedImageData.readUInt32BE(chunkOffset);
      const chunkType = corruptedImageData.toString('ascii', chunkOffset + 4, chunkOffset + 8);
      if (chunkType === 'IDAT' && dataLength > 0) {
        corruptedImageData[chunkOffset + 8] ^= 0x01;
        break;
      }
      chunkOffset += 12 + dataLength;
    }
    expect(isCompletePngBuffer(corruptedImageData)).toBe(false);
  });

  it('retries transient invalid screenshots before failing the scenario', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-screenshot-'));
    const screenshotPath = path.join(tempDir, 'capture.png');
    const sleepSync = jest.fn();
    let directAttempts = 0;
    const spawn = jest.fn((_command, args) => {
      if (args.includes('exec-out')) {
        directAttempts += 1;
        return {
          status: 0,
          stdout: directAttempts === 1 ? Buffer.from('not a png') : pngBuffer,
          stderr: '',
        };
      }

      if (args.includes('pull')) {
        fs.writeFileSync(screenshotPath, Buffer.from('still not a png'));
      }

      return {
        status: 0,
        stdout: '',
        stderr: '',
      };
    });

    try {
      expect(captureAndroidScreenshot('adb', 'device-1', screenshotPath, {
        copyRemoteFileInChunks: false,
        maxAttempts: 2,
        retryDelayMs: 1,
        sleepSync,
        spawnSync: spawn,
      })).toBe(screenshotPath);

      expect(sleepSync).toHaveBeenCalledWith(1);
      expect(directAttempts).toBe(2);
      expect(fs.readFileSync(screenshotPath).subarray(0, 8)).toEqual(pngBuffer.subarray(0, 8));
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('waits for the target serial when adb temporarily reports the device offline', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-screenshot-'));
    const screenshotPath = path.join(tempDir, 'capture.png');
    const sleepSync = jest.fn();
    let directAttempts = 0;
    let remoteAttempts = 0;
    const spawn = jest.fn((_command, args) => {
      if (args.includes('wait-for-device')) {
        return {
          status: 0,
          stdout: '',
          stderr: '',
        };
      }

      if (args.includes('exec-out')) {
        directAttempts += 1;
        return {
          status: 0,
          stdout: pngBuffer,
          stderr: '',
        };
      }

      if (args.includes('screencap')) {
        remoteAttempts += 1;
        return remoteAttempts === 1
          ? {
              status: 1,
              stdout: '',
              stderr: 'adb.exe: device offline',
            }
          : {
              status: 0,
              stdout: '',
              stderr: '',
            };
      }

      if (args.includes('pull')) {
        fs.writeFileSync(screenshotPath, pngBuffer);
      }

      return {
        status: 0,
        stdout: '',
        stderr: '',
      };
    });

    try {
      expect(captureAndroidScreenshot('adb', 'device-1', screenshotPath, {
        copyRemoteFileInChunks: false,
        maxAttempts: 2,
        retryDelayMs: 1,
        sleepSync,
        spawnSync: spawn,
      })).toBe(screenshotPath);

      expect(spawn).toHaveBeenCalledWith(
        'adb',
        ['-s', 'device-1', 'wait-for-device'],
        expect.objectContaining({ timeout: 15000 })
      );
      expect(remoteAttempts).toBe(2);
      expect(directAttempts).toBe(0);
      expect(fs.readFileSync(screenshotPath).subarray(0, 8)).toEqual(pngBuffer.subarray(0, 8));
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('copies physical-device screenshots in bounded chunks instead of one large adb pull', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-screenshot-'));
    const screenshotPath = path.join(tempDir, 'capture.png');
    const spawn = jest.fn((_command, args) => {
      if (args.includes('stat')) {
        return { status: 0, stdout: `${pngBuffer.length}\n`, stderr: '' };
      }

      if (args.includes('dd')) {
        return { status: 0, stdout: pngBuffer, stderr: '' };
      }

      return { status: 0, stdout: '', stderr: '' };
    });

    try {
      expect(captureAndroidScreenshot('adb', 'device-1', screenshotPath, {
        maxAttempts: 1,
        spawnSync: spawn,
      })).toBe(screenshotPath);

      expect(spawn.mock.calls.some(([, args]) => args.includes('pull'))).toBe(false);
      expect(spawn.mock.calls.some(([, args]) => args.includes('exec-out') && args.includes('screencap'))).toBe(false);
      expect(spawn).toHaveBeenCalledWith(
        'adb',
        expect.arrayContaining(['exec-out', 'dd', 'bs=32768', 'skip=0', 'count=1', 'status=none']),
        expect.objectContaining({ maxBuffer: 65536, timeout: 15000 })
      );
      for (const [, , spawnOptions] of spawn.mock.calls) {
        expect(spawnOptions).toEqual(expect.objectContaining({ timeout: 15000 }));
      }
      expect(fs.readFileSync(screenshotPath)).toEqual(pngBuffer);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('waits for the target serial and resumes only a truncated screenshot chunk', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-screenshot-'));
    const screenshotPath = path.join(tempDir, 'capture.png');
    const sleepSync = jest.fn();
    let chunkAttempts = 0;
    const spawn = jest.fn((_command, args) => {
      if (args.includes('stat')) {
        return { status: 0, stdout: `${pngBuffer.length}\n`, stderr: '' };
      }

      if (args.includes('dd')) {
        chunkAttempts += 1;
        return {
          status: 0,
          stdout: chunkAttempts === 1 ? pngBuffer.subarray(0, 8) : pngBuffer,
          stderr: '',
        };
      }

      return { status: 0, stdout: '', stderr: '' };
    });

    try {
      expect(captureAndroidScreenshot('adb', 'device-1', screenshotPath, {
        maxAttempts: 1,
        remoteChunkSizeBytes: pngBuffer.length,
        retryDelayMs: 1,
        sleepSync,
        spawnSync: spawn,
      })).toBe(screenshotPath);

      expect(chunkAttempts).toBe(2);
      expect(spawn).toHaveBeenCalledWith(
        'adb',
        ['-s', 'device-1', 'wait-for-device'],
        expect.objectContaining({ timeout: 15000 })
      );
      expect(sleepSync).toHaveBeenCalledWith(1);
      expect(fs.readFileSync(screenshotPath)).toEqual(pngBuffer);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('waits for the rendered surface before capturing a passed scenario', async () => {
    const events = [];
    const delayFn = jest.fn(async (delayMs) => {
      events.push(`wait:${delayMs}`);
    });
    const context = {
      captureScreenshot: jest.fn((fileName) => {
        events.push(`capture:${fileName}`);
        return fileName;
      }),
    };

    await expect(captureSettledScenarioScreenshot(context, 'bottom-tabs.png', {
      delayFn,
      settleDelayMs: 25,
    })).resolves.toBe('bottom-tabs.png');

    expect(delayFn).toHaveBeenCalledWith(25);
    expect(context.captureScreenshot).toHaveBeenCalledWith('bottom-tabs.png');
    expect(events).toEqual(['wait:25', 'capture:bottom-tabs.png']);
  });
});

describe('android-scenarios focused text clearing', () => {
  it('uses bounded timeouts on the primary clear success path', () => {
    const runCommand = jest.fn();

    clearFocusedTextInput('adb', 'device-1', 3, runCommand);

    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(runCommand).toHaveBeenNthCalledWith(
      1,
      'adb',
      ['-s', 'device-1', 'shell', 'input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A'],
      expect.objectContaining({ timeout: 2_000 })
    );
    expect(runCommand).toHaveBeenNthCalledWith(
      2,
      'adb',
      ['-s', 'device-1', 'shell', 'input', 'keyevent', 'KEYCODE_DEL'],
      expect.objectContaining({ timeout: 2_000 })
    );
  });

  it('uses timeouts for fallback keyevents and respects maxDeleteCount', () => {
    const runCommand = jest.fn();
    runCommand.mockImplementationOnce(() => {
      throw new Error('keycombination unsupported');
    });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    try {
      clearFocusedTextInput('adb', 'device-1', 3, runCommand);
    } finally {
      logSpy.mockRestore();
    }

    expect(runCommand).toHaveBeenCalledTimes(5);
    expect(runCommand).toHaveBeenNthCalledWith(
      2,
      'adb',
      ['-s', 'device-1', 'shell', 'input', 'keyevent', 'KEYCODE_MOVE_END'],
      expect.objectContaining({ timeout: expect.any(Number) })
    );

    const deleteCalls = runCommand.mock.calls.slice(2);
    expect(deleteCalls).toHaveLength(3);
    for (const call of deleteCalls) {
      expect(call).toEqual([
        'adb',
        ['-s', 'device-1', 'shell', 'input', 'keyevent', 'KEYCODE_DEL'],
        expect.objectContaining({ timeout: expect.any(Number) }),
      ]);
    }
  });

  it('uses a bounded default max delete count for fallback clearing', () => {
    const runCommand = jest.fn();
    runCommand.mockImplementationOnce(() => {
      throw new Error('keycombination unsupported');
    });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    try {
      clearFocusedTextInput('adb', 'device-1', undefined, runCommand);
    } finally {
      logSpy.mockRestore();
    }

    expect(DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT).toBeLessThanOrEqual(128);
    expect(runCommand).toHaveBeenCalledTimes(2 + DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT);

    const deleteCalls = runCommand.mock.calls.slice(2);
    expect(deleteCalls).toHaveLength(DEFAULT_CLEAR_TEXT_INPUT_MAX_DELETE_COUNT);
  });

  it('stops fallback deletes when the total budget is exhausted', () => {
    const runCommand = jest.fn();
    runCommand.mockImplementationOnce(() => {
      throw new Error('keycombination unsupported');
    });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const nowSpy = jest.spyOn(Date, 'now');
    const nearBudgetEnd = CLEAR_TEXT_INPUT_FALLBACK_TOTAL_TIMEOUT_MS - 1;
    const nowValues = [0, 0, 3_000, nearBudgetEnd, CLEAR_TEXT_INPUT_FALLBACK_TOTAL_TIMEOUT_MS];
    nowSpy.mockImplementation(() => (nowValues.length > 0 ? nowValues.shift() : CLEAR_TEXT_INPUT_FALLBACK_TOTAL_TIMEOUT_MS));

    try {
      clearFocusedTextInput('adb', 'device-1', 100, runCommand);
    } finally {
      nowSpy.mockRestore();
      logSpy.mockRestore();
    }

    expect(runCommand).toHaveBeenCalledTimes(4);
    expect(runCommand.mock.calls[1][2]).toEqual(expect.objectContaining({ timeout: 2_000 }));
    expect(runCommand.mock.calls[2][2]).toEqual(expect.objectContaining({ timeout: 2_000 }));
    expect(runCommand.mock.calls[3][2]).toEqual(expect.objectContaining({ timeout: 1 }));
  });

  it('passes timeout options through runChecked to spawnSync', () => {
    jest.isolateModules(() => {
      const spawnSync = jest.fn(() => ({ status: 0 }));
      jest.doMock('child_process', () => ({ spawnSync }));
      const { runChecked } = require('../../scripts/android-scenarios');

      runChecked('adb', ['devices'], { stdio: 'ignore', timeout: 1_234 });

      expect(spawnSync).toHaveBeenCalledWith(
        'adb',
        ['devices'],
        expect.objectContaining({ stdio: 'ignore', timeout: 1_234 })
      );
      jest.dontMock('child_process');
    });
  });
});

describe('android-scenarios asynchronous interaction settlement', () => {
  const immediateDelay = jest.fn().mockResolvedValue(undefined);

  it('does not treat the stopped banner as ready until the composer is editable again', () => {
    const stoppedOnly = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node resource-id="chat-stopped-banner" enabled="true" bounds="[0,0][1080,200]" />
        <node resource-id="chat-message-input" clickable="true" enabled="false" bounds="[200,1840][860,1980]" />
        <node resource-id="chat-primary-action-send" clickable="false" enabled="false" bounds="[900,1840][1040,1980]" />
      </hierarchy>
    `);
    const ready = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node resource-id="chat-stopped-banner" enabled="true" bounds="[0,0][1080,200]" />
        <node resource-id="chat-message-input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
        <node resource-id="chat-primary-action-send" clickable="false" enabled="false" bounds="[900,1840][1040,1980]" />
      </hierarchy>
    `);

    expect(findSettledDocumentCancellationSendAction(stoppedOnly)).toBeNull();
    expect(findSettledDocumentCancellationSendAction(ready)).toEqual(expect.objectContaining({
      resourceId: 'chat-primary-action-send',
      enabled: false,
      clickable: false,
    }));
  });

  function composerSnapshot(text, sendEnabled = false) {
    return parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="${text}" content-desc="Chat message input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
        <node text="" content-desc="Send message" clickable="true" enabled="${sendEnabled ? 'true' : 'false'}" bounds="[900,1840][1040,1980]" />
      </hierarchy>
    `);
  }

  it('accepts the requested short fallback answer while rejecting prompt echoes', () => {
    const prompt = 'Text fallback smoke 123 456 Reply with hello only';
    expect(isPreparedAssistantResponseLabel('hello', prompt)).toBe(true);
    expect(isPreparedAssistantResponseLabel(prompt, prompt)).toBe(false);
    expect(isPreparedAssistantResponseLabel(`Echo: ${prompt}`, prompt)).toBe(false);
  });

  it('retries the full ADB prompt when the first injected character is lost', async () => {
    const prompt = 'Text fallback smoke 123 456 Reply with hello only';
    let typedValue = '';
    let inputAttempts = 0;
    const runCommand = jest.fn((_adbPath, args) => {
      if (args.includes('text')) {
        inputAttempts += 1;
        const decoded = args[args.length - 1].replace(/%s/g, ' ');
        typedValue = inputAttempts === 1 ? decoded.slice(1) : decoded;
      }
    });

    await inputFocusedTextAndConfirm('adb', 'device-1', prompt, {
      maxAttempts: 2,
      confirmTimeoutMs: 0,
      focusSettleMs: 0,
      retryDelayMs: 0,
      runCommand,
      clearInput: jest.fn(),
      createSnapshot: () => composerSnapshot(typedValue, true),
      delayFn: immediateDelay,
    });

    expect(inputAttempts).toBe(2);
    expect(typedValue).toBe(prompt);
    expect(runCommand).toHaveBeenLastCalledWith(
      'adb',
      ['-s', 'device-1', 'shell', 'input', 'text', escapeAdbInputText(prompt)],
      expect.objectContaining({ timeout: 5_000 })
    );
  });

  it('waits for the send action to become enabled instead of trusting a stale snapshot', async () => {
    const createSnapshot = jest.fn()
      .mockReturnValueOnce(composerSnapshot('Prompt', false))
      .mockReturnValue(composerSnapshot('Prompt', true));

    const match = await waitForEnabledAnyNode('adb', 'device-1', ['Send message'], {
      timeoutMs: 1_000,
      pollIntervalMs: 0,
      createSnapshot,
      delayFn: immediateDelay,
    });

    expect(match.node.enabled).toBe(true);
    expect(createSnapshot).toHaveBeenCalledTimes(2);
  });

  it('keeps polling after the attachment menu tap until the sheet action appears', async () => {
    const closedSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-attach-menu-button" text="" content-desc="Attach file" clickable="true" enabled="true" bounds="[40,1840][180,1980]" />
      </hierarchy>
    `);
    const openSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-attach-image-button" text="" content-desc="Attach an image from the photo library" clickable="false" enabled="false" bounds="[40,1480][1040,1620]" />
      </hierarchy>
    `);
    const busySnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-attach-image-button" text="" content-desc="Attach an image from the photo library, busy" clickable="false" enabled="false" bounds="[40,1480][1040,1620]" />
      </hierarchy>
    `);
    const createSnapshot = jest.fn()
      .mockReturnValueOnce(closedSnapshot)
      .mockReturnValueOnce(closedSnapshot)
      .mockReturnValueOnce(busySnapshot)
      .mockReturnValue(openSnapshot);
    const tap = jest.fn();
    const events = [];
    const onSettledSnapshot = jest.fn(() => events.push('settled'));
    const dismissMenu = jest.fn(() => events.push('dismiss'));

    const match = await waitForSettledAttachImageAction('adb', 'device-1', {
      timeoutMs: 1_000,
      pollIntervalMs: 0,
      afterMenuOpenDelayMs: 0,
      afterMenuDismissDelayMs: 0,
      createSnapshot,
      onSettledSnapshot,
      tapBounds: tap,
      dismissAttachmentMenu: dismissMenu,
      delayFn: immediateDelay,
    });

    expect(match.node.resourceId).toBe('chat-attach-image-button');
    expect(tap).toHaveBeenCalledTimes(1);
    expect(dismissMenu).toHaveBeenCalledTimes(1);
    expect(createSnapshot).toHaveBeenCalledTimes(4);
    expect(onSettledSnapshot).toHaveBeenCalledTimes(1);
    expect(onSettledSnapshot).toHaveBeenCalledWith(openSnapshot);
    expect(events).toEqual(['settled', 'dismiss']);
  });

  it('waits for the model warmup banner to disappear before chat interaction', async () => {
    let warmingUp = true;
    const createSnapshot = () => parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        ${warmingUp ? '<node resource-id="model-warmup-banner-container" text="Initializing" content-desc="" clickable="false" enabled="true" bounds="[40,200][1040,400]" />' : ''}
      </hierarchy>
    `);
    const delayFn = jest.fn(async () => {
      warmingUp = false;
    });

    const waited = await waitForModelWarmupToSettleIfPresent('adb', 'device-1', {
      timeoutMs: 1_000,
      pollIntervalMs: 0,
      createSnapshot,
      delayFn,
    });

    expect(waited).toBe(true);
    expect(warmingUp).toBe(false);
    expect(delayFn).toHaveBeenCalled();
  });

  it('observes a warmup marker that appears after the first Home snapshot', async () => {
    let phase = 0;
    const createSnapshot = () => parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        ${phase === 1 ? '<node text="WARMING UP MODEL..." content-desc="" clickable="false" enabled="true" bounds="[40,200][1040,400]" />' : ''}
      </hierarchy>
    `);
    const delayFn = jest.fn(async () => {
      phase += 1;
    });

    const waited = await waitForModelWarmupToSettleIfPresent('adb', 'device-1', {
      detectionTimeoutMs: 1_000,
      timeoutMs: 1_000,
      pollIntervalMs: 0,
      createSnapshot,
      delayFn,
    });

    expect(waited).toBe(true);
    expect(phase).toBeGreaterThanOrEqual(2);
    expect(delayFn).toHaveBeenCalledTimes(2);
  });

  it('retries stable catalog testID taps until the requested filter state is observable', async () => {
    let panelOpen = false;
    let hasActiveFilter = true;
    let panelTapAttempts = 0;
    let clearTapAttempts = 0;
    let optionTapAttempts = 0;
    const createSnapshot = () => parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node resource-id="models-filter-toggle" text="Filters" content-desc="Filters" clickable="true" enabled="true" bounds="[40,100][520,200]" />
        ${panelOpen ? '<node resource-id="models-filter-panel" text="" content-desc="" clickable="false" enabled="true" bounds="[40,220][1040,1200]" />' : ''}
        ${panelOpen ? '<node resource-id="filter-option-no-token-required" text="No token required" content-desc="" clickable="true" enabled="true" bounds="[60,400][1020,500]" />' : ''}
        ${panelOpen && hasActiveFilter ? '<node resource-id="models-filter-clear" text="Clear" content-desc="" clickable="true" enabled="true" bounds="[800,240][1020,340]" />' : ''}
      </hierarchy>
    `);
    const tap = jest.fn((_adbPath, _serial, bounds) => {
      if (bounds.centerY === 150) {
        panelTapAttempts += 1;
        if (panelTapAttempts === 2) panelOpen = true;
      } else if (bounds.centerY === 290) {
        clearTapAttempts += 1;
        if (clearTapAttempts === 2) hasActiveFilter = false;
      } else if (bounds.centerY === 450) {
        optionTapAttempts += 1;
        if (optionTapAttempts === 2) hasActiveFilter = true;
      }
    });
    const options = {
      maxAttempts: 2,
      timeoutMs: 0,
      createSnapshot,
      tapBounds: tap,
      delayFn: immediateDelay,
    };

    await setCatalogFilterPanelOpen('adb', 'device-1', true, options);
    await clearCatalogFiltersIfPresent('adb', 'device-1', options);
    await activateClearedCatalogFilterOption('adb', 'device-1', 'filter-option-no-token-required', options);

    expect(panelTapAttempts).toBe(2);
    expect(clearTapAttempts).toBe(2);
    expect(optionTapAttempts).toBe(2);
    expect(hasActiveFilter).toBe(true);
  });

  it('gives catalog filter taps a quiet window before capturing the first post-tap snapshot', async () => {
    let panelOpen = false;
    let tapIssued = false;
    let quietWindowObserved = false;
    let capturedTooEarly = false;
    const createSnapshot = () => {
      if (tapIssued && !quietWindowObserved) {
        capturedTooEarly = true;
      }
      return parseUiSnapshot(`
        <hierarchy>
          <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
          <node resource-id="models-filter-toggle" text="Filters" content-desc="Filters" clickable="true" enabled="true" bounds="[40,100][520,200]" />
          ${panelOpen ? '<node resource-id="models-filter-panel" text="" content-desc="" clickable="false" enabled="true" bounds="[40,220][1040,1200]" />' : ''}
        </hierarchy>
      `);
    };
    const tapBounds = jest.fn(() => {
      tapIssued = true;
    });
    const delayFn = jest.fn(async () => {
      quietWindowObserved = true;
      panelOpen = true;
    });

    await setCatalogFilterPanelOpen('adb', 'device-1', true, {
      maxAttempts: 1,
      timeoutMs: 0,
      afterTapDelayMs: 1,
      createSnapshot,
      tapBounds,
      delayFn,
    });

    expect(tapBounds).toHaveBeenCalledTimes(1);
    expect(delayFn).toHaveBeenCalled();
    expect(capturedTooEarly).toBe(false);
    expect(panelOpen).toBe(true);
  });

  it.each([false, true])('closes compact filters in their own window (underlying toggle visible: %s)', async showToggle => {
    let open = true;
    const createSnapshot = () => parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,1320]" />
        ${open ? '<node resource-id="models-filter-panel" bounds="[0,120][1080,1320]" /><node resource-id="models-options-close" bounds="[880,145][1010,275]" />' : ''}
        ${!open || showToggle ? '<node resource-id="models-filter-toggle" bounds="[40,100][520,200]" />' : ''}
      </hierarchy>
    `);
    const tapBounds = jest.fn((_adb, _serial, bounds) => { open = bounds.centerX !== 945; });
    await setCatalogFilterPanelOpen('adb', 'device-1', false, {
      createSnapshot, tapBounds, delayFn: immediateDelay, timeoutMs: 0,
    });
    expect(tapBounds).toHaveBeenCalledTimes(1);
    expect(tapBounds).toHaveBeenCalledWith('adb', 'device-1', expect.objectContaining({ centerX: 945, centerY: 210 }));
  });

  it('recognizes an open native glass filter panel even when Android reports clipped bounds', async () => {
    const createSnapshot = () => parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node resource-id="models-filter-toggle" text="Filters" content-desc="Filters" clickable="true" enabled="true" bounds="[42,533][532,627]" />
        <node resource-id="models-filter-panel" text="" content-desc="" clickable="false" enabled="true" bounds="[42,643][1038,627]" />
        <node resource-id="filter-option-fits-in-ram" text="Fits in RAM" content-desc="" clickable="true" enabled="true" bounds="[61,662][1019,627]" />
      </hierarchy>
    `);
    const tapBounds = jest.fn();

    await setCatalogFilterPanelOpen('adb', 'device-1', true, {
      maxAttempts: 1,
      timeoutMs: 0,
      createSnapshot,
      tapBounds,
      delayFn: immediateDelay,
    });

    expect(tapBounds).not.toHaveBeenCalled();
  });

  it('retries Back only while the transient sheet remains visible', async () => {
    let sheetOpen = true;
    const createSnapshot = () => parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="${sheetOpen ? 'Choose GGUF file' : 'Model Catalog'}" content-desc="" clickable="false" enabled="true" bounds="[40,100][1040,220]" />
      </hierarchy>
    `);
    const pressBack = jest.fn(async () => {
      if (pressBack.mock.calls.length === 2) sheetOpen = false;
    });
    const quietDelay = jest.fn().mockResolvedValue(undefined);

    await dismissTransientSurfaceWithBack(
      { pressBack },
      'adb',
      'device-1',
      ['Choose GGUF file'],
      ['Model Catalog'],
      {
        maxAttempts: 2,
        timeoutMs: 0,
        afterBackDelayMs: 1,
        createSnapshot,
        delayFn: quietDelay,
      }
    );

    expect(pressBack).toHaveBeenCalledTimes(2);
    expect(quietDelay).toHaveBeenCalledTimes(2);
  });

  it('retries a route tap only while the source screen remains visible', async () => {
    let detailsVisible = false;
    let tapAttempts = 0;
    let quietWindows = 0;
    let capturedTooEarly = false;
    const createSnapshot = () => {
      if (tapAttempts > quietWindows) {
        capturedTooEarly = true;
      }
      return parseUiSnapshot(`
        <hierarchy>
          <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
          <node text="${detailsVisible ? 'Model details' : 'Model Catalog'}" content-desc="" clickable="false" enabled="true" bounds="[40,100][1040,220]" />
        </hierarchy>
      `);
    };
    const tap = jest.fn(() => {
      tapAttempts += 1;
      if (tapAttempts === 2) detailsVisible = true;
    });
    const quietDelay = jest.fn(async () => {
      quietWindows += 1;
    });

    await tapBoundsUntilAnyNode(
      'adb',
      'device-1',
      { centerX: 900, centerY: 500 },
      ['Model details'],
      {
        sourceLabels: ['Model Catalog'],
        maxAttempts: 2,
        timeoutMs: 0,
        afterTapDelayMs: 1,
        createSnapshot,
        tapBounds: tap,
        delayFn: quietDelay,
      }
    );

    expect(tap).toHaveBeenCalledTimes(2);
    expect(quietDelay).toHaveBeenCalledTimes(2);
    expect(capturedTooEarly).toBe(false);
  });

  it('retries bottom-tab navigation when the first transition assertion times out', async () => {
    const firstTimeout = new Error('first transition timed out');
    const ctx = {
      tapBottomTab: jest.fn().mockResolvedValue(undefined),
      expectAnyText: jest.fn()
        .mockRejectedValueOnce(firstTimeout)
        .mockResolvedValueOnce(undefined),
    };

    await tapBottomTabUntilVisible(ctx, ['Settings'], ['Language'], {
      maxAttempts: 2,
      timeoutMs: 1_000,
    });

    expect(ctx.tapBottomTab).toHaveBeenCalledTimes(2);
    expect(ctx.expectAnyText).toHaveBeenCalledTimes(2);
  });
});

describe('android-scenarios npm defaults', () => {
  const packageJson = require('../../package.json');

  it('keeps the default npm scenario scripts on the fast core pack', () => {
    expect(packageJson.scripts['android:scenarios']).toContain('--pack core');
    expect(packageJson.scripts['android:scenarios:emulator']).toContain('--pack core');
  });

  it('exposes targeted scenario packs for dependency checks', () => {
    expect(packageJson.scripts['android:scenarios:catalog']).toContain('--pack catalog');
    expect(packageJson.scripts['android:scenarios:storage']).toContain('--pack storage');
    expect(packageJson.scripts['android:scenarios:storage']).toContain('--fail-on-skip');
    expect(packageJson.scripts['android:scenarios:attachments']).toContain('--pack attachments');
    expect(packageJson.scripts['android:scenarios:attachments-preconditioned']).toContain('--pack attachments-preconditioned');
    expect(packageJson.scripts['android:scenarios:attachments-preconditioned']).toContain('--preserve-running-app');
    expect(packageJson.scripts['android:scenarios:attachments-preconditioned']).toContain('--fail-on-skip');
    expect(packageJson.scripts['android:scenarios:attachments-prepared']).toContain('--pack attachments-prepared');
    expect(packageJson.scripts['android:scenarios:attachments-prepared']).toContain('--preserve-running-app');
    expect(packageJson.scripts['android:scenarios:attachments-prepared']).toContain('--fail-on-skip');
    expect(packageJson.scripts['android:scenarios:attachments-prepared-send']).toContain('--pack attachments-prepared-send');
    expect(packageJson.scripts['android:scenarios:attachments-prepared-send']).toContain('--preserve-running-app');
    expect(packageJson.scripts['android:scenarios:attachments-prepared-send']).toContain('--fail-on-skip');
    expect(packageJson.scripts['android:scenarios:dependency-ui']).toContain('--pack dependency-ui');
    expect(packageJson.scripts['android:scenarios:runtime']).toContain('--pack runtime');
    expect(packageJson.scripts['android:scenarios:runtime']).toContain('--fail-on-skip');
    expect(packageJson.scripts['android:scenarios:branch-regeneration']).toBe(
      'node ./scripts/android-scenarios.js --pack branch-regeneration --apk-variant release --fail-on-skip'
    );
    expect(packageJson.scripts['android:scenarios:native']).toContain('--pack native');
    expect(packageJson.scripts['android:scenarios:extended']).toContain('--pack extended');
  });

  it('keeps smoke verification on current-state attachments and prepared send opt-in', () => {
    const smokeScript = packageJson.scripts['verify:mobile-change:android:vision-smoke'];
    const preparedScript = packageJson.scripts['verify:mobile-change:android:vision-prepared'];
    const fullVisionScript = packageJson.scripts['verify:mobile-change:android:vision'];

    expect(smokeScript).toContain('verify:mobile-change');
    expect(smokeScript).toContain('android:scenarios:runtime');
    expect(smokeScript).toContain('android:scenarios:catalog');
    expect(smokeScript).toContain('android:scenarios:attachments');
    expect(smokeScript).toContain('android:scenarios:attachments -- --fail-on-skip');
    expect(smokeScript).not.toContain('android:scenarios:attachments-preconditioned');
    expect(smokeScript).not.toContain('android:scenarios:attachments-prepared');
    expect(smokeScript).not.toContain('android:scenarios:attachments-prepared-send');
    expect(preparedScript).toBe('npm run android:scenarios:attachments-prepared-send');
    expect(fullVisionScript).toBe('npm run verify:mobile-change:android:vision-smoke');
    expect(fullVisionScript).not.toContain('vision-prepared');
  });

  it('keeps prepared send ADB text input constrained and escaped', () => {
    expect(escapeAdbInputText('Describe prepared image')).toBe('Describe%sprepared%simage');
    expect(escapeAdbInputText('Describe prepared image 123')).toBe('Describe%sprepared%simage%s123');
    expect(() => escapeAdbInputText('Describe: prepared image')).toThrow(/ASCII letters/);
  });

  it('builds every document QA prompt in the constrained ADB input alphabet', () => {
    const scenarioPrompt = buildDocumentQaPromptSentinel('document-docx-send');
    const benchmarkPrompt = buildDocumentQaPromptSentinel('bench', 'four-documents', 2);

    expect(scenarioPrompt).toBe('PQA DOCUMENT DOCX SEND');
    expect(benchmarkPrompt).toBe('PQA BENCH FOUR DOCUMENTS 2');
    expect(escapeAdbInputText(scenarioPrompt)).toBe('PQA%sDOCUMENT%sDOCX%sSEND');
    expect(escapeAdbInputText(benchmarkPrompt)).toBe('PQA%sBENCH%sFOUR%sDOCUMENTS%s2');
    expect(() => buildDocumentQaPromptSentinel('document:docx')).toThrow(/Document QA prompt parts/);
  });

  it('adds the expected synthetic retrieval terms to document success prompts', () => {
    const prompt = buildDocumentQaRetrievalPrompt(
      buildDocumentQaPromptSentinel('document-docx-send'),
      ['zebra-end-991', 'orchid-742', 'orchid-742']
    );

    expect(prompt).toBe('PQA DOCUMENT DOCX SEND ORCHID 742 ZEBRA END 991');
    expect(escapeAdbInputText(prompt)).toBe(
      'PQA%sDOCUMENT%sDOCX%sSEND%sORCHID%s742%sZEBRA%sEND%s991'
    );
    expect(() => buildDocumentQaRetrievalPrompt('not-pqa', ['orchid-742'])).toThrow(
      /constrained PQA sentinel/
    );
    expect(() => buildDocumentQaRetrievalPrompt('PQA DOCUMENT', ['unknown'])).toThrow(
      /unknown sentinel/
    );
  });

  it('primes and injects a document prompt in bounded key-event batches', async () => {
    const prompt = 'Document prompt 123';
    const focusInput = jest.fn().mockResolvedValue(undefined);
    const runCommand = jest.fn();
    const onProgress = jest.fn();

    await inputFocusedTextForImmediateSend('adb', 'device-1', prompt, {
      focusSettleMs: 0,
      keyboardDismissSettleMs: 0,
      primerSettleMs: 0,
      clearSettleMs: 0,
      runCommand,
      delayFn: async () => undefined,
      focusInput,
      onProgress,
    });

    expect(focusInput).toHaveBeenCalledTimes(1);
    const promptBatches = buildAdbKeyEventBatches(prompt);
    expect(promptBatches.every((batch) => batch.length <= 16)).toBe(true);
    expect(promptBatches.flat()).toEqual([
      'KEYCODE_D', 'KEYCODE_O', 'KEYCODE_C', 'KEYCODE_U', 'KEYCODE_M', 'KEYCODE_E',
      'KEYCODE_N', 'KEYCODE_T', 'KEYCODE_SPACE', 'KEYCODE_P', 'KEYCODE_R', 'KEYCODE_O',
      'KEYCODE_M', 'KEYCODE_P', 'KEYCODE_T', 'KEYCODE_SPACE', 'KEYCODE_1', 'KEYCODE_2',
      'KEYCODE_3',
    ]);
    expect(runCommand.mock.calls.map(([, args]) => args)).toEqual([
      ['-s', 'device-1', 'shell', 'input', 'keyevent', 'KEYCODE_X'],
      ['-s', 'device-1', 'shell', 'input', 'keyevent', 'KEYCODE_DEL', 'KEYCODE_DEL'],
      ...promptBatches.map((batch) => ['-s', 'device-1', 'shell', 'input', 'keyevent', ...batch]),
      ['-s', 'device-1', 'shell', 'input', 'keyevent', 'KEYCODE_BACK'],
    ]);
    expect(runCommand.mock.calls.every(([, , options]) => options.timeout === 15_000)).toBe(true);
    expect(onProgress.mock.calls.map(([stage]) => stage)).toEqual([
      'prompt-focused',
      'prompt-primer-cleared',
      'prompt-injected',
      'keyboard-dismissed',
    ]);
  });

  it('records only allowlisted document QA host checkpoints without private values', () => {
    const runCommand = jest.fn();
    const logFn = jest.fn();

    recordDocumentQaHostCheckpoint('adb', 'device-1', 'prompt-injected', { runCommand, logFn });

    expect(runCommand).toHaveBeenCalledWith(
      'adb',
      ['-s', 'device-1', 'shell', 'log', '-p', 'i', '-t', 'PocketAnyDocQaHost', 'stage=prompt-injected'],
      { stdio: 'ignore' }
    );
    expect(logFn).toHaveBeenCalledWith('Document QA checkpoint: prompt-injected.');
    expect(() => recordDocumentQaHostCheckpoint(
      'adb',
      'device-1',
      'prompt=/private/path.docx',
      { runCommand, logFn }
    )).toThrow(/Unknown document QA host checkpoint/);
  });

  it('classifies a document stale-window hierarchy failure without private UI data', async () => {
    const reportFailure = jest.fn();

    await expect(assertDocumentSentinelsStayAbsent('adb', 'device-1', ['orchid-742'], {
      createSnapshot: () => {
        throw new Error('private hierarchy details');
      },
      reportFailure,
    })).rejects.toThrow('private hierarchy details');

    expect(reportFailure).toHaveBeenCalledWith('ui_hierarchy_unavailable');
  });

  it('classifies a stale document sentinel without logging its id', async () => {
    const reportFailure = jest.fn();
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="chat-prepared-document-sentinel-orchid-742" bounds="[1,1][2,2]" />
      </hierarchy>
    `);

    await expect(assertDocumentSentinelsStayAbsent('adb', 'device-1', ['orchid-742'], {
      createSnapshot: () => snapshot,
      reportFailure,
    })).rejects.toThrow(/stale document prompt sentinel/i);

    expect(reportFailure).toHaveBeenCalledWith('stale_sentinel_detected');
    expect(JSON.stringify(reportFailure.mock.calls)).not.toContain('orchid-742');
  });

  it('skips bootstrap launch when preserving a prepared running app', () => {
    const resolveSerial = jest.fn(() => 'emulator-5554');

    expect(buildScenarioLaunchPlan({ preserveRunningApp: true, emulator: true }, resolveSerial)).toEqual({
      shouldLaunch: false,
      serialBeforeLaunch: 'emulator-5554',
    });
    expect(resolveSerial).toHaveBeenCalledTimes(1);
  });

  it('keeps emulator bootstrap launch serial resolution after launch', () => {
    const resolveSerial = jest.fn(() => 'emulator-5554');

    expect(buildScenarioLaunchPlan({ preserveRunningApp: false, emulator: true }, resolveSerial)).toEqual({
      shouldLaunch: true,
      serialBeforeLaunch: null,
    });
    expect(resolveSerial).not.toHaveBeenCalled();
  });
});

describe('android-scenarios UI snapshot matching', () => {
  const snapshot = parseUiSnapshot(`
    <hierarchy>
      <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
      <node text="Home" content-desc="" clickable="true" bounds="[10,20][210,120]" />
      <node text="" content-desc="tab, Settings, 4 of 4" clickable="true" bounds="[800,2200][1000,2350]" />
    </hierarchy>
  `);

  it('matches any label from one parsed snapshot', () => {
    const match = findAnyNodeInSnapshot(snapshot, ['Missing', 'Home'], { visibleOnly: true });

    expect(match).toEqual(
      expect.objectContaining({
        label: 'Home',
      })
    );
    expect(match.node.text).toBe('Home');
  });

  it('matches a document error phrase inside the combined Android alert body', () => {
    const errorPhrase = 'This document is damaged or does not match its file type.';
    const alertSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Some documents could not be processed. Review the failed files before sending.&#10;&#10;pqa-invalid.docx: ${errorPhrase}" resource-id="android:id/message" bounds="[80,600][1000,1200]" />
      </hierarchy>
    `);

    expect(findAnyNodeInSnapshot(alertSnapshot, [errorPhrase], { visibleOnly: true })).toBeNull();
    expect(findAnyNodeInSnapshot(alertSnapshot, [errorPhrase], {
      visibleOnly: true,
      matchMode: 'fragment',
    })).toEqual(expect.objectContaining({
      label: errorPhrase,
      node: expect.objectContaining({ resourceId: 'android:id/message' }),
    }));
  });

  it('accepts a node from the final timeout-boundary snapshot', async () => {
    const finalSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Model Catalog" content-desc="" clickable="false" bounds="[100,120][980,220]" />
      </hierarchy>
    `);
    const createSnapshot = jest.fn(() => finalSnapshot);

    await expect(waitForAnyNode('adb', 'serial', ['Model Catalog'], {
      timeoutMs: 0,
      visibleOnly: true,
      createSnapshot,
    })).resolves.toEqual(expect.objectContaining({ label: 'Model Catalog' }));
    expect(createSnapshot).toHaveBeenCalledTimes(1);
  });

  it('uses the same final snapshot for timeout diagnostics', async () => {
    const finalSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Still loading" content-desc="" clickable="false" bounds="[100,120][980,220]" />
      </hierarchy>
    `);
    const createSnapshot = jest.fn(() => finalSnapshot);

    await expect(waitForAnyNode('adb', 'serial', ['Model Catalog'], {
      timeoutMs: 0,
      visibleOnly: true,
      createSnapshot,
    })).rejects.toThrow(/Visible UI: Still loading/);
    expect(createSnapshot).toHaveBeenCalledTimes(1);
  });

  it('accepts Home when it appears on the final recovery snapshot', async () => {
    const findAnyNodeNow = jest.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ label: 'Active model' });
    const ctx = {
      serial: 'device-1',
      ensureAppVisible: jest.fn().mockResolvedValue(undefined),
      dismissDebuggerBanner: jest.fn().mockResolvedValue(undefined),
      expectAnyText: jest.fn().mockRejectedValueOnce(new Error('boundary timeout')),
    };

    await expect(goToHome(ctx, {
      resolveAdbPath: () => 'adb',
      findAnyNodeNow,
      tryReachHome: jest.fn().mockResolvedValue(false),
    })).resolves.toBeUndefined();

    expect(findAnyNodeNow).toHaveBeenCalledTimes(2);
    expect(ctx.expectAnyText).toHaveBeenCalledTimes(1);
  });

  it('opens catalog scenarios through the bottom tab independently of the active-model CTA', async () => {
    const ctx = {
      tapBottomTab: jest.fn().mockResolvedValue(undefined),
      expectAnyText: jest.fn().mockResolvedValue(undefined),
    };
    const goHome = jest.fn().mockResolvedValue(undefined);
    const waitForModelWarmup = jest.fn().mockResolvedValue(undefined);

    await goToModelCatalog(ctx, { goToHome: goHome, waitForModelWarmup });

    expect(goHome).toHaveBeenCalledWith(ctx);
    expect(waitForModelWarmup).toHaveBeenCalledWith(ctx);
    expect(ctx.tapBottomTab).toHaveBeenCalledWith(expect.arrayContaining(['Models']));
    expect(ctx.expectAnyText).toHaveBeenCalledWith(expect.arrayContaining(['Model Catalog']));
  });

  it('matches a visible namespaced resource id and ignores offscreen duplicates', () => {
    const resourceSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-list-viewport" text="" content-desc="" clickable="false" bounds="[20,2500][1060,3000]" />
        <node resource-id="com.github.tah10n.pocketai:id/chat-list-viewport" text="" content-desc="" clickable="false" bounds="[20,300][1060,1800]" />
      </hierarchy>
    `);

    const node = findResourceIdInSnapshot(resourceSnapshot, 'chat-list-viewport', {
      visibleOnly: true,
    });

    expect(node?.resourceId).toBe('com.github.tah10n.pocketai:id/chat-list-viewport');
  });

  it('keeps an offscreen fourth document chip observable in a horizontal attachment tray', () => {
    const attachmentSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-document-attachment-chip-3" bounds="[1120,1900][1440,2050]" />
      </hierarchy>
    `);

    expect(findResourceIdInSnapshot(
      attachmentSnapshot,
      'chat-document-attachment-chip-3',
      { visibleOnly: true },
    )).toBeNull();
    expect(findResourceIdInSnapshot(
      attachmentSnapshot,
      'chat-document-attachment-chip-3',
    )).toEqual(expect.objectContaining({
      resourceId: 'chat-document-attachment-chip-3',
    }));
  });

  it('keeps native Glass sort options observable when Android reports inverted panel bounds', () => {
    const sortSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" bounds="[0,0][1080,2400]" />
        <node resource-id="models-sort-panel" bounds="[42,643][1038,627]" />
        <node text="Most popular" bounds="[166,790][367,627]" />
      </hierarchy>
    `);

    expect(findResourceIdInSnapshot(
      sortSnapshot,
      'models-sort-panel',
      { visibleOnly: true },
    )).toBeNull();
    expect(findResourceIdInSnapshot(sortSnapshot, 'models-sort-panel')).not.toBeNull();
    expect(findAnyNodeInSnapshot(
      sortSnapshot,
      ['Most popular'],
      { visibleOnly: false },
    )).not.toBeNull();
  });

  it('waits for an inverted Glass sort panel to leave the hierarchy before treating it as closed', async () => {
    const openSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node resource-id="models-sort-panel" bounds="[42,643][1038,627]" />
      </hierarchy>
    `);
    const closedSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
      </hierarchy>
    `);
    const createSnapshot = jest.fn()
      .mockReturnValueOnce(openSnapshot)
      .mockReturnValue(closedSnapshot);

    await waitForNoResourceId('adb', 'device-1', 'models-sort-panel', {
      visibleOnly: false,
      timeoutMs: 100,
      pollIntervalMs: 0,
      createSnapshot,
      delayFn: jest.fn().mockResolvedValue(undefined),
    });

    expect(createSnapshot).toHaveBeenCalledTimes(2);
  });

  it('does not treat stale composer text with an appended prompt as an exact prepared-send prompt match', () => {
    const uniquePrompt = 'Describe prepared image 12345 67890';
    const staleComposerSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="Old draft ${uniquePrompt}" content-desc="" clickable="true" bounds="[40,1900][900,2050]" />
        <node text="" content-desc="Send message" clickable="true" enabled="true" bounds="[920,2050][1040,2170]" />
      </hierarchy>
    `);

    expect(findAnyNodeInSnapshot(staleComposerSnapshot, [uniquePrompt], { visibleOnly: true })).toBeNull();
  });

  it('pairs prepared sent prompts with the adjacent message image preview', () => {
    const uniquePrompt = 'Describe prepared image 12345 67890';
    const sentSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Message image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,120][1040,520]" />
        <node text="Message image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,820][1040,1180]" />
        <node text="${uniquePrompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
      </hierarchy>
    `);

    const match = findPreparedSentMessageContext(sentSnapshot, uniquePrompt);

    expect(match?.promptMatch.node.text).toBe(uniquePrompt);
    expect(match?.messagePreviewMatch.node.bounds.top).toBe(820);
  });

  it('does not pair prepared sent prompts with distant stale image previews', () => {
    const uniquePrompt = 'Describe prepared image 12345 67890';
    const stalePreviewSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Message image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,120][1040,520]" />
        <node text="${uniquePrompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
      </hierarchy>
    `);

    expect(findPreparedSentMessageContext(stalePreviewSnapshot, uniquePrompt)).toBeNull();
  });

  it('matches normalized content descriptions from the same snapshot', () => {
    const node = findNodeInSnapshot(snapshot, 'Settings', { visibleOnly: true });

    expect(node).toBeTruthy();
    expect(node.clickable).toBe(true);
  });

  it('finds image attachment action by resource id but rejects lingering busy state', () => {
    const attachmentSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-attach-image-button" text="" content-desc="Attach an image from the photo library, busy" clickable="true" enabled="true" bounds="[58,1981][142,2065]" />
      </hierarchy>
    `);

    const match = findAttachImageActionInSnapshot(attachmentSnapshot, { visibleOnly: true });

    expect(match).toBeTruthy();
    expect(isAttachmentActionBusy(match.node)).toBe(true);
    expect(() => assertAttachmentActionAvailable(match)).toThrow(/still busy/);
  });

  it('finds the collapsed attachment menu action by resource id', () => {
    const attachmentSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-attach-menu-button" text="" content-desc="Attach file" clickable="true" enabled="true" bounds="[58,1981][142,2065]" />
      </hierarchy>
    `);

    const match = findAttachMenuActionInSnapshot(attachmentSnapshot, { visibleOnly: true });

    expect(match).toBeTruthy();
    expect(match.node.resourceId).toBe('chat-attach-menu-button');
  });

  it('treats any visible Pocket AI route as app foreground', () => {
    const appRouteSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" package="android" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Access token" content-desc="" package="com.github.tah10n.pocketai" clickable="false" bounds="[10,20][300,120]" />
      </hierarchy>
    `);

    expect(isAppForegroundSnapshot(appRouteSnapshot)).toBe(true);
  });

  it('does not confuse launcher UI with app foreground content', () => {
    const launcherSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="Pocket AI" content-desc="" package="com.google.android.apps.nexuslauncher" clickable="true" bounds="[10,20][300,120]" />
      </hierarchy>
    `);

    expect(isAppForegroundSnapshot(launcherSnapshot)).toBe(false);
  });

  it('recognizes app foreground content when package names are hidden by the UI dump', () => {
    const appSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" package="android" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Pocket AI" content-desc="" package="android" clickable="false" bounds="[148,177][396,216]" />
        <node text="NO MODEL LOADED" content-desc="" package="android" clickable="false" bounds="[78,337][373,377]" />
        <node text="Choose a local model" content-desc="" package="android" clickable="false" bounds="[78,496][588,535]" />
        <node text="Browse models" content-desc="" package="android" clickable="true" bounds="[714,581][1003,649]" />
      </hierarchy>
    `);

    expect(isAppForegroundSnapshot(appSnapshot)).toBe(true);
  });

  it('prefers waiting over closing the app when an ANR dialog appears', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" package="android" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Pocket AI isn't responding" content-desc="" package="android" clickable="false" bounds="[70,1200][1000,1300]" />
        <node text="Close app" content-desc="" package="android" clickable="true" bounds="[200,1400][820,1510]" />
        <node text="Wait" content-desc="" package="android" clickable="true" bounds="[200,1560][820,1670]" />
      </hierarchy>
    `);

    expect(findBlockingSystemDialogAction(snapshot)).toEqual(
      expect.objectContaining({
        kind: 'wait',
        label: 'Wait',
      })
    );
  });

  it('treats text under the floating tab bar as visible but unsafe to tap', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="" content-desc="icon, Language, English (US)" clickable="true" bounds="[37,2174][1043,2378]" />
        <node text="" content-desc="icon, Language, English (US)" clickable="true" bounds="[37,1600][1043,1804]" />
      </hierarchy>
    `);

    const bottomLanguage = findAnyNodeInSnapshot(snapshot, ['Language'], { visibleOnly: true });
    const safeLanguage = findAnyNodeClearOfBottomOverlay(snapshot, ['Language']);

    expect(bottomLanguage).toBeTruthy();
    expect(isBoundsClearOfBottomOverlay(bottomLanguage.node.bounds, snapshot.viewportBounds)).toBe(false);
    expect(safeLanguage.node.bounds.centerY).toBe(1702);
    expect(isBoundsClearOfBottomOverlay(safeLanguage.node.bounds, snapshot.viewportBounds)).toBe(true);
  });

  it('fails the catalog smoke when a standalone adapter row is offered or no file is shown', () => {
    function picker(fileName) {
      return parseUiSnapshot(`<hierarchy>
        <node bounds="[0,0][1080,2412]" />
        <node resource-id="test.qa:id/model-variant-org/model-${fileName}" clickable="true" bounds="[0,10][800,200]" />
      </hierarchy>`);
    }
    expect(() => assertStandalonePickerRows(picker('recompute/Base-Repair-LoRA.gguf'))).toThrow(/adapter/iu);
    expect(() => assertStandalonePickerRows(picker('merged-LoRA-Q5_K_M.gguf'))).not.toThrow();
    expect(() => assertStandalonePickerRows(picker('Base-LoRA-merged-Q4_K_M.gguf'))).not.toThrow();
    expect(() => assertStandalonePickerRows(picker(''))).toThrow(/no visible/iu);
  });

  it('skips variant buttons underneath the floating search and sort controls', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2412]" />
        <node resource-id="models-search-input" bounds="[61,284][1019,383]" />
        <node resource-id="test.qa:id/models-filter-triggers" bounds="[42,533][1038,627]" />
        <node resource-id="model-variant-selector-covered" clickable="true" bounds="[77,284][1004,421]" />
        <node resource-id="model-variant-selector-disabled" clickable="true" enabled="false" bounds="[77,692][1004,764]" />
        <node resource-id="test.qa:id/model-variant-selector-open" clickable="true" bounds="[77,846][1004,983]" />
        <node resource-id="model-variant-selector-clipped" clickable="true" bounds="[77,2110][1004,2121]" />
      </hierarchy>
    `);
    expect(findVisibleVariantSelector(snapshot)?.node.resourceId)
      .toBe('test.qa:id/model-variant-selector-open');
  });

  it.each(['models-catalog-controls', 'models-floating-filter-row', 'models-sort-toggle'])(
    'does not tap behind the measured bottom edge of %s', id => {
      const snapshot = parseUiSnapshot(`
        <hierarchy>
          <node bounds="[0,0][1080,2412]" />
          <node resource-id="${id}" bounds="[42,520][1038,753]" />
          <node resource-id="model-variant-selector-clipped" clickable="true" bounds="[77,675][1004,779]" />
          <node text="Q4_0 - 3 GB" clickable="true" bounds="[77,452][1004,507]" />
        </hierarchy>
      `);
      expect(findVisibleVariantSelector(snapshot)).toBeNull();
    },
  );

  it.each(['models-sort-panel', 'models-filter-panel'])('waits for %s to close before tapping a card', id => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2412]" />
        <node resource-id="${id}" bounds="[42,583][1038,1600]" />
        <node resource-id="model-variant-selector-open" clickable="true" bounds="[77,846][1004,983]" />
      </hierarchy>
    `);
    expect(findVisibleVariantSelector(snapshot)).toBeNull();
  });

  it('does not guess from nearby file sizes when the identified selector is disabled', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2412]" />
        <node resource-id="model-variant-selector-busy" clickable="true" enabled="false" bounds="[77,846][1004,983]" />
        <node text="Q4_0 - 3 GB" clickable="true" bounds="[77,1020][1004,1170]" />
      </hierarchy>
    `);
    expect(findVisibleVariantSelector(snapshot)).toBeNull();
  });

  it('prefers an enabled file selector to smaller controls containing a size', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2412]" />
        <node text="Q4_0 - 3 GB" clickable="true" bounds="[77,952][1004,1007]" />
        <node resource-id="model-variant-selector-open" clickable="true" bounds="[77,1220][1004,1357]" />
      </hierarchy>
    `);
    expect(findVisibleVariantSelector(snapshot)?.node.resourceId)
      .toBe('model-variant-selector-open');
  });

  it('finds quantization selector rows by the compact value text', () => {
    const compactSelectorSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Q4_K_M - 3.80 GB" content-desc="" clickable="true" bounds="[40,500][1040,590]" />
        <node text="Quantization" content-desc="" clickable="true" bounds="[40,2100][1040,2190]" />
      </hierarchy>
    `);

    const match = findVisibleVariantSelector(compactSelectorSnapshot);

    expect(match).toBeTruthy();
    expect(match.node.text).toBe('Q4_K_M - 3.80 GB');
  });

  it('ignores read-only quantization text when opening variant picker rows', () => {
    const compactSelectorSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Q4_K_M - 3.80 GB" content-desc="" clickable="false" bounds="[40,500][1040,590]" />
        <node text="" content-desc="Choose GGUF file, current: Q8_0 - 7.20 GB" clickable="true" bounds="[40,700][1040,790]" />
      </hierarchy>
    `);

    const match = findVisibleVariantSelector(compactSelectorSnapshot);

    expect(match).toBeTruthy();
    expect(match.node.contentDesc).toBe('Choose GGUF file, current: Q8_0 - 7.20 GB');
  });

  it('recognizes a generic GGUF variant row by its stable selector resource id', () => {
    const genericSelectorSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node resource-id="model-variant-selector-deepseek-v4-gguf" text="" content-desc="Choose GGUF file, current: GGUF - 86.72 GB" clickable="true" bounds="[40,500][1040,620]" />
        <node text="GGUF - 86.72 GB" content-desc="" clickable="false" bounds="[80,520][760,600]" />
      </hierarchy>
    `);

    const match = findVisibleVariantSelector(genericSelectorSnapshot);

    expect(match).toBeTruthy();
    expect(match.node.resourceId).toBe('model-variant-selector-deepseek-v4-gguf');
  });

  it('finds i-quant and float selector rows by the compact value text', () => {
    const compactSelectorSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="IQ4_XS - 2.10 GB" content-desc="" clickable="true" bounds="[40,500][1040,590]" />
        <node text="F16 - unknown" content-desc="" clickable="true" bounds="[40,700][1040,790]" />
      </hierarchy>
    `);

    const match = findVisibleVariantSelector(compactSelectorSnapshot);

    expect(match).toBeTruthy();
    expect(match.node.text).toBe('IQ4_XS - 2.10 GB');

    const f16SelectorSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="F16 - unknown" content-desc="" clickable="true" bounds="[40,700][1040,790]" />
      </hierarchy>
    `);

    const f16Match = findVisibleVariantSelector(f16SelectorSnapshot);

    expect(f16Match).toBeTruthy();
    expect(f16Match.node.text).toBe('F16 - unknown');
  });
});

describe('android-scenarios variant picker helpers', () => {
  it('does not tap catalog rows when the variant picker is already open', async () => {
    const tapBounds = jest.fn();
    const createUiSnapshot = jest.fn();
    const waitForAnyNode = jest.fn();

    await openFirstVisibleVariantPicker(
      {
        serial: 'emulator-5554',
        swipeUp: jest.fn(),
      },
      {
        resolveAdbPath: () => 'adb',
        findAnyNodeNow: jest.fn().mockResolvedValue({ label: 'Choose GGUF file' }),
        createUiSnapshot,
        tapBounds,
        waitForAnyNode,
      }
    );

    expect(createUiSnapshot).not.toHaveBeenCalled();
    expect(tapBounds).not.toHaveBeenCalled();
    expect(waitForAnyNode).not.toHaveBeenCalled();
  });

  it('uses a bounded title wait after tapping a quantization candidate', async () => {
    const ctx = {
      serial: 'emulator-5554',
      swipeUp: jest.fn(),
    };
    const tapBounds = jest.fn();
    const waitForAnyNode = jest.fn().mockResolvedValue({ label: 'Choose GGUF file' });

    await openFirstVisibleVariantPicker(ctx, {
      resolveAdbPath: () => 'adb',
      findAnyNodeNow: jest.fn().mockResolvedValue(null),
      createUiSnapshot: jest.fn(() => parseUiSnapshot(`
        <hierarchy>
          <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
          <node text="Q4_K_M - 3.80 GB" content-desc="" clickable="true" bounds="[40,500][1040,590]" />
        </hierarchy>
      `)),
      tapBounds,
      waitForAnyNode,
      waitAfterTapTimeoutMs: 123,
    });

    expect(tapBounds).toHaveBeenCalledWith(
      'adb',
      'emulator-5554',
      expect.objectContaining({ centerY: 545 })
    );
    expect(waitForAnyNode).toHaveBeenCalledWith(
      'adb',
      'emulator-5554',
      expect.arrayContaining(['Choose GGUF file']),
      { timeoutMs: 123, visibleOnly: true }
    );
    expect(ctx.swipeUp).not.toHaveBeenCalled();
  });

  it('waits for catalog loading to finish before scanning variant picker rows', async () => {
    const ctx = {
      serial: 'emulator-5554',
      swipeUp: jest.fn(),
    };
    const createUiSnapshot = jest.fn()
      .mockReturnValueOnce(parseUiSnapshot(`
        <hierarchy>
          <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
          <node text="Searching Hugging Face..." content-desc="" clickable="false" bounds="[40,500][1040,590]" />
        </hierarchy>
      `))
      .mockReturnValueOnce(parseUiSnapshot(`
        <hierarchy>
          <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
          <node text="Q4_K_M - 3.80 GB" content-desc="" clickable="true" bounds="[40,500][1040,590]" />
        </hierarchy>
      `))
      .mockReturnValueOnce(parseUiSnapshot(`
        <hierarchy>
          <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
          <node text="Q4_K_M - 3.80 GB" content-desc="" clickable="true" bounds="[40,500][1040,590]" />
        </hierarchy>
      `));
    const delayFn = jest.fn().mockResolvedValue(undefined);

    await openFirstVisibleVariantPicker(ctx, {
      resolveAdbPath: () => 'adb',
      findAnyNodeNow: jest.fn().mockResolvedValue(null),
      createUiSnapshot,
      tapBounds: jest.fn(),
      waitForAnyNode: jest.fn().mockResolvedValue({ label: 'Choose GGUF file' }),
      delayFn,
      catalogReadyPollIntervalMs: 1,
    });

    expect(delayFn).toHaveBeenCalledWith(1);
    expect(createUiSnapshot).toHaveBeenCalledTimes(3);
  });

  it('scrolls an open filter panel out of the way while looking for catalog variant rows', async () => {
    let rowsVisible = false;
    const ctx = {
      serial: 'emulator-5554',
      swipeUp: jest.fn(async () => {
        rowsVisible = true;
      }),
    };
    const createUiSnapshot = jest.fn(() => parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        ${rowsVisible
          ? '<node text="Q4_K_M - 3.80 GB" content-desc="" clickable="true" bounds="[40,500][1040,590]" />'
          : '<node resource-id="models-filter-panel" text="" content-desc="" clickable="false" bounds="[40,220][1040,1200]" />'}
      </hierarchy>
    `));
    const tapBounds = jest.fn();

    await openFirstVisibleVariantPicker(ctx, {
      resolveAdbPath: () => 'adb',
      findAnyNodeNow: jest.fn().mockResolvedValue(null),
      createUiSnapshot,
      tapBounds,
      waitForAnyNode: jest.fn().mockResolvedValue({ label: 'Choose GGUF file' }),
      delayFn: jest.fn().mockResolvedValue(undefined),
      catalogReadyPollIntervalMs: 0,
    });

    expect(ctx.swipeUp).toHaveBeenCalledTimes(1);
    expect(tapBounds).toHaveBeenCalledWith(
      'adb',
      'emulator-5554',
      expect.objectContaining({ centerY: 545 })
    );
  });

  it('rethrows non-timeout errors from the post-tap picker title wait', async () => {
    const ctx = {
      serial: 'emulator-5554',
      swipeUp: jest.fn(),
    };
    const waitError = new Error('adb device offline');

    await expect(openFirstVisibleVariantPicker(ctx, {
      resolveAdbPath: () => 'adb',
      findAnyNodeNow: jest.fn().mockResolvedValue(null),
      createUiSnapshot: jest.fn(() => parseUiSnapshot(`
        <hierarchy>
          <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
          <node text="Q4_K_M - 3.80 GB" content-desc="" clickable="true" bounds="[40,500][1040,590]" />
        </hierarchy>
      `)),
      tapBounds: jest.fn(),
      waitForAnyNode: jest.fn().mockRejectedValue(waitError),
    })).rejects.toThrow('adb device offline');

    expect(ctx.swipeUp).not.toHaveBeenCalled();
  });

  it('clears persisted and visible empty-state filters before catalog assertions', async () => {
    const ctx = {
      serial: 'emulator-5554',
      expectAnyText: jest.fn().mockResolvedValue(undefined),
    };
    const setFilterPanelOpen = jest.fn().mockResolvedValue(undefined);
    const clearFilters = jest.fn().mockResolvedValue(undefined);
    const clearEmptyFilters = jest.fn().mockResolvedValue(true);

    await prepareCatalogForUnfilteredResults(ctx, {
      resolveAdbPath: () => 'adb',
      setCatalogFilterPanelOpen: setFilterPanelOpen,
      clearCatalogFiltersIfPresent: clearFilters,
      clearEmptyCatalogFiltersIfPresent: clearEmptyFilters,
    });

    expect(setFilterPanelOpen).toHaveBeenNthCalledWith(1, 'adb', 'emulator-5554', true);
    expect(clearFilters).toHaveBeenCalledWith('adb', 'emulator-5554');
    expect(setFilterPanelOpen).toHaveBeenNthCalledWith(2, 'adb', 'emulator-5554', false);
    expect(clearEmptyFilters).toHaveBeenCalledWith(ctx, 'adb');
    expect(ctx.expectAnyText).toHaveBeenCalledWith(expect.arrayContaining(['Model Catalog']));
  });

  it('normalizes catalog tab and filters before variant-picker smoke opens rows', async () => {
    const ctx = {
      serial: 'emulator-5554',
      tapAnyText: jest.fn().mockResolvedValue(undefined),
      expectAnyText: jest.fn().mockResolvedValue(undefined),
    };
    const findAnyNodeNow = jest.fn()
      .mockResolvedValueOnce({ node: { bounds: { centerX: 100, centerY: 100 } } })
      .mockResolvedValueOnce({ node: { bounds: { centerX: 500, centerY: 900 } } });
    const setFilterPanelOpen = jest.fn().mockResolvedValue(undefined);
    const clearFilters = jest.fn().mockResolvedValue(undefined);

    await prepareCatalogForVariantPickerSmokeScenario(ctx, {
      resolveAdbPath: () => 'adb',
      findAnyNodeNow,
      setCatalogFilterPanelOpen: setFilterPanelOpen,
      clearCatalogFiltersIfPresent: clearFilters,
    });

    expect(ctx.tapAnyText).toHaveBeenNthCalledWith(
      1,
      expect.arrayContaining(['All Models']),
      expect.objectContaining({ timeoutMs: 5_000 })
    );
    expect(setFilterPanelOpen).toHaveBeenNthCalledWith(1, 'adb', 'emulator-5554', true);
    expect(setFilterPanelOpen).toHaveBeenNthCalledWith(2, 'adb', 'emulator-5554', false);
    expect(clearFilters).toHaveBeenCalledWith('adb', 'emulator-5554');
    expect(setFilterPanelOpen).toHaveBeenCalledTimes(2);
    expect(ctx.tapAnyText).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining(['Clear filters']),
      expect.objectContaining({ timeoutMs: 5_000 })
    );
    expect(ctx.tapAnyText).toHaveBeenCalledTimes(2);
    expect(ctx.expectAnyText).toHaveBeenCalledWith(expect.arrayContaining(['Model Catalog']), { timeoutMs: 8_000 });
  });
});

describe('android-scenarios bounded chat swipes', () => {
  it('uses each current chat snapshot to keep resource scans inside a shifted viewport', async () => {
    const initialSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node
          resource-id="chat-qa-arm-before-first-output"
          bounds="[44,676][290,760]"
          displayed="true"
        />
        <node
          resource-id="chat-list-viewport"
          bounds="[32,766][1049,2412]"
          displayed="true"
        />
        <node
          resource-id="chat-input-bar-container"
          bounds="[0,1938][1080,2106]"
          displayed="true"
        />
      </hierarchy>
    `);
    const targetSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node
          resource-id="chat-list-viewport"
          bounds="[32,766][1049,2412]"
          displayed="true"
        />
        <node
          resource-id="regenerate-message-message-reasoning"
          bounds="[897,1358][960,1421]"
          displayed="true"
          enabled="true"
        />
      </hierarchy>
    `);
    const readSnapshot = jest.fn()
      .mockReturnValueOnce(initialSnapshot)
      .mockReturnValueOnce(targetSnapshot);
    const ctx = {
      serial: 'emulator-5554',
      swipeDown: jest.fn(),
      swipeUp: jest.fn(),
    };

    const target = await findChatResourceWithScroll(
      ctx,
      'regenerate-message-message-reasoning',
      { adbPath: 'adb', maxSwipes: 1, readSnapshot }
    );

    expect(target.resourceId).toBe('regenerate-message-message-reasoning');
    expect(ctx.swipeDown).toHaveBeenCalledWith({ snapshot: initialSnapshot });
    expect(ctx.swipeUp).not.toHaveBeenCalled();
    expect(readSnapshot).toHaveBeenCalledTimes(2);
  });

  it('scrolls past a regenerate action hidden under the composer before returning it', async () => {
    const obscuredSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node
          resource-id="chat-list-viewport"
          bounds="[32,451][1049,2412]"
          displayed="true"
        />
        <node
          resource-id="chat-input-bar-container"
          bounds="[0,1938][1080,2106]"
          displayed="true"
        />
        <node
          resource-id="regenerate-message-message-image"
          bounds="[897,2274][960,2337]"
          displayed="true"
          enabled="true"
        />
      </hierarchy>
    `);
    const tappableSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node
          resource-id="chat-list-viewport"
          bounds="[32,451][1049,2412]"
          displayed="true"
        />
        <node
          resource-id="chat-input-bar-container"
          bounds="[0,1938][1080,2106]"
          displayed="true"
        />
        <node
          resource-id="regenerate-message-message-image"
          bounds="[897,1600][960,1663]"
          displayed="true"
          enabled="true"
        />
      </hierarchy>
    `);
    const readSnapshot = jest.fn()
      .mockReturnValueOnce(obscuredSnapshot)
      .mockReturnValueOnce(tappableSnapshot);
    const ctx = {
      serial: 'emulator-5554',
      swipeDown: jest.fn(),
      swipeUp: jest.fn(),
    };

    const target = await findChatResourceWithScroll(
      ctx,
      'regenerate-message-message-image',
      {
        adbPath: 'adb',
        maxSwipes: 1,
        readSnapshot,
        requireTapSafe: true,
      }
    );

    expect(target.bounds.centerY).toBe(1632);
    expect(ctx.swipeDown).toHaveBeenCalledWith({ snapshot: obscuredSnapshot });
    expect(ctx.swipeUp).not.toHaveBeenCalled();
    expect(readSnapshot).toHaveBeenCalledTimes(2);
  });

  it('scrolls past a clipped regenerate action with inverted bounds before returning it', async () => {
    const clippedSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="chat-list-viewport" bounds="[32,775][1049,2412]" />
        <node resource-id="chat-input-bar-container" bounds="[0,1938][1080,2106]" />
        <node
          resource-id="regenerate-message-message-reasoning"
          bounds="[897,775][960,404]"
          enabled="true"
        />
      </hierarchy>
    `);
    const tappableSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="chat-list-viewport" bounds="[32,775][1049,2412]" />
        <node resource-id="chat-input-bar-container" bounds="[0,1938][1080,2106]" />
        <node
          resource-id="regenerate-message-message-reasoning"
          bounds="[897,1358][960,1421]"
          enabled="true"
        />
      </hierarchy>
    `);
    const readSnapshot = jest.fn()
      .mockReturnValueOnce(clippedSnapshot)
      .mockReturnValueOnce(tappableSnapshot);
    const ctx = {
      serial: 'emulator-5554',
      swipeDown: jest.fn(),
      swipeUp: jest.fn(),
    };

    const target = await findChatResourceWithScroll(
      ctx,
      'regenerate-message-message-reasoning',
      {
        adbPath: 'adb',
        maxSwipes: 1,
        readSnapshot,
        requireTapSafe: true,
      }
    );

    expect(target.bounds.centerY).toBe(1390);
    expect(ctx.swipeDown).toHaveBeenCalledWith({ snapshot: clippedSnapshot });
    expect(ctx.swipeUp).not.toHaveBeenCalled();
    expect(readSnapshot).toHaveBeenCalledTimes(2);
  });

  it('starts topology swipes inside the visible list below recovery banners and above the composer', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node
          resource-id="chat-qa-arm-before-first-output"
          bounds="[44,676][290,760]"
          displayed="true"
        />
        <node
          resource-id="chat-list-viewport"
          bounds="[32,766][1049,2412]"
          displayed="true"
        />
        <node
          resource-id="chat-input-bar-container"
          bounds="[0,1938][1080,2106]"
          displayed="true"
        />
      </hierarchy>
    `);

    expect(resolveScenarioVerticalSwipeGesture(snapshot, 'down')).toEqual({
      startX: 541,
      startY: 926,
      endX: 541,
      endY: 1778,
    });
    expect(resolveScenarioVerticalSwipeGesture(snapshot, 'up')).toEqual({
      startX: 541,
      startY: 1778,
      endX: 541,
      endY: 926,
    });
    expect(resolveScenarioVerticalSwipeGesture(snapshot, 'down', {
      maxDistancePx: 480,
    })).toEqual({
      startX: 541,
      startY: 926,
      endX: 541,
      endY: 1406,
    });
    expect(resolveScenarioVerticalSwipeGesture(snapshot, 'up', {
      maxDistancePx: 480,
    })).toEqual({
      startX: 541,
      startY: 1778,
      endX: 541,
      endY: 1298,
    });
  });

  it('retains bounded fallback gestures outside the chat viewport', () => {
    const snapshot = parseUiSnapshot('<hierarchy><node bounds="[0,0][1080,2412]" /></hierarchy>');

    expect(resolveScenarioVerticalSwipeGesture(snapshot, 'down')).toEqual({
      startX: 540,
      startY: 700,
      endX: 540,
      endY: 1700,
    });
    expect(() => resolveScenarioVerticalSwipeGesture(snapshot, 'sideways'))
      .toThrow(/Unsupported scenario swipe direction/);
  });
});

describe('android-scenarios UI hierarchy capture', () => {
  const xml = '<hierarchy rotation="0"><node text="Pocket AI" bounds="[0,0][1,1]" /></hierarchy>';
  const success = { status: 0, stdout: '<?xml version="1.0"?>' + xml + 'UI hierchary dumped to: /dev/tty' };
  const timeout = { error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) };
  const offline = { status: 1, stderr: "error: device 'device-1' not found" };
  const dumpArgs = ['-s', 'device-1', 'exec-out', 'uiautomator', 'dump', '/dev/tty'];

  it('waits for the target serial on disconnect and reads a fresh inline snapshot on retry', () => {
    const sleepSync = jest.fn();
    const spawnSync = jest.fn()
      .mockReturnValueOnce(offline)
      .mockReturnValueOnce({ status: 0 })
      .mockReturnValueOnce(success);

    expect(dumpUiHierarchy('adb', 'device-1', {
      maxAttempts: 2, retryDelayMs: 1, sleepSync, spawnSync,
    })).toBe(xml);
    expect(spawnSync.mock.calls.map(([, args]) => args)).toEqual([
      dumpArgs, ['-s', 'device-1', 'wait-for-device'], dumpArgs,
    ]);
    expect(spawnSync.mock.calls.map(([, , options]) => options.timeout)).toEqual([5000, 15000, 5000]);
    expect(sleepSync).toHaveBeenCalledWith(1);
  });

  it.each([
    ['ordinary', dumpUiHierarchy, 5000],
    ['retrieval', dumpRetrievalUiHierarchy, 15000],
    ['speech and document generation', dumpStreamingUiHierarchy, 15000],
  ])('uses the %s budget from the first dump and retries without an intermediate file', (_name, dump, budgetMs) => {
    const sleepSync = jest.fn();
    const spawnSync = jest.fn().mockReturnValueOnce(timeout).mockReturnValueOnce(success);

    expect(dump('adb', 'device-1', { spawnSync, sleepSync, retryDelayMs: 7 })).toBe(xml);
    expect(spawnSync.mock.calls.map(([, args]) => args)).toEqual([dumpArgs, dumpArgs]);
    expect(spawnSync.mock.calls.map(([, , options]) => options.timeout)).toEqual([budgetMs, budgetMs]);
    expect(sleepSync).toHaveBeenCalledWith(7);
  });

  it('keeps ordinary timeouts fatal after four attempts', () => {
    const spawnSync = jest.fn(() => timeout);
    const sleepSync = jest.fn();
    expect(() => dumpUiHierarchy('adb', 'device-1', { spawnSync, sleepSync })).toThrow(/ETIMEDOUT/);
    expect(spawnSync.mock.calls.map(([, , options]) => options.timeout)).toEqual([5000, 5000, 5000, 5000]);
    expect(sleepSync).toHaveBeenCalledTimes(3);
  });

  it('lets retrieval polling wait for fresh evidence after a run of timeouts', () => {
    const spawnSync = jest.fn(() => timeout);
    const options = { spawnSync, sleepSync: jest.fn() };
    expect(dumpRetrievalUiHierarchy('adb', 'device-1', options)).toBe('');
    expect(spawnSync).toHaveBeenCalledTimes(4);
    spawnSync.mockReturnValueOnce(success);
    expect(dumpRetrievalUiHierarchy('adb', 'device-1', options)).toBe(xml);
  });

  it.each([
    ['empty success', { status: 0, stdout: '' }],
    ['partial XML', { status: 0, stdout: '<hierarchy><node text="stale" />' }],
    ['error on stdout', { status: 0, stdout: 'ERROR: could not get idle state.' }],
    ['error on stderr', { ...success, stderr: 'ERROR: could not get idle state.' }],
    ['command failure', { status: 1, stdout: xml }],
  ])('rejects %s even after a retrieval timeout', (_name, failure) => {
    const spawnSync = jest.fn().mockReturnValueOnce(timeout).mockReturnValueOnce(failure);
    expect(() => dumpRetrievalUiHierarchy('adb', 'device-1', {
      spawnSync, sleepSync: jest.fn(), maxAttempts: 2,
    })).toThrow(/Failed to dump Android UI hierarchy/);
    expect(spawnSync.mock.calls.map(([, args]) => args)).toEqual([dumpArgs, dumpArgs]);
  });

  it('distinguishes a busy device from a truncated retrieval snapshot without exposing screen content', () => {
    const spawnSync = jest.fn().mockReturnValueOnce(timeout)
      .mockReturnValueOnce({ status: 0, stdout: 'ERROR: could not get idle state.' })
      .mockReturnValueOnce({ status: 0, stdout: '<hierarchy><node text="private-screen-content" />' });
    const capture = () => dumpRetrievalUiHierarchy('adb', 'device-1', {
      spawnSync, sleepSync: jest.fn(), maxAttempts: 3,
    });
    const result = jest.fn(capture);
    expect(result).toThrow(/ETIMEDOUT.*idle state.*no complete UI hierarchy/);
    expect(result.mock.results[0].value.message).not.toContain('private-screen-content');
  });

  it('does not retry failed launches of adb', () => {
    const error = Object.assign(new Error('missing adb'), { code: 'ENOENT' });
    const spawnSync = jest.fn(() => ({ error }));
    expect(() => dumpRetrievalUiHierarchy('adb', 'device-1', { spawnSync })).toThrow(error);
    expect(spawnSync).toHaveBeenCalledTimes(1);
  });
});

describe('android-scenarios catalog risk matching', () => {
  it.each(['en', 'ru'])('recognizes localized RAM risks but excludes positive estimates in %s', (language) => {
    const { models } = require(`../../src/i18n/locales/${language}.json`);
    const findCard = (label) => findCatalogRiskModelCard('ignored', 'ignored', parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="${label.toUpperCase()}" content-desc="" clickable="false" bounds="[40,500][400,560]" />
        <node text="Details" content-desc="" clickable="true" bounds="[820,500][1020,560]" />
      </hierarchy>
    `));
    expect(findCard(models.ramFitYes)).toBeNull();
    for (const label of [models.ramLikelyOom, models.ramBorderline, models.ramWarning, models.ramFitUnknown]) {
      expect(findCard(label)).toBeTruthy();
    }
  });

  it('picks the details CTA closest to a visible RAM-risk badge', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="RAM Warning" content-desc="" clickable="false" bounds="[40,500][260,560]" />
        <node text="Details" content-desc="" clickable="true" bounds="[820,500][1020,560]" />
        <node text="Details" content-desc="" clickable="true" bounds="[820,1200][1020,1260]" />
      </hierarchy>
    `);

    const card = findCatalogRiskModelCard('ignored', 'ignored', snapshot);

    expect(card).toBeTruthy();
    expect(card.detailsNode.bounds.centerY).toBe(530);
  });

  it('ignores catalog detail CTAs hidden under the floating tab bar', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="RAM Warning" content-desc="" clickable="false" bounds="[40,500][260,560]" />
        <node text="Details" content-desc="" clickable="true" bounds="[820,2174][1020,2378]" />
      </hierarchy>
    `);

    expect(findCatalogRiskModelCard('ignored', 'ignored', snapshot)).toBeNull();
  });

  it('scores the closest node pair by vertical proximity first', () => {
    const pair = pickClosestNodePair(
      [{ bounds: { centerX: 100, centerY: 400 } }],
      [
        { bounds: { centerX: 900, centerY: 420 } },
        { bounds: { centerX: 900, centerY: 900 } },
      ]
    );

    expect(pair.targetNode.bounds.centerY).toBe(420);
  });
});

describe('android-scenarios CLI parsing', () => {
  it('parses the bootstrap screenshot flag', () => {
    expect(parseCliOptions(['--bootstrap-screenshot'])).toEqual(
      expect.objectContaining({
        bootstrapScreenshot: true,
      })
    );
  });

  it('defaults to the core scenario pack', () => {
    expect(parseCliOptions([])).toEqual(
      expect.objectContaining({
        pack: 'core',
      })
    );
  });

  it('parses the requested scenario pack', () => {
    expect(parseCliOptions(['--pack', 'all'])).toEqual(
      expect.objectContaining({
        pack: 'all',
      })
    );
  });

  it('always isolates the document pack from an installed user app', () => {
    const options = parseCliOptions(['--pack', 'documents']);

    expect(options).toEqual(expect.objectContaining({
      pack: 'documents',
      isolatedQaInstall: true,
    }));
    expect(buildSmokeLaunchArgs(options, null)).toContain('--isolated-qa-install');
  });

  it('always isolates the native pack from an installed user app', () => {
    const options = parseCliOptions(['--pack', 'native']);

    expect(options).toEqual(expect.objectContaining({
      pack: 'native',
      isolatedQaInstall: true,
    }));
    expect(buildSmokeLaunchArgs(options, null)).toContain('--isolated-qa-install');
  });

  it('does not expose optional scenarios as a named pack', () => {
    expect(() => parseCliOptions(['--pack', 'optional'])).toThrow('Unknown scenario pack "optional"');
  });
});

describe('android-scenarios pack selection', () => {
  const scenarios = buildScenarios();

  // The mocked ADB hierarchy never changes with wall time. Drive the real
  // polling, warmup and menu delays on one clock, including Date.now().
  async function runMockAttachmentScenario(scenario, ctx) {
    jest.useFakeTimers();
    try {
      await Promise.all([scenario.run(ctx), jest.runAllTimersAsync()]);
    } finally {
      jest.useRealTimers();
    }
  }

  it('keeps the live-catalog variant picker smoke check targeted', () => {
    expect(scenarios).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'variant-picker-smoke',
          tier: 'optional',
        }),
      ])
    );
  });

  it('runs only core scenarios by default', () => {
    expect(selectScenarios(scenarios, parseCliOptions([])).map((scenario) => scenario.id)).toEqual([
      'home-smoke',
      'bottom-tabs',
      'new-chat-cta',
    ]);
  });

  it('uses an explicit target-state screenshot returned by a scenario', () => {
    expect(getScenarioOutcomeScreenshotPath({ screenshotPath: '  target.png  ' })).toBe('target.png');
    expect(getScenarioOutcomeScreenshotPath({ screenshotPath: '   ' })).toBeNull();
    expect(getScenarioOutcomeScreenshotPath(undefined)).toBeNull();
  });

  it('taps the clickable upper portion of a bottom tab when a warning banner covers its center', () => {
    const tabSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Models" content-desc="" clickable="true" bounds="[50,200][350,320]" />
        <node text="" content-desc="icon, Models" clickable="true" bounds="[540,2142][810,2286]" />
        <node text="Models" content-desc="" clickable="false" bounds="[625,2250][724,2286]" />
        <node text="Open debugger to view warnings." content-desc="" clickable="true" bounds="[30,2194][1050,2337]" />
      </hierarchy>
    `);

    const match = findBottomTabNodeInSnapshot(tabSnapshot, ['Models']);
    const tapPoint = getBottomTabTapPoint(match.node);

    expect(match.node.clickable).toBe(true);
    expect(match.node.bounds.top).toBe(2142);
    expect(tapPoint).toEqual({ centerX: 675, centerY: 2174 });
    expect(tapPoint.centerY).toBeLessThan(2194);
  });

  it('uses stable route anchors in core navigation scenarios without scanning Settings content', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-adb-'));
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const adbDir = path.join(tempDir, 'platform-tools');
    const adbPath = path.join(adbDir, process.platform === 'win32' ? 'adb.exe' : 'adb');
    const homeHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="Pocket AI" content-desc="" clickable="false" bounds="[20,40][420,120]" />
        <node text="Recent Conversations" content-desc="" clickable="false" bounds="[20,160][720,240]" />
        <node text="Theme Mode" content-desc="" clickable="true" bounds="[40,400][1040,520]" />
        <node text="Language" content-desc="" clickable="true" bounds="[40,600][1040,720]" />
        <node text="Storage Manager" content-desc="" clickable="true" bounds="[40,800][1040,920]" />
      </hierarchy>
    `;

    fs.mkdirSync(adbDir, { recursive: true });
    fs.writeFileSync(adbPath, '');
    process.env.ANDROID_HOME = tempDir;
    delete process.env.ANDROID_SDK_ROOT;

    try {
      const spawnSync = jest.fn((_command, args) => {
        if (args.includes('exec-out')) {
          return { status: 0, stdout: homeHierarchyXml, stderr: '' };
        }

        return { status: 0, stdout: '', stderr: '' };
      });
      let isolatedBuildScenarios;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        ({ buildScenarios: isolatedBuildScenarios } = require('../../scripts/android-scenarios'));
      });

      const isolatedScenarios = isolatedBuildScenarios();
      const events = [];
      const newChatContext = {
        serial: 'device-1',
        ensureAppVisible: jest.fn().mockResolvedValue(undefined),
        dismissDebuggerBanner: jest.fn().mockResolvedValue(undefined),
        expectAnyText: jest.fn(async (labels) => {
          events.push(labels.includes('No messages yet') ? 'empty-copy' : 'text');
        }),
        expectResourceId: jest.fn(async () => {
          events.push('chat-viewport');
        }),
        tapAnyText: jest.fn().mockResolvedValue(undefined),
        tapBottomTab: jest.fn(async () => {
          events.push('home');
        }),
        captureScreenshot: jest.fn((fileName) => {
          events.push('capture');
          return path.join(tempDir, fileName);
        }),
      };

      const newChatOutcome = await isolatedScenarios
        .find((scenario) => scenario.id === 'new-chat-cta')
        .run(newChatContext);

      expect(newChatContext.expectResourceId).toHaveBeenCalledWith('chat-list-viewport', {
        timeoutMs: 120_000,
      });
      expect(newChatContext.expectAnyText).toHaveBeenCalledWith(
        expect.arrayContaining(['No messages yet']),
        { timeoutMs: 120_000 }
      );
      expect(events.indexOf('chat-viewport')).toBeLessThan(events.indexOf('empty-copy'));
      expect(events.indexOf('empty-copy')).toBeLessThan(events.indexOf('capture'));
      expect(events.indexOf('capture')).toBeLessThan(events.indexOf('home'));
      expect(newChatOutcome).toEqual({ screenshotPath: path.join(tempDir, 'new-chat-cta.png') });

      const dumpsBeforeBottomTabs = spawnSync.mock.calls.filter(([, args]) => args.includes('exec-out')).length;
      const bottomTabsContext = {
        serial: 'device-1',
        ensureAppVisible: jest.fn().mockResolvedValue(undefined),
        dismissDebuggerBanner: jest.fn().mockResolvedValue(undefined),
        expectAnyText: jest.fn().mockResolvedValue(undefined),
        tapBottomTab: jest.fn().mockResolvedValue(undefined),
        swipeDown: jest.fn().mockResolvedValue(undefined),
        swipeUp: jest.fn().mockResolvedValue(undefined),
      };

      await isolatedScenarios.find((scenario) => scenario.id === 'bottom-tabs').run(bottomTabsContext);

      const dumpsAfterBottomTabs = spawnSync.mock.calls.filter(([, args]) => args.includes('exec-out')).length;
      expect(dumpsAfterBottomTabs - dumpsBeforeBottomTabs).toBe(1);
      expect(bottomTabsContext.swipeDown).not.toHaveBeenCalled();
      expect(bottomTabsContext.swipeUp).not.toHaveBeenCalled();
    } finally {
      jest.dontMock('child_process');
      if (previousAndroidHome === undefined) {
        delete process.env.ANDROID_HOME;
      } else {
        process.env.ANDROID_HOME = previousAndroidHome;
      }
      if (previousAndroidSdkRoot === undefined) {
        delete process.env.ANDROID_SDK_ROOT;
      } else {
        process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      }
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('runs the variant picker smoke check from the catalog pack', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'catalog'])).map((scenario) => scenario.id)).toEqual([
      'variant-picker-smoke',
    ]);
  });

  it('selects deterministic composer image attachment checks from the attachments pack', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'attachments'])).map((scenario) => scenario.id)).toEqual([
      'chat-attachment-current-state-smoke',
    ]);
  });

  it('keeps loaded text-only fallback coverage in an explicit preconditioned pack', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'attachments-preconditioned'])).map((scenario) => scenario.id)).toEqual([
      'chat-attachment-text-only-fallback',
    ]);
  });

  it('passes no-model current-state smoke without typing a fallback prompt', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-adb-'));
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const adbDir = path.join(tempDir, 'platform-tools');
    const adbPath = path.join(adbDir, process.platform === 'win32' ? 'adb.exe' : 'adb');
    const noModelClosedHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="Pocket AI" content-desc="" clickable="false" enabled="true" bounds="[20,40][420,120]" />
        <node text="Recent Conversations" content-desc="" clickable="false" enabled="true" bounds="[20,160][720,240]" />
        <node text="Load a model to continue chatting" content-desc="" clickable="false" enabled="true" bounds="[40,500][1040,580]" />
        <node text="Download Model" content-desc="" clickable="true" enabled="true" bounds="[360,620][720,720]" />
        <node text="Choose and load a vision-capable model before attaching images." content-desc="" clickable="false" enabled="true" bounds="[40,1720][1040,1800]" />
        <node resource-id="chat-attach-menu-button" text="" content-desc="Attach file" clickable="true" enabled="true" bounds="[40,1840][180,1980]" />
        <node text="" content-desc="Chat message input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
        <node text="" content-desc="Send message" clickable="true" enabled="false" bounds="[900,1840][1040,1980]" />
      </hierarchy>
    `;
    const noModelOpenHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="Choose and load a vision-capable model before attaching images." content-desc="" clickable="false" enabled="true" bounds="[40,1720][1040,1800]" />
        <node resource-id="chat-attach-image-button" text="" content-desc="Attach an image from the photo library" clickable="false" enabled="false" bounds="[40,1480][1040,1620]" />
      </hierarchy>
    `;

    fs.mkdirSync(adbDir, { recursive: true });
    fs.writeFileSync(adbPath, '');
    process.env.ANDROID_HOME = tempDir;
    delete process.env.ANDROID_SDK_ROOT;

    try {
      let attachmentMenuOpened = false;
      const spawnSync = jest.fn((_command, args) => {
        if (args.includes('text')) {
          throw new Error('No-model smoke should not type a fallback prompt');
        }
        if (args.includes('tap')) {
          attachmentMenuOpened = true;
        }
        if (args.includes('keyevent') && args.includes('KEYCODE_BACK')) {
          attachmentMenuOpened = false;
        }
        if (args.includes('exec-out')) {
          return {
            status: 0,
            stdout: attachmentMenuOpened ? noModelOpenHierarchyXml : noModelClosedHierarchyXml,
            stderr: '',
          };
        }

        return { status: 0, stdout: '', stderr: '' };
      });
      let isolatedBuildScenarios;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        ({ buildScenarios: isolatedBuildScenarios } = require('../../scripts/android-scenarios'));
      });

      const scenario = isolatedBuildScenarios().find((candidate) => candidate.id === 'chat-attachment-current-state-smoke');
      const tapAnyText = jest.fn().mockResolvedValue(undefined);
      const ctx = {
        serial: 'device-1',
        ensureAppVisible: jest.fn().mockResolvedValue(undefined),
        dismissDebuggerBanner: jest.fn().mockResolvedValue(undefined),
        expectAnyText: jest.fn().mockResolvedValue(undefined),
        tapAnyText,
        tapBottomTab: jest.fn().mockResolvedValue(undefined),
        captureScreenshot: jest.fn(() => path.join(tempDir, 'chat-attachment-current-state-smoke.png')),
      };

      await runMockAttachmentScenario(scenario, ctx);

      expect(ctx.tapAnyText).toHaveBeenCalledWith(expect.arrayContaining(['New Chat']));
      expect(ctx.tapAnyText).not.toHaveBeenCalledWith(expect.arrayContaining(['Chat message input']), expect.anything());
      expect(ctx.tapAnyText).not.toHaveBeenCalledWith(expect.arrayContaining(['Send message']), expect.anything());
      expect(ctx.tapBottomTab).toHaveBeenCalledWith(expect.arrayContaining(['Home']));
    } finally {
      jest.dontMock('child_process');
      if (previousAndroidHome === undefined) {
        delete process.env.ANDROID_HOME;
      } else {
        process.env.ANDROID_HOME = previousAndroidHome;
      }
      if (previousAndroidSdkRoot === undefined) {
        delete process.env.ANDROID_SDK_ROOT;
      } else {
        process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      }
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('fails no-model current-state smoke when the attachment affordance is missing', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-adb-'));
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const adbDir = path.join(tempDir, 'platform-tools');
    const adbPath = path.join(adbDir, process.platform === 'win32' ? 'adb.exe' : 'adb');
    const noModelHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="Load a model to continue chatting" content-desc="" clickable="false" enabled="true" bounds="[40,500][1040,580]" />
        <node text="Choose and load a vision-capable model before attaching images." content-desc="" clickable="false" enabled="true" bounds="[40,1720][1040,1800]" />
        <node text="" content-desc="Chat message input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
      </hierarchy>
    `;

    fs.mkdirSync(adbDir, { recursive: true });
    fs.writeFileSync(adbPath, '');
    process.env.ANDROID_HOME = tempDir;
    delete process.env.ANDROID_SDK_ROOT;

    try {
      const spawnSync = jest.fn((_command, args) => {
        if (args.includes('exec-out')) {
          return {
            status: 0,
            stdout: noModelHierarchyXml,
            stderr: '',
          };
        }

        return { status: 0, stdout: '', stderr: '' };
      });
      let isolatedBuildScenarios;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        ({ buildScenarios: isolatedBuildScenarios } = require('../../scripts/android-scenarios'));
      });

      const scenario = isolatedBuildScenarios().find((candidate) => candidate.id === 'chat-attachment-current-state-smoke');
      const ctx = {
        serial: 'device-1',
        ensureAppVisible: jest.fn().mockResolvedValue(undefined),
        dismissDebuggerBanner: jest.fn().mockResolvedValue(undefined),
        expectAnyText: jest.fn().mockResolvedValue(undefined),
        tapAnyText: jest.fn().mockResolvedValue(undefined),
        tapBottomTab: jest.fn().mockResolvedValue(undefined),
      };

      await expect(runMockAttachmentScenario(scenario, ctx)).rejects.toThrow(/no-model chat state/);
      expect(ctx.tapBottomTab).not.toHaveBeenCalled();
    } finally {
      jest.dontMock('child_process');
      if (previousAndroidHome === undefined) {
        delete process.env.ANDROID_HOME;
      } else {
        process.env.ANDROID_HOME = previousAndroidHome;
      }
      if (previousAndroidSdkRoot === undefined) {
        delete process.env.ANDROID_SDK_ROOT;
      } else {
        process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      }
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it.each([[true, false], [false, false], [true, true]])('sends after reading the fallback inside the attachment menu (controls: %s, scroll: %s)', async (showControls, offscreen) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-adb-'));
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const adbDir = path.join(tempDir, 'platform-tools');
    const adbPath = path.join(adbDir, process.platform === 'win32' ? 'adb.exe' : 'adb');
    const events = [];
    let prompt = null;
    let sendTapped = false;
    let attachmentMenuOpened = false;
    let qaPanel = true;
    let firstSentFrame = true;
    let scrolled = false;
    const textOnlyHierarchyXml = () => `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="Pocket AI" content-desc="" clickable="false" enabled="true" bounds="[20,40][420,120]" />
        <node text="Recent Conversations" content-desc="" clickable="false" enabled="true" bounds="[20,160][720,240]" />
        <node text="Active model" content-desc="" clickable="false" enabled="true" bounds="[20,260][720,340]" />
        ${qaPanel ? `
          <node resource-id="chat-qa-generation-evidence" bounds="[0,360][1080,1050]">
            ${showControls ? '<node resource-id="com.pocketai:id/chat-qa-hide-generation-evidence" content-desc="chat-qa-hide-generation-evidence-action" enabled="true" clickable="true" bounds="[440,700][640,800]" />' : ''}
          </node>` : ''}
        <node resource-id="chat-list-viewport" bounds="[0,1060][1080,1820]" />
        <node resource-id="bottom-tab-chat" selected="true" bounds="[270,2100][540,2280]" />
        <node resource-id="chat-attach-menu-button" text="" content-desc="Attach file" clickable="true" enabled="true" bounds="[40,1840][180,1980]" />
        <node text="${prompt || ''}" content-desc="Chat message input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
        <node text="" content-desc="Send message" clickable="true" enabled="${prompt ? 'true' : 'false'}" bounds="[900,1840][1040,1980]" />
      </hierarchy>
    `;
    const textOnlyMenuHierarchyXml = () => `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="This model supports text chat only." content-desc="" clickable="false" enabled="true" bounds="[40,1720][1040,1800]" />
        <node resource-id="chat-attach-image-button" text="" content-desc="Attach an image from the photo library" clickable="false" enabled="false" bounds="[40,1480][1040,1620]" />
      </hierarchy>
    `;
    const sentHierarchyXml = () => `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="Pocket AI" content-desc="" clickable="false" enabled="true" bounds="[20,40][420,120]" />
        <node text="Recent Conversations" content-desc="" clickable="false" enabled="true" bounds="[20,160][720,240]" />
        <node text="${prompt || ''}" content-desc="" clickable="false" enabled="true" bounds="[40,1200][1040,1320]" />
        <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-state-complete-text-fallback" clickable="false" enabled="true" bounds="[40,1360][1040,1560]">
          <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-content-text-fallback" clickable="false" enabled="true" bounds="[40,1380][1040,1540]">
            <node text="hello" content-desc="" clickable="false" enabled="true" bounds="[60,1400][1020,1520]" />
          </node>
        </node>
      </hierarchy>
    `;

    fs.mkdirSync(adbDir, { recursive: true });
    fs.writeFileSync(adbPath, '');
    process.env.ANDROID_HOME = tempDir;
    delete process.env.ANDROID_SDK_ROOT;

    try {
      const spawnSync = jest.fn((_command, args) => {
        if (args.includes('keycombination') && args.includes('KEYCODE_A')) {
          events.push('clear-select-all');
        }
        if (args.includes('keyevent') && args.includes('KEYCODE_DEL')) {
          events.push('clear-delete');
        }
        if (args.includes('text')) {
          prompt = args[args.length - 1].replace(/%s/g, ' ');
          events.push(`input-text:${prompt}`);
        }
        if (args.includes('tap')) {
          attachmentMenuOpened = true;
        }
        if (args.includes('keyevent') && args.includes('KEYCODE_BACK')) {
          attachmentMenuOpened = false;
        }
        if (args.includes('exec-out')) {
          if (sendTapped && showControls && firstSentFrame) {
            // The user bubble moves up as the assistant answer grows.
            firstSentFrame = false;
            return {
              status: 0,
              stdout: `<hierarchy>
                <node bounds="[0,0][1080,2400]" />
                <node text="${prompt}" clickable="false" bounds="[40,1540][1040,1660]" />
                <node content-desc="Chat message input" bounds="[200,1840][860,1980]" />
              </hierarchy>`,
              stderr: '',
            };
          }
          if (sendTapped && offscreen && !scrolled) {
            const replyOnly = sentHierarchyXml().replace(`text="${prompt}"`, 'text=""')
              .replace('<hierarchy>', '<hierarchy><node resource-id="chat-list-viewport" bounds="[0,260][1080,1820]" />');
            return { status: 0, stdout: replyOnly, stderr: '' };
          }
          return {
            status: 0,
            stdout: sendTapped
              ? sentHierarchyXml()
              : attachmentMenuOpened
                ? textOnlyMenuHierarchyXml()
                : textOnlyHierarchyXml(),
            stderr: '',
          };
        }

        return { status: 0, stdout: '', stderr: '' };
      });
      let isolatedBuildScenarios;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        ({ buildScenarios: isolatedBuildScenarios } = require('../../scripts/android-scenarios'));
      });

      const scenario = isolatedBuildScenarios().find((candidate) => candidate.id === 'chat-attachment-current-state-smoke');
      const tapAnyText = jest.fn((labels) => {
        if (labels.includes('chat-qa-hide-generation-evidence-action')) {
          expect(attachmentMenuOpened).toBe(false);
          expect(showControls && qaPanel).toBe(true);
          qaPanel = false;
        }
        if (labels.includes('Chat message input')) {
          expect(qaPanel).toBe(!showControls);
          events.push('tap-input');
        }
        if (labels.includes('Send message')) {
          expect(attachmentMenuOpened).toBe(false);
          events.push('tap-send');
          sendTapped = true;
        }
        return Promise.resolve();
      });
      const ctx = {
        serial: 'device-1',
        ensureAppVisible: jest.fn().mockResolvedValue(undefined),
        dismissDebuggerBanner: jest.fn().mockResolvedValue(undefined),
        expectAnyText: jest.fn().mockResolvedValue(undefined),
        tapAnyText,
        tapBottomTab: jest.fn().mockResolvedValue(undefined),
        swipeDown: jest.fn(async () => { scrolled = true; }),
        captureScreenshot: jest.fn(() => path.join(tempDir, 'chat-attachment-current-state-smoke.png')),
      };

      await runMockAttachmentScenario(scenario, ctx);

      expect(attachmentMenuOpened).toBe(false);
      expect(ctx.swipeDown).toHaveBeenCalledTimes(offscreen ? 1 : 0);

      expect(prompt).toMatch(/^Text fallback smoke \d+ \d+ Reply with hello only$/);
      expect(escapeAdbInputText(prompt)).toBe(prompt.replace(/ /g, '%s'));
      expect(prompt).not.toBe('Text fallback smoke');
      expect(ctx.tapAnyText).toHaveBeenCalledWith(expect.arrayContaining(['New Chat']));
      expect(events).toEqual(expect.arrayContaining([
        'tap-input',
        'clear-select-all',
        'clear-delete',
        `input-text:${prompt}`,
        'tap-send',
      ]));
      expect(ctx.tapBottomTab).toHaveBeenCalledWith(expect.arrayContaining(['Home']));
    } finally {
      jest.dontMock('child_process');
      if (previousAndroidHome === undefined) {
        delete process.env.ANDROID_HOME;
      } else {
        process.env.ANDROID_HOME = previousAndroidHome;
      }
      if (previousAndroidSdkRoot === undefined) {
        delete process.env.ANDROID_SDK_ROOT;
      } else {
        process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      }
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('runs the text-only attachment fallback scenario against a mocked ADB hierarchy with fallback copy only inside the attachment menu', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-adb-'));
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const adbDir = path.join(tempDir, 'platform-tools');
    const adbPath = path.join(adbDir, process.platform === 'win32' ? 'adb.exe' : 'adb');
    let typedPrompt = '';
    let sendTapped = false;
    let attachmentMenuOpened = false;
    const textOnlyHierarchyXml = () => `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="Pocket AI" content-desc="" clickable="false" enabled="true" bounds="[20,40][420,120]" />
        <node text="Recent Conversations" content-desc="" clickable="false" enabled="true" bounds="[20,160][720,240]" />
        <node text="Active model" content-desc="" clickable="false" enabled="true" bounds="[20,260][720,340]" />
        <node text="" content-desc="New Chat" clickable="true" enabled="true" bounds="[800,1600][1040,1720]" />
        <node resource-id="chat-attach-menu-button" text="" content-desc="Attach file" clickable="true" enabled="true" bounds="[40,1840][180,1980]" />
        <node text="${typedPrompt}" content-desc="Chat message input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
        <node text="" content-desc="Send message" clickable="true" enabled="true" bounds="[900,1840][1040,1980]" />
      </hierarchy>
    `;
    const textOnlyMenuHierarchyXml = () => `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="This model supports text chat only." content-desc="" clickable="false" enabled="true" bounds="[40,1720][1040,1800]" />
        <node resource-id="chat-attach-image-button" text="" content-desc="Attach an image from the photo library" clickable="false" enabled="false" bounds="[40,1480][1040,1620]" />
      </hierarchy>
    `;
    const sentTextOnlyHierarchyXml = () => `
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="${typedPrompt}" content-desc="" clickable="false" enabled="true" bounds="[40,1200][1040,1320]" />
        <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-state-complete-text-only" clickable="false" enabled="true" bounds="[40,1330][1040,1540]">
          <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-content-text-only" clickable="false" enabled="true" bounds="[40,1340][1040,1520]">
            <node text="hello" content-desc="" clickable="false" enabled="true" bounds="[60,1360][1020,1500]" />
          </node>
        </node>
        <node text="" content-desc="Chat message input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
        <node text="" content-desc="Send message" clickable="true" enabled="false" bounds="[900,1840][1040,1980]" />
      </hierarchy>
    `;

    fs.mkdirSync(adbDir, { recursive: true });
    fs.writeFileSync(adbPath, '');
    process.env.ANDROID_HOME = tempDir;
    delete process.env.ANDROID_SDK_ROOT;

    try {
      const spawnSync = jest.fn((_command, args) => {
        if (args.includes('text')) {
          typedPrompt = args[args.length - 1].replace(/%s/g, ' ');
        }
        if (args.includes('tap')) {
          attachmentMenuOpened = true;
        }
        if (args.includes('keyevent') && args.includes('KEYCODE_BACK')) {
          attachmentMenuOpened = false;
        }
        if (args.includes('exec-out')) {
          return {
            status: 0,
            stdout: sendTapped
              ? sentTextOnlyHierarchyXml()
              : attachmentMenuOpened
                ? textOnlyMenuHierarchyXml()
                : textOnlyHierarchyXml(),
            stderr: '',
          };
        }

        return { status: 0, stdout: '', stderr: '' };
      });
      let isolatedBuildScenarios;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        ({ buildScenarios: isolatedBuildScenarios } = require('../../scripts/android-scenarios'));
      });

      const scenario = isolatedBuildScenarios().find((candidate) => candidate.id === 'chat-attachment-text-only-fallback');
      const tapAnyText = jest.fn((labels) => {
        if (labels.includes('Send message')) {
          expect(attachmentMenuOpened).toBe(false);
          sendTapped = true;
        }
        return Promise.resolve();
      });
      const ctx = {
        serial: 'device-1',
        ensureAppVisible: jest.fn().mockResolvedValue(undefined),
        dismissDebuggerBanner: jest.fn().mockResolvedValue(undefined),
        expectAnyText: jest.fn().mockResolvedValue(undefined),
        tapAnyText,
        tapBottomTab: jest.fn().mockResolvedValue(undefined),
      };

      await runMockAttachmentScenario(scenario, ctx);

      expect(attachmentMenuOpened).toBe(false);

      expect(ctx.ensureAppVisible).toHaveBeenCalled();
      expect(ctx.tapAnyText).toHaveBeenCalledWith(expect.arrayContaining(['New Chat']));
      expect(ctx.tapAnyText).toHaveBeenCalledWith(expect.arrayContaining(['Chat message input']), expect.anything());
      expect(ctx.tapAnyText).toHaveBeenCalledWith(expect.arrayContaining(['Send message']), expect.anything());
      expect(typedPrompt).toMatch(/^Text fallback smoke \d+ \d+ Reply with hello only$/);
      expect(escapeAdbInputText(typedPrompt)).toBe(typedPrompt.replace(/ /g, '%s'));
      expect(typedPrompt).not.toBe('Text fallback smoke');
      expect(ctx.tapBottomTab).toHaveBeenCalledWith(expect.arrayContaining(['Home']));
      expect(spawnSync).toHaveBeenCalledWith(
        adbPath,
        ['-s', 'device-1', 'exec-out', 'uiautomator', 'dump', '/dev/tty'],
        expect.objectContaining({ timeout: 5_000 })
      );
    } finally {
      jest.dontMock('child_process');
      if (previousAndroidHome === undefined) {
        delete process.env.ANDROID_HOME;
      } else {
        process.env.ANDROID_HOME = previousAndroidHome;
      }
      if (previousAndroidSdkRoot === undefined) {
        delete process.env.ANDROID_SDK_ROOT;
      } else {
        process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      }
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('does not count a matching chat title or an off-screen bubble as a visible fallback message', () => {
    const prompt = 'Text fallback smoke';
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node resource-id="com.pocketai:id/chat-header-title" text="${prompt}" clickable="false" bounds="[179,112][766,226]" />
        <node text="${prompt}" clickable="false" bounds="[153,1529][1012,1289]" />
        <node text="" content-desc="Chat message input" clickable="true" bounds="[192,2003][888,2119]" />
      </hierarchy>
    `);

    expect(findTextOnlySentMessageNode(snapshot, prompt)).toBeNull();
  });

  it('requires the same completed reply when a long response scrolls the verified prompt off-screen', () => {
    const prompt = 'Text fallback smoke 123 456 Reply with hello only';
    const frame = (showPrompt, state, id, contentId = id) => parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node resource-id="chat-header-title" text="${prompt}" bounds="[179,112][766,226]" />
        ${showPrompt ? `<node text="${prompt}" bounds="[140,320][1040,420]" />` : ''}
        <node resource-id="com.pocketai:id/assistant-message-state-${state}-${id}" bounds="[50,500][1060,1820]">
          <node resource-id="assistant-message-content-${contentId}" bounds="[60,510][1040,1790]">
            <node text="A long reply" bounds="[80,540][1030,1780]" />
          </node>
        </node>
        <node content-desc="Chat message input" bounds="[200,1840][860,1980]" />
      </hierarchy>
    `);
    const first = observeTextOnlyFallbackReply(frame(true, 'streaming', 'a'), prompt);
    expect(first).toEqual({ assistantId: 'a', response: null });
    expect(observeTextOnlyFallbackReply(frame(false, 'complete', 'a'), prompt).response).toBeNull();
    for (const snapshot of [
      frame(false, 'complete', 'b'), frame(false, 'complete', 'a', 'b'), frame(false, 'error', 'a'),
      frame(false, 'stopped', 'a'), frame(false, 'streaming', 'a'),
    ]) {
      expect(observeTextOnlyFallbackReply(snapshot, prompt, first.assistantId).response).toBeNull();
    }
    const completed = observeTextOnlyFallbackReply(frame(false, 'complete', 'a'), prompt, first.assistantId);
    expect(completed.response.text).toBe('A long reply');
  });

  it('does not treat text still in the composer input as a sent fallback message', () => {
    const prompt = 'Text fallback smoke';
    const inputOnlySnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="Chat message input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
      </hierarchy>
    `);
    const sentSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" enabled="true" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="" clickable="false" enabled="true" bounds="[40,1200][1040,1320]" />
        <node text="" content-desc="Chat message input" clickable="true" enabled="true" bounds="[200,1840][860,1980]" />
      </hierarchy>
    `);

    expect(findTextOnlySentMessageNode(inputOnlySnapshot, prompt)).toBeNull();
    expect(findTextOnlySentMessageNode(sentSnapshot, prompt)).toEqual(expect.objectContaining({ text: prompt }));
  });

  it('keeps prepared image draft coverage in an explicit preserve-running-app pack', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'attachments-prepared'])).map((scenario) => scenario.id)).toEqual([
      'chat-attachment-preview-remove',
    ]);
  });

  it('verifies prepared attachment preview/remove controls disappear after tapping remove', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-adb-'));
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const adbDir = path.join(tempDir, 'platform-tools');
    const adbPath = path.join(adbDir, process.platform === 'win32' ? 'adb.exe' : 'adb');
    const preparedDraftHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="" content-desc="Attach an image from the photo library" clickable="true" enabled="true" bounds="[40,1800][180,1940]" />
        <node text="Attached image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,500][1040,900]" />
        <node text="Remove attached image 1 of 1" content-desc="" clickable="true" enabled="true" bounds="[900,500][1040,640]" />
      </hierarchy>
    `;
    const previewRemovedHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="" content-desc="Attach an image from the photo library" clickable="true" enabled="true" bounds="[40,1800][180,1940]" />
        <node text="Remove attached image 1 of 1" content-desc="" clickable="true" enabled="true" bounds="[900,500][1040,640]" />
      </hierarchy>
    `;
    const fullyRemovedDraftHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="" content-desc="Attach an image from the photo library" clickable="true" enabled="true" bounds="[40,1800][180,1940]" />
      </hierarchy>
    `;

    fs.mkdirSync(adbDir, { recursive: true });
    fs.writeFileSync(adbPath, '');
    process.env.ANDROID_HOME = tempDir;
    delete process.env.ANDROID_SDK_ROOT;

    try {
      let removeTapped = false;
      let postRemoveHierarchyReads = 0;
      const postRemoveSnapshots = [];
      const spawnSync = jest.fn((command, args) => {
        if (args.includes('exec-out')) {
          let stdout = preparedDraftHierarchyXml;
          if (removeTapped) {
            postRemoveHierarchyReads += 1;
            stdout = postRemoveHierarchyReads === 1
              ? preparedDraftHierarchyXml
              : postRemoveHierarchyReads === 2
                ? previewRemovedHierarchyXml
                : fullyRemovedDraftHierarchyXml;
            postRemoveSnapshots.push({
              hasPreview: stdout.includes('Attached image 1 of 1 preview'),
              hasRemove: stdout.includes('Remove attached image 1 of 1'),
            });
          }

          return {
            status: 0,
            stdout,
            stderr: '',
          };
        }

        return { status: 0, stdout: '', stderr: '' };
      });
      let isolatedBuildScenarios;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        ({ buildScenarios: isolatedBuildScenarios } = require('../../scripts/android-scenarios'));
      });

      const scenario = isolatedBuildScenarios().find((candidate) => candidate.id === 'chat-attachment-preview-remove');
      const expectAnyText = jest.fn().mockResolvedValue(undefined);
      const tapAnyText = jest.fn((labels) => {
        if (labels.includes('Remove attached image 1 of 1')) {
          removeTapped = true;
        }
        return Promise.resolve();
      });

      await scenario.run({
        serial: 'device-1',
        expectAnyText,
        tapAnyText,
      });

      expect(tapAnyText).toHaveBeenCalledWith(
        expect.arrayContaining(['Remove attached image 1 of 1']),
        expect.objectContaining({ timeoutMs: 5_000 })
      );
      expect(postRemoveSnapshots).toEqual([
        { hasPreview: true, hasRemove: true },
        { hasPreview: false, hasRemove: true },
        { hasPreview: false, hasRemove: false },
        { hasPreview: false, hasRemove: false },
      ]);
      expect(expectAnyText).not.toHaveBeenCalled();
    } finally {
      jest.dontMock('child_process');
      if (previousAndroidHome === undefined) {
        delete process.env.ANDROID_HOME;
      } else {
        process.env.ANDROID_HOME = previousAndroidHome;
      }
      if (previousAndroidSdkRoot === undefined) {
        delete process.env.ANDROID_SDK_ROOT;
      } else {
        process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      }
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('accepts prepared preview/remove preconditions when the add-image action is busy from the attachment limit', () => {
    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: null,
      attachNode: {
        node: {
          clickable: true,
          enabled: true,
          contentDesc: 'Attach an image from the photo library, busy',
        },
      },
      previewNode: { label: 'Attached image preview' },
      removeNode: { label: 'Remove image attachment' },
    })).not.toThrow();
  });

  it('fails prepared attachment preview/remove when post-remove attach action is not actionable', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-adb-'));
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const adbDir = path.join(tempDir, 'platform-tools');
    const adbPath = path.join(adbDir, process.platform === 'win32' ? 'adb.exe' : 'adb');
    const preparedDraftHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="" content-desc="Attach an image from the photo library, busy" clickable="true" enabled="true" bounds="[40,1800][180,1940]" />
        <node text="Attached image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,500][1040,900]" />
        <node text="Remove attached image 1 of 1" content-desc="" clickable="true" enabled="true" bounds="[900,500][1040,640]" />
      </hierarchy>
    `;
    const disabledRemovedDraftHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="" content-desc="Attach an image from the photo library" clickable="false" enabled="false" bounds="[40,1800][180,1940]" />
      </hierarchy>
    `;

    fs.mkdirSync(adbDir, { recursive: true });
    fs.writeFileSync(adbPath, '');
    process.env.ANDROID_HOME = tempDir;
    delete process.env.ANDROID_SDK_ROOT;

    try {
      let removeTapped = false;
      const spawnSync = jest.fn((_command, args) => {
        if (args.includes('exec-out')) {
          return {
            status: 0,
            stdout: removeTapped ? disabledRemovedDraftHierarchyXml : preparedDraftHierarchyXml,
            stderr: '',
          };
        }

        return { status: 0, stdout: '', stderr: '' };
      });
      let isolatedBuildScenarios;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        ({ buildScenarios: isolatedBuildScenarios } = require('../../scripts/android-scenarios'));
      });

      const scenario = isolatedBuildScenarios().find((candidate) => candidate.id === 'chat-attachment-preview-remove');
      const tapAnyText = jest.fn((labels) => {
        if (labels.includes('Remove attached image 1 of 1')) {
          removeTapped = true;
        }
        return Promise.resolve();
      });

      await expect(scenario.run({
        serial: 'device-1',
        expectAnyText: jest.fn().mockResolvedValue(undefined),
        tapAnyText,
      })).rejects.toThrow(/disabled|not actionable/);
    } finally {
      jest.dontMock('child_process');
      if (previousAndroidHome === undefined) {
        delete process.env.ANDROID_HOME;
      } else {
        process.env.ANDROID_HOME = previousAndroidHome;
      }
      if (previousAndroidSdkRoot === undefined) {
        delete process.env.ANDROID_SDK_ROOT;
      } else {
        process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      }
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('keeps prepared image send coverage in a separate preserve-running-app pack', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'attachments-prepared-send'])).map((scenario) => scenario.id)).toEqual([
      'chat-attachment-prepared-send',
    ]);
  });

  it('bounds prepared send adb text input', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-adb-'));
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const adbDir = path.join(tempDir, 'platform-tools');
    const adbPath = path.join(adbDir, process.platform === 'win32' ? 'adb.exe' : 'adb');
    const preparedDraftHierarchyXml = `
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="" content-desc="Attach an image from the photo library" clickable="true" enabled="true" bounds="[40,1800][180,1940]" />
        <node text="Attached image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,500][1040,900]" />
        <node text="Remove attached image 1 of 1" content-desc="" clickable="true" bounds="[900,500][1040,640]" />
        <node text="Chat message input" content-desc="" clickable="true" bounds="[40,1900][900,2050]" />
        <node text="" content-desc="Send message" clickable="true" enabled="true" bounds="[920,2050][1040,2170]" />
      </hierarchy>
    `;

    fs.mkdirSync(adbDir, { recursive: true });
    fs.writeFileSync(adbPath, '');
    process.env.ANDROID_HOME = tempDir;
    delete process.env.ANDROID_SDK_ROOT;

    try {
      let hierarchyReads = 0;
      let preparedPrompt = null;
      let sendTapped = false;
      const events = [];
      const spawnSync = jest.fn((command, args) => {
        if (args.includes('keycombination') && args.includes('KEYCODE_A')) {
          events.push('clear-select-all');
        }
        if (args.includes('keyevent') && args.includes('KEYCODE_DEL')) {
          events.push('clear-delete');
        }
        if (args.includes('text')) {
          const escapedPrompt = args[args.length - 1];
          preparedPrompt = escapedPrompt.replace(/%s/g, ' ');
          events.push(`input-text:${preparedPrompt}`);
        }
        if (args.includes('exec-out')) {
          hierarchyReads += 1;
          const composerHierarchyXml = `
            <hierarchy>
              <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
              <node text="" content-desc="Attach an image from the photo library, busy" clickable="true" enabled="true" bounds="[40,1800][180,1940]" />
              <node text="Attached image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,500][1040,900]" />
              <node text="Remove attached image 1 of 1" content-desc="" clickable="true" bounds="[900,500][1040,640]" />
              <node text="${preparedPrompt || ''}" content-desc="Chat message input" clickable="true" bounds="[40,1900][900,2050]" />
              <node text="" content-desc="Send message" clickable="true" enabled="true" bounds="[920,2050][1040,2170]" />
            </hierarchy>
          `;
          const sentMessageHierarchyXml = `
            <hierarchy>
              <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
              <node text="Message image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,120][1040,520]" />
              <node text="Message image 1 of 1 preview" content-desc="" clickable="false" bounds="[40,820][1040,1180]" />
              <node text="${preparedPrompt || ''}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
              <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-state-complete-prepared" clickable="false" bounds="[40,1360][1040,1560]">
                <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-content-prepared" clickable="false" bounds="[40,1380][1040,1540]">
                  <node text="The prepared image response is visible." content-desc="" clickable="false" bounds="[60,1400][1020,1520]" />
                </node>
              </node>
            </hierarchy>
          `;
          return {
            status: 0,
            stdout: sendTapped ? sentMessageHierarchyXml : (preparedPrompt ? composerHierarchyXml : preparedDraftHierarchyXml),
            stderr: '',
          };
        }

        return { status: 0, stdout: '', stderr: '' };
      });
      let isolatedBuildScenarios;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        ({ buildScenarios: isolatedBuildScenarios } = require('../../scripts/android-scenarios'));
      });

      const scenario = isolatedBuildScenarios().find((candidate) => candidate.id === 'chat-attachment-prepared-send');
      const expectAnyText = jest.fn().mockResolvedValue(undefined);
      const tapAnyText = jest.fn((labels) => {
        if (labels.includes('Chat message input')) {
          events.push('tap-input');
        }
        if (labels.includes('Send message')) {
          events.push('tap-send');
          sendTapped = true;
        }
        return Promise.resolve();
      });
      await scenario.run({
        serial: 'device-1',
        expectAnyText,
        tapAnyText,
      });

      expect(preparedPrompt).toMatch(
        /^Read the exact text in the image and reply with the words you see ignore test id qa[a-z0-9]{10}$/,
      );
      expect(spawnSync).toHaveBeenCalledWith(
        adbPath,
        ['-s', 'device-1', 'shell', 'input', 'text', escapeAdbInputText(preparedPrompt)],
        expect.objectContaining({ timeout: 5_000 })
      );
      expect(events).toEqual(expect.arrayContaining([
        'tap-input',
        'clear-select-all',
        'clear-delete',
        expect.stringMatching(
          /^input-text:Read the exact text in the image and reply with the words you see ignore test id qa[a-z0-9]{10}$/,
        ),
        'tap-send',
      ]));
      expect(events.indexOf('tap-input')).toBeLessThan(events.indexOf('clear-select-all'));
      expect(events.indexOf('clear-select-all')).toBeLessThan(events.indexOf('clear-delete'));
      expect(events.indexOf('clear-delete')).toBeLessThan(events.findIndex((event) => event.startsWith('input-text:')));
      expect(events.findIndex((event) => event.startsWith('input-text:'))).toBeLessThan(events.indexOf('tap-send'));
      expect(tapAnyText).toHaveBeenCalledWith(
        expect.arrayContaining(['Send message']),
        expect.objectContaining({ afterTapDelayMs: 1_500 })
      );
      expect(expectAnyText).toHaveBeenCalledWith(
        [preparedPrompt],
        expect.objectContaining({ timeoutMs: 10_000 })
      );
      expect(expectAnyText).not.toHaveBeenCalledWith(
        ['Read the exact text in the image and reply with the words you see ignore test id'],
        expect.anything(),
      );
      expect(hierarchyReads).toBeGreaterThanOrEqual(6);
    } finally {
      jest.dontMock('child_process');
      if (previousAndroidHome === undefined) {
        delete process.env.ANDROID_HOME;
      } else {
        process.env.ANDROID_HOME = previousAndroidHome;
      }
      if (previousAndroidSdkRoot === undefined) {
        delete process.env.ANDROID_SDK_ROOT;
      } else {
        process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      }
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('does not count localized vision fallback messages as model answers', () => {
    const locales = [require('../../src/i18n/locales/en.json'), require('../../src/i18n/locales/ru.json')];
    for (const locale of locales) {
      for (const [key, message] of Object.entries(locale.chat.visionReadiness)) {
        if (key === 'ready') continue;
        expect(isPreparedAssistantResponseLabel(message, 'Describe prepared image 123')).toBe(false);
      }
    }
  });

  it('does not treat generic status or error labels as a prepared assistant response', () => {
    expect(isPreparedAssistantResponseLabel('Thinking...', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('Response failed', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('Vision chat is not ready for image attachments.', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('Load a local model before continuing.', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('The current model is unloading. Wait a moment and try again.', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('Engine not ready', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('Загрузите локальную модель, прежде чем продолжить.', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('12969972853', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('123.45', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('OK', 'Describe prepared image 123')).toBe(false);
    expect(isPreparedAssistantResponseLabel('Native runtime aborted unexpectedly', 'Describe prepared image 123')).toBe(true);
    expect(isPreparedAssistantResponseLabel('The photo shows a small red car.', 'Describe prepared image 123')).toBe(true);

    const prompt = 'Describe prepared image 123';
    const sentContext = {
      promptMatch: { node: { bounds: { bottom: 1320 } } },
      messagePreviewMatch: { node: { bounds: { bottom: 1180 } } },
    };
    const statusOnlySnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
        <node text="Thinking..." content-desc="" clickable="false" bounds="[40,1400][1040,1520]" />
      </hierarchy>
    `);
    const answerSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
        <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-state-complete-assistant-1" clickable="false" bounds="[40,1360][1040,1560]">
          <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-content-assistant-1" clickable="false" bounds="[40,1380][1040,1540]">
            <node text="The photo shows a small red car." content-desc="" clickable="false" bounds="[60,1400][1020,1520]" />
          </node>
        </node>
      </hierarchy>
    `);
    const streamingAnswerSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
        <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-state-streaming-assistant-1" clickable="false" bounds="[40,1360][1040,1560]">
          <node text="" content-desc="" resource-id="com.pocketai:id/assistant-message-content-assistant-1" clickable="false" bounds="[40,1380][1040,1540]">
            <node text="Read" content-desc="" clickable="false" bounds="[60,1400][1020,1520]" />
          </node>
        </node>
      </hierarchy>
    `);
    const unanchoredUnknownErrorSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
        <node text="Native runtime aborted unexpectedly" content-desc="" clickable="false" bounds="[40,1400][1040,1520]" />
      </hierarchy>
    `);
    const clickableChromeSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
        <node text="The photo shows a small red car." content-desc="" class="android.widget.Button" resource-id="com.pocketai:id/bottom_navigation" clickable="true" bounds="[40,1400][1040,1520]" />
      </hierarchy>
    `);
    const tabChromeSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
        <node text="" content-desc="Models, tab, 3 of 4" clickable="false" bounds="[40,1400][1040,1520]" />
      </hierarchy>
    `);
    const errorOnlySnapshot = parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="" clickable="false" bounds="[0,0][1080,2400]" />
        <node text="${prompt}" content-desc="" clickable="false" bounds="[40,1200][1040,1320]" />
        <node text="Load a local model before continuing." content-desc="" clickable="false" bounds="[40,1400][1040,1520]" />
      </hierarchy>
    `);

    expect(findPreparedAssistantResponseNode(statusOnlySnapshot, sentContext, prompt)).toBeNull();
    expect(findPreparedAssistantResponseNode(clickableChromeSnapshot, sentContext, prompt)).toBeNull();
    expect(findPreparedAssistantResponseNode(tabChromeSnapshot, sentContext, prompt)).toBeNull();
    expect(findPreparedAssistantResponseNode(errorOnlySnapshot, sentContext, prompt)).toBeNull();
    expect(findPreparedAssistantResponseNode(unanchoredUnknownErrorSnapshot, sentContext, prompt)).toBeNull();
    expect(findPreparedAssistantResponseNode(streamingAnswerSnapshot, sentContext, prompt)).toBeNull();
    expect(findPreparedAssistantResponseNode(answerSnapshot, sentContext, prompt)).toEqual(expect.objectContaining({
      text: 'The photo shows a small red car.',
    }));
  });

  it('keeps the real cache-clear verifier in an explicit state-mutating pack', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'storage'])).map((scenario) => scenario.id)).toEqual([
      'storage-cache-clear',
    ]);
  });

  it('builds a natural prepared vision prompt with a short unique id', () => {
    const prompt = buildPreparedAttachmentSendPrompt();

    expect(prompt).toMatch(
      /^Read the exact text in the image and reply with the words you see ignore test id qa[a-z0-9]{10}$/,
    );
    expect(prompt).not.toMatch(/\b\d{7,}\b/);
  });

  it('signals unmet prepared attachment preview/remove preconditions as skips', () => {
    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: { label: 'Text-only fallback' },
      previewNode: null,
      removeNode: null,
    })).toThrow(ScenarioSkipError);
    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: { label: 'Text-only fallback' },
      previewNode: null,
      removeNode: null,
    })).toThrow(/preserve-running-app/);

    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: null,
      previewNode: { label: 'Attached image preview' },
      removeNode: null,
    })).toThrow(ScenarioSkipError);
    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: null,
      previewNode: { label: 'Attached image preview' },
      removeNode: null,
    })).toThrow(/missing remove attached image action/);

    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: null,
      previewNode: null,
      removeNode: { label: 'Remove image attachment' },
    })).toThrow(ScenarioSkipError);
    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: null,
      previewNode: null,
      removeNode: { label: 'Remove image attachment' },
    })).toThrow(/missing attached image preview/);

    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: null,
      attachNode: { clickable: true, enabled: true },
      previewNode: { label: 'Attached image preview' },
      removeNode: { label: 'Remove image attachment' },
    })).not.toThrow();
    expect(() => assertAttachmentPreviewRemovePreconditions({
      fallbackNode: null,
      attachNode: { clickable: true, enabled: false },
      previewNode: { label: 'Attached image preview' },
      removeNode: { label: 'Remove image attachment' },
    })).not.toThrow();
  });

  it('requires known fallback copy and a blocked affordance for text-only attachment smoke', () => {
    expect(() => assertAttachmentTextOnlyFallbackState({
      fallbackNode: { label: 'This model supports text chat only.' },
      attachNode: { clickable: true, enabled: false },
    })).not.toThrow();

    expect(() => assertAttachmentTextOnlyFallbackState({
      fallbackNode: null,
      attachNode: { clickable: true, enabled: false },
    })).toThrow(ScenarioSkipError);
    expect(() => assertAttachmentTextOnlyFallbackState({
      fallbackNode: null,
      attachNode: { clickable: true, enabled: false },
    })).toThrow(/prepare a loaded text-only model/);

    expect(() => assertAttachmentTextOnlyFallbackState({
      fallbackNode: { label: 'This model supports text chat only.' },
      attachNode: { clickable: true, enabled: true },
    })).toThrow(/still enabled/);
  });

  it('asserts text-only attachment affordances are blocked', () => {
    expect(() => assertAttachmentActionBlocked({ clickable: false, enabled: false })).not.toThrow();
    expect(() => assertAttachmentActionBlocked({ clickable: true, enabled: false })).not.toThrow();
    expect(() => assertAttachmentActionBlocked({ clickable: true, enabled: true })).toThrow(
      /still enabled/
    );
  });

  it('asserts matched text-only attachment affordance wrappers are blocked', () => {
    const blockedMatch = findAnyNodeInSnapshot(parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="Attach an image from the photo library" clickable="true" enabled="false" bounds="[10,20][210,120]" />
      </hierarchy>
    `), ['Attach an image from the photo library'], { visibleOnly: true });
    const enabledMatch = findAnyNodeInSnapshot(parseUiSnapshot(`
      <hierarchy>
        <node text="" content-desc="Attach an image from the photo library" clickable="true" enabled="true" bounds="[10,20][210,120]" />
      </hierarchy>
    `), ['Attach an image from the photo library'], { visibleOnly: true });

    expect(blockedMatch).toEqual(expect.objectContaining({
      label: 'Attach an image from the photo library',
      node: expect.objectContaining({ enabled: false }),
    }));
    expect(() => assertAttachmentActionBlocked(blockedMatch)).not.toThrow();

    expect(() => assertAttachmentActionBlocked(enabledMatch)).toThrow(/still enabled/);
  });

  it('asserts vision-ready attachment affordances are visible and enabled', () => {
    expect(() => assertAttachmentActionAvailable({ clickable: true, enabled: true })).not.toThrow();
    expect(() => assertAttachmentActionAvailable({ clickable: false, enabled: true })).toThrow(
      /not actionable/
    );
    expect(() => assertAttachmentActionAvailable({ clickable: true, enabled: false })).toThrow(
      /disabled/
    );
    expect(() => assertAttachmentActionAvailable(null)).toThrow(/not visible/);
  });

  it('includes stable secondary scenarios in the extended pack without live catalog smoke', () => {
    const selectedIds = selectScenarios(scenarios, parseCliOptions(['--pack', 'extended'])).map((scenario) => scenario.id);

    expect(selectedIds).toEqual([
      'home-smoke',
      'bottom-tabs',
      'new-chat-cta',
      'swap-model-cta',
      'hf-token-education',
      'conversations-management',
    ]);
    expect(selectedIds).not.toContain('variant-picker-smoke');
  });

  it('uses the stable secondary surface for native dependency checks', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'native'])).map((scenario) => scenario.id)).toEqual([
      'home-smoke',
      'bottom-tabs',
      'new-chat-cta',
      'swap-model-cta',
      'hf-token-education',
      'conversations-management',
      'native-glass-theme-matrix',
      'foreground-service-notification-states',
    ]);
  });

  it('keeps retrieval explicit, isolated and after the unchanged Stage 1–4 native baseline', () => {
    const baseline = ['runtime-inference-lifecycle', 'runtime-model-resources', 'runtime-stage3', 'runtime-local-tools'];
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'inference'])).map(item => item.id)).toEqual(baseline);
    const selected = selectScenarios(scenarios, parseCliOptions(['--pack', 'retrieval']));
    expect(selected.map(item => item.id)).toEqual([...baseline, 'runtime-document-retrieval']);
    expect(selected.every(item => item.requiresCurrentHeadProvenance && item.requiresIsolatedQaInstall)).toBe(true);
    expect(() => validateScenarioExecutionOptions(selected, { isolatedQaInstall: false })).toThrow(ScenarioPreconditionFailureError);
    const env = {};
    expect(configureScenarioBuildEnvironment({ pack: 'retrieval' }, true, env)).toEqual({ androidQaEvidence: true, apkVariant: 'release' });
    expect(env).toMatchObject({ ANDROID_SMOKE_APK_VARIANT: 'release', EXPO_PUBLIC_ANDROID_QA: '1', EXPO_PUBLIC_ANDROID_QA_DOCUMENTS: '1' });
  });

  it('requires state-mutating native scenarios to use the isolated QA package', () => {
    const nativeScenarios = selectScenarios(scenarios, parseCliOptions(['--pack', 'native']));

    expect(() => validateScenarioExecutionOptions(nativeScenarios, {
      isolatedQaInstall: false,
    })).toThrow(ScenarioPreconditionFailureError);
    expect(() => validateScenarioExecutionOptions(nativeScenarios, {
      isolatedQaInstall: true,
    })).not.toThrow();
    expect(nativeScenarios).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'native-glass-theme-matrix',
        requiresCurrentHeadProvenance: true,
        requiresIsolatedQaInstall: true,
      }),
      expect.objectContaining({
        id: 'foreground-service-notification-states',
        requiresCurrentHeadProvenance: true,
        requiresIsolatedQaInstall: true,
      }),
    ]));
  });

  it('isolates state-mutating catalog scenarios from the installed user app', () => {
    const catalogOptions = parseCliOptions(['--pack', 'catalog']);
    const catalogScenarios = selectScenarios(scenarios, catalogOptions);
    const directScenario = selectScenarios(
      scenarios,
      parseCliOptions(['--scenario', 'hf-catalog-hardening']),
    );

    expect(catalogOptions.isolatedQaInstall).toBe(true);
    expect(catalogScenarios).toEqual([
      expect.objectContaining({
        id: 'variant-picker-smoke',
        requiresIsolatedQaInstall: true,
      }),
    ]);
    expect(() => validateScenarioExecutionOptions(directScenario, {
      isolatedQaInstall: false,
    })).toThrow(ScenarioPreconditionFailureError);
    expect(() => validateScenarioExecutionOptions(directScenario, {
      isolatedQaInstall: true,
    })).not.toThrow();
    expect(directScenario[0]).toEqual(expect.objectContaining({
      requiresIsolatedQaInstall: true,
    }));
  });

  it('removes the QA panel from the hierarchy before capturing a production-like Glass chat screenshot', async () => {
    const waitForResourceId = jest.fn().mockResolvedValue({ resourceId: 'matched' });
    const tapAnyText = jest.fn().mockResolvedValue(undefined);
    const waitForNoResourceId = jest.fn().mockResolvedValue({ nodes: [] });
    const selectedChatSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node resource-id="com.github.tah10n.pocketai.qa:id/bottom-tab-chat" selected="true" bounds="[270,2100][540,2280]" />
        <node resource-id="com.github.tah10n.pocketai.qa:id/chat-list-viewport" bounds="[0,200][1080,2000]" />
      </hierarchy>
    `);
    const waitForSnapshotMatch = jest.fn(async (_adbPath, _serial, _options, matcher) => ({
      match: matcher(selectedChatSnapshot),
      snapshot: selectedChatSnapshot,
    }));
    const ctx = { serial: 'device-1' };

    await hideChatQaEvidenceForVisualCapture(ctx, {
      adbPath: 'adb',
      waitForResourceId,
      tapAnyText,
      waitForNoResourceId,
      waitForSnapshotMatch,
    });

    expect(waitForResourceId).toHaveBeenNthCalledWith(
      1,
      'adb',
      'device-1',
      'chat-qa-generation-evidence',
      expect.objectContaining({ visibleOnly: true }),
    );
    expect(tapAnyText).toHaveBeenCalledWith(
      ['chat-qa-hide-generation-evidence-action'],
      expect.any(Object),
    );
    expect(waitForNoResourceId).toHaveBeenCalledWith(
      'adb',
      'device-1',
      'chat-qa-generation-evidence',
      expect.any(Object),
    );
    expect(waitForResourceId).toHaveBeenCalledTimes(1);
    expect(waitForSnapshotMatch).toHaveBeenCalledTimes(1);
    expect(tapAnyText.mock.invocationCallOrder[0]).toBeLessThan(
      waitForNoResourceId.mock.invocationCallOrder[0],
    );
  });

  it('does not capture the Glass chat frame until the QA hierarchy is hidden', async () => {
    const callOrder = [];
    const hideQaEvidence = jest.fn(async () => {
      callOrder.push('hide-qa');
    });
    const ctx = {
      captureScreenshot: jest.fn((name) => {
        callOrder.push(`capture:${name}`);
        return name;
      }),
    };
    const navigateBottomTab = jest.fn(async (_ctx, tabResourceId) => {
      callOrder.push(`navigate:${tabResourceId}`);
    });

    await captureCoreSurfaceScreenshots(ctx, 'native-glass-light', ['Visual style'], {
      hideChatQaEvidence: true,
      hideChatQaEvidenceForVisualCapture: hideQaEvidence,
      tapBottomTabResourceUntilSelected: navigateBottomTab,
      scrollToAnyText: jest.fn().mockResolvedValue(undefined),
    });

    expect(navigateBottomTab.mock.calls.map(([, resourceId]) => resourceId)).toEqual([
      'bottom-tab-home',
      'bottom-tab-chat',
      'bottom-tab-settings',
      'bottom-tab-models',
      'bottom-tab-home',
    ]);
    expect(callOrder.indexOf('hide-qa')).toBeGreaterThan(callOrder.indexOf('capture:native-glass-light-home.png'));
    expect(callOrder.indexOf('hide-qa')).toBeLessThan(callOrder.indexOf('capture:native-glass-light-chat.png'));
    expect(hideQaEvidence).toHaveBeenCalledWith(ctx);
  });

  it('rejects an inactive Chat hierarchy even when its destination and localized tab text are present', () => {
    const inactiveChatSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node text="Chat" resource-id="com.github.tah10n.pocketai.qa:id/bottom-tab-chat" selected="false" bounds="[270,2100][540,2280]" />
        <node resource-id="com.github.tah10n.pocketai.qa:id/chat-list-viewport" bounds="[0,200][1080,2000]" />
        <node resource-id="com.github.tah10n.pocketai.qa:id/chat-qa-hide-generation-evidence" clickable="true" bounds="[40,220][240,300]" />
      </hierarchy>
    `);
    const selectedChatSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2400]" />
        <node text="Chat" resource-id="com.github.tah10n.pocketai.qa:id/bottom-tab-chat" selected="true" bounds="[270,2100][540,2280]" />
        <node resource-id="com.github.tah10n.pocketai.qa:id/chat-list-viewport" bounds="[0,200][1080,2000]" />
      </hierarchy>
    `);

    expect(findAnyNodeInSnapshot(inactiveChatSnapshot, ['Chat'], { visibleOnly: true })).not.toBeNull();
    expect(resolveSelectedBottomTabDestination(
      inactiveChatSnapshot,
      'bottom-tab-chat',
      'chat-list-viewport',
    )).toBeNull();
    expect(resolveSelectedBottomTabDestination(
      selectedChatSnapshot,
      'bottom-tab-chat',
      'chat-list-viewport',
    )).toEqual(expect.objectContaining({
      tab: expect.objectContaining({ selected: true }),
      destination: expect.objectContaining({
        resourceId: 'com.github.tah10n.pocketai.qa:id/chat-list-viewport',
      }),
    }));
  });

  it('recognizes only the background-actions service in Android dumpsys evidence', () => {
    expect(isBackgroundActionsServicePresent([
      '* ServiceRecord{abc u0 com.github.tah10n.pocketai/.MainActivity}',
      'intent={cmp=com.github.tah10n.pocketai/com.asterinet.react.bgactions.RNBackgroundActionsTask}',
    ].join('\n'))).toBe(true);
    expect(isBackgroundActionsServicePresent(
      '* ServiceRecord{abc u0 com.github.tah10n.pocketai/.UnrelatedService}'
    )).toBe(false);
  });

  it('requires current-source release provenance for foreground-service device evidence', () => {
    const scenario = buildScenarios().find(({ id }) => id === 'foreground-service-notification-states');

    expect(scenario).toEqual(expect.objectContaining({
      tier: 'critical',
      requiresCurrentHeadProvenance: true,
    }));
  });

  it('reads privacy-safe foreground-service outcomes without waiting for native service polling', () => {
    const startedSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="com.github.tah10n.pocketai.qa:id/chat-qa-background-task-state-started" bounds="[40,100][100,160]" />
      </hierarchy>
    `);
    const failedSnapshot = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="com.github.tah10n.pocketai.qa:id/chat-qa-background-task-state-start_failed" bounds="[40,100][100,160]" />
        <node resource-id="com.github.tah10n.pocketai.qa:id/chat-qa-background-task-failure-security_exception" bounds="[40,100][100,160]" />
      </hierarchy>
    `);

    expect(resolveQaForegroundServiceStartOutcome(startedSnapshot)).toEqual({
      status: 'started',
      failureCategory: null,
    });
    expect(resolveQaForegroundServiceStartOutcome(failedSnapshot)).toEqual({
      status: 'start_failed',
      failureCategory: 'security_exception',
    });
  });

  it('finds an already visible visual-style control by stable hierarchy id without localized text', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2200]" />
        <node resource-id="com.github.tah10n.pocketai.qa:id/settings-visual-style-container" bounds="[40,600][1040,980]" />
        <node resource-id="com.github.tah10n.pocketai.qa:id/settings-theme-style-control" clickable="true" bounds="[80,790][1000,930]" />
      </hierarchy>
    `);

    expect(findAnyNodeInSnapshot(snapshot, ['Visual Style', 'Визуальный стиль'], {
      visibleOnly: true,
    })).toBeNull();
    expect(findResourceIdClearOfOverlays(
      snapshot,
      'settings-visual-style-container',
    )).toEqual(expect.objectContaining({
      resourceId: 'com.github.tah10n.pocketai.qa:id/settings-visual-style-container',
    }));
    expect(findResourceIdClearOfOverlays(
      snapshot,
      'settings-theme-style-control',
    )).toEqual(expect.objectContaining({ clickable: true }));
  });

  it('rejects the theme mode tap reported beneath the floating Settings header on API 34', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2412]" />
        <node resource-id="settings-theme-mode-control" bounds="[77,0][1004,132]" />
        <node resource-id="settings-theme-mode-light" bounds="[92,9][391,117]" />
        <node resource-id="settings-header" bounds="[0,96][1080,243]" />
      </hierarchy>
    `);

    // Accessibility exposes both nodes as visible, although their tap centers hit chrome.
    expect(findResourceIdInSnapshot(snapshot, 'settings-theme-mode-light', {
      visibleOnly: true,
    })).not.toBeNull();
    expect(findResourceIdClearOfOverlays(snapshot, 'settings-theme-mode-control')).toBeNull();
    expect(findResourceIdClearOfOverlays(snapshot, 'settings-theme-mode-light')).toBeNull();
  });

  it('scrolls a visible theme control below the Settings header before accepting it', async () => {
    const snapshotAt = (bounds) => parseUiSnapshot(`
      <hierarchy>
        <node bounds="[0,0][1080,2412]" />
        <node resource-id="settings-header" bounds="[0,96][1080,243]" />
        <node resource-id="bottom-tab-settings" selected="true" bounds="[810,2200][1080,2400]" />
        <node resource-id="settings-screen-content" bounds="[0,96][1080,2200]" />
        <node resource-id="settings-theme-mode-control" bounds="${bounds}" />
      </hierarchy>
    `);
    const covered = snapshotAt('[77,0][1004,132]');
    const clear = snapshotAt('[77,450][1004,582]');
    const createSnapshot = jest.fn()
      .mockReturnValueOnce(covered)
      .mockReturnValue(clear);
    const ctx = { serial: 'device-1', swipeDown: jest.fn(), swipeUp: jest.fn() };

    const control = await scrollToResourceId(ctx, 'settings-theme-mode-control', {
      adbPath: 'adb', createSnapshot,
    });

    expect(control.bounds.centerY).toBe(516);
    expect(ctx.swipeDown).toHaveBeenCalledTimes(1);
    expect(ctx.swipeUp).not.toHaveBeenCalled();
    expect(createSnapshot).toHaveBeenCalledTimes(2);
  });

  it('reveals the style selector without leaving Settings and requires the option in its sheet', async () => {
    const settings = (bounds) => parseUiSnapshot(`<hierarchy>
      <node bounds="[0,0][1080,2412]" />
      <node resource-id="settings-header" bounds="[0,96][1080,243]" />
      <node resource-id="bottom-tab-settings" selected="true" bounds="[810,2181][1080,2316]" />
      <node resource-id="settings-screen-content" bounds="[0,246][1080,2142]" />
      <node resource-id="settings-visual-style-container" bounds="[42,246][1038,938]" />
      <node resource-id="settings-theme-style-control" clickable="true" bounds="${bounds}" />
    </hierarchy>`);
    const picker = (sheet) => parseUiSnapshot(`<hierarchy>
      <node bounds="[0,0][1080,2412]" />
      ${sheet ? '<node resource-id="settings-theme-style-sheet" bounds="[0,1400][1080,2412]" />' : ''}
      <node resource-id="settings-theme-style-glass" clickable="true" bounds="[42,1850][1038,2050]" />
    </hierarchy>`);
    const ctx = { serial: 'device-1', swipeUp: jest.fn(), swipeDown: jest.fn() };
    const createSnapshot = jest.fn().mockReturnValueOnce(settings('[77,246][1004,250]'))
      .mockReturnValueOnce(settings('[77,777][1004,909]'))
      .mockReturnValueOnce(picker(false)).mockReturnValueOnce(picker(true));
    const tapBounds = jest.fn(() => expect(createSnapshot).toHaveBeenCalledTimes(2));
    const option = await openThemeStyleSheet(ctx, {
      adbPath: 'adb', createSnapshot, tapBounds, themeStyle: 'glass',
    });
    expect(ctx.swipeDown).toHaveBeenCalledTimes(1);
    expect(ctx.swipeUp).not.toHaveBeenCalled();
    expect(tapBounds).toHaveBeenCalledWith('adb', ctx.serial, expect.objectContaining({ centerY: 843 }));
    expect(option.key).toBe('glass');
    expect(createSnapshot).toHaveBeenCalledTimes(4);
  });

  it('attempts every notification-state cleanup step and aggregates failures', async () => {
    const calls = [];
    const primaryError = new Error('scenario failed');

    await expect(runWithBestEffortCleanup(
      async () => {
        calls.push('scenario');
        throw primaryError;
      },
      [
        {
          label: 'first restore',
          run: async () => {
            calls.push('first');
            throw new Error('first failed');
          },
        },
        {
          label: 'second restore',
          run: async () => {
            calls.push('second');
          },
        },
        {
          label: 'third restore',
          run: async () => {
            calls.push('third');
            throw new Error('third failed');
          },
        },
      ]
    )).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [
        primaryError,
        expect.objectContaining({ message: 'first restore: first failed' }),
        expect.objectContaining({ message: 'third restore: third failed' }),
      ],
    });
    expect(calls).toEqual(['scenario', 'first', 'second', 'third']);
  });

  it('selects styling-focused screenshots for dependency-ui checks', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'dependency-ui'])).map((scenario) => scenario.id)).toEqual([
      'home-smoke',
      'bottom-tabs',
      'new-chat-cta',
      'style-screenshots',
    ]);
  });

  it('selects language switching for runtime dependency checks', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--pack', 'runtime'])).map((scenario) => scenario.id)).toEqual([
      'home-smoke',
      'bottom-tabs',
      'new-chat-cta',
      'language-switch',
      'conversations-management',
    ]);
  });

  it('runs publication recovery after native baselines without repeating the ranking matrix', () => {
    const selected = selectScenarios(scenarios, parseCliOptions(['--pack', 'retrieval-publication']));
    expect(selected.map(scenario => scenario.id)).toEqual(['runtime-inference-lifecycle', 'runtime-model-resources',
      'runtime-stage3', 'runtime-local-tools', 'runtime-document-index-publication']);
    expect(selected.every(scenario => scenario.requiresCurrentHeadProvenance && scenario.requiresIsolatedQaInstall)).toBe(true);
  });

  it('keeps direct scenario selection working for optional checks', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--scenario', 'memory-fit-download-warning'])).map((scenario) => scenario.id)).toEqual([
      'memory-fit-download-warning',
    ]);
  });

  it('keeps direct scenario selection working for the variant picker smoke check', () => {
    expect(selectScenarios(scenarios, parseCliOptions(['--scenario', 'variant-picker-smoke'])).map((scenario) => scenario.id)).toEqual([
      'variant-picker-smoke',
    ]);
  });

  it('broadens the default mobile Android verifier to the fail-closed runtime pack', () => {
    const packageScripts = require('../../package.json').scripts;
    const androidVerifier = packageScripts['verify:mobile-change:android'];

    expect(androidVerifier).toContain('verify:mobile-change');
    expect(androidVerifier).toContain('android:scenarios:runtime');
    expect(androidVerifier).not.toMatch(/android:scenarios(?:\s|$)/);
    expect(packageScripts['android:scenarios:runtime']).toContain('--fail-on-skip');
    expect(packageScripts['android:scenarios:branch-regeneration']).toContain('--apk-variant release');
  });

  it('selects the destructive branch-regeneration pack in its exact 15-step order', () => {
    const selected = selectScenarios(
      scenarios,
      parseCliOptions(['--pack', 'branch-regeneration', '--fail-on-skip'])
    );

    expect(selected.map((scenario) => scenario.id)).toEqual(BRANCH_REGENERATION_SCENARIOS);
    expect(selected.map((scenario) => scenario.step)).toEqual(
      Array.from({ length: 15 }, (_, index) => index + 1)
    );
    expect(selected.every((scenario) => (
      scenario.tier === 'critical'
      && scenario.captureFullEvidence
      && scenario.requiresCurrentHeadProvenance
    ))).toBe(true);
    expect(selected.filter((scenario) => scenario.expectedJsSurface === 'stopped').map((scenario) => scenario.step)).toEqual([3, 5]);
  });

  it('runs broad non-prepared scenarios only for the all pack', () => {
    const selectedIds = selectScenarios(scenarios, parseCliOptions(['--pack', 'all'])).map((scenario) => scenario.id);

    expect(selectedIds).toEqual(scenarios
      .map((scenario) => scenario.id)
      .filter((scenarioId) => ![
        'chat-attachment-preview-remove',
        'chat-attachment-prepared-send',
        'storage-cache-clear',
        ...BRANCH_REGENERATION_SCENARIOS,
        ...DOCUMENT_SCENARIOS,
        ...DOCUMENT_BENCHMARK_SCENARIOS,
        ...STATE_MUTATING_CATALOG_SCENARIOS,
        'chat-keyboard',
        'runtime-inference-lifecycle',
        'runtime-model-resources',
        'runtime-stage3',
        'runtime-local-tools',
        'runtime-document-retrieval',
        'runtime-document-index-publication',
        'runtime-local-tts-tokens',
        'runtime-local-tts-continuous',
        'runtime-local-tts-playback',
        'runtime-stage7-recording',
        'runtime-stage7-import',
        'runtime-stage7-audio-input',
        'runtime-stage7-voices',
        'runtime-stage7-phonemizer',
        'runtime-stage7-reference',
        'native-glass-theme-matrix',
        'foreground-service-notification-states',
      ].includes(scenarioId)));
    expect(selectedIds).toEqual(
      expect.arrayContaining([
        'chat-attachment-current-state-smoke',
        'chat-attachment-text-only-fallback',
        'performance-logcat',
      ])
    );
    expect(selectedIds).not.toContain('chat-attachment-preview-remove');
    expect(selectedIds).not.toContain('chat-attachment-prepared-send');
    expect(selectedIds).not.toContain('storage-cache-clear');
    expect(selectedIds).not.toEqual(expect.arrayContaining(STATE_MUTATING_CATALOG_SCENARIOS));
    expect(selectedIds).not.toContain('native-glass-theme-matrix');
    expect(selectedIds).not.toContain('foreground-service-notification-states');
    expect(selectedIds).not.toEqual(expect.arrayContaining(BRANCH_REGENERATION_SCENARIOS));
  });

  it('keeps real TTS downloads and private ASR exports in the explicit isolated local pack', () => {
    const selected = selectScenarios(scenarios, parseCliOptions(['--pack', 'tts', '--apk-variant', 'release', '--isolated-qa-install']));
    expect(selected.map(item => item.id)).toEqual([
      'runtime-inference-lifecycle', 'runtime-model-resources', 'runtime-stage3', 'runtime-local-tools',
      'runtime-document-index-publication', 'runtime-local-tts-tokens', 'runtime-local-tts-continuous',
    ]);
    expect(selected.every(item => item.requiresCurrentHeadProvenance && item.requiresIsolatedQaInstall)).toBe(true);
    for (const pack of ['all', 'native', 'runtime']) {
      expect(selectScenarios(scenarios, parseCliOptions(['--pack', pack])).map(item => item.id))
        .not.toEqual(expect.arrayContaining(['runtime-local-tts-tokens', 'runtime-local-tts-continuous']));
    }
  });

  it('forwards one named QA instance and binds the actual scenario build environment', () => {
    const options = parseCliOptions(['--isolated-qa-install', '--qa-instance', 'stage7', '--pack', 'audio-voices']);
    expect(buildSmokeLaunchArgs(options, 'physical-device')).toEqual(
      expect.arrayContaining(['--isolated-qa-install', '--qa-instance', 'stage7', '--serial', 'physical-device']),
    );
    const env = { ANDROID_SMOKE_APK_VARIANT: 'release' };
    configureScenarioBuildEnvironment(options, true, env);
    expect(env).toMatchObject({ POCKET_AI_ANDROID_QA_INSTANCE: 'stage7', EXPO_PUBLIC_ANDROID_QA: '1',
      POCKET_AI_QA_PRIVATE_FILE_ACCESS: '1' });
    expect(() => parseCliOptions(['--qa-instance', 'stage7'])).toThrow(/requires --isolated-qa-install/);
    expect(() => parseCliOptions(['--isolated-qa-install', '--qa-instance', 'other.stage7'])).toThrow(/QA instance/);
    expect(() => configureScenarioBuildEnvironment({ pack: 'audio-voices' }, true,
      { POCKET_AI_ANDROID_QA_INSTANCE: 'stage7' })).toThrow(/requires --isolated-qa-install/);
  });

  it('keeps Stage7 import storage/cold proof explicit and requires its isolated native build', () => {
    const options = parseCliOptions(['--scenario', 'runtime-stage7-import', '--apk-variant', 'release', '--isolated-qa-install']);
    const selected = selectScenarios(scenarios, options);
    expect(selected.map(item => item.id)).toEqual(['runtime-stage7-import']);
    expect(selected[0]).toMatchObject({ requiresCurrentHeadProvenance: true, requiresIsolatedQaInstall: true });
    const env = {};
    configureScenarioBuildEnvironment(options, true, env);
    expect(env).toMatchObject({ EXPO_PUBLIC_ANDROID_QA: '1', EXPO_PUBLIC_ANDROID_QA_DOCUMENTS: '1', POCKET_AI_QA_PRIVATE_FILE_ACCESS: '1' });
    expect(() => configureScenarioBuildEnvironment({ scenario: 'runtime-stage7-import', apkVariant: 'release' }, true, {}))
      .toThrow(/isolated-qa-install/);
  });

  it('keeps Stage7 capture, audio input and voices in one explicit bounded pack', () => {
    const selected = selectScenarios(scenarios, parseCliOptions(['--pack', 'audio-voices', '--apk-variant', 'release', '--isolated-qa-install']));
    expect(selected.map(item => item.id)).toEqual(['runtime-stage7-recording', 'runtime-stage7-audio-input', 'runtime-stage7-voices']);
    expect(selected.every(item => item.requiresCurrentHeadProvenance && item.requiresIsolatedQaInstall)).toBe(true);
  });
});

describe('android-scenarios branch-regeneration fixture contract', () => {
  function buildFixtureSnapshot({ includeAudio = true, includeDocument = true } = {}) {
    let top = 80;
    const nodes = [
      '<node resource-id="" package="com.github.tah10n.pocketai" bounds="[0,0][1080,2400]" />',
    ];
    const add = (resourceId, offset = 0) => {
      nodes.push(
        `<node resource-id="com.github.tah10n.pocketai:id/${resourceId}" package="com.github.tah10n.pocketai" enabled="true" clickable="true" bounds="[40,${top + offset}][1040,${top + offset + 70}]" />`
      );
    };
    const addTurn = (kind, userId, assistantId, { thought = false } = {}) => {
      add(`user-message-state-complete-${userId}`);
      if (kind) {
        add(`message-attachment-${kind}-${userId}-attachment-${kind}`, 5);
      }
      add(`regenerate-message-${userId}`, 10);
      top += 100;
      add(`assistant-message-state-complete-${assistantId}`);
      if (thought) {
        add(`thought-toggle-${assistantId}`, 5);
      }
      top += 100;
    };

    if (includeAudio) {
      addTurn('audio', 'user-audio', 'assistant-audio');
    }
    if (includeDocument) {
      addTurn('document', 'user-document', 'assistant-document');
    }
    addTurn('image', 'user-image', 'assistant-image');
    addTurn(null, 'user-reasoning', 'assistant-reasoning', { thought: true });
    addTurn(null, 'user-main', 'assistant-main');
    add('chat-model-switch-row-switch-tail');

    return parseUiSnapshot(`<hierarchy>${nodes.join('')}</hierarchy>`);
  }

  function topologyFromSnapshot(snapshot) {
    return buildConversationTopology(extractVisibleConversationTokens(snapshot), [snapshot]);
  }

  function topologyFromOrder(order, thoughtAssistantIds = []) {
    const thoughtNodes = thoughtAssistantIds.map((assistantId, index) => (
      `<node resource-id="com.github.tah10n.pocketai:id/thought-toggle-${assistantId}" package="com.github.tah10n.pocketai" bounds="[40,${80 + index * 80}][1040,${140 + index * 80}]" />`
    ));
    const snapshot = parseUiSnapshot(`<hierarchy>${thoughtNodes.join('')}</hierarchy>`);
    return buildConversationTopology(order, [snapshot]);
  }

  function conversationToken(kind, id, state = 'complete') {
    return {
      key: `${kind}:${id}`,
      kind,
      id,
      state,
    };
  }

  it('resolves the required oldest-to-newest fixture without inspecting message content', () => {
    const fixture = resolveBranchFixture(topologyFromSnapshot(buildFixtureSnapshot()), {
      audioSupported: true,
    });

    expect(fixture.trailingModelSwitchId).toBe('switch-tail');
    expect(fixture.targets).toEqual(expect.objectContaining({
      audio: expect.objectContaining({ userId: 'user-audio', assistantId: 'assistant-audio' }),
      document: expect.objectContaining({ userId: 'user-document', assistantId: 'assistant-document' }),
      image: expect.objectContaining({ userId: 'user-image', assistantId: 'assistant-image' }),
      reasoning: expect.objectContaining({ userId: 'user-reasoning', assistantId: 'assistant-reasoning' }),
      main: expect.objectContaining({ userId: 'user-main', assistantId: 'assistant-main' }),
    }));
    expect(fixture.targets.image.attachmentResourceIds).toEqual([
      'message-attachment-image-user-image-attachment-image',
    ]);
  });

  it('treats missing required fixtures as precondition failures instead of skips', () => {
    const missingDocument = topologyFromSnapshot(buildFixtureSnapshot({ includeDocument: false }));
    expect(() => resolveBranchFixture(missingDocument, { audioSupported: true }))
      .toThrow(ScenarioPreconditionFailureError);

    const noAudio = topologyFromSnapshot(buildFixtureSnapshot({ includeAudio: false }));
    expect(() => resolveBranchFixture(noAudio, { audioSupported: true }))
      .toThrow(/missing required turns: audio/);
    expect(() => resolveBranchFixture(noAudio, { audioSupported: false })).not.toThrow();

    const missingDocumentAnswerSnapshot = buildFixtureSnapshot();
    missingDocumentAnswerSnapshot.nodes = missingDocumentAnswerSnapshot.nodes.filter(
      (node) => !node.resourceId.endsWith('assistant-message-state-complete-assistant-document')
    );
    expect(() => resolveBranchFixture(topologyFromSnapshot(missingDocumentAnswerSnapshot), {
      audioSupported: true,
    })).toThrow(/missing required turns: document/);
  });

  it('merges overlapping viewport sequences without dropping ordered message identity', () => {
    const older = [
      { key: 'user:1', id: '1' },
      { key: 'assistant:1', id: '1a' },
      { key: 'user:2', id: '2' },
    ];
    const newer = [
      { key: 'user:2', id: '2' },
      { key: 'assistant:2', id: '2a' },
    ];

    expect(mergeOlderConversationOrder(older, newer).map((token) => token.key)).toEqual([
      'user:1',
      'assistant:1',
      'user:2',
      'assistant:2',
    ]);
    expect(normalizeAndroidResourceId('com.example:id/chat-primary-action-send'))
      .toBe('chat-primary-action-send');
  });

  it('merges sparse viewport overlap without duplicating messages', () => {
    const older = [
      conversationToken('user', '1'),
      conversationToken('assistant', '1a'),
      conversationToken('user', '2'),
      conversationToken('user', '3'),
    ];
    const newer = [
      conversationToken('user', '2'),
      conversationToken('assistant', '2a'),
      conversationToken('user', '3'),
      conversationToken('assistant', '3a', 'stopped'),
    ];

    const merged = mergeOlderConversationOrder(older, newer);

    expect(merged.map((token) => token.key)).toEqual([
      'user:1',
      'assistant:1a',
      'user:2',
      'assistant:2a',
      'user:3',
      'assistant:3a',
    ]);
    expect(new Set(merged.map((token) => token.key)).size).toBe(merged.length);
    expect(merged.at(-1)).toEqual(expect.objectContaining({ state: 'stopped' }));
  });

  it('recognizes only the stable visible history-start anchor as a complete topology scan', () => {
    const anchored = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="" bounds="[0,0][1080,2400]" />
        <node resource-id="com.example:id/chat-history-start-anchor" bounds="[0,20][1080,21]" />
      </hierarchy>
    `);
    const offscreen = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="" bounds="[0,0][1080,2400]" />
        <node resource-id="com.example:id/chat-history-start-anchor" bounds="[0,-20][1080,-19]" />
      </hierarchy>
    `);

    expect(hasConversationHistoryStartAnchor(anchored)).toBe(true);
    expect(hasConversationHistoryStartAnchor(offscreen)).toBe(false);
  });

  it('binds precise generation-gate observations to a new streaming assistant and one UI snapshot', () => {
    const buildGateSnapshot = ({ phase, assistantId, content = '', waitingId }) => parseUiSnapshot(`
      <hierarchy>
        <node resource-id="" bounds="[0,0][1080,2400]" />
        <node resource-id="com.example:id/chat-qa-generation-gate-${phase}-${assistantId}" bounds="[0,10][1,11]" />
        <node resource-id="com.example:id/assistant-message-state-streaming-${assistantId}" bounds="[40,300][1040,500]" />
        ${waitingId ? `<node resource-id="com.example:id/assistant-waiting-${waitingId}" content-desc="Preparing a reply" bounds="[45,325][400,430]" />` : ''}
        ${content ? `<node resource-id="com.example:id/assistant-message-content-${assistantId}" text="${content}" bounds="[40,330][1040,450]" />` : ''}
        <node resource-id="com.example:id/chat-primary-action-stop" clickable="true" enabled="true" bounds="[900,2100][1040,2240]" />
      </hierarchy>
    `);
    const beforeSnapshot = buildGateSnapshot({
      phase: 'before-first-output',
      assistantId: 'assistant-before',
      waitingId: 'assistant-before',
    });
    const before = resolveAndroidQaGenerationGateObservation(beforeSnapshot, {
      phase: 'before-first-output',
      baselineAssistantIds: new Set(['assistant-old']),
    });
    expect(before).toEqual(expect.objectContaining({
      assistantId: 'assistant-before',
      phase: 'before-first-output',
      stopBounds: expect.objectContaining({
        left: 900,
        top: 2100,
        right: 1040,
        bottom: 2240,
      }),
      surface: null,
      waitingVisible: true,
      snapshot: beforeSnapshot,
    }));

    for (const waitingId of [undefined, 'assistant-old']) {
      expect(resolveAndroidQaGenerationGateObservation(buildGateSnapshot({
        phase: 'before-first-output',
        assistantId: 'assistant-before',
        waitingId,
      }), {
        phase: 'before-first-output',
        baselineAssistantIds: new Set(['assistant-old']),
      })).toBeNull();
    }

    const after = resolveAndroidQaGenerationGateObservation(buildGateSnapshot({
      phase: 'after-first-durable-output',
      assistantId: 'assistant-after',
      content: 'first durable patch',
    }), {
      phase: 'after-first-durable-output',
      baselineAssistantIds: new Set(['assistant-old']),
    });
    expect(after).toEqual(expect.objectContaining({
      assistantId: 'assistant-after',
      surface: 'content',
      waitingVisible: false,
    }));

    expect(resolveAndroidQaGenerationGateObservation(buildGateSnapshot({
      phase: 'after-first-durable-output',
      assistantId: 'assistant-after',
      waitingId: 'assistant-after',
      content: 'first durable patch',
    }), {
      phase: 'after-first-durable-output',
      baselineAssistantIds: new Set(),
    })).toBeNull();

    expect(resolveAndroidQaGenerationGateObservation(parseUiSnapshot(
      '<hierarchy><node resource-id="" bounds="[0,0][1080,2400]" /></hierarchy>'
    ), {
      phase: 'before-first-output',
      baselineAssistantIds: new Set(),
    })).toBeNull();
    expect(() => resolveAndroidQaGenerationGateObservation(beforeSnapshot, {
      phase: 'before-first-output',
      baselineAssistantIds: new Set(['assistant-before']),
    })).toThrow(/not tied to a new branch assistant/);
  });

  it('rejects a before-output gate that already exposes output and waits for durable after-output evidence', () => {
    const beforeWithOutput = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-qa-generation-gate-before-first-output-assistant-new" bounds="[0,10][1,11]" />
        <node resource-id="assistant-message-state-streaming-assistant-new" bounds="[40,300][1040,500]" />
        <node resource-id="assistant-message-content-assistant-new" text="unexpected" bounds="[40,330][1040,450]" />
        <node resource-id="chat-primary-action-stop" clickable="true" enabled="true" bounds="[900,2100][1040,2240]" />
      </hierarchy>
    `);
    expect(() => resolveAndroidQaGenerationGateObservation(beforeWithOutput, {
      phase: 'before-first-output',
      baselineAssistantIds: new Set(),
    })).toThrow(/exposed content/);

    const afterWithoutOutput = parseUiSnapshot(beforeWithOutput.xml
      .replace('before-first-output', 'after-first-durable-output')
      .replace('<node resource-id="assistant-message-content-assistant-new" text="unexpected" bounds="[40,330][1040,450]" />', ''));
    expect(resolveAndroidQaGenerationGateObservation(afterWithoutOutput, {
      phase: 'after-first-durable-output',
      baselineAssistantIds: new Set(),
    })).toBeNull();
  });

  it('recognizes durable output when uiautomator single-quotes text containing a double quote', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-qa-generation-gate-after-first-durable-output-assistant-new" bounds="[44,442][47,445]" />
        <node resource-id="assistant-message-state-streaming-assistant-new" bounds="[32,1693][1049,1860]" />
        <node text=' "▏' resource-id="assistant-message-content-assistant-new" bounds="[63,1708][108,1770]" />
        <node resource-id="chat-primary-action-stop" clickable="true" enabled="true" bounds="[918,1970][1023,2075]" />
      </hierarchy>
    `);

    expect(resolveAndroidQaGenerationGateObservation(snapshot, {
      phase: 'after-first-durable-output',
      baselineAssistantIds: new Set(),
    })).toEqual(expect.objectContaining({
      assistantId: 'assistant-new',
      surface: 'content',
    }));
    expect(findResourceIdInSnapshot(
      snapshot,
      'assistant-message-content-assistant-new'
    )).toEqual(expect.objectContaining({
      text: ' "▏',
    }));
  });

  it('requires every stable attachment identity in the exact prepared generation request', () => {
    const target = {
      userId: 'user-document',
      attachmentResourceIds: [
        'message-attachment-document-user-document-attachment-1',
        'message-attachment-document-user-document-attachment-2',
      ],
    };
    const evidence = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="" bounds="[0,0][1080,2400]" />
        <node resource-id="chat-prepared-generation-user-document-assistant-new" bounds="[0,10][1,11]" />
        <node resource-id="chat-prepared-attachment-assistant-new-document-attachment-1" bounds="[0,12][1,13]" />
        <node resource-id="chat-prepared-attachment-assistant-new-document-attachment-2" bounds="[0,14][1,15]" />
      </hierarchy>
    `);

    expect(resolveTargetAttachmentIds(target, 'document')).toEqual([
      'attachment-1',
      'attachment-2',
    ]);
    expect(assertPreparedAttachmentGenerationEvidence(
      evidence,
      target,
      'assistant-new',
      'document'
    )).toEqual(['attachment-1', 'attachment-2']);

    const staleGeneration = parseUiSnapshot(evidence.xml.replace(
      'chat-prepared-generation-user-document-assistant-new',
      'chat-prepared-generation-user-document-assistant-old'
    ));
    expect(() => assertPreparedAttachmentGenerationEvidence(
      staleGeneration,
      target,
      'assistant-new',
      'document'
    )).toThrow(/absent or stale/);

    const missingAttachment = parseUiSnapshot(evidence.xml.replace(
      '<node resource-id="chat-prepared-attachment-assistant-new-document-attachment-2" bounds="[0,14][1,15]" />',
      ''
    ));
    expect(() => assertPreparedAttachmentGenerationEvidence(
      missingAttachment,
      target,
      'assistant-new',
      'document'
    )).toThrow(/non-exact attachment evidence/);

    const extraAttachment = parseUiSnapshot(evidence.xml.replace(
      '</hierarchy>',
      '<node resource-id="chat-prepared-attachment-assistant-new-audio-stale-audio" bounds="[0,16][1,17]" /></hierarchy>'
    ));
    expect(() => assertPreparedAttachmentGenerationEvidence(
      extraAttachment,
      target,
      'assistant-new',
      'document'
    )).toThrow(/audio-stale-audio/);
  });

  it('parses the Android selected attribute for authoritative model-control verification', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy>
        <node resource-id="reasoning-effort-off" selected="true" bounds="[0,0][100,100]" />
      </hierarchy>
    `);
    expect(snapshot.nodes[0].selected).toBe(true);
  });

  it('treats an explicitly disabled reasoning control as authoritative unsupported reasoning', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy bounds="[0,0][1080,2412]">
        <node
          resource-id="reasoning-effort-off"
          enabled="false"
          selected="false"
          bounds="[100,100][200,200]"
        />
      </hierarchy>
    `);

    expect(resolveReasoningAuthoritativeClearConfiguration(snapshot)).toEqual({
      reasoningEffort: 'unsupported',
      requiresSelection: false,
      verifiedSelected: false,
      verifiedUnsupported: true,
    });
  });

  it('distinguishes a selected Off control from one that still needs a tap', () => {
    const selected = parseUiSnapshot(`
      <hierarchy bounds="[0,0][1080,2412]">
        <node
          resource-id="reasoning-effort-off"
          enabled="true"
          selected="true"
          bounds="[100,100][200,200]"
        />
      </hierarchy>
    `);
    const pending = parseUiSnapshot(`
      <hierarchy bounds="[0,0][1080,2412]">
        <node
          resource-id="reasoning-effort-off"
          enabled="true"
          selected="false"
          bounds="[100,100][200,200]"
        />
      </hierarchy>
    `);

    expect(resolveReasoningAuthoritativeClearConfiguration(selected))
      .toEqual(expect.objectContaining({
        reasoningEffort: 'off',
        requiresSelection: false,
        verifiedSelected: true,
      }));
    expect(resolveReasoningAuthoritativeClearConfiguration(pending))
      .toEqual(expect.objectContaining({
        reasoningEffort: 'off',
        requiresSelection: true,
        verifiedSelected: false,
      }));
  });

  it.each([false, true])('selects optional Off and verifies it before closing the controls (already selected: %s)', async (alreadySelected) => {
    const snapshotFor = (selected) => parseUiSnapshot(`
      <hierarchy bounds="[0,0][1080,2412]">
        <node resource-id="reasoning-effort-off" enabled="true" selected="${selected}" bounds="[100,100][200,200]" />
      </hierarchy>
    `);
    const initial = snapshotFor(alreadySelected);
    const settled = snapshotFor(true);
    const calls = [];
    const tap = jest.fn((_adb, _serial, bounds) => calls.push(['select-off', bounds]));
    const waitForMatch = jest.fn(async (_adb, _serial, _options, predicate) => {
      expect(predicate(snapshotFor(false))).toBeNull();
      const match = predicate(settled);
      expect(match.selected).toBe(true);
      calls.push(['verified-off']);
      return { match, snapshot: settled };
    });
    const result = await disableReasoningForAuthoritativeClear({ serial: 'test-device' }, {
      adbPath: 'test-adb',
      tapVisibleResource: async (_ctx, id) => calls.push(['tap', id]),
      waitForResourceId: jest.fn().mockResolvedValue(undefined),
      createSnapshot: () => initial,
      tapBounds: tap,
      waitForSnapshotMatch: waitForMatch,
      waitForNoResourceId: async (_adb, _serial, id) => calls.push(['absent', id]),
    });

    expect(result).toEqual({ reasoningEffort: 'off', verifiedSelected: true, verifiedUnsupported: false });
    expect(tap).toHaveBeenCalledTimes(alreadySelected ? 0 : 1);
    expect(waitForMatch).toHaveBeenCalledTimes(alreadySelected ? 0 : 1);
    expect(calls).toEqual([
      ['tap', 'chat-header-model-controls'],
      ...(!alreadySelected ? [['select-off', initial.nodes[0].bounds], ['verified-off']] : []),
      ['tap', 'model-parameters-sheet-close-button'],
      ['absent', 'model-parameters-sheet'],
    ]);
  });

  it('fails reasoning-clear when the tapped optional Off never becomes selected', async () => {
    const snapshot = parseUiSnapshot('<hierarchy bounds="[0,0][1080,2412]"><node resource-id="reasoning-effort-off" enabled="true" selected="false" bounds="[100,100][200,200]" /></hierarchy>');
    const tap = jest.fn();
    await expect(disableReasoningForAuthoritativeClear({ serial: 'test-device' }, {
      adbPath: 'test-adb',
      tapVisibleResource: jest.fn().mockResolvedValue(undefined),
      waitForResourceId: jest.fn().mockResolvedValue(undefined),
      createSnapshot: () => snapshot,
      tapBounds: tap,
      waitForSnapshotMatch: async (_adb, _serial, _options, predicate) => {
        expect(predicate(snapshot)).toBeNull();
        return { match: null, snapshot };
      },
      waitForNoResourceId: jest.fn(),
    })).rejects.toThrow(/Reasoning-off selection did not settle/);
    expect(tap).toHaveBeenCalledWith('test-adb', 'test-device', snapshot.nodes[0].bounds);
  });

  it('still fails reasoning-clear setup when Off is absent for a reasoning-required model', () => {
    const snapshot = parseUiSnapshot(`
      <hierarchy bounds="[0,0][1080,2412]">
        <node
          resource-id="reasoning-effort-auto"
          enabled="true"
          selected="true"
          bounds="[100,100][200,200]"
        />
      </hierarchy>
    `);

    expect(() => resolveReasoningAuthoritativeClearConfiguration(snapshot))
      .toThrow(/reasoning-effort-off is not visible/);
  });

  it.each(['image', 'document', 'audio'])('captures the full turn before scrolling to the %s', async attachmentKind => {
    const ctx = {};
    const target = { userId: 'question', attachmentKind, attachmentResourceIds: ['original'] };
    const question = conversationToken('user', target.userId);
    const reply = conversationToken('assistant', 'original-reply');
    let atAttachment = false;
    const scan = () => topologyFromOrder(atAttachment ? [question] : [question, reply]);
    const verifyVisible = jest.fn(async () => { atAttachment = true; });
    const result = await prepareBranchRegeneration(ctx, target, { scan, verifyVisible });
    expect(verifyVisible).toHaveBeenCalledWith(ctx, target, attachmentKind);
    expect(result.baseline.previousAssistantId).toBe(reply.id);
    expect(result.beforeTopology.order).toEqual([question, reply]);
    expect(scan().order).toEqual([question]);
  });

  it('rejects broken attachment adjacency and missing visible attachments before a retry', async () => {
    const target = { userId: 'question', attachmentKind: 'image', attachmentResourceIds: ['original'] };
    const question = conversationToken('user', target.userId);
    const reply = conversationToken('assistant', 'original-reply');
    const verifyVisible = jest.fn().mockRejectedValue(new Error('Missing attachment'));
    for (const order of [[question], [question, conversationToken('model_switch', 'change'), reply]]) {
      const scan = () => topologyFromOrder(order);
      await expect(prepareBranchRegeneration({}, target, { scan, verifyVisible }))
        .rejects.toThrow(/no directly adjacent assistant/);
    }
    expect(verifyVisible).not.toHaveBeenCalled();
    const scan = () => topologyFromOrder([question, reply]);
    await expect(prepareBranchRegeneration({}, target, { scan, verifyVisible }))
      .rejects.toThrow('Missing attachment');
  });

  it('requires a new completed assistant directly adjacent to the target user', () => {
    const before = topologyFromOrder([
      conversationToken('user', 'user-older'),
      conversationToken('assistant', 'assistant-older'),
      conversationToken('user', 'user-target'),
      conversationToken('assistant', 'assistant-target-old'),
    ]);
    const baseline = createBranchRegenerationBaseline(before, 'user-target');
    const after = topologyFromOrder([
      conversationToken('user', 'user-older'),
      conversationToken('assistant', 'assistant-older'),
      conversationToken('user', 'user-target'),
      conversationToken('assistant', 'assistant-target-new'),
    ]);

    expect(resolveBranchRegenerationReplacement(after, baseline)).toEqual(
      expect.objectContaining({ id: 'assistant-target-new', state: 'complete' })
    );
    expect([...baseline.assistantIds]).toEqual([
      'assistant-older',
      'assistant-target-old',
    ]);
  });

  it('rejects unrelated, reused, and non-complete branch replacements', () => {
    const before = topologyFromOrder([
      conversationToken('user', 'user-older'),
      conversationToken('assistant', 'assistant-older'),
      conversationToken('user', 'user-target'),
      conversationToken('assistant', 'assistant-target-old'),
    ]);
    const baseline = createBranchRegenerationBaseline(before, 'user-target');

    const unrelatedOnly = topologyFromOrder([
      conversationToken('user', 'user-older'),
      conversationToken('assistant', 'assistant-older'),
      conversationToken('user', 'user-target'),
    ]);
    expect(() => resolveBranchRegenerationReplacement(unrelatedOnly, baseline))
      .toThrow(/directly adjacent/);

    const reused = topologyFromOrder([
      conversationToken('user', 'user-target'),
      conversationToken('assistant', 'assistant-older'),
    ]);
    expect(() => resolveBranchRegenerationReplacement(reused, baseline))
      .toThrow(/reused pre-operation assistant/);

    const stopped = topologyFromOrder([
      conversationToken('user', 'user-target'),
      conversationToken('assistant', 'assistant-target-new', 'stopped'),
    ]);
    expect(() => resolveBranchRegenerationReplacement(stopped, baseline))
      .toThrow(/ended in stopped instead of complete/);
  });

  it('rejects a new completed assistant that belongs to another user', () => {
    const before = topologyFromOrder([
      conversationToken('user', 'user-target'),
      conversationToken('assistant', 'assistant-target-old'),
    ]);
    const baseline = createBranchRegenerationBaseline(before, 'user-target');
    const after = topologyFromOrder([
      conversationToken('user', 'user-target'),
      conversationToken('user', 'user-other'),
      conversationToken('assistant', 'assistant-other-new'),
    ]);

    expect(() => resolveBranchRegenerationReplacement(after, baseline))
      .toThrow(/directly adjacent/);
  });

  it('verifies authoritative thought clear on settle and rehydrate', () => {
    const before = topologyFromOrder([
      conversationToken('user', 'user-reasoning'),
      conversationToken('assistant', 'assistant-reasoning-old'),
    ], ['assistant-reasoning-old']);
    const baseline = createBranchRegenerationBaseline(before, 'user-reasoning');
    const settled = topologyFromOrder([
      conversationToken('user', 'user-reasoning'),
      conversationToken('assistant', 'assistant-reasoning-new'),
    ]);

    expect(assertAuthoritativeThoughtClear({
      beforeTopology: before,
      topology: settled,
      baseline,
      replacementAssistantId: 'assistant-reasoning-new',
    })).toEqual({
      replacedThoughtAbsent: true,
      replacementThoughtAbsent: true,
    });

    const rehydrated = topologyFromOrder([
      conversationToken('user', 'user-reasoning'),
      conversationToken('assistant', 'assistant-reasoning-new'),
    ]);
    expect(() => assertAuthoritativeThoughtClear({
      beforeTopology: before,
      topology: rehydrated,
      baseline,
      replacementAssistantId: 'assistant-reasoning-new',
    })).not.toThrow();
  });

  it('fails reasoning clear when thought is missing from the fixture or survives replacement', () => {
    const beforeWithoutThought = topologyFromOrder([
      conversationToken('user', 'user-reasoning'),
      conversationToken('assistant', 'assistant-reasoning-old'),
    ]);
    const missingThoughtBaseline = createBranchRegenerationBaseline(
      beforeWithoutThought,
      'user-reasoning'
    );
    const cleared = topologyFromOrder([
      conversationToken('user', 'user-reasoning'),
      conversationToken('assistant', 'assistant-reasoning-new'),
    ]);
    expect(() => assertAuthoritativeThoughtClear({
      beforeTopology: beforeWithoutThought,
      topology: cleared,
      baseline: missingThoughtBaseline,
      replacementAssistantId: 'assistant-reasoning-new',
    })).toThrow(ScenarioPreconditionFailureError);

    const before = topologyFromOrder([
      conversationToken('user', 'user-reasoning'),
      conversationToken('assistant', 'assistant-reasoning-old'),
    ], ['assistant-reasoning-old']);
    const baseline = createBranchRegenerationBaseline(before, 'user-reasoning');
    const replacementWithThought = topologyFromOrder([
      conversationToken('user', 'user-reasoning'),
      conversationToken('assistant', 'assistant-reasoning-new'),
    ], ['assistant-reasoning-new']);
    expect(() => assertAuthoritativeThoughtClear({
      beforeTopology: before,
      topology: replacementWithThought,
      baseline,
      replacementAssistantId: 'assistant-reasoning-new',
    })).toThrow(/still exposes thought content/);

    const staleThoughtResource = topologyFromOrder([
      conversationToken('user', 'user-reasoning'),
      conversationToken('assistant', 'assistant-reasoning-new'),
    ], ['assistant-reasoning-old']);
    expect(() => assertAuthoritativeThoughtClear({
      beforeTopology: before,
      topology: staleThoughtResource,
      baseline,
      replacementAssistantId: 'assistant-reasoning-new',
    })).toThrow(/still present/);
  });

  it('redacts local paths and credentials while retaining fatal-log classification', () => {
    const raw = [
      `source=${path.resolve(__dirname, '..', '..', 'src', 'index.ts')}`,
      'Authorization: Bearer secret.token.value',
      'token=hf_12345678901234567890',
      'uri=file:///C:/Users/example/private.txt',
    ].join('\n');
    const sanitized = sanitizeQaLogcat(raw);

    expect(sanitized).toContain('<local-path>');
    expect(sanitized).toContain('Bearer <redacted>');
    expect(sanitized).toContain('<hugging-face-token>');
    expect(sanitized).toContain('<local-file-uri>');
    expect(sanitized).not.toContain('secret.token.value');
    expect(scanFatalAndroidLogs('E/AndroidRuntime: FATAL EXCEPTION: main')).toEqual(
      expect.arrayContaining([expect.stringContaining('FATAL EXCEPTION')])
    );
    expect(scanFatalAndroidLogs('F/libc: Fatal signal 7 (SIGBUS), code 1')).toEqual(
      expect.arrayContaining([expect.stringContaining('Fatal signal')])
    );
    expect(scanFatalAndroidLogs('I/ReactNativeJS: branch regeneration complete')).toEqual([]);
  });

  it('redacts complete sensitive assignments and bounds arbitrary QA text', () => {
    const raw = [
      'prompt: confidential user text here',
      'Authorization: Basic dXNlcjpwYXNzd29yZA==',
      'secret=alpha beta gamma',
      'token="quoted credential with spaces" normal=retained',
      'windows=D:\\private folder\\model.gguf',
      'posix=/home/private-user/models/model.gguf',
      'ordinary precondition reason',
    ].join('\n');
    const sanitized = sanitizeAndroidQaText(raw, { maxChars: 2_000 });

    for (const secret of [
      'confidential user text here',
      'dXNlcjpwYXNzd29yZA',
      'alpha beta gamma',
      'quoted credential with spaces',
      'D:\\private folder',
      '/home/private-user',
    ]) {
      expect(sanitized).not.toContain(secret);
    }
    expect(sanitized).toContain('ordinary precondition reason');
    const bounded = sanitizeAndroidQaText('x'.repeat(100), { maxChars: 16 });
    expect(bounded).toBe(`${'x'.repeat(16)}\n<truncated:84>`);
  });

  it('reduces malicious host errors to allowlisted metadata', () => {
    const error = new Error(
      'PROMPT_SENTINEL hf_private_token C:\\Users\\private\\model.gguf'
    );
    error.name = 'PROMPT_SENTINEL';
    error.code = 'hf_private_token';

    const sanitized = describeAndroidQaError(error, 'scenario-run-failed');

    expect(sanitized).toBe('scenario-run-failed (name=Error, code=unknown)');
    expect(sanitized).not.toContain('PROMPT_SENTINEL');
    expect(sanitized).not.toContain('hf_private_token');
    expect(sanitized).not.toContain('C:\\Users\\private\\model.gguf');

    const permissionError = Object.assign(new Error('private detail'), { code: 'EPERM' });
    expect(describeAndroidQaError(permissionError, 'cleanup-failed'))
      .toBe('cleanup-failed (name=Error, code=EPERM)');

    const hostileError = new Proxy({}, {
      get: (_target, property) => {
        throw new Error(
          `${String(property)} PROMPT_SENTINEL hf_private_token C:\\Users\\private\\model.gguf`
        );
      },
    });
    expect(describeAndroidQaError(hostileError, 'proxy-failed'))
      .toBe('proxy-failed (name=Error, code=unknown)');

    const sourceError = new ReferenceError(
      'PROMPT_SENTINEL hf_private_token C:\\Users\\private\\model.gguf'
    );
    sourceError.stack = [
      'ReferenceError: PROMPT_SENTINEL hf_private_token',
      '    at readAndroidUiHierarchy (/home/private-user/project/scripts/android-smoke.js:2688:17)',
      '    at /home/private-user/project/private-secret.js:9:3',
    ].join('\n');
    const sourceDiagnostic = describeAndroidQaError(
      sourceError,
      'smoke-run-failed',
      { allowedSourceFiles: ['android-smoke.js'] }
    );
    expect(sourceDiagnostic)
      .toBe('smoke-run-failed (name=ReferenceError, code=unknown, site=android-smoke.js:2688:17)');
    expect(sourceDiagnostic).not.toContain('PROMPT_SENTINEL');
    expect(sourceDiagnostic).not.toContain('private-user');
    expect(sourceDiagnostic).not.toContain('private-secret.js');
  });

  it('requires the source snapshot to remain exact across device identity hashing', () => {
    const baseline = {
      headSha: 'head-1',
      treeSha: 'tree-1',
      dirty: true,
      dirtyDigest: 'dirty-1',
      dirtyEntryCount: 2,
    };

    expect(areExactGitProvenancesEqual(baseline, { ...baseline })).toBe(true);
    expect(areExactGitProvenancesEqual(baseline, {
      ...baseline,
      dirtyDigest: 'dirty-2',
    })).toBe(false);
    expect(areExactGitProvenancesEqual(baseline, {
      ...baseline,
      dirtyEntryCount: 3,
    })).toBe(false);
  });

  it.each([null, 'stage81'])('recomputes QA provenance with the isolated Gradle home and instance %s', (qaInstance) => {
    const appRoot = path.resolve(__dirname, '..', '..');
    const setupGradleHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-setup-gradle-'));
    const setupGradleInitDirectory = path.join(setupGradleHome, 'init.d');
    const hmacKeyPath = path.join(setupGradleHome, 'reuse-hmac.key');
    const applicationId = qaInstance ? 'com.github.tah10n.pocketai.stage81.qa' : undefined;
    const scenarioEnvironment = { ...process.env, GRADLE_USER_HOME: setupGradleHome };
    const buildEnvironment = { ...process.env };
    delete scenarioEnvironment.POCKET_AI_ANDROID_QA_INSTANCE;
    delete buildEnvironment.POCKET_AI_ANDROID_QA_INSTANCE;
    if (qaInstance) {
      buildEnvironment.POCKET_AI_ANDROID_QA_INSTANCE = qaInstance;
      buildEnvironment.EXPO_PUBLIC_ANDROID_QA = '1';
      scenarioEnvironment.EXPO_PUBLIC_ANDROID_QA = '1';
    }
    configureScenarioBuildEnvironment({ isolatedQaInstall: Boolean(qaInstance), qaInstance }, false, scenarioEnvironment);
    fs.mkdirSync(setupGradleInitDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(setupGradleInitDirectory, 'gradle-actions.build-result-capture.init.gradle'),
      'allprojects {}\n',
    );
    fs.writeFileSync(path.join(setupGradleHome, 'gradle.properties'), 'privateValue=setup-gradle\n');
    const currentGit = {
      headSha: 'fixture-head',
      treeSha: 'fixture-tree',
      dirty: true,
      dirtyDigest: 'fixture-dirty',
      dirtyEntryCount: 1,
    };
    const variant = 'release';
    const abi = 'x86_64';
    const nodeEnv = 'production';
    const isolatedEnvironment = createIsolatedAndroidBuildEnvironment(
      appRoot,
      buildEnvironment,
      { NODE_ENV: nodeEnv },
    );
    const gradleArgs = [
      ...withAndroidProvenanceGradleExecutionArgs([
        'app:assembleRelease',
        '-PreactNativeArchitectures=x86_64',
        ...(applicationId ? [`-PpocketAiApplicationId=${applicationId}`] : []),
      ]),
      '--stacktrace',
    ];
    const prebuildInputState = collectPrebuildInputState(appRoot, {
      env: isolatedEnvironment,
      hmacKeyPath,
      nodeEnv,
      variant,
    });
    const buildContext = {
      androidQaEvidence: false,
      effectiveBuild: collectAndroidEffectiveBuildContext(appRoot, {
        env: isolatedEnvironment,
        gradleArgs,
        variant,
      }),
      prebuildInputDigest: prebuildInputState.digest,
    };
    const toolchains = {
      node: 'v20.20.2',
      java: 'openjdk version "17.0.16"',
      gradleWrapper: { distributionType: 'bin', version: '8.14.3' },
      rustChannel: '1.94.0',
      rustc: 'rustc 1.94.0 (4a4ef493e 2026-03-02)',
      cargo: 'cargo 1.94.0 (85eff7c80 2026-01-15)',
      cargoNdk: 'cargo-ndk 4.1.2',
    };
    const storedManifest = collectBuildProvenance(appRoot, {
      abi,
      androidRoot: path.join(appRoot, 'android'),
      buildContext,
      env: isolatedEnvironment,
      git: currentGit,
      gradleArgs,
      includeBundleInputs: true,
      hmacKeyPath,
      toolchains,
      variant,
    });

    try {
      const currentManifest = collectCurrentQaBuildProvenance({
        abi,
        build: { provenance: storedManifest },
        variant,
      }, currentGit, { applicationId, env: scenarioEnvironment, hmacKeyPath, toolchains });
      expect(currentManifest.digest).toBe(storedManifest.digest);
    } finally {
      fs.rmSync(setupGradleHome, { force: true, recursive: true });
    }
  });

  it('rejects tampered stamps, stale source state, and a replaced installed APK', () => {
    const apkSha256 = 'a'.repeat(64);
    const currentGit = {
      headSha: 'head-sha',
      treeSha: 'tree-sha',
      dirtyDigest: 'dirty-digest',
    };
    const manifest = {
      schemaVersion: BUILD_PROVENANCE_SCHEMA_VERSION,
      variant: 'release',
      abi: 'x86_64',
      embeddedBundle: true,
      buildContext: {
        androidQaEvidence: true,
        effectiveBuild: {
          version: { code: '16', name: '1.6.0' },
        },
      },
      toolchains: { node: 'v22.0.0', java: '17', gradleWrapper: { version: '8.14.3' } },
      git: currentGit,
      entries: [{ path: 'src/app.ts', type: 'file', size: 1, sha256: 'b'.repeat(64) }],
    };
    const manifestDigest = hashCanonicalJson(manifest);
    const provenance = {
      schemaVersion: BUILD_PROVENANCE_SCHEMA_VERSION,
      serial: 'emulator-5554',
      packageName: 'com.github.tah10n.pocketai',
      variant: 'release',
      abi: 'x86_64',
      build: {
        schemaVersion: BUILD_PROVENANCE_SCHEMA_VERSION,
        variant: 'release',
        abi: 'x86_64',
        provenanceDigest: manifestDigest,
        provenance: { ...manifest, digest: manifestDigest },
        apk: {
          sha256: apkSha256,
          packagedAbis: ['x86_64'],
          matchedAbi: 'x86_64',
        },
      },
      install: {
        schemaVersion: BUILD_PROVENANCE_SCHEMA_VERSION,
        serial: 'emulator-5554',
        packageName: 'com.github.tah10n.pocketai',
        variant: 'release',
        abi: 'x86_64',
        buildProvenanceDigest: manifestDigest,
        apkSha256,
        installedApkSha256: apkSha256,
        packagedAbis: ['x86_64'],
        matchedAbi: 'x86_64',
        packagePath: '/data/app/fixture/base.apk',
        versionCode: '16',
        versionName: '1.6.0',
      },
    };
    const installedIdentity = {
      installed: true,
      packagePath: '/data/app/fixture/base.apk',
      apkSha256,
      versionCode: '16',
      versionName: '1.6.0',
      supportedAbis: ['x86_64', 'x86'],
    };
    const validation = {
      provenance,
      currentGit,
      currentBuildProvenance: { ...manifest, digest: manifestDigest },
      installedIdentity,
      serial: 'emulator-5554',
      packageName: 'com.github.tah10n.pocketai',
    };

    expect(() => validateQaProvenance(validation)).not.toThrow();
    expect(() => validateQaProvenance({
      ...validation,
      installedIdentity: { ...installedIdentity, apkSha256: 'c'.repeat(64) },
    })).toThrow(/currently installed/);
    expect(() => validateQaProvenance({
      ...validation,
      provenance: {
        ...provenance,
        install: { ...provenance.install, versionCode: '17' },
      },
      installedIdentity: { ...installedIdentity, versionCode: '17' },
    })).toThrow(/stale, tampered, or incomplete/);
    expect(() => validateQaProvenance({
      ...validation,
      currentGit: { ...currentGit, dirtyDigest: 'new-dirty-digest' },
    })).toThrow(/current source/);
    expect(() => validateQaProvenance({
      ...validation,
      currentBuildProvenance: { ...manifest, digest: 'stale-input-digest' },
    })).toThrow(/stale, tampered, or incomplete/);
    expect(() => validateQaProvenance({
      ...validation,
      provenance: {
        ...provenance,
        build: {
          ...provenance.build,
          provenance: {
            ...provenance.build.provenance,
            entries: [],
          },
        },
      },
    })).toThrow(/tampered/);
    expect(() => validateQaProvenance({
      ...validation,
      provenance: {
        ...provenance,
        build: { ...provenance.build, variant: 'debug' },
      },
    })).toThrow(/stale, tampered, or incomplete/);
    expect(() => validateQaProvenance({
      ...validation,
      provenance: {
        ...provenance,
        build: {
          ...provenance.build,
          provenance: {
            ...provenance.build.provenance,
            embeddedBundle: false,
          },
        },
      },
    })).toThrow(/stale, tampered, or incomplete/);
    expect(() => validateQaProvenance({
      ...validation,
      provenance: {
        ...provenance,
        build: {
          ...provenance.build,
          apk: {
            ...provenance.build.apk,
            packagedAbis: ['arm64-v8a', 'x86_64'],
          },
        },
        install: {
          ...provenance.install,
          packagedAbis: ['arm64-v8a', 'x86_64'],
        },
      },
    })).toThrow(/package and select exactly requested ABI/);

    const universalManifest = { ...manifest, abi: 'universal' };
    const universalDigest = hashCanonicalJson(universalManifest);
    const universalProvenance = {
      ...provenance,
      abi: 'universal',
      build: {
        ...provenance.build,
        abi: 'universal',
        provenanceDigest: universalDigest,
        provenance: { ...universalManifest, digest: universalDigest },
        apk: {
          ...provenance.build.apk,
          packagedAbis: ['arm64-v8a', 'x86_64'],
          matchedAbi: 'x86_64',
        },
      },
      install: {
        ...provenance.install,
        abi: 'universal',
        buildProvenanceDigest: universalDigest,
        packagedAbis: ['arm64-v8a', 'x86_64'],
        matchedAbi: 'x86_64',
      },
    };
    expect(() => validateQaProvenance({
      ...validation,
      provenance: {
        ...universalProvenance,
        build: {
          ...universalProvenance.build,
          apk: {
            ...universalProvenance.build.apk,
            packagedAbis: ['x86_64'],
          },
        },
        install: {
          ...universalProvenance.install,
          packagedAbis: ['x86_64'],
        },
      },
      currentBuildProvenance: { ...universalManifest, digest: universalDigest },
    })).toThrow(/canonical Android ABI set/);
    expect(() => validateQaProvenance({
      ...validation,
      provenance: universalProvenance,
      currentBuildProvenance: { ...universalManifest, digest: universalDigest },
    })).not.toThrow();
  });

  it('resolves Android package UIDs across platform package metadata formats', () => {
    const packageName = 'com.github.tah10n.pocketai';
    const legacyCapture = jest.fn((command, args) => {
      if (args.includes('get-current-user')) {
        return '0\n';
      }
      if (args.includes('list')) {
        return '';
      }
      return `Package [${packageName}]\n  userId=10234\n  User 0: installed=true\n`;
    });

    expect(resolveAndroidPackageUid(
      'adb',
      'device-1',
      packageName,
      { runCapture: legacyCapture }
    )).toBe('10234');
    expect(legacyCapture).toHaveBeenCalledTimes(3);

    const vendorCapture = jest.fn((command, args) => (
      args.includes('get-current-user')
        ? '0\n'
        : `package:${packageName} uid:10338\n`
    ));
    expect(resolveAndroidPackageUid(
      'adb',
      'device-1',
      packageName,
      { runCapture: vendorCapture }
    )).toBe('10338');
    expect(vendorCapture).toHaveBeenNthCalledWith(
      2,
      'adb',
      [
        '-s',
        'device-1',
        'shell',
        'cmd',
        'package',
        'list',
        'packages',
        '--user',
        '0',
        '-U',
        packageName,
      ]
    );
  });

  it('resolves the current work-profile UID and ignores a stale user-0 notification block', () => {
    const packageName = 'com.github.tah10n.pocketai.qa';
    const capture = jest.fn((command, args) => {
      if (args.includes('get-current-user')) {
        return '10\n';
      }
      if (args.includes('list')) {
        return `package:${packageName} uid:1010338\n`;
      }
      throw new Error('dumpsys fallback should not be needed');
    });
    const currentUid = resolveAndroidPackageUid('adb', 'device-1', packageName, {
      runCapture: capture,
    });
    const dumpsys = [
      `  AppSettings: ${packageName} (10338)`,
      "    NotificationChannel{mId='RN_BACKGROUND_ACTIONS_CHANNEL', mName=Generating response..., mImportance=0, mOriginalImp=2}",
      `  AppSettings: ${packageName} (1010338)`,
      "    NotificationChannel{mId='RN_BACKGROUND_ACTIONS_CHANNEL', mName=Generating response..., mImportance=2, mOriginalImp=2}",
    ].join('\n');

    expect(currentUid).toBe('1010338');
    expect(parseAndroidNotificationChannelEnabled(
      dumpsys,
      packageName,
      currentUid,
      'RN_BACKGROUND_ACTIONS_CHANNEL',
    )).toBe(true);
    expect(capture).toHaveBeenNthCalledWith(
      2,
      'adb',
      ['-s', 'device-1', 'shell', 'cmd', 'package', 'list', 'packages', '--user', '10', '-U', packageName]
    );
  });

  it('fails closed when the package UID fallback is mismatched or ambiguous', () => {
    const packageName = 'com.github.tah10n.pocketai';
    const resolveWithPackageList = (packageList) => resolveAndroidPackageUid(
      'adb',
      'device-1',
      packageName,
      {
        runCapture: jest.fn((command, args) => (
          args.includes('get-current-user')
            ? '0\n'
            : args.includes('dumpsys')
              ? `Package [${packageName}]\n  appId=10338\n  User 0: installed=false\n`
              : packageList
        )),
      }
    );

    expect(() => resolveWithPackageList(
      'package:com.github.tah10n.pocketai.preview uid:10338\n'
    )).toThrow(/no unambiguous exact-package UID/);
    expect(() => resolveWithPackageList(
      `package:${packageName} uid:10338\npackage:${packageName} uid:20338\n`
    )).toThrow(/no unambiguous exact-package UID/);
  });

  it('streams app UID logs and a server-filtered exact system ANR interval into private owned files', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-logcat-'));
    const children = [4101, 4102].map((pid) => {
      const child = new EventEmitter();
      child.pid = pid;
      child.kill = jest.fn(() => {
        setImmediate(() => child.emit('close', null, 'SIGTERM'));
        return true;
      });
      return child;
    });
    const spawn = jest.fn(() => {
      const child = children[spawn.mock.calls.length - 1];
      setImmediate(() => child.emit('spawn'));
      return child;
    });
    const runCapture = jest.fn((command, args) => (
      args.includes('dumpsys')
        ? 'Package [com.github.tah10n.pocketai]\n  userId=10234\n'
        : '1784700000.123\n'
    ));

    try {
      const collector = await startAndroidLogcatCollector({
        adbPath: 'adb',
        serial: 'device-1',
        packageName: 'com.github.tah10n.pocketai',
        stem: 'branch-step',
      }, {
        privateRoot: tempDir,
        packageUid: '10234',
        runCapture,
        spawn,
        captureOwnership: () => null,
      });
      fs.appendFileSync(
        collector.rawLogPath,
        'complete app interval\n',
      );
      fs.appendFileSync(
        collector.systemRawLogPath,
        '--------- beginning of system\n07-22 12:00:00.000  1000  1000 E ActivityManager: ANR in com.github.tah10n.pocketai\n',
      );

      expect(spawn).toHaveBeenNthCalledWith(
        1,
        'adb',
        [
          '-s',
          'device-1',
          'logcat',
          '-b',
          'all',
          '--uid=10234',
          '-T',
          '1784700000.123',
          '-v',
          'threadtime',
        ],
        expect.objectContaining({
          stdio: ['ignore', expect.any(Number), expect.any(Number)],
          windowsHide: true,
        })
      );
      expect(spawn).toHaveBeenNthCalledWith(
        2,
        'adb',
        [
          '-s',
          'device-1',
          'logcat',
          '-b',
          'all',
          '--uid=1000',
          '-T',
          '1784700000.123',
          '-v',
          'threadtime',
          '--regex',
          'ANR in com\\.github\\.tah10n\\.pocketai',
          'ActivityManager:V',
          '*:S',
        ],
        expect.objectContaining({
          stdio: ['ignore', expect.any(Number), expect.any(Number)],
          windowsHide: true,
        })
      );
      expect(spawn.mock.calls[0][1]).not.toContain('-d');
      expect(spawn.mock.calls[0][1]).not.toContain('-c');
      expect(() => readAndroidLogcatCollector(collector)).toThrow(/not stopped cleanly/);
      expect(readAndroidLogcatCollector(collector, { requireStopped: false }))
        .toContain('complete app interval');
      expect(scanFatalAndroidLogs(readAndroidLogcatCollector(
        collector,
        { requireStopped: false },
      ))).toEqual([expect.stringContaining('ANR')]);

      fs.appendFileSync(
        collector.systemRawLogPath,
        '07-22 12:00:01.000  1000  1000 I ActivityManager: unrelated system event\n',
      );
      expect(() => readAndroidLogcatCollector(collector, { requireStopped: false }))
        .toThrow(/unrelated output/);
      fs.writeFileSync(
        collector.systemRawLogPath,
        '07-22 12:00:00.000  1000  1000 E ActivityManager: ANR in com.github.tah10n.pocketai\n',
      );
      expect(() => readAndroidLogcatCollector(collector, {
        requireStopped: false,
        maxBytes: 1,
      })).toThrow(/safety limit/);

      await stopAndroidLogcatCollector(collector);
      expect(readAndroidLogcatCollector(collector)).toContain('complete app interval');
      expect(children.every((child) => child.kill.mock.calls.length === 1)).toBe(true);
      cleanupAndroidLogcatCollector(collector);
      expect(fs.existsSync(collector.rawLogPath)).toBe(false);
      expect(fs.existsSync(collector.systemRawLogPath)).toBe(false);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('accepts a concurrent owned collector close when signal delivery reports false', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-logcat-close-race-'));
    const children = [4151, 4152].map((pid) => {
      const child = new EventEmitter();
      child.pid = pid;
      child.kill = jest.fn(() => {
        setImmediate(() => child.emit('close', 0, null));
        return false;
      });
      return child;
    });
    const spawn = jest.fn(() => {
      const child = children[spawn.mock.calls.length - 1];
      setImmediate(() => child.emit('spawn'));
      return child;
    });
    const runCapture = jest.fn((command, args) => (
      args.includes('dumpsys')
        ? 'Package [com.github.tah10n.pocketai]\n  userId=10234\n'
        : '1784700000.123\n'
    ));

    try {
      const collector = await startAndroidLogcatCollector({
        adbPath: 'adb',
        serial: 'device-1',
        packageName: 'com.github.tah10n.pocketai',
        stem: 'close-race',
      }, {
        privateRoot: tempDir,
        packageUid: '10234',
        runCapture,
        spawn,
        captureOwnership: () => null,
      });
      fs.appendFileSync(collector.rawLogPath, 'complete raced interval\n');

      await expect(stopAndroidLogcatCollector(collector)).resolves.toBeUndefined();
      expect(collector).toEqual(expect.objectContaining({
        closed: true,
        stopped: true,
      }));
      expect(children.every((child) => child.kill.mock.calls.length === 1)).toBe(true);
      expect(readAndroidLogcatCollector(collector)).toContain('complete raced interval');
      cleanupAndroidLogcatCollector(collector);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('fails closed when the owned collector exits before the scenario completes', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-logcat-exit-'));
    const children = [4201, 4202].map((pid) => {
      const child = new EventEmitter();
      child.pid = pid;
      child.kill = jest.fn(() => {
        setImmediate(() => child.emit('close', null, 'SIGTERM'));
        return true;
      });
      return child;
    });
    const spawn = jest.fn(() => {
      const child = children[spawn.mock.calls.length - 1];
      setImmediate(() => child.emit('spawn'));
      return child;
    });
    const runCapture = jest.fn((command, args) => (
      args.includes('dumpsys') ? 'userId=10234' : '1784700000.123'
    ));

    try {
      const collector = await startAndroidLogcatCollector({
        adbPath: 'adb',
        serial: 'device-1',
        packageName: 'com.github.tah10n.pocketai',
        stem: 'unexpected-exit',
      }, {
        privateRoot: tempDir,
        packageUid: '10234',
        runCapture,
        spawn,
        captureOwnership: () => null,
      });
      children[0].emit('close', 1, null);

      expect(() => readAndroidLogcatCollector(collector, { requireStopped: false }))
        .toThrow(/exited before the step completed/);
      await expect(stopAndroidLogcatCollector(collector))
        .rejects.toThrow(/exited before the step completed/);
      expect(children[1].kill).toHaveBeenCalledTimes(1);
      cleanupAndroidLogcatCollector(collector);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('fails closed on collector spawn errors and owned-stop timeouts', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-logcat-failure-'));
    const runCapture = jest.fn((command, args) => (
      args.includes('dumpsys') ? 'userId=10234' : '1784700000.123'
    ));
    const spawnFailures = [4301, 4302].map((pid, index) => {
      const child = new EventEmitter();
      child.pid = pid;
      child.kill = jest.fn(() => {
        setImmediate(() => child.emit('close', -1, null));
        return true;
      });
      child.failStart = index === 1;
      return child;
    });

    try {
      const onCollectorCreated = jest.fn();
      const failingSpawn = jest.fn(() => {
        const child = spawnFailures[failingSpawn.mock.calls.length - 1];
        setImmediate(() => child.emit(child.failStart ? 'error' : 'spawn', new Error('spawn denied')));
        return child;
      });
      await expect(startAndroidLogcatCollector({
        adbPath: 'adb',
        serial: 'device-1',
        packageName: 'com.github.tah10n.pocketai',
        stem: 'spawn-error',
      }, {
        privateRoot: tempDir,
        packageUid: '10234',
        runCapture,
        spawn: failingSpawn,
        captureOwnership: () => null,
        onCollectorCreated,
      })).rejects.toThrow(/spawn denied/);
      expect(onCollectorCreated).toHaveBeenLastCalledWith(null);

      const stuckChildren = [4242, 4243].map((pid) => {
        const child = new EventEmitter();
        child.pid = pid;
        child.kill = jest.fn(() => true);
        return child;
      });
      const stuckSpawn = jest.fn(() => {
        const child = stuckChildren[stuckSpawn.mock.calls.length - 1];
        setImmediate(() => child.emit('spawn'));
        return child;
      });
      const stopOwnedProcessTree = jest.fn(() => true);
      const collector = await startAndroidLogcatCollector({
        adbPath: 'adb',
        serial: 'device-1',
        packageName: 'com.github.tah10n.pocketai',
        stem: 'stop-timeout',
      }, {
        privateRoot: tempDir,
        packageUid: '10234',
        runCapture,
        spawn: stuckSpawn,
        captureOwnership: (pid) => ({
          processIdentity: { startMarker: `owned-logcat-process-${pid}` },
          processTreeIdentities: [{
            pid,
            parentPid: null,
            startMarker: `owned-logcat-process-${pid}`,
            depth: 0,
          }],
          ownershipBoundary: 'test-owned-boundary',
        }),
        stopOwnedProcessTreeByPid: stopOwnedProcessTree,
      });
      await expect(stopAndroidLogcatCollector(collector, {
        stopTimeoutMs: 1,
        forceStopTimeoutMs: 1,
      })).rejects.toThrow(/Timed out/);
      expect(stuckChildren.every((child) => child.kill.mock.calls.length === 2)).toBe(true);
      expect(stopOwnedProcessTree).toHaveBeenCalledWith(4242, expect.objectContaining({
        expectedIdentity: { startMarker: 'owned-logcat-process-4242' },
        ownershipBoundary: 'test-owned-boundary',
      }));
      expect(stopOwnedProcessTree).toHaveBeenCalledWith(4243, expect.objectContaining({
        expectedIdentity: { startMarker: 'owned-logcat-process-4243' },
        ownershipBoundary: 'test-owned-boundary',
      }));
      cleanupAndroidLogcatCollector(collector);
      expect(fs.existsSync(collector.rawLogPath)).toBe(false);
      expect(fs.existsSync(collector.systemRawLogPath)).toBe(false);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('retains a failed-start collector until a later authenticated cleanup retry succeeds', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-logcat-start-retain-'));
    const children = [4401, 4402].map((pid, index) => {
      const child = new EventEmitter();
      child.pid = pid;
      child.kill = jest.fn(() => true);
      child.failStart = index === 1;
      return child;
    });
    const spawn = jest.fn(() => {
      const child = children[spawn.mock.calls.length - 1];
      setImmediate(() => child.emit(child.failStart ? 'error' : 'spawn', new Error('system collector failed')));
      return child;
    });
    const runCapture = jest.fn((command, args) => (
      args.includes('dumpsys') ? 'userId=10234' : '1784700000.123'
    ));
    let allowOwnedCleanup = false;
    const stopOwnedProcessTreeByPid = jest.fn(() => allowOwnedCleanup);
    const onCollectorCreated = jest.fn();

    try {
      await expect(startAndroidLogcatCollector({
        adbPath: 'adb',
        serial: 'device-1',
        packageName: 'com.github.tah10n.pocketai',
        stem: 'failed-start-retained',
      }, {
        privateRoot: tempDir,
        packageUid: '10234',
        runCapture,
        spawn,
        forceStopTimeoutMs: 1,
        captureOwnership: (pid) => ({
          processIdentity: { startMarker: `retained-${pid}` },
          processTreeIdentities: [{
            pid,
            parentPid: null,
            startMarker: `retained-${pid}`,
            depth: 0,
          }],
          ownershipBoundary: 'retained-test-boundary',
        }),
        stopOwnedProcessTreeByPid,
        onCollectorCreated,
      })).rejects.toThrow(/remain retained for a later authenticated cleanup retry/);

      const retainedCollector = onCollectorCreated.mock.calls[0][0];
      expect(retainedCollector).toEqual(expect.objectContaining({
        started: false,
        closed: false,
      }));
      expect(onCollectorCreated).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(retainedCollector.rawLogPath)).toBe(true);
      expect(fs.existsSync(retainedCollector.systemRawLogPath)).toBe(true);
      expect(() => cleanupAndroidLogcatCollector(retainedCollector))
        .toThrow(/collector may still be running/);
      expect(fs.existsSync(retainedCollector.rawLogPath)).toBe(true);

      allowOwnedCleanup = true;
      cleanupAndroidLogcatCollector(retainedCollector);
      expect(fs.existsSync(retainedCollector.rawLogPath)).toBe(false);
      expect(fs.existsSync(retainedCollector.systemRawLogPath)).toBe(false);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });
});

describe('android-scenarios language restore', () => {
  function createRestoreContext() {
    return {
      serial: 'emulator-5554',
      tapAnyText: jest.fn().mockResolvedValue(undefined),
      tapBottomTab: jest.fn().mockResolvedValue(undefined),
      expectAnyText: jest.fn().mockResolvedValue(undefined),
    };
  }

  it('returns home without toggling when the original language is already restored', async () => {
    const ctx = createRestoreContext();

    await restoreLanguageAfterScenario(ctx, ['Original'], ['Alternate'], ['Restored Home'], {
      findAnyNodeNow: jest.fn().mockResolvedValue({ label: 'Original' }),
      goToSettings: jest.fn().mockResolvedValue(undefined),
      resolveAdbPath: () => 'adb',
      scrollToAnyText: jest.fn().mockResolvedValue(undefined),
    });

    expect(ctx.tapAnyText).not.toHaveBeenCalled();
    expect(ctx.tapBottomTab).toHaveBeenCalledWith(expect.arrayContaining(['Home']));
    expect(ctx.expectAnyText).toHaveBeenCalledWith(['Restored Home'], { timeoutMs: 10_000 });
  });

  it('toggles back before returning home when the alternate language is still active', async () => {
    const ctx = createRestoreContext();

    await restoreLanguageAfterScenario(ctx, ['Original'], ['Alternate'], ['Restored Home'], {
      findAnyNodeNow: jest.fn().mockResolvedValue(null),
      goToSettings: jest.fn().mockResolvedValue(undefined),
      resolveAdbPath: () => 'adb',
      scrollToAnyText: jest.fn().mockResolvedValue(undefined),
    });

    expect(ctx.tapAnyText).toHaveBeenCalledWith(['Alternate'], { afterTapDelayMs: 1_200 });
    expect(ctx.expectAnyText).toHaveBeenCalledWith(['Original'], { timeoutMs: 10_000 });
    expect(ctx.tapBottomTab).toHaveBeenCalledWith(expect.arrayContaining(['Home']));
    expect(ctx.expectAnyText).toHaveBeenCalledWith(['Restored Home'], { timeoutMs: 10_000 });
  });
});

describe('android-scenarios skip signaling', () => {
  it('uses a dedicated skip error for non-verifiable optional scenarios', () => {
    const error = new ScenarioSkipError('skip this');

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('skip this');
  });

  it('parses fail-on-skip for opt-in verification runs', () => {
    expect(parseCliOptions(['--pack', 'attachments', '--fail-on-skip'])).toEqual(
      expect.objectContaining({
        pack: 'attachments',
        failOnSkip: true,
      })
    );
  });

  it('parses preserve-running-app for prepared state scenarios', () => {
    expect(parseCliOptions(['--pack', 'attachments-prepared', '--preserve-running-app', '--fail-on-skip'])).toEqual(
      expect.objectContaining({
        pack: 'attachments-prepared',
        preserveRunningApp: true,
        failOnSkip: true,
      })
    );
  });

  it('does not append a runner failure for skips already recorded as failed scenarios', () => {
    expect(shouldAppendRunnerFailure(new ScenarioSkipFailureError('already recorded'))).toBe(false);
    expect(shouldAppendRunnerFailure(
      markScenarioFailureRecorded(new Error('scenario evidence already recorded'))
    )).toBe(false);
    expect(shouldAppendRunnerFailure(new Error('real runner failure'))).toBe(true);
  });

  it('parses and forwards an explicit release APK variant for current-head packs', () => {
    const options = parseCliOptions(['--pack', 'branch-regeneration', '--apk-variant', 'Release']);
    expect(options).toEqual(expect.objectContaining({ apkVariant: 'release' }));
    expect(buildSmokeLaunchArgs({
      ...options,
      bootstrapScreenshot: false,
    }, 'emulator-5554')).toEqual(expect.arrayContaining([
      '--apk-variant',
      'release',
    ]));
    expect(() => parseCliOptions(['--apk-variant', 'profile'])).toThrow(/Unsupported Android APK variant/);
  });
});

describe('android-scenarios atomic report replacement', () => {
  let dir;
  let destination;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-atomic-report-'));
    destination = path.join(dir, 'latest-report.json');
    fs.writeFileSync(destination, 'old');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('retries the same rename when the last report is briefly locked on Windows', () => {
    const pause = jest.fn();
    const rename = jest.fn()
      .mockImplementationOnce(() => { throw Object.assign(new Error('busy'), { code: 'EPERM' }); })
      .mockImplementationOnce((source, target) => {
        expect(fs.readFileSync(target, 'utf8')).toBe('old');
        fs.renameSync(source, target);
      });
    writeScenarioReportAtomically(destination, 'new', { platform: 'win32', rename, pause });
    expect(rename.mock.calls[0]).toEqual(rename.mock.calls[1]);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(dir)).toEqual(['latest-report.json']);
    expect(fs.readFileSync(destination, 'utf8')).toBe('new');
  });

  it.each([
    ['win32', 'EBUSY', 5],
    ['win32', 'EACCES', 5],
    ['win32', 'ENOENT', 0],
    ['linux', 'EPERM', 0],
  ])('keeps the previous report after %s %s and removes only its own temp file', (platform, code, retries) => {
    const error = Object.assign(new Error('rename failed'), { code });
    const rename = jest.fn(() => { throw error; });
    const pause = jest.fn();
    fs.writeFileSync(path.join(dir, 'unrelated.tmp'), 'keep');
    expect(() => writeScenarioReportAtomically(destination, 'new', { platform, rename, pause })).toThrow(error);
    expect(rename).toHaveBeenCalledTimes(retries + 1);
    expect(pause).toHaveBeenCalledTimes(retries);
    expect(fs.readdirSync(dir).sort()).toEqual(['latest-report.json', 'unrelated.tmp']);
    expect(fs.readFileSync(destination, 'utf8')).toBe('old');
  });
});

describe('android-scenarios report path serialization', () => {
  it('stores artifact paths as relative report paths for all result outcomes', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-report-paths-'));
    const projectRoot = path.join(tempDir, 'project');
    const artifactsRoot = path.join(projectRoot, 'artifacts', 'android-scenarios');
    const deepDiagnostic = {};
    let deepCursor = deepDiagnostic;
    for (let depth = 0; depth < 12; depth += 1) {
      deepCursor.next = {};
      deepCursor = deepCursor.next;
    }
    deepCursor.secret = 'must-not-survive-depth-bound';
    const results = [
      {
        id: 'home-smoke',
        status: 'passed',
        screenshotPath: path.join(artifactsRoot, 'home-smoke.png'),
        rawLogPath: path.join(projectRoot, 'node_modules', '.cache', 'private.raw.log'),
        rawLogPaths: [path.join(projectRoot, 'node_modules', '.cache', 'private.raw.log')],
        systemRawLogPath: path.join(projectRoot, 'node_modules', '.cache', 'private.system.raw.log'),
        logcatCollector: { privateLogcatPath: path.join(tempDir, 'secret.raw.log') },
        checkpoints: [{
          screenshotPath: path.join(artifactsRoot, 'branch-regeneration', 'checkpoint.png'),
          uiDumpPath: path.join(artifactsRoot, 'branch-regeneration', 'checkpoint.xml'),
          logcatPath: path.join(artifactsRoot, 'branch-regeneration', 'checkpoint-logcat.txt'),
        }],
      },
      {
        id: 'bottom-tabs',
        status: 'failed',
        screenshotPath: path.join(artifactsRoot, 'bottom-tabs-failed.png'),
      },
      {
        id: 'chat-attachment-text-only-fallback',
        status: 'failed',
        screenshotPath: path.join(artifactsRoot, 'chat-attachment-text-only-fallback-skipped.png'),
        skipReason: 'prepared image draft missing',
      },
      {
        id: 'runner-failure',
        status: 'failed',
        screenshotPath: path.join(artifactsRoot, 'run-failed.png'),
        uiDumpPath: path.join(artifactsRoot, 'run-failed.xml'),
        logcatPath: path.join(artifactsRoot, 'run-failed-logcat.txt'),
        error: [
          'prompt: confidential report prompt words',
          'Authorization: Basic dXNlcjpwYXNzd29yZA==',
        ].join('\n'),
        details: [{ captureError: `secret=alpha beta gamma\npath=${path.join(tempDir, 'private', 'file.bin')}` }],
        deepDiagnostic,
        repeatedDiagnostics: Array.from({ length: 150 }, (_value, index) => `reason-${index}`),
        oversized: 'x'.repeat(4_096),
      },
      {
        id: 'project-root-artifact',
        status: 'failed',
        screenshotPath: path.join(projectRoot, 'artifacts', 'other-captures', 'capture.png'),
      },
      {
        id: 'outside-root-artifact',
        status: 'failed',
        screenshotPath: path.join(tempDir, 'outside-project', 'private-capture.png'),
      },
    ];

    try {
      const serializedResults = serializeReportResults(results, { artifactsRoot, projectRoot });

      expect(serializedResults).toEqual([
        expect.objectContaining({
          screenshotPath: 'home-smoke.png',
          checkpoints: [expect.objectContaining({
            screenshotPath: 'branch-regeneration/checkpoint.png',
            uiDumpPath: 'branch-regeneration/checkpoint.xml',
            logcatPath: 'branch-regeneration/checkpoint-logcat.txt',
          })],
        }),
        expect.objectContaining({ screenshotPath: 'bottom-tabs-failed.png' }),
        expect.objectContaining({
          screenshotPath: 'chat-attachment-text-only-fallback-skipped.png',
          skipReason: 'prepared image draft missing',
        }),
        expect.objectContaining({
          screenshotPath: 'run-failed.png',
          uiDumpPath: 'run-failed.xml',
          logcatPath: 'run-failed-logcat.txt',
        }),
        expect.objectContaining({ screenshotPath: 'artifacts/other-captures/capture.png' }),
        expect.objectContaining({ screenshotPath: '<external-artifact>' }),
      ]);
      expect(serializedResults[0]).not.toHaveProperty('rawLogPath');
      expect(serializedResults[0]).not.toHaveProperty('rawLogPaths');
      expect(serializedResults[0]).not.toHaveProperty('systemRawLogPath');
      expect(serializedResults[0]).not.toHaveProperty('logcatCollector');
      expect(JSON.stringify(serializedResults)).not.toContain('private.raw.log');
      expect(JSON.stringify(serializedResults)).not.toContain('secret.raw.log');
      expect(JSON.stringify(serializedResults)).not.toContain('confidential report prompt words');
      expect(JSON.stringify(serializedResults)).not.toContain('dXNlcjpwYXNzd29yZA');
      expect(JSON.stringify(serializedResults)).not.toContain('alpha beta gamma');
      expect(JSON.stringify(serializedResults)).not.toContain(tempDir);
      expect(serializedResults[3].details[0].captureError).toContain('<redacted>');
      expect(JSON.stringify(serializedResults[3].deepDiagnostic)).toContain('<max-depth>');
      expect(JSON.stringify(serializedResults[3].deepDiagnostic)).not.toContain('must-not-survive-depth-bound');
      expect(serializedResults[3].repeatedDiagnostics).toHaveLength(100);
      expect(serializedResults[3].oversized).toContain('<truncated:');

      for (const result of serializedResults) {
        for (const field of ['screenshotPath', 'uiDumpPath', 'logcatPath']) {
          if (result[field]) {
            expect(path.isAbsolute(result[field])).toBe(false);
            expect(result[field]).not.toContain(tempDir);
          }
        }
      }

      expect(results[0].screenshotPath).toBe(path.join(artifactsRoot, 'home-smoke.png'));
      expect(results[0].checkpoints[0].uiDumpPath).toBe(
        path.join(artifactsRoot, 'branch-regeneration', 'checkpoint.xml')
      );
      expect(results[3].uiDumpPath).toBe(path.join(artifactsRoot, 'run-failed.xml'));
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('normalizes already-relative report paths', () => {
    expect(
      serializeReportResults([
        {
          id: 'relative-path',
          status: 'passed',
          screenshotPath: 'nested\\capture.png',
        },
      ])[0].screenshotPath
    ).toBe('nested/capture.png');
  });
});


describe('Glass Settings navigation and failure evidence regression', () => {
  const settingsSnapshot = (targetBounds, markerY = 500, extraNodes = '') => parseUiSnapshot(`
    <hierarchy>
      <node bounds="[0,0][720,1600]" />
      <node resource-id="bottom-tab-settings" selected="true" bounds="[540,1450][720,1560]" />
      <node resource-id="settings-screen-content" bounds="[0,100][720,1450]" />
      <node resource-id="settings-header" bounds="[0,40][720,180]" />
      <node resource-id="progress-row" bounds="[30,${markerY}][690,${markerY + 80}]" />
      ${extraNodes}
      ${targetBounds ? `<node resource-id="settings-visual-style-container" bounds="${targetBounds}" />` : ''}
    </hierarchy>
  `);

  it('searches above a retained Settings position beyond three progressing downward swipes', async () => {
    let position = 0;
    const ctx = {
      serial: 'test-only',
      swipeDown: jest.fn(async () => { position += 1; }),
      swipeUp: jest.fn(async () => {}),
    };
    const createSnapshot = jest.fn(() => settingsSnapshot(
      position >= 4 ? '[30,400][690,700]' : null,
      400 + position * 50,
    ));
    await expect(scrollToResourceId(ctx, 'settings-visual-style-container', {
      adbPath: 'unused', createSnapshot,
    })).resolves.toEqual(expect.objectContaining({ resourceId: 'settings-visual-style-container' }));
    expect(ctx.swipeDown).toHaveBeenCalledTimes(4);
    expect(ctx.swipeUp).not.toHaveBeenCalled();
    expect(ctx.swipeDown.mock.calls[0][0].snapshot).toEqual(settingsSnapshot(null, 400));
  });

  it('moves a known target above the bottom overlay without first swiping the wrong direction', async () => {
    const covered = settingsSnapshot('[30,1350][690,1550]');
    const clear = settingsSnapshot('[30,500][690,800]');
    const ctx = { serial: 'test-only', swipeDown: jest.fn(), swipeUp: jest.fn() };
    await scrollToResourceId(ctx, 'settings-visual-style-container', {
      adbPath: 'unused', createSnapshot: jest.fn().mockReturnValueOnce(covered).mockReturnValue(clear),
    });
    expect(ctx.swipeDown).not.toHaveBeenCalled();
    expect(ctx.swipeUp).toHaveBeenCalledWith(expect.objectContaining({ snapshot: covered }));
    const gesture = resolveScenarioVerticalSwipeGesture(covered, 'up');
    expect(gesture.startX).toBe(360);
    expect(gesture.startY).toBeLessThan(1376);
    expect(gesture.endY).toBeGreaterThan(180);
  });

  it('stops a stationary Settings search and preserves its last snapshot without another adb dump', async () => {
    const snapshot = settingsSnapshot(null);
    const ctx = { serial: 'test-only', swipeDown: jest.fn(), swipeUp: jest.fn() };
    const createSnapshot = jest.fn(() => snapshot);
    let failure;
    try {
      await scrollToResourceId(ctx, 'settings-visual-style-container', { adbPath: 'unused', createSnapshot });
    } catch (error) { failure = error; }
    expect(failure.message).toContain('settings-visual-style-container');
    expect(failure.uiSnapshot).toBe(snapshot);
    expect(ctx.swipeDown.mock.calls.length + ctx.swipeUp.mock.calls.length).toBeLessThanOrEqual(4);
    expect(createSnapshot.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it('keeps the thirteen-gesture cap even while every snapshot changes', async () => {
    let reads = 0;
    const ctx = { serial: 'test-only', swipeDown: jest.fn(), swipeUp: jest.fn() };
    await expect(scrollToResourceId(ctx, 'settings-visual-style-container', {
      adbPath: 'unused', createSnapshot: () => settingsSnapshot(null, 300 + reads++),
    })).rejects.toThrow('Bounded swipes: down=10, up=3');
    expect(ctx.swipeDown.mock.calls.length + ctx.swipeUp.mock.calls.length).toBe(13);
  });

  it('does not reset the elapsed search bound after a progressing gesture', async () => {
    let time = 0;
    const now = jest.spyOn(Date, 'now').mockImplementation(() => time);
    const ctx = {
      serial: 'test-only', swipeDown: jest.fn(async () => { time = 1001; }), swipeUp: jest.fn(),
    };
    try {
      await expect(scrollToResourceId(ctx, 'settings-visual-style-container', {
        timeoutMs: 1000, adbPath: 'unused', createSnapshot: () => settingsSnapshot(null, 400 + time),
      })).rejects.toThrow('Bounded swipes: down=1, up=0');
      expect(ctx.swipeDown).toHaveBeenCalledTimes(1);
      expect(ctx.swipeUp).not.toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });

  it('refuses a Settings swipe when the selected tab or destination is missing', () => {
    const wrongRoute = parseUiSnapshot('<hierarchy><node bounds="[0,0][720,1600]" /><node resource-id="settings-header" bounds="[0,40][720,180]" /></hierarchy>');
    expect(() => resolveScenarioVerticalSwipeGesture(wrongRoute, 'down')).toThrow(/Settings/);
  });

  it.each(['up', 'down'])('keeps both ends of a vertical Settings swipe %s off clickable cards', direction => {
    const snapshot = settingsSnapshot(null, 500, `
      <node resource-id="settings-speech" enabled="true" clickable="true" bounds="[48,220][672,410]" />
      <node resource-id="settings-search" enabled="true" clickable="true" bounds="[48,670][672,880]" />
      <node resource-id="settings-storage" enabled="true" clickable="true" bounds="[48,1090][672,1350]" />
    `);
    const { startX, endX, startY, endY } = resolveScenarioVerticalSwipeGesture(snapshot, direction);
    expect(startX).toBe(endX);
    expect(startX).toBeGreaterThan(0);
    expect(startX).toBeLessThan(720);
    expect(direction === 'up' ? startY - endY : endY - startY).toBeGreaterThan(0);
    for (const y of [startY, endY]) {
      expect(y).toBeGreaterThan(180);
      expect(y).toBeLessThan(1376);
      for (const { bounds } of snapshot.nodes.filter(node => node.enabled && node.clickable)) {
        expect(startX < bounds.left || startX > bounds.right || y < bounds.top || y > bounds.bottom).toBe(true);
      }
    }
  });

  it('refuses a Settings swipe when every endpoint would touch an enabled card', () => {
    const blocked = settingsSnapshot(null, 500,
      '<node resource-id="settings-speech" enabled="true" clickable="true" bounds="[0,180][720,1450]" />');
    expect(() => resolveScenarioVerticalSwipeGesture(blocked, 'down')).toThrow(/Settings/i);
  });

  it('does not tap a visible style control after leaving Settings', async () => {
    const settings = settingsSnapshot('[30,400][690,700]', 500,
      '<node resource-id="settings-theme-style-control" clickable="true" bounds="[40,440][680,640]" />');
    const wrongRoute = parseUiSnapshot(settings.xml.replace('selected="true"', 'selected="false"'));
    const top = settingsSnapshot(null);
    const createSnapshot = jest.fn().mockReturnValueOnce(top).mockReturnValue(wrongRoute);
    const tapBounds = jest.fn();
    const ctx = { serial: 'test-only', swipeUp: jest.fn(), swipeDown: jest.fn() };
    await expect(openThemeStyleSheet(ctx, {
      adbPath: 'unused', createSnapshot, tapBounds,
    })).rejects.toThrow(/Settings/);
    expect(ctx.swipeUp).toHaveBeenCalledTimes(1);
    expect(tapBounds).not.toHaveBeenCalled();
  });

  const themeOptions = (calls, primary, restoreFailure) => ({
    readSelectedThemeMode: async () => 'system',
    readSelectedThemeStyle: async () => 'default',
    selectThemeStyle: async () => {},
    selectThemeMode: async () => {},
    captureCoreSurfaceScreenshots: async () => { calls.push('body'); if (primary) throw primary; return { screenshotPath: 'done.png' }; },
    captureThemeFailureEvidence: () => { calls.push('failure-capture'); return { screenshotPath: 'before.png', uiDumpPath: 'before.xml' }; },
    restoreThemePreferences: async () => { calls.push('restore'); if (restoreFailure) throw restoreFailure; },
  });

  it('captures failure before restoring theme and prevents the outer handler from replacing it with Home', async () => {
    const calls = [];
    const primary = new Error('original locator failure');
    let caught;
    try { await runNativeGlassThemeMatrix({}, themeOptions(calls, primary)); } catch (error) { caught = error; }
    expect(calls).toEqual(['body', 'failure-capture', 'restore']);
    expect(caught).toBe(primary);
    const context = { captureScreenshot: jest.fn(() => 'home-after-restore.png') };
    expect(captureFailedScenarioEvidence({ scenario: { id: 'native-glass-theme-matrix' }, context, error: caught }))
      .toEqual(expect.objectContaining({ screenshotPath: 'before.png', uiDumpPath: 'before.xml' }));
    expect(context.captureScreenshot).not.toHaveBeenCalled();
  });

  it('retains the primary failure when both evidence capture and restoration fail', async () => {
    const calls = [];
    const primary = new Error('original locator failure');
    const cleanup = new Error('restore failed');
    const options = themeOptions(calls, primary, cleanup);
    options.captureThemeFailureEvidence = () => { calls.push('failure-capture'); throw new Error('capture failed'); };
    let caught;
    try { await runNativeGlassThemeMatrix({}, options); } catch (error) { caught = error; }
    expect(calls).toEqual(['body', 'failure-capture', 'restore']);
    expect(caught.message).toContain(primary.message);
    expect(caught.cause).toBe(primary);
    expect(caught.errors).toEqual([primary, cleanup]);
    expect(caught.themeFailureEvidence.evidenceCaptureError).toContain('capture failed');
  });

  it('links separate restoration diagnostics without replacing the first failing screen', async () => {
    const restoreEvidence = { failurePhase: 'restore-home', screenshotPath: 'during-restore.png' };
    const cleanup = Object.assign(new Error('restore failed'), { themeFailureEvidence: restoreEvidence });
    const options = themeOptions([], new Error('initial failure'), cleanup);
    await expect(runNativeGlassThemeMatrix({}, options)).rejects.toMatchObject({
      themeFailureEvidence: { screenshotPath: 'before.png', restoreEvidence },
    });
  });

  it('writes failure-time XML and bounds even if screenshot capture fails', () => {
    const snapshot = settingsSnapshot('[30,0][690,150]');
    const writeFileSync = jest.fn();
    const evidence = captureThemeFailureEvidence({
      serial: 'test-only', captureScreenshot: () => { throw new Error('screenshot unavailable'); },
    }, 'select-glass', snapshot, {
      mkdirSync: jest.fn(), writeFileSync, outputRoot: '/test-artifacts',
      createSnapshot: () => { throw new Error('must reuse exact failure snapshot'); },
    });
    expect(writeFileSync).toHaveBeenCalledWith(expect.stringContaining('before-restore.xml'), snapshot.xml);
    expect(evidence.failurePhase).toBe('select-glass');
    expect(evidence.failureBounds.header.bottom).toBe(180);
    expect(evidence.failureBounds.target.bottom).toBe(150);
    expect(evidence.evidenceCaptureError).toContain('screenshot unavailable');
  });

  it('restores theme after a successful full light/dark matrix without failure artifacts', async () => {
    const calls = [];
    const options = themeOptions(calls);
    await expect(runNativeGlassThemeMatrix({}, options)).resolves.toEqual({ screenshotPath: 'done.png' });
    expect(calls).toEqual(['body', 'body', 'restore']);
  });

  it('captures the first restoration failure before trying mode and Home and preserves both errors', async () => {
    const ctx = { serial: 'test-only' };
    const snapshot = settingsSnapshot(null);
    const styleError = Object.assign(new Error('style picker failed'), { uiSnapshot: snapshot });
    const modeError = new Error('mode picker failed');
    const evidence = { failurePhase: 'restore-style', screenshotPath: 'before-mode.png' };
    const calls = [];
    const options = themeOptions(calls);
    delete options.restoreThemePreferences;
    options.selectThemeStyle = async (context, style) => {
      calls.push([context, style]);
      if (style === 'default') throw styleError;
    };
    options.selectThemeMode = async (context, mode) => {
      calls.push([context, mode]);
      if (mode === 'system') throw modeError;
    };
    options.goToHome = async context => calls.push([context, 'home']);
    options.captureThemeFailureEvidence = jest.fn(() => { calls.push('evidence'); return evidence; });
    let caught;
    try { await runNativeGlassThemeMatrix(ctx, options); } catch (error) { caught = error; }
    expect(calls).toEqual([[ctx, 'glass'], [ctx, 'light'], 'body', [ctx, 'dark'], 'body',
      [ctx, 'default'], 'evidence', [ctx, 'system'], [ctx, 'home']]);
    expect(options.captureThemeFailureEvidence).toHaveBeenCalledWith(ctx, 'restore-style', snapshot);
    expect(caught).toBeInstanceOf(AggregateError);
    expect(caught.errors).toHaveLength(2);
    expect(caught.errors[0]).toBe(styleError);
    expect(caught.errors[1]).toBe(modeError);
    for (const part of ['restore-style', styleError.message, 'restore-mode', modeError.message]) {
      expect(caught.message).toContain(part);
    }
    expect(caught.themeFailureEvidence).toEqual(evidence);
  });
});
