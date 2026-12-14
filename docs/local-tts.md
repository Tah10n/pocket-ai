# Experimental local speech

The local speech preview reads editable text and completed assistant replies. Pocket AI uses llama.rn 0.13.0 for token and continuous-embedding synthesis. The [Stage 6 acceptance report](validation/llama-rn-stage6/acceptance.md) records earlier English and Mandarin emulator checks for specific builds. Verify intelligibility, performance and memory on each target device and voice pair.

## Using the preview

1. Open **Settings → Read aloud** and choose a voice. The two main downloads are Chatterbox Multilingual for Russian (about 496 MB) and OuteTTS 1.0 for English (about 550 MB). Each includes the matching decoder. The preview shows the maximum download size. The app can reuse compatible files after verifying them. **Other voices** lists more profiles. Check the terms and keep settings open until the download completes. The app selects the pair only after verifying both files. You can also choose a voice from the preview in Chat. Opening the preview never starts a download.
2. Open **Read aloud** in Chat, or the speech action on a completed assistant reply. The reply action captures that message and chat; it does not create another assistant turn.
3. Edit the text at the top. Tap the voice summary to change languages or voices. A profile with a single fixed option goes straight to voice settings. Returning directly to the same chat restores the editor text in memory. Switching chats, changing the source reply or backgrounding the app discards the pending return. **Exact synthesis input** shows the full input. Structured output, code, tables and uncertain markup require review before playback.
4. Select **Create speech**. The resulting audio plays after native startup succeeds. Use the compact player to **Play**, **Pause** or **Replay**; Replay uses the existing clip and does not run inference again. **Stop** stays available during generation and playback. **Create new audio** starts a new synthesis.

**Use this model** selects an installed voice. **Clear selection** disables automatic selection and keeps the files. **Check files** verifies file identities without synthesizing speech or testing intelligibility.

Voice sample controls appear inside the voice chooser. Confirm permission explicitly before using a temporary sample. **Save this voice for later** reveals the optional name and save action. Voice preparation mode, file checks, memory estimates and third-party notices are grouped under **Advanced settings**. See the [manual audio check](audio-manual-check.md) for an end-to-end test.

Play first shows Starting. Playing appears only after native playback confirms the current request. A focus refusal or a 3-second unconfirmed-start deadline shows an explicit error; when cleanup succeeds, Play/Replay retries the retained clip without synthesis. Uncertain player disposal or file deletion blocks retry.

Input is limited to 240 characters. The formatted prompt budget includes conditioning. It is
2,560 tokens for OuteTTS 1.0, 1,536 for OuteTTS 0.3 and NeuTTS Nano, 768 for Chatterbox
and 512 for the other profiles. A long draft stays editable and must be shortened before synthesis.
Speech remains bounded to 16 seconds. A completion that reaches a generation limit, is interrupted,
or lacks natural end-of-sequence is rejected instead of playing partial speech.

Changing text, language, message, chat or model selection invalidates the request and clears its clip after native drain. Closing the preview, leaving Chat, backgrounding the app or resetting private data also stops and clears speech. Returning to the foreground does not resume playback. A cleanup failure remains visible and blocks unsafe reuse.

## Admitted profiles and requirements

The [execution profiles](../src/services/TtsExecutionProfiles.ts) pin the exact backbone, decoder,
revision, SHA-256 and dimensions of each supported pair. [Model setup](../src/services/TtsModelSetupService.ts)
uses those identities for new downloads. A similar filename is insufficient.

| Model | Language | Conditioning | Output limit |
| --- | --- | --- | --- |
| Chatterbox Multilingual Q4_K_M | Russian | Bundled synthetic Russian voice | 400 frames at 25 fps, mono 24 kHz |
| OuteTTS 1.0 0.6B Q4_K_M | English | Codec voice `en_female_1_neutral` | 1,200 frames, mono 24 kHz |
| OuteTTS 0.3 500M Q4_0 | English | Codec voice `en_male_1` | 1,200 frames, mono 24 kHz |
| NeuTTS Nano Q4_K_M | English | App-supplied synthetic reference and offline phonemes | 800 frames, mono 24 kHz |
| Qwen3-TTS 0.6B Q4_K_M | English | App-supplied synthetic reference or an authorized local sample | 200 frames, mono 24 kHz |
| BlueMagpie Barbet 1B Q4_K_M | Taiwanese Mandarin | Continuous embeddings, local evaluation only | 400 frames, mono 48 kHz |

The [Russian model and codec](https://huggingface.co/BricksDisplay/Chatterbox-Multilingual-TTS-GGUF/tree/fe6b7d973a511d869b2a11ccd1d06d3d2483f0b3)
use a [synthetic Russian reference](../assets/tts/README.md#russian-voice) generated offline with
eSpeak NG. The app checks the WAV before creating a temporary speaker. It never records
or uploads a voice for this profile. It adds one language tag and normalizes the text
before tokenization. The generation window reserves space for conditioning and
a natural end token. A language offered by a model card still requires its own supported profile.

The app runs one heavy model at a time on CPU for synthesis. It checks available memory again
after suspending chat, reserving room for model data, the decoder, graph and context buffers,
audio samples, playback, and any reference material. Model download sizes do not predict peak RAM.
Unknown or insufficient headroom blocks initialization. A blocked device can still use text chat.

## Builtin voices and temporary or saved references

For codec-provided voices, llama.rn 0.13.0 must report the selected name through
`getTTSCapabilities()`. Bundled clips use the codec's PCM speaker encoder instead. Earlier JavaScript voice catalog entries cannot be reused
with these profiles. Postinstall checks the installed voice sources.

The default NeuTTS and Qwen3-TTS options use the [bundled synthetic English reference](../assets/tts/README.md).
The app verifies the original WAV and passes bounded mono PCM to a context-owned speaker.
NeuTTS requires English IPA for both the input and the reference transcript. The offline
phonemizer runs locally with bounded input, execution time and output. A missing required
phonemizer stops synthesis. License notices are available in the preview.

Qwen3-TTS also accepts an explicitly selected voice reference. Import a
short local sample or explicitly Record with the same bounded recorder used by Chat. Recording a
voice reference does not require an audio-capable chat model. Preview, replace or remove the sample,
then confirm that it is your voice or you have permission to use it. This confirmation is not
identity verification. Reference input is limited to eight seconds/2 MiB and is prepared as real
24 kHz mono PCM, at most 192,000 samples. Qwen's actual speaker encoder uses this PCM; the pinned
family does not use `refText` or emotion, so those controls are omitted.

When a reference is needed, the app creates a `LlamaSpeaker` for that context, passes it to
the formatter and completion, then releases it before the codec and context. The reference
PCM used for creation is cleared once copied. Cancellation prevents late results from being
played. Native work must settle before another context can take ownership. Qwen's
`talker_embd` path returns bounded audio tokens for decoding.

References are temporary by default and never added to chat automatically. **Save voice** stores
the original source and a small consent/name/config record in the existing encrypted private store:
four voices, at most 2 MiB/eight seconds each, at most 8 MiB total. It stores no handles, embeddings or PCM
snapshot. Cold opening restores the saved choice without native initialization or capture.
Deletion invalidates selection and waits for active leases/native drain; it removes owned source
copies and preserves borrowed chat files. Temporary decoded/reference PCM and WAV derivatives
are plaintext only in bounded app-private cache excluded from backup, then removed after the
active file leases and native owners drain.

The [Stage 7 report](validation/llama-rn-stage7/acceptance.md) documents earlier fixtures and
runtime behavior. Its recording and reference observations apply to those builds only.
Evaluating a new voice requires both a successful native run and a content check. A WAV
header, a different file hash or a speaker handle cannot demonstrate intelligibility or similarity.

OuteTTS 0.3 weights declare CC-BY-SA-4.0 and the selected WavTokenizer conversion declares MIT. OuteTTS 1.0 declares Apache-2.0; the underlying DAC speech weights declare CDLA-Permissive-2.0. BlueMagpie's conversion card and base-model license disagree: the base card restricts use to research/evaluation and limits redistribution pending rights and consent. Keep BlueMagpie weights and generated speech in local evaluation; do not publish either. The pinned source record preserves the precise notices.

## Runtime and storage contract

The synthesis runtime initializes the vocoder, obtains capabilities, calls `getFormattedAudioCompletion`, and uses the returned prompt, grammar, embedding mode and flow together in normal `completion`. Token flow decodes final `audio_tokens` with `decodeAudioTokens`; continuous flow decodes final `embeddings` with its actual `embedding_dim` using `decodeAudioEmbeddings`. It does not use deprecated `generateAudioCodes`, parse text into codes, or normalize audio latents as retrieval vectors.

Validation requires natural EOS, a complete nonempty payload, the expected codebook or latent shape, finite mono PCM, the actual codec sample rate and bounded output. Application and guarded native checks bound frames multiplied by the actual decoder hop before decoder graph allocation, then validate decoded PCM before returning it. The continuous caller supplies frame-major latents; native code performs its own transpose.

Native decoders return floating-point audio, whose finite peaks can exceed the PCM16 range. Before writing a TTS WAV, the service attenuates the complete clip proportionally when its absolute peak exceeds one. It does not amplify quieter output, change samples in the decoder result, or alter sample count, rate, duration and file limits. The strict PCM16 encoder used by other callers keeps its original input validation.

The existing engine owner serializes chat A → TTS backbone/codec → A. Synthesis can also run without a loaded chat model. Restoration requires the original current selection, effective profile and ordered LoRA bindings to remain valid; a stale request cannot restore an earlier selection over a newer one. No speech text, audio buffers or latents are added to chat history or persisted application state.

`stopCompletion` requests interruption and the completion promise must settle. `initVocoder`, decoding and release have no public cancellation API in the pinned runtime: cancellation invalidates the request and waits for the actual call before releasing its resources. Timeout alone cannot release ownership. Uncertain native drain, vocoder release or chat restoration leaves an explicit error and blocks another job. There is no queued TTS work.

Playback owns one app-private, unencrypted ephemeral cache WAV. It is 16-bit mono PCM with a 44-byte header, bounded to 1,536,044 bytes (about 1.536 MB). The service retains only one clip. Clearing requires confirmed native player disposal, shared-object release and confirmed file deletion, in that order. Cold-start cleanup covers this owned clip; cache storage should not be treated as encrypted chat history.

The Expo configuration includes microphone permission solely for explicit bounded recording.
Background recording/playback and automatic resume remain disabled. One shared session serializes
recorder, sample preview and TTS playback, awaiting confirmed native disposal before handoff.
Local synthesis, recording, preprocessing and playback use no cloud service. Preparing missing
model files still uses the existing explicit download flow.

## Native build and verification

The app pins llama.rn `0.13.0` and expo-audio `55.0.18`. Postinstall applies guarded source
patches in `patches/llama-rn-0.13.0.js` and `patches/expo-audio-55.0.18.js`. The native guards
bound speech generation, decoding and recording. Playback uses explicit ownership and
disposal. Rebuild the native app after changing these patches.

Expo autolinking explicitly builds `expo-audio` from its installed source on both platforms. SDK 55 can otherwise substitute an unpatched prebuilt module. Keep this source-build admission when editing autolinking options; installed source hashes alone do not prove that a binary contains the player patch. Android acceptance must include the `expo-audio` source compilation tasks, and iOS acceptance must compile the patched Swift sources.

The audio package's `expo-asset` peer is explicitly pinned to the installed SDK 55 version, `55.0.20`. Leaving its wildcard peer unresolved can install a newer incompatible native AssetModule at the top level even while Expo retains a compatible nested copy. Native configuration verification checks the top-level manifest, lockfile and installed peer.

Run the explicit Android TTS pack only with a disposable isolated QA install and an absolute local audio-output directory outside this checkout and any published artifact directory:

```powershell
$env:POCKET_AI_TTS_AUDIO_OUTPUT_DIR = 'D:\LocalSpeechQa'
node scripts/android-scenarios.js --emulator --pack tts --apk-variant release --isolated-qa-install --fail-on-skip
```

The pack retains baseline scenarios and adds `runtime-local-tts-tokens` and `runtime-local-tts-continuous`. The QA surface is available only in the existing flagged QA build. TTS acceptance explicitly enables `POCKET_AI_QA_PRIVATE_FILE_ACCESS=1` for the isolated `.qa` application, so Android `run-as` can read synthetic app-private WAVs and verify their deletion. This makes that disposable release-variant QA APK debuggable while retaining its embedded release JS bundle and release native libraries. The guarded option rejects the production application ID and requires the QA and local debug-signing opt-ins. Normal release artifacts remain non-debuggable. The runner verifies affirmative private-file access before synthesis; an access error is never evidence of file absence.

Native receipts and local clip exports are separate from content acceptance. The runner copies synthetic clips locally for independent ASR; it does not upload speech or establish transcript correctness. Use actual listening or a local independent ASR transcript to compare each clip with the exact synthetic input, recording omissions, substitutions and early stopping. No cloud ASR or reference recording is needed. Delete owned clips when that local evaluation finishes; publish only compact sanitized receipts, never weights or BlueMagpie audio.

The [playback admission report](validation/llama-rn-stage6/playback-admission.md) records the new guarded contract, deterministic Kotlin focus-boundary tests and one fresh tokens-TTS/player/restored-chat run. For this narrow check, use `node scripts/android-scenarios.js --emulator --scenario runtime-local-tts-playback --apk-variant release --isolated-qa-install --fail-on-skip` with the same flagged private-file-access QA build; it performs one synthesis and needs no speech export directory.

The [Stage 6 acceptance report](validation/llama-rn-stage6/acceptance.md) records fresh native/content, no-loaded-chat synthesis and background clear/no-autoplay separately. Completed-answer Speak, EN/RU structured review and 241-character device entry retain their earlier APK scope. The separate clip synthesized without a loaded chat model has no content acceptance. Builds, nonempty PCM and player motion remain separate from intelligibility.
