-- Per-ChatGPT-conversation capability sessions, distinct from executor agent_sessions.
-- OAuth identifies the Controller Agent/grant; the capability identifies one conversation.
CREATE TABLE IF NOT EXISTS controller_sessions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  controller_agent_id TEXT NOT NULL REFERENCES agents(id),
  oauth_client_id TEXT NOT NULL REFERENCES oauth_clients(client_id),
  oauth_family_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','closed','revoked')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT,
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_controller_sessions_owner
  ON controller_sessions(organization_id, controller_agent_id, status);
CREATE INDEX IF NOT EXISTS idx_controller_sessions_family
  ON controller_sessions(oauth_family_id, status);

ALTER TABLE tasks ADD COLUMN origin_controller_session_id TEXT REFERENCES controller_sessions(id);
ALTER TABLE tasks ADD COLUMN workstream_id TEXT;

ALTER TABLE messages ADD COLUMN sender_controller_session_id TEXT REFERENCES controller_sessions(id);
ALTER TABLE messages ADD COLUMN recipient_controller_session_id TEXT REFERENCES controller_sessions(id);

CREATE INDEX IF NOT EXISTS idx_tasks_controller_origin
  ON tasks(origin_controller_session_id, project_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_messages_controller_recipient
  ON messages(recipient_controller_session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_controller_sender
  ON messages(sender_controller_session_id, created_at);
