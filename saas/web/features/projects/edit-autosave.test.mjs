/**
 * G2.4.6: autosave, now that the explicit path is proven.
 *
 * Autosave is not "save on every keystroke". It is "save once the creator has stopped typing", which is the only version
 * that is both useful and affordable: a per-keystroke save would be one request per character and would turn two tabs
 * from an occasional conflict into a constant one.
 *
 * The rules that matter, all of which are wrong in the obvious implementation:
 *
 * - the debounce RESTARTS on each change, so a burst of typing is one save;
 * - a save in flight is never doubled — a second request while one is open is how two revisions get created for one edit;
 * - autosave must never fire while a conflict is unresolved, or it would overwrite the other tab's work silently;
 * - an autosave that fails must not keep retrying in a loop, or a dropped connection becomes a request storm.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Autosaver, AUTOSAVE_DELAY_MS } from "./edit-autosave.ts";

function clock() {
  let now = 0;
  const timers = [];
  return {
    setTimeout: (fn, ms) => { const id = { fn, at: now + ms, cancelled: false }; timers.push(id); return id; },
    clearTimeout: (id) => { if (id) id.cancelled = true; },
    advance: (ms) => {
      now += ms;
      for (const timer of timers) {
        if (!timer.cancelled && timer.at <= now) { timer.cancelled = true; timer.fn(); }
      }
    },
    pending: () => timers.filter((t) => !t.cancelled).length,
    now: () => now,
  };
}

test("the delay is long enough to be a pause, not a keystroke", () => {
  assert.ok(AUTOSAVE_DELAY_MS >= 500, "a shorter delay turns typing into a request per word");
});

test("a burst of changes produces exactly one save", () => {
  const c = clock();
  let saves = 0;
  const saver = new Autosaver({ delay: 1000, timers: c, save: async () => { saves += 1; } });
  for (let i = 0; i < 10; i += 1) { saver.touch(); c.advance(100); }
  c.advance(1500);
  assert.equal(saves, 1, "the debounce must restart on each change");
});

test("a pause produces a save", () => {
  const c = clock();
  let saves = 0;
  const saver = new Autosaver({ delay: 1000, timers: c, save: async () => { saves += 1; } });
  saver.touch();
  c.advance(1200);
  assert.equal(saves, 1);
});

test("a change during an in-flight save does not start a second one", () => {
  // Two concurrent saves for one edit is how a clip gets two revisions at the same base.
  const c = clock();
  let saves = 0;
  let release;
  const saver = new Autosaver({ delay: 1000, timers: c, save: () => { saves += 1; return new Promise((r) => { release = r; }); } });
  saver.touch();
  c.advance(1200);
  saver.touch();
  c.advance(1200);
  assert.equal(saves, 1);
  release?.();
});

test("a change made during a save is saved after it finishes, not dropped", async () => {
  // Otherwise the last edit before a pause is silently lost, which is worse than not autosaving at all.
  const c = clock();
  let saves = 0;
  let release;
  const saver = new Autosaver({ delay: 1000, timers: c, save: () => { saves += 1; return new Promise((r) => { release = r; }); } });
  saver.touch();
  c.advance(1200);
  saver.touch();
  release?.();
  // Let the awaited save settle before advancing: the continuation runs on a microtask, and a fake clock advances
  // synchronously, so without this the rearm has not happened yet.
  await Promise.resolve();
  await Promise.resolve();
  c.advance(1200);
  assert.equal(saves, 2);
});

test("autosave is suspended during a conflict", () => {
  const c = clock();
  let saves = 0;
  const saver = new Autosaver({ delay: 1000, timers: c, save: async () => { saves += 1; } });
  saver.suspend();
  saver.touch();
  c.advance(2000);
  assert.equal(saves, 0, "autosaving through a conflict would overwrite the other tab");
});

test("resuming after a conflict allows saving again", () => {
  const c = clock();
  let saves = 0;
  const saver = new Autosaver({ delay: 1000, timers: c, save: async () => { saves += 1; } });
  saver.suspend();
  saver.touch();
  c.advance(2000);
  saver.resume();
  saver.touch();
  c.advance(2000);
  assert.equal(saves, 1);
});

test("a failed save stops autosaving rather than looping", () => {
  // A dropped connection must not become a request storm.
  const c = clock();
  let saves = 0;
  const saver = new Autosaver({ delay: 1000, timers: c, save: async () => { saves += 1; throw new Error("offline"); } });
  saver.touch();
  c.advance(1200);
  saver.touch();
  c.advance(1200);
  assert.equal(saves, 1, "one failure suspends autosave until the creator acts");
});

test("cancelling drops a pending save", () => {
  const c = clock();
  let saves = 0;
  const saver = new Autosaver({ delay: 1000, timers: c, save: async () => { saves += 1; } });
  saver.touch();
  saver.cancel();
  c.advance(2000);
  assert.equal(saves, 0);
});
