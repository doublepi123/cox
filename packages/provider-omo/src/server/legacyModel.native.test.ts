import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { createServer } from "node:http";
import { ModelServiceId, ProviderInstanceId } from "@t3tools/contracts";
import { modelServiceReadableId } from "@t3tools/shared/modelServices";
import { expect, it } from "vite-plus/test";
import { PI_T3_MCP_EXTENSION_SOURCE } from "@t3tools/provider-pi/server";
import { buildOmoLaunch, OMO_EXTENSION_SOURCE } from "./extension.ts";
import { makeOmoRpcConnection } from "./runtime.ts";

const launcher = process.env.COX_OMO_NPM_TEST_LAUNCHER;
const legacyModelId = "cox-ms-d911cafd95636279836651ed3a891a4e6f86a3d94079dd56";
const canonicalModelId = modelServiceReadableId(ModelServiceId.make("service-norm"), "gpt-6.2-sol");

const sseText = (content: string) =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: canonicalModelId, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n` +
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: canonicalModelId, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
  "data: [DONE]\n\n";

const sessionEntries = (cwd: string) => {
  const timestamp = "2026-11-13T00:00:00.000Z";
  return (
    [
      {
        type: "session",
        version: 3,
        id: "00000000-0000-4000-8000-000000000001",
        timestamp,
        cwd,
      },
      {
        type: "model_change",
        id: "11111111",
        parentId: null,
        timestamp,
        provider: "cox",
        modelId: legacyModelId,
      },
      {
        type: "message",
        id: "22222222",
        parentId: "11111111",
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Before the model id switch" }],
          timestamp: 1794528000000,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n"
  );
};

it.skipIf(!launcher)(
  "resumes a session that persisted a legacy Cox model-service hash with an explicit canonical selection",
  async () => {
    const requests: Array<string> = [];
    const server = createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8").on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        requests.push((JSON.parse(body) as { model: string }).model);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(sseText("RESUMED_OK"));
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
          const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-legacy-" });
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
              defaultModel: canonicalModelId,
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
                    {
                      id: canonicalModelId,
                      name: "Canonical Sol",
                      reasoning: true,
                      contextWindow: 200000,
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
              COX_OMO_ALLOWED_MODELS: JSON.stringify([`cox/${canonicalModelId}`]),
              CI: "1",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: path.join(temporary, "gitconfig"),
            },
            modelSelection: {
              instanceId: ProviderInstanceId.make("omo"),
              model: `cox/${canonicalModelId}`,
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
          const sessionPath = path.join(temporary, "resume.jsonl");
          yield* fs.writeFileString(sessionPath, sessionEntries(temporary));
          yield* connection.request({
            type: "extension_request",
            name: "cox.omo.prepare",
            data: { model: `cox/${canonicalModelId}` },
          });
          yield* connection.request({ type: "switch_session", sessionPath });
          expect(yield* connection.request({ type: "get_state" })).toMatchObject({
            model: { provider: "cox", id: canonicalModelId },
          });
          yield* connection.request({ type: "prompt", message: "Continue after upgrade" });
          while ((yield* Queue.take(connection.events)).type !== "agent_settled") {
            /* drain */
          }
          expect(requests).toEqual([canonicalModelId]);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it.skipIf(!launcher)(
  "resumes a session with an inherited default selection without rejecting its persisted legacy hash",
  async () => {
    const requests: Array<string> = [];
    const server = createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8").on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        requests.push((JSON.parse(body) as { model: string }).model);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(sseText("INHERITED_OK"));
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
          const temporary = yield* fs.makeTempDirectoryScoped({
            prefix: "cox-omo-legacy-default-",
          });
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
              defaultModel: canonicalModelId,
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
                    {
                      id: canonicalModelId,
                      name: "Canonical Sol",
                      reasoning: true,
                      contextWindow: 200000,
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
              COX_OMO_ALLOWED_MODELS: JSON.stringify([`cox/${canonicalModelId}`]),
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
          const sessionPath = path.join(temporary, "resume.jsonl");
          yield* fs.writeFileString(sessionPath, sessionEntries(temporary));
          yield* connection.request({
            type: "extension_request",
            name: "cox.omo.prepare",
            data: { model: "default" },
          });
          yield* connection.request({ type: "switch_session", sessionPath });
          yield* connection.request({ type: "prompt", message: "Continue with inherited default" });
          while ((yield* Queue.take(connection.events)).type !== "agent_settled") {
            /* drain */
          }
          expect(requests).toEqual([canonicalModelId]);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
