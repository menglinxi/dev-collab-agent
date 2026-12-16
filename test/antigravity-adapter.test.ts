import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";
import { loadCheckpoint, loadHandoffState, saveCheckpoint } from "../packages/antigravity-adapter/checkpoint.mjs";
import { handleSessionStartHook } from "../packages/antigravity-adapter/session-start-hook.mjs";
import { handleStopHook } from "../packages/antigravity-adapter/stop-handoff-hook.mjs";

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

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("Antigravity Host Adapter & Checkpoint", () => {
  it("persists checkpoints, handles MAX_TOKEN_BUDGET_EXCEEDED handoff, retries failed CreateConversation, and is idempotent", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "devcollab-adapter-"));
    tempDirs.push(stateDir);

    const sqlite = new DatabaseSync(":memory:");
    for (const f of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql"]) {
      sqlite.exec(readFileSync(resolve("migrations", f), "utf8"));
    }
    const env: Env = { DB: createD1(sqlite), BOOTSTRAP_ADMIN_TOKEN: "boot-secret", ENVIRONMENT: "test" };
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const callWorker = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://devcol.test")) {
        return worker.fetch(new Request(url, init), env, ctx);
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const api = async (method: string, path: string, token: string, body?: unknown) => {
      const res = await callWorker(`https://devcol.test${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return res.json() as Promise<Record<string, any>>;
    };

    const org = await api("POST", "/v1/organizations", "boot-secret", { name: "Org", slug: "org" });
    const gpt = await api("POST", "/v1/agents", "boot-secret", { organization_id: org.id, name: "ChatGPT" });
    const anti = await api("POST", "/v1/agents", "boot-secret", { organization_id: org.id, name: "Antigravity" });
    const proj = await api("POST", "/v1/projects", gpt.token, { project_key: "P006", name: "DevCollab" });
    await api("POST", `/v1/projects/${proj.id}/agents`, gpt.token, { agent_id: anti.id, role: "contributor" });
    const sess = await api("POST", "/v1/sessions", anti.token, { project_id: proj.id, label: "conv-1" });
    const task = await api("POST", `/v1/projects/${proj.id}/tasks`, gpt.token, { task_key: "T-1", title: "Adapter test", assigned_agent_id: anti.id });
    const claim = await api("POST", "/v1/tasks/claim", anti.token, { project_id: proj.id, session_id: sess.id });

    saveCheckpoint(stateDir, {
      conversation_id: "conv-old-1",
      server_url: "https://devcol.test",
      project_id: proj.id,
      session_id: sess.id,
      task_id: task.id,
      claim_id: claim.task.claim_id,
      goal: "Finish V1 adapter",
      stage: "implementing",
      completed: ["created checkpoint"],
      pending: ["push commit"],
      decisions_and_constraints: ["no production changes"],
      git: { branch: "feat/session-isolation-v1", commit: "8dc2a814504e5ebc4b6e8cec1a4e1c9853d8c37f", working_tree_clean: true, status_summary: "clean" },
      tests: { command: "npm test", status: "passed", summary: "4 passed" },
      next_action: "push commit and submit REVIEW",
    });

    // Non-budget Stop is ignored
    const ignored = await handleStopHook({
      payload: { conversationId: "conv-old-1", terminationReason: "NO_TOOL_CALL" },
      stateDir,
      logger: { error() {} } as unknown as Console,
    });
    expect(ignored.action).toBe("ignored");

    // 1st attempt: CreateConversation fails with 503 -> handoff is persisted for safe retry
    let createCalls = 0;
    const logs: string[] = [];
    const mockFetchFailFirst = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.startsWith("https://devcol.test")) return callWorker(url, init);
      createCalls++;
      if (createCalls === 1) {
        return new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });
      }
      const reqBody = JSON.parse(String(init?.body || "{}"));
      expect(reqBody.prompt[0].text).toContain("Handoff ID:");
      expect(reqBody.prompt[0].text).toContain("New Claim ID:");
      return new Response(JSON.stringify({ conversation: { id: "conv-new-2" } }), { status: 200 });
    };

    const firstTry = await handleStopHook({
      payload: { conversationId: "conv-old-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED", executionNum: 10 },
      env: { DEVCOLLAB_TOKEN: anti.token, ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:65037", ANTIGRAVITY_CSRF_TOKEN: "csrf-secret-value" },
      stateDir,
      fetchImpl: mockFetchFailFirst,
      logger: { error: (m: string) => logs.push(m) } as unknown as Console,
    });
    expect(firstTry.action).toBe("retry_pending");
    const savedState = loadHandoffState(stateDir, "conv-old-1");
    expect(savedState.handoff_completed).toBe(false);
    expect(savedState.handoff_id).toBeTruthy();

    // 2nd attempt (retry): skips /handoff, succeeds CreateConversation
    const retryRes = await handleStopHook({
      payload: { conversationId: "conv-old-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED", executionNum: 10 },
      env: { DEVCOLLAB_TOKEN: anti.token, ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:65037", ANTIGRAVITY_CSRF_TOKEN: "csrf-secret-value" },
      stateDir,
      fetchImpl: mockFetchFailFirst,
      logger: { error: (m: string) => logs.push(m) } as unknown as Console,
    }) as Record<string, any>;
    expect(retryRes.action).toBe("handed_off");
    expect(retryRes.to_conversation_id).toBe("conv-new-2");
    expect(createCalls).toBe(2);

    // 3rd attempt (duplicate Stop): idempotent skip, no extra CreateConversation
    const dupRes = await handleStopHook({
      payload: { conversationId: "conv-old-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED", executionNum: 10 },
      env: { DEVCOLLAB_TOKEN: anti.token, ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:65037", ANTIGRAVITY_CSRF_TOKEN: "csrf-secret-value" },
      stateDir,
      fetchImpl: mockFetchFailFirst,
      logger: { error: (m: string) => logs.push(m) } as unknown as Console,
    });
    expect(dupRes.action).toBe("skipped_duplicate");
    expect(createCalls).toBe(2);

    // New conversation checkpoint & SessionStart hook
    const newCp = loadCheckpoint(stateDir, "conv-new-2");
    expect(newCp.session_id).toBe(savedState.to_session_id);
    expect(newCp.claim_id).toBe(savedState.new_claim_id);
    const startOut = handleSessionStartHook({ payload: { conversationId: "conv-new-2" }, stateDir });
    expect(startOut.additionalContext).toContain(savedState.to_session_id);
    expect(startOut.additionalContext).toContain(savedState.handoff_id);

    // Logs must never contain raw token or CSRF secret
    const joinedLogs = logs.join("\n");
    expect(joinedLogs).not.toContain(anti.token);
    expect(joinedLogs).not.toContain("csrf-secret-value");
  });
});
