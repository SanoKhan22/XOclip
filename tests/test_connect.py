"""One-click Connect for YouTube, Instagram, Facebook and TikTok, and posting to each. The platforms are replaced
by stand-ins answering the way their documentation says, so nothing leaves this machine."""
import base64, hashlib, hmac, json, os, sys, tempfile, time
from urllib.parse import parse_qs, urlparse
os.environ["XOCLIP_DATA"] = tempfile.mkdtemp(prefix="pc-connect-")
os.environ.update(DATABASE_URL="", XOCLIP_ACCOUNTS="1", XOCLIP_PUBLIC_URL="https://clips.example.com", XOCLIP_VERIFY_EMAIL="0",
                  GOOGLE_CLIENT_ID="", GOOGLE_CLIENT_SECRET="", GOOGLE_CLIENT_FILE="", XOCLIP_IG_APP_ID="", XOCLIP_IG_APP_SECRET="",
                  XOCLIP_FB_APP_ID="", XOCLIP_FB_APP_SECRET="",
                  XOCLIP_TIKTOK_CLIENT_KEY="", XOCLIP_TIKTOK_CLIENT_SECRET="",
                  XOCLIP_IG_VIA_FACEBOOK="",     # the real .env may switch these on: these tests start without them
                  XOCLIP_FB_CONFIG_ID="", XOCLIP_FB_IG_CONFIG_ID="",
                  XOCLIP_R2_ACCOUNT_ID="", XOCLIP_R2_BUCKET="", XOCLIP_R2_KEY_ID="", XOCLIP_R2_SECRET="")
sys.path.insert(0, ".")
from pathlib import Path
import sqlalchemy as sa
from fastapi.testclient import TestClient
from studio import accounts, auth, config, ctx, db, r2, server
db.init()
fails = []
def check(n, got, want=True):
    ok = want(got) if callable(want) else got == want
    print(("PASS " if ok else "FAIL ") + n + ("" if ok else f"   got {got!r}")); ok or fails.append(n)

BASE = "https://clips.example.com"
ORIGIN = {"Origin": BASE}
def person(email, admin=False):
    u, _ = auth._create(email, email.split("@")[0], password_hash="x")
    if admin:
        with db.engine.begin() as c:
            c.execute(db.users.update().where(db.users.c.id == u.id).values(is_admin=True))
    cl = TestClient(server.app, base_url=BASE, follow_redirects=False)
    cl.cookies.set(auth.COOKIE, auth.start_session(u.id))
    return u, cl
boss, a = person("boss@example.com", admin=True)
user, b = person("user@example.com")

# ---- nothing is set up: the buttons say so, and only an admin may set it up
st = b.get("/api/status").json()
check("nothing can be connected before setup", st["connect"], {"youtube": False, "instagram": False, "facebook": False, "tiktok": False})
check("a normal user cannot see the setup", b.get("/api/apps").status_code, 404)
check("...or change it", b.put("/api/apps", json={"platform": "tiktok", "client_id": "abcd", "client_secret": "x"}, headers=ORIGIN).status_code, 404)
r = b.get("/oauth/instagram/start")
check("Connect before setup comes back with a reason", (r.status_code, "connect_error" in r.headers.get("location", "")), (303, True))
check("setup from another website is refused", a.put("/api/apps", json={"platform": "tiktok", "client_id": "abcd1234", "client_secret": "s"},
                                                    headers={"Origin": "https://evil.example"}).status_code, 403)
check("a bad id is refused", a.put("/api/apps", json={"platform": "tiktok", "client_id": "a b<", "client_secret": "s"}, headers=ORIGIN).status_code, 400)
for pf, cid in (("youtube", "g-client-123.apps"), ("instagram", "1234567890"), ("facebook", "9876543210123456"),
                ("tiktok", "awtiktokkey123")):
    r = a.put("/api/apps", json={"platform": pf, "client_id": cid, "client_secret": f"{pf}-secret-value"}, headers=ORIGIN)
    check(f"{pf} app saved", (r.status_code, r.json()[pf]["ready"]), (200, True))
apps = a.get("/api/apps").json()
check("secrets are never sent back", any("secret-value" in json.dumps(v) for v in apps.values()), False)
check("each platform shows the address to register", apps["tiktok"]["redirect"], BASE + "/oauth/tiktok/callback")
r = a.put("/api/apps", json={"platform": "tiktok", "client_id": "", "client_secret": "tiktok-secret-value2"}, headers=ORIGIN)
check("a new secret alone keeps the saved id", accounts.app_keys("tiktok"), ("awtiktokkey123", "tiktok-secret-value2"))
check("everyone can connect now", b.get("/api/status").json()["connect"],
      {"youtube": True, "instagram": True, "facebook": True, "tiktok": True})

# ---- the platforms, as stand-ins
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==")
JPG = b"\xff\xd8\xff\xe0" + b"0" * 40
WEBP = b"RIFF" + b"\x00" * 40
class R:
    def __init__(self, code, data=None, headers=None, text=None, content=None):
        self.status_code, self._d, self.headers = code, data, headers or {}
        self.text = text if text is not None else json.dumps(data)
        self.content = content if content is not None else self.text.encode()
    def json(self):
        if self._d is None:
            raise ValueError
        return self._d
calls, uploads, tt = [], [], {"audited": False, "status": 0}
def post(url, data=None, json=None, headers=None, params=None, timeout=None, content=None, files=None):
    calls.append(("POST", url, data or json, headers or {}, files))
    if url == "https://graph-video.facebook.com/v25.0/1784500000/videos":
        return R(200, {"id": "fbvid1", "permalink_url": "https://www.facebook.com/page/videos/1/"})
    if url == "https://oauth2.googleapis.com/token":
        return R(200, {"access_token": "yt-access", "refresh_token": "yt-refresh", "expires_in": 3600})
    if url == "https://api.instagram.com/oauth/access_token":
        if data["code"] != "igcode":
            return R(400, {"error_message": "bad code"})
        return R(200, {"data": [{"access_token": "ig-short", "user_id": "17841", "permissions": "instagram_business_basic,instagram_business_content_publish"}]})
    if url.endswith("/oauth/token/"):
        if data.get("grant_type") == "refresh_token":
            return R(200, {"access_token": "tt-access-2", "refresh_token": "tt-refresh-2", "expires_in": 7200, "open_id": "oid", "scope": "user.info.profile,video.upload,video.publish"})
        return R(200, {"access_token": "tt-access", "refresh_token": "tt-refresh", "expires_in": 7200, "open_id": "oid", "scope": "user.info.profile,video.upload,video.publish"})
    if url.endswith("/creator_info/query/"):
        return R(200, {"data": {"creator_username": "streamerclips", "creator_nickname": "Streamer Clips",
                                "creator_avatar_url": "https://p16.example/tt.webp",
                                "privacy_level_options": ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"]}, "error": {"code": "ok"}})
    if url.endswith("/post/publish/inbox/video/init/"):
        tt["kind"] = "inbox"
        tt["init"] = json
        return R(200, {"data": {"publish_id": "v_inbox_1", "upload_url": "https://open-upload.tiktokapis.com/video/?upload_id=2"},
                       "error": {"code": "ok"}})
    if url.endswith("/post/publish/video/init/"):
        tt["kind"] = "direct"
        lv = json["post_info"]["privacy_level"]
        tt["init"] = json
        if lv != "SELF_ONLY" and not tt["audited"]:
            return R(403, {"error": {"code": "unaudited_client_can_only_post_to_private_accounts", "message": "private only"}})
        return R(200, {"data": {"publish_id": "v_pub_1", "upload_url": "https://open-upload.tiktokapis.com/video/?upload_id=1"}, "error": {"code": "ok"}})
    if url.endswith("/post/publish/status/fetch/"):
        if tt.get("kind") == "inbox":
            return R(200, {"data": {"status": "SEND_TO_USER_INBOX"}, "error": {"code": "ok"}})
        tt["status"] += 1
        if tt["status"] < 2:
            return R(200, {"data": {"status": "PROCESSING_UPLOAD"}, "error": {"code": "ok"}})
        return R(200, {"data": {"status": "PUBLISH_COMPLETE", "publicaly_available_post_id": [7300] if tt["audited"] else []}, "error": {"code": "ok"}})
    if url.endswith("/17841400000/media"):
        return R(200, {"id": "fbcontainer1"})
    if url.endswith("/17841400000/media_publish"):
        return R(200, {"id": "fbmedia1"})
    if url.endswith("/17841/media"):
        return R(200, {"id": "container1"})
    if url.endswith("/17841/media_publish"):
        return R(200, {"id": "media1"})
    return R(404, {})
def get(url, params=None, headers=None, timeout=None, follow_redirects=False):
    calls.append(("GET", url, params, headers or {}))
    if url.endswith("/youtube/v3/channels"):
        return R(200, {"items": [{"id": "UC123", "snippet": {
            "title": "My Channel", "thumbnails": {"default": {"url": "https://yt3.example/small.png"},
                                                  "medium": {"url": "https://yt3.example/avatar.png"}}}}]})
    if url == "https://graph.instagram.com/access_token":
        return R(200, {"access_token": "ig-long", "token_type": "bearer", "expires_in": 5183944})
    if url == "https://graph.instagram.com/me":
        return R(200, {"user_id": "17841", "username": "clipper", "account_type": "MEDIA_CREATOR"})
    if url == "https://graph.facebook.com/v25.0/oauth/access_token":
        if (params or {}).get("grant_type") == "fb_exchange_token":
            return R(200, {"access_token": "fb-user-long", "expires_in": 5183944})
        return R(200, {"access_token": "fb-user-short", "expires_in": 3600})
    if url == "https://graph.facebook.com/v25.0/me":
        return R(200, {"id": "99001"})
    if url == "https://graph.facebook.com/v25.0/me/accounts":
        return R(200, {"data": [{"id": "1784500000", "name": "Streamer Clips Page", "access_token": "fb-page-token",
                                 "followers_count": 4321,
                                 "instagram_business_account": {"id": "17841400000", "username": "clipper_biz",
                                                                "followers_count": 5000}}]})
    if url.startswith("https://graph.facebook.com/v25.0/1784500000/picture"):
        return R(200, None, text="", content=JPG)      # Meta answers with a redirect to a picture: the picture arrives
    if url == "https://graph.facebook.com/v25.0/17841400000":
        return R(200, {"profile_picture_url": "https://scontent.example/ig-via-fb.jpg"})
    if url == "https://graph.instagram.com/17841":
        return R(200, {"profile_picture_url": "https://scontent.example/ig.jpg"})
    if url == "https://graph.facebook.com/v25.0/fbcontainer1":
        return R(200, {"status_code": "FINISHED"})
    if url == "https://graph.facebook.com/v25.0/fbmedia1":
        return R(200, {"permalink": "https://www.instagram.com/reel/fb/"})
    if url == "https://graph.facebook.com/v25.0/fbvid1/video_insights":
        return R(200, {"data": [{"name": params["metric"], "values": [{"value": {"post_video_views": 1234,
                                                                                "post_impressions_unique": 456}[params["metric"]]}]}]})
    if url == "https://graph.facebook.com/v25.0/fbvid1":
        return R(200, {"comments": {"summary": {"total_count": 5}}})
    if url == "https://graph.instagram.com/media1/insights":
        return R(200, {"data": [{"name": "views", "values": [{"value": 900}]}, {"name": "reach", "values": [{"value": 700}]}]})
    if url.endswith("/container1"):
        return R(200, {"status_code": "FINISHED"})
    if url.endswith("/media1"):
        return R(200, {"permalink": "https://www.instagram.com/reel/abc/", "comments_count": 12})
    for link, bits in (("https://yt3.example/avatar.png", PNG), ("https://scontent.example/ig-via-fb.jpg", JPG),
                       ("https://scontent.example/ig.jpg", JPG), ("https://scontent.example/page.jpg", JPG),
                       ("https://p16.example/tt.webp", WEBP)):
        if url == link:
            return R(200, None, text="", content=bits)
    return R(404, {})
def put(url, content=None, headers=None, timeout=None):
    uploads.append((url, len(content), headers))
    return R(201, None, text="")
r2calls = []
def request(method, url, content=None, headers=None, timeout=None, **kw):
    r2calls.append((method, url, content, dict(headers or {})))
    return R(200 if method == "PUT" else 204, None, text="")
accounts.httpx.request = request
accounts.httpx.post, accounts.httpx.get, accounts.httpx.put = post, get, put
accounts.time.sleep = lambda s: None

# ---- connecting: the button goes to the platform's own page, and back
def connect(cl, pf, code="code1"):
    r = cl.get(f"/oauth/{pf}/start")
    loc = urlparse(r.headers["location"])
    state = parse_qs(loc.query)["state"][0]
    back = cl.get(f"/oauth/{pf}/callback", params={"code": code, "state": state})
    return loc, back
loc, back = connect(b, "youtube")
check("YouTube: Google's page, asking to upload", (loc.netloc, "youtube.upload" in parse_qs(loc.query)["scope"][0]), ("accounts.google.com", True))
check("YouTube: back on Connected apps, connected", (back.status_code, back.headers["location"].startswith("/app/settings/apps?connected=youtube")), (303, True))
loc, back = connect(b, "instagram", "igcode#_")
q = parse_qs(loc.query)
check("Instagram: Instagram's own page, with publishing and insights permission",
      (loc.netloc, q["client_id"][0], "instagram_business_content_publish" in q["scope"][0], "instagram_business_manage_insights" in q["scope"][0]),
      ("www.instagram.com", "1234567890", True, True))
check("Instagram: connected, with the #_ Instagram adds to the code removed", "connected=instagram" in back.headers["location"])
loc, back = connect(b, "facebook")
q = parse_qs(loc.query)
check("Facebook: Facebook's own page, asking to post to Pages and read insights",
      (loc.netloc, q["client_id"][0], "pages_manage_posts" in q["scope"][0], "read_insights" in q["scope"][0]),
      ("www.facebook.com", "9876543210123456", True, True))
check("Facebook: connected, as the Page it found", (back.status_code, "connected=facebook" in back.headers["location"]), (303, True))
os.environ["XOCLIP_FB_CONFIG_ID"] = "13341198531100653"
with ctx.as_user(user.id):
    saved = parse_qs(urlparse(accounts.connect_url("facebook")).query)
check("Facebook: a saved Login-for-Business configuration is asked for instead of a list of permissions",
      (saved.get("config_id"), saved.get("scope")), (["13341198531100653"], None))
os.environ.pop("XOCLIP_FB_CONFIG_ID", None)
loc, back = connect(b, "tiktok")
q = parse_qs(loc.query)
check("TikTok: TikTok's own page, asking only to hand clips to the inbox", (loc.netloc, q["client_key"][0], q["scope"][0]),
      ("www.tiktok.com", "awtiktokkey123", "user.info.profile,video.upload"))
check("TikTok: connected", "connected=tiktok" in back.headers["location"])
with ctx.as_user(user.id):
    accounts.save_settings({"tt_mode": "auto"})
    auto_scope = parse_qs(urlparse(accounts.connect_url("tiktok")).query)["scope"][0]
    accounts.save_settings({"tt_mode": "inbox"})
check("TikTok: posting for people asks for the posting permission instead", auto_scope,
      "user.info.profile,video.publish")
accs = {x["platform"]: x for x in b.get("/api/accounts").json()}
check("all four accounts are listed with their names",
      (accs["youtube"]["name"], accs["instagram"]["name"], accs["facebook"]["name"], accs["tiktok"]["name"]),
      ("My Channel", "@clipper", "Streamer Clips Page", "@streamerclips"))
check("the Facebook account says it is a Page, with its followers", accs["facebook"]["detail"], "4,321 followers")
check("tokens never reach the page", any(t in b.get("/api/accounts").text for t in ("ig-long", "tt-access", "yt-refresh", "fb-page-token")), False)
check("someone else's accounts are not mine", a.get("/api/accounts").json(), [])

# ---- the picture each account shows, taken from the platform once and kept here
with ctx.as_user(user.id):
    for pf, want in (("youtube", "image/png"), ("instagram", "image/jpeg"), ("facebook", "image/jpeg"),
                     ("tiktok", "image/webp")):
        before = len(calls)
        got = accounts.avatar(accs[pf]["id"])
        check(f"{pf}: the picture comes from the platform", (bool(got), got[1] if got else ""), (True, want))
        asked = len(calls)
        check(f"{pf}: getting it asked the platform", asked > before, True)
        again = accounts.avatar(accs[pf]["id"])
        check(f"{pf}: it is kept, so the next look asks nobody", (bool(again), len(calls) - asked), (True, 0))
    check("no picture for an account that is not here", accounts.avatar("nope"), None)
    youtube_id = accs["youtube"]["id"]
    saved = accounts._avatar_file(youtube_id)
    check("the picture is a file in the account's folder", saved.is_file(), True)
    picture = b.get(f"/api/accounts/{youtube_id}/avatar")
    check("the page is served the picture", (picture.status_code, picture.headers["content-type"]), (200, "image/png"))
    check("...and nobody else can read it", a.get(f"/api/accounts/{youtube_id}/avatar").status_code, 404)
    kept = accounts.get(youtube_id)
    accounts.remove(youtube_id)                        # what Disconnect does
    check("disconnecting takes the picture away too", saved.is_file(), False)
    accounts._put(kept)                                # put it back: the rest of these checks use it
r = b.get("/oauth/tiktok/callback", params={"code": "x", "state": "made-up"})
check("a made-up return is refused", "connect_error" in r.headers["location"])
r = b.get("/oauth/tiktok/callback", params={"error": "access_denied"})
check("cancelling on the platform says so", "cancelled" in r.headers["location"])
loc = urlparse(a.get("/oauth/tiktok/start").headers["location"])
r = b.get("/oauth/tiktok/callback", params={"code": "c", "state": parse_qs(loc.query)["state"][0]})
check("one person's sign-in cannot be finished by another", "connect_error" in r.headers["location"])
check("an unknown platform does not exist", b.get("/oauth/myspace/start").status_code, 404)

# ---- the one-hour links Instagram fetches clips from
with ctx.as_user(user.id):
    jd = config.user_dir(user.id) / "jobs" / "job-12345678" / "clips"
jd.mkdir(parents=True)
(jd.parent / "job.json").write_text(json.dumps({"id": "job-12345678", "user": user.id, "dir": str(jd.parent), "clips": [], "status": "done",
                                                "creator": None, "created": time.time(), "options": {}, "source": {"type": "file"}}), encoding="utf-8")
(jd / "clip01.mp4").write_bytes(b"\x00" * 6_000)
from studio import jobs
jobs.load_user(user.id)
with ctx.as_user(user.id):
    link = accounts.clip_link("job-12345678", "clip01.mp4")
anon = TestClient(server.app, base_url=BASE)
path = urlparse(link).path
check("a signed link serves the clip to anyone, no sign-in", (anon.get(path).status_code, len(anon.get(path).content)), (200, 6000))
bad = path.replace(".mp4", "x.mp4")
check("a changed link does not", anon.get(bad).status_code, 404)
check("a made-up link does not", anon.get("/pub/abc.def.mp4").status_code, 404)
with ctx.as_user(user.id):
    old = accounts.clip_link("job-12345678", "clip01.mp4", seconds=-5)
check("an expired link does not", anon.get(urlparse(old).path).status_code, 404)

# ---- posting
with ctx.as_user(user.id):
    ig, ttacc = accounts.get(accs["instagram"]["id"]), accounts.get(accs["tiktok"]["id"])
    calls.clear()
    rid, url = accounts.instagram_upload(ig, jd / "clip01.mp4", "My caption", "job-12345678")
    made = next(c for c in calls if c[1].endswith("/17841/media"))
    check("Instagram: a Reel from the signed link", (made[2]["media_type"], made[2]["video_url"].startswith(BASE + "/pub/")), ("REELS", True))
    check("Instagram: published, with its link", (rid, url), ("media1", "https://www.instagram.com/reel/abc/"))
    check("Instagram: views, reach and comments are read", accounts.instagram_stats(ig, rid),
          {"views": 900, "reach": 700, "comments": 12})

    # with a Cloudflare R2 bucket configured the clip goes there, and Instagram gets a signed link to it
    config.R2_ACCOUNT_ID, config.R2_BUCKET, config.R2_KEY_ID = "acc1", "clips", "key1"
    config.r2_secret = lambda: "secret1"
    r2calls.clear(); calls.clear()
    rid, url = accounts.instagram_upload(ig, jd / "clip01.mp4", "Bucket caption", "job-12345678")
    puts = [c for c in r2calls if c[0] == "PUT"]
    check("R2: the clip is uploaded to the bucket first",
          (len(puts), puts[0][3].get("x-amz-content-sha256") if puts else ""), (1, "UNSIGNED-PAYLOAD"))
    check("R2: ...under a key for this clip",
          "/clips/" in puts[0][1] and puts[0][1].endswith("/job-12345678/clip01.mp4"), True)
    made = next(c for c in calls if c[1].endswith("/17841/media"))
    check("R2: Instagram is given a signed link to the bucket, not to this site",
          (made[2]["video_url"].startswith("https://acc1.r2.cloudflarestorage.com/clips/"),
           "X-Amz-Signature=" in made[2]["video_url"], BASE + "/pub/" in made[2]["video_url"]), (True, True, False))
    check("R2: the file is deleted once Instagram has it", [c[0] for c in r2calls], ["PUT", "DELETE"])
    keep_secret = config.r2_secret
    config.r2_secret = lambda: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY"
    check("R2: the request signing key matches Amazon's published worked example",
          r2._signing_key("20120215", "us-east-1", "iam").hex(),
          "f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d")
    config.r2_secret = keep_secret
    config.R2_ACCOUNT_ID = config.R2_BUCKET = config.R2_KEY_ID = ""

    fbacc = accounts.get(accs["facebook"]["id"])
    calls.clear()
    rid, url = accounts.facebook_upload(fbacc, jd / "clip01.mp4", "My caption")
    made = next(c for c in calls if c[1].endswith("/videos"))
    check("Facebook: the clip itself is sent to the Page", (made[2]["published"], made[2]["description"], made[4]["source"][0]),
          ("true", "My caption", "clip01.mp4"))
    check("Facebook: posted, with its link", (rid, url), ("fbvid1", "https://www.facebook.com/page/videos/1/"))
    check("Facebook: views, reach and comments are read", accounts.facebook_stats(fbacc, rid),
          {"views": 1234, "reach": 456, "comments": 5})

    uploads.clear(); calls.clear(); tt.update(audited=False, status=0, kind="")
    rid, url, inbox = accounts.tiktok_upload(ttacc, jd / "clip01.mp4", "My caption #fyp", "public")
    made = next(c for c in calls if c[1].endswith("/post/publish/inbox/video/init/"))
    check("TikTok: by default the clip goes to the person's own inbox",
          (inbox, url, "post_info" in made[2], made[2]["source_info"]["video_size"]), (True, "", False, 6000))
    check("TikTok: the file goes up in the pieces TikTok asked for", (len(uploads), uploads[0][2]["Content-Range"]),
          (1, "bytes 0-5999/6000"))
    from studio import posting
    with ctx.as_user(user.id):
        job = jobs.get("job-12345678")
        clip = {"id": "clip01", "status": "done", "file": "clip01.mp4", "title": "A clip", "hook": "H",
                "description": "D", "hashtags": [], "start": 0, "end": 20, "score": 80, "version": 1}
        job["clips"] = [clip]
        queued = posting.enqueue(job, clip, [ttacc["id"]], now=True)
        posting._post(queued[0])
    check("TikTok: the queue says it waits in the inbox instead of calling it posted",
          (queued[0]["status"], queued[0]["url"]), ("inbox", ""))

    accounts.save_settings({"tt_mode": "auto"})
    uploads.clear(); tt.update(audited=False, status=0, kind="")
    rid, url, inbox = accounts.tiktok_upload(ttacc, jd / "clip01.mp4", "My caption #fyp", "public")
    check("TikTok: an app not yet reviewed posts privately instead of failing", (tt["init"]["post_info"]["privacy_level"], url), ("SELF_ONLY", ""))
    check("TikTok: the whole file in one piece, with the right range", (len(uploads), uploads[0][2]["Content-Range"]), (1, "bytes 0-5999/6000"))
    check("TikTok: the account says why posts are private", "private" in accounts.get(ttacc["id"]).get("detail", ""))
    tt.update(audited=True, status=0)
    rid, url, inbox = accounts.tiktok_upload(ttacc, jd / "clip01.mp4", "My caption", "public")
    check("TikTok: posting automatically is not mistaken for the inbox", inbox, False)
    check("TikTok: once reviewed, public, with the video's link", (tt["init"]["post_info"]["privacy_level"], url),
          ("PUBLIC_TO_EVERYONE", "https://www.tiktok.com/@streamerclips/video/7300"))
    check("TikTok: big files go in pieces, the last taking the rest", accounts._tt_chunks(150_000_123), (10_000_000, 15))
    acc = accounts.get(ttacc["id"]); acc["expires"] = 0; accounts._put(acc)
    accounts._tt_token(accounts.get(ttacc["id"]))
    check("TikTok: an old sign-in is renewed, and the new refresh token kept", accounts.get(ttacc["id"])["refresh_token"], "tt-refresh-2")

# ---- sign-ins are encrypted on disk, and Meta can ask us to delete them
with ctx.as_user(user.id):
    raw_accounts = (accounts._dir() / "accounts.json").read_text(encoding="utf-8")
raw_apps = (config.DATA_DIR / "apps.json").read_text(encoding="utf-8")
check("posting sign-ins are encrypted on disk",
      any(t in raw_accounts for t in ("ig-long", "fb-page-token", "tt-access", "yt-refresh")), False)
check("the server's app secrets are encrypted on disk too", "facebook-secret-value" in raw_apps, False)
with ctx.as_user(user.id):
    check("...and both are still usable", (accounts.app_keys("facebook")[1], accounts.get(accs["instagram"]["id"])["token"]),
          ("facebook-secret-value", "ig-long"))
    check("the Facebook account remembers who signed in, so a deletion can be found",
          accounts.get(accs["facebook"]["id"])["fb_user_id"], "99001")

def signed_request(user_id, secret):
    body = base64.urlsafe_b64encode(json.dumps({"user_id": user_id, "algorithm": "HMAC-SHA256"}).encode()).decode().rstrip("=")
    sig = base64.urlsafe_b64encode(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest()).decode().rstrip("=")
    return f"{sig}.{body}"

page = anon.get("/data-deletion")
check("the deletion page is public, and says what it does", (page.status_code, "Deleting your data" in page.text), (200, True))
check("a deletion request not signed by Meta is refused",
      anon.post("/data-deletion", data={"signed_request": signed_request("17841", "not-the-secret")}).status_code, 400)
r = anon.post("/data-deletion", data={"signed_request": signed_request("17841", "facebook-secret-value")})
ig_deleted = r.json()
check("a signed request is answered with a confirmation code and a page",
      (r.status_code, len(ig_deleted.get("confirmation_code", "")), ig_deleted["url"].startswith(BASE + "/data-deletion?code=")),
      (200, 16, True))
left = {x["platform"] for x in b.get("/api/accounts").json()}
check("...and the Instagram account it was about is gone, while the others stay", left, {"youtube", "facebook", "tiktok"})
r = anon.post("/data-deletion", data={"signed_request": signed_request("99001", "facebook-secret-value")})
check("the Facebook sign-in deletes the Pages connected through it", (r.status_code, {x["platform"] for x in b.get("/api/accounts").json()}),
      (200, {"youtube", "tiktok"}))
check("the deletion is recorded for whoever asks about the code",
      any(n["code"] == r.json()["confirmation_code"] for n in json.loads((config.DATA_DIR / "deleted.json").read_text())), True)

# ---- Instagram through the Facebook app: one sign-in for Pages and the Instagram account linked to them
os.environ["XOCLIP_IG_VIA_FACEBOOK"] = "1"
check("Instagram is offered as soon as the Facebook app is set up", b.get("/api/status").json()["connect"]["instagram"], True)
loc, back = connect(b, "instagram")
q = parse_qs(loc.query)
check("Instagram through Facebook: Facebook's own sign-in page, asking to publish",
      (loc.netloc, q["client_id"][0], "instagram_content_publish" in q["scope"][0], "pages_manage_posts" in q["scope"][0]),
      ("www.facebook.com", "9876543210123456", True, False))
check("Instagram through Facebook: connected, as the account linked to the Page", "connected=instagram" in back.headers["location"], True)
os.environ["XOCLIP_FB_IG_CONFIG_ID"] = "14442229642211764"
with ctx.as_user(user.id):
    keep = parse_qs(urlparse(accounts.connect_url("instagram")).query)
check("Instagram through Facebook: its own configuration is used when one is saved",
      (keep.get("config_id"), keep.get("scope")), (["14442229642211764"], None))
os.environ.pop("XOCLIP_FB_IG_CONFIG_ID", None)
linked = next(x for x in b.get("/api/accounts").json() if x["platform"] == "instagram")
check("Instagram through Facebook: it says which Page it comes from",
      (linked["name"], linked["detail"]), ("@clipper_biz", "Page: Streamer Clips Page · 5,000 followers"))
with ctx.as_user(user.id):
    viafb = accounts.get(linked["id"])
    calls.clear()
    rid, url = accounts.instagram_upload(viafb, jd / "clip01.mp4", "Via Facebook", "job-12345678")
made = next(c for c in calls if c[1].endswith("/17841400000/media"))
check("Instagram through Facebook: posted on graph.facebook.com with the Page's token",
      (rid, url, made[2]["access_token"], "graph.instagram.com" in made[1]),
      ("fbmedia1", "https://www.instagram.com/reel/fb/", "fb-page-token", False))
os.environ.pop("XOCLIP_IG_VIA_FACEBOOK", None)

print("ALL PASSED" if not fails else f"{len(fails)} failed")
import shutil; db.engine.dispose(); shutil.rmtree(os.environ["XOCLIP_DATA"], ignore_errors=True)
sys.exit(1 if fails else 0)
