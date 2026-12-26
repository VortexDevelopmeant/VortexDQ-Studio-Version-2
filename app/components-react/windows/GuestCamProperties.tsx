import * as remote from '@electron/remote';
import { Alert, Button, message } from 'antd';
import { useVuex } from 'components-react/hooks';
import { useRealmObject } from 'components-react/hooks/realm';
import { confirmAsync } from 'components-react/modals';
import { Services } from 'components-react/service-provider';
import Display from 'components-react/shared/Display';
import { ListInput, SliderInput, SwitchInput } from 'components-react/shared/inputs';
import Form from 'components-react/shared/inputs/Form';
import { ModalLayout } from 'components-react/shared/ModalLayout';
import { VortexdqSignIn } from 'components-react/shared/VortexdqSignIn';
import React, { useEffect, useState } from 'react';
import { IGuest, IGuestInvite, TGuestStatus } from 'services/guest-cam';
import { $t } from 'services/i18n';
import styles from './GuestCamProperties.m.less';

function showError(e: unknown) {
  console.error('Guest action failed', e);
  message.error($t('That did not work. Check your internet connection and try again.'));
}

/** Everything about guests: invite links, who is asking to join, and who is in the show. */
export default function GuestCamProperties() {
  const { GuestCamService, VortexdqAccountService } = Services;
  const { signedIn } = useRealmObject(VortexdqAccountService.state);
  const { guests, invites, connected } = useRealmObject(GuestCamService.state);
  // The native preview is drawn on top of everything, so it goes away while a dialog is open
  const [hidePreviews, setHidePreviews] = useState(false);

  if (!signedIn) {
    return (
      <ModalLayout>
        <div className={styles.signIn}>
          <h2>{$t('Bring guests into your show with a link')}</h2>
          <p>{$t('They join from their browser. Nothing to install, no account needed.')}</p>
          <VortexdqSignIn />
        </div>
      </ModalLayout>
    );
  }

  const waiting = guests.filter(guest => guest.status === 'waiting');
  const inShow = guests.filter(guest => guest.status !== 'waiting');

  return (
    <ModalLayout scrollable>
      {!connected && (
        <Alert
          type="warning"
          showIcon
          message={$t('Connecting to VortexDQ. Guests can ask to join once this is done.')}
          style={{ marginBottom: 16 }}
        />
      )}

      <InviteSection invites={[...invites]} />

      {waiting.length > 0 && (
        <section className={styles.section}>
          <h2>{$t('Asking to join')}</h2>
          {waiting.map(guest => (
            <WaitingGuest key={guest.id} guest={guest} />
          ))}
        </section>
      )}

      <section className={styles.section}>
        <h2>{$t('In the show')}</h2>
        {inShow.length === 0 && <p>{$t('Nobody yet. Guests you let in show up here.')}</p>}
        {inShow.map(guest => (
          <GuestRow
            key={guest.id}
            guest={guest}
            hidePreview={hidePreviews}
            setHidePreview={setHidePreviews}
          />
        ))}
      </section>

      <MicrophoneSection />
    </ModalLayout>
  );
}

function InviteSection(p: { invites: IGuestInvite[] }) {
  const { GuestCamService } = Services;
  const [creating, setCreating] = useState(false);

  async function copy(url: string) {
    await remote.clipboard.writeText(url);
    message.success($t('Link copied. Send it to your guest.'));
  }

  async function create() {
    setCreating(true);
    try {
      await copy(await GuestCamService.actions.return.createInvite());
    } catch (e: unknown) {
      showError(e);
    } finally {
      setCreating(false);
    }
  }

  function revoke(id: string) {
    GuestCamService.actions.return.revokeInvite(id).catch(showError);
  }

  return (
    <section className={styles.section}>
      <h2>{$t('Invite a guest')}</h2>
      <p>
        {$t(
          'Each link is for one guest and works for 24 hours. You decide who gets in. Do not show this window on stream.',
        )}
      </p>
      <Button type="primary" loading={creating} onClick={create} data-name="create-invite">
        {$t('Create and copy link')}
      </Button>
      {p.invites.map(invite => (
        <div key={invite.id} className={styles.row}>
          <span className={styles.grow}>
            {invite.usedBy
              ? $t('Used by %{name}', { name: invite.usedBy })
              : $t('Not used yet, valid until %{time}', {
                  time: new Date(invite.expiresAt).toLocaleString([], {
                    weekday: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                })}
          </span>
          {!invite.usedBy && <Button onClick={() => copy(invite.url)}>{$t('Copy')}</Button>}
          <Button onClick={() => revoke(invite.id)}>{$t('Turn off')}</Button>
        </div>
      ))}
    </section>
  );
}

function WaitingGuest(p: { guest: IGuest }) {
  const { GuestCamService } = Services;
  const [busy, setBusy] = useState(false);

  function approve() {
    setBusy(true);
    GuestCamService.actions.return
      .approveGuest(p.guest.id)
      .catch(showError)
      .finally(() => setBusy(false));
  }

  return (
    <div className={styles.row}>
      <strong className={styles.grow}>{p.guest.name}</strong>
      <Button type="primary" loading={busy} onClick={approve} data-name="approve-guest">
        {$t('Let in')}
      </Button>
      <Button
        disabled={busy}
        onClick={() => GuestCamService.actions.rejectGuest(p.guest.id)}
        data-name="reject-guest"
      >
        {$t('Decline')}
      </Button>
    </div>
  );
}

function GuestRow(p: {
  guest: IGuest;
  hidePreview: boolean;
  setHidePreview: (hidden: boolean) => void;
}) {
  const { GuestCamService, AudioService, EditorCommandsService } = Services;
  const { id, name, status, visible, sourceId } = p.guest;
  const { volume } = useVuex(() => ({
    volume: sourceId ? AudioService.views.getSource(sourceId)?.fader.deflection : undefined,
  }));

  const statusText: Record<TGuestStatus, string> = {
    waiting: $t('Asking to join'),
    connecting: $t('Connecting...'),
    live: visible ? $t('On stream') : $t('Ready, not on stream'),
    offline: $t('Lost the connection, waiting for them to come back'),
  };

  async function remove() {
    p.setHidePreview(true);
    const confirmed = await confirmAsync(
      $t('Remove %{name} from the show? They need a new link to come back.', { name }),
    );
    p.setHidePreview(false);
    if (confirmed) GuestCamService.actions.return.removeGuest(id).catch(showError);
  }

  return (
    <div className={styles.guest}>
      <div className={styles.preview}>
        {sourceId && !p.hidePreview && <Display sourceId={sourceId} />}
      </div>
      <div className={styles.grow}>
        <strong>{name}</strong>
        <p>{statusText[status]}</p>
        {volume !== undefined && (
          <Form layout="vertical">
            <SliderInput
              label={$t('Volume')}
              value={volume}
              min={0}
              max={1}
              step={0.01}
              debounce={500}
              tipFormatter={v => `${(v * 100).toFixed(0)}%`}
              onChange={(value: number) =>
                EditorCommandsService.actions.executeCommand(
                  'SetDeflectionCommand',
                  sourceId,
                  value,
                )
              }
            />
          </Form>
        )}
        <div className={styles.buttons}>
          {sourceId ? (
            <Button
              type={visible ? 'default' : 'primary'}
              onClick={() => GuestCamService.actions.setVisible(id, !visible)}
              data-name="toggle-guest"
            >
              {visible ? $t('Hide on Stream') : $t('Show on Stream')}
            </Button>
          ) : (
            <Button type="primary" onClick={() => GuestCamService.actions.addToScene(id)}>
              {$t('Add to current scene')}
            </Button>
          )}
          <Button danger onClick={remove}>
            {$t('Remove')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function MicrophoneSection() {
  const { GuestCamService } = Services;
  const { micEnabled, micDeviceId, micError } = useRealmObject(GuestCamService.state);
  const [devices, setDevices] = useState<{ label: string; value: string }[]>([]);

  useEffect(() => {
    let mounted = true;
    navigator.mediaDevices
      .enumerateDevices()
      .then(found => {
        if (!mounted) return;
        setDevices(
          found
            .filter(
              d => d.kind === 'audioinput' && !['default', 'communications'].includes(d.deviceId),
            )
            .map(d => ({ label: d.label || $t('Microphone'), value: d.deviceId })),
        );
      })
      .catch((e: unknown) => console.error('Could not list microphones', e));
    return () => {
      mounted = false;
    };
  }, []);

  function setMicrophone(enabled: boolean, deviceId?: string) {
    GuestCamService.actions.return.setMicrophone(enabled, deviceId).catch(showError);
  }

  return (
    <section className={styles.section}>
      <h2>{$t('Your microphone')}</h2>
      <p>
        {$t(
          'Guests hear this microphone while they are connected, also when it is muted in the mixer. They do not see your camera.',
        )}
      </p>
      <Form layout="vertical">
        <SwitchInput
          label={$t('Let guests hear me')}
          layout="horizontal"
          value={micEnabled}
          onChange={(value: boolean) => setMicrophone(value)}
        />
        <ListInput
          label={$t('Microphone')}
          value={micDeviceId || 'default'}
          options={[{ label: $t('Default'), value: 'default' }, ...devices]}
          onChange={(value: string) => setMicrophone(micEnabled, value === 'default' ? '' : value)}
          disabled={!micEnabled}
        />
      </Form>
      {micError && (
        <Alert
          type="error"
          showIcon
          message={$t('The microphone could not be opened. Guests can not hear you.')}
        />
      )}
    </section>
  );
}
