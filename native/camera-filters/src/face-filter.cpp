#include "face-filter.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <condition_variable>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include <graphics/vec2.h>
#include <graphics/vec4.h>
#include <obs-module.h>

#include "face-detector.hpp"
#include "face-effect.hpp"

namespace
{

constexpr size_t kMaxFaces = 3;
/** Enough to find a face that takes up a twelfth of the picture, in a few milliseconds */
constexpr uint32_t kSearchWidth = 288;
constexpr float kKeepSeconds = 0.35f; // stays this long after a face is lost
constexpr float kFadeSeconds = 0.12f;

struct Tracked
{
    Face face{};
    float sinceSeen = 0;
    float visible = 0;
};

float distance(Point a, Point b)
{
    return std::hypot(a.x - b.x, a.y - b.y);
}

Point middle(Point a, Point b)
{
    return {(a.x + b.x) / 2, (a.y + b.y) / 2};
}

/** The eyes come closer together when a head turns, and the mouth when it nods. One of them stays. */
float sizeOf(const Face &f)
{
    const float toMouth = distance(middle(f.leftEye, f.rightEye), middle(f.leftMouth, f.rightMouth));
    return std::max({distance(f.leftEye, f.rightEye), toMouth * 0.88f, 1.0f});
}

/** Stands still when the face does, and follows without delay when it moves */
void follow(Face &f, const Face &to, float size)
{
    Point *points[] = {&f.leftEye, &f.rightEye, &f.nose, &f.leftMouth, &f.rightMouth};
    const Point *targets[] = {&to.leftEye, &to.rightEye, &to.nose, &to.leftMouth, &to.rightMouth};
    for (int i = 0; i < 5; i++) {
        const float moved = distance(*points[i], *targets[i]) / size;
        const float k = std::clamp(0.2f + moved * 9.0f, 0.2f, 1.0f);
        points[i]->x += (targets[i]->x - points[i]->x) * k;
        points[i]->y += (targets[i]->y - points[i]->y) * k;
    }
}

/** The numbers are in the drawing code: 20 to 29 reshape the face, the others put something on it */
const char *shapesOf(int kind)
{
    if (kind >= 50) return kFaceShapes50;
    if (kind >= 40) return kFaceShapes40;
    if (kind >= 30) return kFaceShapes30;
    return kind >= 20 ? kFaceNoShapes : kFaceShapes;
}

class FaceFilter
{
public:
    explicit FaceFilter(obs_source_t *source) : source_(source)
    {
        obs_enter_graphics();
        small_ = gs_texrender_create(GS_BGRA, GS_ZS_NONE);
        obs_leave_graphics();

        if (canDetectFaces()) {
            worker_ = std::thread([this] { work(); });
        } else {
            blog(LOG_WARNING, "[vortexdq-camera-filters] this processor can not find faces (AVX2)");
        }
    }

    ~FaceFilter()
    {
        {
            std::lock_guard lock(mutex_);
            stopping_ = true;
        }
        wake_.notify_one();
        if (worker_.joinable()) worker_.join();

        obs_enter_graphics();
        gs_effect_destroy(effect_);
        gs_texrender_destroy(small_);
        gs_stagesurface_destroy(stage_);
        obs_leave_graphics();
    }

    void update(obs_data_t *settings)
    {
        const int kind = int(obs_data_get_int(settings, "effect"));
        const char *shapes = shapesOf(kind);
        // Drawing waits, so it never has a filter without its shapes
        obs_enter_graphics();
        kind_ = kind;
        amount_ = float(obs_data_get_int(settings, "strength")) / 100;
        if (shapes != shapes_) {
            shapes_ = shapes;
            gs_effect_destroy(effect_);
            const std::string code = std::string(kFaceStart) + shapes + kFaceEnd;
            char *error = nullptr;
            effect_ = gs_effect_create(code.c_str(), nullptr, &error);
            if (!effect_) blog(LOG_ERROR, "[vortexdq-camera-filters] face effect: %s", error ? error : "unknown error");
            bfree(error);
        }
        obs_leave_graphics();
    }

    void tick(float seconds)
    {
        ticked_ = true;
        // Starts again after ten minutes: big numbers would make the movement rough
        time_ = std::fmod(time_ + seconds, 600.0f);
        std::optional<std::vector<Face>> found;
        {
            std::lock_guard lock(mutex_);
            found.swap(found_);
        }
        if (found) match(*found);

        for (Tracked &t : tracked_) {
            t.sinceSeen += seconds;
            const float step = seconds / kFadeSeconds;
            t.visible = std::clamp(t.visible + (t.sinceSeen < kKeepSeconds ? step : -step), 0.0f, 1.0f);
        }
    }

    void render()
    {
        obs_source_t *target = obs_filter_get_target(source_);
        obs_source_t *parent = obs_filter_get_parent(source_);
        const uint32_t width = target ? obs_source_get_base_width(target) : 0;
        const uint32_t height = target ? obs_source_get_base_height(target) : 0;
        if (!parent || !width || !height || !effect_ || !worker_.joinable()) {
            obs_source_skip_video_filter(source_);
            return;
        }

        if (ticked_) { // the same frame can be drawn several times: preview, stream, filter window
            ticked_ = false;
            search(target, parent, width, height);
        }

        if (!obs_source_process_filter_begin(source_, GS_RGBA, OBS_NO_DIRECT_RENDERING)) return;
        setParams(float(width), float(height));
        gs_blend_state_push();
        gs_blend_function(GS_BLEND_ONE, GS_BLEND_INVSRCALPHA);
        obs_source_process_filter_end(source_, effect_, width, height);
        gs_blend_state_pop();
    }

private:
    /** Hands a small copy of the picture to the worker, one frame later so the graphics card never waits */
    void search(obs_source_t *target, obs_source_t *parent, uint32_t width, uint32_t height)
    {
        if (staged_) {
            bool idle = false;
            {
                std::lock_guard lock(mutex_);
                idle = !busy_;
            }
            if (!idle) return;

            uint8_t *data = nullptr;
            uint32_t stride = 0;
            if (gs_stagesurface_map(stage_, &data, &stride)) {
                const uint32_t w = gs_stagesurface_get_width(stage_);
                const uint32_t h = gs_stagesurface_get_height(stage_);
                std::lock_guard lock(mutex_);
                picture_.resize(size_t(w) * h * 4);
                for (uint32_t y = 0; y < h; y++)
                    std::copy_n(data + size_t(y) * stride, size_t(w) * 4, picture_.data() + size_t(y) * w * 4);
                pictureWidth_ = w;
                pictureHeight_ = h;
                scale_ = stagedScale_;
                busy_ = true;
                gs_stagesurface_unmap(stage_);
            }
            wake_.notify_one();
            staged_ = false;
        }

        const float longest = float(std::max(width, height));
        const float scale = std::min(1.0f, float(kSearchWidth) / longest);
        const uint32_t w = std::max(32u, uint32_t(float(width) * scale));
        const uint32_t h = std::max(32u, uint32_t(float(height) * scale));

        gs_texrender_reset(small_);
        gs_blend_state_push();
        gs_blend_function(GS_BLEND_ONE, GS_BLEND_ZERO);
        const bool drawn = gs_texrender_begin(small_, w, h);
        if (drawn) {
            vec4 black;
            vec4_zero(&black);
            gs_clear(GS_CLEAR_COLOR, &black, 0.0f, 0);
            gs_ortho(0.0f, float(width), 0.0f, float(height), -100.0f, 100.0f);
            const uint32_t flags = obs_source_get_output_flags(target);
            const bool simple = !(flags & (OBS_SOURCE_CUSTOM_DRAW | OBS_SOURCE_ASYNC));
            if (target == parent && simple)
                obs_source_default_render(target);
            else
                obs_source_video_render(target);
            gs_texrender_end(small_);
        }
        gs_blend_state_pop();
        if (!drawn) return;

        if (!stage_ || gs_stagesurface_get_width(stage_) != w || gs_stagesurface_get_height(stage_) != h) {
            gs_stagesurface_destroy(stage_);
            stage_ = gs_stagesurface_create(w, h, GS_BGRA);
        }
        if (!stage_) return;
        gs_stage_texture(stage_, gs_texrender_get_texture(small_));
        stagedScale_ = {float(width) / float(w), float(height) / float(h)};
        staged_ = true;
    }

    void work()
    {
        std::vector<uint8_t> picture;
        while (true) {
            uint32_t w = 0;
            uint32_t h = 0;
            Point scale;
            {
                std::unique_lock lock(mutex_);
                wake_.wait(lock, [this] { return stopping_ || busy_; });
                if (stopping_) return;
                picture.swap(picture_);
                w = pictureWidth_;
                h = pictureHeight_;
                scale = scale_;
            }

            std::vector<Face> faces = detectFaces(picture.data(), w, h, w * 4);
            for (Face &f : faces) {
                for (Point *p : {&f.leftEye, &f.rightEye, &f.nose, &f.leftMouth, &f.rightMouth}) {
                    p->x *= scale.x;
                    p->y *= scale.y;
                }
            }

            std::lock_guard lock(mutex_);
            found_ = std::move(faces);
            busy_ = false;
        }
    }

    /** Keeps every face in its own place, so filters do not jump from one person to another */
    void match(const std::vector<Face> &faces)
    {
        std::array<bool, kMaxFaces> taken{};
        std::vector<const Face *> fresh;
        for (const Face &f : faces) {
            int best = -1;
            float bestDistance = 1.5f;
            for (size_t i = 0; i < kMaxFaces; i++) {
                if (taken[i] || tracked_[i].visible <= 0) continue;
                const float size = std::max(sizeOf(f), sizeOf(tracked_[i].face));
                const float d = distance(tracked_[i].face.nose, f.nose) / size;
                if (d < bestDistance) {
                    best = int(i);
                    bestDistance = d;
                }
            }
            if (best < 0) {
                fresh.push_back(&f);
                continue;
            }
            taken[size_t(best)] = true;
            follow(tracked_[size_t(best)].face, f, sizeOf(f));
            tracked_[size_t(best)].sinceSeen = 0;
        }
        for (const Face *f : fresh) {
            for (size_t i = 0; i < kMaxFaces; i++) {
                if (taken[i] || tracked_[i].visible > 0) continue;
                taken[i] = true;
                tracked_[i] = {*f, 0, 0.01f};
                break;
            }
        }
    }

    void setVec4(const std::string &name, float x, float y, float z, float w)
    {
        vec4 value;
        vec4_set(&value, x, y, z, w);
        gs_effect_set_vec4(gs_effect_get_param_by_name(effect_, name.c_str()), &value);
    }

    void setParams(float width, float height)
    {
        vec2 size;
        vec2_set(&size, width, height);
        gs_effect_set_vec2(gs_effect_get_param_by_name(effect_, "size"), &size);
        gs_effect_set_int(gs_effect_get_param_by_name(effect_, "kind"), kind_);
        gs_effect_set_float(gs_effect_get_param_by_name(effect_, "amount"), amount_);
        gs_effect_set_float(gs_effect_get_param_by_name(effect_, "time"), time_);

        for (size_t i = 0; i < kMaxFaces; i++) {
            const Face &f = tracked_[i].face;
            const std::string n = std::to_string(i + 1);
            const Point center = middle(f.leftEye, f.rightEye);
            const float unit = sizeOf(f);
            const float angle = std::atan2(f.rightEye.y - f.leftEye.y, f.rightEye.x - f.leftEye.x);
            const float ax = std::cos(angle) / unit;
            const float ay = std::sin(angle) / unit;
            const auto local = [&](Point p) {
                const float x = p.x - center.x;
                const float y = p.y - center.y;
                return Point{x * ax + y * ay, y * ax - x * ay};
            };
            const Point nose = local(f.nose);
            const Point mouth = local(middle(f.leftMouth, f.rightMouth));
            setVec4("at" + n, center.x, center.y, ax, ay);
            setVec4("parts" + n, nose.x, nose.y, mouth.x, mouth.y);
            setVec4("more" + n, tracked_[i].visible, 1.5f / unit, 0, 0);
        }
    }

    obs_source_t *source_;
    gs_effect_t *effect_ = nullptr;
    gs_texrender_t *small_ = nullptr;
    gs_stagesurf_t *stage_ = nullptr;
    bool staged_ = false;
    Point stagedScale_;
    bool ticked_ = false;
    int kind_ = 1;
    const char *shapes_ = nullptr;
    float time_ = 0;
    float amount_ = 0.6f;
    std::array<Tracked, kMaxFaces> tracked_{};

    std::thread worker_;
    std::mutex mutex_; // guards everything below
    std::condition_variable wake_;
    bool stopping_ = false;
    bool busy_ = false;
    std::vector<uint8_t> picture_;
    uint32_t pictureWidth_ = 0;
    uint32_t pictureHeight_ = 0;
    Point scale_;
    std::optional<std::vector<Face>> found_;
};

obs_properties_t *properties(void *)
{
    obs_properties_t *p = obs_properties_create();
    obs_property_t *list = obs_properties_add_list(p, "effect", "Filter", OBS_COMBO_TYPE_LIST, OBS_COMBO_FORMAT_INT);
    // The numbers are saved with the scene and used in the effect: 20 to 29 reshape the face
    const std::pair<const char *, int> effects[] = {
        {"Sunglasses", 1}, {"Dog", 2},        {"Cat", 3},   {"Bunny", 4},     {"Crown", 5},  {"Moustache", 6},
        {"Heart eyes", 7}, {"Clown", 8},      {"Santa hat", 9}, {"Devil horns", 10}, {"Halo", 11}, {"Party hat", 12},
        {"Round glasses", 13}, {"Pirate", 14}, {"Cowboy", 30}, {"Wizard", 31}, {"Flower crown", 32},
        {"Viking", 33}, {"3D glasses", 34}, {"Pixel glasses", 35}, {"Ninja", 36}, {"Superhero", 37}, {"Vampire", 40},
        {"Panda", 41}, {"Fox", 42}, {"Pig", 43}, {"Unicorn", 44}, {"Tears", 45}, {"Blush", 46}, {"Headphones", 47},
        {"Skull", 50}, {"Beard", 51}, {"Gentleman", 52}, {"Laser eyes", 53}, {"Fire eyes", 54}, {"Big eyes", 20}, {"Big mouth", 21}, {"Alien", 22}, {"Funhouse", 23},
        {"Tiny face", 24}, {"Swirl", 25}, {"Big nose", 26}, {"Long chin", 27}, {"Wide face", 28}, {"Thin face", 29},
    };
    for (const auto &[name, value] : effects) obs_property_list_add_int(list, name, value);
    obs_properties_add_int_slider(p, "strength", "Strength (filters that reshape the face)", 0, 100, 1);
    return p;
}

} // namespace

void registerFaceFilter()
{
    obs_source_info info{};
    info.id = "vortexdq_face_filter";
    info.type = OBS_SOURCE_TYPE_FILTER;
    info.output_flags = OBS_SOURCE_VIDEO;
    info.get_name = [](void *) { return "Face Filters"; };
    info.create = [](obs_data_t *settings, obs_source_t *source) -> void * {
        auto *filter = new FaceFilter(source);
        filter->update(settings);
        return filter;
    };
    info.destroy = [](void *data) { delete static_cast<FaceFilter *>(data); };
    info.get_defaults = [](obs_data_t *settings) {
        obs_data_set_default_int(settings, "effect", 1);
        obs_data_set_default_int(settings, "strength", 60);
    };
    info.get_properties = properties;
    info.update = [](void *data, obs_data_t *settings) { static_cast<FaceFilter *>(data)->update(settings); };
    info.video_tick = [](void *data, float seconds) { static_cast<FaceFilter *>(data)->tick(seconds); };
    info.video_render = [](void *data, gs_effect_t *) { static_cast<FaceFilter *>(data)->render(); };
    obs_register_source(&info);
}
