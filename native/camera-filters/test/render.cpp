// Draws a picture through a filter with the real OBS engine and saves it.
// render <plugin.so> <picture> <filter id> <settings json> <out.png> [frames] [pictures] [ms between them]
// With more than one picture, their numbers are put behind the name.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>

#include <graphics/vec4.h>
#include <obs-nix-platform.h>
#include <obs.h>
#include <X11/Xlib.h>
#include <png.h>

int main(int argc, char **argv)
{
    if (argc < 6) return 2;
    obs_set_nix_platform(OBS_NIX_PLATFORM_X11_EGL);
    obs_set_nix_platform_display(XOpenDisplay(nullptr));
    if (!obs_startup("en-US", nullptr, nullptr)) return 3;

    obs_video_info video{};
    video.graphics_module = "libobs-opengl";
    video.fps_num = 30;
    video.fps_den = 1;
    video.base_width = video.output_width = 1280;
    video.base_height = video.output_height = 720;
    video.output_format = VIDEO_FORMAT_NV12;
    video.colorspace = VIDEO_CS_709;
    video.range = VIDEO_RANGE_PARTIAL;
    if (obs_reset_video(&video) != OBS_VIDEO_SUCCESS) return 4;

    const char *plugins[] = {argv[1], "/usr/lib/x86_64-linux-gnu/obs-plugins/image-source.so"};
    for (const char *path : plugins) {
        obs_module_t *module = nullptr;
        if (obs_open_module(&module, path, "/usr/share/obs/obs-plugins/image-source") != MODULE_SUCCESS ||
            !obs_init_module(module))
            return 5;
    }

    obs_data_t *picture = obs_data_create();
    obs_data_set_string(picture, "file", argv[2]);
    obs_source_t *source = obs_source_create("image_source", "picture", picture, nullptr);
    obs_data_t *settings = obs_data_create_from_json(argv[4]);
    obs_source_t *filter = obs_source_create(argv[3], "filter", settings, nullptr);
    if (!source || !filter) return 6;
    obs_source_filter_add(source, filter);
    obs_properties_destroy(obs_source_properties(filter));
    obs_set_output_source(0, source);

    const int frames = argc > 6 ? atoi(argv[6]) : 60;
    std::this_thread::sleep_for(std::chrono::milliseconds(frames * 33));

    const uint32_t width = obs_source_get_width(source);
    const uint32_t height = obs_source_get_height(source);
    const int pictures = argc > 7 ? atoi(argv[7]) : 1;
    for (int n = 0; n < pictures; n++) {
    if (n) std::this_thread::sleep_for(std::chrono::milliseconds(argc > 8 ? atoi(argv[8]) : 70));
    const std::string name = pictures > 1 ? argv[5] + std::to_string(n) + ".png" : argv[5];
    obs_enter_graphics();
    gs_texrender_t *target = gs_texrender_create(GS_RGBA, GS_ZS_NONE);
    gs_stagesurf_t *stage = gs_stagesurface_create(width, height, GS_RGBA);
    gs_blend_state_push();
    gs_blend_function(GS_BLEND_ONE, GS_BLEND_INVSRCALPHA);
    gs_texrender_begin(target, width, height);
    vec4 back;
    vec4_set(&back, 0.0f, 0.75f, 0.35f, 1.0f); // green shows what was removed
    gs_clear(GS_CLEAR_COLOR, &back, 0, 0);
    gs_ortho(0, float(width), 0, float(height), -100, 100);
    obs_source_video_render(source);
    gs_texrender_end(target);
    gs_blend_state_pop();
    gs_stage_texture(stage, gs_texrender_get_texture(target));
    uint8_t *data;
    uint32_t stride;
    if (gs_stagesurface_map(stage, &data, &stride)) {
        png_image image{};
        image.version = PNG_IMAGE_VERSION;
        image.width = width;
        image.height = height;
        image.format = PNG_FORMAT_RGBA;
        png_image_write_to_file(&image, name.c_str(), 0, data, int(stride), nullptr);
        gs_stagesurface_unmap(stage);
    }
    gs_stagesurface_destroy(stage);
    gs_texrender_destroy(target);
    obs_leave_graphics();
    }

    printf("%s %s: %.2f ms per frame, %u slow frames\n", argv[3], argv[4],
           double(obs_get_average_frame_time_ns()) / 1e6, obs_get_lagged_frames());
    obs_set_output_source(0, nullptr);
    obs_source_filter_remove(source, filter);
    obs_source_release(filter);
    obs_source_release(source);
    obs_data_release(settings);
    obs_data_release(picture);
    obs_shutdown();
    printf("memory leaks: %ld\n", bnum_allocs());
}
