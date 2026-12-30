import * as remote from '@electron/remote';
import crypto from 'crypto';
import fs from 'fs-extra';
import path from 'path';
import { ObjectSchema } from 'realm';
import uuid from 'uuid/v4';
import { Inject, Service } from 'services/core';
import { $t } from 'services/i18n';
import { RealmObject } from 'services/realm';
import { downloadChecked, getJson } from 'services/speech/download';
import { VideoEditorService } from 'services/video-editor';
import type { IMedia, TBlend } from 'services/video-editor/project';
import { getMemes, IOnlineItem, isAllowed, MAX_SIZE, searchFree, TOnlineKind } from './online';
import { checkPack, IPack, TLibraryKind } from './pack';

/** Memes, sounds and effects that VortexDQ made or picked, see scripts/media-pack */
const PACK = 'https://vortexdq.com/projects/studio/download/media-pack/';
const AT_ONCE = 6;

export interface ILibraryItem {
  id: string;
  name: string;
  kind: TLibraryKind;
  file: string;
  isFromPack: boolean;
  /** Seconds, 0 for a picture */
  duration: number;
  /** Who made it, when that has to be said */
  credit: string;
  /** How it is mixed with the video below it */
  blend: TBlend;
}

export interface IPackInfo {
  isInstalled: boolean;
  /** Null when vortexdq.com can not be reached */
  online: { isNewer: boolean; count: number; size: number } | null;
}

class MediaLibraryState extends RealmObject {
  isDownloading: boolean;
  /** 0 to 1 */
  progress: number;
  /** Goes up when the list is another one */
  version: number;

  static schema: ObjectSchema = {
    name: 'MediaLibraryState',
    properties: {
      isDownloading: { type: 'bool', default: false },
      progress: { type: 'double', default: 0 },
      version: { type: 'int', default: 0 },
    },
  };
}

MediaLibraryState.register();

/** The files that the user keeps for their videos */
export class MediaLibraryService extends Service {
  @Inject() private videoEditorService: VideoEditorService;

  state = MediaLibraryState.inject();

  private get directory() {
    return path.join(remote.app.getPath('userData'), 'media-library');
  }

  private get listFile() {
    return path.join(this.directory, 'library.json');
  }

  private get packDirectory() {
    return path.join(this.directory, 'pack');
  }

  private get onlineDirectory() {
    return path.join(this.directory, 'online');
  }

  /* ---------- the list ---------- */

  async list(): Promise<ILibraryItem[]> {
    const mine = await this.readList();
    const pack = await this.readPack();
    const fromPack = (pack?.files ?? []).map(({ file, name, kind, duration, credit, blend }) => ({
      ...{ name, kind, duration, credit, blend },
      id: `pack ${file}`,
      file: path.join(this.packDirectory, file),
      isFromPack: true,
    }));
    const there = await Promise.all(mine.map(({ file }) => fs.pathExists(file)));
    return [...mine.filter((_, i) => there[i]), ...fromPack];
  }

  private async readList(): Promise<ILibraryItem[]> {
    try {
      return (await fs.readJson(this.listFile)) as ILibraryItem[];
    } catch (e: unknown) {
      // Nothing was added yet
      return [];
    }
  }

  private async saveList(items: ILibraryItem[]) {
    await fs.outputJson(`${this.listFile}.new`, items);
    await fs.move(`${this.listFile}.new`, this.listFile, { overwrite: true });
    this.setState({ version: this.state.version + 1 });
  }

  /** The files stay where they are */
  async add(files: string[]): Promise<{ items: ILibraryItem[]; problems: string[] }> {
    const { media, problems } = await this.videoEditorService.addMedia(files);
    const items = await this.keep(media.map(item => this.toItem(item, {})));
    return { items, problems };
  }

  private toItem(media: IMedia, more: Partial<ILibraryItem>): ILibraryItem {
    const kinds = { audio: 'sound', image: 'picture', video: 'video' } as const;
    return {
      id: uuid(),
      name: path.parse(media.path).name,
      kind: media.loops ? 'gif' : kinds[media.kind],
      file: media.path,
      isFromPack: false,
      duration: media.duration,
      credit: '',
      blend: 'normal',
      ...more,
    };
  }

  /** Puts new ones first, and does not keep a file twice */
  private async keep(items: ILibraryItem[]) {
    if (!items.length) return [];
    const old = await this.readList();
    const same = (item: ILibraryItem) => old.find(({ file }) => file === item.file);
    await this.saveList([...items.filter(item => !same(item)), ...old]);
    return items.map(item => same(item) ?? item);
  }

  async change(id: string, patch: Partial<Pick<ILibraryItem, 'name' | 'kind'>>) {
    const items = await this.readList();
    await this.saveList(items.map(item => (item.id === id ? { ...item, ...patch } : item)));
  }

  /** Files of the user stay, only what was downloaded for the list is deleted */
  async remove(id: string) {
    const items = await this.readList();
    const item = items.find(other => other.id === id);
    if (!item) return;
    await this.saveList(items.filter(other => other !== item));
    if (path.dirname(item.file) === this.onlineDirectory) await fs.remove(item.file);
  }

  /** Who has to be named for files that are used in a video */
  async getCredits(files: string[]): Promise<string[]> {
    const items = await this.list();
    const used = items.filter(({ file, credit }) => credit && files.includes(file));
    return [...new Set(used.map(({ name, credit }) => `${name} (${credit})`))];
  }

  /* ---------- from the internet ---------- */

  getMemes() {
    return getMemes();
  }

  searchFree(words: string, kind: TOnlineKind) {
    return searchFree(words, kind);
  }

  /** Downloads something that was found, and keeps it */
  async addOnline({ url, name, kind, credit }: IOnlineItem): Promise<ILibraryItem> {
    if (!isAllowed(url)) throw new Error($t('This file can not be used.'));
    const key = crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
    const extension = path.posix.extname(new URL(url).pathname).toLowerCase();
    const file = path.join(this.onlineDirectory, `${key}${extension}`);
    if (!(await fs.pathExists(file))) {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error($t('The download failed (%{status}).', { status: response.status }));
      }
      if (Number(response.headers.get('content-length')) > MAX_SIZE) {
        throw new Error($t('This file is too big.'));
      }
      const data = Buffer.from(await response.arrayBuffer());
      await fs.outputFile(`${file}.part`, data);
      await fs.move(`${file}.part`, file, { overwrite: true });
    }
    const { media, problems } = await this.videoEditorService.addMedia([file]);
    if (!media.length) {
      await fs.remove(file);
      throw new Error(problems[0]);
    }
    const found = this.toItem(media[0], { name, credit });
    // A meme is a picture as well, but is looked for in another place
    const [kept] = await this.keep([kind === 'meme' ? { ...found, kind } : found]);
    return kept;
  }

  /* ---------- the package ---------- */

  private async readPack(): Promise<IPack | null> {
    try {
      return checkPack(await fs.readJson(path.join(this.packDirectory, 'index.json')));
    } catch (e: unknown) {
      return null;
    }
  }

  async getPackInfo(): Promise<IPackInfo> {
    const mine = await this.readPack();
    try {
      const { version, files } = await this.getOnlinePack();
      const size = files.reduce((sum, file) => sum + file.size, 0);
      const online = { size, isNewer: version > (mine?.version ?? 0), count: files.length };
      return { online, isInstalled: !!mine };
    } catch (e: unknown) {
      return { online: null, isInstalled: !!mine };
    }
  }

  private async getOnlinePack() {
    return checkPack(await getJson<IPack>(`${PACK}index.json`));
  }

  async installPack() {
    if (this.state.isDownloading) return;
    this.setState({ isDownloading: true, progress: 0 });
    try {
      const pack = await this.getOnlinePack();
      const total = pack.files.reduce((sum, { size }) => sum + size, 0);
      const waiting = [...pack.files];
      let done = 0;
      const next = async (): Promise<void> => {
        const item = waiting.shift();
        if (!item) return;
        const target = path.join(this.packDirectory, item.file);
        // A new version can have another file with the same name
        if ((await getHash(target)) !== item.sha256) {
          await fs.remove(target);
          await downloadChecked(PACK + item.file, target, item.sha256);
        }
        done += item.size;
        this.setState({ progress: done / total });
        return next();
      };
      await Promise.all(Array.from({ length: AT_ONCE }, next));
      // Last, so a package that is not complete is not used
      await fs.outputJson(path.join(this.packDirectory, 'index.json'), pack);
      this.setState({ version: this.state.version + 1 });
    } catch (e: unknown) {
      console.warn('[Media library] The package was not downloaded', e);
      throw new Error($t('The package could not be downloaded. Check your connection.'));
    } finally {
      this.setState({ isDownloading: false, progress: 0 });
    }
  }

  async removePack() {
    await fs.remove(this.packDirectory);
    this.setState({ version: this.state.version + 1 });
  }

  private setState(patch: Partial<Omit<MediaLibraryState, keyof RealmObject>>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }
}

async function getHash(file: string) {
  if (!(await fs.pathExists(file))) return '';
  return crypto
    .createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex');
}
