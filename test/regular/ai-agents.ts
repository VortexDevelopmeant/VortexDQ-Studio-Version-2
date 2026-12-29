import { OutgoingHttpHeaders, request as httpRequest } from 'http';
import test from 'ava';
import { handleMcpMessage, hideSecrets, ITool } from '../../app/services/ai-agents/protocol';
import { AgentServer } from '../../app/services/ai-agents/server';

const info = { name: 'studio', version: '1.0.0', instructions: 'Be nice' };
const tools: ITool[] = [
  {
    name: 'add',
    description: 'Adds',
    args: { a: { type: 'number' }, kind: { type: 'string', enum: ['x', 'y'] } },
    required: ['a'],
    run: ({ a }) => ({ sum: a + 1 }),
  },
  {
    name: 'fail',
    description: 'Fails',
    run: () => {
      throw new Error('No scene');
    },
  },
  { name: 'look', description: 'Picture', run: () => ({ image: 'AAAA', mimeType: 'image/png' }) },
];
const ask = (method: string, params?: object, id: number | undefined = 1) =>
  handleMcpMessage({ method, params, id, jsonrpc: '2.0' }, tools, info) as Promise<any>;
const call = async (name: string, args?: object) =>
  (await ask('tools/call', { name, arguments: args })).result;

test('introduces itself in the version the agent asks for', async t => {
  t.is(
    (await ask('initialize', { protocolVersion: '2025-03-26' })).result.protocolVersion,
    '2025-03-26',
  );
  t.is(
    (await ask('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion,
    '2025-11-25',
  );
  t.is(await handleMcpMessage({ method: 'notifications/initialized' }, tools, info), null);
  t.is((await ask('nothing')).error.code, -32601);
});

test('runs tools and reports what went wrong', async t => {
  t.is((await ask('tools/list')).result.tools.length, 3);
  t.deepEqual(await call('add', { a: 1 }), { content: [{ type: 'text', text: '{"sum":2}' }] });
  t.is((await call('look')).content[0].type, 'image');
  t.true((await call('fail')).isError);
  for (const args of [{}, { a: '1' }, { a: 1, b: 2 }, { a: 1, kind: 'z' }, []]) {
    t.true((await call('add', args)).isError, JSON.stringify(args));
  }
});

test('keeps passwords inside addresses away from agents', t => {
  const text = JSON.stringify({
    guest: 'https://vortexdq.com/studio/live/view.html#room/a&SECRET',
    alerts: 'http://127.0.0.1:17594/chat?key=SECRET',
    camera: 'srt://srt.vortexdq.com:8890?mode=caller&streamid=SECRET',
    ip: 'rtsp://admin:SECRET@192.168.1.5/live',
    streamKey: 'SECRET',
    key: 'SECRET',
    name: 'Webcam',
  });
  t.false(hideSecrets(text).includes('SECRET'), hideSecrets(text));
  t.is(JSON.parse(hideSecrets(text)).name, 'Webcam');
});

test('only answers programs on this computer that have the key', async t => {
  const server = new AgentServer(
    () => 'right',
    message => handleMcpMessage(message, tools, info),
  );
  const port = await server.start(0);
  const request = (headers: OutgoingHttpHeaders, body = '', path = '/mcp', method = 'POST') =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = httpRequest({ port, path, method, headers, host: '127.0.0.1' }, res => {
        let text = '';
        res.on('data', chunk => (text += chunk));
        res.on('end', () => resolve({ text, status: res.statusCode! }));
      });
      req.on('error', reject);
      req.end(body);
    });
  const key = { Authorization: 'Bearer right' };
  const ping = '{"jsonrpc":"2.0","id":1,"method":"ping"}';

  t.is((await request(key, ping)).status, 200);
  t.is((await request(key, '{"jsonrpc":"2.0","method":"notifications/initialized"}')).status, 202);
  t.is((await request({}, ping)).status, 401);
  t.is((await request({ Authorization: 'Bearer wrong' }, ping)).status, 401);
  t.is((await request({ ...key, Origin: 'https://example.com' }, ping)).status, 403);
  t.is((await request({ ...key, Host: 'evil.example' }, ping)).status, 403);
  t.is((await request(key, ping, '/other')).status, 404);
  t.is((await request(key, '', '/mcp', 'GET')).status, 405);
  t.is((await request(key, '{')).status, 400);
  server.stop();
});
