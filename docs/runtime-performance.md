# Runtime Performance Architecture

Last updated: 2026-08-10

## Purpose

Pocket AI has several runtime paths where work can accidentally grow with chat history,
stream length, catalog consumers, or concurrent storage callers. This document records
the contracts that keep those paths bounded and the deterministic evidence used to
protect them.

These are correctness contracts as much as performance contracts. An optimization must
not weaken cancellation, crash recovery, attachment validation, model-load safety, cache
invalidation, or diagnostics privacy.

## Core contracts

- Streaming token callbacks do not traverse or serialize the durable chat history.
- Historical message arrays and message objects keep their reference identity while the
  active assistant output changes.
- Each inference request owns one cancellable prepared attachment payload reused by token
  counting and completion. Successfully parsed document sources may outlive that request only
  through the bounded process-local session cache used for follow-up reranking.
- Exact prompt-token results are reused only when the loaded context and every formatting
  input have the same identity.
- Streaming progress is stored separately from the durable thread as bounded operation,
  checkpoint, delta, and authoritative-head artifacts. The head is committed last and
  progress is removed only after a successful terminal commit.
- Editing or regenerating an earlier user turn keeps the complete old branch durable until
  recoverable replacement output exists and the replacement can be committed atomically.
- A saved conversation's active model is authoritative. Sending stays blocked until that
  exact model is loaded, and the engine repeats the model check immediately before native
  completion.
- Native prompt state is not cleared before ordinary turns or regeneration. Model/context
  replacement is the hard isolation boundary, while every request still supplies its
  complete, conversation-scoped prompt and current media set.
- Success, stop, and error finalization update the message, metrics, and thread state in
  one store mutation and one logical persistence transaction.
- Reasoning presentation parses normal delta streams in linear total character work.
- Model initialization never retries the same effective attempt in one load and preserves
  a bounded CPU fallback.
- Canceling one catalog consumer does not cancel independent consumers of shared work.
- Concurrent cache-size callers share one underlying native or JavaScript scan.

## Pipeline ownership

Eligible text uses the official one-slot queue. Explicit [two-answer
comparison](parallel-requests.md) keeps one outer generation owner and two
individually cancellable request records. Both prompts are prepared before native
decode; terminal result plus native slot release retains the aggregate owner.
Comparison remains ephemeral until one result enters the existing history
transaction. Reload/deletion/private reset cannot treat a free slot as a free
context.

| Concern | Primary owner | Enforced boundary |
|---|---|---|
| Prompt-window display | [`useTruncationTracking.ts`](../src/hooks/useTruncationTracking.ts) | Reuse the last idle result while a thread is generating |
| Inference request preparation | [`useChatSession.ts`](../src/hooks/useChatSession.ts) | Resolve attachments and final messages once per request |
| Document follow-up context | [`DocumentSessionContextCache.ts`](../src/services/DocumentSessionContextCache.ts) | Process-local global LRU with explicit ownership, bounded admission, and retryable release |
| Exact prompt counts | [`ExactPromptTokenCache.ts`](../src/services/ExactPromptTokenCache.ts) | Bounded LRU keyed by context and formatting identity |
| Cross-turn prompt state | [`PromptStateCachePolicy.ts`](../src/services/PromptStateCachePolicy.ts) | Explicit fail-closed llama.rn parameters; no implicit native default |
| Transient assistant output | [`chatStore.ts`](../src/store/chatStore.ts) | Keep durable history stable during token patches |
| Branch replacement | [`chatBranchReplacement.ts`](../src/store/chatBranchReplacement.ts) | Build and validate one canonical replacement plan for presentation, recovery, and terminal commit |
| Streaming crash recovery | [`chatPersistence.ts`](../src/store/chatPersistence.ts) | Publish bounded checkpoints/deltas through a head-last commit, not the full thread |
| Terminal state | [`chatStore.ts`](../src/store/chatStore.ts) | One atomic terminal mutation and persistence transaction |
| Reasoning presentation | [`chatPresentation.ts`](../src/utils/chatPresentation.ts) | Incremental delta parser with explicit snapshot resynchronization |
| Model initialization | [`LLMEngineService.initRetryPolicy.ts`](../src/services/LLMEngineService.initRetryPolicy.ts) | Unique bounded attempts, OOM upper bounds, CPU fallback |
| Catalog requests | [`ModelCatalogService.ts`](../src/services/ModelCatalogService.ts) | Per-consumer sessions over reference-counted shared resources |
| Cache-size measurement | [`StorageManagerService.ts`](../src/services/StorageManagerService.ts) and [`SystemMetricsService.ts`](../src/services/SystemMetricsService.ts) | TTL cache plus generation-safe single-flight scans |

## Chat generation

### Stable history during streaming

Both a direct assistant response and branch regeneration use transient assistant state.
For a new response, the durable thread contains the assistant placeholder and all
historical messages. During regeneration, it instead retains the previous terminal
assistant answer until terminal replacement succeeds. A transient runtime record owns the
latest assistant content, reasoning content, token rate, replacement target, and a stable
presentation array. Updating a token changes only the transient assistant object and a
streaming revision; it does not replace the durable thread, durable messages array, or
historical message objects.

The truncation hook returns the last idle truncation state before building a new inference
window when the thread is generating. The terminal transition invalidates that fast path
and performs one fresh calculation.

### Crash-consistent branch replacement

Editing an earlier user message or regenerating after a trailing model switch uses a
`BranchReplacementPlan`. The plan identifies the target user turn, preserves its supported
attachments and content parts, captures the currently selected model parameters, inserts
the one model-switch marker required by the surviving prefix, and clears any summary that
described the discarded tail. The same canonical builder materializes the presented
branch, a recovered partial branch, and every terminal branch outcome, so those paths
cannot disagree about ordering, model metadata, title derivation, or summary removal.

The store runtime mode is `replace_branch`. Starting it does not truncate or rewrite the
durable thread. The old branch, its persistence timestamp, commit revision, message array,
and message objects remain unchanged while prompt preparation runs and until output is
recoverable. The UI reads a transient presentation containing the edited user turn and an
empty streaming assistant. A token patch replaces only that assistant slot and retains the
presentation array and every prefix object by reference; it does not sanitize, stringify,
or persist the complete thread.

The active model's current generation parameters are copied into the plan. Branch startup
does not first synchronize those parameters into the durable thread. This avoids a
pre-output thread or index write while ensuring presentation, recovery, and terminal
commit all use the parameters that prepared the request.

After partial output, the separate bounded progress operation adds only the replacement
metadata needed for recovery:

- target user ID and creation timestamp;
- base durable `persistedAt` and optional commit revision;
- sanitized replacement user message and optional model-switch marker;
- bounded generation-parameter snapshot;
- transient assistant output and the existing stream identity fields.

It does not copy the old tail or complete thread. Hydration accepts the envelope only when
the durable record still has the exact base identity and target user. A missing thread, a
clear tombstone, a newer durable mutation, malformed metadata, or a mismatched target makes
the progress orphaned or stale; it is discarded without resurrecting or rewriting history.
Valid partial output is reconstructed from the committed checkpoint/delta chain,
materialized as a stopped branch, and durably committed before all progress artifacts are
removed.

Success, partial stop, and partial error each materialize and persist the full replacement
in one store mutation and one logical transaction. Success, stop, or error before output
restores the semantic old branch without a durable thread or index write when no progress
has been persisted. If recoverable progress was persisted and later cleared, the old branch
is recommitted with a newer durable identity before that stale progress is removed. If a
terminal or recovery write fails, the durable old branch remains authoritative and the
progress record remains available for a later recovery attempt; the store does not expose
an uncommitted recovered branch. Late callbacks are rejected after replacement, deletion,
clear-all, or a newer runtime revision.

Attachments belonging only to the discarded tail are cleanup candidates, but deletion is
deferred until the replacement has been committed successfully. A failed or empty
replacement therefore keeps every old attachment recoverable. Cleanup runs once after a
successful terminal or recovery commit and still preserves references shared by surviving
messages.

### Prepared inference requests

One generation request owns its attachment existence resolver and prepared message set.
Token counting, prompt-window selection, and completion reuse that prepared payload. A
stable retained URI from earlier history is checked once per request. The newest user
message is the only unstable attachment identity: when it still contributes attachments
to inference, each unique URI receives one dedicated uncached check at the final
time-of-check/time-of-use boundary before native completion. That check does not walk the
rest of history. A changed identity rebuilds the prepared message and its token budget;
a missing file fails with the normal latest-attachment error before the native call.
Cancellation checks remain between preparation stages.

The prompt preparation trace is split into:

- `chat.prompt.total`
- `chat.prompt.attachments`
- `chat.prompt.tokenize`
- `chat.prompt.finalize`

Metadata contains counts and outcomes, not prompt text, attachment paths, or file contents.

### Process-local document context

A successful document attachment turn transfers ownership of its parsed source to
`DocumentSessionContextCache`. Later questions in the same conversation can run a fresh,
question-aware selection over that source without reopening or reparsing the app-owned file.
Cached documents and newly attached documents share one fair prompt budget, and follow-up chunks
remain transient rather than being copied into each new chat message.

The global cache admits at most four document sources. Direct-text sources also share a
1,000,000-character JavaScript-heap ceiling, while native handles remain subject to the native
four-handle / 16 MiB limit. Large direct-text reranks yield to the React Native event loop at
bounded checkpoints so cancellation and input can be observed before the full source is rescored.

LRU eviction, branch reconciliation after a committed replacement, retention pruning, thread or
history deletion, private-storage blocking/reset, memory warnings, failures or cancellation before
ownership transfer, and process teardown release the affected owned sources. A failed native
release stays in a bounded pending-release queue and continues consuming capacity until a later
cleanup or admission operation retries it.
After process restart or eviction, ordinary follow-ups have only the bounded encrypted context from
the initial attachment turn; the app does not persist a full-document session index.

### Exact prompt-token cache

The exact-count cache is bounded by entry count and approximate bytes. Its key includes:

- loaded context generation and model identity;
- the inference-message signature, including roles, content, media, and content parts;
- multimodal/projector readiness identity;
- reasoning enablement and format;
- generation-prompt and media-fallback options.

Concurrent lookups share one native tokenization promise. Rejected operations are evicted
immediately. A result is retained only after a successful consumer release, so a canceled
request cannot populate the cache for later work.

### Conversation-model and destructive-operation boundaries

The active thread's model is the source of truth for an existing conversation.
`settings.activeModelId` remains the default for a new chat and the last model selected
elsewhere, but it cannot silently rewrite an existing thread. Opening a saved chat either
loads its exact downloaded model or leaves input disabled with an explicit load, retry, or
Models action. Header selections use latest-operation-wins request identity; changing chats
or unmounting invalidates an older completion callback.

Every generation entry point carries the expected thread model into
`LLMEngineService.chatCompletion`. The service checks that identity before prompt work and
again at the native boundary. A mismatch fails with a typed error before completion starts,
without changing the thread model or leaving a branch replacement active.

Clearing all history first blocks new generation work and drains both pre-native prompt
preparation and native completion. A branch replacement is restored or invalidated before
the durable clear. The Storage Manager verifies the postcondition and reports
`chat_history_busy` when conversations remain instead of showing false success. Late
callbacks are generation-guarded and cannot recreate cleared messages.

### Cross-turn prompt state cache

Pocket AI integrates the prompt state cache exposed by `llama.rn` 0.12.7. This cache
is separate from the ordinary KV cache:

- the KV cache is the model's token-generation state for the active context;
- the prompt state cache may keep native checkpoints that avoid reprocessing a matching
  prompt prefix across turns.

Pocket AI does not implement a second JavaScript or native checkpoint format and does not
construct media cache keys. Each native context receives both
`state_cache_budget_mb` and `state_cache_max_checkpoints` explicitly, so the upstream
default can never enable optional memory silently. Ordinary turns and regeneration do not
call `clearCache`; this preserves the native lifecycle without claiming that the current
0 MiB profile reuses prefixes. Every completion still receives the full current request
payload. Changing conversations cannot inject another chat's messages, changing models
releases the old context, and changing or removing media changes the request payload and
prompt identity.

Production uses `state_cache_budget_mb: 0` and `state_cache_max_checkpoints: 8` on every
context initialization. A compile-time gate keeps the 64/128/160 MiB candidate-selection
infrastructure disabled, and the runtime adapter overwrites any accidental non-zero input.
This applies equally to requested, speculative fallback, OOM retry, CPU fallback, NPU,
and last-good warmup attempts.

The fail-closed policy does not treat the configured native budget as a hard memory cap.
The runtime may keep a pinned checkpoint and may allocate a new checkpoint before evicting
the old one; generic recurrent checkpoint size is not known in advance. Consequently, the
accurate production estimate records `promptStateCacheBytes: 0`, diagnostics report
`stateCacheEnabled: false`, and otherwise eligible architectures use the
`native_memory_bound_unverified` policy reason.

Calibration keys, initialization-attempt identity, persisted OOM bounds, and last-good
profile identity still include budget, checkpoint count, and policy version. Version 2
isolates the fail-closed policy from older non-zero records. A legacy non-zero profile
cannot authorize caching, and a successful 0 MiB load is not evidence for future
non-zero safety.

Current production makes no prompt state-cache performance claim. Enabling a non-zero
tier requires a corrected or upgraded native runtime with a verifiable strict memory
bound, followed by physical-device correctness, peak-memory, and performance validation.
Current llama.rn APIs also do not expose authoritative hit count, restored-token count,
checkpoint count, or actual allocated cache bytes, so Pocket AI does not synthesize those
metrics.

### Streaming persistence and recovery

Streaming patches never enter durable-thread persistence. A debounced V2 progress chain
contains only the active assistant output and the identity needed to match it to either
the durable placeholder or the terminal assistant being regenerated. Background flush
publishes the latest progress immediately. Immutable operation metadata is written once;
the first publication writes operation data, a full checkpoint, and the authoritative
head. Normal updates write one append/replace/clear delta and then the head. Compaction
writes an alternate full-checkpoint slot and then the head. The old chain remains readable
until that final head write succeeds.

The physical layout is fixed at two operation slots, two checkpoint slots, and 128 delta
slots per thread. Valid writers enforce raw record, operation, manifest, chunk, referenced
aggregate, assistant-content, reasoning-content, replacement-attachment, and replacement
content-part limits before publication. Normal updates use cached writer state and do not
reread or parse the previous full output. If a new snapshot exceeds capacity, the last
committed bounded prefix remains recoverable; unrelated durable mutations and the terminal
commit can still proceed.

Hydration reads the authoritative head first and accepts a V2 chain only when every
referenced operation, checkpoint, and ordered delta exists, stays within its UTF-8 and
aggregate limits, and has the same thread/message epoch. Missing, corrupt, cross-epoch,
duplicate, or out-of-order artifacts fail closed to the durable thread. Schema-V1 progress
remains readable and rotates lazily to a V2 checkpoint on the next accepted write.

An eligible assistant placeholder must match the progress identity. Empty streaming
placeholders are intentionally omitted from durable records, so ordinary recovery may
instead append the partial assistant as stopped when there is no newer or conflicting
terminal assistant. Regeneration progress must name the exact final assistant at the
thread tail and replaces that target rather than appending a duplicate. Thread deletion,
retention cleanup, clear-all, and private-storage reset remove the head first and then all
bounded data slots; malformed prefix keys are removed by exact key.

A terminal durable write happens before progress removal. If the durable write fails, the
committed progress chain remains available for recovery.

### Atomic terminal outcomes

Success, stop, and error use the same terminal store operation. That operation validates
the current assistant message ID, materializes the latest transient output, applies
inference and MTP metrics, updates thread timestamps/status, and persists the result.

The operation is idempotent: a stale or repeated callback cannot commit a replacement
message or create a second terminal transaction.

### Incremental reasoning presentation

The parser accepts deltas, accumulated snapshots, explicit native reasoning, and mixed
callback modes. It supports the reasoning delimiters used by current llama.cpp-compatible
models, including tags split across callback boundaries. Delta input advances from the
previous parser state. `LLMEngineService` marks llama.rn's accumulated content and
reasoning callbacks as cumulative. Those snapshots advance by length and process only
their new suffix, without comparing or rescanning the old prefix. An explicitly marked
replacement or a shrinking cumulative snapshot is processed once at snapshot length to
resynchronize, after which later snapshots or deltas remain incremental. In mixed mode,
deltas advance the same consumed-length cursor, so a later cumulative snapshot does not
replay them. A producer must not mark a callback as cumulative if it cannot guarantee
prefix-extension semantics.
Raw `accumulatedText` and llama.rn's filtered `content` use distinct source identities;
switching between them performs one explicit resynchronization instead of applying one
source's length cursor to the other.

The parser exposes a processed-character counter for deterministic complexity tests. It
does not invoke Markdown rendering on the streaming callback path.

## Model initialization

Initialization profiles and individual attempts have normalized identities. The retry
guard rejects exact duplicates, records probable-OOM upper bounds, and allows only safer
GPU-layer candidates under the same memory conditions. Layer retries are unique,
descending, and limited to four candidates. The overall profile list and accelerator
attempt count are bounded, while a CPU fallback is retained.

Speculative and base-only initialization are distinct attempts. A failed speculative MTP
attempt may fall back to the same base profile without MTP once; it does not make that base
attempt an unlimited retry path. Existing model-load progress throttling remains separate
from retry selection.

`model.init.total` spans cover the complete initialization lifecycle.
`model.init.attempt` spans and marks record normalized backend/profile fields, duration,
outcome, probable-OOM state, and a bounded failure category. The
`model.init.profileSkipped` counter covers guarded or unavailable profiles, while
`model.init.profileDuplicate` is the subset rejected as an exact attempt duplicate. Model
paths and raw native errors are not trace metadata.

## Notification lifecycle

Notification service setup is a synchronous single-flight boundary around the asynchronous
handler, Android channel, response-listener, and initial-response work. Concurrent callers
await the same promise. Success publishes one listener; a failed attempt removes any
partial listener and resets the promise for retry. Root unmount/dispose advances a
generation guard so an older in-flight initialization cannot publish a subscription later.

Inference notification taps validate the target against the current chat store before
changing `activeThreadId`. A missing, deleted, malformed, or rejected target shows neutral
localized copy and opens the conversation list. Deleting a thread also dismisses its
deterministic inference notification. Notification payload content and user-generated
conversation names are not logged.

## Catalog request ownership

Each mounted catalog hook owns a `CatalogSearchSession`. A query change or unmount cancels
only that session. Model-details calls accept their caller's `AbortSignal` and are not tied
to another screen's search generation.

Tree, readme, file-probe, and deferred-metadata requests can still be shared. Each shared
entry tracks its consumers; detaching one consumer removes its listener and rejects only
that consumer. The underlying request is aborted only after the last consumer detaches.
Settled and aborted entries are removed by identity so a late request cannot delete an
active replacement.

Manual cache clear remains global: it advances the cache generation, aborts catalog work,
and prevents late responses from repopulating cleared caches. Token changes cancel stale
authenticated work from an incompatible authorization epoch. They also clear model
snapshots, resolved probe state, and persisted snapshots so visibility is reconciled under
the new credentials. The models catalog UI requests pages of 8, and deferred metadata
remains a bounded batch of 4.

## Cache-size scans

`SystemMetricsService` coalesces direct Android bridge calls into one promise.
`StorageManagerService` adds a second single-flight boundary around the complete
native-to-JavaScript fallback operation and stores successful results in the existing
60-second TTL cache.

Clear, quarantine refresh, and quarantine cleanup advance a measurement generation,
clear the TTL cache, and detach active single-flight entries. A scan that started in an
older generation may finish for its original callers, but it cannot restore stale cache
state or remove a newer in-flight request. Rejections and filesystem failures are not
cached, so the next caller retries.

The live React Native `http-cache` directory is excluded from size reporting by both the
Android native implementation and the JavaScript fallback. The TypeScript
`clearActiveCache()` traversal separately excludes it from deletion.

## Runtime tracing

Open **Settings → Performance** to enable instrumentation, inspect counters/spans/events,
and copy, share, save, or dump a trace. Traces are held in memory and the event list is
bounded.

Important trace families include:

| Family | What it establishes |
|---|---|
| `chat.prompt.*` | Attachment, tokenization, window, and final preparation stages |
| `chat.stream.nativeCallback`, `chat.stream.presentation`, `chat.stream.presentationCharacters`, `chat.stream.patch`, and `chat.stream.historyTraversal` | Native callbacks, parser applications, characters consumed by presentation parsing, streaming patches, and accidental history traversal |
| `chat.persist.*` | Sanitization, serialization, storage writes, bytes, progress, and terminal writes |
| `chat.turn.*` | Terminal mutation and persistence-transaction counts |
| `chat.modelMismatchBlocked` and `chat.modelSelection.{applied,stale,failed,invalidated}` | Service-boundary model blocks and bounded latest-operation outcomes |
| `chat.history.clear` | `generationWorkStopped`, success/failure outcome, and bounded `chat_history_busy` failure category |
| `model.init.total`, `model.init.attempt`, `model.init.profileSkipped`, and `model.init.profileDuplicate` | Total load lifecycle, bounded attempt sequence, guarded skips, and duplicate rejection |
| model diagnostics state-cache fields | Selected budget/checkpoints, enablement, eligibility, policy reason/version, reserved bytes, architecture, and backend |
| `notification.initialization` and `notification.staleTarget` | Privacy-safe initialization outcome/failure category and boolean `staleNotificationTarget`; no payload content |
| `catalog.search.*` | Per-session lifecycle and cancellation reason |
| `catalog.resource.*` | Shared request count, deduplication, and consumer detach |
| `catalog.deferredMetadata.batch` | Bounded deferred-metadata batch work |
| `storage.cacheScan*` | Scan span, native invocation, JavaScript fallback, and deduplicated callers |

New trace metadata must remain bounded and must not include prompts, message content,
tokens, authorization headers, local paths, model paths, or document contents.

## Deterministic before/after evidence

Mandatory regression tests use call counts, references, bytes, transactions, and processed
characters instead of wall-clock thresholds.

| Area | Earlier cost or risk | Current deterministic proof |
|---|---|---|
| Truncation display | The inference window could be built before the generating-state fast return | 100 patches in a 1,000-message thread add 0 `getThreadInferenceWindow` calls; terminal state adds 1 |
| Attachment preparation | Token counting and final completion could resolve the same retained history repeatedly or use a newly missing file | Stable retained history is checked once; only the latest attachment receives one final TOCTOU recheck, and deletion before completion prevents the native call |
| Document follow-ups | Every question could reopen and reparse the same document or persist duplicate selected chunks | `document-session-follow-up` requires exactly 1 native prepare, 2 successful selections, and no duplicate persisted document attachment |
| Prompt tokenization | Identical work in a later generation could call the native tokenizer again | Concurrent and settled identical keys produce 1 native count; every context/format/media identity change is a miss |
| Prompt state lifecycle | Ordinary turns, regeneration, chat changes, model changes, or media changes could clear too much or reuse incompatible input | Two ordinary turns and regeneration call native completion without `clearCache`; chat B contains no chat A payload; a model switch releases and replaces the context; image A, image B, and text-only requests carry distinct media payloads |
| Streaming state | Every patch replaced the thread/messages path | 100 patches retain the durable thread, messages array, presentation array, and all 1,000 historical objects |
| Streaming persistence | A streaming flush could sanitize/serialize the full thread or repeatedly rewrite the full assistant prefix | 100 in-memory patches produce 0 durable sanitizations, stringifications, or thread writes. Initial flush performs 3 bounded writes (operation, checkpoint, head); normal flushes perform 2 (delta, head). The 1 KiB/64 KiB/512 KiB fixtures parse no previous snapshot, write operation metadata once, and serialize at most 3x the final assistant characters including compaction |
| Branch replacement | Editing an earlier turn durably removed the old tail before the first replacement token | Over 1,000 messages, 100 replacement patches retain the durable thread, durable message array, presentation array, and surviving prefix objects; they perform 0 full-thread sanitizations/stringifications/writes, and one flush publishes one bounded operation/checkpoint/head set |
| Terminal state | Content, metrics, and status could settle through separate mutations | Success/stop/error use 1 store mutation and 1 logical terminal persistence transaction, with stale-ID and idempotency checks |
| Reasoning parsing | Each callback could rescan accumulated output | Delta streams and 256 prefix-growing native content snapshots report processed characters exactly equal to final input length; an explicit replacement adds its length once |
| Model initialization | Duplicate or known-bad accelerator profiles could be retried | Candidate keys are unique, GPU layers descend, known OOM upper bounds are skipped, and CPU fallback remains |
| Catalog cancellation | Singleton-wide cancellation could abort unrelated screens | Two consumers share one resource call; detaching one leaves the other running; the last detach aborts and all maps/listeners settle empty |
| Cache-size measurement | N concurrent callers could enqueue N full scans | 8 direct bridge callers use 1 native invocation; 6 storage callers use 1 native invocation; 5 JavaScript-fallback callers use 1 filesystem walk |

The fixtures cover 20, 200, and 1,000 historical messages; short and
8K-token-equivalent outputs; reasoning; image, audio, and document history; and model
switch markers.

## Current-head Android branch evidence

The deterministic counters above are complemented by a destructive, ordered device pack:

```bash
npm run android:scenarios:branch-regeneration -- --fail-on-skip
```

The pack builds and installs a release APK, then authenticates its exact Git, input, APK,
install, device, and ABI provenance before allowing a destructive step. It covers pre-token
and post-checkpoint force-stop recovery, stop-before-output, stop-after-partial, successful
replacement, reasoning removal after settle and relaunch, image/document/audio identity,
conversation deletion, and clear-history persistence after relaunch.

Replacement checks use a full pre-operation assistant baseline. A passing operation must
produce the newly observed terminal assistant directly after the target user; an unrelated,
reused, reordered, or non-complete assistant cannot satisfy the success gate. Partial
recovery must retain exactly one stopped replacement without duplicate message IDs. The
reasoning case proves stale thought state is removed from both the settled and rehydrated
topology. Attachment cases bind the prepared user attachment IDs to the resulting assistant
generation rather than relying on visible labels alone.

The final steps delete the fixture and clear all chat history, so the pack is one-shot and
requires disposable prepared data. Its exact preconditions, 15 stable scenario IDs, and
evidence locations are documented in the
[Release Checklist](./release-checklist.md#destructive-branch-regeneration-pack).

The broader model/backend/state-cache A/B procedure, including warm turns, memory
pressure, model switching, notification concurrency, and multimodal invalidation, is in
the [Runtime Hardening Device Validation Runbook](./runtime-hardening-device-validation.md).

For this pack, the supporting accessibility and generation-control evidence is compiled
into a verified QA release build. Shipping Android builds reject that configuration.
Published scenario logs and JSON reports are app-scoped, bounded, and sanitized; raw
collector files stay in task-private cache storage and are removed after evidence is
derived. Screenshots and UI hierarchy XML are raw visible-state evidence, so the fixture
must use synthetic, non-sensitive content and those artifacts must be reviewed before
sharing.

## Native and measurement limits

- Android performs the actual cache-tree walk on a single native executor, off the
  JavaScript thread. The walk is bounded by visited-node, depth, and elapsed-time limits;
  it incrementally enumerates entries, rejects symlinks and out-of-root canonical paths,
  and preserves the live `http-cache` directory.
- Native cache scans are generation-aware and cooperatively interrupted by clear, refresh,
  or React-context teardown. The executor has no waiting queue: a replacement request that
  arrives before cancellation settles fails fast and uses the bounded JavaScript fallback
  instead of accumulating native work. Android versions below 8 use that fallback because
  the incremental native directory API is unavailable there.
- iOS has no native cache-size method in this module and uses the bounded JavaScript
  fallback.
- Model initialization duration and throughput remain device-, model-, backend-, and
  thermal-state dependent. Do not convert these contracts into fixed timing assertions.
- The in-app trace is bounded diagnostic evidence, not a full native profiler. Use device
  tracing when investigating scheduler, GPU, NPU, filesystem, or thermal behavior.

## Verification

For changes to the runtime paths described here, run one deterministic gate:

```bash
npm run verify:mobile-change
```

This already includes typecheck, lint, and Jest. Follow [Quality checks](../CONTRIBUTING.md#quality-checks)
for focused changes, coverage collection, and reuse of completed checks. Documentation-only
edits do not require this runtime gate.

Runtime/storage behavior changes also require the relevant device scenarios. Run them directly
after a successful base gate, or select the Android aggregate instead of the base gate when its
runtime pack covers the change. Record unavailable or unauthorized device checks as unverified.
Keep hard wall-clock thresholds out of required CI; use manual device traces for timing comparisons.
