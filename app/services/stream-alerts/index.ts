import { ObjectSchema } from 'realm';
import { Subject } from 'rxjs';
import { Inject, InitAfter, Service } from 'services/core';
import { $t } from 'services/i18n';
import { platformAuthorizedRequest } from 'services/platforms/utils';
import { YoutubeService } from 'services/platforms/youtube';
import { RealmObject } from 'services/realm';
import type { IRecentEvent } from 'services/recent-events';
import { SceneCollectionsService } from 'services/scene-collections';
import { ScenesService } from 'services/scenes';
import { SourcesService } from 'services/sources';
import { EStreamingState, StreamingService } from 'services/streaming';
import { UserService } from 'services/user';
import { WebsocketService } from 'services/websocket';
import { WindowsService } from 'services/windows';
import { IEventSubEvent, IEventSubSubscription, TwitchEventSub } from './event-sub';
import { KickChat } from './kick-chat';
import { TKickEvent } from './kick-events';
import { IChatMessage } from 'services/chat-tools/rules';
import { OVERLAY_KINDS, TOverlayKind } from './overlay-page';
import { OverlayServer } from './overlay-server';
import { TYoutubeChatEvent, YoutubeChat } from './youtube-chat';

const SETTINGS_STORAGE = 'VortexdqStudioAlerts';
const PAUSE_BETWEEN_ALERTS = 700;
const MAX_QUEUE = 50;

export type TAlertType = 'follow' | 'subscription' | 'gift' | 'bits' | 'superchat' | 'raid';

export interface IAlertTypeSettings {
  type: string;
  enabled: boolean;
  /** Can hold {name}, {amount} and {months} */
  text: string;
}

export interface IAlertSettings {
  types: IAlertTypeSettings[];
  /** Files on this computer. Empty for no image and the standard sound. */
  image: string;
  sound: string;
  /** 0 to 1 */
  volume: number;
  /** Seconds */
  duration: number;
  accent: string;
}

interface IAlert {
  type: TAlertType;
  name: string;
  /** A number, or money the way the platform writes it */
  amount?: number | string;
  months?: number;
  message?: string;
}

function twitchRole(badges: { set_id: string }[] | undefined) {
  const has = (id: string) => (badges ?? []).some(badge => badge.set_id === id);
  if (has('broadcaster')) return 'streamer';
  return has('moderator') || has('lead_moderator') ? 'mod' : '';
}

class AlertTypeInfo extends RealmObject {
  static schema: ObjectSchema = {
    name: 'AlertTypeInfo',
    embedded: true,
    properties: { type: 'string', enabled: 'bool', text: 'string' },
  };
}

AlertTypeInfo.register();

class StreamAlertsState extends RealmObject {
  /** Whether events from Twitch are coming in */
  connected: boolean;
  /** Why YouTube chat stopped during this stream, empty if it did not */
  youtubeProblem: string;
  paused: boolean;
  types: IAlertTypeSettings[];
  image: string;
  sound: string;
  volume: number;
  duration: number;
  accent: string;

  static schema: ObjectSchema = {
    name: 'StreamAlertsState',
    properties: {
      connected: { type: 'bool', default: false },
      youtubeProblem: { type: 'string', default: '' },
      paused: { type: 'bool', default: false },
      types: { type: 'list', objectType: 'AlertTypeInfo', default: [] as AlertTypeInfo[] },
      image: { type: 'string', default: '' },
      sound: { type: 'string', default: '' },
      volume: { type: 'double', default: 0.7 },
      duration: { type: 'double', default: 6 },
      accent: { type: 'string', default: '#2ff59f' },
    },
  };
}

StreamAlertsState.register();

/**
 * Alerts and chat on the stream, without a server in between: Twitch sends events straight to
 * Studio, YouTube is asked for them while live, Kick sends them through vortexdq.com, and Studio draws them with browser sources that
 * load a page from this computer. The chat holds all platforms, each message with its logo.
 *
 * Events also go to the Mini Feed, in the format `RecentEventsService` already understands.
 */
@InitAfter('SceneCollectionsService')
export class StreamAlertsService extends Service {
  @Inject() private userService: UserService;
  @Inject() private websocketService: WebsocketService;
  @Inject() private scenesService: ScenesService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private sceneCollectionsService: SceneCollectionsService;
  @Inject() private windowsService: WindowsService;
  @Inject() private streamingService: StreamingService;
  @Inject() private youtubeService: YoutubeService;

  state = StreamAlertsState.inject();

  /** Someone wrote something, on any platform */
  chatMessage = new Subject<void>();
  /** A donation, raid or gift */
  bigEvent = new Subject<void>();
  /** The song widget has played this one */
  songEnded = new Subject<string>();
  /** Reads every message first. Says false when it should not be on the stream. */
  chatFilter: ((message: IChatMessage) => boolean) | null = null;
  /** What each widget shows now, for when its page is loaded again */
  private widgets = new Map<TOverlayKind, object>();

  private settings: IAlertSettings;
  private queue: IAlert[] = [];
  private showing = 0;
  private alertId = 0;
  /** The Twitch account events are coming in for */
  private channelId = '';

  private server = new OverlayServer(
    () => this.settings,
    kind => [
      { event: 'look', data: { accent: this.settings.accent } },
      ...(this.widgets.has(kind) ? [{ event: 'widget', data: this.widgets.get(kind) }] : []),
    ],
    id => this.songEnded.next(id),
  );

  private eventSub = new TwitchEventSub((subscription, sessionId) =>
    platformAuthorizedRequest('twitch', {
      url: 'https://api.twitch.tv/helix/eventsub/subscriptions',
      method: 'POST',
      body: JSON.stringify({
        ...subscription,
        transport: { method: 'websocket', session_id: sessionId },
      }),
    }),
  );

  private youtubeChat = new YoutubeChat(url => platformAuthorizedRequest('youtube', url));
  private kickChat = new KickChat(
    () => this.userService.state.auth?.platforms.kick?.token ?? '',
    () => this.userService.refreshPlatformToken('kick'),
  );
  /** The Kick account events are coming in for */
  private kickId = '';
  /** The YouTube broadcast that is being followed */
  private broadcastId = '';

  init() {
    super.init();
    this.settings = this.loadSettings();
    this.setState(this.settings);

    this.eventSub.events.subscribe(event => this.handleEvent(event));
    this.eventSub.connected.subscribe(connected => this.setState({ connected }));

    this.userService.userLoginFinished.subscribe(() => this.updateConnection());
    this.userService.platformAuthUpdated.subscribe(() => this.updateConnection());
    this.userService.userLogout.subscribe(() => this.updateConnection());
    this.updateConnection();
    this.kickChat.events.subscribe(event => this.handleKickEvent(event));

    this.youtubeChat.events.subscribe(event => this.handleYoutubeEvent(event));
    this.youtubeChat.stopped.subscribe(youtubeProblem => this.setState({ youtubeProblem }));
    this.streamingService.streamingStatusChange.subscribe(status => this.followYoutube(status));

    this.server
      .start()
      .then(() => {
        this.updateSources();
        this.sceneCollectionsService.collectionSwitched.subscribe(() => this.updateSources());
      })
      .catch((e: unknown) => console.error('[Alerts] The alert pages could not be started', e));
  }

  showWindow() {
    this.windowsService.showWindow({
      componentName: 'StreamAlerts',
      title: $t('Alerts and Chat'),
      size: { width: 850, height: 720 },
    });
  }

  /* ---------- settings ---------- */

  updateSettings(patch: Partial<IAlertSettings>) {
    this.settings = { ...this.settings, ...patch };
    localStorage.setItem(SETTINGS_STORAGE, JSON.stringify(this.settings));
    this.setState(patch);
    if (patch.accent) {
      OVERLAY_KINDS.forEach(kind => this.server.send(kind, 'look', { accent: patch.accent }));
    }
  }

  updateType(type: string, patch: Partial<IAlertTypeSettings>) {
    this.updateSettings({
      types: this.settings.types.map(item => (item.type === type ? { ...item, ...patch } : item)),
    });
  }

  private loadSettings(): IAlertSettings {
    const defaults: IAlertSettings = {
      types: [
        { type: 'follow', enabled: true, text: $t('{name} is now following') },
        { type: 'subscription', enabled: true, text: $t('{name} subscribed (month {months})') },
        { type: 'gift', enabled: true, text: $t('{name} gifted {amount} subs') },
        { type: 'bits', enabled: true, text: $t('{name} cheered {amount} bits') },
        { type: 'superchat', enabled: true, text: $t('{name} donated {amount}') },
        { type: 'raid', enabled: true, text: $t('{name} raided with {amount} viewers') },
      ],
      image: '',
      sound: '',
      volume: 0.7,
      duration: 6,
      accent: '#2ff59f',
    };
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_STORAGE)) as IAlertSettings | null;
      if (!saved) return defaults;
      return {
        ...defaults,
        ...saved,
        types: defaults.types.map(
          item => saved.types?.find(other => other.type === item.type) ?? item,
        ),
      };
    } catch (e: unknown) {
      return defaults;
    }
  }

  private setState(patch: Partial<StreamAlertsState>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }

  /* ---------- sources ---------- */

  addToScene(kind: TOverlayKind) {
    const scene = this.scenesService.views.activeScene;
    if (!scene) return;

    const { name, ...size } = {
      alerts: { name: $t('Stream Alerts'), width: 900, height: 500 },
      chat: { name: $t('Stream Chat'), width: 420, height: 700 },
      top: { name: $t('Top Chatters'), width: 420, height: 320 },
      giveaway: { name: $t('Giveaway'), width: 600, height: 240 },
      countdown: { name: $t('Countdown'), width: 600, height: 240 },
      songs: { name: $t('Song Requests'), width: 480, height: 350 },
      subtitles: { name: $t('Subtitles'), width: 1400, height: 260 },
    }[kind];
    scene.createAndAddSource(this.sourcesService.views.suggestName(name), 'browser_source', {
      ...size,
      url: this.server.getUrl(kind),
      // Puts the alert sound in the mixer and on the stream
      reroute_audio: true,
      shutdown: false,
      restart_when_active: false,
    });
  }

  /** Shows something on a widget, and again whenever its page is loaded */
  showWidget(kind: TOverlayKind, data: object) {
    this.widgets.set(kind, data);
    this.server.send(kind, 'widget', data);
  }

  /** Saved sources hold the port of another session, or the key of another computer */
  private updateSources() {
    this.sourcesService.views.getSourcesByType('browser_source').forEach(source => {
      const { url } = source.getSettings();
      const kind = OverlayServer.parseUrl(url);
      if (kind && url !== this.server.getUrl(kind)) {
        source.updateSettings({ url: this.server.getUrl(kind) });
      }
    });
  }

  /* ---------- alert queue ---------- */

  test(type: string) {
    this.enqueue(
      {
        type: type as TAlertType,
        name: 'VortexDQ',
        amount: { gift: 5, superchat: '$5.00' }[type] ?? 100,
        months: 3,
        message: ['subscription', 'bits', 'superchat'].includes(type)
          ? $t('This is a test message')
          : '',
      },
      true,
    );
  }

  repeat(event: IRecentEvent) {
    this.enqueue(
      {
        type: (event.gifter ? 'gift' : event.type) as TAlertType,
        name: event.gifter || event.from || event.name,
        amount:
          event.type === 'superchat' ? event.amount : Number(event.amount) || event.raiders || 1,
        months: event.months,
        message: event.message,
      },
      true,
    );
  }

  skip() {
    this.server.send('alerts', 'skip', {});
    window.clearTimeout(this.showing);
    this.showing = window.setTimeout(() => this.showNext(), PAUSE_BETWEEN_ALERTS);
  }

  setPaused(paused: boolean) {
    this.setState({ paused });
    if (!paused && !this.showing) this.showNext();
  }

  private enqueue(alert: IAlert, force = false) {
    if (!force && ['gift', 'bits', 'superchat', 'raid'].includes(alert.type)) this.bigEvent.next();
    const type = this.settings.types.find(item => item.type === alert.type);
    if (!type || (!type.enabled && !force)) return;

    // A raid can bring hundreds of follows at once. Nobody wants those for the next hour.
    this.queue = [...this.queue, alert].slice(-MAX_QUEUE);
    if (!this.showing) this.showNext();
  }

  private showNext() {
    this.showing = 0;
    if (this.state.paused || !this.queue.length) return;

    const alert = this.queue.shift();
    const { image, sound, volume, duration, types } = this.settings;
    const milliseconds = duration * 1000;
    this.alertId += 1;

    this.server.send('alerts', 'alert', {
      volume,
      id: this.alertId,
      parts: this.fillText(types.find(item => item.type === alert.type).text, alert),
      note: alert.message || '',
      image: image && '/image',
      sound: sound && '/sound',
      duration: milliseconds,
    });
    this.showing = window.setTimeout(() => this.showNext(), milliseconds + PAUSE_BETWEEN_ALERTS);
  }

  private fillText(text: string, alert: IAlert) {
    const values: Dictionary<string> = {
      name: alert.name,
      amount: String(alert.amount ?? 1),
      months: String(alert.months || 1),
    };
    // Split first, so a name that looks like a placeholder stays a name
    return text
      .split(/(\{(?:name|amount|months)\})/)
      .filter(part => part)
      .map(part => {
        const key = /^\{(\w+)\}$/.exec(part)?.[1];
        return key && key in values ? { text: values[key], name: true } : { text: part };
      });
  }

  /* ---------- chat ---------- */

  /** Where the streamer can write now */
  get channels() {
    return {
      twitch: this.channelId,
      kick: this.kickId,
      youtubeChat: this.broadcastId ? this.youtubeChat.chatId : '',
    };
  }

  private handleChat(message: IChatMessage) {
    if (!message.old) this.chatMessage.next();
    if (this.chatFilter && !this.chatFilter(message)) return;
    const { platform, id, userId, name, parts } = message;
    this.server.send('chat', 'chat', { platform, id, userId, name, parts });
  }

  /* ---------- events from Twitch ---------- */

  private updateConnection() {
    this.updateKick();
    const twitch = this.userService.isLoggedIn && this.userService.state.auth.platforms.twitch;
    const channelId = twitch ? twitch.id : '';

    // The token of a linked account is refreshed every few hours: that is not a new channel
    if (channelId === this.channelId) return;
    this.channelId = channelId;

    if (!channelId) {
      this.queue = [];
      this.eventSub.stop();
      return;
    }

    const channel = { broadcaster_user_id: channelId };
    const reader = { ...channel, user_id: channelId };
    const subscriptions: IEventSubSubscription[] = [
      {
        type: 'channel.follow',
        version: '2',
        condition: { ...channel, moderator_user_id: channelId },
      },
      { type: 'channel.subscribe', version: '1', condition: channel },
      { type: 'channel.subscription.message', version: '1', condition: channel },
      { type: 'channel.subscription.gift', version: '1', condition: channel },
      { type: 'channel.cheer', version: '1', condition: channel },
      { type: 'channel.raid', version: '1', condition: { to_broadcaster_user_id: channelId } },
      { type: 'channel.chat.message', version: '1', condition: reader },
      { type: 'channel.chat.message_delete', version: '1', condition: reader },
      { type: 'channel.chat.clear_user_messages', version: '1', condition: reader },
      { type: 'channel.chat.clear', version: '1', condition: reader },
    ];
    this.eventSub.start(subscriptions);
  }

  private handleEvent({ type, event }: IEventSubEvent) {
    const name = event.is_anonymous ? $t('Anonymous') : event.user_name;

    switch (type) {
      case 'channel.follow':
        this.enqueue({ name, type: 'follow' });
        return this.addToFeed('follow', { name });

      case 'channel.subscribe':
        // Gifted subs arrive here one by one as well, and once together as a gift
        if (event.is_gift) return;
        this.enqueue({ name, type: 'subscription', months: 1 });
        return this.addToFeed('subscription', { name, months: 1, sub_plan: event.tier });

      case 'channel.subscription.message': {
        const months = event.cumulative_months;
        const message = event.message?.text ?? '';
        this.enqueue({ name, months, message, type: 'subscription' });
        return this.addToFeed('subscription', {
          name,
          months,
          message,
          streak_months: event.streak_months ?? undefined,
          sub_plan: event.tier,
        });
      }

      case 'channel.subscription.gift':
        this.enqueue({ name, type: 'gift', amount: event.total });
        return this.addToFeed('subscription', {
          gifter: name,
          name: $t('%{amount} viewers', { amount: event.total }),
          months: 1,
          sub_plan: event.tier,
        });

      case 'channel.cheer':
        this.enqueue({ name, type: 'bits', amount: event.bits, message: event.message });
        return this.addToFeed('bits', {
          name,
          amount: String(event.bits),
          message: event.message,
        });

      case 'channel.raid': {
        const raider = event.from_broadcaster_user_name;
        this.enqueue({ type: 'raid', name: raider, amount: event.viewers });
        return this.addToFeed('raid', { name: raider, raiders: event.viewers });
      }

      case 'channel.chat.message':
        return this.handleChat({
          platform: 'twitch',
          role: twitchRole(event.badges),
          id: event.message_id,
          userId: event.chatter_user_id,
          name: event.chatter_user_name,
          parts: event.message.fragments.map((fragment: any) => ({
            text: fragment.text,
            emote: fragment.emote?.id,
          })),
        });
      case 'channel.chat.message_delete':
        return this.server.send('chat', 'chat-remove', { id: event.message_id });
      case 'channel.chat.clear_user_messages':
        return this.server.send('chat', 'chat-remove', { userId: event.target_user_id });
      case 'channel.chat.clear':
        return this.server.send('chat', 'chat-remove', { all: true });
    }
  }

  /* ---------- events from Kick ---------- */

  private updateKick() {
    const kick = this.userService.isLoggedIn && this.userService.state.auth.platforms.kick;
    const kickId = kick ? kick.id : '';
    if (kickId === this.kickId) return;
    this.kickId = kickId;
    this.kickChat.stop();
    if (kickId) this.kickChat.start();
  }

  private handleKickEvent(event: TKickEvent) {
    const { name } = event;
    switch (event.kind) {
      case 'chat': {
        const { id, userId, parts } = event;
        const role = userId === `kick-${this.kickId}` ? 'streamer' : event.role;
        return this.handleChat({ id, userId, name, parts, role, platform: 'kick' });
      }
      case 'follow':
        this.enqueue({ name, type: 'follow' });
        return this.addToFeed('follow', { name }, 'kick_account');
      case 'subscription': {
        const { months } = event;
        this.enqueue({ name, months, type: 'subscription' });
        return this.addToFeed('subscription', { name, months }, 'kick_account');
      }
      case 'gift': {
        const { amount } = event;
        this.enqueue({ name, amount, type: 'gift' });
        const viewers = $t('%{amount} viewers', { amount });
        return this.addToFeed(
          'subscription',
          { gifter: name, name: viewers, months: 1 },
          'kick_account',
        );
      }
      case 'kicks': {
        const { amount, message } = event;
        this.enqueue({ name, message, type: 'superchat', amount: `${amount} KICKs` });
        return this.addToFeed('kicks', { name, message, amount: String(amount) }, 'kick_account');
      }
    }
  }

  /* ---------- events from YouTube ---------- */

  private followYoutube(status: EStreamingState) {
    if (status === EStreamingState.Live) {
      // Reconnecting reports live again, for the same broadcast
      const { broadcastId } = this.youtubeService.state.settings;
      const isLinked = this.userService.views.linkedPlatforms.includes('youtube');
      const isUsed = this.streamingService.views.enabledPlatforms.includes('youtube');
      if (!broadcastId || !isLinked || !isUsed || broadcastId === this.broadcastId) return;
      this.broadcastId = broadcastId;
      this.setState({ youtubeProblem: '' });
      this.youtubeChat.start(broadcastId);
    } else if (status === EStreamingState.Offline) {
      this.broadcastId = '';
      this.youtubeChat.stop();
    }
  }

  private handleYoutubeEvent(event: TYoutubeChatEvent) {
    switch (event.kind) {
      case 'chat': {
        const { id, userId, name, parts, role, old } = event;
        return this.handleChat({ id, userId, name, parts, role, old, platform: 'youtube' });
      }
      case 'remove-message':
        return this.server.send('chat', 'chat-remove', { id: event.id });
      case 'remove-user':
        return this.server.send('chat', 'chat-remove', { userId: event.userId });
      case 'subscriber':
        this.enqueue({ name: event.name, type: 'follow' });
        return this.addToFeed('follow', { name: event.name }, 'youtube_account');
      case 'superchat': {
        const { name, amount, message } = event;
        this.enqueue({ name, amount, message, type: 'superchat' });
        return this.addToFeed(
          'superchat',
          { name, amount, message, displayString: amount },
          'youtube_account',
        );
      }
      case 'member': {
        const { name, months, message } = event;
        this.enqueue({ name, months, message, type: 'subscription' });
        return this.addToFeed('subscription', { name, months, message }, 'youtube_account');
      }
      case 'gift':
        this.enqueue({ name: event.name, type: 'gift', amount: event.amount });
        return this.addToFeed(
          'subscription',
          {
            gifter: event.name,
            name: $t('%{amount} viewers', { amount: event.amount }),
            months: 1,
          },
          'youtube_account',
        );
    }
  }

  private addToFeed(
    type: 'follow' | 'subscription' | 'bits' | 'raid' | 'superchat' | 'kicks',
    event: Partial<IRecentEvent>,
    account = 'twitch_account',
  ) {
    this.websocketService.socketEvent.next({
      type,
      for: account,
      message: [{ ...event, created_at: new Date().toISOString() } as IRecentEvent],
    });
  }
}
