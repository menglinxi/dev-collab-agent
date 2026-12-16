# Session context handoff

DevCollab persists the handoff and enforces the session boundary. The model host is responsible for measuring real context usage and starting a fresh model conversation; the API cannot inspect a provider's private context window or open a new ChatGPT/Antigravity conversation by itself.

## Trigger contract

- Default soft rollover threshold: 75% (DEVCOLLAB_HANDOFF_THRESHOLD / --handoff-threshold), configurable from 50% to 95%.
- The host adapter must report measured token usage, not an LLM guess: reportContextUsage({ used_tokens, window_tokens, packet }).
- The CLI also exposes requestContextHandoff({ used_tokens, window_tokens, packet, reason }). Below threshold it is a no-op. At/above threshold it calls the durable handoff API, rotates the active task claim to the successor session, aborts the old task signal, and emits one JSON session_handoff_ready event on stdout.
- The host must listen for that event, start a new model conversation with the returned session_id, and seed it with the returned packet. It must not reuse the old conversation transcript as the new context.
- The successor can fetch the durable packet with devcollab_get_handoff(handoff_id). Include the returned task ID and rotated claim ID when resuming task execution.

## Handoff packet

Include objective, constraints, completed and remaining work, decisions, artifacts, Git branch/commit/worktree state, test results, and a concrete next action. Keep it factual and compact; the server rejects packets larger than 30 KB.

## Safety

- Handoff is single-use per source session; the database enforces one handoff per source and successor. Repeated POSTs for the same source session replay the original handoff response (including the same successor and rotated claim) so host retries after a lost response are safe.
- The source session is closed after successful transfer.
- When transferring a task, the task's claimed_session_id and claim_id rotate together. The old session's fencing token is invalid immediately.
- A failed/raced claim transfer does not intentionally hand the task to a different session; the source session remains active.
- A fresh CLI process always creates its own session unless --session is explicitly supplied. This prevents two concurrent runners from accidentally sharing the newest active session.

## Runtime integration boundary

This protocol enables automatic rollover when the runtime supplies context telemetry and consumes the stdout event. ChatGPT MCP clients and Antigravity must each wire their own context-limit hook to reportContextUsage and launch a new conversation from the event. Without that host hook, DevCollab still supports explicit handoff, but cannot safely infer that a conversation is nearly full.