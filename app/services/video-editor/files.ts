import execa from 'execa';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { FFMPEG_EXE, FFPROBE_EXE } from 'services/highlighter/constants';
import { $t } from 'services/i18n';
import { getSharedResource } from 'util/get-shared-resource';
import { IMedia } from './project';

interface IStream {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  side_data_list?: { rotation?: number }[];
  disposition?: { attached_pic?: number };
}

const IMAGES = ['png', 'mjpeg', 'webp', 'gif', 'bmp', 'apng'];
/** Pictures that move, and start again when they are done */
const MOVING = ['gif', 'apng'];

/** Reads what a file is. Fails with a message for the user when it can not be used. */
export async function readMedia(file: string): Promise<IMedia> {
  const args = ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file];
  const name = path.basename(file);
  let read: { streams: IStream[]; format: { duration?: string } };
  try {
    read = JSON.parse((await execa(FFPROBE_EXE, args)).stdout);
  } catch (e: unknown) {
    throw new Error($t('%{name} can not be opened. It may be damaged.', { name }));
  }
  const audioTracks = read.streams.filter(stream => stream.codec_type === 'audio').length;
  // Music often has a picture of the album
  const video = read.streams.find(
    stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic,
  );
  let duration = Number(read.format.duration) || 0;
  if (!video) {
    if (!audioTracks) throw new Error($t('%{name} has no picture and no sound.', { name }));
    return {
      duration,
      audioTracks,
      path: file,
      kind: 'audio',
      width: 0,
      height: 0,
      fps: 0,
      codec: '',
    };
  }

  const codec = video.codec_name;
  if (!duration && (!IMAGES.includes(codec) || codec === 'apng')) duration = await measure(file);
  if (codec === 'hevc') {
    await run(['-c:v', 'hevc_cuvid', '-i', file, '-frames:v', '1', '-f', 'null', '-']).catch(() => {
      throw new Error(
        $t('%{name} is an HEVC video. Studio can only edit those with an NVIDIA graphics card.', {
          name,
        }),
      );
    });
  }
  const isImage = IMAGES.includes(codec) && !audioTracks && duration < 0.2;
  const [frames, per] = (video.avg_frame_rate ?? '0/1').split('/').map(Number);
  // Phones save the picture on its side
  const turned = video.side_data_list?.some(({ rotation }) => Math.abs(rotation ?? 0) % 180 === 90);
  return {
    codec,
    audioTracks,
    path: file,
    kind: isImage ? 'image' : 'video',
    duration: isImage ? 0 : duration,
    width: turned ? video.height : video.width,
    height: turned ? video.width : video.height,
    fps: isImage || !per ? 0 : frames / per,
    ...(MOVING.includes(codec) && !isImage ? { loops: true } : {}),
  };
}

/** Recordings that were cut off, for example by a crash, do not say how long they are */
async function measure(file: string) {
  const args = [
    '-i',
    file,
    '-map',
    '0:v:0',
    '-c',
    'copy',
    '-progress',
    'pipe:1',
    '-f',
    'null',
    '-',
  ];
  const { stdout } = await run(args);
  const times = stdout.match(/out_time_us=\d+/g) ?? [];
  const seconds = Number(times[times.length - 1]?.slice(12)) / 1e6;
  if (!seconds) {
    throw new Error(
      $t('%{name} can not be opened. It may be damaged.', { name: path.basename(file) }),
    );
  }
  return seconds;
}

const quietly = ['-v', 'error', '-y', '-nostdin'];

/** Leaves the processor to the stream and the game */
export function lowPriority(pid: number) {
  try {
    os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch (e: unknown) {
    // Works the same without it
  }
}

export function run(args: string[]) {
  const child = execa(FFMPEG_EXE, [...quietly, ...args], {
    cwd: getSharedResource('video-editor'),
  });
  lowPriority(child.pid);
  return child;
}

/** The sound of a part of a file, as numbers of 16 bits */
export async function readSound(media: IMedia, rate: number, track: number, part = [0, 0]) {
  const child = execa(
    FFMPEG_EXE,
    [
      ...quietly,
      ...(part[1] ? ['-ss', String(part[0]), '-t', String(part[1] - part[0])] : []),
      ...['-i', media.path, '-map', `0:a:${track}`, '-ac', '1', '-ar', String(rate)],
      ...['-af', 'aresample=async=1:first_pts=0', '-f', 's16le', 'pipe:1'],
    ],
    { encoding: null, maxBuffer: 2 ** 31 },
  );
  lowPriority(child.pid);
  const { stdout } = await child;
  const bytes = (stdout as unknown) as Buffer;
  return new Int16Array(new Uint8Array(bytes).buffer, 0, Math.floor(bytes.length / 2));
}

/** How loud it sounds, in LUFS. Null when there is nothing to hear. */
export async function readLoudness(media: IMedia, track: number, part: [number, number]) {
  const child = execa(FFMPEG_EXE, [
    ...['-hide_banner', '-nostats', '-nostdin'],
    ...['-ss', String(part[0]), '-t', String(part[1] - part[0]), '-i', media.path],
    ...['-map', `0:a:${track}`, '-vn', '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'],
  ]);
  lowPriority(child.pid);
  const found = /Integrated loudness:\s+I:\s+(-?[\d.]+) LUFS/.exec((await child).stderr);
  const level = found ? Number(found[1]) : -70;
  return level > -69 ? level : null;
}

/** A name that is not in use yet */
export async function freeName(directory: string, name: string, extension: string) {
  const clean = name.replace(/[<>:"/\|?*]/g, ' ').trim() || 'video';
  for (let i = 1; ; i++) {
    const file = path.join(directory, `${clean}${i > 1 ? ` ${i}` : ''}.${extension}`);
    if (!(await fs.pathExists(file))) return file;
  }
}
