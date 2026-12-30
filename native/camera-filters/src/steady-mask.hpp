#pragma once

#include <utility>

#include <obs-module.h>

/**
 * Evens out the outline of a person over time. Small changes from one frame to the next are noise and
 * come through slowly, big ones are movement and come through at once.
 */
class SteadyMask final
{
public:
    SteadyMask() = default;
    SteadyMask(const SteadyMask &) = delete;
    SteadyMask &operator=(const SteadyMask &) = delete;

    ~SteadyMask()
    {
        gs_texture_destroy(before_);
        gs_texture_destroy(after_);
        gs_effect_destroy(effect_);
    }

    /** Call this once per frame, with blending off. Returns `now` itself if the graphics card refuses. */
    gs_texture_t *next(gs_texture_t *now)
    {
        const uint32_t width = gs_texture_get_width(now);
        const uint32_t height = gs_texture_get_height(now);
        const bool first = !tried_;
        if (first) create(width, height);
        if (!effect_ || !before_ || !after_) return now;

        gs_set_render_target_with_color_space(after_, nullptr, GS_CS_SRGB);
        gs_ortho(0.0f, float(width), 0.0f, float(height), -100.0f, 100.0f);
        gs_set_viewport(0, 0, int(width), int(height));
        gs_effect_set_texture(gs_effect_get_param_by_name(effect_, "image"), now);
        gs_effect_set_texture(gs_effect_get_param_by_name(effect_, "before"), first ? now : before_);
        while (gs_effect_loop(effect_, "Draw")) gs_draw_sprite(now, 0, width, height);
        std::swap(before_, after_);
        return before_;
    }

private:
    void create(uint32_t width, uint32_t height)
    {
        tried_ = true;
        char *error = nullptr;
        effect_ = gs_effect_create(kEffect, "vortexdq-steady-mask", &error);
        if (!effect_) blog(LOG_ERROR, "[vortexdq-camera-filters] steady mask: %s", error ? error : "unknown error");
        bfree(error);
        before_ = gs_texture_create(width, height, GS_R8, 1, nullptr, GS_RENDER_TARGET);
        after_ = gs_texture_create(width, height, GS_R8, 1, nullptr, GS_RENDER_TARGET);
    }

    static constexpr const char *kEffect = R"HLSL(
uniform float4x4 ViewProj;
uniform texture2d image;
uniform texture2d before;

sampler_state pointClamp {
	Filter = Point;
	AddressU = Clamp;
	AddressV = Clamp;
};

struct VertData {
	float4 pos : POSITION;
	float2 uv : TEXCOORD0;
};

VertData VSDefault(VertData v) {
	VertData o;
	o.pos = mul(float4(v.pos.xyz, 1.0), ViewProj);
	o.uv = v.uv;
	return o;
}

float4 PSSteady(VertData v) : TARGET {
	float now = image.Sample(pointClamp, v.uv).r;
	float old = before.Sample(pointClamp, v.uv).r;
	float m = lerp(old, now, lerp(0.3, 1.0, smoothstep(0.1, 0.45, abs(now - old))));
	return float4(m, m, m, 1.0);
}

technique Draw {
	pass {
		vertex_shader = VSDefault(v);
		pixel_shader = PSSteady(v);
	}
}
)HLSL";

    bool tried_ = false;
    gs_effect_t *effect_ = nullptr;
    gs_texture_t *before_ = nullptr;
    gs_texture_t *after_ = nullptr;
};
