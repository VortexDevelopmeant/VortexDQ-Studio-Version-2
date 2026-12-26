import uuid from 'uuid/v4';
import { Subject } from 'rxjs';
import { vortexdqApi, VortexdqApiError } from 'util/vortexdq-api';

const RELAY_URL = 'wss://vortexdq.com/studio/relay';
const CLIENT_ID_KEY = 'VortexdqStudioClientId';
const REFRESH_MARGIN = 5 * 60 * 1000;
const MAX_RETRY_DELAY = 30 * 1000;

interface IRelayToken {
  token: string;
  expiresAt: string;
}

export interface IRelayMessage {
  /** Client ID of the sender, set by the relay */
  from: string;
  data: Dictionary<any> & { event: string };
}

/**
 * The control channel between this studio and its guests. The relay only connects clients of the
 * same account's room: guests get in with an invite, and `from` can't be forged.
 */
export class GuestRelay {
  message = new Subject<IRelayMessage>();
  connected = new Subject<boolean>();

  private socket: WebSocket | null = null;
  private active = false;
  private retries = 0;
  private retryTimer = 0;
  private refreshTimer = 0;

  constructor(private getAccessToken: () => Promise<string>) {}

  /** Identifies this installation. Guests find the studio by it, so it is kept between runs. */
  get clientId() {
    return localStorage.getItem(CLIENT_ID_KEY) || this.createClientId();
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.retries = 0;
    this.connect();
  }

  stop() {
    this.active = false;
    window.clearTimeout(this.retryTimer);
    window.clearTimeout(this.refreshTimer);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.connected.next(false);
  }

  send(to: string, data: Dictionary<unknown> & { event: string }) {
    this.sendRaw({ to, data, type: 'control' });
  }

  private createClientId() {
    const id = `studio-${uuid()}`;
    localStorage.setItem(CLIENT_ID_KEY, id);
    return id;
  }

  private sendRaw(message: object) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ id: uuid(), ...message }));
  }

  private async fetchToken(): Promise<IRelayToken> {
    const request = async () =>
      vortexdqApi<IRelayToken>('relay/token', {
        token: await this.getAccessToken(),
        json: { clientId: this.clientId },
      });

    try {
      return await request();
    } catch (e: unknown) {
      if (!(e instanceof VortexdqApiError) || e.status !== 409) throw e;
      // This installation was used with another VortexDQ account before
      this.createClientId();
      return request();
    }
  }

  private async connect() {
    let token: IRelayToken;
    try {
      token = await this.fetchToken();
    } catch (e: unknown) {
      console.warn('[Guests] Could not get a relay token', e);
      this.retry();
      return;
    }
    if (!this.active) return;

    // Browsers can't set headers on a WebSocket, so the token goes in as a subprotocol
    const socket = new WebSocket(RELAY_URL, ['vdq-relay', token.token]);
    this.socket = socket;

    socket.onmessage = event => {
      if (this.socket !== socket) return;
      const message = JSON.parse(event.data);
      if (message.type === 'welcome') {
        this.retries = 0;
        this.scheduleRefresh(token);
        this.connected.next(true);
      } else if (message.type === 'control' && typeof message.data?.event === 'string') {
        this.message.next({ from: message.from, data: message.data });
      }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.connected.next(false);
      this.retry();
    };
  }

  private scheduleRefresh(token: IRelayToken) {
    window.clearTimeout(this.refreshTimer);
    const delay = new Date(token.expiresAt).getTime() - Date.now() - REFRESH_MARGIN;
    this.refreshTimer = window.setTimeout(async () => {
      try {
        const next = await this.fetchToken();
        this.sendRaw({ type: 'refresh', token: next.token });
        this.scheduleRefresh(next);
      } catch (e: unknown) {
        // The relay closes the connection when the token runs out, which reconnects
        console.warn('[Guests] Could not renew the relay token', e);
      }
    }, Math.max(delay, 30 * 1000));
  }

  private retry() {
    if (!this.active) return;
    window.clearTimeout(this.retryTimer);
    const delay = Math.min(MAX_RETRY_DELAY, 1000 * 2 ** this.retries++);
    this.retryTimer = window.setTimeout(() => this.connect(), delay);
  }
}
