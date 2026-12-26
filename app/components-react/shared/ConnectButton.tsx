import { Button } from 'antd';
import React, { useCallback } from 'react';
import { $t } from 'services/i18n';
import { EPlatformCallResult, externalAuthPlatforms, TPlatform } from 'services/platforms';
import { canLinkPlatform } from 'services/platform-auth/clients';
import styles from './ConnectButton.m.less';
import cx from 'classnames';
import { Services } from 'components-react/service-provider';
import { alertAsync } from 'components-react/modals';
import { EAuthProcessState } from 'services/user';
import { useVuex } from 'components-react/hooks';

interface IConnectButtonProps {
  platform: TPlatform;
  className?: string;
  onClick?: () => void;
}

export default function ConnectButton(p: IConnectButtonProps) {
  const { UserService, InstagramService, WindowsService, StreamSettingsService } = Services;

  const { isLoading, authInProgress } = useVuex(() => ({
    isLoading: UserService.state.authProcessState === EAuthProcessState.Loading,
    authInProgress: UserService.state.authProcessState === EAuthProcessState.InProgress,
    instagramSettings: InstagramService.state.settings,
  }));

  const isAvailable = p.platform === 'instagram' || canLinkPlatform(p.platform);

  const platformMergeInline = useCallback(async (platform: TPlatform) => {
    const mode = externalAuthPlatforms.includes(platform) ? 'external' : 'internal';

    await UserService.actions.return.startAuth(platform, mode, true).then(res => {
      WindowsService.actions.setWindowOnTop('child');
      if (res === EPlatformCallResult.Error) {
        alertAsync(
          $t('The account could not be connected. Check your internet connection and try again.'),
        );
        return;
      }
      if (res === EPlatformCallResult.Cancelled) return;
      if (res === EPlatformCallResult.TwitchTwoFactor) {
        alertAsync(
          $t(
            'Twitch requires two factor authentication to be enabled on your account in order to stream to Twitch. Please enable two factor authentication and try again.',
          ),
        );
        return;
      }

      StreamSettingsService.actions.setSettings({ protectedModeEnabled: true });
    });
  }, []);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      e.stopPropagation();
      if (p.platform === 'instagram') {
        UserService.actions.return.startAuth('instagram', 'internal', true);
      } else {
        platformMergeInline(p.platform);
      }
    },
    [p.platform, platformMergeInline],
  );

  return (
    <Button
      onClick={handleClick}
      className={cx(p?.className, { [styles.tiktokConnectBtn]: p.platform === 'tiktok' })}
      disabled={isLoading || authInProgress || !isAvailable}
      title={isAvailable ? undefined : $t('Not available in this build of VortexDQ Studio')}
      style={{
        backgroundColor: `var(--${p.platform})`,
        borderColor: 'transparent',
        color: ['instagram', 'kick', 'patreon'].includes(p.platform) ? 'black' : 'inherit',
      }}
    >
      {$t('Connect')}
    </Button>
  );
}
