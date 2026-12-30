import cx from 'classnames';
import { Services } from 'components-react/service-provider';
import path from 'path';
import React, { PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { $t } from 'services/i18n';
import {
  changeClip,
  changeLayer,
  clipSeconds,
  IClip,
  ILayer,
  IMedia,
  IPlaced,
  IProject,
  ISound,
  IText,
  layerRows,
  moveClip,
  place,
  projectSeconds,
} from 'services/video-editor/project';
import { fileUrl } from './player';
import { useEditor } from './useEditor';
import styles from './VideoEditor.m.less';

const THUMBNAIL_WIDTH = 86;
const ROW_HEIGHT = 30;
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
  const seconds = projectSeconds(project);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const width = Math.max(seconds + 5, 30) * scale;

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
    <div className={styles.timeline} ref={scroller}>
      <div className={styles.lanes} style={{ width }} ref={content}>
        <div className={styles.ruler} onPointerDown={scrub}>
          {marks.map(mark => (
            <span key={mark} style={{ left: mark * scale }}>
              {timeText(mark).slice(0, -2)}
            </span>
          ))}
        </div>
        <div className={styles.lane} onPointerDown={scrub}>
          {project.texts.map(text => (
            <TextBlock key={text.id} text={text} scale={scale} isSelected={text.id === selected} />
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
        <div className={styles.lane} onPointerDown={scrub}>
          {project.sounds.map(sound => (
            <SoundBlock
              key={sound.id}
              sound={sound}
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
  return media.kind === 'image' ? [media.path] : files;
}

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
      title={path.basename(clip.media.path)}
      data-name="editor-clip"
    >
      <Thumbnails clip={clip} files={files} width={width} />
      <span className={styles.blockName}>
        {path.basename(clip.media.path)}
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
  top?: number;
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
        ...(p.top === undefined ? {} : { top: p.top, bottom: 'auto', height: ROW_HEIGHT - 4 }),
      }}
      onPointerDown={e => start(e, 'move')}
      title={p.name}
    >
      <span className={styles.blockName}>{p.name}</span>
      <div className={styles.edge} onPointerDown={e => start(e, 'start')} />
      <div className={cx(styles.edge, styles.right)} onPointerDown={e => start(e, 'end')} />
    </div>
  );
}

function TextBlock(p: { text: IText; scale: number; isSelected: boolean }) {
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
        const isImage = media.kind === 'image';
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

function SoundBlock(p: { sound: ISound; scale: number; isSelected: boolean }) {
  const { sound } = p;
  return (
    <FreeBlock
      {...p}
      id={sound.id}
      name={path.basename(sound.media.path)}
      from={sound.at}
      to={sound.at + sound.end - sound.start}
      className={styles.sound}
      onChange={(project, side, seconds) => {
        const { at, start, end, media } = sound;
        const by = Math.min(end - start - 0.2, Math.max(-start, -at, seconds));
        const patch = {
          move: { at: Math.max(0, at + seconds) },
          start: { at: at + by, start: start + by },
          end: { end: Math.min(media.duration, Math.max(start + 0.2, end + seconds)) },
        }[side];
        const sounds = project.sounds.map(item =>
          item.id === sound.id ? { ...item, ...patch } : item,
        );
        return { ...project, sounds };
      }}
    />
  );
}
