# XOclip design system

The visual authority. Established 2026-12-02, replacing ad-hoc styling made while porting the legacy
dashboard. Product truth is in [PRODUCT.md](PRODUCT.md).

## The world

Espresso and orange, on warm paper. Dark rail on the left holding the work areas, warm cream page,
white surfaces for things you act on. The palette is the one thing the previous UI already got right:
warm, human, unmistakably not the cool purple-and-blue of every other clipping tool.

The organising principle is **the clip is the product**. A 9:16 thumbnail is the thing a creator judges,
so the interface gives it the most visual weight on every screen and recedes everywhere else. Chrome is
quiet; video is loud.

## Colour

Defined once in `app/globals.css`. Never a raw hex in a component.

| Token | Value | Use |
|---|---|---|
| `--ink` | `#271a13` | primary text, icons on light |
| `--secondary` | `#6b5b51` | supporting text, 4.6:1 on white |
| `--faint` | `#9a8b81` | placeholder, disabled text only |
| `--espresso` | `#1e1612` | the rail, the darkest surface |
| `--orange` | `#ff8b33` | the single accent: selection, active nav marks, primary action |
| `--orange-hover` | `#f27a1f` | accent under the pointer |
| `--paper` | `#fcfaf8` | page background |
| `--surface` | `#f7f3ef` | insets, quiet fills, hover on light |
| `--white` | `#fff` | cards, dialogs, popovers |
| `--line` | `#e9e0d9` | hairlines, card borders |
| `--line-strong` | `#ccbeb3` | input borders, emphasised separators |
| `--good` | `#0f8a57` | done, posted, saved |
| `--bad` | `#b3261e` | failure, destructive |
| `--live` | `#e5323f` | recording indicator only |

Rules:

- Orange is an accent, never a large fill. One orange element per view region.
- Depth comes from the hairline border and the surface change, never from a shadow. A shadow is a bug here.
- Status colour is a dot plus a word, never colour alone. Colour-blind readers must still read the state.

## Type

One family: **Geist Sans**, self-hosted by the `geist` package, with `"Segoe UI", system-ui` behind it.
One family is deliberate; the product has no editorial surface that would earn a second.

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `--t-display` | 30 / 36 | 750 | page titles |
| `--t-title` | 22 / 28 | 700 | section headings, dialog titles |
| `--t-heading` | 17 / 24 | 650 | card titles, group labels |
| `--t-body` | 14 / 20 | 400 | everything read in a sentence |
| `--t-small` | 13 / 18 | 500 | metadata, secondary labels |
| `--t-micro` | 12 / 16 | 600 | counts, badges, timestamps |

Tracking: `-0.03em` on display and title, `0` below. Body measure is capped at 68ch. Numbers in tables
and timestamps use `font-variant-numeric: tabular-nums`.

## Space and shape

An 8px rhythm. Every margin and padding is one of these.

`--s1 4` `--s2 8` `--s3 12` `--s4 16` `--s6 24` `--s8 32` `--s12 48` `--s16 64`

Radii, four steps only:

`--r-sm 6px` inputs and small controls · `--r-md 10px` cards and menus · `--r-lg 14px` dialogs and
feature panels · `--r-full 999px` pills and avatars

Nothing else. A 7px or 12px radius is a bug.

## Icons

**Lucide only**, one library, one stroke weight (1.75). Four sizes: `14` inline with small text,
`16` default in controls, `20` nav and section leading, `24` empty-state marks. An icon never appears
without either a text label beside it or an `aria-label`.

## Motion

One authored moment per screen, not an entrance on every element.

- Clip and video cards stagger in on first load: 40ms apart, capped after eight. Opacity and a 6px rise.
- Opening a clip: the dialog scales from 0.98 with the backdrop fading, 180ms.
- Hover on an actionable card: border darkens to `--line-strong` over 120ms. No lift, no shadow.
- Saving a favourite: the heart fills and gives one 120ms scale pulse.

Easing is `cubic-bezier(0.2, 0.8, 0.2, 1)`. Everything above is disabled under
`prefers-reduced-motion: reduce`, with no information lost.

## Component rules

- **Buttons.** Three variants: primary (orange fill, ink text), secondary (hairline border, white),
  quiet (text and icon only). Minimum height 40px, 44px on touch. One primary per view.
- **Cards.** White, `--r-md`, 1px `--line`. The clip thumbnail bleeds to the card edge at the top; the
  controls sit on a solid strip below, never floating over the video.
- **Dialogs.** Native `<dialog>`, `--r-lg`, backdrop `rgba(30,22,18,.42)`. Escape closes. Focus is
  trapped and returned to the trigger.
- **Inputs.** 1px `--line-strong`, `--r-sm`, 40px tall, focus ring `2px --orange` at 2px offset.
- **Empty states.** One sentence saying what would appear here and one control that starts it. No
  illustration standing in for content.
- **Loading.** A skeleton in the shape of the thing loading, using `--surface`. Never a spinner alone.

## What to avoid here

These are the tells this product has no reason to adopt, and the previous pass drifted toward some:
soft shadows under every card, five different corner radii, icon sizes picked per component, uppercase
tracked labels above headings, gradient text, glass panels, sparklines standing in for real data, and a
fade-up entrance on every section. If a screen needs emphasis, it gets weight or size, not a gradient.

## Surfaces

| Surface | Mode | Notes |
|---|---|---|
| Home | Operate | what is happening now, and one way to start something |
| All videos | Operate | the library; browsing and selection dominate |
| Clip detail | Operate | playback and editing; the clip is the whole screen |
| Upload | Operate | one composer, its options, and progress |
| Settings | Operate | forms; consistency over expression |
| Admin, analytics | Operate | not built yet; design only when their API exists |

## Verification

A screen is done when: it builds and type-checks, browser checks pass at 1440 and 390, keyboard focus
is visible on every control, `prefers-reduced-motion` removes the motion without losing meaning,
contrast passes 4.5:1 for body text, and no raw hex, off-scale radius, or shadow appears in its CSS.
