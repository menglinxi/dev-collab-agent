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
