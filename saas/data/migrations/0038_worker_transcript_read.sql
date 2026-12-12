-- The worker needs to READ the published transcript (DG3.2 / export correctness).
--
-- WHY. An exported clip must caption from the transcript the edit document was written against. The document refers to
-- words by the transcript's own ids (`captions.hidden = ["w58"]`), so captioning from a FRESH transcription invents new
-- ids, every hidden word matches nothing, and the hidden words come back in the file. That was the owner's report: edits
-- show in the editor and preview but the exported video is unchanged.
--
-- The fix puts the transcript row in the worker's claim query (`saas/data/remakes.py::claim`), and the worker then stages
-- the JSON out of R2. `recorded_transcripts` was never granted to `xoclip_stage_worker`, so the first export after that
-- change failed with `permission denied for table recorded_transcripts` - the same class of omission the comment in
-- `0031_clip_edits.sql` warns about, and it is caught here the same way.
--
-- SELECT only. The worker reads the row and the object key; publishing a transcript stays with the API.

GRANT SELECT ON xoclip.recorded_transcripts TO xoclip_stage_worker;
