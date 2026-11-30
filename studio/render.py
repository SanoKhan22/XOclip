"""Turns a time range into a vertical clip: 9:16 layout, bouncy word captions, hook title, cover."""
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from . import config, reframe, roman, trace
from .media import NO_WINDOW, run

W, H = config.OUT_W, config.OUT_H

# The size the video is actually encoded at. Captions are written for a 1080x1920 frame and the caption engine scales
# them onto whatever frame it is given, so a smaller frame is the same clip for about half the work: a 720p source
# blown up to 1080x1920 has twice the pixels to encode and no more detail in them.
OUT_SIZES = {1080: (1080, 1920), 720: (720, 1280), 480: (480, 854), 360: (360, 640)}


def out_size(quality=None):
    """The frame size a clip is encoded at for the quality chosen when the video was added."""
    try:
        quality = int(quality or 0)
    except (TypeError, ValueError):
        quality = 0
    return OUT_SIZES.get(quality, OUT_SIZES[1080])

# ASS colours are &HBBGGRR. `size` is the ASS font size (line height); _Font turns it into real pixels.
STYLES = {
    "bounce": {"label": "Bounce", "font": "Poppins ExtraBold", "size": 132, "base": "FFFFFF", "active": "00F0FF",
               "strong": "FFFFFF", "outline": 7, "pop": 112, "upper": True, "per": 3},
    "hype": {"label": "Hype", "font": "Anton", "size": 152, "base": "FFFFFF", "active": "3C3CFF",
             "strong": "00D7FF", "outline": 7, "pop": 114, "upper": True, "per": 2},
    "clean": {"label": "Clean", "font": "Poppins ExtraBold", "size": 100, "base": "FFFFFF", "active": "6BD7FF",
              "strong": "FFFFFF", "outline": 5, "pop": 106, "upper": False, "per": 4},
}
HOOK = {"font": "Poppins ExtraBold", "size": 96, "ink": "14100E", "box": "FFFFFF", "pad_x": 36, "pad_y": 22, "radius": 26,
        "max_w": 900}
FONT_FILES = {"Poppins ExtraBold": "Poppins-ExtraBold.ttf", "Anton": "Anton-Regular.ttf", "Archivo Black": "ArchivoBlack-Regular.ttf"}
CAP_MAX_W = 960   # captions never run wider than this, whatever is said


class _Font:
    """Measures text exactly as the renderer will draw it, so every word can be placed by hand: the highlighted
    word can grow without pushing its neighbours, and the heading box fits its text."""
    _cache: dict = {}

    def __init__(self, name):
        import struct
        path = Path(__file__).resolve().parent / "fonts" / FONT_FILES.get(name, FONT_FILES["Poppins ExtraBold"])
        d = path.read_bytes()
        tables = {}
        for i in range(struct.unpack(">H", d[4:6])[0]):
            tag, _, off, _ = struct.unpack(">4sIII", d[12 + 16 * i: 28 + 16 * i])
            tables[tag] = off
        self.upm = struct.unpack(">H", d[tables[b"head"] + 18: tables[b"head"] + 20])[0]
        o = tables[b"OS/2"]
        self.asc, self.desc = struct.unpack(">HH", d[o + 74: o + 78])      # what the renderer sizes the font by
        self.cap = struct.unpack(">h", d[o + 88: o + 90])[0] or int(self.upm * 0.7)
        self.path = str(path)
        self._pil = {}

    @classmethod
    def get(cls, name):
        if name not in cls._cache:
            cls._cache[name] = cls(name)
        return cls._cache[name]

    def em(self, size):
        return size * self.upm / (self.asc + self.desc)

    def width(self, text, size):
        """Pixels wide at this ASS size."""
        try:
            from PIL import ImageFont
            if "f" not in self._pil:
                self._pil["f"] = ImageFont.truetype(self.path, 200)
            return self._pil["f"].getlength(text) * self.em(size) / 200
        except Exception:  # noqa: BLE001 - no measuring library: a fair estimate keeps clips rendering
            return len(text) * self.em(size) * 0.62

    def cap_shift(self, size):
        """How far below the anchor the middle of a capital letter sits when text is centred on a point."""
        return ((self.asc - self.desc) / 2 - self.cap / 2) * size / (self.asc + self.desc)


CAPTION_LEAD = 0.0  # measured: word stamps are within 0.15 s of the voice, so no shift is needed
def install_fonts():
    """Copy the bundled caption fonts next to the data, so captions look the same on every machine and server."""
    src = Path(__file__).resolve().parent / "fonts"
    for f in src.glob("*.ttf"):
        if not (config.FONTS_DIR / f.name).exists():
            shutil.copyfile(f, config.FONTS_DIR / f.name)


LAYOUTS = {"blur": "Full frame + blurred fill", "zoom": "Zoomed in + blurred fill", "crop": "Fill the screen (centre crop)",
           "smart": "Smart frame (follows speaker)",
           "gameplay": "Gameplay + facecam with placement options"}


def _ts(t):
    t = max(0.0, t)
    h, m = int(t // 3600), int(t % 3600 // 60)
    return f"{h}:{m:02d}:{t % 60:05.2f}"


def _clean(text):
    return re.sub(r"[\x00-\x1f\x7f]+", " ", re.sub(r"[{}\\]", "", str(text))).strip()


def _key(word):
    """A word reduced to what a match compares: letters and digits only, lower case.

    It used to keep only a-z, so a word in any other script came out as "" and could never be marked as the punch,
    and every such word matched every other. Letters of every script are kept now; a caption word is compared to a
    highlight in whatever script either happens to be in."""
    return "".join(ch for ch in str(word).lower() if ch.isalnum() or ch == "'")


def _groups(words, per):
    out, cur = [], []
    for w in words:
        if cur and (len(cur) >= per or sum(len(x["w"]) for x in cur) + len(w["w"]) > 16
                    or w["s"] - cur[-1]["e"] > 0.45 or roman.ends_sentence(cur[-1]["w"])):
            out.append(cur)
            cur = []
        cur.append(w)
    if cur:
        out.append(cur)
    return out


def geometry(src_w, src_h, layout):
    """Where the video sits in the 1080x1920 frame, and where hook and captions go."""
    if src_h >= src_w and layout != "crop":
        layout = "crop"  # already vertical or square: nothing to gain from a blurred fill
    if layout == "blur":
        fg_h = min(H, int(round(W * src_h / src_w / 2)) * 2)
    elif layout == "zoom":
        fg_h = 1000
    else:
        fg_h = H
    top = (H - fg_h) // 2
    if layout in ("crop", "smart", "gameplay"):
        return layout, fg_h, 300, 1380
    return layout, fg_h, max(230, top - 190), min(1640, top + fg_h + 180)


def _hook_events(hook, dur, y):
    """The heading: dark text in a white rounded box that fits it, on one line or two balanced ones."""
    f, size = _Font.get(HOOK["font"]), HOOK["size"]
    words = hook.split()
    if not words:
        return []
    lines = [" ".join(words)]
    if f.width(lines[0], size) > HOOK["max_w"] and len(words) > 1:      # two lines, split where they come out most even
        cut = min(range(1, len(words)), key=lambda i: max(f.width(" ".join(words[:i]), size), f.width(" ".join(words[i:]), size)))
        lines = [" ".join(words[:cut]), " ".join(words[cut:])]
    widest = max(f.width(l, size) for l in lines)
    if widest > HOOK["max_w"]:
        size = max(40, int(size * HOOK["max_w"] / widest))
        widest = max(f.width(l, size) for l in lines)
    line_h = f.em(size) * 1.16
    bw, bh = widest + 2 * HOOK["pad_x"], line_h * len(lines) + 2 * HOOK["pad_y"]
    x0, y0, r = (W - bw) / 2, y - bh / 2, min(HOOK["radius"], bh / 2)
    x1, y1 = x0 + bw, y0 + bh
    n = lambda v: f"{v:.0f}"                                                         # noqa: E731
    box = (f"m {n(x0 + r)} {n(y0)} l {n(x1 - r)} {n(y0)} b {n(x1)} {n(y0)} {n(x1)} {n(y0)} {n(x1)} {n(y0 + r)} "
           f"l {n(x1)} {n(y1 - r)} b {n(x1)} {n(y1)} {n(x1)} {n(y1)} {n(x1 - r)} {n(y1)} "
           f"l {n(x0 + r)} {n(y1)} b {n(x0)} {n(y1)} {n(x0)} {n(y1)} {n(x0)} {n(y1 - r)} "
           f"l {n(x0)} {n(y0 + r)} b {n(x0)} {n(y0)} {n(x0)} {n(y0)} {n(x0 + r)} {n(y0)}")
    span = f"{_ts(0)},{_ts(dur)}"
    ev = [f"Dialogue: 3,{span},Hook,,0,0,0,,{{\\an7\\pos(0,0)\\fad(160,0)\\c&H{HOOK['box']}&\\p1}}{box}{{\\p0}}"]
    for i, line in enumerate(lines):
        cy = y - line_h * (len(lines) - 1) / 2 + i * line_h - f.cap_shift(size)
        ev.append(f"Dialogue: 4,{span},Hook,,0,0,0,,{{\\an5\\pos({W // 2},{cy:.0f})\\fad(160,0)\\fs{size}}}{line}")
    return ev


def build_ass(words, start, end, hook, style_name, highlight, hook_y, cap_y) -> str:
    st = STYLES.get(style_name, STYLES["bounce"])
    words = [dict(w, s=w["s"] - CAPTION_LEAD, e=w["e"] - CAPTION_LEAD) for w in words]
    strong = {_key(h) for h in highlight if _key(h)}
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {W}
PlayResY: {H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,{st['font']},{st['size']},&H00{st['base']},&H00{st['base']},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,{st['outline']},0,5,0,0,0,1
Style: Hook,{HOOK['font']},{HOOK['size']},&H00{HOOK['ink']},&H00{HOOK['ink']},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    dur = end - start
    ev = _hook_events(_clean(hook), dur, hook_y)
    f = _Font.get(st["font"])
    inside = [dict(w, w=_clean(w["w"])) for w in words if w["s"] >= start - 0.05 and w["s"] < end]
    inside = sorted((w for w in inside if w["w"]), key=lambda w: w["s"])
    for i, w in enumerate(inside[:-1]):
        w["e"] = max(w["s"], min(w["e"], inside[i + 1]["s"]))
    groups = _groups(inside, st["per"])
    for gi, g in enumerate(groups):
        g_start = max(0.0, g[0]["s"] - start)
        g_end = min(g[-1]["e"] + 0.25, groups[gi + 1][0]["s"] if gi + 1 < len(groups) else end) - start
        if g_end - g_start < 0.02:
            continue
        texts = []
        for x in g:
            t = re.sub(r"[.,;:]+$", "", x["w"])
            texts.append(t.upper() if st["upper"] else t)
        if not all(roman.drawable(t) for t in texts):
            # A script the caption font cannot draw (Japanese, Thai, Chinese...): its words cannot be measured, so
            # they are not placed one by one. The line is drawn whole and centred, in a font the system has for it.
            line = " ".join(texts)
            fs = max(44, min(int(st["size"] * 0.7), int(1500 / max(1, len(line)) * 1.6)))
            ev.append(f"Dialogue: 1,{_ts(g_start)},{_ts(g_end)},Cap,,60,60,0,,{{\\an5\\pos({W // 2},{cap_y:.0f})\\q0\\fs{fs}}}{line}")
            continue
        size = st["size"]
        gap = f.width("n n", size) - 2 * f.width("n", size) + (2 * st["outline"] + 6) * size / st["size"]   # a space, plus room for both outlines
        total = sum(f.width(t, size) for t in texts) + gap * (len(texts) - 1)
        if total > CAP_MAX_W:                                  # a long phrase: shrink it to fit, never run off the frame
            size = max(36, int(size * CAP_MAX_W / total))
            gap = f.width("n n", size) - 2 * f.width("n", size) + (2 * st["outline"] + 6) * size / st["size"]   # a space, plus room for both outlines
            total = sum(f.width(t, size) for t in texts) + gap * (len(texts) - 1)
        cy = cap_y - f.cap_shift(size)
        x = (W - total) / 2
        p = st["pop"]
        for i, (w, t) in enumerate(zip(g, texts)):
            wd = f.width(t, size)
            p = max(104, min(st["pop"], 100 + int(2200 / max(wd, 1))))   # long words grow less, so they never touch their neighbours
            pos = f"\\an5\\pos({x + wd / 2:.0f},{cy:.0f})\\fs{size}"
            x += wd + gap
            a = max(g_start, w["s"] - start)
            b = (g[i + 1]["s"] - start) if i + 1 < len(g) else g_end
            base = st["strong"] if _key(w["w"]) in strong else st["base"]
            if a - g_start >= 0.02:                                                   # waiting to be said
                ev.append(f"Dialogue: 1,{_ts(g_start)},{_ts(a)},Cap,,0,0,0,,{{{pos}\\c&H{base}&}}{t}")
            if b - a >= 0.02:                                                         # being said: colour and a quick pop, in front
                ev.append(f"Dialogue: 2,{_ts(a)},{_ts(b)},Cap,,0,0,0,,{{{pos}\\c&H{st['active']}&\\fscx94\\fscy94"
                          f"\\t(0,90,\\fscx{p}\\fscy{p})\\t(90,200,\\fscx{p - 5}\\fscy{p - 5})}}{t}")
            if g_end - b >= 0.02:                                                     # said
                ev.append(f"Dialogue: 1,{_ts(b)},{_ts(g_end)},Cap,,0,0,0,,{{{pos}\\c&H{base}&\\fscx{p - 5}\\fscy{p - 5}"
                          f"\\t(0,90,\\fscx100\\fscy100)}}{t}")
    return head + "\n".join(ev) + "\n"


PIP_W = 380            # how wide the facecam is in the 1080-wide frame
PIP_MARGIN = 26


def _filter(layout, fg_h, facecam=None, facecam_mode="overlay", facecam_corner="top-right",
            facecam_side="top", facecam_ratio=30, crop_plan=None, out=None, rate=None):
    # Every size written for the 1080x1920 frame above is scaled by k, so one frame size is encoded and the captions
    # (drawn for 1080x1920) are scaled onto it by the caption engine.
    ow, oh = out or (W, H)
    k = oh / H
    fps = f"fps={rate or config.OUT_FPS}"
    if layout == "smart" and crop_plan and crop_plan.get("crop_w"):
        cw, ch, x0 = crop_plan["crop_w"], crop_plan["crop_h"], crop_plan["x0"]
        cmd_part = "sendcmd=f='reframe.cmd'," if crop_plan.get("lines") else ""
        return (f"[0:v]{fps},{cmd_part}"
                f"crop@c=w={cw}:h={ch}:x={x0}:y=0,scale={ow}:{oh},setsar=1[v0];")
    if layout == "gameplay" and facecam and len(facecam) == 4:
        fx, fy, fw, fh = (int(v) for v in facecam)
        pip_w = max(2, int(round(PIP_W * k)) // 2 * 2)
        margin = int(round(PIP_MARGIN * k))
        if fw > 8 and fh > 8 and facecam_mode == "split":
            face_h = max(2, min(oh - 2, int(round(oh * int(facecam_ratio) / 200)) * 2))
            game_h = oh - face_h
            stack = "[p][g]" if facecam_side == "top" else "[g][p]"
            return (f"[0:v]{fps},split=2[base][fc];"
                    f"[base]scale={ow}:{game_h}:force_original_aspect_ratio=increase,crop={ow}:{game_h},setsar=1[g];"
                    f"[fc]crop={fw}:{fh}:{fx}:{fy},scale={ow}:{face_h}:force_original_aspect_ratio=increase,"
                    f"crop={ow}:{face_h},setsar=1[p];"
                    f"{stack}vstack=inputs=2,setsar=1[v0];")
        if fw > 8 and fh > 8:
            # The gameplay stays full-screen while the facecam sits in the chosen corner.
            pip_h = max(2, int(round(pip_w * fh / fw)))
            x = margin if facecam_corner.endswith("left") else ow - pip_w - margin
            y = margin if facecam_corner.startswith("top") else oh - pip_h - margin
            return (f"[0:v]{fps},split=2[base][fc];"
                    f"[base]scale={ow}:{oh}:force_original_aspect_ratio=increase,crop={ow}:{oh},setsar=1[b];"
                    f"[fc]crop={fw}:{fh}:{fx}:{fy},scale={pip_w}:{pip_h},setsar=1[p];"
                    f"[b][p]overlay={x}:{y}[v0];")
    if layout in ("crop", "smart") or (layout == "gameplay" and not facecam):
        return f"[0:v]{fps},scale={ow}:{oh}:force_original_aspect_ratio=increase,crop={ow}:{oh},setsar=1[v0];"
    bg_w, bg_h = max(2, int(round(270 * k)) // 2 * 2), max(2, int(round(480 * k)) // 2 * 2)
    fg = max(2, min(oh, int(round(fg_h * k)) // 2 * 2))
    return (f"[0:v]{fps},split=2[a][b];"
            f"[a]scale={bg_w}:{bg_h}:force_original_aspect_ratio=increase,crop={bg_w}:{bg_h},boxblur=6:2,"
            f"scale={ow}:{oh},eq=brightness=-0.14:saturation=1.15[bg];"
            f"[b]scale={ow}:{fg}:force_original_aspect_ratio=increase,crop={ow}:{fg}[fg];"
            f"[bg][fg]overlay=0:(H-h)/2,setsar=1[v0];")


def _hook_y(layout, hook_y, facecam=None, facecam_corner="top-right"):
    """Where the heading goes. In the gameplay layout the webcam sits in the top corner, so a heading
    across the top would run under it: it goes just below the picture instead."""
    if layout == "gameplay" and facecam and len(facecam) == 4 and facecam[2] > 8 and facecam_corner.startswith("top"):
        return PIP_MARGIN + int(round(PIP_W * facecam[3] / facecam[2])) + 32
    return hook_y


def _text_positions(layout, hook_y, cap_y, facecam, mode, corner, side, ratio):
    if layout != "gameplay" or not facecam or len(facecam) != 4:
        return hook_y, cap_y
    if mode == "split":
        face_h = max(2, min(H - 2, int(round(H * int(ratio) / 200)) * 2))
        game_h = H - face_h
        game_top = face_h if side == "top" else 0
        return game_top + int(game_h * 0.24), game_top + int(game_h * 0.70)
    hook_y = _hook_y(layout, hook_y, facecam, corner)
    if corner.startswith("bottom") and facecam[2] > 8:
        pip_h = PIP_W * facecam[3] / facecam[2]
        cap_y = max(250, min(cap_y, int(H - pip_h - PIP_MARGIN - 100)))
    return hook_y, cap_y


_qsv_ok = None
RENDER_SECONDS = 600      # one clip's video encode; far beyond normal, so a frozen encoder is stopped, not waited on


def render_clip(src: Path, out_dir: Path, name: str, clip: dict, words: list, src_w: int, src_h: int,
                quality=None, src_fps=None) -> dict:
    """Writes <name>.mp4, <name>.jpg and <name>.ass into out_dir. Returns file names."""
    out_dir.mkdir(parents=True, exist_ok=True)
    frame = out_size(quality)
    # Never make frames the source does not have: a 24 fps video does not become smoother by being stored at 30, it
    # only costs a quarter more encoding time. Slower videos are kept at 24 so the captions still pop smoothly, and a
    # source whose rate we could not read keeps the normal 30 rather than being slowed down on a guess.
    rate = config.OUT_FPS
    if src_fps:
        try:
            rate = min(config.OUT_FPS, max(24, int(round(float(src_fps)))))
        except (TypeError, ValueError):
            rate = config.OUT_FPS
    start, end = clip["start"], clip["end"]
    layout, fg_h, hook_y, cap_y = geometry(src_w, src_h, clip.get("layout", "blur"))
    face = clip.get("facecam")
    if layout == "gameplay" and not (face and len(face) == 4):
        layout = "crop"     # no webcam found: the game fills the screen, which is still the right shape
    crop_plan = None
    if layout == "smart" and src_w > src_h:
        crop_plan = reframe.analyze_clip(src, start, end, src_w, src_h, W, H)
        if crop_plan and crop_plan.get("fallback") == "blur":
            layout, fg_h, hook_y, cap_y = geometry(src_w, src_h, "blur")
            crop_plan = None
    facecam_mode = clip.get("facecam_mode", "overlay")
    facecam_corner = clip.get("facecam_corner", "top-right")
    facecam_side = clip.get("facecam_side", "top")
    facecam_ratio = clip.get("facecam_ratio", 30)
    hook_y, cap_y = _text_positions(layout, hook_y, cap_y, face, facecam_mode,
                                    facecam_corner, facecam_side, facecam_ratio)
    ass = build_ass(words if clip.get("captions", True) else [], start, end, clip.get("hook", ""), clip.get("style", "bounce"),
                    clip.get("highlight_words", []), hook_y, cap_y)
    # The clip is made in a short work folder and moved into place afterwards. The caption step of ffmpeg cannot
    # open files whose full path is longer than 260 characters on Windows, which a data folder deep inside other
    # folders easily reaches. Inside the work folder every name is short and relative (a drive colon would also
    # break the filter syntax).
    work = Path(tempfile.mkdtemp(prefix="pk"))
    try:
        return _render_in(work, src, out_dir, name, start, end, layout, fg_h, ass, face=face,
                          facecam_mode=facecam_mode, facecam_corner=facecam_corner,
                          facecam_side=facecam_side, facecam_ratio=facecam_ratio, crop_plan=crop_plan,
                          out=frame, rate=rate)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _render_in(work: Path, src: Path, out_dir: Path, name: str, start, end, layout, fg_h, ass: str, face=None,
               facecam_mode="overlay", facecam_corner="top-right", facecam_side="top", facecam_ratio=30,
               crop_plan=None, out=None, rate=None) -> dict:
    global _qsv_ok
    (work / f"{name}.ass").write_text(ass, encoding="utf-8")
    if crop_plan and crop_plan.get("lines"):
        (work / "reframe.cmd").write_text("\n".join(crop_plan["lines"]) + "\n", encoding="utf-8")
    (work / "f").mkdir()
    for f in config.FONTS_DIR.glob("*.ttf"):
        shutil.copyfile(f, work / "f" / f.name)
    fc = (_filter(layout, fg_h, face, facecam_mode, facecam_corner, facecam_side, facecam_ratio, crop_plan,
                  out=out, rate=rate)
          + f"[v0]ass={name}.ass:fontsdir=f[v]")
    base = ["ffmpeg", "-y", "-v", "error", "-threads", str(config.FFMPEG_THREADS),
            "-filter_threads", str(config.FFMPEG_FILTER_THREADS),
            "-filter_complex_threads", str(config.FFMPEG_FILTER_THREADS),
            "-ss", f"{start:.2f}", "-t", f"{end - start:.2f}", "-i", str(src),
            "-filter_complex", fc, "-map", "[v]", "-map", "0:a:0", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11",
            "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart", "-pix_fmt"]
    encoders = []
    if _qsv_ok is not False:
        encoders.append(("qsv", ["nv12", "-c:v", "h264_qsv", "-global_quality", "23", "-preset", "fast"]))
    encoders.append(("x264", ["yuv420p", "-c:v", "libx264", "-crf", "21", "-preset", "veryfast",
                              "-threads", str(config.FFMPEG_THREADS)]))
    err = None
    for label, enc in encoders:
        began = time.time()
        p = subprocess.run(base + enc + [f"{name}.mp4"], cwd=work, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", creationflags=NO_WINDOW, timeout=RENDER_SECONDS)
        took = int((time.time() - began) * 1000)
        trace.event("encode", clip=name, encoder=label, ok=p.returncode == 0, ms=took,
                    layout=layout, smart=bool(crop_plan), seconds=round(end - start, 1),
                    frame=f"{(out or (W, H))[0]}x{(out or (W, H))[1]}", fps=rate or config.OUT_FPS,
                    threads=config.FFMPEG_THREADS, error=(p.stderr[-160:] if p.returncode else None))
        if p.returncode == 0:
            if label == "qsv":
                _qsv_ok = True
            break
        err = p.stderr[-1200:]
        if label == "qsv":
            _qsv_ok = False
    else:
        raise RuntimeError(f"Render failed: {err}")
    cover_t = min(1.2, (end - start) / 2)
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{cover_t:.2f}", "-i", f"{name}.mp4", "-frames:v", "1",
         "-q:v", "3", f"{name}.jpg"], cwd=work)
    for ext in ("mp4", "jpg", "ass"):
        shutil.move(str(work / f"{name}.{ext}"), str(out_dir / f"{name}.{ext}"))
    return {"file": f"{name}.mp4", "cover": f"{name}.jpg", "layout": layout}
