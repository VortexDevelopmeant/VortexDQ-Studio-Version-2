// WebRTC over HTTP (WHIP to send, WHEP to receive) against the VortexDQ media server.
// Shared by the guest page (join.js) and the feed viewer Studio loads as a source (view.js).
(function () {
  'use strict';

  function iceReady(pc) {
    return new Promise(function (resolve) {
      if (pc.iceGatheringState === 'complete') return resolve();
      var timer = setTimeout(resolve, 2500);
      pc.addEventListener('icegatheringstatechange', function () {
        if (pc.iceGatheringState !== 'complete') return;
        clearTimeout(timer);
        resolve();
      });
    });
  }

  // Resolves to a function that ends the session on the server.
  async function negotiate(pc, kind, stream, token) {
    await pc.setLocalDescription(await pc.createOffer());
    await iceReady(pc);
    var headers = { Authorization: 'Bearer ' + token };
    var response = await fetch('/studio/rtc/' + encodeURIComponent(stream) + '/' + kind, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/sdp' }, headers),
      body: pc.localDescription.sdp,
    });
    if (!response.ok) {
      var error = new Error('media server answered ' + response.status);
      error.status = response.status;
      throw error;
    }
    var session = response.headers.get('Location');
    await pc.setRemoteDescription({ type: 'answer', sdp: await response.text() });
    return function () {
      if (!session) return;
      var url = new URL(session, location.origin);
      if (url.origin !== location.origin) return;
      fetch(url.pathname, { method: 'DELETE', headers: headers, keepalive: true }).catch(function () {});
    };
  }

  // Keeps one connection up until stop() is called. `prepare` adds tracks to a new connection.
  function keepConnected(kind, stream, token, prepare, onState) {
    var stopped = false, pc = null, end = null, timer = 0, watchdog = 0, tries = 0;

    function close() {
      clearTimeout(watchdog);
      if (end) end();
      end = null;
      if (pc) { pc.onconnectionstatechange = null; pc.close(); }
      pc = null;
    }

    function retry(error) {
      if (stopped) return;
      close();
      onState('waiting', error);
      clearTimeout(timer);
      // Someone who has not started sending yet is a 404: ask again quickly.
      var delay = error && error.status === 404 ? 1500 : Math.min(10000, 1000 * Math.pow(1.6, tries++));
      timer = setTimeout(start, delay);
    }

    async function start() {
      if (stopped) return;
      var current = new RTCPeerConnection();
      pc = current;
      current.onconnectionstatechange = function () {
        if (pc !== current) return;
        if (current.connectionState === 'connected') { tries = 0; clearTimeout(watchdog); onState('live'); }
        if (current.connectionState === 'failed') retry(new Error('connection failed'));
        if (current.connectionState === 'disconnected') {
          clearTimeout(watchdog);
          watchdog = setTimeout(function () { retry(new Error('connection lost')); }, 4000);
        }
      };
      try {
        prepare(current);
        var ended = await negotiate(current, kind, stream, token);
        if (pc !== current) return ended();
        end = ended;
        if (current.connectionState !== 'connected') {
          clearTimeout(watchdog);
          watchdog = setTimeout(function () { retry(new Error('connection timed out')); }, 15000);
        }
      } catch (error) {
        if (pc === current) retry(error);
      }
    }

    start();
    return {
      stop: function () { stopped = true; clearTimeout(timer); close(); },
      connection: function () { return pc; },
    };
  }

  // audioOnly matters: with a video track that never gets a picture, the element would not play at all.
  function play(stream, token, video, onState, audioOnly) {
    return keepConnected('whep', stream, token, function (pc) {
      var media = new MediaStream();
      if (!audioOnly) pc.addTransceiver('video', { direction: 'recvonly' });
      pc.addTransceiver('audio', { direction: 'recvonly' });
      pc.ontrack = function (event) {
        media.addTrack(event.track);
        if (video.srcObject !== media) video.srcObject = media;
        video.play().catch(function () { onState('blocked'); });
      };
    }, onState);
  }

  // Every guest receives everyone else, so the load grows with each guest. The picture that is on
  // the stream stays sharp, guests who wait backstage send a small one.
  // Studio raises `level` (0 to 2) while the host's computer can't keep up.
  function videoQuality(guests, onAir, isScreen, level) {
    var quality;
    if (guests <= 1) quality = { height: 720, bitrate: 3000000, fps: 30 };
    else if (onAir) {
      quality = guests <= 3 ? { height: 720, bitrate: 2200000, fps: 30 }
        : guests <= 6 ? { height: 720, bitrate: 1500000, fps: 30 }
        : { height: 540, bitrate: 900000, fps: 30 };
    } else {
      quality = guests <= 3 ? { height: 480, bitrate: 900000, fps: 30 }
        : guests <= 6 ? { height: 360, bitrate: 500000, fps: 24 }
        : { height: 270, bitrate: 250000, fps: 15 };
    }
    if (level > 0) {
      var scale = level >= 2 ? 0.5 : 0.7;
      quality = {
        height: Math.max(180, Math.round(quality.height * scale)),
        bitrate: Math.max(150000, Math.round(quality.bitrate * scale)),
        fps: level >= 2 ? Math.min(quality.fps, 20) : quality.fps,
      };
    }
    // Text has to stay readable: keep all pixels and show fewer frames instead
    if (isScreen) quality = { height: 0, bitrate: Math.max(quality.bitrate, 1200000), fps: onAir || guests <= 1 ? 30 : 10 };
    return quality;
  }

  // Changes a running connection without a new negotiation, so the picture does not drop. Browsers
  // refuse a change while the last one is still running, so only the newest waits for its turn.
  function limitVideo(sender, quality) {
    sender.vdqWanted = quality;
    if (sender.vdqBusy) return;
    var parameters = sender.getParameters(), encoding = parameters.encodings && parameters.encodings[0];
    if (!encoding || !sender.track) return;
    var height = sender.track.getSettings().height || 720;
    encoding.maxBitrate = quality.bitrate;
    encoding.maxFramerate = quality.fps;
    encoding.scaleResolutionDownBy = quality.height ? Math.max(1, height / quality.height) : 1;
    sender.vdqBusy = true;
    sender.setParameters(parameters).catch(function () { /* old browser: stays as it was */ }).then(function () {
      sender.vdqBusy = false;
      if (sender.vdqWanted !== quality) limitVideo(sender, sender.vdqWanted);
    });
  }

  window.VdqRtc = { keepConnected: keepConnected, play: play, videoQuality: videoQuality, limitVideo: limitVideo };
})();
