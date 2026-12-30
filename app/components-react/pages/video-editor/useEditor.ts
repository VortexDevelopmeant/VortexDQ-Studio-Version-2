import React, { useContext, useEffect, useMemo, useReducer } from 'react';
import uuid from 'uuid/v4';
import { Services } from 'components-react/service-provider';
import { $t } from 'services/i18n';
import type { ILibraryItem } from 'services/media-library';
import { ICredits, makeCredits } from 'services/video-editor/credits';
import {
  detachSound,
  emptyProject,
  followClips,
  ILayer,
  IMedia,
  IProject,
  ISound,
  makeClip,
  makeLayer,
  makeSound,
  makeText,
  place,
  projectSeconds,
  removeItem,
  SHORTEST,
  soundSeconds,
  split,
  splitFree,
} from 'services/video-editor/project';
import { duckKeys, IVolumeKey } from 'services/video-editor/sound';
import { cutOut, splitAt } from 'services/video-editor/tools';
import type { Player } from './player';

const LAST = 'VortexdqStudioVideoProject';
const SAVE_DELAY = 600;
const MAX_UNDO = 200;

/** The project that is open, and what can be done with it */
export class Editor {
  project: IProject = emptyProject(uuid(), $t('New project'));
  selected = '';
  isPlaying = false;
  problem = '';
  player: Player | null = null;

  private before: IProject[] = [];
  private after: IProject[] = [];
  /** Changes with the same name follow each other when a slider is moved, and are undone together */
  private lastChange = '';
  private listeners = new Set<() => void>();
  private saveTimer = 0;

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    this.listeners.forEach(listener => listener());
  }

  get canUndo() {
    return this.before.length > 0;
  }

  get canRedo() {
    return this.after.length > 0;
  }

  get time() {
    return this.player?.time ?? 0;
  }

  change(update: (project: IProject) => IProject, name = '') {
    const updated = update(this.project);
    if (updated === this.project) return;
    const project = followClips(this.project, updated);
    if (!name || name !== this.lastChange) {
      this.before = [...this.before, this.project].slice(-MAX_UNDO);
    }
    this.lastChange = name;
    this.after = [];
    this.project = project;
    this.changed();
  }

  /** The next change is a new step, also if it has the same name */
  endChange() {
    this.lastChange = '';
  }

  undo() {
    this.travel(this.before, this.after);
  }

  redo() {
    this.travel(this.after, this.before);
  }

  private travel(from: IProject[], to: IProject[]) {
    const project = from.pop();
    if (!project) return;
    to.push(this.project);
    this.project = project;
    this.lastChange = '';
    this.changed();
  }

  private changed() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.save(), SAVE_DELAY);
    this.notify();
  }

  select(id: string) {
    this.selected = id;
    this.notify();
  }

  setPlaying(isPlaying: boolean) {
    this.isPlaying = isPlaying;
    this.notify();
  }

  setProblem(problem: string) {
    this.problem = problem;
    this.notify();
  }

  /* ---------- files ---------- */

  async add(files: string[]) {
    if (!files.length) return;
    const { VideoEditorService } = Services;
    const { media, problems } = await VideoEditorService.actions.return.addMedia(files);
    const at = this.time;
    this.change(project => {
      const clips = media
        .filter(({ kind }) => kind !== 'audio')
        .map(item => makeClip(uuid(), item));
      const sounds = media
        .filter(({ kind }) => kind === 'audio')
        .map(item => musicOrSound(item, at));
      if (!clips.length && !sounds.length) return project;
      // A recording that stands upright makes an upright project
      const [first] = clips;
      const isUpright = first && first.media.height > first.media.width;
      const shape = !project.clips.length && isUpright ? '9:16' : project.shape;
      return {
        ...project,
        shape,
        clips: [...project.clips, ...clips],
        sounds: [...project.sounds, ...sounds],
      };
    });
    this.setProblem(problems.join(' '));
  }

  /** Puts pictures and videos on top, where the playhead is */
  async addOverlay(files: string[]) {
    if (!files.length) return;
    const { VideoEditorService } = Services;
    const { media, problems } = await VideoEditorService.actions.return.addMedia(files);
    const pictures = media.filter(({ kind }) => kind !== 'audio');
    const layers = pictures.map(item => makeLayer(uuid(), item, this.time));
    if (layers.length) {
      this.change(project => ({ ...project, layers: [...project.layers, ...layers] }));
      this.select(layers[0].id);
    }
    this.setProblem(problems.join(' '));
  }

  /** Puts something from the library at this time, or where the playhead is */
  async place(item: ILibraryItem, time = this.time) {
    const { media, problems } = await Services.VideoEditorService.actions.return.addMedia([
      item.file,
    ]);
    const [found] = media;
    if (!found) throw new Error(problems[0]);
    const at = Math.max(0, time);
    const id = uuid();
    this.change(project => {
      if (found.kind === 'audio') {
        const sound = { ...musicOrSound(found, at), id };
        return { ...project, sounds: [...project.sounds, sound] };
      }
      // The first thing is the video itself, everything after it goes on top
      const isBase = !project.clips.length || (item.kind === 'video' && !item.isFromPack);
      if (isBase) return { ...project, clips: [...project.clips, makeClip(id, found)] };
      const layer = makeLayer(id, found, at);
      // Memes from the internet are whole pictures, and the ones of the package are stickers
      const isWhole = item.kind === 'effect' || (item.kind === 'meme' && !item.isFromPack);
      const small = { time: 0, x: 0.5, y: 0.5, scale: 0.4, rotation: 0, opacity: 1 };
      const placed = { ...layer, blend: item.blend, keys: isWhole ? [] : [small] };
      return { ...project, layers: [...project.layers, placed] };
    });
    this.select(id);
  }

  addCredits(credits: ICredits) {
    const id = uuid();
    this.change(project => ({ ...project, clips: [...project.clips, makeCredits(id, credits)] }));
    this.select(id);
  }

  /* ---------- sound ---------- */

  /** Puts the sound of a clip or layer on its own line */
  detach(id: string) {
    this.change(project => detachSound(project, id, uuid));
    const [first] = this.project.sounds.filter(({ link }) => link === id);
    if (first) this.select(first.id);
  }

  /** As loud as other videos */
  async levelSound(id: string) {
    const sound = this.project.sounds.find(item => item.id === id);
    if (!sound) return;
    const volume = await Services.VideoEditorService.actions.return.findVolume(sound);
    this.change(project => ({
      ...project,
      sounds: project.sounds.map(item => (item.id === id ? { ...item, volume } : item)),
    }));
  }

  /** @returns how often it gets quiet now */
  async duck(id: string, quiet: number) {
    const talk = await Services.VideoEditorService.actions.return.findTalk(this.project, id);
    let count = 0;
    this.change(project => ({
      ...project,
      sounds: project.sounds.map(sound => {
        if (sound.id !== id) return sound;
        const to = sound.at + soundSeconds(sound);
        const inside = talk.filter(({ start, end }) => end > sound.at && start < to);
        const toFile = (time: number) => sound.start + (time - sound.at) * sound.speed;
        const parts = inside.map(({ start, end }) => ({ start: toFile(start), end: toFile(end) }));
        const volumeKeys: IVolumeKey[] = duckKeys(parts, quiet);
        count = volumeKeys.length / 4;
        return { ...sound, volumeKeys };
      }),
    }));
    return count;
  }

  /* ---------- tools ---------- */

  /** @returns how many cuts were made */
  async cutScenes(id: string) {
    const times = await Services.VideoEditorService.actions.return.findScenes(this.findClip(id));
    this.change(project => splitAt(project, id, times, uuid));
    return times.length;
  }

  /** @returns how many silent parts were taken out */
  async cutSilences(id: string) {
    const cuts = await Services.VideoEditorService.actions.return.findSilences(this.findClip(id));
    this.change(project => cutOut(project, id, cuts, uuid));
    return cuts.length;
  }

  /** Moves a layer or sound to where the same is heard in the video below it */
  async sync(id: string) {
    const { layers, sounds, clips } = this.project;
    const item = [...layers, ...sounds].find(other => other.id === id);
    if (!item) return;
    const heard = place(clips).filter(({ clip }) => clip.media.audioTracks && clip.speed === 1);
    const main = heard.find(({ from, to }) => item.at >= from && item.at < to) ?? heard[0];
    if (!main) throw new Error($t('There is no video with sound at normal speed below it.'));
    const { findSync } = Services.VideoEditorService.actions.return;
    const later = await findSync(main.clip.media, item.media);
    const at = main.from + later + item.start - main.clip.start;
    // What would be heard before the video starts is cut off
    const start = item.start + Math.max(0, -at);
    if (item.end - start < SHORTEST) {
      throw new Error($t('It ends before your video starts, so there is nothing left to show.'));
    }
    const move = <T extends ILayer | ISound>(old: T): T =>
      old.id === id ? { ...old, start, at: Math.max(0, at) } : old;
    this.change(project => ({
      ...project,
      layers: project.layers.map(move),
      sounds: project.sounds.map(move),
    }));
  }

  private findClip(id: string) {
    const found = this.project.clips.find(clip => clip.id === id);
    if (!found) throw new Error($t('Choose a video.'));
    return found;
  }

  addText() {
    const id = uuid();
    this.change(project => ({
      ...project,
      texts: [
        ...project.texts,
        {
          ...makeText(id, $t('Your text')),
          start: this.time,
          end: Math.max(this.time + 1, Math.min(this.time + 4, projectSeconds(project))),
        },
      ],
    }));
    this.select(id);
  }

  split() {
    const { layers, sounds } = this.project;
    const free = [...layers, ...sounds].find(({ id }) => id === this.selected);
    this.change(project =>
      free ? splitFree(project, free.id, this.time, uuid()) : split(project, this.time, uuid()),
    );
  }

  remove() {
    if (this.selected) this.change(project => removeItem(project, this.selected));
    this.select('');
  }

  /* ---------- projects ---------- */

  save() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    const { clips, layers, texts, sounds } = this.project;
    if (![clips, layers, texts, sounds].some(items => items.length)) return;
    localStorage.setItem(LAST, this.project.id);
    Services.VideoEditorService.actions.return
      .saveProject(this.project)
      .catch((e: unknown) => this.setProblem((e as Error).message));
  }

  /** Before the page goes away */
  finish() {
    if (this.saveTimer) this.save();
    this.listeners.clear();
  }

  startNew(name = $t('New project')) {
    if (this.saveTimer) this.save();
    this.replace(emptyProject(uuid(), name));
  }

  async openLast() {
    const id = localStorage.getItem(LAST);
    if (!id) return;
    try {
      await this.open(id);
    } catch (e: unknown) {
      // Was deleted
      localStorage.removeItem(LAST);
    }
  }

  async open(id: string) {
    if (this.saveTimer) this.save();
    const { VideoEditorService } = Services;
    const { project, missing } = await VideoEditorService.actions.return.loadProject(id);
    localStorage.setItem(LAST, id);
    this.replace(project);
    this.setProblem(
      missing.length
        ? $t('These files were moved or deleted: %{files}', { files: missing.join(', ') })
        : '',
    );
  }

  private replace(project: IProject) {
    this.project = project;
    this.before = [];
    this.after = [];
    this.lastChange = '';
    this.selected = '';
    this.problem = '';
    this.player?.pause();
    this.player?.seek(0);
    this.notify();
  }
}

/** Long ones are music, which should not be louder than what is said */
function musicOrSound(media: IMedia, at: number): ISound {
  const sound = makeSound(uuid(), media, at);
  return media.duration > 20 ? { ...sound, volume: 0.4, fadeIn: 1.5, fadeOut: 1.5 } : sound;
}

export const EditorContext = React.createContext<Editor | null>(null);

/** Draws the component again when something changes. The time is not part of that. */
export function useEditor() {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error('There is no editor around this');
  const [, update] = useReducer((x: number) => x + 1, 0);
  useEffect(() => editor.subscribe(update), [editor]);
  return editor;
}

export function useNewEditor() {
  const editor = useMemo(() => new Editor(), []);
  useEffect(() => () => editor.finish(), []);
  return editor;
}
