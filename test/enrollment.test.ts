import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";

function createD1(db: DatabaseSync): D1Database {
  const wrap = (sql: string, params: unknown[] = []) => {
    const bound = params.map((value) => value === undefined ? null : value) as SQLInputValue[];
    return {
      bind(...next: unknown[]) { return wrap(sql, next); },
      async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
        const row = db.prepare(sql).get(...bound) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (column ? row[column] : row) as T;
      },
      async all<T = Record<string, unknown>>() {
        return { results: db.prepare(sql).all(...bound) as T[], success: true, meta: { duration: 0 } };
      },
      async run() {
        const result = db.prepare(sql).run(...bound);
        return { success: true, meta: { changes: Number(result.changes), duration: 0 } };
      },
      async raw() { return []; },
    };
  };
  return {
    prepare: (sql: string) => wrap(sql),
    async batch(statements: D1PreparedStatement[]) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
    async dump() { return new ArrayBuffer(0); },
  } as unknown as D1Database;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const b64url = (value: Buffer) => value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function setupEnv() {
  const db = new DatabaseSync(":memory:");
  for (const file of [
    "0001_init.sql",
    "0002_task_delivery_evidence.sql",
    "0003_agent_retry_policy.sql",
    "0004_agent_sessions.sql",
    "0005_session_handoffs.sql",
    "0006_oauth21.sql",
    "0007_oauth_lifecycle.sql",
    "0008_agent_controller_links.sql",
    "0009_controller_sessions.sql",
    "0010_agent_enrollments.sql",
  ]) {
    db.exec(readFileSync(resolve(process.cwd(), "migrations", file), "utf8"));
  }
  const env: Env = {
    DB: createD1(db),
    BOOTSTRAP_ADMIN_TOKEN: "test-bootstrap-secret",
    ENVIRONMENT: "test",
  };
  return { db, env };
}

async function req(env: Env, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body !== undefined) {
    if (typeof body === "string") {
      init.body = body;
    } else {
      (init.headers as Record<string, string>)["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
  }
  const res = await worker.fetch(new Request(`https://devcol.pavoflow.ai${path}`, init), env, {} as ExecutionContext);
  const text = await res.text();
  let parsed: any = text;
  const sseData = text.split(/\r?\n/).find((line) => line.startsWith("data:"));
  try { parsed = JSON.parse(sseData ? sseData.slice(5).trim() : text); } catch { /* html */ }
  return { status: res.status, headers: res.headers, data: parsed, text };
}

async function issueOAuthToken(env: Env, agentToken: string) {
  const reg = await req(env, "POST", "/register", {
    client_name: "ChatGPT Controller",
    redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  });
  const verifier = "v".repeat(48);
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const form = new URLSearchParams({
    client_id: reg.data.client_id,
    redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
    state: "st-enroll-1",
    code_challenge: challenge,
    resource: "https://devcol.pavoflow.ai/mcp",
    scope: "devcollab offline_access",
    agent_token: agentToken,
  });
  const authRes = await worker.fetch(new Request("https://devcol.pavoflow.ai/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  }), env, {} as ExecutionContext);
  const code = new URL(authRes.headers.get("location")!).searchParams.get("code")!;
  const tok = await req(env, "POST", "/token", new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: reg.data.client_id,
    redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
    code_verifier: verifier,
    resource: "https://devcol.pavoflow.ai/mcp",
  }).toString(), { "content-type": "application/x-www-form-urlencoded" });
  return tok.data.access_token as string;
}

describe("Generic one-time Agent enrollment (/enroll)", () => {
  it("issues one-time invite via Controller OAuth, redeems once at /enroll, grants scoped project access, and pairs with Controller", async () => {
    const { db, env } = setupEnv();
    const adminHeaders = { authorization: `Bearer ${env.BOOTSTRAP_ADMIN_TOKEN}` };
    const orgA = await req(env, "POST", "/v1/organizations", { name: "Org A", slug: "org-a" }, adminHeaders);
    const orgB = await req(env, "POST", "/v1/organizations", { name: "Org B", slug: "org-b" }, adminHeaders);
    const ctrl = await req(env, "POST", "/v1/agents", { organization_id: orgA.data.id, name: "ChatGPT", kind: "architect" }, adminHeaders);
    const outsider = await req(env, "POST", "/v1/agents", { organization_id: orgB.data.id, name: "Outsider" }, adminHeaders);
    const projA = await req(env, "POST", "/v1/projects", { project_key: "P001", name: "Proj A" }, { authorization: `Bearer ${ctrl.data.token}` });
    const projB = await req(env, "POST", "/v1/projects", { project_key: "P002", name: "Proj B" }, { authorization: `Bearer ${outsider.data.token}` });
    expect(projA.status).toBe(201);
    expect(projB.status).toBe(201);
    const oauthAccess = await issueOAuthToken(env, ctrl.data.token);

    // /health/ready reports enrollment_invites ok
    const ready = await req(env, "GET", "/health/ready");
    expect(ready.status).toBe(200);
    expect(ready.data.checks.enrollment_invites).toBe("ok");

    // Create invite via MCP tool using Controller OAuth token
    const mcpInviteRes = await req(env, "POST", "/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "devcollab_create_enrollment_invite",
        arguments: {
          project_id: projA.data.id,
          project_role: "contributor",
          default_agent_name: "Generic-MCP-Client",
          ttl_seconds: 300,
        },
      },
    }, {
      authorization: `Bearer ${oauthAccess}`,
      accept: "application/json, text/event-stream",
    });
    expect(mcpInviteRes.status).toBe(200);
    const invitePayload = JSON.parse(mcpInviteRes.data.result.content[0].text);
    expect(invitePayload.invite_code).toMatch(/^dcenv_/);
    expect(invitePayload.enrollment_url).toContain("/enroll#invite=");
    expect(invitePayload.enrollment_url).not.toContain("?invite=");

    // Public GET /enroll renders no-store HTML form
    const enrollPage = await req(env, "GET", "/enroll");
    expect(enrollPage.status).toBe(200);
    expect(enrollPage.headers.get("cache-control")).toBe("no-store");
    expect(enrollPage.headers.get("referrer-policy")).toBe("no-referrer");
    expect(enrollPage.text).toContain("Enroll Generic DevCollab Agent");

    // Redeem via HTML form once
    const redeemForm = await req(
      env,
      "POST",
      "/enroll",
      new URLSearchParams({ invite_code: invitePayload.invite_code, agent_name: "Codex-Desktop-1" }).toString(),
      { "content-type": "application/x-www-form-urlencoded" },
    );
    expect(redeemForm.status).toBe(201);
    expect(redeemForm.headers.get("cache-control")).toBe("no-store");
    const tokenMatch = redeemForm.text.match(/<code id="issued_token"[^>]*>(dca_[^<]+)<\/code>/);
    expect(tokenMatch?.[1]).toMatch(/^dca_/);
    const issuedToken = tokenMatch![1];

    // Token is never stored in plaintext in DB or audit_events
    const inviteRow = db.prepare("SELECT invite_hash, redeemed_agent_id FROM agent_enrollment_invites WHERE id = ?").get(invitePayload.invite_id) as any;
    expect(inviteRow.invite_hash).toBe(sha256(invitePayload.invite_code));
    expect(inviteRow.invite_hash).not.toBe(invitePayload.invite_code);
    const auditRows = db.prepare("SELECT metadata_json FROM audit_events").all() as Array<{ metadata_json: string }>;
    expect(auditRows.every((row) => !row.metadata_json.includes(issuedToken))).toBe(true);

    // Replay is rejected; token is only shown once
    const replay = await req(env, "POST", "/enroll", { invite_code: invitePayload.invite_code });
    expect(replay.status).toBe(409);
    expect(replay.data.error).toBe("INVITE_ALREADY_REDEEMED");

    // Invalid Bearer returns 401
    const badMcp = await req(env, "POST", "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" }, {
      authorization: "Bearer dca_invalid_token_123",
      accept: "application/json, text/event-stream",
    });
    expect(badMcp.status).toBe(401);

    // Enrolled Agent calls tools/list & devcollab_list_projects & pairs with Controller
    const mcpHeaders = { authorization: `Bearer ${issuedToken}`, accept: "application/json, text/event-stream" };
    const toolsList = await req(env, "POST", "/mcp", { jsonrpc: "2.0", id: 3, method: "tools/list" }, mcpHeaders);
    expect(toolsList.status).toBe(200);
    expect(toolsList.data.result.tools.length).toBe(32);

    const listProjects = await req(env, "POST", "/mcp", {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "devcollab_list_projects", arguments: {} },
    }, mcpHeaders);
    expect(listProjects.status).toBe(200);
    const listedProjects = JSON.parse(listProjects.data.result.content[0].text).projects;
    expect(listedProjects.map((p: any) => p.id)).toEqual([projA.data.id]);

    // Cannot access Org B project
    const forbiddenProj = await req(env, "GET", `/v1/projects/${projB.data.id}`, undefined, {
      authorization: `Bearer ${issuedToken}`,
    });
    expect(forbiddenProj.status).toBe(404);

    // Controller link pairing flow
    const checkLink = await req(env, "POST", "/mcp", {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "devcollab_check_controller_link", arguments: {} },
    }, mcpHeaders);
    const linkData = JSON.parse(checkLink.data.result.content[0].text);
    expect(linkData.status).toBe("needs_approval");

    const approveLink = await req(env, "POST", "/mcp", {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "devcollab_approve_agent_link", arguments: { pairing_code: linkData.pairing_code } },
    }, { authorization: `Bearer ${oauthAccess}`, accept: "application/json, text/event-stream" });
    expect(JSON.parse(approveLink.data.result.content[0].text).status).toBe("connected");
  });

  it("blocks expired, tampered, cross-org, role-escalated, unauthorized, and concurrent double-redemption", async () => {
    const { db, env } = setupEnv();
    const adminHeaders = { authorization: `Bearer ${env.BOOTSTRAP_ADMIN_TOKEN}` };
    const orgA = await req(env, "POST", "/v1/organizations", { name: "Org A", slug: "org-a" }, adminHeaders);
    const orgB = await req(env, "POST", "/v1/organizations", { name: "Org B", slug: "org-b" }, adminHeaders);
    const ownerA = await req(env, "POST", "/v1/agents", { organization_id: orgA.data.id, name: "Owner A" }, adminHeaders);
    const contribA = await req(env, "POST", "/v1/agents", { organization_id: orgA.data.id, name: "Contrib A" }, adminHeaders);
    const maintA = await req(env, "POST", "/v1/agents", { organization_id: orgA.data.id, name: "Maint A" }, adminHeaders);
    const outsiderB = await req(env, "POST", "/v1/agents", { organization_id: orgB.data.id, name: "Outsider B" }, adminHeaders);

    const projA = await req(env, "POST", "/v1/projects", { project_key: "PA", name: "Proj A" }, { authorization: `Bearer ${ownerA.data.token}` });
    const projB = await req(env, "POST", "/v1/projects", { project_key: "PB", name: "Proj B" }, { authorization: `Bearer ${outsiderB.data.token}` });
    expect(projA.status).toBe(201);
    expect(projB.status).toBe(201);

    await req(env, "POST", `/v1/projects/${projA.data.id}/agents`, { agent_id: contribA.data.id, role: "contributor" }, { authorization: `Bearer ${ownerA.data.token}` });
    await req(env, "POST", `/v1/projects/${projA.data.id}/agents`, { agent_id: maintA.data.id, role: "maintainer" }, { authorization: `Bearer ${ownerA.data.token}` });

    // Unauthorized contributor cannot create invite
    const contribCreate = await req(env, "POST", "/v1/enrollment-invites", { project_id: projA.data.id }, { authorization: `Bearer ${contribA.data.token}` });
    expect(contribCreate.status).toBe(403);

    // Cross-org project invite rejected
    const crossOrgCreate = await req(env, "POST", "/v1/enrollment-invites", { project_id: projB.data.id }, { authorization: `Bearer ${ownerA.data.token}` });
    expect(crossOrgCreate.status).toBe(404);

    // Role escalation: owner cannot be invited; maintainer cannot grant maintainer
    const ownerRoleCreate = await req(env, "POST", "/v1/enrollment-invites", { project_id: projA.data.id, project_role: "owner" }, { authorization: `Bearer ${ownerA.data.token}` });
    expect(ownerRoleCreate.status).toBe(400);
    const maintEscalate = await req(env, "POST", "/v1/enrollment-invites", { project_id: projA.data.id, project_role: "maintainer" }, { authorization: `Bearer ${maintA.data.token}` });
    expect(maintEscalate.status).toBe(403);

    // Tampered code rejected
    const tampered = await req(env, "POST", "/enroll", { invite_code: "dcenv_tampered_invalid_code" });
    expect(tampered.status).toBe(404);

    // Expired invite rejected
    const expInvite = await req(env, "POST", "/v1/enrollment-invites", { project_id: projA.data.id }, { authorization: `Bearer ${ownerA.data.token}` });
    expect(expInvite.status).toBe(201);
    db.prepare("UPDATE agent_enrollment_invites SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(expInvite.data.invite_id);
    const expiredRedeem = await req(env, "POST", "/enroll", { invite_code: expInvite.data.invite_code });
    expect(expiredRedeem.status).toBe(409);
    expect(expiredRedeem.data.error).toBe("INVITE_EXPIRED");

    // Concurrent double-redemption allows exactly one success
    const raceInvite = await req(env, "POST", "/v1/enrollment-invites", { project_id: projA.data.id }, { authorization: `Bearer ${ownerA.data.token}` });
    expect(raceInvite.status).toBe(201);
    const [r1, r2] = await Promise.all([
      req(env, "POST", "/enroll", { invite_code: raceInvite.data.invite_code, agent_name: "Race-1" }),
      req(env, "POST", "/enroll", { invite_code: raceInvite.data.invite_code, agent_name: "Race-2" }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
  });
});
