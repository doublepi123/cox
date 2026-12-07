# T3 upstream audit, December 7, 2026

The audit covers all 294 Git commits reachable from `69cff07beb7f80633a260c07ee71d69f088806c2` and not from `0667e88b047a546ec605a3e7b997292d546b8821`. The Git range has zero merge commits. Each of the 294 unique SHAs has a final disposition in [commits.tsv](commits.tsv). [cox-commits.tsv](cox-commits.tsv) lists the Cox integration commits on top of `Cox 0.2.72` (`80fd446147`).

| Disposition | Count |
| ----------- | ----: |
| ported      |   187 |
| excluded    |   107 |

Ports include the upstream `[NBR]` wire-efficiency and cold-open optimizations (batched WebSocket ACKs and suppressed active-traffic pings, HTTP zstd compression and conditional ETag/304 responses, sparse `ServerConfig` and provider delta broadcasts, `ShellChangeLog` shell wire deltas, preview-compacted turn-item bodies, deferred folded turns behind `Worked-for` anchors, incremental terminal attach and output coalescing, gated diff fetches, plain-typing keydown fast path, and launch/idle-wake reductions), SQLite migrations `115_WorkflowRunResultPreviews`, `116_DropCommandReceiptSequenceIndex`, and `117_StripStoredToolOutputImageBytes`, `Ctrl+Enter` Send now with inline keycaps, first-line indentation preservation, scroll history prefetch, exact-phrase palette search ranking, and expanded Git/PR/file-preview fixes.

Ports preserve Cox's native desktop shell (including `<LocalServiceUpdates />` and `<DesktopUpdates />`, plus symlinked SQLite + WAL/SHM backup protection), Capacitor/CoCode mobile wrapper, single-route `EnvironmentSupervisor` with 500ms mobile-resume socket replacement, `hasCustomTitle` project grouping, Cox i18n (`useTranslation` / `en.ts` / `zh.ts`), Effect 4.1.6 patch surface, Cox model-service routing and OMO thinking-strength controls, OmO Native P0–P2 runtime/subagent/workflow/memory features, Codex per-thread `COX_THREAD_ID` stdio MCP env injection and removal reload, and local-only / password-authenticated connection boundaries. Excluded upstream-only subsystems remain unported by policy: WSL integration (deferred by maintainer), T3 Connect / Cloudflare relay / cross-device environment pinning & rename, peer thread handoff / `RemoteDelegation`, `mobile-nitro` / Expo mobile, Speech/Voice / `read-aloud`, Issue Tracker, Device Hub, upstream `WelcomePage` vendor CLI onboarding, marketing site, and upstream CI/release workflows.
