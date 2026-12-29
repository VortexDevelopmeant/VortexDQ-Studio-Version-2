// Guest side of a VortexDQ Studio invite link: /studio/join#<host client id>.<invite code>.
//
// The code after # is never sent with the page request. It is exchanged for a relay token, the
// relay carries the request to the host's Studio, and once the host approves, the camera and
// microphone go to the media server over WebRTC. No account is needed.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var API = '/agent09-api/api/v1/relay/guest-token';
  var invite = /^#([A-Za-z0-9._:-]{1,128})\.([A-Za-z0-9_-]{43})$/.exec(location.hash);
  var host = invite && invite[1], code = invite && invite[2];
  // The host's own phone, used as a camera: starts with the camera on the back and hears nobody
  var isCamera = new URLSearchParams(location.search).has('camera');
  var facing = isCamera ? 'environment' : '';

  var state = 'setup'; // setup, asking, live, ended
  var local = { video: null, audio: null, screen: null };
  var camOn = true, micOn = true, onAir = false, pictureLevel = 0;
  var publisher = null, published = '', feeds = {};
  var socket = null, socketTimer = 0, askTimer = 0, refreshTimer = 0, tries = 0;
  var requestId = '', clientId = '';

  function status(text, isError) {
    $('status').textContent = text;
    $('status').classList.toggle('error', !!isError);
  }

  function randomId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) {
      return b.toString(16).padStart(2, '0');
    }).join('');
  }

  // An invite belongs to the first guest who uses it, so a reload must come back as that guest.
  function guestId() {
    var key = 'vdq-guest-' + code.slice(0, 12);
    try {
      var saved = localStorage.getItem(key);
      if (saved) return saved;
      saved = 'guest-' + randomId();
      localStorage.setItem(key, saved);
      return saved;
    } catch (e) { return 'guest-' + randomId(); }
  }

  /* ---------- camera and microphone ---------- */

  // Stands in for a camera that is off or missing, so the show always gets a picture.
  var card = document.createElement('canvas');
  card.width = 1280; card.height = 720;
  var cardTrack = card.captureStream(5).getVideoTracks()[0];
  function drawCard() {
    var g = card.getContext('2d'), name = $('name').value.trim() || 'Guest';
    g.fillStyle = '#19191b'; g.fillRect(0, 0, 1280, 720);
    g.fillStyle = '#ededed'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '600 84px "Chakra Petch", sans-serif';
    g.fillText(name, 640, 360, 1100);
  }
  setInterval(drawCard, 250);
  drawCard();

  var audioContext = null, silence = null;
  function silentTrack() {
    audioContext = audioContext || new AudioContext();
    if (!silence) silence = audioContext.createMediaStreamDestination().stream.getAudioTracks()[0];
    return silence;
  }

  function outgoingVideo() { return local.screen || (camOn && local.video) || cardTrack; }
  function outgoingAudio() { return local.audio || silentTrack(); }

  function applyTracks() {
    if (local.audio) local.audio.enabled = micOn;
    var track = outgoingVideo();
    $('preview').srcObject = new MediaStream([track]);
    document.querySelector('.self').classList.toggle('mirror', track === local.video && facing !== 'environment');
    var pc = publisher && publisher.connection();
    if (pc) pc.getSenders().forEach(function (sender) {
      var next = sender.vdqKind === 'video' ? outgoingVideo() : outgoingAudio();
      if (sender.track !== next) sender.replaceTrack(next).then(tuneQuality, function () {});
    });
    $('mic').textContent = micOn ? 'Mute mic' : 'Unmute mic';
    $('mic').setAttribute('aria-pressed', micOn);
    $('mic').disabled = !local.audio;
    $('cam').textContent = camOn ? 'Turn camera off' : 'Turn camera on';
    $('cam').setAttribute('aria-pressed', camOn);
    $('cam').disabled = !local.video;
    $('screen').textContent = local.screen ? 'Stop sharing' : 'Share screen';
    $('screen').setAttribute('aria-pressed', !!local.screen);
  }

  async function capture(kind, deviceId) {
    var wanted = kind === 'video'
      ? { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
      : { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (deviceId) wanted.deviceId = { exact: deviceId };
    else if (kind === 'video' && facing) wanted.facingMode = { ideal: facing };
    // Release the old device first: some cameras cannot be opened twice.
    if (local[kind]) { local[kind].stop(); local[kind] = null; }
    var request = {}; request[kind] = wanted;
    try {
      var stream = await navigator.mediaDevices.getUserMedia(request);
      var track = stream.getTracks()[0];
      local[kind] = track;
      track.onended = function () { if (local[kind] === track) { local[kind] = null; applyTracks(); } };
      if (kind === 'audio') meter(stream);
      return null;
    } catch (error) { return error; }
  }

  async function listDevices() {
    var devices = await navigator.mediaDevices.enumerateDevices();
    [['camera', 'videoinput', 'video', 'No camera'], ['microphone', 'audioinput', 'audio', 'No microphone']].forEach(function (row) {
      var select = $(row[0]);
      var found = devices.filter(function (d) { return d.kind === row[1] && d.deviceId; });
      select.replaceChildren.apply(select, found.map(function (d, i) {
        return new Option(d.label || row[0] + ' ' + (i + 1), d.deviceId);
      }));
      if (!found.length) select.add(new Option(row[3], ''));
      select.disabled = !found.length;
      if (local[row[2]]) select.value = local[row[2]].getSettings().deviceId || select.value;
    });
  }

  var meterSource = null;
  function meter(stream) {
    audioContext = audioContext || new AudioContext();
    if (meterSource) meterSource.disconnect();
    meterSource = audioContext.createMediaStreamSource(stream);
    var analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    meterSource.connect(analyser);
    var data = new Uint8Array(analyser.fftSize), source = meterSource;
    var timer = setInterval(function () {
      if (source !== meterSource) return clearInterval(timer);
      analyser.getByteTimeDomainData(data);
      var peak = 0;
      data.forEach(function (v) { peak = Math.max(peak, Math.abs(v - 128) / 128); });
      $('level').style.transform = 'scaleX(' + Math.min(1, peak * 1.6) + ')';
    }, 80);
  }

  async function setUpDevices() {
    if (!navigator.mediaDevices) return status('This browser cannot use a camera or microphone. Open the link in Chrome, Edge, Firefox or Safari.', true);
    var problems = [await capture('video'), await capture('audio')];
    await listDevices();
    applyTracks();
    if (state !== 'setup') return;
    var denied = problems.some(function (e) { return e && e.name === 'NotAllowedError'; });
    if (denied) status('The camera or microphone is blocked. Allow it from the address bar and reload, or join without it.', true);
    else if (problems[1]) status('No microphone could be opened. You can still join, but nobody will hear you.', true);
  }

  /* ---------- how much happens on the shared screen ---------- */

  // The host's auto director shows the screen where most is going on. It only gets a number, the
  // comparing is done here.
  var ACTIVITY_WIDTH = 32, ACTIVITY_HEIGHT = 18;
  var small = document.createElement('canvas');
  small.width = ACTIVITY_WIDTH; small.height = ACTIVITY_HEIGHT;
  var smallContext = small.getContext('2d', { willReadFrequently: true });
  var lastPicture = null, lastTrack = null, motion = 0, measuring = false;

  async function takePicture(track) {
    // Also works while this page is in the background, which it is for someone who plays a game
    if (window.ImageCapture) {
      var frame = await new ImageCapture(track).grabFrame();
      smallContext.drawImage(frame, 0, 0, ACTIVITY_WIDTH, ACTIVITY_HEIGHT);
      frame.close();
    } else {
      smallContext.drawImage($('preview'), 0, 0, ACTIVITY_WIDTH, ACTIVITY_HEIGHT);
    }
    return smallContext.getImageData(0, 0, ACTIVITY_WIDTH, ACTIVITY_HEIGHT).data;
  }

  async function measure() {
    var track = local.screen;
    if (measuring || !track || state !== 'live') return;
    measuring = true;
    try {
      // A screen that stands still may not give a frame at all
      var picture = await Promise.race([
        takePicture(track),
        new Promise(function (resolve) { setTimeout(resolve, 900, null); }),
      ]);
      var now = 0;
      if (picture && lastPicture && lastTrack === track) {
        for (var i = 0; i < picture.length; i += 4) {
          now += Math.abs(picture[i] - lastPicture[i]) + Math.abs(picture[i + 1] - lastPicture[i + 1]) + Math.abs(picture[i + 2] - lastPicture[i + 2]);
        }
        now /= (picture.length / 4) * 765;
      }
      if (picture) lastPicture = picture;
      lastTrack = track;
      motion = motion * 0.4 + now * 0.6;
    } catch (error) { motion = 0; }
    measuring = false;
  }

  setInterval(measure, 1000);
  setInterval(function () {
    if (state !== 'live' || isCamera) return;
    send({ event: 'guest_activity', screen: !!local.screen, motion: local.screen ? Math.round(motion * 1000) / 1000 : 0 });
  }, 2000);

  /* ---------- relay ---------- */

  function send(data) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'control', to: host, id: randomId(), data: data }));
  }

  async function fetchToken() {
    var response = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code, clientId: clientId }),
    });
    var body = await response.json().catch(function () { return {}; });
    if (response.ok && body.token) return body;
    var error = new Error(body.message || 'The invite could not be checked (' + response.status + ').');
    error.final = response.status >= 400 && response.status < 500 && response.status !== 429;
    throw error;
  }

  function ask() {
    clearTimeout(askTimer);
    requestId = randomId();
    send({ event: 'invite_request', version: 1, request_id: requestId, code: code, display_name: $('name').value.trim(), client: 'web' });
  }

  async function connect() {
    clearTimeout(socketTimer);
    var credential;
    try { credential = await fetchToken(); } catch (error) {
      if (error.final) return finish(error.message, true);
      return reconnect();
    }
    if (state === 'ended' || state === 'setup') return;
    var current = new WebSocket('wss://' + location.host + '/studio/relay', ['vdq-relay', credential.token]);
    socket = current;
    current.onmessage = function (event) { if (socket === current) receive(JSON.parse(event.data)); };
    current.onclose = function () { if (socket === current) { socket = null; reconnect(); } };
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, Math.max(30000, new Date(credential.expiresAt) - Date.now() - 300000));
  }

  async function refresh() {
    try {
      var credential = await fetchToken();
      if (socket) socket.send(JSON.stringify({ type: 'refresh', id: randomId(), token: credential.token }));
      refreshTimer = setTimeout(refresh, Math.max(30000, new Date(credential.expiresAt) - Date.now() - 300000));
    } catch (error) { if (!error.final) refreshTimer = setTimeout(refresh, 30000); }
  }

  function reconnect() {
    if (state === 'ended' || state === 'setup') return;
    if (state === 'asking') status('Connecting...');
    clearTimeout(socketTimer);
    socketTimer = setTimeout(connect, Math.min(15000, 1000 * Math.pow(1.7, tries++)));
  }

  function receive(message) {
    if (message.type === 'welcome') { tries = 0; return ask(); }
    if (message.type === 'error' && message.code === 'peer_not_found') {
      if (state === 'asking') status('The host is not in Studio yet. Keep this page open, you will be let in from here.');
      clearTimeout(askTimer);
      askTimer = setTimeout(ask, 4000);
      return;
    }
    if (message.type !== 'control' || message.from !== host) return;
    var data = message.data || {};
    if (data.event === 'invite_pending' && state === 'asking') status('Waiting for the host to let you in.');
    if (data.event === 'invite_response' && data.request_id === requestId && data.status === 'rejected') {
      finish(data.message || 'The host declined your request.', true);
    }
    if (data.event === 'web_grant') goLive(data);
    if (data.event === 'feeds' && state === 'live' && !isCamera) showFeeds(data.feeds);
    if (data.event === 'on_air' && state === 'live') tally(!!data.visible);
    if (data.event === 'picture_level' && state === 'live') { pictureLevel = Number(data.level) || 0; tuneQuality(); }
    if (data.event === 'guest_removed') finish('The host ended your visit. Thanks for joining.');
  }

  /* ---------- show ---------- */

  function tuneQuality() {
    var pc = publisher && publisher.connection();
    if (!pc) return;
    var others = Object.keys(feeds).filter(function (stream) { return !feeds[stream].audioOnly; }).length;
    var quality = window.VdqRtc.videoQuality(others + 1, onAir, !!local.screen, pictureLevel);
    pc.getSenders().forEach(function (sender) {
      if (sender.vdqKind === 'video') window.VdqRtc.limitVideo(sender, quality);
    });
  }

  function goLive(grant) {
    if (state === 'ended' || state === 'setup' || !grant.publish) return;
    var again = state === 'live';
    state = 'live';
    $('form').hidden = true;
    $('leave').hidden = false;
    $('title').textContent = 'You are in';
    pictureLevel = Number(grant.picture_level) || 0;
    tally(!!grant.visible);
    if (isCamera) { $('title').textContent = 'This phone is a camera'; keepAwake(); } else showFeeds(grant.feeds);
    // Same address: only the feeds changed, or this page asked again after a reconnect
    if (again && publisher && grant.publish.stream === published) return;
    if (publisher) publisher.stop();
    published = grant.publish.stream;
    publisher = window.VdqRtc.keepConnected('whip', grant.publish.stream, grant.publish.token, function (pc) {
      var stream = new MediaStream();
      ['video', 'audio'].forEach(function (kind) {
        var transceiver = pc.addTransceiver(kind === 'video' ? outgoingVideo() : outgoingAudio(), {
          direction: 'sendonly', streams: [stream],
          sendEncodings: kind === 'video' ? [{ maxBitrate: 3000000 }] : [{ maxBitrate: 96000 }],
        });
        transceiver.sender.vdqKind = kind;
      });
    }, function (now, error) {
      if (state !== 'live') return;
      if (now === 'live') {
        tuneQuality();
        status(isCamera
          ? 'Connected. Keep this page open and the screen on.'
          : 'The host sees and hears you. The light at the top turns red when you are on the stream.');
        send({ event: 'guest_status', state: 'live', detail: '' });
      } else {
        status('Connecting your camera...');
        send({ event: 'guest_status', state: 'reconnecting', detail: String((error && error.message) || '').slice(0, 200) });
      }
    });
  }

  function tally(visible) {
    onAir = visible;
    tuneQuality();
    $('tally').hidden = false;
    $('tally').classList.toggle('onair', onAir);
    $('tally-text').textContent = onAir ? 'On stream' : 'Backstage';
  }

  function showFeeds(list) {
    var wanted = {};
    (Array.isArray(list) ? list : []).slice(0, 16).forEach(function (feed) {
      if (feed && /^[A-Za-z0-9_-]{1,64}$/.test(feed.stream) && typeof feed.token === 'string') wanted[feed.stream] = feed;
    });
    Object.keys(feeds).forEach(function (stream) {
      if (wanted[stream]) return;
      feeds[stream].session.stop();
      feeds[stream].tile.remove();
      delete feeds[stream];
    });
    Object.keys(wanted).forEach(function (stream) {
      if (feeds[stream]) return;
      var tile = document.createElement('figure'), video = document.createElement('video'), caption = document.createElement('figcaption');
      tile.className = 'tile' + (wanted[stream].audioOnly ? ' audio' : '');
      video.autoplay = true; video.playsInline = true;
      caption.textContent = String(wanted[stream].name || 'Guest').slice(0, 80);
      tile.append(video, caption);
      $('tiles').append(tile);
      feeds[stream] = { tile: tile, audioOnly: !!wanted[stream].audioOnly, session: window.VdqRtc.play(stream, wanted[stream].token, video, function (now) {
        if (now === 'blocked') $('sound').hidden = false;
      }, !!wanted[stream].audioOnly) };
    });
    tuneQuality();
  }

  function finish(text, isError) {
    state = 'ended';
    [socketTimer, askTimer, refreshTimer].forEach(clearTimeout);
    if (publisher) publisher.stop();
    publisher = null;
    letSleep();
    showFeeds([]);
    if (socket) { var old = socket; socket = null; old.close(); }
    $('tally').hidden = true;
    $('leave').hidden = true;
    $('form').hidden = false;
    $('join').disabled = false;
    $('join').textContent = isCamera ? 'Connect again' : 'Ask again';
    $('title').textContent = isError ? 'You are not in' : 'You left the show';
    status(text, isError);
  }

  /* ---------- phone as a camera ---------- */

  var awake = null;
  // A phone that locks its screen stops the camera
  function keepAwake() {
    if (!isCamera || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(function (lock) { awake = lock; }, function () {});
  }

  function letSleep() {
    if (awake) awake.release().catch(function () {});
    awake = null;
  }

  // Coming back from another app: phones stop the camera in the background
  async function wakeUp() {
    if (document.visibilityState !== 'visible' || state !== 'live') return;
    keepAwake();
    if (!local.video || local.video.readyState === 'ended') await capture('video');
    if (!local.audio || local.audio.readyState === 'ended') await capture('audio');
    applyTracks();
  }

  function setUpCamera() {
    document.body.classList.add('camera');
    document.title = 'Phone camera | VortexDQ Studio';
    $('title').textContent = 'Use this phone as a camera';
    $('name').value = 'Phone';
    $('join').textContent = 'Connect';
    $('flip').hidden = false;
    $('screen').hidden = true;
    status('Hold the phone sideways, check the picture, then press Connect.');
    document.querySelector('.hint').textContent = 'If the phone locks or you open another app, the picture stops until you come back.';
    $('flip').addEventListener('click', async function () {
      facing = facing === 'environment' ? 'user' : 'environment';
      await capture('video');
      await listDevices();
      applyTracks();
    });
    document.addEventListener('visibilitychange', wakeUp);
  }

  /* ---------- controls ---------- */

  $('form').addEventListener('submit', function (event) {
    event.preventDefault();
    if (!$('name').value.trim() || state === 'asking' || state === 'live') return;
    try { localStorage.setItem('vdq-guest-name', $('name').value.trim()); } catch (e) {}
    state = 'asking';
    tries = 0;
    $('join').disabled = true;
    $('title').textContent = 'Join the show';
    if (audioContext) audioContext.resume();
    status('Connecting...');
    connect();
  });
  $('name').addEventListener('input', function () { $('self-name').textContent = $('name').value.trim() || 'You'; });
  $('camera').addEventListener('change', async function () { await capture('video', this.value); applyTracks(); });
  $('microphone').addEventListener('change', async function () { await capture('audio', this.value); applyTracks(); });
  $('mic').addEventListener('click', function () { micOn = !micOn; applyTracks(); });
  $('cam').addEventListener('click', function () { camOn = !camOn; applyTracks(); });
  $('screen').addEventListener('click', async function () {
    if (local.screen) { local.screen.stop(); local.screen = null; return applyTracks(); }
    try {
      var track = (await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 } })).getVideoTracks()[0];
      track.onended = function () { if (local.screen === track) { local.screen = null; applyTracks(); } };
      local.screen = track;
      applyTracks();
    } catch (e) { /* the guest closed the picker */ }
  });
  $('leave').addEventListener('click', function () {
    send({ event: 'guest_left' });
    setTimeout(function () { finish('You can ask to join again with the same link.'); }, 150);
  });
  $('sound').addEventListener('click', function () {
    document.querySelectorAll('.tile:not(.self) video').forEach(function (v) { v.play().catch(function () {}); });
    $('sound').hidden = true;
  });
  addEventListener('hashchange', function () { location.reload(); });
  addEventListener('pagehide', function () { if (publisher) publisher.stop(); });

  try { $('name').value = localStorage.getItem('vdq-guest-name') || ''; } catch (e) {}
  $('self-name').textContent = $('name').value.trim() || 'You';
  $('screen').hidden = !(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  if (!invite) {
    $('form').hidden = true;
    $('title').textContent = 'This link is incomplete';
    status('Ask the host to send you the invite link again, and open the whole link.', true);
    return;
  }
  if (isCamera) setUpCamera();
  clientId = guestId();
  setUpDevices();
})();
