-- SQLite cannot widen a CHECK in place. Copy all rows and restore all four indexes
-- in the same migration batch, including the partial indexes from 0065 and 0066.
CREATE TABLE agent_commands_new (
  id             TEXT PRIMARY KEY,
  agent_id       TEXT NOT NULL,
  action         TEXT NOT NULL CHECK (action IN ('upgrade', 'restart', 're_report', 'check_update', 'uninstall')),
  queued_at      INTEGER NOT NULL,
  state          TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'leased', 'completed', 'expired')),
  lease_token    TEXT,
  lease_until    INTEGER,
  attempts       INTEGER NOT NULL DEFAULT 0,
  ok             INTEGER,
  message        TEXT,
  completed_at   INTEGER,
  issued_by      TEXT
);

INSERT INTO agent_commands_new
  (rowid, id, agent_id, action, queued_at, state, lease_token, lease_until, attempts, ok, message, completed_at, issued_by)
SELECT rowid, id, agent_id, action, queued_at, state, lease_token, lease_until, attempts, ok, message, completed_at, issued_by
FROM agent_commands;

DROP TABLE agent_commands;
ALTER TABLE agent_commands_new RENAME TO agent_commands;

CREATE INDEX IF NOT EXISTS idx_agent_commands_poll
  ON agent_commands(agent_id, state, queued_at);
CREATE INDEX IF NOT EXISTS idx_agent_commands_recent
  ON agent_commands(agent_id, queued_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_commands_active ON agent_commands(agent_id, queued_at) WHERE state IN ('pending', 'leased');
CREATE INDEX IF NOT EXISTS idx_agent_commands_terminal ON agent_commands(queued_at) WHERE state IN ('completed', 'expired');
