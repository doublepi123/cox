# Upstream porting runbook

Cox takes changes from T3 Code (`upstream`, `https://github.com/pingdotgg/t3code.git`) by adapting each upstream commit to Cox. The repositories have independent roots, so rounds never merge, rebase onto or cherry-pick whole upstream history. This runbook is the procedure for one round. [UPSTREAM_PORTING.md](../UPSTREAM_PORTING.md) indexes the rounds already done.

| Record                                                    | Purpose                                                                                                     |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [`docs/upstream-sync.json`](upstream-sync.json)           | The upstream SHA through which every commit has a disposition, the rounds and open items                    |
| `docs/upstream-audit-YYYY-MM-DD/`                         | One directory per round from November 20: `README.md`, `commits.tsv`, and `cox-commits.tsv` from December 3 |
| [`scripts/upstream-port.ts`](../scripts/upstream-port.ts) | `status`, `verify`, `plan` and `preflight` commands used below                                              |
| `UPSTREAM_PORTING_202611*.md`, `docs/upstream-ports-*.md` | Early November rounds, before the per-round audit directories                                               |

## 1. Prepare

1. Start from a clean, current `main`. Use Node and pnpm from `package.json` (`engines.node`, `packageManager`).
2. Do the port in an isolated checkout, not in the shared working directory. The December 12 to 15 rounds used an independent clone or isolated checkout and left the original working directory untouched ([12-12](upstream-audit-2026-12-12/README.md), [12-13](upstream-audit-2026-12-13/README.md), [12-15](upstream-audit-2026-12-15/README.md)). The December 2 round used a task-owned integration worktree after the shared checkout broke worker isolation.
3. Keep logs, patches and worker results in a scratch directory outside the repository, for example `~/.cache/cox-work/port-MMDD-XXXXXX/`. Copy only the final ledgers into the repository.
4. Follow [AGENTS.md](../AGENTS.md) throughout: no live application data, no paid agent turns, no process kills by name, and no commit, push or release unless the user asked for it.
5. Do not use `git stash` in a round worktree. Worktrees share the stash list with the main checkout, which can hold the user's own stashes; a failed `git stash push` followed by `git stash pop` applies the user's stash to the round instead (12-15 r2). Commit, or copy files to the scratch directory.

## 2. Choose the range

```sh
git fetch upstream
node scripts/upstream-port.ts verify
node scripts/upstream-port.ts status
```

`verify` must print `OK through <syncedThrough>` before a new round starts. It checks that the recorded rounds form one contiguous chain from the fork point, that each ledger names every commit of `git rev-list <base>..<head>` exactly once, and that the record's `open` list matches the deferred and pending items the ledgers leave open.

- **Base** is `syncedThrough` from the sync record. Never infer it from PR numbers or dates.
- **Head** is a fixed SHA, normally `upstream/main` at fetch time. Write the full SHA into your notes immediately; `upstream/main` moves.
- A round may stop early. `plan --limit N` takes the oldest `N` commits, so the round's head is the last SHA taken and the next round continues from there without a gap.
- **Open items** from the record and from earlier ledgers are carried into the round. The 100 commits deferred on [November 30](upstream-audit-2026-11-30/README.md) were re-reviewed in the [December 3](upstream-audit-2026-12-03/README.md) ledger, which marks them with `batch = deferred` and has 771 rows for a 671-commit range.

`git rev-list --merges` finds no merge in any recorded range from the fork point to `22ebdc041ec5`; the December READMEs state it. If `plan` reports merges, review each merge's first-parent diff and note it in the README.

## 3. Plan lanes and preflight

```sh
node scripts/upstream-port.ts plan --head <head-sha> [--limit N] [--lane-size 60] [--out <dir>]
```

`plan` only reads Git objects. It writes to a new directory under the system temp directory unless `--out` names a new or empty directory outside the checkout or one Git ignores. Commits are listed in topological order, oldest first, so `--limit` never takes a commit without its parents. Merges are described and checked by their first-parent diff. It does not touch the working tree or the real index: patch checks use a temporary `GIT_INDEX_FILE` loaded with the Cox tree and deleted afterwards. Output:

| File              | Contents                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `plan.json`       | Range, Cox ref, lane sizes, preflight totals                                                                                       |
| `commits.json`    | Per commit: subject, date, files, `present` and `absent` in Cox, primary `area`, all `areas`, exclusion `hints`, preflight verdict |
| `lanes/*.json`    | The same entries grouped by primary area, oldest first, at most `--lane-size` per lane (`web`, `web-2`, …)                         |
| `cross-area.json` | Commits touching more than one area, which need a coordinating owner                                                               |
| `preflight.json`  | `applies`, `already-present`, `conflicts`, `ambiguous` or `empty` per commit, with the first `git apply` error                     |
| `commits.tsv`     | Ledger skeleton in the column order of section 7, decisions blank                                                                  |

Lanes follow the practice of earlier rounds. December 2 split 771 commits into 16 themed lanes of 19 to 66 commits (`server-core`, `orchestration`, `providers`, `source-control`, `web-chat`, `web-files`, `web-pr`, `platform`, …). December 10 used five path scopes and gave each worker an exclusive list of owned files per SHA, with 52 cross-domain commits coordinated by the lead. Areas are a starting point: merge or split lanes by theme when that keeps related commits together, and keep a commit that touches shared contracts with the lane that owns the contract.

Preflight is triage, not a decision:

- `applies`: the upstream diff applies to the Cox tree as it is. It still needs review for Cox boundaries and tests.
- `already-present`: the reverse diff applies, so Cox probably has the change. Confirm the behavior and record `equivalent`.
- `conflicts`: the common case. On December 2 the first preflight found 108 of 771 patches applying forward and none in reverse; a later check of 413 open candidates found no whole patch applying either way. The [12-15 r2](upstream-audit-2026-12-15-r2/README.md) round's 200 commits after `22ebdc041ec5` had 31 applying and 169 conflicting, and the [12-17](upstream-audit-2026-12-17/README.md) round's 952 had 145 applying and 807 conflicting.

`hints` only flag paths absent from Cox that match a standing exclusion (section 4), or a commit none of whose paths exist in Cox. Read the diff before deciding. After Cox moves, recheck a lane with `node scripts/upstream-port.ts preflight --lane <dir>/lanes/web.json --cox HEAD`.

## 4. Decide each commit

Every commit in the range gets exactly one decision for its final behavior across modules. A commit later reverted inside the range is decided with the revert ([12-14](upstream-audit-2026-12-14/README.md)).

| Decision               | Meaning                                                                                                    | Open |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- | ---- |
| `ported`               | The upstream change applies to Cox essentially unchanged                                                   | no   |
| `adapted`              | The behavior is implemented on Cox's structure; the rationale names what differs or what part was left out | no   |
| `equivalent`           | Cox already has the behavior; the rationale names the Cox code or test that shows it                       | no   |
| `excluded`             | Not taken; the rationale names the absent Cox path, the AGENTS.md scope rule or a prior decision           | no   |
| `deferred`             | Worth taking but postponed; carried into the next round                                                    | yes  |
| `pending-verification` | Implemented, but a required native or platform check has not run; stays open until it runs                 | yes  |
| `verified-automated`   | Closes a `pending-verification` item on automated tests alone, by the user's decision; see below           | no   |

`verified-automated` is only for a carried `pending-verification` row whose native or platform check the user has decided to waive. The rationale names the automated test that covers the behavior (or says plainly that no test asserts it), states that no native check ran, and gives the residual risk in one line. It is never used for a commit of the round's own range; a commit that cannot be checked natively stays `pending-verification`. The [December 15 r2](upstream-audit-2026-12-15-r2/README.md) round introduced it for the four November 20 items.

Earlier ledgers used other words. `verify` reads the ledger values below through this mapping, case-insensitively:

| Earlier value                                              | Used in        | Unified                                            |
| ---------------------------------------------------------- | -------------- | -------------------------------------------------- |
| `ported`                                                   | 11-20 to 12-15 | `ported`; before 12-13 it also covered adaptations |
| `adapted`                                                  | 12-12 to 12-15 | `adapted`                                          |
| `implemented-verified`                                     | 11-20          | `adapted`                                          |
| `ported_with_exclusion`, `ported_with_verified_exclusions` | 12-03          | `adapted`                                          |
| `equivalent`, `already_present_verified`                   | 11-20 to 12-15 | `equivalent`                                       |
| `superseded`                                               | 11-20          | `equivalent`                                       |
| `excluded`, `excluded_verified`                            | all            | `excluded`                                         |
| `deferred`                                                 | 11-20, 11-30   | `deferred`                                         |
| `implemented-unverified`                                   | 11-20          | `pending-verification`                             |

Older README count tables also use prose labels ("Equivalent in Cox", and "adapted" / "intentionally excluded" in the November 7 inventory of UPSTREAM_PORTING.md); they map the same way but are not ledger values. From December 13 on, `ported` means applied unchanged and `adapted` means rewritten for Cox. Keep that distinction.

### Cox identity and standing exclusions

AGENTS.md scope decides exclusions. Rounds have repeatedly excluded:

- T3 Connect, accounts, Clerk, relay, tunnels, cloud service launchers and managed remote environments.
- Linked or peer machines, multi-server aggregation, server discovery, device hub, Simlock, guest links, pairing and the managed SSH remote.
- The upstream Expo and Nitro mobile apps (`apps/mobile` upstream, `apps/mobile-nitro`). Cox `apps/mobile` is a Capacitor client that embeds the Web UI; Android `CoCode` stays.
- Upstream Electron shell internals such as the preview manager and custom frontend window, the T3 installer, service and update CLIs, and AppImage specifics. Cox keeps its own desktop client and update lifecycle with backups, rollback and consent.
- Voice, speech, read-aloud and dictation; issue trackers (Jira, Linear); managed policy; marketing and docs sites; upstream CI, release, metrics, scenario and eval tooling; upstream toolchain pins that conflict with Cox's Node and pnpm versions ([12-07-r2](upstream-audit-2026-12-07-r2/README.md)).
- WSL integration, deferred by the maintainer and recorded as `excluded` ([12-03](upstream-audit-2026-12-03/README.md)). Reopen only on request.
- Refactors that would only rename across Cox-only adapters, and upstream bulk test deletions ([12-05](upstream-audit-2026-12-05/README.md), [12-13](upstream-audit-2026-12-13/README.md)). Pure restructurings with no observable effect on Cox are excluded on the same rule, for example the client state rewrite #57524 on [December 17](upstream-audit-2026-12-17/README.md).
- Upstream thread groups, the client-runtime `diffFileOrder` review ordering, and pop-out-window-only fixes (Cox runs the thread in a single window).

When an upstream commit changes a default that Cox users rely on, keep Cox's default and take the rest of the commit, unless the user decides otherwise. On December 17, #57973 hid Git actions by default; Cox kept them visible and took the Stop push control.

Ports must keep:

- Loopback binding by default, `COX_AUTH_PASSWORD` for nonloopback addresses, local authentication and WebSocket origin checks.
- Cox state in `~/.cox` or a checkout-local `.cox`, never `~/.t3`.
- Cox-only providers and services (OMO, OMP, Grok, fx, DSH, Cursor CLI, Antigravity, model services) and Cox-only UI.
- Bilingual copy: upstream UI strings go through `useTranslation()` / `translate()` with entries in both `apps/web/src/i18n/en.ts` and `zh.ts`.
- Cox migration numbering. Upstream migrations get the next Cox number (upstream 136 became Cox 120 on [December 13](upstream-audit-2026-12-13/README.md)).
- The patched dependencies under `patches/` (Effect 4.1.6, LegendList 3.3.5 and others). Do not port a change that needs a newer version unless the upgrade is part of the round.

## 5. Port one commit

1. Read `git show <sha>` in full, including tests. Find Cox's counterpart of each touched file; Cox paths often differ.
2. Write the acceptance first: what a user or caller observes, plus what must stay unchanged. The December 2 progress log records these as "pre-edit acceptance" lines.
   An earlier ledger's `equivalent` is a claim, not evidence. On December 17 the upstream tests or behavior of seven commits that the November 20 audit marked `equivalent` (#22614, #23588, #24005, #24494, #25241, #29617, #33863) proved missing in Cox, so a port that builds on one of them starts by running that commit's upstream test.
3. **Red.** Port or write the regression test and run it against unchanged Cox. Keep the failing output (`<name>-red.log` or `-before.log`). If the test cannot fail on Cox, say why in the rationale; that is often evidence for `equivalent`.
4. Apply the relevant hunks or adapt them. Do not copy whole upstream files over Cox files.
5. **Green.** Rerun the same test and adjacent tests (`<name>-green.log` or `-after.log`). Never record a pass you did not observe; keep the exit status with the log.
6. Run the checks in section 6 for the touched packages.
7. Commit (section 8) and fill the ledger row.

Workers in a lane follow the same steps and return a result per SHA: `{sha, decision, reason, paths, checks}` with the concrete exit status of each check. The lead verifies each result, reconciles cross-area commits and runs the combined checks.

The 12-15 r2 round gave each lane worker its own worktree and branch (`cox/port-<MMDD>-<lane>`) created from the round's integration branch, with a shared instruction file in the scratch directory. The lead cherry-picked each finished lane with `git cherry-pick <cox-base>..<lane-branch>` and resolved the rare conflicts against upstream's final form (two lanes touching `WorkspaceFolders.ts`). Because cherry-picks change SHAs, `cox_changes` is filled after integration by matching each `port(t3): <subject>` on the integration branch to its upstream subject, plus any `fix(port)` prerequisite named in the worker's result. Put commits that share a file in one lane, as `terminal-links.ts` and `markdown-clipboard.ts` were, so integration stays mechanical.

The December 17 round ran 25 lanes, eight at a time, and started each new lane from the integration head at that moment so it saw the lanes already integrated. Each lane is then cherry-picked with its own start commit as the base (`git cherry-pick <lane-base>..<lane-branch>`), not the round's Cox base; record the base when the lane worktree is created. Further lessons from that round:

- Almost every lane appends to the end of `apps/web/src/i18n/en.ts` and `zh.ts`. Resolve those conflicts by keeping both sides, then run `pnpm --filter @t3tools/web exec tsc --noEmit`, which rejects a duplicated key.
- Import lists and files reworked by two lanes (`Migrations.ts` made lazy while new migrations were added, `GitVcsDriver.ts` index checksums, `Sidebar.tsx` search) need a manual merge to upstream's final form, followed by the focused tests of both lanes.
- Give each worker its own helper directory, such as `/tmp/opencode/<lane>-lane/`. Workers sharing `/tmp/opencode` overwrote each other's scripts.
- A worker's deferral that only waits for another lane (a helper or contract that lane adds) goes to the lead or to a later lane once the prerequisite is integrated. Four of seven deferrals were closed that way.
- Lane-end checks cover only the files a lane touched. Two integration regressions (a React Compiler coverage failure and a regenerated HTML preview bootstrap that broke server HTML render tests) and one stale `agentContextBudget.json` were found only by the full server and Web suites, so run them before the ledger is final.

## 6. Checks

Per commit or small batch:

- Focused tests from the repository root: `pnpm exec vp test run <test files>`. The root config runs only the projects that own the named files. Web browser tests: `pnpm --filter @t3tools/web exec vp test run --project browser <files>`.
- Typecheck of each touched package: `pnpm --filter <package> typecheck`, and `pnpm --filter @t3tools/web exec tsc --noEmit` for the Web app.
- `pnpm exec vp fmt <files>` and `pnpm exec vp lint <files>`.

Per round, before the ledger is final, run the local gates `pnpm lint` and `pnpm fmt:check` (no workflow runs them) and what CI runs. From `.github/workflows/ci.yml`:

- `pnpm typecheck`, `pnpm test`, `pnpm exec vp test run --project root packages`, `pnpm --filter @t3tools/client-runtime test`.
- Server: `pnpm --filter cox exec vp test run`. Web: `pnpm --filter @t3tools/web exec vp test run --project unit --project browser`.
- `pnpm build`, `pnpm release:pack`, `pnpm test:smoke` and `pnpm test:dev-smoke`, which matter most when server startup, authentication or packaging changed.
- Mobile: `pnpm --filter @cox/mobile typecheck`, `pnpm mobile:test`, `pnpm mobile:build`, `pnpm --filter @cox/mobile verify:package`, `pnpm mobile:smoke`.
- The `native-omo` and `native-omp` jobs when those providers changed, and `pnpm desktop:test` (`.github/workflows/desktop.yml`) when desktop code changed.

A change to a provider's capabilities or steering also needs that provider's recorded replay suite (`apps/server/src/orchestration-v2/testkit/<Provider>ReplayFixtures.integration.test.ts`). Those fixtures are recorded from live sessions, so a port that changes the provider protocol cannot be checked by rewriting them; on 12-15 r2 the Grok steering port passed its unit and policy tests and then hung `message_steering/grok`, and was reverted.

`pnpm build` compiles `native/protocol-bridge` with Go and copies the Go standard library `LICENSE` from `go env GOROOT`, both run inside `native/protocol-bridge`. The bridge's `go.mod` requires Go 1.27.3, so with the default `GOTOOLCHAIN=auto` an older system Go (such as Ubuntu's `golang-1.26`, which also keeps its `LICENSE` under `/usr/share/doc`) selects the 1.27.3 toolchain automatically and the license comes from that toolchain; no manual `GOTOOLCHAIN` or `GOPROXY` setting is needed. Run the server suite after a successful build: `ModelServiceGateway.test.ts` starts the built bridge and fails all 67 cases without it.

Under load the Web browser suite can fail without a failing assertion: a test file reports "Failed to fetch dynamically imported module" or "Cannot connect to the iframe". Rerun only those files, alone or in small batches, keep both logs and record the rerun in the README. The `acp_elicitation/acpRegistry` replay case and some `GitVcsDriverCore.test.ts` cases (Git exit 128) also failed intermittently under a load average of 6 to 8 on December 17 and passed on rerun.

A port that changes an MCP tool's description or parameters changes `apps/server/src/provider/agentContextBudget.json`; update it after checking the change, as `AgentContextBudget.test.ts` asks.

Full suites catch what focused checks miss. On December 10 the full package run found four failures across three files after all focused checks had passed, and the full server suite reported 22 failures that the lane checks had not caught. Record the totals in the README. Native checks that cannot run on the host (Windows, macOS, iOS, authenticated providers) are listed as unverified, and the commit stays `pending-verification` if the check is required.

## 7. Ledger

Create `docs/upstream-audit-YYYY-MM-DD/`. A second round on the same day takes a suffix (`2026-12-07-r2`).

`commits.tsv`, tab-separated, one row per commit, oldest first as in the skeleton `plan` writes. `verify` does not check row order; the 12-13 ledger is newest first. Use these columns, which the 12-12 to 12-15 ledgers use; earlier ledgers have other headers, which the sync record names per round through `shaColumn` and `dispositionColumn`:

| Column            | Content                                                          |
| ----------------- | ---------------------------------------------------------------- |
| `upstream_sha`    | Full 40-character SHA                                            |
| `decision`        | One value from section 4                                         |
| `subject`         | Upstream subject unchanged                                       |
| `rationale`       | Specific reason; for exclusions the absent path or scope rule    |
| `cox_changes`     | Cox commit short SHAs, comma-separated, or `-`                   |
| `reference_paths` | Cox files implementing the change, or the upstream area reviewed |

Carried open items get rows too, with their final decision. Values must not contain tabs or newlines.

`cox-commits.tsv`: `cox_sha`, `subject`, `files` for each Cox commit of the round.

`README.md` states the range as `base..head`, the Cox base commit, the commit and merge counts, a count per decision, carried items, the Cox boundaries preserved, acceptance with real numbers, and what remains unverified. The [December 13](upstream-audit-2026-12-13/README.md) and [December 15](upstream-audit-2026-12-15/README.md) READMEs are good models.

## 8. Commits

- One commit per upstream SHA: `port(t3): <upstream subject>`, the subject unchanged including `(#PR)`. The December 13 round produced 207 such commits.
- Follow-up fixes found during integration: `fix(port): <what>` (for example `fix(port): back ported history reads with Cox tables and indexes`).
- A port that fails integration is reverted with `git revert`, giving `Revert "port(t3): …"`, and its ledger row becomes `excluded` with the reason. December 13 reverted 13 ports this way.
- The December 14 and 15 rounds grouped ports into a few area commits (`feat(server): …`). Use that only when `cox_changes` still maps every SHA to the commit that carries it.
- Ledger commit, usually `docs: record the T3 upstream audit through <head, 10 characters>` (12-13, 12-14); 12-15 used `docs: record the 266-commit upstream audit through 22ebdc041e`.

## 9. Close the round

1. Append the round to `docs/upstream-sync.json`: `date`, `base`, `head`, `ledger`, `shaColumn` (`upstream_sha`), `dispositionColumn` (`decision`).
2. Set `syncedThrough` to the round's head.
3. Update `open`: remove items the round closed and add every `deferred` or `pending-verification` row, with `sha`, `disposition`, `ledger` and `subject`.
4. Run `node scripts/upstream-port.ts verify` until it prints `OK`.
5. Point the "Latest audit" line of [UPSTREAM_PORTING.md](../UPSTREAM_PORTING.md) at the new README.
6. Remove owned worktrees, temporary clones and scratch indexes. Keep the scratch evidence until the user no longer needs it.

## Sync record format

```json
{
  "upstream": {
    "remote": "upstream",
    "url": "https://github.com/pingdotgg/t3code.git",
    "branch": "main"
  },
  "forkPoint": "<first round base>",
  "syncedThrough": "<last round head>",
  "rounds": [
    {
      "date": "2026-12-15",
      "base": "…",
      "head": "…",
      "ledger": "docs/upstream-audit-2026-12-15/commits.tsv",
      "shaColumn": "upstream_sha",
      "dispositionColumn": "decision"
    }
  ],
  "open": [{ "sha": "…", "disposition": "deferred", "ledger": "…", "subject": "…" }]
}
```

The chain starts at the [November 20 fork audit](upstream-audit-2026-11-20/README.md), which dispositioned all 3,911 commits from the fork point `79f1fadfc602` to `d26066000d31` and supersedes the earlier November rounds as the base. Its one deferred commit and four implemented-but-unverified commits stayed open until the [December 15 r2](upstream-audit-2026-12-15-r2/README.md) round carried and closed them.
