/**
 * 4.4.02 — the pointer lifecycle of a drag, driven by real events.
 *
 * The maths was already tested. This covers the part that was not: which listeners exist, when they are removed, and what
 * happens when the component goes away mid-drag. The inline version leaked - a `pointermove` listener on `window` removed only
 * on `pointerup` survives an unmount, so the next move calls `setState` on a dead component.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { beginDrag } from "./clip-timeline-math.ts";

function fakeTarget() {
  const listeners = new Map();
  return {
    addEventListener: (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener: (type, fn) => { listeners.get(type)?.delete(fn); },
    fire: (type, event = {}) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(event); },
    count: (type) => (listeners.get(type) ?? new Set()).size,
    total: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
  };
}

test("a drag listens for move and release", () => {
  const target = fakeTarget();
  beginDrag({ at: () => 0, apply: () => {}, target });
  assert.equal(target.count("pointermove"), 1);
  assert.equal(target.count("pointerup"), 1);
});

test("moving the pointer applies each new position", () => {
  const target = fakeTarget();
  const seen = [];
  beginDrag({ at: (x) => x, apply: (v) => seen.push(v), target });
  target.fire("pointermove", { clientX: 10, clientY: 0 });
  target.fire("pointermove", { clientX: 20, clientY: 0 });
  assert.deepEqual(seen, [10, 20]);
});

test("releasing removes both listeners", () => {
  // A listener left behind is what makes a handle "stick" to the cursor after the button is up.
  const target = fakeTarget();
  beginDrag({ at: () => 0, apply: () => {}, target });
  target.fire("pointerup");
  assert.equal(target.total(), 0);
});

test("a move after release does nothing", () => {
  const target = fakeTarget();
  const seen = [];
  beginDrag({ at: (x) => x, apply: (v) => seen.push(v), target });
  target.fire("pointerup");
  target.fire("pointermove", { clientX: 99, clientY: 0 });
  assert.deepEqual(seen, []);
});

test("cancelling a drag cleans up, which is what an unmount does", () => {
  // THE leak: closing the editor mid-drag used to leave the listeners attached.
  const target = fakeTarget();
  const drag = beginDrag({ at: () => 0, apply: () => {}, target });
  drag.cancel();
  assert.equal(target.total(), 0);
});

test("cancelling twice is not an error", () => {
  // `pointerup` then an unmount is the ordinary path, not an edge case.
  const target = fakeTarget();
  const drag = beginDrag({ at: () => 0, apply: () => {}, target });
  target.fire("pointerup");
  assert.doesNotThrow(() => drag.cancel());
  assert.doesNotThrow(() => drag.cancel());
});

test("releasing the capture is attempted and a failure is swallowed", () => {
  // `releasePointerCapture` throws if the capture is already gone, which happens on an ordinary click.
  let released = 0;
  const target = fakeTarget();
  const dragging = beginDrag({
    element: { releasePointerCapture: () => { released += 1; throw new Error("not captured"); } },
    pointerId: 3, at: () => 0, apply: () => {}, target,
  });
  assert.doesNotThrow(() => target.fire("pointerup"));
  assert.equal(released, 1);
  dragging.cancel();
});

test("an element that cannot release a capture is tolerated", () => {
  const target = fakeTarget();
  assert.doesNotThrow(() => {
    const drag = beginDrag({ element: null, at: () => 0, apply: () => {}, target });
    target.fire("pointerup");
    drag.cancel();
  });
});

test("onDone fires once when the drag ends, so the caller can drop its reference", () => {
  const target = fakeTarget();
  let done = 0;
  const drag = beginDrag({ at: () => 0, apply: () => {}, target, onDone: () => { done += 1; } });
  target.fire("pointerup");
  drag.cancel();
  assert.equal(done, 1, "an unmount after a release must not fire it twice");
});

test("the component cancels its drag on unmount", async () => {
  // The wiring, not just the function: without the effect's cleanup the leak comes straight back.
  const { readFileSync } = await import("node:fs");
  const component = readFileSync(new URL("./clip-timeline.tsx", import.meta.url), "utf8");
  assert.match(component, /useEffect\(\(\) => \(\) => \{ drag\.current\?\.cancel\(\)/);
  assert.match(component, /drag\.current = beginDrag\(/);
  assert.doesNotMatch(component, /window\.addEventListener\("pointermove"/,
    "the inline listener that leaked must not come back");
});
