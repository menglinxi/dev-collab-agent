import { describe, expect, it } from "vitest";
import { connectHubResponse } from "../src/connect-hub";

describe("public Connect Hub", () => {
  it("serves a responsive client setup page without credentials", async () => {
    const response = connectHubResponse();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    for (const client of ["OpenAI Codex", "Claude Code", "VS Code / Copilot", "Cursor", "Antigravity", "Other MCP clients"]) {
      expect(html).toContain(client);
    }
    expect(html).toContain("https://devcol.pavoflow.ai/mcp");
    expect(html).toContain("Bootstrap Admin Token");
    expect(html).not.toContain("dca_");
    expect(html).not.toContain("CHATGPT_TOKEN");
  });

  it("includes client-specific configuration and explicit user-consent guidance", async () => {
    const html = await (await connectHubResponse()).text();
    expect(html).toContain("claude mcp add --transport http");
    expect(html).toContain(".vscode/mcp.json");
    expect(html).toContain("OAuth 2.1");
    expect(html).toContain("Ask before");
  });
});
