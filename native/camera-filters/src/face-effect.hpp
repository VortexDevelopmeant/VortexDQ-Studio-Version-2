#pragma once

// Draws everything in the coordinates of a face: (0, 0) is between the eyes, the eyes are at
// x = -0.5 and 0.5, and y points to the chin. Colours are premultiplied, like OBS gives them.
inline const char *const kFaceEffect = R"HLSL(
uniform float4x4 ViewProj;
uniform texture2d image;
uniform float2 size;
uniform int kind;
uniform float amount;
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
	// 23, funhouse
	return grow(p, nose, 2.1, 0.7 * amount);
}

float2 toFace(float2 pixel, float4 at) {
	float2 p = pixel - at.xy;
	return float2(dot(p, at.zw), dot(p, float2(-at.w, at.z)));
}

float2 bend(float2 pixel, float4 at, float4 parts, float4 more) {
	if (more.x <= 0.0 || kind < 20)
		return pixel;
	float2 p = toFace(pixel, at);
	if (dot(p, p) > 16.0)
		return pixel;
	float2 moved = (warp(p, parts.xy, parts.zw) - p) * more.x;
	float scale = 1.0 / dot(at.zw, at.zw);
	return pixel + float2(moved.x * at.z - moved.y * at.w, moved.x * at.w + moved.y * at.z) * scale;
}

float4 dress(float4 under, float2 pixel, float4 at, float4 parts, float4 more) {
	if (more.x <= 0.0 || kind >= 20)
		return under;
	float2 p = toFace(pixel, at);
	if (dot(p, p) > 16.0)
		return under;
	float px = more.y;
	float4 o = float4(0.0, 0.0, 0.0, 0.0);
	if (kind == 1) o = sunglasses(o, p, px);
	else if (kind == 2) o = dog(o, p, parts.xy, parts.zw, px);
	else if (kind == 3) o = cat(o, p, parts.xy, px);
	else if (kind == 4) o = bunny(o, p, parts.xy, parts.zw, px);
	else if (kind == 5) o = crown(o, p, px);
	else if (kind == 6) o = moustache(o, p, parts.xy, parts.zw, px);
	else if (kind == 7) o = hearts(o, p, px);
	else if (kind == 8) o = clown(o, p, parts.xy, px);
	else if (kind == 9) o = santa(o, p, px);
	else if (kind == 10) o = devil(o, p, px);
	else if (kind == 11) o = halo(o, p, px);
	else if (kind == 12) o = party(o, p, px);
	else if (kind == 13) o = roundGlasses(o, p, px);
	else if (kind == 14) o = pirate(o, p, px);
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
