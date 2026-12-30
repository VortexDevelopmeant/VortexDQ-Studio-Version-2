#pragma once

// Changes a voice. Knows nothing of OBS, so it can be tested by itself.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

/** One step of an equalizer (Robert Bristow-Johnson's cookbook formulas) */
class Biquad
{
public:
    static Biquad highpass(float rate, float hz, float q = 0.707f) { return make(rate, hz, q, 0, Kind::High); }
    static Biquad lowpass(float rate, float hz, float q = 0.707f) { return make(rate, hz, q, 0, Kind::Low); }
    /** As loud as before at `hz`, quieter further away */
    static Biquad band(float rate, float hz, float q) { return make(rate, hz, q, 0, Kind::Band); }
    static Biquad peak(float rate, float hz, float q, float db) { return make(rate, hz, q, db, Kind::Peak); }

    float run(float x)
    {
        const float y = b0_ * x + z1_;
        z1_ = b1_ * x - a1_ * y + z2_;
        z2_ = b2_ * x - a2_ * y;
        return y;
    }

private:
    enum class Kind { High, Low, Peak, Band };

    static Biquad make(float rate, float hz, float q, float db, Kind kind)
    {
        const float w = 6.2831853f * hz / rate;
        const float c = std::cos(w);
        const float alpha = std::sin(w) / (2 * q);
        const float a = std::pow(10.0f, db / 40);
        Biquad f;
        float a0 = 1 + alpha;
        f.a2_ = 1 - alpha;
        if (kind == Kind::Peak) {
            a0 = 1 + alpha / a;
            f.b0_ = 1 + alpha * a;
            f.b1_ = -2 * c;
            f.b2_ = 1 - alpha * a;
            f.a2_ = 1 - alpha / a;
        } else if (kind == Kind::Band) {
            f.b0_ = alpha;
            f.b1_ = 0;
            f.b2_ = -alpha;
        } else {
            const float s = kind == Kind::High ? 1 + c : 1 - c;
            f.b0_ = f.b2_ = s / 2;
            f.b1_ = kind == Kind::High ? -s : s;
        }
        f.a1_ = -2 * c;
        for (float *v : {&f.b0_, &f.b1_, &f.b2_, &f.a1_, &f.a2_}) *v /= a0;
        return f;
    }

    float b0_ = 1, b1_ = 0, b2_ = 0, a1_ = 0, a2_ = 0, z1_ = 0, z2_ = 0;
};

/**
 * Plays the sound faster or slower from a short memory. Before that runs out it jumps to a place where
 * the wave looks the same, so the voice keeps its speed and has no clicks.
 */
class PitchShifter
{
public:
    PitchShifter(float rate, size_t channels)
        : memory_(channels, std::vector<float>(kSize)), shortest_(rate * 0.002f), longest_(rate * 0.034f),
          window_(size_t(rate * 0.010f)), fade_(size_t(rate * 0.006f)), delay_(rate * 0.012f)
    {
    }

    /** @param ratio 2 is an octave up, 0.5 an octave down */
    void run(float *const *samples, size_t frames, float ratio)
    {
        const size_t channels = memory_.size();
        for (size_t i = 0; i < frames; i++) {
            for (size_t c = 0; c < channels; c++) memory_[c][head_ & kMask] = samples[c][i];
            const float mix = fading_ ? float(fading_) / float(fade_) : 0.0f;
            for (size_t c = 0; c < channels; c++) {
                float y = read(c, delay_);
                if (fading_) y = y * (1 - mix) + read(c, old_) * mix;
                samples[c][i] = y;
            }
            head_++;
            delay_ += 1 - ratio;
            if (fading_) {
                old_ += 1 - ratio;
                fading_--;
            } else if (delay_ < shortest_ + float(fade_) || delay_ > longest_) {
                jump(delay_ > longest_);
            }
        }
    }

private:
    static constexpr size_t kSize = 1 << 14;
    static constexpr size_t kMask = kSize - 1;

    float read(size_t channel, float delay) const
    {
        const float at = float(head_ & kMask) + float(kSize) - delay;
        const auto i = size_t(at);
        const float part = at - float(i);
        const auto &m = memory_[channel];
        const float a = m[(i + kMask) & kMask], b = m[i & kMask], c = m[(i + 1) & kMask], d = m[(i + 2) & kMask];
        // Catmull-Rom: straight lines between samples would dull the voice
        return b + 0.5f * part * (c - a + part * (2 * a - 5 * b + 4 * c - d + part * (3 * (b - c) + d - a)));
    }

    void jump(bool closer)
    {
        const float from = closer ? shortest_ + float(fade_) * 2 : delay_ + shortest_;
        const float to = closer ? delay_ - shortest_ : longest_;
        float best = closer ? from : to;
        float bestScore = -2;
        for (float d = from; d <= to; d += 2) {
            float dot = 0, a2 = 1e-9f, b2 = 1e-9f;
            for (size_t k = 0; k < window_; k += 4) {
                const float a = read(0, delay_ + float(k));
                const float b = read(0, d + float(k));
                dot += a * b;
                a2 += a * a;
                b2 += b * b;
            }
            const float score = dot / std::sqrt(a2 * b2);
            if (score > bestScore) {
                bestScore = score;
                best = d;
            }
        }
        old_ = delay_;
        delay_ = best;
        fading_ = fade_;
    }

    std::vector<std::vector<float>> memory_;
    float shortest_, longest_;
    size_t window_, fade_;
    float delay_;
    float old_ = 0;
    size_t fading_ = 0;
    uint64_t head_ = 0;
};

/**
 * Gives another sound the shape of a voice, so words can still be understood: noise becomes a whisper,
 * and notes begin to sing.
 */
class Vocoder
{
public:
    explicit Vocoder(float rate)
        : fast_(1 - std::exp(-1 / (rate * 0.004f))), slow_(1 - std::exp(-1 / (rate * 0.025f)))
    {
        for (float hz = 200; hz < 10000; hz *= 1.2f)
            bands_.push_back({Biquad::band(rate, hz, 5.5f), Biquad::band(rate, hz, 4), Biquad::band(rate, hz, 4), 0});
    }

    float run(float voice, float carrier)
    {
        float sum = 0;
        for (Band &b : bands_) {
            const float level = std::fabs(b.listen.run(voice));
            b.level += (level - b.level) * (level > b.level ? fast_ : slow_);
            sum += b.speak2.run(b.speak.run(carrier)) * b.level;
        }
        return sum;
    }

private:
    struct Band
    {
        Biquad listen, speak, speak2;
        float level;
    };
    std::vector<Band> bands_;
    float fast_, slow_;
};

/** The numbers are saved with the scene */
enum class VoiceKind {
    Clear = 1, Deep, High, Monster, Robot, Radio, Alien, Cave, Chipmunk, Giant, Telephone, Megaphone,
    Underwater, Whisper, Stadium, Demon, Twins, Nervous, Helmet, SingingRobot, Glitch
};

class Voice
{
public:
    Voice(VoiceKind kind, float semitones, float amount, float rate, size_t channels)
        : kind_(kind), ratio_(std::pow(2.0f, semitones / 12)), amount_(amount), rate_(rate),
          shifter_(rate, channels), second_(rate, channels), chains_(channels), dry_(channels), other_(channels),
          echo_(channels), held_(channels), vocoders_(channels, Vocoder(rate))
    {
        for (auto &e : echo_) e.assign(size_t(rate * (kind == VoiceKind::Stadium ? 0.62f : 0.31f)), 0.0f);
        for (auto &chain : chains_) {
            switch (kind) {
            case VoiceKind::Clear:
                chain = {Biquad::highpass(rate, 85), Biquad::peak(rate, 280, 1.0f, -3.0f),
                         Biquad::peak(rate, 3800, 0.8f, 4.0f), Biquad::peak(rate, 9500, 0.8f, 2.5f)};
                break;
            case VoiceKind::Radio:
                chain = {Biquad::highpass(rate, 420), Biquad::highpass(rate, 420), Biquad::lowpass(rate, 3000),
                         Biquad::lowpass(rate, 3000), Biquad::peak(rate, 1600, 1.0f, 6.0f)};
                break;
            case VoiceKind::Monster:
                chain = {Biquad::lowpass(rate, 4200), Biquad::peak(rate, 120, 0.8f, 5.0f)};
                break;
            case VoiceKind::Chipmunk:
                chain = {Biquad::highpass(rate, 160), Biquad::peak(rate, 3000, 0.8f, 3.0f)};
                break;
            case VoiceKind::Giant:
                chain = {Biquad::highpass(rate, 45), Biquad::peak(rate, 95, 1.0f, 3.0f), Biquad::peak(rate, 2200, 0.7f, 7.0f)};
                break;
            case VoiceKind::Telephone:
                chain = {Biquad::highpass(rate, 320), Biquad::highpass(rate, 320), Biquad::lowpass(rate, 3300),
                         Biquad::lowpass(rate, 3300)};
                break;
            case VoiceKind::Megaphone:
                chain = {Biquad::highpass(rate, 550), Biquad::highpass(rate, 550), Biquad::lowpass(rate, 4800),
                         Biquad::peak(rate, 2100, 1.2f, 9.0f)};
                break;
            case VoiceKind::Whisper:
                // Words are mostly in the high tones, which are quiet in a normal voice
                chain = {Biquad::highpass(rate, 1400, 0.5f), Biquad::peak(rate, 5500, 0.7f, 4.0f)};
                break;
            case VoiceKind::SingingRobot:
                chain = {Biquad::highpass(rate, 120), Biquad::peak(rate, 3200, 0.5f, 9.0f)};
                break;
            case VoiceKind::Underwater:
                chain = {Biquad::lowpass(rate, 620), Biquad::lowpass(rate, 620), Biquad::peak(rate, 330, 1.5f, 7.0f)};
                break;
            case VoiceKind::Stadium:
                chain = {Biquad::highpass(rate, 140), Biquad::peak(rate, 2400, 0.8f, 5.0f)};
                break;
            case VoiceKind::Demon:
                chain = {Biquad::peak(rate, 110, 0.8f, 5.0f), Biquad::lowpass(rate, 6500)};
                break;
            case VoiceKind::Helmet:
                chain = {Biquad::highpass(rate, 90), Biquad::lowpass(rate, 3800), Biquad::peak(rate, 480, 1.4f, 7.0f)};
                break;
            default:
                chain = {Biquad::highpass(rate, 60)};
            }
        }
    }

    /** @param samples one row for each channel, changed in place */
    void run(float *const *samples, size_t frames)
    {
        const size_t channels = chains_.size();
        for (size_t c = 0; c < channels; c++) dry_[c].assign(samples[c], samples[c] + frames);
        if (kind_ == VoiceKind::Nervous) {
            tremble(samples, frames);
        } else if (std::fabs(ratio_ - 1) > 0.001f) {
            shifter_.run(samples, frames, ratio_);
        }
        if (kind_ == VoiceKind::Demon || kind_ == VoiceKind::Twins) addSecond(samples, frames);

        for (size_t i = 0; i < frames; i++) {
            float loudest = 0;
            for (size_t c = 0; c < channels; c++) {
                float &x = samples[c][i];
                for (Biquad &step : chains_[c]) x = step.run(x);
                x = color(x, c);
                loudest = std::max(loudest, std::fabs(x));
            }
            phase_ = std::fmod(phase_ + 1 / rate_, 1.0f);
            carrier_ = carrier();
            const float gain = level(loudest);
            for (size_t c = 0; c < channels; c++) {
                // A pitch next to the original sounds like two people, so those are not mixed
                const float wet = samples[c][i] * gain;
                const bool mixes = std::fabs(ratio_ - 1) <= 0.001f && kind_ != VoiceKind::Nervous;
                const float y = mixes ? dry_[c][i] + (wet - dry_[c][i]) * amount_ : wet;
                samples[c][i] = std::clamp(y, -0.98f, 0.98f);
            }
            echoAt_ = (echoAt_ + 1) % echo_[0].size();
        }
    }

private:
    /** The pitch goes up and down a little, quickly and not evenly */
    void tremble(float *const *samples, size_t frames)
    {
        std::vector<float *> part(chains_.size());
        for (size_t start = 0; start < frames; start += 64) {
            const size_t n = std::min<size_t>(64, frames - start);
            for (size_t c = 0; c < part.size(); c++) part[c] = samples[c] + start;
            wave_ = std::fmod(wave_ + float(n) / rate_, 1.0f);
            const float turn = 6.2831853f * wave_;
            shifter_.run(part.data(), n, ratio_ * (1 + 0.05f * std::sin(turn * 7) + 0.025f * std::sin(turn * 11)));
        }
    }

    /** Somebody else says the same */
    void addSecond(float *const *samples, size_t frames)
    {
        const bool isDemon = kind_ == VoiceKind::Demon;
        std::vector<float *> rows(chains_.size());
        for (size_t c = 0; c < rows.size(); c++) {
            other_[c] = dry_[c];
            rows[c] = other_[c].data();
        }
        second_.run(rows.data(), frames, isDemon ? ratio_ * 1.4142f : ratio_ * 0.8409f);
        for (size_t c = 0; c < rows.size(); c++)
            for (size_t i = 0; i < frames; i++) samples[c][i] = 0.62f * samples[c][i] + 0.55f * other_[c][i];
    }

    /** What the vocoder sings or whispers with */
    float carrier()
    {
        if (kind_ == VoiceKind::Whisper) {
            seed_ = seed_ * 1664525u + 1013904223u;
            return float(int32_t(seed_)) / 2147483648.0f;
        }
        if (kind_ != VoiceKind::SingingRobot) return 0;
        // A minor chord of buzzing notes
        float sum = 0;
        for (size_t i = 0; i < 4; i++) {
            const float notes[] = {110.0f, 130.8f, 164.8f, 220.0f};
            notes_[i] = std::fmod(notes_[i] + notes[i] * ratio_ / rate_, 1.0f);
            sum += notes_[i] * 2 - 1;
        }
        return sum * 0.4f;
    }

    float color(float x, size_t c)
    {
        const float turn = 6.2831853f * phase_;
        switch (kind_) {
        case VoiceKind::Robot: {
            // The same short echo again and again gives one flat note
            const size_t size = echo_[c].size();
            const auto back = size_t(rate_ / 110);
            const float y = x * (0.55f + 0.45f * std::sin(turn * 55)) + 0.72f * echo_[c][(echoAt_ + size - back) % size];
            echo_[c][echoAt_] = y;
            return y * 0.95f;
        }
        case VoiceKind::Alien:
            return x * std::sin(turn * 190 + 4 * std::sin(turn * 3)) * 1.5f;
        case VoiceKind::Radio:
            return std::tanh(x * 5) * 0.45f;
        case VoiceKind::Monster:
            return 0.65f * x + 0.35f * std::tanh(x * 6) * 0.5f;
        case VoiceKind::Cave: {
            const size_t size = echo_[c].size();
            const float late = 0.45f * echo_[c][echoAt_] + 0.3f * echo_[c][(echoAt_ + size - size / 3) % size];
            echo_[c][echoAt_] = x + late * 0.75f;
            return x * 0.8f + late;
        }
        case VoiceKind::Telephone: {
            // Telephones only have 8000 steps in a second
            Held &h = held_[c];
            h.wait -= 8000 / rate_;
            if (h.wait <= 0) {
                h.wait += 1;
                h.value = std::round(std::tanh(x * 3) * 48) / 48;
            }
            return h.value * 0.5f;
        }
        case VoiceKind::Megaphone:
            return repeat(std::tanh(x * 7) * 0.42f, c, 0.085f, 0.28f);
        case VoiceKind::Underwater:
            return x * (1.6f + 0.5f * std::sin(turn * 2) + 0.35f * std::sin(turn * 5));
        case VoiceKind::Stadium:
            return repeat(x, c, 0.6f, 0.38f) + 0.3f * past(c, 0.21f) + 0.22f * past(c, 0.37f);
        case VoiceKind::Demon:
            return 0.75f * x + 0.25f * std::tanh(x * 5) * 0.6f;
        case VoiceKind::Helmet:
            return repeat(std::tanh(x * 2.2f) * 0.55f, c, 0.0085f, 0.5f);
        case VoiceKind::Whisper:
            return std::tanh(vocoders_[c].run(x, carrier_) * 36);
        case VoiceKind::SingingRobot:
            return std::tanh(vocoders_[c].run(x, carrier_) * 13);
        case VoiceKind::Glitch: {
            // Some words get stuck for a moment. The same ones are not chosen again before a second is over.
            const auto slot = int(phase_ * 10);
            const bool isStuck = slot == 2 || slot == 3 || slot == 7;
            const float y = isStuck ? past(c, 0.0501f) : x;
            echo_[c][echoAt_] = y;
            return y;
        }
        default:
            return x;
        }
    }

    /** What was said a moment ago. It has to be saved with `repeat` or by hand. */
    float past(size_t c, float seconds) const
    {
        const size_t size = echo_[c].size();
        return echo_[c][(echoAt_ + size - std::min(size - 1, size_t(rate_ * seconds))) % size];
    }

    float repeat(float x, size_t c, float seconds, float strength)
    {
        const float y = x + strength * past(c, seconds);
        echo_[c][echoAt_] = y;
        return y;
    }

    /** Evens out loud and quiet words, for the clear voice only. @returns what to multiply with */
    float level(float loudness)
    {
        if (kind_ != VoiceKind::Clear) return 1;
        const float speed = loudness > envelope_ ? 0.005f : 0.12f;
        envelope_ += (loudness - envelope_) * (1 - std::exp(-1 / (rate_ * speed)));
        const float db = 20 * std::log10(std::max(envelope_, 1e-6f));
        const float over = std::max(0.0f, db + 24);
        return std::pow(10.0f, (5.0f - over * 0.6f) / 20);
    }

    VoiceKind kind_;
    float ratio_, amount_, rate_;
    PitchShifter shifter_, second_;
    std::vector<std::vector<Biquad>> chains_;
    std::vector<std::vector<float>> dry_, other_, echo_;
    struct Held
    {
        float value = 0, wait = 0;
    };
    std::vector<Held> held_;
    std::vector<Vocoder> vocoders_;
    float notes_[4] = {};
    float carrier_ = 0, wave_ = 0;
    uint32_t seed_ = 1;
    size_t echoAt_ = 0;
    float phase_ = 0;
    float envelope_ = 0;
};
