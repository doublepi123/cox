import {
  applyWorkflowRunsUpdate,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunReference,
  type WorkflowStep,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  allWorkflowRunNodes,
  buildWorkflowFeed,
  buildWorkflowTimeline,
  defaultWorkflowListTab,
  defaultWorkflowRunId,
  groupWorkflowRuns,
  listedWorkflowRuns,
  readWorkflowQuestion,
  workflowAgentSummary,
  isOwnWorkflowAnswer,
  workflowAnswer,
  workflowWithdrawal,
  workflowChip,
  workflowFlowFocus,
  workflowPausedBeat,
  workflowResultLines,
  workflowDisplayRun,
  workflowOutcomeLabel,
  workflowRunInvolves,
  workflowRunLists,
  workflowRunNow,
  workflowRunOutcome,
  workflowRunRefreshKey,
  workflowReferenceLabel,
  workflowReferencePullRequest,
  workflowReferenceThreadId,
  workflowRunChildren,
  workflowRunState,
  workflowDeliveryPhase,
  taskDeliveryPhase,
  workflowSaidStart,
  workflowStepReferences,
  workflowStepTime,
  workflowOneLine,
  workflowQuestionKinds,
  workflowRunAsksKind,
  workflowTriggerLine,
  WORKFLOW_OTHER_KIND,
  type WorkflowFeedRow,
} from "./workflows.ts";

const two = (value: number) => String(value).padStart(2, "0");
const at = (minute: number, second = 0) => `2026-11-01T00:${two(minute)}:${two(second)}.000Z`;

const run = (runId: string, fields: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId,
  workflow: "release",
  version: 1,
  title: runId,
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(0),
  endedAt: null,
  ...fields,
});
const step = (
  name: string,
  kind: WorkflowStep["kind"],
  from: string,
  to: string | null,
  fields: Partial<WorkflowStep> = {},
): WorkflowStep => ({
  name,
  kind,
  status: to === null ? "running" : "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: from,
  endedAt: to,
  ...fields,
});
const question = (runId: string, request: unknown = { title: "Ship?" }): WorkflowQuestion => ({
  runId,
  name: "approve",
  request: request as never,
  askedAt: at(1),
  thread: null,
});

describe("groupWorkflowRuns", () => {
  const registered = [
    { name: "release", version: 1, triggers: ["webhook tags"] },
    { name: "check", version: 1, triggers: [] },
    { name: "report", version: 2, triggers: ["daily at 09:00"] },
  ];

  it("puts what waits on a person first, then each workflow with its own runs", () => {
    const groups = groupWorkflowRuns(
      registered,
      [
        run("done", { status: "completed", endedAt: at(9) }),
        run("busy"),
        run("parent", { status: "waiting", detail: "check" }),
        // The child is what is paused, so its parent is the entry that needs someone.
        run("child", {
          workflow: "check",
          status: "paused",
          parentRunId: "parent",
          parentStep: "check",
        }),
        run("asks", { workflow: "old", status: "waiting", detail: "approve" }),
        run("orphan", { workflow: "old", status: "completed", endedAt: at(8), parentRunId: "x" }),
      ],
      [question("asks")],
    );
    expect(groups.needsYou.map((node) => node.run.runId)).toEqual(["parent", "asks"]);
    expect(groups.needsYou[0]?.children.map((node) => node.run.runId)).toEqual(["child"]);
    expect(
      groups.workflows.map((section) => [
        section.name,
        workflowTriggerLine(section),
        [...section.active, ...section.finished].map((node) => node.run.runId),
      ]),
    ).toEqual([
      // What is under way comes first, then what has run, then what only exists.
      ["release", "Starts on webhook tags", ["busy", "done"]],
      ["old", "No longer registered on this server", ["orphan"]],
      ["check", "Runs as part of other workflows", []],
      ["report", "Starts on daily at 09:00", []],
    ]);
    expect(allWorkflowRunNodes(groups).map((node) => node.run.runId)).toEqual([
      "parent",
      "child",
      "asks",
      "busy",
      "done",
      "orphan",
    ]);
    // Opening the page lands on the first thing to act on, not on its untroubled parent.
    expect(defaultWorkflowRunId(groups)).toBe("child");
  });

  it("opens a run that is under way when nothing waits on anyone, else the newest", () => {
    const quiet = groupWorkflowRuns(
      registered,
      [run("old", { endedAt: at(2), updatedAt: at(2) }), run("live", { workflow: "report" })],
      [],
    );
    expect(defaultWorkflowRunId(quiet)).toBe("live");
    const over = groupWorkflowRuns(
      registered,
      [
        run("first", { endedAt: at(2), updatedAt: at(2) }),
        run("last", { workflow: "report", endedAt: at(5), updatedAt: at(5) }),
      ],
      [],
    );
    expect(defaultWorkflowRunId(over)).toBe("last");
    expect(defaultWorkflowRunId(groupWorkflowRuns(registered, [], []))).toBeNull();
  });
});

describe("the list of runs", () => {
  const only = (fields: Partial<WorkflowRun>, questions: ReadonlyArray<WorkflowQuestion> = []) =>
    allWorkflowRunNodes(groupWorkflowRuns([], [run("a", fields)], questions))[0]!;

  it("gives a run the word the thread list would, and says what it is at", () => {
    const told = (fields: Partial<WorkflowRun>, questions?: ReadonlyArray<WorkflowQuestion>) => {
      const node = only(fields, questions);
      return `${workflowRunState(node).word}: ${workflowRunNow(node)}`;
    };
    expect(told({ status: "waiting", detail: "agent review" })).toBe("Working: review is working");
    expect(told({ status: "waiting", detail: "sleep night" })).toBe("Sleeping: Sleeping at night");
    expect(told({ status: "waiting", detail: "ci" })).toBe("Waiting: Waiting for ci");
    expect(told({ status: "waiting", detail: "approve" }, [question("a")])).toBe(
      "Needs you: Asks: Ship?",
    );
    expect(told({ status: "paused", detail: "build: exit 1\n  at build.ts" })).toBe(
      "Paused: build: exit 1",
    );
    expect(told({ status: "completed", endedAt: at(1), result: { merged: "ba6ac73" } })).toBe(
      "Done: merged: ba6ac73",
    );
    expect(told({ status: "cancelled", endedAt: at(1), detail: "superseded" })).toBe(
      "Cancelled: superseded",
    );
  });

  it("says of a run that waits on one it invoked what that one waits on", () => {
    const groups = groupWorkflowRuns(
      [],
      [
        run("child", { parentRunId: "parent", status: "waiting", title: "Check web" }),
        run("parent", { status: "waiting", detail: "check" }),
      ],
      [question("child")],
    );
    const parent = allWorkflowRunNodes(groups)[0]!;
    expect(workflowRunState(parent).word).toBe("Needs you");
    expect(workflowRunNow(parent)).toBe("Check web: Asks: Ship?");
  });

  it("sorts runs into what waits on a person, what is under way, and everything", () => {
    const groups = groupWorkflowRuns(
      [],
      [
        run("old", { status: "completed", endedAt: at(1), updatedAt: at(1) }),
        run("busy", { updatedAt: at(2) }),
        run("stuck", { status: "paused", updatedAt: at(3) }),
        run("new", { status: "completed", endedAt: at(4), updatedAt: at(4) }),
      ],
      [],
    );
    const lists = workflowRunLists(groups);
    const ids = (nodes: ReadonlyArray<{ readonly run: WorkflowRun }>) =>
      nodes.map((node) => node.run.runId);
    expect(ids(lists["needs-you"])).toEqual(["stuck"]);
    expect(ids(lists.running)).toEqual(["busy"]);
    expect(ids(lists.all)).toEqual(["stuck", "busy", "new", "old"]);
    expect(defaultWorkflowListTab(groups)).toBe("needs-you");
    expect(defaultWorkflowListTab(groupWorkflowRuns([], [run("busy")], []))).toBe("running");
    expect(
      defaultWorkflowListTab(
        groupWorkflowRuns([], [run("old", { status: "completed", endedAt: at(1) })], []),
      ),
    ).toBe("all");
    const invoked = workflowRunLists(
      groupWorkflowRuns(
        [],
        [run("parent"), run("child", { workflow: "check", parentRunId: "parent" }), run("other")],
        [],
      ),
    ).all;
    expect(ids(invoked.filter((node) => workflowRunInvolves(node, "check")))).toEqual(["parent"]);
  });

  it("counts the open questions by kind, in the order declared, with the rest as other", () => {
    const registered = [
      {
        name: "release",
        version: 1,
        triggers: [],
        asks: [
          { kind: "feature", label: "Feature wanted?" },
          { kind: "intended", label: "Bug or intended?" },
          { kind: "partly", label: "Partly fixed" },
        ],
      },
    ];
    const asked = (runId: string, kind?: string): WorkflowQuestion => ({
      ...question(runId),
      ...(kind === undefined ? {} : { kind }),
    });
    const needsYou = workflowRunLists(
      groupWorkflowRuns(
        registered,
        [
          run("a", { status: "waiting" }),
          run("b", { status: "waiting" }),
          run("child", { status: "waiting", parentRunId: "b" }),
          run("c", { status: "waiting" }),
          run("stuck", { status: "paused" }),
        ],
        [
          asked("a", "intended"),
          asked("a", "feature"),
          asked("child", "intended"),
          asked("b", "retired"),
          asked("c"),
        ],
      ),
    )["needs-you"];
    const kinds = workflowQuestionKinds([{ workflows: registered, nodes: needsYou }]);
    // A kind the run's workflow does not declare is counted with the questions of no kind.
    expect(kinds).toEqual([
      { kind: "feature", label: "Feature wanted?", count: 1 },
      { kind: "intended", label: "Bug or intended?", count: 2 },
      { kind: WORKFLOW_OTHER_KIND, label: null, count: 2 },
    ]);
    const asking = (kind: string) =>
      needsYou
        .filter((node) => workflowRunAsksKind(registered, node, kind))
        .map((node) => node.run.runId);
    // A run is found by a question of one it invoked, which is answered from it.
    expect(asking("intended").toSorted()).toEqual(["a", "b"]);
    expect(asking("feature")).toEqual(["a"]);
    expect(asking(WORKFLOW_OTHER_KIND).toSorted()).toEqual(["b", "c"]);
    expect(asking("retired")).toEqual([]);
    // Only kinds nobody declares: nothing to tell apart, and no filter.
    expect(
      workflowQuestionKinds([
        {
          workflows: [],
          nodes: workflowRunLists(
            groupWorkflowRuns([], [run("b", { status: "waiting" })], [asked("b", "retired")]),
          )["needs-you"],
        },
      ]),
    ).toEqual([]);
    const plain = {
      workflows: [],
      nodes: workflowRunLists(
        groupWorkflowRuns([], [run("c", { status: "waiting" })], [asked("c")]),
      )["needs-you"],
    };
    // With no kind on any question there is nothing to tell apart, and no filter.
    expect(workflowQuestionKinds([plain])).toEqual([]);
    // Another environment's kind is counted with it, so its questions are the other ones.
    const typed = {
      workflows: registered,
      nodes: workflowRunLists(
        groupWorkflowRuns(registered, [run("a", { status: "waiting" })], [asked("a", "feature")]),
      )["needs-you"],
    };
    expect(workflowQuestionKinds([typed, plain])).toEqual([
      { kind: "feature", label: "Feature wanted?", count: 1 },
      { kind: WORKFLOW_OTHER_KIND, label: null, count: 1 },
    ]);
    // The kind picked stays once its last question is answered, where its workflow lists it.
    expect(workflowQuestionKinds([typed, plain], "intended")).toEqual([
      { kind: "feature", label: "Feature wanted?", count: 1 },
      { kind: "intended", label: "Bug or intended?", count: 0 },
      { kind: WORKFLOW_OTHER_KIND, label: null, count: 1 },
    ]);
    expect(workflowQuestionKinds([plain], "intended")).toEqual([
      { kind: "intended", label: "intended", count: 0 },
      { kind: WORKFLOW_OTHER_KIND, label: null, count: 1 },
    ]);
    expect(workflowQuestionKinds([typed], WORKFLOW_OTHER_KIND)).toEqual([
      { kind: "feature", label: "Feature wanted?", count: 1 },
      { kind: WORKFLOW_OTHER_KIND, label: null, count: 0 },
    ]);
  });

  it("leaves out what a workflow skipped, but not a skipped step of another run", () => {
    const runs = [
      run("ignored", { status: "skipped", endedAt: at(1) }),
      run("parent"),
      run("child", { status: "skipped", endedAt: at(1), parentRunId: "parent" }),
    ];
    expect(listedWorkflowRuns(runs, false)).toEqual({ runs: [runs[1], runs[2]], skipped: 1 });
    expect(listedWorkflowRuns(runs, true)).toEqual({ runs, skipped: 1 });
  });

  it("marks a workflow with the same letters and colour every time", () => {
    expect(workflowChip("nightly-report").letters).toBe("NR");
    expect(workflowChip("issue").letters).toBe("IS");
    expect(workflowChip("issue")).toEqual(workflowChip("issue"));
    expect(workflowChip("𠮷野-report").letters).toBe("𠮷R");
    expect(workflowChip("a𝒜b").letters).toBe("A𝒜");
  });
});

describe("applyWorkflowRunsUpdate", () => {
  it("keeps the list a fresh snapshot would show, newest run and oldest question first", () => {
    const first = applyWorkflowRunsUpdate(undefined, {
      workflows: [],
      runs: [run("c", { startedAt: at(3) }), run("b", { startedAt: at(2) }), run("a")],
      questions: [question("b"), question("c")],
    });
    const later = { ...question("d"), askedAt: at(2) };
    const next = applyWorkflowRunsUpdate(first, {
      _tag: "changed",
      runs: [run("b", { startedAt: at(2), status: "completed" }), run("d", { startedAt: at(4) })],
      removed: ["a"],
      questions: [later, question("c", { title: "Ship now?" })],
      closed: [{ runId: "b", name: "approve" }],
    });
    expect(next.runs.map((entry) => [entry.runId, entry.status])).toEqual([
      ["d", "running"],
      ["c", "running"],
      ["b", "completed"],
    ]);
    expect(next.questions).toEqual([question("c", { title: "Ship now?" }), later]);
  });
});

describe("workflowChip", () => {
  it("keeps combining marks and joined emoji whole", () => {
    expect(workflowChip("e\u0301clair build").letters).toBe("E\u0301B");
    expect(workflowChip("\u{1F469}\u200D\u{1F4BB}").letters).toBe("\u{1F469}\u200D\u{1F4BB}");
  });

  it("reads only the start of a name with a long run of combining marks", () => {
    expect([...workflowChip(`a${"\u0301".repeat(12_000)}!`).letters]).toHaveLength(32);
  });
});

describe("workflowRunRefreshKey", () => {
  it("reads an ended run again only when it changes, and one under way on any change", () => {
    const snapshot = (runs: ReadonlyArray<WorkflowRun>) => ({ workflows: [], runs, questions: [] });
    const ended = run("old", { endedAt: at(5), updatedAt: at(5) });
    const before = snapshot([ended, run("busy", { updatedAt: at(6) })]);
    const after = snapshot([ended, run("busy", { updatedAt: at(7) })]);
    expect(workflowRunRefreshKey(before, "old")).toBe(workflowRunRefreshKey(after, "old"));
    expect(workflowRunRefreshKey(before, "busy")).not.toBe(workflowRunRefreshKey(after, "busy"));
  });
});

describe("workflowAgentSummary", () => {
  it("tells an agent's words apart from the facts of its result", () => {
    expect(workflowAgentSummary({ result: "Fixed in one line.", said: null })).toEqual({
      said: "Fixed in one line.",
      facts: [],
    });
    expect(
      workflowAgentSummary({
        said: "Reproduced on main.",
        result: { kind: "bug", reproduced: true, surfaces: ["web", "desktop"], prUrl: null },
      }),
    ).toEqual({
      said: "Reproduced on main.",
      facts: [
        { label: "kind", value: "bug" },
        { label: "reproduced", value: "yes" },
        { label: "surfaces", value: "web, desktop" },
      ],
    });
  });

  it("lets the longest prose of a result speak when no closing words were kept", () => {
    const summary =
      "The draft is stored per thread id, and a reload before the thread exists drops it for good.";
    expect(workflowAgentSummary({ said: null, result: { verdict: "merge", summary } })).toEqual({
      said: summary,
      facts: [{ label: "verdict", value: "merge" }],
    });
  });
});

describe("workflowSaidStart", () => {
  it("cuts a long reply where a paragraph ends", () => {
    const said =
      "It is a real bug.\n\n**Where:** line 5.\n\n**Reproduced:** yes, with 3660 seconds.";
    expect(workflowSaidStart(said, 200)).toBeNull();
    expect(workflowSaidStart(said, 40)).toBe("It is a real bug.\n\n**Where:** line 5.");
    expect(workflowSaidStart(said, 10)).toBe("It is a real bug.");
    const unspaced = "这个问题出现在解析器中。".repeat(60);
    expect(workflowSaidStart(unspaced, 10)).toBe("这个问题出现在解析器…");
    expect(workflowSaidStart("😀".repeat(30), 9)).toBe(`${"😀".repeat(4)}…`);
  });
});

describe("workflowSaidStart", () => {
  it("cuts at a paragraph whatever the line endings", () => {
    const first = "Reproduced on main.";
    const rest = "The fix normalizes line endings before it splits the reply.";
    expect(workflowSaidStart(`${first}\n\n${rest}`, 30)).toBe(first);
    expect(workflowSaidStart(`${first}\r\n\r\n${rest}`, 30)).toBe(first);
    expect(workflowSaidStart(`${first}\r\r${rest}`, 30)).toBe(first);
  });

  it("keeps a skin tone just past the limit with its emoji", () => {
    const said = `${"字".repeat(8)}👍🏽${"字".repeat(40)}`;
    expect(workflowSaidStart(said, 10)).toBe(`${"字".repeat(8)}…`);
  });
});

describe("buildWorkflowTimeline", () => {
  it("keeps the beats of a run and folds the bookkeeping between them", () => {
    const parent = run("r", { startedAt: at(0), endedAt: at(10) });
    const child = run("c", { parentRunId: "r", parentStep: "check", title: "Check web" });
    const timeline = buildWorkflowTimeline({
      run: parent,
      children: [child],
      nowMs: Date.parse(at(10)),
      steps: [
        step("load", "step", at(0), at(0)),
        step("switch", "step", at(0), at(0)),
        step("triage", "agent", at(0), at(3), { threadId: "t1" }),
        // Two reviews at once.
        step("review-a", "agent", at(3), at(5)),
        step("review-b", "agent", at(3), at(6)),
        step("record", "step", at(6), at(6)),
        step("check/start", "step", at(6), at(6)),
        step("check", "wait", at(6), at(8)),
        step("build", "step", at(8), at(9)),
        step("publish", "step", at(9), at(9), { status: "failed", detail: "503" }),
      ],
    });
    expect(
      timeline.rows.map((row) =>
        row.kind === "quick"
          ? `quick:${row.steps.map((quick) => quick.name).join(",")}`
          : `${row.kind}:${row.name}${row.parallel ? ":parallel" : ""}`,
      ),
    ).toEqual([
      "quick:load,switch",
      "agent:triage",
      "agent:review-a:parallel",
      "agent:review-b:parallel",
      "quick:record",
      // The step that started the invoked run is told by the wait for it.
      "run:check",
      // A plain step that took a minute is a beat; so is one that failed in no time.
      "step:build",
      "step:publish",
    ]);
    const invoked = timeline.rows.find((row) => row.kind === "run");
    expect(invoked?.kind === "run" ? invoked.childRun?.title : null).toBe("Check web");
    // Read as a feed, the two reviews are one row, and the path has a stop per row that matters.
    const feed = buildWorkflowFeed(timeline);
    expect(
      feed.map((row) =>
        row.kind === "together"
          ? row.beats.map((beat) => beat.name).join("+")
          : row.kind === "quick"
            ? "quick"
            : row.name,
      ),
    ).toEqual(["quick", "triage", "review-a+review-b", "quick", "check", "build", "publish"]);
    // The flow opens where the run needs someone, then where it failed, then on how it ended.
    const focus = (status: WorkflowRun["status"], questions: ReadonlyArray<string> = []) =>
      workflowFlowFocus({ rows: feed, status, ended: status === "completed", questions });
    expect(focus("waiting", ["approve"])).toBe("question:approve");
    expect(focus("paused")).toBe("step:publish");
    expect(focus("completed")).toBe("end");
    expect(focus("running")).toBe("step:publish");
    expect(workflowPausedBeat(feed, "paused")?.name).toBe("publish");
    // A failure the workflow caught, with the run going on after it, is not where it paused.
    const caught = buildWorkflowFeed(
      buildWorkflowTimeline({
        run: run("r", { startedAt: at(0) }),
        children: [],
        nowMs: Date.parse(at(10)),
        steps: [
          step("lint", "agent", at(0), at(2), { status: "failed", detail: "timed out" }),
          step("build", "agent", at(2), at(4)),
        ],
      }),
    );
    expect(workflowPausedBeat(caught, "paused")).toBeNull();
    expect(workflowFlowFocus({ rows: caught, status: "paused", ended: false, questions: [] })).toBe(
      "pause",
    );
  });

  it("measures a step that is under way up to now", () => {
    const timeline = buildWorkflowTimeline({
      run: run("r", { startedAt: at(0) }),
      children: [],
      nowMs: Date.parse(at(4)),
      steps: [step("fix", "agent", at(1), null)],
    });
    const [fix] = timeline.rows;
    expect(fix?.kind === "agent" ? [fix.endMs - fix.startMs, timeline.endMs] : null).toEqual([
      180_000,
      Date.parse(at(4)),
    ]);
    // Six started at once and a clock a minute behind: still one row, and no time runs backwards.
    const wide = buildWorkflowTimeline({
      run: run("r", { startedAt: at(1) }),
      children: [],
      nowMs: Date.parse(at(0)),
      steps: [
        step("a", "sleep", at(1), at(2)),
        ...["b", "c", "d", "e", "f"].map((name) => step(name, "sleep", at(1), null)),
      ],
    });
    expect(
      buildWorkflowFeed(wide).map((row) => (row.kind === "together" ? row.beats.length : 1)),
    ).toEqual([6]);
    expect(wide.rows.every((row) => row.endMs >= row.startMs)).toBe(true);
  });
});

describe("buildWorkflowFeed", () => {
  const togetherRow = (
    steps: ReadonlyArray<WorkflowStep>,
    fields: Partial<WorkflowRun> = {},
    now = at(10),
  ) => {
    const feed = buildWorkflowFeed(
      buildWorkflowTimeline({
        run: run("r", { startedAt: at(0), ...fields }),
        children: [],
        nowMs: Date.parse(now),
        steps,
      }),
    );
    expect(feed).toHaveLength(1);
    return feed[0];
  };

  const expectTogether = (
    row: WorkflowFeedRow | undefined,
    expected: {
      readonly beats: ReadonlyArray<string>;
      readonly running: number;
      readonly waiting: number;
      readonly peak: number;
    },
  ) => {
    expect(row).toMatchObject({
      kind: "together",
      beats: expected.beats.map((name) => ({ name })),
      running: expected.running,
      waiting: expected.waiting,
      peak: expected.peak,
    });
  };

  it("counts peak concurrency over rolling work and keeps groups and order", () => {
    const row = togetherRow(
      [
        step("a", "agent", at(0), at(0, 2)),
        step("b", "agent", at(0), at(0, 5)),
        step("c", "agent", at(0), at(0, 9)),
        step("d", "agent", at(0, 2), at(0, 4)),
        step("e", "agent", at(0, 4), at(0, 6)),
        step("f", "agent", at(0, 5), at(0, 7)),
        step("g", "agent", at(0, 6), at(0, 8)),
        step("h", "agent", at(0, 7), at(0, 9)),
      ],
      { endedAt: at(0, 9) },
      at(0, 9),
    );
    expectTogether(row, {
      beats: ["a", "b", "c", "d", "e", "f", "g", "h"],
      running: 0,
      waiting: 0,
      peak: 3,
    });
  });

  it("drains running work to one and then zero", () => {
    const live = togetherRow([
      step("a", "agent", at(0), at(0, 5)),
      step("b", "agent", at(0), at(0, 5)),
      step("c", "agent", at(0), null),
    ]);
    const done = togetherRow(
      [
        step("a", "agent", at(0), at(0, 5)),
        step("b", "agent", at(0), at(0, 5)),
        step("c", "agent", at(0), at(0, 5)),
      ],
      { endedAt: at(0, 5) },
    );
    expectTogether(live, { beats: ["a", "b", "c"], running: 1, waiting: 0, peak: 3 });
    expectTogether(done, { beats: ["a", "b", "c"], running: 0, waiting: 0, peak: 3 });
  });

  it("counts waits separately, replaces work at the same instant, and keeps newest work open", () => {
    const waits = togetherRow([
      step("nap", "sleep", at(0), null),
      step("ask", "ask", at(0), null),
      step("hold", "wait", at(0), null),
      step("spot", "queue", at(0), null),
      step("work", "agent", at(0), null),
    ]);
    const replacement = togetherRow([
      step("nap", "sleep", at(0), null),
      step("first", "agent", at(0), at(0, 4)),
      step("second", "agent", at(0, 4), null),
    ]);
    const newest = togetherRow([
      step("nap", "sleep", at(0), null),
      step("late", "agent", at(0, 10), null),
    ]);
    expectTogether(waits, {
      beats: ["nap", "ask", "hold", "spot", "work"],
      running: 1,
      waiting: 4,
      peak: 1,
    });
    expectTogether(replacement, {
      beats: ["nap", "first", "second"],
      running: 1,
      waiting: 1,
      peak: 1,
    });
    expectTogether(newest, {
      beats: ["nap", "late"],
      running: 1,
      waiting: 1,
      peak: 1,
    });
  });

  it("skips zero-length finished beats", () => {
    const row = togetherRow(
      [
        step("nap", "sleep", at(0), at(0, 10)),
        step("blip", "agent", at(0, 5), at(0, 5)),
        step("work", "agent", at(0, 5), at(0, 8)),
      ],
      { endedAt: at(0, 10) },
    );
    expectTogether(row, {
      beats: ["nap", "blip", "work"],
      running: 0,
      waiting: 0,
      peak: 1,
    });
  });
});

describe("workflowResultLines", () => {
  it("reads a result as a sentence or as its fields", () => {
    expect(workflowResultLines("merged as ba6ac7")).toEqual([
      { label: null, value: "merged as ba6ac7" },
    ]);
    expect(workflowResultLines({ sent: true, to: "everyone" })).toEqual([
      { label: "sent", value: "true" },
      { label: "to", value: "everyone" },
    ]);
    expect(workflowResultLines(null)).toEqual([]);
  });
});

describe("workflowRunChildren", () => {
  it("keeps invoked runs the list has dropped, and prefers the list's live copy", () => {
    const parent = run("r", { status: "completed", endedAt: at(5) });
    const old = run("old", { parentRunId: "r", parentStep: "a", status: "completed" });
    const stale = run("now", { parentRunId: "r", parentStep: "b", status: "running" });
    const live = { ...stale, status: "completed" as const };
    const [node] = allWorkflowRunNodes(groupWorkflowRuns([], [parent, live], []));
    expect(
      workflowRunChildren(node!, { children: [old, stale] }).map(
        (child) => `${child.runId}:${child.status}`,
      ),
    ).toEqual(["old:completed", "now:completed"]);
  });
});

describe("readWorkflowQuestion", () => {
  it("reads the title, the choices and the body, and drops parts of another shape", () => {
    expect(
      readWorkflowQuestion(
        question("r", { title: "Ship it?", choices: ["yes", 2], data: { body: "Diff is small." } }),
      ),
    ).toEqual({
      title: "Ship it?",
      choices: [{ value: "yes", description: null, requireReason: false }],
      body: "Diff is small.",
      links: [],
    });
    expect(readWorkflowQuestion(question("r", null))).toEqual({
      title: "approve",
      choices: [],
      body: null,
      links: [],
    });
  });

  it("reads what each choice does, which need a reason, and the links that open on the web even where URL.parse is missing", () => {
    const parse = URL.parse;
    Reflect.deleteProperty(URL, "parse");
    try {
      expect(
        readWorkflowQuestion(
          question("r", {
            title: "Build this?",
            choices: ["Yes", "No"],
            choiceDetails: [{ value: "No", description: "It is closed", requireReason: true }],
            links: [
              { label: "The request", url: "https://example.com/1" },
              { label: "Script", url: "javascript:alert(1)" },
              { label: "Broken", url: "not a url" },
              { label: " ", url: "https://example.com/2" },
            ],
          }),
        ),
      ).toEqual({
        title: "Build this?",
        choices: [
          { value: "Yes", description: null, requireReason: false },
          { value: "No", description: "It is closed", requireReason: true },
        ],
        body: null,
        links: [{ label: "The request", url: "https://example.com/1" }],
      });
    } finally {
      URL.parse = parse;
    }
  });
});

describe("workflowAnswer", () => {
  it("reads a person's answer off a question's result", () => {
    expect(workflowAnswer({ choice: "Ship", reason: " " })).toEqual({
      choice: "Ship",
      reason: null,
      answeredBy: null,
      answeredBySession: null,
      answeredAt: null,
    });
    expect(
      workflowAnswer({
        choice: "Hold",
        reason: "Too risky",
        answeredBy: "cox workflow signal",
        answeredAt: "2026-11-24T10:00:00.000Z",
      }),
    ).toEqual({
      choice: "Hold",
      reason: "Too risky",
      answeredBy: "cox workflow signal",
      answeredBySession: null,
      answeredAt: "2026-11-24T10:00:00.000Z",
    });
    expect(workflowAnswer("done")).toBeNull();
    expect(workflowAnswer(null)).toBeNull();
  });

  it("calls an answer the viewer's own by its session, never by its name", () => {
    const own = (result: Record<string, string>, sessionId: string | null | undefined) =>
      isOwnWorkflowAnswer(workflowAnswer({ choice: "Yes", ...result })!, sessionId);
    const fromBrowser = { answeredBy: "Chrome on Linux", answeredBySession: "session-a" };
    expect(own(fromBrowser, "session-a")).toBe(true);
    // Another browser the server gives the same name.
    expect(own(fromBrowser, "session-b")).toBe(false);
    // An agent and the CLI answer as a thread or a tool, which no viewer is.
    expect(own({ answeredBy: "Fix the login bug" }, "session-a")).toBe(false);
    expect(own({ answeredBy: "cox workflow signal" }, "session-a")).toBe(false);
    // An answer kept before answers recorded a session, and a viewer whose own is not known.
    expect(own({ answeredBy: "Chrome on Linux" }, "session-a")).toBe(false);
    expect(own({}, undefined)).toBe(false);
    expect(own(fromBrowser, null)).toBe(false);
  });
});

describe("workflow references", () => {
  const reference = (fields: Partial<WorkflowRunReference>): WorkflowRunReference => ({
    kind: "note",
    key: "k",
    address: {},
    title: "",
    url: null,
    state: null,
    steps: [],
    origin: "step",
    ...fields,
  });
  const pullRequest = reference({
    kind: "pullRequest",
    key: "pr",
    address: { projectId: "p1", host: "github.com", repository: "me/app", number: 418 },
    steps: ["fix", "checks"],
  });
  const machine = reference({ kind: "machine", address: { id: 1 }, title: "box-1" });

  it("names each by what its kind calls it, and a kind it does not know by its title", () => {
    expect([pullRequest, machine].map(workflowReferenceLabel)).toEqual(["#418", "box-1"]);
    expect(workflowReferenceLabel(reference({ kind: "machine" }))).toBe("machine");
  });

  it("opens a pull request only when its address reads as one", () => {
    expect(workflowReferencePullRequest(pullRequest)?.number).toBe(418);
    expect(
      workflowReferencePullRequest(reference({ kind: "pullRequest", address: { number: "418" } })),
    ).toBeNull();
    expect(workflowReferencePullRequest(machine)).toBeNull();
  });

  it("opens a thread subject as its thread, and names a web address by its host even where URL.canParse is missing", () => {
    expect(
      workflowReferenceThreadId(
        reference({ kind: "thread", key: "t1", address: { threadId: "t1" } }),
      ),
    ).toBe("t1");
    expect(workflowReferenceThreadId(pullRequest)).toBeNull();
    const canParse = URL.canParse;
    Reflect.deleteProperty(URL, "canParse");
    try {
      expect(
        workflowReferenceLabel(
          reference({ kind: "url", key: "u", url: "https://status.example.com/incidents/9" }),
        ),
      ).toBe("status.example.com");
      expect(workflowReferenceLabel(reference({ kind: "url", url: "not a url" }))).toBe("url");
    } finally {
      URL.canParse = canParse;
    }
  });

  it("gives a step the things it touched", () => {
    const all = [pullRequest, machine];
    expect(workflowStepReferences(all, "checks")).toEqual([pullRequest]);
    expect(workflowStepReferences(all, "merge")).toEqual([]);
  });
});

describe("workflowStepTime", () => {
  it("uses the caller's language for duration units", () => {
    const resolve = (message: string, values?: Readonly<Record<string, string | number>>) =>
      (message === "{minutes}m {seconds}s"
        ? "{minutes} мин {seconds} сек"
        : message === "{seconds}s"
          ? "{seconds} сек"
          : message
      ).replace(/\{(\w+)\}/gu, (token, name: string) => values?.[name]?.toString() ?? token);
    expect(workflowStepTime(60_000, resolve)).toBe("1 мин 0 сек");
  });

  it("keeps one shape down the column", () => {
    expect(workflowStepTime(9, undefined, "en-US")).toBe("0.1s");
    expect(workflowStepTime(342, undefined, "en-US")).toBe("0.3s");
    expect(workflowStepTime(1_450, undefined, "en-US")).toBe("1.4s");
    expect(workflowStepTime(9_700, undefined, "en-US")).toBe("9.7s");
    expect(workflowStepTime(9_949, undefined, "en-US")).toBe("9.9s");
    expect(workflowStepTime(9_950, undefined, "en-US")).toBe("10s");
    expect(workflowStepTime(4_000, undefined, "en-US")).toBe("4s");
    expect(workflowStepTime(12_400, undefined, "en-US")).toBe("12s");
    expect(workflowStepTime(59_499, undefined, "en-US")).toBe("59s");
    expect(workflowStepTime(59_500, undefined, "en-US")).toBe("1m 0s");
  });

  it("uses the app language's decimal separator", () => {
    expect(workflowStepTime(1_500, undefined, "de")).toBe("1,5s");
  });
});

describe("workflowOneLine", () => {
  it.each([
    ["See [A [B [C]]](one) and [D [E]](two). Next.", "See A [B [C]] and D [E]."],
    ["See [A [`x]`]](one).", "See A [x]]."],
    [String.raw`See [Review \[draft\] \\ notes](one).`, String.raw`See Review [draft] \ notes.`],
    ["See [Review ![draft](draft.png) notes](one).", "See Review draft notes."],
    [String.raw`See [Review \![draft]](one).`, "See Review ![draft]."],
    ["See ![Review [draft](one)](badge).", "See Review draft."],
    ["See [before ![foo [bar](one)](badge) after](outer).", "See [before foo bar after](outer)."],
  ])("keeps balanced brackets in the label of %s", (input, expected) => {
    expect(workflowOneLine(input)).toBe(expected);
  });
  it("reads a reply's first sentence as plain words", () => {
    expect(workflowOneLine("## Done\n\nI added `clamp` next to **sum**. Tests pass.")).toBe(
      "I added clamp next to sum.",
    );
    expect(workflowOneLine("- See [the issue](https://x.test/2) first")).toBe(
      "See the issue first",
    );
    expect(workflowOneLine("See [the issue](https://example.com/file(test)). Fixed.")).toBe(
      "See the issue.",
    );
    expect(
      workflowOneLine(
        'Check [docs](<https://example.com/a(b)>) and [fn](https://example.com/foo(bar(1)) "title"). Next.',
      ),
    ).toBe("Check docs and fn.");
    expect(workflowOneLine("_italic_ __bold__ *italic* **bold** (_nested_) **yes**_now_.")).toBe(
      "italic bold italic bold (nested) yesnow.",
    );
    expect(workflowOneLine("Fixed **`foo_bar`** and _see `x`_ now.")).toBe(
      "Fixed foo_bar and see x now.",
    );
    expect(workflowOneLine("#4512 is merged.\nTests pass.")).toBe("#4512 is merged.");
    expect(workflowOneLine("Ran `vp test run a.ts b.ts` and `echo hi! done` once. More.")).toBe(
      "Ran vp test run a.ts b.ts and echo hi! done once.",
    );
    expect(workflowOneLine("> ## Summary\n\nAll good.")).toBe("All good.");
    expect(workflowOneLine("####### Seven hashes.\nok.")).toBe("####### Seven hashes.");
    expect(workflowOneLine("我修复了这个错误。测试全部通过。")).toBe("我修复了这个错误。");
    expect(workflowOneLine("「修正しました。」テストも通ります。")).toBe("「修正しました。」");
    expect(workflowOneLine('I set the flag to "on." Tests pass.')).toBe('I set the flag to "on."');
    expect(workflowOneLine("He asked “Why?” She smiled.")).toBe("He asked “Why?”");
    expect(workflowOneLine("Renamed it to ‘draft.’ Tests pass.")).toBe("Renamed it to ‘draft.’");
    expect(workflowOneLine('Split on "." and "?" only. Tests pass.')).toBe(
      'Split on "." and "?" only.',
    );
  });

  it("keeps glob asterisks literal and still strips emphasis", () => {
    for (const [text, line] of [
      [
        "Updated src/**/*.ts and src/*/test/*.ts files.",
        "Updated src/**/*.ts and src/*/test/*.ts files.",
      ],
      ["Lint **/*.ts and **/*.tsx now.", "Lint **/*.ts and **/*.tsx now."],
      ["Match *.ts,*.tsx and *this*.", "Match *.ts,*.tsx and this."],
      ["Updated *.ts and *important* files.", "Updated *.ts and important files."],
      ["Renamed a*.ts and src\\*.{ts,tsx} here.", "Renamed a*.ts and src\\*.{ts,tsx} here."],
      ["*Moved src/*.ts files* today.", "Moved src/*.ts files today."],
      ["The build is un*break*able and foo*bar* too.", "The build is unbreakable and foobar too."],
      ["Passed **12**/12 tests in **README**.md.", "Passed 12/12 tests in README.md."],
      ["***important*** and **.env** changed.", "important and .env changed."],
      ["已修复**登录问题**。", "已修复登录问题。"],
      ["Passed **3** of **4** and *a* *b* here.", "Passed 3 of 4 and a b here."],
    ]) {
      expect(workflowOneLine(text!)).toBe(line);
    }
  });

  it("keeps underscores inside identifiers, paths and code", () => {
    expect(workflowOneLine("Set MY_API_KEY in src/__tests__/my_module.test.ts and a__b__c.")).toBe(
      "Set MY_API_KEY in src/__tests__/my_module.test.ts and a__b__c.",
    );
    expect(workflowOneLine("Run `__init__`, ``*glob*`` and `[api](url)` now.")).toBe(
      "Run __init__, *glob* and [api](url) now.",
    );
  });

  it("skips fenced code blocks to read the prose sentence after them", () => {
    expect(workflowOneLine('```json\n{"ok": true}\n```\nAll good. Next.')).toBe("All good.");
    expect(workflowOneLine("~~~\nconst x = 1;\n~~~\nDone.")).toBe("Done.");
    expect(workflowOneLine("> ```sh\n> printf sample\n> ```\n\nBuild passed.")).toBe(
      "Build passed.",
    );
    expect(
      workflowOneLine("> > ~~~sh\n> > > ~~~\n> > printf sample\n> > ~~~\n\nBuild passed."),
    ).toBe("Build passed.");
    expect(workflowOneLine("> ```sh\n> printf sample\n\nBuild passed.")).toBe("Build passed.");
    expect(workflowOneLine("> ```sh\n> printf sample\n> ```\n>\n>     code\n> Build passed.")).toBe(
      "Build passed.",
    );
    expect(workflowOneLine("> ```sh\n> printf sample\n> ```\n>Build passed.")).toBe(
      "Build passed.",
    );
    expect(workflowOneLine("> #123 is fixed.\nTests pass.")).toBe("#123 is fixed.");
    expect(workflowOneLine("> |x| is the absolute value of x.\nFallback.")).toBe(
      "|x| is the absolute value of x.",
    );
    expect(workflowOneLine("````md\n```ts\nconst x = 1;\n```\n````\nDone.")).toBe("Done.");
    expect(workflowOneLine("```ts\nconst a = 1;\nStill inside an unclosed fence.")).toBe("");
    expect(workflowOneLine("```foo``` is an inline code span. Next.")).toBe(
      "foo is an inline code span.",
    );
    expect(workflowOneLine("## Report\n\n    ```\n\nDeployment succeeded.")).toBe(
      "Deployment succeeded.",
    );
    expect(workflowOneLine("````\ncode\n    ````\nmore\n````\nDeployment succeeded.")).toBe(
      "Deployment succeeded.",
    );
    expect(workflowOneLine("   ```ts\r\ncode\r\n   ``` \t\r\n   Deployment succeeded.")).toBe(
      "Deployment succeeded.",
    );
    expect(workflowOneLine("## Summary\n\n    - Nested bullet item.")).toBe("Nested bullet item.");
  });

  it.each(["\n", "\r\n", "\r"])("skips a heading before prose with %j line endings", (eol) => {
    expect(workflowOneLine(`## Report${eol}${eol}Deployment succeeded.`)).toBe(
      "Deployment succeeded.",
    );
    expect(workflowOneLine(`\`\`\`ts${eol}code${eol}\`\`\`${eol}Build passed.`)).toBe(
      "Build passed.",
    );
  });
});

describe("workflowWithdrawal", () => {
  it("reads who withdrew a question, and why, off its result", () => {
    expect(
      workflowWithdrawal({ withdrawn: { by: "t3 CLI", reason: "settled elsewhere" } }),
    ).toEqual({ by: "t3 CLI", reason: "settled elsewhere" });
    expect(workflowWithdrawal({ withdrawn: { by: "run r1", reason: null } })).toEqual({
      by: "run r1",
      reason: null,
    });
    expect(workflowWithdrawal({ choice: "Ship" })).toBeNull();
    expect(workflowWithdrawal(null)).toBeNull();
  });
});

describe("workflow outcomes", () => {
  type Json = NonNullable<WorkflowRun["result"]>;
  const withResult = (fields: Partial<WorkflowRun>, result: WorkflowRun["result"]): WorkflowRun =>
    run("r", { status: "completed", endedAt: at(1), result, ...fields });
  const nodeOf = (value: WorkflowRun) => ({ run: value, children: [], questions: [] });

  it("keeps a scheduled retry out of decisions and distinguishes queue from manual intervention", () => {
    const retry = run("r", { status: "paused", resumesAt: at(4), detail: "blocked-work-1" });
    expect(groupWorkflowRuns([], [retry], []).needsYou).toEqual([]);
    expect(workflowRunState(nodeOf(retry)).word).toBe("Retrying…");
    expect(workflowDeliveryPhase(retry)).toBe("retry");
    expect(workflowDeliveryPhase({ ...retry, resumesAt: null, workflow: "cox-task-team" })).toBe(
      "blocked",
    );
    expect(workflowDeliveryPhase(run("q", { status: "waiting", detail: "queue role" }))).toBe(
      "queued",
    );
    expect(groupWorkflowRuns([], [retry], [question("r")]).needsYou).toHaveLength(1);
  });

  it("requires a matching child receipt for an ordered workflow", () => {
    const parent = run("p", {
      workflow: "cox-task-team",
      status: "waiting",
      detail: "ordered-workflow",
    });
    const child = run("c", { parentRunId: "p", parentStep: "ordered-workflow" });
    expect(workflowDeliveryPhase(parent)).toBe("pending");
    expect(workflowDeliveryPhase(parent, { children: [{ ...child, parentRunId: "other" }] })).toBe(
      "pending",
    );
    expect(workflowDeliveryPhase(parent, { children: [child] })).toBe("running");
    const ended = { ...child, status: "completed" as const, endedAt: at(5) };
    expect(workflowDeliveryPhase(ended)).toBe("unknown");
    expect(workflowRunState(nodeOf(ended)).tone).toBe("quiet");
    expect(workflowDeliveryPhase({ ...ended, result: { status: "blocked" } })).toBe("blocked");
    const completed = { ...parent, status: "completed" as const, endedAt: at(6) };
    const success = { ...ended, result: { outcome: "success" } };
    expect(workflowDeliveryPhase(completed, { children: [success] })).toBe("success");
    expect(workflowDeliveryPhase(completed, { children: [ended] })).toBe("unknown");
    const stopped = { ...ended, result: { status: "blocked" } };
    expect(workflowRunState({ ...nodeOf(completed), children: [nodeOf(stopped)] }).word).toBe(
      "Blocked",
    );
    expect(
      workflowDeliveryPhase(completed, { children: [{ ...success, parentRunId: "other" }] }),
    ).toBe("unknown");
  });

  it("binds verification to both project and task without inventing user acceptance", () => {
    const target = { projectId: "p", taskId: "t" };
    const team = (accepted: boolean | null) =>
      withResult(
        { workflow: "cox-task-team" },
        `Accepted\nCOX_TEAM_RESULT:${JSON.stringify({ ...target, accepted, recipe: "team", evidence: "", lesson: "" })}`,
      );
    expect(workflowDeliveryPhase(team(true), { target })).toBe("passed");
    expect(workflowDeliveryPhase(team(false), { target })).toBe("notPassed");
    expect(workflowDeliveryPhase(team(null), { target })).toBe("unverified");
    for (const mismatch of [
      { ...target, taskId: "other" },
      { ...target, projectId: "other" },
    ])
      expect(workflowDeliveryPhase(team(true), { target: mismatch })).toBe("unknown");
    const legacy = { ...team(true), result: "Accepted" };
    const child = withResult(
      { parentRunId: "r", parentStep: "ordered-workflow" },
      { outcome: "success" },
    );
    expect(
      workflowDeliveryPhase(team(true), {
        target: { ...target, projectId: "different" },
        children: [child],
      }),
    ).toBe("unknown");
    expect(workflowDeliveryPhase(legacy)).toBe("unknown");
    expect(workflowRunState(nodeOf(legacy)).tone).toBe("quiet");
    const facts = { blocked: false, receipt: workflowDeliveryPhase(team(true)) } as const;
    expect(taskDeliveryPhase({ done: false }, facts)).toBe("passed");
    expect(taskDeliveryPhase({ done: false, task: { submittedAt: at(1) } }, facts)).toBe("review");
    expect(taskDeliveryPhase({ done: true }, facts)).toBe("completed");
    expect(
      taskDeliveryPhase(
        { done: true, task: { history: [{ at: at(2), action: "approve" }] } },
        facts,
      ),
    ).toBe("accepted");
  });

  it("shows a team handoff as review rather than a failed run without masking other stops", () => {
    const handed = withResult(
      {
        workflow: "cox-task-team",
        status: "stopped",
        tags: ["team-handoff"],
        detail: "Review the workflow",
      },
      null,
    );
    expect(workflowRunState(nodeOf(handed))).toEqual({ word: "Awaiting review", tone: "input" });
    expect(workflowRunNow(nodeOf(handed))).toBe("Review the workflow");
    for (const stopped of [
      { ...handed, workflow: "other" },
      { ...handed, tags: [] },
    ]) {
      expect(workflowRunOutcome(stopped)?.kind).toBe("failed");
    }
  });

  it("gives structured outcomes their labels, tones and concrete reasons", () => {
    const cases = [
      ["success", "Done", "Done", "done"],
      ["partial", "Partially completed", "Partially completed", "input"],
      ["blocked", "Blocked", "Blocked", "failed"],
      ["failed", "Failed", "Failed", "failed"],
      ["cancelled", "Cancelled", "Cancelled", "quiet"],
    ] as const;
    for (const [kind, label, word, tone] of cases) {
      const completed = withResult(
        { workflow: "release" },
        { outcome: kind, reason: "concrete reason", stage: "release", report: "long report" },
      );
      expect(workflowRunOutcome(completed)).toEqual({ kind, reason: "concrete reason" });
      expect(workflowOutcomeLabel(kind)).toBe(label);
      expect(workflowRunState(nodeOf(completed))).toEqual({ word, tone });
      expect(workflowRunNow(nodeOf(completed))).toBe("concrete reason");
    }
    expect(
      workflowRunOutcome(withResult({ workflow: "other" }, { outcome: "success", reason: "ok" })),
    ).toEqual({ kind: "success", reason: "ok" });
    const partial = nodeOf(withResult({}, { outcome: "partial", reason: "some done" }));
    expect(workflowRunState(partial, (message) => `[${message}]`).word).toBe(
      "[Partially completed]",
    );
  });

  it("keeps reason, stage and report, preferring a concrete reason", () => {
    const cases: ReadonlyArray<
      readonly [WorkflowRun["result"], { readonly kind: string; readonly reason: string }]
    > = [
      [
        { outcome: "failed", reason: "direct", report: "report" },
        { kind: "failed", reason: "direct" },
      ],
      [
        { outcome: "failed", stage: "review", report: "First line\nSecond line" },
        { kind: "failed", reason: "First line\nSecond line" },
      ],
      [
        { outcome: "blocked", stage: "review" },
        { kind: "blocked", reason: "review" },
      ],
      [
        {
          workflow: "upstream-port",
          status: "merge-blocked",
          merge: { message: "conflict" },
          report: "audit summary",
        },
        { kind: "blocked", reason: "conflict" },
      ],
      [
        {
          workflow: "upstream-port",
          status: "release-blocked",
          merge: { message: "merged" },
          release: { problems: ["tag exists"] },
          report: "failed",
        },
        { kind: "partial", reason: "tag exists" },
      ],
    ];
    for (const [result, expected] of cases) {
      expect(workflowRunOutcome(withResult({ workflow: "release" }, result))).toEqual(expected);
    }
    const reported = withResult(
      { workflow: "release" },
      { outcome: "failed", stage: "review", report: "First line\nSecond line" },
    );
    expect(workflowRunNow(nodeOf(reported))).toBe("First line");
    for (const line of [
      { label: "report", value: "First line\nSecond line" },
      { label: "stage", value: "review" },
    ]) {
      expect(workflowResultLines(reported.result)).toContainEqual(line);
    }
  });

  it("maps legacy upstream-port statuses, cancellation and unknowns", () => {
    const legacy = (status: string, extra: Readonly<Record<string, Json>> = {}) =>
      withResult({ workflow: "upstream-port" }, { workflow: "upstream-port", status, ...extra });
    const groups = [
      [["stopped", "merge-blocked", "no-port"], "blocked"],
      [["merge-failed", "merge-unknown"], "failed"],
      [
        ["release-preflight-blocked", "release-blocked", "release-failed", "release-unknown"],
        "partial",
      ],
      [["released", "already-released", "no-updates"], "success"],
    ] as const;
    for (const [statuses, kind] of groups) {
      for (const status of statuses) {
        expect(workflowRunOutcome(legacy(status, { reason: "why" }))).toEqual({
          kind,
          reason: "why",
        });
      }
    }
    expect(workflowRunOutcome(legacy("cancelled"))).toEqual({ kind: "cancelled", reason: null });
    expect(workflowRunOutcome(legacy("mystery"))).toBeNull();
    expect(
      workflowRunOutcome(withResult({ workflow: "upstream-port" }, { status: "no-port" })),
    ).toEqual({ kind: "blocked", reason: null });
    expect(
      workflowRunOutcome(
        withResult({ workflow: "upstream-port" }, { workflow: "release", status: "released" }),
      ),
    ).toBeNull();
  });

  it("downgrades legacy success only for deferred or actually skipped work", () => {
    const legacy = (
      extra: Readonly<Record<string, Json>> = {},
      options: { readonly status?: string; readonly report?: string | null } = {},
    ) =>
      withResult(
        { workflow: "upstream-port" },
        {
          workflow: "upstream-port",
          status: options.status ?? "no-updates",
          ...(options.report === null ? {} : { report: options.report ?? "report" }),
          ...extra,
        },
      );
    const cases: ReadonlyArray<
      readonly [Readonly<Record<string, Json>>, { readonly kind: string; readonly reason: string }]
    > = [
      [{}, { kind: "success", reason: "report" }],
      [
        { tracking: [{ upstream: "dsh", compatibility: "incompatible", reason: "wait" }] },
        { kind: "success", reason: "report" },
      ],
      [{ tracking: 2 }, { kind: "success", reason: "report" }],
      [
        { deferred: [{ upstream: "t3", id: "x", reason: "optional" }] },
        { kind: "partial", reason: "report" },
      ],
      [
        { scope: { skipped: [{ upstream: "dsh", reason: "incompatible" }] } },
        { kind: "partial", reason: "report" },
      ],
      [{ deferred: 2 }, { kind: "partial", reason: "report" }],
      [{ scope: { skipped: 1 } }, { kind: "partial", reason: "report" }],
      [{ skipped: 1 }, { kind: "partial", reason: "report" }],
    ];
    for (const [extra, expected] of cases) {
      expect(workflowRunOutcome(legacy(extra))).toEqual(expected);
    }
    const released = { status: "released", report: null };
    expect(
      workflowRunOutcome(
        legacy(
          { details: { scope: { skipped: [{ upstream: "dsh", reason: "incompatible" }] } } },
          released,
        ),
      ),
    ).toEqual({ kind: "partial", reason: "incompatible" });
    expect(workflowRunOutcome(legacy({ deferred: [{ reason: "late" }] }, released))).toEqual({
      kind: "partial",
      reason: "late",
    });
    expect(
      workflowRunOutcome(
        withResult(
          { workflow: "upstream-port" },
          { workflow: "upstream-port", outcome: "success", deferred: 1, report: "ok" },
        ),
      ),
    ).toEqual({ kind: "success", reason: "ok" });
  });

  it("maps engine cancellation and stop, and leaves active and skipped runs to their states", () => {
    const cases = [
      [
        run("r", { status: "cancelled", endedAt: at(1), detail: "superseded" }),
        { kind: "cancelled", reason: "superseded" },
        { word: "Cancelled", tone: "quiet" },
        "superseded",
      ],
      [
        run("r", { status: "stopped", endedAt: at(1), detail: "step failed" }),
        { kind: "failed", reason: "step failed" },
        { word: "Failed", tone: "failed" },
        "step failed",
      ],
      [
        run("r", {
          status: "waiting",
          detail: "agent review",
          result: { outcome: "blocked", reason: "not done" },
        }),
        null,
        { word: "Working", tone: "working" },
        "review is working",
      ],
      [
        run("r", {
          status: "skipped",
          endedAt: at(1),
          result: { outcome: "failed", reason: "not ours" },
        }),
        null,
        { word: "Skipped", tone: "quiet" },
        "Ended early",
      ],
      [withResult({ workflow: "release" }, null), null, { word: "Done", tone: "done" }, "Finished"],
    ] as const;
    for (const [value, outcome, state, now] of cases) {
      expect(workflowRunOutcome(value)).toEqual(outcome);
      expect(workflowRunState(nodeOf(value))).toEqual(state);
      expect(workflowRunNow(nodeOf(value))).toBe(now);
    }
  });

  it("does not reclassify arbitrary result.status payloads of other workflows", () => {
    for (const result of [
      { workflow: "release", status: "released" },
      { workflow: "release", status: "merge-blocked" },
      { workflow: "release", status: "mystery" },
      { outcome: "mystery" },
      "text",
      7,
    ] as WorkflowRun["result"][]) {
      expect(workflowRunOutcome(withResult({ workflow: "release" }, result))).toBeNull();
    }
    const plain = withResult({ workflow: "release" }, { status: "merge-blocked" });
    expect(workflowRunState(nodeOf(plain))).toEqual({ word: "Done", tone: "done" });
    expect(workflowRunNow(nodeOf(plain))).toBe("status: merge-blocked");
  });
});

describe("workflowDisplayRun", () => {
  const listed = run("r", {
    status: "completed",
    endedAt: at(5),
    updatedAt: at(5),
    result: { workflow: "upstream-port" },
  });
  const stale = run("r", {
    status: "waiting",
    detail: "agent correct-dsh-r1",
    updatedAt: at(4),
  });
  const full = run("r", {
    status: "completed",
    endedAt: at(5),
    updatedAt: at(5),
    result: { workflow: "upstream-port", outcome: "success", reason: "done" },
  });

  it("keeps the listed terminal row over missing, mismatched or stale detail", () => {
    for (const detail of [
      null,
      undefined,
      stale,
      run("other", { status: "completed", endedAt: at(9), updatedAt: at(9) }),
      run("r", { status: "completed", updatedAt: at(4) }),
    ]) {
      expect(workflowDisplayRun(listed, detail)).toBe(listed);
    }
  });

  it("takes matching fresh and equally fresh full detail", () => {
    expect(workflowDisplayRun(listed, full)).toBe(full);
    const newer = run("r", {
      status: "completed",
      endedAt: at(6),
      updatedAt: at(6),
      result: { workflow: "upstream-port", outcome: "partial", reason: "later" },
    });
    expect(workflowDisplayRun(listed, newer)).toBe(newer);
    const running = run("r", { detail: "agent work", updatedAt: at(6) });
    expect(workflowDisplayRun(run("r", { detail: "queue pool", updatedAt: at(5) }), running)).toBe(
      running,
    );
  });

  it("never regresses a terminal listed row to a nonterminal detail", () => {
    const later = run("r", {
      status: "waiting",
      detail: "agent correct-dsh-r1",
      updatedAt: at(6),
    });
    expect(workflowDisplayRun(listed, later)).toBe(listed);
    expect(workflowDisplayRun(run("r", { status: "waiting", updatedAt: at(5) }), later)).toBe(
      later,
    );
  });

  it("compares updatedAt as instants, not strings", () => {
    const local = run("r", { status: "completed", updatedAt: "2026-11-01T08:00:00+08:00" });
    const utc = run("r", { status: "completed", updatedAt: at(0) });
    expect(workflowDisplayRun(local, utc)).toBe(utc);
    const earlier = run("r", { status: "completed", updatedAt: "2026-10-31T23:00:00Z" });
    expect(workflowDisplayRun(local, earlier)).toBe(local);
  });
});
