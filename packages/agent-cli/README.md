# Local Agent runner

The runner uses outbound HTTPS only. It opens no local listener and never interprets task descriptions as shell commands.

## Start

Use a dedicated Agent token with membership in the target project. Prefer environment variables so the token is not exposed in the process argument list:

```sh
export DEVCOLLAB_SERVER="https://<staging-worker-host>"
export DEVCOLLAB_TOKEN="dca_<dedicated-agent-token>"
export DEVCOLLAB_PROJECT="<project-id>"
export DEVCOLLAB_EXECUTOR="./my-executor.mjs"
node packages/agent-cli/devcollab-agent.mjs
```

The executor module must export `executeTask(task, context)` or a default async function. It must return a full commit SHA and canonical GitHub commit URL:

```js
export async function executeTask(task, context) {
  // Execute only trusted local automation. Never eval task.description.
  // Use context.signal and context.renewLease() for long-running work.
  return {
    result_sha: "<full 40- or 64-character Git commit SHA>",
    commit_url: "https://github.com/owner/repo/commit/<sha>",
    test_summary: "npm test: passed (only if actually run)",
    evidence: ["CI run URL or local log reference"]
  };
}
```

The runner marks tasks IN_PROGRESS, renews leases during execution, records delivery evidence, then marks DONE. Executor errors become FAILED; the server allows up to four total claims and makes a failed task eligible again after a 15-second delay. Expired CLAIMED, IN_PROGRESS, or BLOCKED leases can be reclaimed with a fresh claim ID.

## Security

- Use a separate Agent token per machine and revoke it if the machine is lost.
- Keep tokens in a secret manager/environment, never source control or logs.
- Do not turn untrusted task descriptions into shell commands; the executor is trusted local code and should enforce an allowlist.
- Staging only until a separate production security review and approval.
- Stop with SIGINT/SIGTERM; the runner stops claiming new tasks.
