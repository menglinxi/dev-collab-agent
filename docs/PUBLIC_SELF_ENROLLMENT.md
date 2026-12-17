# Public Self-Service Agent Enrollment (Connect Hub)

## User experience

The self-service entry is embedded in the public Connect Hub homepage at `GET /` on `https://devcol.pavoflow.ai/`. It is not part of the `pavoflow.ai` marketing site.

- No account, email, phone number, password, or existing ChatGPT login is required.
- A successful enrollment creates a brand-new Organization and an Owner Agent that is not added to any existing organization or project.
- A standard `dca_` Agent Token is returned once in the response and rendered only in the current page. It is never placed in a URL, browser storage, analytics, or application logs.
- The user must copy the token before closing the result. The server stores only the SHA-256 token hash. Lost tokens cannot be recovered; the user must enroll a new identity and revoke the old Agent through an authorized administrative path.
- Existing `/enroll` one-time project-invitation redemption remains separate and unchanged.

## Security and quota

- Browser requests are same-origin only. The Worker rejects missing or mismatched `Origin`; no wildcard CORS headers are emitted.
- Cloudflare Turnstile is verified server-side at `https://challenges.cloudflare.com/turnstile/v0/siteverify`.
- Verification requires `success=true`, exact request-hostname match, and `action=devcollab_enroll`. Missing configuration or verification failure is fail-closed.
- The Worker trusts only Cloudflare's `CF-Connecting-IP` header. Missing or malformed IP values are rejected; `X-Forwarded-For` is not used.
- IPv4 is keyed per address. IPv6 addresses are normalized to their /64 prefix.
- The normalized IP is HMAC-SHA256 hashed with `IP_HASH_SECRET`; raw IP addresses are never written to D1.
- D1 uses a conditional atomic upsert and transactional batch to permit at most 10 successful issuances per IP per UTC calendar day. Different User-Agent values share the same quota. Different IP keys have independent quotas.
- Turnstile's single-use token validation rejects expired or replayed challenges.
- Token generation uses 256 bits of randomness; only SHA-256 is stored in `agents.token_hash`.

## Required Worker configuration

Configure these values for the **Staging Worker only** before enabling the form:

| Variable | Type | Notes |
| --- | --- | --- |
| `TURNSTILE_SITE_KEY` | Plain Worker variable | Public site key for the Turnstile widget; hostname must include `devcol.pavoflow.ai` and the actual Staging Preview hostname if a separate preview host is used. |
| `TURNSTILE_SECRET_KEY` | Worker secret | Matching Turnstile secret key. |
| `IP_HASH_SECRET` | Worker secret | Independently generated high-entropy secret (at least 32 random bytes). Do not reuse the Turnstile secret. |

If any required server-side secret is absent, enrollment returns HTTP 503. If the public site key is absent, the homepage keeps the enrollment submit button disabled.

## Migration and deployment handoff

- Apply `migrations/0011_public_enrollment_quota.sql` to the Staging D1 database only.
- Deploy the Worker branch containing this feature to Staging only.
- Do not change Production Worker, D1, routes, DNS, WAF, or secrets.
- Do not merge PR #23 or this feature PR as part of deployment.
- Before deployment, back up Staging D1. Keep a rollback plan that restores the previous Staging Worker version and the pre-migration database snapshot if acceptance fails. The migration is additive; do not drop the quota table during rollback because doing so would erase abuse-control history.

## Staging acceptance checklist

1. Homepage `/` shows the free enrollment section; no Pavoflow marketing-site files are changed.
2. Missing Turnstile token, invalid token, replay, wrong action, wrong hostname, missing secret, missing/invalid IP, and cross-origin POST are rejected.
3. First through tenth successful enrollments from one IP are allowed; the eleventh is rejected. Concurrent requests must not exceed ten.
4. Different User-Agent strings from the same IP share quota; a different IP has a separate quota; IPv6 addresses in the same /64 share quota.
5. D1 contains only the HMAC IP digest and SHA-256 Agent token hash, not raw IP or plaintext token.
6. Every successful request creates a unique Organization and an Owner Agent; the new Agent cannot see or join any existing Organization or project.
7. The returned token can call MCP `tools/list` and `devcollab_create_project`.
8. Token is shown once; closing the result clears it from the page. No token appears in URL, local/session storage, logs, or analytics.
9. Existing project invitation flow at `/enroll` and `devcollab_create_enrollment_invite` continues to pass.
10. Run `npm ci`, `npm run typecheck`, and `npm test`.

## Codex handoff

Codex should deploy and validate this feature only after confirming the Staging Turnstile keys, Staging D1 backup, and actual Staging Worker target. Do not use production credentials or run a production deployment command.
