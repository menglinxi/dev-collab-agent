import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
  it("supports OAuth 2.1 discovery, DCR, PKCE code exchange (with or without resource on /token), 22 tools, and legacy Agent token", async () => {
    const sqlite = new DatabaseSync(":memory:");
    for (const f of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql", "0006_oauth21.sql", "0007_oauth_lifecycle.sql"]) {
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
    expect(authPost.status).toBe(200);
    const successPage = await authPost.text();
    expect(successPage).toContain("Authorization successful");
    expect(successPage).toContain("Return to ChatGPT now");
    expect(successPage).toContain("meta http-equiv=" + '"refresh"');
    const callbackMatch = successPage.match(/href="(https:\/\/chatgpt\.com[^"]*code=[^"]+)"/);
    expect(callbackMatch).toBeTruthy();
    const loc = new URL(callbackMatch![1].replace(/&amp;/g, "&"));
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

    // 5. MCP tools/list with OAuth access token -> 22 tools with securitySchemes
    const mcpTools = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${tokData.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpTools.status).toBe(200);
    const sseLine = (await mcpTools.text()).split("\n").find((l) => l.startsWith("data: "))!;
    const tools = JSON.parse(sseLine.slice(6)).result.tools;
    expect(tools).toHaveLength(22);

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
    for (const f of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql", "0006_oauth21.sql", "0007_oauth_lifecycle.sql"]) {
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
});
