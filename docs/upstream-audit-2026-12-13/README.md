# T3 upstream audit for Cox 0.2.91

The range is `bf03d61ac9edca612eec2edef1a6bb3bfa4b8e3a..0dc4bf05b45511b996a4708811998c0af7bc2b6a`. Cox started at `0df0d08f2a3845ae97ab47c75595be0cb1a4afdc` (v0.2.90) and integrated the batch in an isolated checkout. The shared working directory was left untouched.

Git lists 246 commits including zero merges. The commits were rebuilt locally from the GitHub API patches, and the rebuilt tree matched the upstream tree `af01dffdb824894e73e44a5df11fe4e6d4376bd9`. All 246 SHA values appear once in [commits.tsv](commits.tsv), in reverse rev-list order. There are 57 direct ports, 134 adaptations and 55 exclusions. [cox-commits.tsv](cox-commits.tsv) lists the Cox implementation, revert and integration commits.

Exclusions cover the native mobile apps, voice and read-aloud services, issue trackers, saved views and thread groups, linked machines, upstream database recovery infrastructure that Cox does not run, and refactors that would only rename across Cox-only adapters.

## Notable adaptations

- Ported history reads use Cox's `turn_items` table instead of the per-run count table Cox never created. The conversation paging index is Cox migration 121. Forced hints for recovery indexes Cox does not build were dropped, and the settled-thread page filters on `archived_at` so the active shell index applies.
- Fork shell counts (#54248) were re-implemented on Cox queries. Counts are byte-identical to the previous behaviour across v1 imports, rollbacks before and after the fork, deleted sources and multi-level fork chains.
- Storage cleanup keeps files inside uninitialized gitlinks and keeps untracked files when Git refuses a removal (#54312, #54304).
- Timeline resize pinning (#54784) uses LegendList 3.3.5's own end-follow state. The shrinking-question test from #54780 was not ported: it depends on LegendList 3.9 measurement order, and Cox stays on its patched 3.3.5.
- Upstream migration 136 became Cox migration 120. Tool messages keep Cox's note, MCP startup failures attribute their project, and Settings shows them.
- Storage cleanup, startup recovery and title generation needed production fixes after conflict resolution: a duplicate SQL terminator in subagent-result recovery, the running-title outbox limit, the gitlink listing, and the branch report from worktree creation.

## Focused checks

- ProjectionStore, persistence, shell stream and fork integration suites pass (197 tests), including the ported fork-count test that fails on the previous implementation and a byte-for-byte comparison of fork shell counts across 18 fixture threads.
- `storageCleanup.test.ts` passes 231/231, including uninitialized gitlinks, blocked removals and allocated-byte reporting.
- The server files that failed after integration pass together (24 files, 2047 tests), and `tsc` reports no errors for the server.
- `MessagesTimeline.browser.test.tsx` passes 93/93 on repeated runs, and the large-text preview test passes on repeated runs.
- `oxlint-plugin-t3code`'s `no-dom-test-environment` test needs `jsdom`, which is absent from both the v0.2.90 and current lockfiles; the test file is unchanged since v0.2.90, so this round did not introduce the failure.
