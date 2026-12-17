import { createHash, randomUUID } from "node:crypto";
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

describe("generic Agent enrollment", () => {
  it("creates a standard Agent Token through a scoped one-time invite and supports Controller pairing", async () => {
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
      "0010_agent_enrollment_invites.sql",
    ]) {
      sqlite.exec(readFileSync(resolve("migrations", file), "utf8"));
    }

    const env: Env = {
      DB: createD1(sqlite),
      BOOTSTRAP_ADMIN_TOKEN: "enrollment-test-bootstrap",
      ENVIRONMENT: "test",
    };
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const api = async (method: string, path: string, token?: string, body?: unknown) => {
      const headers = new Headers();
      if (token) headers.set("authorization", "Bearer " + token);
      if (body !== undefined) headers.set("content-type", "application/json");
      const response = await worker.fetch(new Request("https://devcol.test" + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }), env, ctx);
      return { status: response.status, data: await response.json().catch(() => ({})) as Record<string, any>, response };
    };

    const organization = await api("POST", "/v1/organizations", "enrollment-test-bootstrap", {
      name: "Enrollment Org", slug: "enrollment-org",
    });
    const controller = await api("POST", "/v1/agents", "enrollment-test-bootstrap", {
      organization_id: organization.data.id, name: "ChatGPT Controller", kind: "controller",
    });
    const contributor = await api("POST", "/v1/agents", "enrollment-test-bootstrap", {
      organization_id: organization.data.id, name: "Existing Contributor",
    });
    const otherOrganization = await api("POST", "/v1/organizations", "enrollment-test-bootstrap", {
      name: "Other Enrollment Org", slug: "other-enrollment-org",
    });
    const otherProjectOwner = await api("POST", "/v1/agents", "enrollment-test-bootstrap", {
      organization_id: otherOrganization.data.id, name: "Other Project Owner",
    });
    const project = await api("POST", "/v1/projects", controller.data.token, {
      project_key: "P006", name: "DevCollab",
    });
    const otherProject = await api("POST", "/v1/projects", otherProjectOwner.data.token, {
      project_key: "OTHER", name: "Other Project",
    });
    expect(organization.status).toBe(201);
    expect(controller.status).toBe(201);
    expect(contributor.status).toBe(201);
    expect(project.status).toBe(201);
    expect(otherProject.status).toBe(201);
    expect((await api("POST", `/v1/projects/${project.data.id}/agents`, controller.data.token, {
      agent_id: contributor.data.id, role: "contributor",
    })).status).toBe(201);

    const clientId = "enrollment-controller-client";
    const familyId = "enrollment-controller-family";
    const accessToken = "controller-access-" + randomUUID();
    const refreshToken = "controller-refresh-" + randomUUID();
    const expiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    sqlite.prepare("INSERT INTO oauth_clients (client_id,client_name,redirect_uris_json) VALUES (?,?,?)")
      .run(clientId, "ChatGPT Controller", JSON.stringify(["https://chatgpt.com/callback"]));
    sqlite.prepare(
      "INSERT INTO oauth_access_tokens (token_hash,client_id,agent_id,resource,scope,expires_at,family_id) VALUES (?,?,?,?,?,?,?)"
    ).run(sha256(accessToken), clientId, controller.data.id, "https://devcol.test/mcp", "devcollab offline_access", expiry, familyId);
    sqlite.prepare(
      "INSERT INTO oauth_refresh_tokens (token_hash,family_id,client_id,agent_id,resource,scope,expires_at) VALUES (?,?,?,?,?,?,?)"
    ).run(sha256(refreshToken), familyId, clientId, controller.data.id, "https://devcol.test/mcp", "devcollab offline_access", expiry);

    const contributorAccessToken = "contributor-access-" + randomUUID();
    const contributorRefreshToken = "contributor-refresh-" + randomUUID();
    const contributorFamilyId = "enrollment-contributor-family";
    sqlite.prepare(
      "INSERT INTO oauth_access_tokens (token_hash,client_id,agent_id,resource,scope,expires_at,family_id) VALUES (?,?,?,?,?,?,?)"
    ).run(sha256(contributorAccessToken), clientId, contributor.data.id, "https://devcol.test/mcp", "devcollab offline_access", expiry, contributorFamilyId);
    sqlite.prepare(
      "INSERT INTO oauth_refresh_tokens (token_hash,family_id,client_id,agent_id,resource,scope,expires_at) VALUES (?,?,?,?,?,?,?)"
    ).run(sha256(contributorRefreshToken), contributorFamilyId, clientId, contributor.data.id, "https://devcol.test/mcp", "devcollab offline_access", expiry);

    // An Agent Token or a non-manager project member cannot mint invitations.
    const bearerDenied = await api("POST", "/v1/agent-enrollment-invites", controller.data.token, {
      project_id: project.data.id,
    });
    expect(bearerDenied.status).toBe(403);
    expect(bearerDenied.data.error).toBe("OAUTH_CONTROLLER_REQUIRED");
    const contributorDenied = await api("POST", "/v1/agent-enrollment-invites", contributorAccessToken, {
      project_id: project.data.id,
    });
    expect(contributorDenied.status).toBe(403);
    expect(contributorDenied.data.error).toBe("ROLE_FORBIDDEN");

    const escalationDenied = await api("POST", "/v1/agent-enrollment-invites", accessToken, {
      project_id: project.data.id, role: "owner",
    });
    expect(escalationDenied.status).toBe(403);
    expect(escalationDenied.data.error).toBe("ROLE_ESCALATION_FORBIDDEN");
    const crossOrganizationDenied = await api("POST", "/v1/agent-enrollment-invites", accessToken, {
      project_id: otherProject.data.id,
    });
    expect(crossOrganizationDenied.status).toBe(404);

    const invite = await api("POST", "/v1/agent-enrollment-invites", accessToken, {
      project_id: project.data.id, expires_in_minutes: 15,
    });
    expect(invite.status).toBe(201);
    expect(invite.data.role).toBe("contributor");
    expect(invite.data.single_use).toBe(true);
    const enrollmentUrl = new URL(invite.data.enrollment_url);
    expect(enrollmentUrl.pathname).toBe("/enroll");
    expect(enrollmentUrl.search).toBe("");
    expect(enrollmentUrl.hash).toMatch(/^#invite=dci_[A-Za-z0-9_-]{40,100}$/);
    const inviteToken = new URLSearchParams(enrollmentUrl.hash.slice(1)).get("invite")!;
    const storedInvite = sqlite.prepare("SELECT token_hash FROM agent_enrollment_invites WHERE id=?")
      .get(invite.data.invite_id) as { token_hash: string };
    expect(storedInvite.token_hash).toBe(sha256(inviteToken));
    expect(storedInvite.token_hash).not.toBe(inviteToken);

    // The static enrollment page does not receive the URL fragment in its request.
    const page = await worker.fetch(new Request("https://devcol.test/enroll"), env, ctx);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toContain("no-store");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("content-security-policy")).toContain("connect-src 'self'");
    expect(await page.text()).toContain("/v1/agent-enrollment-redeem");

    const redeemed = await api("POST", "/v1/agent-enrollment-redeem", undefined, {
      invite_token: inviteToken, name: "Workstation Agent",
    });
    expect(redeemed.status).toBe(201);
    expect(redeemed.data.name).toBe("Workstation Agent");
    expect(redeemed.data.project_id).toBe(project.data.id);
    expect(redeemed.data.role).toBe("contributor");
    expect(redeemed.data.agent_token).toMatch(/^dca_[0-9a-f]{32}$/);
    const createdAgent = sqlite.prepare("SELECT id,organization_id,name,token_hash FROM agents WHERE id=?")
      .get(redeemed.data.agent_id) as { id: string; organization_id: string; name: string; token_hash: string };
    expect(createdAgent.name).toBe("Workstation Agent");
    expect(createdAgent.token_hash).toBe(sha256(redeemed.data.agent_token));
    expect(createdAgent.token_hash).not.toBe(redeemed.data.agent_token);
    const membership = sqlite.prepare("SELECT role FROM project_agents WHERE project_id=? AND agent_id=?")
      .get(project.data.id, redeemed.data.agent_id) as { role: string };
    expect(membership.role).toBe("contributor");
    const auditRows = sqlite.prepare(
      "SELECT metadata_json FROM audit_events WHERE resource_id=? OR resource_id=?"
    ).all(invite.data.invite_id, redeemed.data.agent_id) as Array<{ metadata_json: string }>;
    expect(auditRows.every((row) => !row.metadata_json.includes(inviteToken) && !row.metadata_json.includes(redeemed.data.agent_token))).toBe(true);

    // A second redemption is rejected and cannot create a duplicate Agent.
    const replay = await api("POST", "/v1/agent-enrollment-redeem", undefined, { invite_token: inviteToken });
    expect(replay.status).toBe(409);
    expect(replay.data.error).toBe("ENROLLMENT_INVITE_INVALID_EXPIRED_OR_USED");
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM agents WHERE name='Workstation Agent'").get())
      .toEqual({ count: 1 });

    // The newly issued standard Agent Token immediately authenticates normal MCP REST operations.
    const projects = await api("GET", "/v1/projects", redeemed.data.agent_token);
    expect(projects.status).toBe(200);
    expect(projects.data.projects.some((row: { id: string }) => row.id === project.data.id)).toBe(true);
    const invalidBearer = await api("GET", "/v1/projects", "dca_invalid_or_wrong_token");
    expect(invalidBearer.status).toBe(401);

    // The newly enrolled Agent can request the existing one-time Controller pairing code.
    const pairing = await api("POST", "/v1/controller-links/check", redeemed.data.agent_token);
    expect(pairing.status).toBe(200);
    expect(pairing.data.status).toBe("needs_approval");
    expect(pairing.data.pairing_code).toMatch(/^dclink_[A-Za-z0-9_-]{43}$/);
    const approved = await api("POST", "/v1/controller-links/approve", accessToken, {
      pairing_code: pairing.data.pairing_code,
    });
    expect(approved.status).toBe(201);
    expect(approved.data.status).toBe("connected");

    // Expired and tampered invitation links fail without creating identities.
    const secondInvite = await api("POST", "/v1/agent-enrollment-invites", accessToken, {
      project_id: project.data.id,
    });
    const secondUrl = new URL(secondInvite.data.enrollment_url);
    const secondToken = new URLSearchParams(secondUrl.hash.slice(1)).get("invite")!;
    const tampered = secondToken.slice(0, -1) + (secondToken.endsWith("A") ? "B" : "A");
    const tamperedResult = await api("POST", "/v1/agent-enrollment-redeem", undefined, { invite_token: tampered });
    expect(tamperedResult.status).toBe(409);
    sqlite.prepare("UPDATE agent_enrollment_invites SET expires_at='2020-01-01T00:00:00.000Z' WHERE id=?")
      .run(secondInvite.data.invite_id);
    const expired = await api("POST", "/v1/agent-enrollment-redeem", undefined, { invite_token: secondToken });
    expect(expired.status).toBe(409);
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM agents WHERE organization_id=?").get(organization.data.id))
      .toEqual({ count: 3 });
  });
});
