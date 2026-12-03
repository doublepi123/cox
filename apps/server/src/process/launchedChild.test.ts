import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as LaunchedChild from "./launchedChild.ts";

it.effect("pipes output and reports exit from a launcher-spawned child", () =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const launch = LaunchedChild.makeLaunch(spawner);
    const child = launch(
      process.execPath,
      ["-e", 'process.stdout.write("launched"); process.stderr.write("child")'],
      { env: process.env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const [code] = yield* Effect.promise(
      () =>
        new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
          child.once("exit", (exitCode: number | null, signal: NodeJS.Signals | null) =>
            resolve([exitCode, signal]),
          ),
        ),
    );
    assert.equal(code, 0);
    assert.equal(stdout, "launched");
    assert.equal(stderr, "child");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
