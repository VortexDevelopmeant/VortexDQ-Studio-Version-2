/** Cuts sound into sentences and packs it. Has no side effects, so it can be tested. */

export const RATE = 16000;
const FRAME = RATE / 50; // 20 ms
const PAUSE = 0.45;
const SHORTEST = 0.5;
const LONGEST = 7;
/** Kept in front, because the start of a word is quiet */
const BEFORE = 0.3;

/** Gives back pieces of speech, cut where someone pauses */
export class SpeechCutter {
  private rest: number[] = [];
  private frames: Float32Array[] = [];
  private speaking = false;
  private voiced = 0;
  private quiet = 0;
  private noise = 0.003;

  add(samples: Float32Array): Float32Array[] {
    const found: Float32Array[] = [];
    this.rest.push(...samples);
    let at = 0;
    for (; at + FRAME <= this.rest.length; at += FRAME) {
      const piece = this.frame(Float32Array.from(this.rest.slice(at, at + FRAME)));
      if (piece) found.push(piece);
    }
    this.rest = this.rest.slice(at);
    return found;
  }

  private frame(frame: Float32Array): Float32Array | null {
    const loudness = Math.sqrt(frame.reduce((sum, x) => sum + x * x, 0) / frame.length);
    const isVoice = loudness > Math.max(0.008, this.noise * 3);
    // Learns how loud the room is: down at once, up slowly
    if (!isVoice || loudness < this.noise) {
      this.noise += (loudness - this.noise) * (loudness < this.noise ? 0.3 : 0.02);
    } else {
      this.noise *= 1.0005;
    }
    this.frames.push(frame);

    const seconds = (count: number) => (count * FRAME) / RATE;
    if (isVoice) {
      this.speaking = true;
      this.voiced += 1;
      this.quiet = 0;
    } else {
      this.quiet += 1;
    }
    if (!this.speaking) {
      this.frames = this.frames.slice(-Math.round((BEFORE * RATE) / FRAME));
      return null;
    }
    if (seconds(this.quiet) < PAUSE && seconds(this.frames.length) < LONGEST) return null;

    const isSpeech = seconds(this.voiced) >= SHORTEST;
    const piece = isSpeech ? join(this.frames) : null;
    this.frames = [];
    this.speaking = false;
    this.voiced = 0;
    this.quiet = 0;
    return piece;
  }
}

export function join(pieces: Float32Array[]) {
  const all = new Float32Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  pieces.forEach(piece => {
    all.set(piece, at);
    at += piece.length;
  });
  return all;
}

/** One channel, 16 bit */
export function toWav(samples: Float32Array, rate = RATE) {
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples.length * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((x, i) =>
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2),
  );
  return wav;
}

/** Takes out what the recognition makes of noise: [Music], (sighs), and music notes */
export function cleanSpeech(text: string) {
  const clean = text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(clean) ? clean : '';
}

const WORDS: [RegExp, string][] = [
  [/\bsubs\b/gi, 'subscribers'],
  [/\bsub\b/gi, 'subscription'],
  [/\bstream\b/gi, 'livestream'],
  [/\bstreams\b/gi, 'livestreams'],
  [/\bmods\b/gi, 'moderators'],
  [/\bgg\b/gi, 'good game'],
];

/** Writes out words that streamers use, or a sub becomes a submarine in the translation */
export function forTranslation(english: string) {
  return WORDS.reduce((text, [word, full]) => text.replace(word, full), english);
}
