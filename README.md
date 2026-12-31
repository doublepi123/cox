<p align="center">
  <img src="apps/web/public/cox.svg" width="96" height="96" alt="Cox icon" />
</p>

# Cox

English | [简体中文](README.zh-CN.md)

[Website](https://doublepi.dev/) · [CoCode](https://doublepi.dev/cocode/)

Cox is a Web interface and desktop client for coding agents, derived from [T3 Code](https://github.com/pingdotgg/t3code), starting at `0102f07afb` in the `doublepi123/t3code` fork.

Run the server on your computer and control your locally installed coding agents from a browser. Your projects, conversation history, credentials and checkpoints stay in your local Cox data directory.

## Project website

The product homepage is [doublepi.dev](https://doublepi.dev/), with the
[CoCode page](https://doublepi.dev/cocode/) (Android, experimental iOS) under the same GitHub Pages site.
The bilingual website source lives in [`site/`](site/README.md), with a responsive
feature showcase, an illustrative workspace, and copyable installation commands.
It is separate from the local Cox application and does not host agents or user data.
Run `pnpm pages:test` and `pnpm pages:build` to validate and build it. See the
[website deployment guide](site/README.md#account-homepage) for account-homepage and optional project Pages deployment.

## Quick start (Homebrew)

Choose either installation from the [Cox tap](https://github.com/doublepi123/homebrew-tap).
Homebrew [requires trust by default since 6.0](https://docs.brew.sh/Tap-Trust).
Installing by full name automatically trusts just that package.

**Mac desktop (Apple Silicon or Intel)** — open Cox in Applications. The first
local session downloads the backend from npm. No separate CLI or Node install is needed.

```sh
brew install --cask doublepi123/tap/cox-desktop
```

**CLI (macOS or Linux)** — if you already installed Cox globally with npm,
stop Cox and run `npm uninstall --global @doublepi123/cox` with that npm first.

```sh
brew install doublepi123/tap/cox
cox
```

For `brew info` before installation, short names or an “untrusted tap” error,
run `brew tap doublepi123/tap`, then `brew trust --cask doublepi123/tap/cox-desktop`
for Desktop **or** `brew trust --formula doublepi123/tap/cox` for the CLI.
Retry the command. Older versions without `brew trust` can use the full install
commands above.

To upgrade, stop Cox and run `brew update`, then `brew upgrade doublepi123/tap/cox`
for the CLI or `brew upgrade --cask --greedy doublepi123/tap/cox-desktop` for the
desktop client. The desktop client can also update in the app.

## Quick start (npm)

### Desktop client (macOS / Windows)

The optional [Cox Desktop client](apps/desktop/README.md) embeds the existing Web UI,
a standalone Node runtime and a loopback-only backend. It can also connect directly to a
user-operated Cox server over HTTPS with password authentication. Desktop builds launch by
double-clicking and use `~/.cox/desktop`, separately from CLI data. Build installers
on the target operating system with `pnpm desktop:build`; signing and native-platform
acceptance are required before public distribution. Agent installation and authentication
remain separate. The browser/CLI workflow below is unchanged.

### CLI installation

The public npm package is [`@doublepi123/cox`](https://www.npmjs.com/package/@doublepi123/cox).
Use Node.js `26.15.1` (the version tested in CI) and npm. A source checkout and pnpm are
not required: the package includes the built browser UI and local server.

```sh
npm install --global @doublepi123/cox@latest
cox
```

Alternatively, run the latest package without a global installation:

```sh
npx @doublepi123/cox@latest
```

### First run

1. Keep the terminal running. Cox starts a loopback-only server and opens your browser.
   If it does not open, follow the local URL and authentication instructions printed in
   the terminal; do not share authentication links or tokens.
2. Configure a supported provider in **Settings**. CLI-backed providers need their agent
   CLI installed and authenticated locally; installing Cox does not install every agent
   or include a model subscription or API credits.
3. Add a local project directory, create a thread, select a provider/model and send a message.

Production data defaults to `~/.cox`. Keep that directory private: it holds local state,
including conversation history and credentials. Cox does not migrate data from `~/.t3`.

### Common commands

```sh
cox --help
cox --version
cox --no-browser
cox --host 127.0.0.1 --port 3773
cox --home-dir "$HOME/.cox-test" --port 3774
```

Use the URL printed by the server rather than assuming a fixed port. `--no-browser` only
disables automatic browser opening; local authentication still applies. `--home-dir`
selects a separate data directory, useful for an isolated test installation.

### Upgrade

Wait for active agent turns to finish, then stop Cox (`Ctrl+C` when running in a terminal).
For a [Homebrew installation](#quick-start-homebrew), use `brew upgrade` instead.
For a global npm installation, update the package and start it again:

```sh
npm install --global @doublepi123/cox@latest
cox --version
cox
```

Use the same data directory and startup flags to retain your existing workspace. Back up
your Cox data directory while the server is stopped before upgrading. If you manage Cox
with a service manager, update that service's actual installation and restart it through
the service manager instead of starting a second server.

Allow npm install scripts so Cox can apply its runtime dependency patches. Native
dependencies may need a local C/C++ build toolchain when prebuilt binaries are unavailable.
If `cox` is not found after a global install, check that npm's global executable directory
is on your `PATH`, or use the `npx` command above.

**Settings → About** can check the latest official release for an npm installation. For a process
started in a terminal, the page shows the manual upgrade command when an update is available.

### Linux: run Cox as a systemd user service

For updates from **Settings → About**, install Cox globally with npm and run it as your
regular user. Stop any terminal instance using the same data directory first. Find the
executable paths and create the unit directory:

```sh
command -v node npm cox
mkdir -p ~/.config/systemd/user
```

Save this as `~/.config/systemd/user/cox.service`. Replace `/usr/bin/node` and
`/usr/local/bin/cox` with the absolute paths above. Include the directories containing
Node, npm and your agent CLIs in `PATH`; systemd does not load your shell startup files.

```ini
[Unit]
Description=Cox server

[Service]
Type=exec
WorkingDirectory=%h
Environment=COX_HOME=%h/.cox
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/node /usr/local/bin/cox --host 127.0.0.1 --port 3773 --no-browser
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=default.target
```

This example listens only on `http://127.0.0.1:3773`. For remote access, use HTTPS and
set `COX_AUTH_PASSWORD` **before** exposing the service through a reverse proxy. For example,
add `EnvironmentFile=%h/.config/cox.env` under `[Service]` and put `COX_AUTH_PASSWORD=…`
with a strong random password in that file (mode `0600`), not in the unit or command line.

```sh
systemctl --user daemon-reload
systemctl --user enable --now cox.service
systemctl --user status cox.service
```

Cox must be the unit's main process. Avoid `npm start`, `npx` or a shell wrapper that stays
running. For a different unit name, set `Environment=COX_LOCAL_SERVICE_UPDATE_UNIT=my-cox.service`
in that unit and restart it. Set `COX_UPDATES_MANAGED_BY` to a non-empty host name (for example,
`CoCode`) when the host manages upgrades; Cox then disables its own update checks.

**Settings → About** can download and verify the official npm artifact, back up the database and settings,
and ask for confirmation before restarting. Cox stages the new package in its data directory and
updates the unit through `90-cox-update.conf`, retaining its working directory, environment, and
Cox arguments. A transient user service checks that the new server is healthy and restores the
previous startup command if it fails. When managing the npm installation manually again, remove
that Cox-created override so the unit starts from its original command. Finish active agent turns
before restarting. When a release changes the database schema, Cox always backs up the database,
stops the service to take a final consistent snapshot before the new version migrates it, and
restores that snapshot if the new version does not become healthy. Releases that would downgrade
the database schema still require the manual stopped-server backup and upgrade procedure above.

**If an update rolls back with `Conflicting drop-in files`**, inspect the effective command
and the order of the override files:

```sh
systemctl --user show cox.service -p DropInPaths -p ExecStart
```

systemd reads drop-ins in filename order. Keep the base `ExecStart` in `cox.service` or in a
file that sorts **before** `90-cox-update.conf`. For example, if `cox.service.d/npm-runtime.conf`
resets `ExecStart` to the old npm installation, rename it to `10-npm-runtime.conf` in the same
directory. Leave authentication settings and Cox's own override intact. Run
`systemctl --user daemon-reload`, check the order again, then retry in **Settings → About**.

## Scope

- Web UI and a local Node HTTP/WebSocket server.
- Local agent providers, projects, threads, streaming chat, terminal sessions, Git/worktrees and checkpoints.
- Electron desktop clients for macOS and Windows, the pure-remote [Cox Mobile client](apps/mobile/README.md) (`@cox/mobile`) for iOS 17+ and Android 8+ Lite, and standalone local/remote [CoCode for Android](docs/mobile-cocode-interop.md) (`io.cocode.app`).
- Direct desktop and mobile connections to user-operated Cox servers; no cloud accounts, T3 Connect, tunnel service, hosted app, server discovery, multi-server aggregation, or managed remote environments.
- No upstream release/update service or automatic migration from a T3 installation.

Local-by-default does not mean offline inference. Agent providers still use their configured model services, and Git integrations can contact your configured repository hosts. Provider authentication and local credential storage are retained.

Threads in the same checkout share its branch. Cox refuses a branch switch there while one of the threads is working. Use a new worktree when a task needs a separate branch and working directory.

## Interface language

Cox supports Simplified Chinese and English. The initial interface follows supported
device/browser language preferences; Chinese preferences use Chinese, with English as the
fallback for other languages. Language selection affects Cox's interface, not project files,
agent replies, terminal output or user-authored content.

Use **Settings → General → Language** to choose English, 简体中文 or the device default.
The selection is saved in the browser and updates the interface without discarding drafts.
Settings, including advanced controls and schema-driven provider fields, follow the selection.
External provider errors, raw diagnostic output and provider-supplied model descriptions keep
their original text; see the [localization notes](apps/web/src/i18n/README.md) for coverage and
contribution guidance.

## Thread interactions

Working threads appear above pinned and active threads. The Working section starts expanded;
an explicit expand/collapse choice is remembered in the browser.
Messages sent during an active turn queue by default. Use the menu beside Send to choose
**Steer now** when immediate guidance is needed. An existing explicit follow-up preference
is preserved; steering is unavailable while the agent cannot accept it.
Move queued messages up or down to change the order in which they are sent. A dot beside a
thread title marks a completed result you have not viewed yet.

**Move to project** keeps the original thread ID and chat history while changing project ownership
and the workspace for future turns. Agents can use `cox_thread_move` with a target `projectId`;
omit `threadId` to move the current conversation. Moving the calling agent restarts it in the
target project's root with context preserved. Use `continuationPrompt` for follow-up work,
`clientRequestId` for safe retries, and `expectedProjectId` to reject a stale move. Other threads
must be idle. Code, uncommitted changes and existing worktrees stay in their original locations.

Agent MCP connections use the `cox` server name. Cox-specific tools use the `cox_` prefix
(for example, `cox_thread_read`, `cox_project_create`, and `cox_worktree_handoff`). Existing
chat records with legacy tool names remain readable; refresh the MCP tool list after upgrading.

Styled inline Markdown markers in the composer are editable: move into formatted text to
edit its delimiters, then move outside to restore the formatted view. PR description task
checkboxes save when the connected account and local connection both permit editing.

Enable **Settings → Input & replies → Legacy → Context window indicator (legacy)** to show context usage
in the composer once the provider reports it. The indicator is off by default.

Use **Settings → Scheduled tasks** to run a prompt at an interval, at a fixed local time, once
at a specified time, or on a webhook. Agents can create or update a task with `schedule_task`,
list tasks with `list_scheduled_tasks`, and remove one with `delete_scheduled_task`. Pass a
`scheduledTaskId` to update an existing task, or set `enabled: false` to pause it. Webhook
URLs are loopback only.

In **Settings → Threads → New projects**, enable **Clone into host folders** to default new
clones to `<base directory>/<host>/<owner>/<repository>`, like ghq. It is off by default and
does not move existing checkouts. Unsafe or local URLs keep the ordinary repository-folder
fallback. Supported Claude Code versions can render MCP Apps from connected tools using
the current session; older CLIs keep ordinary tool output, and app calls respect permissions.

## Project tasks

Open **Teams** in the sidebar. **Tasks** lists work across teams, including unassigned tasks.
Choose a project or **All projects**, then filter by owner or status. A task belongs to its
project even after a team is removed. **My teams** opens the directory. Use a template or add
members and create a team. In a team, switch between **Tasks**, **Chat**, **Members** and
**Settings**. Global teams reuse their configuration across projects; choose a specific project
before opening a conversation. Messages and task context stay in that project.

In team chat, post a note, check progress, ask for advice or preview tasks. Edit the proposed
split and priorities before confirming. Save without running to create tasks without starting
agents. Independent tasks can run in parallel. For ordered tasks, confirmation starts only the
first: finish each prerequisite before manually starting the next. Quote a previous message
or report to include it as context.

In a saved project chat with workflows enabled, type `@` to see teams and members alongside
files, or use **Team**. You can also write “Hand the previous plan to the Review team” or
“把刚才讨论的方案交给研发团队执行”. Cox opens a preview, not a running task. If you refer
to prior discussion, check the quoted reply or plan and edit or clear it before confirming.
Choose a recipient if there is no unique match. Create a delivery, link an existing task or
consult without creating one. The original conversation shows the delivery's progress.

Connect providers in **Settings → Providers**. Under **My teams → Templates**, select
**Project** or **Global** and preview a template such as **Development team** or **Code review**.
Creating a team does not start a task. Check each member's model and permissions before dispatch.

Team tool approvals stay out of the user's inbox. Codex runs routine commands inside the
member's existing sandbox without prompting. A saved team's worker can propose a risky action
before executing it. A read-only lead review and a single continuation in the original thread
count against the team's call and cost limits. The lead cannot grant broader access. Without a
lead, a valid decision or enough budget, the action does not proceed. Provider requests for
additional permission are declined, not silently approved. Questions and final acceptance
remain separate from tool permissions.

In **Add member**, select one specialty, a general preset or **Custom**. General presets prefer an available Codex
instance and default to **Full access**, allowing commands and file edits without prompting.
If unavailable, the first supported alternative is **Auto**, **Auto-accept edits**, then
**Supervised**. Choose a lower level in **Run settings → Permissions**. Switching presets
preserves your model and permission choices. Existing agents keep their settings.
**Save** adds the agent without starting a task.

**All skills** uses the current workspace and provider's enabled skills as needed, including
new skills. **Pick skills** pins up to 12 explicit requests per turn. Existing agents keep their
selections. Expand **Run settings** for permissions, workspace, concurrency and the token reminder.

In **Teams → Tasks**, choose a project before creating
a task. **Save only** does not start an agent. Open a title in either the list or board to see
the same task. **Execution steps** in a conversation belong to that run, not the project list.

Use the paperclip, paste a screenshot or drop files in the task form. Phones also offer the
photo library and camera. In **Task details**, add or remove attachments and choose **Save**.
Saved task files stay on the server, outside the repository and independent of conversations.
Starting a task, preparing a draft, or dispatching work to a team includes the task files.
Attachments on a note or a single request stay with that activity instead. The task file limit
is 50 MiB per file; supported images are prepared for the 10 MiB image limit.

Open **Task details** to link a plan, notes or decisions. A plan can create tasks, link existing
ones and open a filtered task list. Dependencies must stay within one plan. From **Activity**,
choose **Save result** on a reply, comment or workflow result to review it and save a linked
note or decision. Unlinking does not delete the document.

**Pending decisions** appears in the sidebar when an approval, question, plan or delivery
needs your input. Blocking requests come before task reviews. Read the latest delivery evidence,
accept the result or return it with a reason without leaving the conversation. Returning a task
does not start another run. Passive failures and automatic retries stay at their source. Search
the command palette for **Action inbox** to open the list even when it is empty.

### Team execution

With workflows enabled, open **Activity → Team and workflows**. Automatic suggests a recipe
from the request, preferring available project roles before global ones. Preview the assignments,
permissions, models and limits before starting. Managed recipes share the current checkout.
Choose manual mode for separate worktrees or custom handoffs.

Keep one primary team and invite another for a read-only review or a separate assignment.
Open the delivery progress section to handle each approval or question in its original context.
A completed run is not user acceptance. When acceptance is required, submit the task, then
accept or return it. **Prepare targeted rework** opens the request editor without sending.

- **Quick fix** calls the Engineer. **Standard** adds independent review and QA. **Interface
  design** pairs Designer and QA. **Complex task** lets the lead select additional specialists
  from the approved list. If checks request changes and the budget allows, the implementer gets
  one repair pass, followed by fresh checks. A second rejection needs a human decision.
- **Model council** requires a supervised lead and at least two supervised voters using different
  models. Voters do not receive one another's opinions or switch models. The lead synthesizes
  their reports. A council opinion is not acceptance.
- Calls include fallback and rework (default 16, maximum 24). Council parallelism defaults to two
  and is capped at four. An optional USD limit serializes calls and stops before the next call if
  reported spend is unknown or at the limit. It cannot cap an in-flight request. Up to three
  fallback models are tried only for confirmed pre-launch unavailability. Cox dispatch tools
  cannot start recursive work from team threads.

The panel summarizes role outcomes, rework, independent checks, duration, reported costs and
estimates for the task and up to 30 recent other project runs. Managed previews can reorder
configured candidates with sufficient evidence (at least three observations on each side),
without changing saved settings. Manual teams retain their selections.

Completing or approving a task can save a linked project decision from the latest independently
verified run. Later managed runs receive up to three relevant findings as reference material.
Reopening the task, unlinking the decision or editing its contents invalidates automatic reuse.

## Project knowledge

Open **Project knowledge** in the chat header (under **Tools** on compact phones), or **Project settings → Knowledge →
Manage knowledge** for a checkout. Search across entries, save a chat message as a note or save
a proposed plan with a link back to the conversation.

- **Thread context.** Open a note, decision or plan and choose **Pin to session context**.
  Cox sends excerpts as reference material on subsequent ordinary messages in that thread,
  not on slash commands, guest chats, delegated runs or scheduled tasks.
- **Memory.** **Agent memory** is off by default. Turn it on in **Knowledge settings**. Saved settings are preserved. **Project**
  stays in this project; **About you** is shared across memory-enabled projects on this Cox
  server. Only titles enter context automatically. Cox filters out instruction-like memories;
  agents with tool access can look up the full text of other memories. When project knowledge
  tools are also on, agents are asked to save a memory on their own when you correct how they
  work, state a lasting preference or confirm an approach worked. Don't store secrets.
- **Memory maintenance.** Open Project knowledge → Memories → Project → Memory maintenance.
  Choose one agent, model and reasoning level for maintenance and capture. Only provider
  instances bound to a Cox model service are eligible.

  **Agent maintenance** starts an ordinary full-access thread in the project root in Default
  mode and lets the agent read and edit project memories directly with the project knowledge
  tools. The agent has the normal tools available to that thread, including commands and file
  edits, and reports changes in a conversational summary. A run allows up to 8 agent rounds.
  It produces no preview or batch undo record, so check the resulting thread if you need to
  review the edits. The selected service receives memory text and any project files or tool
  output the agent uses; each turn may incur model charges, and the provider's privacy terms
  apply. Personal memories are excluded. Remote model endpoints must use HTTPS. If a run
  fails, use the run ID in the panel to find its server diagnostics.

  **Schedules** are off by default. While Cox is running, the server checks every five
  minutes for daily, weekly or 20-new-memory schedules. Scheduled runs start automatically
  and may incur charges. Schedules saved with the older read-only agent mode stay off until
  you allow the agent again and save the schedule. Newly saved schedules run automatically.

  **Local duplicate checks** work without an agent. Cox compares project memories locally
  and suggests exact duplicates without sending memory text to a model. Preview each
  suggestion and apply selected changes, or opt in to automatically applying exact
  duplicates only. Dismissed suggestions are not applied. Undo restores the latest applied
  batch if the relevant memory state has not changed.

  **Automatic memory capture** is separate and uses a single turn without tools. Opt in to
  completed replies, weekly history review, or both. Cox checks every five
  minutes while running. Each batch covers up to five eligible turns, using ordinary user text,
  final answers, prior-turn context and eligible project memories. The model may charge for
  requests, including failed requests. Both sources share a daily UTC budget of completed
  batches (default three, maximum twenty). Failed or interrupted batches keep their place
  and do not use this budget. Cox waits an hour before retrying unless you change the capture
  settings. Capture status shows the cause of a failure. Unsafe or invalid items are excluded
  without discarding valid facts in the same response. New facts are saved as project memories,
  never as personal entries or edits to existing memories.

- **Agent access.** The **Project knowledge tools** switch is on by default, independently of
  pins and memory. These tools require a private thread in a registered project, not a scratch
  thread. `cox_project_knowledge_read` can search even unpinned entries. `cox_project_knowledge_write`
  requires full access, default (not Plan) mode and the current revision from a read. Neither
  tool can change settings, pin entries or switch plan storage.
- **Plans.** Track document steps with Markdown checkboxes under `## Steps` or `## 步骤`.
  Drafting from a ready task or choosing **Improve**
  or **Implement** on a plan prepares a draft in the current thread, a new thread or, when
  available, a new worktree. Review and send it yourself.

New entries stay local by default. In a trusted checkout, **Keep notes and tasks in the repository**
merges them with `.cox/notes-todos.json`. Turning it off copies them back locally and leaves the
file in place. Plans are separate: **Move to repository** shares the plan text in `.cox/plans/<uuid>.md`.
Cox reads existing shared plans even when note sharing is off. Comments, chat links, pins, decisions
task-to-document links, execution history and memories stay local. Git may ignore `.cox/`. Review and stage only the specific files you want
to share. **Never add the whole `.cox/` directory or Cox state to Git.**

## Durable Cox workflows

Cox can run its own durable TypeScript workflows on a Cox server. A workflow journals each step's result, can wait days for a signal or question, starts agents in ordinary threads, and wakes after a restart. Turn workflows on in **Settings → Scheduled tasks → Workflows**, then browse, start, and inspect them from the sidebar **Workflows** page or the **Workflow library**. Projects can also keep workflows in `.cox/workflows`; listing and reviewing those files is static, while saving a project workflow or choosing **Run** in **Workflow library → Projects** loads that exact file and its helpers as server code. Saving adds it to the library immediately, and Run opens a launch form without starting anything until you submit it; automatic triggers stay a separate switch. Cox Workflows are distinct from OMP's **Orchestrate** and **Workflowz** prompts and OMO Native's `mass ulw` task graph, which stay provider-native; they are also separate from scheduled tasks for a single prompt.

The library builds validated launch forms from each workflow's payload schema, pins a started run to the selected version and accepted file fingerprint, and reuses idempotency keys on retries. Assistant replies in a chat can propose a workflow or a run using inert `cox-workflow` and `cox-run` fences; nothing is saved or started until you review and approve it. An opt-in **Wake this chat** switch reports a completed run back to its originating thread once. Workflows can declare phases, step-to-phase mappings, descriptions, and journaled `Cox.log` lines; ended runs offer progress, phase activity, structured result reports, and on-demand source, input, and log inspection, with bounded deep search over retained run history. Trigger switches, last-fire diagnostics, and removing project workflows from the library are managed there.

**Workflows are unsandboxed Node.js code with the server user's full privileges, including file, network, and credential access.** Project scanning, listing, and source previews never execute a file, but saving a workflow or choosing **Run** on a project file loads its code and helpers as Node.js on the server with full privileges. Only save or run source you have reviewed. Do not put secrets in workflow inputs: inputs are not a secret store, inspection keeps only a sanitized copy, and automatic trigger runs keep no inspection input at all.

See [docs/user/workflows.md](docs/user/workflows.md) for setup, launching, reruns versus resumes, assistant fences, wake behavior, loading and removing project workflows, triggers, phases, reports, and search limits; [docs/internals/workflows.md](docs/internals/workflows.md) for architecture; the [`cox-workflows` skill](skills/cox-workflows/SKILL.md) for authoring; and the included [`upstream-watch.ts`](skills/cox-workflows/upstream-watch.ts) example.

## Requirements

- Node.js `26.15.1` (tested); npm for the published package, or pnpm `12.14.0` for source development and GitHub Release archives.
- Git and a supported agent provider configured locally. CLI-backed providers need their agent CLI installed and authenticated (for example Codex or Claude Code).
- A C/C++ build toolchain may be needed if a native dependency has no prebuilt binary for your platform.

## Managed Codex updates

Cox checks GitHub Releases first. If the API is rate-limited or unavailable, it checks the official `@openai/codex` package over HTTPS. If the GitHub download fails, Cox requests the same version's platform package from npm. It verifies GitHub SHA-256 or npm SHA-512 integrity and runs `codex --version` before activation. A failed integrity check stops installation. No npm executable or global install is required.

Set `COX_CODEX_UPDATE_SOURCE=auto` (default), `github` or `npm` in the **Cox server** environment. To use a trusted HTTPS registry, set `COX_CODEX_NPM_REGISTRY`; otherwise Cox uses `npm_config_registry`, `NPM_CONFIG_REGISTRY` or `https://registry.npmjs.org/`. Restart the server after changes. A mirror supplies both the executable and its checksum, so use only a registry you trust to distribute code. Do not put credentials in the URL.

## Subscription limits and Codex speed

In **Usage → Limits**, Cox shows remaining percentages and reset times when the connected
provider reports them. Missing quota data is not treated as an unused allowance.
ChatGPT plan sharing currently has no remaining-quota reader in Cox. Cursor SDK/API
credentials alone also do not provide the dashboard token used by Cox's quota reader;
Cox will not substitute another account's local login. These connections show the reason
and a link to the provider's usage dashboard instead. Use the connected account there.
API-key and custom API connections do not run ChatGPT subscription-limit queries.

### API gateways and custom models

For a shared connection, open **Settings → Model services**, add the base URL, API key and
supported protocols, then choose **Save and fetch models**. Model discovery reads metadata
only. You can also add or edit model metadata manually when a service has no model-list API.
In **Settings → Providers**, bind a Codex, Claude Code, Pi, Oh My Pi, OMO Native or OpenCode instance to the service,
select its models and a default. Unbinding restores that instance's independent settings.

Each service's **Request recovery** settings include an opt-in **Retry non-transient upstream
errors (e.g. HTTP 400)** switch, disabled by default for existing and new services. With
automatic retries enabled, it also retries upstream 4xx/5xx failures (including invalid
requests and authentication errors) before output starts. The separate 429 and upstream-tool
switches still apply, as do attempt/time budgets, cancellation and stateful-request limits.
Local gateway validation failures are not overridden; permanent upstream errors may waste usage.

OpenCode 2 discovers visible primary agents from each project's directory, including plugin
agents. In normal mode, an explicit Agent selection overrides the native session agent;
without a selection, Cox preserves the native default chosen when the session is created.
Plan mode temporarily selects `plan`, taking priority over the Agent selector. Returning to
normal mode restores the explicit selection or the session's original native agent. Switching
agents does not authorize switching away from the model and provider selected in Cox.

Workflow cache hits display a cache-reuse label and the original execution duration when
the provider supplies it. Legacy caches without execution timing display an unknown original
duration; cache-return timestamps are never treated as execution or cache-read durations.
Cox preserves cache metadata in stored snapshots, but cannot recover timings omitted by
the external Claude runtime's native journal. Persisting those timings for new native cache
entries requires a corrected upstream runtime, including its journal writer, reader and replay.

Cox keeps upstream keys and private headers in its local secret store. Agents receive
separate local gateway credentials. Native protocol requests pass through; other requests
use the embedded MIT-licensed [CLIProxyAPI translator SDK](https://github.com/router-for-me/CLIProxyAPI)
for OpenAI Responses, Chat Completions, Anthropic Messages and Gemini, including streaming
and tool calls. Conversion cannot add model capabilities. Stateful Responses conversion
requires complete conversation input; cross-protocol token counting is unavailable.
Credential rotation takes effect centrally. Finish active turns before changing bindings
or model catalogs, because provider configuration changes can recreate agent sessions.

In **Settings → Providers**, open a Codex or Claude instance and configure **API gateway → API URL / API key**. Keys are stored separately on the local host and are not returned to the browser as plaintext. These settings take precedence over subscription authentication for that instance; use separate instances to keep API and subscription connections available together. Codex gateways must support the OpenAI Responses API; Claude gateways must support the Anthropic Messages API.

Save the settings, then choose **Refresh models from gateway** under **Models**. Cox reads the gateway's model-list endpoint (including pagination), without sending paid inference probes. Model IDs, names, context limits, reasoning choices and image-input support are filled only when reported by the gateway. Many `/models` endpoints report only IDs, so unknown capabilities remain unset.

Use a model's edit button to override its context window (tokens), image-input support, or reasoning choices. Overrides are saved per instance and take precedence over subsequent discovery; they do not grant capabilities the upstream model lacks. Each override replaces only the values it sets: unset values, including empty reasoning lists saved by older settings, keep the discovered ones. Clearing the gateway settings restores the instance's original authentication configuration. Existing threads may need a new session to use changed connection settings.

Managed Codex preserves the speed tiers reported by its model catalog and forwards the
selected tier, including Fast, to app-server. Catalog entries are not proof of entitlement;
the upstream service can reject a tier for a particular account or connection. Cox does not
silently retry with a different tier.
Account-catalog speed options fill gaps in native model discovery without discarding
native model settings. Cox does not advertise Fast when neither catalog reports it.

### Oh My Pi

Oh My Pi (`omp`) is a separate, disabled-by-default provider. Open **Settings → Providers**,
select **Oh My Pi**, and choose **Install** to install
`@oh-my-pi/pi-coding-agent` 18.20.2 or newer. Cox installs the required Bun runtime in its own
tools directory when needed; it does not replace the Node runtime used by Cox. You can also
select an existing `omp` executable with **Binary path**.

Each instance keeps its native configuration and sessions in Cox's state directory. To use
existing Oh My Pi credentials, set **Oh My Pi configuration directory** to the corresponding
agent directory. Oh My Pi uses `models.yml` and `config.yml`; its configuration is independent
of Pi and OMO Native. Bind a model service to share Cox's model catalog and locally stored
credentials, or configure an independent model provider and API key.

Cox uses Oh My Pi's native RPC interface for streaming, tools, approvals and session
continuation. Installing or refreshing the provider only checks runtime and model metadata;
it does not start an agent turn.

When Cox launches Oh My Pi, it skips unrelated built-in model catalogs. A bound instance
uses Cox by default, even if the server shell has credentials for other providers. Explicit
provider and model choices still apply. Independent instances also discover providers from
`models.yml`, native logins and provider environment variables. Refresh the provider after
changing credentials. These limits apply to catalog discovery, not to network access by tools.

#### Choose models and defaults

- For a bound instance, open **Oh My Pi behavior → Configure with OMP recommendations**.
  Preview the picks against your available models, edit them, then choose **Apply Oh My Pi
  settings**. Automatic matching fills unset `smol`, `slow` and `judge` roles. You can turn
  it off. Explicit choices take precedence over automatic picks; a project's `.omp/config.yml`
  can override the automatic defaults. Auxiliary models can incur their own charges.
- Choose the **Advisor** role before enabling reviews. Use role fallbacks for retries, presets
  for reusable assignments, and task settings for per-agent concurrency, nesting, worktree
  isolation and **Cap subagent effort at parent**. The cap is on by default in Oh My Pi;
  turning it off lets subagents think at their own level and may increase reasoning costs.
  **Thinking titles** shows live task titles instead of thinking summaries on supported Claude
  models using the Anthropic API. Unset behavior settings inherit OMP's config; Cox writes
  these overrides only for OMP it launches, and newer settings stay inherited without a
  supported OMP version.
- To sign in with OMP itself, use its terminal login flow with the same agent directory.
  An installed binary does not imply a working model. If discovery cannot list your models,
  check the agent directory, credentials, model binding and launch arguments, then refresh.

#### Work in a thread

Use the model picker's options to choose **Inherit**, **On** or **Off** for **Advisor**,
**Long context** and **Automatic compaction**. These choices apply to this conversation,
not future chats. Cox shows only options it can check on your OMP version; 19.8.6 adds all
three, native Plan mode, local handoff, `/btw` injection and the native controls and session
history below. Loop and Guided Goal require an active OMP session that reports support; text
tools require a session that advertises the native text-tools command.

- **Orchestrate** and **Workflowz** above the message box toggle independently for the next
  message. A check mark means selected. Click again to cancel. The keywords go only to OMP
  when you send; neither the draft nor the Cox message text changes. OMP requires magic
  keywords to be enabled, with `task` available for
  Orchestrate and both `task` and `eval` available for Workflowz. These are OMP prompts, not
  Cox Workflow runs.
- Advisor reviews turns using an additional model. Long context allows larger windows where
  supported and can change pricing. Both can cost more. The status above the composer shows
  what is active; an enabled advisor without a model cannot review.
- The next send applies the choice. Changing long context or automatic compaction, or returning
  Advisor to **Inherit**, reopens the same conversation in a new OMP process. Let background
  work finish first. The picker does not change your global config. Typing OMP's own
  `/extended-context` command **does** change its global setting. If OMP cannot confirm a
  requested setting, Cox stops before sending the prompt; select **Inherit** or reopen the thread.
- **Fast mode** depends on the active model. **Plan** asks OMP to propose a plan. Approve to
  implement it, or enter feedback to refine it. `/compact` takes optional instructions.
- Open a native subagent's details for its reported model, thinking strength, token and cost
  breakdown, progress, tools, and outcome. Open its console to page through the transcript,
  send guidance or stop just that child. Missing counters are not estimates.
- Use `/btw` to ask a side question while work continues. Review the answer before sending
  anything back to the main task. `/side` is a separate Cox conversation. The thread menu's
  local handoff saves a brief without a model call; model-generated handoff uses a model and
  requires an idle turn.
- In an Ask form, review the prefilled answers before submitting. Leave a yes/no card blank
  to skip it; select the same verdict again to clear it. OMP's form RPC cannot receive
  per-card or option notes or inline answer images. Attachments in ordinary text answers
  are sent as paths on the server, not image content.
- **Thread details → Oh My Pi → Session controls** manages a live OMP session. Use **Refresh**
  for outside changes. **Not reported** means OMP hasn't confirmed a value.
- **Goal.** Create an OMP goal with an objective and optional positive token budget, or pause,
  resume or drop it. Cox shows the reported status (active, paused, budget-limited, complete or
  dropped), tokens used and time used. For an active or budget-limited goal, change or clear its
  budget; clearing keeps the goal without one. Budget changes use the active session's native
  goal-budget controls and require OMP support. By default, a goal takes effect on your next
  prompt; with `rpc` in `goal.continuationModes`, creating or resuming a goal can also start
  additional model turns automatically.
- **Guided Goal.** Start OMP's guided-goal interview with an optional objective as a new managed
  turn. It can create a goal that continues automatically and spends tokens until its success
  criteria and stop conditions are met. Guided Goal is unavailable during an active loop, when
  an active, paused or budget-limited goal blocks managed starts, or when the thread cannot
  start a turn.
- **Loop.** Arm OMP's native loop for additional repeats after your first prompt (the count
  excludes it) or a time limit in seconds. Optionally add a single-line server-side shell
  condition to repeat until or while the command succeeds; OMP checks it after the first prompt
  and before each repeat. Shell conditions require terminal-control permission, **Full access**
  in **Default** mode and explicit confirmation. Arm conditioned loops only from
  **Session controls**, even in **Full access**; typed `/loop` commands with `--until` or
  `--while` are refused, and slash commands cannot be sent as loop prompts. Arming waits for a
  prompt and runs no turns by itself; send a prompt from the panel or composer, or choose
  **Start loop**.
  **Pause loop** interrupts the current turn, and the next prompt resumes; pause is unavailable
  while native queued steering or follow-up messages exist. **Turn off loop** stops further
  repeats without interrupting a running turn. OMP's native prompt/compact loop mode is
  inherited, and Cox offers no reset.
- **Native queue.** OMP's steering and follow-up queue is shown separately from Cox's pending
  messages. In **Thread details**, remove a queued native steering or follow-up message, or
  promote a queued follow-up. A steering message cannot be removed once it is already being
  delivered. Choose one-at-a-time or all delivery for steering and follow-ups, and whether
  steering interrupts tools immediately or waits. These controls act on OMP's queue; Cox's
  own pending messages remain managed separately.
- **Cache and retry.** Set cache warming to **Off**, **During streaming** or **Idle**, turn
  automatic retry on or off, and abort a pending retry. Cache warming and retries may use
  extra tokens. These overrides apply to the running OMP process, not your global settings.
- **Text tools.** When OMP advertises the native text-tools command, **Session controls** shows
  **Text tools** for the current model. Text-formatted tool calls can run tools and stay off
  unless you allow them for that model. Files, web pages and images can induce such calls,
  which OMP cannot distinguish from intended ones. **Turn on text tools** warns and requires
  confirmation; the choice persists per model across sessions until turned off or reset. **Turn
  off text tools** disables it for the model; **Reset saved choice** forgets it (a global OMP
  setting can still enable calls). Status checks and changes use the current model and
  provider-management permission; changes wait for an idle turn. Changes also require **Full
  access** in **Default** mode and must use **Session controls**, even in **Full access**;
  typed `/text-tools on`, `off` or `reset` commands are refused. Cox does not edit OMP's global
  text-tool settings or bypass its per-model consent prompt.
- **Memory.** For a live OMP session, **Thread details** reports memory backend status, searches
  memories and saves one, showing backend availability, results and stored or queued results.
  Reading or searching requires provider-management access; saving also requires **Full
  access** in **Default** mode. With a **Local** backend, the memory panel lists project
  lessons and the summary, filters them by text, and edits or deletes a lesson after
  confirmation. Local reads require provider-management permission; edits and deletes also
  require **Full access** in **Default** mode and an idle turn, and stale revisions are
  refused. Other backends use status, search and save as available.
- **Session history.** Use **Session history…** in the thread menu to view the active branch,
  switch between branch tips, restore a previous branch, edit an assistant reply into a new
  branch, continue from the last assistant reply when OMP reports continue-shortcut support,
  and export HTML. Editing keeps the original reply on its own branch. Branch changes affect
  conversation context only, not workspace files; checkpoint rollback remains the separate
  way to restore files. History changes wait for the current turn and any checkpoint rollback
  to finish, and archived threads must be unarchived first.
- **Workpool batches.** When OMP runs an eval Workpool, Cox's workflow graph and list show
  actual batches only from OMP metadata; each batch links to its worker task and console.
  Same-pool edges reflect observed worker reuse or order, while cross-pool links come only
  from explicit parent task relationships in the same session; neither infers dependencies
  from task text. The dependency overview follows upstream and downstream links across pools,
  shows total downstream impact and opens linked nodes. **Turn history** filters the graph by
  turn, **Failed tasks** opens failed nodes, and running subagent counts exclude workpool
  summaries. Stop a worker individually from its console.
  -- **Task actions and retries.** Select a finished graph task for its diagnostic summary, copy
  the original assignment or failure summary, open its transcript when available, and edit a
  **New turn prompt**. Failed, completed and cancelled tasks can start a separate new turn in
  the parent thread after you review the prompt and confirm; skipped tasks cannot. These actions
  never retry the original worker, pool item or native task or rewind conversation history. If
  the task is missing, truncated or contains internal workpool markup, enter it yourself;
  prompts starting with a slash or shell command are refused, and provider or branch
  mismatches, busy or archived threads and missing access block the action.

Cox cleans up unused, verified configuration snapshots older than seven days when it next
prepares the instance, including after a reset. It skips active snapshots and shared data
directories. See the [OMP 19.8.6 RPC inventory](docs/upstream-audit-2026-12-21-omp/README.md)
for the distinction between native commands, Cox equivalents and unsupported features.

### OMO Native

**Start a parallel workflow** selects OMO's `mass ulw` mode for the next message. Click again
before sending to cancel. The shortcut stays out of the draft and Cox chat history. Like the
Oh My Pi workflow buttons, it does not apply to slash commands.

OMO Native is an independent, disabled-by-default provider. Enable it in **Settings →
Providers** and use **Install** to install `omo-ai` 5.1.108 or newer into Cox's
tools directory. An existing official `omo` binary can also be selected by absolute path.
Independent instances keep credentials, native settings, sessions and tasks under Cox's
state directory; an explicit OMO configuration directory can use existing credentials.

Bind OMO Native to one model service to share its available tool-capable models. Cox writes
an isolated `model-services/runtime/<instance>/omo/models.json` and session directory under
its state directory. Models keep their exact upstream IDs with a `cox/` slug prefix.
**OMO native roles** assigns models to agents and categories; empty assignments inherit the
main model. The binding default can also be left empty to use the first available model.
Use **Apply OMO models** to save the binding, main default and role assignments together.
With a model service binding, choose a **Recommendation model** and use **Generate recommendation
draft** to ask it to assign the bound catalog to every agent and category, including
custom roles. This sends a model request through the saved service connection. The result
and explanation form an editable draft; review individual assignments and use **Apply OMO
models** to save it. Generation never saves settings automatically. Responses referencing
models outside the binding are rejected, and a response generated for an older draft cannot
overwrite edits made while the request was running.
Agents and categories can be searched and collapsed. Unapplied changes are marked explicitly;
generating over an edited draft requires confirmation, and a failed save preserves the draft
for retry. The provider setup section supports one-click OMO installation, progress and retry.
Custom role names start with a letter and contain only letters, digits, underscores or
hyphens, up to 64 characters. Reserved object property names are rejected.

Managed roles can select only available models from that instance's service binding.
Before removing or ignoring a referenced model, clear or reassign its roles. If an explicitly
selected role or main model becomes unavailable, Cox reports an error and preserves the
selection so it can be repaired in settings. It does not silently choose another role model.

OMO owns its native tasks, task results, bundled skills and continuation loops. Cox waits
for the root lifecycle to finish, including children and background work. Stop pauses the
root and cancels its unfinished tasks; a new message continues the saved conversation.
Native child approvals are presented through Cox. Managed sessions use only bound models,
including explicit task model overrides, and keep upstream credentials in the Cox gateway.
OMO receives and reports Cox's permission mode when its session is restored and before each turn;
unconfirmed permission changes stop the session. In-process native children follow the live parent
mode: workspace edits are accepted in Auto-accept edits, while supervised changes, commands and
out-of-workspace requests retain their native approval checks. Full access must be chosen explicitly.
OMO native `task` children are shown in Cox's subagent list with their role, actual model,
task, status and output. Each opens a read-only child conversation with the native assistant
transcript, tool summaries and result; Cox does not launch another agent for that view.
Restoring a session refreshes its task and Todo snapshots without sending a model request.
`mass ulw` workflows have a live dependency graph and a list alternative, including waves,
critical paths, retries, errors and links to the same native child conversations. Stop preserves
paused native nodes so an explicit user Resume can continue the original workflow.
All providers prefer their available native subagent tools for ordinary delegation and parallel work.
Cox delegation is reserved for an explicit Cox agent/provider request or a required capability the
native tool does not support, including Pi instances without a native subagent extension. Native
errors are reported without silently switching tools or providers.
OMO's structured Todo list appears under Execution steps separately from native child tasks.
Phase names and task progress follow the current session branch; continuing or restoring a session
refreshes its Todo snapshot. Dropped tasks and explicit clears are reflected without parsing chat text.
Pi/OMO activates the Cox orchestration tools independently of the model protocol. The native
`tool_search` can discover optional tools; use their full `mcp__cox__...` names. Explicit tool
allowlists and exclusions still apply. Startup checks distinguish native task availability from
Cox orchestration availability rather than treating one as a fallback for the other.

Model catalogs can be edited in place beside each model; adding a model opens its editor above
the catalog. Clearing a catalog requires confirmation and keeps its service connection and
credentials. Unbind agents first before clearing models they depend on. OMO role settings use
separate role cards on both desktop and narrow screens.
Automatic global memory is enabled by default and can be disabled in the OMO instance settings.
It is shared across that instance's projects, stored in Cox's own instance directory, and never
uses the user's global `~/.omo` memory. Remote synchronization is disabled. Background memory
models use the bound Cox catalog and gateway; Cox waits for their tracked work before settling
the turn. Without a Cox model-service binding, local memory remains available but background
model work is disabled. Official OMO 5.1.108 or newer npm and standalone runtimes are supported.
Memory integration uses structural feature detection rather than pinning minified source hashes,
and reports a status warning when a safety patch cannot be applied instead of refusing to start.
Native terminal onboarding, terminal side panels, telemetry, device services and remote thread
tools are not enabled in Cox sessions. Cox injects its own role configuration without writing
the user's global or project `omo.json`. OMO 5.1.108 merged `deep-low` and `deep-high` into one
`deep` lane; saved assignments for the old names carry over to `deep`.

## Development

Source builds require Go `1.27.3` in addition to Node and pnpm. Run
`node scripts/build-protocol-bridge.ts` before using protocol conversion in development,
and `pnpm test:protocol-bridge` to test the converter. `pnpm build` builds it automatically;
published packages include the native converter and do not require Go. See
[`native/protocol-bridge/README.md`](native/protocol-bridge/README.md) for packaging and limits.

```sh
pnpm install
pnpm dev
```

Open `http://127.0.0.1:5733`. Follow the local authentication flow printed by the server. The development server proxies API and WebSocket requests to `127.0.0.1:4773`; do not set `VITE_HTTP_URL` or `VITE_WS_URL`.

Development state is isolated in this checkout's `.cox/`. It does not read or seed from `~/.t3`. Use `COX_SERVER_PORT` and `COX_WEB_PORT` in your environment or `.env` to change ports. `pnpm dev:server` and `pnpm dev:web` run either half separately.

## Production

For the npm installation and upgrade commands, see [Quick start (npm)](#quick-start-npm).

For a GitHub Release, download `cox-v<VERSION>.tar.gz` and `SHA256SUMS`, verify the checksum,
extract the archive, and run `pnpm install --frozen-lockfile` followed by `pnpm start`.
The release asset includes prebuilt Web/server code but not Node or dependencies. Linux x64
is the initially validated platform. See [RELEASING.md](RELEASING.md) for details.

When building from a source checkout instead:

```sh
pnpm build
pnpm start
```

The local server serves the built Web app and its API from one origin. Use the local browser URL printed on startup. Production data defaults to `~/.cox`; `--home-dir` selects a different Cox data directory. Run `pnpm --filter cox start --help` for CLI options.

Cox listens on `127.0.0.1` by default and must not be exposed directly to an untrusted network. To reach it from another device, see [Password sign-in and remote access](#password-sign-in-and-remote-access). Local authentication and origin checks remain necessary because agent access includes filesystem and terminal operations.

## Desktop clients

The desktop shell and Cox backend have independent versions. Cox releases use root/server
versions and `v<VERSION>` tags; desktop releases use `apps/desktop/package.json` and
`desktop-v<VERSION>` tags.

Under **Connections → This computer**, the desktop backend defaults to `127.0.0.1` and an
automatic port. Choose a fixed port or set a password independently. Listening on `0.0.0.0`
requires a password and exposes **all IPv4 interfaces**. Changes apply at the next backend
start. Signed-in users can run commands and use the host's enabled Computer Control tools
subject to the existing approvals. Use HTTPS for nonlocal access; see
[Password sign-in and remote access](#password-sign-in-and-remote-access).

Choose **Connections** in the native menu to switch between this computer and a saved remote
server. Remote entries require an HTTPS origin such as `https://cox.example.com`; the server must
also be configured with `COX_AUTH_PASSWORD`. Credentials in URLs, plain HTTP and certificate-error
bypasses are rejected. The remote server supplies its own matching Web UI and uses the normal
Cox password page and same-origin HTTPS/WSS API/WebSocket connections. Passwords are not saved in the
desktop connection file. Each server has an isolated browser profile, and forgetting it clears
that profile's local session and cached data. Remote pages cannot manage the local backend or
desktop updates. Local and remote instances can stay available at the same time; switching to a
remote server does not stop the local backend or its tasks. Disconnecting or quitting remote mode
does not stop server-side agents or terminals. Third-party
SSO redirects from an authenticating proxy are not embedded in the desktop window.

- Combined installers include both versions in their filenames: for example,
  `cox-desktop-0.2.7-cox-0.1.45-mac-arm64.dmg`. macOS releases provide DMG installers only, without duplicate ZIP packages.
- Client-only installers, such as `cox-desktop-0.2.7-client-only-win-x64.exe`, include the browser shell,
  standalone Node and npm, but **no Cox backend**. Their first local session needs internet access
  to install the latest stable `@doublepi123/cox`; choosing a remote server does not install a local
  backend. No global Node/npm/Cox installation is needed.
  A failed initial download offers Retry/Quit; subsequent launches use the verified local
  installation and can run offline (`--offline` disables update checks).
- The client checks for Cox updates at startup and every six hours. Settings → About shows
  the client, installed Cox and bundled Cox versions separately and allows manual checks.
  Older Cox browser builds retain the native menu's update-check fallback.
- Updates verify the official npm package name, fixed HTTPS registry URL, SHA-512 and
  desktop/Node compatibility, then smoke-test an isolated installation. Downloading does not
  stop running tasks. A staged update activates on the **next normal launch**.
- Backend binaries live in `~/.cox/desktop/backend-updates`, never inside the signed `.app`.
  Bundled backends are cached there too: a newer combination installer activates its newer
  Cox, while an older bundle cannot replace a newer managed installation. Switching to a
  client-only installer retains an already cached backend even when offline.
  Before activation, with no previous backend alive, the client snapshots desktop userdata.
  Failed/interrupted activation restores the old backend **and its matching data snapshot**;
  it never starts older code against a partially migrated database. The current and previous
  managed binaries and latest recovery backup are retained.

Each stable Cox npm publication automatically builds a latest-Cox/latest-released-client
combination. Each desktop release builds that combination **and** client-only installers for
macOS ARM/Intel and Windows. Packages are published only after all native checks pass.
The first independent desktop release must be published before Cox-triggered combination
builds can select it. See [RELEASING.md](RELEASING.md#desktop-release-matrix).

## Mobile access and notifications

### Phone browsers and Home Screen PWAs (`@t3tools/web`)

Connect any modern phone or tablet browser directly to your Cox server over Tailscale HTTPS, Cloudflare Tunnel with Cloudflare Access, or a TLS reverse proxy with `COX_AUTH_PASSWORD` enabled. On `360px-430px` touch viewports, `@t3tools/web` switches Diff and Preview panels into full-width single-surface sheets (defaulting to unified diffs on `<640px`), pins a thumb-zone workspace bar (**Threads**, **New Thread**, **Changes/Diff**, **Terminal**, plus **Servers** inside Cox Mobile) that hides when the virtual keyboard opens, and keeps `ask_user_question`, tool approvals, and secret prompts scrollable within the live visual viewport.

Touch controls extend across the coding surfaces: the Ghostty WASM terminal adds one-shot and double-tap-locked `Ctrl` and `Alt` modifiers, clipboard paste, font-size zoom, and single-finger vertical scrollback; OMO Native DAG workflows open in a compact wave list with a one-tap toggle to a pinch-to-zoom, touch-pannable graph sheet; and mobile attachments compress `>2 MB` camera photos client-side while automatically refreshing an expired 10-minute signed upload token once on cellular drops without losing your draft. On HTTPS origins, `/sw.js` serves HTML navigations strictly network-first (`cache: "no-store"`) so Cox server upgrades never hit client/server protocol skew.

### Cox Mobile native shell (`@cox/mobile`)

[`apps/mobile`](apps/mobile/README.md) (`@cox/mobile`, bundle and application ID `dev.doublepi.cox.mobile`) is a pure-remote Capacitor launcher paired with isolated native workspace WebViews for **iOS 17+** (`WKWebsiteDataStore(forIdentifier:)`) and **Android 8+ Lite** (`androidx.webkit` `MULTI_PROFILE`, `<20 MB` APK). It never embeds a local backend or client self-updater; each workspace loads the remote server's own matching Web UI directly on its canonical origin.

- **Multi-server isolation and quick switching**: keeps up to 2 active server WebViews warm in an LRU pool. The server's sidebar switcher returns to the Connection Manager; Android system back and an iOS edge swipe do the same from the workspace root. Each server's `environmentId` is pinned during preflight (`/.well-known/t3/environment` and `/api/auth/session`), and forgetting a profile wipes its isolated cookies and storage.
- **Biometric password vault and Cloudflare Access**: `CoxVaultPlugin` stores optional per-server passwords in Apple Keychain (Face ID / Touch ID) or Android Keystore `EncryptedSharedPreferences` (`BiometricPrompt`), exchanging credentials natively via `POST /api/auth/browser-session` without exposing secrets to remote JavaScript. Servers gated by Cloudflare Access complete SSO through a quarantined `GatewayHandoff` barrier before `window.__coxMobileShell__` attaches with a rotated 256-bit token.
- **Transport policy**: requires `https://` by default (for example `https://cox.example.com`) and permits password-protected LAN or Tailscale HTTP (such as `http://192.0.2.10:3773`) only after explicit per-server user opt-in.
- **Build and verification commands**: run `pnpm mobile:dev`, `pnpm mobile:build`, `pnpm mobile:test`, `pnpm mobile:smoke`, and `pnpm --filter @cox/mobile verify:package` from the repository root. See [`apps/mobile/README.md`](apps/mobile/README.md) for Xcode, Gradle, and sideloading instructions.

### Standalone Android `CoCode` (`io.cocode.app`) interoperability

Android users can install `@cox/mobile` (`dev.doublepi.cox.mobile`) alongside standalone [`CoCode`](site/cocode/index.html) (`io.cocode.app`) without package or storage conflicts. Choose `@cox/mobile` when all your repositories and agents run on remote hosts and you want a tiny multi-server remote client; choose `CoCode` when you want an unrooted on-device Alpine Linux / PRoot environment running a local Cox server (`127.0.0.1:3773`) and agent CLIs directly on the phone, plus remote connections. Both Android shells enforce the same `MULTI_PROFILE` fail-closed `IsolationPanel` (offering **Open in Browser** rather than falling back to the global `CookieManager`), Cloudflare Access `GatewayHandoff`, origin-checked cookie downloads, and `environmentId` pinning. See [`docs/mobile-cocode-interop.md`](docs/mobile-cocode-interop.md) for the full comparison and `coxMobileShell` bridge specification.

### Background agent notifications (`/settings/notifications`)

Open **Settings → Notifications** (`/settings/notifications`, backed by authenticated `/api/notifications/*` routes) to receive alerts while your phone is locked or another app is in front:

- **Self-hosted Web Push (RFC 8291 / 8292 VAPID)**: Cox operates zero Cox-run cloud relays or account services. Your Cox server auto-generates a local P-256 VAPID keypair, encrypts payloads end-to-end (`aes128gcm`) to each browser's P-256 subscription key, and posts the ciphertext directly to the browser's standard push endpoint (such as Apple, Google, or Mozilla push infrastructure), so browser push providers deliver opaque ciphertext without plaintext access. Browser Web Push requires an HTTPS origin, and iOS 16.4+ Safari requires adding Cox to the Home Screen as a standalone PWA first.
- **SSRF-hardened outbound webhooks**: configure up to 10 **Bark**, **Telegram Bot**, **Ntfy**, or **HMAC-signed Generic JSON** (`X-Cox-Signature-256`) channels. Outbound webhooks work with `@cox/mobile`, `CoCode`, and plain HTTP LAN servers (`Allow private network HTTP` permits private `http://` targets while still blocking Cox's own port, link-local/metadata addresses, and redirects). **Bark** is recommended on iOS for instant `timeSensitive` native push notifications with tap-to-open thread deep links even over plain HTTP LAN connections.
- **Strict attention filtering**: notifications fire only on non-archived, non-snoozed top-level threads for real human-attention prompts (`ask_user_question`, command/file/permission/MCP approvals, and secret prompts) and root turn completion or failure, while suppressing synthetic OMO internal wait markers (`goal_blocked`, `goal_paused`, `stalled`, `interrupted_run`, and prose `question`).

## Password sign-in and remote access

Cox defaults to loopback (`127.0.0.1`). Without a password, the local browser automatically establishes a session; no token or pairing link is needed. Never expose this local-no-password mode through a reverse proxy, tunnel, or port forward.

To require sign-in, set a password of at least 8 characters before starting Cox:

```sh
COX_AUTH_PASSWORD='use-a-long-random-password' cox --no-browser
```

The password protects localhost as well as external access. Configuring a password never changes the listen address automatically. A browser stays signed in for up to 30 days. After 10 failed attempts within 5 minutes, password sign-in pauses until that window passes. When a service manager runs Cox, keep the variable in an environment file that only you can read rather than on the command line. The previous name, `T3CODE_AUTH_PASSWORD`, is still accepted.

To listen beyond loopback, explicitly pass `--host 0.0.0.0`, `--host ::`, or a numeric IPv4/IPv6 address together with `COX_AUTH_PASSWORD`; DNS hostnames other than `localhost` are rejected. Agents still receive a loopback model-gateway URL (`127.0.0.1` or `[::1]`) so local runtimes can connect; the listen address is not copied into those URLs. Development Web URLs remain restricted to loopback. Use HTTPS for nonlocal browser access, typically with a TLS reverse proxy forwarding to Cox. The desktop client requires HTTPS and password authentication for remote connections. CLI `auth session issue/list/revoke` commands are a trusted local control plane: they reuse the persisted authentication policy without changing it, even when the shell does not inherit the service's password environment.

Password sign-in is meant for personal use on a trusted internal network. Do not rely on it alone on the public internet: the password would be the only barrier in front of agents that run commands and edit files. For internet access, put an authenticating proxy in front of Cox, such as Cloudflare Access with Cloudflare Tunnel, or a similar identity-aware proxy or VPN, and keep the password as a second layer. The proxy must use HTTPS, support WebSockets, and preserve the public host in `Host`; untrusted forwarded headers do not authorize browser origins.

Upgrading from pairing authentication invalidates existing browser and client sessions, including MCP clients; sign in or approve clients again. Projects, threads, messages, and provider credentials are preserved. Changing or removing the server password also invalidates existing sessions. Back up the Cox data directory before upgrading; downgrading across this authentication migration requires restoring the matching pre-upgrade backup.

## Checks

```sh
pnpm test
pnpm typecheck
pnpm build
```

Package tests can also be run with `pnpm exec vp test run <test-file>`.

The full server suite (`pnpm --filter cox test`) additionally needs a C compiler for native-launcher fixtures and Playwright Chromium with its platform libraries for headless browser tests. Install the browser with `pnpm --filter cox exec playwright-core install chromium`; these are test prerequisites, not desktop-client components.

## npm publishing

The `Publish npm package` workflow (`.github/workflows/npm-publish.yml`) defaults to npm Trusted Publishing (OIDC) on GitHub-hosted runners. Tag-triggered publishing uses OIDC; the `token` option is only an explicit bootstrap fallback, never an automatic retry.

In the npm settings for `@doublepi123/cox`, configure a GitHub Actions trusted publisher with organization/user `doublepi123`, repository `cox`, and workflow filename `npm-publish.yml`. Leave the environment field empty unless the workflow is also configured to use that GitHub environment. This npm-side trust binding is separate from the checked-in workflow and cannot be inferred from `id-token: write` alone.

After the binding is configured, publish through the workflow with `authentication=oidc`; no `NPM_TOKEN` repository secret is required for that mode. Local `npm publish` does not inherit GitHub's OIDC identity. Do not remove an existing bootstrap token until a real workflow publish has verified the trust binding. Version tags and package publication remain explicit release operations, not part of desktop test builds.

## Layout

- `apps/web`: browser UI.
- `apps/server`: local API, agent processes and orchestration.
- `apps/desktop`: Electron desktop shell for macOS and Windows.
- `apps/mobile`: `@cox/mobile` pure-remote Capacitor launcher and native isolated WebView shell for iOS 17+ and Android 8+ Lite.
- `packages/client-runtime`: browser state and local connection runtime.
- `packages/contracts`, `packages/shared`: wire contracts and shared utilities.
- `packages/provider-*`: local agent adapters.
- `packages/source-control-*`: Git hosting integrations used with local projects.

Internal `@t3tools/*` package identifiers are retained to keep the derived source compatible; they do not imply a connection to T3 cloud services.

The Cox icon is maintained in `apps/web/public/cox.svg` and reused by the interface, splash,
browser favicon, and Cox Mobile app icons. After editing it, run `node scripts/generate-icons.mjs`
to regenerate the PNG and ICO variants plus the iOS, Android, and launch images.
`node scripts/generate-icons.mjs --check` fails if a Capacitor placeholder icon is committed.
This maintenance command requires Playwright's headless Chromium.

## Attribution

This project retains the upstream MIT license and third-party notices. See [LICENSE](LICENSE). Cox is a derivative project, not an official T3 release.

The official OmO provider icon is separately licensed under Sustainable Use License 1.0,
including its non-commercial redistribution restrictions; it is not covered by Cox's MIT
license. See [the icon notice](apps/web/src/components/OmoIcon.NOTICE.txt) and the bundled
third-party notices for the source, modifications and full terms.
