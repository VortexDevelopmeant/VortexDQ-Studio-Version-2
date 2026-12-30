import * as https from 'https';

export class PlatformAuthError extends Error {
  constructor(message: string, public status = 0, public code = '') {
    super(message);
    this.name = 'PlatformAuthError';
  }
}

interface IJsonRequest {
  method?: string;
  headers?: Record<string, string>;
  form?: Record<string, string>;
  json?: object;
}

/** Goes through Node, because these addresses do not accept requests from web pages */
export function requestJson<T>(url: string, options: IJsonRequest): Promise<T> {
  let body: string | undefined;
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  if (options.form) {
    body = new URLSearchParams(options.form).toString();
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  } else if (options.json) {
    body = JSON.stringify(options.json);
    headers['Content-Type'] = 'application/json';
  }
  if (body) headers['Content-Length'] = String(Buffer.byteLength(body));
  const method = options.method ?? (body ? 'POST' : 'GET');

  return new Promise((resolve, reject) => {
    const request = https.request(new URL(url), { headers, method }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => (text += chunk));
      res.on('error', reject);
      res.on('end', () => {
        let result: any = null;
        try {
          result = JSON.parse(text);
        } catch (e: unknown) {
          // An error page, reported through the status below
        }
        if (res.statusCode === 204 || (res.statusCode === 200 && result)) {
          resolve(result);
        } else {
          // The answer can name the reason, but never holds a token when the request failed
          const reason = result?.message || result?.error_description || result?.error?.message;
          const code = typeof result?.error?.code === 'string' ? result.error.code : '';
          reject(new PlatformAuthError(reason || `Status ${res.statusCode}`, res.statusCode, code));
        }
      });
    });
    request.setTimeout(20 * 1000, () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
    request.end(body);
  });
}
