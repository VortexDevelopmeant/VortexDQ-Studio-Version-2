import type { TEffectKind } from './effects';

/**
 * The effects, as programs for the graphics card. Most are ports:
 *
 * - greenscreen, glint, godrays, blur, lens, grain: openfx-misc, the effects of Natron (PIK, Despill,
 *   Glint, GodRays, DirBlur, Distortion, Grain). Copyright (C) The Natron developers and INRIA,
 *   GPL-2.0-or-later. https://github.com/NatronGitHub/openfx-misc
 * - balance, wave, vignette, oldfilm: MLT, the engine of Kdenlive (filter_lift_gamma_gain,
 *   filter_wave, filter_vignette, filter_oldfilm, filter_lines, filter_dust). Copyright (C) Meltytech,
 *   Marco Gittler, Leny Grisel and others, LGPL-2.1-or-later. https://github.com/mltframework/mlt
 *
 * Settings are uniforms with their name after "u_". `at` is the place in the picture, 0 to 1 with 0 at
 * the top, `shape` is the size of a pixel square relative to the height, `time` is in seconds.
 */

const HEAD = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec2 size;
uniform float time;
in vec2 at;
out vec4 result;
const vec3 EYE = vec3(0.2126, 0.7152, 0.0722);
vec4 look(vec2 p) {
  return any(lessThan(p, vec2(0.0))) || any(greaterThan(p, vec2(1.0))) ? vec4(0.0) : texture(picture, p);
}
float random(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
// Light on top of a picture, without burning out what is bright already
vec3 shine(vec3 c, vec3 light) { return c + clamp(light, 0.0, 1.0) * (1.0 - c); }
// The part of a ray that is left at t, colors go down geometrically (LightUtils::geometricColor)
float decay(float t) { return pow(0.02, t); }
`;

export const EFFECT_SHADERS: Record<TEffectKind, string> = {
  greenscreen: `
uniform vec3 u_color;
uniform float u_black, u_white, u_spill;
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec4 source = texture(picture, at);
  vec3 p = toLinear(source.rgb), c = toLinear(u_color);
  bool isGreen = u_color.g >= u_color.b;
  // How much more there is of the color of the screen than of the others, compared to the screen itself
  float pKey = isGreen ? p.g - p.r * 0.5 - p.b * 0.5 : p.b - p.r * 0.5 - p.g * 0.5;
  float cKey = isGreen ? c.g - c.r * 0.5 - c.b * 0.5 : c.b - c.r * 0.5 - c.g * 0.5;
  float key = pKey <= 0.0 || cKey <= 0.0 ? 1.0 : clamp(1.0 - pKey / cKey, 0.0, 1.0);
  // Takes the screen out of half transparent parts, like hair
  vec3 rest = max(p - (1.0 - key) * c, 0.0) / max(key, 0.001);
  float spill = isGreen ? rest.g - (rest.r + rest.b) * 0.5 : rest.b - (rest.r + rest.g) * 0.5;
  spill = max(spill, 0.0) * u_spill;
  if (isGreen) rest.g -= spill; else rest.b -= spill;
  float alpha = clamp((key - u_black) / max(u_white - u_black, 0.001), 0.0, 1.0);
  result = vec4(toScreen(clamp(rest, 0.0, 1.0)), alpha * source.a);
}`,

  film: `
uniform highp sampler3D table;
uniform float u_amount;
void main() {
  vec4 source = texture(picture, at);
  float count = float(textureSize(table, 0).x);
  vec3 c = texture(table, (source.rgb * (count - 1.0) + 0.5) / count).rgb;
  result = vec4(clamp(mix(source.rgb, c, u_amount), 0.0, 1.0), source.a);
}`,

  balance: `
uniform float u_lift, u_gamma, u_gain;
uniform vec3 u_shadows, u_highlights;
void main() {
  vec4 source = texture(picture, at);
  // Gray leaves the color as it is
  vec3 lift = u_lift + (u_shadows - 128.0 / 255.0) * 0.4;
  vec3 gain = max(u_gain * (1.0 + (u_highlights - 128.0 / 255.0)), 0.0);
  vec3 c = pow(source.rgb, vec3(1.0 / 2.2));
  c = max(c + lift * (1.0 - c), 0.0);
  c = pow(c, vec3(2.2 / u_gamma)) * pow(gain, vec3(1.0 / u_gamma));
  result = vec4(clamp(c, 0.0, 1.0), source.a);
}`,

  glint: `
uniform float u_rays, u_length, u_tolerance, u_amount;
const int STEPS = 40;
void main() {
  vec4 source = texture(picture, at);
  vec3 light = vec3(0.0);
  float rays = floor(u_rays + 0.5);
  for (float ray = 0.0; ray < rays; ray++) {
    float angle = radians(45.0) + ray * radians(360.0) / rays;
    vec2 way = vec2(cos(angle), sin(angle)) * u_length * vec2(size.y / size.x, 1.0);
    // Each place shows the brightest that shines on it
    for (int i = 1; i <= STEPS; i++) {
      float t = float(i) / float(STEPS);
      vec4 c = look(at - way * t);
      light = max(light, c.rgb * c.a * step(u_tolerance, dot(c.rgb, EYE)) * decay(t));
    }
  }
  result = vec4(shine(source.rgb, light * u_amount), source.a);
}`,

  godrays: `
uniform float u_x, u_y, u_length, u_tolerance, u_amount;
const int STEPS = 64;
void main() {
  vec4 source = texture(picture, at);
  vec2 sun = vec2(u_x, u_y);
  vec3 light = vec3(0.0);
  float weight = 0.0;
  // Hides the steps
  float start = random(at * size);
  for (int i = 0; i < STEPS; i++) {
    float t = (float(i) + start) / float(STEPS);
    vec4 c = look(sun + (at - sun) * pow(1.0 - 0.95 * u_length, t));
    light += c.rgb * c.a * smoothstep(u_tolerance, u_tolerance + 0.15, dot(c.rgb, EYE)) * decay(t * 0.5);
    weight += decay(t * 0.5);
  }
  result = vec4(shine(source.rgb, light / weight * u_amount), source.a);
}`,

  blur: `
uniform float u_length, u_angle;
const int STEPS = 48;
void main() {
  float angle = radians(u_angle);
  vec2 way = vec2(cos(angle), -sin(angle)) * u_length * vec2(size.y / size.x, 1.0);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < STEPS; i++) {
    vec4 c = texture(picture, at + way * ((float(i) + 0.5) / float(STEPS) - 0.5));
    sum += vec4(c.rgb * c.a, c.a);
  }
  result = vec4(sum.rgb / max(sum.a, 0.001), sum.a / float(STEPS));
}`,

  lens: `
uniform float u_amount;
void main() {
  vec2 p = (at - 0.5) * vec2(size.x / size.y, 1.0) * 2.0;
  // Bigger or smaller, so the edges of the picture stay the edges
  float corner = 1.0 + size.x * size.x / (size.y * size.y);
  float k = u_amount * 0.4;
  float edge = u_amount > 0.0 ? 1.0 + k : 1.0 + k * corner;
  vec2 q = p * edge / max(1.0 + k * dot(p, p), 0.05);
  result = look(q / vec2(size.x / size.y, 1.0) / 2.0 + 0.5);
}`,

  wave: `
uniform float u_size, u_speed;
void main() {
  vec2 p = at * size / size.y;
  float pulse = 0.5 / u_size;
  float phase = time * u_speed;
  vec2 moved = p + sin(pulse * p.yx + phase) * u_size;
  result = texture(picture, moved * size.y / size);
}`,

  vignette: `
uniform float u_radius, u_smooth, u_opacity;
void main() {
  vec4 source = texture(picture, at);
  float far = length((at - 0.5) * 2.0) / 1.41421;
  float part = clamp((u_radius + u_smooth - far) / (2.0 * u_smooth), 0.0, 1.0);
  float light = max(u_opacity, pow(cos((1.0 - part) * radians(90.0)), 3.0));
  result = vec4(source.rgb * light, source.a);
}`,

  grain: `
uniform float u_size, u_amount;
vec2 slope(vec2 p, float seed) {
  float angle = random(p + seed * 17.3) * radians(360.0);
  return vec2(cos(angle), sin(angle));
}
float noise(vec2 p, float seed) {
  vec2 i = floor(p), f = p - i, s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(slope(i, seed), f), b = dot(slope(i + vec2(1, 0), seed), f - vec2(1, 0));
  float c = dot(slope(i + vec2(0, 1), seed), f - vec2(0, 1)), d = dot(slope(i + 1.0, seed), f - 1.0);
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}
void main() {
  vec4 source = texture(picture, at);
  // The same size on every screen: as pixels of a Full HD picture
  vec2 p = at * size / size.y * 1080.0 / u_size;
  float frame = mod(floor(time * 24.0), 997.0);
  vec3 grain;
  for (int i = 0; i < 3; i++) {
    float seed = frame + float(i) * 101.0;
    grain[i] = noise(p, seed) + 0.5 * noise(p * 2.0, seed + 51.0);
  }
  vec3 c = source.rgb + grain * u_amount * (source.rgb * 0.8 + 0.15);
  result = vec4(clamp(c, 0.0, 1.0), source.a);
}`,

  oldfilm: `
uniform float u_flicker, u_jump, u_lines, u_dust, u_sepia;
void main() {
  float frame = mod(floor(time * 18.0), 997.0);
  float jump = random(vec2(frame, 1.0)) > 0.8 ? (random(vec2(frame, 2.0)) - 0.5) * 0.06 * u_jump : 0.0;
  vec4 source = look(at + vec2(0.0, jump));
  vec3 c = source.rgb + (random(vec2(frame, 3.0)) - 0.5) * 0.3 * u_flicker;
  // Scratches stay for a while and tremble
  for (float i = 0.0; i < floor(u_lines + 0.5); i++) {
    float age = floor(time * 1.5 + i * 0.37);
    float x = random(vec2(age, 10.0 + i)) + (random(vec2(frame, 20.0 + i)) - 0.5) * 0.006;
    float wide = 0.0006 + 0.0012 * random(vec2(age, 30.0 + i));
    float strength = smoothstep(wide, 0.0, abs(at.x - x)) * random(vec2(frame, 40.0 + i));
    c += strength * (random(vec2(age, 50.0 + i)) > 0.5 ? 0.45 : -0.45);
  }
  for (float i = 0.0; i < 8.0; i++) {
    if (random(vec2(frame, 60.0 + i)) > u_dust) continue;
    vec2 spot = vec2(random(vec2(frame, 70.0 + i)), random(vec2(frame, 80.0 + i)));
    vec2 p = (at - spot) * vec2(size.x / size.y, 1.0);
    float uneven = 0.7 + 0.3 * sin(atan(p.y, p.x) * 3.0 + i * 2.0);
    float round = (0.002 + 0.007 * random(vec2(frame, 90.0 + i))) * uneven;
    c = mix(c, vec3(0.05), smoothstep(round, round * 0.6, length(p)) * 0.85);
  }
  float gray = dot(c, EYE);
  c = mix(c, vec3(gray * 1.07, gray * 0.94, gray * 0.72), u_sepia);
  result = vec4(clamp(c, 0.0, 1.0), source.a);
}`,
};

export const getEffectShader = (kind: TEffectKind) => HEAD + EFFECT_SHADERS[kind];

export const VERTEX_SHADER = `#version 300 es
in vec2 corner;
out vec2 at;
void main() {
  at = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * The last step: puts the picture in its place in the result. `ground` is what is behind it: 0 is
 * nothing, 1 is black, 2 is white. `wipe` lets it appear like transition_luma of MLT does.
 */
export const PLACE_SHADER = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform sampler2D wipe;
uniform vec2 screen, box, middle;
uniform float turn, opacity, wipePart;
uniform int ground;
uniform bool isUpsideDown, hasWipe;
in vec2 at;
out vec4 result;
void main() {
  vec2 here = isUpsideDown ? vec2(at.x, 1.0 - at.y) : at;
  vec2 p = (here - middle) * screen;
  p = vec2(p.x * cos(turn) + p.y * sin(turn), p.y * cos(turn) - p.x * sin(turn));
  vec4 c = texture(picture, p / box + 0.5);
  // One pixel wide, so a turned picture has smooth edges
  vec2 inside = clamp(box * 0.5 - abs(p) + 0.5, 0.0, 1.0);
  float alpha = c.a * opacity * inside.x * inside.y;
  float shown = 1.0;
  if (hasWipe) {
    const float SOFT = 0.1;
    float first = texture(wipe, here).r;
    shown = smoothstep(first, first + SOFT, wipePart * (1.0 + SOFT));
  }
  if (ground == 0) result = vec4(c.rgb, alpha * shown);
  else if (ground == 1) result = vec4(c.rgb * alpha, shown);
  else result = vec4(mix(vec3(1.0), c.rgb, alpha), shown);
}`;
