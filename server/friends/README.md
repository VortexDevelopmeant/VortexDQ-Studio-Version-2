# VortexDQ Studio friends

The friends list in Studio's profile menu. One Python 3 file, no packages. It stores a random code,
display names and who is friends with whom in SQLite. No email addresses or tokens are stored.

## Install

1. `useradd --system --no-create-home --shell /usr/sbin/nologin vxfriends`
2. Copy `friends.py` to `/opt/vortex-friends/` and the unit to `/etc/systemd/system/`
3. `systemctl daemon-reload && systemctl enable --now vortex-friends`
4. Copy `nginx.conf` to `/etc/nginx/snippets/vdq-studio-friends.conf`, include it in the
   vortexdq.com server block, then `nginx -t && systemctl reload nginx`

Test: `python3 -I server/friends/test_friends.py`
