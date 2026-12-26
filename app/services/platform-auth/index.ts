import https from 'https';
import path from 'path';
import * as remote from '@electron/remote';
import { AppService } from 'app-services';
import { Inject, Service } from 'services/core';
import type { IPlatformAuth } from 'services/platforms';
import { readEncryptedFile, writeEncryptedFile } from 'util/encrypted-file';
import { createPkcePair, ILoopbackSignIn, listenForSignIn } from 'util/loopback-sign-in';
import {
  canLinkPlatform,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  TLinkablePlatform,
  TWITCH_CLIENT_ID,
} from './clients';

/** The address registered with Twitch, which has to match exactly */
const TWITCH_REDIRECT_PORT = 17593;

const TWITCH_SCOPES = [
  'channel:read:stream_key',
  'channel:manage:broadcast',
  'channel:manage:polls',
  // chat
  'user:read:chat',
  'user:write:chat',
  // alerts
  'moderator:read:followers',
  'channel:read:subscriptions',
  'bits:read',
];

const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube'];

interface ITokens {
  access_token: string;
  refresh_token?: string;
}

interface IOAuthSite {
  clientId: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  authorizeParams: Dictionary<string>;
  tokenParams: Dictionary<string>;
  listen: () => Promise<ILoopbackSignIn>;
}

export class PlatformAuthError extends Error {
  constructor(message: string, public status = 0) {
    super(message);
    this.name = 'PlatformAuthError';
  }
}

/**
 * Links the user's Twitch and YouTube accounts. Studio talks to Twitch and Google directly, no
 * VortexDQ server sees these tokens. The user signs in in their own browser.
 *
 * Refresh tokens stay in this service, encrypted on disk. Access tokens go into `UserService`,
 * where the platform services expect them.
 */
export class PlatformAuthService extends Service {
  @Inject() private appService: AppService;

  private refreshTokens: Partial<Record<TLinkablePlatform, string>> = {};
  private refreshing: Partial<Record<TLinkablePlatform, Promise<string>>> = {};
  private pending: ILoopbackSignIn | null = null;

  init() {
    super.init();
    this.refreshTokens =
      readEncryptedFile<PlatformAuthService['refreshTokens']>(this.filePath) ?? {};
  }

  /** @returns the linked account, or null if the user cancelled */
  async link(platform: TLinkablePlatform): Promise<IPlatformAuth | null> {
    if (!canLinkPlatform(platform)) {
      throw new PlatformAuthError(`${platform} sign-in is not set up in this build`);
    }

    // Clicking again starts over, in case the browser tab was closed
    this.pending?.cancel();

    const site = this.getSite(platform);
    const { verifier, challenge } = createPkcePair();
    const callback = await site.listen();
    this.pending = callback;

    try {
      const query = new URLSearchParams({
        client_id: site.clientId,
        redirect_uri: callback.redirectUri,
        response_type: 'code',
        scope: site.scopes.join(' '),
        state: callback.state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        ...site.authorizeParams,
      });
      await remote.shell.openExternal(`${site.authorizeUrl}?${query}`);

      const code = await callback.code;
      if (!code) return null;

      const tokens = await this.requestTokens(site, {
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: callback.redirectUri,
      });
      if (!tokens.refresh_token) throw new PlatformAuthError('No refresh token was issued');

      const account = await this.fetchAccount(platform, tokens.access_token);
      this.setRefreshToken(platform, tokens.refresh_token);
      return { ...account, type: platform, token: tokens.access_token };
    } finally {
      callback.cancel();
      if (this.pending === callback) this.pending = null;
    }
  }

  /**
   * Gets a new access token. Rejects with a `PlatformAuthError` that has a 400 or 401 status if
   * the user has to link the account again.
   */
  refresh(platform: TLinkablePlatform): Promise<string> {
    // Twitch refresh tokens work once, so two refreshes at the same time would unlink the account
    this.refreshing[platform] ??= this.requestRefresh(platform).finally(() => {
      delete this.refreshing[platform];
    });
    return this.refreshing[platform];
  }

  forget(platform: TLinkablePlatform) {
    this.setRefreshToken(platform, undefined);
  }

  forgetAll() {
    this.refreshTokens = {};
    writeEncryptedFile(this.filePath, null);
  }

  private async requestRefresh(platform: TLinkablePlatform): Promise<string> {
    const refreshToken = this.refreshTokens[platform];
    if (!refreshToken) throw new PlatformAuthError(`${platform} is not linked`, 401);

    const tokens = await this.requestTokens(this.getSite(platform), {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    // The account may have been unlinked while we were waiting. Google keeps the old token.
    if (tokens.refresh_token && this.refreshTokens[platform] === refreshToken) {
      this.setRefreshToken(platform, tokens.refresh_token);
    }
    return tokens.access_token;
  }

  private getSite(platform: TLinkablePlatform): IOAuthSite {
    if (platform === 'twitch') {
      return {
        clientId: TWITCH_CLIENT_ID,
        authorizeUrl: 'https://id.twitch.tv/oauth2/authorize',
        tokenUrl: 'https://id.twitch.tv/oauth2/token',
        scopes: TWITCH_SCOPES,
        authorizeParams: { force_verify: 'true' },
        tokenParams: {},
        listen: () => listenForSignIn({ port: TWITCH_REDIRECT_PORT, host: 'localhost', path: '/' }),
      };
    }

    return {
      clientId: GOOGLE_CLIENT_ID,
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scopes: YOUTUBE_SCOPES,
      // Without these Google leaves out the refresh token for someone who linked before
      authorizeParams: { access_type: 'offline', prompt: 'consent select_account' },
      tokenParams: { client_secret: GOOGLE_CLIENT_SECRET },
      listen: () => listenForSignIn(),
    };
  }

  private requestTokens(site: IOAuthSite, params: Dictionary<string>): Promise<ITokens> {
    return requestJson<ITokens>(site.tokenUrl, {
      form: { client_id: site.clientId, ...site.tokenParams, ...params },
    });
  }

  private async fetchAccount(
    platform: TLinkablePlatform,
    token: string,
  ): Promise<{ id: string; username: string }> {
    const headers = { Authorization: `Bearer ${token}` };

    if (platform === 'twitch') {
      const { data } = await requestJson<{ data: { id: string; login: string }[] }>(
        'https://api.twitch.tv/helix/users',
        { headers: { ...headers, 'Client-Id': TWITCH_CLIENT_ID } },
      );
      return { id: data[0].id, username: data[0].login };
    }

    const { items } = await requestJson<{ items?: { id: string; snippet: { title: string } }[] }>(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
      { headers },
    );
    if (!items?.length) throw new PlatformAuthError('This Google account has no YouTube channel');
    return { id: items[0].id, username: items[0].snippet.title };
  }

  private setRefreshToken(platform: TLinkablePlatform, token?: string) {
    if (token) {
      this.refreshTokens[platform] = token;
    } else {
      delete this.refreshTokens[platform];
    }
    const isEmpty = !Object.keys(this.refreshTokens).length;
    writeEncryptedFile(this.filePath, isEmpty ? null : this.refreshTokens);
  }

  private get filePath() {
    return path.join(this.appService.appDataDirectory, 'platform-accounts.bin');
  }
}

/** Goes through Node, because the token addresses do not accept requests from web pages */
function requestJson<T>(
  url: string,
  options: { headers?: Dictionary<string>; form?: Dictionary<string> },
): Promise<T> {
  const body = options.form && new URLSearchParams(options.form).toString();
  const headers = { ...options.headers };
  if (body) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    headers['Content-Length'] = String(Buffer.byteLength(body));
  }

  return new Promise((resolve, reject) => {
    const request = https.request(new URL(url), { headers, method: body ? 'POST' : 'GET' }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => (text += chunk));
      res.on('error', reject);
      res.on('end', () => {
        let result: any = null;
        try {
          result = JSON.parse(text);
        } catch (e: unknown) {
          // An error page, reported through the status below
        }
        if (res.statusCode === 200 && result) {
          resolve(result);
        } else {
          // The answer can name the reason, but never holds a token when the request failed
          const reason = result?.message || result?.error_description || result?.error?.message;
          reject(new PlatformAuthError(reason || `Status ${res.statusCode}`, res.statusCode));
        }
      });
    });
    request.setTimeout(20 * 1000, () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
    request.end(body);
  });
}
