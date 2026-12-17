import { describe, expect, it } from "vitest";
import { connectHubResponse } from "../src/connect-hub";
import { handleAdminDashboard } from "../src/admin-dashboard";

describe("public Connect Hub", () => {
  it("serves a responsive 8-client setup page without real credentials", async () => {
    const response = connectHubResponse();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    for (const client of [
      "ChatGPT (Custom MCP)",
      "OpenAI Codex",
      "Claude Code",
      "VS Code",
      "GitHub Copilot",
      "Cursor",
      "Antigravity",
      "Other MCP clients",
    ]) {
      expect(html).toContain(client);
    }
    expect(html).toContain("https://devcollab.pavoflow.ai/mcp");
    expect(html).toContain("https://devcollab.pavoflow.ai/authorize");
    expect(html).toContain("Developer mode");
    expect(html).toContain("Bootstrap Admin Token");
    expect(html).not.toContain("dca_");
    expect(html).not.toContain("CHATGPT_TOKEN");
    expect(html).not.toContain("ANTIGRAVITY_TOKEN");
  });

  it("includes client-specific configuration, OAuth vs Bearer guidance, verification and troubleshooting", async () => {
    const html = await connectHubResponse().text();
    expect(html).toContain("claude mcp add --transport http");
    expect(html).toContain(".vscode/mcp.json");
    expect(html).toContain("~/.codex/config.toml");
    expect(html).toContain("~/.cursor/mcp.json");
    expect(html).toContain("OAuth 2.1");
    expect(html).toContain("Ask before");
    expect(html).toContain("连接成功验证方法");
    expect(html).toContain("常见错误与排查");
  });

  it("keeps /admin console route accessible without regression", async () => {
    const res = await handleAdminDashboard(new Request("https://devcol.pavoflow.ai/admin"), {} as never);
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    const html = await res!.text();
    expect(html).toContain("DevCollab 管理员工作台");
  });
});
