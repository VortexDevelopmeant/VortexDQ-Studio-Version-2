import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { $t } from 'services/i18n';

interface ILoopbackOptions {
  /** 0 lets the system pick a free port */
  port?: number;
  /** Host in the redirect address. Some sites only accept the exact address that was registered. */
  host?: 'localhost' | '127.0.0.1';
  path?: string;
  timeout?: number;
}

export interface ILoopbackSignIn {
  state: string;
  redirectUri: string;
  /** Resolves to null when the sign-in is cancelled, declined or takes too long */
  code: Promise<string | null>;
  /** Resolves when the port is free again */
  cancel: () => Promise<void>;
}

/**
 * Starts a server on this computer for the user's browser to come back to after signing in to a
 * website (OAuth for desktop apps, RFC 8252). It only listens on this computer.
 */
export async function listenForSignIn(options: ILoopbackOptions = {}): Promise<ILoopbackSignIn> {
  const { port = 0, host = '127.0.0.1', path = '/callback', timeout = 5 * 60 * 1000 } = options;
  const state = crypto.randomBytes(16).toString('base64url');
  let finish: (code: string | null) => void;
  const code = new Promise<string | null>(resolve => (finish = resolve));

  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname !== path) {
      response.writeHead(404).end();
      return;
    }

    // Another page on this computer could call this address: only our own request counts
    if (url.searchParams.get('state') !== state) {
      response.writeHead(400).end();
      return;
    }

    const received = url.searchParams.get('code');
    const message = received
      ? $t('You are signed in. You can close this tab and go back to VortexDQ Studio.')
      : $t('You were not signed in. Go back to VortexDQ Studio to try again.');
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      Connection: 'close',
    });
    response.end(
      `<!doctype html><title>VortexDQ Studio</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#141415;color:#ededed;font:18px system-ui"><p>${message}</p>`,
    );
    finish(received);
  });

  await listen(server, port);

  const timer = window.setTimeout(() => finish(null), timeout);
  const cancel = () => {
    window.clearTimeout(timer);
    finish(null);
    return new Promise<void>(resolve => {
      server.close(() => resolve());
      // A browser keeps its connection open, which would hold on to the port. The page saying it
      // worked may still be on its way.
      window.setTimeout(() => server.closeAllConnections(), 500);
    });
  };

  const usedPort = (server.address() as AddressInfo).port;
  return { state, code, cancel, redirectUri: `http://${host}:${usedPort}${path}` };
}

/** A port can be in use for a moment, for example by a sign-in that was just cancelled */
async function listen(server: http.Server, port: number) {
  for (let attempt = 1; ; attempt++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      return;
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || attempt === 10) throw e;
      await new Promise(resolve => window.setTimeout(resolve, 300));
    }
  }
}

export function createPkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}
