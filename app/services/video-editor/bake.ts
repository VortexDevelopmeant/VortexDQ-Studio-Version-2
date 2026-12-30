import execa from 'execa';
import { FFMPEG_EXE } from 'services/highlighter/constants';
import { lowPriority } from './files';
import { Graphics } from './gl';
import { drawing, jumpTimes, layerSize } from './picture';
import { ILayer, IPlaced, toFile } from './project';
import { bakedArgs, frameCount, IOutput, unbakedArgs } from './render';

/** Draws a clip or layer and writes it to `output.file` */
export async function bake(
  item: IPlaced,
  output: IOutput,
  blend: ILayer['blend'] | undefined,
  isCancelled: () => boolean,
  report: (part: number) => void,
) {
  const { width, height, fps } = output;
  const { clip } = item;
  const size = item.box ?? (blend ? layerSize(clip, width, height) : { width, height });
  const reader = execa(FFMPEG_EXE, unbakedArgs(clip, { ...output, ...size }), {
    buffer: false,
    encoding: null,
  });
  const writer = execa(FFMPEG_EXE, bakedArgs(output, blend === 'normal'), { buffer: false });
  let problem = '';
  [reader, writer].forEach(child => {
    lowPriority(child.pid);
    // What went wrong comes out of `await` below
    child.catch(() => {});
    child.stderr.on('data', data => (problem = `${problem}${data}`.slice(-2000)));
  });
  writer.stdin.on('error', () => {});

  let graphics: Graphics | null = null;
  try {
    graphics = new Graphics();
    const picture = new Uint8Array(size.width * size.height * 4);
    const count = frameCount(clip, fps);
    let filled = 0;
    let done = 0;
    for await (const chunk of reader.stdout as AsyncIterable<Buffer>) {
      let at = 0;
      while (at < chunk.length) {
        const part = chunk.subarray(at, at + picture.length - filled);
        picture.set(part, filled);
        filled += part.length;
        at += part.length;
        if (filled < picture.length) continue;
        filled = 0;
        const how = drawing(item, item.from + done / fps, width, height, blend);
        graphics.draw({ data: picture, ...size }, how, width, height, true);
        // A new one each time, the last one may not be written yet
        const result = new Uint8Array(width * height * 4);
        graphics.read(result);
        const canTakeMore = writer.stdin.write(result);
        if (!canTakeMore) {
          await Promise.race([
            new Promise(resolve => writer.stdin.once('drain', resolve)),
            writer.catch(() => {}),
          ]);
        }
        if (isCancelled()) throw new Error('Cancelled');
        done += 1;
        report(Math.min(1, done / count));
      }
    }
    await reader;
    if (!done) throw new Error('No pictures');
    writer.stdin.end();
    await writer;
  } catch (e: unknown) {
    if (isCancelled() || !problem) throw e;
    throw new Error(problem.trim());
  } finally {
    graphics?.close();
    reader.kill();
    writer.kill();
  }
}

/** Only what is seen of a layer */
export function visiblePart(layer: ILayer, seconds: number): ILayer | null {
  const end = Math.min(layer.end, layer.start + seconds - layer.at);
  return end - layer.start > 0.02 ? { ...layer, end } : null;
}

/**
 * Only the parts of a clip that are in a jump to another one, which are short. `at` is seconds in the
 * clip, on a whole picture.
 */
export function jumpParts(item: IPlaced, fps: number): { part: IPlaced; at: number }[] {
  const { clip, from, to } = item;
  return jumpTimes(item).map(time => {
    const first = Math.max(0, Math.floor((time.from - from) * fps) - 1);
    const last = Math.min(Math.ceil((to - from) * fps), Math.ceil((time.to - from) * fps) + 1);
    const [start, end] = [first, last].map(frame => from + frame / fps);
    return {
      at: first / fps,
      part: {
        ...item,
        from: start,
        to: end,
        clip: { ...clip, start: toFile(item, start), end: toFile(item, end) },
      },
    };
  });
}

/** Whether something in the clip needs to know how long all of it is */
export const isWholeNeeded = ({ clip }: IPlaced) =>
  clip.motion !== 'none' || clip.stabilize || !!clip.credits;
