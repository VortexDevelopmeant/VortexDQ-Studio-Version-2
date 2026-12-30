import { IWord } from './project';

/** Makes captions of what the speech recognition heard */

export interface IHeard {
  words: IWord[];
  segments: IWord[];
}

/** Languages that do not put spaces between words */
const DENSE = /[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
const DENSE_PART = 6;

/** Divides the time over the words, longer words get more */
export function spread(text: string, start: number, end: number): IWord[] {
  const clean = text.trim();
  if (!clean) return [];
  const parts = DENSE.test(clean)
    ? Array.from({ length: Math.ceil(clean.length / DENSE_PART) }, (_, i) =>
        clean.slice(i * DENSE_PART, (i + 1) * DENSE_PART),
      )
    : clean.split(/\s+/);
  const letters = parts.reduce((sum, part) => sum + part.length + 1, 0);
  let time = start;
  return parts.map(part => {
    const from = time;
    time += ((end - start) * (part.length + 1)) / letters;
    return { text: part, start: from, end: time };
  });
}

/** Leaves out sounds like [Music], and puts the pieces of long words together */
export function toWords({ words, segments }: IHeard, offset: number): IWord[] {
  const isDense = segments.some(({ text }) => DENSE.test(text));
  const all = isDense
    ? segments.flatMap(({ text, start, end }) => spread(text, start, end))
    : words.reduce((found: IWord[], word) => {
        const last = found[found.length - 1];
        if (last && !/^\s/.test(word.text)) {
          found[found.length - 1] = { ...last, text: last.text + word.text, end: word.end };
        } else {
          found.push(word);
        }
        return found;
      }, []);

  let isSound = false;
  return all
    .map(word => ({
      text: word.text.trim(),
      start: word.start + offset,
      end: Math.max(word.end, word.start + 0.05) + offset,
    }))
    .filter(({ text }) => {
      if (/^[[(*♪]/.test(text)) isSound = true;
      const keep = !isSound && /[\p{L}\p{N}]/u.test(text);
      if (/[\])*♪]$/.test(text)) isSound = false;
      return keep;
    });
}

/** Words that belong together, to translate them in one go */
export function sentences(words: IWord[]): IWord[] {
  const found: IWord[] = [];
  let isNew = true;
  words.forEach(word => {
    const last = found[found.length - 1];
    if (isNew || word.start - last.end > 1 || last.text.length > 160) {
      found.push({ ...word });
    } else {
      last.text += ` ${word.text}`;
      last.end = word.end;
    }
    isNew = /[.!?]$/.test(word.text);
  });
  return found;
}

/** Where to cut long sound: at the quietest place near the end of each part, in samples */
export function quietCuts(samples: Float32Array, rate: number, longest: number): number[] {
  const cuts = [0];
  const step = Math.round(rate / 10);
  while (samples.length - cuts[cuts.length - 1] > longest * rate) {
    const last = cuts[cuts.length - 1] + longest * rate;
    let best = last;
    let quietest = Infinity;
    for (let at = last - 6 * rate; at + step <= last; at += step) {
      let sum = 0;
      for (let i = at; i < at + step; i++) sum += samples[i] * samples[i];
      if (sum < quietest) {
        quietest = sum;
        best = at + step / 2;
      }
    }
    cuts.push(Math.round(best));
  }
  return [...cuts, samples.length];
}
