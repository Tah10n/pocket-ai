# llama.rn capability inventory

Pocket AI pins **llama.rn 0.13.0** in `package.json` and `package-lock.json`.
Read the [upstream API](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts)
together with the [application patch](../patches/llama-rn-0.13.0.js).
The patch checks source hashes before modifying the bridge, slot manager and
sources under `vendor/llama.cpp` and `vendor/codec.cpp`. Native changes require
a rebuilt binary.

## Stable runtime compatibility review

The inventory distinguishes implemented paths from device results. Earlier
[Android speech](validation/llama-rn-stage6/acceptance.md),
[recording](validation/llama-rn-stage7/acceptance.md) and
[queue](validation/llama-rn-stage8/acceptance.md) checks covered the specific
builds, models and backends in those reports. They do not validate the
current runtime, live prompt reuse, MP4 input or Russian speech.

| Area | Current integration | What to verify on a new build |
| --- | --- | --- |
| Chat | One live CPU slot can reuse an evaluated token prefix for the next turn in the same chat. | Compare a continuation with the same prompt under another owner. Check cancellation and clearing. |
| Video | Android prepares one short silent AVC clip for a loaded vision model. | Check admission, decoding, frame content and rejection of invalid clips. |
| Speech | Codec voices, ready PCM speaker handles and token or latent decoding follow the stable API. | Check each exact model and codec pair, spoken content, cancellation, cleanup and chat restoration. |
| Queue | The adapter handles typed embedding callbacks and terminal errors. | Confirm cancellation and native slot release on the target backend. |

## Stage 2 resource workflow

The **Chat models** catalog, its file picker and the chat switcher hide dedicated
embedding, reranking, speech synthesis and transcription files. Audio chat
models can still appear with their matching projectors. The catalog also excludes
confirmed decision-only models, LoRA adapters with rank suffixes such as
**LoRA-r2-F16**, and numbered parts of multi-file GGUFs. The file picker skips
recognizable support files such as calibration matrices, vocabulary files,
patches and DFlash drafts. A quantized model can still include **imatrix**
in its name. Only standalone weights qualify for a chat download and a memory
estimate. Previously downloaded files can still be removed from storage.
File-specific declarations can distinguish
chat variants inside a mixed repository. Older files without purpose metadata
remain available for chat. **Settings → Chat features** groups **Document search**
and **Read aloud**. Each has its own selection and downloads.

Model details shows independent purpose evidence for chat, embedding, reranker and TTS.
Catalog task and model-card declarations and GGUF metadata remain distinct from filename,
tag and manual hints. None proves native compatibility. A discovery hint alone
does not change an existing chat or authorize a new runtime capability.
Input audio support does not imply speech synthesis. Evidence survives public catalog
cache, registry hydration and refresh. Native check receipts belong to the exact
source/revision/path/checksum/size and are invalidated when that file changes.

Auxiliary selections live in encrypted settings separately from the chat selection.
Model details offers an explicit load check for small CPU embedding/rank profiles;
the bounded context and workspace reserve use a conservative, low-confidence policy.
Unknown overhead, including TTS loading in this stage, blocks the check rather than
assuming zero bytes or applying a chat estimate. Preparing TTS files remains available.
The selected pooling comes from the model by default; rank checks request rank pooling.
An explicit QA embedding call validates dimensions and finite values without exposing
vectors. Document indexing is a separate operation described in Stage 5.

Before loading an embedding or reranking model, the app waits for any earlier
memory measurement to finish and requests a fresh one. When Android reports
normal memory pressure and only the free memory limit falls short, the app
checks again after 250 ms and, if needed, another 500 ms. After recovery it
verifies the file again and confirms the full memory budget before loading.
The same checks apply to document search.

The existing artifact manifest and download queue now manage GGUF `tts_codec` (also
called vocoder) and `lora_adapter` resources. Users bind a real source URL, published
file size and optional expected SHA-256, then explicitly prepare or retry the selected
file. Pause/cancel state survives restart. TTS selects one codec; adapters can have
multiple selections. Binding follows the base file identity. An optional companion
failure never makes the installed base chat file corrupt. A size-only check is labelled
separately from matching a source checksum. Source-identical installed companions can
be reused after validation; physical paths are counted once and shared files survive
removal of another owner. No content-addressed store is introduced.

`LLMEngineService` owns one heavy context, including pending initialization, native
operations and release. Auxiliary loading reserves its existing lifecycle queue,
refuses an active user response, temporarily releases idle chat A when present, checks B, releases B
and restores a suspended A only while the chat selection, saved profile, file identity and private
storage are still current. It never substitutes B for the selected chat model. Errors
and timeouts keep uncertain native resources blocked; a timer is not a release receipt.
Deletion uses the same ownership barrier. Restore errors stay visible and do not
rewrite history or silently choose another model.

File presence, selection, available memory and native execution are distinct
checks. Ordinary and auxiliary contexts use one slot. Explicit two-answer
comparison uses two slots in one context. All contexts keep
`state_cache_budget_mb: 0` and `state_cache_max_checkpoints: 8`. The separate
[live prompt reuse path](parallel-requests.md#live-prompt-reuse) retains a
bounded list of evaluated token IDs in RAM alongside the current CPU context.
It creates no session files or additional KV copy.
See [stage 2 Android acceptance](llama-rn-013-stage2-acceptance.md) for actual native
results, exact fixtures and independently reported unavailable combinations.

## Stage 5 document retrieval

The current chat's **Document search** control selects **Keywords** or **Hybrid**, with optional **Local reranking**. Legacy chats default to Keywords with reranking off. Auxiliary selections remain separate from chat model A. The panel lists up to four ready document attachments committed to that chat. Compatible prepared documents show readiness independently from the last search's actual mode and fallback reason, which are process-local. **Prepare** indexes a document without embedding a query or running the reranker; cancelling preparation shows **Cancelling** until actual settlement and does not publish partial readiness. Merely opening the control or restoring history does not start inference or indexing. Explicit expansion can read AnyDoc version metadata through `getVersion`; unknown or changed extractor metadata cannot establish compatible readiness.

`DocumentRetrievalService` is shared by ordinary document turns, follow-ups, editing/regeneration and `search_attached_documents`. Native pooled vectors cover bounded enumeration of the full parsed structural source, rather than only a lexical shortlist. Long prose is divided using the actual prefixed tokenizer; atomic code, table, list and sheet chunks that do not fit are rejected. Cosine ranking keeps the best subchunk per original structural chunk. Reciprocal rank fusion combines lexical and semantic positions. The optional cross-encoder receives at most eight candidates, reserving a candidate from each available document before filling remaining slots.

Encrypted derived indexes include source/extractor/chunking identities, exact model bytes and SHA-256, source revision, tokenizer and special-token rules, prefixes, pooling, dimensions, normalization and runtime/source-patch identity. An index is readable only after its final manifest commits. Restart reuses compatible vectors and reopens only currently owned attachment files. Stale or unfinished generations do not become ready. After successful chat hydration, startup scope/manifest reconciliation also removes ready indexes whose committed document owner disappeared; unknown hydration ownership does not trigger that purge. This reconciliation starts no parser or inference work. Draft indexes publish only after the attachment transaction commits. Removed attachments, committed branch pruning, chat deletion and private-data reset invalidate the corresponding derived data.

When a chat model A is loaded, one existing engine owner spans A → B → A for Hybrid and A → B → C → A with reranking. Preparation can run without a loaded A; publication still requires current committed attachment ownership. Keywords with reranking uses C without an embedding model/index and restores A when it was suspended; empty/overview queries retain the existing overview path without either auxiliary call. B and C run sequentially and cannot overlap a user response. When A was suspended, restoration verifies its actual effective profile, including ordered LoRA bindings/scales and companion identity. A confirmed safe failure can use the existing lexical path with an explicit reason. After admitted native work, fallback or continuation requires confirmed safe drain and a verified restoration receipt. Cancellation, changed ownership, unknown native drain or failed restoration cannot become a hidden fallback or a continued response. The actual callback, including tokenization, source enumeration and the complete in-flight rerank batch, retains ownership until settlement. Stop can restore unchanged A after confirmed drain but cannot continue the cancelled request; the queued embedding and reranking handles expose no individual cancellation method. `parallel.embedding` and `parallel.rerank` now run with one enabled slot under that same owner. Their handles have no individual Stop; admission, final settlement and native slot release remain separate. `n_parallel: 1`, `state_cache_budget_mb: 0` and `state_cache_max_checkpoints: 8` remain unchanged.

The initial admitted profiles are the exact multilingual E5-small Q8_0 embedding and BGE-reranker-v2-m3 Q4_K_M artifacts in [the pinned fixture manifest](validation/llama-rn-stage5/retrieval-fixtures.json). [Model sources and native limits](validation/llama-rn-stage5/model-sources.md) record licenses, metadata, English/Russian scope and the pinned runtime's pair-format discrepancy. Auxiliary contexts use CPU with zero GPU layers, 512 context tokens and a complete input cap of 511 tokens. E5 uses mean pooling and L2 normalization (native 2); BGE uses rank pooling and no embedding normalization (native -1). The queued reranker returns raw rank scores. The app requests `normalize: -1` and preserves their relative meaning. Source-patch identity invalidates incompatible old indexes. The embedding API does not provide a complete per-token matrix for pooling none; document retrieval admits only the verified pooled profile. Equal dimensions, filenames and language tags do not establish compatibility. The existing native function-static embedding dimension requires a process guard across all embedding call sites; 384 is the selected fixture's dimension, not a universal default.

Application checks cover service routing, cache identities, native arguments, invalid vectors/indexes, quotas and deferred cancellation/ownership/drain. [Android CPU acceptance](llama-rn-013-stage5-acceptance.md) passed the four baseline scenarios and all fourteen Stage 5 steps on public source `bff98b9c8e239b87167359c0359670ce0fb288e1`. All 36 frozen English/Russian cases ran without fallback; preparation/search Stop, cold vector reuse and deletion after another restart passed. Actual A+LoRA → B → C → A → answer used three retrieved chunks and 159 evaluated prompt tokens. Genuine Hybrid-only tool continuation used 641 evaluated prompt tokens under the unchanged ten-second tool deadline. Tool+C continuation within that deadline remains unverified; separate corpus and LoRA cases establish C execution. Ordinary EN/RU controls and touch bounds were reviewed separately; transient Cancelling and numeric progress were not captured, and one Keywords+C comparison answer was incorrect.

## Stage 6 local speech: implementation and verification boundaries

[Local speech](local-tts.md) covers the editable preview and reading a
completed answer aloud. `TtsService` owns one native operation at a time.
It can suspend an idle chat model, load the speech model and codec, then
restore the same chat profile if still current. Speech can also run without
a loaded chat model. A change to the source, text, language or selection
invalidates the request. Synthesis creates no history item.

The [execution profiles](../src/services/TtsExecutionProfiles.ts) bind exact
model and codec hashes, language, memory estimates, frame limits and sample
rates. Setup recommends OuteTTS 1.0 with DAC for English and Chatterbox
Multilingual with S3G for Russian. The Russian profile accepts `ru` text,
adds the language tag internally and creates a temporary speaker from
`pocket-synthetic-ru-v1` at 16 kHz. Both formatting and generation use this
speaker. T3 runs with a single sequence and hidden states, then decodes audio
tokens at 24 kHz. It has no user reference-voice mode. The multilingual
family name alone grants no additional language support.

Other profiles cover English OuteTTS 0.3, NeuTTS Nano and Qwen3-TTS, and
Taiwanese Mandarin BlueMagpie Barbet. BlueMagpie remains limited to local
research and evaluation. See [model sources](validation/llama-rn-stage6/model-sources.md)
for the earlier pair selection and licensing context.

`TtsSynthesisRuntime` checks capabilities, voice, formatter output and the
profile-specific prompt budget before calling `completion`. Text is limited
to 240 characters. Only a natural end of speech with a complete, validated
payload can proceed to decoding. Output is limited to 16 seconds and 768,000
finite mono samples. The player owns one temporary, app-private PCM16 WAV.
That file is unencrypted and is removed after confirmed player disposal.
Closing, leaving or backgrounding clears playback without automatic resume.
A Stop request waits for the underlying operations to settle.

The [earlier speech report](validation/llama-rn-stage6/acceptance.md)
recorded Android CPU synthesis, playback, Stop, retry, LoRA restoration and
independent ASR checks for the English and Mandarin fixtures used there.
Those results did not establish actual listening quality, Russian speech,
iOS or accelerated execution. Successful playback alone cannot establish
that the spoken text was correct.

## Stage 7 recording and reference voices: implementation scope

The existing composer provides explicit Record → Stop/finalize → Preview → Attach/Discard → Send.
Chat sending retains active model/projector/runtime audio gating. The same recorder can create a
reference independently of chat audio capability. Permission is requested just before Record;
native status establishes capture, with opt-in duration/byte limits and background no-resume.
One shared capture/player owner waits for actual disposal before switching modes. The existing
Stage 6 focus/request/deadline/retry protections are retained.

Bounded native content-based decoding/downmix/resampling produces mono PCM16 WAV. Microphone preparation
is limited to 4 MiB/30 seconds, references to 2 MiB/eight seconds. Compatible imported
WAV/MP3 attachments retain the separate 25 MiB import policy and are not silently truncated. Source hashes and preprocessing
identity bind derivatives; decoded arrays never enter chat history. Recording drafts use the
ordinary attachment transaction, persistence and deletion path. Audio-model replies are not a
universal standalone ASR service.

English NeuTTS Nano uses `pocket-synthetic-en-v1`. Offline eSpeak NG
processes both the reference transcript and the target text with the
`en-us` frontend. The synthesis language is `en`. See
[distribution and source terms](../DISTRIBUTION.md).
English Qwen3-TTS accepts the bundled synthetic voice or an admitted
24 kHz reference. The stable `createSpeaker` call conditions the voice
from PCM and returns a ready handle. The same handle goes to formatting and
completion and is released before the codec. New contexts recreate handles
from permitted sources. No separate bake step is required.

References default to temporary private copies. Explicit consent and Save voice persist original
audio/configuration in the existing encrypted store: four voices, 2 MiB each/eight seconds and
8 MiB total. Handles and embeddings are never saved. Cold opening restores selection without
capture/synthesis; deletion waits for active leases and preserves borrowed chat files. Temporary
decoded/reference PCM and WAV derivatives are plaintext only in bounded app-private cache,
excluded from backup and removed or reconciled after file leases and native users drain.

See [local speech](local-tts.md), [audio attachments](multimodal-attachments.md),
[privacy](privacy-disclosures.md), the [Stage 7 manifests and report](validation/llama-rn-stage7/acceptance.md).
Implementation, source tests, native operation receipts, spoken content and reference resemblance
retain separate statuses. C15 source `6457bb2b970d1b1c7c62d98c745394ec4308c956` passed all seven
recorder lifecycle cases on physical Android API 34 ARM64 CPU, including background interruption
with no automatic resume. Imported and actual microphone-recorded audio both matched controlled
input content and drained completion; independent recorded-word ASR had 0 errors across 9 words
with an exact normalized numeric match. These controlled native checks remain separate from
ordinary composer observations and do not establish generated speech or reference conditioning.

The first Neu/jo voice case failed `memory_insufficient` at `tts_admission` before any synthesis
step or clip export; Qwen was not reached. The first ordinary attempt failed host metadata collection
after Record, then auto-stopped to Ready at about 29.5 seconds and actual Discard passed. A later
manual Record was visually confirmed in two screenshots and auto-stopped to Ready at about 29.5
seconds. No controlled PC sound was played because its handoff missed the host guard. Preview was
invoked (Preparing then Ready; Playing unobserved), Attach and Send passed, and complete
user/assistant messages with an audio attachment were observed. This later capture has no controlled
content oracle. Cold reopen retained the same thread, complete user/assistant messages and audio
attachment identities after app force-stop, process absence and a new process generation. Eight
fresh UI observations showed no recorder sheet, Stop control or Recording phase; native owner
identity, file-byte identity and cold playback were not checked. Regenerate was not run and was not
needed for this bounded persistence check. The bounded C15 privacy audit
inspected 1,687 application records and 256,959 bytes with zero candidates and no raw logs retained;
it covers only that captured window. A second manual window timed out after 408 records with zero
candidates and confirmed cleanup, so it is incomplete. The third bounded continuous window covered
manual Send and cold reopen, with 478 records / 75,191 bytes, zero candidates, no raw logs retained,
explicit audit-stop request and confirmed capture drain. That pass does not cover the earlier manual recording.
The report did not establish Bluetooth or USB audio, Russian speech or
iOS, GPU or NPU execution.

### Short video clips on Android

With a compatible vision model and initialized projector, the user can pick
one MP4 clip. A video cannot share a turn with images, audio or documents.
The [Android preparation module](../modules/pocket-audio-preparation/android/src/main/java/com/github/tah10n/pocketaudio/VideoClipPreparation.kt)
remuxes a single H.264/AVC video track into a silent private MP4. It discards
the soundtrack. Limits include 8 MiB, two seconds, 2–120 samples, a long
edge of at most 1280 pixels and a short edge of at most 720 pixels.

[VideoPreparationService](../src/services/VideoPreparationService.ts)
checks ownership, inspects the prepared clip again and compares its hash,
size, dimensions, duration and frame count before decoder admission. It
also requires a fresh memory budget. The adapter supplies `video_url` to
the vision path. The decoder keeps model-specific sampling schedules. The
default path samples two to four frames at a target of 2 fps, includes both
ends of the clip and labels the frames in order. SmolVLM processes a single
overview per video frame. Its normal image tiling remains available for photos.
Chat does not accept arbitrary video URLs or other containers through this
path. The presence of `video_url` in the upstream type alone establishes
neither iOS support in the app nor video understanding on a particular model.

## Stage 4 local tools: implementation and verification

[Local tools](local-tools.md) documents the per-chat opt-in, three built-in functions,
permission snapshots, bounds and recovery behavior. `LocalToolRun` extends the existing
chat path, with one engine owner across native completions and document work.
`LocalToolExecutor` validates complete final arguments against fixed local schemas;
`DocumentToolSearch` checks current-chat ownership before and after reads. Persistent
protocol groups restore unfinished runs as interrupted and never replay actions.

`PreparedLlamaRequest` and exact counts include definitions, choice, phase, protocol
messages and results. Selection keeps tool grammar/parser metadata; final JSON/GBNF
restores the existing independent constraint and validator, with `tool_choice: none`.
Definitions remain in final formatting to select the same tool-use template.

Pocket AI uses the string choices `auto`, `none` and `required`. Required
selection applies only to the first step of a controlled run. The stable
formatter passes a boolean `parallel_tool_calls`. The app leaves it off,
executes calls sequentially and reserves the exclusive completion path.
The adapter requires compatible native parser metadata from the Jinja
template. It never interprets arbitrary JSON as a tool call.

Template capability and successful formatting are distinct from model suitability
and real native execution. [Stage 4 Android CPU acceptance](llama-rn-013-stage4-acceptance.md) recorded required native calls, result continuation, attached-document search, JSON Schema, Stop/retry and cold reopen. Automatic calculator selection remained an observed zero-call response, not successful execution. Other models and platforms require separate evidence. Earlier Stage 1–3 receipts below retain their exact source/APK scope.

The follow-up Android CPU protocol also covers a parsed reply ending at
the token limit, branch rollback after Stop and rejection of an empty
replacement checkpoint on restart. These checks preserve the original
attachments and tool records without executing them again.

## Stage 3 implementation and verification boundaries

Advanced generation controls extend the existing model-parameter sheet. Settings,
presets and chat snapshots use typed fields; formatter/parser internals are not an
arbitrary native-parameter JSON editor. Missing legacy fields retain safe defaults.
The engine explicitly resolves all mutable sampler defaults on every completion:
the pinned native bridge otherwise retains values from the preceding request.

`PreparedLlamaRequest` formats an exact message/options identity once per retained
context-cache entry. Token counting and generation use that same prompt, timestamp,
media paths and parser metadata. Completion receives `prompt`, not `messages`, so
the upstream wrapper cannot format it a second time or overwrite explicit grammar.
The bounded in-memory cache is invalidated on context replacement and LoRA changes.
It holds formatted requests separately from the live decoder's token prefix.
The content prefill suffix is appended once to the formatted prompt and supplied
as `prefill_text` to parsing. It includes no extra assistant generation prefix.
If the last assistant message and the formatted prompt both already end in that
exact suffix, preparation reuses it. A matching user-message suffix alone does
not suppress prefill.
The original messages are unchanged. The separate prefill action evaluates the
prompt with `n_predict: 0` under normal completion ownership and creates no assistant
history item. Ordinary replies retain a bounded output budget.

An automatic request timestamp is private request metadata, distinct from an
explicit `template.now` override. A legacy `llama-chat` formatter ignores custom
Jinja kwargs, explicit time, `add_generation_prompt: false` and pure-content
overrides in this pinned bridge. Preparation rejects those combinations instead
of reporting them as applied; default legacy chats continue to work. A custom
Jinja template requires a model whose selected formatter actually supports Jinja.

Exact text counting accounts for a pinned runtime discrepancy: public `tokenize`
uses `add_special: false`, while completion enables special-token insertion when
the vocabulary requests BOS or the model has an encoder. The count correction
uses the loaded model's public tokenizer metadata and the selected runtime's
SPM/BPE/WPM/UGM defaults and explicit overrides, including its Gemma4 override.
It does not prepend text or guess a universal extra token. Unknown/malformed
tokenizer metadata makes exact counting unavailable rather than returning a false
exact value. Media tokenization already shares completion's native path and is not
corrected again. The Jinja formatter itself removes the automatic BOS/EOS boundary
text; preparation preserves that behavior. Native prefill receipts must compare
`tokens_evaluated` against this count below the context truncation boundary.

| API or field | Existing/new application path and scope | Reload and validation | Checks and historical results for the recorded builds |
| --- | --- | --- | --- |
| `temperature`, `top_k`, `top_p`, `min_p`, `penalty_repeat`, `seed`, ordinary `n_predict` | Existing settings/preset/chat snapshot → effective request → completion. Seed is explicitly reset to `-1` when unset. | No reload. Finite, bounded product values; significant zero remains zero. Ordinary responses never default to infinite generation. | Real declaration checks and engine request tests; Android CPU bounded completion and deterministic baseline passed. This does not individually validate every sampler setting. |
| `penalty_last_n`, `penalty_freq`, `penalty_present`, `typical_p` | New advanced generation fields, resolved per request. | No reload. Penalty window preserves `0` and `-1`; probability-like values stay in `[0,1]`. Product safety bounds are not claims that native enforces the same limits. | Settings/snapshot and consecutive-request reset tests; native `not_run` until recorded. |
| `mirostat`, `mirostat_tau`, `mirostat_eta`; `xtc_probability`, `xtc_threshold`; `dry_multiplier`, `dry_base`, `dry_allowed_length`, `dry_penalty_last_n`, `dry_sequence_breakers`; `top_n_sigma` | New advanced sampler controls. Dependent values stay in the snapshot while the UI marks inactive controls. | No reload. Mirostat is `0/1/2`; XTC and DRY remain disabled by default; empty DRY breaker arrays and `0` values are explicit. Native precedence among sampler families is retained. | Typed mapping/default/reset coverage; native `not_run` until recorded. |
| `stop`, `n_probs` | New request settings. Stops are copied and combined with template/safety stops without trimming significant whitespace. Probabilities are opt-in. | No reload. At most 32 bounded user strings; `n_probs` defaults to `0`, capped at 10. Final diagnostic retention is capped at 64 tokens and 256 characters per token string. No growing probability arrays are copied into each streamed chat update. | Engine whitespace, immutable-input and probability-bound tests; Android CPU real top-10 probabilities and repeated-request bounds passed. |
| `ignore_eos`, `logit_bias` | Advanced request settings flow through preset/chat snapshots and canonical numeric mapping to the patched 0.13.0 bridge. | No reload; false/empty defaults, max 128 pairs, finite bias -100..100, last duplicate wins. Native validates the current vocabulary. EOS suppression overrides finite EOG biases and is rejected with explicit or template-provided output grammars. | Typed mapping, duplicate/zero/reset/conflict tests; Android CPU probability-changing bias, EOS suppression, invalid vocabulary ID rejection and next-request reset passed. |
| `enable_thinking`, `reasoning_format`, `thinking_budget_tokens`, `thinking_budget_message` | Existing reasoning policy plus advanced request overrides. Thinking tags remain formatter-owned. | No reload. Budgets require model/template tags; absent budget is explicitly reset. Structured modes disable thinking to keep their explicit output grammar and content validation consistent. | Request-state reset and formatter metadata tests. Model-specific reasoning behavior requires separate native execution. |
| `chat_template`, `jinja`, `chat_template_kwargs`, `add_generation_prompt`, `now`, `force_pure_content`, `prefill_text` | New typed template settings in snapshots and shared request preparation. `chatTemplate` is the app field mapped to canonical upstream `chat_template`, not a second alias setting. | No reload. Template is formatter data, never JavaScript or a network fetch. Bounded text/scalar kwargs; timestamp held constant across context fitting/counting/retries/generation. | Shared prompt/options identity, false/zero kwargs, prefill and context-epoch tests; Android CPU custom kwargs/frozen clock/count/prefill passed with 16 evaluated tokens. |
| `response_format`, `json_schema`, `grammar` | Mutually exclusive text, JSON object, restricted JSON Schema and GBNF modes. Final JSON content is independently checked once after native settles. | No reload. Explicit GBNF overrides template grammar and disables inherited lazy triggers. Explicit JSON schema clears template grammar before native schema conversion. Invalid/cancelled/truncated results retain content with an unsuccessful validation status. No unconstrained fallback. | Schema subset/result and retry tests; Android CPU JSON object/schema, GBNF, invalid grammar, cancellation, truncation and next ordinary request passed. |
| `grammar_lazy`, `grammar_triggers`, `preserved_tokens`, `chat_format`, `chat_parser`, `generation_prompt`, `thinking_forced_open`, thinking tags | Internal preparation metadata from one formatter result. | No independent settings. Parser/tag metadata stays paired with its prompt. Explicit output constraints reset grammar-specific lazy metadata. | Real-declaration adapter fixtures and prepared-request tests. |
| `cache_type_k`, `cache_type_v` | New distinct load-profile settings, alongside backward-compatible common `kvCacheType`. Explicit K/V takes priority for its side. | Reload. Public cache union only; capability/backend combination validation remains required. Requested/effective identities participate in memory fit, calibration, autotune and last-good reuse. | Load mapping, profile identity, rollback and cache-combination tests; CPU/GPU/NPU combinations need their own native receipts. |
| `rope_freq_base`, `rope_freq_scale`, `no_extra_bufts`, `swa_full`, `n_cpu_moe` | New optional typed load-profile fields. | Reload. Finite/range checks and allocation identity; active changes are transactional. A failed new profile restores the previous effective profile, including adapters, only while selection is current. | Native init argument mapping and deferred transactional tests. Model/backend support remains unverified unless separately recorded. |
| `spec_draft_n_max`, `spec_draft_n_min`, `spec_draft_p_min`, `spec_draft_p_split`, `spec_draft_n_gpu_layers`, `spec_draft_cache_type_k`, `spec_draft_cache_type_v` | New draft profile controls on the existing eligible MTP path. Draft file and mode remain artifact/orchestration-owned. | Reload for profile changes. Ordered min/max and probability bounds; draft memory/backend/cache validation. Media requests still disable MTP. Aliased object/path fields do not become extra settings. | Load/profile mapping and existing MTP regressions. No claim of successful native MTP without a compatible fixture. |
| Completion `n_threads` | Existing CPU thread choice belongs to the load profile, not a competing per-chat thread override. | Reload through `cpuThreads`; no new completion-level override. | Existing load mapping; this request-level API remains deliberately unexposed. |
| `lora`, `lora_scaled`, `lora_list`; `applyLoraAdapters`, `removeLoraAdapters`, `getLoadedLoraAdapters` | Canonical artifact-ID/identity/scale profile maps to `lora_list` on init; explicit live apply/scale/remove uses the public APIs and readback. | Live mutation requires exclusive ownership, verified bytes/SHA-256/base identity/metadata, fresh memory admission, confirmed cache clearing and updated context identity. Partial failure rebuilds the previous effective profile. Late operations retain file ownership. | Resolver, deferred lifecycle/recovery and deletion tests; Android CPU apply/readback, scale change, nonzero probability effect, removal, A+LoRA → B → A and deletion guard passed. |
| `tokenize`, `detokenize`, prefill `n_predict: 0` | Existing exact token count plus advanced engine diagnostics and prefill action. | No reload. Same exclusive native lifecycle; input/token diagnostic bounds; no promise of byte-identical special/media token round-trips. | Preparation and prefill unit tests; Android CPU tokenize/detokenize and zero-generation prefill passed without history mutation. |

### Structured-output subset

The interpreter accepts an omitted dialect or the Draft 7 schema URI. Supported
constraints are explicit scalar `type`, object `properties`/`required` and boolean
or schema `additionalProperties`, homogeneous array `items` and item bounds,
string length bounds, integer bounds, `enum`, `const`, and bounded `anyOf`.
Local `#/...` references under `definitions` or `$defs` are expanded before native;
cycles, unresolved references and external references are rejected without I/O.
The schema is limited to 32,768 characters, 16 levels and 512 expanded schema nodes.
The final result has separate size, depth and node limits.

This is not a complete JSON Schema validator. Regex `pattern`, `format`, `oneOf`,
`allOf`, number bounds, tuple arrays, recursive refs and unknown validation keywords
are rejected. Combinations the pinned converter would ignore are also rejected,
rather than advertised as supported. Missing `additionalProperties` is made
explicitly `true` for native conversion; an empty schema is normalized to the
converter's generic JSON-value rule. The local result checker does not strip code
fences, reasoning, prose or invalid fields to manufacture valid JSON. It receives
only the user-content channel. Native GBNF parsing remains responsible for grammar
syntax; GBNF results do not acquire a JSON-validation success label.

All explicit constraints (JSON and GBNF) use the native content-only parser
(`chat_format: 0`, empty `chat_parser`) so template parsers cannot consume literal
protocol or reasoning markers required by the selected grammar. GBNF uses empty
parser prefixes. In this pinned runtime `generation_prompt` advances an
output-format grammar and also prefixes parser input. Preparation supplies only
the configured JSON content prefix there, leaves `prefill_text` empty, and keeps
the template's assistant protocol prefix out of the bare JSON grammar. This
reconstructs the prefix and generated suffix exactly once; original formatter
metadata remains paired in the prepared request. Custom GBNF plus nonempty content
prefill is rejected: native user grammars do not advance through that prefix, so
the app does not advertise unsupported full-output continuation semantics.

### Pinned sampler bridge correction

The [guarded bridge patch](../patches/llama-rn-0.13.0.js) updates
[`JSIParams.cpp`](https://github.com/mybigday/llama.rn/blob/v0.13.0/cpp/jsi/JSIParams.cpp).
Sparse chat biases require numeric token IDs in the loaded vocabulary and
finite values. The last duplicate wins. The app limits user input to 128
pairs and biases from −100 to 100. An omitted `ignore_eos` resets to false.
When enabled, suppression overrides a positive bias for any end-of-generation
token. Explicit or template-provided grammars rule out EOS suppression.

Speech codecs can supply a separate dense `Float32Array` mask. This path
checks the vocabulary size and mask values. It is internal to speech
generation. The [earlier probability correction](validation/llama-rn-stage3/native-probability-patch.md)
describes the previous build.

### Acceptance status

The [2026-09-24 Android CPU acceptance](llama-rn-013-stage3-acceptance.md)
passed the repeated Stage 1 and 2 inference packs and all 27 Stage 3 steps on one
source-built prerelease APK. It recorded exact source, APK, model and adapter identities,
structured-output recovery, real bounded probabilities, LoRA distribution changes,
removal and A+LoRA → auxiliary B → A restoration. Earlier failed runs remain
separately identified; they are not relabelled as successful.

Automated declaration/mapping, persistence, deferred ownership and rollback tests
cover additional combinations. They do not establish native support for every
advanced sampler/load field or multiple-adapter failure case. The tested LoRA
fixture has one adapter at two scales. iOS/GPU/NPU execution and compatible MTP
remain **not_run** with concrete blockers in the acceptance report. ARM64 host
compilation is separate from device inference.

## Sources and status terminology

- [Public exports, context, queue and speaker API](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts)
- [Native parameter and result declarations](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/types.ts)
- [Speech capabilities and completion parameters](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/tts.ts)
- [JSI bindings](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/jsi.ts) and [release history](https://github.com/mybigday/llama.rn/releases)

**Integrated** means an existing application path calls the API. **Partial** means only specified parts are used. **Contract only** means preservation/type checking at the adapter boundary, without a product workflow. **Deferred** means no application workflow uses it. **Disabled by policy** means deliberate runtime restrictions remain. These implementation statuses are independent of `passed`, `failed`, or `not_run` device verification. A JavaScript method, mock, or passing unit test never upgrades device verification to `passed`.

The inventory itself makes no new-device execution claim. Each native acceptance test requires an execution record with binary provenance, device or emulator, exact model and companions, actual backend, result, and reason for `not_run`. Earlier reports prove only their recorded runtime/source/APK and do not establish later source changes. Android and iOS require separate records; emulator runs cannot validate a physical GPU or NPU. See [device validation](./runtime-hardening-device-validation.md), [Android builds](./android-build.md), and [iOS builds](./ios-build.md).

## Integration map

All paths below are relative to the public repository root.

| Area | Current application locations |
| --- | --- |
| Runtime boundary | `src/services/LlamaRuntimeAdapter.ts`; lazy loading in `src/services/llamaRnModule.ts`; unavailable native runtime on web in `src/services/llamaRnModule.web.ts` |
| Context lifetime, request ownership, cancellation, reload, completion | `src/services/LLMEngineService.ts`; chat ownership in `src/hooks/useChatSession.ts` |
| Backend discovery and effective profile | `src/services/InferenceBackendService.ts`, `src/services/LLMEngineService.backend.ts` |
| Parameters and safety | `src/services/SettingsStore.ts`, `src/services/PromptStateCachePolicy.ts`, `src/memory/`; [parameter mapping](./model-parameters.md) |
| Projectors and attachments | `src/services/ProjectorArtifactService.ts`, `src/services/VideoPreparationService.ts` and the [media contract](./multimodal-attachments.md) |
| Live token reuse | `src/services/ChatPromptSession.ts`, `src/services/LLMEngineService.ts` and `patches/llama-rn-0.13.0.js` |
| Speech | `src/services/TtsExecutionProfiles.ts`, `src/services/TtsService.ts` and `src/services/TtsSynthesisRuntime.ts` |
| Documents | `src/hooks/useChatSession.ts`; [document processing](./document-processing.md). Text extraction/retrieval is application behavior, not a llama.rn document API. |

## Functional coverage

Every source link in this table is pinned to the selected tag. “Proof” describes the check required to establish support; it is not a report that the check passed.

| Group and exact public APIs | Implementation and current call sites | Constraints and use case | Stage and required proof |
| --- | --- | --- | --- |
| [Initialization and lifetime](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): `initLlama(params, onProgress?)`, `LlamaContext.release()`, `releaseAllLlama()`, `installJsi()`, `setContextLimit(limit)`; exported `LlamaContext` constructor | Init/release integrated through adapter and engine; lazy module load integrated. `installJsi` normally belongs to upstream initialization. No app context-limit setting or manual construction of native handles. | Compatible GGUF, native binary and sufficient RAM required. Contexts, projectors and drafts consume resources independently. Lifecycle owns release after request completion/cancellation. Web has no native runtime. | **1**, resource policy **2**. Load small model, complete, cancel, complete again, unload/reload, switch chat/model without stale callbacks. Test web rejection and lazy diagnostics without model initialization. |
| [Model, backend and build information](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): `loadLlamaModelInfo(model)`, `getBackendDevicesInfo()`, `BuildInfo`; context `id`, `gpu`, `reasonNoGPU`, `devices`, `model`, `androidLib`, `systemInfo` | Integrated adapter model/backend/build helpers and engine/backend services. Context metadata supplies actual loaded state. | `BuildInfo.number`/`commit` describe package build metadata, not a native version getter. Discovery is not proof of selected accelerator execution. Model metadata does not prove companion readiness. | **1**, complete resource roles **2**. Compare package pin, build provenance, discovery and actual loaded context; native smoke must establish binary compatibility. |
| [Text/chat completion and stream](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): `completion(params, onToken?)`, `stopCompletion()`; `TokenData`, `ToolCall`, `NativeCompletionResult` | Integrated `runCompletionOnContext`, normalizers, engine completion and stop paths, `useChatSession`. Stage 4 executes validated final local tool calls through the existing chat engine; Stage 6 consumes final TTS payloads in a separate bounded speech service. | Streaming `tool_calls[].function.arguments` can be incomplete JSON; parsed accumulated content is not a token delta. Preserve empty/absent/null semantics where the native bridge uses them. Do not move final audio/embedding buffers into ordinary history. | **1**; expanded generation **3**, tools **4**, speech **6**. Contract fixtures plus native stream/stop/retry and final-result consistency; callback exceptions and late callbacks must not corrupt lifecycle. |
| [Formatting and tokens](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): `isLlamaChatSupported()`, `isJinjaSupported()`, `getFormattedChat(messages, template?, params?)`, `tokenize(text, { media_paths }?)`, `detokenize(tokens)` | Shared prompt formatting and tokenization are integrated in `PreparedLlamaRequest` and the engine; bounded `inspectTokens` diagnostics also call detokenize. Support predicates remain model metadata. | Jinja/model template determines roles, grammar and reasoning support. Media tokenization needs a compatible initialized projector. Token count must reflect the actual formatted prompt. | **1**, additional controls **3**. Compare formatted prompt and tokenization, retain all Jinja metadata, media token accounting, and future detokenize round-trip fixtures. |
| [Generation, reasoning and prefill](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/types.ts): `CompletionParams`, `CompletionBaseParams`, `ChatTemplateKwargs`, reasoning/thinking, `prefill_text`, template and sampling fields listed below | Existing generation profiles are extended by typed advanced settings, shared formatting and an explicit prefill operation. Checked numeric biases and EOS suppression use the pinned bridge correction; see the stage 3 map. | Model/template must expose thinking tags for budgets. Request-specific parameters must not leak to subsequent turns. Prefill/parser metadata must stay paired with formatting. | **1** preserve existing behavior; remaining generation **3**. Typecheck real declarations; sequential requests with distinct reasoning settings; native reasoning model with and without budgets. |
| [Structured output and grammar](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): `CompletionResponseFormat`, `response_format`, `json_schema`, `grammar`, `grammar_lazy`, `grammar_triggers`, `preserved_tokens` | Text, JSON object, restricted JSON Schema and GBNF modes are integrated through shared preparation and independent final JSON validation. See the supported subset above. | Explicit grammar takes precedence over schema conversion. Grammar validity and model/template support require real execution; arbitrary schema coverage is not guaranteed by a TypeScript object. | **3**. Schema-constrained output validates against a declared schema; invalid grammar errors and cancellation leave the next request usable. |
| [Tools](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts) | Typed call/result groups, three local functions and sequential execution. See [Local tools](local-tools.md). | Compatible Jinja template and parser required. Incomplete arguments never execute. | **4**. Verify tool selection, dispatch, cancellation, constrained continuation and recovery separately. |
| [Speculative/MTP](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/types.ts): `NativeSpeculativeType`, `NativeSpeculativeParams`, `NativeSpeculativeConfig`; init/request `speculative` and flat `spec_*` fields; `model_draft` | Existing MTP profile/companion handling in engine and `src/utils/modelSpeculativeDecoding.ts`; telemetry preserved. | Embedded MTP or compatible separate draft required; draft has its own device/cache/memory costs. Media requests keep MTP disabled. `mtp` is an alias for `draft-mtp`. The separate `draft-simple` mode for a second language model has no selection or execution workflow in the app. | **1** preserve; roles/artifacts **2**, generation **3**. Native eligible model with accepted/drafted counters, draft allocation failure recovery, and media exclusion. |
| [Multimodal input and projector](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts) | `initMultimodal`, `isMultimodalEnabled`, `getMultimodalSupport`, `releaseMultimodal`, `RNLLAMA_MTMD_DEFAULT_MEDIA_MARKER`, `image_url`, `input_audio`, `video_url`, `media_paths` | The capability query reports vision and audio. A prepared Android MP4 requires vision, its own admission checks and a matching projector. Media disables speculation. | **1, 2, 7**. Verify images, WAV, MP3 and short silent video separately, including missing projector and unload/reload. |
| [Embedding](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): `embedding(text, params?)`, `EmbeddingParams`, `NativeEmbeddingParams`, `NativeEmbeddingResult`; init `embedding`, `pooling_type`, `embd_normalize` | Stage 5 pooled local document vectors through `DocumentRetrievalRuntime`, shared retrieval routing and encrypted derived indexes. Completion/TTS embeddings remain a separate contract. | Exact verified model profile; mean/L2 E5 vectors, model-specific prefixes and specials, dimension and memory guards. B is temporary and uses the serial engine owner. | **5**, resources **2**. Android CPU preparation/search Stop, finite pooled vectors, fixed-corpus retrieval, repeat/cold reuse, A+LoRA restoration and persistent deletion passed on the recorded source/APK. Ordinary control proof and its observation limits are recorded separately. |
| [Rerank](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): `rerank(query, documents, params?)`, `RerankParams`, `RerankResult`, `NativeRerankParams`, `NativeRerankResult` | Optional Stage 5 genuine rank-pooled cross-encoder, shared by chat document context and local document search. | At most eight validated pairs; actual native detokenize/retokenize and special boundaries must fit. Reject missing, duplicate/out-of-range original IDs, nonfinite scores and native failure sentinel. Scores remain raw relative relevance. | **5**. Android CPU native original indexes, all twelve reranked queries, actual retrieved prompt chunks and cold rerank passed. Tool+C inside the ten-second deadline remains unverified. |
| [Parallel execution](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): all operations and subscription contracts listed below | Stage 8.1 uses one-slot queued ordinary text and retrieval, and explicit two-slot text comparison through one heavy context. See [bounded requests](parallel-requests.md). | Up to six admitted operations; independent immutable identities, callbacks and Stop; ownership retained through actual terminal settlement and slot release. Two slots require a supported CPU text profile and separate conservative memory admission. | **8.1**. Deferred admission/result regressions cover queue cancellation, slot accounting, failure settlement and late subscription removal. Native single-slot, two-slot and retrieval evidence must be recorded separately; embeddings/rerank remain one-slot. |
| [Sessions and cache](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts) | One live CPU sequence can reuse matching tokens. The app uses `clearCache(true)`. Native `loadSession`, `saveSession` and queued state-file fields have no app workflow. | [Live prompt reuse](parallel-requests.md#live-prompt-reuse) requires the same context and chat owner, exact token matching and a verified evaluated prefix. Checkpoints stay at zero budget. | **3, 8**. Require positive reuse, matching output, cold cross-chat isolation, cancellation and clearing on the target binary. |
| [LoRA](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): init `lora`, `lora_scaled`, `lora_list`; `applyLoraAdapters(list)`, `removeLoraAdapters()`, `getLoadedLoraAdapters()` | Canonical artifact profiles and explicit apply/list/scale/remove are integrated with verified init restore, exclusive ownership and rollback. Native behavioral acceptance is tracked separately. | Base model compatibility, adapter file integrity and additional RAM; scale and reloading can affect output/state. | **3**, artifact roles **2**. Known matching adapter changes controlled output, inspect loaded list, remove and restore baseline, recover from invalid adapter. |
| [TTS and vocoder](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts) | `initVocoder`, `isVocoderEnabled`, `getTTSCapabilities`, `getFormattedAudioCompletion`, `completion`, `stopCompletion`, `decodeAudioTokens`, `decodeAudioLatents`, `getAudioSampleRate`, `releaseVocoder` | Exact model, codec and language, CPU memory admission, complete output and bounded PCM. | **6**. Verify each pair through synthesis, decoding, playback, cancellation, cleanup and independent content checks. |
| [Voices and phonemization](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/tts.ts) | `TTSCapabilities`, `TTSSpeakerInfo`, `TTSCompletionParams` and the formatter's phonemizer hook | The app checks the selected codec voice or provides bounded PCM. NeuTTS requires its offline frontend. | **6–7**. Check the actual language, spoken words and missing prerequisites. |
| [Speaker lifecycle](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts) | `createSpeaker` and `LlamaSpeaker.release` use context-owned handles. Native speaker file APIs are outside the app workflow. | Saved voices use encrypted source audio and settings. A context change requires a fresh handle. | **7**. Verify release, cross-context rejection, voice changes, cold reopen, deletion and reference similarity. |
| [Decision models](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/types.ts) | The catalog filters the pinned runtime's known decision-only GGUF types. The load path also checks `model.decision` for generation support. | A model with a decision head can still support chat. | Typed questions through `decide` and `parallel.decide` remain outside the chat workflow. |
| [Measurements and logs](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts): `bench(pp,tg,pl,nr)`, `BenchResult`; completion `timings`, `n_probs`, `completion_probabilities`; `toggleNativeLog(enabled)`, `addNativeLogListener(listener)` and listener `.remove()` | Timings/speculative telemetry and guarded native logs integrated through engine/adapter; Stage 3 adds opt-in bounded `n_probs` diagnostics. Expanded benchmarks and product decisions driven by probabilities remain deferred. | Logs may contain sensitive data: app must sanitize/filter; do not log prompts, tool arguments, documents, audio/images or private paths. Benchmark affects memory/thermal state. Probabilities increase payload cost. | **1** preserve telemetry/privacy; expanded measurement **8**, release audit **9**. Finite counters/timings, probability fixtures, native bounded benchmark with actual backend, log subscription cleanup and privacy review. |

## Complete parameter and result ledger

The ledger groups runtime parameters by ownership. See [public context and completion types](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/index.ts) and [native declarations](https://github.com/mybigday/llama.rn/blob/v0.13.0/src/types.ts).

| Contract group | Fields and ownership |
| --- | --- |
| Model/resource load, stages 1–2 | `model`, `is_model_asset`, `model_draft`, `draft_model`, `is_model_draft_asset`, `use_progress_callback`, `vocab_only`, `lazy_mode`, `use_mmap`, `use_mlock`, `no_extra_bufts`; upstream init owns progress callback plumbing. File ownership/integrity belongs to app resource policy. |
| Context/backend/memory, stages 1–2 and 8 | `n_ctx`, `n_batch`, `n_ubatch`, `n_parallel`, `n_threads`, `cpu_mask`, `cpu_strict`, `n_gpu_layers`, `devices`, `no_gpu_devices`, `flash_attn_type`, `flash_attn`, `cache_type_k`, `cache_type_v`, `rope_freq_base`, `rope_freq_scale`, `ctx_shift`, `kv_unified`, `swa_full`, `n_cpu_moe`, `state_cache_budget_mb`, `state_cache_max_checkpoints`. Fit, retries, cache/parallel guards and backend selection stay centrally controlled. |
| Load adapters/features, stages 2–3 and 5–6 | `chat_template`, `lora`, `lora_scaled`, `lora_list`, `embedding`, `embd_normalize`, `pooling_type`; public pooling values `none`, `mean`, `cls`, `last`, `rank` are mapped by upstream to native numbers. TTS `embedding: true` enables hidden states where required; exact Oute token profiles use `embedding: false`. Both are separate from retrieval `embedding()`. |
| MTP, stages 1–3 | Init/request `speculative`, `spec_type`, `spec_draft_n_max`, `spec_draft_n_min`, `spec_draft_p_min`, `spec_draft_p_split`; init additionally `spec_draft_n_gpu_layers`, `spec_draft_cache_type_k`, `spec_draft_cache_type_v`. Object form has `enabled`, `type`, `types`, `n_max`, `n_min`, `p_min`, `p_split`, and `draft` with `model`, `path`, `model_draft`, `draft_model`, `n_max`, `n_min`, `p_min`, `p_split`, `n_gpu_layers`, `cache_type_k`, `cache_type_v`. |
| Chat/template input, stages 1 and 3–4 | `prompt`, `messages`, `chatTemplate`, `chat_template`, `jinja`, `tools`, `parallel_tool_calls`, `tool_choice`, `response_format`, `media_paths`, `add_generation_prompt`, `now`, `chat_template_kwargs`, `force_pure_content`, `prefill_text`. `RNLlamaOAICompatibleMessage`: `role`, optional `content`, `reasoning_content`; `RNLlamaMessagePart`: `type`, `text`, `image_url.url`, `video_url.url`, `input_audio.format/data/url`. |
| Parsing/grammar/reasoning, stages 1 and 3–4 | `json_schema`, `grammar`, `grammar_lazy`, `grammar_from_chat_template`, `grammar_triggers` (`type`, `value`, `token`), `preserved_tokens`, `chat_format`, `chat_parser`, `generation_prompt`, `reasoning_format` (`none`, `auto`, `deepseek`), `enable_thinking`, `thinking_forced_open`, `thinking_budget_tokens`, `thinking_budget_message`. Formatter-generated parser/tag/grammar metadata is runtime-managed, not independent settings. |
| Sampling, stage 3 (existing subset retained in stage 1) | `n_threads`, `stop`, `n_predict`, `n_min_predict`, `n_keep`, `n_probs`, `post_sampling_probs`, `samplers`, `top_k`, `top_p`, `min_p`, `xtc_probability`, `xtc_threshold`, `typical_p`, `temperature`, `penalty_last_n`, `penalty_repeat`, `penalty_freq`, `penalty_present`, `mirostat`, `mirostat_tau`, `mirostat_eta`, `dry_multiplier`, `dry_base`, `dry_allowed_length`, `dry_penalty_last_n`, `dry_sequence_breakers`, `top_n_sigma`, `ignore_eos`, `logit_bias`, `seed`. |
| Speech and queue parameters | The codec can supply `n_min_predict`, `embedding` and a dense `logit_bias` mask. A `speaker` can accompany `completion`. The wrapper controls `emit_partial_completion`. Queue file controls `load_state_path`, `save_state_path`, `save_prompt_state_path`, `load_state_size` and `save_state_size` remain unused. The internal `memory_session` key belongs to the application patch. |

### Results and metadata

- `FormattedChatResult`: `type`, `prompt`, `has_media`, optional `media_paths`. `JinjaFormattedChatResult` adds `chat_format`, `grammar`, `grammar_lazy`, `grammar_from_chat_template`, `grammar_triggers`, `generation_prompt`, `thinking_forced_open`, `thinking_start_tag`, `thinking_end_tag`, `preserved_tokens`, `additional_stops`, `chat_parser`. Retaining an empty string or array differs from discarding an absent field.
- `TokenData`: required `token`; optional `completion_probabilities`, `content`, `reasoning_content`, `tool_calls`, `accumulated_text`, `requestId`. `ToolCall` has `type: 'function'`, optional `id`, and `function.name`/`function.arguments`. No intermediate JSON parsing.
- `NativeCompletionResult`: `text`, `reasoning_content`, `tool_calls`, `content`, `chat_format`, `tokens_predicted`, `tokens_evaluated`, `draft_tokens`, `draft_tokens_accepted`, `truncated`, `stopped_eos`, `stopped_word`, `stopped_limit`, `stopping_word`, `context_full`, `interrupted`, `tokens_cached`, `timings`; optional `completion_probabilities`, `embeddings`, `embedding_dim`, `audio_tokens`, `audio_latents`. The declaration and native bridge differ for parsed fields and stop flags; see the explicit compatibility exceptions below. `requestId` is declared on token events, not on this final result type.
- `NativeCompletionResultTimings`: `cache_n`, `prompt_n`, `prompt_ms`, `prompt_per_token_ms`, `prompt_per_second`, `predicted_n`, `predicted_ms`, `predicted_per_token_ms`, `predicted_per_second`. `NativeCompletionTokenProb` contains `content` and `probs`; each `NativeCompletionTokenProbItem` has `tok_id`, `tok_str` and `prob`.
- `NativeTokenizeResult`: `tokens`, `has_media`, `bitmap_hashes`, `chunk_pos`, `chunk_pos_media`. `NativeEmbeddingResult`: `embedding`. `NativeSessionLoadResult`: `tokens_loaded`, `prompt`; `saveSession` resolves to the saved token count.
- `NativeLlamaContext`: `contextId`, `model`, `gpu`, `reasonNoGPU`, `systemInfo`, optional `androidLib`/`devices`. Model contains `desc`, `size`, `nEmbd`, `nParams`, `is_recurrent`, `is_hybrid`, `metadata`, optional `decision`, `chatTemplates`, deprecated `isChatTemplateSupported`. `chatTemplates` includes `llamaChat`, Jinja `default`/`toolUse`, and `defaultCaps`/optional `toolUseCaps` (`tools`, `toolCalls`, `systemRole`, `parallelToolCalls`).
- `NativeBackendDeviceInfo`: `backend`, `type`, `deviceName`, `maxMemorySize`, optional `metadata`. `NativeImageProcessingResult` (`success`, `prompt`, optional `error`) is an exported type; there is no standalone image-processing function exported from `index.ts` to invent an app wrapper for.
- `BenchResult`: `nKvMax`, `nBatch`, `nUBatch`, `flashAttn`, `isPpShared`, `nGpuLayers`, `nThreads`, `nThreadsBatch`, `pp`, `tg`, `pl`, `nKv`, `tPp`, `speedPp`, `tTg`, `speedTg`, `t`, `speed`.

### Parallel namespace: every operation

`ParallelCompletionParams` combines `CompletionBaseParams` with exported `NativeParallelCompletionParams`, omitting runtime-managed `emit_partial_completion` and replacing required native `prompt` with the public prompt/messages input. The native type extends `NativeCompletionParams` with the state-file fields listed above.

| Method | Public request/result contract |
| --- | --- |
| `parallel.completion(params, onToken?)` | `ParallelCompletionParams`; callback `(requestId, TokenData)`; resolves `{ requestId, promise: Promise<NativeCompletionResult>, stop: () => Promise<void> }`. Stop is tied to that queued request. |
| `parallel.embedding(text, params?)` | Resolves `{ requestId, promise: Promise<NativeEmbeddingResult> }`; no returned `stop` method. |
| `parallel.rerank(query, documents, params?)` | Returns `requestId` and a promise of `RerankResult[]` sorted by score with the documents attached. No individual Stop. |
| `parallel.decide(request)` | Returns `requestId` and a promise of `DecisionResult<Q>`. Upstream only. |
| `parallel.enable(config?)` | Config `{ n_parallel?, n_batch? }`; enables native parallel mode. |
| `parallel.disable()` | Disables native parallel mode. |
| `parallel.configure(config)` | `{ n_parallel?, n_batch? }`; also enables mode, so it is not a harmless read/config-only operation. |
| `parallel.getStatus()` | `Promise<ParallelStatus>` snapshot. |
| `parallel.subscribeToStatus(callback)` | `Promise<{ remove: () => void }>`; remove owns unsubscription. |

`ParallelStatus` has `n_parallel`, `active_slots`, `queued_requests`, `requests`. Each `ParallelRequestStatus` has `request_id`, `type` (`completion`, `embedding`, `rerank`, `decision`), `state` (`queued`, `processing_prompt`, `generating`, `done`), `prompt_length`, `tokens_generated`, `prompt_ms`, `generation_ms`, `tokens_per_second`. Do not infer public failed/cancelled status variants or a public generic `cancelRequest` from private JSI functions. The current guarded patch adds typed embedding/rerank failure settlement and immediate inner-rejection observation. DONE slots remain reported until reset, so a terminal callback alone cannot prove resource release. Native acceptance remains a separate evidence category.

### TTS and speaker contracts

`TTSCapabilities` describes `type`, `promptKind`, `family`,
`requiresPhonemes`, `defaultLanguage`, `builtinVoices`, `canSpeakerFromAudio`,
`canTakeInstruct`, `needsVoice` and `usesRefText`. Each `TTSSpeakerInfo`
has `name`, `refText` and `isDefault`. An advertised capability still
requires a matching app profile.

`initVocoder` takes a codec path and optional `n_batch`, `use_gpu` and
`kv_overrides`. The app calls `getFormattedAudioCompletion` with a prompt
and the selected language, voice and optional phonemizer. The public
formatter also accepts `instruct`. The app checks the returned
`completionParams`, including any grammar, mask and minimum token count.
It supplies the same voice when calling `completion`.

The stable formatter can report `flow: tokens` for several payload layouts.
The verified codec profile determines the decoder. OuteTTS, NeuTTS,
Chatterbox and Qwen3-TTS return `audio_tokens` for `decodeAudioTokens`.
BlueMagpie returns `audio_latents` for `decodeAudioLatents`. Both methods
return mono samples. Completion embeddings and retrieval vectors are
separate data.

`createSpeaker` accepts `refAudio`, `refAudioSampleRate` and optional
`refText`. The app omits `emotion`. The resulting `LlamaSpeaker` exposes
`id`, `family` and `release()`. Upstream `saveSpeaker`, `loadSpeaker` and
`listSpeakers` operate on speaker files. Pocket AI retains only explicitly
saved reference sources and configuration in its encrypted store.

## Aliases, discrepancies and runtime-owned controls

- [Native JSI result construction](https://github.com/mybigday/llama.rn/blob/v0.13.0/cpp/jsi/JSICompletion.h) can emit a null tool ID, omit empty parsed fields and return boolean `stopped_word` and `stopped_limit` flags. The adapter models these differences from the installed declarations explicitly.
- Deprecated `chatTemplate` aliases `chat_template`; `flash_attn` is superseded by `flash_attn_type`; `no_gpu_devices` is superseded by `devices`; model `isChatTemplateSupported` is superseded by the template capability structure. None needs a duplicate UI setting.
- `draft_model` aliases `model_draft`; speculative draft object path aliases and `mtp`/`draft-mtp` describe the same resource/mode. Preserve a single application choice and normalize deliberately.
- Voice names come from codec capabilities. The stable runtime no longer exports the old bundled voice lookup functions or a separate speaker bake operation.
- The source's `NativeContextParams.n_gpu_layers` comment says “Currently only for iOS”, while the same type explicitly documents Android backend device selectors. Treat that comment as insufficient evidence of backend capability; use actual discovery/context data and platform smoke tests. Do not claim a backend works from the requested layer count.
- The implementation's internal valid-cache list includes `bf16`, but public `ContextParams.cache_type_k/v` does not. Use the public union; do not cast unsupported values into settings.
- Upstream JSI installation captures and deletes `global.llama*` bindings. Global presence tests cannot establish runtime health. Public API shape checks prove only the JavaScript contract; native build provenance plus smoke execution establishes binary compatibility.
- Progress/partial-emission plumbing, formatted parser metadata, native handles, stop identity, cache budgets and slot policy belong to runtime orchestration. No new startup probes, automatic model loads, or universal capability registry are needed.
- No feature is marked `blocked-upstream` merely because its API is experimental. A blocker requires a concrete reproducer and pinned source/issue evidence; unsupported product workflows remain deferred and unverified native paths remain `not_run`.

## Nine-stage acceptance map

| Stage | Scope and exit evidence |
| --- | --- |
| **1 — Runtime and contracts** | Exact runtime/native artifact identity, adapter field preservation, real-declaration type compatibility, lazy/web behavior, retained safety policy, diagnostics and honest native matrix. No tool execution, audio playback, parallel enablement or state-cache activation. |
| **2 — Model roles, artifacts and resources** | Explicit model/companion ownership, integrity, backend/resource fit and lifecycle without substituting a globally selected model for the active chat model. |
| **3 — Generation, structured output and LoRA** | Verified settings and templates, schema/grammar output, reasoning/prefill, adapter management, eligible speculative decoding. |
| **4 — Tools** | The earlier Android CPU fixture covered required calls and result continuation. Automatic calculator selection produced no call in its recorded case. |
| **5 — Embeddings and reranking** | The earlier corpus, LoRA and persistence results apply to the tested files and Android build. A tool run with reranking inside its deadline still needs separate evidence. |
| **6 — TTS** | The recorded CPU pairs passed the documented synthesis and content checks. Current codec profiles, including Russian Chatterbox, need independent verification. |
| **7 — Audio input and sample-based voices** | The earlier recording checks had separate lifecycle, content and privacy scopes. Verify reference conditioning and the current PCM speaker API separately. |
| **8.1 — Bounded parallel requests** | The recorded protocol covered the queue, comparison and retrieval on its own builds. Live prompt reuse needs additional same-chat and cross-chat checks. |
| **9 — Completeness and stable release** | Check the pinned stable API, fresh binaries, model and backend coverage, failure recovery and release regressions. |

A runtime dependency change requires a fresh native binary. Record device
results for each tested build, model and backend. Keep unavailable paths
and historical observations separate from current acceptance.
