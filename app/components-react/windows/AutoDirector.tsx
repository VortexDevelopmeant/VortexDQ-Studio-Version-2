import { useVuex } from 'components-react/hooks';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import { ListInput, SliderInput, SwitchInput } from 'components-react/shared/inputs';
import Form from 'components-react/shared/inputs/Form';
import { ModalLayout } from 'components-react/shared/ModalLayout';
import React from 'react';
import { $t } from 'services/i18n';
import styles from './LiveCameras.m.less';

const NONE = 'none';

/** Which scene the auto director uses for what */
export default function AutoDirector() {
  const { AutoDirectorService, ScenesService } = Services;
  const { enabled, paused, shot, minShot, screens, ...scenes } = useRealmObject(
    AutoDirectorService.state,
  );
  const options = useVuex(() =>
    ScenesService.views.scenes.map(scene => ({ label: scene.name, value: scene.id })),
  );

  const shots = [
    { id: 'game', label: $t('Gameplay'), hint: $t('When something loud happens, and in between') },
    { id: 'camera', label: $t('Your camera'), hint: $t('When you talk, or chat goes wild') },
    { id: 'guests', label: $t('Guests'), hint: $t('When a guest on the stream talks') },
    { id: 'away', label: $t('Break'), hint: $t('After a minute and a half of silence') },
  ] as const;
  const picked = shots.filter(({ id }) => scenes[id]).length;
  const isReady = picked >= (screens ? 1 : 2);
  const current = shots.find(({ id }) => id === shot);

  let status = $t('Off');
  if (enabled && paused) status = $t('Waiting, because you picked a scene yourself');
  else if (enabled && shot.startsWith('screen:')) status = $t("Showing: a guest's screen");
  else if (enabled) status = current ? $t('Showing: %{shot}', { shot: current.label }) : $t('On');

  return (
    <ModalLayout scrollable>
      <div className={styles.switch}>
        <div className={styles.grow}>
          <strong>{status}</strong>
          <p>
            {!isReady
              ? $t('Pick your scenes to turn it on.')
              : $t('If you switch scenes yourself, it leaves them alone for 30 seconds.')}
          </p>
        </div>
        <SwitchInput
          value={enabled}
          disabled={!enabled && !isReady}
          onChange={(value: boolean) => AutoDirectorService.actions.setEnabled(value)}
          name="auto-director"
          nomargin
        />
      </div>

      <p>
        {$t(
          'The auto director switches scenes for you. It listens to your microphone, your guests, the game and how busy chat is. Everything stays on this computer.',
        )}
      </p>

      <Form layout="vertical">
        <SwitchInput
          label={$t("Show guests' screens")}
          extra={$t(
            'Watches the screens of guests who share theirs, and shows the one where most is going on. Guests have to be on the stream.',
          )}
          value={screens}
          onChange={(value: boolean) =>
            AutoDirectorService.actions.updateSettings({ screens: value })
          }
          name="guest-screens"
        />
        {shots.map(({ id, label, hint }) => (
          <ListInput
            key={id}
            label={label}
            extra={hint}
            value={options.some(option => option.value === scenes[id]) ? scenes[id] : NONE}
            options={[{ label: $t('Do not use'), value: NONE }, ...options]}
            onChange={(value: string) =>
              AutoDirectorService.actions.updateSettings({ [id]: value === NONE ? '' : value })
            }
          />
        ))}
        <SliderInput
          label={$t('Shortest time between switches')}
          value={minShot}
          min={3}
          max={30}
          step={1}
          debounce={300}
          tipFormatter={(value: number) => $t('%{seconds} seconds', { seconds: value })}
          onChange={(value: number) =>
            AutoDirectorService.actions.updateSettings({ minShot: value })
          }
        />
      </Form>
    </ModalLayout>
  );
}
