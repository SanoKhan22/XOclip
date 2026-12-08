# CORS is not needed for the caption overlay — measured, not assumed

## What was believed

G3.1.4 said canvas compositing needs R2 CORS, because without `Access-Control-Allow-Origin` the canvas is tainted and
`getImageData` throws. Measured in Chromium, that is true **for a canvas that video frames are drawn into**:

```
SecurityError: Failed to execute 'getImageData' on 'CanvasRenderingContext2D':
The canvas has been tainted by cross-origin data.
```

## What was then measured

The same proxy, the same browser, the **overlay** architecture:

| | Canvas that draws video | Canvas that draws only captions |
| --- | --- | --- |
| `<video>` plays the proxy | yes | yes |
| Caption text drawn | — | **5,267 opaque pixels** |
| `getImageData` | **SecurityError** | **READABLE** (`px=0,0,0,255`) |
| Needs R2 CORS | yes | **no** |

## Why

A canvas is tainted by *what is drawn into it*, not by what is on the page. In the overlay model the `<video>` element
shows the media itself and the canvas holds only text, so no cross-origin pixels ever enter it.

This is the architecture the plan already chose (G3-PLAN: *"HTML `<video>` + Canvas2D overlay"*). The CORS requirement
attached to it was an assumption carried over from the flatten-everything-into-one-canvas design that a WASM compositor
would need. We are not building that.

## Consequences

- **G3.2 does not depend on G3.1.4.** The caption painter can ship now.
- **G3.1.4 stays open**, because flattening to one canvas would still need it, and any future feature that reads video
  pixels — a colour-picked caption background, a blur sampled from the frame, screenshot export — will need it.
- `scripts/configure_r2_cors.py` is written and its policy is tested (6/6). Applying it needs an R2 token with
  `PutBucketCors`; the key in `.env` is object-scoped only, and the Cloudflare MCP on this account returns
  `401 Authentication error` for the same call. **This is the owner's decision to grant, not something to work around.**
- The plan's gate 4 ("canvas pixels are readable, proven by reading a pixel") is **met** — by the overlay, with the readback
  shown above. It should be read as "the caption canvas can be read", which is what the gate was for.

## What this does not solve

Captions sit over a video whose own burned-in captions are still visible. The clip MP4 currently played is the rendered
one. G3.2 must play the **proxy** (source, no burned captions) so the overlay is the only caption surface — otherwise a
creator sees doubled captions. That is G3.2.2's job.
