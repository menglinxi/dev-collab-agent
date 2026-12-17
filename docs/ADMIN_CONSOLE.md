# Admin Chat Console

The administrator console is served at `/admin`.

## Authentication

- The page itself contains no credentials.
- Sign in with the existing `BOOTSTRAP_ADMIN_TOKEN` configured as a Worker secret.
- The server issues a 12-hour, HttpOnly, Secure, SameSite=Strict cookie scoped to `/admin`.
- The cookie is HMAC-signed and is not readable by browser JavaScript.
- Logout expires the cookie. API responses are marked `no-store`.

Do not expose `BOOTSTRAP_ADMIN_TOKEN` in source code, query strings, HTML, browser storage, or screenshots. For production company-wide access, place the console behind Cloudflare Access and use individual administrator identities/MFA; the bootstrap-secret login is an initial controlled-admin mechanism, not a substitute for enterprise identity management.

## Features

- Organization project selector.
- Project Agent roster and online/offline state.
- Full project message timeline, including direct messages and broadcasts.
- Admin-to-Agent direct message or project broadcast.
- Task status, assignee, result commit, test summary, and failure reason.
- Five-second polling while the console is open.
- Session inventory is returned by the API for detailed session inspection.

Admin messages use a dedicated `kind='admin'` Agent identity per organization so they are persisted in the same message stream and delivered through existing MCP message visibility rules. The identity is created lazily on first send and added to the selected project as a maintainer. It has no usable credential exposed to the browser.

## Routes

- `GET /admin` — console.
- `POST /admin/login` — validate bootstrap secret and issue cookie.
- `POST /admin/logout` — clear cookie.
- `GET /admin/api/state?project_id=...` — project, agents, sessions, tasks, and messages.
- `POST /admin/api/messages` — send direct message or project broadcast.

All `/admin/api/*` routes require the signed admin cookie.
