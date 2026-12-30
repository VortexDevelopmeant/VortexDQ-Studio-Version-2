import { IMoment } from './moments';
import { IClip, IProject, SHORTEST } from './project';

/**
 * Tools that cut and place clips by what is in them. Cutting by text and syncing by sound work the way
 * they do in Kdenlive (src/dialogs/textbasededit.cpp and src/lib/audio/*). Copyright (C) Jean-Baptiste
 * Mardelle, Simon A. Eugster and others, GPL-3.0-only OR LicenseRef-KDE-Accepted-GPL.
 */

/** What is left of a clip without these parts. Times are seconds in the file. */
export function keepParts(clip: IClip, cuts: IMoment[]): IMoment[] {
  let parts: IMoment[] = [{ start: clip.start, end: clip.end }];
  cuts.forEach(cut => {
    parts = parts.flatMap(part => {
      if (cut.start >= part.end || cut.end <= part.start) return [part];
      return [
        { start: part.start, end: cut.start },
        { start: cut.end, end: part.end },
      ];
    });
  });
  return parts.filter(({ start, end }) => end - start >= SHORTEST);
}

/** Takes parts out of a clip, what comes after moves up */
export function cutOut(
  project: IProject,
  id: string,
  cuts: IMoment[],
  makeId: () => string,
): IProject {
  const index = project.clips.findIndex(clip => clip.id === id);
  if (index < 0 || !cuts.length) return project;
  const clip = project.clips[index];
  const parts = keepParts(clip, cuts).map((part, i) => ({
    ...clip,
    ...part,
    id: i ? makeId() : clip.id,
    transition: i ? ('none' as const) : clip.transition,
  }));
  const clips = [...project.clips];
  clips.splice(index, 1, ...parts);
  return { ...project, clips };
}

/** Cuts a clip at these times, nothing is lost */
export function splitAt(
  project: IProject,
  id: string,
  times: number[],
  makeId: () => string,
): IProject {
  const clip = project.clips.find(item => item.id === id);
  if (!clip) return project;
  const inside = times.filter(time => time > clip.start + SHORTEST && time < clip.end - SHORTEST);
  if (!inside.length) return project;
  const edges = [clip.start, ...inside, clip.end];
  const parts = inside.concat(clip.end).map((end, i) => ({
    ...clip,
    end,
    start: edges[i],
    id: i ? makeId() : clip.id,
    transition: i ? ('none' as const) : clip.transition,
  }));
  const clips = [...project.clips];
  clips.splice(clips.indexOf(clip), 1, ...parts);
  return { ...project, clips };
}

/** Values for each second that `silences` wants */
export const SILENCE_PER_SECOND = 20;

/** Where nobody says anything for a while. `levels` start at the beginning of the clip. */
export function silences(levels: number[], offset: number, shortest = 0.8): IMoment[] {
  if (!levels.length) return [];
  const sorted = [...levels].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.9)];
  const floor = sorted[Math.floor(sorted.length * 0.05)];
  // Between the noise of the room and the voice, closer to the noise
  const limit = Math.min(floor + (loud - floor) * 0.35, loud - 12);
  const found: IMoment[] = [];
  let from = -1;
  [...levels, Infinity].forEach((level, i) => {
    if (level < limit) {
      if (from < 0) from = i;
      return;
    }
    if (from >= 0 && i - from >= shortest * SILENCE_PER_SECOND) {
      // Leaves room to breathe
      const start = from / SILENCE_PER_SECOND + (from ? 0.15 : 0);
      const end = i / SILENCE_PER_SECOND - (level === Infinity ? 0 : 0.15);
      if (end - start > 0.2) found.push({ start: start + offset, end: end + offset });
    }
    from = -1;
  });
  return found;
}

/* ---------- sync by sound ---------- */

export const ENVELOPE_PER_SECOND = 100;

/** How loud it is, 100 times a second, around zero */
export function envelope(samples: Int16Array, rate: number): Float64Array {
  const step = Math.floor(rate / ENVELOPE_PER_SECOND);
  const values = new Float64Array(Math.floor(samples.length / step));
  let total = 0;
  values.forEach((_, i) => {
    let sum = 0;
    for (let k = i * step; k < (i + 1) * step; k++) sum += Math.abs(samples[k]);
    values[i] = sum / step;
    total += values[i];
  });
  return values.map(value => value - total / values.length);
}

function fft(re: Float64Array, im: Float64Array) {
  const { length } = re;
  for (let i = 1, j = 0; i < length; i++) {
    let bit = length >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= length; size *= 2) {
    const angle = (-2 * Math.PI) / size;
    for (let k = 0; k < size / 2; k++) {
      const [wr, wi] = [Math.cos(angle * k), Math.sin(angle * k)];
      for (let a = k; a < length; a += size) {
        const b = a + size / 2;
        const r = re[b] * wr - im[b] * wi;
        const i = re[b] * wi + im[b] * wr;
        re[b] = re[a] - r;
        im[b] = im[a] - i;
        re[a] += r;
        im[a] += i;
      }
    }
  }
}

/**
 * Finds where one sound is in another one.
 * @returns seconds that `sub` starts after `main`, and how much better that fits than any other place
 */
export function findOffset(main: Float64Array, sub: Float64Array) {
  const size = 2 ** Math.ceil(Math.log2(main.length + sub.length));
  const [re, im] = [new Float64Array(size), new Float64Array(size)];
  // Both at once: one as the real, the other as the imaginary part
  re.set(main);
  im.set(sub);
  fft(re, im);
  const [productRe, productIm] = [new Float64Array(size), new Float64Array(size)];
  for (let i = 0; i < size; i++) {
    const j = (size - i) % size;
    const [ar, ai] = [(re[i] + re[j]) / 2, (im[i] - im[j]) / 2];
    const [br, bi] = [(im[i] + im[j]) / 2, (re[j] - re[i]) / 2];
    productRe[i] = ar * br + ai * bi;
    // Turned around, which makes the next one the way back
    productIm[i] = -(ai * br - ar * bi);
  }
  fft(productRe, productIm);
  let best = 0;
  productRe.forEach((value, i) => (best = value > productRe[best] ? i : best));
  const shift = best >= main.length ? best - size : best;

  // Unrelated sounds fit a little in many places, the same sound fits in one
  let second = 0;
  productRe.forEach((value, i) => {
    const far = Math.abs(i - best);
    if (Math.min(far, size - far) > ENVELOPE_PER_SECOND / 2) second = Math.max(second, value);
  });
  const match = productRe[best] / (second || 1);
  return { match, seconds: shift / ENVELOPE_PER_SECOND };
}
