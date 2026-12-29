import { createHash, timingSafeEqual } from 'crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';

const MAX_REQUEST = 1024 * 1024;

/**
 * Lets programs on this computer talk to Studio. It is not reachable from other computers, needs
 * a key, and refuses websites, which could otherwise try from the user's browser.
 */
export class AgentServer {
  private server: Server | null = null;

  constructor(
    private getKey: () => string,
    private handle: (message: any) => Promise<object | null>,
  ) {}

  /** @returns the port in use */
  start(port: number): Promise<number> {
    const server = createServer((request, response) => {
      this.respond(request, response).catch((e: unknown) => {
        console.error('[AI agents] Request failed', e);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    this.server = server;

    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve((server.address() as AddressInfo).port);
      });
    });
  }

  stop() {
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server = null;
  }

  private async respond(request: IncomingMessage, response: ServerResponse) {
    const send = (status: number, body?: object) => {
      response.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      response.end(body ? JSON.stringify(body) : undefined);
    };

    const host = String(request.headers.host).replace(/:\d+$/, '');
    const isLocal = host === '127.0.0.1' || host === 'localhost';
    if (!isLocal || request.headers.origin) return send(403);
    if (request.url?.split('?')[0] !== '/mcp') return send(404);
    if (!this.isKeyRight(request.headers.authorization)) {
      return send(401, { error: 'Copy the connection again from VortexDQ Studio' });
    }
    // Studio does not start conversations by itself, so there is no stream to open
    if (request.method !== 'POST') return send(405);

    let message: any;
    try {
      message = JSON.parse(await this.read(request));
    } catch (e: unknown) {
      return send(400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Not valid JSON' },
      });
    }

    const answer = await this.handle(message);
    return answer ? send(200, answer) : send(202);
  }

  private isKeyRight(header = '') {
    const digest = (text: string) => createHash('sha256').update(text).digest();
    return timingSafeEqual(digest(header), digest(`Bearer ${this.getKey()}`));
  }

  private async read(request: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_REQUEST) throw new Error('Too large');
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
