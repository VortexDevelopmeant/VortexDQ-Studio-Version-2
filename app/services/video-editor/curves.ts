/**
 * Movement between points in time. The curve is the "Smooth" one of Natron: it never goes past the
 * values that the user chose. Ported from Engine/Interpolation.cpp (autoComputeDerivatives and
 * interpolate), Copyright (C) The Natron developers, GPL-2.0-or-later.
 */

export interface IPlacement {
  /** Middle of the picture, 0 to 1 */
  x: number;
  y: number;
  /** 1 is as big as it fits */
  scale: number;
  /** Degrees */
  rotation: number;
  opacity: number;
}

export interface IMoveKey extends IPlacement {
  /** Seconds in the file */
  time: number;
}

export const CENTERED: IPlacement = { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 };
const NAMES = Object.keys(CENTERED) as (keyof IPlacement)[];

/** Steepness at the point in the middle, per second */
function slope([before, p, after]: { time: number; value: number }[]) {
  if (!before || !after) return 0;
  // It turns around here
  if (
    (before.value > p.value && p.value < after.value) ||
    (before.value < p.value && p.value > after.value)
  ) {
    return 0;
  }
  const steep = (after.value - before.value) / (after.time - before.time);
  // The handles of the curve stay between the values at both sides
  const limit = (a: typeof p, b: typeof p) => (3 * (b.value - a.value)) / (b.time - a.time);
  const [left, right] = [limit(before, p), limit(p, after)];
  const most = Math.min(Math.abs(left), Math.abs(right));
  return Math.sign(steep) * Math.min(Math.abs(steep), most);
}

export function curve(points: { time: number; value: number }[], time: number): number {
  const next = points.findIndex(point => point.time > time);
  if (next === 0) return points[0].value;
  if (next < 0) return points[points.length - 1].value;
  const [a, b] = [points[next - 1], points[next]];
  const length = b.time - a.time;
  const t = (time - a.time) / length;
  const start = slope([points[next - 2], a, b]) * length;
  const end = slope([a, b, points[next + 1]]) * length;
  const by = b.value - a.value;
  return (
    a.value + start * t + (3 * by - 2 * start - end) * t ** 2 + (start + end - 2 * by) * t ** 3
  );
}

/** Where the picture is at this time. `keys` are in order. */
export function placementAt(keys: IMoveKey[], time: number): IPlacement {
  if (!keys.length) return CENTERED;
  const found = NAMES.map(name => [
    name,
    curve(
      keys.map(key => ({ time: key.time, value: key[name] })),
      time,
    ),
  ]);
  return Object.fromEntries(found);
}

/** Moves the picture: always the same place, or only at this time when there is movement already */
export function changePlacement(keys: IMoveKey[], time: number, patch: Partial<IPlacement>) {
  return keys.length > 1
    ? setKey(keys, time, patch)
    : [{ time, ...CENTERED, ...keys[0], ...patch }];
}

/** Changes the point at this time, or adds one */
export function setKey(keys: IMoveKey[], time: number, patch: Partial<IPlacement>): IMoveKey[] {
  const near = keys.find(key => Math.abs(key.time - time) < 0.05);
  const changed = { ...placementAt(keys, time), time: near?.time ?? time, ...patch };
  return [...keys.filter(key => key !== near), changed].sort((a, b) => a.time - b.time);
}
