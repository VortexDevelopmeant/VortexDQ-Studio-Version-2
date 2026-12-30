import { Alert, Button, message, Progress, Select, Switch } from 'antd';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import { ModalLayout } from 'components-react/shared/ModalLayout';
import React, { ReactNode, useEffect, useState } from 'react';
import { $t } from 'services/i18n';
import { LANGUAGES, SPOKEN_ONLY } from 'services/speech/languages';
import type { ISubtitleSettings } from 'services/subtitles';
import styles from './Subtitles.m.less';

/** Subtitles on the stream, translated if wanted */
export default function Subtitles() {
  const { SubtitlesService } = Services;
  const state = useRealmObject(SubtitlesService.state);
  const { status, progress, problem, text } = state;
  const { deviceId, spoken, shown, showOriginal, quality, size } = state;
  const microphones = useMicrophones();

  function update(patch: Partial<ISubtitleSettings>) {
    SubtitlesService.actions.updateSettings(patch);
  }

  return (
    <ModalLayout scrollable>
      <p>
        {$t(
          'Studio listens to your microphone and writes what you say on the stream. It does this on your computer, nothing you say is sent anywhere.',
        )}
      </p>
      <ol className={styles.steps}>
        <li>{$t('Choose the languages.')}</li>
        <li>{$t('Turn the subtitles on. The first time, Studio downloads what it needs.')}</li>
        <li>{$t('Add them to your scene, and drag them to where you want them.')}</li>
      </ol>

      <Field label={$t('I speak')}>
        <Select
          value={spoken}
          showSearch
          optionFilterProp="label"
          onChange={value => update({ spoken: value })}
          options={[
            { value: 'auto', label: $t('Detect automatically') },
            ...[...LANGUAGES, ...SPOKEN_ONLY].filter(({ value }) => value !== 'zh-Hant'),
          ]}
        />
      </Field>
      <Field label={$t('Show subtitles in')}>
        <Select
          value={shown}
          showSearch
          optionFilterProp="label"
          onChange={value => update({ shown: value })}
          options={LANGUAGES}
        />
      </Field>
      <Field label={$t('Also show what I said in my own language')}>
        <Switch checked={showOriginal} onChange={value => update({ showOriginal: value })} />
      </Field>
      <Field label={$t('Microphone')}>
        <Select
          value={deviceId}
          onChange={value => update({ deviceId: value })}
          options={[{ value: '', label: $t('Default') }, ...microphones]}
        />
      </Field>
      <Field label={$t('Quality')}>
        <Select
          value={quality}
          onChange={value => update({ quality: value })}
          options={[
            { value: 'fast', label: $t('Fast (60 MB)') },
            { value: 'good', label: $t('More accurate, uses more of your processor (190 MB)') },
          ]}
        />
      </Field>
      <Field label={$t('Text size')}>
        <Select
          value={size}
          onChange={value => update({ size: value })}
          options={[
            { value: 28, label: $t('Small') },
            { value: 40, label: $t('Normal') },
            { value: 56, label: $t('Large') },
          ]}
        />
      </Field>

      <div className={styles.buttons}>
        {['off', 'failed'].includes(status) ? (
          <Button type="primary" onClick={() => SubtitlesService.actions.turnOn()}>
            {status === 'failed' ? $t('Try again') : $t('Turn on subtitles')}
          </Button>
        ) : (
          <Button onClick={() => SubtitlesService.actions.turnOff()}>
            {$t('Turn off subtitles')}
          </Button>
        )}
        <Button
          onClick={() => {
            SubtitlesService.actions.addToScene();
            message.success($t('Added to the current scene'));
          }}
        >
          {$t('Add to current scene')}
        </Button>
      </div>

      {status === 'preparing' && (
        <>
          <p>{progress > 0 ? $t('Downloading') : $t('Starting')}</p>
          {progress > 0 && <Progress percent={Math.round(progress * 100)} />}
        </>
      )}
      {status === 'failed' && (
        <Alert type="error" showIcon message={$t('The subtitles stopped.')} description={problem} />
      )}
      {status === 'on' && (
        <div className={styles.preview} dir="auto">
          {text || $t('Say something')}
        </div>
      )}
    </ModalLayout>
  );
}

function Field(p: { label: string; children: ReactNode }) {
  return (
    <label className={styles.field}>
      <span>{p.label}</span>
      {p.children}
    </label>
  );
}

function useMicrophones() {
  const [microphones, setMicrophones] = useState<{ label: string; value: string }[]>([]);
  useEffect(() => {
    let mounted = true;
    navigator.mediaDevices
      .enumerateDevices()
      .then(devices => {
        if (!mounted) return;
        setMicrophones(
          devices
            .filter(
              ({ kind, deviceId }) =>
                kind === 'audioinput' && !['default', 'communications'].includes(deviceId),
            )
            .map(({ label, deviceId }) => ({ value: deviceId, label: label || $t('Microphone') })),
        );
      })
      .catch((e: unknown) => console.error('Could not list microphones', e));
    return () => {
      mounted = false;
    };
  }, []);
  return microphones;
}
