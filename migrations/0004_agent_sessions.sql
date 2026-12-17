-- Persistent per-conversation Agent sessions and task fencing.
PRAGMA foreign_keys = ON;

CREATE TABLE agent_sessions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','closed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at TEXT,
  UNIQUE(id, project_id, agent_id)
);
CREATE INDEX agent_sessions_owner_idx ON agent_sessions(organization_id, project_id, agent_id, status, last_seen_at);

ALTER TABLE tasks ADD COLUMN claimed_session_id TEXT REFERENCES agent_sessions(id);
CREATE INDEX tasks_session_claim_idx ON tasks(organization_id, claimed_by_agent_id, claimed_session_id, status);

ALTER TABLE messages ADD COLUMN sender_session_id TEXT REFERENCES agent_sessions(id);
ALTER TABLE messages ADD COLUMN recipient_session_id TEXT REFERENCES agent_sessions(id);
CREATE INDEX messages_session_idx ON messages(organization_id, project_id, sender_session_id, recipient_session_id, created_at);
