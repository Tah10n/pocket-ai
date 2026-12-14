// Synthetic vocabulary and reference codes enter through the production codec
// callback interfaces. The formatter, grammar, parser, mask and sampler come
// from the installed sources. No model, recording or receipt is generated.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>
#include "audio_lm_family.h"

// LLAMA_GRAMMAR
// GRAMMAR_SAMPLER

static void require(bool condition, const char * label) {
    if (!condition) { std::fprintf(stderr, "FAIL: %s\n", label); std::exit(1); }
}

// Non-adjacent end and speech tokens ensure neither range swallows other text.
constexpr int32_t speech_end = 7, first_code = 10, code_count = 65536;
constexpr int32_t last_code = first_code + code_count - 1;
static std::vector<std::string> pieces = [] {
    std::vector<std::string> result(last_code + 4, "text");
    result[1] = "<|TEXT_PROMPT_START|>";
    result[speech_end] = "<|SPEECH_GENERATION_END|>";
    for (int32_t i = 0; i < code_count; ++i) result[first_code + i] = "<|speech_" + std::to_string(i) + "|>";
    result[last_code + 1] = "<|speech_00|>";
    result[last_code + 2] = "<|speech_65536|>";
    return result;
}();
struct llama_vocab::impl {};
llama_vocab::llama_vocab(): pimpl(new impl) {}
llama_vocab::~llama_vocab() = default;
bool llama_vocab::is_eog(llama_token token) const { return token == speech_end || (token >= 2 && token <= 4); }
const std::string & llama_vocab::token_to_piece(llama_token token) const { return pieces.at(token); }
int32_t llama_vocab::tokenize(const char *, int32_t, llama_token *, int32_t, bool, bool) const {
    throw std::runtime_error("unexpected text tokenization");
}
int32_t llama_vocab_n_tokens(const llama_vocab *) { return static_cast<int32_t>(pieces.size()); }
void ggml_abort(const char *, int, const char *, ...) { std::abort(); }
void llama_log_internal(ggml_log_level, const char *, ...) {}

static llama_token suppressed = LLAMA_TOKEN_NULL;
const llama_token * llama_vocab_get_suppress_tokens(const llama_vocab *, int32_t * length) {
    *length = suppressed == LLAMA_TOKEN_NULL ? 0 : 1;
    return &suppressed;
}
bool llama_vocab_is_eog(const llama_vocab * vocab, llama_token token) { return vocab->is_eog(token); }
const char * llama_vocab_get_text(const llama_vocab *, llama_token token) { return pieces.at(token).c_str(); }

// NEUTTS_MASK

static void check_speech_exception(const llama_vocab & vocab, const std::vector<float> & bias,
                                   const std::string & grammar, int minimum) {
    std::vector<llama_logit_bias> mask;
    for (int32_t t = 0; t < llama_vocab_n_tokens(&vocab); ++t) {
        if (bias[t] != 0.0f) mask.push_back({t, bias[t]});
    }
    const auto matches = [&] { return common_neutts_mask(&vocab, mask, grammar, minimum); };
    require(matches() == (minimum == 25), "only pinned Neu minimum");
    if (minimum != 25) return;
    require(!common_neutts_mask(&vocab, mask, grammar + " ", minimum), "reject other grammars");
    suppressed = speech_end;
    require(!matches(), "never ban all end tokens");
    suppressed = LLAMA_TOKEN_NULL;
    std::swap(pieces[last_code], pieces[last_code - 1]);
    require(!matches(), "strict speech vocabulary");
    std::swap(pieces[last_code], pieces[last_code - 1]);
    mask[3].bias = -12.0f;
    require(!matches(), "text EOG must remain masked");
    mask[3].bias = -INFINITY;
    mask.erase(mask.begin() + 3);
    require(!matches(), "incomplete mask");
    mask.insert(mask.begin() + 6, {speech_end, -INFINITY});
    require(!matches(), "wrong end token unmasked");
}

static codec_audio_lm_vocab codec_vocab(llama_vocab & vocab) {
    codec_audio_lm_vocab v{};
    v.user_data = &vocab;
    v.n_tokens = llama_vocab_n_tokens(&vocab);
    v.eos = speech_end;
    v.tokenize = [](void * data, const char * text, int32_t len, int32_t * out, int32_t cap, bool add, bool parse) {
        return static_cast<llama_vocab *>(data)->tokenize(text, len, out, cap, add, parse);
    };
    v.token_to_piece = [](void * data, int32_t id, char * out, int32_t cap) {
        const auto & piece = static_cast<llama_vocab *>(data)->token_to_piece(id);
        const int32_t size = static_cast<int32_t>(piece.size());
        if (size > cap) return -size;
        std::memcpy(out, piece.data(), size);
        return size;
    };
    return v;
}
struct codec_speaker { const char * transcript; std::vector<int32_t> codes; };
const char * codec_speaker_ref_text(const codec_speaker * speaker) { return speaker->transcript; }
bool codec_speaker_get_slot(const codec_speaker * speaker, const char * slot, codec_speaker_slot_type * type,
                            int64_t ne[4], const void ** data) {
    if (std::strcmp(slot, "ref_codes") != 0) return false;
    *type = CODEC_SPEAKER_SLOT_I32;
    ne[0] = static_cast<int64_t>(speaker->codes.size());
    ne[1] = ne[2] = ne[3] = 1;
    *data = speaker->codes.data();
    return true;
}

namespace codec_common {
// VOCAB_PIECE
// VOCAB_FIND
// MIN_LENGTH_GRAMMAR
// NEU_RANGE

// Keep the exact method including its override without constructing a model.
struct format_host {
    virtual bool tts_format(const alm_tts_request &, const alm_vocab &, alm_format *) = 0;
    bool fail(const char *) { return false; }
};
struct neu_formatter final : format_host {
// NEU_FORMAT
};
} // namespace codec_common

static std::vector<float> build_mask(const llama_vocab * vocab, const codec_common::alm_completion & desc) {
    codec_audio_lm_format f{};
    f.allowed = desc.allowed.data();
    f.n_allowed = static_cast<int32_t>(desc.allowed.size());
    std::vector<float> bias;
    // ALLOWED_MASK
    return bias;
}

static bool allowed(llama_sampler & sampler, const std::vector<float> & bias, int32_t id) {
    llama_token_data candidate{id, bias.at(id), 0.0f};
    llama_token_data_array candidates{&candidate, 1, -1, false};
    llama_sampler_grammar_apply(&sampler, &candidates);
    return std::isfinite(candidate.logit);
}

static void check_sampler(llama_vocab & vocab, const codec_common::alm_completion & desc, int minimum) {
    require(desc.min_frames == minimum && desc.max_frames == 512, "native Neu frame bounds");
    const auto bias = build_mask(&vocab, desc);
    require(bias.size() == pieces.size(), "complete vocabulary mask");
    for (int32_t i = 0; i < llama_vocab_n_tokens(&vocab); ++i) {
        const bool enabled = i == speech_end || (i >= first_code && i <= last_code);
        require(bias[i] == (enabled ? 0.0f : -INFINITY), "exact contiguous Neu code and EOS ranges");
    }
    check_speech_exception(vocab, bias, desc.grammar, minimum);
    if (minimum == 0) {
        require(desc.grammar.empty(), "zero minimum disables length grammar only");
        return;
    }
    std::unique_ptr<llama_grammar, decltype(&llama_grammar_free_impl)> grammar(
        llama_grammar_init_impl(&vocab, desc.grammar.c_str(), "root", false, nullptr, 0, nullptr, 0),
        llama_grammar_free_impl);
    require(grammar != nullptr, "native parser accepts the formatter grammar");
    llama_sampler_grammar state{&vocab, desc.grammar, "root", grammar.get()};
    llama_sampler sampler{nullptr, &state};
    for (int i = 0; i <= minimum + 1; ++i) {
        require(allowed(sampler, bias, speech_end) == (i >= minimum), "EOS boundary");
        require(allowed(sampler, bias, first_code) && allowed(sampler, bias, last_code), "first and last code");
        require(!allowed(sampler, bias, first_code - 1) && !allowed(sampler, bias, last_code + 1)
                && !allowed(sampler, bias, last_code + 2), "text and non-contiguous codes remain masked");
        llama_sampler_grammar_accept_impl(&sampler, i % 2 ? first_code : last_code);
    }
    llama_sampler_grammar_accept_impl(&sampler, speech_end);
}

int main() {
    using namespace codec_common;
    llama_vocab vocab;
    const auto callbacks = codec_vocab(vocab);
    const alm_vocab input{&callbacks};
    neu_formatter formatter;
    codec_speaker voice{"ref", {0, code_count - 1}};
    alm_tts_request request;
    request.text = "test";
    request.voice = &voice;
    for (int requested : { -1, 0, 1, 3 }) {
        request.min_frames = requested;
        alm_format result;
        require(formatter.tts_format(request, input, &result), "valid Neu request");
        require(result.prompt.find("<|speech_0|><|speech_65535|>") != std::string::npos, "reference code boundaries");
        check_sampler(vocab, result.desc, requested < 0 ? 25 : requested);
    }
    alm_format out;
    for (int invalid : { -1, code_count }) {
        voice.codes = {invalid};
        require(!formatter.tts_format(request, input, &out), "invalid reference code");
    }
    voice.codes = {0};
    voice.transcript = "";
    require(!formatter.tts_format(request, input, &out), "missing reference transcript");
    voice.transcript = "ref";
    pieces[speech_end] = "text";
    require(!formatter.tts_format(request, input, &out), "missing end token");
    std::puts("PASS: native NeuTTS reference, strict 65536-code speech mask and minimum-frame sampler EOS boundary");
}
