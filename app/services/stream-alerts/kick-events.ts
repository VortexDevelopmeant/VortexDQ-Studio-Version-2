/** Reads what Kick sends about a channel. Has no side effects, so it can be tested. */

export type TKickEvent =
  | {
      kind: 'chat';
      id: string;
      userId: string;
      name: string;
      parts: { text: string; image?: string }[];
      role: 'streamer' | 'mod' | '';
    }
  | { kind: 'follow'; name: string }
  | { kind: 'subscription'; name: string; months: number }
  | { kind: 'gift'; name: string; amount: number }
  | { kind: 'kicks'; name: string; amount: number; message: string };

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const nameOf = (user: any) => text(user?.username) || 'Someone';

function roleOf(user: any) {
  const badges: any[] = Array.isArray(user?.identity?.badges) ? user.identity.badges : [];
  if (badges.some(badge => badge?.type === 'broadcaster')) return 'streamer';
  return badges.some(badge => badge?.type === 'moderator') ? 'mod' : '';
}

/** Kick writes emotes as [emote:123:name] */
function splitEmotes(content: string) {
  return content
    .split(/(\[emote:\d+:[^\]]*\])/)
    .filter(part => part)
    .map(part => {
      const [, id, name] = /^\[emote:(\d+):([^\]]*)\]$/.exec(part) ?? [];
      return id
        ? { text: name || 'emote', image: `https://files.kick.com/emotes/${id}/fullsize` }
        : { text: part };
    });
}

export function parseKickEvent(type: string, event: any): TKickEvent | null {
  if (!event) return null;
  switch (type) {
    case 'chat.message.sent':
      return {
        kind: 'chat',
        id: text(event.message_id),
        // Marked, because another platform can use the same number for someone else
        userId: `kick-${event.sender?.user_id ?? ''}`,
        name: nameOf(event.sender),
        parts: splitEmotes(text(event.content)),
        role: roleOf(event.sender),
      };
    case 'channel.followed':
      return { kind: 'follow', name: nameOf(event.follower) };
    case 'channel.subscription.new':
    case 'channel.subscription.renewal':
      return {
        kind: 'subscription',
        name: nameOf(event.subscriber),
        months: Number(event.duration) || 1,
      };
    case 'channel.subscription.gifts':
      return { kind: 'gift', name: nameOf(event.gifter), amount: event.giftees?.length || 1 };
    case 'kicks.gifted':
      return {
        kind: 'kicks',
        name: nameOf(event.sender),
        amount: Number(event.gift?.amount) || 0,
        message: text(event.gift?.message),
      };
    default:
      return null;
  }
}
