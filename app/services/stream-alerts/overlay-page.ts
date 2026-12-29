/**
 * The pages that are drawn on the stream, as browser sources. They get everything from
 * `OverlayServer` over one event stream. Names and messages come from strangers, so they are only
 * ever added as text.
 */
const STYLE = `
*{box-sizing:border-box;margin:0}
html,body{height:100%;overflow:hidden;background:transparent;color:#fff;font-family:"Segoe UI",system-ui,sans-serif}
#alert{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center;opacity:0;transform:translateY(24px);transition:opacity .35s ease-out,transform .35s cubic-bezier(.16,1,.3,1)}
#alert.on{opacity:1;transform:none}
#alert img{max-width:60%;max-height:55%;object-fit:contain}
#alert img[hidden]{display:none}
#text{font-size:44px;font-weight:700;line-height:1.2;text-shadow:0 2px 6px rgba(0,0,0,.75);overflow-wrap:anywhere}
#text b,.name{color:var(--accent)}
#note{font-size:26px;line-height:1.35;text-shadow:0 2px 6px rgba(0,0,0,.75);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
#chat{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:flex-end;gap:8px;padding:16px}
.line{font-size:22px;line-height:1.35;overflow-wrap:anywhere;text-shadow:0 1px 4px rgba(0,0,0,.85);animation:in .2s ease-out}
.name{font-weight:700;margin-right:8px}
.line img{height:1.35em;vertical-align:middle}
.logo{height:.85em;width:.85em;margin-right:8px;vertical-align:-.05em;filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))}
@keyframes in{from{opacity:0;transform:translateY(8px)}}
`;

const SCRIPT = `
(function () {
  var key = new URLSearchParams(location.search).get('key');
  var chat = document.getElementById('chat'), box = document.getElementById('alert');
  var LOGOS = {
    twitch: ['#a970ff', 'M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z'],
    youtube: ['#ff0000', 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z'],
    kick: ['#53fc18', 'M1.333 0h8v5.333H12V2.667h2.667V0h8v8H20v2.667h-2.667v2.666H20V16h2.667v8h-8v-2.667H12v-2.666H9.333V24h-8Z']
  };
  function logo(platform) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    var shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'logo');
    shape.setAttribute('fill', LOGOS[platform][0]); shape.setAttribute('d', LOGOS[platform][1]);
    svg.append(shape);
    return svg;
  }
  var timer = 0, player = null, audio = null;
  var source = new EventSource('/events?kind=' + (chat ? 'chat' : 'alerts') + '&key=' + key);
  function on(name, handler) { source.addEventListener(name, function (e) { handler(JSON.parse(e.data)); }); }

  on('look', function (d) { document.documentElement.style.setProperty('--accent', d.accent); });

  // A short two-note chime, for when no sound file is chosen
  function chime(volume) {
    audio = audio || new AudioContext();
    [[660, 0], [990, 0.13]].forEach(function (note) {
      var t = audio.currentTime + note[1], osc = audio.createOscillator(), gain = audio.createGain();
      osc.frequency.value = note[0];
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume * 0.4), t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      osc.connect(gain).connect(audio.destination);
      osc.start(t); osc.stop(t + 0.65);
    });
  }
  function hide() { clearTimeout(timer); box.classList.remove('on'); if (player) { player.pause(); player = null; } }

  if (box) {
    on('alert', function (d) {
      hide();
      var text = document.getElementById('text');
      text.replaceChildren.apply(text, d.parts.map(function (part) {
        var node = document.createElement(part.name ? 'b' : 'span');
        node.textContent = part.text;
        return node;
      }));
      document.getElementById('note').textContent = d.note;
      var image = document.getElementById('image');
      image.hidden = !d.image;
      if (d.image) image.src = d.image + '?key=' + key + '&v=' + d.id; else image.removeAttribute('src');
      if (d.volume > 0) {
        if (d.sound) {
          player = new Audio(d.sound + '?key=' + key + '&v=' + d.id);
          player.volume = d.volume;
          player.play().catch(function () {});
        } else chime(d.volume);
      }
      requestAnimationFrame(function () { box.classList.add('on'); });
      timer = setTimeout(hide, d.duration);
    });
    on('skip', hide);
  }

  if (chat) {
    on('chat', function (d) {
      var line = document.createElement('div'), name = document.createElement('span');
      line.className = 'line'; line.dataset.id = d.id; line.dataset.user = d.userId;
      name.className = 'name'; name.textContent = d.name;
      if (LOGOS.hasOwnProperty(d.platform)) line.append(logo(d.platform));
      line.append(name);
      d.parts.forEach(function (part) {
        if (part.emote || part.image) {
          var image = document.createElement('img');
          image.alt = part.text;
          image.src = part.image || 'https://static-cdn.jtvnw.net/emoticons/v2/' + encodeURIComponent(part.emote) + '/default/dark/2.0';
          line.append(image);
        } else line.append(part.text);
      });
      chat.append(line);
      while (chat.children.length > 30) chat.firstChild.remove();
    });
    // Messages that moderators remove have to go from the stream too
    on('chat-remove', function (d) {
      Array.from(chat.children).forEach(function (line) {
        if (d.all || line.dataset.id === d.id || line.dataset.user === d.userId) line.remove();
      });
    });
  }
})();
`;

export type TOverlayKind = 'alerts' | 'chat';

export function overlayPage(kind: TOverlayKind) {
  const body =
    kind === 'chat'
      ? '<div id="chat"></div>'
      : '<div id="alert"><img id="image" alt="" hidden><div id="text"></div><div id="note"></div></div>';
  return `<!doctype html><meta charset="utf-8"><title>VortexDQ ${kind}</title><style>${STYLE}</style>${body}<script src="/overlay.js"></script>`;
}

export const overlayScript = SCRIPT;
