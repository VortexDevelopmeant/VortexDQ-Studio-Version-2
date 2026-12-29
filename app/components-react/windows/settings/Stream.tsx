import React, { useEffect, useMemo, useState } from 'react';
import { $t } from '../../../services/i18n';
import { ICustomStreamDestination } from '../../../services/settings/streaming';
import { EStreamingState } from '../../../services/streaming';
import { getPlatformService, TPlatform } from '../../../services/platforms';
import { canLinkPlatform } from 'services/platform-auth/clients';
import cloneDeep from 'lodash/cloneDeep';
import namingHelpers from '../../../util/NamingHelpers';
import { Services } from '../../service-provider';
import { ObsGenericSettingsForm, ObsSettingsSection } from './ObsSettings';
import styles from './Stream.m.less';
import cx from 'classnames';
import { Button, message } from 'antd';
import PlatformLogo from '../../shared/PlatformLogo';
import { initStore, useController } from '../../hooks/zustand';
import { useVuex } from 'components-react/hooks';
import * as remote from '@electron/remote';
import { InstagramEditStreamInfo } from '../go-live/platforms/InstagramEditStreamInfo';
import { IInstagramStartStreamOptions } from 'services/platforms/instagram';
import { metadata } from 'components-react/shared/inputs/metadata';
import FormFactory, { TInputValue } from 'components-react/shared/inputs/FormFactory';
import Form from 'components-react/shared/inputs/Form';
import { useRealmObject } from 'components-react/hooks/realm';
import { useSubscription } from 'components-react/hooks/useSubscription';
import Tooltip from 'components-react/shared/Tooltip';
import { useVortexdqAccount, VortexdqSignIn } from 'components-react/shared/VortexdqSignIn';
import { VORTEXDQ_SITE } from 'util/vortexdq-api';
import ConnectButton from 'components-react/shared/ConnectButton';
import { Observable } from 'rxjs';

/** The accounts that can be linked while no other account is */
const FIRST_PLATFORMS: TPlatform[] = ['youtube', 'twitch'];
if (canLinkPlatform('kick')) FIRST_PLATFORMS.splice(1, 0, 'kick');

function censorWord(str: string) {
  if (str.length < 3) return str;
  return str[0] + '*'.repeat(str.length - 2) + str.slice(-1);
}

function censorEmail(str: string) {
  const parts = str.split('@');
  return censorWord(parts[0]) + '@' + censorWord(parts[1]);
}

class StreamSettingsController {
  store = initStore({
    // false = edit mode off
    // true = add custom destination mode
    // number = edit custom destination mode where number is the index of the destination
    editCustomDestMode: false as boolean | number,

    // form data
    customDestForm: {
      name: '',
      url: '',
      streamKey: '',
      enabled: false,
    } as ICustomStreamDestination,
  });

  private get streamSettingsService() {
    return Services.StreamSettingsService;
  }
  private get streamingService() {
    return Services.StreamingService;
  }

  editCustomDest(ind: number) {
    this.store.setState(s => {
      s.customDestForm = cloneDeep(this.customDestinations[ind]);
      s.editCustomDestMode = ind;
    });
  }

  addCustomDest() {
    const name: string = this.suggestCustomDestName();
    this.store.setState(s => {
      s.customDestForm = {
        name,
        streamKey: '',
        url: '',
        enabled: false,
      };
      s.editCustomDestMode = true;
    });
  }

  removeCustomDest(ind: number) {
    const destinations = cloneDeep(this.customDestinations);
    destinations.splice(ind, 1);
    this.streamSettingsService.setGoLiveSettings({ customDestinations: destinations });
  }

  stopEditing() {
    this.store.update('editCustomDestMode', false);
  }

  updateCustomDestForm(updatedFields: Partial<ICustomStreamDestination>) {
    this.store.setState(s => {
      s.customDestForm = { ...s.customDestForm, ...updatedFields };
    });
  }

  private fixUrl() {
    // add "/" to the end of url string
    this.store.setState(s => {
      if (
        s.customDestForm.streamKey &&
        s.customDestForm.url.charAt(s.customDestForm.url.length - 1) !== '/'
      ) {
        s.customDestForm.url += '/';
      }
    });
  }

  get formValues() {
    return {
      url: this.store.customDestForm.url,
      streamKey: this.store.customDestForm.streamKey || '',
      name: this.store.customDestForm.name,
    };
  }

  get streamingView() {
    return this.streamingService.views;
  }

  get customDestinations() {
    return this.streamingView.savedSettings.customDestinations;
  }

  async saveCustomDest() {
    if (!this.store.customDestForm.url.includes('?')) {
      // if the url contains parameters, don't add a trailing /
      this.fixUrl();
    }

    const destinations = cloneDeep(this.customDestinations);
    const isUpdateMode = typeof this.store.editCustomDestMode === 'number';
    if (isUpdateMode) {
      const ind = this.store.editCustomDestMode as number;
      // preserve destination display setting or set to horizontal by default
      const display = destinations[ind]?.display ?? 'horizontal';
      destinations.splice(ind, 1, { ...this.store.customDestForm, display });
    } else {
      // set display to horizontal by default
      destinations.push({ ...this.store.customDestForm, display: 'horizontal' });
    }
    this.streamSettingsService.setGoLiveSettings({ customDestinations: destinations });
    this.stopEditing();
  }

  private suggestCustomDestName() {
    const destinations = this.customDestinations;
    return namingHelpers.suggestName($t('Destination'), (name: string) =>
      destinations.find(dest => dest.name === name),
    );
  }
}

export const StreamSettingsCtx = React.createContext<StreamSettingsController | null>(null);

function useStreamSettings() {
  return useController(StreamSettingsCtx);
}

/**
 * A root component for StreamSettings
 */
export function StreamSettings() {
  const controller = useMemo(() => new StreamSettingsController(), []);
  const { StreamingService, StreamSettingsService, UserService, DualOutputService } = Services;

  const {
    canEditSettings,
    protectedModeEnabled,
    needToShowWarning,
    platforms,
    isLoggedIn,
  } = useVuex(() => ({
    canEditSettings: Services.StreamingService.state.streamingStatus === EStreamingState.Offline,
    protectedModeEnabled: Services.StreamSettingsService.protectedModeEnabled,
    needToShowWarning: UserService.isLoggedIn && !StreamSettingsService.protectedModeEnabled,
    platforms: StreamingService.views.allPlatforms,
    isLoggedIn: UserService.isLoggedIn,
  }));

  // Show a message when the user has unlinked/linked their account on web
  useSubscription(
    UserService.refreshedLinkedAccounts as Observable<{ success: boolean; message: string }>,
    (res: { success: boolean; message: string }) => {
      const doShowMessage = () => {
        message.config({
          duration: 6,
          maxCount: 1,
        });

        if (res.success) {
          message.success(res.message);
        } else {
          message.error(res.message);
        }
      };

      /*
       * Since the settings window pops out anyways (presumably because of
       * using `message` make sure it is at least on the right page, as opposed
       * to in an infinite loading blank window state.
       */
      doShowMessage();
    },
  );

  function disableProtectedMode() {
    // Custom ingest streams to the server url and stream key the user enters, so the OBS context
    // has to be `rtmp_custom`. With `rtmp_common` OBS resolves the ingest from the `service` left
    // behind by the last protected mode stream, so the primary platform's server silently replaces
    // the custom one.
    StreamSettingsService.actions.setSettings({
      protectedModeEnabled: false,
      streamType: 'rtmp_custom',
    });

    if (DualOutputService.views.dualOutputMode) {
      DualOutputService.actions.setDualOutputModeIfPossible(false, true);
    }
  }

  function enableProtectedMode() {
    StreamSettingsService.actions.setSettings({
      protectedModeEnabled: true,
      // TODO: BE fix to verify, maybe the stream key should not be cleared here?
      key: '',
      streamType: 'rtmp_common',
    });
  }

  return (
    <StreamSettingsCtx.Provider value={controller}>
      <div className={styles.section}>
        {/* account info */}
        {protectedModeEnabled && (
          <div className={styles.protectedMode}>
            <h2>{$t('VortexDQ account')}</h2>
            <AccountBlock />
            <div className={styles.streamHeaderWrapper}>
              <h2 style={{ flex: 1 }}>{$t('Stream Destinations')}</h2>
            </div>
            {platforms.map(platform => (
              <Platform key={platform} platform={platform} />
            ))}

            <CustomDestinationList />

            {canEditSettings && (
              <div>
                <Tooltip
                  title="Stream to a single custom ingest without any linked platforms. Add a custom destination to multistream to a custom RTMP."
                  lightShadow
                  placement="topLeft"
                >
                  <a
                    className={styles.customDest}
                    onClick={disableProtectedMode}
                    style={{ marginBottom: '10px' }}
                  >
                    {$t('Stream to custom ingest')}
                  </a>
                  <i
                    className="icon-information"
                    style={{ marginLeft: '7px', fontWeight: 'unset' }}
                  />
                </Tooltip>
              </div>
            )}
          </div>
        )}

        {/* WARNING messages */}
        {!canEditSettings && (
          <div className="section section--warning">
            {$t("You can not change these settings when you're live")}
          </div>
        )}
        {needToShowWarning && (
          <div className="section section--info">
            <b>{$t('Warning')}: </b>
            {$t(
              'Streaming to a custom ingest is advanced functionality. Multistreaming is disabled while streaming to a custom ingest and some features may stop working as expected. Switch to recommended settings to multistream to a custom RTMP destination.',
            )}
            <br />
            <br />

            {canEditSettings && (
              <Button onClick={enableProtectedMode}>{$t('Use recommended settings')}</Button>
            )}
          </div>
        )}

        {!protectedModeEnabled && (
          <>
            <h2>{$t('VortexDQ account')}</h2>
            <AccountBlock />
          </>
        )}

        {/* Nothing is linked yet: this is where the first account is connected */}
        {!isLoggedIn && (
          <>
            <h2>{$t('Stream Destinations')}</h2>
            <p>
              {$t(
                'Connect YouTube, Kick or Twitch to stream to several platforms at once. After that you can add TikTok and others here with a stream key. Connecting clears the stream key below.',
              )}
            </p>
            {FIRST_PLATFORMS.map(platform => (
              <Platform key={platform} platform={platform} />
            ))}
            {canEditSettings && <h2>{$t('Or stream to one platform with a stream key')}</h2>}
          </>
        )}

        {/* OBS settings */}
        {!protectedModeEnabled && canEditSettings && <ObsGenericSettingsForm page="Stream" />}

        {isLoggedIn && <AutoOptimizerSettings />}
      </div>
    </StreamSettingsCtx.Provider>
  );
}

function AutoOptimizerSettings() {
  const [resetting, setResetting] = useState(false);

  async function resetAutoOptimizer() {
    setResetting(true);
    try {
      const reset = await Services.AutoOptimizerService.actions.return.resetPromptState();
      if (!reset) {
        message.warning($t('Auto Optimizer is already in progress. Try again after it finishes.'));
        return;
      }
      message.success($t('Auto Optimizer can be offered the next time you go live.'));
    } catch (error: unknown) {
      message.error($t('Could not reset Auto Optimizer. Please try again.'));
    } finally {
      setResetting(false);
    }
  }

  return (
    <ObsSettingsSection title={$t('Auto Optimizer')} style={{ paddingBottom: 32 }}>
      <p>
        {$t(
          'Allow Auto Optimizer to be offered again the next time you go live. This does not change your current stream settings.',
        )}
      </p>
      <Button
        data-name="reset-auto-optimizer"
        loading={resetting}
        disabled={resetting}
        onClick={resetAutoOptimizer}
      >
        {$t('Run Auto Optimizer Again')}
      </Button>
    </ObsSettingsSection>
  );
}

function AccountBlock() {
  const { signedIn, name, email } = useVortexdqAccount();

  return (
    <div className={cx('section flex', styles.targetCard, styles.section)}>
      <div className={styles.targetData}>
        {signedIn ? <b>{email ? censorEmail(email) : name}</b> : <VortexdqSignIn />}
      </div>
      {signedIn && (
        <a
          style={{ marginLeft: 'auto', fontWeight: 400, textDecoration: 'underline' }}
          onClick={() => remote.shell.openExternal(`${VORTEXDQ_SITE}/forgot-password`)}
        >
          {$t('Update Password')}
        </a>
      )}
    </div>
  );
}

/**
 * Renders a Platform placeholder
 */
function Platform(p: { platform: TPlatform }) {
  const platform = p.platform;
  const { UserService, StreamingService, InstagramService } = Services;

  const { instagramSettings, canEditSettings } = useVuex(() => ({
    instagramSettings: InstagramService.state.settings,
    canEditSettings: StreamingService.views.streamingStatus === EStreamingState.Offline,
  }));

  const isMerged = StreamingService.views.isPlatformLinked(platform);
  const platformObj = UserService.state.auth?.platforms[platform];
  const username = platformObj?.username;
  const platformName = useMemo(() => getPlatformService(platform).displayName, []);
  const shouldShowConnectBtn = !isMerged && canEditSettings;
  const shouldShowUnlinkBtn = isMerged && canEditSettings;

  function platformUnlink(platform: TPlatform) {
    getPlatformService(platform).unlink();
  }

  /*
   * TODO: don't really see much value in having Instagram text boxes here, since
   * user needs to re-enter stream key every time they go live anyways, makes code brittle,
   * but since we're adding it, might as well make other small changes to make it look better
   */
  const isInstagram = platform === 'instagram';
  const [showInstagramFields, setShowInstagramFields] = useState(isInstagram && isMerged);
  const shouldShowUsername = !isInstagram;

  useEffect(() => {
    if (isInstagram && isMerged) {
      setShowInstagramFields(true);
    }
  }, [isInstagram, isMerged]);

  const usernameOrBlank = shouldShowUsername ? (
    <>
      <br />
      {username}
      <br />
    </>
  ) : (
    ''
  );

  const instagramUnlink = () => {
    // 1. reset stream key and url after unlinking if the user chooses to re-link immediately
    updateInstagramSettings({ title: '', streamKey: '', streamUrl: '' });
    // 2. hide extra fields
    setShowInstagramFields(false);
    // 3. unlink platform
    platformUnlink(platform);
  };

  const updateInstagramSettings = (newSettings: IInstagramStartStreamOptions) => {
    InstagramService.actions.updateSettings(newSettings);
  };

  const ExtraFieldsSection = () => {
    if (isInstagram && showInstagramFields) {
      return (
        <div className={cx(styles.extraFieldsSection)}>
          <InstagramEditStreamInfo
            onChange={updateInstagramSettings}
            value={instagramSettings}
            layoutMode="singlePlatform"
            isStreamSettingsWindow
          />
        </div>
      );
    }
    return null;
  };

  return (
    <div className={cx('section', styles.section)}>
      <div className={styles.targetCard}>
        <PlatformLogo
          className={cx(styles.targetLogo, {
            [styles.youtube]: platform === 'youtube',
            [styles.twitter]: platform === 'twitter',
          })}
          size={36}
          platform={platform}
        />

        <div className={styles.targetData}>
          <span className={styles.targetType}>{platformName}</span>
          {isMerged ? (
            <span className={styles.targetName}>{usernameOrBlank}</span>
          ) : (
            <>
              <br />
              <span className={styles.targetName} style={{ opacity: '0.5' }}>
                {$t('unlinked')}
              </span>
              <br />
            </>
          )}
        </div>

        <div style={{ marginLeft: 'auto' }}>
          {shouldShowConnectBtn && <ConnectButton platform={platform} />}
          {shouldShowUnlinkBtn && (
            <Button
              data-name={`${platform}Unlink`}
              danger
              onClick={() => (isInstagram ? instagramUnlink() : platformUnlink(platform))}
            >
              {$t('Unlink')}
            </Button>
          )}
        </div>
      </div>

      <ExtraFieldsSection />
    </div>
  );
}

/**
 * Renders a custom destinations list
 */
function CustomDestinationList() {
  const { addCustomDest, store } = useStreamSettings();

  const editCustomDestMode = store.useState(s => s.editCustomDestMode);
  const { customDestinations } = useVuex(() => ({
    customDestinations: Services.StreamingService.views.savedSettings.customDestinations,
  }));

  const destinations = customDestinations;
  const isEditMode = editCustomDestMode !== false;
  const shouldShowAddForm = editCustomDestMode === true;
  const canAddMoreDestinations = destinations.length < 5;

  return (
    <div className={styles.customDestinations}>
      <div className={styles.targetCardsWrapper}>
        {destinations.map((dest, ind) => (
          <CustomDestination key={ind} ind={ind} destination={dest} />
        ))}
      </div>
      {!isEditMode && canAddMoreDestinations && (
        <a className={styles.addDestinationBtn} onClick={() => addCustomDest()}>
          <i className={cx('fa fa-plus', styles.plus)} />
          <span>{$t('Add Custom Destination')}</span>
        </a>
      )}
      <p>
        {$t(
          'You can multistream to Kick, Facebook, Instagram, TikTok, X, Trovo, DLive and Rumble with the server address and stream key they give you.',
        )}
      </p>
      {!canAddMoreDestinations && <p>{$t('Maximum custom destinations has been added')}</p>}
      {shouldShowAddForm && <CustomDestForm />}
    </div>
  );
}

/**
 * Renders a single custom destination
 */
function CustomDestination(p: { destination: ICustomStreamDestination; ind: number }) {
  const { removeCustomDest, editCustomDest, store } = useStreamSettings();
  const editCustomDestMode = store.useState(s => s.editCustomDestMode);
  const isEditMode = editCustomDestMode === p.ind;
  return (
    <div className={cx('section', 'flex--column', styles.section)}>
      <div className={styles.targetCard}>
        <i className={cx(styles.targetLogo, 'fa fa-globe')} />

        <div className={cx({ [styles.targetData]: isEditMode })}>
          <span className={styles.targetType}>{p.destination.name}</span> <br />
          <span className={styles.targetName}>{p.destination.url}</span>
          <br />
        </div>

        <div style={{ marginLeft: 'auto' }}>
          {!isEditMode && (
            <div>
              <i
                className={cx('fa fa-trash', styles.actionIcon)}
                onClick={() => removeCustomDest(p.ind)}
              />
              <i
                className={cx('fa fa-pen', styles.actionIcon)}
                onClick={() => editCustomDest(p.ind)}
              />
            </div>
          )}
        </div>
      </div>
      {isEditMode && <CustomDestForm />}
    </div>
  );
}

/**
 * Renders an ADD/EDIT form for the custom destination
 */
function CustomDestForm() {
  const { saveCustomDest, stopEditing, updateCustomDestForm, store } = useStreamSettings();
  const customDestForm = store.useState(s => s.customDestForm);
  const formValues = {
    url: customDestForm.url,
    streamKey: customDestForm.streamKey || '',
    name: customDestForm.name,
  };

  const urlValidator = {
    message: $t(
      'Please connect platforms directly from VortexDQ Studio instead of adding Multistream as a custom destination',
    ),
    pattern: /^(?!.*streamlabs\.com).*/,
  };

  const meta = {
    name: metadata.text({ label: $t('Name'), required: true }),
    url: metadata.text({
      label: 'URL',
      rules: [urlValidator, { required: true }],
    }),
    streamKey: metadata.text({ label: $t('Stream Key'), isPassword: true }),
  };

  function editField(key: string) {
    return (value: TInputValue) => {
      updateCustomDestForm({ [key]: value });
    };
  }

  return (
    <FormFactory
      metadata={meta}
      values={formValues}
      name="customDestForm"
      onChange={editField}
      onSubmit={saveCustomDest}
      onCancel={stopEditing}
    />
  );
}
