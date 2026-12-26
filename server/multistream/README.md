# VortexDQ multistream

Studio sends one stream to the media server (MediaMTX). This service copies it to every platform
the user picked, without re-encoding. It needs nothing besides Python 3.

- `multistream.py`: the API, limits and supervision. One process.
- `push.py`: one short-lived process per destination. A small RTMP client that checks certificates.

Stream keys arrive over HTTPS, stay in memory, and are dropped when the stream ends. They are never
written to disk or a log, and are not in the process list. Restarting the service ends running
multistreams, so do that when nobody is live (`curl -s 127.0.0.1:9997/v3/paths/list`).

## Install

1. User: `useradd --system --no-create-home --shell /usr/sbin/nologin vxmultistream`
2. Copy both `.py` files to `/opt/vortex-multistream/` and the unit to `/etc/systemd/system/`
3. `systemctl daemon-reload && systemctl enable --now vortex-multistream`
4. Copy `nginx.conf` to `/etc/nginx/snippets/vdq-studio-multistream.conf`, include it in the
   vortexdq.com server block, then `nginx -t && systemctl reload nginx`

## Limits

Set with `systemctl edit vortex-multistream`, for example `Environment=MULTISTREAM_DAILY_GB=300`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MULTISTREAM_MAX_TARGETS` | 4 | destinations per output (Dual Output has two) |
| `MULTISTREAM_MAX_TOTAL_TARGETS` | 24 | destinations of everyone together |
| `MULTISTREAM_MAX_KBPS` | 10000 | highest bitrate |
| `MULTISTREAM_DAILY_GB` | 150 | sent to platforms per user per day (UTC) |
| `MULTISTREAM_HOSTS` | platforms | domains that streams may go to |

Bandwidth out is the bitrate times the number of destinations: 24 destinations at 6 Mbps is about
150 Mbps.
