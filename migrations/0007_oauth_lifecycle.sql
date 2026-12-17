-- OAuth 2.1 authorization-code + PKCE support for ChatGPT MCP clients.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS oauth_access_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  resource TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'devcollab',
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_oauth_codes_expiry ON oauth_authorization_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_agent ON oauth_access_tokens(agent_id, expires_at);


-- OAuth refresh-token rotation and replay detection.
CREATE TABLE oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  resource TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'devcollab',
  expires_at TEXT NOT NULL,
  used_at TEXT,
  revoked_at TEXT,
  replaced_by_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_oauth_refresh_family ON oauth_refresh_tokens(family_id, revoked_at);
CREATE INDEX idx_oauth_refresh_agent ON oauth_refresh_tokens(agent_id, expires_at);
CREATE INDEX idx_oauth_access_client_agent ON oauth_access_tokens(client_id, agent_id, expires_at);

ALTER TABLE oauth_access_tokens ADD COLUMN family_id TEXT;
CREATE INDEX idx_oauth_access_family ON oauth_access_tokens(family_id, revoked_at);

ALTER TABLE oauth_authorization_codes ADD COLUMN scope TEXT NOT NULL DEFAULT 'devcollab';
