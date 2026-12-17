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
