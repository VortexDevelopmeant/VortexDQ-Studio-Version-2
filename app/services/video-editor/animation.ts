import { IPlacement } from './curves';

/** Ready made movement: how something comes in, what it does while it is there, and how it leaves */

export const WAYS = [
  'none',
  'fade',
  'pop',
  'bounce',
  'zoom',
  'spin',
  'left',
  'right',
  'up',
  'down',
] as const;
export type TWay = typeof WAYS[number];

export const LOOPS = ['none', 'float', 'pulse', 'swing', 'shake', 'jump', 'turn'] as const;
export type TLoop = typeof LOOPS[number];

export interface IAnimation {
  enter: TWay;
  leave: TWay;
  /** How long coming in and leaving take */
  seconds: number;
  loop: TLoop;
}

export const STILL: IAnimation = { enter: 'none', leave: 'none', seconds: 0.5, loop: 'none' };

export const isMoving = ({ enter, leave, loop }: IAnimation) =>
  [enter, leave, loop].some(name => name !== 'none');

/** Starts fast and ends slowly */
const slowDown = (part: number) => 1 - (1 - part) ** 3;

/** Goes a little too far and comes back */
const overshoot = (part: number) => 1 + 2.7 * (part - 1) ** 3 + 1.7 * (part - 1) ** 2;

/** Falls and jumps up again, lower every time (easeOutBounce of Robert Penner, BSD license) */
function bounce(part: number) {
  const [n, d] = [7.5625, 2.75];
  if (part < 1 / d) return n * part ** 2;
  if (part < 2 / d) return n * (part - 1.5 / d) ** 2 + 0.75;
  if (part < 2.5 / d) return n * (part - 2.25 / d) ** 2 + 0.9375;
  return n * (part - 2.625 / d) ** 2 + 0.984375;
}

/** What is different from its own place. `part` is 0 when it is not there yet and 1 when it is. */
function way(name: TWay, part: number): Partial<IPlacement> {
  if (part >= 1) return {};
  const far = 1.2 * (1 - slowDown(part));
  switch (name) {
    case 'fade':
      return { opacity: part };
    case 'pop':
      return { scale: Math.max(0.001, overshoot(part)), opacity: Math.min(1, part * 4) };
    case 'bounce':
      return { y: -1.2 * (1 - bounce(part)) };
    case 'zoom':
      return { scale: 1 + 2 * (1 - slowDown(part)), opacity: part };
    case 'spin':
      return { scale: Math.max(0.001, slowDown(part)), rotation: -360 * (1 - slowDown(part)) };
    case 'left':
      return { x: -far };
    case 'right':
      return { x: far };
    case 'up':
      return { y: -far };
    case 'down':
      return { y: far };
    default:
      return {};
  }
}

function loopAt(name: TLoop, time: number): Partial<IPlacement> {
  const wave = (speed: number) => Math.sin(time * speed * 2 * Math.PI);
  switch (name) {
    case 'float':
      return { y: 0.015 * wave(0.4), rotation: 1.5 * wave(0.27) };
    case 'pulse':
      return { scale: 1 + 0.06 * wave(1.2) };
    case 'swing':
      return { rotation: 8 * wave(0.8) };
    case 'shake':
      return { x: 0.008 * wave(9.1), y: 0.008 * wave(11.3), rotation: 1.2 * wave(7.7) };
    case 'jump':
      return { y: -0.05 * Math.abs(wave(1)) };
    case 'turn':
      return { rotation: (time * 90) % 360 };
    default:
      return {};
  }
}

/** Moves a placement like the animation wants it, `time` seconds after it came in */
export function animate(
  placement: IPlacement,
  animation: IAnimation,
  time: number,
  length: number,
): IPlacement {
  if (!isMoving(animation)) return placement;
  const { enter, leave, loop } = animation;
  const seconds = Math.min(animation.seconds, length / 2);
  return [
    way(enter, Math.max(0, time) / seconds),
    way(leave, Math.max(0, length - time) / seconds),
    loopAt(loop, time),
  ].reduce<IPlacement>(
    (now, { x = 0, y = 0, scale = 1, rotation = 0, opacity = 1 }) => ({
      x: now.x + x,
      y: now.y + y,
      scale: now.scale * scale,
      rotation: now.rotation + rotation,
      opacity: now.opacity * opacity,
    }),
    placement,
  );
}

/** Keeps values from files and agents inside what is possible */
export function tidyAnimation(animation?: Partial<IAnimation>): IAnimation {
  const { enter, leave, seconds, loop } = { ...STILL, ...animation };
  return {
    enter: WAYS.includes(enter) ? enter : 'none',
    leave: WAYS.includes(leave) ? leave : 'none',
    loop: LOOPS.includes(loop) ? loop : 'none',
    seconds: Math.min(3, Math.max(0.1, Number(seconds) || STILL.seconds)),
  };
}
