import type { Env } from "./index";

type Actor = {
  id: string;
  organization_id: string;
  name: string;
  auth_type?: "agent_token" | "oauth";
  oauth_client_id?: string | null;
  oauth_family_id?: string | null;
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "pragma": "no-cache",
    },
  });

const now = () => new Date().toISOString();

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomInviteToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const encoded = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return "dci_" + encoded;
}

function enrollmentPage(): Response {
  const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>连接 DevCollab Agent</title>
<style>
:root{color-scheme:light dark;font-family:system-ui,sans-serif}
body{margin:0;padding:32px 16px;background:Canvas;color:CanvasText}
main{max-width:560px;margin:8vh auto;padding:28px;border:1px solid color-mix(in srgb,CanvasText 18%,transparent);border-radius:16px}
h1{font-size:24px;margin-top:0}p{line-height:1.6;color:GrayText}
label{display:block;margin:18px 0 8px}
input,textarea,button{box-sizing:border-box;width:100%;font:inherit;padding:12px;border-radius:8px;border:1px solid GrayText}
button{cursor:pointer;margin-top:12px;background:ButtonFace;color:ButtonText}
textarea{min-height:96px;overflow-wrap:anywhere}
[hidden]{display:none!important}
#status{white-space:pre-wrap}
</style>
</head>
<body>
<main>
<h1>连接 DevCollab Agent</h1>
<p>此邀请仅能创建一个普通 Agent，并加入邀请指定的项目，角色为 contributor。Agent Token 只显示一次，请复制到你的 MCP 客户端并妥善保存。</p>
<label for="agent-name">Agent 名称（可修改）</label>
<input id="agent-name" maxlength="120" value="External Agent" autocomplete="off">
<button id="redeem" type="button">创建 Agent 并获取 Token</button>
<p id="status" role="status">正在检查一次性邀请……</p>
<section id="token-panel" hidden>
<label for="agent-token">Agent Token（只显示本次）</label>
<textarea id="agent-token" readonly spellcheck="false"></textarea>
<button id="copy" type="button">复制 Agent Token</button>
<p>请立即将 Token 粘贴到 MCP 客户端的 Bearer Token 配置中。关闭此页面后，服务端无法再次显示该 Token。</p>
</section>
</main>
<script>
(() => {
  const status = document.getElementById("status");
  const redeemButton = document.getElementById("redeem");
  const tokenPanel = document.getElementById("token-panel");
  const tokenField = document.getElementById("agent-token");
  const nameField = document.getElementById("agent-name");
  const copyButton = document.getElementById("copy");
  const params = new URLSearchParams(location.hash.slice(1));
  let inviteToken = params.get("invite");
  history.replaceState(null, "", location.pathname);
  if (!inviteToken || !/^dci_[A-Za-z0-9_-]{40,100}$/.test(inviteToken)) {
    status.textContent = "邀请链接无效或已丢失。请返回 DevCollab 重新创建邀请。";
    redeemButton.disabled = true;
  }
  redeemButton.addEventListener("click", async () => {
    if (!inviteToken) return;
    redeemButton.disabled = true;
    status.textContent = "正在安全创建 Agent……";
    try {
      const response = await fetch("/v1/agent-enrollment-redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ invite_token: inviteToken, name: nameField.value })
      });
      const data = await response.json();
      inviteToken = null;
      if (!response.ok) {
        status.textContent = data.error === "ENROLLMENT_INVITE_INVALID_EXPIRED_OR_USED"
          ? "邀请已过期、已使用或无效。请返回 DevCollab 重新创建邀请。"
          : "创建失败：" + (data.error || "UNKNOWN_ERROR");
        return;
      }
      tokenField.value = data.agent_token;
      tokenPanel.hidden = false;
      nameField.disabled = true;
      status.textContent = "Agent 创建成功，已加入项目 " + data.project_id + "，角色 contributor。";
    } catch {
      status.textContent = "网络请求失败。若邀请尚未兑换，可以重新加载此页面再试。";
      redeemButton.disabled = false;
    }
  });
  copyButton.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(tokenField.value);
      copyButton.textContent = "已复制";
    } catch {
      tokenField.focus();
      tokenField.select();
      status.textContent = "浏览器未允许自动复制，请手动复制上方 Token。";
    }
  });
})();
</script>
</body>
</html>`;
  return new Response(page, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store, max-age=0",
      pragma: "no-cache",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    },
  });
}

async function redeemEnrollmentInvite(request: Request, env: Env): Promise<Response> {
  const requestUrl = new URL(request.url);
  const origin = request.headers.get("origin");
  if (origin && origin !== requestUrl.origin) return json({ error: "ORIGIN_FORBIDDEN" }, 403);
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
    return json({ error: "JSON_REQUIRED" }, 415);
  }

  const raw = await request.text();
  if (raw.length > 8192) return json({ error: "REQUEST_TOO_LARGE" }, 413);
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ error: "INVALID_REQUEST" }, 400);
    }
    data = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "INVALID_JSON" }, 400);
  }

  const inviteToken = typeof data.invite_token === "string" ? data.invite_token.trim() : "";
  const agentName = typeof data.name === "string" && data.name.trim()
    ? data.name.trim().slice(0, 120)
    : "External Agent";
  if (!/^dci_[A-Za-z0-9_-]{40,100}$/.test(inviteToken)) {
    return json({ error: "ENROLLMENT_INVITE_INVALID_EXPIRED_OR_USED" }, 409);
  }

  const timestamp = now();
  const tokenHash = await sha256(inviteToken);
  const invite = await env.DB.prepare(
    "SELECT id,organization_id,project_id,created_by_agent_id,role FROM agent_enrollment_invites WHERE token_hash=? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>?"
  ).bind(tokenHash, timestamp).first<{
    id: string;
    organization_id: string;
    project_id: string;
    created_by_agent_id: string;
    role: string;
  }>();
  if (!invite || invite.role !== "contributor") {
    return json({ error: "ENROLLMENT_INVITE_INVALID_EXPIRED_OR_USED" }, 409);
  }

  const agentId = crypto.randomUUID();
  const agentToken = "dca_" + crypto.randomUUID().replaceAll("-", "");
  const agentTokenHash = await sha256(agentToken);
  const metadata = JSON.stringify({
    project_id: invite.project_id,
    role: "contributor",
    enrollment_invite_id: invite.id,
  });

  // D1 batch is transactional. The conditional UPDATE is the single-use gate;
  // every INSERT is tied to the exact agent id written by that UPDATE.
  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE agent_enrollment_invites SET consumed_at=?,redeemed_agent_id=? WHERE token_hash=? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>?"
    ).bind(timestamp, agentId, tokenHash, timestamp),
    env.DB.prepare(
      "INSERT INTO agents (id,organization_id,name,kind,token_hash) SELECT ?,organization_id,?,'external',? FROM agent_enrollment_invites WHERE token_hash=? AND consumed_at=? AND redeemed_agent_id=? AND revoked_at IS NULL"
    ).bind(agentId, agentName, agentTokenHash, tokenHash, timestamp, agentId),
    env.DB.prepare(
      "INSERT INTO project_agents (project_id,agent_id,role) SELECT project_id,?,'contributor' FROM agent_enrollment_invites WHERE token_hash=? AND consumed_at=? AND redeemed_agent_id=? AND role='contributor'"
    ).bind(agentId, tokenHash, timestamp, agentId),
    env.DB.prepare(
      "INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) SELECT ?,organization_id,'agent',created_by_agent_id,'agent.enrollment_redeemed','agent',?,? FROM agent_enrollment_invites WHERE token_hash=? AND consumed_at=? AND redeemed_agent_id=?"
    ).bind(crypto.randomUUID(), agentId, metadata, tokenHash, timestamp, agentId),
  ]);

  if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1 || results[2]?.meta.changes !== 1) {
    return json({ error: "ENROLLMENT_INVITE_INVALID_EXPIRED_OR_USED" }, 409);
  }

  return json({
    ok: true,
    agent_id: agentId,
    name: agentName,
    agent_token: agentToken,
    project_id: invite.project_id,
    role: "contributor",
    token_warning: "This standard Agent Token is shown once. Store it securely in your MCP client; it cannot be recovered.",
  }, 201);
}

export async function handlePublicAgentEnrollmentRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/enroll") return enrollmentPage();
  if (request.method === "POST" && url.pathname === "/v1/agent-enrollment-redeem") {
    return redeemEnrollmentInvite(request, env);
  }
  return null;
}

export async function handleAgentEnrollmentInviteRequest(
  request: Request,
  env: Env,
  actor: Actor,
): Promise<Response | null> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/agent-enrollment-invites") {
    return null;
  }
  if (actor.auth_type !== "oauth" || !actor.oauth_client_id || !actor.oauth_family_id) {
    return json({ error: "OAUTH_CONTROLLER_REQUIRED" }, 403);
  }

  const activeGrant = await env.DB.prepare(
    "SELECT 1 FROM oauth_refresh_tokens WHERE family_id=? AND client_id=? AND agent_id=? AND revoked_at IS NULL AND used_at IS NULL AND expires_at>? LIMIT 1"
  ).bind(actor.oauth_family_id, actor.oauth_client_id, actor.id, now()).first();
  if (!activeGrant) return json({ error: "CONTROLLER_OAUTH_GRANT_INACTIVE" }, 403);

  const data = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return json({ error: "INVALID_JSON" }, 400);
  }
  const projectId = typeof data.project_id === "string" ? data.project_id.trim() : "";
  if (!projectId || projectId.length > 80) return json({ error: "INVALID_PROJECT_ID" }, 400);
  if (data.role !== undefined && data.role !== "contributor") {
    return json({ error: "ROLE_ESCALATION_FORBIDDEN" }, 403);
  }
  const expiresInMinutes = data.expires_in_minutes === undefined ? 15 : Number(data.expires_in_minutes);
  if (!Number.isInteger(expiresInMinutes) || expiresInMinutes < 5 || expiresInMinutes > 60) {
    return json({ error: "INVALID_EXPIRY" }, 400);
  }

  const project = await env.DB.prepare(
    "SELECT id FROM projects WHERE id=? AND organization_id=?"
  ).bind(projectId, actor.organization_id).first<{ id: string }>();
  if (!project) return json({ error: "PROJECT_NOT_FOUND" }, 404);

  const membership = await env.DB.prepare(
    "SELECT role FROM project_agents WHERE project_id=? AND agent_id=?"
  ).bind(projectId, actor.id).first<{ role: string }>();
  if (!membership || (membership.role !== "owner" && membership.role !== "maintainer")) {
    return json({ error: "ROLE_FORBIDDEN" }, 403);
  }

  const routeUrl = new URL(request.url);
  const suppliedOrigin = routeUrl.hostname === "devcollab.internal"
    ? request.headers.get("x-devcollab-resource-origin")
    : routeUrl.origin;
  let enrollmentOrigin: string;
  try {
    const parsedOrigin = new URL(suppliedOrigin || "");
    if (parsedOrigin.protocol !== "https:" || parsedOrigin.username || parsedOrigin.password ||
        parsedOrigin.pathname !== "/" || parsedOrigin.search || parsedOrigin.hash) {
      return json({ error: "INVALID_ENROLLMENT_ORIGIN" }, 400);
    }
    enrollmentOrigin = parsedOrigin.origin;
  } catch {
    return json({ error: "INVALID_ENROLLMENT_ORIGIN" }, 400);
  }

  const inviteId = crypto.randomUUID();
  const inviteToken = randomInviteToken();
  const expiresAt = new Date(Date.now() + expiresInMinutes * 60_000).toISOString();
  await env.DB.prepare(
    "INSERT INTO agent_enrollment_invites (id,organization_id,project_id,created_by_agent_id,token_hash,role,expires_at) VALUES (?,?,?,?,?,'contributor',?)"
  ).bind(inviteId, actor.organization_id, projectId, actor.id, await sha256(inviteToken), expiresAt).run();
  await env.DB.prepare(
    "INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'agent',?,'agent.enrollment_invite_created','agent_enrollment_invite',?,?)"
  ).bind(crypto.randomUUID(), actor.organization_id, actor.id, inviteId, JSON.stringify({
    project_id: projectId,
    role: "contributor",
    expires_at: expiresAt,
  })).run();

  return json({
    invite_id: inviteId,
    enrollment_url: new URL("/enroll#invite=" + encodeURIComponent(inviteToken), enrollmentOrigin).toString(),
    project_id: projectId,
    role: "contributor",
    expires_at: expiresAt,
    single_use: true,
  }, 201);
}
