-- Short-lived, single-use invitations for creating standard Agent identities.
-- The invitation is project-scoped and can only provision contributor access.
CREATE TABLE IF NOT EXISTS agent_enrollment_invites (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  created_by_agent_id TEXT NOT NULL REFERENCES agents(id),
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'contributor' CHECK(role = 'contributor'),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  redeemed_agent_id TEXT UNIQUE REFERENCES agents(id) DEFERRABLE INITIALLY DEFERRED,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (
    (consumed_at IS NULL AND redeemed_agent_id IS NULL)
    OR
    (consumed_at IS NOT NULL AND redeemed_agent_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_agent_enrollment_invites_project
  ON agent_enrollment_invites(organization_id, project_id, created_at);

CREATE INDEX IF NOT EXISTS idx_agent_enrollment_invites_expiry
  ON agent_enrollment_invites(expires_at, consumed_at, revoked_at);
