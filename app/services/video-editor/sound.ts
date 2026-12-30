import { IMoment } from './moments';

/** What can be done to a sound. The preview and the finished video use the same filters. */

export interface ITune {
  /** Louder or quieter low, middle and high tones, in dB */
  low: number;
  middle: number;
  high: number;
  /** Takes out steady noise like fans, 0 to 1 */
  noise: number;
  /** Silence between words, against keyboards and echo of the game, 0 to 1 */
  gate: number;
  /** Makes quiet and loud parts more alike, 0 to 1 */
  even: number;
  /** Softer s-sounds, 0 to 1 */
  esses: number;
  /** Half tones higher or lower */
  pitch: number;
  /** 0 to 1 */
  echo: number;
}

export const FLAT: ITune = {
  low: 0,
  middle: 0,
  high: 0,
  noise: 0,
  gate: 0,
  even: 0,
  esses: 0,
  pitch: 0,
  echo: 0,
};

/** Lowest and highest value of each */
export const TUNE_LIMITS: Record<keyof ITune, [number, number]> = {
  low: [-15, 15],
  middle: [-15, 15],
  high: [-15, 15],
  noise: [0, 1],
  gate: [0, 1],
  even: [0, 1],
  esses: [0, 1],
  pitch: [-12, 12],
  echo: [0, 1],
};

export const TUNES = {
  voice: { low: -2, middle: 1.5, high: 2.5, noise: 0.55, gate: 0.25, even: 0.6, esses: 0.35 },
  noise: { noise: 0.9, gate: 0.6 },
  podcast: { low: 4, middle: -1, high: 2, noise: 0.35, even: 0.75, esses: 0.4 },
  music: { low: 3, high: 2 },
  phone: { low: -15, middle: 8, high: -15, even: 0.8 },
  deep: { pitch: -5, low: 3 },
  tiny: { pitch: 7 },
  cave: { echo: 0.7, high: -3 },
};
export type TTuneName = keyof typeof TUNES;

export const isFlat = (tune: ITune) => Object.values(tune).every(value => Math.abs(value) < 0.001);

export function tidyTune(tune?: Partial<ITune>): ITune {
  const values = Object.entries(TUNE_LIMITS).map(([name, [low, high]]) => {
    const value = Number(tune?.[name as keyof ITune]) || 0;
    return [name, Math.min(high, Math.max(low, value))];
  });
  return Object.fromEntries(values);
}

const number = (value: number) => String(Math.round(value * 10000) / 10000);

/** One filter does not go below half the speed */
export function speedFilters(speed: number): string[] {
  if (Math.abs(speed - 1) < 0.0001) return [];
  if (speed >= 0.5) return [`atempo=${number(speed)}`];
  return ['atempo=0.5', `atempo=${number(speed * 2)}`];
}

/** In shared-resources/video-editor, where ffmpeg is started, because paths are hard to write in filters */
const VOICE_MODEL = 'voice.rnnn';

/** Wants a sound with a rate of 48000 */
export function tuneFilters(tune: ITune): string[] {
  const { low, middle, high, noise, gate, even, esses, pitch, echo } = tune;
  const filters: string[] = [];
  if (noise) {
    // Rumble is below every voice, and the rest is done by a network that knows how voices sound
    const mix = 1 - 10 ** ((-32 * noise) / 20);
    filters.push(
      'highpass=f=75',
      `afftdn=nr=${number(4 + noise * 9)}:nf=-45`,
      `arnndn=m=${VOICE_MODEL}:mix=${number(mix)}`,
    );
  }
  if (gate) {
    // -50 to -26 dB
    const threshold = 10 ** ((-50 + gate * 24) / 20);
    filters.push(`agate=threshold=${number(threshold)}:ratio=4:range=0.03:attack=8:release=220`);
  }
  if (low) filters.push(`bass=g=${number(low)}:f=160`);
  if (middle) filters.push(`equalizer=f=1500:t=q:w=0.7:g=${number(middle)}`);
  if (high) filters.push(`treble=g=${number(high)}:f=5000`);
  if (esses) filters.push(`deesser=i=${number(esses)}:m=0.6:f=0.5`);
  if (even) filters.push(`dynaudnorm=f=250:g=15:m=${number(1 + even * 9)}:p=0.85`);
  if (pitch) {
    const higher = 2 ** (pitch / 12);
    filters.push(
      `asetrate=${Math.round(48000 * higher)}`,
      'aresample=48000',
      ...speedFilters(1 / higher),
    );
  }
  if (echo) {
    filters.push(`aecho=0.85:0.8:140|290:${number(echo * 0.6)}|${number(echo * 0.35)}`);
  }
  return filters;
}

/* ---------- volume that changes ---------- */

export interface IVolumeKey {
  /** Seconds in the file */
  time: number;
  /** Times the volume of the sound, 0 to 1.5 */
  value: number;
}

export const MOST_VOLUME = 4;
export const MOST_KEY = 1.5;

/** How loud it is at this time. `keys` are in order. */
export function volumeAt(keys: IVolumeKey[], time: number): number {
  if (!keys.length) return 1;
  const next = keys.findIndex(key => key.time > time);
  if (next === 0) return keys[0].value;
  if (next < 0) return keys[keys.length - 1].value;
  const [a, b] = [keys[next - 1], keys[next]];
  return a.value + ((b.value - a.value) * (time - a.time)) / (b.time - a.time);
}

/** Changes the point that is there already, or adds one */
export function setVolumeKey(keys: IVolumeKey[], time: number, value: number): IVolumeKey[] {
  const near = keys.find(key => Math.abs(key.time - time) < 0.05);
  return [
    ...keys.filter(key => key !== near),
    { time: near?.time ?? time, value: Math.min(MOST_KEY, Math.max(0, value)) },
  ].sort((a, b) => a.time - b.time);
}

/** The volume as a filter, for a sound that starts at `start` in the file and has its speed already */
export function volumeFilters(
  volume: number,
  keys: IVolumeKey[],
  start: number,
  speed: number,
): string[] {
  if (!keys.length) return [`volume=${number(volume)}`];
  const points = keys.map(({ time, value }) => ({
    time: Math.round(((time - start) / speed) * 1000) / 1000,
    value: value * volume,
  }));
  const last = points[points.length - 1];
  // Added up, because ffmpeg does not allow many levels of brackets
  const parts = [
    `lt(t,${points[0].time})*${number(points[0].value)}`,
    ...points.slice(1).flatMap((b, i) => {
      const a = points[i];
      if (b.time <= a.time) return [];
      const steep = number((b.value - a.value) / (b.time - a.time));
      return [`gte(t,${a.time})*lt(t,${b.time})*(${number(a.value)}+(t-(${a.time}))*(${steep}))`];
    }),
    `gte(t,${last.time})*${number(last.value)}`,
  ];
  // In small steps, or it would be heard
  return ['asetnsamples=n=240:p=0', `volume=volume='${parts.join('+')}':eval=frame`];
}

/** Points that make a sound quiet while somebody talks. Everything is in seconds of the file. */
export function duckKeys(talk: IMoment[], quiet: number): IVolumeKey[] {
  const [down, up] = [0.25, 0.6];
  // Short breaks between sentences are not worth coming back for
  const joined: IMoment[] = [];
  [...talk]
    .sort((a, b) => a.start - b.start)
    .forEach(part => {
      const last = joined[joined.length - 1];
      if (last && part.start - last.end < 1.5) last.end = Math.max(last.end, part.end);
      else joined.push({ ...part });
    });
  return joined.flatMap(({ start, end }) => [
    { time: start - down, value: 1 },
    { time: start, value: quiet },
    { time: end, value: quiet },
    { time: end + up, value: 1 },
  ]);
}
