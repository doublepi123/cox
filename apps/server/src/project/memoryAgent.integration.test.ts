// @effect-diagnostics nodeBuiltinImport:off
import { describe, expect, it } from "@effect/vitest";
import {
  ModelServiceConfig,
  ModelServiceId,
  ProjectId,
  type KnowledgeEntry,
  type MemoryAgent,
  type ModelSelection,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureProject, maintainProject, type MemoryRuntime } from "./MemoryMaintenance.ts";
import { maintenanceThreadId, type MaintenanceLaunch } from "./MemoryMaintenanceThread.ts";
import { MemoryAnalysisError } from "./memoryAnalysisError.ts";
import { testMemoryAgent, testMemoryRuntime } from "./memoryTestRuntime.ts";
import {
  readKnowledge,
  readMaintenance,
  writeKnowledge,
  type KnowledgeScope,
} from "./ProjectKnowledge.ts";

const day = 86_400_000;
const serviceId = ModelServiceId.make("local-models");
const modelId = "model";
const model = { serviceId, modelId };
const agentOptions: NonNullable<ModelSelection["options"]> = [
  { id: "reasoningEffort", value: "high" },
];
const decodeService = Schema.decodeSync(ModelServiceConfig);

function memoryAgent(): MemoryAgent {
  const base = testMemoryAgent(model);
  return {
    ...base,
    modelSelection: { ...base.modelSelection, options: agentOptions },
  };
}

const agent = memoryAgent();

function serviceConfig(origin: string): ModelServiceConfig {
  return decodeService({
    name: "Local models",
    baseUrl: origin,
    apiKey: "sk-local-secret-key",
    headers: { "x-extra": "header-secret" },
    protocols: ["openai-responses"],
    models: [
      {
        id: modelId,
        capabilities: null,
        supportsReasoning: true,
        supportsTools: true,
      },
    ],
    recovery: { retryEnabled: false, hedgeEnabled: false },
  });
}

function servicesWith(config: ModelServiceConfig): ServerSettings["modelServices"] {
  return { [serviceId]: config };
}

interface CapturedRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

type LoopbackHandler = (
  request: CapturedRequest,
  response: ServerResponse,
  round: number,
) => void | Promise<void>;

type LoopbackServer = {
  readonly origin: string;
  readonly requests: readonly CapturedRequest[];
  readonly close: () => Promise<void>;
};

async function startLoopback(handler: LoopbackHandler): Promise<LoopbackServer> {
  const requests: CapturedRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    request.on("end", () => {
      const captured: CapturedRequest = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(captured);
      Promise.resolve(handler(captured, response, requests.length - 1)).catch(() => {
        response.statusCode = 500;
        response.end("failed");
      });
    });
  });
  const listening = Promise.withResolvers<void>();
  server.once("error", (error) => listening.reject(error));
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback TCP port.");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => {
      const closing = Promise.withResolvers<void>();
      server.closeAllConnections();
      server.close(() => closing.resolve());
      return closing.promise;
    },
  };
}

function sendJson(response: ServerResponse, body: unknown, status = 200): void {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
}

interface WireCall {
  readonly name: string;
  readonly arguments?: unknown;
  readonly id?: string;
}

function responseForToolCalls(
  calls: readonly WireCall[],
  options: { readonly text?: string } = {},
): Record<string, unknown> {
  const output: unknown[] = [];
  if (options.text !== undefined) {
    output.push({
      type: "message",
      id: "msg_test",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: options.text, annotations: [] }],
    });
  }
  for (const [index, call] of calls.entries()) {
    output.push({
      type: "function_call",
      id: `fc_${index}`,
      call_id: call.id ?? `call_${index}`,
      name: call.name,
      arguments: JSON.stringify(call.arguments ?? {}),
      status: "completed",
    });
  }
  return {
    id: "resp_test",
    object: "response",
    status: "completed",
    output,
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
}

async function tempProject() {
  const base = await mkdtemp(join(tmpdir(), "cox-memory-agent-"));
  const stateDir = join(base, "state");
  const workspaceRoot = join(base, "repo");
  await mkdir(stateDir, { recursive: true });
  await mkdir(workspaceRoot, { recursive: true });
  const scope = { stateDir, workspaceRoot, projectId: ProjectId.make("memory-agent") };
  await writeKnowledge(
    scope,
    (await readKnowledge(scope)).revision,
    { type: "settings", memoryEnabled: true },
    "user",
  );
  return { base, scope };
}

async function addMemory(scope: KnowledgeScope, title: string, body: string) {
  const before = await readKnowledge(scope);
  const after = await writeKnowledge(
    scope,
    before.revision,
    { type: "create", fields: { kind: "memory", title, body } },
    "user",
  );
  const entry = after.entries.find((item) => item.title === title);
  if (!entry) throw new Error("Expected created memory.");
  return entry;
}

async function addProjectMemories(scope: KnowledgeScope, count = 10) {
  const memories: KnowledgeEntry[] = [];
  for (let index = 0; index < count; index++)
    memories.push(
      await addMemory(
        scope,
        `Project memory ${index + 1}`,
        `Distinct durable project fact ${index + 1}.`,
      ),
    );
  return memories;
}

async function selectAgent(
  scope: KnowledgeScope,
  runtime: MemoryRuntime,
  at: number,
  schedule: "off" | "daily" = "off",
  allowAgentThread = false,
) {
  const current = await readMaintenance(scope);
  return Effect.runPromise(
    maintainProject(
      scope,
      {
        projectId: scope.projectId,
        revision: current.state.revision,
        action: {
          type: "settings",
          settings: { schedule, autoApply: false, agent },
          ...(allowAgentThread ? { allowAgentThread: true } : {}),
        },
      },
      runtime,
      at,
    ),
  );
}

describe("memory agent integration", () => {
  it("runs manual maintenance in an ordinary agent thread that writes knowledge directly", async () => {
    const now = Date.parse("2026-12-23T09:00:00.000Z");
    const { base, scope } = await tempProject();
    try {
      const memories = await addProjectMemories(scope, 10);
      await writeKnowledge(
        scope,
        (await readKnowledge(scope)).revision,
        { type: "create", fields: { kind: "note", title: "Release note", body: "Keep me." } },
        "user",
      );
      await writeKnowledge(
        scope,
        (await readKnowledge(scope)).revision,
        {
          type: "create",
          fields: {
            kind: "memory",
            title: "Personal preference",
            body: "Keep replies brief.",
            personal: true,
          },
        },
        "user",
      );
      const endpoint = "https://example.test";
      const launches: MaintenanceLaunch[] = [];
      const runningIds = new Set<string>();
      const runtime: MemoryRuntime = {
        ...testMemoryRuntime(servicesWith(serviceConfig(endpoint))),
        threads: {
          launch: async (input) => {
            launches.push(input);
            const snapshot = await readKnowledge(scope);
            await writeKnowledge(
              scope,
              snapshot.revision,
              {
                type: "update",
                id: memories[0]!.id,
                fields: {
                  kind: "memory",
                  title: "Project memory 1",
                  body: "Distinct durable project fact 1, tidied in the agent thread.",
                },
              },
              "agent",
            );
          },
          running: async (runId) => runningIds.has(runId),
        },
      };
      await selectAgent(scope, runtime, now);
      const stored = await readMaintenance(scope);
      expect(stored.endpoint).toBe(endpoint);
      expect(stored.toolsEnabled).toBe(true);
      expect(stored.state.settings).toEqual({ schedule: "off", autoApply: false, agent });
      expect(stored.state.threadId).toBeUndefined();

      const result = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: stored.state.revision,
            action: { type: "run", allowAgentThread: true },
          },
          runtime,
          now,
        ),
      );
      expect(launches).toHaveLength(1);
      const launch = launches[0]!;
      expect(Object.keys(launch).sort()).toEqual([
        "ids",
        "modelSelection",
        "projectId",
        "runId",
        "scheduled",
      ]);
      expect(launch).toEqual({
        runId: result.lastRunId,
        projectId: scope.projectId,
        modelSelection: agent.modelSelection,
        scheduled: false,
        ids: memories.map((entry) => entry.id),
      });
      expect(JSON.stringify(launch)).not.toContain("Distinct durable project fact 1.");
      expect(launch.modelSelection.options).toEqual(agentOptions);
      expect(result.lastRunId).toEqual(expect.any(String));
      expect(result).toMatchObject({
        running: true,
        threadId: maintenanceThreadId(result.lastRunId!),
        lastRunAt: "2026-12-23T09:00:00.000Z",
        error: null,
        suggestions: [],
        originals: [],
        canUndo: false,
      });
      const saved = await readKnowledge(scope);
      expect(saved.entries).toHaveLength(12);
      expect(saved.entries.find((entry) => entry.id === memories[0]!.id)).toMatchObject({
        kind: "memory",
        title: "Project memory 1",
        body: "Distinct durable project fact 1, tidied in the agent thread.",
      });
      const after = await readMaintenance(scope);
      expect(after.state).toMatchObject({
        lastRunId: result.lastRunId,
        lastRunAt: result.lastRunAt,
        running: false,
        error: null,
        suggestions: [],
        originals: [],
        canUndo: false,
      });
      expect(after.state.threadId).toBeUndefined();
      expect(after.entries).toHaveLength(10);
      expect(after.entries.find((entry) => entry.id === memories[0]!.id)).toMatchObject({
        body: "Distinct durable project fact 1, tidied in the agent thread.",
      });

      runningIds.add(result.lastRunId!);
      const running = await Effect.runPromise(
        maintainProject(
          scope,
          { projectId: scope.projectId, revision: null, action: { type: "read" } },
          runtime,
          now,
        ),
      );
      expect(running.running).toBe(true);
      expect(running.threadId).toBe(maintenanceThreadId(result.lastRunId!));
      runningIds.delete(result.lastRunId!);
      const idle = await Effect.runPromise(
        maintainProject(
          scope,
          { projectId: scope.projectId, revision: null, action: { type: "read" } },
          runtime,
          now,
        ),
      );
      expect(idle.running).toBe(false);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("runs scheduled maintenance as a regular thread only when due", async () => {
    const now = Date.parse("2026-12-23T09:00:00.000Z");
    const { base, scope } = await tempProject();
    try {
      const memories = await addProjectMemories(scope, 10);
      const endpoint = "https://example.test";
      const launches: MaintenanceLaunch[] = [];
      const runningIds = new Set<string>();
      const runtime: MemoryRuntime = {
        ...testMemoryRuntime(servicesWith(serviceConfig(endpoint))),
        threads: {
          launch: async (input) => {
            launches.push(input);
            const snapshot = await readKnowledge(scope);
            await writeKnowledge(
              scope,
              snapshot.revision,
              {
                type: "update",
                id: memories[9]!.id,
                fields: {
                  kind: "memory",
                  title: "Project memory 10",
                  body: `Distinct durable project fact 10, tidied in pass ${launches.length}.`,
                },
              },
              "agent",
            );
          },
          running: async (runId) => runningIds.has(runId),
        },
      };
      await selectAgent(scope, runtime, now, "daily", true);
      const stored = await readMaintenance(scope);
      expect(stored.endpoint).toBe(endpoint);
      expect(stored.toolsEnabled).toBe(true);
      expect(stored.state.settings).toEqual({ schedule: "daily", autoApply: false, agent });
      expect(launches).toEqual([]);

      const result = await Effect.runPromise(maintainProject(scope, null, runtime, now));
      expect(launches).toHaveLength(1);
      const launch = launches[0]!;
      expect(launch).toEqual({
        runId: result.lastRunId,
        projectId: scope.projectId,
        modelSelection: agent.modelSelection,
        scheduled: true,
        ids: memories.map((entry) => entry.id),
      });
      expect(result).toMatchObject({
        running: true,
        threadId: maintenanceThreadId(result.lastRunId!),
        lastRunAt: "2026-12-23T09:00:00.000Z",
        error: null,
        suggestions: [],
        originals: [],
        canUndo: false,
      });
      const saved = await readKnowledge(scope);
      expect(saved.entries.find((entry) => entry.id === memories[9]!.id)?.body).toBe(
        "Distinct durable project fact 10, tidied in pass 1.",
      );

      const skipped = await Effect.runPromise(maintainProject(scope, null, runtime, now + day - 1));
      expect(skipped.running).toBe(false);
      expect(launches).toHaveLength(1);

      runningIds.add(result.lastRunId!);
      const blocked = await Effect.runPromise(maintainProject(scope, null, runtime, now + day));
      expect(blocked.running).toBe(true);
      expect(blocked.threadId).toBe(maintenanceThreadId(result.lastRunId!));
      expect(launches).toHaveLength(1);

      const current = await readMaintenance(scope);
      const duplicate = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: current.state.revision,
            action: { type: "run", allowAgentThread: true },
          },
          runtime,
          now + day,
        ),
      );
      expect(duplicate.running).toBe(true);
      expect(duplicate.threadId).toBe(maintenanceThreadId(result.lastRunId!));
      expect(launches).toHaveLength(1);
      runningIds.delete(result.lastRunId!);

      const next = await Effect.runPromise(maintainProject(scope, null, runtime, now + day));
      expect(launches).toHaveLength(2);
      expect(next.lastRunId).toEqual(expect.any(String));
      expect(next.lastRunId).not.toBe(result.lastRunId);
      expect(next.running).toBe(true);
      expect(next.threadId).toBe(maintenanceThreadId(next.lastRunId!));

      await selectAgent(scope, runtime, now + day + 1, "off", true);
      const disabled = await Effect.runPromise(
        maintainProject(scope, null, runtime, now + day * 2),
      );
      expect(disabled.running).toBe(false);
      expect(launches).toHaveLength(2);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("stores sanitized launch failures with the launched run ID", async () => {
    const now = Date.parse("2026-12-23T09:00:00.000Z");
    const { base, scope } = await tempProject();
    try {
      const memories = await addProjectMemories(scope, 10);
      const endpoint = "https://example.test";
      const launches: MaintenanceLaunch[] = [];
      let attempt = 0;
      const runtime: MemoryRuntime = {
        ...testMemoryRuntime(servicesWith(serviceConfig(endpoint))),
        threads: {
          launch: async (input) => {
            launches.push(input);
            attempt++;
            if (attempt === 1)
              throw new Error("Upstream rejected sk-local-secret-key header-secret");
            throw new MemoryAnalysisError("source_changed");
          },
          running: async () => false,
        },
      };
      await selectAgent(scope, runtime, now);
      const first = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: (await readMaintenance(scope)).state.revision,
            action: { type: "run", allowAgentThread: true },
          },
          runtime,
          now,
        ),
      );
      expect(first.error).toBe("Memory maintenance failed: request_failed");
      expect(first).toMatchObject({
        suggestions: [],
        originals: [],
        canUndo: false,
        running: false,
        lastRunAt: "2026-12-23T09:00:00.000Z",
      });
      expect(first.lastRunId).toBe(launches[0]!.runId);
      expect(JSON.stringify(first)).not.toContain("sk-local-secret-key");
      expect(JSON.stringify(first)).not.toContain("header-secret");
      expect(JSON.stringify(first)).not.toContain("Upstream rejected");
      const stored = await readMaintenance(scope);
      expect(stored.endpoint).toBe(endpoint);
      expect(stored.state.error).toBe(first.error);
      expect(stored.state.lastRunId).toBe(first.lastRunId);
      expect(stored.state.lastRunAt).toBe(first.lastRunAt);
      expect(stored.entries).toEqual(memories);
      expect((await readKnowledge(scope)).entries).toEqual(memories);

      const second = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: stored.state.revision,
            action: { type: "run", allowAgentThread: true },
          },
          runtime,
          now + 1000,
        ),
      );
      expect(second.error).toBe("Memory maintenance failed: source_changed");
      expect(second.lastRunId).toBe(launches[1]!.runId);
      expect(second.lastRunId).not.toBe(first.lastRunId);
      expect(second.lastRunAt).toBe("2026-12-23T09:00:01.000Z");
      expect(second).toMatchObject({
        suggestions: [],
        originals: [],
        canUndo: false,
        running: false,
      });
      const storedSecond = await readMaintenance(scope);
      expect(storedSecond.state.error).toBe(second.error);
      expect(storedSecond.state.lastRunId).toBe(second.lastRunId);
      expect(storedSecond.entries).toEqual(memories);
      expect((await readKnowledge(scope)).entries).toEqual(memories);
      expect(launches).toHaveLength(2);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("captures one turn through the same agent options without tools", async () => {
    const now = Date.parse("2026-12-23T09:00:00.000Z");
    const turnAt = "2026-12-23T09:01:00.000Z";
    const { base, scope } = await tempProject();
    let server: LoopbackServer | undefined;
    try {
      const existing = await addMemory(
        scope,
        "Build output",
        "The workspace build writes files to dist.",
      );
      const captured = {
        title: "Package manager",
        body: "The workspace uses pnpm for dependency installs.",
      };
      const turn = {
        at: turnAt,
        id: "turn-capture",
        threadId: "thread-capture",
        user: "We standardised on pnpm for workspace installs.",
        assistant: "Confirmed, pnpm is the package manager.",
      };
      server = await startLoopback((_request, response) => {
        sendJson(
          response,
          responseForToolCalls([], {
            text: JSON.stringify({ memories: [captured] }),
          }),
        );
      });
      const runtime = testMemoryRuntime(servicesWith(serviceConfig(server.origin)));
      const selected = await selectAgent(scope, runtime, now);
      const enabled = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: selected.revision,
            action: {
              type: "capture",
              settings: { enabled: true, history: false, dailyLimit: 3 },
              serviceRevision: agent.serviceRevision,
            },
          },
          runtime,
          now,
        ),
      );
      expect(enabled.capture?.settings).toEqual({
        enabled: true,
        history: false,
        dailyLimit: 3,
      });

      const diagnostic = await captureProject(
        scope,
        now + 120000,
        async (cursor) => (cursor.id === turn.id ? [] : [turn]),
        runtime,
      );
      expect(diagnostic).toBeNull();
      expect(server.requests).toHaveLength(1);
      expect(server.requests[0]!.url).toBe("/v1/responses");
      expect(server.requests[0]!.headers.authorization).toBe("Bearer sk-local-secret-key");
      expect(server.requests[0]!.headers["x-extra"]).toBe("header-secret");
      expect(server.requests[0]!.body).not.toContain("sk-local-secret-key");
      expect(server.requests[0]!.body).not.toContain("header-secret");
      expect(server.requests[0]!.body).not.toContain("cox_project_knowledge_propose");
      expect(server.requests[0]!.body).not.toContain(turn.id);
      expect(server.requests[0]!.body).not.toContain(turn.threadId);
      const body = JSON.parse(server.requests[0]!.body) as Record<string, unknown>;
      expect(body.model).toBe(modelId);
      expect(typeof body.input).toBe("string");
      expect(body.input).toContain(turn.user);
      expect(body.input).toContain(turn.assistant);
      expect(body.input).toContain(existing.title);
      expect(body.reasoning).toEqual({ effort: "high" });
      expect(body.text).toEqual({ format: { type: "json_object" } });
      expect(body.tools).toBeUndefined();
      expect(body.tool_choice).toBeUndefined();
      expect(body.store).toBe(false);
      expect(body.stream).toBe(false);

      const snapshot = await readKnowledge(scope);
      expect(snapshot.entries).toHaveLength(2);
      expect(snapshot.entries.find((entry) => entry.title === captured.title)).toMatchObject({
        kind: "memory",
        author: "agent",
        title: captured.title,
        body: captured.body,
        personal: false,
      });
      const current = await readMaintenance(scope);
      expect(current.capture?.view).toMatchObject({
        error: null,
        saved: 1,
        lastTitles: [captured.title],
      });
      expect(current.capture?.view.lastRunId).toEqual(expect.any(String));
      expect(current.capture?.next).toEqual({ at: turn.at, id: turn.id });
    } finally {
      await server?.close();
      await rm(base, { recursive: true, force: true });
    }
  });
});
