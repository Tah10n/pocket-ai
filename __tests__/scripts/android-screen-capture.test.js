const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildScreens, createCaptureContext, runCaptureSession } = require('../../scripts/android-screen-capture');

jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), spawnSync: jest.fn() }));

const serial = 'emulator-5554';
const xml = label => `<hierarchy><node text="${label}" bounds="[1,1][20,20]" /></hierarchy>`;
const inline = ['-s', serial, 'exec-out', 'uiautomator', 'dump', '/dev/tty'];

beforeEach(() => { spawnSync.mockReset(); });

function sessionContext() {
  return {
    serial, ensureAppVisible: jest.fn(), dismissDebuggerBanner: jest.fn(), tapAnyText: jest.fn(),
    expectText: jest.fn(), expectAnyText: jest.fn(), findAnyNodeNow: labels => ({ label: labels[0] }),
    openSettingsTab: jest.fn(), scrollToSetting: jest.fn(labels => ({ label: labels[0] })),
    captureScreenshot: jest.fn(() => { throw new Error('diagnostic unavailable'); }),
  };
}

it('reads a fresh inline hierarchy on each screen lookup without writing to shared storage', async () => {
  const ctx = createCaptureContext('adb', serial);
  spawnSync.mockReturnValueOnce({ status: 0, stdout: xml('Home') })
    .mockReturnValueOnce({ status: 0, stdout: xml('Settings') });
  await expect(ctx.findNodeNow('Home')).resolves.toMatchObject({ text: 'Home' });
  await expect(ctx.findNodeNow('Settings')).resolves.toMatchObject({ text: 'Settings' });
  expect(spawnSync.mock.calls.map(([, args]) => args)).toEqual([inline, inline]);
});

it('discards a partial hierarchy even if uiautomator reports success', async () => {
  const ctx = createCaptureContext('adb', serial);
  spawnSync.mockReturnValueOnce({ status: 0, stdout: xml('Old').replace('</hierarchy>', '') })
    .mockReturnValueOnce({ status: 0, stdout: xml('Current') });
  await expect(ctx.findNodeNow('Old')).resolves.toBeNull();
  expect(spawnSync.mock.calls.map(([, args]) => args)).toEqual([inline, inline]);
});

it('retries a truncated screencap instead of saving it as the screen sample', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  let direct = 0;
  spawnSync.mockImplementation((command, args) => {
    if (args[2] === 'exec-out' && args[3] === 'screencap') {
      direct += 1;
      return { status: 0, stdout: direct === 1 ? png.subarray(0, -1) : png };
    }
    return { status: args[3] === 'rm' ? 0 : 1, stderr: '' };
  });
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-screen-'));
  const target = path.join(output, 'home.png');
  try {
    fs.writeFileSync(target, 'previous sample');
    expect(createCaptureContext('adb', serial, output).captureScreenshot('home.png')).toBe(target);
    expect(fs.readFileSync(target)).toEqual(png);
    expect(fs.readdirSync(output)).toEqual(['home.png']);
    expect(direct).toBe(2);
  } finally {
    fs.rmSync(target, { force: true });
    fs.rmdirSync(output);
  }
});

it('preserves an existing screen sample when every new capture fails', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-screen-'));
  const target = path.join(output, 'home.png');
  spawnSync.mockReturnValue({ status: 1, stderr: 'capture failed' });
  try {
    fs.writeFileSync(target, 'previous sample');
    const ctx = createCaptureContext('adb', serial, output);
    expect(() => ctx.captureScreenshot('home.png')).toThrow(/capture/);
    expect(fs.readFileSync(target, 'utf8')).toBe('previous sample');
    expect(fs.readdirSync(output)).toEqual(['home.png']);
  } finally {
    fs.rmSync(target, { force: true });
    fs.rmdirSync(output);
  }
});

it.each(['startup', 'screen'])('replaces an outdated success report on a %s failure', async phase => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-screen-'));
  const target = path.join(output, 'latest-report.json');
  const failure = new Error('connection lost');
  const context = sessionContext();
  const open = () => {
    if (phase === 'startup') throw failure;
    return context;
  };
  const screens = [{ id: 'home', run: async () => { throw failure; } }];
  try {
    fs.writeFileSync(target, JSON.stringify({ status: 'captured', screenCount: 1 }));
    await expect(runCaptureSession(screens, open, output)).rejects.toBe(failure);
    const report = JSON.parse(fs.readFileSync(target, 'utf8'));
    expect(report).toMatchObject({ status: 'failed', error: failure.message });
    if (phase === 'screen') {
      expect(report.results).toMatchObject([{
        id: 'home', status: 'failed', error: failure.message, screenshotPath: null,
        screenshotError: 'diagnostic unavailable',
      }]);
    } else {
      expect(report).toMatchObject({ serial: null, screenCount: 0, results: [] });
    }
  } finally {
    fs.rmSync(target, { force: true });
    fs.rmdirSync(output);
  }
});

it.each([
  ['Theme Mode', '[37,194][1043,31]', 'swipeDown'],
  ['Language', '[37,194][1043,31]', 'swipeDown'],
  ['Язык', '[37,30][1043,160]', 'swipeDown'],
  ['Hugging Face Token', '[37,2130][1043,2330]', 'swipeUp'],
  ['Hugging Face Token', '[0,0][0,0]', 'swipeUp'],
])('reveals the %s row from %s without waiting for a different setting', async (label, covered, swipe) => {
  const frame = bounds => ({ status: 0, stdout: `<hierarchy>
    <node bounds="[0,0][1080,2400]" />
    <node resource-id="settings-header" bounds="[0,63][1080,192]" />
    <node resource-id="bottom-tab-settings" selected="true" bounds="[810,2143][1080,2380]" />
    <node resource-id="settings-screen-content" bounds="[0,194][1080,2143]" />
    <node text="${label}" bounds="${bounds}" />
  </hierarchy>` });
  spawnSync.mockReturnValueOnce(frame(covered)).mockReturnValueOnce(frame('[37,462][1043,670]'));
  const ctx = createCaptureContext('adb', serial);
  ctx.swipeDown = jest.fn();
  ctx.swipeUp = jest.fn();
  const row = await ctx.scrollToSetting([label]);
  expect(row).toMatchObject({ label, node: { bounds: { centerY: 566 } } });
  expect(ctx[swipe]).toHaveBeenCalledTimes(1);
  expect(spawnSync).toHaveBeenCalledTimes(2);
});

it('reverses at the end of Settings even while memory bar widths keep changing', async () => {
  const ctx = createCaptureContext('adb', serial);
  ctx.swipeDown = jest.fn();
  ctx.swipeUp = jest.fn();
  let width = 200;
  spawnSync.mockImplementation(() => ({ status: 0, stdout: `<hierarchy>
    <node bounds="[0,0][1080,2400]" />
    <node resource-id="settings-header" bounds="[0,63][1080,192]" />
    <node resource-id="bottom-tab-settings" selected="true" bounds="[810,2143][1080,2380]" />
    <node resource-id="settings-screen-content" bounds="[0,194][1080,2143]" />
    <node resource-id="settings-memory-used-fill" bounds="[67,792][${width++},815]" />
    ${ctx.swipeUp.mock.calls.length ? '<node text="Theme Mode" bounds="[37,540][1043,640]" />' : ''}
  </hierarchy>` }));
  await expect(ctx.scrollToSetting(['Theme Mode', 'Тема'])).resolves.toMatchObject({ label: 'Theme Mode' });
  expect(ctx.swipeDown.mock.calls.length).toBeLessThanOrEqual(2);
  expect(ctx.swipeUp).toHaveBeenCalledTimes(1);
});

it.each([
  ['presets', 'presets', locale => locale.presets.addPreset],
  ['legal', 'privacyDisclosures', locale => locale.legal.introTitle],
  ['storage', 'storageManager', locale => locale.storageManager.actionsTitle],
])('navigates to %s with the current Settings row and verifies distinct destination text', async (id, key, marker) => {
  const locales = [require('../../src/i18n/locales/en.json'), require('../../src/i18n/locales/ru.json')];
  const ctx = sessionContext();
  await buildScreens().find(screen => screen.id === id).run(ctx);
  expect(ctx.scrollToSetting).toHaveBeenCalledWith(locales.map(locale => locale.settings[key]));
  expect(ctx.tapAnyText).toHaveBeenCalledWith([locales[0].settings[key]], { clearOfBottomOverlay: true });
  expect(ctx.expectAnyText).toHaveBeenCalledWith(locales.map(marker));
});

it('captures Settings where it opens, with the memory reading visible before scrolling', async () => {
  const ctx = sessionContext();
  const locales = [require('../../src/i18n/locales/en.json'), require('../../src/i18n/locales/ru.json')];
  await buildScreens().find(screen => screen.id === 'settings').run(ctx);
  expect(ctx.openSettingsTab).toHaveBeenCalled();
  expect(ctx.expectAnyText).toHaveBeenCalledWith(locales.map(locale => locale.settings.memoryTitle));
  expect(ctx.scrollToSetting).not.toHaveBeenCalled();
});

it('uses the token row and its destination without requiring the theme heading to stay visible', async () => {
  const ctx = sessionContext();
  await buildScreens().find(screen => screen.id === 'huggingface-token').run(ctx);
  expect(ctx.openSettingsTab).toHaveBeenCalled();
  expect(ctx.scrollToSetting).toHaveBeenCalledWith(['Hugging Face Token', 'Токен Hugging Face']);
  expect(ctx.tapAnyText).toHaveBeenCalledWith(['Hugging Face Token'], { clearOfBottomOverlay: true });
  expect(ctx.expectText).toHaveBeenCalledWith('Access token');
  expect(ctx.expectText).not.toHaveBeenCalledWith('Theme Mode');
});

it('returns to the original Russian setting after a capture fails on a different route', async () => {
  const ctx = sessionContext();
  let language = 'Язык';
  ctx.scrollToSetting.mockImplementation(labels => {
    expect(labels).toContain(language);
    return { label: language };
  });
  ctx.tapAnyText.mockImplementation(labels => {
    expect(labels).toEqual([language]);
    language = language === 'Язык' ? 'Language' : 'Язык';
  });
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-screen-'));
  const screens = [{ id: 'home', run: async () => {
    expect(language).toBe('Language');
    throw new Error('sample failed');
  } }];
  try {
    await expect(runCaptureSession(screens, () => ctx, output)).rejects.toThrow('sample failed');
    expect(ctx.openSettingsTab).toHaveBeenCalledTimes(2);
    expect(ctx.tapAnyText).toHaveBeenCalledTimes(2);
    expect(language).toBe('Язык');
  } finally {
    fs.rmSync(path.join(output, 'latest-report.json'), { force: true });
    fs.rmdirSync(output);
  }
});
