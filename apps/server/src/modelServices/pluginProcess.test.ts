import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { ModelServicePluginManifest } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import { TestClock } from "effect/testing";
import { openPlugin, runAuthCommand } from "./pluginProcess.ts";

const FIXTURE_SOURCE = `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.argv[2] ?? "rpc";

const write = (message) => {
  process.stdout.write(JSON.stringify(message) + "\\n");
};
const reply = (id, result) => write({ jsonrpc: "2.0", id, result });
const replyError = (id, message) =>
  write({ jsonrpc: "2.0", id, error: { code: -32000, message } });

if (mode === "cli") {
  process.stderr.write("raw stderr secret\\n");
  process.stdout.write(
    JSON.stringify({
      token: "cli-token",
      ttlSeconds: 120,
      env: process.env,
      argv: process.argv.slice(2),
    }) + "\\n",
  );
} else if (mode === "cli-fail") {
  process.stderr.write("raw stderr secret\\n");
  process.exitCode = 3;
} else if (mode === "cli-bad-json") {
  process.stdout.write("not json\\n");
} else {
  let loginCode = "";
  let slowRequest = null;
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (!line) return;
    const request = JSON.parse(line);
    const { id, method, params } = request;
    if (mode === "crash" && method === "test.crash") {
      process.stderr.write("raw crash secret\\n");
      process.exit(9);
    }
    if (mode === "malformed" && method === "test.malformed") {
      process.stdout.write("not json\\n");
      return;
    }
    if (mode === "oversized" && method === "test.oversized") {
      process.stdout.write("x".repeat(2 * 1024 * 1024) + "\\n");
      return;
    }
    if (mode === "hang" && method === "test.hang") return;
    if (method === "test.echo") {
      if (params && params.slow === true) {
        slowRequest = { id, value: params.value };
        return;
      }
      reply(id, { value: params ? params.value : null });
      if (slowRequest !== null) {
        reply(slowRequest.id, { value: slowRequest.value });
        slowRequest = null;
      }
      return;
    }
    if (method === "test.mismatch") {
      reply(id + 1000, { value: "wrong" });
      reply(id, { value: params ? params.value : null });
      return;
    }
    if (method === "test.environment") {
      reply(id, {
        env: process.env,
        argv: process.argv.slice(2),
        marker: readFileSync("marker.txt", "utf8"),
      });
      return;
    }
    if (method === "auth.loginBegin") {
      loginCode = "login-code";
      reply(id, {
        status: "unauthenticated",
        verificationUrl: "https://example.test/login",
        userCode: loginCode,
      });
      return;
    }
    if (method === "auth.loginComplete") {
      reply(id, {
        status: params && params.code === loginCode ? "authenticated" : "unauthenticated",
      });
      return;
    }
    if (method === "test.error") {
      replyError(id, "raw secret error");
      return;
    }
    reply(id, { method });
  });
}
`;

const withEnv = (updates: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const previous = new Map<string, string | undefined>();
    for (const [name, value] of Object.entries(updates)) {
      previous.set(name, globalThis.process.env[name]);
      globalThis.process.env[name] = value;
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const [name, value] of previous) {
          if (value === undefined) delete globalThis.process.env[name];
          else globalThis.process.env[name] = value;
        }
      }),
    );
  });

const makeFixture = (
  mode: string,
  options?: {
    readonly extraArgs?: ReadonlyArray<string>;
    readonly allowedEnv?: ReadonlyArray<string>;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "plugin-process-test-" });
    const file = path.join(directory, "fixture.mjs");
    yield* fs.writeFileString(file, FIXTURE_SOURCE);
    yield* fs.writeFileString(path.join(directory, "marker.txt"), "fixture-marker");
    const manifest: ModelServicePluginManifest = {
      id: "fixture-plugin",
      name: "Fixture Plugin",
      command: globalThis.process.execPath,
      args: [file, mode, ...(options?.extraArgs ?? [])],
      permissions: {
        allowedHosts: [],
        allowedEnv: [...(options?.allowedEnv ?? [])],
      },
      capabilities: [
        "test.echo",
        "test.environment",
        "test.error",
        "test.malformed",
        "test.oversized",
        "test.hang",
        "test.crash",
        "test.mismatch",
        "auth.loginBegin",
        "auth.loginComplete",
      ],
    };
    return { directory, manifest };
  });

const record = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;

it.live("runs with only allowed environment and literal arguments in the plugin directory", () =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* withEnv({
        PLUGIN_PROCESS_VISIBLE: "visible-value",
        PLUGIN_PROCESS_SECRET: "hidden-value",
      });
      const { directory, manifest } = yield* makeFixture("rpc", {
        allowedEnv: ["PLUGIN_PROCESS_VISIBLE"],
        extraArgs: ["literal $HOME; echo no"],
      });
      const plugin = yield* openPlugin(manifest, directory);
      const result = yield* plugin.call("test.environment", {});
      const value = record(result);
      expect(value.env).toEqual({ PLUGIN_PROCESS_VISIBLE: "visible-value" });
      expect(value.argv).toEqual(["rpc", "literal $HOME; echo no"]);
      expect(value.marker).toBe("fixture-marker");
      expect((value.env as Record<string, string>).PLUGIN_PROCESS_SECRET).toBeUndefined();
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("correlates concurrent replies and preserves persistent login state", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { directory, manifest } = yield* makeFixture("rpc");
      const plugin = yield* openPlugin(manifest, directory);
      expect(plugin.isAlive()).toBe(true);
      const firstFiber = yield* plugin
        .call("test.echo", { value: "first", slow: true })
        .pipe(Effect.forkChild({ startImmediately: true }));
      const second = yield* plugin.call("test.echo", { value: "second" });
      const first = yield* Fiber.join(firstFiber);
      expect(first).toEqual({ value: "first" });
      expect(second).toEqual({ value: "second" });
      expect(yield* plugin.call("test.mismatch", { value: "matched" })).toEqual({
        value: "matched",
      });
      const begun = record(yield* plugin.call("auth.loginBegin", {}));
      expect(begun.userCode).toBe("login-code");
      expect(yield* plugin.call("auth.loginComplete", { code: begun.userCode })).toEqual({
        status: "authenticated",
      });
      expect(plugin.isAlive()).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("isolates JSON-RPC errors without stopping the session", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { directory, manifest } = yield* makeFixture("rpc");
      const plugin = yield* openPlugin(manifest, directory);
      const result = yield* plugin.call("test.error", {}).pipe(Effect.result);
      expect(Result.isFailure(result)).toBe(true);
      if (!Result.isFailure(result)) return;
      const failure = result.failure;
      expect(failure._tag).toBe("ModelServiceError");
      expect(failure.detail).not.toContain("raw secret error");
      expect(plugin.isAlive()).toBe(true);
      expect(yield* plugin.call("test.echo", { value: "after" })).toEqual({ value: "after" });
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("fails pending calls and reports dead after a child crash without leaking stderr", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { directory, manifest } = yield* makeFixture("crash");
      const plugin = yield* openPlugin(manifest, directory);
      const result = yield* plugin.call("test.crash", {}).pipe(Effect.result);
      expect(Result.isFailure(result)).toBe(true);
      if (!Result.isFailure(result)) return;
      const failure = result.failure;
      expect(failure._tag).toBe("ModelServiceError");
      expect(failure.detail).not.toContain("raw crash secret");
      expect(plugin.isAlive()).toBe(false);
      const nextResult = yield* plugin.call("test.echo", { value: "later" }).pipe(Effect.result);
      expect(Result.isFailure(nextResult)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("fails the transport on malformed and oversized child output", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const malformed = yield* makeFixture("malformed");
      const first = yield* openPlugin(malformed.manifest, malformed.directory);
      const malformedResult = yield* first.call("test.malformed", {}).pipe(Effect.result);
      expect(Result.isFailure(malformedResult)).toBe(true);
      if (!Result.isFailure(malformedResult)) return;
      const malformedFailure = malformedResult.failure;
      expect(malformedFailure._tag).toBe("ModelServiceError");
      expect(malformedFailure.detail).not.toContain("not json");
      expect(first.isAlive()).toBe(false);

      const oversized = yield* makeFixture("oversized");
      const second = yield* openPlugin(oversized.manifest, oversized.directory);
      const oversizedResult = yield* second.call("test.oversized", {}).pipe(Effect.result);
      expect(Result.isFailure(oversizedResult)).toBe(true);
      if (!Result.isFailure(oversizedResult)) return;
      const oversizedFailure = oversizedResult.failure;
      expect(oversizedFailure._tag).toBe("ModelServiceError");
      expect(second.isAlive()).toBe(false);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("times out a hung call after ten seconds and stops the child", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { directory, manifest } = yield* makeFixture("hang");
      const plugin = yield* openPlugin(manifest, directory);
      const fiber = yield* plugin
        .call("test.hang", {})
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("10 seconds");
      yield* TestClock.adjust("10 seconds");
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit)).toBe(true);
      const failure = Exit.isFailure(exit) ? Exit.findErrorOption(exit) : Option.none();
      expect(Option.isSome(failure)).toBe(true);
      if (Option.isSome(failure)) {
        expect(failure.value._tag).toBe("ModelServiceError");
        expect(failure.value.detail).toContain("did not respond");
      }
      expect(plugin.isAlive()).toBe(false);
      const nextResult = yield* plugin.call("test.echo", { value: "later" }).pipe(Effect.result);
      expect(Result.isFailure(nextResult)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("runs the auth CLI once with restricted environment and returns parsed JSON", () =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* withEnv({
        PLUGIN_AUTH_VISIBLE: "auth-visible",
        PLUGIN_AUTH_SECRET: "auth-secret",
      });
      const { directory, manifest } = yield* makeFixture("cli", {
        allowedEnv: ["PLUGIN_AUTH_VISIBLE"],
        extraArgs: ["cli-literal"],
      });
      const result = record(yield* runAuthCommand(manifest, directory));
      expect(result.token).toBe("cli-token");
      expect(result.ttlSeconds).toBe(120);
      expect(result.argv).toEqual(["cli", "cli-literal"]);
      expect(result.env).toEqual({ PLUGIN_AUTH_VISIBLE: "auth-visible" });
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("rejects failed or invalid auth CLI output without leaking stderr", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const failed = yield* makeFixture("cli-fail");
      const failedResult = yield* runAuthCommand(failed.manifest, failed.directory).pipe(
        Effect.result,
      );
      expect(Result.isFailure(failedResult)).toBe(true);
      if (!Result.isFailure(failedResult)) return;
      const failedError = failedResult.failure;
      expect(failedError._tag).toBe("ModelServiceError");
      expect(failedError.detail).not.toContain("raw stderr secret");
      const invalid = yield* makeFixture("cli-bad-json");
      const invalidResult = yield* runAuthCommand(invalid.manifest, invalid.directory).pipe(
        Effect.result,
      );
      expect(Result.isFailure(invalidResult)).toBe(true);
      if (!Result.isFailure(invalidResult)) return;
      const invalidError = invalidResult.failure;
      expect(invalidError._tag).toBe("ModelServiceError");
      expect(invalidError.detail).not.toContain("not json");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
