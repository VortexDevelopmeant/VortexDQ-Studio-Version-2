import React, { useState } from 'react';
import { ObsGenericSettingsForm, ObsSettingsSection } from './ObsSettings';
import { $t, I18nService } from '../../../services/i18n';
import { alertAsync, confirmAsync } from '../../modals';
import { CheckboxInput, ListInput } from '../../shared/inputs';
import { Services } from '../../service-provider';
import fs from 'fs';
import path from 'path';
import { ipcRenderer } from 'electron';
import Utils from 'services/utils';
import { getDefined } from '../../../util/properties-type-guards';
import { useVuex } from 'components-react/hooks';
import Tooltip from 'components-react/shared/Tooltip';
import { useRealmObject } from 'components-react/hooks/realm';

export function GeneralSettings() {
  return (
    <div>
      <UpdateSettings />
      <StreamFixerSettings />
      <LanguageSettings />
      <ExtraSettings />
      <ObsGenericSettingsForm page="General" />
    </div>
  );
}

function UpdateSettings() {
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    try {
      const result: string = await ipcRenderer.invoke('check-for-update');
      if (result === 'none') {
        alertAsync($t('You have the newest version of VortexDQ Studio.'));
      } else if (result === 'busy') {
        alertAsync($t('An update is already being downloaded or waiting for your answer.'));
      } else if (result === 'failed') {
        alertAsync(
          $t('Could not check for updates. Check your internet connection and try again.'),
        );
      }
    } finally {
      setChecking(false);
    }
  }

  return (
    <ObsSettingsSection title={$t('Updates')}>
      <p>{$t('Installed version: %{version}', { version: Utils.env.SLOBS_VERSION })}</p>
      <div className="actions">
        <div className="input-container">
          <button
            className="button button--default"
            disabled={checking}
            onClick={check}
            data-name="check-for-updates"
          >
            {checking ? $t('Checking...') : $t('Check for updates')}
          </button>
        </div>
      </div>
    </ObsSettingsSection>
  );
}

function StreamFixerSettings() {
  const { StreamFixerService } = Services;
  const { enabled, level } = useRealmObject(StreamFixerService.state);

  return (
    <ObsSettingsSection title={$t('Stream fixer')}>
      <CheckboxInput
        label={$t('Fix lag automatically while streaming')}
        value={enabled}
        onChange={value => StreamFixerService.actions.setEnabled(value)}
        name="stream-fixer"
      />
      <p>
        {$t(
          'Encodes on your graphics card when it can, lowers the bitrate while your internet is slow, and asks guests for a smaller picture while your computer is too busy. Your scenes stay as they are.',
        )}
      </p>
      {level > 0 && <p>{$t('Guests are sending a smaller picture right now.')}</p>}
    </ObsSettingsSection>
  );
}

function LanguageSettings() {
  const i18nService = I18nService.instance as I18nService;
  const localeOptions = i18nService.state.localeList;
  const currentLocale = i18nService.state.locale;

  async function save(lang: string) {
    if (!(await confirmAsync('This action will restart the application. Continue?'))) {
      return;
    }
    i18nService.actions.setLocale(lang);
  }

  return (
    <ObsSettingsSection>
      <ListInput options={localeOptions} label={'Language'} onChange={save} value={currentLocale} />
    </ObsSettingsSection>
  );
}

function ExtraSettings() {
  const {
    UserService,
    CustomizationService,
    AppService,
    OnboardingV2Service,
    WindowsService,
    StreamlabelsService,
    RecordingModeService,
    ObsImporterService,
  } = Services;
  const isLoggedIn = UserService.isLoggedIn;
  const isFacebook = isLoggedIn && getDefined(UserService.platform).type === 'facebook';
  const isYoutube = isLoggedIn && getDefined(UserService.platform).type === 'youtube';
  const disableHAFilePath = path.join(AppService.appDataDirectory, 'HADisable');
  const [disableHA, setDisableHA] = useState(() => fs.existsSync(disableHAFilePath));
  const [obsInstalled] = useState(() => ObsImporterService.views.isOBSinstalled());
  const { recordingMode } = useVuex(() => ({
    recordingMode: RecordingModeService.views.isRecordingModeEnabled,
  }));

  const updateStreamInfoOnLive = useRealmObject(CustomizationService.state).updateStreamInfoOnLive;

  function restartStreamlabelsSession() {
    StreamlabelsService.restartSession().then(result => {
      if (result) {
        alertAsync($t('Stream Labels session has been successfully restarted!'));
      }
    });
  }

  function configureDefaults() {
    OnboardingV2Service.actions.showDevices();
    WindowsService.actions.closeChildWindow();
  }

  function importFromObs() {
    OnboardingV2Service.actions.showObsImport();
    WindowsService.actions.closeChildWindow();
  }

  function disableHardwareAcceleration(val: boolean) {
    try {
      if (val) {
        // Touch the file
        fs.closeSync(fs.openSync(disableHAFilePath, 'w'));
        setDisableHA(true);
      } else {
        fs.unlinkSync(disableHAFilePath);
        setDisableHA(false);
      }
    } catch (e: unknown) {
      console.error('Error setting hardware acceleration', e);
    }
  }

  return (
    <>
      <ObsSettingsSection>
        {isLoggedIn && !isFacebook && !isYoutube && (
          <CheckboxInput
            value={updateStreamInfoOnLive}
            onChange={val => CustomizationService.actions.setUpdateStreamInfoOnLive(val)}
            label={$t('Confirm stream title and game before going live')}
            name="stream_info_udpate"
          />
        )}
        <CheckboxInput
          label={$t('Disable hardware acceleration (requires restart)')}
          value={disableHA}
          onChange={disableHardwareAcceleration}
          name="disable_ha"
        />
        <CheckboxInput
          label={$t('Disable live streaming features (Recording Only mode)')}
          value={recordingMode}
          onChange={RecordingModeService.actions.setRecordingMode}
        />

        <div className="actions">
          <div className="input-container">
            <button className="button button--default" onClick={restartStreamlabelsSession}>
              {$t('Restart Stream Labels')}
            </button>
          </div>
        </div>
      </ObsSettingsSection>

      <ObsSettingsSection>
        <div className="actions">
          <div className="input-container">
            <button className="button button--default" onClick={configureDefaults}>
              {$t('Configure Default Devices')}
            </button>
          </div>
          <div className="input-container">
            <Tooltip title={$t('OBS is not installed')} disabled={obsInstalled}>
              <button
                className="button button--default"
                disabled={!obsInstalled}
                onClick={importFromObs}
              >
                {$t('OBS Import')}
              </button>
            </Tooltip>
          </div>
        </div>
      </ObsSettingsSection>
    </>
  );
}
