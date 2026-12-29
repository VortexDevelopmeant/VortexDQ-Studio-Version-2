# Crash reports

When Studio crashes it asks the user whether to send a report (`app/util/crash-report.js`). This
service receives it. Reports are files in `/var/lib/vortex-crash`, the newest 500 are kept.

- `crash.py` goes to `/opt/vortex-crash/`, `vortex-crash.service` to `/etc/systemd/system/`
- `nginx.conf` goes to `/etc/nginx/snippets/vdq-studio-crash.conf`, included in the server block
- User: `useradd --system --no-create-home --shell /usr/sbin/nologin vxcrash`

`vortex-crashes` lists the reports and `vortex-crashes <id>` shows one. It is a script with:

    STATE_DIRECTORY=/var/lib/vortex-crash exec python3 -I -B /opt/vortex-crash/crash.py show "$@"
