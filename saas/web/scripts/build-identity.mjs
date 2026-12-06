/**
 * Read and compare the two halves of a build identity.
 *
 * Goals.md G0.1 added `X-XOclip-Build` on API responses and `NEXT_PUBLIC_XOCLIP_BUILD` in the export. G0.4's live
 * gate asks for build identity in the collected evidence, and the route baseline recorded timings without it — so
 * a report could describe a build nobody could name.
 *
 * The rule is the same one the API keeps: `unknown` is a gap, never an agreement. A comparison involving an
 * unknown side returns `null` rather than `true`, because claiming two builds match when one is unreadable is a
 * false statement of fact.
 */

const UNKNOWN = "unknown";

/** Case-insensitive header read, because proxies and servers do not agree on casing. */
function header(headers, name) {
  if (!headers) return undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/** What the API said about itself on a response. */
export function buildFromHeaders(headers) {
  const api = header(headers, "x-xoclip-build") ?? UNKNOWN;
  const region = header(headers, "x-xoclip-region");
  return region ? { api, region } : { api };
}

/**
 * Do the frontend export and the API that answered it describe the same build?
 *
 * `agree` is `true`, `false`, or `null` when it cannot be decided. The notes explain which it is.
 */
export function compareBuilds({ frontend, api }) {
  const left = (frontend ?? "").trim() || UNKNOWN;
  const right = (api ?? "").trim() || UNKNOWN;
  const notes = [];

  if (left === UNKNOWN && right === UNKNOWN) {
    notes.push("neither side reported a build, so the run cannot be attributed to a deployment");
    return { frontend: left, api: right, agree: null, notes };
  }
  if (left === UNKNOWN) {
    notes.push("the frontend export reported no build; it cannot be compared with the API");
    return { frontend: left, api: right, agree: null, notes };
  }
  if (right === UNKNOWN) {
    notes.push("the API reported no build; it cannot be compared with the export");
    return { frontend: left, api: right, agree: null, notes };
  }
  if (left !== right) {
    notes.push(`the frontend (${left}) and API (${right}) builds differ: the export is not the one this API served`);
    return { frontend: left, api: right, agree: false, notes };
  }
  return { frontend: left, api: right, agree: true, notes };
}
