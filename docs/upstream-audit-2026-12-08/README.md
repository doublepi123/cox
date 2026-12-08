# Cox Upstream T3 Audit Ledger — 2026-12-08

## Scope & Summary

- **Upstream Repository**: `pingdotgg/t3code` (`upstream/main`)
- **Audited Range**: `9e6c4996610c8df359b47cdd8a6ff7fa797bf348..d01bf6e2ae7e71ff0ba0de1d0b5b721d78e83f9f`
- **Reachable Commits**: **175** total (**175** non-merge commits, **0** merge commits)
- **Cox Baseline**: `5350dcdd7a0e5a39bfd1fbc964ec489a15b401cc` (`Cox v0.2.79`)
- **Disposition Summary**:
  - **Ported**: **101** commits (including Cox-adapted file relocations and bilingual `en.ts`/`zh.ts` integrations)
  - **Excluded**: **74** commits (upstream-only `apps/mobile-nitro`, Expo `apps/mobile`, T3 Cloud/Relay/T3 Connect `#51174`, cross-machine peer handoff `apps/server/src/peer/*`, EXPERIMENTAL cross-machine thread grouping `#51000`, `packages/tailscale`, `IssueTracker` / `AzureDevOpsIssueTracker`, Electron custom frontend `#51214` & BrowserView preview manager, Read Aloud TTS, `evals/*`, and T3 `v0.1.15` / nightly CI scripts)
  - **Uncovered / Deferred**: **0** commits (**100% SHA-for-SHA coverage**)

## Preserved Cox Boundaries & Invariants

1. **Cox v0.2.75–v0.2.78 Features**: Preserved OMO native session history/branch switching/edit-from-here/HTML export, OMO automatic role routing & OmO Desktop-style routing settings, model-service grouping & OMO profile target display in the model picker, CoCode phone-control thread state relay & activity coalescing, and Codex sandbox network/auto-compact, OpenCode default models, and global agent proxy settings.
2. **Desktop, Mobile & Auth Boundaries**: Preserved `@cox/desktop`, `@cox/mobile` (Capacitor) + `CoCode`, loopback default binding, `COX_AUTH_PASSWORD` requirements, WebSocket origin checks, and `~/.cox` / `.cox` state isolation; excluded WSL, T3 Connect, Relay, and multi-server aggregation.
3. **Runtime & Toolchain**: Preserved Effect `4.1.6` patches, `Node 26.12.1`, `pnpm@12.14.0`, Go `1.27.3` protocol converter, raw non-UTF-8 workspace search handling, and bilingual `en.ts` / `zh.ts` localization.

## Ledger Files

- `commits.tsv`: SHA-for-SHA disposition (`ported` / `excluded`) and concrete rationale for all 175 upstream commits in `9e6c4996610c8df359b47cdd8a6ff7fa797bf348..d01bf6e2ae7e71ff0ba0de1d0b5b721d78e83f9f`.
- `cox-commits.tsv`: Atomic Cox commit list produced on `main` for this release cycle.
