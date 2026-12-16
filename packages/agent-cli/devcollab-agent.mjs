#!/usr/bin/env node
/**
 * DevCollab local Agent runner. Outbound HTTPS only; task text is never executed as shell.
 * Each runner owns one persistent project-scoped conversation session.
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { captureGitState, getDefaultStateDir, saveCheckpoint } from "../antigravity-adapter/checkpoint.mjs";

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}
const server = (arg("--server", process.env.DEVCOLLAB_SERVER) || "").replace(/\/$/, "");
const token = arg("--token", process.env.DEVCOLLAB_TOKEN);
const project = arg("--project", process.env.DEVCOLLAB_PROJECT);
const executorPath = arg("--executor", process.env.DEVCOLLAB_EXECUTOR);
let configuredSession = arg("--session", process.env.DEVCOLLAB_SESSION);
const conversationId = arg("--conversation-id", process.env.ANTIGRAVITY_CONVERSATION_ID || "");
const stateDir = arg("--state-dir", process.env.DEVCOLLAB_STATE_DIR || getDefaultStateDir());
const repoDir = arg("--repo-dir", process.env.DEVCOLLAB_REPO_DIR || process.cwd());
const pollMs = Math.max(1000, Number(arg("--poll-ms", process.env.DEVCOLLAB_POLL_MS || "5000")));
const leaseSeconds = Math.min(900, Math.max(30, Number(arg("--lease-seconds", "180"))));
const sessionHeartbeatMs = Math.max(15000, Number(arg("--session-heartbeat-ms", "30000")));
const handoffThreshold = Math.min(0.95, Math.max(0.5, Number(arg("--handoff-threshold", process.env.DEVCOLLAB_HANDOFF_THRESHOLD || "0.75"))));

if (!server || !token || !project || !executorPath) {
  console.error("Required: --server URL --token TOKEN --project ID --executor ./executor.mjs (or DEVCOLLAB_* env vars).");
  process.exit(2);
}
if (!/^https:\/\//i.test(server)) {
  console.error("Server URL must use HTTPS.");
  process.exit(2);
}
const imported = await import(pathToFileURL(resolve(executorPath)).href);
const executeTask = imported.executeTask || imported.default;
if (typeof executeTask !== "function") {
  console.error("Executor must export executeTask(task, context) or a default function.");
  process.exit(2);
}

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => controller.abort());

async function api(path, method = "GET", payload) {
  const response = await fetch(server + path, {
    method,
    headers: { authorization: "Bearer " + token, ...(payload ? { "content-type": "application/json" } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: controller.signal
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "HTTP_" + response.status);
    error.status = response.status;
    error.code = data.error;
    throw error;
  }
  return data;
}

let sessionId;
async function initializeSession() {
  if (configuredSession) {
    const resumed = await api("/v1/sessions/" + encodeURIComponent(configuredSession) + "/resume", "POST", {});
    sessionId = resumed.id || configuredSession;
  } else {
    // A fresh runner process is a distinct conversation. Never attach it to an
    // arbitrary active session, which could belong to another concurrent runner.
    const created = await api("/v1/sessions", "POST", { project_id: project, label: "agent-cli " + new Date().toISOString() });
    sessionId = created.id;
  }
  if (!sessionId) throw new Error("SESSION_INITIALIZATION_FAILED");
  console.log(JSON.stringify({ event: "session_ready", session_id: sessionId, project_id: project }));
}
const sleep = (ms) => new Promise((done) => {
  const timer = setTimeout(done, ms);
  controller.signal.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
});

let sessionHeartbeatBusy = false;
async function heartbeatSession() {
  if (sessionHeartbeatBusy || !sessionId || controller.signal.aborted) return;
  sessionHeartbeatBusy = true;
  try {
    await api("/v1/sessions/" + encodeURIComponent(sessionId) + "/heartbeat", "POST", {});
  } catch (error) {
    console.error(JSON.stringify({ event: "session_heartbeat_failed", code: error.code || error.message }));
  } finally { sessionHeartbeatBusy = false; }
}

async function runTask(task) {
  const taskPath = "/v1/tasks/" + encodeURIComponent(task.id);
  const taskSessionId = sessionId;
  const activeConversationId = conversationId || taskSessionId;
  const taskController = new AbortController();
  const taskSignal = AbortSignal.any([controller.signal, taskController.signal]);
  let handoffPerformed = false;
  let leaseLost = false;
  let renewing = false;
  let latestCheckpoint = {
    conversation_id: activeConversationId,
    server_url: server,
    project_id: project,
    session_id: taskSessionId,
    task_id: task.id,
    claim_id: task.claim_id,
    goal: task.title || task.task_key || "",
    stage: "claimed",
    completed: ["task claimed"],
    pending: ["execute task", "run tests", "report commit"],
    decisions_and_constraints: ["staging only", "no self-approval"],
    tests: { command: "pending", status: "pending", summary: "" },
    last_error: null,
    next_action: "transition to IN_PROGRESS and execute task",
  };
  const updateCheckpoint = (patch = {}) => {
    latestCheckpoint = {
      ...latestCheckpoint,
      ...patch,
      conversation_id: activeConversationId,
      server_url: server,
      project_id: project,
      session_id: taskSessionId,
      task_id: task.id,
      claim_id: task.claim_id,
      git: patch.git || captureGitState(repoDir),
    };
    try {
      return saveCheckpoint(stateDir, latestCheckpoint);
    } catch (err) {
      console.error(JSON.stringify({ event: "checkpoint_save_failed", reason: err instanceof Error ? err.message : String(err) }));
      return latestCheckpoint;
    }
  };
  updateCheckpoint();
  const renew = async () => {
    if (renewing || leaseLost || controller.signal.aborted) return;
    renewing = true;
    try {
      await api(taskPath + "/lease", "POST", { claim_id: task.claim_id, session_id: taskSessionId, lease_seconds: leaseSeconds });
    } catch {
      leaseLost = true;
      console.error(JSON.stringify({ event: "lease_lost", task_id: task.id }));
    } finally { renewing = false; }
  };
  const requestContextHandoff = async ({ used_tokens, window_tokens, packet, reason = "context_threshold" }) => {
    if (!Number.isSafeInteger(used_tokens) || !Number.isSafeInteger(window_tokens) || window_tokens <= 0 ||
        used_tokens / window_tokens < handoffThreshold) {
      return { triggered: false, threshold: handoffThreshold };
    }
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) throw new Error("HANDOFF_PACKET_REQUIRED");
    const result = await api("/v1/sessions/" + encodeURIComponent(taskSessionId) + "/handoff", "POST", {
      reason, context_used_tokens: used_tokens, context_window_tokens: window_tokens,
      task_id: task.id, claim_id: task.claim_id, packet
    });
    handoffPerformed = true;
    sessionId = result.session_id;
    taskController.abort("SESSION_HANDOFF");
    console.log(JSON.stringify({
      event: "session_handoff_ready", handoff_id: result.handoff_id, from_session_id: taskSessionId,
      session_id: result.session_id, task_id: task.id, claim_id: result.claim_id,
      context_ratio: used_tokens / window_tokens, packet: result.packet
    }));
    return { triggered: true, ...result };
  };
  const timer = setInterval(renew, Math.max(10000, Math.floor(leaseSeconds * 1000 / 3)));
  try {
    await api(taskPath + "/status", "POST", { claim_id: task.claim_id, session_id: taskSessionId, status: "IN_PROGRESS" });
    updateCheckpoint({ stage: "in_progress", completed: ["task claimed", "status IN_PROGRESS"], next_action: "execute task steps" });
    const result = await executeTask(task, {
      api, sessionId: taskSessionId, projectId: project, signal: taskSignal,
      heartbeat: () => api("/v1/heartbeat", "POST", {}),
      heartbeatSession, renewLease: renew, requestContextHandoff,
      reportContextUsage: requestContextHandoff,
      saveCheckpoint: updateCheckpoint
    });
    if (leaseLost) throw new Error("CLAIM_LEASE_LOST");
    if (!result || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(result.result_sha || "") || !/^https:\/\/github\.com\//i.test(result.commit_url || "")) {
      throw new Error("EXECUTOR_MUST_RETURN_VALID_COMMIT_SHA_AND_GITHUB_URL");
    }
    updateCheckpoint({
      stage: "tested",
      completed: [...new Set([...latestCheckpoint.completed, "tests completed", "commit created"])],
      pending: ["report delivery", "submit REVIEW"],
      tests: { command: "executor_tests", status: "passed", summary: result.test_summary || "" },
      next_action: "report delivery and submit REVIEW",
    });
    await api(taskPath + "/report", "POST", {
      claim_id: task.claim_id, session_id: taskSessionId, result_sha: result.result_sha, commit_url: result.commit_url,
      test_summary: result.test_summary || "Not provided by executor",
      evidence: Array.isArray(result.evidence) ? result.evidence : []
    });
    await api(taskPath + "/status", "POST", { claim_id: task.claim_id, session_id: taskSessionId, status: "REVIEW" });
    updateCheckpoint({
      stage: "review",
      completed: [...new Set([...latestCheckpoint.completed, "delivery reported", "submitted REVIEW"])],
      pending: ["reviewer approval"],
      next_action: "await reviewer approval",
    });
    console.log(JSON.stringify({ event: "task_submitted_for_review", task_id: task.id, result_sha: result.result_sha }));
  } catch (error) {
    if (handoffPerformed) {
      console.error(JSON.stringify({ event: "task_execution_handed_off", task_id: task.id, successor_session_id: sessionId }));
      return;
    }
    const reason = String(error?.message || "EXECUTION_FAILED").replaceAll(token, "[REDACTED]").slice(0, 2000);
    updateCheckpoint({ stage: "failed", last_error: reason, next_action: "retry or inspect error" });
    if (!controller.signal.aborted && !leaseLost) {
      try {
        await api(taskPath + "/status", "POST", { claim_id: task.claim_id, session_id: taskSessionId, status: "FAILED", error: reason });
      } catch {}
    }
    console.error(JSON.stringify({ event: "task_failed", task_id: task.id, reason: String(error?.message || "EXECUTION_FAILED").slice(0, 200) }));
  } finally { clearInterval(timer); }
}

await initializeSession();
const sessionTimer = setInterval(heartbeatSession, sessionHeartbeatMs);
console.log(JSON.stringify({ event: "agent_started", project_id: project, session_id: sessionId, poll_ms: pollMs }));
try {
  while (!controller.signal.aborted) {
    try {
      await api("/v1/heartbeat", "POST", {});
      const response = await api("/v1/tasks/claim", "POST", { project_id: project, session_id: sessionId, lease_seconds: leaseSeconds });
      if (response.task) await runTask(response.task);
      else await sleep(pollMs);
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error.code === "SESSION_INVALID_OR_INACTIVE" || error.code === "SESSION_CLOSED") {
          sessionId = undefined;
          configuredSession = undefined;
          await initializeSession();
          continue;
        }
        console.error(JSON.stringify({ event: "poll_error", reason: String(error?.message || "POLL_FAILED").slice(0, 200) }));
        await sleep(Math.min(30000, pollMs * 2));
      }
    }
  }
} finally {
  clearInterval(sessionTimer);
}
console.log(JSON.stringify({ event: "agent_stopped", session_id: sessionId }));
