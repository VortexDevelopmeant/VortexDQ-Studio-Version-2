// Offers to send a report to VortexDQ after Studio crashed. Nothing is sent unless the user says so.
//
// The server part is in `server/crash`. Everything that touches Electron is passed in, so this can
// be tested in plain Node.

const https = require('https');
const os = require('os');

const REPORT_URL = 'https://vortexdq.com/agent09-api/api/v1/studio/crash';
const MAX_LOG = 60 * 1024;

const REDACTIONS = [
  // Addresses keep their host only: paths and parameters hold stream keys, tokens and names
  [/\b([a-z][a-z0-9+.-]*):\/\/(?:[^\s/@"'`]*@)?([^\s/?#"'`)\]}>,]+)[^\s"'`)\]}>,]*/gi, '$1://$2/...'],
  [/\b(Bearer|OAuth|Basic)\s+[^\s"',]+/gi, '$1 [removed]'],
  [
    /((?:token|secret|password|passwd|pass|authorization|cookie|streamname|stream_?key|api_?key|key|code|email|username|display_?name)["'\\]*\s*[:=]\s*["'\\]*)[^\s"'\\,;&}]+/gi,
    '$1[removed]',
  ],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/([\\/]+(?:Users|home)[\\/]+)[^\\/\r\n"'<>|:]+/gi, '$1[user]'],
  // Anything else that looks like a key
  [/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{24,}\b/gi, '[removed]'],
];

/** Takes keys, tokens, addresses and names out of a log */
function redact(text) {
  return REDACTIONS.reduce((result, [pattern, replacement]) => {
    return result.replace(pattern, replacement);
  }, text);
}

function buildReport({ reason, version, uptime, log }) {
  return {
    reason: redact(String(reason)).slice(0, 2000),
    version: String(version),
    system: `${os.platform()} ${os.release()} ${os.arch()}`,
    memory: `${Math.round(os.freemem() / 1048576)} of ${Math.round(os.totalmem() / 1048576)} MB free`,
    uptime: Math.round(uptime),
    log: redact(String(log)).slice(-MAX_LOG),
  };
}

/** @returns {Promise<string>} the number of the report */
function sendReport(report, url = REPORT_URL, client = https) {
  const body = JSON.stringify(report);
  return new Promise((resolve, reject) => {
    const request = client.request(
      url,
      {
        method: 'POST',
        headers: {
          'User-Agent': 'VortexDQ-Studio',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      response => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          if (text.length < 4096) text += chunk;
        });
        response.on('error', reject);
        response.on('end', () => {
          if (response.statusCode !== 201) {
            reject(new Error(`The server answered with ${response.statusCode}`));
            return;
          }
          try {
            resolve(String(JSON.parse(text).id));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    request.setTimeout(15000, () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
    request.end(body);
  });
}

/**
 * Handles the first crash. A crash often takes other parts of the app with it, which would each
 * ask again.
 *
 * @param {{
 *   ask: (options: object) => Promise<{ response: number }>,
 *   readLog: () => string,
 *   version: string,
 *   log: (message: string) => void,
 *   close: (restart: boolean) => void,
 *   send?: (report: object) => Promise<string>,
 * }} options
 */
function createCrashHandler({ ask, readLog, version, log, close, send = sendReport }) {
  const started = Date.now();
  let handled = false;

  return async function handleCrash(reason) {
    if (handled) return;
    handled = true;
    log(`Crash: ${reason}`);

    let restart = false;
    try {
      const { response } = await ask({
        type: 'error',
        title: 'VortexDQ Studio',
        message: 'VortexDQ Studio stopped working.',
        detail:
          'Do you want to send a report to VortexDQ, so it can be fixed? It holds the version of ' +
          "Studio and Windows, and the last part of Studio's log. Stream keys, passwords and names " +
          'are taken out first.',
        buttons: ['Send report and restart', 'Restart', 'Close'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      restart = response !== 2;

      if (response === 0) {
        const uptime = (Date.now() - started) / 1000;
        const id = await send(buildReport({ reason, version, uptime, log: readLog() }));
        log(`Crash report sent: ${id}`);
      }
    } catch (e) {
      log(`The crash report could not be sent: ${e.message}`);
    } finally {
      close(restart);
    }
  };
}

module.exports = { redact, buildReport, sendReport, createCrashHandler };
