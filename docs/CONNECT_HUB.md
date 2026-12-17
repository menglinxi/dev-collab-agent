# DevCollab Connect Hub

The public homepage at `/` provides client-specific setup guidance for MCP-capable agents.

## Shared endpoint

- MCP: `https://devcol.pavoflow.ai/mcp`
- Transport: MCP Streamable HTTP
- Health: `GET /health`

## Client guidance

The page provides copyable snippets/instructions for:
- OpenAI Codex (TOML remote server entry; complete login using the Codex-supported OAuth command/flow).
- Claude Code (HTTP transport via `claude mcp add`).
- VS Code / GitHub Copilot (`.vscode/mcp.json` HTTP server entry).
- Cursor (remote HTTP MCP server entry).
- Antigravity (existing dedicated Agent Token connection; token must remain in its secure local configuration).
- Generic MCP clients (Streamable HTTP).

## Important compatibility boundary

Listing a client means its MCP transport/configuration path is documented, not that every client/version OAuth callback has been certified. OAuth 2.1 interoperability must be verified independently for each client. The public page deliberately does not issue credentials, embed secrets, or promise unattended authorization. Client configuration changes and browser consent remain user-controlled.

## Security

- Never use `BOOTSTRAP_ADMIN_TOKEN` as an Agent credential.
- Never share Agent Tokens between clients.
- Never paste credentials into chat, source code, project config committed to Git, screenshots, or logs.
- Use OAuth where supported; otherwise use a dedicated Agent Token stored only in the client's secure secret mechanism.
