-- The revision an export was made from (Goals.md G3.3).
--
-- The handler has always required `If-Match-Revision` and refused a stale one, but it only used that number to decide
-- whether to accept the request. The worker then read the head revision at claim time, so between the creator pressing
-- Export and a worker picking the row up, a save in another tab could change what was rendered. The request was pinned;
-- the render was not.
--
-- Storing the number is what makes the pin real: the claim selects `edit_revision` and the worker renders that one, or
-- refuses if it has since been deleted.
--
-- NULL is allowed for rows created before this column existed. Those genuinely have no pinned revision and must keep the
-- old behaviour rather than fail, so the claim falls back to head for them and only for them.

ALTER TABLE xoclip.clip_remakes
    ADD COLUMN edit_revision integer CHECK (edit_revision >= 0);

COMMENT ON COLUMN xoclip.clip_remakes.edit_revision IS
    'The clip_edits revision this render was requested from. NULL for rows predating the column, which fall back to head.';
