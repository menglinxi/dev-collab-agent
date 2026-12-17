import { connectHubResponse } from "./connect-hub";
import { createAgentMcpHandler } from "./mcp";
import { handleAdminDashboard } from "./admin-dashboard";
import { authenticateOAuthToken, handleOAuth } from "./oauth";
import { handleControllerLinkRequest } from "./controller-links";
import { handleEnrollmentInviteRequest, handlePublicEnrollmentRequest } from "./enrollment";
import { handlePublicSelfEnrollmentRequest } from "./public-enrollment";
import { canManageProject, clampLeaseSeconds, isGitCommitSha, isGitHubCommitUrl } from "./domain";
export interface Env {
  DB: D1Database;
  BOOTSTRAP_ADMIN_TOKEN: string;
  ENVIRONMENT: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  IP_HASH_SECRET?: string;
}

export type Actor = {
  id: string;
  organization_id: string;
  name: string;
  auth_type?: "agent_token" | "oauth";
  oauth_client_id?: string | null;
  oauth_client_name?: string | null;
  oauth_family_id?: string | null;
};
type Json = Record<string, unknown>;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function body(request: Request): Promise<Json> {
  try { return await request.json() as Json; } catch { throw new Error("INVALID_JSON"); }
}

async function audit(env: Env, org: string, actor: Actor | { id: string }, action: string, type: string, resource: string, metadata: Json = {}) {
  await env.DB.prepare("INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, resource_type, resource_id, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id(), org, "agent", actor.id, action, type, resource, JSON.stringify(metadata)).run();
}

async function authenticate(request: Request, env: Env): Promise<Actor | null> {
  const value = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!value) return null;
  const hash = await sha256(value);
  let row = await env.DB.prepare("SELECT id, organization_id, name FROM agents WHERE token_hash = ? AND status != 'revoked'").bind(hash).first<Actor>();
  if (row) {
    row.auth_type = "agent_token";
  } else {
    const oauth = await authenticateOAuthToken(value, env, (request.headers.get("x-devcollab-resource-origin") || new URL(request.url).origin) + "/mcp");
    if (oauth) {
      row = await env.DB.prepare("SELECT id, organization_id, name FROM agents WHERE id=? AND status!='revoked'").bind(oauth.id).first<Actor>();
      if (row) {
        row.auth_type = "oauth";
        row.oauth_client_id = oauth.client_id;
        row.oauth_client_name = oauth.client_name;
        row.oauth_family_id = oauth.family_id;
      }
    }
  }
  if (!row) return null;
  await env.DB.prepare("UPDATE agents SET status='online', last_seen_at=? WHERE id=?").bind(now(), row.id).run();
  return row;
}

function requireString(value: unknown, field: string, max = 5000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("INVALID_" + field.toUpperCase());
  return value.trim();
}

async function requireActiveSession(env: Env, actor: Actor, projectId: string, sessionId: string) {
  return env.DB.prepare("SELECT id FROM agent_sessions WHERE id=? AND organization_id=? AND project_id=? AND agent_id=? AND status='active'")
    .bind(sessionId, actor.organization_id, projectId, actor.id).first<{ id: string }>();
}

async function requireProjectRole(env: Env, actor: Actor, projectId: string) {
  return env.DB.prepare("SELECT role FROM project_agents WHERE project_id=? AND agent_id=?")
    .bind(projectId, actor.id).first<{ role: string }>();
}

async function requireActiveOwnedSession(env: Env, actor: Actor, sessionId: string) {
  return env.DB.prepare("SELECT id FROM agent_sessions WHERE id=? AND organization_id=? AND agent_id=? AND status='active'")
    .bind(sessionId, actor.organization_id, actor.id).first<{ id: string }>();
}

function randomCapability(prefix: string): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const encoded = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return prefix + encoded;
}

async function requireControllerSession(
  env: Env,
  actor: Actor,
  sessionId: string,
  capability: string,
) {
  if (actor.auth_type !== "oauth" || !actor.oauth_family_id || !actor.oauth_client_id) return null;
  const tokenHash = await sha256(capability);
  return env.DB.prepare(
    `SELECT id, organization_id, controller_agent_id, oauth_client_id, oauth_family_id, status
       FROM controller_sessions
      WHERE id=? AND organization_id=? AND controller_agent_id=?
        AND oauth_client_id=? AND oauth_family_id=?
        AND token_hash=? AND status='active'
        AND EXISTS (
          SELECT 1 FROM oauth_refresh_tokens r
           WHERE r.family_id=controller_sessions.oauth_family_id
             AND r.agent_id=controller_sessions.controller_agent_id
             AND r.revoked_at IS NULL AND r.used_at IS NULL AND r.expires_at>?
        )`
  ).bind(sessionId, actor.organization_id, actor.id, actor.oauth_client_id, actor.oauth_family_id, tokenHash, now())
    .first<{ id: string; organization_id: string; controller_agent_id: string; oauth_client_id: string; oauth_family_id: string; status: string }>();
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/") return connectHubResponse(env.TURNSTILE_SITE_KEY ?? "");
  if (request.method === "GET" && url.pathname === "/health") return json({ ok: true, service: "dev-collab-agent", environment: env.ENVIRONMENT ?? "unknown" });
  if (request.method === "GET" && url.pathname === "/health/ready") {
    try {
      await env.DB.prepare("SELECT 1").first();
      await env.DB.prepare("SELECT COUNT(*) AS count FROM oauth_access_tokens").first();
      await env.DB.prepare("SELECT COUNT(*) AS count FROM oauth_refresh_tokens").first();
      await env.DB.prepare("SELECT COUNT(*) AS count FROM agent_controller_links").first();
      await env.DB.prepare("SELECT COUNT(*) AS count FROM controller_sessions").first();
      await env.DB.prepare("SELECT COUNT(*) AS count FROM agent_enrollment_invites").first();
      return json({ ok: true, ready: true, checks: { worker: "ok", d1: "ok", oauth_schema: "ok", controller_links: "ok", controller_sessions: "ok", enrollment_invites: "ok" }, environment: env.ENVIRONMENT ?? "unknown" });
    } catch {
      return json({ ok: false, ready: false, checks: { worker: "ok", d1: "error_or_migration_pending", oauth_schema: "error_or_migration_pending", controller_links: "error_or_migration_pending", controller_sessions: "error_or_migration_pending", enrollment_invites: "error_or_migration_pending" } }, 503);
    }
  }

  const selfEnrollmentResponse = await handlePublicSelfEnrollmentRequest(request, env);
  if (selfEnrollmentResponse) return selfEnrollmentResponse;

  const publicEnrollmentResponse = await handlePublicEnrollmentRequest(request, env);
  if (publicEnrollmentResponse) return publicEnrollmentResponse;

  // Bootstrap operations are only available with a separately configured secret.
  if (request.headers.get("authorization") === `Bearer ${env.BOOTSTRAP_ADMIN_TOKEN}`) {
    if (request.method === "POST" && url.pathname === "/v1/organizations") {
      const data = await body(request);
      const orgId = id();
      const name = requireString(data.name, "name", 120);
      const slug = requireString(data.slug, "slug", 80).toLowerCase();
      await env.DB.prepare("INSERT INTO organizations (id,name,slug) VALUES (?,?,?)").bind(orgId,name,slug).run();
      return json({ id: orgId, name, slug }, 201);
    }
    const revokeMatch = url.pathname.match(/^\/v1\/agents\/([^/]+)\/revoke$/);
    if (request.method === "POST" && revokeMatch) {
      const result = await env.DB.prepare("UPDATE agents SET status='revoked', revoked_at=? WHERE id=? AND status!='revoked'").bind(now(), revokeMatch[1]).run();
      if (!result.meta.changes) return json({ error: "AGENT_NOT_FOUND_OR_REVOKED" }, 404);
      return json({ ok: true, agent_id: revokeMatch[1], status: "revoked" });
    }
    const rotateMatch = url.pathname.match(/^\/v1\/agents\/([^/]+)\/rotate-token$/);
    if (request.method === "POST" && rotateMatch) {
      const token = "dca_" + crypto.randomUUID().replaceAll("-", "");
      const result = await env.DB.prepare("UPDATE agents SET token_hash=?, status='offline', revoked_at=NULL WHERE id=? AND status!='revoked'").bind(await sha256(token), rotateMatch[1]).run();
      if (!result.meta.changes) return json({ error: "AGENT_NOT_FOUND_OR_REVOKED" }, 404);
      return json({ agent_id: rotateMatch[1], token, warning: "New token shown once; previous token is invalid immediately." });
    }
    if (request.method === "POST" && url.pathname === "/v1/agents") {
      const data = await body(request);
      const org = requireString(data.organization_id, "organization_id", 80);
      const name = requireString(data.name, "name", 120);
      const agentId = id();
      const token = `dca_${crypto.randomUUID().replaceAll("-", "")}`;
      await env.DB.prepare("INSERT INTO agents (id,organization_id,name,kind,token_hash) VALUES (?,?,?,?,?)")
        .bind(agentId, org, name, typeof data.kind === "string" ? data.kind : "external", await sha256(token)).run();
      return json({ id: agentId, name, token, warning: "Token is shown once. Store it securely; only its hash is retained." }, 201);
    }
  }

  const actor = await authenticate(request, env);
  if (!actor) return json({ error: "UNAUTHORIZED" }, 401);
  const controllerLinkResponse = await handleControllerLinkRequest(request, env, actor);
  if (controllerLinkResponse) return controllerLinkResponse;
  const enrollmentInviteResponse = await handleEnrollmentInviteRequest(request, env, actor);
  if (enrollmentInviteResponse) return enrollmentInviteResponse;
  const org = actor.organization_id;
  if (request.method === "GET" && url.pathname === "/v1/connection/health") {
    const currentNow = now();
    const [sessions, accessByClient, refreshByClient] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS count FROM agent_sessions WHERE agent_id=? AND status='active'").bind(actor.id).first<{count:number}>(),
      env.DB.prepare("SELECT t.client_id, c.client_name, COUNT(*) AS count, MIN(t.expires_at) AS next_expiry, COUNT(DISTINCT t.family_id) AS families FROM oauth_access_tokens t LEFT JOIN oauth_clients c ON c.client_id=t.client_id WHERE t.agent_id=? AND t.revoked_at IS NULL AND t.expires_at>? GROUP BY t.client_id, c.client_name ORDER BY t.client_id").bind(actor.id, currentNow).all<{client_id:string;client_name:string|null;count:number;next_expiry:string|null;families:number}>(),
      env.DB.prepare("SELECT t.client_id, c.client_name, COUNT(*) AS count, MIN(t.expires_at) AS next_expiry, COUNT(DISTINCT t.family_id) AS families FROM oauth_refresh_tokens t LEFT JOIN oauth_clients c ON c.client_id=t.client_id WHERE t.agent_id=? AND t.revoked_at IS NULL AND t.used_at IS NULL AND t.expires_at>? GROUP BY t.client_id, c.client_name ORDER BY t.client_id").bind(actor.id, currentNow).all<{client_id:string;client_name:string|null;count:number;next_expiry:string|null;families:number}>(),
    ]);
    const clientMap = new Map<string, {
      client_id: string;
      client_name: string | null;
      active_access_tokens: number;
      next_access_expiry: string | null;
      active_refresh_tokens: number;
      next_refresh_expiry: string | null;
      active_families: number;
    }>();
    for (const a of accessByClient.results) {
      clientMap.set(a.client_id, {
        client_id: a.client_id,
        client_name: a.client_name ?? null,
        active_access_tokens: Number(a.count) || 0,
        next_access_expiry: a.next_expiry ?? null,
        active_refresh_tokens: 0,
        next_refresh_expiry: null,
        active_families: Number(a.families) || 0,
      });
    }
    for (const r of refreshByClient.results) {
      const existing = clientMap.get(r.client_id) ?? {
        client_id: r.client_id,
        client_name: r.client_name ?? null,
        active_access_tokens: 0,
        next_access_expiry: null,
        active_refresh_tokens: 0,
        next_refresh_expiry: null,
        active_families: 0,
      };
      existing.active_refresh_tokens = Number(r.count) || 0;
      existing.next_refresh_expiry = r.next_expiry ?? null;
      existing.active_families = Math.max(existing.active_families, Number(r.families) || 0);
      clientMap.set(r.client_id, existing);
    }
    const clients = [...clientMap.values()];
    const scoped = actor.oauth_client_id ? clients.filter((c) => c.client_id === actor.oauth_client_id) : clients;
    const totalAccess = scoped.reduce((sum, c) => sum + c.active_access_tokens, 0);
    const totalRefresh = scoped.reduce((sum, c) => sum + c.active_refresh_tokens, 0);
    const minExpiry = (vals: Array<string | null>) => vals.filter((v): v is string => Boolean(v)).sort()[0] ?? null;
    return json({
      ok: true,
      agent: { id: actor.id, status: "online" },
      auth: {
        type: actor.auth_type ?? "agent_token",
        client_id: actor.oauth_client_id ?? null,
        client_name: actor.oauth_client_name ?? null,
        family_id: actor.oauth_family_id ?? null,
      },
      sessions: { active: sessions?.count ?? 0 },
      oauth: {
        scope: actor.oauth_client_id ? "client" : "agent",
        client_id: actor.oauth_client_id ?? null,
        active_access_tokens: totalAccess,
        next_access_expiry: minExpiry(scoped.map((c) => c.next_access_expiry)),
        active_refresh_tokens: totalRefresh,
        next_refresh_expiry: minExpiry(scoped.map((c) => c.next_refresh_expiry)),
        clients: scoped,
      },
      checked_at: currentNow,
    });
  }


  // Controller Sessions are distinct from executor agent_sessions. Each ChatGPT
  // conversation stores one high-entropy capability; OAuth alone does not identify
  // a browser tab or conversation.
  if (request.method === "POST" && url.pathname === "/v1/controller-sessions") {
    if (actor.auth_type !== "oauth" || !actor.oauth_client_id || !actor.oauth_family_id) {
      return json({ error: "OAUTH_CONTROLLER_REQUIRED" }, 403);
    }
    const activeGrant = await env.DB.prepare(
      "SELECT 1 FROM oauth_refresh_tokens WHERE family_id=? AND agent_id=? AND revoked_at IS NULL AND used_at IS NULL AND expires_at>? LIMIT 1"
    ).bind(actor.oauth_family_id, actor.id, now()).first();
    if (!activeGrant) return json({ error: "CONTROLLER_OAUTH_GRANT_INACTIVE" }, 403);
    const data = await body(request);
    const sessionId = id();
    const capability = randomCapability("dcs_");
    await env.DB.prepare(
      "INSERT INTO controller_sessions (id,organization_id,controller_agent_id,oauth_client_id,oauth_family_id,label,status,token_hash) VALUES (?,?,?,?,?,?,'active',?)"
    ).bind(sessionId, org, actor.id, actor.oauth_client_id, actor.oauth_family_id,
      typeof data.label === "string" ? data.label.slice(0, 160) : "", await sha256(capability)).run();
    await audit(env, org, actor, "controller_session.created", "controller_session", sessionId, {
      oauth_client_id: actor.oauth_client_id
    });
    return json({
      controller_session_id: sessionId,
      controller_session_token: capability,
      status: "active",
      token_warning: "This capability is shown once. Store it in this ChatGPT conversation and pass it to every Controller Session tool call. Do not share it with other conversations."
    }, 201);
  }

  const controllerSessionClose = url.pathname.match(new RegExp("^/v1/controller-sessions/([^/]+)/close$"));
  if (controllerSessionClose && request.method === "POST") {
    const data = await body(request);
    const session = await requireControllerSession(
      env, actor, controllerSessionClose[1],
      requireString(data.controller_session_token, "controller_session_token", 200)
    );
    if (!session) return json({ error: "CONTROLLER_SESSION_INVALID_OR_INACTIVE" }, 403);
    const timestamp = now();
    await env.DB.prepare("UPDATE controller_sessions SET status='closed',closed_at=?,last_seen_at=? WHERE id=? AND status='active'")
      .bind(timestamp, timestamp, session.id).run();
    await audit(env, org, actor, "controller_session.closed", "controller_session", session.id);
    return json({ ok: true, controller_session_id: session.id, status: "closed" });
  }

  if (request.method === "POST" && url.pathname === "/v1/controller/tasks") {
    const data = await body(request);
    const sessionId = requireString(data.controller_session_id, "controller_session_id", 80);
    const session = await requireControllerSession(env, actor, sessionId,
      requireString(data.controller_session_token, "controller_session_token", 200));
    if (!session) return json({ error: "CONTROLLER_SESSION_INVALID_OR_INACTIVE" }, 403);
    const projectId = requireString(data.project_id, "project_id", 80);
    const member = await requireProjectRole(env, actor, projectId);
    if (!member) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    if (member.role === "reader") return json({ error: "ROLE_FORBIDDEN" }, 403);
    const project = await env.DB.prepare("SELECT baseline_sha FROM projects WHERE id=? AND organization_id=?")
      .bind(projectId, org).first<{ baseline_sha: string | null }>();
    if (!project) return json({ error: "NOT_FOUND" }, 404);
    const assignedAgentId = data.assigned_agent_id == null ? null : requireString(data.assigned_agent_id, "assigned_agent_id", 80);
    if (assignedAgentId) {
      const assignee = await env.DB.prepare(
        "SELECT a.id FROM agents a JOIN project_agents pa ON pa.agent_id=a.id WHERE a.id=? AND a.organization_id=? AND pa.project_id=? AND a.status!='revoked'"
      ).bind(assignedAgentId, org, projectId).first();
      if (!assignee) return json({ error: "ASSIGNEE_NOT_IN_PROJECT" }, 400);
    }
    const taskId = id();
    const taskKey = requireString(data.task_key, "task_key", 32).toUpperCase();
    const title = requireString(data.title, "title", 240);
    const workstreamId = typeof data.workstream_id === "string" && data.workstream_id.trim()
      ? data.workstream_id.trim().slice(0, 120) : id();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO tasks (id,organization_id,project_id,task_key,title,description,priority,baseline_sha,acceptance_criteria,assigned_agent_id,origin_controller_session_id,workstream_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(taskId, org, projectId, taskKey, title,
          typeof data.description === "string" ? data.description.slice(0, 20000) : "",
          Number.isInteger(data.priority) ? data.priority : 3, project.baseline_sha,
          JSON.stringify(Array.isArray(data.acceptance_criteria) ? data.acceptance_criteria : []),
          assignedAgentId, session.id, workstreamId),
      env.DB.prepare("UPDATE controller_sessions SET last_seen_at=? WHERE id=? AND status='active'").bind(now(), session.id),
      env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'task.created','task',?,?)")
        .bind(id(), org, actor.id, taskId, JSON.stringify({ origin_controller_session_id: session.id, workstream_id: workstreamId }))
    ]);
    return json({ id: taskId, task_key: taskKey, title, status: "READY",
      origin_controller_session_id: session.id, workstream_id: workstreamId }, 201);
  }

  if (request.method === "POST" && url.pathname === "/v1/controller/tasks/list") {
    const data = await body(request);
    const session = await requireControllerSession(env, actor,
      requireString(data.controller_session_id, "controller_session_id", 80),
      requireString(data.controller_session_token, "controller_session_token", 200));
    if (!session) return json({ error: "CONTROLLER_SESSION_INVALID_OR_INACTIVE" }, 403);
    const projectId = requireString(data.project_id, "project_id", 80);
    const member = await requireProjectRole(env, actor, projectId);
    if (!member) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    const after = typeof data.updated_after === "string" ? data.updated_after : "1970-01-01T00:00:00.000Z";
    const rows = await env.DB.prepare(
      "SELECT * FROM tasks WHERE organization_id=? AND project_id=? AND origin_controller_session_id=? AND updated_at>? ORDER BY updated_at ASC LIMIT 100"
    ).bind(org, projectId, session.id, after).all();
    await env.DB.prepare("UPDATE controller_sessions SET last_seen_at=? WHERE id=?").bind(now(), session.id).run();
    return json({ tasks: rows.results });
  }

  if (request.method === "POST" && url.pathname === "/v1/controller/messages") {
    const data = await body(request);
    const session = await requireControllerSession(env, actor,
      requireString(data.controller_session_id, "controller_session_id", 80),
      requireString(data.controller_session_token, "controller_session_token", 200));
    if (!session) return json({ error: "CONTROLLER_SESSION_INVALID_OR_INACTIVE" }, 403);
    const projectId = requireString(data.project_id, "project_id", 80);
    const member = await requireProjectRole(env, actor, projectId);
    if (!member) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    if (member.role === "reader") return json({ error: "ROLE_FORBIDDEN" }, 403);
    const recipientId = typeof data.recipient_agent_id === "string" ? data.recipient_agent_id : null;
    if (recipientId) {
      const recipient = await env.DB.prepare(
        "SELECT 1 FROM project_agents pa JOIN agents a ON a.id=pa.agent_id WHERE pa.project_id=? AND pa.agent_id=? AND a.organization_id=? AND a.status!='revoked'"
      ).bind(projectId, recipientId, org).first();
      if (!recipient) return json({ error: "RECIPIENT_NOT_IN_PROJECT" }, 400);
    }
    const taskId = typeof data.task_id === "string" ? data.task_id : null;
    if (taskId) {
      const task = await env.DB.prepare(
        "SELECT id,assigned_agent_id,claimed_by_agent_id FROM tasks WHERE id=? AND organization_id=? AND project_id=? AND origin_controller_session_id=?"
      ).bind(taskId, org, projectId, session.id).first<{ id: string; assigned_agent_id: string | null; claimed_by_agent_id: string | null }>();
      if (!task) return json({ error: "TASK_NOT_IN_CONTROLLER_SESSION" }, 404);
    }
    const messageId = id();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO messages (id,organization_id,project_id,task_id,sender_agent_id,recipient_agent_id,body,sender_controller_session_id) VALUES (?,?,?,?,?,?,?,?)")
        .bind(messageId, org, projectId, taskId, actor.id, recipientId,
          requireString(data.body, "body", 20000), session.id),
      env.DB.prepare("UPDATE controller_sessions SET last_seen_at=? WHERE id=? AND status='active'").bind(now(), session.id),
      env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'message.sent','message',?,?)")
        .bind(id(), org, actor.id, messageId, JSON.stringify({ sender_controller_session_id: session.id }))
    ]);
    return json({ id: messageId, sender_controller_session_id: session.id }, 201);
  }

  if (request.method === "POST" && url.pathname === "/v1/controller/messages/list") {
    const data = await body(request);
    const session = await requireControllerSession(env, actor,
      requireString(data.controller_session_id, "controller_session_id", 80),
      requireString(data.controller_session_token, "controller_session_token", 200));
    if (!session) return json({ error: "CONTROLLER_SESSION_INVALID_OR_INACTIVE" }, 403);
    const projectId = requireString(data.project_id, "project_id", 80);
    const member = await requireProjectRole(env, actor, projectId);
    if (!member) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    const after = typeof data.after === "string" ? data.after : "1970-01-01T00:00:00.000Z";
    const rows = await env.DB.prepare(
      "SELECT * FROM messages WHERE organization_id=? AND project_id=? AND (sender_controller_session_id=? OR recipient_controller_session_id=?) AND created_at>? ORDER BY created_at ASC LIMIT 100"
    ).bind(org, projectId, session.id, session.id, after).all();
    await env.DB.prepare("UPDATE controller_sessions SET last_seen_at=? WHERE id=?").bind(now(), session.id).run();
    return json({ messages: rows.results, controller_session_id: session.id });
  }

  if (request.method === "POST" && url.pathname === "/v1/sessions") {
    const data = await body(request);
    const projectId = requireString(data.project_id, "project_id", 80);
    const member = await env.DB.prepare("SELECT 1 FROM project_agents WHERE project_id=? AND agent_id=?").bind(projectId, actor.id).first();
    if (!member) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    const sessionId = id();
    const label = typeof data.label === "string" ? data.label.slice(0, 160) : "";
    await env.DB.prepare("INSERT INTO agent_sessions (id,organization_id,project_id,agent_id,label) VALUES (?,?,?,?,?)")
      .bind(sessionId, org, projectId, actor.id, label).run();
    await audit(env, org, actor, "session.created", "session", sessionId, { project_id: projectId });
    return json({ id: sessionId, project_id: projectId, agent_id: actor.id, status: "active" }, 201);
  }

  if (request.method === "GET" && url.pathname === "/v1/sessions") {
    const projectId = url.searchParams.get("project_id");
    if (!projectId) return json({ error: "PROJECT_ID_REQUIRED" }, 400);
    const rows = await env.DB.prepare("SELECT id,project_id,agent_id,label,status,created_at,last_seen_at,closed_at FROM agent_sessions WHERE organization_id=? AND project_id=? AND agent_id=? ORDER BY created_at DESC")
      .bind(org, projectId, actor.id).all();
    return json({ sessions: rows.results });
  }

  const handoffMatch = url.pathname.match(/^\/v1\/sessions\/([^/]+)\/handoff$/);
  if (handoffMatch && request.method === "POST") {
    const fromSessionId = handoffMatch[1];
    // A Stop hook or host adapter may retry after the server committed but before
    // the caller received the response. Return the original handoff instead of
    // attempting a second transfer (UNIQUE(from_session_id)).
    const existing = await env.DB.prepare("SELECT h.id,h.from_session_id,h.to_session_id,h.task_id,h.packet_json,h.status,h.created_at,t.claim_id,t.lease_expires_at FROM session_handoffs h LEFT JOIN tasks t ON t.id=h.task_id WHERE h.from_session_id=? AND h.organization_id=? AND h.agent_id=?")
      .bind(fromSessionId, org, actor.id).first<{ id: string; from_session_id: string; to_session_id: string; task_id: string | null; packet_json: string; status: string; created_at: string; claim_id: string | null; lease_expires_at: string | null }>();
    if (existing) {
      const successor = await env.DB.prepare("SELECT status FROM agent_sessions WHERE id=? AND organization_id=? AND agent_id=?")
        .bind(existing.to_session_id, org, actor.id).first<{ status: string }>();
      return json({
        handoff_id: existing.id, from_session_id: existing.from_session_id, session_id: existing.to_session_id,
        status: successor?.status || "unknown", task_id: existing.task_id, claim_id: existing.claim_id,
        lease_expires_at: existing.lease_expires_at, packet: JSON.parse(existing.packet_json), idempotent_replay: true
      });
    }
    const source = await env.DB.prepare("SELECT id,project_id,label FROM agent_sessions WHERE id=? AND organization_id=? AND agent_id=? AND status='active'")
      .bind(fromSessionId, org, actor.id).first<{ id: string; project_id: string; label: string }>();
    if (!source) return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 409);
    const data = await body(request);
    const packet = data.packet;
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) return json({ error: "HANDOFF_PACKET_REQUIRED" }, 400);
    const packetJson = JSON.stringify(packet);
    if (packetJson.length > 30000) return json({ error: "HANDOFF_PACKET_TOO_LARGE" }, 413);
    const taskId = typeof data.task_id === "string" ? data.task_id : null;
    const claimId = typeof data.claim_id === "string" ? data.claim_id : null;
    if (Boolean(taskId) !== Boolean(claimId)) return json({ error: "TASK_AND_CLAIM_REQUIRED_TOGETHER" }, 400);
    const handoffId = id();
    const toSessionId = id();
    const nextClaimId = taskId ? id() : null;
    const timestamp = now();
    const leaseExpires = new Date(Date.now() + 180000).toISOString();
    if (taskId) {
      const ownedTask = await env.DB.prepare("SELECT id FROM tasks WHERE id=? AND organization_id=? AND project_id=? AND claimed_by_agent_id=? AND claimed_session_id=? AND claim_id=? AND lease_expires_at>? AND status IN ('CLAIMED','IN_PROGRESS','BLOCKED')")
        .bind(taskId, org, source.project_id, actor.id, fromSessionId, claimId, timestamp).first();
      if (!ownedTask) return json({ error: "CLAIM_INVALID_OR_EXPIRED" }, 409);
    }
    const statements = [
      env.DB.prepare("INSERT INTO agent_sessions (id,organization_id,project_id,agent_id,label) VALUES (?,?,?,?,?)")
        .bind(toSessionId, org, source.project_id, actor.id, (source.label || "session").slice(0, 120) + " (handoff)"),
      env.DB.prepare("INSERT INTO session_handoffs (id,organization_id,project_id,agent_id,from_session_id,to_session_id,task_id,reason,context_used_tokens,context_window_tokens,packet_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .bind(handoffId, org, source.project_id, actor.id, fromSessionId, toSessionId, taskId, typeof data.reason === "string" ? data.reason.slice(0, 80) : "context_threshold",
          Number.isSafeInteger(data.context_used_tokens) ? data.context_used_tokens : null,
          Number.isSafeInteger(data.context_window_tokens) ? data.context_window_tokens : null, packetJson),
      ...(taskId ? [env.DB.prepare("UPDATE tasks SET claimed_session_id=?,claim_id=?,lease_expires_at=?,updated_at=? WHERE id=? AND organization_id=? AND claimed_by_agent_id=? AND claimed_session_id=? AND claim_id=? AND lease_expires_at>?")
        .bind(toSessionId, nextClaimId, leaseExpires, timestamp, taskId, org, actor.id, fromSessionId, claimId, timestamp)] : []),
      env.DB.prepare("UPDATE agent_sessions SET status='closed',closed_at=?,last_seen_at=? WHERE id=? AND status='active' AND (? IS NULL OR EXISTS (SELECT 1 FROM tasks WHERE id=? AND claimed_session_id=? AND claim_id=?))").bind(timestamp, timestamp, fromSessionId, taskId, taskId, toSessionId, nextClaimId)
    ];
    const results = await env.DB.batch(statements);
    if (taskId && !results[2]?.meta?.changes) {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM session_handoffs WHERE id=?").bind(handoffId),
        env.DB.prepare("DELETE FROM agent_sessions WHERE id=?").bind(toSessionId)
      ]);
      return json({ error: "CLAIM_INVALID_OR_EXPIRED" }, 409);
    }
    await audit(env, org, actor, "session.handed_off", "session", fromSessionId, { handoff_id: handoffId, to_session_id: toSessionId, task_id: taskId });
    return json({ handoff_id: handoffId, from_session_id: fromSessionId, session_id: toSessionId, status: "active",
      task_id: taskId, claim_id: nextClaimId, lease_expires_at: taskId ? leaseExpires : null, packet });
  }

  const handoffRead = url.pathname.match(/^\/v1\/handoffs\/([^/]+)$/);
  if (handoffRead && request.method === "GET") {
    const row = await env.DB.prepare("SELECT id,project_id,from_session_id,to_session_id,task_id,reason,context_used_tokens,context_window_tokens,packet_json,status,created_at FROM session_handoffs WHERE id=? AND organization_id=? AND agent_id=?")
      .bind(handoffRead[1], org, actor.id).first<{ id: string; to_session_id: string; packet_json: string; status: string }>();
    if (!row) return json({ error: "HANDOFF_NOT_FOUND" }, 404);
    if (row.status === "pending") {
      await env.DB.prepare("UPDATE session_handoffs SET status='consumed',consumed_at=? WHERE id=? AND status='pending'").bind(now(), row.id).run();
    }
    return json({ ...row, packet: JSON.parse(row.packet_json), packet_json: undefined });
  }

  const sessionAction = url.pathname.match(/^\/v1\/sessions\/([^/]+)\/(resume|heartbeat|close)$/);
  if (sessionAction && request.method === "POST") {
    const sessionId = sessionAction[1];
    const action = sessionAction[2];
    const session = await env.DB.prepare("SELECT id,status FROM agent_sessions WHERE id=? AND organization_id=? AND agent_id=?")
      .bind(sessionId, org, actor.id).first<{ id: string; status: string }>();
    if (!session) return json({ error: "SESSION_NOT_FOUND" }, 404);
    if (session.status === "closed") return json({ error: "SESSION_CLOSED" }, 409);
    if (action === "close") {
      await env.DB.batch([
        env.DB.prepare("UPDATE agent_sessions SET status='closed',closed_at=?,last_seen_at=? WHERE id=? AND status!='closed'").bind(now(), now(), sessionId),
        env.DB.prepare("UPDATE tasks SET lease_expires_at=?,updated_at=? WHERE claimed_session_id=? AND status IN ('CLAIMED','IN_PROGRESS','BLOCKED')").bind(now(), now(), sessionId)
      ]);
      await audit(env, org, actor, "session.closed", "session", sessionId);
      return json({ ok: true, id: sessionId, status: "closed" });
    }
    await env.DB.prepare("UPDATE agent_sessions SET status='active',last_seen_at=? WHERE id=? AND status!='closed'").bind(now(), sessionId).run();
    return json({ ok: true, id: sessionId, status: "active", resumed: action === "resume" });
  }

  if (request.method === "GET" && url.pathname === "/v1/projects") {
    const rows = await env.DB.prepare("SELECT p.* FROM projects p JOIN project_agents pa ON pa.project_id=p.id WHERE p.organization_id=? AND pa.agent_id=? ORDER BY p.created_at DESC")
      .bind(org, actor.id).all();
    return json({ projects: rows.results });
  }

  if (request.method === "POST" && url.pathname === "/v1/projects") {
    const data = await body(request);
    const projectId = id();
    const key = requireString(data.project_key, "project_key", 24).toUpperCase();
    const name = requireString(data.name, "name", 160);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO projects (id,organization_id,project_key,name,repository_url,default_branch,baseline_sha,tech_stack,phase) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(projectId, org, key, name, typeof data.repository_url === "string" ? data.repository_url : null, typeof data.default_branch === "string" ? data.default_branch : "main", typeof data.baseline_sha === "string" ? data.baseline_sha : null, typeof data.tech_stack === "string" ? data.tech_stack : null, "planning"),
      env.DB.prepare("INSERT INTO project_agents (project_id,agent_id,role) VALUES (?,?, 'owner')").bind(projectId, actor.id),
      env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'project.created','project',?,'{}')").bind(id(), org, actor.id, projectId)
    ]);
    return json({ id: projectId, project_key: key, name }, 201);
  }

  const projectMatch = url.pathname.match(/^\/v1\/projects\/([^/]+)$/);
  if (request.method === "GET" && projectMatch) {
    const project = await env.DB.prepare("SELECT p.* FROM projects p JOIN project_agents pa ON pa.project_id=p.id WHERE p.organization_id=? AND p.id=? AND pa.agent_id=?")
      .bind(org, projectMatch[1], actor.id).first();
    return project ? json(project) : json({ error: "NOT_FOUND" }, 404);
  }

  const taskCollection = url.pathname.match(/^\/v1\/projects\/([^/]+)\/tasks$/);
  if (taskCollection && request.method === "POST") {
    const projectId = taskCollection[1];
    const member = await env.DB.prepare("SELECT 1 FROM project_agents WHERE project_id=? AND agent_id=?").bind(projectId, actor.id).first();
    const role = await requireProjectRole(env, actor, projectId);
    if (!role) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    if (role.role === "reader") return json({ error: "ROLE_FORBIDDEN" }, 403);
    const data = await body(request);
    const taskId = id();
    const taskKey = requireString(data.task_key, "task_key", 32).toUpperCase();
    const title = requireString(data.title, "title", 240);
    const description = typeof data.description === "string" ? data.description.slice(0, 20000) : "";
    const assignedAgentId = data.assigned_agent_id == null ? null : requireString(data.assigned_agent_id, "assigned_agent_id", 80);
    if (assignedAgentId) {
      const assignee = await env.DB.prepare("SELECT a.id FROM agents a JOIN project_agents pa ON pa.agent_id=a.id WHERE a.id=? AND a.organization_id=? AND pa.project_id=? AND a.status!='revoked'")
        .bind(assignedAgentId, org, projectId).first();
      if (!assignee) return json({ error: "ASSIGNEE_NOT_IN_PROJECT" }, 400);
    }
    const project = await env.DB.prepare("SELECT baseline_sha, organization_id FROM projects WHERE id=? AND organization_id=?").bind(projectId, org).first<{baseline_sha:string|null;organization_id:string}>();
    if (!project) return json({error:"NOT_FOUND"},404);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO tasks (id,organization_id,project_id,task_key,title,description,priority,baseline_sha,acceptance_criteria,assigned_agent_id) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .bind(taskId, org, projectId, taskKey, title, description, Number.isInteger(data.priority) ? data.priority : 3, typeof data.baseline_sha === "string" ? data.baseline_sha : project.baseline_sha, JSON.stringify(Array.isArray(data.acceptance_criteria) ? data.acceptance_criteria : []), assignedAgentId),
      env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'task.created','task',?, '{}')").bind(id(),org,actor.id,taskId)
    ]);
    return json({ id: taskId, task_key: taskKey, title, status: "READY" }, 201);
  }

  if (request.method === "GET" && url.pathname === "/v1/tasks") {
    const projectId = url.searchParams.get("project_id");
    if (!projectId) return json({error:"PROJECT_ID_REQUIRED"},400);
    const sessionId = url.searchParams.get("session_id");
    if (!sessionId || !(await requireActiveSession(env, actor, projectId, sessionId))) return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 403);
    const rows = await env.DB.prepare("SELECT t.* FROM tasks t JOIN project_agents pa ON pa.project_id=t.project_id WHERE t.organization_id=? AND t.project_id=? AND pa.agent_id=? AND (t.claimed_session_id IS NULL OR t.claimed_session_id=?) ORDER BY t.priority ASC,t.created_at ASC")
      .bind(org, projectId, actor.id, sessionId).all();
    return json({ tasks: rows.results });
  }

  if (request.method === "POST" && url.pathname === "/v1/tasks/claim") {
    const data = await body(request);
    const projectId = requireString(data.project_id, "project_id", 80);
    const sessionId = requireString(data.session_id, "session_id", 80);
    if (!(await requireActiveSession(env, actor, projectId, sessionId))) return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 403);
    const member = await requireProjectRole(env, actor, projectId);
    if (!member) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    if (member.role === "reader") return json({ error: "ROLE_FORBIDDEN" }, 403);
    const leaseSeconds = clampLeaseSeconds(data.lease_seconds);
    const claimId = id();
    const expires = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    const row = await env.DB.prepare(`UPDATE tasks SET status='CLAIMED', claimed_by_agent_id=?, claimed_session_id=?, claim_id=?, lease_expires_at=?, updated_at=?, retry_count=retry_count+1, last_error=NULL WHERE id=(SELECT t.id FROM tasks t JOIN project_agents pa ON pa.project_id=t.project_id WHERE t.organization_id=? AND t.project_id=? AND pa.agent_id=? AND (t.assigned_agent_id IS NULL OR t.assigned_agent_id=?) AND ((t.status='READY' OR t.status IN ('CLAIMED','IN_PROGRESS','BLOCKED')) AND t.retry_count<t.max_attempts AND (t.status='READY' OR t.lease_expires_at < ?) OR (t.status='FAILED' AND t.retry_count<t.max_attempts AND (t.next_attempt_at IS NULL OR t.next_attempt_at<=?))) ORDER BY t.priority ASC,t.created_at ASC LIMIT 1) RETURNING id,task_key,title,description,status,baseline_sha,claimed_session_id,claim_id,lease_expires_at,retry_count,max_attempts,last_error`)
      .bind(actor.id, sessionId, claimId, expires, now(), org, projectId, actor.id, actor.id, now(), now()).first();
    if (!row) return json({ task: null, message: "NO_TASK_AVAILABLE" });
    await audit(env, org, actor, "task.claimed", "task", String((row as {id:string}).id), { claim_id: claimId, lease_expires_at: expires });
    return json({ task: row });
  }

  const taskStatus = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/status$/);
  if (taskStatus && request.method === "POST") {
    const data = await body(request);
    const status = requireString(data.status, "status", 20).toUpperCase();
    const allowed = ["IN_PROGRESS","REVIEW","ACCEPTANCE","DONE","BLOCKED","FAILED","CANCELLED"];
    if (!allowed.includes(status)) return json({error:"INVALID_STATUS"},400);
    const claimId = requireString(data.claim_id, "claim_id", 80);
    const sessionId = requireString(data.session_id, "session_id", 80);
    const resultSha = typeof data.result_sha === "string" ? data.result_sha : null;
    const nextAttemptAt = status === "FAILED" ? new Date(Date.now() + 15000).toISOString() : null;
    const failureReason = status === "FAILED" && typeof data.error === "string" ? data.error.slice(0, 2000) : null;
    if (status === "DONE") {
      return json({ error: "REVIEWER_APPROVAL_REQUIRED" }, 403);
    }
    if (!(await requireActiveOwnedSession(env, actor, sessionId))) return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 409);
    const result = await env.DB.prepare("UPDATE tasks SET status=?,result_sha=COALESCE(?,result_sha),next_attempt_at=CASE WHEN ?='FAILED' THEN ? ELSE next_attempt_at END,last_error=CASE WHEN ?='FAILED' THEN ? ELSE last_error END,updated_at=? WHERE id=? AND organization_id=? AND claimed_by_agent_id=? AND claimed_session_id=? AND claim_id=? AND lease_expires_at>?")
      .bind(status,resultSha,status,nextAttemptAt,status,failureReason,now(),taskStatus[1],org,actor.id,sessionId,claimId,now()).run();
    if (!result.meta.changes) return json({error:"CLAIM_INVALID_OR_EXPIRED"},409);
    await audit(env,org,actor,"task.status_changed","task",taskStatus[1],{status,result_sha:resultSha});
    return json({ok:true,status});
  }

  if (request.method === "POST" && url.pathname === "/v1/heartbeat") {
    await env.DB.prepare("UPDATE agents SET status='online',last_seen_at=? WHERE id=? AND organization_id=?").bind(now(),actor.id,org).run();
    return json({ok:true,agent_id:actor.id,server_time:now()});
  }

  if (request.method === "POST" && url.pathname === "/v1/messages") {
    const data = await body(request);
    const projectId = requireString(data.project_id,"project_id",80);
    const member = await requireProjectRole(env, actor, projectId);
    if (!member) return json({error:"PROJECT_FORBIDDEN"},403);
    if (member.role === "reader") return json({ error: "ROLE_FORBIDDEN" }, 403);
    const recipientId = typeof data.recipient_agent_id === "string" ? data.recipient_agent_id : null;
    if (recipientId) {
      const recipient = await env.DB.prepare("SELECT 1 FROM project_agents pa JOIN agents a ON a.id=pa.agent_id WHERE pa.project_id=? AND pa.agent_id=? AND a.organization_id=? AND a.status!='revoked'").bind(projectId, recipientId, org).first();
      if (!recipient) return json({ error: "RECIPIENT_NOT_IN_PROJECT" }, 400);
    }
    const taskId = typeof data.task_id === "string" ? data.task_id : null;
    if (taskId) {
      const task = await env.DB.prepare("SELECT 1 FROM tasks WHERE id=? AND project_id=? AND organization_id=?").bind(taskId, projectId, org).first();
      if (!task) return json({ error: "TASK_NOT_IN_PROJECT" }, 400);
    }
    const sessionId = typeof data.session_id === "string" ? data.session_id : null;
    if (sessionId && !(await requireActiveSession(env, actor, projectId, sessionId))) return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 403);
    const recipientSessionId = typeof data.recipient_session_id === "string" ? data.recipient_session_id : null;
    if (recipientSessionId) {
      const recipientSession = await env.DB.prepare("SELECT id,agent_id FROM agent_sessions WHERE id=? AND organization_id=? AND project_id=? AND status='active'").bind(recipientSessionId, org, projectId).first<{ id: string; agent_id: string }>();
      if (!recipientSession) return json({ error: "RECIPIENT_SESSION_NOT_IN_PROJECT" }, 400);
      if (recipientId && recipientSession.agent_id !== recipientId) return json({ error: "RECIPIENT_SESSION_AGENT_MISMATCH" }, 400);
    }
    const messageId = id();
    await env.DB.prepare("INSERT INTO messages (id,organization_id,project_id,task_id,sender_agent_id,recipient_agent_id,body,sender_session_id,recipient_session_id) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(messageId,org,projectId,taskId,actor.id,recipientId,requireString(data.body,"body",20000),sessionId,recipientSessionId).run();
    await audit(env,org,actor,"message.sent","message",messageId);
    return json({id:messageId},201);
  }

  if (request.method === "GET" && url.pathname === "/v1/messages") {
    const projectId = url.searchParams.get("project_id");
    if (!projectId) return json({error:"PROJECT_ID_REQUIRED"},400);
    const sessionId = url.searchParams.get("session_id");
    if (!sessionId || !(await requireActiveSession(env, actor, projectId, sessionId))) return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 403);
    // Sender history is visible in its originating session. Direct messages are
    // visible to the addressed Agent; broadcasts are visible to every project member.
    // recipient_session_id narrows delivery to one specific active recipient session.
    const rows = await env.DB.prepare("SELECT * FROM (SELECT m.* FROM messages m JOIN project_agents pa ON pa.project_id=m.project_id WHERE m.organization_id=? AND m.project_id=? AND pa.agent_id=? AND ((m.sender_agent_id=? AND m.sender_controller_session_id IS NULL AND (m.sender_session_id IS NULL OR m.sender_session_id=?)) OR ((m.recipient_agent_id IS NULL OR m.recipient_agent_id=?) AND m.recipient_controller_session_id IS NULL AND (m.recipient_session_id IS NULL OR m.recipient_session_id=?))) ORDER BY m.created_at DESC LIMIT 100) ORDER BY created_at ASC")
      .bind(org,projectId,actor.id,actor.id,sessionId,actor.id,sessionId).all();
    return json({messages:rows.results});
  }

  if (request.method === "GET" && url.pathname === "/v1/agents") {
    const rows = await env.DB.prepare("SELECT id,name,kind,status,last_seen_at,created_at FROM agents WHERE organization_id=? ORDER BY created_at").bind(org).all();
    return json({agents:rows.results});
  }

  const memberAdd = url.pathname.match(/^\/v1\/projects\/([^/]+)\/agents$/);
  if (memberAdd && request.method === "POST") {
    const roleRow = await env.DB.prepare("SELECT role FROM project_agents WHERE project_id=? AND agent_id=?").bind(memberAdd[1], actor.id).first();
    const role = roleRow && typeof roleRow === "object" ? (roleRow as {role:string}).role : "";
    if (!canManageProject(role)) return json({ error: "ROLE_FORBIDDEN" }, 403);
    const data = await body(request);
    const targetId = requireString(data.agent_id, "agent_id", 80);
    const targetRole = typeof data.role === "string" ? data.role : "contributor";
    if (!["maintainer", "contributor", "reviewer", "reader"].includes(targetRole)) return json({ error: "INVALID_ROLE" }, 400);
    const target = await env.DB.prepare("SELECT id FROM agents WHERE id=? AND organization_id=? AND status!='revoked'").bind(targetId, org).first();
    if (!target) return json({ error: "AGENT_NOT_FOUND" }, 404);
    await env.DB.prepare("INSERT INTO project_agents (project_id,agent_id,role) VALUES (?,?,?) ON CONFLICT(project_id,agent_id) DO UPDATE SET role=excluded.role").bind(memberAdd[1], targetId, targetRole).run();
    await audit(env, org, actor, "project.agent_added", "project", memberAdd[1], { agent_id: targetId, role: targetRole });
    return json({ ok: true, project_id: memberAdd[1], agent_id: targetId, role: targetRole }, 201);
  }

  const memberRemove = url.pathname.match(/^\/v1\/projects\/([^/]+)\/agents\/([^/]+)$/);
  if (memberRemove && request.method === "DELETE") {
    const roleRow = await env.DB.prepare("SELECT role FROM project_agents WHERE project_id=? AND agent_id=?").bind(memberRemove[1], actor.id).first();
    const role = roleRow && typeof roleRow === "object" ? (roleRow as {role:string}).role : "";
    if (!["owner", "maintainer"].includes(role)) return json({ error: "ROLE_FORBIDDEN" }, 403);
    if (memberRemove[2] === actor.id) return json({ error: "CANNOT_REMOVE_SELF" }, 400);
    const result = await env.DB.prepare("DELETE FROM project_agents WHERE project_id=? AND agent_id=? AND role!='owner'").bind(memberRemove[1], memberRemove[2]).run();
    if (!result.meta.changes) return json({ error: "MEMBER_NOT_FOUND_OR_OWNER" }, 404);
    await audit(env, org, actor, "project.agent_removed", "project", memberRemove[1], { agent_id: memberRemove[2] });
    return json({ ok: true });
  }

  const leaseMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/lease$/);
  if (leaseMatch && request.method === "POST") {
    const data = await body(request);
    const claimId = requireString(data.claim_id, "claim_id", 80);
    const sessionId = requireString(data.session_id, "session_id", 80);
    const leaseSeconds = Math.min(900, Math.max(30, Number(data.lease_seconds) || 180));
    const expires = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    if (!(await requireActiveOwnedSession(env, actor, sessionId))) return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 409);
    const result = await env.DB.prepare("UPDATE tasks SET lease_expires_at=?,updated_at=? WHERE id=? AND organization_id=? AND claimed_by_agent_id=? AND claimed_session_id=? AND claim_id=? AND lease_expires_at>? AND status IN ('CLAIMED','IN_PROGRESS','BLOCKED')").bind(expires, now(), leaseMatch[1], org, actor.id, sessionId, claimId, now()).run();
    if (!result.meta.changes) return json({ error: "CLAIM_INVALID_OR_EXPIRED" }, 409);
    await audit(env, org, actor, "task.lease_renewed", "task", leaseMatch[1], { lease_expires_at: expires });
    return json({ ok: true, lease_expires_at: expires });
  }

  const reportMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/report$/);
  if (reportMatch && request.method === "POST") {
    const data = await body(request);
    const claimId = requireString(data.claim_id, "claim_id", 80);
    const sessionId = requireString(data.session_id, "session_id", 80);
    const resultSha = requireString(data.result_sha, "result_sha", 64);
    if (!isGitCommitSha(resultSha)) return json({ error: "INVALID_RESULT_SHA" }, 400);
    const commitUrl = typeof data.commit_url === "string" ? data.commit_url : null;
    if (commitUrl && !isGitHubCommitUrl(commitUrl)) return json({ error: "INVALID_COMMIT_URL" }, 400);
    const testSummary = typeof data.test_summary === "string" ? data.test_summary.slice(0, 4000) : null;
    const evidence = Array.isArray(data.evidence) ? data.evidence.slice(0, 20) : [];
    if (evidence.some((item) => typeof item !== "string" || item.length > 1000)) return json({ error: "INVALID_EVIDENCE" }, 400);
    if (!(await requireActiveOwnedSession(env, actor, sessionId))) return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 409);
    const reportedAt = now();
    const reportBody = [
      "Task delivery report",
      "Task: " + reportMatch[1],
      "Result SHA: " + resultSha,
      commitUrl ? "Commit: " + commitUrl : "",
      testSummary ? "Tests: " + testSummary : "",
      evidence.length ? "Evidence: " + evidence.join(", ") : ""
    ].filter(Boolean).join("\n");
    const results = await env.DB.batch([
      env.DB.prepare("UPDATE tasks SET result_sha=?,commit_url=?,test_summary=?,evidence_json=?,updated_at=? WHERE id=? AND organization_id=? AND claimed_by_agent_id=? AND claimed_session_id=? AND claim_id=? AND lease_expires_at>?")
        .bind(resultSha, commitUrl, testSummary, JSON.stringify(evidence), reportedAt, reportMatch[1], org, actor.id, sessionId, claimId, reportedAt),
      env.DB.prepare(
        "INSERT INTO messages (id,organization_id,project_id,task_id,sender_agent_id,recipient_agent_id,body,recipient_controller_session_id) " +
        "SELECT ?,t.organization_id,t.project_id,t.id,?,cs.controller_agent_id,?,t.origin_controller_session_id FROM tasks t " +
        "JOIN controller_sessions cs ON cs.id=t.origin_controller_session_id AND cs.status='active' " +
        "WHERE t.id=? AND t.organization_id=? AND t.claimed_by_agent_id=? AND t.claimed_session_id=? AND t.claim_id=? AND t.lease_expires_at>? AND t.result_sha=? AND t.updated_at=?"
      ).bind(id(), actor.id, reportBody, reportMatch[1], org, actor.id, sessionId, claimId, reportedAt, resultSha, reportedAt),
      env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'task.reported','task',?,?)")
        .bind(id(), org, actor.id, reportMatch[1], JSON.stringify({ result_sha: resultSha, has_commit_url: Boolean(commitUrl), evidence_count: evidence.length }))
    ]);
    if (!results[0]?.meta?.changes) return json({ error: "CLAIM_INVALID_OR_EXPIRED" }, 409);
    const controllerDelivery = Number(results[1]?.meta?.changes ?? 0) > 0;
    return json({ ok: true, result_sha: resultSha, commit_url: commitUrl, evidence_count: evidence.length,
      controller_delivery: controllerDelivery ? "queued" : "no_active_controller_session" });
  }

  const taskReply = url.pathname.match(new RegExp("^/v1/tasks/([^/]+)/reply-to-controller$"));
  if (taskReply && request.method === "POST") {
    const data = await body(request);
    const claimId = requireString(data.claim_id, "claim_id", 80);
    const sessionId = requireString(data.session_id, "session_id", 80);
    if (!(await requireActiveOwnedSession(env, actor, sessionId))) {
      return json({ error: "SESSION_INVALID_OR_INACTIVE" }, 409);
    }
    const task = await env.DB.prepare(
      "SELECT t.id,t.project_id,t.origin_controller_session_id,cs.controller_agent_id,cs.status AS controller_status " +
      "FROM tasks t LEFT JOIN controller_sessions cs ON cs.id=t.origin_controller_session_id " +
      "WHERE t.id=? AND t.organization_id=? AND t.claimed_by_agent_id=? AND t.claimed_session_id=? AND t.claim_id=? AND t.lease_expires_at>?"
    ).bind(taskReply[1], org, actor.id, sessionId, claimId, now()).first<{
      id: string; project_id: string; origin_controller_session_id: string | null;
      controller_agent_id: string | null; controller_status: string | null;
    }>();
    if (!task) return json({ error: "CLAIM_INVALID_OR_EXPIRED" }, 409);
    if (!task.origin_controller_session_id || !task.controller_agent_id) {
      return json({ error: "TASK_HAS_NO_CONTROLLER_ORIGIN" }, 409);
    }
    if (task.controller_status !== "active") {
      return json({ error: "CONTROLLER_SESSION_CLOSED" }, 409);
    }
    const messageId = id();
    const messageBody = requireString(data.body, "body", 20000);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO messages (id,organization_id,project_id,task_id,sender_agent_id,recipient_agent_id,body,recipient_controller_session_id) VALUES (?,?,?,?,?,?,?,?)")
        .bind(messageId, org, task.project_id, task.id, actor.id, task.controller_agent_id, messageBody, task.origin_controller_session_id),
      env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'message.sent','message',?,?)")
        .bind(id(), org, actor.id, messageId, JSON.stringify({ recipient_controller_session_id: task.origin_controller_session_id, task_id: task.id }))
    ]);
    return json({ id: messageId, task_id: task.id, recipient_controller_session_id: task.origin_controller_session_id }, 201);
  }

  const approveMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/approve$/);
  if (approveMatch && request.method === "POST") {
    const task = await env.DB.prepare("SELECT id,project_id,status,claimed_by_agent_id,result_sha,commit_url FROM tasks WHERE id=? AND organization_id=?")
      .bind(approveMatch[1], org).first<{ id: string; project_id: string; status: string; claimed_by_agent_id: string | null; result_sha: string | null; commit_url: string | null }>();
    if (!task) return json({ error: "NOT_FOUND" }, 404);
    if (task.claimed_by_agent_id === actor.id) return json({ error: "SELF_APPROVAL_FORBIDDEN" }, 403);
    const roleRow = await env.DB.prepare("SELECT role FROM project_agents WHERE project_id=? AND agent_id=?").bind(task.project_id, actor.id).first<{ role: string }>();
    if (!roleRow || !["owner", "maintainer", "reviewer"].includes(roleRow.role)) return json({ error: "ROLE_FORBIDDEN" }, 403);
    if (!["REVIEW", "ACCEPTANCE"].includes(task.status)) return json({ error: "TASK_NOT_IN_REVIEW" }, 409);
    if (!task.result_sha || !task.commit_url) return json({ error: "DELIVERY_EVIDENCE_REQUIRED" }, 409);
    const data = await body(request).catch(() => ({} as Json));
    const comment = typeof data.comment === "string" ? data.comment.slice(0, 2000) : null;
    const approveRes = await env.DB.prepare("UPDATE tasks SET status='DONE',updated_at=? WHERE id=? AND organization_id=? AND status IN ('REVIEW','ACCEPTANCE')").bind(now(), task.id, org).run();
    if (!approveRes.meta.changes) return json({ error: "TASK_NOT_IN_REVIEW" }, 409);
    await audit(env, org, actor, "task.approved", "task", task.id, { result_sha: task.result_sha, comment });
    return json({ ok: true, id: task.id, status: "DONE", approved_by: actor.id });
  }

  return json({ error: "NOT_FOUND" }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const adminResponse = await handleAdminDashboard(request, env);
      if (adminResponse) return adminResponse;
      const oauthResponse = await handleOAuth(request, env);
      if (oauthResponse) return oauthResponse;
      if (new URL(request.url).pathname === "/mcp") {
        const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
        if (!token || !(await authenticate(request, env))) return new Response(JSON.stringify({ error: "UNAUTHORIZED" }), {
          status: 401,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
            "www-authenticate": 'Bearer resource_metadata="' + new URL(request.url).origin + '/.well-known/oauth-protected-resource", scope="devcollab"' }
        });
        const mcpHandler = createAgentMcpHandler(async (method, path, payload) => {
          const headers = new Headers({ authorization: "Bearer " + token, "x-devcollab-resource-origin": new URL(request.url).origin });
          if (payload) headers.set("content-type", "application/json");
          const internalRequest = new Request("https://devcollab.internal" + path, {
            method, headers, body: payload ? JSON.stringify(payload) : undefined
          });
          return handle(internalRequest, env);
        });
        return await mcpHandler(request, env, ctx);
      }
      return await handle(request, env);
    }
    catch (error) {
      const message = error instanceof Error ? error.message : "INTERNAL_ERROR";
      const clientError = message.startsWith("INVALID_");
      return json({ error: clientError ? message : "INTERNAL_ERROR" }, clientError ? 400 : 500);
    }
  }
};
