import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Local HTTP fixtures exercise native launcher transport.
import { createServer, type ServerResponse } from "node:http";
import { PI_T3_MCP_EXTENSION_SOURCE } from "@t3tools/provider-pi/server";
import { assert, expect, it } from "vite-plus/test";
import { OmoSettings } from "../settings.ts";
import { omoTaskConfiguration } from "./configuration.ts";
import { buildOmoLaunch, OMO_EXTENSION_SOURCE } from "./extension.ts";
import { makeOmoRpcConnection } from "./runtime.ts";

const fixtureSettings = Schema.decodeSync(OmoSettings)({ provider: "cox", model: "fixture" });

it.skipIf(!process.env.COX_OMO_NPM_TEST_LAUNCHER)(
  "runs two native OmO workflow children concurrently then starts their dependent node",
  async () => {
    let parentCalls = 0;
    let workflowAdvertised = false;
    const children = new Map<string, { response: ServerResponse; finish: () => void }>();
    const definition = {
      key: "workflow-acceptance",
      name: "Workflow acceptance",
      nodes: [
        { id: "a", category: "quick", prompt: "FIXTURE-DAG-A" },
        { id: "b", category: "quick", prompt: "FIXTURE-DAG-B" },
        { id: "c", category: "quick", prompt: "FIXTURE-DAG-C", dependsOn: ["a", "b"] },
      ],
    };
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        const parsed = JSON.parse(body) as {
          readonly messages?: ReadonlyArray<{ readonly role?: string; readonly content?: unknown }>;
          readonly tools?: ReadonlyArray<{
            readonly function?: { readonly name?: string; readonly parameters?: unknown };
          }>;
        };
        const user = JSON.stringify(
          parsed.messages?.find((message) => message.role === "user")?.content ?? "",
        );
        const slot = /FIXTURE-DAG-(A|B|C)/.exec(user)?.[1];
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({
            id: `workflow-${parentCalls}-${slot ?? "parent"}`,
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        const finish = (reason = "stop") => {
          response.write(chunk({}, reason));
          response.end("data: [DONE]\n\n");
        };
        if (slot) {
          response.write(
            chunk({ role: "assistant", content: `Fixture worker ${slot} complete.` }, null),
          );
          children.set(slot, { response, finish });
          return;
        }
        if (parentCalls++ === 0) {
          workflowAdvertised =
            parsed.tools?.some((tool) => tool.function?.name === "workflow") === true;
          response.write(
            chunk(
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "start-workflow",
                    type: "function",
                    function: {
                      name: "workflow",
                      arguments: JSON.stringify({ action: "start", definition }),
                    },
                  },
                ],
              },
              null,
            ),
          );
          finish("tool_calls");
        } else {
          response.write(
            chunk({ role: "assistant", content: "Workflow fixture parent is available." }, null),
          );
          finish();
        }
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
          const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-workflow-" });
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
          yield* connection.request({
            type: "prompt",
            message: "mass ulw Run two parallel workers followed by their dependent worker.",
          });
          const list = () =>
            connection.request({ type: "extension_request", name: "omo.dag.list", data: {} }).pipe(
              Effect.map((value) => {
                const result = value as {
                  value?: { runs?: Array<{ runId: string; status: string }> };
                };
                return result.value?.runs;
              }),
            );
          const graph = (runId: string) =>
            connection
              .request({ type: "extension_request", name: "omo.dag.snapshot", data: { runId } })
              .pipe(
                Effect.map((value) => {
                  const result = value as {
                    value?: { nodes?: Array<{ id: string; state: string }> };
                  };
                  return result.value?.nodes;
                }),
              );
          const run = yield* waitFor(() => list().pipe(Effect.map((runs) => runs?.[0])));
          yield* waitFor(() =>
            Effect.sync(() => (children.has("A") && children.has("B") ? true : undefined)),
          );
          expect(workflowAdvertised).toBe(true);
          expect(children.get("A")?.response.writableEnded).toBe(false);
          expect(children.get("B")?.response.writableEnded).toBe(false);
          expect(children.has("C")).toBe(false);
          children.get("A")?.finish();
          yield* waitFor(() =>
            graph(run.runId).pipe(
              Effect.map((nodes) =>
                nodes?.some((node) => node.id === "a" && node.state === "completed")
                  ? true
                  : undefined,
              ),
            ),
          );
          expect(children.has("C")).toBe(false);
          children.get("B")?.finish();
          yield* waitFor(() => Effect.sync(() => (children.has("C") ? true : undefined)));
          children.get("C")?.finish();
          const completed = yield* waitFor(() =>
            list().pipe(
              Effect.map((runs) =>
                runs?.find(
                  (candidate) => candidate.runId === run.runId && candidate.status === "completed",
                ),
              ),
            ),
          );
          expect(completed.runId).toBe(run.runId);
          expect((yield* graph(run.runId))?.map(({ id, state }) => [id, state])).toEqual([
            ["a", "completed"],
            ["b", "completed"],
            ["c", "completed"],
          ]);
          expect((yield* list())?.length).toBe(1);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("60 seconds")),
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
