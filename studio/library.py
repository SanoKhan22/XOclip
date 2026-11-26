"""Favourites and collections: the two ways a person keeps track of their clips.

A favourite is a mark you flip on and off (a heart). A collection is a named group you build on purpose. They are
separate ideas but the same small file, `library.json` in the person's folder:

    {"favourites": ["c:<job>.<clip>", "j:<job>"],
     "collections": [{"id": "col_1a2b", "name": "Most viral", "created": 1795.1,
                      "clips": ["c:<job>.<clip>", "j:<job>"]}]}

A key is one clip ("c:" then the video and the clip) or a whole video ("j:"). A collection holds both, so a video
can be filed without picking it apart first. Nothing is copied: a clip is named by its video and its own id, so
editing or re-making a clip is seen at once, and whatever no longer exists quietly drops out the next time the file
is read.
"""
import json
import re
import secrets
import threading
import time
from pathlib import Path

from . import config, ctx, jobs

_lock = threading.RLock()
KEY = re.compile(r"^(?:j:[\w-]{4,60}|c:[\w-]{4,60}\.[\w-]{1,40})$")
CLIP = re.compile(r"^[\w-]{4,60}\.[\w-]{1,40}$")


def _key(k) -> str:
    """A whole video is "j:<video>", one clip is "c:<video>.<clip>". The first version of this file wrote clip keys
    without the "c:", so those are still read and are written back in the longer form."""
    if not isinstance(k, str):
        return ""
    if KEY.match(k):
        return k
    return "c:" + k if CLIP.match(k) else ""


def _file() -> Path:
    return config.user_dir(ctx.uid()) / "library.json"


def _read() -> dict:
    try:
        data = json.loads(_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    favs = [k for k in data.get("favourites", []) if isinstance(k, str) and KEY.match(k)]
    cols = []
    for c in data.get("collections", []):
        if not isinstance(c, dict) or not isinstance(c.get("id"), str):
            continue
        cols.append({"id": c["id"], "name": str(c.get("name") or "Untitled")[:60], "created": float(c.get("created") or 0),
                     "clips": [k for k in (_key(x) for x in c.get("clips", [])) if k]})
    return {"favourites": favs, "collections": cols}


def _write(data: dict):
    with _lock:
        f = _file()
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
        try:
            tmp.chmod(0o600)
        except OSError:
            pass
        tmp.replace(f)
    ctx.bump()


def _gone(data: dict) -> bool:
    """Drops what no longer exists: a deleted video, or a clip that was deleted or re-made away."""
    mine = {j["id"]: j for j in jobs.list_jobs()}

    def alive(key: str) -> bool:
        if key.startswith("j:"):
            return key[2:] in mine
        jid, cid = key[2:].split(".", 1)
        j = mine.get(jid)
        return bool(j and any(c["id"] == cid for c in j.get("clips", [])))

    before = json.dumps(data, sort_keys=True)
    data["favourites"] = [k for k in data["favourites"] if alive(k)]
    for c in data["collections"]:
        c["clips"] = [k for k in c["clips"] if alive(k)]
    return json.dumps(data, sort_keys=True) != before


def state() -> dict:
    """Favourites and collections, with anything that no longer exists dropped. Writes only when that changed."""
    data = _read()
    if _gone(data):
        _write(data)
    return data


def favourite(add, remove) -> dict:
    data = _read()
    add = [k for k in (add or []) if isinstance(k, str) and KEY.match(k)]
    drop = {k for k in (remove or []) if isinstance(k, str)}
    favs = [k for k in data["favourites"] if k not in drop and k not in add]
    data["favourites"] = favs + add
    _write(data)
    return data


def create(name: str) -> dict:
    data = _read()
    name = str(name or "").strip()[:60]
    if not name:
        raise ValueError("Give the collection a name.")
    if any(c["name"].lower() == name.lower() for c in data["collections"]):
        raise ValueError("There is already a collection with that name.")
    if len(data["collections"]) >= 100:
        raise ValueError("That is a lot of collections. Delete one you no longer use first.")
    data["collections"].append({"id": "col_" + secrets.token_hex(4), "name": name, "created": time.time(), "clips": []})
    _write(data)
    return data


def _find(data: dict, cid: str) -> dict:
    c = next((x for x in data["collections"] if x["id"] == cid), None)
    if not c:
        raise ValueError("That collection is not here any more.")
    return c


def rename(cid: str, name: str) -> dict:
    data = _read()
    c = _find(data, cid)
    name = str(name or "").strip()[:60]
    if not name:
        raise ValueError("Give the collection a name.")
    c["name"] = name
    _write(data)
    return data


def delete(cid: str) -> dict:
    data = _read()
    _find(data, cid)
    data["collections"] = [c for c in data["collections"] if c["id"] != cid]
    _write(data)
    return data


def clips(cid: str, add=None, remove=None) -> dict:
    """Adds or removes saved keys, a whole video or one clip. The video and its clips are untouched: this is only
    which collection they are filed in."""
    data = _read()
    c = _find(data, cid)
    drop = {k for k in (_key(x) for x in (remove or [])) if k}
    keep = [k for k in c["clips"] if k not in drop]
    for k in add or []:
        k = _key(k)
        if k and k not in keep:
            keep.append(k)
    c["clips"] = keep[:1000]
    _write(data)
    return data


def forget(uid: str = "") -> None:
    """Used when an account goes: nothing of theirs is left behind."""
    try:
        _file().unlink(missing_ok=True)
    except OSError:
        pass
