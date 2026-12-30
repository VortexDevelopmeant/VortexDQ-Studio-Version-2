import { animate, isMoving } from './animation';
import { IPlacement, placementAt } from './curves';
import { IEffect, isJump, TJump, TWipe } from './effects';
import { IArea, ICamera, IClip, ILayer, IPlaced, TLook } from './project';

/**
 * Where the pictures go and what is done to their colors. The preview and the finished video both
 * use this, so they look the same.
 */

export interface IDrawing {
  effects: IEffect[];
  placement: IPlacement;
  /** Size of the picture when its scale is 1, in pixels of the result */
  box: { width: number; height: number };
  /** Seconds in the clip */
  time: number;
  ground: 'nothing' | 'black' | 'white';
  wipe?: { name: TWipe; part: number };
  jump?: { name: TJump; part: number };
}

export interface IPiece {
  /** Part of the file, 0 to 1 */
  from: IArea;
  /** Pixels in the result */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The unsharp copy behind a picture that does not fill the screen */
  blurred: boolean;
}

/** Of the copy behind a picture: how unsharp, as part of the shortest side, and how dark */
export const BLUR = 0.037;
export const DIM = 0.6;

/** The biggest part of this shape, 0 to 1. `focus` says which part stays. */
function cut(part: IArea, sourceShape: number, shape: number, focus: number): IArea {
  const partShape = (sourceShape * part.width) / part.height;
  if (partShape > shape) {
    const width = part.width * (shape / partShape);
    return { ...part, width, x: part.x + (part.width - width) * focus };
  }
  const height = part.height * (partShape / shape);
  return { ...part, height, y: part.y + (part.height - height) / 2 };
}

const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The biggest part of a camera with this shape, around the face */
function cutCamera(camera: ICamera, sourceShape: number, shape: number): IArea {
  const part = cut(camera, sourceShape, shape, 0.5);
  const { face } = camera;
  if (!face) return part;
  return {
    ...part,
    x: between(face.x - part.width / 2, camera.x, camera.x + camera.width - part.width),
    // Shoulders are more interesting than the ceiling
    y: between(face.y - part.height * 0.45, camera.y, camera.y + camera.height - part.height),
  };
}

export const MAX_CAMERAS = 6;
/** How many cameras are next to each other, for each row */
const CAMERA_ROWS = [[], [1], [2], [3], [2, 2], [3, 2], [3, 3]];

/** How much of the height the cameras get */
const CAMERA_SHARES = [0, 0.36, 0.36, 0.28, 0.46, 0.46, 0.46];
export const cameraShare = ({ cameras, cameraSize }: IClip) =>
  cameraSize || CAMERA_SHARES[Math.min(cameras.length, MAX_CAMERAS)];

function cameraPieces(clip: IClip, width: number, height: number): IPiece[] {
  const { media, focus, camerasBelow } = clip;
  const cameras = clip.cameras.slice(0, MAX_CAMERAS);
  const shape = media.width / media.height;
  const rows = CAMERA_ROWS[cameras.length];
  const all = even(height * cameraShare(clip));
  const rest = height - all;
  const game: IPiece = {
    width,
    x: 0,
    y: camerasBelow ? 0 : all,
    height: rest,
    blurred: false,
    from: cut(WHOLE, shape, width / rest, focus),
  };
  let index = 0;
  const placed = rows.flatMap((count, row) => {
    // Whole even pixels, without a line between them
    const edge = (size: number, i: number, of: number) => even((size * i) / of);
    const top = edge(all, row, rows.length);
    const bottom = edge(all, row + 1, rows.length);
    return Array.from({ length: count }, (_, column) => {
      const left = edge(width, column, count);
      const box = { width: edge(width, column + 1, count) - left, height: bottom - top };
      index += 1;
      return {
        ...box,
        x: left,
        y: top + (camerasBelow ? rest : 0),
        blurred: false,
        from: cutCamera(cameras[index - 1], shape, box.width / box.height),
      };
    });
  });
  return [...placed, game];
}

const WHOLE: IArea = { x: 0, y: 0, width: 1, height: 1 };
const even = (size: number) => Math.round(size / 2) * 2;

export function pieces(clip: IClip, width: number, height: number): IPiece[] {
  const { media, focus, cameras } = clip;
  // Without a camera there is only the game
  const fit = clip.fit === 'camera' && !cameras.length ? 'fill' : clip.fit;
  const shape = media.width / media.height;
  const full = { width, height, x: 0, y: 0, blurred: false };
  if (fit === 'fill') return [{ ...full, from: cut(WHOLE, shape, width / height, focus) }];
  if (fit === 'camera') return cameraPieces(clip, width, height);

  const isWide = shape > width / height;
  const inside = isWide
    ? { width, height: even(width / shape) }
    : { height, width: even(height * shape) };
  const middle = {
    ...inside,
    x: even((width - inside.width) / 2),
    y: even((height - inside.height) / 2),
    blurred: false,
    from: WHOLE,
  };
  const isFull = inside.width >= width && inside.height >= height;
  if (fit === 'fit' || isFull) return [middle];
  return [{ ...full, blurred: true, from: cut(WHOLE, shape, width / height, 0.5) }, middle];
}

/** How much bigger a moving picture is, `part` is how far the clip is, 0 to 1 */
export function zoom(clip: IClip, part: number) {
  if (clip.motion === 'zoom-in') return 1 + 0.12 * part;
  if (clip.motion === 'zoom-out') return 1.12 - 0.12 * part;
  return 1;
}

const LOOKS: Record<TLook, { matrix?: number[]; contrast?: number; saturation?: number }> = {
  none: {},
  vivid: { contrast: 1.1, saturation: 1.35 },
  warm: { matrix: [1.08, 0, 0, 0, 1, 0, 0, 0, 0.86] },
  cold: { matrix: [0.88, 0, 0, 0, 1, 0, 0, 0, 1.1] },
  gray: { saturation: 0 },
  faded: { contrast: 0.82, saturation: 0.75 },
};

/** Red, green and blue of the result, each as red, green, blue and a fixed part. Null if unchanged. */
export function colors(clip: IClip): number[][] | null {
  const look = LOOKS[clip.look];
  const s = clip.saturation * (look.saturation ?? 1);
  const c = clip.contrast * (look.contrast ?? 1);
  const m = look.matrix ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const isSame = s === 1 && c === 1 && clip.brightness === 1 && !look.matrix;
  if (isSame) return null;
  // How bright each color is to the eye
  const eye = [0.2126, 0.7152, 0.0722];
  return [0, 1, 2].map(row => {
    const mixed = [0, 1, 2].map(column => {
      const saturated = [0, 1, 2].map(k => eye[column] * (1 - s) + (k === column ? s : 0));
      return (
        m[row * 3] * saturated[0] + m[row * 3 + 1] * saturated[1] + m[row * 3 + 2] * saturated[2]
      );
    });
    return [...mixed.map(x => x * c * clip.brightness), 0.5 - 0.5 * c];
  });
}

/** Effects and movement are made by the graphics card, everything else is faster without this */
export const needsBaking = ({ effects, keys, animation }: IClip) =>
  effects.length > 0 || keys.length > 0 || isMoving(animation);

/** The jump to or from another clip that it is in at this time */
export function jumpAt({ enter, leave }: IPlaced, time: number): IDrawing['jump'] {
  const found = [enter, leave].find(
    item => item && isJump(item.name) && time >= item.from && time < item.to,
  );
  if (!found || !isJump(found.name)) return undefined;
  return { name: found.name, part: (time - found.from) / (found.to - found.from) };
}

/** The times that a clip is in a jump and seen, so only those have to be made by the graphics card */
export function jumpTimes({ enter, leave }: IPlaced): { from: number; to: number }[] {
  const middle = ({ from, to }: { from: number; to: number }) => (from + to) / 2;
  return [
    ...(enter && isJump(enter.name) ? [{ from: middle(enter), to: enter.to }] : []),
    ...(leave && isJump(leave.name) ? [{ from: leave.from, to: middle(leave) }] : []),
  ];
}

/** How to draw a clip or layer at this time. The preview uses this as well. */
export function drawing(
  item: IPlaced,
  time: number,
  width: number,
  height: number,
  blend?: ILayer['blend'],
): IDrawing {
  const { clip, from, to, box } = item;
  const grounds = { normal: 'nothing', screen: 'black', add: 'black', multiply: 'white' } as const;
  const placement = placementAt(clip.keys, clip.start + (time - from) * clip.speed);
  return {
    effects: clip.effects,
    placement: animate(placement, clip.animation, time - from, to - from),
    box: box ?? (blend ? layerSize(clip, width, height) : { width, height }),
    time: time - from,
    ground: blend ? grounds[blend] : 'black',
    jump: jumpAt(item, time),
  };
}

/** A layer has no bars around it */
export function layerSize(clip: IClip, width: number, height: number) {
  const [piece] = pieces({ ...clip, fit: 'fit' }, width, height);
  return { width: Math.max(2, piece.width), height: Math.max(2, piece.height) };
}
