# Settings page and rail simplification — design

Date: 2026-12-14
Status: approved by the owner (option **B**)

## Intent

The owner reviewed HeyGen's app and asked for its arrangement, not its menu items: a short, flat rail and one
Settings page that holds every account setting behind a section list.

Two problems drove this, both measured in the code rather than guessed from the screenshots:

1. **The rail has seven items and two of them do the same thing.** `Profile` and `Settings` both link to
   `/settings/profile/`. Four of the seven are unrelated to the work of clipping.
2. **The Settings page already exists and is mostly hidden.** `LocalSettings` takes a `section` prop and
   renders sections with the nav-plus-icon-plus-description pattern the owner liked. In hosted mode the list is
   filtered to Profile alone:
   `{tabs.filter(({ route }) => !hosted || route === "profile")}`. So almost every settings screen is built and
   unreachable from the app he is actually using.

## Goals

- Rail: `Home`, `All videos`, `Creators`, then `Settings` pinned at the bottom with `Collapse` under it.
- Remove `Profile` as a rail item; it is reachable inside Settings.
- Settings opens on **Profile** with the section list beside it (option B), not on a hub of cards.
- Usage becomes a section of Settings, reachable from that list.
- Everything keeps working when the rail is collapsed.

## Non-goals

- Not copying HeyGen's menu items. We keep our own: Home, All videos, Creators.
- Not moving the account menu into the rail. That was discussed and deferred.
- No change to who may see which section; permissions stay as they are.

## Constraints

- `saas/web` is a static export. Any new settings route must be a real folder with a `page.tsx`, because there is
  no server to rewrite paths.
- The rail must stay usable collapsed, so every item needs an icon (already true after `1310b9f`).
- Hosted and legacy both read this component. A change that only suits hosted breaks legacy.

## Approaches considered

**A. Hub of cards.** Settings lands on a grid of section cards; you click one to reach it. Rejected: it adds a
click to reach anything, and HeyGen only shows that view from its search box.

**B. Section list beside the form, opening on Profile.** HeyGen's actual page. Chosen by the owner. You land on
something useful, and every other section is one click away in the same view.

**C. Tabs across the top.** Rejected: a top tab bar does not scale past about five sections and diverges from the
reference the owner picked.

## Design

### The rail

```
Home
All videos
Creators
──────────
Settings      (margin-top: auto, pinned)
Collapse
```

`Profile` is removed. `Usage` is removed from the rail and reached through Settings. The `Creators` item stays as a
plain link and never expands into a list inside the rail — that shape change on `/creators` is what made the menu
feel unsettled.

### The Settings page

`Settings` opens `/settings/profile/` (existing URL, so no redirect is needed) and shows a two-column layout:

- left: the section list, `Profile`, `Usage`, `Security`, and on legacy `Connected apps`, `Storage`, `AI`
- right: the selected section

The hosted-mode filter that hides every section but Profile is removed, with the exception kept only where a
section genuinely cannot work hosted (its data has no hosted endpoint). Each such exception is listed explicitly
in the code rather than hidden behind one broad filter.

### Usage

Usage moves from `/usage/` to `/settings/usage/` so every account setting shares one prefix and one nav.

Three places link to it and must be updated: the rail (removed), `features/shell/account-menu.tsx`, and
`features/home/local-home.tsx`. `/usage/` keeps a page that redirects to the new location, so an old bookmark
does not 404 in a static export.

## What is left to the builder

- The exact wording of each section's description line.
- Whether `Security` is shown in hosted mode today; if its data has no hosted endpoint it moves to the explicit
  exception list rather than being silently dropped.
- Visual details inside the existing `.settings-nav` styling.
- Any spacing needed when the section list is long enough to scroll.
