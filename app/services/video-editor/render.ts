import { BLUR, colors, DIM, IPiece, pieces } from './picture';
import {
  clipSeconds,
  IClip,
  IPlaced,
  IProject,
  ISound,
  IText,
  place,
  projectSeconds,
} from './project';
import { IBox, TEXT_FADE } from './text';

/** Turns a project into what ffmpeg has to do */

export interface IDrawnText {
  text: IText;
  file: string;
  box: IBox;
}

export interface IDrawnCaptions {
  /** A list for the concat reader, as long as the project */
  file: string;
  box: IBox;
}

export interface IOutput {
  file: string;
  width: number;
  height: number;
  fps: number;
  /** Arguments that choose and set up the encoder */
  encoder: string[];
  hardwareDecoding: boolean;
}

const number = (value: number) => String(Math.round(value * 100000) / 100000);

const BLUR_SIZE = 135;

function pieceFilters(piece: IPiece) {
  const { from, width, height, blurred } = piece;
  const crop = `crop=iw*${number(from.width)}:ih*${number(from.height)}:iw*${number(
    from.x,
  )}:ih*${number(from.y)}`;
  if (!blurred) return `${crop},scale=${width}:${height}:flags=bicubic,setsar=1`;
  // Blurring a small picture and making it big is much faster, and looks the same
  const small = (size: number) =>
    Math.max(2, Math.round((size * BLUR_SIZE) / Math.min(width, height) / 2) * 2);
  return `${crop},scale=${small(width)}:${small(height)},gblur=sigma=${
    BLUR_SIZE * BLUR
  },scale=${width}:${height}:flags=bicubic,lutyuv=y=val*${DIM},setsar=1`;
}

function colorFilters(clip: IClip) {
  const rows = colors(clip);
  if (!rows) return '';
  const names = ['r', 'g', 'b'];
  const mixed = rows.flatMap((row, i) =>
    names.map((name, k) => `${names[i]}${name}=${number(Math.max(-2, Math.min(2, row[k])))}`),
  );
  const added = names.map((name, i) => `${name}=clip(val+${number(rows[i][3] * 255)}\\,0\\,255)`);
  return `,format=gbrp,colorchannelmixer=${mixed.join(':')},lutrgb=${added.join(':')}`;
}

/** The picture of one clip, exactly as long as it should be */
function clipVideo({ clip }: IPlaced, input: number, output: IOutput, name: string): string[] {
  const { width, height, fps } = output;
  const length = clipSeconds(clip);
  const all = pieces(clip, width, height);
  const timed = `[${input}:v:0]setpts=PTS/${number(clip.speed)},fps=${fps}`;
  const [first] = all;
  const isFull = all.length === 1 && first.width === width && first.height === height;
  const graph: string[] = [];
  if (isFull) {
    graph.push(`${timed},${pieceFilters(first)}[${name}p]`);
  } else {
    const parts = all.map((_, i) => `[${name}s${i}]`);
    graph.push(`${timed},split=${all.length}${parts.join('')}`);
    graph.push(`color=black:s=${width}x${height}:r=${fps}:d=${number(length)}[${name}b0]`);
    all.forEach((piece, i) => {
      graph.push(`${parts[i]}${pieceFilters(piece)}[${name}f${i}]`);
      const next = i === all.length - 1 ? `${name}p` : `${name}b${i + 1}`;
      graph.push(`[${name}b${i}][${name}f${i}]overlay=${piece.x}:${piece.y}[${next}]`);
    });
  }

  let last = `${name}p`;
  if (clip.motion !== 'none') {
    const part = `min(1\\,t/${number(length)})`;
    const size = clip.motion === 'zoom-in' ? `(1+0.12*${part})` : `(1.12-0.12*${part})`;
    graph.push(
      `[${last}]scale=w=2*trunc(iw*${size}/2):h=2*trunc(ih*${size}/2):eval=frame[${name}z]`,
      `color=black:s=${width}x${height}:r=${fps}:d=${number(length)}[${name}c]`,
      `[${name}c][${name}z]overlay=(W-w)/2:(H-h)/2:eval=frame[${name}m]`,
    );
    last = `${name}m`;
  }
  // The last picture stays when the file is a little shorter than it says
  graph.push(
    `[${last}]tpad=stop=-1:stop_mode=clone,trim=duration=${number(length)}${colorFilters(
      clip,
    )},format=yuv420p,setsar=1,fps=${fps},settb=1/${fps}[${name}]`,
  );
  return graph;
}

function speedFilters(speed: number) {
  // One filter does not go below a half
  if (speed >= 0.5) return speed === 1 ? '' : `,atempo=${number(speed)}`;
  return `,atempo=0.5,atempo=${number(speed * 2)}`;
}

const AUDIO = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

/** All audio tracks of one clip, mixed at their own volume */
function clipAudio({ clip }: IPlaced, input: number, name: string): string[] {
  const length = number(clipSeconds(clip));
  const heard = clip.volumes
    .map((volume, track) => ({ volume, track }))
    .filter(({ volume }) => volume > 0);
  const silence = `anullsrc=r=48000:cl=stereo,atrim=duration=${length},${AUDIO}[${name}]`;
  if (!heard.length) return [silence];
  const tracks = heard.map(
    ({ volume, track }) =>
      `[${input}:a:${track}]aresample=48000:async=1:first_pts=0,${AUDIO},volume=${number(
        volume,
      )}[${name}t${track}]`,
  );
  const mix = heard.map(({ track }) => `[${name}t${track}]`).join('');
  // Without a short fade there is a click at every cut
  return [
    ...tracks,
    `${mix}amix=inputs=${heard.length}:normalize=0${speedFilters(
      clip.speed,
    )},apad,atrim=duration=${length},afade=t=in:d=0.01,afade=t=out:st=${number(
      Math.max(0, clipSeconds(clip) - 0.01),
    )}:d=0.01,asetpts=N/SR/TB[${name}]`,
  ];
}

function soundFilters(sound: ISound, input: number, name: string) {
  const length = sound.end - sound.start;
  const fade = Math.min(1.5, length / 2);
  const fades = sound.fade
    ? `,afade=t=in:d=${number(fade)},afade=t=out:st=${number(length - fade)}:d=${number(fade)}`
    : '';
  const delay = Math.round(sound.at * 1000);
  return `[${input}:a:0]aresample=48000:async=1:first_pts=0,${AUDIO},volume=${number(
    sound.volume,
  )},atrim=duration=${number(length)}${fades},adelay=${delay}:all=1[${name}]`;
}

/**
 * @returns the arguments, and the filters. Those go in a file of their own, because Windows does
 * not allow a command that long.
 */
export function render(
  project: IProject,
  output: IOutput,
  texts: IDrawnText[],
  drawnCaptions: IDrawnCaptions | null,
) {
  const placed = place(project.clips);
  const inputs: string[] = [];
  const graph: string[] = [];
  let count = 0;
  const addInput = (...args: string[]) => {
    inputs.push(...args);
    count += 1;
    return count - 1;
  };

  placed.forEach((item, i) => {
    const { clip } = item;
    const { path, kind } = clip.media;
    const length = number(clip.end - clip.start);
    const input =
      kind === 'image'
        ? addInput('-loop', '1', '-framerate', String(output.fps), '-t', length, '-i', path)
        : addInput(
            ...(output.hardwareDecoding ? ['-hwaccel', 'auto'] : []),
            ...(clip.media.codec === 'hevc' ? ['-c:v', 'hevc_cuvid'] : []),
            ...['-ss', number(clip.start), '-t', length, '-i', path],
          );
    graph.push(...clipVideo(item, input, output, `v${i}`), ...clipAudio(item, input, `a${i}`));
  });

  // Every clip is added to what is there already
  let [video, audio] = ['v0', 'a0'];
  placed.slice(1).forEach(({ clip, from, overlap }, i) => {
    const [nextVideo, nextAudio] = [`v${i + 1}`, `a${i + 1}`];
    if (overlap > 0) {
      const length = number(overlap);
      graph.push(
        `[${video}][${nextVideo}]xfade=transition=${
          clip.transition
        }:duration=${length}:offset=${number(from)},settb=1/${output.fps}[x${i}]`,
        `[${audio}][${nextAudio}]acrossfade=d=${length}[y${i}]`,
      );
    } else {
      graph.push(
        `[${video}][${nextVideo}]concat=n=2:v=1:a=0,fps=${output.fps},settb=1/${output.fps}[x${i}]`,
        `[${audio}][${nextAudio}]concat=n=2:v=0:a=1[y${i}]`,
      );
    }
    [video, audio] = [`x${i}`, `y${i}`];
  });

  texts.forEach(({ text, file, box }, i) => {
    const length = Math.min(text.end, projectSeconds(project)) - text.start;
    if (length <= 0) return;
    const input = addInput(
      ...['-loop', '1', '-framerate', String(output.fps), '-t', number(length), '-i', file],
    );
    const fade = number(Math.min(TEXT_FADE, length / 2));
    const fades = text.fade
      ? `,fade=in:d=${fade}:alpha=1,fade=out:st=${number(length - Number(fade))}:d=${fade}:alpha=1`
      : '';
    graph.push(
      `[${input}:v]format=rgba${fades},setpts=PTS+${number(text.start)}/TB[t${i}]`,
      `[${video}][t${i}]overlay=${box.x}:${box.y}:eof_action=pass[w${i}]`,
    );
    video = `w${i}`;
  });

  if (drawnCaptions) {
    const { file, box } = drawnCaptions;
    const input = addInput('-f', 'concat', '-safe', '0', '-i', file);
    graph.push(
      `[${input}:v]format=rgba[c]`,
      `[${video}][c]overlay=${box.x}:${box.y}:eof_action=pass[wc]`,
    );
    video = 'wc';
  }

  if (project.sounds.length) {
    const names = project.sounds.map((sound, i) => {
      const { media, start, end } = sound;
      const input = addInput('-ss', number(start), '-t', number(end - start), '-i', media.path);
      graph.push(soundFilters(sound, input, `s${i}`));
      return `[s${i}]`;
    });
    graph.push(
      `[${audio}]${names.join('')}amix=inputs=${names.length + 1}:normalize=0:duration=first[ym]`,
    );
    audio = 'ym';
  }
  // Several loud sounds together would be distorted
  graph.push(`[${audio}]alimiter=limit=0.97:level=0[aout]`, `[${video}]format=yuv420p[vout]`);

  return {
    graph: graph.join(';\n'),
    args: (graphFile: string) => [
      ...['-v', 'error', '-y', '-nostdin', '-progress', 'pipe:1'],
      ...inputs,
      ...['-filter_complex_script', graphFile, '-map', '[vout]', '-map', '[aout]'],
      ...['-t', number(projectSeconds(project)), '-r', String(output.fps)],
      ...output.encoder,
      ...['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', output.file],
    ],
  };
}

/** Encoders to try, the fastest first. The last one always works. */
export function encoders(width: number, height: number, fps: number): string[][] {
  const pixels = width * height * fps;
  // Bits for each pixel. A higher frame rate needs less for each picture.
  const rate = Math.round((pixels * (fps > 60 ? 0.07 : 0.1)) / 1000);
  const limits = [
    '-b:v',
    `${rate}k`,
    '-maxrate',
    `${Math.round(rate * 1.5)}k`,
    '-bufsize',
    `${rate * 2}k`,
  ];
  // Beyond 4K with 60 pictures, players expect the newer format
  const isBig = pixels > 3840 * 2160 * 61;
  const hevc = ['-tag:v', 'hvc1'];
  return [
    ...(isBig ? [['-c:v', 'hevc_nvenc', '-preset', 'p4', '-rc', 'vbr', ...limits, ...hevc]] : []),
    ...(isBig ? [['-c:v', 'hevc_amf', '-quality', 'balanced', ...limits, ...hevc]] : []),
    ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-profile:v', 'high', ...limits],
    ['-c:v', 'h264_amf', '-quality', 'balanced', '-profile:v', 'high', ...limits],
    ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-profile:v', 'high'],
  ];
}
