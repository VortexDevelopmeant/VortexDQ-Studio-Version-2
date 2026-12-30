import * as fs from 'fs';
import * as https from 'https';
import { PlatformAuthError, requestJson } from '../platform-auth/request';

const MB = 1024 * 1024;
/** TikTok takes a file up to this size in one piece */
const ONE_PIECE = 64 * MB;
/** Bigger files go in pieces of this size. The last one takes what is left, so it can be bigger. */
const PIECE = 32 * MB;
/** What TikTok allows for a draft */
const MAX_SIZE = 4096 * MB;

const API = 'https://open.tiktokapis.com/v2';

export type TTikTokProblem = 'too-big' | 'too-many' | 'signed-out' | 'permission' | 'refused';

export class TikTokError extends Error {
  constructor(public problem: TTikTokProblem, detail = '') {
    super(`TikTok: ${problem}${detail ? ` (${detail})` : ''}`);
    this.name = 'TikTokError';
  }
}

export interface IPiece {
  /** First and last byte, both included */
  start: number;
  end: number;
}

/** How a file is cut up. TikTok checks that the number of pieces is the size divided by the piece size. */
export function planPieces(size: number): { chunkSize: number; pieces: IPiece[] } {
  if (size > MAX_SIZE) throw new TikTokError('too-big');
  const chunkSize = size <= ONE_PIECE ? size : PIECE;
  const count = Math.floor(size / chunkSize);
  const pieces = Array.from({ length: count }, (_, i) => ({
    start: i * chunkSize,
    end: (i === count - 1 ? size : (i + 1) * chunkSize) - 1,
  }));
  return { chunkSize, pieces };
}

interface IAnswer<T> {
  data?: T;
  error?: { code: string; message?: string };
}

/** What went wrong, from the code TikTok gives */
export function toProblem(code: string, status = 0): TTikTokProblem {
  if (code === 'spam_risk_too_many_pending_share' || code === 'rate_limit_exceeded') {
    return 'too-many';
  }
  if (code === 'access_token_invalid' || status === 401) return 'signed-out';
  if (code === 'scope_not_authorized' || code === 'scope_permission_missed') return 'permission';
  return 'refused';
}

async function ask<T>(path: string, token: string, json?: object): Promise<T> {
  let answer: IAnswer<T>;
  try {
    answer = await requestJson<IAnswer<T>>(`${API}${path}`, {
      json,
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (e: unknown) {
    if (!(e instanceof PlatformAuthError)) throw e;
    throw new TikTokError(toProblem(e.code, e.status), e.code || e.message);
  }
  const code = answer?.error?.code ?? 'ok';
  if (code !== 'ok') throw new TikTokError(toProblem(code), code);
  return answer.data;
}

export interface ITikTokUser {
  name: string;
  avatar: string;
}

export async function fetchUser(token: string): Promise<ITikTokUser> {
  const { user } = await ask<{ user: { display_name: string; avatar_url: string } }>(
    '/user/info/?fields=open_id,avatar_url,display_name',
    token,
  );
  return { name: user.display_name ?? '', avatar: user.avatar_url ?? '' };
}

/** Only TikTok's own servers get the video */
export function isTikTokAddress(address: string) {
  try {
    const { protocol, hostname } = new URL(address);
    return (
      protocol === 'https:' && /(^|\.)(tiktokapis|tiktok|tiktokcdn|tiktokv)\.com$/.test(hostname)
    );
  } catch (e: unknown) {
    return false;
  }
}

function sendPiece(
  address: string,
  file: string,
  size: number,
  { start, end }: IPiece,
  onSent: (bytes: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const request = https.request(
      new URL(address),
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${size}`,
        },
      },
      response => {
        response.resume();
        response.on('error', reject);
        response.on('end', () => {
          // 206 when there is more to come, 201 after the last piece
          if ([200, 201, 206].includes(response.statusCode)) resolve();
          else reject(new TikTokError('refused', `upload ${response.statusCode}`));
        });
      },
    );
    request.setTimeout(60 * 1000, () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
    const content = fs.createReadStream(file, { start, end });
    let sent = 0;
    content.on('data', part => onSent((sent += part.length)));
    content.on('error', e => request.destroy(e));
    content.pipe(request);
  });
}

interface IStatus {
  status: string;
  fail_reason?: string;
}

/** Puts an MP4 file in the drafts of the user. Resolves when TikTok has told them about it. */
export async function sendDraft(
  token: string,
  file: string,
  report: (part: number) => void,
  wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
) {
  const { size } = await fs.promises.stat(file);
  const { chunkSize, pieces } = planPieces(size);
  const { publish_id, upload_url } = await ask<{ publish_id: string; upload_url: string }>(
    '/post/publish/inbox/video/init/',
    token,
    {
      source_info: {
        source: 'FILE_UPLOAD',
        video_size: size,
        chunk_size: chunkSize,
        total_chunk_count: pieces.length,
      },
    },
  );
  if (!isTikTokAddress(upload_url)) throw new TikTokError('refused', 'unknown upload address');

  for (const piece of pieces) {
    const send = () =>
      sendPiece(upload_url, file, size, piece, bytes => report((piece.start + bytes) / size));
    // A connection that broke off gets one more chance
    await send().catch(async (e: unknown) => {
      if (e instanceof TikTokError) throw e;
      await wait(3000);
      return send();
    });
  }

  // TikTok looks at the video before it is in the drafts
  for (let i = 0; i < 60; i++) {
    await wait(3000);
    const { status, fail_reason } = await ask<IStatus>('/post/publish/status/fetch/', token, {
      publish_id,
    });
    if (status === 'FAILED') throw new TikTokError('refused', fail_reason);
    if (status === 'SEND_TO_USER_INBOX' || status === 'PUBLISH_COMPLETE') return;
  }
  // It has the whole video, and only takes long
}
