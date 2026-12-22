# Workflows

Workflows are durable TypeScript scripts that chain agents, code steps, schedules, webhooks, pull request events, and questions. Cox saves successful step results, so a run can resume after a server restart.

Use a scheduled task for a single prompt on a timer or webhook. Use a workflow for work with several stages, such as triage, a fix, your approval, and a release.

## Enable workflows

Turn on **Settings → Scheduled tasks → Workflows** on the server that will run them. On a headless server, set `"workflowsEnabled": true` in `~/.cox/userdata/settings.json` or the equivalent path in your Cox home. Disabling workflows pauses existing runs until you enable them again.

## Create a workflow

Workflow files live in `~/.cox/workflows/` (or wherever `COX_WORKFLOWS` points — a folder or a single file). The server watches the folder and reloads changes without a restart.

- **Ask an agent (recommended):** copy the [`cox-workflows` skill](https://github.com/doublepi123/cox/blob/main/skills/cox-workflows/SKILL.md) into your agent's skills folder (such as `~/.claude/skills/` or `~/.agents/skills/`) and describe what you want.
- **Edit directly:** edit files in `~/.cox/workflows/`, or use **Definitions** on the Workflows page (saving and deleting in the app require terminal access). Before anything has run, open the page with **Open workflows** in the command palette.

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

Dot-files and subfolders are ignored. Keep shared helpers in a subfolder and restart the server after editing an imported file.

## CLI commands

```sh
cox workflow start <name> --input '<json>' --key <key>
cox workflow list [--status paused] [--tag <tag>] [--subject <url or id>]
cox workflow show <run>
cox workflow resume <run>
cox workflow cancel <run> [--reason '<why>']
cox workflow questions [--kind <kind>]
cox workflow signal '{"choice":"yes"}' --run <run> --wait <name>
cox workflow signal '<json>' --workflow <name> --channel <channel>
cox workflow withdraw --run <run> --wait <name> [--reason '<why>']
cox workflow hooks
cox workflow store list
cox workflow store set <key> '<json>'
```

Every start needs a `--key`: starting twice with the same key returns the same run — even after a version bump — so retries do not duplicate work. Use `signal` with `--run` and `--wait` to answer a question or wake a run, or with `--workflow` and `--channel` to wake whichever run waits on that channel. A signal for a question that is no longer open is kept for a later wait rather than refused, so check `cox workflow questions` first. Use `withdraw` when a question no longer needs an answer: its `ask` returns `None`, as on a timeout, and the run goes on; the step records who withdrew it and why. A workflow does the same from a step with `withdraw({ run, name, reason })`. Use `store` to read or change state kept between runs.

For the `cox_workflow` MCP tool, full access in default interaction mode is required to start, signal, resume or cancel runs, change stored state, or read webhook paths. Lower modes can still read runs, questions and stored state.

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

## Triggers

- **Schedules:** `every` runs on an interval, starting one interval after the workflow loads; `daily` runs at a local time of day (a time missed by more than 10 minutes while the server is down is skipped).
- **Webhooks:** `cox workflow hooks` prints each hook's path; prepend your server's address. The path contains the hook's secret, so share it only with the sender. A sender's retry that repeats its delivery header (such as GitHub's `X-GitHub-Delivery`) starts no second run. Bodies over 1 MiB are refused, and each hook can start up to 60 new runs per minute. Further deliveries receive HTTP 429 with `Retry-After: 60`.
- **Pull requests:** workflows can start when a pull request opens and read, comment on, or update it using the project’s Git host credentials. Cox checks roughly once a minute and starts runs for pull requests opened after the workflow first loaded.

## Follow runs, agent threads, and failures

Open the Workflows page with **Open workflows** in the command palette of the web or desktop app; the entry shows once a connected server has workflows on. Filter by **Needs you**, **Running**, or **All** (skipped runs stay hidden unless toggled on), open child runs from their parent, and answer questions, resume paused runs, or cancel active runs (requires permission to operate threads). The pull requests a run touched show as chips under its title and on the steps that touched them; a chip opens the item beside the run, in a tab next to any agent transcripts you opened.

Top-level skipped runs, such as webhook deliveries a workflow chose to ignore, do not keep the payload they started with. Each workflow keeps its latest 500 of them and deletes older ones about an hour after they end; change the number in **Settings → Scheduled tasks → Skipped runs kept** (0 keeps none), or set `"workflowSkippedRunsKept"` in `userdata/settings.json`. Runs that did anything else are never deleted. Once a skipped run is deleted, a start with its key or a webhook retry with its delivery header starts a new run.

### Agent threads

Each `agent` step runs in an ordinary thread, left out of thread lists (including `cox thread list`). Open it from the run to watch it live, read its transcript, or send follow-up messages; the thread links back to the run.

### Failures, pause, and cancel

A plain code step runs once unless it asks for retries. When a step fails, the run pauses there instead of losing earlier work:

- **Code step failures** retry automatically after 5, 20, and 80 minutes by default, or immediately when you resume; only that step runs again.
- **Agent failures** — when an agent ran and gave up or timed out — pause and wait for you to resume rather than retrying automatically. An agent that could not be started at all, for example because its environment was offline, retries on its own like a failed step.

Cancelling a run stops its active agent turns and cancels child runs it invoked. A cancelled run cannot be resumed.

## Limits

- Runs live on the server that started them and only advance while it is running; use an always-on machine for schedules or webhooks you cannot miss.
- Keep older workflow versions defined until their unfinished runs end or are cancelled.
- Signals sent to a `channel` before a run waits on it are kept for 7 days by default.
