/** Finds the best parts of a recording, from how loud it is compared to the minutes around it */

export const LOUDNESS_PER_SECOND = 2;

/** In dB, one value for each half second if nothing else is asked */
export function loudness(
  samples: Int16Array,
  rate: number,
  perSecond = LOUDNESS_PER_SECOND,
): number[] {
  const step = Math.floor(rate / perSecond);
  return Array.from({ length: Math.floor(samples.length / step) }, (_, i) => {
    let sum = 0;
    for (let k = i * step; k < (i + 1) * step; k++) sum += samples[k] * samples[k];
    return 10 * Math.log10(sum / step / 32768 ** 2 + 1e-7);
  });
}

export interface IMoment {
  start: number;
  end: number;
}

/** @returns at most `count` parts of this many seconds, in the order of the recording */
export function bestMoments(levels: number[], seconds: number, count: number): IMoment[] {
  const total = levels.length / LOUDNESS_PER_SECOND;
  if (total <= seconds) return [{ start: 0, end: total }];

  // Compared to two minutes around it, a loud game is not a highlight all the time
  const sums = [0];
  levels.forEach(level => sums.push(sums[sums.length - 1] + level));
  const around = 60 * LOUDNESS_PER_SECOND;
  const mean = (from: number, to: number) => {
    const [a, b] = [Math.max(0, from), Math.min(levels.length, to)];
    return (sums[b] - sums[a]) / (b - a);
  };
  const peaks = levels
    .map((_, i) => ({ i, score: mean(i - 1, i + 3) - mean(i - around, i + around) }))
    .sort((a, b) => b.score - a.score);

  const found: IMoment[] = [];
  for (const { i } of peaks) {
    if (found.length >= count) break;
    // What led to it is more interesting than what came after
    const wanted = i / LOUDNESS_PER_SECOND - seconds * 0.6;
    const start = Math.min(Math.max(0, wanted), total - seconds);
    if (found.every(other => Math.abs(other.start - start) >= seconds)) {
      found.push({ start, end: start + seconds });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
