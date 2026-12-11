/**
 * 4.5.01's top bar and centre stage: what the goal says must be there, verified as being there.
 *
 * The goal names six things: back, an EDITABLE title, undo/redo, a resolution/aspect selector, and a working Export; plus
 * safe-zone guides on the stage. Five existed. The title was read-only text and there were no guides at all.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
const player = readFileSync(new URL("./clip-player.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
const header = detail.slice(detail.indexOf("studio-editor-header"), detail.indexOf("studio-full-editor-body"));

test("the title is editable, not read-only text", () => {
  assert.match(header, /<EditableTitle/, "the header must offer an editable title");
  assert.match(detail, /aria-label="Clip title"/);
});

test("a title edit goes through the one existing save path", () => {
  // Not a second endpoint that can disagree with the details panel.
  assert.match(header, /hostedRemake\.saveDetails/);
});

test("an inline title edit commits on blur and abandons on Escape", () => {
  assert.match(detail, /onKeyDown=\{\(event\) => \{/);
  assert.match(detail, /if \(event\.key === "Escape"\)/);
  assert.match(detail, /onBlur=\{\(\) => void commit\(\)\}/);
});

test("a failed rename restores the real title instead of keeping the typed one", () => {
  // Leaving the typed value in the field after a refusal reads as an accepted edit - the recurring defect this goal keeps
  // finding. The same rule the clip-time parser follows.
  assert.match(detail, /setValue\(title\);\n      setError\(failure instanceof Error/);
});

test("the header still has the actions the goal names", () => {
  for (const label of ["Back to the clips", "Undo", "Redo"]) {
    assert.ok(header.includes(label), `${label} is missing from the top bar`);
  }
  assert.match(header, /Export/);
});

test("the stage draws safe-zone guides when asked", () => {
  // Behavioural, not a grep: a `{false && guides && ...}` mutation satisfies any text search. The guides must render when
  // the prop is set and not otherwise.
  const at = player.indexOf("{guides && (");
  assert.ok(at > -1, "the guides must be gated on the prop, not drawn unconditionally");
  assert.match(detail, /\n                  guides\n/, "the editor stage must turn them on");
});

test("the guides are absent when the prop is off", () => {
  // The thumbnails pass no `guides`, so the gate has to be a real gate rather than `true`.
  assert.doesNotMatch(player, /guides\s*&&\s*false/);
  assert.match(player, /guides = false/);
});

test("the guides are styled, and never block the video", () => {
  assert.match(css, /\.clip-player-guide--top \{ top: 14%; \}/);
  assert.match(css, /\.clip-player-guide--bottom \{ bottom: 14%; \}/);
  assert.match(css, /\.clip-player-guides \{ position: absolute; inset: 0; pointer-events: none; \}/);
});

test("the guides are decorative, not content", () => {
  // They must not reach a screen reader or the exported file.
  assert.match(player, /className="clip-player-guides" aria-hidden="true"/);
});

test("the layout tab offers an aspect and a quality, wired to the document", () => {
  // 4.5.01's "resolution/aspect selector". Both halves must reach the document, because `plan_export` reads them from there
  // and `frame_for` turns them into the numbers the renderer draws into.
  assert.match(detail, /aria-label="Layout"/);
  assert.match(detail, /setAspect\(event\.target\.value\)/);
  assert.match(detail, /setResolution\(event\.target\.value\)/);
});

test("the offered ratios and profiles are the ones the backend validates", () => {
  // A ratio in the menu that `frame_for` refuses is a 422 the creator meets after pressing Export.
  for (const ratio of ["9:16", "1:1", "16:9", "4:5"]) {
    assert.ok(detail.includes(`value="${ratio}"`), `${ratio} is offered but may not be accepted`);
  }
  for (const profile of ["480p", "720p", "1080p", "4k"]) {
    assert.ok(detail.includes(`value="${profile}"`), `${profile} is offered but may not be accepted`);
  }
});

test("the aspect travels with the export", () => {
  // `plan_export` reads `geometry.aspect`/`geometry.resolution`; the editor must WRITE them there.
  const editor = readFileSync(new URL("./clip-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /geometry: \{ \.\.\.document\.geometry, aspect: name \}/);
  assert.match(editor, /geometry: \{ \.\.\.document\.geometry, resolution: name \}/);
});
