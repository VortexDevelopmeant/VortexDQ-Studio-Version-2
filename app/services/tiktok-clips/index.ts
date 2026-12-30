import crypto from 'crypto';
import path from 'path';
import * as remote from '@electron/remote';
import { ObjectSchema } from 'realm';
import { Service } from 'services/core';
import { $t } from 'services/i18n';
import { PlatformAuthError, requestJson } from 'services/platform-auth/request';
import { RealmObject } from 'services/realm';
import { readEncryptedFile, writeEncryptedFile } from 'util/encrypted-file';
import { ILoopbackSignIn, listenForSignIn } from 'util/loopback-sign-in';
import { VORTEXDQ_SITE } from 'util/vortexdq-api';
import { fetchUser, sendDraft, TikTokError } from './upload';

/** See `server/tiktok`: it has the secret of our app */
const SERVER = `${VORTEXDQ_SITE}/studio/tiktok`;
/** The address registered with TikTok, which has to match exactly. Kick uses the same port. */
const REDIRECT = { port: 17595, host: 'localhost' as const, path: '/callback/' };
const SCOPES = ['user.info.basic', 'video.upload'];

interface ITokens {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

interface ISaved {
  refreshToken: string;
  name: string;
  avatar: string;
}

class TikTokClipsState extends RealmObject {
  /** Empty when no account is connected */
  name: string;
  avatar: string;
  isConnected: boolean;
  isConnecting: boolean;
  isSending: boolean;
  /** 0 to 1 */
  progress: number;

  static schema: ObjectSchema = {
    name: 'TikTokClipsState',
    properties: {
      name: { type: 'string', default: '' },
      avatar: { type: 'string', default: '' },
      isConnected: { type: 'bool', default: false },
      isConnecting: { type: 'bool', default: false },
      isSending: { type: 'bool', default: false },
      progress: { type: 'double', default: 0 },
    },
  };
}

TikTokClipsState.register();

/**
 * Sends finished clips to the drafts of the user's own TikTok account. They edit, describe and post
 * the clip in TikTok. Nothing is sent without a click on that one clip.
 *
 * This has nothing to do with going live on TikTok, which uses a stream key.
 */
export class TikTokClipsService extends Service {
  state = TikTokClipsState.inject();

  private saved: ISaved | null = null;
  private access: { token: string; until: number } | null = null;
  private pending: ILoopbackSignIn | null = null;

  init() {
    super.init();
    this.saved = readEncryptedFile<ISaved>(this.file);
    this.showAccount();
  }

  /** Whether TikTok lets everybody connect, or only the test accounts of VortexDQ */
  async getSetup() {
    const { client_key, approved } = await requestJson<{ client_key: string; approved: boolean }>(
      `${SERVER}/client`,
      {},
    );
    return { clientKey: client_key, isApproved: approved };
  }

  /** @returns false if the user cancelled */
  async connect(): Promise<boolean> {
    // Clicking again starts over, in case the browser tab was closed
    await this.pending?.cancel();
    const { clientKey } = await this.explain(() => this.getSetup());
    if (!clientKey) throw new Error($t('TikTok is not ready yet. Try again later.'));

    const callback = await listenForSignIn(REDIRECT);
    this.pending = callback;
    this.setState({ isConnecting: true });
    try {
      // TikTok wants the challenge in hex, unlike others
      const verifier = crypto.randomBytes(32).toString('hex');
      const query = new URLSearchParams({
        client_key: clientKey,
        response_type: 'code',
        scope: SCOPES.join(','),
        redirect_uri: callback.redirectUri,
        state: callback.state,
        code_challenge: crypto.createHash('sha256').update(verifier).digest('hex'),
        code_challenge_method: 'S256',
      });
      await remote.shell.openExternal(`https://www.tiktok.com/v2/auth/authorize/?${query}`);
      const code = await callback.code;
      if (!code) return false;

      return await this.explain(async () => {
        const tokens = await this.requestTokens({
          code,
          grant_type: 'authorization_code',
          code_verifier: verifier,
        });
        if (!tokens.refresh_token) throw new TikTokError('refused', 'no refresh token');
        // People can untick a permission on TikTok's page
        if (tokens.scope && !tokens.scope.split(',').includes('video.upload')) {
          throw new TikTokError('permission');
        }
        const user = await fetchUser(tokens.access_token);
        this.save({ refreshToken: tokens.refresh_token, ...user });
        return true;
      });
    } finally {
      callback.cancel();
      if (this.pending === callback) {
        this.pending = null;
        this.setState({ isConnecting: false });
      }
    }
  }

  cancelConnect() {
    this.pending?.cancel();
  }

  async disconnect() {
    const token = await this.getToken().catch((): string => null);
    this.save(null);
    this.access = null;
    if (!token) return;
    await requestJson(`${SERVER}/revoke`, { form: { token } }).catch((e: unknown) =>
      console.warn('TikTok could not be told about disconnecting', e),
    );
  }

  /** Sends one video that the user picked */
  async send(file: string) {
    if (this.state.isSending) throw new Error($t('Another clip is being sent to TikTok.'));
    if (path.extname(file).toLowerCase() !== '.mp4') throw new Error($t('Choose an MP4 video.'));
    this.setState({ isSending: true, progress: 0 });
    let shown = 0;
    try {
      await this.explain(async () =>
        sendDraft(await this.getToken(), file, part => {
          if (part - shown < 0.01 && part < 1) return;
          shown = part;
          this.setState({ progress: part });
        }),
      );
    } finally {
      this.setState({ isSending: false, progress: 0 });
    }
  }

  private get file() {
    return path.join(remote.app.getPath('userData'), 'tiktok');
  }

  private save(saved: ISaved | null) {
    this.saved = saved;
    writeEncryptedFile(this.file, saved);
    this.showAccount();
  }

  private showAccount() {
    this.setState({
      isConnected: !!this.saved,
      name: this.saved?.name ?? '',
      avatar: this.saved?.avatar ?? '',
    });
  }

  private async requestTokens(form: Dictionary<string>) {
    const tokens = await requestJson<ITokens>(`${SERVER}/token`, { form });
    // A minute early, so it does not end while it is used
    const seconds = (tokens.expires_in ?? 3600) - 60;
    this.access = { token: tokens.access_token, until: Date.now() + seconds * 1000 };
    return tokens;
  }

  private async getToken() {
    if (!this.saved) throw new TikTokError('signed-out');
    if (this.access && this.access.until > Date.now()) return this.access.token;
    try {
      const tokens = await this.requestTokens({
        grant_type: 'refresh_token',
        refresh_token: this.saved.refreshToken,
      });
      if (tokens.refresh_token) this.save({ ...this.saved, refreshToken: tokens.refresh_token });
      return tokens.access_token;
    } catch (e: unknown) {
      if (e instanceof PlatformAuthError && [400, 401].includes(e.status)) {
        throw new TikTokError('signed-out');
      }
      throw e;
    }
  }

  /** Turns what went wrong into something the user can do something about */
  private async explain<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e: unknown) {
      console.warn('TikTok clips:', e);
      if (!(e instanceof TikTokError)) {
        throw new Error($t('TikTok can not be reached. Check your internet and try again.'));
      }
      if (e.problem === 'signed-out') this.save(null);
      const texts = {
        'too-big': $t('This video is too big for TikTok. Make it shorter first.'),
        'too-many': $t(
          'TikTok takes 5 drafts a day. Post or delete the ones in your TikTok inbox, or try again tomorrow.',
        ),
        'signed-out': $t('Connect your TikTok account again.'),
        permission: $t(
          'TikTok did not give permission to add drafts. Connect again, and leave everything ticked.',
        ),
        refused: $t('TikTok did not take the video. Try again, or with another clip.'),
      };
      throw new Error(texts[e.problem]);
    }
  }

  private setState(patch: Partial<TikTokClipsState>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }
}
