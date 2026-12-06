-- An upload a creator abandoned, as distinct from one that failed verification.
--
-- The API already reported an `expired` status from a computed timestamp, but the column never allowed it, so
-- there was no way to record an abandonment: a released upload had to be marked `rejected`, which reads as
-- "the file was bad" rather than "nobody finished sending it" (Goals.md G1.2).
ALTER TABLE xoclip.upload_sessions
    DROP CONSTRAINT upload_sessions_status_check;

ALTER TABLE xoclip.upload_sessions
    ADD CONSTRAINT upload_sessions_status_check
    CHECK (status IN ('pending', 'ready', 'rejected', 'expired'));
