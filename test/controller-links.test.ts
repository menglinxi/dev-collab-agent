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

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

describe("ChatGPT Controller ↔ external Agent pairing", () => {
  it("issues one-time codes, requires OAuth approval, supports one-to-many links, and follows refresh-token lifecycle", async () => {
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
      BOOTSTRAP_ADMIN_TOKEN: "bootstrap-test-secret",
      ENVIRONMENT: "test",
    };
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const call = async (path: string, token?: string, body?: unknown, method = "POST") => {
      const headers = new Headers();
      if (token) headers.set("authorization", `Bearer ${token}`);
      if (body !== undefined) headers.set("content-type", "application/json");
      const response = await worker.fetch(new Request(`https://devcoll.test${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }), env, ctx);
      return { status: response.status, data: await response.json().catch(() => ({})) as Record<string, any> };
    };

    const org = await call("/v1/organizations", "bootstrap-test-secret", { name: "Pairing Org", slug: "pairing-org" });
    expect(org.status).toBe(201);
    const controller = await call("/v1/agents", "bootstrap-test-secret", {
      organization_id: org.data.id, name: "ChatGPT Controller", kind: "controller",
    });
    const externalA = await call("/v1/agents", "bootstrap-test-secret", {
      organization_id: org.data.id, name: "Codex", kind: "external",
    });
    const externalB = await call("/v1/agents", "bootstrap-test-secret", {
      organization_id: org.data.id, name: "Antigravity", kind: "external",
    });
    const externalC = await call("/v1/agents", "bootstrap-test-secret", {
      organization_id: org.data.id, name: "Expired Code Agent", kind: "external",
    });
    const otherOrg = await call("/v1/organizations", "bootstrap-test-secret", {
      name: "Other Org", slug: "other-org",
    });
    const otherController = await call("/v1/agents", "bootstrap-test-secret", {
      organization_id: otherOrg.data.id, name: "Other Controller", kind: "controller",
    });
    expect(controller.status).toBe(201);
    expect(externalA.status).toBe(201);
    expect(externalB.status).toBe(201);
    expect(externalC.status).toBe(201);
    expect(otherController.status).toBe(201);

    sqlite.prepare("INSERT INTO oauth_clients (client_id,client_name,redirect_uris_json) VALUES (?,?,?)")
      .run("test-controller-client", "ChatGPT Controller", JSON.stringify(["https://chatgpt.com/callback"]));

    let familyCounter = 0;
    function addControllerGrant(agentId: string) {
      familyCounter += 1;
      const family = `controller-family-${familyCounter}`;
      const accessToken = `oauth-access-token-${familyCounter}`;
      const refreshToken = `oauth-refresh-token-${familyCounter}`;
      const expiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      sqlite.prepare(
        "INSERT INTO oauth_access_tokens (token_hash,client_id,agent_id,resource,scope,expires_at,family_id) VALUES (?,?,?,?,?,?,?)"
      ).run(hash(accessToken), "test-controller-client", agentId, "https://devcoll.test/mcp", "devcollab offline_access", expiry, family);
      sqlite.prepare(
        "INSERT INTO oauth_refresh_tokens (token_hash,family_id,client_id,agent_id,resource,scope,expires_at) VALUES (?,?,?,?,?,?,?)"
      ).run(hash(refreshToken), family, "test-controller-client", agentId, "https://devcoll.test/mcp", "devcollab offline_access", expiry);
      return { accessToken, refreshToken, family };
    }

    let controllerGrant = addControllerGrant(controller.data.id);

    // A normal Agent Token can request a pairing code, but cannot approve it.
    const firstCheck = await call("/v1/controller-links/check", externalA.data.token);
    expect(firstCheck.status).toBe(200);
    expect(firstCheck.data.status).toBe("needs_approval");
    expect(firstCheck.data.pairing_code).toMatch(/^dclink_[A-Za-z0-9_-]{43}$/);
    const firstStored = sqlite.prepare(
      "SELECT pairing_code_hash FROM agent_controller_links WHERE external_agent_id = ?"
    ).get(externalA.data.id) as { pairing_code_hash: string };
    expect(firstStored.pairing_code_hash).toBe(hash(firstCheck.data.pairing_code));
    expect(firstStored.pairing_code_hash).not.toBe(firstCheck.data.pairing_code);

    // Re-checking a pending Agent rotates the code and invalidates the old one.
    const secondCheck = await call("/v1/controller-links/check", externalA.data.token);
    expect(secondCheck.data.pairing_code).not.toBe(firstCheck.data.pairing_code);
    const deniedApproval = await call("/v1/controller-links/approve", externalA.data.token, {
      pairing_code: secondCheck.data.pairing_code,
    });
    expect(deniedApproval.status).toBe(403);
    expect(deniedApproval.data.error).toBe("OAUTH_CONTROLLER_REQUIRED");

    // Another organization cannot approve the code, even with a valid OAuth grant.
    const otherGrant = addControllerGrant(otherController.data.id);
    const crossOrgApproval = await call("/v1/controller-links/approve", otherGrant.accessToken, {
      pairing_code: secondCheck.data.pairing_code,
    });
    expect(crossOrgApproval.status).toBe(409);

    const approvedA = await call("/v1/controller-links/approve", controllerGrant.accessToken, {
      pairing_code: secondCheck.data.pairing_code,
    });
    expect(approvedA.status).toBe(201);
    expect(approvedA.data.status).toBe("connected");
    expect(approvedA.data.controller_agent_id).toBe(controller.data.id);
    expect(approvedA.data.external_agent_id).toBe(externalA.data.id);

    const replay = await call("/v1/controller-links/approve", controllerGrant.accessToken, {
      pairing_code: secondCheck.data.pairing_code,
    });
    expect(replay.status).toBe(409);

    const connectedA = await call("/v1/controller-links/check", externalA.data.token);
    expect(connectedA.status).toBe(200);
    expect(connectedA.data.status).toBe("connected");
    expect(connectedA.data.controller_agent_id).toBe(controller.data.id);

    // The same Controller can approve another external Agent (one-to-many).
    const checkB = await call("/v1/controller-links/check", externalB.data.token);
    const approvedB = await call("/v1/controller-links/approve", controllerGrant.accessToken, {
      pairing_code: checkB.data.pairing_code,
    });
    expect(approvedB.status).toBe(201);
    expect(approvedB.data.external_agent_id).toBe(externalB.data.id);

    // Expired codes cannot be approved; the external Agent may request a fresh code.
    const expiredCheck = await call("/v1/controller-links/check", externalC.data.token);
    sqlite.prepare("UPDATE agent_controller_links SET pairing_code_expires_at = ? WHERE external_agent_id = ?")
      .run("2020-01-01T00:00:00.000Z", externalC.data.id);
    const expiredApproval = await call("/v1/controller-links/approve", controllerGrant.accessToken, {
      pairing_code: expiredCheck.data.pairing_code,
    });
    expect(expiredApproval.status).toBe(409);

    // An Agent cannot link itself as its own Controller.
    const selfCheck = await call("/v1/controller-links/check", controller.data.token);
    const selfApproval = await call("/v1/controller-links/approve", controllerGrant.accessToken, {
      pairing_code: selfCheck.data.pairing_code,
    });
    expect(selfApproval.status).toBe(409);

    // Pairing does not create project memberships or roles.
    const projectMemberships = sqlite.prepare("SELECT COUNT(*) AS count FROM project_agents")
      .get() as { count: number };
    expect(projectMemberships.count).toBe(0);

    // Revoking the Controller refresh-token family changes an existing link to reconnect_required.
    const revoked = await call("/revoke", undefined, { token: controllerGrant.refreshToken });
    expect(revoked.status).toBe(200);
    const reconnectRequired = await call("/v1/controller-links/check", externalA.data.token);
    expect(reconnectRequired.status).toBe(200);
    expect(reconnectRequired.data.status).toBe("reconnect_required");

    // Re-authorizing the same Controller Agent restores the existing link without another pairing code.
    controllerGrant = addControllerGrant(controller.data.id);
    const reconnected = await call("/v1/controller-links/check", externalA.data.token);
    expect(reconnected.status).toBe(200);
    expect(reconnected.data.status).toBe("connected");
    expect(reconnected.data.pairing_code).toBeUndefined();

    const revokedController = await call("/v1/agents/" + encodeURIComponent(controller.data.id) + "/revoke", "bootstrap-test-secret");
    expect(revokedController.status).toBe(200);
    const controllerRevoked = await call("/v1/controller-links/check", externalA.data.token);
    expect(controllerRevoked.status).toBe(200);
    expect(controllerRevoked.data.status).toBe("controller_revoked");
  });
});
