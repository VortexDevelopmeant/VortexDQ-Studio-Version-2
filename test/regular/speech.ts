import test from 'ava';
import {
  cleanSpeech,
  forTranslation,
  RATE,
  SpeechCutter,
  toWav,
} from '../../app/services/speech/audio';
import { newestModel } from '../../app/services/speech/languages';

const sound = (seconds: number, loudness: number) =>
  Float32Array.from(
    { length: Math.round(seconds * RATE) },
    (_, i) => loudness * Math.sin(i / 5) + 0.001 * Math.sin(i * 1.7),
  );

/** Feeds it in the small pieces a microphone gives */
function cut(...sounds: Float32Array[]) {
  const cutter = new SpeechCutter();
  const found: number[] = [];
  sounds.forEach(all => {
    for (let i = 0; i < all.length; i += 1000) {
      found.push(...cutter.add(all.slice(i, i + 1000)).map(piece => piece.length / RATE));
    }
  });
  return found;
}

test('cuts speech at pauses', t => {
  const pieces = cut(sound(2, 0), sound(2, 0.2), sound(1, 0), sound(1.5, 0.2), sound(1, 0));
  t.is(pieces.length, 2);
  t.true(Math.abs(pieces[0] - 2.75) < 0.1);
});

test('ignores silence and short clicks', t => {
  t.deepEqual(cut(sound(5, 0), sound(0.1, 0.5), sound(3, 0)), []);
});

test('does not wait forever for a pause', t => {
  const pieces = cut(sound(1, 0), sound(16, 0.2));
  t.is(pieces.length, 2);
  pieces.forEach(seconds => t.true(seconds <= 7.1));
});

test('writes a sound file', t => {
  const wav = toWav(Float32Array.from([0, 1, -1, 2]));
  t.is(wav.length, 52);
  t.is(wav.toString('latin1', 0, 4), 'RIFF');
  t.is(wav.readUInt32LE(24), 16000);
  t.deepEqual(
    [44, 46, 48, 50].map(at => wav.readInt16LE(at)),
    [0, 32767, -32767, 32767],
  );
});

test('leaves out what is not speech', t => {
  t.is(cleanSpeech(' [BLANK_AUDIO] '), '');
  t.is(cleanSpeech('(sighs) ♪ ...'), '');
  t.is(cleanSpeech(' Hello\n there. [Music]'), 'Hello there.');
  t.is(cleanSpeech('こんにちは'), 'こんにちは');
});

test('writes out words of streamers', t => {
  t.is(forTranslation('Thanks for the sub!'), 'Thanks for the subscription!');
  t.is(forTranslation('A submarine'), 'A submarine');
});

test('picks the newest finished translation', t => {
  const record = (version: string, fileType: string, more = {}) => ({
    version,
    fileType,
    fromLang: 'en',
    toLang: 'nb',
    filter_expression: '',
    attachment: { hash: '', size: 1, location: version + fileType },
    ...more,
  });
  const whole = (version: string, more = {}) =>
    ['model', 'lex', 'vocab'].map(type => record(version, type, more));
  const records = [
    ...whole('1.0'),
    ...whole('2.0'),
    ...whole('2.1a1'),
    ...whole('3.0', { filter_expression: 'env.channel == "nightly"' }),
    record('2.2', 'model'),
    ...whole('9.0', { toLang: 'es' }),
  ];
  t.deepEqual([...new Set(newestModel(records, 'nb').map(item => item.version))], ['2.0']);
  t.throws(() => newestModel(records, 'xx'));
});
