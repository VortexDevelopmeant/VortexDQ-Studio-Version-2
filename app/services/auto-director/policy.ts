/**
 * Decides which shot belongs on the stream. Has no side effects, so it can be tested without a
 * stream. It gets one sample four times a second.
 */

export type TShot = 'game' | 'camera' | 'guests' | 'away';

export interface IDirectorSample {
  /** Whether the streamer is making sound in the microphone */
  talking: boolean;
  /** Whether a guest who is on the stream is */
  guestTalking: boolean;
  /** Loudness of the computer in dB, about -60 (silent) to 0 */
  gameLevel: number;
  /** Whether chat suddenly became much busier */
  chatBurst: boolean;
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
}

export const SAMPLES_PER_SECOND = 4;
const HISTORY = 6 * SAMPLES_PER_SECOND;
const SURE = 1.5 * SAMPLES_PER_SECOND;
const SILENCE = -50;
/** This much louder than usual is action */
const ACTION = 7;
const AWAY_AFTER = 90 * SAMPLES_PER_SECOND;
const REACTION = 5 * SAMPLES_PER_SECOND;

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
  };
}

function wantedShot(state: IDirectorState, available: TShot[]): TShot {
  const { history, usualLevel, silentFor, reaction } = state;
  const share = (items: IDirectorSample[], check: (sample: IDirectorSample) => boolean) =>
    items.length ? items.filter(check).length / items.length : 0;
  const recent = history.slice(-3 * SAMPLES_PER_SECOND);
  const has = (shot: TShot) => available.includes(shot);

  if (has('away') && silentFor >= AWAY_AFTER) return 'away';

  const guests = share(history, sample => sample.guestTalking);
  if (has('guests') && guests >= 0.35) return 'guests';

  // Guests are heard through the computer too, so their voices would look like action
  const action = share(
    recent,
    sample => sample.gameLevel > SILENCE && sample.gameLevel > usualLevel + ACTION,
  );
  if (has('game') && guests < 0.1 && action >= 0.5) return 'game';

  // The silence before someone comes back says nothing about now
  const talking = share(state.shot === 'away' ? recent.slice(-SURE) : history, s => s.talking);
  // Stays with someone who takes a breath
  const enough = state.shot === 'camera' ? 0.25 : 0.55;
  if (has('camera') && (talking >= enough || reaction > 0)) return 'camera';

  return available.find(shot => shot === 'game') ?? state.shot ?? available[0];
}

export function nextDirectorState(
  state: IDirectorState,
  sample: IDirectorSample,
  options: IDirectorOptions,
): IDirectorState {
  const isSilent = !sample.talking && !sample.guestTalking && sample.gameLevel <= SILENCE;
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
    reaction: sample.chatBurst ? REACTION : Math.max(0, state.reaction - 1),
  };
  // The first level is the best guess of what is usual
  if (!state.history.length) next.usualLevel = Math.max(sample.gameLevel, -60);
  if (!options.available.length) return next;

  const wanted = wantedShot(next, options.available);
  if (wanted === next.shot) return { ...next, candidate: null, candidateFor: 0 };

  next.candidateFor = wanted === state.candidate ? state.candidateFor + 1 : 1;
  next.candidate = wanted;

  // Coming back from a break should not wait
  const mayLeave =
    next.shot === null || next.shot === 'away' || next.held >= options.minShot * SAMPLES_PER_SECOND;
  if (!mayLeave || next.candidateFor < SURE) return next;
  return { ...next, shot: wanted, held: 0, candidate: null, candidateFor: 0 };
}
