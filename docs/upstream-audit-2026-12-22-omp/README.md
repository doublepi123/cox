# Oh My Pi version review and native adaptation, 2026-12-22

This round reviewed `@oh-my-pi/pi-coding-agent` from the previous reviewed version 19.8.6 (`d2bc257862d32a378efb5d776714949235aa3153`) through 19.8.9 (`c6884ae630a67e6ab7d59ebdab70db0f51e171da`), the npm `latest` and newest `v*` tag: 3 stable releases (19.8.7, 19.8.8 and 19.8.9), 447 upstream commits and 800 changed files. Decision: **follow**. The minimum stays 18.20.2 and Bun stays 1.4.4; the native CI tested version moves to 19.8.9 after the native suites passed.

## Classified changes

| Area                 | Change                                                                                                                                                                                                                                                                                                  | Cox                                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Upstream data        | 19.8.9 `@oh-my-pi/pi-catalog` `rules.json` `roleDefaults` / `behavior.kdl` role-defaults adds slow `anthropic/claude-opus-5-6`, `claude-opus-5-6`, `claude-opus-5.6`, `opus-5-6`, `opus-5.6` and image `stencil/xai/grok-imagine-image-2.0`; `ROLE_PRIORITY_ALIAS` and provider priority are unchanged. | Refreshed `packages/shared/src/ompRoles.ts`, `ompRoles.test.ts` and `ompAutoRoles.test.ts`; updated the `omp-role-chains` record and fingerprint `712cc0d7cb253135ae321b1a032ab09a73f074270676f966a76e415379901c62`.                                                                                                                                               |
| Providers            | 19.8.7 adds Sarvam (`SARVAM_API_KEY`); 19.8.9 adds Neuralwatt (`NEURALWATT_API_KEY`, `NW_API_KEY`).                                                                                                                                                                                                     | Added `sarvam` → `SARVAM_API_KEY` and `neuralwatt` → `NEURALWATT_API_KEY` to `API_KEY_VARIABLES` in `packages/provider-omp/src/server/configuration.ts` with configuration tests.                                                                                                                                                                                  |
| Protocol             | 19.8.7 adds `todo_updated` (`phases`) for todo changes made outside the native `todo` tool result, including subagents, eval, `/todo` and `set_todos`.                                                                                                                                                  | `runtime.ts` consumes `todo_updated` when OMP is 19.8.7+ (`supportsOmpTodoUpdated`, `OMP_TODO_UPDATED_MINIMUM_VERSION = "19.8.7"`), refreshes the todo snapshot through `get_state`, and keeps the pre-19.8.7 `tool_execution_end`, `session_settled` and `set_todos` fallback paths. Added runtime and compatibility tests.                                       |
| Protocol (deferred)  | 19.8.7 adds `/loop` prompt/compact modes, `get_state.loop`/`LoopState` and `loop_updated`. 19.8.7 adds RPC `/goal` and `/guided-goal` with set/show/pause/resume/drop/budget.                                                                                                                           | No loop or goal UI/controls yet; recorded as open items `omp-rpc-loop` and `omp-rpc-goal`. No new RPC command names were added.                                                                                                                                                                                                                                    |
| Protocol (no change) | `wire/commands.ts` is identical between 19.8.6 and 19.8.9 (78 command names); the 2026-12-21 RPC inventory remains current. `dictation_levels` microphone frames are ignored. 19.8.8 omits `off` from thinking levels for models that cannot disable thinking.                                          | Cox does not use dictation or microphone capture. `status.ts` already derives `thinkingLevelMap` from `liveThinkingLevels` and marks unsupported levels null. `set_host_tools` rejecting `mcp__` names does not affect Cox, which registers `mcp__cox__` tools through the extension `registerTool`. Ask form/response schema is unchanged.                        |
| Settings             | 19.8.7 adds `task.capEffortAtParent` (default true), `modelRoleStorage: session`, `tools.agentCursorStyle`, `models.yml` `encryptedReasoningTrace` and `model-instructions/*.md`. 19.8.9 adds `thinkingTitles` (default false) and `live.model`.                                                        | `task.capEffortAtParent` and `thinkingTitles` are deferred as open items. `modelRoleStorage: session`, `tools.agentCursorStyle`, `encryptedReasoningTrace`, `model-instructions` and `live.model` are not applicable: Cox manages roles and presets through its per-instance config overlay and does not expose OMP cursor, voice or `models.yml` compat controls. |
| CLI and launch       | `cli/args.ts` and `cli/flag-tables.ts` are identical; help and completions now list existing flags (`--session`, `--fork`, `--plugin-dir`, `--trusted-extension`, `--provider-session-id`, `--prompt-cache-key`). npm 19.8.9 declares `bun >=1.4.4`.                                                    | No launch change; Cox already passes `--session` and validates these arguments. `OMP_BUN_VERSION` and CI Bun stay 1.4.4.                                                                                                                                                                                                                                           |
| License              | MIT, unchanged.                                                                                                                                                                                                                                                                                         | No upstream module is embedded or copied. Only the traced role data is updated and provider/RPC behavior is implemented in Cox; MIT attribution remains intact.                                                                                                                                                                                                    |

## Pins

| Pin                         | Before           | After            |
| --------------------------- | ---------------- | ---------------- |
| `reviewedThrough`           | 19.8.6           | 19.8.9           |
| `latestSeen` npm / tags     | 19.8.6 / v19.8.6 | 19.8.9 / v19.8.9 |
| `native-omp` tested version | 19.8.6           | 19.8.9           |
| `OMP_MINIMUM_VERSION`       | 18.20.2          | 18.20.2          |
| `OMP_INSTALL_SPEC`          | latest           | latest           |
| `OMP_BUN_VERSION`, CI Bun   | 1.4.4            | 1.4.4            |

The minimum stays 18.20.2 because the new `todo_updated` handler is gated to 19.8.7+ and older versions keep the existing snapshot paths. The `sarvam` and `neuralwatt` mappings are additive environment-variable entries.

## Checks

Native runs used Linux x64 with `@oh-my-pi/pi-coding-agent@18.20.2` and `19.8.9` plus `@oven/bun-linux-x64@1.4.4` from isolated `/tmp/opencode` prefixes and loopback fixture models; no authenticated or paid turn ran. The first npm install of 19.8.9 reported a failed optional reify for `@oh-my-pi/pi-natives-linux-x64`; the package tarball was downloaded directly from the npm registry, its SHA-512 matched the npm integrity value, and `omp --version` then reported `omp/19.8.9` before the native suite ran.

| Check                                                                                                                        | Result                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `pnpm --filter @t3tools/shared exec vp test run --config ../../vite.config.ts src/ompRoles.test.ts src/ompAutoRoles.test.ts` | exit 0, 2 files, 25 tests passed                                              |
| `pnpm --filter @t3tools/provider-omp test`                                                                                   | exit 0, 19 files passed / 7 skipped; 215 tests passed / 8 skipped (223 total) |
| `pnpm --filter @t3tools/provider-omp typecheck`                                                                              | exit 0                                                                        |
| `pnpm --filter @t3tools/shared typecheck`                                                                                    | exit 0                                                                        |
| Native CI command with launcher, Bun and `COX_OMP_NATIVE_EXPECTED_VERSION=18.20.2`                                           | exit 0, 7 files; 5 passed, 3 skipped (tests requiring newer OMP versions)     |
| Native CI command with launcher, Bun and `COX_OMP_NATIVE_EXPECTED_VERSION=19.8.9`                                            | exit 0, 7 files; 8 passed                                                     |
| `node scripts/upstream-port.ts verify`                                                                                       | exit 0: `OK through db9d1e7942061b3f13986d665dc18bec6eecdb73`, `upstreams OK` |
| `pnpm build`                                                                                                                 | exit 0                                                                        |

The RPC command inventory in `docs/upstream-audit-2026-12-21-omp/README.md` was compared with `src/modes/rpc/wire/commands.ts` at 19.8.9: no new command names were added, and the new `/loop`, `/goal` and `/guided-goal` flows stay behind deferred open items. Session-scoped versus global-scope behavior was checked before choosing not to expose controls: `task.capEffortAtParent` is a global config key, while `/loop` and goal state live in the session.

### Retrospective baseline replays

Implementation landed before these baseline replays were captured; the logs are retrospective replays, not pre-change TDD runs. Each replay temporarily restored the named baseline file from `HEAD` while keeping the new tests, ran the focused command, recorded exit status `1`, and restored the patched file byte-for-byte before the green runs.

| Replay               | Baseline file                                       | Command                                                                                                                      | Result                                                               |
| -------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Role matcher         | `packages/shared/src/ompRoles.ts`                   | `pnpm --filter @t3tools/shared exec vp test run --config ../../vite.config.ts src/ompRoles.test.ts src/ompAutoRoles.test.ts` | exit 1: 3 tests failed (role pin plus both new matcher expectations) |
| Provider key mapping | `packages/provider-omp/src/server/configuration.ts` | `pnpm --filter @t3tools/provider-omp exec vp test run --config ../../vite.config.ts src/server/configuration.test.ts`        | exit 1: 2 tests failed (sarvam and neuralwatt mappings)              |
| Todo event           | `packages/provider-omp/src/server/runtime.ts`       | `pnpm --filter @t3tools/provider-omp exec vp test run --config ../../vite.config.ts src/server/runtime.test.ts`              | exit 1: 1 test failed (timed out waiting for todo snapshot refresh)  |

The red and matching green logs and exit-status files are under `evidence/omp/repair-1/` in the round scratch directory.

## Not verified and residual risk

- macOS, Windows, Linux arm64 and the musl standalone binaries were not run; only Linux x64 native fixtures ran locally.
- Hosted CI matrix results are not available in this round; `omp-native-platforms` remains open.
- Authenticated model turns, OAuth logins and real provider requests for Sarvam and Neuralwatt were not run; those mappings are covered by configuration unit tests only.
- Live `/loop`, `/goal` and `/guided-goal` behavior was reviewed from the wire definition and changelog, not exercised natively, because Cox does not expose those controls yet.
- The form/response schema remains field-data only; per-card notes and inline answer images stay open in `omp-ask-form-notes-images`.

## Open items

- `omp-ask-form-notes-images` remains open; 19.8.9 does not change the form response schema.
- `omp-native-platforms` remains open; confirm hosted runners for the expanded matrix.
- `omp-rpc-loop`: no loop status/control UI.
- `omp-rpc-goal`: no goal editor or budget controls.
- `omp-setting-thinking-titles`: version-gated `thinkingTitles` setting not added.
- `omp-setting-task-cap-effort-at-parent`: expose a disable switch only if needed; Cox inherits the default cap.
