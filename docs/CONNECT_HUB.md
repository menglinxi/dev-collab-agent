# DevCollab Connect Hub

The public homepage at `/` provides executable multi-client onboarding guidance for MCP-capable agents.

## Shared endpoint

- MCP: `https://devcol.pavoflow.ai/mcp`
- Transport: MCP Streamable HTTP
- Health: `GET /health` and `GET /health/ready`
- Admin Console: `GET /admin`

## Client guidance (8 clients)

1. **ChatGPT**: OAuth 2.1 (`PKCE + DCR`) via ChatGPT Custom MCP Connector (`/oauth/authorize` using dedicated ChatGPT Agent Token).
2. **OpenAI Codex**: `~/.codex/config.toml` (`[mcp_servers.devcollab]`, `bearer_token_env_var = "DEVCOLLAB_AGENT_TOKEN"` or supported OAuth login).
3. **Claude Code**: `claude mcp add --transport http devcollab https://devcol.pavoflow.ai/mcp` (OAuth or `Authorization: Bearer ${DEVCOLLAB_AGENT_TOKEN}`).
4. **VS Code**: `.vscode/mcp.json` (`type: "http"`, `${input:devcollab_token}`).
5. **GitHub Copilot**: VS Code Copilot Agent Mode reusing `.vscode/mcp.json` (`type: "http"`, `${input:devcollab_token}`).
6. **Cursor**: `~/.cursor/mcp.json` (`url: "https://devcol.pavoflow.ai/mcp"`, `Authorization: Bearer <CURSOR_AGENT_TOKEN>`).
7. **Antigravity**: Dedicated Antigravity Agent Token in `mcp_config.json` + per-task `devcollab_create_session`.
8. **Other MCP clients (Generic MCP)**: Streamable HTTP with OAuth 2.1 discovery or `Authorization: Bearer <AGENT_TOKEN>`.

## Security

- Never use `BOOTSTRAP_ADMIN_TOKEN` as an Agent credential.
- Never share Agent Tokens between clients or commit real tokens into Git.
- All examples on `/` use placeholder values only.
