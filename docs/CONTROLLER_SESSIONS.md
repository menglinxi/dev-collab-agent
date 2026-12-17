# Controller Sessions and exact task return routing

This revision adds conversation-scoped Controller Sessions. It does not claim that DevCollab can identify an OpenAI account, browser profile, browser tab, or ChatGPT conversation from OAuth. The ChatGPT host does not provide a verifiable identifier for those objects to this Worker.

## Identity model

- `oauth_client_id` identifies an OAuth client registration.
- `controller_agent_id` identifies the DevCollab Agent authorized by the ChatGPT Connector.
- `oauth_family_id` identifies the durable OAuth grant family and is checked on every Controller Session operation.
- `controller_session_id` plus its one-time `controller_session_token` identify one ChatGPT conversation's explicit capability.
- `agent_sessions` remains the executor runtime/session model for Codex, Antigravity, and other agents. It is not reused for ChatGPT Controller Sessions.

Each ChatGPT conversation must create its own Controller Session once and retain the returned ID and capability token inside that conversation. Every `devcollab_controller_*` tool call must pass both values. The server stores only the SHA-256 capability hash. The raw capability is returned once, is not recoverable, and is invalid after close/revoke or OAuth grant revocation.

This provides explicit per-conversation routing when the host keeps the capability in that conversation's context. It does not prove which physical browser tab made a request; no browser/session identity is inferred.

## ChatGPT Controller setup

1. Connect the ChatGPT Connector to the DevCollab MCP server using the dedicated Controller Agent identity and OAuth.
2. In each independent ChatGPT conversation, call `devcollab_create_controller_session` exactly once. Use a descriptive label such as `cloudadx-planning` or `pavocrm-implementation`.
3. Keep both `controller_session_id` and `controller_session_token` in that conversation. Do not reuse another conversation's pair or paste the token into an executor Agent.
4. Use only the `devcollab_controller_*` tools for Controller-originated tasks, messages, and inbox reads.

Available Controller tools:

| Tool | Purpose |
|---|---|
| `devcollab_create_controller_session` | Create a per-conversation capability pair. |
| `devcollab_controller_create_task` | Create a task bound to `origin_controller_session_id` and a `workstream_id`. |
| `devcollab_controller_list_tasks` | Read only tasks created by this Controller Session. |
| `devcollab_controller_send_message` | Send a session-scoped message to an executor Agent. |
| `devcollab_controller_list_messages` | Read only messages sent by or delivered to this Controller Session. |
| `devcollab_reply_to_controller` | Executor-only: reply to the exact Controller Session that originated the claimed task. |
| `devcollab_close_controller_session` | Close the capability and deny future access. |

## Codex / executor Agent setup

1. Configure Codex with its own DevCollab Agent Token at `https://devcol.pavoflow.ai/mcp` (Staging endpoint). Do not use the ChatGPT Controller OAuth token as the Codex Agent token.
2. Call `devcollab_check_controller_link`. If it returns `needs_approval`, copy the one-time `pairing_code` to the Controller conversation and have that conversation call `devcollab_approve_agent_link`. The pairing code expires after ten minutes and can be used once.
3. Ensure the Codex Agent is explicitly added to the target project with a suitable `project_agents` role. Pairing does not grant project membership or role permissions.
4. Call `devcollab_create_session` for the executor runtime, then `devcollab_list_tasks` / `devcollab_claim_task` to claim work.
5. Keep the returned `session_id` and `claim_id` for task status, lease renewal, and report calls. Closed executor sessions are fenced from further writes.
6. Submit the result with `devcollab_report_task`. When the task has an active `origin_controller_session_id`, the Worker atomically updates the task and inserts a message addressed only to that Controller Session.
7. The originating ChatGPT conversation reads its result using `devcollab_controller_list_messages`; Codex can reply on the task thread with `devcollab_reply_to_controller`; task state using `devcollab_controller_list_tasks`.

## Data and authorization rules

- `controller_sessions` stores the controller Agent, OAuth client, OAuth grant family, session state, and capability hash.
- `tasks.origin_controller_session_id` and `tasks.workstream_id` persist task origin and workflow grouping.
- `messages.sender_controller_session_id` and `messages.recipient_controller_session_id` isolate controller-originated and controller-addressed records.
- Executor inbox queries do not expose messages addressed to a Controller Session. Controller inbox queries are filtered by the exact Controller Session ID.
- Controller task/message operations revalidate OAuth grant family, client ID, Agent identity, capability hash, active session status, organization, and project membership.
- The `reader` role cannot create tasks, claim work, or send messages. Session reads remain available.
- Executor writes require an active executor `agent_sessions` record.
- Pairing does not create project membership, permissions, or additional OAuth grants.

## Staging acceptance checklist for Codex

- `GET /health/ready` includes `controller_sessions: ok` after migration `0009_controller_sessions.sql` is applied.
- MCP `tools/list` includes the seven `devcollab_*controller*` tools.
- Two Controller Sessions created under the same Controller OAuth grant have different IDs and different one-time capabilities.
- A task created in Session A has `origin_controller_session_id=A` and never appears in Session B's controller task list.
- Codex claims and reports Session A's task; the report arrives in Session A's controller inbox, not Session B's.
- A Controller message from Session B is visible to the addressed executor but does not appear in Session A's Controller inbox.
- Invalid, cross-session, closed-session, wrong OAuth-family, and revoked-grant capabilities are rejected.
- Reader role cannot create/claim/message.
- Closing an executor session blocks subsequent status/lease/report writes.

## Explicit limitations in this slice

- No external WebSocket push is implemented. ChatGPT must actively call the Controller inbox/task tools; this Worker cannot wake a sleeping ChatGPT conversation.
- No Browser Bridge can yet bind a capability automatically to an actual browser tab. The capability is a conversation-context secret.
- Message ACK, retry queues, idempotency keys, and cursor-based gap recovery are not implemented here. `after` / `updated_after` are timestamp filters, not a delivery ACK protocol.
- This PR is code and migration only. It must pass CI and be deployed to Staging with migration 0009 before Codex can test the new tools against the live Staging endpoint. Production remains untouched.
