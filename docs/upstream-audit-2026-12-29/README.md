# Cox upstream audit, 2026-12-29

T3 range `a04b1b197514db7adea22b8011257e73ae47d1a0..7da2a9a46dc42b62994d519fe1807bb501151102`:
963 commits, no merges. Lanes started from `c811e4fccd03f2dde48bf4d8144b8a2a9e508c2a`.
Integration is based on `8619c91bb41d98983a9e433f1e4ed44b357fa1ed`, retaining the intervening
usage accounting and model gateway fixes.
[The ledger](commits.tsv) lists the range chronologically followed by the two carried open items.
[The sync record](../upstream-sync.json) records `syncedThrough` at the fixed target and three
open items: `#64477`, `#63576` and `#66901`. [cox-commits.tsv](cox-commits.tsv) tracks implementation commits.

| Decision             | Range | Carried | Total |
| -------------------- | ----: | ------: | ----: |
| Ported               |    84 |       0 |    84 |
| Adapted              |   321 |       0 |   321 |
| Equivalent           |     0 |       0 |     0 |
| Excluded             |   557 |       0 |   557 |
| Pending verification |     1 |       2 |     3 |
| Total                |   963 |       2 |   965 |

The automatic run stopped before approval. This is a manual integration, not an automated
sign-off. The ledger records inclusion decisions, not proof of behavioral parity for every
excluded change. Review of disputed exclusions remains incomplete.

Repairs include the following: Orchestrator MCP receipts replay accepted delegation and
thread creation without re-resolving today's catalog, GitHub credential errors preserve the
credential source and host-specific guidance, Forgejo review threads group replies within each
review conversation, Claude probe settings keep valid `skillOverrides`, patch backups are absent
from the candidate, and the retained regression gaps were filled (checkpoint notice and
saved/error starts, multi-turn ranges, refused-start cleanup, scheduled new-thread pending
outcome cleanup, GitLab blocker and timeout paths, OpenCode damaged-image/duplicate-steer/Stop
orderings and text-generation retry, Codex late-child node ordering, Unicode CRLF kept-index
capture, and en/zh checkpoint notice localization). `#66820` records Cox's actual keybinding-row
distinction instead of a missing edit point.

## Implementation

- **Rejected-review fixes.** `#66237`/`#66752` keep accepted MCP receipts on committed identity;
  `#67073`/`#67074` carry GitHub credential source and Enterprise host guidance through source
  control and pull-request callers; `#66939` groups Forgejo inline comments by review, path, side
  and last line including extra lines; `#65114` forwards valid launch `skillOverrides` into probe
  settings while keeping hooks disabled.
- **Checkpoint, storage and provider regressions.** `#50132`, `#66369`, `#66731`, `#65500`,
  `#66721`, `#67457` retain caller-level tests for checkpoint budget notices, failed/saved starts,
  multi-turn refusal, refused-start cleanup, scheduled thread deletion outcomes, GitLab refused
  merges and timeouts, damaged OpenCode images and Stop races, Codex interrupted child ordering,
  and Unicode CRLF kept-index capture.
- **New range shared and web fixes.** Ported/adapted path apostrophe handling (`#67594`),
  temporary-branch ASCII trimming (`#67654`), archived PR prompt-link filtering (`#67659`),
  Windows path command labels (`#67734`), `.wave`/`.m4b`/`.m4r` audio previews (`#67651`,
  `#67972`), generated-file classifiers (`#67771`, `#67926`, `#67951`, `#67913`), fence line
  positions (`#67652`), blank-line copy (`#67636`), command-output keyboard scrolling (`#67687`),
  plan slug apostrophes (`#67831`), search apostrophe folding (`#68013`), GitHub/Forgejo clone
  page routes (`#67736`, `#68010`, `#67880`), scoped package autolinks (`#67900`), settings search
  Remove project (`#67626`), browser viewport fitting (`#67679`), workflow quoted-table skipping
  (`#67890`), and notebook LaTeX fallbacks (`#67957`).
- **New range server fixes.** Ported/adapted `status.showUntrackedFiles` handling (`#67708`),
  missing upstream pull guidance (`#67775`), custom Git comment prefix cleanup (`#67891`),
  commit draft trailing spaces (`#67929`), duplicate setup/settle action refusal (`#67852`),
  Claude effort manifest preservation (`#67804`), shared-workspace rewind messages (`#67989`),
  usage-access-denied notices (`#68205`), and plain-folder repository identity probes (`#68044`).
- **Boundaries.** Loopback/auth/origin checks, `~/.cox`, Cox-only providers, local desktop
  behavior, MIT/Office/LICENSE.opencode and math/font notices remain intact. No Connect, cloud,
  upstream mobile or shared desktop-control import.

## Repair round 1

Review round 1 rejected the first candidate. The repair keeps the fixed range and addresses the
reported examples without weakening the boundary or the three pending native checks:

- `#67891` reads ordered `commit.cleanup`/`core.commentChar`/`core.commentString` config before
  stripping messages; `#67675` carries GitHub diff file metadata (mode, status, binary, patch
  availability) through GraphQL decoding and pull-request API fallback; `#68205` preserves
  usage-access-denied notices and republishes provider presentation; `#68032` preserves rejected
  Bitbucket token detail on `/user` 401.
- `#67813`/`#67982` add rollback restore/index-lock preflight and saved worktree-head recovery
  across cleanup, missing-worktree restore and rollback; `#66290`/`#67006`/`#66622` adapt the
  legend and diffs package patches for selection and first-hunk windowing.
- `#64582` forks Claude compaction in a scoped home with `readHead:false` and timeout support;
  `#67859`/`#67905` update context-window max tokens and admit idle compact boundaries;
  `#67910` defaults undefined dynamic tool input; `#65590` remains excluded because Cox has no
  KeepAwake subsystem and the unused migration/index assertion was removed.
- `#66516`/`#66594`/`#66684`/`#67131` recheck ended turns, drop cut stopped prompts, wait for
  pending turn reports and restart until statuses settle; `#67643`/`#67773`/`#68006` make answer
  lookup and idle release uninterruptible, use Map helper sourcing and compare rescanned helper
  contents; `#66086`/`#66766`/`#57846` retain their existing Stop/busy/background coverage.
- `#66227`/`#67604`/`#67682`/`#65455` handle Bitbucket downloads pages, GitCafe reserved paths and
  `gh repo clone` shorthand; `#67051` adds composer model mentions; `#66738` distinguishes ref
  loading/error states; the final integration excludes `#65049` (see below); `#68127`
  closes usage banners on Escape only when Stop is not the Escape target; display-math tests cover
  TeX comment/literal-percent operator joining.
- The ledger keeps one row per range commit, moves path references into `reference_paths`, and
  records the actual decisions; `#67775` is ported, `#65590` is excluded, and `#66901` remains
  pending native verification alongside `#64477` and `#63576`.

## Repair round 2

Review round 2 rejected the first repair. The second repair addresses the reported failing
callers and live consumers while keeping the fixed range and pending native checks:

- `#67813`/`#67982`: migrated checkpoint and worktree caller fixtures to `validateRestore`,
  saved-head and removal contracts; rollback preflights restore refs/index locks before opening a
  provider session, and storage restore preserves saved/detached heads.
- `#67905`/`#67859`/`#64582`/`#67915`/`#64760`: Claude context usage uses the smaller model
  window, compaction skips transcripts at the 2 GiB fork limit, scoped-home timeout cleanup stays,
  and PowerShell safety warnings are denied before approval.
- `#66516`/`#66594`/`#66684`/`#67131`: ProviderTurnStart/EventSink recheck ended turns, settle
  dropped stopped prompts and wait for completion reports; full caller test passes.
- `#65530`/`#67093`: StepRetention keeps nested tool nodes while children refer to them; CLI TTL
  parsing rejects Infinity and unrepresentable expiry timestamps.
- `#64230`/`#64222`/`#68110`/`#67981`/`#67398`: OpenCode attachment-directory asks are owner-only
  one-shot reads and suppress saved grants; stuck-run release is transactional; stash deletion
  highlights the next row; hostname trimming is linear; client settings decode each field with
  fallback.
- `#64940`: checkpoint restore uses current-ref changed-path selection with prepared restore
  tokens and preserves unchanged local/untracked files.
- The ledger decisions/references were reconciled for the implemented rows (including #65530,
  #67093, #64230, #64760, #67915, #64222, #68110, #67981, #67398, #66516, #66594, #66684, #67131,
  #67432, #66290, #67006, #66622 and #66389), duplicate OpenCode usage tests were removed, and
  migrations were renumbered contiguously (169-171). `#66901`, `#64477` and `#63576` remain
  pending native checks.

## Repair round 3

Review round 3 rejected the second repair. The third repair keeps the fixed range and boundaries:

- `#64940`/`#67720`/`#67918`/`#66901`: checkpoint restore now uses the prepared capture's
  validated lock/index/ref/scope state and `planTargetedRestore`; it checks ignore rules, nested
  worktree ignores, rewrite paths, nonrecursive removals and linked folders before mutating, and
  falls back conservatively to the full guarded restore on uncertainty. Added prepared/current
  ignore, mixed-EOL and late-lock regressions.
- `#67208`: clone suggestions reject checkout `.git` suffixes while retaining unsafe-path guards;
  shared `cloneUrl.test.ts` and client-runtime `projects.test.ts` pass together.
- `#67615`/`#65705`: ACP trims released terminal snapshots before unreleased output and exposes a
  supervisor `closed` signal that releases waiting command sends on disposal.
- `#65530`/`#67093`: nested retention node guard and CLI TTL validation retained with red/green
  direct probes.
- `#64909`/`#66332`/`#66162`/`#67038`/`#67185`: composer waits for active composition before
  inserting prepared image chips; moving attachments into a full draft reports dropped names;
  command output uses `TerminalOutputBuffer`; workflow kind-only pages use the uncorrelated
  open-question query even with a before cursor.
- Ledger migration references updated to contiguous 169-171, bilingual settings coverage adds
  `Agent access` to English, and decisions/references updated for the repaired rows. The three
  native pending items remain pending-verification, not waived.

## Repair round 4

Review round 4 rejected the third repair. The fourth repair keeps the fixed range and boundaries:

- `#64940`/`#66901`: prepared restore checks linked/non-directory ancestors top-down before
  inspecting or removing children, never descends through an older link, fails closed on lookup
  errors, validates target freshness and exact captured current-ref trees, and keeps conservative
  full fallback. Added external-link, repointed-ref, clock/EOL and late-lock probes.
- Chromium wake: `catchUp` no longer treats its timeout or rejection as a verified paint; a
  responsive page is waited through settlement, while an unresponsive script still lets
  navigation proceed after the bounded wake budget. Full, mixed preview and isolated wake
  `port_test` runs pass.
- `#67208`: valid owner/repo `.git` checkout URLs retain ghq layout while owner-only `.git` paths
  remain rejected. `#68053`: POSIX dispatch rejects lossy trailing-whitespace paths before
  normalization. `#68081`: complete pasted diff hunks keep changed lines literal and list
  separation resumes after them.
- `#65295`/`#65328`/`#66332`/`#68037`: draft moves precede upload release; Select All normalizes
  to the document range for wrapping; dropped-attachment warnings use catalog translations; Git
  transient fetch/workspace preparation failures are retryable and used one-time scheduled tasks
  retry preparation without resending. `#67615`/`#65705` ACP trimming and closed-send behavior
  retained.
- Ledger decisions/references updated for the repaired rows, counts reconciled to 264 adapted/614
  excluded, and native checks remain pending-verification, not waived.

## Repair round 5

Review round 5 rejected the fourth repair. The fifth repair keeps the fixed range and boundaries:

- `#68037`: consumed one-time scheduled tasks re-arm a bounded preparation retry while their
  `enabled` row is false, clear the retry slot atomically on save, disable, deletion and thread
  Retry, and retry only the original run once without a duplicate launch. Added a scheduled-tick
  failure-to-retry test, manual-disable clearing and armed deletion slot tests.
- `#68053`: palette add/clone, tracked-folder input and native-picker destination helpers reject
  lossy trailing-whitespace paths before trimming, preserve typed outer-space slips, internal-space
  parents and Windows behavior, and show translated errors in en/zh. Added live helper and
  tracked-folder tests.
- `#64940`/`#67918`: captures record capture-time raw file hashes; prepared and full restore stage
  untouched files only when current raw bytes match capture bytes, so normalized EOL edits restore
  under clock skew while untouched mixed-EOL bytes stay exact. Added prepare-first/concurrent and
  fresh/old timestamp probes alongside link, stale-ref and lock cases.
- `#68081`: list/paste browser assertions match the target's blank-line separator and persisted
  reload structure; pasted diff hunk lines remain literal.
- `#66752`: provider-selection fixtures supply `hasAcceptedReceipt`; retained tests cover accepted
  and nonaccepted creation/prompt replay.
- `#66298`/`#67943`: CLI resolves a named single choice with custom answers enabled, and RTF
  decoding maps older Mac code pages 10001/10002/10003/10008. Ledger rows move to adapted
  (84 ported / 266 adapted / 0 equivalent / 612 excluded / 3 pending-verification).
- Chromium wake: `catchUp` reports settled paint separately from timeout, performs one bounded
  retry on a responsive or probe-failed page, and returns no settled paint after the bound on a
  stalled page. Added responsive, bounded-retry and stalled wake tests.
- Historical zero-execution filters and the missing notice test file are no longer cited; current
  evidence uses the full GitVcsDriver/GitVcsDriverCore suites, source-control-github package tests
  and real MessagesTimeline.logic.test.ts assertion runs.

## Repair round 6

Review round 6 rejected the fifth repair. The sixth repair keeps the fixed range and boundaries:

- Checkpoint capture scans EOL metadata only when text conversion is configured, writes no empty
  manifest blob, keeps nonempty raw manifests reachable through a checkpoint-meta ref, and stores
  filename-safe hashes. Restore compares raw hashes for tracked and pre-capture untracked paths
  without trusting mtime, covering newline neighbors, metadata loss and untouched mixed EOL.
- Scheduled preparation retry stays distinct from consumed once state: the arm requires an
  unmodified completed row, so pause/edit before the delayed failure revokes it; pause/edit after
  arming still clear the slot atomically, with delayed-outcome/no-relaunch tests.
- Active Web UI edits rebase live task updates instead of overwriting them, and worktree choices
  persist through tab-merged storage. Preview fixes cover Word 97 drawing boxes, EPUB @import forms
  and Azure legacy organization keys. Stop loads background turns by providerTurnId, accepts no
  foreground providerTurn during startup and interrupts roster-only background threads; clipboard
  cell serialization avoids accumulated trailing-space scans; CLI start supports --local.
- Ledger rows #67800, #67882, #67653, #67766, #68038, #66086, #65304 and #64334 move to adapted
  (84 ported / 274 adapted / 0 equivalent / 604 excluded / 3 pending-verification, open 3).

## Repair round 7

Review round 7 rejected the sixth repair. The seventh repair keeps the fixed range and boundaries:

- `#68037`: a persisted `preparation_retry_revoked` flag is reset only when a run starts and set by
  pause/edit; retry arming requires it clear, so pause/edit revokes retry across restarts and
  same-millisecond completions while unedited controls still retry. Migration 172 adds the column.
- Checkpoint metadata: conversion detection walks nested `.gitattributes`, metadata refs follow
  checkpoint ref names so shared manifests live and die with checkpoints, and restore preserves
  untouched tracked, untracked and intent-to-add bytes without mtime fallback.
- Chromium: navigation replaces the cached paint promise with a fresh settlement for the new page,
  so failed old-page wake does not block reads after navigating to a clean replacement.
- Provider/UI fixes: OpenCode emits childTurnsContinue on steering interruption, RunExecutionService
  retains tracking for interrupted child turns, skills ignore inline handoff history, idle release
  pins waiting delegated tasks, composer selection drops next-block markers, agent fork titles
  persist, thread sync reports errors before loading, workspace search stops preview scan early
  and Find in Thread accepts interior tabs.
- Ledger rows #65739, #65749, #67885, #68051, #68100, #68039 and #68224 move to adapted
  (84 ported / 281 adapted / 0 equivalent / 597 excluded / 3 pending-verification, open 3).

## Integration

The combined candidate preserves the Cox retention safeguard instead of adopting `#65049`.
Clicking away from a newly enabled rule without editing its age must not start deletion.
Enter confirms the default, and leaving the row still saves an edited age. All 20 tests in
`StorageSettings.browser.test.tsx` passed with this behavior.

Integration also covers late child turns after Stop, provider skill intent versus quoted
history, viewerless terminal queries, Markdown search navigation, and workflow answer identity.
The diffs patch retains the viewport center calculation used by virtualized rendering.
The file viewer remembers manual scrolls without suppressing new line links (75 tests).
OpenCode skips history-free goal queries when forking (189 adapter tests). Scheduled steering
reads running turns and pending requests only (156 thread and scheduling tests). The shared
shell tests passed 85 cases with 6 skipped; the macOS Git lookup was tested with an injected
locator, not on a Mac.

## Verification

Repair-round 7 logs are under `evidence/t3/repair-7/`; prior red probes remain under
`evidence/t3/repair-2/` and `evidence/t3/attempt-1/`. Ledger verification and focused tests were
run with the pinned toolchain (`node v26.15.1`, `pnpm 12.14.0`).

| Check / command identity                                 | Result                                    |
| -------------------------------------------------------- | ----------------------------------------- |
| `node scripts/upstream-port.ts verify --upstream t3`     | exit 0, OK through `7da2a9a46dc4`, open 3 |
| GitVcsDriver full (incl. nested/metadata probes)         | exit 0, 207 passed, 1 skipped             |
| Checkpoint capture + restore safety + rollback + service | exit 0, 77 passed                         |
| Scheduled tasks + once + migrations                      | exit 0, 76 passed                         |
| ThreadStop + BackgroundWorkStop + ThreadFork             | exit 0, 79 passed                         |
| Workspace search + ThreadFind                            | exit 0, 52 passed                         |
| OpenCode2 adapter full                                   | exit 0, 186 passed                        |
| ProviderSessionManager full                              | exit 0, 107 passed                        |
| CLI thread full                                          | exit 0, 37 passed                         |
| Azure DevOps package full                                | exit 0, 230 passed                        |
| Client projects/operations                               | exit 0, 29 passed                         |
| Shared ThreadFind + markdown pipeline + RTF              | exit 0, 49 + 41 + 3 passed                |
| Web unit (files, logic, clipboard, selection, stores)    | exit 0, 790 passed                        |
| Preview full including wake paths (`port_test`)          | exit 0, 291 passed, archive port-7SkicaDr |
| Lane `pnpm install --frozen-lockfile --offline`          | exit 0                                    |
| Server/web/client/shared/contracts/provider typechecks   | exit 0, suggestions only                  |
| `vp fmt --check` / `vp lint`                             | exit 0; lint warnings only                |

Red probes (temporary source reversion, restored byte-for-byte, exit 1 recorded in `redTests`):
`repair-7/red-scheduled-sametick.log`, `repair-7/red-selection.log`,
`repair-7/red-nested-attributes.log`, `repair-6/red-scheduled-delayed.log`,
`repair-6/red-git-meta.log`, `repair-6/red-azure.log`, `repair-6/red-rtf-pre97.log`,
`repair-6/red-epub-import.log`, `repair-6/red-scheduled-rebase.log`,
`repair-5/red-scheduled-retry.log`, `repair-5/red-git-eol.log`, `repair-5/red-cli-choice.log`,
`repair-5/red-rtf.log`, `repair-5/red-mcp-fixture.log`, `repair-5/red-wake.log`,
`repair-4/red-diff.json.log`, `repair-3/red-clone-url.log`, `repair-2/red-ttl.log`,
`repair-2/red-retention.log`, `attempt-1/red-prompt-links-archive.log` and
`attempt-1/red-claude-skill-overrides.log`.

## Required native checks

- `#64477` (carried, `pendingChecks: ["platform-ledger"]`): Windows GitVcsDriver checkpoint
  capture/restore with a folder file named NUL must pass non-skipped for root/nested extended
  paths, staging exclusion, subsequent single-stage captures and restore. Risk: capture failure
  or incorrect restore.
- `#63576` (carried, `pendingChecks: ["platform-ledger"]`): local desktop Copy file on a spaced
  attachment must paste in macOS Finder and Windows Explorer as a real unchanged-name/bytes file,
  not URI/shortcut/damaged. Risk: unusable or altered clipboard file.
- `#66901` (ledger + `sync.open` pending-verification): Windows NTFS newer junction removal, older
  preservation and later clean-pass guard checks must verify with external bytes intact. Risk:
  external file loss; Linux symlink tests do not replace native verification.

No paid model turns or credentials were used.
