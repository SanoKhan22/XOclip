/**
 * DG3.3b — blocks in one lane must not be drawn on top of each other.
 *
 * `Block` had `left` and `width` and nothing else, and `.clip-timeline-lane-body` was a fixed 18px tall. So two caption
 * blocks whose words overlapped - which is every fast speaker, and every corrected caption whose replacement is longer
 * than the word it replaces - were painted in the same strip with the later one simply covering the earlier.
 *
 * The lane has to grow rather than overflow: a lane that gets taller without limit pushes the editor off the screen,
 * which is the D8 complaint this round is otherwise about.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateRows, MAX_ROWS } from "./timeline-tracks.ts";

const block = (left, width, id = `${left}-${width}`) => ({ id, label: id, left, width, hidden: false });

test("blocks that do not touch all sit in the first row", () => {
  const rows = allocateRows([block(0.0, 0.1), block(0.2, 0.1), block(0.4, 0.1)]);
  assert.deepEqual(rows.map((b) => b.row), [0, 0, 0]);
});

test("a block that starts exactly where the last one ended reuses the row", () => {
  // Touching blocks read as one continuous run, so putting the second on a new row would draw a seam that is not there.
  const rows = allocateRows([block(0.0, 0.5), block(0.5, 0.5)]);
  assert.deepEqual(rows.map((b) => b.row), [0, 0]);
});

test("two overlapping blocks get two rows", () => {
  const rows = allocateRows([block(0.0, 0.6), block(0.4, 0.5)]);
  assert.deepEqual(rows.map((b) => b.row), [0, 1]);
});

test("three mutually overlapping blocks get three rows", () => {
  const rows = allocateRows([block(0.0, 0.9), block(0.1, 0.9), block(0.2, 0.9)]);
  assert.deepEqual(rows.map((b) => b.row), [0, 1, 2]);
});

test("a later block takes the lowest free row rather than always the next one", () => {
  // 0-0.5 on row 0, 0.1-0.6 on row 1, then 0.6-0.7 fits back on row 0 because 0.5 is past.
  const rows = allocateRows([block(0.0, 0.5), block(0.1, 0.5), block(0.6, 0.1)]);
  assert.deepEqual(rows.map((b) => b.row), [0, 1, 0]);
});

test("a stack deeper than the cap is clamped, not expanded without limit", () => {
  // Five blocks all covering the same instant. The lane must stay MAX_ROWS tall; the surplus block shares the last row
  // and is visibly crowded rather than pushing the editor down the page.
  const deep = [block(0.0, 0.9), block(0.1, 0.9), block(0.2, 0.9), block(0.3, 0.9), block(0.4, 0.9)];
  const rows = allocateRows(deep);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((b) => b.row >= 0 && b.row < MAX_ROWS));
  assert.deepEqual(rows.map((b) => b.row), [0, 1, 2, MAX_ROWS - 1, MAX_ROWS - 1]);
});

test("input order is preserved, because blocks are rendered in lane order", () => {
  const rows = allocateRows([block(0.4, 0.2, "c"), block(0.0, 0.2, "a"), block(0.2, 0.2, "b")]);
  assert.deepEqual(rows.map((b) => b.id), ["c", "a", "b"]);
});

test("nothing in, nothing out", () => {
  assert.deepEqual(allocateRows([]), []);
});

test("the row count is reported so the lane can size itself", () => {
  // The lane needs to know how tall to be; deriving it separately from the blocks would be a second place to get it wrong.
  assert.equal(allocateRows([block(0.0, 0.2)]).length, 1);
  const two = allocateRows([block(0.0, 0.6), block(0.4, 0.5)]);
  assert.equal(Math.max(...two.map((b) => b.row)) + 1, 2);
});
