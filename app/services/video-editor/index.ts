import * as remote from '@electron/remote';
import crypto from 'crypto';
import execa, { ExecaChildProcess } from 'execa';
import fs from 'fs-extra';
import pick from 'lodash/pick';
import path from 'path';
import { ObjectSchema } from 'realm';
import uuid from 'uuid/v4';
import { Inject, Service } from 'services/core';
import { FFMPEG_EXE } from 'services/highlighter/constants';
import { $t } from 'services/i18n';
import { getSharedResource } from 'util/get-shared-resource';
import { NavigationService } from 'services/navigation';
import { ENavMenuKey } from 'services/nav-menu';
import { RealmObject } from 'services/realm';
import { SpeechService, TSpeechQuality } from 'services/speech';
import { RATE } from 'services/speech/audio';
import { isMoving } from './animation';
import { bake, isWholeNeeded, jumpParts, visiblePart } from './bake';
import { findCameras } from './cameras';
import { quietCuts, sentences, spread, toWords } from './captions';
import { creditsHeight, drawCredits, makeCredits } from './credits';
import { isWipe, makeEffect, TEffectKind, WIPE_HEIGHT, WIPE_WIDTH, wipeMask } from './effects';
import { freeName, lowPriority, readLoudness, readMedia, readSound, run } from './files';
import { readWipe } from './gl';
import { bestMoments, IMoment, loudness } from './moments';
import { writeMoving } from './moving-picture';
import { needsBaking } from './picture';
import {
  captions,
  changeClip,
  clipSeconds,
  completeProject,
  emptyProject,
  ICamera,
  IClip,
  ILayer,
  IMedia,
  IPlaced,
  IProject,
  ISound,
  IText,
  IWord,
  makeClip,
  makeLayer,
  makeText,
  outputSize,
  place,
  placeLayer,
  projectSeconds,
  TFit,
} from './project';
import {
  encoders,
  IDrawnCaptions,
  IDrawnText,
  IOutput,
  IPrepared,
  render,
  tunedArgs,
} from './render';
import { ITune, tidyTune, TTuneName, TUNES } from './sound';
import { drawCaption, drawText, IBox } from './text';
import { cutOut, envelope, findOffset, SILENCE_PER_SECOND, silences } from './tools';

const MAX_CLIPS = 150;
const THUMBNAILS = 20;
const AGENT_CHANGES = [
  ...(['start', 'end', 'speed', 'look', 'fit', 'motion', 'transition'] as const),
  ...(['stabilize'] as const),
];
const SYNC_RATE = 8000;
/** Below this, two sounds are not of the same moment */
const SYNC_MATCH = 1.4;
/** For each second of a sound on the timeline, and never more than this in all */
const WAVE_PER_SECOND = 50;
const WAVE_LONGEST = 24000;
/** The preview makes a little more of a sound, so trimming it does not start over */
const TUNED_PART = 30;
/** As loud as videos on YouTube, in LUFS */
const GOOD_LOUDNESS = -14;
/** The recognition listens to 30 seconds at once */
const SPEECH_PART = 28;
/** More decoders than this do not fit in the memory of the graphics card */
const HARDWARE_CLIPS = 6;

export interface IExportSettings {
  /** Shortest side */
  quality: number;
  fps: number;
  file: string;
}

export interface ICaptionSettings {
  /** What is spoken, or `auto` */
  spoken: string;
  /** What is written, or empty for what is spoken */
  shown: string;
  quality: TSpeechQuality;
}

export interface IVerticalSettings {
  count: number;
  seconds: number;
  fit: TFit;
  /** Where the webcams are, or `auto` to look for them in every clip */
  cameras: ICamera[] | 'auto';
  cameraSize?: number;
  camerasBelow?: boolean;
  /** Null for none */
  captions: ICaptionSettings | null;
}

export interface IProjectInfo {
  id: string;
  name: string;
  /** Milliseconds since 1970 */
  changed: number;
}

export interface IAgentEdit {
  clips: ({
    file: string;
    effectNames?: TEffectKind[];
    cleanSound?: boolean;
    sound?: TTuneName;
  } & Partial<IClip>)[];
  removeSilence?: boolean;
  output: string;
  shape?: IProject['shape'];
  quality?: number;
  fps?: number;
  title?: string;
  captions?: string;
  credits?: string;
}

export interface IWave {
  /** Values for each second */
  rate: number;
  /** How loud it is, 0 to 255 */
  levels: number[];
}

export type TEditorTask = '' | 'export' | 'captions' | 'vertical' | 'preview' | 'search';

class VideoEditorState extends RealmObject {
  /** What it is busy with */
  task: TEditorTask;
  /** 0 to 1 */
  progress: number;
  detail: string;

  static schema: ObjectSchema = {
    name: 'VideoEditorState',
    properties: {
      task: { type: 'string', default: '' },
      progress: { type: 'double', default: 0 },
      detail: { type: 'string', default: '' },
    },
  };
}

VideoEditorState.register();

/**
 * The slow part of the video editor: reading files, writing captions and making the finished video
 * with ffmpeg. The page holds the project that is open. Everything stays on this computer.
 */
export class VideoEditorService extends Service {
  @Inject() private navigationService: NavigationService;
  @Inject() private speechService: SpeechService;

  state = VideoEditorState.inject();

  private child: ExecaChildProcess | null = null;
  private isCancelled = false;
  /** Encoders that were tried on this computer, by what they had to do */
  private encoderTests = new Map<string, Promise<string[]>>();

  private get directory() {
    return path.join(remote.app.getPath('userData'), 'video-editor');
  }

  /** Opens the editor, with a new project of this file if there is one */
  open(file = '') {
    this.navigationService.navigate(
      'VideoEditor',
      file ? { file, key: uuid() } : {},
      ENavMenuKey.VideoEditor,
    );
  }

  /** Files that can not be used are in `problems`, the others can */
  async addMedia(files: string[]) {
    const media: IMedia[] = [];
    const problems: string[] = [];
    for (const file of files) {
      try {
        media.push(await this.readFile(file));
      } catch (e: unknown) {
        problems.push((e as Error).message);
      }
    }
    return { media, problems };
  }

  /** Moving WebP pictures are kept as a copy that ffmpeg can read */
  private async readFile(file: string) {
    if (path.extname(file).toLowerCase() !== '.webp') return readMedia(file);
    const { mtimeMs, size } = await fs.stat(file);
    const key = crypto.createHash('sha1').update(`${file}|${mtimeMs}|${size}`).digest('hex');
    const name = `${path.parse(file).name.slice(0, 60)} ${key.slice(0, 8)}.png`;
    // Not with the copies for the preview, those can be thrown away
    const copy = path.join(this.directory, 'pictures', name);
    if (await fs.pathExists(copy)) return readMedia(copy);
    await fs.ensureDir(path.dirname(copy));
    try {
      return await readMedia((await writeMoving(file, copy)) ? copy : file);
    } catch (e: unknown) {
      await fs.remove(copy);
      return readMedia(file);
    }
  }

  /* ---------- projects ---------- */

  private projectFile(id: string) {
    if (!/^[\w-]+$/.test(id)) throw new Error('Not a project');
    return path.join(this.directory, 'projects', `${id}.json`);
  }

  async saveProject(project: IProject) {
    const file = this.projectFile(project.id);
    // A crash while writing must not cost the project
    await fs.outputJson(`${file}.new`, project);
    await fs.move(`${file}.new`, file, { overwrite: true });
  }

  async listProjects(): Promise<IProjectInfo[]> {
    const directory = path.join(this.directory, 'projects');
    await fs.ensureDir(directory);
    const files = (await fs.readdir(directory)).filter(file => file.endsWith('.json'));
    const found = await Promise.all(
      files.map(async file => {
        try {
          const full = path.join(directory, file);
          const { id, name } = (await fs.readJson(full)) as IProject;
          return { id, name, changed: (await fs.stat(full)).mtimeMs };
        } catch (e: unknown) {
          return null;
        }
      }),
    );
    return found.filter(Boolean).sort((a, b) => b.changed - a.changed);
  }

  async loadProject(id: string) {
    const saved = (await fs.readJson(this.projectFile(id))) as IProject;
    const project = completeProject({ ...saved, id });
    const files = [...project.clips, ...project.layers, ...project.sounds].map(
      ({ media }) => media.path,
    );
    const missing = [...new Set(files)].filter(file => file && !fs.existsSync(file));
    return { missing, project };
  }

  async deleteProject(id: string) {
    await fs.remove(this.projectFile(id));
  }

  /* ---------- preview ---------- */

  /** A browser only plays one track of a video, so the others get their own files */
  async getAudioTracks(media: IMedia): Promise<string[]> {
    const files = await this.previewFiles(
      media,
      Array.from({ length: media.audioTracks }, (_, i) => `${i}.m4a`),
    );
    if (await allExist(files)) return files;
    await this.writePreview(
      files,
      parts =>
        parts.flatMap((part, i) => ['-map', `0:a:${i}`, '-c:a', 'aac', '-b:a', '128k', part]),
      media,
    );
    return files;
  }

  /** How loud a sound is over its length, to draw it on the timeline */
  async getWave(media: IMedia, track: number): Promise<IWave> {
    const [file] = await this.previewFiles(media, [`wave${track}.json`]);
    if (await fs.pathExists(file)) return fs.readJson(file);
    const rate = Math.min(WAVE_PER_SECOND, WAVE_LONGEST / Math.max(1, media.duration));
    const samples = await readSound(media, SYNC_RATE, track);
    const step = SYNC_RATE / rate;
    const levels = Array.from({ length: Math.ceil(samples.length / step) }, (_, i) => {
      let most = 0;
      const end = Math.min(samples.length, Math.floor((i + 1) * step));
      for (let k = Math.floor(i * step); k < end; k++) most = Math.max(most, Math.abs(samples[k]));
      return Math.min(255, Math.round((most / 32768) * 255));
    });
    await fs.outputJson(file, { rate, levels });
    return { rate, levels };
  }

  /**
   * A sound with its settings, the same as in the finished video.
   * @param gain above 1 for what a player can not make louder by itself
   * @returns the file, and which second of the original it starts at
   */
  async getTuned(sound: ISound, gain: number): Promise<{ file: string; from: number }> {
    const { media, track, tune } = sound;
    const from = Math.floor(sound.start / TUNED_PART) * TUNED_PART;
    const to = Math.min(media.duration, Math.ceil(sound.end / TUNED_PART) * TUNED_PART);
    const what = JSON.stringify([track, from, to, tidyTune(tune), gain]);
    const key = crypto.createHash('sha1').update(what).digest('hex').slice(0, 16);
    const [file] = await this.previewFiles(media, [`tuned-${key}.m4a`]);
    if (await fs.pathExists(file)) return { file, from };
    const part = { ...sound, start: from, end: to };
    await fs.ensureDir(path.dirname(file));
    const unfinished = file.replace(/\.m4a$/, `.${uuid().slice(0, 8)}.m4a`);
    try {
      await run(tunedArgs(part, gain, unfinished));
      await fs.move(unfinished, file, { overwrite: true });
    } finally {
      await fs.remove(unfinished);
    }
    return { file, from };
  }

  /** @returns the volume that makes a sound as loud as other videos, 0 to 4 */
  async findVolume({ media, track, start, end }: ISound): Promise<number> {
    const level = await readLoudness(media, track, [start, end]);
    if (level === null) throw new Error($t('There is nothing to hear in this sound.'));
    return Math.min(4, Math.round(10 ** ((GOOD_LOUDNESS - level) / 20) * 100) / 100);
  }

  /** When somebody talks in the other sounds, in seconds of the project */
  findTalk(project: IProject, exceptId: string): Promise<IMoment[]> {
    return this.work('search', async () => {
      const heard = [
        ...place(project.clips)
          .filter(({ clip }) => clip.volumes.some(volume => volume > 0))
          .map(({ clip, from }) => ({
            from,
            media: clip.media,
            start: clip.start,
            end: clip.end,
            speed: clip.speed,
            // With separate tracks the microphone is usually the last one, alone
            track: clip.volumes.reduce((last, volume, i) => (volume > 0 ? i : last), 0),
          })),
        ...project.sounds
          // Music has no breaks, so only sound that came from a video counts
          .filter(({ id, volume, link }) => id !== exceptId && volume > 0 && link)
          .map(sound => ({ ...sound, from: sound.at })),
      ];
      const found: IMoment[] = [];
      for (const { media, track, start, end, speed, from } of heard) {
        const samples = await readSound(media, SYNC_RATE, track, [start, end]);
        const quiet = silences(loudness(samples, SYNC_RATE, SILENCE_PER_SECOND), start, 0.5);
        const edges = [start, ...quiet.flatMap(part => [part.start, part.end]), end];
        for (let i = 0; i < edges.length; i += 2) {
          const [first, last] = [edges[i], edges[i + 1]].map(time => from + (time - start) / speed);
          if (last - first > 0.15) found.push({ start: first, end: last });
        }
      }
      return found.sort((a, b) => a.start - b.start);
    });
  }

  /** Looks for the webcams in a clip */
  findCameras(clip: IClip): Promise<ICamera[]> {
    return this.work('search', () =>
      findCameras(clip.media, clip.start, clip.end, part => this.report(part)),
    );
  }

  /** A small copy of a video that the browser can not play */
  async getPlayable(media: IMedia): Promise<string> {
    const files = await this.previewFiles(media, ['small.mp4']);
    if (await allExist(files)) return files[0];
    await this.writePreview(
      files,
      ([part]) => [
        ...['-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=-2:min(720\\,ih),format=yuv420p'],
        ...[
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '26',
          '-g',
          '30',
          '-c:a',
          'aac',
          part,
        ],
      ],
      media,
    );
    return files[0];
  }

  private async previewFiles({ path: file }: IMedia, names: string[]) {
    const { mtimeMs, size } = await fs.stat(file);
    const key = crypto.createHash('sha1').update(`${file}|${mtimeMs}|${size}`).digest('hex');
    return names.map(name => path.join(this.directory, 'preview', key.slice(0, 16), name));
  }

  private async writePreview(
    files: string[],
    getArgs: (parts: string[]) => string[],
    media: IMedia,
  ) {
    await fs.ensureDir(path.dirname(files[0]));
    const parts = files.map(file => file.replace(/(\.\w+)$/, `.${uuid().slice(0, 8)}$1`));
    try {
      const decoder = media.codec === 'hevc' ? ['-c:v', 'hevc_cuvid'] : [];
      await run([...decoder, '-i', media.path, ...getArgs(parts)]);
      await Promise.all(parts.map((part, i) => fs.move(part, files[i], { overwrite: true })));
    } finally {
      await Promise.all(parts.map(part => fs.remove(part)));
    }
  }

  /** Small pictures of a video, spread over its length */
  async getThumbnails(media: IMedia): Promise<string[]> {
    if (media.kind !== 'video' || media.loops) return [];
    const names = Array.from({ length: THUMBNAILS }, (_, i) => `${i}.jpg`);
    const files = await this.previewFiles(media, names);
    await fs.ensureDir(path.dirname(files[0]));
    const decoder = media.codec === 'hevc' ? ['-c:v', 'hevc_cuvid'] : [];
    for (const [i, file] of files.entries()) {
      if (await fs.pathExists(file)) continue;
      const time = String((media.duration * (i + 0.5)) / THUMBNAILS);
      const args = ['-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', file];
      // Without a picture the timeline is only less nice
      await run([...decoder, '-ss', time, '-i', media.path, ...args]).catch(() => {});
    }
    return files;
  }

  /** Copies for the preview can be made again, so they do not have to stay */
  clearPreviews() {
    return fs.remove(path.join(this.directory, 'preview'));
  }

  /* ---------- tasks ---------- */

  cancel() {
    this.isCancelled = true;
    this.child?.kill();
  }

  /** One at a time, they all need the whole computer */
  private async work<T>(task: TEditorTask, action: () => Promise<T>): Promise<T> {
    if (this.state.task) throw new Error($t('Wait until the editor is done with the last thing.'));
    this.isCancelled = false;
    this.setState({ task, progress: 0, detail: '' });
    try {
      return await action();
    } catch (e: unknown) {
      if (this.isCancelled) throw new Error($t('Cancelled'));
      throw e;
    } finally {
      this.child = null;
      this.setState({ task: '', progress: 0, detail: '' });
    }
  }

  private report(progress: number) {
    if (this.isCancelled) throw new Error('Cancelled');
    if (Math.abs(progress - this.state.progress) >= 0.005) this.setState({ progress });
  }

  /** @returns the finished file */
  exportVideo(project: IProject, settings: IExportSettings) {
    return this.work('export', () => this.make(project, settings, part => this.report(part)));
  }

  writeCaptions(clip: IClip, settings: ICaptionSettings) {
    return this.work('captions', () => this.listen(clip, settings, part => this.report(part)));
  }

  /** Everything in one go, for agents that can not use the page */
  editForAgent(args: IAgentEdit) {
    return this.work('export', async () => {
      if (!/\.mp4$/i.test(args.output)) throw new Error('The output has to be an .mp4 file');
      if (await fs.pathExists(args.output)) throw new Error('The output exists already');
      const clips: IClip[] = [];
      for (const { file, effectNames = [], cleanSound, sound, ...wanted } of args.clips) {
        const media = await this.readFile(file);
        if (media.kind === 'audio') throw new Error(`${file} has no picture`);
        const effects = effectNames.map(name => makeEffect(uuid(), name));
        const clip = { ...makeClip(uuid(), media), ...pick(wanted, AGENT_CHANGES), effects };
        const tune: Partial<ITune> = TUNES[sound ?? (cleanSound ? 'voice' : undefined)];
        if (clip.fit === 'camera') {
          clip.cameras = await findCameras(media, clip.start, clip.end, () => this.report(0));
        }
        clips.push({ ...clip, tune: tidyTune(tune) });
      }
      const name = path.parse(args.output).name;
      let project = completeProject({ ...emptyProject(uuid(), name), clips });
      if (args.shape) project = { ...project, shape: args.shape };
      // Keeps the numbers inside what is possible
      clips.forEach(({ id }) => (project = changeClip(project, id, {})));
      if (args.removeSilence) {
        for (const clip of [...project.clips]) {
          if (!clip.media.audioTracks) continue;
          project = cutOut(project, clip.id, await this.listSilences(clip), uuid);
        }
      }
      if (args.credits) {
        const credits = makeCredits(uuid(), {
          text: args.credits,
          isRolling: true,
          color: '#ffffff',
          accent: '#2ff59f',
          background: '#000000',
        });
        project = { ...project, clips: [...project.clips, credits] };
      }
      if (args.title) {
        const text = { ...makeText(uuid(), args.title), end: Math.min(4, projectSeconds(project)) };
        project = { ...project, texts: [text] };
      }
      const hasCaptions = !!args.captions;
      if (hasCaptions) {
        const shown = args.captions === 'spoken' ? '' : args.captions;
        const settings: ICaptionSettings = { shown, spoken: 'auto', quality: 'fast' };
        for (const [i, clip] of project.clips.entries()) {
          if (!clip.media.audioTracks) continue;
          const words = await this.listen(clip, settings, part =>
            this.report(((i + part) / clips.length) * 0.4),
          );
          project = changeClip(project, clip.id, { captions: words });
        }
      }
      const { quality = 1080, fps = 60 } = args;
      const start = hasCaptions ? 0.4 : 0;
      const file = await this.make(project, { quality, fps, file: args.output }, part =>
        this.report(start + part * (1 - start)),
      );
      await this.saveProject(project);
      const said = project.clips.flatMap(clip => clip.captions.map(({ text }) => text)).join(' ');
      const cameras = project.clips.map(clip => clip.cameras.length);
      return { file, cameras, captions: said };
    });
  }

  /* ---------- looking through files ---------- */

  /** Seconds in the file where another picture starts */
  findScenes(clip: IClip): Promise<number[]> {
    return this.work('search', async () => {
      const { media, start, end } = clip;
      const child = run([
        ...(media.codec === 'hevc' ? ['-c:v', 'hevc_cuvid'] : []),
        ...['-ss', String(start), '-t', String(end - start), '-i', media.path, '-an'],
        ...['-vf', "scale=320:-2,select='gt(scene,0.3)',metadata=mode=print:file=-"],
        ...['-f', 'null', '-'],
      ]);
      this.child = child;
      const found = (await child).stdout.match(/pts_time:[\d.]+/g) ?? [];
      const times = found.map(text => start + Number(text.slice(9)));
      // A flash is not a scene
      return times.filter((time, i) => !i || time - times[i - 1] >= 0.5);
    });
  }

  findSilences(clip: IClip): Promise<IMoment[]> {
    return this.work('search', () => this.listSilences(clip));
  }

  private async listSilences(clip: IClip) {
    // With separate tracks the microphone is usually the last one, alone
    const track = clip.volumes.reduce((last, volume, i) => (volume > 0 ? i : last), -1);
    if (track < 0) throw new Error($t('This video has no sound.'));
    const samples = await readSound(clip.media, SYNC_RATE, track, [clip.start, clip.end]);
    return silences(loudness(samples, SYNC_RATE, SILENCE_PER_SECOND), clip.start);
  }

  /** @returns how many seconds later the second file starts, found by what is heard in both */
  findSync(main: IMedia, other: IMedia): Promise<number> {
    return this.work('search', async () => {
      const [a, b] = await Promise.all(
        [main, other].map(async media => envelope(await readSound(media, SYNC_RATE, 0), SYNC_RATE)),
      );
      const { seconds, match } = findOffset(a, b);
      if (match < SYNC_MATCH) {
        throw new Error($t('These two do not have the same sound, so they can not be matched.'));
      }
      return seconds;
    });
  }

  /** Makes short upright videos of the best moments, next to the recording */
  makeVertical(file: string, settings: IVerticalSettings) {
    return this.work('vertical', async () => {
      const media = await readMedia(file);
      if (media.kind !== 'video') throw new Error($t('Choose a video.'));
      this.setState({ detail: $t('Looking for the best moments') });
      const { seconds, count } = settings;
      const levels = media.audioTracks
        ? loudness(await readSound(media, 8000, 0), 8000)
        : Array.from({ length: Math.floor(media.duration * 2) }, () => 0);
      const moments = bestMoments(levels, seconds, count);
      const name = path.parse(file).name;
      const directory = path.join(path.dirname(file), 'Vertical clips');
      await fs.ensureDir(directory);

      const made: string[] = [];
      for (const [i, { start, end }] of moments.entries()) {
        const title = `${name} ${i + 1}`;
        this.setState({
          detail: $t('Video %{number} of %{total}', { number: i + 1, total: moments.length }),
        });
        const report = (part: number) => this.report((i + part) / moments.length);
        const { fit, cameraSize = 0, camerasBelow = false } = settings;
        const clip: IClip = {
          ...makeClip(uuid(), media),
          start,
          end,
          fit,
          cameraSize,
          camerasBelow,
        };
        if (fit === 'camera') {
          clip.cameras =
            settings.cameras === 'auto'
              ? await findCameras(media, start, end, part => report(part * 0.1))
              : settings.cameras;
          // Nobody is on camera now, so all of the picture is shown
          if (!clip.cameras.length) clip.fit = 'blur';
        }
        let project: IProject = { ...emptyProject(uuid(), title), shape: '9:16', clips: [clip] };
        if (settings.captions && media.audioTracks) {
          const words = await this.listen(clip, settings.captions, part =>
            report(0.1 + part * 0.3),
          );
          project = changeClip(project, clip.id, { captions: words });
        }
        const output = {
          quality: 1080,
          fps: media.fps > 45 ? 60 : 30,
          file: await freeName(directory, title, 'mp4'),
        };
        made.push(await this.make(project, output, part => report(0.4 + part * 0.6)));
        // To change it later
        await this.saveProject(project);
      }
      return made;
    });
  }

  /* ---------- captions ---------- */

  private async listen(clip: IClip, settings: ICaptionSettings, report: (part: number) => void) {
    const { spoken, shown } = settings;
    const tracks = clip.volumes
      .map((volume, track) => ({ volume, track }))
      .filter(({ volume }) => volume > 0);
    if (!tracks.length) throw new Error($t('This video has no sound.'));

    // The subtitles on the stream may be using it as well, and there is only one
    const quality = this.speechService.running ?? settings.quality;
    try {
      await this.speechService.prepare('editor', quality, part => report(part * 0.2));
      const needsTranslation = !!shown && shown !== spoken;
      if (needsTranslation) await this.speechService.prepareTranslation(shown);

      // With separate tracks the microphone is usually the last one, alone and easy to understand
      const { track } = tracks[tracks.length - 1];
      const sound = await readSound(clip.media, RATE, track, [clip.start, clip.end]);
      const samples = Float32Array.from(sound, x => x / 32768);
      const cuts = quietCuts(samples, RATE, SPEECH_PART);
      const words: IWord[] = [];
      let language = spoken;
      for (let i = 1; i < cuts.length; i++) {
        report(0.2 + (0.8 * (i - 1)) / (cuts.length - 1));
        const part = samples.subarray(cuts[i - 1], cuts[i]);
        const offset = clip.start + cuts[i - 1] / RATE;
        if (part.length < RATE / 2) continue;
        if (needsTranslation && spoken === 'auto') {
          language = (await this.speechService.recognise(part, 'auto')).language || language;
        }
        const translate = needsTranslation && language !== shown;
        const heard = await this.speechService.recognise(part, language, translate);
        const found = toWords(heard, offset);
        words.push(...(translate && shown !== 'en' ? await this.translate(found, shown) : found));
      }
      return words;
    } finally {
      this.speechService.stop('editor');
    }
  }

  private async translate(words: IWord[], language: string) {
    const parts = sentences(words);
    if (!parts.length) return [];
    const texts = await this.speechService.translate(
      parts.map(({ text }) => text),
      language,
    );
    return parts.flatMap(({ start, end }, i) => spread(texts[i], start, end));
  }

  /* ---------- the finished video ---------- */

  private async make(project: IProject, settings: IExportSettings, report: (part: number) => void) {
    const seconds = projectSeconds(project);
    if (!seconds) throw new Error($t('Add a video first.'));
    if (project.clips.length > MAX_CLIPS) {
      throw new Error(
        $t('This project has too many parts. The most is %{max}.', { max: MAX_CLIPS }),
      );
    }
    const { width, height } = outputSize(project.shape, settings.quality);
    const { fps, file } = settings;
    const used = [...project.clips, ...project.layers, ...project.sounds].map(({ media }) =>
      path.resolve(media.path),
    );
    if (used.includes(path.resolve(file))) {
      throw new Error($t('Choose another name, this file is used in the project.'));
    }

    const work = path.join(this.directory, 'work', uuid());
    const unfinished = path.join(path.dirname(file), `.${uuid().slice(0, 8)}.unfinished.mp4`);
    await fs.ensureDir(work);
    await fs.ensureDir(path.dirname(file));
    try {
      const drawn = await this.drawCaptions(project, width, height, work);
      const drawnProject = await this.drawParts(project, width, height, work);
      const texts = await this.drawTexts(drawnProject, width, height, work);
      const encoder = await this.getEncoder(width, height, fps);
      const size = { width, height, fps };
      const prepared = await this.prepare(drawnProject, size, work, part => report(part * 0.5));
      const start = prepared.baked.size || prepared.parts.size ? 0.5 : 0;
      const attempt = async (hardwareDecoding: boolean, chosen: string[]) => {
        const output = { width, height, fps, hardwareDecoding, encoder: chosen, file: unfinished };
        const { graph, args } = render(drawnProject, output, texts, drawn, prepared);
        const graphFile = path.join(work, 'filters.txt');
        await fs.writeFile(graphFile, graph);
        await this.encode(args(graphFile), seconds, part => report(start + part * (1 - start)));
      };
      const hasHevc = project.clips.some(({ media }) => media.codec === 'hevc');
      try {
        await attempt(project.clips.length <= HARDWARE_CLIPS && !hasHevc, encoder);
      } catch (e: unknown) {
        if (this.isCancelled) throw e;
        // Graphics cards run out of memory, or do not like a file. The processor does everything.
        console.warn('[Video editor] Trying again without the graphics card', e);
        const all = encoders(width, height, fps);
        await attempt(false, all[all.length - 1]);
      }
      if (this.isCancelled) throw new Error('Cancelled');
      await fs.move(unfinished, file, { overwrite: true });
      return file;
    } finally {
      await fs.remove(work).catch(() => {});
      await fs.remove(unfinished).catch(() => {});
    }
  }

  /** End titles become a picture, and texts that move become layers */
  private async drawParts(project: IProject, width: number, height: number, directory: string) {
    const clips: IClip[] = [];
    for (const clip of project.clips) {
      if (!clip.credits) {
        clips.push(clip);
        continue;
      }
      const full = creditsHeight(clip.credits, width, height);
      // A canvas can not be higher than this
      const scale = Math.min(1, 16000 / full);
      const [w, h] = [width, height].map(side => Math.round((side * scale) / 2) * 2);
      const { canvas, context } = createCanvas(w, creditsHeight(clip.credits, w, h));
      drawCredits(context, clip.credits, w, h);
      const file = path.join(directory, `credits${clips.length}.png`);
      const box = { x: 0, y: 0, width: canvas.width, height: canvas.height };
      await savePart(canvas, box, file);
      clips.push({ ...clip, media: { ...clip.media, width, height, path: file } });
    }

    const isStill = (text: IText) => !isMoving(text.animation);
    const layers: ILayer[] = [];
    for (const text of project.texts) {
      if (isStill(text) || !text.text.trim()) continue;
      const { canvas, context } = createCanvas(width, height);
      const box = fitBox(drawText(context, text, width, height), width, height);
      const file = path.join(directory, `moving${layers.length}.png`);
      await savePart(canvas, box, file);
      const size = { width: box.width, height: box.height };
      const media: IMedia = {
        ...size,
        path: file,
        kind: 'image',
        duration: 0,
        fps: 0,
        audioTracks: 0,
        codec: 'png',
      };
      const place = {
        time: 0,
        x: (box.x + box.width / 2) / width,
        y: (box.y + box.height / 2) / height,
        scale: 1,
        rotation: 0,
        opacity: 1,
      };
      layers.push({
        ...makeLayer(text.id, media, text.start),
        end: text.end - text.start,
        animation: text.animation,
        keys: [place],
        box: size,
      });
    }
    const all = { ...project, clips, layers: [...project.layers, ...layers] };
    return { ...all, texts: project.texts.filter(isStill) };
  }

  /** What ffmpeg can not do by itself: effects, movement, jumps and wipes */
  private async prepare(
    project: IProject,
    size: { width: number; height: number; fps: number },
    directory: string,
    report: (part: number) => void,
  ): Promise<IPrepared> {
    const placed = place(project.clips);
    const masks = new Map<string, string>();
    for (const { clip, overlap } of placed) {
      if (!overlap || !isWipe(clip.transition)) continue;
      const wipe = readWipe(clip.transition);
      const count = Math.max(1, Math.round(overlap * size.fps));
      const all = Buffer.alloc(WIPE_WIDTH * WIPE_HEIGHT * (count + 1));
      for (let i = 0; i <= count; i++) {
        all.set(wipeMask(wipe, Math.min(1, i / count)), i * wipe.length);
      }
      const file = path.join(directory, `wipe${masks.size}.gray`);
      await fs.writeFile(file, all);
      masks.set(clip.id, file);
    }

    const seconds = projectSeconds(project);
    const layers = project.layers.map(layer => visiblePart(layer, seconds)).filter(Boolean);
    const all: { item: IPlaced; blend?: ILayer['blend']; at?: number }[] = placed.flatMap(item => {
      const jumps = jumpParts(item, size.fps);
      if (needsBaking(item.clip) || (jumps.length && isWholeNeeded(item))) return [{ item }];
      return jumps.map(({ part, at }) => ({ at, item: part }));
    });
    all.push(...layers.map(layer => ({ item: placeLayer(layer), blend: layer.blend })));
    const total = all.reduce((sum, { item }) => sum + clipSeconds(item.clip), 0);
    const baked = new Map<string, string>();
    const parts: IPrepared['parts'] = new Map();
    for (const [i, { item, blend, at }] of all.entries()) {
      const length = clipSeconds(item.clip);
      const before = all.slice(0, i).reduce((sum, other) => sum + clipSeconds(other.item.clip), 0);
      const file = path.join(directory, `baked${i}.mkv`);
      const output: IOutput = { ...size, file, encoder: [], hardwareDecoding: false };
      const progress = (part: number) => report((before + part * length) / total);
      await bake(item, output, blend, () => this.isCancelled, progress);
      const { id } = item.clip;
      if (at === undefined) baked.set(id, file);
      else parts.set(id, [...(parts.get(id) ?? []), { file, at }]);
    }
    return { baked, masks, parts };
  }

  private async encode(args: string[], seconds: number, report: (part: number) => void) {
    if (this.isCancelled) throw new Error('Cancelled');
    const child = execa(FFMPEG_EXE, args, {
      buffer: false,
      cwd: getSharedResource('video-editor'),
    });
    this.child = child;
    lowPriority(child.pid);
    let problem = '';
    child.stderr.on('data', data => (problem = `${problem}${data}`.slice(-2000)));
    child.stdout.on('data', data => {
      const times = String(data).match(/out_time_us=(\d+)/g);
      if (!times || this.isCancelled) return;
      report(Math.min(1, Number(times[times.length - 1].slice(12)) / 1e6 / seconds));
    });
    try {
      await child;
    } catch (e: unknown) {
      throw new Error($t('The video could not be made: %{problem}', { problem: problem.trim() }));
    }
  }

  /** The fastest one that works on this computer, for this size */
  private getEncoder(width: number, height: number, fps: number) {
    const key = [width, height, fps].join();
    const tested = this.encoderTests.get(key) ?? this.testEncoders(width, height, fps);
    this.encoderTests.set(key, tested);
    return tested;
  }

  private async testEncoders(width: number, height: number, fps: number) {
    const all = encoders(width, height, fps);
    const black = Buffer.alloc((width * height * 3) / 2, 16);
    for (const encoder of all.slice(0, -1)) {
      try {
        await execa(
          FFMPEG_EXE,
          [
            ...['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${width}x${height}`],
            ...['-r', String(fps), '-i', 'pipe:0', ...encoder, '-f', 'null', '-'],
          ],
          { input: black, timeout: 20 * 1000 },
        );
        return encoder;
      } catch (e: unknown) {
        // Another make of graphics card, or too much for it
      }
    }
    return all[all.length - 1];
  }

  /* ---------- texts ---------- */

  private async drawTexts(project: IProject, width: number, height: number, directory: string) {
    const drawn: IDrawnText[] = [];
    for (const [i, text] of project.texts.entries()) {
      if (!text.text.trim()) continue;
      const { canvas, context } = createCanvas(width, height);
      const box = fitBox(drawText(context, text, width, height), width, height);
      const file = path.join(directory, `text${i}.png`);
      await savePart(canvas, box, file);
      drawn.push({ text, file, box });
    }
    return drawn;
  }

  /** One picture for each caption, and a list that says how long each one stays */
  private async drawCaptions(
    project: IProject,
    width: number,
    height: number,
    directory: string,
  ): Promise<IDrawnCaptions | null> {
    const all = captions(project);
    if (!all.length) return null;
    const { canvas, context } = createCanvas(width, height);
    // All pictures need the same size
    const boxes = all.map(caption =>
      fitBox(drawCaption(context, caption, project, width, height), width, height),
    );
    const top = Math.min(...boxes.map(box => box.y));
    const bottom = Math.max(...boxes.map(box => box.y + box.height));
    const box = { width, x: 0, y: top, height: bottom - top };

    context.clearRect(0, 0, width, height);
    await savePart(canvas, box, path.join(directory, 'empty.png'));
    const list = ['ffconcat version 1.0'];
    const add = (name: string, seconds: number) =>
      list.push(`file ${name}`, `duration ${seconds.toFixed(4)}`);
    let time = 0;
    for (const [i, caption] of all.entries()) {
      if (this.isCancelled) throw new Error('Cancelled');
      context.clearRect(0, 0, width, height);
      drawCaption(context, caption, project, width, height);
      await savePart(canvas, box, path.join(directory, `caption${i}.png`));
      if (caption.start - time > 0.001) add('empty.png', caption.start - time);
      add(`caption${i}.png`, caption.end - caption.start);
      time = caption.end;
    }
    add('empty.png', 1);
    // The length of the last one is only used when something follows
    list.push('file empty.png');
    const file = path.join(directory, 'captions.txt');
    await fs.writeFile(file, list.join('\n'));
    return { file, box };
  }

  private setState(patch: Partial<Omit<VideoEditorState, keyof RealmObject>>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }
}

async function allExist(files: string[]) {
  return (await Promise.all(files.map(file => fs.pathExists(file)))).every(Boolean);
}

function createCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
}

/** Whole even pixels, inside the picture */
function fitBox(box: IBox, width: number, height: number): IBox {
  // Room for the outline
  const room = box.height * 0.15;
  const low = (value: number) => Math.max(0, Math.floor((value - room) / 2) * 2);
  const high = (value: number, most: number) => Math.min(most, Math.ceil((value + room) / 2) * 2);
  const [x, y] = [Math.min(low(box.x), width - 2), Math.min(low(box.y), height - 2)];
  return {
    x,
    y,
    width: Math.max(2, high(box.x + box.width, width) - x),
    height: Math.max(2, high(box.y + box.height, height) - y),
  };
}

async function savePart(canvas: HTMLCanvasElement, box: IBox, file: string) {
  const part = document.createElement('canvas');
  part.width = box.width;
  part.height = box.height;
  part.getContext('2d').drawImage(canvas, -box.x, -box.y);
  const blob = await new Promise<Blob>(resolve => part.toBlob(resolve, 'image/png'));
  await fs.writeFile(file, Buffer.from(await blob.arrayBuffer()));
}
