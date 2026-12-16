<p align="center">
  <img src="assets/images/icon.png" width="120" alt="Pocket AI icon" />
</p>

<h1 align="center">Pocket AI</h1>

<p align="center">
  <strong>Offline-first local AI assistant &mdash; discover, download, and chat with GGUF models directly on your device.</strong>
</p>

<p align="center">
  <a href="https://github.com/Tah10n/pocket-ai/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue?style=flat-square" alt="License" />
  </a>
  <a href="https://github.com/Tah10n/pocket-ai/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/Tah10n/pocket-ai/ci.yml?style=flat-square&label=CI" alt="CI" />
  </a>
  <img src="https://img.shields.io/badge/platform-Android%20%7C%20iOS-blue?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Expo-SDK%2055-000020?style=flat-square&logo=expo" alt="Expo SDK 55" />
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/inference-llama.rn-orange?style=flat-square" alt="llama.rn" />
</p>

<p align="center">
  <img src="docs/screenshots/feature-graphic.png" width="700" alt="Pocket AI — offline-first local AI assistant" />
</p>

<table align="center">
  <tr>
    <td align="center"><strong>Home</strong></td>
    <td align="center"><strong>Model Catalog</strong></td>
    <td align="center"><strong>Settings</strong></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/01-home.png" width="180" alt="Home screen" /></td>
    <td><img src="docs/screenshots/02-model-catalog.png" width="180" alt="Model catalog" /></td>
    <td><img src="docs/screenshots/03-settings.png" width="180" alt="Settings" /></td>
  </tr>
</table>

## How it works

1. **Search** — browse GGUF chat models from Hugging Face right on your phone.
2. **Download** — choose a GGUF file variant/quantization and download it to local storage.
3. **Load** — run the model on-device with [llama.rn 0.13.0](https://github.com/mybigday/llama.rn/releases/tag/v0.13.0).
4. **Chat** — have private conversations with zero network dependency, including switching models inside an existing conversation.

## Features

### Model Discovery

- Browse and search GGUF chat models with popularity sorting
- Manage search models under **Settings → Document search** and voice models and
  decoders under **Settings → Read aloud**. Neither changes the active chat model.
- Guided discovery mode that surfaces RAM-friendly, token-free models first
- Choose concrete GGUF file variants/quantizations from model cards and model details
- Variant-aware size and RAM-fit labels before download
- Model details with tags, popularity, access state, and Hugging Face deep links
- Optional Hugging Face access token for gated or private repositories
- Locked and access-denied states shown for gated models instead of generic errors

### On-Device Inference

- Fully local chat after download — no network needed for conversations
- Background generation support with system notifications (Android foreground service, iOS time-limited)
- Per-model generation controls: temperature, top-p/k, min-p, repetition penalty, seed
- Load profiles for GPU layers, context window, and KV cache precision
- Hardware acceleration when available (Android OpenCL GPU, Android Hexagon/HTP NPU (experimental) via [`llama.rn`](https://github.com/mybigday/llama.rn)). Pocket AI uses backend discovery to decide what is safe to attempt; if discovery is unavailable, it forces CPU for stability.
- MTP speculative decoding for compatible GGUF models, including embedded MTP models and Gemma models that publish a separate MTP draft GGUF
- RAM-aware safety checks that block loading models that won't fit
- Context window bounded by model metadata and estimated device RAM headroom
- Experimental [local speech](docs/local-tts.md) with a preview, explicit voice downloads,
  playback controls and dedicated English and Russian profiles

### Chat & History

- Persistent on-device chat history, encrypted at rest
- Images, local documents and supported audio files, including explicit microphone recording
- Short, silent [video clips](docs/multimodal-attachments.md#video-attachments) on Android with a loaded vision model
- [In-memory prompt reuse](docs/parallel-requests.md) for consecutive text replies in one CPU chat
- Fully local document questions and summaries for plain text, Markdown, JSON, TSV/CSV,
  Word, PowerPoint, Excel, OpenDocument, RTF, EPUB, and text-based PDF files
- Follow-up document questions can reuse bounded parsed context while it remains in the
  current app session, without uploading or reparsing the source file
- Keyword search works immediately. Enable search by meaning for a chat and optionally
  add a local model to refine the results in **Settings → Document search**
- Prepare selected chat documents for bounded encrypted embedding indexes; compatible
  vectors can survive restart while their original owned files remain available.
  Parsed-source handles remain limited to the current app session
- In-chat model switching keeps one conversation thread while recording when the active model changes
- Per-message model metadata keeps edits, regeneration, and history restoration aligned with the model that produced each turn
- System prompt presets for different assistant behaviors
- Conversation search, rename, retention controls, and bulk cleanup

### Storage & Data

- Storage manager for unloading, offloading, and clearing model data
- Per-model settings survive model removal for easy re-download
- Downloads track the selected GGUF file variant so verification and re-download target the same file
- Optional Gemma MTP draft files use the same resumable download, verification, cleanup, and storage-accounting lifecycle as other model artifacts
- Bounded local cache for catalog results with online revalidation
- Background model downloads with a persistent progress notification on Android
- Explicit confirmation before downloading models with unverified file sizes
- Storage, memory, and model size labels use decimal units (1 GB = 1,000,000,000 bytes)

### Localization & Theming

- English and Russian localization
- Light, dark, and system theme modes

## Tech stack

| Layer | Technology |
|-------|-----------|
| Framework | [Expo](https://expo.dev) + [React Native](https://reactnative.dev) |
| Navigation | [Expo Router](https://docs.expo.dev/router/introduction/) |
| Language | [TypeScript](https://www.typescriptlang.org/) |
| Styling | [NativeWind](https://www.nativewind.dev/) (Tailwind CSS for React Native) |
| State | [Zustand](https://zustand.docs.pmnd.rs/) |
| Storage | [MMKV](https://github.com/mrousavy/react-native-mmkv) |
| Inference | [llama.rn](https://github.com/mybigday/llama.rn) |
| Document processing | Pinned Rust [AnyDoc](https://github.com/firecrawl/anydoc) core through a local Expo module |

## Getting started

> **Note:** Pocket AI requires a native build environment. It is not compatible with Expo Go because local inference depends on native modules.

### Prerequisites

- Node.js 20.19.4+ and npm
- Android Studio (Android) or Xcode (iOS)

### Quick start

```bash
npm install
npm start          # Start Metro
npm run android    # Run on Android
npm run ios        # Run on iOS
```

`npm run android` prefers a connected phone. When no phone is available, it reuses a
running emulator or starts an available AVD; pass `--emulator` to force emulator use or
`--serial <serial>` to select an exact target.

If Metro reports `Unable to deserialize cloned data`, or a connected debug build keeps
showing behavior from an older bundle, restart through the cache-reset path:

```bash
npm run android -- --clear-metro-cache
```

The launcher avoids reusing an already-running Metro for this explicit reset and connects
the device to a fresh instance.

For release builds and signing setup, see the [Android Build Guide](docs/android-build.md) and [iOS Build Guide](docs/ios-build.md).

## Tests and coverage

```bash
npm test
```

With a connected Android debug device, the explicit Storage Manager cache-clear flow can be verified against a real private-cache sentinel:

```bash
npm run android:scenarios:storage -- --skip-build
```

This check clears rebuildable app cache data and is intentionally not part of the default or `all` scenario packs.

For current-source Android validation, run the fail-closed packs relevant to the change.
Document changes additionally require the preconditioned all-format release pack. The
branch-regeneration pack builds and installs a provenance-verified release APK and then runs
an ordered, destructive recovery matrix:

```bash
npm run android:scenarios:runtime -- --fail-on-skip
npm run android:scenarios:attachments -- --fail-on-skip
npm run android:scenarios:native
npm run android:scenarios:retrieval -- --emulator
node scripts/android-scenarios.js --emulator --pack inference --isolated-qa-install --fail-on-skip
npm run android:scenarios:documents
npm run android:scenarios:branch-regeneration -- --fail-on-skip
```

The native pack is self-contained: it builds a provenance-verified release APK under the
side-by-side `.qa` application ID, preserves the installed user app, verifies Glass on Home,
Chat, Models, and Settings in light and dark modes, and exercises foreground-service behavior
with notification permission granted, denied, and the background-actions channel blocked.
It restores the isolated package's original theme, notification permission, and channel state.

The explicit inference pack uses verified public models to check CPU generation, stop/retry,
fresh-chat isolation, and unload/reload with real native token counters. It then prepares a
pinned MiniLM embedding model through the download manager, checks it through the production
resource owner, restores the chat model, and generates another response. It then removes
the unused embedding fixture, verifies that the chat context and history were retained,
and generates again without reloading the chat model. The final Stage 3 scenario checks
JSON/schema/GBNF, template and prefill token counts, cancellation recovery and bounded
probabilities. It downloads a pinned 4.9 MB LoRA adapter through the same resource manager,
measures its effect and scale changes against repeated baseline probabilities, removes it,
and verifies LoRA restoration across an auxiliary embedding check and deletion protection.
See the [LoRA fixture and acceptance protocol](docs/validation/llama-rn-stage3/lora-fixture.md),
[model resource acceptance](docs/llama-rn-013-stage2-acceptance.md) and
[runtime device validation](docs/runtime-hardening-device-validation.md#explicit-android-cpu-lifecycle-smoke).

The explicit retrieval pack retains the Stage 1–4 CPU baseline and adds the fixed English/Russian
document corpus, LoRA/tool handoff, Stop, and compatible encrypted-index reuse and deletion after
cold restarts. Keywords remains the default; Hybrid and local reranking are explicit choices.
The [Stage 5 acceptance report](docs/llama-rn-013-stage5-acceptance.md) records the complete
Android CPU native protocol, including cold index reuse and deletion after another restart,
on its exact source/APK. Ordinary EN/RU control captures and measured touch bounds are reported separately, with explicit capture and answer-quality limits.

The explicit TTS pack adds token and continuous speech scenarios. Provide an absolute
local clip directory outside this checkout and published artifacts for independent local
ASR; the runner does not upload speech. BlueMagpie audio and weights must remain in local
evaluation. See [Local speech](docs/local-tts.md#native-build-and-verification) and the
[Stage 6 acceptance worksheet](docs/validation/llama-rn-stage6/acceptance.md).

```powershell
$env:POCKET_AI_TTS_AUDIO_OUTPUT_DIR = 'D:\LocalSpeechQa'
node scripts/android-scenarios.js --emulator --pack tts --apk-variant release --isolated-qa-install --fail-on-skip
```

The document pack uses checked-in synthetic fixtures, requires a loaded local model, and
verifies exact source/build/install provenance. See
[Document QA and Benchmarks](docs/document-qa-benchmarks.md) for its safe isolated-install
option, complete format matrix, session-reuse proof, and evidence policy.

The branch pack requires a prepared disposable conversation fixture and clears chat history
at the end. It is intentionally local-only and is not dispatched by GitHub Actions. Use
synthetic, non-sensitive fixture content because screenshots and UI hierarchy evidence
preserve visible text. See the
[Android Build Guide](docs/android-build.md#current-head-release-apk-qa) and
[Release Checklist](docs/release-checklist.md#destructive-branch-regeneration-pack) before
running it.

Generate a Jest coverage report locally:

```bash
npm run coverage
```

Coverage output is written to `coverage/`.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and the [Code of Conduct](CODE_OF_CONDUCT.md).

This project uses Conventional Commit-style **PR titles** to drive automated versioning and changelog updates.

## Documentation

| Document | Description |
|----------|-------------|
| [Changelog](CHANGELOG.md) | Release history |
| [Privacy & Disclosures](docs/privacy-disclosures.md) | Data handling and privacy policies |
| [Multimodal Attachments](docs/multimodal-attachments.md) | Local attachment lifecycle, runtime media contracts, and privacy boundaries |
| [Document Processing](docs/document-processing.md) | Offline formats, Keywords/Hybrid search, encrypted derived indexes, native architecture, limits, and maintenance |
| [Local Tools](docs/local-tools.md) | Per-chat functions, permissions, execution limits and compatibility |
| [Local Speech](docs/local-tts.md) | Experimental TTS profiles, preview/player, limits, privacy and separate device/content verification |
| [Model Parameters](docs/model-parameters.md) | Generation settings, load profiles, and chat snapshot behavior |
| [Runtime Performance](docs/runtime-performance.md) | Bounded streaming, persistence, model-load, catalog, cache-scan, and tracing contracts |
| [Android Build Guide](docs/android-build.md) | Deterministic Android release builds, signing, provenance, and current-head QA |
| [iOS Build Guide](docs/ios-build.md) | iOS archive, distribution, and signing |
| [UI Architecture](docs/ui-architecture.md) | Component and layout guidelines |
| [New Architecture](docs/new-architecture.md) | React Native new architecture notes |
| [Release Checklist](docs/release-checklist.md) | Pre-release verification steps |

## Current limitations

- Video uses sampled frames. Clips require Android, a compatible vision model, and an H.264 MP4 of at most two seconds, 720p and 8 MiB. Sound is discarded.
- Scanned PDFs without extractable text require a vision-capable model or a separate OCR workflow.
- Raw attachment files use app-managed platform storage but are not separately encrypted; chat history and attachment metadata are encrypted.
- iOS background inference is best-effort and limited by the time granted to `UIApplication.beginBackgroundTask`.

The issue-driven roadmap below tracks committed follow-up work; an empty column does not remove the product limitations above.

## Roadmap

Auto-generated from open GitHub issues labeled `roadmap:*`.

<!-- ROADMAP:START -->
### Now

- _No items_

### Next

- _No items_

### Later

- _No items_
<!-- ROADMAP:END -->

## Project structure

```text
app/         Expo Router route definitions
src/         Components, screens, services, stores, and hooks
__tests__/   Jest test suite
docs/        Product, engineering, and privacy documentation
scripts/     Build automation and Android QA helpers
assets/      App icons, splash assets, and static images
```

## License

The eSpeak-enabled application is distributed under GPL-3.0-or-later. Original project MIT grants remain in [LICENSE](LICENSE). See [distribution and source requirements](DISTRIBUTION.md) and [GPL text](COPYING.GPL-3.0).
