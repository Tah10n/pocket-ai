// Compile the installed NeuTTS formatter, RN mask, llama grammar sampler and TTS guards.
// Run in a developer shell: CXX=clang++ node scripts/check-neutts-grammar.js
// Windows: a Visual Studio developer shell with CXX=cl is also supported.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SOURCE_PATCHES, BUILD_FILES, hashSource } = require('../patches/llama-rn-0.13.0');
const root = path.resolve(__dirname, '../node_modules/llama.rn');

function pinned(relative) {
  const source = fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/gu, '\n');
  const patch = SOURCE_PATCHES.find(item => item.source === relative);
  if (hashSource(source) !== (patch ? patch.afterSha256 : BUILD_FILES[relative])) {
    throw new Error('Unknown native test input fingerprint: ' + relative);
  }
  return source;
}
function extract(source, begin, end, includeEnd = false) {
  const start = source.indexOf(begin);
  const stop = source.indexOf(end, start);
  if (start < 0 || stop <= start) throw new Error('Native extraction boundary missing: ' + begin);
  return source.slice(start, stop + (includeEnd ? end.length : 0));
}
function nativeFunction(source, signature) {
  return extract(source, signature, '\n}', true);
}
function fixture(name, sections) {
  let text = fs.readFileSync(path.join(__dirname, '../__tests__/fixtures', name + '-main.cpp'), 'utf8');
  for (const [marker, code] of Object.entries(sections)) {
    if (!text.includes('// ' + marker)) throw new Error('Missing native test section: ' + marker);
    text = text.replace('// ' + marker, () => code);
  }
  return text;
}

const parser = pinned('vendor/llama.cpp/src/llama-grammar.cpp');
const sampler = pinned('vendor/llama.cpp/src/llama-sampler.cpp');
const family = pinned('vendor/codec.cpp/common/audio_lm_family.cpp');
const tokens = pinned('vendor/codec.cpp/common/audio_lm_family_token.cpp');
const tts = pinned('cpp/rn-tts.cpp');
pinned('vendor/llama.cpp/src/llama-grammar.h');
pinned('vendor/llama.cpp/src/llama-vocab.h');
pinned('vendor/codec.cpp/include/codec_audio_lm.h');
pinned('vendor/codec.cpp/common/audio_lm_family.h');

const grammar = fixture('neutts-grammar', {
  LLAMA_GRAMMAR: parser,
  GRAMMAR_SAMPLER: extract(sampler, 'struct llama_sampler_grammar {', '// Fwd declare to break reset --> init_impl'),
  NEUTTS_MASK: nativeFunction(pinned('vendor/llama.cpp/common/sampling.cpp'), 'static bool common_neutts_mask('),
  VOCAB_PIECE: nativeFunction(family, 'std::string alm_vocab::piece('),
  VOCAB_FIND: nativeFunction(family, 'int32_t alm_vocab::find_piece('),
  MIN_LENGTH_GRAMMAR: nativeFunction(family, 'std::string alm_min_length_grammar('),
  NEU_RANGE: nativeFunction(tokens, 'bool neutts_range('),
  NEU_FORMAT: extract(tokens, '    bool tts_format(const alm_tts_request & req,', '\n    }', true),
  ALLOWED_MASK: extract(tts, '    if (f.n_allowed > 0) {', '\n    llama_rn_audio_completion_result res;'),
});
const limits = fixture('tts-generation-limits', {
  META_STRING: nativeFunction(tts, 'std::string meta_string('),
  GENERATION_CHECK: extract(tts, 'static constexpr size_t RN_TTS_MAX_PCM_SAMPLES', 'void llama_rn_context_tts::collectGeneration()'),
  PCM_CHECK: extract(tts, '    if (rate <= 0 || rate > 48000', '    return pcm;'),
});

const compiler = process.env.CXX || (process.platform === 'win32' ? 'cl' : 'c++');
const msvc = /(^|[/\\])(?:clang-)?cl(?:\.exe)?$/iu.test(compiler);
const includes = ['llama.cpp/src', 'llama.cpp/include', 'llama.cpp/ggml/include', 'codec.cpp/include', 'codec.cpp/common']
  .map(dir => (msvc ? '/I' : '-I') + path.join(root, 'vendor', dir));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-neu-grammar-'));
function run(executable, args) {
  const result = spawnSync(executable, args, { cwd: temp, encoding: 'utf8', timeout: 60000, windowsHide: true });
  console.log(JSON.stringify({ purpose: 'native-grammar-regression', pid: result.pid, executable: path.basename(executable), status: result.status, signal: result.signal }));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Native grammar regression command failed: ' + result.status);
}
function compileAndRun(name, body) {
  const source = path.join(temp, name + '.cpp');
  const output = path.join(temp, process.platform === 'win32' ? name + '.exe' : name);
  fs.writeFileSync(source, body);
  run(compiler, msvc
    ? ['/nologo', '/utf-8', '/EHsc', '/std:c++17', '/Od', ...includes, source, '/Fe:' + output]
    : ['-std=c++17', '-O0', ...includes, source, '-o', output]);
  run(output, []);
}
try {
  compileAndRun('grammar', grammar);
  compileAndRun('limits', limits);
} finally {
  // Exact uniquely allocated test directory only; includes compiler object/executable.
  fs.rmSync(temp, { recursive: true, force: true });
}
