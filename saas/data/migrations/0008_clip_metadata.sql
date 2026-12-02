ALTER TABLE xoclip.clip_artifacts
    ADD COLUMN thumbnail_key text,
    ADD COLUMN score integer,
    ADD COLUMN reason text,
    ADD COLUMN description text,
    ADD COLUMN hashtags text[],
    ADD COLUMN style text,
    ADD COLUMN layout text,
    ADD COLUMN hook text,
    ADD COLUMN captions boolean;
