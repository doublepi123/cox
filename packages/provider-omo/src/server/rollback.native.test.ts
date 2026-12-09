import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { createServer } from "node:http";
import {
  CheckpointId,
  NodeId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2OmoHistoryAction,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "vite-plus/test";
import { OmoAdapterDriver } from "./adapter.ts";

const INSTANCE_ID = ProviderInstanceId.make("omo");

it.skipIf(!process.env.COX_OMO_NPM_TEST_LAUNCHER)(
  "rolls back and forks an OMO thread through the native adapter",
  async () => {
    const bodies: Array<string> = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        bodies.push(body);
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({
            id: `offline-${bodies.length}`,
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(chunk({ role: "assistant", content: `ANSWER-${bodies.length}` }, null));
        response.write(chunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Fixture port missing");
      await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-rollback-" });
          const agent = path.join(temporary, "agent");
          const workspace = path.join(temporary, "workspace");
          yield* fs.makeDirectory(path.join(temporary, ".cache"), { recursive: true });
          yield* fs.makeDirectory(agent);
          yield* fs.makeDirectory(workspace);
          const extension = path.join(temporary, "history-probe.ts");
          yield* fs.writeFileString(
            extension,
            `
import { existsSync } from "node:fs";
export default function (pi) {
  pi.on("session_before_tree", () => existsSync(${JSON.stringify(path.join(workspace, "cancel-history"))}) ? { cancel: true } : undefined);
}`,
          );
          yield* fs.writeFileString(
            path.join(agent, "settings.json"),
            JSON.stringify({
              enabledBuiltinExtensions: ["permission-system", "goal"],
              retry: { enabled: false },
              defaultProvider: "cox",
              defaultModel: "fixture",
            }),
          );
          yield* fs.writeFileString(
            path.join(agent, "models.json"),
            JSON.stringify({
              providers: {
                cox: {
                  baseUrl: `http://127.0.0.1:${address.port}/v1`,
                  api: "openai-completions",
                  apiKey: "offline-fixture",
                  models: [
                    { id: "fixture", name: "fixture", contextWindow: 200000, maxTokens: 1024 },
                  ],
                },
              },
            }),
          );
          const environment = {
            HOME: temporary,
            USERPROFILE: temporary,
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            XDG_CONFIG_HOME: temporary,
            XDG_CACHE_HOME: path.join(temporary, ".cache"),
            OMO_RUNTIME: "node",
            CI: "1",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: path.join(temporary, "gitconfig"),
          };
          const adapter = yield* OmoAdapterDriver.create({
            instanceId: INSTANCE_ID,
            displayName: undefined,
            enabled: true,
            environment: [],
            config: {
              ...OmoAdapterDriver.defaultConfig(),
              binaryPath: process.env.COX_OMO_NPM_TEST_LAUNCHER!,
              agentDir: agent,
              automaticMemory: false,
              launchArgs:
                "--no-extensions --no-skills --no-prompt-templates --no-themes --extension " +
                JSON.stringify(extension),
            },
          }).pipe(Effect.provideService(HostProcess.Environment, environment));
          const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: workspace,
          });
          const threadId = ThreadId.make("thread-omo-rollback");
          const modelSelection = { instanceId: INSTANCE_ID, model: "cox/fixture" };
          const sessionInput = {
            threadId,
            providerSessionId: ProviderSessionId.make("session-omo-rollback"),
            modelSelection,
            runtimePolicy,
          };
          const runtime = yield* adapter.openSession(sessionInput);
          const continuations = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
          yield* runtime.events.pipe(
            Stream.runForEach((event) => Queue.offer(events, event)),
            Effect.forkScoped,
          );
          const turns = new Map<string, OrchestrationV2ProviderTurn>();
          const ordinaryAssistantRows = new Map<string, string>();
          const acknowledgedAssistantRows = new Map<string, string>();
          const publishedHistory = new Array<OrchestrationV2ProviderThread>();
          let providerThread: OrchestrationV2ProviderThread = yield* runtime.ensureThread({
            threadId,
            modelSelection,
            runtimePolicy,
          });
          const now = yield* DateTime.now;
          const appThread = {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: "project:fixture:omo" as OrchestrationV2AppThread["projectId"],
            title: "OMO rollback",
            providerInstanceId: INSTANCE_ID,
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
          const turn = (runOrdinal: number, text: string, continuation = false) =>
            Effect.gen(function* () {
              const runId = RunId.make(`run-${runOrdinal}`);
              yield* runtime.startTurn({
                appThread,
                threadId,
                runId,
                runOrdinal,
                providerTurnOrdinal: runOrdinal,
                attemptId: RunAttemptId.make(`attempt-${runOrdinal}`),
                rootNodeId: NodeId.make(`node-${runOrdinal}`),
                providerThread,
                message: {
                  messageId: `message-${runOrdinal}` as never,
                  text,
                  attachments: [],
                  createdBy: continuation ? "agent" : "user",
                  creationSource: continuation ? "provider" : "web",
                },
                modelSelection,
                runtimePolicy,
              });
              while (true) {
                const event = yield* Queue.take(events);
                if (event.type === "provider_turn.updated")
                  turns.set(event.providerTurn.id, event.providerTurn);
                if (event.type === "provider_thread.updated") {
                  providerThread = event.providerThread;
                  if (providerThread.nativeMetadata?.omoHistory !== undefined)
                    publishedHistory.push(providerThread);
                }
                if (
                  event.type === "turn_item.updated" &&
                  event.turnItem.type === "assistant_message"
                ) {
                  const { id, nativeItemRef, status, text } = event.turnItem;
                  if (
                    status === "completed" &&
                    nativeItemRef?.fingerprint === "omo-session-entry"
                  ) {
                    expect(ordinaryAssistantRows.get(id)).toBe(text);
                    if (nativeItemRef.nativeId !== null)
                      acknowledgedAssistantRows.set(text, nativeItemRef.nativeId);
                  } else if (status === "completed") ordinaryAssistantRows.set(id, text);
                }
                if (event.type === "turn.terminal" && event.runOrdinal === runOrdinal) {
                  expect(event.status).toBe("completed");
                  return;
                }
              }
            });
          yield* turn(1, "ALPHA-TURN-ONE");
          yield* turn(2, "BRAVO-TURN-TWO");
          yield* Effect.yieldNow;
          const recorded = [...turns.values()]
            .filter((value) => value.providerThreadId === providerThread.id)
            .sort((a, b) => a.ordinal - b.ordinal);
          expect(recorded.map((value) => value.ordinal)).toEqual([1, 2]);

          const sourceFile = providerThread.nativeThreadRef?.nativeId;
          const rolledBack = yield* runtime.rollbackThread({
            providerThread,
            target: {
              type: "provider_turn",
              checkpointId: CheckpointId.make("checkpoint-1"),
              appRunOrdinal: 1,
              providerTurn: recorded[0]!,
            },
            providerThreadTurns: recorded,
          });
          providerThread = rolledBack.providerThread;
          expect(providerThread.nativeThreadRef?.nativeId).not.toBe(sourceFile);
          const beforeRollbackTurn = bodies.length;
          yield* turn(3, "CHARLIE-TURN-THREE");
          const afterRollback = bodies.slice(beforeRollbackTurn);
          expect(afterRollback.length).toBeGreaterThan(0);
          expect(afterRollback.at(-1)).toContain("ALPHA-TURN-ONE");
          expect(afterRollback.at(-1)).toContain("CHARLIE-TURN-THREE");
          for (const body of afterRollback) expect(body).not.toContain("BRAVO-TURN-TWO");

          const current = [...turns.values()]
            .filter((value) => value.providerThreadId === providerThread.id && value.ordinal !== 2)
            .sort((a, b) => a.ordinal - b.ordinal);
          expect(current.map((value) => value.ordinal)).toEqual([1, 3]);
          const forked = yield* runtime.forkThread({
            sourceProviderThread: providerThread,
            sourceProviderTurns: current,
            providerTurnId: current[0]!.id,
            targetThreadId: ThreadId.make("thread-omo-fork"),
          });
          const forkFile = forked.nativeThreadRef?.nativeId;
          expect(forkFile).toBeTypeOf("string");
          expect(forkFile).not.toBe(providerThread.nativeThreadRef?.nativeId);
          const forkTranscript = yield* fs.readFileString(forkFile!);
          expect(forkTranscript).toContain("ALPHA-TURN-ONE");
          expect(forkTranscript).not.toContain("BRAVO-TURN-TWO");
          expect(forkTranscript).not.toContain("CHARLIE-TURN-THREE");

          yield* runtime.resumeThread({ providerThread, modelSelection, runtimePolicy });
          const history = (action: OrchestrationV2OmoHistoryAction) =>
            runtime.omoHistory!({ providerThread, action, throughRunOrdinal: 3 });
          const inspect = (action: OrchestrationV2OmoHistoryAction = { type: "inspect" }) =>
            Effect.gen(function* () {
              const operation = yield* history(action);
              providerThread = operation.providerThread;
              if (operation.result.type !== "history") return yield* Effect.die("Expected history");
              return operation.result;
            });
          const currentHistory = yield* inspect();
          const answer = currentHistory.messages.at(-1)!;
          expect(answer.role).toBe("assistant");
          expect(acknowledgedAssistantRows.get(answer.text)).toBe(answer.id);
          const currentLeaf = currentHistory.leafId!;
          const edit = {
            type: "edit",
            entryId: answer.id,
            text: "REWRITTEN-REPLY",
            expectedLeafId: currentLeaf,
          } as const;
          const stale = yield* history({ ...edit, expectedLeafId: "prior-leaf" }).pipe(Effect.flip);
          expect(stale.message).toContain("stale_leaf");
          const empty = yield* history({ ...edit, text: "  " }).pipe(Effect.flip);
          expect(empty.message).toContain("[empty]");
          const cancelPath = path.join(workspace, "cancel-history");
          yield* fs.writeFileString(cancelPath, "");
          expect((yield* inspect(edit)).outcome).toBe("cancelled");
          expect(providerThread.nativeMetadata?.omoHistory).toBeUndefined();
          yield* fs.remove(cancelPath);

          const edited = yield* inspect(edit);
          expect(edited.outcome).toBe("edited");
          expect(edited.messages.at(-1)).toMatchObject({
            id: edited.leafId,
            text: "REWRITTEN-REPLY",
          });
          expect(providerThread.nativeMetadata?.omoHistory).toEqual({
            throughRunOrdinal: 3,
            leafId: edited.leafId,
            messages: edited.messages,
          });
          const editedThread = providerThread;
          expect((yield* history({ type: "inspect" })).providerThread).toEqual(editedThread);
          expect(edited.branches.some((branch) => branch.entryId === currentLeaf)).toBe(true);
          expect(
            (yield* inspect({ ...edit, entryId: edited.leafId!, expectedLeafId: edited.leafId! }))
              .outcome,
          ).toBe("unchanged");

          const archive = edited.branches.find((branch) => branch.entryId.startsWith("archive-"));
          expect(archive).toBeDefined();
          const rejected = yield* history({
            type: "resume",
            entryId: sourceFile!,
            expectedLeafId: edited.leafId!,
          }).pipe(Effect.flip);
          expect(rejected.message).toContain("not_found");
          const archived = yield* inspect({
            type: "resume",
            entryId: archive!.entryId,
            expectedLeafId: edited.leafId!,
          });
          expect(archived.outcome).toBe("navigated");
          expect(providerThread.nativeThreadRef?.nativeId).toBe(sourceFile);
          expect(archived.messages.map((message) => message.text)).toContain("BRAVO-TURN-TWO");
          const returnBranch = archived.branches.find(
            (branch) =>
              branch.entryId.startsWith("archive-") && branch.label.includes("REWRITTEN-REPLY"),
          );
          expect(returnBranch).toBeDefined();
          const resumed = yield* inspect({
            type: "resume",
            entryId: returnBranch!.entryId,
            expectedLeafId: archived.leafId!,
          });
          expect(resumed.messages).toEqual(edited.messages);
          expect(
            resumed.branches.map((branch) => branch.entryId),
            JSON.stringify(resumed.branches),
          ).toContain(currentLeaf);

          const selected = yield* inspect({
            type: "resume",
            entryId: currentLeaf,
            expectedLeafId: resumed.leafId!,
          });
          expect(selected.leafId).toBe(currentLeaf);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const reopened = yield* adapter.openSession({
                ...sessionInput,
                providerSessionId: ProviderSessionId.make("session-omo-history-reopened"),
              });
              const thread = yield* reopened.resumeThread({
                providerThread,
                modelSelection,
                runtimePolicy,
              });
              const response = yield* reopened.omoHistory!({
                providerThread: thread,
                action: { type: "inspect" },
                throughRunOrdinal: 3,
              });
              expect(response.result).toMatchObject({
                outcome: "inspected",
                messages: selected.messages,
                canContinue: selected.canContinue,
              });
            }),
          );

          const editedBranch = selected.branches.find(
            (branch) => branch.label === "REWRITTEN-REPLY",
          );
          expect(editedBranch).toBeDefined();
          const returnToEdit = yield* inspect({
            type: "resume",
            entryId: editedBranch!.entryId,
            expectedLeafId: currentLeaf,
          });
          expect(returnToEdit.canContinue).toBe(true);
          const exportsBefore = yield* fs.readDirectory(path.dirname(temporary));
          const exported = (yield* history({ type: "export" })).result;
          if (exported.type !== "export") return yield* Effect.die("Expected native HTML export");
          expect(exported.html.startsWith("<!DOCTYPE html>")).toBe(true);
          const payload =
            /<script id="session-data" type="application\/json">([^<]+)<\/script>/.exec(
              exported.html,
            )?.[1];
          expect(payload).toBeDefined();
          expect(Buffer.from(payload!, "base64").toString("utf8").includes("REWRITTEN-REPLY")).toBe(
            true,
          );
          const exportsAfter = yield* fs.readDirectory(path.dirname(temporary));
          expect(exportsAfter.filter((file) => file.startsWith("cox-omo-history-")).sort()).toEqual(
            exportsBefore.filter((file) => file.startsWith("cox-omo-history-")).sort(),
          );

          expect(
            (yield* inspect({ type: "continue", expectedLeafId: returnToEdit.leafId! })).outcome,
          ).toBe("continued");
          const wake = yield* continuations.take;
          expect(wake).toMatchObject({
            threadId,
            providerThreadId: providerThread.id,
            delivery: "adapter_buffered",
          });
          const busy = yield* history({ type: "inspect" }).pipe(Effect.flip);
          expect(busy.message).toContain("[streaming]");
          yield* turn(4, "", true);
          expect(publishedHistory).not.toContainEqual(editedThread);
          expect(bodies.at(-1)).toContain("REWRITTEN-REPLY");
          const continued = yield* inspect();
          expect(continued.messages.map((message) => message.role)).toEqual([
            "user",
            "assistant",
            "user",
            "assistant",
            "assistant",
          ]);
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
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
