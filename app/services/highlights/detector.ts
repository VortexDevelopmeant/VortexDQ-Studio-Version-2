/** Decides when something on the stream is worth keeping. Has no side effects, so it can be tested. */

export const SAMPLES_PER_SECOND = 2;

export interface IMomentSample {
  /** Loudest microphone and loudest other sound, in dB */
  voice: number;
  game: number;
  /** Chat is several times busier than before */
  chatBurst: boolean;
  /** A donation, raid or gift */
  event: boolean;
}

export type TSensitivity = 'few' | 'normal' | 'many';
export type TMoment = 'voice' | 'game' | 'chat' | 'event';

export interface IDetectorState {
  /** Usual loudness while there is sound, or null before the first */
  voice: number | null;
  game: number | null;
  /** Samples left in which each sign still counts */
  signs: Record<TMoment, number>;
  /** Samples until the next moment can be found */
  rest: number;
}

const SILENT = -55;
const SIGN_LENGTH = 6 * SAMPLES_PER_SECOND;
const REST = 45 * SAMPLES_PER_SECOND;
const NEEDED: Record<TSensitivity, number> = { few: 4, normal: 3, many: 2 };
const POINTS: Record<TMoment, number> = { voice: 2, game: 1, chat: 2, event: 3 };

export function createDetector(): IDetectorState {
  // Starting a stream is loud, but no highlight
  const signs = { voice: 0, game: 0, chat: 0, event: 0 };
  return { signs, voice: null, game: null, rest: 20 * SAMPLES_PER_SECOND };
}

/** Follows slowly, so shouting does not become the usual */
function usual(old: number | null, now: number) {
  if (now < SILENT) return old;
  return old === null ? now : old + (now - old) * (now > old ? 0.01 : 0.03);
}

export function detect(
  state: IDetectorState,
  sample: IMomentSample,
  sensitivity: TSensitivity,
): { state: IDetectorState; moment: TMoment | null } {
  const now: Record<TMoment, boolean> = {
    voice: state.voice !== null && sample.voice > -22 && sample.voice > state.voice + 9,
    game: state.game !== null && sample.game > -20 && sample.game > state.game + 8,
    chat: sample.chatBurst,
    event: sample.event,
  };
  const kinds = Object.keys(POINTS) as TMoment[];
  const signs = { ...state.signs };
  kinds.forEach(kind => (signs[kind] = now[kind] ? SIGN_LENGTH : Math.max(0, signs[kind] - 1)));

  const active = kinds.filter(kind => signs[kind] > 0);
  const score = active.reduce((sum, kind) => sum + POINTS[kind], 0);
  const found = state.rest <= 0 && score >= NEEDED[sensitivity];
  const next: IDetectorState = {
    voice: usual(state.voice, sample.voice),
    game: usual(state.game, sample.game),
    signs: found ? { voice: 0, game: 0, chat: 0, event: 0 } : signs,
    rest: found ? REST : Math.max(0, state.rest - 1),
  };
  const strongest = [...active].sort((a, b) => POINTS[b] - POINTS[a])[0];
  return { state: next, moment: found ? strongest : null };
}
