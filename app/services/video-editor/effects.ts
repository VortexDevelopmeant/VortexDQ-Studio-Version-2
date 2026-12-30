/** The effects of the video editor. What they do to the picture is in `shaders.ts`. */

export type TEffectKind =
  | 'greenscreen'
  | 'film'
  | 'balance'
  | 'glint'
  | 'godrays'
  | 'blur'
  | 'lens'
  | 'wave'
  | 'vignette'
  | 'grain'
  | 'oldfilm'
  | 'glitch'
  | 'tape'
  | 'pixels'
  | 'neon'
  | 'mirror'
  | 'soft'
  | 'sharp'
  | 'beat';

export interface IEffect {
  id: string;
  kind: TEffectKind;
  values: Record<string, number | string>;
}

export interface IEffectSetting {
  min?: number;
  max?: number;
  /** A number, a color like #00ff00, or one of `options` */
  start: number | string;
  options?: string[];
}

export const FILM_LOOKS = ['TEAL_ORANGE', 'CINEMATIC', 'BLUE_TINT', 'GREEN_TINT'];

/** In the order of the list. Without `options` or a color, a setting is a slider. */
export const EFFECTS: Record<TEffectKind, Record<string, IEffectSetting>> = {
  greenscreen: {
    color: { start: '#00d000' },
    black: { min: 0, max: 0.9, start: 0.1 },
    white: { min: 0.1, max: 1, start: 0.9 },
    spill: { min: 0, max: 1, start: 1 },
  },
  film: {
    look: { start: 'TEAL_ORANGE', options: FILM_LOOKS },
    amount: { min: 0, max: 1, start: 0.6 },
  },
  balance: {
    lift: { min: -0.4, max: 0.4, start: 0 },
    gamma: { min: 0.4, max: 2.2, start: 1 },
    gain: { min: 0.4, max: 2, start: 1 },
    shadows: { start: '#808080' },
    highlights: { start: '#808080' },
  },
  glint: {
    rays: { min: 2, max: 8, start: 4 },
    length: { min: 0.02, max: 0.5, start: 0.15 },
    tolerance: { min: 0.2, max: 1, start: 0.85 },
    amount: { min: 0, max: 1, start: 0.6 },
  },
  godrays: {
    x: { min: -0.2, max: 1.2, start: 0.5 },
    y: { min: -0.2, max: 1.2, start: 0.1 },
    length: { min: 0.05, max: 1, start: 0.5 },
    tolerance: { min: 0, max: 1, start: 0.6 },
    amount: { min: 0, max: 2, start: 0.8 },
  },
  blur: {
    length: { min: 0, max: 0.2, start: 0.03 },
    angle: { min: 0, max: 180, start: 0 },
  },
  lens: { amount: { min: -0.5, max: 0.8, start: 0.25 } },
  wave: {
    size: { min: 0.002, max: 0.08, start: 0.02 },
    speed: { min: 0, max: 10, start: 3 },
  },
  vignette: {
    radius: { min: 0.1, max: 1, start: 0.55 },
    smooth: { min: 0.05, max: 1, start: 0.45 },
    opacity: { min: 0, max: 1, start: 0.1 },
  },
  grain: {
    size: { min: 1, max: 8, start: 2 },
    amount: { min: 0, max: 1, start: 0.3 },
  },
  oldfilm: {
    flicker: { min: 0, max: 1, start: 0.4 },
    jump: { min: 0, max: 1, start: 0.3 },
    lines: { min: 0, max: 6, start: 3 },
    dust: { min: 0, max: 1, start: 0.4 },
    sepia: { min: 0, max: 1, start: 0.8 },
  },
  glitch: {
    amount: { min: 0, max: 1, start: 0.5 },
    speed: { min: 1, max: 20, start: 8 },
  },
  tape: { amount: { min: 0, max: 1, start: 0.6 } },
  pixels: { size: { min: 0.004, max: 0.08, start: 0.02 } },
  neon: {
    color: { start: '#2ff59f' },
    amount: { min: 0, max: 1, start: 1 },
  },
  mirror: { rays: { min: 1, max: 8, start: 1 } },
  soft: { size: { min: 0, max: 0.05, start: 0.012 } },
  sharp: { amount: { min: 0, max: 2, start: 0.8 } },
  beat: {
    amount: { min: 0, max: 0.4, start: 0.12 },
    speed: { min: 30, max: 200, start: 120 },
  },
};

export function makeEffect(id: string, kind: TEffectKind): IEffect {
  const settings = Object.entries(EFFECTS[kind]).map(([name, { start }]) => [name, start]);
  return { id, kind, values: Object.fromEntries(settings) };
}

/** Keeps values from files and agents inside what is possible */
export function tidyEffect(effect: IEffect): IEffect | null {
  const settings = Object.prototype.hasOwnProperty.call(EFFECTS, effect.kind)
    ? EFFECTS[effect.kind]
    : null;
  if (!settings) return null;
  const values = Object.entries(settings).map(([name, { min, max, start, options }]) => {
    const value = effect.values?.[name];
    if (typeof value !== typeof start) return [name, start];
    if (typeof value === 'number') return [name, Math.min(max, Math.max(min, value))];
    const isGood = options ? options.includes(value) : /^#[0-9a-f]{6}$/i.test(value);
    return [name, isGood ? value : start];
  });
  return { ...effect, values: Object.fromEntries(values) };
}

/** From Kdenlive: which part of the picture changes first is in a gray picture for each wipe */
export const WIPES = [
  'clock',
  'symmetric_clock',
  'radial',
  'radial-bars',
  'square',
  'square2',
  'square2-bars',
  'spiral',
  'spiral2',
  'burst',
  'cloud',
  'curtain',
  'horizontal_blinds',
  'checkerboard_small',
  'linear_x',
  'linear_y',
  'bi-linear_x',
  'bi-linear_y',
] as const;
export type TWipe = typeof WIPES[number];
export const isWipe = (name: string): name is TWipe => WIPES.includes(name as TWipe);

export const WIPE_WIDTH = 480;
export const WIPE_HEIGHT = 270;
const SOFTNESS = 0.1;

/**
 * How much there is of the new picture, 0 to 255 for each place, when this part of the wipe is done.
 * Ported from transition_luma of MLT, Copyright (C) Meltytech, LLC, LGPL-2.1-or-later.
 */
export function wipeMask(wipe: Uint16Array, part: number): Uint8Array {
  const position = part * (1 + SOFTNESS);
  return Uint8Array.from(wipe, value => {
    const step = Math.min(1, Math.max(0, (position - value / 65535) / SOFTNESS));
    return Math.round(step * step * (3 - 2 * step) * 255);
  });
}

/**
 * Fast ways to go to the next clip. The first one moves away in the first half, the next one comes in
 * during the second half, so there is only one picture at a time. What they do is in `shaders.ts`.
 */
export const JUMPS = [
  'whip-left',
  'whip-right',
  'whip-up',
  'whip-down',
  'punch-in',
  'punch-out',
  'twirl',
  'jump-glitch',
  'jump-flash',
  'jump-blur',
  'jump-pixels',
  'jump-shake',
] as const;
export type TJump = typeof JUMPS[number];
export const isJump = (name: string): name is TJump => JUMPS.includes(name as TJump);

const SIMPLE = ['none', 'fade', 'fadeblack', 'slideleft', 'wipeleft'];
export const isTransition = (name: string) => SIMPLE.includes(name) || isWipe(name) || isJump(name);
