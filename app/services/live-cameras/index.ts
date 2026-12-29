import os from 'os';
import { ObjectSchema } from 'realm';
import { Inject, InitAfter, Service } from 'services/core';
import { GuestCamService } from 'services/guest-cam';
import { $t } from 'services/i18n';
import { ENotificationType, NotificationsService } from 'services/notifications';
import { RealmObject } from 'services/realm';
import { SceneCollectionsService } from 'services/scene-collections';
import { Scene, ScenesService } from 'services/scenes';
import { Source, SourcesService, TSourceType } from 'services/sources';
import { WindowsService } from 'services/windows';
import { cameraSourceSettings, cleanCameraAddress } from './address';

const SETTINGS_STORAGE = 'VortexdqStudioIrl';
const IRL_SCENE = 'IRL';
const MEDIA_HOST = 'srt.vortexdq.com';
const LOCAL_PORT = 9710;
const CHECK_INTERVAL = 1000;
/** Checks in a row. A hiccup should not change the scene. */
const LOST_AFTER = 4;
const BACK_AFTER = 3;
const MEDIA_STATE_PLAYING = 1;

export interface ICameraAddress {
  /** For apps and encoders that take one address */
  srt: string;
  /** For the ones that only do RTMP: a server and a key */
  rtmpServer: string;
  rtmpKey: string;
}

class LiveCamerasState extends RealmObject {
  /** Whether the stream shows the IRL scene, or would if the camera was there */
  irl: boolean;
  /** The camera is gone, and the stream shows the scene from before */
  waiting: boolean;
  autoSwitch: boolean;
  muteMic: boolean;

  static schema: ObjectSchema = {
    name: 'LiveCamerasState',
    properties: {
      irl: { type: 'bool', default: false },
      waiting: { type: 'bool', default: false },
      autoSwitch: { type: 'bool', default: true },
      muteMic: { type: 'bool', default: true },
    },
  };
}

LiveCamerasState.register();

/**
 * Brings in cameras that are not plugged into this computer, and switches the show to them while
 * staying live. The stream keeps coming from Studio, so viewers never notice a new broadcast.
 *
 * - A phone opens a link in its browser. It is a guest that is let in and shown by itself.
 * - Cameras, encoders, drones and apps like Larix or Moblin send SRT or RTMP to VortexDQ, or SRT
 *   straight to this computer when they are on the same network.
 * - Network cameras are opened by their address.
 *
 * All of them are normal sources in the scene "IRL". If the camera loses its connection, the
 * stream goes back to the scene from before until it returns.
 */
@InitAfter('GuestCamService')
export class LiveCamerasService extends Service {
  @Inject() private guestCamService: GuestCamService;
  @Inject() private scenesService: ScenesService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private sceneCollectionsService: SceneCollectionsService;
  @Inject() private notificationsService: NotificationsService;
  @Inject() private windowsService: WindowsService;

  state = LiveCamerasState.inject();

  /** Where to go when IRL ends, or the camera is gone */
  private homeSceneId = '';
  private switching = false;
  private mutedByUs: string[] = [];
  private lostFor = 0;
  private backFor = 0;
  /** Cameras whose size is not known yet, by source */
  private unsized = new Set<string>();

  /** Called once, when Studio starts */
  start() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_STORAGE));
      if (saved) this.setState({ autoSwitch: !!saved.autoSwitch, muteMic: !!saved.muteMic });
    } catch (e: unknown) {
      // Keeps the defaults
    }

    this.guestCamService.cameraJoined.subscribe(guestId => {
      const scene = this.findScene() ?? this.scenesService.createScene(IRL_SCENE);
      this.guestCamService.showCamera(guestId, scene.id);
    });
    this.scenesService.sceneSwitched.subscribe(() => this.handleSceneSwitch());
    this.sceneCollectionsService.collectionWillSwitch.subscribe(() => {
      this.unmute();
      this.unsized.clear();
      this.homeSceneId = '';
      this.setState({ irl: false, waiting: false });
    });
    window.setInterval(() => this.check(), CHECK_INTERVAL);
  }

  get isIrl() {
    return this.state.irl;
  }

  showWindow() {
    this.windowsService.showWindow({
      componentName: 'LiveCameras',
      title: $t('Cameras and IRL'),
      size: { width: 760, height: 760 },
    });
  }

  updateSettings(patch: { autoSwitch?: boolean; muteMic?: boolean }) {
    this.setState(patch);
    const { autoSwitch, muteMic } = this.state;
    localStorage.setItem(SETTINGS_STORAGE, JSON.stringify({ autoSwitch, muteMic, ...patch }));
  }

  /* ---------- switching ---------- */

  /** @returns false if there is no camera yet */
  goIrl(): boolean {
    const scene = this.findScene();
    if (!scene || !scene.getItems().length) return false;
    this.scenesService.makeSceneActive(scene.id);
    return true;
  }

  goBack() {
    const home = this.homeScene();
    if (this.state.waiting) {
      // Already there, so only stop waiting for the camera
      this.leaveIrl();
    } else if (home) {
      this.scenesService.makeSceneActive(home.id);
    }
  }

  /** Follows every way to change the scene: this window, the scene list, hotkeys and agents */
  private handleSceneSwitch() {
    if (this.switching) return;
    const { activeSceneId } = this.scenesService.views;

    if (activeSceneId !== this.findScene()?.id) {
      this.homeSceneId = activeSceneId;
      if (this.state.irl) this.leaveIrl();
      return;
    }

    this.lostFor = 0;
    this.setState({ irl: true, waiting: false });
    if (this.state.muteMic) this.mute();
  }

  private leaveIrl() {
    this.setState({ irl: false, waiting: false });
    this.unmute();
  }

  private mute() {
    this.sourcesService.views.getSourcesByType('wasapi_input_capture').forEach(source => {
      if (source.muted) return;
      this.sourcesService.setMuted(source.sourceId, true);
      this.mutedByUs.push(source.sourceId);
    });
  }

  private unmute() {
    this.mutedByUs
      .filter(id => this.sourcesService.views.getSource(id))
      .forEach(id => this.sourcesService.setMuted(id, false));
    this.mutedByUs = [];
  }

  private check() {
    this.fitNewCameras();
    const { activeSceneId } = this.scenesService.views;
    if (!this.state.irl && activeSceneId !== this.findScene()?.id) this.homeSceneId = activeSceneId;
    if (!this.state.irl || !this.state.autoSwitch) return;

    const isThere = this.isCameraThere();
    this.lostFor = isThere ? 0 : this.lostFor + 1;
    this.backFor = isThere ? this.backFor + 1 : 0;

    if (!this.state.waiting && this.lostFor >= LOST_AFTER) {
      const home = this.homeScene();
      if (!home) return;
      this.switchQuietly(home.id);
      this.setState({ waiting: true });
      this.notificationsService.push({
        type: ENotificationType.WARNING,
        message: $t('The IRL camera lost its connection. The stream goes back to it by itself.'),
      });
    } else if (this.state.waiting && this.backFor >= BACK_AFTER) {
      const scene = this.findScene();
      if (!scene) return this.leaveIrl();
      this.switchQuietly(scene.id);
      this.setState({ waiting: false });
    }
  }

  private switchQuietly(sceneId: string) {
    this.switching = true;
    try {
      this.scenesService.makeSceneActive(sceneId);
    } finally {
      this.switching = false;
    }
  }

  /** Something plugged in has no connection to lose, so it always counts as there. */
  private isCameraThere(): boolean {
    const cameras = this.cameraSources();
    if (!cameras.length) return true;
    const guests = this.guestCamService.state.guests;
    return cameras.some(source => {
      const guest = guests.find(item => item.sourceId === source.sourceId);
      if (guest) return guest.status === 'live';
      if (source.type !== 'ffmpeg_source') return true;
      return source.getObsInput().getMediaState() === MEDIA_STATE_PLAYING;
    });
  }

  private cameraSources(): Source[] {
    return (
      this.findScene()
        ?.getItems()
        .filter(item => item.visible)
        .map(item => item.getSource())
        .filter(source => source.video) ?? []
    );
  }

  private findScene(): Scene | undefined {
    return this.scenesService.views.scenes.find(scene => scene.name === IRL_SCENE);
  }

  private homeScene(): Scene | undefined {
    const irl = this.findScene();
    const { scenes } = this.scenesService.views;
    return (
      scenes.find(scene => scene.id === this.homeSceneId && scene.id !== irl?.id) ??
      scenes.find(scene => scene.id !== irl?.id)
    );
  }

  /* ---------- adding cameras ---------- */

  /** @returns the link to open on the phone. It works for one phone. */
  addPhone(): Promise<string> {
    return this.guestCamService.createCameraLink();
  }

  /** @returns where a camera or encoder has to send its video. It stays valid for 12 hours. */
  async addEncoder(): Promise<ICameraAddress> {
    const { stream, publishToken, readToken } = await this.guestCamService.createCameraStream();
    const srt = (action: string, token: string, latency: number) =>
      `srt://${MEDIA_HOST}:8890?mode=caller&latency=${latency}&streamid=${action}:${stream}:studio:${token}`;

    // FFmpeg counts latency in microseconds, encoders in milliseconds
    this.addSource($t('Camera'), srt('read', readToken, 1000000));
    return {
      srt: srt('publish', publishToken, 1000),
      rtmpServer: `rtmp://${MEDIA_HOST}/`,
      rtmpKey: `${stream}?user=studio&pass=${publishToken}`,
    };
  }

  /** @returns the address on the local network a camera has to send SRT to. It stays the same. */
  addLocalEncoder(): string {
    const ports = this.sourcesService.views
      .getSourcesByType('ffmpeg_source')
      .map(source => /^srt:\/\/0\.0\.0\.0:(\d+)/.exec(source.getSettings().input)?.[1])
      .map(Number);
    let port = LOCAL_PORT;
    while (ports.includes(port)) port += 1;

    this.addSource($t('Camera'), `srt://0.0.0.0:${port}?mode=listener&latency=300000`);
    return `srt://${localAddress()}:${port}?mode=caller&latency=300`;
  }

  /** @returns false if the address can not be a camera */
  addNetworkCamera(text: string): boolean {
    const address = cleanCameraAddress(text);
    if (address) this.addSource($t('Network camera'), address);
    return !!address;
  }

  /** Opens the normal window for something that is plugged in or on the network */
  addDevice(type: 'dshow_input' | 'decklink-input' | 'ndi_source') {
    if (this.scenesService.views.activeSceneId !== this.scene().id) {
      this.scenesService.makeSceneActive(this.scene().id);
    }
    this.sourcesService.showAddSource(type);
  }

  /** Kinds of devices this computer can use. NDI needs its own runtime. */
  getDeviceTypes(): TSourceType[] {
    const types = this.sourcesService.getAvailableSourcesTypes();
    return (['dshow_input', 'decklink-input', 'ndi_source'] as TSourceType[]).filter(type =>
      types.includes(type),
    );
  }

  private scene(): Scene {
    return this.findScene() ?? this.scenesService.createScene(IRL_SCENE);
  }

  private addSource(name: string, input: string) {
    const item = this.scene().createAndAddSource(
      this.sourcesService.views.suggestName(name),
      'ffmpeg_source',
      cameraSourceSettings(input),
    );
    this.unsized.add(item.sourceId);
  }

  /** The size of a camera is known once its first picture arrives */
  private fitNewCameras() {
    this.unsized.forEach(sourceId => {
      const source = this.sourcesService.views.getSource(sourceId);
      if (source && !source.getObsInput().width) return;
      this.unsized.delete(sourceId);
      if (!source) return;
      // The size reaches the scene a moment later
      window.setTimeout(() => {
        this.findScene()
          ?.getItems()
          .filter(item => item.sourceId === sourceId)
          .forEach(item => item.fitToScreen());
      }, CHECK_INTERVAL);
    });
  }

  private setState(patch: Partial<LiveCamerasState>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }
}

/** The address other devices at home can reach. Virtual network cards usually are not that. */
function localAddress(): string {
  const addresses = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter(item => item.family === 'IPv4' && !item.internal)
      .map(item => ({
        address: item.address,
        isVirtual: /virtual|vethernet|vmware|docker|wsl|tailscale|zerotier|vpn/i.test(name),
      })),
  );
  return (addresses.find(item => !item.isVirtual) ?? addresses[0])?.address ?? '127.0.0.1';
}
