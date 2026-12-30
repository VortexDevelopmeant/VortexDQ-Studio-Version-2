import crypto from 'crypto';
import fs from 'fs-extra';
import https from 'https';
import path from 'path';

/** Downloads a file and only keeps it if it is exactly the one we expect */
export async function downloadChecked(
  url: string,
  file: string,
  sha256: string,
  onProgress: (part: number) => void = () => {},
) {
  if (await fs.pathExists(file)) return;
  await fs.ensureDir(path.dirname(file));
  const temporary = `${file}.${process.pid}.part`;
  try {
    const found = await save(url, temporary, onProgress);
    if (found !== sha256) throw new Error('The downloaded file is damaged');
    await fs.move(temporary, file, { overwrite: true });
  } finally {
    await fs.remove(temporary).catch(() => {});
  }
}

function save(url: string, file: string, onProgress: (part: number) => void, redirects = 5) {
  return new Promise<string>((resolve, reject) => {
    const request = https.get(url, response => {
      const { statusCode, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location && redirects > 0) {
        response.resume();
        const next = new URL(headers.location, url);
        if (next.protocol !== 'https:') return reject(new Error('Unsafe download address'));
        save(next.href, file, onProgress, redirects - 1).then(resolve, reject);
        return;
      }
      if (statusCode !== 200) {
        response.resume();
        reject(new Error(`The download failed (${statusCode})`));
        return;
      }
      const hash = crypto.createHash('sha256');
      const total = Number(headers['content-length']) || 0;
      let received = 0;
      const output = fs.createWriteStream(file);
      response.on('data', (chunk: Buffer) => {
        hash.update(chunk);
        received += chunk.length;
        if (total) onProgress(received / total);
      });
      response.on('error', reject);
      output.on('error', reject);
      output.on('finish', () => {
        if (total && received !== total) reject(new Error('The download was cut off'));
        else resolve(hash.digest('hex'));
      });
      response.pipe(output);
    });
    request.setTimeout(30 * 1000, () => request.destroy(new Error('The download stopped')));
    request.on('error', reject);
  });
}

export function getJson<T>(url: string) {
  return new Promise<T>((resolve, reject) => {
    const request = https.get(url, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => (text += chunk));
      response.on('error', reject);
      response.on('end', () => {
        try {
          if (response.statusCode !== 200) throw new Error(`Got ${response.statusCode}`);
          resolve(JSON.parse(text));
        } catch (e: unknown) {
          reject(e);
        }
      });
    });
    request.setTimeout(30 * 1000, () => request.destroy(new Error('No answer')));
    request.on('error', reject);
  });
}
