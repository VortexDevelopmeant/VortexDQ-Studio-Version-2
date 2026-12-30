# TikTok sign-in

Studio sends finished clips to the drafts of the user's own TikTok account. The clip goes from the
computer straight to TikTok. This service only finishes the sign-in, because TikTok wants a secret for it.

- App at TikTok: products Login Kit and Content Posting API, scopes `user.info.basic` and `video.upload`,
  redirect address (Desktop) `http://localhost:17595/callback/`.
- Files: `/opt/vortex-tiktok/tiktok.py`, `/etc/vortex-tiktok/tiktok.env` (root only), `vortex-tiktok.service`,
  and `nginx.conf` in the vortexdq.com server block.
- Keys: `bash /opt/vortex-tiktok/setup.sh`. The Sandbox of TikTok has keys of its own, which only work for
  the target users in it. Studio asks the server for the client key, so changing it needs no new version.
- Test: `python3 test_tiktok.py`
