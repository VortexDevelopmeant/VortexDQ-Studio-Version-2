import { MAX_CAMERAS } from './picture';
import { IArea, ICamera } from './project';

/** Works out where the webcams are from faces and edges. All sizes are in pixels. */

export interface IFace extends IArea {
  score: number;
}

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * Somebody at a webcam stays in the same place, faces in a game do not.
 * @param pictures the faces in each picture
 * @returns one for each person, how it usually is
 */
export function groupFaces(pictures: IFace[][]): IFace[] {
  const groups: { faces: IFace[]; last: IFace }[] = [];
  pictures.forEach(faces => {
    const free = new Set(groups);
    faces.forEach(face => {
      const near = [...free].find(({ last }) => {
        const x = face.x + face.width / 2 - last.x - last.width / 2;
        const y = face.y + face.height / 2 - last.y - last.height / 2;
        const bigger = face.width / last.width;
        return Math.hypot(x, y) < last.width * 1.6 && bigger > 0.5 && bigger < 2;
      });
      if (!near) {
        groups.push({ faces: [face], last: face });
        return;
      }
      // One picture does not have the same person twice
      free.delete(near);
      near.faces.push(face);
      near.last = face;
    });
  });
  // People look away or drink something, so not every picture has to have them
  const least = Math.max(2, Math.ceil(pictures.length * 0.35));
  return groups
    .map(({ faces }) => {
      // Somebody who walks through the game is near the last place each time, but not near one place
      const [x, y] = [median(faces.map(face => face.x)), median(faces.map(face => face.y))];
      return faces.filter(face => Math.hypot(face.x - x, face.y - y) < face.width * 1.6);
    })
    .filter(faces => faces.length >= least)
    .map(faces => {
      const usual = (name: keyof IFace) => median(faces.map(face => face[name]));
      return {
        x: usual('x'),
        y: usual('y'),
        width: usual('width'),
        height: usual('height'),
        score: faces.length / pictures.length,
      };
    });
}

const STEP = 14;

/** Where there is a line between two different things in most pictures, like around a webcam */
export class EdgeMap {
  /** How often there is an edge, for lines that go down and lines that go across */
  private down: Uint16Array;
  private across: Uint16Array;
  private count = 0;
  private sums: { down: Float64Array; across: Float64Array } | null = null;

  constructor(readonly width: number, readonly height: number) {
    this.down = new Uint16Array(width * height);
    this.across = new Uint16Array(width * height);
  }

  /** @param pixels three bytes for each */
  add(pixels: Uint8Array) {
    const { width, height, down, across } = this;
    this.count += 1;
    this.sums = null;
    const far = (a: number, b: number) =>
      Math.abs(pixels[a] - pixels[b]) +
      Math.abs(pixels[a + 1] - pixels[b + 1]) +
      Math.abs(pixels[a + 2] - pixels[b + 2]);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        if (far((i - 1) * 3, (i + 1) * 3) > STEP * 3) down[i] += 1;
        if (far((i - width) * 3, (i + width) * 3) > STEP * 3) across[i] += 1;
      }
    }
  }

  /** Added up along the lines, so every length can be asked for at once */
  private getSums() {
    if (this.sums) return this.sums;
    const { width, height } = this;
    const down = new Float64Array(width * (height + 1));
    const across = new Float64Array((width + 1) * height);
    // An edge in two of three pictures is as good as always
    const often = (value: number) => Math.min(1, value / this.count / 0.65);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        down[(y + 1) * width + x] = down[i] + often(this.down[i]);
        across[y * (width + 1) + x + 1] = across[y * (width + 1) + x] + often(this.across[i]);
      }
    }
    this.sums = { down, across };
    return this.sums;
  }

  /** How much of this line is an edge, 0 to 1. The side of the screen is one as well. */
  lineDown(x: number, top: number, bottom: number) {
    if (x <= 1 || x >= this.width - 2) return 0.85;
    const { down } = this.getSums();
    return (down[bottom * this.width + x] - down[top * this.width + x]) / (bottom - top);
  }

  lineAcross(y: number, left: number, right: number) {
    if (y <= 1 || y >= this.height - 2) return 0.85;
    const { across } = this.getSums();
    const row = y * (this.width + 1);
    return (across[row + right] - across[row + left]) / (right - left);
  }
}

const CHOICES = 14;

/** The lines with the most edge next to a face, never two that are almost the same */
function bestLines(from: number, to: number, most: number, getScore: (at: number) => number) {
  const [low, high] = [Math.max(0, Math.round(from)), Math.min(most, Math.round(to))];
  const all = Array.from({ length: Math.max(0, high - low + 1) }, (_, i) => low + i)
    .map(at => ({ at, score: getScore(at) }))
    .sort((a, b) => b.score - a.score);
  const found: number[] = [];
  all.forEach(({ at }) => {
    if (found.length < CHOICES && found.every(other => Math.abs(other - at) > 2)) found.push(at);
  });
  return found;
}

/** The frame around a face, or a box around the shoulders when there is no frame */
export function surround(face: IFace, edges: EdgeMap): ICamera {
  const { x, y, width: w, height: h } = face;
  const { width, height } = edges;
  const inside = (value: number, most: number) => Math.round(Math.min(most, Math.max(0, value)));
  const [top, bottom] = [inside(y, height), inside(y + h, height)];
  const [left, right] = [inside(x, width), inside(x + w, width)];
  const down = (at: number) => edges.lineDown(at, top, bottom);
  const across = (at: number) => edges.lineAcross(at, left, right);
  // Some webcams cut off a part of the face
  const lefts = bestLines(x - w * 6, x + w * 0.15, width, down);
  const rights = bestLines(x + w * 0.85, x + w * 7, width, down);
  const tops = bestLines(y - h * 3.5, y + h * 0.2, height, across);
  const bottoms = bestLines(y + h * 0.8, y + h * 5, height, across);

  let best: IArea | null = null;
  let bestScore = 0;
  lefts.forEach(x1 =>
    rights.forEach(x2 =>
      tops.forEach(y1 =>
        bottoms.forEach(y2 => {
          const shape = (x2 - x1) / (y2 - y1);
          if (shape < 0.45 || shape > 2.6) return;
          const sides = [
            edges.lineDown(x1, y1, y2),
            edges.lineDown(x2, y1, y2),
            edges.lineAcross(y1, x1, x2),
            edges.lineAcross(y2, x1, x2),
          ];
          if (Math.min(...sides) < 0.5) return;
          // A door behind somebody is a frame too, the camera is the bigger one
          const size = Math.log2(((x2 - x1) * (y2 - y1)) / (w * h));
          const score = (sides[0] + sides[1] + sides[2] + sides[3]) / 4 + size * 0.05;
          if (score <= bestScore) return;
          bestScore = score;
          best = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
        }),
      ),
    ),
  );

  const middle = { x: x + w / 2, y: y + h / 2 };
  if (best) return { ...(best as IArea), face: middle };
  const [boxLeft, boxTop] = [Math.max(0, middle.x - w * 1.5), Math.max(0, y - h * 0.7)];
  return {
    x: boxLeft,
    y: boxTop,
    width: Math.min(width, middle.x + w * 1.5) - boxLeft,
    height: Math.min(height, y + h * 2.1) - boxTop,
    face: middle,
  };
}

/** Every camera once, from left to right and from top to bottom, as parts of the picture */
export function tidyCameras(cameras: ICamera[], width: number, height: number): ICamera[] {
  const different: ICamera[] = [];
  cameras.forEach(camera => {
    // This is not a game with a camera, but only a camera
    if (camera.width * camera.height > width * height * 0.55) return;
    const same = different.find(other => {
      const w =
        Math.min(camera.x + camera.width, other.x + other.width) - Math.max(camera.x, other.x);
      const h =
        Math.min(camera.y + camera.height, other.y + other.height) - Math.max(camera.y, other.y);
      const smallest = Math.min(camera.width * camera.height, other.width * other.height);
      return w > 0 && h > 0 && w * h > smallest * 0.6;
    });
    if (!same) different.push(camera);
    // Two people on one couch
    else {
      same.face = { x: (same.face.x + camera.face.x) / 2, y: (same.face.y + camera.face.y) / 2 };
    }
  });
  const row = (camera: ICamera) => Math.floor(((camera.y + camera.height / 2) / height) * 3);
  return different
    .sort((a, b) => row(a) - row(b) || a.x - b.x)
    .slice(0, MAX_CAMERAS)
    .map(({ x, y, face, ...size }) => {
      // Two pixels less, so nothing of the frame is seen
      const trim = 2;
      return {
        x: (x + trim) / width,
        y: (y + trim) / height,
        width: (size.width - trim * 2) / width,
        height: (size.height - trim * 2) / height,
        face: { x: face.x / width, y: face.y / height },
      };
    });
}
