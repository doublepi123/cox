// @effect-diagnostics nodeBuiltinImport:off - Native fixture drives the omp CLI over raw RPC with a loopback model server.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2TurnItem,
  type OrchestrationV2WorkflowGraph,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { deriveRunningSubagentCount } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { it } from "vite-plus/test";
import { OmpAdapterDriver } from "./adapter.ts";
import { isSupportedOmpVersion } from "./compatibility.ts";
import {
  assertExpectedOmpVersion,
  nativeFixtureDirectory,
  nativeOmpLauncher,
  ompNativeEnvironment,
  probeOmpVersion,
} from "./ompNativeTestkit.ts";
import { prepareOmpConfiguration } from "./configuration.ts";
import { checkOmpProviderStatus } from "./status.ts";

const ModelRequest = Schema.Struct({
  model: Schema.String,
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown })),
});
const decodeModelRequest = Schema.decodeUnknownSync(ModelRequest);

const WORKPOOL_SCRIPT =
  'const pool = await workpool("task", { name: "fixture-pool", freshAgents: false });\n' +
  'await pool.push("ITEM_ALPHA", "ITEM_BETA");';

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof part.text === "string"
      ) {
        return part.text;
      }
      return "";
    })
    .join("\n");
}

it.skipIf(!nativeOmpLauncher)(
  "projects real Workpool batches, worker reuse and sequential edges into the workflow graph",
  async (context) => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const workerBatches: Array<{ readonly batchId: string; readonly item: string }> = [];
    const releaseRoot = Promise.withResolvers<void>();
    let responseSequence = 0;
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on("end", () => {
        void (async () => {
          if (request.method !== "POST") {
            if (request.url !== "/v1/models") {
              response.writeHead(404).end();
              return;
            }
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({ object: "list", data: [{ id: "fixture", object: "model" }] }),
            );
            return;
          }
          const parsed = decodeModelRequest(JSON.parse(body));
          assert.equal(parsed.model, "fixture");
          responseSequence += 1;
          const chunk = (delta: object, finish: string | null) =>
            `data: ${JSON.stringify({
              id: `fixture-${responseSequence}`,
              object: "chat.completion.chunk",
              created: 1,
              model: "fixture",
              choices: [{ index: 0, delta, finish_reason: finish }],
            })}\n\n`;
          const writeToolCall = (name: string, args: object) => {
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.write(
              chunk(
                {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: `call-${responseSequence}`,
                      type: "function",
                      function: { name, arguments: JSON.stringify(args) },
                    },
                  ],
                },
                null,
              ),
            );
            response.write(chunk({}, "tool_calls"));
            response.end("data: [DONE]\n\n");
          };
          const writeText = (text: string) => {
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.write(chunk({ role: "assistant", content: text }, null));
            response.write(chunk({}, "stop"));
            response.end("data: [DONE]\n\n");
          };
          const lastUser = parsed.messages.findLast((message) => message.role === "user");
          const userText = messageText(lastUser?.content);
          const batch = /<workpool\b[^>]*\bbatch="([^"]+)"/.exec(userText);
          if (batch !== null) {
            const batchId = batch[1];
            assert(batchId);
            const item = /## Item 1\r?\n([^\r\n]+)/.exec(userText)?.[1]?.trim() ?? "";
            workerBatches.push({ batchId, item });
            writeToolCall("yield", { key: 1, data: `DONE_${item}` });
            return;
          }
          const rootTurn = parsed.messages.some(
            (message) =>
              message.role === "user" && messageText(message.content).includes("QA_WORKPOOL"),
          );
          if (!rootTurn) {
            writeText("DONE_FIXTURE");
            return;
          }
          const hasToolResult = parsed.messages.some(
            (message) => message.role === "tool" || message.role === "toolResult",
          );
          if (!hasToolResult) {
            writeToolCall("eval", { language: "js", code: WORKPOOL_SCRIPT });
            return;
          }
          await releaseRoot.promise;
          writeText("DONE_QA_WORKPOOL");
        })().catch((error: unknown) => {
          response.destroy(error instanceof Error ? error : new Error(String(error)));
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const temporary = yield* nativeFixtureDirectory("omp-workflow-native-");
          const agent = path.join(temporary, "agent");
          const workspace = path.join(temporary, "workspace");
          yield* fs.makeDirectory(agent);
          yield* fs.makeDirectory(workspace);
          const environment = ompNativeEnvironment(temporary, agent);
          const version = yield* Effect.promise(() => probeOmpVersion(launcher, environment));
          if (compareSemverVersions(version, "19.8.6") < 0) {
            return { type: "skip" as const, version };
          }
          yield* fs.writeFileString(
            path.join(agent, "config.yml"),
            JSON.stringify({
              modelRoles: { default: "fixture/fixture" },
              retry: { enabled: false, maxRetries: 0 },
              task: { maxConcurrency: 2 },
              eval: { workpool: { freshAgents: false } },
            }),
          );
          yield* fs.writeFileString(
            path.join(agent, "models.yml"),
            JSON.stringify({
              providers: {
                fixture: {
                  baseUrl: `http://127.0.0.1:${address.port}/v1`,
                  api: "openai-completions",
                  apiKey: "offline-fixture",
                  models: [
                    {
                      id: "fixture",
                      name: "Fixture",
                      contextWindow: 32000,
                      maxTokens: 1024,
                      reasoning: false,
                    },
                  ],
                },
              },
            }),
          );
          const instanceId = ProviderInstanceId.make("omp-workflow-native");
          const config = {
            ...OmpAdapterDriver.defaultConfig(),
            enabled: true,
            binaryPath: launcher,
            agentDir: agent,
            taskMaxConcurrency: 1,
            launchArgs:
              "--no-extensions --no-skills --no-rules --no-context-files --no-title --no-lsp --no-pty --no-judge --no-spotlight --no-prewalk --tools eval",
          };
          const prepared = yield* prepareOmpConfiguration(
            config,
            environment,
            temporary,
            instanceId,
          );
          const inventory = yield* checkOmpProviderStatus(prepared, workspace);
          assert(
            inventory?.installed &&
              inventory.models.some((model) => model.slug === "fixture/fixture"),
          );
          assert(typeof inventory.version === "string" && isSupportedOmpVersion(inventory.version));
          assertExpectedOmpVersion(inventory.version);
          const adapter = yield* OmpAdapterDriver.create({
            instanceId,
            displayName: undefined,
            enabled: true,
            environment: [],
            config,
          }).pipe(Effect.provideService(HostProcess.Environment, environment));
          const threadId = ThreadId.make("omp-workflow-native-thread");
          const modelSelection = { instanceId, model: "fixture/fixture" };
          const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "approval-required",
            interactionMode: "default",
            cwd: workspace,
          });
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("omp-workflow-native-session"),
            modelSelection,
            runtimePolicy,
          });
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
          const captured: ProviderAdapter.ProviderAdapterV2Event[] = [];
          yield* runtime.events.pipe(
            Stream.runForEach((event) => {
              captured.push(event);
              return Queue.offer(events, event);
            }),
            Effect.forkScoped,
          );
          let providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection,
            runtimePolicy,
          });
          const now = yield* DateTime.now;
          const appThread = {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("omp-workflow-native-project"),
            title: "Native OMP workpool fixture",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          } satisfies OrchestrationV2AppThread;
          yield* runtime.startTurn({
            appThread,
            threadId,
            runId: RunId.make("run-1"),
            runOrdinal: 1,
            providerTurnOrdinal: 1,
            attemptId: RunAttemptId.make("attempt-1"),
            rootNodeId: NodeId.make("node-1"),
            providerThread,
            message: {
              messageId: MessageId.make("message-1"),
              text: "QA_WORKPOOL",
              attachments: [],
              createdBy: "user",
              creationSource: "web",
            },
            modelSelection,
            runtimePolicy,
          });
          const approvals = new Set<string>();
          const items = new Map<string, OrchestrationV2TurnItem>();
          let peakWorkers = 0;
          let completedGraph: OrchestrationV2WorkflowGraph | undefined;
          let observedRunningState = false;
          let rootTerminal = false;
          while (!(rootTerminal && completedGraph !== undefined)) {
            const event = yield* Queue.take(events);
            if (event.type === "provider_thread.updated") providerThread = event.providerThread;
            if (
              event.type === "runtime_request.updated" &&
              event.runtimeRequest.status === "pending" &&
              !approvals.has(event.runtimeRequest.id)
            ) {
              approvals.add(event.runtimeRequest.id);
              yield* runtime.respondToRuntimeRequest({
                requestId: event.runtimeRequest.id,
                decision: "accept",
              });
            }
            if (event.type === "turn_item.updated" && event.turnItem.type === "subagent") {
              items.set(event.turnItem.id, event.turnItem);
              peakWorkers = Math.max(
                peakWorkers,
                deriveRunningSubagentCount({ providerThreads: [], turnItems: [...items.values()] }),
              );
            }
            if (event.type === "subagent.updated") {
              const graph = event.subagent.workflow?.graph;
              if (graph !== undefined) {
                if (graph.nodes.some((node) => node.state === "running"))
                  observedRunningState = true;
                if (
                  graph.status === "completed" &&
                  graph.nodes.length >= 2 &&
                  graph.nodes.every((node) => node.state === "completed")
                ) {
                  completedGraph = graph;
                  releaseRoot.resolve();
                }
              }
            }
            if (event.type === "turn.terminal" && event.runOrdinal === 1) {
              assert.equal(event.status, "completed", JSON.stringify(event));
              rootTerminal = true;
            }
          }
          const graph = completedGraph;
          assert(graph);
          assert.equal(
            workerBatches.length,
            2,
            `Expected two real workpool batches: ${JSON.stringify(workerBatches)}`,
          );
          const firstBatch = workerBatches[0];
          const secondBatch = workerBatches[1];
          assert(firstBatch);
          assert(secondBatch);
          assert.equal(firstBatch.item, "ITEM_ALPHA");
          assert.equal(secondBatch.item, "ITEM_BETA");
          assert.notEqual(firstBatch.batchId, secondBatch.batchId);
          const workerTaskId = firstBatch.batchId.replace(/-b\d+$/, "");
          assert.notEqual(workerTaskId, firstBatch.batchId);
          assert.equal(secondBatch.batchId.replace(/-b\d+$/, ""), workerTaskId);
          assert(
            captured.some(
              (event) =>
                event.type === "subagent.updated" &&
                event.subagent.workflow === undefined &&
                event.subagent.nativeTaskRef?.nativeId === workerTaskId,
            ),
            `Expected the real worker subagent ${workerTaskId} to be projected`,
          );
          assert.equal(peakWorkers, 1, "The Cox overlay limits the pool to one running worker");
          assert.equal(observedRunningState, true, "Expected a live running Workpool batch state");
          assert.equal(graph.status, "completed", JSON.stringify(graph));
          assert.deepEqual(
            graph.nodes.map((node) => node.id).sort(),
            [firstBatch.batchId, secondBatch.batchId].sort(),
            JSON.stringify(graph.nodes),
          );
          for (const node of graph.nodes) {
            assert.equal(
              node.taskId,
              workerTaskId,
              `Node ${node.id} must link to worker task ${workerTaskId}: ${JSON.stringify(node)}`,
            );
            assert.equal(
              node.state,
              "completed",
              `Node ${node.id} must be completed: ${JSON.stringify(node)}`,
            );
          }
          assert(
            graph.edges.some(
              (edge) => edge.from === firstBatch.batchId && edge.to === secondBatch.batchId,
            ),
            `Expected sequential worker reuse edge ${firstBatch.batchId} -> ${secondBatch.batchId}: ${JSON.stringify(graph.edges)}`,
          );
          assert.equal(rootTerminal, true);
          return { type: "ran" as const };
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              IdAllocator.layer,
              McpProviderSessions.layer,
              TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
            ),
          ),
          Effect.timeout("100 seconds"),
        ),
      );
      if (outcome.type === "skip") {
        context.skip(`requires omp 19.8.6 or newer; launcher reported ${outcome.version}`);
        return;
      }
    } finally {
      releaseRoot.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
