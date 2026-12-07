import * as NodeServices from "@effect/platform-node/NodeServices";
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
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import {
  buildPiRpcLaunch,
  makePiAdapterV2,
  materializePiT3McpExtension,
} from "@t3tools/provider-pi/server";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { expect, it } from "vite-plus/test";
import { OMO_DRIVER } from "./adapter.ts";
import { makeOmoRpcConnection } from "./runtime.ts";

const launcher = process.env.COX_OMO_SECRET_TEST_BINARY;

it.skipIf(launcher === undefined)(
  "hands the exact private value to a real OMO extension",
  async () => {
    if (launcher === undefined) throw new Error("OMO binary is required");
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { paths } = yield* ProviderHost.ProviderHost;
        const agent = path.join(paths.baseDir, "agent");
        const extension = path.join(paths.baseDir, "private-fixture.mjs");
        const receipt = path.join(paths.baseDir, "receipt.txt");
        const secret = "  cox-private-native-fixture-秘密  ";
        yield* fs.makeDirectory(agent);
        yield* fs.writeFileString(
          path.join(agent, "settings.json"),
          JSON.stringify({
            enabledBuiltinExtensions: ["permission-system"],
            defaultProvider: "cox",
            defaultModel: "fixture",
          }),
        );
        yield* fs.writeFileString(
          path.join(agent, "models.json"),
          JSON.stringify({
            providers: {
              cox: {
                baseUrl: "http://127.0.0.1:1/v1",
                api: "openai-completions",
                apiKey: "offline-fixture",
                models: [
                  { id: "fixture", name: "Fixture", contextWindow: 100_000, maxTokens: 1024 },
                ],
              },
            },
          }),
        );
        yield* fs.writeFileString(
          extension,
          `
      import { createHash } from "node:crypto";
      import { writeFile } from "node:fs/promises";
      export default function (pi) {
        pi.registerCommand("private-fixture", {
          handler: async (_args, ctx) => {
            const value = await ctx.ui.input("Native private fixture", undefined, { secret: true, timeout: 15000 });
            await writeFile(${JSON.stringify(receipt)}, value === undefined ? "cancelled" : createHash("sha256").update(value).digest("hex"));
          },
        });
      }
    `,
        );
        const instanceId = ProviderInstanceId.make("omo");
        const threadId = ThreadId.make("native-private-fixture");
        const modelSelection = { instanceId, model: "default" };
        const runtimePolicy = {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: paths.baseDir,
        } as const;
        const adapter = yield* makePiAdapterV2({
          instanceId,
          settings: {
            enabled: true,
            binaryPath: launcher,
            customModels: [],
            launchArgs: `--no-extensions --no-skills --no-prompt-templates --extension "${extension}"`,
          },
          environment: {
            HOME: paths.baseDir,
            USERPROFILE: paths.baseDir,
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            XDG_CONFIG_HOME: paths.baseDir,
            XDG_CACHE_HOME: paths.baseDir,
            OMO_CODING_AGENT_DIR: agent,
            SENPI_CODING_AGENT_DIR: agent,
            OMO_RUNTIME: "node",
            COX_OMO_AUTOMATIC_MEMORY: "0",
            GIT_CONFIG_NOSYSTEM: "1",
            CI: "1",
          },
          runtime: {
            driver: OMO_DRIVER,
            label: "OMO",
            connect: makeOmoRpcConnection,
            buildLaunch: buildPiRpcLaunch,
            materializeExtension: materializePiT3McpExtension,
          },
        });
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("native-private-session"),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        const appThread = {
          id: threadId,
          createdBy: "user",
          creationSource: "web",
          title: "Native private fixture",
          projectId: ProjectId.make("fixture"),
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: runtimePolicy.runtimeMode,
          interactionMode: runtimePolicy.interactionMode,
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThread.id,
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
        const runId = RunId.make("native-private-run");
        yield* runtime.startTurn({
          appThread,
          threadId,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("native-private-attempt"),
          rootNodeId: NodeId.make("native-private-root"),
          providerThread,
          modelSelection,
          runtimePolicy,
          message: {
            messageId: MessageId.make("native-private-message"),
            text: "/private-fixture",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
        });
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.mapEffect((event) =>
            Effect.gen(function* () {
              if (
                event.type === "turn_item.updated" &&
                event.turnItem.type === "secret_request" &&
                event.turnItem.secretStatus === "pending"
              ) {
                if (runtime.answerSecretRequest === undefined)
                  throw new Error("Private input is unavailable");
                yield* runtime.answerSecretRequest({
                  threadId,
                  turnItemId: event.turnItem.id,
                  value: secret,
                });
              }
              return JSON.stringify(event);
            }),
          ),
          Stream.runCollect,
          Effect.timeout("20 seconds"),
        );
        expect(events.some((event) => event.includes('"secretStatus":"saved"'))).toBe(true);
        expect(events.join("\n")).not.toContain(secret.trim());
        expect(yield* fs.readFileString(receipt)).toBe(
          "2c55f383e6b48c8767908da6a388aaaa86eac91d47cd1a0a4022d6944b272da3",
        );
        const files = yield* fs.readDirectory(paths.baseDir, { recursive: true });
        for (const file of files) {
          const source = path.join(paths.baseDir, file);
          if ((yield* fs.stat(source)).type !== "File") continue;
          const contents = yield* fs.readFile(source);
          expect(Buffer.from(contents).includes(secret.trim())).toBe(false);
        }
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
      ),
    );
  },
);
