const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createCaptureContext, runCaptureSession } = require('../../scripts/android-screen-capture');

jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), spawnSync: jest.fn() }));

const serial = 'emulator-5554';
const xml = label => `<hierarchy><node text="${label}" bounds="[1,1][20,20]" /></hierarchy>`;
const inline = ['-s', serial, 'exec-out', 'uiautomator', 'dump', '/dev/tty'];

beforeEach(() => { spawnSync.mockReset(); });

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
  const context = {
    serial, ensureAppVisible: jest.fn(), dismissDebuggerBanner: jest.fn(), tapAnyText: jest.fn(),
    expectText: jest.fn(), expectAnyText: jest.fn(), findAnyNodeNow: labels => ({ label: labels[0] }),
    captureScreenshot: jest.fn(() => { throw new Error('diagnostic unavailable'); }),
  };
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
