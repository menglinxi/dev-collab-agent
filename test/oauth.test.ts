import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";

function createD1(db: DatabaseSync): D1Database {
  const wrap = (sql: string, params: unknown[] = []) => {
    const bindParams = params.map((v) => (v === undefined ? null : v)) as SQLInputValue[];
    return {
      bind(...next: unknown[]) { return wrap(sql, next); },
      async first<T = Record<string, unknown>>(col?: string): Promise<T | null> {
        const row = db.prepare(sql).get(...bindParams) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (col ? row[col] : row) as T;
      },
      async all<T = Record<string, unknown>>() {
        return { results: db.prepare(sql).all(...bindParams) as T[], success: true, meta: { duration: 0 } };
      },
      async run() {
        const res = db.prepare(sql).run(...bindParams);
        return { success: true, meta: { changes: Number(res.changes), duration: 0 } };
      },
      async raw() { return []; },
    };
  };
  return {
    prepare: (sql: string) => wrap(sql),
    async batch(stmts: D1PreparedStatement[]) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    async exec(sql: string) { db.exec(sql); return { count: 0, duration: 0 }; },
    async dump() { return new ArrayBuffer(0); },
  } as unknown as D1Database;
}

describe("OAuth 2.1 PKCE + DCR + MCP backward compatibility", () => {
  it("supports OAuth 2.1 discovery, DCR, PKCE code exchange (with or without resource on /token), 24 tools, and legacy Agent token", async () => {
    const sqlite = new DatabaseSync(":memory:");
    for (const f of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql", "0006_oauth21.sql", "0007_oauth_lifecycle.sql", "0008_agent_controller_links.sql", "0009_controller_sessions.sql", "0010_agent_enrollments.sql"]) {
      sqlite.exec(readFileSync(resolve("migrations", f), "utf8"));
    }
    const env: Env = { DB: createD1(sqlite), BOOTSTRAP_ADMIN_TOKEN: "boot-secret", ENVIRONMENT: "test" };
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://devcol.test${path}`, init), env, ctx);

    const org = await (await call("/v1/organizations", {
      method: "POST",
      headers: { authorization: "Bearer boot-secret", "content-type": "application/json" },
      body: JSON.stringify({ name: "Org", slug: "org" }),
    })).json() as any;

    const gpt = await (await call("/v1/agents", {
      method: "POST",
      headers: { authorization: "Bearer boot-secret", "content-type": "application/json" },
      body: JSON.stringify({ organization_id: org.id, name: "ChatGPT" }),
    })).json() as any;

    const anti = await (await call("/v1/agents", {
      method: "POST",
      headers: { authorization: "Bearer boot-secret", "content-type": "application/json" },
      body: JSON.stringify({ organization_id: org.id, name: "Antigravity" }),
    })).json() as any;

    // 1. Metadata discovery
    const prm = await call("/.well-known/oauth-protected-resource");
    expect(prm.status).toBe(200);
    expect((await prm.json() as any).resource).toBe("https://devcol.test/mcp");

    const asMeta = await call("/.well-known/oauth-authorization-server");
    expect(asMeta.status).toBe(200);
    const asMetaData = await asMeta.json() as any;
    expect(asMetaData.code_challenge_methods_supported).toEqual(["S256"]);
    expect(asMetaData.grant_types_supported).toContain("refresh_token");
    expect(asMetaData.client_id_metadata_document_supported).toBe(true);

    const readiness = await call("/health/ready");
    expect(readiness.status).toBe(200);
    expect((await readiness.json() as any).ready).toBe(true);
    expect((await call("/health/ready").then((response) => response.json()) as any).checks.controller_links).toBe("ok");

    // 2. DCR: reject non-chatgpt redirect, accept chatgpt.com
    const badDcr = await call("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Evil", redirect_uris: ["https://evil.example/cb"] }),
    });
    expect(badDcr.status).toBe(400);

    const dcr = await call("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"] }),
    });
    expect(dcr.status).toBe(201);
    const client = await dcr.json() as any;
    expect(client.client_id).toMatch(/^dca_client_/);

    // 3. PKCE S256 authorize GET + POST
    const verifier = "v".repeat(48);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";

    const authGet = await call(`/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=st123&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent("https://devcol.test/mcp")}`);
    expect(authGet.status).toBe(200);
    expect(await authGet.text()).toContain("Authorize");

    // Invalid token shows clear retry page without granting authorization
    const badAuthPost = await call("/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: redirectUri,
        state: "st123",
        code_challenge: challenge,
        resource: "https://devcol.test/mcp",
        agent_token: "dca_wrong_token_123",
      }).toString(),
    });
    expect(badAuthPost.status).toBe(200);
    const retryPage = await badAuthPost.text();
    expect(retryPage).toContain("Authorization not completed");
    expect(retryPage).toContain("Try again");

    const form = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      state: "st123",
      code_challenge: challenge,
      resource: "https://devcol.test/mcp",
      agent_token: gpt.token,
    });
    const authPost = await call("/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    expect(authPost.status).toBe(302);
    const location = authPost.headers.get("location");
    expect(location).toBeTruthy();
    const loc = new URL(location!);
    expect(loc.origin + loc.pathname).toBe(redirectUri);
    expect(loc.searchParams.get("state")).toBe("st123");
    const code = loc.searchParams.get("code")!;
    expect(code).toBeTruthy();

    // 4. Token exchange (omitting resource on /token must succeed; wrong verifier & code replay must fail)
    const badTok = await call("/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: redirectUri, code_verifier: "w".repeat(48) }).toString(),
    });
    expect(badTok.status).toBe(400);

    const tokRes = await call("/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: redirectUri, code_verifier: verifier }).toString(),
    });
    expect(tokRes.status).toBe(200);
    const tokData = await tokRes.json() as any;
    expect(tokData.access_token).toBeTruthy();
    expect(tokData.refresh_token).toBeTruthy();

    // Code replay rejected
    const replayRes = await call("/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: redirectUri, code_verifier: verifier }).toString(),
    });
    expect(replayRes.status).toBe(400);

    // 5. MCP tools/list with OAuth access token -> 30 tools with securitySchemes
    const mcpTools = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${tokData.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpTools.status).toBe(200);
    const sseLine = (await mcpTools.text()).split("\n").find((l) => l.startsWith("data: "))!;
    const tools = JSON.parse(sseLine.slice(6)).result.tools;
    expect(tools).toHaveLength(32);
    expect(tools.map((tool: { name: string }) => tool.name)).toContain("devcollab_check_controller_link");
    expect(tools.map((tool: { name: string }) => tool.name)).toContain("devcollab_approve_agent_link");
    for (const name of [
      "devcollab_create_controller_session",
      "devcollab_controller_create_task",
      "devcollab_controller_list_tasks",
      "devcollab_controller_send_message",
      "devcollab_controller_list_messages",
      "devcollab_close_controller_session",
      "devcollab_reply_to_controller",
    ]) expect(tools.map((tool: { name: string }) => tool.name)).toContain(name);

    // Agent-scoped health reports current session and OAuth token lifecycle without exposing token values.
    const connectionHealth = await call("/v1/connection/health", { headers: { authorization: `Bearer ${gpt.token}` } });
    expect(connectionHealth.status).toBe(200);
    expect((await connectionHealth.json() as any).oauth.active_access_tokens).toBeGreaterThan(0);

    // Refresh token rotation: old token cannot be reused; reuse revokes the family.
    const refreshed = await call("/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokData.refresh_token, client_id: client.client_id, resource: "https://devcol.test/mcp" }).toString(),
    });
    expect(refreshed.status).toBe(200);
    const refreshedData = await refreshed.json() as any;
    expect(refreshedData.refresh_token).toBeTruthy();
    expect(refreshedData.refresh_token).not.toBe(tokData.refresh_token);

    const refreshReplay = await call("/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokData.refresh_token, client_id: client.client_id }).toString(),
    });
    expect(refreshReplay.status).toBe(400);
    const revokedFamilyAccess = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${refreshedData.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    });
    expect(revokedFamilyAccess.status).toBe(401);

    // 6. Legacy Antigravity dca_ token still works on /mcp
    const antiMcp = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${anti.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(antiMcp.status).toBe(200);
  });

  it("accepts Codex-style loopback DCR redirect_uris and rejects unsafe redirect_uris", async () => {
    const sqlite = new DatabaseSync(":memory:");
    for (const f of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql", "0006_oauth21.sql", "0007_oauth_lifecycle.sql", "0008_agent_controller_links.sql", "0009_controller_sessions.sql", "0010_agent_enrollments.sql"]) {
      sqlite.exec(readFileSync(resolve("migrations", f), "utf8"));
    }
    const env: Env = { DB: createD1(sqlite), BOOTSTRAP_ADMIN_TOKEN: "boot-secret", ENVIRONMENT: "test" };
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://devcol.test${path}`, init), env, ctx);

    for (const redirectUri of [
      "http://127.0.0.1:1455/callback",
      "http://127.0.0.1:54321/callback/session-123",
      "http://localhost:43210/callback",
      "http://[::1]:8765/oauth/callback",
    ]) {
      const res = await call("/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Codex",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: "devcollab offline_access",
        }),
      });
      expect(res.status).toBe(201);
      const data = await res.json() as any;
      expect(data.client_id).toMatch(/^dca_client_/);
      expect(data.redirect_uris).toEqual([redirectUri]);
      expect(data.token_endpoint_auth_method).toBe("none");
    }

    for (const badRedirect of [
      "https://evil.example.com/callback",
      "http://evil.example.com/callback",
      "https://chatgpt.com.evil.com/callback",
      "http://127.0.0.1:1455/callback#frag",
      "http://user:pass@127.0.0.1:1455/callback",
      "javascript:alert(1)",
    ]) {
      const res = await call("/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "BadClient",
          redirect_uris: [badRedirect],
          token_endpoint_auth_method: "none",
        }),
      });
      expect(res.status).toBe(400);
      expect((await res.json() as any).error).toBe("invalid_client_metadata");
    }
  });

  it("supports multi-client isolation, dual-path /revoke, per-client health, admin grant visibility & independent revocation", async () => {
    const sqlite = new DatabaseSync(":memory:");
    for (const f of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql", "0006_oauth21.sql", "0007_oauth_lifecycle.sql", "0008_agent_controller_links.sql", "0009_controller_sessions.sql", "0010_agent_enrollments.sql"]) {
      sqlite.exec(readFileSync(resolve("migrations", f), "utf8"));
    }
    const env = { DB: createD1(sqlite), BOOTSTRAP_ADMIN_TOKEN: "boot-secret", ENVIRONMENT: "test" } as Env;
    const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://devcol.test${path}`, init), env, {} as ExecutionContext);
    const adminCall = async (path: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers || {});
      headers.set("authorization", "Bearer boot-secret");
      if (init?.body && !headers.has("content-type")) headers.set("content-type", "application/json");
      const res = await call(path, { ...init, headers });
      return res.json() as Promise<any>;
    };

    const org = await adminCall("/v1/organizations", { method: "POST", body: JSON.stringify({ name: "Org Multi", slug: "org-multi" }) });
    const agent = await adminCall("/v1/agents", { method: "POST", body: JSON.stringify({ organization_id: org.id, name: "MultiClientAgent", kind: "external" }) });
    const projRes = await call("/v1/projects", {
      method: "POST",
      headers: { authorization: `Bearer ${agent.token}`, "content-type": "application/json" },
      body: JSON.stringify({ project_key: "P-MC", name: "MultiClient" }),
    });
    const project = await projRes.json() as any;

    const registerAndAuthorize = async (clientName: string, redirectUri: string) => {
      const dcrRes = await call("/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
      });
      expect(dcrRes.status).toBe(201);
      const client = await dcrRes.json() as any;

      const verifier = `${clientName.replace(/[^a-zA-Z0-9]/g, "")}_verifier_`.padEnd(48, "x");
      const challenge = createHash("sha256").update(verifier).digest("base64url");

      const authGet = await call(`/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=st_${clientName}&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent("https://devcol.test/mcp")}`);
      const getHtml = await authGet.text();
      expect(getHtml).toContain("DevCollab Agent Token");
      expect(getHtml).not.toContain("ChatGPT Agent Token");

      const authPost = await call("/authorize", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: client.client_id,
          redirect_uri: redirectUri,
          state: `st_${clientName}`,
          code_challenge: challenge,
          resource: "https://devcol.test/mcp",
          agent_token: agent.token,
        }).toString(),
      });
      expect(authPost.status).toBe(302);
      const loc = new URL(authPost.headers.get("location")!);
      expect(loc.searchParams.get("state")).toBe(`st_${clientName}`);
      const code = loc.searchParams.get("code")!;
      expect(code).toBeTruthy();

      const tokRes = await call("/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: redirectUri, code_verifier: verifier }).toString(),
      });
      expect(tokRes.status).toBe(200);
      const tok = await tokRes.json() as any;
      return { client, tok };
    };

    const chatgpt = await registerAndAuthorize("ChatGPT Web", "https://chatgpt.com/connector_platform_oauth_redirect");
    const codexA = await registerAndAuthorize("Codex CLI", "http://127.0.0.1:1455/callback");
    const codexB = await registerAndAuthorize("Codex CLI 2", "http://localhost:43210/callback");

    // 1. OAuth auth context & per-client connection health grouping (OAuth token only sees its own client; agent_token sees all clients for that agent)
    const healthCodex = await call("/v1/connection/health", { headers: { authorization: `Bearer ${codexA.tok.access_token}` } });
    expect(healthCodex.status).toBe(200);
    const healthData = await healthCodex.json() as any;
    expect(healthData.auth.type).toBe("oauth");
    expect(healthData.auth.client_id).toBe(codexA.client.client_id);
    expect(healthData.auth.client_name).toBe("Codex CLI");
    expect(healthData.oauth.scope).toBe("client");
    expect(healthData.oauth.client_id).toBe(codexA.client.client_id);
    expect(healthData.oauth.clients).toHaveLength(1);
    expect(healthData.oauth.clients[0].client_id).toBe(codexA.client.client_id);

    const healthAgent = await call("/v1/connection/health", { headers: { authorization: `Bearer ${agent.token}` } });
    expect(healthAgent.status).toBe(200);
    const healthAgentData = await healthAgent.json() as any;
    expect(healthAgentData.auth.type).toBe("agent_token");
    expect(healthAgentData.oauth.scope).toBe("agent");
    expect(healthAgentData.oauth.clients).toHaveLength(3);

    // 2. Dual-path /revoke: revoking access_token revokes paired refresh_token in same family without affecting other clients
    const revokeViaAccess = await call("/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: codexA.tok.access_token }).toString(),
    });
    expect(revokeViaAccess.status).toBe(200);

    // Repeat revoke & invalid token still return 200
    const repeatRevoke = await call("/revoke", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: codexA.tok.access_token }),
    });
    expect(repeatRevoke.status).toBe(200);
    const invalidRevoke = await call("/revoke", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "non-existent-token" }),
    });
    expect(invalidRevoke.status).toBe(200);

    // codexA access_token & refresh_token are both revoked
    const codexAMcp = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${codexA.tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list" }),
    });
    expect(codexAMcp.status).toBe(401);
    const codexARefresh = await call("/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: codexA.tok.refresh_token, client_id: codexA.client.client_id }).toString(),
    });
    expect(codexARefresh.status).toBe(400);

    // chatgpt & codexB remain active
    const chatgptMcp = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${chatgpt.tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list" }),
    });
    expect(chatgptMcp.status).toBe(200);

    // 2b. Dual-path /revoke via refresh_token on an independent family
    const codexCRefreshTarget = await registerAndAuthorize("Codex Refresh Revoke", "http://127.0.0.1:45555/callback");
    const revokeViaRefresh = await call("/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: codexCRefreshTarget.tok.refresh_token }).toString(),
    });
    expect(revokeViaRefresh.status).toBe(200);
    const codexCMcp = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${codexCRefreshTarget.tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 101, method: "tools/list" }),
    });
    expect(codexCMcp.status).toBe(401);
    const codexCRefresh = await call("/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: codexCRefreshTarget.tok.refresh_token, client_id: codexCRefreshTarget.client.client_id }).toString(),
    });
    expect(codexCRefresh.status).toBe(400);

    // 2c. Second org/project isolation setup
    const orgB = await adminCall("/v1/organizations", { method: "POST", body: JSON.stringify({ name: "Org B", slug: "org-b" }) });
    const agentB = await adminCall("/v1/agents", { method: "POST", body: JSON.stringify({ organization_id: orgB.id, name: "AgentB", kind: "external" }) });
    const projBRes = await call("/v1/projects", {
      method: "POST",
      headers: { authorization: `Bearer ${agentB.token}`, "content-type": "application/json" },
      body: JSON.stringify({ project_key: "P-OB", name: "OrgBProject" }),
    });
    const projectB = await projBRes.json() as any;
    const dcrB = await call("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "OrgB Secret Client", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"], token_endpoint_auth_method: "none" }),
    });
    const clientB = await dcrB.json() as any;
    const verifierB = "orgB_verifier_".padEnd(48, "y");
    const challengeB = createHash("sha256").update(verifierB).digest("base64url");
    const authBPost = await call("/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientB.client_id,
        redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
        state: "stB",
        code_challenge: challengeB,
        resource: "https://devcol.test/mcp",
        agent_token: agentB.token,
      }).toString(),
    });
    expect(authBPost.status).toBe(302);
    const codeB = new URL(authBPost.headers.get("location")!).searchParams.get("code")!;
    const tokB = await (await call("/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: codeB, client_id: clientB.client_id, redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect", code_verifier: verifierB }).toString(),
    })).json() as any;

    // 3. Admin API auth, tenant scoping, sensitive-field redaction, CSRF Origin/missing check & independent family/client revocation
    const unauthAdmin = await call("/admin/api/state");
    expect(unauthAdmin.status).toBe(401);
    const unauthRevoke = await call(`/admin/api/oauth/clients/${encodeURIComponent(codexB.client.client_id)}/revoke`, { method: "POST", body: "{}" });
    expect(unauthRevoke.status).toBe(401);

    const loginRes = await call("/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "boot-secret" }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0];

    const stateRes = await call(`/admin/api/state?project_id=${encodeURIComponent(project.id)}`, { headers: { cookie } });
    expect(stateRes.status).toBe(200);
    const stateText = await stateRes.text();
    expect(stateText).not.toContain("token_hash");
    expect(stateText).not.toContain(chatgpt.tok.access_token);
    expect(stateText).not.toContain(chatgpt.tok.refresh_token);
    expect(stateText).not.toContain(agent.token);
    expect(stateText).not.toContain(clientB.client_id);
    expect(stateText).not.toContain("OrgB Secret Client");
    const stateJson = JSON.parse(stateText);
    expect(stateJson.oauth_clients).toHaveLength(4);
    expect(stateJson.oauth_grants).toHaveLength(4);

    // Missing Origin and Sec-Fetch-Site rejected (403)
    const missingOriginRes = await call(`/admin/api/oauth/clients/${encodeURIComponent(codexB.client.client_id)}/revoke`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ project_id: project.id }),
    });
    expect(missingOriginRes.status).toBe(403);

    // Cross-origin POST rejected (403)
    const csrfRes = await call(`/admin/api/oauth/clients/${encodeURIComponent(codexB.client.client_id)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ project_id: project.id }),
    });
    expect(csrfRes.status).toBe(403);

    // Client revoke without project_id rejected (400) & cross-org client rejected (404)
    const missingProjectRevoke = await call(`/admin/api/oauth/clients/${encodeURIComponent(codexB.client.client_id)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(missingProjectRevoke.status).toBe(400);
    const crossOrgRevoke = await call(`/admin/api/oauth/clients/${encodeURIComponent(clientB.client_id)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({ project_id: project.id }),
    });
    expect(crossOrgRevoke.status).toBe(404);

    // Independent family revocation via Admin API + repeat revocation idempotency
    const codexBFamily = stateJson.oauth_grants.find((g: any) => g.client_id === codexB.client.client_id).family_id;
    const famRevokeRes = await call(`/admin/api/oauth/families/${encodeURIComponent(codexBFamily)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({ project_id: project.id }),
    });
    expect(famRevokeRes.status).toBe(200);
    const famRevokeJson = await famRevokeRes.json() as any;
    expect(famRevokeJson.revoked_access_tokens).toBe(1);
    expect(famRevokeJson.revoked_refresh_tokens).toBe(1);
    expect(famRevokeJson.already_revoked).toBe(false);

    const famRepeatRes = await call(`/admin/api/oauth/families/${encodeURIComponent(codexBFamily)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({ project_id: project.id }),
    });
    expect(famRepeatRes.status).toBe(200);
    expect((await famRepeatRes.json() as any).already_revoked).toBe(true);

    // codexB is revoked, while chatgpt & Org B clientB remain active
    const codexBMcp = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${codexB.tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 12, method: "tools/list" }),
    });
    expect(codexBMcp.status).toBe(401);

    // Independent client revocation on a new client does not affect chatgpt or Org B
    const codexD = await registerAndAuthorize("Codex Client Revoke", "http://127.0.0.1:46666/callback");
    const clientRevokeRes = await call(`/admin/api/oauth/clients/${encodeURIComponent(codexD.client.client_id)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({ project_id: project.id }),
    });
    expect(clientRevokeRes.status).toBe(200);
    const clientRevokeJson = await clientRevokeRes.json() as any;
    expect(clientRevokeJson.revoked_access_tokens).toBe(1);
    expect(clientRevokeJson.revoked_refresh_tokens).toBe(1);

    const codexDMcp = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${codexD.tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 120, method: "tools/list" }),
    });
    expect(codexDMcp.status).toBe(401);

    const chatgptStillOk = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${chatgpt.tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 13, method: "tools/list" }),
    });
    expect(chatgptStillOk.status).toBe(200);

    const orgBStillOk = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${tokB.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 130, method: "tools/list" }),
    });
    expect(orgBStillOk.status).toBe(200);
    expect((await (await call(`/admin/api/state?project_id=${encodeURIComponent(projectB.id)}`, { headers: { cookie } })).json() as any).oauth_clients).toHaveLength(1);

    // 3b. Same-organization two-project isolation: revoking shared client or family in project A cannot revoke project B's agent tokens
    const agent2 = await adminCall("/v1/agents", { method: "POST", body: JSON.stringify({ organization_id: org.id, name: "SameOrgAgent2", kind: "external" }) });
    const proj2Res = await call("/v1/projects", {
      method: "POST",
      headers: { authorization: `Bearer ${agent2.token}`, "content-type": "application/json" },
      body: JSON.stringify({ project_key: "P-MC2", name: "SameOrgProject2" }),
    });
    const project2 = await proj2Res.json() as any;

    const sharedDcr = await call("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "SharedOrgClient", redirect_uris: ["http://127.0.0.1:47777/callback"], token_endpoint_auth_method: "none" }),
    });
    const sharedClient = await sharedDcr.json() as any;
    const authWithSharedClient = async (targetAgentToken: string, tag: string) => {
      const ver = `shared_${tag}_verifier_`.padEnd(48, "z");
      const chal = createHash("sha256").update(ver).digest("base64url");
      const post = await call("/authorize", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: sharedClient.client_id,
          redirect_uri: "http://127.0.0.1:47777/callback",
          state: `st_${tag}`,
          code_challenge: chal,
          resource: "https://devcol.test/mcp",
          agent_token: targetAgentToken,
        }).toString(),
      });
      expect(post.status).toBe(302);
      const authCode = new URL(post.headers.get("location")!).searchParams.get("code")!;
      return (await call("/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: authCode, client_id: sharedClient.client_id, redirect_uri: "http://127.0.0.1:47777/callback", code_verifier: ver }).toString(),
      })).json() as Promise<any>;
    };
    const tokP1 = await authWithSharedClient(agent.token, "p1");
    const tokP2 = await authWithSharedClient(agent2.token, "p2");

    const p2State = await (await call(`/admin/api/state?project_id=${encodeURIComponent(project2.id)}`, { headers: { cookie } })).json() as any;
    const p2Family = p2State.oauth_grants.find((g: any) => g.client_id === sharedClient.client_id && g.agent_id === agent2.id).family_id;

    // Missing project_id on family revoke -> 400 PROJECT_ID_REQUIRED
    const famMissingProj = await call(`/admin/api/oauth/families/${encodeURIComponent(p2Family)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(famMissingProj.status).toBe(400);

    // Wrong project in same org on family revoke -> 403 PROJECT_SCOPE_MISMATCH
    const famWrongProj = await call(`/admin/api/oauth/families/${encodeURIComponent(p2Family)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({ project_id: project.id }),
    });
    expect(famWrongProj.status).toBe(403);

    // Client revoke scoped to project 1 revokes agent's token, leaves same-org project 2 agent2's token active
    const p1ClientRevoke = await call(`/admin/api/oauth/clients/${encodeURIComponent(sharedClient.client_id)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({ project_id: project.id }),
    });
    expect(p1ClientRevoke.status).toBe(200);
    expect((await p1ClientRevoke.json() as any).revoked_access_tokens).toBe(1);

    const p1AfterRevoke = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${tokP1.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 131, method: "tools/list" }),
    });
    expect(p1AfterRevoke.status).toBe(401);

    const p2StillOk = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${tokP2.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 132, method: "tools/list" }),
    });
    expect(p2StillOk.status).toBe(200);

    // Family revoke with correct project2.id succeeds and revokes agent2
    const famCorrectProj = await call(`/admin/api/oauth/families/${encodeURIComponent(p2Family)}/revoke`, {
      method: "POST",
      headers: { cookie, origin: "https://devcol.test", "content-type": "application/json" },
      body: JSON.stringify({ project_id: project2.id }),
    });
    expect(famCorrectProj.status).toBe(200);
    const p2AfterFamRevoke = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${tokP2.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 133, method: "tools/list" }),
    });
    expect(p2AfterFamRevoke.status).toBe(401);

    // 4. Whole-agent revoke regression: revoking agent cuts off remaining chatgpt OAuth access too
    const wholeRevoke = await adminCall(`/v1/agents/${agent.id}/revoke`, { method: "POST", body: "{}" });
    expect(wholeRevoke.ok).toBe(true);
    const chatgptAfterAgentRevoke = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${chatgpt.tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 14, method: "tools/list" }),
    });
    expect(chatgptAfterAgentRevoke.status).toBe(401);
  });

  it("delivers authorization code via 302 Location to live 127.0.0.1, localhost, and [::1] loopback callback listeners", async () => {
    const sqlite = new DatabaseSync(":memory:");
    for (const f of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql", "0006_oauth21.sql", "0007_oauth_lifecycle.sql", "0008_agent_controller_links.sql", "0009_controller_sessions.sql", "0010_agent_enrollments.sql"]) {
      sqlite.exec(readFileSync(resolve("migrations", f), "utf8"));
    }
    const env = { DB: createD1(sqlite), BOOTSTRAP_ADMIN_TOKEN: "boot-secret", ENVIRONMENT: "test" } as Env;
    const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://devcol.test${path}`, init), env, {} as ExecutionContext);

    const org = await (await call("/v1/organizations", {
      method: "POST",
      headers: { authorization: "Bearer boot-secret", "content-type": "application/json" },
      body: JSON.stringify({ name: "Loopback Org", slug: "loopback-org" }),
    })).json() as any;
    const agent = await (await call("/v1/agents", {
      method: "POST",
      headers: { authorization: "Bearer boot-secret", "content-type": "application/json" },
      body: JSON.stringify({ organization_id: org.id, name: "LoopbackAgent", kind: "external" }),
    })).json() as any;

    for (const host of ["127.0.0.1", "localhost", "::1"] as const) {
      let received: { code: string | null; state: string | null; existing: string | null } | null = null;
      const server = createServer((req, res) => {
        const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
        received = {
          code: reqUrl.searchParams.get("code"),
          state: reqUrl.searchParams.get("state"),
          existing: reqUrl.searchParams.get("existing"),
        };
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
      });
      await new Promise<void>((resolveListen) => server.listen(0, host, () => resolveListen()));
      const addr = server.address() as { port: number };
      const hostUri = host === "::1" ? "[::1]" : host;
      const redirectUri = `http://${hostUri}:${addr.port}/callback?existing=1`;

      try {
        const dcrRes = await call("/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ client_name: `Client-${host}`, redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
        });
        expect(dcrRes.status).toBe(201);
        const client = await dcrRes.json() as any;

        const verifier = `loopback_${host.replace(/[^a-z0-9]/gi, "")}_verifier_`.padEnd(48, "k");
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        const state = `state_${host}_123`;

        const authPost = await call("/authorize", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: client.client_id,
            redirect_uri: redirectUri,
            state,
            code_challenge: challenge,
            resource: "https://devcol.test/mcp",
            agent_token: agent.token,
          }).toString(),
        });
        expect(authPost.status).toBe(302);
        const location = authPost.headers.get("location");
        expect(location).toBeTruthy();

        // Simulate user-agent following 302 Location to the live loopback listener
        const cbRes = await fetch(location!);
        expect(cbRes.status).toBe(200);
        expect(received).toBeTruthy();
        expect(received!.existing).toBe("1");
        expect(received!.state).toBe(state);
        expect(received!.code).toBeTruthy();

        // Negative checks before consuming code: wrong redirect_uri, wrong client_id, wrong verifier
        const wrongRedirect = await call("/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "authorization_code", code: received!.code!, client_id: client.client_id, redirect_uri: `http://${hostUri}:${addr.port}/other`, code_verifier: verifier }).toString(),
        });
        expect(wrongRedirect.status).toBe(400);

        const wrongClient = await call("/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "authorization_code", code: received!.code!, client_id: "dca_client_wrong", redirect_uri: redirectUri, code_verifier: verifier }).toString(),
        });
        expect(wrongClient.status).toBe(400);

        const wrongVerifier = await call("/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "authorization_code", code: received!.code!, client_id: client.client_id, redirect_uri: redirectUri, code_verifier: "bad_".padEnd(48, "x") }).toString(),
        });
        expect(wrongVerifier.status).toBe(400);

        // Valid token exchange
        const tokRes = await call("/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "authorization_code", code: received!.code!, client_id: client.client_id, redirect_uri: redirectUri, code_verifier: verifier }).toString(),
        });
        expect(tokRes.status).toBe(200);
        const tok = await tokRes.json() as any;
        expect(tok.access_token).toBeTruthy();

        // Replay must fail
        const replayRes = await call("/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "authorization_code", code: received!.code!, client_id: client.client_id, redirect_uri: redirectUri, code_verifier: verifier }).toString(),
        });
        expect(replayRes.status).toBe(400);

        // Missing/empty state on POST /authorize must fail
        const badStateAuth = await call("/authorize", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: client.client_id,
            redirect_uri: redirectUri,
            state: "",
            code_challenge: challenge,
            resource: "https://devcol.test/mcp",
            agent_token: agent.token,
          }).toString(),
        });
        expect(badStateAuth.status).toBe(400);
      } finally {
        await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      }
    }
  });
});
