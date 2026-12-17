#!/usr/bin/env node
/**
 * DevCollab local Agent runner. Outbound HTTPS only; task text is never executed as shell.
 * Each runner owns one persistent project-scoped conversation session.
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { getDefaultStateDir } from "../antigravity-adapter/checkpoint.mjs";
import { executeClaimedTask } from "./runner-core.mjs";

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

await initializeSession();
const sessionTimer = setInterval(heartbeatSession, sessionHeartbeatMs);
console.log(JSON.stringify({ event: "agent_started", project_id: project, session_id: sessionId, poll_ms: pollMs }));
try {
  while (!controller.signal.aborted) {
    try {
      await api("/v1/heartbeat", "POST", {});
      const response = await api("/v1/tasks/claim", "POST", { project_id: project, session_id: sessionId, lease_seconds: leaseSeconds });
      if (response.task) {
        await executeClaimedTask(response.task, {
          api, executeTask, server, token, project, sessionId, conversationId, stateDir, repoDir,
          leaseSeconds, handoffThreshold, controller, heartbeatSession,
          onSessionRotated: (nextId) => { sessionId = nextId; },
        });
      } else {
        await sleep(pollMs);
      }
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
