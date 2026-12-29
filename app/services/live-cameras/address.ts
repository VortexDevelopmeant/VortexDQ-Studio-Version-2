/** Addresses of cameras. Has no dependencies, so it can be tested outside of the app. */

const SCHEMES = ['rtsp:', 'rtsps:', 'srt:', 'rtmp:', 'rtmps:', 'http:', 'https:', 'udp:', 'rtp:'];

/** @returns the address, or an empty string if it is not one a camera can have */
export function cleanCameraAddress(text: string): string {
  const address = text.trim();
  if (!address || /\s/.test(address)) return '';
  try {
    const url = new URL(address);
    return SCHEMES.includes(url.protocol) && (url.hostname || url.host) ? address : '';
  } catch (e: unknown) {
    return '';
  }
}

/** Settings of an `ffmpeg_source` that keeps trying until the camera is there */
export function cameraSourceSettings(input: string): Dictionary<unknown> {
  return {
    input,
    is_local_file: false,
    reconnect_delay_sec: 2,
    buffering_mb: 1,
    hw_decode: true,
    clear_on_media_end: true,
    restart_on_activate: false,
    close_when_inactive: false,
    // Without this, a lost packet breaks the picture until the next full one
    ffmpeg_options: input.startsWith('rtsp') ? 'rtsp_transport=tcp' : '',
  };
}

interface Dictionary<T> {
  [key: string]: T;
}
