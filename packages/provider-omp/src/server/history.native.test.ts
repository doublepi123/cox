// @effect-diagnostics nodeBuiltinImport:off - Native fixture drives the omp CLI over raw RPC with a loopback model server.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import {
  CheckpointId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2OmoHistoryAction,
  type OrchestrationV2OmoHistoryResult,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { it } from "vite-plus/test";
import { OmpAdapterDriver } from "./adapter.ts";
import { isSupportedOmpVersion } from "./compatibility.ts";
import {
  assertExpectedOmpVersion,
  nativeFixtureDirectory,
  nativeOmpLauncher,
  ompNativeEnvironment,
} from "./ompNativeTestkit.ts";
import { prepareOmpConfiguration } from "./configuration.ts";
import { checkOmpProviderStatus } from "./status.ts";

it.skipIf(!nativeOmpLauncher)(
  "inspects, edits, continues, navigates and recovers OMP history branches",
  async () => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const bodies: string[] = [];
    const path = await Effect.runPromise(Path.Path.pipe(Effect.provide(NodeServices.layer)));
    let workspace = "";
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on("end", () => {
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
        bodies.push(body);
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({
            id: `fixture-${bodies.length}`,
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        response.write(chunk({ role: "assistant", content: `ANSWER-${bodies.length}` }, null));
        response.write(chunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
    });
    const listening = Promise.withResolvers<void>();
    server.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const temporary = yield* nativeFixtureDirectory("omp-native-history-");
          const agent = path.join(temporary, "agent");
          workspace = path.join(temporary, "workspace");
          yield* fs.makeDirectory(agent);
          yield* fs.makeDirectory(workspace);
          const cancelMarker = path.join(workspace, "cancel-history");
          const historyProbe = path.join(temporary, "history-probe.ts");
          yield* fs.writeFileString(
            historyProbe,
            [
              'import { existsSync } from "node:fs";',
              "export default function (pi) {",
              `  pi.on("session_before_tree", () => existsSync(${JSON.stringify(cancelMarker)}) ? { cancel: true } : undefined);`,
              "}",
            ].join("\n"),
          );
          yield* fs.writeFileString(
            path.join(agent, "config.yml"),
            JSON.stringify({
              modelRoles: { default: "fixture/fixture" },
              retry: { enabled: false, maxRetries: 0 },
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
          const environment = ompNativeEnvironment(temporary, agent);
          const instanceId = ProviderInstanceId.make("omp-native-history");
          const config = {
            ...OmpAdapterDriver.defaultConfig(),
            enabled: true,
            binaryPath: launcher,
            agentDir: agent,
            launchArgs: [
              "--no-extensions",
              "--no-skills",
              "--no-rules",
              "--no-context-files",
              "--no-title",
              "--no-lsp",
              "--no-pty",
              "--no-judge",
              "--no-spotlight",
              "--no-prewalk",
              "--tools",
              "read,write",
              "--extension",
              JSON.stringify(historyProbe),
            ].join(" "),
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
            inventory?.message ?? "OMP did not expose the offline fixture model.",
          );
          assert(typeof inventory.version === "string" && isSupportedOmpVersion(inventory.version));
          assertExpectedOmpVersion(inventory.version);
          const modern = compareSemverVersions(inventory.version, "19.8.6") >= 0;
          const adapter = yield* OmpAdapterDriver.create({
            instanceId,
            displayName: undefined,
            enabled: true,
            environment: [],
            config,
          }).pipe(Effect.provideService(HostProcess.Environment, environment));
          const capabilities = yield* adapter.getCapabilities();
          assert.equal(capabilities.threads.canUseOmoHistory, true);
          const threadId = ThreadId.make("omp-native-history-thread");
          const modelSelection = {
            instanceId,
            model: "fixture/fixture",
            options: [
              { id: "ompSessionCompaction", value: "off" },
              ...(modern ? [{ id: "ompSessionLongContext", value: "on" }] : []),
            ],
          };
          const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: workspace,
          });
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("omp-native-history-session"),
            modelSelection,
            runtimePolicy,
          });
          const continuations = yield* ProviderContinuationRequests.ProviderContinuationRequests;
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
            projectId: ProjectId.make("omp-native-history-project"),
            title: "Native OMP history fixture",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: "full-access",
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
          const turns = new Map<string, OrchestrationV2ProviderTurn>();
          let ordinal = 0;
          const startTurn = (text: string, continuation = false) =>
            Effect.gen(function* () {
              ordinal += 1;
              yield* runtime.startTurn({
                appThread,
                threadId,
                runId: RunId.make(`run-${ordinal}`),
                runOrdinal: ordinal,
                providerTurnOrdinal: ordinal,
                attemptId: RunAttemptId.make(`attempt-${ordinal}`),
                rootNodeId: NodeId.make(`node-${ordinal}`),
                providerThread,
                message: {
                  messageId: MessageId.make(`message-${ordinal}`),
                  text,
                  attachments: [],
                  createdBy: continuation ? "agent" : "user",
                  creationSource: continuation ? "provider" : "web",
                },
                modelSelection,
                runtimePolicy,
              });
              return ordinal;
            });
          const settle = (runOrdinal: number) =>
            Effect.gen(function* () {
              while (true) {
                const event = yield* Queue.take(events);
                if (event.type === "provider_thread.updated") providerThread = event.providerThread;
                if (event.type === "provider_turn.updated")
                  turns.set(event.providerTurn.id, event.providerTurn);
                if (event.type === "turn.terminal" && event.runOrdinal === runOrdinal) {
                  assert.equal(event.status, "completed", JSON.stringify(event));
                  return;
                }
              }
            });
          const history = Effect.fnUntraced(function* (action: OrchestrationV2OmoHistoryAction) {
            const omoHistory = runtime.omoHistory;
            if (omoHistory === undefined) return yield* Effect.die("OMP history is unavailable");
            const operation = yield* omoHistory({
              providerThread,
              action,
              throughRunOrdinal: ordinal,
            });
            providerThread = operation.providerThread;
            return operation.result;
          });
          const snapshot = (action: OrchestrationV2OmoHistoryAction) =>
            Effect.filterOrElse(
              history(action),
              (result): result is Extract<OrchestrationV2OmoHistoryResult, { type: "history" }> =>
                result.type === "history",
              () => Effect.die("Expected OMP history rather than an HTML export"),
            );
          const firstRun = yield* startTurn("FIRST_PROMPT");
          yield* settle(firstRun);
          const inspected = yield* snapshot({ type: "inspect" });
          assert.equal(inspected.outcome, "inspected");
          const inspectedLeaf = inspected.leafId;
          assert(inspectedLeaf);
          assert(inspected.messages.some((message) => message.text === "FIRST_PROMPT"));
          const answer = inspected.messages.findLast((message) => message.role === "assistant");
          assert(answer);
          assert(answer.text.includes("ANSWER-1"));
          if (modern) assert.equal(inspected.canContinue, true);

          const exported = yield* history({ type: "export" });
          assert(exported.type === "export");
          const exportPayload =
            /<script id="session-data" type="application\/json">([^<]+)<\/script>/.exec(
              exported.html,
            )?.[1];
          const exportedText =
            exported.html.includes("FIRST_PROMPT") || exportPayload === undefined
              ? exported.html
              : Buffer.from(exportPayload, "base64").toString("utf8");
          assert(exportedText.includes("FIRST_PROMPT"));

          const beforeStale = bodies.length;
          const stale = yield* history({
            type: "edit",
            entryId: answer.id,
            text: "STALE-EDIT",
            expectedLeafId: "not-the-current-leaf",
          }).pipe(Effect.flip);
          assert(stale.message.includes("stale_leaf"));
          assert.equal(bodies.length, beforeStale);
          const sourceFile = providerThread.nativeThreadRef?.nativeId;
          assert(sourceFile);
          assert(!(yield* fs.readFileString(sourceFile)).includes("STALE-EDIT"));

          const edited = yield* snapshot({
            type: "edit",
            entryId: answer.id,
            text: "EDITED-ANSWER",
            expectedLeafId: inspectedLeaf,
          });
          assert.equal(edited.outcome, "edited");
          const editedLeaf = edited.leafId;
          assert(editedLeaf);
          assert.notEqual(editedLeaf, inspectedLeaf);
          assert.equal(edited.messages.at(-1)?.text, "EDITED-ANSWER");
          assert(edited.branches.some((branch) => branch.label.includes("ANSWER-1")));
          const editedText = yield* fs.readFileString(
            providerThread.nativeThreadRef?.nativeId ?? sourceFile,
          );
          assert(editedText.includes("ANSWER-1"));
          assert(editedText.includes("EDITED-ANSWER"));

          const unchanged = yield* snapshot({
            type: "edit",
            entryId: editedLeaf,
            text: "EDITED-ANSWER",
            expectedLeafId: editedLeaf,
          });
          assert.equal(unchanged.outcome, "unchanged");
          assert.equal(unchanged.leafId, editedLeaf);

          let continuedByHistory = false;
          if (modern && edited.canContinue) {
            continuedByHistory = true;
            const continued = yield* snapshot({
              type: "continue",
              expectedLeafId: editedLeaf,
            });
            assert.equal(continued.outcome, "continued");
            const wake = yield* continuations.take.pipe(Effect.timeout("30 seconds"));
            assert.equal(wake.threadId, threadId);
            assert.equal(wake.providerThreadId, providerThread.id);
            const continuationRun = yield* startTurn("", true);
            yield* settle(continuationRun);
            assert(bodies.at(-1)?.includes("EDITED-ANSWER"));
            assert(!bodies.at(-1)?.includes("ANSWER-1"));
            const afterContinue = yield* snapshot({ type: "inspect" });
            assert(afterContinue.messages.some((message) => message.text === "EDITED-ANSWER"));
          }

          const beforeNavigation = yield* snapshot({ type: "inspect" });
          const originalBranch = beforeNavigation.branches.find(
            (branch) =>
              branch.label.includes("ANSWER-1") && branch.entryId !== beforeNavigation.leafId,
          );
          assert(originalBranch, JSON.stringify(beforeNavigation.branches));
          const navigationLeaf = beforeNavigation.leafId;
          assert(navigationLeaf);
          const resumed = yield* snapshot({
            type: "resume",
            entryId: originalBranch.entryId,
            expectedLeafId: navigationLeaf,
          });
          assert.equal(resumed.outcome, "navigated");
          assert.equal(resumed.leafId, originalBranch.entryId);
          assert(resumed.messages.some((message) => message.text === "FIRST_PROMPT"));
          assert(resumed.messages.some((message) => message.text.includes("ANSWER-1")));
          assert(!resumed.messages.some((message) => message.text === "EDITED-ANSWER"));
          const resumedLeaf = resumed.leafId;
          assert(resumedLeaf);

          const alternate =
            resumed.branches.find(
              (branch) => branch.entryId !== resumedLeaf && branch.label.includes("EDITED-ANSWER"),
            ) ??
            resumed.branches.find(
              (branch) => branch.entryId !== resumedLeaf && branch.label.includes("ANSWER-2"),
            );
          assert(alternate, JSON.stringify(resumed.branches));
          yield* fs.writeFileString(cancelMarker, "");
          const cancelled = yield* snapshot({
            type: "resume",
            entryId: alternate.entryId,
            expectedLeafId: resumedLeaf,
          });
          assert.equal(cancelled.outcome, "cancelled");
          assert.equal(cancelled.leafId, resumedLeaf);
          assert.deepEqual(cancelled.messages, resumed.messages);
          yield* fs.remove(cancelMarker);

          const navigated = yield* snapshot({
            type: "resume",
            entryId: alternate.entryId,
            expectedLeafId: resumedLeaf,
          });
          assert.equal(navigated.outcome, "navigated");
          assert.equal(navigated.leafId, alternate.entryId);
          assert(
            navigated.messages.some(
              (message) => message.text === "EDITED-ANSWER" || message.text.includes("ANSWER-2"),
            ),
          );
          const secondRun = yield* startTurn("SECOND_PROMPT");
          yield* settle(secondRun);

          const recorded = [...turns.values()]
            .filter((turn) => turn.providerThreadId === providerThread.id)
            .sort((left, right) => left.ordinal - right.ordinal);
          const rollbackTarget = recorded.at(-2);
          assert(rollbackTarget);
          const rolledBack = yield* runtime.rollbackThread({
            providerThread,
            target: {
              type: "provider_turn",
              checkpointId: CheckpointId.make("omp-history-checkpoint"),
              appRunOrdinal: rollbackTarget.ordinal,
              providerTurn: rollbackTarget,
            },
            providerThreadTurns: recorded,
          });
          providerThread = rolledBack.providerThread;
          const forkFile = providerThread.nativeThreadRef?.nativeId;
          assert(forkFile);
          assert.notEqual(forkFile, sourceFile);
          assert(providerThread.nativeMetadata?.omoHistoryFiles?.includes(sourceFile));
          const forkHistory = yield* snapshot({ type: "inspect" });
          const archivedBranch = forkHistory.branches.find(
            (branch) => branch.entryId.startsWith("archive-") && branch.label.includes("ANSWER-1"),
          );
          assert(archivedBranch, JSON.stringify(forkHistory.branches));
          const forkLeaf = forkHistory.leafId;
          const rejected = yield* history({
            type: "resume",
            entryId: sourceFile,
            expectedLeafId: forkLeaf,
          }).pipe(Effect.flip);
          assert(rejected.message.includes("not_found"));

          yield* fs.writeFileString(cancelMarker, "");
          const cancelledArchive = yield* snapshot({
            type: "resume",
            entryId: archivedBranch.entryId,
            expectedLeafId: forkLeaf,
          });
          assert.equal(cancelledArchive.outcome, "cancelled");
          assert.deepEqual(cancelledArchive.messages, forkHistory.messages);
          assert.equal(providerThread.nativeThreadRef?.nativeId, forkFile);
          yield* fs.remove(cancelMarker);
          const recovered = yield* snapshot({ type: "inspect" });
          const confirmedLeaf = recovered.leafId;
          assert(confirmedLeaf);
          assert.equal(cancelledArchive.leafId, confirmedLeaf);
          assert.deepEqual(recovered.messages, forkHistory.messages);
          assert.deepEqual(cancelledArchive.messages, recovered.messages);
          assert.equal(providerThread.nativeThreadRef?.nativeId, forkFile);

          const archived = yield* snapshot({
            type: "resume",
            entryId: archivedBranch.entryId,
            expectedLeafId: confirmedLeaf,
          });
          assert.equal(archived.outcome, "navigated");
          assert.equal(providerThread.nativeThreadRef?.nativeId, sourceFile);
          assert(archived.messages.some((message) => message.text.includes("ANSWER-1")));
          assert(!archived.messages.some((message) => message.text === "EDITED-ANSWER"));
          assert(
            archived.branches.some(
              (branch) =>
                branch.entryId.startsWith("archive-") &&
                branch.label.startsWith("Prior session · "),
            ),
          );
          yield* Effect.logInfo(
            "OMP_NATIVE_HISTORY_RESULT",
            JSON.stringify({
              modern,
              inspected: true,
              edited: true,
              continued: continuedByHistory,
              navigated: true,
              exported: true,
              archiveRecovered: true,
              events: captured.length,
            }),
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              IdAllocator.layer,
              McpProviderSessions.layer,
              ProviderContinuationRequests.layer,
              TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
            ),
          ),
          Effect.timeout("120 seconds"),
        ),
      );
    } finally {
      server.closeAllConnections();
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      await closed.promise;
    }
  },
);
