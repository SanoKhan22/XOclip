"""The speech-to-text model: downloaded once, by itself, the first time it is needed.

Nothing has to be run by hand. (python -m studio.fetch_model still works, for getting it ahead of time.) It is
about 480 MB. It is unpacked next to where it will live and moved into place only when it is whole, so a download
that was cut off can never leave half a model behind."""
import json
import shutil
import tarfile
import threading
import urllib.request

from . import config

URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{config.ASR_MODEL_NAME}.tar.bz2"

# The archive this build expects, by SHA-256 (Goals.md G4.3: "place model assets behind version and checksum").
#
# Measured from a real download of the v2-int8 archive, not copied from a release note. The version is pinned in
# `config.ASR_MODEL_NAME` and the bytes are pinned here, so a replaced archive - by an upstream re-upload, a mirror, or
# anything sitting between this machine and GitHub - is caught rather than unpacked and run.
#
# A checksum is not a substitute for verifying WHO published the file; it verifies that the bytes are the ones this build
# was tested against. Both matter, and this is the half that can be checked offline.
MODEL_SHA256 = "6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714"
# Kept beside the hash so the pair is self-describing: this is the size the hash was taken over.
MODEL_BYTES = 482440461
_lock = threading.Lock()
state = {"doing": False, "percent": 0, "error": ""}


def ready() -> bool:
    """Is the whole model there: the word list and all three parts?"""
    d = config.ASR_MODEL_DIR
    if not (d / "tokens.txt").is_file():
        return False
    if not all(any(d.glob(f"{part}*.onnx")) for part in ("encoder", "decoder", "joiner")):
        return False
    # The record of WHICH archive produced these files. Written only after a verified unpack, so its absence means the
    # files were put there some other way - a hand copy, an older build - and the build cannot claim they were checked.
    stamp = d / "SOURCE.json"
    if not stamp.is_file():
        return False
    try:
        return json.loads(stamp.read_text(encoding="utf-8")).get("sha256") == MODEL_SHA256
    except (OSError, ValueError):
        return False


def digest(path) -> str:
    """SHA-256 of a file, read in chunks so a 480 MB archive does not have to fit in memory."""
    import hashlib

    running = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            running.update(block)
    return running.hexdigest()


def verify(path, expected: str | None = None) -> None:
    """Refuse an archive whose bytes are not the ones this build expects.

    Raises `OSError` naming both digests, because the useful question when this fires is "what did I actually get", not just
    "the download failed". Unpinning with `expected=""` is possible and deliberately awkward: an operator who means it can,
    and has to say so explicitly.
    """
    want = MODEL_SHA256 if expected is None else expected
    if not want:
        return
    got = digest(path)
    if got != want:
        raise OSError(f"the speech model download does not match the expected checksum "
                      f"(expected {want[:16]}…, got {got[:16]}…)")


def _progress(blocks, size, total):
    if total > 0:
        state["percent"] = min(99, int(blocks * size * 100 / total))


def ensure() -> None:
    """Make sure the model is on this computer, downloading it if it is not. One download at a time: anything else
    that needs the model meanwhile waits for it here."""
    if ready():
        return
    with _lock:
        if ready():
            return
        state.update(doing=True, percent=0, error="")
        print("\n  Downloading the speech model (one time, about 480 MB)...\n", flush=True)
        config.MODELS_DIR.mkdir(parents=True, exist_ok=True)
        tmp, part = config.MODELS_DIR / "speech-model.tar.bz2", config.MODELS_DIR / "speech-model.unpacking"
        try:
            urllib.request.urlretrieve(URL, tmp, _progress)
            verify(tmp)
            shutil.rmtree(part, ignore_errors=True)
            part.mkdir()
            with tarfile.open(tmp, "r:bz2") as t:
                for m in t.getmembers():  # only plain files and folders that stay inside the unpacking folder
                    if (m.isfile() or m.isdir()) and not m.name.startswith(("/", "..")) and ".." not in m.name.split("/"):
                        t.extract(m, part)
            got = part / config.ASR_MODEL_NAME
            if not got.is_dir():
                raise OSError("the download did not contain the model")
            # Written into the unpacked folder BEFORE it is moved into place, so the record and the files cannot be
            # separated by a crash between the two.
            (got / "SOURCE.json").write_text(json.dumps(
                {"name": config.ASR_MODEL_NAME, "sha256": MODEL_SHA256, "bytes": MODEL_BYTES,
                 "url": URL}, indent=2), encoding="utf-8")
            shutil.rmtree(config.ASR_MODEL_DIR, ignore_errors=True)        # a half-finished one from before
            got.rename(config.ASR_MODEL_DIR)
            print("  Speech model ready.\n", flush=True)
        except Exception as e:  # noqa: BLE001
            state["error"] = str(e)[-200:]
            raise RuntimeError("XOclip couldn't download its speech model (about 480 MB, needed once). Check the "
                               "internet connection and free disk space, then try again.") from e
        finally:
            state["doing"] = False
            tmp.unlink(missing_ok=True)
            shutil.rmtree(part, ignore_errors=True)


def main():
    if ready():
        print("Speech model already present.")
        return
    ensure()


if __name__ == "__main__":
    main()
