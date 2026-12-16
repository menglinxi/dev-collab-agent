ALTER TABLE tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0 CHECK(retry_count >= 0);
ALTER TABLE tasks ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 4 CHECK(max_attempts BETWEEN 1 AND 10);
ALTER TABLE tasks ADD COLUMN next_attempt_at TEXT;

CREATE INDEX tasks_retry_ready_idx ON tasks(status, next_attempt_at, retry_count);
ALTER TABLE tasks ADD COLUMN last_error TEXT;
