import {
  JsonrpcService,
  NotificationsService,
  StreamingService,
  VortexdqAccountService,
} from 'app-services';
import { Subject } from 'rxjs';
import { Inject, Service } from 'services/core';
import { $t } from 'services/i18n';
import { ENotificationType } from 'services/notifications';
import type { TDisplayType } from 'services/settings-v2';
import { EStreamingState } from 'services/streaming/streaming-api';
import { createStreamError, TStreamErrorType } from 'services/streaming/stream-error';
import { vortexdqApi, VortexdqApiError } from 'util/vortexdq-api';

const POLL_INTERVAL = 10 * 1000;

/** How many places one output can go to. The server checks this as well. */
export const MAX_MULTISTREAM_TARGETS = 4;

export interface IMultistreamTarget {
  name: string;
  /** Holds the stream key */
  url: string;
  platform: string;
}

export interface IRemoteStream {
  isLive: boolean;
  targets: { name: string; platform: string }[];
}

export interface IMultistreamSession {
  token: string;
  server: string;
  key: string;
  maxKbps: number;
}

interface IMultistreamStatus {
  state: 'waiting' | 'live' | 'ended';
  reason: string;
  targets: {
    name: string;
    state: 'waiting' | 'connecting' | 'live' | 'retrying' | 'failed';
    reason: string;
    /** How often the platform cut it off after it worked */
    drops?: number;
  }[];
}

const ERROR_TYPES: Dictionary<TStreamErrorType> = {
  unauthorized: 'MULTISTREAM_SIGN_IN',
  daily_limit: 'MULTISTREAM_DAILY_LIMIT',
  busy: 'MULTISTREAM_BUSY',
  too_many_targets: 'MULTISTREAM_TOO_MANY',
  unknown_platform: 'MULTISTREAM_UNKNOWN_PLATFORM',
  invalid_target: 'MULTISTREAM_INVALID_TARGET',
  not_live: 'MULTISTREAM_NOT_LIVE',
};

/**
 * Sends one stream to several platforms. Studio streams to the VortexDQ server, which copies it to
 * each platform (see `server/multistream`). Stream keys go there over HTTPS when the user goes
 * live, and the server forgets them when the stream ends.
 */
export class MultistreamService extends Service {
  @Inject() private vortexdqAccountService: VortexdqAccountService;
  @Inject() private notificationsService: NotificationsService;
  @Inject() private jsonrpcService: JsonrpcService;
  @Inject() private streamingService: StreamingService;

  /** Another device of this account took over the stream */
  moved = new Subject<void>();

  private sessions: Partial<Record<TDisplayType, IMultistreamSession>> = {};
  /** Problems the user already knows about */
  private reported = new Set<string>();
  private timer = 0;

  init() {
    super.init();
    this.streamingService.streamingStatusChange.subscribe(status => {
      if (status === EStreamingState.Offline) this.stop();
    });
  }

  /**
   * @param shift whether another device of this account may take over the stream (Stream Shift)
   * @returns where OBS has to stream to
   */
  start(display: TDisplayType, targets: IMultistreamTarget[], shift = false) {
    return this.open(display, 'multistream/sessions', { display, targets, shift });
  }

  /** Takes over the stream of another device. The server already knows where that one goes. */
  takeOver() {
    return this.open('horizontal', 'multistream/switch', {});
  }

  /** Whether another device of this account is live with Stream Shift on */
  async fetchRemoteStream(): Promise<IRemoteStream> {
    return vortexdqApi<IRemoteStream>('multistream/live', {
      token: await this.vortexdqAccountService.getAccessToken(),
    });
  }

  private async open(
    display: TDisplayType,
    path: string,
    json: object,
  ): Promise<IMultistreamSession> {
    let session: IMultistreamSession;
    try {
      const token = await this.vortexdqAccountService.getAccessToken();
      session = await vortexdqApi<IMultistreamSession>(path, { token, json });
    } catch (e: unknown) {
      const error = e instanceof VortexdqApiError ? e : null;
      console.error('Could not start multistreaming', error?.status, error?.code);
      const code = error?.status === 401 ? 'unauthorized' : error?.code;
      throw createStreamError(ERROR_TYPES[code] ?? 'MULTISTREAM_UNAVAILABLE');
    }

    this.sessions[display] = session;
    this.reported.clear();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.checkAll(), POLL_INTERVAL);
    return session;
  }

  stop() {
    window.clearInterval(this.timer);
    const sessions = Object.values(this.sessions);
    this.sessions = {};
    sessions.forEach(({ token }) =>
      // The server also notices by itself that the stream has stopped
      vortexdqApi('multistream/session', { token, method: 'DELETE' }).catch(() => {}),
    );
  }

  private checkAll() {
    (Object.keys(this.sessions) as TDisplayType[]).forEach(display => this.check(display));
  }

  private async check(display: TDisplayType) {
    const session = this.sessions[display];
    let status: IMultistreamStatus;
    try {
      status = await vortexdqApi<IMultistreamStatus>('multistream/session', {
        token: session.token,
      });
    } catch (e: unknown) {
      // Anything else is a hiccup of the connection, the stream itself can be fine
      if (!(e instanceof VortexdqApiError) || e.status !== 404) return;
      status = { state: 'ended', reason: 'restart', targets: [] };
    }
    if (this.sessions[display] !== session) return;

    if (status.state === 'ended') {
      delete this.sessions[display];
      if (status.reason === 'moved') {
        this.moved.next();
        return;
      }
      this.warn(this.getEndMessage(status.reason));
      return;
    }

    status.targets.forEach(({ name, state, reason, drops }) => {
      const id = `${display} ${name}`;
      if (drops >= 2 && !this.reported.has(`${id} drops`)) {
        this.reported.add(`${id} drops`);
        this.warn(
          reason === 'bitrate'
            ? $t('%{name} keeps cutting off your stream, because the bitrate is too high.', {
                name,
              })
            : $t('%{name} keeps cutting off your stream. Try a lower bitrate.', { name }),
        );
      }
      if (state === 'live') this.reported.delete(id);
      if (state !== 'failed' || this.reported.has(id)) return;

      this.reported.add(id);
      this.warn(
        reason === 'unreachable' || reason === 'certificate'
          ? $t('%{name} could not be reached. Your other platforms are not affected.', { name })
          : $t(
              '%{name} did not accept the stream. Check its stream key. Your other platforms are not affected.',
              { name },
            ),
      );
    });
  }

  private getEndMessage(reason: string) {
    switch (reason) {
      case 'bitrate':
        return $t(
          'Multistreaming stopped, because the bitrate is too high. Lower it and go live again.',
        );
      case 'daily_limit':
        return $t('Multistreaming stopped, because you have used it up for today.');
      case 'replaced':
        return $t('Your account went live on another device, so the stream here has ended.');
      case 'too_long':
        return $t('Multistreaming stopped after 12 hours. Go live again to continue.');
      default:
        return $t('Multistreaming stopped on the server. Stop your stream and go live again.');
    }
  }

  private warn(message: string) {
    this.notificationsService.push({
      message,
      type: ENotificationType.WARNING,
      lifeTime: -1,
      action: this.jsonrpcService.createRequest(
        Service.getResourceId(this.notificationsService),
        'showNotifications',
      ),
    });
  }
}
