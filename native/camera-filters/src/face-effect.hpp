#pragma once

// Draws everything in the coordinates of a face: (0, 0) is between the eyes, the eyes are at
// x = -0.5 and 0.5, and y points to the chin. Colours are premultiplied, like OBS gives them.
inline const char *const kFaceStart = R"HLSL(
uniform float4x4 ViewProj;
uniform texture2d image;
uniform float2 size;
uniform int kind;
uniform float amount;
uniform float time;
// x, y, and the direction from the left to the right eye divided by the size of the face
uniform float4 at1;
uniform float4 at2;
uniform float4 at3;
// nose and mouth
uniform float4 parts1;
uniform float4 parts2;
uniform float4 parts3;
// how visible, and the size of a pixel
uniform float4 more1;
uniform float4 more2;
uniform float4 more3;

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

float2 turn(float2 p, float angle) {
	float s = sin(angle);
	float c = cos(angle);
	return float2(p.x * c + p.y * s, p.y * c - p.x * s);
}

float ellipse(float2 p, float2 r) {
	float k = length(p / r);
	return (k - 1.0) * min(r.x, r.y);
}

float box(float2 p, float2 b, float r) {
	float2 q = abs(p) - b + float2(r, r);
	return length(max(q, float2(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r;
}

float segment(float2 p, float2 a, float2 b, float r) {
	float2 pa = p - a;
	float2 ba = b - a;
	return length(pa - ba * saturate(dot(pa, ba) / dot(ba, ba))) - r;
}

// Triangle that stands on y = 0, with its top at -h
float spike(float2 p, float w, float h) {
	float2 n = normalize(float2(h, w));
	return max(dot(float2(abs(p.x) - w, p.y), float2(n.x, -n.y)), p.y);
}

float heart(float2 p) {
	p = float2(abs(p.x), 0.5 - p.y);
	if (p.y + p.x > 1.0) {
		return length(p - float2(0.25, 0.75)) - 0.35355;
	}
	float2 a = p - float2(0.0, 1.0);
	float m = 0.5 * max(p.x + p.y, 0.0);
	float2 b = p - float2(m, m);
	return sqrt(min(dot(a, a), dot(b, b))) * sign(p.x - p.y);
}

// Puts a colour over what is there. d is the distance to the edge of the shape.
float4 paint(float4 under, float d, float3 color, float alpha, float px) {
	float a = saturate(0.5 - d / px) * alpha;
	return float4(color * a, a) + under * (1.0 - a);
}
)HLSL";

// Everything below becomes one effect: the start, one set of shapes, and the end. Only the set that is
// used is compiled, so choosing a filter is quick.
inline const char *const kFaceShapes = R"HLSL(
float4 sunglasses(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x), p.y);
	float lens = box(q - float2(0.56, 0.08), float2(0.45, 0.33), 0.2);
	o = paint(o, segment(q, float2(0.95, -0.1), float2(1.35, -0.16), 0.05), float3(0.05, 0.05, 0.06), 1.0, px);
	o = paint(o, segment(q, float2(0.0, -0.06), float2(0.2, -0.06), 0.045), float3(0.05, 0.05, 0.06), 1.0, px);
	o = paint(o, lens - 0.045, float3(0.05, 0.05, 0.06), 1.0, px);
	float shade = saturate((p.y + 0.25) / 0.65);
	o = paint(o, lens, lerp(float3(0.03, 0.04, 0.1), float3(0.35, 0.12, 0.4), shade), 0.93, px);
	float2 g = float2(p.x < 0.0 ? p.x + 0.56 : p.x - 0.56, p.y - 0.08);
	float shine = max(abs(g.x + g.y * 0.7 + 0.12) - 0.05, lens + 0.05);
	return paint(o, shine, float3(1.0, 1.0, 1.0), 0.28, px);
}

float4 dog(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	float2 q = float2(abs(p.x), p.y);
	float2 ear = turn(q - float2(1.12, -0.72), -0.35);
	o = paint(o, ellipse(ear, float2(0.36, 0.78)), float3(0.36, 0.21, 0.12), 1.0, px);
	o = paint(o, ellipse(ear - float2(-0.02, 0.12), float2(0.21, 0.55)), float3(0.62, 0.40, 0.30), 1.0, px);
	float2 t = p - mouth - float2(0.0, 0.34);
	o = paint(o, box(t, float2(0.2, 0.36), 0.2), float3(0.93, 0.38, 0.45), 1.0, px);
	o = paint(o, box(t + float2(0.0, 0.08), float2(0.012, 0.2), 0.01), float3(0.75, 0.24, 0.32), 1.0, px);
	float2 n = p - nose;
	o = paint(o, ellipse(n, float2(0.31, 0.22)), float3(0.08, 0.06, 0.06), 1.0, px);
	o = paint(o, ellipse(n + float2(0.09, 0.09), float2(0.08, 0.04)), float3(1.0, 1.0, 1.0), 0.6, px);
	float2 s = float2(abs(n.x), n.y);
	o = paint(o, length(s - float2(0.48, 0.18)) - 0.025, float3(0.15, 0.1, 0.08), 0.8, px);
	o = paint(o, length(s - float2(0.62, 0.27)) - 0.025, float3(0.15, 0.1, 0.08), 0.8, px);
	return paint(o, length(s - float2(0.46, 0.33)) - 0.025, float3(0.15, 0.1, 0.08), 0.8, px);
}

float4 cat(float4 o, float2 p, float2 nose, float px) {
	float2 q = float2(abs(p.x), p.y);
	float2 ear = turn(q - float2(0.78, -1.08), 0.32);
	o = paint(o, spike(ear, 0.42, 0.85) - 0.05, float3(0.13, 0.12, 0.15), 1.0, px);
	o = paint(o, spike(ear + float2(0.0, 0.06), 0.24, 0.52) - 0.03, float3(0.95, 0.55, 0.65), 1.0, px);
	float2 n = p - nose;
	float2 s = float2(abs(n.x), n.y);
	o = paint(o, segment(s, float2(0.5, 0.06), float2(1.3, -0.08), 0.014), float3(0.95, 0.95, 0.97), 0.95, px);
	o = paint(o, segment(s, float2(0.5, 0.15), float2(1.34, 0.17), 0.014), float3(0.95, 0.95, 0.97), 0.95, px);
	o = paint(o, segment(s, float2(0.5, 0.24), float2(1.26, 0.41), 0.014), float3(0.95, 0.95, 0.97), 0.95, px);
	o = paint(o, spike(float2(n.x, -n.y - 0.1), 0.17, 0.17) - 0.05, float3(0.95, 0.45, 0.55), 1.0, px);
	return paint(o, ellipse(n + float2(0.06, 0.08), float2(0.05, 0.025)), float3(1.0, 1.0, 1.0), 0.6, px);
}

float4 bunny(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	float2 q = float2(abs(p.x), p.y);
	float2 ear = turn(q - float2(0.52, -1.98), 0.14);
	o = paint(o, ellipse(ear, float2(0.31, 1.0)), float3(0.97, 0.95, 0.96), 1.0, px);
	o = paint(o, ellipse(ear - float2(0.0, 0.08), float2(0.16, 0.76)), float3(0.98, 0.70, 0.78), 1.0, px);
	float2 n = p - nose;
	o = paint(o, ellipse(n, float2(0.17, 0.12)), float3(0.98, 0.55, 0.66), 1.0, px);
	float2 t = float2(abs(p.x - mouth.x), p.y - mouth.y);
	o = paint(o, box(t - float2(0.095, 0.14), float2(0.09, 0.15), 0.04) - 0.012, float3(0.55, 0.5, 0.5), 1.0, px);
	return paint(o, box(t - float2(0.095, 0.14), float2(0.09, 0.15), 0.04), float3(1.0, 1.0, 0.98), 1.0, px);
}

float4 crown(float4 o, float2 p, float px) {
	float2 q = p - float2(0.0, -1.3);
	float bend = q.x * q.x * 0.09;
	q.y += bend;
	float slot = clamp(floor(q.x / 0.5 + 0.5), -2.0, 2.0);
	float2 c = float2(q.x - slot * 0.5, q.y + 0.2);
	float tall = 0.62 - abs(slot) * 0.06;
	float shape = min(box(q, float2(1.25, 0.24), 0.05), spike(c, 0.25, tall));
	float3 gold = lerp(float3(1.0, 0.86, 0.35), float3(0.83, 0.55, 0.1), saturate(q.y * 1.2 + 0.6));
	o = paint(o, shape - 0.02, float3(0.55, 0.34, 0.05), 1.0, px);
	o = paint(o, shape, gold, 1.0, px);
	o = paint(o, length(c + float2(0.0, tall)) - 0.085, float3(1.0, 0.92, 0.6), 1.0, px);
	float3 gem = abs(slot) < 0.5 ? float3(0.85, 0.1, 0.2)
	                             : (abs(slot) < 1.5 ? float3(0.12, 0.4, 0.9) : float3(0.1, 0.65, 0.35));
	o = paint(o, ellipse(c - float2(0.0, 0.2), float2(0.13, 0.11)), gem, 1.0, px);
	return paint(o, ellipse(c - float2(-0.04, 0.16), float2(0.035, 0.025)), float3(1.0, 1.0, 1.0), 0.8, px);
}

float4 moustache(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	float2 c = lerp(nose, mouth, 0.6);
	float2 q = float2(abs(p.x - c.x), p.y - c.y);
	float x = saturate(q.x / 0.85);
	float middle = 0.06 * sin(x * 3.6) - 0.34 * x * x * x;
	float thick = 0.17 * sqrt(saturate(1.0 - x)) * (0.72 + 0.5 * sin(x * 2.6)) * saturate(0.55 + q.x * 4.0);
	float d = max(abs(q.y - middle) - thick, q.x - 0.85);
	o = paint(o, d * 0.8, float3(0.17, 0.09, 0.05), 1.0, px);
	float hair = 0.5 + 0.5 * sin((q.y - middle) * 110.0 + q.x * 14.0);
	return paint(o, (d + 0.03) * 0.8, float3(0.36, 0.21, 0.12), hair * 0.35, px);
}

float4 hearts(float4 o, float2 p, float px) {
	float2 q = float2(p.x < 0.0 ? p.x + 0.5 : p.x - 0.5, p.y - 0.03);
	float d = heart(q / 0.82) * 0.82;
	o = paint(o, d - 0.03, float3(0.65, 0.02, 0.12), 1.0, px);
	o = paint(o, d, lerp(float3(1.0, 0.32, 0.42), float3(0.88, 0.05, 0.2), saturate(q.y + 0.5)), 1.0, px);
	return paint(o, ellipse(turn(q + float2(0.17, 0.17), -0.6), float2(0.1, 0.055)), float3(1.0, 1.0, 1.0), 0.75, px);
}

float4 clown(float4 o, float2 p, float2 nose, float px) {
	float2 q = float2(abs(p.x), p.y);
	o = paint(o, ellipse(q - float2(0.72, 0.68), float2(0.24, 0.19)), float3(0.95, 0.3, 0.35), 0.55, px + 0.08);
	o = paint(o, box(q - float2(0.5, 0.0), float2(0.06, 0.46), 0.05), float3(0.15, 0.45, 0.95), 0.75, px);
	float2 n = p - nose;
	float light = saturate(1.0 - length(n + float2(0.1, 0.1)) * 1.9);
	o = paint(o, length(n) - 0.32, lerp(float3(0.7, 0.02, 0.05), float3(1.0, 0.25, 0.22), light), 1.0, px);
	return paint(o, ellipse(n + float2(0.11, 0.13), float2(0.07, 0.045)), float3(1.0, 1.0, 1.0), 0.8, px);
}

float4 santa(float4 o, float2 p, float px) {
	float2 q = p - float2(0.0, -1.2);
	q.y += q.x * q.x * 0.08;
	float2 c = q;
	c.x -= 0.55 * saturate(-q.y / 1.5) * saturate(-q.y / 1.5);
	float shade = saturate(0.75 - c.x * 0.35);
	o = paint(o, max(spike(c, 1.08, 1.75) - 0.06, q.y), float3(0.85, 0.07, 0.1) * shade, 1.0, px);
	o = paint(o, length(q - float2(0.62, -1.75)) - 0.24, float3(0.97, 0.97, 1.0), 1.0, px);
	float fur = 0.03 * sin(q.x * 16.0) * sin(q.x * 9.0 + 1.0);
	return paint(o, box(q, float2(1.28, 0.23 + fur), 0.2), float3(0.97, 0.97, 1.0), 1.0, px);
}

float4 devil(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x), p.y) - float2(0.72, -1.05);
	float up = saturate(-q.y / 0.85);
	q.x -= 0.42 * up * up - 0.05;
	float d = max(abs(q.x) - 0.23 * (1.0 - up), max(q.y - 0.05, -q.y - 0.85));
	o = paint(o, d * 0.9 - 0.025, float3(0.3, 0.0, 0.02), 1.0, px);
	return paint(o, d * 0.9, lerp(float3(0.75, 0.04, 0.06), float3(1.0, 0.4, 0.2), up), 1.0, px);
}

float4 halo(float4 o, float2 p, float px) {
	float2 q = p - float2(0.0, -1.85);
	float ring = abs(ellipse(q, float2(0.95, 0.27)));
	o = paint(o, ring - 0.12, float3(1.0, 0.85, 0.35), 0.45, 0.3);
	o = paint(o, ring - 0.065, float3(1.0, 0.8, 0.25), 1.0, px);
	return paint(o, ring - 0.025, float3(1.0, 0.98, 0.8), 1.0, px);
}

float4 party(float4 o, float2 p, float px) {
	float2 q = p - float2(0.0, -1.15);
	float d = spike(q, 0.72, 1.65) - 0.03;
	float band = frac((q.y + q.x * 0.5) * 2.2);
	float3 color = band < 0.34 ? float3(0.98, 0.3, 0.5) : (band < 0.67 ? float3(0.2, 0.7, 0.95) : float3(1.0, 0.82, 0.25));
	o = paint(o, d, color, 1.0, px);
	float around = atan2(q.y + 1.65, q.x);
	o = paint(o, length(q + float2(0.0, 1.65)) - 0.2 - 0.05 * sin(around * 9.0), float3(1.0, 0.95, 0.6), 1.0, px);
	return paint(o, box(q, float2(0.78, 0.07), 0.06), float3(1.0, 1.0, 1.0), 1.0, px);
}

float4 roundGlasses(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x), p.y - 0.03);
	float lens = length(q - float2(0.52, 0.0)) - 0.4;
	o = paint(o, lens, float3(0.8, 0.92, 1.0), 0.14, px);
	o = paint(o, segment(q, float2(0.92, -0.05), float2(1.3, -0.12), 0.035), float3(0.1, 0.08, 0.08), 1.0, px);
	o = paint(o, segment(q, float2(0.0, -0.1), float2(0.14, -0.08), 0.035), float3(0.1, 0.08, 0.08), 1.0, px);
	return paint(o, abs(lens) - 0.04, float3(0.1, 0.08, 0.08), 1.0, px);
}

float4 pirate(float4 o, float2 p, float px) {
	float2 q = p - float2(0.0, -1.0);
	float brim = q.y + 0.05 + 0.1 * cos(q.x * 1.6);
	float top = -q.y - 0.95 * exp(-q.x * q.x * 0.75) - 0.12;
	float hat = max(max(brim, top) * 0.8, abs(q.x) - 1.75);
	o = paint(o, hat - 0.05, float3(0.85, 0.65, 0.2), 1.0, px);
	o = paint(o, hat, float3(0.09, 0.08, 0.1), 1.0, px);
	float2 s = q - float2(0.0, -0.58);
	float2 m = float2(abs(s.x), s.y);
	o = paint(o, segment(m, float2(0.0, 0.18), float2(0.3, 0.3), 0.035), float3(0.95, 0.95, 0.9), 1.0, px);
	o = paint(o, ellipse(s, float2(0.2, 0.18)), float3(0.95, 0.95, 0.9), 1.0, px);
	o = paint(o, length(m - float2(0.075, 0.0)) - 0.05, float3(0.09, 0.08, 0.1), 1.0, px);
	o = paint(o, segment(p, float2(-1.2, 0.2), float2(1.1, -0.65), 0.03), float3(0.06, 0.05, 0.06), 1.0, px);
	return paint(o, box(p - float2(-0.52, 0.02), float2(0.38, 0.33), 0.22), float3(0.06, 0.05, 0.06), 1.0, px);
}

float4 draw(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	if (kind == 1) o = sunglasses(o, p, px);
	else if (kind == 2) o = dog(o, p, nose, mouth, px);
	else if (kind == 3) o = cat(o, p, nose, px);
	else if (kind == 4) o = bunny(o, p, nose, mouth, px);
	else if (kind == 5) o = crown(o, p, px);
	else if (kind == 6) o = moustache(o, p, nose, mouth, px);
	else if (kind == 7) o = hearts(o, p, px);
	else if (kind == 8) o = clown(o, p, nose, px);
	else if (kind == 9) o = santa(o, p, px);
	else if (kind == 10) o = devil(o, p, px);
	else if (kind == 11) o = halo(o, p, px);
	else if (kind == 12) o = party(o, p, px);
	else if (kind == 13) o = roundGlasses(o, p, px);
	else if (kind == 14) o = pirate(o, p, px);
	return o;
}
)HLSL";

inline const char *const kFaceShapes30 = R"HLSL(
float4 cowboy(float4 o, float2 p, float px) {
	float2 q = p - float2(0.0, -1.2);
	q.y += 0.16 * q.x * q.x;
	float3 leather = float3(0.52, 0.31, 0.15) * (1.0 - 0.18 * abs(q.x));
	float dent = 0.22 * exp(-q.x * q.x * 9.0);
	float top = max(box(q - float2(0.0, -0.55), float2(0.98 + q.y * 0.18, 0.62), 0.3), -q.y - 1.16 + dent);
	o = paint(o, top - 0.03, float3(0.22, 0.12, 0.05), 1.0, px);
	o = paint(o, top, leather, 1.0, px);
	o = paint(o, max(top, abs(q.y + 0.2) - 0.12), float3(0.16, 0.08, 0.04), 1.0, px);
	o = paint(o, length(q - float2(0.0, -0.2)) - 0.1, float3(0.95, 0.78, 0.3), 1.0, px);
	float brim = ellipse(q, float2(2.05, 0.2));
	o = paint(o, brim - 0.03, float3(0.22, 0.12, 0.05), 1.0, px);
	return paint(o, brim, leather * 1.15, 1.0, px);
}

float star(float2 p, float r) {
	float around = atan2(p.x, -p.y);
	return length(p) - r * (0.68 + 0.32 * cos(around * 5.0));
}

float4 wizard(float4 o, float2 p, float px) {
	float2 q = p - float2(0.0, -1.15);
	q.y += 0.07 * q.x * q.x;
	float2 c = q;
	float up = saturate(-q.y / 2.3);
	c.x += 0.6 * up * up * up;
	float d = spike(c, 1.05, 2.4);
	float3 blue = float3(0.2, 0.13, 0.5) * (1.15 - 0.35 * c.x);
	o = paint(o, d - 0.04, float3(0.08, 0.04, 0.2), 1.0, px);
	o = paint(o, d, blue, 1.0, px);
	float light = 0.75 + 0.25 * sin(time * 3.0);
	o = paint(o, star(q - float2(-0.3, -0.6), 0.2), float3(1.0, 0.85, 0.35), light, px);
	o = paint(o, star(q - float2(0.32, -0.95), 0.15), float3(1.0, 0.85, 0.35), 1.6 - light, px);
	o = paint(o, star(q - float2(-0.18, -1.45), 0.11), float3(1.0, 0.85, 0.35), light, px);
	float brim = ellipse(q, float2(1.75, 0.2));
	o = paint(o, brim - 0.03, float3(0.08, 0.04, 0.2), 1.0, px);
	return paint(o, brim, blue * 1.25, 1.0, px);
}

float4 flowers(float4 o, float2 p, float px) {
	float slot = clamp(floor(p.x / 0.42 + 0.5), -3.0, 3.0);
	float2 q = float2(p.x - slot * 0.42, p.y + 1.08 - 0.055 * slot * slot);
	float stroke = abs(p.y + 1.08 - 0.31 * p.x * p.x) - 0.05;
	o = paint(o, max(stroke, abs(p.x) - 1.3), float3(0.2, 0.45, 0.18), 1.0, px);
	o = paint(o, ellipse(turn(q - float2(0.2, 0.05), 0.6), float2(0.16, 0.07)), float3(0.3, 0.6, 0.25), 1.0, px);
	float around = atan2(q.y, q.x);
	float petals = length(q) - 0.2 - 0.07 * cos(around * 5.0 + slot);
	float which = frac(slot / 3.0 + 1.01);
	float3 color = which < 0.3 ? float3(0.98, 0.5, 0.65) : (which < 0.6 ? float3(1.0, 0.95, 0.9) : float3(0.75, 0.55, 0.95));
	o = paint(o, petals - 0.02, color * 0.7, 1.0, px);
	o = paint(o, petals, color, 1.0, px);
	return paint(o, length(q) - 0.085, float3(1.0, 0.8, 0.25), 1.0, px);
}

float4 viking(float4 o, float2 p, float px) {
	float2 s = float2(abs(p.x), p.y) - float2(1.05, -1.25);
	float t = saturate(s.x / 0.95);
	float horn = max(abs(s.y + 1.35 * t * t - 0.05) - 0.25 * (1.0 - t), max(-s.x, s.x - 0.95));
	o = paint(o, horn * 0.7 - 0.02, float3(0.35, 0.28, 0.2), 1.0, px);
	o = paint(o, horn * 0.7, lerp(float3(0.95, 0.9, 0.78), float3(0.55, 0.45, 0.35), t), 1.0, px);
	float2 q = p - float2(0.0, -0.95);
	q.y += 0.07 * p.x * p.x;
	float dome = max(ellipse(q, float2(1.22, 1.05)), q.y);
	float shine = saturate(1.0 - length(q - float2(-0.4, -0.6)) * 0.9);
	o = paint(o, dome - 0.03, float3(0.2, 0.22, 0.26), 1.0, px);
	o = paint(o, dome, lerp(float3(0.45, 0.48, 0.54), float3(0.88, 0.9, 0.95), shine), 1.0, px);
	o = paint(o, max(abs(q.x) - 0.12, dome), float3(0.8, 0.6, 0.25), 1.0, px);
	o = paint(o, box(q, float2(1.27, 0.16), 0.06), float3(0.8, 0.6, 0.25), 1.0, px);
	float dots = length(float2(frac(q.x / 0.36 + 0.5) - 0.5, q.y / 0.36)) * 0.36 - 0.055;
	return paint(o, max(dots, abs(q.x) - 1.2), float3(0.42, 0.28, 0.1), 1.0, px);
}

float4 cinemaGlasses(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x), p.y);
	float frame = min(box(q - float2(0.54, 0.05), float2(0.5, 0.36), 0.08), box(q, float2(0.2, 0.1), 0.02));
	o = paint(o, segment(q, float2(1.0, -0.15), float2(1.35, -0.2), 0.06), float3(0.95, 0.95, 0.95), 1.0, px);
	o = paint(o, frame - 0.02, float3(0.55, 0.55, 0.58), 1.0, px);
	o = paint(o, frame, float3(0.96, 0.96, 0.96), 1.0, px);
	float3 color = p.x < 0.0 ? float3(0.95, 0.08, 0.1) : float3(0.05, 0.6, 0.95);
	return paint(o, box(q - float2(0.54, 0.05), float2(0.38, 0.24), 0.05), color, 0.72, px);
}

float4 pixelGlasses(float4 o, float2 p, float px) {
	// Squares of one tenth, like in an old game
	float2 cell = floor(float2(abs(p.x), p.y + 0.2) / 0.1);
	float bar = (cell.y >= 0.0 && cell.y < 2.0 && cell.x < 14.0) ? 1.0 : 0.0;
	float left = 1.0 + max(cell.y - 3.0, 0.0);
	float right = 10.0 - max(cell.y - 3.0, 0.0);
	float lens = (cell.y >= 2.0 && cell.y < 6.0 && cell.x >= left && cell.x < right) ? 1.0 : 0.0;
	o = paint(o, 0.5 - max(bar, lens), float3(0.02, 0.02, 0.02), 1.0, 0.01);
	float2 side = floor(float2(p.x < 0.0 ? p.x + 1.0 : p.x, p.y + 0.2) / 0.1);
	float diagonal = side.x - side.y;
	float shine = (side.y >= 1.0 && side.y < 5.0 && (diagonal == 1.0 || diagonal == 2.0 || diagonal == 4.0)) ? 1.0 : 0.0;
	return paint(o, 0.5 - shine * lens, float3(1.0, 1.0, 1.0), 1.0, 0.01);
}

float4 ninja(float4 o, float2 p, float px) {
	float head = ellipse(p - float2(0.0, 0.3), float2(1.42, 1.95));
	float hole = box(p - float2(0.0, 0.02), float2(1.02, 0.3), 0.2);
	float cloth = max(head, -hole);
	float2 k = p - float2(1.35, -0.55);
	o = paint(o, segment(k, float2(0.0, 0.0), float2(0.75, 0.25 + 0.06 * sin(time * 4.0)), 0.1), float3(0.7, 0.06, 0.1), 1.0, px);
	o = paint(o, segment(k, float2(0.0, 0.0), float2(0.6, 0.6 + 0.06 * sin(time * 4.0 + 1.0)), 0.1), float3(0.58, 0.04, 0.08), 1.0, px);
	float fold = 0.5 + 0.5 * sin(p.y * 9.0 + p.x * p.x * 3.0);
	o = paint(o, cloth, float3(0.07, 0.07, 0.1) + fold * 0.03, 1.0, px);
	float band = max(abs(p.y + 0.58 - 0.05 * p.x * p.x) - 0.17, head - 0.02);
	return paint(o, band, float3(0.75, 0.07, 0.12), 1.0, px);
}

float4 hero(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x), p.y);
	float2 e = turn(q - float2(0.52, 0.0), 0.22);
	float mask = min(ellipse(e, float2(0.68, 0.42)), ellipse(turn(q - float2(1.05, -0.28), 0.5), float2(0.45, 0.16)));
	mask = min(mask, box(q - float2(0.0, 0.05), float2(0.3, 0.2), 0.1));
	float eyes = ellipse(turn(q - float2(0.5, 0.02), 0.15), float2(0.31, 0.17));
	float shape = max(mask, -eyes);
	o = paint(o, shape - 0.04, float3(0.98, 0.78, 0.2), 1.0, px);
	o = paint(o, max(shape, 0.03 - eyes), float3(0.8, 0.06, 0.12), 1.0, px);
	return paint(o, max(shape + 0.06, -p.y - 0.12), float3(0.62, 0.03, 0.09), 1.0, px);
}

float4 draw(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	if (kind == 30) o = cowboy(o, p, px);
	else if (kind == 31) o = wizard(o, p, px);
	else if (kind == 32) o = flowers(o, p, px);
	else if (kind == 33) o = viking(o, p, px);
	else if (kind == 34) o = cinemaGlasses(o, p, px);
	else if (kind == 35) o = pixelGlasses(o, p, px);
	else if (kind == 36) o = ninja(o, p, px);
	else if (kind == 37) o = hero(o, p, px);
	return o;
}
)HLSL";

inline const char *const kFaceShapes40 = R"HLSL(
float4 vampire(float4 o, float2 p, float2 mouth, float px) {
	float2 q = float2(abs(p.x), p.y);
	float peak = max(q.y + 0.72 + q.x * 0.75 - 0.35 * q.x * q.x, ellipse(p - float2(0.0, 0.1), float2(1.28, 1.55)));
	o = paint(o, peak, float3(0.06, 0.05, 0.08), 0.96, px);
	float2 m = p - mouth;
	float2 f = float2(abs(m.x) - 0.21, -(m.y - 0.0));
	o = paint(o, spike(f, 0.075, 0.3) - 0.03, float3(0.45, 0.4, 0.4), 1.0, px);
	o = paint(o, spike(f, 0.075, 0.3) - 0.012, float3(1.0, 1.0, 0.97), 1.0, px);
	float2 b = m - float2(0.21, 0.32);
	float drop = 0.18 + 0.12 * frac(time * 0.35);
	return paint(o, segment(b, float2(0.0, 0.0), float2(0.0, drop), 0.035), float3(0.7, 0.0, 0.04), 0.95, px);
}

float4 panda(float4 o, float2 p, float2 nose, float px) {
	float2 q = float2(abs(p.x), p.y);
	o = paint(o, length(q - float2(1.0, -1.3)) - 0.44, float3(0.07, 0.07, 0.08), 1.0, px);
	o = paint(o, length(q - float2(0.98, -1.25)) - 0.23, float3(0.25, 0.24, 0.26), 1.0, px);
	float2 e = turn(q - float2(0.54, 0.05), -0.5);
	float patchEdge = max(ellipse(e, float2(0.33, 0.46)), -ellipse(q - float2(0.5, 0.0), float2(0.21, 0.11)));
	o = paint(o, patchEdge, float3(0.07, 0.07, 0.08), 0.93, px + 0.02);
	float2 n = p - nose;
	o = paint(o, ellipse(n, float2(0.22, 0.14)), float3(0.07, 0.07, 0.08), 1.0, px);
	return paint(o, ellipse(n + float2(0.07, 0.05), float2(0.06, 0.03)), float3(1.0, 1.0, 1.0), 0.6, px);
}

float4 fox(float4 o, float2 p, float2 nose, float px) {
	float2 q = float2(abs(p.x), p.y);
	float2 ear = turn(q - float2(0.82, -1.0), 0.28);
	o = paint(o, spike(ear, 0.46, 1.1) - 0.05, float3(0.88, 0.42, 0.1), 1.0, px);
	o = paint(o, max(spike(ear, 0.46, 1.1) - 0.05, ear.y + 0.78), float3(0.15, 0.09, 0.07), 1.0, px);
	o = paint(o, spike(ear + float2(0.0, 0.05), 0.25, 0.68) - 0.03, float3(1.0, 0.94, 0.86), 1.0, px);
	float2 s = float2(abs(p.x - nose.x), p.y - nose.y);
	float cheek = max(ellipse(turn(s - float2(0.36, 0.2), 0.45), float2(0.34, 0.19)), 0.12 - s.x);
	o = paint(o, cheek, float3(1.0, 0.97, 0.92), 0.85, px + 0.05);
	o = paint(o, ellipse(p - nose, float2(0.2, 0.14)), float3(0.08, 0.05, 0.05), 1.0, px);
	return paint(o, ellipse(p - nose + float2(0.06, 0.05), float2(0.055, 0.03)), float3(1.0, 1.0, 1.0), 0.65, px);
}

float4 pig(float4 o, float2 p, float2 nose, float px) {
	float2 q = float2(abs(p.x), p.y);
	float2 ear = turn(q - float2(0.92, -1.0), 0.55);
	o = paint(o, spike(ear, 0.36, 0.62) - 0.08, float3(0.95, 0.6, 0.66), 1.0, px);
	o = paint(o, spike(ear + float2(0.0, 0.03), 0.19, 0.36) - 0.04, float3(0.85, 0.42, 0.5), 1.0, px);
	float2 n = p - nose;
	o = paint(o, ellipse(n, float2(0.46, 0.34)) - 0.03, float3(0.72, 0.36, 0.43), 1.0, px);
	o = paint(o, ellipse(n, float2(0.46, 0.34)), lerp(float3(1.0, 0.74, 0.78), float3(0.93, 0.55, 0.62), saturate(n.y * 1.4 + 0.5)), 1.0, px);
	return paint(o, ellipse(float2(abs(n.x) - 0.16, n.y), float2(0.075, 0.125)), float3(0.5, 0.17, 0.23), 1.0, px);
}

float4 unicorn(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x), p.y);
	float2 ear = turn(q - float2(0.8, -1.05), 0.3);
	o = paint(o, spike(ear, 0.26, 0.68) - 0.05, float3(0.98, 0.97, 1.0), 1.0, px);
	o = paint(o, spike(ear, 0.13, 0.42) - 0.02, float3(1.0, 0.7, 0.82), 1.0, px);
	float2 h = p - float2(0.0, -0.95);
	float horn = spike(h, 0.24, 1.75) - 0.02;
	float band = 0.5 + 0.5 * sin((h.y + h.x * 0.6) * 17.0);
	o = paint(o, horn - 0.025, float3(0.7, 0.5, 0.2), 1.0, px);
	o = paint(o, horn, lerp(float3(1.0, 0.8, 0.4), float3(1.0, 0.97, 0.8), band), 1.0, px);
	for (int i = 0; i < 5; i++) {
		float slot = float(i) - 2.0;
		float3 color = i == 0 ? float3(1.0, 0.5, 0.65) : (i == 1 ? float3(1.0, 0.8, 0.45) : (i == 2 ? float3(0.6, 0.9, 0.65) : (i == 3 ? float3(0.5, 0.75, 1.0) : float3(0.78, 0.6, 1.0))));
		float2 curl = p - float2(slot * 0.25, -0.92 + 0.045 * slot * slot);
		o = paint(o, ellipse(turn(curl, slot * 0.25), float2(0.17, 0.27)), color, 1.0, px);
	}
	return o;
}

float4 tears(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x) - 0.52, p.y);
	float wave = 0.03 * sin(q.y * 11.0 - time * 12.0);
	float stream = max(abs(q.x + wave) - 0.13 - 0.05 * q.y, max(0.16 - q.y, q.y - 2.1));
	float3 blue = lerp(float3(0.45, 0.78, 1.0), float3(0.8, 0.94, 1.0), 0.5 + 0.5 * sin(q.y * 16.0 - time * 14.0));
	o = paint(o, stream - 0.025, float3(0.25, 0.55, 0.9), 0.6, px);
	o = paint(o, stream, blue, 0.8, px);
	return paint(o, ellipse(q - float2(0.0, 0.17), float2(0.24, 0.075)), float3(0.75, 0.92, 1.0), 0.9, px);
}

float4 blush(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x) - 0.78, p.y - 0.6);
	o = paint(o, ellipse(q, float2(0.36, 0.2)), float3(1.0, 0.35, 0.45), 0.5, 0.22);
	float2 l = float2(q.x + q.y * 0.45, q.y);
	float lines = max(abs(frac(l.x / 0.16 + 0.5) - 0.5) * 0.16 - 0.018, max(abs(l.y) - 0.09, abs(l.x) - 0.24));
	o = paint(o, lines, float3(0.9, 0.12, 0.25), 0.85, px);
	for (int i = 0; i < 4; i++) {
		float side = i == 0 || i == 2 ? -1.0 : 1.0;
		float2 c = p - float2(side * (i < 2 ? 1.25 : 1.05), i < 2 ? -0.65 : 1.2);
		float light = 0.5 + 0.5 * sin(time * 4.0 + float(i) * 1.7);
		float2 a = abs(c);
		float spark = sqrt(a.x) + sqrt(a.y) - 0.5 * (0.6 + 0.4 * light);
		o = paint(o, spark * 0.4, float3(1.0, 0.95, 0.75), 0.4 + 0.6 * light, px);
	}
	return o;
}

float4 headphones(float4 o, float2 p, float2 mouth, float px) {
	float2 q = float2(abs(p.x), p.y);
	float arc = max(abs(ellipse(p - float2(0.0, 0.05), float2(1.42, 1.72))) - 0.11, p.y - 0.05);
	o = paint(o, arc - 0.025, float3(0.03, 0.03, 0.05), 1.0, px);
	o = paint(o, arc, float3(0.17, 0.18, 0.22), 1.0, px);
	float cup = box(q - float2(1.42, 0.2), float2(0.25, 0.5), 0.2);
	o = paint(o, cup - 0.03, float3(0.03, 0.03, 0.05), 1.0, px);
	o = paint(o, cup, float3(0.17, 0.18, 0.22), 1.0, px);
	float glow = 0.7 + 0.3 * sin(time * 2.5);
	float ring = abs(ellipse(q - float2(1.48, 0.2), float2(0.12, 0.3)));
	o = paint(o, ring - 0.07, float3(0.18, 0.96, 0.62), 0.35 * glow, 0.12);
	o = paint(o, ring - 0.028, float3(0.18, 0.96, 0.62), glow, px);
	float2 from = float2(-1.4, 0.6);
	float2 to = mouth + float2(-0.42, 0.2);
	o = paint(o, segment(p, from, float2(-1.1, to.y), 0.04), float3(0.08, 0.08, 0.1), 1.0, px);
	o = paint(o, segment(p, float2(-1.1, to.y), to, 0.04), float3(0.08, 0.08, 0.1), 1.0, px);
	return paint(o, ellipse(p - to, float2(0.17, 0.11)), float3(0.05, 0.05, 0.06), 1.0, px);
}

float4 draw(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	if (kind == 40) o = vampire(o, p, mouth, px);
	else if (kind == 41) o = panda(o, p, nose, px);
	else if (kind == 42) o = fox(o, p, nose, px);
	else if (kind == 43) o = pig(o, p, nose, px);
	else if (kind == 44) o = unicorn(o, p, px);
	else if (kind == 45) o = tears(o, p, px);
	else if (kind == 46) o = blush(o, p, px);
	else if (kind == 47) o = headphones(o, p, mouth, px);
	return o;
}
)HLSL";

inline const char *const kFaceShapes50 = R"HLSL(
float4 skull(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	float2 q = float2(abs(p.x), p.y);
	float bone = min(ellipse(p - float2(0.0, -0.15), float2(1.28, 1.25)), box(p - float2(0.0, 1.15), float2(0.78, 0.75), 0.4));
	float eyes = ellipse(turn(q - float2(0.5, 0.0), 0.2), float2(0.37, 0.31));
	o = paint(o, max(bone, 0.02 - ellipse(q - float2(0.5, 0.0), float2(0.24, 0.12))), float3(0.93, 0.92, 0.88), 0.93, px);
	o = paint(o, max(eyes, 0.0 - ellipse(q - float2(0.5, 0.0), float2(0.24, 0.12))), float3(0.05, 0.05, 0.06), 0.96, px);
	float2 n = float2(abs(p.x - nose.x), p.y - nose.y - 0.16);
	o = paint(o, max(spike(n, 0.2, 0.42), 0.03 - n.x) - 0.03, float3(0.05, 0.05, 0.06), 1.0, px);
	float2 m = p - mouth;
	float stroke = abs(m.y - 0.12 * m.x * m.x + 0.02) - 0.03;
	o = paint(o, max(stroke, abs(m.x) - 0.72), float3(0.05, 0.05, 0.06), 1.0, px);
	float teeth = max(abs(frac(m.x / 0.2 + 0.5) - 0.5) * 0.2 - 0.02, max(abs(m.y) - 0.19, abs(m.x) - 0.65));
	o = paint(o, teeth, float3(0.05, 0.05, 0.06), 1.0, px);
	return paint(o, ellipse(turn(q - float2(1.0, 0.75), 0.6), float2(0.14, 0.42)), float3(0.25, 0.24, 0.24), 0.7, px + 0.08);
}

float4 beard(float4 o, float2 p, float2 mouth, float px) {
	float2 m = p - mouth;
	float2 q = float2(abs(p.x), p.y);
	float hairs = 0.05 * sin(p.x * 34.0 + sin(p.y * 9.0) * 1.4) + 0.03 * sin(p.x * 61.0);
	float shape = max(ellipse(p - float2(mouth.x * 0.5, mouth.y + 0.1), float2(1.2, 1.35)), 0.2 + 0.5 * mouth.y - q.y - 0.42 * q.x * q.x * q.x + 0.28 * exp(-m.x * m.x * 5.0));
	shape = max(shape + hairs * saturate(m.y * 1.5 + 0.2), -ellipse(m - float2(0.0, 0.03), float2(0.4, 0.15)));
	float strands = 0.5 + 0.5 * sin(p.x * 48.0 + sin(p.y * 7.0) * 2.2);
	o = paint(o, shape, lerp(float3(0.2, 0.11, 0.06), float3(0.42, 0.25, 0.14), strands * 0.6), 0.97, px + 0.03);
	return o;
}

float4 gentleman(float4 o, float2 p, float px) {
	float2 q = p - float2(0.0, -1.15);
	q.y += 0.06 * q.x * q.x;
	float top = box(q - float2(0.0, -0.82), float2(0.92 - q.y * 0.05, 0.85), 0.08);
	float shine = exp(-(q.x + 0.5) * (q.x + 0.5) * 30.0) * 0.22;
	o = paint(o, top, float3(0.07, 0.07, 0.09) + shine, 1.0, px);
	o = paint(o, max(top, abs(q.y + 0.22) - 0.14), float3(0.62, 0.08, 0.14), 1.0, px);
	o = paint(o, ellipse(q, float2(1.5, 0.16)), float3(0.09, 0.09, 0.11) + shine, 1.0, px);
	float2 e = p - float2(0.52, 0.03);
	float glass = length(e) - 0.36;
	o = paint(o, glass, float3(0.85, 0.95, 1.0), 0.16, px);
	o = paint(o, max(abs(e.x + e.y * 0.6 + 0.08) - 0.04, glass + 0.06), float3(1.0, 1.0, 1.0), 0.35, px);
	o = paint(o, abs(glass) - 0.035, float3(0.93, 0.74, 0.25), 1.0, px);
	float2 c = float2(p.x - 0.95 - 0.12 * sin(saturate(p.y / 1.9) * 3.14), p.y);
	return paint(o, max(abs(c.x) - 0.02, max(0.2 - p.y, p.y - 1.9)) - 0.008 * sin(p.y * 60.0), float3(0.93, 0.74, 0.25), 1.0, px);
}

// Light that is added and not painted over
float4 shineOn(float4 o, float3 color, float strength) {
	float s = saturate(strength);
	return float4(o.rgb + color * s, max(o.a, s * 0.35));
}

float4 laser(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x) - 0.5, p.y);
	float beat = 0.85 + 0.15 * sin(time * 31.0);
	float2 way = normalize(float2(0.32, 1.0));
	float along = dot(q, way);
	float beside = abs(q.x * way.y - q.y * way.x);
	float end = saturate((3.8 - length(p)) * 1.5) * smoothstep(-0.05, 0.05, along);
	o = shineOn(o, float3(1.0, 0.05, 0.05), 0.075 / (beside + 0.05) * end * beat - 0.12);
	o = shineOn(o, float3(1.0, 0.75, 0.7), saturate((0.075 * beat - beside) / 0.03) * end);
	float eye = length(q);
	o = shineOn(o, float3(1.0, 0.12, 0.08), 0.12 / (eye + 0.05) * beat - 0.24);
	return shineOn(o, float3(1.0, 0.9, 0.85), saturate((0.14 - eye) / 0.06));
}

float4 fire(float4 o, float2 p, float px) {
	float2 q = float2(abs(p.x) - 0.5, p.y - 0.08);
	float up = saturate(-q.y / 1.5);
	float sway = 0.13 * sin(q.y * 6.0 + time * 9.0) + 0.07 * sin(q.y * 13.0 + time * 15.0 + sign(p.x));
	float wide = 0.34 * (1.0 - up) * (0.75 + 0.25 * sin(up * 9.0 + time * 7.0));
	float d = max(abs(q.x + sway * up * 1.4) - wide, max(q.y - 0.12, -q.y - 1.5));
	float heat = saturate(-d / 0.3 + (1.0 - up) * 0.35);
	o = paint(o, d - 0.03, float3(0.95, 0.2, 0.02), 0.55, px + 0.12);
	o = paint(o, d, lerp(float3(1.0, 0.36, 0.03), float3(1.0, 0.88, 0.35), heat), 0.92, px + 0.05);
	return paint(o, ellipse(q, float2(0.17, 0.1)), float3(1.0, 1.0, 0.85), 0.95, px + 0.04);
}

float4 draw(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	if (kind == 50) o = skull(o, p, nose, mouth, px);
	else if (kind == 51) o = beard(o, p, mouth, px);
	else if (kind == 52) o = gentleman(o, p, px);
	else if (kind == 53) o = laser(o, p, px);
	else if (kind == 54) o = fire(o, p, px);
	return o;
}
)HLSL";

// Filters that only bend the picture
inline const char *const kFaceNoShapes = R"HLSL(
float4 draw(float4 o, float2 p, float2 nose, float2 mouth, float px) {
	return o;
}
)HLSL";

inline const char *const kFaceEnd = R"HLSL(
float2 grow(float2 p, float2 c, float r, float k) {
	float t = 1.0 - saturate(length(p - c) / r);
	return c + (p - c) * (1.0 - k * t * t * (3.0 - 2.0 * t));
}

float2 warp(float2 p, float2 nose, float2 mouth) {
	if (kind == 20) { // big eyes
		p = grow(p, float2(-0.5, 0.0), 0.5, 0.62 * amount);
		return grow(p, float2(0.5, 0.0), 0.5, 0.62 * amount);
	}
	if (kind == 21) // big mouth
		return grow(p, mouth, 0.95, 0.62 * amount);
	if (kind == 22) { // alien: large eyes over a narrow chin
		float side = saturate(1.0 - (abs(p.x) - 0.9) / 1.1) * smoothstep(0.1, 1.5, p.y) * saturate((3.2 - p.y) / 1.2);
		p.x *= 1.0 + 0.75 * amount * side;
		p = grow(p, float2(-0.5, 0.0), 0.6, 0.55 * amount);
		return grow(p, float2(0.5, 0.0), 0.6, 0.55 * amount);
	}
	if (kind == 24) // tiny face
		return grow(p, nose, 1.9, -0.9 * amount);
	if (kind == 25) { // swirl
		float t = 1.0 - saturate(length(p - nose) / 1.8);
		return nose + turn(p - nose, 3.0 * amount * t * t);
	}
	if (kind == 26) // big nose
		return grow(p, nose, 0.75, 0.65 * amount);
	if (kind == 27) { // long chin
		float part = saturate(1.4 - abs(p.x) * 0.8) * smoothstep(0.5, 2.1, p.y) * saturate((3.8 - p.y) / 1.5);
		return float2(p.x, p.y - 0.8 * amount * part);
	}
	if (kind == 28 || kind == 29) { // wide face, thin face
		float2 q = (p - float2(0.0, 0.5)) / float2(2.3, 2.6);
		float part = saturate(1.0 - dot(q, q));
		return float2(p.x * (1.0 + (kind == 28 ? -0.45 : 0.75) * amount * part), p.y);
	}
	// 23, funhouse
	return grow(p, nose, 2.1, 0.7 * amount);
}

float2 toFace(float2 pixel, float4 at) {
	float2 p = pixel - at.xy;
	return float2(dot(p, at.zw), dot(p, float2(-at.w, at.z)));
}

float2 bend(float2 pixel, float4 at, float4 parts, float4 more) {
	if (more.x <= 0.0 || kind < 20 || kind >= 30)
		return pixel;
	float2 p = toFace(pixel, at);
	if (dot(p, p) > 16.0)
		return pixel;
	float2 moved = (warp(p, parts.xy, parts.zw) - p) * more.x;
	float scale = 1.0 / dot(at.zw, at.zw);
	return pixel + float2(moved.x * at.z - moved.y * at.w, moved.x * at.w + moved.y * at.z) * scale;
}

float4 dress(float4 under, float2 pixel, float4 at, float4 parts, float4 more) {
	if (more.x <= 0.0 || (kind >= 20 && kind < 30))
		return under;
	float2 p = toFace(pixel, at);
	if (dot(p, p) > 16.0)
		return under;
	float px = more.y;
	float4 o = float4(0.0, 0.0, 0.0, 0.0);
	o = draw(o, p, parts.xy, parts.zw, px);
	o *= more.x;
	return o + under * (1.0 - o.a);
}

float4 PSFace(VertData v) : TARGET {
	float2 pixel = v.uv * size;
	float2 from = bend(bend(bend(pixel, at1, parts1, more1), at2, parts2, more2), at3, parts3, more3);
	float4 color = image.Sample(linearClamp, from / size);
	color = dress(color, pixel, at3, parts3, more3);
	color = dress(color, pixel, at2, parts2, more2);
	return dress(color, pixel, at1, parts1, more1);
}

technique Draw {
	pass {
		vertex_shader = VSDefault(v);
		pixel_shader = PSFace(v);
	}
}
)HLSL";
