import { Services } from 'components-react/service-provider';
import { VortexdqSignIn } from 'components-react/shared/VortexdqSignIn';
import cx from 'classnames';
import React from 'react';
import { $t } from 'services/i18n';
import styles from './Common.m.less';
import { Header, IOnboardingStepProps } from './Onboarding';

export function RecordingLogin(p: IOnboardingStepProps) {
  const { OnboardingV2Service } = Services;

  return (
    <div className={cx(styles.recordingLogin, styles.stepContainer)}>
      <Header
        title={$t('Record with guests')}
        description={$t('Log in to invite guests with a link. You can record without an account.')}
      />
      <div className={styles.darkBoxLarge}>
        <VortexdqSignIn
          className={styles.bigButton}
          onSignedIn={() => OnboardingV2Service.actions.takeStep()}
        />
      </div>
    </div>
  );
}
