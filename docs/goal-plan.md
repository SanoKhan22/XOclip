# XOclip product goal plan

**Date** 2026-12-05

**Product goal.** Build a creator studio that turns recorded streams and live moments into useful, editable clips. A creator can understand whether a source is eligible, follow the job while it runs, find the best moments, and get an export they can use.

**How this file fits.** This is the benchmark and proposed product sequencing document. [PRD](PRD.md) owns requirements. [Roadmap](ROADMAP.md) owns release order. [Execution](EXECUTION.md) owns implementation and verification tasks. [Progress](PROGRESS.md) owns dated results. The active [Twitch VOD plan](TWITCH-VOD-PLAN.md) owns that slice's design.

## Measure the workflows before expanding scope

Use the owner's signed-in Chromium session and existing authorized sample content. Keep captured evidence to route templates, timing, outcome, and entitlement state. Never copy account details, original media, private URLs, tokens, or the competitor's visual assets into the project. Compare workflows and observable behavior. Keep the XOclip visual system and implement from XOclip's own requirements.

| Workflow | What to observe | What to time or count |
| --- | --- | --- |
| Entry and navigation | First usable dashboard, sidebar, library, recent projects, empty and error states | Hard reload to usable content. First route visit and warm return. Document navigations and request counts. |
| Source and eligibility | Link or file input, source preview, supported platforms, range options, preflight limitations, upgrade labels | Submit a source value only where an existing sample or approved fixture is available. Time preview to stable result, feedback on invalid input, and account allowance display. |
| Queue and projects | Processing status, progress updates, recovery messaging, folders, filtering and sorting | Click to project cards. Count initial reads and active polling or subscriptions. Measure queue-to-first-clip separately using approved existing or newly authorized evidence. |
| Clip review and editing | Thumbnail, inspector, captions, transcript, timeline, layout, brand controls and visible score explanation | Click to inspector and first decoded frame separately. Time opening transcript and editing panels. Measure save through published revision only in an explicitly approved disposable project. |
| Export and distribution | Export options, bulk selection, publish setup, calendar, analytics and result states | Time to a usable preview or exported artifact where access permits. Publishing and trial-credit consumption require separate authorization. |
| Workspace, billing and integrations | Team roles, profile, account limits, credit display, available integrations and plan restrictions | Time to usable screens, confirm view access and record restrictions separately. External account linking, checkout and invitations are outside read-only benchmark testing. |

Use the same Chromium setup, visible-content predicate and dataset class where comparison is possible. Capture at least three repeats for an exploratory route comparison, distinguish cold and warm runs, and record how many samples actually succeeded. Treat those observations as individual lab measurements, not population percentiles. Use the existing [XOclip action baseline](Uiscan.md) and rerun matched XOclip flows when comparing times. A navigation spinner disappearing, the first useful card rendering, the first decoded video frame and a job finishing are distinct events.

### Evidence labels

- **Observed** means reproduced in the authenticated browser. Time each stage independently and note the entitlement or fixture used.
- **Documented** means the vendor describes the capability in public materials. It establishes a feature to inspect.
- **Unavailable** means the current account cannot access a feature or the route requires an external side effect. Record the visible gate.
- **Unmeasured** means no complete interaction timing was captured.

## Public competitor baseline

| Area | Publicly documented capability | Proposed XOclip decision |
| --- | --- | --- |
| Intake and review | Link/file inputs, clipping, captions and reframe | Make one public Twitch VOD and range produce a playable clip through the existing pipeline. Prioritize readable eligibility, progress and errors. |
| Editing and branding | Text/timeline edit, manual reframe, branding and asset controls | Start from the existing Clip Inspector, transcript and remake flow. Review which edits creators use before expanding the editor. |
| Export and publishing | Downloads, editor interchange formats, connected social accounts and scheduling | Ship dependable download first. Add one publishing provider with replay-safe status tracking. Review bulk operations and interchange after pilot demand. |
| Workspace and accounting | Projects, team workflows, plan limits and credit balances | Keep personal workspaces and accountable processing usage for the pilot. Expand team roles, entitlements and paid credits after reliability and cost verification. |
| Automation | Public integration tools for projects, clips, transcript, exports and publishing | Reuse the versioned API contracts when external API or MCP becomes a release goal. Keep workspace and eligibility rules shared. |

Sources include [OpusClip product](https://www.opus.pro/), [Learning Center](https://www.opus.pro/learning-center), [Team Workspaces](https://www.opus.pro/team-workspace), [public plan comparison](https://www.opus.pro/pricing), and [MCP tool reference](https://www.opus.pro/blog/opusclip-mcp-tools-reference). The benchmark does not establish OpusClip's private architecture.

## Signed-in Chromium benchmark

The authenticated evidence is pending sign-in. Public feature documentation currently supplies the baseline above. Use the visible workspace to identify available routes and record timings independently for each measured interaction.

## Proposed XOclip release sequence

| Milestone | Outcome | Release evidence |
| --- | --- | --- |
| **1. Twitch VOD and eligibility** | A creator pastes an accessible Twitch VOD on Home, checks a selected range, submits and opens a playable clip. Use the existing acquisition helper, admission and render flow. Deliver guest submission and Creator Clips channel matching as the planned next slices. | One authorized source completes through publication. Previews do not reserve processing time. Retrying an accepted submission does not duplicate acquisition, a job or usage. Invalid, inaccessible, mismatched and over-allowance sources have clear outcomes. [Roadmap 03](ROADMAP.md#03--twitch-recording-to-playable-clips) |
| **2. Manual Hosted Live** | An invited creator starts one Twitch session, reconnects, requests a manual clip and stops. A separate allowance and worker deadline bound each session. | Reload restores the correct session, repeated Stop settles once, deadlines hold with the browser closed, and clips appear in the existing library and Activity. [Roadmap 04](ROADMAP.md#04--hosted-live-in-the-existing-creator-tab) |
| **3. Repeatable clip review and export** | Review scored clips, use transcript to locate moments, edit the selected clip, publish a revision and download. Trial one provider for social publishing after the basic export is reliable. | Observe time to first useful clip, edit success, first frame, download completion, revision recovery and replay-safe provider delivery with consenting creators. [Roadmap 07–10](ROADMAP.md#creator-completeness-and-cloud-cutover) |
| **4. Pilot growth and SaaS foundations** | Complete account lifecycle, publish the supported feature set, add usage and billing visibility, and grow the operator and creator analytics workflows. | Verify workspace isolation, support lookup, cost per usable output, reconciliation and safe limits before widening the cohort. Evaluate additional inputs, brand kits, teams and clients against pilot evidence. [Launch roadmap](ROADMAP.md#launch-and-expansion) |

Keep the regional API, account-scoped cache and separate workers for the pilot. Give each new screen a bounded read and its own loading, empty and error states. Keep acquisition, renders, remakes and publisher work off the interaction path. Make the final eligibility and accounting decision in the backend. Run the existing PRD warm navigation and interactive API checks on the feature's affected flows. Reopen backlog and mixed-session capacity work before widening traffic or when a measured regression blocks a release. [XOclip performance baseline](Uiscan.md) · [Capacity checks](CAPACITY.md)
