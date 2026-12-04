# XOclip product context

Durable product truth for design work. Established 2026-12-02 from the repository, the PRD and the
owner's brief. Visual decisions live in [DESIGN.md](DESIGN.md).

## What it is

XOclip turns long videos and live streams into captioned vertical clips. A creator pastes a link or
uploads an MP4; the service finds the best moments, cuts vertical clips with captions, and lets the
creator download them or post them to TikTok, YouTube, Instagram and Facebook.

## Who it serves

One person doing the work of a whole social team: a streamer, podcaster or gaming creator who already
has hours of footage and needs many short clips out of it. They are usually not a video editor. They
work in bursts, often straight after a stream, and they judge the product on whether the clips it picks
are good enough to post as they are.

The operator is a second, internal role: they watch admission, stalled jobs and spend. They are not a
creator and must not see creator data.

## Jobs to be done

1. Turn one long video into several postable clips without editing anything.
2. Find out quickly whether the clips are any good, by watching them.
3. Change a clip that is close but not right (its start, end, captions, layout).
4. Get the clip out: download it, copy the text that goes with it, or queue it for posting.
5. Keep track of many videos, favourites and collections across creators.

## What exists today

Verified against `saas/api` and `saas/web` on 2026-12-02.

| Capability | State |
|---|---|
| Google sign-in, workspace, profile | built |
| Upload an MP4, watch its stages, cancel | built |
| Clip list with thumbnails, scores, playback | built |
| Clip detail: trim, extend, captions, layout, remakes | built |
| Download a clip, copy its post text | built |
| Favourites and collections | built, awaiting a real invited-account check |
| Recorded quota and processing allowance | built |
| Creators (workspaces for channels and voices) | Studio only |
| Live recording and clipping | Studio only |
| Posting queue and connected accounts | Studio only |
| Notifications, AI usage detail | Studio only |
| Admin, analytics, brand kits, billing | not built |

Design work must not present a screen as functional when its capability is absent. Empty sections are
labelled as empty, not filled with sample content.

## Constraints

- **One frontend.** `saas/web` on every origin. The old Studio app on port 8768 is a reference only.
- **Relative API paths.** Browser calls stay relative to the dashboard origin; the proxy resolves upstream.
  No absolute service URLs in the client, so `xoclip.com` needs no code change.
- **The palette is committed.** Espresso and orange, no shadows, hover changes colour only. See DESIGN.md.
- **Plain language.** Copy is written for people who do not program.
- **Keyboard and screen reader matter.** Every control is reachable and named.
- **Reduced motion is respected.** No animation that carries meaning is motion-only.

## Platform

Web, in the browser, both desktop and phone. The phone case is a creator checking clips away from the
desk, so the clip list and playback must work at 390px before anything else is considered done.

## Open decisions

- Whether creators, live and posting get hosted backends, or the dashboard narrows to recorded clipping.
- Whether a paid tier ships, and what it gates.
- The brand voice beyond plain language.

## Voice

Direct and unembarrassed. Controls name what they do ("Make clips", "Remove from favourites"). Errors
say what failed and what to do next. Nothing apologises and nothing is clever at the reader's expense.
