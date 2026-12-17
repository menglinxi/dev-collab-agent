import type { Actor, Env } from "./index";

const ALLOWED_INVITE_ROLES = new Set(["contributor", "reviewer", "reader", "maintainer"]);

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "pragma": "no-cache",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const now = () => new Date().toISOString();

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomCode(prefix: string, byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${prefix}${b64}`;
}

async function readBody(request: Request): Promise<{ isForm: boolean; fields: Record<string, unknown> }> {
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const fields: Record<string, unknown> = {};
    for (const [k, v] of form.entries()) {
      if (typeof v === "string") fields[k] = v;
    }
    return { isForm: true, fields };
  }
  const parsed = await request.json().catch(() => null);
  return {
    isForm: false,
    fields: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {},
  };
}

function renderEnrollForm(errorMessage?: string): string {
  const alertHtml = errorMessage
    ? `<div style="background:#3f1d24;border:1px solid #f43f5e;color:#fecdd3;padding:12px 14px;border-radius:10px;margin-bottom:16px">${esc(errorMessage)}</div>`
    : "";
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DevCollab Agent Enrollment</title>
<body style="margin:0;background:#0b1020;color:#f5f7ff;font:15px/1.6 system-ui,-apple-system,sans-serif">
<main style="max-width:560px;margin:8vh auto;padding:28px;background:#121b31;border:1px solid #263653;border-radius:16px">
  <h1 style="margin:0 0 8px;font-size:22px">Enroll Generic DevCollab Agent</h1>
  <p style="margin:0 0 20px;color:#aab8d0">Redeem a single-use enrollment invite to issue one standard <code>dca_</code> Agent Token for Codex, Antigravity, Claude Code, Cursor, or any MCP client.</p>
  ${alertHtml}
  <form method="post" action="/enroll" autocomplete="off">
    <label style="display:block;margin-bottom:14px">
      <span style="display:block;margin-bottom:6px;color:#cbd5e1">One-Time Enrollment Invite Code</span>
      <input id="invite_code" name="invite_code" type="password" required placeholder="dcenv_..." style="box-sizing:border-box;width:100%;padding:12px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#f8fafc">
    </label>
    <label style="display:block;margin-bottom:18px">
      <span style="display:block;margin-bottom:6px;color:#cbd5e1">Agent Display Name (optional)</span>
      <input id="agent_name" name="agent_name" type="text" maxlength="80" placeholder="e.g. Codex-Mac / Cursor-Work" style="box-sizing:border-box;width:100%;padding:12px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#f8fafc">
    </label>
    <button type="submit" style="padding:12px 20px;border:0;border-radius:10px;background:#38bdf8;color:#082f49;font-weight:700;cursor:pointer">Issue One-Time Agent Token</button>
  </form>
  <p style="margin:18px 0 0;color:#94a3b8;font-size:13px">Security: Do not use Bootstrap Admin Token or ChatGPT OAuth Token here. The issued Agent Token is shown once and never stored in plaintext.</p>
</main>
<script>
(function(){
  try{
    var h = location.hash || "";
    if(h.indexOf("#invite=") === 0){
      var code = decodeURIComponent(h.slice(8));
      var el = document.getElementById("invite_code");
      if(el && code) el.value = code;
      history.replaceState(null, "", location.pathname);
    }
  }catch(e){}
})();
</script>
</body>
</html>`;
}

function renderTokenResult(params: {
  agentId: string;
  agentName: string;
  token: string;
  mcpUrl: string;
  projectId: string | null;
  projectRole: string;
}): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DevCollab Agent Token Issued (Shown Once)</title>
<body style="margin:0;background:#0b1020;color:#f5f7ff;font:15px/1.6 system-ui,-apple-system,sans-serif">
<main style="max-width:640px;margin:6vh auto;padding:28px;background:#121b31;border:1px solid #263653;border-radius:16px">
  <h1 style="margin:0 0 8px;font-size:22px;color:#42d6a4">Agent Enrolled Successfully</h1>
  <p style="margin:0 0 16px;color:#fde68a"><strong>Copy this Agent Token now.</strong> It is displayed only once and cannot be retrieved again.</p>
  <div style="background:#0f172a;border:1px solid #334155;border-radius:10px;padding:14px;margin-bottom:14px">
    <div style="font-size:12px;color:#94a3b8;margin-bottom:6px">DEVCOLLAB_AGENT_TOKEN</div>
    <code id="issued_token" style="word-break:break-all;color:#6ee7f9">${esc(params.token)}</code>
    <div style="margin-top:10px">
      <button type="button" onclick="navigator.clipboard&&navigator.clipboard.writeText(document.getElementById('issued_token').textContent)" style="padding:8px 14px;border:0;border-radius:8px;background:#38bdf8;color:#082f49;font-weight:700;cursor:pointer">Copy Token</button>
    </div>
  </div>
  <ul style="margin:0 0 16px;padding-left:20px;color:#cbd5e1">
    <li>Agent ID: <code>${esc(params.agentId)}</code> (${esc(params.agentName)})</li>
    <li>Project Scope: <code>${esc(params.projectId ?? "organization-only")}</code> (role: <code>${esc(params.projectRole)}</code>)</li>
    <li>MCP Endpoint: <code>${esc(params.mcpUrl)}</code></li>
  </ul>
  <pre style="margin:0;padding:14px;background:#0f172a;border:1px solid #334155;border-radius:10px;overflow:auto;color:#e2e8f0;font-size:13px"># Store token in an environment variable (never commit to git):
# ~/.codex/config.toml
[mcp_servers.devcollab]
url = "${esc(params.mcpUrl)}"
bearer_token_env_var = "DEVCOLLAB_AGENT_TOKEN"</pre>
  <p style="margin:14px 0 0;color:#94a3b8;font-size:13px">After connecting MCP, call <code>devcollab_check_controller_link</code> to pair this Agent with your ChatGPT Controller.</p>
</main>
</body>
</html>`;
}

export async function handlePublicEnrollmentRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/enroll") return null;

  if (request.method === "GET") {
    return html(renderEnrollForm());
  }

  if (request.method === "POST") {
    const { isForm, fields } = await readBody(request);
    const inviteCode = typeof fields.invite_code === "string" ? fields.invite_code.trim() : "";
    const requestedName = typeof fields.agent_name === "string" ? fields.agent_name.trim().slice(0, 80) : "";

    const fail = (error: string, message: string, status: number) =>
      isForm ? html(renderEnrollForm(message), status) : json({ error, message }, status);

    if (!inviteCode || inviteCode.length > 200 || !inviteCode.startsWith("dcenv_")) {
      return fail("INVALID_INVITE", "Invalid enrollment invite code.", 400);
    }

    const inviteHash = await sha256(inviteCode);
    const existing = await env.DB.prepare(
      `SELECT id, organization_id, project_id, project_role, default_agent_name, expires_at, redeemed_at, revoked_at
         FROM agent_enrollment_invites
        WHERE invite_hash = ?`
    ).bind(inviteHash).first<{
      id: string;
      organization_id: string;
      project_id: string | null;
      project_role: string;
      default_agent_name: string;
      expires_at: string;
      redeemed_at: string | null;
      revoked_at: string | null;
    }>();

    if (!existing) {
      return fail("INVITE_NOT_FOUND", "Enrollment invite not found or tampered.", 404);
    }
    if (existing.revoked_at) {
      return fail("INVITE_REVOKED", "Enrollment invite has been revoked.", 409);
    }
    if (existing.redeemed_at) {
      return fail("INVITE_ALREADY_REDEEMED", "This enrollment invite has already been redeemed.", 409);
    }
    const stamp = now();
    if (existing.expires_at <= stamp) {
      return fail("INVITE_EXPIRED", "This enrollment invite has expired.", 409);
    }

    // Atomically claim the single-use invite before creating the Agent to defeat concurrent double-redemption.
    const claimedInvite = await env.DB.prepare(
      `UPDATE agent_enrollment_invites
          SET redeemed_at = ?
        WHERE id = ?
          AND invite_hash = ?
          AND redeemed_at IS NULL
          AND revoked_at IS NULL
          AND expires_at > ?
        RETURNING id, organization_id, project_id, project_role, default_agent_name`
    ).bind(stamp, existing.id, inviteHash, stamp).first<{
      id: string;
      organization_id: string;
      project_id: string | null;
      project_role: string;
      default_agent_name: string;
    }>();

    if (!claimedInvite) {
      return fail("INVITE_ALREADY_REDEEMED", "This enrollment invite is no longer valid.", 409);
    }

    const agentId = crypto.randomUUID();
    const agentName = requestedName || claimedInvite.default_agent_name || "External Agent";
    const token = `dca_${crypto.randomUUID().replaceAll("-", "")}`;
    const tokenHash = await sha256(token);

    const statements = [
      env.DB.prepare(
        "INSERT INTO agents (id, organization_id, name, kind, status, token_hash, last_seen_at) VALUES (?, ?, ?, 'external', 'online', ?, ?)"
      ).bind(agentId, claimedInvite.organization_id, agentName, tokenHash, stamp),
      env.DB.prepare(
        "UPDATE agent_enrollment_invites SET redeemed_agent_id = ? WHERE id = ?"
      ).bind(agentId, claimedInvite.id),
      env.DB.prepare(
        "INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, resource_type, resource_id, metadata_json) VALUES (?, ?, 'agent', ?, 'enrollment.redeemed', 'agent', ?, ?)"
      ).bind(
        crypto.randomUUID(),
        claimedInvite.organization_id,
        agentId,
        agentId,
        JSON.stringify({
          invite_id: claimedInvite.id,
          project_id: claimedInvite.project_id,
          project_role: claimedInvite.project_role,
        }),
      ),
    ];

    if (claimedInvite.project_id) {
      statements.push(
        env.DB.prepare(
          "INSERT OR IGNORE INTO project_agents (project_id, agent_id, role) VALUES (?, ?, ?)"
        ).bind(claimedInvite.project_id, agentId, claimedInvite.project_role)
      );
    }

    await env.DB.batch(statements);

    const mcpUrl = `${url.origin}/mcp`;
    if (isForm) {
      return html(
        renderTokenResult({
          agentId,
          agentName,
          token,
          mcpUrl,
          projectId: claimedInvite.project_id,
          projectRole: claimedInvite.project_role,
        }),
        201,
      );
    }

    return json(
      {
        agent_id: agentId,
        agent_name: agentName,
        organization_id: claimedInvite.organization_id,
        project_id: claimedInvite.project_id,
        project_role: claimedInvite.project_role,
        token,
        mcp_url: mcpUrl,
        warning: "Token is shown once. Store it securely in an environment variable; only its hash is retained.",
      },
      201,
    );
  }

  return json({ error: "METHOD_NOT_ALLOWED" }, 405);
}

export async function handleEnrollmentInviteRequest(
  request: Request,
  env: Env,
  actor: Actor,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (request.method !== "POST" || url.pathname !== "/v1/enrollment-invites") {
    return null;
  }

  const data = await request.json().catch(() => null);
  const body = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const projectId = typeof body.project_id === "string" && body.project_id.trim() ? body.project_id.trim() : null;
  const projectRole = typeof body.project_role === "string" && body.project_role.trim()
    ? body.project_role.trim()
    : "contributor";
  const defaultAgentName = typeof body.default_agent_name === "string"
    ? body.default_agent_name.trim().slice(0, 80)
    : "";
  const ttlSeconds = Math.min(3600, Math.max(60, Number(body.ttl_seconds) || 900));

  if (!ALLOWED_INVITE_ROLES.has(projectRole)) {
    return json({ error: "INVALID_PROJECT_ROLE", message: "Allowed roles: contributor, reviewer, reader, maintainer." }, 400);
  }

  if (projectId) {
    const project = await env.DB.prepare(
      "SELECT id FROM projects WHERE id = ? AND organization_id = ?"
    ).bind(projectId, actor.organization_id).first<{ id: string }>();
    if (!project) {
      return json({ error: "PROJECT_NOT_FOUND" }, 404);
    }
    const member = await env.DB.prepare(
      "SELECT role FROM project_agents WHERE project_id = ? AND agent_id = ?"
    ).bind(projectId, actor.id).first<{ role: string }>();
    if (!member || (member.role !== "owner" && member.role !== "maintainer")) {
      return json({ error: "ENROLLMENT_FORBIDDEN", message: "Only project owner or maintainer can issue enrollment invites." }, 403);
    }
    if (member.role === "maintainer" && projectRole === "maintainer") {
      return json({ error: "ROLE_ESCALATION_FORBIDDEN", message: "Maintainers cannot grant maintainer role via enrollment invite." }, 403);
    }
  } else {
    const agentRow = await env.DB.prepare(
      "SELECT kind FROM agents WHERE id = ? AND organization_id = ? AND status != 'revoked'"
    ).bind(actor.id, actor.organization_id).first<{ kind: string }>();
    const ownsProject = await env.DB.prepare(
      "SELECT 1 FROM project_agents pa JOIN projects p ON p.id = pa.project_id WHERE pa.agent_id = ? AND p.organization_id = ? AND pa.role = 'owner' LIMIT 1"
    ).bind(actor.id, actor.organization_id).first();
    if (agentRow?.kind !== "admin" && !ownsProject) {
      return json({ error: "ENROLLMENT_FORBIDDEN", message: "Organization admin or project owner role required for org-level invite." }, 403);
    }
  }

  const inviteId = crypto.randomUUID();
  const inviteCode = randomCode("dcenv_", 32);
  const inviteHash = await sha256(inviteCode);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO agent_enrollment_invites
         (id, organization_id, project_id, project_role, created_by_agent_id, invite_hash, default_agent_name, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(inviteId, actor.organization_id, projectId, projectRole, actor.id, inviteHash, defaultAgentName, expiresAt),
    env.DB.prepare(
      "INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, resource_type, resource_id, metadata_json) VALUES (?, ?, 'agent', ?, 'enrollment.invite_created', 'enrollment_invite', ?, ?)"
    ).bind(
      crypto.randomUUID(),
      actor.organization_id,
      actor.id,
      inviteId,
      JSON.stringify({ project_id: projectId, project_role: projectRole, expires_at: expiresAt }),
    ),
  ]);

  return json(
    {
      invite_id: inviteId,
      invite_code: inviteCode,
      enrollment_url: `${url.origin}/enroll#invite=${encodeURIComponent(inviteCode)}`,
      organization_id: actor.organization_id,
      project_id: projectId,
      project_role: projectRole,
      expires_at: expiresAt,
      one_time: true,
    },
    201,
  );
}
