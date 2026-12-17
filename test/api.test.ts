import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";

function createD1FromSqlite(db: DatabaseSync): D1Database {
  const wrap = (sql: string, params: unknown[] = []) => {
    const bindParams = params.map((v) => (v === undefined ? null : v)) as SQLInputValue[];
    return {
      bind(...next: unknown[]) {
        return wrap(sql, next);
      },
      async first<T = Record<string, unknown>>(col?: string): Promise<T | null> {
        const stmt = db.prepare(sql);
        const row = stmt.get(...bindParams) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (col ? row[col] : row) as T;
      },
      async all<T = Record<string, unknown>>() {
        const stmt = db.prepare(sql);
        const results = stmt.all(...bindParams) as T[];
        return { results, success: true, meta: { duration: 0 } };
      },
      async run() {
        const stmt = db.prepare(sql);
        const res = stmt.run(...bindParams);
        return { success: true, meta: { changes: Number(res.changes), duration: 0 } };
      },
      async raw() {
        return [];
      },
    };
  };

  return {
    prepare: (sql: string) => wrap(sql),
    async batch(statements: D1PreparedStatement[]) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const s of statements) {
          results.push(await s.run());
        }
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}

function createTestContext() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of ["0001_init.sql", "0002_task_delivery_evidence.sql", "0003_agent_retry_policy.sql", "0004_agent_sessions.sql", "0005_session_handoffs.sql"]) {
    sqlite.exec(readFileSync(resolve("migrations", file), "utf8"));
  }
  const env: Env = {
    DB: createD1FromSqlite(sqlite),
    BOOTSTRAP_ADMIN_TOKEN: "test-bootstrap-secret",
    ENVIRONMENT: "test",
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const sessionByToken = new Map<string, string>();
  async function api(method: string, path: string, token?: string, body?: unknown) {
    if (token && body && typeof body === "object" && !Array.isArray(body) &&
        (path === "/v1/tasks/claim" || /^\/v1\/tasks\/[^/]+\/(status|lease|report)$/.test(path))) {
      body = { ...(body as Record<string, unknown>), session_id: (body as Record<string, unknown>).session_id ?? sessionByToken.get(token) };
    }
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await worker.fetch(
      new Request(`https://devcol.test${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      env,
      ctx
    );
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data: data as Record<string, any> };
  }
  return { sqlite, api, sessionByToken };
}

describe("P006 V1.0 API integration tests", () => {
  it("enforces concurrent claim, lease renewal, expired claim fencing, retry policy, strict commit URL, reviewer gate, and cross-org isolation", async () => {
    const { sqlite, api, sessionByToken } = createTestContext();
    const BOOTSTRAP = "test-bootstrap-secret";

    // Bootstrap Org A + ChatGPT (owner) + Antigravity (contributor) + Reviewer + Reader
    const orgA = await api("POST", "/v1/organizations", BOOTSTRAP, { name: "Org A", slug: "org-a" });
    expect(orgA.status).toBe(201);

    const gpt = await api("POST", "/v1/agents", BOOTSTRAP, { organization_id: orgA.data.id, name: "ChatGPT", kind: "architect" });
    const anti = await api("POST", "/v1/agents", BOOTSTRAP, { organization_id: orgA.data.id, name: "Antigravity", kind: "engineer" });
    const reviewer = await api("POST", "/v1/agents", BOOTSTRAP, { organization_id: orgA.data.id, name: "Reviewer", kind: "reviewer" });
    const reader = await api("POST", "/v1/agents", BOOTSTRAP, { organization_id: orgA.data.id, name: "Reader", kind: "reader" });

    const proj = await api("POST", "/v1/projects", gpt.data.token, { project_key: "P006", name: "DevCollab" });
    expect(proj.status).toBe(201);
    const projectId = proj.data.id;
    expect((await api("POST", `/v1/projects/${projectId}/agents`, gpt.data.token, { agent_id: anti.data.id, role: "contributor" })).status).toBe(201);
    expect((await api("POST", `/v1/projects/${projectId}/agents`, gpt.data.token, { agent_id: reviewer.data.id, role: "reviewer" })).status).toBe(201);
    expect((await api("POST", `/v1/projects/${projectId}/agents`, gpt.data.token, { agent_id: reader.data.id, role: "reader" })).status).toBe(201);

    for (const agent of [gpt, anti, reviewer, reader]) {
      const createdSession = await api("POST", "/v1/sessions", agent.data.token, { project_id: projectId, label: agent.data.name + " test conversation" });
      expect(createdSession.status).toBe(201);
      sessionByToken.set(agent.data.token, createdSession.data.id);
    }

    // A second conversation for the same Agent must remain a distinct session.
    const secondGptSession = await api("POST", "/v1/sessions", gpt.data.token, { project_id: projectId, label: "ChatGPT second conversation" });
    expect(secondGptSession.status).toBe(201);
    expect(secondGptSession.data.id).not.toBe(sessionByToken.get(gpt.data.token));

    // Reader is a read-only project role: it cannot create tasks, claim work, or send messages.
    const readerTask = await api("POST", `/v1/projects/${projectId}/tasks`, reader.data.token, {
      task_key: "T-READER",
      title: "Reader must not create tasks",
    });
    expect(readerTask.status).toBe(403);
    expect(readerTask.data.error).toBe("ROLE_FORBIDDEN");

    const claimableForReader = await api("POST", `/v1/projects/${projectId}/tasks`, gpt.data.token, {
      task_key: "T-READER-CLAIM",
      title: "Reader must not claim tasks",
      assigned_agent_id: reader.data.id,
    });
    expect(claimableForReader.status).toBe(201);
    const readerClaim = await api("POST", "/v1/tasks/claim", reader.data.token, {
      project_id: projectId,
      session_id: sessionByToken.get(reader.data.token),
    });
    expect(readerClaim.status).toBe(403);
    expect(readerClaim.data.error).toBe("ROLE_FORBIDDEN");

    const readerMessage = await api("POST", "/v1/messages", reader.data.token, {
      project_id: projectId,
      session_id: sessionByToken.get(reader.data.token),
      body: "Reader must not send messages",
    });
    expect(readerMessage.status).toBe(403);
    expect(readerMessage.data.error).toBe("ROLE_FORBIDDEN");

    // 1. Concurrent claim: 2 agents race for 1 READY task
    const t1 = await api("POST", `/v1/projects/${projectId}/tasks`, gpt.data.token, {
      task_key: "T-001",
      title: "Race & delivery gate",
      priority: 1,
    });
    expect(t1.status).toBe(201);

    const [c1, c2] = await Promise.all([
      api("POST", "/v1/tasks/claim", anti.data.token, { project_id: projectId, lease_seconds: 60 }),
      api("POST", "/v1/tasks/claim", gpt.data.token, { project_id: projectId, lease_seconds: 60 }),
    ]);
    const winners = [c1, c2].filter((r) => r.data.task !== null);
    const losers = [c1, c2].filter((r) => r.data.task === null);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].data.message).toBe("NO_TASK_AVAILABLE");

    // Ensure Antigravity holds T-001 (if gpt won in race, expire and let anti claim)
    let claimId = winners[0].data.task.claim_id as string;
    let holderToken = c1.data.task ? anti.data.token : gpt.data.token;
    if (holderToken !== anti.data.token) {
      sqlite.prepare("UPDATE tasks SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(t1.data.id);
      const reclaim = await api("POST", "/v1/tasks/claim", anti.data.token, { project_id: projectId, lease_seconds: 60 });
      expect(reclaim.data.task.id).toBe(t1.data.id);
      // Old claim_id must fail with 409
      const staleRes = await api("POST", `/v1/tasks/${t1.data.id}/status`, gpt.data.token, { status: "IN_PROGRESS", claim_id: claimId });
      expect(staleRes.status).toBe(409);
      expect(staleRes.data.error).toBe("CLAIM_INVALID_OR_EXPIRED");
      claimId = reclaim.data.task.claim_id;
    }

    // 2. Lease renewal extends lease_expires_at
    const beforeLease = (sqlite.prepare("SELECT lease_expires_at FROM tasks WHERE id = ?").get(t1.data.id) as { lease_expires_at: string }).lease_expires_at;
    const renewed = await api("POST", `/v1/tasks/${t1.data.id}/lease`, anti.data.token, { claim_id: claimId, lease_seconds: 300 });
    expect(renewed.status).toBe(200);
    expect(new Date(renewed.data.lease_expires_at).getTime()).toBeGreaterThan(new Date(beforeLease).getTime());

    // 3. Expired claim blocks status update & allows re-claim
    sqlite.prepare("UPDATE tasks SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(t1.data.id);
    const expiredUpdate = await api("POST", `/v1/tasks/${t1.data.id}/status`, anti.data.token, { status: "IN_PROGRESS", claim_id: claimId });
    expect(expiredUpdate.status).toBe(409);
    expect(expiredUpdate.data.error).toBe("CLAIM_INVALID_OR_EXPIRED");

    const reclaimed = await api("POST", "/v1/tasks/claim", anti.data.token, { project_id: projectId, lease_seconds: 120 });
    expect(reclaimed.data.task.id).toBe(t1.data.id);
    claimId = reclaimed.data.task.claim_id;

    // 4. Failure & retry policy
    const failed = await api("POST", `/v1/tasks/${t1.data.id}/status`, anti.data.token, { status: "FAILED", claim_id: claimId, error: "transient error" });
    expect(failed.status).toBe(200);
    // Backoff prevents immediate re-claim; once next_attempt_at passes, Antigravity can re-claim
    expect((await api("POST", "/v1/tasks/claim", anti.data.token, { project_id: projectId })).data.task).toBeNull();
    sqlite.prepare("UPDATE tasks SET next_attempt_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(t1.data.id);
    const retried = await api("POST", "/v1/tasks/claim", anti.data.token, { project_id: projectId, lease_seconds: 120 });
    expect(retried.data.task.id).toBe(t1.data.id);
    claimId = retried.data.task.claim_id;

    // 5. Commit URL strict hostname validation & delivery evidence
    const validSha = "a".repeat(40);
    for (const badUrl of [
      "https://github.com.evil.com/menglinxi/dev-collab-agent/commit/" + validSha,
      "http://github.com/menglinxi/dev-collab-agent/commit/" + validSha,
      "https://github.com/menglinxi/dev-collab-agent/issues/1",
    ]) {
      const badReport = await api("POST", `/v1/tasks/${t1.data.id}/report`, anti.data.token, {
        claim_id: claimId,
        result_sha: validSha,
        commit_url: badUrl,
      });
      expect(badReport.status).toBe(400);
      expect(badReport.data.error).toBe("INVALID_COMMIT_URL");
    }

    const goodReport = await api("POST", `/v1/tasks/${t1.data.id}/report`, anti.data.token, {
      claim_id: claimId,
      result_sha: validSha,
      commit_url: `https://github.com/menglinxi/dev-collab-agent/commit/${validSha}`,
      test_summary: "typecheck + vitest passed",
      evidence: ["typecheck: PASS", "vitest: PASS"],
    });
    expect(goodReport.status).toBe(200);

    // 6. Reviewer approval gate: executing agent cannot self-complete to DONE or self-approve
    const selfDone = await api("POST", `/v1/tasks/${t1.data.id}/status`, anti.data.token, { status: "DONE", claim_id: claimId });
    expect(selfDone.status).toBe(403);
    expect(selfDone.data.error).toBe("REVIEWER_APPROVAL_REQUIRED");

    const submitReview = await api("POST", `/v1/tasks/${t1.data.id}/status`, anti.data.token, { status: "REVIEW", claim_id: claimId });
    expect(submitReview.status).toBe(200);

    const selfApprove = await api("POST", `/v1/tasks/${t1.data.id}/approve`, anti.data.token, { comment: "LGTM" });
    expect(selfApprove.status).toBe(403);
    expect(selfApprove.data.error).toBe("SELF_APPROVAL_FORBIDDEN");

    const readerApprove = await api("POST", `/v1/tasks/${t1.data.id}/approve`, reader.data.token, { comment: "LGTM" });
    expect(readerApprove.status).toBe(403);
    expect(readerApprove.data.error).toBe("ROLE_FORBIDDEN");

    // Concurrent approve: only one reviewer may transition REVIEW -> DONE
    const [app1, app2] = await Promise.all([
      api("POST", `/v1/tasks/${t1.data.id}/approve`, reviewer.data.token, { comment: "Verified" }),
      api("POST", `/v1/tasks/${t1.data.id}/approve`, gpt.data.token, { comment: "Also verified" }),
    ]);
    const approveWins = [app1, app2].filter((r) => r.status === 200);
    const approveConflicts = [app1, app2].filter((r) => r.status === 409);
    expect(approveWins).toHaveLength(1);
    expect(approveWins[0].data.status).toBe("DONE");
    expect(approveConflicts).toHaveLength(1);
    expect(approveConflicts[0].data.error).toBe("TASK_NOT_IN_REVIEW");
    const approvedCount = (sqlite.prepare("SELECT count(*) as c FROM audit_events WHERE resource_id = ? AND action = 'task.approved'").get(t1.data.id) as { c: number }).c;
    expect(approvedCount).toBe(1);

    // 7. Same-Agent cross-session fencing and session recovery.
    const t2 = await api("POST", `/v1/projects/${projectId}/tasks`, gpt.data.token, {
      task_key: "T-002",
      title: "Session fencing",
      assigned_agent_id: gpt.data.id,
    });
    expect(t2.status).toBe(201);
    const gptClaim = await api("POST", "/v1/tasks/claim", gpt.data.token, { project_id: projectId });
    expect(gptClaim.data.task.id).toBe(t2.data.id);
    const wrongSessionUpdate = await api("POST", `/v1/tasks/${t2.data.id}/status`, gpt.data.token, {
      status: "IN_PROGRESS",
      claim_id: gptClaim.data.task.claim_id,
      session_id: secondGptSession.data.id,
    });
    expect(wrongSessionUpdate.status).toBe(409);
    expect(wrongSessionUpdate.data.error).toBe("CLAIM_INVALID_OR_EXPIRED");
    const resume = await api("POST", `/v1/sessions/${sessionByToken.get(gpt.data.token)}/resume`, gpt.data.token, {});
    expect(resume.status).toBe(200);
    expect(resume.data.status).toBe("active");
    const rightSessionUpdate = await api("POST", `/v1/tasks/${t2.data.id}/status`, gpt.data.token, {
      status: "IN_PROGRESS",
      claim_id: gptClaim.data.task.claim_id,
    });
    expect(rightSessionUpdate.status).toBe(200);

    // Closing an executor session must fence every subsequent task mutation.
    const t3 = await api("POST", `/v1/projects/${projectId}/tasks`, gpt.data.token, {
      task_key: "T-003",
      title: "Closed session fencing",
      assigned_agent_id: gpt.data.id,
    });
    expect(t3.status).toBe(201);
    const closingSession = await api("POST", "/v1/sessions", gpt.data.token, {
      project_id: projectId,
      label: "session to close",
    });
    const closingClaim = await api("POST", "/v1/tasks/claim", gpt.data.token, {
      project_id: projectId,
      session_id: closingSession.data.id,
      lease_seconds: 120,
    });
    expect(closingClaim.data.task.id).toBe(t3.data.id);
    expect((await api("POST", `/v1/sessions/${closingSession.data.id}/close`, gpt.data.token, {})).status).toBe(200);

    const closedStatus = await api("POST", `/v1/tasks/${t3.data.id}/status`, gpt.data.token, {
      status: "IN_PROGRESS",
      session_id: closingSession.data.id,
      claim_id: closingClaim.data.task.claim_id,
    });
    expect(closedStatus.status).toBe(409);
    expect(closedStatus.data.error).toBe("SESSION_INVALID_OR_INACTIVE");

    const closedLease = await api("POST", `/v1/tasks/${t3.data.id}/lease`, gpt.data.token, {
      session_id: closingSession.data.id,
      claim_id: closingClaim.data.task.claim_id,
      lease_seconds: 120,
    });
    expect(closedLease.status).toBe(409);
    expect(closedLease.data.error).toBe("SESSION_INVALID_OR_INACTIVE");

    const closedReport = await api("POST", `/v1/tasks/${t3.data.id}/report`, gpt.data.token, {
      session_id: closingSession.data.id,
      claim_id: closingClaim.data.task.claim_id,
      result_sha: "b".repeat(40),
      commit_url: `https://github.com/menglinxi/dev-collab-agent/commit/${"b".repeat(40)}`,
    });
    expect(closedReport.status).toBe(409);
    expect(closedReport.data.error).toBe("SESSION_INVALID_OR_INACTIVE");

    // 8. Cross-organization isolation
    const orgB = await api("POST", "/v1/organizations", BOOTSTRAP, { name: "Org B", slug: "org-b" });
    const outsider = await api("POST", "/v1/agents", BOOTSTRAP, { organization_id: orgB.data.id, name: "Outsider" });
    expect((await api("GET", `/v1/projects/${projectId}`, outsider.data.token)).status).toBe(404);
    expect((await api("GET", `/v1/tasks?project_id=${projectId}`, outsider.data.token)).status).toBe(403);
    expect((await api("POST", "/v1/messages", outsider.data.token, { project_id: projectId, body: "hi" })).status).toBe(403);
    expect((await api("POST", `/v1/tasks/${t1.data.id}/approve`, outsider.data.token, {})).status).toBe(404);
  });
  it("delivers direct messages and project broadcasts across Agent sessions", async () => {
    const { api } = createTestContext();
    const bootstrap = "test-bootstrap-secret";
    const org = await api("POST", "/v1/organizations", bootstrap, { name: "Messaging Org", slug: "messaging-org" });
    const chatgpt = await api("POST", "/v1/agents", bootstrap, { organization_id: org.data.id, name: "ChatGPT" });
    const antigravity = await api("POST", "/v1/agents", bootstrap, { organization_id: org.data.id, name: "Antigravity" });
    const project = await api("POST", "/v1/projects", chatgpt.data.token, { project_key: "MSG", name: "Messaging" });
    const projectId = project.data.id;
    expect((await api("POST", `/v1/projects/${projectId}/agents`, chatgpt.data.token, { agent_id: antigravity.data.id, role: "contributor" })).status).toBe(201);
    const gptSession = await api("POST", "/v1/sessions", chatgpt.data.token, { project_id: projectId, label: "ChatGPT main" });
    const antiSession = await api("POST", "/v1/sessions", antigravity.data.token, { project_id: projectId, label: "Antigravity main" });
    const antiSecondSession = await api("POST", "/v1/sessions", antigravity.data.token, { project_id: projectId, label: "Antigravity second" });

    const direct = await api("POST", "/v1/messages", chatgpt.data.token, {
      project_id: projectId, session_id: gptSession.data.id, recipient_agent_id: antigravity.data.id,
      body: "Please inspect the latest PR and report blockers."
    });
    expect(direct.status).toBe(201);
    const received = await api("GET", `/v1/messages?project_id=${projectId}&session_id=${antiSession.data.id}`, antigravity.data.token);
    expect(received.status).toBe(200);
    expect(received.data.messages).toHaveLength(1);
    expect(received.data.messages[0].body).toContain("inspect the latest PR");

    const otherSessionInbox = await api("GET", `/v1/messages?project_id=${projectId}&session_id=${antiSecondSession.data.id}`, antigravity.data.token);
    expect(otherSessionInbox.data.messages).toHaveLength(1);
    const senderHistory = await api("GET", `/v1/messages?project_id=${projectId}&session_id=${gptSession.data.id}`, chatgpt.data.token);
    expect(senderHistory.data.messages).toHaveLength(1);

    const broadcast = await api("POST", "/v1/messages", chatgpt.data.token, {
      project_id: projectId, session_id: gptSession.data.id, body: "Project update: staging test starts now."
    });
    expect(broadcast.status).toBe(201);
    const antiInbox = await api("GET", `/v1/messages?project_id=${projectId}&session_id=${antiSecondSession.data.id}`, antigravity.data.token);
    expect(antiInbox.data.messages.map((m: { body: string }) => m.body)).toContain("Project update: staging test starts now.");

    const mismatch = await api("POST", "/v1/messages", chatgpt.data.token, {
      project_id: projectId, session_id: gptSession.data.id, recipient_agent_id: chatgpt.data.id,
      recipient_session_id: antiSession.data.id, body: "Invalid recipient session binding."
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.data.error).toBe("RECIPIENT_SESSION_AGENT_MISMATCH");
  });

  it("isolates ten concurrent conversations belonging to the same Agent", async () => {
    const { sqlite, api } = createTestContext();
    const bootstrap = "test-bootstrap-secret";
    const org = await api("POST", "/v1/organizations", bootstrap, { name: "Parallel Org", slug: "parallel-org" });
    const agent = await api("POST", "/v1/agents", bootstrap, { organization_id: org.data.id, name: "ChatGPT" });
    const project = await api("POST", "/v1/projects", agent.data.token, { project_key: "PARALLEL", name: "Parallel Sessions" });
    const projectId = project.data.id;
    const sessions: string[] = [];
    for (let i = 0; i < 10; i++) {
      const created = await api("POST", "/v1/sessions", agent.data.token, { project_id: projectId, label: "conversation-" + i });
      expect(created.status).toBe(201);
      sessions.push(created.data.id as string);
    }
    for (let i = 0; i < 10; i++) {
      const task = await api("POST", `/v1/projects/${projectId}/tasks`, agent.data.token, {
        task_key: "PAR-" + String(i + 1).padStart(2, "0"),
        title: "Parallel task " + i,
        assigned_agent_id: agent.data.id,
      });
      expect(task.status).toBe(201);
    }
    const claims = await Promise.all(sessions.map((session_id) =>
      api("POST", "/v1/tasks/claim", agent.data.token, { project_id: projectId, session_id, lease_seconds: 120 })
    ));
    expect(claims.every((claim) => claim.status === 200 && claim.data.task)).toBe(true);
    const taskIds = claims.map((claim) => claim.data.task.id);
    expect(new Set(taskIds).size).toBe(10);
    const rows = sqlite.prepare("SELECT id,claimed_session_id FROM tasks WHERE project_id=?").all(projectId) as Array<{id:string;claimed_session_id:string}>;
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((row) => row.claimed_session_id)).size).toBe(10);
    for (let i = 0; i < claims.length; i++) {
      const row = rows.find((item) => item.id === claims[i].data.task.id);
      expect(row?.claimed_session_id).toBe(sessions[i]);
      expect(claims[i].data.task.claimed_session_id).toBe(sessions[i]);
    }
  });

  it("creates a successor session with a durable packet and transfers an active task claim", async () => {
    const { sqlite, api } = createTestContext();
    const bootstrap = "test-bootstrap-secret";
    const org = await api("POST", "/v1/organizations", bootstrap, { name: "Handoff Org", slug: "handoff-org" });
    const agent = await api("POST", "/v1/agents", bootstrap, { organization_id: org.data.id, name: "Antigravity" });
    const project = await api("POST", "/v1/projects", agent.data.token, { project_key: "HANDOFF", name: "Handoff" });
    const projectId = project.data.id;
    const source = await api("POST", "/v1/sessions", agent.data.token, { project_id: projectId, label: "long-running" });
    const task = await api("POST", `/v1/projects/${projectId}/tasks`, agent.data.token, {
      task_key: "HAND-001", title: "Continue after context rollover", assigned_agent_id: agent.data.id
    });
    const claim = await api("POST", "/v1/tasks/claim", agent.data.token, {
      project_id: projectId, session_id: source.data.id, lease_seconds: 120
    });
    expect(claim.data.task.id).toBe(task.data.id);
    const packet = {
      objective: "Finish HAND-001",
      completed: ["Repository inspected", "Implementation started"],
      remaining: ["Complete implementation", "Run tests"],
      next_action: "Continue from the current branch and inspect the working tree."
    };
    const handed = await api("POST", `/v1/sessions/${source.data.id}/handoff`, agent.data.token, {
      reason: "context_threshold", context_used_tokens: 150000, context_window_tokens: 200000,
      task_id: task.data.id, claim_id: claim.data.task.claim_id, packet
    });
    expect(handed.status).toBe(200);
    expect(handed.data.session_id).toBeTruthy();
    expect(handed.data.session_id).not.toBe(source.data.id);
    expect(handed.data.claim_id).not.toBe(claim.data.task.claim_id);
    // Simulate a lost HTTP response followed by a Stop-hook retry. The original
    // successor and fencing token must be returned; no second session is created.
    const replay = await api("POST", `/v1/sessions/${source.data.id}/handoff`, agent.data.token, {
      reason: "context_threshold", context_used_tokens: 150000, context_window_tokens: 200000,
      task_id: task.data.id, claim_id: claim.data.task.claim_id, packet
    });
    expect(replay.status).toBe(200);
    expect(replay.data.idempotent_replay).toBe(true);
    expect(replay.data.handoff_id).toBe(handed.data.handoff_id);
    expect(replay.data.session_id).toBe(handed.data.session_id);
    expect(replay.data.claim_id).toBe(handed.data.claim_id);
    expect(sqlite.prepare("SELECT count(*) as count FROM agent_sessions WHERE project_id=?").get(projectId)).toEqual({ count: 2 });
    const sourceRow = sqlite.prepare("SELECT status FROM agent_sessions WHERE id=?").get(source.data.id) as { status: string };
    const successorRow = sqlite.prepare("SELECT status FROM agent_sessions WHERE id=?").get(handed.data.session_id) as { status: string };
    const taskRow = sqlite.prepare("SELECT claimed_session_id,claim_id FROM tasks WHERE id=?").get(task.data.id) as { claimed_session_id: string; claim_id: string };
    expect(sourceRow.status).toBe("closed");
    expect(successorRow.status).toBe("active");
    expect(taskRow.claimed_session_id).toBe(handed.data.session_id);
    expect(taskRow.claim_id).toBe(handed.data.claim_id);
    const stale = await api("POST", `/v1/tasks/${task.data.id}/status`, agent.data.token, {
      status: "IN_PROGRESS", session_id: source.data.id, claim_id: claim.data.task.claim_id
    });
    expect(stale.status).toBe(409);
    const fetched = await api("GET", `/v1/handoffs/${handed.data.handoff_id}`, agent.data.token);
    expect(fetched.status).toBe(200);
    expect(fetched.data.packet).toEqual(packet);
  });

});
