// Exact, fail-closed corrections for the npm 0.13.0 source distribution.
// Keep the native and Metro entry points in sync. Source changes require a fresh build.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VERSION = '0.13.0';
const BUILD_FILES = {
  "vendor/llama.cpp/tools/mtmd/mtmd-impl.h": "1b50f1127d7572bdc5d5b760e3917eef2fbd9fd2c613619491b017e108dfea07",
  "vendor/llama.cpp/tools/mtmd/mtmd-model.cpp": "64900bf0c6d31cf68bb7fd800db236c1df18e546b0c5b51a9be9367141c53320",
  "vendor/llama.cpp/tools/mtmd/models/whisper-enc.cpp": "9f0558d970436d21cd5f212ab67bea23d759252abaffe657e4f3b84b44dcb57e",
  "vendor/llama.cpp/src/llama-sampler.cpp": "4ebee0f29e27d356433811f6724959d4d96b89d968f6e38faa3747972bab00d2",
  "android/src/main/CMakeLists.txt": "130696a69c382ccf95d19e2e248854b8a0ec16e780a32229d84066d41e6144f9",
  "android/build.gradle": "f7c74a65e4df9f7a920b40b747d540029247d58ff02b8e87a9694eba0ef738f2",
  "android/src/main/rnllama/CMakeLists.txt": "15c33b672f26077a37900cd2a681796bc8f4c560d34bef448f8cd9f6ca1405d5",
  "vendor/llama.cpp/common/jinja/runtime.h": "3bbcbd506c9b6efc373ded10942cfce538df25f9d02fb91a8acc952b8f63cf65",
  "vendor/llama.cpp/common/chat-auto-parser.h": "3689754d23098a58c10bf6fbbb0ebbaf21e03f9b1ea154668e5edb4905fd9026",
  "vendor/llama.cpp/common/chat.h": "c6970da739db1ed1642bb3bc035d490771cff7ede76ed55adb10c1b245599a1b",
  "cmake/rnllama-sources.cmake": "9bf2df54cb0d9b0c77b5a67c2ca590a13bd9996b492ddda2acbd0670b4e4d111",
  "vendor/llama.cpp/common/common.h": "320b7e0b144da09ff4d95fcb5f57d906ea5a7dc0b26a60feb650b3e1d7b60acd",
  "vendor/llama.cpp/common/unicode.h": "219b9257ac567a3e6bcf0f552c9a9ddc01d46a15eb4d2829ae5e069e643f0ec5",
  "vendor/llama.cpp/src/llama-grammar.h": "464cb901893cbee6e0fec1aa35a997c7cd6bdfd72ea680a771a19e18964ae54e",
  "vendor/llama.cpp/src/llama-vocab.h": "38c8220397d04685eecf4f45643c7be4e3506699400470a7331215c233cb8a1b",
  "vendor/llama.cpp/vendor/miniaudio/miniaudio.h": "6b376c7fbb1352ba1e0e432ab66069b335ea9405e45cb6c30b97ef0f3c9c3e0e",
  "vendor/codec.cpp/common/audio_lm_family.cpp": "eba81c4696fb5dd8477c0601638a31836e656561c81c3622ccf2bf4b257da0a7",
  "vendor/codec.cpp/common/audio_lm_family.h": "1f4c72995f46c13a70422352183625b8d79be337abe4a083312e0b4ead688904",
  "vendor/codec.cpp/common/audio_lm_family_token.cpp": "061749d5379459f51ad10b5b41c5397e2abfb3d869994f82f78af97c95bd8b07",
  "cpp/rn-tts.h": "1bcd273c06096277bee6d35b40fb577cae2602e94e27c4a4a14d95b413edd5ed",
  "vendor/codec.cpp/include/codec_audio_lm.h": "8cd75e4d13e35d4a31a8296479b461ce8cd257b41c403c3c5c833051f313106d",
  "vendor/codec.cpp/common/audio_lm_family_chatterbox.cpp": "a83fbe6aed479ea5b95892cf809e0aa4a34a025fcb33a3b8f0d4bd56abeaa2ca"
};

const SOURCE_PATCHES = [
  // Let each decode request override its thread count without mutating the shared codec.
  {
    source: "vendor/codec.cpp/src/models/dac.cpp",
    beforeSha256: "c71814a41dbde5cbc3b680c7ad1bc38abdf4b7dc63a8fb35fdbf8138201a4a3c",
    afterSha256: "a7827a2936d47ac17d28b55c34a272d5cf731e9bc15adbb940c9d62fa56d3e8d",
    replacements: [
      [`    int32_t use_n_q,
    struct codec_pcm_buffer * out_pcm,
    int32_t hop_size,
    int32_t sample_rate) {`, `    int32_t use_n_q,
    struct codec_pcm_buffer * out_pcm,
    int32_t hop_size,
    int32_t sample_rate,
    int32_t requested_threads) {`],
      [`    if (!codec_runtime_write_tensor(t_tok, tok_i32.data(), tok_i32.size() * sizeof(int32_t), &err)) {
        codec_context_set_error(ctx, err);
        return CODEC_STATUS_INTERNAL_ERROR;
    }

    const int32_t n_threads = ctx->n_threads;`, `    if (!codec_runtime_write_tensor(t_tok, tok_i32.data(), tok_i32.size() * sizeof(int32_t), &err)) {
        codec_context_set_error(ctx, err);
        return CODEC_STATUS_INTERNAL_ERROR;
    }

    const int32_t n_threads = requested_threads > 0 ? requested_threads
        : (ctx->n_threads);`],
      [`    int32_t n_frames,
    struct codec_pcm_buffer * out_pcm,
    struct codec_decode_params params) {

    (void) params;

    codec_dac & dac = *static_cast<codec_dac *>(ctx->model->impl);`, `    int32_t n_frames,
    struct codec_pcm_buffer * out_pcm,
    struct codec_decode_params params) {

    codec_dac & dac = *static_cast<codec_dac *>(ctx->model->impl);`],
      [`        !codec_runtime_write_tensor(t_kernel, kernel.data(), kernel.size() * sizeof(float), &err)) {
        codec_context_set_error(ctx, err);
        return CODEC_STATUS_INTERNAL_ERROR;
    }

    const int32_t n_threads = ctx->n_threads;`, `        !codec_runtime_write_tensor(t_kernel, kernel.data(), kernel.size() * sizeof(float), &err)) {
        codec_context_set_error(ctx, err);
        return CODEC_STATUS_INTERNAL_ERROR;
    }

    const int32_t n_threads = params.n_threads > 0 ? params.n_threads
        : (ctx->n_threads);`],
      [`        use_n_q,
        out_pcm,
        std::max(1, dac.hop_size),
        dac.sample_rate);`, `        use_n_q,
        out_pcm,
        std::max(1, dac.hop_size),
        dac.sample_rate,
        params.n_threads);`],
    ],
  },
  // Align stacked Whisper frames exactly as the projector counts them. UltraVox uses 1280 × 8.
  {
    source: "vendor/llama.cpp/tools/mtmd/mtmd-graph.cpp",
    beforeSha256: "a2c2d5b5e2c8aea911cb942bd96d8edf2e9365c4163e685e4ab7cd2bf9b41762",
    afterSha256: "35995147b8918eaa923596dbae5699f1fe15d8cdba73759abfae5231fe3c1354",
    replacements: [
      ["    int64_t stride = n_embed * stack_factor;", "    const int64_t stride = int64_t(n_embed) * stack_factor;"],
      ["    int64_t padded_len = GGML_PAD(total_elements, stride);", `    // Match n_output_tokens for every embedding width, including non-power-of-two strides.
    const int64_t padded_len = MTMD_ALIGN(total_elements, stride);`],
    ],
  },
  // Reject a shape mismatch before copying. The encoder caller propagates false as a media error.
  {
    source: "vendor/llama.cpp/tools/mtmd/mtmd-subcontext.cpp",
    beforeSha256: "f16398bc79718e6a68b53812dcf45cffdb29acc59a73bb3b7c5a54990b7ce61c",
    afterSha256: "aca51453b5002e7c51ca67b733807706b8b3e5b87218bedbb6cd51b56ea648f0",
    replacements: [
      [`            LOG_ERR("%s: expected output %d tokens, got %d\\n", __func__, expected_n_tokens_out, n_tokens_out);
            GGML_ABORT("Invalid number of output tokens");`, `            LOG_ERR("%s: expected output %d tokens, got %d\\n", __func__, expected_n_tokens_out, n_tokens_out);
            return false;`],
      [`                LOG_ERR("%s: output buffer has %zu elements but expected %zu\\n", __func__, out_batch_embd.size(), (size_t)ggml_nelements(embeddings));
                GGML_ABORT("Output buffer size mismatch");`, `                LOG_ERR("%s: output buffer has %zu elements but expected %zu\\n", __func__, out_batch_embd.size(), (size_t)ggml_nelements(embeddings));
                return false;`],
    ],
  },
  // Bound audio before allocation. Only allow video through the silent, locally prepared clip path.
  {
    source: "vendor/llama.cpp/tools/mtmd/mtmd-helper.cpp",
    beforeSha256: "6586d9a6286049a6520b6e9042ce19b641e2c5504c9bc8296797016b9a2849ad",
    afterSha256: "e53d2910eeff901679402f7c252bcfd41b3538086bba9fd50c6b2d6d490af344",
    replacements: [
      [`#include <cinttypes>
`, `#include <cinttypes>
#include <cmath>
#include <stdexcept>
`],
      [`    ma_result result;
    const int channels = 1;
    ma_decoder_config decoder_config = ma_decoder_config_init(ma_format_f32, channels, target_sampler_rate);`, `    static constexpr size_t max_input_bytes = 25 * 1024 * 1024;
    static constexpr ma_uint64 max_pcm_frames = 8 * 1024 * 1024;
    if (buf_in == nullptr || len == 0 || target_sampler_rate < 8000 || target_sampler_rate > 192000) {
        throw std::runtime_error("audio_decoder_invalid_format");
    }
    if (len > max_input_bytes) throw std::runtime_error("audio_decoder_size_limit");
    ma_result result;
    const int channels = 1;
    ma_decoder_config decoder_config = ma_decoder_config_init(ma_format_f32, channels, target_sampler_rate);`],
      [`    result = ma_decoder_init_memory(buf_in, len, &decoder_config, &decoder);
    if (result != MA_SUCCESS) {
        return false;
    }`, `    result = ma_decoder_init_memory(buf_in, len, &decoder_config, &decoder);
    if (result != MA_SUCCESS) {
        throw std::runtime_error("audio_decoder_invalid_format");
    }`],
      [`    ma_uint64 frame_count;
    ma_uint64 frames_read;
    result = ma_decoder_get_length_in_pcm_frames(&decoder, &frame_count);
    if (result != MA_SUCCESS) {
        ma_decoder_uninit(&decoder);
        return false;
    }

    pcmf32_mono.resize(frame_count);
    result = ma_decoder_read_pcm_frames(&decoder, pcmf32_mono.data(), frame_count, &frames_read);
    if (result != MA_SUCCESS) {
        ma_decoder_uninit(&decoder);
        return false;
    }`, `    struct decoder_guard {
        ma_decoder * value;
        ~decoder_guard() { ma_decoder_uninit(value); }
    } guard{&decoder};
    ma_uint64 frame_count = 0;
    ma_uint64 frames_read = 0;
    result = ma_decoder_get_length_in_pcm_frames(&decoder, &frame_count);
    if (result != MA_SUCCESS || frame_count == 0) {
        throw std::runtime_error("audio_decoder_invalid_format");
    }
    // One vector is copied into the mtmd bitmap: at most 2 * 32 MiB of PCM.
    // The JS admission additionally reserves encoded copies and preprocessing workspace.
    if (frame_count > max_pcm_frames) throw std::runtime_error("audio_decoder_duration_limit");
    pcmf32_mono.resize(static_cast<size_t>(frame_count));
    result = ma_decoder_read_pcm_frames(&decoder, pcmf32_mono.data(), frame_count, &frames_read);
    if (result != MA_SUCCESS || frames_read != frame_count) {
        pcmf32_mono.clear();
        throw std::runtime_error("audio_decoder_invalid_format");
    }
    float extra_sample = 0;
    ma_uint64 extra_frames = 0;
    result = ma_decoder_read_pcm_frames(&decoder, &extra_sample, 1, &extra_frames);
    if (extra_frames != 0 || (result != MA_SUCCESS && result != MA_AT_END)) {
        pcmf32_mono.clear();
        throw std::runtime_error("audio_decoder_invalid_format");
    }
    for (float sample : pcmf32_mono) {
        if (!std::isfinite(sample)) {
            pcmf32_mono.clear();
            throw std::runtime_error("audio_decoder_invalid_format");
        }
    }`],
      [`    ma_decoder_uninit(&decoder);
    return true;
}

} // namespace audio_helpers`, `    return true;
}

} // namespace audio_helpers`],
      [`    buf.resize(file_size);

    size_t n_read = fread(buf.data(), 1, file_size, f);`, `    if (file_size > 25 * 1024 * 1024) {
        unsigned char header[12] = {};
        const size_t header_read = fread(header, 1, sizeof(header), f);
        fseek(f, 0, SEEK_SET);
        if (audio_helpers::is_audio_file(reinterpret_cast<const char *>(header), header_read)) {
            fclose(f);
            throw std::runtime_error("audio_decoder_size_limit");
        }
    }
    buf.resize(file_size);

    size_t n_read = fread(buf.data(), 1, file_size, f);`],
      [`    if (len > max_input_bytes) throw std::runtime_error("audio_decoder_size_limit");
    ma_result result;`, `    if (len > max_input_bytes) throw std::runtime_error("audio_decoder_size_limit");
    // miniaudio may clamp a truncated WAV's backend length. Validate the encoded
    // RIFF extents before using backend EOF as evidence of complete source data.
    if (len >= 12 && memcmp(buf_in, "RIFF", 4) == 0 && memcmp(buf_in + 8, "WAVE", 4) == 0) {
        const auto u16 = [](const unsigned char * p) -> uint32_t {
            return uint32_t(p[0]) | (uint32_t(p[1]) << 8);
        };
        const auto u32 = [](const unsigned char * p) -> uint32_t {
            return uint32_t(p[0]) | (uint32_t(p[1]) << 8) | (uint32_t(p[2]) << 16) | (uint32_t(p[3]) << 24);
        };
        const auto invalid = []() { throw std::runtime_error("audio_decoder_invalid_format"); };
        if (uint64_t(u32(buf_in + 4)) + 8 != len) invalid();
        size_t offset = 12;
        size_t chunks = 0;
        uint32_t alignment = 0;
        bool have_data = false;
        while (offset < len) {
            if (++chunks > 4096 || len - offset < 8) invalid();
            const unsigned char * chunk = buf_in + offset;
            const size_t size = u32(chunk + 4);
            offset += 8;
            if (size > len - offset || (size & 1) > len - offset - size) invalid();
            if (memcmp(chunk, "fmt ", 4) == 0) {
                if (alignment != 0 || size < 16) invalid();
                const unsigned char * fmt = buf_in + offset;
                const uint32_t encoding = u16(fmt);
                const uint32_t source_channels = u16(fmt + 2);
                const uint32_t rate = u32(fmt + 4);
                const uint32_t bits = u16(fmt + 14);
                alignment = u16(fmt + 12);
                const bool pcm = encoding == 1 && (bits == 8 || bits == 16 || bits == 24 || bits == 32);
                const bool floating = encoding == 3 && (bits == 32 || bits == 64);
                if ((!pcm && !floating) || source_channels < 1 || source_channels > 2
                    || rate < 8000 || rate > 192000 || alignment != source_channels * bits / 8
                    || u32(fmt + 8) != uint64_t(rate) * alignment) invalid();
            } else if (memcmp(chunk, "data", 4) == 0) {
                if (alignment == 0 || have_data || size == 0 || size % alignment != 0) invalid();
                have_data = true;
            }
            offset += size + (size & 1);
        }
        if (!have_data || alignment == 0) invalid();
    }
    ma_result result;`],
      [`    if (result != MA_SUCCESS || frames_read != frame_count) {
        pcmf32_mono.clear();
        throw std::runtime_error("audio_decoder_invalid_format");
    }
    float extra_sample = 0;
    ma_uint64 extra_frames = 0;
    result = ma_decoder_read_pcm_frames(&decoder, &extra_sample, 1, &extra_frames);
    if (extra_frames != 0 || (result != MA_SUCCESS && result != MA_AT_END)) {
        pcmf32_mono.clear();
        throw std::runtime_error("audio_decoder_invalid_format");
    }
    for (float sample : pcmf32_mono) {`, `    if ((result != MA_SUCCESS && result != MA_AT_END) || frames_read == 0 || frames_read > frame_count) {
        pcmf32_mono.clear();
        throw std::runtime_error("audio_decoder_invalid_format");
    }
    float extra_sample = 0;
    ma_uint64 extra_frames = 0;
    result = ma_decoder_read_pcm_frames(&decoder, &extra_sample, 1, &extra_frames);
    ma_uint64 source_cursor = 0;
    ma_uint64 source_length = 0;
    // Resampled output length is a conservative estimate, not an exact count.
    // Accept fewer frames only after both output EOF and full backend consumption;
    // never grow beyond the already admitted allocation or publish zero padding.
    if (extra_frames != 0 || result != MA_AT_END || decoder.pBackend == nullptr
        || ma_data_source_get_cursor_in_pcm_frames(decoder.pBackend, &source_cursor) != MA_SUCCESS
        || ma_data_source_get_length_in_pcm_frames(decoder.pBackend, &source_length) != MA_SUCCESS
        || source_length == 0 || source_cursor != source_length) {
        pcmf32_mono.clear();
        throw std::runtime_error("audio_decoder_invalid_format");
    }
    pcmf32_mono.resize(static_cast<size_t>(frames_read));
    for (float sample : pcmf32_mono) {`],
      ["        auto video_ctx = video_init(ctx, fname, buf, len, opt.video_params);", `        // Only an app-prepared MP4 can fall through to the platform video decoder.
        const std::string path = fname ? fname : "";
        if (path.size() < 9 || path.compare(path.size() - 9, 9, ".clip.mp4") != 0 ||
            len == 0 || len > 8u * 1024u * 1024u) return {nullptr, nullptr};
        opt.video_params.no_soundtrack = true;
        opt.video_params.fps_target = 2.0f;
        auto video_ctx = video_init(ctx, fname, buf, len, opt.video_params);`],
      [`    buf.resize(file_size);

    size_t n_read`, `    const std::string local_path(fname);
    if (local_path.size() >= 9 && local_path.compare(local_path.size() - 9, 9, ".clip.mp4") == 0 &&
        file_size > 8 * 1024 * 1024) {
        fclose(f);
        return {nullptr, nullptr};
    }
    buf.resize(file_size);

    size_t n_read`],
      [`    int wlen = MultiByteToWideChar(CP_UTF8, 0, fname, -1, NULL, 0);
    if (!wlen) {
        LOG_ERR("Unable to convert filename to UTF-16: %s\\n", fname);
        return {nullptr, nullptr};
    }
    std::vector<wchar_t> wfname(wlen);
    wlen = MultiByteToWideChar(CP_UTF8, 0, fname, -1, wfname.data(), wlen);
    if (!wlen) {
        LOG_ERR("Unable to convert filename to UTF-16: %s\\n", fname);
        return {nullptr, nullptr};
    }
`, `    int wlen = MultiByteToWideChar(CP_UTF8, 0, fname, -1, NULL, 0);
    if (!wlen) {
        LOG_ERR("Invalid media filename encoding\\n");
        return {nullptr, nullptr};
    }
    std::vector<wchar_t> wfname(wlen);
    wlen = MultiByteToWideChar(CP_UTF8, 0, fname, -1, wfname.data(), wlen);
    if (!wlen) {
        LOG_ERR("Invalid media filename encoding\\n");
        return {nullptr, nullptr};
    }
`],
      ["\"Unable to open file %s: %s\\n\", fname, strerror(errno)", "\"Unable to open media file\\n\""],
      ["\"Failed to get file size of %s\\n\", fname", "\"Unavailable media size\\n\""],
      ["\"Failed to read entire file %s\", fname", "\"Incomplete media file\""],
      ["    ctx->configure(mtmd_get_video_config(mctx, src.width, src.height, src.n_frames, src.fps), src, params.fps_target);", `    // Recheck the decoded timeline before allocating sampling indices or RGB buffers.
    if (src.n_frames < 2 || src.n_frames > 120 || !(src.duration > 0.0f && src.duration <= 2.00001f) ||
        !(src.fps > 0.0f && src.fps <= 60.01f) || src.width < 16 || src.height < 16 ||
        src.width > 1280 || src.height > 1280 || (uint64_t) src.width * src.height > 1280u * 720u) {
        return nullptr;
    }
    auto cfg = mtmd_get_video_config(mctx, src.width, src.height, src.n_frames, src.fps);
    if (cfg.tmpl == MTMD_VIDEO_TEMPLATE_DEFAULT && cfg.n_frames == 0) {
        // Use configure's evenly spaced source indices, including both ends.
        // At 2 fps, rounding alone drops the end of short clips or repeats a low-fps frame.
        cfg.n_frames = std::clamp((int32_t)(src.duration * params.fps_target + 0.5f), 2, std::min(4, src.n_frames));
    }
    if (cfg.n_frames < 2 || cfg.n_frames > 4 || cfg.frame_width < 0 || cfg.frame_height < 0 ||
        (uint64_t) cfg.frame_width * cfg.frame_height > 1280u * 720u) {
        return nullptr;
    }
    ctx->configure(cfg, src, params.fps_target);
    if (ctx->info.n_frames < 2 || ctx->info.n_frames > 4) return nullptr;`],
      [`    *out_bitmap = frame;

    if (timestamp_interval_ms > 0) {`, `    // Short, silent clips use ordered frame labels. Avoid estimating precise
    // timestamps from the average frame rate of a variable-rate recording.
    if (tmpl == MTMD_VIDEO_TEMPLATE_DEFAULT && timestamp_interval_ms > 0 &&
        info.n_frames >= 2 && info.n_frames <= 4) {
        char label[32];
        snprintf(label, sizeof(label), "\\nFrame %d/%d:", current_frame, info.n_frames);
        pending_frame = frame;
        *out_text = mtmd_strdup(label);
        return *out_text ? 0 : -2;
    }

    *out_bitmap = frame;

    if (timestamp_interval_ms > 0) {`],
      ["        return (current_frame == 0) ? -2 : -1;", "        return current_frame == 0 || next_index < frame_indices.size() ? -2 : -1;"],
      [`    mtmd_bitmap * frame = read_next_frame();
    if (!frame) {
        return -1;`, `    mtmd_bitmap * frame = read_next_frame();
    if (!frame) {
        // A rejected first frame or a short decode must never reduce the request to text.
        return (current_frame == 0 || next_index < frame_indices.size()) ? -2 : -1;`],
    ],
  },
  // Deliver every queued terminal result, including auxiliary failures.
  {
    source: "cpp/jsi/RNLlamaJSI.cpp",
    beforeSha256: "5853b116dd1c02d2a7f486f5bfba343e3dee888f3976ba01c973b2b0140a6017",
    afterSha256: "08093a8003fdcfedf8fb5911398497f89e042b5815ee056bd95bf74802158035",
    replacements: [
      [`                    const int normalize = has_embd_normalize ? embd_normalize : ctx->params.embd_normalize;
                    int requestId = ctx->slot_manager->reserve_request_id();`, `                    auto errorCallback = [contextId, callInvoker, runtimePtr](rnllama::llama_rn_slot* slot) {
                        const int requestId = slot->request_id;
                        auto callbacks = RequestManager::getInstance().takeRequest(contextId, requestId);
                        if (!callbacks.onResult) return;
                        const std::string error = slot->is_interrupted ? "parallel_request_cancelled"
                            : (slot->error_message.empty() ? "parallel_auxiliary_failed" : slot->error_message);
                        invokeAsyncTracked(callInvoker, contextId, [callbacks, error, runtimePtr](bool shouldProceed) {
                            if (!shouldProceed || !runtimePtr) return;
                            auto& rt = *runtimePtr;
                            jsi::Object result(rt);
                            result.setProperty(rt, "error", jsi::String::createFromUtf8(rt, error));
                            callbacks.onResult->call(rt, result);
                        });
                    };

                    const int normalize = has_embd_normalize ? embd_normalize : ctx->params.embd_normalize;
                    int requestId = ctx->slot_manager->reserve_request_id();`],
      [`                    int requestId = ctx->slot_manager->reserve_request_id();
                    RequestManager::getInstance().addRequest(contextId, requestId, {nullptr, nullptr, onResult});
                    try {
                        int queuedRequestId = ctx->slot_manager->queue_rerank_request(`, `                    auto errorCallback = [contextId, callInvoker, runtimePtr](rnllama::llama_rn_slot* slot) {
                        const int requestId = slot->request_id;
                        auto callbacks = RequestManager::getInstance().takeRequest(contextId, requestId);
                        if (!callbacks.onResult) return;
                        const std::string error = slot->is_interrupted ? "parallel_request_cancelled"
                            : (slot->error_message.empty() ? "parallel_auxiliary_failed" : slot->error_message);
                        invokeAsyncTracked(callInvoker, contextId, [callbacks, error, runtimePtr](bool shouldProceed) {
                            if (!shouldProceed || !runtimePtr) return;
                            auto& rt = *runtimePtr;
                            jsi::Object result(rt);
                            result.setProperty(rt, "error", jsi::String::createFromUtf8(rt, error));
                            callbacks.onResult->call(rt, result);
                        });
                    };

                    int requestId = ctx->slot_manager->reserve_request_id();
                    RequestManager::getInstance().addRequest(contextId, requestId, {nullptr, nullptr, onResult});
                    try {
                        int queuedRequestId = ctx->slot_manager->queue_rerank_request(`],
      ["                            tokens, normalize, resultCallback, requestId", "                            tokens, normalize, resultCallback, requestId, errorCallback"],
      ["                            query, documents, normalize, resultCallback, requestId", "                            query, documents, normalize, resultCallback, requestId, errorCallback"],
      [`                            callbacks.onComplete->call(runtime, fromJson(runtime, response));
                        }`, `                            callbacks.onComplete->call(runtime, fromJson(runtime, response));
                        } else if (callbacks.onResult) {
                            jsi::Object response(runtime);
                            response.setProperty(runtime, "error", jsi::String::createFromUtf8(runtime, "parallel_request_cancelled"));
                            callbacks.onResult->call(runtime, response);
                        }`],
      ["                parseCompletionParams(params, ctxPtr, hasLogitBiasTable ? &logitBiasTable : nullptr);", `                const int32_t session = getPropertyAsInt(params, "memory_session", 0);
                try {
                    parseCompletionParams(params, ctxPtr, hasLogitBiasTable ? &logitBiasTable : nullptr);
                } catch (...) {
                    ctxPtr->params = std::move(originalParams);
                    throw;
                }`],
      ["load_state_size, save_state_size, onToken, onComplete, callInvoker]()", "load_state_size, save_state_size, session, onToken, onComplete, callInvoker]()"],
      [`tokenCallback, completeCallback, requestId
`, `tokenCallback, completeCallback, requestId, session
`],
    ],
  },
  // Reset ignore_eos and validate sparse numeric biases and dense audio masks independently.
  {
    source: "cpp/jsi/JSIParams.cpp",
    beforeSha256: "fbecb449685ed671e41d875822274bcfc2d8eba5b7287fa4f75ea93b4b070f2b",
    afterSha256: "add6d26b5aa251c481e058e54d1ec5e8865d1bfeae77f0dd9114361ad322111f",
    replacements: [
      [`#include <cmath>
`, `#include <cmath>
#include <limits>
`],
      ["sparams.n_probs = getPropertyAsInt(params, \"n_probs\", sparams.n_probs);", "sparams.n_probs = getPropertyAsInt(params, \"n_probs\", 0);"],
      ["getPropertyAsBool(params, \"ignore_eos\", ctx->params.sampling.ignore_eos)", "getPropertyAsBool(params, \"ignore_eos\", false)"],
      [`        if (ctx->params.sampling.ignore_eos) {
            sparams.logit_bias.push_back({ llama_vocab_eos(vocab), -INFINITY });
        }

        if (logit_bias_table != nullptr) {
            if ((int) logit_bias_table->size() != n_vocab) {
                throw std::runtime_error("logit_bias: a Float32Array needs one entry per vocabulary token (" +
                                         std::to_string(n_vocab) + "), got " +
                                         std::to_string(logit_bias_table->size()));
            }
            for (int t = 0; t < n_vocab; ++t) {
                const float b = (*logit_bias_table)[(size_t) t];
                if (b != 0.0f) sparams.logit_bias.push_back({ t, b });
            }
        } else if (const json* logitBias = findProperty(params, "logit_bias"); logitBias && logitBias->is_array()) {
            for (const auto& el : *logitBias) {
                if (!el.is_array() || el.size() != 2 || !el[0].is_number()) {
                    continue;
                }
                llama_token tok = (llama_token) el[0].get<double>();
                if (tok < 0 || tok >= n_vocab) {
                    continue;
                }
                const json& val = el[1];
                if (val.is_number()) {
                    sparams.logit_bias.push_back({ tok, (float) val.get<double>() });
                } else if (val.is_boolean() && !val.get<bool>()) {
                    sparams.logit_bias.push_back({ tok, -INFINITY });
                }
            }
        }


`, `        if (logit_bias_table != nullptr) {
            if (logit_bias_table->size() != static_cast<size_t>(n_vocab)) {
                throw std::runtime_error("logit_bias requires one value per vocabulary token");
            }
            for (int t = 0; t < n_vocab; ++t) {
                const float b = (*logit_bias_table)[static_cast<size_t>(t)];
                if (!std::isfinite(b) && b != -INFINITY) {
                    throw std::runtime_error("logit_bias invalid dense value");
                }
                if (b != 0.0f) sparams.logit_bias.push_back({t, b});
            }
        } else if (const json* logitBias = findProperty(params, "logit_bias"); logitBias && !logitBias->is_null()) {
            if (!logitBias->is_array()) throw std::runtime_error("logit_bias must be an array");
            for (const auto& el : *logitBias) {
                if (!el.is_array() || el.size() != 2 || !el[0].is_number() || !el[1].is_number()) {
                    throw std::runtime_error("logit_bias requires numeric token/bias pairs");
                }
                const double token = el[0].get<double>();
                const double bias = el[1].get<double>();
                if (!std::isfinite(token) || std::trunc(token) != token || token < 0
                    || token >= llama_vocab_n_tokens(vocab)) {
                    throw std::runtime_error("logit_bias token is outside the loaded vocabulary");
                }
                if (!std::isfinite(bias) || bias < -std::numeric_limits<float>::max()
                    || bias > std::numeric_limits<float>::max()) {
                    throw std::runtime_error("logit_bias must be a finite float");
                }
                const llama_token tok = static_cast<llama_token>(token);
                const auto existing = std::find_if(sparams.logit_bias.begin(), sparams.logit_bias.end(),
                    [tok](const llama_logit_bias & entry) { return entry.token == tok; });
                if (existing == sparams.logit_bias.end()) {
                    sparams.logit_bias.push_back({tok, static_cast<float>(bias)});
                } else {
                    existing->bias = static_cast<float>(bias);
                }
            }
        }
        if (sparams.ignore_eos) {
            for (const auto & eog : sparams.logit_bias_eog) {
                const auto existing = std::find_if(sparams.logit_bias.begin(), sparams.logit_bias.end(),
                    [&eog](const llama_logit_bias & entry) { return entry.token == eog.token; });
                if (existing == sparams.logit_bias.end()) {
                    sparams.logit_bias.push_back(eog);
                } else {
                    existing->bias = eog.bias;
                }
            }
        }

`],
    ],
  },
  // Use the request clock for chat templates only and keep private prompt data out of diagnostics.
  {
    source: "vendor/llama.cpp/common/chat.cpp",
    beforeSha256: "1edc67503478759158ba0431ef4f5a5087eb85ecbcbee1fe387295d9aba59237",
    afterSha256: "ffcad1e22eee516e552b7b9b7fb9c8617cc6aff1a2afc11eec3de11115c1b725",
    replacements: [
      ["LOG_ERR(\"%s: failed to parse the tts chat template (ignoring it): %s\\n\", __func__, e.what());", "LOG_ERR(\"%s: failed to parse the tts chat template (ignoring it)\\n\", __func__);"],
      ["LOG_ERR(\"%s: the tts dictionary '%s' has no value for each of its keys (ignoring it)\\n\", __func__, name.c_str());", "LOG_ERR(\"%s: the tts dictionary is incomplete (ignoring it)\\n\", __func__);"],
      [`    jinja::context ctx(tmpl.source());

    // messages_override`, `    jinja::context ctx(tmpl.source());
    ctx.current_time = std::chrono::system_clock::to_time_t(inputs.now);

    // messages_override`],
      ["            LOG_ERR(\"%s: failed to apply template: %s\\n\", __func__, e.what());", "            LOG_ERR(\"%s: failed to apply template\\n\", __func__);"],
      ["        LOG_ERR(\"%s: error: %s\\n\", __func__, e.what());", "        LOG_ERR(\"%s: template initialization failed\\n\", __func__);"],
      ["            LOG_ERR(\"%s: failed to parse tool use chat template (ignoring it): %s\\n\", __func__, e.what());", "            LOG_ERR(\"%s: failed to parse tool use chat template (ignoring it)\\n\", __func__);"],
      ["        LOG_DBG(\"%s: generated parser:\\n%s\\n\\nparser generation prompt: %s\\n\", __func__, arena.dump(arena.root()).c_str(), auto_params.generation_prompt.c_str());", "        LOG_DBG(\"%s: generated parser\\n\", __func__);"],
      ["        LOG_WRN(\"%s: unparsed %s output: %s\\n\", __func__, common_chat_format_name(params.format), ctx.input.substr(result.end).c_str());", "        LOG_WRN(\"%s: output did not match %s parser\\n\", __func__, common_chat_format_name(params.format));"],
      ["        LOG_DBG(\"%s: full %s output triggering error:\\n=== BEGIN ===\\n%s\\n=== END ===\\n\", __func__, common_chat_format_name(params.format), ctx.input.c_str());", "        LOG_DBG(\"%s: output parser failed\\n\", __func__);"],
      ["        LOG_DBG(\"Parsed message: %s\\n\", common_chat_msgs_to_json_oaicompat({ msg }).at(0).dump().c_str());", "        LOG_DBG(\"Parsed complete message\\n\");"],
      ["                LOG_ERR(\"Tool call mismatch: prev='%s' new='%s'\\n\", pref.name.c_str(), newf.name.c_str());", "                LOG_ERR(\"Tool call name mismatch\\n\");"],
    ],
  },
  // Protect prompt tokens, completions and evaluation failures in serial logs.
  {
    source: "cpp/rn-completion.cpp",
    beforeSha256: "c7271d60595682771332b0ca704372890748269e7769802da2f23922894f5368",
    afterSha256: "8d56bb8a99201d5f1a9c83f155c1610a8687bd07bd0f0047d7cf0970996b679d",
    replacements: [
      [`        // LOG tokens
        std::stringstream ss;
        ss << "\\n" << __func__ << ": prompt_tokens = ";
        for (auto& token : text_tokens) {
            ss << token << " ";
        }
        LOG_INFO("%s\\n", ss.str().c_str());`, "        LOG_INFO(\"prompt token count: %zu\", num_prompt_tokens);"],
      [`        LOG_VERBOSE("prompt ingested, n_past: %d, cached: %s, to_eval: %s",
            n_past,
            tokens_to_str(parent_ctx->ctx, embd.cbegin(), embd.cbegin() + n_past).c_str(),
            tokens_to_str(parent_ctx->ctx, embd.cbegin() + n_past, embd.cend()).c_str()
        );`, "        LOG_VERBOSE(\"prompt ingested, n_past: %d\", n_past);"],
      [`                LOG_ERROR("failed to eval, n_eval: %d, n_past: %d, n_threads: %d, embd: %s",
                    n_eval,
                    n_past,
                    parent_ctx->params.cpuparams.n_threads,
                    tokens_to_str(parent_ctx->ctx, embd.cbegin() + n_past, embd.cend()).c_str()
                );`, `                LOG_ERROR("failed to eval, n_eval: %d, n_past: %d, n_threads: %d",
                    n_eval, n_past, parent_ctx->params.cpuparams.n_threads);`],
      ["            LOG_VERBOSE(\"EOS: %s\", common_token_to_piece(parent_ctx->ctx, new_token_id).c_str());", "            LOG_VERBOSE(\"EOS reached\");"],
      [`    LOG_VERBOSE("next token, token: %s, token_text: %s, has_next_token: %d, n_remain: %d, num_tokens_predicted: %d, stopped_eos: %d, stopped_word: %d, stopped_limit: %d, stopping_word: %s",
        common_token_to_piece(parent_ctx->ctx, token_with_probs.tok),
        tokens_to_output_formatted_string(parent_ctx->ctx, token_with_probs.tok).c_str(),
        has_next_token,
        n_remain,
        num_tokens_predicted,
        stopped_eos,
        stopped_word,
        stopped_limit,
        stopping_word.c_str()
    );`, `    LOG_VERBOSE("completion step, has_next_token: %d, n_remain: %d, num_tokens_predicted: %d, stopped_eos: %d, stopped_word: %d, stopped_limit: %d",
        has_next_token, n_remain, num_tokens_predicted, stopped_eos, stopped_word, stopped_limit);`],
      ["    n_sampled = 0;", `    n_sampled = 0;
    speech_stop_token = LLAMA_TOKEN_NULL;`],
      ["            if (step.stop) {", `            if (step.stop) {
                speech_stop_token = new_token_id;`],
      ["    ctx_sampling = common_sampler_init(parent_ctx->model, parent_ctx->params.sampling);", `    ctx_sampling = common_sampler_init(parent_ctx->model, parent_ctx->params.sampling,
        parent_ctx->isVocoderEnabled() && parent_ctx->tts_wrapper != nullptr &&
        parent_ctx->tts_wrapper->getTTSCapabilities(parent_ctx).family == "neutts"
            ? parent_ctx->n_min_predict : 0);`],
    ],
  },
  // Clean up partially constructed samplers and keep parser diagnostics private.
  {
    source: "vendor/llama.cpp/common/sampling.cpp",
    beforeSha256: "e950a16102fb6ff3f8e88b3bd8b109d1dea83367335eaf2f0697575976dc253a",
    afterSha256: "00c495ab0fcf13cd56e63db931831005aed7e5980547ccdff32ca6dfe653a835",
    replacements: [
      [`    llama_sampler * grmr = nullptr;
    llama_sampler * rbudget = nullptr;
    llama_sampler * chain = llama_sampler_chain_init(lparams);

    std::vector<llama_sampler *> samplers;`, `    llama_sampler * grmr = nullptr;
    llama_sampler * rbudget = nullptr;
    llama_sampler * chain = nullptr;

    std::vector<llama_sampler *> samplers;
    struct sampler_init_guard {
        llama_sampler * & grmr;
        llama_sampler * & rbudget;
        llama_sampler * & chain;
        std::vector<llama_sampler *> & pending;
        bool released = false;
        ~sampler_init_guard() {
            if (released) {
                return;
            }
            for (auto * smpl : pending) {
                llama_sampler_free(smpl);
            }
            llama_sampler_free(grmr);
            llama_sampler_free(rbudget);
            llama_sampler_free(chain);
        }
    } guard { grmr, rbudget, chain, samplers };
    chain = llama_sampler_chain_init(lparams);
    samplers.reserve(params.samplers.size() + 3);`],
      [`    for (auto * smpl : samplers) {
        llama_sampler_chain_add(chain, smpl);
    }`, `    for (auto * & smpl : samplers) {
        llama_sampler_chain_add(chain, smpl);
        smpl = nullptr;
    }`],
      [`    return result;
}

struct common_sampler * common_sampler_init_logits`, `    guard.released = true;
    return result;
}

struct common_sampler * common_sampler_init_logits`],
      ["            LOG_DBG(\"%s: prefill token: %d = %s\\n\", __func__, tokens[i], piece.c_str());", "            LOG_DBG(\"%s: prepared prefill token\\n\", __func__);"],
      ["                LOG_DBG(\"%s: grammar accepted prefill token (%d)\\n\", __func__, token);", "                LOG_DBG(\"%s: grammar accepted prefill token\\n\", __func__);"],
      [`            LOG_ERR("%s: error initializing grammar sampler for grammar:\\n%s\\n\\nGeneration prompt:\\n'%s'\\n", __func__,
                common_grammar_value(params.grammar).c_str(), params.generation_prompt.c_str());`, "            LOG_ERR(\"%s: grammar sampler rejected generation prefill\\n\", __func__);"],
      ["            LOG_DBG(\"%s: reasoning-budget accepted prefill token (%d)\\n\", __func__, token);", "            LOG_DBG(\"%s: reasoning-budget accepted prefill token\\n\", __func__);"],
      ["            LOG_DBG(\"%s: Backend sampler selected token: '%d'. Will not run any CPU samplers\\n\", __func__, id);", "            LOG_DBG(\"%s: Backend sampler selected a token; skipping CPU samplers\\n\", __func__);"],
      [`struct common_sampler * common_sampler_init(
        const struct llama_model * model,
        struct common_params_sampling & params) {`, `// The pinned NeuTTS formatter masks the model's text EOGs but leaves a
// dedicated speech EOG. Only admit its exact speech alphabet and grammar.
static bool common_neutts_mask(const llama_vocab * vocab, const std::vector<llama_logit_bias> & mask,
                               const std::string & grammar, int32_t min_frames) {
    const int32_t count = llama_vocab_n_tokens(vocab);
    if (min_frames != 25 || count < 65537 || mask.size() != (size_t) (count - 65537)) return false;

    llama_token end = LLAMA_TOKEN_NULL;
    int32_t codes = 0;
    size_t i = 0;
    for (llama_token t = 0; t < count; ++t) {
        if (i < mask.size() && mask[i].token == t) {
            if (mask[i++].bias != -INFINITY) return false;
            continue;
        }
        const char * piece = llama_vocab_get_text(vocab, t);
        if (!piece) return false;
        if (llama_vocab_is_eog(vocab, t)) {
            if (end != LLAMA_TOKEN_NULL || std::strcmp(piece, "<|SPEECH_GENERATION_END|>") != 0) return false;
            end = t;
        } else {
            if (codes >= 65536 || "<|speech_" + std::to_string(codes) + "|>" != piece) return false;
            ++codes;
        }
    }
    if (i != mask.size() || codes != 65536 || end == LLAMA_TOKEN_NULL) return false;
    int32_t n_suppress = 0;
    const llama_token * suppress = llama_vocab_get_suppress_tokens(vocab, &n_suppress);
    for (int32_t j = 0; j < n_suppress; ++j) {
        if (suppress[j] == end) return false;
    }
    const std::string e = "<[" + std::to_string(end) + "]>";
    return grammar == "root ::= tok{25} tok* " + e + "?\\ntok ::= !" + e + "\\n";
}

struct common_sampler * common_sampler_init(
        const struct llama_model * model,
        struct common_params_sampling & params) {
    return common_sampler_init(model, params, 0);
}

struct common_sampler * common_sampler_init(
        const struct llama_model * model,
        struct common_params_sampling & params,
        int32_t neutts_min_frames) {`],
      [`    if (!common_grammar_value(params.grammar).empty()) {
        for (const auto & b : params.logit_bias) {`, `    const bool speech_mask = neutts_min_frames > 0 && !params.ignore_eos && !params.grammar_lazy &&
        params.grammar.type == COMMON_GRAMMAR_TYPE_USER &&
        common_neutts_mask(vocab, params.logit_bias, common_grammar_value(params.grammar), neutts_min_frames);
    if (neutts_min_frames > 0 && !speech_mask) {
        throw std::invalid_argument("unexpected NeuTTS mask or grammar");
    }
    if (!speech_mask && !common_grammar_value(params.grammar).empty()) {
        for (const auto & b : params.logit_bias) {`],
    ],
  },
  // Keep the default sampler strict. The speech overload also requires the codec mask.
  {
    source: "vendor/llama.cpp/common/sampling.h",
    beforeSha256: "06271aea6aa855e3972eedf32f833a50ea94ef30f3627e57236a579ef39f82ec",
    afterSha256: "056c976b0d483f65a71c1ddf210c591a47ce7853de03f65b816902c6ac21e015",
    replacements: [
      [`struct common_sampler * common_sampler_init(
        const struct llama_model * model,
        struct common_params_sampling & params);`, `struct common_sampler * common_sampler_init(
        const struct llama_model * model,
        struct common_params_sampling & params);
struct common_sampler * common_sampler_init(
        const struct llama_model * model,
        struct common_params_sampling & params,
        int32_t neutts_min_frames);`],
    ],
  },
  // Redact grammar text and parser exceptions.
  {
    source: "vendor/llama.cpp/src/llama-grammar.cpp",
    beforeSha256: "b7eb1fb31daa6efb06535d49999f5bcf1543d85f7a982825bea3bf0fc0058bd7",
    afterSha256: "6166fd571dcfa9876ab01289fffc0b55b7fbb08b2af17969b049dfaf226a0e5a",
    replacements: [
      [`    } catch (const std::exception & err) {
        fprintf(stderr, "%s: error parsing grammar: %s\\n\\n%s\\n", __func__, err.what(), src);`, `    } catch (const std::exception &) {
        fprintf(stderr, "%s: grammar parsing failed\\n", __func__);`],
      ["            LLAMA_LOG_DEBUG(\"Grammar triggered on token %u (`%s`)\", token, piece.c_str());", "            LLAMA_LOG_DEBUG(\"Grammar triggered on token\");"],
      [`                    auto constrained_str = grammar.trigger_buffer.substr(start);
                    grammar.trigger_buffer.clear();
                    grammar.trigger_buffer_positions.clear();`, `                    grammar.trigger_buffer.clear();
                    grammar.trigger_buffer_positions.clear();`],
      ["                    LLAMA_LOG_DEBUG(\"Grammar triggered on regex: '%s'\\n\", constrained_str.c_str());", "                    LLAMA_LOG_DEBUG(\"Grammar triggered on regex\\n\");"],
      ["            LLAMA_LOG_DEBUG(\"Grammar still awaiting trigger after token %d (`%s`)\\n\", token, piece.c_str());", "            LLAMA_LOG_DEBUG(\"Grammar still awaiting trigger\\n\");"],
    ],
  },
  // Keep batch diagnostics free of input tokens.
  {
    source: "vendor/llama.cpp/src/llama-batch.cpp",
    beforeSha256: "199f823dcfc4f8270ccb4c185025c2447e0878f2e8b86039386284a7c3d42745",
    afterSha256: "352b06cefa6c0e1913872585420526c0ec4583acc9318186be7275138e3a464d",
    replacements: [
      [`                    LLAMA_LOG_DEBUG("%s:  %4d: id = %6d (%16s), pos = %4d, n_seq_id = %2d, seq_id = [%s], output = %d\\n",
                            __func__, i, ubatch.token[i], vocab->token_to_piece(ubatch.token[i]).c_str(),
                            ubatch.pos[i], ubatch.n_seq_id[i], ss.str().c_str(), ubatch.output[i]);`, `                    LLAMA_LOG_DEBUG("%s:  %4d: [token], pos = %4d, n_seq_id = %2d, seq_id = [%s], output = %d\\n",
                            __func__, i, ubatch.pos[i], ubatch.n_seq_id[i], ss.str().c_str(), ubatch.output[i]);`],
    ],
  },
  // Preserve the vendored headers but do not export colliding basenames through CocoaPods.
  {
    source: "llama-rn.podspec",
    beforeSha256: "98d569f1cf408c6f0c36ae3f827a0cdafd568925b5e78b09f4b749ef73c50cd6",
    afterSha256: "9cda22d9a3e833b367f75b24433328eb5e93891844f68f9468560d028da9b757",
    replacements: [
      [`    s.source_files = "ios/*.{h,m,mm}", "ios/rnllama/*.mm", "cpp/**/*.{h,cpp,hpp,c}",
      "#{llama_cpp}/include/*.h",
      "#{llama_cpp}/src/**/*.{h,cpp}",
      "#{llama_cpp}/ggml/include/*.h",
      "#{llama_cpp}/ggml/src/*.{h,c,cpp}",
      "#{llama_cpp}/ggml/src/ggml-cpu/**/*.{h,c,cpp}",
      "#{llama_cpp}/ggml/src/ggml-metal/*.{h,m,cpp,s}",
      "#{llama_cpp}/ggml/src/ggml-blas/*.{h,cpp}",
      "#{llama_cpp}/common/**/*.{h,cpp}",
      "#{llama_cpp}/tools/mtmd/**/*.{h,cpp}",
      "#{llama_cpp}/vendor/**/*.{h,hpp,c,cpp}",
      "#{codec_cpp}/{include,src,common}/**/*.{h,cpp}"
`, `    s.source_files = "ios/*.{h,m,mm}", "ios/rnllama/*.mm", "cpp/**/*.{cpp,c}",
      "#{llama_cpp}/src/**/*.cpp",
      "#{llama_cpp}/ggml/src/*.{c,cpp}",
      "#{llama_cpp}/ggml/src/ggml-cpu/**/*.{c,cpp}",
      "#{llama_cpp}/ggml/src/ggml-metal/*.{m,cpp,s}",
      "#{llama_cpp}/ggml/src/ggml-blas/*.cpp",
      "#{llama_cpp}/common/**/*.cpp",
      "#{llama_cpp}/tools/mtmd/**/*.cpp",
      "#{llama_cpp}/vendor/**/*.{c,cpp}",
      "#{codec_cpp}/{include,src,common}/**/*.cpp"
`],
      ["  s.preserve_paths = \"#{llama_cpp}/vendor/nlohmann/**/*.hpp\"", `  if ENV["RNLLAMA_BUILD_FROM_SOURCE"] == "1"
    s.preserve_paths = "cpp/**/*.{h,hpp,inl}", "vendor/**/*.{h,hpp,inl,inc,metal}"
  else
    s.preserve_paths = "#{llama_cpp}/vendor/nlohmann/**/*.hpp"
  end`],
    ],
  },
  // Source builds use the vendor include directory, without a flat CocoaPods header map.
  {
    source: "ios/RNLlama.h",
    beforeSha256: "b27a9064505ef0430467ca24c498d3860e708953cbcdfb5be63942b5d3da4e47",
    afterSha256: "39a191220066674cf992ef9034fec64267fdb0d8c9d76f6c586486f7bf30939c",
    replacements: [
      ['#import "json.hpp"', '#import "nlohmann/json.hpp"'],
    ],
  },
  // Resolve the Jinja value JSON header relative to its vendored directory.
  {
    source: "vendor/llama.cpp/common/jinja/value.cpp",
    beforeSha256: "17ea7aebe22326b787f68798afff6036fe578db2e0f6f00efd2d9a1b7b49029e",
    afterSha256: "ebe7a82d3dcba7837b03723129f73ddcf5a416a81593a6eb3b1bf3952435a6d7",
    replacements: [
      ["#include \"json.h\"", "#include \"../json.h\""],
    ],
  },
  // Resolve the Jinja capability JSON header relative to its vendored directory.
  {
    source: "vendor/llama.cpp/common/jinja/caps.cpp",
    beforeSha256: "e6925a05bd4c2c2df286a107e7bc9b96417e5f1c76b456ccb546d06426b5e4aa",
    afterSha256: "29fa4ac3f3f4bd53cd7e8e087193e904bc05ad5c77ab36605539a59c79f7288a",
    replacements: [
      ["#include \"json.h\"", "#include \"../json.h\""],
    ],
  },
  // Jinja uses the streaming UTF-8 helpers from common/unicode.h. Xcode can pick src/unicode.h.
  {
    source: "vendor/llama.cpp/common/jinja/string.cpp",
    beforeSha256: "49dbf835b4c1c12d2742771d98cd0979712a3f77ff80e128457bb36cac007328",
    afterSha256: "b53b0ee5b3900b1f59ef8f142e208e377b58f85b320580de02c894c913984028",
    replacements: [
      ['#include "unicode.h"', '#include "../unicode.h"'],
    ],
  },
  {
    source: "vendor/llama.cpp/common/jinja/lexer.cpp",
    beforeSha256: "9cb9d3fe394541a8fca6cd752cbb701dc21497a1b933e6e956d4271af0f73fe8",
    afterSha256: "626a01c969c4fe69b01b96526d8b862952dc499157b9ab5b79bbec9214b1f074",
    replacements: [
      ['#include "unicode.h"', '#include "../unicode.h"'],
    ],
  },
  // Xcode can map a bare common.h in the parser subdirectory to Reanimated.
  {
    source: "vendor/llama.cpp/common/parsers/parsers.h",
    beforeSha256: "1b02ba18ed625a19daffd44a677b6da099389447de8ec622a50151e8de68c270",
    afterSha256: "01cc9492c760c925feb882f719903b2d59512ec09c7dd26dd82ddbbb0f70b9b7",
    replacements: [
      ['#include "common.h"', '#include "../common.h"'],
      ['#include "json.h"', '#include "../json.h"'],
    ],
  },
  // Keep log.h local too. A case-insensitive header map can select Yoga's Log.h.
  {
    source: "vendor/llama.cpp/common/parsers/deepseek.cpp",
    beforeSha256: "6b643aafa8dfebec5a1125e0a1d58ba00e9415487e34f9567fa1588262e24844",
    afterSha256: "075c852ce5db15da1f8464ff1161a55072ae2d1cfd910d2288a3af79e8a82661",
    replacements: [
      ['#include "log.h"', '#include "../log.h"'],
    ],
  },
  {
    source: "vendor/llama.cpp/common/parsers/gemma4.cpp",
    beforeSha256: "97461510bd82f0d2792cf15b2978bd8f749ef418d14cbeed800af5d78aacce1a",
    afterSha256: "6377fb23029db8af1b3588b778e883385b58f127b880260c4e33e3c9d77e4c61",
    replacements: [
      ['#include "log.h"', '#include "../log.h"'],
    ],
  },
  {
    source: "vendor/llama.cpp/common/parsers/parsers.cpp",
    beforeSha256: "a51449b7f70d8b8010a1112afbd5668d9d73d9c83ebe6dd33c2667cf7793ca15",
    afterSha256: "0435c9276475a40ed56e7ae827ddbd6d0dc88a6f38d9432f0c82e00ce176b7cb",
    replacements: [
      ['#include "log.h"', '#include "../log.h"'],
    ],
  },
  {
    source: "vendor/llama.cpp/common/parsers/translate-gemma.cpp",
    beforeSha256: "9039df49aaf67dd641cfbe23226b10a502f3c048f74a8a8e933a5d3f21c6b565",
    afterSha256: "94472e139dbb3971ca1704e97e056d63837f5d6c3586c58f2fab20caa0594e30",
    replacements: [
      ['#include "log.h"', '#include "../log.h"'],
    ],
  },
  // Disambiguate vendored common headers in the source build without changing framework imports.
  {
    source: "cpp/jsi/JSINativeHeaders.h",
    beforeSha256: "100fe22ecc52e4979d370cfb62986a2fd2b0abe6b9b98cf594610b9dad94e053",
    afterSha256: "6cc77acf65ce6c2d1b05f34b2fdf11139e472160b4ca68a4b79d10253c5e9fec",
    replacements: [
      ["#include \"json.h\"", "#include \"common/json.h\""],
      ["#include \"common.h\"", "#include \"common/common.h\""],
    ],
  },
  // Keep stop visible to the worker and disambiguate the vendored chat common header.
  {
    source: "cpp/rn-completion.h",
    beforeSha256: "10ca75a5518eb47103b6de00bb6ab04e0f8c52bed5bb7cd637a790f938e37be9",
    afterSha256: "009fc18fe7d6b79a16a5b72e594b5c4c5ed37db3b3b4f3514e62a50157e731ee",
    replacements: [
      ["#include \"common.h\"", "#include \"common/common.h\""],
      ["    size_t n_sampled = 0;", `    llama_token speech_stop_token = LLAMA_TOKEN_NULL;
    size_t n_sampled = 0;`],
      ["#include <deque>", `#include <atomic>
#include <deque>`],
      ["    bool is_interrupted = false;", `    // Stop is issued on the JS thread while the native worker is running.
    std::atomic<bool> is_interrupted{false};`],
    ],
  },
  // Avoid the ggml-cpu common.h basename collision.
  {
    source: "cpp/rn-llama.h",
    beforeSha256: "7fb1790903c37f465cf0819679d63d0c3e89a4552b355caa001a1732ae99734d",
    afterSha256: "81201ea0909856082962bb21e71e82172943dc1bcaa983cb00f1b01647448629",
    replacements: [
      ["#include \"common.h\"", "#include \"common/common.h\""],
      ["    bool parallel_mode_enabled = false;", `    bool parallel_mode_enabled = false;

    // The active context already owns sequence 0. Only retain the verified
    // token prefix identifying that memory, never a file or a second KV copy.
    int32_t saved_session = 0;
    std::vector<llama_token> saved_tokens;

    void forget_session() {
        saved_session = 0;
        std::vector<llama_token>().swap(saved_tokens);
    }`],
    ],
  },
  // Allow the queue to propagate auxiliary errors.
  {
    source: "cpp/rn-slot-manager.h",
    beforeSha256: "a5c97f6dd495f4f4a4e5968a76a9813d800f498f44f8f83913459bf43eee6cb2",
    afterSha256: "70d591a0a3fbe8dc0d117e7ea3ead61c2c1ddb798273ed928780ab5f0b747287",
    replacements: [
      ["#include \"common.h\"", "#include \"common/common.h\""],
      [`        std::function<void(int32_t, const std::vector<float>&)> on_result,
        int32_t request_id = -1`, `        std::function<void(int32_t, const std::vector<float>&)> on_result,
        int32_t request_id = -1,
        std::function<void(llama_rn_slot*)> on_error = nullptr`],
      [`        std::function<void(int32_t, const std::vector<float>&)> on_results,
        int32_t request_id = -1`, `        std::function<void(int32_t, const std::vector<float>&)> on_results,
        int32_t request_id = -1,
        std::function<void(llama_rn_slot*)> on_error = nullptr`],
      ["    int32_t n_min_predict = -1;", `    int32_t n_min_predict = -1;
    int32_t memory_session = 0;`],
      [`        std::function<void(llama_rn_slot*)> on_complete,
        int32_t request_id = -1
`, `        std::function<void(llama_rn_slot*)> on_complete,
        int32_t request_id = -1,
        int32_t memory_session = 0
`],
    ],
  },
  // Use the chat common header for parallel slots.
  {
    source: "cpp/rn-slot.h",
    beforeSha256: "f40458299f30f4299251305f9a12117e74df5e720f921c0e4d282699fb9ddf95",
    afterSha256: "6a89fb5a63345bda9a614d8e51e64fea33dec2ab1b839b44325fcab392a8a368",
    replacements: [
      ["#include \"common.h\"", "#include \"common/common.h\""],
      ["    std::vector<llama_token> cache_tokens;", `    int32_t memory_session = 0;
    std::vector<llama_token> cache_tokens;`],
    ],
  },
  // Use the same vendored common headers for the decision engine.
  {
    source: "cpp/rn-decision.h",
    beforeSha256: "0ff337ce51756024425707252ee84e63cf0c95cf2bfc157a97dee00322173c75",
    afterSha256: "8e497db531088d8411972a88ce51b3e9742ba524ec09055d28c0cdb467671ceb",
    replacements: [
      ["#include \"common.h\"", "#include \"common/common.h\""],
      ["#include \"json.h\"", "#include \"common/json.h\""],
    ],
  },
  // Bound frames before export and decode, and free every codec buffer on errors. Stable codecs own the speaker and decoder.
  {
    source: "cpp/rn-tts.cpp",
    beforeSha256: "8b701063a0341702cfbb2b47ff4edf0bcbd07b91d832c5732b0417f3093cb377",
    afterSha256: "49f5887384334ed43df5302db90639cb23c1362401f372c125e059e6b94f2b87",
    replacements: [
      ["#include \"common.h\"", "#include \"common/common.h\""],
      ["void llama_rn_context_tts::collectGeneration() {", `// Limits match the longest admitted profile (16 s, up to 48 kHz).
static constexpr size_t RN_TTS_MAX_PCM_SAMPLES = 768000;
static constexpr size_t RN_TTS_MAX_AUDIO_ELEMENTS = 768000;

// The stable Qwen3 codec appends the stop row before reporting EOS. The
// model's frame counter excludes it. Never strip a row from caller input.
static void rn_tts_trim_qwen_end_frame(codec_audio_lm * alm, codec_audio_lm_generation & gen,
                                       int completed_frames, const std::string & reason) {
    if (gen.kind == CODEC_AUDIO_LM_DATA_CODES && gen.codes && gen.width == 16 &&
        gen.n_frames > 0 && gen.n_frames <= 201 && completed_frames == gen.n_frames - 1 &&
        reason == "eos_code_c0" && meta_string(alm, "general.architecture") == "qwen3_tts_tokenizer" &&
        meta_string(alm, "codec.lm.eos_code_c0") == "2150" &&
        gen.codes[(size_t) (gen.n_frames - 1) * 16] == 2150) {
        --gen.n_frames;
    }
}

static size_t rn_tts_check_generation(codec_audio_lm * alm, const codec_audio_lm_generation & gen) {
    const std::string arch = meta_string(alm, "general.architecture");
    int max_frames = 0, width = 0, code_limit = 0;
    if (arch == "dac") {
        max_frames = 1200; width = 2; code_limit = 1024;
    } else if (arch == "wavtokenizer_large" || arch == "wavtokenizer-large") {
        max_frames = 1200; width = 1; code_limit = 4096;
    } else if (arch == "neucodec" || arch == "distill_neucodec") {
        max_frames = 800; width = 1; code_limit = 65536;
    } else if (arch == "qwen3_tts_tokenizer" || arch == "qwen3-tts-tokenizer" || arch == "qwen3") {
        max_frames = 200; width = 16; code_limit = 2048;
    } else if (arch == "bluemagpie_audiovae" || arch == "bluemagpie-audiovae") {
        max_frames = 400; width = 64;
    } else if (arch == "chatterbox_s3g" || arch == "chatterbox-s3g" || arch == "s3g") {
        max_frames = 400; width = 1; code_limit = 6561;
    }
    if (gen.n_frames <= 0 || gen.n_frames > max_frames || gen.width != width ||
        (size_t) gen.n_frames > RN_TTS_MAX_AUDIO_ELEMENTS / (size_t) width) {
        throw std::runtime_error("audio_decoder_frame_limit");
    }
    const size_t count = (size_t) gen.n_frames * (size_t) width;
    if (code_limit > 0) {
        if (gen.kind != CODEC_AUDIO_LM_DATA_CODES || !gen.codes) throw std::runtime_error("audio_decoder_codes_invalid");
        for (size_t i = 0; i < count; ++i) {
            if (gen.codes[i] < 0 || gen.codes[i] >= code_limit) throw std::runtime_error("audio_decoder_code_limit");
        }
    } else {
        if (gen.kind != CODEC_AUDIO_LM_DATA_LATENTS || !gen.latents) throw std::runtime_error("audio_decoder_latents_invalid");
        for (size_t i = 0; i < count; ++i) {
            if (!std::isfinite(gen.latents[i])) throw std::runtime_error("audio_decoder_nonfinite");
        }
    }
    return count;
}

void llama_rn_context_tts::collectGeneration() {`],
      ["    const size_t n = (size_t) gen.n_frames * (size_t) gen.width;", `    rn_tts_trim_qwen_end_frame(alm, gen, n_frames, stop_reason);
    const size_t n = rn_tts_check_generation(alm, gen);`],
      [`    codec_pcm_buffer buf{};
    if (!codec_audio_lm_decode_generation(alm, &gen, gen_voice.get(), &buf)) throw std::runtime_error(alm_error(alm, what));
    const int32_t n_ch = std::max(1, buf.n_channels);
    std::vector<float> pcm((size_t) buf.n_samples);
    for (int32_t i = 0; i < buf.n_samples; ++i) {
        float acc = 0.0f;
        for (int32_t ch = 0; ch < n_ch; ++ch) acc += buf.data[(size_t) i * n_ch + ch];
        pcm[(size_t) i] = acc / (float) n_ch;
    }
    codec_pcm_buffer_free(&buf);
`, `    rn_tts_check_generation(alm, gen);
    codec_pcm_buffer buf{};
    struct pcm_guard {
        codec_pcm_buffer * value;
        ~pcm_guard() { codec_pcm_buffer_free(value); }
    } guard{&buf};
    if (!codec_audio_lm_decode_generation(alm, &gen, gen_voice.get(), &buf)) throw std::runtime_error("audio_decoder_failed");
    const int rate = getAudioSampleRate();
    if (rate <= 0 || rate > 48000 || buf.sample_rate != rate || !buf.data || buf.n_channels != 1 ||
        buf.n_samples <= 0 || buf.n_samples > rate * 16 || (size_t) buf.n_samples > RN_TTS_MAX_PCM_SAMPLES) {
        throw std::runtime_error("audio_decoder_pcm_limit");
    }
    for (int32_t i = 0; i < buf.n_samples; ++i) {
        if (!std::isfinite(buf.data[i])) throw std::runtime_error("audio_decoder_nonfinite");
    }
    std::vector<float> pcm(buf.data, buf.data + buf.n_samples);
`],
      ["    if (latents.empty()) throw std::runtime_error(\"decodeAudio", `    if (latents.size() > RN_TTS_MAX_AUDIO_ELEMENTS) throw std::runtime_error("audio_decoder_size_limit");
    if (latents.empty()) throw std::runtime_error("decodeAudio`],
      ["    if (tokens.empty()) throw std::runtime_error(\"decodeAudio", `    if (tokens.size() > RN_TTS_MAX_AUDIO_ELEMENTS) throw std::runtime_error("audio_decoder_size_limit");
    if (tokens.empty()) throw std::runtime_error("decodeAudio`],
    ],
  },
  // Keep model paths and user-controlled errors out of model initialization logs.
  {
    source: "cpp/rn-llama.cpp",
    beforeSha256: "d94f2556167abc57c640a74a9446ca386c62cba52f87712581a03865bcd4582a",
    afterSha256: "cb27255f63503d74b0839ea4e79b8d1db2b783b55951f38b517800fdcce2205b",
    replacements: [
      ["            LOG_ERROR(\"unable to load model: %s\", params_.model.path.c_str());", "            LOG_ERROR(\"unable to load model\");"],
      ["            LOG_ERROR(\"unable to initialize context for model: %s\", params_.model.path.c_str());", "            LOG_ERROR(\"unable to initialize context for model\");"],
      ["LOG_INFO(\"Loading draft model: %s\", params_dft.model.path.c_str());", "LOG_INFO(\"Loading draft model\");"],
      ["LOG_ERROR(\"unable to load draft model: %s\", params_dft.model.path.c_str());", "LOG_ERROR(\"unable to load draft model\");"],
      ["LOG_ERROR(\"failed to init decision model: %s\", e.what());", "LOG_ERROR(\"failed to init decision model\");"],
      ["LOG_ERROR(\"[DEBUG] Failed to initialize multimodal: %s\", e.what());", "LOG_ERROR(\"Failed to initialize multimodal\");"],
      ["LOG_ERROR(\"initVocoder: %s\", e.what());", "LOG_ERROR(\"Failed to initialize vocoder\");"],
      ["LOG_WARNING(\"Failed to replace state metadata: %s\", meta_path.c_str());", "LOG_WARNING(\"Failed to replace state metadata\");"],
      [`void write_state_meta(const std::string &state_path, const std::vector<std::string> &bitmap_hashes) {
    const std::string meta_path = state_meta_path(state_path);
    if (bitmap_hashes.empty()) {
        std::remove(meta_path.c_str());
        return;
    }
    // Write-through-temp + rename so an interrupted write can never leave a
    // stale sidecar describing a different state file
    const std::string tmp_path = meta_path + ".tmp";
    {
        std::ofstream out(tmp_path, std::ios::trunc);
        if (!out.is_open()) {
            LOG_WARNING("Failed to write state metadata: %s", tmp_path.c_str());
            std::remove(meta_path.c_str()); // fail closed: no metadata beats wrong metadata
            return;
        }
        out << "rnllama-state-meta v1\\n" << bitmap_hashes.size() << "\\n";
        for (const auto &hash : bitmap_hashes) {
            out << hash << "\\n";
        }
        out.flush();
        if (!out.good()) {
            LOG_WARNING("Failed to write state metadata: %s", tmp_path.c_str());
            out.close();
            std::remove(tmp_path.c_str());
            std::remove(meta_path.c_str());
            return;
        }
    }
    if (std::rename(tmp_path.c_str(), meta_path.c_str()) != 0) {
        LOG_WARNING("Failed to replace state metadata");
        std::remove(tmp_path.c_str());
        std::remove(meta_path.c_str());
    }
}

`, `void write_state_meta(const std::string &state_path, const std::vector<std::string> &bitmap_hashes) {
    const std::string meta_path = state_meta_path(state_path);
    if (bitmap_hashes.empty()) {
        std::remove(meta_path.c_str());
        return;
    }
    // Write-through-temp + rename so an interrupted write can never leave a
    // stale sidecar describing a different state file
    const std::string tmp_path = meta_path + ".tmp";
    {
        std::ofstream out(tmp_path, std::ios::trunc);
        if (!out.is_open()) {
            LOG_WARNING("Failed to write state metadata");
            std::remove(meta_path.c_str()); // fail closed: no metadata beats wrong metadata
            return;
        }
        out << "rnllama-state-meta v1\\n" << bitmap_hashes.size() << "\\n";
        for (const auto &hash : bitmap_hashes) {
            out << hash << "\\n";
        }
        out.flush();
        if (!out.good()) {
            LOG_WARNING("Failed to write state metadata");
            out.close();
            std::remove(tmp_path.c_str());
            std::remove(meta_path.c_str());
            return;
        }
    }
    if (std::rename(tmp_path.c_str(), meta_path.c_str()) != 0) {
        LOG_WARNING("Failed to replace state metadata");
        std::remove(tmp_path.c_str());
        std::remove(meta_path.c_str());
    }
}

`],
      ["void llama_rn_context::clearCache(bool clear_data) {", `void llama_rn_context::clearCache(bool clear_data) {
    forget_session();`],
    ],
  },
  // Remove text from the multimodal trace.
  {
    source: "vendor/llama.cpp/tools/mtmd/mtmd.cpp",
    beforeSha256: "1fcef1508e42f75365976b1967de415ca1e9d6fc093daab868879390b2af82bc",
    afterSha256: "cf2a1aad6376f246e3bd0f4c25911549525bc001023bc149602535b3126fd39b",
    replacements: [
      ["                            LOG_DBG(\"%s: lazy callback returned text: %s\\n\", __func__, out_str);", "                            LOG_DBG(\"%s: lazy callback returned text\\n\", __func__);"],
      ["        LOG_DBG(\"%s: %s\\n\", __func__, txt.c_str());", "        LOG_DBG(\"%s: added text chunk\\n\", __func__);"],
      [`        return new mtmd_context(mmproj_fname, text_model, ctx_params);
    } catch (const std::exception & e) {
        LOG_ERR("%s: error: %s\\n", __func__, e.what());`, `        return new mtmd_context(mmproj_fname, text_model, ctx_params);
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      ["            LOG_ERR(\"%s: error: voice \\\"%s\\\" holds no embeddings\\n\", __func__, bitmap.id.c_str());", "            LOG_ERR(\"%s: multimodal operation failed\\n\", __func__);"],
      [`        mtmd_tokenizer tokenizer(ctx, text, bitmaps, n_bitmaps);
        return tokenizer.tokenize(output);
    } catch (const std::exception & e) {
        LOG_ERR("%s: error: %s\\n", __func__, e.what());`, `        mtmd_tokenizer tokenizer(ctx, text, bitmaps, n_bitmaps);
        return tokenizer.tokenize(output);
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        mtmd_tokenizer tokenizer(ctx, parts, n_parts, add_special);
        return tokenizer.tokenize(output);
    } catch (const std::exception & e) {
        LOG_ERR("%s: error: %s\\n", __func__, e.what());`, `        mtmd_tokenizer tokenizer(ctx, parts, n_parts, add_special);
        return tokenizer.tokenize(output);
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        return mtmd_encode_chunk_impl(ctx, chunk, ctx->out_embd);
    } catch (const std::exception & e) {
        LOG_ERR("%s: error: %s\\n", __func__, e.what());`, `        return mtmd_encode_chunk_impl(ctx, chunk, ctx->out_embd);
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        return mtmd_encode_impl(ctx, image_tokens, ctx->out_embd);
    } catch (const std::exception & e) {
        LOG_ERR("%s: error: %s\\n", __func__, e.what());`, `        return mtmd_encode_impl(ctx, image_tokens, ctx->out_embd);
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        return mtmd_gen_audio_process_impl(ctx, state, inp, out);
    } catch (const std::exception & e) {
        LOG_ERR("%s: error: %s\\n", __func__, e.what());`, `        return mtmd_gen_audio_process_impl(ctx, state, inp, out);
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        return mtmd_batch_encode_impl(batch);
    } catch (const std::exception & e) {
        LOG_ERR("%s: error: %s\\n", __func__, e.what());`, `        return mtmd_batch_encode_impl(batch);
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        return 0;
    } catch (const std::exception & e) {
        LOG_ERR("%s: %s\\n", __func__, e.what());`, `        return 0;
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        return chunk.release();
    } catch (const std::exception & e) {
        LOG_ERR("%s: %s\\n", __func__, e.what());`, `        return chunk.release();
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        return cap;
    } catch (const std::exception & e) {
        LOG_ERR("%s: failed to get capabilities from file '%s': %s\\n", __func__, fname, e.what());`, `        return cap;
    } catch (const std::exception & e) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`        mtmd_log_set(saved_log_callback, saved_log_user_data); // restore log callback
        LOG_ERR("%s: error: %s\\n", __func__, e.what());`, `        mtmd_log_set(saved_log_callback, saved_log_user_data); // restore log callback
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
      [`    if (n <= 0) {
        LOG_ERR("%s: cannot tokenize the audio marker %s\\n", __func__, text.c_str());`, `    if (n <= 0) {
        LOG_ERR("%s: multimodal operation failed\\n", __func__);`],
    ],
  },
  // Avoid single-core inheritance by the Android MTMD pool and redact attachment prompts.
  {
    source: "cpp/rn-mtmd.hpp",
    beforeSha256: "275758d15dd9ee57717f204ac8482e6fe0608d86dfc09adfa3a6e881640e3424",
    afterSha256: "bed90df8e38f412325286776c0d4107fe8821cd25a8a44acb3c8dbb7abd8df2a",
    replacements: [
      [`#include <functional>`, `#include <functional>
#if defined(__ANDROID__)
#include <sched.h>
#endif`],
      [`// MTMD context structure`, `#if defined(__ANDROID__)
// ggml pins its caller to one core in strict mode. The persistent MTMD
// pool inherits that mask when mtmd_init_from_file creates its workers.
// Use only the context's selected cores and leave text decoding pinned.
class mtmd_pool_affinity_scope {
    cpu_set_t saved {};
    bool restore = false;
public:
    explicit mtmd_pool_affinity_scope(const common_cpu_params & cpu) {
        if (!cpu.strict_cpu || !cpu.mask_valid || cpu.n_threads < 2) return;
        cpu_set_t requested;
        CPU_ZERO(&requested);
        for (int i = 0; i < GGML_MAX_N_THREADS && i < CPU_SETSIZE; ++i) {
            if (cpu.cpumask[i]) CPU_SET(i, &requested);
        }
        if (CPU_COUNT(&requested) < 2 || sched_getaffinity(0, sizeof(saved), &saved) != 0
            || CPU_COUNT(&saved) != 1) return;
        restore = sched_setaffinity(0, sizeof(requested), &requested) == 0;
    }
    ~mtmd_pool_affinity_scope() {
        if (restore) sched_setaffinity(0, sizeof(saved), &saved);
    }
    mtmd_pool_affinity_scope(const mtmd_pool_affinity_scope &) = delete;
    mtmd_pool_affinity_scope & operator=(const mtmd_pool_affinity_scope &) = delete;
};
#endif

// MTMD context structure`],
      [`    auto mtmd_ctx = mtmd_init_from_file(mmproj_path.c_str(), model, mtmd_params);`, `    mtmd_context * mtmd_ctx = nullptr;
    {
#if defined(__ANDROID__)
        mtmd_pool_affinity_scope pool_affinity(params.cpuparams);
#endif
        mtmd_ctx = mtmd_init_from_file(mmproj_path.c_str(), model, mtmd_params);
    }`],
      ["    LOG_INFO(\"[DEBUG] Processing message with role=user, content=%s\", full_prompt.c_str());", "    LOG_INFO(\"[DEBUG] Processing message with role=user\");"],
      ["    LOG_INFO(\"[DEBUG] Processing %zu media with prompt: %s\", media_paths.size(), prompt.c_str());", "    LOG_INFO(\"[DEBUG] Processing %zu media\", media_paths.size());"],
      [`        LOG_INFO("[DEBUG] Loading media: %s",
                 media_path.substr(0, 50).c_str()); // Only log part of path for base64`, "        LOG_INFO(\"[DEBUG] Loading media\");"],
      [`                throw std::runtime_error("Failed to load base64 media");
            }

            // Calculate bitmap hash (for KV caching)
            std::string hash = bmp.data() != nullptr ? fnv_hash(bmp.data(), bmp.n_bytes()) : "";
            if (hash.empty()) {
                const char * bitmap_id = mtmd_bitmap_get_id(bmp.ptr.get());
                hash = bitmap_id != nullptr ? bitmap_id : "";
            }
            bmp.set_id(hash.c_str());
            LOG_INFO("[DEBUG] Bitmap hash: %s", hash.c_str());`, `                throw std::runtime_error("Failed to load base64 media");
            }

            // Calculate bitmap hash (for KV caching)
            std::string hash = bmp.data() != nullptr ? fnv_hash(bmp.data(), bmp.n_bytes()) : "";
            if (hash.empty()) {
                const char * bitmap_id = mtmd_bitmap_get_id(bmp.ptr.get());
                hash = bitmap_id != nullptr ? bitmap_id : "";
            }
            bmp.set_id(hash.c_str());
            LOG_INFO("[DEBUG] Prepared bitmap");`],
      [`                throw std::runtime_error("Failed to load media");
            }

            // Calculate bitmap hash (for KV caching)
            std::string hash = bmp.data() != nullptr ? fnv_hash(bmp.data(), bmp.n_bytes()) : "";
            if (hash.empty()) {
                const char * bitmap_id = mtmd_bitmap_get_id(bmp.ptr.get());
                hash = bitmap_id != nullptr ? bitmap_id : "";
            }
            bmp.set_id(hash.c_str());
            LOG_INFO("[DEBUG] Bitmap hash: %s", hash.c_str());`, `                throw std::runtime_error("Failed to load media");
            }

            // Calculate bitmap hash (for KV caching)
            std::string hash = bmp.data() != nullptr ? fnv_hash(bmp.data(), bmp.n_bytes()) : "";
            if (hash.empty()) {
                const char * bitmap_id = mtmd_bitmap_get_id(bmp.ptr.get());
                hash = bitmap_id != nullptr ? bitmap_id : "";
            }
            bmp.set_id(hash.c_str());
            LOG_INFO("[DEBUG] Prepared bitmap");`],
      ["LOG_ERROR(\"[DEBUG] HTTP/HTTPS URLs are not supported yet: %s\", media_path.c_str());", "LOG_ERROR(\"Remote media is unsupported\");"],
      ["LOG_INFO(\"[DEBUG] Initializing multimodal with mmproj path: %s\", mmproj_path.c_str());", "LOG_INFO(\"Initializing multimodal context\");"],
      ["LOG_ERROR(\"[DEBUG] Failed to initialize multimodal context with mmproj: %s\", mmproj_path.c_str());", "LOG_ERROR(\"Failed to initialize multimodal context\");"],
      ["LOG_INFO(\"Multimodal context initialized successfully with mmproj: %s\", mmproj_path.c_str());", "LOG_INFO(\"Multimodal context initialized\");"],
    ],
  },
  // Route worker failures, clean up interruptions and wait for actual slot reset before reporting idle.
  {
    source: "cpp/rn-slot-manager.cpp",
    beforeSha256: "8338d4e941fb39e785ee857f73ed04eca56ffec10eb8b5923a77c985c00eaf1f",
    afterSha256: "ab81ef4e7b4080bded28769016ff0c0859083aefbb1423ef5abc9020f1a4a0af",
    replacements: [
      [`    std::function<void(int32_t, const std::vector<float>&)> on_result,
    int32_t request_id
`, `    std::function<void(int32_t, const std::vector<float>&)> on_result,
    int32_t request_id,
    std::function<void(llama_rn_slot*)> on_error
`],
      [`    std::function<void(int32_t, const std::vector<float>&)> on_results,
    int32_t request_id
`, `    std::function<void(int32_t, const std::vector<float>&)> on_results,
    int32_t request_id,
    std::function<void(llama_rn_slot*)> on_error
`],
      ["    request.on_embedding = on_result;", `    request.on_embedding = on_result;
    request.on_complete = on_error;`],
      ["    request.on_rerank = on_results;", `    request.on_rerank = on_results;
    request.on_complete = on_error;`],
      ["        slot->on_complete_callback = nullptr;", `        // Every accepted kind has a terminal failure callback.
        slot->on_complete_callback = request.on_complete;`],
      [`        switch (request.task_type) {
            case SLOT_TASK_TYPE_COMPLETION:`, `        try {
        switch (request.task_type) {
            case SLOT_TASK_TYPE_COMPLETION:`],
      ["                slot->ctx_sampling = common_sampler_init(parent_ctx->model, slot->params->sampling);", `                slot->ctx_sampling = common_sampler_init(parent_ctx->model, slot->params->sampling);
                if (slot->ctx_sampling == nullptr) {
                    throw std::runtime_error("parallel_sampler_initialization_failed");
                }`],
      [`        // Track active request
`, `        } catch (...) {
            // Reject only the failed admission-to-slot transition. Other slots
            // retain their samplers, sequences and callbacks. Never expose inputs.
            slot->incomplete = true;
            slot->error_message = "parallel_slot_initialization_failed";
            complete_slot(*slot);
            release_slot(slot);
            queue_requests.pop_front();
            continue;
        }

        // Track active request
`],
      [`                if (slot.state == SLOT_STATE_PROCESSING_PROMPT || slot.state == SLOT_STATE_GENERATING) {
                    slot.incomplete = true;
                    complete_slot(slot);`, `                if (slot.state == SLOT_STATE_PROCESSING_PROMPT || slot.state == SLOT_STATE_GENERATING) {
                    slot.incomplete = true;
                    slot.error_message = "parallel_batch_decode_failed";
                    complete_slot(slot);`],
      [`    LOG_INFO("Queuing request %d with %zu prompt tokens (load_state=%s, save_state=%s, save_prompt_state=%s, load_size=%d, save_size=%d)",
             request_id, prompt.size(),
             load_state_path.empty() ? "no" : load_state_path.c_str(),
             save_state_path.empty() ? "no" : save_state_path.c_str(),
             save_prompt_state_path.empty() ? "no" : save_prompt_state_path.c_str(),
             load_state_size,
             save_state_size);`, "    LOG_INFO(\"Parallel request event category 1\");"],
      ["        LOG_ERROR(\"Failed to tokenize rerank inputs: %s\", e.what());", "        LOG_INFO(\"Parallel request event category 2\");"],
      ["                    LOG_ERROR(\"Failed to process media for slot %d: %s\", slot.id, e.what());", "                    LOG_INFO(\"Parallel request event category 3\");"],
      ["                                    LOG_INFO(\"Slot %d: Stopped on word '%s'\", slot.id, word.c_str());", "                                    LOG_INFO(\"Parallel request event category 4\");"],
      ["                        LOG_ERROR(\"Slot %d: speculative decoding failed: %s\", slot.id, e.what());", "                        LOG_INFO(\"Parallel request event category 5\");"],
      ["                            LOG_INFO(\"Slot %d: Stopped on word '%s'\", slot.id, word.c_str());", "                            LOG_INFO(\"Parallel request event category 6\");"],
      [`                LOG_VERBOSE("Slot %d: Generated token %d ('%s'), n_past=%d, n_decoded=%d",
                           slot.id, new_token_id, token_text.c_str(), slot.n_past, slot.n_decoded);`, "                LOG_INFO(\"Parallel request event category 7\");"],
      [`                    LOG_INFO("Embedding data: 0: %f 1: %f 2: %f 3: %f",
                             embedding[0], embedding[1], embedding[2], embedding[3]);`, "                    LOG_INFO(\"Parallel request event category 8\");"],
      [`                    LOG_INFO("Normalized embedding data: 0: %f 1: %f 2: %f 3: %f",
                             normalized[0], normalized[1], normalized[2], normalized[3]);`, "                    LOG_INFO(\"Parallel request event category 9\");"],
      ["                LOG_INFO(\"Rerank data: 0: %f\", score);", "                LOG_INFO(\"Parallel request event category 10\");"],
      ["slot->error_message = \"Failed to load state from: \" + slot->load_state_path;", "slot->error_message = \"parallel_state_load_failed\";"],
      ["slot.error_message = e.what();", "slot.error_message = \"parallel_speculative_failed\";"],
      [`        if (slot.state != SLOT_STATE_IDLE && slot.state != SLOT_STATE_DONE) {
            status.active_slots++;`, `        // DONE still owns native state until release_slot resets it.
        if (slot.state != SLOT_STATE_IDLE) {
            status.active_slots++;`],
      [`        if (slot.state != SLOT_STATE_IDLE && slot.state != SLOT_STATE_DONE) {
            return true;`, `        // Terminal callback delivery is not the slot-release receipt.
        if (slot.state != SLOT_STATE_IDLE) {
            return true;`],
      [`    std::function<void(llama_rn_slot*)> on_complete,
    int32_t request_id
`, `    std::function<void(llama_rn_slot*)> on_complete,
    int32_t request_id,
    int32_t memory_session
`],
      ["    request.task_type = SLOT_TASK_TYPE_COMPLETION;", `    request.task_type = SLOT_TASK_TYPE_COMPLETION;
    request.memory_session = memory_session;`],
      ["        slot->task_type = request.task_type;", `        slot->task_type = request.task_type;
        // Only one admitted, text-only attention slot can own this context.
        // Consume the marker before sampling so failure cannot resurrect it.
        slot->memory_session = 0;
        if (request.memory_session > 0 && n_parallel == 1 && slot->id == 0 &&
            slot->task_type == SLOT_TASK_TYPE_COMPLETION && !request.prompt_tokens.empty() &&
            request.media_paths.empty() && request.load_state_path.empty() &&
            request.save_state_path.empty() && request.save_prompt_state_path.empty() &&
            parent_ctx->model && !llama_model_is_recurrent(parent_ctx->model) &&
            !llama_model_is_hybrid(parent_ctx->model) && !llama_model_has_encoder(parent_ctx->model)) {
            slot->memory_session = request.memory_session;
            slot->cache_tokens.clear();
            if (parent_ctx->saved_session == slot->memory_session) {
                slot->cache_tokens = std::move(parent_ctx->saved_tokens);
            }
        }
        parent_ctx->forget_session();`],
      ["    slot.generated_text += slot.utf8_gate.finish();", `    // Only decoded, contiguous tokens are reusable. A final sampled token
    // can be in cache_tokens before its KV has been evaluated.
    if (slot.memory_session > 0 && !slot.incomplete && !slot.is_interrupted &&
        !slot.context_full && !slot.truncated && slot.error_message.empty() &&
        !slot.should_use_mtp() && slot.n_past > 0 && slot.n_past <= 65536 &&
        slot.cache_tokens.size() >= (size_t) slot.n_past && slot.cache_tokens.capacity() <= 65536 &&
        (slot.stopped_eos || slot.stopped_word || slot.stopped_limit)) {
        auto * kv = llama_get_memory(parent_ctx->ctx);
        if (kv && llama_memory_seq_pos_min(kv, 0) == 0 && llama_memory_seq_pos_max(kv, 0) == slot.n_past - 1) {
            slot.cache_tokens.resize((size_t) slot.n_past);
            parent_ctx->saved_tokens = std::move(slot.cache_tokens);
            parent_ctx->saved_session = slot.memory_session;
        }
    }
    slot.generated_text += slot.utf8_gate.finish();`],
      ["LOG_VERBOSE(\"Slot %d: Added generated token %d at pos %d\", slot.id, token, slot.n_past - 1);", "LOG_VERBOSE(\"Slot %d: Evaluated one token\", slot.id);"],
      [`        } catch (const std::exception & e) {
            LOG_ERROR("Slot %d: decision failed: %s", slot->id, e.what());
            result = common_json{{"error", e.what()}};`, `        } catch (const std::exception &) {
            LOG_ERROR("Slot %d: decision failed", slot->id);
            result = common_json{{"error", "parallel_decision_failed"}};`],
      [`                } catch (const std::exception & e) {
                    // Fail this request, not the processing thread
                    LOG_ERROR("Failed to initialize sampling for slot %d, request %d: %s",
                              slot->id, request.request_id, e.what());`, `                } catch (const std::exception &) {
                    LOG_ERROR("Failed to initialize sampling for slot %d", slot->id);`],
      ["slot->error_message = std::string(\"Failed to initialize sampling: \") + e.what();", "slot->error_message = \"parallel_sampler_initialization_failed\";"],
    ],
  },
  // Reject failed requests even before admission returns. Stable embeddings arrive in a Float32Array.
  {
    source: "src/index.ts",
    beforeSha256: "f9f44d1018566adcb8355936bc61c6c7d696d199d68cc42a52d6c1d921362896",
    afterSha256: "4acdd8b27f4a818bce4449d247f6e5da22aa74f87369a8272391765f25320d4c",
    replacements: [
      [`          let resolveResult: (value: NativeEmbeddingResult) => void
          const resultPromise = new Promise<NativeEmbeddingResult>((res) => {
            resolveResult = res
          })`, `          let resolveResult: (value: NativeEmbeddingResult) => void
          let rejectResult: (reason: Error) => void
          const resultPromise = new Promise<NativeEmbeddingResult>((res, rej) => {
            resolveResult = res
            rejectResult = rej
          })
          // Native completion can precede admission delivery. Observe early rejection.
          void resultPromise.catch(() => {})`],
      [`          let resolveResult: (value: RerankResult[]) => void
          const resultPromise = new Promise<RerankResult[]>((res) => {
            resolveResult = res
          })`, `          let resolveResult: (value: RerankResult[]) => void
          let rejectResult: (reason: Error) => void
          const resultPromise = new Promise<RerankResult[]>((res, rej) => {
            resolveResult = res
            rejectResult = rej
          })
          // Native completion can precede admission delivery. Observe early rejection.
          void resultPromise.catch(() => {})`],
      ["            (embedding) => {", `            (embedding) => {
              if (!(embedding instanceof Float32Array) && !Array.isArray(embedding)) {
                rejectResult(new Error(embedding.error))
                return
              }`],
      ["            (results) => {", `            (results) => {
              if (!Array.isArray(results)) {
                rejectResult(new Error(results.error))
                return
              }`],
      ["          const { requestId } = await llamaQueueCompletion(", `          // Native completion can precede admission delivery. Observe early rejection.
          void resultPromise.catch(() => {})
          const { requestId } = await llamaQueueCompletion(`],
    ],
  },
  // Reject failed requests even before admission returns. Stable embeddings arrive in a Float32Array.
  {
    source: "lib/commonjs/index.js",
    beforeSha256: "8aa2decdced8043aade790394962fba105507fa1f0ab2d6b91acad0fe7d05dde",
    afterSha256: "619165ac3f3ef5c139edc5f7154db429883bfd3bcac43501b76fad55eb055baf",
    replacements: [
      [`        let resolveResult;
        const resultPromise = new Promise(res => {
          resolveResult = res;
        });
        const {
          requestId
        } = await llamaQueueEmbedding(this.id, text, params || {}, embedding => {`, `        let resolveResult;
        let rejectResult;
        const resultPromise = new Promise((res, rej) => {
          resolveResult = res;
          rejectResult = rej;
        });
        void resultPromise.catch(() => {});
        const {
          requestId
        } = await llamaQueueEmbedding(this.id, text, params || {}, embedding => {
          if (!(embedding instanceof Float32Array) && !Array.isArray(embedding)) {
            rejectResult(new Error(embedding.error));
            return;
          }`],
      [`        let resolveResult;
        const resultPromise = new Promise(res => {
          resolveResult = res;
        });
        const {
          requestId
        } = await llamaQueueRerank(this.id, query, documents, params || {}, results => {`, `        let resolveResult;
        let rejectResult;
        const resultPromise = new Promise((res, rej) => {
          resolveResult = res;
          rejectResult = rej;
        });
        void resultPromise.catch(() => {});
        const {
          requestId
        } = await llamaQueueRerank(this.id, query, documents, params || {}, results => {
          if (!Array.isArray(results)) {
            rejectResult(new Error(results.error));
            return;
          }`],
      [`            rejectResult = rej;
          });`, `            rejectResult = rej;
          });
          void resultPromise.catch(() => {});`],
    ],
  },
  // Reject failed requests even before admission returns. Stable embeddings arrive in a Float32Array.
  {
    source: "lib/module/index.js",
    beforeSha256: "fa9616a17d0b83c06bede6c63ca124f777f878bb9bae6ddfa01bac6980af92cb",
    afterSha256: "5f653c8fca4a0f6bc96ecbe932a3993d74f363d16246f287bebec4249ba0ef2f",
    replacements: [
      [`        let resolveResult;
        const resultPromise = new Promise(res => {
          resolveResult = res;
        });
        const {
          requestId
        } = await llamaQueueEmbedding(this.id, text, params || {}, embedding => {`, `        let resolveResult;
        let rejectResult;
        const resultPromise = new Promise((res, rej) => {
          resolveResult = res;
          rejectResult = rej;
        });
        void resultPromise.catch(() => {});
        const {
          requestId
        } = await llamaQueueEmbedding(this.id, text, params || {}, embedding => {
          if (!(embedding instanceof Float32Array) && !Array.isArray(embedding)) {
            rejectResult(new Error(embedding.error));
            return;
          }`],
      [`        let resolveResult;
        const resultPromise = new Promise(res => {
          resolveResult = res;
        });
        const {
          requestId
        } = await llamaQueueRerank(this.id, query, documents, params || {}, results => {`, `        let resolveResult;
        let rejectResult;
        const resultPromise = new Promise((res, rej) => {
          resolveResult = res;
          rejectResult = rej;
        });
        void resultPromise.catch(() => {});
        const {
          requestId
        } = await llamaQueueRerank(this.id, query, documents, params || {}, results => {
          if (!Array.isArray(results)) {
            rejectResult(new Error(results.error));
            return;
          }`],
      [`            rejectResult = rej;
          });`, `            rejectResult = rej;
          });
          void resultPromise.catch(() => {});`],
    ],
  },
  // Represent errors delivered to queued embedding and rerank callbacks.
  {
    source: "src/jsi.ts",
    beforeSha256: "28d9776178bbd456eced542f6069f532e24de0091ff80b29630211911fe7b820",
    afterSha256: "491dc51e2054eaaa43915b0ac61210e69ecb18e731ab54dad2c243a5a78585e6",
    replacements: [
      ["onResult: (result: Float32Array) => void", "onResult: (result: Float32Array | { error: string }) => void"],
      ["onResult: (result: NativeRerankResult[]) => void", "onResult: (result: NativeRerankResult[] | { error: string }) => void"],
    ],
  },
  // Represent errors delivered to queued embedding and rerank callbacks.
  {
    source: "lib/typescript/jsi.d.ts",
    beforeSha256: "ef2114b3fdd48d4224cf2c340c48fb3ac56d07be63a00cb7827c2756bd2664ab",
    afterSha256: "cb8cc6d1af36fa18810d2ce95841fed53c797d5f2f4d922c25658f8ee435e10b",
    replacements: [
      ["onResult: (result: Float32Array) => void", "onResult: (result: Float32Array | { error: string }) => void"],
      ["onResult: (result: NativeRerankResult[]) => void", "onResult: (result: NativeRerankResult[] | { error: string }) => void"],
    ],
  },
  // Use the active sequence only for the same live text session and an exact token prefix.
  {
    source: "cpp/rn-slot.cpp",
    beforeSha256: "fa6557e0df2a88ecdfd274e7af95f9aff503581633036933ce02a1ebcead0384",
    afterSha256: "81512447d273051da76ed92f4d4303d0afa4ee15b21f8880ced992c794b82ad8",
    replacements: [
      ["    prompt_tokens.clear();", `    memory_session = 0;
    prompt_tokens.clear();`],
      ["    } else if (!load_state_path.empty() && !cache_tokens.empty()) {", "    } else if ((memory_session > 0 || !load_state_path.empty()) && !cache_tokens.empty()) {"],
      [`        LOG_VERBOSE("Slot %d: Clearing state paths (load=%s, save=%s, save_prompt=%s)",
                   id,
                   load_state_path.empty() ? "none" : load_state_path.c_str(),
                   save_state_path.empty() ? "none" : save_state_path.c_str(),
                   save_prompt_state_path.empty() ? "none" : save_prompt_state_path.c_str());`, "        LOG_VERBOSE(\"Slot %d: Clearing state paths\", id);"],
      ["LOG_INFO(\"Slot %d: Loading state from: %s\", id, load_state_path.c_str());", "LOG_INFO(\"Slot %d: Loading state\", id);"],
      ["LOG_ERROR(\"Slot %d: Failed to load state from file: %s\", id, load_state_path.c_str());", "LOG_ERROR(\"Slot %d: Failed to load state from file\", id);"],
      ["LOG_ERROR(\"Slot %d: Failed to save prompt checkpoint to file: %s\", id, save_prompt_state_path.c_str());", "LOG_ERROR(\"Slot %d: Failed to save prompt checkpoint to file\", id);"],
      ["LOG_INFO(\"Slot %d: Saving state to: %s\", id, save_state_path.c_str());", "LOG_INFO(\"Slot %d: Saving state\", id);"],
      ["LOG_ERROR(\"Slot %d: Failed to save state to file: %s\", id, save_state_path.c_str());", "LOG_ERROR(\"Slot %d: Failed to save state to file\", id);"],
    ],
  },
  // Skip codec export after interruption. Limit Neu diagnostics to counters and the expected terminator.
  {
    source: "cpp/jsi/JSICompletion.h",
    beforeSha256: "5900b553d5be4315d3fb62bc2d05116c0d0bd344886402c60a6cb911eb8192fd",
    afterSha256: "faaa7c014c8d4dc60643f2168246b3327a27184faf6f2b57758bfa1ad402e8f5",
    replacements: [
      ["        if (!c.is_interrupted) {", `        const bool interrupted = c.is_interrupted.load();
        if (!interrupted) {`],
      ["        res[\"interrupted\"] = c.is_interrupted;", "        res[\"interrupted\"] = interrupted;"],
      ["        if (ctx->isVocoderEnabled() && ctx->tts_wrapper != nullptr) {", `        // Stop may interrupt prompt evaluation before the first audio frame.
        // A codec rejects an empty generation. Preserve the cancellation
        // receipt and never expose a partial payload to the decoder.
        if (!interrupted && ctx->isVocoderEnabled() && ctx->tts_wrapper != nullptr) {`],
      ["            result.audio_latents = tts->audio_latents;", `            result.audio_latents = tts->audio_latents;
            if (tts->getTTSCapabilities(ctx).family == "neutts") {
                json diagnostics = json::object({
                    {"schemaVersion", 1},
                    {"sampledTokenCount", c.n_sampled},
                    {"audioTokenCount", result.audio_tokens.size()},
                });
                if (c.stopped_eos && c.speech_stop_token >= 0) {
                    const auto * vocab = llama_model_get_vocab(ctx->model);
                    const char * end = llama_vocab_get_text(vocab, c.speech_stop_token);
                    diagnostics["stopTokenKind"] = end && std::string(end) == "<|SPEECH_GENERATION_END|>"
                        ? "expected_speech_end" : "other_eog";
                }
                res["tts_diagnostics"] = std::move(diagnostics);
            }`],
    ],
  },
  // Keep the Idefics3 video frame path separate from tiled still images.
  {
    source: "vendor/llama.cpp/tools/mtmd/mtmd-image.h",
    beforeSha256: "d069999e2949d9761a6b03f2492a20c3608e5c87cb3fb7a6d3ddd83851af4ecf",
    afterSha256: "7e798909211c998716bed58381a3affa9830c0cd9299568298015ed0f07018c0",
    replacements: [
      ["    mtmd_image_preprocessor_idefics3(const mtmd_model * model) : mtmd_image_preprocessor_llava_uhd(model) {}", `    mtmd_image_preprocessor_idefics3(const mtmd_model * model) : mtmd_image_preprocessor_llava_uhd(model) {}
    mtmd_image_preproc_out preprocess_video_frame(const mtmd_image_u8 & img) const override;`],
    ],
  },
  // Follow SmolVLM video processing with one global view per sampled frame.
  {
    source: "vendor/llama.cpp/tools/mtmd/mtmd-image.cpp",
    beforeSha256: "17b0814d3ea5e8826ec85c94852ff31d47902ddc3862083938ef2f4531df4141",
    afterSha256: "ca425d48b87f4f9f1e6e285726f42f2a255afe9a693a16da5f1b3616935c4a7f",
    replacements: [
      ["mtmd_image_preproc_out mtmd_image_preprocessor_idefics3::preprocess(const mtmd_image_u8 & img) const {", `mtmd_image_preproc_out mtmd_image_preprocessor_idefics3::preprocess_video_frame(const mtmd_image_u8 & img) const {
    // SmolVLM video uses one square global view per sampled frame. Still
    // images retain their normal grid and overview in preprocess() below.
    mtmd_image_preproc_out out;
    const int side = hparams.image_size;
    if (side <= 0) {
        return out;
    }
    mtmd_image_u8 frame;
    img_tool::resize(img, frame, {side, side}, hparams.image_resize_algo, PAD_NONE);
    out.append_overview(hparams, frame, true);
    return out;
}

mtmd_image_preproc_out mtmd_image_preprocessor_idefics3::preprocess(const mtmd_image_u8 & img) const {`],
    ],
  },
  // Keep speech text out of codec logs.
  {
    source: "vendor/codec.cpp/common/audio_lm_family_codebook.cpp",
    beforeSha256: "091654c19689a1cacb1cbd6a052a83421da055bd9b96c68e29bae97beb63b6b2",
    afterSha256: "4c5779e26d840646245308592034b844cb4ce5eae6d7d7c8b799a3b29940926f",
    replacements: [
      ["codec_log(CODEC_LOG_LEVEL_INFO, \"prompt: \\\"%s\\\" -> %zu tokens\\n\", text.c_str(), toks.size());", "codec_log(CODEC_LOG_LEVEL_INFO, \"speech prompt: %zu tokens\\n\", toks.size());"],
    ],
  },
  // Keep speech text out of codec logs.
  {
    source: "vendor/codec.cpp/common/audio_lm_family_continuous.cpp",
    beforeSha256: "9e472052360ca8c2a417eaf91cbfa24beed5fc926dd6e6135f74db644f148b34",
    afterSha256: "555b845fd25e5385d15c035fa523623f09e2e788f11b6d9a22044742f75fa520",
    replacements: [
      ["codec_log(CODEC_LOG_LEVEL_INFO, \"prompt: \\\"%s\\\" -> %zu tokens\\n\", text.c_str(), toks.size());", "codec_log(CODEC_LOG_LEVEL_INFO, \"speech prompt: %zu tokens\\n\", toks.size());"],
    ],
  },
  // Keep speech text out of codec logs.
  {
    source: "vendor/codec.cpp/common/audio_lm_family_flow.cpp",
    beforeSha256: "dca1fe579a1cd9ca17e1cd49151ae423c31b5ed6b8e4380663e2e8bc33c77fcd",
    afterSha256: "18c7c11f32c7c2daa972d293c3b8b2cbcca9ba1212c5a76d6435770d1ccbcde3",
    replacements: [
      ["codec_log(CODEC_LOG_LEVEL_INFO, \"pocket: text=\\\"%s\\\" -> %zu tokens\\n\", text.c_str(), ids.size());", "codec_log(CODEC_LOG_LEVEL_INFO, \"speech prompt: %zu tokens\\n\", ids.size());"],
    ],
  },
  // Bound the actual Android decoder layout and output span before conversion.
  {
    source: "android/src/main/rnllama/rn-video.cpp",
    beforeSha256: "7dd244358d2d4954c49e8e42bf1f542a0da50a2218d59cab7ec3de26f94499d8",
    afterSha256: "4a3458aee27d0975c1a54063992a0a9aadb0f3d95801a43de1a73ec066100bed",
    replacements: [
      ["    int32_t w, h; // visible size", `    int32_t w = 0, h = 0; // valid visible size only, zero on an untrusted layout
    size_t  required = 0; // one past the last V byte read by convert_frame`],
      [`        stride  = std::max(d.output_int("stride", coded_w), coded_w);
        slice_h = std::max(d.output_int("slice-height", coded_h), coded_h);
        crop_x  = d.output_int("crop-left", 0);
        crop_y  = d.output_int("crop-top", 0);
        w       = d.output_int("crop-right", coded_w - 1) - crop_x + 1;
        h       = d.output_int("crop-bottom", coded_h - 1) - crop_y + 1;
`, `        if (coded_w < 16 || coded_h < 16 || coded_w > 2048 || coded_h > 2048) return;
        stride  = d.output_int("stride", coded_w);
        slice_h = d.output_int("slice-height", coded_h);
        if (slice_h == 0) slice_h = coded_h;
        if (stride < coded_w || stride > 2048 || (stride & 1) ||
            slice_h < coded_h || slice_h > 2048 || (slice_h & 1)) return;
        crop_x = d.output_int("crop-left", 0);
        crop_y = d.output_int("crop-top", 0);
        const int32_t right  = d.output_int("crop-right",  coded_w - 1);
        const int32_t bottom = d.output_int("crop-bottom", coded_h - 1);
        if (crop_x < 0 || crop_y < 0 || right < crop_x || right >= coded_w ||
            bottom < crop_y || bottom >= coded_h) return;
        w = right  - crop_x + 1;
        h = bottom - crop_y + 1;
        if (w < 16 || h < 16 || w > 1280 || h > 1280 || w * h > 1280 * 720) return;
`],
      ["        // unspecified colors: BT.709 for HD, BT.601 below, both limited range", `        const size_t luma = (size_t) stride * slice_h;
        const size_t last_chroma = (size_t) (bottom / 2) * (stride / 2) + right / 2;
        required = luma + (planar ? luma / 4 + last_chroma + 1 : 2 * last_chroma + 2);
        // unspecified colors: BT.709 for HD, BT.601 below, both limited range`],
      ["    // displayed size: the pixel aspect ratio applied", `    if (w < 16 || h < 16 || w > 1280 || h > 1280 || w * h > 1280 * 720) {
        delete v;
        return nullptr;
    }
    // displayed size: the pixel aspect ratio applied`],
      [`        n_frames++;
        first_us`, `        if (++n_frames > 120) {
            delete v;
            return nullptr;
        }
        first_us`],
      [`    if (rgb) {
        size_t size = 0;`, `    if (rgb) {
        size_t unused_capacity = 0;`],
      [`AMediaCodec_getOutputBuffer(v->video.codec, (size_t) idx, &size);
        if (!buf) {`, `AMediaCodec_getOutputBuffer(v->video.codec, (size_t) idx, &unused_capacity);
        const yuv_layout f(v->video);
        // AMediaCodecBufferInfo.size is authoritative on all API levels. Through
        // API 35 both offset and getOutputBuffer's out_size are unreliable.
        if (!buf || info.size <= 0 || f.required == 0 || f.required > (size_t) info.size ||
            !width || !height || width > 1280 || height > 1280 || width * height > 1280u * 720u) {`],
      [`        const yuv_layout f(v->video);
        const bool    swap`, "        const bool    swap"],
      ["        convert_frame(f, buf + info.offset, frame);", "        convert_frame(f, buf, frame);"],
    ],
  },
];

function hashSource(text) {
  return crypto.createHash('sha256').update(text.replace(/\r\n/gu, '\n')).digest('hex');
}

function applyReplacements(source, replacements) {
  let patched = source.replace(/\r\n/gu, '\n');
  for (const [before, after] of replacements) {
    if (patched.split(before).length !== 2) throw new Error('llama.rn bridge patch anchor is not unique.');
    patched = patched.replace(before, () => after);
  }
  return patched;
}

function patchLlamaBridge(root = path.resolve(__dirname, '..'), { check = false } = {}) {
  const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const manifest = readJson('package.json');
  const lock = readJson('package-lock.json');
  const installed = readJson('node_modules/llama.rn/package.json');
  if (manifest.dependencies?.['llama.rn'] !== VERSION
    || lock.packages?.['']?.dependencies?.['llama.rn'] !== VERSION
    || lock.packages?.['node_modules/llama.rn']?.version !== VERSION
    || installed.version !== VERSION) {
    throw new Error(`Bridge patch requires exactly llama.rn ${VERSION} in manifest, lock and installation.`);
  }
  const llamaRoot = path.join(root, 'node_modules', 'llama.rn');
  for (const [file, expectedHash] of Object.entries(BUILD_FILES)) {
    if (hashSource(fs.readFileSync(path.join(llamaRoot, file), 'utf8')) !== expectedHash) {
      throw new Error(`llama.rn bridge patch build-source contract drift: ${file}.`);
    }
  }
  // Validate every source before writing any file, including partially-applied installs.
  const writes = [];
  const sources = {};
  for (const patch of SOURCE_PATCHES) {
    const sourcePath = path.join(llamaRoot, patch.source);
    const source = fs.readFileSync(sourcePath, 'utf8');
    const sourceHash = hashSource(source);
    sources[patch.source] = patch.afterSha256;
    if (sourceHash === patch.afterSha256) continue;
    if (sourceHash !== patch.beforeSha256) {
      throw new Error('llama.rn bridge patch source fingerprint mismatch: ' + patch.source + '; review upstream before changing this patch.');
    }
    if (check) throw new Error('llama.rn bridge patch is missing; run npm ci with postinstall enabled and rebuild the native app.');
    const patched = applyReplacements(source, patch.replacements);
    if (hashSource(patched) !== patch.afterSha256) throw new Error('llama.rn bridge patch output fingerprint mismatch.');
    writes.push({ sourcePath, text: source.includes('\r\n') ? patched.replace(/\n/gu, '\r\n') : patched, sha256: patch.afterSha256 });
  }
  for (const write of writes) {
    fs.writeFileSync(write.sourcePath, write.text);
    if (hashSource(fs.readFileSync(write.sourcePath, 'utf8')) !== write.sha256) {
      throw new Error('llama.rn bridge patch write verification failed.');
    }
  }
  return { status: writes.length ? 'applied' : 'already-applied', sources };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--check')) throw new Error('Only --check is supported.');
  const result = patchLlamaBridge(undefined, { check: args.includes('--check') });
  console.log(`llama.rn ${VERSION} bridge patch: ${result.status}; sources ${JSON.stringify(result.sources)}`);
}

module.exports = { BUILD_FILES, VERSION, SOURCE_PATCHES, hashSource, applyReplacements, patchLlamaBridge };
