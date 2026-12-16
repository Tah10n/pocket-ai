const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { sync: globSync } = require('glob');
const {
  BUILD_FILES, SOURCE_PATCHES, VERSION, hashSource, patchLlamaBridge, applyReplacements,
} = require('../../patches/llama-rn-0.13.0');
const { copyLlamaPatchSources } = require('../fixtures/llama-native-patch');
const { collectPrebuildInputState } = require('../../scripts/android-build-provenance');

const SOURCE = 'cpp/jsi/RNLlamaJSI.cpp';
const PARAMS_SOURCE = 'cpp/jsi/JSIParams.cpp';
const CLOCK_SOURCE = 'vendor/llama.cpp/common/chat.cpp';
const COMPLETION_SOURCE = 'cpp/rn-completion.cpp';
const SAMPLING_SOURCE = 'vendor/llama.cpp/common/sampling.cpp';
const GRAMMAR_SOURCE = 'vendor/llama.cpp/src/llama-grammar.cpp';
const patchFor = source => SOURCE_PATCHES.find(patch => patch.source === source);

function expectInOrder(source, ...needles) {
  let previous = -1;
  for (const needle of needles) {
    const index = source.indexOf(needle, previous + 1);
    expect({ needle, found: index > previous }).toEqual({ needle, found: true });
    previous = index;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

describe('pinned llama.rn bridge and native runtime', () => {
  let root;
  const read = relative => fs.readFileSync(path.join(root, 'node_modules/llama.rn', relative), 'utf8');
  let sourcePath;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-llama-patch-'));
    sourcePath = path.join(root, 'node_modules/llama.rn', SOURCE);
    const dependencies = { 'llama.rn': VERSION };
    writeJson(path.join(root, 'package.json'), { dependencies });
    writeJson(path.join(root, 'package-lock.json'), {
      packages: { '': { dependencies }, 'node_modules/llama.rn': { version: VERSION } },
    });
    writeJson(path.join(root, 'node_modules/llama.rn/package.json'), { version: VERSION });
    copyLlamaPatchSources(root, { pristine: true });
  });
  afterEach(() => {
    // Only the exact temporary directory allocated by this test is removed.
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('returns an interruption without requesting audio from a codec with no frames', () => {
    patchLlamaBridge(root);
    expect(read('cpp/rn-completion.h')).toContain('std::atomic<bool> is_interrupted{false};');
    expectInOrder(read('cpp/jsi/JSICompletion.h'),
      'const bool interrupted = c.is_interrupted.load();',
      'res["interrupted"] = interrupted;',
      'if (!interrupted && ctx->isVocoderEnabled() && ctx->tts_wrapper != nullptr) {',
      'tts->collectGeneration();',
      'result.audio_tokens = tts->audio_tokens;',
      'result.audio_latents = tts->audio_latents;');
  });

  it('pins every input and output and checks all bytes again after installation', () => {
    const sources = Object.fromEntries(SOURCE_PATCHES.map(patch => [patch.source, patch.afterSha256]));
    expect(Object.keys(sources)).toHaveLength(SOURCE_PATCHES.length);
    for (const patch of SOURCE_PATCHES) expect(hashSource(read(patch.source))).toBe(patch.beforeSha256);
    expect(patchLlamaBridge(root)).toEqual({ status: 'applied', sources });
    for (const patch of SOURCE_PATCHES) expect(hashSource(read(patch.source))).toBe(patch.afterSha256);
    expect(patchLlamaBridge(root, { check: true })).toEqual({ status: 'already-applied', sources });
    expect(patchLlamaBridge(root)).toEqual({ status: 'already-applied', sources });
  });

  it.each(['pristine', 'applied'])('preflights every %s source and build input before writing', state => {
    if (state === 'applied') patchLlamaBridge(root);
    const write = jest.spyOn(fs, 'writeFileSync');
    try {
      for (const relative of [...SOURCE_PATCHES.map(patch => patch.source), ...Object.keys(BUILD_FILES)]) {
        const file = path.join(root, 'node_modules/llama.rn', relative);
        const original = read(relative);
        fs.writeFileSync(file, original + '\n// unexpected change\n');
        write.mockClear();
        const reason = patchFor(relative) ? 'source fingerprint mismatch: ' : 'build-source contract drift: ';
        expect(() => patchLlamaBridge(root)).toThrow(reason + relative);
        expect(write).not.toHaveBeenCalled();
        fs.writeFileSync(file, original);
      }
    } finally {
      write.mockRestore();
    }
  });

  it('fails before any write on an incorrect output hash late in a mixed installation', () => {
    const first = SOURCE_PATCHES[0];
    fs.writeFileSync(path.join(root, 'node_modules/llama.rn', first.source),
      applyReplacements(read(first.source), first.replacements));
    const last = SOURCE_PATCHES[SOURCE_PATCHES.length - 1];
    const original = last.afterSha256;
    const write = jest.spyOn(fs, 'writeFileSync');
    try {
      last.afterSha256 = '0'.repeat(64);
      expect(() => patchLlamaBridge(root)).toThrow(/output fingerprint mismatch/u);
      expect(write).not.toHaveBeenCalled();
    } finally {
      last.afterSha256 = original;
      write.mockRestore();
    }
  });

  it('rejects both missing and ambiguous replacement anchors', () => {
    const [before, after] = patchFor(SOURCE).replacements[0];
    for (const text of ['', before + before]) {
      expect(() => applyReplacements(text, [[before, after]])).toThrow(/anchor is not unique/u);
    }
  });

  it('rejects unknown installed source while constructing protected test fixtures', () => {
    const installed = path.resolve(__dirname, '../../node_modules/llama.rn/cpp/rn-llama.cpp');
    const readOriginal = fs.readFileSync;
    const spy = jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) => path.resolve(String(file)) === installed
      ? readOriginal(file, ...args) + '\n// unknown installed source\n' : readOriginal(file, ...args));
    try {
      expect(() => copyLlamaPatchSources(root, { pristine: true })).toThrow(/Unknown installed llama.rn fixture source: cpp\/rn-llama\.cpp/u);
    } finally {
      spy.mockRestore();
    }
  });

  it('fails read-only verification for a pristine installation without modifying it', () => {
    const original = fs.readFileSync(sourcePath);
    expect(() => patchLlamaBridge(root, { check: true })).toThrow(/bridge patch is missing/);
    expect(fs.readFileSync(sourcePath)).toEqual(original);
  });

  it('accepts CRLF with exact normalized fingerprints and preserves line endings', () => {
    fs.writeFileSync(sourcePath, fs.readFileSync(sourcePath, 'utf8').replace(/\n/gu, '\r\n'));
    patchLlamaBridge(root);
    const patched = fs.readFileSync(sourcePath, 'utf8');
    expect(hashSource(patched)).toBe(patchFor(SOURCE).afterSha256);
    expect(patched.replace(/\r\n/gu, '')).not.toContain('\n');
  });

  it.each(['manifest', 'installed', 'lock-root', 'lock-package'])('rejects a wrong %s version before mutation', (target) => {
    const file = path.join(root, target === 'manifest' ? 'package.json'
      : target === 'installed' ? 'node_modules/llama.rn/package.json' : 'package-lock.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (target === 'manifest') json.dependencies['llama.rn'] = `^${VERSION}`;
    else if (target === 'installed') json.version = '0.13.1';
    else if (target === 'lock-root') json.packages[''].dependencies['llama.rn'] = '0.13.1';
    else json.packages['node_modules/llama.rn'].version = '0.13.1';
    writeJson(file, json);
    expect(() => patchLlamaBridge(root)).toThrow(/requires exactly llama.rn/);
    expect(hashSource(fs.readFileSync(sourcePath, 'utf8'))).toBe(patchFor(SOURCE).beforeSha256);
  });

  it('repairs a mixed installation without changing other sources or the DAC encoder', () => {
    const relative = 'vendor/codec.cpp/src/models/dac.cpp';
    const file = path.join(root, 'node_modules/llama.rn', relative);
    const original = fs.readFileSync(file, 'utf8');
    patchLlamaBridge(root);
    const patched = fs.readFileSync(file, 'utf8');
    const others = SOURCE_PATCHES.filter(entry => entry.source !== relative).map(entry => {
      const other = path.join(root, 'node_modules/llama.rn', entry.source);
      return [other, fs.readFileSync(other)];
    });
    fs.writeFileSync(file, original);
    expect(() => patchLlamaBridge(root, { check: true })).toThrow(/patch is missing/u);
    expect(patchLlamaBridge(root).status).toBe('applied');
    expect(fs.readFileSync(file, 'utf8')).toBe(patched);
    expect(patchLlamaBridge(root).status).toBe('already-applied');
    for (const [other, bytes] of others) expect(fs.readFileSync(other)).toEqual(bytes);
    const patch = SOURCE_PATCHES.find(entry => entry.source === relative);
    expect(hashSource(patched)).toBe(patch.afterSha256);
    for (const threads of ['requested_threads', 'params.n_threads']) {
      expectInOrder(patched, threads + ' > 0 ? ' + threads, ': (ctx->n_threads);', 'codec_graph_compute(ctx, entry, n_threads, &err)');
    }
    expect(patched).toContain('params.n_threads);');
    let reversed = patched;
    for (const [before, after] of [...patch.replacements].reverse()) reversed = reversed.replace(after, () => before);
    expect(reversed).toBe(original);
    // No init, encoder, model default or other codec change is part of this fix.
    expect(patched.slice(patched.indexOf('enum codec_status codec_dac_encode(')))
      .toBe(original.slice(original.indexOf('enum codec_status codec_dac_encode(')));
    expect(patched.slice(0, patched.indexOf('static enum codec_status codec_dac_decode_tokens_graph(')))
      .toBe(original.slice(0, original.indexOf('static enum codec_status codec_dac_decode_tokens_graph(')));
  });

  it('gives persistent Android media workers the selected cores without unpinning text decoding', () => {
    patchLlamaBridge(root);
    const wrapper = read('cpp/rn-mtmd.hpp');
    const guard = wrapper.slice(wrapper.indexOf('class mtmd_pool_affinity_scope'), wrapper.indexOf('// MTMD context structure'));
    expectInOrder(guard,
      '!cpu.strict_cpu || !cpu.mask_valid || cpu.n_threads < 2',
      'i < GGML_MAX_N_THREADS && i < CPU_SETSIZE', 'if (cpu.cpumask[i]) CPU_SET(i, &requested);',
      'CPU_COUNT(&requested) < 2', 'sched_getaffinity(0, sizeof(saved), &saved) != 0', 'CPU_COUNT(&saved) != 1',
      'restore = sched_setaffinity(0, sizeof(requested), &requested) == 0;',
      '~mtmd_pool_affinity_scope()', 'if (restore) sched_setaffinity(0, sizeof(saved), &saved);', '#endif');
    expect(wrapper).toContain([
      '    {',
      '#if defined(__ANDROID__)',
      '        mtmd_pool_affinity_scope pool_affinity(params.cpuparams);',
      '#endif',
      '        mtmd_ctx = mtmd_init_from_file(mmproj_path.c_str(), model, mtmd_params);',
      '    }',
      '    if (mtmd_ctx == nullptr) {',
    ].join('\n'));
    expect(wrapper.match(/mtmd_pool_affinity_scope pool_affinity/g)).toHaveLength(1);
  });

  it('aligns stacked audio to whole tokens for arbitrary embedding widths, including UltraVox', () => {
    patchLlamaBridge(root);
    const mtmd = 'vendor/llama.cpp/tools/mtmd/';
    const graph = read(mtmd + 'mtmd-graph.cpp');
    const stack = graph.slice(graph.indexOf('mtmd_graph::build_stack('), graph.indexOf('mtmd_graph::build_suffix('));
    expectInOrder(stack, 'int64_t(n_embed) * stack_factor', 'MTMD_ALIGN(total_elements, stride)',
      'pad = padded_len - total_elements', 'ggml_pad(ctx0, cur, pad', 'padded_len / stride');
    expect(stack).not.toContain('GGML_PAD');
    expect(read(mtmd + 'mtmd-model.cpp')).toContain('MTMD_ALIGN(n_patches, proj_stack_factor)');
    expect(read(mtmd + 'models/whisper-enc.cpp')).toContain('build_stack(cur, hparams.proj_stack_factor, n_embd)');
  });

  it('returns media shape errors before reading back an incompatible embedding tensor', () => {
    patchLlamaBridge(root);
    const sub = read('vendor/llama.cpp/tools/mtmd/mtmd-subcontext.cpp');
    const encode = sub.slice(sub.indexOf('if (n_tokens_out != expected_n_tokens_out)'));
    const copy = 'ggml_backend_tensor_get(embeddings, out_batch_embd.data()';
    expectInOrder(encode, 'expected output %d tokens', 'return false;',
      'out_batch_embd.size() != (size_t)ggml_nelements(embeddings)', 'return false;', copy);
    expect(encode.slice(0, encode.indexOf(copy))).not.toContain('GGML_ABORT');
    expectInOrder(read('vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp'), 'ret = mtmd_encode_chunk(ctx, chunk);',
      'if (ret != 0)', 'return ret;', 'mtmd_get_output_embd(ctx)');
    expectInOrder(read('cpp/rn-mtmd.hpp'), 'mtmd_helper_eval_chunk_single(', 'if (res != 0)',
      'mtmd_input_chunks_free(chunks);', 'throw std::runtime_error("Failed to evaluate chunks")');
  });

  it('bounds actual input decoder allocations and rejects truncated/nonfinite PCM before bitmap publication', () => {
    patchLlamaBridge(root);
    const source = fs.readFileSync(path.join(root, 'node_modules/llama.rn/vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp'), 'utf8');
    const decode = source.slice(source.indexOf('static bool decode_audio_from_buf('), source.indexOf('} // namespace audio_helpers'));
    const inputLimit = Number(decode.match(/max_input_bytes = (\d+) \* 1024 \* 1024/u)[1]) * 1024 * 1024;
    const frameLimit = Number(decode.match(/max_pcm_frames = (\d+) \* 1024 \* 1024/u)[1]) * 1024 * 1024;
    // Execute the real C++ numeric guard expressions, whose syntax is also JavaScript.
    const inputGuard = decode.match(/if \((len > max_input_bytes)\)/u)[1];
    const frameGuard = decode.match(/if \((frame_count > max_pcm_frames)\)/u)[1];
    for (const [bytes, rejected] of [[25 * 1024 * 1024, false], [25 * 1024 * 1024 + 1, true]]) {
      expect(vm.runInNewContext(inputGuard, { len: bytes, max_input_bytes: inputLimit })).toBe(rejected);
    }
    for (const [frames, rejected] of [[140 * 16000, false], [40 * 16000, false],
      [8 * 1024 * 1024, false], [8 * 1024 * 1024 + 1, true], [0xffffffff, true]]) {
      expect(vm.runInNewContext(frameGuard, { frame_count: frames, max_pcm_frames: frameLimit })).toBe(rejected);
    }
    expectInOrder(decode, 'len > max_input_bytes', 'uint64_t(u32(buf_in + 4)) + 8 != len',
      '++chunks > 4096 || len - offset < 8', 'size > len - offset || (size & 1) > len - offset - size',
      'source_channels < 1 || source_channels > 2', 'rate < 8000 || rate > 192000',
      'alignment == 0 || have_data || size == 0 || size % alignment != 0',
      'if (!have_data || alignment == 0) invalid();', 'ma_decoder_init_memory(');
    expect(decode.indexOf('frame_count > max_pcm_frames')).toBeLessThan(decode.indexOf('pcmf32_mono.resize('));
    expect(decode).toContain('result != MA_SUCCESS || frame_count == 0');
    expect(decode).toContain('frames_read == 0 || frames_read > frame_count');
    expect(decode).toContain('extra_frames != 0 || result != MA_AT_END');
    expect(decode).toContain('source_cursor != source_length');
    expect(decode).toContain('pcmf32_mono.resize(static_cast<size_t>(frames_read))');
    expect(decode).toContain('!std::isfinite(sample)');
    expect(decode).toContain('~decoder_guard() { ma_decoder_uninit(value); }');
    expect(decode).toContain('audio_decoder_duration_limit');
    const file = source.slice(source.indexOf('mtmd_helper_bitmap_wrapper mtmd_helper_bitmap_init_from_file('));
    expect(file.indexOf('audio_helpers::is_audio_file(')).toBeLessThan(file.indexOf('buf.resize(file_size)'));
    expect(file).toContain('fclose(f);\n            throw std::runtime_error("audio_decoder_size_limit")');
  });

  it('limits local video input before allocation and disables the soundtrack before decoding', () => {
    patchLlamaBridge(root);
    const source = read('vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp');
    expectInOrder(source, 'path.size() < 9 || path.compare(path.size() - 9, 9, ".clip.mp4") != 0',
      'len == 0 || len > 8u * 1024u * 1024u) return {nullptr, nullptr};',
      'opt.video_params.no_soundtrack = true;', 'opt.video_params.fps_target = 2.0f;',
      'auto video_ctx = video_init(ctx, fname, buf, len, opt.video_params);');
    expectInOrder(source, 'if (file_size < 0)', 'if (file_size > 25 * 1024 * 1024)',
      'local_path.compare(local_path.size() - 9, 9, ".clip.mp4") == 0',
      'file_size > 8 * 1024 * 1024)', 'fclose(f);', 'return {nullptr, nullptr};', 'buf.resize(file_size)');
    expect(source).not.toMatch(/LOG_\w+\([^;]*(?:fname|local_path|path\.c_str)/su);
  });

  it('uses one whole frame for SmolVLM video and preserves the tiled still image processor', () => {
    patchLlamaBridge(root);
    const base = 'vendor/llama.cpp/tools/mtmd/';
    const header = read(base + 'mtmd-image.h');
    const image = read(base + 'mtmd-image.cpp');
    const model = read(base + 'mtmd.cpp');
    const type = 'mtmd_image_preprocessor_idefics3';
    expectInOrder(header, 'struct ' + type + ' :', 'preprocess_video_frame(const mtmd_image_u8 & img) const override;',
      'preprocess(const mtmd_image_u8 & img) const override;');
    const start = image.indexOf(type + '::preprocess_video_frame(');
    const end = image.indexOf(type + '::preprocess(');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = image.slice(start, end).replace(/\/\/[^\n]*/gu, '');
    expectInOrder(body, 'const int side = hparams.image_size;', 'if (side <= 0)',
      'img_tool::resize(img, frame, {side, side}, hparams.image_resize_algo, PAD_NONE);',
      'out.append_overview(hparams, frame, true);', 'return out;');
    expect(body.match(/\.append_overview\(/gu)).toHaveLength(1);
    expect(body).not.toMatch(/\.append\(|\.entries\b|\bpreprocess\(/u);
    expectInOrder(image.slice(end), 'grid_x', 'slices.push_back(', 'output.append_overview(');
    expectInOrder(model, 'case PROJECTOR_TYPE_IDEFICS3:', 'std::make_unique<' + type + '>',
      'bmp->is_video_frame()', 'ctx->image_preproc->preprocess_video_frame(img_u8)',
      'ctx->image_preproc->preprocess(img_u8)', '|| preproc_out.has_overview()');
  });

  it('keeps both ends of a short video, respects model schedules and never allocates more than four frames', () => {
    patchLlamaBridge(root);
    const video = read('vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp');
    expectInOrder(video, 'src.n_frames < 2 || src.n_frames > 120', 'src.duration <= 2.00001f', 'src.fps <= 60.01f',
      'auto cfg = mtmd_get_video_config', 'if (cfg.tmpl == MTMD_VIDEO_TEMPLATE_DEFAULT && cfg.n_frames == 0)',
      'cfg.n_frames = std::clamp(', 'cfg.n_frames < 2 || cfg.n_frames > 4', 'ctx->configure(cfg, src, params.fps_target);',
      'ctx->info.n_frames < 2 || ctx->info.n_frames > 4', 'if (!ctx->start(');
    expectInOrder(video, 'if (cfg.n_frames > 0 && duration > 0.0f)', 'const int32_t n = cfg.n_frames;',
      'target_frames = n;', '(double) (src.n_frames - 1) / (n - 1)', 'frame_indices.resize(n);',
      'frame_indices[i] = (int32_t) std::nearbyint(i * step);');
    const expression = video.match(/cfg\.n_frames = (std::clamp\(.+?\));/u)[1];
    const sample = new vm.Script(expression.replace('std::clamp', 'clamp').replace('std::min', 'Math.min')
      .replace('(int32_t)', 'Math.trunc').replace('0.5f', '0.5'));
    for (const [frames, rate, expected] of [[2, 60, 2], [4, 20, 2], [15, 60, 2], [2, 1, 2], [45, 30, 3], [120, 60, 4]]) {
      expect(sample.runInNewContext({
        src: { n_frames: frames, duration: frames / rate }, params: { fps_target: 2 },
        clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
      })).toBe(expected);
    }
  });

  it('labels default samples in order before each bitmap without replacing model-specific timing', () => {
    patchLlamaBridge(root);
    const video = read('vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp');
    const body = video.split('int32_t mtmd_helper_video_seq::read_next(')[1].split('struct mtmd_helper_video :')[0];
    expectInOrder(body, 'if (pending_frame)', '*out_bitmap  = pending_frame;', 'pending_frame = nullptr;',
      'mtmd_bitmap * frame = read_next_frame();', 'if (ts_per_n_frames > 0)', '"<%.1f seconds>"',
      'if (tmpl == MTMD_VIDEO_TEMPLATE_DEFAULT && timestamp_interval_ms > 0 &&',
      'info.n_frames >= 2 && info.n_frames <= 4', '"\\nFrame %d/%d:", current_frame, info.n_frames',
      'pending_frame = frame;', '*out_text = mtmd_strdup(label);', 'return *out_text ? 0 : -2;');
  });

  it('rejects a missing first frame or incomplete sampling schedule instead of treating it as EOF', () => {
    patchLlamaBridge(root);
    const video = read('vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp');
    const body = video.split('int32_t mtmd_helper_video_seq::read_next(')[1].split('const int32_t ts_per_n_frames')[0];
    const outcomes = [...body.matchAll(/return (.*\? -2 : -1);/gu)];
    expect(outcomes).toHaveLength(2);
    for (const [, result] of outcomes) {
      const status = new vm.Script(result);
      const evaluate = (frame, total) => status.runInNewContext({
        current_frame: frame, next_index: frame, frame_indices: { size: () => total },
      });
      expect(evaluate(0, 0)).toBe(-2);
      expect(evaluate(0, 3)).toBe(-2);
      expect(evaluate(2, 3)).toBe(-2);
      expect(evaluate(1, 1)).toBe(-1);
      expect(evaluate(3, 3)).toBe(-1);
    }
    expectInOrder(read('vendor/llama.cpp/tools/mtmd/mtmd.cpp'), 'else if (res == -2)', 'throw std::runtime_error');
  });

  it('validates the decoded YUV crop, stride and last chroma byte before RGB allocation and conversion', () => {
    patchLlamaBridge(root);
    const android = read('android/src/main/rnllama/rn-video.cpp');
    expectInOrder(android, 'size_t  required = 0;', 'stride < coded_w', 'slice_h < coded_h', 'right < crop_x',
      'bottom < crop_y', 'w = right  - crop_x + 1;', 'w * h > 1280 * 720', 'const size_t last_chroma',
      'required = luma + (planar ? luma / 4 + last_chroma + 1 : 2 * last_chroma + 2);');
    const decode = android.split('bool video_read_frame(')[1].split('// the whole soundtrack')[0];
    expectInOrder(decode, 'const yuv_layout f(v->video);', 'info.size <= 0 || f.required == 0 || f.required > (size_t) info.size',
      'width * height > 1280u * 720u', 'AMediaCodec_releaseOutputBuffer(', 'return false;', 'v->converted.resize(',
      'convert_frame(f, buf, frame);');
    expect(decode).not.toContain('info.offset');
    expectInOrder(android, 'if (++n_frames > 120)', 'return nullptr;', 'if (!d.start())');
  });

  it.each(['codebook', 'continuous', 'flow'])('does not print the speech input with the %s codec', family => {
    patchLlamaBridge(root);
    const code = read('vendor/codec.cpp/common/audio_lm_family_' + family + '.cpp');
    expect(code).toContain('speech prompt: %zu tokens');
    expect(code).not.toMatch(/codec_log\([^;]*\btext\.c_str\(\)/su);
  });

  it('keeps attachment identifiers and projector paths out of native diagnostics', () => {
    patchLlamaBridge(root);
    const wrapper = read('cpp/rn-mtmd.hpp');
    expect(wrapper).not.toMatch(/LOG_\w+\([^;]*(?:\bmedia_path\b|mmproj_path|hash\.c_str|base64_data|e\.what)/su);
    expect(wrapper).toContain('bmp.set_id(hash.c_str());');
    expect(wrapper).toContain('mtmd_init_from_file(mmproj_path.c_str(), model, mtmd_params)');
    expect(read('vendor/llama.cpp/tools/mtmd/mtmd.cpp')).not.toMatch(
      /LOG_\w+\([^;]*(?:bitmap\.id|e\.what\(|\bfname\b|text\.c_str)/su,
    );
  });

  it('removes actual multimodal text-log arguments while retaining event and media-count metadata', () => {
    const paths = ['vendor/llama.cpp/tools/mtmd/mtmd.cpp', 'cpp/rn-mtmd.hpp'];
    const originals = new Map(paths.map(relative => [relative, fs.readFileSync(path.join(root, 'node_modules/llama.rn', relative), 'utf8')]));
    const secrets = ['synthetic-lazy-private', 'synthetic-input-private', 'synthetic-full-prompt-private', 'synthetic-prompt-private'];
    const runLogs = sources => {
      const cpp = sources.get(paths[0]);
      const header = sources.get(paths[1]);
      const lazy = cpp.match(/LOG_DBG\("%s: lazy callback returned text[^\n]*\);/u)[0];
      const addText = cpp.slice(cpp.indexOf('void add_text(const std::string & txt, bool parse_special)')).match(/LOG_DBG\([^\n]*\);/u)[0];
      const processing = header.match(/LOG_INFO\("\[DEBUG\] Processing[^\n]*\);/gu);
      expect(processing).toHaveLength(2);
      const emitted = [];
      const log = (format, ...args) => {
        let index = 0;
        emitted.push(format.replace(/%s|%zu/gu, () => String(args[index++])));
      };
      // These four actual C++ calls share JavaScript's function-call syntax.
      // Execute only the log expressions, with synthetic values for their arguments.
      vm.runInNewContext([lazy, addText, ...processing].join('\n'), {
        LOG_DBG: log, LOG_INFO: log, __func__: 'synthetic_function',
        out_str: secrets[0], txt: { c_str: () => secrets[1] },
        full_prompt: { c_str: () => secrets[2] }, prompt: { c_str: () => secrets[3] },
        media_paths: { size: () => 2 },
      });
      return emitted;
    };
    expect(runLogs(originals)).toHaveLength(4);
    runLogs(originals).forEach((entry, index) => expect(entry).toContain(secrets[index]));
    patchLlamaBridge(root);
    const updated = new Map(paths.map(relative => [relative, fs.readFileSync(path.join(root, 'node_modules/llama.rn', relative), 'utf8')]));
    expect(runLogs(updated)).toEqual([
      'synthetic_function: lazy callback returned text\n',
      'synthetic_function: added text chunk\n',
      '[DEBUG] Processing message with role=user',
      '[DEBUG] Processing 2 media',
    ]);
    for (const entry of runLogs(updated)) for (const secret of secrets) expect(entry).not.toContain(secret);
    for (const relative of paths) {
      const patch = SOURCE_PATCHES.find(entry => entry.source === relative);
      let reversed = updated.get(relative);
      for (const [before, after] of [...patch.replacements].reverse()) reversed = reversed.replace(after, () => before);
      expect(reversed).toBe(originals.get(relative));
      expect(hashSource(updated.get(relative))).toBe(patch.afterSha256);
    }
  });

  it('removes reconstructible token IDs and text from serial completion and batch diagnostics', () => {
    patchLlamaBridge(root);
    expect(read(SAMPLING_SOURCE)).not.toContain("Backend sampler selected token: '%d'");
    expect(read('vendor/llama.cpp/src/llama-batch.cpp')).not.toContain('id = %6d (%16s)');
    const completion = read(COMPLETION_SOURCE);
    expect(completion).not.toContain('cached: %s, to_eval: %s');
    expect(completion).not.toContain('token_text: %s');
    expect(completion).not.toContain('stopping_word: %s');
    expect(completion).not.toContain('n_threads: %d, embd: %s');
    expect(completion).not.toContain('EOS: %s');
    expect(completion).not.toContain(': prompt_tokens = ');
    expect(completion).not.toContain('ss << token');
    expect(completion).toContain('LOG_INFO("prompt token count: %zu", num_prompt_tokens);');
    const llama = read('cpp/rn-llama.cpp');
    expect(llama).not.toContain('LOG_ERROR("unable to load model: %s"');
    expect(llama).not.toContain('LOG_ERROR("unable to initialize context for model: %s"');
    expect(llama).not.toMatch(/LOG_ERROR\([^;]*(?:params_dft\.model\.path|decision model[^;]*\.what\()/su);
    expect(llama).toContain('LOG_ERROR("unable to load model");');
    expect(llama).toContain('LOG_ERROR("unable to initialize context for model");');
    expect(patchLlamaBridge(root).status).toBe('already-applied');
  });

  it('validates codec-specific dimensions and values before copying or decoding a generation', () => {
    patchLlamaBridge(root);
    const tts = read('cpp/rn-tts.cpp');
    expect(tts).toContain('RN_TTS_MAX_AUDIO_ELEMENTS = 768000;');
    const guard = tts.slice(tts.indexOf('static size_t rn_tts_check_generation('), tts.indexOf('const size_t n = rn_tts_check_generation('));
    for (const [arch, frames, width, codes] of [
      ['dac', 1200, 2, 1024], ['wavtokenizer_large', 1200, 1, 4096], ['neucodec', 800, 1, 65536],
      ['qwen3_tts_tokenizer', 200, 16, 2048], ['bluemagpie_audiovae', 400, 64, 0], ['chatterbox_s3g', 400, 1, 6561],
    ]) {
      const branch = guard.split('arch == "' + arch + '"')[1].split('}')[0];
      expect(branch).toContain('max_frames = ' + frames + '; width = ' + width + ';');
      if (codes) expect(branch).toContain('code_limit = ' + codes + ';');
      else expect(branch).not.toContain('code_limit =');
    }
    expectInOrder(guard, 'gen.n_frames <= 0 || gen.n_frames > max_frames || gen.width != width',
      '(size_t) gen.n_frames > RN_TTS_MAX_AUDIO_ELEMENTS / (size_t) width',
      'const size_t count = (size_t) gen.n_frames * (size_t) width;',
      'gen.kind != CODEC_AUDIO_LM_DATA_CODES || !gen.codes', 'gen.codes[i] < 0 || gen.codes[i] >= code_limit',
      'gen.kind != CODEC_AUDIO_LM_DATA_LATENTS || !gen.latents', '!std::isfinite(gen.latents[i])');
    expect(tts.match(/rn_tts_trim_qwen_end_frame\(alm,/gu)).toHaveLength(1);
    expectInOrder(tts, '::collectGeneration() {', 'rn_tts_trim_qwen_end_frame(alm, gen, n_frames, stop_reason);',
      'const size_t n = rn_tts_check_generation(alm, gen);',
      'audio_latents.assign(gen.latents, gen.latents + n);', 'audio_tokens.assign(gen.codes, gen.codes + n);');
    for (const [input, width] of [['tokens', 'code_width'], ['latents', 'latent_width']]) {
      expectInOrder(tts, input + '.size() > RN_TTS_MAX_AUDIO_ELEMENTS',
        input + '.size() % (size_t) ' + width + ' != 0', '(int32_t) (' + input + '.size() / (size_t) ' + width + ')');
    }
  });

  it('retains the voice for decoding, frees bounded mono PCM on failure and releases voices before codec teardown', () => {
    patchLlamaBridge(root);
    const tts = read('cpp/rn-tts.cpp');
    expect(read('cpp/rn-tts.h')).toContain('using rn_voice = std::shared_ptr<const ::codec_speaker>;');
    expectInOrder(tts, '::~llama_rn_context_tts()', 'speakers.clear();', 'gen_voice.reset();', 'codec_audio_lm_free(alm);');
    expect(tts).not.toMatch(/LOG_\w+\([^;]*(?:\.c_str\(|\.what\(|text_to_speak|gen\.codes|gen\.latents)/su);
    expectInOrder(tts, 'RN_TTS_MAX_PCM_SAMPLES = 768000;', '::decodeGeneration(', 'rn_tts_check_generation(alm, gen);',
      '~pcm_guard() { codec_pcm_buffer_free(value); }', 'guard{&buf};',
      'if (!codec_audio_lm_decode_generation(alm, &gen, gen_voice.get(), &buf)) throw std::runtime_error("audio_decoder_failed");',
      'rate <= 0 || rate > 48000 || buf.sample_rate != rate || !buf.data || buf.n_channels != 1',
      'buf.n_samples <= 0 || buf.n_samples > rate * 16 || (size_t) buf.n_samples > RN_TTS_MAX_PCM_SAMPLES',
      '!std::isfinite(buf.data[i])', 'std::vector<float> pcm(buf.data, buf.data + buf.n_samples);');
    for (const file of ['vendor/codec.cpp/include/codec_audio_lm.h', 'vendor/codec.cpp/common/audio_lm_family_chatterbox.cpp']) {
      expect(BUILD_FILES[file]).toMatch(/^[a-f0-9]{64}$/u);
    }
  });

  it('clears previous probabilities under the serial claim before parsing parameters and exposes actual sampled results', () => {
    patchLlamaBridge(root);
    const bridge = read(SOURCE);
    const completion = read(COMPLETION_SOURCE);
    const result = read('cpp/jsi/JSICompletion.h');
    expectInOrder(bridge, 'ContextClaim claim(ctx);', 'ctx->completion->rewind();',
      'parseCompletionParams(params, ctx, hasLogitBiasTable ? &logitBiasTable : nullptr);', 'ctx->completion->initSampling()');
    expect(bridge.match(/ctx->completion->rewind\(\);/gu)).toHaveLength(1);
    expect(bridge).not.toContain('ctx->completion->generated_token_probs.clear();');
    const rewind = completion.split('void llama_rn_context_completion::rewind() {')[1].split('\n}')[0];
    expect(rewind).toContain('generated_token_probs.clear();');
    expect(read(PARAMS_SOURCE)).toContain('sparams.n_probs = getPropertyAsInt(params, "n_probs", 0);');
    expectInOrder(completion, 'result.probs = get_token_probabilities(', 'parent_ctx->params.sampling.n_probs',
      'completion_token_output token_with_probs = nextToken();', 'if (parent_ctx->params.sampling.n_probs > 0)',
      'generated_token_probs.push_back(token_with_probs);');
    expect(result).toContain('res["completion_probabilities"] = completionProbabilitiesJson(ctx, c.generated_token_probs);');
    expectInOrder(result, 'result.token_probs = slot->generated_token_probs;', 'completionProbabilitiesJson(ctx, result.token_probs)');
  });

  it('passes a dense typed bias table independently to serial and queued requests', () => {
    patchLlamaBridge(root);
    const bridge = read(SOURCE);
    const argument = 'getProperty(runtime, "logit_bias"), logitBiasTable);';
    expectInOrder(bridge, 'const bool hasLogitBiasTable = readFloat32Array(', argument,
      'parseCompletionParams(params, ctx, hasLogitBiasTable ? &logitBiasTable : nullptr);',
      'const bool hasLogitBiasTable = readFloat32Array(', argument,
      'parseCompletionParams(params, ctxPtr, hasLogitBiasTable ? &logitBiasTable : nullptr);');
    expect(bridge).toContain('resultDict.setProperty(rt, "embedding", makeFloat32Array(rt, result));');
    expect(bridge).toContain('setProperty(rt, "logit_bias", makeFloat32Array(rt, logitBias));');
    expect(bridge).toContain('return makeFloat32Array(rt, audio_data);');
    expectInOrder(read(PARAMS_SOURCE), 'sparams.logit_bias.clear();', 'if (logit_bias_table != nullptr)',
      'logit_bias_table->size() != static_cast<size_t>(n_vocab)', '!std::isfinite(b) && b != -INFINITY',
      'if (b != 0.0f) sparams.logit_bias.push_back({t, b});', 'if (sparams.ignore_eos)');
  });

  it('patches the actual numeric bridge with checked tokens, last-wins entries and unique EOG overrides', () => {
    patchLlamaBridge(root);
    const params = fs.readFileSync(path.join(root, 'node_modules/llama.rn', PARAMS_SOURCE), 'utf8');
    expect(hashSource(params)).toBe(patchFor(PARAMS_SOURCE).afterSha256);
    expect(params).not.toMatch(/sparams\.logit_bias\[/u);
    expect(params).toContain('std::trunc(token) != token || token < 0');
    expect(params).toContain('token >= llama_vocab_n_tokens(vocab)');
    expect(params).toContain('el.size() != 2 || !el[0].is_number() || !el[1].is_number()');
    expect(params).toContain('!std::isfinite(bias) || bias < -std::numeric_limits<float>::max()');
    expect(params).toContain('bias > std::numeric_limits<float>::max()');
    expect(params).toContain('existing->bias = static_cast<float>(bias)');
    expect(params).toContain('existing->bias = eog.bias');
    expect(params).toContain('sparams.logit_bias.push_back(eog)');
    expect(params).toContain('getPropertyAsBool(params, "ignore_eos", false)');
    expect(params.indexOf('token >= llama_vocab_n_tokens(vocab)')).toBeLessThan(params.indexOf('const llama_token tok = static_cast<llama_token>(token)'));
  });

  it('propagates the request clock once and keeps active template diagnostics private', () => {
    patchLlamaBridge(root);
    const patched = read(CLOCK_SOURCE);
    const assignment = 'ctx.current_time = std::chrono::system_clock::to_time_t(inputs.now);';
    expect(patched.split(assignment)).toHaveLength(2);
    expectInOrder(patched, assignment, 'jinja::global_from_json(ctx, inp, inputs.mark_input)');
    expect(patched).toContain('LOG_ERR("Tool call name mismatch\\n");');
    expect(patched).toContain('LOG_DBG("Parsed complete message\\n");');
    const active = patched.replace(/^\s*\/\/.*$/gmu, '');
    expect(active).not.toMatch(/LOG_\w+\([^;]*(?:\.what\(|effective_input\.text|\.dump\(|parser\.c_str\(|name\.c_str\()/su);
    expect(read('vendor/llama.cpp/common/jinja/runtime.h')).toContain('current_time(parent.current_time)');
    expect(read('vendor/llama.cpp/common/jinja/value.cpp')).toContain('std::localtime(&args.ctx.current_time)');
    expect(read('cpp/rn-llama.cpp')).toContain('inputs.now = std::chrono::system_clock::from_time_t(timestamp)');
    expect(patched).toContain('params.now                   = inputs.now');
  });

  it('allows the codec speech alphabet only for NeuTTS while keeping the default EOG guard', () => {
    patchLlamaBridge(root);
    expectInOrder(read(COMPLETION_SOURCE), 'ctx_sampling = common_sampler_init(',
      'parent_ctx->isVocoderEnabled() && parent_ctx->tts_wrapper != nullptr',
      'getTTSCapabilities(parent_ctx).family == "neutts"', '? parent_ctx->n_min_predict : 0');
    expectInOrder(read(SAMPLING_SOURCE), 'return common_sampler_init(model, params, 0);',
      'neutts_min_frames > 0 && !params.ignore_eos && !params.grammar_lazy',
      'params.grammar.type == COMMON_GRAMMAR_TYPE_USER', 'common_neutts_mask(vocab, params.logit_bias,',
      'if (neutts_min_frames > 0 && !speech_mask)', 'throw std::invalid_argument("unexpected NeuTTS mask or grammar")',
      'if (!speech_mask && !common_grammar_value(params.grammar).empty())',
      'if (b.bias == -INFINITY && llama_vocab_is_eog(vocab, b.token))',
      'EOG tokens cannot be banned when a grammar is set');
  });

  it('rejects disabled llguidance with a recoverable private error under sampler ownership', () => {
    patchLlamaBridge(root);
    const source = fs.readFileSync(path.join(root, 'node_modules/llama.rn', SAMPLING_SOURCE), 'utf8');
    const branch = source.slice(source.indexOf('if (grammar_str.compare(0, 11, "%llguidance")'), source.indexOf('#endif // LLAMA_USE_LLGUIDANCE'));
    expect(branch).not.toContain('GGML_ABORT');
    const reason = 'failed to parse grammar: llguidance is not enabled';
    expect(branch).toContain('throw std::runtime_error("' + reason + '");');
    const probe = fs.readFileSync(path.join(__dirname, '../../src/services/AndroidQaStage3.ts'), 'utf8');
    expect(probe).toContain("error.message.includes('" + reason + "')");
    expect(source.indexOf('} guard {')).toBeLessThan(source.indexOf('failed to parse grammar:'));
    expect(branch.slice(branch.indexOf('#else'))).not.toContain('grammar_str.c_str()');
    expect(branch).not.toContain('generation_prompt');
  });
  it('clears the released completion owner before the next initialization can throw', () => {
    patchLlamaBridge(root);
    const source = fs.readFileSync(path.join(root, 'node_modules/llama.rn', COMPLETION_SOURCE), 'utf8');
    expect(hashSource(source)).toBe(patchFor(COMPLETION_SOURCE).afterSha256);
    const init = source.slice(source.indexOf('bool llama_rn_context_completion::initSampling()'));
    expect(init).toMatch(/common_sampler_free\(ctx_sampling\);\s+ctx_sampling = nullptr;\s+\}\s+ctx_sampling = common_sampler_init/u);
  });

  it('owns partially initialized samplers until successful aggregate construction', () => {
    patchLlamaBridge(root);
    const source = read(SAMPLING_SOURCE);
    expect(hashSource(source)).toBe(patchFor(SAMPLING_SOURCE).afterSha256);
    const init = source.slice(source.indexOf('struct common_sampler * common_sampler_init('), source.indexOf('struct common_sampler * common_sampler_init_logits('));
    const guard = init.slice(init.indexOf('struct sampler_init_guard'), init.indexOf('} guard { grmr, rbudget, chain, samplers };'));
    expect(guard).toMatch(/if \(released\) \{\s+return;/u);
    expect(guard).toMatch(/for \(auto \* smpl : pending\) \{\s+llama_sampler_free\(smpl\);/u);
    for (const owned of ['grmr', 'rbudget', 'chain']) expect(guard).toContain(`llama_sampler_free(${owned});`);
    expect(init.indexOf('} guard {')).toBeLessThan(init.indexOf('chain = llama_sampler_chain_init(lparams)'));
    expect(init.indexOf('samplers.reserve(params.samplers.size() + 3)')).toBeLessThan(init.indexOf('throw std::runtime_error("failed to parse grammar")'));
    expect(init.indexOf('} guard {')).toBeLessThan(init.indexOf('llama_sampler_accept(grmr, token)'));
    // A chain owns only entries whose insertion returned successfully. Pending entries
    // remain owned by the guard if chain insertion or result construction throws.
    expect(init).toMatch(/for \(auto \* & smpl : samplers\) \{\s+llama_sampler_chain_add\(chain, smpl\);\s+smpl = nullptr;/u);
    expect(init).toMatch(/auto \* result = new common_sampler \{[\s\S]*?\};\s+guard.released = true;\s+return result;/u);
    expect(init.split('guard.released = true')).toHaveLength(2);
    const sampler = read('vendor/llama.cpp/src/llama-sampler.cpp');
    expect(sampler).toMatch(/void llama_sampler_free\(struct llama_sampler \* smpl\) \{\s+if \(smpl == nullptr\) \{\s+return;/u);
    expect(sampler).toMatch(/p->samplers.push_back\(\{\s+\/\* .is_backend = \*\/ false,\s+\/\* .ptr        = \*\/ smpl,/u);
  });

  it('keeps sampler initialization diagnostics free of grammar, prompt and token payloads', () => {
    patchLlamaBridge(root);
    const source = fs.readFileSync(path.join(root, 'node_modules/llama.rn', SAMPLING_SOURCE), 'utf8');
    const init = source.slice(source.indexOf('struct common_sampler * common_sampler_init('), source.indexOf('struct common_sampler * common_sampler_init_logits('));
    const logs = init.match(/LOG_(?:DBG|ERR|WRN)\([\s\S]*?\);/gu);
    expect(logs).toHaveLength(6);
    for (const log of logs) {
      expect(log).toMatch(/, __func__\);$/u);
      expect(log).not.toMatch(/c_str\(|tokens\[|, token|%d|Generation prompt/u);
      expect(log.match(/%s/gu)).toHaveLength(1);
    }
    expect(init).toContain('grammar sampler rejected generation prefill');
    expect(init).toContain('throw e;');
  });

  it('removes grammar parser exception/input and lazy trigger payloads without changing print utilities', () => {
    const file = path.join(root, 'node_modules/llama.rn', GRAMMAR_SOURCE);
    const original = fs.readFileSync(file, 'utf8');
    expect(hashSource(original)).toBe(patchFor(GRAMMAR_SOURCE).beforeSha256);
    patchLlamaBridge(root);
    const source = fs.readFileSync(file, 'utf8');
    expect(hashSource(source)).toBe(patchFor(GRAMMAR_SOURCE).afterSha256);
    const parser = source.slice(0, source.indexOf('void llama_grammar_parser::print(FILE * file)'));
    expect(parser).toContain('fprintf(stderr, "%s: grammar parsing failed\\n", __func__);');
    expect(parser).not.toContain('err.what()');
    const trigger = source.slice(source.indexOf('void llama_grammar_accept_impl('));
    const logs = trigger.match(/LLAMA_LOG_DEBUG\([^;]*?\);/gu);
    expect(logs).toHaveLength(3);
    for (const log of logs) expect(log).not.toMatch(/%[sdu]|c_str\(|, token|constrained_str/u);
    expect(trigger).not.toContain('auto constrained_str =');
    const print = text => text.slice(text.indexOf('void llama_grammar_parser::print(FILE * file)'), text.indexOf('void llama_grammar_accept_impl('));
    expect(print(source)).toBe(print(original));
  });

  it('links the guarded JSI entry points and the vendor codec, mtmd and queue into Android builds', () => {
    const cmake = read('android/src/main/CMakeLists.txt');
    expect(read('android/build.gradle')).toContain("path = file('src/main/CMakeLists.txt')");
    expectInOrder(cmake, 'set(JNI_SOURCE_FILES', '${RNLLAMA_CPP_DIR}/jsi/RNLlamaJSI.cpp',
      '${RNLLAMA_CPP_DIR}/jsi/JSIParams.cpp', 'add_library(', '${jni_name}', 'SHARED', '${JNI_SOURCE_FILES}');
    expect(cmake).toContain('target_link_libraries(${jni_name} PRIVATE ${rnllama_name})');
    expect(cmake).toContain('target_link_libraries(${jni_name} PRIVATE ${PREBUILT_LIB_PATH})');
    const library = read('android/src/main/rnllama/CMakeLists.txt');
    expect(library).toContain('/cmake/rnllama-sources.cmake)');
    expect(library).toContain('set(RNLLAMA_SHARED_SOURCES ${RNLLAMA_CORE_SOURCES})');
    expect(library).toContain('target_link_libraries(${target_name} PRIVATE ${LOG_LIB} android ${RNLLAMA_VIDEO_LIBS})');
    const sources = read('cmake/rnllama-sources.cmake');
    for (const pattern of ['${_llama}/*.cpp', '${_common}/*.cpp', '${_common}/jinja/*.cpp', '${_mtmd}/*.cpp',
      '${_codec}/src/models/*.cpp', '${_codec}/common/audio_lm_c.cpp', '${_codec}/common/audio_lm_family*.cpp',
      '${RNLLAMA_CPP_DIR}/rn-completion.cpp', '${RNLLAMA_CPP_DIR}/rn-slot-manager.cpp', '${RNLLAMA_CPP_DIR}/rn-tts.cpp',
      '/android/src/main/rnllama/rn-video.cpp', 'set(RNLLAMA_VIDEO_LIBS mediandk)']) {
      expect(sources).toContain(pattern);
    }
    const core = sources.split('set(RNLLAMA_CORE_SOURCES')[1].split(')')[0];
    for (const group of ['LLAMA', 'COMMON', 'MTMD', 'CODEC', 'RN']) expect(core).toContain('${RNLLAMA_' + group + '_SOURCES}');
  });

  it('keeps source headers local and prevents prebuilt framework headers shadowing the iOS source build', () => {
    const original = read('llama-rn.podspec');
    patchLlamaBridge(root);
    const podspec = read('llama-rn.podspec');
    // The source patch adds a second build-mode conditional for preserve_paths.
    const branches = text => text.split('if ENV["RNLLAMA_BUILD_FROM_SOURCE"] == "1"')[1]
      .split('\n  end')[0].split('\n  else');
    const [source, prebuilt] = branches(podspec);
    expect(prebuilt).toBe(branches(original)[1]);
    expect(prebuilt).toContain('s.source_files = "ios/*.{h,m,mm}", "cpp/jsi/**/*.{h,cpp}"');
    expect(prebuilt).toContain('s.vendored_frameworks = "ios/rnllama.xcframework"');
    const patterns = source.split('s.source_files = ')[1].split('\n    #')[0]
      .replaceAll('#{llama_cpp}', 'vendor/llama.cpp').replaceAll('#{codec_cpp}', 'vendor/codec.cpp');
    const packageRoot = path.resolve(__dirname, '../../node_modules/llama.rn');
    const selected = [...patterns.matchAll(/"([^"]+)"/gu)].flatMap(match =>
      globSync(match[1], { cwd: packageRoot }).map(file => file.replace(/\\/gu, '/')));
    expect(selected.filter(file => /\.(?:h|hpp)$/u.test(file))).toEqual(['ios/RNLlama.h']);
    const header = read('ios/RNLlama.h').replace(/\r\n/gu, '\n');
    const jsonImport = header.match(/#if RNLLAMA_BUILD_FROM_SOURCE\n#import "([^"]+)"\n#else/u);
    expect(jsonImport?.[1]).toBe('nlohmann/json.hpp');
    expect(header).toContain('#else\n#import <rnllama/nlohmann/json.hpp>\n#endif');
    const llamaCpp = podspec.match(/^\s*llama_cpp = "([^"]+)"/mu)[1];
    expectInOrder(source, '"#{llama_cpp}/vendor"', '].each { |dir| header_search_paths <<', '$(PODS_TARGET_SRCROOT)/#{dir}');
    const jsonHeader = path.join(packageRoot, llamaCpp, 'vendor', jsonImport[1]);
    expect(jsonHeader).toBe(path.join(packageRoot, 'vendor/llama.cpp/vendor/nlohmann/json.hpp'));
    expect(fs.statSync(jsonHeader).isFile()).toBe(true);
    for (const file of [SOURCE, PARAMS_SOURCE, CLOCK_SOURCE, SAMPLING_SOURCE, COMPLETION_SOURCE, GRAMMAR_SOURCE,
      'cpp/rn-tts.cpp', 'vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp', 'vendor/codec.cpp/src/models/dac.cpp',
      'vendor/codec.cpp/common/audio_lm_family_chatterbox.cpp', 'vendor/llama.cpp/ggml/src/ggml-metal/ggml-metal-embed-argsort.s']) {
      expect(selected).toContain(file);
    }
    expect(podspec).toContain('s.preserve_paths = "cpp/**/*.{h,hpp,inl}", "vendor/**/*.{h,hpp,inl,inc,metal}"');
    const prebuiltPaths = original.match(/^  (s\.preserve_paths = .+)$/mu)[1];
    expect(podspec).toContain('\n  else\n    ' + prebuiltPaths + '\n  end');
    expectInOrder(source, '"#{llama_cpp}/common"', '"#{llama_cpp}/src"', '"#{llama_cpp}/ggml/src/ggml-cpu"');
    expect(podspec).toContain('-DGGML_USE_METAL -DGGML_METAL_EMBED_LIBRARY=1');
    const assembly = fs.readFileSync(path.join(packageRoot, 'vendor/llama.cpp/ggml/src/ggml-metal/ggml-metal-embed-argsort.s'), 'utf8');
    expectInOrder(assembly, '_ggml_metallib_argsort_start:', '.byte ', '_ggml_metallib_argsort_end:');
    expect(assembly).not.toContain('.incbin');
  });

  it('resolves colliding common and JSON headers independently of framework header maps', () => {
    patchLlamaBridge(root);
    const bridge = 'cpp/jsi/JSINativeHeaders.h';
    for (const file of ['cpp/rn-completion.h', 'cpp/rn-llama.h', 'cpp/rn-slot-manager.h', 'cpp/rn-slot.h',
      'cpp/rn-tts.cpp', 'cpp/rn-decision.h', bridge]) {
      expect(read(file)).not.toContain('#include "common.h"');
      expect(read(file)).toContain('#include "common/common.h"');
    }
    expect(read('vendor/llama.cpp/common/common.h')).toContain('struct common_params');
    for (const file of ['cpp/rn-decision.h', bridge]) expect(read(file)).toContain('#include "common/json.h"');
    expect(read(bridge)).toContain('#include <rnllama/common.h>');
    expect(read(bridge)).toContain('#include <rnllama/json.h>');
    for (const file of ['value.cpp', 'caps.cpp']) {
      expect(read('vendor/llama.cpp/common/jinja/' + file)).toContain('#include "../json.h"');
    }
  });

  it('resolves conflicting parser and Jinja headers locally before Xcode searches other targets', () => {
    const common = path.resolve(__dirname, '../../node_modules/llama.rn/vendor/llama.cpp/common');
    const resolved = [];
    // Reanimated common.h, Yoga Log.h and llama.cpp/src/unicode.h expose different APIs.
    for (const file of globSync('{parsers,jinja}/*.{h,cpp}', { cwd: common })) {
      const source = fs.readFileSync(path.join(common, file), 'utf8');
      for (const [, include] of source.matchAll(/^\s*#include\s+"([^"]+)"/gmu)) {
        const name = path.basename(include);
        if (!['common.h', 'json.h', 'log.h', 'unicode.h'].includes(name)) continue;
        const local = path.resolve(common, path.dirname(file), include);
        expect(local).toBe(path.join(common, name));
        expect(fs.statSync(local).isFile()).toBe(true);
        resolved.push(file.replace(/\\/gu, '/') + '/' + name);
      }
    }
    expect(resolved.sort()).toEqual([
      'jinja/caps.cpp/json.h', 'jinja/lexer.cpp/unicode.h', 'jinja/string.cpp/unicode.h',
      'jinja/value.cpp/json.h', 'jinja/value.cpp/unicode.h',
      'parsers/deepseek.cpp/log.h', 'parsers/gemma4.cpp/log.h', 'parsers/parsers.cpp/log.h',
      'parsers/parsers.h/common.h', 'parsers/parsers.h/json.h', 'parsers/translate-gemma.cpp/log.h',
    ]);
  });

  it('is installed by the package hook and participates in existing native provenance', () => {
    const projectRoot = path.resolve(__dirname, '../..');
    const relative = 'patches/llama-rn-0.13.0.js';
    const packageConfig = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    expect(packageConfig.scripts.postinstall).toBe(`node ./${relative} && node ./patches/expo-audio-55.0.18.js && node ./patches/phonemize-2.0.1.js && node ./patches/verify-llama-voices.js && node ./modules/pocket-phonemizer/scripts/verify-data.mjs`);
    fs.mkdirSync(path.join(root, 'patches'));
    for (const file of [relative, 'patches/verify-llama-voices.js']) {
      fs.copyFileSync(path.join(projectRoot, file), path.join(root, file));
      const before = collectPrebuildInputState(root);
      fs.appendFileSync(path.join(root, file), '\n// changed patch contract\n');
      const after = collectPrebuildInputState(root);
      expect(after.digest).not.toBe(before.digest);
      expect(before.entries.some((entry) => entry.path === file)).toBe(true);
    }
  });
});
