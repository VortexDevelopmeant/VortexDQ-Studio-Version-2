import React from 'react';
import cx from 'classnames';
import { $t } from 'services/i18n';
import { Services } from 'components-react/service-provider';
import styles from './Common.m.less';
import { BrandMark, IOnboardingStepProps } from './Onboarding';
import Translate from 'components-react/shared/Translate';
import { VortexdqSignIn } from 'components-react/shared/VortexdqSignIn';

export function Splash(p: IOnboardingStepProps) {
  const { OnboardingV2Service, RecordingModeService } = Services;

  function startRecordingMode() {
    RecordingModeService.actions.setRecordingMode(true);
    RecordingModeService.actions.setUpRecordingFirstTimeSetup();
    OnboardingV2Service.actions.takeStep();
  }

  function login() {
    // To account for backtracking
    RecordingModeService.actions.setRecordingMode(false);
    OnboardingV2Service.actions.takeStep();
  }

  return (
    <div className={cx(styles.splash, styles.stepContainer)}>
      <BrandMark />
      <div className={styles.darkBoxLarge}>
        <h1>{$t('Welcome to VortexDQ Studio')}</h1>
        <span className={styles.splashSubtitle}>
          {$t(
            'Log in with your VortexDQ account to stream, and to bring guests into your show with a link.',
          )}
        </span>
        <VortexdqSignIn className={styles.bigButton} onSignedIn={login} />
      </div>
      <span className={styles.splashCtaSecondary}>
        <Translate message="Just looking to record? <link>Start here</link>">
          <a onClick={startRecordingMode} slot="link" />
        </Translate>
      </span>
    </div>
  );
}
