import { ModelServiceError, type ModelServicePluginManifest } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const PLUGIN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const CALL_TIMEOUT = "10 seconds";
const MAX_STDOUT_LINE_LENGTH = 1024 * 1024;
const MAX_OUTPUT_LENGTH = 1024 * 1024;
const FORCE_KILL_AFTER = "1 second";
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const DETAILS = {
  invalidConfiguration: "The model service plugin configuration is invalid.",
  pluginStartFailed: "The model service plugin could not be started.",
  pluginStopped: "The model service plugin stopped unexpectedly.",
  pluginRejected: "The model service plugin rejected the request.",
  pluginInvalidResponse: "The model service plugin returned an invalid response.",
  pluginTimedOut: "The model service plugin did not respond in time.",
  pluginRequestInvalid: "The model service plugin request is invalid.",
  authStartFailed: "The model service plugin authentication command could not be started.",
  authFailed: "The model service plugin authentication command failed.",
  authInvalidOutput: "The model service plugin authentication command returned invalid output.",
  authTimedOut: "The model service plugin authentication command did not finish in time.",
} as const;

const buildCommand = (
  manifest: ModelServicePluginManifest,
  directory: string,
  stdin: "pipe" | "ignore",
): { readonly command: ChildProcess.Command } | { readonly error: ModelServiceError } => {
  try {
    if (
      typeof manifest !== "object" ||
      manifest === null ||
      typeof manifest.id !== "string" ||
      !PLUGIN_ID_PATTERN.test(manifest.id) ||
      typeof directory !== "string" ||
      directory.length === 0 ||
      typeof manifest.command !== "string" ||
      manifest.command.length === 0 ||
      manifest.command.includes("\0") ||
      !Array.isArray(manifest.args) ||
      manifest.args.some((arg) => typeof arg !== "string" || arg.includes("\0")) ||
      typeof manifest.permissions !== "object" ||
      manifest.permissions === null ||
      !Array.isArray(manifest.permissions.allowedEnv) ||
      manifest.permissions.allowedEnv.some(
        (name) =>
          typeof name !== "string" ||
          name.length === 0 ||
          name.includes("=") ||
          name.includes("\0"),
      )
    ) {
      return { error: new ModelServiceError({ detail: DETAILS.invalidConfiguration }) };
    }
    const env: Record<string, string> = {};
    const environment = globalThis.process.env;
    for (const name of manifest.permissions.allowedEnv) {
      const value = environment[name];
      if (value !== undefined) env[name] = value;
    }
    const command = ChildProcess.make(manifest.command, [...manifest.args], {
      cwd: directory,
      env,
      extendEnv: false,
      shell: false,
      stdin,
      stdout: "pipe",
      stderr: "pipe",
      forceKillAfter: FORCE_KILL_AFTER,
    });
    return { command };
  } catch {
    return { error: new ModelServiceError({ detail: DETAILS.invalidConfiguration }) };
  }
};

export function openPlugin(
  manifest: ModelServicePluginManifest,
  directory: string,
): Effect.Effect<
  {
    readonly call: (
      method: string,
      params: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<unknown, ModelServiceError>;
    readonly isAlive: () => boolean;
  },
  ModelServiceError,
  Scope.Scope | ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    const built = buildCommand(manifest, directory, "pipe");
    if ("error" in built) return yield* built.error;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(built.command).pipe(
      Effect.mapError(
        (error) => new ModelServiceError({ detail: DETAILS.pluginStartFailed, cause: error }),
      ),
      Effect.catchDefect(() =>
        Effect.fail(new ModelServiceError({ detail: DETAILS.pluginStartFailed })),
      ),
    );
    const outgoing = yield* Queue.bounded<Uint8Array>(64);
    const pending = new Map<number, Deferred.Deferred<unknown, ModelServiceError>>();
    const encoder = new TextEncoder();
    let nextId = 0;
    let alive = true;
    let processExited = false;
    let stoppedError: ModelServiceError | undefined;
    const stop = (error: ModelServiceError) =>
      Effect.suspend(() => {
        if (stoppedError !== undefined) return Effect.void;
        stoppedError = error;
        alive = false;
        const waiters = [...pending.values()];
        pending.clear();
        Queue.shutdownUnsafe(outgoing);
        return Effect.forEach(waiters, (waiter) => Deferred.fail(waiter, error), {
          discard: true,
        }).pipe(
          Effect.andThen(child.kill({ forceKillAfter: FORCE_KILL_AFTER }).pipe(Effect.ignore)),
        );
      }).pipe(Effect.uninterruptible);
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        alive = false;
        yield* stop(new ModelServiceError({ detail: DETAILS.pluginStopped })).pipe(Effect.ignore);
        yield* child.kill({ forceKillAfter: FORCE_KILL_AFTER }).pipe(Effect.ignore);
      }),
    );
    yield* child.exitCode.pipe(
      Effect.ignoreCause,
      Effect.ensuring(
        Effect.sync(() => {
          processExited = true;
          alive = false;
        }),
      ),
      Effect.forkScoped,
    );
    yield* child.stderr.pipe(Stream.runDrain, Effect.ignoreCause, Effect.forkScoped);
    yield* Stream.fromQueue(outgoing).pipe(
      Stream.run(child.stdin),
      Effect.catchCause(() => stop(new ModelServiceError({ detail: DETAILS.pluginStopped }))),
      Effect.forkScoped,
    );
    const handleMessage = (line: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (stoppedError !== undefined) return;
        const decoded = decodeJson(line);
        if (Option.isNone(decoded)) {
          yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
          return;
        }
        const parsed = decoded.value;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
          return;
        }
        const message = parsed as Record<string, unknown>;
        if (message.jsonrpc !== "2.0") {
          yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
          return;
        }
        if (Object.hasOwn(message, "method")) return;
        if (!Object.hasOwn(message, "id")) {
          yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
          return;
        }
        const id = message.id;
        if (typeof id !== "number") return;
        const waiter = pending.get(id);
        if (waiter === undefined) return;
        const hasResult = Object.hasOwn(message, "result");
        const hasError = Object.hasOwn(message, "error");
        if (hasResult === hasError) {
          yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
          return;
        }
        if (hasError) {
          const error = message.error;
          if (
            typeof error !== "object" ||
            error === null ||
            Array.isArray(error) ||
            typeof (error as Record<string, unknown>).code !== "number" ||
            !Number.isInteger((error as Record<string, unknown>).code) ||
            typeof (error as Record<string, unknown>).message !== "string"
          ) {
            yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
            return;
          }
          pending.delete(id);
          yield* Deferred.fail(waiter, new ModelServiceError({ detail: DETAILS.pluginRejected }));
          return;
        }
        pending.delete(id);
        yield* Deferred.succeed(waiter, message.result);
      });
    const decoder = new TextDecoder();
    let lineBuffer = "";
    const onStdout = (chunk: Uint8Array): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (stoppedError !== undefined) return;
        lineBuffer += decoder.decode(chunk, { stream: true });
        let start = 0;
        while (true) {
          const newline = lineBuffer.indexOf("\n", start);
          if (newline === -1) break;
          let line = lineBuffer.slice(start, newline);
          start = newline + 1;
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (line.length > MAX_STDOUT_LINE_LENGTH) {
            yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
            return;
          }
          if (line.length > 0) {
            yield* handleMessage(line);
            if (stoppedError !== undefined) return;
          }
        }
        lineBuffer = lineBuffer.slice(start);
        if (lineBuffer.length > MAX_STDOUT_LINE_LENGTH) {
          yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
        }
      });
    yield* child.stdout.pipe(
      Stream.runForEach(onStdout),
      Effect.andThen(
        Effect.gen(function* () {
          if (stoppedError !== undefined) return;
          const tail = decoder.decode();
          if (tail.length > 0) lineBuffer += tail;
          if (lineBuffer.length > 0) {
            yield* stop(new ModelServiceError({ detail: DETAILS.pluginInvalidResponse }));
          }
        }),
      ),
      Effect.catchCause(() => stop(new ModelServiceError({ detail: DETAILS.pluginStopped }))),
      Effect.ensuring(stop(new ModelServiceError({ detail: DETAILS.pluginStopped }))),
      Effect.forkScoped,
    );
    const stoppedState = (): ModelServiceError | undefined => stoppedError;
    const isAlive = () => alive && !processExited && stoppedError === undefined;
    const call = (
      method: string,
      params: Readonly<Record<string, unknown>>,
    ): Effect.Effect<unknown, ModelServiceError> =>
      Effect.gen(function* () {
        const initiallyStopped = stoppedState();
        if (initiallyStopped !== undefined) return yield* initiallyStopped;
        if (!isAlive()) {
          const error = new ModelServiceError({ detail: DETAILS.pluginStopped });
          yield* stop(error);
          return yield* error;
        }
        const id = ++nextId;
        const encoded = yield* encodeJson({ jsonrpc: "2.0", id, method, params }).pipe(
          Effect.map((line) => encoder.encode(`${line}\n`)),
          Effect.mapError(
            (error) =>
              new ModelServiceError({ detail: DETAILS.pluginRequestInvalid, cause: error }),
          ),
          Effect.catchDefect(() =>
            Effect.fail(new ModelServiceError({ detail: DETAILS.pluginRequestInvalid })),
          ),
        );
        const waiter = yield* Deferred.make<unknown, ModelServiceError>();
        pending.set(id, waiter);
        const exchange = Effect.gen(function* () {
          const beforeOffer = stoppedState();
          if (beforeOffer !== undefined) return yield* beforeOffer;
          if (!isAlive()) {
            const error = new ModelServiceError({ detail: DETAILS.pluginStopped });
            yield* stop(error);
            return yield* error;
          }
          const offered = yield* Queue.offer(outgoing, encoded);
          const afterOffer = stoppedState();
          if (afterOffer !== undefined) return yield* afterOffer;
          if (!offered) {
            const error = new ModelServiceError({ detail: DETAILS.pluginStopped });
            yield* stop(error);
            return yield* error;
          }
          return yield* Deferred.await(waiter);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              pending.delete(id);
            }),
          ),
        );
        const result = yield* exchange.pipe(Effect.timeoutOption(CALL_TIMEOUT));
        if (Option.isNone(result)) {
          const error = new ModelServiceError({ detail: DETAILS.pluginTimedOut });
          yield* stop(error);
          return yield* error;
        }
        return result.value;
      });
    return { call, isAlive };
  });
}

export function runAuthCommand(
  manifest: ModelServicePluginManifest,
  directory: string,
): Effect.Effect<unknown, ModelServiceError, ChildProcessSpawner.ChildProcessSpawner> {
  return Effect.gen(function* () {
    const built = buildCommand(manifest, directory, "ignore");
    if ("error" in built) return yield* built.error;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(built.command).pipe(
          Effect.mapError(
            (error) => new ModelServiceError({ detail: DETAILS.authStartFailed, cause: error }),
          ),
          Effect.catchDefect(() =>
            Effect.fail(new ModelServiceError({ detail: DETAILS.authStartFailed })),
          ),
        );
        yield* Effect.addFinalizer(() =>
          child.kill({ forceKillAfter: FORCE_KILL_AFTER }).pipe(Effect.ignore),
        );
        yield* child.stderr.pipe(Stream.runDrain, Effect.ignoreCause, Effect.forkScoped);
        let stdout = "";
        const stdoutRead = child.stdout.pipe(
          Stream.decodeText(),
          Stream.mapError(() => new ModelServiceError({ detail: DETAILS.authInvalidOutput })),
          Stream.runForEach((chunk) =>
            Effect.suspend(() => {
              if (stdout.length + chunk.length > MAX_OUTPUT_LENGTH) {
                return Effect.fail(new ModelServiceError({ detail: DETAILS.authInvalidOutput }));
              }
              stdout += chunk;
              return Effect.void;
            }),
          ),
        );
        const exitCode = child.exitCode.pipe(
          Effect.map(Number),
          Effect.mapError(
            (error) => new ModelServiceError({ detail: DETAILS.authFailed, cause: error }),
          ),
          Effect.catchDefect(() =>
            Effect.fail(new ModelServiceError({ detail: DETAILS.authFailed })),
          ),
        );
        const result = yield* Effect.all(
          { stdout: stdoutRead, exitCode },
          { concurrency: "unbounded" },
        );
        if (result.exitCode !== 0) {
          return yield* new ModelServiceError({ detail: DETAILS.authFailed });
        }
        const parsed = decodeJson(stdout);
        if (Option.isNone(parsed)) {
          return yield* new ModelServiceError({ detail: DETAILS.authInvalidOutput });
        }
        return parsed.value;
      }),
    ).pipe(
      Effect.timeoutOption(CALL_TIMEOUT),
      Effect.flatMap((result) =>
        Effect.fromOption(result, () => new ModelServiceError({ detail: DETAILS.authTimedOut })),
      ),
      Effect.catchDefect(() => Effect.fail(new ModelServiceError({ detail: DETAILS.authFailed }))),
    );
  });
}
