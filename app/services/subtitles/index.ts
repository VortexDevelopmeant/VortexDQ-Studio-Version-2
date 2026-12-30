import { ObjectSchema } from 'realm';
import { Inject, Service } from 'services/core';
import { $t } from 'services/i18n';
import { RealmObject } from 'services/realm';
import { SourcesService } from 'services/sources';
import { SpeechService, TSpeechQuality } from 'services/speech';
import { cleanSpeech, forTranslation, RATE, SpeechCutter } from 'services/speech/audio';
import { StreamAlertsService } from 'services/stream-alerts';
import { WindowsService } from 'services/windows';

const STORAGE = 'VortexdqStudioSubtitles';
/** When the computer can not keep up, old speech is worth less than new speech */
const MAX_WAITING = 2;

export interface ISubtitleSettings {
  /** Microphone of the browser, or empty for the standard one */
  deviceId: string;
  /** What is spoken, or `auto` */
  spoken: string;
  /** What is shown */
  shown: string;
  showOriginal: boolean;
  quality: TSpeechQuality;
  /** Letters, in pixels */
  size: number;
}

export type TSubtitlesStatus = 'off' | 'preparing' | 'on' | 'failed';

class SubtitlesState extends RealmObject implements ISubtitleSettings {
  deviceId: string;
  spoken: string;
  shown: string;
  showOriginal: boolean;
  quality: TSpeechQuality;
  size: number;

  status: TSubtitlesStatus;
  /** Of the download, 0 to 1 */
  progress: number;
  problem: string;
  /** What was shown last, for the preview in the window */
  text: string;

  static schema: ObjectSchema = {
    name: 'SubtitlesState',
    properties: {
      deviceId: { type: 'string', default: '' },
      spoken: { type: 'string', default: 'auto' },
      shown: { type: 'string', default: 'en' },
      showOriginal: { type: 'bool', default: false },
      quality: { type: 'string', default: 'fast' },
      size: { type: 'double', default: 40 },
      status: { type: 'string', default: 'off' },
      progress: { type: 'double', default: 0 },
      problem: { type: 'string', default: '' },
      text: { type: 'string', default: '' },
    },
  };
}

SubtitlesState.register();

/**
 * Writes what the streamer says on the stream, in another language if wanted. The microphone is
 * opened a second time for it, because OBS does not give its sound to Studio.
 */
export class SubtitlesService extends Service {
  @Inject() private speechService: SpeechService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private streamAlertsService: StreamAlertsService;
  @Inject() private windowsService: WindowsService;

  state = SubtitlesState.inject();

  private microphone: MediaStream | null = null;
  private context: AudioContext | null = null;
  private waiting: Float32Array[] = [];
  private isWorking = false;
  /** Goes up with every start and stop, so an old start knows it is too late */
  private run = 0;

  /** Called once, when Studio starts */
  start() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE)) as
        | (Partial<ISubtitleSettings> & { on?: boolean })
        | null;
      if (!saved) return;
      const { on, ...settings } = saved;
      this.setState(settings);
      if (on) this.turnOn();
    } catch (e: unknown) {
      // Starts with the standard settings
    }
  }

  showWindow() {
    this.windowsService.showWindow({
      componentName: 'Subtitles',
      title: $t('Subtitles'),
      size: { width: 720, height: 680 },
    });
  }

  updateSettings(patch: Partial<ISubtitleSettings>) {
    this.setState(patch);
    this.save();
    const needsRestart = ['deviceId', 'shown', 'quality'].some(name => name in patch);
    if (needsRestart && this.state.status !== 'off') this.turnOn();
  }

  async turnOn() {
    this.close();
    this.run += 1;
    const { run } = this;
    this.setState({ status: 'preparing', problem: '', progress: 0, text: '' });
    this.save();
    try {
      const { quality, shown } = this.state;
      const onProgress = (progress: number) => {
        // A download reports often
        if (run === this.run && progress - this.state.progress >= 0.01) this.setState({ progress });
      };
      await this.speechService.prepare('subtitles', quality, onProgress);
      if (run !== this.run) return;
      this.setState({ progress: 0 });
      await this.speechService.prepareTranslation(shown, onProgress);
      if (run !== this.run) return;
      await this.listen(run);
      if (run === this.run) this.setState({ status: 'on' });
    } catch (e: unknown) {
      if (run !== this.run) return;
      console.warn('[Subtitles] Could not start', e);
      this.close();
      this.speechService.stop('subtitles');
      this.setState({ status: 'failed', problem: (e as Error).message });
    }
  }

  turnOff() {
    this.run += 1;
    this.close();
    this.speechService.stop('subtitles');
    this.setState({ status: 'off', text: '', problem: '' });
    this.save();
    this.show('', '');
  }

  addToScene() {
    this.streamAlertsService.addToScene('subtitles');
  }

  /* ---------- the microphone ---------- */

  private async listen(run: number) {
    const { deviceId } = this.state;
    const microphone = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    });
    if (run !== this.run) {
      microphone.getTracks().forEach(track => track.stop());
      return;
    }
    this.microphone = microphone;
    this.context = new AudioContext({ sampleRate: RATE });
    const cutter = new SpeechCutter();
    // The newer way needs a file of its own, which the security rules of this page do not allow
    const reader = this.context.createScriptProcessor(4096, 1, 1);
    reader.onaudioprocess = ({ inputBuffer }) => {
      const samples = inputBuffer.getChannelData(0);
      cutter.add(this.isMuted ? new Float32Array(samples.length) : samples).forEach(piece => {
        this.waiting = [...this.waiting, piece].slice(-MAX_WAITING);
        this.work(run);
      });
    };
    this.context.createMediaStreamSource(microphone).connect(reader);
    // Only runs when it leads somewhere. It writes nothing, so this is silent.
    reader.connect(this.context.destination);
    microphone.getAudioTracks()[0].onended = () => {
      if (run !== this.run) return;
      this.close();
      this.speechService.stop('subtitles');
      this.setState({ status: 'failed', problem: $t('The microphone was unplugged.') });
    };
  }

  /** Someone who is muted on the stream does not want to be written down either */
  private get isMuted() {
    const microphones = this.sourcesService.views
      .getSources()
      .filter(source => source.type === 'wasapi_input_capture');
    return microphones.length > 0 && microphones.every(source => source.muted);
  }

  private close() {
    this.waiting = [];
    this.microphone?.getTracks().forEach(track => track.stop());
    this.microphone = null;
    this.context?.close();
    this.context = null;
  }

  /* ---------- the text ---------- */

  private async work(run: number) {
    if (this.isWorking) return;
    this.isWorking = true;
    try {
      while (this.waiting.length) {
        const { text, original } = await this.understand(this.waiting.shift());
        if (run !== this.run) break;
        if (text) this.show(text, original);
      }
    } catch (e: unknown) {
      if (run === this.run) {
        console.error('[Subtitles]', e);
        // Starts what stopped again
        this.turnOn();
      }
    } finally {
      this.isWorking = false;
    }
  }

  private async understand(samples: Float32Array) {
    const { spoken, shown, showOriginal } = this.state;
    let language = spoken;
    let original = '';
    if (spoken === 'auto' || spoken === shown || spoken === 'en' || showOriginal) {
      const heard = await this.speechService.recognise(samples, spoken);
      original = cleanSpeech(heard.text);
      if (spoken === 'auto') language = heard.language;
      if (!original || language === shown) return { text: original, original: '' };
    }

    let english = original;
    if (language !== 'en') {
      const heard = await this.speechService.recognise(samples, language || 'auto', true);
      english = cleanSpeech(heard.text);
    }
    if (!english) return { text: '', original: '' };
    const [text] = await this.speechService.translate([forTranslation(english)], shown);
    return { text, original: showOriginal ? original : '' };
  }

  private show(text: string, original: string) {
    if (text) this.setState({ text });
    // Long enough to read it
    const duration = Math.min(9000, 2500 + (text.length + original.length) * 60);
    this.streamAlertsService.showWidget('subtitles', {
      text,
      original,
      size: this.state.size,
      until: Date.now() + duration,
    });
  }

  private save() {
    const { deviceId, spoken, shown, showOriginal, quality, size, status } = this.state;
    const settings = { deviceId, spoken, shown, showOriginal, quality, size };
    localStorage.setItem(STORAGE, JSON.stringify({ ...settings, on: status !== 'off' }));
  }

  private setState(patch: Partial<Omit<SubtitlesState, keyof RealmObject>>) {
    this.state.db.write(() => this.state.deepPatch(patch));
  }
}
