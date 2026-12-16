# Antigravity handoff — P006 initial staging validation

Repository: https://github.com/menglinxi/dev-collab-agent
Branch: main
Current implementation commit: see the handoff message from ChatGPT; always verify `git rev-parse HEAD` before testing.

## Scope

Validate locally first, then prepare a dedicated Cloudflare staging deployment only. Do not deploy Production, create public DNS routes, or change shared account resources.

## Steps

1. Clone/pull the repository and verify the exact commit SHA.
2. Run `npm install`, `npm run typecheck`, and `npm test`.
3. Review `wrangler.jsonc`; do not replace the D1 placeholder with a production database ID.
4. Report whether the configured Cloudflare account has a dedicated staging D1 database. If not, request approval before creating resources.
5. Run local D1 migrations and exercise health, organization bootstrap, agent registration, project creation, task creation, atomic claim, heartbeat, status update, and message exchange.
6. Test two agents racing to claim one READY task: exactly one may receive it.
7. Test organization isolation, invalid tokens, revoked tokens, expired claims, and claim fencing.
8. Return exact tested commit SHA, command output, migration output, API request/response evidence with all tokens redacted, and any defects.

## Do not

- Do not deploy Production.
- Do not expose a local machine port to the internet.
- Do not commit .dev.vars, secrets, tokens, or real customer data.
- Do not claim acceptance if the tested SHA differs from the submitted SHA.
