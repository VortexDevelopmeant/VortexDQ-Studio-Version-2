#include "voice-filter.hpp"

#include <memory>
#include <mutex>
#include <utility>

#include <obs-module.h>

#include "voice.hpp"

namespace
{

struct VoiceFilter
{
    std::mutex mutex; // settings change on another thread than the sound
    std::unique_ptr<Voice> voice;
};

float pitchOf(VoiceKind kind)
{
    switch (kind) {
    case VoiceKind::Deep:
        return -4;
    case VoiceKind::High:
        return 6;
    case VoiceKind::Monster:
        return -8;
    case VoiceKind::Alien:
        return 3;
    case VoiceKind::Chipmunk:
        return 10;
    case VoiceKind::Giant:
        return -9;
    case VoiceKind::Demon:
        return -10;
    case VoiceKind::Twins:
        return 3;
    case VoiceKind::Helmet:
        return -4;
    default:
        return 0;
    }
}

void update(void *data, obs_data_t *settings)
{
    auto *f = static_cast<VoiceFilter *>(data);
    const auto kind = VoiceKind(obs_data_get_int(settings, "effect"));
    const float pitch = pitchOf(kind) + float(obs_data_get_double(settings, "pitch"));
    const float amount = float(obs_data_get_int(settings, "strength")) / 100.0f;
    audio_t *audio = obs_get_audio();
    auto voice = std::make_unique<Voice>(kind, pitch, amount, float(audio_output_get_sample_rate(audio)),
                                         audio_output_get_channels(audio));
    std::lock_guard lock(f->mutex);
    f->voice = std::move(voice);
}

obs_audio_data *run(void *data, obs_audio_data *audio)
{
    auto *f = static_cast<VoiceFilter *>(data);
    std::lock_guard lock(f->mutex);
    float *channels[MAX_AV_PLANES] = {};
    const size_t count = audio_output_get_channels(obs_get_audio());
    for (size_t i = 0; i < count; i++) {
        channels[i] = reinterpret_cast<float *>(audio->data[i]);
        if (!channels[i]) return audio;
    }
    f->voice->run(channels, audio->frames);
    return audio;
}

obs_properties_t *properties(void *)
{
    obs_properties_t *p = obs_properties_create();
    obs_property_t *list = obs_properties_add_list(p, "effect", "Voice", OBS_COMBO_TYPE_LIST, OBS_COMBO_FORMAT_INT);
    const std::pair<const char *, VoiceKind> voices[] = {
        {"Clear voice (better microphone)", VoiceKind::Clear},
        {"Deep", VoiceKind::Deep},
        {"High", VoiceKind::High},
        {"Monster", VoiceKind::Monster},
        {"Robot", VoiceKind::Robot},
        {"Radio", VoiceKind::Radio},
        {"Alien", VoiceKind::Alien},
        {"Cave", VoiceKind::Cave},
        {"Chipmunk", VoiceKind::Chipmunk},
        {"Giant", VoiceKind::Giant},
        {"Demon", VoiceKind::Demon},
        {"Space helmet", VoiceKind::Helmet},
        {"Singing robot", VoiceKind::SingingRobot},
        {"Whisper", VoiceKind::Whisper},
        {"Nervous", VoiceKind::Nervous},
        {"Twins", VoiceKind::Twins},
        {"Telephone", VoiceKind::Telephone},
        {"Megaphone", VoiceKind::Megaphone},
        {"Stadium", VoiceKind::Stadium},
        {"Underwater", VoiceKind::Underwater},
        {"Broken connection", VoiceKind::Glitch},
    };
    for (const auto &[name, kind] : voices) obs_property_list_add_int(list, name, int(kind));
    obs_properties_add_float_slider(p, "pitch", "Higher or lower", -12, 12, 0.5);
    obs_properties_add_int_slider(p, "strength", "Strength (voices without another pitch)", 0, 100, 1);
    return p;
}

} // namespace

void registerVoiceFilter()
{
    obs_source_info info{};
    info.id = "vortexdq_voice";
    info.type = OBS_SOURCE_TYPE_FILTER;
    info.output_flags = OBS_SOURCE_AUDIO;
    info.get_name = [](void *) { return "Voice Effects"; };
    info.create = [](obs_data_t *settings, obs_source_t *) -> void * {
        auto *filter = new VoiceFilter();
        update(filter, settings);
        return filter;
    };
    info.destroy = [](void *data) { delete static_cast<VoiceFilter *>(data); };
    info.get_defaults = [](obs_data_t *settings) {
        obs_data_set_default_int(settings, "effect", int(VoiceKind::Clear));
        obs_data_set_default_double(settings, "pitch", 0);
        obs_data_set_default_int(settings, "strength", 100);
    };
    info.get_properties = properties;
    info.update = update;
    info.filter_audio = run;
    obs_register_source(&info);
}
