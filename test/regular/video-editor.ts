import test from 'ava';
import { quietCuts, sentences, spread, toWords } from '../../app/services/video-editor/captions';
import {
  bestMoments,
  loudness,
  LOUDNESS_PER_SECOND,
} from '../../app/services/video-editor/moments';
import { colors, pieces } from '../../app/services/video-editor/picture';
import {
  captions,
  changeClip,
  emptyProject,
  IClip,
  IMedia,
  IWord,
  makeClip,
  moveClip,
  outputSize,
  place,
  projectSeconds,
  removeItem,
  split,
} from '../../app/services/video-editor/project';
import { encoders, render } from '../../app/services/video-editor/render';

const media: IMedia = {
  path: 'C:\\Videos\\my stream.mp4',
  kind: 'video',
  duration: 100,
  width: 1920,
  height: 1080,
  fps: 60,
  audioTracks: 2,
  codec: 'h264',
};
const clip = (id: string, patch: Partial<IClip> = {}): IClip => ({
  ...makeClip(id, media),
  ...patch,
});
const project = (...clips: IClip[]) => ({ ...emptyProject('p', 'Test'), clips });
const word = (text: string, start: number, end: number): IWord => ({ text, start, end });

test('puts clips after each other, and lets transitions overlap', t => {
  const placed = place([
    clip('a', { start: 10, end: 20, transition: 'fade' }),
    clip('b', { end: 10, speed: 2 }),
    clip('c', { end: 1, transition: 'fade', transitionSeconds: 2 }),
  ]);
  t.deepEqual(
    placed.map(({ from, to, overlap }) => [from, to, overlap]),
    [
      [0, 10, 0],
      [10, 15, 0],
      [14.5, 15.5, 0.5],
    ],
  );
});

test('cuts a clip without losing anything', t => {
  const before = project(clip('a', { start: 10, end: 20, speed: 2, transition: 'fade' }));
  const after = split(before, 2, 'b');
  t.deepEqual(
    after.clips.map(({ id, start, end, transition }) => [id, start, end, transition]),
    [
      ['a', 10, 14, 'fade'],
      ['b', 14, 20, 'none'],
    ],
  );
  t.is(projectSeconds(after), projectSeconds(before));
  t.is(split(before, 0.01, 'c'), before);
  t.is(split(before, 50, 'c'), before);
});

test('moves, changes and removes clips', t => {
  const three = project(clip('a'), clip('b'), clip('c'));
  const ids = (p: typeof three) => p.clips.map(({ id }) => id).join('');
  t.is(ids(moveClip(three, 'a', 2)), 'bca');
  t.is(ids(moveClip(three, 'c', 0)), 'cab');
  t.is(ids(removeItem(three, 'b')), 'ac');
  const [changed] = changeClip(three, 'a', { start: -5, end: 500, speed: 100 }).clips;
  t.deepEqual([changed.start, changed.end, changed.speed], [0, 100, 4]);
});

test('knows the size of the result', t => {
  t.deepEqual(outputSize('16:9', 2160), { width: 3840, height: 2160 });
  t.deepEqual(outputSize('9:16', 1080), { width: 1080, height: 1920 });
  t.deepEqual(outputSize('4:5', 720), { width: 720, height: 900 });
});

test('pictures stay in shape and inside the screen', t => {
  const [whole] = pieces(clip('a'), 1080, 1920);
  t.deepEqual([whole.x, whole.y, whole.width, whole.height], [0, 656, 1080, 608]);
  t.is(pieces(clip('a', { fit: 'blur' }), 1080, 1920).length, 2);
  t.is(pieces(clip('a', { fit: 'blur' }), 1920, 1080).length, 1);
  const camera = { x: 0.7, y: 0.6, width: 0.3, height: 0.4 };
  ['fill', 'camera'].forEach(fit => {
    pieces(clip('a', { camera, fit: fit as IClip['fit'], focus: 1 }), 1080, 1920).forEach(piece => {
      const { x, y, width, height } = piece.from;
      t.true(x >= 0 && y >= 0 && x + width < 1.0001 && y + height < 1.0001);
      t.true(Math.abs((width * 1920) / (height * 1080) - piece.width / piece.height) < 0.01);
    });
  });
});

test('colors change only when asked', t => {
  t.is(colors(clip('a')), null);
  const gray = colors(clip('a', { look: 'gray' }));
  t.deepEqual(gray[0], gray[1]);
  t.true(Math.abs(gray[0].reduce((sum, x) => sum + x) - 1) < 0.0001);
});

test('captions follow the clip when it is cut and moved', t => {
  const words = [word('Hello', 11, 11.4), word('there.', 11.5, 12), word('Later', 30, 31)];
  const lines = {
    ...project(clip('x', { end: 5 }), clip('a', { start: 10, end: 20, captions: words })),
  };
  const line = captions({ ...lines, captionStyle: 'line' });
  t.deepEqual(
    line.map(item => item.words),
    [['Hello', 'there.']],
  );
  t.is(line[0].start, 6);
  const each = captions(lines);
  t.deepEqual(
    each.map(({ active, start }) => [active, start]),
    [
      [0, 6],
      [1, 6.5],
    ],
  );
});

test('puts the pieces of words together and leaves out sounds', t => {
  const words = [
    word(' Hel', 0, 0.2),
    word('lo', 0.2, 0.4),
    word(',', 0.4, 0.4),
    word(' [', 1, 1),
    word('Music', 1, 1.2),
    word(']', 1.2, 1.2),
    word(' bye', 2, 2.2),
  ];
  const found = toWords({ words, segments: [] }, 10);
  t.deepEqual(
    found.map(({ text }) => text),
    ['Hello,', 'bye'],
  );
  t.is(found[0].start, 10);
  const japanese = toWords({ words: [], segments: [word('こんにちは、皆さん。', 0, 2)] }, 0);
  t.is(japanese.map(({ text }) => text).join(''), 'こんにちは、皆さん。');
});

test('gives translated words their time', t => {
  const parts = sentences([word('How', 0, 1), word('are you?', 1, 2), word('Fine.', 5, 6)]);
  t.deepEqual(
    parts.map(({ text, start, end }) => [text, start, end]),
    [
      ['How are you?', 0, 2],
      ['Fine.', 5, 6],
    ],
  );
  const words = spread('Hvordan går det?', 0, 2);
  t.is(words.length, 3);
  t.is(words[2].end, 2);
});

test('cuts long sound where it is quiet', t => {
  const rate = 1000;
  const samples = Float32Array.from({ length: 50 * rate }, (_, i) =>
    i > 25 * rate && i < 25.5 * rate ? 0 : 0.5,
  );
  const [start, cut, , end] = quietCuts(samples, rate, 28);
  t.is(start, 0);
  t.true(cut >= 25 * rate && cut <= 25.5 * rate);
  t.is(end ?? samples.length, samples.length);
  t.deepEqual(quietCuts(samples.subarray(0, 100), rate, 28), [0, 100]);
});

test('finds the loudest moments', t => {
  const levels = Array.from({ length: 1000 * LOUDNESS_PER_SECOND }, (_, i) => {
    const second = i / LOUDNESS_PER_SECOND;
    return [300, 700].some(at => second >= at && second < at + 3) ? -8 : -35;
  });
  const moments = bestMoments(levels, 30, 2);
  t.is(moments.length, 2);
  t.true(moments[0].start < 300 && moments[0].end > 303);
  t.true(moments[1].start < 700 && moments[1].end > 703);
  t.deepEqual(bestMoments(levels.slice(0, 20), 30, 3), [{ start: 0, end: 10 }]);
  const [quiet, loud] = loudness(
    Int16Array.from({ length: 80 }, (_, i) => (i < 40 ? 0 : 20000)),
    80,
  );
  t.true(quiet < -60 && loud > -6);
});

test('asks for the right encoder', t => {
  t.true(encoders(3840, 2160, 144)[0].includes('hevc_nvenc'));
  t.true(encoders(1920, 1080, 240)[0].includes('h264_nvenc'));
  t.true(encoders(1920, 1080, 60).pop().includes('libx264'));
});

test('muted tracks are not in the finished video', t => {
  const output = {
    width: 1920,
    height: 1080,
    fps: 60,
    file: 'out.mp4',
    encoder: ['-c:v', 'libx264'],
    hardwareDecoding: false,
  };
  const { graph, args } = render(project(clip('a', { volumes: [0, 1.5] })), output, [], null);
  t.false(graph.includes('[0:a:0]'));
  t.true(graph.includes('[0:a:1]'));
  t.true(args('filters.txt').includes(media.path));
});
