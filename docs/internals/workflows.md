# Workflows

A workflow run is a journaled function: a step's result is stored once it succeeds, a restart
replays the run to where it was, and a run sleeps on a wait until something outside signals it. A
step's body can run more than once, after a failure it retries or a crash mid-step, so what it does
outside the run must be safe to repeat. The code is in
[`apps/server/src/workflows`](../../apps/server/src/workflows). This page holds what is not
obvious from it.

## Why it is shaped this way

**The engine is Effect's, in the server's database.** `effect/workflow` on one runner journals
runs in tables it creates itself. Runs, steps, waits and kept signals are rows of ours beside them,
not orchestration events: the event store knows projects and threads, a run is neither, and its
journal is the engine's to read. Clients follow runs the way they follow scheduled tasks, by a
list that is sent again when something changes. OMP/OMO native workflow graphs belong to provider
thread projections and do not use this engine or these tables.

**Off until turned on, then until something is defined.** Workflows are a Labs setting,
`workflowsEnabled`, and the runtime's lifetime follows it: while it is off no file is loaded, no
engine runs, and every request is refused with how to turn it on; turning it off closes the
runtime the way a restart does, so runs wait in the database for it to come back. Once on, the
server registers what the files in the home's `workflows` folder define. While they define
nothing and no runs are kept, the `Workflows` service is the disabled one and the engine's modules
are never imported ([`WorkflowRuntime.ts`](../../apps/server/src/workflows/WorkflowRuntime.ts)).
Keep it that way: anything a light module imports from `effect/workflow` or `effect/cluster` is
paid for by every server and CLI start.

**A step failure pauses the run.** The alternative, ending the run, loses everything done so far to
a dependency that is back in a minute. Resuming runs the failed step again and nothing before it.
Effect's engine suspends the body when a step fails, so no handler in the body ever sees the
error: the primitives type their error as `never`, and `step.try` and `agent.try` return a failure
as data instead. A step runs once unless it asks for retries, since a lost reply to a post or a
merge would otherwise do it again. A run paused by an agent that gave up waits for a person rather
than `resumeAfter`: resuming starts the agent's whole job again. `stop` is the workflow's own
decision to end, and is not a failure.

**An agent step is a thread.** It completes when the agent submits a result the server checked
against the step's schema, not when a turn ends, and a person can open the thread and talk to it.
See [typed results](../orchestration-v2/orchestrator-mcp-server.md#cox_submit_output).

**Agent steps use local threads.** A step can start in a project registered on the Cox server or continue an existing local thread.

**An agent step's thread says which run it belongs to.** The thread is created with the run, the
workflow and the step it is, and its lineage marks it as a workflow step, so the default lists
of threads leave it out the way they leave out subagents (a list that asks for subagents gets
them too): a run can have dozens, and they are read
through the run. Only the server may set this, as with a link's origin; over a link the launch
tool carries it and it is kept only for a link session.

**An invoked run is a run of its own.** `invoke` starts it from a step with this run as its
parent and then waits like any `wait`; the engine signals that wait when the child ends, however
it ends, so a child that finished before the parent got to its wait is not missed. A key names
one run with one parent, so invoking under a key something else started is refused instead of
waiting for a signal that would never come.

**The store is for inside a step.** Its values change between replays, so the body must not read
it; `step` and `onEnd` hand their code the store, a way to signal, and a way to start, find and
cancel runs, and nothing else may use them. A step's signals are numbered from the step's name
and where each goes, so a retried step that sends the same signal again sends no new one, and
one that sends somewhere new is not taken for what an earlier try sent.

**A run keeps what it touched.** A reference is a `kind`, a `key` naming the thing within its
kind, and an `address` that only that kind's client reads, so a new kind is a new caller of
[`noteReference`](../../apps/server/src/workflows/runReferences.ts) and nothing more. It is called
from inside a step: by the forge helpers, by an agent step's thread for the pull
requests linked to it while the step ran, and by the engine's look at a pull request a wait is
on. A pull request trigger notes its item with no step. There is one row per run, kind
and key, so a retry or replay that touches the same thing adds nothing. It is only for a person
to read: a failure to keep it is logged and never fails a step. Only a run's detail carries
references, not the list that is sent again on every change.

**A thread owes its result across turns.** An agent that waits for something ends its turn and is
woken later, in a turn nobody asked a result of. A submission from such a turn goes to the newest
turn that was asked and has not answered, so the result lands on the turn the step started, and a
wait with `untilOutput` holds past that turn's end for it. The `quiet` option of an agent step is
that wait with a limit: quiet is counted from the thread's last turn, and when it passes the
step asks for the result as it would have at once without the option.

**A failed agent is an answer only when the workflow asks for that.** `agent.try` journals the same
turns as `agent` and differs at the end: it marks the step failed and returns, where `agent`
fails the step and pauses the run. A start that failed is journaled as a turn without ids, so a
replay does not try the start again.

**`onEnd` gets the payload and the run's id, not the body's values.** A cancelled run's body is
gone, so its cleanup runs outside the engine and has only what the run was started with. Inside
the engine `onEnd` is an ordinary last step.

**Definitions reload by replacing the engine.** The engine is built from a fixed set of
definitions, so a changed folder closes it and builds a new one on the same database, which is
what a restart does; runs come through it as they come through a restart. The service the rest
of the server holds forwards to whichever engine is current, and callers during the swap wait
for the new one. With nothing defined but runs kept, an engine with nothing registered and no
cluster runner serves their history.

**Each file keeps its last good version.** A file that stops loading does not take its workflows
down, and does not hold back the other files. A change that fails a check across files, a
workflow defined twice or a version dropped under unfinished runs, is held back the same way:
the changed file keeps its last good version (a new one stays out, and of two new files the
first by name wins), and the rest of the change is taken. A held change is tried again on every
reload, since the runs that held it may have ended.

**The API is globals, so files load one at a time.** `Cox.workflow` registers with the load in
progress, and the globals are the process's. A file is loaded under a new address each time,
because Node keeps a module by its address; modules a file imports keep theirs, so they are not
reloaded, and a workflow one of them defines registers only the first time. That is why shared
code belongs in a subfolder and definitions in the files themselves. Saving from a client
verifies a copy beside the real file first, so its imports resolve the same way.

## Studio, admission, and project snapshots

**Definitions carry the accepted identity.** The runtime loads a definitions file from its source and collects the local files its import hook resolved (including missing relative imports). [`WorkflowSources.ts`](../../apps/server/src/workflows/WorkflowSources.ts) snapshots `[source, sorted [path relative to the file's directory, source or null]]` and hashes that snapshot with SHA-256 for `fingerprint`; root paths are excluded so moving a folder does not change identity. Decorated definitions gain `file`, `source`, `fingerprint`, and (for managed project snapshots) `projectId`. `projectId` is looked up in `workflow_project_files` by the managed filename during loading, never read from the definition itself. `description`, `phases`, and `stepPhases` come from the workflow options: `phases` holds non-empty unique names; when `phases` is omitted it is derived from `Object.values(stepPhases)` in unique order; every mapped phase must be listed when `phases` is given; `description` defaults to `""`. A payload schema that cannot be rendered as JSON Schema makes the catalog action fail with `WorkflowInputError`.

**The studio is one terminal-permission RPC.** `WS_METHODS.workflowsStudio` (`workflows.studio`) invokes `WorkflowStudio.workflowStudio` and returns the single `WorkflowStudioResult` object (`runId`, `entries`, `files`, `runs`, or `inspection` as applicable). The action union is `catalog`, `inspect`, `search`, `thread`, `start`, `project`, `saveProject`, `trust`, and `triggers`. Every action first reads the catalog, so a server with workflows off refuses every studio action with its off message instead of making a project or history request look alive. All studio actions require terminal operate permission; `start` also requires orchestration operate (the client permission guard declares both, and the server enforces the RPC scopes). `start` verifies the requested `(workflow, version, fingerprint)` is a current catalog entry, checks that an origin thread exists and is not deleted via `ProjectionStoreV2.findThread`, and forwards `{ idempotencyKey: key, version, studio: { fingerprint, threadId?, wake? } }` to `Workflows.start`. The non-studio CLI/MCP start does not pin a version (it starts the newest registered version), and its origin is `manual`. The `triggers` action verifies the catalog entry and fingerprint before writing the switch, and returns the catalog with that entry's `enabled` updated.

**Every new run is admitted; an existing key is not re-admitted.** `WorkflowEngine.startRun` selects the requested version or the newest version, checks `workflow_runs` by `(workflow, idempotency_key)` first, and returns that run unchanged even when it is ended or another version created it (a pruned key returns an error asking for a new key). For a new row, `WorkflowAdmission.admitStart` runs inside the SQL service:

- A studio start whose `studio.fingerprint` differs from the definition fingerprint is refused as `stale`.
- The definition file is looked up in `workflow_project_files` (if the file is non-empty). A database read error is `unavailable`; a row whose `managed` is not the definition file or whose `fingerprint` is empty is `stale`; a managed `cox-project-*` file without a row is `unapproved`. A mapping must also pass `projectSnapshotValid(project_id, file, fingerprint)`; any failure is `unapproved`. A valid mapping supplies `projectId`.
- Automatic origins (`webhook`, `schedule`, `pullRequest`) read `workflow_trigger_controls`. A global workflow defaults on unless a control matches its exact fingerprint with `enabled = 0`; a project workflow requires a control matching its exact definition fingerprint with `enabled = 1` and a valid active mapping. A control read error is `unavailable`. Manual, studio, and `invoke` starts skip the switch but not the project mapping check.
- Admission never fails open: errors checking the project or switch refuse the start. Only after admission does the engine encode the payload against the definition schema, write the run row, persist the studio snapshot (`origin`, sanitized input unless automatic, source, fingerprint, thread, wake, phases), set subject, and hand the run to the engine.

**Project workflows are managed snapshots, not live imports.** Project files live directly in `<project>/.cox/workflows` with `.ts`, `.mts`, `.js`, or `.mjs` extensions. [`ProjectWorkflowSnapshot.ts`](../../apps/server/src/workflows/ProjectWorkflowSnapshot.ts) statically scans every literal `import`/`export from`/`require`/dynamic import; project workflows may import only relative helpers that stay inside `.cox/workflows`, resolve to a regular file, and do not form symlinks, cycles to the main file, or escapes. Bare imports (including `node:fs`), traversal, symlinks, non-literal imports, and self-imports are problems that block loading. Limits are 512 KiB for the main file, 4 MiB and 128 files for the whole tree, and 16 levels of import depth. The project fingerprint is SHA-256 of `{ file, source, dependencies: sorted [path, source] }` and covers every helper.

**Loading is a mapping written before activation.** `WorkflowProjects.projectAction` serializes mutations with a semaphore and works as follows. The existing wire names stay: `trusted` means an active snapshot is in the library, `trust` enabled activates the exact displayed fingerprint, and `trust` disabled removes it from the library.

- `project` lists files from the live project tree, marking `trusted` only when a mapping matches the current content fingerprint and project root. It returns source, fingerprint, problem, and helper sources without executing anything.
- `saveProject` validates the project, file name, size, and current on-disk fingerprint (empty for a new file, required to overwrite, required to match when content differs), writes through `writeProjectWorkflowSource`, and immediately activates the exact saved tree (prepare snapshot, mapping upsert before `WorkflowDefinitions.save(managed, mainSource)`, cleanup on failure). It does not enable triggers. If activation fails, including because an existing active snapshot for a different fingerprint is still needed by unfinished runs, it rejects with `WorkflowRequestError`; failure cleanup marks the mapping inactive and removes any prepared snapshot, so the workflow is not in the library and the client reports "The project workflow was not added to the library."
- `trust` enabled is the explicit Run/load activation and is idempotent: it verifies the live tree matches the supplied displayed fingerprint and rejects stale content; when a mapping already matches the fingerprint and root and its managed snapshot matches the live tree, it returns the listing without saving again. If an installed managed snapshot's source or helper tree differs from the live tree, activation invalidates the mapping and fails; when unfinished runs still need that snapshot, activation fails until those runs end. Otherwise it rejects if an existing active snapshot is different and still needed by unfinished runs, chooses a unique managed name (`cox-project-` plus sanitized tokens and content/identity hashes; collision suffix if needed), writes the helper tree into the sibling `<managed-stem>.snapshot` directory with rewritten relative imports, then upserts `workflow_project_files` **before** calling `WorkflowDefinitions.save(managed, mainSource)`. A crash or failed save leaves a stale row that refuses starts; failure cleanup marks the mapping inactive and removes the managed file and snapshot directory. Activation does not enable triggers and refuses single-file `COX_WORKFLOWS` servers.
- `trust` disabled is **Remove from library**: it revokes the mapping (sets `fingerprint = ''`), disables trigger controls for the workflow names declared in the managed snapshot/live source/global file, and tries to remove the managed snapshot through `WorkflowDefinitions.remove`. If an unfinished run still requires that version, removal is refused and the snapshot remains active only for those runs; the mapping is already revoked, so new starts are refused. `syncProjectWorkflows` retries cleanup every 30 seconds. The project file stays on disk and shows as `trusted = false` until activated again.
- `projectSnapshotValid` is the start/fire check. It refuses empty fingerprints, missing or non-matching mappings, and any problem or change in the live tree. On detecting a change it revokes the mapping conditionally on the recorded fingerprint, clears the workflow's triggers, and best-effort removes the snapshot. A reverted project file stays `trusted = false` until a person chooses Run or saves and activates its current fingerprint again.

`syncProjectWorkflows` runs every 30 seconds while workflows are enabled, under the same mutation lock. It revokes mappings whose project is missing, deleted, or moved to another root, or whose live tree cannot be inspected or no longer matches the recorded fingerprint, and re-saves a snapshot if the managed file is missing or its source drifted from the recorded tree. It skips single-file `COX_WORKFLOWS` servers (`saveProject` and `trust` enabled refuse project activation there) and leaves revoked rows in place as stale blockers. The old `workflows.saveDefinition` and `workflows.deleteDefinition` RPCs reject names starting with `cox-project-` through `managedWorkflowFileProblem`; the Definitions editor shows those files as read-only snapshots with the notice "This file is a read-only snapshot. Edit the project workflow in the workflow library instead."

**Studio tables are migration 160.** `workflow_project_files(project_id, file, root, fingerprint, managed UNIQUE, PRIMARY KEY(project_id, file))` stores project mappings; `workflow_studio_runs(run_id PRIMARY KEY, origin, input_json, source, fingerprint, thread_id, wake, delivered, phases_json)` stores one run snapshot; `workflow_trigger_controls(workflow PRIMARY KEY, fingerprint, enabled, next_at, last_at, outcome, reason, run_id)` stores switches and diagnostics; `workflow_step_phases(run_id, step, phase, PRIMARY KEY(run_id, step))` stores the first phase recorded for each named step; `workflow_run_logs(run_id, seq PRIMARY KEY AUTOINCREMENT, at, message)` stores log lines. An `AFTER DELETE ON workflow_runs` trigger (`workflow_runs_studio_cleanup`) removes the run's studio row, step phases, and logs when a skipped run is pruned, so pruning must not drop that trigger; search and inspection read only retained runs.

## Trigger controls and diagnostics

**A switch belongs to exact content.** `WorkflowAdmission.triggerEnabled` leaves a global workflow with no switch row, or only a diagnostics row carrying no fingerprint, on by default. Saving a switch stores `enabled` pinned to the definition's fingerprint: a disabled switch (`enabled = 0`) stays disabled across later edits, since any fingerprint mismatch returns false, and an explicitly enabled grant (`enabled = 1`) admits automatic triggers only while the fingerprint matches, so editing the content makes the grant expire until it is turned on again. Project workflows default off even when active in the library; turning one on stores `enabled = 1` pinned to the loaded snapshot's definition fingerprint and admission also requires a valid active mapping, so project triggers are a separate grant from loading and are cleared on removal or content change. `WorkflowStudio.setTriggerControl` applies only to the latest version, preserves `next_at` only when the same fingerprint stays enabled, and preserves last-fire diagnostics only for the same fingerprint; a new fingerprint rewrites the row without carrying old next/last times. `admitStart` checks automatic origins against the definition fingerprint as described above. Manual and studio starts are not blocked by a switch; they are still blocked by a missing or stale project mapping. Project removal or invalidation zeroes `enabled` and clears `next_at` for every workflow name found in the managed snapshot, live source, or global managed file, so a later retry needs an explicit switch again.

**Diagnostics are bounded and redacted.** Engine trigger attempts call `WorkflowAdmission.recordTriggerFire` (`started`, `failed`, `blocked`, optional `runId`, `nextAt`) or `recordTriggerBlockedOnce` for polled pull-request checks, which updates a repeated blocked outcome/reason once instead of churning on every sweep. Schedules also write their next due time with `setTriggerNext`, preserving the switch and last fire. Reasons pass through `safeReason`: whitespace collapsed, bearer tokens, key/value secrets, and URL credentials redacted, then `detailCut`. `catalogEntry` joins the definition with the control to expose `enabled`, `nextAt`, and `lastFire` (`at`, `outcome`, `reason`, optional `runId`). Automatic trigger runs are admitted with origins `webhook`, `schedule`, or `pullRequest` and persist no input in `workflow_studio_runs.input_json` because webhook payloads carry headers and bodies; their source, fingerprint, and declared phases are still kept.

## Phases, logs, inspection, search, and wake

**Phases are recorded before a step opens.** `RunContext` carries `stepPhases` and an idempotent `recordStepPhase`. `journaled`, `sleep`'s open activity, and `wait`'s open activity call it before writing the step row; `workflow_step_phases` inserts with `ON CONFLICT(run_id, step) DO NOTHING` and the per-pass `recordedPhases` set avoids repeated writes. Replays and retries therefore keep the first recorded phase. The UI derives phase cards and other-step groups from `inspection.phases` and `inspection.stepPhases` joined with the run's steps; unrecorded or older runs show no phase metadata rather than inventing it.

**`Cox.log` is a journaled side table.** `log(name, message)` validates non-empty name and string message; `Logs` is provided for the body (`log/body/<name>#n`) and scoped per step (`log/step/<step>/<name>#n`). Each call is journaled as a step activity, so replay returns the stored line without inserting again and a retried step keeps only its first try's line. `onEnd` runs without the engine and writes the line directly. `workflow_run_logs` is trimmed transactionally to the newest 500 lines per run; messages pass `detailCut`, and a log write failure is logged and never fails the run. `readInspection` returns the run's latest logs (query limit 2,000, in practice bounded by the 500-line retention), declared phases, recorded step phases, origin, thread id, source, fingerprint, and the sanitized input copy. The main file source is kept in `definition.source`; helper contents are part of the fingerprint but not returned by inspection (the project panel returns live helper sources for review).

**Search is a bounded union, never a scan of inputs.** `searchStudioRuns(query)` trims and caps the query at 200 characters, returns no runs for an empty query, and uses `LIKE ... ESCAPE '!'` with `%`, `_`, and `!` escaped. It unions six sources, each selecting at most its newest 200 matching rows first: run title/workflow/detail/result, step name/detail/said/result, run log messages, wait `request_json`, and messages of threads that appear in `workflow_steps` (projection messages with `streaming = 0`, matching `search_text` or the JSON payload `text`). The union is ordered newest-first and capped at 40 distinct runs; runs are then loaded in one batched query using result previews. Inputs are never searched or returned. `threadStudioRuns(threadId)` unions runs whose studio record names the thread (`origin` from a chat launch) with runs that have an agent step in the thread, newest 50. Pruning a run removes the rows all of these read.

**Inspection is read on demand.** `WorkflowInsights` shows all three tabs—Progress, Result, and Script & logs—while a run is live and after it ends, opening on Progress live and on Result once an ended run has a result. Progress and Result render from the live run and steps; opening Script & logs (or Progress when permitted, to attach phases) calls `inspect` with a request sequence guard and retry, re-reading when the run revision changes or from Refresh. Without terminal permission, Script & logs shows its refusal and makes no call. `WorkflowReport` normalizes structured JSON on the client: markdown/plain text fields, category badges, nested facts, and tables from similar records, with safe React text, Markdown parsed without raw HTML, expandable long values, and compact row limits. `WorkflowActivity` groups steps using the inspection metadata, computes phase timing and attempts, derives each agent step's aggregated usage from `inspection.agentUsage` for its row and a Run usage summary (models, reported-agent count, partial and estimated flags), and loads a thread's projection only when its agent row is expanded; the expanded row shows the step's own usage separately from that thread's total. Missing token or cost usage is shown as unknown, never invented; prices from model settings are marked estimated (≈) and incomplete reporting partial. `WorkflowSearch` submits only on explicit submit/Enter, shows all returned matches (up to 40), and leaves empty input local.

**Wake reports are idempotent thread messages.** A studio start from a chat carries `threadId` and off-by-default `wake` into `workflow_studio_runs`. While workflows are enabled, `WorkflowStudioStore.deliverStudioReports` runs every 15 seconds, reading up to 25 rows with `wake = 1`, `delivered = 0`, a thread id, and a run that is `completed` with an `ended_at`. It sends a queued system message using `commandId` and `messageId` `workflow-studio-report:<runId>` through `ThreadManagementService.sendToThread`, so a crash between sending and marking delivered cannot create a second turn. The report names the workflow and title, includes the result (pretty JSON or string, cut at 8,000 characters) or a no-result note, and the run id. Successful sends, missing runs, and deleted, archived, or missing threads are marked delivered; permanent thread-not-found/archived failures also mark delivered; transient failures log and retry on the next sweep. Runs in any other status never enter the query, and the loop has no effect for runs without an originating thread.

**Runtime background work avoids import cycles.** `WorkflowRuntime.layer` starts project sync (every 30 seconds) and report delivery (every 15 seconds) as scoped background loops gated by whether the workflows runtime is enabled (`enabled` from the gate's scope). Each iteration lazily imports `WorkflowProjects.ts` or `WorkflowStudioStore.ts`, avoiding a static cycle with the runtime and keeping the modules off the startup path, and provides the merged SQL, project/thread, and gated definition services. Failures log a warning and the loop continues; disabling workflows stops the loops from doing work.

## Chat, launcher, and authoring boundaries

**Assistant fences are parsed client-side and are inert.** [`workflowProposal.ts`](../../apps/web/src/components/workflows/workflowProposal.ts) parses only the latest contiguous assistant messages at the end of the timeline, ignores streaming messages, lowercases fence info tags, and recognizes `cox-workflow` or `cox-workflow ...` and `cox-run` or `cox-run ...` in triple-backtick fences only (CRLF tolerated). `cox-workflow` bodies are trimmed complete source; metadata `file=`, `projectId=`, `projectPath=` in the info string, or the latest user lines `Target file:`, `Project id:`, `Project:`, provide context; invalid file names are ignored. `cox-run` bodies must parse as a JSON object with a non-empty `workflow` string and an own `input` property whose value is JSON (including `null`); optional `plan` must be a string, `models`/`phases` string arrays, and `file` a valid workflow file name; malformed blocks are dropped. Proposal ids hash message, kind, block index, and content; dismiss/refuse/accept decisions persist in local storage under `cox.workflow.proposals.v1:<environment>:<thread|draft>`. Rendering makes no server request: Review & edit opens `WorkflowAuthor` with the proposed source and target project; Review & launch calls `catalog`, picks the highest version for the proposal's workflow name, and opens `WorkflowLauncher` with `threadId` and the edited input for an explicit start. The card's editable plan is display only and is not sent as workflow input. User messages' fences are ignored. The Manual code paste path uses `extractWorkflowProposal`, which prefers `cox-workflow`, then falls back to a `ts`/`typescript` block or unfenced text containing `workflow(`; that fallback does not apply to chat proposal cards.

**The launcher owns idempotency and reusable input prefill.** `WorkflowLauncher` uses `WorkflowFields`' schema form when the payload schema is representable as an object of fields up to depth 8 (object, scalar, enum, scalar array); otherwise it falls back to JSON. `workflowDraftPayload` reports local form/JSON and schema issues before sending. On submit it builds a signature from workflow name, version, entry fingerprint, thread id, wake choice, and input; a retry with the same signature reuses the key, while any change creates a new key. Rerun (`run` prop) loads the catalog by workflow name and `inspect` for the previous input, filters that input to the current schema and fills current defaults (`prefillWorkflowInput`), warns when version or inspection fingerprint differs, and starts a new run on the newest catalog entry; automatic runs lack an inspection input and start with defaults. Sending includes `version` and the entry `fingerprint`; server admission rejects a stale fingerprint. The dialog's form and catalog entry come from the server snapshot it loaded with; a file that changes after that is refused as stale by server admission rather than fetched again mid-edit.

**Authoring never saves without confirmation.** `WorkflowAuthor` provides Agent (creates and opens a real chat thread in the chosen project with the selected agent and model and a drafting prompt; writes no workflow file), Templates (fills source and target filename), and Manual code. The project destination panel is **Project workflow**, the button is **Save workflow**, and the hint reads "Saving to .cox/workflows adds this workflow to the library immediately. Automatic triggers stay separate." Saving a global file calls `saveWorkflowDefinition` after confirmation, checking workflows enabled and terminal access, and shows returned line-numbered problems while keeping the last good file running. Saving a project file uses the same confirmation ("Save {file} to {path}? Workflow files run with full Node privileges on the server. Only save source you trust.") and the warning "Saving loads this file and its helpers with full Node privileges on the server. Review the code before saving.", then calls `saveProject` with the current reviewed fingerprint (empty for a new file, required to match to overwrite). `saveProject` writes and immediately activates the exact saved tree; when activation fails the client reports "The project workflow was not added to the library." and the file stays not loaded until fixed and saved again. Managed project snapshots are not editable in the author or Definitions editor.

**The Projects panel loads before launching.** `WorkflowProjectPanel` browsing stays static: `project` lists source, helpers, fingerprints, and problems without executing code, and **Run** is disabled while a file has a problem ("This file cannot run yet"). Choosing Run sends `trust` with `enabled: true` and the displayed `(projectId, file, fingerprint)` even when the file already shows `trusted` (idempotent activation), then requests a fresh `catalog` and filters it to entries with the exact `projectId` and `file`. One match opens `WorkflowLauncher`; several entries open a chooser labeled "Choose a workflow to run" with "{name} v{version}" buttons; no start is sent until the launcher form is submitted. A stale activation failure shows the server's stale message and requires a refresh; an empty filtered catalog reports "No workflow was found in this project file." Status labels are "In library"/"Not loaded" with the count "{loaded} of {total} in library"; **Remove from library** confirms and sends `trust` with `enabled: false`. `onChanged` refreshes the catalog after activation, removal, or save.

## Traps

**A workflow body is replayed.** After a restart or a wait, the body runs again from the top and
each journaled action returns what it stored. Anything that touches the world goes through
a durable activity: `journaled` for `step` and `agent`, and a pair of open and close activities
around a `DurableDeferred` for `wait`, so a fix to one is not a fix to the other. Code between steps must give the same
answer on every pass: no clock, no randomness, no reads.

**Names are the journal's keys.** A step's result and its row in the step list are both kept by
name, so two steps with one name would share a result. `claim` rejects that, across kinds. A change
to the order of steps, or to the shape a step returns, is a new `version` of the workflow; keep the
old one registered until its runs have ended. A run whose version is gone shows as `retired`.

**The engine reads integers as BigInt, and nothing else may.** It stores 64-bit ids, which
`node:sqlite` only reads when asked for BigInts, so the engine's fibers and every call into it run
with `SqlClient.SafeIntegers` on. That setting is inherited by whatever those fibers call.
`journaled` turns it off again around a step's own code, and the sweep turns it off around the
turn stops and the `onEnd` it runs for a cancelled run; without that, a step that reads a project
gets rows it cannot decode.

**The pause is recorded in two places, a moment apart.** A failing step marks its run paused from
inside the engine, just before the engine records the failure. `resume` waits for the engine's
record, or it would resume a run the engine does not yet consider stopped and do nothing. The sweep
puts back a run that still says it goes on while the engine holds it as failed, held for a person if
it was, and leaves alone one a resume is under way for.

**A paused run is not woken.** The engine replays a run for any wake, and the replay runs the failed
step again as a resume would, though nobody resumed it. A signal, timeout or child's end for a
paused run's other wait is only claimed; the resume sends the wakes its run has claimed.

**A step in flight cannot be interrupted.** The engine runs a step's body to its end. `cancel`
therefore ends the run's row first, so nothing the step still does is recorded as the outcome, and
stops the step's own turn, which is what makes a long agent step return. Only that turn: someone
else's turn on the same thread is left alone. The cancelled run's `onEnd` waits for the steps still
running in this process, or a cleanup would take away what a step is still making. A version stays
required while a cancelled run's cleanup still has tries left, since only that version can run it;
one that has used them up stays failed on the run for a person to see.

**A key is one run whatever the version.** The engine's own run id hashes `name@version` with the
key, so after a version bump the same key would be a new run: a trigger that sees its newest pull request
again, or a webhook retry, would start the work twice. The key is unique per workflow, so the row
that takes it is the run; a start that finds a row the engine never got executes it.

**An ended run's journal is deleted.** The engine keeps every request and reply of a run, which
grew one large deployment's database by gigabytes in two weeks, so the sweep clears a run's engine
messages (its sleeps included) an hour after it ends with no step still going. Our rows stay, and
they are all that shows a run. Nothing may hand an ended run to the engine again: with no journal
it would run the body from the start, so a start for an ended run's key returns that run as it is.

**One signal wakes one wait.** A wait is taken by the first signal for it; a second signal on the
same channel is for the next run that waits on that channel, and is kept until one does or its `ttl` runs
out (seven days by default), after which it is gone. A signal's id is remembered for seven days
once delivered, or until its `ttl` if that is later, so a sender's retry within that time is not a
second signal.

**A wait checks a signal twice.** The engine checks a value against the wait's JSON Schema before
it wakes the wait, but only the run has the wait's codec, and a codec can refuse what its JSON
Schema allows (a number read from text). A value the codec refuses was not for the wait: the wait
opens again under a fresh wake and says why, rather than failing on every replay. Kept mail on a
channel that a wait cannot read is left for another wait there; mail addressed to that wait is
dropped.

**`signalAll` keeps nothing.** It wakes the waits open on a channel now and is not kept for one that
opens later: a kept broadcast would wake whichever single run waited next, days on. A run that
holds for a condition therefore reads the condition in a step and waits with a timeout, so one
that began to wait just after the broadcast looks again.

**Sanitized snapshots are not a sandbox or a vault.** `sanitizeStudioInput` removes secret-like keys and redacts strings only for the inspection copy in `workflow_studio_runs`; the engine still receives and journals the original payload, and workflow code can log, return, or search any of it. `safeReason` similarly protects trigger diagnostics, not the run itself. Do not claim inputs are secret-safe: the user-facing rule is not to put secrets in workflow inputs, logs, or results. Automatic trigger snapshots intentionally store no input because webhook payloads carry headers and bodies.

**The two project fingerprints are not interchangeable.** A managed snapshot's definition fingerprint hashes the rewritten snapshot source (and its rewritten helper paths); the active mapping's fingerprint hashes the live project file and helpers. Admission checks `mapping.managed === definition.file` and calls `projectSnapshotValid` against the live project tree; it must not compare the managed definition fingerprint to the live project fingerprint. A stale or revoked mapping must keep refusing starts even if the managed file is still loaded because an unfinished run needs its version; sync removes the snapshot only after the version is no longer required.

**Old definition RPCs cannot touch managed snapshots.** `cox-project-*` names are reserved for active project snapshots. `workflows.saveDefinition`/`deleteDefinition` return a problem for them, `WorkflowDefinitionEditor` hides them, and project activation consumes the managed filename from its own mapping. Do not add another save/delete path that bypasses that guard, or a project edit could overwrite a loaded snapshot or an old snapshot could be removed under a running project workflow.

**Loading a file executes it.** Global save checks, global reloads, project saves, Run activations, and project snapshot sync import the file as Node.js code with the server process's full privileges. Project scanning, listing, and source previews are static, but neither is a sandbox; the only security boundary is a person reviewing the exact source and helpers shown (and loading only that fingerprint). Never describe workflow files as sandboxed, and never load project code directly to "validate" it before review.
