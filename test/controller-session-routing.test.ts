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
    async exec(sql: string) { db.exec(sql); return { count: 0, duration: 0 }; },
    async dump() { return new ArrayBuffer(0); },
  } as unknown as D1Database;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function createContext() {
  const sqlite = new DatabaseSync(":memory:");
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
    sqlite.exec(readFileSync(resolve("migrations", file), "utf8"));
  }
  const env: Env = {
    DB: createD1(sqlite),
    BOOTSTRAP_ADMIN_TOKEN: "controller-test-bootstrap",
    ENVIRONMENT: "test",
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  async function api(method: string, path: string, token?: string, body?: unknown) {
    const headers = new Headers();
    if (token) headers.set("authorization", "Bearer " + token);
    if (body !== undefined) headers.set("content-type", "application/json");
    const response = await worker.fetch(new Request("https://devcol.test" + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }), env, ctx);
    return {
      status: response.status,
      data: await response.json().catch(() => ({})) as Record<string, any>,
    };
  }
  return { sqlite, api };
}

describe("per-conversation Controller Session routing", () => {
  it("isolates two ChatGPT conversations and returns executor reports only to the originating conversation", async () => {
    const { sqlite, api } = createContext();
    const bootstrap = "controller-test-bootstrap";

    const organization = await api("POST", "/v1/organizations", bootstrap, {
      name: "Controller Routing", slug: "controller-routing",
    });
    const controller = await api("POST", "/v1/agents", bootstrap, {
      organization_id: organization.data.id, name: "ChatGPT Controller", kind: "controller",
    });
    const executor = await api("POST", "/v1/agents", bootstrap, {
      organization_id: organization.data.id, name: "Codex Executor", kind: "external",
    });
    expect(organization.status).toBe(201);
    expect(controller.status).toBe(201);
    expect(executor.status).toBe(201);

    sqlite.prepare("INSERT INTO oauth_clients (client_id,client_name,redirect_uris_json) VALUES (?,?,?)")
      .run("controller-test-client", "ChatGPT Controller", JSON.stringify(["https://chatgpt.com/callback"]));
    const family = "controller-test-family";
    const oauthAccess = "controller-test-access-token";
    const oauthRefresh = "controller-test-refresh-token";
    const expiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    sqlite.prepare("INSERT INTO oauth_access_tokens (token_hash,client_id,agent_id,resource,scope,expires_at,family_id) VALUES (?,?,?,?,?,?,?)")
      .run(sha256(oauthAccess), "controller-test-client", controller.data.id, "https://devcol.test/mcp", "devcollab offline_access", expiry, family);
    sqlite.prepare("INSERT INTO oauth_refresh_tokens (token_hash,family_id,client_id,agent_id,resource,scope,expires_at) VALUES (?,?,?,?,?,?,?)")
      .run(sha256(oauthRefresh), family, "controller-test-client", controller.data.id, "https://devcol.test/mcp", "devcollab offline_access", expiry);

    // An Agent Token is not allowed to mint a ChatGPT Controller Session.
    const deniedCreate = await api("POST", "/v1/controller-sessions", executor.data.token, { label: "not a controller" });
    expect(deniedCreate.status).toBe(403);
    expect(deniedCreate.data.error).toBe("OAUTH_CONTROLLER_REQUIRED");

    const sessionA = await api("POST", "/v1/controller-sessions", oauthAccess, { label: "ChatGPT conversation A" });
    const sessionB = await api("POST", "/v1/controller-sessions", oauthAccess, { label: "ChatGPT conversation B" });
    expect(sessionA.status).toBe(201);
    expect(sessionB.status).toBe(201);
    expect(sessionA.data.controller_session_id).not.toBe(sessionB.data.controller_session_id);
    expect(sessionA.data.controller_session_token).not.toBe(sessionB.data.controller_session_token);

    const project = await api("POST", "/v1/projects", oauthAccess, {
      project_key: "CTRL", name: "Controller routing project",
    });
    expect(project.status).toBe(201);
    const addedExecutor = await api("POST", "/v1/projects/" + project.data.id + "/agents", oauthAccess, {
      agent_id: executor.data.id, role: "contributor",
    });
    expect(addedExecutor.status).toBe(201);

    const credentialsA = {
      controller_session_id: sessionA.data.controller_session_id,
      controller_session_token: sessionA.data.controller_session_token,
    };
    const credentialsB = {
      controller_session_id: sessionB.data.controller_session_id,
      controller_session_token: sessionB.data.controller_session_token,
    };

    const taskA = await api("POST", "/v1/controller/tasks", oauthAccess, {
      ...credentialsA,
      project_id: project.data.id,
      task_key: "A-001",
      title: "Only conversation A owns this task",
      priority: 1,
      assigned_agent_id: executor.data.id,
      workstream_id: "stream-A",
    });
    const taskB = await api("POST", "/v1/controller/tasks", oauthAccess, {
      ...credentialsB,
      project_id: project.data.id,
      task_key: "B-001",
      title: "Only conversation B owns this task",
      priority: 5,
      assigned_agent_id: executor.data.id,
      workstream_id: "stream-B",
    });
    expect(taskA.status).toBe(201);
    expect(taskB.status).toBe(201);
    expect(taskA.data.origin_controller_session_id).toBe(credentialsA.controller_session_id);
    expect(taskB.data.origin_controller_session_id).toBe(credentialsB.controller_session_id);

    // Session B cannot read or mutate Session A's state using its own capability.
    const leakedTasks = await api("POST", "/v1/controller/tasks/list", oauthAccess, {
      ...credentialsB, project_id: project.data.id,
    });
    expect(leakedTasks.status).toBe(200);
    expect(leakedTasks.data.tasks.map((task: { id: string }) => task.id)).toEqual([taskB.data.id]);
    const forgedRead = await api("POST", "/v1/controller/messages/list", oauthAccess, {
      ...credentialsB,
      controller_session_id: credentialsA.controller_session_id,
      project_id: project.data.id,
    });
    expect(forgedRead.status).toBe(403);
    expect(forgedRead.data.error).toBe("CONTROLLER_SESSION_INVALID_OR_INACTIVE");

    const executorSession = await api("POST", "/v1/sessions", executor.data.token, {
      project_id: project.data.id, label: "Codex executor runtime",
    });
    expect(executorSession.status).toBe(201);
    const claim = await api("POST", "/v1/tasks/claim", executor.data.token, {
      project_id: project.data.id, session_id: executorSession.data.id, lease_seconds: 120,
    });
    expect(claim.status).toBe(200);
    expect(claim.data.task.id).toBe(taskA.data.id);

    const status = await api("POST", "/v1/tasks/" + taskA.data.id + "/status", executor.data.token, {
      status: "IN_PROGRESS", session_id: executorSession.data.id, claim_id: claim.data.task.claim_id,
    });
    expect(status.status).toBe(200);
    const report = await api("POST", "/v1/tasks/" + taskA.data.id + "/report", executor.data.token, {
      session_id: executorSession.data.id,
      claim_id: claim.data.task.claim_id,
      result_sha: "a".repeat(40),
      commit_url: "https://github.com/acme/project/commit/" + "a".repeat(40),
      test_summary: "typecheck and tests passed",
      evidence: ["CI: PASS"],
    });
    expect(report.status).toBe(200);
    expect(report.data.controller_delivery).toBe("queued");

    const executorReply = await api("POST", "/v1/tasks/" + taskA.data.id + "/reply-to-controller", executor.data.token, {
      session_id: executorSession.data.id,
      claim_id: claim.data.task.claim_id,
      body: "Codex asks the originating ChatGPT conversation to confirm the acceptance criteria.",
    });
    expect(executorReply.status).toBe(201);
    expect(executorReply.data.recipient_controller_session_id).toBe(credentialsA.controller_session_id);

    const inboxA = await api("POST", "/v1/controller/messages/list", oauthAccess, {
      ...credentialsA, project_id: project.data.id,
    });
    const inboxB = await api("POST", "/v1/controller/messages/list", oauthAccess, {
      ...credentialsB, project_id: project.data.id,
    });
    expect(inboxA.status).toBe(200);
    expect(inboxB.status).toBe(200);
    expect(inboxA.data.messages).toHaveLength(2);
    expect(inboxA.data.messages[0].recipient_controller_session_id).toBe(credentialsA.controller_session_id);
    expect(inboxA.data.messages.some((message: { body: string }) => message.body.includes("typecheck and tests passed"))).toBe(true);
    expect(inboxA.data.messages.some((message: { body: string }) => message.body.includes("Codex asks the originating"))).toBe(true);
    expect(inboxB.data.messages).toHaveLength(0);

    const controllerMessage = await api("POST", "/v1/controller/messages", oauthAccess, {
      ...credentialsB, project_id: project.data.id, recipient_agent_id: executor.data.id,
      body: "Conversation B asks Codex to check one more thing.",
    });
    expect(controllerMessage.status).toBe(201);
    const executorInbox = await api("GET", "/v1/messages?project_id=" + project.data.id + "&session_id=" + executorSession.data.id, executor.data.token);
    expect(executorInbox.status).toBe(200);
    expect(executorInbox.data.messages.some((message: { body: string }) =>
      message.body.includes("Conversation B asks Codex"))).toBe(true);

    // Controller A must not see messages emitted from Controller B.
    const stillIsolatedA = await api("POST", "/v1/controller/messages/list", oauthAccess, {
      ...credentialsA, project_id: project.data.id,
    });
    expect(stillIsolatedA.data.messages).toHaveLength(2);

    // A closed capability immediately loses read access.
    const closed = await api("POST", "/v1/controller-sessions/" + credentialsA.controller_session_id + "/close", oauthAccess, credentialsA);
    expect(closed.status).toBe(200);
    const afterClose = await api("POST", "/v1/controller/messages/list", oauthAccess, {
      ...credentialsA, project_id: project.data.id,
    });
    expect(afterClose.status).toBe(403);
    expect(afterClose.data.error).toBe("CONTROLLER_SESSION_INVALID_OR_INACTIVE");

    const rows = sqlite.prepare("SELECT origin_controller_session_id,workstream_id FROM tasks WHERE id=?")
      .get(taskA.data.id) as { origin_controller_session_id: string; workstream_id: string };
    expect(rows).toEqual({
      origin_controller_session_id: credentialsA.controller_session_id,
      workstream_id: "stream-A",
    });
  });

  it("fences executor writes after its Agent Session has been closed", async () => {
    const { api } = createContext();
    const bootstrap = "controller-test-bootstrap";
    const org = await api("POST", "/v1/organizations", bootstrap, { name: "Fencing", slug: "fencing" });
    const owner = await api("POST", "/v1/agents", bootstrap, { organization_id: org.data.id, name: "Owner" });
    const executor = await api("POST", "/v1/agents", bootstrap, { organization_id: org.data.id, name: "Executor" });
    const project = await api("POST", "/v1/projects", owner.data.token, { project_key: "FENCE", name: "Fencing" });
    await api("POST", "/v1/projects/" + project.data.id + "/agents", owner.data.token, { agent_id: executor.data.id });
    const task = await api("POST", "/v1/projects/" + project.data.id + "/tasks", owner.data.token, {
      task_key: "F-001", title: "Must be fenced", assigned_agent_id: executor.data.id,
    });
    const session = await api("POST", "/v1/sessions", executor.data.token, {
      project_id: project.data.id, label: "will close",
    });
    const claim = await api("POST", "/v1/tasks/claim", executor.data.token, {
      project_id: project.data.id, session_id: session.data.id,
    });
    expect(claim.data.task.id).toBe(task.data.id);
    await api("POST", "/v1/sessions/" + session.data.id + "/close", executor.data.token, {});
    const closedStatus = await api("POST", "/v1/tasks/" + task.data.id + "/status", executor.data.token, {
      status: "IN_PROGRESS", session_id: session.data.id, claim_id: claim.data.task.claim_id,
    });
    const closedLease = await api("POST", "/v1/tasks/" + task.data.id + "/lease", executor.data.token, {
      session_id: session.data.id, claim_id: claim.data.task.claim_id,
    });
    const closedReport = await api("POST", "/v1/tasks/" + task.data.id + "/report", executor.data.token, {
      session_id: session.data.id, claim_id: claim.data.task.claim_id, result_sha: "b".repeat(40),
    });
    for (const result of [closedStatus, closedLease, closedReport]) {
      expect(result.status).toBe(409);
      expect(result.data.error).toBe("SESSION_INVALID_OR_INACTIVE");
    }
  });

  it("rejects Reader role for task creation, claim, and messaging", async () => {
    const { api } = createContext();
    const bootstrap = "controller-test-bootstrap";
    const org = await api("POST", "/v1/organizations", bootstrap, { name: "Reader", slug: "reader" });
    const owner = await api("POST", "/v1/agents", bootstrap, { organization_id: org.data.id, name: "Owner" });
    const reader = await api("POST", "/v1/agents", bootstrap, { organization_id: org.data.id, name: "Reader" });
    const project = await api("POST", "/v1/projects", owner.data.token, { project_key: "READ", name: "Reader checks" });
    await api("POST", "/v1/projects/" + project.data.id + "/agents", owner.data.token, { agent_id: reader.data.id, role: "reader" });
    const session = await api("POST", "/v1/sessions", reader.data.token, { project_id: project.data.id });
    const created = await api("POST", "/v1/projects/" + project.data.id + "/tasks", reader.data.token, {
      task_key: "R-001", title: "Reader cannot create",
    });
    expect(created.status).toBe(403);
    expect(created.data.error).toBe("ROLE_FORBIDDEN");
    const task = await api("POST", "/v1/projects/" + project.data.id + "/tasks", owner.data.token, {
      task_key: "R-002", title: "Reader cannot claim", assigned_agent_id: reader.data.id,
    });
    expect(task.status).toBe(201);
    const claim = await api("POST", "/v1/tasks/claim", reader.data.token, {
      project_id: project.data.id, session_id: session.data.id,
    });
    expect(claim.status).toBe(403);
    expect(claim.data.error).toBe("ROLE_FORBIDDEN");
    const message = await api("POST", "/v1/messages", reader.data.token, {
      project_id: project.data.id, session_id: session.data.id, body: "Reader cannot send",
    });
    expect(message.status).toBe(403);
    expect(message.data.error).toBe("ROLE_FORBIDDEN");
  });
});
