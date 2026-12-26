import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import path from 'path';
import { overlayPage, overlayScript, TOverlayKind } from './overlay-page';

const PREFERRED_PORT = 17594;
const KEY_STORAGE = 'VortexdqStudioOverlayKey';
const PING_INTERVAL = 20 * 1000;

const MIME_TYPES: Dictionary<string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};

export const ALERT_IMAGE_TYPES = ['png', 'jpg', 'jpeg', 'gif', 'webp'];
export const ALERT_SOUND_TYPES = ['mp3', 'wav', 'ogg'];

/**
 * Serves the alert and chat pages to browser sources on this computer. It is not reachable from
 * other computers, and every address needs a key, so a website open in the user's browser can't
 * read from it.
 */
export class OverlayServer {
  private server: http.Server | null = null;
  private clients: { kind: TOverlayKind; response: http.ServerResponse }[] = [];
  private pingTimer = 0;
  private port = 0;
  private key = '';

  /**
   * @param getFiles the image and sound the user picked. Nothing else on disk is served.
   * @param onConnect events a page should get as soon as it connects
   */
  constructor(
    private getFiles: () => { image: string; sound: string },
    private onConnect: () => { event: string; data: object }[],
  ) {}

  async start() {
    this.key = localStorage.getItem(KEY_STORAGE) || crypto.randomBytes(24).toString('base64url');
    localStorage.setItem(KEY_STORAGE, this.key);

    this.server = http.createServer((request, response) => this.handle(request, response));
    try {
      await this.listen(PREFERRED_PORT);
    } catch (e: unknown) {
      console.warn('[Alerts] The usual port is taken, using another one');
      await this.listen(0);
    }
    this.pingTimer = window.setInterval(
      () => this.clients.forEach(client => client.response.write(': ping\n\n')),
      PING_INTERVAL,
    );
  }

  stop() {
    window.clearInterval(this.pingTimer);
    this.clients.forEach(client => client.response.end());
    this.clients = [];
    this.server?.close();
    this.server = null;
  }

  getUrl(kind: TOverlayKind) {
    return `http://127.0.0.1:${this.port}/${kind}?key=${this.key}`;
  }

  /** Which overlay an address belongs to, also if it was saved with another port */
  static parseUrl(url: unknown): TOverlayKind | null {
    const match = /^http:\/\/127\.0\.0\.1:\d+\/(alerts|chat)\?key=/.exec(String(url));
    return match ? (match[1] as TOverlayKind) : null;
  }

  send(kind: TOverlayKind, event: string, data: object) {
    const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    this.clients.filter(client => client.kind === kind).forEach(c => c.response.write(text));
  }

  private listen(port: number) {
    return new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        this.server.removeListener('error', reject);
        this.port = (this.server.address() as AddressInfo).port;
        resolve();
      });
    });
  }

  private handle(request: http.IncomingMessage, response: http.ServerResponse) {
    const url = new URL(request.url, 'http://127.0.0.1');
    const send = (status: number, type = 'text/plain', body = '') => {
      response.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(body);
    };

    // A website could point its own name at this computer. Our pages only use the address.
    if (request.method !== 'GET' || request.headers.host !== `127.0.0.1:${this.port}`) {
      return send(403);
    }
    if (url.pathname === '/overlay.js') return send(200, 'text/javascript', overlayScript);
    if (url.searchParams.get('key') !== this.key) return send(403);

    switch (url.pathname) {
      case '/alerts':
        return send(200, 'text/html; charset=utf-8', overlayPage('alerts'));
      case '/chat':
        return send(200, 'text/html; charset=utf-8', overlayPage('chat'));
      case '/image':
        return this.sendFile(this.getFiles().image, response);
      case '/sound':
        return this.sendFile(this.getFiles().sound, response);
      case '/events':
        return this.addClient(
          url.searchParams.get('kind') === 'chat' ? 'chat' : 'alerts',
          response,
        );
      default:
        return send(404);
    }
  }

  private addClient(kind: TOverlayKind, response: http.ServerResponse) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const client = { kind, response };
    this.clients.push(client);
    response.on('close', () => (this.clients = this.clients.filter(other => other !== client)));
    this.onConnect().forEach(({ event, data }) =>
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    );
  }

  private sendFile(filePath: string, response: http.ServerResponse) {
    const type = MIME_TYPES[path.extname(filePath).toLowerCase()];
    if (!filePath || !type) {
      response.writeHead(404).end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.once('open', () =>
      response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }),
    );
    // Moved or deleted since it was chosen
    stream.once('error', () => {
      if (!response.headersSent) response.writeHead(404);
      response.end();
    });
    stream.pipe(response);
  }
}
