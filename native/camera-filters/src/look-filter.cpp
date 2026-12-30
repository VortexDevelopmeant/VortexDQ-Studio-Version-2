#include "look-filter.hpp"

#include <cmath>

#include <graphics/vec2.h>
#include <obs-module.h>

namespace
{

constexpr const char *kEffect = R"HLSL(
uniform float4x4 ViewProj;
uniform texture2d image;
uniform float2 size;
uniform float time;
uniform int kind;
uniform float amount;

sampler_state linearClamp {
	Filter = Linear;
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

float grey(float3 c) {
	return dot(c, float3(0.2126, 0.7152, 0.0722));
}

float noise(float2 p) {
	return frac(sin(dot(p, float2(12.9898, 78.233))) * 43758.5453);
}

float lumaAt(float2 uv) {
	return grey(image.Sample(linearClamp, uv).rgb);
}

// How much the brightness changes here
float edges(float2 uv) {
	float2 d = float2(size.y / 720.0, size.y / 720.0) / size;
	float a = lumaAt(uv + float2(-d.x, -d.y));
	float b = lumaAt(uv + float2(0.0, -d.y));
	float c = lumaAt(uv + float2(d.x, -d.y));
	float e = lumaAt(uv + float2(-d.x, 0.0));
	float f = lumaAt(uv + float2(d.x, 0.0));
	float g = lumaAt(uv + float2(-d.x, d.y));
	float h = lumaAt(uv + float2(0.0, d.y));
	float i = lumaAt(uv + float2(d.x, d.y));
	float x = c + 2.0 * f + i - a - 2.0 * e - g;
	float y = g + 2.0 * h + i - a - 2.0 * b - c;
	return sqrt(x * x + y * y);
}

float3 heat(float t) {
	float3 c = lerp(float3(0.02, 0.0, 0.2), float3(0.45, 0.0, 0.65), saturate(t * 4.0));
	c = lerp(c, float3(0.95, 0.2, 0.2), saturate(t * 4.0 - 1.0));
	c = lerp(c, float3(1.0, 0.75, 0.1), saturate(t * 4.0 - 2.0));
	return lerp(c, float3(1.0, 1.0, 0.9), saturate(t * 4.0 - 3.0));
}

float vignette(float2 uv) {
	float2 c = uv - float2(0.5, 0.5);
	return saturate(1.25 - dot(c, c) * 1.9);
}

// The picture is premultiplied. Every look keeps what is see-through see-through.
float4 PSLook(VertData v) : TARGET {
	float2 uv = v.uv;
	float4 o = image.Sample(linearClamp, uv);
	float4 look = o;
	float beat = floor(time * 12.0);
	float lines = 0.5 + 0.5 * sin(uv.y * 1500.0);

	if (kind == 1) { // old video tape
		float wobble = (noise(float2(floor(uv.y * 240.0), beat)) - 0.5) * 0.004;
		float tear = step(0.985, noise(float2(floor(uv.y * 24.0), beat))) * 0.02;
		float2 at = uv + float2(wobble + tear, 0.0);
		float r = image.Sample(linearClamp, at + float2(0.005, 0.0)).r;
		float b = image.Sample(linearClamp, at - float2(0.005, 0.0)).b;
		float4 mid = image.Sample(linearClamp, at);
		look = float4(r, mid.g, b, mid.a);
		look.rgb = lerp(look.rgb, float3(1.0, 1.0, 1.0) * grey(look.rgb), 0.25) * (0.86 + 0.14 * lines);
		look.rgb += (noise(uv * size + float2(beat, beat)) - 0.5) * 0.1 * look.a;
	} else if (kind == 2) { // glitch
		float on = step(0.55, noise(float2(floor(time * 5.0), 3.0)));
		float row = floor(uv.y * 18.0);
		float cut = step(0.72, noise(float2(row, beat))) * (noise(float2(beat, row)) - 0.5) * 0.16 * on;
		float split = 0.004 + 0.012 * on;
		float4 mid = image.Sample(linearClamp, uv + float2(cut, 0.0));
		look = float4(image.Sample(linearClamp, uv + float2(cut + split, 0.0)).r, mid.g,
		              image.Sample(linearClamp, uv + float2(cut - split, 0.0)).b, mid.a);
	} else if (kind == 3) { // pixels
		float cell = size.y / 90.0;
		look = image.Sample(linearClamp, (floor(uv * size / cell) + float2(0.5, 0.5)) * cell / size);
		look.rgb = floor(look.rgb * 8.0 + 0.5) / 8.0;
	} else if (kind == 4) { // comic
		float3 c = floor(o.rgb * 5.0 + 0.5) / 5.0;
		c = lerp(float3(1.0, 1.0, 1.0) * grey(c), c, 1.5);
		float2 dots = frac(uv * size / (size.y / 120.0)) - float2(0.5, 0.5);
		float shade = saturate(0.45 - grey(o.rgb)) * 1.1;
		c *= 1.0 - 0.5 * step(length(dots), shade);
		look.rgb = saturate(c) * (1.0 - smoothstep(0.35, 0.7, edges(uv)));
	} else if (kind == 5) { // neon
		float e = saturate(edges(uv) * 1.6);
		float3 c = 0.5 + 0.5 * cos(float3(0.0, 2.1, 4.2) + uv.x * 5.0 + uv.y * 3.0 + time);
		look.rgb = o.rgb * 0.16 + c * e * 1.4;
	} else if (kind == 6) { // night vision
		float l = saturate(grey(o.rgb) * 1.7 + 0.04) + (noise(uv * size + float2(beat, beat)) - 0.5) * 0.14;
		look.rgb = float3(0.15, 1.0, 0.25) * l * (0.85 + 0.15 * lines) * vignette(uv);
	} else if (kind == 7) { // heat camera
		look.rgb = heat(saturate(grey(o.rgb) * 1.15));
	} else if (kind == 8) { // old film
		float l = grey(o.rgb) * (0.94 + 0.06 * noise(float2(beat, 1.0)));
		l += (noise(uv * size + float2(beat, beat)) - 0.5) * 0.12;
		float scratch = step(0.9992, noise(float2(floor(uv.x * 700.0), beat))) * 0.35;
		look.rgb = (float3(1.08, 0.94, 0.74) * l + scratch) * vignette(uv);
	} else if (kind == 9) { // mirror
		look = image.Sample(linearClamp, float2(0.5 - abs(uv.x - 0.5), uv.y));
	} else if (kind == 10) { // dream
		float4 sum = float4(0.0, 0.0, 0.0, 0.0);
		for (int i = 0; i < 16; i++) {
			float turn = float(i) * 2.4;
			float2 way = float2(cos(turn), sin(turn)) * sqrt(float(i) + 0.5) * 0.006;
			sum += image.Sample(linearClamp, uv + way * float2(size.y / size.x, 1.0));
		}
		float3 glow = sum.rgb / 16.0;
		look.rgb = 1.0 - (1.0 - saturate(o.rgb)) * (1.0 - glow * float3(0.62, 0.48, 0.6));
	}

	look.rgb = clamp(look.rgb, float3(0.0, 0.0, 0.0), float3(1.0, 1.0, 1.0) * look.a);
	return lerp(o, look, amount);
}

technique Draw {
	pass {
		vertex_shader = VSDefault(v);
		pixel_shader = PSLook(v);
	}
}
)HLSL";

struct LookFilter
{
    obs_source_t *source = nullptr;
    gs_effect_t *effect = nullptr;
    int kind = 1;
    float amount = 1.0f;
    float time = 0.0f;
};

void update(void *data, obs_data_t *settings)
{
    auto *f = static_cast<LookFilter *>(data);
    f->kind = int(obs_data_get_int(settings, "effect"));
    f->amount = float(obs_data_get_int(settings, "strength")) / 100.0f;
}

void *create(obs_data_t *settings, obs_source_t *source)
{
    auto *f = new LookFilter();
    f->source = source;
    char *error = nullptr;
    obs_enter_graphics();
    f->effect = gs_effect_create(kEffect, "vortexdq-camera-effects", &error);
    obs_leave_graphics();
    if (!f->effect) blog(LOG_ERROR, "[vortexdq-camera-filters] camera effects: %s", error ? error : "unknown error");
    bfree(error);
    update(f, settings);
    return f;
}

void destroy(void *data)
{
    auto *f = static_cast<LookFilter *>(data);
    obs_enter_graphics();
    gs_effect_destroy(f->effect);
    obs_leave_graphics();
    delete f;
}

void render(void *data, gs_effect_t *)
{
    auto *f = static_cast<LookFilter *>(data);
    obs_source_t *target = obs_filter_get_target(f->source);
    const uint32_t width = target ? obs_source_get_base_width(target) : 0;
    const uint32_t height = target ? obs_source_get_base_height(target) : 0;
    if (!f->effect || !width || !height ||
        !obs_source_process_filter_begin(f->source, GS_RGBA, OBS_NO_DIRECT_RENDERING)) {
        obs_source_skip_video_filter(f->source);
        return;
    }
    vec2 size;
    vec2_set(&size, float(width), float(height));
    gs_effect_set_vec2(gs_effect_get_param_by_name(f->effect, "size"), &size);
    gs_effect_set_float(gs_effect_get_param_by_name(f->effect, "time"), f->time);
    gs_effect_set_int(gs_effect_get_param_by_name(f->effect, "kind"), f->kind);
    gs_effect_set_float(gs_effect_get_param_by_name(f->effect, "amount"), f->amount);
    gs_blend_state_push();
    gs_blend_function(GS_BLEND_ONE, GS_BLEND_INVSRCALPHA);
    obs_source_process_filter_end(f->source, f->effect, width, height);
    gs_blend_state_pop();
}

obs_properties_t *properties(void *)
{
    obs_properties_t *p = obs_properties_create();
    obs_property_t *list = obs_properties_add_list(p, "effect", "Effect", OBS_COMBO_TYPE_LIST, OBS_COMBO_FORMAT_INT);
    // The numbers are saved with the scene and used in the effect
    const char *names[] = {"Old video tape", "Glitch",      "Pixels",   "Comic",  "Neon",
                           "Night vision",   "Heat camera", "Old film", "Mirror", "Dream"};
    long long number = 1;
    for (const char *name : names) obs_property_list_add_int(list, name, number++);
    obs_properties_add_int_slider(p, "strength", "Strength", 0, 100, 1);
    return p;
}

} // namespace

void registerLookFilter()
{
    obs_source_info info{};
    info.id = "vortexdq_camera_effects";
    info.type = OBS_SOURCE_TYPE_FILTER;
    info.output_flags = OBS_SOURCE_VIDEO;
    info.get_name = [](void *) { return "Camera Effects"; };
    info.create = create;
    info.destroy = destroy;
    info.get_defaults = [](obs_data_t *settings) {
        obs_data_set_default_int(settings, "effect", 1);
        obs_data_set_default_int(settings, "strength", 100);
    };
    info.get_properties = properties;
    info.update = update;
    info.video_tick = [](void *data, float seconds) {
        auto *f = static_cast<LookFilter *>(data);
        f->time = std::fmod(f->time + seconds, 600.0f);
    };
    info.video_render = render;
    obs_register_source(&info);
}
