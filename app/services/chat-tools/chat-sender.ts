import { platformAuthorizedRequest } from 'services/platforms/utils';
import { IChatMessage, shorten, TChatPlatform } from './rules';

/** Letters in one message, and milliseconds between two */
const LIMITS = {
  twitch: { length: 480, pause: 1500 },
  kick: { length: 480, pause: 1500 },
  youtube: { length: 195, pause: 6000 },
};
const MAX_WAITING = 5;
/**
 * YouTube gives all users of Studio together a limited number of requests per day, and writing or
 * removing costs ten times as much as reading.
 */
const YOUTUBE_PER_STREAM = 30;
const REMEMBER = 2 * 60 * 1000;
const TIMEOUT_MINUTES = 10;

interface IChannels {
  twitch: string;
  kick: string;
  /** Empty when not live there */
  youtubeChat: string;
}

/** Writes in chat as the streamer, and removes messages and people. */
export class ChatSender {
  private waiting: { platform: TChatPlatform; text: string }[] = [];
  private busy = new Set<TChatPlatform>();
  private sent: { text: string; at: number }[] = [];
  private youtubeUsed = 0;

  constructor(
    private getChannels: () => IChannels,
    private onProblem: (platform: TChatPlatform, what: 'write' | 'remove' | 'limit') => void,
  ) {}

  newStream() {
    this.youtubeUsed = 0;
  }

  /** The platforms that can be written to now */
  get platforms() {
    const { twitch, kick, youtubeChat } = this.getChannels();
    return ([
      twitch && 'twitch',
      kick && 'kick',
      youtubeChat && 'youtube',
    ] as TChatPlatform[]).filter(platform => platform);
  }

  send(platform: TChatPlatform, text: string) {
    const queued = this.waiting.filter(item => item.platform === platform);
    if (!text.trim() || queued.length >= MAX_WAITING) return;
    this.waiting.push({ platform, text: shorten(text.trim(), LIMITS[platform].length) });
    this.next(platform);
  }

  /** Whether the streamer's account wrote this for us, so it should not be answered */
  isOwn(text: string) {
    const same = (value: string) => value.replace(/\s+/g, ' ').trim();
    this.sent = this.sent.filter(item => item.at > Date.now() - REMEMBER);
    return this.sent.some(item => same(item.text) === same(text));
  }

  async remove(message: IChatMessage) {
    const { twitch, youtubeChat } = this.getChannels();
    await this.try(message.platform, 'remove', () => {
      const id = encodeURIComponent(message.id);
      switch (message.platform) {
        case 'twitch':
          return this.request(
            'twitch',
            'DELETE',
            `https://api.twitch.tv/helix/moderation/chat?broadcaster_id=${twitch}&moderator_id=${twitch}&message_id=${id}`,
          );
        case 'kick':
          return this.request('kick', 'DELETE', `https://api.kick.com/public/v1/chat/${id}`);
        case 'youtube':
          if (!youtubeChat || !this.useYoutube()) return Promise.resolve();
          return this.request(
            'youtube',
            'DELETE',
            `https://www.googleapis.com/youtube/v3/liveChat/messages?id=${id}`,
          );
      }
    });
  }

  async timeOut(message: IChatMessage) {
    const { twitch, kick, youtubeChat } = this.getChannels();
    await this.try(message.platform, 'remove', () => {
      switch (message.platform) {
        case 'twitch':
          return this.request(
            'twitch',
            'POST',
            `https://api.twitch.tv/helix/moderation/bans?broadcaster_id=${twitch}&moderator_id=${twitch}`,
            {
              data: { user_id: message.userId, duration: TIMEOUT_MINUTES * 60, reason: 'Spam' },
            },
          );
        case 'kick':
          return this.request('kick', 'POST', 'https://api.kick.com/public/v1/moderation/bans', {
            broadcaster_user_id: Number(kick),
            user_id: Number(message.userId.replace('kick-', '')),
            duration: TIMEOUT_MINUTES,
            reason: 'Spam',
          });
        case 'youtube':
          if (!youtubeChat || !this.useYoutube()) return Promise.resolve();
          return this.request(
            'youtube',
            'POST',
            'https://www.googleapis.com/youtube/v3/liveChat/bans?part=snippet',
            {
              snippet: {
                liveChatId: youtubeChat,
                type: 'temporary',
                banDurationSeconds: TIMEOUT_MINUTES * 60,
                bannedUserDetails: { channelId: message.userId },
              },
            },
          );
      }
    });
  }

  private async next(platform: TChatPlatform) {
    if (this.busy.has(platform)) return;
    const index = this.waiting.findIndex(item => item.platform === platform);
    if (index < 0) return;
    const [{ text }] = this.waiting.splice(index, 1);
    this.busy.add(platform);
    await this.try(platform, 'write', () => this.write(platform, text));
    window.setTimeout(() => {
      this.busy.delete(platform);
      this.next(platform);
    }, LIMITS[platform].pause);
  }

  private async write(platform: TChatPlatform, text: string) {
    const { twitch, kick, youtubeChat } = this.getChannels();
    // Before it is sent, because it can come back in the chat before the answer does
    this.sent.push({ text, at: Date.now() });
    if (platform === 'twitch' && twitch) {
      await this.request('twitch', 'POST', 'https://api.twitch.tv/helix/chat/messages', {
        broadcaster_id: twitch,
        sender_id: twitch,
        message: text,
      });
    } else if (platform === 'kick' && kick) {
      await this.request('kick', 'POST', 'https://api.kick.com/public/v1/chat', {
        type: 'user',
        broadcaster_user_id: Number(kick),
        content: text,
      });
    } else if (platform === 'youtube' && youtubeChat) {
      if (!this.useYoutube()) return;
      await this.request(
        'youtube',
        'POST',
        'https://www.googleapis.com/youtube/v3/liveChat/messages?part=snippet',
        {
          snippet: {
            liveChatId: youtubeChat,
            type: 'textMessageEvent',
            textMessageDetails: { messageText: text },
          },
        },
      );
    }
  }

  private useYoutube() {
    if (this.youtubeUsed >= YOUTUBE_PER_STREAM) {
      this.onProblem('youtube', 'limit');
      return false;
    }
    this.youtubeUsed += 1;
    return true;
  }

  private request(platform: TChatPlatform, method: string, url: string, body?: object) {
    return platformAuthorizedRequest(platform, {
      url,
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  private async try(
    platform: TChatPlatform,
    what: 'write' | 'remove',
    run: () => Promise<unknown>,
  ) {
    try {
      await run();
    } catch (e: unknown) {
      console.warn(
        `[Chat tools] ${platform} refused to ${what}`,
        (e as { status?: number })?.status,
      );
      this.onProblem(platform, what);
    }
  }
}
