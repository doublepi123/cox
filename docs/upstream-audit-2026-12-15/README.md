# Cox upstream audit, 2026-12-15

Compared the T3 range `1ad44f70205a48b0396ac51295edd6025fdc1a3f..22ebdc041ec59c89c5580ce735a508b3bc1936b4` against Cox `2c5eed3a4faad3aee579fefaf3c5af38ca41801e` in an independent clone. All 266 reachable commits have one decision each. The range contains no merges.

[Commit decisions](commits.tsv) record 42 direct ports, 138 adaptations, 5 existing equivalents and 81 exclusions. [Local commits](cox-commits.tsv) map the applicable changes to 321 files in three commits. Reference paths identify the implementation or the upstream area reviewed for an exclusion.

Cox retains its local server, direct HTTPS desktop connection and remote Capacitor client. The upstream account, relay, linked-machine and native Nitro applications remain outside this product. Cox also keeps its own release and update lifecycle, including backups, rollback and consent before client replacement.

## Acceptance

- The server suite passed 10,264 tests with 23 skipped. It covers migrations through 130, shared worktree settlement, schedule recovery, concurrent project deletion, provider updates and browser input handling.
- The Web unit and Chromium suites passed all 9,439 tests. They cover recent-thread switching, keyboard focus, attachment upload recovery, Markdown list editing, file previews and changes of the checked-out commit.
- Client runtime tests passed all 2,419 cases. The Windows job replay checks worker ownership and release. The iPad editor scenarios use a simulated hardware keyboard. Antigravity metadata tests cover version gating and gateway tool restrictions.
- Isolated production and development startup checks exercised local authentication, WebSocket origin validation, the projects API and the development proxy.
