import { Button, message, Select, Tooltip } from 'antd';
import React, { useEffect, useState } from 'react';
import { $t } from 'services/i18n';
import {
  changePlacement,
  IMoveKey,
  IPlacement,
  placementAt,
  setKey,
} from 'services/video-editor/curves';
import {
  EFFECTS,
  FILM_LOOKS,
  IEffect,
  makeEffect,
  TEffectKind,
  TWipe,
  WIPES,
} from 'services/video-editor/effects';
import { IPlaced, toFile } from 'services/video-editor/project';
import uuid from 'uuid/v4';
import { Range, Row } from './Properties';
import { timeText } from './Timeline';
import { useEditor } from './useEditor';
import styles from './VideoEditor.m.less';

export function wipeOptions() {
  const names: Record<TWipe, string> = {
    clock: $t('Clock'),
    symmetric_clock: $t('Double clock'),
    radial: $t('Circle'),
    'radial-bars': $t('Circle with bars'),
    square: $t('Square'),
    square2: $t('Diamond'),
    'square2-bars': $t('Diamond with bars'),
    spiral: $t('Spiral'),
    spiral2: $t('Double spiral'),
    burst: $t('Burst'),
    cloud: $t('Clouds'),
    curtain: $t('Curtain'),
    horizontal_blinds: $t('Blinds'),
    checkerboard_small: $t('Checkerboard'),
    linear_x: $t('Soft, sideways'),
    linear_y: $t('Soft, up and down'),
    'bi-linear_x': $t('Doors, sideways'),
    'bi-linear_y': $t('Doors, up and down'),
  };
  return WIPES.map(value => ({ value, label: names[value] }));
}

const effectNames = (): Record<TEffectKind, string> => ({
  greenscreen: $t('Green screen'),
  film: $t('Film colors'),
  balance: $t('Shadows and highlights'),
  glint: $t('Star glow'),
  godrays: $t('Light rays'),
  blur: $t('Motion blur'),
  lens: $t('Lens'),
  wave: $t('Waves'),
  vignette: $t('Dark corners'),
  grain: $t('Film grain'),
  oldfilm: $t('Old film'),
});

const settingNames = (): Record<string, string> => ({
  color: $t('Color'),
  black: $t('Take out more'),
  white: $t('Keep more'),
  spill: $t('Take the color off edges'),
  look: $t('Look'),
  amount: $t('Strength'),
  lift: $t('Dark parts'),
  gamma: $t('Middle'),
  gain: $t('Bright parts'),
  shadows: $t('Color of dark parts'),
  highlights: $t('Color of bright parts'),
  rays: $t('Rays'),
  length: $t('Length'),
  tolerance: $t('Only from brighter than'),
  x: $t('Left and right'),
  y: $t('Up and down'),
  angle: $t('Direction'),
  size: $t('Size'),
  speed: $t('Speed'),
  radius: $t('Size'),
  smooth: $t('Softness'),
  opacity: $t('Light in the corners'),
  flicker: $t('Flicker'),
  jump: $t('Jumping picture'),
  lines: $t('Scratches'),
  dust: $t('Dust'),
  sepia: $t('Brown'),
});

const lookNames = (): Record<string, string> => ({
  TEAL_ORANGE: $t('Teal and orange'),
  CINEMATIC: $t('Cinema'),
  BLUE_TINT: $t('Blue'),
  GREEN_TINT: $t('Green'),
});

/** White is the most that is kept, so the slider goes the other way */
const isTurned = (kind: TEffectKind, name: string) => kind === 'greenscreen' && name === 'white';

export function EffectSettings(p: {
  item: { id: string; effects: IEffect[] };
  onChange: (effects: IEffect[], name?: string) => void;
}) {
  const { item, onChange } = p;
  const { effects } = item;
  const editor = useEditor();
  const names = effectNames();

  function set(effect: IEffect, setting: string, value: number | string) {
    const changed = { ...effect, values: { ...effect.values, [setting]: value } };
    onChange(
      effects.map(other => (other === effect ? changed : other)),
      `${effect.id} ${setting}`,
    );
  }

  function add(kind: TEffectKind) {
    const effect = makeEffect(uuid(), kind);
    const color = kind === 'greenscreen' && editor.player?.findScreenColor(item.id);
    if (color) effect.values.color = color;
    onChange([...effects, effect]);
  }

  function findColor(effect: IEffect) {
    const color = editor.player?.findScreenColor(item.id);
    if (color) set(effect, 'color', color);
    else message.info($t('No green or blue screen was found. Choose the color yourself.'));
  }

  return (
    <>
      <h3>{$t('Effects')}</h3>
      {effects.map(effect => (
        <div key={effect.id} className={styles.effect}>
          <div>
            <b>{names[effect.kind]}</b>
            <Tooltip title={$t('Remove')}>
              <Button
                size="small"
                aria-label={$t('Remove')}
                onClick={() => onChange(effects.filter(other => other !== effect))}
              >
                <i className="fas fa-times" />
              </Button>
            </Tooltip>
          </div>
          {Object.keys(EFFECTS[effect.kind]).map(name => (
            <EffectSetting
              key={name}
              effect={effect}
              name={name}
              onChange={value => set(effect, name, value)}
            />
          ))}
          {effect.kind === 'greenscreen' && (
            <Button onClick={() => findColor(effect)}>{$t('Find the color')}</Button>
          )}
        </div>
      ))}
      <Select
        value={(null as unknown) as string}
        style={{ width: '100%' }}
        placeholder={$t('Add an effect')}
        data-name="editor-effect"
        onChange={kind => add(kind as TEffectKind)}
        options={Object.entries(names).map(([value, label]) => ({ value, label }))}
      />
    </>
  );
}

function EffectSetting(p: {
  effect: IEffect;
  name: string;
  onChange: (value: number | string) => void;
}) {
  const { effect, name, onChange } = p;
  const { min = 0, max = 1, options } = EFFECTS[effect.kind][name];
  const value = effect.values[name];
  const label = settingNames()[name];
  if (options) {
    return (
      <Row label={label}>
        <Select
          value={String(value)}
          onChange={onChange}
          options={FILM_LOOKS.map(look => ({ value: look, label: lookNames()[look] }))}
        />
      </Row>
    );
  }
  if (typeof value === 'string') {
    return (
      <Row label={label}>
        <input type="color" value={value} onChange={e => onChange(e.target.value)} />
      </Row>
    );
  }
  const isWhole = ['rays', 'lines'].includes(name);
  const turn = (number: number) => (isTurned(effect.kind, name) ? min + max - number : number);
  return (
    <Range
      label={label}
      value={turn(value)}
      min={min}
      max={max}
      step={isWhole ? 1 : (max - min) / 200}
      // How far the slider is, the numbers themselves say nothing
      text={shown =>
        isWhole ? String(shown) : `${Math.round(((shown - min) / (max - min)) * 100)}%`
      }
      onChange={number => onChange(turn(number))}
    />
  );
}

/** The time of the playhead, for what has to change with it */
function useTime() {
  const editor = useEditor();
  const [time, setTime] = useState(editor.time);
  useEffect(() => {
    const timer = window.setInterval(() => setTime(editor.time), 100);
    return () => window.clearInterval(timer);
  }, [editor]);
  return time;
}

/** Where the picture is, and how it moves */
export function MoveSettings(p: {
  item: { id: string; keys: IMoveKey[] };
  placed?: IPlaced;
  isOpen?: boolean;
  onChange: (keys: IMoveKey[], name?: string) => void;
}) {
  const { item, placed } = p;
  const { keys } = item;
  const editor = useEditor();
  const [isOpen, setIsOpen] = useState(!!p.isOpen || keys.length > 0);
  const now = useTime();
  if (!placed) return <></>;
  if (!isOpen) {
    return <Button onClick={() => setIsOpen(true)}>{$t('Place and movement')}</Button>;
  }

  const { clip, from, to } = placed;
  // The player is right, `now` is up to a tenth of a second behind
  const getTime = () => toFile(placed, Math.min(to, Math.max(from, editor.time)));
  const isInside = now >= from && now <= to;
  const current = placementAt(keys, toFile(placed, Math.min(to, Math.max(from, now))));
  const slider = (name: keyof IPlacement, label: string, min: number, max: number) => (
    <Range
      label={label}
      value={current[name]}
      min={min}
      max={max}
      step={name === 'rotation' ? 1 : 0.01}
      text={value =>
        name === 'rotation' ? `${Math.round(value)}°` : `${Math.round(value * 100)}%`
      }
      onChange={value => p.onChange(changePlacement(keys, getTime(), { [name]: value }), name)}
    />
  );

  return (
    <>
      {slider('scale', $t('Size'), 0.05, 4)}
      {slider('x', $t('Left and right'), -0.5, 1.5)}
      {slider('y', $t('Up and down'), -0.5, 1.5)}
      {slider('rotation', $t('Turn'), -180, 180)}
      {slider('opacity', $t('Visible'), 0, 1)}
      <Button
        disabled={!isInside}
        data-name="editor-point"
        onClick={() => p.onChange(setKey(keys, getTime(), {}))}
      >
        {$t('Set a point here')}
      </Button>
      {keys.length < 2 && (
        <p>{$t('With two points or more, the picture moves from one to the next.')}</p>
      )}
      <div className={styles.points}>
        {keys.length > 1 &&
          keys.map(key => {
            const time = from + (key.time - clip.start) / clip.speed;
            return (
              <span key={key.time}>
                <button onClick={() => editor.player?.seek(time)}>{timeText(time)}</button>
                <button
                  aria-label={$t('Remove')}
                  onClick={() => p.onChange(keys.filter(other => other !== key))}
                >
                  <i className="fas fa-times" />
                </button>
              </span>
            );
          })}
      </div>
      {keys.length > 0 && (
        <Button onClick={() => p.onChange([])}>{$t('Back to the middle')}</Button>
      )}
    </>
  );
}
