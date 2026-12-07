/**
 * The hidden-tab rule needs TanStack to keep calling it.
 *
 * G1.5 specifies that a hidden tab slows to a quarter rate rather than stopping. `pollInterval` implemented that
 * correctly, but TanStack Query only fires the interval while the window is focused unless
 * `refetchIntervalInBackground` is set (queryObserver: `refetchIntervalInBackground || focusManager.isFocused()`).
 * It was not set, so `visible: false` was never reached and a background tab simply stopped updating.
 *
 * Measured before the fix: 0 polls in 22 s on a hidden tab. After: 3 polls at 10.2 s gaps.
 *
 * This test reads the source rather than the DOM, because the defect was a missing query option and there is no
 * runtime state to assert against in a unit test.
 */
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const source = readFileSync(new URL("./hosted-library.ts", import.meta.url), "utf8");

test("every poller keeps running in the background", () => {
  const pollers = source.match(/refetchInterval:/g) ?? [];
  const background = source.match(/refetchIntervalInBackground: true/g) ?? [];
  assert.ok(pollers.length > 0, "there should be at least one poller");
  assert.equal(background.length, pollers.length,
    `${pollers.length} poller(s) but ${background.length} with refetchIntervalInBackground - a poller without it stops when hidden`);
});

test("the visibility rule is still passed to the policy", () => {
  // The option and the rule have to exist together; either alone is a different bug.
  assert.match(source, /visible:\s*isVisible\(\)/);
});
