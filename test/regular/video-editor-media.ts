import test from 'ava';
import {
  isAllowed,
  readMemes,
  readPages,
  searchFree,
} from '../../app/services/media-library/online';
import { checkPack } from '../../app/services/media-library/pack';
import { animate, STILL, tidyAnimation } from '../../app/services/video-editor/animation';
import {
  EdgeMap,
  groupFaces,
  IFace,
  surround,
  tidyCameras,
} from '../../app/services/video-editor/camera-places';
import {
  creditsHeight,
  creditsSeconds,
  makeCredits,
  readCredits,
} from '../../app/services/video-editor/credits';
import { JUMPS } from '../../app/services/video-editor/effects';
import { CENTERED } from '../../app/services/video-editor/curves';
import { jumpAt, jumpTimes, pieces } from '../../app/services/video-editor/picture';
import {
  changeClip,
  changeSound,
  completeProject,
  detachSound,
  emptyProject,
  followClips,
  IClip,
  IMedia,
  IProject,
  makeClip,
  makeSound,
  moveClip,
  place,
  soundRows,
  soundSeconds,
  splitFree,
} from '../../app/services/video-editor/project';
import { render, tunedArgs } from '../../app/services/video-editor/render';
import {
  duckKeys,
  FLAT,
  isFlat,
  ITune,
  setVolumeKey,
  speedFilters,
  tidyTune,
  tuneFilters,
  TUNES,
  volumeAt,
  volumeFilters,
} from '../../app/services/video-editor/sound';

const media: IMedia = {
  path: 'game.mp4',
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
const project = (...clips: IClip[]): IProject => ({ ...emptyProject('p', 'Test'), clips });
const makeIds = () => {
  let count = 0;
  return () => `new${(count += 1)}`;
};
const output = {
  width: 1920,
  height: 1080,
  fps: 60,
  file: 'out.mp4',
  encoder: ['-c:v', 'libx264'],
  hardwareDecoding: false,
};
const prepared = () => ({
  baked: new Map<string, string>(),
  masks: new Map<string, string>(),
  parts: new Map<string, { file: string; at: number }[]>(),
});

/* ---------- cameras ---------- */

const face = (x: number, y: number, width = 40): IFace => ({
  x,
  y,
  width,
  height: width * 1.3,
  score: 0.9,
});

test('keeps the people at webcams, and not the faces in the game', t => {
  const pictures = Array.from({ length: 10 }, (_, i) => [
    ...(i % 3 ? [face(50 + (i % 4), 60)] : []),
    face(800, 400 + (i % 5)),
    face(100 + i * 60, 250),
  ]);
  t.deepEqual(
    groupFaces(pictures).map(({ x }) => Math.round(x / 10) * 10),
    [800, 50],
  );
  t.deepEqual(groupFaces([]), []);
});

/** A game that changes all the time, with webcams in it */
function recording(width: number, height: number, cameras: number[][]) {
  const edges = new EdgeMap(width, height);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 12; i++) {
    const pixels = new Uint8Array(width * height * 3);
    const blocks = Array.from({ length: 400 }, () => random() * 255);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const block = (Math.floor((y + i * 7) / 37) * 23 + Math.floor((x + i * 11) / 41)) % 400;
        const camera = cameras.findIndex(
          ([left, top, w, h]) => x >= left && x < left + w && y >= top && y < top + h,
        );
        const at = (y * width + x) * 3;
        pixels.fill(camera < 0 ? blocks[block] : 90 + camera * 20, at, at + 3);
        if (camera >= 0) pixels[at + 1] = 20;
      }
    }
    edges.add(pixels);
  }
  return edges;
}

test('finds the frame of every webcam', t => {
  const places = [
    [0, 0, 200, 112],
    [760, 300, 180, 136],
  ];
  const edges = recording(960, 540, places);
  // The chin of the first one is at the end of the picture
  const found = [face(75, 62), face(830, 340)].map(item => surround(item, edges));
  found.forEach(({ x, y, width, height }, i) => {
    [x, y, width, height].forEach((value, k) => {
      t.true(Math.abs(value - places[i][k]) <= 4, `${i}: ${[x, y, width, height]}`);
    });
  });
});

test('a webcam without a frame gets a box around the shoulders', t => {
  const camera = surround(face(900, 20, 50), new EdgeMap(960, 540));
  t.true(camera.x >= 0 && camera.y >= 0);
  t.true(camera.x + camera.width <= 960 && camera.y + camera.height <= 540);
  t.true(camera.width > 50 && camera.height > 65);
});

test('two people on one webcam are one webcam', t => {
  const one = { x: 0, y: 0, width: 300, height: 200, face: { x: 80, y: 90 } };
  const two = { ...one, face: { x: 220, y: 90 } };
  const other = { x: 700, y: 10, width: 200, height: 150, face: { x: 800, y: 70 } };
  const whole = { x: 0, y: 0, width: 960, height: 540, face: { x: 480, y: 200 } };
  const cameras = tidyCameras([other, one, two, whole], 960, 540);
  t.is(cameras.length, 2);
  t.is(Math.round(cameras[0].face.x * 960), 150);
  t.true(cameras[1].x > 0.7);
});

test('every number of cameras fills the picture without being on top of each other', t => {
  for (let count = 1; count <= 6; count++) {
    const cameras = Array.from({ length: count }, (_, i) => ({
      x: i * 0.15,
      y: 0,
      width: 0.15,
      height: 0.2,
    }));
    [false, true].forEach(camerasBelow => {
      const all = pieces(clip('a', { cameras, camerasBelow, fit: 'camera' }), 1080, 1920);
      t.is(all.length, count + 1);
      const area = all.reduce((sum, { width, height }) => sum + width * height, 0);
      t.true(Math.abs(area / (1080 * 1920) - 1) < 0.02, `${count}: ${area}`);
      all.forEach((a, i) =>
        all.slice(i + 1).forEach(b => {
          const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
          const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
          t.true(w <= 2 || h <= 2, `${count}`);
        }),
      );
    });
  }
});

/* ---------- sound ---------- */

test('a sound that was not changed has no filters', t => {
  t.true(isFlat(FLAT));
  t.deepEqual(tuneFilters(FLAT), []);
  t.deepEqual(tidyTune({ noise: 9, pitch: -99, low: 'x' as any, bad: 1 } as Partial<ITune>), {
    ...FLAT,
    noise: 1,
    pitch: -12,
  });
  Object.values(TUNES).forEach(tune => {
    const filters = tuneFilters(tidyTune(tune)).join(',');
    t.true(filters.length > 0);
    t.notRegex(filters, /NaN|undefined|e-/);
  });
});

test('a higher voice stays as long as it was', t => {
  const product = (filters: string[]) =>
    filters
      .filter(filter => filter.startsWith('atempo'))
      .reduce((sum, filter) => sum * Number(filter.split('=')[1]), 1);
  [-12, -5, 7, 12].forEach(pitch => {
    const filters = tuneFilters({ ...FLAT, pitch });
    const rate = Number(filters.find(filter => filter.startsWith('asetrate')).split('=')[1]);
    t.true(Math.abs((rate / 48000) * product(filters) - 1) < 0.001);
  });
  t.is(product(speedFilters(0.25)), 0.25);
  t.deepEqual(speedFilters(1), []);
});

/** Works out the volume like ffmpeg does */
function evaluate(filter: string, time: number): number {
  const formula = /volume='([^']+)'/.exec(filter)[1];
  const lt = (a: number, b: number) => Number(a < b);
  const gte = (a: number, b: number) => Number(a >= b);
  // eslint-disable-next-line no-new-func
  return new Function('t', 'lt', 'gte', `return ${formula}`)(time, lt, gte);
}

test('the volume in the finished video is the one that was drawn', t => {
  const keys = [
    { time: 5, value: 1 },
    { time: 6, value: 0.2 },
    { time: 9, value: 1.5 },
  ];
  const [, filter] = volumeFilters(2, keys, 4, 2);
  for (let time = 0; time < 4; time += 0.13) {
    t.true(Math.abs(evaluate(filter, time) - 2 * volumeAt(keys, 4 + time * 2)) < 0.01, `${time}`);
  }
  t.deepEqual(volumeFilters(1.5, [], 0, 1), ['volume=1.5']);
  t.is(volumeAt([], 5), 1);
});

test('volume points stay in order and are changed when they are there already', t => {
  const keys = setVolumeKey(setVolumeKey([], 5, 1), 2, 9);
  t.deepEqual(keys, [
    { time: 2, value: 1.5 },
    { time: 5, value: 1 },
  ]);
  t.deepEqual(setVolumeKey(keys, 5.01, 0.5)[1], { time: 5, value: 0.5 });
});

test('music gets quiet while somebody talks', t => {
  const keys = duckKeys(
    [
      { start: 11, end: 12 },
      { start: 5, end: 7 },
      { start: 8, end: 9 },
    ] as any,
    0.2,
  );
  t.is(keys.length, 8);
  t.is(volumeAt(keys, 7.5), 0.2);
  t.is(volumeAt(keys, 10), 1);
  t.is(volumeAt(keys, 1), 1);
  t.deepEqual(
    keys.map(key => key.time),
    [...keys.map(key => key.time)].sort((a, b) => a - b),
  );
});

test('takes the sound off a clip, and it stays with its picture', t => {
  const before = project(
    clip('a', { end: 10 }),
    clip('b', { start: 4, end: 14, volumes: [1, 0.5] }),
  );
  const detached = detachSound(before, 'b', makeIds());
  t.deepEqual(detached.clips[1].volumes, [0, 0]);
  t.deepEqual(
    detached.sounds.map(({ id, track, at, start, end, volume, link }) => [
      ...[id, track, at, start, end, volume, link],
    ]),
    [
      ['new1', 0, 10, 4, 14, 1, 'b'],
      ['new2', 1, 10, 4, 14, 0.5, 'b'],
    ],
  );
  // Nothing is left to take
  t.is(detachSound(detached, 'b', makeIds()), detached);

  const moved = followClips(detached, moveClip(detached, 'b', 0));
  t.deepEqual(
    moved.sounds.map(({ at }) => at),
    [0, 0],
  );
  const shorter = followClips(detached, changeClip(detached, 'a', { end: 3 }));
  t.deepEqual(
    shorter.sounds.map(({ at }) => at),
    [3, 3],
  );
  const faster = followClips(detached, changeClip(detached, 'b', { speed: 2 }));
  t.deepEqual(
    faster.sounds.map(sound => [sound.speed, soundSeconds(sound)]),
    [
      [2, 5],
      [2, 5],
    ],
  );
  // What was cut off in front was heard before the clip now
  const cut = followClips(detached, changeClip(detached, 'b', { start: 6 }));
  t.is(cut.sounds[0].at, 8);
});

test('cuts a sound in two, and keeps it inside its file', t => {
  const sound = {
    ...makeSound('s', media, 10),
    start: 2,
    end: 12,
    speed: 2,
    fadeIn: 1,
    fadeOut: 1,
  };
  const all = splitFree({ ...project(), sounds: [sound] }, 's', 12, 'n').sounds;
  t.deepEqual(
    all.map(({ id, at, start, end, fadeIn, fadeOut }) => [id, at, start, end, fadeIn, fadeOut]),
    [
      ['s', 10, 2, 6, 1, 0],
      ['n', 12, 6, 12, 0, 1],
    ],
  );
  t.deepEqual(soundRows(all), [0, 0]);
  const changed = changeSound({ ...project(), sounds: [sound] }, 's', {
    end: 999,
    volume: 99,
    at: -4,
  });
  t.like(changed.sounds[0], { end: 100, volume: 4, at: 0 });
});

test('projects from before keep their camera, clean sound and fading music', t => {
  const old: any = JSON.parse(JSON.stringify(project(clip('a', { fit: 'camera' }))));
  const camera = { x: 0, y: 0, width: 0.2, height: 0.2 };
  ['cameras', 'cameraSize', 'camerasBelow', 'tune', 'animation'].forEach(
    name => delete old.clips[0][name],
  );
  Object.assign(old.clips[0], { camera, cleanSound: true });
  old.sounds = [{ media, id: 's', at: 1, start: 0, end: 5, volume: 0.5, fade: true }];
  const now = completeProject(old);
  t.deepEqual(now.clips[0].cameras, [camera]);
  t.deepEqual(now.clips[0].tune, tidyTune(TUNES.voice));
  t.false('camera' in now.clips[0] || 'cleanSound' in now.clips[0]);
  t.like(now.sounds[0], { fadeIn: 1.5, fadeOut: 1.5, speed: 1, track: 0, link: '' });
  t.deepEqual(completeProject(now), now);
});

/* ---------- motion, transitions and credits ---------- */

test('things come in, stay where they are and leave', t => {
  const animation = tidyAnimation({ enter: 'fade', leave: 'fade', seconds: 1 } as any);
  const opacity = (time: number) => animate(CENTERED, animation, time, 10).opacity;
  t.true(opacity(0) < 0.05 && opacity(10) < 0.05);
  t.is(opacity(5), CENTERED.opacity);
  t.is(animate(CENTERED, STILL, 3, 10), CENTERED);
  t.deepEqual(tidyAnimation({ enter: 'bad', loop: 'worse', seconds: 'x' } as any), STILL);
});

test('a fast transition is drawn only while it runs', t => {
  JUMPS.forEach(transition => {
    const [a, b] = place([clip('a', { end: 10 }), clip('b', { transition, transitionSeconds: 1 })]);
    t.true(!!jumpAt(a, 9.5) && !!jumpAt(b, 9.5), transition);
    t.true(!jumpAt(a, 5) && !jumpAt(b, 30), transition);
    t.is(jumpTimes(a).length, 1);
    t.is(jumpTimes(b).length, 1);
  });
});

test('reads end titles', t => {
  t.deepEqual(
    readCredits('# Thanks\nEditor: Sam\n\nhttps://vortexdq.com\nEverybody').map(line => line.kind),
    ['heading', 'pair', 'space', 'name', 'name'],
  );
  const credits = {
    text: Array(50).fill('Role: Name').join('\n'),
    isRolling: true,
    color: '#ffffff',
    accent: '#2ff59f',
    background: '#000000',
  };
  t.true(creditsHeight(credits, 1920, 1080) > 1080 * 3);
  t.is(creditsHeight({ ...credits, isRolling: false }, 1920, 1080), 1080);
  t.is(creditsSeconds(credits), 50);
  const all = project(clip('a', { end: 5 }), makeCredits('c', credits) as IClip);
  t.is(place(all.clips)[1].to, 55);
  t.like(completeProject(JSON.parse(JSON.stringify(all))).clips[1], { credits });
});

test('what can be seen through is black in the finished video', t => {
  const gif = { ...media, path: 'a.gif', loops: true, audioTracks: 0 };
  const graphOf = (path: string) =>
    render(project(makeClip('a', { ...gif, path })), output, [], null, prepared()).graph;
  t.regex(graphOf('a.gif'), /premultiply/);
  t.notRegex(graphOf('a.jpg'), /premultiply/);
});

test('puts changed sound in the finished video', t => {
  const sound = {
    ...makeSound('s', media, 3),
    track: 1,
    end: 8,
    speed: 2,
    volumeKeys: [{ time: 2, value: 0.5 }],
    tune: tidyTune({ noise: 0.5 }),
  };
  const all = { ...project(clip('a', { end: 10 })), sounds: [sound] };
  const { graph } = render(all, output, [], null, prepared());
  t.regex(graph, /afftdn.*arnndn=m=voice.rnnn:mix=0.8/);
  t.regex(graph, /atempo=2/);
  t.regex(graph, /adelay=3000/);
  t.regex(graph, /volume=volume='/);
  t.true(tunedArgs(sound, 1, 'out.wav').includes('out.wav'));
});

/* ---------- media ---------- */

test('only takes media from places that are known', t => {
  t.true(isAllowed('https://i.imgflip.com/30b1gx.jpg'));
  [
    'http://i.imgflip.com/a.jpg',
    'https://i.imgflip.com.bad.com/a.jpg',
    'file:///a.jpg',
    'x',
  ].forEach(url => t.false(isAllowed(url), url));
  t.false(isAllowed('https://i.imgflip.com/a.exe'));
  const memes = readMemes([
    { name: 'Drake', url: 'https://i.imgflip.com/30b1gx.jpg' },
    { name: 'Bad', url: 'https://example.com/a.jpg' },
  ]);
  t.deepEqual(
    memes.map(meme => meme.preview),
    ['https://i.imgflip.com/4/30b1gx.jpg'],
  );
});

test('says who made a free picture', t => {
  const info = {
    url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.jpg',
    size: 1000,
    extmetadata: {
      Artist: { value: '<a href="x">Sam &amp; Kim</a>' },
      LicenseShortName: { value: 'CC BY 4.0' },
    },
  };
  const found = readPages(
    [
      { title: 'File:Big.jpg', index: 2, imageinfo: [{ ...info, size: 1e9 }] },
      { title: 'File:Cat.jpg', index: 1, imageinfo: [info] },
    ],
    'picture',
  );
  t.is(found.length, 1);
  t.like(found[0], { name: 'Cat', credit: 'Sam & Kim, CC BY 4.0, Wikimedia Commons' });
});

test('a package can not write outside of its directory', t => {
  const file = {
    file: 'meme/gg.png',
    name: 'GG',
    kind: 'meme' as const,
    duration: 0,
    credit: '',
    blend: 'normal' as const,
    size: 5,
    sha256: 'a'.repeat(64),
  };
  t.notThrows(() => checkPack({ version: 1, files: [file] }));
  [
    { file: '../gg.png' },
    { file: 'meme/../../gg.png' },
    { file: 'C:\\gg.png' },
    { file: 'meme/gg.exe' },
    { sha256: 'x' },
    { size: 0 },
  ].forEach(bad => t.throws(() => checkPack({ version: 1, files: [{ ...file, ...bad }] })));
  t.throws(() => checkPack(null));
});

test('searches again when the place is too busy', async t => {
  const answers: object[] = [
    { error: { info: 'too busy' } },
    { query: { pages: {} } },
    {},
    { error: { info: 'too busy' } },
    { error: { info: 'too busy' } },
    { error: { info: 'too busy' } },
  ];
  const place = global as any;
  const [before, timer] = [place.fetch, place.setTimeout];
  place.fetch = async () => ({ ok: true, json: async () => answers.shift() });
  place.setTimeout = (run: () => void) => timer(run, 0);
  try {
    t.deepEqual(await searchFree('cat', 'gif'), []);
    t.deepEqual(await searchFree('cat', 'gif'), []);
    await t.throwsAsync(searchFree('cat', 'gif'), { message: 'too busy' });
    t.is(answers.length, 0);
  } finally {
    Object.assign(place, { fetch: before, setTimeout: timer });
  }
});
