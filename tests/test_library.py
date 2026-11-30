"""Favourites and collections: adding, renaming, removing, and dropping what no longer exists. Runs on the code
directly with its own empty data folder, so nothing outside it is touched."""
import json
import os
import sys
import tempfile
import time

os.environ["XOCLIP_DATA"] = tempfile.mkdtemp(prefix="pc-library-")
os.environ["DATABASE_URL"] = ""
sys.path.insert(0, ".")
from studio import auth, config, ctx, db, jobs, library  # noqa: E402

db.init()
fails = []


def check(name, got, want=True):
    ok = want(got) if callable(want) else got == want
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"   got {got!r}"))
    if not ok:
        fails.append(name)


def person(email, jid):
    u, _ = auth._create(email, email.split("@")[0], password_hash="x")
    # a video with two clips, so a collection has something real to point at
    d = config.user_dir(u.id) / "jobs" / jid
    (d / "clips").mkdir(parents=True)
    job = {"id": jid, "user": u.id, "dir": str(d), "status": "done", "created": time.time(),
           "creator": None, "options": {}, "source": {"type": "file"}, "stage": "Done",
           "clips": [{"id": "clip01", "status": "done", "start": 0, "end": 20, "title": "One", "score": 80},
                     {"id": "clip02", "status": "done", "start": 30, "end": 50, "title": "Two", "score": 70}]}
    (d / "job.json").write_text(json.dumps(job), encoding="utf-8")
    with ctx.as_user(u.id):
        jobs.load_user(u.id)
    return u


a = person("a@example.com", "job-a0000001")
b = person("b@example.com", "job-b0000001")

with ctx.as_user(a.id):
    check("a new person has no favourites and no collections", library.state(), {"favourites": [], "collections": []})

    library.favourite(add=["c:job-a0000001.clip01", "j:job-a0000001"], remove=[])
    check("a clip and a video can be favourites", len(library.state()["favourites"]), 2)
    library.favourite(add=[], remove=["c:job-a0000001.clip01"])
    check("a favourite comes off again", library.state()["favourites"], ["j:job-a0000001"])
    library.favourite(add=["not a key", "c:../etc.passwd"], remove=[])
    check("a made-up name is not stored", len(library.state()["favourites"]), 1)

    library.create("Most viral")
    made = library.state()["collections"]
    check("a collection is made with a name", (len(made), made[0]["name"], made[0]["clips"]), (1, "Most viral", []))
    cid = made[0]["id"]
    try:
        library.create("most viral")
        check("a second collection with the same name is refused", "made one", "refused")
    except ValueError:
        check("a second collection with the same name is refused", True)

    library.clips(cid, add=["job-a0000001.clip01", "c:job-a0000001.clip02", "job-a0000001.clip01"])
    check("clips go in once each, whichever way they are written", library.state()["collections"][0]["clips"],
          ["c:job-a0000001.clip01", "c:job-a0000001.clip02"])
    library.clips(cid, remove=["c:job-a0000001.clip01"])
    check("a clip can be taken out", library.state()["collections"][0]["clips"], ["c:job-a0000001.clip02"])
    library.clips(cid, add=["j:job-a0000001"])
    check("a whole video can be filed next to a clip", library.state()["collections"][0]["clips"],
          ["c:job-a0000001.clip02", "j:job-a0000001"])
    library.clips(cid, add=["nonsense"])
    check("a clip that is not named properly is ignored", len(library.state()["collections"][0]["clips"]), 2)
    library.clips(cid, remove=["j:job-a0000001"])
    check("a whole video can be taken out again", library.state()["collections"][0]["clips"], ["c:job-a0000001.clip02"])
    library.clips(cid, add=["j:job-a0000001"])

    library.rename(cid, "Best of the week")
    check("a collection can be renamed", library.state()["collections"][0]["name"], "Best of the week")

    # the clip it points at is deleted: the next look drops it, and the collection stays
    jobs.delete("job-a0000001")
    st = library.state()
    check("a clip that no longer exists is dropped", st["collections"][0]["clips"], [])
    check("... and the collection itself stays", len(st["collections"]), 1)
    check("... and so does the video favourite, which has also gone", st["favourites"], [])

    library.delete(cid)
    check("a collection can be deleted", library.state()["collections"], [])

with ctx.as_user(b.id):
    check("one person's collections are not another's", library.state(), {"favourites": [], "collections": []})
    # a file written by the first version of this store: clips named without the "c:" in front
    (config.user_dir(b.id) / "library.json").write_text(json.dumps(
        {"favourites": ["j:job-b0000001"],
         "collections": [{"id": "col_old0001", "name": "Old", "created": 1,
                          "clips": ["job-b0000001.clip01", "j:job-b0000001"]}]}), encoding="utf-8")
    check("an old-style clip key is still read", library.state()["collections"][0]["clips"],
          ["c:job-b0000001.clip01", "j:job-b0000001"])

print("\n%d failed" % len(fails) if fails else "\nALL PASSED")
sys.exit(1 if fails else 0)
