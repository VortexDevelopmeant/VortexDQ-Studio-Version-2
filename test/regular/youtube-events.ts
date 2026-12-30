import test from 'ava';
import {
  newSubscribers,
  nextPollDelay,
  parseYoutubeMessage,
} from '../../app/services/stream-alerts/youtube-events';

const author = { displayName: '@Some One', channelId: 'UC1' };

test('reads chat messages', t => {
  t.deepEqual(
    parseYoutubeMessage({
      id: 'm1',
      snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: 'hi <b>' } },
      authorDetails: author,
    }),
    {
      kind: 'chat',
      id: 'm1',
      userId: 'UC1',
      name: 'Some One',
      role: '',
      parts: [{ text: 'hi <b>' }],
    },
  );
});

test('reads donations and members', t => {
  const read = (snippet: object) => parseYoutubeMessage({ snippet, authorDetails: author });
  t.deepEqual(
    read({
      type: 'superChatEvent',
      superChatDetails: { amountDisplayString: '\u20ac5.00', userComment: 'gg' },
    }),
    { kind: 'superchat', name: 'Some One', amount: '\u20ac5.00', message: 'gg' },
  );
  t.like(read({ type: 'newSponsorEvent' }), { kind: 'member', months: 1 });
  t.like(
    read({ type: 'memberMilestoneChatEvent', memberMilestoneChatDetails: { memberMonth: 7 } }),
    { kind: 'member', months: 7 },
  );
  t.like(
    read({
      type: 'membershipGiftingEvent',
      membershipGiftingDetails: { giftMembershipsCount: 5 },
    }),
    { kind: 'gift', amount: 5 },
  );
});

test('removes what moderators remove, and survives anything unknown', t => {
  t.deepEqual(
    parseYoutubeMessage({
      snippet: {
        type: 'messageDeletedEvent',
        messageDeletedDetails: { deletedMessageId: 'm1' },
      },
    }),
    { kind: 'remove-message', id: 'm1' },
  );
  for (const odd of [null, {}, { snippet: {} }, { snippet: { type: 'somethingNew' } }]) {
    t.is(parseYoutubeMessage(odd), null);
  }
  t.notThrows(() => parseYoutubeMessage({ snippet: { type: 'textMessageEvent' } }));
});

test('only announces new subscribers', t => {
  const items = [
    { id: 'c', subscriberSnippet: { title: 'C' } },
    { id: 'b', subscriberSnippet: { title: 'B' } },
    { id: 'a', subscriberSnippet: { title: 'A' } },
  ];
  t.deepEqual(newSubscribers(items, new Set(['a'])), ['B', 'C']);
});

test('asks less often when the chat is quiet', t => {
  t.is(nextPollDelay(2000, 0), 10000);
  t.is(nextPollDelay(2000, 3), 25000);
  t.is(nextPollDelay(60000, 0), 60000);
  t.is(nextPollDelay(undefined, 0), 10000);
});
