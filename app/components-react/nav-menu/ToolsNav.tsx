import * as remote from '@electron/remote';
import { Dropdown, Tooltip } from 'antd';
import cx from 'classnames';
import { alertAsync } from 'components-react/modals';
import { AuthModal } from 'components-react/shared/AuthModal';
import DualOutputControls from 'components-react/shared/DualOutputControls';
import { SwitchInput } from 'components-react/shared/inputs';
import { useVortexdqAccount } from 'components-react/shared/VortexdqSignIn';
import MenuItem from 'components-react/shared/MenuItem';
import throttle from 'lodash/throttle';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { $t } from 'services/i18n';
import { ESettingsCategory } from 'services/settings';
import { $i } from 'services/utils';
import { VORTEXDQ_SITE } from 'util/vortexdq-api';
import { useVuex } from '../hooks';
import { useRealmObject } from '../hooks/realm';
import { Services } from '../service-provider';
import ProfileMenu from './ProfileMenu';
import styles from './ToolsNav.m.less';
import HelpTip from 'components-react/shared/HelpTip';
import { EDismissable } from 'services/dismissables';

/**
 * Returns tools nav items (fragment), any modals that must live outside the
 * <Menu> element, and a `contentKey` that changes whenever the fragment's
 * rendered width could change (see useNavCollapse). Called as a hook from
 * NavMenu so that rc-menu's overflow measurement sees individual items rather
 * than an opaque component.
 */
export function useToolsNav() {
  const {
    SettingsService,
    UsageStatisticsService,
    WindowsService,
    TransitionsService,
    DualOutputService,
    StreamingService,
    VortexdqAccountService,
    SourcesService,
    StreamAlertsService,
    ChatToolsService,
    SubtitlesService,
    LiveCamerasService,
    AutoDirectorService,
    AiAgentsService,
    StreamProofService,
  } = Services;

  const { signedIn, name } = useVortexdqAccount();
  const streamProof = useRealmObject(StreamProofService.state).enabled;
  const { dualOutputMode, studioMode, updateStyleBlockers, isRecording } = useVuex(
    () => ({
      dualOutputMode: Services.DualOutputService.views.dualOutputMode,
      studioMode: TransitionsService.views.studioMode,
      updateStyleBlockers: WindowsService.actions.updateStyleBlockers,
      isRecording: StreamingService.views.isRecording,
    }),
    false,
  );

  const [showModal, setShowModal] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);

  // Style blockers hide the native display/chat surfaces so the profile menu and the
  // log-out confirm modal can paint above them. Clearing is debounced by antd's 300ms fade so
  // the native surface doesn't paint over the modal mid-fade.
  const clearBlockersTimeout = useRef<number>();
  useEffect(() => {
    if (showModal || showProfile) {
      window.clearTimeout(clearBlockersTimeout.current);
      updateStyleBlockers('main', true);
      return;
    }
    clearBlockersTimeout.current = window.setTimeout(() => {
      updateStyleBlockers('main', false);
    }, 300);
    return () => window.clearTimeout(clearBlockersTimeout.current);
  }, [showModal, showProfile]);

  useEffect(
    () => () => {
      // Don't leave style blockers engaged if this unmounts while open.
      // The block above will clear the timers.
      updateStyleBlockers('main', false);
    },
    [],
  );

  function openSettingsWindow() {
    SettingsService.actions.showSettings();
  }

  function openHelp() {
    UsageStatisticsService.actions.recordClick('NavMenu', 'help');
    SettingsService.actions.showSettings(ESettingsCategory.GetSupport);
  }

  const openDashboard = useMemo(
    () =>
      throttle(
        async () => {
          UsageStatisticsService.actions.recordClick('NavMenu', 'dashboard');
          try {
            await remote.shell.openExternal(`${VORTEXDQ_SITE}/dashboard`);
          } catch (e: unknown) {
            console.error('Error opening the dashboard', e);
          }
        },
        2000,
        { trailing: false },
      ),
    [],
  );

  const logOut = () => {
    setShowModal(false);
    VortexdqAccountService.actions.signOut();
  };

  const toggleStudioMode = useCallback(() => {
    UsageStatisticsService.actions.recordClick('ToolsNav', 'studio-mode');

    if (DualOutputService.views.dualOutputMode || DualOutputService.views.showBothDisplays) {
      alertAsync({
        type: 'confirm',
        title: $t('Dual Output Enabled'),
        closable: true,
        content: (
          <span>
            {$t(
              'Cannot toggle Studio Mode while in Dual Output Mode. Please disable Dual Output to use Studio Mode.',
            )}
          </span>
        ),
        cancelText: $t('Close'),
        okText: $t('Disable'),
        okButtonProps: { type: 'primary' },
        // NOTE: setDualOutputModeIfPossible reloads the UI, so we can't run
        // TransitionsService.actions.toggleStudioMode() afterwards.
        onOk: () => DualOutputService.actions.return.setDualOutputModeIfPossible(false, true),
        cancelButtonProps: { style: { display: 'inline' } },
      });
      return;
    }

    TransitionsService.actions.toggleStudioMode();
  }, []);

  const items = (
    <>
      <MenuItem
        title={$t('Guests')}
        icon={<i className="icon-team-2" />}
        onClick={() => SourcesService.actions.showGuestCamProperties()}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
        data-testid="nav-guests"
      />

      <MenuItem
        title={$t('Alerts and Chat')}
        icon={<i className="icon-notifications" />}
        onClick={() => StreamAlertsService.actions.showWindow()}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
        data-testid="nav-alerts"
      />

      <MenuItem
        title={$t('Chat Tools')}
        icon={<i className="icon-community" />}
        onClick={() => ChatToolsService.actions.showWindow()}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
        data-testid="nav-chat-tools"
      />

      <MenuItem
        title={$t('Subtitles')}
        icon={<i className="fas fa-closed-captioning" />}
        onClick={() => SubtitlesService.actions.showWindow()}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
        data-testid="nav-subtitles"
      />

      <MenuItem
        title={$t('Cameras and IRL')}
        icon={<i className="icon-webcam" />}
        onClick={() => LiveCamerasService.actions.showWindow()}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
        data-testid="nav-cameras"
      />

      <MenuItem
        title={$t('Auto Director')}
        icon={<i className="icon-ai" />}
        onClick={() => AutoDirectorService.actions.showWindow()}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
        data-testid="nav-director"
      />

      <MenuItem
        title={$t('AI Agents')}
        icon={<i className="fas fa-robot" />}
        onClick={() => AiAgentsService.actions.showWindow()}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
        data-testid="nav-agents"
      />

      <MenuItem
        title={$t('Dual Output')}
        icon={!dualOutputMode && <i className="icon-dual-output" />}
        wrapperClassName={cx(styles.toolsNav, styles.toolsStart)}
      >
        <DualOutputControls
          source="NavMenu"
          type="switch"
          isRecording={isRecording}
          tooltipDisabled
        />
      </MenuItem>

      <MenuItem
        title={
          streamProof
            ? $t(
                'Only you can see Studio now. Screen shares, recordings and other programs can not.',
              )
            : $t(
                'Hide Studio from screen shares, recordings and other programs. You keep seeing it.',
              )
        }
        wrapperClassName={styles.toolsNav}
        icon={
          <i
            className={cx('fas fa-eye-slash', streamProof && styles.toggleActive)}
            onClick={() => StreamProofService.actions.setEnabled(!streamProof)}
          />
        }
        data-testid="nav-stream-proof"
      >
        <SwitchInput
          value={streamProof}
          onChange={(on: boolean) => StreamProofService.actions.setEnabled(on)}
          name="stream-proof-toggle"
          label={$t('Stream Proof')}
          layout="horizontal"
          labelAlign="left"
          nomargin
          skipWrapperAttrs
          className={cx(styles.toggle, streamProof && styles.toggleActive)}
        />
      </MenuItem>

      <MenuItem
        title={$t('Studio Mode')}
        wrapperClassName={styles.toolsNav}
        icon={
          // Both e2e selectors and the mutual-exclusion tests target this glyph,
          // so it stays even though the switch is now the primary control. It
          // gets its own onClick (rather than one on the MenuItem) so clicking
          // it doesn't also bubble into the switch's onChange and cancel out.
          <i
            className={cx('icon-studio-mode-3', studioMode && styles.toggleActive)}
            onClick={toggleStudioMode}
          />
        }
      >
        <SwitchInput
          value={studioMode}
          onChange={toggleStudioMode}
          name="studio-mode-toggle"
          label={$t('Studio Mode')}
          layout="horizontal"
          labelAlign="left"
          nomargin
          skipWrapperAttrs
          className={cx(styles.toggle, studioMode && styles.toggleActive)}
        />
      </MenuItem>

      <MenuItem wrapperClassName={cx(styles.toolsNav, styles.divider)}>
        <hr />
      </MenuItem>

      {signedIn && (
        <MenuItem
          title={$t('Dashboard')}
          icon={<i className="icon-dashboard" />}
          onClick={() => openDashboard()}
          className={cx(styles.compact, styles.iconOnly)}
          wrapperClassName={styles.toolsNav}
        />
      )}

      <MenuItem
        title={$t('Get Help')}
        icon={<i className="icon-question" />}
        onClick={openHelp}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
      />

      <MenuItem
        data-testid="nav-settings"
        title={$t('Settings')}
        icon={<i className="icon-settings" />}
        onClick={openSettingsWindow}
        className={cx(styles.compact, styles.iconOnly)}
        wrapperClassName={styles.toolsNav}
      />

      <MenuItem data-testid="nav-auth" wrapperClassName={styles.toolsNav}>
        <div ref={profileRef} className={styles.userProfileAnchor}>
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            visible={showProfile}
            onVisibleChange={setShowProfile}
            getPopupContainer={() => document.getElementById('mainWrapper') as HTMLElement}
            overlay={
              <ProfileMenu
                onClose={() => setShowProfile(false)}
                onLogOut={() => setShowModal(true)}
              />
            }
          >
            <div>
              <Tooltip
                title={
                  <div className={styles.userProfileTooltip}>{signedIn ? name : $t('Log In')}</div>
                }
                placement="left"
                arrowPointAtCenter
                getPopupContainer={() => profileRef.current as HTMLElement}
              >
                <div className={styles.userProfile}>
                  <img className={styles.userProfileImage} src={$i('images/user.png')} />
                </div>
              </Tooltip>
            </div>
          </Dropdown>
        </div>
      </MenuItem>
    </>
  );

  const modals = (
    <>
      <AuthModal
        title={$t('Confirm')}
        prompt={$t('Are you sure you want to log out %{username}?', { username: name })}
        showModal={showModal}
        handleAuth={logOut}
        handleShowModal={setShowModal}
      />
      <div className={styles.loginTipAnchor}>
        <HelpTip
          title={$t('Login')}
          dismissableKey={EDismissable.LoginPrompt}
          position={{ top: '50%', right: '0' }}
          arrowPosition="right"
          compact
        >
          <div>
            {$t('Log in with your VortexDQ account to bring guests into your show with a link.')}
          </div>
        </HelpTip>
      </div>
    </>
  );

  // Signature of everything that can change this fragment's rendered width,
  // for useNavCollapse to know when to re-measure.
  const contentKey = `${signedIn}|${dualOutputMode}`;

  return { items, modals, contentKey };
}
