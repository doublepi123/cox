# Changelog

## 0.2.130 — 2026-12-30

- Scroll verified Mac text views, tables and outlines in the background, including nested regions and windows behind other apps. Check displacement without sending wheel events or raising the window. Stop if the target or its range is ambiguous.
- Select a visible file in a supported Mac column view and confirm or cancel an existing Open or Save sheet. Recheck the sheet, selection and control identity. Opening a picker or using Go to Folder can still require manual interaction or an explicit foreground choice.
- Show recovery hints in the compact control panel when permissions are missing, the target changes or an action needs verification before retrying.

## 0.2.128 — 2026-12-29

- Scroll uncovered Mac text views in the background when Cox can verify the window, scrollbar and document range. Check actual displacement against the screenshot scale. Stop on ambiguous targets without raising the app or sending a wheel event.
- Remove two redundant window queries per supported scroll and retain the final target check after waiting for user activity to pause.
- Clear the optional native pointer when its owning session ends or stops. Keep other active sessions visible. The native overlay remains off by default.
- Explain when a file picker needs foreground interaction and how to finish manually. Keep unfocused windows in the background unless the user explicitly chooses otherwise.
- Allow dismissing workflow load errors in chat without retrying.

## 0.2.127 — 2026-12-29

- Keep unfocused windows in the background by default. Ordinary Mac text fields can be filled without activating their app. If an action could take focus, Cox asks for an explicit foreground choice or stops.
- Clear the desktop preview pointer and outline when an operation ends, fails or is stopped. Keep the active preview in other sessions intact.
- Recheck the target window when macOS omits its window number during scroll verification. Cox still stops if it cannot confirm the target.
- Improve channel usage accounting for provider instances and model routes, including OMO memory runs.

## 0.2.126 — 2026-12-27

- Open Channels in Usage to compare upstream attempts, tokens, costs, success rates and first output times. Cost and Tokens now link to the monitor instead of repeating the channel table.
- Compare the five highest-volume channels by tokens and the remaining channels together, or choose up to five channels yourself. Inspect hourly or daily values and collapse the chart on small screens.
- Filter by source, service, model or success below 95%. Group by channel or model and expand a group to inspect individual routes without losing the filtered totals.

## 0.2.125 — 2026-12-27

- Compare model channels by usage, cost, success rate and latency. Filter by source, search across models and channels, and page through large results without changing the filtered totals.
- Expand a channel to see routing IDs, failover results, exact timings and pricing coverage. The compact phone layout keeps low success rates visible.
- Usage date ranges now follow the interface language and show the actual minutes of rolling windows.
- If a channel rejects its credentials, including an upstream 504 with `permission_error`, try another eligible credential in the same service before returning the error. Cool down the affected channel and model without replaying a response that has already started.

## 0.2.121 — 2026-12-26

- On phones, scroll through providers vertically above the selected provider’s settings. Wide screens keep the list and settings side by side.
- Grouping channels no longer changes which logical models appear in the model picker.
- The legacy model gateway now records usage without delaying retries.

## 0.2.120 — 2026-12-26

- Agents can address a model by its ID across multiple services. Keep sources in failover order or assign equal priorities to balance requests within a group. Existing ordered bindings retain their order.
- Rotate static keys or plugin accounts without duplicating a model catalog. Choose ordered, round-robin or sticky routing independently for services and channels. Set quota thresholds and track cooldowns, failovers, latency and reported costs by channel. Paid fallback requires permission from both the agent binding and the channel.
- Manage channels in a compact list with bulk priority changes and per-account switches. Plugin sign-in appears above configuration fields. Plugins can supply labeled choices, refresh dependent options before saving, hide unused connection fields and expose accounts through `channels.discover`.
- Prune old local update backups after a healthy service update.

## 0.2.119 — 2026-12-26

- Model service plugins now show verification steps only during sign-in. Device flows no longer ask for a code. Plugins that need a typed authorization code must return `requiresCode: true`.
- Plugins can load live choices with `config.options`, group fields in collapsible sections and save multiple selections or ordered priorities as string arrays. Plugin permissions and advanced connection settings start collapsed.
- Automatic recovery now includes upstream tool requests and non-transient upstream errors by default. Retries can repeat tool work before output starts. Explicit opt-outs and the separate 429 policy are preserved.
- Codex instances bound to a model service no longer show an unrelated subscription warning in Usage or launch Codex to refresh a local subscription. Plugin quotas and genuine usage errors remain visible.
- Check the connection when returning to the desktop app and retry promptly when the server reappears.
- Open file links in the side panel or choose a dialog on this device. Download multiple files and edit project MCP settings from the Web UI.
- Add Bitbucket Data Center support alongside Bitbucket Cloud, refresh Codex plugin skills and update the CLIProxyAPI protocol bridge to 8.1.38.

## 0.2.118 — 2026-12-25

- See model service quotas as progress bars in Usage and in the details of threads using that service. Switch between used and remaining percentages without changing the low-balance warnings. On narrow screens, long labels no longer split the reset countdown.
- Model service plugins can report a badge, status and details such as requests per minute separately from the window label. Accounts without an explicit provider instance follow the service bindings.
- Refresh Codex usage without installing a second copy on `PATH`. Codex instances bound to a model service gateway no longer start a separate process to read an unrelated ChatGPT subscription.
- Model services using the retired `authCommand` setting load disabled. Configure a plugin driver or a static API key before re-enabling them.
- OMO subagent titles now lead with the task summary.

## 0.2.117 — 2026-12-25

- Pause an active workflow before its next step, or select phases in the launcher where the run should wait for confirmation. Resume after a restart without repeating completed work.
- See which steps are kept and when a failed step will retry. Agent retries start the step over, so check any changes already made.
- Recover a cancelled workflow into a linked run using the original input and completed checkpoints. The original stays cancelled. Recovery requires a checkpoint recorded by this version or later, matching workflow source and finished cancellation cleanup.

## 0.2.116 — 2026-12-25

- Save a project workflow in Cox and run it immediately, without a separate trust step. For files added or changed outside Cox, choose **Run** in **Workflow library → Projects** to load the file and open the launch form. Browsing alone does not execute project files. Automatic triggers remain opt-in.
- Saving or loading a workflow executes its top-level code and helpers with the server user's Node.js privileges. Review the source first.
- Manual and scheduled memory maintenance now use ordinary full-access agent threads. The selected agent edits project memories directly, without a preview or batch undo. Re-enable existing agent schedules to allow this change. Local duplicate checks and tool-free capture remain separate.

## 0.2.115 — 2026-12-24

- Create workflows from a description, a template or code. Review agent drafts before saving, start runs from a form, or run again with editable inputs and a warning when the definition has changed.
- In chat, review a proposed workflow, follow progress, answer questions and read the report. Waking the agent when work finishes is optional.
- Share workflows in a project's `.cox/workflows` folder. Review the source and its local helpers before trusting them. Automatic triggers require separate approval, and changing a project definition or helper invalidates trust.
- Inspect phases, agent activity, usage, reports, source snapshots and logs. Search past runs and check when triggers last fired and why they did or did not start a run.
- Oh My Pi limits live tool previews so a command with very large output no longer interrupts other agents in the same session. Final results and saved output remain available.

## 0.2.114 — 2026-12-24

- Project memory maintenance and capture now share one Cox model-service agent and its reasoning settings. Select an agent to resume previously configured capture and re-enable scheduled agent reviews.
- The maintenance agent can check project source files with read-only tools before submitting suggestions for approval. It cannot execute commands, edit files or use external tools. Automatic capture still runs without tools.
- Memory reviews now report why they failed and show a run ID for troubleshooting. Local duplicate checks, review, limited automatic changes and undo remain available.

## 0.2.113 — 2026-12-24

- Automatic memory capture keeps failed batches queued without using the daily quota. Capture status distinguishes timeouts, model errors, incomplete output and invalid results. Server diagnostics omit conversation text and credentials.
- Memory capture gives reasoning models more room for a complete JSON response, accepts Markdown-wrapped JSON and saves valid memories even when other entries are rejected.
- Oh My Pi task graphs no longer show a stale failure when an explicitly marked retry of the same independent task succeeds in that workpool.

## 0.2.112 — 2026-12-24

- Cox Desktop 0.2.58 and Cox Mobile 0.1.20 reopen the last instance you opened, including servers opened in a separate desktop window. If the connection fails, retry or choose another server in Connections.
- Computer control asks for permission in the local Cox window you’re using, including Settings and Usage. App access and temporary foreground control can be approved together. Choose **Allow for This Task** or open **More Options** for other scopes. You don’t have to stop typing before the request appears.
- The floating computer controls start compact. Pause, take over or stop directly from the strip. Expand it for the preview, recent actions and permissions.
- Cox Linked Browser 0.1.1 lets you review Chrome requests in the extension popup without opening another window. Reload the updated extension in Chrome.
- Side questions: the status, spinner and close button stay clear of the window controls on desktop and narrow screens.
- Oh My Pi skips unrelated model catalogs such as ZenMux on startup and refresh. Cox-bound instances default to their bound models. Explicitly selected providers and independent native logins still work.

## 0.2.111 — 2026-12-24

- Oh My Pi: running subagent counts now exclude workpool summaries. The workflow graph still shows the full pool.
- Oh My Pi session controls: **Thread details → Oh My Pi → Session controls** adds Loop, Guided Goal and editable goal budgets. Loops arm for repeats after the first prompt or a time limit; shell conditions require terminal permission, **Full access** in **Default** mode, confirmation and Session controls, so typed `/loop` commands with `--until` or `--while` are refused even in **Full access**. Pausing interrupts the turn, the next prompt resumes, and turning off stops further repeats. Guided Goal starts a managed interview that may continue and spend tokens; active or budget-limited goal budgets can be edited or cleared.
- Oh My Pi settings and memory: **Cap subagent effort at parent** (on by default) and **Thinking titles** for supported Claude/Anthropic models appear when the OMP version supports them. Session controls check, turn on with per-model confirmation, turn off or reset dangerous text tools; changes require Session controls, **Full access** in **Default** mode and an idle turn, so typed `/text-tools on`, `off` or `reset` is refused even in **Full access**. Local memory lists, searches, edits and deletes project lessons; reads need provider-management permission, while edits and deletes also need **Full access** in **Default** mode, an idle turn and a current revision.
- Oh My Pi task graph: the dependency overview follows explicit cross-pool links in the same session, shows downstream impact, and adds turn-history filtering and a Failed tasks queue. Selected failed, completed or cancelled tasks show diagnostics, copy actions and a transcript, and can start a reviewed, editable new turn in the parent thread after confirmation. This does not retry the original worker, pool item or native task, rewind history or retry skipped tasks.

- T3 follow-through: port behavior, fixes and tests across 457 T3 commits through `703d394c398f`, including the Cursor SDK 1.7.0 patch, SQLite migration history checks, Claude notification and background-approval regressions, side-chat handoff ownership and equal-width Office document previews. The [T3 review](docs/upstream-audit-2026-12-23/README.md) records every disposition; 21 items remain open.
- OMO Native: update official role chains and model profiles for Claude Opus 5.6 with Opus 5.5 fallbacks through tags v5.1.188 while npm stays 5.1.164 and older runtimes keep working. The [OMO review](docs/upstream-audit-2026-12-23-omo/README.md) lists what changed.
- Oh My Pi 19.8.12: refresh official role chains with advisor matching, map the Fireworks Nexus API-key provider, and keep text tool call consent off by default. The [Oh My Pi review](docs/upstream-audit-2026-12-23-omp/README.md) lists what changed.
- OpenCode: move the v2 client, protocol and schema packages to 2.6.7 alongside the unchanged v1 1.19.6 SDK. The [OpenCode review](docs/upstream-audit-2026-12-23-opencode/README.md) lists what changed.
- CLIProxyAPI 8.1.36: add Claude Opus 5.6 and Sonnet 5.6 translator defaults; v8.1.37 stays open for the next round. The [CLIProxyAPI review](docs/upstream-audit-2026-12-23-cliproxyapi/README.md) lists what changed.

## 0.2.110 — 2026-12-23

- Desktop 0.2.57: open the computer panel to see the target window, control owner, actions and progress. Pause, take over, resume or revoke access. Choose observation only, a single action, a task or a session when granting app access. Expired prompts no longer count as refusals.
- Review the context and attachments passed to an isolated `/computer` task. Bounded programs can work across windows, verify results, wait for controls and preserve a receipt when the outcome is uncertain. Native actions include gestures, window management, menus and approved clipboard transfers.
- Linked Chrome supports multiple pairings, opt-in same-origin navigation, background tabs, form controls and approved downloads. Capture an image, approve its insertion and verify the result separately. Reload the bundled extension in Chrome after updating Desktop.
- The chat header groups the built-in browser and Linked Chrome. Computer diagnostics distinguish missing system permissions, tool support and image support. See [computer tasks](docs/user/computer-task-context.md) and [workflow verification](docs/user/computer-workflow-verification.md).

- Cox Mobile 0.1.19: when you hold and drag a saved server, the card follows your finger without jumping or scrolling the page underneath it. Release to save the order. Cancelling the drag keeps the previous order.
- The Oh My Pi model picker shows the actual default model instead of a separate **Oh My Pi default** entry.
- On phones, the model picker keeps the favorites filter in reach as you scroll through providers. Oh My Pi groups Advisor, long context and automatic compaction under **Session options**, leaving more room for models and reasoning levels.

## 0.2.109 — 2026-12-23

- Project knowledge: schedule project memory maintenance daily, weekly or after 20 new memories. Preview suggestions, review changes and undo the latest batch. Local exact deduplication needs no model. Scheduling and automatic application are off by default.
- The dependency panel now opens on all task groups in multi-pool Oh My Pi and OMO Native conversations. See total progress, filter by status or turn, and open individual graphs without losing the overview. Only explicit task links connect different pools.
- The local service updater now allows up to 30 minutes for a database migration while checking the service process. Ordinary restarts and rollbacks retain the two-minute health check. A stable SQLite snapshot avoids restarting backups when new data arrives.
- Desktop 0.2.55 and Mobile 0.1.18 improve Cloudflare Access sign-in for interactive verification. Clients recognize challenge responses, keep verification separate from the workspace and report loading failures without logging login URLs or credentials.

## 0.2.108 — 2026-12-23

- T3 follow-through: port behavior, fixes and tests across 1,131 T3 commits through `31c4531333db`, including migrations 149–156, document and Office previews, checkpoint and orchestration flows, provider and ACP updates, source control, shared UI and web changes. The [T3 review](docs/upstream-audit-2026-12-22/README.md) records every disposition; ten items remain deferred, including `#56301`, `#57906`, `#59955`, `#59040`, `#59475` and `#60929`.
- DSH (DeepSeek Harness): follow `@deepseek-ai/dsh` 0.3.0-rc.4 and `dsh-acp-plus` `92bbd0e`, version-gating session metadata, permission presets and other new behavior. Requested permission restrictions and reused-session ACP presets are rechecked and fail closed before prompting when they cannot be verified. The [DSH review](docs/upstream-audit-2026-12-22-dsh/README.md) lists what changed; authenticated model turns remain unverified.
- OMO Native: reviewed through npm 5.1.164 and tags v5.1.180. On 5.1.168 and later, `librarian` is retired and the retired categories fold into current ones; older releases and saved custom choices keep working.
- Oh My Pi 19.8.9: refresh official role chains, add the Sarvam and Neuralwatt API-key providers, and consume `todo_updated` on 19.8.7 and later with safe session switching. Native CI tests 19.8.9 while the minimum stays 18.20.2. The [Oh My Pi review](docs/upstream-audit-2026-12-22-omp/README.md) lists what changed.
- OpenCode: move the OpenCode v2 client, protocol and schema packages to 2.6.6 alongside the unchanged 1.19.6 SDK; the change is additive with no adapter changes. The [OpenCode review](docs/upstream-audit-2026-12-22-opencode/README.md) lists what changed.
- Pi: follow Pi 1.11.0 literal file-tool paths and image read notes while keeping earlier path handling working. Auto-accept checks every legacy and current edit/write destination and fails closed on unsafe candidates. The [Pi review](docs/upstream-audit-2026-12-22-pi/README.md) lists what changed.
- CLIProxyAPI 8.1.35: the embedded model protocol converter scopes Gemini image generation, keeps multi-choice tool-call streams complete and preserves Responses-to-Codex request normalization. The [CLIProxyAPI review](docs/upstream-audit-2026-12-22-cliproxyapi/README.md) lists what changed.

## 0.2.107 — 2026-12-22

- Oh My Pi: stop one worker without interrupting its siblings or the parent. Thread details show Workpool batches, dependencies, progress, failures and retry attempts.
- Use **Session history** in Oh My Pi or OMO to edit a reply on a new branch, switch branches, restore earlier conversations and export HTML. Oh My Pi also offers **Continue** on versions with native resume support.
- In **Thread details → Oh My Pi → Session controls**, manage a goal and token budget, adjust the native queue, control cache warming and retries, and inspect, search or save memories when the active backend permits it.

## 0.2.106 — 2026-12-22

- Settings now use grouped navigation on phones and a compact two-column layout on the web. Returning to the phone menu restores the search and scroll position. Preview themes, fonts and chat width, and manage device alerts and remote notifications in one place.
- Labs is gone. Find sidebar grouping and broadcast mode in General, chat display and legacy controls in Input & replies, background compaction in Threads & defaults, workflows in Scheduled tasks, and computer control and the MCP gateway in Tools. Existing choices and old links are preserved.
- Chinese and English labels, search terms, alerts and accessibility text now cover more of chat, settings, files, pull requests and usage. Switching languages keeps drafts and selections intact.
- Oh My Pi charts and mockups now appear inline in chat. Reopening older conversations also shows pages previously hidden in command output.
- Mobile chat shows one reconnect notice with a retry button. Busy threads catch up after slow connections with fewer interruptions. Checking for a missing command no longer looks like a failed background task.
- On phones, workflow options keep their icons and show a checkmark when selected, without shifting the other options or shrinking the tap targets.
- The mobile model picker turns off Favorites only when the selected provider has no favorites, so its other models stay visible.
- Thread details group session usage, context and prompt cache information together. Project actions and completed subagents take less space, with details available on demand.
- With agent memory and project knowledge tools enabled, Cox prompts agents to check relevant memories and save reusable corrections, lasting preferences and confirmed solutions. Saving requires full access in Default mode.

## 0.2.105 — 2026-12-22

- Thread details now show token usage and USD costs for the session, the main agent and individual subagents. Estimated costs use configured model prices. Partial totals are marked, and missing prices are not shown as zero.
- Oh My Pi Workpool tasks now use the requested change instead of headings like `# Target`. Matching titles in a batch include a file name or number, including after reopening a thread. Live tool activity shows the operation and target when they can be safely identified.

## 0.2.104 — 2026-12-22

- Agent memory is now on by default for projects without saved knowledge settings. Personal memories are shared across memory-enabled projects on the same server. Saved opt-outs are preserved; repository sharing remains off by default.
- Managed Codex updates can use the npm Registry when GitHub limits release checks or a download fails. Set the [update source and trusted mirror](README.md#managed-codex-updates) on the Cox server. Integrity failures stop the installation without replacing the active version.
- Parallel subagents now show their assignments alongside recent activity or results. Expand a task in the timeline to inspect its details, or switch to compact rows. Groups show completion counts and keep running, waiting and failed tasks visible.
- Oh My Pi Workpool tasks keep their names when you reopen a conversation, even when the assignment follows a long worker preamble. Titles and activity summaries use existing provider data without extra model calls.

## 0.2.103 — 2026-12-22

- Oh My Pi settings now show which role each built-in subagent follows and the model it resolves to when known, instead of showing the main model for every agent. Long labels wrap on phones. Existing overrides remain editable, including `seance` after its removal in Oh My Pi 18.20.3.

## 0.2.102 — 2026-12-22

- Development, CI and Desktop 0.2.54 move to Node.js 26.15.1 LTS. Update older desktop clients before upgrading their local backend. Separately managed services need a separate Node update. The npm server's Node range is unchanged.
- Preserve model options as JSON arrays when migrating older databases on Node.js 26.15.1.

## 0.2.101 — 2026-12-21

- Oh My Pi: adaptive-only Claude models use adaptive thinking. Native subagent titles describe their tasks, and chat shows which native workflow was selected when a message was sent.
- Oh My Pi: automatic Shake and Spotlight compaction no longer shows a false failure after an idle session. Chat shows token savings when available and distinguishes skipped attempts and fallbacks from errors.
- Chat keeps a report visible alongside a short closing message when the agent updates tasks or cleans up afterward, including when you reopen the conversation.
- [Project knowledge](README.md#project-knowledge): save notes and decisions, pin context to a thread, track todos and plans, and opt in to agent memory or repository sharing.

## 0.2.100 — 2026-12-21

- Phone chat: more room for the thread title, panel shortcuts in Tools, clearer inline code and a compact two-row composer. Activity uses plain expandable rows instead of stacked cards. Completed Oh My Pi background jobs stay with the work they describe; expand a job to read the original result. Errors and permission requests remain separate.
- Oh My Pi's Orchestrate and Workflowz buttons and OMO's parallel workflow button now toggle for the next message. Only the provider receives the keywords; the composer and Cox chat keep your original text.
- Oh My Pi: choose Advisor, long context and automatic compaction for one conversation without changing your global config. The composer also shows Slow mode, computer use, dictation availability and an advisor with no assigned model. Native subagent details show reported model, effort, usage, cost and recent tools.
- Oh My Pi questions preserve defaults and typed text, let you clear a card verdict, and show what the form can send before submission. Unused configuration snapshots expire after seven days on unshared installations. See the [Oh My Pi guide](README.md#oh-my-pi).

## 0.2.99 — 2026-12-21

- Oh My Pi role models: recommended models written with a gateway prefix, such as `stencil/openai/gpt-6.3-astra`, now match your Cox model services, so the deep-thinking role picks GPT-6.3 Astra instead of falling back to a later entry. The recommendation preview lets you choose a model for every role, shows the current automatic pick next to the recommendation, and says plainly when nothing needs to change. Role settings now label each role as customised, automatic, following another role or decided by Oh My Pi, keep secondary roles folded away, mark unsaved roles and count them in the save bar, and fit phone screens without the save bar covering the last section.

## 0.2.98 — 2026-12-20

- Model service names: models from Cox model services now show readable names such as `gpt-6.2-sol~3f9a1c2b7d` instead of `cox-ms-` followed by 48 hex characters, in every agent's own model list, configuration and logs. The short code after `~` keeps the same model name from two services apart and never changes when a service is renamed or another is added. Saved settings move to the new names automatically, and existing conversations, scheduled tasks and workflows that still name the old IDs keep working. A conversation whose model was removed now says so instead of quietly switching to another model, and usage keeps old and new names under one model without borrowing another instance's prices.
- Oh My Pi role models: a new button fills role models from Oh My Pi's own recommendations after a preview, and on instances bound to Cox model services, roles you have not set now use those recommendations automatically instead of the main model. Exploration subagents such as scout use the recommended fast model and reviewers use the recommended strong model, so charges can change; the settings show each pick with its model service, and a switch turns the automatic picks off. Your own role choices, and roles set in a project's `.omp/config.yml`, always win.

- Service updates: Settings keeps "Check for updates" next to "Download update", and a download checks npm again first, so a release published since the last hourly check is installed instead of the one found earlier.

## 0.2.97 — 2026-12-20

- Oh My Pi settings: choose models for each Oh My Pi role (main, quick, careful reasoning, planning, delegated tasks, vision, advisor and the rest, plus your own roles), with thinking strength, role references such as `@slow`, ordered fallback models and reusable model presets, and give each subagent (task, scout, reviewer and custom agents) its own model. Subagent concurrency, nesting depth and worktree isolation, advisor, prewalk, compaction, memory backend, edit mode, LSP, Python and JavaScript evaluation and the MCP namespace threshold can be set too. Cox writes only the fields you set to a Cox-managed overlay passed with `--config`, never to your own `config.yml`; everything else stays inherited, and cost-bearing options stay off unless you turn them on. Deleting a Cox model service model updates the Oh My Pi roles that used it.
- Oh My Pi 19.8.6 Plan mode: the composer Plan toggle switches Oh My Pi's native plan mode, the proposed plan shows in Cox while Oh My Pi asks to approve or refine it, and a note typed instead of choosing reaches Oh My Pi as refinement feedback. Plan mode stays unavailable on older Oh My Pi versions.
- Oh My Pi subagents: send a message to a running subagent, stop it without stopping the main task, and load older transcript pages from the subagent console.
- Oh My Pi `/btw` asks a side question in Oh My Pi's own side channel while the main task keeps running; the answer streams into a side panel, follow-ups stay on the same topic, and on 19.8.6 a suggested instruction can be sent to the main task. `/side` and `/btw` on other providers are unchanged.
- Oh My Pi questions keep text defaults prefilled, preselected options, multi-select choices together with typed text, and skippable yes/no cards, and show images. Tool approvals on 19.8.6 are recognised from Oh My Pi's approval flag and linked to their tool call. Slash commands show aliases, argument hints and subcommands and refresh when Oh My Pi's commands change.
- Oh My Pi: Fast mode is a composer option where the model supports it, the composer shows when plan mode, Fast, long context or an advisor is active, and the thread menu exports an Oh My Pi handoff, either as a brief saved without a model call (19.8.6) or generated by the model, which compacts the conversation. Native CI tests 18.20.2 and 19.8.6; per-card notes and images in Oh My Pi forms still cannot be sent back over its RPC, and native platforms were checked on Linux x64 only.

## 0.2.96 — 2026-12-20

- T3 follow-through: add the `/fork` composer command and slash-menu item to fork from the last response, including side chats keeping their source project; wait for the base branch before the first worktree send; remove ended delegate children once their shells settle; improve document previews and text extraction, terminal links and input, sidebar environment filtering, right-panel Office previews, pull request and source-control checks, workflow and scheduled-task handling, usage reporting and MCP tools across 425 T3 commits through `db9d1e794206`. Migrations 141–147 add search, provider and turn-planning indexes. The [T3 review](docs/upstream-audit-2026-12-19/README.md) records every disposition; seven items remain deferred, including `#56301`, `#57906`, `#58912` and `#59065`.
- Switching providers or resuming a session no longer resends attachments that were already answered on the destination thread; unfinished runs still resend them.
- Claude: stopping before the end of a turn now shows a single "Steer delivery not confirmed" notice for pending steers that were not requeued.
- Oh My Pi 19.8.4: managed API-key scoping supports the new `subq` provider with `SUBQ_API_KEY`; upstream removed the `omp` Wrapped command. Native CI tests 18.20.2 and 19.8.4; `omp-ask-form-fidelity` remains open and native platforms were checked on Linux x64 only.
- OMO Native: reviewed through 5.1.160; no provider code change in this round.
- DSH (DeepSeek Harness): tracked in the upstream record only with pins unchanged; `@deepseek-ai/dsh` 0.3.0-rc.4 requires a newer Node engine than Cox 0.2.96 ships, so the upgrade remains deferred.

## 0.2.95 — 2026-12-18

- OpenChamber workflows: add the manual `upstream-port` workflow for checking and porting the six Cox upstreams with independent review, and have `upstream-watch` audit its recommendations before reporting.
- T3 follow-through: manual task-folder removal keeps worktrees still used by another thread, provider switches on long threads no longer exhaust memory, and SQLite checkpoint writes are reduced. Attachment previews keep EPUB/MathML, Word/PowerPoint equations, and OpenDocument/RTF/Excel formatting and hidden text; terminal links, workspace search, Antigravity accounts and usage, GitHub account selection and Web UI responsiveness also follow the 227 T3 commits through `6c90181c71`. The [T3 review](docs/upstream-audit-2026-12-18/README.md) records every disposition; pasted-API-key secret review (`#57906`, with its two dependent commits) and `#56301` remain deferred.
- Pi: Cox now validates Pi's `--agent-dir` launch option, rejecting empty or ambiguous values, and separates Pi's actual launch session path from explicit history directories when it reads Pi usage. It resolves launch, environment and profile settings directories against each instance's home, does not guess a server working directory or fall back to defaults for unresolved relative or invalid launch configurations, keeps `config.sessionDir` as an additional deduplicated history root, and distinguishes invalid launch configurations in saved usage-summary cache keys. This changes usage scanning and launch-argument validation only. The [Pi review](docs/upstream-audit-2026-12-18-pi/README.md) covers 0.80.5 through 1.10.0.
- OpenCode: Cox now uses the OpenCode 2.6.4 client libraries and the OpenCode 1.19.6 SDK, tested with OpenCode 1.14.19, 1.19.6, 2.0.28, 2.2.6, 2.4.6, 2.6.3 and 2.6.4. Image generation on OpenCode 2.4 and later shows its preview and result again, and installing OpenCode on a CPU it does not support now says so instead of suggesting a connection problem. The [OpenCode review](docs/upstream-audit-2026-12-18-opencode/README.md) lists what changed.
- Oh My Pi 19: questions from its `ask` tool appear in the composer again instead of hanging until they time out, the agent finds optional Cox tools through Oh My Pi's tool commands, Moonshot API keys reach Moonshot, Kimi Code (Global) keys are supported, and thread forks, copies and text generation no longer fail when the launch arguments include `--hook` or `--trusted-extension`. On Oh My Pi 19.8.2, the risk that certain models that emit text-formatted tool calls run tool calls or edits quoted from files is reduced, though not eliminated, and more than 12 discoverable Cox tools are offered through the grouped `mcp-cox` command. Native CI tests 18.20.2 and 19.8.2.
- OMO Native: Cox now requires omo-ai 5.1.108 or newer and is tested with 5.1.141. Automatic memory works again on 5.1.141. The `deep-low` and `deep-high` roles are merged into one `deep` role, and saved settings for them carry over. Official role recommendations and model profiles follow 5.1.141. OMO's `/remote` command is not offered in Cox sessions, so remote sessions stay off.
- CLIProxyAPI 8.1.31: the embedded model protocol converter now keeps out-of-order parallel tool results aligned with their calls, streams Claude tool arguments incrementally into Chat completions, stops mid-stream usage chunks from ending Claude replies early, preserves cached and reasoning token counts for Gemini clients, keeps images and PDFs in tool results, and reads snake_case thinking settings without treating null limits as zero. The [CLIProxyAPI review](docs/upstream-audit-2026-12-18-cliproxyapi/README.md) lists what changed.

## 0.2.94 — 2026-12-18

- Chat and composer: type `:skill-name` to insert a local skill's instructions into the draft, jump between turns with bindable shortcuts, see recent searches inline in the sidebar, and keep Resolve and Fix on a thread's pull request row in that thread.
- Thread activity: commands show the provider's description and file rows say Created or Edited. Stop tells the sending thread when it drops an unread steer, and queued turns no longer wait behind agent steers.
- Pull requests and Git: view GitHub artifacts beside pull request changes, stop a push in progress, sort pull request lists and timelines by time, and keep Azure DevOps clone URLs valid when switching between SSH and HTTPS. Storage cleanup keeps worktrees that hold nested bare repositories.
- Previews and terminal: more file types preview as text; Word, PowerPoint, EPUB and ODT attachments keep fractions, superscripts, subscripts and table columns; PDF Find matches more characters; and terminal links open errors from many more compilers and linters at their line.
- Performance: Codex and Claude adapters, migrations and other server modules load on first use, which lowers server start-up time and memory. Long threads, the sidebar and streaming replies re-render less, and migrations 131–139 add database indexes.
- Desktop 0.2.52: Ctrl+M no longer minimizes the window on Windows and Linux, and spellcheck keeps regional dictionaries for extended system locales.
- [Upstream audit](https://github.com/doublepi123/cox/tree/v0.2.94/docs/upstream-audit-2026-12-17) covers 952 T3 commits through f79f8748a3.

## 0.2.93 — 2026-12-15

- Switch between recent threads with Ctrl+Tab and Ctrl+Shift+Tab. Search shortcuts by modifier in any order and assign keys to commands that have no default.
- Let agents arrange sidebar rows through Cox environment preferences. Later edits made on your device take precedence.
- Opt into automatic provider CLI updates per environment. Updates wait for busy sessions to finish and coordinate with other local Cox servers using the same installation.
- Keep tracked repositories in scheduled worktrees, preserve rescheduled runs across restarts, and check for new threads before deleting a project.
- Restore drafts during attachment uploads, keep numbered lists intact when editing, and improve Markdown file links, image sizing and document previews.
- Reduce repeated work on long threads and add database indexes in migrations 128–130.

## 0.2.92 — 2026-12-14

- Threads and history: search archived conversations, open a thread at your last message, and keep long histories responsive when loading earlier pages.
- Agents and scheduling: choose how scheduled messages reach an active conversation, recover unread steering messages after interruptions, and preserve native history when queued turns switch between compatible accounts.
- Repository tools: preview pull requests before linking them, see what each PR is waiting for, and follow C# compiler locations from the terminal.
- Storage and reliability: clean up checkpoints for deleted threads, reduce repeated SQLite work, and add migrations 122–127.
- Desktop 0.2.51: refresh connected windows on system resume and show elapsed time during database upgrades. Include the symlink backup module in the macOS update helper and verify its isolated startup during the desktop build. This fixes the missing dependency found during 0.2.50 release testing.

## 0.2.91 — 2026-12-13

- Threads and history: page long timelines from either end, bound history reads between user messages, count fork history without reading later parent runs, and add the conversation paging index (Migration 121).
- Agents: keep unrelated shared-session snapshots out of run queues, carry unread steers into Codex restarts, clear approvals when a provider turn ends, show MCP startup failures in Settings and honor running title-generation limits.
- Git and storage: keep files in uninitialized submodules and untracked files when cleanup is blocked, report allocated bytes for expired logs, reclaim SQLite space in small batches and delete branches left by cancelled worktree checkouts.
- Web UI: keep chat pinned while panels resize, lay out right-to-left names and titles across settings, previews and tooltips, and show review decisions in pull request details.
- [Upstream audit](https://github.com/doublepi123/cox/tree/v0.2.91/docs/upstream-audit-2026-12-13) covers 246 T3 commits through 0dc4bf05b4.

## 0.2.90 — 2026-12-12

- Agents: support background compaction for Codex, Claude, Pi and OpenCode, completion notifications for launched threads, more reliable ACP background work and accurate Pi subagent failure states. Include the OMO supervisor packaging fix.
- Git and threads: support GitHub merge queues, safer worktree recovery and cleanup, and provider or model changes with `cox thread configure`.
- Chat and files: quote selected lines, configure Cite Selection, keep draft undo history between threads, find text in terminals, zoom PDFs and send WAV files to supported Codex models.
- [Upstream audit](https://github.com/doublepi123/cox/tree/v0.2.90/docs/upstream-audit-2026-12-12) covers 314 T3 commits through bf03d61ac9.

## 0.2.89 — 2026-12-11

- Scheduled tasks: support operator-configured gate scripts (`gateScript`) with Migration 119 and `terminal:operate` authorization, so zero-token checks decide whether a scheduled run starts an agent turn.
- Git and attachments: serialize manual and automatic pulls per checkout, omit binary file contents and line counts from diffs/checkpoints, keep streaming unclosed bracket math from crashing, and improve EPUB/PPTX/OpenDocument text extraction.
- Web UI and terminal: improve terminal link recognition for quoted names, apostrophes, dashes, and nested paths under the pointer; preserve Markdown when copying rendered content; move Suggest next prompt to Settings > Threads and improve Settings search, project icon picker, project actions scope wording, and queued-edit question attachment capacity.
- Providers and orchestration: gate Antigravity account email on usage access, scrub AppImage runtime variables from provider updaters, redact malformed Claude gateway settings errors, and port Story test infrastructure and Effect lint rules.

## 0.2.88 — 2026-12-10

- Files with names ending in a colon and digits open correctly from file previews, commit dialogs and diffs.
- Thread search matches the visible text of Markdown links in both existing and new conversations. An open archive also updates when a thread is restored.
- Direct local and Tailscale connections support file attachments up to 2 GiB. The Web UI uses the upload limit negotiated for the connection.
- The project picker searches the full project list with bounded rendering. Settings, provider usage, terminal links and document previews also include upstream fixes.

## 0.2.87 — 2026-12-10

- Model Services: a Gemini client such as Antigravity no longer gets an empty reply when a Responses or Anthropic upstream returns a tool call followed by reasoning, or several tool calls in one reply. The protocol converter marked each tool call as a finished candidate, so the next part failed the stream lifecycle check and the gateway returned 502. Cox now sends the finish reason once, after the upstream reply has ended.
- Antigravity: a turn now fails with "The model returned no text or tool calls" when the model keeps returning empty replies and agy stops after its retries. Previously Cox showed these turns as completed with no output.

## 0.2.86 — 2026-12-09

- OMO: after an edit or branch navigation, Cox falls back to OMO's tree snapshot when the paged history it read does not form a valid conversation, instead of failing with "Invalid OMO conversation ancestry". Native OMO checks now pass on both OMO 5.1.69 and the latest release.

## 0.2.85 — 2026-12-09

### Upstream T3 Sync (`d01bf6e2ae7e..590b24ce4dd3`, 293 commits: 215 ported, 78 excluded)

- **Auth & Connections**: Surface specific environment auth failure causes (`session_expired`, `session_revoked`, `missing_credential`, `dpop_proof_rejected`, permission errors) instead of generic credential refusal messages (#49759).
- **Providers & Orchestration**:
  - Port Antigravity plugin MCP wait, skipped-plugin filtering, per-model thinking-level learning, and MCP server deduplication while preserving Cox's Antigravity model-services gateway binding and managed `agy` CLI (#51392, #51384, #51783, #51840, #51858).
  - Port Claude auto-memory rollback cleanup, resume tool-search preservation, and browser tool guidance across providers (#51298, #51746, #31540).
  - Port OpenCode idle server shutdown before updates (#51876), Codex child-thread updates across restarts (#51835), Pi background tool-call completion tracking (#51590), ACP approval card file-path/command details and skipped HTTP MCP notices (#49833, #47724, #40280), and rollback fresh-session handoff (#51694).
- **VCS, Git & Server**:
  - Port merged-worktree cleanup for rebased/cherry-picked branches, detached merged-PR review worktrees, and squash-merged fork PRs (#51445, #51541, #51671).
  - Port GitHub not-found account access hints (#47720), GitLab allowed-to-fail cancelled checks & external job URLs (#51043, #51985), Windows Explorer reveal without PowerShell (#51346, #51623), stdio MCP server port exclusion (#51796), and worktree checkout diff hang & NFD macOS path fixes (#51904, #51493).
- **Web UI, Previews & Terminal**:
  - Port Subagents right-panel routing & non-raw-Markdown subagent previews (#49751, #51946), sidebar reconnect render isolation (#51628), and persisted MCP sign-in dismissal (#51141).
  - Port Markdown/EPUB/ODT/ODP/RTF/PDF/ZIP preview, footnote, citation, and find fixes (#50867–#51969), Ghostty terminal keyboard-layout/underline/wheel/Kitty-paste fixes (#51759–#51810), and accent-insensitive PR/skill/shortcut/file search (#51603–#51972).
  - Full 293-commit SHA-for-SHA audit ledger recorded in `docs/upstream-audit-2026-12-09/`.

## 0.2.84 — 2026-12-09

- Grok Build and fx: instances can be bound to model services. A bound Grok Build instance gets a private `GROK_HOME` whose `config.toml` lists the bound models as custom models on Cox's model gateway (Chat Completions, Responses or Anthropic Messages per model) and needs no Grok or Cursor sign-in; a bound fx instance gets a private `FX_HOME` whose settings select a `cox` custom connection to the gateway. Inherited `GROK_HOME`, `XAI_API_KEY`, Grok endpoint and `FX_*` profile variables no longer redirect a bound instance.
- OMO: branch navigation and rollback accept the new leaf ID that newer OMO releases return for the same restored conversation, and model routing in settings falls back to Cox's own task configuration when the installed OMO (such as 5.1.69) has no routing probe. This fixes the failing native OMO CI jobs.

## 0.2.83 — 2026-12-09

- Antigravity: Cox now installs and manages Google's official agy CLI instead of the agy-acp-server package pinned to 1.4.1, which Cox itself refused. Installs follow the CLI's own update manifest with SHA-512 verification, so Settings and the update menu offer "Update now" whenever Google publishes a newer CLI. An old managed runtime shows "not installed" until the CLI is installed in Antigravity setup, after which the old files are removed.
- Antigravity: agy runs with `--gemini-dir` pointed at the instance profile, so it no longer writes configuration, conversations or a blank `mcp_config.json` into the user's real `~/.gemini`. Commands the agent runs keep the real `HOME`.

## 0.2.82 — 2026-12-09

- Antigravity: instances can be bound to model services, like Codex, Claude, Pi, OMO, omp, OpenCode and dsh. A bound instance runs agy (1.5.1 or newer) through its custom AI API Gateway against Cox's model gateway, needs no Google sign-in, lists the bound models under their service names, and works with Gemini, Anthropic Messages, OpenAI Chat and Responses services. Image generation is turned off for bound instances because the binding has no image model.
- Model Services: Gemini requests now drop agy's non-standard top-level `sessionId` and treat model turns that carry only tool results as user turns, so tool results stay valid when the gateway converts a Gemini request for an Anthropic or OpenAI upstream.

## 0.2.81 — 2026-12-09

- Model Services: an upstream Responses stream that sends `error` and `response.failed` together now reports the original upstream error (for example `server_error`) however the bytes are split across network chunks, instead of `duplicate_terminal_event` / `upstream_incomplete_stream`. Repeated success terminals and success/failure conflicts are still rejected.
- Model Services: automatic retries end before the client gives up. The recovery budget is bounded by the timeout the client advertises (`X-Stainless-Timeout`) and, for Claude Agent, by its 300 s limit on waiting for response headers, minus a safety margin, so a failing upstream ends in an error that names the last attempt's upstream failure rather than Claude's "Request timed out".
- Saving model service or provider settings no longer fails running Codex and Claude Agent turns: busy sessions finish on the previous instance and the next turn uses the reconfigured one.
- OMO: a root turn that OMO paused with nothing left to wake it settles instead of showing as running indefinitely.

## 0.2.80 — 2026-12-08

- Port T3 upstream updates (`9e6c4996610c..d01bf6e2ae7e`, 101 ported / 74 excluded across 175 reviewed commits): Cmd/Ctrl+F search inside rendered Markdown file and attachment previews, adding providers directly from the composer model picker, external MCP `cox_thread_force_stop` for stuck runs, `Input` status surfacing when background waits need user action, grouped pull-request watch status banners, selection-toolbar side-chat launch and stable placement, Alt+digit option shortcuts from the pending question answer box, single-file ripgrep output filename attribution, Korean CP949 review diffs, workflow run pagination past 500 runs, CUDA (`.cu`, `.cuh`) syntax highlighting, and context-usage reset after chat rewinds.
- Preserve Cox v0.2.75–v0.2.79 OMO session history/branching/auto-routing/picker grouping, CoCode phone-control thread state relay, Codex/OpenCode/global agent proxy settings, desktop/mobile wrappers, local/password authentication boundaries, Effect 4.1.6 patch, and bilingual Cox i18n; exclude WSL, T3 Connect, Relay, and cross-machine peer aggregation by policy.
- See the [commit-by-commit audit](docs/upstream-audit-2026-12-08/README.md) for all 175 reviewed upstream commits and dispositions.

## 0.2.79 — 2026-12-08

- New thread: the timeline's "Send a message to start the conversation." hint no longer shows through the centered composer while the "What should we build?" hero is on screen.
- OMO composer: "Start a parallel workflow" is an outlined chip with a workflow icon, aligned with the prompt text, so it reads as a button instead of a heading on touch screens.
- Model picker: with models from more than one model service, the composer model button shows only the model name (`Opus 5.5`) instead of appending the service (`Opus 5.5 · Anthropic`).
- Sidebar: the titlebar control spacing is restored so the Cox brand no longer overlaps the sidebar toggle.

## 0.2.78 — 2026-12-08

- macOS desktop: the sidebar's Cox brand stays clear of the window's traffic-light buttons in narrow windows.
- Model picker: a provider tab whose models come from more than one model service lists them under one header per service (`Anthropic · 13`, `Responses · 5`) instead of repeating the service name after every model, so a service called "Anthropic" no longer reads like the vendor of Qwen or GLM. Search results and favorites keep the per-row service label, and screen readers still hear it.
- OMO profiles: the picker entry sits first and names the model the profile resolves to in this instance (`Daily · Normal → Claude Opus 5.5`, or "no matching model"), using the same matcher OMO applies when a chat starts. The effort column shows the full entry when the selection has no effort levels, and truncated model names show their full name on hover.

## 0.2.77 — 2026-12-08

- OMO role routing works automatically: a category or agent without its own model now uses the first model from OMO's official recommendation chain that the bound model service offers, with the recommended thinking strength, and keeps it when you switch the chat model. Roles with no official match still follow the main model. Existing roles left empty switch to automatic routing, so lanes such as explore, quick and plan-reviewer may move to faster or stronger models; background memory follows the automatic quick model.
- OMO settings follow OmO Desktop: memory, subagent and routing settings are separate rows; Category & agent routing starts collapsed with a summary and lists categories before agents as single rows showing the effective model, labelled `(Auto)` when automatic. Each role's model, thinking strength and fallbacks open in a popover, an Automatic action clears its overrides, and the bulk official-recommendation control, per-role recommendations, model advice and role search are removed.

## 0.2.76 — 2026-12-08

- CoCode phone-control progress: when CoCode starts Cox with `COCODE_ANDROID_BRIDGE_ADDRESS_FILE`, Cox links to CoCode's private accessibility-bridge socket (`cox_link` v1) and reports the run state of every conversation whose current run used the `cocode-android` tools: running, waiting for approval/answer/secret, the other tool it is running, the latest assistant message (throttled to once a second), and completed / failed / interrupted. CoCode's on-screen overlay shows it, and its Stop button interrupts that run through the same `thread.stop` / `run.interrupt` path as the web UI. Phone tools are recognised across Claude, Codex, ACP, Pi/OMO and other adapters; recomputation is coalesced to once per 250 ms per thread, the link reconnects with backoff, and without the variable nothing runs.

## 0.2.75 — 2026-12-07

- OMO Native session history: the thread menu opens an OMO history dialog to edit assistant replies on the active branch, continue from the edited reply, switch between branch tips (workspace files stay unchanged), and download the native session as HTML. The timeline and the next turn's context follow the selected branch, and Edit from here keeps working on prompts sent after a branch switch.
- OMO private secret input: extensions that request a secret get a masked card in the thread; the value goes straight to the requesting extension, stays out of chat, transcripts and Cox state, and Decline returns a cancelled result.
- OMO and Pi service tiers: models whose Model Services gateway reports service tiers offer a Standard/Fast choice, and Fast sends `service_tier=priority` upstream.
- OMO subscription limits: ChatGPT and other subscription windows reported by OMO appear in thread usage details with per-account labels such as `ChatGPT 7d` and `ChatGPT (second) 7d`.
- OMO model routing: Settings > Providers > OMO Native shows each role's effective model and whether it comes from an override, falls back to the provider default, or is unresolved.

## 0.2.74 — 2026-12-07

- Port T3 upstream updates (`69cff07beb7f..9e6c4996610c`, 123 ported / 48 excluded across 171 reviewed commits): first-use lazy loading for all six built-in source-control drivers, deferred Web dialogs/panels/mini-player/review-comment chunks, PR Timeline and Code tab fold/scroll/tree restoration across thread switches, collapsible tool groups after settled failed turns, routine trace span sampling and throttled browser trace uploads, Korean CP949 legacy encoding detection, OpenCode WAL checkpoint usage retention, Muse Auto mode, Forgejo and GitCafe PR checkout command linking, Unicode decomposed-accent search across models/projects/ capabilities/file picker, and `vite-plus` 1.9.0 / `@vitest/browser` 5.1.2.
- Preserve Cox desktop/mobile wrappers, local/password authentication boundaries, Effect 4.1.6 patch, `Node 26.12.1` / `pnpm@12.14.0` toolchain contract, bilingual Cox i18n, and raw non-UTF-8 workspace search handling; exclude WSL integration by policy.
- See the [commit-by-commit audit](docs/upstream-audit-2026-12-07-r2/README.md) for all 171 reviewed upstream commits and dispositions.

## 0.2.73 — 2026-12-07

- Port T3 upstream updates (`0667e88b047a..69cff07beb7f`, 187 ported / 107 excluded across 294 reviewed commits): compact shell change-log deltas, folded turn replies and preview-compacted tool outputs, sparse `ServerConfig`/settings/keybinding overrides, incremental terminal attach and preview frame pause/dedupe, gated VCS diff fetches with per-file content fingerprints and split-index preservation, multi-host prompt links, `Cmd/Ctrl+Enter` send-and-next-thread, working-shelf running subagent badges, cross-client read dismissal for desktop notifications, OpenCode 2 cold-start usage limits, Antigravity runtime 1.3 family alias resolution and usage-access gating, Office/Word archive preview hardening, and SQLite migrations `115_WorkflowRunResultPreviews`, `116_DropCommandReceiptSequenceIndex`, and `117_StripStoredToolOutputImageBytes`.
- Preserve Cox desktop/mobile wrappers, local/password authentication boundaries, Effect 4.1.6 patch, bilingual Cox i18n, OmO Native runtime/subagent/workflow/memory features, and `v0.2.66`–`v0.2.72` Cox-owned improvements; exclude WSL integration by policy.
- See the [commit-by-commit audit](docs/upstream-audit-2026-12-07/README.md) for all 294 reviewed upstream commits and dispositions.

## 0.2.72 — 2026-12-07

- Restore Model Services name and pricing resolution in Usage breakdowns: `cox-ms-…` (Codex, Claude Code) and `cox/cox-ms-…` (OMO Native, Pi) usage again shows the configured model and service names and is priced at the configured rate in both plain and daily pre-aggregated summaries. Existing history picks this up without clearing caches, saved summaries and daily rollups recompute when Model Services names, prices or bindings change, token totals and per-provider rows are unchanged, and models without a valid rate stay unpriced.

## 0.2.71 — 2026-12-06

- When resuming from mobile suspension, `EnvironmentSupervisor` starts a concurrent single-route replacement socket if the live probe stays unanswered past `500ms`, adopting whichever answers first and closing the loser cleanly without waiting out the full probe timeout.
- Snapshot external regular files referenced by symlinks inside `userdata` alongside their SQLite `-wal`, `-shm`, and `-journal` sidecars during desktop backend and macOS client updates, restoring pre-upgrade database and WAL state on rollback.
- Add migration `114_ProjectionProjectsCustomTitle` and `OrchestrationProjectShell.hasCustomTitle` so manually renamed project groups keep their custom label when additional checkouts or worktrees join the repository group.
- Clarify Simplified Chinese thread snooze (`稍后处理`), settle (`搞定` / `已搞定` / `恢复对话` / `自动标为已搞定`), and working-section (`工作中`) labels in `apps/web/src/i18n/zh.ts`.
- Inject per-thread `COX_THREAD_ID` (alongside `T3CODE_THREAD_ID`) into eligible Codex stdio MCP server environments and reload loaded native Codex threads via `thread/unsubscribe` and `thread/resume` when a pinned stdio MCP server is removed.

## 0.2.70 — 2026-12-06

- Resolve PATH symlinks into Cox's managed Codex runtime directory to the active managed release, maintain a stable `tools/codex/current` link across managed upgrades, and include eligible Cox-managed runtimes in Settings → Providers → Update all.

## 0.2.69 — 2026-12-06

- Port T3 upstream updates across bounded orchestration reads, ACP/Claude/Cursor/Muse provider lifecycles and usage history, model mentions (`model:provider/slug`), pending-question custom answer and attachment preservation, command palette thread drag and shortcut numbering, file/archive/Office/HTML previews, Forgejo deleted-branch pull request lookup, `cox --version` fast path, and SQLite message search index maintenance.
- Preserve Cox desktop/mobile wrappers, local/password authentication boundaries, Cox i18n, OmO Native P0–P2 runtime/subagent/workflow/memory features, and provider runtime updates; defer WSL integration by policy.
- See the [commit-by-commit audit](docs/upstream-audit-2026-12-05/README.md) for all 249 reviewed upstream commits and dispositions.

## 0.2.68 — 2026-12-06

- Support native multi-question, multi-select, and non-blocking `ask_user_question` prompts, preserve session and path permission options, set `SENPI_PROMPT_SURFACE="app"`, and fail closed on OMO memory security patches.
- Sync OMO Native 5.1.83 official role model chains, add sequential per-role fallback model lists with gateway fallback support, and expose configurable subagent nesting depth and worktree isolation.
- Add subagent redispatch and child-thread console controls with tool-argument transcripts, preserve `firstRunAt` on repeating `schedule_prompt` intervals, and discover/import external local OMO session history.
- Add the OMO Memory Inspector for viewing and committing `$MEMORY_DIR` notes, render collapsible Kibitzer `<recalled-memory>` cards in chat, surface OMO Browser Bridge status and one-click stop, and bridge `show_html_page` to inline `html_render` alongside `/btw` and `setWidget` banners.

## 0.2.67 — 2026-12-06

- Update eligible provider runtimes from their version badge in Settings → Providers, with installed and available versions, progress, errors, and manual instructions when Cox cannot perform the update.

## 0.2.66 — 2026-12-05

- Control individual OmO Native subagents from thread details: inspect their available records and token usage, direct a message, or stop one subagent without stopping the parent.
- Start a parallel OmO workflow from the chat draft and open the assigned subagent from a task graph node.
- Pick an opt-in OmO main-agent model profile for new sessions without overriding existing sessions, explicit picks, or gateway bindings. See [OmO Native in Cox](docs/user/omo-desktop-workflows.md).

## 0.2.65 — 2026-12-05

- Restore the Desktop client updates section inside the Settings About page so Cox Desktop packages show unified client and local backend update controls.

## 0.2.64 — 2026-12-05

- Port T3 upstream updates to chat orchestration, side chats, queued turns, restart and stop semantics, pull request review and markdown rendering, office/document previews, Git/VCS status broadcasting, workflow runtime, and settings navigation.
- Preserve Cox desktop/mobile wrappers, local/password authentication boundaries, Cox i18n, and standalone model-service and provider routing; defer WSL integration by policy.
- See the [commit-by-commit audit](docs/upstream-audit-2026-12-04/README.md) for all 552 reviewed upstream commits and dispositions.

## 0.2.63 — 2026-12-04

- Restore the standalone Cursor provider with Cursor SDK 1.5.4. Existing Cursor instances can use their saved settings and resume conversations.

## 0.2.62 — 2026-12-04

- Keep queued and newly sent prompts visible as replies arrive. Loading older history reconciles the original prompt, including messages from older Cox versions.
- Preserve the position of mid-turn steering messages and recover missing prompts when background notifications arrive.

## 0.2.61 — 2026-12-04

- Run official Grok Build 2.x through the existing Cursor CLI provider identity, with verified Cox-managed installation, optional automatic updates, and protection for live sessions.
- Retire the standalone Cursor SDK and legacy Grok ACP providers without deleting their saved settings or conversation history. See [Grok Build in Cox](docs/user/grok-build.md).

## 0.2.60 — 2026-12-03

- Find compatible official Codex packages beyond the first GitHub Releases page and report rate limits separately from network errors.
- Show accurate backend download sizes and speeds during Windows setup and updates. The first-launch fix requires Cox Desktop 0.2.49.

## 0.2.59 — 2026-12-03

- Port T3 improvements to chat history navigation, queued messages, tool details, Git and pull request workflows, themes, and keyboard interactions.
- Add arrows and labels to image annotations and attach saved Browser screenshots and recordings to a chat.
- Speed up session reconnection and preserve native steering and background work in ACP adapters.
- See the [commit-by-commit audit](docs/upstream-audit-2026-12-03/README.md) for the upstream scope and verification.

## 0.2.57 — 2026-12-02

- In Cox chats and `/computer` side chats, prefer Cox Desktop for the user's desktop,
  screen, and existing browser windows, even when another computer-control MCP is available.
- Make the read-only Cox computer status tool directly visible in deferred MCP sessions.
  Report unavailable, blocked, or stopped control rather than silently switching controllers.
  Background input remains the default; foreground still requires explicit approval.

## 0.2.56 — 2026-12-02

- Keep computer control in the background by default, without reusing prior foreground grants.
- Select controls by native identifier or exact role, name, and ancestor; stop on ambiguous
  matches. Inspect a window crop without creating a clickable frame.
- Resume interrupted computer workflows from verified checkpoints without replaying uncertain
  writes. The new desktop capabilities require Cox Desktop 0.2.48.

## 0.2.55 — 2026-12-01

- Group guarded accessibility operations, including text, supported choices, checkboxes,
  menu opening, and UI assertions, in one local computer workflow. Return partial progress
  when the target changes, the user intervenes, or verification fails.
- Keep private screenshot identities and document insertion checkpoints. Check an attempted
  insertion before replaying it; do not repeat an ambiguous non-idempotent write.
- Show computer-task timing in thread details; distinguish measured model timing, computer-tool
  spans, approval waits, and elapsed task time.
- Cox Desktop 0.2.47 can attach a user-selected window or region to the draft and approve
  computer control by app. Its optional, packaged Linked Chrome extension shares one
  explicitly selected tab, with separate user confirmation for clicks and file choice.
- See the [isolated two-image workflow check](docs/user/computer-workflow-verification.md).

## 0.2.54 — 2026-12-01

- Fill and verify up to six accessible text fields in one Cox Desktop computer tool call, with
  optional capture and explicit progress on interruption. No automatic submission or replay.
- Save computer screenshots to a private local path for immediate handoff; inline previews are
  optional. The desktop overlay distinguishes local actions, model waits, user input and approval.
- Use `/computer` to start a scoped side chat without replaying the main thread to the provider.
  See [computer tasks and latency measurement](docs/user/computer-task-context.md).
- Batch filling and the revised overlay require Cox Desktop 0.2.46.

## 0.2.53 — 2026-11-30

- Selectively port the November 30 T3 batch: 144 of 339 upstream commits adapted. See the
  [per-commit review](docs/upstream-audit-2026-11-30/README.md).
- Isolate Codex model caches by provider home, settle interrupted Codex plans and incomplete
  responses correctly, and select musl assets for managed ACP installations on Alpine.
- Retry an interrupted worktree setup without stranding queued messages, preserve the explicit Stop
  action during retries, and keep terminal and thread state in sync across reconnects.
- Keep large-file line jumps and pending search results stable, improve queued-message steering and
  citations, and fix Git, scheduler, preview, and localization edge cases.
- Preserve the recently merged deleted-thread trash and restore flow from Cox main.
- Recognize the official bundled Senpi layout in current OMO Native installations while retaining
  support for earlier pinned engines.

## 0.2.52 — 2026-11-29

- Oh My Pi installs as the verified standalone musl binary on Alpine and other musl Linux hosts,
  such as the local environment in CoCode; other platforms keep the npm and Bun install.

## 0.2.51 — 2026-11-29

- Port the November 29 T3 batch: 474 of 580 upstream commits ported and 13 already covered by
  Cox; see `docs/upstream-audit-2026-11-29`. Effect moves to 4.1.6 and commands launch through its
  proxy process.
- Threads carry their own MCP servers and skills with settings defaults. MCP servers reference
  environment variables instead of stored keys, and agents can add or switch a server for one
  project.
- Cox warns when the machine is short on memory or disk, or overloaded, in the sidebar and Thread
  Details, and `cox_environment_read` reports the machine's load to agents.
- Save files from chat and the file panel to your machine, draw on image attachments before
  sending, open Markdown files as a rendered preview, attach a folder from the composer, customize
  sidebar thread rows and snooze a thread indefinitely.
- Azure DevOps CLI commands are scoped from the checkout's remotes.
- Cox starts on Node builds without GB18030 support, and imported models.dev prices average paid
  prices when providers disagree.
- Fixes for Antigravity, Claude, Codex, Cursor, OpenCode and Pi sessions, delegated tasks, Office,
  EPUB and RTF attachment text, pull requests, localization and many previews.

## Desktop 0.2.45 — 2026-11-29

- Spellcheck follows the operating system's languages on Windows and Linux.

## 0.2.50 — 2026-11-28

- OMO Native waits for its session transcript header before a turn starts, so a first turn no
  longer stays running forever when OMO reports its completion as not persisted.

## 0.2.49 — 2026-11-28

- Port the November 27 T3 batch: 336 of 409 upstream commits ported and 22 already covered by
  Cox; see `docs/upstream-audit-2026-11-27`.
- File previews unlock password-protected documents, files download from the Files panel and chat
  file links, chat tables copy as PNG, and EPUB previews show captions.
- Select several side-panel tabs at once, and sidebar folders list six threads with Show more and
  Show less.
- Status- and run-filtered turn-item reads use an index instead of walking a long thread.
- Fixes for Antigravity, Claude, Codex, OpenCode and Pi sessions, delegated tasks, Git actions, PR
  reviews and filters, Markdown, Word, RTF, ODT and EPUB previews, keyboard shortcuts on non-Latin
  layouts, and the web browser test suite's dependency prebundling.

## 0.2.48 — 2026-11-27

- Usage counts a Pi-format session once when the same transcript is present in both the Pi and
  OMO session directories. Totals, trends, model breakdown and sources no longer show a duplicate
  row with doubled tokens and estimated cost; shared copies are credited to OMO. Usage saved by
  earlier versions, including history of deleted transcripts, is kept and deduplicated without
  clearing the cache.

## 0.2.47 — 2026-11-27

- Port the November 26 T3 batch: 366 of 487 upstream commits ported and 12 already covered by
  Cox; see `docs/upstream-audit-2026-11-26`.
- Workflows (Labs) gain question kinds with described choices, required reasons and links, run
  tags and subjects to filter and look runs up by, named pools that queue runs over a limit, and
  withdrawing a question without cancelling its run. Answers record who gave them.
- Worktree layout commands run only after a person approves the exact command text.
- Run settle, pin, snooze and other thread actions from the command palette, hide the sidebar by
  dragging it, cycle terminals with shortcuts and copy paths from the file sidebar. Thread search
  matches a quoted phrase.
- File previews read GBK and GB18030 text, and startup shows database migration progress.
- Fixes for Claude, Codex, Cursor, OpenCode, Pi and Antigravity sessions, delegated worktrees, PR
  reviews, terminal paste, Escape and IME handling, and many previews. Analytics honors
  `DO_NOT_TRACK`.
- Fix test races in the web browser suite, including a mid-run Vite dependency reload, and the
  read-only file view's line reveal.

## Desktop 0.2.44 — 2026-11-28

- The packaged app ignores Node inspector flags.
- The startup page shows database migration progress.

## 0.2.46 — 2026-11-26

- Importing models through a gateway fills parameters and prices from models.dev for models that
  many providers relay with conflicting values, such as the DeepSeek V4 series: Cox uses the
  vendor's own models.dev entry. Direct connections to `api.deepseek.com` use DeepSeek's entries.

## 0.2.45 — 2026-11-26

- Model services route each model through the protocol configured for the service, whatever
  endpoint types the gateway's model list declares. Models on a single-protocol service no longer
  fail with "No compatible protocol is configured for this model.", including models imported
  before this release.

## 0.2.44 — 2026-11-26

- DeepSeek Harness binds to Cox model services: pick a service and default model when adding or
  editing the provider, switch between the service's models inside a thread, and send images to
  models that accept them.
- DeepSeek Harness usage appears on the Usage page, and its project and user skills appear in
  the `# Changelog

menu.

- Steering a running DeepSeek Harness turn adds the message to that turn instead of restarting
  it.
- The DeepSeek Harness provider settings list the project's existing dsh sessions and import
  them as threads that continue the original session.
- DeepSeek Harness subagents appear as subagent cards with their task and status.
- `/compact` compacts DeepSeek Harness threads; before this it failed to start.

## 0.2.43 — 2026-11-26

- Failed Cox MCP tools called from OMO `eval` cells report `hasError: true`, so code that checks
  the flag stops on a failure such as `computer_screenshot` of a missing window.
- Find in the file preview scrolls to matches below many wrapped lines on slow machines.
- The computer-control changes listed under 0.2.39 were first published in 0.2.40; 0.2.39 was
  never released.

## 0.2.42 — 2026-11-26

- Cox Desktop on macOS now restores computer control after restarting to apply a backend update or grant permissions. Settings show the engine startup error and offer a restart when recovery is needed.

## 0.2.41 — 2026-11-25

- OMO sessions that wait on a background terminal or monitor are no longer stopped after two idle minutes, which also killed the terminals and servers they were waiting on. Cox keeps such a session for up to four hours.

## 0.2.40 — 2026-11-25

- New DeepSeek Harness provider. Cox installs DeepSeek Harness 0.2.2-rc.5 with the pinned
  dsh-acp-plus ACP bridge in its tools directory, and each instance takes a DeepSeek API key,
  endpoint and harness home.
- DeepSeek Harness threads show plan cards, todo lists, command output, dsh slash commands
  (`/compact`, `/goal`, `/permission`, `/plan`, `/feedback`), plan mode and `ask_user_question`
  forms with free-text answers, and generate titles with the harness.
- Supervised, auto-accept-edits and full-access map to the harness's read-only,
  workspace-write and danger-full-access permission presets, so supervised threads ask before
  every change. Sessions resume with `session/load` after a server restart.

## 0.2.39 — 2026-11-25

- Computer control input tools accept `delivery: "background" | "foreground"`. When an app has
  several windows, keystrokes and shortcuts work in the foreground after the user allows it once
  per window and thread.
- Computer control failures carry specific codes (`not-found`, `stale-frame`, `stale-ref`,
  `ax-not-found`, `ax-unsupported`, `ax-action-failed`, `capture-failed`, `user-intervened` and
  more) with recovery steps that match the available tools; Labs settings are suggested only for
  settings problems.
- `computer_screenshot` reports a missing window as a structured tool error instead of
  `Internal error`, and an unavailable engine reports its state and error message.
- `computer_windows` returns bundle ids and matches the app filter against the localized name,
  bundle id or English bundle name.

## Desktop 0.2.42 — 2026-11-25

- The computer control engine starts on demand, restarts after an unexpected exit and is
  started again by Re-check, so an enabled switch no longer leaves the engine silently stopped.
- Labs shows the engine state and its error when the engine is not running.
- Foreground delivery requested by an input tool shows the same confirmation as
  `computer_foreground`; the window list settles briefly on macOS so recently closed windows
  drop out.
- A computer request whose desktop handler fails is answered with an error instead of waiting
  for the two-minute timeout.

## 0.2.38 — 2026-11-25

- Let CoCode on Android release its wake lock while the local Cox runtime is idle. Agent turns and terminal processes wait for Android to confirm the lock before starting. Enabled schedules with a pending run keep the device awake so they can run on time.

## 0.2.37 — 2026-11-25

- Port the November 25 T3 batch: 86 of 122 upstream commits ported and 4
  already covered by Cox; see `docs/upstream-audit-2026-11-25`.
- Starting providers show their real startup step and logo, and multi-select
  questions can be answered with nothing checked.
- GitLab reviews pin approvals to the reviewed head and post no line comments
  once the head has moved; pull request review drafts and unfinished inline
  comments survive a reload.
- Workflow changes require the broadest caller mode, and a workflow hook starts
  at most 60 runs a minute.
- Fixes for delegated tasks, `/clear` in handoffs, Claude, Antigravity,
  OpenCode and Pi sessions, Escape and IME handling in Settings, pull requests,
  diffs and the command palette, and attachments and previews.
- Close waits for stale desktop backup cleanup, and Codex driver tests no longer
  need the Codex CLI on PATH.

## 0.2.36 — 2026-11-24

- Install Codex from a manually configured provider and update the runtime Cox manages.
- Detect new OMO Native and Cursor CLI versions and update Cox-managed installations in Providers.
- Enable Codex memories by default. Explicit memory settings and launch flags keep their precedence.

## Desktop 0.2.41 — 2026-11-24

- ⇧⌘V (Paste as Text) pastes plain text in the composer on macOS again.
- A macOS backend that froze recovers when Cox Desktop is opened again, and a
  backend whose launcher died exits even when its shutdown hangs.
- Native context menu labels show ampersands, and Cox Desktop declares Apple
  Events access for computer-use cleanup.

## 0.2.35 — 2026-11-24

- Port the November 24 T3 batch: 256 of 362 upstream commits ported and 22
  already covered by Cox; see `docs/upstream-audit-2026-11-24`.
- Durable workflows (Settings → Labs, off by default): agents and the `cox`
  CLI can run multi-step workflows that survive restarts, with their runs shown
  in the web UI.
- Outside agents can poll or stream milestones as MCP events, or receive them
  through signed webhooks. Agent feedback reports are kept on this machine
  after scrubbing and are never uploaded.
- Security: remote logins and webhook tokens stay with their own host, API
  request bodies have a 1 MiB default limit, revoking other sessions also ends
  sign-ins in progress, and Windows system tools run by absolute path.
- Fixes for checkpoints, delegated tasks, queued messages and steering, ACP
  memory use, Antigravity, Claude, Codex, Cursor, OpenCode and Pi sessions,
  Office, RTF, EPUB and TIFF attachments and previews, pull requests, the
  sidebar, settings, keyboard and IME handling.

## 0.2.34 — 2026-11-23

- A model response that loses its connection partway through no longer ends
  the turn. OMO, Pi and Oh My Pi retry it themselves again, and OMO stays on
  the selected model instead of falling back to another one. Codex reconnects
  once. HTTP failures are still retried only by the model gateway, so a
  request that already used up the gateway's retries is not repeated several
  times.

## 0.2.33 — 2026-11-23

- Model services no longer have an Ignore state. Upgrading removes previously
  ignored models from the local catalog and repairs references to those models.
  An agent whose binding loses every model is disabled until reconfigured.
- Review failed model tests before deleting their models. Deletion requires
  confirmation and keeps models required by agent bindings.
- The models.dev sync button wraps on narrow screens so its label stays visible.

## 0.2.32 — 2026-11-23

- Service updates no longer stop when a release changes the database schema.
  Cox always backs up the database first, takes a final snapshot after the
  service stops, and restores it if the new version does not become healthy.
  Updates that would downgrade the schema are still refused. Servers on an
  older version need one manual upgrade before this applies.

## 0.2.31 — 2026-11-23

- Port the November 23 T3 batch: 72 of 86 upstream commits ported and 3
  already covered by Cox; see `docs/upstream-audit-2026-11-23`.
- Chat Markdown renders through static islands with one shared tooltip, so long
  conversations render faster. Math still renders with KaTeX in chat and in
  response images.
- Pasting from Word inserts text instead of an image, a paste with text and a
  picture keeps both, and sends wait for image uploads to finish.
- A new thread's first message and a queued send-now or steer survive a
  dropped connection, and idle connections behind a reverse proxy no longer
  drop every 60 seconds.
- Fixes for checkpoints, conversation rewind, delegated tasks, slash commands
  with pending context, ACP mode changes and handshakes, and Claude, Codex,
  Cursor, OpenCode, Pi and Antigravity sessions.
- Fixes for Word and RTF attachments, GitHub and GitLab pull requests, the
  sidebar, scheduled task and project action editors, keybindings and
  filesystem browsing.

## Desktop 0.2.40 — 2026-11-23

- Computer control now works on Windows. Settings → Labs shows a Windows setup
  guide for screen capture, UI Automation and the stop shortcut, and
  Ctrl+Alt+Shift+Esc stops input. Apps running as administrator are refused
  with a clear message unless Cox also runs as administrator.
- Background input no longer interrupts what you are doing in another app:
  Cox waits until you pause before sending it, and the engine's own cursor is
  no longer shown over your work.
- A window you approve for foreground control now receives foreground input
  for the rest of that thread, and the approval no longer fails to raise it.
- Each input and element action is recorded in `computer-trace.jsonl` in the
  desktop log folder with its element role and the key window before and
  after, without page text.

## 0.2.30 — 2026-11-23

- Computer control errors name missing items in the platform's own terms and
  explain administrator-app refusals on Windows.

## Desktop 0.2.38 — 2026-11-22

- Computer control (experimental, macOS) moves to Settings → Labs. Turning it on
  opens a permission guide for Screen Recording, Accessibility and Input
  Monitoring with buttons that open each System Settings pane, rechecks when
  you return, and offers a restart when macOS needs one.
- Cox Desktop now runs the computer control engine itself. It downloads the
  official OMO engine on first use and verifies its checksum.
- A floating window shows the target window, the current step and the state
  of each operation, and links back to the thread. Its Stop button, the
  Stop Computer Control menu item and Control+Option+Command+Escape all stop
  input until you resume it.

## Desktop 0.2.37 — 2026-11-22

- Not published. The packaged app hung at startup because the backend
  supervisor imported a workspace package that the app does not include, and
  the Windows tests could not start the fake computer engine.

## 0.2.29 — 2026-11-22

- Agents that use Cox MCP tools (OMO, Codex, Claude, Pi and others) get the same
  computer control tools when Cox Desktop has it enabled. Each operation belongs
  to its thread; stopping or closing a thread drops its pending input, and a
  missing macOS permission is reported by name with the way to fix it.
- OMO no longer loads its own computer control component in Cox.

## 0.2.28 — 2026-11-22

- Not published to npm. The publish workflow's test run hit a race in the new
  desktop IPC test; 0.2.29 carries the same changes with the test fixed.

## 0.2.27 — 2026-11-22

- Let hosts that manage Cox upgrades disable Cox's own update checks with
  `COX_UPDATES_MANAGED_BY`.

## 0.2.26 — 2026-11-22

- Cox no longer creates Codex, Claude or any other built-in provider by
  default, so a machine without those CLIs stops showing provider start
  errors. Add providers in Settings or during onboarding. Configured
  providers, and Codex or Claude defaults you already used in threads, keep
  working after the upgrade.
- Resetting an added default provider keeps it instead of removing it.

## 0.2.25 — 2026-11-22

- Port the November 22 T3 batch: 217 of 351 upstream commits ported and 23
  already covered by Cox. The other 111 are excluded because Cox lacks the
  subsystem; see `docs/upstream-audit-2026-11-22` for every commit.
- A project can cover several repositories, with per-repository worktrees, Git
  actions, checkpoints and rewind. Existing single-repository projects keep
  working unchanged.
- Cursor SDK agents and text generation run out of process. Cursor background
  commands survive the turn and wake the agent when they exit, and Cursor no
  longer repeats its runtime instructions on every turn.
- File previews gain a copy button, clickable PDF links, and RTF, ODT, CSV and
  spreadsheet fixes. Drag selection in long files no longer breaks across
  scroll windows.
- Fewer Git processes for status, branch lists, diffs, push and pull. Branch
  pickers keep their list when no ref moved, and Changes reads each patch once.
- Fixes across ACP, Antigravity, Claude, Codex, Grok, OpenCode and Pi
  sessions, delegated tasks, queued messages and steering, pull request
  watches, storage cleanup, scheduled tasks, keybindings and attachments.
- Upgrade Effect to 4.1.5.

## 0.2.24 — 2026-11-22

- Add a Cursor CLI provider that runs the official `cursor-agent` over ACP,
  beside the existing Cursor SDK provider. Cox can install the official CLI,
  sign in through the CLI login link or use `CURSOR_API_KEY`, show each
  model's options, and display Cursor questions and plans.

## Desktop 0.2.36 — 2026-11-22

- Add an experimental OMO Computer Use option in the local macOS workspace.
  It starts disabled and uses OMO Native for window capture, input, and the
  system-wide stop shortcut.

## 0.2.23 — 2026-11-22

- Recognize OMO computer activity in the work log and enable the native tool
  only in opted-in macOS sessions owned by Cox Desktop.

## Desktop 0.2.35 — 2026-11-21

- Desktop windows are titled by instance, with the instance name before Cox,
  and the page title can no longer rename them all back to Cox. On Windows each
  instance gets its own taskbar group and pin.
- Clicking the Dock icon or launching Cox again focuses an open instance
  window. The connection list opens only when no instance window is open.

## Desktop 0.2.34 — 2026-11-21

- Not published. Packaged smoke still timed out waiting for DevTools. The
  packaged app failed to load its database migration log module.

## Desktop 0.2.33 — 2026-11-21

- Not published. Packaged smoke still timed out waiting for DevTools after the
  launch wait was raised to 120 seconds.

## Desktop 0.2.32 — 2026-11-21

- Not published. Packaged smoke could not attach to the app within 30 seconds
  (`electron.launch` timed out before DevTools was listening).

## Desktop 0.2.31 — 2026-11-20

- Closing a desktop connection window disconnects that instance and stops
  processes that belong only to it. Other connection windows keep their tasks
  and terminals. macOS leaves Cox in the Dock and does not restore the closed
  window; Windows returns to Connections instead of quitting every window.
  Quitting Cox and opening it again still restores the saved connection with a
  new local backend.

## Desktop 0.2.30 — 2026-11-20

- Not published. The packaged macOS smoke closed the window and then expected
  the next launch to start the saved local connection.

## 0.2.22 — 2026-11-21

- Skip the database backup by default when preparing a Cox service update. Keep
  the settings backup and offer a database backup for that update.
- Reload the current page after the updated Cox service passes its health check.

## 0.2.21 — 2026-11-20

- Keep explicit clears of ACP compaction summaries and errors when applying
  later tool updates.

## 0.2.20 — 2026-11-20

- Bring over selected fixes for thread navigation, queued edits, file previews,
  terminal reconnects, and source control workflows from the T3 fork audit.
- Let scheduled tasks use a fixed local time in a named time zone.
- Preserve Git submodule state in checkpoints and reclaim abandoned local update
  backup staging directories.

The [T3 fork audit ledger](docs/upstream-audit-2026-11-20/README.md) records the
upstream commits and their verification status.

## 0.2.19 — 2026-11-20

- Update the Cursor agent SDK to 1.4.2. A turn that passes its own MCP servers
  keeps the servers from Cursor's config, a saved Max Mode setting stays on,
  and nested subagents stop spawning without a bound.
- Send a follow-up into the Cursor run that is already going. Restarting that
  run remains available when you ask for it. `/compress` asks Cursor to
  summarize the conversation.
- A Max Mode tier still runs after Cursor changes the model list. A shell
  command that exits non-zero is recorded as failed, and a transport failure
  shows the diagnostic Cursor returned.
- After a Cursor turn is interrupted, the next message includes the request
  that left Cursor's history. Commit messages and titles retry without the
  sandbox when Cursor rejects sandboxing at send time.

## 0.2.18 — 2026-11-20

- Not published. Typecheck failed before the npm package was built. The Cursor
  changes shipped in 0.2.19.

## 0.2.17 — 2026-11-20

- Allow systemd user service updates when the home directory is a symlink. Before restarting, verify the effective startup command and report any drop-in files that override it.

## 0.2.16 — 2026-11-20

- Show model names in OMO task graphs instead of internal gateway identifiers.
- Import selected models from connections with an API key or custom headers.
  A preview still expires when the connection changes after fetching models.

## 0.2.15 — 2026-11-20

- A full disk no longer leaves a run stuck in Preparing. Closing a terminal
  stops the background jobs it started, and a machine without swap stops
  stalling every agent for hours.
- Whole-word search no longer misses files. Find in Thread matches a dotted
  capital I, and a match inside a wide table scrolls into view.
- A thread that finished while you were away opens at the end. PDF pages stay
  visible while the panel is resized. Ctrl+B reaches a focused terminal, and
  the terminal button reopens the drawer after the last terminal closed.
- Signed preview URLs stay out of request logs. A `gh` credential lookup no
  longer leaves a dbus daemon behind, and a provider status check stops after
  8 MB of output.
- A Codex goal turn stays paused after a restart. An image an ACP agent reads
  shows a preview, and a failed thread stays Failed while background work is
  still running.

## 0.2.14 — 2026-11-19

- Group sidebar threads by project and show folder rows on two lines by default.
- Hide successful tool calls and enable next-prompt suggestions by default.
  Saved preferences continue to take precedence.
- Download Cox service updates during active turns and restart immediately
  after confirmation. The confirmation explains that restarting interrupts
  active turns.

## 0.2.13 — 2026-11-19

- Official npm installations managed by a systemd user service can update from Settings → About without an opt-in flag.
- Cox checks for updates at startup and every hour. A small dot on the Settings gear opens About when an update is available.
- Update checks can retry after a client disconnects.

## 0.2.12 — 2026-11-19

- Keep the thread composer above the iOS home indicator. The tool row clears
  the screen corners, the page background still paints through that inset, and
  the extra padding drops away while the keyboard is open.

## 0.2.11 — 2026-11-19

- Preview the models returned by the selected gateway and import only the checked models. Existing catalog entries keep their configuration unless selected for update.
- Keep search, selection, and import controls usable in short mobile viewports.

## 0.2.10 — 2026-11-19

- Check the official Cox npm release from Settings → About.
- For an opted-in systemd user service, download and verify the release, then confirm a restart. Cox preserves startup arguments, backs up local state, and restores the previous startup command if the new version fails to become healthy.

## 0.2.9 — 2026-11-19

- Treat a generic upstream `openai` endpoint marker as the connection's OpenAI
  protocol. Responses connections no longer save those models as Chat-only, so
  refresh makes them available to OMO and Codex again. Explicit Chat or
  Responses markers still restrict the model.

## 0.2.8 — 2026-11-19

- Keep the settings and usage sheet headers below the status bar. The title
  and close button sit in the header's safe-area padding, and the settings
  footer stays above the gesture inset.

## 0.2.7 — 2026-11-19

- Show initial model-service waiting, including shared cooldown, instead of generic thinking.
- Distinguish initial responses from actual retry recovery in the timeline.

## 0.2.6 — 2026-11-19

- Keep the thread composer above the gesture bar. The page background still
  paints through that inset, and the extra padding drops away while the
  keyboard is open.
- Mobile taps no longer flash the browser highlight.

## 0.2.3 — 2026-11-19

- Keep settings, usage, dialogs, and other full-screen sheets clear of the
  status bar and the home indicator on mobile web and Cox Mobile. The phone
  model-service list keeps up and down controls and leaves dragging for a
  pointer.

## 0.2.2 — 2026-11-18

- Keep floating header buttons below the status bar. Sidebar and panel
  controls follow the top safe-area inset on the new-thread page and every
  other route.
- Show only the model name on the composer model pill. The connection name
  stays in the model picker, where it distinguishes models that share a name.
- Keep the mobile web page at the same scale when the keyboard opens and
  closes. The viewport scale is locked, and the composer field is at least
  16px so the browser does not zoom the whole UI on focus.
- Queue an image while a turn is still running. A screenshot pasted onto the
  timeline joins the composer, the queued row shows it, and the image is sent
  with that message when the queue starts.
- Keep the mobile composer at full size after the keyboard closes. The
  resting strip was dropping the attach button and shortening the placeholder.
- Improve contrast for mobile drawer and settings text.

## 0.2.1 — 2026-11-18

- Disable automatic first-turn planning in Cox-managed OMO instances so
  models such as Kimi K3.1 Pro can start a session with thinking enabled.
- Explain when an agent has no model services to add. Show the connection
  when choosing a default model, an OMO role model, or a conversation model
  from several sources. Reset the default to the first available model if
  its source or model is removed from the binding.
- Extend the mobile workspace to the physical bottom of the screen. The
  sidebar and chat backgrounds fill the home-indicator area, and only their
  content is inset by the safe area.

## 0.2.0 — 2026-11-18

### Breaking changes in the model gateway

- New and split model-center connections use a single upstream API protocol.
  Configure `protocol` on each connection. Legacy single-protocol connections
  migrate automatically. For an existing multi-protocol connection, review and
  confirm the split in Model Center. Cox keeps its legacy routing until the split
  and preserves existing bindings, credentials, and model aliases when splitting.
- An agent can use models from several connections, including across OMO roles
  and categories. Settings integrations should use `sources` for connection
  bindings and `defaultModelRef` with `serviceId` and `modelId` for the default.
  This settings format requires Cox 0.2.0 or later. Back up settings before
  upgrading if you need to return to an earlier version.
- Gateway clients should read the model IDs from `GET /api/model-gateway/v1/models`
  and send the returned ID. New bindings expose connection-specific IDs such as
  `cox-ms-…`, so two connections can offer the same upstream model ID. Existing
  IDs are preserved as aliases when an agent binding is migrated.
- For a multi-source agent using OpenAI Responses, `previous_response_id` and
  `conversation` IDs can only be reused while the gateway recognizes them for the
  selected connection and its current revision. If the gateway returns HTTP 422
  with `model_service_state_source_mismatch`, resend the conversation history
  without that ID.

### Other changes

- Configure input, output, cache read, and cache write prices per model, or
  sync prices automatically from models.dev. Manual prices take precedence.
- Remove the native floating Servers pill from Cox Mobile. The sidebar
  switcher still returns to the Connection Manager. Android system back does
  the same from the workspace root, and iOS shows a Back control above the
  page only when that page has no switcher or failed to load.
- Make connecting from Cox Mobile feel continuous. The saved-server row shows
  that it is connecting immediately, the environment check and session check
  run together, and the workspace fades in over a matching background instead
  of a blank flash. Short reconnect blips wait briefly before a banner appears.

## 0.1.106 — 2026-11-18

- Start an OMO Native instance when a role's thinking strength is not offered
  by its model. The strength is ignored for that role and the instance status
  names the roles to correct, instead of the whole instance failing to start.
- Say why OMO Native could not start. The status now carries the reason OMO
  reported, and a start that takes longer than 30 seconds is reported as a
  timeout.
- Report in the conversation when automatic memory could not be set up for an
  OMO Native session. Before, memory was silently off while the setting still
  showed it on.

## 0.1.105 — 2026-11-18

- Keep an enabled OMO Native binding enabled when its model service has no
  warning. An empty warning was stored as a present value, which the provider
  settings rejected, so a working binding was shown as disabled. A warning that
  later clears is removed.
- Wait until the published package can be downloaded before desktop combination
  builds package it, so a brief registry delay does not drop the installers.

## 0.1.104 — 2026-11-18

- Reconnect without asking the environment descriptor again when the server id
  is unchanged. A replaced server is still rejected from its config id.
- Keep retrying a remote server that the browser reports as offline, up to six
  one-second attempts, then wait for the network or a manual retry.
- Notice a silent WebSocket within about a second after 15 seconds without a
  frame. A short return to the app probes the live session for 3 seconds.
- Start the shell socket beside its HTTP snapshot, and resume from the cached
  sequence when that cursor is still valid. A gap that is too large still
  falls back to a full snapshot.
- Leave an unsent composer draft in place while reconnecting. It is not sent
  until you send it again.

## 0.1.103 — 2026-11-18

- Tell the mobile shell when the page provides its own server switcher, so a
  current native app can hide the floating Servers pill.
- Reopen a phone sidebar after Escape finishes closing it, and keep the
  right-panel tab bar clear of the floating sidebar button.
- Fail in-flight MCP calls when an ACP turn stops, give up on a disconnect
  after five seconds, and cancel interrupted response bodies.
- Keep truncated document text well-formed, preserve Unicode whitespace in CLI
  arguments, page GitHub diff files at 30, find `agy` on `PATH`, skip settlement
  of deleted threads, and mark a parent task waiting when its child is.
- Bound HTML preview, favicon, merge-credit, and signed URL checks. A settings
  patch that names a secret reference also needs provider-management authority.

## 0.1.102 — 2026-11-17

- Point the phone smoke test at the header controls after the session bar was
  removed, so threads, changes, and the terminal are opened from there.
- Retry a 404 while desktop packaging downloads the published Cox tarball, so
  a slow registry edge does not fail the combination builds.

## 0.1.101 — 2026-11-17

- Polish the phone chat screen: roomier message type, compact tool rows, and a
  goal card with a title, state color, and a clamped body that still opens the
  full status list.
- Remove the bottom session bar. Threads, new chat, changes, and the terminal
  stay on the header and in the sidebar, and the server switcher moves into the
  sidebar so it no longer covers the composer. The composer sits on the safe area.
- Let the thread title use the width between the sidebar button and the panel
  icons, and keep the square icon on the stop button.

## 0.1.100 — 2026-11-17

- Finish OMO turns whose first idle-wait settlement missed a still-busy
  `get_state`. The settle probe retries while streaming or queued input remain,
  and a later native `done` still emits `agent_settled` instead of being treated
  as a duplicate.
- Pin desktop combination builds to the published Cox npm packument instead of
  waiting on the delayed `latest` dist-tag, retry until that version is readable,
  and allow attaching those installers to an existing Cox GitHub release.

## 0.1.99 — 2026-11-17

- Accept official OMO Native `omo-ai` 5.1.69 or newer instead of pinning an exact
  runtime. Install now tracks `latest` with a minimum version, and memory
  integration uses structural feature detection with a status warning when a
  safety patch cannot be applied.
- Preserve `GIT_CONFIG_KEY_*` while sanitizing OMO memory environment secrets so
  git configuration from `GIT_CONFIG_COUNT`/`VALUE` stays consistent.
- Hand agents a loopback model-gateway URL when Cox listens on `0.0.0.0`, `::`,
  or a LAN address. Reject non-loopback gateway clients, compare tokens in
  constant time, bind a session suffix to the issuing instance, and return 400
  for malformed Gemini model paths.
- Keep an OMO instance enabled when only some bound role models become
  unavailable, preserve the selection, and surface a warning. Isolate OMP
  `config.yml` parse and write failures per instance instead of failing every
  binding.
- Accept Oh My Pi 18.20.2 or newer, including 18.22.0. Native OMO and OMP
  compatibility tests run in CI against the minimum and latest verified
  versions.
- Fail closed on Android WebViews without `MULTI_PROFILE` during Cloudflare
  Access preflight instead of sending cookieless login requests.

## 0.1.98 — 2026-11-17

- Prevent legacy gateway model discovery from following redirects and forwarding
  credentials to an unexpected destination.
- Restore CI browser dependencies, mobile smoke build prerequisites, migration
  expectations and notification-setting defaults.
- Include mobile-friendly navigation, touch terminal controls, viewport-safe
  sheets, upload recovery, Web Push and authenticated webhook notifications
  added since 0.1.97.
- Isolate idle ACP child-session output from the root conversation while
  preserving loaded/resumed session replay.
- Normalize bare relative Add Project directories against the home directory
  consistently.
- Prioritize custom thread-title instructions over generic title formatting.
- Record asynchronous setup completion immediately while retaining Cox's
  existing branch-name timeout.

## 0.1.97 — 2026-11-16

- Keep state-bearing Responses requests on an allowed native Responses route,
  and select allowed native Anthropic routes for token counting before applying
  model-family preferences. Reject unavailable native routes without bypassing
  service or model protocol restrictions.
- Preserve Gemini prompt safety blocks without retrying them. Converted safety
  results retain their destination protocol's refusal or incomplete status.
- Validate Responses output completion and snapshots, Anthropic block lifecycles,
  Gemini candidate termination and tool-call arguments in both the gateway and
  native protocol bridge. Truncated replies retain their incomplete status.
- Fit converted Anthropic thinking budgets below the final output limit and
  disable thinking when that limit is too small. Restrict `ultra` to `max`
  conversion to the explicitly supported GPT Sol aliases.
- Protect model discovery's existing manual-redirect policy with real HTTP
  credential-isolation tests for same-origin and cross-origin redirects.

## 0.1.96 — 2026-11-15

- Add Oh My Pi (`omp`) as an independent, disabled-by-default provider with
  English and Chinese setup, model selection, credentials and usage reporting.
  Settings installs the tested `@oh-my-pi/pi-coding-agent 18.20.2` and required
  Bun 1.4.4 into Cox's tools directory, including cancellable installation and
  verification of an existing managed runtime.
- Share central model services with Oh My Pi using its native `models.yml` and
  `config.yml`, isolated per-instance sessions and scoped gateway credentials.
  Native streaming, MCP tools, approvals, child tasks and Todo updates use Cox's
  existing provider interfaces.
- Preserve Oh My Pi's native completion and background-work boundaries, emit a
  single native approval, and translate its inclusive fork boundary so fork and
  rollback exclude future user input. Stop withdraws queued messages and reports
  their cancellation before the session can resume.

## 0.1.95 — 2026-11-15

- Multi-protocol model services now use the explicit service and model protocol
  intersection to determine availability while treating model family (`gpt` →
  OpenAI Responses then OpenAI Chat, `kimi` → OpenAI Chat, `gemini` → Anthropic
  Messages then Gemini, others → Anthropic Messages) strictly as a preference
  order. Model discovery supplements each family's primary protocol when enabled
  on a multi-protocol service (normalizing endpoint-type aliases), connectivity
  tests and OMO Memory / Pi / OpenCode / gateway configurations resolve through
  the same rule, and `ModelServiceGateway` falls back boundedly before any
  output is selected when an upstream channel rejects an unsupported endpoint
  (`404` other than `model_not_found`, `405`, `501`, or explicit
  `unsupported_protocol`) without treating `401`, `403`, `429`, quota or context
  overflow errors as protocol failures. Empty or disjoint protocol sets still
  return HTTP `422` and unbound models return HTTP `403`.
- Rebinding a provider instance across model services or toggling an instance
  off and back on no longer leaves live OMO or provider sessions reusing
  revoked `COX_MODEL_SERVICE_KEY` credentials and failing follow-up turns with
  HTTP `401`. `ProviderInstanceRegistry` and `ProviderSessionManagerV2` now
  track credential generations behind a single-flight settings reconciliation
  barrier, retiring stale sessions for the affected instance only and resuming
  persisted native conversation history, worktree, model, thinking selection and
  buffered background wakes on a fresh runtime while leaving unrelated settings
  updates undisturbed.

## 0.1.94 — 2026-11-15

- Selective upstream T3 adaptations across 41 behavior units (41 commits through
  `52451a7909`; see `UPSTREAM_PORTING_20261115.md`):
  - **Shared & privacy**: convert inline code paths like `docker/Dockerfile` into
    file chips, resolve relative Codex citations with filename punctuation, block
    `.localdomain` hosts from leaking to external favicon services, default
    schemeless loopback preview URLs to HTTP, and compare prerelease semver
    identifiers without locale or precision loss.
  - **Client runtime**: retry failed terminal resizes, deliver MCP app image
    results instead of hanging, preserve integer precision beyond `2^53` in tool
    outputs, and release shared terminal grids when views close.
  - **Providers (ACP, Cursor, Claude, Codex & core)**: keep the server running
    when the Cursor SDK aborts a stalled request (`onStall`), allow retrying
    failed MCP-over-ACP disconnects, exclude bypass-permissions options on Devin
    ACP plan approvals, prevent ACP cancels from overtaking prompts, survive
    blank ACP stdout lines, accept `..agent`-prefixed managed registry binaries,
    keep Claude monitor threads waiting between updates, cap handoff work reserve
    on small context windows, settle unfinished Codex web searches and plan items
    at turn end, report pre-`initialize` Codex exits instead of `EPIPE`, surface
    crashed Codex handlers/transport workers without hanging, and sanitize
    non-string MCP tool JSON Schema enums for Gemini.
  - **Server, Git, MCP security & orchestration**: reject disallowed browser
    `Origin` headers on `/mcp` with HTTP `403` before auth and CORS, reject MCP
    OAuth resources with empty `#` fragments, report restart-continued tasks
    accurately in `task_status`, regenerate empty persisted server secrets
    atomically on startup, retire unreadable outbox effects without blocking later
    thread work, keep queued runs gated behind failed worktree setup, close open
    approval/question cards when stopping stalled runs, recover abandoned turns
    from interrupted/cancelled runs, clear continuously printing terminals without
    hanging, fork post-checkpoint Git status refreshes off the turn critical path,
    show untracked files when `status.showUntrackedFiles=no`, refuse unresolved
    UTF-16 merge commits, preserve pushed commits when final status reads fail,
    surface rate-limited GitHub PR review-thread reads, and serialize parallel
    worktree branch renames.
  - **Web UI**: open tool-call diff files in nested project workspaces, avoid
    remounting the diff code view on collapse-all/expand-all, prevent duplicate
    file blocks from crashing the diff viewer, and preserve the active thread's
    composer text and caret when an earlier thread's send completes after
    navigation.

## 0.1.93 — 2026-11-14

- An OMO thread no longer remains stuck in `running` ("Thinking") with follow-up
  replies queued when OMO goes idle with synthetic root human-attention markers
  (`question:<runId>:<seq>` from prose questions or timed-out prompts,
  `goal_paused`, `stalled`, or `interrupted_run`). Cox now completes the turn on
  `agent_idle` and reports the session idle on reconnect while keeping live UI
  dialogs, pending question bridges, approvals, child tasks, holds and queued
  deliveries open.
- Automatic OMO background memory hooks no longer crash the native OMO RPC
  process with `Pi process exited unexpectedly.` (`exit code 1`) when a wrapped
  hook or background task rejects. `work.track` now attaches settlement cleanup
  directly to the underlying promise without creating an unobserved derived
  rejection, and closes failed background custody tokens as `cancelled` instead
  of `consumed`.
- Pi and OMO turns that recover from a mid-turn model stream error (for example,
  `cox_model_service_incomplete_stream` followed by an active goal continuation)
  no longer retain the stale failure and mark the completed turn as `failed` at
  settlement; a subsequent unrecovered error still fails the turn as expected.

## 0.1.92 — 2026-11-14

- Selective upstream T3 adaptations across 28 behavior units (30 commits through
  `77d3358a1f`; see `UPSTREAM_PORTING_20261114.md`):
  - **Contracts & shared**: treat `options: null` as omitted in `ModelSelection`,
    percent-encode literal `&` in file-citation Markdown links, improve dark-palette
    `PASS`/`FAIL` terminal badge contrast, and dispatch queued SQLite reads to the
    first free reader connection via a counting semaphore.
  - **Client runtime**: ignore inherited `Object.prototype` keys in PR search
    qualifiers, label whole-repository groups from repository identity, and refresh
    older-settled thread counts when threads move between projects.
  - **Providers**: enumerate `/proc` by name so ACP teardown survives exiting PIDs,
    require newline-complete OpenCode listening lines, surface `usage_limit` warnings
    during OpenCode 2 retry backoffs, apply Cursor catalog default model parameters
    across chat, follow-ups, and text generation, stream Pi shell output as UTF-8-safe
    deltas instead of per-update snapshots, and honor explicit thinking options on
    custom off-catalog Claude models.
  - **Server, Git & orchestration**: protect conflicted multi-commit sequencer state
    and reftable pseudo-refs during selected-file commits, retry failed scratch Git
    probes instead of caching transient timeouts until restart, preserve existing
    UTF-8 BOMs on workspace editor saves, re-resolve detached preview scroll targets
    and emit mousemove steps during preview drags, match accented messages on short
    search prefixes, clamp oversized `cox_thread_list` limits to 100, retry SQLite
    lock-timeout failures while settling claimed orchestration effects, avoid
    secondary schema failures when reporting invalid provider events, allow
    prototype-named provider instance IDs, and set `frame-ancestors 'none'` /
    `X-Frame-Options: DENY` on SPA HTML responses.
  - **Web UI**: ignore pending-question digit shortcuts inside dialogs, menus,
    comboboxes, popups, and `<select>` controls, close only the theme editor on
    `Escape` while keeping Settings open, preserve leading/trailing filename
    whitespace in checkpoint diffs, preserve notebook traceback frame boundaries while
    stripping ANSI escape codes, and pad copied inline-code Markdown with meaningful
    edge spaces.

## 0.1.91 — 2026-11-14

- An OMO thread no longer shows as working indefinitely while OMO only waits on
  its own terminal monitors or background sessions. When the native run goes
  idle, Cox completes the turn, reports the session idle on reconnect and shows
  "Waiting for background work" above the composer; the monitor's later wake
  continues as a new turn. Child tasks, questions, holds and queued deliveries
  still keep the turn open.
- OMO native child tasks now receive a one-shot completion contract. Child
  tasks cannot be woken after their final reply, so they wait for commands in
  the foreground and report unfinished work to the parent instead of relying on
  a monitor or background wake that never arrives.

## 0.1.90 — 2026-11-14

- Multi-protocol model services now route Kimi model IDs to OpenAI Chat instead
  of Anthropic Messages, keeping GPT models on OpenAI Responses and other models
  on Anthropic Messages. This avoids `Invalid native tool call event order`
  failures in OMO recovery streams when a relay serves Kimi over converted
  Anthropic SSE.
- Scheduled tasks now support one-shot (`once`) execution times in contracts,
  the server scheduler and the Web UI, and OMO `schedule_prompt` calls route
  into Cox scheduled tasks.
- Add end-to-end adapter coverage for native OMO rollback and fork flows.

## 0.1.89 — 2026-11-14

- OMO now retries model gateway streams that are cut off mid-response. Interrupted
  and truncated gateway streams report "Connection lost" or "ended without its
  terminal event", which OMO's retry policy recognizes, instead of ending the turn
  with an unretried stream error.
- A blocked OMO goal no longer leaves a Cox thread running indefinitely. When OMO
  goes idle and its only remaining wait is a blocked goal, Cox completes the turn
  and reports the session idle on reconnect; questions, child tasks, background
  work and holds still keep the turn open.

## 0.1.88 — 2026-11-14

- Multi-protocol model services now route GPT model IDs to OpenAI Responses and
  other model IDs to Anthropic Messages. Single-protocol services retain their
  existing behavior. A missing target protocol is rejected before contacting
  upstream rather than silently falling back to Chat.
- Pi, OMO and OpenCode receive per-model native protocol configuration so matching
  requests and tool streams pass through without protocol conversion. Codex and
  Claude Agent retain their native APIs and convert only when upstream differs.
- Add regression coverage for upstream tool-call failures, preserving the error
  without replaying requests after output has started.
- OMO retires orphaned memory work when restoring a session, preventing stale
  work from keeping a restored session active indefinitely.

## Desktop 0.2.28 — 2026-11-13

- Connect to remote Cox servers behind Cloudflare Access. The client no longer
  fails with "Attempted to redirect, but redirect policy was 'error'": it opens a
  sandboxed Cloudflare Access sign-in window in the server's own session, then
  checks the server and connects. Remote windows whose Access session expires
  sign in again and reload; other redirects are still rejected.

## 0.1.87 — 2026-11-13

- Model gateway streams: accept OpenRouter's usage accounting frame after a
  finished Chat choice instead of failing every streamed turn, and request
  usage from converted Chat upstreams so Codex and Claude Code receive real
  token counts.
- Context overflow: rewrite upstream "too long" rejections into the wording each
  agent recognizes (Claude Code "prompt is too long", OpenAI
  context_length_exceeded, Gemini input-token limit) with HTTP 400, so agents
  compact instead of retrying; streamed overflow and policy rejections no longer
  return 422 or get retried.
- Retries: Codex no longer replays a final gateway failure five times
  (stream retries disabled for gateway-bound sessions); a Retry-After longer
  than the recovery budget returns the upstream 429 immediately, and a disabled
  retry policy no longer blocks later requests; hosted tools removed during
  conversion no longer disable retries.
- Errors use the calling protocol's envelope (Anthropic, Gemini, OpenAI),
  oversized requests get HTTP 413 instead of a dropped connection, and a
  non-JSON upstream reply is reported as an invalid response.
- Protocol conversion keeps PDFs in tool results, text and URL documents,
  sampling settings, JSON response formats, prompt cache keys and Gemini
  thinking settings; clamps Claude thinking budgets below max_tokens; drops
  manual thinking for forced tool use; normalizes Gemini tool schemas and
  thinking levels; drops Claude server tools that a target cannot run; maps
  content filters to refusals and truncation to MAX_TOKENS; and forwards the
  upstream cause of mid-stream errors once.
- Model catalog and agent config: use models.dev input limits for context
  windows, resolve ambiguous catalog entries by the fields Cox uses, skip
  non-chat Gemini models and read OpenRouter tool and output limits, append /v1
  to vendor Anthropic base paths, keep configured anthropic-beta and
  anthropic-version headers, cap Claude Code output to the model limit, align Pi
  retry and timeout settings with the gateway, keep OpenCode context limits, and
  start agents on an offered model when the default is delisted. A delisted OMO
  role model now disables only that OMO instance instead of failing every
  binding and server startup.

## 0.1.86 — 2026-11-13

- Mark Claude Opus and Sonnet 5.5, Fable and Mythos models as not supporting
  forced tool choice in generated OMO and Pi model catalogs. Their first turn no
  longer hits an upstream 400 followed by a "Model service recovered" notice.

## 0.1.85 — 2026-11-13

- Save model service protocol, capability and availability changes without OMO
  role or default model availability blocking the update. Preserve existing
  selections and check availability when starting tasks; referenced models still
  cannot be deleted without clearing or reassigning their roles.
- Settle OMO failures even when completion notifications remain stranded, so
  failed turns do not remain active indefinitely.

## Desktop 0.2.27 — 2026-11-13

- Connect focuses an instance's existing window instead of opening a duplicate.
  Connections marks open instances and can Disconnect one without clearing its
  saved session, closing other instances, stopping the local backend or quitting.
- Treat Connections as a healthy surface: updated macOS clients that open
  Connections are no longer rolled back, and manual update checks work there.
  Remote preflight errors are translated, and a failed new-window preference save
  restores the saved choice.
- Recover from unreadable connection settings, overlapping connection changes,
  inactive local backend exits, failed Forget cleanup and failed backend starts.
  Keep typed server details after a failed connection, roll back unsaved
  connection changes and keep macOS update transactions exclusive and clean.

## 0.1.84 — 2026-11-13

- Count OMO Native usage: the usage page now reads OMO session transcripts,
  including model-service runtime sessions and subagent sessions, and lists OMO
  first. Model-service-bound Pi instances also report their runtime history.
- Put OMO Native first: it leads the provider list, the model picker and the Add
  provider dialog, where it is selected by default.
- Reorder providers in Settings > Providers with Move up/Move down. The order is
  saved on the server and also orders the model picker.
- Delete the default Codex and Claude providers. Deleted defaults stay removed
  after restarts and come back when added again from Add provider; resetting a
  customized default is still a separate action.
- Remove the paid AI recommendation draft and its prompt from OMO role settings.
  Use Apply official recommendations instead; saved prompts are ignored.

## 0.1.83 — 2026-11-13

- Bound sign-in requests so startup and "Signing in…" can no longer wait forever,
  and retry response-less network failures within the existing bootstrap window.
- Answer throttled password sign-ins with HTTP 429 and the remaining wait instead
  of "invalid password". Retrying during the lockout no longer extends it, and a
  successful sign-in clears earlier failures.
- Keep live connection, session and thread views following a server that was
  renamed or replaced under the same environment.
- Keep local service updates recoverable: validation failures before activation
  roll back without touching the running service, the page stays on "Restarting"
  until the helper reports, launch failures can be retried, and a failed first
  load shows the error with Retry.
- Run separate provider installs concurrently and retry undelivered browser
  profile reports.
- Translate sign-in errors, connection status titles, slow-request toasts, update
  messages and the update View action, and use neutral server wording in
  connection banners.
- Desktop client fixes (shipped with the next desktop release): Connect focuses an
  instance's existing window instead of opening another; Connections marks open
  instances and can Disconnect one without clearing its data or quitting; updated
  macOS clients that open Connections are no longer rolled back; manual update
  checks work from Connections; remote preflight errors are translated; a failed
  new-window preference save restores the saved choice.

## 0.1.82 — 2026-11-13

- Stop animating informational extension statuses such as an achieved OMO goal.
  Preserve their full text in the disclosure and animate only an explicitly
  active memory reflection, so completed work no longer appears to keep running.
- Require every native Chat stream choice to finish before accepting `[DONE]`.
  Validate successful tool-call identities and assembled JSON object arguments,
  with bounded tracking across choices and fragmented calls. Preserve incomplete
  output for length and content-filter termination and valid native legacy calls.
- Report damaged streams without replaying requests after output was delivered.

## 0.1.81 — 2026-11-13

- Stop all active gateway recovery attempts immediately when an error is not
  retryable under the configured policy, preserving the original permanent error.
- Align managed OMO stream-start, idle and HTTP timeouts with the gateway recovery
  budget plus 30 seconds, including native memory workers. Let the gateway own
  retries and apply changed recovery budgets to refreshed provider runtimes.
- Verify that the next request picks up changes to non-transient retry settings
  without a server restart.

## 0.1.80 — 2026-11-13

- Return to sign-in when the server confirms the browser session has expired or
  was revoked, instead of offering reconnects that reuse the invalid session.
- Show a retryable "Could not connect to this server" page when the first server
  discovery fails, instead of the empty-project screen. Keep loopback servers
  connecting while the browser reports no network, refresh renamed servers and
  finalize replaced connection supervisors.
- Bound first-thread and new-worktree launches by the same 60-second limit and
  same-command resend used by ordinary messages, so accepted launches are not
  reported as failed. Show thread subscription errors instead of endless syncing.
- Let local service updates be retried after a rollback, follow activation as a
  restart rather than a ready update, keep the staged update with a clear wait
  message while agent turns are active and clear transient restart errors.
- Desktop client fixes (shipped with the next desktop release): recover unreadable
  connection settings into Connections, reject overlapping connection changes,
  keep remote sessions when the inactive local backend exits, preserve windows when
  Forget cleanup fails, keep typed server details after a failed connection, stop a
  failed backend start before Retry, roll back unsaved connection changes, keep
  live macOS update reservations exclusive and remove leftover update files.

## 0.1.79 — 2026-11-13

- Apply the selected OMO model and thinking level before automatic startup or
  restored-session work begins, while preserving native defaults for inheritance.
- Retire failed OMO runs whose native input queue remains stranded after execution
  stops. Preserve live children, background work, user waits and retry activity.
- Keep the original provider error when retiring a failed native process, so the
  run ends as failed and subsequent queued Cox messages can proceed.

## 0.1.78 — 2026-11-13

- Recover requests when an upstream model explicitly rejects forced tool choice
  by retrying once with automatic tool selection, preserving messages, tools and
  reasoning settings. This fixes OMO startup failures on affected Opus 5.5 routes.
- Preserve retry limits and avoid replay after streamed output has been delivered.
  Report the specific incompatibility without exposing arbitrary upstream messages.

## 0.1.77 — 2026-11-12

- Adapt 24 selected T3 upstream commits covering ACP permission boundaries,
  contained registry installs, Git process isolation and safe commit staging.
- Preserve drafts across browser tabs, keep message identity across socket loss,
  bound unanswered sends and recover transient thread synchronization failures.
- Keep relative Markdown media on its owning server. Recognize OpenCode and Grok
  HTML results and preserve quoted HTML attributes during bootstrap injection.
- Prevent blocked providers from consuming every effect worker, settle unreadable
  recovery state, preserve Stop during provider startup and bound baseline capture.
- Recover delegated children under their own thread, retain reports preceding a
  failure, record unsuccessful scheduled runs and return delegated-task handles
  before the default HTTP deadline. See UPSTREAM_PORTING_20261112.md for scope.

## Desktop 0.2.24 — 2026-11-10

- Always open connection management in a separate window, including first launch,
  a failed startup connection and forgetting the primary remote server. Reopening
  Connections or activating a client without a primary connection focuses that
  window instead of showing a blank main window.
- Keep Connections open when opening a remote server in a new window. Update saved
  server cards without reloading the page or losing form inputs and the default-off
  new-window choice. Retain existing local tasks and isolated remote windows.
- Preserve pending-connection cancellation, closed-owner recovery, trusted-frame
  checks and restricted desktop privileges. Update native first-install and macOS
  update smoke checks for the separate connection window. Bundled Cox stays 0.1.60.

## Desktop 0.2.23 — 2026-11-10

- Add an optional "Open in a new window" choice for saved and new remote
  connections. Keep the current window by selecting it; leave it unchecked to
  replace the current connection. Additional windows do not change the next
  launch's primary connection or stop the local backend when closed.
- Keep each remote window's settings, thread navigation and permissions bound
  to its own server. Preserve server session isolation and restricted desktop
  bridges without local backend or client update privileges.
- Preserve the connection manager's target, retain the previous window when a
  pending connection is cancelled, and bring the primary window forward when
  returning to local mode.

## Desktop 0.2.22 — 2026-11-10

- Fix packaged startup by keeping the desktop navigation policy independent of
  development-only workspace runtime packages. Preserve strict editor URL checks.
- Import the emitted navigation module during production packaging preflight, and
  cover dependency-free loading outside the checkout. Publish native test runtime
  descriptors atomically to match the real backend's write behavior.
- Desktop 0.2.21 was blocked by native smoke tests and was not published.

## 0.1.60 — 2026-11-10

- Port the Cox-applicable fixes from the November 9 T3 Code upstream range.
  Preserve delegated completion delivery, report the actual Claude model, make
  Codex goal startup and reasoning more reliable, and show live Muse retries.
  Add Pi model-advertised service tiers and optional next-prompt suggestions.
- Protect stored provider secrets during duplicate-row saves, add validated
  sign-in links to private secret requests, and preserve permission boundaries
  for direct Antigravity sessions and remote desktop connections.
- Filter hidden GitHub comments and reviews; harden branch/worktree naming and
  reduce unnecessary cleanup and browser status work. Resolve unloaded thread
  links and persist compatible model selections before the next message.
- Retain existing offline database repair and automatic vacuum behavior; the
  upstream one-click reclaim is deferred pending safe native restart supervision.
- Remote desktop connections now require HTTPS with password authentication.
  Upgrade vulnerable DOMPurify, KaTeX, stream-json and undici resolutions.

## 0.1.41 — 2026-11-06

- Preserve recent thread history when stored interrupt requests and large checkpoint
  lists compete for a bounded snapshot's byte budget.
- Always treat stored provider-secret references as sensitive, including older entries
  missing the flag, and preserve that classification when saving them again.
- Synchronize thread branch metadata after worktree branch changes, including shared
  and archived threads. Ignore detached HEADs, stale branch events and moved threads.
- Refresh turn-end pull-request divergence even when background Git polling is paused.
- Avoid reopening an unreadable credential vault on unrelated settings saves. Retry
  when its configuration changes or secrets are explicitly refreshed, while preserving
  model-service materialization and working provider sessions.
- Include Pi sessions stored through an absolute `--session-dir` launch argument in
  usage reports without losing configured history directories or environment overrides.
- Allow snoozing existing unanswered questions without resolving or discarding them.
  Keep approvals visible, wake for new questions and answers, and preserve Cox's
  distinction between asynchronous questions and blocking user input.
- Retain the existing supervised first-turn policy for side chats. No mobile-only
  features, low-priority sidebar changes or broad Effect refactors are included.

## 0.1.39 — 2026-11-05

- Remove pairing codes, pairing links, bootstrap tokens and development auth
  bypasses. Default to loopback with automatic local browser sessions; require a
  password for explicitly configured numeric non-loopback listen addresses.
  Preserve source-peer, origin and WebSocket checks. MCP authorization now uses
  a server-owned browser sign-in and explicit consent flow with CSRF and PKCE.
- Authentication migration invalidates existing browser and client sessions,
  including MCP sessions. Sign in or approve clients again after upgrading.
  Password changes also invalidate sessions. Back up the Cox data directory
  before upgrading; downgrading requires its matching pre-upgrade backup.
- Discover OpenCode 2 visible primary/all agents per project, including plugin
  agents. Honor explicit selections and otherwise preserve the native session
  default. Plan mode temporarily takes priority; returning to normal restores
  the selected or original agent without changing the chosen model/provider.
- Display workflow cache reuse separately from execution, preserving known
  original durations across snapshots and showing an unknown original duration
  for legacy caches instead of a misleading zero. The external Claude runtime's
  native journal still omits execution timing; Cox cannot recover that missing
  history, and native persistence requires an upstream runtime fix.
- Make the retry-on-429 option ignore upstream cooldowns, removing the separate
  cooldown toggle while retaining local backoff and retry limits. Default recovery
  budgets to 600 seconds, response-header timeouts to 300 seconds and concurrent
  requests to 5, with a maximum of 10. Preserve explicit saved custom settings.
- Fix recovery numeric inputs so values can be cleared while editing, including
  the last zero; invalid or empty values revert on blur.

## 0.1.38 — 2026-11-05

- Report model-service recovery budget exhaustion as HTTP 504 with a distinct
  termination reason, elapsed time, attempt count and the last attempt failure.
  Preserve the result when a native SDK reconnects with the same request.
- Keep surviving in-flight requests running when a competing attempt fails
  permanently, while stopping additional attempts for that recovery.
- Make each attempt's response-header timeout configurable, defaulting to 120
  seconds and bounded by the shared recovery budget. Preserve long output streams.
- Default backup delays to 30 seconds for ordinary requests and 60 seconds for
  reasoning requests. Preserve explicitly configured service delays.
- Log effective recovery policies, backup suppression reasons, response-header
  and usable-output timing, attempt results and cancellation causes without
  recording request bodies or credentials. Distinguish terminal causes in the UI.

## 0.1.37 — 2026-11-05

- Keep model-gateway requests from background agents and workflows running when
  their parent turn completes or another turn starts in the same provider session.
- Separate session cancellation from turn progress and failure tracking. Preserve
  explicit stop and session-close cancellation without cancelling sibling requests
  when one child request ends.
- Report explicit gateway cancellation with a structured, non-retryable error before
  output starts and protocol-specific error events after streaming output begins.

## 0.1.36 — 2026-11-05

- Disable Claude's built-in WebSearch for model-center sessions while preserving
  existing tool restrictions and normal Claude provider behavior.
- Read the Settings version from the root release manifest so the browser and
  published npm package display the same release version.

## 0.1.35 — 2026-11-05

- Add an opt-in switch to retry all model-service HTTP 429 responses, including quota
  errors previously treated as permanent. Retain the configured attempt and time limits,
  and control Retry-After waiting separately through the existing cooldown setting.
- Add an independent opt-in switch to retry failed requests containing upstream tools
  such as web search before output starts. Retry these requests sequentially and retain
  the existing limits for background and stateful requests.
- Recognize embedded 429 errors in successful HTTP responses and streams, preserve older
  service settings, and cover the switches with gateway, budget and settings regressions.

## 0.1.34 — 2026-11-05

- Recover transient model-service failures with configurable aggressive retries and
  delayed backup requests when no usable output arrives. Share attempt, time and
  concurrency limits, select the first usable response, and cancel losing requests.
- Configure retries and backups independently for each model service, including normal
  and reasoning response thresholds and whether to respect upstream retry cooldowns.
- Show recovery progress in the session, correlate requests with their active turns,
  and prevent native SDK retries from restarting an exhausted gateway recovery budget.
- Preserve stream output and tool-call delivery, cancel recovery when a turn stops or
  a service is disabled, and migrate older shared sessions to dedicated sessions where
  required without losing their native conversation history.

## 0.1.33 — 2026-11-05

- Keep thread subscriptions recoverable after stream defects and preserve older pending
  questions through bounded snapshots, cached state recovery and history pagination.
- Preserve sibling task completion wakeups when interrupting a delivered completion, and
  protect native background work during queued provider switches. Attribute automatic
  usage-limit continuations to Cox without losing delegated follow-up tracking.
- Isolate stale provider refresh results, recover Codex sharing-limit errors with the
  existing controls, classify Cursor text-generation limits, and retire silent Antigravity
  prompts with an opt-in inactivity watchdog that respects active tools and approvals.
- Make styled Markdown markers editable without discarding the existing IME behavior,
  save pull-request description task checkboxes, and render supported Claude MCP Apps
  through the current session with conservative permissions and older-CLI fallback.
- Validate terminal file links against filesystem metadata, show worktree setup status,
  retain touch message navigation when space permits, and label Changes totals correctly.
- Add optional ghq-style clone folders, GitHub Enterprise PR checkout URLs and standard
  submodule patches regardless of user diff settings.
- Stabilize blocked-repository scanner tests and PDF preview load synchronization while
  keeping all changes local-only and retaining Cox model-service isolation.

## 0.1.32 — 2026-11-05

- Port high-value upstream T3 Code fixes: retry unstarted runs after recovery, avoid
  message-ordering scans during recovery/settlement, load selected diff metadata before
  patches, cut long-thread work-row derivation, list Claude Code reported models, and show
  MCP/OpenCode tool-output images.
- Also port auto-settle after dismissed link cards, review-guide hook isolation, MCP SSE
  CR/mixed newlines, Claude context windows for non-catalog models, PR-watch conflict wakes,
  project-disabled provider filtering in `orchestrator_capabilities`, child worktree cleanup
  on settle, OpenCode command/status/stall fixes, ACP multi-diff and post-rollback events,
  preview setup failure cleanup, Antigravity sign-in startup errors, delegated event-log
  isolation, and closed-PR sync pruning.
- Fix the port's diff-panel integration so deferred patches load beyond the first batch,
  selected files expand on the first click, and comparison errors remain recoverable.
- Keep Claude model-service catalogs exclusive, resolve reported context windows against
  the instance catalog, and exclude restored session history from new-turn usage totals.
- Preserve readable tool-image summaries beside structured metadata without rendering
  mirrored image bytes, and align restart-continuation test doubles with recovery reads.

## 0.1.31 — 2026-11-04

- Automatically offer native Codex Ultra for every model declaring a Max reasoning level,
  including model-center, custom and cached catalogs. Preserve explicit model capabilities,
  defaults and saved selections while enabling Codex's native Ultra mode.
- Enable real Claude Code Ultracode workflows, including model-center models declaring
  xhigh. Pass the native workflow settings and xhigh effort instead of aliasing Ultra to
  Max; retain compatible saved selections and show Ultracode distinctly in the composer.
- Normalize unsupported GPT Ultra wire values to Max after model-service protocol
  conversion for OpenAI Chat Completions and Responses. Preserve unrelated vendor efforts
  and expose only safe, allowlisted diagnostics for the confirmed HTTP 400 rejection.
- Cover model catalogs, native provider requests, workflow selection, protocol conversions
  and saved composer state. Verify actual Codex Ultra and Claude Ultracode workflow events
  against isolated loopback endpoints without paid inference or live application data.

## 0.1.30 — 2026-11-04

- Add a Queue / Steer preference menu beside the model picker in the composer footer.
  Share the saved setting with the settings page, keep one-message overrides, and do not
  send a message when changing the preference. Fit narrow English and Chinese layouts.
- Automatically choose an auxiliary text model from the configured agent's available
  model-service binding instead of sending an unsupported built-in model to the gateway.
  Keep valid manual selections and their options, without persisting automatic fallbacks.
- Use the same model-selection rules in settings, project overrides and text-generation
  requests. Prefer configured bindings over an untouched stock default, drop stale model
  options on replacement, and honor actual model catalogs during usage-limit fallback.
- Cover saved preference changes, keyboard and focus handling, mobile footer measurements,
  bound model defaults, provider setup, project-only agents and text-generation preflight
  without using live application data or paid inference.

## 0.1.29 — 2026-11-04

- Resume restart-held user queues after their matching continuation completes, including
  repeated restarts and recovery between completion and queue release. Preserve manual
  holds and do not release queues after a stop, failed continuation or pending request.
- Keep model-center Codex catalogs authoritative instead of filtering their models out as
  custom entries. Preserve instance visibility preferences and exclude stale custom lists.
- Preserve explicitly declared service tiers for Codex and Claude through model catalogs,
  picker controls and outgoing requests. Add editable service tiers to model-center entries
  without assuming that third-party channels support Fast processing.
- Forward Claude service-tier selections through the request body and reopen the native
  query when the tier changes. Keep channel routing separate from Claude's native Fast mode.
- Use completion-token limits for reasoning-model Chat Completions conversions and retain
  service tiers across OpenAI protocol conversions. Expose only allowlisted rejection
  parameter roots and error codes, with bounded error-body reads and no inference retries.

## 0.1.27 — 2026-11-04

- Preserve model-service reasoning levels reported for Codex, including `max` and `ultra`, in
  model controls, native catalogs and outgoing requests.
- Add editable reasoning levels to model-center entries, with English and Chinese labels.
  Keep existing option labels, descriptions and defaults when editing the supported levels.
- Verify that repeated model-list refreshes and metadata enrichment preserve manually edited
  reasoning levels, including explicitly cleared lists, when upstream metadata differs.

## 0.1.26 — 2026-11-04

- Simplify the model service editor with a single card, consistent protocol controls and
  phone-sized save actions.
- Add a two-column desktop connection and protocol layout with a clearer model catalog.
- Cover 320px, 390px and desktop model-service layouts with browser tests.
- Suppress unavailable reasoning placeholders from the v0.1.25 release.

## 0.1.24 — 2026-11-03

- Sync recent upstream T3 Code fixes for Claude, Codex, Cursor, OpenCode, Pi, Git, preview and
  orchestration, including Pi short-lived `--offline` OAuth safety, OpenCode 2 upgrade probing,
  `diff.relative` subdirectory commit/PR context, and command-palette project opens that skip
  side chats and subagents.
- Replace the phone settings section dropdown with a first-level menu on `/settings`. Opening a
  section shows its page with a back control; desktop still lands on General.
- Keep copied markdown code blocks' blank lines, and open the project picker from the boring
  sidebar header instead of starting a thread in the current project.

## 0.1.21 — 2026-11-03

- Add a model service center for shared base URLs, API keys and model catalogs. Bind agent
  providers to a service and translate OpenAI Responses, Chat Completions, Anthropic Messages
  and Gemini requests with the embedded CLIProxyAPI SDK when protocols differ.
- Fill model names, context windows, output limits and modality, tool and reasoning metadata
  from models.dev using exact model IDs, preserving explicit provider and user values.
- Install and configure Pi from provider settings, including managed binaries and model
  service bindings, while preserving existing custom installations.
- Allow custom worktree names. When omitted, recommend a name from the first message before
  creating the checkout, with a bounded wait and random fallback. Localize the workspace row.
- Keep Pinyin composition active through consecutive Backspace presses and delayed composer
  updates, and prevent editor shortcuts from interrupting an active input method.

## 0.1.20 — 2026-11-03

- Install the official Grok CLI and sign in or out of Grok Build directly from provider
  settings, with installation progress, cancellation, retries and device authorization.
- Keep existing custom Grok binaries and API-key authentication working. Install managed
  binaries atomically in Cox's tools directory and preserve the previous binary on failure.
- Show the Grok update action only when a newer version is confirmed, while retaining
  installation retries after failures or cancellation.
- Fix nine settings-panel style lint errors while preserving the existing layout.

## 0.1.19 — 2026-11-03

- Fix promote-to-steer so a queued message keeps its own model selection, restoring
  timeline model and reasoning-effort dividers when the turn restarts.
- Refresh the MCP tool-list context budget after the bulk pull-request tools landed,
  and correct the 0.1.18 changelog names for `link_pull_requests` and
  `unlink_pull_requests`.

## 0.1.18 — 2026-11-03

- Surface pending tool and command approvals from active child threads directly above the
  parent thread composer, with full English and Simplified Chinese localization.
- Show concise system dividers in the conversation timeline when switching models or reasoning
  effort within the same harness.
- Enhance MCP preview and pull-request tools: `preview_open` accepts a dev-server `port`
  directly, `link_pull_requests` links multiple PRs in one call, and `unlink_pull_requests`
  unlinks all PRs matching given states in one call.
- Improve Claude Code, Codex, Cursor, OpenCode, Antigravity and ACP adapter stability: prevent
  Claude interrupt hangs, close withdrawn approval cards, strip inherited `CLAUDE_CODE_SESSION_ID`
  and disable throwaway transcript persistence for text generation; respect per-instance
  `CODEX_HOME`, handle split UTF-8 emoji tails in Codex background wakes, and guard Cursor SDK
  `write-after-end` errors.
- Harden Git worktree creation, branch rebinding, restart recovery, and runtime performance
  across SQLite statement caching, streaming diffs, file-tree search, and terminal I/O.

## 0.1.17 — 2026-11-03

- Replace the phone settings tab strip with a grouped section picker and a separate search
  button. Keep the search field visible while results scroll, distinguish clearing from
  closing search, and show an input hint when the search is empty.
- Remove the duplicate section title from the phone settings header. Improve narrow-screen
  spacing, long labels, theme previews and inline switches while preserving desktop columns.
- Enlarge phone settings inputs, number controls, section actions and dialog buttons to
  44-pixel touch targets. Fit selects to narrow screens and avoid keyboard zoom in search.

## 0.1.16 — 2026-11-03

- Improve phone layouts for approvals, questions, settings and workspace panels. Enlarge tab
  controls, keep narrow headers clear of panel buttons, and avoid opening the touch keyboard
  when a search or file panel opens.
- Let the system Back gesture dismiss stacked sidebar, panel and model overlays in order,
  preserving route navigation without extra history entries or unnecessary reloads.
- Add terminal touch keys for Escape, Tab, Ctrl+C and arrows, scrollable phone terminal tabs,
  and a single visible terminal pane on narrow screens.
- Keep Claude fork subagents running when their transcripts replay the launch acknowledgement.
  Parent and child elapsed timers continue updating until the subagent actually finishes.
- Disable incompatible native Codex subagents for managed ChatGPT connections, including
  model-selected multi-agent modes. Recover a rejected conversation on the next message in a
  fresh native thread while preserving Cox's task history and context.
- Honor custom Claude model context windows and refresh their capabilities when the selected
  model changes. Update the managed Codex installation to 0.166.0.
- Stop publishing Android-specific server bundles. CoCode now installs the standard npm package
  and prepares native dependencies in its own runtime. Keep previously published assets for older
  clients, and run the offline Cursor SDK smoke check against the fresh npm installation instead.

## 0.1.15 — 2026-11-02

- Show the thread's current task list in the details panel, with each step's status and the
  number of completed steps. A finished list is hidden once the next run starts, and the section
  can be turned off in the panel's display options.
- Leave context transfers out of the lineage panel when their source or target thread no longer
  exists, such as a fork discarded before it was used. They appeared as an unnamed queued row
  whose link led to a missing thread. The rows' open hints are now localized.
- Rename the password sign-in variable to `COX_AUTH_PASSWORD`. `T3CODE_AUTH_PASSWORD` still
  works, and the new name takes precedence when both are set. The README now documents password
  sign-in for personal use on a trusted internal network, with an authenticating proxy such as
  Cloudflare Access in front of Cox for internet access.
- Add a Simplified Chinese README and the bilingual project website at doublepi123.github.io.

## 0.1.14 — 2026-11-02

- Restore reasoning and other discovered options for models whose saved settings contain an
  empty `optionDescriptors` list. Older settings used it as a placeholder, but 0.1.12 treated it
  as a complete override: the picker hid the options and Claude turns dropped the selected effort.
- Saved model capabilities now replace only the values they set. Editing a context window or
  image-input support keeps discovered or fallback reasoning choices; a non-empty reasoning list
  still replaces the discovered one. Empty placeholders are removed the next time models are saved.

## 0.1.13 — 2026-11-02

- Move queued follow-up messages up or down within a thread; they are sent in the order shown.
  Controls are disabled at either end of the queue and while a move or immediate send is pending.
- Mark completed threads whose results have not been viewed with a dot beside the title,
  including completed threads that have never been opened. Viewing the thread clears it.
- Show the Cox logo and name in the sidebar and standalone pages, without the leftover "Code" suffix.
- Localize the remaining settings surfaces: descriptions, placeholders, schema-driven provider
  fields, advanced controls, diagnostics labels, theme tools, webhook filter errors and
  accessible names. Stored values, option IDs, external provider errors and raw diagnostic
  output remain unchanged.

## 0.1.12 — 2026-11-02

- Configure Codex and Claude API gateways directly in provider settings, with securely stored
  API keys and model-list refreshes. Keep subscription and API connections in separate instances.
- Edit discovered and custom models' context windows, reasoning choices and image-input support.
  Prefill explicitly reported gateway capabilities without guessing or paid inference probes.
- Give explicit Claude gateway credentials priority over local settings and subscription tokens,
  using private temporary settings files rather than exposing keys in process arguments.
- Add a delete button beside thread settlement, retaining permission checks and delete confirmation.
- Fully collapse the Working section, remember its state, and separate it from other conversations.
- Show task lists once with expandable steps instead of repeating their activity summary.
- Localize context-window controls, previous-agent groups, task counts and related pagination,
  while preserving model names and user-authored content.

## 0.1.11 — 2026-11-02

- Expand Chinese/English coverage across chat, provider settings, notifications, usage,
  thread actions and confirmation dialogs. Preserve account details and user-authored content.
- Place working threads first and expand their section initially. Queue follow-up messages by
  default, with an explicit option to steer the running agent immediately when supported.
- Preserve Codex catalog speed tiers, including Fast, through managed-provider execution.
  Availability still depends on the connected account and upstream service; no tier is invented.
- Skip subscription-limit requests for custom Codex API connections. Explain unavailable
  ChatGPT/Cursor quota data and link to their official dashboards instead of fabricating usage.
- Distinguish connecting, automatic reconnection, offline and failed states. Check connections
  when the browser window regains focus or a page is restored, and show connection diagnostics.
- Separate explicit npm token publishing from OIDC, add early authentication checks, and
  document npm installation, first use, upgrades and release authentication.

## 0.1.10 — 2026-11-01

- Phones: the system Back gesture closes the model picker sheet instead of leaving the page.
  The route and URL stay the same, and closing the sheet any other way leaves no extra history.

## 0.1.9 — 2026-11-01

- Declare the Android Cursor SDK's Alpine `gcompat` runtime requirement. Its vendored
  tree-sitter bindings target glibc; loading them without the compatibility loader fails and
  poisons SDK initialization, causing subsequent `Cannot access 'uR' before initialization` errors.
- Ship and run an offline Cursor SDK smoke test before publishing Android bundles. It exercises
  sandbox and Full Access prewarming with disposable settings, without sending model requests.
- Android hosts must install `gcompat`, including in existing environments. Update CoCode to a
  build with the corresponding installer repair; updating the Cox archive alone does not install
  Alpine packages. Server startup and authentication checks remain enabled separately.

## 0.1.8 — 2026-11-01

- Phones: the composer's model picker is now a bottom sheet with provider chips, an unfocused
  search field, a full-height model list and a pinned footer with the effort segmented control,
  speed and access. It stays usable with the soft keyboard open. Desktop is unchanged.

## 0.1.7 — 2026-11-01

- Log Cursor SDK sandbox-prewarm failures with their original cause instead of silently
  discarding them before a Full Access run. This preserves evidence of an initial module-load
  failure when a later SDK call reports a secondary initialization error.
- Keep sandbox prewarming nonfatal and shared across concurrent Full Access sessions. This
  diagnostic improvement does not claim to fix the underlying SDK initialization failure.

## 0.1.6 — 2026-11-01

- Keep the restored sign-in form compatible with React Compiler by using its supported
  asynchronous error-handling syntax, without changing credential submission or retry behavior.

## 0.1.5 — 2026-11-01

- Show the local authentication form before the chat or welcome screen when the browser is not
  signed in, instead of leaving an empty page while WebSocket authentication fails.
- Support password or pairing-token entry, rejected-credential feedback, and retry without
  losing the current route. Pairing failures from a URL are visible on the sign-in page.

## 0.1.4 — 2026-11-01

- Phones: opening the model picker no longer raises the soft keyboard (which shrank the popup and
  hid effort levels again). The search field focuses only when tapped; desktop is unchanged.

## 0.1.3 — 2026-11-01

- Phones: the model picker no longer clips content it cannot scroll to. The model list and the
  effort levels share the available height; the list shrinks first (down to its search row) so
  every effort level stays visible, and search results take priority while searching.
- Effort rows are taller on phones for touch, and the selected level scrolls into view.

## 0.1.2 — 2026-11-01

- Show active subagent instances in the thread details card, with provider instance, model,
  status, elapsed time and child-thread navigation; completed instances are removed.
- Expand Chinese/English translations for editor and script actions, Git controls, changed-file
  counts, relative timestamps and source-control settings.
- Publish the public npm package `@doublepi123/cox` automatically from version tags.

## 0.1.1 — 2026-11-01

- Publish Android-ready musl server bundles (`cox-<version>-android-linux-{arm64,x64}-musl.tar.gz`)
  with each tagged release, listed in `SHA256SUMS`. They contain the built server, Web UI and
  runtime dependencies (node-pty rebuilt for musl), run with Alpine's `nodejs` package and are
  smoke-tested for password login, the environment endpoint and the startup readiness line.
- Stabilize the real PDF worker transport test and parallelize the full CI suite.
- Retain worktrees whose Git directory pointers are invalid instead of failing cleanup.

## 0.1.0 — 2026-10-31

Initial Cox release, derived from T3 Code fork commit `0102f07afb`.

- Retain a browser interface controlling local coding-agent processes, projects, threads,
  terminals, Git/worktrees, checkpoints and local MCP integrations.
- Remove Electron, mobile clients, native device tooling and their packaging infrastructure.
- Remove T3 Connect, cloud accounts, relay/tunnel services, remote environment linking,
  guest/public sharing and client/server update endpoints.
- Use same-origin local browser authentication, HttpOnly sessions and origin-checked
  WebSockets; reject non-loopback server bindings and non-primary runtime targets.
- Isolate data in `~/.cox` (production) or checkout `.cox` (development). Refuse live T3
  state directories and symlink aliases rather than migrating or reading them.
- Default to API port 4773 and development Web port 5733. Keep provider setup/login and
  local subprocess control, without paid inference calls in automated acceptance tests.
- Add Chinese/English interface localization with device/browser language detection and
  English fallback, without rewriting agent replies or project content.
- Provide a frozen-lockfile distribution with prebuilt Web/Node code, upstream MIT license,
  third-party notices and SHA-256 checksums. Node and dependency installation remain required.

This release does not claim offline model inference, remote-control support or standalone
native binaries. Linux x64 is the initially validated platform.
