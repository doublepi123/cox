# Cox upstream audit, 2026-12-17

This round compared the T3 range `c6ee9f783c3f941352473934e1237afbe90b15f9..f79f8748a361c61079bbe8b50adec6e846940fe1` (`upstream/main` at fetch time) against Cox `8c43b56011ef3227052419c1bae1fb0382ae35cb` (origin/main). The work was done in an isolated worktree on branch `cox/port-20261217`; the shared working directory was not touched. Git lists 952 commits and no merges. Each has one decision in [commits.tsv](commits.tsv), oldest first. No open items were carried in.

| Decision     | Rows |
| ------------ | ---: |
| `ported`     |  443 |
| `adapted`    |  256 |
| `equivalent` |   22 |
| `excluded`   |  230 |
| `deferred`   |    1 |

The one `deferred` row is the only item left in the sync record's `open` list (see [Open item](#open-item)).

[cox-commits.tsv](cox-commits.tsv) lists the 723 Cox commits:

- 701 `port(t3): …` commits, one per ported or adapted upstream SHA. A few equivalent rows also carry a commit that adds only the upstream regression test.
- 22 `fix(port)` commits: prerequisites a lane needed, integration fixes, and four corrections of earlier ledgers (below).
- No reverts.

## How the round ran

`plan` split the range by area. The lead decided 140 commits directly: they touch only absent upstream areas (Nitro/Expo mobile, relay and infra, CI and contributor bookkeeping, marketing, `packages/ssh`, speech, peer, guest, cloud, device hub, managed policy, T3 service and pair CLIs, upstream Electron shell internals, Read Aloud, `diffFileOrder`, thread groups, issue trackers, pairing settings, SnapShot, home widgets and upstream translation JSON). The other 812 went to 25 themed lanes. Opus workers ported eight lanes at a time, each in its own worktree and branch (`cox/port-1217-<lane>`) started from the integration head at launch, and the lead cherry-picked each finished lane onto the integration branch:

| Lane             | Commits | Lane            | Commits |
| ---------------- | ------: | --------------- | ------: |
| web-perf         |      52 | adapters        |      37 |
| web-composer     |      48 | providers       |      37 |
| client-runtime   |      48 | source-control  |      35 |
| web-ui           |      46 | shared          |      35 |
| markdown-text    |      46 | file-preview    |      32 |
| server-workspace |      46 | web-chat        |      30 |
| terminal-links   |      43 | terminal        |      29 |
| server-mcp       |      40 | web-a11y        |      28 |
| web-files        |      39 | persistence     |      26 |
| orch-core        |      38 | attachment-text |      26 |
| orch-compaction  |      22 | desktop         |      12 |
| big-features     |       7 | big-server      |       5 |
| big-client       |       5 |                 |         |

Every ported or adapted fix has a red log that fails on unchanged Cox and a green log, kept in the scratch directory. Performance-only commits that cannot fail a test record before and after runs of their existing tests; several also record measurements.

Integration needed manual merges in `Migrations.ts` (made lazy while nine migrations were added), `TurnStartReads.test.ts`, `RepositoryIdentityResolver.ts`, `OrchestratorMcpService.ts`, `provider-acp/src/server/adapter.ts`, `GitVcsDriver.ts` and `GitVcsDriverCore.ts`, `htmlRender.ts`, `toolActivity.test.ts`, `client-runtime/src/state/server.ts`, `contextMenuFallback.ts` and `Sidebar.tsx`, and in the en/zh catalogs, which nearly every lane appended to.

Lanes deferred eight commits. Four were ported once their prerequisite was integrated: #58317 and #57877 by the lead, and #58774 and #57483 by the web-ui lane, which also ported the needed part of #34788 as `fix(port)`. Three became exclusions (#57471, #45873 and #44437, below), and one stays deferred.

## Notable adaptations

- **#50768 and #57461: lazy provider adapters and cold-boot modules.** Codex (including managed Codex) and Claude load their adapters and SDKs on first session; migrations, Intl, Markdown processors and YAML load on demand. All package providers stay eager, including the Cox-only ones. Built-server import CPU time fell from 1.1–1.4 s to 0.8–1.0 s and RSS from 268 MB to 197 MB. Lazy CLI subcommands were not taken: 64 of the 68 chunks behind them also load at server start.
- **#57401: effect worker lanes.** The effect worker is split into control, turns, titles and housekeeping pools; Cox's `scheduled-tasks.move` effect runs in housekeeping.
- **Database indexes.** Upstream migrations 151 and 153–160 became Cox 131–139, each with a query-plan test. #57964 was excluded because it narrows an index in Cox migration 124, which shipped in v0.2.92.
- **#57576: HTML preview scripts from source files.** Cox has no esbuild, so `scripts/generate-html-render.ts` (`pnpm html-render:generate [--check]`) bundles with Rolldown and rewrites plain template literals as double-quoted strings. Without that, the server's local-image scanner paired quotes differently after a bootstrap injected into an attribute, and the full server suite failed two HTML render tests.
- **#57973: hide Git actions and stop a push.** The Stop push control and the separate Repositories item are taken, but Git actions stay visible by default (`fix(port)` 2821283d5a3) so existing Cox users keep the commit and push controls.
- **#57448 and #57460: thread activity labels.** Commands show the provider's description and files read Created or Edited; Claude, ACP, OpenCode, Pi, Muse and Cursor fill the new fields. The Web layer formats them through en/zh entries.
- **#56933: GitHub artifacts.** An Artifacts tab for GitHub pull requests; HTML reports run only after Preview, in a sandboxed frame without network access.
- **#57787: revert of the audio-reactive minimap.** Cox never took the system-audio sync, but the 12-15 r2 port of #55355 had brought in the playback wave and header alignment; both are reverted to upstream's final form.
- **#58781, #58138 and other Antigravity fixes** were reimplemented on Cox's install and runner code; Cox Antigravity previously had no answer timeout for branch names.
- **#57346 and #24105.** Git's repository search stops at the Cox home (`~/.cox` or checkout-local `.cox`). Keeping the user's askpass helper is opt-in through `COX_GIT_PRESERVE_ASKPASS=1`.
- **#58220 and #58381: Stop and queued steers.** The sender thread is told when Stop drops its unread steer (the notice names `cox_thread_read` and `cox_thread_send`), and queued turns no longer wait behind agent auto steers. All replay suites passed before and after.
- **#58778: math-safe skill and file links.** The vendored `@pierre/words` tarball moves to upstream's `0.2.2-t3.8`, and the math hunks join `patches/micromark-extension-llm-math@3.1.0.patch`; the package version stays 3.1.0.
- **#57086 and #57524.** Cox has one loopback route, so only the single-route part of the multi-route connection work was taken. The client-state rewrite into keyed Effect services is a pure restructuring with no Cox-visible effect and was excluded; no later commit needed it.
- **Cox identity in CLI and agent copy.** Upstream `t3 …` hints, "T3 Code" notices and `t3_thread_read` became Cox wording and Cox tool names; the user MCP prefix stays `coxu-`.

## Exclusions and the open item

Beyond the standing exclusions, notable exclusions inside lanes:

- **#57471: stop the Sidebar root minute tick.** In Cox the tick also expires the queued-turn grace window, so a thread whose turn failed to start would stay queued. Reopen if that expiry moves onto its own timer.
- **#45873: open OpenCode usage databases in the scan worker.** It needs upstream's writer-worker SQLite connection. Cox already scans on reader workers; only the read-only open stays on the main thread.
- **#44437: terminal-opened pages in the thread browser.** It depends on #35006 (thread id in terminal environments), excluded on 11-20, plus a new authenticated route and CLI command.
- **#57340: OpenCode steers move work to the background.** It needs the native shell-job roster excluded earlier.
- **#57042, #57939 and #57995** build on upstream source-control features Cox never took (PR stack merge tool, review positions, pasted page URL normalization).
- Pop-out-window-only fixes (#57437, #58599, #57320, #57321), thread groups, issue trackers, linked-environment rows (#58724) and upstream components Cox lacks (SidebarUpdateCapsule, WelcomeAgentSetup, hold-to-quit, release-notes parsing, server-requested desktop updates).

### Open item

- `bb93db04cc06` (#56301, slow delegate launches when a provider reports a limit) is `deferred`. Cox now has worker lanes (#57401), but the port still needs the 975-line `DelegateLaunches` admission service, the outbox delegate filter and resend wait, launch slots in turn start, and limit signals in the Codex, Claude and OpenCode adapters, validated against the provider replay suites.

## Ledger corrections found

These earlier rows were wrong; the behavior is now in Cox:

| Earlier row                       | Recorded               | Found                                                                                               | Fixed in                |
| --------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------- | ----------------------- |
| `d080e4eb587` #22614 (11-20)      | equivalent             | panel-width measurement missing; needed by #57026 and #57215                                        | `fix(port)` b83893755a4 |
| `a0d08d7550d` #24494 (11-20)      | equivalent             | saving a shortcut dropped entries Cox could not decode                                              | port of #57904/#57905   |
| `e8afdb0624d` #33863 (11-20)      | equivalent             | idle `/compact` dispatch-time busy check missing                                                    | port of #58620          |
| `081a5d92bf1` #29617 (11-20)      | equivalent             | no NFC folder-name matching                                                                         | port of #58057          |
| `8753c748990` #25241 (11-20)      | equivalent             | nested bare repositories not detected, so storage cleanup could delete one holding unpushed commits | `fix(port)` fb3e51c86bf |
| `7a633ce0816` #24005 (11-20)      | equivalent             | `ssh.dev.azure.com` remotes switched to an invalid HTTPS URL                                        | `fix(port)` aad51b85c6b |
| `5884d434813` #23588 (11-20)      | equivalent             | PR timeline and lists sorted by date string                                                         | `fix(port)` 92b2ff0d7e6 |
| `c4f911b1671` #58525 (this round) | equivalent in its lane | needed once bare repositories are detected                                                          | adapted in fb3e51c86bf  |

Still missing, noted for a later round: #58070 asks `*.ghe.com` hosts for merge-queue state on the detail read, but Cox's PR watch fingerprint query has no merge-queue variable, so merge-queue removals are not watched on any host.

## Cox boundaries preserved

- No change to loopback binding, `COX_AUTH_PASSWORD`, local authentication or WebSocket origin checks; `RpcAuthorization.ts` only adds required scopes for new RPCs.
- No `~/.t3` paths or `T3CODE_` variables; no T3 Connect, relay, linked-machine, guest, device hub, voice or Nitro/Expo code.
- Nine migrations, 131–139, contiguous after 130; no shipped migration file changed.
- 50 new Web strings, each in both `en.ts` and `zh.ts`.
- Cox-only providers and their tests are intact; no recorded replay fixture was edited.
- Dependencies: only the #58778 tarball, patch and lockfile set, matching upstream. No version bump.

## Acceptance

The final checks ran on `ce2fd77bb8b`, the last code commit; the ledger commit changes documentation only.

| Check                                                                          | Result                                        |
| ------------------------------------------------------------------------------ | --------------------------------------------- |
| `pnpm typecheck`, `pnpm lint`, `pnpm fmt:check`                                | exit 0                                        |
| `pnpm build`                                                                   | exit 0                                        |
| `pnpm test`                                                                    | exit 0 (612 root tests plus 133 mobile tests) |
| `pnpm exec vp test run --project root packages`                                | 7,072 passed, 28 skipped                      |
| `pnpm --filter @t3tools/client-runtime test`                                   | 2,474 passed                                  |
| `pnpm --filter cox exec vp test run`                                           | 10,542 passed, 23 skipped                     |
| `pnpm --filter @t3tools/web exec vp test run --project unit --project browser` | 10,034 passed, 1 failed; see below            |
| `pnpm desktop:test`                                                            | exit 0                                        |
| Mobile typecheck, test, build, `verify:package` and smoke                      | exit 0                                        |
| `pnpm test:smoke`, `pnpm test:dev-smoke`, `pnpm test:protocol-bridge`          | exit 0                                        |
| `pnpm release:pack`                                                            | exit 0 on the committed tree                  |
| `node scripts/upstream-port.ts verify`                                         | `OK through f79f8748a361…`, open: 1           |

The one Web failure was the password-protected `standard.docx` case in `AttachmentFilePreview.office.browser.test.tsx`, which timed out while still "Loading file" during the full parallel run. The file passed alone on the round head and on origin/main `8c43b56011e` (21 of 21 each), and three further runs together with `AttachmentFilePreview.browser.test.tsx` passed 216 of 216.

The first full run, on `1d1ae81a764`, found three integration regressions that every lane check had missed. They are fixed in `fix(port)` commits:

- **Server, 3 failures.** Two HTML render tests failed because the regenerated preview bootstrap used template literals (ce2fd77bb8b). `AgentContextBudget.test.ts` needed the new MCP tool list size after #57517 (43eb14e10c7). All three pass on origin/main.
- **Web, 7 failures.** React Compiler coverage rejected a `try`/`finally` ported with #58010 (77247eca492). The other six were browser files that failed to load or timed out under load and passed when rerun alone (362 of 362).

## Independent review

A separate reviewer (DeepSeek Flash, read-only) compared 53 sampled ports with their upstream diffs (232 of the 443 `ported` rows are line-identical), checked 28 exclusions and all 22 equivalents, the scope and identity rules over the whole diff, the en/zh key sets, migrations, dependencies and the ledger against `git rev-list`. It found nothing blocking. Its two should-fix findings were fixed: a `fix(port)` missing from `cox_changes`, and the partial #58070 port, now described above. The round adds 1,328 comment lines, all but 105 carried verbatim from upstream hunks; the rest reword upstream comments for Cox names.

## Unverified

No native Windows or macOS check ran, no authenticated provider session was started, and nothing was tried by hand in a real browser. These rely on unit or browser tests only:

- **Windows:** System32 tar extraction (#57188), npm-installed Claude wrappers (#57357, #57911), PowerShell quoting (#57926, #57916), managed Codex junctions (#22573), the Codex idle app-server helper (#58708), Ctrl+M and spellcheck locales in the desktop client (#57129, #58657), the file-manager diagnostic suffix (#57050, skipped on Windows), pwsh-preview setup scripts (#58186, #58183), multi-line project actions (#58207), case-insensitive chat paths (#58787), Windows device names in plan file names (#57608), the Windows Git environment clearing in #57169, and the win32 branches of #58031 and #58101.
- **macOS:** Cmd+E seeding Find (#55353), tested with a mocked platform.
- **Linux specifics:** Ctrl+Numpad thread jumps on Wayland (#58050) and the hybrid cgroup memory root (#57755, fake mountinfo).
- **Browsers and devices:** the Firefox paste prompt and middle-click paste (#27451, #58209), box-drawing on HiDPI displays (#58187), the coarse-pointer Enter check on touch keyboards (#57214), and desktop window drag regions (#52506, #57641, #58561), asserted in Chromium only.
- **Git:** the multi-pack-index path for partial clones on Git older than 2.53 (#56889), tested by faking the version on Git 2.53.
- **Providers:** Codex, Claude, Antigravity, OpenCode, Pi, Cursor and Muse changes are covered by unit tests and the recorded replay suites only. #57259 (provider updates waiting on an MCP server's port) is fixed on Linux and macOS only; Cox's Windows path has no agent-CLI detection.
- The `acp_elicitation/acpRegistry` replay case and two `GitVcsDriverCore.test.ts` cases failed intermittently under load in lane runs and passed on rerun.
