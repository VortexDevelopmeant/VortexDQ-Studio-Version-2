import test from 'ava';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import {
  isTikTokAddress,
  planPieces,
  sendDraft,
  toProblem,
} from '../../app/services/tiktok-clips/upload';

const MB = 1024 * 1024;

test('cuts a video up the way TikTok wants', t => {
  t.deepEqual(planPieces(3 * MB), { chunkSize: 3 * MB, pieces: [{ start: 0, end: 3 * MB - 1 }] });
  t.is(planPieces(64 * MB).pieces.length, 1);
  for (const size of [64 * MB + 1, 95 * MB, 96 * MB, 500 * MB + 7, 4096 * MB]) {
    const { chunkSize, pieces } = planPieces(size);
    t.is(pieces.length, Math.floor(size / chunkSize));
    t.is(pieces[0].start, 0);
    t.is(pieces[pieces.length - 1].end, size - 1);
    pieces.forEach(({ start, end }, i) => {
      if (i) t.is(start, pieces[i - 1].end + 1);
      const length = end - start + 1;
      t.true(length >= 5 * MB && length <= 64 * MB);
    });
  }
  t.throws(() => planPieces(5000 * MB));
});

test('only sends videos to TikTok', t => {
  t.true(isTikTokAddress('https://open-upload.tiktokapis.com/video/?upload_id=1'));
  t.false(isTikTokAddress('http://open-upload.tiktokapis.com/video/'));
  t.false(isTikTokAddress('https://tiktokapis.com.evil.example/video/'));
  t.false(isTikTokAddress('https://eviltiktokapis.com/'));
  t.false(isTikTokAddress('nothing'));
});

test('knows what went wrong', t => {
  t.is(toProblem('spam_risk_too_many_pending_share', 403), 'too-many');
  t.is(toProblem('access_token_invalid', 401), 'signed-out');
  t.is(toProblem('scope_not_authorized', 401), 'signed-out');
  t.is(toProblem('scope_not_authorized'), 'permission');
  t.is(toProblem('something_new'), 'refused');
});

test.serial('sends a video to a stand-in for TikTok', async t => {
  const calls: string[] = [];
  const received: Buffer[] = [];
  let checks = 0;
  let status = 'SEND_TO_USER_INBOX';
  const server = http.createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', part => parts.push(part));
    request.on('end', () => {
      const body = Buffer.concat(parts);
      calls.push(`${request.method} ${request.url}`);
      const answer = (data: object) =>
        response.end(JSON.stringify({ data, error: { code: 'ok' } }));
      if (request.method === 'PUT') {
        received.push(body);
        calls.push(request.headers['content-range'] as string);
        response.writeHead(201).end();
      } else if (request.url.endsWith('/init/')) {
        t.is(request.headers.authorization, 'Bearer secret');
        calls.push(JSON.stringify(JSON.parse(body.toString()).source_info));
        answer({ publish_id: 'p1', upload_url: 'https://open-upload.tiktokapis.com/video/?id=1' });
      } else {
        checks++;
        answer({ status: checks === 1 ? 'PROCESSING_UPLOAD' : status, fail_reason: 'too_short' });
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const real = https.request;
  (https as any).request = (url: URL, options: http.RequestOptions, done: any) =>
    http.request(`http://127.0.0.1:${port}${url.pathname}${url.search}`, options, done);

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-'));
  const file = path.join(folder, 'clip.mp4');
  const video = Buffer.alloc(300000, 'clip');
  fs.writeFileSync(file, video);
  try {
    let last = 0;
    await sendDraft(
      'secret',
      file,
      part => (last = part),
      async () => {},
    );
    t.is(last, 1);
    t.true(Buffer.concat(received).equals(video));
    t.deepEqual(calls, [
      'POST /v2/post/publish/inbox/video/init/',
      '{"source":"FILE_UPLOAD","video_size":300000,"chunk_size":300000,"total_chunk_count":1}',
      'PUT /video/?id=1',
      'bytes 0-299999/300000',
      'POST /v2/post/publish/status/fetch/',
      'POST /v2/post/publish/status/fetch/',
    ]);

    status = 'FAILED';
    const error = await t.throwsAsync(
      sendDraft(
        'secret',
        file,
        () => {},
        async () => {},
      ),
    );
    t.is((error as any).problem, 'refused');
    t.regex(error.message, /too_short/);
  } finally {
    (https as any).request = real;
    server.close();
    fs.rmSync(folder, { recursive: true });
  }
});
