import * as Schema from "effect/Schema";

import { PullRequestRef } from "./pullRequest.ts";
import { TurnTokenUsage } from "./providerRuntime.ts";
import { TaskTeamInput, TeamWorkflowStart } from "./projectKnowledge.ts";
import { ThreadId } from "./baseSchemas.ts";

export const WorkflowRunStatus = Schema.Literals([
  "running",
  "waiting",
  "paused",
  "completed",
  "stopped",
  /** Ended by the workflow as not its to do. Lists leave these out unless asked. */
  "skipped",
  "cancelled",
]);
export type WorkflowRunStatus = typeof WorkflowRunStatus.Type;

/**
 * The one thing a run is about, as the workflow declared it: a pull request, a thread
 * or a web address. Its `kind`, `key` and `address` read as a `WorkflowRunReference`'s.
 */
export const WorkflowRunSubject = Schema.Struct({
  kind: Schema.String,
  key: Schema.String,
  address: Schema.Json,
  /** Empty until something that touched it knew its title. */
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
});
export type WorkflowRunSubject = typeof WorkflowRunSubject.Type;

const WorkflowThread = Schema.Struct({
  threadId: Schema.String,
  environmentId: Schema.NullOr(Schema.String),
});

/**
 * Where a run is, in a line: how many of its steps finished and failed, and the step it is on
 * now. Lists draw progress from it without reading each run's steps.
 */
export const WorkflowRunProgress = Schema.Struct({
  done: Schema.Number,
  failed: Schema.Number,
  /** The step started last, with what kind it is and where it stands. */
  step: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.String,
      status: Schema.String,
      startedAt: Schema.String,
      thread: Schema.optional(WorkflowThread),
    }),
  ),
});
export type WorkflowRunProgress = typeof WorkflowRunProgress.Type;

export const WorkflowRun = Schema.Struct({
  archived: Schema.optionalKey(Schema.Boolean),
  runId: Schema.String,
  workflow: Schema.String,
  version: Schema.Number,
  title: Schema.String,
  status: WorkflowRunStatus,
  /** Why it is paused, what it waits on, or how it ended. */
  detail: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.Json),
  /** How many times in a row it has been paused by a failing step. */
  pauses: Schema.Number,
  /** Its version is no longer registered, so it cannot go on until that version is back. */
  retired: Schema.Boolean,
  /** When a paused run is resumed without anyone asking; null when it waits for a person. */
  resumesAt: Schema.NullOr(Schema.String),
  pauseRequested: Schema.optionalKey(Schema.Boolean),
  pauseKind: Schema.optionalKey(Schema.Literals(["manual", "breakpoint"])),
  pausePhase: Schema.optionalKey(Schema.String),
  breakpoints: Schema.optionalKey(Schema.Array(Schema.String)),
  recoveredFrom: Schema.optionalKey(Schema.String),
  recoverable: Schema.optionalKey(Schema.Boolean),
  /** The run that invoked this one and waits for it; null for a run started by itself. */
  parentRunId: Schema.NullOr(Schema.String),
  /** The step of that run this one was invoked as. */
  parentStep: Schema.NullOr(Schema.String),
  /** What the workflow tagged the run with, for filtering. Absent for a run with no tags. */
  tags: Schema.optional(Schema.Array(Schema.String)),
  /** What the run is about. Absent for a run that declared nothing. */
  subject: Schema.optional(WorkflowRunSubject),
  /** In lists only: where the run is. Absent for a run with no steps yet. */
  progress: Schema.optional(WorkflowRunProgress),
  startedAt: Schema.String,
  updatedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});
export type WorkflowRun = typeof WorkflowRun.Type;

export const WorkflowStep = Schema.Struct({
  messageId: Schema.optionalKey(Schema.String),
  name: Schema.String,
  // A sleep's `detail` is when it wakes, as an ISO time. A `queue` step waits for a place in a pool.
  kind: Schema.Literals(["step", "wait", "agent", "ask", "sleep", "queue"]),
  status: Schema.Literals(["running", "completed", "failed"]),
  attempts: Schema.Number,
  detail: Schema.NullOr(Schema.String),
  /** The thread an agent step ran in. */
  threadId: Schema.NullOr(Schema.String),
  /** The linked environment that thread is in; null when it is this one. */
  environmentId: Schema.NullOr(Schema.String),
  /** What it produced: a step's value, an agent's data or reply, the answer to a question. */
  result: Schema.NullOr(Schema.Json),
  /** What an agent said in closing, when its result is data and not that reply. */
  said: Schema.NullOr(Schema.String),
  /** For a `queue` step still waiting, how many asked for a place in its pool before it. */
  ahead: Schema.optional(Schema.Number),
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});
export type WorkflowStep = typeof WorkflowStep.Type;

/** A question a run asked. Answer it with a signal to its run and name. */
export const WorkflowQuestion = Schema.Struct({
  runId: Schema.String,
  name: Schema.String,
  /** What `ask` was given: a title, the choices, and data to lay out. */
  request: Schema.Json,
  /** The kind of question its workflow declared for it. Absent for a question asked without one. */
  kind: Schema.optional(Schema.String),
  askedAt: Schema.String,
  /** The run's latest agent thread, for talking it through before answering. */
  thread: Schema.NullOr(WorkflowThread),
});
export type WorkflowQuestion = typeof WorkflowQuestion.Type;

/** Where a workflow takes requests. `path` holds the hook's secret. */
export const WorkflowHook = Schema.Struct({
  workflow: Schema.String,
  name: Schema.String,
  path: Schema.String,
});
export type WorkflowHook = typeof WorkflowHook.Type;

/** What a client shows of workflows: recent runs, newest first, and the questions still open. */
/** A workflow this server has registered, at its newest version, and what starts it. */
export const WorkflowSummary = Schema.Struct({
  name: Schema.String,
  version: Schema.Number,
  /** In words: "every 1h", "daily at 09:00", "webhook issues". Empty when only started by hand. */
  triggers: Schema.Array(Schema.String),
  /** The kinds of question it declares, in that order, each with its label. Absent when none. */
  asks: Schema.optional(Schema.Array(Schema.Struct({ kind: Schema.String, label: Schema.String }))),
});
export type WorkflowSummary = typeof WorkflowSummary.Type;

/** Something wrong with the definitions: in `file` when it is one file's, at `line` when it names one. */
export const WorkflowDefinitionProblem = Schema.Struct({
  message: Schema.String,
  file: Schema.optional(Schema.String),
  line: Schema.optional(Schema.Number),
});
export type WorkflowDefinitionProblem = typeof WorkflowDefinitionProblem.Type;

/** Which loading of the definitions file is running, and what is wrong with the file now. */
export const WorkflowDefinitionState = Schema.Struct({
  /** Goes up whenever the file is loaded or found wrong, so a client knows to read it again. */
  revision: Schema.Number,
  /** Why the file on disk is not what runs. The last version that loaded keeps running. */
  problem: Schema.NullOr(Schema.String),
});

export const WorkflowDefinitionFile = Schema.Struct({
  name: Schema.String,
  /** The file as it is on disk, which is not what runs while it has problems. */
  source: Schema.String,
  /** The workflows its last good version defines, each as `name@version`. */
  workflows: Schema.Array(Schema.String),
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type WorkflowDefinitionFile = typeof WorkflowDefinitionFile.Type;

/** The files that define this server's workflows. */
export const WorkflowDefinitionFiles = Schema.Struct({
  /** The folder the files are in. */
  directory: Schema.String,
  /** The server was pointed at one file: no file can be added beside it or taken away. */
  single: Schema.Boolean,
  files: Schema.Array(WorkflowDefinitionFile),
  /** What is wrong between files, such as one workflow defined in two of them. */
  problems: Schema.Array(WorkflowDefinitionProblem),
  ...WorkflowDefinitionState.fields,
});
export type WorkflowDefinitionFiles = typeof WorkflowDefinitionFiles.Type;

export const WorkflowDefinitionGetInput = Schema.Struct({});
/** A file by its name in the folder. Saving a name that is not there yet makes the file. */
export const WorkflowDefinitionSaveInput = Schema.Struct({
  name: Schema.String,
  source: Schema.String,
});
export const WorkflowDefinitionDeleteInput = Schema.Struct({ name: Schema.String });
export const WorkflowDefinitionChangeResult = Schema.Struct({
  /** The file was written or deleted. */
  changed: Schema.Boolean,
  /** Empty when the change is what runs now. With `changed`, why it does not run yet. */
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type WorkflowDefinitionChangeResult = typeof WorkflowDefinitionChangeResult.Type;

/**
 * What waits on a person that the list leaves out: it holds only the newest runs paused or with a
 * question open. `WorkflowCounts` counts them all.
 */
export const WorkflowRunsUnlisted = Schema.Struct({
  runs: Schema.Number,
  questions: Schema.Number,
});
export type WorkflowRunsUnlisted = typeof WorkflowRunsUnlisted.Type;

export const WorkflowRunsSnapshot = Schema.Struct({
  workflows: Schema.Array(WorkflowSummary),
  /** In a list, a large `result` is cut to its first line; the run alone has all of it. */
  runs: Schema.Array(WorkflowRun),
  questions: Schema.Array(WorkflowQuestion),
  definition: Schema.optional(WorkflowDefinitionState),
  /** Absent when the list leaves nothing out. */
  unlisted: Schema.optional(WorkflowRunsUnlisted),
});

/** How much is going on, for a badge that must not cost a list of runs to keep current. */
export const WorkflowCounts = Schema.Struct({
  /** Open questions and paused runs: what waits on a person. */
  needsYou: Schema.Number,
  /** Runs that have not ended. */
  active: Schema.Number,
  /** Runs there have ever been, so a client knows whether workflows are in use at all. */
  total: Schema.Number,
});
export type WorkflowCounts = typeof WorkflowCounts.Type;
export type WorkflowRunsSnapshot = typeof WorkflowRunsSnapshot.Type;

/** What changed in the runs list since the last frame a watcher was sent. */
export const WorkflowRunsChange = Schema.TaggedStruct("changed", {
  /** Runs new to the list or different from what was last sent. */
  runs: Schema.Array(WorkflowRun),
  /** Runs that left the list. */
  removed: Schema.Array(Schema.String),
  /** Questions newly asked or different from what was last sent. */
  questions: Schema.Array(WorkflowQuestion),
  /** Questions no longer open, by run and question name. */
  closed: Schema.Array(Schema.Struct({ runId: Schema.String, name: Schema.String })),
  /** What the list leaves out now. Absent when it leaves nothing out. */
  unlisted: Schema.optional(WorkflowRunsUnlisted),
});

/**
 * A frame of `workflows.subscribe`: the whole list, or with `changes` asked for, what changed
 * since the last frame. A server older than `changes` ignores it and sends whole lists.
 */
export const WorkflowRunsUpdate = Schema.Union([WorkflowRunsSnapshot, WorkflowRunsChange]);
export type WorkflowRunsUpdate = typeof WorkflowRunsUpdate.Type;

/** The list once `update` is applied, in the order the server lists runs: newest first. */
export function applyWorkflowRunsUpdate(
  snapshot: WorkflowRunsSnapshot | undefined,
  update: WorkflowRunsUpdate,
): WorkflowRunsSnapshot {
  if (!("_tag" in update)) return update;
  const { unlisted: _, ...base } = snapshot ?? { workflows: [], runs: [], questions: [] };
  // Stable sorts, so entries of the same moment keep the order they were sent in.
  const runs = merged(base.runs, update.runs, update.removed, (run) => run.runId).sort(
    (left, right) =>
      left.startedAt === right.startedAt ? 0 : left.startedAt < right.startedAt ? 1 : -1,
  );
  const questions = merged(
    base.questions,
    update.questions,
    update.closed.map(workflowQuestionKey),
    workflowQuestionKey,
  ).sort(
    (left, right) =>
      // As the server orders them, so a question added later sits where a whole list puts it.
      byText(left.askedAt, right.askedAt) ||
      byText(left.runId, right.runId) ||
      byText(left.name, right.name),
  );
  return {
    ...base,
    runs,
    questions,
    ...(update.unlisted === undefined ? {} : { unlisted: update.unlisted }),
  };
}

const byText = (left: string, right: string) => (left === right ? 0 : left < right ? -1 : 1);

/** What names an open question: one run asks one question of a name at a time. */
export const workflowQuestionKey = (question: { readonly runId: string; readonly name: string }) =>
  JSON.stringify([question.runId, question.name]);

/** `held` with `changed` put in place of their earlier versions and `gone` left out. */
function merged<A>(
  held: ReadonlyArray<A>,
  changed: ReadonlyArray<A>,
  gone: ReadonlyArray<string>,
  key: (entry: A) => string,
): Array<A> {
  const fresh = new Map(changed.map((entry) => [key(entry), entry]));
  const left = new Set(gone);
  const kept = held.flatMap((entry) => {
    const id = key(entry);
    if (left.has(id)) return [];
    const next = fresh.get(id);
    fresh.delete(id);
    return [next ?? entry];
  });
  return [...fresh.values(), ...kept];
}

export const WorkflowRunsSubscribeInput = Schema.Struct({
  /** Send what changed after the first list instead of the whole list every time. */
  changes: Schema.optionalKey(Schema.Boolean),
});

export const WorkflowRunGetInput = Schema.Struct({ runId: Schema.String });

export const WorkflowRunsAboutInput = Schema.Struct({
  subject: Schema.String,
  pullRequest: Schema.optionalKey(PullRequestRef),
});
export type WorkflowRunsAboutInput = typeof WorkflowRunsAboutInput.Type;
export const WorkflowRunsAbout = Schema.Struct({
  runs: Schema.Array(WorkflowRun),
  questions: Schema.Array(WorkflowQuestion),
});
export type WorkflowRunsAbout = typeof WorkflowRunsAbout.Type;

/**
 * Something a run touched: a pull request, or a kind added later. `kind` is open, so a
 * client shows a kind it does not know by its title and `url`. `key` is the thing's identity in
 * its kind; `address` is whatever that kind needs to open it.
 */
export const WorkflowRunReference = Schema.Struct({
  ...WorkflowRunSubject.fields,
  /** A word for where it stands, such as `open`, `merged` or `closed`. */
  state: Schema.NullOr(Schema.String),
  /** The steps that touched it, in the order they first did. */
  steps: Schema.Array(Schema.String),
  origin: Schema.Literals(["trigger", "step"]),
});
export type WorkflowRunReference = typeof WorkflowRunReference.Type;

/** The kinds of reference runs record today; `address` is a `PullRequestRef`. */
export const WorkflowReferenceKind = {
  pullRequest: "pullRequest",
  thread: "thread",
  url: "url",
} as const;
export const WorkflowPullRequestAddress = PullRequestRef;

/** One run with its steps, in the order they started, and what it touched. */
export const WorkflowRunDetail = Schema.Struct({
  run: WorkflowRun,
  steps: Schema.Array(WorkflowStep),
  references: Schema.Array(WorkflowRunReference),
  /** The questions it has open, for a run the list leaves out. Absent from an older server. */
  questions: Schema.optional(Schema.Array(WorkflowQuestion)),
  /** Summaries of the runs it directly invoked, including runs the list leaves out. */
  children: Schema.optional(Schema.Array(WorkflowRun)),
});
export type WorkflowRunDetail = typeof WorkflowRunDetail.Type;

/** A person's answer to a `WorkflowQuestion`: one of its choices and, if they gave one, why. */
export const WorkflowAnswerInput = Schema.Struct({
  runId: Schema.String,
  name: Schema.String,
  choice: Schema.String,
  reason: Schema.optional(Schema.String),
});

export const WorkflowRunResumeInput = Schema.Struct({ runId: Schema.String });

export const WorkflowRunCancelInput = Schema.Struct({
  runId: Schema.String,
  reason: Schema.optional(Schema.String),
});

export const WorkflowStudioEntry = Schema.Struct({
  name: Schema.String,
  version: Schema.Number,
  file: Schema.String,
  fingerprint: Schema.String,
  schema: Schema.Json,
  description: Schema.String,
  phases: Schema.Array(Schema.String),
  breakpointPhases: Schema.optionalKey(Schema.Array(Schema.String)),
  triggers: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
  projectId: Schema.optionalKey(Schema.String),
  nextAt: Schema.optionalKey(Schema.String),
  lastFire: Schema.optionalKey(
    Schema.Struct({
      at: Schema.String,
      outcome: Schema.String,
      reason: Schema.String,
      runId: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type WorkflowStudioEntry = typeof WorkflowStudioEntry.Type;

export const WorkflowProjectFile = Schema.Struct({
  file: Schema.String,
  source: Schema.String,
  fingerprint: Schema.String,
  trusted: Schema.Boolean,
  problem: Schema.optionalKey(Schema.String),
  dependencies: Schema.optionalKey(
    Schema.Array(Schema.Struct({ file: Schema.String, source: Schema.String })),
  ),
});
export type WorkflowProjectFile = typeof WorkflowProjectFile.Type;

export const WorkflowAgentUsage = Schema.Struct({
  step: Schema.String,
  model: Schema.String,
  turns: Schema.Array(TurnTokenUsage),
});
export type WorkflowAgentUsage = typeof WorkflowAgentUsage.Type;

export const WorkflowInspection = Schema.Struct({
  input: Schema.optionalKey(Schema.Json),
  source: Schema.optionalKey(Schema.String),
  fingerprint: Schema.optionalKey(Schema.String),
  origin: Schema.String,
  threadId: Schema.optionalKey(Schema.String),
  phases: Schema.optionalKey(Schema.Array(Schema.String)),
  stepPhases: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  logs: Schema.Array(Schema.Struct({ at: Schema.String, message: Schema.String })),
  agentUsage: Schema.optionalKey(Schema.Array(WorkflowAgentUsage)),
});
export type WorkflowInspection = typeof WorkflowInspection.Type;

export const WorkflowStudioResult = Schema.Struct({
  runId: Schema.optionalKey(Schema.String),
  entries: Schema.optionalKey(Schema.Array(WorkflowStudioEntry)),
  files: Schema.optionalKey(Schema.Array(WorkflowProjectFile)),
  runs: Schema.optionalKey(Schema.Array(WorkflowRun)),
  inspection: Schema.optionalKey(WorkflowInspection),
});
export type WorkflowStudioResult = typeof WorkflowStudioResult.Type;

export const WorkflowStudioInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("spaceTeam"),
    key: Schema.String.check(Schema.isUUID()),
    displayText: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(16_000), Schema.isPattern(/\S/)),
    ),
    team: TaskTeamInput,
    revision: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("chatTeam"),
    key: Schema.String.check(Schema.isUUID()),
    threadId: ThreadId,
    team: TaskTeamInput,
    revision: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("taskTeam"),
    workflowStart: Schema.optionalKey(TeamWorkflowStart),
    intent: Schema.optionalKey(Schema.Literal("review")),
    threadId: Schema.optionalKey(ThreadId),
    key: Schema.String.check(Schema.isUUID()),
    team: TaskTeamInput,
    revision: Schema.String,
  }),
  Schema.Struct({ action: Schema.Literal("catalog") }),
  Schema.Struct({ action: Schema.Literal("inspect"), runId: Schema.String }),
  Schema.Struct({ action: Schema.Literal("search"), query: Schema.String }),
  Schema.Struct({ action: Schema.Literal("thread"), threadId: Schema.String }),
  Schema.Struct({ action: Schema.Literal("pause"), runId: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("archive"),
    runId: Schema.String,
    updatedAt: Schema.String,
    archived: Schema.Boolean,
  }),
  Schema.Struct({ action: Schema.Literal("recover"), runId: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("start"),
    workflow: Schema.String,
    version: Schema.Number,
    key: Schema.String,
    input: Schema.Json,
    breakpoints: Schema.optionalKey(Schema.Array(Schema.String)),
    fingerprint: Schema.String,
    threadId: Schema.optionalKey(Schema.String),
    wake: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ action: Schema.Literal("project"), projectId: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("saveProject"),
    projectId: Schema.String,
    file: Schema.String,
    source: Schema.String,
    fingerprint: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("trust"),
    projectId: Schema.String,
    file: Schema.String,
    fingerprint: Schema.String,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("triggers"),
    workflow: Schema.String,
    version: Schema.Number,
    fingerprint: Schema.String,
    enabled: Schema.Boolean,
  }),
]);
export type WorkflowStudioInput = typeof WorkflowStudioInput.Type;

export class WorkflowRequestError extends Schema.TaggedError<WorkflowRequestError>()(
  "WorkflowRequestError",
  { message: Schema.String },
) {}
