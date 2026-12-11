# T3 upstream port audit, 2026-12-11

- **Upstream Range**: `6d1ccfd173d10703c8376164c7476f6ac89af83d..efa3785f19c09079f0a483593ad175928e130a1a`
- **Total Upstream Commits**: 374 (0 merge commits)
- **Ported / Adapted**: 293
- **Equivalent in Cox**: 4
- **Excluded**: 77
- **Missing / Extra**: 0 / 0
- **Cox Base Before Port**: `f16bfd644ca9c8ac77f19d79396d95c7f47886b6` (origin/main after Cox v0.2.88)

## Summary

- Preserved all Cox-specific features and architecture boundaries: local/password authentication, WebSocket origin checks, Cox desktop/mobile shells, OMO/Antigravity/Grok/fx/model-services gateway, bilingual `en.ts`/`zh.ts`, and Effect 4.1.6 patch.
- Ported and adapted 293 applicable upstream improvements across shared packages, provider adapters, server orchestration/scheduling/Git/MCP, and Web UI (including streaming bracket math parser fix, Antigravity OAuth account-email usage gating, per-checkout manual/automatic Git pull serialization, operator-gated scheduled task scripts with `terminal:operate` enforcement and Migration 119, binary Git diff/checkpoint filtering, Story testing infrastructure and Effect/mock lint rules, terminal nested quoted-path link activation, Markdown clipboard fidelity, Settings search/icon/prompt-suggestions migration, and queued-edit question attachment capacity handling).
- Excluded upstream-only or boundary-conflicting changes with per-SHA rationales in `commits.tsv`: Expo/Nitro mobile shells, T3 Connect cloud auth/feedback, relay/Hyperdrive infrastructure, linked peer machines, and desktop Electron PreviewManager internals.
