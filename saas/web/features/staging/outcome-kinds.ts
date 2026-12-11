/**
 * The outcome kinds the API records (Goals.md G4.5, migration 0037).
 *
 * Kept in its own tiny module rather than inside `staging-client.ts` so a test can import it without pulling in the fetch
 * layer, and so there is exactly ONE list on the client. It has gone stale twice: the server refused `opened`, `exported`
 * and `published` while the table accepted them, and this union could not send four of the five.
 */
export const OUTCOME_KINDS = ["impression", "opened", "download_requested", "exported", "published"] as const;
export type OutcomeKind = (typeof OUTCOME_KINDS)[number];
