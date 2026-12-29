import { ObjectSchema } from 'realm';
import { AudioService } from 'services/audio';
import { Inject, InitAfter, Service } from 'services/core';
import { GuestCamService } from 'services/guest-cam';
import { $t } from 'services/i18n';
import { LiveCamerasService } from 'services/live-cameras';
import { RealmObject } from 'services/realm';
import { ScenesService } from 'services/scenes';
import { SourcesService } from 'services/sources';
import { StreamAlertsService } from 'services/stream-alerts';
import { TransitionsService } from 'services/transitions';
import { WindowsService } from 'services/windows';
import { createDirectorState, nextDirectorState, SAMPLES_PER_SECOND, TShot } from './policy';

const SETTINGS_STORAGE = 'VortexdqStudioAutoDirector';
/** Above this someone is talking, in dB. Breathing and keyboards are mostly below it. */
const VOICE = -34;
/** After the streamer picks a scene, it is theirs for this long */
const HANDS_OFF = 30 * 1000;
const CHAT_WINDOW = 5 * 1000;
const CHAT_MEMORY = 60 * 1000;

export interface IDirectorSettings {
  /** Scene IDs, empty when there is no scene for a shot */
  game: string;
  camera: string;
  guests: string;
  away: string;
  /** Shortest time between cuts, in seconds */
  minShot: number;
}

class AutoDirectorState extends RealmObject {
  enabled: boolean;
  /** Whether it waits because the streamer picked a scene, or is live from a phone */
  paused: boolean;
  shot: string;
  game: string;
  camera: string;
  guests: string;
  away: string;
  minShot: number;

  static schema: ObjectSchema = {
    name: 'AutoDirectorState',
    properties: {
      enabled: { type: 'bool', default: false },
      paused: { type: 'bool', default: false },
      shot: { type: 'string', default: '' },
      game: { type: 'string', default: '' },
      camera: { type: 'string', default: '' },
      guests: { type: 'string', default: '' },
      away: { type: 'string', default: '' },
      minShot: { type: 'int', default: 8 },
    },
  };
}

AutoDirectorState.register();

/**
 * Switches scenes during the show: the game while something happens, the streamer or guests while
 * they talk, and a break scene when nobody is there.
 *
 * It listens to how loud the microphone, the guests and the computer are, and how busy chat is.
 * Everything happens on this computer. The rules are in `policy.ts`. An AI agent can direct
 * instead, or change these settings, see `AiAgentsService`.
 */
@InitAfter('LiveCamerasService')
export class AutoDirectorService extends Service {
  @Inject() private audioService: AudioService;
  @Inject() private scenesService: ScenesService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private guestCamService: GuestCamService;
  @Inject() private streamAlertsService: StreamAlertsService;
  @Inject() private transitionsService: TransitionsService;
  @Inject() private liveCamerasService: LiveCamerasService;
  @Inject() private windowsService: WindowsService;

  state = AutoDirectorState.inject();

  private director = createDirectorState();
  private timer = 0;
  private switching = false;
  private handsOffUntil = 0;
  private chat: number[] = [];

  /** Called once, when Studio starts. The director itself always starts off. */
  start() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_STORAGE)) as IDirectorSettings;
      if (saved) this.setState(saved);
    } catch (e: unknown) {
      // Starts with empty settings
    }

    this.scenesService.sceneSwitched.subscribe(() => {
      if (this.state.enabled && !this.switching) this.handsOffUntil = Date.now() + HANDS_OFF;
    });
    this.streamAlertsService.chatMessage.subscribe(() => this.chat.push(Date.now()));
  }

  showWindow() {
    this.windowsService.showWindow({
      componentName: 'AutoDirector',
      title: $t('Auto Director'),
      size: { width: 640, height: 720 },
    });
  }

  updateSettings(patch: Partial<IDirectorSettings>) {
    this.setState(patch);
    const { game, camera, guests, away, minShot } = this.state;
    localStorage.setItem(
      SETTINGS_STORAGE,
      JSON.stringify({ game, camera, guests, away, minShot, ...patch }),
    );
  }

  setEnabled(enabled: boolean) {
    window.clearInterval(this.timer);
    this.handsOffUntil = 0;
    this.chat = [];
    this.director = createDirectorState(this.currentShot());
    this.setState({ enabled, paused: false, shot: this.director.shot ?? '' });
    if (enabled) this.timer = window.setInterval(() => this.tick(), 1000 / SAMPLES_PER_SECOND);
  }

  private get shots() {
    const { game, camera, guests, away } = this.state;
    return Object.entries({ game, camera, guests, away }).filter(
      ([, sceneId]) => sceneId && this.scenesService.views.getScene(sceneId),
    ) as [TShot, string][];
  }

  private currentShot(): TShot | null {
    const { activeSceneId } = this.scenesService.views;
    return this.shots.find(([, sceneId]) => sceneId === activeSceneId)?.[0] ?? null;
  }

  private tick() {
    // In Studio Mode the streamer directs, and away from home the phone is the show
    const paused =
      Date.now() < this.handsOffUntil ||
      this.transitionsService.state.studioMode ||
      this.liveCamerasService.isIrl;
    if (paused !== this.state.paused) {
      this.setState({ paused });
      if (!paused) this.director = createDirectorState(this.currentShot());
    }
    if (paused) return;

    const { shots } = this;
    const { shot } = this.director;
    this.director = nextDirectorState(this.director, this.listen(), {
      available: shots.map(([name]) => name),
      minShot: this.state.minShot,
    });
    if (this.director.shot === shot) return;

    const sceneId = shots.find(([name]) => name === this.director.shot)?.[1];
    this.setState({ shot: this.director.shot });
    if (!sceneId || sceneId === this.scenesService.views.activeSceneId) return;
    this.switching = true;
    try {
      this.scenesService.makeSceneActive(sceneId);
    } finally {
      this.switching = false;
    }
  }

  private listen() {
    const guestSources = new Set(
      this.guestCamService.state.guests.filter(guest => guest.visible).map(guest => guest.sourceId),
    );
    let microphone = -100;
    let guests = -100;
    let computer = -100;
    this.audioService.levels.forEach((level, sourceId) => {
      const source = this.sourcesService.views.getSource(sourceId);
      if (!source || source.muted) return;
      if (guestSources.has(sourceId)) guests = Math.max(guests, level);
      else if (source.type === 'wasapi_input_capture') microphone = Math.max(microphone, level);
      else computer = Math.max(computer, level);
    });

    return {
      talking: microphone > VOICE,
      guestTalking: guests > VOICE,
      gameLevel: computer,
      chatBurst: this.isChatBursting(),
    };
  }

  /** Several times busier than in the last minute */
  private isChatBursting() {
    const now = Date.now();
    this.chat = this.chat.filter(time => now - time < CHAT_MEMORY);
    const recent = this.chat.filter(time => now - time < CHAT_WINDOW).length;
    const usual = ((this.chat.length - recent) * CHAT_WINDOW) / (CHAT_MEMORY - CHAT_WINDOW);
    return recent >= 6 && recent > usual * 3;
  }

  private setState(patch: Partial<AutoDirectorState>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }
}
