import * as remote from '@electron/remote';
import type { UtilityProcess } from 'electron';
import execa from 'execa';
import path from 'path';
import { FFMPEG_EXE } from 'services/highlighter/constants';
import { getSharedResource } from 'util/get-shared-resource';
import { lowPriority } from './files';
import { EdgeMap, groupFaces, IFace, surround, tidyCameras } from './camera-places';
import { ICamera, IMedia } from './project';

/** Faces of webcams in a corner are small, so this has to be quite big */
const WIDTH = 960;
const PICTURES = 14;

/** Finds the webcams in a part of a recording: faces that stay in the same place, and their frame */
export async function findCameras(
  media: IMedia,
  start: number,
  end: number,
  report: (part: number) => void,
): Promise<ICamera[]> {
  // The network halves the picture five times
  const height = Math.max(32, Math.round((WIDTH * media.height) / media.width / 32) * 32);
  const finder = new Finder();
  const faces: IFace[][] = [];
  const edges = new EdgeMap(WIDTH, height);
  try {
    for (let i = 0; i < PICTURES; i++) {
      const time = start + ((end - start) * (i + 0.5)) / PICTURES;
      const pixels = await readPicture(media, time, WIDTH, height);
      if (pixels) {
        edges.add(pixels);
        faces.push(await finder.find(pixels, WIDTH, height));
      }
      report((i + 1) / PICTURES);
    }
  } finally {
    finder.stop();
  }
  const people = groupFaces(faces);
  return tidyCameras(
    people.map(face => surround(face, edges)),
    WIDTH,
    height,
  );
}

/** Blue, green and red of each pixel. Null when there is no picture at this time. */
async function readPicture(media: IMedia, time: number, width: number, height: number) {
  const child = execa(
    FFMPEG_EXE,
    [
      ...['-v', 'error', '-nostdin', ...(media.codec === 'hevc' ? ['-c:v', 'hevc_cuvid'] : [])],
      ...['-ss', String(time), '-i', media.path, '-frames:v', '1', '-an'],
      ...['-vf', `scale=${width}:${height}`, '-f', 'rawvideo', '-pix_fmt', 'bgr24', 'pipe:1'],
    ],
    { encoding: null, maxBuffer: 2 ** 26 },
  );
  lowPriority(child.pid);
  const { stdout } = await child;
  const bytes = (stdout as unknown) as Buffer;
  return bytes.length === width * height * 3 ? new Uint8Array(bytes) : null;
}

/** `find-faces.js`, in a process of its own */
class Finder {
  private child: UtilityProcess;
  private waiting: { resolve(faces: IFace[]): void; reject(e: Error): void } | null = null;
  private problem = '';

  constructor() {
    const directory = getSharedResource('video-editor');
    const { utilityProcess } = remote.require('electron') as typeof import('electron');
    this.child = utilityProcess.fork(path.join(directory, 'find-faces.js'), [], {
      stdio: 'ignore',
      serviceName: 'VortexDQ Face Finder',
    });
    this.child.on('message', (answer: { faces?: IFace[]; error?: string }) => {
      if (answer.error) this.fail(answer.error);
      else if (this.waiting && answer.faces) this.waiting.resolve(answer.faces);
    });
    this.child.on('exit', code => this.fail(`Looking for faces stopped (${code})`));
    this.model = path.join(directory, 'faces.bin');
  }

  private model: string;

  find(pixels: Uint8Array, width: number, height: number) {
    return new Promise<IFace[]>((resolve, reject) => {
      if (this.problem) return reject(new Error(this.problem));
      this.waiting = { resolve, reject };
      this.child.postMessage({ pixels, width, height, model: this.model });
      this.model = '';
    });
  }

  private fail(message: string) {
    this.problem = message;
    this.waiting?.reject(new Error(message));
  }

  stop() {
    this.child.kill();
  }
}
