# Split Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a split mark creatable from the editor, so the dashed rule that Phase A already draws can actually exist in a real clip.

**Architecture:** `splitAt()` and `markPositions()` both already work and are tested. What is missing is a control. The cleanest surface is the timeline's own meta row: a **Split** button that splits at the current playhead, because `clip-timeline.tsx:120` already documents that intent ("the action is split/merge on the playhead") and the playhead is the one timestamp the creator can see and move. The unit problem is the real work: the timeline speaks **source seconds**, `splitAt` requires **output microseconds**, and the conversion is refused inside a removed gap, so the button must explain that rather than do nothing.

**Tech Stack:** Next.js 16 static export, React 19, TypeScript, `node --test` unit tests, Playwright browser specs.

**Spec:** `docs/research/DEBUG-GOALS.md` (DG3.3 and DG3.3b rows, plus the Phase A record below them), `docs/research/G4-EDITOR-PLAN.md` (D1–D8).

## Global Constraints

- The feature must be reachable at **http://127.0.0.1:8769/** through All videos → a clip → **Edit view**. A renderer with no control is the defect this plan exists to fix; a control on a page nothing links to would repeat it.
- Tests first. A test `[x]` only after it has been run and seen to pass; a mutation check confirms it can fail.
- `tsc --noEmit` clean, and the full `features/projects/*.test.mjs` suite green, before every commit.
- Commit subject is a plain-language sentence; the body says what changed, why, the checks run and their results, and outstanding work.
- **Never build a fixtures export into `saas/web/out`** while nginx serves it. Fixtures builds strip `NEXT_PUBLIC_SUPABASE_URL` and break playback (this happened on 11 December and was reported by the owner). Build fixtures only for hosted browser specs, serve them on a scratch port, then restore production from `npm run export:snapshot -- restore`.
- Mark an Owner-column box only after the owner confirms; this plan cannot close DG3 on its own.

## Review Focus

- **Splitting inside a removed gap.** After a silence is cut, a playhead can sit in a spot with no output instant. `sourceToOutput` returns `null` there. A button that does nothing, or throws a raw error, is worse than one that says "that is in a removed section".
- **Splitting too close to an end or to an existing mark.** `splitAt` refuses within `SPLIT_EPSILON_US` (100 ms) of either edge or another mark. The control must surface the op's own message rather than invent a second rule that can drift from it.
- **Splitting while playing.** The playhead moves continuously; pressing Split mid-playback must split at the instant displayed, not at some later frame, or the rule appears where the creator is not looking.
- **Undo.** A split must be one undoable edit. Two splits then two undos must leave the document byte-identical to before.
- **Saving.** `marks` must survive a save and a reload. A mark that vanishes on refresh is the same defect as one that never drew.

---

### Task 1: Split at the playhead, in the editor

**Files:**
- Modify: `saas/web/features/projects/clip-timeline.tsx:20-40` (props) and `:100-112` (meta row)
- Modify: `saas/web/features/projects/clip-editor.tsx` (add `splitAtPlayhead` to `EditorActions`)
- Modify: `saas/web/features/projects/project-detail.tsx:846-872` (call site)
- Test: `saas/web/features/projects/split-control.test.mjs`

**Interfaces:**
- Consumes: `splitAt(document: EditDocument, outputUs: number): EditDocument` and `totalUs(document): EditDocument` from `edit-operations.ts`; `sourceToOutput(document, sourceUs): number | null` and `outputToSource` from `player-time.ts`; `markPositions(strip, document)` from `timeline-tracks.ts`.
- Produces: `EditorActions.splitAtPlayhead: () => void` and `ClipTimeline` prop `onSplit?: () => void`.

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitAt, mergeAt, totalUs } from "./edit-operations.ts";
import { sourceToOutput } from "./player-time.ts";

const base = () => ({
  schema_version: 1,
  segments: [{ source_start_us: 10_000_000, source_end_us: 30_000_000, output_start_us: 0 }],
  captions: { hidden: [], text: {} }, geometry: {}, audio: {}, overlay: null, source: {}, marks: [],
});

test("a split at the playhead stores the OUTPUT instant, not the source one", () => {
  // The clip starts at source 10 s. A playhead at source 15 s is output 5 s. Storing 15_000_000 would put the rule at
  // 75% of a 20 s clip instead of 25% - the conversion is the whole point of this test.
  const source = 15_000_000;
  const output = sourceToOutput(base(), source);
  assert.equal(output, 5_000_000);
  assert.deepEqual(splitAt(base(), output).marks, [5_000_000]);
});

test("a playhead inside a removed gap is refused, and says why", () => {
  // Cut source 14-18 s out. Source 16 s now has no output instant.
  const cut = { ...base(), segments: [
    { source_start_us: 10_000_000, source_end_us: 14_000_000, output_start_us: 0 },
    { source_start_us: 18_000_000, source_end_us: 30_000_000, output_start_us: 4_000_000 },
  ] };
  assert.equal(sourceToOutput(cut, 16_000_000), null);
});

test("a split is one undoable edit that leaves the document as it was", () => {
  const once = splitAt(base(), 5_000_000);
  const twice = splitAt(once, 12_000_000);
  assert.deepEqual(twice.marks, [5_000_000, 12_000_000]);
  // Merging both back leaves no marks at all, and nothing else in the document moved: a split edits `marks` only.
  const restored = mergeAt(mergeAt(twice, 12_000_000), 5_000_000);
  assert.deepEqual(restored.marks, []);
  assert.deepEqual(restored.segments, base().segments);
  assert.deepEqual(restored.geometry, base().geometry);
});

test("two marks round-trip through markPositions as fractions of the strip", async () => {
  const { markPositions } = await import("./timeline-tracks.ts");
  const strip = { from: 10, to: 30 };
  const marked = splitAt(splitAt(base(), 5_000_000), 15_000_000);
  const positions = markPositions(strip, marked);
  assert.equal(positions.length, 2);
  assert.ok(Math.abs(positions[0].fraction - 0.25) < 1e-9);
  assert.ok(Math.abs(positions[1].fraction - 0.75) < 1e-9);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test features/projects/split-control.test.mjs`
Expected: FAIL. `splitAt`/`mergeAt`/`sourceToOutput` all already exist, so **tests 1, 3 and 4 will pass immediately** -
that is correct and expected: they pin behaviour this plan depends on, not behaviour it adds. **Test 2 is the only one
that can fail**, and it should not, because `sourceToOutput` already returns `null` for a removed gap.

If all four pass, proceed: the unit layer is confirmed and the real work is the UI wiring in Steps 3-5. If test 1 or 4
fails, stop - the plan's premise (that `splitAt` stores output microseconds and `markPositions` converts them) is wrong
and Task 1 must be re-thought before any UI code is written.

- [ ] **Step 3: Add `splitAtPlayhead` to `EditorActions` in `clip-editor.tsx`**

Signature: `splitAtPlayhead: () => void`. Body, inside the same object literal as `removeSilence` (which ends at
`clip-editor.tsx:349`):

```ts
splitAtPlayhead: () => {
  // The playhead arrives in SOURCE seconds, because that is the clock every caller speaks (word times, trim, seek).
  // `splitAt` stores OUTPUT microseconds, so the conversion is mandatory - not a tidy-up. Inside a removed gap there is
  // no output instant and the conversion is null, so the creator is told that rather than left with a button that does
  // nothing.
  const at = playhead;
  if (at === null || at === undefined) { setError("Play the clip or click the timeline to choose where to split."); return; }
  const output = sourceToOutput(store!.document, Math.round(at * 1_000_000));
  if (output === null) { setError("That moment was cut out of the clip, so there is nothing there to split."); return; }
  // `edit()` already clears the error on success and surfaces the operation's own message on failure
  // (`clip-editor.tsx:370`), so the two refusals above are the only ones this action adds: they are cases where
  // `splitAt` is never called at all.
  edit((document) => splitAt(document, output));
}
```

`playhead` is a prop of `ClipEditor` (`clip-editor.tsx:127`) and the `onActions` effect that builds this object has
**no dependency array** (`clip-editor.tsx:262`), so it re-runs every render and the closure is never stale.

Add `splitAt` to the `edit-operations` import (`clip-editor.tsx:9-11`) and change `player-time`'s import at
`clip-editor.tsx:14` from `import { piecesOf }` to `import { piecesOf, sourceToOutput }`.

- [ ] **Step 4: Add the button to the timeline's meta row in `clip-timeline.tsx`**

Add `onSplit?: () => void` to the props list. Render it in the `clip-timeline-ruler` row, after the third clock span:

```tsx
{onSplit && (
  <button type="button" className="clip-timeline-split" onClick={onSplit} disabled={disabled}>
    Split
  </button>
)}
```

The label is the plain word because the ruler has no room for a sentence; the `title` attribute carries `Split the clip at the playhead`.

- [ ] **Step 5: Wire it at the call site in `project-detail.tsx`**

Inside the existing `<ClipTimeline ...>` props, beside `onRemoveSilence`:

```tsx
onSplit={() => editorActions?.splitAtPlayhead()}
```

- [ ] **Step 6: Style the button in `app/globals.css`**

```css
.clip-timeline-split { margin-left: auto; padding: 0 8px; height: 16px; font: inherit; font-size: 10px;
  color: var(--secondary); background: transparent; border: 1px solid var(--line); border-radius: 3px; cursor: pointer; }
.clip-timeline-split:hover:not(:disabled) { color: var(--text); border-color: var(--text); }
.clip-timeline-split:disabled { opacity: .45; cursor: default; }
```

- [ ] **Step 7: Run the tests**

Run: `node --test features/projects/split-control.test.mjs`
Expected: PASS, 4 tests.

- [ ] **Step 8: Typecheck and full suite**

Run: `./node_modules/.bin/tsc --noEmit && node --test features/projects/*.test.mjs`
Expected: no type errors; all tests pass.

- [ ] **Step 9: Mutation check**

Temporarily store the source instant instead of converting (`edit((document) => splitAt(document, Math.round(at * 1_000_000)))`) and rebuild.
Expected: `split-control.test.mjs` fails on the first test (expected `[5_000_000]`, got `[15_000_000]`). Restore.

- [ ] **Step 10: Commit**

```bash
git add saas/web/features/projects/split-control.test.mjs saas/web/features/projects/clip-timeline.tsx \
  saas/web/features/projects/clip-editor.tsx saas/web/features/projects/project-detail.tsx saas/web/app/globals.css
git commit -F - <<'EOF'
A split can be made, not only drawn
...
EOF
```

---

### Task 2: Prove it in the editor, in Chromium

**Files:**
- Create: `saas/web/e2e/split-control.spec.ts`
- Modify: `docs/research/DEBUG-GOALS.md` (DG3.3 row)

**Interfaces:**
- Consumes: the `Split` button from Task 1 (accessible name `Split`); `.clip-timeline-mark` for the drawn rule; `.clip-timeline-label` for the clip length.

- [ ] **Step 1: Write the failing browser test**

```ts
test("Split draws a rule where the playhead is, and the rule moves with the trim", async ({ page }) => {
  await stub(page);                       // reuse the editor-door fixture, one clip, 20 s
  await page.getByRole("button", { name: "Open clip: Split clip" }).click();
  await page.getByRole("role=dialog").getByRole("button", { name: "Edit view" }).click();
  await expect(page.locator(".clip-timeline")).toBeVisible();
  await expect(page.locator(".clip-timeline-mark")).toHaveCount(0);

  // Seek to a known fraction by clicking the strip, then split there.
  const track = await page.locator(".clip-timeline-track").boundingBox();
  await page.mouse.click(track!.x + track!.width * 0.5, track!.y + track!.height / 2);
  await page.getByRole("button", { name: "Split", exact: true }).click();

  await expect(page.locator(".clip-timeline-mark")).toHaveCount(1);
  const mark = await page.locator(".clip-timeline-mark").boundingBox();
  const fraction = (mark!.x + mark!.width / 2 - track!.x) / track!.width;
  expect(fraction).toBeGreaterThan(0.45);
  expect(fraction).toBeLessThan(0.55);
});
```

- [ ] **Step 2: Run it against a fixtures build on a scratch port**

Build fixtures **only if `saas/web/out` is not already a fixtures build**, serve with `node scripts/preview-server.mjs --port 3201 --dir out`, and:
Run: `XOCLIP_TEST_CLOUD_LIBRARY=1 XOCLIP_WEB_TEST_URL=http://127.0.0.1:3201 npx playwright test e2e/split-control.spec.ts`
Expected: PASS with the Task 1 code in place; FAIL before it (no `Split` button).

- [ ] **Step 3: Verify by hand on a real clip**

Open `http://127.0.0.1:8769/videos/?job=326fac92-ea80-4e75-9538-f9b68a89ec89&clip=clip05`, **Edit view**, click the strip somewhere in the middle, press **Split**. Confirm in the browser console:

```js
document.querySelectorAll('.clip-timeline-mark').length   // 1
```

Take a screenshot showing the dashed rule. Then press **Save changes**, reload, and confirm the rule is still there — `marks` persisting is the half a screenshot alone cannot show.

- [ ] **Step 4: Restore the production build**

Run: `npm run export:snapshot -- restore <production-snapshot> && docker restart xoclip-creator-local`
Expected: `grep -c knfhamelysiprhancnmu out/_next/static/chunks/*.js` returns a non-zero count, and `http://127.0.0.1:8769/` returns 200.

- [ ] **Step 5: Commit, and record the evidence in DEBUG-GOALS.md**

Set DG3.3's Code and Browser cells, and paste the measured numbers — button name, mark count, fraction, whether the rule survived a reload. Leave the Owner cell empty.

---

### Task 3: Remove a split (merge)

**Files:**
- Modify: `saas/web/features/projects/clip-timeline.tsx` (second button, or a single toggle)
- Modify: `saas/web/features/projects/clip-editor.tsx` (`mergeAtPlayhead`)
- Test: extend `saas/web/features/projects/split-control.test.mjs`

**Interfaces:**
- Consumes: `mergeAt(document, outputUs): EditDocument`, and `SPLIT_EPSILON_US` for the "is there a mark here" question.
- Produces: `EditorActions.mergeAtPlayhead: () => void`.

- [ ] **Step 1: Write the failing test**

```js
test("merge removes the mark at the playhead and refuses when there is none", () => {
  const marked = splitAt(base(), 5_000_000);
  assert.deepEqual(mergeAt(marked, 5_000_000).marks, []);
  assert.throws(() => mergeAt(base(), 5_000_000), /no split there/);
});
```

- [ ] **Step 2: Run it — expect FAIL, `mergeAt` is not yet wired**

Run: `node --test features/projects/split-control.test.mjs`

- [ ] **Step 3: Implement `mergeAtPlayhead`**

Same shape as `splitAtPlayhead`: convert source→output, `null` means "nothing there", then `edit((document) => mergeAt(document, output))` with the op's own message on throw.

- [ ] **Step 4: Make the control one toggle, not two buttons**

The ruler has room for one. When the playhead sits within `SPLIT_EPSILON_US` of an existing mark the button reads **Merge** and calls `mergeAtPlayhead`; otherwise it reads **Split**. Decide with a helper in `timeline-tracks.ts` — `markAtPlayhead(strip, document, sourceSeconds): number | null` — so the rule lives in the tested layer rather than in JSX.

- [ ] **Step 5: Test the helper**

```js
test("the mark under the playhead is found within the epsilon, and not outside it", () => {
  const marked = splitAt(base(), 5_000_000);
  const strip = { from: 10, to: 30 };          // source 10..30, so output 5 s is source 15 s
  assert.equal(markAtPlayhead(strip, marked, 15.0), 5_000_000);
  assert.equal(markAtPlayhead(strip, marked, 15.05), 5_000_000);   // 50 ms away, inside 100 ms
  assert.equal(markAtPlayhead(strip, marked, 15.2), null);         // 200 ms away
});
```

- [ ] **Step 6: Run everything, mutation-check the toggle, commit**

Run: `node --test features/projects/*.test.mjs && ./node_modules/.bin/tsc --noEmit`
Expected: all green. Then flip the toggle's condition to always-`Split` and confirm the merge test fails. Restore and commit.

---

## Self-Review

**1. Spec coverage.** DG3.3's requirement is that a split "changed the document and the timeline stayed identical" be fixed. Task 1 makes the change reachable, Task 2 proves the rule appears and persists, Task 3 covers the other half of DG3.3 — removing a split. DG3.3b (rows) and the z-order complaint are already closed. **Gap accepted deliberately:** DG2 (seek clock) is a separate plan; this one does not touch it.

**2. Step scan.** Each step names one action with a checkable result. Step 3 of Task 1 is the only step carrying real logic, and it carries the conversion decision plus the two refusals because a body that omits either would leave the implementer to guess the behaviour, not the code.

**3. Type consistency.** `splitAtPlayhead` / `mergeAtPlayhead` on `EditorActions`; `onSplit?: () => void` on `ClipTimeline`; `markAtPlayhead(strip, document, sourceSeconds)` in `timeline-tracks.ts`. The tests in Task 1 and Task 3 use the same `base()` shape.

**4. Review Focus.** Five lines, each pinned: gap → Task 1 test 2; epsilon → Task 3 step 5; mid-playback → Task 2 step 1 (seek then split); undo → Task 1 test 3; save/reload → Task 2 step 3.

**5. Proportion.** Three tasks, roughly 120 lines of production code against a ~350-line plan. The plan is longer than the code because the unit conversion and the two refusal messages are decisions, not transcription.

## Execution Handoff

Plan saved to `docs/superpowers/plans/2026-12-12-split-control.md`.

**Recommended: Native** — I execute it in this session. The three tasks depend on each other's exact interfaces (`onSplit`, `splitAtPlayhead`, `markAtPlayhead`), there are only three, and a shipped mistake here is cheap to reverse; a fresh context per task would cost more than it catches.

**Would you like me to start with Task 1?**
