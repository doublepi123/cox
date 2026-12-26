# Cox upstream audit, 2026-12-25

T3 range `703d394c398f16bf503427c23e89f0340ea501f6..a04b1b197514db7adea22b8011257e73ae47d1a0`:
455 commits, no merges. The original check used Cox `10d06bc18b23`; integration
includes the subsequent changes through `75f4be745b55c8b03d2d3636e650aa63f02a972e`.
[The ledger](commits.tsv) lists the range in order followed by 21 open items
from December 23. [The sync record](../upstream-sync.json) retains two native checks.

| Decision             | Range | Carried | Total |
| -------------------- | ----: | ------: | ----: |
| Ported               |    45 |       0 |    45 |
| Adapted              |   263 |      16 |   279 |
| Equivalent           |    17 |       0 |    17 |
| Excluded             |   129 |       4 |   133 |
| Pending verification |     1 |       1 |     2 |
| Total                |   455 |      21 |   476 |

## Integration

- **Session ownership.** Recover interrupted starts, provider changes, queued work, child reports and workflow steps without attaching old replies to new turns. Distinguish Stop from a normal interrupt. Apply provider pressure before leasing delegated work.
- **Agent protocols.** Preserve Cox runtime instructions on ACP resumes. Grok and fx keep acknowledged cancelled prompts. Claude reports startup failures without exposing proxy credentials. OpenCode preserves shell locations and recovers missed deliveries. Codex refreshes tools and captures validated audio outputs as local attachments.
- **Storage and scheduling.** Cox migrations 163–165 store workflow step messages, index deleted-thread cleanup claims and record the conversation that created a schedule. Recover from clock jumps and time-zone changes. Old tool-call retention requires explicit local opt-in. Keep the cache event-log identity across restore.
- **Workspaces and review.** Prepare checkouts during fetch, protect worktrees on unavailable drives, isolate checkpoint hooks, keep concurrent files on restore, and distinguish the publication branch from the diff base. Add Bitbucket Data Center separately from Bitbucket Cloud.
- **Web and desktop.** Split Markdown previews at parser boundaries and handle quoted code, math, footnotes and relative file links. Preserve Cox's default side panel with a per-device dialog option. Support project MCP editing, provider forms, project removal, multi-file downloads and origin links. Keep unconfirmed keys in memory and send only a one-use reference. Desktop file copy requires trusted local IPC and signed same-origin assets.
- **Boundaries.** Retain Cox authentication, loopback defaults, independent local state, local provider support, and the existing MIT and third-party notices. No T3 Connect, remote aggregation, telemetry upload, replacement mobile app or upstream updater was added. The [CLIProxyAPI review](../upstream-audit-2026-12-25-cliproxyapi/README.md) covers the separate protocol-bridge update.

## Verification

The mixed Web/mobile changes were assessed separately from their native UI.
The local command relay starts tools on demand, queued drafts retain preparing
screenshots and pending keys, attachment insertion order survives asynchronous
uploads, and GitLab discussion blocks reach the merge controls. Inline and
expanded HTML previews forward selections through the sandbox bridge to Cite
and Ask. The browser tests check frame identity, keyboard release and dismissal.

`node scripts/upstream-port.ts verify` checks all 476 entries, the contiguous
range and both outstanding native checks. Regressions include pathless Cursor edits,
Claude's actual fork cursor, a delegated answer after a plain interrupt, retryable ACP history,
question-mark file names, checkpoint hooks and storage collisions.

| Check                                    | Observed result                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------ |
| Package suites                           | 8,003 passed, 46 skipped                                                             |
| Server                                   | 11,687 passed, 31 skipped; 587 files passed, two skipped                             |
| Web unit suite                           | 7,564 passed                                                                         |
| Chromium suite                           | 3,572 passed across 391 files after the review fixes                                 |
| Provider replay                          | 163 passed in nine suites; no protocol recording changes                             |
| Gateway, usage, model and license checks | 978 passed                                                                           |
| OpenCode native, Linux x64               | 1.14.19, 1.19.6, 2.0.28 and 2.6.7 passed; v2 delivered both creation events in order |
| Root checks                              | 848 passed, one skipped; computer fixture passed                                     |
| Desktop                                  | 769 passed, one skipped; typecheck and build passed                                  |
| Mobile                                   | 153 passed, build, package verification and isolated smoke passed                    |
| Production                               | Web, server and bridge built; runtime and development smoke passed                   |

The server run started before the review fixes had one failure: the updated
429 assertion received the previous product name. A fresh full run against
the reviewed code passed, including that assertion. The Chromium total includes
the timeline citation tests; the separate 12-case citation run is not additive.

On an isolated production server the desktop default opened file links in the side
panel. Selecting the dialog survived reload and a change to Chinese at 390 px.
The maintenance retention switch was off in the fresh profile. Cancelling the
Antigravity setup and dismissing the usage-source menu left both lists empty
after reload.

## Required native checks

- `#64477`: the Linux regression simulates the Windows staging refusal and exercises actual Git capture, exclusion and restore. On Windows run `pnpm --filter cox exec vp test run src/vcs/GitVcsDriver.test.ts -t "checkpoints capture and restore when a folder holds a file named NUL"`. Check that the test passed rather than skipped. It creates extended-path files at the root and in subdirectories, checks subsequent captures stage only once, and restores the checkpoint.
- `#63576`: automated tests cover the local trust boundary and the downloaded file behind the clipboard URI. In a local desktop session, use **Copy file** on an attachment whose name includes a space. Paste into an empty Finder folder on macOS and an empty Explorer folder on Windows. Confirm the result is a file, not a URI or shortcut, and compare its name and bytes with the original.

No real paid model turns were started. Provider replays and gateway tests use recorded or synthetic inputs.
