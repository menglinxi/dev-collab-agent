import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildRecoveryPrompt,
  getDefaultStateDir,
  loadCheckpoint,
  loadHandoffState,
  saveCheckpoint,
  saveHandoffState,
} from "./checkpoint.mjs";

const inProcessLocks = new Map();

export function redactSecrets(text, secrets = []) {
  let out = String(text || "");
  for (const s of secrets) {
    if (s && s.length >= 6) {
      out = out.replaceAll(s, `${s.slice(0, 4)}...[REDACTED]`);
    }
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
}

function resolveToken(env, checkpoint, logger) {
  if (env.DEVCOLLAB_TOKEN) return env.DEVCOLLAB_TOKEN.trim();
  if (checkpoint?.token_env_file) {
    try {
      const raw = readFileSync(checkpoint.token_env_file, "utf8");
      const key = checkpoint.token_env_key || "ANTIGRAVITY_TOKEN";
      const match = raw.match(new RegExp(`^${key}=(.+)$`, "m"));
      if (match) return match[1].trim();
    } catch (error) {
      logger?.error?.(JSON.stringify({
        event: "token_file_read_error",
        error: error instanceof Error ? error.message : String(error),
      }));
      return null;
    }
  }
  return null;
}

function acquireFileLock(stateDir, conversationId, staleMs = 30000) {
  mkdirSync(stateDir, { recursive: true });
  const key = String(conversationId).replace(/[^a-zA-Z0-9._-]/g, "_");
  const lockPath = join(stateDir, `handoff-${key}.lock`);
  if (existsSync(lockPath)) {
    try {
      const st = statSync(lockPath);
      if (Date.now() - st.mtimeMs > staleMs) unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
  try {
    writeFileSync(lockPath, `${process.pid}:${Date.now()}`, { flag: "wx" });
    return () => {
      try { if (existsSync(lockPath)) unlinkSync(lockPath); } catch {}
    };
  } catch {
    return null;
  }
}

async function findExistingHandoffConversation({ lsAddress, csrfToken, handoffTag, fetchImpl, timeoutMs }) {
  try {
    const res = await fetchImpl(`http://${lsAddress}/product.v1.ConversationService/ListConversations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "connect-protocol-version": "1",
        "x-antigravity-csrf-token": csrfToken,
      },
      body: JSON.stringify({ tags: [handoffTag], pageSize: 10, includeArchived: false }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const list = Array.isArray(data?.conversations) ? data.conversations : [];
    const match = list.find((c) => c?.id);
    return match?.id || null;
  } catch {
    return null;
  }
}

async function runStopHookCore({
  payload,
  env = process.env,
  stateDir = getDefaultStateDir(),
  fetchImpl = fetch,
  logger = console,
  timeoutMs = 15000,
  simulateCrashAfterCreateConversation = false,
}) {
  const terminationReason = payload?.terminationReason || "";
  const conversationId = payload?.conversationId || env.ANTIGRAVITY_CONVERSATION_ID || "";
  logger.error(JSON.stringify({
    event: "antigravity_stop_hook",
    conversationId,
    terminationReason,
    executionNum: payload?.executionNum ?? null,
    continuationActive: Boolean(payload?.continuationActive),
  }));

  if (terminationReason !== "MAX_TOKEN_BUDGET_EXCEEDED") {
    return { action: "ignored", reason: terminationReason };
  }
  if (!conversationId) {
    logger.error(JSON.stringify({ event: "handoff_error", error: "MISSING_CONVERSATION_ID" }));
    return { action: "error", error: "MISSING_CONVERSATION_ID" };
  }

  const releaseLock = acquireFileLock(stateDir, conversationId);
  if (!releaseLock) {
    logger.error(JSON.stringify({ event: "handoff_concurrent_locked", conversationId }));
    return { action: "skipped_concurrent_lock" };
  }

  try {
    const existing = loadHandoffState(stateDir, conversationId);
    if (existing?.state === "handoff_completed" || existing?.handoff_completed) {
      logger.error(JSON.stringify({
        event: "handoff_idempotent_skip",
        conversationId,
        handoff_id: existing.handoff_id,
        to_conversation_id: existing.to_conversation_id,
      }));
      return { action: "skipped_duplicate", handoff: existing };
    }

    const checkpoint = loadCheckpoint(stateDir, conversationId);
    if (!checkpoint || !checkpoint.server_url || !checkpoint.session_id) {
      logger.error(JSON.stringify({ event: "handoff_error", conversationId, error: "CHECKPOINT_OR_SESSION_MISSING" }));
      return { action: "error", error: "CHECKPOINT_OR_SESSION_MISSING" };
    }

    const lsAddress = env.ANTIGRAVITY_LS_ADDRESS || "";
    const csrfToken = env.ANTIGRAVITY_CSRF_TOKEN || "";
    const handoffTag = existing?.handoff_tag || `devcollab-handoff-${checkpoint.session_id}`;

    const token = resolveToken(env, checkpoint, logger);
    if (!token) {
      logger.error(JSON.stringify({ event: "handoff_error", conversationId, error: "MISSING_OR_UNREADABLE_DEVCOLLAB_TOKEN" }));
      saveHandoffState(stateDir, conversationId, {
        state: "retry_required",
        handoff_completed: false,
        from_conversation_id: conversationId,
        from_session_id: checkpoint.session_id,
        handoff_tag: handoffTag,
        ...(existing?.handoff_data ? { handoff_id: existing.handoff_id, to_session_id: existing.to_session_id, new_claim_id: existing.new_claim_id, handoff_data: existing.handoff_data } : {}),
        last_error: "MISSING_OR_UNREADABLE_DEVCOLLAB_TOKEN",
      });
      return { action: "retry_pending", error: "MISSING_OR_UNREADABLE_DEVCOLLAB_TOKEN" };
    }

    let handoffData = existing?.handoff_data || null;
    if (!handoffData) {
      // Persist handoff_pending intent before calling /handoff
      saveHandoffState(stateDir, conversationId, {
        state: "handoff_pending",
        handoff_completed: false,
        from_conversation_id: conversationId,
        from_session_id: checkpoint.session_id,
        handoff_tag: handoffTag,
      });

      const handoffPayload = {
        reason: "MAX_TOKEN_BUDGET_EXCEEDED",
        ...(checkpoint.task_id && checkpoint.claim_id ? { task_id: checkpoint.task_id, claim_id: checkpoint.claim_id } : {}),
        packet: {
          goal: checkpoint.goal,
          stage: checkpoint.stage,
          completed: checkpoint.completed,
          pending: checkpoint.pending,
          decisions_and_constraints: checkpoint.decisions_and_constraints,
          git: checkpoint.git,
          tests: checkpoint.tests,
          last_error: checkpoint.last_error,
          next_action: checkpoint.next_action,
        },
      };
      let res;
      try {
        res = await fetchImpl(`${checkpoint.server_url.replace(/\/$/, "")}/v1/sessions/${encodeURIComponent(checkpoint.session_id)}/handoff`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(handoffPayload),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const msg = redactSecrets(error instanceof Error ? error.message : String(error), [token, csrfToken]);
        logger.error(JSON.stringify({ event: "handoff_api_network_error", error: msg }));
        saveHandoffState(stateDir, conversationId, {
          state: "retry_required",
          handoff_completed: false,
          from_conversation_id: conversationId,
          from_session_id: checkpoint.session_id,
          handoff_tag: handoffTag,
          last_error: "HANDOFF_API_NETWORK_ERROR",
        });
        return { action: "retry_pending", error: "HANDOFF_API_NETWORK_ERROR" };
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = redactSecrets(JSON.stringify(body), [token, csrfToken]);
        logger.error(JSON.stringify({ event: "handoff_api_failed", status: res.status, detail: msg }));
        saveHandoffState(stateDir, conversationId, {
          state: "retry_required",
          handoff_completed: false,
          from_conversation_id: conversationId,
          from_session_id: checkpoint.session_id,
          handoff_tag: handoffTag,
          last_error: body?.error || `HTTP_${res.status}`,
        });
        return { action: "retry_pending", error: body?.error || `HTTP_${res.status}` };
      }
      handoffData = body;
    }

    // Persist conversation_creation_pending before calling CreateConversation
    saveHandoffState(stateDir, conversationId, {
      state: "conversation_creation_pending",
      handoff_completed: false,
      from_conversation_id: conversationId,
      from_session_id: checkpoint.session_id,
      handoff_id: handoffData.handoff_id,
      to_session_id: handoffData.session_id,
      new_claim_id: handoffData.claim_id || null,
      handoff_tag: handoffTag,
      to_conversation_id: existing?.to_conversation_id || null,
      handoff_data: handoffData,
    });

    if (!lsAddress || !csrfToken) {
      logger.error(JSON.stringify({ event: "create_conversation_failed", error: "MISSING_HOST_LS_OR_CSRF" }));
      saveHandoffState(stateDir, conversationId, {
        state: "retry_required",
        handoff_completed: false,
        from_conversation_id: conversationId,
        from_session_id: checkpoint.session_id,
        handoff_id: handoffData.handoff_id,
        to_session_id: handoffData.session_id,
        new_claim_id: handoffData.claim_id || null,
        handoff_tag: handoffTag,
        handoff_data: handoffData,
        last_error: "MISSING_HOST_LS_OR_CSRF",
      });
      return { action: "retry_pending", error: "MISSING_HOST_LS_OR_CSRF", handoff_id: handoffData.handoff_id };
    }

    // Dedup check: if an earlier attempt crashed right after CreateConversation succeeded,
    // recover the existing conversation by its unique handoffTag instead of creating a duplicate.
    let newConvId = existing?.to_conversation_id || null;
    if (!newConvId) {
      newConvId = await findExistingHandoffConversation({ lsAddress, csrfToken, handoffTag, fetchImpl, timeoutMs });
      if (newConvId) {
        logger.error(JSON.stringify({ event: "conversation_recovered_by_tag", handoffTag, to_conversation_id: newConvId }));
      }
    }

    if (!newConvId) {
      const promptText = buildRecoveryPrompt(checkpoint, handoffData);
      const createBody = {
        ...(env.ANTIGRAVITY_PROJECT_ID ? { projectId: env.ANTIGRAVITY_PROJECT_ID } : {}),
        title: `DevCollab 续接: ${checkpoint.task_id || checkpoint.project_id}`,
        model: env.ANTIGRAVITY_HANDOFF_MODEL || "flash",
        tags: ["devcollab", "handoff", handoffTag],
        prompt: [{ text: promptText }],
      };

      let convRes;
      try {
        convRes = await fetchImpl(`http://${lsAddress}/product.v1.ConversationService/CreateConversation`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "connect-protocol-version": "1",
            "x-antigravity-csrf-token": csrfToken,
          },
          body: JSON.stringify(createBody),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const msg = redactSecrets(error instanceof Error ? error.message : String(error), [token, csrfToken]);
        logger.error(JSON.stringify({ event: "create_conversation_network_error", error: msg }));
        saveHandoffState(stateDir, conversationId, {
          state: "retry_required",
          handoff_completed: false,
          from_conversation_id: conversationId,
          from_session_id: checkpoint.session_id,
          handoff_id: handoffData.handoff_id,
          to_session_id: handoffData.session_id,
          new_claim_id: handoffData.claim_id || null,
          handoff_tag: handoffTag,
          handoff_data: handoffData,
          last_error: "CREATE_CONVERSATION_NETWORK_ERROR",
        });
        return { action: "retry_pending", error: "CREATE_CONVERSATION_NETWORK_ERROR", handoff_id: handoffData.handoff_id };
      }

      const convData = await convRes.json().catch(() => null);
      newConvId = convData?.conversation?.id || null;
      if (!convRes.ok || !newConvId) {
        const msg = redactSecrets(JSON.stringify(convData || {}), [token, csrfToken]);
        logger.error(JSON.stringify({ event: "create_conversation_http_error", status: convRes.status, detail: msg }));
        saveHandoffState(stateDir, conversationId, {
          state: "retry_required",
          handoff_completed: false,
          from_conversation_id: conversationId,
          from_session_id: checkpoint.session_id,
          handoff_id: handoffData.handoff_id,
          to_session_id: handoffData.session_id,
          new_claim_id: handoffData.claim_id || null,
          handoff_tag: handoffTag,
          handoff_data: handoffData,
          last_error: `CREATE_CONVERSATION_HTTP_${convRes.status}`,
        });
        return { action: "retry_pending", error: `CREATE_CONVERSATION_HTTP_${convRes.status}`, handoff_id: handoffData.handoff_id };
      }

      if (simulateCrashAfterCreateConversation) {
        throw new Error("SIMULATED_CRASH_BEFORE_STATE_PERSIST");
      }
    }

    // Transition to conversation_created before writing successor checkpoint
    saveHandoffState(stateDir, conversationId, {
      state: "conversation_created",
      handoff_completed: false,
      from_conversation_id: conversationId,
      to_conversation_id: newConvId,
      from_session_id: checkpoint.session_id,
      to_session_id: handoffData.session_id,
      handoff_id: handoffData.handoff_id,
      new_claim_id: handoffData.claim_id || null,
      handoff_tag: handoffTag,
      handoff_data: handoffData,
    });

    saveCheckpoint(stateDir, {
      ...checkpoint,
      conversation_id: newConvId,
      session_id: handoffData.session_id,
      claim_id: handoffData.claim_id || null,
      handoff_id: handoffData.handoff_id,
      stage: "resumed_from_handoff",
    });

    const finalState = {
      state: "handoff_completed",
      handoff_completed: true,
      from_conversation_id: conversationId,
      to_conversation_id: newConvId,
      from_session_id: checkpoint.session_id,
      to_session_id: handoffData.session_id,
      handoff_id: handoffData.handoff_id,
      task_id: handoffData.task_id || checkpoint.task_id || null,
      old_claim_id: checkpoint.claim_id || null,
      new_claim_id: handoffData.claim_id || null,
      handoff_tag: handoffTag,
      handoff_data: handoffData,
    };
    saveHandoffState(stateDir, conversationId, finalState);
    logger.error(JSON.stringify({
      event: "handoff_succeeded",
      from_conversation_id: conversationId,
      to_conversation_id: newConvId,
      from_session_id: checkpoint.session_id,
      to_session_id: handoffData.session_id,
      handoff_id: handoffData.handoff_id,
    }));

    return { action: "handed_off", ...finalState };
  } finally {
    releaseLock();
  }
}

export async function handleStopHook(options) {
  const key = `${options?.stateDir || "default"}:${options?.payload?.conversationId || options?.env?.ANTIGRAVITY_CONVERSATION_ID || ""}`;
  const prev = inProcessLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => runStopHookCore(options));
  inProcessLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (inProcessLocks.get(key) === next) inProcessLocks.delete(key);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    let payload = {};
    if (raw) {
      try { payload = JSON.parse(raw); } catch {
        console.error(JSON.stringify({ event: "stop_hook_invalid_json" }));
        process.stdout.write(JSON.stringify({}));
        process.exit(0);
      }
    }
    await handleStopHook({ payload });
  } catch (error) {
    console.error(JSON.stringify({
      event: "stop_hook_unhandled_error",
      error: error instanceof Error ? error.message : String(error),
    }));
  }
  process.stdout.write(JSON.stringify({}));
}
