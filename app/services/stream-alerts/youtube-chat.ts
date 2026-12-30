import { Subject } from 'rxjs';
import {
  newSubscribers,
  nextPollDelay,
  parseYoutubeMessage,
  TYoutubeEvent,
} from './youtube-events';

const API = 'https://www.googleapis.com/youtube/v3';
const SUBSCRIBER_INTERVAL = 90 * 1000;
const RETRY_DELAY = 30 * 1000;
/** Reasons that do not go away by asking again */
const FINAL_REASONS = [
  'quotaExceeded',
  'dailyLimitExceeded',
  'liveChatDisabled',
  'liveChatEnded',
  'liveChatNotFound',
];

export type TYoutubeChatEvent = TYoutubeEvent | { kind: 'subscriber'; name: string };

/** Follows the chat and new subscribers of one YouTube broadcast until `stop()` is called. */
export class YoutubeChat {
  events = new Subject<TYoutubeChatEvent>();
  /** Why it stopped by itself, for example `quotaExceeded` */
  stopped = new Subject<string>();

  /** For writing in the chat that is being followed */
  chatId = '';

  private timers: number[] = [];
  /** Goes up when a broadcast starts or stops, so answers for the last one are dropped */
  private run = 0;

  /** @param request sends an authorized GET request and returns the parsed answer */
  constructor(private request: (url: string) => Promise<any>) {}

  start(broadcastId: string) {
    this.stop();
    const { run } = this;
    this.followChat(broadcastId, run);
    this.followSubscribers(run);
  }

  stop() {
    this.run += 1;
    this.chatId = '';
    this.timers.forEach(timer => window.clearTimeout(timer));
    this.timers = [];
  }

  private async followChat(broadcastId: string, run: number) {
    let chatId = '';
    let page = '';
    let quiet = 0;

    while (this.run === run) {
      let delay = RETRY_DELAY;
      try {
        if (!chatId) {
          const { items } = await this.request(
            `${API}/liveBroadcasts?part=snippet&id=${encodeURIComponent(broadcastId)}`,
          );
          if (this.run !== run) return;
          chatId = items?.[0]?.snippet?.liveChatId ?? '';
          this.chatId = chatId;
        }
        if (chatId) {
          const query = new URLSearchParams({
            liveChatId: chatId,
            part: 'snippet,authorDetails',
            maxResults: '500',
            ...(page ? { pageToken: page } : {}),
          });
          const answer = await this.request(`${API}/liveChat/messages?${query}`);
          if (this.run !== run) return;

          const events = (answer.items ?? []).map(parseYoutubeMessage).filter((e: unknown) => e);
          // The first answer is the past: show the messages, but no alerts for old donations
          const isFirst = !page;
          events
            .filter((event: TYoutubeEvent) => !isFirst || event.kind === 'chat')
            .forEach((event: TYoutubeEvent) =>
              this.events.next(isFirst && event.kind === 'chat' ? { ...event, old: true } : event),
            );
          if (events.some((event: TYoutubeEvent) => event.kind === 'ended')) return;

          quiet = events.length ? 0 : quiet + 1;
          page = answer.nextPageToken || page;
          delay = nextPollDelay(answer.pollingIntervalMillis, quiet);
        }
      } catch (e: unknown) {
        if (this.giveUp(e, run)) return;
      }
      await this.wait(delay);
    }
  }

  private async followSubscribers(run: number) {
    const known = new Set<string>();
    let first = true;

    while (this.run === run) {
      try {
        const { items = [] } = await this.request(
          `${API}/subscriptions?part=subscriberSnippet&myRecentSubscribers=true&maxResults=50`,
        );
        if (this.run !== run) return;
        if (!first) {
          newSubscribers(items, known).forEach(name =>
            this.events.next({ name, kind: 'subscriber' }),
          );
        }
        items.forEach((item: any) => known.add(item.id));
        first = false;
      } catch (e: unknown) {
        if (this.giveUp(e, run)) return;
      }
      await this.wait(SUBSCRIBER_INTERVAL);
    }
  }

  private giveUp(e: any, run: number) {
    if (this.run !== run) return true;
    const reason = e?.result?.error?.errors?.[0]?.reason ?? '';
    console.warn('[Alerts] YouTube did not answer', e?.status ?? '', reason);
    if (!FINAL_REASONS.includes(reason)) return false;
    this.stopped.next(reason);
    return true;
  }

  private wait(delay: number) {
    return new Promise<void>(resolve => this.timers.push(window.setTimeout(resolve, delay)));
  }
}
