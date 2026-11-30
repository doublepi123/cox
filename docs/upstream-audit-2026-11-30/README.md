# T3 upstream review, 2026-11-30

The review covers `63867d1ec8cf65ad174c456a7ea6f12086c46950..028da988b69c39ee4d5a7f2c8d06abf7a8c7cfb2`
in T3 Code. The Cox starting point was `e3b6f312bb03c19a5bf5e3ef9b34e73f083dbe1e`
(Cox 0.2.52). The release also incorporates the newer Cox main at `43ab263b`.

| Disposition       | Count |
| ----------------- | ----: |
| Ported            |   144 |
| Equivalent in Cox |     1 |
| Excluded          |    94 |
| Deferred          |   100 |
| Total             |   339 |

The [commit ledger](commits.tsv) records the complete range in Git order, the Cox commit when
there is a port, and the decision for each upstream change. Ports preserve relevant behavior rather
than importing every hunk. Follow-up test and formatting commits can be separate.

Key changes include Codex cache isolation, worktree retry and queue reconciliation, interrupted
provider output handling, Alpine ACP packaging, terminal startup and eviction, SCM and scheduler
reliability, and Web accessibility, search, previews, and queued messages.

The T3 cloud account, peer handoff and relay, upstream Expo app, and unrelated distribution
machinery remain outside Cox's scope. Deferred entries identify divergent implementations,
missing prerequisites, or behavior that needs targeted tests before adapting it. For example,
the long-conversation SQL optimization uses a context-query path Cox does not share, and the
tool preview change spans new authorization, protocol, and rendering behavior.
