import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { expect, it } from "vite-plus/test";
import { CommandId, MessageId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { OmpAdapterDriver } from "@t3tools/provider-omp/server";
import { OmoAdapterDriver } from "../../../../packages/provider-omo/src/server/adapter.ts";
import {
  nativeFixtureDirectory,
  nativeOmpLauncher,
  ompNativeEnvironment,
} from "../../../../packages/provider-omp/src/server/ompNativeTestkit.ts";
import { projectOmoHistory } from "../../../../packages/client-runtime/src/state/omoHistoryProjection.ts";
import { layerFromAdaptersEffect } from "./ProviderAdapterRegistry.ts";
import { enabledInstanceSettings, layerWithRegistry } from "./testkit/ProviderReplayHarness.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";

const variants = [
  {
    kind: "omo",
    label: "OMO",
    launcher: process.env.COX_OMO_NPM_TEST_LAUNCHER,
    driver: OmoAdapterDriver.driverKind,
    provider: "cox",
    model: "cox/fixture",
    scenarioName: "native-omo-history",
  },
  {
    kind: "omp",
    label: "OMP",
    launcher: nativeOmpLauncher,
    driver: OmpAdapterDriver.driverKind,
    provider: "fixture",
    model: "fixture/fixture",
    scenarioName: "native-omp-history",
  },
] as const;

for (const variant of variants) {
  const launcher = variant.launcher;
  it.skipIf(!launcher)(
    `edits, continues, and restores an ${variant.label} branch in the Cox timeline`,
    async () => {
      if (!launcher) throw new Error("Missing native launcher");
      const bodies: Array<string> = [];
      await Effect.runPromise(
        Effect.gen(function* () {
          const server = yield* HttpServer.HttpServer;
          const address = server.address;
          if (!NetAddress.isInetAddress(address)) throw new Error("Expected TCP server");
          yield* server.serve(
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest;
              const body = yield* request.text;
              if (variant.kind === "omp") {
                if (request.method !== "POST" || !request.url.includes("completions")) {
                  return HttpServerResponse.text(JSON.stringify({ object: "list", data: [] }), {
                    contentType: "application/json",
                  });
                }
                if (!body.includes("FIRST-PROMPT")) {
                  return HttpServerResponse.text("{}", { status: 404 });
                }
              }
              bodies.push(body);
              const chunk = (delta: object, finish: string | null) =>
                `data: ${JSON.stringify({
                  id: `offline-${bodies.length}`,
                  object: "chat.completion.chunk",
                  created: 1,
                  model: "fixture",
                  choices: [{ index: 0, delta, finish_reason: finish }],
                })}\n\n`;

              return HttpServerResponse.text(
                chunk({ role: "assistant", content: `ANSWER-${bodies.length}` }, null) +
                  chunk({}, "stop") +
                  "data: [DONE]\n\n",
                { contentType: "text/event-stream" },
              );
            }),
          );
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const temporary = yield* variant.kind === "omo"
            ? fs.makeTempDirectoryScoped({ prefix: "cox-omo-rollback-" })
            : nativeFixtureDirectory("omp-native-history-");
          const agent = path.join(temporary, "agent");
          const workspace = path.join(temporary, "workspace");
          yield* fs.makeDirectory(path.join(temporary, ".cache"), { recursive: true });
          yield* fs.makeDirectory(agent);
          yield* fs.makeDirectory(workspace);
          const gitInit = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).exitCode(
            ChildProcess.make("git", ["init", "-q"], { cwd: workspace }),
          );
          expect(Number(gitInit)).toBe(0);
          const models = JSON.stringify({
            providers: {
              [variant.provider]: {
                baseUrl: `http://127.0.0.1:${address.port}/v1`,
                api: "openai-completions",
                apiKey: "offline-fixture",
                models: [
                  { id: "fixture", name: "fixture", contextWindow: 200000, maxTokens: 1024 },
                ],
              },
            },
          });
          if (variant.kind === "omo") {
            yield* fs.writeFileString(
              path.join(agent, "settings.json"),
              JSON.stringify({
                enabledBuiltinExtensions: ["permission-system", "goal"],
                retry: { enabled: false },
                defaultProvider: "cox",
                defaultModel: "fixture",
              }),
            );
            yield* fs.writeFileString(path.join(agent, "models.json"), models);
          } else {
            yield* fs.writeFileString(
              path.join(agent, "config.yml"),
              JSON.stringify({
                modelRoles: { default: "fixture/fixture" },
                retry: { enabled: false },
                defaultProvider: "cox",
                defaultModel: "fixture",
              }),
            );
            yield* fs.writeFileString(path.join(agent, "models.yml"), models);
          }
          const environment =
            variant.kind === "omo"
              ? {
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
                }
              : ompNativeEnvironment(temporary, agent);

          const instanceId = ProviderInstanceId.make(variant.kind);
          const modelSelection = { instanceId, model: variant.model };
          const registry = layerFromAdaptersEffect(
            (variant.kind === "omo"
              ? OmoAdapterDriver.create({
                  instanceId,
                  displayName: undefined,
                  enabled: true,
                  environment: [],
                  config: {
                    ...OmoAdapterDriver.defaultConfig(),
                    binaryPath: launcher,
                    agentDir: agent,
                    automaticMemory: false,
                    launchArgs: "--no-extensions --no-skills --no-prompt-templates --no-themes",
                  },
                })
              : OmpAdapterDriver.create({
                  instanceId,
                  displayName: undefined,
                  enabled: true,
                  environment: [],
                  config: {
                    ...OmpAdapterDriver.defaultConfig(),
                    binaryPath: launcher,
                    agentDir: agent,
                    launchArgs:
                      "--no-extensions --no-skills --no-title --no-judge --no-lsp --no-spotlight --no-prewalk --no-pty --no-context-files",
                  },
                })
            ).pipe(
              Effect.map((adapter) => [adapter]),
              Effect.provideService(HostProcess.Environment, environment),
              Effect.provide(
                Layer.mergeAll(
                  IdAllocator.layer,
                  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
                  NodeServices.layer,
                ),
              ),
            ),
          );
          const threadId = ThreadId.make(`${variant.kind}-history-fixture`);
          yield* Effect.gen(function* () {
            const api = yield* OrchestratorV2;
            const waitForRun = (ordinal: number) =>
              api.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.threadId === threadId &&
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    ["completed", "failed", "interrupted"].includes(event.payload.status),
                ),
                Stream.take(1),
                Stream.runDrain,
              );
            const timeline = () =>
              api
                .getThreadProjection(threadId)
                .pipe(
                  Effect.map((projection) =>
                    projectOmoHistory(projection).visibleTurnItems.flatMap(({ item }) =>
                      item.type === "assistant_message" ? [item.text] : [],
                    ),
                  ),
                );
            yield* api.dispatch({
              type: "thread.create",
              commandId: CommandId.make("create-history"),
              threadId,
              createdBy: "user",
              creationSource: "web",
              projectId: ProjectId.make(`${variant.kind}-fixture`),
              title: `${variant.label} history fixture`,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: workspace,
            });
            yield* api.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("message-history"),
              threadId,
              messageId: MessageId.make("prompt"),
              createdBy: "user",
              creationSource: "web",
              text: "FIRST-PROMPT",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
            });
            yield* waitForRun(1);
            expect(yield* timeline()).toContain("ANSWER-1");
            const exported = yield* api.omoHistory({ threadId, action: { type: "export" } });
            const data =
              exported.type === "export" &&
              /<script id="session-data" type="application\/json">([^<]+)<\/script>/.exec(
                exported.html,
              )?.[1];
            expect(data && Buffer.from(data, "base64").toString("utf8")).toContain("FIRST-PROMPT");
            const first = yield* api.omoHistory({ threadId, action: { type: "inspect" } });
            if (first.type !== "history" || first.leafId === null)
              throw new Error("Expected native history");
            const assistant = first.messages.find((m) => m.role === "assistant");
            if (!assistant) throw new Error("Expected native assistant entry");
            const ordinary = (yield* api.getThreadProjection(threadId)).visibleTurnItems.find(
              ({ item }) => item.type === "assistant_message",
            );
            expect(ordinary?.item.nativeItemRef).toMatchObject({
              nativeId: assistant.id,
              fingerprint: "omo-session-entry",
            });
            const edit = yield* api.omoHistory({
              threadId,
              action: {
                type: "edit",
                entryId: assistant.id,
                expectedLeafId: first.leafId,
                text: "EDITED-ANSWER",
              },
            });
            if (edit.type !== "history" || edit.leafId === null)
              throw new Error("Expected edited leaf");
            expect(yield* timeline()).toEqual(["EDITED-ANSWER"]);
            const stale = yield* api
              .omoHistory({
                threadId,
                action: {
                  type: "edit",
                  entryId: assistant.id,
                  text: "SHOULD-NOT-BE-WRITTEN",
                  expectedLeafId: first.leafId,
                },
              })
              .pipe(Effect.flip);
            expect(stale.message).toContain("stale_leaf");
            yield* api.omoHistory({
              threadId,
              action: { type: "continue", expectedLeafId: edit.leafId },
            });
            yield* waitForRun(2);
            expect(yield* timeline()).toEqual(["EDITED-ANSWER", "ANSWER-2"]);
            const after = yield* api.omoHistory({ threadId, action: { type: "inspect" } });
            if (after.type !== "history" || after.leafId === null)
              throw new Error("Expected continued leaf");
            const originalBranch = after.branches.find((branch) => branch.label === "ANSWER-1");
            if (!originalBranch)
              throw new Error("Expected the original branch to remain available");
            yield* api.omoHistory({
              threadId,
              action: {
                type: "resume",
                entryId: originalBranch.entryId,
                expectedLeafId: after.leafId,
              },
            });
            expect(yield* timeline()).toEqual(["ANSWER-1"]);
            expect(bodies.at(-1)).toContain("EDITED-ANSWER");
            const projection = yield* api.getThreadProjection(threadId);
            const sessionId = projection.providerThreads[0]?.providerSessionId;
            if (!sessionId) throw new Error(`Missing ${variant.label} session`);
            const sessions = yield* ProviderSessionManagerV2;
            yield* sessions.release({ providerSessionId: sessionId, reason: "idle_timeout" });
            yield* api.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("message-after-branch"),
              threadId,
              messageId: MessageId.make("prompt-after-branch"),
              createdBy: "user",
              creationSource: "web",
              text: "AFTER-BRANCH-PROMPT",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
            });
            yield* waitForRun(3);
            expect(yield* timeline()).toEqual(["ANSWER-1", "ANSWER-3"]);
            expect(bodies.at(-1)).not.toContain("EDITED-ANSWER");
            const branched = yield* api.getThreadProjection(threadId);
            const boundary = branched.checkpoints.find(
              (checkpoint) => checkpoint.appRunOrdinal === 2 && checkpoint.status === "ready",
            );
            if (!boundary) throw new Error("Expected the branch boundary checkpoint");
            yield* api.dispatch({
              type: "checkpoint.rollback",
              restoreFiles: false,
              commandId: CommandId.make("rollback-after-branch"),
              threadId,
              scopeId: boundary.scopeId,
              checkpointId: boundary.id,
            });
            yield* api.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.threadId === threadId &&
                  event.type === "run.updated" &&
                  event.payload.ordinal === 3 &&
                  event.payload.status === "rolled_back",
              ),
              Stream.take(1),
              Stream.runDrain,
            );
            expect(yield* timeline()).toEqual(["ANSWER-1"]);
            yield* api.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("message-after-rollback"),
              threadId,
              messageId: MessageId.make("prompt-after-rollback"),
              createdBy: "user",
              creationSource: "web",
              text: "AFTER-ROLLBACK-PROMPT",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
            });
            yield* waitForRun(4);
            expect(yield* timeline()).toEqual(["ANSWER-1", "ANSWER-4"]);
            expect(bodies.at(-1)).toContain("ANSWER-1");
            expect(bodies.at(-1)).not.toContain("EDITED-ANSWER");
            expect(bodies.at(-1)).not.toContain("AFTER-BRANCH-PROMPT");
            const reopened = yield* api.omoHistory({ threadId, action: { type: "inspect" } });
            expect(reopened.type === "history" && reopened.messages.at(-1)?.text).toBe("ANSWER-4");
            if (reopened.type !== "history" || reopened.leafId === null)
              throw new Error("Expected resumed branch");
            yield* api.dispatch({
              type: "thread.archive",
              threadId,
              commandId: CommandId.make("archive-history"),
            });
            const archived = yield* api
              .omoHistory({
                threadId,
                action: { type: "continue", expectedLeafId: reopened.leafId },
              })
              .pipe(Effect.flip);
            expect(archived.message).toContain("Unarchive");
          }).pipe(
            Effect.provide(
              layerWithRegistry({ name: variant.scenarioName }, registry, {
                settings: enabledInstanceSettings({
                  driver: variant.driver,
                  modelSelection,
                }),
              }),
            ),
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(Layer.merge(NodeHttpServer.layerTest, NodeServices.layer)),
          Effect.timeout("90 seconds"),
        ),
      );
    },
  );
}
