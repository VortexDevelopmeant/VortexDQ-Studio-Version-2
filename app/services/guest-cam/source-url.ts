import { VORTEXDQ_SITE } from 'util/vortexdq-api';

/** The page that plays a guest in a browser source. The stream and its token follow after `#`. */
export const GUEST_VIEW_URL = `${VORTEXDQ_SITE}/studio/live/view.html`;

export function isGuestUrl(url?: string) {
  return !!url && url.split('#')[0] === GUEST_VIEW_URL;
}
