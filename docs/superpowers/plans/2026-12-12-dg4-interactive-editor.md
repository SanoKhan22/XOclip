# DG4 Interactive Editor — Option A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close DG4.1's manipulation half and DG4.2's undo clause — one undo step per drag, resize handles for the text layer, and proof that a drag survives save and reload.

**Architecture:** The geometry already works: `overlay.ts` stores position and size as fractions of the frame, `dragOverlayTo` and `nudgeOverlay` are pure and tested at two output sizes. What is missing is (a) **gesture coalescing** in `EditStore`, because `apply()` pushes an undo entry on every pointer move, (b) **resize**, because `size` is editable only through a slider, and (c) a **reload comparison**, because nothing proves a drag persists. Coalescing lives in `EditStore` as an explicit `beginGesture`/`endGesture` pair so the rule is one rule for every drag in the editor, not a flag passed per call site.

**Tech Stack:** Next.js 16 static export, React 19, TypeScript, `node --test` unit tests, Playwright browser specs in Chromium.

**Spec:** `docs/research/DEBUG-GOALS.md` §DG4 (DG4.1 and DG4.2), `docs/research/Goals.md` G3.5 (editor parity, one pinned feature at a time on both surfaces).

## Global Constraints

- Reachable at **http://127.0.0.1:8769/** through All videos → a clip → **Edit view** → the **Text** tool. A renderer with no control is the defect these goals exist to fix.
- **Frame fractions, never pixels.** `size` is a fraction of frame HEIGHT; `x`/`y` are fractions of the frame. The server enforces `0.02 <= size <= 0.4` and `0 <= x,y <= 1` (`saas/api/edl.py::_normalise_overlay`), so the client must clamp to the same bounds before writing or a save 422s.
- Tests first. A box is `[x]` only after the command was run and seen to pass, plus a mutation check proving the test can fail.
- `npx tsc --noEmit` clean and `node --test features/projects/*.test.mjs` fully green before every commit.
- **Never build a fixtures export into `saas/web/out` while nginx serves it.** Fixtures builds strip `NEXT_PUBLIC_SUPABASE_URL` and break playback. Build fixtures only for hosted browser specs, serve on a scratch port (`--port 3101`), then restore production with `npm run export:snapshot -- restore`.
- After any production rebuild, run `docker restart xoclip-creator-local` — a replaced `out/` directory leaves the container bound to a dead inode and the dashboard answers **403**.
- Mark an **Owner** box only after the owner confirms. This plan cannot close DG4 on its own.

## Review Focus

- **A drag that becomes hundreds of undo steps.** Today every pointer move calls `store.apply()`, which pushes an undo entry. Undo appears to work while stepping back one pixel at a time. `beginGesture`/`endGesture` must make one drag exactly one undo, and a drag that is cancelled (pointer released outside, component unmounted) must not leave a gesture open.
- **A resize below or above the server's bounds.** `size` outside `0.02..0.4` is a **422 on save**, so a resize that looks fine in the preview can lose the whole edit. The clamp must live in one function used by both the drag and the keyboard path — and the slider that exists today (`0.03..0.25`) must not remain the narrower second rule.
- **A resize that changes position.** The layer is stored as a CENTRE. Growing the text from a corner handle must not move that centre unless the handle implies it, or dragging the right edge will shift the text leftwards.
- **A drag that silently vanishes on reload.** Save, reload, and compare the stored fractions. A layer that returns to its default position is the same class of defect as one that never moved.
- **One undo after Save.** History is deliberately kept across a save (`markSaved`), so the gesture boundary must survive it: undo after a save must revert the whole drag, not one step of it.

---

### Task 1: Gesture coalescing in `EditStore`

**Files:**
- Modify: `saas/web/features/projects/edit-document.ts:45-120` (`EditStore`)
- Test: `saas/web/features/projects/edit-history.test.mjs`

**Interfaces:**
- Consumes: nothing (self-contained).
- Produces: `EditStore.beginGesture(): void`, `EditStore.endGesture(): void`, and `EditStore.undoDepth: number` (already exists). While a gesture is open, `apply()` records **no** undo entry; the entry is taken once, at `beginGesture`.

- [ ] **Step 1: Write the failing test**

```js
test("a gesture is one undo step however many changes it contains", () => {
  const store = new EditStore(doc(), 1);
  store.beginGesture();
  for (let px = 0; px < 50; px += 1) store.apply({ overlay: { ...overlay, x: 0.5 + px / 1000 } });
  store.endGesture();
  assert.equal(store.undoDepth, 1, "fifty moves inside one gesture are one undo entry");
  store.undo();
  assert.deepEqual(store.document.overlay, overlay, "undo returns to the position before the gesture");
});

test("a gesture with no change in it records nothing", () => {
  const store = new EditStore(doc(), 1);
  store.beginGesture();
  store.endGesture();
  assert.equal(store.undoDepth, 0, "pressing and releasing without moving must not add an undo step");
});

test("apply outside a gesture still records one step per change", () => {
  const store = new EditStore(doc(), 1);
  store.apply({ overlay: { ...overlay, x: 0.2 } });
  store.apply({ overlay: { ...overlay, x: 0.3 } });
  assert.equal(store.undoDepth, 2, "the non-gesture path is unchanged, so sliders keep stepping");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd saas/web && node --test features/projects/edit-history.test.mjs`
Expected: FAIL — `store.beginGesture is not a function`.

- [ ] **Step 3: Implement `beginGesture` / `endGesture` in `saas/web/features/projects/edit-document.ts`**

Add a private `gestureBase: EditDocument | null` and `gestureChanged = false`. `beginGesture()` stores `clone(this.current)` and clears the flag. `apply()` sets `gestureChanged = true` when a gesture is open instead of pushing. `endGesture()` pushes `gestureBase` onto `undoStack` once if `gestureChanged`, then clears both. Trimming to `limit` uses the same `shift()` as `apply` so history length is one rule.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd saas/web && node --test features/projects/edit-history.test.mjs`
Expected: PASS, 3 tests.

- [ ] **Step 5: Mutation check**

Temporarily remove the `if (this.gestureBase === null)` guard around the push in `apply()`. Re-run: the first test must FAIL with `undoDepth` 50. Restore the guard.

- [ ] **Step 6: Commit**

```bash
git add saas/web/features/projects/edit-document.ts saas/web/features/projects/edit-history.test.mjs
git commit -m "One undo step per drag, instead of one per pointer move"
```

---

### Task 2: Wire the gesture into the canvas drag

**Files:**
- Modify: `saas/web/features/projects/clip-player.tsx:590-620` (canvas `onPointerDown` drag)
- Modify: `saas/web/features/projects/clip-editor.tsx:63` and `:363` (`moveOverlay` → add gesture boundaries)
- Test: `saas/web/features/projects/overlay-gesture.test.mjs`

**Interfaces:**
- Consumes: `EditStore.beginGesture` / `endGesture` from Task 1.
- Produces: `EditorActions` gains `beginOverlayGesture: () => void` and `endOverlayGesture: () => void`, called by the player on pointer-down and pointer-up respectively.

- [ ] **Step 1: Write the failing test**

```js
test("the canvas opens a gesture on pointerdown and closes it on pointerup", () => {
  const at = live.indexOf("setPointerCapture(event.pointerId)");
  assert.ok(at > -1, "the canvas drag must exist");
  const region = live.slice(at, at + 900);
  assert.match(region, /onDragStart\?\.\(\)/, "pointerdown must open the gesture");
  const up = live.slice(live.indexOf("const up = () =>"), live.indexOf("const up = () =>") + 300);
  assert.match(up, /onDragEnd\?\.\(\)/, "pointerup must close it, or the gesture never ends");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd saas/web && node --test features/projects/overlay-gesture.test.mjs`
Expected: FAIL — `onDragStart` not found in the drag region.

- [ ] **Step 3: Implement in `clip-player.tsx` and `clip-editor.tsx`**

Add optional `onDragStart?: () => void` and `onDragEnd?: () => void` props to `ClipPlayer`. Call `onDragStart` inside `onPointerDown` after `hitOverlay` succeeds and before the first `onDragLayer`; call `onDragEnd` in the existing `up` handler, before the listeners are removed. In `clip-editor.tsx`, map them to `store.beginGesture()` / `store.endGesture()` plus `rerender()`. Wire both through `project-detail.tsx` where `onDragLayer` is already passed (`:719`).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd saas/web && node --test features/projects/overlay-gesture.test.mjs`
Expected: PASS.

- [ ] **Step 5: Mutation check**

Remove the `onDragEnd?.()` call from `up`. The test must FAIL. Restore it.

- [ ] **Step 6: Commit**

```bash
git add saas/web/features/projects/clip-player.tsx saas/web/features/projects/clip-editor.tsx \
        saas/web/features/projects/project-detail.tsx saas/web/features/projects/overlay-gesture.test.mjs
git commit -m "A text-layer drag is one undo step, opened and closed by the pointer"
```

---

### Task 3: Resize, as a pure function with the server's bounds

**Files:**
- Modify: `saas/web/features/projects/overlay.ts` (add `resizeOverlay`, export bounds constants)
- Test: `saas/web/features/projects/overlay-resize.test.mjs`

**Interfaces:**
- Produces: `export const OVERLAY_MIN_SIZE = 0.02` and `OVERLAY_MAX_SIZE = 0.4`; `export function resizeOverlay(overlay: TextOverlay, size: number): TextOverlay` returning a layer whose `size` is clamped to those bounds and whose `x`/`y` are **unchanged**.

- [ ] **Step 1: Write the failing test**

```js
test("resizing changes the size and nothing else", () => {
  const bigger = resizeOverlay(overlay, 0.2);
  assert.equal(bigger.size, 0.2);
  assert.deepEqual([bigger.x, bigger.y], [overlay.x, overlay.y], "the anchor stays put");
  assert.deepEqual([bigger.text, bigger.colour], [overlay.text, overlay.colour]);
});

test("a resize is clamped to the bounds the server accepts", () => {
  assert.equal(resizeOverlay(overlay, 0).size, OVERLAY_MIN_SIZE, "below the floor would be a 422 on save");
  assert.equal(resizeOverlay(overlay, 9).size, OVERLAY_MAX_SIZE, "above the ceiling likewise");
});

test("the bounds match what the server enforces", () => {
  assert.equal(OVERLAY_MIN_SIZE, 0.02);
  assert.equal(OVERLAY_MAX_SIZE, 0.4);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd saas/web && node --test features/projects/overlay-resize.test.mjs`
Expected: FAIL — `resizeOverlay is not a function`.

- [ ] **Step 3: Implement in `saas/web/features/projects/overlay.ts`**

Implement `resizeOverlay` as `{ ...overlay, size: Math.min(OVERLAY_MAX_SIZE, Math.max(OVERLAY_MIN_SIZE, size)) }`. Define the two constants beside the existing `overlayBox` with a comment naming `saas/api/edl.py::_normalise_overlay` as their source, so a change there is visibly paired with a change here.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd saas/web && node --test features/projects/overlay-resize.test.mjs`
Expected: PASS, 3 tests.

- [ ] **Step 5: Mutation check**

Change the floor to `0.01`. The bounds test must FAIL. Restore.

- [ ] **Step 6: Commit**

```bash
git add saas/web/features/projects/overlay.ts saas/web/features/projects/overlay-resize.test.mjs
git commit -m "Resize the text layer, clamped to the bounds the server accepts"
```

---

### Task 4: Resize handles on the canvas

**Files:**
- Modify: `saas/web/features/projects/clip-player.tsx` (draw handles, hit-test them, drag them)
- Modify: `saas/web/features/projects/clip-editor.tsx` (`resizeOverlay` action)
- Test: `saas/web/e2e/overlay-resize.spec.ts`

**Interfaces:**
- Consumes: `resizeOverlay`, `OVERLAY_MIN_SIZE`, `OVERLAY_MAX_SIZE` from Task 3; `onDragStart`/`onDragEnd` from Task 2.
- Produces: `EditorActions.resizeOverlay: (size: number) => void`.

- [ ] **Step 1: Write the failing test**

```ts
test("dragging the corner handle enlarges the text and the export agrees", async ({ page }) => {
  // Setup as in seek-then-play.spec.ts, then:
  await page.getByRole("button", { name: "Edit view" }).click();
  await page.getByRole("tab", { name: "Text" }).click();
  const canvas = page.locator(".clip-player-captions");
  const before = await page.getByLabel("Text size").inputValue();
  // Drag the bottom-right handle outwards by 20% of the canvas width.
  const box = await canvas.boundingBox();
  await page.mouse.move(box!.x + box!.width * 0.72, box!.y + box!.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.9, box!.y + box!.height * 0.3, { steps: 8 });
  await page.mouse.up();
  const after = await page.getByLabel("Text size").inputValue();
  expect(Number(after)).toBeGreaterThan(Number(before));
  // One gesture, one undo.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("Text size")).toHaveValue(before);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd saas/web && XOCLIP_TEST_CLOUD_LIBRARY=1 XOCLIP_TEST_HOSTED_HOME=1 XOCLIP_WEB_TEST_EXPORT=1 npx playwright test overlay-resize --project=desktop --port 3101`
Expected: FAIL — no handle to grab, so the size does not change.

- [ ] **Step 3: Implement the handles in `clip-player.tsx`**

When `selected` and a layer exists, `overlayBounds` gives the box. Draw four 16 px squares at its corners in `SELECTION_COLOUR`, at `FRAME` scale so they are the same relative size at any zoom. In `onPointerDown`, test the four corners **before** `hitOverlay` (a corner press must resize, not move). Convert the pointer to frame pixels, compute `size` from the vertical distance to the anchor divided by `FRAME_H`, and call `onResizeLayer(size)` — which maps to `store.resizeOverlay` inside the same `beginGesture`/`endGesture` pair. The doc's "resize at two zoom levels" is satisfied because the conversion is in frame pixels at both sizes.

- [ ] **Step 4: Widen the existing slider to the server's bounds**

A size slider **already exists** at `project-detail.tsx:975`, labelled `aria-label="Text size"`, with `min={0.03} max={0.25}`. Those numbers are narrower than the server's `0.02..0.4` and match nothing — so the UI silently refuses sizes the document can hold. Change its `min` and `max` to the imported `OVERLAY_MIN_SIZE` / `OVERLAY_MAX_SIZE` and route its `onChange` through `editorActions.resizeOverlay`, so the slider and the handle share one clamp. Do **not** add a second control; the test's `getByLabel("Text size")` must keep resolving to exactly one element.

- [ ] **Step 5: Run test to verify it passes**

Run the command from Step 2. Expected: PASS.

- [ ] **Step 6: Mutation check**

Change the corner test to run **after** `hitOverlay`. The drag must now move the layer instead of resizing, and the size assertion fails. Restore.

- [ ] **Step 7: Commit**

```bash
git add saas/web/features/projects/clip-player.tsx saas/web/features/projects/clip-editor.tsx \
        saas/web/e2e/overlay-resize.spec.ts
git commit -m "Corner handles resize the text layer, at any preview size"
```

---

### Task 5: Prove a drag survives save and reload

**Files:**
- Test: `saas/web/e2e/overlay-persistence.spec.ts`

**Interfaces:**
- Consumes: everything above. No production change is expected; this task is a gate.

- [ ] **Step 1: Write the failing test**

```ts
test("a dragged layer is at the same place after Save and a reload", async ({ page }) => {
  // Setup as in seek-then-play.spec.ts, with the PUT /edit route capturing the document it receives.
  await page.getByRole("button", { name: "Edit view" }).click();
  await page.getByRole("tab", { name: "Text" }).click();
  // Drag the layer to a known place, then Save.
  const canvas = page.locator(".clip-player-captions");
  const box = await canvas.boundingBox();
  await page.mouse.move(box!.x + box!.width * 0.5, box!.y + box!.height * 0.15);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.7, box!.y + box!.height * 0.4, { steps: 10 });
  await page.mouse.up();
  await page.getByRole("button", { name: "Save changes" }).click();
  const written = await captureDocument();          // the PUT body
  expect(written.overlay.x).toBeCloseTo(0.7, 2);
  expect(written.overlay.y).toBeCloseTo(0.4, 2);
  // Reload: the stored document is what the editor opens.
  await page.reload();
  await page.getByRole("button", { name: "Edit view" }).click();
  await page.getByRole("tab", { name: "Text" }).click();
  await expect(page.getByLabel("Text size")).toHaveValue(String(written.overlay.size));
});
```

- [ ] **Step 2: Run and record**

Run: `cd saas/web && XOCLIP_TEST_CLOUD_LIBRARY=1 XOCLIP_TEST_HOSTED_HOME=1 XOCLIP_WEB_TEST_EXPORT=1 npx playwright test overlay-persistence --project=desktop --port 3101`

If it passes unchanged, record that in the commit body — the gate confirms existing behaviour. If it fails, fix the cause it names; do **not** weaken the assertion to `toBeGreaterThan(0)`.

- [ ] **Step 3: Confirm the gesture survives a save, then undo**

Extend the test: after Save, press Undo once and assert the layer is back at its starting place in **one** press. This is the Review Focus case "one undo after Save".

- [ ] **Step 4: Commit**

```bash
git add saas/web/e2e/overlay-persistence.spec.ts
git commit -m "A dragged text layer is in the same place after Save and a reload"
```

---

### Task 6: Full verification and the DG4 record

**Files:**
- Modify: `docs/research/DEBUG-GOALS.md` (DG4.1 and DG4.2 partial closures)

- [ ] **Step 1: Run the whole gate**

```sh
cd saas/web &&
npx tsc --noEmit &&
node --test features/projects/*.test.mjs &&
npm run export:snapshot -- save &&
npm run build:fixtures &&
XOCLIP_TEST_CLOUD_LIBRARY=1 XOCLIP_TEST_HOSTED_HOME=1 XOCLIP_WEB_TEST_EXPORT=1 \
  npx playwright test overlay-resize overlay-persistence seek-then-play --project=desktop --port 3101 &&
npm run export:snapshot -- restore &&
docker restart xoclip-creator-local
```

Expected: typecheck clean, every unit test green, 4+ browser tests pass, production export restored, and `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8769/` answers **200**.

- [ ] **Step 2: Update the DG4 rows**

In `docs/research/DEBUG-GOALS.md`, tick only what the gate proved. DG4.1's resize clause and DG4.2's undo clause become `[x]`; **leave the compositing question open** — that is Option B and is not in this plan. Leave the owner check unticked. Record the commands, the counts and the date beside them.

- [ ] **Step 3: Commit**

```bash
git add docs/research/DEBUG-GOALS.md
git commit -m "Record DG4 manipulation: one undo per gesture, resize handles, drag persistence"
```
