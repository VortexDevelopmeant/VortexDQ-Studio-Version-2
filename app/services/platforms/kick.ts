import { InheritMutations, Inject, mutation } from '../core';
import { BasePlatformService } from './base-platform';
import {
  IGame,
  IPlatformRequest,
  IPlatformService,
  IPlatformState,
  TPlatform,
  TPlatformCapability,
  TMultichatFeature,
} from './index';
import { StreamError, throwStreamError } from '../streaming/stream-error';
import { PlatformAuthError, requestJson } from '../platform-auth/request';
import { kickIngest } from './kick-ingest';
import { IGoLiveSettings } from '../streaming';
import { TOutputOrientation } from 'services/restream';
import { IVideo } from 'obs-studio-node';
import { TDisplayType } from 'services/settings-v2';
import { I18nService } from 'services/i18n';
import { getDefined } from 'util/properties-type-guards';
import { WindowsService } from 'services/windows';
import { DiagnosticsService } from 'services/diagnostics';

const API = 'https://api.kick.com/public';

interface IKickCategory {
  id: number;
  name: string;
  thumbnail: string;
}

/** What Kick answers about the user's own channel */
interface IKickChannel {
  slug: string;
  stream_title: string;
  category?: IKickCategory;
  /** Holds the address and key only when the user allowed that */
  stream?: { url?: string; key?: string; is_live: boolean; viewer_count: number };
}

interface IKickServiceState extends IPlatformState {
  settings: IKickStartStreamSettings;
  ingest: string;
  chatUrl: string;
  channelName: string;
  gameName: string;
}

interface IKickStartStreamSettings {
  title: string;
  game: string;
  gameName?: string;
  video?: IVideo;
  mode?: TOutputOrientation;
}

export interface IKickStartStreamOptions {
  title: string;
  game: string;
  gameName?: string;
}

interface IKickRequestHeaders extends Dictionary<string> {
  Accept: string;
  'Content-Type': string;
  Authorization: string;
}

@InheritMutations()
export class KickService
  extends BasePlatformService<IKickServiceState>
  implements IPlatformService {
  static initialState: IKickServiceState = {
    ...BasePlatformService.initialState,
    settings: {
      title: '',
      mode: 'landscape',
      game: '',
      gameName: '',
    },
    ingest: '',
    chatUrl: '',
    channelName: '',
    gameName: '',
  };

  @Inject() windowsService: WindowsService;
  @Inject() diagnosticsService: DiagnosticsService;

  readonly apiBase = '';
  readonly domain = 'https://kick.com';
  readonly platform = 'kick';
  readonly displayName = 'Kick';
  readonly capabilities = new Set<TPlatformCapability>([
    'title',
    'chat',
    'game',
    'viewerCount',
    'streamlabels',
  ]);
  readonly multichatFeatures = new Set<TMultichatFeature>([
    'view-stream',
    'refresh-chat',
    'chat-streaming',
  ]);

  authWindowOptions: Electron.BrowserWindowConstructorOptions = {
    width: 600,
    height: 800,
  };

  private get oauthToken() {
    return this.userService.views.state.auth?.platforms?.kick?.token;
  }

  async setupStreamShiftStream(goLiveSettings: IGoLiveSettings): Promise<void> {
    const settings = goLiveSettings.streamShiftSettings;

    if (settings && !settings.is_live) {
      console.error('Stream Shift Error: Kick is not live');
      this.postNotification('Stream Shift Error: Kick is not live');
      return;
    }

    const channel = await this.fetchChannel();
    this.UPDATE_STREAM_SETTINGS({
      title: settings?.stream_title ?? channel.stream_title,
      game: settings?.game_id ?? String(channel.category?.id ?? ''),
    });
    this.SET_GAME_NAME(settings?.game_name ?? channel.category?.name ?? '');

    if (settings?.chat_url) {
      this.SET_CHAT_URL(settings.chat_url);
    }

    this.setPlatformContext('kick');
  }

  async beforeGoLive(goLiveSettings: IGoLiveSettings, context: TDisplayType) {
    const kickSettings = getDefined(goLiveSettings.platforms.kick);

    if (goLiveSettings.streamShift && this.streamingService.views.shouldSwitchStreams) {
      await this.setupStreamShiftStream(goLiveSettings);
      return;
    }

    const { server, key } = await this.prepareStream(kickSettings);
    this.SET_INGEST(server);
    this.SET_STREAM_KEY(key);

    if (!this.streamingService.views.isMultiplatformMode) {
      this.streamSettingsService.setSettings({ key, server, streamType: 'rtmp_custom' }, context);
    }

    this.SET_STREAM_SETTINGS(kickSettings);
    this.setPlatformContext('kick');
  }

  async afterStopStream(): Promise<void> {
    // Kick ends the stream by itself when the video stops
    this.SET_INGEST('');
    this.SET_STREAM_KEY('');
  }

  fetchNewToken(): Promise<void> {
    return this.userService.refreshPlatformToken('kick');
  }

  /** Asks Kick, with a new access token when the old one has expired */
  private async requestKick<T>(path: string, method = 'GET', json?: object): Promise<T> {
    const send = () =>
      requestJson<T>(`${API}${path}`, {
        method,
        json,
        headers: { Authorization: `Bearer ${this.oauthToken}` },
      });
    try {
      return await send();
    } catch (e: unknown) {
      if ((e as PlatformAuthError).status !== 401) throw e;
      await this.fetchNewToken();
      return send();
    }
  }

  private throwKickError(
    e: unknown,
    type: 'KICK_START_STREAM_FAILED' | 'PLATFORM_REQUEST_FAILED',
  ): never {
    if (e instanceof StreamError) throw e;
    const { status, message } = e as PlatformAuthError;
    const details = { status, statusText: message, platform: 'kick' as TPlatform };
    // Without the right permissions, connecting the account again is what helps
    const isDenied = status === 401 || status === 403;
    return throwStreamError(isDenied ? 'KICK_SCOPE_OUTDATED' : type, details, message);
  }

  private async fetchChannel(): Promise<IKickChannel> {
    const { data } = await this.requestKick<{ data?: IKickChannel[] }>('/v1/channels');
    const channel = data?.[0];
    if (!channel) throw new PlatformAuthError('Kick did not send the channel');
    this.SET_CHANNEL_NAME(channel.slug);
    return channel;
  }

  /** Sets the title and category, and gets the address to stream to */
  private async prepareStream(options: IKickStartStreamOptions) {
    try {
      await this.updateChannel(options);
      const { stream } = await this.fetchChannel();
      if (!stream?.key || !stream.url) {
        throwStreamError('KICK_STREAM_KEY_MISSING', {
          status: 418,
          statusText: 'Kick did not send a stream key',
          platform: 'kick',
        });
      }
      return { server: kickIngest(stream.url), key: stream.key };
    } catch (e: unknown) {
      return this.throwKickError(e, 'KICK_START_STREAM_FAILED');
    }
  }

  private async updateChannel({ title, game }: IKickStartStreamOptions) {
    const changes: { stream_title?: string; category_id?: number } = {};
    if (title?.trim()) changes.stream_title = title.trim();
    if (Number(game)) changes.category_id = Number(game);
    if (Object.keys(changes).length) await this.requestKick('/v1/channels', 'PATCH', changes);
  }

  async searchGames(searchString: string): Promise<IGame[]> {
    // Kick does not search for less than three letters
    const name = searchString?.trim().slice(0, 100) ?? '';
    if (name.length < 3) return [];
    try {
      const { data } = await this.requestKick<{ data?: IKickCategory[] }>(
        `/v2/categories?limit=25&name=${encodeURIComponent(name)}`,
      );
      return (data ?? []).map(game => ({
        id: String(game.id),
        name: game.name,
        image: game.thumbnail,
      }));
    } catch (e: unknown) {
      console.error('Could not search Kick categories', e);
      return [];
    }
  }

  async fetchGame(name: string): Promise<IGame> {
    const defaultGame: IGame = { id: '', name: '', image: '' };

    // Don't attempt to search for an empty game name
    // Note: on app start, there will not be a game selected yet
    if (!name || name === '') return Promise.resolve(defaultGame);

    const games = await this.searchGames(name);
    return games && games.length > 0 ? games[0] : defaultGame;
  }

  setGameInfo({ gameId, gameName }: { gameId: string; gameName: string }) {
    this.UPDATE_STREAM_SETTINGS({ game: gameId, gameName });
    this.SET_GAME_NAME(gameName);
  }

  /**
   * prepopulate channel info and save it to the store
   */
  async prepopulateInfo(): Promise<void> {
    try {
      const channel = await this.fetchChannel();
      this.UPDATE_STREAM_SETTINGS({
        title: channel.stream_title,
        game: String(channel.category?.id ?? ''),
      });
      this.SET_GAME_NAME(channel.category?.name ?? '');
    } catch (e: unknown) {
      this.throwKickError(e, 'PLATFORM_REQUEST_FAILED');
    }
    this.SET_PREPOPULATED(true);
  }

  async putChannelInfo(settings: IKickStartStreamOptions): Promise<void> {
    try {
      await this.updateChannel(settings);
      const channel = await this.fetchChannel();
      this.SET_STREAM_SETTINGS(settings);
      this.SET_GAME_NAME(channel.category?.name ?? '');
    } catch (e: unknown) {
      this.throwKickError(e, 'PLATFORM_REQUEST_FAILED');
    }
  }

  async fetchViewerCount(): Promise<number> {
    const { stream } = await this.fetchChannel();
    return stream?.viewer_count ?? 0;
  }

  getHeaders(req: IPlatformRequest, useToken?: string | boolean): IKickRequestHeaders {
    return {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.oauthToken}`,
    };
  }

  /** Signing in goes through `PlatformAuthService` */
  get authUrl() {
    return '';
  }

  get mergeUrl(): string {
    return '';
  }

  get multichatEnabled(): boolean {
    return true;
  }

  get chatUrl(): string {
    return this.state.chatUrl !== ''
      ? this.state.chatUrl
      : `${this.domain}/popout/${this.state.channelName}/chat`;
  }

  get dashboardUrl(): string {
    return `https://dashboard.${this.domain.split('//')[1]}/stream`;
  }

  get streamPageUrl(): string {
    return `${this.domain}/${this.state.channelName}`;
  }

  get locale(): string {
    return I18nService.instance.state.locale;
  }

  @mutation()
  SET_INGEST(ingest: string) {
    this.state.ingest = ingest;
  }

  @mutation()
  SET_CHAT_URL(chatUrl: string) {
    this.state.chatUrl = chatUrl;
  }

  @mutation()
  SET_CHANNEL_NAME(channelName: string) {
    this.state.channelName = channelName;
  }

  @mutation()
  SET_GAME_NAME(gameName: string) {
    this.state.gameName = gameName;
    // also mirror into settings so it survives into savedSettings, which clones
    // state.settings rather than reading the top-level state
    this.state.settings = { ...this.state.settings, gameName };
  }
}
