import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { normalizeClientIp } from "../src/public-enrollment";

function createD1(db: DatabaseSync): D1Database {
  let batchTail = Promise.resolve();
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
      let release!: () => void;
      const previous = batchTail;
      batchTail = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      db.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      } finally {
        release();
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

function setup() {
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
    "0011_public_enrollment_quota.sql",
  ]) {
    db.exec(readFileSync(resolve(process.cwd(), "migrations", file), "utf8"));
  }
  const env: Env = {
    DB: createD1(db),
    BOOTSTRAP_ADMIN_TOKEN: "test-bootstrap-secret",
    ENVIRONMENT: "test",
    TURNSTILE_SITE_KEY: "test-site-key",
    TURNSTILE_SECRET_KEY: "test-secret-key",
    IP_HASH_SECRET: "test-ip-hmac-secret",
  };
  return { db, env };
}

async function enroll(env: Env, ip = "203.0.113.8", token = crypto.randomUUID(), userAgent = "test-agent") {
  return worker.fetch(new Request("https://devcol.pavoflow.ai/api/public-enrollment", {
    method: "POST",
    headers: {
      origin: "https://devcol.pavoflow.ai",
      "content-type": "application/json",
      "cf-connecting-ip": ip,
      "user-agent": userAgent,
    },
    body: JSON.stringify({ turnstile_token: token, agent_name: "Test Owner" }),
  }), env, {} as ExecutionContext);
}

afterEach(() => vi.unstubAllGlobals());

describe("public self-enrollment", () => {
  it("normalizes IPv6 by /64 and rejects malformed client IP values", () => {
    expect(normalizeClientIp("2001:db8:abcd:12::1")).toBe(normalizeClientIp("2001:db8:abcd:12:ffff::99"));
    expect(normalizeClientIp("2001:db8:abcd:13::1")).not.toBe(normalizeClientIp("2001:db8:abcd:12::1"));
    expect(normalizeClientIp("203.0.113.8")).toBe("v4:203.0.113.8");
    expect(normalizeClientIp("not-an-ip")).toBeNull();
  });

  it("creates an isolated organization and Owner Agent after valid Turnstile verification", async () => {
    const { db, env } = setup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      success: true, hostname: "devcol.pavoflow.ai", action: "devcollab_enroll",
    }), { status: 200, headers: { "content-type": "application/json" } })));

    db.prepare("INSERT INTO organizations (id,name,slug) VALUES (?,?,?)").run("existing-org", "Existing", "existing");
    db.prepare("INSERT INTO agents (id,organization_id,name,kind,token_hash) VALUES (?,?,?,?,?)")
      .run("existing-owner", "existing-org", "Existing Owner", "owner", sha256("existing-agent-token"));
    db.prepare("INSERT INTO projects (id,organization_id,project_key,name) VALUES (?,?,?,?)")
      .run("existing-project", "existing-org", "EXIST", "Existing Private Project");
    db.prepare("INSERT INTO project_agents (project_id,agent_id,role) VALUES (?,?,?)")
      .run("existing-project", "existing-owner", "owner");
    const response = await enroll(env);
    expect(response.status).toBe(201);
    const data = await response.json() as any;
    expect(data.token).toMatch(/^dca_[A-Za-z0-9_-]{40,}$/);
    expect(data.organization_id).not.toBe("existing-org");
    expect(data.mcp_url).toBe("https://devcol.pavoflow.ai/mcp");

    const organization = db.prepare("SELECT id,slug FROM organizations WHERE id=?").get(data.organization_id) as any;
    const agent = db.prepare("SELECT id,organization_id,name,kind,token_hash FROM agents WHERE id=?").get(data.agent_id) as any;
    expect(organization.slug).toMatch(/^public-/);
    expect(agent.organization_id).toBe(data.organization_id);
    expect(agent.name).toBe("Test Owner");
    expect(agent.kind).toBe("owner");
    expect(agent.token_hash).toBe(sha256(data.token));
    expect(agent.token_hash).not.toContain(data.token);
    const audit = db.prepare("SELECT metadata_json FROM audit_events WHERE resource_id=?").get(data.agent_id) as any;
    expect(audit.metadata_json).not.toContain(data.token);

    const mcpHeaders = { authorization: `Bearer ${data.token}`, accept: "application/json, text/event-stream" };
    const toolsResponse = await worker.fetch(new Request("https://devcol.pavoflow.ai/mcp", {
      method: "POST", headers: { ...mcpHeaders, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }), env, {} as ExecutionContext);
    expect(toolsResponse.status).toBe(200);
    const toolsText = await toolsResponse.text();
    const toolsData = JSON.parse(toolsText.split(/\r?\n/).find((line) => line.startsWith("data:"))!.slice(5).trim());
    expect(toolsData.result.tools.some((tool: any) => tool.name === "devcollab_create_project")).toBe(true);

    const projectsResponse = await worker.fetch(new Request("https://devcol.pavoflow.ai/mcp", {
      method: "POST", headers: { ...mcpHeaders, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: {
        name: "devcollab_list_projects", arguments: {},
      } }),
    }), env, {} as ExecutionContext);
    const projectsText = await projectsResponse.text();
    const projectsData = JSON.parse(projectsText.split(/\\r?\\n/).find((line) => line.startsWith("data:"))!.slice(5).trim());
    expect(JSON.parse(projectsData.result.content[0].text).projects).toEqual([]);

    const projectResponse = await worker.fetch(new Request("https://devcol.pavoflow.ai/mcp", {
      method: "POST", headers: { ...mcpHeaders, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: {
        name: "devcollab_create_project",
        arguments: { project_key: "SELF01", name: "My Independent Project" },
      } }),
    }), env, {} as ExecutionContext);
    expect(projectResponse.status).toBe(200);
    const projectText = await projectResponse.text();
    const projectData = JSON.parse(projectText.split(/\r?\n/).find((line) => line.startsWith("data:"))!.slice(5).trim());
    const createdProject = JSON.parse(projectData.result.content[0].text);
    expect(createdProject.name).toBe("My Independent Project");
    const projectRow = db.prepare("SELECT organization_id FROM projects WHERE id=?").get(createdProject.id) as any;
    const projectOwner = db.prepare("SELECT role FROM project_agents WHERE project_id=? AND agent_id=?").get(createdProject.id, data.agent_id) as any;
    expect(projectRow.organization_id).toBe(data.organization_id);
    expect(projectOwner.role).toBe("owner");
  });

  it("fails closed for missing, invalid, replayed, wrong-action and wrong-hostname Turnstile results", async () => {
    const { env } = setup();
    const usedTokens = new Set<string>();
    const verify = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const form = new URLSearchParams(String(init?.body || ""));
      const token = form.get("response") || "";
      if (usedTokens.has(token)) return new Response(JSON.stringify({ success: false, "error-codes": ["timeout-or-duplicate"] }), { status: 200 });
      usedTokens.add(token);
      const result = token === "bad"
        ? { success: false, hostname: "devcol.pavoflow.ai", action: "devcollab_enroll" }
        : token === "wrong-action"
          ? { success: true, hostname: "devcol.pavoflow.ai", action: "login" }
          : token === "wrong-host"
            ? { success: true, hostname: "evil.example", action: "devcollab_enroll" }
            : { success: true, hostname: "devcol.pavoflow.ai", action: "devcollab_enroll" };
      return new Response(JSON.stringify(result), { status: 200 });
    });
    vi.stubGlobal("fetch", verify);

    const firstUse = await enroll(env, "203.0.113.9", "single-use-token");
    expect(firstUse.status).toBe(201);
    const replay = await enroll(env, "203.0.113.9", "single-use-token");
    expect(replay.status).toBe(403);

    for (const token of ["bad", "wrong-action", "wrong-host"]) {
      const response = await enroll(env, "203.0.113.9", token);
      expect(response.status).toBe(403);
    }
    const missing = await worker.fetch(new Request("https://devcol.pavoflow.ai/api/public-enrollment", {
      method: "POST", headers: { origin: "https://devcol.pavoflow.ai", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify({}),
    }), env, {} as ExecutionContext);
    expect(missing.status).toBe(400);
    expect(verify).toHaveBeenCalledTimes(5);
  });

  it("enforces ten successful issuances per IP/day across user agents, but isolates different IPs", async () => {
    const { db, env } = setup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      success: true, hostname: "devcol.pavoflow.ai", action: "devcollab_enroll",
    }), { status: 200 })));

    for (let i = 0; i < 10; i++) {
      const response = await enroll(env, "203.0.113.10", `valid-${i}`, `agent-${i}`);
      expect(response.status).toBe(201);
    }
    const denied = await enroll(env, "203.0.113.10", "valid-11", "different-agent");
    expect(denied.status).toBe(429);
    const allowedOtherIp = await enroll(env, "203.0.113.11", "valid-other-ip");
    expect(allowedOtherIp.status).toBe(201);

    const ipv6First = await enroll(env, "2001:db8:abcd:12::1", "ipv6-first");
    const ipv6Second = await enroll(env, "2001:db8:abcd:12:ffff::99", "ipv6-second");
    expect(ipv6First.status).toBe(201);
    expect(ipv6Second.status).toBe(201);

    const counts = db.prepare("SELECT successful_count FROM public_enrollment_daily_quotas ORDER BY ip_hash").all() as any[];
    expect(counts.map((row) => row.successful_count).sort((a, b) => a - b)).toEqual([1, 2, 10]);
    const rows = db.prepare("SELECT ip_hash FROM public_enrollment_daily_quotas").all() as Array<{ip_hash:string}>;
    expect(rows.every((row) => !row.ip_hash.includes("203.0.113."))).toBe(true);
  });


  it("keeps concurrent successful issuance at or below ten for one IP", async () => {
    const { db, env } = setup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      success: true, hostname: "devcol.pavoflow.ai", action: "devcollab_enroll",
    }), { status: 200 })));
    const responses = await Promise.all(Array.from({ length: 16 }, (_, i) =>
      enroll(env, "203.0.113.30", `parallel-${i}`, `ua-${i}`),
    ));
    expect(responses.filter((response) => response.status === 201)).toHaveLength(10);
    expect(responses.filter((response) => response.status === 429)).toHaveLength(6);
    const quota = db.prepare("SELECT successful_count FROM public_enrollment_daily_quotas").get() as any;
    expect(quota.successful_count).toBe(10);
    expect(db.prepare("SELECT COUNT(*) AS count FROM organizations").get() as any).toMatchObject({ count: 10 });
  });

  it("does not permit cross-origin requests and never returns a previously issued token on GET", async () => {
    const { env } = setup();
    const crossOrigin = await worker.fetch(new Request("https://devcol.pavoflow.ai/api/public-enrollment", {
      method: "POST",
      headers: { origin: "https://attacker.example", "content-type": "application/json", "cf-connecting-ip": "203.0.113.20" },
      body: JSON.stringify({ turnstile_token: "x" }),
    }), env, {} as ExecutionContext);
    expect(crossOrigin.status).toBe(403);

    const missingIp = await worker.fetch(new Request("https://devcol.pavoflow.ai/api/public-enrollment", {
      method: "POST", headers: { origin: "https://devcol.pavoflow.ai", "content-type": "application/json" },
      body: JSON.stringify({ turnstile_token: "x" }),
    }), env, {} as ExecutionContext);
    expect(missingIp.status).toBe(400);
    const get = await worker.fetch(new Request("https://devcol.pavoflow.ai/api/public-enrollment"), env, {} as ExecutionContext);
    expect(get.status).toBe(405);
  });

  it("rejects requests when server-side secrets are not configured", async () => {
    const { env } = setup();
    env.TURNSTILE_SECRET_KEY = "";
    const response = await enroll(env);
    expect(response.status).toBe(503);
  });

  it("keeps public token issuance out of the URL and local browser storage", async () => {
    const { env } = setup();
    const response = await worker.fetch(new Request("https://devcol.pavoflow.ai/"), env, {} as ExecutionContext);
    const page = await response.text();
    expect(page).toContain('id="public-enroll"');
    expect(page).toContain("/api/public-enrollment");
    expect(page).toContain("turnstile");
    expect(page).not.toContain("localStorage");
    expect(page).not.toContain("sessionStorage");
    expect(page).not.toContain("token=");
  });
});
