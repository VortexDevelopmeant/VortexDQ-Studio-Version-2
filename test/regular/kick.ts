import test from 'ava';
import { kickIngest } from '../../app/services/platforms/kick-ingest';
import { fitsKick, kickBitrate } from '../../app/services/platforms/kick-limits';
import { parseKickEvent } from '../../app/services/stream-alerts/kick-events';

test('Kick addresses get the path their servers need', t => {
  const full = 'rtmps://fa7.global-contribute.live-video.net:443/app';
  t.is(kickIngest('rtmps://fa7.global-contribute.live-video.net'), full);
  t.is(kickIngest('rtmps://fa7.global-contribute.live-video.net:443/app/'), full);
  t.is(kickIngest('rtmps://fa7.global-contribute.live-video.net/'), full);
  t.is(kickIngest('rtmps://stream.kick.com/123'), 'rtmps://stream.kick.com/123');
});

test('Kick chat messages keep their emotes', t => {
  const event = parseKickEvent('chat.message.sent', {
    message_id: 'm1',
    sender: { user_id: 5, username: 'Ann' },
    content: 'hi [emote:37226:KEKW] <b>you</b>',
  });
  t.deepEqual(event, {
    kind: 'chat',
    id: 'm1',
    userId: 'kick-5',
    name: 'Ann',
    role: '',
    parts: [
      { text: 'hi ' },
      { text: 'KEKW', image: 'https://files.kick.com/emotes/37226/fullsize' },
      { text: ' <b>you</b>' },
    ],
  });
});

test('Kick follows, subscriptions, gifts and KICKs are recognised', t => {
  t.deepEqual(parseKickEvent('channel.followed', { follower: { username: 'Ann' } }), {
    kind: 'follow',
    name: 'Ann',
  });
  t.deepEqual(
    parseKickEvent('channel.subscription.renewal', {
      subscriber: { username: 'Ann' },
      duration: 4,
    }),
    { kind: 'subscription', name: 'Ann', months: 4 },
  );
  t.deepEqual(
    parseKickEvent('channel.subscription.gifts', { gifter: { username: null }, giftees: [{}, {}] }),
    { kind: 'gift', name: 'Someone', amount: 2 },
  );
  t.deepEqual(
    parseKickEvent('kicks.gifted', {
      sender: { username: 'Ann' },
      gift: { amount: 100, message: 'gg' },
    }),
    { kind: 'kicks', name: 'Ann', amount: 100, message: 'gg' },
  );
  t.is(parseKickEvent('moderation.banned', {}), null);
  t.is(parseKickEvent('chat.message.sent', null), null);
});

test('what Kick would cut off is lowered or refused', t => {
  t.is(kickBitrate(10000), 7500);
  t.is(kickBitrate(8000), null);
  t.is(kickBitrate(6000), null);
  t.true(fitsKick(1920, 1080));
  t.true(fitsKick(1080, 1920));
  t.false(fitsKick(2560, 1440));
  t.false(fitsKick(1920, 1440));
});
