import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AbsolutePath, Location } from "@opencode/client/effect";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { compareSemverVersions } from "@t3tools/shared/semver";

import { loadOpenCode2Agents } from "./openCode2Agents.ts";
import { loadOpenCode2Catalog } from "./openCode2Catalog.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCodeServerLedger from "./OpenCodeServerLedger.ts";
import { readOpenCodeUsage } from "./usage.ts";
import * as OpenCode2Client from "./v2/OpenCode2Client.ts";
import * as OpenCode2Server from "./v2/OpenCode2Server.ts";
import { probeOpenCodeRuntime } from "./versionProbe.ts";

const binaryPath = process.env.COX_OPENCODE_NATIVE_BINARY;
const expectedVersion = process.env.COX_OPENCODE_NATIVE_VERSION;

const layer = Layer.mergeAll(
  OpenCode2Client.layer,
  OpenCodeRuntime.layer.pipe(Layer.provide(OpenCodeServerLedger.layerTest)),
).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

const isolatedHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cox-opencode-native-" });
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const temporary = path.join(root, "tmp");
  yield* fs.makeDirectory(project, { recursive: true });
  yield* fs.makeDirectory(temporary, { recursive: true });
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_STATE_HOME: path.join(home, "state"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    TMPDIR: temporary,
    TEMP: temporary,
    TMP: temporary,
    OPENCODE_CONFIG_CONTENT: "{}",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  };
  return { environment, project, data: path.join(home, "data", "opencode") };
});

describe.skipIf(binaryPath === undefined)("OpenCode CLI (native)", () => {
  it.live("starts, identifies itself and answers the requests Cox makes without a model turn", () =>
    Effect.gen(function* () {
      const { environment, project, data } = yield* isolatedHome;
      const binary = binaryPath!;
      const probed = yield* probeOpenCodeRuntime(
        { binaryPath: binary, serverUrl: "", serverPassword: "" },
        environment,
      );
      if (expectedVersion !== undefined) assert.strictEqual(probed.version, expectedVersion);

      if (probed.generation === "v1") {
        const runtime = yield* OpenCodeRuntime.OpenCodeRuntime;
        const connection = yield* runtime.connectToOpenCodeServer({
          binaryPath: binary,
          directory: project,
          environment,
        });
        const client = runtime.createOpenCodeSdkClient({
          baseUrl: connection.url,
          directory: project,
          ...(connection.serverPassword === undefined
            ? {}
            : { serverPassword: connection.serverPassword }),
        });
        assert.strictEqual(
          yield* OpenCodeRuntime.verifyOpenCodeServerVersion(client),
          probed.version,
        );
        const inventory = yield* runtime.loadOpenCodeInventory(client);
        assert.isAbove(inventory.agents.length, 0);
        assert.isTrue(inventory.agents.some((agent) => agent.name === "build"));
        const session = yield* OpenCodeRuntime.runOpenCodeSdk("session.create", (signal) =>
          client.session.create({ title: "cox native check" }, { signal }),
        );
        assert.isString(session.data?.id);
        return;
      }

      const server = yield* OpenCode2Server.make({
        binaryPath: binary,
        serverUrl: "",
        serverPassword: "",
        directory: project,
        environment,
      });
      yield* server.withConnection((connection) =>
        Effect.gen(function* () {
          assert.strictEqual(connection.version, probed.version);
          assert.isFalse(connection.external);
          const { client } = connection;
          const agents = yield* loadOpenCode2Agents(client, project);
          assert.isTrue(agents.agents.some((agent) => agent.id === "build"));
          const models = yield* loadOpenCode2Catalog(client, project);
          assert.isArray(models);
          const events = yield* connection.events;
          const created = yield* events.pipe(
            Stream.filter((event) => event.type === "session.created"),
            Stream.take(2),
            Stream.runCollect,
            Effect.timeout("20 seconds"),
            Effect.forkScoped,
          );
          const session = yield* client.session.create({
            location: Location.PublicRef.make({ directory: AbsolutePath.make(project) }),
          });
          const second = yield* client.session.create({
            location: Location.PublicRef.make({ directory: AbsolutePath.make(project) }),
          });
          const announced = [...(yield* Fiber.join(created))];
          assert.deepStrictEqual(
            announced.map((event) =>
              event.type === "session.created" ? event.data.sessionID : undefined,
            ),
            [session.id, second.id],
          );
          const read = yield* client.session.get({ sessionID: session.id });
          assert.strictEqual(read.id, session.id);
          const messages = yield* OpenCode2Client.paginate(
            { sessionID: session.id, order: "desc" as const, limit: 10 },
            client.message.list,
          ).pipe(Stream.runCollect);
          assert.isArray([...messages]);
          const active = yield* client.session.active();
          assert.notProperty(active, session.id);
          if (compareSemverVersions(connection.version, "2.2.6") >= 0) {
            assert.isArray(yield* connection.imageJobs(session.id));
            assert.isArray((yield* connection.shellJobs(session.id)).data);
          }
          yield* connection.usageLimits(project);
        }).pipe(Effect.scoped),
      );
      const usage = yield* readOpenCodeUsage(data, 0);
      assert.isFalse(usage.missing);
      assert.isFalse(usage.error);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
