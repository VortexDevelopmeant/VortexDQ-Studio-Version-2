import test from 'ava';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hideTips } from '../../app/util/hide-tips';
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

class Part {
  constructor(public title: string | null, public parentElement: Part | null = null) {}
  getAttribute() {
    return this.title;
  }
  setAttribute(_name: string, title: string) {
    this.title = title;
  }
}

test('Stream Proof takes the hints away under the mouse, and gives them back', t => {
  const page = new EventEmitter();
  const root = new EventEmitter();
  let on = false;
  const listen = (from: EventEmitter) => (name: string, run: () => void) => from.on(name, run);
  hideTips(
    { addEventListener: listen(page), documentElement: { addEventListener: listen(root) } } as any,
    () => on,
  );
  const button = new Part('Settings');
  const icon = new Part(null, button);
  const other = new Part('Help');

  page.emit('mouseover', { target: icon });
  t.is(button.title, 'Settings');

  on = true;
  page.emit('mouseover', { target: icon });
  t.is(button.title, '');
  t.is(icon.title, null);

  page.emit('mouseover', { target: other });
  t.is(button.title, 'Settings');
  t.is(other.title, '');

  other.title = 'New help';
  root.emit('mouseleave');
  t.is(other.title, 'New help');
});
