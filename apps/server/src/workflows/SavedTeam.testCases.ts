import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type AgentResult, WorkflowAgentError, WorkflowAgents } from "./WorkflowAgents.ts";
import type { WorkflowRun, WorkflowStep } from "./WorkflowStore.ts";

type Provider = WorkflowAgents["Service"];
type Call = Parameters<Provider["start"]>[0];
const role = (specialty: string, i: number) => ({
  id: `7ae88eca-fb84-438c-9f56-50739a06fea${i}`,
  specialty,
  name: specialty,
  model: { instanceId: "codex", model: "primary" },
  runtimeMode: "approval-required",
  worktree: false,
  concurrency: 2,
  skills: [],
  role: specialty,
  assignment: `Do ${specialty}`,
});
const lead = role("orchestrator", 1);
const reader = role("explorer", 2);
const editor = role("engineer", 3);
const reviewer = role("qa", 4);
const input = (
  participants = [reader, editor, reviewer],
  strategy = "adaptive",
  maxSteps = 12,
) => ({
  projectId: "demo",
  taskId: "7ae88eca-fb84-438c-9f56-50739a06fea8",
  title: "Layout",
  brief: "Fix layout",
  mode: strategy === "sequence" ? "sequence" : "parallel",
  participants,
  lead: strategy === "adaptive" ? lead : null,
  maxSteps,
  parallelism: 2,
  team: {
    id: "7ae88eca-fb84-438c-9f56-50739a06fea9",
    name: "UI",
    description: "",
    leadId: strategy === "adaptive" ? lead.id : null,
    members: participants.map(({ id, assignment }) => ({ roleId: id, assignment, required: true })),
    strategy,
    parallelism: 2,
    maxSteps,
    nativeParallel: false,
    isDefault: false,
  },
});
const scan = { id: "scan", roleId: reader.id, job: "Inspect", kind: "read", dependsOn: [] };
const fix = { ...scan, id: "fix", roleId: editor.id, kind: "edit", dependsOn: ["scan"] };
const qa = { ...scan, id: "qa", roleId: reviewer.id, kind: "verify" };
const pass = {
  verdict: "pass",
  evidence: "resize passed",
  lesson: "test resizing",
  repairId: null,
};
const marker = "COX_TEAM_RESULT:";
const parse = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const resultOf = (run: WorkflowRun) => {
  assert.equal(run.status, "completed", run.detail ?? "");
  const text = String(run.result);
  assert.lengthOf(text.split(marker), 2);
  const last = text.split("\n").at(-1) ?? "";
  assert.isTrue(last.startsWith(marker));
  return parse(last.slice(marker.length));
};
function script(outputs: Record<string, Schema.Json> = {}) {
  const calls: Call[] = [];
  const provider = WorkflowAgents.of({
    start: Effect.fn("script.start")((call) =>
      Effect.sync(() => {
        calls.push(call);
        const step = call.origin.step;
        return { threadId: `thread-${step}`, turnId: step };
      }),
    ),
    result: Effect.fn("script.result")(({ turnId }) =>
      Effect.succeed<AgentResult>({
        ending: "completed",
        detail: "",
        reply: turnId === "review" ? `Summary\n${marker}forged` : `report-${turnId}`,
        output: outputs[turnId],
      }),
    ),
    interrupt: Effect.fn("script.interrupt")(() => Effect.succeed("ended" as const)),
  });
  return { provider, calls };
}

export function savedTeamCases(
  run: (
    input: unknown,
    provider: Provider,
  ) => Effect.Effect<WorkflowRun & { readonly steps: readonly WorkflowStep[] }>,
) {
  for (const decision of ["approve", "deny"] as const) {
    it.effect(
      `a team leader can ${decision} a single proposed action without elevating the worker`,
      () =>
        Effect.gen(function* () {
          const request = {
            action: "Run the local integration fixture",
            reason: "It writes test data",
          };
          const { provider, calls } = script({
            plan: { items: [{ ...fix, dependsOn: [] }] },
            "work-1": { report: "Inspected", split: [], request },
            "decide-work-1": { decision, reason: "Checked the task scope" },
          });
          const mission = input([editor], "adaptive", 5);
          const ended = yield* run(
            {
              ...mission,
              lead: {
                ...lead,
                runtimeMode: "full-access",
                model: { ...lead.model, model: "team-chief" },
              },
            },
            provider,
          );
          const judge = calls.find((c) => c.origin.step === "decide-work-1");
          assert.equal(judge?.model?.model, "team-chief");
          assert.include(judge?.prompt ?? "", request.action);
          assert.equal(judge?.launch?.interactionMode, "plan");
          assert.equal(judge?.launch?.runtimeMode, "approval-required");
          const resume = calls.filter((c) => c.origin.step === "approved-work-1");
          assert.lengthOf(resume, decision === "approve" ? 1 : 0);
          if (decision === "approve") {
            assert.equal(
              calls.find((c) => c.origin.step === "work-1")?.launch?.runtimeMode,
              editor.runtimeMode,
            );
            assert.equal(resume[0]?.thread, "thread-work-1");
            assert.isUndefined(resume[0]?.launch);
            assert.include(resume[0]?.prompt ?? "", request.action);
            assert.equal(ended.status, "completed");
          } else {
            assert.equal(ended.status, "stopped");
          }
          assert.isAtMost(calls.length, 5);
        }),
    );
  }

  it.effect("a missing or malformed leader answer cannot resume a worker", () =>
    Effect.gen(function* () {
      const { provider, calls } = script({
        plan: { items: [scan] },
        "work-1": {
          report: "Pending",
          split: [],
          request: { action: "Inspect", reason: "Check scope" },
        },
        "decide-work-1": { decision: "yes" },
      });
      const ended = yield* run(input([reader], "adaptive", 5), provider);
      assert.equal(ended.status, "stopped");
      assert.deepEqual(
        calls.map((c) => c.origin.step),
        ["plan", "work-1", "decide-work-1"],
      );
    }),
  );

  it.effect("sends a recheck proposal to the lead and preserves the independent rejection", () =>
    Effect.gen(function* () {
      const changes = { ...pass, verdict: "changes", repairId: "fix" };
      const request = { action: "Check the isolated fixture", reason: "Missing proof" };
      const { provider, calls } = script({
        plan: { items: [{ ...fix, dependsOn: [] }, qa] },
        "work-1": { report: "Candidate", split: [] },
        "work-2": changes,
        "redo-work-2": { ...changes, request },
        "decide-redo-work-2": { decision: "approve", reason: "Within scope" },
        "approved-redo-work-2": changes,
      });
      const ended = yield* run(input([editor, reviewer], "adaptive", 8), provider);
      assert.deepInclude(resultOf(ended), { accepted: false, rework: 1 });
      assert.deepEqual(
        calls.slice(-3).map((call) => call.origin.step),
        ["decide-redo-work-2", "approved-redo-work-2", "review"],
      );
      assert.equal(calls.at(-2)?.thread, "thread-redo-work-2");
      assert.lengthOf(calls, 8);
    }),
  );

  it.effect("a requested decision never consumes the call reserved for final review", () =>
    Effect.gen(function* () {
      const { provider, calls } = script({
        plan: { items: [scan] },
        "work-1": {
          report: "Inspected",
          split: [],
          request: { action: "Start fixture", reason: "Temporary state" },
        },
      });
      const ended = yield* run(input([reader], "adaptive", 4), provider);
      assert.equal(ended.status, "stopped");
      assert.lengthOf(calls, 2);
    }),
  );

  it.effect("structured action proposals cannot introduce extra jobs into a fixed team", () =>
    Effect.gen(function* () {
      const data = input([editor], "sequence", 6);
      const { provider, calls } = script({
        "work-1": { report: "Pending", split: ["Unplanned job"] },
      });
      const ended = yield* run(
        { ...data, lead, team: { ...data.team, leadId: lead.id } },
        provider,
      );
      assert.equal(ended.status, "stopped");
      assert.include(ended.detail ?? "", "Split exceeds step allocation");
      assert.deepEqual(
        calls.map((call) => call.origin.step),
        ["plan", "work-1"],
      );
    }),
  );

  it.effect("saved team consultation downgrades editors and never repairs or delegates", () =>
    Effect.gen(function* () {
      const data = input([{ ...editor, runtimeMode: "full-access" }, reviewer], "parallel");
      const { provider, calls } = script({
        "work-2": { ...pass, verdict: "changes", repairId: "item-1" },
      });
      const ended = yield* run(
        { ...data, consultation: true, team: { ...data.team, nativeParallel: true } },
        provider,
      );
      assert.deepInclude(resultOf(ended), { accepted: null, rework: 0 });
      assert.lengthOf(calls, 2);
      assert.include(calls[0]!.prompt, "item-1 (read)");
      for (const call of calls) {
        assert.equal(call.launch?.runtimeMode, "approval-required");
        assert.equal(call.launch?.interactionMode, "plan");
        assert.include(call.prompt, "Read-only consultation");
        assert.include(call.prompt, "Do not start more agents.");
        assert.notInclude(call.prompt, "Edit only");
      }
    }),
  );

  it.effect("saved team consultation refuses an edit in an adaptive plan before work", () =>
    Effect.gen(function* () {
      const { provider, calls } = script({ plan: { items: [scan, fix, qa] } });
      const ended = yield* run({ ...input(), consultation: true }, provider);
      assert.equal(ended.status, "stopped");
      assert.include(ended.detail ?? "", "cannot include edits");
      assert.lengthOf(calls, 1);
      assert.equal(calls[0]!.launch?.interactionMode, "plan");
    }),
  );

  it.effect("a single role consultation cannot automatically retry a failed turn", () =>
    Effect.gen(function* () {
      const data = input([editor], "sequence");
      const { provider, calls } = script();
      const ended = yield* run(
        {
          projectId: data.projectId,
          taskId: data.taskId,
          title: data.title,
          brief: data.brief,
          mode: data.mode,
          consultation: true,
          participants: [{ ...editor, runtimeMode: "auto", worktree: true }],
          lead: null,
        },
        {
          ...provider,
          result: () => Effect.succeed({ ending: "failed", detail: "failed", reply: "" }),
        },
      );
      assert.equal(ended.status, "paused");
      assert.lengthOf(calls, 1);
      assert.isTrue(calls[0]!.managedTeam);
      assert.deepEqual(calls[0]!.launch, {
        runtimeMode: "approval-required",
        interactionMode: "plan",
        workspace: { type: "worktree", baseRef: "HEAD" },
      });
    }),
  );

  it.effect("saved team joins parallel reads and splits, then retries one edit", () =>
    Effect.gen(function* () {
      const { provider, calls } = script({
        plan: { items: [scan, { ...scan, id: "other" }, fix, qa] },
        "work-1": { report: "first", split: ["Inspect mobile"] },
        "work-2": { report: "unrelated", split: [] },
        "work-5": { report: "mobile findings", split: [] },
        "work-3": { report: "changed layout", split: [] },
        "work-4": { ...pass, verdict: "changes", repairId: "fix", evidence: "overflow" },
        "redo-work-4": pass,
      });
      const ready = yield* Deferred.make<void>();
      const data = input();
      const ended = yield* run(
        { ...data, experience: "old lesson", team: { ...data.team, nativeParallel: true } },
        {
          ...provider,
          result: Effect.fnUntraced(function* (turn) {
            if (turn.turnId === "work-1") yield* Deferred.await(ready);
            if (turn.turnId === "work-2") yield* Deferred.succeed(ready, undefined);
            return yield* provider.result(turn);
          }),
        },
      );
      assert.deepInclude(resultOf(ended), {
        accepted: true,
        rework: 1,
        recipe: "team",
        evidence: pass.evidence,
        lesson: pass.lesson,
        taskId: data.taskId,
        projectId: data.projectId,
      });
      const prompt = (name: string) =>
        calls.find((call) => call.origin.step === name)?.prompt ?? "";
      assert.include(prompt("plan"), "old lesson");
      assert.include(prompt("work-1"), "native parallel helpers");
      assert.include(prompt("work-5"), "first");
      assert.include(prompt("work-3"), "mobile findings");
      assert.notInclude(prompt("work-3"), "unrelated");
      assert.include(prompt("work-3"), "Do not start more agents");
      assert.include(prompt("redo-work-3"), "overflow");
      assert.include(prompt("redo-work-4"), "report-redo-work-3");
      assert.deepEqual(ended.steps.find((step) => step.name === "redo-work-4")?.result, pass);
      assert.lengthOf(calls, 9);
    }),
  );

  for (const [problem, items] of Object.entries({
    outsider: [scan, fix, qa, { ...scan, id: "x", roleId: lead.id }],
    missing: [scan, fix],
    duplicate: [scan, scan, fix, qa],
    cycle: [{ ...scan, dependsOn: ["fix"] }, fix, qa],
    elevation: [{ ...scan, kind: "edit" }, fix, qa],
    overrun: [scan, fix, qa, { ...scan, id: "x" }],
  })) {
    it.effect(`saved team refuses ${problem} before work`, () =>
      Effect.gen(function* () {
        const { provider, calls } = script({ plan: { items } });
        const ended = yield* run(input(undefined, "adaptive", 5), provider);
        assert.equal(ended.status, "stopped");
        assert.lengthOf(calls, 1);
      }),
    );
  }

  it.effect("saved team reserves verification and synthesis before accepting a split", () =>
    Effect.gen(function* () {
      const { provider, calls } = script({
        plan: { items: [scan, fix, qa] },
        "work-1": { report: "scan", split: ["one", "two"] },
      });
      const ended = yield* run(input(undefined, "adaptive", 6), provider);
      assert.equal(ended.status, "stopped");
      assert.lengthOf(calls, 2);
    }),
  );

  it.effect("saved team fixed sequence passes evidence without a lead or native delegation", () =>
    Effect.gen(function* () {
      const { provider, calls } = script({ "work-3": pass });
      const ended = yield* run(input(undefined, "sequence"), provider);
      assert.deepInclude(resultOf(ended), { accepted: true });
      assert.include(calls[0]?.prompt ?? "", "Do not start more agents");
      assert.include(calls[1]?.prompt ?? "", "report-work-1");
      assert.lengthOf(calls, 3);
    }),
  );

  it.effect("saved team serializes edits in the shared checkout", () =>
    Effect.gen(function* () {
      const { provider, calls } = script({ "work-3": pass });
      let endedFirst = false;
      const ended = yield* run(input([editor, role("designer", 5), reviewer], "parallel"), {
        ...provider,
        start: (call) => {
          if (call.origin.step === "work-2") assert.isTrue(endedFirst);
          return provider.start(call);
        },
        result: (turn) => {
          if (turn.turnId === "work-1") endedFirst = true;
          return provider.result(turn);
        },
      });
      assert.deepInclude(resultOf(ended), { accepted: true });
      assert.equal(calls[1]?.launch?.workspace?.type, "root");
    }),
  );

  for (const scenario of ["same role", "different roles", "mixed checkout"]) {
    it.effect(`saved team overlaps independent worktree edits: ${scenario}`, () =>
      Effect.gen(function* () {
        const first = { ...editor, worktree: scenario !== "mixed checkout" };
        const second =
          scenario === "same role" ? first : { ...role("designer", 5), worktree: true };
        const members = first === second ? [first, reviewer] : [first, second, reviewer];
        const edit = { ...fix, dependsOn: [] };
        const { provider, calls } = script({
          plan: { items: [edit, { ...edit, id: "design", roleId: second.id }, qa] },
          "work-3": pass,
        });
        const ready = yield* Deferred.make<void>();
        const ended = yield* run(input(members, "adaptive", 5), {
          ...provider,
          result: Effect.fnUntraced(function* (turn) {
            if (turn.turnId === "work-1") yield* Deferred.await(ready);
            if (turn.turnId === "work-2") yield* Deferred.succeed(ready, undefined);
            return yield* provider.result(turn);
          }),
        });
        assert.deepInclude(resultOf(ended), { accepted: false, rework: 0 });
        const summary = String(ended.result).split(marker)[0] ?? "";
        assert.include(summary, "not merged");
        assert.include(summary, "design: step work-2, thread thread-work-2");
        assert.equal(summary.includes("fix: step work-1, thread thread-work-1"), first.worktree);
        const edits = calls.filter((call) => ["work-1", "work-2"].includes(call.origin.step));
        assert.lengthOf(edits, 2);
        assert.notEqual(edits[0]?.key, edits[1]?.key);
        for (const call of edits) {
          const expected = call.origin.step === "work-1" && !first.worktree ? "root" : "worktree";
          assert.equal(call.launch?.workspace?.type, expected);
        }
        assert.include(calls.at(-1)?.prompt ?? "", "manual integration order");
        assert.include(calls.at(-1)?.prompt ?? "", "Do not merge");
        assert.lengthOf(calls, 5);
      }),
    );
  }

  it.effect("saved team budgets fallback and split before repeated single-slot checks", () =>
    Effect.gen(function* () {
      const backup = {
        ...role("oracle", 5),
        fallbacks: [{ instanceId: "codex", model: "backup" }],
      };
      const data = input([reader, backup, { ...reviewer, concurrency: 1 }], "adaptive", 8);
      const { provider, calls } = script({
        plan: {
          items: [scan, { ...scan, roleId: backup.id, id: "second" }, qa, { ...qa, id: "again" }],
        },
        "work-1": { report: "first", split: ["Check mobile"] },
        "work-3": { ...pass, evidence: "first independent verdict" },
        "work-4": pass,
      });
      let checked = false;
      const ended = yield* run(data, {
        ...provider,
        start: Effect.fnUntraced(function* (call) {
          const turn = yield* provider.start(call);
          if (call.origin.step === "work-2") {
            return yield* new WorkflowAgentError({ reason: "Model unavailable" });
          }
          if (call.origin.step === "work-4") assert.isTrue(checked);
          return turn;
        }),
        result: (turn) => {
          if (turn.turnId === "work-3") checked = true;
          return provider.result(turn);
        },
      });
      assert.deepInclude(resultOf(ended), { accepted: true });
      assert.lengthOf(calls, 8);
      const check = calls.find((call) => call.origin.step === "work-4");
      assert.include(check?.prompt ?? "", "report-work-5");
      assert.include(check?.prompt ?? "", "report-work-2-alt-1");
      assert.notInclude(check?.prompt ?? "", "first independent verdict");
      assert.equal(calls.at(-1)?.origin.step, "review");
    }),
  );

  it.effect("saved team shares cost checks with fallback and suppresses native helpers", () =>
    Effect.gen(function* () {
      const { provider, calls } = script();
      const fallback = { ...reader, fallbacks: [{ instanceId: "codex", model: "backup" }] };
      const data = input([fallback], "parallel");
      let checks = 0;
      const ended = yield* run(
        { ...data, maxCostUsd: 1, team: { ...data.team, maxCostUsd: 1, nativeParallel: true } },
        {
          ...provider,
          checkTeamBudget: () => Effect.sync(() => ++checks === 1),
          start: (call) =>
            Effect.andThen(
              provider.start(call),
              Effect.fail(new WorkflowAgentError({ reason: "Model unavailable" })),
            ),
        },
      );
      assert.equal(ended.status, "stopped");
      assert.equal(checks, 2);
      assert.lengthOf(calls, 1);
      assert.include(calls[0]?.prompt ?? "", "Do not start more agents");
    }),
  );

  it.effect("saved team cannot verify root edits from an unrelated worktree", () =>
    Effect.gen(function* () {
      const { provider } = script({ "work-2": pass });
      const ended = yield* run(
        input([editor, { ...reviewer, worktree: true }], "sequence"),
        provider,
      );
      assert.deepInclude(resultOf(ended), { accepted: false });
      assert.include(String(ended.result), "separate worktree");
    }),
  );
}
