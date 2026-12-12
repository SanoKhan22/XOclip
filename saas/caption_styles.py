"""The caption style names the API may accept, and the layouts it may offer.

WHY THIS EXISTS. `ClipEdit._known_style` used to validate by importing `studio.render.STYLES`. The render worker ships
`studio`; the API image (`api_image` in `saas/workers/modal_api.py`, built from `database_image`) does not — it carries
only `saas`, because the API needs no ffmpeg, fonts or speech model. So on the deployed API every export request raised
`ModuleNotFoundError: No module named 'studio'` and answered **500**. The export endpoint was dead in production while
the local tests passed, exactly because this checkout has `studio` importable.

The names therefore live in `saas/`, where both sides can import them, and `studio/render.py` stays the authority for
what each style LOOKS like. `tests/test_style_validation_without_studio.py` runs the validator with `studio` masked, so
this cannot regress silently again.

The table is kept in the order the creator should see it: the default first.
"""

# The style keys the engine can draw, with the label a creator reads.
#
# Adding a style means adding it here AND to `studio/render.py::STYLES`; the renderer draws what it has, and a name
# accepted here but unknown to the renderer would fall back to Bounce silently. `tests/test_style_validation_without_studio.py`
# checks the two lists agree.
CAPTION_STYLES: dict[str, str] = {
    "bounce": "Bounce",
    "hype": "Hype",
    "one": "One word",
    "onecalm": "One word calm",
    "clean": "Clean",
}

# The layout keys, with the label a creator reads.
LAYOUTS: dict[str, str] = {
    "blur": "Full frame + blurred fill",
    "zoom": "Zoomed in + blurred fill",
    "crop": "Fill the screen (centre crop)",
    "gameplay": "Gameplay + facecam with placement options",
}


def caption_style_names() -> frozenset[str]:
    """The names `ClipEdit.style` may carry."""
    return frozenset(CAPTION_STYLES)
