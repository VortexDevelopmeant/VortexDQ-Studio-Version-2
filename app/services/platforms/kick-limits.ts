/** Kick cuts off a stream above 8.5 Mbps, sound included, after about ten seconds */
const MAX_KBPS = 8000;
/** Encoders go over their bitrate for a moment when a lot happens */
const SAFE_KBPS = 7500;
const MAX_EDGE = 1920;
const MAX_PIXELS = 1920 * 1088;

/** @returns the bitrate to use instead, or null if this one is fine */
export function kickBitrate(kbps: number): number | null {
  return kbps > MAX_KBPS ? SAFE_KBPS : null;
}

/** Kick also cuts off anything bigger than 1080p */
export function fitsKick(width: number, height: number) {
  return Math.max(width, height) <= MAX_EDGE && width * height <= MAX_PIXELS;
}
