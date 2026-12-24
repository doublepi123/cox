// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixture drives the omp CLI over raw RPC.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { OrchestrationV2OmpControlResult, type OmpControlAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { it } from "vite-plus/test";
import { isSupportedOmpVersion } from "./compatibility.ts";
import {
  buildOmpLaunch,
  OMP_EXTENSION_SOURCE,
  OMP_T3_MCP_EXTENSION_FILENAME,
} from "./extension.ts";
import { ompRecord } from "./framing.ts";
import {
  nativeFixtureDirectory,
  nativeOmpLauncher,
  ompNativeEnvironment,
  ompRawCommand,
  probeOmpVersion,
} from "./ompNativeTestkit.ts";
import { makeOmpRpcConnection } from "./runtime.ts";

const decodeResult = Schema.decodeUnknownSync(OrchestrationV2OmpControlResult);

it.skipIf(!nativeOmpLauncher)(
  "persists project-scoped local OMP memory lessons without a model call or transcript leak",
  async (context) => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    let modelRequests = 0;
    const server = createServer((request, response) => {
      request.on("end", () => {
        if (request.method !== "POST") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({ object: "list", data: [{ id: "fixture", object: "model" }] }),
          );
          return;
        }
        modelRequests += 1;
        response.writeHead(500).end();
      });
      request.resume();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const temporary = yield* nativeFixtureDirectory("omp-memory-native-");
          const root = path.resolve(temporary);
          const agent = path.join(root, "agent");
          const workspace = path.join(root, "workspace");
          const extensions = path.join(root, "extensions");
          yield* fs.makeDirectory(agent, { recursive: true });
          yield* fs.makeDirectory(workspace, { recursive: true });
          yield* fs.makeDirectory(extensions, { recursive: true });
          const scope = process.platform === "win32" ? workspace.toLowerCase() : workspace;
          const encoded = `--${scope.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
          const memoryRoot = path.join(agent, "memories", encoded);
          const lessonFile = path.join(memoryRoot, "learned.md");
          const summary = "OMP_NATIVE_PRIVATE_SUMMARY project scoped";
          const otherSummary = "OMP_NATIVE_OTHER_SCOPE_SUMMARY must not leak";
          const otherMemoryRoot = path.join(agent, "memories", "--omp-native-other-scope--");
          yield* fs.makeDirectory(memoryRoot, { recursive: true });
          yield* fs.makeDirectory(otherMemoryRoot, { recursive: true });
          yield* fs.writeFileString(
            path.join(otherMemoryRoot, "memory_summary.md"),
            `${otherSummary}\n`,
          );
          yield* fs.writeFileString(
            path.join(extensions, "pi-t3-mcp-extension.ts"),
            "export default async function coxBridge() { return {}; }",
          );
          yield* fs.writeFileString(
            path.join(extensions, OMP_T3_MCP_EXTENSION_FILENAME),
            OMP_EXTENSION_SOURCE,
          );
          yield* fs.writeFileString(
            path.join(agent, "config.yml"),
            JSON.stringify({
              modelRoles: { default: "fixture/fixture" },
              retry: { enabled: false, maxRetries: 0 },
              memory: { backend: "local" },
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
          const environment = ompNativeEnvironment(root, agent);
          const version = yield* Effect.promise(() => probeOmpVersion(launcher, environment));
          if (!isSupportedOmpVersion(version)) return { skipped: true as const, version };
          const launch = buildOmpLaunch({
            launchArgs: [
              "--offline",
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
              "read",
            ],
            environment,
            mcpSession: undefined,
            extensionPath: path.join(extensions, OMP_T3_MCP_EXTENSION_FILENAME),
          });
          const raw = ompRawCommand(launcher, launch.args, process.env.COX_OMP_BUN_PATH);
          const connection = yield* makeOmpRpcConnection({
            command: raw.command,
            args: raw.args,
            cwd: workspace,
            env: { ...environment, ...launch.env },
          });
          try {
            const initial = ompRecord(yield* connection.request({ type: "get_state" }));
            const nativeThreadId = initial.sessionFile;
            assert(typeof nativeThreadId === "string" && nativeThreadId.length > 0);
            assert(nativeThreadId.startsWith(root));
            yield* fs.writeFileString(path.join(memoryRoot, "memory_summary.md"), `${summary}\n`);
            const transcriptBefore = yield* fs
              .readFileString(nativeThreadId)
              .pipe(Effect.orElseSucceed(() => ""));
            const entriesBefore = yield* connection.request({ type: "get_entries" });
            const control = (action: OmpControlAction) =>
              connection
                .request({
                  type: "extension_request",
                  name: "cox.omp.control",
                  data: { nativeThreadId, action },
                })
                .pipe(Effect.map((value) => decodeResult(value)));

            const status = yield* control({ type: "memoryStatus" });
            assert.equal(status.memory?.backend, "local");
            assert.equal(status.memory?.active, true);
            assert.equal(status.memory?.writable, true);
            assert.equal(status.memory?.searchable, false);
            assert.equal(typeof status.memory?.message, "string");
            assert.equal("database" in (status.memory ?? {}), false);
            assert.equal("lastMemory" in (status.memory ?? {}), false);

            const lesson = "OMP_NATIVE_PRIVATE_LESSON kept project local";
            const saved = yield* control({ type: "memorySave", content: lesson });
            assert.equal(saved.memory?.backend, "local");
            assert.equal(saved.memory?.stored, 1);
            assert.equal(typeof saved.memory?.message, "string");

            assert(lessonFile.startsWith(root));
            assert.equal(yield* fs.readFileString(lessonFile), `- ${lesson}\n`);

            const firstRead = yield* control({ type: "localMemoryRead" });
            assert(firstRead.localMemory);
            assert(typeof firstRead.localMemory.revision === "string");
            assert(firstRead.localMemory.revision.length > 0);
            assert.deepEqual([...firstRead.localMemory.lessons], [lesson]);
            assert.equal(firstRead.localMemory.summary?.trim(), summary);
            assert(!JSON.stringify(firstRead.localMemory).includes(otherSummary));
            assert(!firstRead.localMemory.lessons.some((value) => value.includes(summary)));
            const firstRevision = firstRead.localMemory.revision;

            const editedLesson = "OMP_NATIVE_EDITED_LESSON kept project local";
            yield* control({
              type: "localMemoryEdit",
              revision: firstRevision,
              index: 0,
              content: editedLesson,
            });
            const reread = yield* control({ type: "localMemoryRead" });
            assert(reread.localMemory);
            assert(typeof reread.localMemory.revision === "string");
            assert(reread.localMemory.revision.length > 0);
            assert.notEqual(reread.localMemory.revision, firstRevision);
            assert.deepEqual([...reread.localMemory.lessons], [editedLesson]);
            assert.equal(reread.localMemory.summary?.trim(), summary);
            assert.equal(yield* fs.readFileString(lessonFile), `- ${editedLesson}\n`);
            const secondRevision = reread.localMemory.revision;

            const staleLesson = "OMP_NATIVE_STALE_LESSON rejected";
            const stale = yield* Effect.flip(
              control({
                type: "localMemoryEdit",
                revision: firstRevision,
                index: 0,
                content: staleLesson,
              }),
            );
            assert.equal(stale._tag, "PiRpcError");
            if (stale._tag === "PiRpcError") assert(stale.message.length > 0);
            const afterStale = yield* control({ type: "localMemoryRead" });
            assert(afterStale.localMemory);
            assert.equal(afterStale.localMemory.revision, secondRevision);
            assert.deepEqual([...afterStale.localMemory.lessons], [editedLesson]);
            assert.equal(yield* fs.readFileString(lessonFile), `- ${editedLesson}\n`);

            yield* control({
              type: "localMemoryEdit",
              revision: secondRevision,
              index: 0,
              content: null,
            });
            const empty = yield* control({ type: "localMemoryRead" });
            assert(empty.localMemory);
            assert(typeof empty.localMemory.revision === "string");
            assert.notEqual(empty.localMemory.revision, secondRevision);
            assert.deepEqual([...empty.localMemory.lessons], []);
            assert.equal(empty.localMemory.summary?.trim(), summary);
            const afterDelete = yield* fs
              .readFileString(lessonFile)
              .pipe(Effect.orElseSucceed(() => ""));
            assert(!afterDelete.includes(editedLesson));
            assert(!afterDelete.includes(lesson));

            const transcript = yield* fs
              .readFileString(nativeThreadId)
              .pipe(Effect.orElseSucceed(() => ""));
            assert.equal(transcript, transcriptBefore);
            for (const secret of [lesson, editedLesson, staleLesson, summary, otherSummary]) {
              assert(!transcript.includes(secret));
            }
            assert(!transcript.includes("cox-omp-control"));
            const entries = yield* connection.request({ type: "get_entries" });
            assert.deepEqual(entries, entriesBefore);
            const serializedEntries = JSON.stringify(entries);
            for (const secret of [lesson, editedLesson, staleLesson, summary, otherSummary]) {
              assert(!serializedEntries.includes(secret));
            }
            assert.equal(modelRequests, 0);
          } finally {
            yield* connection.terminate;
          }
          return { skipped: false as const };
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("90 seconds")),
      );
      if (outcome.skipped) {
        context.skip(`requires omp memory backend API; launcher reported ${outcome.version}`);
        return;
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
