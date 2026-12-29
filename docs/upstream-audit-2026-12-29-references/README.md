# References lane audit, 2026-12-29

Scope: `references` (OpenChamber, Codex, Ghostty, Ionic, anti-slop, enfect,
CoCode references). Baseline: `c811e4fccd03f2dde48bf4d8144b8a2a9e508c2a`.
Toolchain: Node `v26.15.1`, pnpm `12.14.0`, Zig `0.17.0`.

## Coverage decisions

| ID                       | Source                            | Target                                     | Decision    | Implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------- | ------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openchamber-knowledge`  | `head openchamber/openchamber`    | `39b3bfa64cb8a92a48186c26ebb1e2e6e6b72bd7` | `adopt`     | Cox is an independent MIT-referenced implementation; missing/new project knowledge now defaults `memoryEnabled: false` (saved settings preserved). `memoryEnabled` and `toolsEnabled` remain separate persisted switches. Knowledge reads require a private thread in a registered project and are allowed in read-only/plan sessions; writes additionally require full-access/default mode, and RPC filesystem writes require `AuthFilesystemWriteScope`. Agents cannot change settings, pins or plan sharing; stale revisions and local/repository conflicts fail closed. Capture and maintenance stay off by default. Docs and tests updated; no OpenChamber code copied. |
| `openchamber-workflows`  | `head openchamber/openchamber`    | `39b3bfa64cb8a92a48186c26ebb1e2e6e6b72bd7` | `unchanged` | Workflows remain default off (`workflowsEnabled` false), loading/running refuses while off, project definitions stay in `.cox/workflows` with approval/fingerprint checks, and `upstream-port` stays manual/studio only with no schedules or triggers. No `.openchamber` or `upstream-watch` edits.                                                                                                                                                                                                                                                                                                                                                                          |
| `codex-desktop-control`  | `head openai/codex`               | `cfbdbdcc4a6308425c91e70d30fca332f1bdd530` | `adopt`     | Kept generator pin `687a119f0fcaace47e1f1abcc77cec6c813fd6da`; restored generated-file preludes/upstream refs and modification notices; published complete pinned Apache-2.0 LICENSE and NOTICE (OpenAI Codex + Ratatui) in package notices and server/web manifests; added method-count assertions (107/1/10/85) and attribution tests. Runtime integrity, `--version` activation and user-authorized elicitation tests pass; no credentials, paid turns or native support claims.                                                                                                                                                                                          |
| `ghostty-vt`             | `head ghostty-org/ghostty`        | `3aec13b768d95ee3c3079915834fcde5d5fc0d21` | `adopt`     | Synced all eight mismatched headers to pinned revision `573c4a21e02311ae87844af26b6a7a179f82858e`; pinned Zig `0.17.0` and version `1.0.2+<revision>`, rebuilt wasm reproducibly; published Ghostty MIT plus uucode MIT/Unicode/Bjoern Hoehrmann and all inherited wcwidth/utf8proc texts, with conservative union-linked Highway/simdutf/translate_c/Wuffs grants explicitly marked excluded from this freestanding wasm and aro build-only.                                                                                                                                                                                                                                |
| `ionic-keyboard-assist`  | `head ionic-team/ionic-framework` | `ed65c196c337367491f4221f028f0923d6e896b4` | `unchanged` | Existing attributed MIT helper adaptation (Ionic + Drifty notice) remains intact; no copied framework code or native support claim.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `anti-slop-effect-rules` | `head K-Mistele/anti-slop`        | `82550e3682368fc31b4490c3891f6c6c8e07436c` | `unchanged` | Local independent retry classifier preserved (`no-unbounded-retry.ts` SHA-256 `13387bb1dc3d2185291b4b268c4048538b39b4256df2a5fa91fffe2a92f2505f`); anti-slop MIT notice retained; cevr is historical evidence only.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `enfect-effect-plugins`  | `head mpsuesser/enfect`           | `bda449f0fd051fb977378e3bdf617319fb7abcb8` | `adopt`     | Added the full enfect MIT grant and `Copyright (c) 2026 Marc Suesser`, source URL and the verification-reference commit (explicitly not the original adaptation revision) to `oxlint-plugin-t3code/THIRD_PARTY_NOTICES.md`; added notice regression tests; lint-only boundary unchanged.                                                                                                                                                                                                                                                                                                                                                                                     |
| `cocode-interop`         | `head doublepi123/co_code`        | `12aec5455a8629e3c7b5a0db64584e000349f0ca` | `unchanged` | CoCode untouched; distinct app id, fail-closed profile policy, environment pinning, cookie handoff, Cloudflare/download barriers and shell capability detection remain unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

The eight entries were recorded in `docs/upstreams.json` `capabilityReviews`
with the six required fields; existing reviews were preserved.

## License and attribution changes

- OpenChamber knowledge: independent Cox behavior, MIT attribution to Bohdan
  Triapitsyn; memory now off by default for new/missing projects while stored
  choices remain respected. State remains under `stateDir/knowledge` (`~/.cox`).
- Codex: verbatim Apache-2.0 LICENSE and NOTICE (OpenAI Codex and Ratatui MIT)
  are in `packages/effect-codex-app-server/THIRD_PARTY_LICENSES/`; notices and
  generated prelude identify pin `687a119f0fcaace47e1f1abcc77cec6c813fd6da`
  (workspace `0.159.0`) and local modifications, without claiming absent T3
  fields. Codex notices are included for server and web bundles.
- Ghostty: vendored revision `573c4a21e02311ae87844af26b6a7a179f82858e`; all 36
  headers match the upstream blobs. Notice files include Ghostty MIT (`LICENSE`),
  uucode MIT/Unicode V3/Bjoern Hoehrmann plus all inherited wcwidth/utf8proc
  texts, and the complete available grants for union-linked Highway, simdutf,
  translate_c and Wuffs. The notice distinguishes uucode as linked in the
  freestanding wasm, the other four as excluded from this wasm build, and aro
  as build-only.
- enfect: full MIT text and copyright are in
  `oxlint-plugin-t3code/THIRD_PARTY_NOTICES.md`; the pinned commit is labeled a
  rule/license verification reference, not the original adaptation revision.
  anti-slop MIT remains; no cevr code was imported or distributed.

## Ghostty WASM reproducible build

`apps/web/scripts/build-libghostty-wasm.sh` pins Zig `0.17.0` and passes
`-Dlib-version-string=1.0.2+<full revision>`. A clean source copy with isolated
HOME/local cache and package-archive-only global cache built the same artifacts:

| Artifact                 | Size (bytes) | SHA-256                                                            | Clean build matches |
| ------------------------ | ------------ | ------------------------------------------------------------------ | ------------------- |
| `ghostty-vt.wasm`        | 910987       | `e2fc5ee05d5a839de4c9498561aee468d65b1bc0b6b37e666f30351af6f1811e` | yes                 |
| `ghostty-write-pty.wasm` | 137          | `5e94c2a7dc393cab0b43be85db31a81bf2d4a3aeebb656cadf779db8447f565d` | yes                 |

Embedded build info reports `commit=573c4a21e02311ae87844af26b6a7a179f82858e`
and `library_version=1.0.2+573c4a21e02311ae87844af26b6a7a179f82858e`.

## Verification

- Project knowledge/memory tests: 8 files, 118 passed (including
  `ProjectKnowledge.test.ts`, `knowledgeContext.test.ts`, maintenance, capture,
  memory agent, MCP handlers and RPC authorization) and
  `ProviderTurnStartService.test.ts` 90 passed after removing the default
  memory-off `SAVE_MEMORY` expectation.
- Codex: `packages/effect-codex-app-server` 6 files, 78 passed including
  method-count assertions 107/1/10/85 (counts only; full names remain pinned in
  the generated source), plus typecheck; provider integrity/activation/elicitation
  tests 6 files, 130 passed.
- Ghostty unit tests: 4 files, 164 passed (`runtimeAbi`, `core`, `surface`,
  `keyCodes`); web `tsc --noEmit` passed. Browser tests
  `renderer.browser.test.ts` and `ThreadTerminalDrawer.browser.test.tsx`
  passed (27 tests, Chromium) through `port_test`; archive
  `lanes/references/test-results/port-nID67veZ` (no terminal PNGs were produced).
- Third-party manifest tests: 21 passed, covering full pinned Codex server/web
  notices and all Ghostty grants/exclusions.
- Oxlint plugin: 29 files, 361 passed including `prefer-redacted-config`,
  `require-error-cause` and `no-unbounded-retry`, plus typecheck.
- Full snapshot-derived changed text-file `vp fmt --check` (24 files including
  untracked audit README, notices and tests) and touched TS `vp lint` passed.

## Platform gaps

- Linux x64 only; macOS, Windows and other architectures were not exercised.
- Codex tests use fixtures/integrity/provider paths; no credentials, paid model
  turns or live Codex auth were used, and no native Codex support is claimed.
- Browser evidence is headless Chromium on Linux; no native terminal build or
  native support claim is made.
- Ghostty build used Linux x64 Zig `0.17.0`; wasm is target-independent but only
  the Linux host build was run.
