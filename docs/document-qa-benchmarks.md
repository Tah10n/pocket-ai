# Document QA and Benchmarks

Last updated: 2026-12-13

Pocket AI's document QA uses only checked-in synthetic fixtures. The Android success corpus
covers every supported extension: TXT, MD, MARKDOWN, JSON, TSV, CSV, DOC, DOCX, DOCM, ODT,
RTF, PPT, POT, PPS, ODP, PPTX, PPTM, PPSX, PPSM, XLS, XLSB, XLSM, XLSX, ODS, EPUB, and text
PDF. It also covers corrupt, encrypted, resource-limit, archive-expansion, and deep-XML
failures; stop, thread-switch, and model-switch races; four-document context; 100-slide,
40-page, and 20-sheet stress cases; and four sequential documents.

## Deterministic host checks

From the public app root, verify the fixture hashes, scenario routing, report schema,
privacy contract, and build-provenance helpers with:

```sh
npm run anydoc:qa:verify
```

This gate does not build Rust or launch Android. Every fixture is pinned by exact byte
length and SHA-256. Plans can be regenerated repeatably under
`artifacts/document-benchmarks/`:

```sh
npm run anydoc:benchmark:plan:host
npm run anydoc:benchmark:plan:android
```

Build and run the release host benchmark with the pinned Rust toolchain and lockfile:

```sh
npm run anydoc:benchmark:run:host
```

The package command runs the equivalent build first:

```sh
cargo +1.97.1 build --manifest-path ./modules/pocket-anydoc/rust/Cargo.toml --locked --release --bin pocket-anydoc-host-bench
node ./scripts/document-benchmark.js run-host
```

The host protocol reserves the executable name `pocket-anydoc-host-bench` (with `.exe` on
Windows). It accepts one JSONL operation per line (`prepare`, `select`, or `release`) and
returns one bounded JSON envelope per line. Responses add only the process peak RSS from
the OS. The harness starts a fresh runner for every warmup or measured iteration so an
earlier workload cannot contaminate a later iteration's lifetime peak; all fixtures inside
one sequential benchmark iteration still share that iteration's process. The runner does
not log paths, document text, or response content. A response may
take up to the native 30-second conversion deadline, while the outer harness waits 45
seconds before terminating its owned runner. The report hashes and sizes the release
runner executable, which statically contains the Rust engine. A plan or schema-only check
is not a host performance result.

## Android document scenarios

Run the functional pack against a current-head release APK on a dedicated emulator or
test device:

```sh
npm run android:scenarios:documents
```

On a personal device, choose an unused QA package to keep your usual app and chats separate.

```sh
npm run android:scenarios:documents -- --isolated-qa-install --qa-instance docs
```

This example installs `com.github.tah10n.pocketai.docs.qa`. Omitting `--qa-instance docs` with
`--isolated-qa-install` selects `com.github.tah10n.pocketai.qa`. The report records the actual
package ID. After collecting the report, uninstall only the instance created for the run.

PR CI runs this pack when the `android-pack-documents` label or document-pack checkbox is
selected. The default hosted pack and `android-pack-all` exclude it. The hosted
path downloads and verifies one commit-pinned public QA model, and the shipping build rejects
that bootstrap flag. A local device run must already have one loaded local model.

The model-switch and thread-switch races verify that the attempted switch is rejected while
document preparation owns the chat, then use the explicit Stop action and wait for complete
settlement.

Each scenario or benchmark iteration creates a new folder in Downloads and selects the pinned
fixtures through Android DocumentsUI. Cleanup removes only the staged paths and attempts to
remove the empty folder. The first test prompt includes a short random marker. Before deleting
a chat, the runner checks its ID against the initial list and matches the marker, title,
delete action and confirmation dialog. If it cannot establish ownership, it leaves the chat
in place.

The initial success check requires a new generation, its document attachments and all
expected sentinels in one visible app snapshot. During generation each UI dump can take
up to 15 seconds. A failed dump gets one fresh attempt. An unreadable screen cannot
confirm that cancellation succeeded. Compare timings only across runs that use the same
probe policy and prompt format.

Formats without a distinct checked-in corpus sample (`.pot`, `.pps`,
`.pptm`, `.ppsx`, and `.ppsm`) use the corresponding pinned legacy or OOXML presentation
bytes under the target extension, matching the native corpus alias contract.

The `document-session-follow-up` scenario sends one native document and then a second
question without attaching it again. It requires exactly one native prepare and two
context selections, proving that an ordinary follow-up reuses the process-local document
handle instead of rereading or reparsing the file. The second prepared turn must not carry
a duplicate persisted document attachment.

Document scenarios use a sentinel-only evidence policy. Reports retain synthetic fixture
IDs, fixed sentinel IDs, bounded timings, RSS/UI-probe counts, and allowlisted error codes.
They do not persist document text, prompts, display names, file paths, UI dumps,
screenshots, logcat, command output, or raw failure messages. Failures and skips use only
allowlisted stage/code pairs.

The stop, thread-switch, and model-switch races check for stale sentinels for 35 seconds
after invalidation. This covers the 30-second native deadline and five seconds for event
delivery. Each observation must show the chat QA panel. Leaving the chat or hiding the
panel fails the check.

## Android release benchmark

Run the dedicated benchmark pack only when a release APK built from the current source is
installed:

```sh
npm run android:scenarios:document-benchmark
npm run anydoc:benchmark:report:android
```

Each case has a fixed warm-up count and three measured iterations. The scenario report
captures elapsed milliseconds, peak process RSS, and bounded in-memory UI responsiveness
probe counts. The report builder also fingerprints the release APK/AAB and records the
size and SHA-256 of both `libpocket_anydoc.so` and `libpocket_anydoc_jni.so` for every
packaged ABI. The schema retains the legacy field name `libraries`; on the host it contains
the canonical runner artifact, while Android entries remain the two strict native-library
names. Reports conform to `scripts/document-benchmark-report.schema.json`.

Keep host and Android reports separate. Compare typical, stress, sequential, and malicious
cases only when build type, source revision, ABI, artifact hash, and corpus hashes match.
No latency or memory claim is valid from scenario definitions, plans, debug builds, or a
single measurement; retain the validated release report as the evidence.
