# T3 upstream review, 2026-11-29

The review covers the T3 range `4bc38b1c5e0244664f0bfe52b4929b7f446ac917..63867d1ec8cf65ad174c456a7ea6f12086c46950`, 580 linear commits, ported onto Cox 0.2.50. Every commit is ported unless Cox has no use for the feature or the change contradicts a deliberate Cox modification.

| Disposition       | Count |
| ----------------- | ----: |
| Ported            |   474 |
| Equivalent in Cox |    13 |
| Excluded          |    93 |

[Commit ledger](commits.tsv) lists the range in Git order with the Cox commit for each port and the specific reason for each equivalent or excluded commit. Exclusions cover subsystems Cox does not ship: the upstream Expo mobile app, T3 Connect and the relay, saved remote environments and the SSH remote, the device hub and Simlock, voice, Jira and other issue trackers, the Electron preview host, the T3 service and update CLI, and upstream scenario scripts and vendored reference trees.

Follow-up fixes whose base feature was missing were rechecked against the integrated tree. The image annotation and host overload follow-ups were ported, and upstream `2dfc4a9c983ef732083bc3d2580a75cf7a677db0` (Azure DevOps CLI scope from checkout remotes), excluded in the 2026-11-20 review, is now ported together with its three follow-ups.

Effect moves to 4.1.6 and commands launch through its proxy process. Threads can carry their own MCP servers and skills with settings defaults, MCP servers reference environment variables instead of stored keys, and agents can add or switch a server for one project. The machine reports memory, disk and CPU pressure to the sidebar, Thread Details and `cox_environment_read`. Files can be saved to the local machine, images annotated before sending, Markdown opened as a rendered preview, folders attached from the composer, sidebar thread rows customized and threads snoozed indefinitely. Migrations 100 and 101 add indexes.

The integrated branch passes the frozen install, typecheck, lint, format check, production build, root tests, every package test suite, the full server suite with and without the Codex and Claude CLIs on PATH, the stock web unit and browser suites in two consecutive runs without retries, the desktop tests and the runtime smoke test. Tests that reached the network or failed on locale gaps were fixed rather than skipped. Native Windows, macOS and mobile behavior was not exercised on this Linux workstation.
