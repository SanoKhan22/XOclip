# Putting XOclip on a server

When upgrading an installation from before the rename, change your existing app settings to the
`XOCLIP_` prefix. For SQLite, stop the app and back up the data folder before moving the existing
database to `xoclip.db`. Use SQLite's backup command for the move if a write-ahead log is present.
For an existing PostgreSQL volume, set `POSTGRES_USER` and `POSTGRES_DB` to the values it was
initialized with. The defaults below are for new installations.

XOclip runs as three containers on one Linux server: the app, PostgreSQL, and Caddy (which handles HTTPS).

## What you need

- A Linux server with Docker. Clipping is CPU work: plan on **8+ CPU cores, 16 GB RAM and 200+ GB of disk** if
  several people will use it. Transcription runs at roughly 10x real time per video on 4 cores.
- A domain name pointing at the server (an `A` record).
- An AI key (see "Choose your AI" in the README). Optional: a Google "Web application" OAuth client, and an SMTP
  service for emails.

## Steps

1. Copy this folder to the server (or `git clone` it there).
2. `cp .env.example .env` and fill it in: the AI lines, `XOCLIP_DOMAIN`, `POSTGRES_PASSWORD`, and
   `COMPOSE_PROFILES=own-https` if the server is XOclip's alone. Put key files, if you use files, in `./secrets/`.
3. `docker compose up -d --build`
   The first start downloads the speech model (about 480 MB) and creates the database tables.
4. Open `https://your-domain` and sign up. With Docker, accounts are on (`XOCLIP_ACCOUNTS=1`), so everyone signs in.
   Every new account is a normal user.
5. Make yourself an admin, on the server: `docker compose exec app python -m studio.admin grant you@example.com`
   The admin dashboard is then at `https://your-domain/admin`. It answers "not found" for everyone who is not an
   admin, and no page or web request can make someone an admin: only that command can.
6. Sign in as that admin, open **Settings, AI**, and add your AI key there (or put it in `.env`).

## Connecting YouTube, Instagram, Facebook and TikTok

People connect their accounts with one click in **Settings, Connected apps**: they press Connect, sign in on the
platform's own page, and come back. For that, the server needs one app registered with each platform. An admin can
do it right there: press **Set up** on a platform, follow the steps shown, and paste the app's id and secret (or put
them in `.env`, see `.env.example`). The redirect address to register is shown in the panel, with a Copy button.

- **YouTube** (Google Cloud): an OAuth client of type Web application, with YouTube Data API v3 turned on. Until
  Google verifies the app, people see a warning screen and uploads stay private.
- **Instagram** (Meta for Developers): a Business app with Instagram (API setup with Instagram login), scopes
  `instagram_business_basic`, `instagram_business_content_publish` and `instagram_business_manage_insights` (that
  last one is what lets XOclip read views and reach). Works with Creator and Business accounts. Until Meta reviews
  the app, only accounts added as testers can connect. Instagram fetches each clip from a one-hour signed link on
  your site, so the site needs a public https address.
- **Facebook** (Meta for Developers): a Business app with Facebook Login, scopes `pages_show_list`,
  `pages_manage_posts`, `pages_read_engagement` and `read_insights`. Clips are posted to a Facebook Page the person
  manages, so one sign-in can add several Pages. XOclip sends the clip straight to Facebook, so no public address
  is needed for this one. Until Meta reviews the app, only accounts added as testers can connect.
- **TikTok** (TikTok for Developers): an app with Login Kit and the Content Posting API, scope `user.info.profile`
  plus one of the two below. Two ways of getting a clip there, chosen in Settings, Connected apps, TikTok:
  - **Inbox** (the default, and what works straight away): the clip is uploaded to that account's TikTok **inbox**
    with the `video.upload` scope, and the person opens TikTok and finishes the post there. No review from TikTok
    is needed for posts to be public. Switch the Content Posting API product's **Upload** option on for this.
  - **Automatic** (needs the review): XOclip posts for them with `video.publish`, and needs **Direct Post** on in
    the app. Until TikTok audits the app, every post is private; XOclip does this by itself and says so on the
    account. Changing this switches what the sign-in asks TikTok for, so connect the account again afterwards.

Instagram, Facebook and TikTok only accept https redirect addresses.

If the Facebook app has a **Facebook Login for Business** configuration (a saved bundle of permissions), put its
id in `XOCLIP_FB_CONFIG_ID` (and `XOCLIP_FB_IG_CONFIG_ID` when Instagram has its own). The sign-in then asks for
that configuration instead of listing permissions, and Meta shows its own Page picker.

Both Meta apps also need a **Data Deletion Request URL**: `https://your-domain/data-deletion`. That page explains
how people delete their data, and the same address answers Meta's signed deletion requests by removing the
connections made with that account.

`XOCLIP_SECRET_KEY` (in `.env`) is the key that encrypts the posting sign-ins saved on disk. Set it once and keep
it: changing it means everyone has to connect their accounts again.

**Optional: Cloudflare R2 for Instagram's clips.** Instagram fetches each Reel from a public https link. By default
XOclip gives it a one-hour signed link to your own site. With `XOCLIP_R2_ACCOUNT_ID`, `XOCLIP_R2_BUCKET`,
`XOCLIP_R2_KEY_ID` and `XOCLIP_R2_SECRET` set, the clip is uploaded to the bucket and Instagram gets a signed link
that expires; the file is deleted once Instagram has it. The bucket can stay private. Make an R2 API token with
Object Read & Write on that bucket — nothing else is needed.

## Google setup (sign-in and YouTube)

In Google Cloud, create an OAuth client of type **Web application** with these redirect URIs:

- `https://your-domain/auth/google/callback`
- `https://your-domain/oauth/youtube/callback`

Enable **YouTube Data API v3** in the same project. Posting publicly to YouTube needs Google's API audit;
until then uploads from the API stay private.

## Email

Set the `XOCLIP_SMTP_*` lines and `XOCLIP_MAIL_FROM` to send password-reset and confirmation emails through any
SMTP service. On a public site also set `XOCLIP_VERIFY_EMAIL=1`, so people confirm their address before clipping.
Without SMTP on an HTTPS site, no reset emails can be sent.

## Good to know

- **Data**: everything lives in two Docker volumes, `pgdata` (accounts, AI usage) and `data` (videos, clips).
  Back both up. `docker compose exec db pg_dump -U xoclip xoclip > backup.sql` dumps the database.
- **Capacity**: `XOCLIP_JOB_WORKERS` is how many videos are processed at once; `XOCLIP_MAX_LIVE` is how many live
  streams are recorded at once. Raise them only as far as the CPU allows.
- **One server only**: jobs and live recordings run inside the app process. Do not start a second copy of the app
  against the same data.
- **YouTube downloads from data centres** are sometimes refused by YouTube ("confirm you're not a bot"). If links
  fail on the server but work at home, the server's address is the cause. XOclip then pauses YouTube links for a
  few minutes and says so; uploads and Twitch or Kick links keep working.
- **Updates**: `git pull && docker compose up -d --build`. A restart pauses videos in progress (they pick up
  where they stopped) and live recordings (clips already found are finished from the saved stream).
- **Open sign-up**: anyone who can reach the site can make an account and use your AI key. On a public address,
  keep the limits in `.env` sensible, or put the site behind your own access control.

## A server that already runs other sites

Leave `COMPOSE_PROFILES=own-https` out of `.env`. XOclip then listens only on `127.0.0.1:8765` and the web
server that is already there forwards the domain to it: see `deploy/nginx-xoclip.conf`, or
`deploy/docker-compose.traefik.yml` for Traefik.

## Cloudflare CDN in front

With the record proxied (orange cloud):

- Set `XOCLIP_CLIENT_IP_HEADER=CF-Connecting-IP` in `.env`, so rate limits see each visitor, not Cloudflare. The
  header is only believed for connections that really come from Cloudflare's address ranges.
- Images, videos and scripts under `/brand/` and `/assets/` are cached by Cloudflare automatically. Signed-in
  pages, clips and the API send `private` or `no-store` and are never cached by Cloudflare.
- Use SSL/TLS mode Full (strict) with a Cloudflare origin certificate in `secrets/` and
  `XOCLIP_CADDYFILE=Caddyfile.origin`.
- Cloudflare's standard plans refuse requests over 100 MB. XOclip sends big uploads in pieces
  (`XOCLIP_UPLOAD_PART_MB`, 40 by default), so large files still work.

## Speech to text on a graphics card

Optional. A second machine with an NVIDIA card can do most of the transcription much faster:
`deploy/gpu/docker-compose.yml` runs it, and `XOCLIP_ASR_URL` plus `XOCLIP_ASR_TOKEN` on the main server point
at it. Keep its port closed to the internet. If it is unreachable, the main server carries on with its own
processor.
