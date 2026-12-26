import React, { CSSProperties, useCallback, useState } from 'react';
import { Button } from 'antd';
import * as remote from '@electron/remote';
import { Services } from 'components-react/service-provider';
import { useRealmObject } from 'components-react/hooks/realm';
import { $t } from 'services/i18n';
import { VORTEXDQ_SITE } from 'util/vortexdq-api';

/** The VortexDQ account the user is signed in with, and a way to sign in. */
export function useVortexdqAccount() {
  const { VortexdqAccountService } = Services;
  const { signedIn, signingIn, name, email } = useRealmObject(VortexdqAccountService.state);
  const [error, setError] = useState('');

  const signIn = useCallback(async (): Promise<boolean> => {
    setError('');
    try {
      return await VortexdqAccountService.actions.return.signIn();
    } catch (e: unknown) {
      console.error('VortexDQ sign-in failed', e);
      setError($t('Signing in did not work. Check your internet connection and try again.'));
      return false;
    }
  }, []);

  return { signedIn, signingIn, name, email, error, signIn };
}

export function VortexdqSignIn(p: {
  onSignedIn?: () => void;
  className?: string;
  style?: CSSProperties;
}) {
  const { signedIn, signingIn, name, error, signIn } = useVortexdqAccount();

  async function onClick() {
    if (signedIn || (await signIn())) p.onSignedIn?.();
  }

  return (
    <>
      <Button
        type="primary"
        className={p.className}
        style={p.style}
        onClick={onClick}
        data-name="vortexdq-sign-in"
      >
        {signedIn ? $t('Continue as %{name}', { name }) : $t('Log in with VortexDQ')}
        {!signedIn && <i className="icon-pop-out-2" style={{ marginLeft: 8 }} />}
      </Button>
      {signingIn && (
        <span>{$t('Finish signing in in your browser. Click the button to start again.')}</span>
      )}
      {error && <span style={{ color: 'var(--warning)' }}>{error}</span>}
      {!signedIn && (
        <a onClick={() => remote.shell.openExternal(`${VORTEXDQ_SITE}/register`)}>
          {$t('Create a VortexDQ account')}
        </a>
      )}
    </>
  );
}
