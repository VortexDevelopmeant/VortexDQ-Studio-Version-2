import test from 'ava';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createStreamProof } from '../../app/util/stream-proof';

class Win extends EventEmitter {
  hidden = false;
  destroyed = false;
  isDestroyed() {
    return this.destroyed;
  }
  setContentProtection(on: boolean) {
    if (this.destroyed) throw new Error('Object has been destroyed');
    this.hidden = on;
  }
}

function setup(file: string) {
  const app = new EventEmitter();
  const windows: Win[] = [];
  const logs: string[] = [];
  const proof = createStreamProof({
    file,
    app,
    getWindows: () => windows,
    log: (m: string) => logs.push(m),
  } as any);
  const open = () => {
    const win = new Win();
    windows.push(win);
    app.emit('browser-window-created', {}, win);
    return win;
  };
  return { proof, open, logs };
}

test('Stream Proof hides every window, also new ones, and remembers it', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-proof-'));
  const file = path.join(folder, 'stream-proof.json');
  const { proof, open, logs } = setup(file);

  const first = open();
  const closed = open();
  closed.destroyed = true;
  t.false(proof.isOn());
  t.false(first.hidden);

  t.true(proof.set(true));
  t.true(first.hidden);
  t.true(open().hidden);

  first.hidden = false; // Windows forgot it
  first.emit('show');
  t.true(first.hidden);

  const restarted = setup(file);
  t.true(restarted.proof.isOn());
  const early = restarted.open();
  t.true(early.hidden);
  t.false(restarted.proof.set(false));
  early.emit('show');
  t.false(early.hidden);
  t.false(setup(file).proof.isOn());

  fs.writeFileSync(file, 'broken');
  t.false(setup(file).proof.isOn());
  t.deepEqual(logs, []);
  fs.rmSync(folder, { recursive: true });
});
