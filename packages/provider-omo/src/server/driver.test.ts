import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { OmoDriver } from "./driver.ts";

const layerTest = Layer.mergeAll(
  TestProviderHost.layer({
    cwd: "/machine",
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
    runBackgroundWork: false,
  }),
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderLatestVersions.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected HTTP")),
  ),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const encoder = new TextEncoder();

const makeOmoSpawner = (initialVersion: string) => {
  let version = initialVersion;
  const calls: Array<{
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: NodeJS.ProcessEnv;
  }> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (!ChildProcess.isStandardCommand(command)) return yield* Effect.die("Unexpected pipeline");
      const args = command.args.map(String);
      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(command.options.env ?? {})) {
        if (typeof value === "string") env[key] = value;
      }
      calls.push({ command: command.command, args, env });
      if (args.includes("--version")) {
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(999_999_991),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.make(encoder.encode(`omo ${version}\n`)),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }
      const stdout = yield* Queue.unbounded<Uint8Array>();
      const handleStdin = (bytes: Uint8Array) =>
        Effect.gen(function* () {
          for (const line of new TextDecoder().decode(bytes).split("\n")) {
            if (!line.trim()) continue;
            const request = JSON.parse(line) as {
              readonly id?: string;
              readonly type?: string;
              readonly name?: string;
            };
            const data =
              request.type === "get_protocol_info"
                ? { capabilities: ["session_lifecycle", "set_permission_preset_v1"] }
                : request.type === "extension_request" && request.name === "cox.omo.ready"
                  ? {
                      available: true,
                      ready: true,
                      nativeTaskReady: true,
                      coxOrchestrationReady: true,
                      selectionBaseline: {},
                      nativeTask: { required: false, registered: true, status: "active" },
                      coxOrchestration: {
                        connected: true,
                        searchReady: true,
                        available: true,
                        coxOrchestrationReady: true,
                        tools: [],
                      },
                    }
                  : request.type === "get_available_models"
                    ? { models: [{ provider: "cox", id: "main", name: "main" }] }
                    : request.type === "get_commands"
                      ? { commands: [] }
                      : request.type === "get_state"
                        ? { sessionId: "fixture", sessionFile: "fixture.jsonl" }
                        : {};
            yield* Queue.offer(
              stdout,
              encoder.encode(
                `${JSON.stringify({
                  type: "response",
                  id: request.id,
                  command: request.type,
                  success: true,
                  data,
                })}\n`,
              ),
            );
          }
        });
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(999_999_992),
        exitCode: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach(handleStdin),
        stdout: Stream.fromQueue(stdout),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  const last = (predicate: (call: (typeof calls)[number]) => boolean) =>
    [...calls].reverse().find(predicate);
  return {
    spawner,
    calls,
    last,
    setVersion: (next: string) => {
      version = next;
    },
  };
};

const openSessionEnvironment = (
  instance: ProviderInstance,
  instanceId: ProviderInstanceId,
  fixture: ReturnType<typeof makeOmoSpawner>,
  sessionId: string,
) =>
  Effect.gen(function* () {
    const before = fixture.calls.length;
    yield* Effect.scoped(
      instance.orchestrationAdapter
        .openSession({
          threadId: ThreadId.make(`thread-${sessionId}`),
          providerSessionId: ProviderSessionId.make(sessionId),
          modelSelection: { instanceId, model: "default" },
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/machine",
          }),
        })
        .pipe(Effect.asVoid),
    );
    return fixture.calls
      .slice(before)
      .reverse()
      .find(
        (call) => call.env.COX_OMO_TOOLS_REQUIRED === "1" && call.env.COX_OMO_EPHEMERAL === "0",
      );
  });

const createInstance = (input: {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly enabled: boolean;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
}) =>
  OmoDriver.create({
    instanceId: input.instanceId,
    displayName: "OMO Native",
    environment: [],
    enabled: input.enabled,
    config: {
      ...OmoDriver.defaultConfig(),
      enabled: input.enabled,
      binaryPath: input.binaryPath,
      provider: "cox",
      model: "main",
      agentModels: { librarian: "cox/research" },
      categoryModels: { ultrabrain: "cox/u" },
      automaticMemory: false,
    },
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner));

it.layer(layerTest)("OMO driver runtime configuration", (it) => {
  it.effect(
    "rebuilds routing and new session roles when one instance switches 5.1.164 to 5.1.180",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-driver-version-" });
        const binaryPath = path.join(base, "bin", "omo");
        yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
        yield* fs.writeFileString(binaryPath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        const fixture = makeOmoSpawner("5.1.164");
        const instanceId = ProviderInstanceId.make("omo-version-switch");
        const instance = yield* createInstance({
          instanceId,
          binaryPath,
          enabled: true,
          spawner: fixture.spawner,
        });
        yield* instance.snapshot.refresh;
        let snapshot = yield* instance.snapshot.getSnapshot;
        assert.equal(snapshot.version, "5.1.164");
        let rows = snapshot.omoModelRouting ?? [];
        assert.isTrue(rows.some((row) => row.kind === "agent" && row.name === "librarian"));
        assert.isTrue(
          rows.some(
            (row) =>
              row.kind === "category" && row.name === "ultrabrain" && row.effective === "cox/u",
          ),
        );
        const oldProbe = fixture.last((call) => call.env.COX_OMO_ROUTING_PROBE === "1");
        assert.isDefined(oldProbe);
        const oldProbeConfig = JSON.parse(oldProbe!.env.COX_OMO_TASK_CONFIG!);
        assert.include(Object.keys(oldProbeConfig.agents), "librarian");
        assert.include(Object.keys(oldProbeConfig.categories), "ultrabrain");

        const oldSession = yield* openSessionEnvironment(
          instance,
          instanceId,
          fixture,
          "session-old",
        );
        assert.isDefined(oldSession);
        const oldSessionConfig = JSON.parse(oldSession!.env.COX_OMO_TASK_CONFIG!);
        assert.include(Object.keys(oldSessionConfig.agents), "librarian");
        assert.include(Object.keys(oldSessionConfig.categories), "ultrabrain");

        fixture.setVersion("5.1.180");
        yield* instance.snapshot.refresh;
        snapshot = yield* instance.snapshot.getSnapshot;
        assert.equal(snapshot.version, "5.1.180");
        rows = snapshot.omoModelRouting ?? [];
        assert.isFalse(rows.some((row) => row.kind === "agent" && row.name === "librarian"));
        assert.isFalse(rows.some((row) => row.kind === "category" && row.name === "ultrabrain"));
        assert.isTrue(
          rows.some(
            (row) => row.kind === "category" && row.name === "deep" && row.effective === "cox/u",
          ),
        );
        const newProbe = fixture.last((call) => call.env.COX_OMO_ROUTING_PROBE === "1");
        assert.isDefined(newProbe);
        const newProbeConfig = JSON.parse(newProbe!.env.COX_OMO_TASK_CONFIG!);
        assert.notInclude(Object.keys(newProbeConfig.agents), "librarian");
        assert.notInclude(Object.keys(newProbeConfig.categories), "ultrabrain");
        assert.deepEqual(newProbeConfig.categories.deep.models, ["cox/u"]);

        const newSession = yield* openSessionEnvironment(
          instance,
          instanceId,
          fixture,
          "session-new",
        );
        assert.isDefined(newSession);
        const newSessionConfig = JSON.parse(newSession!.env.COX_OMO_TASK_CONFIG!);
        const newSessionFixed = JSON.parse(newSession!.env.COX_OMO_FIXED_ROLES!);
        assert.notInclude(Object.keys(newSessionConfig.agents), "librarian");
        assert.notInclude(Object.keys(newSessionConfig.categories), "ultrabrain");
        assert.deepEqual(newSessionConfig.categories.deep.models, ["cox/u"]);
        assert.notInclude(newSessionFixed.agents, "librarian");
        assert.include(newSessionFixed.categories, "deep");
        assert.notInclude(newSessionFixed.categories, "ultrabrain");
      }).pipe(Effect.scoped),
  );

  it.effect("never executes a disabled instance's manifest-free launcher", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-driver-disabled-" });
      const binaryPath = path.join(base, "bin", "omo");
      yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
      yield* fs.writeFileString(binaryPath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const fixture = makeOmoSpawner("5.1.180");
      const instance = yield* createInstance({
        instanceId: ProviderInstanceId.make("omo-disabled"),
        binaryPath,
        enabled: false,
        spawner: fixture.spawner,
      });
      yield* instance.snapshot.refresh;
      const snapshot = yield* instance.snapshot.getSnapshot;
      assert.isFalse(snapshot.enabled);
      assert.equal(fixture.calls.length, 0);
    }).pipe(Effect.scoped),
  );
});
