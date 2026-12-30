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
    static Biquad peak(float rate, float hz, float q, float db) { return make(rate, hz, q, db, Kind::Peak); }

    float run(float x)
    {
        const float y = b0_ * x + z1_;
        z1_ = b1_ * x - a1_ * y + z2_;
        z2_ = b2_ * x - a2_ * y;
        return y;
    }

private:
    enum class Kind { High, Low, Peak };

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

/** The numbers are saved with the scene */
enum class VoiceKind { Clear = 1, Deep, High, Monster, Robot, Radio, Alien, Cave };

class Voice
{
public:
    Voice(VoiceKind kind, float semitones, float amount, float rate, size_t channels)
        : kind_(kind), ratio_(std::pow(2.0f, semitones / 12)), amount_(amount), rate_(rate),
          shifter_(rate, channels), chains_(channels), dry_(channels), echo_(channels)
    {
        for (auto &e : echo_) e.assign(size_t(rate * 0.31f), 0.0f);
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
        if (std::fabs(ratio_ - 1) > 0.001f) shifter_.run(samples, frames, ratio_);

        for (size_t i = 0; i < frames; i++) {
            float loudest = 0;
            for (size_t c = 0; c < channels; c++) {
                float &x = samples[c][i];
                for (Biquad &step : chains_[c]) x = step.run(x);
                x = color(x, c);
                loudest = std::max(loudest, std::fabs(x));
            }
            phase_ = std::fmod(phase_ + 1 / rate_, 1.0f);
            const float gain = level(loudest);
            for (size_t c = 0; c < channels; c++) {
                // A pitch next to the original sounds like two people, so those are not mixed
                const float wet = samples[c][i] * gain;
                const bool mixes = std::fabs(ratio_ - 1) <= 0.001f;
                const float y = mixes ? dry_[c][i] + (wet - dry_[c][i]) * amount_ : wet;
                samples[c][i] = std::clamp(y, -0.98f, 0.98f);
            }
            echoAt_ = (echoAt_ + 1) % echo_[0].size();
        }
    }

private:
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
        default:
            return x;
        }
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
    PitchShifter shifter_;
    std::vector<std::vector<Biquad>> chains_;
    std::vector<std::vector<float>> dry_, echo_;
    size_t echoAt_ = 0;
    float phase_ = 0;
    float envelope_ = 0;
};
