/**
 * Kick gives the host of its video servers, and sometimes the whole address. The path has to be
 * there, or the server closes the connection.
 */
export function kickIngest(address: string): string {
  const url = address.trim().replace(/\/+$/, '');
  const [, host, path] = /^rtmps?:\/\/([^/]+)(\/.*)?$/.exec(url) ?? [];
  if (!host || path || !host.replace(/:\d+$/, '').endsWith('.live-video.net')) return url;
  return `rtmps://${host.replace(/:\d+$/, '')}:443/app`;
}
