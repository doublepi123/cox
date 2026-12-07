import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { OmoSettings } from "../settings.ts";
import { prepareOmoConfiguration } from "./configuration.ts";
import { materializeOmoExtension } from "./extension.ts";
import { checkOmoStatus } from "./status.ts";

const binaryPath = process.env.COX_OMO_NPM_TEST_LAUNCHER;
const decodeSettings = Schema.decodeEffect(OmoSettings);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it.runIf(binaryPath !== undefined)(
  "probes effective routing from the installed OMO task extension with tools disabled",
  async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const agentDir = path.join(root, "agent");
        yield* fs.makeDirectory(agentDir);
        yield* fs.writeFileString(
          path.join(agentDir, "models.json"),
          encodeJson({
            providers: {
              cox: {
                api: "openai-responses",
                baseUrl: "http://127.0.0.1:9/v1",
                apiKey: "local-test",
                models: [{ id: "routing-fixture" }],
              },
            },
          }),
        );
        const prepared = yield* prepareOmoConfiguration(
          yield* decodeSettings({
            enabled: true,
            binaryPath,
            agentDir,
            automaticMemory: false,
            launchArgs: "--no-extensions --no-skills --no-approve",
            agentModels: { explore: "cox/routing-fixture" },
            categoryModels: { quick: "cox/routing-fixture" },
          }),
          {
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            HOME: root,
            USERPROFILE: root,
            XDG_CONFIG_HOME: root,
            XDG_CACHE_HOME: root,
            OMO_RUNTIME: "node",
          },
          root,
          "routing-fixture",
        );
        const extensionPath = yield* materializeOmoExtension(root);
        const snapshot = yield* checkOmoStatus(
          prepared.settings,
          prepared.environment,
          root,
          extensionPath,
        );
        expect(snapshot.omoModelRouting, snapshot.message).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "agent",
              name: "explore",
              effective: "cox/routing-fixture",
              source: "override",
            }),
            expect.objectContaining({
              kind: "category",
              name: "quick",
              effective: "cox/routing-fixture",
              source: "override",
            }),
          ]),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
    );
  },
);
