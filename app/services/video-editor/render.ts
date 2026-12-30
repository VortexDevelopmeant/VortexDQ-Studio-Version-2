import { isJump, isWipe, WIPE_HEIGHT, WIPE_WIDTH } from './effects';
import { BLUR, colors, DIM, IPiece, pieces } from './picture';
import {
  clipSeconds,
  IClip,
  IProject,
  ISound,
  isEndless,
  IText,
  makeSound,
  place,
  placeLayer,
  projectSeconds,
  soundSeconds,
  TBlend,
} from './project';
import { speedFilters, tuneFilters, volumeFilters } from './sound';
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

/** Made by the graphics card before the rest, see `bake.ts` */
export interface IPrepared {
  /** Finished pictures of clips and layers, by their id */
  baked: Map<string, string>;
  /** How each wipe goes, by the id of the clip that comes in */
  masks: Map<string, string>;
  /** Only the parts of clips that need it. `at` is seconds in the clip. */
  parts: Map<string, { file: string; at: number }[]>;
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

/**
 * Recordings have the colors of HD video. Without this, ffmpeg turns pictures and everything that was
 * RGB for a moment into the ones of old televisions, which are a little different.
 */
const HD = 'out_color_matrix=bt709:out_range=tv';
const HD_MARK = 'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv';
const toVideo = (format = 'yuv420p') => `scale=${HD},format=${format},${HD_MARK}`;

function pieceFilters(piece: IPiece, isVideo: boolean) {
  const { from, width, height, blurred } = piece;
  const crop = `crop=iw*${number(from.width)}:ih*${number(from.height)}:iw*${number(
    from.x,
  )}:ih*${number(from.y)}`;
  const colorful = isVideo ? `:${HD},format=yuv420p,${HD_MARK}` : '';
  if (!blurred) return `${crop},scale=${width}:${height}:flags=bicubic${colorful},setsar=1`;
  // Blurring a small picture and making it big is much faster, and looks the same
  const small = (size: number) =>
    Math.max(2, Math.round((size * BLUR_SIZE) / Math.min(width, height) / 2) * 2);
  return `${crop},scale=${small(width)}:${small(height)},gblur=sigma=${
    BLUR_SIZE * BLUR
  },scale=${width}:${height}:flags=bicubic${colorful},lutyuv=y=val*${DIM},setsar=1`;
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

/** Reads a part of a file */
function clipInput(clip: IClip, output: IOutput) {
  const { path, kind, codec, loops } = clip.media;
  const length = number(clip.end - clip.start);
  if (clip.credits) return ['-i', path];
  if (loops) return ['-stream_loop', '-1', '-t', length, '-i', path];
  if (kind === 'image') {
    return ['-loop', '1', '-framerate', String(output.fps), '-t', length, '-i', path];
  }
  return [
    ...(output.hardwareDecoding ? ['-hwaccel', 'auto'] : []),
    ...(codec === 'hevc' ? ['-c:v', 'hevc_cuvid'] : []),
    ...['-ss', number(clip.start), '-t', length, '-i', path],
  ];
}

/** The picture of one clip, exactly as long as it should be */
function clipVideo(
  clip: IClip,
  input: number,
  output: IOutput,
  name: string,
  format = 'yuv420p',
): string[] {
  const { width, height, fps } = output;
  const length = clipSeconds(clip);
  const all = pieces(clip, width, height);
  const steady = clip.stabilize ? 'deshake=rx=32:ry=32:edge=mirror,' : '';
  // End titles are one high picture that goes past
  const rolling = `scale=${width}:-2,loop=loop=-1:size=1,setpts=N/${fps}/TB,crop=${width}:${height}:0:'(ih-oh)*min(1,t/${number(
    length,
  )})',trim=duration=${number(length)}`;
  // What can be seen through is black, like in the preview
  const isTransparent = isEndless(clip.media) && !/\.jpe?g$/i.test(clip.media.path);
  const solid = isTransparent && format === 'yuv420p' ? 'format=gbrap,premultiply=inplace=1,' : '';
  const timed = clip.credits
    ? `[${input}:v:0]format=gbrp,${rolling},fps=${fps}`
    : `[${input}:v:0]${solid}${steady}setpts=PTS/${number(clip.speed)},fps=${fps}`;
  const [first] = all;
  const isFull = all.length === 1 && first.width === width && first.height === height;
  const graph: string[] = [];
  if (isFull) {
    // Layers can be transparent, so they stay as they are
    graph.push(`${timed},${pieceFilters(first, format === 'yuv420p')}[${name}p]`);
  } else {
    const parts = all.map((_, i) => `[${name}s${i}]`);
    graph.push(`${timed},split=${all.length}${parts.join('')}`);
    graph.push(`color=black:s=${width}x${height}:r=${fps}:d=${number(length)}[${name}b0]`);
    all.forEach((piece, i) => {
      graph.push(`${parts[i]}${pieceFilters(piece, true)}[${name}f${i}]`);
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
  const mixed = colorFilters(clip);
  const changed = mixed && format === 'yuv420p' ? `${mixed},${toVideo()}` : mixed;
  // The last picture stays when the file is a little shorter than it says
  graph.push(
    `[${last}]tpad=stop=-1:stop_mode=clone,trim=duration=${number(length)}${changed}${
      format === 'yuv420p' ? '' : `,format=${format}`
    },setsar=1,fps=${fps},settb=1/${fps}[${name}]`,
  );
  return graph;
}

const FINE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10'];

/** The first half of baking: gives every picture of a clip to the graphics card */
export const unbakedArgs = (clip: IClip, output: IOutput) => [
  ...['-v', 'error', '-nostdin'],
  ...clipInput(clip, output),
  ...['-filter_complex', clipVideo(clip, 0, output, 'v', 'rgba').join(';')],
  ...['-map', '[v]', '-frames:v', String(frameCount(clip, output.fps))],
  ...['-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
];

export const frameCount = (clip: IClip, fps: number) =>
  Math.max(1, Math.round(clipSeconds(clip) * fps));

/**
 * The second half: takes them back. Video files have no transparency, so that is a second picture
 * below the first one.
 */
export const bakedArgs = (output: IOutput, hasAlpha: boolean) => [
  ...['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba'],
  ...['-s', `${output.width}x${output.height}`, '-r', String(output.fps), '-i', 'pipe:0'],
  '-filter_complex',
  hasAlpha
    ? `[0:v]split[a][b];[a]format=rgb24,${toVideo()}[c];` +
      `[b]alphaextract,${toVideo()}[m];[c][m]vstack[v]`
    : `[0:v]format=rgb24,${toVideo()}[v]`,
  ...['-map', '[v]', ...FINE, output.file],
];

const BLENDS: Record<TBlend, string> = {
  normal: '',
  screen: 'screen',
  add: 'addition',
  multiply: 'multiply',
};

const AUDIO = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

/** All audio tracks of one clip, mixed at their own volume */
function clipAudio(clip: IClip, input: number, name: string): string[] {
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
    `${mix}${[
      `amix=inputs=${heard.length}:normalize=0`,
      ...tuneFilters(clip.tune),
      ...speedFilters(clip.speed),
    ].join()},apad,atrim=duration=${length},afade=t=in:d=0.01,afade=t=out:st=${number(
      Math.max(0, clipSeconds(clip) - 0.01),
    )}:d=0.01,asetpts=N/SR/TB[${name}]`,
  ];
}

function soundFilters(sound: ISound, input: number, name: string) {
  const { track, start, speed, volume, volumeKeys, tune, fadeIn, fadeOut, at } = sound;
  const length = soundSeconds(sound);
  const [first, last] = [fadeIn, fadeOut].map(seconds => Math.min(seconds, length / 2));
  return `[${input}:a:${track}]${[
    'aresample=48000:async=1:first_pts=0',
    AUDIO,
    ...tuneFilters(tune),
    ...speedFilters(speed),
    ...volumeFilters(volume, volumeKeys, start, speed),
    `atrim=duration=${number(length)}`,
    ...(first ? [`afade=t=in:d=${number(first)}`] : []),
    ...(last ? [`afade=t=out:st=${number(length - last)}:d=${number(last)}`] : []),
    `adelay=${Math.round(at * 1000)}:all=1`,
  ].join()}[${name}]`;
}

/** The sound of one track with its settings, to hear it before the video is made */
export const tunedArgs = (sound: ISound, gain: number, file: string) => [
  ...['-ss', number(sound.start), '-t', number(sound.end - sound.start), '-i', sound.media.path],
  ...['-map', `0:a:${sound.track}`, '-vn', '-af'],
  [
    'aresample=48000:async=1:first_pts=0',
    AUDIO,
    ...tuneFilters(sound.tune),
    `volume=${number(gain)}`,
    'alimiter=limit=0.97:level=0',
  ].join(),
  ...['-c:a', 'aac', '-b:a', '192k', file],
];

/**
 * @returns the arguments, and the filters. Those go in a file of their own, because Windows does
 * not allow a command that long.
 */
export function render(
  project: IProject,
  output: IOutput,
  texts: IDrawnText[],
  drawnCaptions: IDrawnCaptions | null,
  { baked, masks, parts }: IPrepared,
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

  const { fps } = output;
  placed.forEach(({ clip }, i) => {
    const file = baked.get(clip.id);
    if (file) {
      const length = number(clipSeconds(clip));
      graph.push(
        `[${addInput('-i', file)}:v]tpad=stop=-1:stop_mode=clone,trim=duration=${length},` +
          `format=yuv420p,setsar=1,fps=${fps},settb=1/${fps}[v${i}]`,
      );
    }
    const isHeard = clip.volumes.some(volume => volume > 0);
    const input = !file || isHeard ? addInput(...clipInput(clip, output)) : -1;
    const pieces = parts.get(clip.id) ?? [];
    if (!file) graph.push(...clipVideo(clip, input, output, pieces.length ? `j${i}x0` : `v${i}`));
    pieces.forEach((piece, k) => {
      const next = k === pieces.length - 1 ? `v${i}` : `j${i}x${k + 1}`;
      graph.push(
        `[${addInput('-i', piece.file)}:v]format=yuv420p,setsar=1,fps=${fps},` +
          `setpts=PTS+${number(piece.at)}/TB[j${i}y${k}]`,
        `[j${i}x${k}][j${i}y${k}]overlay=0:0:eof_action=pass,fps=${fps},settb=1/${fps}[${next}]`,
      );
    });
    graph.push(...clipAudio(clip, input, `a${i}`));
  });

  // Every clip is added to what is there already
  let [video, audio] = ['v0', 'a0'];
  placed.slice(1).forEach(({ clip, from, overlap }, i) => {
    const [nextVideo, nextAudio] = [`v${i + 1}`, `a${i + 1}`];
    const soundsMixed = `[${audio}][${nextAudio}]acrossfade=d=${number(overlap)}[y${i}]`;
    if (overlap > 0 && isWipe(clip.transition)) {
      // Only the time that both are there is mixed, by a gray video of how much there is of each
      const mask = addInput(
        ...['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${WIPE_WIDTH}x${WIPE_HEIGHT}`],
        ...['-r', String(fps), '-i', masks.get(clip.id)],
      );
      const [start, end] = [number(from), number(from + overlap)];
      const again = 'setpts=PTS-STARTPTS';
      const { width, height } = output;
      graph.push(
        `[${video}]split[k${i}a][k${i}b]`,
        `[${nextVideo}]split[k${i}c][k${i}d]`,
        `[k${i}a]trim=end=${start},${again}[k${i}e]`,
        `[k${i}b]trim=start=${start}:end=${end},${again},format=gbrp[k${i}f]`,
        `[k${i}c]trim=end=${number(overlap)},${again},format=gbrp[k${i}g]`,
        `[k${i}d]trim=start=${number(overlap)},${again}[k${i}h]`,
        `[${mask}:v]scale=${width}:${height}:flags=bilinear,setsar=1,format=gbrp[k${i}m]`,
        `[k${i}f][k${i}g][k${i}m]maskedmerge,${toVideo()},fps=${fps},setsar=1[k${i}n]`,
        `[k${i}e][k${i}n][k${i}h]concat=n=3:v=1:a=0,fps=${fps},settb=1/${fps}[x${i}]`,
        soundsMixed,
      );
    } else if (overlap > 0 && isJump(clip.transition)) {
      // Each clip has its own half of the time
      const again = 'setpts=PTS-STARTPTS';
      graph.push(
        `[${video}]trim=end=${number(from + overlap / 2)},${again}[k${i}a]`,
        `[${nextVideo}]trim=start=${number(overlap / 2)},${again}[k${i}b]`,
        `[k${i}a][k${i}b]concat=n=2:v=1:a=0,fps=${fps},settb=1/${fps}[x${i}]`,
        soundsMixed,
      );
    } else if (overlap > 0) {
      const length = number(overlap);
      graph.push(
        `[${video}][${nextVideo}]xfade=transition=${
          clip.transition
        }:duration=${length}:offset=${number(from)},settb=1/${output.fps}[x${i}]`,
        soundsMixed,
      );
    } else {
      graph.push(
        `[${video}][${nextVideo}]concat=n=2:v=1:a=0,fps=${output.fps},settb=1/${output.fps}[x${i}]`,
        `[${audio}][${nextAudio}]concat=n=2:v=0:a=1[y${i}]`,
      );
    }
    [video, audio] = [`x${i}`, `y${i}`];
  });

  const layers = project.layers.filter(({ id }) => baked.has(id));
  layers.forEach((layer, i) => {
    const { from, to } = placeLayer(layer);
    const input = addInput('-i', baked.get(layer.id));
    const timing = `setpts=PTS+${number(from)}/TB`;
    if (layer.blend === 'normal') {
      graph.push(
        `[${input}:v]split[l${i}a][l${i}b]`,
        `[l${i}a]crop=iw:ih/2:0:0,format=yuva420p[l${i}c]`,
        `[l${i}b]crop=iw:ih/2:0:ih/2,format=gray[l${i}m]`,
        `[l${i}c][l${i}m]alphamerge,${timing}[l${i}]`,
        `[${video}][l${i}]overlay=0:0:eof_action=pass[u${i}]`,
      );
    } else {
      graph.push(
        `[${video}]format=gbrp[l${i}a]`,
        `[${input}:v]format=gbrp,setsar=1,${timing}[l${i}]`,
        `[l${i}a][l${i}]blend=all_mode=${BLENDS[layer.blend]}:eof_action=pass:enable=` +
          `'between(t,${number(from)},${number(to - 0.5 / fps)})',${toVideo()}[u${i}]`,
      );
    }
    video = `u${i}`;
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
      `[${input}:v]format=rgba${fades},${toVideo('yuva420p')},setpts=PTS+${number(
        text.start,
      )}/TB[t${i}]`,
      `[${video}][t${i}]overlay=${box.x}:${box.y}:eof_action=pass[w${i}]`,
    );
    video = `w${i}`;
  });

  if (drawnCaptions) {
    const { file, box } = drawnCaptions;
    const input = addInput('-f', 'concat', '-safe', '0', '-i', file);
    graph.push(
      `[${input}:v]format=rgba,${toVideo('yuva420p')}[c]`,
      `[${video}][c]overlay=${box.x}:${box.y}:eof_action=pass[wc]`,
    );
    video = 'wc';
  }

  const sounds = [
    ...project.sounds,
    ...project.layers
      .filter(({ media, volume }) => media.audioTracks && volume > 0)
      .map(({ id, media, at, start, end, volume }) => ({
        ...makeSound(id, media, at),
        ...{ start, end, volume },
      })),
  ];
  if (sounds.length) {
    const names = sounds.map((sound, i) => {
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
  graph.push(
    `[${audio}]alimiter=limit=0.97:level=0[aout]`,
    `[${video}]format=yuv420p,${HD_MARK}[vout]`,
  );

  return {
    graph: graph.join(';\n'),
    args: (graphFile: string) => [
      ...['-v', 'error', '-y', '-nostdin', '-progress', 'pipe:1'],
      ...inputs,
      ...['-filter_complex_script', graphFile, '-map', '[vout]', '-map', '[aout]'],
      ...['-t', number(projectSeconds(project)), '-r', String(output.fps)],
      ...output.encoder,
      ...['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'],
      ...['-color_range', 'tv'],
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
