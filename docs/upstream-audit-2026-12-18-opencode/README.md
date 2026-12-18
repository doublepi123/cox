# OpenCode version round, 2026-12-18

First review of `anomalyco/opencode` for Cox, covering both CLI generations from the versions Cox pinned to the latest releases on 2026-12-18. The round ran in the worktree `~/.cache/cox-work/sync-opencode` on branch `cox/sync-opencode-20261218`, started from `a3ee9cbc661`. Upstream sources, CLIs and logs stayed in scratch directories outside the repository.

| Line | Base                                   | Head   | Stable releases read                             |
| ---- | -------------------------------------- | ------ | ------------------------------------------------ |
| v1   | 1.14.19 (minimum)                      | 1.19.6 | 110 GitHub releases, 64 of them routine          |
| v2   | 2.0.28 (client, protocol, schema pins) | 2.6.3  | 23 GitHub releases; 2.0.29–2.1.4 have no release |

Release notes for 2.0.29–2.1.4 do not exist, so the v2 review compared the published `@opencode/client`, `@opencode/protocol` and `@opencode/schema` 2.0.28 and 2.6.3 packages and the upstream sources at `v2.0.28` and `v2.6.3` for every endpoint, event and stored table Cox uses.

## Decision

**follow.** Cox now builds against `@opencode/client`, `@opencode/protocol` and `@opencode/schema` 2.6.3 and the patched `@opencode-ai/sdk` 1.19.6. `MINIMUM_OPENCODE_VERSION` stays 1.14.19: Cox does not depend on a newer v1 feature, and raising it would turn away users on older v1 releases.

## Classified changes

| Class                   | Change                                                                                                                                                                                                                          | Effect on Cox                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol and API        | Compaction messages and events no longer carry `recent` or `providerContext` (by 2.6.3).                                                                                                                                        | The 2.0.28 schema required `recent`, so Cox rewrote message responses to add it. The 2.6.3 schema drops it; the shim is removed and responses with or without `recent` decode.                             |
| Protocol and API        | `providerState`/`state` renamed to an optional `native` on steps, tools, text and reasoning; optional fields added to models, agents, sessions, server info; new event types; `credential.updated` gains required data (2.2.7). | None. No field Cox reads was renamed or became required; extra and missing optional keys decode. Old servers' `credential.updated` frames fail to decode and are skipped, and Cox does not use that event. |
| Protocol and API        | The generated client reports a non-2xx reply as a status error instead of a body decode error, which settles a failed prompt sooner.                                                                                            | A replay test that sent `session.execution.started` right after a 502 depended on the old timing; it now gates the event until the failure is handled, which is the scenario it names.                     |
| Protocol and API        | `/api/experimental/job` (2.2.6), `/api/experimental/usage/limits` (2.2.0), download headers on `/api/fs/read` (2.2.6), cross-site checks on `/api/*` (2.2.6), cookie and pairing changes (2.6.0).                               | None. Cox gates jobs on 2.2.6, falls back for usage limits, ignores response headers and sends no `Origin` or `Sec-Fetch-*` headers; Basic `opencode:<password>` is unchanged.                             |
| Launch and installation | 2.6.0's `postinstall.mjs` rejects Linux x64 CPUs without SSE4.2 and POPCNT and Intel Macs without AVX.                                                                                                                          | Cox's managed install showed "check your connection". It now shows OpenCode's own CPU message.                                                                                                             |
| Launch and installation | 2.6.0 SQLite migrations are forward-only.                                                                                                                                                                                       | Unchanged rule: Cox updates stay within the installed generation (`openCodeUpdateFor`).                                                                                                                    |
| Stored formats          | 2.4.0 stores assistant parts in `session_part`; `session_message.data` keeps `tokens`, `cost`, `model`, `time`. `session_v2` fork columns and `credential` columns unchanged.                                                   | None. The usage reader reads only those fields; the native check reads the 2.2.6, 2.4.6 and 2.6.3 databases without error.                                                                                 |
| Protocol and API        | Subagents always run in the background (2.3.0) and nest to depth 2 by default (2.6.0); plugins load in the background, so agent and model lists can start empty (2.2.7, 2.4.0).                                                 | The adapter already handles background children and parent chains and retries empty agent and model lists. No replay covers a grandchild; open item `opencode-v2-nested-subagents`.                        |
| Protocol and API        | v1: the SDK 1.19.6 dist is identical to 1.19.5; only `package.json` changed.                                                                                                                                                    | The Cox patch applies unchanged and is renamed to `@opencode-ai__sdk@1.19.6.patch`.                                                                                                                        |
| Protocol and API        | v1 bug ranges from the notes: `/event` closes after `server.connected` in 1.14.34–1.14.49; permission ordering, reply routing and fork-order fixes through 1.18.15; 1.19.0–1.19.1 `upgrade` may cross to 2.x.                   | Upstream bugs in older releases. Cox keeps the minimum; open item `opencode-v1-event-stream-1.14.34`.                                                                                                      |
| Licensing and identity  | MIT, unchanged.                                                                                                                                                                                                                 | None.                                                                                                                                                                                                      |
| No effect               | TUI, Desktop (now Rust on Rune), web app, plugins and OpenTUI, `@opencode/ai`, managed policy, schedules, artifacts, image and decision generation, provider catalogs, Code Mode, process daemon, ACP, docs.                    | Not used by Cox.                                                                                                                                                                                           |

`@opencode/cli` 2.0.0–2.0.5 have no `/api/info`, so Cox cannot verify those servers with either client version; open item `opencode-v2-before-2.0.6`. Full-access rules (`*` allow) no longer cover OpenCode's explicit `artifact_publish` action, which matters only with `experimental.artifacts` enabled.

## Checks

| Check                                                                              | Result                                                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `pnpm --filter @t3tools/provider-opencode typecheck` after the bump, before fixes  | exit 2: `recent` no longer exists on `CompactionCompleted`    |
| `pnpm --filter @t3tools/provider-opencode test` after the bump, before fixes       | exit 1: 2 failed, 292 passed                                  |
| OpenCode server tests in `apps/server` after the bump, before fixes                | exit 1: 1 failed (timeout), 191 passed                        |
| New install test for an unsupported CPU, before the fix                            | exit 1: generic network message                               |
| `pnpm --filter @t3tools/provider-opencode test`                                    | exit 0: 295 passed, 1 skipped (native check without a binary) |
| OpenCode adapter, orchestrator, replay and pending-snapshot tests in `apps/server` | exit 0: 192 passed                                            |
| `apps/server` provider registry, OpenCode event and text-generation tests          | exit 0: 232 passed                                            |
| Native check, `@opencode/cli` 2.6.3, 2.4.6, 2.2.6, 2.0.28                          | exit 0 each                                                   |
| Native check, `opencode-ai` 1.19.6 and 1.14.19                                     | exit 0 each                                                   |
| Native check, `@opencode/cli` 2.0.0, with the old and new client                   | exit 1 both: `/api/info` returns 404                          |
| `pnpm typecheck`, `pnpm lint`                                                      | exit 0                                                        |
| `node scripts/upstream-port.ts verify`                                             | exit 0                                                        |

The native check (`packages/provider-opencode/src/server/opencode.native.test.ts`) starts each CLI with an isolated home on Linux x64, probes its version, reads agents, models, a new session, its messages, active sessions, jobs and usage limits, and reads its usage database. It sends no prompt.

## Unverified

- macOS and Windows, and the CPU rejection itself (the host supports SSE4.2, POPCNT and AVX).
- Model turns against a live server: subagents at depth 2, background compaction, usage rows written by 2.4.0 and later, permission prompts. These need an authenticated provider and paid turns.
- External servers reached over HTTPS.
