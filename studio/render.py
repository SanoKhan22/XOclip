"""Turns a time range into a vertical clip: 9:16 layout, bouncy word captions, hook title, cover."""
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from . import config, roman
from .media import NO_WINDOW, run

W, H = config.OUT_W, config.OUT_H


class frame:
    """The output frame for one render.

    Every layout measurement in this module reads `W` and `H`, so a profile cannot simply be a scale applied afterwards -
    the caption sizes, hook position and band geometry are all derived from the frame. Rather than thread two numbers
    through twenty functions, the module-level names are rebound for the duration of a render and restored afterwards.

    Not thread-safe, and deliberately so: a single render is already one ffmpeg process plus one probe, and the worker
    renders one clip at a time. A comment saying so is better than a `threading.local` nobody needs.
    """

    def __init__(self, width: int, height: int):
        self.width, self.height = width, height

    def __enter__(self):
        global W, H
        self._saved = (W, H)
        W, H = self.width, self.height
        return self

    def __exit__(self, *_exc):
        global W, H
        W, H = self._saved
        return False

# ASS colours are &HBBGGRR. `size` is the ASS font size (line height); _Font turns it into real pixels.
STYLES = {
    "bounce": {"label": "Bounce", "font": "Poppins ExtraBold", "size": 132, "base": "FFFFFF", "active": "00F0FF",
               "strong": "FFFFFF", "outline": 7, "pop": 112, "upper": True, "per": 3},
    "hype": {"label": "Hype", "font": "Anton", "size": 152, "base": "FFFFFF", "active": "3C3CFF",
             "strong": "00D7FF", "outline": 7, "pop": 114, "upper": True, "per": 2},
    "clean": {"label": "Clean", "font": "Poppins ExtraBold", "size": 100, "base": "FFFFFF", "active": "6BD7FF",
              "strong": "FFFFFF", "outline": 5, "pop": 106, "upper": False, "per": 4},
    # `per: 1` modes (Goals.md 4.2.02). "One word at a time" is the dominant short-form caption style and the product had no
    # way to ask for it: every style showed 2-4 words, so a creator who wanted the single big word could not get it. These
    # change the WORD COUNT rather than only the colour, which is why they are real styles rather than a preview setting.
    "one": {"label": "One word", "font": "Poppins ExtraBold", "size": 168, "base": "FFFFFF", "active": "FFE066",
            "strong": "FFFFFF", "outline": 8, "pop": 118, "upper": True, "per": 1},
    "onecalm": {"label": "One word calm", "font": "Archivo Black", "size": 156, "base": "FFFFFF", "active": "FFFFFF",
                "strong": "FFE066", "outline": 6, "pop": 104, "upper": False, "per": 1},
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
           "gameplay": "Gameplay + facecam with placement options"}


def _ts(t):
    t = max(0.0, t)
    h, m = int(t // 3600), int(t % 3600 // 60)
    return f"{h}:{m:02d}:{t % 60:05.2f}"


def _clean(text):
    return re.sub(r"[\x00-\x1f\x7f]+", " ", re.sub(r"[{}\\]", "", str(text))).strip()


def _key(word):
    return re.sub(r"[^a-z0-9']", "", word.lower())


def _groups(words, per):
    out, cur = [], []
    for w in words:
        if cur and (len(cur) >= per or sum(len(x["w"]) for x in cur) + len(w["w"]) > 16
                    or w["s"] - cur[-1]["e"] > 0.45 or cur[-1]["w"][-1:] in ".?!"):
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
    if layout in ("crop", "gameplay"):
        return layout, fg_h, 300, 1380
    return layout, fg_h, max(230, top - 190), min(1640, top + fg_h + 180)


def _hook_events(hook, dur, y, x=None, scale=1.0):
    """The heading: dark text in a white rounded box that fits it, on one line or two balanced ones.

    `x` and `scale` come from the creator moving or resizing it on the canvas (DG4.1). `scale` multiplies the AUTO-FITTED
    size rather than replacing it, so the fit rule below still runs and the heading can never overflow the frame whatever
    was dragged. `x` defaults to the frame centre, which is where every document written before the field existed put it.
    """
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
    # AFTER the fit, so the multiplier works on the size that already fits. Re-apply the width rule afterwards: scaling up a
    # heading that only just fitted would otherwise push it past `max_w` and out of the frame.
    if scale and scale != 1.0:
        size = max(40, int(round(size * float(scale))))
        widest = max(f.width(l, size) for l in lines)
        if widest > HOOK["max_w"]:
            size = max(40, int(size * HOOK["max_w"] / widest))
            widest = max(f.width(l, size) for l in lines)
    centre_x = W / 2 if x is None else float(x) * W
    line_h = f.em(size) * 1.16
    bw, bh = widest + 2 * HOOK["pad_x"], line_h * len(lines) + 2 * HOOK["pad_y"]
    x0, y0, r = centre_x - bw / 2, y - bh / 2, min(HOOK["radius"], bh / 2)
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
        ev.append(f"Dialogue: 4,{span},Hook,,0,0,0,,{{\\an5\\pos({centre_x:.0f},{cy:.0f})\\fad(160,0)\\fs{size}}}{line}")
    return ev


def _overlay_events(overlay, total_us):
    """The text layer as ASS dialogue lines (Goals.md G3.5.2).

    The geometry must match `saas/web/features/projects/overlay.ts::overlayBox` to the pixel, because the preview and the
    export draw the same stored document. `\\an5` anchors the CENTRE of the drawn text, which is the same anchor the canvas
    uses with `textAlign:center`/`textBaseline:middle`.

    The text is escaped rather than trusted: a clip title or a caption can contain braces, which ASS reads as override codes.
    """
    if not overlay or overlay.get("kind") != "text" or not str(overlay.get("text") or "").strip():
        return []
    # `total_us` is the clip length in MICROSECONDS; the caller passes `dur` in seconds for the hook events, so it is
    # converted here rather than at the call site. Mixing the two units silently clamped every overlay to zero length.
    limit_us = max(0, int(round(total_us * 1_000_000)))
    start = max(0.0, int(overlay.get("from_us", 0)) / 1_000_000)
    end = min(limit_us, int(overlay.get("to_us", limit_us) or limit_us)) / 1_000_000
    if end <= start:
        return []
    # Same rounding as `overlayBox`: the font size is a fraction of the frame height, and the anchor is a fraction of each
    # axis. Rounding differently is how two implementations of one rule drift apart.
    size = max(8, round(float(overlay.get("size", 0.08)) * H))
    centre_x = round(float(overlay.get("x", 0.5)) * W)
    centre_y = round(float(overlay.get("y", 0.15)) * H)
    colour = _ass_colour(str(overlay.get("colour", "#FFFFFF")))
    text = _ass_text(str(overlay["text"]))
    return [f"Dialogue: 5,{_ts(start)},{_ts(end)},Overlay,,0,0,0,"
            f"{{\\an5\\pos({centre_x},{centre_y})\\fs{size}\\c{colour}}}{text}"]


def _ass_colour(hex_value: str) -> str:
    """`#RRGGBB` to ASS's `&H00BBGGRR`. The byte order is reversed, which is the classic way to get blue text."""
    value = hex_value.lstrip("#")
    if len(value) != 6 or any(c not in "0123456789abcdefABCDEF" for c in value):
        return "&H00FFFFFF"
    return f"&H00{value[4:6]}{value[2:4]}{value[0:2]}".upper()


def _ass_text(text: str) -> str:
    """Brace-escape so a creator's text cannot inject override codes, and keep newlines meaning a line break."""
    return (text.replace("\\", "\\\\").replace("{", "\\{").replace("}", "\\}")
            .replace("\r\n", "\\N").replace("\n", "\\N").replace("\r", "\\N"))


def build_ass(words, start, end, hook, style_name, highlight, hook_y, cap_y, overlay=None,
              hook_x=None, hook_scale=1.0, caption_x=None, caption_size=None) -> str:
    """The ASS track for one clip.

    `caption_x` and `caption_size` come from a creator dragging the caption line on the canvas (DG4.1). Both are optional:
    absent means the style's own size and the frame centre, which is every document written before those fields existed.
    The size OVERRIDES the style's, and `caption_x` moves the line's centre - the captions are laid out around that point
    exactly as they are laid out around `W / 2` by default, so a moved line still cannot run off the frame.
    """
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
Style: Overlay,{HOOK['font']},80,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    dur = end - start
    ev = _hook_events(_clean(hook), dur, hook_y, x=hook_x, scale=hook_scale)
    # Timed against the OUTPUT clock, the same one the segments were mapped onto: a text layer pinned from 2 s to 6 s must
    # appear at 2 s of the delivered file, not at 2 s of the original recording.
    ev.extend(_overlay_events(overlay, max(0.0, dur)))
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
        size = st["size"] if caption_size is None else int(round(float(caption_size) * H))
        gap = f.width("n n", size) - 2 * f.width("n", size) + (2 * st["outline"] + 6) * size / st["size"]   # a space, plus room for both outlines
        total = sum(f.width(t, size) for t in texts) + gap * (len(texts) - 1)
        if total > CAP_MAX_W:                                  # a long phrase: shrink it to fit, never run off the frame
            size = max(36, int(size * CAP_MAX_W / total))
            gap = f.width("n n", size) - 2 * f.width("n", size) + (2 * st["outline"] + 6) * size / st["size"]   # a space, plus room for both outlines
            total = sum(f.width(t, size) for t in texts) + gap * (len(texts) - 1)
        cy = cap_y - f.cap_shift(size)
        # Centred on `caption_x` (default the frame centre). The clamp keeps the line inside the frame even if a creator
        # dragged it to an edge, because text running off the picture is not a placement the export can honour.
        centre = W / 2 if caption_x is None else float(caption_x) * W
        x = max(0.0, min(W - total, centre - total / 2))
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


def _split_face_height(ratio):
    return max(2, min(H - 2, int(round(H * int(ratio) / 200)) * 2))


def _audio_chain(audio, duration):
    """Fades and a gain trim, as an ffmpeg filter suffix (Goals.md G3.5.3).

    Applied AFTER loudnorm, not before. loudnorm measures the clip and normalises it to a target, so a fade placed ahead of
    it would be measured as part of the programme and partly undone; a fade applied after quietens the finished mix, which is
    what a creator means by "fade the music out".

    Returns "" when there is nothing to do, so the common path keeps its existing filter text exactly.
    """
    if not audio:
        return ""
    parts = []
    gain = audio.get("gain_db")
    if isinstance(gain, (int, float)) and abs(gain) > 0.01:
        parts.append(f"volume={gain:.2f}dB")
    fade_in = int(audio.get("fade_in_ms") or 0)
    fade_out = int(audio.get("fade_out_ms") or 0)
    if fade_in > 0:
        parts.append(f"afade=t=in:st=0:d={fade_in / 1000:.3f}")
    if fade_out > 0:
        # From the end of the CLIP, not of the source: a trimmed clip's fade must land on the exported length.
        start = max(0.0, duration - fade_out / 1000)
        parts.append(f"afade=t=out:st={start:.3f}:d={fade_out / 1000:.3f}")
    return ",".join(parts)


def _crop_chain(crop, src_w, src_h):
    """The custom reframe, as the first thing that happens to the source (G3.5.1).

    `crop` is fractions of the SOURCE. Applying it before the layout means the layout then scales the reframed region to the
    output frame, which is what a creator expects: they chose a window onto their video, and that window is what fills the
    clip. Doing it after the layout would instead cut a hole in the finished picture.

    Returns the filter text plus the frame's new dimensions, because every scale downstream needs to know.
    """
    if not crop:
        return "", src_w, src_h
    # Even dimensions and at least 2px, or the scale that follows has nothing to divide.
    w = max(2, int(round(src_w * crop["w"])) // 2 * 2)
    h = max(2, int(round(src_h * crop["h"])) // 2 * 2)
    x = max(0, min(int(round(src_w * crop["x"])), src_w - w))
    y = max(0, min(int(round(src_h * crop["y"])), src_h - h))
    return f"crop={w}:{h}:{x}:{y},", w, h


def _filter(layout, fg_h, facecam=None, facecam_mode="overlay", facecam_corner="top-right",
            facecam_side="top", facecam_ratio=30, src="0:v"):
    """The layout chain. `src` is the ffmpeg label to read, so a clip joined from several pieces is filtered like any other."""
    head = f"[{src}]"
    if layout == "gameplay" and facecam and len(facecam) == 4:
        fx, fy, fw, fh = (int(v) for v in facecam)
        if fw > 8 and fh > 8 and facecam_mode == "split":
            face_h = _split_face_height(facecam_ratio)
            game_h = H - face_h
            stack = "[p][g]" if facecam_side == "top" else "[g][p]"
            return (f"{head}fps={config.OUT_FPS},split=2[base][fc];"
                    f"[base]scale={W}:{game_h}:force_original_aspect_ratio=increase,crop={W}:{game_h},setsar=1[g];"
                    f"[fc]crop={fw}:{fh}:{fx}:{fy},scale={W}:{face_h}:force_original_aspect_ratio=increase,"
                    f"crop={W}:{face_h},setsar=1[p];"
                    f"{stack}vstack=inputs=2,setsar=1[v0];")
        if fw > 8 and fh > 8:
            # The gameplay stays full-screen while the facecam sits in the chosen corner.
            pip_h = max(2, int(round(PIP_W * fh / fw)))
            x = PIP_MARGIN if facecam_corner.endswith("left") else W - PIP_W - PIP_MARGIN
            y = PIP_MARGIN if facecam_corner.startswith("top") else H - pip_h - PIP_MARGIN
            return (f"{head}fps={config.OUT_FPS},split=2[base][fc];"
                    f"[base]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},setsar=1[b];"
                    f"[fc]crop={fw}:{fh}:{fx}:{fy},scale={PIP_W}:{pip_h},setsar=1[p];"
                    f"[b][p]overlay={x}:{y}[v0];")
    if layout == "crop" or (layout == "gameplay" and not facecam):
        return f"{head}fps={config.OUT_FPS},scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},setsar=1[v0];"
    return (f"{head}fps={config.OUT_FPS},split=2[a][b];"
            f"[a]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=6:2,"
            f"scale={W}:{H},eq=brightness=-0.14:saturation=1.15[bg];"
            f"[b]scale={W}:{fg_h}:force_original_aspect_ratio=increase,crop={W}:{fg_h}[fg];"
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
        face_h = _split_face_height(ratio)
        game_h = H - face_h
        game_top = face_h if side == "top" else 0
        return game_top + int(game_h * 0.24), game_top + int(game_h * 0.70)
    hook_y = _hook_y(layout, hook_y, facecam, corner)
    if corner.startswith("bottom") and facecam[2] > 8:
        pip_h = PIP_W * facecam[3] / facecam[2]
        cap_y = max(250, min(cap_y, int(H - pip_h - PIP_MARGIN - 100)))
    return hook_y, cap_y


def _clear_source_captions(band, src_w, src_h, layout, fg_h, hook_y, cap_y, face, mode, corner, side, ratio):
    """Map the source band through the foreground crop and look for the closest clear slot."""
    area_top, area_h = (H - fg_h) // 2, fg_h
    available_top, available_bottom = 0, H
    if layout == "gameplay" and face and face[2] > 8 and face[3] > 8:
        if mode == "split":
            face_h = _split_face_height(ratio)
            area_top, area_h = (face_h if side == "top" else 0), H - face_h
            available_top, available_bottom = area_top, area_top + area_h
        elif corner.startswith("bottom"):
            available_bottom = H - round(PIP_W * face[3] / face[2]) - PIP_MARGIN
        else:
            available_top = PIP_MARGIN + round(PIP_W * face[3] / face[2])
    scaled_h = max(area_h, W * src_h / src_w)
    frame_top = area_top - (scaled_h - area_h) / 2
    top = max(area_top, frame_top + band[0] * scaled_h)
    bottom = min(area_top + area_h, frame_top + band[1] * scaled_h)
    # Include room for popped words and outline, and for rounding in the video filter.
    padding = 120
    if top >= bottom or cap_y <= top - padding or cap_y >= bottom + padding:
        return cap_y
    slots = (int(top - padding), int(bottom + padding + 1))
    clear = [y for y in slots if available_top + padding <= y <= available_bottom - padding
             and abs(y - hook_y) >= 200]
    return min(clear, key=lambda y: abs(y - cap_y), default=cap_y)


_qsv_ok = None
RENDER_SECONDS = 600      # one clip's video encode; far beyond normal, so a frozen encoder is stopped, not waited on


def render_clip(src: Path, out_dir: Path, name: str, clip: dict, words: list, src_w: int, src_h: int,
                frame_size: "tuple[int, int] | None" = None) -> dict:
    """Writes <name>.mp4, <name>.jpg and <name>.ass into out_dir. Returns file names.

    `frame_size` is the render target (G3.4.5). Omitted it uses `config.OUT_W`/`OUT_H`, which is what every existing call
    site does; a profile passes its own, so the captions are laid out for the frame they will be seen in.
    """
    if frame_size is not None:
        with frame(*frame_size):
            return render_clip(src, out_dir, name, clip, words, src_w, src_h)
    out_dir.mkdir(parents=True, exist_ok=True)
    start, end = clip["start"], clip["end"]
    # Audio settings (G3.5.3). Computed here because a fade-out is timed from the CLIP's length, not the source's.
    audio_suffix = ""
    audio_chain = _audio_chain(clip.get("audio"), end - start)
    if audio_chain:
        audio_suffix = "," + audio_chain

    # The custom reframe happens BEFORE the layout (G3.5.1). The geometry is computed from the CROPPED frame, because the
    # caption position and the band depend on the aspect of the picture that ends up on screen.
    crop_text, crop_w, crop_h = _crop_chain(clip.get("crop"), src_w, src_h)
    layout, fg_h, hook_y, cap_y = geometry(crop_w, crop_h, clip.get("layout", "blur"))
    face = clip.get("facecam")
    if layout == "gameplay" and not (face and len(face) == 4):
        layout = "crop"     # no webcam found: the game fills the screen, which is still the right shape
    facecam_mode = clip.get("facecam_mode", "overlay")
    facecam_corner = clip.get("facecam_corner", "top-right")
    facecam_side = clip.get("facecam_side", "top")
    facecam_ratio = clip.get("facecam_ratio", 30)
    hook_y, cap_y = _text_positions(layout, hook_y, cap_y, face, facecam_mode,
                                    facecam_corner, facecam_side, facecam_ratio)
    band = clip.get("source_caption_band")
    if band and words and clip.get("captions", True):
        cap_y = _clear_source_captions(band, src_w, src_h, layout, fg_h, hook_y, cap_y, face,
                                       facecam_mode, facecam_corner, facecam_side, facecam_ratio)
    # Captions are timed against the OUTPUT clock. A clip joined from several pieces is captioned `0..duration`, because
    # that is the clock the words were mapped into (`saas/workers/export.py`); a single range is captioned `start..end`,
    # which is the same thing offset by the seek that ffmpeg does on the input.
    pieces = clip.get("pieces")
    joined = bool(pieces) and len(pieces) > 1
    # The CAPTION clock is a separate question from "is this joined". Words from an edit document are already mapped onto
    # the output clock (`saas/workers/export.py::plan_export`), so they span `0..duration` however many segments there are.
    # Tying this to `len(pieces) > 1` meant a one-segment document was captioned against SOURCE seconds: a 35 s clip of a
    # 20-minute recording rejected every word and the file came out with no captions at all. The flag is explicit rather
    # than inferred from `pieces`, because a single piece still renders through the plain seek path - only its caption
    # timing changes.
    caption_on_output_clock = bool(clip.get("captions_on_output_clock"))
    cap_from = 0.0 if (caption_on_output_clock or joined) else start
    cap_to = (sum(b - a for a, b in pieces) if pieces else (end - start)) if (caption_on_output_clock or joined) else end
    # A creator's own placement of the two text layers wins over the layout's (DG4.1). Both are OPTIONAL and absent means the
    # layout's computed position, which is why every existing clip renders exactly as before.
    placement = clip.get("geometry") or {}
    if not isinstance(placement, dict):
        placement = {}
    caption_at = placement.get("caption") or {}
    hook_at = placement.get("hook") or {}
    caption_y = float(caption_at["y"]) * H if "y" in caption_at else cap_y
    hook_y_drawn = float(hook_at["y"]) * H if "y" in hook_at else hook_y
    ass = build_ass(words if clip.get("captions", True) else [], cap_from, cap_to, clip.get("hook", ""),
                    clip.get("style", "bounce"), clip.get("highlight_words", []), hook_y_drawn, caption_y,
                    # The overlay is drawn even when captions are off: they are separate layers, and a creator who turned
                    # captions off did not ask for their title card to disappear with them.
                    overlay=clip.get("overlay"),
                    hook_x=float(hook_at["x"]) if "x" in hook_at else None,
                    hook_scale=float(hook_at.get("scale", 1.0)),
                    caption_x=float(caption_at["x"]) if "x" in caption_at else None,
                    caption_size=float(caption_at["size"]) if caption_at.get("size") is not None else None)
    # The clip is made in a short work folder and moved into place afterwards. The caption step of ffmpeg cannot
    # open files whose full path is longer than 260 characters on Windows, which a data folder deep inside other
    # folders easily reaches. Inside the work folder every name is short and relative (a drive colon would also
    # break the filter syntax).
    work = Path(tempfile.mkdtemp(prefix="pk"))
    try:
        return _render_in(work, src, out_dir, name, start, end, layout, fg_h, ass, face=face,
                          facecam_mode=facecam_mode, facecam_corner=facecam_corner,
                          facecam_side=facecam_side, facecam_ratio=facecam_ratio,
                          pieces=pieces if joined else None, crop_text=crop_text,
                          audio_suffix=audio_suffix)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _join(pieces):
    """Trim each piece out of the one input and concatenate them, producing `[vsrc]` and `[asrc]`.

    This is what makes "remove the gap" possible: the clip becomes several ranges of the source, and a consumer of the
    filter graph only sees one continuous stream. Video and audio are trimmed with the same boundaries and joined with the
    same order, so the two stay in step - if they drifted, captions would slide off the speech.

    `pieces` are `(start_seconds, end_seconds)` in source time, in output order.
    """
    video, audio = [], []
    for index, (a, b) in enumerate(pieces):
        video.append(f"[0:v]trim=start={a:.3f}:end={b:.3f},setpts=PTS-STARTPTS[pv{index}]")
        audio.append(f"[0:a]atrim=start={a:.3f}:end={b:.3f},asetpts=PTS-STARTPTS[pa{index}]")
    labels = "".join(f"[pv{i}][pa{i}]" for i in range(len(pieces)))
    return (";".join(video) + ";" + ";".join(audio) + ";" +
            f"{labels}concat=n={len(pieces)}:v=1:a=1[vsrc][asrc];")


def _render_in(work: Path, src: Path, out_dir: Path, name: str, start, end, layout, fg_h, ass: str, face=None,
               facecam_mode="overlay", facecam_corner="top-right", facecam_side="top", facecam_ratio=30,
               pieces=None, crop_text: str = "", audio_suffix: str = "") -> dict:
    global _qsv_ok
    (work / f"{name}.ass").write_text(ass, encoding="utf-8")
    (work / "f").mkdir()
    for f in config.FONTS_DIR.glob("*.ttf"):
        shutil.copyfile(f, work / "f" / f.name)
    joined = pieces is not None and len(pieces) > 1
    if joined:
        # Several ranges of the source: join them first, then treat the result as one input. No -ss/-t on the input,
        # because every boundary is inside the graph.
        # The audio comes out of the complex graph, so loudnorm has to be IN the graph too: ffmpeg refuses -af for a
        # stream fed by -filter_complex ("Simple and complex filtering cannot be used together for the same stream").
        # The crop is applied to the joined stream, not to `0:v`: `_join` produces `[vsrc]`, so cropping the input before
        # the join would be cropping each piece separately and the boundaries would not line up with the requested window.
        cropped = "vsrc"
        prelude = ""
        if crop_text:
            prelude = f"[vsrc]{crop_text.rstrip(',')}[vc];"
            cropped = "vc"
        fc = (_join(pieces) +
              f"[asrc]loudnorm=I=-14:TP=-1.5:LRA=11{audio_suffix}[aud];" + prelude +
              _filter(layout, fg_h, face, facecam_mode, facecam_corner, facecam_side, facecam_ratio, src=cropped)
              + f"[v0]ass={name}.ass:fontsdir=f[v]")
        base = ["ffmpeg", "-y", "-v", "error", "-i", str(src),
                "-filter_complex", fc, "-map", "[v]", "-map", "[aud]",
            "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart", "-pix_fmt"]
    else:
        # One input, so the crop can sit directly in front of the layout chain, reading `0:v`.
        fc = (f"[0:v]{crop_text.rstrip(',')}[vc];" if crop_text else "") + \
            _filter(layout, fg_h, face, facecam_mode, facecam_corner, facecam_side, facecam_ratio,
                    src="vc" if crop_text else "0:v") + f"[v0]ass={name}.ass:fontsdir=f[v]"
        base = ["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.2f}", "-t", f"{end - start:.2f}", "-i", str(src),
                "-filter_complex", fc, "-map", "[v]", "-map", "0:a:0",
                "-af", f"loudnorm=I=-14:TP=-1.5:LRA=11{audio_suffix}",
                "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart", "-pix_fmt"]
    encoders = []
    if _qsv_ok is not False:
        encoders.append(("qsv", ["nv12", "-c:v", "h264_qsv", "-global_quality", "23", "-preset", "fast"]))
    encoders.append(("x264", ["yuv420p", "-c:v", "libx264", "-crf", "21", "-preset", "veryfast"]))
    err = None
    for label, enc in encoders:
        p = subprocess.run(base + enc + [f"{name}.mp4"], cwd=work, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", creationflags=NO_WINDOW, timeout=RENDER_SECONDS)
        if p.returncode == 0:
            if label == "qsv":
                _qsv_ok = True
            break
        err = p.stderr[-1200:]
        if label == "qsv":
            _qsv_ok = False
    else:
        raise RuntimeError(f"Render failed: {err}")
    # The cover comes from the finished file, so it is in output time for both paths.
    cover_t = min(1.2, ((sum(b - a for a, b in pieces) if joined else (end - start))) / 2)
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{cover_t:.2f}", "-i", f"{name}.mp4", "-frames:v", "1",
         "-q:v", "3", f"{name}.jpg"], cwd=work)
    for ext in ("mp4", "jpg", "ass"):
        shutil.move(str(work / f"{name}.{ext}"), str(out_dir / f"{name}.{ext}"))
    return {"file": f"{name}.mp4", "cover": f"{name}.jpg", "layout": layout}
