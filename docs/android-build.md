# Android Build and Current-Head QA

This guide covers deterministic Android release builds, upload signing, and the
provenance-aware APK path used by high-assurance device QA.

For general development setup, see the main [README](../README.md). For the complete
release flow, see the [Release Checklist](./release-checklist.md).

The eSpeak-enabled application uses the direct Android GPL-compatible distribution route.
Preserve the exact source commit and notices described in [DISTRIBUTION.md](../DISTRIBUTION.md).
The local phonemizer module builds its pinned source archive offline through SDK CMake and
verifies its complete bundled data manifest; `npm run phonemizer:verify` checks those inputs.

## Prerequisites

- Install dependencies from the committed lockfile with `npm ci`.
- Install a supported JDK and the Android SDK.
- Set `ANDROID_HOME` or `ANDROID_SDK_ROOT`, or provide `android/local.properties` with
  `sdk.dir=...`.
- Install Rust through `rustup`. The document module pins Rust 1.97.1, Android NDK
  27.1.12297006, Android API 24, and `cargo-ndk` 4.1.2.

The app pins **llama.rn 0.13.0**. Rebuild the native binary after changing
the runtime, its source patches or a local native module. Expo updates are
disabled. The package installer downloads the matching Android and iOS
artifacts and checks the archive SHA-256. If lifecycle scripts were disabled,
run the installer and the application's full postinstall before building.

```bash
node node_modules/llama.rn/install/download-native-artifacts.js
npm run postinstall
npm run verify:native-config
```

The verifier checks the manifest, lockfile, installed package, artifact
receipts and required files. It also checks the [llama.rn source patch](../patches/llama-rn-0.13.0.js),
the audio and phonemizer patches and the [speech files](../patches/verify-llama-voices.js).
A stale voice asset or a source hash mismatch calls for a clean dependency install.
Regenerate the Android project after changing the runtime pin.

The [Expo plugin](../plugins/withLlamaSourceBuild.js) sets
`rnllamaBuildFromSource=true`. Gradle builds the corrected core, including
the vendored llama.cpp and codec.cpp sources. The wrapper rejects overrides.
Keep the native build provenance and verify the packaged binary on a device.
Download receipts and JavaScript `BuildInfo` alone cannot establish which
native code ran.

ARM64/universal wrappers also prepare a hash-pinned Hexagon **host** SDK subset to
preserve the existing NPU backend during source compilation. The first setup downloads
[SDK archive v6.4.0.2](https://github.com/snapdragon-toolchain/hexagon-sdk/releases/tag/v6.4.0.2)
(706,737,852 bytes), verifies SHA-256, extracts only 60 required files (678,879 bytes),
and deletes the archive. The subset lives under
`node_modules/.cache/pocket-ai-android/hexagon-sdk/6.4.0.2`; it contains headers and the
Android ARM64 FastRPC link stub, not a DSP compiler. Proprietary Qualcomm notices are
retained; the SDK is not project source and is not covered by the app's license.
The [manifest](../scripts/llama-hexagon-sdk-manifest.json) records archive and file hashes.
An existing `HEXAGON_SDK_ROOT`/`HEXAGON_TOOLS_ROOT` is accepted only after matching these
files. Python 3 is required for safe archive extraction and OpenCL kernel preparation.

CPU emulator CI explicitly sets `ANDROID_SMOKE_TARGET_ABI=x86_64` and skips SDK setup.
The generated Gradle guard rejects missing/drifted SDK inputs and ARM64 backend narrowing.
EAS uses the same helper through `eas-build-post-install` and exports verified roots
with the documented [EAS set-env command](https://docs.expo.dev/eas/environment-variables/usage/#dynamically-setting-environment-variables-during-the-job-execution).
No cloud build is needed to run the local CPU acceptance pack. SDK source compilation
and NPU behavior on a supported device are separate verification requirements.

Prepare and verify the document toolchain once:

```bash
npm run anydoc:setup -- --platform=android
npm run anydoc:verify
npm run anydoc:build:android
```

The Android build produces the Rust `libpocket_anydoc.so` and its thin
`libpocket_anydoc_jni.so` adapter for `arm64-v8a` and `x86_64`.
Its fingerprint covers the Rust toolchain, lockfile, vendored parser sources, C ABI,
target, profile, NDK, and linker flags. Cached output is reused only while both the input
fingerprint and output SHA-256 still match. Release ELF `LOAD` segments are checked for
16 KiB page compatibility and stripped before packaging.

The repository-owned build and Android QA scripts manage Expo prebuild. They run the
equivalent of this clean command when the generated native project is absent or stale:

```bash
npx expo prebuild --clean --platform android --no-install
```

The repository config plugin pins the generated wrapper to Gradle 8.14.3. Android Gradle
Plugin 8.11 requires Gradle 8.13 or newer, so the default repository pairing uses
8.14.3/8.11; Android QA records the actually selected toolchain in build provenance.
Staying on Gradle 8 also avoids the Gradle 9 / Foojay 0.5 failure in the currently installed
React Native 0.83.6 Gradle plugin. Do not hand-edit the ignored generated wrapper; rerun the
repository prebuild path so the pin is applied deterministically.

A prebuild is reusable only when all of these still match:

- the build variant;
- content hashes for Expo/config inputs, plugins, patches, assets, and dependency metadata;
- a private-input HMAC for relevant environment and local signing/configuration state;
- the content hash of the generated `android/` project, excluding generated build outputs.

The shared active prebuild stamp prevents a debug native project from being reused for a
release build, or the reverse. Missing, malformed, cross-variant, input-mismatched, or
native-output-mismatched stamps trigger clean regeneration. Inputs are checked again after
prebuild, and a variant history stamp is written before the shared active stamp.

Pocket AI relies on native modules and Expo config plugins, including `llama.rn`, the local
`PocketAnydoc` Expo module, background
actions, Android QA release guards, and native memory/app-cache metrics. The system-metrics
plugin currently supports Kotlin `MainApplication` files. A project that switches that
generated entry point to Java must adapt the registration step before prebuild can inject
the `SystemMetrics` package.

## Upload signing

Create a local upload-signing config in `keystore.properties` at the project root, or
provide the equivalent `POCKET_AI_UPLOAD_*` environment variables:

```text
storeFile=keystores/pocket-ai-upload.jks
storePassword=your-store-password
keyAlias=pocketai
keyPassword=your-key-password
```

The `storeFile` path is resolved from the project root. Keep both the properties file and
keystore outside version control. Provenance and script-owned command log lines record only
bounded signing state and fingerprints; they do not publish credentials or the keystore
path. Expo, Gradle, and plugin processes write raw inherited output, so review that output
before sharing it.

## Build a local release bundle for QA

```bash
npm run build:android:production
```

Use an explicit Gradle clean only when diagnosing generated or Gradle output state:

```bash
npm run build:android:production:clean
```

The local release command:

1. forces `NODE_ENV=production` and rejects QA evidence flags in a shipping build;
2. verifies or cleanly regenerates the native project;
3. resolves `expo.version` and `expo.android.versionCode` from `app.json`;
4. runs the repository-owned `app:bundleRelease` contract;
5. verifies the AAB contains exactly the supported ABIs and required native libraries;
6. fingerprints the finished artifact and writes its provenance atomically;
7. reserves the next local diagnostic `versionCode` in `app.json` only after every prior step succeeds.

This artifact is for deterministic QA, provenance inspection, and signing diagnostics. It
must not be uploaded to Google Play while EAS remote versioning is authoritative:
`eas build:version:sync` copies a value but does not reserve the next one. Create the store
artifact with `npm run build:android:eas:production`, which atomically consumes the remote
auto-incremented version source.

The supported release task spellings are deliberately narrow:

- `app:bundleRelease` or `:app:bundleRelease` for the production AAB;
- `app:assembleRelease` or `:app:assembleRelease` for a release APK without an automatic
  `versionCode` bump.

Other task topology is rejected. Raw Gradle attempts to replace the repository-owned
version, ABI, signing, build-root, user-home, init-script, or argument-file contracts are
also rejected. Use `--version-code` and `--version-name` for the supported recovery path:

```bash
npm run build:android:production -- --version-code 20 --version-name 1.6.1
```

Pass `--no-bump` only when the current local diagnostic code must not be advanced automatically.
Android `versionCode` must be a positive integer no greater than `2100000000`. For the
default auto-bumping bundle task, a build at that limit fails before mutating `app.json`;
an intentional final-code bundle must use `--no-bump`. The assemble-only APK task does not
reserve another code.

## Hermetic Gradle execution

Provenance-aware builds use an isolated `GRADLE_USER_HOME` and always add:

```text
--rerun-tasks --no-build-cache --no-configuration-cache
```

This makes the artifact transaction independent of a developer's ordinary Gradle caches
and prevents an old task output from being accepted as current evidence. External Gradle
init scripts, argument files, JVM code-loading channels, injected Android properties, and
non-canonical architecture overrides fail closed.

On Windows, the isolated Gradle home is project-keyed under a short `.pa/` directory in the
operating-system user home to keep Ninja-facing React Native prefab paths below the legacy
260-character path limit. The runner reserves 214 characters after the Gradle-home prefix
for the current canonical React Native 0.83.6 prefab include path and fails closed if that
known build-path budget cannot be met. This is not a claim that every duplicate file Gradle
may materialize in its transform cache is shorter than the legacy limit. If the user-home
path is unusually long, set `POCKET_AI_ANDROID_SHORT_CACHE_ROOT` to a writable short
directory.
Before a fresh provenance build, the runner removes only generated `.cxx/` and
`.externalNativeBuild/` directories below the generated Android project and installed
package Android roots, preventing stale CMake state from retaining an older absolute cache
path. Other platforms retain the repository-local isolated Gradle home.

The build manifest hashes repository inputs by content, including the embedded JavaScript
bundle inputs for release builds. It excludes generated Android intermediates such as
`build/`, `.gradle/`, `.cxx/`, `.kotlin/`, and `.externalNativeBuild/`. It also excludes the
immediate `android/app/src/main/assets/ggml-hexagon/libggml-htp-*.so` libraries synchronized
there by the llama.rn Gradle task, while continuing to hash every other source-owned Android
asset in that directory and all native sources.
The manifest also binds normalized toolchain versions,
effective public build configuration, Git `HEAD`, tree and dirty identity, and a private
HMAC of non-public local inputs. Inputs are recomputed after Gradle; any change during the
build invalidates and removes the transaction outputs.

## Local artifacts and native-library contract

The local diagnostic bundle and its manifest are written to:

```text
android/app/build/outputs/bundle/release/app-release.aab
artifacts/android-release/build-provenance-release-universal.json
```

The provenance JSON includes the artifact-relative path, size, SHA-256, build digest,
normalized toolchain identity, Git identity, and verified packaged ABIs. It does not contain
signing passwords, prompt content, model paths, or raw local paths.

Universal Android artifacts must contain exactly:

- `arm64-v8a`
- `x86_64`

For each ABI, both APK and AAB verification requires:

- `libreactnative.so`
- `librnllama.so`
- `librnllama_jni.so`

A missing library, unexpected ABI, missing artifact, or provenance mismatch fails the build
transaction. A failed transaction does not leave an apparently valid artifact/provenance
pair and does not reserve the next upload code.

## Current-head release APK QA

To check the keyboard layout, load a small chat model in the isolated app
and enable a docked software keyboard on the primary display. Start with
the keyboard closed. Use the same QA instance and ABI as the installed APK.

```bash
npm run android:scenarios -- --scenario chat-keyboard --isolated-qa-install --apk-variant release --serial <device-serial> --fail-on-skip
```

This opt-in check focuses the chat and Read aloud editors without typing,
sending a message or generating speech. It compares the input and action
bounds with the keyboard reported by Android, checks that Back dismisses
the keyboard before closing the sheet, and records the gap to each field
and its action separately. The chat field must be within 24 dp of the IME.
Read aloud allows 144 dp for padding, validation and the action. While typing, the character counter sits above the editor.
A floating or hardware-only keyboard cannot establish the docked spacing.

To check a form below the fold, start the isolated app with the keyboard closed.
Use a live catalog with an ordinary chat model first and no active companion
download for that model. The scenario clears catalog filters in the QA instance,
opens a model's file controls and positions the SHA-256 field low enough for the keyboard
to cover its original location. It verifies that focus moves the whole field
above the keyboard, then checks Back. It does not enter text or start a download.

```bash
npm run android:scenarios -- --scenario model-files-keyboard --isolated-qa-install --apk-variant release --serial <device-serial> --fail-on-skip
```

Use the branch-regeneration pack to check conversation history replacement.

```bash
npm run android:scenarios:branch-regeneration -- --serial <device-serial> --fail-on-skip
```

For document routing, parsing, parser session reuse, cleanup or `PocketAnydoc`
changes, also run the all-format release pack.

```bash
npm run android:scenarios:documents -- --serial <device-serial>
```

It applies the same fail-closed build/install provenance policy and additionally proves every
supported document extension plus two selections from one prepared document.
This is independent of [live chat prompt reuse](parallel-requests.md#live-prompt-reuse).
Use `--isolated-qa-install` to preserve the production package and its data.
See [Document QA and Benchmarks](./document-qa-benchmarks.md) for preconditions
and cleanup.

For a runtime change, record the Stage 3 continuation and cross-chat checks
separately. Video import and speech also need their own device checks. Verify
a short silent MP4 with a compatible vision model and assess Russian Chatterbox
output independently of file installation and player activity. Earlier
acceptance reports cover only the binaries and fixtures named in them.

For a separate named QA instance, use `--isolated-qa-install --qa-instance stage7`
and set `POCKET_AI_ANDROID_QA_INSTANCE=stage7` for the build environment. The default
remains `<base>.qa`; the named instance uses exactly `<base>.stage7.qa`. Instance names
must be one lowercase alphanumeric segment starting with a letter, 1–32 characters.
Named instances require the exact selected package, nonshipping mode, and
`EXPO_PUBLIC_ANDROID_QA=1`. Existing private-file access guards still require local
debug-fallback release signing and reject upload signing and shipping builds.

The branch-regeneration pack is intentionally local-only and is not dispatched by GitHub
Actions. Use `--emulator` instead of `--serial` for an emulator. Do not add `--skip-build`
or `--preserve-running-app`: branch regeneration requires a current-input,
provenance-verified release APK whose JavaScript bundle is embedded in the APK.

The runner creates separate build and install records, then binds the scenario report to:

- the exact Git `HEAD`, tree and dirty digest;
- the recomputed build-input digest;
- release variant and packaged ABI set;
- APK size and SHA-256;
- selected device serial, package identity, version metadata, and installed APK fingerprint;
- the ABI selected for the device from the ABIs actually packaged.

The chain is validated before the first destructive step and again after the pack. A stale,
tampered, cross-device, cross-package, cross-variant, or incomplete record fails rather than
silently reusing the install.

For this pack, QA-only accessibility and generation-control markers are enabled in the
verified release-QA build. The Android release guard rejects those markers in a shipping
build, and the production build records `androidQaEvidence: false`.

See the [Release Checklist](./release-checklist.md#destructive-branch-regeneration-pack) for
the required fixture and the exact 15 ordered steps.

## QA evidence and privacy

Android scenario evidence is written beneath:

```text
artifacts/android-scenarios/latest-report.json
artifacts/android-scenarios/build-provenance-latest.json
artifacts/android-scenarios/branch-regeneration/
```

Each destructive step captures screenshots, raw UI hierarchy XML, and app/system-scoped log
evidence. The screenshots and XML preserve visible fixture text and are not sanitized; use
only synthetic, non-sensitive messages, model labels, and attachment names, then inspect
those artifacts manually before sharing them. Log collectors are owned by the runner and
filter the app stream by the exact app UID; the system stream accepts only the package's
ActivityManager ANR surface. Raw collector files stay in task-private cache storage and are
removed after use. Published logs and JSON reports are recursively bounded and sanitized
for credentials, prompt-like assignments, local paths, and unsupported external artifact
paths before fatal-pattern checks and report publication.

## Troubleshooting

If the Android SDK cannot be found, set `ANDROID_HOME`/`ANDROID_SDK_ROOT` or add
`sdk.dir=...` to `android/local.properties`. If provenance reports stale inputs, retry the
repository command without manually editing its stamp files; the command will perform a
clean prebuild when required. If a device install fails for insufficient storage, free
space or uninstall the existing package and rerun so build/install provenance can be
re-established.
