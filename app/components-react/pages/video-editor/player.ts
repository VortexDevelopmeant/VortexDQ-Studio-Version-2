import { pathToFileURL } from 'url';
import { isWipe, TWipe } from 'services/video-editor/effects';
import { Graphics } from 'services/video-editor/gl';
import {
  BLUR,
  colors,
  DIM,
  drawing,
  layerSize,
  needsBaking,
  pieces,
  zoom,
} from 'services/video-editor/picture';
import {
  captions,
  emptyProject,
  ICaption,
  IClip,
  IMedia,
  IPlaced,
  IProject,
  place,
  placeLayer,
  projectSeconds,
  TBlend,
  toFile,
} from 'services/video-editor/project';
import { drawCaption, drawText, textOpacity } from 'services/video-editor/text';

export const fileUrl = (file: string) => pathToFileURL(file).href;

/** Opened a little before it is needed, so it starts in time */
const PRELOAD = 3;
/** Seconds a video may be off before it jumps */
const DRIFT = 0.15;
const SVG = 'http://www.w3.org/2000/svg';

interface IOpen {
  picture: HTMLVideoElement | HTMLImageElement | null;
  /** One for each audio track, when there are several */
  tracks: HTMLAudioElement[];
}

export interface IPreviewFiles {
  getAudioTracks(media: IMedia): Promise<string[]>;
  getPlayable(media: IMedia): Promise<string>;
}

/** Plays a project on a canvas. The finished video is made from the same numbers. */
export class Player {
  time = 0;
  isPlaying = false;
  onTime: (time: number) => void = () => {};
  onPlaying: (isPlaying: boolean) => void = () => {};
  onProblem: (message: string) => void = () => {};

  private project = emptyProject('', '');
  private placed: IPlaced[] = [];
  private layers: IPlaced[] = [];
  private captions: ICaption[] = [];
  private open = new Map<string, IOpen>();
  /** Small copies of files that this browser can not play */
  private playable = new Map<string, Promise<string>>();
  private frame = 0;
  private lastTick = 0;
  private context: CanvasRenderingContext2D;
  private layer = document.createElement('canvas');
  /** What the graphics card gets: a clip with its colors, or a layer */
  private source = document.createElement('canvas');
  private graphics: Graphics | null = null;
  private hasNoGraphics = false;
  private filters = document.createElementNS(SVG, 'svg');
  private isClosed = false;

  constructor(private canvas: HTMLCanvasElement, private files: IPreviewFiles) {
    this.context = getContext(canvas);
    this.filters.setAttribute('width', '0');
    this.filters.setAttribute('height', '0');
    this.filters.style.position = 'absolute';
    document.body.append(this.filters);
    this.tick = this.tick.bind(this);
    this.frame = requestAnimationFrame(this.tick);
  }

  close() {
    this.isClosed = true;
    cancelAnimationFrame(this.frame);
    [...this.open.keys()].forEach(id => this.closeClip(id));
    this.filters.remove();
    this.graphics?.close();
  }

  setProject(project: IProject, size: { width: number; height: number }) {
    this.project = project;
    this.placed = place(project.clips);
    this.layers = project.layers.map(placeLayer);
    this.captions = captions(project);
    [this.canvas, this.layer].forEach(canvas => {
      if (canvas.width !== size.width) canvas.width = size.width;
      if (canvas.height !== size.height) canvas.height = size.height;
    });
    const ids = [...project.clips, ...project.layers, ...project.sounds].map(({ id }) => id);
    [...this.open.keys()].filter(id => !ids.includes(id)).forEach(id => this.closeClip(id));
    this.updateFilters();
    if (this.time > projectSeconds(project)) this.seek(projectSeconds(project));
  }

  play() {
    if (!this.placed.length) return;
    if (this.time >= projectSeconds(this.project) - 0.05) this.seek(0);
    this.setPlaying(true);
  }

  pause() {
    this.setPlaying(false);
  }

  seek(time: number) {
    this.time = Math.max(0, Math.min(time, projectSeconds(this.project)));
    this.onTime(this.time);
  }

  private setPlaying(isPlaying: boolean) {
    this.isPlaying = isPlaying;
    this.onPlaying(isPlaying);
  }

  private tick(now: number) {
    if (this.isClosed) return;
    this.frame = requestAnimationFrame(this.tick);
    const passed = Math.min(0.1, (now - this.lastTick) / 1000);
    this.lastTick = now;
    if (this.isPlaying && !this.isWaiting()) {
      const end = projectSeconds(this.project);
      this.seek(this.time + passed);
      if (this.time >= end) this.pause();
    }
    this.syncMedia();
    this.draw();
  }

  /** The clock stands still until the video is there, or the sound would start without it */
  private isWaiting() {
    return [...this.active(), ...this.activeLayers()].some(({ clip }) => {
      const picture = this.open.get(clip.id)?.picture;
      return picture instanceof HTMLVideoElement && (picture.readyState < 2 || picture.seeking);
    });
  }

  private active() {
    const end = this.placed.length ? this.placed[this.placed.length - 1].to : 0;
    // The very end shows the last picture
    const time = Math.min(this.time, end - 0.001);
    return this.placed.filter(({ from, to }) => time >= from && time < to);
  }

  private activeLayers() {
    return this.layers.filter(({ from, to }) => this.time >= from && this.time < to);
  }

  /* ---------- files ---------- */

  private syncMedia() {
    [...this.placed, ...this.layers].forEach(item => {
      const { clip, from, to } = item;
      if (this.time < from - PRELOAD || this.time > to + 1) {
        this.closeClip(clip.id);
        return;
      }
      const { picture, tracks } = this.open.get(clip.id) ?? this.openClip(clip);
      const isOn = this.time >= from && this.time < to;
      const wanted = Math.min(toFile(item, Math.max(from, this.time)), clip.end - 0.01);
      if (picture instanceof HTMLVideoElement) {
        this.follow(picture, wanted, clip.speed, isOn);
        picture.muted = tracks.length > 0;
        picture.volume = Math.min(1, clip.volumes[0] ?? 0);
      }
      tracks.forEach((track, i) => {
        this.follow(track, wanted, clip.speed, isOn);
        track.volume = Math.min(1, clip.volumes[i] ?? 0);
      });
    });

    this.project.sounds.forEach(sound => {
      const to = sound.at + sound.end - sound.start;
      if (this.time < sound.at - PRELOAD || this.time > to + 1) {
        this.closeClip(sound.id);
        return;
      }
      let opened = this.open.get(sound.id);
      if (!opened) {
        opened = { picture: null, tracks: [new Audio(fileUrl(sound.media.path))] };
        this.open.set(sound.id, opened);
      }
      const isOn = this.time >= sound.at && this.time < to;
      const [track] = opened.tracks;
      this.follow(track, sound.start + Math.max(0, this.time - sound.at), 1, isOn);
      const fade = sound.fade ? Math.min(1.5, (to - sound.at) / 2) : 0;
      const loud = fade ? Math.min(1, (this.time - sound.at) / fade, (to - this.time) / fade) : 1;
      track.volume = Math.max(0, Math.min(1, sound.volume * loud));
    });
  }

  private follow(media: HTMLMediaElement, wanted: number, speed: number, isOn: boolean) {
    const shouldPlay = isOn && this.isPlaying;
    const allowed = shouldPlay ? DRIFT * speed : 0.02;
    const isOff = Math.abs(media.currentTime - wanted) > allowed;
    if (isOff && !media.seeking) media.currentTime = wanted;
    if (media.playbackRate !== speed) media.playbackRate = speed;
    if (shouldPlay && media.paused) media.play().catch(() => {});
    if (!shouldPlay && !media.paused) media.pause();
  }

  private openClip(clip: IClip): IOpen {
    const { media } = clip;
    const opened: IOpen = { picture: null, tracks: [] };
    this.open.set(clip.id, opened);
    if (media.kind === 'image') {
      const image = new Image();
      image.src = fileUrl(media.path);
      opened.picture = image;
      return opened;
    }

    const video = document.createElement('video');
    video.preload = 'auto';
    opened.picture = video;
    const copy = this.playable.get(media.path);
    if (copy) copy.then(file => (video.src = fileUrl(file))).catch(() => {});
    else video.src = fileUrl(media.path);
    video.onerror = () => {
      if (this.playable.has(media.path)) return;
      const made = this.files.getPlayable(media);
      this.playable.set(media.path, made);
      made
        .then(file => (video.src = fileUrl(file)))
        .catch((e: unknown) => this.onProblem((e as Error).message));
    };
    if (media.audioTracks > 1) {
      this.files
        .getAudioTracks(media)
        .then(files => {
          if (this.open.get(clip.id) !== opened) return;
          opened.tracks = files.map(file => new Audio(fileUrl(file)));
        })
        .catch((e: unknown) => this.onProblem((e as Error).message));
    }
    return opened;
  }

  private closeClip(id: string) {
    const opened = this.open.get(id);
    if (!opened) return;
    this.open.delete(id);
    const all = [opened.picture, ...opened.tracks].filter(
      (item): item is HTMLVideoElement => item instanceof HTMLMediaElement,
    );
    all.forEach(media => {
      media.onerror = null;
      media.pause();
      // Gives the decoder back
      media.removeAttribute('src');
      media.load();
    });
  }

  /* ---------- the picture ---------- */

  private updateFilters() {
    this.filters.replaceChildren(
      ...this.project.clips.flatMap(clip => {
        const rows = colors(clip);
        if (!rows) return [];
        const filter = document.createElementNS(SVG, 'filter');
        const matrix = document.createElementNS(SVG, 'feColorMatrix');
        filter.id = `video-editor-${clip.id}`;
        filter.setAttribute('color-interpolation-filters', 'sRGB');
        const values = rows.map(([r, g, b, fixed]) => `${r} ${g} ${b} 0 ${fixed}`);
        matrix.setAttribute('values', [...values, '0 0 0 1 0'].join(' '));
        filter.append(matrix);
        return [filter];
      }),
    );
  }

  private drawClip(item: IPlaced) {
    const { clip, from, to } = item;
    const { width, height } = this.layer;
    const context = getContext(this.layer);
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);
    const picture = this.open.get(clip.id)?.picture;
    if (!picture) return;
    const [w, h] = pictureSize(picture);
    if (!w || !h) return;

    context.save();
    const size = zoom(clip, Math.min(1, Math.max(0, (this.time - from) / (to - from))));
    context.translate(width / 2, height / 2);
    context.scale(size, size);
    context.translate(-width / 2, -height / 2);
    pieces(clip, width, height).forEach(({ from: part, x, y, width: pw, height: ph, blurred }) => {
      context.filter = blurred
        ? `blur(${BLUR * Math.min(width, height)}px) brightness(${DIM})`
        : 'none';
      context.drawImage(
        picture,
        ...([part.x * w, part.y * h, part.width * w, part.height * h] as const),
        ...([x, y, pw, ph] as const),
      );
    });
    context.restore();
  }

  private getGraphics() {
    if (this.graphics?.isLost) this.graphics = null;
    if (this.graphics || this.hasNoGraphics) return this.graphics;
    try {
      this.graphics = new Graphics();
    } catch (e: unknown) {
      this.stopGraphics(e);
    }
    return this.graphics;
  }

  private stopGraphics(e: unknown) {
    this.hasNoGraphics = true;
    this.graphics = null;
    this.onProblem((e as Error).message);
  }

  /** Effects, movement and wipes of the clip that was drawn. Null when there is nothing to do. */
  private finish(item: IPlaced, wipe?: { name: TWipe; part: number }) {
    if (!wipe && !needsBaking(item.clip)) return null;
    const graphics = this.getGraphics();
    if (!graphics) return null;
    const { width, height } = this.layer;
    const context = resize(this.source, width, height);
    if (colors(item.clip)) context.filter = getFilter(item.clip);
    context.drawImage(this.layer, 0, 0);
    context.filter = 'none';
    try {
      const how = drawing(item, this.time, width, height);
      graphics.draw(this.source, { ...how, wipe }, width, height);
      return graphics.canvas;
    } catch (e: unknown) {
      this.stopGraphics(e);
      return null;
    }
  }

  private drawLayer(item: IPlaced) {
    const { width, height } = this.canvas;
    const picture = this.open.get(item.clip.id)?.picture;
    const graphics = this.getGraphics();
    if (!picture || !graphics || !pictureSize(picture)[0]) return;
    const blend = this.project.layers.find(({ id }) => id === item.clip.id)?.blend ?? 'normal';
    const size = layerSize(item.clip, width, height);
    resize(this.source, size.width, size.height).drawImage(picture, 0, 0, size.width, size.height);
    try {
      graphics.draw(this.source, drawing(item, this.time, width, height, blend), width, height);
    } catch (e: unknown) {
      this.stopGraphics(e);
      return;
    }
    this.context.save();
    this.context.globalCompositeOperation = BLENDS[blend];
    this.context.drawImage(graphics.canvas, 0, 0);
    this.context.restore();
  }

  /** The color of a green or blue screen, from the edges of the picture that is shown now */
  findScreenColor(id: string): string | null {
    const picture = this.open.get(id)?.picture;
    if (!picture || !pictureSize(picture)[0]) return null;
    const [width, height] = [64, 36];
    const canvas = document.createElement('canvas');
    const context = resize(canvas, width, height);
    context.drawImage(picture, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const found: number[][] = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // A person stands in the middle, down to the bottom
        if (x > 9 && x < width - 10 && y > 5) continue;
        const [r, g, b] = data.slice((y * width + x) * 4);
        if (Math.max(g, b) - r > 25 && Math.abs(g - b) > 15) found.push([r, g, b]);
      }
    }
    if (found.length < 40) return null;
    const middle = [0, 1, 2].map(i => {
      const values = found.map(color => color[i]).sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)];
    });
    return `#${middle.map(value => value.toString(16).padStart(2, '0')).join('')}`;
  }

  private draw() {
    const { width, height } = this.canvas;
    const { context } = this;
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);

    this.active().forEach((item, i) => {
      this.drawClip(item);
      context.save();
      const next = this.active()[i + 1];
      const [mine, comes] = [i > 0 ? item : null, next ?? null];
      const both = mine ?? comes;
      const part = both ? (this.time - both.from) / both.overlap : 1;
      let left = 0;
      const wipe =
        mine && isWipe(item.clip.transition) ? { part, name: item.clip.transition } : undefined;
      const finished = this.finish(item, wipe);
      if (!finished && colors(item.clip)) context.filter = getFilter(item.clip);
      switch (both?.clip.transition) {
        case 'fade':
          if (mine) context.globalAlpha = part;
          break;
        case 'fadeblack':
          context.globalAlpha = Math.max(0, mine ? part * 2 - 1 : 1 - part * 2);
          break;
        case 'slideleft':
          left = mine ? width * (1 - part) : -width * part;
          break;
        case 'wipeleft':
          if (mine) {
            context.beginPath();
            context.rect(width * (1 - part), 0, width, height);
            context.clip();
          }
          break;
      }
      context.drawImage(finished ?? this.layer, left, 0);
      context.restore();
    });
    this.activeLayers().forEach(item => this.drawLayer(item));

    this.project.texts.forEach(text => {
      const opacity = textOpacity(text, this.time);
      if (opacity <= 0) return;
      context.save();
      context.globalAlpha = opacity;
      drawText(context, text, width, height);
      context.restore();
    });
    const caption = this.captions.find(({ start, end }) => this.time >= start && this.time < end);
    if (caption) drawCaption(context, caption, this.project, width, height);
  }
}

const BLENDS: Record<TBlend, GlobalCompositeOperation> = {
  normal: 'source-over',
  screen: 'screen',
  add: 'lighter',
  multiply: 'multiply',
};

const getFilter = ({ id }: IClip) => `url(#video-editor-${id})`;

function getContext(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('There is nothing to draw on');
  return context;
}

/** An empty canvas of this size */
function resize(canvas: HTMLCanvasElement, width: number, height: number) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = getContext(canvas);
  context.clearRect(0, 0, width, height);
  return context;
}

/** Zero while there is nothing to draw yet */
function pictureSize(picture: HTMLVideoElement | HTMLImageElement) {
  if (picture instanceof HTMLVideoElement) {
    return picture.readyState < 2 ? [0, 0] : [picture.videoWidth, picture.videoHeight];
  }
  return [picture.naturalWidth, picture.naturalHeight];
}
