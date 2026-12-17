# DevCollab MCP endpoint

The Worker exposes a stateless MCP Streamable HTTP endpoint at /mcp.

## Authentication

MCP requests must include the existing DevCollab Agent credential:

~~~http
Authorization: Bearer dca_<agent-token>
~~~

The Worker hashes and verifies the token against the Agents table before handing the request to the MCP handler. The credential is never included in MCP tool output. Every tool delegates to the existing REST request handler with the same Agent identity, so organization isolation, project membership, claim ownership, claim fencing, and audit behavior remain centralized in the REST layer.

Do not use the bootstrap administrator token as an MCP client credential. Issue a dedicated Agent token and grant that Agent only the required project memberships.

## Available tools

| Tool | Purpose |
| --- | --- |
| devcollab_list_projects | List accessible projects |
| devcollab_create_project | Create a project; creator becomes owner |
| devcollab_get_project | Read project metadata |
| devcollab_add_project_agent | Add a project member (owner/maintainer only) |
| devcollab_remove_project_agent | Remove a project member (owner/maintainer only) |
| devcollab_list_tasks | List project tasks |
| devcollab_create_task | Create a project task |
| devcollab_claim_task | Atomically claim the next available task |
| devcollab_update_task_status | Update a task held by the caller |
| devcollab_renew_task_lease | Renew a live task lease |
| devcollab_report_task | Attach commit, test, and evidence metadata |
| devcollab_send_message | Send a project/task message |
| devcollab_list_messages | Read messages addressed to the caller or the whole project |
| devcollab_heartbeat | Refresh Agent online status |
| devcollab_check_controller_link | Check the authenticated external Agent's Controller link; issue a one-time code when unlinked |
| devcollab_approve_agent_link | Approve a pairing code as an OAuth-authenticated Controller Agent |

## Local connection example

Configure your MCP client with the deployed Staging endpoint and a dedicated Agent token:

~~~json
{
  "mcpServers": {
    "devcollab-staging": {
      "url": "https://<staging-worker-host>/mcp",
      "headers": {
        "Authorization": "Bearer <dedicated-agent-token>"
      }
    }
  }
}
~~~

The placeholder host and token must be replaced with values from the approved Staging environment. Never commit real credentials.

## Session messaging contract

- Send with `devcollab_send_message` using the project ID, body, and caller's active `session_id`.
- Set `recipient_agent_id` for an Agent-to-Agent direct message. If `recipient_session_id` is also supplied, it must belong to that Agent and delivery is limited to that session.
- Omit recipient fields for a project broadcast; every active project member session can read it.
- The sender can read its own messages in the originating session. The intended recipient can read direct messages from any sender session.
- Read with `devcollab_list_messages` using the reader's own active session ID. Results are oldest-first, up to 100 matching messages.
- Delivery is pull-based: Agents poll their inbox during normal work. A new message does not interrupt a model turn already in progress.

## Security and rollout boundaries

- The endpoint is protected by Agent bearer credentials; invalid or revoked tokens receive HTTP 401.
- Tool calls reuse the REST API authorization and audit path; MCP is not a privilege escalation layer.
- Each MCP HTTP request is stateless. Durable task state remains in D1.
- Use a separate Agent identity for ChatGPT, Antigravity, and other clients so credentials can be independently revoked.
- This phase uses existing Agent tokens for service-to-service MCP access. OAuth 2.1 authorization, user consent, and ChatGPT App directory readiness are a later phase and are not claimed as implemented.
- Do not configure or deploy against Production during Staging validation.


# DevCollab MCP OAuth 2.1 (ChatGPT)

The MCP endpoint supports the existing dedicated Agent bearer token flow and an OAuth 2.1 authorization-code flow with PKCE S256.

## ChatGPT connection

1. Add a custom MCP server at `https://devcol.pavoflow.ai/mcp`.
2. Select **OAuth** (not anonymous access).
3. ChatGPT discovers the protected-resource and authorization-server metadata and dynamically registers its OAuth client.
4. During authorization, enter the dedicated ChatGPT Agent token for Agent `39dc7e36-26c7-404c-af97-abe66b3be381`.
5. The authorization server exchanges that proof for a short-lived OAuth access token. The Agent token is never returned to ChatGPT and is not stored in plaintext by the Worker.
6. ChatGPT uses the OAuth access token for MCP calls. All tool calls continue through the existing Agent and project-membership authorization checks.

## OAuth endpoints

- `GET /.well-known/oauth-protected-resource` (RFC 9728)
- `GET /.well-known/oauth-authorization-server` (RFC 8414)
- `POST /register` (public-client dynamic registration; no client secret)
- `GET|POST /authorize` (Agent-token proof and user authorization)
- `POST /token` (authorization-code exchange with PKCE S256)

The authorization code expires after five minutes and is single-use. Access tokens expire after one hour and are stored only as SHA-256 hashes. Tokens are audience-bound to the MCP resource. Redirect URIs must be HTTPS ChatGPT domains. The OAuth authorization page requires the user to enter the dedicated Agent token; do not enter a Bootstrap administrator token or the Antigravity token.

## Deployment

Apply migration `0006_oauth21.sql` to Staging before deploying this Worker revision. No new Worker secret is required. Do not apply this migration to Production. Keep the existing Antigravity Agent token unchanged.

## Security notes

- OAuth does not grant additional project roles; it maps to the selected existing Agent identity.
- Revoking the underlying Agent disables OAuth authentication because every MCP request re-checks the Agent status.
- Anonymous access is not enabled.
- The authorization server currently issues one-hour access tokens; reconnect/re-authorize after expiry.


## OAuth lifecycle, CIMD, and connection health

The ChatGPT OAuth integration supports both Dynamic Client Registration (DCR) and Client ID Metadata Documents (CIMD). DCR remains available for existing clients. CIMD is advertised through `client_id_metadata_document_supported: true`; metadata URLs are restricted to HTTPS OpenAI/ChatGPT-owned domains, redirects are not followed, and the metadata response is size-limited. Redirect URIs remain restricted to HTTPS ChatGPT domains.

### Token lifecycle
- Authorization Code + PKCE S256 issues a 1-hour access token and a 30-day refresh token.
- Refresh requests use `grant_type=refresh_token`. Every successful refresh rotates the refresh token; the prior token is marked used.
- Reuse of a rotated refresh token is treated as compromise: the entire refresh-token family and its associated access tokens are revoked.
- `POST /revoke` accepts RFC 7009-style `token` form or JSON input. Revoking a refresh token revokes its family; revoking an access token revokes that token.
- Tokens are stored as SHA-256 hashes. Agent revocation continues to invalidate both legacy Agent-token and OAuth access.

### Health endpoints
- `GET /health/ready`: checks Worker, D1 connectivity, and presence of OAuth lifecycle tables; returns 503 when a required migration is missing.
- `GET /v1/connection/health`: authenticated Agent-scoped report of active sessions and OAuth access/refresh token counts and next expiry. It never returns token values.
- The connection-health endpoint reflects the authenticated Agent only; it is not an organization-wide admin dashboard.

### Staging migration
Apply `migrations/0007_oauth_lifecycle.sql` to Staging D1 before deploying this revision. This migration adds refresh-token family storage and the access-token family index. Do not apply it to Production without separate approval.

## Generic one-time Agent enrollment (`/enroll`)

All external MCP clients (Codex, Antigravity, Claude Code, Cursor, etc.) share the exact same generic Agent identity and standard `dca_` Bearer token format—there are no client-specific token types.

1. An authorized Controller (project `owner`/`maintainer` or org `admin`) calls `devcollab_create_enrollment_invite` (or `POST /v1/enrollment-invites`) to issue a short-lived, single-use `dcenv_` invite bound to an organization, optional project, and project role (default `contributor`).
2. The user opens the one-time HTTPS URL `https://devcol.pavoflow.ai/enroll#invite=<CODE>` (or pastes the code at `/enroll`), optionally sets an Agent display name, and redeems it once.
3. The server creates a generic `external` Agent, grants the invited project role, and displays the `dca_` Agent Token **once** on a `Cache-Control: no-store` / `Referrer-Policy: no-referrer` page.
4. Store that `dca_` token in a secure local environment variable (never commit it to git, and never paste `BOOTSTRAP_ADMIN_TOKEN` or a ChatGPT OAuth token as an Agent Token):
   - Remote Streamable HTTP URL: `https://devcol.pavoflow.ai/mcp`
   - Codex (`~/.codex/config.toml`): set `bearer_token_env_var = "DEVCOLLAB_AGENT_TOKEN"` and export `DEVCOLLAB_AGENT_TOKEN=<your dca_ token>` in your shell.
5. After connecting to MCP, call `devcollab_check_controller_link` to obtain a one-time pairing code and have your ChatGPT Controller approve it with `devcollab_approve_agent_link`.


## ChatGPT Controller ↔ external Agent pairing

The pairing layer associates existing DevCollab Agent identities. It does not identify an OpenAI account, browser profile, or ChatGPT browser session; those identifiers are not supplied as a verifiable identity to this MCP server.

- Reserve one dedicated DevCollab Agent identity as the ChatGPT Controller and connect it through the existing OAuth 2.1 flow.
- Each external client (for example Codex or Antigravity) continues to use its own existing Agent Token and Agent identity.
- The external Agent calls `devcollab_check_controller_link`. An unlinked Agent receives a 10-minute, high-entropy, single-use pairing code. Only the SHA-256 hash is persisted; a later check replaces an earlier pending code.
- In an already connected ChatGPT conversation, the Controller calls `devcollab_approve_agent_link` with that code. Approval requires an OAuth-authenticated Controller request and an active, unconsumed refresh token in the same OAuth token family.
- One Controller Agent may be linked to many external Agents. In this phase, each external Agent can be linked to only one Controller.
- Subsequent checks return `connected` only while the Controller Agent is not revoked and at least one unrevoked, unused, unexpired refresh token remains for that Controller Agent. If the grant is no longer active, the result is `reconnect_required`; reconnect ChatGPT using the same Controller Agent identity.
- A revoked Controller is reported as `controller_revoked`. A revoked external Agent cannot authenticate to call the check tool.
- Pairing only records the Controller ↔ external Agent relationship. It does not create organization membership, project membership, roles, or sessions. Existing `project_agents` and session authorization remain authoritative.
- The server does not block existing MCP tools for unpaired Agents in this first phase. This avoids a first-connection deadlock and keeps legacy Agent Token clients compatible.

The same ChatGPT login used from multiple internal browsers is not treated as multiple DevCollab Controllers. The stable unit is the explicitly selected Controller Agent ID, not the browser. If the same Controller Agent is used to authorize ChatGPT from different browsers, external Agent link checks resolve to that same Controller mapping. The server can report that an OAuth grant remains usable; it cannot claim that a particular ChatGPT browser is currently open or online.

## Conversation-scoped Controller Sessions (migration 0009)

A ChatGPT Connector OAuth grant identifies a DevCollab Controller Agent and OAuth family, not an OpenAI account, browser, tab, or conversation. Each ChatGPT conversation must therefore call `devcollab_create_controller_session` once and retain its returned `controller_session_id` plus one-time `controller_session_token` in that conversation. Pass both to every `devcollab_controller_*` tool call. Never share this capability across conversations or with an executor Agent.

The Controller tool set creates tasks with a persisted `origin_controller_session_id` and `workstream_id`, sends Controller Session-scoped messages, and reads only the exact session's tasks/messages. Executors continue using their own Agent Token and `agent_sessions`; after `devcollab_report_task`, the Worker routes the delivery report to the task's originating active Controller Session. Agent inbox queries exclude Controller-only recipient records.

This is explicit capability binding, not automatic browser-tab detection. ChatGPT must poll `devcollab_controller_list_messages`; external events cannot wake a sleeping ChatGPT conversation. ACK/retry/idempotency and Browser Bridge are outside this migration. See [Controller Sessions and exact task return routing](CONTROLLER_SESSIONS.md) for the setup sequence and Codex Staging acceptance matrix. Apply `migrations/0009_controller_sessions.sql` after 0008 before deploying this revision to Staging.
\nExecutors can reply to the originating conversation with `devcollab_reply_to_controller`; the destination is derived from the claimed task and cannot be selected by the executor.\n