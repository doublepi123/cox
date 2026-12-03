# T3 upstream audit, December 3, 2026

The audit covers all 671 Git commits reachable from `8ec642501003cc36b0f750ce7311242f904a9802` and not from `028da988b69c39ee4d5a7f2c8d06abf7a8c7cfb2`, together with 100 carried candidates from the prior audit. The Git range has zero merge commits. Each of the 771 unique SHAs has a final disposition in [commits.tsv](commits.tsv). [cox-commits.tsv](cox-commits.tsv) lists the Cox commits against `a94561e20c6970d0baef385905ab5e1fd586cae1`.

| Disposition                     | Count |
| ------------------------------- | ----: |
| excluded                        |    56 |
| ported                          |   661 |
| equivalent                      |    10 |
| ported_with_verified_exclusions |     7 |
| already_present_verified        |    12 |
| excluded_verified               |    21 |
| ported_with_exclusion           |     4 |

Ports preserve Cox's native desktop shell, mobile wrapper, Web/server contracts, provider identities, and configured connection boundaries. The upstream WSL integration is deferred at the maintainer's request.

Optional WinFsp and physical Windows drag-and-drop checks require native hardware. The Windows client-only bootstrap timeout remains a separate open issue. The HTML palette is verified at the browser protocol entry point. Five optional live Chromium HTML checks remain unverified locally because AppArmor blocks Chromium's sandbox on the test host.
