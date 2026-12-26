import { Subject } from 'rxjs';

const EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws?keepalive_timeout_seconds=30';
const MAX_RETRY_DELAY = 60 * 1000;
const SEEN_MESSAGES = 200;

export interface IEventSubSubscription {
  type: string;
  version: string;
  condition: Dictionary<string>;
}

export interface IEventSubEvent {
  type: string;
  event: any;
}

/**
 * Receives events of a Twitch channel over a WebSocket (EventSub). Reconnects by itself until
 * `stop()` is called.
 */
export class TwitchEventSub {
  events = new Subject<IEventSubEvent>();
  connected = new Subject<boolean>();

  private socket: WebSocket | null = null;
  /** Still delivers events while a new connection takes over */
  private movingFrom: WebSocket | null = null;
  private subscriptions: IEventSubSubscription[] = [];
  private seen: string[] = [];
  private keepaliveSeconds = 30;
  private watchdog = 0;
  private retryTimer = 0;
  private retries = 0;

  /** @param subscribe sends the subscription to Twitch. Rejects if Twitch refuses it. */
  constructor(
    private subscribe: (subscription: IEventSubSubscription, sessionId: string) => Promise<unknown>,
    private url = EVENTSUB_URL,
  ) {}

  start(subscriptions: IEventSubSubscription[]) {
    this.stop();
    this.subscriptions = subscriptions;
    this.open(this.url);
  }

  stop() {
    window.clearTimeout(this.watchdog);
    window.clearTimeout(this.retryTimer);
    this.retries = 0;
    this.movingFrom?.close();
    this.movingFrom = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.close();
      this.connected.next(false);
    }
  }

  /** @param previous the connection this one takes over from, when Twitch asked us to move */
  private open(url: string, previous?: WebSocket) {
    const socket = new WebSocket(url);
    this.socket = socket;

    socket.onmessage = message => {
      if (this.socket !== socket && this.movingFrom !== socket) return;
      this.receive(JSON.parse(message.data), socket, previous);
    };
    socket.onclose = () => {
      if (this.socket === socket) this.retry();
    };
    this.watch(socket);
  }

  private receive(message: any, socket: WebSocket, previous?: WebSocket) {
    const { message_id: id, message_type: type } = message.metadata;
    if (this.socket === socket) this.watch(socket);

    // Twitch sends a message again if it is not sure that it arrived
    if (this.seen.includes(id)) return;
    this.seen = [...this.seen, id].slice(-SEEN_MESSAGES);

    const session = message.payload.session;

    if (type === 'session_welcome') {
      this.keepaliveSeconds = session.keepalive_timeout_seconds || this.keepaliveSeconds;
      this.watch(socket);
      this.retries = 0;

      if (previous) {
        // Subscriptions move along with the session
        this.movingFrom = null;
        previous.close();
        this.connected.next(true);
      } else {
        this.subscribeAll(session.id, socket);
      }
    } else if (type === 'session_reconnect') {
      this.movingFrom = socket;
      this.open(session.reconnect_url, socket);
    } else if (type === 'notification') {
      this.events.next({
        type: message.payload.subscription.type,
        event: message.payload.event,
      });
    } else if (type === 'revocation') {
      console.warn('[Alerts] Twitch ended a subscription', message.payload.subscription.type);
    }
  }

  private async subscribeAll(sessionId: string, socket: WebSocket) {
    const results = await Promise.all(
      this.subscriptions.map(subscription =>
        this.subscribe(subscription, sessionId).then(
          () => true,
          () => {
            // For example a permission the user did not give: the other events still work
            console.warn('[Alerts] Twitch refused a subscription', subscription.type);
            return false;
          },
        ),
      ),
    );
    if (this.socket !== socket) return;

    if (results.some(ok => ok)) {
      this.connected.next(true);
    } else {
      this.retry();
    }
  }

  /** Twitch sends something at least every `keepaliveSeconds`, otherwise the connection is dead */
  private watch(socket: WebSocket) {
    window.clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => {
      if (this.socket === socket) this.retry();
    }, (this.keepaliveSeconds + 10) * 1000);
  }

  private retry() {
    const socket = this.socket;
    this.socket = null;
    this.movingFrom?.close();
    this.movingFrom = null;
    socket?.close();
    this.connected.next(false);

    window.clearTimeout(this.watchdog);
    window.clearTimeout(this.retryTimer);
    const delay = Math.min(MAX_RETRY_DELAY, 2000 * 2 ** this.retries);
    this.retries += 1;
    this.retryTimer = window.setTimeout(() => this.open(this.url), delay);
  }
}
