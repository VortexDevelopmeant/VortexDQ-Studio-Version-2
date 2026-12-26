/*global VORTEXDQ_TWITCH_CLIENT_ID, VORTEXDQ_GOOGLE_CLIENT_ID, VORTEXDQ_GOOGLE_CLIENT_SECRET*/

/**
 * The apps VortexDQ registered with Twitch and Google. They are set when the app is built, from
 * environment variables with the same names (see `webpack.base.config.js`).
 *
 * The Google value is not a real secret: Google issues one to desktop apps, requires it, and
 * documents that it can't be kept confidential there.
 */
export const TWITCH_CLIENT_ID = VORTEXDQ_TWITCH_CLIENT_ID;
export const GOOGLE_CLIENT_ID = VORTEXDQ_GOOGLE_CLIENT_ID;
export const GOOGLE_CLIENT_SECRET = VORTEXDQ_GOOGLE_CLIENT_SECRET;

export type TLinkablePlatform = 'twitch' | 'youtube';

/** Whether this build can link accounts of a platform */
export function canLinkPlatform(platform: string): platform is TLinkablePlatform {
  if (platform === 'twitch') return !!TWITCH_CLIENT_ID;
  if (platform === 'youtube') return !!GOOGLE_CLIENT_ID && !!GOOGLE_CLIENT_SECRET;
  return false;
}
