import https from 'https';
import { ClientRequest } from 'http';
import { Subject } from 'rxjs';
import { VORTEXDQ_SITE } from 'util/vortexdq-api';
import { parseKickEvent, TKickEvent } from './kick-events';

const MIN_DELAY = 3 * 1000;
const MAX_DELAY = 2 * 60 * 1000;
/** The server says something every 20 seconds */
const SILENCE = 50 * 1000;

/**
 * Follows chat and events of the user's Kick channel. Kick only sends them to a web server, so
 * they come through vortexdq.com, see `server/kick`.
 */
export class KickChat {
  events = new Subject<TKickEvent>();

  private request: ClientRequest | null = null;
  private timer = 0;
  private delay = MIN_DELAY;
  private running = false;

  constructor(private getToken: () => string, private refreshToken: () => Promise<void>) {}

  start() {
    if (this.running) return;
    this.running = true;
    this.delay = MIN_DELAY;
    this.connect();
  }

  stop() {
    this.running = false;
    window.clearTimeout(this.timer);
    this.request?.destroy();
    this.request = null;
  }

  private connect() {
    const headers = { Authorization: `Bearer ${this.getToken()}`, 'User-Agent': 'VortexDQ-Studio' };
    let finished = false;
    const again = (status = 0) => {
      if (finished || !this.running || this.request !== request) return;
      finished = true;
      this.retry(status);
    };

    const request = https.get(`${VORTEXDQ_SITE}/studio/kick/events`, { headers }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        again(response.statusCode);
        return;
      }
      this.delay = MIN_DELAY;
      let buffer = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        buffer += chunk;
        const messages = buffer.split('\n\n');
        buffer = messages.pop() ?? '';
        messages.forEach(message => this.read(message));
      });
      response.on('error', () => again());
      response.on('close', () => again());
    });
    this.request = request;
    request.setTimeout(SILENCE, () => request.destroy());
    request.on('error', () => again());
    request.on('close', () => again());
  }

  private async retry(status: number) {
    if (status === 401) {
      try {
        await this.refreshToken();
      } catch (e: unknown) {
        // Kick no longer accepts the account, and the user has been asked to connect it again
        const reason = (e as { status?: number }).status;
        if (reason === 400 || reason === 401) return this.stop();
      }
    }
    if (!this.running) return;
    this.timer = window.setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(MAX_DELAY, this.delay * 2);
  }

  private read(message: string) {
    if (!message.startsWith('data: ')) return;
    try {
      const { type, event } = JSON.parse(message.slice(6));
      const parsed = parseKickEvent(type, event);
      if (parsed) this.events.next(parsed);
    } catch (e: unknown) {
      console.warn('[Alerts] Kick sent something unknown');
    }
  }
}
