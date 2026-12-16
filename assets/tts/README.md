# Synthetic voices

## Russian voice

`pocket-synthetic-ru-v1.source.wav` is a local eSpeak NG rendering of **Тихий ветер качает деревья. Вдали за рекой зажигаются огни.**
It uses the Russian formant voice without a human reference. The [provenance record](pocket-synthetic-ru-v1.provenance.json)
identifies the text, settings, resampling and checksums.

Chatterbox Multilingual uses this clip to create a fresh local speaker for each request.
The app verifies its exact size, rate and SHA-256 before use. It passes only the audio
to the codec. The 16 kHz source and 24 kHz synthesized output have different sample rates.
The app clears the input buffer after creating the speaker and releases the handle after use.

## English voice

`pocket-synthetic-en-v1.source.wav` is an original synthetic OuteTTS output generated without a human reference or an upstream Neu voice sample. Its transcript is **The quiet river flows beside the old bridge.**

Pocket AI bundles the WAV and checks its format and SHA-256 before use. NeuTTS Nano and the built-in option for Qwen3-TTS Base create a fresh local speaker from the clip for each request. NeuTTS phonemizes the reference transcript and the requested text independently. Qwen3-TTS uses the audio alone. The runtime releases the speaker after synthesis.

The WAV, the historical JSON reference and its generator are provided under the project's [MIT license](../../LICENSE), preserving its copyright and permission notice. Model weights, the encoder and the GPL-enabled native phonemizer retain their separate license scopes. See [provenance](pocket-synthetic-en-v1.provenance.json) and [distribution requirements](../../DISTRIBUTION.md).

The steps below reproduce the historical JSON with 166 reference codes. The current app reads the WAV directly.

### Exact inputs

- Source WAV: 158,748 bytes, mono PCM16, 24 kHz, 79,352 samples; SHA-256 `7a6668e6184eba856b5f324f5388cdf03e9fd76cd9d7b06b27948da98ea8aa70`.
- Encoder: [distill_neucodec_encoder.onnx](https://huggingface.co/KevinAHM/distill-neucodec-onnx/resolve/2cd5cf022b7a1e689e561f0492787768cfe8395d/onnx/distill_neucodec_encoder.onnx), 276,970,840 bytes; SHA-256 `04af54f6af51a7573a8bbcfd691b4f2c68b6dbd03aef72b983cbb4e5140c3a23`.
- External data: [distill_neucodec_encoder.onnx.data](https://huggingface.co/KevinAHM/distill-neucodec-onnx/resolve/2cd5cf022b7a1e689e561f0492787768cfe8395d/onnx/distill_neucodec_encoder.onnx.data), 241,565,696 bytes; SHA-256 `935859ed7904671dc82da1c533b9bf2fd8bcf6d8fc702bdba5bc25c8f7329e4f`.

Both encoder files must retain those names in the same directory. The generator makes no network requests and verifies their exact sizes and hashes. Download them separately from the pinned revision above. They are not included in this repository.

### Reproduction

Run from the repository root with Windows x86-64 **CPython 3.12.10**. Create a separate environment and install the six exact packages from `scripts/neu-synthetic-reference-requirements-windows-cp312.txt` using pip's hash enforcement. That file audits Windows CPython 3.12 wheels only; other platforms require their own wheel/hash audit. It does not authorize floating versions or replacement model files.

```powershell
python -m venv .venv-neu-reference
.venv-neu-reference/Scripts/python.exe -m pip install --no-cache-dir --require-hashes -r scripts/neu-synthetic-reference-requirements-windows-cp312.txt
.venv-neu-reference/Scripts/python.exe -I scripts/generate-neu-synthetic-reference.py --wav assets/tts/pocket-synthetic-en-v1.source.wav --encoder encoder/distill_neucodec_encoder.onnx --encoder-data encoder/distill_neucodec_encoder.onnx.data --output pocket-synthetic-en-v1.generated.json
```

The output path must not exist. Expected output SHA-256: `2d80b34675fb03b5a5f2af86738d0549cce00bd08a165fc6badc5a9ba88473b0`. A mismatch fails before writing output. JSON uses UTF-8, two-space indentation and a final LF.

The pipeline converts PCM16 to float64, resamples 24 kHz to 16 kHz with SciPy polyphase `2/3`, casts to float32, pads the resulting 52,902 samples with 218 zeros, then runs the encoder using ONNX Runtime's CPU provider with two intra-op threads and one inter-op thread. It verifies the resampled PCM hash and the final payload hash. The encoder output is not a proof of native Neu compatibility or speech quality; those require separate native synthesis and content evaluation.

For standard-library-only source validation, without installing dependencies or running the encoder:

```powershell
python -I scripts/generate-neu-synthetic-reference.py --wav assets/tts/pocket-synthetic-en-v1.source.wav --verify-inputs
```

This reports only WAV verification. Add both encoder arguments to verify their identities too. `--help` and `--verify-inputs` do not import NumPy, SciPy or ONNX Runtime.
