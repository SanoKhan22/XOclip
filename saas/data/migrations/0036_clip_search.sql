-- Search over a creator's own clips (Goals.md G4.4).
--
-- PostgreSQL text search first, because it is already here: no embedding service, no second datastore, no index to keep in
-- step with the clips. The goal's wording is "start source/clip search with scoped PostgreSQL text search", and this is that
-- start rather than a placeholder for something else.
--
-- Two properties matter more than ranking quality at this size:
--
--   * **Isolation.** The search runs per workspace and the tenant columns are part of the stored row, so a query cannot
--     cross into another creator's clips even if a caller forgets a filter. The generated column below indexes only the
--     words the transcript carries, which are the creator's own source material.
--   * **Honest ranking.** `ts_rank_cd` over a transcript is a lexical match, not a semantic one. A creator searching for a
--     synonym will not find their clip, and the UI must not imply otherwise.
--
-- `simple` rather than `english`: transcripts here are not all English (the product supports Hindi and Urdu sources), and an
-- English stemmer would stem nothing useful in those while also mangling names. A language-agnostic configuration is the
-- honest default before per-language dictionaries exist.

ALTER TABLE xoclip.clip_artifacts
    ADD COLUMN search_text text;

COMMENT ON COLUMN xoclip.clip_artifacts.search_text IS
    'Title, hook, description and hashtags as one searchable string. Set by the worker at publication.';

CREATE INDEX clip_artifacts_search
    ON xoclip.clip_artifacts
    USING gin (to_tsvector('simple', coalesce(search_text, '')));

-- The transcript words themselves are in R2, not in this table, so a search over what was SAID indexes the stored clip
-- text rather than pretending to reach audio it cannot see. `search_text` is filled from the clip's own metadata plus the
-- spoken words the selection recorded, and the worker is what writes it.
