import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import { makeCursorCliAuth } from "./auth.ts";

const instanceId = ProviderInstanceId.make("grok-build-auth-test");
const url = "https://accounts.x.ai/oauth2/device?user_code=TEST-CODE";

const harness = Effect.fn("GrokBuildAuth.test.harness")(function* (
  options: {
    readonly apiKey?: string;
    readonly verified?: boolean;
    readonly enabled?: boolean;
    readonly loginOutput?: ReadonlyArray<string>;
  } = {},
) {
  const finish = yield* Deferred.make<void>();
  const interrupted = yield* Deferred.make<void>();
  const calls: ReadonlyArray<string>[] = [];
  let refreshed = 0;
  const spawner = ChildProcessSpawner.make((command) => {
    const { args, options: spawnOptions } = command as unknown as {
      readonly args: ReadonlyArray<string>;
      readonly options: { readonly env: NodeJS.ProcessEnv };
    };
    assert.isUndefined(spawnOptions.env.GROK_AUTH);
    assert.isUndefined(spawnOptions.env.CURSOR_API_KEY);
    assert.equal(spawnOptions.env.GROK_HOME, "/isolated-home/cox/grok-build");
    assert.equal(spawnOptions.env.GROK_DISABLE_AUTOUPDATER, "1");
    calls.push(args);
    const login = args[0] === "login";
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: login
          ? Deferred.await(finish).pipe(
              Effect.as(ChildProcessSpawner.ExitCode(0)),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
            )
          : Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(login),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout:
          args[0] === "--version"
            ? Stream.encodeText(Stream.make("grok 2.0.9 (fixture) [unified]\n"))
            : args[0] === "whoami"
              ? Stream.encodeText(
                  Stream.make(JSON.stringify({ isAuthenticated: options.verified !== false })),
                )
              : Stream.empty,
        stderr: login
          ? Stream.encodeText(
              Stream.make(
                ...(options.loginOutput ?? [
                  "To sign in, open:\nhttps://accounts.x.ai/oauth2/",
                  "device?user_code=TEST-CODE\nConfirm this code:\nTEST-CODE\n",
                ]),
              ),
            )
          : Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  const controller = yield* makeCursorCliAuth({
    instanceId,
    enabled: options.enabled ?? true,
    settings: { binaryPath: "grok", apiEndpoint: "https://legacy.example" },
    environment: {
      HOME: "/isolated-home",
      GROK_HOME: "/isolated-home/cox/grok-build",
      GROK_AUTH: "retired-launcher-token",
      CURSOR_API_KEY: "retired-sdk-key",
      ...(options.apiKey ? { XAI_API_KEY: options.apiKey } : {}),
    },
    canStart: Effect.succeed(true),
    onChanged: Effect.sync(() => {
      refreshed++;
    }),
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
  const phase = (value: ProviderAuthState["phase"], owner = "owner") =>
    controller.subscribe(owner).pipe(
      Stream.filter((state) => state.phase === value),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  return { controller, phase, finish, interrupted, calls, refreshed: () => refreshed };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Grok Build login", (it) => {
  it.effect("publishes the CLI browser sign-in link without a device code", () =>
    Effect.gen(function* () {
      const query = "redirect_uri=grok%3A%2F%2Flogin%3Fstate%3Dfixture&force_authkit=1";
      const h = yield* harness({
        loginOutput: [
          "Open this URL in a browser to sign in:\n\n",
          "  https://cursor.com.example.org/api/auth/login?force_authkit=1\n",
          "  https://cursor.com/api/auth/login?",
          `${query}\n\nWaiting for the sign-in to finish...\n`,
        ],
      });
      yield* h.controller.start("owner");
      const waiting = yield* h.phase("waiting");
      assert.deepEqual(waiting.interaction, {
        id: "grok-build-device-code",
        type: "browser",
        url: `https://cursor.com/api/auth/login?${query}`,
        requiresConsent: false,
      });
      yield* Deferred.succeed(h.finish, undefined);
      yield* h.phase("succeeded");
      assert.deepEqual(h.calls.at(-1), ["whoami", "--format", "json"]);
      assert.strictEqual(h.refreshed(), 1);
    }).pipe(Effect.scoped),
  );

  it.effect("waits for CLI verification, refreshes account state and supports sign-out", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.controller.start("owner");
      const waiting = yield* h.phase("waiting");
      assert.deepEqual(waiting.interaction, {
        type: "deviceCode",
        id: "grok-build-device-code",
        url,
        userCode: "TEST-CODE",
      });
      const other = yield* h.controller
        .subscribe("another-browser")
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      assert.isNull(other.interaction);
      yield* Deferred.succeed(h.finish, undefined);
      yield* h.phase("succeeded");
      assert.strictEqual(h.refreshed(), 1);
      assert.deepEqual(h.calls, [
        ["--version"],
        ["login", "--device-auth"],
        ["whoami", "--format", "json"],
      ]);
      yield* h.controller.logout(Effect.void);
      assert.deepEqual(h.calls.at(-1), ["logout"]);
      assert.strictEqual(h.refreshed(), 2);
    }).pipe(Effect.scoped),
  );

  it.effect("interrupts cancelled login without verifying it or refreshing credentials", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const started = yield* h.controller.start("owner");
      yield* h.phase("waiting");
      yield* h.controller.cancel("owner", started.flowId!);
      yield* Deferred.await(h.interrupted);
      yield* h.phase("cancelled");
      assert.deepEqual(h.calls, [["--version"], ["login", "--device-auth"]]);
      assert.strictEqual(h.refreshed(), 0);
    }).pipe(Effect.scoped),
  );

  it.effect("does not call an unverified login successful", () =>
    Effect.gen(function* () {
      const h = yield* harness({ verified: false });
      yield* h.controller.start("owner");
      yield* h.phase("waiting");
      yield* Deferred.succeed(h.finish, undefined);
      const failed = yield* h.phase("failed");
      assert.include(failed.message!, "did not confirm");
      assert.strictEqual(h.refreshed(), 0);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps API-key instances out of browser sign-in and sign-out", () =>
    Effect.gen(function* () {
      const h = yield* harness({ apiKey: "test-only" });
      yield* h.controller.start("owner");
      yield* h.phase("failed");
      const failure = yield* Effect.flip(h.controller.logout(Effect.void));
      assert.include(failure.detail, "XAI_API_KEY");
      assert.deepEqual(h.calls, []);
    }).pipe(Effect.scoped),
  );
});
