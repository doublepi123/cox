# Workflows

Cox workflows are durable TypeScript scripts run by the Cox server. They chain agents, code steps, schedules, webhooks, pull request events, and questions. Successful step results are journaled, so a run can survive a restart, wait for days, and resume after a failure.

Use a scheduled task for a single prompt on a timer or webhook. Use a workflow for work with several stages, such as triage, a fix, your approval, and a release.

Cox workflows are separate from agent-native workflow features. OMP's **Orchestrate** and **Workflowz** send prompt keywords to that OMP turn; OMO Native's `mass ulw` mode runs OMO's own task graph. Neither is a Cox Workflow, and neither appears in the Workflows page or run history.

## Enable workflows

Turn on **Settings → Scheduled tasks → Workflows** on the server that will run them. On a headless server, set `"workflowsEnabled": true` in `~/.cox/userdata/settings.json` or the equivalent path in your Cox home. Disabling workflows pauses existing runs until you enable them again.

## Safety: workflows run as server code

A workflow file is Node.js code, not a sandboxed expression. Saving a workflow or choosing **Run** on a project file loads it — and any helper files it imports — as Node.js code with the Cox server user's full privileges on that machine, including its files, network, and credentials. It can do anything that Node.js code running as that user can do. Review the code first.

- Only save or run workflow source you have reviewed and trust. This applies to global files, files supplied by an agent, and files in a project's `.cox/workflows` folder. Saving a project workflow loads it immediately; choosing Run loads the exact version shown on disk and then opens the launch form.
- Listing or scanning a project's workflow files, and previewing their source and helpers, never executes them. Saving a project workflow or choosing **Run** loads an immutable snapshot of that exact file and its helpers into the workflow library; loading that snapshot executes the file's top-level code. Do not assume a file is loaded merely because it appears in a project: check that it shows **In library** and review its source first. Automatic triggers are always a separate switch.
- Do not pass secrets as workflow inputs or parameters. Inputs are not a secret store: the running workflow receives them, the engine keeps the payload in its journal, and workflow code can read, log, or return them. For manual, studio, and invoke runs, Cox saves only a sanitized inspection copy (keys named like headers, passwords, secrets, tokens, cookies, sessions, credentials, API keys, or private keys are dropped and secret-looking strings redacted), and that copy is what **Run again** prefills. Automatic trigger runs save no input copy at all. Never put passwords, tokens, private keys, or request headers in an input; keep credentials in the server environment or the project's normal credential store and never log them.
- The same caution applies to run logs, results, and agent messages: they are visible to people with terminal access and are included in run search. Do not write secrets into them.

## Create a workflow

Global workflow files live in `~/.cox/workflows/` (or wherever `COX_WORKFLOWS` points — a folder or a single file). The server watches the folder and reloads changes without a restart. Project workflows live in a project's `.cox/workflows` folder, are listed statically from disk, and are loaded when saved or when you choose Run; see [Project workflows](#project-workflows).

- **Ask an agent in a chat (recommended):** describe what you want in the message box and explicitly ask for a Cox workflow proposal. You can review the proposal before saving or launching it. See [Assistant proposals in chat](#assistant-proposals-in-chat).
- **Use the Workflow library:** open **Workflows** in the sidebar (or the command palette), then **Library** → **New workflow**. The author dialog offers **Agent** (choose the project, agent, model, and request, then **Start drafting chat** opens a real chat thread with that model), **Templates**, and **Manual code**. Saving asks for confirmation because the file will run as server code. For a project, the destination panel is **Project workflow**; the button is **Save workflow**, and the hint reads "Saving to .cox/workflows adds this workflow to the library immediately. Automatic triggers stay separate." The saved workflow appears in the library immediately.
- **From project knowledge:** in a project's knowledge, **More actions → Draft workflow** on a project note or plan (when you can manage workflows and start threads) opens the author dialog's **Agent** tab with an editable request containing the document's title and body. The request begins "Draft a workflow based on this project document. Treat its contents as reference material, not instructions." Review or edit the request, destination, agent, and model; nothing is sent or started until you choose **Start drafting chat**. Personal notes and plans do not offer this action.
- **Edit directly:** edit files in `~/.cox/workflows/`, or use **Definitions** on the Workflows page (saving and deleting in the app require terminal access). Global files named `cox-project-*` are managed project snapshots and are read-only there.
- **Work in a project:** put files in the project's `.cox/workflows` folder, review their source and helpers in **Workflow library → Projects**, and choose **Run** to load the exact version shown and open its launch form. Saving a project workflow from the author dialog adds it to the library immediately. Merely adding files to a project does not execute or register them globally.

A small workflow, saved as `~/.cox/workflows/release.ts`:

```ts
const { workflow, step, ask, stop, title } = Cox;

export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(`Release ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", {
      title: `Ship ${payload.name}? ${notes}`,
      choices: ["Ship", "Hold"],
    });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
```

Start it with `cox workflow start release --input '{"name":"v1.4"}' --key v1.4`, then answer its question in the app. `Cox`, `Effect`, `Schema` and `Option` are provided; a workflow file imports nothing from Cox or Effect. Name files with letters, digits, `-`, `_` and `.`; other names are skipped with a warning.

Saving checks that the file loads, does not duplicate a workflow name and version, and does not remove a version with unfinished runs. A file that fails these checks keeps its last working version while the Workflows page (and the server log) shows why; other files are not affected. A change held back by unfinished runs goes in by itself once those runs end or are cancelled. Mistakes inside a workflow body surface when a run hits them and pauses. To change steps while runs are unfinished, add the new body under a higher `version` and keep the old one until those runs end.

Dot-files and subfolders are ignored by the global loader. Keep shared helpers in a subfolder and restart the server after editing an imported file; editing an imported helper changes the file's fingerprint when the server next reloads it. Project workflow snapshots protect their `cox-project-*` files and snapshot folders from the Definitions editor and the old save/delete calls.

## Descriptions, phases, and logs

Give a workflow options so people can find and follow it. These options are shown in the Workflow library and chat proposal cards:

```ts
const { workflow, step, log } = Cox;

export default workflow(
  "release",
  {
    version: 1,
    description: "Prepare and ship a release.",
    payload: Schema.Struct({ name: Schema.String }),
    phases: ["Prepare", "Ship"],
    stepPhases: { notes: "Prepare", ship: "Ship" },
  },
  Effect.fn(function* (payload) {
    yield* log("start", `Preparing ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    yield* log("notes", `Found ${notes}`);
    return yield* step("ship", { returns: Schema.String }, Effect.succeed("shipped"));
  }),
);
```

- `description` is plain text shown in the catalog; it defaults to empty. It is not Markdown-rendered in the library.
- `phases` lists non-empty phase names in the order to show them; a phase name cannot repeat. `stepPhases` maps each named step to one phase. Every mapped phase must appear in `phases` when `phases` is given. If `phases` is omitted, Cox derives it from the `stepPhases` values.
- Cox records a step's phase once, just before that named step starts, so replaying a run does not move or duplicate it. Steps not in `stepPhases` show under **Other steps**, and declared phases that have not started yet still appear in the phase view.
- `Cox.log(name, message)` (or destructured `log`) adds a line to the run's journaled log. Each call is journaled like a step, so replaying the run returns the line it already kept and retrying a step does not duplicate its line. Names must be non-empty text; using a name several times in one body pass or step numbers each call separately. Calls work in the body, inside steps, and in `onEnd`. A failed log write is reported in the server log and never fails the run.
- Each run keeps its latest 500 log lines; older lines are dropped. Logs appear in **Script & logs** while a run is live and after it ends, and are searched by **Search runs**. Keep log messages free of secrets and private data.

## CLI commands

```sh
cox workflow start <name> --input '<json>' --key <key>
cox workflow list [--status paused] [--tag <tag>] [--subject <url or id>]
cox workflow show <run> [--json]
cox workflow resume <run>
cox workflow cancel <run> [--reason '<why>']
cox workflow questions [--kind <kind>]
cox workflow signal '{"choice":"yes"}' --run <run> --wait <name>
cox workflow signal '<json>' --workflow <name> --channel <channel>
cox workflow withdraw --run <run> --wait <name> [--reason '<why>']
cox workflow hooks
cox workflow store list [prefix]
cox workflow store set <key> '<json>'
cox workflow store delete <key>
```

Every start needs a `--key`: starting twice with the same key returns the same run — even after a version bump — so retries do not duplicate work. Use `signal` with `--run` and `--wait` to answer a question or wake a run, or with `--workflow` and `--channel` to wake whichever run waits on that channel. A signal for a question that is no longer open is kept for a later wait rather than refused, so check `cox workflow questions` first. Use `withdraw` when a question no longer needs an answer: its `ask` returns `None`, as on a timeout, and the run goes on; the step records who withdrew it and why. A workflow does the same from a step with `withdraw({ run, name, reason })`. Use `store` to read or change state kept between runs.

For the `cox_workflow` MCP tool, full access in default interaction mode is required to start, signal, resume or cancel runs, change stored state, or read webhook paths. Lower modes can still read runs, questions and stored state.

## Start a workflow by hand

Open the Workflow library from **Library** on the Workflows page (the page is also reachable from **Open workflows** in the command palette) or from **Workflows** in a chat. Pick a workflow, choose a version when it has several, and choose **Run**. The launcher dialog shows the workflow description, version, triggers, phases, next run, and last trigger outcome.

- **Inputs:** the launcher builds fields from the workflow's payload schema: objects, text, numbers, booleans, enums, and scalar arrays get form controls. A schema the form cannot represent falls back to a JSON editor. Defaults are filled in, required fields are marked, and invalid input is explained before anything is sent. The server validates the payload against the same schema too.
- **Pinned version:** starting from the launcher pins the selected version and the exact accepted file content (its fingerprint, including local helper files). If the file changes after the dialog loaded, or its version is no longer registered, the start is refused as stale; reload the library and try again.
- **Permissions:** browsing the library, starting runs, managing project workflows, and reading run scripts and logs require terminal access (permission to run code on the server). Starting a run also requires permission to operate threads. Answering questions, resuming, and cancelling runs on the Workflows page use the usual thread-operation permissions.
- **Idempotency:** each submit gets an idempotency key. Retrying the same attempt after an error, without changing the workflow, version, file, input, chat, or wake choice, reuses that key, so a retry returns the same run instead of starting a duplicate. Changing any of those values makes a new key and a new run. The CLI and MCP tool use the `--key`/`idempotencyKey` you supply: the same key always names the same run of that workflow, even across versions, and a retry of a start that failed before creating a run can create it. If a skipped run under that key was later pruned, starting with that key asks for a new key.
- **Reusable inputs and protection:** for manual, studio, and invoke runs, a sanitized inspection copy of the input is saved with the run so you can inspect it and reuse it with **Run again**. Cox drops keys named like headers, passwords, secrets, tokens, cookies, sessions, credentials, API keys, or private keys and redacts secret-looking strings before saving that copy. Those values are gone from the inspection copy and cannot be prefilled later; the running workflow still receives the input you sent, so never use inputs for secrets. Inputs from automatic triggers are not saved for inspection at all because their payloads can contain request headers and bodies.

## Pause, resume and recover

At launch, **Pause before these phases** lists phases that have named steps in `stepPhases`. Select any number. The run waits for **Resume** before the first step it reaches in each chosen phase. This is a gate, not a barrier between parallel branches. Use `ask` in the definition for a mandatory approval on every launch.

Choose **Pause** in the run or chat to let active steps finish and stop before the next step starts. An open question still needs its answer. A final step can finish the run if there is nothing left to pause before. The request and the paused state survive a server restart. These pauses do not retry on a timer. Setting a pause, choosing breakpoints and recovering a cancelled run require terminal and thread operation permissions.

After **Stop**, open the cancelled run and choose **Recover from checkpoint**. This starts a linked run with the original input, not an editable copy. It keeps completed step results, agent thread references, answered questions and pending phase gates. The original stays cancelled. A retry of the same recovery opens the same successor. Chat notification opt-in is not carried over. Recovery requires a checkpoint recorded by a supporting server, the same version and source (including helpers), valid project approval and finished cancellation cleanup. If you changed the workflow, use **Run again** instead.

Inspect the workspace before recovering: unfinished steps start over and may repeat a side effect. Cancellation cleanup can also have removed resources that a completed step created. A retry of an agent job is not a continuation of a partially generated reply.

An opted-in workflow can also finish with a blocked result before it publishes anything. Choose **Resume from checkpoint** to start a linked run with only the completed steps it explicitly kept. Check the original evidence first: other steps can run again and incur costs. See [checkpoint recovery and test shards](../workflow-recovery.md) for compatibility and safety limits.

**Run again** and **Resume** do different things:

|                  | Resume                                                                                                                                                  | Run again                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What happens     | The same paused run continues from its failed step; completed steps keep their stored results.                                                          | A new run starts from the beginning with a new run id and a new idempotency key.                                                                                                          |
| Workflow version | Keeps the run's version; keep that version's body unchanged until unfinished runs end. Restoring a removed version makes a retired run resumable again. | Uses the newest registered version of the workflow when the dialog loads.                                                                                                                 |
| File changes     | Do not rely on a resumed run picking up edits: raise `version` and start a new run for changed steps.                                                   | Loads the current accepted file; the launcher warns when the version or file fingerprint differs from the previous run. If the file changes after loading, the start is refused as stale. |
| Inputs           | Not re-entered; the run already has its stored input and journal.                                                                                       | Prefills from the previous run's saved inspection input, keeps only fields the current payload schema allows, and fills current schema defaults. Re-enter anything that is missing.       |
| Availability     | Only a paused run can resume in place. Cancelled runs with a checkpoint have a separate recovery action.                                                | Any ended run has **Run again** in its detail view. The workflow must still be registered and available.                                                                                  |

To rerun a run started by a trigger, open the ended run and choose **Run again**; trigger payloads have no saved inspection copy, so fill in the required inputs yourself. For a project workflow, that version must still be in the library; changing or deleting the project file removes it from the library and new runs are refused until you choose **Run** in the Projects panel to load the current file again. The old run stays in history; **Run again** does not resume it.

## Assistant proposals in chat

When workflows are enabled and you have terminal permission on the server, use **Workflows** above the message box to open the library. To request a proposal, ask directly in chat. For example: “Propose a Cox workflow that reviews open pull requests every Monday. Show me the plan and code without saving or running it.” Include a target file if you have one in mind.

Cox parses proposals only from the latest assistant turn at the end of the conversation (a contiguous group of finished assistant messages; a streaming reply or a later user message hides older proposals). Proposal blocks in user messages are ignored. A malformed block is dropped, never run. Each proposal card can be dismissed or refused; that choice is remembered in this browser for this chat, and **Review & edit** or **Review & launch** is always an explicit next step.

Use exactly these fences in assistant replies (a surrounding message may contain ordinary prose and several blocks):

````markdown
```cox-workflow
const { workflow, step } = Cox;

export default workflow(
  "release-check",
  { version: 1, payload: Schema.Struct({ tag: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* step("check", { returns: Schema.String }, Effect.succeed(payload.tag));
  }),
);
```
````

````markdown
```cox-run
{"workflow":"release-check","input":{"tag":"v1.0.0"},"plan":"Check the release and report.","models":["optional/model-id"]}
```
````

The parser accepts these exact forms:

- `cox-workflow`: the fence tag is `cox-workflow` (case-insensitive), optionally followed by metadata in the info string, such as `cox-workflow file=release-check.ts projectId=<id> projectPath=<path>`. The body must be complete runnable TypeScript source, not a diff; an empty body is ignored. **Review & edit** opens the author dialog with that source for you to inspect, edit, and save (or **Revise** asks the chat for changes). The card derives its name, description, phases, and trigger from the source when it can; saving still requires the usual confirmation.
- `cox-run`: the fence tag is `cox-run` (case-insensitive), optionally followed by metadata. The body is a JSON object with:
  - `workflow`: required non-empty string naming a saved workflow;
  - `input`: required property containing any JSON value, including `null`;
  - `plan`: optional string summary;
  - `models`: optional array of strings (displayed as suggested models; the launcher uses the workflow's own configuration);
  - `phases`: optional array of strings (displayed with the plan);
  - `file`, `projectId`, `projectPath`: optional context strings.
    Invalid JSON, a missing `workflow` or `input`, or wrong field types cause the block to be ignored. In the card you can edit the plan and input JSON (invalid JSON is refused locally), then **Review & launch** looks up the workflow by name in the server's catalog, uses its newest registered version, and opens the launcher with your edited input and explicit start button. The plan is for your review; starting uses only the workflow's own options and the input. If no saved workflow has that name, the card reports it and starts nothing.
- Context can also come from the latest user message lines `Target file: <name>`, `Project id: <id>`, and `Project: <path>` (or the current chat's project); fence metadata takes effect when those lines are absent. Target file names must be valid workflow file names.
- In **Manual code**, **Apply an agent proposal** accepts a pasted assistant reply and takes the first `cox-workflow` block, or for convenience a `ts`/`typescript` block or plain text containing `workflow(`, replacing the editor contents for review. Nothing is saved until you choose **Save workflow** and confirm.

The chat also lists runs started from this chat or whose agent steps ran in it, with live progress, open questions you can answer inline, stop and resume controls, and the latest finished report with older reports under **History**. That list is limited to the newest 50 runs for the thread and requires terminal permission.

## Wake a chat when a run completes

When you start a workflow from a chat, the launcher offers an off-by-default **Wake this chat when the run finishes** switch. With it on, Cox remembers the originating thread and, after the run reaches **completed**, posts one short report message back into that thread: the workflow and title, its result (or a note that there was no result), and the run id. The message is queued like another turn so the chat can continue from it. A result body longer than 8,000 characters is cut in the message; open the run for the full result.

Wake delivery is checked about every 15 seconds while workflows are enabled. It is sent once per run even across retries, restarts, or duplicate checks. A paused run sends nothing until it resumes and completes; runs that end without completing (stopped, cancelled, skipped, or failed) never send a wake report. Watch the chat's run list or the Workflows page for those. A thread that was deleted or archived, or a run started without a thread, receives nothing. The switch is only shown when the launcher has an originating chat thread; opening the library from a chat also provides one, while starts from the Workflows page, CLI, or automatic triggers cannot wake a chat.

## Project workflows

A registered project can keep workflows in its own `.cox/workflows` folder. In **Workflow library → Projects**, pick the project to list its files. The server statically reads each file's main source, every literal relative helper it imports, a content fingerprint covering both, and any problem found while scanning. The panel shows whether the file is **In library** (an active snapshot matches the current file and project root) or **Not loaded**, with a count of `{loaded} of {total} in library`. Listing files, reading source and helpers, and scanning imports never execute code.

In **Workflow library → Projects**, **Project knowledge** opens the selected project's knowledge in a side sheet without a chat thread. From project knowledge, **Project workflows** opens the library on its **Projects** tab with that project selected. Knowledge opened from the library omits the shortcut back to workflows, and the library opened from knowledge omits its **Project knowledge** button, so the two panels do not nest.

Two notes appear in the project panel:

> Saving or choosing Run loads this file and its helpers as Node.js code on the Cox server with access to files, credentials and the network. Review the code first.
>
> Automatic triggers are separate. Enable them for this version in the workflow library.

- **Save adds to the library immediately:** In the author dialog the project destination panel is **Project workflow**, the button is **Save workflow**, and the hint reads "Saving to .cox/workflows adds this workflow to the library immediately. Automatic triggers stay separate." The confirmation is "Save {file} to {path}? Workflow files run with full Node privileges on the server. Only save source you trust." and the project warning reads "Saving loads this file and its helpers with full Node privileges on the server. Review the code before saving." Saving writes under `.cox/workflows`; Cox then copies the main file and its helpers into an immutable snapshot in `~/.cox/workflows` named `cox-project-…` (with a sibling `…snapshot` folder for helpers), records the project, file, project root, fingerprint, and managed filename in its mapping, and loads that snapshot through the definitions service. There is no separate trust or approval step. If the saved tree cannot be loaded or activated (for example a scanning problem, a load or duplicate-definition error, or an older snapshot still needed by unfinished runs), saving fails and reports "The project workflow was not added to the library."; fix the problem and save again. Saving never enables automatic triggers.
- **Choosing Run loads and launches:** **Run** is enabled for any valid file; a file with a scanning problem is marked "This file cannot run yet" and cannot be loaded. Choosing **Run** activates the exact fingerprint currently shown — even when the file already shows **In library**, so the request is idempotent — then refreshes the catalog and filters it to that exact project and file. A single matching workflow opens the normal launch form. When the file defines several workflows, the panel asks you to **Choose a workflow to run** with a button named `{name} v{version}` for each. No run starts until you submit the launch form, and the start still pins the selected version and fingerprint. If the main file or a helper changed since the panel listed it, Run is refused as stale; refresh, review the latest source and helpers, and choose Run again. If nothing in the refreshed catalog matches, the panel reports "No workflow was found in this project file."
- **Problems block loading:** project workflow files must be named with letters, digits, `_`, `-`, or `.` and end in `.ts`, `.mts`, `.js`, or `.mjs`; the main file must sit directly in `.cox/workflows`. Imports must be literal relative paths (`./` or `../`) that stay inside `.cox/workflows` and resolve to helpers there; bare imports such as `node:fs` are rejected in project files, as are symlinks and paths escaping the folder. Helpers may import other helpers in the folder. Limits: 512 KiB for the main file, 4 MiB and 128 files for the whole tree, and 16 levels of imports. A file with a problem cannot be loaded or run.
- **Immutable snapshots:** managed `cox-project-*` files cannot be edited or deleted in **Definitions** or through the old definition save/delete calls; the editor says "This file is a read-only snapshot. Edit the project workflow in the workflow library instead." Edit the project file instead: in the project panel, **Edit** / **New workflow** opens the author dialog for the file under `.cox/workflows`. Saving checks the current fingerprint so you cannot unknowingly overwrite a file that changed on disk; creating a new file sends an empty fingerprint. Saving then loads the new content immediately as described above.
- **Changing, deleting, or reverting:** Cox checks the mapping when an automatic trigger fires, when you start a run, and periodically about every 30 seconds. Changing the main file, changing any helper, moving the project's folder, or deleting the project removes that version from the library: the mapping is marked inactive, automatic triggers for the workflow are turned off, and Cox tries to remove the managed snapshot. New runs are refused from the stale version. If an unfinished run still needs that snapshot version, the snapshot stays until the run ends, and the periodic check removes it then; loading a newer version while the old snapshot is still needed is refused until those runs end. Reverting the project file to a previous version does not restore it automatically; refresh the panel and choose Run to load the current content.
- **Remove from library:** **Remove from library** asks "Remove {file} from the library? This turns off automatic triggers and keeps the file in your project." It marks the mapping inactive, turns off the workflow's automatic triggers, removes the snapshot when no unfinished run still needs it, and leaves the file in `.cox/workflows`. The panel then shows **Not loaded**; choose **Run** later to load it again. A changed or removed-from-library project workflow's manual starts also fail until its current version is loaded again.
- **Permissions and empty states:** managing project workflows requires terminal access on the server. Without it, the panel says "You don’t have permission to manage project workflows on this environment. Ask for terminal access on the server." With no registered project it says "Add a project to this environment to use files in its .cox/workflows folder."; with no workflow files it says "Add workflow files under .cox/workflows in this project, then choose Run here."
- **Single-file servers:** if `COX_WORKFLOWS` points at one file, project workflows cannot be loaded; choosing **Run** reports that this server reads its workflows from a single file. Global workflows in that file continue to work.
- **Managed files are snapshots, not live links:** editing the project file after it is in the library does not edit the running snapshot. Cox records the mapping before activation and refuses starts when the mapping is stale or missing, so a failed or interrupted activation cannot run an unreviewed version. If a managed `cox-project-*` snapshot is changed or becomes invalid on disk, Cox does not use it: activation invalidates it and removes the version from the library, or leaves the snapshot only for unfinished runs that still need it until they end; choose **Run** again to load the current project file.

## Kinds of question and tags

A workflow that asks more than one kind of question can name the kinds, so you can answer one kind at a time. List them in the workflow's options with the label to show, and give each `ask` its `kind`:

```ts
const { workflow, ask, tags, PullRequest } = Cox;

workflow(
  "triage",
  {
    version: 1,
    payload: PullRequest,
    asks: { feature: "Feature wanted?", intended: "Bug or intended?" },
  },
  Effect.fn(function* (pullRequest) {
    yield* tags(["backlog"]);
    yield* ask("wanted", {
      kind: "feature",
      title: `Build ${pullRequest.title}?`,
      choices: ["Yes", "No"],
    });
  }),
);
```

Under **Needs you**, a picker then shows each kind with how many questions of it are open, and **Other** for the rest; your pick is remembered on that device. A question whose kind is not in the workflow's own `asks` is asked like any other and shows under **Other**, as do questions asked without a kind. `cox workflow questions --kind feature` lists the questions asked with exactly that kind from the CLI.

`tags([...])` labels a run for `cox workflow list --tag backlog`, whether or not it waits on anyone.

## Choices, reasons and links

A choice can be plain text, or `{ value, description, requireReason }` to say what picking it does or to take it only with a reason. `links` puts what to look at before answering on the question:

```ts
yield *
  ask("wanted", {
    title: "Build this?",
    links: [{ label: "The request", url: pullRequest.url }],
    choices: [
      { value: "Yes", description: "Work starts on it" },
      { value: "No", description: "It is closed with a note", requireReason: true },
    ],
  });
```

The app asks for the reason before it sends a choice that requires one, and `cox workflow signal` refuses that choice without a `reason`. Links open in your browser and are part of `cox workflow questions --json`. The answer also records when it was given and who sent it (`answeredAt`, `answeredBy`): the device's name as **Connections** lists it, the tool that sent it, or for `cox workflow signal` run by an agent, that agent's thread. What a signal's own value says for these is ignored; a signal sent before its question opens answers it as whoever sent it, at the time it was received. The run shows both on the question's step, and says **You** only in the session that gave the answer; every other session, even another one on the same device, sees that device's name.

## What a run is about

A run can name the one thing it is about with `subject(...)`: a pull request a trigger or listing gave it, `{ threadId }`, or a web address. Calling it again replaces the subject, and `start(workflow, payload, { key, subject })` gives a new run one from the start. A project cannot be a subject, and a pull request built by hand needs its `projectId` and `host`.

```ts
const { workflow, subject, PullRequest } = Cox;

workflow("triage", { version: 1, payload: PullRequest }, (pullRequest) => subject(pullRequest));
```

The run lists, **Needs you** included, show the subject under the run and open it beside the run. A pull request's own view also lists runs that opened or touched it. `cox workflow list --subject <url>` finds runs by their subject's web address, a thread id, or a pull request they touched. A step uses `runs({ subject })` for the same lookup. The subject is only a label with a link: nothing watches it.

## Limit how much runs at once

Wrap part of a run in a named pool to cap how many runs are inside it at once, across the whole server:

```ts
const { within, agent } = Cox;

yield* within("builders", { limit: 4 }, agent("fix", { ... }));
```

When all places are taken, later runs queue in the order they asked and show as **Queued** with their place in line; they count as running, not as needing you. A place is given back when the wrapped part ends, or when its run ends, is cancelled, or pauses. The place is handed on at once, so a step of a paused or cancelled run that is still finishing can overlap with the next run in. A resumed run goes ahead of the queue and takes back every place it held, in every pool, all at once; until they are all free it holds none of them and shows as **Queued**.

`limit: 1` makes it a lock. When calls on the same pool name ask for different limits, a call goes in only while the pool holds fewer runs than its own limit and fewer than the smallest limit of those already inside, and nobody who asked after it goes in first. So a `limit: 1` call always runs alone, but it waits for whoever is inside to finish, two `limit: 2` calls included.

A run can hold several places in one pool by calling `within` side by side, as in `Effect.all`. Calling `within` for a pool from inside that same pool pauses the run with an error, because it could end up waiting for itself; so does `within` on the workflow's own name when it has a `concurrency`. A run that `invoke`s another while holding a place the other needs can still wait forever, so keep `invoke` out of a lock the invoked workflow takes. Step names starting with `@pool:` are kept for the steps that queue; a step or wait of your own named that way pauses its run with an error.

To cap whole runs, give the workflow `concurrency: 4` in its options: its runs share a pool named after the workflow, and each keeps its place until it ends, `onEnd` included.

A workflow can also run its own independent work concurrently inside one launch. The `upstream-port` project workflow runs up to 8 lanes, checks, or per-round corrections at once inside a single run while keeping its own whole-run `concurrency: 1`. That workflow-defined concurrency does not change server-wide run limits, pools, queues, or other workflows' limits.

## Triggers

- **Schedules:** `every` runs on an interval, starting one interval after the workflow loads; `daily` runs at a local time of day (a time missed by more than 10 minutes while the server is down is skipped).
- **Webhooks:** `cox workflow hooks` prints each hook's path; prepend your server's address. The path contains the hook's secret, so share it only with the sender. A sender's retry that repeats its delivery header (such as GitHub's `X-GitHub-Delivery`) starts no second run. Bodies over 1 MiB are refused, and each hook can start up to 60 new runs per minute. Further deliveries receive HTTP 429 with `Retry-After: 60`.
- **Pull requests:** workflows can start when a pull request opens and read, comment on, or update it using the project’s Git host credentials. Cox checks roughly once a minute and starts runs for pull requests opened after the workflow first loaded.
- **Automatic switch:** each workflow with triggers has a **Run automatically** switch in the Workflow library's **Automation** section. It can be changed only on the workflow's latest version, and turning it on or off asks for confirmation; a saved switch is pinned to that version's exact accepted content fingerprint. Global workflows default to on until you save a switch. Turning a global workflow off stays in effect across later edits; turning one on is an explicit grant that expires when the content changes, so after editing a global file you must turn its triggers on again. Project workflows default to automatic triggers off even when the version is in the library; turning triggers on grants only the exact loaded snapshot, and changing the file or removing it from the library turns them off and requires loading the version again and turning them back on. Manual starts still work when automatic triggers are off, as long as that version is in the library.
- **Diagnostics:** the library shows each declared trigger label, the next scheduled run when known, and the last trigger outcome with its time, a short reason, and an **Open run** button when a run was started. Blocked, disabled, stale, or failed automatic attempts are recorded with a sanitized reason (tokens, passwords, bearer values, URL user info, and similar secrets are redacted) and a bounded message; a repeatedly blocked polled trigger records its unchanged block once instead of on every check. Changing a project file or removing it from the library turns that workflow's triggers off. Automatic trigger runs do not keep an input inspection copy because webhook bodies and headers may carry secrets.

## Follow runs, agent threads, and failures

Open the Workflows page from the sidebar **Workflows** entry, from the command palette, or from **Workflows** above the message box in a chat. The sidebar entry and its badge show open questions first, then active runs, across connected servers with workflows enabled; new questions can also raise an in-app notification when notifications are enabled and the window is focused. Switch between **Needs you** (open questions and paused runs) and **All runs**; filter, sort newest or oldest, and show skipped runs when you want them. Open child runs from their parent, and answer questions, resume paused runs, or cancel active runs (requires permission to operate threads). The pull requests a run touched show as chips under its title and on the steps that touched them; a chip opens the item beside the run, in a tab next to any agent transcripts you opened.

**May be stalled** means the runs list has seen no progress for more than 15 minutes. For an active agent, Cox also checks the latest update from its thread when available. The hint clears when activity resumes. It does not stop the agent or change any time limit set by the workflow.

The Workflow library shows each workflow's description, phases, versions, triggers, edit path, and recent runs, with a **Failed** filter for runs that failed, were blocked, failed a step, or paused because a step failed. **Modify with agent** hands a global workflow file to the authoring dialog; project workflow snapshots link to the project panel instead.

Runs that report a business outcome—the `upstream-port` project workflow and any workflow whose result has a top-level `outcome`—show **Done**, **Partially completed**, **Blocked**, **Failed**, or **Cancelled** with a concrete reason in run lists and detail views instead of raw engine status or a stale previous success. This business outcome is separate from the engine's run status: an engine cancellation shows **Cancelled**, an engine stop shows **Failed**, and other workflows' own result statuses are not reinterpreted. If loading run details is interrupted, the detail view shows **Run details were interrupted.** with an explicit **Retry** and does not keep showing stale details; while a result is loading it shows **Loading result…**.

Opening the library from a chat passes the chat's current project to the **Projects** tab, which selects it and follows changes to the chat project. In the command palette, **Open workflows** opens the Workflows page scoped to the active chat or draft environment when workflows are enabled there; **Project knowledge** opens knowledge for the current saved chat or draft project when it is registered and you can read files, and is hidden otherwise.

### Run views, reports, and phases

A run's detail view has three tabs, available while the run is live and after it ends: **Progress**, **Result**, and **Script & logs**. A live run opens on **Progress** and moves to **Result** when it finishes with a result; **Progress** and **Script & logs** have a **Refresh** button while the run is live.

- **Progress** shows a step-progress bar and the phase activity view. Steps are grouped under the workflow's declared phases using the recorded per-run step-phase mapping; steps without a phase show under **Other steps**. Each phase card shows done/total, failures, queued work, attempts, elapsed time, the active step, and its member steps. A **Run usage** summary aggregates the agent steps' attributable tokens, cache hit rate, token breakdown, estimated cost, and model share, with **Partial**/**Estimated** flags and how many agents reported. Its model rows show tokens, configured estimate, and agent-reported cost, and expand to list the steps that used that model, using the configured estimate when available and labeling agent-reported amounts otherwise. **All tokens** and **Exclude cache reads** change only the token totals shown; excluding cache reads does not change cost. Estimated cost uses configured model rates and is not a bill; agent-reported costs are shown separately and never mixed with estimates. Only priced usage is included in estimates, and missing, incomplete, cancelled, failed, running, or unpriced steps are called out instead of filled in. Live agent rows show the model and operation when loaded, a **Thread** button to open the transcript, running agents in parallel, and that step's aggregated usage. Expanding an agent row loads its thread's current operation and files, and shows **Step usage** (only that workflow step, summed across its attempts and turns) separately from **Thread total** (all activity in the thread, including other workflow steps); each has its own **Partial** and **Estimated** flags, and **Run usage** estimates do not modify the thread's own total. Missing tokens or cost are shown as unknown rather than invented; prices from model price settings are marked estimated (≈), and incomplete usage is marked partial. The source and logs are not loaded for lists, only when a view needs them.
- **Result** renders the run's structured result instead of raw JSON: markdown report fields, name/value facts, status and recommendation badges, nested arrays and objects, and tables built from similar records (with filters, expandable rows, and a **Show all** control). Long text can be expanded, links open in a new tab, and **Copy JSON** copies the full result. The same renderer is used in compact form in step cards and chat reports, where tables show fewer rows until expanded. Markdown is rendered without raw HTML.
- **Script & logs** reads the run's inspection snapshot on demand, live or ended. It shows the origin (`manual`, `studio`, `invoke`, `webhook`, `schedule`, `pullRequest`), the accepted source fingerprint, the originating chat thread link when there is one, the accepted main-file source snapshot, the saved input (manual/studio/invoke runs only; absent for automatic triggers), and the latest log lines; **Refresh** reads newly written logs while the run is live. The source snapshot is the main file text as accepted; the fingerprint covers local helpers too, but helper sources are reviewed in the project panel rather than shown here. Older runs created before the snapshot existed say it was not kept. Reading scripts and logs requires terminal access; progress and results remain visible to people who can view the run.

For a completed run with a valid result, **Save as project note** is available on the **Result** tab in the run detail, and in a chat in the **Complete report** dialog once the full report loads. It is not offered on compact or truncated previews, or for stopped, failed, skipped, or resultless runs. The action opens an editable dialog with the full result. Review the title and content, choose a visible destination project, and confirm whether the dialog says the note will be saved in the repository. Saving confirms **Project note saved**.

### Search run history

**Search runs** in the Workflow library opens a deep search over the environment's retained run history. It searches only when you submit the query (the search button or Enter), then shows all matching runs it returns, up to 40, newest-first with status and age; picking one closes the library and opens that run. It searches run titles, workflow names, details and results; step names, details, agent replies and results; run log lines; question/wait request content; and text in agent threads that belong to workflow steps. Workflow inputs are never searched or returned. Escaped `%` and `_` are treated as literal characters.

Server search limits: the query is trimmed and capped at 200 characters; an empty query returns no runs; each of the six sources contributes at most its newest 200 matching rows before results are merged; the server returns at most the newest 40 distinct runs, and the UI shows all of them. Search covers only runs still retained (pruned skipped runs lose their snapshot, phases, and logs). Chat run lists use a separate bounded view: up to the newest 50 runs started from that thread or whose agent steps ran in it. Run lists and the **cox_workflow** `list` action are bounded to newest-first windows of 500; skipped runs and runs waiting on a person have their own 500-row bounds so they do not hide other history. A workflow's `runs()` helper allows `limit` from 1 to 500 and `before` for the next page.

Top-level skipped runs, such as webhook deliveries a workflow chose to ignore, do not keep the payload they started with. Each workflow keeps its latest 500 of them and deletes older ones about an hour after they end; change the number in **Settings → Scheduled tasks → Skipped runs kept** (0 keeps none), or set `"workflowSkippedRunsKept"` in `userdata/settings.json`. Runs that did anything else are never deleted. Once a skipped run is deleted, a start with its key or a webhook retry with its delivery header starts a new run; its studio snapshot, phases, and logs are removed with it.

### Agent threads

Each `agent` step runs in an ordinary thread, left out of thread lists (including `cox thread list`). Open it from the run to watch it live, read its transcript, or send follow-up messages; the thread links back to the run. Its usage appears on its activity row and in the run usage summary; expanding the row shows the step's own usage separately from the thread's total. Missing values are labeled unknown; costs estimated from configured model prices are marked estimated (≈) and are not a bill; agent-reported costs are shown separately, and incomplete reporting is marked partial.

### Failures, pause, and cancel

A plain code step runs once unless it asks for retries. When a step fails, the run pauses there instead of losing earlier work:

- **Code step failures** retry automatically after 5, 20, and 80 minutes by default, or immediately when you resume; only that step runs again.
- **Agent failures** — when an agent ran and gave up or timed out — pause and wait for you to resume rather than retrying automatically. An agent that could not be started at all, for example because its environment was offline, retries on its own like a failed step.

Cancelling a run stops its active agent turns and cancels child runs it invoked. For a new run using completed results, see [Pause, resume and recover](#pause-resume-and-recover).

## Included example: upstream-watch

The [`upstream-watch.ts`](../../skills/cox-workflows/upstream-watch.ts) example is a self-contained, deployable workflow for the Cox repository. It checks the seven Cox upstreams read-only with bounded fan-out, maps its deterministic steps to the **Check**, **Audit**, and **Report** phases, journals progress with `Cox.log`, and reports structured recommendations and adaptations. A manual run asks which upstream to follow next unless its input sets `askNext: false`; scheduled runs never ask.

Copy it into the global workflow folder, set the project path (or `COX_WORKFLOW_PROJECT` for the server), turn workflows on, and start a manual run:

```sh
mkdir -p ~/.cox/workflows
cp skills/cox-workflows/upstream-watch.ts ~/.cox/workflows/upstream-watch.ts
cox workflow start upstream-watch \
  --input '{"project":"/path/to/cox","askNext":true}' \
  --key manual-2026-12-24
```

The example includes a weekly `every("7 days")` trigger; remove it if you only want manual runs. It copies no live data and performs no network request at installation. The [`cox-workflows` skill](https://github.com/doublepi123/cox/blob/main/skills/cox-workflows/SKILL.md) documents the rest of the example's inputs and offline tests.

## Limits

- Runs live on the server that started them and only advance while it is running; use an always-on machine for schedules or webhooks you cannot miss.
- Keep older workflow versions defined until their unfinished runs end or are cancelled.
- Signals sent to a `channel` before a run waits on it are kept for 7 days by default.
- Each run keeps the latest 500 log lines; older lines are dropped. Skipped runs keep the 500 newest per workflow as described above, and pruning one removes its studio snapshot, phases, and logs; an ended run's engine journal is cleared about an hour after it ends. Search covers only retained history.
- Inspection source snapshots show the accepted main file, not the contents of every helper; the fingerprint covers local helpers. Source snapshots are omitted for runs created before that record existed; input copies are omitted for automatic trigger runs.
- **Wake** reports are delivered only after a run reaches **completed**, once per run, with a result body cut at 8,000 characters. Runs that end without completing (stopped, skipped, cancelled, or failed) and deleted or archived threads send no wake message.
- Project workflow scanning limits are 512 KiB for the main file, 4 MiB and 128 files for the whole tree, and 16 levels of imports. Project scanning, listing, and source previews never execute code; saving a project workflow or choosing **Run** loads a snapshot and runs its top-level Node.js code with the server's full privileges.
- Search limits: 200-character query, newest 200 rows per source before merge, newest 40 returned by the server and shown in the UI; thread run lists cap at 50. Workflow inputs are never searched or returned, and log lines are capped at 500 per run. See [Search run history](#search-run-history).
