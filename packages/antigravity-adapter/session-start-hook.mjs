import { pathToFileURL } from "node:url";
import { getDefaultStateDir, loadCheckpoint, verifyCheckpointConsistency } from "./checkpoint.mjs";

export function handleSessionStartHook({
  payload,
  env = process.env,
  stateDir = getDefaultStateDir(),
  expected = {},
  logger = console,
}) {
  const conversationId = payload?.conversationId || env.ANTIGRAVITY_CONVERSATION_ID || "";
  if (!conversationId) return {};
  const checkpoint = loadCheckpoint(stateDir, conversationId);
  if (!checkpoint || !checkpoint.handoff_id) return {};

  const consistency = verifyCheckpointConsistency(checkpoint, expected);
  if (!consistency.ok) {
    logger.error(JSON.stringify({
      event: "session_start_consistency_mismatch",
      conversationId,
      mismatches: consistency.mismatches,
    }));
    return {
      additionalContext: `[DevCollab Handoff Warning] 检查点一致性校验发现差异: ${consistency.mismatches.join("; ")}`,
    };
  }

  return {
    additionalContext: [
      `[DevCollab Handoff Active] 本会话已绑定继任 Session ${checkpoint.session_id}（来自 Handoff ${checkpoint.handoff_id}）。`,
      `一致性校验通过（Task=${checkpoint.task_id || "none"}, Claim=${checkpoint.claim_id || "none"}, Branch=${checkpoint.git?.branch || "unknown"}）。`,
      `请先消费 GET /v1/handoffs/${checkpoint.handoff_id} 后继续执行：${checkpoint.next_action || ""}`,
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
