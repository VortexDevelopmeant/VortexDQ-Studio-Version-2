import { Services } from 'components-react/service-provider';
import { VortexdqSignIn } from 'components-react/shared/VortexdqSignIn';
import React from 'react';
import { $t } from 'services/i18n';
import styles from './Common.m.less';
import { BrandMark } from './Onboarding';

export function Login() {
  const { OnboardingV2Service } = Services;

  return (
    <div className={styles.stepContainer}>
      <BrandMark />
      <div className={styles.darkBoxLarge}>
        <h1>{$t('Log In')}</h1>
        <span>{$t('Use the same account as on vortexdq.com.')}</span>
        <VortexdqSignIn
          className={styles.bigButton}
          onSignedIn={() => OnboardingV2Service.actions.takeStep()}
        />
      </div>
    </div>
  );
}
