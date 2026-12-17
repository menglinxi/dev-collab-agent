# Generic Agent enrollment

DevCollab uses one credential type for every external MCP client: the standard Agent Token (`dca_...`). There are no Codex-specific or Antigravity-specific token formats. Each Agent identity has its own token and project memberships.

## Create a one-time enrollment link

An already-connected ChatGPT Controller can call `devcollab_create_agent_enrollment_invite` with the target `project_id` and an optional `expires_in_minutes` (5–60; default 15).

The caller must:
- authenticate through the DevCollab OAuth Controller connection;
- have an active OAuth refresh-token grant; and
- be an owner or maintainer of the target project.

The invitation is restricted to that organization and project. Redeeming it creates one ordinary Agent and grants only the `contributor` project role. The caller cannot choose or elevate the role.

The tool returns an HTTPS URL in this form:

```text
https://devcol.pavoflow.ai/enroll#invite=<one-time-invitation>
```

The invitation is high-entropy, short-lived, and single-use. Only its SHA-256 hash is stored in D1. The secret is placed in the URL fragment rather than the query string, so it is not sent in the initial HTTP request. The enrollment page removes the fragment from browser history and submits the invitation in a same-origin HTTPS JSON request.

## Redeem and configure any MCP client

1. Open the enrollment URL in a browser.
2. Choose an Agent display name and click **Create Agent and get Token**.
3. Copy the standard `dca_...` Agent Token displayed once. The server stores only its SHA-256 hash and cannot reveal it again.
4. Add the remote MCP server to the client using Streamable HTTP:
   - URL: `https://devcol.pavoflow.ai/mcp` (Staging)
   - Authentication: Bearer Token
   - Header: `Authorization: Bearer <Agent Token>`, or the client's dedicated Bearer Token environment-variable field.
5. Call `devcollab_check_controller_link`. If the result is `needs_approval`, pass its one-time pairing code to the already-connected ChatGPT Controller and approve it with `devcollab_approve_agent_link`.

All clients use the same Agent Token and MCP authentication protocol. The pairing code links the external Agent to the Controller; it does not create or change project membership. The enrollment invite creates the Agent and grants the fixed project role.

## Security boundaries

- Do not use a Bootstrap Admin Token or a ChatGPT OAuth access token as an Agent Token.
- Do not paste Agent Tokens into ChatGPT, DevCollab messages, GitHub, source code, or logs.
- The token is returned only by the one-time HTTPS redemption response and displayed in the enrollment page. Responses are `no-store`; the page sets `no-referrer` and a restrictive Content Security Policy.
- Invitation redemption is atomic and single-use. Expired, revoked, altered, or replayed invitations are rejected.
- The enrollment URL is a temporary bearer capability. Share it only with the intended recipient and allow it to expire if unused.
- This flow does not expose credentials to anonymous MCP requests. A valid Controller authorization is required to create an invite.