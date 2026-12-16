# Bounded llama requests

Pocket AI uses the **llama.rn 0.13.0** queue with a [guarded native patch](../patches/llama-rn-0.13.0.js).
Ordinary text, document embeddings and reranking each use one slot. **Compare
two answers** requests two alternatives for the same text turn on one model.

## Live prompt reuse

An ordinary follow-up can reuse a matching part of the previous prompt and
answer while the same CPU context stays loaded. The app keeps a single
conversation position in RAM. It writes no session file and makes no second
copy of the key/value cache. Reopening a saved chat after a restart builds
the prompt from history again.

- [ChatPromptSession](../src/services/ChatPromptSession.ts) checks the thread
  and the immediately preceding completed assistant message. A fresh assistant
  ID must follow a user turn. A regenerated reply, attachments, tool history
  or temporary document context rule out this path. Only a numeric session key
  crosses the bridge to identify the owner.
- The engine requires one slot, CPU execution with GPU acceleration off and
  zero offloaded layers, ordinary text output, the model template and no
  content prefill. Comparisons, probability probes, speculative decoding,
  structured output and media or tool requests cannot resume that sequence.
- The native patch consumes the previous key on admission. It excludes
  recurrent, hybrid and encoder models. An uninterrupted completion must end
  at EOS, a stop word or its generation limit without truncation or a full
  context. Only evaluated tokens with contiguous sequence-zero KV positions
  qualify. The saved token vector is bounded to 65,536 entries, including
  capacity. A sampled last token can still be outside the evaluated range.
- The decoder matches token IDs from the beginning and checks that the live
  sequence can roll back to that point. A full match still requires evaluating
  the last token for fresh logits. A mismatch or unusable state can require
  processing the whole prompt again.

Changing context or applying LoRA invalidates the previous owner. The engine
clears queued state before switching to exclusive decoding. Clearing chat
history and locking private storage invalidate the live marker and exact
token counts. When queued state is present, the engine reserves the idle
context for `clearCache(true)`. Unconfirmed clearing requires recovery.

Generation diagnostics report `reusedPromptTokens` only for valid
`timings.cache_n` and `timings.prompt_n` counts whose sum equals
`tokens_evaluated`. At least one prompt token must be evaluated. A positive
`tokens_cached` alone says nothing about reuse. The Stage 3 `session_resume`
check requires a positive reused count for a follow-up, zero for the same
prompt under a different chat owner, identical short greedy answers and
unchanged history. This describes a check, with no new device result claimed.

## Compare two answers

The chat control captures one history snapshot and two generation configurations.
Temperature and seed distinguish the alternatives without changing saved global
settings. Each variant has its own status and Stop action. Only **Use this answer**
commits a result through the existing history replacement transaction. Closing the
panel preserves the previous answer and branch. Results are process-local; restart
does not resume a comparison or execute a saved tool call.

The first comparison profile supports CPU text models with known llama/qwen2/qwen3
metadata and a verified memory budget. Tools, document retrieval, audio/vision,
speech and speculative decoding use their existing exclusive paths. The control
explains incompatible chat contents. Unsupported or insufficient-memory profiles
retain ordinary sequential chat; comparison does not silently change the selected
model, backend, adapters or output constraint.

Explicit prefill (`n_predict: 0`) and probability diagnostics keep the
exclusive completion path and clear any queued prompt state first.

Both requests use `PreparedLlamaRequest`, including one frozen clock, grammar/schema,
parser metadata, prefill and stops. Both exact formatted token counts are computed
before either native request starts. Each prompt plus its bounded output and reserve
must fit its own context. JSON constraints are validated independently. Custom GBNF
uses native grammar enforcement; interrupted or truncated output is not proof of a
complete grammar result. No second formatter or network service is involved.

## Context and memory

There is still one heavy `LlamaContext`. The existing auxiliary sequence owner
captures A's effective load profile and ordered LoRA bindings, releases A, loads a
temporary same-model comparison context, drains it and restores A. Selection and
private-storage changes invalidate publication and stale restoration.

At load time, `n_parallel` reserves the maximum sequence capacity. Enabling
two slots on a context loaded for one is unsupported. The slot manager divides
actual total `n_ctx` by enabled slots. Comparison therefore requests twice the
ordinary per-request context allocation: a 4096-token profile requests 8192 total
tokens for two 4096-token requests. It does not relabel 2048 tokens as 4096.

The transient profile keeps the same context-wide backend, KV types, batch/ubatch,
threads and LoRA settings, with context shifting disabled. Memory admission counts
the full model, adapter, KV, compute and safety estimates plus concurrent
sampler/parser/result reserves. Unknown or insufficient fit rejects comparison.
Batch and microbatch are each limited to 512 for the initial comparison profile;
their activation and staging reserves are counted separately from KV memory.
Its slot count, total/per-request context and allocation policy are recorded in
comparison diagnostics and request profile identity. This allocation does not
read or write single-slot calibration or last-good records; restored A retains
its ordinary profile. Two-slot fit is not inferred from one-slot success.

The separate checkpoint policy keeps `state_cache_budget_mb` at **0** and
`state_cache_max_checkpoints` at **8**. Live reuse works within the existing
context allocation. The app does not save or load native session files.

## Request ownership and cancellation

`LlamaParallelRequests` is bounded ownership accounting around the official queue,
not an additional scheduler. It accepts at most six jobs; native capacity is at
most two slots. Each completion captures an app ID, owner, model/file identity,
context epoch, effective profile identity and prepared prompt/output snapshot.
Callbacks close over that request before admission begins. They never route to
whichever chat happens to be active.

The outer Promise returns a native handle; the handle's inner Promise represents
the eventual result. Callbacks can arrive before the outer Promise resolves.
Repeated app IDs reuse the same active operation only when the complete snapshot
matches. An admission failure retains its reservation until native status confirms
the observed request has left the worker, or the whole queue is idle when no ID
was delivered. JSI can fail to deliver a handle after enqueueing work. Native IDs are
scoped to the captured context/epoch.

States distinguish admission, queueing, native execution, cancelling and terminal
completed/cancelled/error outcomes. Repeated terminal or late token/status events
cannot republish an answer. Stop before admission records intent and calls the
returned handle's `stop()` as soon as its ID becomes available. Stop acknowledgement
is not settlement. A queued cancellation cannot start later; running Stop targets
one request and leaves its neighboring slot alone.

Ownership remains until both the result settles and a native status barrier proves
the request has left the worker. The guarded native patch counts DONE slots as
occupied until reset; a terminal callback alone can precede that reset. Conversely,
disappearance from status without a terminal result is not a drain receipt.
Unknown drain remains subject to the engine's recovery quarantine. No timeout is
used as permission to release a model, adapter, projector, codec or file.
Ordinary queued text also has a 120-second inactivity watchdog, renewed by native
tokens. A missing Stop acknowledgement is bounded at the caller while its actual
pending operation remains owned; neither watchdog enables early unload or retry.

Enable/configure/disable are permitted only under the existing exclusive engine
owner at a confirmed idle boundary. Subscriptions acquired after their owner is
invalidated are removed immediately, and callbacks remain owner-guarded after
unsubscription. Global unload/reset/background handling stops all requests owned
by its generation and drains the aggregate; a variant's Stop remains individual.

## Document retrieval

`DocumentRetrievalRuntime` enables one slot per auxiliary context and issues one
accepted job at a time through `parallel.embedding` and `parallel.rerank`. B and C
remain sequential under the same A+LoRA → B → C → A owner, including local-tool
handoffs. Source/chunk identity, finite/unit-vector checks, original rerank indexes,
document correspondence and atomic index publication remain enforced.

Embedding/rerank handles have no public `stop()`. Cancellation stops issuing new
jobs, suppresses the cancelled result and waits for accepted jobs to settle before
releasing the auxiliary context or restoring A. It never calls `stopCompletion`
as a generic auxiliary cancellation API, nor retries an already-started job through
the old API.

E5 uses mean pooling and L2 normalization (`embd_normalize: 2`). Queued BGE
scoring returns raw rank-pooling `data[0]`. The app requests `normalize: -1`
and rejects the native failed-pair sentinel. The runtime and patch fingerprint
prevents incompatible indexes from being reused.

## Pinned upstream corrections and evidence

The version/hash-guarded patch fixes queued auxiliary errors that otherwise free
the native slot while leaving the JS result Promise pending. Typed terminal error
payloads reject the inner Promise, including errors arriving before admission.
Per-slot initialization/sampler failures terminate their owner; a shared batch
decode failure correctly fails every affected slot. Queue logs omit tokens,
stopping words, embeddings and private paths. These source changes require a new
native binary; JavaScript tests are not inference evidence.

See the pinned [JS wrappers](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts),
[types](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/types.ts),
[JSI admission and callbacks](https://github.com/mybigday/llama.rn/blob/v0.13.0/cpp/jsi/RNLlamaJSI.cpp),
[slot manager](https://github.com/mybigday/llama.rn/blob/v0.13.0/cpp/rn-slot-manager.cpp)
and [slot implementation](https://github.com/mybigday/llama.rn/blob/v0.13.0/cpp/rn-slot.cpp).
The app-specific `memory_session` key is internal to the patch.

Native acceptance must report one-slot queue/Stop/retry, two-slot execution overlap,
isolated callbacks/results, individual Stop, ordinary UI selection, queued B/C and
A+LoRA restoration separately. Two unsettled JS Promises do not prove parallel
decode. Sequential/two-slot time, TTFT and memory measurements establish observations,
not a promised speedup. Source commit, APK identity, hosted CI and actual inference
receipts remain separate evidence categories.

The [Stage 8.1 Android CPU report](validation/llama-rn-stage8/acceptance.md)
covered the recorded source and APKs. It predates the current live reuse path
and cannot establish correctness or speed on this build.
