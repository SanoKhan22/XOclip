"""Each user's connected social accounts and personal settings (alerts, posting pause).

Stored under users/<user>/accounts. People connect YouTube, Instagram and TikTok with one click: they sign in on the
platform's own page and come back. For that, whoever runs the server registers one app with each platform once
(its id and secret), in .env or in the dashboard (Settings, Connected apps, Set up). Those belong to the server,
never to users."""
import base64
import hashlib
import hmac
import json
import re
import secrets
import threading
import time
from pathlib import Path
from urllib.parse import urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken

from . import config, ctx, r2

_lock = threading.RLock()
_states: dict = {}   # one-time values for the connect redirects: state -> (user id, when, platform)

SECRET_KEYS = ("discord_webhook", "telegram_token")
SETTING_DEFAULTS = {"discord_webhook": "", "telegram_token": "", "telegram_chat": "", "paused": False,
                    "digest_hour": 8, "last_digest": "", "tour_done": False,
                    # "inbox": XOclip puts the clip in the person's TikTok inbox and they finish it in the app.
                    # "auto": XOclip posts it for them, which TikTok only allows once it has reviewed the app.
                    "tt_mode": "inbox"}

YT_SCOPES = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly"
IG = "https://graph.instagram.com"
IG_UPLOAD = "https://rupload.facebook.com/ig-api-upload/v21.0"
IG_SCOPES = "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights"
TT = "https://open.tiktokapis.com/v2"
TT_LOGIN_SCOPE = "user.info.profile"      # TikTok renamed user.info.basic
TT_SCOPES = TT_LOGIN_SCOPE + ",video.publish"
FB = "https://graph.facebook.com/v25.0"
FB_VIDEO = "https://graph-video.facebook.com/v25.0"
FB_SCOPES = "pages_show_list,pages_manage_posts,pages_read_engagement,read_insights"
# Instagram can also be reached through the Facebook app itself: the same sign-in that manages a Page can post to
# the Instagram professional account linked to it. That is the way round every other scheduling tool takes, and it
# needs no separate Instagram app.
IG_VIA_FB_SCOPES = "pages_show_list,pages_read_engagement,instagram_basic,instagram_content_publish"
PLATFORM_NAMES = {"youtube": "YouTube", "instagram": "Instagram", "facebook": "Facebook", "tiktok": "TikTok"}


def _dir() -> Path:
    d = config.user_dir(ctx.uid()) / "accounts"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _read(name, default):
    f = _dir() / name
    if not f.exists():
        return default
    try:
        return json.loads(f.read_text(encoding="utf-8"))
    except ValueError:
        return default


def _write(name, data):
    with _lock:
        d = _dir()
        tmp = d / (name + ".tmp")
        tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
        try:
            tmp.chmod(0o600)                 # these hold posting tokens: readable by the app only
        except OSError:
            pass
        tmp.replace(d / name)
        if name == "settings.json":
            _settings_mem[ctx.uid()] = {**SETTING_DEFAULTS, **data}
    ctx.bump()


# ------------------------------------------------------------------ sign-ins on disk
# A posting token is the key to someone's channel, so it is encrypted in the file it is saved in: a backup, a
# copied folder or another program on the machine cannot use it. The key comes from XOCLIP_SECRET_KEY, or else
# from a file only the app can read. Sign-ins saved before this was added keep working, and are encrypted as soon
# as the account is saved again.
TOKEN_FIELDS = ("token", "access_token", "refresh_token")
_seal_cache: dict = {}


def _seal_key() -> bytes:
    given = (config.env("XOCLIP_SECRET_KEY") or "").strip()
    if given:
        return base64.urlsafe_b64encode(hashlib.sha256(given.encode()).digest())
    f = config.DATA_DIR / "tokens.key"
    if not f.exists():
        with _lock:
            if not f.exists():
                f.write_bytes(Fernet.generate_key())
                try:
                    f.chmod(0o600)
                except OSError:
                    pass
    return f.read_bytes()


def _seal() -> Fernet:
    key = _seal_key()
    if _seal_cache.get("key") != key:
        _seal_cache.update(key=key, f=Fernet(key))
    return _seal_cache["f"]


def _seal_value(value: str) -> str:
    return "enc:" + _seal().encrypt(str(value).encode()).decode()


def _open_value(value):
    """A saved sign-in, readable again. Anything saved before encryption was added is already plain text."""
    if not isinstance(value, str) or not value.startswith("enc:"):
        return value
    try:
        return _seal().decrypt(value[4:].encode()).decode()
    except InvalidToken:
        raise ValueError("A saved sign-in could not be read. Connect that account again.") from None


def _sealed(acc: dict) -> dict:
    """The account as it goes on disk: sign-ins encrypted, and no in-memory notes."""
    out = {k: v for k, v in acc.items() if k != "sign_in_lost"}
    for k in TOKEN_FIELDS:
        if isinstance(out.get(k), str) and out[k]:
            out[k] = _seal_value(out[k])
    return out


# ------------------------------------------------------------------ the server's apps with each platform
# name -> (what the platform calls the id, what it calls the secret, .env names for both)
APPS = {"google": ("Client ID", "Client secret", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"),
        "instagram": ("Instagram app ID", "Instagram app secret", "XOCLIP_IG_APP_ID", "XOCLIP_IG_APP_SECRET"),
        "facebook": ("App ID", "App secret", "XOCLIP_FB_APP_ID", "XOCLIP_FB_APP_SECRET"),
        "tiktok": ("Client key", "Client secret", "XOCLIP_TIKTOK_CLIENT_KEY", "XOCLIP_TIKTOK_CLIENT_SECRET")}
APP_FOR = {"youtube": "google", "instagram": "instagram", "facebook": "facebook", "tiktok": "tiktok"}
_apps_seen = {"at": None, "data": {}}


def _apps_file() -> Path:
    return config.DATA_DIR / "apps.json"


def _apps_saved() -> dict:
    f = _apps_file()
    try:
        at = f.stat().st_mtime_ns
    except OSError:
        at = 0
    if _apps_seen["at"] != at:
        try:
            data = json.loads(f.read_text(encoding="utf-8")) if at else {}
        except (OSError, ValueError):
            data = {}
        for saved in data.values() if isinstance(data, dict) else []:
            if isinstance(saved, dict) and isinstance(saved.get("secret"), str):
                try:
                    saved["secret"] = _open_value(saved["secret"])
                except ValueError:
                    saved["secret"] = ""
        _apps_seen.update(at=at, data=data if isinstance(data, dict) else {})
    return _apps_seen["data"]


def app_keys(name: str) -> tuple:
    """(id, secret) of the server's app with this platform: what the dashboard saved, or else .env."""
    saved = _apps_saved().get(name) or {}
    if saved.get("id") and saved.get("secret"):
        return saved["id"], saved["secret"]
    if name == "google":
        return config.google_client()
    _l1, _l2, id_env, secret_env = APPS[name]
    return (config.env(id_env) or "").strip(), (config.env(secret_env) or "").strip()


def tiktok_mode() -> str:
    """How a clip reaches TikTok: "inbox" (they finish it in the app) or "auto" (posted for them)."""
    return "auto" if settings().get("tt_mode") == "auto" else "inbox"


def tiktok_scopes() -> str:
    """The sign-in asks only for what that way of posting needs: TikTok turns down scopes an app does not have."""
    return TT_LOGIN_SCOPE + (",video.publish" if tiktok_mode() == "auto" else ",video.upload")


def instagram_via_facebook() -> bool:
    """Is Instagram connected through the Facebook app? On by XOCLIP_IG_VIA_FACEBOOK=1, or by itself when no
    Instagram app is saved but a Facebook one is."""
    if (config.env("XOCLIP_IG_VIA_FACEBOOK") or "").strip() == "1":
        return True
    return not app_keys("instagram")[1] and bool(app_keys("facebook")[1])


def can_connect(platform: str) -> bool:
    if platform == "instagram" and instagram_via_facebook():
        return bool(app_keys("facebook")[1] and app_keys("facebook")[0])
    return all(app_keys(APP_FOR[platform]))


def redirect_for(platform: str) -> str:
    return f"{config.PUBLIC_URL}/oauth/{platform}/callback"


def apps_public() -> dict:
    """For the setup panel: whether each app is set, never its secret."""
    out = {}
    for platform, name in APP_FOR.items():
        cid, secret = app_keys(name)
        if platform == "instagram" and instagram_via_facebook():
            cid, secret = app_keys("facebook")
            name = "facebook"          # the card is set up with the Facebook app's credentials
        out[platform] = {"ready": bool(cid and secret), "id_label": APPS[name][0], "secret_label": APPS[name][1],
                         "mode": tiktok_mode() if platform == "tiktok" else "",
                         "id_hint": cid[:6] + "…" if len(cid) > 10 else cid, "redirect": redirect_for(platform),
                         "https": config.PUBLIC_URL.startswith("https://"),
                         "via_facebook": platform == "instagram" and instagram_via_facebook(),
                         "from_dashboard": bool((_apps_saved().get(name) or {}).get("id"))}
    return out


def save_app(platform: str, cid: str, secret: str) -> dict:
    """Save the server's app for a platform, from the dashboard. An empty secret keeps the saved one."""
    if platform not in APP_FOR:
        raise ValueError("Unknown platform.")
    name = APP_FOR[platform]
    cid, secret = str(cid or "").strip()[:200], str(secret or "").strip()[:300]
    old = _apps_saved().get(name) or {}
    if not cid and not secret:
        raise ValueError(f"Paste the {APPS[name][0]} and {APPS[name][1]}.")
    cid = cid or old.get("id", "")                # only a new secret typed: keep the saved id
    if "@" in cid:                          # the browser's password manager filling this with an email address
        raise ValueError(f"That looks like an email address. Paste the {APPS[name][0]} from the platform's own "
                         f"settings page instead (a long number or key).")
    if not re.fullmatch(r"[\w.\-]{4,200}", cid):
        raise ValueError(f"Paste the {APPS[name][0]} exactly as the platform shows it.")
    secret = secret or (old.get("secret") if old.get("id") == cid else "")
    if not secret:
        raise ValueError(f"Paste the {APPS[name][1]} too.")
    with _lock:
        data = dict(_apps_saved())
        data[name] = {"id": cid, "secret": secret}
        # every app's secret is written encrypted, including the ones loaded back for the rest of the file
        stored = {k: {"id": v["id"], "secret": _seal_value(v["secret"])} for k, v in data.items() if v.get("id") and v.get("secret")}
        tmp = _apps_file().with_suffix(".tmp")
        tmp.write_text(json.dumps(stored), encoding="utf-8")
        try:
            tmp.chmod(0o600)
        except OSError:
            pass
        tmp.replace(_apps_file())
        _apps_seen["at"] = None
    return apps_public()


def _new_state(platform: str) -> str:
    state = secrets.token_urlsafe(16)
    for k in [k for k, v in list(_states.items()) if time.time() - v[1] > 900]:
        _states.pop(k, None)
    _states[state] = (ctx.uid(), time.time(), platform)
    return state


def _take_state(state: str, platform: str):
    got = _states.pop(state or "", None)
    if not got or got[0] != ctx.uid() or got[2] != platform or time.time() - got[1] > 900:
        raise ValueError("This sign-in has expired. Press Connect again.")


def _facebook_dialog(cid: str, redirect: str, state: str, scopes: str, *config_vars: str) -> str:
    """Facebook's sign-in page. With a saved "Facebook Login for Business" configuration it is asked for that
    instead of a list of permissions: Meta then shows its own Page picker and plain-language permission screens,
    which is how the hosted tools do it. Without one, the older list of permissions is sent as before."""
    config_id = next(((config.env(v) or "").strip() for v in config_vars if (config.env(v) or "").strip()), "")
    query = {"client_id": cid, "redirect_uri": redirect, "response_type": "code", "state": state}
    if config_id:
        query["config_id"] = config_id
    else:
        query["scope"] = scopes
    return "https://www.facebook.com/v25.0/dialog/oauth?" + urlencode(query)


def connect_url(platform: str) -> str:
    """Where the Connect button sends the browser: the platform's own sign-in page."""
    if platform not in APP_FOR:
        raise ValueError("Unknown platform.")
    if not can_connect(platform):
        raise ValueError(f"Connecting {PLATFORM_NAMES[platform]} isn't set up on this server yet.")
    cid, _ = app_keys(APP_FOR[platform])
    state, redirect = _new_state(platform), redirect_for(platform)
    if platform == "instagram" and instagram_via_facebook():
        return _facebook_dialog(app_keys("facebook")[0], redirect, state, IG_VIA_FB_SCOPES,
                                "XOCLIP_FB_IG_CONFIG_ID", "XOCLIP_FB_CONFIG_ID")
    if platform == "youtube":
        return "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode({
            "client_id": cid, "redirect_uri": redirect, "response_type": "code", "scope": YT_SCOPES,
            "access_type": "offline", "prompt": "consent", "state": state})
    if platform == "instagram":
        return "https://www.instagram.com/oauth/authorize?" + urlencode({
            "client_id": cid, "redirect_uri": redirect, "response_type": "code", "scope": IG_SCOPES, "state": state})
    if platform == "facebook":
        return _facebook_dialog(app_keys("facebook")[0], redirect, state, FB_SCOPES, "XOCLIP_FB_CONFIG_ID")
    return "https://www.tiktok.com/v2/auth/authorize/?" + urlencode({
        "client_key": cid, "redirect_uri": redirect, "response_type": "code", "scope": tiktok_scopes(), "state": state})


def connect_finish(platform: str, code: str, state: str) -> dict:
    _take_state(state, platform)
    code = (code or "").split("#")[0]           # Instagram adds "#_" to the code
    if not code:
        raise ValueError("The platform did not send a sign-in code. Try again.")
    if platform == "instagram" and instagram_via_facebook():
        return _instagram_via_facebook_finish(code)
    return {"youtube": _youtube_finish, "instagram": _instagram_finish, "facebook": _facebook_finish,
            "tiktok": _tiktok_finish}[platform](code)


# ------------------------------------------------------------------ links the platforms can fetch a clip from
# Instagram takes a video by address, not as an upload. Each address works for one clip, for one hour, and is
# signed, so it cannot be guessed or changed to reach anything else.
def _link_key() -> bytes:
    f = config.DATA_DIR / "link.key"
    if not f.exists():
        with _lock:
            if not f.exists():
                f.write_bytes(secrets.token_bytes(32))
                try:
                    f.chmod(0o600)
                except OSError:
                    pass
    return f.read_bytes()


def clip_link(job_id: str, file_name: str, seconds: int = 3600) -> str:
    body = json.dumps([ctx.uid(), job_id, file_name, int(time.time() + seconds)], separators=(",", ":")).encode()
    b = base64.urlsafe_b64encode(body).decode().rstrip("=")
    sig = base64.urlsafe_b64encode(hmac.new(_link_key(), b.encode(), hashlib.sha256).digest()[:18]).decode().rstrip("=")
    return f"{config.PUBLIC_URL}/pub/{b}.{sig}.mp4"


def read_clip_link(token: str):
    """(user id, job id, file name) for a valid, unexpired link, else None."""
    try:
        b, sig = token.split(".")
        want = base64.urlsafe_b64encode(hmac.new(_link_key(), b.encode(), hashlib.sha256).digest()[:18]).decode().rstrip("=")
        if not hmac.compare_digest(sig, want):
            return None
        uid, job_id, name, until = json.loads(base64.urlsafe_b64decode(b + "=" * (-len(b) % 4)))
        if time.time() > until or not re.fullmatch(r"[\w\-]+\.mp4", name):
            return None
        return uid, job_id, name
    except (ValueError, TypeError):
        return None


# ------------------------------------------------------------------ settings
_settings_mem: dict = {}


def settings() -> dict:
    u = ctx.uid()
    if u not in _settings_mem:
        _settings_mem[u] = {**SETTING_DEFAULTS, **_read("settings.json", {})}
    return dict(_settings_mem[u])


def save_settings(patch: dict) -> dict:
    with _lock:
        s = settings()
        for k, v in patch.items():
            if k not in SETTING_DEFAULTS:
                continue
            if k in ("paused", "tour_done"):
                v = bool(v)
            elif k == "digest_hour":
                v = max(0, min(23, int(v)))
            else:
                v = str(v).strip()[:300]
                if k == "discord_webhook" and v and not v.startswith("https://discord.com/api/webhooks/"):
                    raise ValueError("That doesn't look like a Discord webhook link.")
                if k in SECRET_KEYS and v == "":
                    continue  # blank means "keep what is saved"
            s[k] = v
        _write("settings.json", s)
        return s


def public_settings() -> dict:
    s = settings()
    return {k: (bool(v) if k in SECRET_KEYS else v) for k, v in s.items()}


# ------------------------------------------------------------------ accounts
def _all() -> list:
    out = []
    for a in _read("accounts.json", []):
        if a.get("platform") not in PLATFORM_NAMES:
            continue
        for k in TOKEN_FIELDS:
            if k in a:
                try:
                    a[k] = _open_value(a[k])
                except ValueError:
                    a[k] = ""
                    a["sign_in_lost"] = True     # the key changed: this account has to be connected again
        out.append(a)
    return out


def get(aid):
    return next((a for a in _all() if a["id"] == aid), None)


def list_accounts() -> list:
    return [{"id": a["id"], "platform": a["platform"], "label": PLATFORM_NAMES[a["platform"]], "name": a["name"],
             "added": a["added"], "detail": "Sign in again to keep posting" if a.get("sign_in_lost") else a.get("detail", "")}
            for a in _all()]


def _put(acc):
    with _lock:
        rest = [_sealed(a) for a in _all() if a["id"] != acc["id"]]
        _write("accounts.json", rest + [_sealed(acc)])


def remove(aid):
    with _lock:
        _write("accounts.json", [_sealed(a) for a in _all() if a["id"] != aid])
    _avatar_file(aid).unlink(missing_ok=True)


def forget_meta_user(meta_user_id: str, user_ids) -> list:
    """Remove the connections made with one Facebook or Instagram account, whoever they belong to here. Meta asks
    for this when someone asks Facebook or Instagram to delete what our app kept. Returns the ids removed."""
    meta = str(meta_user_id or "").strip()
    if not re.fullmatch(r"\d{5,30}", meta):
        return []
    removed = []
    for uid in user_ids:
        with ctx.as_user(uid):
            stored = _read("accounts.json", [])
            gone = {a.get("id") for a in stored
                    if (a.get("platform") == "instagram" and str(a.get("user_id")) == meta)
                    or (a.get("platform") == "facebook" and str(a.get("fb_user_id")) == meta)}
            if not gone:
                continue
            _write("accounts.json", [a for a in stored if a.get("id") not in gone])
            removed.extend(sorted(gone))
    return removed


# ------------------------------------------------------------------ the picture each account shows
# Every connected account shows the picture it has on its own platform, so a list of channels is recognisable at a
# glance. The picture is copied here the first time the page asks for it and kept for a week: the page never waits
# on Google's or Meta's servers for it, and nothing breaks when those picture addresses expire (they do).
AVATAR_TYPES = {b"\xff\xd8\xff": "image/jpeg", b"\x89PNG": "image/png", b"RIFF": "image/webp", b"GIF8": "image/gif"}
_AVATAR_DAYS = 7


def _avatar_file(aid: str) -> Path:
    return _dir() / "avatars" / (re.sub(r"[^0-9A-Za-z_-]", "", aid or "") + ".img")


def _picture_link(a: dict) -> str:
    """Where to download this account's picture, or "" when the platform has none to give."""
    plat = a["platform"]
    if plat == "youtube":
        ch = _check(httpx.get("https://www.googleapis.com/youtube/v3/channels",
                              params={"part": "snippet", "id": a["id"][3:]},
                              headers={"Authorization": f"Bearer {_yt_token(a)}"}, timeout=20),
                    "Reading the channel picture").json()
        shots = ((ch.get("items") or [{}])[0].get("snippet") or {}).get("thumbnails") or {}
        return next((shots[s]["url"] for s in ("medium", "default", "high", "low")
                     if (shots.get(s) or {}).get("url")), "")
    if plat == "facebook":
        return f"{FB}/{a['page_id']}/picture?type=square&access_token={a['token']}"
    if plat == "instagram":
        # through the Facebook app the Page's token reads the linked Instagram account; on its own it is graph.instagram
        url = f"{FB}/{a['user_id']}" if a.get("graph") == "facebook" else f"{IG}/{a['user_id']}"
        r = _check(httpx.get(url, params={"fields": "profile_picture_url"},
                             headers={"Authorization": f"Bearer {a['token']}"}, timeout=20),
                   "Reading the Instagram picture").json()
        return r.get("profile_picture_url") or ""
    if plat == "tiktok":
        return _tiktok_creator(a).get("creator_avatar_url") or ""
    return ""


def _download_picture(url: str):
    """(bytes, media type) of a picture, or None. Only a small picture from a web address is taken."""
    if not url.startswith("https://"):
        return None
    r = httpx.get(url, timeout=20, follow_redirects=True)
    if r.status_code != 200 or len(r.content) > 2_000_000:
        return None
    kind = next((t for m, t in AVATAR_TYPES.items() if r.content.startswith(m)), None)
    return (r.content, kind) if kind else None


def avatar(aid: str):
    """(path, media type) of this account's picture: fetched the first time, then kept for a week."""
    a = get(aid)
    if not a or a.get("sign_in_lost"):
        return None
    f = _avatar_file(aid)
    if not (f.is_file() and time.time() - a.get("avatar_at", 0) < _AVATAR_DAYS * 86400):
        try:
            got = _download_picture(_picture_link(a))
        except Exception:  # noqa: BLE001 - a picture is decoration: it must never break the page
            got = None
        if got:
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(got[0])
            a["avatar_at"] = time.time()
            _put(a)
        elif not f.is_file():
            return None
    with f.open("rb") as fh:
        head = fh.read(4)
    kind = next((t for m, t in AVATAR_TYPES.items() if head.startswith(m)), None)
    return (f, kind) if kind else None


def _check(r, what):
    if r.status_code >= 400:
        raise RuntimeError(f"{what} failed ({r.status_code}): {r.text[:300]}")
    return r


# ------------------------------------------------------------------ YouTube
def youtube_ready() -> bool:
    return can_connect("youtube")


def _youtube_finish(code: str) -> dict:
    cid, secret = app_keys("google")
    tok = _check(httpx.post("https://oauth2.googleapis.com/token", data={
        "code": code, "client_id": cid, "client_secret": secret,
        "redirect_uri": redirect_for("youtube"), "grant_type": "authorization_code"}, timeout=30), "Google sign-in").json()
    if "refresh_token" not in tok:
        raise ValueError("Google did not return a long-lived sign-in. Remove XOclip's access in your Google account and connect again.")
    ch = _check(httpx.get("https://www.googleapis.com/youtube/v3/channels", params={"part": "snippet", "mine": "true"},
                          headers={"Authorization": f"Bearer {tok['access_token']}"}, timeout=30), "Reading the channel").json()
    if not ch.get("items"):
        raise ValueError("That Google account has no YouTube channel. Create one on YouTube, then connect again.")
    item = ch["items"][0]
    acc = {"id": f"yt_{item['id']}", "platform": "youtube", "name": item["snippet"]["title"], "added": time.time(),
           "refresh_token": tok["refresh_token"], "access_token": tok["access_token"],
           "expires": time.time() + tok.get("expires_in", 3600) - 60}
    _put(acc)
    return acc


def _yt_token(acc) -> str:
    if acc.get("expires", 0) > time.time():
        return acc["access_token"]
    cid, secret = app_keys("google")
    tok = _check(httpx.post("https://oauth2.googleapis.com/token", data={
        "client_id": cid, "client_secret": secret,
        "refresh_token": acc["refresh_token"], "grant_type": "refresh_token"}, timeout=30),
        "Refreshing the YouTube sign-in").json()
    acc.update(access_token=tok["access_token"], expires=time.time() + tok.get("expires_in", 3600) - 60)
    _put(acc)
    return acc["access_token"]


def youtube_upload(acc, path: Path, title: str, description: str, tags: list, privacy: str):
    token = _yt_token(acc)
    meta = {"snippet": {"title": re.sub(r"[<>]", "", title)[:100] or "Clip", "description": re.sub(r"[<>]", "", description)[:4900],
                        "tags": tags[:15], "categoryId": "20"},
            "status": {"privacyStatus": privacy, "selfDeclaredMadeForKids": False}}
    size = path.stat().st_size
    start = _check(httpx.post("https://www.googleapis.com/upload/youtube/v3/videos",
                              params={"uploadType": "resumable", "part": "snippet,status"}, json=meta,
                              headers={"Authorization": f"Bearer {token}", "X-Upload-Content-Type": "video/mp4",
                                       "X-Upload-Content-Length": str(size)}, timeout=60), "Starting the YouTube upload")
    with path.open("rb") as f:
        done = _check(httpx.put(start.headers["Location"], content=f.read(),
                                headers={"Authorization": f"Bearer {token}", "Content-Type": "video/mp4"}, timeout=900),
                      "Uploading to YouTube").json()
    return done["id"], f"https://www.youtube.com/shorts/{done['id']}"


def youtube_views(acc, ids: list) -> dict:
    out = {}
    for i in range(0, len(ids), 50):
        r = _check(httpx.get("https://www.googleapis.com/youtube/v3/videos",
                             params={"part": "statistics", "id": ",".join(ids[i:i + 50])},
                             headers={"Authorization": f"Bearer {_yt_token(acc)}"}, timeout=30), "Reading YouTube views").json()
        for it in r.get("items", []):
            out[it["id"]] = int(it["statistics"].get("viewCount", 0))
    return out


# ------------------------------------------------------------------ Instagram (Instagram Login, professional accounts)
def _instagram_finish(code: str) -> dict:
    cid, secret = app_keys("instagram")
    short = _check(httpx.post("https://api.instagram.com/oauth/access_token", data={
        "client_id": cid, "client_secret": secret, "grant_type": "authorization_code",
        "redirect_uri": redirect_for("instagram"), "code": code}, timeout=30), "Instagram sign-in").json()
    if isinstance(short.get("data"), list) and short["data"]:
        short = short["data"][0]
    if "instagram_business_content_publish" not in str(short.get("permissions", "instagram_business_content_publish")):
        raise ValueError("XOclip needs permission to publish. Connect again and leave every box ticked.")
    long = _check(httpx.get(f"{IG}/access_token", params={"grant_type": "ig_exchange_token", "client_secret": secret,
                                                         "access_token": short["access_token"]}, timeout=30),
                  "Keeping the Instagram sign-in").json()
    return _instagram_save(long["access_token"])


def _instagram_save(token: str) -> dict:
    me = _check(httpx.get(f"{IG}/me", params={"fields": "user_id,username,account_type"},
                          headers={"Authorization": f"Bearer {token}"}, timeout=30), "Reading the Instagram account").json()
    kind = str(me.get("account_type") or "")
    acc = {"id": f"ig_{me['user_id']}", "platform": "instagram", "name": "@" + me["username"], "added": time.time(),
           "user_id": str(me["user_id"]), "token": token, "token_time": time.time(),
           "detail": {"BUSINESS": "Business account", "MEDIA_CREATOR": "Creator account"}.get(kind.upper(), "")}
    _put(acc)
    return acc


def instagram_add(token: str) -> dict:
    """An account added with a token pasted from the Meta app dashboard (older way; Connect is the normal one)."""
    return _instagram_save(token.strip())


def _instagram_via_facebook_finish(code: str) -> dict:
    """Instagram through the Facebook app: sign in with Facebook, and use the Instagram professional account that
    is linked to a Page the person manages. One sign-in can cover several Pages."""
    cid, secret = app_keys("facebook")
    short = _check(httpx.get(f"{FB}/oauth/access_token", params={
        "client_id": cid, "client_secret": secret, "redirect_uri": redirect_for("instagram"), "code": code},
        timeout=30), "Facebook sign-in").json()
    long = _check(httpx.get(f"{FB}/oauth/access_token", params={
        "grant_type": "fb_exchange_token", "client_id": cid, "client_secret": secret,
        "fb_exchange_token": short["access_token"]}, timeout=30), "Keeping the Facebook sign-in").json()
    me = _check(httpx.get(f"{FB}/me", params={"fields": "id", "access_token": long["access_token"]}, timeout=30),
                "Reading the Facebook account").json()
    pages = _check(httpx.get(f"{FB}/me/accounts", params={
        "fields": "id,name,access_token,instagram_business_account{id,username,followers_count}",
        "access_token": long["access_token"]}, timeout=30), "Reading your Pages").json().get("data") or []
    saved = []
    for page in pages:
        ig = page.get("instagram_business_account") or {}
        if not ig.get("id"):
            continue
        followers = ig.get("followers_count")
        acc = {"id": f"ig_{ig['id']}", "platform": "instagram", "user_id": str(ig["id"]),
               "name": "@" + str(ig.get("username") or ig["id"]), "added": time.time(),
               "token": page["access_token"], "graph": "facebook", "page_id": str(page["id"]),
               "fb_user_id": str(me.get("id") or ""),
               "detail": f"Page: {page['name']}" + (f" · {followers:,} followers" if isinstance(followers, int) else "")}
        _put(acc)
        saved.append(acc)
    if not saved:
        raise ValueError("No Instagram professional account is linked to a Facebook Page you manage. Link it in the "
                         "Page's settings (Linked accounts), then connect again.")
    only = dict(saved[0])
    if len(saved) > 1:
        only["name"] = f"{only['name']} and {len(saved) - 1} more"
    return only


def _ig_token(acc) -> str:
    if time.time() - acc.get("token_time", 0) > 7 * 86400:  # tokens last 60 days; refresh weekly
        try:
            r = _check(httpx.get(f"{IG}/refresh_access_token", params={"grant_type": "ig_refresh_token"},
                                 headers={"Authorization": f"Bearer {acc['token']}"}, timeout=30), "Refreshing").json()
            acc.update(token=r["access_token"], token_time=time.time())
            _put(acc)
        except Exception:  # noqa: BLE001 - keep using the current token until it truly expires
            pass
    return acc["token"]


def instagram_upload(acc, path: Path, caption: str, job_id: str = ""):
    """A Reel. Instagram fetches the clip from a link: from the R2 bucket when one is set up (kept private, the link
    expires), otherwise from this site's own one-hour signed link. On a computer with no public address at all, the
    file is sent instead (only possible for some app types)."""
    via_facebook = acc.get("graph") == "facebook"
    token = acc["token"] if via_facebook else _ig_token(acc)
    base = FB if via_facebook else IG
    auth = {"Authorization": f"Bearer {token}"}
    extra = {"access_token": token} if via_facebook else {}      # the Facebook flavour wants the token in the call
    uid = acc["user_id"]
    sent_to_bucket = ""
    if job_id and r2.configured():
        sent_to_bucket = f"{ctx.uid()}/{job_id}/{path.name}"
        r2.put_file(path, sent_to_bucket)
        box = _check(httpx.post(f"{base}/{uid}/media", data={"media_type": "REELS", "video_url": r2.get_link(sent_to_bucket),
                                                             "caption": caption[:2200], "share_to_feed": "true", **extra},
                                headers=auth, timeout=60), "Starting the Instagram post").json()
    elif config.PUBLIC_URL.startswith("https://") and job_id:
        box = _check(httpx.post(f"{base}/{uid}/media", data={"media_type": "REELS", "video_url": clip_link(job_id, path.name),
                                                             "caption": caption[:2200], "share_to_feed": "true", **extra},
                                headers=auth, timeout=60), "Starting the Instagram post").json()
    else:
        if via_facebook:
            raise RuntimeError("Instagram through Facebook needs a public https address or a Cloudflare R2 bucket "
                               "to hand the clip over.")
        box = _check(httpx.post(f"{base}/{uid}/media", data={"media_type": "REELS", "upload_type": "resumable",
                                                             "caption": caption[:2200], "share_to_feed": "true"},
                                headers=auth, timeout=60), "Starting the Instagram upload").json()
        with path.open("rb") as f:
            _check(httpx.post(f"{IG_UPLOAD}/{box['id']}", content=f.read(),
                              headers={"Authorization": f"OAuth {token}", "offset": "0",
                                       "file_size": str(path.stat().st_size)}, timeout=900),
                   "Uploading to Instagram (posting from a computer needs a public https address)")
    try:
        for _ in range(90):
            st = _check(httpx.get(f"{base}/{box['id']}", params={"fields": "status_code,status", **extra}, headers=auth,
                                  timeout=30), "Checking the Instagram upload").json()
            if st.get("status_code") in ("FINISHED", "PUBLISHED"):
                break
            if st.get("status_code") in ("ERROR", "EXPIRED"):
                raise RuntimeError(f"Instagram rejected the video: {st.get('status', st['status_code'])}")
            time.sleep(6)
        else:
            raise RuntimeError("Instagram took too long to process the video.")
        pub = _check(httpx.post(f"{base}/{uid}/media_publish", data={"creation_id": box["id"], **extra}, headers=auth,
                                timeout=60), "Publishing on Instagram").json()
    finally:
        if sent_to_bucket:                      # Instagram has the clip now; nothing needs to stay in the bucket
            try:
                r2.remove(sent_to_bucket)
            except Exception:  # noqa: BLE001 - the post matters more than a leftover file
                pass
    link = ""
    try:
        link = httpx.get(f"{base}/{pub['id']}", params={"fields": "permalink", **extra}, headers=auth,
                         timeout=30).json().get("permalink", "")
    except Exception:  # noqa: BLE001
        pass
    return pub["id"], link


def _insight_values(data) -> dict:
    """{name: number} from an insights answer, leaving out anything that is not a plain number."""
    out = {}
    for item in data or []:
        try:
            value = item["values"][0]["value"]
        except (KeyError, IndexError, TypeError):
            continue
        if isinstance(value, (int, float)):
            out[item.get("name", "")] = int(value)
    return out


def instagram_stats(acc, media_id: str) -> dict:
    """Views, reach and how many comments a Reel has. Anything the account is not allowed to see stays empty."""
    via_facebook = acc.get("graph") == "facebook"
    token = acc["token"] if via_facebook else _ig_token(acc)
    base = FB if via_facebook else IG
    auth = {"Authorization": f"Bearer {token}"}
    extra = {"access_token": token} if via_facebook else {}
    out = {"views": None, "reach": None, "comments": None}
    r = httpx.get(f"{base}/{media_id}/insights", params={"metric": "views,reach", **extra}, headers=auth, timeout=30)
    if r.status_code == 200:
        out.update({k: v for k, v in _insight_values(r.json().get("data")).items() if k in out})
    r = httpx.get(f"{base}/{media_id}", params={"fields": "comments_count", **extra}, headers=auth, timeout=30)
    if r.status_code == 200:
        count = r.json().get("comments_count")
        if isinstance(count, int):
            out["comments"] = count
    return out


# ------------------------------------------------------------------ Facebook (Facebook Login, posting to a Page)
# A person signs in with Facebook; what gets posted to is a Page they manage, so one sign-in can add several
# accounts (one per Page). Each Page keeps its own posting token.
def _facebook_finish(code: str) -> dict:
    cid, secret = app_keys("facebook")
    short = _check(httpx.get(f"{FB}/oauth/access_token", params={
        "client_id": cid, "client_secret": secret, "redirect_uri": redirect_for("facebook"), "code": code},
        timeout=30), "Facebook sign-in").json()
    long = _check(httpx.get(f"{FB}/oauth/access_token", params={
        "grant_type": "fb_exchange_token", "client_id": cid, "client_secret": secret,
        "fb_exchange_token": short["access_token"]}, timeout=30), "Keeping the Facebook sign-in").json()
    # who signed in, kept so a deletion request from Meta can find these Pages again
    me = _check(httpx.get(f"{FB}/me", params={"fields": "id", "access_token": long["access_token"]}, timeout=30),
                "Reading the Facebook account").json()
    listed = _check(httpx.get(f"{FB}/me/accounts", params={
        "fields": "id,name,access_token,followers_count", "access_token": long["access_token"]},
        timeout=30), "Reading the Facebook Pages").json()
    if listed.get("error"):
        raise ValueError("Facebook would not list your Pages: "
                         + str(listed["error"].get("message") or listed["error"])[:200])
    pages = [p for p in listed.get("data") or [] if p.get("id") and p.get("access_token")]
    if not pages:
        granted = _facebook_permissions(long["access_token"])
        raise ValueError("That Facebook account does not manage a Page."
                         + (f" Facebook granted: {', '.join(granted)}." if granted else "")
                         + " Check that the Pages exist and that this account is an admin of them, then connect again.")
    saved = [_facebook_save(page, me.get("id")) for page in pages]
    only = dict(saved[0])
    if len(saved) > 1:
        only["name"] = f"{only['name']} and {len(saved) - 1} more Page(s)"
    return only


def _facebook_save(page: dict, user_id=None) -> dict:
    followers = page.get("followers_count")
    acc = {"id": f"fb_{page['id']}", "platform": "facebook", "name": page["name"], "added": time.time(),
           "page_id": str(page["id"]), "token": page["access_token"], "fb_user_id": str(user_id or ""),
           "detail": f"{followers:,} followers" if isinstance(followers, int) else "Page"}
    _put(acc)
    return acc


def facebook_upload(acc, path: Path, caption: str):
    """A video on a Page. The clip is sent to Facebook itself, so this also works on a computer with no public
    address (unlike Instagram, which has to fetch the clip from a link)."""
    with path.open("rb") as f:
        r = _check(httpx.post(f"{FB_VIDEO}/{acc['page_id']}/videos",
                              data={"description": caption[:5000], "published": "true", "fields": "id,permalink_url"},
                              files={"source": (path.name, f, "video/mp4")},
                              headers={"Authorization": f"Bearer {acc['token']}"}, timeout=1800), "Uploading to Facebook")
    video = r.json()
    return video["id"], video.get("permalink_url") or f"https://www.facebook.com/watch/?v={video['id']}"


def _facebook_permissions(token: str) -> list:
    """Which permissions Facebook actually granted, for a message that says why nothing could be listed."""
    try:
        r = httpx.get(f"{FB}/me/permissions", params={"access_token": token}, timeout=30)
        if r.status_code != 200:
            return []
        return [p.get("permission", "") for p in r.json().get("data") or [] if p.get("status") == "granted"]
    except (ValueError, AttributeError):
        return []


def _facebook_metric(token: str, video_id: str, metric: str):
    """One number from a Page video's insights, or None: Facebook has renamed these numbers over the years, and a
    name it no longer knows should not stop the rest from being read."""
    try:
        r = httpx.get(f"{FB}/{video_id}/video_insights", params={"metric": metric},
                      headers={"Authorization": f"Bearer {token}"}, timeout=30)
        if r.status_code != 200:
            return None
        return _insight_values(r.json().get("data")).get(metric)
    except (KeyError, IndexError, TypeError, ValueError):
        return None


def facebook_stats(acc, video_id: str) -> dict:
    """Views, reach and comment count of a Page video."""
    token = acc["token"]
    auth = {"Authorization": f"Bearer {token}"}
    reach = _facebook_metric(token, video_id, "post_impressions_unique")
    if reach is None:
        reach = _facebook_metric(token, video_id, "post_video_views_unique")
    out = {"views": _facebook_metric(token, video_id, "post_video_views"),
           "reach": reach, "comments": None}
    r = httpx.get(f"{FB}/{video_id}", params={"fields": "comments.summary(true).limit(0)"}, headers=auth, timeout=30)
    if r.status_code == 200:
        count = ((r.json().get("comments") or {}).get("summary") or {}).get("total_count")
        if isinstance(count, int):
            out["comments"] = count
    return out


# ------------------------------------------------------------------ TikTok (Login Kit + Content Posting API)
def _tt(r, what):
    """TikTok answers with an "error" object even on success; anything but "ok" is a failure."""
    try:
        data = r.json()
    except ValueError:
        data = {}
    err = data.get("error") if isinstance(data.get("error"), dict) else {}
    if r.status_code >= 400 or (err and err.get("code") not in (None, "ok")) or (isinstance(data.get("error"), str)):
        code = err.get("code") or data.get("error") or r.status_code
        msg = err.get("message") or data.get("error_description") or r.text[:200]
        e = RuntimeError(f"{what} failed ({code}): {msg}")
        e.code = code
        raise e
    return data


def _tt_tokens(form: dict) -> dict:
    cid, secret = app_keys("tiktok")
    return _tt(httpx.post(f"{TT}/oauth/token/", data={"client_key": cid, "client_secret": secret, **form},
                          headers={"Content-Type": "application/x-www-form-urlencoded"}, timeout=30), "TikTok sign-in")


def _tiktok_finish(code: str) -> dict:
    tok = _tt_tokens({"code": code, "grant_type": "authorization_code", "redirect_uri": redirect_for("tiktok")})
    granted = str(tok.get("scope", ""))
    want = "video.publish" if tiktok_mode() == "auto" else "video.upload"
    if want not in granted:
        raise ValueError("XOclip needs permission to send videos to TikTok. Connect again and leave every box ticked."
                         if want == "video.upload" else
                         "XOclip needs permission to post videos. Connect again and allow posting.")
    acc = {"id": f"tt_{tok['open_id']}", "platform": "tiktok", "name": "TikTok account", "added": time.time(),
           "open_id": tok["open_id"], "access_token": tok["access_token"], "refresh_token": tok["refresh_token"],
           "scopes": granted, "expires": time.time() + int(tok.get("expires_in", 7200)) - 120}
    try:
        info = _tiktok_creator(acc)
        acc["name"] = "@" + info["creator_username"] if info.get("creator_username") else info.get("creator_nickname") or acc["name"]
    except Exception:  # noqa: BLE001 - the name is only for showing
        pass
    _put(acc)
    return acc


def _tt_token(acc) -> str:
    if acc.get("expires", 0) > time.time():
        return acc["access_token"]
    tok = _tt_tokens({"grant_type": "refresh_token", "refresh_token": acc["refresh_token"]})
    # every refresh hands out a new refresh token and retires the old one: keep the new one straight away
    acc.update(access_token=tok["access_token"], refresh_token=tok.get("refresh_token", acc["refresh_token"]),
               expires=time.time() + int(tok.get("expires_in", 7200)) - 120)
    _put(acc)
    return acc["access_token"]


def _tt_post(acc, path_, body, what):
    return _tt(httpx.post(f"{TT}{path_}", json=body, timeout=60,
                          headers={"Authorization": f"Bearer {_tt_token(acc)}", "Content-Type": "application/json; charset=UTF-8"}),
               what).get("data") or {}


def _tiktok_creator(acc) -> dict:
    return _tt_post(acc, "/post/publish/creator_info/query/", {}, "Reading the TikTok account")


# XOclip's visibility setting -> what TikTok calls it, best first
TT_PRIVACY = {"public": ["PUBLIC_TO_EVERYONE", "FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS"],
              "unlisted": ["MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR"], "private": ["SELF_ONLY"]}


def _tt_chunks(size: int) -> tuple:
    """(chunk size, how many). Up to 64 MB goes in one piece; bigger files in 10 MB pieces, the last one taking the rest."""
    if size <= 64_000_000:
        return size, 1
    return 10_000_000, size // 10_000_000


def _tt_send(acc, path: Path, box: dict, chunk: int, count: int):
    """Sends the file to the address TikTok gave us, in the pieces it asked for."""
    size = path.stat().st_size
    with path.open("rb") as f:
        for n in range(count):
            first = n * chunk
            last = size - 1 if n == count - 1 else first + chunk - 1
            part = f.read(last - first + 1)
            r = httpx.put(box["upload_url"], content=part, timeout=900, headers={
                "Content-Type": "video/mp4", "Content-Length": str(len(part)), "Content-Range": f"bytes {first}-{last}/{size}"})
            if r.status_code not in (200, 201, 206):
                raise RuntimeError(f"Uploading to TikTok failed ({r.status_code}): {r.text[:200]}")


def _tt_wait(acc, box, until: tuple) -> dict:
    for _ in range(120):
        st = _tt_post(acc, "/post/publish/status/fetch/", {"publish_id": box["publish_id"]}, "Checking the TikTok upload")
        if st.get("status") in until:
            return st
        if st.get("status") == "FAILED":
            raise RuntimeError(f"TikTok did not take the video: {st.get('fail_reason') or 'no reason given'}")
        time.sleep(5)
    raise RuntimeError("TikTok took too long to take the video.")


def tiktok_upload(acc, path: Path, caption: str, privacy: str = "public"):
    """Returns (reference, address to open, went to the inbox instead of being posted).

    Two ways in, both the same upload underneath. "inbox" drops the clip in the person's TikTok inbox and they
    finish the post in the app: no review from TikTok needed, and they pick the caption's audience there. "auto"
    posts it for them, which TikTok only allows once the app has been reviewed, and private until then."""
    size = path.stat().st_size
    chunk, count = _tt_chunks(size)
    source = {"source": "FILE_UPLOAD", "video_size": size, "chunk_size": chunk, "total_chunk_count": count}
    scopes = str(acc.get("scopes", ""))
    auto = tiktok_mode() == "auto" and "video.publish" in scopes
    if not auto and "video.upload" not in scopes:
        raise RuntimeError("This server's TikTok app can only post for you, which needs TikTok's review. "
                           "Switch TikTok back to the inbox in Settings, Connected apps, and connect it again.")

    if not auto:
        box = _tt_post(acc, "/post/publish/inbox/video/init/", {"source_info": source}, "Starting the TikTok upload")
        _tt_send(acc, path, box, chunk, count)
        _tt_wait(acc, box, ("SEND_TO_USER_INBOX", "PUBLISH_COMPLETE"))
        return str(box["publish_id"]), "", True

    info = _tiktok_creator(acc)
    options = info.get("privacy_level_options") or ["SELF_ONLY"]
    level = next((p for p in TT_PRIVACY.get(privacy, ["SELF_ONLY"]) if p in options), "SELF_ONLY" if "SELF_ONLY" in options else options[0])

    def init(lv):
        return _tt_post(acc, "/post/publish/video/init/", {
            "post_info": {"title": caption[:2200], "privacy_level": lv, "disable_duet": False, "disable_comment": False,
                          "disable_stitch": False, "video_cover_timestamp_ms": 1000},
            "source_info": source}, "Starting the TikTok post")
    note = ""
    try:
        box = init(level)
    except RuntimeError as e:
        # A TikTok app that has not passed TikTok's review can only post privately: post privately, and say so.
        if "unaudited" not in str(getattr(e, "code", "")) or level == "SELF_ONLY" or "SELF_ONLY" not in options:
            raise
        level, note = "SELF_ONLY", "Posted as private: this server's TikTok app hasn't passed TikTok's review yet."
        box = init(level)
    _tt_send(acc, path, box, chunk, count)
    st = _tt_wait(acc, box, ("PUBLISH_COMPLETE",))
    ids = st.get("publicaly_available_post_id") or st.get("publicly_available_post_id") or []
    user = info.get("creator_username") or ""
    url = f"https://www.tiktok.com/@{user}/video/{ids[0]}" if ids and user else ""
    if note:
        acc["detail"] = "Posts are private until this server's TikTok app is reviewed"
        _put(acc)
    return str(ids[0]) if ids else box["publish_id"], url, False
