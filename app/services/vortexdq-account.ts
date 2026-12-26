import path from 'path';
import * as remote from '@electron/remote';
import { ObjectSchema } from 'realm';
import { Subject } from 'rxjs';
import { AppService } from 'app-services';
import { Inject, Service } from 'services/core';
import { RealmObject } from 'services/realm';
import Utils from 'services/utils';
import { readEncryptedFile, writeEncryptedFile } from 'util/encrypted-file';
import { createPkcePair, listenForSignIn } from 'util/loopback-sign-in';
import { VORTEXDQ_API, vortexdqApi, VortexdqApiError } from 'util/vortexdq-api';

const CLIENT_ID = 'vortexdq-studio';
const REFRESH_MARGIN = 2 * 60 * 1000;

interface ITokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
}

interface IProfile {
  id: string;
  email?: string;
  displayName?: string;
}

interface ISession {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds */
  expiresAt: number;
  profile: IProfile;
}

class VortexdqAccountState extends RealmObject {
  signedIn: boolean;
  signingIn: boolean;
  name: string;
  email: string;

  static schema: ObjectSchema = {
    name: 'VortexdqAccountState',
    properties: {
      signedIn: { type: 'bool', default: false },
      signingIn: { type: 'bool', default: false },
      name: { type: 'string', default: '' },
      email: { type: 'string', default: '' },
    },
  };
}

VortexdqAccountState.register();

/**
 * The VortexDQ account the user is signed in with.
 *
 * Sign-in happens in the user's own browser on vortexdq.com (OAuth authorization code with
 * PKCE), and comes back to a short-lived server on this computer. Tokens stay in the worker
 * process: only whether someone is signed in, and as who, is shared with the UI.
 *
 * This is separate from `UserService`, which models an account with linked streaming platforms.
 */
export class VortexdqAccountService extends Service {
  @Inject() private appService: AppService;

  state = VortexdqAccountState.inject();

  signedIn = new Subject<void>();
  signedOut = new Subject<void>();

  private session: ISession | null = null;
  private refreshing: Promise<string> | null = null;
  private cancelPending: (() => void) | null = null;

  init() {
    super.init();
    this.session = this.loadSession();
    this.publishState();

    // Find out early if the session was ended on the website
    if (this.session) {
      this.getAccessToken().catch((e: unknown) =>
        console.warn('Could not refresh the VortexDQ session', e),
      );
    }
  }

  /**
   * Opens vortexdq.com in the browser and waits for the user to sign in.
   * @returns whether the user is now signed in
   */
  async signIn(): Promise<boolean> {
    // Clicking again starts over, in case the browser tab was closed
    this.cancelSignIn();
    this.setState({ signingIn: true });

    const { verifier, challenge } = createPkcePair();
    const callback = await listenForSignIn();
    this.cancelPending = callback.cancel;

    try {
      const query = new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: callback.redirectUri,
        state: callback.state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      });
      await remote.shell.openExternal(`${VORTEXDQ_API}/auth/authorize?${query}`);

      const code = await callback.code;
      if (!code) return false;

      const tokens = await vortexdqApi<ITokenResponse>('auth/token', {
        json: {
          code,
          grant_type: 'authorization_code',
          code_verifier: verifier,
          redirect_uri: callback.redirectUri,
        },
      });
      const profile = await vortexdqApi<IProfile>('users/me', { token: tokens.accessToken });

      this.setSession(this.toSession(tokens, profile));
      this.focusApp();
      this.signedIn.next();
      return true;
    } finally {
      callback.cancel();
      if (this.cancelPending === callback.cancel) {
        this.cancelPending = null;
        this.setState({ signingIn: false });
      }
    }
  }

  cancelSignIn() {
    if (this.cancelPending) this.cancelPending();
  }

  async signOut() {
    const session = this.session;
    if (!session) return;

    this.endSession();

    try {
      await vortexdqApi('auth/logout', {
        token: session.accessToken,
        json: { refreshToken: session.refreshToken },
      });
    } catch (e: unknown) {
      console.warn('Signed out on this computer, but vortexdq.com could not be told', e);
    }
  }

  /**
   * Returns a valid access token. Rejects if nobody is signed in or the session has ended.
   * Only for use by other services: tokens must not be sent to UI windows.
   */
  getAccessToken(): Promise<string> {
    if (!this.session) return Promise.reject(new VortexdqApiError('Not signed in', 401));

    if (this.session.expiresAt - Date.now() > REFRESH_MARGIN) {
      return Promise.resolve(this.session.accessToken);
    }

    // Refreshing replaces both tokens, so two refreshes at once would end the session
    this.refreshing ??= this.refresh(this.session).finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async refresh(session: ISession): Promise<string> {
    try {
      const tokens = await vortexdqApi<ITokenResponse>('auth/refresh', {
        json: { refreshToken: session.refreshToken },
      });

      // The user signed out or switched accounts while we were waiting
      if (this.session !== session) throw new VortexdqApiError('Not signed in', 401);

      this.setSession(this.toSession(tokens, session.profile));
      return tokens.accessToken;
    } catch (e: unknown) {
      const rejected =
        e instanceof VortexdqApiError && (e.status === 401 || e.code === 'invalid_grant');
      if (rejected && this.session === session) this.endSession();
      throw e;
    }
  }

  private toSession(tokens: ITokenResponse, profile: IProfile): ISession {
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: new Date(tokens.expiresAt).getTime(),
      profile: { id: profile.id, email: profile.email, displayName: profile.displayName },
    };
  }

  private setSession(session: ISession) {
    this.session = session;
    this.saveSession();
    this.publishState();
  }

  private endSession() {
    this.session = null;
    this.saveSession();
    this.publishState();
    this.signedOut.next();
  }

  private publishState() {
    const profile = this.session?.profile;
    this.setState({
      signedIn: !!this.session,
      name: profile?.displayName || profile?.email || '',
      email: profile?.email || '',
    });
  }

  private setState(patch: Partial<VortexdqAccountState>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }

  private focusApp() {
    Utils.getMainWindow()?.show();
  }

  private get sessionPath() {
    return path.join(this.appService.appDataDirectory, 'vortexdq-account.bin');
  }

  private saveSession() {
    writeEncryptedFile(this.sessionPath, this.session);
  }

  private loadSession(): ISession | null {
    const session = readEncryptedFile<ISession>(this.sessionPath);
    return session?.accessToken && session.refreshToken && session.profile ? session : null;
  }
}
