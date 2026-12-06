# T3 upstream audit, December 5, 2026

The audit covers all 249 Git commits reachable from `0667e88b047a546ec605a3e7b997292d546b8821` and not from `f12f15315505db23a5d1404c69f36075a6820aa6`. The Git range has zero merge commits. Each of the 249 unique SHAs has a final disposition in [commits.tsv](commits.tsv). [cox-commits.tsv](cox-commits.tsv) lists the Cox integration commits merged with `origin/main` (`v0.2.68`, `99aefa3d76`).

| Disposition | Count |
| ----------- | ----: |
| ported      |   210 |
| excluded    |    39 |

Ports preserve Cox's native desktop shell (including `<LocalServiceUpdates />` and `<DesktopUpdates />`), mobile wrapper, Cox i18n (`useTranslation` / `en.ts` / `zh.ts`), Effect 4.1.6 patch surface, Cox model-service routing, OmO Native P0–P2 runtime/subagent/workflow/memory features and provider runtime updates from `v0.2.66`–`v0.2.68`, and local-only / password-authenticated connection boundaries. Excluded upstream-only subsystems remain unported by policy: WSL integration (deferred by maintainer), T3 Connect / ManagedRelay / cloud service launcher, mobile-nitro / Expo mobile / upstream Electron shell internals, Speech/Voice, Peer Links, ManagedPolicy, TanStack Source provider package, marketing site, upstream CI workflows, and upstream's bulk 21k test deletion commit `c4c0b716c2` (excluded to preserve Cox regression coverage).
