#!/bin/bash
# Asks for the keys of the TikTok app and starts using them. Nothing you type is shown or logged.
# Run it again to change them, for example from the Sandbox keys to the real ones.
set -euo pipefail
FILE=/etc/vortex-tiktok/tiktok.env
echo "TikTok keys for VortexDQ Studio (paste with right-click or Ctrl+Shift+V, then Enter)"
read -rp "Client key: " key
read -rsp "Client secret (stays invisible): " secret; echo
read -rp "Has TikTok approved the app? (yes/no): " approved
key=$(tr -d '[:space:]' <<<"$key"); secret=$(tr -d '[:space:]' <<<"$secret")
[[ "$key" =~ ^[A-Za-z0-9_-]{8,64}$ ]] || { echo "That is not a client key. Nothing was changed."; exit 1; }
[[ "$secret" =~ ^[A-Za-z0-9_-]{16,128}$ ]] || { echo "That is not a client secret. Nothing was changed."; exit 1; }
[[ "$key" != "$secret" ]] || { echo "Those are the same. Nothing was changed."; exit 1; }
[[ "$approved" == yes ]] || approved=no
umask 077
printf 'TIKTOK_CLIENT_KEY=%s\nTIKTOK_CLIENT_SECRET=%s\nTIKTOK_APPROVED=%s\n' "$key" "$secret" "$approved" > "$FILE.new"
mv "$FILE.new" "$FILE"
systemctl restart vortex-tiktok
sleep 1
systemctl is-active --quiet vortex-tiktok && echo "Done. TikTok is ready in Studio." || echo "Saved, but the service did not start. Tell Claude."
