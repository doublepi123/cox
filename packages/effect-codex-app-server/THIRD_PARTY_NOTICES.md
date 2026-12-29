# OpenAI Codex App Server protocol notices

The generated protocol files in `packages/effect-codex-app-server/src/_generated/`
(`schema.gen.ts`, `meta.gen.ts`, and `namespaces.gen.ts`) are derived from the
OpenAI Codex App Server protocol at commit
`687a119f0fcaace47e1f1abcc77cec6c813fd6da` (Codex workspace version `0.159.0`).

Upstream source: https://github.com/openai/codex/tree/687a119f0fcaace47e1f1abcc77cec6c813fd6da

Upstream is licensed under the Apache License, Version 2.0. The complete
original upstream license is published verbatim in
`THIRD_PARTY_LICENSES/Codex-LICENSE.txt`, and the complete original upstream
NOTICE (including the OpenAI Codex and Ratatui attributions) is published
verbatim in `THIRD_PARTY_LICENSES/Codex-NOTICE.txt`.

## Modifications

The generated protocol files have been modified for Cox: Effect Schema
`Schema.suspend` wrappers defer schema initialization, local generator schema
overrides are retained, and package-local protocol schema adaptations are
preserved separately from the upstream generator pin. Each generated file
carries a modified-file notice and the upstream protocol reference in its
prelude. The generator pin and prelude live in
`packages/effect-codex-app-server/scripts/generate.ts`.
