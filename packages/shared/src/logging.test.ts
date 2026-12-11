// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { RotatingFileSink, makeAsyncRotatingFileSink } from "./logging.ts";

const tempDirectories: string[] = [];

const makeTempDirectory = (): string => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-logging-"));
  tempDirectories.push(directory);
  return directory;
};

const captureError = (run: () => unknown): unknown => {
  try {
    run();
  } catch (cause) {
    return cause;
  }
  throw new Error("Expected operation to throw");
};

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

effectIt.layer(NodeServices.layer)("rotating file sinks", (it) => {
  it.effect.each(["synchronous", "asynchronous"] as const)(
    "%s startup prunes only canonical rotation suffixes",
    (mode) =>
      Effect.gen(function* () {
        const directory = makeTempDirectory();
        const filePath = NodePath.join(directory, "debug.log");
        const retained = ["2026-11-20", "04", "4.0", "notes"];
        for (const suffix of [...retained, "4", "50"]) {
          NodeFS.writeFileSync(`${filePath}.${suffix}`, suffix);
        }
        const options = { filePath, maxBytes: 100, maxFiles: 3 };

        if (mode === "synchronous") new RotatingFileSink(options).write("current");
        else yield* (yield* makeAsyncRotatingFileSink(options)).write("current");

        expect(NodeFS.readdirSync(directory).sort()).toEqual(
          ["debug.log", ...retained.map((suffix) => `debug.log.${suffix}`)].sort(),
        );
        expect(NodeFS.readFileSync(filePath, "utf8")).toBe("current");
        for (const suffix of retained) {
          expect(NodeFS.readFileSync(`${filePath}.${suffix}`, "utf8")).toBe(suffix);
        }
      }),
  );

  it.effect("preserves existing backups when renaming the active log fails", () =>
    Effect.gen(function* () {
      const filePath = NodePath.join(makeTempDirectory(), "debug.log");
      const fs = yield* FileSystem.FileSystem;
      const backups = ["previous", "oldest"];
      NodeFS.writeFileSync(filePath, "active");
      for (const [i, contents] of backups.entries()) {
        NodeFS.writeFileSync(filePath + "." + (i + 1), contents);
      }
      const sink = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 8, maxFiles: 2 }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: (source, target) =>
            fs.rename(source === filePath ? filePath + ".missing" : source, target),
        }),
      );
      const failed = yield* sink.write("12345\n").pipe(Effect.result);
      expect(failed._tag).toBe("Failure");
      expect(backups.map((_, i) => NodeFS.readFileSync(filePath + "." + (i + 1), "utf8"))).toEqual(
        backups,
      );
    }),
  );

  it.effect.each(["synchronous", "asynchronous"] as const)(
    "%s publishes an interrupted staged log",
    (mode) =>
      Effect.gen(function* () {
        const filePath = NodePath.join(makeTempDirectory(), "debug.log");
        NodeFS.writeFileSync(filePath, "active");
        NodeFS.writeFileSync(filePath + ".rotating", "staged");
        NodeFS.writeFileSync(filePath + ".1", "previous");
        const options = { filePath, maxBytes: 8, maxFiles: 3 };
        if (mode === "synchronous") new RotatingFileSink(options).write("12345\n");
        else yield* (yield* makeAsyncRotatingFileSink(options)).write("12345\n");
        expect([1, 2, 3].map((i) => NodeFS.readFileSync(filePath + "." + i, "utf8"))).toEqual([
          "active",
          "staged",
          "previous",
        ]);
        expect(NodeFS.existsSync(filePath + ".rotating")).toBe(false);
      }),
  );

  it.effect("serializes concurrent appends across rotation and resumes an existing file", () =>
    Effect.gen(function* () {
      const directory = makeTempDirectory();
      const filePath = NodePath.join(directory, "async.log");
      NodeFS.writeFileSync(`${filePath}.50`, "obsolete");
      const lines = Array.from(
        { length: 100 },
        (_, index) => `${index.toString().padStart(3, "0")}\n`,
      );
      const sink = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 32, maxFiles: 20 });
      yield* Effect.forEach(lines, (line) => sink.write(line), {
        concurrency: "unbounded",
        discard: true,
      });
      const resumed = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 32, maxFiles: 20 });
      yield* resumed.write("100\n");
      expect(NodeFS.existsSync(`${filePath}.50`)).toBe(false);
      const backups = NodeFS.readdirSync(directory)
        .filter((name) => name.startsWith("async.log."))
        .sort((a, b) => Number(b.slice(10)) - Number(a.slice(10)));
      const contents = [...backups, "async.log"].map((name) =>
        NodeFS.readFileSync(NodePath.join(directory, name), "utf8"),
      );
      expect(contents.every((chunk) => Buffer.byteLength(chunk) <= 32)).toBe(true);
      expect(contents.join("")).toBe(lines.join("") + "100\n");
    }),
  );

  it.effect("reports a failed append and recovers its size before the next rotation", () =>
    Effect.gen(function* () {
      const directory = makeTempDirectory();
      const filePath = NodePath.join(directory, "recovery.log");
      NodeFS.writeFileSync(filePath, "old\n");
      const fs = yield* FileSystem.FileSystem;
      let attempts = 0;
      const sink = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 8, maxFiles: 2 }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          writeFile: (path, bytes, options) =>
            ++attempts === 1
              ? fs.writeFile(directory, bytes, options)
              : fs.writeFile(path, bytes, options),
        }),
      );
      const failed = yield* sink.write("new\n").pipe(Effect.result);
      expect(failed._tag).toBe("Failure");
      if (failed._tag === "Failure") expect(failed.failure.operation).toBe("write");
      yield* sink.write("new\n");
      yield* sink.write("end\n");
      expect(NodeFS.readFileSync(`${filePath}.1`, "utf8")).toBe("old\nnew\n");
      expect(NodeFS.readFileSync(filePath, "utf8")).toBe("end\n");
    }),
  );
});

describe("RotatingFileSink", () => {
  it("restores the active log when rotating the oldest backup fails", () => {
    const directory = makeTempDirectory();
    const filePath = NodePath.join(directory, "log.ndjson");
    NodeFS.writeFileSync(`${filePath}.1`, "old backup");
    NodeFS.mkdirSync(`${filePath}.rotating.oldest`);
    const sink = new RotatingFileSink({
      filePath,
      maxBytes: 1,
      maxFiles: 1,
      throwOnError: true,
    });

    sink.write("oversized");

    expect(NodeFS.readFileSync(filePath, "utf8")).toBe("oversized");
    const thrown = captureError(() => sink.write("next"));
    expect(thrown).toMatchObject({ operation: "rotate", filePath });
    expect(NodeFS.readFileSync(filePath, "utf8")).toBe("oversized");
    expect(NodeFS.existsSync(`${filePath}.rotating`)).toBe(false);
  });
});
