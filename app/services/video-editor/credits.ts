import { IMedia, makeClip } from './project';

/** End titles: names that go up over a plain background */

export interface ICredits {
  /** One for each line: "# Heading", "Role: Name", a name, or empty for some room */
  text: string;
  isRolling: boolean;
  color: string;
  /** Of roles and headings */
  accent: string;
  background: string;
}

export interface ICreditsLine {
  kind: 'heading' | 'pair' | 'name' | 'space';
  left: string;
  right: string;
}

export const MAX_CREDITS = 6000;

export function readCredits(text: string): ICreditsLine[] {
  return text
    .slice(0, MAX_CREDITS)
    .split('\n')
    .map(line => {
      const clean = line.trim();
      if (!clean) return { kind: 'space', left: '', right: '' };
      if (clean.startsWith('#')) {
        return { kind: 'heading', left: clean.replace(/^#+\s*/, ''), right: '' };
      }
      // Not the one in a link
      const [, left, right] = /^([^:]{1,60}):\s+(.+)$/.exec(clean) ?? [];
      return right ? { left, right, kind: 'pair' } : { kind: 'name', left: clean, right: '' };
    });
}

/** As parts of the shortest side */
const HEIGHTS = { heading: 0.15, pair: 0.075, name: 0.075, space: 0.06 };
const SIZES = { heading: 0.085, pair: 0.042, name: 0.05, space: 0 };
const FONT = '"Segoe UI", system-ui, sans-serif';

const contentHeight = (lines: ICreditsLine[], side: number) =>
  lines.reduce((sum, { kind }) => sum + HEIGHTS[kind] * side, 0);

/** Rolling ones start below the picture and end above it */
export function creditsHeight(credits: ICredits, width: number, height: number) {
  if (!credits.isRolling) return height;
  const content = contentHeight(readCredits(credits.text), Math.min(width, height));
  return Math.ceil((content + height * 2) / 2) * 2;
}

/** A second or so for each line, so it can be read */
export function creditsSeconds(credits: ICredits) {
  const lines = readCredits(credits.text).length;
  return Math.min(180, Math.max(5, credits.isRolling ? 5 + lines * 0.9 : 3 + lines * 0.4));
}

/** Draws all of it, which is higher than the picture when it rolls. `offset` is what is above it. */
export function drawCredits(
  context: CanvasRenderingContext2D,
  credits: ICredits,
  width: number,
  height: number,
  offset = 0,
) {
  const { text, isRolling, color, accent, background } = credits;
  const lines = readCredits(text);
  const side = Math.min(width, height);
  context.save();
  context.fillStyle = background;
  context.fillRect(0, 0, width, context.canvas.height);
  context.textBaseline = 'middle';
  const content = contentHeight(lines, side);
  // What does not fit gets smaller
  const scale = isRolling ? 1 : Math.min(1, (height * 0.92) / content);
  let y = isRolling ? height - offset : (height - content * scale) / 2;
  const write = (
    words: string,
    x: number,
    most: number,
    size: number,
    align: CanvasTextAlign,
    fill: string,
    weight: number,
  ) => {
    context.font = `${weight} ${size}px ${FONT}`;
    context.textAlign = align;
    context.fillStyle = fill;
    context.fillText(words, x, y, most);
  };
  lines.forEach(({ kind, left, right }) => {
    const room = HEIGHTS[kind] * side * scale;
    const size = SIZES[kind] * side * scale;
    y += room / 2;
    // The rest is not seen now
    if (y > -room && y < context.canvas.height + room) {
      const gap = side * 0.02;
      const half = width * 0.46;
      if (kind === 'heading') write(left, width / 2, width * 0.92, size, 'center', accent, 800);
      if (kind === 'name') write(left, width / 2, width * 0.92, size, 'center', color, 600);
      if (kind === 'pair') {
        write(left, width / 2 - gap, half, size, 'right', accent, 400);
        write(right, width / 2 + gap, half, size, 'left', color, 600);
      }
    }
    y += room / 2;
  });
  context.restore();
}

/** Has no file, the picture is made when it is needed */
const MEDIA: IMedia = {
  path: '',
  kind: 'image',
  duration: 0,
  width: 1920,
  height: 1080,
  fps: 0,
  audioTracks: 0,
  codec: 'png',
};

export const makeCredits = (id: string, credits: ICredits) => ({
  ...makeClip(id, MEDIA),
  credits,
  fit: 'fill' as const,
  end: creditsSeconds(credits),
});
