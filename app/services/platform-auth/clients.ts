/*global VORTEXDQ_TWITCH_CLIENT_ID, VORTEXDQ_GOOGLE_CLIENT_ID, VORTEXDQ_GOOGLE_CLIENT_SECRET*/

/**
 * The apps VortexDQ registered with Twitch and Google are set when the app is built, from
 * environment variables with the same names (see `webpack.base.config.js`).
 *
 * The Google value is not a real secret: Google issues one to desktop apps, requires it, and
 * documents that it can't be kept confidential there.
 */
export const TWITCH_CLIENT_ID = VORTEXDQ_TWITCH_CLIENT_ID;
export const GOOGLE_CLIENT_ID = VORTEXDQ_GOOGLE_CLIENT_ID;
export const GOOGLE_CLIENT_SECRET = VORTEXDQ_GOOGLE_CLIENT_SECRET;

/** Not a secret either. The secret that belongs to it is on the server, see `server/kick`. */
export const KICK_CLIENT_ID: string = '01MB1JEM97BMC9GCRQPTF9X0TP';

export type TLinkablePlatform = 'twitch' | 'youtube' | 'kick';

/** Whether this build can link accounts of a platform */
export function canLinkPlatform(platform: string): platform is TLinkablePlatform {
  if (platform === 'twitch') return !!TWITCH_CLIENT_ID;
  if (platform === 'youtube') return !!GOOGLE_CLIENT_ID && !!GOOGLE_CLIENT_SECRET;
  if (platform === 'kick') return !!KICK_CLIENT_ID;
  return false;
}
