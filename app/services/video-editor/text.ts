import { ICaption, IProject, IText } from './project';

/** Draws the texts, for the preview and for the finished video */

type TContext = CanvasRenderingContext2D;

const FONT = '"Segoe UI", system-ui, sans-serif';

export interface IBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface IPart {
  text: string;
  color: string;
}

interface IStyle {
  /** Pixels */
  size: number;
  /** Middle of the text, in pixels */
  x: number;
  y: number;
  background: string;
  outline: boolean;
}

/** @returns where it is, to only save that part */
function drawLines(context: TContext, rows: IPart[][], style: IStyle): IBox {
  const { size, x, y, background, outline } = style;
  context.font = `800 ${size}px ${FONT}`;
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.lineJoin = 'round';
  const height = size * 1.25;
  const pad = size * 0.32;
  const measure = (row: IPart[]) => context.measureText(row.map(part => part.text).join('')).width;
  const widest = Math.max(...rows.map(measure));
  const box = {
    x: x - widest / 2 - pad,
    y: y - (height * rows.length) / 2 - pad / 2,
    width: widest + pad * 2,
    height: height * rows.length + pad,
  };
  if (background) {
    context.fillStyle = background;
    context.beginPath();
    context.roundRect(box.x, box.y, box.width, box.height, size * 0.18);
    context.fill();
  }
  rows.forEach((row, i) => {
    let left = x - measure(row) / 2;
    const middle = y + (i - (rows.length - 1) / 2) * height;
    if (outline) {
      context.lineWidth = size * 0.16;
      context.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      context.strokeText(row.map(part => part.text).join(''), left, middle);
    }
    row.forEach(part => {
      context.fillStyle = part.color;
      context.fillText(part.text, left, middle);
      left += context.measureText(part.text).width;
    });
  });
  return box;
}

export function drawText(context: TContext, text: IText, width: number, height: number): IBox {
  const rows = text.text.split('\n').map(line => [{ text: line, color: text.color }]);
  return drawLines(context, rows, {
    size: text.size * Math.min(width, height),
    x: text.x * width,
    y: text.y * height,
    background: text.background,
    outline: !text.background,
  });
}

/** Breaks a caption in two when it would be wider than the picture */
export function drawCaption(
  context: TContext,
  caption: ICaption,
  project: IProject,
  width: number,
  height: number,
): IBox {
  const size = project.captionSize * Math.min(width, height);
  context.font = `800 ${size}px ${FONT}`;
  const rows: IPart[][] = [[]];
  caption.words.forEach((word, i) => {
    const row = rows[rows.length - 1];
    const before = row.map(part => part.text).join('');
    const text = before ? ` ${word}` : word;
    const part = { text, color: i === caption.active ? project.captionColor : '#ffffff' };
    if (before && context.measureText(before + text).width > width * 0.88) {
      rows.push([{ ...part, text: word }]);
    } else {
      row.push(part);
    }
  });
  const isBoxed = project.captionStyle === 'boxed';
  return drawLines(context, rows, {
    size,
    x: width / 2,
    y: project.captionY * height,
    background: isBoxed ? 'rgba(0, 0, 0, 0.75)' : '',
    outline: !isBoxed,
  });
}

export const TEXT_FADE = 0.3;

/** How visible a text is, 0 to 1 */
export function textOpacity({ start, end, fade }: IText, time: number) {
  if (time < start || time >= end) return 0;
  if (!fade) return 1;
  const length = Math.min(TEXT_FADE, (end - start) / 2);
  return Math.min(1, (time - start) / length, (end - time) / length);
}
