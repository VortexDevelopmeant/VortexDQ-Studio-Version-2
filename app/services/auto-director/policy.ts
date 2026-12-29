/**
 * Decides which shot belongs on the stream. Has no side effects, so it can be tested without a
 * stream. It gets one sample four times a second.
 */

export type TSceneShot = 'game' | 'camera' | 'guests' | 'away';

/** One of the scenes, or `screen:` and the ID of a guest who shares their screen */
export type TShot = string;

export const screenShot = (guestId: string): TShot => `screen:${guestId}`;

export interface IScreenSample {
  id: string;
  /** How much of the picture changes, from 0 to 1 */
  motion: number;
  talking: boolean;
}

export interface IDirectorSample {
  /** Whether the streamer is making sound in the microphone */
  talking: boolean;
  /** Whether a guest who is on the stream is */
  guestTalking: boolean;
  /** Loudness of the computer in dB, about -60 (silent) to 0 */
  gameLevel: number;
  /** Whether chat suddenly became much busier */
  chatBurst: boolean;
  /** Guests on the stream who share their screen */
  screens?: IScreenSample[];
}

export interface IDirectorOptions {
  /** Shots that have a scene. Others are never picked. */
  available: TShot[];
  /** Shortest time a shot stays, in seconds */
  minShot: number;
}

export interface IDirectorState {
  shot: TShot | null;
  /** Samples since the shot started */
  held: number;
  candidate: TShot | null;
  candidateFor: number;
  history: IDirectorSample[];
  /** What the game normally sounds like */
  usualLevel: number;
  silentFor: number;
  /** Samples left in which chat gets a reaction */
  reaction: number;
  screens: Record<string, IScreenState>;
}

interface IScreenState {
  /** Motion of the last seconds, and what is normal on that screen */
  now: number;
  usual: number;
  /** Share of the last seconds in which the guest talked */
  talking: number;
  seen: number;
}

export const SAMPLES_PER_SECOND = 4;
const HISTORY = 6 * SAMPLES_PER_SECOND;
const SURE = 1.5 * SAMPLES_PER_SECOND;
const SILENCE = -50;
/** This much louder than usual is action */
const ACTION = 7;
const AWAY_AFTER = 90 * SAMPLES_PER_SECOND;
const REACTION = 5 * SAMPLES_PER_SECOND;
/** Less than this is a menu, a mouse pointer or a chat window */
const MOTION = 0.03;
/** While nothing stands out, everyone's screen gets its turn */
const TURN = 25 * SAMPLES_PER_SECOND;

export function createDirectorState(shot: TShot | null = null): IDirectorState {
  return {
    shot,
    held: 0,
    candidate: null,
    candidateFor: 0,
    history: [],
    usualLevel: SILENCE,
    silentFor: 0,
    reaction: 0,
    screens: {},
  };
}

/** How exciting a screen is compared to what is normal there. Above 1 it stands out. */
function excitement({ now, usual, seen }: IScreenState) {
  if (seen < 3 * SAMPLES_PER_SECOND || now < MOTION) return 0;
  return now / Math.max(MOTION, usual * 1.6);
}

function followScreens(before: IDirectorState['screens'], samples: IScreenSample[] = []) {
  const after: IDirectorState['screens'] = {};
  samples.forEach(({ id, motion, talking }) => {
    const last = before[id] ?? { now: motion, usual: motion, talking: 0, seen: 0 };
    after[id] = {
      now: last.now + (motion - last.now) * 0.15,
      usual: last.usual + (motion - last.usual) * 0.01,
      talking: last.talking + ((talking ? 1 : 0) - last.talking) * 0.06,
      seen: last.seen + 1,
    };
  });
  return after;
}

/** The best screen to look at, if one of them stands out */
function bestScreen(state: IDirectorState): TShot | null {
  const [best] = Object.entries(state.screens)
    // Stays with the one that is on, so two busy screens do not take turns every few seconds
    .map(([id, s]) => ({
      shot: screenShot(id),
      score: excitement(s) * (state.shot === screenShot(id) ? 1.4 : 1),
    }))
    .sort((a, b) => b.score - a.score);
  return best?.score >= 1 ? best.shot : null;
}

function wantedShot(state: IDirectorState, available: TShot[]): TShot {
  const { history, usualLevel, silentFor, reaction } = state;
  const share = (items: IDirectorSample[], check: (sample: IDirectorSample) => boolean) =>
    items.length ? items.filter(check).length / items.length : 0;
  const recent = history.slice(-3 * SAMPLES_PER_SECOND);
  const has = (shot: TShot) => available.includes(shot);

  if (has('away') && silentFor >= AWAY_AFTER) return 'away';

  // Someone who talks about what is on their screen
  const presenter = Object.entries(state.screens)
    .filter(([id, screen]) => screen.talking >= (state.shot === screenShot(id) ? 0.2 : 0.45))
    .sort(([, a], [, b]) => b.talking - a.talking)[0];
  if (presenter) return screenShot(presenter[0]);

  const guests = share(history, sample => sample.guestTalking);
  if (has('guests') && guests >= 0.35) return 'guests';

  // Guests are heard through the computer too, so their voices would look like action
  const action = share(
    recent,
    sample => sample.gameLevel > SILENCE && sample.gameLevel > usualLevel + ACTION,
  );
  if (has('game') && guests < 0.1 && action >= 0.5) return 'game';

  const screen = bestScreen(state);
  if (screen) return screen;

  // The silence before someone comes back says nothing about now
  const talking = share(state.shot === 'away' ? recent.slice(-SURE) : history, s => s.talking);
  // Stays with someone who takes a breath
  const enough = state.shot === 'camera' ? 0.25 : 0.55;
  if (has('camera') && (talking >= enough || reaction > 0)) return 'camera';

  // Nothing stands out. The game and the screens of the guests take turns, without the screens
  // that stand still next to a busy one.
  const busiest = Math.max(...Object.values(state.screens).map(({ now }) => now));
  const views = [
    ...available.filter(shot => shot === 'game'),
    ...Object.entries(state.screens)
      .filter(([, { now }]) => busiest < MOTION || now >= busiest * 0.35)
      .map(([id]) => screenShot(id)),
  ];
  const current = views.indexOf(state.shot);
  if (views.length > 1 && current >= 0 && state.held >= TURN) {
    return views[(current + 1) % views.length];
  }
  if (current >= 0) return state.shot;
  return views[0] ?? state.shot ?? available[0];
}

export function nextDirectorState(
  state: IDirectorState,
  sample: IDirectorSample,
  options: IDirectorOptions,
): IDirectorState {
  const isSilent =
    !sample.talking &&
    !sample.guestTalking &&
    sample.gameLevel <= SILENCE &&
    !sample.screens?.some(({ motion }) => motion >= MOTION);
  const next: IDirectorState = {
    ...state,
    held: state.held + 1,
    history: [...state.history, sample].slice(-HISTORY),
    // Follows slowly, about half a minute behind. Silence does not count, or every sound after it
    // would look like action.
    usualLevel:
      sample.gameLevel > SILENCE
        ? state.usualLevel + (sample.gameLevel - state.usualLevel) * 0.01
        : state.usualLevel,
    silentFor: isSilent ? state.silentFor + 1 : 0,
    screens: followScreens(state.screens, sample.screens),
    reaction: sample.chatBurst ? REACTION : Math.max(0, state.reaction - 1),
  };
  // The first level is the best guess of what is usual
  if (!state.history.length) next.usualLevel = Math.max(sample.gameLevel, -60);
  const screens = Object.keys(next.screens).map(screenShot);
  if (!options.available.length && !screens.length) return next;

  const wanted = wantedShot(next, options.available);
  if (wanted === next.shot) return { ...next, candidate: null, candidateFor: 0 };

  next.candidateFor = wanted === state.candidate ? state.candidateFor + 1 : 1;
  next.candidate = wanted;

  const isGone = next.shot?.startsWith('screen:') && !screens.includes(next.shot);
  // Coming back from a break should not wait, and neither should a guest who stopped sharing
  const mayLeave =
    next.shot === null ||
    next.shot === 'away' ||
    isGone ||
    next.held >= options.minShot * SAMPLES_PER_SECOND;
  if (!mayLeave || (!isGone && next.candidateFor < SURE)) return next;
  return { ...next, shot: wanted, held: 0, candidate: null, candidateFor: 0 };
}
