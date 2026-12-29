import test from 'ava';
import { buildReport, createCrashHandler, redact } from '../../app/util/crash-report';

test('keys, tokens and names are taken out of a crash report', t => {
  const log = [
    'server rtmps://fa1.global-contribute.live-video.net:443/app/sk_us-east-1_AbC123secret',
    'GET https://vortexdq.com/studio/join?camera=1#abc.def123',
    'Authorization: Bearer eyJhbGciOi.J9abc-_def',
    '{"refresh_token":"NZ1234abcd","key": "sk-live-99","username":"anna"}',
    'https://anna:hunter2@example.com/feed',
    'C:\\Users\\Anna Smith\\AppData\\Roaming\\vortexdq-studio',
    'C:\\\\Users\\\\Anna\\\\Videos and /home/anna/videos',
    'mail anna.smith@example.com now',
    'opaque live_123456789_AbCdEfGhIjKlMnOp',
  ].join('\n');
  const result = redact(log);
  [
    'AbC123',
    'def123',
    'eyJ',
    'NZ1234',
    'sk-live',
    'nna',
    'hunter2',
    'smith',
    'Smith',
    'AbCdEf',
  ].forEach(secret => t.false(result.includes(secret), `${secret} in ${result}`));
  // Still useful
  ['global-contribute.live-video.net', 'AppData', 'vortexdq.com'].forEach(part =>
    t.true(result.includes(part)),
  );
  t.is(
    redact('[2026-12-29T21:09:59.123Z] [error] Output failed: code -4'),
    '[2026-12-29T21:09:59.123Z] [error] Output failed: code -4',
  );
});

test('a long log keeps its end', t => {
  const log = `start ${'word '.repeat(30000)}the end`;
  const report = buildReport({ log, reason: 'x', version: '1', uptime: 3.4 });
  t.true(report.log.length <= 60 * 1024);
  t.true(report.log.endsWith('the end'));
});

function setup(response: number, send: () => Promise<string>) {
  const calls = { asked: 0, sent: 0, closed: [] as boolean[] };
  const handle = createCrashHandler({
    version: '1.0.0',
    readLog: () => 'log',
    log: () => {},
    ask: async () => {
      calls.asked += 1;
      return { response };
    },
    send: () => {
      calls.sent += 1;
      return send();
    },
    close: restart => calls.closed.push(restart),
  });
  return { calls, handle };
}

test('a report is only sent when the user wants to, and once', async t => {
  const yes = setup(0, async () => 'id');
  await Promise.all([yes.handle('a'), yes.handle('b')]);
  t.deepEqual(yes.calls, { asked: 1, sent: 1, closed: [true] });

  const no = setup(1, async () => 'id');
  await no.handle('a');
  t.deepEqual(no.calls, { asked: 1, sent: 0, closed: [true] });

  const close = setup(2, async () => 'id');
  await close.handle('a');
  t.deepEqual(close.calls, { asked: 1, sent: 0, closed: [false] });
});

test('Studio still restarts when the report can not be sent', async t => {
  const { calls, handle } = setup(0, () => Promise.reject(new Error('offline')));
  await handle('a');
  t.deepEqual(calls.closed, [true]);
});
