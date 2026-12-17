import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function getDefaultStateDir(baseDir = process.cwd()) {
  return join(baseDir, ".devcollab-state");
}

function safeFileKey(id) {
  return String(id || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * Atomically writes JSON to targetPath via a temp file, preserving the
 * previous valid file as `.bak` before replacing it.
 */
export function writeJsonAtomic(targetPath, data) {
  const serialized = JSON.stringify(data, null, 2);
  // Validate serialized JSON before touching disk
  JSON.parse(serialized);
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  const bakPath = `${targetPath}.bak`;

  try {
    writeFileSync(tmpPath, serialized, "utf8");
    if (existsSync(targetPath)) {
      try {
        JSON.parse(readFileSync(targetPath, "utf8"));
        copyFileSync(targetPath, bakPath);
      } catch {
        // Existing primary file is already corrupt; keep any valid .bak untouched
      }
    }
    renameSync(tmpPath, targetPath);
  } catch (error) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}

export function readJsonWithBackup(targetPath) {
  const bakPath = `${targetPath}.bak`;
  if (existsSync(targetPath)) {
    try {
      return JSON.parse(readFileSync(targetPath, "utf8"));
    } catch {
      // Fall through to backup recovery
    }
  }
  if (existsSync(bakPath)) {
    try {
      return JSON.parse(readFileSync(bakPath, "utf8"));
    } catch {
      return null;
    }
  }
  return null;
}

export function captureGitState(repoDir) {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();
    const status = execFileSync("git", ["status", "--short"], { cwd: repoDir, encoding: "utf8" }).trim();
    return {
      branch,
      commit,
      working_tree_clean: status.length === 0,
      status_summary: status || "clean",
    };
  } catch (error) {
    return {
      branch: "unknown",
      commit: "unknown",
      working_tree_clean: false,
      status_summary: `git_unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function saveCheckpoint(stateDir, checkpoint) {
  if (!checkpoint || !checkpoint.conversation_id) {
    throw new Error("CHECKPOINT_CONVERSATION_ID_REQUIRED");
  }
  mkdirSync(stateDir, { recursive: true });
  const record = {
    conversation_id: checkpoint.conversation_id,
    server_url: checkpoint.server_url || "",
    project_id: checkpoint.project_id || "",
    session_id: checkpoint.session_id || "",
    task_id: checkpoint.task_id || null,
    claim_id: checkpoint.claim_id || null,
    goal: checkpoint.goal || "",
    stage: checkpoint.stage || "in_progress",
    completed: Array.isArray(checkpoint.completed) ? checkpoint.completed : [],
    pending: Array.isArray(checkpoint.pending) ? checkpoint.pending : [],
    decisions_and_constraints: Array.isArray(checkpoint.decisions_and_constraints) ? checkpoint.decisions_and_constraints : [],
    git: checkpoint.git || (checkpoint.repo_dir ? captureGitState(checkpoint.repo_dir) : { branch: "unknown", commit: "unknown", working_tree_clean: false, status_summary: "not_captured" }),
    tests: checkpoint.tests || { command: "not_run", status: "pending", summary: "" },
    last_error: checkpoint.last_error || null,
    next_action: checkpoint.next_action || "",
    handoff_id: checkpoint.handoff_id || null,
    token_env_file: checkpoint.token_env_file || null,
    token_env_key: checkpoint.token_env_key || null,
    updated_at: new Date().toISOString(),
  };
  const filePath = join(stateDir, `checkpoint-${safeFileKey(record.conversation_id)}.json`);
  writeJsonAtomic(filePath, record);
  return record;
}

export function loadCheckpoint(stateDir, conversationId) {
  const filePath = join(stateDir, `checkpoint-${safeFileKey(conversationId)}.json`);
  return readJsonWithBackup(filePath);
}

export function loadHandoffState(stateDir, conversationId) {
  const filePath = join(stateDir, `handoff-${safeFileKey(conversationId)}.json`);
  return readJsonWithBackup(filePath);
}

export function saveHandoffState(stateDir, conversationId, state) {
  mkdirSync(stateDir, { recursive: true });
  const filePath = join(stateDir, `handoff-${safeFileKey(conversationId)}.json`);
  writeJsonAtomic(filePath, { ...state, updated_at: new Date().toISOString() });
}

export function createCheckpointTracker({
  stateDir,
  repoDir,
  serverUrl,
  projectId,
  sessionId,
  conversationId,
  task,
  saveFn = saveCheckpoint,
  captureGitFn = captureGitState,
}) {
  let checkpointFailed = false;
  let latestCheckpoint = {
    conversation_id: conversationId || sessionId,
    server_url: serverUrl,
    project_id: projectId,
    session_id: sessionId,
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
  const update = (patch = {}) => {
    latestCheckpoint = {
      ...latestCheckpoint,
      ...patch,
      conversation_id: conversationId || sessionId,
      server_url: serverUrl,
      project_id: projectId,
      session_id: sessionId,
      task_id: task.id,
      claim_id: task.claim_id,
      git: patch.git || captureGitFn(repoDir),
    };
    try {
      const saved = saveFn(stateDir, latestCheckpoint);
      checkpointFailed = false;
      return saved;
    } catch (error) {
      checkpointFailed = true;
      const err = new Error(`CHECKPOINT_PERSISTENCE_FAILED: ${error instanceof Error ? error.message : String(error)}`);
      throw err;
    }
  };
  return {
    update,
    isFailed: () => checkpointFailed,
    getLatest: () => latestCheckpoint,
  };
}
export function verifyCheckpointConsistency(checkpoint, expected = {}) {
  const mismatches = [];
  if (!checkpoint) {
    return { ok: false, mismatches: ["CHECKPOINT_MISSING"] };
  }
  if (expected.task_id && checkpoint.task_id !== expected.task_id) {
    mismatches.push(`task_id mismatch: ${checkpoint.task_id} !== ${expected.task_id}`);
  }
  if (expected.session_id && checkpoint.session_id !== expected.session_id) {
    mismatches.push(`session_id mismatch: ${checkpoint.session_id} !== ${expected.session_id}`);
  }
  if (expected.claim_id && checkpoint.claim_id !== expected.claim_id) {
    mismatches.push(`claim_id mismatch: ${checkpoint.claim_id} !== ${expected.claim_id}`);
  }
  if (expected.branch && checkpoint.git?.branch && checkpoint.git.branch !== "unknown" && checkpoint.git.branch !== expected.branch) {
    mismatches.push(`git.branch mismatch: ${checkpoint.git.branch} !== ${expected.branch}`);
  }
  return { ok: mismatches.length === 0, mismatches };
}

export function buildRecoveryPrompt(checkpoint, handoff) {
  return [
    "DevCollab 自动会话交接恢复指令（请立即接管并继续执行）：",
    "",
    `- DevCollab Server: ${checkpoint.server_url}`,
    `- Project ID: ${checkpoint.project_id}`,
    `- Successor Session ID: ${handoff.session_id}`,
    `- Handoff ID: ${handoff.handoff_id}`,
    `- Task ID: ${handoff.task_id ?? checkpoint.task_id ?? "none"}`,
    `- New Claim ID: ${handoff.claim_id ?? "none"}`,
    "",
    "### 原任务目标与约束",
    `- 目标: ${checkpoint.goal || "(未填写)"}`,
    `- 约束: ${(checkpoint.decisions_and_constraints || []).join("; ") || "(无)"}`,
    "",
    "### 进度与工作区状态",
    `- 当前阶段: ${checkpoint.stage}`,
    `- 已完成: ${(checkpoint.completed || []).join("; ") || "(无)"}`,
    `- 未完成: ${(checkpoint.pending || []).join("; ") || "(无)"}`,
    `- Git 分支: ${checkpoint.git?.branch || "unknown"}`,
    `- 最新 Commit: ${checkpoint.git?.commit || "unknown"}`,
    `- 工作区状态: ${checkpoint.git?.status_summary || "unknown"}`,
    `- 测试结果: ${checkpoint.tests?.command || "none"} -> ${checkpoint.tests?.status || "unknown"} (${checkpoint.tests?.summary || ""})`,
    `- 最近错误: ${checkpoint.last_error || "none"}`,
    "",
    "### 下一步动作",
    `1. 先调用 GET /v1/handoffs/${handoff.handoff_id}（或 MCP devcollab_get_handoff）消费交接包，并发送 session heartbeat（session_id: ${handoff.session_id}）。`,
    `2. 使用新 Claim ID（${handoff.claim_id ?? "none"}）与新 Session ID（${handoff.session_id}）继续执行：${checkpoint.next_action || "完成剩余任务并提交 GitHub 证据"}。`,
  ].join("\n");
}
