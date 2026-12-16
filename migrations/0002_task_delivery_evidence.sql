ALTER TABLE tasks ADD COLUMN commit_url TEXT;
ALTER TABLE tasks ADD COLUMN test_summary TEXT;
ALTER TABLE tasks ADD COLUMN evidence_json TEXT NOT NULL DEFAULT '[]';

CREATE INDEX tasks_lease_expiry_idx ON tasks(status, lease_expires_at);
