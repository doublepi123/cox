# OpenCode v2 2.6.6 follow-up, 2026-12-22

Follow-up review of the OpenCode v2 line in the isolated lane worktree at base `1080f6e7f7ac5b14f1f416ae1d239975db1756c0`, using the fixed check snapshot in `checks/opencode` (`report.md`, release notes, and the published 2.6.4 and 2.6.6 tarballs). The review head is the fixed target v2.6.6; v1 and the 1.19.6 SDK patch are unchanged from the December 18 review.

| Line | Base   | Head   | Stable releases read                                      |
| ---- | ------ | ------ | --------------------------------------------------------- |
| v1   | 1.19.6 | 1.19.6 | none (npm `opencode-ai` and `@opencode-ai/sdk` unchanged) |
| v2   | 2.6.4  | 2.6.6  | 2.6.5, 2.6.6                                              |

## Decision

**follow.** `@opencode/client`, `@opencode/protocol` and `@opencode/schema` move together from 2.6.4 to 2.6.6, with their three `minimumReleaseAgeExclude` entries in `pnpm-workspace.yaml` and the lockfile. `MINIMUM_OPENCODE_VERSION` stays 1.14.19, the `@opencode-ai/sdk` range stays `^1.3.15`, and the patched SDK stays `1.19.6`. No adapter shims are removed or added: the 2.6.4 to 2.6.6 schema and protocol diff is additive.

## Classified changes

| Class                   | Change                                                                                                                                                                                                                                     | Effect on Cox                                                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol and API        | 2.6.6 adds optional `include=files` and `revision` query parameters to `GET /api/plugin/gui`, optional `files` and `filesError` fields on `Plugin.GuiBundle`, and a new `GuiFile` schema.                                                  | Cox does not call the plugin GUI endpoint. The fields are optional; provider typecheck and replay tests pass without adapter changes.                                                   |
| Protocol and API        | The simulation image surface adds optional capability `ui.recording.finish` (MP4 path and optional duration). `groups/event` is unchanged.                                                                                                 | Not used by Cox. No event framing change; replay tests pass on the 2.6.6 client.                                                                                                        |
| Protocol and API        | `@opencode/client` generated bindings and types add the same optional plugin GUI fields; internal chunks are reorganized and public effect exports are unchanged.                                                                          | No Cox code imports the changed plugin bindings; provider typecheck and tests pass.                                                                                                     |
| Protocol and API        | 2.6.5 core changes (release notes): publish the first streamed model delta immediately, continue after an empty stop response, and make Code Mode `llm()` calls stateless. 2.6.6 is mostly Desktop/Web plugin GUI, Media and sidebar work. | No field Cox reads changed in the published packages. The model-stream and Code Mode behavior is not exercised by Cox without an authenticated provider and paid turns; see Unverified. |
| Launch and installation | The `opencode serve --hostname=... --port=...` launch contract is unchanged through 2.6.6.                                                                                                                                                 | Native checks pass on `opencode-ai` 1.14.19 and 1.19.6 and `@opencode/cli` 2.0.28 and 2.6.6.                                                                                            |
| Licensing and identity  | MIT, unchanged. The package tarball diffs contain only the version and internal dependency bump.                                                                                                                                           | None.                                                                                                                                                                                   |
| No effect               | Desktop, Web, TUI, Rust CLI, site/docs, model catalogs, Media and plugin runtime internals.                                                                                                                                                | Not used by Cox.                                                                                                                                                                        |

The GitHub compare API for `v2.6.4...v2.6.6` returned `status: diverged`, `ahead_by: 501`, `behind_by: 1` (`checks/opencode/compare-2.6.4-2.6.6.json`). As in the December 18 follow-up, the review therefore compared the release notes and the published `@opencode/client`, `@opencode/protocol` and `@opencode/schema` 2.6.4 and 2.6.6 tarballs directly rather than relying on the compare commit list.

## Checks

| Check                                                                                                        | Result                                                        |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `pnpm install --lockfile-only --ignore-scripts`                                                              | exit 0: lockfile updated and passed supply-chain policies     |
| `pnpm install --frozen-lockfile --ignore-scripts`                                                            | exit 0: populated the pnpm store for the new 2.6.6 tarballs   |
| `pnpm install --frozen-lockfile --offline --ignore-scripts`                                                  | exit 0: offline lockfile and store check passes               |
| `pnpm --filter @t3tools/provider-opencode typecheck`                                                         | exit 0                                                        |
| `pnpm --filter @t3tools/provider-opencode test`                                                              | exit 0: 302 passed, 1 skipped (native check without a binary) |
| `pnpm --filter cox exec vp test run src/orchestration-v2/testkit/OpenCodeReplayFixtures.integration.test.ts` | exit 0: 22 passed                                             |
| `pnpm --filter cox exec vp test run src/orchestration-v2/Adapters/OpenCode2AdapterV2.test.ts`                | exit 0: 157 passed                                            |
| `pnpm exec vp test run scripts/lib/upstream-sources.test.ts scripts/lib/upstream-port.test.ts`               | exit 0: 18 passed                                             |
| Native check, `opencode-ai` 1.14.19 (v1 minimum, original path)                                              | exit 0: 1 passed                                              |
| Native check, `opencode-ai` 1.19.6 (latest v1, original path)                                                | exit 0: 1 passed                                              |
| Native check, `@opencode/cli` 2.0.28 (oldest supported v2, two-event SSE path)                               | exit 0: 1 passed                                              |
| Native check, `@opencode/cli` 2.6.6 (head, two-event SSE path)                                               | exit 0: 1 passed                                              |
| `node scripts/upstream-port.ts verify --upstream opencode`                                                   | exit 0: `opencode: 10 pins`, `upstreams OK`                   |
| `pnpm exec vp fmt --check packages/provider-opencode/package.json pnpm-workspace.yaml docs/upstreams.json`   | exit 0: all matched files formatted                           |
| `git diff --check`                                                                                           | exit 0                                                        |

The pnpm store did not contain the 2.6.6 tarballs at first, so the initial offline install failed with `ERR_PNPM_NO_OFFLINE_TARBALL`; the frozen online install above populated the store, and the offline frozen re-run then passed. No source file changed, so `pnpm exec vp lint` on the changed JSON/YAML files reported no lintable files.

For the local native setup, `npm install --ignore-scripts` left the `opencode-ai` 1.19.6 and `@opencode/cli` 2.0.28 and 2.6.6 CLI shims inert; running each installed package's `postinstall.mjs` (exit 0 for each) linked the already-installed optional Linux x64 binary before the native checks ran.

The native check (`packages/provider-opencode/src/server/opencode.native.test.ts`) starts each CLI with an isolated home on Linux x64, probes its version, reads agents, models, a new session, its messages, active sessions, jobs and usage limits, and opens its usage database. It sets its own home, temporary directory and empty inline config, and sends no prompt.

## Unverified

- macOS and Windows native runs.
- Live model turns against 2.6.5/2.6.6 in Cox: immediate first model delta, continuing after an empty stop response, stateless Code Mode `llm()` usage, subagents at depth 2, background compaction, usage rows written by 2.4.0 and later, and permission prompts. These need an authenticated provider and paid turns; no Cox prompt was sent.
- Model streaming delta continuity and actual gzip payload decoding beyond the native two-`session.created`-event SSE check.
- External servers reached over HTTPS.
