const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  DOCUMENT_BENCHMARK_CASES,
  DOCUMENT_QA_FIXTURES,
  DOCUMENT_QA_PRIVACY,
  DOCUMENT_QA_SCENARIOS,
  DOCUMENT_QA_SUPPORTED_FILE_EXTENSIONS,
  resolveDocumentQaFixture,
  resolveDocumentQaStagedExtension,
  validateDocumentQaCorpus,
} = require('../../scripts/document-qa-fixtures');
const {
  DOCUMENT_BENCHMARK_SCENARIOS,
  DOCUMENT_EVIDENCE_POLICY,
  DOCUMENT_NATIVE_CONVERSION_DEADLINE_MS,
  DOCUMENT_RACE_POST_CANCEL_HORIZON_MS,
  DOCUMENT_SCENARIOS,
  assertDocumentSentinelsStayAbsent,
  buildDocumentFailureFields,
  buildScenarios,
  createDocumentUiSnapshot,
  describeDocumentScenarioConsoleError,
  dumpStreamingUiHierarchy,
  enterDocumentQaPickerDirectory,
  matchesPreparedDocumentTurn,
  parseUiSnapshot,
  parseCliOptions,
  readAndroidProcessRssBytes,
  resolveDocumentQaDeleteConfirmation,
  resolveDocumentQaDeleteTarget,
  resolveDocumentQaErrorConfirmation,
  resolveDocumentQaPickerSearchToken,
  restoreDocumentQaAppForCleanup,
  selectScenarios,
  serializeReportResults,
  stageDocumentQaFixtures,
  summarizePocketAnydocSessionQaLog,
} = require('../../scripts/android-scenarios');
const {
  HOST_RESPONSE_TIMEOUT_MS,
  NATIVE_CONVERSION_DEADLINE_MS,
  assertSentinelOnlyEvidence,
  buildBenchmarkPlan,
  normalizeHostLibraries,
  parseCli,
  readCurrentHeadOrNull,
  runHostBenchmark,
  runHostBenchmarkIteration,
  waitForHostResponse,
  writeJsonAtomic,
} = require('../../scripts/document-benchmark');

describe('synthetic document Android QA corpus', () => {
  it('provisions each platform toolchain before shared verification and native build', () => {
    const packageJson = JSON.parse(fs.readFileSync(
      path.join(__dirname, '..', '..', 'package.json'),
      'utf8',
    ));
    expect(packageJson.scripts['verify:documents:android']).toBe(
      'npm run anydoc:setup -- --platform=android && npm run verify:documents && npm run anydoc:build:android',
    );
    expect(packageJson.scripts['verify:documents:ios']).toBe(
      'npm run anydoc:setup -- --platform=ios && npm run verify:documents && npm run anydoc:build:ios',
    );
  });

  it('pins every routed fixture by byte length and SHA-256', () => {
    expect(validateDocumentQaCorpus()).toEqual({
      fixtureCount: 34,
      scenarioCount: 20,
      benchmarkCount: 14,
    });
    expect(DOCUMENT_QA_FIXTURES.every((fixture) => fixture.privacy === DOCUMENT_QA_PRIVACY)).toBe(true);
    expect(DOCUMENT_QA_FIXTURES.every((fixture) => {
      const resolved = resolveDocumentQaFixture(fixture.id);
      return fs.statSync(resolved.absolutePath).size === fixture.bytes;
    })).toBe(true);
  });

  it('covers the required formats, errors, lifecycle races, and four-document route', () => {
    const byId = new Map(DOCUMENT_QA_SCENARIOS.map((scenario) => [scenario.id, scenario]));
    expect([...byId.keys()]).toEqual([
      'document-direct-text-flow',
      'document-markdown-alias-send',
      'document-csv-send',
      'document-word-family-flow',
      'document-docx-send',
      'document-session-follow-up',
      'document-legacy-presentation-flow',
      'document-ooxml-presentation-flow',
      'document-pptx-send',
      'document-spreadsheet-family-flow',
      'document-xlsx-send',
      'document-epub-send',
      'document-pdf-send',
      'document-invalid-error',
      'document-encrypted-error',
      'document-resource-limit-error',
      'document-stop-during-parse',
      'document-thread-switch-race',
      'document-model-switch-race',
      'document-four-flow',
    ]);
    expect(byId.get('document-four-flow').fixtureIds).toHaveLength(4);
    const coveredExtensions = new Set(
      DOCUMENT_QA_SCENARIOS
        .filter((scenario) => scenario.kind === 'success')
        .flatMap((scenario) => scenario.fixtureIds)
        .map((fixtureId) => resolveDocumentQaStagedExtension(
          resolveDocumentQaFixture(fixtureId),
        ).slice(1)),
    );
    expect(coveredExtensions).toEqual(new Set(DOCUMENT_QA_SUPPORTED_FILE_EXTENSIONS));
    expect(resolveDocumentQaStagedExtension(resolveDocumentQaFixture('typical-pot'))).toBe('.pot');
    expect(resolveDocumentQaStagedExtension(resolveDocumentQaFixture('typical-pptm'))).toBe('.pptm');
    expect(resolveDocumentQaStagedExtension(resolveDocumentQaFixture('typical-markdown'))).toBe('.markdown');
    expect(new Set(DOCUMENT_QA_SCENARIOS.map((scenario) => scenario.kind))).toEqual(new Set([
      'success',
      'error',
      'session-follow-up',
      'stop-race',
      'thread-race',
      'model-race',
    ]));
  });
});

describe('document Android scenario packs', () => {
  const scenarios = buildScenarios();

  it('selects only sentinel-only current-head scenarios for the documents pack', () => {
    const selected = selectScenarios(scenarios, parseCliOptions(['--pack', 'documents']));
    expect(selected.map((scenario) => scenario.id)).toEqual(DOCUMENT_SCENARIOS);
    expect(selected.every((scenario) => (
      scenario.evidencePolicy === DOCUMENT_EVIDENCE_POLICY
      && scenario.requiresCurrentHeadProvenance === true
      && scenario.captureFullEvidence !== true
    ))).toBe(true);
  });

  it('keeps expensive document and benchmark packs out of default and broad all runs', () => {
    const defaultIds = selectScenarios(scenarios, parseCliOptions([]))
      .map((scenario) => scenario.id);
    const allIds = selectScenarios(scenarios, parseCliOptions(['--pack', 'all']))
      .map((scenario) => scenario.id);
    expect(defaultIds).not.toEqual(expect.arrayContaining(DOCUMENT_SCENARIOS));
    expect(defaultIds).not.toEqual(expect.arrayContaining(DOCUMENT_BENCHMARK_SCENARIOS));
    expect(allIds).not.toEqual(expect.arrayContaining(DOCUMENT_SCENARIOS));
    expect(allIds).not.toEqual(expect.arrayContaining(DOCUMENT_BENCHMARK_SCENARIOS));
  });

  it('lets a busy document dump finish and retries a failed automation connection with a fresh stream', () => {
    const xml = '<hierarchy><node resource-id="complete" /></hierarchy>';
    const spawnSync = jest.fn()
      .mockReturnValueOnce({ status: 1, stderr: 'java.lang.IllegalStateException: UiAutomation' })
      .mockReturnValueOnce({ status: 0, stdout: xml });
    const sleepSync = jest.fn();
    expect(dumpStreamingUiHierarchy('adb', 'device-1', { spawnSync, sleepSync })).toBe(xml);
    expect(spawnSync.mock.calls.map(([, args]) => args)).toEqual([
      ['-s', 'device-1', 'exec-out', 'uiautomator', 'dump', '/dev/tty'],
      ['-s', 'device-1', 'exec-out', 'uiautomator', 'dump', '/dev/tty'],
    ]);
    expect(spawnSync.mock.calls.map(([, , options]) => options.timeout)).toEqual([15_000, 15_000]);
    expect(sleepSync).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 0, stdout: '<hierarchy><node resource-id="stale" />' },
    { status: 0, stdout: 'ERROR: could not get idle state.' },
    { error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), stdout: '<hierarchy></hierarchy>' },
  ])('does not turn an unavailable document snapshot into a negative assertion %#', failure => {
    const spawnSync = jest.fn(() => failure);
    expect(() => dumpStreamingUiHierarchy('adb', 'device-1', { spawnSync, sleepSync: jest.fn() }))
      .toThrow(/Failed to dump Android UI hierarchy/);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it.each(['', '<node package="other" bounds="[0,0][100,100]" />',
    '<node package="com.github.tah10n.pocketai" bounds="[0,0][0,0]" />',
  ])('rejects a snapshot without a visible application surface %#', node => {
    expect(() => createDocumentUiSnapshot('adb', 'device-1', {
      dumpUiHierarchy: () => `<hierarchy>${node}</hierarchy>`,
    })).toThrow('Document QA could not observe the app.');
  });

  it('requires a fresh prepared generation, its own attachments and all sentinels in one snapshot', () => {
    const generation = 'chat-prepared-generation-user1-assistant1';
    const markers = [
      generation, 'chat-prepared-attachment-assistant1-document-file1',
      'chat-prepared-attachment-assistant1-document-file2',
      'chat-prepared-document-sentinel-orchid-742', 'chat-prepared-document-sentinel-zebra-end-991',
    ];
    const read = ids => parseUiSnapshot(`<hierarchy>
      <node package="com.github.tah10n.pocketai" bounds="[0,0][1080,2400]" />
      ${ids.map(id => `<node package="com.github.tah10n.pocketai" resource-id="${id}" bounds="[0,0][1,1]" />`).join('')}
    </hierarchy>`);
    const expected = {
      previousGenerationIds: new Set(['chat-prepared-generation-old-older']),
      attachmentCount: 2, sentinelIds: ['orchid-742', 'zebra-end-991'],
    };
    expect(matchesPreparedDocumentTurn(read(markers), expected)).toBe(true);
    expect(matchesPreparedDocumentTurn(read(markers.slice(0, -1)), expected)).toBe(false);
    expect(matchesPreparedDocumentTurn(read(markers.filter((_, i) => i !== 3)), expected)).toBe(false);
    expect(matchesPreparedDocumentTurn(read(markers.map(id => id.replace('assistant1-document-file2', 'other-document-file2'))), expected)).toBe(false);
    expect(matchesPreparedDocumentTurn(read(markers.map(id => id.replace('file2', 'file1'))), expected)).toBe(false);
    expect(matchesPreparedDocumentTurn(read([...markers, 'chat-prepared-generation-user2-assistant2']), expected)).toBe(false);
    expected.previousGenerationIds.add(generation);
    expect(matchesPreparedDocumentTurn(read(markers), expected)).toBe(false);
  });

  it.each(['bottom-tab-home', 'chat-message-input', 'chat-qa-document-draft-count-invalid'])(
    'rejects a missing QA panel during the post-cancel window even with %s visible',
    async id => {
      const screen = resource => parseUiSnapshot(`<hierarchy>
        <node package="com.github.tah10n.pocketai" bounds="[0,0][1080,2400]" />
        <node package="com.github.tah10n.pocketai" resource-id="${resource}" bounds="[10,10][80,80]" />
      </hierarchy>`);
      const createSnapshot = jest.fn().mockReturnValueOnce(screen('chat-qa-document-draft-count-4'))
        .mockReturnValue(screen(id));
      const reportFailure = jest.fn();
      let elapsed = 0;
      await expect(assertDocumentSentinelsStayAbsent('adb', 'device-1', ['orchid-742'], {
        createSnapshot, reportFailure, now: () => elapsed,
        durationMs: 500, delayFn: async ms => { elapsed += ms; },
      })).rejects.toThrow('Document QA panel is no longer visible.');
      expect(createSnapshot).toHaveBeenCalledTimes(2);
      expect(reportFailure).toHaveBeenCalledWith('evidence_surface_unavailable');
    },
  );

  it('rejects a stale document sentinel that arrives after the old five-second window', async () => {
    let elapsedMs = 0;
    const lateSentinelAtMs = 6_000;
    const sentinelId = 'orchid-742';
    const createSnapshot = jest.fn(() => parseUiSnapshot(`
      <hierarchy>
        <node resource-id="" bounds="[0,0][1080,2400]" />
        <node package="com.github.tah10n.pocketai" resource-id="chat-qa-document-draft-count-0" bounds="[1,1][2,2]" />
        ${elapsedMs >= lateSentinelAtMs
    ? `<node resource-id="chat-prepared-document-sentinel-${sentinelId}" bounds="[0,0][1,1]" />`
    : ''}
      </hierarchy>
    `));

    expect(DOCUMENT_NATIVE_CONVERSION_DEADLINE_MS).toBe(30_000);
    expect(DOCUMENT_RACE_POST_CANCEL_HORIZON_MS).toBe(35_000);
    await expect(assertDocumentSentinelsStayAbsent('adb', 'device-1', [sentinelId], {
      now: () => elapsedMs,
      createSnapshot,
      delayFn: async (delayMs) => { elapsedMs += delayMs; },
      pollIntervalMs: 1_000,
    })).rejects.toThrow('A stale document prompt sentinel reached a replacement chat context.');
    expect(elapsedMs).toBe(lateSentinelAtMs);
    expect(elapsedMs).toBeGreaterThan(5_000);
  });

  it('maps every benchmark case to a dedicated sentinel-only scenario', () => {
    const selected = selectScenarios(
      scenarios,
      parseCliOptions(['--pack', 'document-benchmark'])
    );
    expect(selected.map((scenario) => scenario.id)).toEqual(
      DOCUMENT_BENCHMARK_CASES.map((benchmark) => `document-benchmark-${benchmark.id}`)
    );
    expect(selected.every((scenario) => scenario.evidencePolicy === 'sentinel-only')).toBe(true);
  });

  it('parses Android TOTAL RSS as bytes without retaining dumpsys output', () => {
    const run = jest.fn(() => 'App Summary\nTOTAL RSS: 123,456 KB\n');
    expect(readAndroidProcessRssBytes('adb', 'device-1', run)).toBe(123_456 * 1024);
    expect(run).toHaveBeenCalledWith('adb', expect.arrayContaining([
      'dumpsys',
      'meminfo',
      '--local',
      'com.github.tah10n.pocketai',
    ]), expect.objectContaining({ allowFailure: true }));
    expect(readAndroidProcessRssBytes('adb', 'device-1', () => 'TOTAL PSS: 123')).toBeNull();
  });

  it('reduces document failures to allowlisted codes without UI, prompt, or filename text', () => {
    const privateText = 'PQA-PRIVATE prompt from synthetic-secret-name.docx Visible UI: secret body';
    const error = new Error(privateText);
    const serialized = serializeReportResults([{
      id: 'document-docx-send',
      tier: 'critical',
      status: 'failed',
      durationMs: 17,
      evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
      error: privateText,
      captureError: privateText,
      reason: privateText,
      details: { prompt: privateText },
    }]);
    expect(serialized).toEqual([{
      id: 'document-docx-send',
      tier: 'critical',
      status: 'failed',
      durationMs: 17,
      evidencePolicy: DOCUMENT_EVIDENCE_POLICY,
      errorCode: 'document_scenario_failed',
      failureStage: 'scenario',
    }]);
    expect(JSON.stringify(serialized)).not.toContain(privateText);
    expect(JSON.stringify(buildDocumentFailureFields(error, 'scenario'))).not.toContain(privateText);
    expect(describeDocumentScenarioConsoleError(error)).toBe('document_scenario_run_failed');
    expect(describeDocumentScenarioConsoleError(error)).not.toContain(privateText);
  });

  it('counts only fixed native prepare/select events for session-reuse evidence', () => {
    const privateNoise = 'ignored prompt /private/document.docx';
    expect(summarizePocketAnydocSessionQaLog([
      privateNoise,
      '[PocketAnyDocQa] stage=prepare code=start',
      '[PocketAnyDocQa] stage=prepare code=ok',
      '[PocketAnyDocQa] stage=select code=start',
      '[PocketAnyDocQa] stage=select code=ok',
      '[PocketAnyDocQa] stage=select code=start',
      '[PocketAnyDocQa] stage=select code=ok',
    ].join('\n'))).toEqual({
      prepareStart: 1,
      prepareOk: 1,
      prepareOther: 0,
      selectStart: 2,
      selectOk: 2,
      selectOther: 0,
    });
    expect(summarizePocketAnydocSessionQaLog(
      '[PocketAnyDocQa] stage=select code=native_failed'
    ).selectOther).toBe(1);
  });

  it('searches DocumentsUI with the pinned alphanumeric hash token', () => {
    expect(resolveDocumentQaPickerSearchToken(
      'pqa-typical-json-0d3cb2d2.json',
    )).toBe('0d3cb2d2');
    expect(resolveDocumentQaPickerSearchToken(
      'pqa-typical-pptm-5fa33894.pptm',
    )).toBe('5fa33894');
    expect(() => resolveDocumentQaPickerSearchToken('unpinned-document.json')).toThrow(
      'pinned SHA-256 prefix',
    );
  });

  it('returns from an external document picker before cleaning QA chats', async () => {
    const ctx = {
      serial: 'device-1',
      pressBack: jest.fn(async () => undefined),
      ensureAppVisible: jest.fn(async () => undefined),
    };
    const options = {
      resolveAdbPath: () => 'adb',
      createSnapshot: jest.fn(() => ({ nodes: [] })),
      delayFn: jest.fn(async () => undefined),
      isAppForegroundSnapshot: jest.fn()
        .mockReturnValueOnce(false)
        .mockReturnValue(true),
    };

    await restoreDocumentQaAppForCleanup(ctx, options);

    expect(options.createSnapshot).toHaveBeenCalledWith('adb', 'device-1');
    expect(ctx.pressBack).toHaveBeenCalledTimes(1);
    expect(ctx.ensureAppVisible).not.toHaveBeenCalled();

    options.isAppForegroundSnapshot.mockReturnValue(true);
    ctx.pressBack.mockClear();
    ctx.ensureAppVisible.mockClear();
    await restoreDocumentQaAppForCleanup(ctx, options);
    expect(ctx.pressBack).not.toHaveBeenCalled();
    expect(ctx.ensureAppVisible).not.toHaveBeenCalled();
  });

  it('cleans staged files without touching either existing chat when no model is loaded', async () => {
    const xml = `<hierarchy>
      <node package="com.github.tah10n.pocketai" bounds="[0,0][1080,2400]" />
      <node package="com.github.tah10n.pocketai" text="Recent Conversations" bounds="[0,0][800,120]" />
      <node resource-id="recent-conversation-old" content-desc="Old" bounds="[0,120][600,240]" />
      <node resource-id="delete-conversation-old" clickable="true" bounds="[600,120][800,240]" />
      <node resource-id="recent-conversation-other" content-desc="Other" bounds="[0,240][600,360]" />
      <node resource-id="delete-conversation-other" clickable="true" bounds="[600,240][800,360]" />
      <node text="NO MODEL LOADED" bounds="[0,360][800,480]" />
    </hierarchy>`;
    const spawnSync = jest.fn((_command, args) => {
      if (args.includes('tap')) throw new Error('Unexpected tap during cleanup');
      return { status: 0, stdout: args.includes('exec-out') ? xml : '', stderr: '' };
    });
    const originalHome = process.env.ANDROID_HOME;
    const exists = fs.existsSync;
    const fileCheck = jest.spyOn(fs, 'existsSync').mockImplementation(
      file => /platform-tools[/\\]adb(?:\.exe)?$/.test(String(file)) || exists(file),
    );
    process.env.ANDROID_HOME = path.resolve('mock-android-sdk');
    try {
      let scenario;
      jest.isolateModules(() => {
        jest.doMock('child_process', () => ({ spawnSync }));
        scenario = require('../../scripts/android-scenarios').buildScenarios()
          .find(item => item.id === 'document-docx-send');
      });
      const ctx = {
        serial: 'device-1', ensureAppVisible: jest.fn(), dismissDebuggerBanner: jest.fn(),
        expectAnyText: jest.fn(), tapAnyText: jest.fn(), expectResourceId: jest.fn(),
      };
      await expect(scenario.run(ctx)).rejects.toThrow(/loaded local model/);
      expect(ctx.ensureAppVisible).toHaveBeenCalledTimes(1);
      const calls = spawnSync.mock.calls.map(([, args]) => args.slice(2));
      expect(calls.some(args => args.includes('tap'))).toBe(false);
      const file = calls.find(([cmd]) => cmd === 'push')[2];
      expect(calls.slice(-2)).toEqual([
        ['shell', 'rm', '-f', file], ['shell', 'rmdir', path.posix.dirname(file)],
      ]);
    } finally {
      jest.dontMock('child_process');
      fileCheck.mockRestore();
      if (originalHome === undefined) delete process.env.ANDROID_HOME;
      else process.env.ANDROID_HOME = originalHome;
    }
  });

  it('uses an exclusive staging directory and never removes an existing directory', () => {
    const runCommand = jest.fn(() => { throw new Error('already exists'); });
    const capture = jest.fn();
    expect(() => stageDocumentQaFixtures('adb', 'device-1', ['typical-docx'], {
      runCommand, capture,
    })).toThrow();
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand.mock.calls[0][1]).toEqual([
      '-s', 'device-1', 'shell', 'mkdir', expect.stringMatching(/^\/sdcard\/Download\/PQA-[a-f0-9]{12}$/),
    ]);
    expect(capture).not.toHaveBeenCalled();
  });

  it('removes only the registered fixture paths, even after a partial push', () => {
    const runCommand = jest.fn((_adb, args) => {
      if (args[2] === 'push' && args[4].endsWith('.pdf')) throw new Error('short write');
    });
    expect(() => stageDocumentQaFixtures('adb', 'device-1', ['typical-docx', 'typical-pdf'], {
      runCommand, capture: jest.fn(),
    })).toThrow(/stage/);
    const commands = runCommand.mock.calls.map(([, args]) => args.slice(2));
    const folder = commands[0][2];
    const [first, second] = commands.filter(([cmd]) => cmd === 'push').map(([, , target]) => target);
    expect(first).toMatch(/^\/sdcard\/Download\/PQA-[a-f0-9]{12}\/pqa-typical-docx-[a-f0-9]{8}\.docx$/);
    expect(second).toMatch(/\.pdf$/);
    expect(commands.slice(-3)).toEqual([
      ['shell', 'rm', '-f', first], ['shell', 'rm', '-f', second], ['shell', 'rmdir', folder],
    ]);
  });

  describe('document error alerts', () => {
    const en = require('../../src/i18n/locales/en.json');
    const ru = require('../../src/i18n/locales/ru.json');
    const dialog = (locale, reason, button = 'OK') => {
      const body = locale.chat.attachments.documentPartialFailure + '&#10;&#10;sample.docx: ' + reason;
      return '<node bounds="[0,0][1080,2400]" />'
        + '<node package="com.github.tah10n.pocketai" resource-id="android:id/message" text="' + body
        + '" bounds="[45,400][625,670]" />'
        + '<node package="com.github.tah10n.pocketai" resource-id="android:id/button1" text="' + button
        + '" clickable="true" enabled="true" bounds="[478,700][600,810]" />';
    };

    it.each([
      ['corrupt_document', 'chatAttachmentDocumentCorrupt'],
      ['encrypted_document', 'chatAttachmentDocumentEncrypted'],
      ['resource_limit', 'chatAttachmentDocumentResourceLimit'],
    ])('matches the current English and Russian alerts for %s', (code, key) => {
      for (const locale of [en, ru]) {
        const snapshot = parseUiSnapshot(dialog(locale, locale.common.errors[key]));
        expect(resolveDocumentQaErrorConfirmation(snapshot, code)?.text).toBe('OK');
        expect(resolveDocumentQaErrorConfirmation(snapshot, 'unknown')).toBeNull();
      }
    });

    it('rejects stale errors, mixed translations, chat text and unrelated buttons', () => {
      const reason = ru.common.errors.chatAttachmentDocumentCorrupt;
      for (const xml of [
        dialog(ru, ru.common.errors.chatAttachmentCorrupt),
        dialog(ru, ru.common.errors.chatAttachmentDocumentEncrypted),
        dialog(en, reason),
        dialog(ru, reason).replace('android:id/message', 'chat-message'),
        dialog(ru, reason).replace('com.github.tah10n.pocketai', 'other.package'),
        dialog(ru, reason).replace('enabled="true"', 'enabled="false"'),
        dialog(ru, reason).replace('[478,700][600,810]', '[478,2500][600,2610]'),
        dialog(ru, reason, 'Удалить'),
      ]) {
        expect(resolveDocumentQaErrorConfirmation(parseUiSnapshot(xml), 'corrupt_document')).toBeNull();
      }
    });
  });

  describe('cleanup of a document test chat', () => {
    const marker = 'a1b2c3d4e5f6';
    const title = 'pqa a1b2c3d4e5f6 document docx send orchid 742';
    const node = (id, label, text = '') => (
      '<node package="com.github.tah10n.pocketai" resource-id="' + id + '" content-desc="' + label
        + '" text="' + text + '" clickable="true" bounds="[0,0][600,120]" />'
    );
    const row = (id, name, buttonName = name) => (
      node('recent-conversation-' + id, name) + node('delete-conversation-' + id, 'Delete ' + buttonName)
    );
    const existing = row('previous', 'An existing chat') + row('another', 'PQA 000000000000 test');

    it('does not delete either old chat on a failed precondition or an empty initial list', () => {
      for (const baseline of [null, []]) {
        expect(resolveDocumentQaDeleteTarget(parseUiSnapshot(existing), baseline, marker)).toBeNull();
      }
      expect(resolveDocumentQaDeleteTarget(parseUiSnapshot(row('test', title)), null, marker)).toBeNull();
    });

    it('matches only the current run, with a new ID, unique title marker and matching action', () => {
      const candidate = parseUiSnapshot(existing + row('test', title));
      const target = resolveDocumentQaDeleteTarget(candidate, ['previous'], marker);
      expect(target.threadId).toBe('test');
      expect(target.button.resourceId).toBe('delete-conversation-test');
      expect(target.title).toBe(title);
      expect(() => resolveDocumentQaDeleteTarget(candidate, ['test'], marker)).toThrow(/ownership/);
      expect(() => resolveDocumentQaDeleteTarget(
        parseUiSnapshot(row('test', title) + row('second', title)), [], marker,
      )).toThrow(/ownership/);
      expect(() => resolveDocumentQaDeleteTarget(
        parseUiSnapshot(row('test', title, 'different')), [], marker,
      )).toThrow(/ownership/);
    });

    it.each([
      ['Delete', 'Delete &quot;' + title + '&quot; from your recent chats?'],
      ['Удалить', 'Удалить &quot;' + title + '&quot; из недавних чатов?'],
    ])('confirms %s only in a dialog naming the same synthetic chat', (label, message) => {
      const confirmation = node('android:id/button1', '', label);
      const text = node('android:id/message', '', message);
      expect(resolveDocumentQaDeleteConfirmation(parseUiSnapshot(text + confirmation), title).text).toBe(label);
      expect(() => resolveDocumentQaDeleteConfirmation(parseUiSnapshot(confirmation), title)).toThrow(/ownership/);
      expect(() => resolveDocumentQaDeleteConfirmation(
        parseUiSnapshot(text + confirmation), title + ' other',
      )).toThrow(/ownership/);
      expect(() => resolveDocumentQaDeleteConfirmation(
        parseUiSnapshot(text + node('android:id/button1', '', 'OK')), title,
      )).toThrow(/ownership/);
    });
  });

  it('enters the isolated QA directory before searching DocumentsUI', async () => {
    const initialSnapshot = {
      nodes: [{
        bounds: { left: 0, top: 0, right: 100, bottom: 40 },
        contentDesc: '',
        resourceId: 'com.google.android.documentsui:id/breadcrumb_text',
        text: 'PQA-a1b2c3d4e5f6',
      }],
      viewportBounds: null,
    };
    const directorySnapshot = {
      nodes: [{
        bounds: { left: 0, top: 0, right: 100, bottom: 40 },
        contentDesc: '',
        resourceId: 'com.google.android.documentsui:id/breadcrumb_text',
        text: 'PQA-a1b2c3d4e5f6',
      }],
      viewportBounds: null,
    };
    const createSnapshot = jest.fn()
      .mockReturnValueOnce(initialSnapshot)
      .mockReturnValue(directorySnapshot);
    const waitForNode = jest.fn(async (_adb, _serial, labels) => ({
      node: { bounds: { left: 0, top: 0, right: 10, bottom: 10 } },
      label: labels[0],
    }));
    const waitForTitleNode = jest.fn(async (_adb, _serial, labels) => ({
      node: { bounds: { left: 0, top: 0, right: 10, bottom: 10 } },
      label: labels[0],
    }));
    const tapNode = jest.fn();

    await enterDocumentQaPickerDirectory('adb', 'device-1', 'pqa-typical-json-0d3cb2d2.json', {
      directoryName: 'PQA-a1b2c3d4e5f6',
      createSnapshot,
      delayFn: jest.fn(async () => undefined),
      runCommand: jest.fn(),
      tapRequiredNode: tapNode,
      waitForAnyNode: waitForNode,
      waitForDocumentPickerTitleNode: waitForTitleNode,
    });

    expect(waitForNode.mock.calls.map((call) => call[2])).toEqual([
      ['Show roots', 'Показать корни'],
    ]);
    expect(waitForTitleNode.mock.calls.map((call) => call[2])).toEqual([
      ['Download', 'Downloads', 'Загрузки'],
      ['PQA-a1b2c3d4e5f6'],
    ]);
    expect(tapNode).toHaveBeenCalledTimes(3);
  });
});

describe('document benchmark contract', () => {
  it('builds deterministic host and Android release plans without paths or content', () => {
    const host = buildBenchmarkPlan('host');
    const android = buildBenchmarkPlan('android-device');
    expect(host).toEqual(expect.objectContaining({
      buildType: 'release',
      privacy: 'synthetic-only',
      runnerProtocol: expect.objectContaining({ executable: 'pocket-anydoc-host-bench' }),
    }));
    expect(android.runnerProtocol).toEqual(expect.objectContaining({
      scenarioPack: 'document-benchmark',
    }));
    expect(host.cases).toHaveLength(DOCUMENT_BENCHMARK_CASES.length);
    expect(() => assertSentinelOnlyEvidence(host)).not.toThrow();
    expect(JSON.stringify(host)).not.toMatch(/(?:localUri|sourcePath|privateRoot|logcat|prompt|markdown)/i);
  });

  it('rejects content, logcat, paths, and raw prompt fields from reports', () => {
    for (const forbidden of [
      { content: 'document text' },
      { logcat: 'raw output' },
      { prompt: 'raw prompt' },
      { localUri: 'file:///private/doc' },
      { nested: { sourcePath: 'C:\\private\\doc.docx' } },
    ]) {
      expect(() => assertSentinelOnlyEvidence(forbidden)).toThrow();
    }
  });

  it('parses an explicit host runner artifact without shell command strings', () => {
    expect(parseCli([
      'run-host',
      '--runner',
      'pocket-anydoc-host-bench.exe',
      '--library',
      'x86_64:pocket-anydoc-host-bench.exe:pocket-anydoc-host-bench.exe',
    ])).toEqual({
      command: 'run-host',
      options: {
        runner: 'pocket-anydoc-host-bench.exe',
        library: [
          'x86_64:pocket-anydoc-host-bench.exe:pocket-anydoc-host-bench.exe',
        ],
      },
    });
  });

  it('uses the statically linked release runner as the canonical host artifact', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-anydoc-host-artifact-'));
    const runnerPath = path.join(root, process.platform === 'win32'
      ? 'pocket-anydoc-host-bench.exe'
      : 'pocket-anydoc-host-bench');
    fs.writeFileSync(runnerPath, 'synthetic runner bytes');
    try {
      expect(normalizeHostLibraries(undefined, runnerPath)).toEqual([expect.objectContaining({
        abi: process.arch,
        library: path.basename(runnerPath),
        sizeBytes: Buffer.byteLength('synthetic runner bytes'),
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      })]);
    } finally {
      fs.rmSync(root, { force: true, recursive: true });
    }
  });

  it('binds a custom runner to the default host artifact measurement', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', '..', 'scripts', 'document-benchmark.js'),
      'utf8',
    );
    expect(source).toContain('normalizeHostLibraries(options.library, runnerPath)');
    expect(source).not.toContain('normalizeHostLibraries(options.library);');
  });

  it('keeps the checked-in report schema aligned with the harness version', () => {
    const schemaPath = path.join(__dirname, '..', '..', 'scripts', 'document-benchmark-report.schema.json');
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
    expect(schema.properties.schemaVersion.const).toBe(1);
    expect(schema.properties.target.enum).toEqual(['host', 'android-device']);
    expect(schema.properties.privacy.const).toBe('synthetic-only');
  });

  it('allows a bounded host response at the native conversion deadline', async () => {
    jest.useFakeTimers();
    try {
      expect(HOST_RESPONSE_TIMEOUT_MS).toBeGreaterThan(NATIVE_CONVERSION_DEADLINE_MS);
      const pending = waitForHostResponse(
        () => new Promise((resolve) => {
          setTimeout(() => resolve('{"ok":false,"error":{"code":"resource_limit"}}'),
            NATIVE_CONVERSION_DEADLINE_MS);
        }),
        HOST_RESPONSE_TIMEOUT_MS,
      );
      await jest.advanceTimersByTimeAsync(NATIVE_CONVERSION_DEADLINE_MS);
      await expect(pending).resolves.toContain('resource_limit');
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends the Rust host runner a schema-valid prepare request without a fake file identity', async () => {
    const operations = [];
    const runner = {
      request: jest.fn(async (operation) => {
        operations.push(operation);
        if (operation.op === 'prepare') {
          return { ok: true, data: { handle: 'host-handle' }, metrics: { peakRssBytes: 4096 } };
        }
        if (operation.op === 'select') {
          return {
            ok: true,
            data: { chunks: [{ text: 'Fixture Book ORCHID-742 ZEBRA-END-991' }] },
            metrics: { peakRssBytes: 8192 },
          };
        }
        return { ok: true, data: { releasedCount: 1 }, metrics: { peakRssBytes: 8192 } };
      }),
    };
    const definition = DOCUMENT_BENCHMARK_CASES.find((entry) => entry.id === 'typical-docx');
    const result = await runHostBenchmarkIteration(runner, definition, 0, { warmup: false });
    expect(result.outcome).toBe('success');
    expect(operations[0]).toEqual(expect.objectContaining({
      op: 'prepare',
      request: expect.objectContaining({
        schemaVersion: 1,
        sourceSizeBytes: expect.any(Number),
      }),
    }));
    expect(operations[0].request).not.toHaveProperty('sourceIdentity');
  });

  it('isolates every host benchmark iteration in a fresh runner and always closes it', async () => {
    const baseDefinition = DOCUMENT_BENCHMARK_CASES.find((entry) => entry.id === 'four-sequential');
    const definition = {
      ...baseDefinition,
      warmupIterations: 1,
      iterations: 2,
    };
    const libraries = [{
      abi: 'x86_64',
      library: 'pocket-anydoc-host-bench',
      sizeBytes: 1,
      sha256: 'a'.repeat(64),
    }];
    const runners = [];
    const createRunner = jest.fn(() => {
      const runnerId = runners.length;
      const handle = `host-handle-${runnerId}`;
      const runner = {
        request: jest.fn(async (operation) => {
          if (operation.op === 'prepare') {
            return { ok: true, data: { handle }, metrics: { peakRssBytes: 4_096 + runnerId } };
          }
          expect(operation.request.handle).toBe(handle);
          if (operation.op === 'select') {
            return {
              ok: true,
              data: { chunks: [{ text: 'Fixture Book ORCHID-742 ZEBRA-END-991' }] },
              metrics: { peakRssBytes: 8_192 + runnerId },
            };
          }
          return { ok: true, data: { releasedCount: 1 }, metrics: { peakRssBytes: 8_192 + runnerId } };
        }),
        close: jest.fn(async () => undefined),
      };
      runners.push(runner);
      return runner;
    });

    const report = await runHostBenchmark({
      runnerPath: 'pocket-anydoc-host-bench',
      libraries,
    }, {
      createRunner,
      benchmarkCases: [definition],
    });

    expect(report.cases).toHaveLength(1);
    expect(report.cases[0].iterations).toHaveLength(3);
    expect(createRunner).toHaveBeenCalledTimes(3);
    expect(new Set(runners.map((runner) => runner.request)).size).toBe(3);
    expect(runners.every((runner) => (
      runner.request.mock.calls.filter(([operation]) => operation.op === 'prepare').length === 4
    ))).toBe(true);
    expect(runners.every((runner) => runner.close.mock.calls.length === 1)).toBe(true);

    const failingClose = jest.fn(async () => undefined);
    await expect(runHostBenchmark({
      runnerPath: 'pocket-anydoc-host-bench',
      libraries,
    }, {
      createRunner: () => ({
        request: jest.fn(async () => { throw new Error('synthetic_iteration_failure'); }),
        close: failingClose,
      }),
      benchmarkCases: [{ ...definition, warmupIterations: 0, iterations: 1 }],
    })).rejects.toThrow('synthetic_iteration_failure');
    expect(failingClose).toHaveBeenCalledTimes(1);
  });

  it('resolves both branch and detached source revisions through bounded git argv', () => {
    const branchSha = 'a'.repeat(40);
    const detachedSha = 'b'.repeat(40);
    for (const sha of [branchSha, detachedSha]) {
      const spawnGit = jest.fn(() => ({ status: 0, stdout: `${sha}\n`, stderr: '' }));
      expect(readCurrentHeadOrNull('C:\\synthetic-public-root', { spawnSync: spawnGit })).toBe(sha);
      expect(spawnGit).toHaveBeenCalledWith(
        'git',
        ['-C', 'C:\\synthetic-public-root', 'rev-parse', '--verify', 'HEAD'],
        expect.objectContaining({ shell: false, timeout: 5_000, windowsHide: true }),
      );
    }
    expect(readCurrentHeadOrNull('C:\\private-root', {
      spawnSync: () => ({ status: 128, stdout: '', stderr: 'fatal: C:\\private-root' }),
    })).toBeNull();
  });

  it('atomically replaces the same benchmark output on repeat runs', () => {
    const artifactsRoot = path.join(__dirname, '..', '..', 'artifacts');
    fs.mkdirSync(artifactsRoot, { recursive: true });
    const outputRoot = fs.mkdtempSync(path.join(artifactsRoot, 'document-benchmark-write-'));
    const outputPath = path.join(outputRoot, 'report.json');
    try {
      writeJsonAtomic(outputPath, { schemaVersion: 1, revision: 'first' });
      writeJsonAtomic(outputPath, { schemaVersion: 1, revision: 'second' });
      expect(JSON.parse(fs.readFileSync(outputPath, 'utf8'))).toEqual({
        schemaVersion: 1,
        revision: 'second',
      });
      expect(fs.readdirSync(outputRoot)).toEqual(['report.json']);
    } finally {
      fs.rmSync(outputRoot, { force: true, recursive: true });
    }
  });
});
