# Kick for VortexDQ Studio

Finishes the Kick sign-in, which needs a secret, and passes chat and events of a channel on to its
own Studio. One Python 3 file, no packages. It stores nothing: tokens and messages only pass
through.

## Install

1. Register an app at Kick (Settings, Developer) with the redirect address
   `http://localhost:17595/callback` and the webhook address `https://vortexdq.com/studio/kick/webhook`
2. Put `KICK_CLIENT_ID=` and `KICK_CLIENT_SECRET=` in `/etc/vortex-kick/kick.env`, mode 600
3. Set `KICK_CLIENT_ID` in `app/services/platform-auth/clients.ts`. Until then Studio does not offer
   to connect Kick.
4. `useradd --system --no-create-home --shell /usr/sbin/nologin vxkick`
5. Copy `kick.py` to `/opt/vortex-kick/` and the unit to `/etc/systemd/system/`
6. `systemctl daemon-reload && systemctl enable --now vortex-kick`
7. Copy `nginx.conf` to `/etc/nginx/snippets/vdq-studio-kick.conf`, include it in the vortexdq.com
   server block, then `nginx -t && systemctl reload nginx`

Test: `python3 -I server/kick/test_kick.py`
