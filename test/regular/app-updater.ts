import test from 'ava';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import {
  isNewer,
  readFeed,
  downloadUpdate,
  offerUpdate,
  parseUninstaller,
  removeOldApp,
} from '../../app/util/app-updater';

const fetch = require('node-fetch');

const installer = crypto.randomBytes(300000);
const feed = {
  available: true,
  version: '1.23.0.0',
  file: 'VortexDQStudioSetup-1.23.0.0-x64.exe',
  size_bytes: installer.length,
  sha256: crypto.createHash('sha256').update(installer).digest('hex'),
  notes: 'New things',
};

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'app-updater-'));

test('compares three and four part versions', t => {
  t.true(isNewer('1.22.7.0', '1.22.6'));
  t.true(isNewer('1.22.10', '1.22.9'));
  t.false(isNewer('1.22.6.0', '1.22.6'));
  t.false(isNewer('1.0.5.6', '1.22.6'));
  t.false(isNewer('latest', '1.22.6'));
  t.false(isNewer('1.23.0-preview.1', '1.22.6'));
});

test('only accepts an installer from the download folder', t => {
  const url = readFeed(feed, '1.22.6')!.url;
  t.is(url, `https://vortexdq.com/projects/studio/download/${feed.file}`);
  t.is(readFeed(feed, '1.23.0'), null);
  t.is(readFeed({ ...feed, available: false }, '1.22.6'), null);
  for (const file of ['https://example.com/a.exe', '../a.exe', '//example.com/a.exe', 'a.bat']) {
    t.throws(() => readFeed({ ...feed, file }, '1.22.6'));
  }
  t.throws(() => readFeed({ ...feed, sha256: '' }, '1.22.6'));
  t.throws(() => readFeed({ ...feed, size_bytes: 0 }, '1.22.6'));
});

test('keeps a download only when its size and checksum match', async t => {
  const server = http.createServer((_, res) => res.end(installer)).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const update = readFeed(feed, '1.22.6', `http://127.0.0.1:${port}/`)!;
  const directory = tempDir();

  let progress = 0;
  const saved = await downloadUpdate({
    fetch,
    update,
    directory,
    onProgress: (done: number) => (progress = done),
  });
  t.deepEqual(fs.readFileSync(saved), installer);
  t.is(progress, 1);
  fs.unlinkSync(saved);

  const bad = [
    { ...update, sha256: '0'.repeat(64) },
    { ...update, size: 10 },
    { ...update, size: installer.length + 1 },
  ];
  for (const wrong of bad) {
    await t.throwsAsync(downloadUpdate({ fetch, directory, update: wrong }));
  }
  t.deepEqual(fs.readdirSync(directory), []);
  server.close();
});

test('installs only after both questions are answered with yes', async t => {
  async function run(answers: number[], content = installer) {
    const events: string[] = [];
    await offerUpdate({
      currentVersion: '1.22.6',
      directory: tempDir(),
      fetch: async (url: string) =>
        url.endsWith('latest.json')
          ? { ok: true, json: async () => feed }
          : { ok: true, body: [content] },
      dialog: {
        showMessageBox: async () => ({ response: answers.shift() }),
        showErrorBox: () => events.push('error'),
      },
      shell: {
        openPath: async (file: string) => {
          events.push(path.basename(file));
          return '';
        },
      },
      window: { isDestroyed: () => false, setProgressBar: () => {} },
      quit: () => events.push('quit'),
      log: () => {},
    });
    return events;
  }

  t.deepEqual(await run([0, 0]), [feed.file, 'quit']);
  t.deepEqual(await run([1]), []);
  t.deepEqual(await run([0, 1]), []);
  t.deepEqual(await run([0, 0], crypto.randomBytes(installer.length)), ['error']);
});

test('says what came of looking for an update', async t => {
  const asked: string[] = [];
  const look = (answer: () => object) =>
    offerUpdate({
      currentVersion: '1.22.6',
      directory: tempDir(),
      fetch: async () => answer(),
      dialog: {
        showMessageBox: async (parent: { name: string }) => {
          asked.push(parent.name);
          return { response: 1 };
        },
        showErrorBox: () => t.fail(),
      },
      shell: {},
      askIn: { name: 'settings' },
      window: { name: 'main', isDestroyed: () => false, setProgressBar: () => {} },
      quit: () => t.fail(),
      log: () => {},
    } as any);

  t.is(await look(() => ({ ok: true, json: async () => feed })), 'offered');
  t.deepEqual(asked, ['settings']);
  t.is(
    await look(() => ({ ok: true, json: async () => ({ ...feed, version: '1.22.6' }) })),
    'none',
  );
  t.is(await look(() => ({ ok: false, status: 500 })), 'failed');
});

test('removes the old VortexDQ Studio only when it is installed', async t => {
  const uninstaller =
    'C:\\Users\\Some One\\AppData\\Local\\Programs\\VortexDQ Studio\\unins000.exe';
  const output = `\r\nHKEY_CURRENT_USER\\Software\\X\r\n    UninstallString    REG_SZ    "${uninstaller}"\r\n\r\n`;
  t.is(parseUninstaller(output), uninstaller);
  t.is(parseUninstaller('    UninstallString    REG_SZ    C:\\Windows\\cmd.exe'), null);

  const calls: string[][] = [];
  const execFile = async (file: string, args: string[]) => {
    calls.push([file, ...args]);
    return output;
  };
  const log = () => {};
  t.true(await removeOldApp({ execFile, log, exists: () => true }));
  t.deepEqual(calls[1], [uninstaller, '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']);

  t.false(await removeOldApp({ execFile, log, exists: () => false }));
  const missing = async () => Promise.reject(new Error('not found'));
  t.false(await removeOldApp({ log, execFile: missing, exists: () => true }));
});
