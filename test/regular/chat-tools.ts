import test from 'ava';
import {
  cleanCommandName,
  fillReply,
  findSpam,
  IViewer,
  parseCommand,
  placeOf,
  ranking,
  shorten,
  youtubeId,
} from '../../app/services/chat-tools/rules';
import { parseKickEvent } from '../../app/services/stream-alerts/kick-events';
import { parseYoutubeMessage } from '../../app/services/stream-alerts/youtube-events';

const settings = {
  enabled: true,
  links: true,
  allowedLinks: 'youtube.com, https://www.kick.com/',
  words: 'badword, very bad\nass',
  caps: true,
  repeats: true,
  symbols: true,
  timeout: false,
};
const spam = (text: string, before: string[] = [], patch = {}) =>
  findSpam({ parts: [{ text }] }, { ...settings, ...patch }, before);

test('reads commands', t => {
  t.deepEqual(parseCommand('!Discord'), { name: 'discord', rest: '' });
  t.deepEqual(parseCommand(' !sr  some song '), { name: 'sr', rest: 'some song' });
  t.is(parseCommand('hello !discord'), null);
  t.is(parseCommand('!'), null);
  t.is(parseCommand('!!!'), null);
  t.is(cleanCommandName(' !My Command'), 'mycommand');
});

test('fills in answers once', t => {
  t.is(
    fillReply('Hi {name}, {count} {other}', { name: '{count}', count: 3 }),
    'Hi {count}, 3 {other}',
  );
  t.is(fillReply('{constructor}', {}), '{constructor}');
});

test('finds links that are not allowed', t => {
  t.is(spam('look at https://evil.example/x'), 'link');
  t.is(spam('buy viewers at cheap-views.com now'), 'link');
  t.is(spam('https://youtube.com@evil.ru/watch'), 'link');
  t.is(spam('https://notyoutube.com/watch'), 'link');
  t.is(spam('https://www.youtube.com/watch?v=1'), null);
  t.is(spam('m.youtube.com/watch and kick.com/me'), null);
  t.is(spam('ok...so what. no problem, version 1.2.3'), null);
  t.is(spam('evil.com', [], { links: false }), null);
});

test('finds blocked words, but not inside other words', t => {
  t.is(spam('you BADWORD!'), 'word');
  t.is(spam('that is very bad'), 'word');
  t.is(spam('first class'), null);
});

test('finds shouting, repeating and walls of symbols', t => {
  t.is(spam('THIS IS REALLY LOUD'), 'caps');
  t.is(spam('LOL GG'), null);
  t.is(spam('これはとても長い日本語の文章です'), null);
  t.is(spam('hello', ['Hello', 'hello']), 'repeat');
  t.is(spam('hello', ['hello']), null);
  t.is(spam('a'.repeat(20)), 'symbols');
  t.is(spam('😂'.repeat(13)), 'symbols');
  t.is(spam('😂😂😂 nice'), null);
  const emotes = Array(13).fill({ text: 'KEKW', image: 'x' });
  t.is(findSpam({ parts: emotes }, settings, []), 'symbols');
  t.is(findSpam({ parts: emotes.slice(0, 5) }, settings, []), null);
  t.is(spam('badword', [], { enabled: false }), null);
});

test('ranks viewers', t => {
  const viewer = (key: string, messages: number, points: number): IViewer => ({
    key,
    messages,
    points,
    platform: 'kick',
    name: key,
  });
  const all = [viewer('a', 1, 50), viewer('b', 9, 20), viewer('c', 0, 50)];
  t.deepEqual(
    ranking(all, 'messages', 5).map(v => v.key),
    ['b', 'a'],
  );
  t.deepEqual(
    ranking(all, 'points', 2).map(v => v.key),
    ['a', 'c'],
  );
  t.is(placeOf(all, 'c'), 1);
  t.is(placeOf(all, 'b'), 3);
  t.is(placeOf(all, 'x'), 0);
});

test('reads YouTube links', t => {
  const id = 'dQw4w9WgXcQ';
  [
    'https://www.youtube.com/watch?v=',
    'youtu.be/',
    'https://youtube.com/shorts/',
    'https://m.youtube.com/watch?list=x&v=',
  ].forEach(link => t.is(youtubeId(`${link}${id} please`), id));
  t.is(youtubeId('some song'), '');
  t.is(youtubeId('https://evil.example/dQw4w9WgXcQ'), '');
});

test('shortens without breaking emoji', t => {
  t.is(shorten('hello', 5), 'hello');
  t.is(shorten('hello world', 8), 'hello...');
  t.is(shorten('aaaa😂😂', 7), 'aaaa...');
});

test('knows moderators and the streamer', t => {
  const kick = (badges: unknown) =>
    parseKickEvent('chat.message.sent', { content: 'x', sender: { identity: { badges } } }) as any;
  t.is(kick([{ type: 'moderator' }]).role, 'mod');
  t.is(kick([{ type: 'subscriber' }]).role, '');
  t.is(kick(null).role, '');
  const youtube = (authorDetails: object) =>
    parseYoutubeMessage({ authorDetails, snippet: { type: 'textMessageEvent' } }) as any;
  t.is(youtube({ isChatOwner: true }).role, 'streamer');
  t.is(youtube({ isChatModerator: true }).role, 'mod');
  t.is(youtube({}).role, '');
});

test('does not take a forgotten space for a link', t => {
  const { settings, message } = {
    settings: {
      enabled: true,
      links: true,
      allowedLinks: '',
      words: '',
      caps: false,
      repeats: false,
      symbols: false,
      timeout: false,
    },
    message: (text: string) => ({ parts: [{ text }] }),
  };
  const isLink = (text: string) => findSpam(message(text), settings, []) === 'link';
  ['that was good.no way', 'tell.me more', 'lets go live.top stream'].forEach(text =>
    t.false(isLink(text), text),
  );
  [
    'cheap.shop/followers',
    'https://tell.me',
    'www.good.no',
    'bigfollows.com',
    'x.y.live',
  ].forEach(text => t.true(isLink(text), text));
});
