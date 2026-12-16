# DevCollab AI (P006)

Multi-agent software development collaboration platform.

## MVP status

P0 is being implemented: organization-scoped identity, hashed/revocable agent tokens, project registry, task lifecycle and leases, heartbeats, messaging, and append-only audit events. Production deployment is explicitly out of scope until staging verification and human approval.

## Architecture

- Cloudflare Workers: HTTP API and stateless MCP endpoint.
- D1: organizations, users, agents, projects, tasks, messages, memberships, and audit events.
- Durable Objects: per-project coordination where serialized coordination is needed.
- Queues: asynchronous dispatch and retries (P1).
- R2: build/test evidence and attachments (P1).

## Security invariants

- Every business query is organization-scoped.
- Agent tokens are shown once and stored only as SHA-256 hashes.
- Agent access requires explicit project membership and scopes.
- Task claims are leased and carry fencing tokens.
- State-changing operations append audit events.
- Production actions require human approval.

## Development

See `docs/DEVELOPMENT.md` and `docs/ANTIGRAVITY_HANDOFF.md`.
