-- NULL is an explicit, unconfirmed legacy migration. Never partially unify mixed channels.
ALTER TABLE ai_channels ADD COLUMN interval_sec INTEGER CHECK (interval_sec BETWEEN 60 AND 86400);
ALTER TABLE ai_channels ADD COLUMN enabled INTEGER CHECK (enabled IN (0, 1));
ALTER TABLE ai_channels ADD COLUMN is_public INTEGER CHECK (is_public IN (0, 1))
  CONSTRAINT ai_channels_monitoring_complete CHECK (
    (interval_sec IS NULL AND enabled IS NULL AND is_public IS NULL)
    OR (interval_sec IS NOT NULL AND enabled IS NOT NULL AND is_public IS NOT NULL)
  );

-- Empty channels get safe create defaults. Only unanimous legacy triples are automatic.
UPDATE ai_channels
SET interval_sec = COALESCE((SELECT MAX(m.interval_sec) FROM ai_models m WHERE m.channel_id = ai_channels.id), 300),
    enabled = COALESCE((SELECT MAX(m.enabled) FROM ai_models m WHERE m.channel_id = ai_channels.id), 1),
    is_public = COALESCE((SELECT MAX(m.is_public) FROM ai_models m WHERE m.channel_id = ai_channels.id), 0)
WHERE NOT EXISTS (SELECT 1 FROM ai_models m WHERE m.channel_id = ai_channels.id)
   OR (SELECT COUNT(DISTINCT m.interval_sec) FROM ai_models m WHERE m.channel_id = ai_channels.id) = 1
  AND (SELECT COUNT(DISTINCT m.enabled) FROM ai_models m WHERE m.channel_id = ai_channels.id) = 1
  AND (SELECT COUNT(DISTINCT m.is_public) FROM ai_models m WHERE m.channel_id = ai_channels.id) = 1;

-- ai_models' legacy columns intentionally remain for unconfirmed mixed channels only.
-- Never copy channel changes into them: after confirmation the channel is authoritative.
