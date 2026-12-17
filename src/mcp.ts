import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

type Json = Record<string, unknown>;
type ApiCall = (method: string, path: string, payload?: Json) => Promise<Response>;

function createServer(apiCall: ApiCall): McpServer {
  const server = new McpServer({ name: "DevCollab AI", version: "0.2.0" });
  const registerTool = <T extends Record<string, z.ZodTypeAny>>(
    name: string,
    config: { description?: string; inputSchema?: T; _meta?: Record<string, unknown> },
    handler: (args: { [K in keyof T]: z.infer<T[K]> }) => Promise<any>
  ) =>
    server.registerTool(name, {
      ...config,
      _meta: {
        ...(config._meta ?? {}),
        securitySchemes: [{ type: "oauth2", scopes: ["devcollab"] }]
      }
    } as any, handler as any);

  async function call(method: string, path: string, payload?: Json) {
    const response = await apiCall(method, path, payload);
    const data = await response.json().catch(() => ({ error: "INVALID_API_RESPONSE" }));
    return {
      content: [{ type: "text" as const, text: JSON.stringify(data) }],
      ...(response.status >= 400 ? { isError: true } : {})
    };
  }

  registerTool("devcollab_create_session", {
    description: "Create a persistent conversation session scoped to one project and the authenticated Agent. Keep the returned session_id for all work in this conversation.",
    inputSchema: { project_id: z.string().min(1).max(80), label: z.string().max(160).optional() }
  }, async (args) => call("POST", "/v1/sessions", args as Json));

  registerTool("devcollab_list_sessions", {
    description: "List this Agent's sessions in a project so a conversation can recover its existing session.",
    inputSchema: { project_id: z.string().min(1).max(80) }
  }, async ({ project_id }) => call("GET", "/v1/sessions?project_id=" + encodeURIComponent(project_id)));

  registerTool("devcollab_resume_session", {
    description: "Resume an existing non-closed session owned by this Agent.",
    inputSchema: { session_id: z.string().min(1).max(80) }
  }, async ({ session_id }) => call("POST", "/v1/sessions/" + encodeURIComponent(session_id) + "/resume", {}));

  registerTool("devcollab_heartbeat_session", {
    description: "Refresh the active session heartbeat.",
    inputSchema: { session_id: z.string().min(1).max(80) }
  }, async ({ session_id }) => call("POST", "/v1/sessions/" + encodeURIComponent(session_id) + "/heartbeat", {}));

  registerTool("devcollab_close_session", {
    description: "Close a session and immediately expire its active task leases.",
    inputSchema: { session_id: z.string().min(1).max(80) }
  }, async ({ session_id }) => call("POST", "/v1/sessions/" + encodeURIComponent(session_id) + "/close", {}));

  registerTool("devcollab_handoff_session", {
    description: "Atomically close this session and create a successor session with a durable handoff packet. Call before context exhaustion; include task_id and claim_id together when transferring an active task. The host runtime must start a fresh conversation using the returned session_id and packet.",
    inputSchema: {
      session_id: z.string().min(1).max(80),
      reason: z.string().max(80).optional(),
      context_used_tokens: z.number().int().nonnegative().optional(),
      context_window_tokens: z.number().int().positive().optional(),
      task_id: z.string().min(1).max(80).optional(),
      claim_id: z.string().min(1).max(80).optional(),
      packet: z.object({
        objective: z.string().max(4000),
        constraints: z.array(z.string().max(1000)).max(30).optional(),
        completed: z.array(z.string().max(2000)).max(50).optional(),
        remaining: z.array(z.string().max(2000)).max(50).optional(),
        decisions: z.array(z.string().max(2000)).max(30).optional(),
        artifacts: z.array(z.string().max(1000)).max(30).optional(),
        git: z.object({ branch: z.string().max(200).optional(), commit: z.string().max(64).optional(), dirty_worktree: z.boolean().optional() }).optional(),
        tests: z.array(z.string().max(1000)).max(30).optional(),
        next_action: z.string().max(4000)
      })
    }
  }, async ({ session_id, ...payload }) => call("POST", "/v1/sessions/" + encodeURIComponent(session_id) + "/handoff", payload as Json));

  registerTool("devcollab_get_handoff", {
    description: "Fetch a persisted handoff packet by handoff_id when resuming in a successor session.",
    inputSchema: { handoff_id: z.string().min(1).max(80) }
  }, async ({ handoff_id }) => call("GET", "/v1/handoffs/" + encodeURIComponent(handoff_id)));

  registerTool("devcollab_list_projects", {
    description: "List projects accessible to the authenticated DevCollab Agent.",
    inputSchema: {}
  }, async () => call("GET", "/v1/projects"));

  registerTool("devcollab_create_project", {
    description: "Create a project in the authenticated organization. The creator becomes project owner.",
    inputSchema: {
      project_key: z.string().min(1).max(24),
      name: z.string().min(1).max(160),
      repository_url: z.string().url().optional(),
      default_branch: z.string().max(120).optional(),
      baseline_sha: z.string().max(64).optional(),
      tech_stack: z.string().max(500).optional()
    }
  }, async (args) => call("POST", "/v1/projects", args as Json));

  registerTool("devcollab_get_project", {
    description: "Get project metadata by project ID, if the authenticated Agent is a member.",
    inputSchema: { project_id: z.string().min(1).max(80) }
  }, async ({ project_id }) => call("GET", "/v1/projects/" + encodeURIComponent(project_id)));

  registerTool("devcollab_list_tasks", {
    description: "List tasks in a project the authenticated Agent can access.",
    inputSchema: { project_id: z.string().min(1).max(80), session_id: z.string().min(1).max(80) }
  }, async ({ project_id, session_id }) => call("GET", "/v1/tasks?project_id=" + encodeURIComponent(project_id) + "&session_id=" + encodeURIComponent(session_id)));

  registerTool("devcollab_create_task", {
    description: "Create a task in an accessible project.",
    inputSchema: {
      project_id: z.string().min(1).max(80),
      task_key: z.string().min(1).max(32),
      title: z.string().min(1).max(240),
      description: z.string().max(20000).optional(),
      priority: z.number().int().min(1).max(5).optional(),
      acceptance_criteria: z.array(z.string().max(2000)).max(30).optional(),
      assigned_agent_id: z.string().min(1).max(80).optional()
    }
  }, async ({ project_id, ...payload }) => call("POST", "/v1/projects/" + encodeURIComponent(project_id) + "/tasks", payload as Json));

  registerTool("devcollab_claim_task", {
    description: "Atomically claim the next available task in a project. Returns a claim_id fencing token and lease expiry.",
    inputSchema: {
      project_id: z.string().min(1).max(80),
      session_id: z.string().min(1).max(80),
      lease_seconds: z.number().int().min(30).max(900).optional()
    }
  }, async (args) => call("POST", "/v1/tasks/claim", args as Json));

  registerTool("devcollab_update_task_status", {
    description: "Update a task currently claimed by this Agent (e.g. IN_PROGRESS, REVIEW, FAILED). DONE requires separate Reviewer approval via devcollab_approve_task.",
    inputSchema: {
      task_id: z.string().min(1).max(80),
      claim_id: z.string().min(1).max(80),
      session_id: z.string().min(1).max(80),
      status: z.enum(["IN_PROGRESS", "REVIEW", "ACCEPTANCE", "DONE", "BLOCKED", "FAILED", "CANCELLED"]),
      result_sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i).optional()
    }
  }, async ({ task_id, ...payload }) => call("POST", "/v1/tasks/" + encodeURIComponent(task_id) + "/status", payload as Json));

  registerTool("devcollab_renew_task_lease", {
    description: "Renew the current task claim lease. Requires the active claim_id; leases are limited to 30–900 seconds.",
    inputSchema: {
      task_id: z.string().min(1).max(80),
      claim_id: z.string().min(1).max(80),
      session_id: z.string().min(1).max(80),
      lease_seconds: z.number().int().min(30).max(900).optional()
    }
  }, async ({ task_id, ...payload }) => call("POST", "/v1/tasks/" + encodeURIComponent(task_id) + "/lease", payload as Json));

  registerTool("devcollab_report_task", {
    description: "Attach execution results to a currently claimed task. Include full Git commit SHA and canonical GitHub commit URL, plus test summary and evidence references when available.",
    inputSchema: {
      task_id: z.string().min(1).max(80),
      claim_id: z.string().min(1).max(80),
      session_id: z.string().min(1).max(80),
      result_sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i),
      commit_url: z.string().url().optional(),
      test_summary: z.string().max(4000).optional(),
      evidence: z.array(z.string().max(1000)).max(20).optional()
    }
  }, async ({ task_id, ...payload }) => call("POST", "/v1/tasks/" + encodeURIComponent(task_id) + "/report", payload as Json));

  registerTool("devcollab_approve_task", {
    description: "Approve a task in REVIEW or ACCEPTANCE and mark it DONE. Requires owner, maintainer, or reviewer role and cannot self-approve.",
    inputSchema: {
      task_id: z.string().min(1).max(80),
      comment: z.string().max(2000).optional()
    }
  }, async ({ task_id, comment }) => call("POST", "/v1/tasks/" + encodeURIComponent(task_id) + "/approve", comment ? { comment } : {}));

  registerTool("devcollab_send_message", {
    description: "Send a message to project collaborators, optionally scoped to a task or recipient Agent.",
    inputSchema: {
      project_id: z.string().min(1).max(80),
      body: z.string().min(1).max(20000),
      session_id: z.string().max(80).optional(),
      recipient_session_id: z.string().max(80).optional(),
      task_id: z.string().max(80).optional(),
      recipient_agent_id: z.string().max(80).optional()
    }
  }, async (args) => call("POST", "/v1/messages", args as Json));

  registerTool("devcollab_list_messages", {
    description: "List messages visible to the authenticated Agent in a project.",
    inputSchema: { project_id: z.string().min(1).max(80), session_id: z.string().min(1).max(80) }
  }, async ({ project_id, session_id }) => call("GET", "/v1/messages?project_id=" + encodeURIComponent(project_id) + "&session_id=" + encodeURIComponent(session_id)));

  registerTool("devcollab_add_project_agent", {
    description: "Add an active Agent to a project. Requires owner or maintainer role in that project.",
    inputSchema: {
      project_id: z.string().min(1).max(80),
      agent_id: z.string().min(1).max(80),
      role: z.enum(["maintainer", "contributor", "reviewer", "reader"]).optional()
    }
  }, async ({ project_id, ...payload }) => call("POST", "/v1/projects/" + encodeURIComponent(project_id) + "/agents", payload as Json));

  registerTool("devcollab_remove_project_agent", {
    description: "Remove an Agent from a project. Requires owner or maintainer role; the project owner cannot be removed.",
    inputSchema: {
      project_id: z.string().min(1).max(80),
      agent_id: z.string().min(1).max(80)
    }
  }, async ({ project_id, agent_id }) => call("DELETE", "/v1/projects/" + encodeURIComponent(project_id) + "/agents/" + encodeURIComponent(agent_id)));

  registerTool("devcollab_heartbeat", {
    description: "Update the authenticated Agent's online heartbeat.",
    inputSchema: {}
  }, async () => call("POST", "/v1/heartbeat", {}));

  registerTool("devcollab_check_controller_link", {
    description: "Check whether this authenticated external Agent is linked to an active ChatGPT Controller. If not linked, returns a short-lived one-time pairing code. This does not grant project membership or roles.",
    inputSchema: {}
  }, async () => call("POST", "/v1/controller-links/check", {}));

  registerTool("devcollab_approve_agent_link", {
    description: "Approve a one-time pairing code for an external Agent. Requires an OAuth-authenticated Controller Agent with an active refresh-token grant. Linking does not grant project membership or roles.",
    inputSchema: {
      pairing_code: z.string().min(20).max(200)
    }
  }, async (args) => call("POST", "/v1/controller-links/approve", args as Json));

  registerTool("devcollab_create_controller_session", {
    description: "Create one isolated Controller Session for this ChatGPT conversation. Call once per conversation, retain BOTH returned controller_session_id and controller_session_token in this conversation, and pass both to every controller_* tool. The token is a secret conversation capability shown once; it is not a browser or OpenAI account identifier.",
    inputSchema: { label: z.string().max(160).optional() }
  }, async (args) => call("POST", "/v1/controller-sessions", args as Json));

  registerTool("devcollab_controller_create_task", {
    description: "Create a project task owned by this exact Controller Session. The task stores origin_controller_session_id and workstream_id so executor delivery reports return only to the originating ChatGPT conversation.",
    inputSchema: {
      controller_session_id: z.string().min(1).max(80),
      controller_session_token: z.string().min(20).max(200),
      project_id: z.string().min(1).max(80),
      task_key: z.string().min(1).max(32),
      title: z.string().min(1).max(240),
      description: z.string().max(20000).optional(),
      priority: z.number().int().min(1).max(5).optional(),
      acceptance_criteria: z.array(z.string().max(2000)).max(30).optional(),
      assigned_agent_id: z.string().min(1).max(80).optional(),
      workstream_id: z.string().max(120).optional()
    }
  }, async (args) => call("POST", "/v1/controller/tasks", args as Json));

  registerTool("devcollab_controller_list_tasks", {
    description: "List only tasks created by this Controller Session. Use updated_after from the previous response for incremental polling.",
    inputSchema: {
      controller_session_id: z.string().min(1).max(80),
      controller_session_token: z.string().min(20).max(200),
      project_id: z.string().min(1).max(80),
      updated_after: z.string().optional()
    }
  }, async (args) => call("POST", "/v1/controller/tasks/list", args as Json));

  registerTool("devcollab_controller_send_message", {
    description: "Send a message from this exact Controller Session to a project Agent. Optional task_id must belong to this Controller Session.",
    inputSchema: {
      controller_session_id: z.string().min(1).max(80),
      controller_session_token: z.string().min(20).max(200),
      project_id: z.string().min(1).max(80),
      body: z.string().min(1).max(20000),
      recipient_agent_id: z.string().min(1).max(80).optional(),
      task_id: z.string().min(1).max(80).optional()
    }
  }, async (args) => call("POST", "/v1/controller/messages", args as Json));

  registerTool("devcollab_controller_list_messages", {
    description: "Read only messages sent by or addressed to this exact Controller Session, including executor task reports. Pass after from the last message created_at to poll incrementally.",
    inputSchema: {
      controller_session_id: z.string().min(1).max(80),
      controller_session_token: z.string().min(20).max(200),
      project_id: z.string().min(1).max(80),
      after: z.string().optional()
    }
  }, async (args) => call("POST", "/v1/controller/messages/list", args as Json));

  registerTool("devcollab_close_controller_session", {
    description: "Close this conversation's Controller Session capability. It can no longer read or write controller-scoped tasks/messages.",
    inputSchema: {
      controller_session_id: z.string().min(1).max(80),
      controller_session_token: z.string().min(20).max(200)
    }
  }, async ({ controller_session_id, ...payload }) =>
    call("POST", "/v1/controller-sessions/" + encodeURIComponent(controller_session_id) + "/close", payload as Json));

  registerTool("devcollab_reply_to_controller", {
    description: "Reply to the exact Controller Session that originated this task. Requires the current task claim and active executor session; the server derives the destination from tasks.origin_controller_session_id so an executor cannot select another conversation.",
    inputSchema: {
      task_id: z.string().min(1).max(80),
      claim_id: z.string().min(1).max(80),
      session_id: z.string().min(1).max(80),
      body: z.string().min(1).max(20000)
    }
  }, async ({ task_id, ...payload }) =>
    call("POST", "/v1/tasks/" + encodeURIComponent(task_id) + "/reply-to-controller", payload as Json));

  registerTool("devcollab_create_enrollment_invite", {
    description: "Create a short-lived, single-use generic Agent enrollment invite for any MCP client (Codex, Antigravity, Claude Code, Cursor, etc.). Returns an enrollment URL/code; the user redeems it at /enroll to receive one standard dca_ Agent Token once.",
    inputSchema: {
      project_id: z.string().min(1).max(80).optional(),
      project_role: z.enum(["contributor", "reviewer", "reader", "maintainer"]).optional(),
      default_agent_name: z.string().min(1).max(80).optional(),
      ttl_seconds: z.number().int().min(60).max(3600).optional()
    }
  }, async (args) => call("POST", "/v1/enrollment-invites", args as Json));

  return server;
}

export function createAgentMcpHandler(apiCall: ApiCall) {
  return createMcpHandler(() => createServer(apiCall), { route: "/mcp" });
}
