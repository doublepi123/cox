# Cox upstream audit, 2026-12-15 round 2

This round compared the T3 range `22ebdc041ec59c89c5580ce735a508b3bc1936b4..c6ee9f783c3f941352473934e1237afbe90b15f9` against Cox `c237b83166c8369503919a8d566d591df921b397` (origin/main). The work was done in an isolated worktree on branch `cox/port-20261215-r2`, and the shared working directory was not touched. Git lists 200 commits and no merges. Each of the 200 has one decision in [commits.tsv](commits.tsv), oldest first. The ledger also carries the five open items from the [November 20 audit](../upstream-audit-2026-11-20/README.md), so it has 205 rows.

| Decision             | Rows |
| -------------------- | ---: |
| `ported`             |   93 |
| `adapted`            |   67 |
| `excluded`           |   41 |
| `verified-automated` |    4 |

The 200 range commits split into 93 ported, 67 adapted and 40 excluded. The carried items add one exclusion and the four `verified-automated` closures. No row is `deferred` or `pending-verification`, so the sync record's `open` list is empty.

[cox-commits.tsv](cox-commits.tsv) lists the 165 Cox commits:

- 161 `port(t3): …` commits, one per ported or adapted upstream SHA, plus the reverted Grok port.
- Three `fix(port)` commits.
- One revert.

## How the round ran

`plan` split the range into themed lanes. Eight workers each ported one lane in its own worktree, and the lead cherry-picked the finished lanes onto the integration branch:

| Lane            | Commits |
| --------------- | ------: |
| terminal links  |      21 |
| web markdown    |      15 |
| web files       |      21 |
| shared preview  |      23 |
| shared markdown |      13 |
| web UI          |      32 |
| server          |      25 |
| orchestration   |      18 |

The lead decided the remaining 32 commits directly. They touch only absent upstream areas: Nitro/Expo mobile, relay and infra, T3 Connect, guest and linked pages, SSH tunnels, Read Aloud and cloud speech, thread groups, `diffFileOrder`, and the home-screen widgets.

Every ported or adapted fix has a red log that fails on unchanged Cox and a green log, kept in the scratch directory. Performance-only commits that cannot fail record before and after runs of their existing tests.

## Carried items

- `f82162f0336c` (#37335, Grok steers queued messages into a running turn) is now `excluded`.
  - It was adapted in `b07019fcfdb`. That commit used Cox's existing `steerActiveTurn` hook to send `_x.ai/interject` and kept image blocks.
  - The full server suite then timed out the live-recorded `message_steering/grok` replay fixture. That fixture expects Cox's soft-cancel interrupt-restart steer, so the port was reverted in `2b8a2a869b3`.
  - Grok Build 2.0.21, which Cox installs, still has an interject handler. Its ACP response cannot be recorded without an authenticated, paid Grok turn.
  - Upstream retired its Grok ACP adapter in #46363, so there is no upstream contract to follow.
  - Reopen only with a new live recording. `b07019fcfdb` is the ready implementation.
- The four items left as `pending-verification` on November 20 are closed as `verified-automated` by the user's decision. Their automated tests are below. No native platform check ran.

| Upstream                | Covered by                                                                                                                                  | Residual risk                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `c8a601c0dfa5` (#29398) | `packages/provider-cursor/src/server/adapter.test.ts` ("compacts with SDK summarize") and `CursorAgentSdk.test.ts`                          | A Cursor SDK release that changes the summarize request breaks `/compact` without a failing test.                               |
| `8a38c637069f` (#26433) | `apps/web/src/components/ThreadTerminalDrawer.browser.test.tsx` and `ComposerPromptEditorTiptap.input.browser.test.tsx` (Chromium)          | macOS WebKit or the desktop shell may route the same chords differently from Chromium.                                          |
| `1ea523608b4f` (#32343) | No assertion. The behavior rests on `allowsInlineMediaPlayback = true` at `apps/mobile/ios/App/Plugins/CoxWorkspaceWebViewPlugin.swift:134` | A regression in that configuration, or an iOS change, would send HTML-preview videos fullscreen again with nothing to catch it. |
| `6a8f022b451f` (#30880) | `apps/server/src/terminal/nodePtyFlushDataAndCleanUp.test.ts`                                                                               | Real ConPTY timing can differ from the simulated socket. The 0.9 s gain and exit-code delivery are unmeasured on Windows.       |

The runbook gains the `verified-automated` decision for this purpose. `scripts/lib/upstream-port.ts` accepts it as a closed disposition.

## Notable adaptations

- **#56425: remember Codex approvals for built-in tools.** The change applies to Cox's own MCP server, `cox`. Remembering an approval requires the settings-write scope; Cox has no separate client settings patch type. Mobile screens and the user docs page are omitted.
- **#56485: side-chat provider switch history.** This was merged into Cox's orchestrator and keeps Cox's fresh-context gating. Cox still offers a pending side-chat handoff to a fresh-context run. Upstream guards that with code Cox does not have, and this is left as a follow-up.
- **#56414 and #56792: workspace scan performance and dot-folder repositories.** These conflicted in `WorkspaceFolders.ts`. They were resolved to upstream's final form, and all 13 `WorkspaceFolders` tests pass.
- **#56458: Windows PATH discovery.** This reads the registry through `koffi`, which is already a Cox server dependency. The Electron desktop hunks are omitted.
- **#56429: node-pty patch.** The Windows socket release is added to `patches/node-pty@1.2.0-beta.15.patch`, and the patch hash in the lockfile was updated.
- **#56774: rewind saved notebook output on backtab.** This needed the tab-stop replay from #45761 (`b6d7358c05`). The 11-30 ledger excluded that commit as "scenario only", although it also changed `terminalOutput.ts`. It is now taken as `fix(port)` `12973c712be`.
- **#56430: toggle read status shortcut.** The shortcut has en and zh labels. The upstream `latestRunQuiet` guard is omitted because the thread shell the shortcut reads does not carry it.
- **#55355: chat minimap.** The header alignment and the in-app playback animation are kept. The Electron system-audio sync and its setting are omitted.
- **#55995: Bitbucket credential errors.** The server-side errors are ported. The Web "Open settings" button is omitted.

Other exclusions inside the lanes:

- **#56328: editable composer while dictating.** Cox's composer has no dictation.
- **#56521: French-locale dictation spacing.** Cox does not run French-locale dictation.
- **#56221: mock-soup lint migration.** This is upstream test infrastructure.
- **#56776: test de-flake.** The test does not exist in Cox.
- **#56554: right-to-left project names in the icon picker.** The Cox picker does not print the name.
- **#56568: workflow runs from every connected server.** This is multi-server aggregation.
- **#56571: subagent issue links.** Cox has no issue links.
- **#56693: Codex thread archiving.** The Cox Codex adapter never sends `thread/archive`.

## Cox boundaries preserved

- No change to loopback binding, `COX_AUTH_PASSWORD`, local authentication or WebSocket origin checks.
- No `~/.t3` paths. No T3 Connect, relay, linked-machine, guest or multi-server code.
- No migrations.
- New Web strings are in both `en.ts` and `zh.ts`.
- Cox-only providers and their tests are intact.
- No version bump.

## Acceptance

The final checks ran on `2b8a2a869b3`, with Go set by `GOTOOLCHAIN=go1.27.5 GOPROXY=off` (see the runbook's checks section):

| Check                                                                          | Result                                        |
| ------------------------------------------------------------------------------ | --------------------------------------------- |
| `pnpm typecheck`, `pnpm lint`, `pnpm fmt:check`                                | exit 0                                        |
| `pnpm test`                                                                    | exit 0 (607 root tests plus 133 mobile tests) |
| `pnpm exec vp test run --project root packages`                                | 6,827 passed, 28 skipped                      |
| `pnpm --filter @t3tools/client-runtime test`                                   | 2,425 passed                                  |
| `pnpm --filter cox exec vp test run`                                           | 10,302 passed, 23 skipped                     |
| `pnpm --filter @t3tools/web exec vp test run --project unit --project browser` | 9,587 passed                                  |
| `pnpm build`                                                                   | exit 0                                        |
| `pnpm test:smoke`, `pnpm test:dev-smoke`                                       | exit 0                                        |
| Mobile typecheck, test, build, `verify:package` and smoke                      | exit 0                                        |
| `pnpm release:pack`                                                            | exit 0 on the committed tree                  |
| `node scripts/upstream-port.ts verify`                                         | `OK through c6ee9f783c3f…`                    |

The first full run, before the Grok revert and without a Go toolchain override, failed in two places:

- **Build.** The system Go 1.26 package has no `GOROOT/LICENSE`.
- **Server suite.** It had 68 failures:
  - 67 were in `ModelServiceGateway.test.ts`, which needs the built protocol bridge. The same 67 fail on origin/main `c237b83166` without the bridge, and all pass after a successful build.
  - One was the Grok replay timeout described above.

## Unverified

- Windows: the node-pty socket release (#56429), registry PATH discovery (#56458) and junction worktree removal (#56611).
- macOS: app icon lookup (#56438).
- No authenticated provider sessions were started. This covers Codex approvals (#56425), Antigravity child work (#56626, #56744) and Pi (#56481, #56767).
- The `oxlint-plugin-t3code` package suite still exits 1 on a missing `jsdom`, as it does on origin/main. Its 337 rule tests pass.

## Ledger corrections found

- The 12-14 ledger marks #55357 (`226bcfcacc`, thread-search query cache) as ported in `955c36e942`, but only its test landed. #56644 and #56728 were adapted without the cache.
- The 11-30 exclusion of `b6d7358c05` (#45761) missed its production change, as described above.
