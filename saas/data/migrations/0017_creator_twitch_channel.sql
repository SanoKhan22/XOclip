ALTER TABLE xoclip.creators
    ADD COLUMN twitch_channel jsonb CHECK (jsonb_typeof(twitch_channel) = 'object');
