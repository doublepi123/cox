# T3 upstream audit for Cox 0.2.90

The range is `efa3785f19c09079f0a483593ad175928e130a1a..bf03d61ac9edca612eec2edef1a6bb3bfa4b8e3a`. Cox started at `e123974a8de382b0592aea7b6a9aab04d903af5c` and integrated main through `ecd469fa59f57d4f97c89a84abfcebc6d9cb74f1` in an isolated checkout. The original working directory was left in place.

Git lists 314 commits including zero merges. All 314 SHA values appear once in [commits.tsv](commits.tsv), in reverse rev-list order. There are 233 adaptations, 2 existing equivalents and 79 exclusions. [cox-commits.tsv](cox-commits.tsv) identifies the local implementation and integration commits. References point to the files and commits to inspect. A shared file does not imply that all upstream interfaces were adopted.

Adaptations cover local provider lifecycles, compaction, MCP, worktrees, pull requests, file previews, chat, shortcuts and the terminal. The audit excludes T3 service management, linked machines, the separate native mobile stacks, upstream-only voice services and test removals. Cox keeps its own authentication, desktop and Capacitor clients.

## Focused checks

- Select an assistant message after assigning chat.citeSelection. Chromium verified one citation with toolbar focus and with composer focus. The menu tests checked open-thread labels and read-only actions.
- Replaying a refused Pi launch previously timed out waiting for completion. The same test now observes a failed task and turn item with the original provider message. Projection tests cover both MCP and provider children.
- Adapter replays cover Claude compaction at a safe turn boundary and Codex WAV delivery for one supported file, multiple files and unavailable audio support. They run with Cox's own services and temporary files.
- Markdown tests cover visible angle brackets and math. The context budget includes Cox appearance guidance. Usage tests distinguish positive sub-minute durations from zero.
