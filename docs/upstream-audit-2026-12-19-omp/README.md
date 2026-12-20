# Oh My Pi version review, 2026-12-19

This round reviewed `@oh-my-pi/pi-coding-agent` from the previous reviewed version 19.8.2 (`e3b95344b3f24c7bbe42c9e482b05419cd337a00`) through 19.8.4 (`8894f6f8e14a056e48b35d0c8d3dd7067f8b2cb2`), the npm `latest` and newest `v*` tag: 2 stable releases (19.8.3 and 19.8.4) and 531 upstream commits across 579 changed files. It read the v19.8.3 and v19.8.4 release notes and changelog, diffed `v19.8.2..v19.8.4` in a scratch clone for RPC wire commands and frames, frames and state, the extension API, CLI flags, slash commands, compaction, subagents, todos, usage and session files, and checked npm package metadata. Cox base: `c995360a939f9c3565e17c9a4860aee388ae127f`. Decision: **follow**.

## Changes that affect Cox

| Release | Class         | Change                                                                                                                                                           | Cox                                                                                                                                                                                                                                                                                                                                               |
| ------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 19.8.3  | Upstream data | Added the native `subq` provider (Savant chat and Snap judges), authenticated with `SUBQ_API_KEY` or `/login subq`. Factory Droid (`factory-droid`) was removed. | Fixed in `configuration.ts`: `API_KEY_VARIABLES` maps `subq` to `SUBQ_API_KEY`, so a Cox-managed API key is scoped into the omp environment for the new provider. `factory-droid` was not in Cox's map. `configuration.test.ts` covers `subq` and keeps the other providers unchanged. No upstream module or provider implementation is embedded. |
| 19.8.4  | Launch        | Removed omp Wrapped: the `/wrapped` slash command, `omp wrapped` CLI subcommand and the yearly startup offer.                                                    | No Cox change: Cox discovers slash commands from omp and passes no `wrapped` flag or subcommand.                                                                                                                                                                                                                                                  |

## Checked without a Cox change

- **RPC handoff.** `RpcClient.handoff` now takes an options object (`{ customInstructions?, local? }`) and local handoff returns `savedPath`. The RPC handoff command itself remains accepted by omp; Cox does not send the `handoff` command, and unknown response fields are ignored.
- **RPC `get_state`.** Added `planModeEnabled`, `fastModeSupported`, `extendedContextEnabled`, `computerActive`, `dictationAvailable`, `advisorEnabled` and `advisors`; only `fastModeSupported` is optional. All are additive; `runtime.ts` forwards the state object and reads the existing required fields, so older and newer omp versions keep working. Select approval prompts gained an optional `planFilePath`; Cox still normalizes select prompts as user-input questions.
- **RPC plan mode.** `/plan on`, `/plan off` and `/plan <task>` are now available over RPC with an approval select naming the plan file. Cox discovers commands dynamically and handles select prompts through its existing question flow.
- **RPC `btw`.** `btw` now follows the configured `btw.inject` when `inject` is omitted. Cox does not call `btw`.
- **Other RPC and CLI compatibility.** No command Cox sends was removed or renamed, and no CLI flag Cox passes was removed. `omp` still maps to `dist/cli.js`; the npm package gains `dist/tool-views.js` and keeps Bun `>=1.4.4`.
- **Slash commands and todos.** `/todo done` and `/todo drop` with no argument now update every task, and the todo tool accepts a JSON-encoded operation in `op`. `get_state.todoPhases` is unchanged.
- **Compaction.** Compaction cuts and token counts now skip context-excluded messages, and oversized Antigravity CLI replays are classified as context overflow. The compaction frame names and shapes Cox reads are unchanged; compaction recovery and the native compaction fixture pass on 18.20.2 and 19.8.4.
- **Session handling and resume.** A session can be switched or resumed through another path to the same directory without changing the working directory; fallback-only thinking entries restore defaults. Fork ancestry and session switching tests pass on both versions.
- **Subagents, usage, extension API.** Subagent wire changes are an internal import path only; usage statistics keep their session file format; the extension API types are unchanged apart from a shared-events documentation comment.
- **License.** MIT, unchanged; Cox keeps attribution and embeds no OMP code.

## Pins and record

| Pin / record field          | Before           | After            |
| --------------------------- | ---------------- | ---------------- |
| `reviewedThrough`           | 19.8.2           | 19.8.4           |
| `latestSeen` npm / tags     | 19.8.2 / v19.8.2 | 19.8.4 / v19.8.4 |
| `lastChecked`               | 2026-12-18       | 2026-12-19       |
| `native-omp` tested version | 19.8.2           | 19.8.4           |
| `OMP_MINIMUM_VERSION`       | 18.20.2          | 18.20.2          |
| `OMP_INSTALL_SPEC`          | latest           | latest           |
| `OMP_BUN_VERSION`, CI Bun   | 1.4.4            | 1.4.4            |

The minimum stays 18.20.2 because the `subq` mapping only affects managed API-key scoping and every other Cox path remains compatible with the older RPC and CLI behavior.

## Checks

Native runs used isolated prefixes under the scratch directory with the official `@oh-my-pi/pi-coding-agent@<version>` and `@oven/bun-linux-x64@1.4.4` packages and loopback fixture models; no authenticated or paid turn ran. Logs are under `evidence/omp/` in the scratch root.

| Check                                                                | Result                                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `configuration.test.ts` with `subq` case before the mapping          | exit 1: 1 failed, 30 passed (`SUBQ_API_KEY` stayed `old`)                     |
| `configuration.test.ts` with `subq: "SUBQ_API_KEY"`                  | exit 0: 31 passed                                                             |
| `pnpm --filter @t3tools/provider-omp test`                           | exit 0: 13 files passed / 5 skipped; 133 tests passed / 5 skipped (138 total) |
| `pnpm --filter @t3tools/provider-omp typecheck`                      | exit 0                                                                        |
| `pnpm exec vp fmt --check` on the two changed source files           | exit 0                                                                        |
| `pnpm exec vp lint` on the two changed source files                  | exit 0                                                                        |
| Native CI command on 18.20.2 with launcher, Bun and expected version | exit 0, 18 files; 136 passed, 2 skipped (138 total), `omp/18.20.2`            |
| Native CI command on 19.8.4 with launcher, Bun and expected version  | exit 0, 18 files; 138 passed, `omp/19.8.4`                                    |
| `node scripts/upstream-port.ts verify --upstream omp`                | exit 0: `omp: 6 pins`, `upstreams OK`                                         |
| `node scripts/upstream-port.ts verify`                               | exit 0: `upstreams OK`                                                        |
| `pnpm build`                                                         | exit 0: build complete                                                        |

The native runs include runtime, compaction, extension, grouped and quoted suites, covering session resume, fork/persistence, compaction, grouped MCP command instructions and defusing behavior on the minimum and new versions.

## Not verified and residual risk

- macOS, Windows, Linux arm64 and the musl standalone binary were not run.
- Authenticated provider turns, OAuth logins, `/login subq` and real model behavior with SubQ were not run; the `subq` change was checked through configuration unit tests only.
- A real managed API-key turn against the SubQ provider was not attempted because it needs a paid credential.

## Open items

- `omp-ask-form-fidelity` remains open unchanged from the previous round.
- `omp-native-platforms` records that the native-omp matrix and this round's native suites ran on Linux x64 only; macOS, Windows, Linux arm64, the musl standalone binary and authenticated model turns were not run.
