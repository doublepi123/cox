# Upstream T3 Audit & Port Ledger (2026-12-09)

- **Upstream Range**: `d01bf6e2ae7e71ff0ba0de1d0b5b721d78e83f9f..590b24ce4dd309d8a2711f0da2fe1fa88aa3ba50`
- **Total Upstream Commits**: 293 (0 merge commits)
- **Ported / Adapted**: 215
- **Excluded**: 78
- **Missing / Extra**: 0 / 0
- **Cox Base Before Port**: `6931b98597f309a324238d4b25c4f7abe4178477` (Cox v0.2.82)

## Summary

- Preserved all Cox v0.2.81–v0.2.82 features: Antigravity model-services gateway binding & Gemini normalization (`7914cd846f`), provider reconfigure active-turn drain (`6d99f3eb3a`), OMO paused-turn convergence (`9e398f1786`), model-services stream recovery (`81098d93f8`, `66d7ce07c3`), touch Cite toolbar (`c2b8edc6d7`), local/password auth boundaries, Effect 4.1.6 patch, and Cox bilingual `en.ts`/`zh.ts`.
- Excluded upstream-only or boundary-conflicting subsystems with commit-level rationales in `commits.tsv`: Expo/Nitro mobile shells, T3 Connect, T3 Relay, cross-machine peer handoff/mentions, WSL, IssueTracker, Read Aloud / local dictation, GuestLink, Simlock/DeviceHost, Electron custom desktop window/SSH/popout shell, absent Cursor Origin / TanStack Source drivers, and upstream CI/marketing/evals.
