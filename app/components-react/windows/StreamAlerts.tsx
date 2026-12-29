import { Alert, Button, Input, message, Switch } from 'antd';
import { useVuex } from 'components-react/hooks';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import ConnectButton from 'components-react/shared/ConnectButton';
import { ColorInput, FileInput, SliderInput } from 'components-react/shared/inputs';
import Form from 'components-react/shared/inputs/Form';
import { ModalLayout } from 'components-react/shared/ModalLayout';
import React, { useEffect, useState } from 'react';
import { $t } from 'services/i18n';
import type { IAlertTypeSettings } from 'services/stream-alerts';
import { ALERT_IMAGE_TYPES, ALERT_SOUND_TYPES } from 'services/stream-alerts/overlay-server';
import styles from './StreamAlerts.m.less';

/** Alerts and chat that are drawn on the stream */
export default function StreamAlerts() {
  const { StreamAlertsService, UserService } = Services;
  const { connected, types, youtubeProblem } = useRealmObject(StreamAlertsService.state);
  const { hasTwitch, hasYoutube, hasKick } = useVuex(() => ({
    hasYoutube: UserService.views.linkedPlatforms.includes('youtube'),
    hasKick: UserService.views.linkedPlatforms.includes('kick'),
    hasTwitch: UserService.views.linkedPlatforms.includes('twitch'),
  }));

  function add(kind: 'alerts' | 'chat') {
    StreamAlertsService.actions.addToScene(kind);
    message.success($t('Added to the current scene'));
  }

  return (
    <ModalLayout scrollable>
      {!hasTwitch && !hasYoutube && !hasKick && (
        <Alert
          type="info"
          showIcon
          message={$t(
            'Connect YouTube, Kick or Twitch to get alerts and chat. You can already set them up.',
          )}
          action={
            <>
              <ConnectButton platform="youtube" />
              <ConnectButton platform="kick" />
              <ConnectButton platform="twitch" />
            </>
          }
          style={{ marginBottom: 16 }}
        />
      )}
      {hasTwitch && !connected && (
        <Alert
          type="warning"
          showIcon
          message={$t(
            'Connecting to Twitch. If this stays here, disconnect Twitch and connect it again.',
          )}
          style={{ marginBottom: 16 }}
        />
      )}

      {youtubeProblem && (
        <Alert
          type="warning"
          showIcon
          message={
            youtubeProblem.includes('Exceeded')
              ? $t('YouTube chat and alerts have reached their limit for today.')
              : $t('YouTube chat is turned off for this stream, so it can not be shown.')
          }
          style={{ marginBottom: 16 }}
        />
      )}

      <section className={styles.section}>
        <h2>{$t('Add to current scene')}</h2>
        <p>
          {$t(
            'The chat shows YouTube, Kick and Twitch together, with a logo in front of each name. YouTube starts when you go live.',
          )}
        </p>
        <div className={styles.buttons}>
          <Button type="primary" onClick={() => add('alerts')} data-name="add-alerts">
            {$t('Add alerts')}
          </Button>
          <Button type="primary" onClick={() => add('chat')} data-name="add-chat">
            {$t('Add chat')}
          </Button>
        </div>
      </section>

      <section className={styles.section}>
        <h2>{$t('Alerts')}</h2>
        <p>{$t('Use {name}, {amount} and {months} where the text should change.')}</p>
        {types.map(item => (
          <AlertTypeRow key={item.type} item={item} />
        ))}
      </section>

      <LookSection />
    </ModalLayout>
  );
}

function AlertTypeRow(p: { item: IAlertTypeSettings }) {
  const { StreamAlertsService } = Services;
  const { type, enabled, text } = p.item;
  // Saved when the user leaves the field, not on every key
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);

  const names: Dictionary<string> = {
    follow: $t('Follow'),
    subscription: $t('Subscription'),
    gift: $t('Gifted subs'),
    bits: $t('Bits'),
    superchat: $t('Donation'),
    raid: $t('Raid'),
  };

  return (
    <div className={styles.type}>
      <Switch
        checked={enabled}
        aria-label={names[type]}
        onChange={value => StreamAlertsService.actions.updateType(type, { enabled: value })}
      />
      <strong className={styles.typeName}>{names[type]}</strong>
      <Input
        className={styles.typeText}
        value={draft}
        maxLength={150}
        aria-label={$t('Text')}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => StreamAlertsService.actions.updateType(type, { text: draft })}
      />
      <Button onClick={() => StreamAlertsService.actions.test(type)}>{$t('Test')}</Button>
    </div>
  );
}

function LookSection() {
  const { StreamAlertsService } = Services;
  const { image, sound, volume, duration, accent } = useRealmObject(StreamAlertsService.state);
  const update = StreamAlertsService.actions.updateSettings;

  return (
    <section className={styles.section}>
      <h2>{$t('Look and sound')}</h2>
      <Form layout="vertical">
        <ColorInput
          label={$t('Name color')}
          value={accent}
          onChange={(value: string) => update({ accent: value })}
        />
        <FileInput
          label={$t('Image')}
          value={image}
          filters={[{ name: $t('Images'), extensions: ALERT_IMAGE_TYPES }]}
          onChange={(value: string) => update({ image: value })}
        />
        {image && <Button onClick={() => update({ image: '' })}>{$t('Remove image')}</Button>}
        <FileInput
          label={$t('Sound')}
          value={sound || $t('Standard sound')}
          filters={[{ name: $t('Sounds'), extensions: ALERT_SOUND_TYPES }]}
          onChange={(value: string) => update({ sound: value })}
        />
        {sound && (
          <Button onClick={() => update({ sound: '' })}>{$t('Use the standard sound')}</Button>
        )}
        <SliderInput
          label={$t('Volume')}
          value={volume}
          min={0}
          max={1}
          step={0.05}
          debounce={300}
          tipFormatter={v => `${(v * 100).toFixed(0)}%`}
          onChange={(value: number) => update({ volume: value })}
        />
        <SliderInput
          label={$t('Seconds on screen')}
          value={duration}
          min={2}
          max={20}
          step={1}
          debounce={300}
          onChange={(value: number) => update({ duration: value })}
        />
      </Form>
    </section>
  );
}
