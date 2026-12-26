// Keeps VortexDQ Studio up to date from https://vortexdq.com/projects/studio/, and tidies up
// after the old VortexDQ Studio (1.0.x, a different program with the same name).
//
// The feed is the latest.json that the server's publish.sh writes. The old app reads the same
// file, which is how its users arrive here, so its format has to stay as it is:
// available, version, file, size_bytes, sha256, notes.
//
// Everything that touches Electron or Windows is passed in, so this can be tested in plain Node.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DOWNLOAD_BASE = 'https://vortexdq.com/projects/studio/download/';
const MAX_FEED_BYTES = 64 * 1024;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;

// The AppId of the old app's Inno Setup installer, which installed for one user only.
const OLD_APP_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{7d746a19-6c38-4c52-87cd-edf2bac3439e}_is1';

/** @returns {number[] | null} four numbers, or null when this is not a plain version */
function parseVersion(value) {
  if (typeof value !== 'string' || !/^\d+(\.\d+){1,3}$/.test(value.trim())) return null;
  const parts = value.trim().split('.').map(Number);
  while (parts.length < 4) parts.push(0);
  return parts;
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 4; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

/**
 * Reads the feed's contents.
 * @returns the update to offer, or null when there is none
 * @throws when the feed offers something that must not be installed
 */
function readFeed(feed, currentVersion, base = DOWNLOAD_BASE) {
  if (!feed || feed.available !== true || !feed.file || !isNewer(feed.version, currentVersion)) {
    return null;
  }
  if (!/^[0-9a-f]{64}$/i.test(feed.sha256 || '')) throw new Error('The update has no checksum');

  const size = feed.size_bytes;
  if (!Number.isInteger(size) || size <= 0 || size > MAX_INSTALLER_BYTES) {
    throw new Error('The update has an invalid size');
  }
  // A plain file name only: never follow the feed to another folder or another site.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.exe$/.test(feed.file)) {
    throw new Error('The update has an invalid file name');
  }

  return {
    size,
    version: feed.version,
    notes: typeof feed.notes === 'string' ? feed.notes.trim().slice(0, 1000) : '',
    fileName: feed.file,
    url: new URL(feed.file, base).toString(),
    sha256: feed.sha256.toLowerCase(),
  };
}

async function checkForUpdate({ fetch, currentVersion, base = DOWNLOAD_BASE }) {
  const response = await fetch(new URL('latest.json', base).toString(), {
    headers: { 'Cache-Control': 'no-cache' },
    timeout: 15000,
    size: MAX_FEED_BYTES,
  });
  if (!response.ok) throw new Error(`The update feed answered ${response.status}`);
  return readFeed(await response.json(), currentVersion, base);
}

/**
 * Downloads the installer and checks its size and checksum. Returns where it was saved.
 * @param {{ fetch: Function, update: any, directory: string, onProgress?: (done: number) => void }} options
 */
async function downloadUpdate({ fetch, update, directory, onProgress }) {
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, update.fileName);
  const partial = `${target}.part`;
  const hash = crypto.createHash('sha256');
  const file = fs.createWriteStream(partial);
  const failed = new Promise((_, reject) => file.once('error', reject));
  failed.catch(() => {});

  try {
    const response = await fetch(update.url);
    if (!response.ok) throw new Error(`The download answered ${response.status}`);

    let received = 0;
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > update.size) throw new Error('The download is larger than expected');
      hash.update(chunk);
      if (!file.write(chunk)) {
        await Promise.race([new Promise(resolve => file.once('drain', resolve)), failed]);
      }
      if (onProgress) onProgress(received / update.size);
    }
    await Promise.race([new Promise(resolve => file.end(resolve)), failed]);

    if (received !== update.size) throw new Error('The download was incomplete');
    if (hash.digest('hex') !== update.sha256) {
      throw new Error('The download did not match its checksum');
    }
    fs.renameSync(partial, target);
    return target;
  } catch (e) {
    file.destroy();
    fs.rmSync(partial, { force: true });
    throw e;
  }
}

/**
 * Asks, downloads, asks again, then hands over to the installer. The second question is there
 * because the installer closes the app, and somebody may have gone live during the download.
 * Problems are logged and never stop the app.
 * @param options.askIn the window that asks the first question, if that is not the main window
 * @returns {Promise<'none' | 'offered' | 'failed'>} 'failed' when the check itself did not work
 */
async function offerUpdate(options) {
  const { fetch, currentVersion, directory, dialog, shell, window, quit, log } = options;
  let wanted = false;
  let found = false;
  try {
    const update = await checkForUpdate({ fetch, currentVersion });
    if (!update || window.isDestroyed()) return 'none';
    found = true;

    const offer = await dialog.showMessageBox(options.askIn || window, {
      type: 'info',
      title: 'VortexDQ Studio',
      message: `VortexDQ Studio ${update.version} is available`,
      detail: `${update.notes}\n\nYou can keep working while it downloads.`.trim(),
      buttons: ['Update', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (offer.response !== 0) return 'offered';
    wanted = true;

    const installer = await downloadUpdate({
      fetch,
      update,
      directory,
      onProgress: done => {
        if (!window.isDestroyed()) window.setProgressBar(done);
      },
    });
    if (window.isDestroyed()) return 'offered';
    window.setProgressBar(-1);

    const ready = await dialog.showMessageBox(window, {
      type: 'question',
      title: 'VortexDQ Studio',
      message: 'The update is ready to install',
      detail: 'VortexDQ Studio will close. If you are live or recording, stop first.',
      buttons: ['Close and install', 'Later'],
      defaultId: 1,
      cancelId: 1,
    });
    if (ready.response !== 0) return 'offered';

    // openPath goes through the Windows shell, which asks for administrator rights.
    const problem = await shell.openPath(installer);
    if (problem) throw new Error(problem);
    quit();
  } catch (e) {
    log('Update failed', e);
    if (wanted && !window.isDestroyed()) {
      window.setProgressBar(-1);
      dialog.showErrorBox(
        'The update did not work',
        'VortexDQ Studio could not be updated. You can download the new version from ' +
          'https://vortexdq.com/projects/studio/',
      );
    }
  }
  return found ? 'offered' : 'failed';
}

/** Finds the uninstaller in what `reg query` printed. */
function parseUninstaller(output) {
  const match = /^\s*UninstallString\s+REG_SZ\s+"?(.+?\\unins\d{3}\.exe)"?\s*$/im.exec(output);
  return match ? match[1] : null;
}

/**
 * Removes the old VortexDQ Studio. Called once this app is up and running, so that nobody is left
 * without a working app if this one cannot start on their computer. It runs as the user, because
 * the old app is registered for that user only. The old app's settings are left where they are.
 * @returns {Promise<boolean>} whether an old version was found and its uninstaller started
 */
async function removeOldApp({ execFile, exists = fs.existsSync, log, env = process.env }) {
  let output;
  try {
    const reg = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    output = await execFile(reg, ['query', OLD_APP_KEY, '/v', 'UninstallString']);
  } catch (e) {
    return false; // not installed
  }

  const uninstaller = parseUninstaller(output);
  if (!uninstaller || !exists(uninstaller)) return false;

  try {
    await execFile(uninstaller, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']);
    log('Removed the old VortexDQ Studio');
  } catch (e) {
    log('Could not remove the old VortexDQ Studio', e);
  }
  return true;
}

module.exports = {
  isNewer,
  readFeed,
  checkForUpdate,
  downloadUpdate,
  offerUpdate,
  parseUninstaller,
  removeOldApp,
};
