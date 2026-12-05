# T3 upstream audit, December 4, 2026

The audit covers all 552 Git commits reachable from `f12f15315505db23a5d1404c69f36075a6820aa6` and not from `8ec642501003cc36b0f750ce7311242f904a9802`. The Git range has zero merge commits. Each of the 552 unique SHAs has a final disposition in [commits.tsv](commits.tsv). [cox-commits.tsv](cox-commits.tsv) lists the Cox integration commits on top of `0544ebad3dbf1d73c47878fbdabc3e3960678c21`.

| Disposition              | Count |
| ------------------------ | ----: |
| ported                   |   447 |
| excluded                 |   102 |
| already_present_verified |     3 |

Ports preserve Cox's native desktop shell, mobile wrapper, Cox i18n (`useTranslation` / `en.ts` / `zh.ts`), Effect 4.1.6 patch surface, Cox model-service routing, and local-only / password-authenticated connection boundaries. Excluded upstream-only subsystems remain unported by policy: WSL integration (deferred by maintainer), T3 Connect / ManagedRelay / DPoP multi-route auth, Expo mobile / upstream Electron shell internals, Device Hub, Voice/Speech, Issue Tracker, Peer Links, ManagedPolicy, GuestPage, GitHubStarPrompt, ThreadWorkspaceDialog, and Blume docs site.
