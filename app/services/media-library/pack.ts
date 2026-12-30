import type { TBlend } from '../video-editor/project';

export type TLibraryKind = 'meme' | 'gif' | 'sound' | 'effect' | 'video' | 'picture';
const KINDS: TLibraryKind[] = ['meme', 'gif', 'sound', 'effect', 'video', 'picture'];

export interface IPackFile {
  file: string;
  name: string;
  kind: TLibraryKind;
  duration: number;
  credit: string;
  blend: TBlend;
  size: number;
  sha256: string;
}

export interface IPack {
  version: number;
  files: IPackFile[];
}

/** Only plain names, so nothing can be written outside of the directory */
export function checkPack(pack: IPack): IPack {
  const isGood =
    Number.isInteger(pack?.version) &&
    Array.isArray(pack.files) &&
    pack.files.every(
      ({ file, kind, sha256, size }) =>
        /^[a-z]+\/[a-z0-9-]+\.(png|gif|mp3|mp4)$/.test(file) &&
        KINDS.includes(kind) &&
        /^[0-9a-f]{64}$/.test(sha256) &&
        size > 0,
    );
  if (!isGood) throw new Error('This is not a media package');
  return pack;
}
