export type WorkflowTriggerChoice = "manual" | "schedule" | "pullRequests" | "webhook";

export type WorkflowTemplateId = "pr-triage" | "schedule-report" | "manual-review";

export interface WorkflowTriggerChoiceDefinition {
  readonly value: WorkflowTriggerChoice;
  readonly label: string;
  readonly description: string;
  readonly guidance: string;
}

export const WORKFLOW_TRIGGER_CHOICES: ReadonlyArray<WorkflowTriggerChoiceDefinition> = [
  {
    value: "manual",
    label: "Manual start only",
    description: "Start the workflow yourself from the library or command line.",
    guidance: "Declare no triggers. The workflow starts only when a person or tool starts it.",
  },
  {
    value: "schedule",
    label: "On a schedule",
    description: "Run at a time of day or on an interval.",
    guidance:
      'Use payload: Cox.Tick and a schedule trigger, such as triggers: [Cox.daily("09:00")] or triggers: [Cox.every("1 hour")].',
  },
  {
    value: "pullRequests",
    label: "When a pull request opens",
    description: "Start a run for each new pull request in the project.",
    guidance:
      'Use payload: Cox.PullRequest and triggers: [Cox.pullRequests.opened({ project: "<project path>" })].',
  },
  {
    value: "webhook",
    label: "On a webhook",
    description: "Start when a sender calls the workflow's hook URL.",
    guidance: 'Use payload: Cox.WebhookRequest and triggers: [Cox.webhook("<hook name>")].',
  },
];

export const WORKFLOW_TRIGGER_CHOICE_LABELS = Object.fromEntries(
  WORKFLOW_TRIGGER_CHOICES.map((choice) => [choice.value, choice.label]),
) as Readonly<Record<WorkflowTriggerChoice, string>>;

export interface WorkflowTemplateContext {
  readonly project?: string | null | undefined;
}

export interface WorkflowTemplate {
  readonly id: WorkflowTemplateId;
  readonly title: string;
  readonly description: string;
  readonly workflowName: string;
  readonly fileName: string;
  readonly trigger: WorkflowTriggerChoice;
  readonly source: (context?: WorkflowTemplateContext) => string;
}

export const WORKFLOW_TEMPLATE_PROJECT_REQUIRED =
  "Choose a registered project before using a workflow template.";

const projectLiteral = (project: string | null | undefined): string => {
  const trimmed = project?.trim() ?? "";
  if (trimmed === "") throw new Error(WORKFLOW_TEMPLATE_PROJECT_REQUIRED);
  return JSON.stringify(trimmed);
};

const prTriageSource = ({ project }: WorkflowTemplateContext = {}): string => {
  const projectPath = projectLiteral(project);
  return `const { workflow, agent, PullRequest, log, subject, tags, title } = Cox;

workflow(
  "pr-triage",
  {
    version: 1,
    description: "Review each new pull request and report its risk before a person looks at it.",
    payload: PullRequest,
    triggers: [Cox.pullRequests.opened({ project: ${projectPath} })],
    returns: Schema.String,
    phases: ["Triage"],
    stepPhases: { triage: "Triage" },
  },
  Effect.fn(function* (pullRequest) {
    yield* title(\`Triage #\${pullRequest.number} \${pullRequest.title}\`);
    yield* subject(pullRequest);
    yield* tags(["pr-triage"]);
    yield* log("start", \`Reviewing \${pullRequest.repository}#\${pullRequest.number}\`);

    const review = yield* agent("triage", {
      project: ${projectPath},
      brief: \`Review pull request #\${pullRequest.number} in \${pullRequest.repository}: \${pullRequest.title}
\${pullRequest.url}
Summarize what changed, call out the riskiest files or behavior, and do not modify any files.\`,
      returns: Schema.Struct({
        summary: Schema.String,
        risk: Schema.Literals(["low", "medium", "high"]),
        focus: Schema.Array(Schema.String),
      }),
      timeout: "30 minutes",
    });

    return \`\${review.value.risk}: \${review.value.summary}\`;
  }),
);
`;
};

const scheduleReportSource = ({ project }: WorkflowTemplateContext = {}): string => {
  const projectPath = projectLiteral(project);
  return `const { workflow, agent, daily, Tick, log, title } = Cox;

workflow(
  "scheduled-report",
  {
    version: 1,
    description: "Summarize the week's merged changes in a concise report.",
    payload: Tick,
    triggers: [daily("09:00", { weekdays: [1, 2, 3, 4, 5] })],
    returns: Schema.String,
    phases: ["Gather", "Report"],
    stepPhases: { gather: "Gather", report: "Report" },
  },
  Effect.fn(function* (tick) {
    yield* title(\`Workflow report \${tick.scheduledAt.slice(0, 10)}\`);
    yield* log("start", \`Preparing the scheduled report for \${tick.scheduledAt}\`);

    const gathered = yield* agent("gather", {
      project: ${projectPath},
      brief:
        "Review the changes merged into the default branch over the last seven days. " +
        "Collect the highlights, the risks, and the follow-ups that still need an owner. Do not change files.",
      returns: Schema.Struct({
        highlights: Schema.Array(Schema.String),
        risks: Schema.Array(Schema.String),
        followUps: Schema.Array(Schema.String),
      }),
      timeout: "20 minutes",
    });

    const report = yield* agent("report", {
      thread: gathered.thread,
      brief:
        "Write a short status report from the gathered highlights, risks, and follow-ups. " +
        "Use plain paragraphs and clear headings.",
      returns: Schema.String,
      timeout: "10 minutes",
    });

    return report.value;
  }),
);
`;
};

const manualReviewSource = ({ project }: WorkflowTemplateContext = {}): string => {
  const projectPath = projectLiteral(project);
  return `const { workflow, agent, ask, stop, log, title } = Cox;

workflow(
  "manual-review",
  {
    version: 1,
    description: "Draft a response for a requested change and pause for a person to approve it.",
    payload: Schema.Struct({ change: Schema.String }),
    returns: Schema.String,
    asks: { review: "Ready to publish?" },
    phases: ["Draft", "Review"],
    stepPhases: { draft: "Draft", review: "Review" },
  },
  Effect.fn(function* (payload) {
    yield* title(\`Review \${payload.change.slice(0, 80)}\`);
    yield* log("start", "Drafting a response for review");

    const draft = yield* agent("draft", {
      project: ${projectPath},
      brief: \`Draft a short, factual summary for this request: \${payload.change}\`,
      returns: Schema.String,
      timeout: "15 minutes",
    });

    const answer = yield* ask("review", {
      kind: "review",
      title: \`Publish this draft?\n\n\${draft.value}\`,
      choices: [
        { value: "Publish", description: "Use this draft as the result." },
        { value: "Revise", description: "Stop the run and apply it again with notes.", requireReason: true },
      ],
      timeout: "7 days",
    });

    if (Option.isNone(answer) || answer.value.choice !== "Publish") {
      return yield* stop("not approved");
    }

    return draft.value;
  }),
);
`;
};

export const WORKFLOW_TEMPLATES: ReadonlyArray<WorkflowTemplate> = [
  {
    id: "pr-triage",
    title: "PR triage",
    description: "Review every new pull request and report its risk with a focused list of files.",
    workflowName: "pr-triage",
    fileName: "pr-triage.ts",
    trigger: "pullRequests",
    source: prTriageSource,
  },
  {
    id: "schedule-report",
    title: "Scheduled report",
    description: "Gather the week's changes on a schedule and write a concise status report.",
    workflowName: "scheduled-report",
    fileName: "scheduled-report.ts",
    trigger: "schedule",
    source: scheduleReportSource,
  },
  {
    id: "manual-review",
    title: "Manual review",
    description: "Draft a response, ask a person to approve it, and stop cleanly when it is held.",
    workflowName: "manual-review",
    fileName: "manual-review.ts",
    trigger: "manual",
    source: manualReviewSource,
  },
];

export function renderWorkflowTemplate(
  template: WorkflowTemplate,
  context?: WorkflowTemplateContext,
): string {
  return template.source(context);
}

export const WORKFLOW_FILE_PATTERN = /^[A-Za-z0-9_][\w.-]*\.(ts|mts|js|mjs)$/;

export function isWorkflowFileName(name: string): boolean {
  return name.length > 0 && name.length <= 160 && WORKFLOW_FILE_PATTERN.test(name);
}

const WORKFLOW_NAME_PATTERN = /\bworkflow\s*\(\s*(["'`])([^"'`\r\n]+)\1/g;

export function workflowNamesFromSource(source: string): ReadonlyArray<string> {
  const names: Array<string> = [];
  for (const match of source.matchAll(WORKFLOW_NAME_PATTERN)) {
    const name = match[2]?.trim();
    if (name !== undefined && name !== "" && !names.includes(name)) names.push(name);
  }
  return names;
}

export function workflowNameFromSource(source: string): string | null {
  return workflowNamesFromSource(source)[0] ?? null;
}

export function suggestedWorkflowFileName(source: string, fallback?: string): string {
  const name = workflowNameFromSource(source) ?? fallback ?? "";
  const base = name
    .trim()
    .replace(/\.(ts|mts|js|mjs)$/i, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^[^A-Za-z0-9_]+/, "")
    .replace(/[-.]+$/g, "")
    .slice(0, 80);
  return `${base === "" ? "workflow" : base}.ts`;
}

export function inferTriggerChoice(source: string): WorkflowTriggerChoice {
  if (/\bpullRequests\.opened\s*\(/.test(source)) return "pullRequests";
  if (/\b(?:daily|every)\s*\(/.test(source)) return "schedule";
  if (/\bwebhook\s*\(/.test(source)) return "webhook";
  return "manual";
}

export function extractWorkflowProposal(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;

  const blocks: Array<{ readonly tag: string; readonly body: string }> = [];
  for (const match of trimmed.matchAll(/```([^\n`]*)\n([\s\S]*?)```/g)) {
    blocks.push({ tag: (match[1] ?? "").trim().toLowerCase(), body: match[2] ?? "" });
  }

  const preferred = blocks.find(
    (block) => block.tag === "cox-workflow" || block.tag.startsWith("cox-workflow "),
  );
  if (preferred !== undefined) {
    const source = preferred.body.trim();
    return source === "" ? null : source;
  }

  const typed = blocks.find(
    (block) =>
      (block.tag === "ts" || block.tag === "typescript") && /\bworkflow\s*\(/.test(block.body),
  );
  if (typed !== undefined) {
    const source = typed.body.trim();
    return source === "" ? null : source;
  }

  if (!trimmed.includes("```") && /\bworkflow\s*\(/.test(trimmed)) return trimmed;
  return null;
}

export const WORKFLOW_DSL_GUIDE = `Cox workflow files are durable TypeScript scripts run by the Cox server.
The globals Cox, Effect, Schema, Option, Duration and Schedule are provided. Never import Cox or effect; node: builtins may be imported. Use only erasable TypeScript (no enum, namespace or parameter properties).

Start with:
const { workflow, agent, step, ask, wait, sleep, stop, skip, invoke, within, every, daily, webhook, log, title, subject, tags, pullRequests, Tick, PullRequest, WebhookRequest } = Cox;

A workflow definition:
workflow(
  "workflow-name",
  {
    version: 1,
    description: "One sentence shown in the workflow catalog.",
    payload: Schema.Struct({ item: Schema.String }),
    returns: Schema.String,
    triggers: [daily("09:00", { weekdays: [1, 2, 3, 4, 5] })],
    asks: { review: "Ready to publish?" },
    phases: ["Draft", "Review"],
    stepPhases: { draft: "Draft", review: "Review" },
  },
  Effect.fn(function* (payload) {
    yield* title("Readable run title");
    yield* log("start", "Starting work");
    const draft = yield* agent("draft", {
      project: "/absolute/project/path/or/project-id",
      brief: "Full task instructions. The agent sees only this brief and its project.",
      returns: Schema.Struct({ text: Schema.String }),
      timeout: "30 minutes",
    });
    const answer = yield* ask("review", {
      kind: "review",
      title: \`Publish this?\\n\\n\${draft.value.text}\`,
      choices: ["Publish", { value: "Revise", description: "Send it back", requireReason: true }],
      timeout: "7 days",
    });
    if (Option.isNone(answer) || answer.value.choice !== "Publish") {
      return yield* stop("not approved");
    }
    return draft.value.text;
  }),
);

Body primitives (call with yield*):
- step(name, { returns, retry? }, effect): journaled code step; failure pauses the run. step.try returns { outcome: "done", value } or { outcome: "failed", reason }.
- agent(name, { brief, project? | thread?, returns?, model?, timeout?, quiet?, title? }): starts or continues a thread; returns { value, thread }. agent.try returns failure as data. Omit model to follow the project default. Use thread from an earlier agent step to continue it, and omit project, environment, model, title, workspace, runtimeMode and interactionMode on that continuation: the thread keeps how it started.
- Only when requested, in a registered project workflow, add teamId: Cox.TeamId to the payload's top-level Schema.Struct for a saved-team picker. Use yield* Cox.teamAgent("review", { teamId: payload.teamId, specialty: "reviewer", brief: "Review the change." }) for a supervised agent step. Select exactly one specialty or roleId from the team; returns and timeout are optional. The result is { value, thread }. Do not pass project, model or permission overrides. Fixed workflows should keep using agent.
- ask(name, { title, choices, kind?, data?, links?, timeout? }): asks a person; returns Option<{ choice, reason? }>; None on timeout. Check Option.isNone(answer) before reading answer.value.
- wait(name, { returns, timeout?, channel? }): waits for a signal; returns Option<A>.
- sleep(name, duration): durable sleep such as "1 hour" or "2 days".
- invoke(name, workflowHandle, payload, { key? }): runs another workflow as a child and waits for its outcome.
- within(pool, { limit }, effect): holds a place in a shared concurrency pool.
- Cox.log(name, message) (or destructured log): writes a journaled line to the run log. title(text), subject(value), tags([...]) label the run.
- stop(reason) ends the run as stopped; skip(reason) ends it as skipped.
- pullRequests.opened({ project, query? }) is a trigger with payload Cox.PullRequest; pullRequests.wait(name, pr, { until, timeout }) waits on checks, merges or closes.
- webhook("name") is a trigger with payload Cox.WebhookRequest. every("1 hour") and daily("09:00", { weekdays }) are schedule triggers with payload Cox.Tick.
- store, signal, signalAll, start, runs and cancel are available only inside step bodies and onEnd; the body itself must not read mutable state between steps.
- The body replays from the top after restarts and waits. Anything touching the world must go through a primitive; code between primitives must be deterministic.
- Every step name must be unique across the run. To change step order or a stored result shape, raise version and keep the old version defined.
- Use Effect.gen(function* () { ... }) or Effect.fn(function* (payload) { ... }) for bodies and always yield* primitives.
- Use Schema.Struct, Schema.String, Schema.Number, Schema.Boolean, Schema.Array, Schema.Literals, Schema.optional, Schema.NullOr, Schema.Record(key, value).`;

export type WorkflowDraftingDestination = "global" | "project";

export interface WorkflowDraftingPromptInput {
  readonly request: string;
  readonly trigger: WorkflowTriggerChoice;
  readonly destination?: WorkflowDraftingDestination | null | undefined;
  readonly project?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly fileName?: string | null | undefined;
  readonly existingSource?: string | null | undefined;
  readonly workflowName?: string | null | undefined;
}

export function buildWorkflowDraftingPrompt(input: WorkflowDraftingPromptInput): string {
  const trigger = WORKFLOW_TRIGGER_CHOICES.find((choice) => choice.value === input.trigger);
  const projectPath = input.project?.trim() ?? "";
  const projectId = input.projectId?.trim() ?? "";
  const fileName = input.fileName?.trim() ?? "";
  const source = input.existingSource?.trim() ?? "";
  const name = input.workflowName?.trim() ?? "";
  const destination = input.destination ?? (projectId === "" ? "global" : "project");
  const projectLine =
    destination === "project"
      ? [
          projectPath === "" ? null : `Project: ${projectPath}`,
          projectId === "" ? null : `Project id: ${projectId}`,
        ]
          .filter((line): line is string => line !== null)
          .join("\n")
      : projectPath === ""
        ? ""
        : `Agent step project folder: ${projectPath}`;
  const existing =
    source === ""
      ? "No existing workflow source. Propose a new workflow."
      : `Current workflow source:\n\`\`\`ts\n${source}\n\`\`\``;
  const draft = input.existingSource?.trim()
    ? `Edit the current workflow source unless the user asks for a different workflow. If the assistant proposes a new workflow name, use that new name in the source and make clear that it is new.`
    : `Propose a clear workflow name and a matching file name.`;
  return `You are drafting a Cox workflow. Do not edit files, run shell commands, or call tools that change anything. The user will review and save the workflow themselves.

User request:
${input.request.trim()}

Chosen trigger: ${trigger?.label ?? input.trigger}
${trigger?.guidance ?? ""}
Destination: ${destination}
${projectLine}
${fileName === "" ? "" : `Target file: ${fileName}`}
${name === "" ? "" : `Current workflow name: ${name}`}

${draft}

Return the complete workflow TypeScript source in exactly one fenced code block tagged cox-workflow:
\`\`\`cox-workflow
... complete TypeScript source ...
\`\`\`

The source must be complete, runnable as saved, and use ${projectPath === "" ? "the selected project" : projectPath} as the default project for agent steps and project triggers. Do not include only a diff or a fragment. After the block, briefly explain any choices or follow-ups for the user.

${WORKFLOW_DSL_GUIDE}

${existing}`;
}
