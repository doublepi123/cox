import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { OmpSubagents } from "./subagents.ts";
import { ompRecord } from "./framing.ts";

describe("OMP native subagents", () => {
  it("keeps partial progress without assigning a thinking level from a model name", () => {
    const agents = new OmpSubagents();
    const child = { id: "analysis", agent: "worker" };
    agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    const update = (progress: Record<string, unknown>, at: number) =>
      agents.observe(
        { type: "subagent_progress", payload: { progress: { ...child, ...progress } } },
        at,
      );
    update(
      {
        resolvedModelIdentity: "router/model:high",
        resolvedModel: "router/model:high:max",
        tokens: 0,
        cost: 0,
        contextTokens: -1,
        requests: 3,
        toolCount: 1,
        completionPercent: 150,
        currentTool: "read",
        currentToolIntent: "Inspect config",
        recentTools: [{ tool: "search", args: "private argument", isError: true }],
      },
      2,
    );
    const running = agents.snapshot("/parent");
    expect(running.details).toMatchObject({
      results: [
        {
          model: "router/model:high",
          execution: {
            usage: { workTokens: 0, costUsd: 0, requests: 3, toolUses: 1 },
            currentTool: "read · Inspect config",
            recentActivity: [{ summary: "search", isError: true }],
          },
        },
      ],
    });
    expect(JSON.stringify(running)).not.toMatch(
      /thinkingLevel|contextTokens|completionPercent|private argument/,
    );
    update({ resolvedThinkingLevel: "off", stage: "Checking config" }, 3);
    const updated = agents.snapshot("/parent");
    expect(updated.details).toMatchObject({
      results: [
        {
          model: "router/model:high",
          progress: "Checking config",
          execution: { thinkingLevel: "off", usage: { requests: 3 } },
        },
      ],
    });
    expect(JSON.stringify(updated)).not.toContain("currentTool");
    update({ resolvedModel: "old/provider:high", resolvedModelIsFallback: true }, 4);
    const fallback = agents.snapshot("/parent");
    expect(fallback.details).toMatchObject({
      results: [{ model: "old/provider:high", execution: { isFallback: true } }],
    });
    expect(JSON.stringify(fallback)).not.toContain("thinkingLevel");
  });

  it("reports the task description", () => {
    const agents = new OmpSubagents();
    agents.observe(
      {
        type: "subagent_lifecycle",
        payload: {
          id: "KnowledgeRpc",
          agent: "task",
          description: " Define knowledge RPC ",
          status: "started",
        },
      },
      1,
    );
    expect(agents.snapshot("/parent").details).toMatchObject({
      results: [{ agent: "task", description: "Define knowledge RPC" }],
    });
  });

  it.effect(
    "uses session entries and assistant messages without charging live messages twice",
    () =>
      Effect.gen(function* () {
        const agents = new OmpSubagents();
        const child = { id: "audit", agent: "worker", sessionFile: "/audit" };
        agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
        const first = {
          role: "assistant",
          provider: "native",
          model: "review:large",
          content: [
            { type: "thinking", text: "hidden" },
            { type: "text", text: "Checking" },
          ],
          usage: { input: 7, cacheRead: 10, output: 2, totalTokens: 19, cost: { total: 0.25 } },
        };
        agents.observe(
          {
            type: "subagent_event",
            payload: { id: child.id, event: { type: "message_end", message: first } },
          },
          2,
        );
        expect(agents.snapshot("/parent").details).toMatchObject({
          results: [
            {
              model: "native/review:large",
              execution: { usage: { inputTokens: 7, outputTokens: 2, totalTokens: 19 } },
            },
          ],
        });
        const second = [
          { role: "toolResult", toolName: "grep", content: "done", usage: { totalTokens: 999 } },
          {
            role: "assistant",
            content: "Complete",
            usage: { input: 6, cacheWrite: 3, output: 3, reasoningTokens: 1, totalTokens: 12 },
          },
        ];
        yield* agents.refresh((record) => {
          if (record.type === "get_subagents")
            return Effect.succeed({ subagents: [{ ...child, status: "running" }] });
          return Effect.succeed({
            sessionFile: child.sessionFile,
            fromByte: record.fromByte,
            nextByte: record.fromByte === 0 ? 10 : 20,
            reset: false,
            entries:
              record.fromByte === 0
                ? [
                    { type: "thinking_level_change", thinkingLevel: "medium" },
                    { type: "message", message: first },
                  ]
                : [],
            messages: record.fromByte === 0 ? [first] : record.fromByte === 10 ? second : [],
          });
        });
        const snapshot = agents.snapshot("/parent");
        expect(snapshot.details).toMatchObject({
          results: [
            {
              model: "native/review:large",
              execution: {
                thinkingLevel: "medium",
                recentActivity: [{ summary: "grep" }],
                usage: {
                  inputTokens: 13,
                  cachedInputTokens: 10,
                  cacheWriteTokens: 3,
                  outputTokens: 5,
                  totalTokens: 31,
                  reasoningOutputTokens: 1,
                  costUsd: 0.25,
                },
              },
            },
          ],
        });
        expect(JSON.stringify(snapshot)).not.toContain("hidden");
      }),
  );

  it.effect("discards old counters and model changes on a reset transcript", () =>
    Effect.gen(function* () {
      const agents = new OmpSubagents();
      const child = { id: "reader", agent: "worker", sessionFile: "/reader", status: "running" };
      agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
      agents.observe(
        {
          type: "subagent_event",
          payload: {
            id: child.id,
            event: { type: "message_end", message: { role: "assistant", usage: { output: 12 } } },
          },
        },
        2,
      );
      for (const reset of [false, true]) {
        yield* agents.refresh((record) => {
          if (record.type === "get_subagents") return Effect.succeed({ subagents: [child] });
          const nextByte = reset ? 5 : 10;
          return Effect.succeed({
            sessionFile: child.sessionFile,
            reset: reset && record.fromByte === 10,
            fromByte: reset && record.fromByte === 10 ? 0 : record.fromByte,
            nextByte,
            entries: reset ? [] : [{ type: "model_change", model: "local/before" }],
            messages:
              record.fromByte === nextByte
                ? []
                : [{ role: "assistant", usage: { output: reset ? 1 : 12 } }],
          });
        });
        const snapshot = agents.snapshot("/parent");
        expect(snapshot.details).toMatchObject({
          results: [{ execution: { usage: { outputTokens: reset ? 1 : 12 } } }],
        });
        expect(JSON.stringify(snapshot).includes("local/before")).toBe(!reset);
      }
    }),
  );

  it.effect("retains a terminal child and pages its native transcript under the parent", () =>
    Effect.gen(function* () {
      const agents = new OmpSubagents();
      agents.observe(
        {
          type: "subagent_lifecycle",
          payload: {
            id: "child-1",
            agent: "worker",
            index: 0,
            status: "started",
            sessionFile: "/child",
          },
        },
        1000,
      );
      agents.observe(
        {
          type: "subagent_event",
          payload: {
            id: "child-1",
            event: {
              type: "message_end",
              message: {
                role: "assistant",
                content: [{ type: "text", text: "Live answer" }],
              },
            },
          },
        },
        1500,
      );
      agents.observe(
        {
          type: "subagent_lifecycle",
          payload: {
            id: "child-1",
            agent: "worker",
            index: 0,
            status: "aborted",
            sessionFile: "/child",
          },
        },
        2000,
      );
      const cursors: unknown[] = [];
      yield* agents.refresh((record) =>
        Effect.sync(() => {
          if (record.type === "get_subagents") return { subagents: [] };
          cursors.push(record.fromByte);
          return record.fromByte === 0
            ? {
                sessionFile: "/child",
                fromByte: 0,
                nextByte: 100,
                reset: false,
                messages: [
                  { role: "assistant", content: [{ type: "text", text: "Native answer" }] },
                ],
              }
            : { sessionFile: "/child", fromByte: 100, nextByte: 100, reset: false, messages: [] };
        }),
      );
      assert.deepEqual(cursors, [0, 100]);
      expect(agents.snapshot("/parent").details).toMatchObject({
        results: [
          {
            nativeTaskId: "/parent/child-1",
            taskRef: "child-1",
            childSessionId: "/child",
            agent: "worker",
            task: "child-1",
            status: "cancelled",
            finished: true,
            stopReason: "aborted",
            messages: [{ role: "assistant", content: [{ type: "text", text: "Live answer" }] }],
            transcript: {
              entries: [{ index: 0, kind: "assistant", text: "Native answer" }],
              truncated: false,
            },
          },
        ],
      });
    }),
  );

  it.effect("serializes native times and preserves terminal status through stale snapshots", () =>
    Effect.gen(function* () {
      const agents = new OmpSubagents();
      agents.observe(
        {
          type: "subagent_lifecycle",
          payload: {
            id: "child-time",
            agent: "worker",
            index: 0,
            status: "started",
            sessionFile: "/child-time",
          },
        },
        Date.parse("2026-11-16T05:00:00.000Z"),
      );
      agents.observe(
        {
          type: "subagent_lifecycle",
          payload: {
            id: "child-time",
            agent: "worker",
            index: 0,
            status: "completed",
            sessionFile: "/child-time",
          },
        },
        Date.parse("2026-11-16T05:00:02.000Z"),
      );

      yield* agents.refresh((record) =>
        Effect.succeed(
          record.type === "get_subagents"
            ? {
                subagents: [
                  {
                    id: "child-time",
                    agent: "worker",
                    status: "completed",
                    sessionFile: "/child-time",
                    lastUpdate: Date.parse("2026-11-16T05:00:02.000Z"),
                  },
                ],
              }
            : {
                sessionFile: "/child-time",
                fromByte: record.fromByte,
                nextByte: record.fromByte,
                reset: false,
                messages: [],
              },
        ),
      );
      yield* agents.refresh((record) =>
        Effect.succeed(
          record.type === "get_subagents"
            ? {
                subagents: [
                  {
                    id: "child-time",
                    agent: "worker",
                    status: "running",
                    sessionFile: "/child-time",
                    lastUpdate: Date.parse("2026-11-16T05:00:01.000Z"),
                  },
                ],
              }
            : {
                sessionFile: "/child-time",
                fromByte: record.fromByte,
                nextByte: record.fromByte,
                reset: false,
                messages: [],
              },
        ),
      );
      expect(agents.snapshot("/native-parent").details).toMatchObject({
        results: [{ status: "completed", finished: true }],
      });
      const terminal = agents.snapshot("/native-parent");
      expect(terminal.details).toMatchObject({
        results: [
          {
            status: "completed",
            finished: true,
            startedAt: "2026-11-16T05:00:00.000Z",
            completedAt: "2026-11-16T05:00:02.000Z",
            updatedAt: "2026-11-16T05:00:02.000Z",
          },
        ],
      });
      agents.observe(
        {
          type: "subagent_lifecycle",
          payload: {
            id: "child-without-terminal-time",
            agent: "worker",
            index: 1,
            status: "started",
          },
        },
        Date.parse("2026-11-16T05:00:03.000Z"),
      );
      const adjacent = ompRecord(agents.snapshot("/native-parent").details).results;
      const running = Array.isArray(adjacent) ? adjacent[1] : undefined;
      expect(running).toMatchObject({
        startedAt: "2026-11-16T05:00:03.000Z",
        updatedAt: "2026-11-16T05:00:03.000Z",
      });
      expect(running).not.toHaveProperty("completedAt");
    }),
  );
});
