/** What the chat tools decide. Has no side effects, so it can be tested. */

export type TChatPlatform = 'twitch' | 'youtube' | 'kick';
export type TChatRole = 'streamer' | 'mod' | '';

export interface IChatMessage {
  platform: TChatPlatform;
  id: string;
  userId: string;
  name: string;
  role: TChatRole;
  parts: { text: string; emote?: string; image?: string }[];
  /** Written before Studio started to follow the chat */
  old?: boolean;
}

export interface IViewer {
  /** Platform and user ID */
  key: string;
  platform: TChatPlatform;
  name: string;
  messages: number;
  points: number;
}

export interface ISpamSettings {
  enabled: boolean;
  links: boolean;
  /** Websites that are fine, separated by spaces, commas or lines */
  allowedLinks: string;
  /** Words and phrases, separated by commas or lines */
  words: string;
  caps: boolean;
  repeats: boolean;
  symbols: boolean;
  /** Times someone out after three removed messages */
  timeout: boolean;
}

export type TSpamReason = 'link' | 'word' | 'caps' | 'repeat' | 'symbols';

export function textOf(message: Pick<IChatMessage, 'parts'>) {
  return message.parts
    .map(part => part.text)
    .join('')
    .trim();
}

export function viewerKey(message: Pick<IChatMessage, 'platform' | 'userId'>) {
  return `${message.platform}:${message.userId}`;
}

/** @returns the command without its exclamation mark, and what is behind it */
export function parseCommand(text: string): { name: string; rest: string } | null {
  const match = /^!([^\s!]{1,30})(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? { name: match[1].toLowerCase(), rest: (match[2] ?? '').trim() } : null;
}

/** The way a command is saved: without spaces and exclamation marks */
export function cleanCommandName(name: string) {
  return name.replace(/[\s!]/g, '').toLowerCase().slice(0, 30);
}

/** Fills in {name} and the like. In one go, so a name that looks like a placeholder stays a name. */
export function fillReply(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (all, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : all,
  );
}

const LINK = /(?:https?:\/\/|www\.)[^\s]+|(?:[a-z0-9-]+\.)+(?:com|net|org|gg|tv|io|me|co|xyz|ru|info|shop|store|site|online|link|live|app|dev|ly|to|cc|top|club|no|de|uk)(?![\w.-]*\w)(?:\/[^\s]*)?/gi;

/** Endings that are words too: someone who forgets a space after a sentence is not a spammer */
const WORDS_TOO = /^[^./]+\.(?:no|to|me|de|co|live|top|link|club|store|shop|online|app|site|info|cc)$/i;

function hostOf(link: string) {
  return link
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/)[0]
    .replace(/^.*@/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}

function listOf(text: string, separator: RegExp) {
  return text
    .toLowerCase()
    .split(separator)
    .map(item => item.trim())
    .filter(item => item);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @param before what this person wrote in the last half minute */
export function findSpam(
  message: Pick<IChatMessage, 'parts'>,
  settings: ISpamSettings,
  before: string[],
): TSpamReason | null {
  if (!settings.enabled) return null;
  const text = textOf(message);
  const written = message.parts
    .filter(part => !part.emote && !part.image)
    .map(part => part.text)
    .join(' ');

  const isBlocked = listOf(settings.words, /[,\n]/).some(word =>
    // Whole words only: a blocked "ass" should not hit "class"
    new RegExp(`(^|[^\\p{L}\\p{N}])${escaped(word)}($|[^\\p{L}\\p{N}])`, 'iu').test(text),
  );
  if (isBlocked) return 'word';

  if (settings.links) {
    const allowed = listOf(settings.allowedLinks, /[\s,]+/).map(hostOf);
    const links = (written.match(LINK) ?? []).filter(link => !WORDS_TOO.test(link));
    const hosts = links.map(hostOf);
    const isFine = (host: string) =>
      allowed.some(other => host === other || host.endsWith(`.${other}`));
    if (hosts.some(host => !isFine(host))) return 'link';
  }

  const letters = written.replace(/[^\p{L}]/gu, '');
  if (settings.caps && letters.length >= 12) {
    // Many alphabets have no capitals, and are the same both ways
    const capitals = [...letters].filter(letter => letter !== letter.toLowerCase()).length;
    if (capitals / letters.length > 0.75) return 'caps';
  }

  if (settings.repeats) {
    const same = before.filter(other => other.toLowerCase() === text.toLowerCase()).length;
    if (text && same >= 2) return 'repeat';
  }

  if (settings.symbols) {
    if (/([^\s\d])\1{14,}/u.test(written)) return 'symbols';
    const emotes = message.parts.filter(part => part.emote || part.image).length;
    const emoji = (written.match(/\p{Extended_Pictographic}/gu) ?? []).length;
    if (emotes + emoji > 12) return 'symbols';
  }
  return null;
}

/** Most first. Whoever got there with the same number stays in the order they came. */
export function ranking(viewers: Iterable<IViewer>, by: 'messages' | 'points', count: number) {
  return [...viewers]
    .filter(viewer => viewer[by] > 0)
    .sort((a, b) => b[by] - a[by])
    .slice(0, count);
}

export function placeOf(viewers: Iterable<IViewer>, key: string) {
  const all = [...viewers];
  const viewer = all.find(other => other.key === key);
  return viewer ? all.filter(other => other.points > viewer.points).length + 1 : 0;
}

/** @returns the ID of the video in a YouTube link, or an empty string */
export function youtubeId(text: string) {
  const match = /(?:youtube\.com\/(?:watch\?(?:[^\s]*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})(?![\w-])/i.exec(
    text,
  );
  return match?.[1] ?? '';
}

/** Cuts a text to what the platform takes, without cutting an emoji in half */
export function shorten(text: string, length: number) {
  const letters = [...text];
  if (text.length <= length) return text;
  let result = '';
  for (const letter of letters) {
    if (result.length + letter.length > length - 3) break;
    result += letter;
  }
  return `${result}...`;
}
