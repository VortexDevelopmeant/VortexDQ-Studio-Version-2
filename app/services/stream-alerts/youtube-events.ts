/** Reads what YouTube answers about a live chat. Has no side effects, so it can be tested. */

export interface IYoutubeChatPart {
  text: string;
}

export type TYoutubeEvent =
  | {
      kind: 'chat';
      id: string;
      userId: string;
      name: string;
      parts: IYoutubeChatPart[];
      role: 'streamer' | 'mod' | '';
      /** Written before Studio looked */
      old?: boolean;
    }
  | { kind: 'remove-message'; id: string }
  | { kind: 'remove-user'; userId: string }
  | { kind: 'superchat'; name: string; amount: string; message: string }
  | { kind: 'member'; name: string; months: number; message: string }
  | { kind: 'gift'; name: string; amount: number }
  | { kind: 'ended' };

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function roleOf(author: any) {
  if (author?.isChatOwner) return 'streamer';
  return author?.isChatModerator ? 'mod' : '';
}

export function parseYoutubeMessage(item: any): TYoutubeEvent | null {
  const { snippet, authorDetails } = item ?? {};
  if (!snippet) return null;
  const name = text(authorDetails?.displayName).replace(/^@/, '');

  switch (snippet.type) {
    case 'textMessageEvent':
      return {
        name,
        kind: 'chat',
        id: text(item.id),
        userId: text(authorDetails?.channelId),
        role: roleOf(authorDetails),
        parts: [{ text: text(snippet.textMessageDetails?.messageText ?? snippet.displayMessage) }],
      };
    case 'superChatEvent':
      return {
        name,
        kind: 'superchat',
        amount: text(snippet.superChatDetails?.amountDisplayString),
        message: text(snippet.superChatDetails?.userComment),
      };
    case 'superStickerEvent':
      return {
        name,
        kind: 'superchat',
        amount: text(snippet.superStickerDetails?.amountDisplayString),
        message: '',
      };
    case 'newSponsorEvent':
      return { name, kind: 'member', months: 1, message: '' };
    case 'memberMilestoneChatEvent':
      return {
        name,
        kind: 'member',
        months: Number(snippet.memberMilestoneChatDetails?.memberMonth) || 1,
        message: text(snippet.memberMilestoneChatDetails?.userComment),
      };
    case 'membershipGiftingEvent':
      return {
        name,
        kind: 'gift',
        amount: Number(snippet.membershipGiftingDetails?.giftMembershipsCount) || 1,
      };
    case 'messageDeletedEvent':
      return {
        kind: 'remove-message',
        id: text(snippet.messageDeletedDetails?.deletedMessageId),
      };
    case 'userBannedEvent':
      return {
        kind: 'remove-user',
        userId: text(snippet.userBannedDetails?.bannedUserDetails?.channelId),
      };
    case 'chatEndedEvent':
      return { kind: 'ended' };
    default:
      return null;
  }
}

/** Names of the subscribers that were not there at the last check, oldest first */
export function newSubscribers(items: any[], known: Set<string>): string[] {
  return items
    .filter(item => item?.id && !known.has(item.id))
    .map(item => text(item.subscriberSnippet?.title))
    .filter(name => name)
    .reverse();
}

const FAST = 10 * 1000;
const SLOW = 25 * 1000;

/**
 * Milliseconds until the next question. YouTube only allows a limited number per day for all users
 * of Studio together, so a quiet chat is asked less often.
 * @param quiet answers in a row without a new message
 */
export function nextPollDelay(allowed: unknown, quiet: number) {
  const wanted = quiet >= 3 ? SLOW : FAST;
  return Math.max(wanted, Number(allowed) || 0);
}
