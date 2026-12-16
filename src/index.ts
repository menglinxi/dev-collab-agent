export interface Env {
  DB: D1Database;
  BOOTSTRAP_ADMIN_TOKEN: string;
  ENVIRONMENT: string;
}

type Actor = { id: string; organization_id: string; name: string };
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
  const row = await env.DB.prepare("SELECT id, organization_id, name FROM agents WHERE token_hash = ? AND status != 'revoked'").bind(hash).first<Actor>();
  if (!row) return null;
  await env.DB.prepare("UPDATE agents SET status='online', last_seen_at=? WHERE id=?").bind(now(), row.id).run();
  return row;
}

function requireString(value: unknown, field: string, max = 5000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("INVALID_" + field.toUpperCase());
  return value.trim();
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") return json({ ok: true, service: "dev-collab-agent", environment: env.ENVIRONMENT ?? "unknown" });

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
  const org = actor.organization_id;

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

  const projectAgents = url.pathname.match(/^\/v1\/projects\/([^/]+)\/agents$/);
  if (projectAgents && request.method === "POST") {
    const projectId = projectAgents[1];
    const membership = await env.DB.prepare("SELECT role FROM project_agents WHERE project_id=? AND agent_id=?").bind(projectId, actor.id).first<{ role: string }>();
    if (!membership || !["owner", "maintainer"].includes(membership.role)) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    const data = await body(request);
    const targetAgentId = requireString(data.agent_id, "agent_id", 80);
    const role = typeof data.role === "string" ? data.role : "contributor";
    if (!["owner", "maintainer", "contributor", "reviewer", "reader"].includes(role)) return json({ error: "INVALID_ROLE" }, 400);
    const targetAgent = await env.DB.prepare("SELECT id FROM agents WHERE id=? AND organization_id=? AND status!='revoked'").bind(targetAgentId, org).first();
    if (!targetAgent) return json({ error: "AGENT_NOT_FOUND" }, 404);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO project_agents (project_id,agent_id,role) VALUES (?,?,?) ON CONFLICT(project_id,agent_id) DO UPDATE SET role=excluded.role").bind(projectId, targetAgentId, role),
      env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'project.agent_added','project',?,?)").bind(id(), org, actor.id, projectId, JSON.stringify({ agent_id: targetAgentId, role }))
    ]);
    return json({ ok: true, project_id: projectId, agent_id: targetAgentId, role }, 201);
  }

  const taskCollection = url.pathname.match(/^\/v1\/projects\/([^/]+)\/tasks$/);
  if (taskCollection && request.method === "POST") {
    const projectId = taskCollection[1];
    const member = await env.DB.prepare("SELECT 1 FROM project_agents WHERE project_id=? AND agent_id=?").bind(projectId, actor.id).first();
    if (!member) return json({ error: "PROJECT_FORBIDDEN" }, 403);
    const data = await body(request);
    const taskId = id();
    const taskKey = requireString(data.task_key, "task_key", 32).toUpperCase();
    const title = requireString(data.title, "title", 240);
    const description = typeof data.description === "string" ? data.description.slice(0, 20000) : "";
    const project = await env.DB.prepare("SELECT baseline_sha, organization_id FROM projects WHERE id=? AND organization_id=?").bind(projectId, org).first<{baseline_sha:string|null;organization_id:string}>();
    if (!project) return json({error:"NOT_FOUND"},404);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO tasks (id,organization_id,project_id,task_key,title,description,priority,baseline_sha,acceptance_criteria) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(taskId, org, projectId, taskKey, title, description, Number.isInteger(data.priority) ? data.priority : 3, typeof data.baseline_sha === "string" ? data.baseline_sha : project.baseline_sha, JSON.stringify(Array.isArray(data.acceptance_criteria) ? data.acceptance_criteria : [])),
      env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'task.created','task',?, '{}')").bind(id(),org,actor.id,taskId)
    ]);
    return json({ id: taskId, task_key: taskKey, title, status: "READY" }, 201);
  }

  if (request.method === "GET" && url.pathname === "/v1/tasks") {
    const projectId = url.searchParams.get("project_id");
    if (!projectId) return json({error:"PROJECT_ID_REQUIRED"},400);
    const rows = await env.DB.prepare("SELECT t.* FROM tasks t JOIN project_agents pa ON pa.project_id=t.project_id WHERE t.organization_id=? AND t.project_id=? AND pa.agent_id=? ORDER BY t.priority ASC,t.created_at ASC")
      .bind(org, projectId, actor.id).all();
    return json({ tasks: rows.results });
  }

  if (request.method === "POST" && url.pathname === "/v1/tasks/claim") {
    const data = await body(request);
    const projectId = requireString(data.project_id, "project_id", 80);
    const leaseSeconds = Math.min(900, Math.max(30, Number(data.lease_seconds) || 180));
    const claimId = id();
    const expires = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    const row = await env.DB.prepare(`UPDATE tasks SET status='CLAIMED', claimed_by_agent_id=?, claim_id=?, lease_expires_at=?, updated_at=? WHERE id=(SELECT t.id FROM tasks t JOIN project_agents pa ON pa.project_id=t.project_id WHERE t.organization_id=? AND t.project_id=? AND pa.agent_id=? AND (t.assigned_agent_id IS NULL OR t.assigned_agent_id=?) AND (t.status='READY' OR (t.status='CLAIMED' AND t.lease_expires_at < ?)) ORDER BY t.priority ASC,t.created_at ASC LIMIT 1) RETURNING id,task_key,title,description,status,baseline_sha,claim_id,lease_expires_at`)
      .bind(actor.id, claimId, expires, now(), org, projectId, actor.id, actor.id, now()).first();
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
    const resultSha = typeof data.result_sha === "string" ? data.result_sha : null;
    const result = await env.DB.prepare("UPDATE tasks SET status=?,result_sha=COALESCE(?,result_sha),updated_at=? WHERE id=? AND organization_id=? AND claimed_by_agent_id=? AND claim_id=? AND lease_expires_at>?")
      .bind(status,resultSha,now(),taskStatus[1],org,actor.id,claimId,now()).run();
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
    const member = await env.DB.prepare("SELECT 1 FROM project_agents WHERE project_id=? AND agent_id=?").bind(projectId,actor.id).first();
    if (!member) return json({error:"PROJECT_FORBIDDEN"},403);
    const messageId = id();
    await env.DB.prepare("INSERT INTO messages (id,organization_id,project_id,task_id,sender_agent_id,recipient_agent_id,body) VALUES (?,?,?,?,?,?,?)")
      .bind(messageId,org,projectId,typeof data.task_id==="string"?data.task_id:null,actor.id,typeof data.recipient_agent_id==="string"?data.recipient_agent_id:null,requireString(data.body,"body",20000)).run();
    await audit(env,org,actor,"message.sent","message",messageId);
    return json({id:messageId},201);
  }

  if (request.method === "GET" && url.pathname === "/v1/messages") {
    const projectId = url.searchParams.get("project_id");
    if (!projectId) return json({error:"PROJECT_ID_REQUIRED"},400);
    const rows = await env.DB.prepare("SELECT m.* FROM messages m JOIN project_agents pa ON pa.project_id=m.project_id WHERE m.organization_id=? AND m.project_id=? AND pa.agent_id=? AND (m.recipient_agent_id IS NULL OR m.recipient_agent_id=?) ORDER BY m.created_at DESC LIMIT 100")
      .bind(org,projectId,actor.id,actor.id).all();
    return json({messages:rows.results});
  }

  if (request.method === "GET" && url.pathname === "/v1/agents") {
    const rows = await env.DB.prepare("SELECT id,name,kind,status,last_seen_at,created_at FROM agents WHERE organization_id=? ORDER BY created_at").bind(org).all();
    return json({agents:rows.results});
  }

  return json({ error: "NOT_FOUND" }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try { return await handle(request, env); }
    catch (error) {
      const message = error instanceof Error ? error.message : "INTERNAL_ERROR";
      const clientError = message.startsWith("INVALID_");
      return json({ error: clientError ? message : "INTERNAL_ERROR" }, clientError ? 400 : 500);
    }
  }
};
