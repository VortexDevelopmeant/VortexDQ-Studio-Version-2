/**
 * What a video project is, and everything that changes one. Only plain data goes in and out, so
 * undo is keeping the old one, and all of it can be tested.
 */

import { IAnimation, STILL, tidyAnimation } from './animation';
import type { ICredits } from './credits';
import { IMoveKey } from './curves';
import { IEffect, isTransition, tidyEffect, TJump, TWipe } from './effects';
import { FLAT, ITune, IVolumeKey, MOST_VOLUME, tidyTune, TUNES } from './sound';

export type TLook = 'none' | 'vivid' | 'warm' | 'cold' | 'gray' | 'faded';
export type TMotion = 'none' | 'zoom-in' | 'zoom-out';
export type TFit = 'fit' | 'blur' | 'fill' | 'camera';
export type TTransition = 'none' | 'fade' | 'fadeblack' | 'slideleft' | 'wipeleft' | TWipe | TJump;
export type TBlend = 'normal' | 'screen' | 'add' | 'multiply';

/** Part of a picture, 0 to 1 */
export interface IArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The webcam of somebody in a recording */
export interface ICamera extends IArea {
  /** Middle of the face, 0 to 1 in the whole picture. Without one, the middle of the camera stays. */
  face?: { x: number; y: number };
}

export interface IWord {
  text: string;
  start: number;
  end: number;
}

export interface IMedia {
  path: string;
  kind: 'video' | 'image' | 'audio';
  /** Seconds, 0 for an image */
  duration: number;
  width: number;
  height: number;
  fps: number;
  audioTracks: number;
  codec: string;
  /** A GIF, which starts again when it is done */
  loops?: boolean;
}

export interface IClip {
  id: string;
  media: IMedia;
  /** Seconds in the file */
  start: number;
  end: number;
  speed: number;
  /** One for each audio track of the file, 0 to 2 */
  volumes: number[];
  fit: TFit;
  /** Which part stays when the picture is cut off, 0 is left and 1 is right */
  focus: number;
  /** Where the webcams are in the picture, for `camera`: they go above the game */
  cameras: ICamera[];
  /** How much of the height the cameras get, 0 to choose what fits */
  cameraSize: number;
  camerasBelow: boolean;
  look: TLook;
  /** 1 is unchanged */
  brightness: number;
  contrast: number;
  saturation: number;
  motion: TMotion;
  /** How it comes after the clip before it */
  transition: TTransition;
  transitionSeconds: number;
  /** Seconds in the file, so they move and are cut with the clip */
  captions: IWord[];
  effects: IEffect[];
  /** Where the picture is. One stays the same, with more of them it moves. */
  keys: IMoveKey[];
  /** Takes out the shaking of a camera */
  stabilize: boolean;
  tune: ITune;
  animation: IAnimation;
  /** Only for the end titles, which have no file */
  credits?: ICredits;
}

/** A picture or video on top of the clips */
export interface ILayer {
  id: string;
  media: IMedia;
  /** Seconds in the project */
  at: number;
  /** Seconds in the file */
  start: number;
  end: number;
  volume: number;
  blend: TBlend;
  effects: IEffect[];
  keys: IMoveKey[];
  animation: IAnimation;
  /** Size in pixels of the finished video, only for texts that move */
  box?: { width: number; height: number };
}

export interface IText {
  id: string;
  text: string;
  /** Seconds in the project */
  start: number;
  end: number;
  /** Middle of the text, 0 to 1 */
  x: number;
  y: number;
  /** Height of a line, as part of the shortest side */
  size: number;
  color: string;
  /** Empty for none */
  background: string;
  fade: boolean;
  animation: IAnimation;
}

export interface ISound {
  id: string;
  media: IMedia;
  /** Which audio track of the file, from 0 */
  track: number;
  /** Seconds in the project */
  at: number;
  /** Seconds in the file */
  start: number;
  end: number;
  speed: number;
  /** 0 to 4 */
  volume: number;
  volumeKeys: IVolumeKey[];
  tune: ITune;
  /** Seconds */
  fadeIn: number;
  fadeOut: number;
  /** The clip or layer that it came from, or empty. It moves along with that one. */
  link: string;
}

export type TCaptionStyle = 'words' | 'line' | 'boxed';

export interface IProject {
  id: string;
  name: string;
  shape: '16:9' | '9:16' | '1:1' | '4:5';
  clips: IClip[];
  /** The last one is on top */
  layers: ILayer[];
  texts: IText[];
  sounds: ISound[];
  captionStyle: TCaptionStyle;
  captionColor: string;
  captionSize: number;
  captionY: number;
}

export const SHORTEST = 0.1;
export const IMAGE_SECONDS = 5;

export const emptyProject = (id: string, name: string): IProject => ({
  id,
  name,
  shape: '16:9',
  clips: [],
  layers: [],
  texts: [],
  sounds: [],
  captionStyle: 'words',
  captionColor: '#2ff59f',
  captionSize: 0.075,
  captionY: 0.78,
});

/** Pictures and GIFs can be on for as long as somebody wants */
export const isEndless = ({ kind, loops }: IMedia) => kind === 'image' || !!loops;
const longestOf = (media: IMedia) => (isEndless(media) ? 3600 : media.duration);

function usualEnd(media: IMedia) {
  if (media.kind === 'image') return IMAGE_SECONDS;
  // Whole rounds
  return media.loops ? media.duration * Math.ceil(3 / media.duration) : media.duration;
}

export function makeClip(id: string, media: IMedia): IClip {
  return {
    id,
    media,
    start: 0,
    end: usualEnd(media),
    speed: 1,
    volumes: Array.from({ length: media.audioTracks }, () => 1),
    fit: 'fit',
    focus: 0.5,
    cameras: [],
    cameraSize: 0,
    camerasBelow: false,
    look: 'none',
    brightness: 1,
    contrast: 1,
    saturation: 1,
    motion: 'none',
    transition: 'none',
    transitionSeconds: 0.5,
    captions: [],
    effects: [],
    keys: [],
    stabilize: false,
    tune: FLAT,
    animation: STILL,
  };
}

export const makeLayer = (id: string, media: IMedia, at: number): ILayer => ({
  id,
  media,
  at,
  start: 0,
  end: usualEnd(media),
  volume: 1,
  blend: 'normal',
  effects: [],
  keys: [],
  animation: STILL,
});

export const makeSound = (id: string, media: IMedia, at: number): ISound => ({
  id,
  media,
  at,
  track: 0,
  start: 0,
  end: media.duration,
  speed: 1,
  volume: 1,
  volumeKeys: [],
  tune: FLAT,
  fadeIn: 0,
  fadeOut: 0,
  link: '',
});

export const makeText = (id: string, text: string): IText => ({
  id,
  text,
  start: 0,
  end: 4,
  x: 0.5,
  y: 0.2,
  size: 0.1,
  color: '#ffffff',
  background: '',
  fade: true,
  animation: STILL,
});

/* ---------- time ---------- */

export const clipSeconds = (clip: IClip) => (clip.end - clip.start) / clip.speed;
export const soundSeconds = ({ start, end, speed }: ISound) => (end - start) / speed;

interface ITransition {
  name: TTransition;
  from: number;
  to: number;
}

export interface IPlaced {
  clip: IClip;
  /** Seconds in the project */
  from: number;
  to: number;
  /** How long it is on together with the one before it */
  overlap: number;
  /** How it comes in and how it leaves, when that is not a cut */
  enter?: ITransition;
  leave?: ITransition;
  /** Size in pixels of the finished video, only for texts that move */
  box?: { width: number; height: number };
}

/** Clips follow each other, and a transition lets two of them run at the same time */
export function place(clips: IClip[]): IPlaced[] {
  let time = 0;
  const placed = clips.map((clip, i) => {
    const length = clipSeconds(clip);
    const before = clips[i - 1];
    // Never so long that a clip would be in two transitions at once
    const overlap =
      before && clip.transition !== 'none'
        ? Math.min(clip.transitionSeconds, length / 2, clipSeconds(before) / 2)
        : 0;
    const from = time - overlap;
    time = from + length;
    return { clip, from, overlap, to: time };
  });
  const transition = (item?: IPlaced) =>
    item?.overlap
      ? { name: item.clip.transition, from: item.from, to: item.from + item.overlap }
      : undefined;
  return placed.map((item, i) => ({
    ...item,
    enter: transition(item),
    leave: transition(placed[i + 1]),
  }));
}

/** The same as for a clip, so a layer is drawn and played in the same way */
export function placeLayer(layer: ILayer): IPlaced {
  const { id, media, at, start, end, volume, effects, keys, animation, box } = layer;
  const volumes = Array.from({ length: media.audioTracks }, (_, i) => (i ? 0 : volume));
  const clip = { ...makeClip(id, media), start, end, volumes, effects, keys, animation };
  return { clip, box, from: at, to: at + end - start, overlap: 0 };
}

/** Which line of the timeline each part is on, so they are never on top of each other */
export function rowsOf(parts: { from: number; to: number }[]): number[] {
  const rows: typeof parts[] = [];
  return parts.map(part => {
    const isFree = (other: typeof part) => other.from >= part.to || other.to <= part.from;
    const found = rows.findIndex(row => row.every(isFree));
    if (found >= 0) rows[found].push(part);
    else rows.push([part]);
    return found >= 0 ? found : rows.length - 1;
  });
}

export const layerRows = (layers: ILayer[]) =>
  rowsOf(layers.map(({ at, start, end }) => ({ from: at, to: at + end - start })));

export const soundRows = (sounds: ISound[]) =>
  rowsOf(sounds.map(sound => ({ from: sound.at, to: sound.at + soundSeconds(sound) })));

export function projectSeconds(project: IProject) {
  const placed = place(project.clips);
  return placed.length ? placed[placed.length - 1].to : 0;
}

/** From seconds in the project to seconds in the file */
export const toFile = ({ clip, from }: IPlaced, time: number) =>
  clip.start + (time - from) * clip.speed;

/** The size of the result. `quality` is the shortest side: 1080 for Full HD. */
export function outputSize(shape: IProject['shape'], quality: number) {
  const [across, down] = shape.split(':').map(Number);
  const scale = quality / Math.min(across, down);
  // Video encoders want even numbers
  const even = (size: number) => Math.round((size * scale) / 2) * 2;
  return { width: even(across), height: even(down) };
}

/* ---------- changes ---------- */

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function changeClip(project: IProject, id: string, patch: Partial<IClip>): IProject {
  return {
    ...project,
    clips: project.clips.map(clip => (clip.id === id ? tidy({ ...clip, ...patch }) : clip)),
  };
}

export function changeLayer(project: IProject, id: string, patch: Partial<ILayer>): IProject {
  const layers = project.layers.map(layer => {
    if (layer.id !== id) return layer;
    const changed = { ...layer, ...patch };
    const longest = longestOf(layer.media);
    const start = clamp(changed.start, 0, longest - SHORTEST);
    const end = clamp(changed.end, start + SHORTEST, longest);
    return { ...changed, start, end, at: Math.max(0, changed.at) };
  });
  return { ...project, layers };
}

export function changeSound(project: IProject, id: string, patch: Partial<ISound>): IProject {
  const sounds = project.sounds.map(sound => {
    if (sound.id !== id) return sound;
    const changed = { ...sound, ...patch };
    const start = clamp(changed.start, 0, sound.media.duration - SHORTEST);
    return {
      ...changed,
      start,
      end: clamp(changed.end, start + SHORTEST, sound.media.duration),
      at: Math.max(0, changed.at),
      speed: clamp(changed.speed, 0.25, 4),
      volume: clamp(changed.volume, 0, MOST_VOLUME),
    };
  });
  return { ...project, sounds };
}

function tidy(clip: IClip): IClip {
  const speed = clamp(clip.speed, 0.25, 4);
  const longest = longestOf(clip.media);
  const start = clamp(clip.start, 0, longest - SHORTEST);
  return { ...clip, speed, start, end: clamp(clip.end, start + SHORTEST, longest) };
}

/** Cuts the clip that is on at this time in two */
export function split(project: IProject, time: number, newId: string): IProject {
  const placed = place(project.clips);
  const index = placed.findIndex(({ from, to }) => time > from && time < to);
  if (index < 0) return project;
  const { clip } = placed[index];
  const at = toFile(placed[index], time);
  if (at - clip.start < SHORTEST || clip.end - at < SHORTEST) return project;
  const clips = [...project.clips];
  clips.splice(
    index,
    1,
    { ...clip, end: at, animation: { ...clip.animation, leave: 'none' } },
    {
      ...clip,
      id: newId,
      start: at,
      transition: 'none',
      animation: { ...clip.animation, enter: 'none' },
    },
  );
  return { ...project, clips };
}

/** Cuts a layer or a sound in two */
export function splitFree(project: IProject, id: string, time: number, newId: string): IProject {
  const cut = <T extends ILayer | ISound>(items: T[], change: (left: T, right: T) => T[]): T[] =>
    items.flatMap(item => {
      if (item.id !== id) return [item];
      const at = item.start + (time - item.at) * ('speed' in item ? item.speed : 1);
      if (at - item.start < SHORTEST || item.end - at < SHORTEST) return [item];
      return change({ ...item, end: at }, { ...item, id: newId, start: at, at: time });
    });
  const layers = cut(project.layers, (left, right) => [
    { ...left, animation: { ...left.animation, leave: 'none' } },
    { ...right, animation: { ...right.animation, enter: 'none' } },
  ]);
  const sounds = cut(project.sounds, (left, right) => [
    { ...left, fadeOut: 0 },
    { ...right, fadeIn: 0 },
  ]);
  return { ...project, layers, sounds };
}

/** Puts the sound of a clip or layer on a line of its own, one part for each track that is heard */
export function detachSound(project: IProject, id: string, makeId: () => string): IProject {
  const placed = place(project.clips).find(({ clip }) => clip.id === id);
  const layer = project.layers.find(item => item.id === id);
  const item = placed ?? (layer && placeLayer(layer));
  if (!item) return project;
  const { media, start, end, speed, tune, volumes } = item.clip;
  const sounds = volumes.flatMap((volume, track) => {
    if (volume <= 0) return [];
    const sound = makeSound(makeId(), media, item.from);
    return [{ ...sound, track, start, end, speed, tune, volume, link: id }];
  });
  if (!sounds.length) return project;
  const silent = placed
    ? changeClip(project, id, { volumes: volumes.map(() => 0), tune: FLAT })
    : changeLayer(project, id, { volume: 0 });
  return { ...silent, sounds: [...project.sounds, ...sounds] };
}

/** Sound that came from a clip stays with its picture when that is moved, cut or made faster */
export function followClips(before: IProject, after: IProject): IProject {
  const isSame = before.clips === after.clips && before.layers === after.layers;
  if (isSame || !after.sounds.some(({ link }) => link)) return after;
  const items = ({ clips, layers }: IProject) =>
    new Map([...place(clips), ...layers.map(placeLayer)].map(item => [item.clip.id, item]));
  const [old, now] = [items(before), items(after)];
  const sounds = after.sounds.map(sound => {
    const [a, b] = [old.get(sound.link), now.get(sound.link)];
    // What the user moved away stays away by the same time
    if (!a || !b || !before.sounds.includes(sound)) return sound;
    const isFaster = a.clip.speed !== b.clip.speed && sound.speed === a.clip.speed;
    const speed = isFaster ? b.clip.speed : sound.speed;
    const placeIn = ({ clip, from }: IPlaced) => from + (sound.start - clip.start) / clip.speed;
    const at = placeIn(b) + (sound.at - placeIn(a));
    if (Math.abs(at - sound.at) < 0.0005 && speed === sound.speed) return sound;
    return { ...sound, speed, at: Math.max(0, at) };
  });
  return { ...after, sounds };
}

export function moveClip(project: IProject, id: string, index: number): IProject {
  const clip = project.clips.find(item => item.id === id);
  if (!clip) return project;
  const clips = project.clips.filter(item => item !== clip);
  clips.splice(clamp(index, 0, clips.length), 0, clip);
  return { ...project, clips };
}

/** Takes a clip from the main line and puts it on top, at the same time */
export function liftClip(project: IProject, id: string): IProject {
  const placed = place(project.clips).find(({ clip }) => clip.id === id);
  // Something has to stay below it
  if (!placed || project.clips.length < 2) return project;
  const { clip, from } = placed;
  const { media, start, end, effects, keys, animation } = clip;
  const volume = Math.min(1, clip.volumes[0] ?? 0);
  const layer = { ...makeLayer(id, media, from), start, end, volume, effects, keys, animation };
  const rest = removeItem(project, id);
  return { ...rest, layers: [...project.layers, layer] };
}

type TOldClip = IClip & { camera?: IArea; cleanSound?: boolean };
type TOldSound = ISound & { fade?: boolean };

/** Projects from before a setting existed get its usual value */
export function completeProject(project: IProject): IProject {
  const effects = (items?: IEffect[]) => (items ?? []).map(tidyEffect).filter(Boolean);
  const clips = project.clips.map(({ camera, cleanSound, ...clip }: TOldClip) => ({
    ...makeClip(clip.id, clip.media),
    // There used to be one camera
    ...(camera && clip.fit === 'camera' ? { cameras: [camera] } : {}),
    ...clip,
    transition: isTransition(clip.transition) ? clip.transition : ('none' as const),
    tune: tidyTune(cleanSound ? TUNES.voice : clip.tune),
    effects: effects(clip.effects),
    animation: tidyAnimation(clip.animation),
  }));
  const layers = (project.layers ?? []).map(layer => ({
    ...makeLayer(layer.id, layer.media, layer.at),
    ...layer,
    effects: effects(layer.effects),
    animation: tidyAnimation(layer.animation),
  }));
  const sounds = (project.sounds ?? []).map(({ fade, ...sound }: TOldSound) => ({
    ...makeSound(sound.id, sound.media, sound.at),
    ...(fade ? { fadeIn: 1.5, fadeOut: 1.5 } : {}),
    ...sound,
    tune: tidyTune(sound.tune),
  }));
  const texts = (project.texts ?? []).map(text => ({
    ...makeText(text.id, text.text),
    ...text,
    animation: tidyAnimation(text.animation),
  }));
  return {
    ...emptyProject(project.id, project.name),
    ...project,
    clips,
    layers,
    sounds,
    texts,
  };
}

/** Takes out a clip, layer, text or sound */
export function removeItem(project: IProject, id: string): IProject {
  const others = <T extends { id: string }>(items: T[]) => items.filter(item => item.id !== id);
  return {
    ...project,
    clips: others(project.clips),
    layers: others(project.layers),
    texts: others(project.texts),
    sounds: others(project.sounds),
  };
}

/* ---------- captions ---------- */

export interface ICaption {
  /** Seconds in the project */
  start: number;
  end: number;
  words: string[];
  /** The one that is being said */
  active: number;
}

const LINE_LETTERS: Record<TCaptionStyle, number> = { words: 16, line: 34, boxed: 34 };
const LINE_PAUSE = 0.6;

/** Puts words together to lines that can be read at once */
export function lines(words: IWord[], style: TCaptionStyle): IWord[][] {
  const found: IWord[][] = [];
  words.forEach(word => {
    const line = found[found.length - 1];
    const last = line?.[line.length - 1];
    const letters = line?.reduce((sum, item) => sum + item.text.length + 1, 0) ?? 0;
    const fits =
      last &&
      letters + word.text.length <= LINE_LETTERS[style] &&
      word.start - last.end < LINE_PAUSE &&
      !/[.!?。！？]$/.test(last.text);
    if (fits) line.push(word);
    else found.push([word]);
  });
  return found;
}

/** Every caption of the project, in order. With `words` there is one for each word. */
export function captions(project: IProject): ICaption[] {
  const { captionStyle } = project;
  const found: ICaption[] = [];
  place(project.clips).forEach(placed => {
    const { clip, from, to, overlap } = placed;
    // A transition would show the captions of both clips
    const first = from + overlap;
    const time = (seconds: number) => clamp(from + (seconds - clip.start) / clip.speed, first, to);
    const heard = clip.captions.filter(word => word.end > clip.start && word.start < clip.end);
    lines(heard, captionStyle).forEach(line => {
      const words = line.map(word => word.text);
      if (captionStyle === 'words') {
        line.forEach((word, active) => {
          const next = line[active + 1];
          found.push({
            words,
            active,
            start: time(word.start),
            end: time(next ? next.start : word.end + 0.2),
          });
        });
      } else {
        found.push({
          words,
          active: -1,
          start: time(line[0].start),
          end: time(line[line.length - 1].end + 0.3),
        });
      }
    });
  });
  // The next one replaces the one before it
  return found
    .map((caption, i) => ({
      ...caption,
      end: Math.min(caption.end, found[i + 1]?.start ?? Infinity),
    }))
    .filter(caption => caption.end - caption.start > 0.02);
}
