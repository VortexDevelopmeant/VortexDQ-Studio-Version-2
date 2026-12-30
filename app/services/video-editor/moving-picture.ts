import execa from 'execa';
import fs from 'fs-extra';
import path from 'path';
import { FFMPEG_EXE } from 'services/highlighter/constants';

/** GIFs and other moving pictures. A video element does not play those, and keeps them see-through. */

// Not in the types of this version of TypeScript
interface IDecodedFrame {
  displayWidth: number;
  displayHeight: number;
  /** Microseconds */
  duration: number | null;
  close(): void;
}
interface IImageDecoder {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  decode(options: { frameIndex: number }): Promise<{ image: IDecodedFrame }>;
  close(): void;
}
declare const ImageDecoder: {
  new (options: { data: Uint8Array; type: string }): IImageDecoder;
};

const asPicture = (frame: IDecodedFrame) => (frame as unknown) as ImageBitmap;

const TYPES: Record<string, string> = {
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.png': 'image/apng',
  '.apng': 'image/apng',
};
const MAX_FRAMES = 600;

async function eachFrame(
  file: string,
  onFrame: (frame: IDecodedFrame, seconds: number) => Promise<void>,
) {
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'image/gif';
  const decoder = new ImageDecoder({ type, data: new Uint8Array(await fs.readFile(file)) });
  try {
    await decoder.tracks.ready;
    const count = Math.min(MAX_FRAMES, decoder.tracks.selectedTrack?.frameCount ?? 0);
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      try {
        // Like browsers do: no time at all means a tenth of a second
        const seconds = (image.duration ?? 0) / 1e6;
        await onFrame(image, seconds > 0.011 ? seconds : 0.1);
      } finally {
        image.close();
      }
    }
  } finally {
    decoder.close();
  }
}

/** All pictures of a GIF in memory, for the preview */
export class MovingPicture {
  private frames: { picture: ImageBitmap; until: number }[] = [];
  private isClosed = false;

  /** @param longest side in pixels, the preview does not need more */
  async load(file: string, longest: number) {
    let until = 0;
    await eachFrame(file, async (frame, seconds) => {
      const { displayWidth: width, displayHeight: height } = frame;
      const scale = Math.min(1, longest / Math.max(width, height));
      const size = [width, height].map(side => Math.max(1, Math.round(side * scale)));
      const picture = await createImageBitmap(asPicture(frame), {
        resizeWidth: size[0],
        resizeHeight: size[1],
        resizeQuality: 'medium',
      });
      if (this.isClosed) return picture.close();
      until += seconds;
      this.frames.push({ picture, until });
    });
  }

  at(time: number): ImageBitmap | null {
    const last = this.frames[this.frames.length - 1];
    if (!last) return null;
    const now = Math.max(0, time) % last.until;
    return (this.frames.find(({ until }) => now < until) ?? last).picture;
  }

  close() {
    this.isClosed = true;
    this.frames.forEach(({ picture }) => picture.close());
    this.frames = [];
  }
}

/** ffmpeg does not read moving WebP pictures, so those are written as one that it does */
export async function writeMoving(file: string, output: string): Promise<boolean> {
  const all: { pixels: Buffer; seconds: number }[] = [];
  let size = { width: 0, height: 0 };
  let used = 0;
  await eachFrame(file, async (frame, seconds) => {
    size = { width: frame.displayWidth, height: frame.displayHeight };
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const picture = await createImageBitmap(asPicture(frame));
    context.drawImage(picture, 0, 0);
    picture.close();
    const { data } = context.getImageData(0, 0, size.width, size.height);
    used += data.length;
    if (used > 1.5e9) throw new Error('This picture is too big');
    all.push({ seconds, pixels: Buffer.from(data.buffer) });
  });
  if (all.length < 2) return false;
  const length = all.reduce((sum, { seconds }) => sum + seconds, 0);
  const fps = Math.min(50, Math.max(1, Math.round(all.length / length)));
  const child = execa(
    FFMPEG_EXE,
    [
      ...['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba'],
      ...['-s', `${size.width}x${size.height}`, '-r', String(fps), '-i', 'pipe:0'],
      ...['-plays', '0', '-f', 'apng', output],
    ],
    { buffer: false },
  );
  child.stdin.on('error', () => {});
  let time = 0;
  let written = 0;
  for (const { pixels, seconds } of all) {
    time += seconds;
    for (; written < Math.max(1, Math.round(time * fps)); written++) {
      if (!child.stdin.write(pixels)) {
        await Promise.race([
          new Promise(resolve => child.stdin.once('drain', resolve)),
          child.catch(() => {}),
        ]);
      }
    }
  }
  child.stdin.end();
  await child;
  return true;
}
