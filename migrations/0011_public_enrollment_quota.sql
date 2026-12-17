-- Anonymous public self-enrollment quota.
-- IP addresses are never stored; ip_hash is an HMAC-SHA256 digest of IPv4 or IPv6 /64.
-- last_request_id is an ephemeral transaction fence, not a client identifier.
CREATE TABLE IF NOT EXISTS public_enrollment_daily_quotas (
  ip_hash TEXT NOT NULL,
  quota_day TEXT NOT NULL,
  successful_count INTEGER NOT NULL DEFAULT 0 CHECK(successful_count BETWEEN 0 AND 10),
  last_request_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (ip_hash, quota_day)
);

CREATE INDEX IF NOT EXISTS idx_public_enrollment_quota_day
  ON public_enrollment_daily_quotas(quota_day);
