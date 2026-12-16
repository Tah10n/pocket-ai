// Compile the exact guarded audio decoder with the pinned real miniaudio.
// No model, device, decoder mock or source-string-only acceptance.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BUILD_FILES, SOURCE_PATCHES, hashSource } = require('../patches/llama-rn-0.13.0');
const relative = 'vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp';
const miniaudioRelative = 'vendor/llama.cpp/vendor/miniaudio/miniaudio.h';
function stackLayoutSource(llamaRoot) {
  // Exercise the installed graph's integer layout calculation before any tensor allocation.
  const dir = 'vendor/llama.cpp/tools/mtmd/';
  const read = (name) => {
    const file = dir + name;
    const text = fs.readFileSync(path.join(llamaRoot, file), 'utf8').replace(/\r\n/gu, '\n');
    const expected = BUILD_FILES[file] ?? SOURCE_PATCHES.find(item => item.source === file)?.afterSha256;
    if (hashSource(text) !== expected) throw new Error('Unknown audio stack fingerprint: ' + name);
    return text;
  };
  const align = read('mtmd-impl.h').match(/^#define MTMD_ALIGN\(.+$/mu)?.[0];
  const graph = read('mtmd-graph.cpp');
  const start = graph.indexOf('const int64_t stride =', graph.indexOf('mtmd_graph::build_stack('));
  const end = graph.indexOf('if (pad > 0)', start);
  if (!align || start < 0 || end < start) throw new Error('Missing audio stack layout calculation.');
  return align + '\n' + graph.slice(start, end).trim() + '\n#undef MTMD_ALIGN';
}
function nativeFixture(source, header, llamaRoot) {
  const start = source.indexOf('static bool decode_audio_from_buf(');
  const end = source.indexOf('} // namespace audio_helpers', start);
  if (start < 0 || end < start) throw new Error('Audio decoder extraction boundary missing.');
  return fs.readFileSync(path.join(__dirname, '../__tests__/fixtures/audio-input-decoder-main.cpp'), 'utf8')
    .replace('// MINIAUDIO_HEADER', () => '#include ' + JSON.stringify(header.replace(/\\/gu, '/')))
    .replace('// AUDIO_STACK_LAYOUT', () => stackLayoutSource(llamaRoot))
    .replace('// AUDIO_DECODER', () => source.slice(start, end));
}
function run(llamaRoot = path.join(__dirname, '../node_modules/llama.rn'), fixtures = []) {
  const source = fs.readFileSync(path.join(llamaRoot, relative), 'utf8').replace(/\r\n/gu, '\n');
  const patch = SOURCE_PATCHES.find(item => item.source === relative);
  if (!patch || hashSource(source) !== patch.afterSha256) {
    throw new Error('Unknown audio decoder input fingerprint.');
  }
  const header = path.resolve(llamaRoot, miniaudioRelative);
  if (hashSource(fs.readFileSync(header, 'utf8')) !== BUILD_FILES[miniaudioRelative]) throw new Error('Unknown miniaudio fingerprint.');
  if (fixtures.length > 3) throw new Error('At most three external fixtures are allowed.');
  for (const file of fixtures) {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size < 1 || stat.size > 25 * 1024 * 1024) throw new Error('External fixture size/type is invalid.');
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-audio-decoder-'));
  const compiler = process.env.CXX || (process.platform === 'win32' ? 'cl' : 'c++');
  const msvc = /(^|[/\\])(?:clang-)?cl(?:\.exe)?$/iu.test(compiler);
  const output = path.join(temp, process.platform === 'win32' ? 'decode.exe' : 'decode');
  const sourcePath = path.join(temp, 'decode.cpp');
  const invoke = (executable, args) => {
    const result = spawnSync(executable, args, { cwd: temp, windowsHide: true, encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024 });
    console.log(JSON.stringify({ executable: path.basename(executable), pid: result.pid, status: result.status }));
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error || result.status !== 0) throw new Error('Audio native regression failed (' + result.status + '): ' + (result.error?.message || 'see output'));
  };
  try {
    fs.writeFileSync(sourcePath, nativeFixture(source, header, llamaRoot));
    invoke(compiler, msvc ? ['/nologo', '/utf-8', '/EHsc', '/std:c++17', '/Od', sourcePath, '/Fe:' + output]
      : ['-std=c++17', '-O0', sourcePath, '-o', output, ...(process.platform === 'linux' ? ['-lpthread', '-ldl', '-lm'] : [])]);
    invoke(output, fixtures.map(file => path.resolve(file)));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
if (require.main === module) run(process.argv[2], process.argv.slice(3));
module.exports = { nativeFixture, run };
