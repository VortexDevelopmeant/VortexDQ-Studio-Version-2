import test from 'ava';
import {
  createFixerState,
  IFixerState,
  nextFixerState,
} from '../../app/services/stream-fixer/policy';

const good = { skipped: 0, lagged: 0 };
const slowEncoder = { skipped: 0.1, lagged: 0 };
const slowCard = { skipped: 0, lagged: 0.1 };

function run(state: IFixerState, sample: typeof good, times: number) {
  let next = state;
  for (let i = 0; i < times; i += 1) next = nextFixerState(next, sample);
  return next;
}

test('does nothing while the stream is fine, or for a single hiccup', t => {
  t.is(run(createFixerState(), good, 1000).level, 0);
  const hiccup = nextFixerState(run(createFixerState(), good, 10), { skipped: 0.08, lagged: 0 });
  t.is(run(hiccup, good, 10).level, 0);
});

test('steps down within seconds, one step at a time, and stops at the lowest', t => {
  for (const bad of [slowEncoder, slowCard]) {
    t.is(run(createFixerState(), bad, 5).level, 1);
    t.is(run(createFixerState(), bad, 10).level, 1);
    t.is(run(createFixerState(), bad, 13).level, 2);
    t.is(run(createFixerState(), bad, 500).level, 2);
  }
});

test('goes back up only after it went well for a while', t => {
  const low = run(createFixerState(), slowEncoder, 5);
  t.is(run(low, good, 59).level, 1);
  t.is(run(low, good, 240).level, 0);
});

test('does not keep switching when only the lower quality works', t => {
  let state = createFixerState();
  let changes = 0;
  // An hour, on a computer that can not handle level 0
  for (let i = 0; i < 1800; i += 1) {
    const next = nextFixerState(state, state.level === 0 ? slowEncoder : good);
    if (next.level !== state.level) changes += 1;
    state = next;
  }
  t.true(changes <= 12, `${changes} changes`);
});
