# Sano logo and mascot implementation plan

**Status** Brand brief captured on 2026-12-01. The first implementation step is a private review of the logo and motion studies.

Read [AGENTS.md](../AGENTS.md), the [PRD](PRD.md), and the [creator dashboard plan](CREATOR-DASHBOARD.md) before starting. Keep review and shipping checks open until verified. Record decisions and tests in [PROGRESS.md](PROGRESS.md).

## Brand source and intent

[Owner-supplied Sano artwork](../saas/web/brand/sano-reference.png) is the source for XOclip's new logo and mascot. Its bright yellow background, black X and O eyes, and wide curved smile make the face recognizable. Keep those proportions and the neutral smile in the static logo master. Use **Sano** as the character's name and **XOclip** as the product wordmark.

Sano should feel like a small drop of liquid with shallow depth. At rest it holds a clean silhouette. On movement the perimeter bends slightly, the center of mass shifts, and the body settles like a drop coming to rest. A soft rim and subtle shading can suggest 2.5D while the black face stays crisp. Start with a rounded square, a circle, and a soft, rounded star that share a center and compatible outline points. Teach the surface to morph and the face to blink independently, so the character stays recognizable during a transition.

Design two expressions of the same identity. The **static logo** is the original face in a fixed silhouette for the wordmark lockup, favicon and small surfaces. The **mascot** can blink, close its eyes, shift its expression, and change shape in response to product events. Use the reference yellow for Sano. Review how it sits alongside XOclip's espresso sidebar and orange actions on light and dark surfaces before approving any palette or logo rollout.

## First reaction set

| Reaction | Face and motion | First surface and trigger |
|---|---|---|
| **Idle / blink** | Default XO smile, brief eye close and reopen, soft body settle. | In a visible welcome or help spot. Play at most once on entry in the pilot. |
| **Happy / smiling** | Wider smile, a slight stretch and return to the rounded square or circle. | One warm welcome on first-run onboarding. The welcome copy still tells the user what to do. |
| **Thinking** | Eyes glance aside, asymmetrical mouth, a slow drop-like lean with a subtle edge change. | On an accepted project while XOclip is transcribing or finding moments. Worker status and progress remain visible next to it. |
| **Wow / ready** | Open surprised mouth, quick swell into a rounded star, then a soft settle. | When a job transitions to Ready and published clips are available. No celebration on reload or every status poll. |
| **Concerned / sad** | Small frown, softer eyes, gentle downward settle. | On a terminal processing failure. Place it next to the failure explanation and next action. |

Blinking and closing the eyes are independent, reusable face actions. Cancellation and a temporary connection drop keep their own text. They do not automatically trigger the failure expression. Use a short thinking motion rather than an indefinite loop. An empty successful job gets its own neutral state and creator-facing text.

## Implementation proposal

| Layer | Responsibility |
|---|---|
| `saas/web/brand/` | Store the original reference and the approved vector master. Keep the master usable for small, static exports. |
| `saas/web/components/brand/` | One typed React mascot and a fixed logo lockup, with reusable face parts, silhouette paths, and motion timing. |
| `saas/web/features/projects/` | Map existing project and stage transitions to reactions. The API remains the source of progress and outcomes. |
| Onboarding and settings | Reuse the same mascot for the welcome and an optional motion preview or preference when those screens exist. |

Use an inline SVG rig with composable outline, shading, and facial layers as the first prototype. It fits the existing TypeScript app and gives direct control over path points, eye motion, and timing. A dedicated animation tool with authored state machines could make richer motion easier to hand off to a motion designer if the first rig proves too hard to maintain. Compare the motion studies before introducing that runtime.

Proposed component controls are `reaction` (idle, happy, thinking, wow, concerned), `shape` (rounded square, circle, star), `motion` (system or still), and an optional `replayToken` for explicitly replaying a confirmed event. Keep the API independent of a particular animation engine. A job moving into Ready and yielding its first clip changes the replay token once. An unrelated render does not replay the reaction. Use the scoped job ID and event as the deduplication key when remounts or status polls can repeat it.

Start with a CSS-driven blink and simple settle. If shape interpolation needs JavaScript, run it only while visible, stop when the pose settles, and cancel it on unmount. Pause when the tab is hidden. Render a meaningful still pose on reduced motion and reserve the mascot's footprint to prevent layout movement. Avoid a dependency or mascot download on screens where it is absent. Treat the mascot as decorative when adjacent text already conveys the meaning. The logo link has an accessible XOclip name. No audio, flashing, or status that relies on color or animation.

## Workflow and review gates

| Stage | Work and evidence |
|---|---|
| **A brand review** | [ ] Show the original and a static lockup at small and standard sizes on light and dark surfaces. [ ] Show all five expressions and a water-drop motion study covering blink and square–circle–star transitions. [ ] Get owner approval for the face, silhouette, motion level, and fit with the dashboard palette. The existing dashboard layout review can proceed alongside the motion study. |
| **After visual approval** | [ ] Build the typed component and a fixture gallery with reaction, shape, and reduced-motion controls. [ ] Verify first paint, expression changes, requests to replay, still mode, and cleanup when offscreen or unmounted. [ ] Ask the owner to approve the playable preview before changing the app's primary mark. |
| **Stage C welcome and Stage E projects** | [ ] Add the approved static logo to selected hosted surfaces after checking readability. [ ] Integrate happy on welcome and thinking, wow, and concerned beside the project status. [ ] Test one celebration per Ready transition, correct handling of empty clips and cancellation, and no trigger from repeated polling. Confirm equivalent status and actions with motion disabled. |
| **Release and later use** | [ ] Check the logo at 16, 24 and 32 pixels, desktop and touch layouts, keyboard use, and reduced motion. Compare layout shift and browser work against the existing screens. [ ] Log the approved placement and release revision. Settings previews and additional placements can be reviewed when those screens are built. |

Use the same sample projects to run desktop and mobile Playwright checks. Save the gallery or screenshot references and test commands with each review. Use the existing job-stage logs to diagnose incorrect reactions. A mascot defect must never block or change a job. If motion needs to be rolled back, disable it at the component boundary and fall back to the approved stills while keeping the status and next action available.
