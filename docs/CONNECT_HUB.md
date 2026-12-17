# DevCollab Connect Hub

The public homepage at `/` provides executable multi-client onboarding guidance for MCP-capable agents and an anonymous self-service Agent enrollment section. The self-service entry is hosted on the DevCollab Connect Hub (`devcol.pavoflow.ai`), not on the Pavoflow marketing site. See [Public Self-Service Enrollment](./PUBLIC_SELF_ENROLLMENT.md) for security, configuration, and Staging acceptance details.

## Shared Production endpoint

- Production MCP: `https://devcollab.pavoflow.ai/mcp`
- OAuth Issuer: `https://devcollab.pavoflow.ai`
- OAuth Discovery: `https://devcollab.pavoflow.ai/.well-known/oauth-authorization-server`
- Protected Resource Metadata: `https://devcollab.pavoflow.ai/.well-known/oauth-protected-resource`
- Transport: MCP Streamable HTTP
- Health: `GET /health` and `GET /health/ready`
- Admin Console: `GET /admin`

## Client guidance (8 clients)

1. **ChatGPT (Custom MCP)**: ChatGPT Web → Settings → Apps & Connectors → Developer mode → Create Custom MCP (`https://devcollab.pavoflow.ai/mcp`), OAuth 2.1 (`PKCE S256 + DCR`) via `/authorize` using dedicated ChatGPT Agent Token.
2. **OpenAI Codex**: `~/.codex/config.toml` (`[mcp_servers.devcollab]`, `bearer_token_env_var = "DEVCOLLAB_AGENT_TOKEN"` or supported OAuth login).
3. **Claude Code**: `claude mcp add --transport http devcollab https://devcollab.pavoflow.ai/mcp` (OAuth or `Authorization: Bearer ${DEVCOLLAB_AGENT_TOKEN}`).
4. **VS Code**: `.vscode/mcp.json` (`type: "http"`, `${input:devcollab_token}`).
5. **GitHub Copilot**: VS Code Copilot Agent Mode reusing `.vscode/mcp.json` (`type: "http"`, `${input:devcollab_token}`).
6. **Cursor**: `~/.cursor/mcp.json` (`url: "https://devcollab.pavoflow.ai/mcp"`, `Authorization: Bearer <CURSOR_AGENT_TOKEN>`).
7. **Antigravity**: Dedicated Antigravity Agent Token in `mcp_config.json` + per-task `devcollab_create_session`.
8. **Other MCP clients (Generic MCP)**: Streamable HTTP with OAuth 2.1 discovery or `Authorization: Bearer <AGENT_TOKEN>`.

## Security

- Never use `BOOTSTRAP_ADMIN_TOKEN` as an Agent credential.
- Never share Agent Tokens between clients or commit real tokens into Git.
- All examples on `/` use placeholder values only.
