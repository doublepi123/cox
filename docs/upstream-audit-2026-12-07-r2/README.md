# Cox Upstream T3 Audit Ledger — 2026-12-07 (Round 2)

## Scope & Summary

- **Upstream Repository**: `pingdotgg/t3code` (`upstream/main`)
- **Audited Range**: `69cff07beb7f80633a260c07ee71d69f088806c2..9e6c4996610c8df359b47cdd8a6ff7fa797bf348`
- **Reachable Commits**: **171** total (**171** non-merge commits, **0** merge commits)
- **Cox Baseline**: `b15472978ba001b76c8771ccf216c33b2c49e587` (`Cox v0.2.73`)
- **Disposition Summary**:
  - **Ported**: **123** commits (including Cox-adapted boundary & bilingual `en.ts`/`zh.ts` integrations, plus `vite-plus@1.9.0` / `@vitest/browser@5.1.2` / `oxc-transform-react@~0.156.0`)
  - **Excluded**: **48** commits (upstream-only `apps/mobile-nitro`, Expo `apps/mobile`, T3 Cloud/Relay `infra/relay` & `apps/server/src/relay|cloud`, `IssueTracker`, `ThreadWorkspaceDialog`, `infra/task-cache`, `scripts/scenarios/*.e2e.ts`, `scripts/metrics/web/*`, `knip`, and `Node 26.14.0` / `pnpm 12.26.0` engine locks that conflict with Cox's `Node 26.12.1` + `pnpm@12.14.0` toolchain)
  - **Uncovered / Deferred**: **0** commits (**100% SHA-for-SHA coverage**)

## Preserved Cox Boundaries & Invariants

1. **Desktop & Mobile Shells**: Preserved `@cox/desktop` (loopback-only owned backend + HTTPS remote connections without privileged Electron `desktopBridge` renderer IPC) and `@cox/mobile` (Capacitor pure-remote client + standalone `CoCode`).
2. **Authentication & Security**: Preserved loopback default binding, `COX_AUTH_PASSWORD` requirements for non-loopback addresses, WebSocket origin checks, and `~/.cox` / `.cox` state isolation.
3. **Runtime & Toolchain**: Preserved Effect `4.1.6` patches, `Node 26.12.1`, `pnpm@12.14.0`, Go `1.27.3` protocol converter, OMO/OMP/Cursor/DSH/ModelService integrations, and raw non-UTF-8 workspace search handling (`readRawLinesForMatches` + `confirmedLines`).
4. **Localization**: Adapted all newly ported Web UI copy from upstream `gt-react` to Cox's `useTranslation()` / `translate()` runtime with matching `apps/web/src/i18n/{en,zh}.ts` entries.

## Ledger Files

- `commits.tsv`: SHA-for-SHA disposition (`ported` / `excluded`) and concrete rationale for all 171 upstream commits in `69cff07beb7f80633a260c07ee71d69f088806c2..9e6c4996610c8df359b47cdd8a6ff7fa797bf348`.
- `cox-commits.tsv`: Atomic Cox commit list produced on `main` for this release cycle.
