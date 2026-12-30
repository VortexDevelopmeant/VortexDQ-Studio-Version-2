// Runs every voice over a made-up vowel and checks pitch, loudness and speed.
#include <chrono>
#include <cstdio>
#include <vector>

#include "../src/voice.hpp"

constexpr float kRate = 48000;

/** A buzz at 140 Hz with the resonances of an "ah" */
std::vector<float> vowel()
{
    std::vector<float> s(size_t(kRate) * 3);
    Biquad a = Biquad::peak(kRate, 700, 4, 18), b = Biquad::peak(kRate, 1150, 5, 14);
    double phase = 0;
    for (float &x : s) {
        phase += 140.0 / kRate;
        if (phase >= 1) phase -= 1;
        x = b.run(a.run(float(0.04 * (1 - 2 * phase))));
    }
    return s;
}

float pitch(const std::vector<float> &s)
{
    const size_t start = size_t(kRate), length = 8192;
    std::vector<float> score(800);
    float top = 0;
    for (size_t lag = 80; lag < 800; lag++) {
        float dot = 0, e = 1e-9f;
        for (size_t i = 0; i < length; i++) {
            dot += s[start + i] * s[start + i + lag];
            e += s[start + i + lag] * s[start + i + lag];
        }
        top = std::max(top, score[lag] = dot / e);
    }
    // The first high peak: twice the length fits as well
    for (size_t lag = 81; lag < 799; lag++)
        if (score[lag] > 0.85f * top && score[lag] >= score[lag - 1] && score[lag] >= score[lag + 1]) return kRate / float(lag);
    return 0;
}

float loudness(const std::vector<float> &s)
{
    double sum = 0;
    for (size_t i = size_t(kRate); i < s.size(); i++) sum += double(s[i]) * s[i];
    return float(10 * std::log10(sum / double(s.size() - size_t(kRate)) + 1e-12));
}

int main()
{
    const std::vector<float> original = vowel();
    int failed = 0;
    const auto check = [&](bool ok, const char *what) {
        if (!ok) printf("  FAILED: %s\n", what), failed++;
    };
    struct Case { const char *name; VoiceKind kind; float semitones; };
    for (const Case &t : {Case{"clear", VoiceKind::Clear, 0}, {"deep", VoiceKind::Deep, -4}, {"high", VoiceKind::High, 6},
                          {"octave up", VoiceKind::High, 12}, {"octave down", VoiceKind::Deep, -12}, {"monster", VoiceKind::Monster, -8},
                          {"robot", VoiceKind::Robot, 0}, {"radio", VoiceKind::Radio, 0}, {"alien", VoiceKind::Alien, 3}, {"cave", VoiceKind::Cave, 0},
                          {"chipmunk", VoiceKind::Chipmunk, 10}, {"giant", VoiceKind::Giant, -9}, {"telephone", VoiceKind::Telephone, 0},
                          {"megaphone", VoiceKind::Megaphone, 0}, {"underwater", VoiceKind::Underwater, 0}, {"whisper", VoiceKind::Whisper, 0},
                          {"stadium", VoiceKind::Stadium, 0}, {"demon", VoiceKind::Demon, -10}, {"twins", VoiceKind::Twins, 3},
                          {"nervous", VoiceKind::Nervous, 0}, {"helmet", VoiceKind::Helmet, -4}, {"singing", VoiceKind::SingingRobot, 0},
                          {"glitch", VoiceKind::Glitch, 0}}) {
        std::vector<float> left = original, right = original;
        Voice voice(t.kind, t.semitones, 1, kRate, 2);
        const auto begin = std::chrono::steady_clock::now();
        for (size_t i = 0; i + 1024 <= left.size(); i += 1024) {
            float *rows[] = {&left[i], &right[i]};
            voice.run(rows, 1024);
        }
        const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - begin).count();
        const float hz = pitch(left), db = loudness(left) - loudness(original);
        printf("%-12s %6.1f Hz  %+5.1f dB  %.2f%% of one core\n", t.name, hz, db, ms / 30);
        bool finite = true;
        for (float x : left) finite = finite && std::isfinite(x) && std::fabs(x) <= 0.99f;
        check(finite, "stays within limits");
        check(left == right, "both channels are the same");
        // A whisper has none of the low tones that a vowel is made of
        check(db > (t.kind == VoiceKind::Whisper ? -12 : -9) && db < 12, "about as loud");
        if (t.kind == VoiceKind::Clear || t.kind == VoiceKind::Deep || t.kind == VoiceKind::High ||
            t.kind == VoiceKind::Chipmunk || t.kind == VoiceKind::Giant)
            check(std::fabs(hz / (140 * std::pow(2.0f, t.semitones / 12)) - 1) < 0.02f, "has the right pitch");
    }
    // Silence stays silent
    for (int kind = int(VoiceKind::Clear); kind <= int(VoiceKind::Glitch); kind++) {
        std::vector<float> quiet(48000);
        Voice voice(VoiceKind(kind), 0, 1, kRate, 1);
        float *rows[] = {quiet.data()};
        voice.run(rows, quiet.size());
        check(std::all_of(quiet.begin(), quiet.end(), [](float x) { return x == 0; }), "silence");
    }
    puts(failed ? "FAILED" : "all voices passed");
    return failed != 0;
}
