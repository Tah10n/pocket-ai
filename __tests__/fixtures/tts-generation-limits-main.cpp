// Host-only regression for the actual RN generation and PCM bounds. Model
// metadata and decoder output are supplied as inputs, without a model or JSI.
#include "codec_audio_lm.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

struct codec_audio_lm { const char * arch; const char * eos = nullptr; };
const char * codec_audio_lm_meta_str(const codec_audio_lm * model, const char * key) {
    if (std::strcmp(key, "codec.lm.eos_code_c0") == 0) return model->eos;
    return std::strcmp(key, "general.architecture") == 0 ? model->arch : nullptr;
}

// META_STRING
// GENERATION_CHECK

static std::vector<float> checked_pcm(int rate, const codec_pcm_buffer & buf) {
    // PCM_CHECK
    return pcm;
}

static void require(bool condition, const char * label) {
    if (!condition) { std::fprintf(stderr, "FAIL: %s\n", label); std::exit(1); }
}
template<class Action>
static void rejected(const char * code, Action action) {
    try {
        action();
    } catch (const std::runtime_error & error) {
        require(std::strcmp(error.what(), code) == 0, error.what());
        return;
    }
    require(false, code);
}

static void check_shape(codec_audio_lm & model, codec_audio_lm_generation gen) {
    const auto check = [&] { rn_tts_check_generation(&model, gen); };
    const int32_t max_frames = gen.n_frames;
    for (int32_t frames : { -1, 0, max_frames + 1, std::numeric_limits<int32_t>::max() }) {
        gen.n_frames = frames;
        rejected("audio_decoder_frame_limit", check);
    }
    gen.n_frames = max_frames;
    ++gen.width;
    rejected("audio_decoder_frame_limit", check);
}
static void check_codes(const char * arch, int32_t frames, int32_t width, int32_t limit) {
    codec_audio_lm model{arch};
    std::vector<int32_t> codes(size_t(frames) * width, 0);
    codes.back() = limit - 1;
    codec_audio_lm_generation gen{CODEC_AUDIO_LM_DATA_CODES, frames, width, codes.data(), nullptr};
    const auto check = [&] { return rn_tts_check_generation(&model, gen); };
    require(check() == codes.size(), arch);
    check_shape(model, gen);
    for (int32_t invalid : { -1, limit }) {
        codes.back() = invalid;
        rejected("audio_decoder_code_limit", check);
    }
    codes.back() = 0;
    gen.kind = CODEC_AUDIO_LM_DATA_LATENTS;
    rejected("audio_decoder_codes_invalid", check);
    gen.kind = CODEC_AUDIO_LM_DATA_CODES;
    gen.codes = nullptr;
    rejected("audio_decoder_codes_invalid", check);
}
static void check_latents(const char * arch) {
    codec_audio_lm model{arch};
    std::vector<float> latents(400 * 64, 0.25f);
    codec_audio_lm_generation gen{CODEC_AUDIO_LM_DATA_LATENTS, 400, 64, nullptr, latents.data()};
    const auto check = [&] { return rn_tts_check_generation(&model, gen); };
    require(check() == latents.size(), arch);
    check_shape(model, gen);
    for (float bad : { std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity() }) {
        latents.back() = bad;
        rejected("audio_decoder_nonfinite", check);
    }
    latents.back() = 0;
    gen.kind = CODEC_AUDIO_LM_DATA_CODES;
    rejected("audio_decoder_latents_invalid", check);
    gen.kind = CODEC_AUDIO_LM_DATA_LATENTS;
    gen.latents = nullptr;
    rejected("audio_decoder_latents_invalid", check);
}

static void check_audio(int rate) {
    const int samples = rate * 16;
    std::vector<float> data(samples + 1, 0.25f);
    codec_pcm_buffer buf{data.data(), samples, rate, 1};
    const auto check = [&] { return checked_pcm(rate, buf); };
    const auto out = check();
    require(out.size() == size_t(samples) && out.back() == data[samples - 1], "PCM at 16s boundary");
    data[samples - 1] = std::numeric_limits<float>::infinity();
    rejected("audio_decoder_nonfinite", check);
    data[samples - 1] = 0;
    for (int count : { 0, -1, samples + 1 }) {
        buf.n_samples = count;
        rejected("audio_decoder_pcm_limit", check);
    }
    buf.n_samples = samples;
    buf.n_channels = 2;
    rejected("audio_decoder_pcm_limit", check);
    buf.n_channels = 1;
    ++buf.sample_rate;
    rejected("audio_decoder_pcm_limit", check);
    buf.sample_rate = rate;
    buf.data = nullptr;
    rejected("audio_decoder_pcm_limit", check);
}
static void check_qwen_end() {
    codec_audio_lm model{"qwen3_tts_tokenizer", "2150"};
    std::vector<int32_t> codes(201 * 16, 2047);
    codes[200 * 16] = 2150;
    codec_audio_lm_generation gen{CODEC_AUDIO_LM_DATA_CODES, 201, 16, codes.data(), nullptr};
    const auto check = [&](int frames, const std::string & reason) {
        auto local = gen;
        rn_tts_trim_qwen_end_frame(&model, local, frames, reason);
        return rn_tts_check_generation(&model, local);
    };
    const auto full = [&] { return check(200, "eos_code_c0"); };
    require(full() == 200 * 16 && gen.n_frames == 201, "exactly one stop row, generation view only");
    rejected("audio_decoder_frame_limit", [&] { check(201, "eos_code_c0"); });
    rejected("audio_decoder_frame_limit", [&] { check(200, "steps"); });
    rejected("audio_decoder_frame_limit", [&] { rn_tts_check_generation(&model, gen); });
    gen.n_frames = std::numeric_limits<int32_t>::max();
    rejected("audio_decoder_frame_limit", [&] { check(gen.n_frames - 1, "eos_code_c0"); });
    gen.n_frames = 3;
    const auto short_clip = [&] { return check(2, "eos_code_c0"); };
    require(short_clip() == 3 * 16, "keep valid final code");
    codes[32] = 2150;
    require(short_clip() == 2 * 16, "stop row on short speech");
    model.eos = nullptr;
    rejected("audio_decoder_code_limit", short_clip);
    model.eos = "2151";
    rejected("audio_decoder_code_limit", short_clip);
    model.eos = "2150";
    model.arch = "qwen3";
    rejected("audio_decoder_code_limit", short_clip);
    model.arch = "qwen3_tts_tokenizer";
    codes[16] = 2150;
    rejected("audio_decoder_code_limit", short_clip);
    codes[16] = 0;
    codes[32] = 2151;
    rejected("audio_decoder_code_limit", short_clip);
    codes[32] = 0;
    codes[33] = 2150;
    rejected("audio_decoder_code_limit", short_clip);
    gen.n_frames = 1;
    codes[0] = 2150;
    rejected("audio_decoder_frame_limit", [&] { check(0, "eos_code_c0"); });
}

int main() {
    check_qwen_end();
    check_codes("dac", 1200, 2, 1024);
    for (const char * arch : {"wavtokenizer_large", "wavtokenizer-large"}) check_codes(arch, 1200, 1, 4096);
    for (const char * arch : {"neucodec", "distill_neucodec"}) check_codes(arch, 800, 1, 65536);
    for (const char * arch : {"qwen3_tts_tokenizer", "qwen3-tts-tokenizer", "qwen3"}) check_codes(arch, 200, 16, 2048);
    for (const char * arch : {"chatterbox_s3g", "chatterbox-s3g", "s3g"}) check_codes(arch, 400, 1, 6561);
    for (const char * arch : {"bluemagpie_audiovae", "bluemagpie-audiovae"}) check_latents(arch);
    codec_audio_lm unknown{"unrecognized"};
    const int32_t code = 0;
    rejected("audio_decoder_frame_limit", [&] {
        rn_tts_check_generation(&unknown, {CODEC_AUDIO_LM_DATA_CODES, 1, 1, &code, nullptr});
    });
    check_audio(24000);
    check_audio(48000);
    float sample = 0;
    rejected("audio_decoder_pcm_limit", [&] { checked_pcm(48001, {&sample, 1, 48001, 1}); });
    std::puts("PASS: native TTS frame, Qwen stop row, codebook, latent and PCM boundaries");
}
