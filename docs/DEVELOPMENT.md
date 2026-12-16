# Development guide

## Prerequisites

- Node.js 20+
- npm
- Cloudflare account for staging only
- A D1 database created specifically for staging

## Local setup

1. `npm install`
2. Create a local secret: `npx wrangler secret put BOOTSTRAP_ADMIN_TOKEN` (for remote staging only; use a local .dev.vars file for local development and never commit it).
3. Replace the staging D1 placeholder in `wrangler.jsonc` only after creating the staging database.
4. Apply local migrations: `npx wrangler d1 migrations apply dev-collab-agent-staging --local`
5. Start: `npm run dev`

## API bootstrap

Set the bootstrap bearer token, then:

- `POST /v1/organizations` with `{"name":"Example","slug":"example"}`
- `POST /v1/agents` with `{"organization_id":"...","name":"ChatGPT"}`

The agent token is returned once. Store it in a secret manager. Do not paste it into source control or logs.

All other API requests use `Authorization: Bearer <agent-token>`.

## API routes in P0

- `GET /health`
- `POST /v1/organizations` (bootstrap credential)
- `POST /v1/agents` (bootstrap credential)
- `GET /v1/agents`
- `POST /v1/projects`, `GET /v1/projects`, `GET /v1/projects/:id`
- `POST /v1/projects/:id/tasks`, `GET /v1/tasks?project_id=...`
- `POST /v1/tasks/claim`
- `POST /v1/tasks/:id/status`
- `POST /v1/heartbeat`
- `POST /v1/messages`, `GET /v1/messages?project_id=...`

## Safety

The worker is not production-ready. Add rate limiting, bootstrap credential rotation, comprehensive tests, stronger role/scope authorization, and MCP OAuth before public exposure. Never deploy to Production without explicit approval.

## P0-2 identity, membership, and delivery lifecycle

Apply migration 0002 after 0001. New endpoints:

- Bootstrap only: `POST /v1/agents/:id/revoke` immediately invalidates an agent token.
- Bootstrap only: `POST /v1/agents/:id/rotate-token` replaces a token and returns the new secret once. Revoked agents cannot be rotated back into service.
- Project owner/maintainer: `POST /v1/projects/:id/agents` with `agent_id` and optional role; `DELETE /v1/projects/:id/agents/:agentId`.
- Current claim holder: `POST /v1/tasks/:id/lease` with `claim_id` and optional `lease_seconds` (30–900).
- Current claim holder: `POST /v1/tasks/:id/report` with `claim_id`, full Git commit `result_sha`, optional GitHub `commit_url`, `test_summary`, and up to 20 evidence strings.
- A task cannot transition to `DONE` until a report has persisted both a result SHA and commit URL.

Message delivery validates that recipients are active members of the same project and that any attached task belongs to that project. The current unit tests cover lease bounds, commit SHA validation, and project-management role checks. They do not replace D1-backed API integration and concurrency tests.


## MCP endpoint (P1)

The authenticated MCP Streamable HTTP endpoint is served at /mcp. It accepts a dedicated Agent bearer token and exposes the project/task/message tools documented in docs/MCP.md. MCP tool calls delegate to the existing REST handler so the REST authorization and audit checks remain authoritative.

Install dependencies with npm install, then run npm run typecheck and npm test. The MCP handler requires the nodejs_compat compatibility flag. For Staging, configure only the dedicated Staging D1 database ID and BOOTSTRAP_ADMIN_TOKEN secret. Do not use Production credentials or resources.
