import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { createServer } from "node:http";
import { ProviderInstanceId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { PI_T3_MCP_EXTENSION_SOURCE } from "@t3tools/provider-pi/server";
import { buildOmoLaunch, OMO_EXTENSION_SOURCE } from "./extension.ts";
import { makeOmoRpcConnection } from "./runtime.ts";

const launcher = process.env.COX_OMO_NPM_TEST_LAUNCHER;

it.skipIf(!launcher)(
  "selects the managed profile model in real OmO and preserves it on resume",
  async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8").on("data", (data: string) => {
        body += data;
      });
      request.on("end", () => {
        requests.push((JSON.parse(body) as { model: string }).model);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          'data: {"id":"fixture","object":"chat.completion.chunk","model":"cox-ms-sol","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\n' +
            'data: {"id":"fixture","object":"chat.completion.chunk","model":"cox-ms-sol","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
            "data: [DONE]\n\n",
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("Fixture port missing.");
      await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-profiles-" });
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
              enabledBuiltinExtensions: ["permission-system"],
              retry: { enabled: false },
              defaultProvider: "cox",
              defaultModel: "manual",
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
                    { id: "manual", name: "Manual", contextWindow: 100000, maxTokens: 1024 },
                    {
                      id: "cox-ms-sol",
                      name: "Sol",
                      reasoning: true,
                      thinkingLevelMap: { medium: "medium" },
                      contextWindow: 100000,
                      maxTokens: 1024,
                    },
                    {
                      id: "gpt-6.2-astra",
                      name: "Forbidden Astra",
                      reasoning: true,
                      contextWindow: 100000,
                      maxTokens: 1024,
                    },
                  ],
                },
              },
            }),
          );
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
              COX_OMO_MANAGED_MODELS: "1",
              COX_OMO_ALLOWED_MODELS: JSON.stringify(["cox/manual", "cox/cox-ms-sol"]),
              COX_OMO_PROFILE_UPSTREAM_IDS: JSON.stringify({ "cox/cox-ms-sol": "gpt-6.2-sol" }),
              CI: "1",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: path.join(temporary, "gitconfig"),
            },
            modelSelection: {
              instanceId: ProviderInstanceId.make("omo"),
              model: "default",
              options: [],
            },
            mcpSession: undefined,
            extensionPath,
            runtimeMode: "approval-required",
            disableTools: true,
          });
          const connection = yield* makeOmoRpcConnection({
            command: process.execPath,
            args: [launcher!, ...launch.args],
            cwd: temporary,
            env: launch.env,
          });
          const profile = (profile: string) =>
            connection.request({
              type: "extension_request",
              name: "cox.omo.apply-profile",
              data: { profile },
            });
          expect(yield* profile("geeky-heavy")).toMatchObject({
            applied: false,
            message: expect.stringContaining("No available model"),
          });
          expect(yield* profile("geeky-normal")).toEqual({ applied: true });
          const selected = (yield* connection.request({ type: "get_state" })) as {
            model: unknown;
            thinkingLevel: string;
            sessionFile: string;
          };
          expect(selected).toMatchObject({
            model: { provider: "cox", id: "cox-ms-sol" },
            thinkingLevel: "medium",
          });
          yield* connection.request({
            type: "prompt",
            message: "Offline model-profile verification.",
          });
          while ((yield* Queue.take(connection.events)).type !== "agent_settled") {
            /* drain */
          }
          expect(requests).toEqual(["cox-ms-sol"]);
          yield* connection.request({ type: "new_session" });
          yield* connection.request({ type: "switch_session", sessionPath: selected.sessionFile });
          expect(yield* connection.request({ type: "get_state" })).toMatchObject({
            model: { provider: "cox", id: "cox-ms-sol" },
            thinkingLevel: "medium",
          });
          expect(yield* profile("geeky-normal")).toMatchObject({
            applied: false,
            message: expect.stringContaining("fresh chat"),
          });
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("28 seconds")),
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
