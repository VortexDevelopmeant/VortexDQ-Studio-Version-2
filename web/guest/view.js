// Loaded by VortexDQ Studio as a browser source: /studio/live/view.html#<stream>&<read token>.
// The part after # never reaches a server. Stays transparent whenever there is no picture.
(function () {
  'use strict';
  var video = document.getElementById('feed');
  var session = null;

  function load() {
    if (session) session.stop();
    session = null;
    video.classList.remove('live');
    video.srcObject = null;
    var parts = location.hash.slice(1).split('&');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(parts[0]) || !parts[1]) return;
    session = window.VdqRtc.play(parts[0], parts[1], video, function (state) {
      video.classList.toggle('live', state === 'live');
    });
  }

  addEventListener('hashchange', load);
  addEventListener('pagehide', function () { if (session) session.stop(); });
  load();
})();
