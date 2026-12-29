import * as remote from '@electron/remote';
import { Button, Input, message } from 'antd';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import { SwitchInput } from 'components-react/shared/inputs';
import { ModalLayout } from 'components-react/shared/ModalLayout';
import { VortexdqSignIn } from 'components-react/shared/VortexdqSignIn';
import QRCode from 'qrcode.react';
import React, { useState } from 'react';
import { $t } from 'services/i18n';
import type { ICameraAddress } from 'services/live-cameras';
import styles from './LiveCameras.m.less';

async function copy(text: string) {
  await remote.clipboard.writeText(text);
  message.success($t('Copied'));
}

function showError(e: unknown) {
  console.error('Adding a camera failed', e);
  message.error($t('That did not work. Check your internet connection and try again.'));
}

/** Phones, cameras and encoders, and switching the show to them while live */
export default function LiveCameras() {
  const { LiveCamerasService, VortexdqAccountService } = Services;
  const { irl, waiting, autoSwitch, muteMic } = useRealmObject(LiveCamerasService.state);
  const { signedIn } = useRealmObject(VortexdqAccountService.state);

  let status = $t('Viewers see your normal scenes');
  if (waiting) status = $t('Waiting for the camera to come back');
  else if (irl) status = $t('Viewers see your IRL camera');

  async function toggle() {
    if (irl) {
      LiveCamerasService.actions.goBack();
    } else if (!(await LiveCamerasService.actions.return.goIrl())) {
      message.info($t('Add a camera first.'));
    }
  }

  return (
    <ModalLayout scrollable>
      <div className={styles.switch}>
        <div className={styles.grow}>
          <strong>{status}</strong>
          <p>
            {$t(
              'Switching does not end your stream. Your computer keeps streaming, so leave it on when you go out.',
            )}
          </p>
        </div>
        <Button type="primary" danger={irl} onClick={toggle} data-name="toggle-irl">
          {irl ? $t('Go back') : $t('Switch to IRL')}
        </Button>
      </div>

      {signedIn ? (
        <>
          <PhoneSection />
          <EncoderSection />
        </>
      ) : (
        <section className={styles.section}>
          <h2>{$t('Phone, tablet or camera over the internet')}</h2>
          <p>{$t('Log in to connect them.')}</p>
          <VortexdqSignIn />
        </section>
      )}
      <NetworkSection />

      <section className={styles.section}>
        <h2>{$t('While you are out')}</h2>
        <SwitchInput
          label={$t('If the camera loses its connection, show my normal scene until it is back')}
          value={autoSwitch}
          onChange={(value: boolean) =>
            LiveCamerasService.actions.updateSettings({ autoSwitch: value })
          }
          layout="horizontal"
        />
        <SwitchInput
          label={$t('Mute the microphone of this computer')}
          value={muteMic}
          onChange={(value: boolean) =>
            LiveCamerasService.actions.updateSettings({ muteMic: value })
          }
          layout="horizontal"
        />
      </section>
    </ModalLayout>
  );
}

function PhoneSection() {
  const { LiveCamerasService } = Services;
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);

  function create() {
    setBusy(true);
    LiveCamerasService.actions.return
      .addPhone()
      .then(setUrl)
      .catch(showError)
      .finally(() => setBusy(false));
  }

  return (
    <section className={styles.section}>
      <h2>{$t('Phone or tablet')}</h2>
      <p>{$t('Uses its camera and microphone, in the browser. Nothing to install.')}</p>
      <Button type="primary" loading={busy} onClick={create} data-name="add-phone">
        {url ? $t('Add another one') : $t('Add a phone')}
      </Button>
      {url && (
        <div className={styles.result}>
          <div className={styles.qr}>
            <QRCode value={url} size={160} />
          </div>
          <div className={styles.grow}>
            <p>
              {$t(
                'Scan this with the camera app of the phone and press Connect. The code works for one phone, for 24 hours. Do not show it on stream.',
              )}
            </p>
            <p>{$t('Keep the page open and the screen on while you stream.')}</p>
            <Button onClick={() => copy(url)}>{$t('Copy link')}</Button>
          </div>
        </div>
      )}
    </section>
  );
}

function EncoderSection() {
  const { LiveCamerasService } = Services;
  const [address, setAddress] = useState<ICameraAddress | null>(null);
  const [busy, setBusy] = useState(false);

  function create() {
    setBusy(true);
    LiveCamerasService.actions.return
      .addEncoder()
      .then(setAddress)
      .catch(showError)
      .finally(() => setBusy(false));
  }

  return (
    <section className={styles.section}>
      <h2>{$t('Production camera, encoder or drone, from anywhere')}</h2>
      <p>
        {$t(
          'For everything that can send SRT or RTMP: cameras, hardware encoders, drones, action cameras, and apps like Larix and Moblin.',
        )}
      </p>
      <Button type="primary" loading={busy} onClick={create} data-name="add-encoder">
        {$t('Create an address')}
      </Button>
      {address && (
        <div style={{ marginTop: 16 }}>
          <p>{$t('Valid for 12 hours. SRT handles a bad connection better than RTMP.')}</p>
          <Address label="SRT" text={address.srt} />
          <Address label={$t('RTMP server')} text={address.rtmpServer} />
          <Address label={$t('RTMP stream key')} text={address.rtmpKey} hidden />
        </div>
      )}
    </section>
  );
}

function NetworkSection() {
  const { LiveCamerasService } = Services;
  const [local, setLocal] = useState('');
  const [url, setUrl] = useState('');
  const [devices] = useState(() => LiveCamerasService.getDeviceTypes());

  async function connect() {
    if (await LiveCamerasService.actions.return.addNetworkCamera(url)) {
      setUrl('');
      message.success($t('Added to the IRL scene'));
    } else {
      message.error($t('That is not an address of a camera. It starts with rtsp:// or srt://.'));
    }
  }

  return (
    <section className={styles.section}>
      <h2>{$t('Cameras here')}</h2>
      <p>{$t('Plugged in with a capture card or USB, or on the same network.')}</p>
      <div className={styles.buttons}>
        {devices.includes('dshow_input') && (
          <Button onClick={() => LiveCamerasService.actions.addDevice('dshow_input')}>
            {$t('Capture card or USB')}
          </Button>
        )}
        {devices.includes('decklink-input') && (
          <Button onClick={() => LiveCamerasService.actions.addDevice('decklink-input')}>
            {$t('Blackmagic (SDI)')}
          </Button>
        )}
        {devices.includes('ndi_source') && (
          <Button onClick={() => LiveCamerasService.actions.addDevice('ndi_source')}>NDI</Button>
        )}
        <Button
          onClick={() =>
            LiveCamerasService.actions.return.addLocalEncoder().then(setLocal).catch(showError)
          }
        >
          {$t('SRT on this network')}
        </Button>
      </div>
      {local && (
        <div style={{ marginTop: 16 }}>
          <p>
            {$t(
              'Send SRT to this address. It stays the same. If Windows asks, allow VortexDQ Studio on private networks.',
            )}
          </p>
          <Address label="SRT" text={local} />
        </div>
      )}
      <div className={styles.address} style={{ marginTop: 16 }}>
        <Input
          value={url}
          placeholder="rtsp://192.168.1.20/stream"
          onChange={e => setUrl(e.target.value)}
          onPressEnter={connect}
        />
        <Button disabled={!url.trim()} onClick={connect}>
          {$t('Add network camera')}
        </Button>
      </div>
    </section>
  );
}

function Address(p: { label: string; text: string; hidden?: boolean }) {
  return (
    <div className={styles.address}>
      <strong>{p.label}</strong>
      <code>{p.hidden ? '••••••••••••' : p.text.replace(/(:studio:).+/, '$1••••••')}</code>
      <Button onClick={() => copy(p.text)}>{$t('Copy')}</Button>
    </div>
  );
}
