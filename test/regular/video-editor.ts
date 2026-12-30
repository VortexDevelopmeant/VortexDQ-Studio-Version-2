import test from 'ava';
import { quietCuts, sentences, spread, toWords } from '../../app/services/video-editor/captions';
import {
  CENTERED,
  changePlacement,
  IMoveKey,
  placementAt,
  setKey,
} from '../../app/services/video-editor/curves';
import { EFFECTS, TEffectKind, wipeMask } from '../../app/services/video-editor/effects';
import {
  bestMoments,
  loudness,
  LOUDNESS_PER_SECOND,
} from '../../app/services/video-editor/moments';
import { colors, pieces } from '../../app/services/video-editor/picture';
import {
  captions,
  changeClip,
  completeProject,
  emptyProject,
  IClip,
  IMedia,
  IWord,
  layerRows,
  liftClip,
  makeClip,
  makeLayer,
  moveClip,
  outputSize,
  place,
  projectSeconds,
  removeItem,
  split,
} from '../../app/services/video-editor/project';
import { encoders, render } from '../../app/services/video-editor/render';
import { getEffectShader } from '../../app/services/video-editor/shaders';
import {
  cutOut,
  envelope,
  findOffset,
  silences,
  splitAt,
} from '../../app/services/video-editor/tools';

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
  const cameras = [
    { x: 0.7, y: 0.6, width: 0.3, height: 0.4 },
    { x: 0, y: 0, width: 0.2, height: 0.2, face: { x: 0.02, y: 0.1 } },
    { x: 0.8, y: 0, width: 0.2, height: 0.25 },
  ];
  ['fill', 'camera'].forEach(fit => {
    pieces(clip('a', { cameras, fit: fit as IClip['fit'], focus: 1 }), 1080, 1920).forEach(
      piece => {
        const { x, y, width, height } = piece.from;
        t.true(x >= 0 && y >= 0 && x + width < 1.0001 && y + height < 1.0001);
        t.true(Math.abs((width * 1920) / (height * 1080) - piece.width / piece.height) < 0.01);
      },
    );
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
  const { graph, args } = render(
    project(clip('a', { volumes: [0, 1.5] })),
    output,
    [],
    null,
    prepared,
  );
  t.false(graph.includes('[0:a:0]'));
  t.true(graph.includes('[0:a:1]'));
  t.true(args('filters.txt').includes(media.path));
});

/* ---------- parts of Kdenlive and Natron ---------- */

const key = (time: number, x: number): IMoveKey => ({ ...CENTERED, time, x });
const prepared = {
  baked: new Map<string, string>(),
  masks: new Map<string, string>(),
  parts: new Map(),
};

test('moves smoothly through the points, and never past them', t => {
  const keys = [key(0, 0), key(1, 1), key(2, 1), key(3, 0.5)];
  keys.forEach(({ time, x }) => t.is(placementAt(keys, time).x, x));
  t.is(placementAt(keys, -5).x, 0);
  t.is(placementAt(keys, 9).x, 0.5);
  let before = 0;
  for (let time = 0; time <= 1; time += 0.05) {
    const { x } = placementAt(keys, time);
    t.true(x >= before && x <= 1.000001);
    before = x;
  }
  for (let time = 1; time <= 2; time += 0.1) t.true(Math.abs(placementAt(keys, time).x - 1) < 1e-9);
  t.deepEqual(placementAt([], 3), CENTERED);
});

test('changes the place always, or at one moment when it moves', t => {
  const [only] = changePlacement([], 4, { scale: 2 });
  t.is(only.scale, 2);
  t.is(changePlacement([only], 8, { x: 0 }).length, 1);
  const two = setKey([only], 8, {});
  t.is(two.length, 2);
  const three = changePlacement(two, 6, { x: 0 });
  t.deepEqual(
    three.map(({ time, x }) => [time, x]),
    [
      [4, 0.5],
      [6, 0],
      [8, 0.5],
    ],
  );
});

test('cuts out words and silence, and keeps the rest', t => {
  const before = project(clip('a', { start: 10, end: 20, transition: 'fade' }), clip('b'));
  let count = 0;
  const makeId = () => `n${(count += 1)}`;
  const cuts = [
    { start: 5, end: 11 },
    { start: 14, end: 15 },
    { start: 14.5, end: 16 },
  ];
  const { clips } = cutOut(before, 'a', cuts, makeId);
  t.deepEqual(
    clips.map(({ start, end }) => [start, end]),
    [
      [11, 14],
      [16, 20],
      [0, 100],
    ],
  );
  t.is(clips[0].id, 'a');
  t.is(clips[1].transition, 'none');
  t.is(cutOut(before, 'a', [], makeId), before);
  t.is(splitAt(before, 'a', [9, 12, 15, 20], makeId).clips.length, 4);
});

test('finds silence between talking', t => {
  const levels = Array.from({ length: 200 }, (_, i) => (i >= 80 && i < 140 ? -65 : -20 - (i % 7)));
  const [found, ...others] = silences(levels, 100);
  t.is(others.length, 0);
  t.true(Math.abs(found.start - 104.15) < 0.06 && Math.abs(found.end - 106.85) < 0.06);
  // The same loudness all the time is not silence
  t.deepEqual(
    silences(
      Array.from({ length: 200 }, (_, i) => -30 - (i % 5)),
      0,
    ),
    [],
  );
});

test('finds the same sound in two files', t => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const steps = Array.from({ length: 300 }, () => random() ** 3 * 20000);
  const sound = (from: number, seconds: number) =>
    Int16Array.from({ length: seconds * 8000 }, (_, i) => {
      const time = from + i / 8000;
      return Math.sin(i) * steps[Math.floor(time * 10)] + (random() - 0.5) * 2000;
    });
  const main = envelope(sound(0, 25), 8000);
  const later = findOffset(main, envelope(sound(6.3, 8), 8000));
  t.true(Math.abs(later.seconds - 6.3) < 0.02);
  t.true(later.match > 1.8);
  const earlier = findOffset(envelope(sound(5, 8), 8000), envelope(sound(2, 20), 8000));
  t.true(Math.abs(earlier.seconds + 3) < 0.02);
  const other = Int16Array.from({ length: 64000 }, (_, i) => (random() * (i % 9000) * 2) | 0);
  t.true(findOffset(main, envelope(other, 8000)).match < 1.4);
});

test('wipes start with nothing and end with everything', t => {
  const wipe = Uint16Array.from([0, 30000, 65535]);
  t.deepEqual([...wipeMask(wipe, 0)], [0, 0, 0]);
  t.deepEqual([...wipeMask(wipe, 1)], [255, 255, 255]);
  const [first, , last] = wipeMask(wipe, 0.5);
  t.true(first === 255 && last === 0);
});

test('lifts a clip, and gives every layer a free row', t => {
  const lifted = liftClip(project(clip('a', { end: 5 }), clip('b', { start: 2, end: 4 })), 'b');
  t.is(lifted.clips.length, 1);
  t.like(lifted.layers[0], { id: 'b', at: 5, start: 2, end: 4 });
  t.is(liftClip(project(clip('a')), 'a').layers.length, 0);
  const layer = (at: number) => ({ ...makeLayer(`${at}`, media, at), end: 3 });
  t.deepEqual(layerRows([layer(0), layer(2), layer(3), layer(4)]), [0, 1, 0, 2]);
});

test('completes projects from before, and drops effects that do not exist', t => {
  const old = JSON.parse(JSON.stringify(project(clip('a'))));
  delete old.layers;
  delete old.clips[0].keys;
  old.clips[0].effects = [
    { id: '1', kind: 'grain', values: { size: 99, amount: 'much' } },
    { id: '2', kind: 'constructor', values: {} },
    { id: '3', kind: 'greenscreen', values: { color: 'red; }' } },
  ];
  const { layers, clips } = completeProject(old);
  t.deepEqual(layers, []);
  t.deepEqual(clips[0].keys, []);
  t.deepEqual(
    clips[0].effects.map(({ values }) => values),
    [
      { size: 8, amount: 0.3 },
      { color: '#00d000', black: 0.1, white: 0.9, spill: 1 },
    ],
  );
});

test('every effect setting reaches its shader', t => {
  (Object.keys(EFFECTS) as TEffectKind[]).forEach(kind => {
    const uniforms = getEffectShader(kind)
      .match(/uniform [^;]+/g)
      .join(' ');
    const names = Object.keys(EFFECTS[kind]).filter(name => !EFFECTS[kind][name].options);
    names.forEach(name => t.regex(uniforms, new RegExp(`\\bu_${name}\\b`), kind));
  });
});

test('puts prepared pictures, wipes and layers in the finished video', t => {
  const layer = { ...makeLayer('l', media, 3), end: 2 };
  const all = {
    ...project(clip('a', { end: 5 }), clip('b', { end: 5, transition: 'clock' })),
    layers: [layer, { ...layer, id: 'm', blend: 'screen' as const, volume: 0 }],
  };
  const size = { width: 1920, height: 1080, fps: 60 };
  const output = { ...size, file: 'o', encoder: [] as string[], hardwareDecoding: false };
  const made = {
    baked: new Map([
      ['a', 'a.mkv'],
      ['l', 'l.mkv'],
      ['m', 'm.mkv'],
    ]),
    masks: new Map([['b', 'b.gray']]),
    parts: new Map(),
  };
  const { graph, args } = render(all, output, [], null, made);
  t.regex(graph, /maskedmerge/);
  t.regex(graph, /alphamerge,setpts=PTS\+3\/TB/);
  t.regex(graph, /blend=all_mode=screen/);
  t.is(args('f').filter(arg => arg === '-i').length, 7);
  t.is((graph.match(/adelay=3000/g) || []).length, 1);
});
