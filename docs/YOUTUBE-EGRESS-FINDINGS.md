# YouTube from a Modal worker: what was measured, and what it means commercially

All timings and counts below are from probes run in this session. No proxy, cookie or paid service was used.

## The measurements, in order

| When | Setup | Result |
| --- | --- | --- |
| Earlier this session | Live worker, job `42fe0d7a` | **Refused** — bot check |
| Earlier this session | Direct probe, shared container | **Succeeded** — 572,191 B, then 4,222,507 B |
| ~19:00 | One container, 6 sequential client attempts | 0 / 6 |
| ~21:15 | Fresh container, metadata + video + audio | **Metadata OK, video 4,222,507 B OK**, audio format unavailable |
| ~21:45 | 4 fresh containers, one attempt each | **2 / 4 succeeded** |
| ~21:50 | One container, 5 sequential attempts | 0 / 5 |
| ~22:05 | 6 fresh container spawns, one attempt each | **0 / 6** |

## What this actually shows

**It is not a permanent block.** The same video, same code, same account downloaded cleanly at least four separate
times. Those were real bytes — 4,222,507 each time — not a cached error.

**It is not recoverable by retrying.** Five sequential attempts inside one container never succeeded; nor did six
fresh spawns at the end. Retry is not the lever.

**It degrades with use.** The successes cluster early; the failures cluster late and become total. Reading the table
top to bottom, the same request went from working to not working over roughly an hour of probing. The most plausible
reading is that the whole Modal egress range accumulates reputation, not one container.

**That has an uncomfortable implication: this probing probably made it worse.** The tests were not free. Every one
added requests from the same range, and the last run was 0/6.

## Against OpusClip's observed behaviour

The owner's same video was submitted to OpusClip and clipped successfully in 2 m 39 s (see
`opusclip-youtube-probe.md`). Their pipeline looked identical to ours from the client side — server-side fetch,
copy into their own CDN, queued stages, predicted completion.

So the difference is not technique. It is that **their requests keep working and ours stop working**. The only
explanation consistent with everything measured is that they control their egress in a way we do not: their own
address ranges, a vendor, or cookies. From a browser none of the three can be distinguished, and this document does
not claim which.

## What the owner suspected, and whether it holds

The owner's objection was that a company like OpusClip would not use rotating residential IPs, because YouTube can
pursue that legally. **That objection is reasonable and nothing here contradicts it.** The findings narrow the real
gap to "controlled egress of some kind" without identifying it.

What they were also right about: the residential-proxy plan earlier in the session was speculation presented with
too much confidence.

## Commercial conclusion

Three facts, taken together:

1. YouTube from Modal is **unreliable and degrades** under repeated use.
2. It cannot be fixed by retry, and the free fixes are exhausted or legally uncomfortable.
3. The paid fix costs roughly **$0.10–0.41 per 20-minute import** — one to two orders of magnitude above the
   measured **$0.008 render** cost of everything else the product does.

So a product whose promise is "clip YouTube videos" has:
- a marginal cost dominated by a line item we cannot control,
- against free competitors who bear no such cost,
- and a reliability problem that gets worse the more you sell.

**That is not a margin problem to optimise. It is a product-market-fit problem to avoid.**

## The recommendation this leads to

Do not sell YouTube clipping. Sell what cannot be copied by a free tool:

- **Twitch** — does not block us, measured at $0.008 a job, and streamers have a *recurring* need.
- **Own-file and Drive imports** — working, near-free, no third party can break them.
- **Creator-linked workflows** — the thing free clippers do not have at all.

Keep YouTube as an **optional** path that never loses money: either the user's own download followed by upload
(free, always works, one extra step), or a metered premium path where the proxy cost is passed through with margin
on top.

## What is still unproven

- Whether a paid proxy would even work for this video. It was never tested; no money was spent.
- Whether OpusClip's success is reliable or was, like our early probes, a lucky window.
- Whether a lower request rate per hour would keep Modal's egress usable. Our attempts were clustered within one hour,
  which is the worst case for reputation.
