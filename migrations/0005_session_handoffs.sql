-- Durable handoff packets for automatic context rollover.
CREATE TABLE session_handoffs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  from_session_id TEXT NOT NULL REFERENCES agent_sessions(id),
  to_session_id TEXT NOT NULL REFERENCES agent_sessions(id),
  task_id TEXT REFERENCES tasks(id),
  reason TEXT NOT NULL DEFAULT 'context_threshold',
  context_used_tokens INTEGER,
  context_window_tokens INTEGER,
  packet_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','consumed','failed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  consumed_at TEXT,
  UNIQUE(from_session_id),
  UNIQUE(to_session_id)
);
CREATE INDEX session_handoffs_agent_idx ON session_handoffs(organization_id, project_id, agent_id, status, created_at);
