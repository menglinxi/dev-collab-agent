import type { Env } from "./index";

type Actor = {
  id: string;
  organization_id: string;
  name: string;
  auth_type?: "agent_token" | "oauth";
  oauth_family_id?: string | null;
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const now = () => new Date().toISOString();

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomPairingCode(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return "dclink_" + encoded;
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const value = await request.json().catch(() => null);
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

async function getExistingLink(env: Env, actor: Actor) {
  return env.DB.prepare(
    `SELECT l.status, l.controller_agent_id, l.linked_at,
            c.status AS controller_status,
            EXISTS (
              SELECT 1 FROM oauth_refresh_tokens r
              WHERE r.agent_id = l.controller_agent_id
                AND r.revoked_at IS NULL
                AND r.used_at IS NULL
                AND r.expires_at > ?
            ) AS has_active_refresh
       FROM agent_controller_links l
       LEFT JOIN agents c ON c.id = l.controller_agent_id
      WHERE l.external_agent_id = ? AND l.organization_id = ?`
  ).bind(now(), actor.id, actor.organization_id)
    .first<{
      status: "pending" | "active" | "revoked";
      controller_agent_id: string | null;
      linked_at: string | null;
      controller_status: string | null;
      has_active_refresh: number;
    }>();
}

async function writeAudit(
  env: Env,
  actor: Actor,
  action: string,
  externalAgentId: string,
  metadata: Record<string, unknown> = {},
) {
  await env.DB.prepare(
    `INSERT INTO audit_events
       (id, organization_id, actor_type, actor_id, action, resource_type, resource_id, metadata_json)
     VALUES (?, ?, 'agent', ?, ?, 'agent_controller_link', ?, ?)`
  ).bind(
    crypto.randomUUID(),
    actor.organization_id,
    actor.id,
    action,
    externalAgentId,
    JSON.stringify(metadata),
  ).run();
}

export async function handleControllerLinkRequest(
  request: Request,
  env: Env,
  actor: Actor,
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (request.method !== "POST") return null;

  if (path === "/v1/controller-links/check") {
    const existing = await getExistingLink(env, actor);

    if (existing?.status === "revoked") {
      return json({ status: "revoked", linked: false, error: "CONTROLLER_LINK_REVOKED" }, 409);
    }

    if (existing?.status === "active") {
      if (!existing.controller_agent_id || existing.controller_status === "revoked") {
        return json({
          status: "controller_revoked",
          linked: false,
          controller_agent_id: existing.controller_agent_id,
        }, 200);
      }

      if (Number(existing.has_active_refresh) > 0) {
        return json({
          status: "connected",
          linked: true,
          controller_agent_id: existing.controller_agent_id,
          linked_at: existing.linked_at,
        });
      }

      return json({
        status: "reconnect_required",
        linked: false,
        controller_agent_id: existing.controller_agent_id,
        message: "The Controller Agent is linked, but its OAuth grant has no active refresh token. Reconnect ChatGPT with the same Controller Agent identity.",
      });
    }

    const code = randomPairingCode();
    const codeHash = await sha256(code);
    const timestamp = now();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const result = await env.DB.prepare(
      `INSERT INTO agent_controller_links
         (external_agent_id, organization_id, controller_agent_id, status,
          pairing_code_hash, pairing_code_expires_at, created_at, linked_at, revoked_at)
       VALUES (?, ?, NULL, 'pending', ?, ?, ?, NULL, NULL)
       ON CONFLICT(external_agent_id) DO UPDATE SET
         organization_id = excluded.organization_id,
         controller_agent_id = NULL,
         status = 'pending',
         pairing_code_hash = excluded.pairing_code_hash,
         pairing_code_expires_at = excluded.pairing_code_expires_at,
         created_at = excluded.created_at,
         linked_at = NULL,
         revoked_at = NULL
       WHERE agent_controller_links.status = 'pending'`
    ).bind(actor.id, actor.organization_id, codeHash, expiresAt, timestamp).run();

    if (!result.meta.changes) {
      return json({ error: "CONTROLLER_LINK_STATE_CHANGED", message: "The link state changed while creating a pairing code. Call the check tool again." }, 409);
    }

    await writeAudit(env, actor, "controller_link.requested", actor.id, { expires_at: expiresAt });
    return json({
      status: "needs_approval",
      linked: false,
      external_agent_id: actor.id,
      pairing_code: code,
      expires_in: 600,
      expires_at: expiresAt,
      message: "Ask the connected ChatGPT Controller to approve this one-time pairing code with devcollab_approve_agent_link.",
    }, 200);
  }

  if (path === "/v1/controller-links/approve") {
    if (actor.auth_type !== "oauth" || !actor.oauth_family_id) {
      return json({ error: "OAUTH_CONTROLLER_REQUIRED", message: "Only an OAuth-authenticated Controller Agent can approve an external Agent link." }, 403);
    }

    const data = await readJson(request);
    const pairingCode = typeof data?.pairing_code === "string" ? data.pairing_code.trim() : "";
    if (!pairingCode || pairingCode.length > 200 || !pairingCode.startsWith("dclink_")) {
      return json({ error: "INVALID_PAIRING_CODE" }, 400);
    }

    const timestamp = now();
    const activeGrant = await env.DB.prepare(
      `SELECT 1 FROM oauth_refresh_tokens
        WHERE family_id = ? AND agent_id = ?
          AND revoked_at IS NULL AND used_at IS NULL AND expires_at > ?
        LIMIT 1`
    ).bind(actor.oauth_family_id, actor.id, timestamp).first();
    if (!activeGrant) {
      return json({ error: "CONTROLLER_OAUTH_GRANT_INACTIVE" }, 403);
    }

    const result = await env.DB.prepare(
      `UPDATE agent_controller_links
          SET controller_agent_id = ?,
              status = 'active',
              pairing_code_hash = NULL,
              pairing_code_expires_at = NULL,
              linked_at = ?,
              revoked_at = NULL
        WHERE pairing_code_hash = ?
          AND status = 'pending'
          AND pairing_code_expires_at > ?
          AND organization_id = ?
          AND external_agent_id <> ?
          AND EXISTS (
            SELECT 1 FROM agents external_agent
             WHERE external_agent.id = agent_controller_links.external_agent_id
               AND external_agent.organization_id = ?
               AND external_agent.status != 'revoked'
          )
          AND EXISTS (
            SELECT 1 FROM agents controller
             WHERE controller.id = ?
               AND controller.organization_id = ?
               AND controller.status != 'revoked'
          )`
    ).bind(
      actor.id,
      timestamp,
      await sha256(pairingCode),
      timestamp,
      actor.organization_id,
      actor.id,
      actor.organization_id,
      actor.id,
      actor.organization_id,
    ).run();

    if (!result.meta.changes) {
      return json({ error: "PAIRING_CODE_INVALID_EXPIRED_USED_OR_FORBIDDEN" }, 409);
    }

    const linked = await env.DB.prepare(
      "SELECT external_agent_id FROM agent_controller_links WHERE controller_agent_id = ? AND linked_at = ? AND status = 'active' ORDER BY linked_at DESC LIMIT 1"
    ).bind(actor.id, timestamp).first<{ external_agent_id: string }>();

    const externalAgentId = linked?.external_agent_id ?? "unknown";
    await writeAudit(env, actor, "controller_link.approved", externalAgentId, { controller_agent_id: actor.id });
    return json({
      status: "connected",
      linked: true,
      controller_agent_id: actor.id,
      external_agent_id: externalAgentId,
      linked_at: timestamp,
    }, 201);
  }

  return null;
}
