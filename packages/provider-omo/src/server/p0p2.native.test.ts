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

const sseText = (content: string) =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "selected", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n` +
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "selected", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
  "data: [DONE]\n\n";

const sseToolCall = (id: string, name: string, args: unknown) =>
  `data: ${JSON.stringify({
    id: "tc",
    object: "chat.completion.chunk",
    model: "selected",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  })}\n\n` +
  `data: ${JSON.stringify({
    id: "tc",
    object: "chat.completion.chunk",
    model: "selected",
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
  })}\n\n` +
  "data: [DONE]\n\n";

it.skipIf(!process.env.COX_OMO_NPM_TEST_LAUNCHER)(
  "exercises native multi-question ask_user_question, /btw setWidget, browser-stop, and SENPI_PROMPT_SURFACE=app",
  async () => {
    let chatTurn = 0;
    let toolResultSeen = "";
    const server = createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8").on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (body.includes("SIDE_QUERY_QUESTION") || body.includes("side-Check")) {
          response.end(sseText("BTW_SIDE_REPLY_OK"));
          return;
        }
        chatTurn += 1;
        if (chatTurn === 1) {
          response.end(
            sseToolCall("call_q1", "ask_user_question", {
              waitForAnswer: true,
              questions: [
                {
                  header: "Targets",
                  question: "Which surfaces should we verify?",
                  multiSelect: true,
                  options: [
                    { label: "Desktop", description: "1440px viewport" },
                    { label: "Mobile", description: "390px viewport" },
                  ],
                },
                {
                  header: "Theme",
                  question: "Which theme first?",
                  multiSelect: false,
                  options: [
                    { label: "Dark", description: "Obsidian dark theme" },
                    { label: "Light", description: "Mineral light theme" },
                  ],
                },
              ],
            }),
          );
          return;
        }
        toolResultSeen = body;
        response.end(sseText("QUESTIONS_ANSWERED_OK"));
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
          const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-p0p2-" });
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
              enabledBuiltinExtensions: ["permission-system", "ask-user", "btw"],
              retry: { enabled: true, modelFallback: true, baseDelayMs: 1 },
              defaultProvider: "cox",
              defaultModel: "selected",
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
                    { id: "selected", name: "selected", contextWindow: 200000, maxTokens: 1024 },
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
              COX_OMO_ALLOWED_MODELS: JSON.stringify(["cox/selected"]),
              CI: "1",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: path.join(temporary, "gitconfig"),
            },
            modelSelection: {
              instanceId: ProviderInstanceId.make("omo"),
              model: "cox/selected",
              options: [],
            },
            mcpSession: undefined,
            extensionPath,
            runtimeMode: "full-access",
            disableTools: false,
          });
          expect(launch.env.SENPI_PROMPT_SURFACE).toBe("app");

          const connection = yield* makeOmoRpcConnection({
            command: process.execPath,
            args: [process.env.COX_OMO_NPM_TEST_LAUNCHER!, ...launch.args],
            cwd: temporary,
            env: launch.env,
          });

          yield* connection.request({ type: "prompt", message: "Ask me two questions" });
          let sawNativeQuestion = false;
          while (true) {
            const event = yield* Queue.take(connection.events);
            if (event.type === "extension_ui_request" && event.method === "question") {
              sawNativeQuestion = true;
              const questions = event.questions as ReadonlyArray<{
                readonly id: string;
                readonly multiSelect: boolean;
                readonly options: ReadonlyArray<{
                  readonly label: string;
                  readonly description?: string;
                }>;
              }>;
              expect(questions).toHaveLength(2);
              expect(questions[0]?.multiSelect).toBe(true);
              expect(questions[0]?.options[0]?.description).toBe("1440px viewport");
              yield* connection.send({
                type: "extension_ui_response",
                id: event.id,
                answers: {
                  [questions[0]!.id]: { selected: ["Desktop", "Mobile"] },
                  [questions[1]!.id]: { selected: ["Dark"] },
                },
              });
            }
            if (event.type === "agent_settled") break;
          }
          expect(sawNativeQuestion).toBe(true);
          expect(toolResultSeen).toContain("Desktop");
          expect(toolResultSeen).toContain("Mobile");
          expect(toolResultSeen).toContain("Dark");

          yield* connection.request({ type: "prompt", message: "/btw side-Check" });
          let btwWidgetLines: ReadonlyArray<string> | undefined;
          while (true) {
            const event = yield* Queue.take(connection.events);
            if (
              event.type === "extension_ui_request" &&
              event.method === "setWidget" &&
              event.widgetKey === "btw" &&
              Array.isArray(event.widgetLines)
            ) {
              btwWidgetLines = event.widgetLines as ReadonlyArray<string>;
              break;
            }
          }
          expect(btwWidgetLines?.join("\n")).toContain("/btw: side-Check");
          expect(btwWidgetLines?.join("\n")).toContain("BTW_SIDE_REPLY_OK");

          const stopResult = (yield* connection.request({
            type: "extension_request",
            name: "cox.omo.browser-stop",
            data: {},
          })) as { readonly stopped?: boolean };
          expect(stopResult.stopped).toBe(true);
          let sawBrowserStopEvent = false;
          while (!sawBrowserStopEvent) {
            const event = yield* Queue.take(connection.events);
            if (
              event.type === "extension_event" &&
              event.name === "omo.browser.state" &&
              (event.data as { readonly stopped?: boolean } | undefined)?.stopped === true
            ) {
              sawBrowserStopEvent = true;
            }
          }
          expect(sawBrowserStopEvent).toBe(true);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
