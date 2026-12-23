# Cox upstream audit, 2026-12-22

This round reviewed the T3 range `db9d1e7942061b3f13986d665dc18bec6eecdb73..31c4531333dbb4b1e9c682cace5c9a42e19900cb` (fixed target) against Cox `1080f6e7f7ac5b14f1f416ae1d239975db1756c0`. Work was done in the isolated lane worktree `/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/lanes/t3`; the original checkout, integration worktree, other lanes, branches and stashes were not touched. Git lists 1,131 commits and no merges. Each has one decision in [commits.tsv](commits.tsv), oldest first, plus the seven carried open rows (1,138 rows total). In line with the round instruction, no Cox commits were created: all code and documentation changes are uncommitted for integration. `cox_changes` is `-` in every row, and [cox-commits.tsv](cox-commits.tsv) has only the header; Cox commit SHAs are filled after merge.

| Decision     | Range rows | All rows |
| ------------ | ---------: | -------: |
| `ported`     |        308 |      308 |
| `adapted`    |        534 |      534 |
| `equivalent` |         13 |       13 |
| `excluded`   |        273 |      273 |
| `deferred`   |          3 |       10 |

## Open items

The seven carried open items were rechecked on the consolidated tree. All seven remain deferred for concrete blockers:

- `bb93db04cc06` (`#56301`, slow delegate launches): Cox still lacks the `DelegateLaunches` admission service, outbox `delegateFilter` claims/`setResendWaiting`, provider launch slots and limit/retry signals.
- `b8c023b5be73` (`#57906`, review pasted API keys inline) and its dependents `fca4aa1763cf` (`#58912`, switching projects keeps a pasted-key draft) and `802ac612a001` (`#59065`, skip composer renders): the cross-layer pasted-key review/securing model, `pendingKeys` and `hasPendingKeys` state remain absent.
- `327c0df39db8` (`#59329`, RTL names in the file tree): upstream still requires the unapproved `@pierre/trees` 1.0.0 dependency patch, `pnpm-workspace.yaml` override/`patchedDependencies` and lockfile change. No patch was added in this round.
- `df6bd40c36c5` (`#59955`, open finished threads from a saved copy): upstream `EnvironmentThreads`/`idleThreadPages`/`threadStream` client-state services and the `saveLatestPage` command remain absent.
- `e314f7304287` (`#59839`, restore agent feedback in Maintenance): upstream `FeedbackList`/`FeedbackReport`/`FeedbackService` paths and Maintenance restore surfaces remain absent; Cox only has `LocalFeedback`.

Three new range rows are deferred:

- `3385430eb317` (`#59475`, queries no longer refetch when a resume probe confirms the socket) depends on the deferred `#59955` `confirmedResumes`/`steadyShells` client-state architecture, so no refetch trigger exists in Cox.
- `431cfeb14f08` (`#60929`, add a secret to a message from the composer) depends on the deferred `#57906` pasted-secret composer model (`secrets.storePasted`, `SecretRequests.savePasted`, `pendingKeys`, `PastedSecretChips` and `pastedSecretFiles`); upstream mobile/mobile-nitro paths are excluded.
- `b379b6944339` (`#59040`, start Claude MCP commands on first use) requires upstream `ClaudeStdio`/`StdioMcp`/`McpGateway` integration and `ServerProvider.subProviders`/`modelsRetained` paths that do not exist in Cox's `ClaudeAdapterV2` design; adding settings/UI alone would be nonfunctional.

## What was implemented

- **Migrations and storage.** Consolidated the overlapping migration lanes into contiguous Cox migrations 149–156 on top of released `148_OmpHtmlRender`: `149_LiveWindowReadIndexes` (server), `150_TaskFolderBaseBranch`, `151_DeletedThreadWorktreeIndex`, `152_DeletedThreadIndex`, `153_RunProviderInstanceIndex`, `154_ProviderAutoUpdateReleases`, `155_PullRequestWatchCandidateIndex` (orchestration addition), `156_WorkflowStepThreadIndexes` (renamed from upstream 155). Added matching `Migrations.ts` entries, projection/maintenance/index support, search/index updates, storage-cleanup and SQLite query fixes, and updated migration/reconciliation tests.
- **Document text and previews.** Adopted the final server-4 BetterOffice/RTF/notebook/EPUB/OpenDocument extraction rewrite (`officeText.ts`, final `DocumentText.ts` and tests, removing the superseded `documentTextWorker.ts`/`documentTextCluster.test.ts` paths), restored upstream final attachment maps in `attachmentPaths.ts`, `shared/rtf.ts`/`scriptNumber.ts`, and moved `markdownStreamBlocks.ts` to `packages/shared` with its upstream head content (retaining `createMarkdownBlockFold`) while deleting the old web copy.
- **Orchestration, checkpoints and prompts.** Applied the upstream revert of shared-checkout capture (#62672) to `CheckpointDiffQuery`, `CheckpointService`, `GitVcsDriver`, `VcsDriver` and their tests; this removed the #61232/#61457 turn-start capture and diff logic. Only #61232's historical `-start` checkpoint-ref cleanup recognition in `storageCleanup.ts` and its test remain, because upstream's revert left that cleanup intact. Preserved Cox's prompted manual-continuation boundary (no persisted run-level `manualContinuationOfRunId` chain; `resume: false` prompt-suggestion adaptation), and adapted the missing-workspace continuation story to Cox's prompted resume semantics. Added provider-runtime recovery, checkpoint rollback, delegated completion, steering/completion and MCP/thread-send behavior and updated the Cox-specific tests for the new labels, tombstones, receipts and mock projections.
- **Providers and ACP.** Ported/adapted provider protocol, streaming, steering, compaction, usage/pricing, error handling, Codex/Claude/Antigravity/OpenCode/Grok/ACP changes, replay fixtures, prompt-suggestion gating, context-handoff body omission (`bodyOmitted`/`history.omittedItemIds`), and restored-worktree skills rescan after background setup scripts. Updated `agentContextBudget.json` to the measured values (`claudeSystemAppendBytes` 7829, `codexAdditionalContextBytes` 8406, `mcpToolListJsonBytes` 59021).
- **Source control, Git and PRs.** Ported review-diff metadata (`changeType`, raw status and blob OIDs), multi-tombstone PR retention and dismissal behavior, PR watch/candidate indexes, Git workflow/manager fixes, VCS driver changes and their expanded integration tests (including the 26 updated review-diff file-stat expectations).
- **Shared, Web and client state.** Ported shared terminal output/notebook handling, markdown/clipboard/table and RTL/text-direction fixes, palette/keybinding and composer mention/attachment updates, sidebar/chat/PR/file-preview settings and workflow UI changes, bilingual `en.ts`/`zh.ts` strings, and client-runtime thread/command/checkpoint/PR/work-log state changes.
- **Desktop, CLI and usage.** Ported the applicable desktop main-process fixes, CLI usage/config/diagnostics behavior, usage aggregation/pricing fixes, schedules/workflows and MCP tool/description changes; excluded upstream mobile, cloud/relay, voice and platform-only paths as recorded per row.

## Consolidation notes

- Seven approved lane trees were transferred into the clean `lanes/t3` worktree lane by lane and reconciled manually where files overlapped (`Migrations.ts`/index 155, document-text files, markdown stream blocks, `attachmentPaths.ts`, provider/orchestration files, PR/watch projections and duplicated tests). No conflict markers remain.
- Superseded document-text worker edits from the provider/shared/web lanes were replaced by the server-4 final rewrite described above; the restored shared/package exports and attachment maps match upstream head.
- The manually applied revert `5367637c20` (#62672) was checked against the current files and tests; the shared-checkout capture test was removed as upstream did and the remaining checkpoint/rollback tests pass. `commits.tsv` records the linked final behavior: `1fefa5afea` (#61232) retains only the historical `-start` cleanup, `5958330c20` (#61457) is cancelled, and `5367637c20` (#62672) is the manually applied adapted revert.
- Dependency and patch updates from reviewed rows were consolidated: `apps/server` pins `@anthropic-ai/claude-agent-sdk` 0.3.326 and adds `@betteroffice/docx`/`pptx`/`xlsx` 0.7.1 (replacing `saxes`); web updates BetterOffice and `@pierre/words` (`pierre-words-0.2.2-t3.9-95a24f16.tgz`); `patches/app-builder-lib@26.18.0.patch` covers the Windows updater fix and `pnpm-workspace.yaml` records the new `minimumReleaseAgeExclude` and `allowBuilds.protobufjs: false` (the provider lane missed the latter). Offline frozen lockfile install with `--trust-lockfile` succeeded; the lockfile deduped the betteroffice entries while keeping both `@anthropic-ai/sdk@1.3.0` and `@anthropic-ai/sdk@0.129.0`. The unapproved `@pierre/trees` patch was not added and remains deferred.
- Cox's I/O, permissions and state boundaries were preserved: no nonloopback/auth/origin relaxation, no `~/.t3` paths, no upstream mobile/relay/cloud/voice code, no changes to permissions or tests that weaken checks, and MIT/attribution notices remain intact.

## Acceptance

All final-state logs are under `/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/evidence/t3/continue/`. They were re-run at the final tree after the last code edit. Each check has a raw output log (`final-*.log`) and a directly captured exit status (`final-*.exit`); nothing below is inferred from a missing or empty log. The exact commands, working directory, exit statuses and log mapping are also recorded in `final-commands.md`.

Older lane logs without command/exit headers (`build-protocol-bridge.log`, `diff-check-1.log`, `focused-tests-6.log`, `gitvcs-core-tests.log`, `model-gateway-tests.log`, `story-turn-start-3.log`) are superseded by the `final-*` records; in particular `build-protocol-bridge.log` and `diff-check-1.log` were empty and are not used as evidence.

| Check                                                    | Exit | Log and result                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | ---: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol bridge build                                    |    0 | `final-build-protocol-bridge.log` (empty output), `final-build-protocol-bridge.exit`                                                                                                                                                                                                                                                                                                     |
| Focused server tests (13 files listed below)             |    0 | 13 files passed (13), 764 tests passed (764) (`final-focused-tests.log`, `final-focused-tests.exit`)                                                                                                                                                                                                                                                                                     |
| `GitVcsDriverCore.test.ts`                               |    0 | 1 file passed, 421 tests passed (`final-gitvcs-core-tests.log`, `final-gitvcs-core-tests.exit`)                                                                                                                                                                                                                                                                                          |
| `ModelServiceGateway.test.ts` (after final bridge build) |    0 | 1 file passed, 366 tests passed (`final-model-gateway-tests.log`, `final-model-gateway-tests.exit`)                                                                                                                                                                                                                                                                                      |
| `provider-turn-start.story.ts`                           |    0 | 1 file passed, 11 tests passed (`final-story-turn-start.log`, `final-story-turn-start.exit`)                                                                                                                                                                                                                                                                                             |
| `pnpm typecheck` (full workspace)                        |    0 | `final-typecheck.log`, `final-typecheck.exit`                                                                                                                                                                                                                                                                                                                                            |
| `pnpm fmt:check`                                         |    0 | 5,835 files formatted (`final-fmt-check.log`, `final-fmt-check.exit`)                                                                                                                                                                                                                                                                                                                    |
| `pnpm lint`                                              |    0 | exit 0 with 255 warnings only (`final-lint.log`, `final-lint.exit`)                                                                                                                                                                                                                                                                                                                      |
| `git diff --check` (tracked changes)                     |    0 | empty output (`final-diff-check-tracked.log`, `final-diff-check-tracked.exit`)                                                                                                                                                                                                                                                                                                           |
| Changed+new whitespace check via temporary index         |    0 | empty output (`final-diff-check-full.log`, `final-diff-check-full.exit`)                                                                                                                                                                                                                                                                                                                 |
| Ledger verify                                            |    0 | `final-verify-t3.log`, `final-verify-t3.exit`: `2026-12-22: 1131 in range, 1138 rows, 7 carried (ported 308, adapted 534, excluded 273, equivalent 13, deferred 10)`, `open: 10`, `OK through 31c4531333dbb4b1e9c682cace5c9a42e19900cb`; earlier `verify-t3-2.log` also records `OK through 31c4531333dbb4b1e9c682cace5c9a42e19900cb`, and the reviewer independently verified this tree |
| Ledger/plan-full comparison                              |    0 | `final-ledger-compare.log`, `final-ledger-compare.exit`: 1,131 plan rows vs 1,138 audit rows, 0 SHA/subject order mismatches after TSV unquoting, 1,138 unique SHAs, 7 carried SHAs, decisions match the table above                                                                                                                                                                     |
| Merge check                                              |    0 | empty `final-merge-check.log`, `final-merge-check.exit`; 0 merges, range `rev-list --count` 1,131                                                                                                                                                                                                                                                                                        |
| Snapshot                                                 |    0 | `final-snapshot.json`                                                                                                                                                                                                                                                                                                                                                                    |
| Worktree verify                                          |    0 | `final-verify-worktree.json`                                                                                                                                                                                                                                                                                                                                                             |

### Final commands (cwd = `/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/lanes/t3`)

Test commands used `TMPDIR=/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/tmp-t3-repair/tmp`; each was captured to the log/exit pair named beside it.

```sh
node scripts/build-protocol-bridge.ts
TMPDIR=/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/tmp-t3-repair/tmp pnpm exec vp test run \
  apps/server/src/git/GitManager.test.ts \
  apps/server/src/checkpointing/CheckpointDiffQuery.test.ts \
  apps/server/src/orchestration-v2/CheckpointRollbackService.test.ts \
  apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.test.ts \
  apps/server/src/orchestration-v2/SteeringCompletion.integration.test.ts \
  apps/server/src/orchestration-v2/DelegatedCompletionDelivery.test.ts \
  apps/server/src/mcp/OrchestratorMcpService.activity.test.ts \
  apps/server/src/provider/AgentContextBudget.test.ts \
  apps/server/src/orchestration-v2/testkit/ClaudeReplayFixtures.integration.test.ts \
  apps/server/src/orchestration-v2/testkit/GrokReplayFixtures.integration.test.ts \
  apps/server/src/orchestration-v2/TurnStartReads.test.ts \
  apps/server/src/orchestration-v2/Adapters/AcpAdapterV2.test.ts \
  apps/server/src/orchestration-v2/runtimeLayer.test.ts
TMPDIR=/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/tmp-t3-repair/tmp pnpm exec vp test run apps/server/src/vcs/GitVcsDriverCore.test.ts
TMPDIR=/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/tmp-t3-repair/tmp pnpm exec vp test run apps/server/src/modelServices/ModelServiceGateway.test.ts
TMPDIR=/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/tmp-t3-repair/tmp pnpm exec vp test run apps/server/src/orchestration-v2/story/specs/provider-turn-start.story.ts
pnpm typecheck
pnpm fmt:check
pnpm lint
git diff --check
tmpindex=$(mktemp /home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/tmp-t3-repair/index.XXXXXX)
GIT_INDEX_FILE=$tmpindex git read-tree HEAD
GIT_INDEX_FILE=$tmpindex git add -A -- .
GIT_INDEX_FILE=$tmpindex git diff --cached --check
GIT_ALTERNATE_OBJECT_DIRECTORIES=/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/checks/t3/port-source/objects node scripts/upstream-port.ts verify --upstream t3
git rev-list --merges db9d1e7942061b3f13986d665dc18bec6eecdb73..31c4531333dbb4b1e9c682cace5c9a42e19900cb
node scripts/upstream-port-snapshot.mjs snapshot --repo /home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/lanes/t3 --base 1080f6e7f7ac5b14f1f416ae1d239975db1756c0
node scripts/upstream-port-snapshot.mjs verify-worktree --repo /home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/lanes/t3 --base 1080f6e7f7ac5b14f1f416ae1d239975db1756c0 --tree <tree in final-snapshot.json>
```

The exact `node -e` TSV comparison command is recorded in `final-commands.md`.

### Full server suite attempts (not confirmed; left to integration)

These earlier full-suite logs are not counted as passing and were not re-run in this lane, as directed:

- `server-tests.log` (earlier full server suite, lines 3998–4008): 15 test files failed, 540 passed, 2 skipped (557 files); 119 tests failed, 10,772 passed, 23 skipped (10,914 tests); ends with `Error: ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL`. No exit-status file was captured for that run.
- `full-server-suite.log` (later full-suite attempt after fixes): 473 bytes, ends with `Error: ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL` in `apps/server`; it has no test summary and no exit-status file was captured. Exit status is not inferred.
- The complete suite result remains unconfirmed. The post-fix focused checks below cover each failed file, and the full-suite result is left to integration.

### Failed files from `server-tests.log` mapped to post-fix focused evidence

| Failed file in `server-tests.log`                                       |  That run | Post-fix evidence (exit 0)                      |
| ----------------------------------------------------------------------- | --------: | ----------------------------------------------- |
| `src/vcs/GitVcsDriverCore.test.ts`                                      | 26 failed | `final-gitvcs-core-tests.log`: 421 passed       |
| `src/orchestration-v2/Adapters/AcpAdapterV2.test.ts`                    |  1 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/orchestration-v2/runtimeLayer.test.ts`                             |  1 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/git/GitManager.test.ts`                                            |  2 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/modelServices/ModelServiceGateway.test.ts`                         | 67 failed | `final-model-gateway-tests.log`: 366 passed     |
| `src/orchestration-v2/DelegatedCompletionDelivery.test.ts`              |  4 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/orchestration-v2/SteeringCompletion.integration.test.ts`           |  3 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/mcp/OrchestratorMcpService.activity.test.ts`                       |  2 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/orchestration-v2/ProviderRuntimeRecoveryService.test.ts`           |  2 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/orchestration-v2/CheckpointRollbackService.test.ts`                |  2 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/checkpointing/CheckpointDiffQuery.test.ts`                         |  4 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/orchestration-v2/testkit/ClaudeReplayFixtures.integration.test.ts` |  1 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/orchestration-v2/story/specs/provider-turn-start.story.ts`         |  1 failed | `final-story-turn-start.log`: 11 passed         |
| `src/provider/AgentContextBudget.test.ts`                               |  1 failed | `final-focused-tests.log`: 13 files, 764 passed |
| `src/orchestration-v2/testkit/GrokReplayFixtures.integration.test.ts`   |  2 failed | `final-focused-tests.log`: 13 files, 764 passed |

### Browser checks, passing native checks and simulations/replays

- **Browser checks blocked on this host:** browser-dependent suites such as upstream `HtmlRender`/headlessChrome reporting were not run. `evidence/t3-server/continue/server-4-README.md` records that the host's AppArmor sandbox blocks the headless browser, and without `T3CODE_TEST_HEADLESS_SHELL` the browser-dependent `HtmlRender` cases are skipped (for example `s4-t-html.log`: 20 passed, 5 skipped). Full Web unit/browser suites were not run in this lane.
- **Actually run and passed:** the focused Node/Vitest checks listed in the tables above ran on this host and exited 0.
- **Simulations/replays, not live provider turns:** `ClaudeReplayFixtures.integration.test.ts` and `GrokReplayFixtures.integration.test.ts` replay recorded fixtures; `provider-turn-start.story.ts` runs the story harness with test adapters; `ModelServiceGateway.test.ts` runs against the locally built Go protocol bridge and local test doubles. No paid or live provider/model turn was started, and no manual browser verification was performed.

## Unverified

Left for integration/final audit: the full server suite (the two failed/unconfirmed attempts above), full Web unit/browser suites, root package/mobile/desktop suites, production build/packaging/smoke checks, native Windows/macOS/Linux checks, live provider/model turns and manual browser verification. AppArmor-blocked browser checks are distinguished from the passing focused checks above, and replay/story/mock checks are not live provider evidence. The ten open items above are not verified as closed. Lane-level evidence remains under `evidence/t3-*/` in the same scratch root; native checks that cannot run on this host are distinguished from fixture tests wherever recorded.

## Integration final results (2026-12-22)

The integrated tree (initial integrated tree `ae35de727cea6c84695eeb5d2dfe44ff2035d6b8`, repaired tree fingerprint recorded in `evidence/integration/continue/final-snapshot.json` and `final-verify-worktree.json`) was verified in `/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/integration` with all seven approved input trees (actual per-tree `verify-worktree` outputs and exit codes are in `evidence/integration/continue/01-verify-inputs.log`; t3 used the fixed override `08d73053ca9e62ade2c6b08c55ca74f0817bd7a3`).

### Browser checks: early lane restriction versus final passing runs

- **Early lane/t3-server host restriction (not used as a pass):** `evidence/t3-server/continue/server-4-README.md` records the host's AppArmor sandbox blocking the headless browser, and without `T3CODE_TEST_HEADLESS_SHELL` the browser-dependent `HtmlRender` cases were skipped (`s4-t-html.log`: 20 passed, 5 skipped). The t3 lane did not run the full Web unit/browser suites.
- **Integration final Web runs (passed):** the full Web unit+browser suite passed 762 files / 10,304 tests (`evidence/integration/continue/36-web-full-final.log`, exit 0). An earlier integration full Web attempt (`16-test-web.log`, exit 1) reported 9 files / 22 failures; the affected files were rerun isolated, fixes were applied, and the final 36 run supersedes it. The repaired DiffPanel browser file passed 45 tests (`69-web-diffpanel-browser-final.log`, exit 0; `62-web-diffpanel-browser-final.log` was the same suite immediately after the repair, before formatting), including the near-viewport deferred-load case and a controlled-observer far-file case that asserts the far file is not requested before the boundary intersects, is requested after, and that its content renders. The failing pre-repair DiffPanel attempts are kept in `46-`/`47-`/`48-`/`51-` evidence logs.

### Final gates and checks (all in `evidence/integration/continue/`)

- Root packages: `pnpm exec vp test run --project root packages` exit 0, 401 passed / 22 skipped files, 7,653 passed / 37 skipped tests (`56-test-root-packages.log/.exit`). This supersedes the partial selection in `42-test-root-final.log`.
- `pnpm test:dev-smoke`: exit 0 (`57-test-dev-smoke.log/.exit`).
- Mobile: `pnpm --filter @cox/mobile typecheck` exit 0 (`58-mobile-typecheck.log/.exit`); `pnpm mobile:build` exit 0 (`59-mobile-build.log/.exit`); `pnpm --filter @cox/mobile verify:package` exit 0 with remote-only dist files (`60-mobile-verify-package.log/.exit`); `pnpm mobile:smoke` exit 0 with 15 isolation/handoff checks (`61-mobile-smoke.log/.exit`); `pnpm --filter @cox/mobile test` was 9 files / 133 tests passed in `42-test-root-final.log`.
- OMP target version 19.8.9 native fixture: isolated fixture `/tmp/opencode/omp-native-19.8.9` with `COX_OMP_NPM_TEST_LAUNCHER`, pinned Bun 1.4.4 and `COX_OMP_NATIVE_EXPECTED_VERSION=19.8.9` passed 7 files / 8 tests (`53-native-omp-19.8.9.log/.exit`). This supersedes the empty `23-install-omp-19.8.9.log`.
- Pi 1.11.0 native probes: the generated extension from integrated `packages/provider-pi/src/server/mcpExtension.ts` via `mcpExtensionSource.ts` loaded in RPC with all three Cox commands (`54-native-pi-111-load.log/.exit`, exit 0), and an isolated local mock provider confirmed the out-of-bounds symlink edit requires approval and leaves outside/target files unchanged (`55-native-pi-111-approval.log/.exit`, exit 0). These are isolated mock-provider probes, not live/paid model turns.
- Existing integration checks remain in force: typecheck (34), full server 10,890 passed / 23 skipped (15), full Web 10,304 (36), lint (37), build (38), smoke (39), Pi/OpenCode replay 31 (40), model services 826 (41), format (43), upstream verify (44), diff check (45). After the repair, final affected checks passed: Web typecheck (`68-web-typecheck-final.log/.exit`, exit 0), targeted lint (`64-lint-diffpanel.log/.exit`, exit 0), formatting (`67-fmt-check-finals.log/.exit`, exit 0), DiffPanel browser (`69-web-diffpanel-browser-final.log/.exit`, 45 passed) and upstream verify (`70-verify-upstream-port-repair.log/.exit`, exit 0).
- Pre-merge divergence check (read-only): `git merge-base HEAD main` is common ancestor `1080f6e7f7ac5b14f1f416ae1d239975db1756c0`; main has advanced to `daa75b0650b6fa42f95f0c6ee99bbc0c203a321d` by 15 commits with 160 same-path changes against this tree. Merge to main is not allowed on the old baseline and requires separate coordination and revalidation.

### Still unverified after integration

- No paid or authenticated live provider/model turns were run; replay fixtures and local mock-provider probes are not live-turn evidence.
- DSH authenticated model turns and live title generation remain unverified; adapter/AcpAdapterV2 fixture coverage passed.
- Native platform checks other than Linux x64 were not run (Windows/macOS/ARM/musl, mobile native device smoke outside the local script).
- The ten open items (seven carried plus `3385430e`, `431cfeb1`, `b379b694`) remain deferred and unverified as closed; OMO 5.1.168+ native package is still unpublished on npm.
- No commits, branches, merges, pushes, releases or publication were performed; the original checkout was not modified.

## Reconciliation against Cox 0.2.107 (2026-12-22)

The approved integrated tree `375bcb01d99b344c50fde6f8fc80a90ffd061ee0` (T) was reconciled on released Cox 0.2.107 `daa75b0650b6fa42f95f0c6ee99bbc0c203a321d` (B, the new baseline; lane base was `1080f6e7f7ac5b14f1f416ae1d239975db1756c0`, O) in detached worktree `/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/reconcile-107` at B, using `git apply --3way --index` from O to T. Nothing was committed, pushed, stashed, reset, checked out or cleaned; the original checkout, other worktrees, live state and branches were not touched.

- **Conflicts and overlaps:** 160 paths changed on both O->B and O->T (455 B-side paths, 1,261 T-side paths). 38 conflicted paths were resolved and staged specifically: Core resolved 5 paths (`Migrations.ts`, `Migrations.test.ts`, `reconcileV2PreviewMigration.test.ts`, `provider-omp` runtime, `provider-pi` adapter), Web resolved 32 `apps/web` UI/i18n files, and Integration resolved `CHANGELOG.md` (5 + 32 + 1 = 38); the audit README was updated separately and was not a conflict. Integration also checked the 122 auto-merged overlap paths (30 non-web and 92 web) plus the full changed-path set. No unresolved index entries or conflict markers remain.
- **Migrations:** B's released `148_OmpHtmlRender` migration and SQL were preserved. The upstream migrations were appended as `149_LiveWindowReadIndexes`, `150_TaskFolderBaseBranch`, `151_DeletedThreadWorktreeIndex`, `152_DeletedThreadIndex`, `153_RunProviderInstanceIndex`, `154_ProviderAutoUpdateReleases`, `155_PullRequestWatchCandidateIndex` and `156_WorkflowStepThreadIndexes` (renamed from upstream 155), each byte-identical in SQL to the T file, with matching `Migrations.ts` imports and manifest-driven migration tests. CHANGELOG and this audit now state migrations 149–156.
- **Changelog:** T's Unreleased notes are kept above B's published `0.2.107` through `0.2.105` sections; the published sections are unchanged from B.
- **Cross-system checks:** auto-merges preserved both sides, including Cox's `LoadKnowledgeContext` full-access gate, OMP `todo_updated` gating with Cox native controls, Pi usage/steer handling with upstream tool-stream clearing, Cox MCP sign-in start locks/ownership, Web i18n and UI, and retired Labs UI/tests. The deleted Labs scope test's rehomed successor `SidebarGroupingRows.browser.test.tsx` no longer mocks the removed `networkStatus` field while retaining its project-scope read-only assertion; targeted browser run passed 1/1 (`35-web-sidebar-grouping-browser.log`, exit 0). `scripts/upstream-port.ts verify` with `GIT_ALTERNATE_OBJECT_DIRECTORIES=/home/lcy/.cache/cox-work/port-20261222-075534-4915ef04-iPl5nv/checks/t3/port-source/objects` reports 1,131 range commits, 1,138 rows, 7 carried, 10 deferred and `upstreams OK` (exit 0). Evidence and exact commands are in `evidence/reconcile-107/`.

### Reconciliation final checks (all in `evidence/reconcile-107/integration/`)

- `pnpm install --frozen-lockfile` exit 0 (`02-install.log`); `node scripts/build-protocol-bridge.ts` exit 0 (`03-bridge.log`); `pnpm test:protocol-bridge` exit 0 (`16-test-protocol-bridge.log`).
- `pnpm typecheck` exit 0 (`04-typecheck.log`, full workspace including Web; only an existing Effect suggestion warning); `pnpm fmt:check` exit 0 (`05-fmt-check.log`); `pnpm lint` exit 0 with warnings only (`06-lint.log`).
- `pnpm test` (root) exit 0: 46 files / 648 passed + 1 skipped, plus 1 node test and 9 mobile files / 133 passed (`07-test-root.log`).
- `pnpm exec vp test run --project root packages --maxWorkers=4` exit 0: 405 passed / 26 skipped files, 7,724 passed / 42 skipped tests (`08-test-root-packages.log`).
- `pnpm --filter cox test` full server suite exit 0: 559 passed / 2 skipped files, 10,993 passed / 24 skipped tests (`09-test-server.log`). Focused migrations tests 3 files / 21 passed (`24-test-migrations-focused.log`); focused server suite 5 files / 491 passed (`25-test-server-focused.log`).
- `pnpm --filter @t3tools/client-runtime test` exit 0: 174 files / 2,658 passed (`10-test-client-runtime.log`).
- `pnpm --filter @t3tools/web exec vp test run --project unit --project browser --maxWorkers=2` exit 0: 765 files / 10,397 passed (`23-test-web-full-retry.log`). The earlier concurrent full Web attempt (`13-test-web-full.log`, exit 1) had one `DiffPanel.browser.test.tsx` near-viewport timing failure; the file passed isolated 45/45 (`17-web-diffpanel-isolated.log`, exit 0) and the full rerun above supersedes it.
- `pnpm build` exit 0 (`11-build.log`); `pnpm test:smoke` exit 0 (`14-test-smoke.log`); `pnpm test:dev-smoke` exit 0 (`15-test-dev-smoke.log`).
- Provider suites exit 0: DSH 2 files / 99 tests (`12-test-dsh.log`), ACP 9 / 163 (`12-test-acp.log`), OMO 18 passed + 14 skipped / 234 passed + 22 skipped (`12-test-omo.log`), OMP 23 passed + 11 skipped / 261 passed + 13 skipped (`12-test-omp.log`), Pi 14 / 405 (`12-test-pi.log`), OpenCode 20 passed + 1 skipped / 316 passed + 1 skipped (`12-test-opencode.log`), shared 119 / 3,429 passed + 6 skipped (`12-test-shared.log`).
- Pi + OpenCode replay fixtures exit 0: 2 files / 31 tests (`19-test-replay-pi-opencode.log`); model services exit 0: 20 files / 826 tests (`18-test-model-services.log`).
- Native fixtures on Linux x64: OMO 5.1.108 focused native run exit 0, 13 passed + 1 skipped files / 20 passed + 2 skipped tests (`22-native-omo-5.1.108-retry.log`; an initial broad parallel run `20-native-omo-5.1.108.log` failed one memory fixture, and the CI-equivalent focused serial rerun passed). OMO 5.1.164 full provider suite exit 0, 31 passed + 1 skipped / 254 passed + 2 skipped including native fixtures (`20-native-omo-5.1.164.log`). OMP 18.20.2 exit 0, 7 files / 6 passed + 3 skipped (`21-native-omp-18.20.2.log`); OMP 19.8.9 exit 0, 7 files / 9 passed (`21-native-omp-19.8.9.log`). Attempt-2 reruns add exact non-sensitive command lines, launcher paths and `--version` outputs, `COX_OMP_NATIVE_EXPECTED_VERSION` bindings, serial flags and exit codes: OMO 5.1.108 (`omo 5.1.108`) and 5.1.164 (`omo 5.1.164`) each passed focused serial native runs 13 passed + 1 skipped files / 20 passed + 2 skipped tests (`38-native-omo-5.1.108-focused-serial.log`, `39-native-omo-5.1.164-focused-serial.log`, exit 0); version-bound full provider runs also passed 31 passed + 1 skipped / 254 passed + 2 skipped (`36-native-omo-5.1.108-full-suite.log`, `37-native-omo-5.1.164-full-suite.log`, exit 0). OMP 18.20.2 (`omp/18.20.2`, Bun 1.4.4) passed all 11 native files / 9 passed + 4 skipped (`40-native-omp-18.20.2-focused-serial.log`, exit 0); OMP 19.8.9 (`omp/19.8.9`, Bun 1.4.4) passed all 11 native files / 13 passed (`41-native-omp-19.8.9-focused-serial.log`, exit 0).
- DSH offline adaptation probe against W exited 0 (`26-dsh-offline-probe.log`): installed `@deepseek-ai/dsh` 0.3.0-rc.4 and `dsh-acp-plus` 92bbd0e, generated overlay, ran fake-DSH runtime/cold/provider/gateway/session/usage/elicitation/subagent probes without credentials or paid model turns. Attempt-2 rerun recorded exact command `cwd=W; node .../dsh-probe/adaptation-probe.ts` with Node v26.15.1 and installed version 0.3.0-rc.4 / bridge SHA 92bbd0e788f63d15e854df91063cd0648a34115d, `ok: true`, exit 0 (`42-dsh-offline-probe-command.log`). Pi 1.11 native RPC probes from the previous integration were not rerun on this baseline; provider-pi and server fixture suites passed.
- Desktop: `pnpm desktop:test` exit 0, 38 files / 572 passed + 1 skipped (`30-desktop-test.log`). Mobile: typecheck, build, `verify:package` and `mobile:smoke` all exit 0 (`27`–`31` logs).
- Final tree snapshot and worktree verification are in `final-snapshot.json` / `final-verify-worktree.json` under this evidence directory (tree returned by `scripts/upstream-port-snapshot.mjs snapshot --repo W --base B`).

### Still unverified on the 0.2.107 baseline

- Paid or authenticated live provider/model turns (including DSH authenticated turns and live title generation) were not run; replay fixtures, fake-bridge tests and the DSH fake-DSH probe are offline evidence only.
- Native OMO/OMP checks beyond Linux x64 were not run (macOS, Windows, ARM, musl); OMO 5.1.168+ npm is still unpublished; Pi 1.11 native RPC probes were not rerun against this baseline.
- AppArmor/headless browser limitations apply only to early lane logs; the final Web unit+browser suite ran on this host and passed after the isolated rerun described above. No manual browser verification was performed.
- The ten deferred items remain open and unverified as closed. No commits, branches, merges, pushes, releases or publication were performed.
