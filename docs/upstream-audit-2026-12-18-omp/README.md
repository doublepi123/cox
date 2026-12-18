# Oh My Pi version review, 2026-12-18

This round reviewed `@oh-my-pi/pi-coding-agent` from the minimum pin 18.20.2 through 19.8.1, the npm `latest` and newest `v*` tag at the time: 32 stable releases, 10,355 upstream commits, one new major. It read the coding-agent changelog over that range (the 19.8.1 file plus its archive at 90c6a7ac2531 and the 19.4.0 copy for 18.20.3–19.3.0) and diffed the tags in a scratch clone for the areas section 11.2 lists: RPC wire commands, frames and state (`src/modes/rpc/`), the extension API (`src/extensibility/extensions/types.ts`), CLI flags (`src/cli/`), the `ask` tool and tool commands, and the provider catalog's API-key variables. Cox base: `a3ee9cbc661`. Decision: **follow**.

## Changes that affect Cox

| Release | Class         | Change                                                                                                                                                                 | Cox                                                                                                                                                                                                                                                                                                                             |
| ------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 19.1.0  | Protocol      | The `ask` tool sends one `extension_ui_request` with `method: "form"` and an HTML `<form>`, and expects `data` keyed by control name. Field-by-field prompts are gone. | Fixed. `form.ts` parses the form into one question per named control (radio and checkbox groups, selects, text fields, `<booldeck>` cards) with the surrounding text, lists, tables and code as the question body; `OmpPromptFrames` sends it to the Pi adapter as a `question` request and turns the answers back into `data`. |
| 19.1.0  | Protocol      | `xd://` tool devices became tool commands: discoverable tools run inside `bash` as `<tool> --help` and `<tool> <args>`, or as ordinary tools when `bash` is off.       | Fixed. The bridge instructions describe both mechanisms and tell the model to follow the one its system prompt lists.                                                                                                                                                                                                           |
| 19.2.0  | Launch        | `--no-tools` refuses `--extension`, `-e`, `--hook` and `--trusted-extension`.                                                                                          | Fixed. Launches with extensions disabled (forks, copies, text generation) also drop `--hook` and `--trusted-extension`.                                                                                                                                                                                                         |
| 19.3.0  | Upstream data | Moonshot reads only `MOONSHOT_API_KEY`; `KIMI_API_KEY` is mainland Kimi Code; new `kimi-code-global` reads `KIMI_CODE_GLOBAL_API_KEY`.                                 | Fixed in `configuration.ts`. 18.20.2 already accepted `MOONSHOT_API_KEY` for Moonshot.                                                                                                                                                                                                                                          |
| 19.x    | Test fixture  | omp probes a custom `baseUrl` with `GET /v1/models` and local-server endpoints before chat requests.                                                                   | The native fixtures answered every request as a chat completion and failed with unhandled JSON errors; they now answer `GET /v1/models` and 404 other `GET`s.                                                                                                                                                                   |

## Checked without a Cox change

- **RPC commands and events.** No command Cox sends was removed or renamed. `switch_session` still accepts `sessionPath` (the changelog says it "takes `sessionId`"; the wire schema accepts exactly one of the two), `open_session` still accepts `sessionDir`, and `set_model`, `set_thinking_level` and `new_session` only gained optional parameters. Tool approvals are still `select` prompts with `Approve`/`Approve Once`, `Deny` and `Approve … for this session`, and now also carry `approval: true` and `toolCallId`.
- **CLI.** Every flag Cox passes still exists (`--mode rpc-ui`, `--session`, `--no-session`, `--approval-mode always-ask|write|yolo`, `--extension`, `--no-extensions`, `--no-tools`, `--offline`). `omp --help` gained `--agent-name`, `--from-agy`, `--only-mcp`, `--output-schema`, `--output-schema-mode`, `--prepaint`, `--preset`, `--session-id` and `--skill` and lost none; `--wait-async` remains.
- **Extension API.** `registerTool` keeps `approval`, `loadMode`, `mcpServerName` and `mcpToolName`; `getActiveTools`, `setActiveTools`, `getAllTools`, `getCommands`, `sourceInfo` and the `session_start`, `session_tree`, `context` and `before_agent_start` events are unchanged. 19.4.10 scopes extension widgets to a conversation; Cox's bridge registers none.
- **Subagents.** 19.4.0 sets `task.maxRecursionDepth` to 1, so native subagents no longer start their own by default. Cox projects whatever the roster reports and needs no change.
- **Config import.** 19.3.0 stops reading other agents' user config and offers a one-time migration, only on the first interactive launch. RPC sessions never show it, and Cox gives each instance its own agent directory.
- **Background jobs.** 19.4.10 removed the `bash` tool's `async` argument and the `bash.autoBackground.*` settings. Cox reads neither.
- **CPU baseline.** From 19.4.1 the Linux and Windows x64 builds ship one x86-64-v2 native addon instead of a baseline and a modern one (upstream commit `25a1c0e12e`). x64 CPUs without SSE4.2 and POPCNT cannot run current omp. Cox keeps installing `latest`; this is an upstream hardware floor.
- **Extension renderers.** 19.2.0 removed `describeCall`/`describeResult` and moved renderers to pi-tui nodes. Cox's bridge registers no renderers.
- **Prompt results.** 19.4.8 gives each aborted or dequeued prompt its own `prompt_result` and sends `session_settled` after a settle; `runtime.ts` already routes both.
- **Session files.** 19.1.0 records approval requests in session files. `session.ts` follows only message ancestry when it picks a fork boundary.
- **Standalone musl assets** keep their names (`omp-linux-musl-x64`, `omp-linux-musl-arm64`, `SHA256SUMS.txt`) in v19.8.1.
- **Bun.** 19.8.1 still declares `bun >=1.4.4`; `OMP_BUN_VERSION` stays 1.4.4.
- **License.** MIT, unchanged.

## Pins

| Pin                       | Before           | After           |
| ------------------------- | ---------------- | --------------- |
| `OMP_MINIMUM_VERSION`     | 18.20.2          | 18.20.2         |
| `OMP_INSTALL_SPEC`        | latest           | latest          |
| `OMP_BUN_VERSION`, CI Bun | 1.4.4            | 1.4.4           |
| `native-omp` matrix       | 18.20.2, 18.22.0 | 18.20.2, 19.8.1 |

The minimum stays because every fix keeps the 18.x path working: forms only arrive from 19.1.0, the instructions cover `xd://`, and `MOONSHOT_API_KEY` works on both lines.

## Checks

Native runs used `npm install --prefix <scratch>/p-<version> @oh-my-pi/pi-coding-agent@<version> @oven/bun-linux-x64@1.4.4` on Linux x64 with an offline fixture model; no authenticated or paid turn ran.

| Check                                                                                                                                | Result                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native suites on 19.8.1 before any change                                                                                            | exit 1: four unhandled `SyntaxError: Unexpected end of JSON input` from the fixture's `GET /v1/models`                                                                                          |
| Native suites on 19.8.1 with fixed fixtures, before the form fix                                                                     | 128 tests pass                                                                                                                                                                                  |
| `runtime.native.test.ts` ask step on 19.8.1 without the form fix                                                                     | exit 1: `TimeoutError` after 30 s waiting for the question                                                                                                                                      |
| `runtime.native.test.ts` with the form fix, 19.8.1                                                                                   | exit 0, 128 tests                                                                                                                                                                               |
| `runtime.native.test.ts` and `compaction.native.test.ts`, 18.20.2                                                                    | exit 0, 128 tests (the ask step is skipped below 19.1.0)                                                                                                                                        |
| `extension.native.test.ts`, 19.8.1 and 18.20.2                                                                                       | exit 0 on both: 19.8.1 reaches the optional tool as a bash command, 18.20.2 through `xd://`                                                                                                     |
| Tool-command probe, 19.8.1                                                                                                           | `mcp__cox__optional_echo --help` prints its usage and `--text probe-ok` returns `ECHO:probe-ok`; `read`/`write` at `xd://` fail ("No MCP server has resource", "Unknown URI-like write target") |
| Tool-command probe, 18.20.2                                                                                                          | `xd://` read returns the schema and write returns `ECHO:probe-ok`; the bash command is `command not found`                                                                                      |
| `configuration.test.ts` Moonshot and Kimi Code (Global) cases                                                                        | red 2 failures, then green                                                                                                                                                                      |
| `extension.test.ts` hook stripping case                                                                                              | red 1 failure, then green                                                                                                                                                                       |
| `form.test.ts` framing case without the framing change                                                                               | red 1 failure, then green                                                                                                                                                                       |
| `form.test.ts` review cases (disabled options, controls in `<pre>`/`<svg>`, entities, untrimmed names) against the first form commit | red 4 failures, then green                                                                                                                                                                      |
| Cox answers fed to omp 19.8.1's own `requestRpcFormDialog` validator, seven forms                                                    | first form commit: 2 rejected ("must carry an array of strings", "unknown field"); final: all 7 accepted                                                                                        |

## Not verified

- macOS, Windows, Linux arm64 and the musl standalone binary were not run.
- Authenticated provider turns, OAuth logins and real model behavior with the new instructions were not run.
- The form mapping was checked with the documented `ask` examples and the native fixture, not with forms a real model wrote.

## Open item

`omp-ask-form-fidelity`: the Pi adapter drops `initialAnswer` for question requests and lets every question take typed text. So an empty text field submits its default instead of showing it prefilled, pictures show as alt text, per-option notes are not offered, and `form.ts` drops typed text on a select or card because omp would reject it. Closing it needs the Pi adapter, which OMO shares, to carry `initialAnswer` and a per-question `allowCustomAnswer` for question requests; this round left that adapter alone.
