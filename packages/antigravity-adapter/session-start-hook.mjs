import { pathToFileURL } from "node:url";
import { getDefaultStateDir, loadCheckpoint } from "./checkpoint.mjs";

export function handleSessionStartHook({ payload, env = process.env, stateDir = getDefaultStateDir() }) {
  const conversationId = payload?.conversationId || env.ANTIGRAVITY_CONVERSATION_ID || "";
  if (!conversationId) return {};
  const checkpoint = loadCheckpoint(stateDir, conversationId);
  if (!checkpoint || !checkpoint.handoff_id) return {};
  return {
    additionalContext: [
      `[DevCollab Handoff Active] 本会话已绑定继任 Session ${checkpoint.session_id}（来自 Handoff ${checkpoint.handoff_id}）。`,
      `请使用 Task ID ${checkpoint.task_id || "none"} 与新 Claim ID ${checkpoint.claim_id || "none"}，先消费 GET /v1/handoffs/${checkpoint.handoff_id} 后继续执行：${checkpoint.next_action || ""}`,
    ].join("\n"),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  let payload = {};
  if (raw) {
    try { payload = JSON.parse(raw); } catch { payload = {}; }
  }
  const out = handleSessionStartHook({ payload });
  process.stdout.write(JSON.stringify(out));
}
