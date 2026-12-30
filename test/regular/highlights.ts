import test from 'ava';
import {
  createDetector,
  detect,
  IMomentSample,
  SAMPLES_PER_SECOND,
  TSensitivity,
} from '../../app/services/highlights/detector';

const TALKING: IMomentSample = { voice: -32, game: -35, chatBurst: false, event: false };

/** Plays seconds of stream, and gives back when something was found and why */
function watch(
  seconds: number,
  at: (second: number) => Partial<IMomentSample>,
  sensitivity: TSensitivity = 'normal',
) {
  let state = createDetector();
  const found: [number, string][] = [];
  for (let i = 0; i < seconds * SAMPLES_PER_SECOND; i++) {
    const second = i / SAMPLES_PER_SECOND;
    const result = detect(state, { ...TALKING, ...at(second) }, sensitivity);
    state = result.state;
    if (result.moment) found.push([Math.floor(second), result.moment]);
  }
  return found;
}

test('finds nothing in a quiet stream', t => {
  t.deepEqual(
    watch(600, () => ({}), 'many'),
    [],
  );
});

test('finds shouting when the game is loud too', t => {
  const loud = (s: number) => (s >= 100 && s < 103 ? { voice: -12, game: -10 } : {});
  t.deepEqual(watch(200, loud), [[100, 'voice']]);
  t.deepEqual(watch(200, loud, 'few'), []);
});

test('shouting alone only counts when many are wanted', t => {
  const loud = (s: number) => (s >= 100 && s < 103 ? { voice: -12 } : {});
  t.deepEqual(watch(200, loud), []);
  t.deepEqual(watch(200, loud, 'many'), [[100, 'voice']]);
});

test('a donation is a highlight', t => {
  t.deepEqual(
    watch(200, s => ({ event: s === 100 })),
    [[100, 'event']],
  );
});

test('leaves the start of the stream out, and rests after a highlight', t => {
  t.deepEqual(
    watch(10, () => ({ event: true })),
    [],
  );
  const times = watch(200, () => ({ event: true })).map(([second]) => second);
  t.true(times.length > 1);
  times.slice(1).forEach((second, i) => t.true(second - times[i] >= 45));
});

test('someone who is always loud is not a highlight all the time', t => {
  t.true(watch(600, () => ({ voice: -15, game: -15 }), 'many').length <= 1);
});
