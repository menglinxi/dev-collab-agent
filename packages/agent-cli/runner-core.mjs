import { createCheckpointTracker, getDefaultStateDir } from "../antigravity-adapter/checkpoint.mjs";

export async function executeClaimedTask(task, {
  api,
  executeTask,
  server,
  token,
  project,
  sessionId,
  conversationId = "",
  stateDir = getDefaultStateDir(),
  repoDir = process.cwd(),
  leaseSeconds = 180,
  handoffThreshold = 0.75,
  controller = new AbortController(),
  heartbeatSession = async () => {},
  saveCheckpointFn,
  onSessionRotated = () => {},
}) {
  const taskPath = "/v1/tasks/" + encodeURIComponent(task.id);
  const taskSessionId = sessionId;
  const activeConversationId = conversationId || taskSessionId;
  const taskController = new AbortController();
  const taskSignal = AbortSignal.any([controller.signal, taskController.signal]);
  let handoffPerformed = false;
  let nextSessionId = taskSessionId;
  let leaseLost = false;
  let renewing = false;
  const tracker = createCheckpointTracker({
    stateDir,
    repoDir,
    serverUrl: server,
    projectId: project,
    sessionId: taskSessionId,
    conversationId: activeConversationId,
    task,
    ...(saveCheckpointFn ? { saveFn: saveCheckpointFn } : {}),
  });
  const updateCheckpoint = tracker.update;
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
    if (tracker.isFailed()) {
      throw new Error("CHECKPOINT_PERSISTENCE_FAILED_HANDOFF_BLOCKED");
    }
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
    nextSessionId = result.session_id;
    onSessionRotated(result.session_id);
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
    updateCheckpoint();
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
    if (tracker.isFailed()) throw new Error("CHECKPOINT_PERSISTENCE_FAILED");
    if (!result || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(result.result_sha || "") || !/^https:\/\/github\.com\//i.test(result.commit_url || "")) {
      throw new Error("EXECUTOR_MUST_RETURN_VALID_COMMIT_SHA_AND_GITHUB_URL");
    }
    updateCheckpoint({
      stage: "tested",
      completed: [...new Set([...tracker.getLatest().completed, "tests completed", "commit created"])],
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
      completed: [...new Set([...tracker.getLatest().completed, "delivery reported", "submitted REVIEW"])],
      pending: ["reviewer approval"],
      next_action: "await reviewer approval",
    });
    console.log(JSON.stringify({ event: "task_submitted_for_review", task_id: task.id, result_sha: result.result_sha }));
    return { status: "review", result_sha: result.result_sha };
  } catch (error) {
    if (handoffPerformed) {
      console.error(JSON.stringify({ event: "task_execution_handed_off", task_id: task.id, successor_session_id: nextSessionId }));
      return { status: "handed_off", successor_session_id: nextSessionId };
    }
    const reason = String(error?.message || "EXECUTION_FAILED").replaceAll(token, "[REDACTED]").slice(0, 2000);
    if (!tracker.isFailed()) {
      try { updateCheckpoint({ stage: "failed", last_error: reason, next_action: "retry or inspect error" }); } catch {}
    }
    if (!controller.signal.aborted && !leaseLost) {
      try {
        await api(taskPath + "/status", "POST", { claim_id: task.claim_id, session_id: taskSessionId, status: "FAILED", error: reason });
      } catch {}
    }
    console.error(JSON.stringify({ event: "task_failed", task_id: task.id, reason: String(error?.message || "EXECUTION_FAILED").slice(0, 200) }));
    return { status: "failed", reason };
  } finally { clearInterval(timer); }
}
