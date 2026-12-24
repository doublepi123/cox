// @effect-diagnostics nodeBuiltinImport:off
import { describe, expect, it } from "@effect/vitest";
import {
  ModelServiceConfig,
  ModelServiceId,
  ProjectId,
  type MemoryAgent,
  type ModelSelection,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureProject, maintainProject, type MemoryRuntime } from "./MemoryMaintenance.ts";
import { testMemoryAgent, testMemoryRuntime } from "./memoryTestRuntime.ts";
import {
  readKnowledge,
  readMaintenance,
  writeKnowledge,
  type KnowledgeScope,
} from "./ProjectKnowledge.ts";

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
  return {
    base,
    scope: { stateDir, workspaceRoot, projectId: ProjectId.make("memory-agent") },
  };
}

async function writeRepositoryFact(workspaceRoot: string) {
  await writeFile(
    join(workspaceRoot, "package.json"),
    `${JSON.stringify({ name: "memory-fixture", packageManager: "pnpm@10.0.0" }, null, 2)}\n`,
    "utf8",
  );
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

async function selectAgent(
  scope: KnowledgeScope,
  runtime: MemoryRuntime,
  at: number,
  schedule: "off" | "daily" = "off",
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
        },
      },
      runtime,
      at,
    ),
  );
}

describe("memory agent integration", () => {
  it("reads a repository fact during scheduled maintenance, then reviews, applies and undoes the terminal suggestion", async () => {
    const now = Date.parse("2026-12-23T09:00:00.000Z");
    const { base, scope } = await tempProject();
    let server: LoopbackServer | undefined;
    try {
      await writeRepositoryFact(scope.workspaceRoot);
      const original = await addMemory(scope, "Package manager", "The repository uses npm.");
      const suggestion = {
        kind: "distill",
        ids: [original.id],
        title: "Package manager",
        body: "The repository uses pnpm@10.0.0 as recorded in package.json.",
        reason: "Verified package.json.",
      };
      server = await startLoopback((_request, response, round) => {
        if (round === 0) {
          sendJson(
            response,
            responseForToolCalls([
              { id: "call_read", name: "read", arguments: { path: "package.json" } },
              { id: "call_knowledge", name: "cox_project_knowledge_read", arguments: {} },
            ]),
          );
          return;
        }
        sendJson(
          response,
          responseForToolCalls([
            {
              id: "call_propose",
              name: "cox_project_knowledge_propose",
              arguments: { suggestions: [suggestion] },
            },
          ]),
        );
      });
      const runtime = testMemoryRuntime(servicesWith(serviceConfig(server.origin)));
      await selectAgent(scope, runtime, now, "daily");
      const stored = await readMaintenance(scope);
      expect(stored.endpoint).toBe(server.origin);
      expect("endpoint" in stored.state.settings).toBe(false);
      expect(stored.state.settings.agent).toEqual(agent);

      const reviewed = await Effect.runPromise(maintainProject(scope, null, runtime, now));
      expect(reviewed.suggestions).toEqual([suggestion]);
      expect(reviewed.originals).toEqual([original]);
      expect(reviewed.lastRunAt).toBe("2026-12-23T09:00:00.000Z");
      expect(reviewed.lastRunId).toEqual(expect.any(String));
      expect(reviewed.error).toBeNull();
      expect(reviewed.canUndo).toBe(false);
      expect((await readKnowledge(scope)).entries).toEqual([original]);
      expect(server.requests).toHaveLength(2);

      const firstBody = JSON.parse(server.requests[0]!.body) as Record<string, unknown>;
      expect(firstBody.model).toBe(modelId);
      expect(firstBody.reasoning).toEqual({ effort: "high" });
      expect(server.requests[0]!.body).toContain("cox_project_knowledge_propose");
      expect(server.requests[0]!.body).toContain("cox_project_knowledge_read");
      expect(server.requests[0]!.body).toContain(original.id);
      expect(server.requests[0]!.body).not.toContain("sk-local-secret-key");
      expect(server.requests[0]!.body).not.toContain("header-secret");
      expect(server.requests[1]!.body).toContain("pnpm@10.0.0");
      expect(server.requests[1]!.body).toContain("package.json");
      expect(server.requests[1]!.url).toBe("/v1/responses");

      const applied = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: reviewed.revision,
            action: { type: "apply", indexes: [0] },
          },
          runtime,
          now + 1000,
        ),
      );
      expect(applied.suggestions).toEqual([]);
      expect(applied.canUndo).toBe(true);
      const afterApply = await readKnowledge(scope);
      expect(afterApply.entries).toHaveLength(1);
      expect(afterApply.entries[0]).toMatchObject({
        id: original.id,
        kind: "memory",
        title: suggestion.title,
        body: suggestion.body,
      });
      expect(server.requests).toHaveLength(2);

      const undone = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: applied.revision,
            action: { type: "undo" },
          },
          runtime,
          now + 2000,
        ),
      );
      expect(undone.canUndo).toBe(false);
      expect((await readKnowledge(scope)).entries).toEqual([original]);
    } finally {
      await server?.close();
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

  it("stores sanitized maintenance failures with runId for HTTP and incomplete responses", async () => {
    const now = Date.parse("2026-12-23T09:00:00.000Z");
    const { base, scope } = await tempProject();
    let server: LoopbackServer | undefined;
    try {
      const original = await addMemory(scope, "Package manager", "The repository uses pnpm.");
      server = await startLoopback((_request, response, round) => {
        if (round === 0) {
          sendJson(
            response,
            {
              error: {
                message: "Upstream rejected sk-local-secret-key header-secret",
                code: "invalid_api_key",
              },
            },
            403,
          );
          return;
        }
        sendJson(response, {
          id: "resp_incomplete",
          object: "response",
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [],
        });
      });
      const runtime = testMemoryRuntime(servicesWith(serviceConfig(server.origin)));
      await selectAgent(scope, runtime, now);

      const httpFailure = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: (await readMaintenance(scope)).state.revision,
            action: { type: "run" },
          },
          runtime,
          now,
        ),
      );
      expect(httpFailure.error).toBe("Memory maintenance failed: http_status (HTTP 403)");
      expect(httpFailure.suggestions).toEqual([]);
      expect(httpFailure.lastRunAt).toBe("2026-12-23T09:00:00.000Z");
      expect(httpFailure.lastRunId).toEqual(expect.any(String));
      expect(JSON.stringify(httpFailure)).not.toContain("sk-local-secret-key");
      expect(JSON.stringify(httpFailure)).not.toContain("header-secret");
      expect(JSON.stringify(httpFailure)).not.toContain("Upstream rejected");
      const storedHttp = await readMaintenance(scope);
      expect(storedHttp.endpoint).toBe(server.origin);
      expect(storedHttp.state.error).toBe(httpFailure.error);
      expect(storedHttp.state.lastRunId).toBe(httpFailure.lastRunId);
      expect(storedHttp.entries).toEqual([original]);

      const incompleteFailure = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: httpFailure.revision,
            action: { type: "run" },
          },
          runtime,
          now + 1000,
        ),
      );
      expect(incompleteFailure.error).toBe(
        "Memory maintenance failed: incomplete_output (max_output_tokens)",
      );
      expect(incompleteFailure.suggestions).toEqual([]);
      expect(incompleteFailure.lastRunAt).toBe("2026-12-23T09:00:01.000Z");
      expect(incompleteFailure.lastRunId).toEqual(expect.any(String));
      expect(incompleteFailure.lastRunId).not.toBe(httpFailure.lastRunId);
      expect(JSON.stringify(incompleteFailure)).not.toContain("sk-local-secret-key");
      expect(JSON.stringify(incompleteFailure)).not.toContain("header-secret");
      expect(JSON.stringify(incompleteFailure)).not.toContain("Upstream rejected");
      const storedIncomplete = await readMaintenance(scope);
      expect(storedIncomplete.state.error).toBe(incompleteFailure.error);
      expect(storedIncomplete.state.lastRunId).toBe(incompleteFailure.lastRunId);
      expect(storedIncomplete.entries).toEqual([original]);
      expect(server.requests).toHaveLength(2);
    } finally {
      await server?.close();
      await rm(base, { recursive: true, force: true });
    }
  });

  it("supports manual maintenance reading a repository fact and leaves knowledge unchanged for an empty proposal", async () => {
    const now = Date.parse("2026-12-23T09:00:00.000Z");
    const { base, scope } = await tempProject();
    let server: LoopbackServer | undefined;
    try {
      await writeRepositoryFact(scope.workspaceRoot);
      const original = await addMemory(scope, "Package manager", "The repository uses npm.");
      server = await startLoopback((_request, response, round) => {
        if (round === 0) {
          sendJson(
            response,
            responseForToolCalls([
              { id: "call_read", name: "read", arguments: { path: "package.json" } },
              { id: "call_knowledge", name: "cox_project_knowledge_read", arguments: {} },
            ]),
          );
          return;
        }
        sendJson(
          response,
          responseForToolCalls([
            {
              id: "call_propose",
              name: "cox_project_knowledge_propose",
              arguments: { suggestions: [] },
            },
          ]),
        );
      });
      const runtime = testMemoryRuntime(servicesWith(serviceConfig(server.origin)));
      const selected = await selectAgent(scope, runtime, now, "off");

      const result = await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: selected.revision,
            action: { type: "run" },
          },
          runtime,
          now,
        ),
      );
      expect(result.suggestions).toEqual([]);
      expect(result.originals).toEqual([]);
      expect(result.canUndo).toBe(false);
      expect(result.error).toBeNull();
      expect(result.lastRunAt).toBe("2026-12-23T09:00:00.000Z");
      expect(result.lastRunId).toEqual(expect.any(String));
      expect((await readKnowledge(scope)).entries).toEqual([original]);
      expect(server.requests).toHaveLength(2);
      const firstBody = JSON.parse(server.requests[0]!.body) as Record<string, unknown>;
      expect(firstBody.reasoning).toEqual({ effort: "high" });
      expect(server.requests[0]!.body).toContain("cox_project_knowledge_propose");
      expect(server.requests[0]!.body).toContain("cox_project_knowledge_read");
      expect(server.requests[0]!.body).toContain(original.id);
      expect(server.requests[1]!.body).toContain("pnpm@10.0.0");
      expect(server.requests[1]!.body).toContain("package.json");
    } finally {
      await server?.close();
      await rm(base, { recursive: true, force: true });
    }
  });
});
