import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Local HTTP fixtures exercise native launcher transport.
import { createServer, type ServerResponse } from "node:http";
import { PI_T3_MCP_EXTENSION_SOURCE, type PiRpcRecord } from "@t3tools/provider-pi/server";
import { assert, expect, it } from "vite-plus/test";
import { OmoSettings } from "../settings.ts";
import { omoTaskConfiguration } from "./configuration.ts";
import { buildOmoLaunch, OMO_EXTENSION_SOURCE } from "./extension.ts";
import { makeOmoRpcConnection } from "./runtime.ts";

const fixtureSettings = Schema.decodeSync(OmoSettings)({ provider: "cox", model: "fixture" });

it.skipIf(!process.env.COX_OMO_NPM_TEST_LAUNCHER)(
  "directs a message and cancellation to one live native OmO child without stopping its sibling",
  async () => {
    let parentCalls = 0;
    const childRequests: Record<string, ServerResponse | undefined> = {
      A: undefined,
      B: undefined,
    };
    const childBodies: Record<string, string[]> = { A: [], B: [] };
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        const parsed = JSON.parse(body) as {
          readonly messages?: ReadonlyArray<{ readonly role?: string; readonly content?: unknown }>;
        };
        const user = JSON.stringify(
          parsed.messages?.find((message) => message.role === "user")?.content ?? "",
        );
        const slot = user.includes("FIXTURE-CHILD-A")
          ? "A"
          : user.includes("FIXTURE-CHILD-B")
            ? "B"
            : undefined;
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({
            id: `console-${parentCalls}`,
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        if (slot !== undefined) {
          childRequests[slot] = response;
          childBodies[slot]!.push(body);
          response.write(chunk({ role: "assistant", content: `I am worker ${slot}.` }, null));
          return;
        }
        const child = parentCalls++ === 0 ? "A" : parentCalls === 2 ? "B" : undefined;
        if (child === undefined) {
          response.write(chunk({ role: "assistant", content: "Parent is available." }, null));
          response.write(chunk({}, "stop"));
        } else {
          response.write(
            chunk(
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `task-${child}`,
                    type: "function",
                    function: {
                      name: "task",
                      arguments: JSON.stringify({
                        name: `fixture-${child.toLowerCase()}`,
                        description: `Worker ${child}`,
                        prompt: `FIXTURE-CHILD-${child}`,
                        category: "quick",
                        run_in_background: true,
                      }),
                    },
                  },
                ],
              },
              null,
            ),
          );
          response.write(chunk({}, "tool_calls"));
        }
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
          const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-console-" });
          const agent = path.join(temporary, "agent");
          yield* fs.makeDirectory(agent);
          const extensionPath = path.join(temporary, "cox.ts");
          yield* fs.writeFileString(extensionPath, OMO_EXTENSION_SOURCE);
          yield* fs.writeFileString(
            path.join(temporary, "pi-t3-mcp-extension.ts"),
            PI_T3_MCP_EXTENSION_SOURCE,
          );
          yield* fs.writeFileString(
            path.join(agent, "settings.json"),
            JSON.stringify({
              enabledBuiltinExtensions: ["permission-system", "goal", "terminal"],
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
          const config = omoTaskConfiguration(fixtureSettings, path.join(agent, "tasks"));
          const launch = buildOmoLaunch({
            launchArgs: ["--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes"],
            environment: {
              HOME: temporary,
              USERPROFILE: temporary,
              PATH: process.env.PATH,
              TMPDIR: process.env.TMPDIR,
              XDG_CONFIG_HOME: temporary,
              XDG_CACHE_HOME: temporary,
              OMO_CODING_AGENT_DIR: agent,
              SENPI_CODING_AGENT_DIR: agent,
              OMO_RUNTIME: "node",
              COX_OMO_AUTOMATIC_MEMORY: "0",
              COX_OMO_TASK_CONFIG: JSON.stringify(config),
              CI: "1",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: path.join(temporary, "gitconfig"),
            },
            mcpSession: undefined,
            extensionPath,
            runtimeMode: "full-access",
            disableTools: false,
          });
          const launcher = process.env.COX_OMO_NPM_TEST_LAUNCHER;
          assert.isDefined(launcher, "Native launcher missing");
          const connection = yield* makeOmoRpcConnection({
            command: process.execPath,
            args: [launcher, ...launch.args],
            cwd: temporary,
            env: launch.env,
          });
          const ctx = yield* Effect.context<never>();
          const runWithServices = Effect.runPromiseWith(ctx);
          const waitFor = <T, E>(lookup: () => Effect.Effect<T | undefined, E>) =>
            Effect.promise(async () => {
              let found: T | undefined;
              await expect
                .poll(async () => {
                  found = await runWithServices(lookup());
                  return found !== undefined;
                })
                .toBe(true);
              if (found === undefined) throw new Error("Milestone was not reached");
              return found;
            });
          yield* connection.request({ type: "prompt", message: "Run the two fixture workers." });
          const state = (yield* connection.request({ type: "get_state" })) as {
            sessionFile: string;
            sessionId: string;
          };
          const list = () =>
            connection
              .request({
                type: "extension_request",
                name: "omo.task.list",
                data: { parent_session_id: state.sessionId },
              })
              .pipe(
                Effect.map(
                  (value) =>
                    (value as { tasks: Array<{ task_id: string; status: string; name: string }> })
                      .tasks,
                ),
              );
          const workers = yield* waitFor(() =>
            list().pipe(
              Effect.map((tasks) =>
                childRequests.A !== undefined && childRequests.B !== undefined && tasks.length === 2
                  ? tasks
                  : undefined,
              ),
            ),
          );
          const a = workers.find((task) => task.name === "fixture-a");
          const b = workers.find((task) => task.name === "fixture-b");
          assert.isDefined(a, "Missing native worker A");
          assert.isDefined(b, "Missing native worker B");
          const act = (taskId: string, action: "inspect" | "send" | "stop", message?: string) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((requestedAt) =>
                connection.request({
                  type: "extension_request",
                  name: "cox.omo.task-console",
                  data: { nativeThreadId: state.sessionFile, taskId, action, requestedAt, message },
                }),
              ),
            );
          expect(yield* act(a.task_id, "inspect")).toMatchObject({ canSend: true, canStop: true });
          expect(yield* act(a.task_id, "send", "Directed exclusively to A")).toMatchObject({
            canStop: true,
          });
          // A queued steer becomes visible to the child on its next model request.
          childRequests.A?.end(
            `data: ${JSON.stringify({
              id: "finish-first-a",
              object: "chat.completion.chunk",
              created: 1,
              model: "fixture",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            })}\n\ndata: [DONE]\n\n`,
          );
          yield* waitFor(() =>
            Effect.sync(() =>
              childBodies.A?.some((body) => body.includes("Directed exclusively to A"))
                ? true
                : undefined,
            ),
          );
          yield* act(a.task_id, "stop");
          const final = yield* waitFor(() =>
            list().pipe(
              Effect.map((tasks) =>
                tasks.some((task) => task.task_id === a.task_id && task.status === "cancelled")
                  ? tasks
                  : undefined,
              ),
            ),
          );
          expect(final.find((task) => task.task_id === b.task_id)?.status).toEqual("running");
          expect(childBodies.B?.some((body) => body.includes("Directed exclusively to A"))).toEqual(
            false,
          );
          yield* act(b.task_id, "stop");
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("60 seconds")),
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
