// Stream Proof: keeps Studio's own windows out of screen shares, recordings and other programs that
// copy the screen. Windows leaves the windows out itself, so it does not matter which program asks.
//
// The main process keeps the setting, because it makes the windows: they are hidden from the moment
// they exist, also while Studio starts. Everything that touches Electron is passed in, so this can
// be tested in plain Node.

/* eslint-disable @typescript-eslint/no-implicit-any-catch -- plain JavaScript has no types */

const fs = require('fs');

function createStreamProof({ file, app, getWindows, log }) {
  let on = false;
  try {
    on = JSON.parse(fs.readFileSync(file, 'utf8')).on === true;
  } catch {
    // Never turned on
  }

  function apply(win) {
    try {
      if (!win.isDestroyed()) win.setContentProtection(on);
    } catch (e) {
      log(`Stream Proof: a window could not be changed: ${e}`);
    }
  }

  app.on('browser-window-created', (event, win) => {
    // Windows can forget it while a window is hidden
    win.on('show', () => on && apply(win));
    if (on) apply(win);
  });

  return {
    isOn: () => on,

    set(wanted) {
      on = wanted === true;
      getWindows().forEach(apply);
      try {
        fs.writeFileSync(file, JSON.stringify({ on }));
      } catch (e) {
        log(`Stream Proof: the setting could not be saved: ${e}`);
      }
      return on;
    },
  };
}

module.exports = { createStreamProof };
