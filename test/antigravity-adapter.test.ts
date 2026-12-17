import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";
import {
  createCheckpointTracker,
  loadCheckpoint,
  loadHandoffState,
  saveCheckpoint,
  verifyCheckpointConsistency,
} from "../packages/antigravity-adapter/checkpoint.mjs";
import { handleSessionStartHook } from "../packages/antigravity-adapter/session-start-hook.mjs";
import { handleStopHook } from "../packages/antigravity-adapter/stop-handoff-hook.mjs";
import { executeClaimedTask } from "../packages/agent-cli/runner-core.mjs";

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

async function setupWorkerAndTask() {
  const sqlite = new DatabaseSync(":memory:");
  for (const f of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql", "0006_oauth21.sql", "0007_oauth_lifecycle.sql", "0008_agent_controller_links.sql", "0009_controller_sessions.sql", "0010_agent_enrollments.sql"]) {
    sqlite.exec(readFileSync(resolve("migrations", f), "utf8"));
  }
  const env: Env = { DB: createD1(sqlite), BOOTSTRAP_ADMIN_TOKEN: "boot-secret", ENVIRONMENT: "test" };
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const callWorker = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("https://devcol.test")) return worker.fetch(new Request(url, init), env, ctx);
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
  return { callWorker, anti, proj, sess, task, claim };
}

describe("Antigravity Host Adapter & Checkpoint", () => {
  it("supports continuous atomic checkpoint updates and recovers from corrupt primary JSON via .bak", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "devcollab-cp-"));
    tempDirs.push(stateDir);

    saveCheckpoint(stateDir, {
      conversation_id: "conv-cp-1",
      server_url: "https://devcol.test",
      project_id: "proj-1",
      session_id: "sess-1",
      task_id: "task-1",
      claim_id: "claim-1",
      stage: "claimed",
      completed: ["task claimed"],
    });
    saveCheckpoint(stateDir, {
      conversation_id: "conv-cp-1",
      server_url: "https://devcol.test",
      project_id: "proj-1",
      session_id: "sess-1",
      task_id: "task-1",
      claim_id: "claim-1",
      stage: "in_progress",
      completed: ["task claimed", "status IN_PROGRESS"],
    });

    const primaryPath = join(stateDir, "checkpoint-conv-cp-1.json");
    const bakPath = `${primaryPath}.bak`;
    expect(existsSync(bakPath)).toBe(true);

    // Corrupt primary JSON (e.g. abrupt disk truncation) -> must recover valid .bak
    writeFileSync(primaryPath, "{corrupt-json", "utf8");
    const recovered = loadCheckpoint(stateDir, "conv-cp-1");
    expect(recovered).not.toBeNull();
    expect(recovered.stage).toBe("claimed");
    expect(recovered.task_id).toBe("task-1");
  });

  it("recovers without duplicate CreateConversation when process crashes right after CreateConversation succeeds", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "devcollab-crash-"));
    tempDirs.push(stateDir);
    const { callWorker, anti, proj, sess, task, claim } = await setupWorkerAndTask();

    saveCheckpoint(stateDir, {
      conversation_id: "conv-crash-1",
      server_url: "https://devcol.test",
      project_id: proj.id,
      session_id: sess.id,
      task_id: task.id,
      claim_id: claim.task.claim_id,
      goal: "Crash recovery test",
      stage: "in_progress",
      git: { branch: "feat/session-isolation-v1", commit: "aab9a4a4e0bc9ec0a199e782813db44b5192ec8c", working_tree_clean: true, status_summary: "clean" },
      next_action: "finish task",
    });

    let createCalls = 0;
    let listCalls = 0;
    const createdByTag = new Map<string, string>();
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.startsWith("https://devcol.test")) return callWorker(url, init);
      const body = JSON.parse(String(init?.body || "{}"));
      if (url.endsWith("/ListConversations")) {
        listCalls++;
        const tag = body.tags?.[0];
        const existingId = tag ? createdByTag.get(tag) : null;
        return new Response(JSON.stringify({ conversations: existingId ? [{ id: existingId }] : [] }), { status: 200 });
      }
      if (url.endsWith("/CreateConversation")) {
        createCalls++;
        const newId = `conv-created-${createCalls}`;
        for (const t of body.tags || []) createdByTag.set(t, newId);
        return new Response(JSON.stringify({ conversation: { id: newId } }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    // Simulate crash after CreateConversation succeeds on server, before local state is persisted
    await expect(
      handleStopHook({
        payload: { conversationId: "conv-crash-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED" },
        env: { DEVCOLLAB_TOKEN: anti.token, ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:65037", ANTIGRAVITY_CSRF_TOKEN: "csrf-123" },
        stateDir,
        fetchImpl: mockFetch,
        logger: { error() {} } as unknown as Console,
        simulateCrashAfterCreateConversation: true,
      })
    ).rejects.toThrow("SIMULATED_CRASH_BEFORE_STATE_PERSIST");

    expect(createCalls).toBe(1);
    const midState = loadHandoffState(stateDir, "conv-crash-1");
    expect(midState.state).toBe("conversation_creation_pending");

    // Recovery run must find conv-created-1 via ListConversations and NOT call CreateConversation again
    const recovered = await handleStopHook({
      payload: { conversationId: "conv-crash-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED" },
      env: { DEVCOLLAB_TOKEN: anti.token, ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:65037", ANTIGRAVITY_CSRF_TOKEN: "csrf-123" },
      stateDir,
      fetchImpl: mockFetch,
      logger: { error() {} } as unknown as Console,
    }) as Record<string, any>;

    expect(recovered.action).toBe("handed_off");
    expect(recovered.to_conversation_id).toBe("conv-created-1");
    expect(createCalls).toBe(1);
    expect(listCalls).toBeGreaterThanOrEqual(2);
  });

  it("handles concurrent duplicate Stop events without creating duplicate successor conversations", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "devcollab-concurrent-stop-"));
    tempDirs.push(stateDir);
    const { callWorker, anti, proj, sess, task, claim } = await setupWorkerAndTask();

    saveCheckpoint(stateDir, {
      conversation_id: "conv-race-1",
      server_url: "https://devcol.test",
      project_id: proj.id,
      session_id: sess.id,
      task_id: task.id,
      claim_id: claim.task.claim_id,
      goal: "Concurrent stop test",
      stage: "in_progress",
      git: { branch: "feat/session-isolation-v1", commit: "aab9a4a4e0bc9ec0a199e782813db44b5192ec8c", working_tree_clean: true, status_summary: "clean" },
    });

    let createCalls = 0;
    const logs: string[] = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.startsWith("https://devcol.test")) return callWorker(url, init);
      if (url.endsWith("/ListConversations")) {
        return new Response(JSON.stringify({ conversations: [] }), { status: 200 });
      }
      if (url.endsWith("/CreateConversation")) {
        createCalls++;
        await new Promise((r) => setTimeout(r, 30));
        return new Response(JSON.stringify({ conversation: { id: "conv-race-succ-1" } }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const [r1, r2] = await Promise.all([
      handleStopHook({
        payload: { conversationId: "conv-race-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED" },
        env: { DEVCOLLAB_TOKEN: anti.token, ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:65037", ANTIGRAVITY_CSRF_TOKEN: "csrf-secret-xyz" },
        stateDir,
        fetchImpl: mockFetch,
        logger: { error: (m: string) => logs.push(m) } as unknown as Console,
      }),
      handleStopHook({
        payload: { conversationId: "conv-race-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED" },
        env: { DEVCOLLAB_TOKEN: anti.token, ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:65037", ANTIGRAVITY_CSRF_TOKEN: "csrf-secret-xyz" },
        stateDir,
        fetchImpl: mockFetch,
        logger: { error: (m: string) => logs.push(m) } as unknown as Console,
      }),
    ]);

    expect(createCalls).toBe(1);
    const actions = [r1.action, r2.action].sort();
    expect(actions).toEqual(["handed_off", "skipped_duplicate"]);
    expect(logs.join("\n")).not.toContain(anti.token);
    expect(logs.join("\n")).not.toContain("csrf-secret-xyz");
  });

  it("verifies SessionStart recovery consistency and validates real .agents/hooks.json commands", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "devcollab-start-"));
    tempDirs.push(stateDir);

    const cp = saveCheckpoint(stateDir, {
      conversation_id: "conv-succ-9",
      server_url: "https://devcol.test",
      project_id: "proj-9",
      session_id: "sess-9",
      task_id: "task-9",
      claim_id: "claim-9",
      handoff_id: "handoff-9",
      git: { branch: "feat/session-isolation-v1", commit: "aab9a4a", working_tree_clean: true, status_summary: "clean" },
      next_action: "continue work",
    });

    expect(verifyCheckpointConsistency(cp, { task_id: "task-9", session_id: "sess-9", claim_id: "claim-9", branch: "feat/session-isolation-v1" }).ok).toBe(true);
    const mismatch = verifyCheckpointConsistency(cp, { branch: "main" });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.mismatches[0]).toContain("git.branch mismatch");

    const okOut = handleSessionStartHook({
      payload: { conversationId: "conv-succ-9" },
      stateDir,
      expected: { task_id: "task-9", session_id: "sess-9", claim_id: "claim-9", branch: "feat/session-isolation-v1" },
    });
    expect(okOut.additionalContext).toContain("一致性校验通过");

    // Verify .agents/hooks.json commands run cleanly from .agents/ CWD and emit valid JSON on stdout
    const hooksConfig = JSON.parse(readFileSync(resolve(".agents/hooks.json"), "utf8"));
    const stopCmd = hooksConfig["devcollab-stop-handoff"].Stop[0].command;
    const startCmd = hooksConfig["devcollab-session-start"].SessionStart[0].command;
    expect(stopCmd).toBe("node ../packages/antigravity-adapter/stop-handoff-hook.mjs");
    expect(startCmd).toBe("node ../packages/antigravity-adapter/session-start-hook.mjs");

    const agentsDir = resolve(".agents");
    const stopStdout = execFileSync("node", ["../packages/antigravity-adapter/stop-handoff-hook.mjs"], {
      cwd: agentsDir,
      input: JSON.stringify({ conversationId: "non-existent", terminationReason: "NO_TOOL_CALL" }),
      encoding: "utf8",
    });
    expect(() => JSON.parse(stopStdout)).not.toThrow();
    expect(JSON.parse(stopStdout)).toEqual({});

    const startStdout = execFileSync("node", ["../packages/antigravity-adapter/session-start-hook.mjs"], {
      cwd: agentsDir,
      input: JSON.stringify({ conversationId: "non-existent" }),
      encoding: "utf8",
    });
    expect(() => JSON.parse(startStdout)).not.toThrow();
    expect(JSON.parse(startStdout)).toEqual({});
  });

  it("P1-1: transitions to retry_required on unreadable token file or handoff network failure without breaking hook JSON output", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "devcollab-p1-1-"));
    tempDirs.push(stateDir);

    saveCheckpoint(stateDir, {
      conversation_id: "conv-p1-1",
      server_url: "https://devcol.test",
      project_id: "proj-1",
      session_id: "sess-1",
      task_id: "task-1",
      claim_id: "claim-1",
      token_env_file: join(stateDir, "missing-token.env"),
    });

    const missingTokRes = await handleStopHook({
      payload: { conversationId: "conv-p1-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED" },
      env: {},
      stateDir,
      logger: { error() {} } as unknown as Console,
    });
    expect(missingTokRes.action).toBe("retry_pending");
    expect(missingTokRes.error).toBe("MISSING_OR_UNREADABLE_DEVCOLLAB_TOKEN");
    expect(loadHandoffState(stateDir, "conv-p1-1").state).toBe("retry_required");

    const netErrRes = await handleStopHook({
      payload: { conversationId: "conv-p1-1", terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED" },
      env: { DEVCOLLAB_TOKEN: "dca_test_token_123456" },
      stateDir,
      fetchImpl: async () => { throw new Error("ECONNRESET"); },
      logger: { error() {} } as unknown as Console,
    });
    expect(netErrRes.action).toBe("retry_pending");
    expect(netErrRes.error).toBe("HANDOFF_API_NETWORK_ERROR");
    expect(loadHandoffState(stateDir, "conv-p1-1").state).toBe("retry_required");
  });

  it("P1-2: aborts execution and blocks handoff when checkpoint persistence fails", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "devcollab-p1-2-"));
    tempDirs.push(stateDir);

    const tracker = createCheckpointTracker({
      stateDir,
      repoDir: process.cwd(),
      serverUrl: "https://devcol.test",
      projectId: "proj-1",
      sessionId: "sess-1",
      conversationId: "conv-p1-2",
      task: { id: "task-1", claim_id: "claim-1", title: "Test" },
      captureGitFn: () => ({ branch: "feat/session-isolation-v1", commit: "abc", working_tree_clean: true, status_summary: "clean" }),
      saveFn: () => { throw new Error("ENOSPC: disk full"); },
    });

    expect(() => tracker.update({ stage: "in_progress" })).toThrow("CHECKPOINT_PERSISTENCE_FAILED");
    expect(tracker.isFailed()).toBe(true);
  });

  it("P2: runner aborts and never calls /report or /handoff when checkpoint save fails mid-task", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "devcollab-p2-runner-"));
    tempDirs.push(stateDir);
    const { callWorker, anti, proj, sess, claim } = await setupWorkerAndTask();

    const apiCalls: Array<{ method: string; path: string; payload?: unknown }> = [];
    const runnerApi = async (path: string, method = "GET", payload?: unknown) => {
      apiCalls.push({ method, path, payload });
      const res = await callWorker(`https://devcol.test${path}`, {
        method,
        headers: { authorization: `Bearer ${anti.token}`, ...(payload ? { "content-type": "application/json" } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const data = await res.json().catch(() => ({})) as Record<string, any>;
      if (!res.ok) throw new Error(data.error || `HTTP_${res.status}`);
      return data;
    };

    let saveCount = 0;
    let executorReachedDelivery = false;
    const result = await executeClaimedTask(claim.task, {
      api: runnerApi,
      server: "https://devcol.test",
      token: anti.token,
      project: proj.id,
      sessionId: sess.id,
      stateDir,
      repoDir: process.cwd(),
      saveCheckpointFn: (dir: string, cp: any) => {
        saveCount++;
        // Allow initial 'claimed' and 'in_progress' saves, then fail mid-task
        if (saveCount >= 3) throw new Error("ENOSPC: disk full");
        return saveCheckpoint(dir, cp);
      },
      executeTask: async (_t: any, ctx: any) => {
        ctx.saveCheckpoint({ stage: "step_2", completed: ["step 1"] });
        // Must throw above and never reach handoff or delivery below
        await ctx.requestContextHandoff({ used_tokens: 180, window_tokens: 200, packet: { ok: true } });
        executorReachedDelivery = true;
        return {
          result_sha: "a".repeat(40),
          commit_url: `https://github.com/menglinxi/dev-collab-agent/commit/${"a".repeat(40)}`,
        };
      },
    });

    expect(result.status).toBe("failed");
    expect(result.reason).toContain("CHECKPOINT_PERSISTENCE_FAILED");
    expect(executorReachedDelivery).toBe(false);
    expect(apiCalls.some((c) => c.path.endsWith("/report"))).toBe(false);
    expect(apiCalls.some((c) => c.path.endsWith("/handoff"))).toBe(false);
    expect(apiCalls.some((c) => c.path.endsWith("/status") && (c.payload as any)?.status === "FAILED")).toBe(true);
  });
});
