import crypto from 'crypto';
import { ObjectSchema } from 'realm';
import { Subject } from 'rxjs';
import {
  AudioService,
  NotificationsService,
  SceneCollectionsService,
  VortexdqAccountService,
} from 'app-services';
import { E_AUDIO_CHANNELS } from 'services/audio';
import { JsonrpcService } from 'services/api/jsonrpc';
import { InitAfter, Inject, Service } from 'services/core';
import { $t } from 'services/i18n';
import { ENotificationType } from 'services/notifications';
import { RealmObject } from 'services/realm';
import { ScenesService } from 'services/scenes';
import { Source, SourcesService } from 'services/sources';
import { VORTEXDQ_SITE, vortexdqApi } from 'util/vortexdq-api';
import { EMonitoringType } from '../../../obs-api';
import { HostMicrophone } from './microphone';
import { GuestRelay, IRelayMessage } from './relay';
import { GUEST_VIEW_URL, isGuestUrl } from './source-url';

const JOIN_URL = `${VORTEXDQ_SITE}/studio/join`;
const INVITE_LIFETIME = 24 * 60 * 60 * 1000;
/** Media credentials last 12 hours. Guests that reconnect get new ones well before that. */
const CREDENTIALS_MAX_AGE = 6 * 60 * 60 * 1000;
/** Guest names come from the guest, so they are cut off before they are shown anywhere */
const MAX_NAME_LENGTH = 80;
const MAX_WAITING_GUESTS = 20;
/** Guests report every two seconds */
const ACTIVITY_MAX_AGE = 8 * 1000;

/** waiting: asked to join. connecting: let in, no picture yet. live: sending. */
export type TGuestStatus = 'waiting' | 'connecting' | 'live' | 'offline';

export interface IGuestInvite {
  id: string;
  url: string;
  expiresAt: number;
  /** Name of the guest who used the link. Each link works for one guest. */
  usedBy: string;
}

export interface IGuest {
  id: string;
  name: string;
  status: TGuestStatus;
  visible: boolean;
  sourceId: string;
}

interface IStreamCredentials {
  stream: string;
  publishToken: string;
  readToken: string;
  issuedAt: number;
}

interface IGuestActivity {
  screen: boolean;
  motion: number;
  receivedAt: number;
}

interface IGuestConnection extends IGuest {
  inviteId: string;
  requestId: string;
  notificationId?: number;
  credentials?: IStreamCredentials;
}

class GuestInviteInfo extends RealmObject {
  static schema: ObjectSchema = {
    name: 'GuestInviteInfo',
    embedded: true,
    properties: {
      id: 'string',
      url: 'string',
      expiresAt: 'double',
      usedBy: { type: 'string', default: '' },
    },
  };
}

GuestInviteInfo.register();

class GuestInfo extends RealmObject {
  static schema: ObjectSchema = {
    name: 'GuestInfo',
    embedded: true,
    properties: {
      id: 'string',
      name: 'string',
      status: 'string',
      visible: { type: 'bool', default: false },
      sourceId: { type: 'string', default: '' },
    },
  };
}

GuestInfo.register();

class GuestCamServiceState extends RealmObject {
  connected: boolean;
  invites: IGuestInvite[];
  guests: IGuest[];
  /** Whether guests hear the host's microphone */
  micEnabled: boolean;
  micDeviceId: string;
  micError: boolean;

  static schema: ObjectSchema = {
    name: 'GuestCamServiceState',
    properties: {
      connected: { type: 'bool', default: false },
      invites: { type: 'list', objectType: 'GuestInviteInfo', default: [] as GuestInviteInfo[] },
      guests: { type: 'list', objectType: 'GuestInfo', default: [] as GuestInfo[] },
      micEnabled: { type: 'bool', default: true },
      micDeviceId: { type: 'string', default: '' },
      micError: { type: 'bool', default: false },
    },
  };
}

GuestCamServiceState.register();

/**
 * Brings guests into the show with an invite link. Guests join from their browser at
 * vortexdq.com/studio/join, without an account or an install.
 *
 * - The link holds a one-time code after the `#`, which browsers don't send to web servers. Only
 *   its SHA-256 digest is registered with VortexDQ.
 * - The guest's request arrives over the relay (`GuestRelay`) and waits for the host's approval.
 * - An approved guest sends audio and video to the VortexDQ media server. A browser source in the
 *   scene plays it. It stays hidden and muted until the host shows the guest.
 * - Guests get each other's feeds and the host's microphone, so everyone can talk.
 *
 * The web pages are in `web/guest`.
 */
@InitAfter('SceneCollectionsService')
export class GuestCamService extends Service {
  @Inject() private vortexdqAccountService: VortexdqAccountService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private scenesService: ScenesService;
  @Inject() private sceneCollectionsService: SceneCollectionsService;
  @Inject() private notificationsService: NotificationsService;
  @Inject() private jsonrpcService: JsonrpcService;
  @Inject() private audioService: AudioService;

  state = GuestCamServiceState.inject();

  private relay = new GuestRelay(() => this.vortexdqAccountService.getAccessToken());
  private guests = new Map<string, IGuestConnection>();
  private invites: IGuestInvite[] = [];
  /** Guests the host removed. They need a new link to come back. */
  private removedGuests = new Set<string>();
  /** A phone that was added as a camera came in */
  cameraJoined = new Subject<string>();

  /** Invites sent to a friend. Whoever holds the code was already chosen by the host. */
  private friendInvites = new Set<string>();
  /** Links for the host's own phones */
  private cameraInvites = new Set<string>();
  private pictureLevel = 0;

  /** What guests' browsers say about the picture they send */
  private activity = new Map<string, IGuestActivity>();

  private microphone: HostMicrophone | null = null;
  private micCredentials: IStreamCredentials | null = null;

  init() {
    super.init();

    this.relay.message.subscribe(message => {
      this.handleMessage(message).catch((e: unknown) =>
        console.error('[Guests] Could not handle a message', message.data.event, e),
      );
    });
    this.relay.connected.subscribe(connected => this.setState({ connected }));

    this.vortexdqAccountService.signedIn.subscribe(() => this.relay.start());
    this.vortexdqAccountService.signedOut.subscribe(() => this.reset());
    if (this.vortexdqAccountService.state.signedIn) this.relay.start();

    this.sourcesService.sourceRemoved.subscribe(source => {
      this.guests.forEach(guest => {
        if (guest.sourceId !== source.sourceId) return;
        this.updateGuest(guest, { sourceId: '', visible: false });
        this.sendVisibility(guest);
      });
    });

    [
      this.sourcesService.sourceAdded,
      this.sourcesService.sourceUpdated,
      this.sourcesService.sourceRemoved,
    ].forEach(change =>
      change.subscribe(source => {
        // Only Desktop Audio and the like are on a channel
        if (source.channel) this.updateMonitoring();
      }),
    );

    // Guest sources are saved without the address of a guest. Fill the ones that are free.
    this.sceneCollectionsService.collectionSwitched.subscribe(() => {
      this.guests.forEach(guest => {
        if (guest.credentials && !guest.sourceId) this.assignVacantSource(guest);
      });
    });
  }

  /* ---------- invites ---------- */

  /**
   * Creates a link that lets one guest ask to join, within 24 hours.
   * @param letIn whether the guest comes in without asking again
   */
  async createInvite(letIn = false): Promise<string> {
    const code = crypto.randomBytes(32).toString('base64url');
    const id = crypto.createHash('sha256').update(code).digest('hex');
    const expiresAt = Date.now() + INVITE_LIFETIME;
    const clientId = this.relay.clientId;

    await vortexdqApi('relay/passes', {
      token: await this.vortexdqAccountService.getAccessToken(),
      json: { clientId, codeDigest: id, expiresAt: new Date(expiresAt).toISOString() },
    });

    if (letIn) this.friendInvites.add(id);
    const url = `${JOIN_URL}#${clientId}.${code}`;
    const invites = this.invites.filter(invite => invite.expiresAt > Date.now());
    this.setInvites([{ id, url, expiresAt, usedBy: '' }, ...invites]);
    return url;
  }

  /** Creates a link that turns a phone into a camera. It comes in without asking. */
  async createCameraLink(): Promise<string> {
    const url = await this.createInvite(true);
    this.cameraInvites.add(this.invites[0].id);
    return url.replace('#', '?camera=1#');
  }

  /** An address for a camera that sends by itself, without a browser */
  createCameraStream() {
    return this.fetchCredentials('camera');
  }

  /** Puts a phone on the stream, in the scene for cameras */
  showCamera(guestId: string, sceneId: string) {
    const guest = this.guests.get(guestId);
    if (!guest) return;
    if (!guest.sourceId) this.createSource(guest, sceneId);
    this.setVisible(guestId, true);
  }

  async revokeInvite(id: string) {
    await vortexdqApi('relay/passes/revoke', {
      token: await this.vortexdqAccountService.getAccessToken(),
      json: { codeDigest: id },
    });
    this.setInvites(this.invites.filter(invite => invite.id !== id));
  }

  /* ---------- guests ---------- */

  async approveGuest(guestId: string) {
    const guest = this.guests.get(guestId);
    if (!guest || guest.status !== 'waiting') return;

    this.markAsRead(guest);
    this.updateGuest(guest, { status: 'connecting' });

    try {
      await this.issueCredentials(guest);
      // The guest may have been removed in the meantime
      if (this.guests.get(guestId) !== guest) return;
      const isCamera = this.cameraInvites.has(guest.inviteId);
      if (!isCamera && !this.assignVacantSource(guest)) this.createSource(guest);
      await this.startMicrophone();
      this.relay.send(guestId, {
        event: 'invite_response',
        request_id: guest.requestId,
        status: 'approved',
      });
      if (isCamera) this.cameraJoined.next(guestId);
      this.sendGrant(guest);
      this.sendFeeds();
    } catch (e: unknown) {
      this.updateGuest(guest, { status: 'waiting' });
      throw e;
    }
  }

  rejectGuest(guestId: string) {
    const guest = this.guests.get(guestId);
    if (!guest || guest.status !== 'waiting') return;

    this.relay.send(guestId, {
      event: 'invite_response',
      request_id: guest.requestId,
      status: 'rejected',
      message: $t('The host declined your request.'),
    });
    this.removedGuests.add(guestId);
    this.forgetGuest(guest);
  }

  /** Takes a guest out of the show. Their link stops working too. */
  async removeGuest(guestId: string) {
    const guest = this.guests.get(guestId);
    if (!guest) return;

    this.relay.send(guestId, { event: 'guest_removed' });
    this.removedGuests.add(guestId);
    this.forgetGuest(guest);

    // The removed guest still has working tokens for the other feeds, so those move
    await Promise.all([
      guest.inviteId ? this.revokeInvite(guest.inviteId) : undefined,
      this.moveFeeds(),
    ]);
  }

  setVisible(guestId: string, visible: boolean) {
    const guest = this.guests.get(guestId);
    if (!guest?.sourceId) return;

    this.updateGuest(guest, { visible });
    this.applyVisibility(guest);
    this.sendVisibility(guest);
  }

  /** Puts a guest whose source was deleted, or is in another collection, into the current scene. */
  addToScene(guestId: string) {
    const guest = this.guests.get(guestId);
    if (!guest?.credentials || guest.sourceId) return;
    if (!this.assignVacantSource(guest)) this.createSource(guest);
  }

  /* ---------- host microphone ---------- */

  async setMicrophone(enabled: boolean, deviceId: string = this.state.micDeviceId) {
    this.setState({ micEnabled: enabled, micDeviceId: deviceId });
    this.stopMicrophone();
    if (this.approvedGuests.length) await this.startMicrophone();
    this.sendFeeds();
  }

  private async startMicrophone() {
    if (!this.state.micEnabled || this.microphone) return;

    this.micCredentials = await this.fetchCredentials('host');
    const microphone = new HostMicrophone(
      this.micCredentials.stream,
      this.micCredentials.publishToken,
      this.state.micDeviceId,
    );
    this.microphone = microphone;

    try {
      await microphone.start();
      this.setState({ micError: false });
    } catch (e: unknown) {
      console.error('[Guests] Could not open the microphone', e);
      this.stopMicrophone();
      this.setState({ micError: true });
    }
  }

  private stopMicrophone() {
    this.microphone?.stop();
    this.microphone = null;
    this.micCredentials = null;
  }

  /* ---------- messages from guests ---------- */

  private async handleMessage({ from, data }: IRelayMessage) {
    if (data.event === 'invite_request') {
      await this.handleRequest(from, data);
      return;
    }

    const guest = this.guests.get(from);
    if (!guest) return;

    if (data.event === 'guest_left') {
      this.forgetGuest(guest);
      this.sendFeeds();
    } else if (data.event === 'guest_status' && guest.credentials) {
      this.updateGuest(guest, { status: data.state === 'live' ? 'live' : 'offline' });
    } else if (data.event === 'guest_activity' && guest.credentials) {
      const motion = Number(data.motion);
      this.activity.set(from, {
        screen: data.screen === true,
        motion: motion > 0 ? Math.min(1, motion) : 0,
        receivedAt: Date.now(),
      });
    }
  }

  /** Guests on the stream who share their screen, and how much happens there */
  get screens() {
    return this.state.guests
      .filter(({ id, visible, status, sourceId }) => {
        const activity = this.activity.get(id);
        return (
          visible &&
          sourceId &&
          status === 'live' &&
          activity?.screen &&
          Date.now() - activity.receivedAt < ACTIVITY_MAX_AGE
        );
      })
      .map(({ id, sourceId }) => ({ id, sourceId, motion: this.activity.get(id).motion }));
  }

  private async handleRequest(from: string, data: Dictionary<any>) {
    const requestId = String(data.request_id ?? '').slice(0, 64);
    // Older versions of Studio also use this channel, but can't join this way
    if (!requestId || data.client !== 'web') return;

    if (this.removedGuests.has(from)) {
      this.relay.send(from, {
        event: 'invite_response',
        request_id: requestId,
        status: 'rejected',
        message: $t('This link was already used. Ask the host for a new one.'),
      });
      return;
    }

    const existing = this.guests.get(from);
    if (existing) {
      existing.requestId = requestId;

      // Already let in: the guest reloaded the page or lost the connection
      if (existing.credentials) {
        if (Date.now() - existing.credentials.issuedAt > CREDENTIALS_MAX_AGE) {
          await this.issueCredentials(existing);
          this.showInSource(existing);
          this.sendFeeds();
        }
        this.sendGrant(existing);
      } else {
        this.relay.send(from, { event: 'invite_pending' });
      }
      return;
    }

    const waiting = [...this.guests.values()].filter(guest => guest.status === 'waiting');
    if (waiting.length >= MAX_WAITING_GUESTS) return;

    const name =
      String(data.display_name ?? '')
        .replace(/\p{Cc}/gu, '')
        .trim()
        .slice(0, MAX_NAME_LENGTH) || $t('Guest');
    const inviteId = crypto
      .createHash('sha256')
      .update(String(data.code ?? ''))
      .digest('hex');

    const guest: IGuestConnection = {
      requestId,
      inviteId,
      name,
      id: from,
      status: 'waiting',
      visible: false,
      sourceId: '',
    };
    this.guests.set(from, guest);
    this.publishGuests();
    this.setInvites(
      this.invites.map(invite => (invite.id === inviteId ? { ...invite, usedBy: name } : invite)),
    );
    this.relay.send(from, { event: 'invite_pending' });

    // The ID is the digest of the code, so only the one who got the link can match it
    if (this.friendInvites.delete(inviteId)) {
      await this.approveGuest(from);
      return;
    }

    guest.notificationId = this.notificationsService.push({
      type: ENotificationType.SUCCESS,
      lifeTime: -1,
      message: $t('%{name} wants to join your show. Click to answer.', { name }),
      action: this.jsonrpcService.createRequest(
        Service.getResourceId(this.sourcesService),
        'showGuestCamProperties',
      ),
    }).id;
  }

  /* ---------- what guests receive ---------- */

  private get approvedGuests() {
    return [...this.guests.values()].filter(guest => guest.credentials);
  }

  private feedsFor(guest: IGuestConnection) {
    const feeds = this.approvedGuests
      .filter(other => other !== guest)
      .map(other => ({
        stream: other.credentials.stream,
        token: other.credentials.readToken,
        name: other.name,
        audioOnly: false,
      }));

    if (this.microphone && this.micCredentials) {
      feeds.unshift({
        stream: this.micCredentials.stream,
        token: this.micCredentials.readToken,
        name: this.vortexdqAccountService.state.name || $t('Host'),
        audioOnly: true,
      });
    }

    return feeds;
  }

  /** Asks guests for a smaller picture (1 or 2), or the normal one (0). */
  setPictureLevel(level: number) {
    this.pictureLevel = level;
    this.approvedGuests.forEach(guest =>
      this.relay.send(guest.id, { event: 'picture_level', level }),
    );
  }

  private sendGrant(guest: IGuestConnection) {
    this.relay.send(guest.id, {
      event: 'web_grant',
      publish: { stream: guest.credentials.stream, token: guest.credentials.publishToken },
      feeds: this.feedsFor(guest),
      visible: guest.visible,
      picture_level: this.pictureLevel,
    });
  }

  private sendFeeds() {
    this.approvedGuests.forEach(guest =>
      this.relay.send(guest.id, { event: 'feeds', feeds: this.feedsFor(guest) }),
    );
  }

  private sendVisibility(guest: IGuestConnection) {
    this.relay.send(guest.id, { event: 'on_air', visible: guest.visible });
  }

  /** Gives every remaining feed a new address, so tokens handed out before are of no use. */
  private async moveFeeds() {
    this.stopMicrophone();
    const guests = this.approvedGuests;
    if (!guests.length) return;

    await Promise.all([this.startMicrophone(), ...guests.map(g => this.issueCredentials(g))]);
    guests.forEach(guest => {
      if (this.guests.get(guest.id) !== guest) return;
      this.showInSource(guest);
      this.sendGrant(guest);
    });
  }

  private async issueCredentials(guest: IGuestConnection) {
    guest.credentials = await this.fetchCredentials('guest');
  }

  private async fetchCredentials(prefix: string): Promise<IStreamCredentials> {
    const name = `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
    const response = await vortexdqApi<{
      credentials: { name: string; action: 'publish' | 'read'; token: string }[];
    }>('media/credentials', {
      token: await this.vortexdqAccountService.getAccessToken(),
      json: {
        streams: [
          { name, action: 'publish' },
          { name, action: 'read' },
        ],
      },
    });
    const publish = response.credentials.find(c => c.action === 'publish');
    const read = response.credentials.find(c => c.action === 'read');

    return {
      stream: publish.name,
      publishToken: publish.token,
      readToken: read.token,
      issuedAt: Date.now(),
    };
  }

  /* ---------- sources ---------- */

  private createSource(guest: IGuestConnection, sceneId?: string) {
    const { views } = this.scenesService;
    const scene = sceneId ? views.getScene(sceneId) : views.activeScene;
    if (!scene) return;

    const name = this.sourcesService.views.suggestName($t('Guest: %{name}', { name: guest.name }));
    const item = scene.createAndAddSource(
      name,
      'browser_source',
      {
        url: GUEST_VIEW_URL,
        width: 1280,
        height: 720,
        fps_custom: true,
        fps: 30,
        reroute_audio: true,
        shutdown: false,
        restart_when_active: false,
      },
      { sourceAddOptions: { audioSettings: { monitoringType: this.monitoringType } } },
    );
    this.assignSource(guest, item.getSource());
  }

  /**
   * The host hears guests on the monitoring device. If Desktop Audio is on, it picks them up from
   * there for the stream, and sending them directly as well would double their voice. If it is off
   * or muted they have to be sent directly, or they would be silent on the stream.
   */
  private get monitoringType() {
    const desktopAudioIsOn = [E_AUDIO_CHANNELS.OUTPUT_1, E_AUDIO_CHANNELS.OUTPUT_2].some(
      channel => {
        const source = this.sourcesService.views.getSourceByChannel(channel);
        return source && !source.muted;
      },
    );
    return desktopAudioIsOn ? EMonitoringType.MonitoringOnly : EMonitoringType.MonitoringAndOutput;
  }

  private updateMonitoring() {
    this.guests.forEach(guest => {
      const audio = guest.sourceId && this.audioService.views.getSource(guest.sourceId);
      if (audio && audio.monitoringType !== this.monitoringType) {
        audio.setSettings({ monitoringType: this.monitoringType });
      }
    });
  }

  private assignVacantSource(guest: IGuestConnection): boolean {
    const vacant = this.sourcesService.views
      .getSourcesByType('browser_source')
      .find(
        source =>
          isGuestUrl(source.getSettings().url) &&
          ![...this.guests.values()].some(other => other.sourceId === source.sourceId),
      );
    if (!vacant) return false;

    this.assignSource(guest, vacant);
    return true;
  }

  private assignSource(guest: IGuestConnection, source: Source) {
    this.updateGuest(guest, { sourceId: source.sourceId, visible: false });
    this.applyVisibility(guest);
    this.showInSource(guest);
    this.updateMonitoring();
  }

  private showInSource(guest: IGuestConnection) {
    const source = this.sourcesService.views.getSource(guest.sourceId);
    const { stream, readToken } = guest.credentials;
    source?.updateSettings({ url: `${GUEST_VIEW_URL}#${stream}&${readToken}` });
  }

  private applyVisibility(guest: IGuestConnection) {
    const source = this.sourcesService.views.getSource(guest.sourceId);
    source?.setForceHidden(!guest.visible);
    source?.setForceMuted(!guest.visible);
  }

  /* ---------- state ---------- */

  /** The source stays in the scene, empty, for the next guest. */
  private forgetGuest(guest: IGuestConnection) {
    this.markAsRead(guest);
    this.guests.delete(guest.id);
    this.activity.delete(guest.id);

    const source = this.sourcesService.views.getSource(guest.sourceId);
    if (source) {
      source.setForceHidden(true);
      source.setForceMuted(true);
      source.updateSettings({ url: GUEST_VIEW_URL });
    }

    if (!this.approvedGuests.length) this.stopMicrophone();
    this.publishGuests();
  }

  private reset() {
    this.guests.forEach(guest => {
      this.relay.send(guest.id, { event: 'guest_removed' });
      this.forgetGuest(guest);
    });
    this.removedGuests.clear();
    this.friendInvites.clear();
    this.cameraInvites.clear();
    this.setInvites([]);
    this.relay.stop();
  }

  private markAsRead(guest: IGuestConnection) {
    if (guest.notificationId) this.notificationsService.markAsRead(guest.notificationId);
    guest.notificationId = undefined;
  }

  private updateGuest(guest: IGuestConnection, patch: Partial<IGuest>) {
    Object.assign(guest, patch);
    this.publishGuests();
  }

  /** UI windows get what they show, never the media tokens. */
  private publishGuests() {
    this.setState({
      guests: [...this.guests.values()].map(({ id, name, status, visible, sourceId }) => ({
        id,
        name,
        status,
        visible,
        sourceId,
      })),
    });
  }

  private setInvites(invites: IGuestInvite[]) {
    this.invites = invites;
    this.setState({ invites });
  }

  private setState(patch: Partial<GuestCamServiceState>) {
    this.state.db.write(() => Object.assign(this.state, patch));
  }
}
