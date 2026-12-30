import { Button, Select } from 'antd';
import React from 'react';
import { $t } from 'services/i18n';
import { changeSound, ISound } from 'services/video-editor/project';
import {
  FLAT,
  isFlat,
  ITune,
  MOST_KEY,
  setVolumeKey,
  tidyTune,
  TTuneName,
  TUNE_LIMITS,
  TUNES,
  volumeAt,
} from 'services/video-editor/sound';
import { useTime } from './Effects';
import { Range, Row, SyncButton, Work } from './Properties';
import { timeText } from './Timeline';
import { useEditor } from './useEditor';
import styles from './VideoEditor.m.less';

const tuneNames = (): Record<TTuneName, string> => ({
  voice: $t('Clear voice'),
  noise: $t('Take out background noise'),
  podcast: $t('Radio voice'),
  music: $t('Fuller music'),
  phone: $t('Telephone'),
  deep: $t('Deep voice'),
  tiny: $t('High voice'),
  cave: $t('Big hall'),
});

/** The mixing desk: noise, tones, loudness and pitch */
export function TuneSettings(p: { tune: ITune; onChange: (tune: ITune, name?: string) => void }) {
  const { tune, onChange } = p;
  const decibels = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)} dB`;
  const getStep = (name: keyof ITune) => {
    if (name === 'pitch') return 1;
    return TUNE_LIMITS[name][1] > 1 ? 0.5 : 0.01;
  };
  const slider = (name: keyof ITune, label: string, text?: (value: number) => string) => (
    <Range
      label={label}
      value={tune[name]}
      min={TUNE_LIMITS[name][0]}
      max={TUNE_LIMITS[name][1]}
      step={getStep(name)}
      text={text}
      onChange={value => onChange({ ...tune, [name]: value }, `tune ${name}`)}
    />
  );

  return (
    <>
      <Select
        value={(null as unknown) as string}
        style={{ width: '100%' }}
        placeholder={$t('Ready made settings')}
        data-name="editor-tune"
        onChange={name => onChange(tidyTune(TUNES[name as TTuneName]))}
        options={Object.entries(tuneNames()).map(([value, label]) => ({ value, label }))}
      />
      {slider('noise', $t('Less background noise'))}
      {!!tune.noise && <p>{$t('This keeps voices. Music and sounds of the game get lost.')}</p>}
      {slider('gate', $t('Silence between words'))}
      {slider('even', $t('Quiet and loud parts alike'))}
      {slider('low', $t('Low tones'), decibels)}
      {slider('middle', $t('Middle tones'), decibels)}
      {slider('high', $t('High tones'), decibels)}
      {slider('esses', $t('Softer s-sounds'))}
      {slider('pitch', $t('Pitch'), value =>
        value ? `${value > 0 ? '+' : ''}${value}` : $t('Normal'),
      )}
      {slider('echo', $t('Echo'))}
      {!isFlat(tune) && (
        <>
          <p>{$t('You hear changes after a moment.')}</p>
          <Button onClick={() => onChange(FLAT)}>{$t('Back to normal')}</Button>
        </>
      )}
    </>
  );
}

export function SoundProperties(p: { sound: ISound }) {
  const { sound } = p;
  const editor = useEditor();
  const now = useTime();

  function update(patch: Partial<ISound>, name = '') {
    editor.change(project => changeSound(project, sound.id, patch), name && `${sound.id} ${name}`);
  }

  // The player is right, `now` is up to a tenth of a second behind
  const toFile = (time: number) =>
    Math.min(sound.end, Math.max(sound.start, sound.start + (time - sound.at) * sound.speed));
  const { volumeKeys } = sound;
  const seconds = (value: number) => `${value.toFixed(1)} s`;

  return (
    <>
      <h3>{$t('Volume')}</h3>
      <Range
        label={$t('Volume')}
        value={sound.volume}
        min={0}
        max={4}
        onChange={volume => update({ volume }, 'volume')}
      />
      <Work
        label={$t('Set the right volume')}
        action={async () => {
          await editor.levelSound(sound.id);
          return $t('Now as loud as other videos');
        }}
      />
      <Range
        label={$t('Fade in')}
        value={sound.fadeIn}
        min={0}
        max={10}
        step={0.1}
        text={seconds}
        onChange={fadeIn => update({ fadeIn }, 'fadeIn')}
      />
      <Range
        label={$t('Fade out')}
        value={sound.fadeOut}
        min={0}
        max={10}
        step={0.1}
        text={seconds}
        onChange={fadeOut => update({ fadeOut }, 'fadeOut')}
      />
      <Range
        label={$t('Volume at the playhead')}
        value={volumeAt(volumeKeys, toFile(now))}
        min={0}
        max={MOST_KEY}
        onChange={value =>
          update({ volumeKeys: setVolumeKey(volumeKeys, toFile(editor.time), value) }, 'key')
        }
      />
      <p>{$t('Every change here sets a point. The volume goes smoothly from one to the next.')}</p>
      <div className={styles.points}>
        {volumeKeys.slice(0, 40).map(key => {
          const time = sound.at + (key.time - sound.start) / sound.speed;
          return (
            <span key={key.time}>
              <button onClick={() => editor.player?.seek(time)}>
                {timeText(Math.max(0, time))} {Math.round(key.value * 100)}%
              </button>
              <button
                aria-label={$t('Remove')}
                onClick={() => update({ volumeKeys: volumeKeys.filter(other => other !== key) })}
              >
                <i className="fas fa-times" />
              </button>
            </span>
          );
        })}
      </div>
      {!!volumeKeys.length && (
        <Button onClick={() => update({ volumeKeys: [] })}>{$t('Remove all points')}</Button>
      )}
      {!sound.link && (
        <Work
          label={$t('Quieter when somebody talks')}
          action={async () =>
            $t('Quieter in %{count} places', { count: await editor.duck(sound.id, 0.25) })
          }
        />
      )}

      <h3>{$t('Sound')}</h3>
      <TuneSettings tune={sound.tune} onChange={(tune, name) => update({ tune }, name)} />
      <Row label={$t('Speed')}>
        <Select
          value={sound.speed}
          onChange={(speed: number) => update({ speed })}
          options={[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(value => ({
            value,
            label: `${value}x`,
          }))}
        />
      </Row>
      <SyncButton id={sound.id} />
    </>
  );
}
