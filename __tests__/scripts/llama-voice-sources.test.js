const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VERSION } = require('../../patches/llama-rn-0.13.0');
const { SPEECH_FILES, LEGACY_FILES, verifyLlamaVoiceSources } = require('../../patches/verify-llama-voices');

const installed = path.resolve(__dirname, '../../node_modules/llama.rn');
const layouts = ['lib/commonjs', 'lib/module'];
const sources = [
  'src/tts.ts',
  ...layouts.flatMap(dir => [dir + '/tts.js', dir + '/tts.js.map', dir + '/index.js.map']),
];
const legacy = [
  'src/tts-voices.ts',
  'lib/typescript/tts-voices.d.ts',
  ...layouts.flatMap(dir => [dir + '/tts-voices.js', dir + '/tts-voices.js.map']),
];

describe('pinned llama.rn voice sources', () => {
  let root;
  let fixture;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-voice-sources-'));
    fixture = path.join(root, 'node_modules/llama.rn');
    for (const relative of sources) {
      const target = path.join(fixture, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(installed, relative), target);
    }
    fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ version: VERSION }));
  });
  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('checks the installed source, both JS layouts and embedded map content without rewriting them', () => {
    expect(Object.keys(SPEECH_FILES).sort()).toEqual([...sources].sort());
    expect([...LEGACY_FILES].sort()).toEqual([...legacy].sort());
    const write = jest.spyOn(fs, 'writeFileSync');
    try {
      expect(verifyLlamaVoiceSources()).toEqual(SPEECH_FILES);
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
    for (const relative of sources) {
      const text = fs.readFileSync(path.join(installed, relative), 'utf8');
      expect(text).not.toMatch(/NEUTTS_(?:JO|DAVE|GRETA|JULIETTE)|tts-voices/u);
    }
  });

  it.each(legacy)('rejects a stale reference voice asset at %s without sanitizing it', relative => {
    const target = path.join(fixture, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'synthetic legacy asset');
    expect(() => verifyLlamaVoiceSources(root)).toThrow(/Legacy voice data is present/u);
    expect(fs.readFileSync(target, 'utf8')).toBe('synthetic legacy asset');
  });

  it.each(sources)('allows normalized line endings but rejects any other drift in %s', relative => {
    const target = path.join(fixture, relative);
    const crlf = fs.readFileSync(target, 'utf8').replace(/\r?\n/gu, '\r\n');
    fs.writeFileSync(target, crlf);
    expect(verifyLlamaVoiceSources(root)).toEqual(SPEECH_FILES);
    fs.appendFileSync(target, ' ');
    expect(() => verifyLlamaVoiceSources(root)).toThrow('Unexpected llama.rn voice source: ' + relative);
    expect(fs.readFileSync(target, 'utf8')).toBe(crlf + ' ');
  });

  it('rejects mismatched package versions even with the expected sources', () => {
    fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ version: '0.13.1' }));
    expect(() => verifyLlamaVoiceSources(root)).toThrow(/Unexpected installed voice source version/u);
  });
});
