# Cox

Cox is a Web UI and desktop client for coding agents, derived from T3 Code.

## Scope

- Keep the browser UI, local Node server, agent providers, projects, threads, terminals, Git and checkpoints.
- The desktop client may embed the existing browser UI and a local backend for macOS and Windows. Default to loopback and an automatic port. Only explicit desktop network settings may enable password-protected IPv4 wildcard listening. Preserve the host's Computer Control permissions and stop controls when serving. It may install and check the official Cox npm package, staging owned-backend upgrades for the next launch with matching data backups and rollback. Client-only packages must bootstrap Cox before the first local session. User-controlled desktop-client updates may use official releases, with explicit consent before quitting or replacing the application. The desktop client may connect directly to a user-operated Cox server over HTTPS with password authentication; the remote server serves its own matching Web UI, and remote pages receive no local-backend or client-update privileges. Desktop remote connections remain HTTPS-only.
- `@cox/mobile` (`apps/mobile`) may be a pure-remote Capacitor client with an isolated native WebView for iOS 17+ and Android 8+ Lite. It must use HTTPS by default and may use password-protected LAN/Tailscale HTTP only after explicit user-confirmed opt-in. It must never contain a local backend or client self-updater; its native biometric credential vault is strictly local to the launcher and autofill. Keep the standalone Android `CoCode` client. Do not add cloud accounts, T3 Connect, relay/tunnel infrastructure, server discovery, multi-server aggregation, managed remote environments or standalone desktop-update services; remote pages receive no local-backend, credential-vault, or client-update privileges.
- Bind the server to loopback by default. Nonloopback numeric listen addresses require COX_AUTH_PASSWORD; a password never broadens the bind automatically. Preserve local authentication and WebSocket origin checks.
- Without a password, only local browsers may establish sessions automatically. Never expose local-no-password mode through a proxy; require a password and HTTPS for nonlocal access.
- Cox state belongs in `~/.cox` or a checkout-local `.cox` directory, never `~/.t3`.
- Do not change the original T3 Code checkout or the live T3 installation.

## Code

- Keep orchestration pure; run I/O through services and provider adapters.
- Keep wire contracts in `packages/contracts` and browser state in `packages/client-runtime`.
- Preserve existing formatting and strict TypeScript; avoid `any` and unnecessary abstractions.
- Do not add inline comments unless requested.
- Use `apply_patch` for source changes.
- Never edit live application data, start paid agent turns, or kill processes by name.
- Run focused tests, package typechecks and production builds for changed behavior.
- Do not commit, push, create GitHub repositories or open pull requests unless asked.

## Development

- Node 26 and pnpm are required; see `package.json` for exact versions.
- `pnpm install` installs workspace dependencies.
- `pnpm dev` runs the local API and browser development server.
- `pnpm build` builds the browser and local server.
- Build the protocol bridge with `node scripts/build-protocol-bridge.ts` before running model gateway conversion tests in a fresh checkout.
- When passing JSON from a SQLite scalar subquery into `json_set`, wrap the subquery in `json(...)` to preserve arrays and objects across SQLite versions. See migration 026.
- `pnpm start` serves the built browser from the local server.
- Keep development data isolated and do not seed from another application's database.
- Port upstream T3 changes and follow OMO Native, Oh My Pi, Pi, OpenCode, CLIProxyAPI and DSH (DeepSeek Harness) releases by following `docs/upstream-porting-runbook.md`; `docs/upstreams.json` records each upstream, and pin or copied-data changes must update it.

The MIT license and upstream attribution must remain intact.
