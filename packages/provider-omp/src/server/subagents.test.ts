import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { OmpSubagents } from "./subagents.ts";
import { ompRecord } from "./framing.ts";

function firstSubagent(agents: OmpSubagents) {
  const results = ompRecord(agents.snapshot("/parent").details).results;
  return ompRecord(Array.isArray(results) ? results[0] : undefined);
}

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
          {
            role: "toolResult",
            toolName: "grep",
            isError: true,
            content: "done",
            usage: { totalTokens: 999 },
          },
          {
            role: "assistant",
            content: "Complete",
            usage: { input: 6, cacheWrite: 3, output: 3, reasoningTokens: 1, totalTokens: 12 },
          },
        ];
        yield* agents.refresh((record) => {
          if (record.type === "get_subagents")
            return Effect.succeed({
              subagents: [{ ...child, status: "running", progress: { cost: 0 } }],
            });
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
                recentActivity: [{ summary: "grep", isError: true }],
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

  it("formats whitelisted tool objects from current, recent and streaming previews", () => {
    const cases = [
      ["read", "/home/user/project/auth.go", "path", "auth.go"],
      ["read", "src/auth.go:1-10", "path", "auth.go"],
      ["edit", "src/handler.go", "path", "handler.go"],
      ["write", "~/project/auth_test.go", "path", "auth_test.go"],
      ["grep", "readAuthCountries", "pattern", "readAuthCountries"],
      ["bash", "go test ./service/...", "command", "go test ./service/..."],
    ] as const;
    for (const [tool, args, argsKey, object] of cases) {
      const agents = new OmpSubagents();
      const child = { id: `object-${tool}`, agent: "worker" };
      agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
      const update = (progress: Record<string, unknown>, at: number) =>
        agents.observe(
          { type: "subagent_progress", payload: { progress: { ...child, ...progress } } },
          at,
        );
      update(
        {
          status: "running",
          currentTool: tool,
          currentToolIntent: "Keep intent",
          currentToolArgs: args,
          currentToolArgsKey: argsKey,
          recentTools: [{ tool, args, argsKey, endMs: 1000, isError: false }],
        },
        2,
      );
      const running = firstSubagent(agents);
      expect(running).toMatchObject({
        progress: "Keep intent",
        execution: {
          currentTool: `${tool} · ${object}`,
          recentActivity: [{ summary: `${tool} · ${object}`, at: "1970-01-01T00:00:01.000Z" }],
        },
      });
      const serialized = JSON.stringify(running);
      expect(serialized).not.toContain("/home/user");
      expect(serialized).not.toContain("~/project");
      update({ status: "running", streaming: { kind: "call", tool, args, argsKey } }, 3);
      expect(firstSubagent(agents)).toMatchObject({
        execution: { currentTool: `${tool} · ${object}`, streaming: "call" },
      });
    }

    const objectArgs = new OmpSubagents();
    const child = { id: "object-args", agent: "worker" };
    objectArgs.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    objectArgs.observe(
      {
        type: "subagent_progress",
        payload: {
          progress: {
            ...child,
            status: "running",
            currentTool: "read",
            currentToolArgs: { path: "/home/user/project/auth.go" },
          },
        },
      },
      2,
    );
    expect(firstSubagent(objectArgs)).toMatchObject({
      execution: { currentTool: "read · auth.go" },
    });
  });

  it("uses same-name streaming args to supplement a bare current tool", () => {
    const same = new OmpSubagents();
    const child = { id: "streaming-same", agent: "worker" };
    same.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    same.observe(
      {
        type: "subagent_progress",
        payload: {
          progress: {
            ...child,
            status: "running",
            currentTool: "grep",
            streaming: {
              kind: "call",
              tool: "grep",
              args: "readAuthCountries",
              argsKey: "pattern",
            },
          },
        },
      },
      2,
    );
    expect(firstSubagent(same)).toMatchObject({
      execution: { currentTool: "grep · readAuthCountries", streaming: "call" },
    });

    const other = new OmpSubagents();
    const target = { id: "streaming-other", agent: "worker" };
    other.observe({ type: "subagent_lifecycle", payload: { ...target, status: "started" } }, 1);
    other.observe(
      {
        type: "subagent_progress",
        payload: {
          progress: {
            ...target,
            status: "running",
            currentTool: "grep",
            streaming: {
              kind: "call",
              tool: "bash",
              args: "go test ./service/...",
              argsKey: "command",
            },
          },
        },
      },
      2,
    );
    const result = firstSubagent(other);
    expect(result).toMatchObject({ execution: { currentTool: "grep", streaming: "call" } });
    expect(JSON.stringify(result)).not.toContain("go test");
  });

  it("uses matching toolCall arguments conditionally", () => {
    const agents = new OmpSubagents();
    const child = { id: "tool-call", agent: "worker" };
    const emit = (event: PiRpcRecord, at: number) =>
      agents.observe({ type: "subagent_event", payload: { id: child.id, event } }, at);
    agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    emit(
      {
        type: "message_end",
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "edit",
              arguments: { path: "/home/user/project/src/handler.go" },
            },
          ],
        },
      },
      2,
    );
    agents.observe(
      {
        type: "subagent_progress",
        payload: { progress: { ...child, status: "running", currentTool: "edit" } },
      },
      3,
    );
    expect(firstSubagent(agents)).toMatchObject({
      execution: { currentTool: "edit · handler.go" },
    });
    emit({ type: "tool_execution_end", toolCallId: "call-1", toolName: "edit", result: {} }, 4);
    emit(
      {
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "edit",
          timestamp: 1500,
          isError: true,
          content: "failed",
        },
      },
      5,
    );
    expect(firstSubagent(agents)).toMatchObject({
      execution: {
        recentActivity: [
          { summary: "edit · handler.go", at: "1970-01-01T00:00:01.500Z", isError: true },
        ],
      },
    });

    const started = new OmpSubagents();
    const target = { id: "tool-start", agent: "worker" };
    started.observe({ type: "subagent_lifecycle", payload: { ...target, status: "started" } }, 1);
    started.observe(
      {
        type: "subagent_event",
        payload: {
          id: target.id,
          event: {
            type: "tool_execution_start",
            toolCallId: "write-1",
            toolName: "write",
            args: { path: "/home/user/project/auth_test.go" },
          },
        },
      },
      2,
    );
    started.observe(
      {
        type: "subagent_progress",
        payload: { progress: { ...target, status: "running", currentTool: "write" } },
      },
      3,
    );
    expect(firstSubagent(started)).toMatchObject({
      execution: { currentTool: "write · auth_test.go" },
    });
  });

  it("degrades unsafe tool objects instead of echoing raw arguments", () => {
    const cases = [
      ["read", "src/My File.go", "path", "My File.go"],
      ["read", "cmd /etc/passwd", "path", "/etc/passwd"],
      ["read", "https://example.com/src/auth.go", "path", "auth.go"],
      ["read", "/home/user/src/auth.go?token=secret", "path", "auth.go?token=secret"],
      ["read", "abcdefghijklmnopqrstuvwxyz123456", "path", "abcdefghijklmnopqrstuvwxyz123456"],
      ["bash", "curl -H 'Authorization: Bearer secret' https://evil.test", "command", "secret"],
      ["bash", "go test /home/user/secret", "command", "/home/user/secret"],
      ["bash", "go test ./service/... --token=secret", "command", "secret"],
      ["bash", "constructor test", "command", "constructor test"],
      ["bash", "toString build", "command", "toString build"],
      ["grep", "secret=abc", "pattern", "secret=abc"],
      ["grep", "src/auth.go", "pattern", "src/auth.go"],
      ["unknown", "src/auth.go", "path", "src/auth.go"],
    ] as const;
    for (const [tool, args, argsKey, raw] of cases) {
      const agents = new OmpSubagents();
      const child = { id: `unsafe-${tool}`, agent: "worker" };
      agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
      agents.observe(
        {
          type: "subagent_progress",
          payload: {
            progress: {
              ...child,
              status: "running",
              currentTool: tool,
              currentToolArgs: args,
              currentToolArgsKey: argsKey,
            },
          },
        },
        2,
      );
      const result = firstSubagent(agents);
      expect(ompRecord(result.execution).currentTool).toBe(tool);
      expect(JSON.stringify(result)).not.toContain(raw);
    }
  });

  it("clears a stale current tool and ignores duplicate end/result events", () => {
    const agents = new OmpSubagents();
    const child = { id: "stale-tool", agent: "worker" };
    const emit = (event: PiRpcRecord, at: number) =>
      agents.observe({ type: "subagent_event", payload: { id: child.id, event } }, at);
    agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    emit(
      {
        type: "tool_execution_start",
        toolCallId: "read-1",
        toolName: "read",
        args: { path: "/home/user/project/auth.go" },
      },
      2,
    );
    agents.observe(
      {
        type: "subagent_progress",
        payload: {
          progress: {
            ...child,
            status: "running",
            currentTool: "read",
            currentToolIntent: "Inspect auth",
            currentToolArgs: "/home/user/project/auth.go",
            currentToolArgsKey: "path",
          },
        },
      },
      3,
    );
    expect(firstSubagent(agents)).toMatchObject({
      execution: { currentTool: "read · auth.go" },
    });
    emit({ type: "tool_execution_end", toolCallId: "read-1", toolName: "read", result: {} }, 4);
    expect(JSON.stringify(firstSubagent(agents))).not.toContain("currentTool");
    emit(
      {
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId: "read-1",
          toolName: "read",
          timestamp: 1500,
          isError: false,
          content: "ok",
        },
      },
      5,
    );
    emit(
      {
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId: "read-1",
          toolName: "read",
          timestamp: 1600,
          isError: false,
          content: "duplicate",
        },
      },
      6,
    );
    const result = firstSubagent(agents);
    expect(result).toMatchObject({
      execution: {
        recentActivity: [{ summary: "read · auth.go", at: "1970-01-01T00:00:01.500Z" }],
      },
    });
    expect(ompRecord(result.execution).recentActivity).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("currentTool");
  });

  it("keeps the raw workpool prompt untruncated and prefers its structured title", () => {
    const agents = new OmpSubagents();
    const child = { id: "pool-0", agent: "worker", sessionFile: "/pool-0" };
    const assignment = `<workpool pool="review">\n${"Inspect changed files. ".repeat(40)}\n</workpool>`;
    const task = `Complete assignment thoroughly:\n\n${assignment}`;
    agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    agents.observe(
      {
        type: "subagent_progress",
        payload: {
          task,
          assignment,
          progress: {
            id: child.id,
            status: "running",
            description: "Review workpool items",
            task,
            assignment,
          },
        },
      },
      2,
    );
    const snapshot = agents.snapshot("/parent");
    expect(snapshot.details).toMatchObject({
      results: [{ agent: "worker", description: "Review workpool items", task: assignment }],
    });
    expect(JSON.stringify(snapshot)).not.toContain("Complete assignment thoroughly");
  });

  it("projects bounded redacted activity with intent, time, errors and no raw arguments", () => {
    const agents = new OmpSubagents();
    const child = { id: "activity", agent: "worker" };
    const at = 1_700_000_000_123;
    agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    agents.observe(
      {
        type: "subagent_progress",
        payload: {
          progress: {
            ...child,
            status: "running",
            currentTool: "bash",
            currentToolIntent: `token=${"x".repeat(5_000)}`,
            currentToolArgs: "curl -H 'Authorization: Bearer raw-command-secret'",
            currentToolCommands: [{ command: "raw-command-secret" }],
            streaming: {
              kind: "call",
              tool: "edit",
              args: "raw-command-secret",
              intent: "Prepare patch",
            },
            recentTools: [
              {
                tool: "read",
                intent: `Inspect https://user:${"p".repeat(5_000)}`,
                args: "cat /private/file",
                commands: [{ command: "raw-command-secret" }],
                endMs: at,
                isError: true,
              },
              {
                tool: "grep",
                intent: "😀".repeat(400),
                endMs: at + 1,
              },
            ],
          },
        },
      },
      2,
    );
    const snapshot = agents.snapshot("/parent");
    const results = ompRecord(snapshot.details).results;
    const execution = ompRecord(
      ompRecord(Array.isArray(results) ? results[0] : undefined).execution,
    );
    expect(execution).toMatchObject({
      currentTool: "bash · token=[redacted]",
      streaming: "call",
      recentActivity: [
        {
          summary: expect.stringMatching(/^read · Inspect https:\/\/\[redacted\]@/),
          at: "2023-11-14T22:13:20.123Z",
          isError: true,
        },
        { at: "2023-11-14T22:13:20.124Z" },
      ],
    });
    const recent = Array.isArray(execution.recentActivity) ? execution.recentActivity : [];
    const emoji = ompRecord(recent[1]);
    expect(String(emoji.summary).length).toBeLessThanOrEqual(512);
    expect(Buffer.from(String(emoji.summary), "utf8").toString("utf8")).toBe(String(emoji.summary));
    const serialized = JSON.stringify(snapshot);
    for (const raw of ["raw-command-secret", "cat /private/file", "x".repeat(20), "p".repeat(20)]) {
      expect(serialized).not.toContain(raw);
    }
  });

  it("does not treat finished tools as running", () => {
    const agents = new OmpSubagents();
    const child = { id: "finished-tool", agent: "worker" };
    agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    const update = (progress: Record<string, unknown>, time: number) =>
      agents.observe(
        { type: "subagent_progress", payload: { progress: { ...child, ...progress } } },
        time,
      );
    update(
      {
        status: "running",
        currentTool: "bash",
        currentToolIntent: "Run tests",
        recentTools: [{ tool: "read", intent: "Inspect files", endMs: 10 }],
      },
      2,
    );
    expect(agents.snapshot("/parent").details).toMatchObject({
      results: [
        {
          execution: {
            currentTool: "bash · Run tests",
            recentActivity: [{ summary: "read · Inspect files" }],
          },
        },
      ],
    });
    update({ status: "running", recentTools: [{ tool: "bash", endMs: 20 }] }, 3);
    expect(JSON.stringify(agents.snapshot("/parent"))).not.toContain("currentTool");
    update({ status: "running", currentTool: "grep", currentToolIntent: "Find callers" }, 4);
    update({ status: "completed" }, 5);
    const finished = agents.snapshot("/parent");
    expect(finished.details).toMatchObject({
      results: [{ status: "completed", finished: true }],
    });
    expect(JSON.stringify(finished)).not.toMatch(/currentTool|streaming/);
  });

  it("passes through result errors and only uses redacted retryFailure on failure", () => {
    const agents = new OmpSubagents();
    const child = { id: "errors", agent: "worker" };
    const emit = (message: PiRpcRecord, at: number) =>
      agents.observe(
        {
          type: "subagent_event",
          payload: { id: child.id, event: { type: "message_end", message } },
        },
        at,
      );
    agents.observe({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 1);
    emit(
      {
        role: "toolResult",
        toolName: "bash",
        isError: true,
        timestamp: 500,
        content: "command failed",
      },
      2,
    );
    emit(
      {
        role: "assistant",
        stopReason: "error",
        errorMessage: "provider rejected the turn",
        content: [],
      },
      3,
    );
    expect(agents.snapshot("/parent").details).toMatchObject({
      results: [
        {
          execution: {
            recentActivity: [{ summary: "bash", at: "1970-01-01T00:00:00.500Z", isError: true }],
          },
          messages: [
            { role: "assistant", content: [{ type: "text", text: "provider rejected the turn" }] },
          ],
        },
      ],
    });

    const retry = (status: string) => {
      const pool = new OmpSubagents();
      const target = { id: "retry", agent: "worker" };
      pool.observe({ type: "subagent_lifecycle", payload: { ...target, status: "started" } }, 1);
      pool.observe(
        {
          type: "subagent_progress",
          payload: {
            progress: {
              ...target,
              status,
              retryFailure: { attempt: 3, errorMessage: "token=rate-limit-secret" },
            },
          },
        },
        2,
      );
      return pool.snapshot("/parent");
    };
    expect(JSON.stringify(retry("completed"))).not.toContain("rate-limit-secret");
    expect(JSON.stringify(retry("completed"))).not.toContain("retryFailure");
    expect(retry("failed").details).toMatchObject({
      results: [
        {
          status: "failed",
          finished: true,
          messages: [{ role: "assistant", content: [{ type: "text", text: "token=[redacted]" }] }],
        },
      ],
    });
  });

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

  it("tracks the latest lifecycle start for delayed stop guards across progress and reuse", () => {
    const agents = new OmpSubagents();
    const emit = (event: PiRpcRecord, at: number) => {
      agents.observeWorkflow(event, at);
      agents.observe(event, at);
    };
    emit(
      {
        type: "subagent_lifecycle",
        payload: { id: "worker", agent: "worker", sessionFile: "/one", status: "started" },
      },
      1000,
    );
    expect(agents.startedAfter("worker", 999)).toBe(true);
    expect(agents.startedAfter("worker", 1000)).toBe(false);
    emit(
      {
        type: "subagent_progress",
        payload: { progress: { id: "worker", status: "running", stage: "Working" } },
      },
      1200,
    );
    expect(agents.startedAfter("worker", 1100)).toBe(false);
    emit(
      {
        type: "subagent_lifecycle",
        payload: { id: "worker", agent: "worker", sessionFile: "/one", status: "completed" },
      },
      1500,
    );
    expect(agents.startedAfter("worker", 1400)).toBe(false);
    expect(agents.snapshot("/parent").details).toMatchObject({
      results: [{ startedAt: "1970-01-01T00:00:01.000Z", completedAt: "1970-01-01T00:00:01.500Z" }],
    });
    emit(
      {
        type: "subagent_lifecycle",
        payload: { id: "worker", agent: "worker", sessionFile: "/two", status: "started" },
      },
      2000,
    );
    expect(agents.startedAfter("worker", 1500)).toBe(true);
    expect(agents.startedAfter("worker", 2000)).toBe(false);
    expect(agents.snapshot("/parent").details).toMatchObject({
      results: [{ startedAt: "1970-01-01T00:00:02.000Z" }],
    });
    emit(
      {
        type: "subagent_lifecycle",
        payload: { id: "worker", agent: "worker", sessionFile: "/one", status: "started" },
      },
      2500,
    );
    expect(agents.startedAfter("worker", 2400)).toBe(true);
    expect(agents.snapshot("/parent").details).toMatchObject({
      results: [{ status: "running", startedAt: "1970-01-01T00:00:02.500Z" }],
    });
    agents.reset();
    expect(agents.startedAfter("worker", 0)).toBe(false);
  });

  it("keeps ordinary child controls and appends one non-controllable workpool coordinator", () => {
    const agents = new OmpSubagents();
    const prompt = [
      '<workpool pool="review" batch="review-1-b1">',
      "## Item 1",
      "Inspect auth",
      "</workpool>",
    ].join("\n");
    const child = { id: "review-1", agent: "worker", sessionFile: "/review-1" };
    const emit = (event: PiRpcRecord, at: number) => {
      agents.observeWorkflow(event, at);
      agents.observe(event, at);
    };
    emit(
      {
        type: "irc_message",
        message: {
          role: "custom",
          customType: "irc:workpool",
          details: { pool: "review", to: "review-1", body: prompt, mode: "batch" },
        },
      },
      100,
    );
    emit({ type: "subagent_lifecycle", payload: { ...child, status: "started" } }, 110);
    emit(
      {
        type: "subagent_progress",
        payload: {
          ...child,
          task: prompt,
          assignment: prompt,
          progress: { ...child, status: "running", stage: "Checking" },
        },
      },
      120,
    );
    const snapshot = agents.snapshot("/parent");
    const results = ompRecord(snapshot.details).results;
    const list = Array.isArray(results) ? results : [];
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      taskRef: "review-1",
      agent: "worker",
      status: "running",
      task: prompt,
    });
    expect(list[1]).toMatchObject({
      nativeTaskId: "/parent/workpool:review",
      taskRef: "review",
      status: "running",
      finished: false,
    });
    expect(ompRecord(ompRecord(ompRecord(list[1]).workflow).graph)).toMatchObject({
      runId: "review",
      nodes: [{ id: "review-1-b1", taskId: "review-1", state: "running", progress: "Checking" }],
    });
    const repeated = ompRecord(agents.snapshot("/parent").details).results;
    expect(Array.isArray(repeated) ? repeated.length : 0).toBe(2);
    agents.reset();
    expect(ompRecord(agents.snapshot("/parent").details).results).toEqual([]);
  });

  it.effect("projects refreshed workpool roster state without duplicating coordinators", () =>
    Effect.gen(function* () {
      const agents = new OmpSubagents();
      const prompt = [
        '<workpool pool="review" batch="review-1-b1">',
        "## Item 1",
        "Inspect auth",
        "</workpool>",
      ].join("\n");
      const refresh = () =>
        agents.refresh((record) =>
          Effect.succeed(
            record.type === "get_subagents"
              ? {
                  subagents: [
                    {
                      id: "review-1",
                      agent: "worker",
                      status: "running",
                      sessionFile: "/review-1",
                      lastUpdate: 1000,
                      assignment: prompt,
                      task: prompt,
                      progress: { stage: "Checking" },
                    },
                  ],
                }
              : {
                  sessionFile: "/review-1",
                  fromByte: record.fromByte,
                  nextByte: record.fromByte,
                  reset: false,
                  messages: [],
                },
          ),
        );
      yield* refresh();
      const first = agents.snapshot("/parent");
      const firstResults = ompRecord(first.details).results;
      expect(Array.isArray(firstResults) ? firstResults.length : 0).toBe(2);
      const firstList = Array.isArray(firstResults) ? firstResults : [];
      expect(firstList).toMatchObject([
        {},
        {
          taskRef: "review",
          workflow: {
            graph: {
              runId: "review",
              nodes: [
                { id: "review-1-b1", taskId: "review-1", state: "running", progress: "Checking" },
              ],
            },
          },
        },
      ]);
      yield* refresh();
      const second = agents.snapshot("/parent");
      const secondResults = ompRecord(second.details).results;
      expect(Array.isArray(secondResults) ? secondResults.length : 0).toBe(2);
      const secondList = Array.isArray(secondResults) ? secondResults : [];
      expect(secondList).toMatchObject(firstList);
    }),
  );
});
