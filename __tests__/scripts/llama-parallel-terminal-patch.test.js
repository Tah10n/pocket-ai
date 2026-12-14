const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { SOURCE_PATCHES, BUILD_FILES, VERSION, hashSource, patchLlamaBridge } = require('../../patches/llama-rn-0.13.0');
const { copyLlamaPatchSources } = require('../fixtures/llama-native-patch');

const installed = path.resolve(__dirname, '../../node_modules/llama.rn');
const read = file => fs.readFileSync(path.join(installed, file), 'utf8').replace(/\r\n/gu, '\n');
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function runtime(source) {
  const exports = {};
  const global = {};
  const calls = [];
  const text = read(source);
  const keys = read('lib/commonjs/index.js').match(/const jsiBindingKeys = (\[[^;]+\]);/u)[1];
  for (const key of vm.runInNewContext(keys)) global[key] = () => undefined;
  for (const kind of ['Embedding', 'Rerank', 'Completion']) {
    global[`llamaQueue${kind}`] = (...args) => {
      const admission = deferred();
      calls.push({ kind, admission, params: args[1], callback: args[args.length - 1], token: kind === 'Completion' ? args[2] : null });
      return admission.promise;
    };
  }
  const code = source === 'lib/commonjs/index.js' ? text : ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(code, {
    exports, global, Promise, console, Float32Array,
    require: name => name === 'react-native' ? { Platform: { OS: 'android' } } : {},
  }, { filename: source });
  await exports.installJsi();
  return { context: new exports.LlamaContext({ contextId: 17 }), calls };
}

describe.each(['src/index.ts', 'lib/commonjs/index.js', 'lib/module/index.js'])('%s queued terminal behavior', source => {
  it.each(['embedding', 'rerank'])('%s rejects an error received before admission and never adds stop()', async kind => {
    const { context, calls } = await runtime(source);
    const admitted = kind === 'embedding' ? context.parallel.embedding('document') : context.parallel.rerank('query', ['document']);
    calls[0].callback({ error: 'parallel_batch_decode_failed' });
    // A result rejection occurs now, while the outer admission is still pending.
    await new Promise(resolve => setImmediate(resolve));
    calls[0].admission.resolve({ requestId: 4 });
    const handle = await admitted;
    expect(handle.requestId).toBe(4);
    expect(handle.stop).toBeUndefined();
    await expect(handle.promise).rejects.toThrow('parallel_batch_decode_failed');
  });

  it.each(['embedding', 'rerank'])('%s settles cancellation as failure and ignores duplicate terminal delivery', async kind => {
    const { context, calls } = await runtime(source);
    const admitted = kind === 'embedding' ? context.parallel.embedding('document') : context.parallel.rerank('query', ['document']);
    calls[0].admission.resolve({ requestId: 5 });
    const handle = await admitted;
    const rejection = expect(handle.promise).rejects.toThrow('parallel_request_cancelled');
    calls[0].callback({ error: 'parallel_request_cancelled' });
    calls[0].callback(kind === 'embedding' ? new Float32Array([0.6, 0.8]) : [{ index: 0, score: 0.7 }]);
    await rejection;
  });

  it('copies only the typed embedding view on early success and ignores late failure', async () => {
    const { context, calls } = await runtime(source);
    const pending = context.parallel.embedding('document');
    const buffer = new Float32Array([9, 0.5, -0.75, 8]);
    calls[0].callback(buffer.subarray(1, 3));
    buffer.fill(0);
    calls[0].callback({ error: 'parallel_request_cancelled' });
    calls[0].admission.resolve({ requestId: 6 });
    const handle = await pending;
    const { embedding } = await handle.promise;
    expect(Array.isArray(embedding)).toBe(true);
    expect(embedding).toEqual([0.5, -0.75]);
  });

  it('keeps independently admitted results associated when they complete out of order', async () => {
    const { context, calls } = await runtime(source);
    const a = context.parallel.embedding('first');
    const b = context.parallel.embedding('second');
    calls[0].admission.resolve({ requestId: 1 });
    calls[1].admission.resolve({ requestId: 2 });
    const [ha, hb] = await Promise.all([a, b]);
    calls[1].callback(new Float32Array([0, 1]));
    calls[0].callback(new Float32Array([1, 0]));
    await expect(ha.promise).resolves.toEqual({ embedding: [1, 0] });
    await expect(hb.promise).resolves.toEqual({ embedding: [0, 1] });
  });

  it('preserves raw rerank scores, original indexes and document association', async () => {
    const { context, calls } = await runtime(source);
    const pending = context.parallel.rerank('query', ['first', 'second'], { normalize: 0 });
    calls[0].callback([{ index: 0, score: -2.5 }, { index: 1, score: 4.1 }]);
    calls[0].admission.resolve({ requestId: 8 });
    const handle = await pending;
    await expect(handle.promise).resolves.toEqual([
      { index: 1, score: 4.1, document: 'second' }, { index: 0, score: -2.5, document: 'first' },
    ]);
  });

  it('rejects admission separately from terminal completion', async () => {
    const { context, calls } = await runtime(source);
    const pending = context.parallel.embedding('document');
    const rejection = expect(pending).rejects.toThrow('parallel_disabled');
    calls[0].admission.reject(new Error('parallel_disabled'));
    await rejection;
  });

  it('forwards the memory session only when requested, without inventing a file checkpoint', async () => {
    const { context, calls } = await runtime(source);
    for (const [index, extra] of [{ memory_session: 42 }, {}].entries()) {
      const pending = context.parallel.completion({ prompt: 'text', ...extra });
      const { params, callback, admission } = calls[index];
      expect(params.memory_session).toBe(extra.memory_session);
      for (const key of ['load_state_path', 'save_state_path', 'save_prompt_state_path']) {
        expect(params).not.toHaveProperty(key);
      }
      admission.resolve({ requestId: index + 1 });
      callback({ text: 'done' });
      await expect((await pending).promise).resolves.toEqual({ text: 'done' });
    }
  });

  it('observes early completion failure before returning its handle', async () => {
    const { context, calls } = await runtime(source);
    const pending = context.parallel.completion({ prompt: 'text' });
    calls[0].callback({ error: 'parallel_slot_initialization_failed' });
    await new Promise(resolve => setImmediate(resolve));
    calls[0].admission.resolve({ requestId: 9 });
    const handle = await pending;
    await expect(handle.promise).rejects.toThrow('parallel_slot_initialization_failed');
  });
});

describe('installed native queue privacy and memory-only prompt reuse', () => {
  const manager = read('cpp/rn-slot-manager.cpp');

  it('keeps raw exceptions and generated payloads out of queue logs and failure results', () => {
    const logs = manager.match(/LOG_\w+\([^;]*\);/gu);
    expect(logs.length).toBeGreaterThan(0);
    for (const log of logs) {
      expect(log).not.toMatch(/token_text\.c_str|word\.c_str|embedding\[|normalized\[|\.what\(|Added generated token %d/u);
    }
    expect(manager).not.toMatch(/(?:error_message|result)\s*=[^;]*\.what\(/u);
  });

  it('transfers the session from JSI to the queued request and restores parameters on parse failure', () => {
    const bridge = read('cpp/jsi/RNLlamaJSI.cpp');
    const queue = bridge.split('const int32_t session = getPropertyAsInt(params, "memory_session", 0);')[1];
    expect(queue).toMatch(/try \{\s+parseCompletionParams\(params, ctxPtr,[^;]+;\s+\} catch \(\.\.\.\) \{\s+ctxPtr->params = std::move\(originalParams\);\s+throw;/u);
    expect(queue).toContain('load_state_size, save_state_size, session, onToken, onComplete, callInvoker]');
    expect(queue).toContain('tokenCallback, completeCallback, requestId, session');
    expect(manager).toContain('request.memory_session = memory_session;');
    expect(read('cpp/rn-slot-manager.h')).toContain('int32_t memory_session = 0;');
    expect(read('cpp/rn-slot.h')).toContain('int32_t memory_session = 0;');
  });

  it('only hands a matching memory session to an eligible text completion and consumes it before sampling', () => {
    const guard = manager.match(/slot->memory_session = 0;\s+if \(([^;]+)\) \{\s+slot->memory_session = request.memory_session;/u)[1];
    // Evaluate the native predicate with pointer member access expressed as JS property access.
    const script = new vm.Script('(' + guard.replaceAll('->', '.') + ')');
    const eligible = (requestOverrides = {}, slotOverrides = {}, contextOverrides = {}) => {
      const empty = () => true;
      return script.runInNewContext({
        request: {
          memory_session: 12, prompt_tokens: { empty: () => false }, media_paths: { empty },
          load_state_path: { empty }, save_state_path: { empty }, save_prompt_state_path: { empty },
          ...requestOverrides,
        },
        slot: { id: 0, task_type: 1, ...slotOverrides },
        SLOT_TASK_TYPE_COMPLETION: 1, n_parallel: 1, parent_ctx: { model: true },
        llama_model_is_recurrent: () => false, llama_model_is_hybrid: () => false,
        llama_model_has_encoder: () => false, ...contextOverrides,
      });
    };
    expect(eligible()).toBe(true);
    for (const value of [0, -1]) expect(eligible({ memory_session: value })).toBe(false);
    expect(eligible({ prompt_tokens: { empty: () => true } })).toBe(false);
    for (const key of ['media_paths', 'load_state_path', 'save_state_path', 'save_prompt_state_path']) {
      expect(eligible({ [key]: { empty: () => false } })).toBe(false);
    }
    for (const key of ['llama_model_is_recurrent', 'llama_model_is_hybrid', 'llama_model_has_encoder']) {
      expect(eligible({}, {}, { [key]: () => true })).toBe(false);
    }
    expect(eligible({}, {}, { n_parallel: 2 })).toBe(false);
    expect(eligible({}, { id: 1 })).toBe(false);
    expect(eligible({}, { task_type: 2 })).toBe(false);
    expect(manager).toMatch(/slot->cache_tokens.clear\(\);\s+if \(parent_ctx->saved_session == slot->memory_session\) \{\s+slot->cache_tokens = std::move\(parent_ctx->saved_tokens\);\s+\}\s+\}\s+parent_ctx->forget_session\(\);/u);
    expect(manager.indexOf('parent_ctx->forget_session();')).toBeLessThan(manager.indexOf('slot->ctx_sampling = common_sampler_init('));
  });

  it('keeps only contiguous evaluated KV tokens from a successful bounded completion', () => {
    const complete = manager.split('void llama_rn_slot_manager::complete_slot(')[1].split('\n}')[0];
    const guard = complete.match(/if \((slot.memory_session[^;]+)\) \{\s+auto \* kv =/u)[1];
    const script = new vm.Script('(' + guard.replace('(size_t) ', '') + ')');
    const retain = overrides => script.runInNewContext({ slot: {
      memory_session: 1, n_past: 65536, cache_tokens: { size: () => 65536, capacity: () => 65536 }, stopped_limit: true,
      error_message: { empty: () => true }, should_use_mtp: () => false, ...overrides,
    } });
    for (const stop of ['stopped_limit', 'stopped_word', 'stopped_eos']) {
      expect(retain({ stopped_limit: false, [stop]: true })).toBe(true);
    }
    for (const field of ['incomplete', 'is_interrupted', 'context_full', 'truncated']) {
      expect(retain({ [field]: true })).toBe(false);
    }
    for (const invalid of [{ memory_session: 0 }, { n_past: 0 }, { n_past: 65537 }, { stopped_limit: false },
      { error_message: { empty: () => false } }, { should_use_mtp: () => true },
      { cache_tokens: { size: () => 65535, capacity: () => 65536 } },
      { cache_tokens: { size: () => 65536, capacity: () => 131072 } }]) {
      expect(retain(invalid)).toBe(false);
    }
    expect(complete).toMatch(/if \(kv && llama_memory_seq_pos_min\(kv, 0\) == 0 && llama_memory_seq_pos_max\(kv, 0\) == slot.n_past - 1\) \{\s+slot.cache_tokens.resize\(\(size_t\) slot.n_past\);\s+parent_ctx->saved_tokens = std::move\(slot.cache_tokens\);\s+parent_ctx->saved_session = slot.memory_session;/u);
    expect(complete).not.toMatch(/(?:save|load)_state|fopen|fstream/u);
  });

  it('rechecks the matching prefix and clears both session identity and tokens on cache reset', () => {
    const slot = read('cpp/rn-slot.cpp');
    expect(slot).toMatch(/memory_session = 0;\s+prompt_tokens.clear\(\);/u);
    const reuse = slot.split('else if ((memory_session > 0 || !load_state_path.empty()) && !cache_tokens.empty()) {')[1];
    expect(reuse).toContain('size_t n_matching = find_common_prefix_length(cache_tokens, tokens);');
    expect(reuse).toMatch(/if \(n_matching == tokens.size\(\) && n_matching > 0\) \{\s+n_past = n_matching - 1;/u);
    expect(reuse).toContain('n_past = reconcile_memory_to(n_past, /*tokens_have_media*/ false);');
    expect(read('cpp/rn-llama.cpp')).toMatch(/void llama_rn_context::clearCache\(bool clear_data\) \{\s+forget_session\(\);/u);
    expect(read('cpp/rn-llama.h')).toMatch(/void forget_session\(\) \{\s+saved_session = 0;\s+std::vector<llama_token>\(\).swap\(saved_tokens\);/u);
  });
});

describe('guarded native parallel terminal patch', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-parallel-terminal-'));
    copyLlamaPatchSources(root, { pristine: true });
    const dependencies = { 'llama.rn': VERSION };
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies }));
    fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ packages: { '': { dependencies }, 'node_modules/llama.rn': { version: VERSION } } }));
    fs.writeFileSync(path.join(root, 'node_modules/llama.rn/package.json'), JSON.stringify({ version: VERSION }));
  });
  afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

  it('applies from pristine, checks every source, and is idempotent', () => {
    expect(patchLlamaBridge(root).status).toBe('applied');
    expect(patchLlamaBridge(root, { check: true }).status).toBe('already-applied');
    for (const patch of SOURCE_PATCHES) expect(hashSource(fs.readFileSync(path.join(root, 'node_modules/llama.rn', patch.source), 'utf8'))).toBe(patch.afterSha256);
  });

  it('rejects unknown slot-manager source before writing any other patch', () => {
    fs.appendFileSync(path.join(root, 'node_modules/llama.rn/cpp/rn-slot-manager.cpp'), '\n// source drift\n');
    const paths = [...SOURCE_PATCHES.map(p => p.source), ...Object.keys(BUILD_FILES)];
    const snapshots = paths.map(file => hashSource(fs.readFileSync(path.join(root, 'node_modules/llama.rn', file), 'utf8')));
    expect(() => patchLlamaBridge(root)).toThrow(/source fingerprint mismatch/u);
    paths.forEach((file, i) => expect(hashSource(fs.readFileSync(path.join(root, 'node_modules/llama.rn', file), 'utf8'))).toBe(snapshots[i]));
  });

  it('preserves typed auxiliary error callbacks, worker-owned cancellation, and shared batch failure', () => {
    const manager = read('cpp/rn-slot-manager.cpp');
    const bridge = read('cpp/jsi/RNLlamaJSI.cpp');
    expect(manager).toContain('request.on_complete = on_error;');
    expect(manager).toContain('slot->on_complete_callback = request.on_complete;');
    expect(manager).toContain('slot->ctx_sampling == nullptr');
    expect(manager).toContain('slot->error_message = "parallel_slot_initialization_failed";');
    expect(manager).toContain('slot.error_message = "parallel_batch_decode_failed";');
    expect(manager).toContain('active_it->second->is_interrupted = true;');
    expect(bridge).toContain('tokens, normalize, resultCallback, requestId, errorCallback');
    expect(bridge).toContain('query, documents, normalize, resultCallback, requestId, errorCallback');
    expect(bridge).toContain('else if (callbacks.onResult)');
    expect(bridge).toContain('callbacks.onResult->call(rt, makeFloat32Array(rt, embCopy))');
    for (const types of ['src/jsi.ts', 'lib/typescript/jsi.d.ts']) {
      expect(read(types)).toContain('Float32Array | { error: string }');
      expect(read(types)).toContain('NativeRerankResult[] | { error: string }');
    }
  });

  it('keeps DONE slots occupied until native reset, so terminal delivery cannot authorize disable', () => {
    const manager = read('cpp/rn-slot-manager.cpp');
    const status = manager.slice(manager.indexOf('llama_rn_parallel_status llama_rn_slot_manager::get_status()'));
    const pending = manager.slice(manager.indexOf('bool llama_rn_slot_manager::has_pending_work()'));
    const occupied = status.match(/if \(([^\n]+)\) \{\n\s+status.active_slots\+\+/u)[1];
    const hasWork = pending.match(/if \((slot.state[^\n]+)\) \{\n\s+return true/u)[1];
    for (const expression of [occupied, hasWork]) {
      for (const [state, expected] of [[0, false], [1, true], [2, true], [3, true]]) {
        expect(vm.runInNewContext(expression, { slot: { state }, SLOT_STATE_IDLE: 0, SLOT_STATE_DONE: 3 })).toBe(expected);
      }
    }
  });
});
