CREATE TABLE IF NOT EXISTS agent_keepalive (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  reported_json TEXT NOT NULL,
  reported_at INTEGER NOT NULL,
  desired_json TEXT,
  desired_revision TEXT,
  issued_at INTEGER
);
