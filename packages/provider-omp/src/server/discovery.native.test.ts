import { strict as assert } from "node:assert";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { it } from "vite-plus/test";
import { OmpSettings } from "../settings.ts";
import { prepareOmpConfiguration } from "./configuration.ts";
import {
  nativeFixtureDirectory,
  nativeOmpLauncher,
  ompNativeEnvironment,
} from "./ompNativeTestkit.ts";
import {
  checkOmpProviderStatus,
  discoverOmpCommandsForCwd,
  parseOmpDiscoveredModels,
} from "./status.ts";

const decodeSettings = Schema.decodeEffect(OmpSettings);

it.skipIf(!nativeOmpLauncher)(
  "keeps native RPC discovery local until a third-party catalog is selected",
  async () => {
    const { createServer } = await import("node:http");
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const targets = new Set<string>();
    const proxy = createServer((request, response) => {
      targets.add(request.url ?? "");
      response.writeHead(403).end();
    });
    proxy.on("connect", (request, socket) => {
      targets.add(request.url ?? "");
      socket.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "ECONNRESET") throw error;
      });
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    });
    const listening = Promise.withResolvers<void>();
    proxy.listen(0, "127.0.0.1", listening.resolve);
    await listening.promise;
    try {
      const address = proxy.address();
      assert(address && typeof address !== "string");
      const proxyUrl = `http://127.0.0.1:${address.port}`;
      await Effect.runPromise(
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const fs = yield* FileSystem.FileSystem;
          const home = yield* nativeFixtureDirectory("omp-discovery-");
          const agent = path.join(home, "agent");
          yield* fs.makeDirectory(agent);
          const env = {
            ...ompNativeEnvironment(home, agent),
            HTTPS_PROXY: proxyUrl,
            HTTP_PROXY: proxyUrl,
            PI_PROXY: proxyUrl,
            NO_PROXY: "127.0.0.1,localhost",
          };
          yield* fs.writeFileString(
            path.join(agent, "models.yml"),
            JSON.stringify({
              providers: {
                cox: {
                  api: "openai-completions",
                  baseUrl: "http://127.0.0.1:9/v1",
                  apiKey: "fixture",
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
          const config = yield* decodeSettings({
            enabled: true,
            binaryPath: launcher,
            agentDir: agent,
            provider: "cox",
            model: "fixture",
            launchArgs:
              "--no-extensions --no-skills --no-rules --no-context-files --no-title --no-lsp --no-pty --no-judge --no-spotlight --no-prewalk",
          });
          const prepared = yield* prepareOmpConfiguration(config, env, home, "bound");
          const inventory = yield* checkOmpProviderStatus(prepared, home);
          assert(
            inventory?.models.some((model) => model.slug === "cox/fixture"),
            inventory?.message,
          );
          yield* discoverOmpCommandsForCwd(prepared, home);
          const session = yield* prepared.connect({
            command: launcher,
            args: [
              "--mode",
              "rpc-ui",
              "--model",
              "cox/fixture",
              "--config",
              prepared.configOverlayPath,
            ],
            env: prepared.environment,
            cwd: home,
          });
          const models = yield* session.request({ type: "get_available_models" });
          const available = yield* Effect.fromResult(parseOmpDiscoveredModels(models, {}));
          assert.deepEqual(
            available.map((model) => model.slug),
            ["cox/fixture"],
          );
          yield* session.terminate;
          assert.deepEqual([...targets], []);
          yield* fs.writeFileString(
            path.join(agent, "config.yml"),
            "modelRoles: {smol: 'zenmux/fixture'}\n",
          );
          const refreshed = yield* checkOmpProviderStatus(prepared, home);
          assert(
            refreshed?.models.some((model) => model.slug === "cox/fixture"),
            refreshed?.message,
          );
          assert(
            targets.has("zenmux.ai:443"),
            `Expected the explicit ZenMux probe at the local proxy, got ${[...targets]}`,
          );
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      );
    } finally {
      proxy.closeAllConnections();
      const closed = Promise.withResolvers<void>();
      proxy.close(() => closed.resolve());
      await closed.promise;
    }
  },
);
