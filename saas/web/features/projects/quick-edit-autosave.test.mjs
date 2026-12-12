/**
 * The quick dialog's debounced save must read LIVE state, not the render it was born on.
 *
 * Found live, not by reading. The first version created the `Autosaver` once and passed it a `save` closure from that
 * render - on which `head` was undefined and `loading` was true. The guard `if (!head || ... || loading) return` was
 * therefore true forever: selecting a style changed the control, repainted the preview, showed no error, and saved
 * NOTHING. Every test passed, typecheck was clean, and the only way to see it was to change a dropdown in a browser and
 * watch the revision table stay still.
 *
 * This is a wiring property, so it is pinned structurally against the component source, the same way the existing
 * `editor-wiring` tests pin props that TypeScript cannot catch being unused.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const quick = readFileSync(new URL("./quick-layout.tsx", import.meta.url), "utf8");

/** The body of the debounced save callback, with comments stripped: this pins BEHAVIOUR, not prose. */
function saveBody() {
  const at = quick.indexOf("async function save()");
  assert.ok(at > -1, "the save callback must exist");
  const raw = quick.slice(at, quick.indexOf("\n  }", at));
  return raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("the Autosaver is created once, not on every render", () => {
  // An effect with no dependency array runs after every render, and its cleanup cancels the pending save each time - the
  // debounce would never fire. The cleanup that matters is on unmount.
  const at = quick.indexOf("new Autosaver(");
  assert.ok(at > -1, "the dialog must use the shared Autosaver");
  const effect = quick.slice(quick.lastIndexOf("useEffect(", at), at + 900);
  assert.match(effect, /\}, \[\]\)/, "the saver's effect must run once");
});

test("the save reads its inputs from the ref, never from the closure", () => {
  // THE BUG. A closure guard on `head`/`loading` is permanently true, because the closure is from the first render.
  const body = saveBody();
  assert.doesNotMatch(body, /if \(!head/, "a closure guard on `head` is permanently true in the once-created saver");
  assert.doesNotMatch(body, /loading/, "a closure guard on `loading` is permanently true in the once-created saver");
  assert.match(body, /latest\.current/, "live state must come from the ref");
  assert.match(body, /target\.ready/, "readiness must be a live value too, not a first-render one");
});

test("the save uses the ref's path and token, not the closure's", () => {
  // `path`/`token` are props and stable today, but using the closure's copies is the same trap that hid the `head` bug.
  const body = saveBody();
  assert.match(body, /putRevision\(target\.path/, "the request must use the live path");
});

test("the setting name is captured before the selection is cleared", () => {
  // After a successful save the selection matches the stored value, so asking "what changed" afterwards answers
  // "nothing" - which is how the confirmation became the ungrammatical, uninformative "Change saved."
  const body = saveBody();
  const capture = body.indexOf("target.moved");
  const clear = body.indexOf("setSelection(undefined)");
  assert.ok(capture > -1, "the moved setting must be captured");
  assert.ok(clear === -1 || capture < clear, "capture must happen before the selections are cleared");
  assert.match(body, /describeOutcome\("saved", undefined, moved\)/);
});

test("the preview draws the draft, not the saved revision", () => {
  // The owner's whole request: the preview must follow the control immediately.
  assert.match(quick, /document=\{previewDocument \?\? head\.document\}/, "the player must be given the draft");
  assert.match(quick, /draftDocument\(head\.document, current\)/, "the draft is built by the shared expression");
});

test("there is no Apply button left to press", () => {
  assert.doesNotMatch(quick, /Applying/, "the Apply affordance is what the owner asked to remove");
  assert.doesNotMatch(quick, />Apply</, "the Apply button must be gone");
});

test("a failure suspends the saver and offers a way back", () => {
  // The owner's chosen policy: show the error, keep the selection, do not retry behind their back.
  assert.match(quick, /\.suspend\(\)/, "a failure must stop automatic retries");
  assert.match(quick, /\.resume\(\)/, "acting on the message must resume the save");
  assert.match(quick, /feedback\?\.actionable/, "only a message with a remedy may offer a button");
});

test("closing the dialog flushes a pending change rather than dropping it", () => {
  // Found live, and my first attempt got it wrong. Closing removes `?clip=` from the URL, which UNMOUNTS this component -
  // so the flush cannot live in a `[active]` effect, which never runs on the close path. It has to be the unmount
  // cleanup. The first version cancelled the pending save there, so the one change the creator was watching in the
  // preview was exactly the change guaranteed to be lost.
  assert.match(quick, /latest\.current\.dirty && latest\.current\.ready\) void save\(\)/,
    "the unmount path must fire the pending save");
  assert.doesNotMatch(quick, /if \(active\) return;\n\s*saver\.current\?\.cancel\(\)/,
    "a [active] flush never runs when the dialog unmounts");
});
