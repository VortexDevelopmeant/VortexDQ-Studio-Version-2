import execa from 'execa';
import fs from 'fs-extra';
import path from 'path';
import { ObjectSchema } from 'realm';
import uuid from 'uuid/v4';
import { AudioService } from 'services/audio';
import { Inject, Service } from 'services/core';
import { HighlighterService } from 'services/highlighter';
import { FFMPEG_EXE } from 'services/highlighter/constants';
import { $t } from 'services/i18n';
import { ENotificationType, NotificationsService } from 'services/notifications';
import { RealmObject } from 'services/realm';
import { ScenesService } from 'services/scenes';
import { OutputSettingsService } from 'services/settings';
import { SourcesService } from 'services/sources';
import { StreamAlertsService } from 'services/stream-alerts';
import { EStreamingState, StreamingService } from 'services/streaming';
import {
  createDetector,
  detect,
  IDetectorState,
  SAMPLES_PER_SECOND,
  TMoment,
  TSensitivity,
} from './detector';

const STORAGE = 'VortexdqStudioHighlights';
/** What is kept in memory while live */
export const REPLAY_SECONDS = 120;
/** After the moment, to have the reaction in it */
const REACTION = 8 * 1000;
const SAVE_TIMEOUT = 30 * 1000;
const MAX_HIGHLIGHTS = 200;
const CHAT_WINDOW = 5 * 1000;
const CHAT_MEMORY = 60 * 1000;

export type THighlightReason = TMoment | 'manual';

export interface IHighlight {
  id: string;
  path: string;
  reason: THighlightReason;
  /** Milliseconds since 1970 */
  at: number;
}

export interface IHighlightSettings {
  /** Find highlights by itself. Is read when a stream starts. */
  auto: boolean;
  /** Keep the last two minutes while live, also without automatic highlights */
  replay: boolean;
  sensitivity: TSensitivity;
  /** Length of an automatic highlight */
  seconds: number;
}

class HighlightInfo extends RealmObject {
  static schema: ObjectSchema = {
    name: 'HighlightInfo',
    embedded: true,
    properties: { id: 'string', path: 'string', reason: 'string', at: 'double' },
  };
}

HighlightInfo.register();

class HighlightsState extends RealmObject implements IHighlightSettings {
  auto: boolean;
  replay: boolean;
  sensitivity: TSensitivity;
  seconds: number;
  highlights: IHighlight[];
  /** Whether it is looking for highlights now */
  watching: boolean;
  /** Whether a replay is on the stream now */
  showing: boolean;
  busy: boolean;

  static schema: ObjectSchema = {
    name: 'HighlightsState',
    properties: {
      auto: { type: 'bool', default: false },
      replay: { type: 'bool', default: false },
      sensitivity: { type: 'string', default: 'normal' },
      seconds: { type: 'double', default: 40 },
      highlights: { type: 'list', objectType: 'HighlightInfo', default: [] as HighlightInfo[] },
      watching: { type: 'bool', default: false },
      showing: { type: 'bool', default: false },
      busy: { type: 'bool', default: false },
    },
  };
}

HighlightsState.register();

/**
 * Keeps the last two minutes of a live stream, saves the good parts by itself or when asked, and
 * shows them again on the stream. What is good is decided in `detector.ts`, from how loud it is, how
 * busy chat is, and donations and raids. Everything happens on this computer.
 */
export class HighlightsService extends Service {
  @Inject() private audioService: AudioService;
  @Inject() private highlighterService: HighlighterService;
  @Inject() private notificationsService: NotificationsService;
  @Inject() private outputSettingsService: OutputSettingsService;
  @Inject() private scenesService: ScenesService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private streamAlertsService: StreamAlertsService;
  @Inject() private streamingService: StreamingService;

  state = HighlightsState.inject();

  private detector: IDetectorState = createDetector();
  private timer = 0;
  private chat: number[] = [];
  private event = false;
  private isLive = false;
  /** Whether the replay buffer runs because of us */
  private started = false;
  private onFile: ((file: string) => void) | null = null;
  private returnTimer = 0;

  /** Called once, when Studio starts */
  start() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE)) as {
        settings?: Partial<IHighlightSettings>;
        highlights?: IHighlight[];
      } | null;
      if (saved) {
        this.setState({
          ...saved.settings,
          // On a drive that is not plugged in now, they are only away for a while
          highlights: (saved.highlights ?? []).filter(
            item => fs.existsSync(item.path) || !fs.existsSync(path.parse(item.path).root),
          ),
        });
      }
    } catch (e: unknown) {
      // Starts empty
    }
    this.streamingService.streamingStatusChange.subscribe(status => this.follow(status));
    this.streamingService.replayBufferFileWrite.subscribe(file => {
      if (this.onFile) this.onFile(file);
      else this.add(file, 'manual');
    });
    this.streamAlertsService.chatMessage.subscribe(() => {
      if (this.state.watching) this.chat.push(Date.now());
    });
    this.streamAlertsService.bigEvent.subscribe(() => (this.event = true));
  }

  updateSettings(patch: Partial<IHighlightSettings>) {
    this.setState(patch);
    this.save();
  }

  /** Saves the end of what is in memory as a highlight */
  async keep(seconds: number = REPLAY_SECONDS, reason: THighlightReason = 'manual') {
    try {
      this.add(await this.capture(seconds), reason);
      if (reason === 'manual') this.tell($t('Saved to your highlights'));
    } catch (e: unknown) {
      this.fail(e);
    }
  }

  /** Plays what just happened on the stream, and goes back to the scene that was on */
  async showOnStream(seconds: number) {
    if (this.state.showing || this.state.busy) return;
    try {
      const file = await this.capture(seconds);
      this.add(file, 'manual');
      const back = this.scenesService.views.activeSceneId;
      const scene = this.getReplayScene(file);
      if (!scene || back === scene.id) return;
      this.setState({ showing: true });
      this.scenesService.makeSceneActive(scene.id);
      this.returnTimer = window.setTimeout(() => this.goBack(scene.id, back), (seconds + 1) * 1000);
    } catch (e: unknown) {
      this.setState({ showing: false });
      this.fail(e);
    }
  }

  async remove(id: string) {
    const all = this.getHighlights();
    const highlight = all.find(item => item.id === id);
    if (!highlight) return;
    this.setState({ highlights: all.filter(item => item !== highlight) });
    this.save();
    // Kept when another program has it open
    await fs.unlink(highlight.path).catch(() => {});
  }

  /* ---------- the stream ---------- */

  private follow(status: EStreamingState) {
    // Reconnecting reports live again, for the same stream
    if (status === EStreamingState.Live && !this.isLive) {
      this.isLive = true;
      const { auto, replay } = this.state;
      if (auto || replay) this.startReplay();
      if (!auto) return;
      this.detector = createDetector();
      this.chat = [];
      this.event = false;
      this.timer = window.setInterval(() => this.look(), 1000 / SAMPLES_PER_SECOND);
      this.setState({ watching: true });
    } else if (status === EStreamingState.Offline && this.isLive) {
      this.isLive = false;
      window.clearInterval(this.timer);
      this.setState({ watching: false });
      if (this.started && this.streamingService.isReplayBufferActive) {
        this.streamingService.stopReplayBuffer();
      }
      this.started = false;
    }
  }

  private startReplay() {
    if (this.streamingService.isReplayBufferActive) return;
    this.outputSettingsService.setSettings({
      replayBuffer: { enabled: true, time: REPLAY_SECONDS },
    });
    this.streamingService.startReplayBuffer();
    this.started = true;
  }

  private look() {
    let voice = -100;
    let game = -100;
    this.audioService.levels.forEach((level, sourceId) => {
      const source = this.sourcesService.views.getSource(sourceId);
      if (!source || source.muted) return;
      if (source.type === 'wasapi_input_capture') voice = Math.max(voice, level);
      else game = Math.max(game, level);
    });

    const now = Date.now();
    this.chat = this.chat.filter(time => now - time < CHAT_MEMORY);
    const recent = this.chat.filter(time => now - time < CHAT_WINDOW).length;
    const usual = ((this.chat.length - recent) * CHAT_WINDOW) / (CHAT_MEMORY - CHAT_WINDOW);
    const sample = { voice, game, event: this.event, chatBurst: recent >= 6 && recent > usual * 3 };
    this.event = false;

    const { state, moment } = detect(this.detector, sample, this.state.sensitivity);
    this.detector = state;
    // A replay on the stream is as exciting as the first time
    if (!moment || this.state.showing) return;
    window.setTimeout(() => {
      if (this.isLive) this.keep(this.state.seconds, moment);
    }, REACTION);
  }

  /* ---------- files ---------- */

  /** @returns a file with the last seconds of what is in memory */
  private async capture(seconds: number): Promise<string> {
    if (!this.streamingService.isReplayBufferActive) {
      throw new Error($t('Turn on the replay first. It starts when you go live.'));
    }
    if (this.state.busy) throw new Error($t('The last one is still being saved.'));
    this.setState({ busy: true });
    try {
      const full = await new Promise<string>((resolve, reject) => {
        const timeout = window.setTimeout(
          () => reject(new Error($t('The replay could not be saved.'))),
          SAVE_TIMEOUT,
        );
        this.onFile = file => {
          window.clearTimeout(timeout);
          resolve(file);
        };
        this.streamingService.saveReplay();
      });
      this.onFile = null;

      const directory = path.join(path.dirname(full), 'Highlights');
      await fs.ensureDir(directory);
      const { name, ext } = path.parse(full);
      const file = path.join(directory, `${name} ${uuid().slice(0, 4)}${ext}`);
      if (seconds >= REPLAY_SECONDS) {
        await fs.copy(full, file);
      } else {
        await execa(FFMPEG_EXE, [
          ...['-v', 'error', '-y', '-sseof', `-${seconds}`, '-i', full],
          ...['-map', '0', '-c', 'copy', '-avoid_negative_ts', 'make_zero', file],
        ]);
      }
      // The highlighter service lists every replay as well. Ours are in `highlights`.
      await this.highlighterService.removeClip(full, true);
      return file;
    } finally {
      this.onFile = null;
      this.setState({ busy: false });
    }
  }

  private add(file: string, reason: THighlightReason) {
    const highlight = { reason, path: file, id: uuid(), at: Date.now() };
    this.setState({ highlights: [highlight, ...this.getHighlights()].slice(0, MAX_HIGHLIGHTS) });
    this.save();
  }

  private save() {
    const { auto, replay, sensitivity, seconds } = this.state;
    const settings = { auto, replay, sensitivity, seconds };
    localStorage.setItem(STORAGE, JSON.stringify({ settings, highlights: this.getHighlights() }));
  }

  private getHighlights() {
    return this.state.highlights.map(
      ({ id, path, reason, at }): IHighlight => ({ id, path, reason, at }),
    );
  }

  private setState(patch: Partial<IHighlightSettings & Omit<HighlightsState, keyof RealmObject>>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }

  /* ---------- the replay scene ---------- */

  private getReplayScene(file: string) {
    const name = $t('Replay');
    const { views } = this.scenesService;
    const scene =
      views.scenes.find(item => item.name === name) ?? this.scenesService.createScene(name);
    const settings = {
      local_file: file,
      is_local_file: true,
      looping: false,
      restart_on_activate: true,
      close_when_inactive: true,
    };
    const old = scene.getItems().find(item => item.getSource().type === 'ffmpeg_source');
    if (old) {
      old.getSource().updateSettings(settings);
    } else {
      const added = scene.createAndAddSource(name, 'ffmpeg_source', settings);
      // The video has the size of the stream, which can differ from the canvas
      window.setTimeout(() => added.fitToScreen(), 1000);
    }
    return scene;
  }

  private goBack(replayId: string, sceneId: string) {
    window.clearTimeout(this.returnTimer);
    this.setState({ showing: false });
    // Unless the streamer already picked another scene
    if (this.scenesService.views.activeSceneId !== replayId) return;
    if (this.scenesService.views.getScene(sceneId)) this.scenesService.makeSceneActive(sceneId);
  }

  private fail(e: unknown) {
    console.error('[Highlights]', e);
    this.tell((e as Error).message, ENotificationType.WARNING);
  }

  private tell(message: string, type = ENotificationType.SUCCESS) {
    this.notificationsService.push({ type, message, lifeTime: 5000 });
  }
}
