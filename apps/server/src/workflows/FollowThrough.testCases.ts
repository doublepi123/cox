import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { checkOutput, outputRequestProblem } from "../orchestration-v2/runOutput.ts";
import { deliveryTraces } from "./specs/tla/FollowThrough.tla.ts";
import { type AgentResult, WorkflowAgents } from "./WorkflowAgents.ts";
import { jsonText, type WorkflowRun, type WorkflowStep } from "./WorkflowStore.ts";

type Provider = WorkflowAgents["Service"];
type Call = Parameters<Provider["start"]>[0];
type Delivery = WorkflowRun & { readonly steps: readonly WorkflowStep[] };

export const ownerInput = {
  projectId: "demo",
  taskId: "7ae88eca-fb84-438c-9f56-50739a06fea8",
  title: "Finish both batches",
  brief: "Apply both batches and validate the result.",
  mode: "sequence",
  participants: [
    {
      id: "7ae88eca-fb84-438c-9f56-50739a06fea1",
      name: "Engineer",
      model: { instanceId: "codex", model: "pinned" },
      runtimeMode: "auto",
      worktree: false,
      concurrency: 1,
      skills: [],
      role: "Implement and test",
      assignment: "",
    },
  ],
  lead: null,
  followThrough: { maxTurns: 6 },
};

export const batchOne = {
  status: "progress",
  report: "First batch verified",
  checkpoint: "batch-1",
  evidence: "Six changes tested",
  remaining: ["Apply the second batch"],
};
export const delivered = {
  status: "completed",
  report: "Both batches verified",
  checkpoint: "batch-2",
  evidence: "Second batch and regression checks passed",
  remaining: [],
};
export const verified = { verdict: "pass", evidence: "Checked both patches and their tests" };

function fixture(responses: ReadonlyArray<Partial<AgentResult>>) {
  const calls: Call[] = [];
  const provider = WorkflowAgents.of({
    start: Effect.fn("owner.start")((input) =>
      Effect.sync(() => {
        calls.push(input);
        return { threadId: input.thread ?? `t-${calls.length}`, turnId: String(calls.length) };
      }),
    ),
    result: Effect.fn("owner.result")(({ turnId }) =>
      Effect.succeed<AgentResult>({
        ending: "completed" as const,
        detail: "",
        reply: "First batch done",
        ...responses[Number(turnId) - 1],
      }),
    ),
    interrupt: Effect.fn("owner.interrupt")(() => Effect.succeed("ended" as const)),
  });
  return { calls, provider };
}

export function followThroughCases(
  run: (input: unknown, provider: Provider) => Effect.Effect<Delivery>,
) {
  for (const maxTurns of [2, 3, 4]) {
    for (const trace of deliveryTraces(maxTurns)) {
      const actions = trace.map((step) => step.action).join(" → ");
      it.effect(`follow-through with ${maxTurns} turns: ${actions}`, () =>
        Effect.gen(function* () {
          const { provider, calls } = fixture(
            trace.map((step, i) => {
              if (step.by === "verify")
                return {
                  output: {
                    verdict: step.action === "refused" ? "blocked" : step.action,
                    evidence: `Review ${i}`,
                  },
                };
              if (step.action === "missing") return {};
              return {
                output: {
                  ...(step.action === "complete" ? delivered : batchOne),
                  ...(step.action === "blocked" ? { status: "blocked" } : {}),
                  checkpoint: `batch-${i}`,
                  evidence: `Checked batch ${i}`,
                },
              };
            }),
          );
          const end = yield* run({ ...ownerInput, followThrough: { maxTurns } }, provider);
          assert.deepStrictEqual(
            calls.map((call) => [call.origin.step, call.thread]),
            trace.map(({ by }, i) => [`${by}-${i + 1}`, i && by === "owner" ? "t-1" : undefined]),
            end.detail ?? actions,
          );
          assert.equal(new Set(calls.map((call) => call.key)).size, trace.length);
          const passed = trace.at(-1)?.action === "pass";
          assert.equal(end.status, passed ? "completed" : "stopped", end.detail ?? actions);
          assert.equal(end.result !== null, passed);
        }),
      );
    }
  }
  it.effect(
    "follow-through accepts a strict final JSON receipt without a redundant paid turn",
    () =>
      Effect.gen(function* () {
        const { provider, calls } = fixture([
          { reply: jsonText(batchOne) },
          { reply: jsonText(delivered) },
          { reply: jsonText(verified) },
        ]);
        const end = yield* run(ownerInput, provider);
        assert.equal(end.status, "completed", end.detail ?? "");
        assert.deepStrictEqual(
          calls.map((c) => c.thread),
          [undefined, "t-1", undefined],
        );
        assert.deepEqual(end.steps.find((s) => s.name === "owner-1")?.result, batchOne);
      }),
  );
  it.effect(
    "follow-through does not accept quoted JSON, extra authority, or a conflicting tool result",
    () =>
      Effect.gen(function* () {
        for (const answer of [
          { reply: `Example: ${jsonText(delivered)}` },
          { reply: jsonText({ ...delivered, approval: true }) },
          { reply: jsonText(delivered), output: { status: "blocked" } },
        ]) {
          const { provider, calls } = fixture([answer, { output: verified }]);
          const end = yield* run(ownerInput, provider);
          assert.equal(end.status, "stopped");
          assert.isFalse(calls.some((c) => c.origin.step.startsWith("verify-")));
        }
      }),
  );
  it.effect(
    "follow-through keeps unfinished batches in the same thread until independently checked",
    () =>
      Effect.gen(function* () {
        const { provider, calls } = fixture([
          { output: batchOne },
          { output: delivered },
          { output: verified },
        ]);
        const end = yield* run(ownerInput, provider);
        assert.equal(end.status, "completed", end.detail ?? "");
        assert.lengthOf(calls, 3);
        assert.isTrue(calls.every((c) => c.managedTeam && c.outputSchema));
        for (const [index, call] of calls.entries()) {
          const schema = call.outputSchema;
          if (!schema) throw new Error("Missing output schema");
          assert.isNull(outputRequestProblem(schema, { text: call.prompt }));
          const valid = index === 2 ? verified : delivered;
          assert.isTrue(Result.isSuccess(yield* checkOutput(schema, jsonText(valid))));
          assert.isTrue(
            Result.isFailure(yield* checkOutput(schema, jsonText({ ...valid, approve: true }))),
          );
        }
        assert.equal(calls[1]?.thread, "t-1");
        assert.isUndefined(calls[1]?.launch);
        assert.include(calls[1]?.prompt ?? "", batchOne.remaining[0] ?? "");
        assert.isUndefined(calls[2]?.thread);
        assert.equal(calls[2]?.launch?.runtimeMode, "approval-required");
        assert.equal(calls[2]?.launch?.interactionMode, "plan");
        assert.include(calls[2]?.prompt ?? "", batchOne.evidence);
        const review = calls[2]?.prompt ?? "";
        for (const step of end.steps.filter((s) => s.kind === "agent" && s.threadId === "t-1")) {
          assert.isString(step.messageId);
          assert.isString(step.endedAt);
          assert.include(review, step.messageId ?? "");
          assert.include(review, step.endedAt ?? "");
        }
        assert.include(String(end.result), verified.evidence);
        assert.include(String(end.result), delivered.report);
      }),
  );
  it.effect(
    "follow-through asks for a missing receipt once rather than losing or redoing a batch",
    () =>
      Effect.gen(function* () {
        const { provider, calls } = fixture([
          {},
          { output: batchOne },
          { output: delivered },
          { output: verified },
        ]);
        const end = yield* run(ownerInput, provider);
        assert.equal(end.status, "completed", end.detail ?? "");
        assert.deepStrictEqual(
          calls.map((call) => call.thread),
          [undefined, "t-1", "t-1", undefined],
        );
      }),
  );
  it.effect(
    "follow-through returns only the verifier's gaps to the existing owner and checks again",
    () =>
      Effect.gen(function* () {
        const { provider, calls } = fixture([
          { output: delivered },
          { output: { verdict: "changes", evidence: "No verification of the third case" } },
          { output: { ...delivered, checkpoint: "repair", evidence: "Tested all three cases" } },
          { output: verified },
        ]);
        const end = yield* run(ownerInput, provider);
        assert.equal(end.status, "completed", end.detail ?? "");
        assert.lengthOf(calls, 4);
        assert.equal(calls[2]?.thread, "t-1");
        assert.include(calls[2]?.prompt ?? "", "third case");
      }),
  );
  const refusals: readonly [string, readonly Partial<AgentResult>[], number][] = [
    ["cancelled", [{ ending: "stopped", detail: "user stopped" }], 6],
    ["lost", [{ ending: "unreadable", detail: "unavailable" }], 6],
    ["quota", [{ ending: "failed", usageLimited: true, detail: "quota" }], 6],
    ["blocked", [{ output: { ...batchOne, status: "blocked" } }], 6],
    ["empty", [{}, {}], 6],
    [
      "cycle",
      [
        { output: batchOne },
        { output: { ...batchOne, checkpoint: "batch-2", evidence: "Second batch tested" } },
        { output: batchOne },
      ],
      6,
    ],
    ["budget", [{ output: batchOne }, { output: delivered }], 2],
    ["unfinished", [{ output: { ...batchOne, status: "completed" } }, { output: batchOne }], 6],
    ["no review proof", [{ output: delivered }, { output: { verdict: "pass", evidence: " " } }], 2],
  ];
  for (const [name, responses, maxTurns] of refusals) {
    it.effect(`follow-through never declares success or spends another turn after ${name}`, () =>
      Effect.gen(function* () {
        const { provider, calls } = fixture(responses);
        const end = yield* run({ ...ownerInput, followThrough: { maxTurns } }, provider);
        assert.equal(end.status, "stopped", end.detail ?? "");
        assert.isNotEmpty(end.detail);
        assert.isNull(end.result);
        assert.isAtMost(calls.length, responses.length);
      }),
    );
  }
}
