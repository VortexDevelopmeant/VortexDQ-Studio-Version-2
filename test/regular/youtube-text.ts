import test from 'ava';
import { youtubeDescription, youtubeTitle } from '../../app/services/platforms/youtube/text';

test('always gives YouTube a title it accepts', t => {
  t.is(youtubeTitle('My stream', 'x'), 'My stream');
  for (const empty of [undefined, '', '   ', '<>', ' < \n > ']) {
    t.is(youtubeTitle(empty, 'Some One is live'), 'Some One is live');
  }
  t.is(youtubeTitle('', ''), 'Live');
  t.is(youtubeTitle('<b>Hi</b>\nthere ', 'x'), 'bHi/b there');
  t.is(youtubeTitle('a'.repeat(150), 'x').length, 100);

  const portrait = youtubeTitle('a'.repeat(150), 'x', ' (Portrait)');
  t.is(portrait.length, 100);
  t.true(portrait.endsWith('a (Portrait)'));

  const emoji = youtubeTitle('\u{1F600}'.repeat(51) + 'b', 'x');
  t.is(emoji, '\u{1F600}'.repeat(50));
});

test('cleans the description', t => {
  t.is(youtubeDescription(undefined), '');
  t.is(youtubeDescription('Line <1>\nLine 2'), 'Line 1\nLine 2');
  t.true(Buffer.byteLength(youtubeDescription('\u00e9'.repeat(6000))) <= 5000);
});
