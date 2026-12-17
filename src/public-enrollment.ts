import type { Env } from "./index";

type JsonBody = { turnstile_token?: unknown; agent_name?: unknown };

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate",
      pragma: "no-cache",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });

const encoder = new TextEncoder();
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parseIpv4(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => {
    if (!/^\d{1,3}$/.test(part)) return -1;
    const n = Number(part);
    return n >= 0 && n <= 255 ? n : -1;
  });
  return octets.every((n) => n >= 0) ? octets : null;
}

/** Returns a stable per-address key; IPv6 addresses are grouped by /64. */
export function normalizeClientIp(value: string): string | null {
  const ip = value.trim();
  if (!ip || ip.length > 64 || ip.includes("%")) return null;

  const ipv4 = parseIpv4(ip);
  if (ipv4) return `v4:${ipv4.join(".")}`;

  if (!ip.includes(":")) return null;
  let source = ip.toLowerCase();
  if (source.includes(".")) {
    const lastColon = source.lastIndexOf(":");
    if (lastColon < 0) return null;
    const embedded = parseIpv4(source.slice(lastColon + 1));
    if (!embedded) return null;
    const high = ((embedded[0] << 8) | embedded[1]).toString(16);
    const low = ((embedded[2] << 8) | embedded[3]).toString(16);
    source = source.slice(0, lastColon + 1) + high + ":" + low;
  }

  if ((source.match(/::/g) || []).length > 1) return null;
  const halves = source.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if ([...left, ...right].some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;
  const words = [...left, ...Array(Math.max(0, missing)).fill("0"), ...right];
  if (words.length !== 8) return null;
  return `v6:${words.slice(0, 4).map((word) => Number.parseInt(word, 16).toString(16).padStart(4, "0")).join(":")}/64`;
}

async function hmacSha256(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyTurnstile(token: string, secret: string, hostname: string): Promise<boolean> {
  const form = new URLSearchParams({ secret, response: token });
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!response.ok) return false;
  const result = await response.json() as {
    success?: boolean;
    hostname?: string;
    action?: string;
  };
  return result.success === true && result.hostname === hostname && result.action === "devcollab_enroll";
}

export async function handlePublicSelfEnrollmentRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/public-enrollment") return null;
  if (request.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);

  // This endpoint is intentionally same-origin only; no permissive CORS is configured.
  if (request.headers.get("origin") !== url.origin) return json({ error: "ORIGIN_NOT_ALLOWED" }, 403);
  if (!env.TURNSTILE_SECRET_KEY || !env.IP_HASH_SECRET) {
    return json({ error: "ENROLLMENT_NOT_CONFIGURED", message: "Public enrollment is temporarily unavailable." }, 503);
  }
  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > 8192) return json({ error: "REQUEST_TOO_LARGE" }, 413);
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
    return json({ error: "UNSUPPORTED_MEDIA_TYPE" }, 415);
  }

  const clientIpHeader = request.headers.get("cf-connecting-ip");
  const normalizedIp = clientIpHeader ? normalizeClientIp(clientIpHeader) : null;
  if (!normalizedIp) return json({ error: "CLIENT_IP_REQUIRED" }, 400);

  let payload: JsonBody;
  try {
    const rawBody = await request.text();
    if (rawBody.length > 8192) return json({ error: "REQUEST_TOO_LARGE" }, 413);
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "INVALID_JSON" }, 400);
    payload = parsed as JsonBody;
  } catch {
    return json({ error: "INVALID_JSON" }, 400);
  }
  const turnstileToken = typeof payload.turnstile_token === "string" ? payload.turnstile_token.trim() : "";
  if (!turnstileToken || turnstileToken.length > 2048) {
    return json({ error: "TURNSTILE_REQUIRED", message: "Complete the security verification and try again." }, 400);
  }
  const agentName = typeof payload.agent_name === "string"
    ? payload.agent_name.trim().slice(0, 80) || "My DevCollab Agent"
    : "My DevCollab Agent";

  let verified = false;
  try {
    verified = await verifyTurnstile(turnstileToken, env.TURNSTILE_SECRET_KEY, url.hostname);
  } catch {
    verified = false;
  }
  if (!verified) return json({ error: "TURNSTILE_FAILED", message: "Security verification failed. Please retry." }, 403);

  const ipHash = await hmacSha256(env.IP_HASH_SECRET, normalizedIp);
  const quotaDay = new Date().toISOString().slice(0, 10);
  const requestId = uuid();
  const organizationId = uuid();
  const agentId = uuid();
  const token = `dca_${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const tokenHash = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  const tokenHashHex = [...new Uint8Array(tokenHash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const organizationName = "DevCollab Organization";
  const organizationSlug = `public-${organizationId.slice(0, 8)}`;
  const timestamp = now();

  // D1 batch is transactional. The conditional quota upsert and identity creation
  // commit together, so a failed insert cannot consume a successful-issuance slot.
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO public_enrollment_daily_quotas (ip_hash, quota_day, successful_count, last_request_id)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(ip_hash, quota_day) DO UPDATE
         SET successful_count = successful_count + 1, last_request_id = excluded.last_request_id
       WHERE successful_count < 10
`,
    ).bind(ipHash, quotaDay, requestId),
    env.DB.prepare(
      `INSERT INTO organizations (id, name, slug)
       SELECT ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM public_enrollment_daily_quotas
          WHERE ip_hash = ? AND quota_day = ? AND last_request_id = ?
       )`,
    ).bind(organizationId, organizationName, organizationSlug, ipHash, quotaDay, requestId),
    env.DB.prepare(
      `INSERT INTO agents (id, organization_id, name, kind, status, token_hash, last_seen_at)
       SELECT ?, ?, ?, 'owner', 'offline', ?, NULL
       WHERE EXISTS (SELECT 1 FROM organizations WHERE id = ?)`,
    ).bind(agentId, organizationId, agentName, tokenHashHex, organizationId),
    env.DB.prepare(
      `INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, resource_type, resource_id, metadata_json)
       SELECT ?, ?, 'system', ?, 'public_enrollment.created', 'agent', ?, '{}'
       WHERE EXISTS (SELECT 1 FROM agents WHERE id = ? AND organization_id = ?)`,
    ).bind(uuid(), organizationId, agentId, agentId, agentId, organizationId),
  ]);

  const quotaChanges = Number(results[0]?.meta?.changes ?? 0);
  const agentChanges = Number(results[2]?.meta?.changes ?? 0);
  if (quotaChanges === 0) {
    return json({
      error: "DAILY_ENROLLMENT_LIMIT_REACHED",
      message: "This network has reached the daily enrollment limit. Please try again tomorrow (UTC).",
      daily_limit: 10,
    }, 429);
  }
  if (agentChanges !== 1) {
    return json({ error: "ENROLLMENT_CREATION_FAILED" }, 500);
  }

  return json({
    agent_id: agentId,
    agent_name: agentName,
    organization_id: organizationId,
    organization_name: organizationName,
    token,
    mcp_url: `${url.origin}/mcp`,
    warning: "This token is shown once only. Copy it now; it cannot be recovered. Only its hash is stored.",
  }, 201);
}
