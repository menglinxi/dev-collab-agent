#!/usr/bin/env node
/**
 * DevCollab local Agent runner. Outbound HTTPS only; task text is never executed as shell.
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}
const server = (arg("--server", process.env.DEVCOLLAB_SERVER) || "").replace(/\/$/, "");
const token = arg("--token", process.env.DEVCOLLAB_TOKEN);
const project = arg("--project", process.env.DEVCOLLAB_PROJECT);
const executorPath = arg("--executor", process.env.DEVCOLLAB_EXECUTOR);
const pollMs = Math.max(1000, Number(arg("--poll-ms", process.env.DEVCOLLAB_POLL_MS || "5000")));
const leaseSeconds = Math.min(900, Math.max(30, Number(arg("--lease-seconds", "180"))));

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
  if (!response.ok) throw new Error(data.error || "HTTP_" + response.status);
  return data;
}
const sleep = (ms) => new Promise((done) => {
  const timer = setTimeout(done, ms);
  controller.signal.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
});

async function runTask(task) {
  const taskPath = "/v1/tasks/" + encodeURIComponent(task.id);
  let leaseLost = false;
  let renewing = false;
  const renew = async () => {
    if (renewing || leaseLost || controller.signal.aborted) return;
    renewing = true;
    try {
      await api(taskPath + "/lease", "POST", { claim_id: task.claim_id, lease_seconds: leaseSeconds });
    } catch {
      leaseLost = true;
      console.error(JSON.stringify({ event: "lease_lost", task_id: task.id }));
    } finally { renewing = false; }
  };
  const timer = setInterval(renew, Math.max(10000, Math.floor(leaseSeconds * 1000 / 3)));
  try {
    await api(taskPath + "/status", "POST", { claim_id: task.claim_id, status: "IN_PROGRESS" });
    const result = await executeTask(task, { api, signal: controller.signal, heartbeat: () => api("/v1/heartbeat", "POST", {}), renewLease: renew });
    if (leaseLost) throw new Error("CLAIM_LEASE_LOST");
    if (!result || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(result.result_sha || "") || !/^https:\/\/github\.com\//i.test(result.commit_url || "")) {
      throw new Error("EXECUTOR_MUST_RETURN_VALID_COMMIT_SHA_AND_GITHUB_URL");
    }
    await api(taskPath + "/report", "POST", {
      claim_id: task.claim_id, result_sha: result.result_sha, commit_url: result.commit_url,
      test_summary: result.test_summary || "Not provided by executor",
      evidence: Array.isArray(result.evidence) ? result.evidence : []
    });
    await api(taskPath + "/status", "POST", { claim_id: task.claim_id, status: "REVIEW" });
    console.log(JSON.stringify({ event: "task_submitted_for_review", task_id: task.id, result_sha: result.result_sha }));
  } catch (error) {
    if (!controller.signal.aborted && !leaseLost) {
      try {
        const reason = String(error?.message || "EXECUTION_FAILED").replaceAll(token, "[REDACTED]").slice(0, 2000);
        await api(taskPath + "/status", "POST", { claim_id: task.claim_id, status: "FAILED", error: reason });
      } catch {}
    }
    console.error(JSON.stringify({ event: "task_failed", task_id: task.id, reason: String(error?.message || "EXECUTION_FAILED").slice(0, 200) }));
  } finally { clearInterval(timer); }
}

console.log(JSON.stringify({ event: "agent_started", project_id: project, poll_ms: pollMs }));
while (!controller.signal.aborted) {
  try {
    await api("/v1/heartbeat", "POST", {});
    const response = await api("/v1/tasks/claim", "POST", { project_id: project, lease_seconds: leaseSeconds });
    if (response.task) await runTask(response.task);
    else await sleep(pollMs);
  } catch (error) {
    if (!controller.signal.aborted) {
      console.error(JSON.stringify({ event: "poll_error", reason: String(error?.message || "POLL_FAILED").slice(0, 200) }));
      await sleep(Math.min(30000, pollMs * 2));
    }
  }
}
console.log(JSON.stringify({ event: "agent_stopped" }));
