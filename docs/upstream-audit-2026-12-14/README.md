# Cox upstream audit, 2026-12-14

Compared `0dc4bf05b45511b996a4708811998c0af7bc2b6a..1ad44f70205a48b0396ac51295edd6025fdc1a3f` from T3 with Cox `71d5a78b8aaa2ba5ad9ed4c99d5cd1ab2de05927` in an independent clone. The reachable range contains 461 commits, including zero merges.

[Commit decisions](commits.tsv) list 140 ports, 208 Cox adaptations, 5 existing equivalents and 108 exclusions. Each decision covers the final behavior of the commit across modules. For changes touching multiple platforms the recorded paths are representative of the Cox implementation. [Local commits](cox-commits.tsv) identify the corresponding code changes.

The upstream question layout and per-account quota display were reverted within the range. Cox keeps its independent desktop startup window, remote mobile WebView, authentication boundaries and provider test infrastructure. The upstream mobile, relay, account and multi-machine features without Cox counterparts are identified in the ledger.

## Acceptance

- A clean database reaches migration 127 and can reopen through the production SQLite reader. The reader caches column metadata with its prepared statement.
- Switching between accounts sharing a native history preserves the provider thread ID, including when the next turn is queued. A separate home creates a handoff. Stopping a run leaves its promoted follow-up alive.
- The archive search finds an unmounted row among 1,000 entries, reports a miss and restores the original list after clearing. Image annotation keeps its cancel action accessible. Both sidebar layouts keep the wake menu under the pointer.
- The isolated client opens a local project draft, gates Labs on first use and opens the task editor at phone width. No provider turn is needed for these checks.
