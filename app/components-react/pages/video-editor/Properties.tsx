import { Button, Input, message, Select, Slider, Switch } from 'antd';
import { Services } from 'components-react/service-provider';
import React, { PointerEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { $t } from 'services/i18n';
import { IMoment } from 'services/video-editor/moments';
import {
  changeClip,
  changeLayer,
  IArea,
  IClip,
  ILayer,
  IMedia,
  IProject,
  ISound,
  IText,
  liftClip,
  place,
  placeLayer,
  TBlend,
  TCaptionStyle,
  TFit,
  TLook,
  TMotion,
  TTransition,
} from 'services/video-editor/project';
import { cutOut } from 'services/video-editor/tools';
import uuid from 'uuid/v4';
import { EffectSettings, MoveSettings, wipeOptions } from './Effects';
import { fileUrl } from './player';
import { useEditor } from './useEditor';
import styles from './VideoEditor.m.less';

export function Row(p: { label: string; children: ReactNode }) {
  return (
    <label className={styles.row}>
      <span>{p.label}</span>
      {p.children}
    </label>
  );
}

export function Range(p: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  text?: (value: number) => string;
  onChange: (value: number) => void;
}) {
  const editor = useEditor();
  const text = p.text ?? ((value: number) => `${Math.round(value * 100)}%`);
  return (
    <Row label={`${p.label}: ${text(p.value)}`}>
      <Slider
        value={p.value}
        min={p.min}
        max={p.max}
        step={p.step ?? 0.01}
        tooltipVisible={false}
        onChange={(value: number) => p.onChange(value)}
        onAfterChange={() => editor.endChange()}
      />
    </Row>
  );
}

export const fits = (): { value: TFit; label: string }[] => [
  { value: 'fit', label: $t('Whole picture') },
  { value: 'blur', label: $t('Whole picture, blurred behind') },
  { value: 'fill', label: $t('Fill the screen') },
  { value: 'camera', label: $t('Camera above the game') },
];

export default function Properties(p: { onCaptions: () => void }) {
  const editor = useEditor();
  const { project, selected } = editor;
  const clip = project.clips.find(({ id }) => id === selected);
  const text = project.texts.find(({ id }) => id === selected);
  const layer = project.layers.find(({ id }) => id === selected);
  const sound = project.sounds.find(({ id }) => id === selected);

  if (clip) {
    return <ClipProperties clip={clip} isFirst={clip === project.clips[0]} {...p} />;
  }
  if (layer) return <LayerProperties layer={layer} />;
  if (text) return <TextProperties text={text} />;
  if (sound) return <SoundProperties sound={sound} />;
  return <ProjectProperties project={project} />;
}

function ClipProperties(p: { clip: IClip; isFirst: boolean; onCaptions: () => void }) {
  const { clip } = p;
  const { media } = clip;
  const editor = useEditor();

  function update(patch: Partial<IClip>, name = '') {
    editor.change(project => changeClip(project, clip.id, patch), name && `${clip.id} ${name}`);
  }

  return (
    <>
      <h3>{$t('Picture')}</h3>
      <Row label={$t('Size')}>
        <Select value={clip.fit} options={fits()} onChange={(fit: TFit) => update({ fit })} />
      </Row>
      {['fill', 'camera'].includes(clip.fit) && (
        <Range
          label={$t('Position')}
          value={clip.focus}
          min={0}
          max={1}
          onChange={focus => update({ focus }, 'focus')}
        />
      )}
      {clip.fit === 'camera' && (
        <AreaPicker media={media} value={clip.camera} onChange={camera => update({ camera })} />
      )}
      <Row label={$t('Look')}>
        <Select
          value={clip.look}
          onChange={(look: TLook) => update({ look })}
          options={[
            { value: 'none', label: $t('Normal') },
            { value: 'vivid', label: $t('Vivid') },
            { value: 'warm', label: $t('Warm') },
            { value: 'cold', label: $t('Cold') },
            { value: 'gray', label: $t('Black and white') },
            { value: 'faded', label: $t('Faded') },
          ]}
        />
      </Row>
      <Range
        label={$t('Brightness')}
        value={clip.brightness}
        min={0.4}
        max={1.8}
        onChange={brightness => update({ brightness }, 'brightness')}
      />
      <Range
        label={$t('Contrast')}
        value={clip.contrast}
        min={0.5}
        max={1.6}
        onChange={contrast => update({ contrast }, 'contrast')}
      />
      <Range
        label={$t('Color')}
        value={clip.saturation}
        min={0}
        max={2}
        onChange={saturation => update({ saturation }, 'saturation')}
      />

      <EffectSettings
        item={clip}
        onChange={(effects, name) => update({ effects }, name && `effects ${name}`)}
      />

      <h3>{$t('Motion')}</h3>
      <Row label={$t('Zoom')}>
        <Select
          value={clip.motion}
          onChange={(motion: TMotion) => update({ motion })}
          options={[
            { value: 'none', label: $t('None') },
            { value: 'zoom-in', label: $t('Slowly closer') },
            { value: 'zoom-out', label: $t('Slowly away') },
          ]}
        />
      </Row>
      <MoveSettings
        item={clip}
        placed={place(editor.project.clips).find(other => other.clip === clip)}
        onChange={(keys, name) => update({ keys }, name && `keys ${name}`)}
      />
      {media.kind === 'video' && (
        <Row label={$t('Stop the shaking')}>
          <Switch checked={clip.stabilize} onChange={stabilize => update({ stabilize })} />
        </Row>
      )}
      {clip.stabilize && <p>{$t('You see this in the finished video, not here.')}</p>}
      {media.kind === 'video' && (
        <Row label={$t('Speed')}>
          <Select
            value={clip.speed}
            onChange={(speed: number) => update({ speed })}
            options={[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(value => ({
              value,
              label: `${value}x`,
            }))}
          />
        </Row>
      )}
      {!p.isFirst && (
        <>
          <Row label={$t('Comes in with')}>
            <Select
              value={clip.transition}
              onChange={(transition: TTransition) => update({ transition })}
              options={[
                { value: 'none', label: $t('Cut') },
                { value: 'fade', label: $t('Dissolve') },
                { value: 'fadeblack', label: $t('Through black') },
                { value: 'slideleft', label: $t('Slide') },
                { value: 'wipeleft', label: $t('Wipe') },
                ...wipeOptions(),
              ]}
            />
          </Row>
          {clip.transition !== 'none' && (
            <Range
              label={$t('Transition')}
              value={clip.transitionSeconds}
              min={0.1}
              max={2}
              step={0.1}
              text={value => `${value.toFixed(1)} s`}
              onChange={transitionSeconds => update({ transitionSeconds }, 'transition')}
            />
          )}
        </>
      )}

      {!!media.audioTracks && (
        <>
          <h3>{$t('Sound')}</h3>
          {clip.volumes.map((volume, i) => (
            <Range
              key={i}
              label={
                media.audioTracks > 1 ? $t('Track %{number}', { number: i + 1 }) : $t('Volume')
              }
              value={volume}
              min={0}
              max={2}
              onChange={value =>
                update({ volumes: clip.volumes.map((old, k) => (k === i ? value : old)) }, `v${i}`)
              }
            />
          ))}
          {clip.volumes.some(volume => volume > 1) && (
            <p>{$t('Above 100% you only hear the difference in the finished video.')}</p>
          )}
          <Row label={$t('Clear voices, less noise')}>
            <Switch checked={clip.cleanSound} onChange={cleanSound => update({ cleanSound })} />
          </Row>
          {clip.cleanSound && <p>{$t('You hear this in the finished video, not here.')}</p>}
          <h3>{$t('Captions')}</h3>
          <Button onClick={p.onCaptions}>
            {clip.captions.length ? $t('Write captions again') : $t('Write captions')}
          </Button>
          {!!clip.captions.length && <CaptionWords clip={clip} />}
        </>
      )}

      <h3>{$t('Tools')}</h3>
      {media.kind === 'video' && (
        <Work
          label={$t('Cut at every new scene')}
          action={async () => $t('%{count} cuts made', { count: await editor.cutScenes(clip.id) })}
        />
      )}
      {!!media.audioTracks && (
        <Work
          label={$t('Take out silence')}
          action={async () =>
            $t('%{count} silent parts taken out', { count: await editor.cutSilences(clip.id) })
          }
        />
      )}
      {editor.project.clips.length > 1 && clip.speed === 1 && (
        <Button onClick={() => editor.change(project => liftClip(project, clip.id))}>
          {$t('Put on top of the video')}
        </Button>
      )}
    </>
  );
}

/** A button for something that takes a while, and says how it went */
function Work(p: { label: string; action: () => Promise<string> }) {
  const [isBusy, setIsBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);

  async function start() {
    setIsBusy(true);
    try {
      message.success(await p.action());
    } catch (e: unknown) {
      message.error((e as Error).message);
    }
    if (mounted.current) setIsBusy(false);
  }

  return (
    <Button loading={isBusy} onClick={start}>
      {p.label}
    </Button>
  );
}

function LayerProperties(p: { layer: ILayer }) {
  const { layer } = p;
  const editor = useEditor();

  function update(patch: Partial<ILayer>, name = '') {
    editor.change(project => changeLayer(project, layer.id, patch), name && `${layer.id} ${name}`);
  }

  return (
    <>
      <h3>{$t('Picture on top')}</h3>
      <MoveSettings
        item={layer}
        placed={placeLayer(layer)}
        isOpen
        onChange={(keys, name) => update({ keys }, name && `keys ${name}`)}
      />
      <Row label={$t('Mix with what is below')}>
        <Select
          value={layer.blend}
          onChange={(blend: TBlend) => update({ blend })}
          options={[
            { value: 'normal', label: $t('Normal') },
            { value: 'screen', label: $t('Lighter (for fire, light, smoke)') },
            { value: 'add', label: $t('Much lighter') },
            { value: 'multiply', label: $t('Darker') },
          ]}
        />
      </Row>
      <EffectSettings
        item={layer}
        onChange={(effects, name) => update({ effects }, name && `effects ${name}`)}
      />
      {!!layer.media.audioTracks && (
        <>
          <h3>{$t('Sound')}</h3>
          <Range
            label={$t('Volume')}
            value={layer.volume}
            min={0}
            max={1}
            onChange={volume => update({ volume }, 'volume')}
          />
          <SyncButton id={layer.id} />
        </>
      )}
    </>
  );
}

function SyncButton(p: { id: string }) {
  const editor = useEditor();
  return (
    <Work
      label={$t('Match with the sound of the video')}
      action={async () => {
        await editor.sync(p.id);
        return $t('Now at the same moment');
      }}
    />
  );
}

/** The words can be corrected, one line for each sentence */
function CaptionWords(p: { clip: IClip }) {
  const { clip } = p;
  const editor = useEditor();
  const [open, setOpen] = useState<'' | 'correct' | 'cut'>('');
  const [chosen, setChosen] = useState<number[]>([]);
  const inside = clip.captions
    .map((word, index) => ({ word, index }))
    .filter(({ word }) => word.end > clip.start && word.start < clip.end);

  function cut() {
    const { captions } = clip;
    const cuts: IMoment[] = chosen.map(index => {
      const { start, end } = captions[index];
      const next = captions[index + 1];
      // The pause after a word goes with it, but not a long one
      return { start, end: next && next.start - end < 0.5 ? Math.max(end, next.start) : end };
    });
    editor.change(project => cutOut(project, clip.id, cuts, uuid));
    setChosen([]);
  }

  function set(captions: IClip['captions'], name = '') {
    editor.change(project => changeClip(project, clip.id, { captions }), name);
  }

  return (
    <>
      <Button onClick={() => setOpen(open === 'correct' ? '' : 'correct')}>
        {$t('Correct words')}
      </Button>
      <Button onClick={() => setOpen(open === 'cut' ? '' : 'cut')}>{$t('Cut by text')}</Button>
      <Button onClick={() => set([])}>{$t('Remove captions')}</Button>
      {open === 'cut' && (
        <>
          <p>{$t('Click the words that should go. The video is cut with them.')}</p>
          <div className={styles.words}>
            {inside.slice(0, 1000).map(({ word, index }) => (
              <button
                key={index}
                className={chosen.includes(index) ? styles.cutWord : undefined}
                onClick={() =>
                  setChosen(
                    chosen.includes(index)
                      ? chosen.filter(other => other !== index)
                      : [...chosen, index],
                  )
                }
              >
                {word.text}
              </button>
            ))}
          </div>
          <Button type="primary" disabled={!chosen.length} onClick={cut}>
            {$t('Cut out %{count} words', { count: chosen.length })}
          </Button>
        </>
      )}
      {open === 'correct' && (
        <div className={styles.words}>
          {inside.slice(0, 400).map(({ word, index }) => (
            <input
              key={index}
              value={word.text}
              size={Math.max(2, word.text.length)}
              aria-label={$t('Word')}
              onChange={e => {
                const text = e.target.value;
                set(
                  clip.captions.map((old, i) => (i === index ? { ...old, text } : old)),
                  `${clip.id} word ${index}`,
                );
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}

function TextProperties(p: { text: IText }) {
  const { text } = p;
  const editor = useEditor();

  function update(patch: Partial<IText>, name = '') {
    editor.change(
      project => ({
        ...project,
        texts: project.texts.map(item => (item.id === text.id ? { ...item, ...patch } : item)),
      }),
      name && `${text.id} ${name}`,
    );
  }

  return (
    <>
      <h3>{$t('Text')}</h3>
      <Input.TextArea
        value={text.text}
        autoSize={{ minRows: 2, maxRows: 5 }}
        maxLength={300}
        aria-label={$t('Text')}
        onChange={e => update({ text: e.target.value }, 'text')}
      />
      <Range
        label={$t('Size')}
        value={text.size}
        min={0.03}
        max={0.35}
        step={0.005}
        onChange={size => update({ size }, 'size')}
      />
      <Range
        label={$t('Left and right')}
        value={text.x}
        min={0}
        max={1}
        onChange={x => update({ x }, 'x')}
      />
      <Range
        label={$t('Up and down')}
        value={text.y}
        min={0}
        max={1}
        onChange={y => update({ y }, 'y')}
      />
      <Row label={$t('Color')}>
        <input
          type="color"
          value={text.color}
          onChange={e => update({ color: e.target.value }, 'color')}
        />
      </Row>
      <Row label={$t('Background')}>
        <Switch
          checked={!!text.background}
          onChange={on => update({ background: on ? '#000000' : '' })}
        />
        {!!text.background && (
          <input
            type="color"
            value={text.background}
            onChange={e => update({ background: e.target.value }, 'background')}
          />
        )}
      </Row>
      <Row label={$t('Fade in and out')}>
        <Switch checked={text.fade} onChange={fade => update({ fade })} />
      </Row>
    </>
  );
}

function SoundProperties(p: { sound: ISound }) {
  const { sound } = p;
  const editor = useEditor();

  function update(patch: Partial<ISound>, name = '') {
    editor.change(
      project => ({
        ...project,
        sounds: project.sounds.map(item => (item.id === sound.id ? { ...item, ...patch } : item)),
      }),
      name && `${sound.id} ${name}`,
    );
  }

  return (
    <>
      <h3>{$t('Sound')}</h3>
      <Range
        label={$t('Volume')}
        value={sound.volume}
        min={0}
        max={1}
        onChange={volume => update({ volume }, 'volume')}
      />
      <Row label={$t('Fade in and out')}>
        <Switch checked={sound.fade} onChange={fade => update({ fade })} />
      </Row>
      <SyncButton id={sound.id} />
    </>
  );
}

function ProjectProperties(p: { project: IProject }) {
  const { project } = p;
  const editor = useEditor();

  function update(patch: Partial<IProject>, name = '') {
    editor.change(old => ({ ...old, ...patch }), name);
  }

  return (
    <>
      <h3>{$t('Project')}</h3>
      <Row label={$t('Name')}>
        <Input
          value={project.name}
          maxLength={80}
          onChange={e => update({ name: e.target.value }, 'name')}
        />
      </Row>
      <Row label={$t('Shape')}>
        <Select
          value={project.shape}
          onChange={(shape: IProject['shape']) => update({ shape })}
          options={[
            { value: '16:9', label: $t('Wide (YouTube)') },
            { value: '9:16', label: $t('Upright (Shorts, TikTok)') },
            { value: '1:1', label: $t('Square') },
            { value: '4:5', label: $t('Upright post (4:5)') },
          ]}
        />
      </Row>
      <h3>{$t('Captions')}</h3>
      <Row label={$t('Style')}>
        <Select
          value={project.captionStyle}
          onChange={(captionStyle: TCaptionStyle) => update({ captionStyle })}
          options={[
            { value: 'words', label: $t('Word by word') },
            { value: 'line', label: $t('Whole lines') },
            { value: 'boxed', label: $t('Lines with a background') },
          ]}
        />
      </Row>
      {project.captionStyle === 'words' && (
        <Row label={$t('Color')}>
          <input
            type="color"
            value={project.captionColor}
            onChange={e => update({ captionColor: e.target.value }, 'captionColor')}
          />
        </Row>
      )}
      <Range
        label={$t('Size')}
        value={project.captionSize}
        min={0.03}
        max={0.16}
        step={0.005}
        onChange={captionSize => update({ captionSize }, 'captionSize')}
      />
      <Range
        label={$t('Up and down')}
        value={project.captionY}
        min={0.05}
        max={0.95}
        onChange={captionY => update({ captionY }, 'captionY')}
      />
      <p>{$t('Click something on the timeline to change it.')}</p>
    </>
  );
}

/** The user draws a box around their camera */
export function AreaPicker(p: { media: IMedia; value: IArea; onChange: (area: IArea) => void }) {
  const { media, value, onChange } = p;
  const [picture, setPicture] = useState('');
  const [drawing, setDrawing] = useState<IArea | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const shown = drawing ?? value;

  useEffect(() => {
    let mounted = true;
    Services.VideoEditorService.actions.return
      .getThumbnails(media)
      .then(files => mounted && setPicture(files[Math.floor(files.length / 2)] ?? ''))
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [media.path]);

  function draw(e: PointerEvent<HTMLDivElement>) {
    if (!box.current) return;
    const { left, top, width, height } = box.current.getBoundingClientRect();
    const at = (x: number, y: number) => [
      Math.min(1, Math.max(0, (x - left) / width)),
      Math.min(1, Math.max(0, (y - top) / height)),
    ];
    const [x, y] = at(e.clientX, e.clientY);
    let area: IArea | null = null;
    const move = (event: globalThis.PointerEvent) => {
      const [x2, y2] = at(event.clientX, event.clientY);
      area = {
        x: Math.min(x, x2),
        y: Math.min(y, y2),
        width: Math.abs(x2 - x),
        height: Math.abs(y2 - y),
      };
      setDrawing(area);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      setDrawing(null);
      if (area && area.width > 0.04 && area.height > 0.04) onChange(area);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  const percent = (part: number) => `${part * 100}%`;
  return (
    <>
      <p>{$t('Draw a box around your camera:')}</p>
      <div
        className={styles.area}
        ref={box}
        onPointerDown={draw}
        style={{ aspectRatio: `${media.width} / ${media.height}` }}
      >
        {picture && <img src={fileUrl(picture)} alt="" draggable={false} />}
        <div
          style={{
            left: percent(shown.x),
            top: percent(shown.y),
            width: percent(shown.width),
            height: percent(shown.height),
          }}
        />
      </div>
    </>
  );
}
