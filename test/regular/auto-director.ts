import test from 'ava';
import {
  createDirectorState,
  IDirectorSample,
  IDirectorState,
  nextDirectorState,
  SAMPLES_PER_SECOND,
  TShot,
} from '../../app/services/auto-director/policy';

const quiet = { talking: false, guestTalking: false, gameLevel: -30, chatBurst: false };
const talk = { ...quiet, talking: true };
const guest = { ...quiet, guestTalking: true, gameLevel: -15 };
const action = { ...quiet, talking: true, gameLevel: -12 };
const nothing = { ...quiet, gameLevel: -100 };
const all: TShot[] = ['game', 'camera', 'guests', 'away'];

function run(
  state: IDirectorState,
  sample: IDirectorSample | ((i: number) => IDirectorSample),
  seconds: number,
  available = all,
) {
  let next = state;
  let cuts = 0;
  for (let i = 0; i < seconds * SAMPLES_PER_SECOND; i += 1) {
    const now = typeof sample === 'function' ? sample(i) : sample;
    const after = nextDirectorState(next, now, { available, minShot: 8 });
    if (after.shot !== next.shot) cuts += 1;
    next = after;
  }
  return { cuts, state: next, shot: next.shot };
}
const playing = () => run(createDirectorState(), quiet, 30).state;

test('shows the game, the streamer when they talk, and the game again for action', t => {
  t.is(playing().shot, 'game');
  const talking = run(playing(), talk, 12);
  t.is(talking.shot, 'camera');
  t.is(run(talking.state, action, 12).shot, 'game');
});

test('shows guests while they talk, although their voices make the computer louder', t => {
  t.is(run(playing(), guest, 12).shot, 'guests');
});

test('a short word or a pause does not cut', t => {
  t.is(run(playing(), i => (i < 4 ? talk : quiet), 20).cuts, 0);
  const talking = run(playing(), talk, 12).state;
  t.is(run(talking, i => (i % 12 < 6 ? talk : quiet), 60).cuts, 0);
});

test('never cuts faster than the shortest shot', t => {
  // Changes its mind every three seconds
  const { cuts } = run(playing(), i => (Math.floor(i / 12) % 2 ? action : talk), 60);
  t.true(cuts <= 60 / 8, String(cuts));
});

test('goes to the break scene after a long silence, and back at once', t => {
  const away = run(playing(), nothing, 100);
  t.is(away.shot, 'away');
  t.is(run(away.state, talk, 5).shot, 'camera');
});

test('chat going wild gets a reaction shot, and then it goes back', t => {
  const reaction = run(playing(), i => ({ ...quiet, chatBurst: i === 0 }), 4);
  t.is(reaction.shot, 'camera');
  t.is(run(reaction.state, quiet, 12).shot, 'game');
});

test('only picks shots that have a scene', t => {
  t.is(run(createDirectorState(), talk, 60, ['game']).shot, 'game');
  t.is(run(createDirectorState(), nothing, 200, ['game', 'camera']).shot, 'game');
  t.is(run(createDirectorState(), talk, 60, []).shot, null);
});
