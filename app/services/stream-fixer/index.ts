import { ObjectSchema } from 'realm';
import { Inject, InitAfter, Service } from 'services/core';
import { GuestCamService } from 'services/guest-cam';
import { PerformanceService } from 'services/performance';
import { RealmObject } from 'services/realm';
import { OutputSettingsService } from 'services/settings';
import { EncoderQueryService } from 'services/settings/output/encoder-query';
import { EStreamingState, StreamingService } from 'services/streaming';
import { createFixerState, nextFixerState } from './policy';

const SETTINGS_STORAGE = 'VortexdqStudioStreamFixer';
/** Encoders on the graphics card that are as good as x264, best first */
const HARDWARE_ENCODERS = ['obs_nvenc_h264_tex', 'h264_texture_amf'];

class StreamFixerState extends RealmObject {
  enabled: boolean;
  /** 0 when nothing is wrong, see `policy.ts` */
  level: number;

  static schema: ObjectSchema = {
    name: 'StreamFixerState',
    properties: {
      enabled: { type: 'bool', default: true },
      level: { type: 'int', default: 0 },
    },
  };
}

StreamFixerState.register();

/**
 * Keeps the stream smooth without the user doing anything:
 *
 * - Before going live it moves encoding from the processor to the graphics card, if there is one
 *   that can do it. Resolution, frame rate and bitrate stay the same.
 * - If the internet connection is too slow, OBS lowers the bitrate until it recovers
 *   (`enableDynamicBitrate`, see `StreamingService`).
 * - If the computer can't keep up, guests send a smaller picture until it can.
 *
 * It never changes scenes or restarts the stream.
 */
@InitAfter('StreamingService')
export class StreamFixerService extends Service {
  @Inject() private streamingService: StreamingService;
  @Inject() private performanceService: PerformanceService;
  @Inject() private outputSettingsService: OutputSettingsService;
  @Inject() private encoderQueryService: EncoderQueryService;
  @Inject() private guestCamService: GuestCamService;

  state = StreamFixerState.inject();

  private fixer = createFixerState();
  private live = false;

  /** Called once, when Studio starts */
  start() {
    this.setState({ enabled: localStorage.getItem(SETTINGS_STORAGE) !== 'off' });

    this.streamingService.streamingStatusChange.subscribe(status => {
      const live = status === EStreamingState.Live || status === EStreamingState.Reconnecting;
      if (live === this.live) return;
      this.live = live;
      this.reset();
    });

    this.performanceService.statisticsUpdated.subscribe(stats => {
      if (!this.live || !this.state.enabled) return;
      this.fixer = nextFixerState(this.fixer, {
        skipped: stats.percentageSkippedFrames / 100,
        lagged: stats.percentageLaggedFrames / 100,
      });
      this.applyLevel();
    });
  }

  setEnabled(enabled: boolean) {
    localStorage.setItem(SETTINGS_STORAGE, enabled ? 'on' : 'off');
    this.setState({ enabled });
    this.reset();
  }

  /** Called right before the stream starts. Must never keep someone from going live. */
  prepareStream() {
    if (!this.state.enabled) return;
    // A recording can be using the same encoder
    if (
      this.streamingService.views.isRecording ||
      this.streamingService.views.isReplayBufferActive
    ) {
      return;
    }

    try {
      if (this.outputSettingsService.getStreamingEncoderFamily() !== 'x264') return;
      const { mode, streaming } = this.outputSettingsService.getSettings();
      const available = this.encoderQueryService.getAvailableStreamingEncoderMetadata(mode);
      const encoder = HARDWARE_ENCODERS.map(id => available.find(option => option.id === id)).find(
        option => option,
      );
      if (!encoder) return;

      this.outputSettingsService.setSettings({
        streaming: { encoderId: encoder.id, bitrate: streaming.bitrate },
      });
      console.log(`[Stream fixer] Encoding moved to the graphics card: ${encoder.id}`);
    } catch (e: unknown) {
      console.error('[Stream fixer] Could not check the encoder', e);
    }
  }

  private reset() {
    this.fixer = createFixerState();
    this.applyLevel();
  }

  private applyLevel() {
    const { level } = this.fixer;
    if (level === this.state.level) return;
    console.log(`[Stream fixer] Guest picture level ${this.state.level} -> ${level}`);
    this.setState({ level });
    this.guestCamService.setPictureLevel(level);
  }

  private setState(patch: Partial<StreamFixerState>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }
}
