/**
 * Decides when guests should send a smaller picture, from how well the computer keeps up. Has no
 * side effects, so it can be tested without a stream.
 */

/** Share of frames that went wrong since the last measurement, 0 to 1 */
export interface IStreamSample {
  /** The encoder was too slow */
  skipped: number;
  /** The graphics card was too slow */
  lagged: number;
}

export interface IFixerState {
  /** 0: guests send what they normally do. Higher: smaller pictures. */
  level: number;
  samples: IStreamSample[];
  /** Measurements since the level changed */
  sinceChange: number;
  /** How long it has to go well before trying a higher quality again */
  patience: number;
}

export const MAX_LEVEL = 2;
const WINDOW = 5;
const BAD = 0.02;
const GOOD = 0.003;
/** Measurements to wait after a change, so its effect is visible */
const SETTLE = 8;
const PATIENCE = 60;
const MAX_PATIENCE = 480;

export function createFixerState(): IFixerState {
  return { level: 0, samples: [], sinceChange: SETTLE, patience: PATIENCE };
}

export function nextFixerState(state: IFixerState, sample: IStreamSample): IFixerState {
  const samples = [...state.samples, sample].slice(-WINDOW);
  const sinceChange = state.sinceChange + 1;
  const next = { ...state, samples, sinceChange };
  if (samples.length < WINDOW || sinceChange < SETTLE) return next;

  const average = (key: keyof IStreamSample) =>
    samples.reduce((sum, item) => sum + item[key], 0) / samples.length;
  const worst = Math.max(average('skipped'), average('lagged'));

  if (worst > BAD && state.level < MAX_LEVEL) {
    // It went wrong soon after going up: wait longer next time, or the picture keeps changing
    const wentUpTooSoon = state.level < MAX_LEVEL && sinceChange < state.patience;
    const patience = wentUpTooSoon ? Math.min(MAX_PATIENCE, state.patience * 2) : state.patience;
    return { patience, level: state.level + 1, samples: [], sinceChange: 0 };
  }
  if (worst < GOOD && state.level > 0 && sinceChange >= state.patience) {
    return { ...next, level: state.level - 1, samples: [], sinceChange: 0 };
  }
  return next;
}
