const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const {
  assertSmokeBuildOverrideContract,
  buildQaApkWithoutDevice,
  evaluateTargetedApkPackaging,
  assertImmutableBuildReuse,
  writePreinstallAbiDiagnostic,
  buildGradleAssembleArgs,
  buildMetroBundlePath,
  buildMetroReverseSpecs,
  buildMetroStartArgs,
  buildWindowsProcessCommandLine,
  captureOwnedProcessOwnership,
  captureAndroidScreenshot,
  cleanupOwnedMetroAfterStartupFailure,
  createOwnedMetroProcessLifecycle,
  dismissExternalLauncherAnrDialog,
  evaluateApkReuse,
  evaluateApkAbiCompatibility,
  evaluateInstallReuse,
  isAppOnlyHierarchy,
  hasFullscreenAppWindow,
  saveScreenshot,
  isAppJsReadyUiHierarchy,
  isFreshDocumentQaInstall,
  launchEmbeddedAppAndWait,
  launchInstalledApp,
  isInsufficientStorageInstallFailure,
  parseAndroidPackageUid,
  parseAndroidProcessId,
  parseApplicationAtFaultPackage,
  parseResolvedDefaultHomePackage,
  parseResolvedLauncherActivity,
  parseCliOptions,
  parseApkVariant,
  parseTargetAbi,
  parseDumpsysPackageOutput,
  parseSha256Output,
  parsePackagePathOutput,
  readAndroidUiHierarchy,
  readProcessIdentity,
  readWindowsProcessTreeIdentities,
  sanitizeForFileName,
  resolvePackagedAndroidAbis,
  resolveAndroidQaApplicationId,
  resolveDebugApkReuseDecision,
  resolveLauncherActivity,
  runAdbInstall,
  runAndroidGradleBuild,
  runCapture,
  runChecked,
  saveLogcat,
  spawnWindowsJobProcess,
  startAndroidSmokeMain,
  stopOwnedMetroProcess,
  stopOwnedMetroProcessOrThrow,
  stopOwnedProcessTreeByPid,
  waitForAppJsReady,
  waitForAttachedMetroExit,
  wakeAndUnlockDevice,
} = require('../../scripts/android-smoke');

describe('android-smoke Metro prewarm', () => {
  it('builds an Android bundle URL from the package entrypoint', () => {
    expect(buildMetroBundlePath()).toBe(
      '/node_modules/expo-router/entry.bundle?platform=android&dev=true&lazy=true&minify=false&app=com.github.tah10n.pocketai&modulesOnly=false&runModule=true&excludeSource=true&sourcePaths=url-server',
    );
  });

  it('keeps local entrypoints rooted at the app source tree', () => {
    const options = { appPackage: 'com.example.app' };

    expect(buildMetroBundlePath('./index', options)).toBe(
      '/index.bundle?platform=android&dev=true&lazy=true&minify=false&app=com.example.app&modulesOnly=false&runModule=true&excludeSource=true&sourcePaths=url-server',
    );
    expect(buildMetroBundlePath('./src/index.ts')).toBe(
      '/src/index.bundle?platform=android&dev=true&lazy=true&minify=false&app=com.github.tah10n.pocketai&modulesOnly=false&runModule=true&excludeSource=true&sourcePaths=url-server',
    );
  });
});

describe('android-smoke Metro adb reverse specs', () => {
  it('uses the standard React Native device Metro port when Metro is on the default host port', () => {
    expect(buildMetroReverseSpecs(8081)).toEqual([
      {
        devicePort: 8081,
        hostPort: 8081,
      },
    ]);
  });

  it('maps the standard device Metro port to the selected host port when Metro moves', () => {
    expect(buildMetroReverseSpecs('8082')).toEqual([
      {
        devicePort: 8081,
        hostPort: 8082,
      },
      {
        devicePort: 8082,
        hostPort: 8082,
      },
    ]);
  });
});

describe('android-smoke storage failure detection', () => {
  it('detects the explicit ADB insufficient-storage install failure code', () => {
    expect(isInsufficientStorageInstallFailure('Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]')).toBe(true);
  });

  it('detects generic insufficient storage phrasing', () => {
    expect(isInsufficientStorageInstallFailure('adb: failed to install apk: insufficient storage')).toBe(true);
  });

  it('detects not-enough-space phrasing', () => {
    expect(isInsufficientStorageInstallFailure('INSTALL_PARSE_FAILED: not enough space on device')).toBe(true);
  });

  it('does not match unrelated install failures', () => {
    expect(isInsufficientStorageInstallFailure('Failure [INSTALL_FAILED_VERSION_DOWNGRADE]')).toBe(false);
  });
});

describe('android-smoke bounded ADB commands', () => {
  it('applies a default timeout to captured ADB commands without constraining non-ADB tools', () => {
    const spawnSync = jest.fn(() => ({
      status: 0,
      stdout: 'device\n',
      stderr: '',
    }));

    expect(runCapture('adb', ['get-state'], { spawnSync })).toBe('device\n');
    expect(spawnSync).toHaveBeenNthCalledWith(
      1,
      'adb',
      ['get-state'],
      expect.objectContaining({ timeout: 30_000 }),
    );

    runChecked('node', ['--version'], { spawnSync });
    expect(spawnSync.mock.calls[1][2].timeout).toBeUndefined();
  });

  it('continues best-effort wake-up after one ADB command times out', () => {
    const timeoutError = Object.assign(new Error('ADB command timed out'), {
      code: 'ETIMEDOUT',
    });
    const spawnSync = jest.fn()
      .mockReturnValueOnce({
        error: timeoutError,
        status: null,
        stdout: '',
        stderr: '',
      })
      .mockReturnValue({
        status: 0,
        stdout: '',
        stderr: '',
      });

    expect(() => wakeAndUnlockDevice('adb', 'physical-device', {
      spawnSync,
    })).not.toThrow();

    expect(spawnSync).toHaveBeenCalledTimes(3);
    for (const call of spawnSync.mock.calls) {
      expect(call[2]).toEqual(expect.objectContaining({
        stdio: 'ignore',
        timeout: 15_000,
      }));
    }
  });

  it('refreshes the device wake state after provisioning and before either launch path', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../scripts/android-smoke.js'), 'utf8');
    const installIndex = source.indexOf('const installResult = installDebugApk(');
    const wakeIndex = source.indexOf(
      'wakeAndUnlockDevice(tools.adb, device.serial);',
      installIndex,
    );
    const devClientLaunchIndex = source.indexOf('launchDevClient(', installIndex);
    const installedLaunchIndex = source.indexOf('await launchEmbeddedAppAndWait(', installIndex);
    const readinessIndex = source.indexOf('await waitForAppJsReady(', installIndex);

    expect(installIndex).toBeGreaterThan(-1);
    expect(wakeIndex).toBeGreaterThan(installIndex);
    expect(devClientLaunchIndex).toBeGreaterThan(wakeIndex);
    expect(installedLaunchIndex).toBeGreaterThan(wakeIndex);
    expect(readinessIndex).toBeGreaterThan(devClientLaunchIndex);
  });

  it('bounds APK installation separately from short ADB control commands', () => {
    const spawnSync = jest.fn(() => ({
      status: 0,
      stdout: 'Success\n',
      stderr: '',
    }));

    expect(runAdbInstall(
      'adb',
      'physical-device',
      'app-release.apk',
      { spawnSync },
    )).toEqual(expect.objectContaining({ status: 0 }));
    expect(spawnSync).toHaveBeenCalledWith(
      'adb',
      ['-s', 'physical-device', 'install', '-r', 'app-release.apk'],
      expect.objectContaining({ timeout: 300_000 }),
    );
  });
});

describe('android-smoke APK variant parsing', () => {
  it('accepts supported APK variants', () => {
    expect(parseApkVariant('debug')).toBe('debug');
    expect(parseApkVariant('Release')).toBe('release');
  });

  it('rejects unsupported APK variants', () => {
    expect(() => parseApkVariant('qa')).toThrow('Invalid Android APK variant');
  });
});

describe('android-smoke app JS readiness', () => {
  const appPackage = 'com.github.tah10n.pocketai';
  const readyHierarchy = `<hierarchy><node package="${appPackage}" resource-id="home-screen-content" /></hierarchy>`;

  it('defers CLI main until module initialization has completed', async () => {
    let moduleInitialized = false;
    const observedInitializationStates = [];
    const runMain = jest.fn(() => {
      observedInitializationStates.push(moduleInitialized);
    });

    const completion = startAndroidSmokeMain(runMain);
    moduleInitialized = true;

    expect(runMain).not.toHaveBeenCalled();
    await expect(completion).resolves.toBeUndefined();
    expect(runMain).toHaveBeenCalledTimes(1);
    expect(observedInitializationStates).toEqual([true]);
  });

  it('requires an app-owned React surface instead of accepting the native activity alone', () => {
    expect(isAppJsReadyUiHierarchy(
      `<hierarchy><node package="${appPackage}" resource-id="" /></hierarchy>`,
      appPackage,
    )).toBe(false);
    expect(isAppJsReadyUiHierarchy(readyHierarchy, appPackage)).toBe(true);
  });

  it('waits until a rendered JS marker is present', async () => {
    const readUiHierarchy = jest.fn()
      .mockReturnValueOnce(`<hierarchy><node package="${appPackage}" resource-id="" /></hierarchy>`)
      .mockReturnValueOnce(readyHierarchy);

    await expect(waitForAppJsReady('adb', 'device-1', appPackage, {
      timeoutMs: 1_000,
      pollIntervalMs: 0,
      readUiHierarchy,
      delay: () => Promise.resolve(),
    })).resolves.toBeUndefined();
    expect(readUiHierarchy).toHaveBeenCalledTimes(2);
  });

  it('dismisses only a confirmed default-launcher ANR before requiring the app JS marker', async () => {
    const launcherAnrHierarchy = [
      '<hierarchy>',
      '<node package="android" resource-id="android:id/aerr_close" text="Close app" bounds="[100,200][300,300]" />',
      '</hierarchy>',
    ].join('');
    const readUiHierarchy = jest.fn()
      .mockReturnValueOnce(launcherAnrHierarchy)
      .mockReturnValueOnce(readyHierarchy);
    const runCapture = jest.fn((_command, args) => {
      if (args.includes('android.intent.category.HOME')) {
        return 'com.android.launcher3/.uioverrides.QuickstepLauncher\n';
      }
      if (args.includes('lastanr')) {
        return ' Application at fault: ActivityRecord{9275172 u0 com.android.launcher3/.uioverrides.QuickstepLauncher\n';
      }
      return '';
    });

    await expect(waitForAppJsReady('adb', 'device-1', appPackage, {
      timeoutMs: 1_000,
      pollIntervalMs: 0,
      readUiHierarchy,
      runCapture,
      delay: () => Promise.resolve(),
    })).resolves.toBeUndefined();

    expect(runCapture).toHaveBeenCalledWith(
      'adb',
      ['-s', 'device-1', 'shell', 'input', 'tap', '200', '250'],
    );
    expect(readUiHierarchy).toHaveBeenCalledTimes(2);
  });

  it('does not dismiss an ANR attributed to the app under test', async () => {
    const appAnrHierarchy = [
      '<hierarchy>',
      '<node package="android" resource-id="android:id/aerr_wait" text="Wait" bounds="[100,200][300,300]" />',
      '</hierarchy>',
    ].join('');
    const runCapture = jest.fn((_command, args) => {
      if (args.includes('android.intent.category.HOME')) {
        return 'com.android.launcher3/.uioverrides.QuickstepLauncher\n';
      }
      if (args.includes('lastanr')) {
        return ` Application at fault: ActivityRecord{123abc u0 ${appPackage}/.MainActivity\n`;
      }
      return '';
    });

    await expect(waitForAppJsReady('adb', 'device-1', appPackage, {
      timeoutMs: 0,
      readUiHierarchy: jest.fn(() => appAnrHierarchy),
      runCapture,
    })).rejects.toThrow('Timed out while waiting');

    expect(runCapture.mock.calls.some(([, args]) => args.includes('tap'))).toBe(false);
  });

  it('fails readiness immediately when the owned Metro exits', async () => {
    await expect(waitForAppJsReady('adb', 'device-1', appPackage, {
      timeoutMs: 1_000,
      readUiHierarchy: jest.fn(),
      lifecycle: {
        getOutcome: () => ({ type: 'exit', code: 1, signal: null }),
        isStopRequested: () => false,
      },
    })).rejects.toThrow('while waiting for the app JS surface');
  });

  it('streams a bounded Android UI hierarchy without device temp files', () => {
    const spawnSync = jest.fn()
      .mockReturnValueOnce({ status: 0, stdout: readyHierarchy });

    expect(readAndroidUiHierarchy('adb', 'device-1', {
      spawnSync,
    })).toBe(readyHierarchy);
    expect(spawnSync).toHaveBeenCalledTimes(1);
    expect(spawnSync.mock.calls[0][1]).toEqual([
      '-s',
      'device-1',
      'exec-out',
      'uiautomator',
      'dump',
      '/dev/tty',
    ]);
    expect(spawnSync.mock.calls[0][2]).toEqual(expect.objectContaining({
      timeout: 5_000,
      maxBuffer: 10 * 1024 * 1024,
    }));
  });

  it('treats one Android UI hierarchy probe exception as not ready', () => {
    const spawnSync = jest.fn(() => {
      throw new ReferenceError('transient probe failure');
    });

    expect(readAndroidUiHierarchy('adb', 'device-1', { spawnSync })).toBeNull();
    expect(spawnSync).toHaveBeenCalledTimes(1);
  });
});

describe('android-smoke installed app launch', () => {
  it('parses the resolved default HOME package independently from its activity name', () => {
    expect(parseResolvedDefaultHomePackage(
      'priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\n'
      + 'com.android.launcher3/.uioverrides.QuickstepLauncher\n',
    )).toBe('com.android.launcher3');
    expect(parseResolvedDefaultHomePackage('No activity found')).toBeNull();
  });

  it('parses only one exact AOSP ActivityRecord from Application at fault', () => {
    expect(parseApplicationAtFaultPackage(
      'WINDOW MANAGER LAST ANR\n'
      + ' Application at fault: ActivityRecord{9275172 u0 com.android.launcher3/.uioverrides.QuickstepLauncher\n',
    )).toBe('com.android.launcher3');
    expect(parseApplicationAtFaultPackage(
      'Application at fault: ActivityRecord{9275172 u0 com.android.launcher3/.Launcher t42}\n',
    )).toBe('com.android.launcher3');
    expect(parseApplicationAtFaultPackage(
      'Application at fault: com.android.launcher3/.Launcher\n',
    )).toBeNull();
    expect(parseApplicationAtFaultPackage(
      'RootTask com.android.launcher3/.uioverrides.QuickstepLauncher\n',
    )).toBeNull();
    expect(parseApplicationAtFaultPackage(
      'Application at fault: ActivityRecord{9275172 user0 com.android.launcher3/.Launcher\n',
    )).toBeNull();
    expect(parseApplicationAtFaultPackage(
      'Application at fault: ActivityRecord{9275172 u0 com.android.launcher3/.Launcher\n'
      + 'Application at fault: ActivityRecord{9275172 u0 com.android.launcher3/.Launcher\n',
    )).toBeNull();
  });

  it('refuses to dismiss an ANR dialog without a matching launcher report', () => {
    const runCapture = jest.fn((_command, args) => {
      if (args.includes('android.intent.category.HOME')) {
        return 'com.android.launcher3/.uioverrides.QuickstepLauncher\n';
      }
      if (args.includes('lastanr')) {
        return 'No ANR report available\n';
      }
      return '';
    });

    expect(dismissExternalLauncherAnrDialog(
      'adb',
      'device-1',
      appPackage,
      '<hierarchy><node package="android" resource-id="android:id/aerr_close" bounds="[100,200][300,300]" /></hierarchy>',
      { runCapture },
    )).toBe(false);
    expect(runCapture.mock.calls.some(([, args]) => args.includes('tap'))).toBe(false);
  });

  it('closes a confirmed external launcher ANR instead of leaving it in a restart loop', () => {
    const runCapture = jest.fn((_command, args) => {
      if (args.includes('android.intent.category.HOME')) {
        return 'com.android.launcher3/.uioverrides.QuickstepLauncher\n';
      }
      if (args.includes('lastanr')) {
        return ' Application at fault: ActivityRecord{9275172 u0 com.android.launcher3/.uioverrides.QuickstepLauncher\n';
      }
      return '';
    });
    const hierarchy = [
      '<hierarchy>',
      '<node package="android" resource-id="android:id/aerr_close" bounds="[100,200][300,300]" />',
      '<node package="android" resource-id="android:id/aerr_wait" bounds="[100,400][300,500]" />',
      '</hierarchy>',
    ].join('');

    expect(dismissExternalLauncherAnrDialog(
      'adb',
      'device-1',
      appPackage,
      hierarchy,
      { runCapture },
    )).toBe(true);
    expect(runCapture).toHaveBeenLastCalledWith('adb', [
      '-s',
      'device-1',
      'shell',
      'input',
      'tap',
      '200',
      '250',
    ]);
    expect(runCapture).toHaveBeenCalledWith(
      'adb',
      ['-s', 'device-1', 'shell', 'dumpsys', 'window', 'lastanr'],
      { allowFailure: true },
    );
    expect(runCapture.mock.calls.some(([, args]) => (
      args.includes('tap') && args.includes('450')
    ))).toBe(false);
  });

  it('does not recover when the fault field is not an exact launcher component', () => {
    const runCapture = jest.fn((_command, args) => {
      if (args.includes('android.intent.category.HOME')) {
        return 'com.android.launcher3/.uioverrides.QuickstepLauncher\n';
      }
      if (args.includes('lastanr')) {
        return [
          'Application at fault: ActivityRecord{broken u0 com.android.launcher3/.Launcher',
          'RootTask #1: com.android.launcher3/.uioverrides.QuickstepLauncher',
        ].join('\n');
      }
      return '';
    });
    const hierarchy = [
      '<hierarchy>',
      '<node package="android" resource-id="android:id/aerr_close" bounds="[100,200][300,300]" />',
      '<node package="android" resource-id="android:id/aerr_wait" bounds="[100,400][300,500]" />',
      '</hierarchy>',
    ].join('');

    expect(dismissExternalLauncherAnrDialog(
      'adb',
      'device-1',
      appPackage,
      hierarchy,
      { runCapture },
    )).toBe(false);
    expect(runCapture.mock.calls.some(([, args]) => args.includes('tap'))).toBe(false);
  });

  it('does not recover an app-owned ANR even when the launcher appears elsewhere', () => {
    const runCapture = jest.fn((_command, args) => {
      if (args.includes('android.intent.category.HOME')) {
        return 'com.android.launcher3/.uioverrides.QuickstepLauncher\n';
      }
      if (args.includes('lastanr')) {
        return [
          `Application at fault: ActivityRecord{123abc u0 ${appPackage}/.MainActivity`,
          'RootTask #1: com.android.launcher3/.uioverrides.QuickstepLauncher',
        ].join('\n');
      }
      return '';
    });
    const hierarchy = '<hierarchy><node package="android" resource-id="android:id/aerr_close" bounds="[100,200][300,300]" /></hierarchy>';

    expect(dismissExternalLauncherAnrDialog(
      'adb',
      'device-1',
      appPackage,
      hierarchy,
      { runCapture },
    )).toBe(false);
    expect(runCapture.mock.calls.some(([, args]) => args.includes('tap'))).toBe(false);
  });

  it('does not fall back to Wait when the launcher ANR has no Close app action', () => {
    const runCapture = jest.fn();
    const hierarchy = '<hierarchy><node package="android" resource-id="android:id/aerr_wait" bounds="[100,400][300,500]" /></hierarchy>';

    expect(dismissExternalLauncherAnrDialog(
      'adb',
      'device-1',
      appPackage,
      hierarchy,
      { runCapture },
    )).toBe(false);
    expect(runCapture).not.toHaveBeenCalled();
  });

  const appPackage = 'com.github.tah10n.pocketai.qa';

  it('parses only a launcher component owned by the expected package', () => {
    expect(parseResolvedLauncherActivity(
      `priority=0\n${appPackage}/.MainActivity\n`,
      appPackage,
    )).toBe(`${appPackage}/.MainActivity`);
    expect(parseResolvedLauncherActivity('com.android.settings/.Settings\n', appPackage)).toBeNull();
  });

  it('resolves the explicit launcher activity instead of relying on a monkey event', () => {
    const runCapture = jest.fn(() => `${appPackage}/.MainActivity\n`);

    expect(resolveLauncherActivity('adb', 'device-1', appPackage, { runCapture }))
      .toBe(`${appPackage}/.MainActivity`);
    expect(runCapture).toHaveBeenCalledWith('adb', [
      '-s',
      'device-1',
      'shell',
      'cmd',
      'package',
      'resolve-activity',
      '--brief',
      '-a',
      'android.intent.action.MAIN',
      '-c',
      'android.intent.category.LAUNCHER',
      appPackage,
    ]);
  });

  it('waits for the resolved launcher activity to report a successful start', () => {
    const runCapture = jest.fn()
      .mockReturnValueOnce('')
      .mockReturnValueOnce(`${appPackage}/.MainActivity\n`)
      .mockReturnValueOnce(`Starting: Intent { cmp=${appPackage}/.MainActivity }\nStatus: ok\n`);

    expect(() => launchInstalledApp('adb', 'device-1', appPackage, { runCapture })).not.toThrow();
    expect(runCapture.mock.calls[2][1]).toEqual([
      '-s',
      'device-1',
      'shell',
      'am',
      'start',
      '-W',
      '-S',
      '-n',
      `${appPackage}/.MainActivity`,
    ]);
    expect(runCapture.mock.calls.flatMap((call) => call[1]).join(' ')).not.toContain(' monkey ');
  });

  it('fails immediately when activity manager does not confirm the launch', () => {
    const runCapture = jest.fn()
      .mockReturnValueOnce('')
      .mockReturnValueOnce(`${appPackage}/.MainActivity\n`)
      .mockReturnValueOnce('Error: Activity not started\n');

    expect(() => launchInstalledApp('adb', 'device-1', appPackage, { runCapture }))
      .toThrow(/did not report a successful start/);
  });
});

describe('android-smoke first document QA launch', () => {
  const pkg = 'com.github.tah10n.pocketai.fixture.qa';
  const fixture = {
    variant: 'release',
    isolatedQaInstall: true,
    installed: false,
    env: { EXPO_PUBLIC_ANDROID_QA: '1', EXPO_PUBLIC_ANDROID_QA_DOCUMENTS: '1' },
  };
  const home = `<node package="${pkg}" resource-id="home-screen-content" />`;
  const timeout = 'Starting: Intent {}\r\nStatus: timeout\r\nWaitTime: 10113\r\n';
  const ok = 'Status: ok\n';

  it('checks for an absent package before the first isolated document QA install', () => {
    const runCapture = jest.fn().mockReturnValueOnce('').mockReturnValueOnce(`package:${pkg}\n`);
    const check = () => isFreshDocumentQaInstall('adb', 'serial', pkg, { ...fixture, runCapture });
    expect(check()).toBe(true);
    expect(runCapture).toHaveBeenCalledWith('adb', [
      '-s', 'serial', 'shell', 'cmd', 'package', 'list', 'packages', '-u', pkg,
    ], { includeStderr: true });
    expect(check()).toBe(false);
    expect(isFreshDocumentQaInstall('adb', 'serial', 'com.example', { ...fixture, runCapture }))
      .toBe(false);
    runCapture.mockImplementationOnce(() => { throw new Error('device offline'); });
    expect(check).toThrow('device offline');
  });

  it.each([
    { variant: 'debug' },
    { installed: true },
    { isolatedQaInstall: false },
    { env: { EXPO_PUBLIC_ANDROID_QA: '1' } },
    { env: { EXPO_PUBLIC_ANDROID_QA_DOCUMENTS: '1' } },
  ])('keeps the strict launch contract for %j', override => {
    const runCapture = jest.fn(() => '');
    const options = { ...fixture, ...override, runCapture };
    expect(isFreshDocumentQaInstall('adb', 'serial', pkg, options)).toBe(false);
    expect(runCapture).not.toHaveBeenCalled();
  });

  it('only allows a diagnostic screenshot for an app-owned hierarchy', () => {
    expect(isAppOnlyHierarchy(null, pkg)).toBe(false);
    expect(isAppOnlyHierarchy('<hierarchy />', pkg)).toBe(false);
    expect(isAppOnlyHierarchy(`<hierarchy>${home}<node package="android" /></hierarchy>`, pkg))
      .toBe(false);
    expect(isAppOnlyHierarchy(`<hierarchy>${home}</hierarchy>`, pkg)).toBe(true);
  });

  it.each([
    [0, 'Error: launch failed', /did not report a successful start/],
    [1, '', /Command failed/],
  ])('does not recover an ADB error on a timeout (exit %i)', async (status, stderr, error) => {
    const spawnSync = jest.fn()
      .mockReturnValueOnce({ status: 0 })
      .mockReturnValueOnce({ status: 0, stdout: `${pkg}/.MainActivity` })
      .mockReturnValueOnce({ status, stdout: timeout, stderr });
    const readUiHierarchy = jest.fn();
    await expect(launchEmbeddedAppAndWait('adb', 'serial', pkg, {
      freshDocumentQa: true,
      runCapture: (command, args, options) => runCapture(command, args, { ...options, spawnSync }),
      readUiHierarchy,
    })).rejects.toThrow(error);
    expect(readUiHierarchy).not.toHaveBeenCalled();
  });

  function start(outputs, screens, freshDocumentQa = true) {
    const events = [];
    const result = launchEmbeddedAppAndWait('adb', 'serial', pkg, {
      freshDocumentQa,
      runCapture: (_adb, args) => {
        if (args.includes('force-stop')) return '';
        if (args.includes('resolve-activity')) return `${pkg}/.MainActivity`;
        events.push('start');
        const output = outputs.shift();
        if (output instanceof Error) throw output;
        return output;
      },
      readUiHierarchy: () => {
        events.push('check');
        return `<hierarchy>${screens.shift()}</hierarchy>`;
      },
      timeoutMs: 0,
    });
    return { events, result };
  }

  it('confirms Home before and after one strict cold relaunch on an explicit timeout', async () => {
    const { events, result } = start([timeout, ok], [home, home.replace('home-', `${pkg}:id/home-`)]);
    await expect(result).resolves.toBeUndefined();
    expect(events).toEqual(['start', 'check', 'start', 'check']);
  });

  it('does not relaunch a first start that already succeeded', async () => {
    const { events, result } = start([ok], [home]);
    await expect(result).resolves.toBeUndefined();
    expect(events).toEqual(['start', 'check']);
  });

  it.each([
    ['', true],
    [timeout, false],
    [timeout + 'Error: Activity not started\n', true],
    [timeout + ok, true],
    ['Status: ok\nError type 3\n', true],
    [timeout + timeout, true],
    [new Error('spawnSync adb ETIMEDOUT'), true],
  ])('rejects an unconfirmed launch without a retry (%p, %p)', async (output, enabled) => {
    const { events, result } = start([output], [home], enabled);
    await expect(result).rejects.toThrow(/did not report a successful start|ETIMEDOUT/);
    expect(events).toEqual(['start']);
  });

  it.each([
    `<node package="${pkg}" />`,
    home.replace('home-screen-content', 'storage-recovery-screen'),
    `<node package="${pkg}" />${home.replace(pkg, 'another.package')}`,
    `${home}<node package="another.package" />`,
    `${home}<node package="android" resource-id="android:id/aerr_close" />`,
  ])('does not retry while Home is missing or blocked (%s)', async screen => {
    const { events, result } = start([timeout], [screen]);
    await expect(result).rejects.toThrow(/Home|dialog/);
    expect(events).toEqual(['start', 'check']);
  });

  it('fails a second timeout or missing Home on relaunch', async () => {
    const secondTimeout = start([timeout, timeout], [home]);
    await expect(secondTimeout.result).rejects.toThrow(/did not report a successful start/);
    expect(secondTimeout.events).toEqual(['start', 'check', 'start']);
    const recovery = home.replace('home-screen-content', 'storage-recovery-screen');
    await expect(start([timeout, ok], [home, recovery]).result).rejects.toThrow(/Home/);
  });
});

describe('android-smoke development Metro lifecycle', () => {
  it('keeps an owned Metro attached only when explicitly requested', () => {
    expect(parseCliOptions(['--keep-metro-foreground'])).toEqual(
      expect.objectContaining({
        keepMetroForeground: true,
      })
    );
    expect(parseCliOptions([])).toEqual(
      expect.objectContaining({
        keepMetroForeground: false,
      })
    );
  });

  it('supports parent ownership transfer only where the handoff is durable', () => {
    if (process.platform === 'win32') {
      expect(() => parseCliOptions([
        '--transfer-metro-ownership',
        'artifacts/owner.json',
      ])).toThrow('not supported on Windows');
    } else {
      expect(parseCliOptions(['--transfer-metro-ownership', 'artifacts/owner.json'])).toEqual(
        expect.objectContaining({
          keepMetroForeground: false,
          transferMetroOwnership: 'artifacts/owner.json',
        }),
      );
    }
    expect(() => parseCliOptions([
      '--keep-metro-foreground',
      '--transfer-metro-ownership',
      'artifacts/owner.json',
    ])).toThrow('cannot be combined');
  });

  it('enables phone-first emulator fallback only for the canonical dev launcher', () => {
    expect(parseCliOptions(['--auto-target'])).toEqual(
      expect.objectContaining({ autoTarget: true }),
    );
    expect(parseCliOptions([])).toEqual(
      expect.objectContaining({ autoTarget: false }),
    );
  });

  it('starts a fresh Metro cache only when explicitly requested', () => {
    expect(parseCliOptions(['--clear-metro-cache'])).toEqual(
      expect.objectContaining({
        clearMetroCache: true,
      })
    );
    expect(parseCliOptions([])).toEqual(
      expect.objectContaining({
        clearMetroCache: false,
      })
    );
    expect(buildMetroStartArgs(8082, { clearCache: true })).toEqual([
      'start',
      '--dev-client',
      '--localhost',
      '--port',
      '8082',
      '--clear',
    ]);
  });

  it('observes an owned Metro exit even when waiting starts after the event', async () => {
    const metroProcess = new EventEmitter();
    metroProcess.kill = jest.fn();
    const lifecycle = createOwnedMetroProcessLifecycle(metroProcess);

    metroProcess.emit('exit', 1, null);

    await expect(waitForAttachedMetroExit(lifecycle)).rejects.toThrow(
      'Attached Metro exited unexpectedly with code 1.',
    );
  });

  it('starts Windows children inside a kill-on-close Job Object host', () => {
    const child = new EventEmitter();
    child.pid = 4242;
    const spawnImpl = jest.fn(() => child);

    expect(spawnWindowsJobProcess(
      'C:\\Program Files\\nodejs\\node.exe',
      ['script with space.js', '--flag'],
      {
        cwd: 'C:\\projects\\pocket ai',
        detached: true,
        stdio: 'inherit',
        env: { KEEP_ME: 'yes' },
        windowsHide: true,
        spawnImpl,
      },
    )).toBe(child);
    expect(child.pocketAiOwnershipBoundary).toBe('windows-job');
    const [, powershellArgs, spawnOptions] = spawnImpl.mock.calls[0];
    const payloadBase64 = powershellArgs[powershellArgs.indexOf('-PayloadBase64') + 1];
    const payload = JSON.parse(Buffer.from(payloadBase64, 'base64').toString('utf8'));
    expect(powershellArgs).toEqual(expect.arrayContaining([
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      expect.stringMatching(/windows-job-process-host\.ps1$/u),
    ]));
    expect(payload).toEqual({
      applicationPath: 'C:\\Program Files\\nodejs\\node.exe',
      commandLine: '"C:\\Program Files\\nodejs\\node.exe" "script with space.js" --flag',
      currentDirectory: 'C:\\projects\\pocket ai',
    });
    expect(spawnOptions).toEqual(expect.objectContaining({
      cwd: 'C:\\projects\\pocket ai',
      detached: false,
      stdio: 'inherit',
      env: { KEEP_ME: 'yes' },
      windowsHide: true,
    }));
    expect(buildWindowsProcessCommandLine(
      'C:\\Program Files\\nodejs\\node.exe',
      ['script with space.js', '--flag'],
    )).toBe('"C:\\Program Files\\nodejs\\node.exe" "script with space.js" --flag');

    const jobHostSource = fs.readFileSync(
      path.join(__dirname, '..', '..', 'scripts', 'windows-job-process-host.ps1'),
      'utf8',
    );
    const assignHostIndex = jobHostSource.indexOf(
      'AssignProcessToJobObject(job, GetCurrentProcess())',
    );
    expect(jobHostSource).toContain('JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE');
    expect(assignHostIndex).toBeGreaterThanOrEqual(0);
    expect(jobHostSource.indexOf('if (!CreateProcess(', assignHostIndex)).toBeGreaterThan(
      assignHostIndex,
    );
    expect(jobHostSource).toContain('Environment.Exit(unchecked((int)exitCode))');
  });

  it('terminates an authenticated Windows Job host with post-kill readback', () => {
    const metroProcess = new EventEmitter();
    metroProcess.pid = 4242;
    metroProcess.kill = jest.fn();
    metroProcess.pocketAiOwnershipBoundary = 'windows-job';
    const lifecycle = createOwnedMetroProcessLifecycle(metroProcess);
    const spawnSync = jest.fn(() => ({ status: 0 }));
    const processIdentity = { startMarker: '638885000000000000' };
    lifecycle.setOwnershipSnapshot({
      processIdentity,
      processTreeIdentities: [
        { pid: 4242, parentPid: null, startMarker: processIdentity.startMarker, depth: 0 },
      ],
      ownershipBoundary: 'windows-job',
    });

    expect(stopOwnedMetroProcess(lifecycle, {
      platform: 'win32',
      spawnSync,
    })).toBe(true);
    expect(spawnSync).toHaveBeenCalledTimes(1);
    expect(spawnSync).toHaveBeenCalledWith(
      'powershell.exe',
      expect.arrayContaining([
        '-NoProfile',
        '-NonInteractive',
        '-File',
        expect.stringMatching(/windows-job-process-stop\.ps1$/u),
        '-ProcessId',
        '4242',
        '-StartMarker',
        '638885000000000000',
      ]),
      expect.objectContaining({ timeout: 10_000, windowsHide: true }),
    );
    const stopSource = fs.readFileSync(
      path.join(__dirname, '..', '..', 'scripts', 'windows-job-process-stop.ps1'),
      'utf8',
    );
    const openProcessIndex = stopSource.indexOf('IntPtr process = OpenProcess(');
    const identityCheckIndex = stopSource.indexOf('if (ToDateTimeTicks(creationTime)', openProcessIndex);
    const terminateIndex = stopSource.indexOf('TerminateProcess(process, 1)', identityCheckIndex);
    expect(openProcessIndex).toBeGreaterThanOrEqual(0);
    expect(identityCheckIndex).toBeGreaterThan(openProcessIndex);
    expect(terminateIndex).toBeGreaterThan(identityCheckIndex);
    expect(stopSource).not.toContain('Stop-Process');
    expect(metroProcess.kill).not.toHaveBeenCalled();
  });

  it('refuses Windows tree cleanup without a kernel ownership boundary', () => {
    const spawnSync = jest.fn();

    expect(stopOwnedProcessTreeByPid(4242, {
      platform: 'win32',
      spawnSync,
      expectedIdentity: { startMarker: '638885000000000000' },
      ownershipBoundary: 'windows-process-tree-snapshot',
    })).toBe(false);
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it('does not terminate a reused PID after the Windows Job host has exited', () => {
    const spawnSync = jest.fn(() => ({ status: 0 }));

    expect(stopOwnedProcessTreeByPid(4242, {
      platform: 'win32',
      spawnSync,
      expectedIdentity: { startMarker: '638885000000000000' },
      ownershipBoundary: 'windows-job',
    })).toBe(true);
    const stopSource = fs.readFileSync(
      path.join(__dirname, '..', '..', 'scripts', 'windows-job-process-stop.ps1'),
      'utf8',
    );
    expect(stopSource).toContain('if (ToDateTimeTicks(creationTime) != expectedStartMarker)');
  });

  it('uses the trusted local ChildProcess handle when initial Job identity capture failed', () => {
    const metroProcess = new EventEmitter();
    metroProcess.pid = 4242;
    metroProcess.kill = jest.fn(() => true);
    metroProcess.pocketAiOwnershipBoundary = 'windows-job';
    const lifecycle = createOwnedMetroProcessLifecycle(metroProcess);
    const spawnSync = jest.fn();

    expect(stopOwnedMetroProcess(lifecycle, { platform: 'win32', spawnSync })).toBe(true);
    expect(spawnSync).not.toHaveBeenCalled();
    expect(metroProcess.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('uses the trusted local ChildProcess handle when native Job stop fails', () => {
    const metroProcess = new EventEmitter();
    metroProcess.pid = 4242;
    metroProcess.kill = jest.fn(() => true);
    metroProcess.pocketAiOwnershipBoundary = 'windows-job';
    const lifecycle = createOwnedMetroProcessLifecycle(metroProcess);
    lifecycle.setOwnershipSnapshot({
      processIdentity: { startMarker: '638885000000000000' },
      processTreeIdentities: [
        { pid: 4242, parentPid: null, startMarker: '638885000000000000', depth: 0 },
      ],
      ownershipBoundary: 'windows-job',
    });
    const spawnSync = jest.fn(() => ({ status: 42 }));

    expect(stopOwnedMetroProcess(lifecycle, { platform: 'win32', spawnSync })).toBe(true);
    expect(spawnSync).toHaveBeenCalledTimes(1);
    expect(metroProcess.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('allows a failed Windows Job cleanup to be retried with the same identity', () => {
    const metroProcess = new EventEmitter();
    metroProcess.pid = 4242;
    metroProcess.kill = jest.fn();
    metroProcess.pocketAiOwnershipBoundary = 'windows-job';
    const lifecycle = createOwnedMetroProcessLifecycle(metroProcess);
    lifecycle.setOwnershipSnapshot({
      processIdentity: { startMarker: '638885000000000000' },
      processTreeIdentities: [
        { pid: 4242, parentPid: null, startMarker: '638885000000000000', depth: 0 },
      ],
      ownershipBoundary: 'windows-job',
    });
    const spawnSync = jest.fn()
      .mockReturnValueOnce({ status: 45 })
      .mockReturnValueOnce({ status: 0 });

    expect(stopOwnedMetroProcess(lifecycle, { platform: 'win32', spawnSync })).toBe(false);
    expect(stopOwnedMetroProcess(lifecycle, { platform: 'win32', spawnSync })).toBe(true);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  });

  it('preserves both startup and cleanup failures when Metro startup aborts', () => {
    const lifecycle = { process: { pid: 4242 } };
    const removeSignalHandlers = jest.fn();

    expect(() => cleanupOwnedMetroAfterStartupFailure(
      lifecycle,
      removeSignalHandlers,
      new Error('readiness failed'),
      { stopProcess: () => false },
    )).toThrow('Metro startup failed (readiness failed) and owned-process cleanup also failed');
    expect(removeSignalHandlers).toHaveBeenCalledTimes(1);
  });

  it('surfaces an owned Metro cleanup failure to the command', () => {
    const lifecycle = { process: { pid: 4242 } };

    expect(() => stopOwnedMetroProcessOrThrow(lifecycle, {
      stopProcess: () => false,
    })).toThrow('Failed to stop owned Metro process tree 4242.');
  });

  it('terminates the owned POSIX Metro process group', () => {
    const metroProcess = new EventEmitter();
    metroProcess.pid = 4242;
    metroProcess.kill = jest.fn();
    const lifecycle = createOwnedMetroProcessLifecycle(metroProcess);
    const killProcessGroup = jest.fn();

    expect(stopOwnedMetroProcess(lifecycle, {
      platform: 'linux',
      killProcessGroup,
      waitForProcessTreeExit: () => true,
    })).toBe(true);
    expect(killProcessGroup).toHaveBeenCalledWith(-4242, 'SIGTERM');
    expect(metroProcess.kill).not.toHaveBeenCalled();
  });

  it('confirms POSIX process-group exit after escalating to SIGKILL', () => {
    const killProcessGroup = jest.fn();
    const waitForProcessTreeExit = jest.fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);

    expect(stopOwnedProcessTreeByPid(4242, {
      platform: 'linux',
      killProcessGroup,
      waitForProcessTreeExit,
    })).toBe(true);
    expect(killProcessGroup.mock.calls).toEqual([
      [-4242, 'SIGTERM'],
      [-4242, 'SIGKILL'],
    ]);
    expect(waitForProcessTreeExit).toHaveBeenCalledTimes(2);
  });

  it('does not report POSIX cleanup success while the group survives SIGKILL', () => {
    const killProcessGroup = jest.fn();

    expect(stopOwnedProcessTreeByPid(4242, {
      platform: 'linux',
      killProcessGroup,
      waitForProcessTreeExit: () => false,
      killRoot: () => false,
    })).toBe(false);
  });

  it('terminates the owned POSIX process group after its leader exits', () => {
    const metroProcess = new EventEmitter();
    metroProcess.pid = 4242;
    metroProcess.kill = jest.fn();
    const lifecycle = createOwnedMetroProcessLifecycle(metroProcess);
    const killProcessGroup = jest.fn();
    metroProcess.emit('exit', 1, null);

    expect(stopOwnedMetroProcess(lifecycle, {
      platform: 'linux',
      killProcessGroup,
      waitForProcessTreeExit: () => true,
    })).toBe(true);
    expect(killProcessGroup).toHaveBeenCalledWith(-4242, 'SIGTERM');
    expect(metroProcess.kill).not.toHaveBeenCalled();
  });

  it('terminates a transferred POSIX process group after its authenticated leader exits', () => {
    const killProcessGroup = jest.fn();

    expect(stopOwnedProcessTreeByPid(4242, {
      platform: 'linux',
      expectedIdentity: { startMarker: 'owned-start' },
      readProcessIdentity: () => null,
      isProcessAlive: () => false,
      isProcessGroupAlive: () => true,
      killProcessGroup,
      waitForProcessTreeExit: () => true,
    })).toBe(true);
    expect(killProcessGroup).toHaveBeenCalledWith(-4242, 'SIGTERM');
  });

  it('reads a Windows process identity using an embedded validated PID', () => {
    const spawnSync = jest.fn(() => ({
      status: 0,
      stdout: '638885000000000000|C:\\Program Files\\nodejs\\node.exe',
    }));

    expect(readProcessIdentity(4242, { platform: 'win32', spawnSync })).toEqual({
      startMarker: '638885000000000000',
      executablePath: 'C:\\Program Files\\nodejs\\node.exe',
    });
    expect(spawnSync.mock.calls[0][1]).toHaveLength(4);
    expect(spawnSync.mock.calls[0][1][3]).toContain('Get-Process -Id 4242');
  });

  it('captures identity-bound Windows descendants for leader-exit cleanup', () => {
    const processIdentity = { startMarker: '638885000000000000' };
    const processTreeIdentities = [
      { pid: 4242, parentPid: null, startMarker: processIdentity.startMarker, depth: 0 },
      { pid: 4343, parentPid: 4242, startMarker: '638885000000100000', depth: 1 },
    ];
    const spawnSync = jest.fn(() => ({
      status: 0,
      stdout: JSON.stringify(processTreeIdentities),
    }));

    expect(readWindowsProcessTreeIdentities(4242, processIdentity, { spawnSync })).toEqual(
      processTreeIdentities,
    );
    expect(spawnSync.mock.calls[0][1][3]).toContain(
      '$candidateStartMarker -lt $parentStartMarker',
    );
    expect(captureOwnedProcessOwnership(4242, {
      platform: 'win32',
      readProcessIdentity: () => processIdentity,
      readWindowsProcessTreeIdentities: () => processTreeIdentities,
    })).toEqual({
      processIdentity,
      processTreeIdentities,
      ownershipBoundary: 'windows-process-tree-snapshot',
    });
    expect(captureOwnedProcessOwnership(4242, {
      platform: 'win32',
      ownershipBoundary: 'windows-job',
      readProcessIdentity: () => processIdentity,
      readWindowsProcessTreeIdentities: () => {
        throw new Error('Job ownership must not depend on PPID snapshots.');
      },
    })).toEqual({
      processIdentity,
      processTreeIdentities: [processTreeIdentities[0]],
      ownershipBoundary: 'windows-job',
    });
  });
});

describe('android-smoke screenshot capture', () => {
  const pngBuffer = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );

  const pkg = 'com.example.qa';
  const owned = `Window{a u0 ${pkg}/.MainActivity}`;
  const fullscreen = [
    `mCurrentFocus=${owned}`,
    `mObscuringWindow=${owned}`,
    `mTopFullscreenOpaqueWindowState=${owned}`,
    `Window #1 ${owned}\n ty=BASE_APPLICATION isVisible=true`,
    'Window #2 Window{b u0 StatusBar}\n ty=STATUS_BAR isVisible=true',
  ].join('\n');
  const other = fullscreen.replace(pkg, 'com.example.qa.other');

  const launcher = 'Window{f32 u0 com.android.launcher3/.Launcher}';
  const displaysHeader = 'WINDOW MANAGER DISPLAY CONTENTS (dumpsys window displays)';
  const windowsHeader = 'WINDOW MANAGER WINDOWS (dumpsys window windows)';
  const windowDump = (historical, current) => [
    'WINDOW MANAGER LAST ANR (dumpsys window lastanr)',
    `  Window #0 ${historical}:`,
    '    mAttrs={(0,0)(fillxfill) ty=BASE_APPLICATION}',
    '    isVisible=true',
    'WINDOW MANAGER POLICY STATE (dumpsys window policy)',
    '  mAwake=true',
    displaysHeader,
    '  Display: mDisplayId=0',
    `    mCurrentFocus=${current}`,
    `    mObscuringWindow=${current}`,
    `    mTopFullscreenOpaqueWindowState=${current}`,
    windowsHeader,
    '  Window #0 Window{b u0 StatusBar}:',
    '    mAttrs={(0,0)(fillxfill) ty=STATUS_BAR}',
    '    isVisible=true',
    `  Window #1 ${current}:`,
    '    mAttrs={(0,0)(fillxfill) ty=BASE_APPLICATION}',
    '    isVisible=true',
  ].join('\n');

  it('uses live windows even when the last ANR recorded a different fullscreen application', () => {
    expect(hasFullscreenAppWindow(windowDump(launcher, owned), pkg)).toBe(true);
    expect(hasFullscreenAppWindow(windowDump(owned, launcher), pkg)).toBe(false);
  });

  const currentDump = windowDump(owned, owned);
  const policyHeader = 'WINDOW MANAGER POLICY STATE (dumpsys window policy)';
  const olderDump = windowDump(launcher, owned).replace(policyHeader, [
    'Last ANR continued',
    displaysHeader,
    `  mCurrentFocus=${launcher}`,
    `  mObscuringWindow=${launcher}`,
    policyHeader,
  ].join('\n'));
  const replacement = owned.replace('{a ', '{d ');

  it('ignores the extra display section inside the Android 12–14 ANR archive', () => {
    expect(hasFullscreenAppWindow(olderDump.replace(/\n/g, '\r\n'), pkg)).toBe(true);
    const topOnly = olderDump.replace(`mObscuringWindow=${owned}`, '');
    expect(hasFullscreenAppWindow(topOnly, pkg)).toBe(true);
    expect(hasFullscreenAppWindow(olderDump.slice(0, olderDump.indexOf(policyHeader)), pkg)).toBe(false);
  });

  const beforeWindows = currentDump.slice(0, currentDump.indexOf(windowsHeader));
  const overlay = '\n  Window #2 Window{c u0 example/.Overlay}:\n    mAttrs={ty=APPLICATION_OVERLAY}';
  it('refuses a live overlay even when all focus and fullscreen markers belong to the app', () => {
    expect(hasFullscreenAppWindow(`${currentDump}${overlay}\n    isVisible=true`, pkg)).toBe(false);
    expect(hasFullscreenAppWindow(`${currentDump}${overlay}\n    isVisible=false`, pkg)).toBe(true);
  });

  it.each([
    ['missing policy boundary', currentDump.replace(policyHeader, '')],
    ['repeated policy boundary', currentDump.replace(policyHeader, `${policyHeader}\n${policyHeader}`)],
    ['mixed active tokens', currentDump.replace(`mObscuringWindow=${owned}`, `mObscuringWindow=${replacement}`)],
    ['stale app window token', currentDump.replace(`#1 ${owned}`, `#1 ${replacement}`)],
    ['hidden app window', currentDump.replace(/isVisible=true$/, 'isVisible=false')],
    ['package name inside an unrelated title', windowDump(owned, `Window{f u0 example/.Other ${pkg}/.MainActivity}`)],
    ['missing windows section', beforeWindows],
    ['empty windows section', beforeWindows + windowsHeader],
    ['truncated live window', currentDump.slice(0, currentDump.lastIndexOf('isVisible='))],
    ['truncated overlay', currentDump + overlay],
    ['visible foreign window without a type', currentDump + '\n  Window #2 Window{c u0 example/.Overlay}:\n    isVisible=true'],
    ['conflicting visibility', currentDump + overlay + '\n    isVisible=false\n    isVisible=true'],
    ['ambiguous windows header', currentDump.replace(windowsHeader, 'WINDOW MANAGER WINDOWS (dumpsys window displays)')],
    ['duplicate display header', currentDump.replace(displaysHeader, `${displaysHeader}\n${displaysHeader}`)],
    ['duplicate windows header', currentDump.replace(windowsHeader, `${windowsHeader}\n${windowsHeader}`)],
  ])('refuses unproven live window state (%s)', (_reason, dump) => {
    expect(hasFullscreenAppWindow(dump, pkg)).toBe(false);
  });

  it.each(['stable', 'replaced', 'overlay'])('checks both sides of a capture after an ANR (%s)', mode => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-window-history-'));
    const destination = path.join(tempDir, 'capture.png');
    const log = jest.fn();
    let frames = 0;
    const spawnSync = jest.fn((_cmd, args) => {
      if (args.includes('uiautomator')) {
        return { status: 0, stdout: `<hierarchy><node package="${pkg}" resource-id="home-screen-content" /></hierarchy>` };
      }
      if (args.includes('dumpsys')) {
        frames += 1;
        if (frames === 1) return { status: 0, stdout: olderDump };
        if (mode === 'overlay') return { status: 0, stdout: currentDump + overlay + '\n    isVisible=true' };
        return { status: 0, stdout: windowDump(launcher, mode === 'replaced' ? replacement : owned) };
      }
      if (args.includes('screencap')) return { status: 0, stdout: pngBuffer };
      throw new Error('unexpected capture command');
    });
    try {
      const save = () => saveScreenshot('adb', 'device', destination, pkg, { spawnSync, log, requireHome: true });
      if (mode === 'stable') {
        save();
        expect(fs.readFileSync(destination)).toEqual(pngBuffer);
      } else {
        expect(save).toThrow(/Cannot confirm/);
        expect(fs.existsSync(destination)).toBe(false);
        const reason = mode === 'replaced' ? 'window_changed' : 'window_overlay';
        expect(log.mock.calls).toEqual([[`Bootstrap screenshot refused (after-direct, ${reason}).`]]);
      }
      expect(frames).toBe(2);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('requires fullscreen and refuses competing windows even with focus', () => {
    expect(hasFullscreenAppWindow(fullscreen, pkg)).toBe(true);
    expect(hasFullscreenAppWindow('', pkg)).toBe(false);
    expect(hasFullscreenAppWindow(other, pkg)).toBe(false);
    expect(hasFullscreenAppWindow(`mCurrentFocus=${owned}`, pkg)).toBe(false);
    expect(hasFullscreenAppWindow(fullscreen.replace(`mObscuringWindow=${owned}`, 'mObscuringWindow=null'), pkg))
      .toBe(false);
    const pane = '\n  Window #3 Window{c u0 example/.Main}\n ty=BASE_APPLICATION isVisible=';
    expect(hasFullscreenAppWindow(fullscreen + pane + 'true', pkg)).toBe(false);
    expect(hasFullscreenAppWindow(fullscreen + pane.replace('BASE_APPLICATION', 'ACCESSIBILITY_OVERLAY') + 'true', pkg))
      .toBe(false);
    expect(hasFullscreenAppWindow(fullscreen + pane + 'false', pkg)).toBe(true);
  });

  it.each(['direct', 'fallback', 'missing-home'])('refuses unsafe bootstrap captures (%s)', mode => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-smoke-window-'));
    const screenshotPath = path.join(tempDir, 'capture.png');
    const resource = mode === 'missing-home' ? 'storage-recovery-screen' : 'home-screen-content';
    const xml = `<hierarchy><node package="${pkg}" resource-id="${resource}" /></hierarchy>`;
    let captures = 0;
    const spawnSync = jest.fn((_cmd, args) => {
      if (args.includes('uiautomator')) return { status: 0, stdout: xml };
      if (args.includes('dumpsys')) {
        return { status: 0, stdout: captures === (mode === 'fallback' ? 2 : 1) ? other : fullscreen };
      }
      if (args.includes('screencap')) {
        captures += 1;
        return { status: 0, stdout: mode === 'fallback' ? Buffer.alloc(0) : pngBuffer };
      }
      return { status: 0 };
    });
    try {
      expect(() => saveScreenshot('adb', 'device', screenshotPath, pkg, { spawnSync, requireHome: true }))
        .toThrow(/Cannot confirm/);
      expect(captures).toBe({ direct: 1, fallback: 2, 'missing-home': 0 }[mode]);
      expect(fs.existsSync(screenshotPath)).toBe(false);
      expect(spawnSync.mock.calls.some(([, args]) => args.includes('pull'))).toBe(false);
      expect(spawnSync.mock.calls.some(([, args]) => args.includes('rm'))).toBe(mode === 'fallback');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('bounds direct and fallback adb screenshot commands', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-smoke-screenshot-'));
    const screenshotPath = path.join(tempDir, 'capture.png');
    const spawnSync = jest.fn((_command, args) => {
      if (args.includes('exec-out')) {
        return { status: 1, stdout: Buffer.alloc(0), stderr: 'direct capture failed' };
      }
      if (args.includes('pull')) {
        fs.writeFileSync(screenshotPath, pngBuffer);
      }
      return { status: 0, stdout: '', stderr: '' };
    });

    try {
      captureAndroidScreenshot('adb', 'device-1', screenshotPath, { spawnSync });

      expect(fs.readFileSync(screenshotPath)).toEqual(pngBuffer);
      for (const [, , spawnOptions] of spawnSync.mock.calls) {
        expect(spawnOptions).toEqual(expect.objectContaining({ timeout: 15_000 }));
      }
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });
});

describe('android-smoke APK reuse decisions', () => {
  it('reuses the APK when the tracked fingerprint matches', () => {
    expect(
      evaluateApkReuse({
        apkExists: true,
        abiCompatible: true,
        fingerprintMatches: true,
        apkIsFreshByTime: false,
      })
    ).toEqual(
      expect.objectContaining({
        canReuse: true,
      })
    );
  });

  it('rebuilds when tracked native inputs are newer than the APK', () => {
    expect(
      evaluateApkReuse({
        apkExists: true,
        abiCompatible: true,
        fingerprintMatches: false,
        apkIsFreshByTime: false,
      })
    ).toEqual(
      expect.objectContaining({
        canReuse: false,
      })
    );
  });

  it('does not launder a missing content stamp through a newer APK mtime', () => {
    expect(
      evaluateApkReuse({
        apkExists: true,
        abiCompatible: true,
        fingerprintMatches: false,
        apkIsFreshByTime: true,
      })
    ).toEqual(
      expect.objectContaining({
        canReuse: false,
      })
    );
  });

  it('does not print malicious APK inspection failures', () => {
    const maliciousError = new Error(
      'PROMPT_SENTINEL hf_private_token C:\\Users\\private\\model.gguf'
    );
    maliciousError.name = 'PROMPT_SENTINEL';
    maliciousError.code = 'hf_private_token';
    const writeLog = jest.fn();

    const decision = resolveDebugApkReuseDecision('adb', 'device-1', 'app-debug.apk', {
      resolvePrimaryDeviceAbi: () => {
        throw maliciousError;
      },
      log: writeLog,
    });

    const logged = writeLog.mock.calls.flat().join('\n');
    expect(decision).toEqual(expect.objectContaining({
      canReuse: false,
      reason: 'APK inspection failed: apk-inspection-failed (name=Error, code=unknown)',
    }));
    expect(logged).toContain('apk-inspection-failed (name=Error, code=unknown)');
    expect(logged).not.toContain('PROMPT_SENTINEL');
    expect(logged).not.toContain('hf_private_token');
    expect(logged).not.toContain('C:\\Users\\private\\model.gguf');
  });
});

describe('android-smoke target ABI contract', () => {
  it.each(['x86_64', 'arm64-v8a'])('starts the actual build-only CLI with target ABI %s before help exits', (abi) => {
    const result = require('child_process').spawnSync(process.execPath, [
      path.resolve(__dirname, '../../scripts/android-smoke.js'),
      '--build-only', '--apk-variant', 'release', '--target-abi', abi,
      '--isolated-qa-install', '--help',
    ], { encoding: 'utf8', timeout: 10_000, windowsHide: true });

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: node ./scripts/android-smoke.js');
    expect(result.stderr).toBe('');
  });

  const reactNativeLibrary = (abi) => `lib/${abi}/libreactnative.so`;
  const rnLlamaLibrary = (abi) => `lib/${abi}/librnllama.so`;
  const rnLlamaJniLibrary = (abi) => `lib/${abi}/librnllama_jni.so`;
  const pocketAnydocLibrary = (abi) => `lib/${abi}/libpocket_anydoc.so`;
  const pocketAnydocJniLibrary = (abi) => `lib/${abi}/libpocket_anydoc_jni.so`;
  const { ANDROID_REQUIRED_NATIVE_LIBRARIES_BY_ABI } = require('../../scripts/android-build-provenance');
  const nativeLibraryEntries = (abi) => ANDROID_REQUIRED_NATIVE_LIBRARIES_BY_ABI[abi].map(name => `lib/${abi}/${name}`);
  const canonicalUniversalAbis = ['arm64-v8a', 'x86_64'];

  it('accepts only the supported target ABI enum', () => {
    expect(parseTargetAbi('Universal')).toBe('universal');
    expect(parseTargetAbi('arm64-v8a')).toBe('arm64-v8a');
    expect(parseCliOptions(['--target-abi', 'x86_64'])).toEqual(
      expect.objectContaining({ targetAbi: 'x86_64' }),
    );
    expect(() => parseTargetAbi('armeabi-v7a')).toThrow('Invalid Android target ABI');
    expect(() => parseTargetAbi('x86')).toThrow('Invalid Android target ABI');
    expect(() => parseTargetAbi('mips')).toThrow('Invalid Android target ABI');
    expect(() => parseCliOptions(['--target-abi', 'mips'])).toThrow('Invalid Android target ABI');
  });

  it('passes the React Native architecture property only for targeted builds', () => {
    expect(buildGradleAssembleArgs('app:assembleRelease', 'universal')).toEqual([
      'app:assembleRelease',
      '--rerun-tasks',
      '--no-build-cache',
      '--no-configuration-cache',
      '--stacktrace',
    ]);
    expect(buildGradleAssembleArgs('app:assembleRelease', 'arm64-v8a')).toEqual([
      'app:assembleRelease',
      '-PreactNativeArchitectures=arm64-v8a',
      '--rerun-tasks',
      '--no-build-cache',
      '--no-configuration-cache',
      '--stacktrace',
    ]);
    expect(() => buildGradleAssembleArgs(undefined, 'universal'))
      .toThrow(/requires an explicit assemble task/);
  });

  it('binds isolated phone QA to the repository-owned side-by-side package', () => {
    const productionPackage = 'com.github.tah10n.pocketai';
    const isolatedPackage = resolveAndroidQaApplicationId(productionPackage, true);

    expect(parseCliOptions(['--isolated-qa-install'])).toEqual(
      expect.objectContaining({ isolatedQaInstall: true }),
    );
    expect(isolatedPackage).toBe('com.github.tah10n.pocketai.qa');
    expect(buildGradleAssembleArgs('app:assembleRelease', 'arm64-v8a', {
      applicationId: isolatedPackage,
    })).toEqual([
      'app:assembleRelease',
      '-PreactNativeArchitectures=arm64-v8a',
      '-PpocketAiApplicationId=com.github.tah10n.pocketai.qa',
      '--rerun-tasks',
      '--no-build-cache',
      '--no-configuration-cache',
      '--stacktrace',
    ]);
    expect(() => buildGradleAssembleArgs('app:assembleRelease', 'arm64-v8a', {
      applicationId: 'com.example.untrusted',
    })).toThrow(/repository package or its isolated \.qa package/);
  });

  it('binds the selected named QA instance through CLI, resolver and Gradle arguments', () => {
    const options = parseCliOptions(['--isolated-qa-install', '--qa-instance', 'stage7']);
    const applicationId = resolveAndroidQaApplicationId('com.github.tah10n.pocketai', options.isolatedQaInstall, options.qaInstance);
    expect(applicationId).toBe('com.github.tah10n.pocketai.stage7.qa');
    expect(buildGradleAssembleArgs('app:assembleRelease', 'arm64-v8a', { applicationId, qaInstance: options.qaInstance }))
      .toContain('-PpocketAiApplicationId=com.github.tah10n.pocketai.stage7.qa');
    expect(() => parseCliOptions(['--qa-instance', 'stage7'])).toThrow(/requires --isolated-qa-install/);
    for (const wrong of ['com.github.tah10n.pocketai', 'com.github.tah10n.pocketai.qa', 'com.github.tah10n.pocketai.other.qa', 'com.other.stage7.qa']) {
      expect(() => buildGradleAssembleArgs('app:assembleRelease', 'arm64-v8a', {
        applicationId: wrong, env: { POCKET_AI_ANDROID_QA_INSTANCE: 'stage7' },
      })).toThrow(/repository package or its isolated/);
    }
  });

  it.each(['', 'Stage7', 'stage.7', 'stage-7', ' stage7', 'stage7 ', 'stage7\n', 'stage/7', '7stage', 'a'.repeat(33)])(
    'rejects malformed QA instance %j at the public resolver boundary', instance => {
      expect(() => resolveAndroidQaApplicationId('com.github.tah10n.pocketai', true, instance)).toThrow(/QA instance/);
    },
  );

  it('cleans generated native intermediates before invoking a fresh provenance build', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../scripts/android-smoke.js'), 'utf8');
    const cleanupIndex = source.indexOf('cleanAndroidNativeBuildIntermediates(projectRoot)');
    const buildIndex = source.indexOf('runAndroidGradleBuild(gradleArgs);');

    expect(cleanupIndex).toBeGreaterThan(-1);
    expect(buildIndex).toBeGreaterThan(cleanupIndex);
  });

  it('passes provenance cache-bypass arguments to the actual Gradle spawn wrapper', () => {
    const runChecked = jest.fn();
    const gradleArgs = buildGradleAssembleArgs('app:assembleRelease', 'x86_64');

    runAndroidGradleBuild(gradleArgs, {
      androidRoot: 'C:\\fixture\\android',
      env: { GRADLE_USER_HOME: 'C:\\fixture\\isolated-gradle-home' },
      gradleWrapperPath: 'C:\\fixture\\android\\gradlew',
      platform: 'linux',
      runChecked,
    });

    expect(runChecked).toHaveBeenCalledWith(
      'C:\\fixture\\android\\gradlew',
      [
        'app:assembleRelease',
        '-PreactNativeArchitectures=x86_64',
        '--rerun-tasks',
        '--no-build-cache',
        '--no-configuration-cache',
        '--stacktrace',
      ],
      expect.objectContaining({
        cwd: 'C:\\fixture\\android',
        env: { GRADLE_USER_HOME: 'C:\\fixture\\isolated-gradle-home' },
      }),
    );
    expect(() => runAndroidGradleBuild(['app:assembleRelease'], { runChecked }))
      .toThrow(/requires --rerun-tasks/);

    runChecked.mockClear();
    runAndroidGradleBuild(gradleArgs, {
      androidRoot: 'C:\\fixture\\android',
      comSpec: 'C:\\Windows\\System32\\cmd.exe',
      env: { GRADLE_USER_HOME: 'C:\\fixture\\isolated-gradle-home' },
      gradleWrapperPath: 'C:\\fixture\\android\\gradlew.bat',
      platform: 'win32',
      runChecked,
    });
    expect(runChecked).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\cmd.exe',
      [
        '/d',
        '/s',
        '/c',
        'gradlew.bat app:assembleRelease -PreactNativeArchitectures=x86_64 --rerun-tasks --no-build-cache --no-configuration-cache --stacktrace',
      ],
      expect.objectContaining({ cwd: 'C:\\fixture\\android' }),
    );
    for (const unsafeValue of [
      '1.0&whoami',
      '1.0|more',
      '1.0<input',
      '1.0>output',
      '1.0^escape',
      '1.0(parenthesized)',
      '1.0%SECRET%',
      '1.0!expanded!',
      '1.0"quoted',
      '1.0 with-space',
    ]) {
      expect(() => runAndroidGradleBuild([
        'app:assembleRelease',
        `-PpocketAiVersionName=${unsafeValue}`,
        '--rerun-tasks',
        '--no-build-cache',
        '--no-configuration-cache',
      ], { platform: 'win32', runChecked })).toThrow(/rejects arguments containing whitespace or cmd metacharacters/);
    }
  });

  it('derives the actual packaged ABI set from APK ZIP entries', () => {
    expect(resolvePackagedAndroidAbis([
      'META-INF/MANIFEST.MF',
      reactNativeLibrary('x86_64'),
      'lib/arm64-v8a/libother.so',
      reactNativeLibrary('x86_64'),
    ])).toEqual(['arm64-v8a', 'x86_64']);
  });

  it('accepts a targeted ABI supported as a secondary device ABI', () => {
    expect(evaluateApkAbiCompatibility({
      targetAbi: 'arm64-v8a',
      deviceAbis: ['x86_64', 'arm64-v8a'],
      zipEntries: nativeLibraryEntries('arm64-v8a'),
    })).toEqual(expect.objectContaining({
      canReuse: true,
      matchedAbi: 'arm64-v8a',
      packagedAbis: ['arm64-v8a'],
    }));
  });

  it('rejects unsupported, missing, or over-broad targeted APK ABI sets', () => {
    expect(evaluateApkAbiCompatibility({
      targetAbi: 'arm64-v8a',
      deviceAbis: ['x86_64'],
      zipEntries: nativeLibraryEntries('arm64-v8a'),
    })).toEqual(expect.objectContaining({ canReuse: false }));
    expect(evaluateApkAbiCompatibility({
      targetAbi: 'arm64-v8a',
      deviceAbis: ['arm64-v8a'],
      zipEntries: nativeLibraryEntries('x86_64'),
    })).toEqual(expect.objectContaining({ canReuse: false }));
    expect(evaluateApkAbiCompatibility({
      targetAbi: 'arm64-v8a',
      deviceAbis: ['arm64-v8a'],
      zipEntries: [
        ...nativeLibraryEntries('arm64-v8a'),
        ...nativeLibraryEntries('x86_64'),
      ],
    })).toEqual(expect.objectContaining({ canReuse: false }));
    expect(evaluateApkAbiCompatibility({
      targetAbi: 'arm64-v8a',
      deviceAbis: ['arm64-v8a'],
      zipEntries: ['lib/arm64-v8a/libother.so'],
    })).toEqual(expect.objectContaining({
      canReuse: false,
      missingEntries: nativeLibraryEntries('arm64-v8a'),
    }));
    expect(evaluateApkAbiCompatibility({
      targetAbi: 'x86_64',
      deviceAbis: ['x86_64'],
      zipEntries: [
        reactNativeLibrary('x86_64'),
        rnLlamaLibrary('x86_64'),
        pocketAnydocLibrary('x86_64'),
        pocketAnydocJniLibrary('x86_64'),
        'lib/x86_64/libpocket_phonemizer.so',
      ],
    })).toEqual(expect.objectContaining({
      canReuse: false,
      missingEntries: [rnLlamaJniLibrary('x86_64')],
    }));
  });

  it('accepts universal provenance only for the exact canonical ABI set with required libraries', () => {
    expect(evaluateApkAbiCompatibility({
      targetAbi: 'universal',
      deviceAbis: ['x86_64', 'arm64-v8a'],
      zipEntries: canonicalUniversalAbis.flatMap(nativeLibraryEntries),
    })).toEqual(expect.objectContaining({
      canReuse: true,
      matchedAbi: 'x86_64',
      packagedAbis: [...canonicalUniversalAbis].sort(),
    }));
    expect(evaluateApkAbiCompatibility({
      targetAbi: 'universal',
      deviceAbis: ['x86_64'],
      zipEntries: nativeLibraryEntries('x86_64'),
    })).toEqual(expect.objectContaining({
      canReuse: false,
      reason: expect.stringContaining('canonical Android ABI set'),
    }));
  });

  it('applies universal ABI and injected-signing guards through the smoke build entrypoint', () => {
    const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-smoke-overrides-'));
    const androidRoot = path.join(fixtureRoot, 'android');
    const userGradlePropertiesPath = path.join(fixtureRoot, 'private-gradle', 'gradle.properties');
    fs.mkdirSync(androidRoot, { recursive: true });
    fs.writeFileSync(
      path.join(androidRoot, 'gradle.properties'),
      `reactNativeArchitectures=${canonicalUniversalAbis.join(',')}\n`,
    );

    try {
      expect(() => assertSmokeBuildOverrideContract(null, {
        projectRoot: fixtureRoot,
        abi: 'universal',
        variant: 'release',
        env: {},
        userGradlePropertiesPath,
      })).not.toThrow();
      expect(() => assertSmokeBuildOverrideContract(null, {
        projectRoot: fixtureRoot,
        abi: 'universal',
        variant: 'release',
        env: {
          GRADLE_OPTS:
            '-Dorg.gradle.project.android.injected.signing.store.file=C:\\private\\upload.jks',
        },
        userGradlePropertiesPath,
      })).toThrow(/reject injected signing overrides/);

      fs.writeFileSync(
        path.join(androidRoot, 'gradle.properties'),
        'reactNativeArchitectures=x86_64\n',
      );
      expect(() => assertSmokeBuildOverrideContract(null, {
        projectRoot: fixtureRoot,
        abi: 'universal',
        variant: 'release',
        env: {},
        userGradlePropertiesPath,
      })).toThrow(/canonical Android ABI set/);
    } finally {
      fs.rmSync(fixtureRoot, { force: true, recursive: true });
    }
  });
});

describe('android-smoke install reuse decisions', () => {
  it('reuses an installed app only when stamp and device metadata still match', () => {
    expect(
      evaluateInstallReuse({
        packageInstalled: true,
        didBuildDebugApk: false,
        installStamp: {
          schemaVersion: 3,
          variant: 'debug',
          abi: 'universal',
          buildProvenanceDigest: 'build-1',
          apkSha256: 'apk-1',
          installedApkSha256: 'apk-1',
          packagePath: '/data/app/base.apk',
          lastUpdateTime: '2026-04-22 10:15:00',
          versionCode: '42',
          versionName: '1.6.0',
          packagedAbis: ['arm64-v8a', 'x86_64'],
          matchedAbi: 'x86_64',
        },
        apkFingerprint: { fingerprint: 'apk-1', sha256: 'apk-1' },
        devicePackageInfo: {
          installed: true,
          packagePath: '/data/app/base.apk',
          apkSha256: 'apk-1',
          lastUpdateTime: '2026-04-22 10:15:00',
          versionCode: '42',
          versionName: '1.6.0',
        },
        variant: 'debug',
        abi: 'universal',
        buildProvenanceDigest: 'build-1',
        packagedAbis: ['arm64-v8a', 'x86_64'],
        matchedAbi: 'x86_64',
      })
    ).toEqual(
      expect.objectContaining({
        canReuse: true,
      })
    );
  });

  it('forces reinstall when the install stamp points to another APK', () => {
    expect(
      evaluateInstallReuse({
        packageInstalled: true,
        didBuildDebugApk: false,
        installStamp: {
          schemaVersion: 3,
          variant: 'debug',
          abi: 'universal',
          buildProvenanceDigest: 'build-1',
          apkSha256: 'apk-old',
          installedApkSha256: 'apk-old',
          packagePath: '/data/app/base.apk',
        },
        apkFingerprint: { fingerprint: 'apk-new', sha256: 'apk-new' },
        devicePackageInfo: {
          installed: true,
          packagePath: '/data/app/base.apk',
          apkSha256: 'apk-old',
          lastUpdateTime: '2026-04-22 10:15:00',
          versionCode: '42',
        },
        variant: 'debug',
        abi: 'universal',
        buildProvenanceDigest: 'build-1',
      })
    ).toEqual(
      expect.objectContaining({
        canReuse: false,
      })
    );
  });

  it('forces reinstall when packaged ABI evidence no longer matches the inspected APK', () => {
    expect(evaluateInstallReuse({
      packageInstalled: true,
      didBuildDebugApk: false,
      installStamp: {
        schemaVersion: 3,
        variant: 'release',
        abi: 'arm64-v8a',
        buildProvenanceDigest: 'build-1',
        apkSha256: 'apk-1',
        installedApkSha256: 'apk-1',
        packagePath: '/data/app/base.apk',
        packagedAbis: ['x86_64'],
        matchedAbi: 'x86_64',
      },
      apkFingerprint: { sha256: 'apk-1' },
      devicePackageInfo: {
        installed: true,
        packagePath: '/data/app/base.apk',
        apkSha256: 'apk-1',
      },
      variant: 'release',
      abi: 'arm64-v8a',
      buildProvenanceDigest: 'build-1',
      packagedAbis: ['arm64-v8a'],
      matchedAbi: 'arm64-v8a',
    })).toEqual(expect.objectContaining({
      canReuse: false,
      reason: expect.stringContaining('packaged ABI evidence'),
    }));
  });
});

describe('android-smoke package metadata parsing', () => {
  it('extracts the base package path from pm output', () => {
    expect(
      parsePackagePathOutput('package:/data/app/~~abc/base.apk\npackage:/data/app/~~abc/split_config.en.apk\n')
    ).toBe('/data/app/~~abc/base.apk');
    expect(
      parsePackagePathOutput('package:/data/app/~~abc/split_config.en.apk\npackage:/data/app/~~abc/base.apk\n')
    ).toBe('/data/app/~~abc/base.apk');
  });

  it('extracts lastUpdateTime and versionCode from dumpsys output', () => {
    expect(
      parseDumpsysPackageOutput('Packages:\n  Package [com.test.app] (123):\n    versionCode=42 minSdk=24\n    versionName=1.6.0\n    lastUpdateTime=2026-04-22 10:15:00\n')
    ).toEqual({
      lastUpdateTime: '2026-04-22 10:15:00',
      versionCode: '42',
      versionName: '1.6.0',
    });
  });

  it('accepts only canonical SHA-256 command output', () => {
    const sha = 'a'.repeat(64);
    expect(parseSha256Output(`${sha}  /data/app/base.apk\n`)).toBe(sha);
    expect(parseSha256Output('sha256sum: not found')).toBeNull();
    expect(parseSha256Output('abc /data/app/base.apk')).toBeNull();
  });

  it('sanitizes device identifiers for cache file names', () => {
    expect(sanitizeForFileName('emulator-5554/com.test.app')).toBe('emulator-5554_com.test.app');
  });
});

describe('android-smoke privacy-scoped bootstrap logcat', () => {
  const packageName = 'com.github.tah10n.pocketai';

  it('parses only the exact installed package UID and a single process id', () => {
    expect(parseAndroidPackageUid([
      'package:com.example.other uid:10100',
      `package:${packageName} uid:10123`,
    ].join('\n'), packageName)).toBe('10123');
    expect(parseAndroidPackageUid(`package:${packageName}.debug uid:10123`, packageName)).toBeNull();
    expect(parseAndroidPackageUid(`package:${packageName} uid:not-a-number`, packageName)).toBeNull();
    expect(parseAndroidProcessId('4567\n')).toBe('4567');
    expect(parseAndroidProcessId('4567 4568')).toBeNull();
  });

  it('captures only the current app UID and PID, sanitizes output, and never clears global logcat', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-bootstrap-logcat-'));
    const outputPath = path.join(tempDir, 'artifacts', 'bootstrap-logcat.txt');
    const secretToken = 'hf_12345678901234567890';
    const capture = jest.fn()
      .mockReturnValueOnce(`package:${packageName} uid:10123\n`)
      .mockReturnValueOnce('4567\n')
      .mockReturnValueOnce([
        `I/PocketAI: source=${path.join(tempDir, 'private', 'source.ts')}`,
        `I/PocketAI: Authorization: Bearer ${secretToken}`,
      ].join('\n'));

    try {
      saveLogcat('adb', 'device-1', outputPath, {
        packageName,
        runCapture: capture,
        sensitiveRoots: [tempDir],
      });

      expect(capture.mock.calls[2][1]).toEqual([
        '-s',
        'device-1',
        'logcat',
        '-d',
        '-v',
        'time',
        '--uid=10123',
        '--pid=4567',
        '-t',
        '800',
      ]);
      expect(capture.mock.calls.flatMap((call) => call[1]).join(' ')).not.toContain('logcat -c');
      const publishedLog = fs.readFileSync(outputPath, 'utf8');
      expect(publishedLog).toContain('<local-path>');
      expect(publishedLog).toContain('Bearer <redacted>');
      expect(publishedLog).not.toContain(tempDir);
      expect(publishedLog).not.toContain(secretToken);

      const smokeSource = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'android-smoke.js'), 'utf8');
      expect(smokeSource).not.toContain('["-s", device.serial, "logcat", "-c"]');
      expect(smokeSource).toContain('log("Saved Android bootstrap screenshot.")');
      expect(smokeSource).not.toContain('Saved screenshot to ${');
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('keeps crash diagnostics privacy-scoped to the app UID after its process exits', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-bootstrap-logcat-uid-'));
    const outputPath = path.join(tempDir, 'bootstrap-failure-logcat.txt');
    const capture = jest.fn()
      .mockReturnValueOnce(`package:${packageName} uid:10123\n`)
      .mockReturnValueOnce('')
      .mockReturnValueOnce('E/AndroidRuntime: app process exited\n');

    try {
      saveLogcat('adb', 'device-1', outputPath, {
        packageName,
        runCapture: capture,
      });

      expect(capture.mock.calls[2][1]).toEqual([
        '-s',
        'device-1',
        'logcat',
        '-d',
        '-v',
        'time',
        '--uid=10123',
        '-t',
        '800',
      ]);
      expect(fs.readFileSync(outputPath, 'utf8')).toContain('app process exited');
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it('fails closed instead of falling back to unfiltered device logs', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-ai-bootstrap-logcat-fail-'));
    const outputPath = path.join(tempDir, 'bootstrap-logcat.txt');
    try {
      expect(() => saveLogcat('adb', 'device-1', outputPath, {
        packageName,
        runCapture: jest.fn(() => ''),
      })).toThrow(/privacy-scoped bootstrap logcat/);
      expect(fs.existsSync(outputPath)).toBe(false);
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });
});


describe('CI build before emulator with immutable install artifact', () => {
  it('preserves the existing APK and stamps when prebuild inputs change on an install-only run', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../scripts/android-smoke.js'), 'utf8');
    const start = source.indexOf('function ensureAndroidNativeProject(');
    const body = source.slice(start, source.indexOf('\nfunction ', start));
    const mutate = jest.fn(() => { throw new Error('unexpected clean prebuild'); });
    const state = { digest: 'current-inputs' };
    const context = {
      projectRoot: '/fixture', apkVariant: 'release', androidBuildNodeEnv: 'production',
      androidBuildEnvironment: {}, activePrebuildStampPath: 'stamp', gradleWrapperPath: 'gradlew',
      collectPrebuildInputState: () => state, collectAndroidNativeProjectState: () => ({}),
      readJsonFile: () => ({}), shouldRunPrebuild: () => true,
      fs: { existsSync: () => true, rmSync: mutate }, runChecked: mutate, log: jest.fn(),
    };
    const ensure = require('vm').runInNewContext(`${body}\nensureAndroidNativeProject`, context);
    expect(() => ensure({ requireExistingBuild: true })).toThrow(/Refusing to regenerate/);
    expect(mutate).not.toHaveBeenCalled();
    context.shouldRunPrebuild = () => false;
    expect(ensure({ requireExistingBuild: true })).toBe(state);
  });

  const requiredLibraries = ['libllama.so', 'libpocket_anydoc.so'];
  const entries = requiredLibraries.map((name) => `lib/x86_64/${name}`);
  const setup = () => ({
    targetAbi: 'x86_64', requiredLibraries,
    ensureAndroidNativeProject: jest.fn(() => ({ digest: 'prebuild' })),
    collectNativeBuildInputState: jest.fn(() => ({ digest: 'unchanged-source' })),
    buildAndroidApk: jest.fn(), listZipEntries: jest.fn(() => entries),
    createFileFingerprint: jest.fn(() => ({ sha256: 'apk-hash', size: 42 })),
    writeBuildStamp: jest.fn(),
  });

  it('accepts explicit build-only mode without requesting an emulator', () => {
    expect(parseCliOptions(['--build-only', '--apk-variant', 'release', '--target-abi', 'x86_64', '--isolated-qa-install']))
      .toEqual(expect.objectContaining({ buildOnly: true, emulator: false, isolatedQaInstall: true }));
    expect(() => parseCliOptions(['--build-only', '--emulator'])).toThrow(/build-only/);
    expect(() => parseCliOptions(['--build-only', '--skip-build'])).toThrow(/build-only/);
  });

  it('stamps only artifact packaging and stable inputs, with no invented device ABI evidence', () => {
    const options = setup();
    const outcome = buildQaApkWithoutDevice('com.example.qa', options);
    expect(options.buildAndroidApk).toHaveBeenCalledWith('com.example.qa');
    expect(options.collectNativeBuildInputState).toHaveBeenCalledTimes(2);
    expect(options.writeBuildStamp).toHaveBeenCalledWith(
      { digest: 'unchanged-source' }, { sha256: 'apk-hash', size: 42 },
      expect.objectContaining({ validationScope: 'artifact-only', packagedAbis: ['x86_64'] }),
    );
    expect(outcome).not.toHaveProperty('supportedAbis');
    expect(outcome).not.toHaveProperty('device');
  });

  it('refuses to stamp inputs that changed during build', () => {
    const options = setup();
    options.collectNativeBuildInputState.mockReturnValueOnce({ digest: 'before' }).mockReturnValue({ digest: 'after' });
    expect(() => buildQaApkWithoutDevice('com.example.qa', options)).toThrow(/inputs changed/);
    expect(options.writeBuildStamp).not.toHaveBeenCalled();
  });

  it('keeps required-library and exact targeted ABI guards before offline stamping', () => {
    const options = setup();
    options.listZipEntries.mockReturnValue(['lib/x86_64/libllama.so']);
    expect(() => buildQaApkWithoutDevice('com.example.qa', options)).toThrow(/required native libraries/);
    expect(options.writeBuildStamp).not.toHaveBeenCalled();
    expect(evaluateTargetedApkPackaging({ targetAbi: 'x86_64', requiredLibraries,
      zipEntries: [...entries, 'lib/arm64-v8a/libllama.so'] }).canReuse).toBe(false);
    expect(() => evaluateTargetedApkPackaging({ targetAbi: 'universal', zipEntries: entries, requiredLibraries }))
      .toThrow(/explicit target ABI/);
  });

  it('fails closed on a stale artifact after emulator boot while retaining ordinary developer rebuild behavior', () => {
    const stale = { canReuse: false, reason: 'source fingerprint changed' };
    expect(() => assertImmutableBuildReuse(stale, true)).toThrow(/source fingerprint changed/);
    expect(() => assertImmutableBuildReuse(stale, false)).not.toThrow();
    expect(() => assertImmutableBuildReuse({ canReuse: true }, true)).not.toThrow();
  });

  it('distinguishes an unavailable device ABI query from failed APK entry inspection', () => {
    const deviceFailure = resolveDebugApkReuseDecision('unused', 'test', 'test.apk', {
      resolvePrimaryDeviceAbi: () => { throw new Error('private device payload'); }, log: jest.fn(),
    });
    expect(deviceFailure.inspectionStage).toBe('device-primary-abi');
    const zipFailure = resolveDebugApkReuseDecision('unused', 'test', 'test.apk', {
      resolvePrimaryDeviceAbi: () => 'x86_64', resolveDeviceSupportedAbis: () => ['x86_64'],
      listZipEntries: () => { throw new Error('private archive payload'); }, log: jest.fn(),
    });
    expect(zipFailure.inspectionStage).toBe('apk-entries');
    expect(zipFailure.supportedAbis).toEqual(['x86_64']);
  });

  it('writes bounded ABI metadata without private exception text and never masks the primary guard if writing fails', () => {
    const writeFileSync = jest.fn();
    writePreinstallAbiDiagnostic({ canReuse: false, inspectionStage: 'apk-entries',
      packagedAbis: ['x86_64', 'private-secret'], supportedAbis: ['x86_64'],
      reason: 'private secret path', missingEntries: ['private-secret'],
    }, 'post-build', { mkdirSync: jest.fn(), writeFileSync, log: jest.fn() });
    const diagnostic = JSON.parse(writeFileSync.mock.calls[0][1]);
    expect(diagnostic.inspectionStage).toBe('apk-entries');
    expect(diagnostic.packagedAbis).toEqual(['x86_64']);
    expect(JSON.stringify(diagnostic)).not.toContain('private');
    expect(() => writePreinstallAbiDiagnostic({}, 'post-build', {
      mkdirSync: () => { throw new Error('disk unavailable'); }, log: jest.fn(),
    })).not.toThrow();
  });
});

it('the real build-only entry branch returns before tool resolution or any connected-device action', async () => {
  const vm = require('vm');
  const source = fs.readFileSync(path.join(__dirname, '../../scripts/android-smoke.js'), 'utf8');
  const start = source.indexOf('async function main() {');
  const body = source.slice(start, source.indexOf('\nfunction ', start));
  const forbidden = jest.fn(() => { throw new Error('device access forbidden'); });
  const build = jest.fn();
  const context = { cliOptions: { buildOnly: true }, process: { env: { ANDROID_SERIAL: 'connected-device' } },
    projectRoot: '/test', buildTargetAbi: 'x86_64', androidBuildEnvironment: {},
    require: (name) => name.includes('phonemize') ? { applyPhonemizePatch: jest.fn() }
      : { setupLlamaHexagonSdk: async () => ({ env: {} }) },
    readExpoConfig: () => ({ packageName: 'test.qa' }), resolveAndroidQaApplicationId: () => 'test.qa',
    assertSmokeBuildOverrideContract: jest.fn(), buildQaApkWithoutDevice: build, log: jest.fn(),
    resolveAndroidTools: forbidden, runChecked: forbidden, pickConnectedDevice: forbidden,
    startEmulatorAndWait: forbidden, wakeAndUnlockDevice: forbidden, installDebugApk: forbidden,
  };
  vm.createContext(context);
  await vm.runInContext(`${body}\nmain();`, context);
  expect(build).toHaveBeenCalledWith('test.qa');
  expect(forbidden).not.toHaveBeenCalled();
});
