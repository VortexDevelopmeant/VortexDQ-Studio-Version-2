import https from 'https';
import { IncomingHttpHeaders } from 'http';

export const VORTEXDQ_SITE = 'https://vortexdq.com';
export const VORTEXDQ_API = `${VORTEXDQ_SITE}/agent09-api/api/v1`;

export interface IVortexdqResponse {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

export class VortexdqApiError extends Error {
  constructor(message: string, public status: number, public code = '') {
    super(message);
    this.name = 'VortexdqApiError';
  }
}

interface IRequestOptions {
  method?: string;
  token?: string;
  json?: object;
  body?: string;
  contentType?: string;
}

const REQUEST_TIMEOUT = 20 * 1000;
const MAX_RESPONSE_LENGTH = 1024 * 1024;

/**
 * Sends a request to vortexdq.com. This goes through Node rather than `fetch`, because the
 * site does not send CORS headers for the app's origin.
 */
export function vortexdqRequest(
  url: string,
  options: IRequestOptions = {},
): Promise<IVortexdqResponse> {
  const target = new URL(url);

  // Account tokens must never be sent anywhere else
  if (target.origin !== VORTEXDQ_SITE) {
    return Promise.reject(new Error(`Not a VortexDQ address: ${target.origin}`));
  }

  const body = options.json ? JSON.stringify(options.json) : options.body;
  const headers: Dictionary<string> = { 'User-Agent': 'VortexDQ-Studio' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (body !== undefined) {
    headers['Content-Type'] = options.json ? 'application/json' : options.contentType;
    headers['Content-Length'] = String(Buffer.byteLength(body));
  }

  return new Promise((resolve, reject) => {
    const request = https.request(
      target,
      { headers, method: options.method ?? (body === undefined ? 'GET' : 'POST') },
      response => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          text += chunk;
          if (text.length > MAX_RESPONSE_LENGTH) request.destroy(new Error('Response too large'));
        });
        response.on('error', reject);
        response.on('end', () =>
          resolve({ text, status: response.statusCode, headers: response.headers }),
        );
      },
    );
    request.setTimeout(REQUEST_TIMEOUT, () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
    request.end(body);
  });
}

/**
 * Calls a JSON endpoint of the VortexDQ API and returns its data. Account endpoints wrap their
 * result in `{ success, data }`, studio endpoints return it directly.
 */
export async function vortexdqApi<T>(path: string, options: IRequestOptions = {}): Promise<T> {
  const response = await vortexdqRequest(`${VORTEXDQ_API}/${path}`, options);
  let result: any = null;

  try {
    result = response.text ? JSON.parse(response.text) : null;
  } catch (e: unknown) {
    // Not JSON: an error page from the web server, reported through the status below
  }

  if (response.status < 200 || response.status >= 300 || result?.success === false) {
    throw new VortexdqApiError(
      result?.message || `VortexDQ answered with status ${response.status}`,
      response.status,
      result?.error || result?.code,
    );
  }

  return result && 'success' in result && 'data' in result ? result.data : result;
}
