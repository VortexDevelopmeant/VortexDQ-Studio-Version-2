import cx from 'classnames';
import { Services } from 'components-react/service-provider';
import path from 'path';
import React, { PointerEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { $t } from 'services/i18n';
import type { IWave } from 'services/video-editor';
import {
  changeClip,
  changeLayer,
  changeSound,
  clipSeconds,
  IClip,
  ILayer,
  IMedia,
  IPlaced,
  IProject,
  ISound,
  isEndless,
  IText,
  layerRows,
  moveClip,
  place,
  projectSeconds,
  rowsOf,
  soundRows,
  soundSeconds,
} from 'services/video-editor/project';
import { MOST_KEY, setVolumeKey, volumeAt } from 'services/video-editor/sound';
import { DRAGGED, readDragged } from './Media';
import { fileUrl } from './player';
import { useEditor } from './useEditor';
import styles from './VideoEditor.m.less';

const THUMBNAIL_WIDTH = 86;
const ROW_HEIGHT = 30;
const SOUND_HEIGHT = 44;
/** Pixels that count as a click and not as moving */
const CLICK = 4;

/** Follows the mouse until the button is let go */
function drag(e: PointerEvent, onMove: (pixels: number) => void, onEnd: (pixels: number) => void) {
  e.stopPropagation();
  if (e.button !== 0) return;
  const { clientX } = e;
  const move = (event: globalThis.PointerEvent) => onMove(event.clientX - clientX);
  const end = (event: globalThis.PointerEvent) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    onEnd(event.clientX - clientX);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

export function timeText(seconds: number) {
  const whole = Math.floor(seconds);
  const two = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(whole / 3600);
  const rest = `${two(Math.floor(whole / 60) % 60)}:${two(whole % 60)}`;
  return `${hours ? `${hours}:` : ''}${rest}.${Math.floor((seconds % 1) * 10)}`;
}

export default function Timeline(p: { scale: number }) {
  const { scale } = p;
  const editor = useEditor();
  const { project, selected } = editor;
  const placed = useMemo(() => place(project.clips), [project.clips]);
  const rows = useMemo(() => layerRows(project.layers), [project.layers]);
  const heard = useMemo(() => soundRows(project.sounds), [project.sounds]);
  const written = useMemo(
    () => rowsOf(project.texts.map(({ start, end }) => ({ from: start, to: end }))),
    [project.texts],
  );
  const seconds = projectSeconds(project);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const lastSound = Math.max(0, ...project.sounds.map(sound => sound.at + soundSeconds(sound)));
  const width = Math.max(seconds + 5, lastSound + 5, 30) * scale;

  // Something new can be on a line that is not seen now, like sound that was just taken off a clip
  useEffect(() => {
    const view = scroller.current?.getBoundingClientRect();
    const block = content.current?.querySelector(`.${styles.selected}`)?.getBoundingClientRect();
    if (!view || !block || !scroller.current) return;
    if (block.bottom > view.bottom) scroller.current.scrollTop += block.bottom - view.bottom + 16;
    // The ruler covers the first line
    if (block.top < view.top + 28) scroller.current.scrollTop -= view.top + 28 - block.top;
  }, [selected]);

  useEffect(() => {
    const show = (time: number) => {
      if (!playhead.current || !scroller.current) return;
      const x = time * scale;
      playhead.current.style.transform = `translateX(${x}px)`;
      const { scrollLeft, clientWidth } = scroller.current;
      if (editor.isPlaying && (x < scrollLeft || x > scrollLeft + clientWidth - 40)) {
        scroller.current.scrollLeft = x - 40;
      }
    };
    if (editor.player) editor.player.onTime = show;
    show(editor.time);
  }, [scale, editor]);

  function scrub(e: PointerEvent) {
    const left = content.current?.getBoundingClientRect().left ?? 0;
    const at = (x: number) => editor.player?.seek((x - left) / scale);
    const { clientX } = e;
    editor.player?.pause();
    at(clientX);
    drag(
      e,
      pixels => at(clientX + pixels),
      () => {},
    );
  }

  // Marks that are not on top of each other
  const step = [1, 2, 5, 10, 30, 60, 300, 600].find(value => value * scale > 70) ?? 1800;
  const marks = Array.from({ length: Math.ceil(width / scale / step) }, (_, i) => i * step);

  return (
    <div
      className={styles.timeline}
      ref={scroller}
      onDragOver={e => {
        if (e.dataTransfer.types.includes(DRAGGED)) e.preventDefault();
      }}
      onDrop={e => {
        const item = readDragged(e);
        if (!item) return;
        e.preventDefault();
        e.stopPropagation();
        const left = content.current?.getBoundingClientRect().left ?? 0;
        editor
          .place(item, (e.clientX - left) / scale)
          .catch((error: unknown) => editor.setProblem((error as Error).message));
      }}
    >
      <div className={styles.lanes} style={{ width }} ref={content}>
        <div className={styles.ruler} onPointerDown={scrub}>
          {marks.map(mark => (
            <span key={mark} style={{ left: mark * scale }}>
              {timeText(mark).slice(0, -2)}
            </span>
          ))}
        </div>
        <div
          className={styles.lane}
          style={{ height: Math.max(1, ...written.map(row => row + 1)) * ROW_HEIGHT }}
          onPointerDown={scrub}
        >
          {project.texts.map((text, i) => (
            <TextBlock
              key={text.id}
              text={text}
              top={written[i] * ROW_HEIGHT}
              scale={scale}
              isSelected={text.id === selected}
            />
          ))}
        </div>
        {!!rows.length && (
          <div
            className={styles.lane}
            style={{ height: (Math.max(...rows) + 1) * ROW_HEIGHT }}
            onPointerDown={scrub}
          >
            {project.layers.map((layer, i) => (
              <LayerBlock
                key={layer.id}
                layer={layer}
                // Higher is on top, like in the picture
                top={(Math.max(...rows) - rows[i]) * ROW_HEIGHT}
                scale={scale}
                isSelected={layer.id === selected}
              />
            ))}
          </div>
        )}
        <div className={cx(styles.lane, styles.clips)} onPointerDown={scrub}>
          {placed.map(item => (
            <ClipBlock
              key={item.clip.id}
              item={item}
              placed={placed}
              scale={scale}
              isSelected={item.clip.id === selected}
            />
          ))}
        </div>
        <div
          className={styles.lane}
          style={{ height: Math.max(1, ...heard.map(row => row + 1)) * SOUND_HEIGHT }}
          onPointerDown={scrub}
        >
          {project.sounds.map((sound, i) => (
            <SoundBlock
              key={sound.id}
              sound={sound}
              top={heard[i] * SOUND_HEIGHT}
              scale={scale}
              isSelected={sound.id === selected}
            />
          ))}
        </div>
        <div className={styles.playhead} ref={playhead} />
      </div>
    </div>
  );
}

const thumbnails = new Map<string, Promise<string[]>>();

function useThumbnails(media: IMedia) {
  const [files, setFiles] = useState<string[]>([]);
  useEffect(() => {
    let mounted = true;
    if (!thumbnails.has(media.path)) {
      const made = Services.VideoEditorService.actions.return.getThumbnails(media);
      thumbnails.set(media.path, made);
      made.catch(() => thumbnails.delete(media.path));
    }
    thumbnails
      .get(media.path)
      ?.then(found => mounted && setFiles(found))
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [media.path]);
  // Moving pictures show themselves
  return isEndless(media) ? [media.path].filter(Boolean) : files;
}

const nameOf = ({ credits, media }: IClip) =>
  credits ? $t('End titles') : path.basename(media.path);

function ClipBlock(p: { item: IPlaced; placed: IPlaced[]; scale: number; isSelected: boolean }) {
  const { item, placed, scale, isSelected } = p;
  const { clip, from, overlap } = item;
  const editor = useEditor();
  const [moved, setMoved] = useState(0);
  const files = useThumbnails(clip.media);
  const width = clipSeconds(clip) * scale;

  function trim(e: PointerEvent, side: 'start' | 'end') {
    editor.select(clip.id);
    editor.player?.pause();
    drag(
      e,
      pixels => {
        const value = clip[side] + (pixels / scale) * clip.speed;
        const limited =
          side === 'start'
            ? Math.max(0, Math.min(value, clip.end - 0.1))
            : Math.max(value, clip.start + 0.1);
        editor.change(project => changeClip(project, clip.id, { [side]: limited }), 'trim');
      },
      () => editor.endChange(),
    );
  }

  function move(e: PointerEvent) {
    editor.select(clip.id);
    drag(e, setMoved, pixels => {
      setMoved(0);
      if (Math.abs(pixels) < CLICK) return;
      // Goes in front of the first one whose middle is behind it
      const middle = from + clipSeconds(clip) / 2 + pixels / scale;
      const others = placed.filter(other => other.clip.id !== clip.id);
      const index = others.filter(other => (other.from + other.to) / 2 < middle).length;
      if (index !== placed.indexOf(item)) {
        editor.change(project => moveClip(project, clip.id, index));
      }
    });
  }

  return (
    <div
      className={cx(styles.block, styles.clip, {
        [styles.selected]: isSelected,
        [styles.moving]: moved,
      })}
      style={{ width, left: from * scale, transform: moved ? `translateX(${moved}px)` : undefined }}
      onPointerDown={move}
      title={nameOf(clip)}
      data-name="editor-clip"
    >
      <Thumbnails clip={clip} files={files} width={width} />
      <span className={styles.blockName}>
        {nameOf(clip)}
        {clip.speed !== 1 && ` (${clip.speed}x)`}
        {!!clip.captions.length && <i className="fas fa-closed-captioning" />}
      </span>
      {overlap > 0 && <div className={styles.overlap} style={{ width: overlap * scale }} />}
      <div className={styles.edge} onPointerDown={e => trim(e, 'start')} />
      <div className={cx(styles.edge, styles.right)} onPointerDown={e => trim(e, 'end')} />
    </div>
  );
}

function Thumbnails(p: { clip: IClip; files: string[]; width: number }) {
  const { clip, files, width } = p;
  if (!files.length) return <></>;
  // Zoomed in on hours of video this would be thousands of pictures
  const count = Math.min(60, Math.ceil(width / THUMBNAIL_WIDTH));
  return (
    <div className={styles.thumbnails}>
      {Array.from({ length: count }, (_, i) => {
        const time = clip.start + ((clip.end - clip.start) * (i + 0.5)) / count;
        const index = Math.floor((time / (clip.media.duration || 1)) * files.length);
        const file = files[Math.min(files.length - 1, index)];
        return <img key={i} src={fileUrl(file)} alt="" draggable={false} />;
      })}
    </div>
  );
}

/** What stands somewhere on the timeline by itself */
function FreeBlock(p: {
  id: string;
  name: string;
  from: number;
  to: number;
  scale: number;
  isSelected: boolean;
  className: string;
  top: number;
  height?: number;
  children?: ReactNode;
  onChange: (project: IProject, side: 'move' | 'start' | 'end', seconds: number) => IProject;
}) {
  const { id, from, to, scale, onChange } = p;
  const editor = useEditor();

  function start(e: PointerEvent, side: 'move' | 'start' | 'end') {
    editor.select(id);
    // Always from how it was at the start of the movement, so nothing adds up
    const { project } = editor;
    drag(
      e,
      pixels => {
        if (Math.abs(pixels) < CLICK) return;
        editor.change(() => onChange(project, side, pixels / scale), 'drag');
      },
      () => editor.endChange(),
    );
  }

  return (
    <div
      className={cx(styles.block, p.className, { [styles.selected]: p.isSelected })}
      style={{
        left: from * scale,
        width: Math.max(8, (to - from) * scale),
        top: p.top,
        bottom: 'auto',
        height: (p.height ?? ROW_HEIGHT) - 4,
      }}
      onPointerDown={e => start(e, 'move')}
      title={p.name}
    >
      {p.children}
      <span className={styles.blockName}>{p.name}</span>
      <div className={styles.edge} onPointerDown={e => start(e, 'start')} />
      <div className={cx(styles.edge, styles.right)} onPointerDown={e => start(e, 'end')} />
    </div>
  );
}

function TextBlock(p: { text: IText; top: number; scale: number; isSelected: boolean }) {
  const { text } = p;
  return (
    <FreeBlock
      {...p}
      id={text.id}
      name={text.text || $t('Text')}
      from={text.start}
      to={text.end}
      className={styles.text}
      onChange={(project, side, seconds) => {
        const { start, end } = text;
        const by = Math.max(-start, seconds);
        const patch = {
          move: { start: start + by, end: end + by },
          start: { start: Math.min(end - 0.2, start + by) },
          end: { end: Math.max(start + 0.2, end + seconds) },
        }[side];
        const texts = project.texts.map(item =>
          item.id === text.id ? { ...item, ...patch } : item,
        );
        return { ...project, texts };
      }}
    />
  );
}

function LayerBlock(p: { layer: ILayer; top: number; scale: number; isSelected: boolean }) {
  const { layer } = p;
  return (
    <FreeBlock
      {...p}
      id={layer.id}
      name={path.basename(layer.media.path)}
      from={layer.at}
      to={layer.at + layer.end - layer.start}
      className={styles.layer}
      onChange={(project, side, seconds) => {
        const { at, start, end, media } = layer;
        // A picture has no beginning that it could go before
        const isImage = isEndless(media);
        const by = Math.min(end - start - 0.2, Math.max(isImage ? -at : -start, -at, seconds));
        const patch = {
          move: { at: at + seconds },
          start: isImage ? { at: at + by, end: end - by } : { at: at + by, start: start + by },
          end: { end: Math.max(start + 0.2, end + seconds) },
        }[side];
        return changeLayer(project, layer.id, patch);
      }}
    />
  );
}

const waves = new Map<string, Promise<IWave>>();

function useWave({ media, track }: ISound) {
  const [wave, setWave] = useState<IWave | null>(null);
  const key = `${track} ${media.path}`;
  useEffect(() => {
    let mounted = true;
    if (!waves.has(key)) {
      const made = Services.VideoEditorService.actions.return.getWave(media, track);
      waves.set(key, made);
      made.catch(() => waves.delete(key));
    }
    waves
      .get(key)
      ?.then(found => mounted && setWave(found))
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [key]);
  return wave;
}

/** The biggest picture of a sound, longer ones are stretched */
const WAVE_WIDTH = 4000;

/** What is heard, with the line of its volume. The points on the line can be moved. */
function Wave(p: { sound: ISound; width: number; isSelected: boolean }) {
  const { sound, width, isSelected } = p;
  const { start, end, volume, volumeKeys } = sound;
  const editor = useEditor();
  const wave = useWave(sound);
  const canvas = useRef<HTMLCanvasElement>(null);
  const height = SOUND_HEIGHT - 8;

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!canvas.current || !context || !wave) return;
    const pixels = Math.max(1, Math.min(WAVE_WIDTH, Math.round(width)));
    canvas.current.width = pixels;
    canvas.current.height = height;
    context.fillStyle = 'rgba(255, 255, 255, 0.55)';
    for (let x = 0; x < pixels; x++) {
      const time = (part: number) => start + ((end - start) * part) / pixels;
      const first = Math.floor(time(x) * wave.rate);
      const last = Math.max(first + 1, Math.floor(time(x + 1) * wave.rate));
      const level = Math.max(0, ...wave.levels.slice(first, last)) / 255;
      const size = Math.min(1, level * volume * volumeAt(volumeKeys, time(x))) * height;
      context.fillRect(x, (height - size) / 2, 1, Math.max(1, size));
    }
  }, [wave, width, start, end, volume, volumeKeys]);

  const x = (time: number) => ((time - start) / (end - start)) * width;
  const y = (value: number) => height * (1 - value / MOST_KEY);
  const inside = volumeKeys.filter(({ time }) => time >= start && time <= end);
  const line = [
    { time: start, value: volumeAt(volumeKeys, start) },
    ...inside,
    { time: end, value: volumeAt(volumeKeys, end) },
  ];

  function move(e: PointerEvent, key: { time: number; value: number }) {
    e.stopPropagation();
    const { clientX, clientY } = e;
    const others = volumeKeys.filter(other => other !== key);
    const onMove = (event: globalThis.PointerEvent) => {
      const time = key.time + ((event.clientX - clientX) / width) * (end - start);
      const value = key.value - ((event.clientY - clientY) / height) * MOST_KEY;
      const keys = setVolumeKey(others, Math.min(end, Math.max(start, time)), value);
      editor.change(
        project => changeSound(project, sound.id, { volumeKeys: keys }),
        'volume point',
      );
    };
    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      editor.endChange();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
  }

  function add(e: React.MouseEvent<SVGSVGElement>) {
    const { left } = e.currentTarget.getBoundingClientRect();
    const time = start + ((e.clientX - left) / width) * (end - start);
    const keys = setVolumeKey(volumeKeys, time, volumeAt(volumeKeys, time));
    editor.change(project => changeSound(project, sound.id, { volumeKeys: keys }));
  }

  return (
    <>
      <canvas ref={canvas} className={styles.wave} />
      <svg className={styles.wave} width={width} height={height} onDoubleClick={add}>
        <polyline points={line.map(({ time, value }) => `${x(time)},${y(value)}`).join(' ')} />
        {isSelected &&
          inside
            // Hundreds of points would be in the way of each other
            .filter((_, i) => inside.length < 200 || i % Math.ceil(inside.length / 200) === 0)
            .map(key => (
              <circle
                key={key.time}
                cx={x(key.time)}
                cy={y(key.value)}
                r={5}
                onPointerDown={e => move(e, key)}
              />
            ))}
      </svg>
    </>
  );
}

function SoundBlock(p: { sound: ISound; top: number; scale: number; isSelected: boolean }) {
  const { sound } = p;
  return (
    <FreeBlock
      {...p}
      id={sound.id}
      name={path.basename(sound.media.path)}
      from={sound.at}
      to={sound.at + soundSeconds(sound)}
      height={SOUND_HEIGHT}
      className={styles.sound}
      onChange={(project, side, seconds) => {
        const { at, start, end, media, speed } = sound;
        const by = Math.min((end - start) / speed - 0.2, Math.max(-start / speed, -at, seconds));
        const patch = {
          move: { at: at + seconds },
          start: { at: at + by, start: start + by * speed },
          end: { end: Math.min(media.duration, Math.max(start + 0.2, end + seconds * speed)) },
        }[side];
        return changeSound(project, sound.id, patch);
      }}
    >
      <Wave
        sound={sound}
        width={Math.max(8, soundSeconds(sound) * p.scale)}
        isSelected={p.isSelected}
      />
    </FreeBlock>
  );
}
