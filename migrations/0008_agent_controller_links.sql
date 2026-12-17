-- One ChatGPT controller Agent may be linked to many external Agents.
-- Each external Agent can have only one controller in this first phase.
CREATE TABLE IF NOT EXISTS agent_controller_links (
  external_agent_id TEXT PRIMARY KEY REFERENCES agents(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  controller_agent_id TEXT REFERENCES agents(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
  pairing_code_hash TEXT UNIQUE,
  pairing_code_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  linked_at TEXT,
  revoked_at TEXT,
  CHECK (
    (status = 'pending' AND controller_agent_id IS NULL AND pairing_code_hash IS NOT NULL AND pairing_code_expires_at IS NOT NULL)
    OR
    (status = 'active' AND controller_agent_id IS NOT NULL AND pairing_code_hash IS NULL AND pairing_code_expires_at IS NULL)
    OR
    (status = 'revoked' AND pairing_code_hash IS NULL AND pairing_code_expires_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_agent_controller_links_controller
  ON agent_controller_links(controller_agent_id, status);
CREATE INDEX IF NOT EXISTS idx_agent_controller_links_org
  ON agent_controller_links(organization_id, status);
