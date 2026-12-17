-- Generic one-time Agent enrollment invites for all MCP clients.
-- Stores only SHA-256 hashes of high-entropy single-use invite codes.
CREATE TABLE IF NOT EXISTS agent_enrollment_invites (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  project_id TEXT REFERENCES projects(id),
  project_role TEXT NOT NULL DEFAULT 'contributor' CHECK(project_role IN ('contributor','reviewer','reader','maintainer')),
  created_by_agent_id TEXT NOT NULL REFERENCES agents(id),
  invite_hash TEXT NOT NULL UNIQUE,
  default_agent_name TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  redeemed_at TEXT,
  redeemed_agent_id TEXT REFERENCES agents(id),
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_enrollment_invites_org
  ON agent_enrollment_invites(organization_id, created_at);
