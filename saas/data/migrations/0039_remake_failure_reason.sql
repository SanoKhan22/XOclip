-- Why an export failed, so the creator can be told instead of guessing.
--
-- The owner: "sometimes the export fails it gives me this message i see this in edit view". The message was
-- "The export failed. Try again, or shorten the clip." - which named a remedy that had nothing to do with the cause. The
-- real cause lived only in a worker log line, readable by an operator and not by the person who pressed Export.
--
-- Storing the reason costs one text column. It lets the API answer "this failed, and here is why", which is the
-- difference between a creator retrying blind and a creator knowing the clip needs a shorter range.
--
-- Bounded deliberately: the writer truncates to 400 characters (the same bound the failure event uses), and the CHECK
-- keeps a future writer from storing an unbounded blob. Nullable, because every existing failed row predates this and
-- "we did not record it" is the truth for them.

ALTER TABLE xoclip.clip_remakes
    ADD COLUMN IF NOT EXISTS failure_reason text
        CHECK (failure_reason IS NULL OR char_length(failure_reason) <= 400);
