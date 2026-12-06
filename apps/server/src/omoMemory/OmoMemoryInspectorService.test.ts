import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as OmoMemoryInspectorService from "./OmoMemoryInspectorService.ts";

const instanceId = ProviderInstanceId.make("omo");

const processRunnerLayer = ProcessRunner.layer.pipe(
  Layer.provide(NodeChildProcessSpawner.layer),
  Layer.provide(NodeServices.layer),
);

const memoryLayer = (baseDir: string) => {
  const config = ServerConfig.layerTest(baseDir, { prefix: "omo-memory-inspector-" }).pipe(
    Layer.provide(NodeServices.layer),
  );
  return OmoMemoryInspectorService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        config,
        ServerSettings.layerTest({
          providerInstances: { [instanceId]: { driver: ProviderDriverKind.make("omo") } },
        }),
        processRunnerLayer,
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );
};

it.effect("lists, reads, and commits OMO memory while rejecting unsafe writes", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "omo-memory-inspector-" });
    const service = yield* OmoMemoryInspectorService.OmoMemoryInspectorService.pipe(
      Effect.provide(memoryLayer(baseDir)),
    );
    const empty = yield* service.list({ instanceId });
    expect(empty.initialized).toBe(false);
    expect(empty.files).toEqual([]);

    const notePath = "notes/facts.md";
    const content = "---\ndescription: Project facts\n---\nUseful information.\n";
    const written = yield* service.write({
      instanceId,
      path: notePath,
      content,
      reason: "Add facts",
    });
    expect(written.committed).toBe(true);
    expect(yield* service.write({ instanceId, path: notePath, content })).toMatchObject({
      committed: false,
      path: notePath,
    });
    expect(yield* service.read({ instanceId, path: notePath })).toMatchObject({
      content,
      readOnly: false,
    });
    expect(yield* service.list({ instanceId })).toMatchObject({
      initialized: true,
      files: [{ path: notePath, category: "notes", description: "Project facts", readOnly: false }],
    });

    const processRunner = yield* ProcessRunner.ProcessRunner;
    const log = yield* processRunner.run({
      command: "git",
      args: ["-C", empty.memoryRoot, "log", "-1", "--pretty=%B"],
    });
    expect(log.code).toBe(0);
    expect(log.stdout).toContain("Add facts");
    expect(log.stdout).toContain("Omo-Writer: memory-tool");

    const readonlyPath = "system/policy.md";
    yield* service.write({
      instanceId,
      path: readonlyPath,
      content: "---\nread_only: true\n---\nOwned by the system.\n",
    });
    const readonlyWrite = yield* service
      .write({ instanceId, path: readonlyPath, content: "Changed" })
      .pipe(Effect.flip);
    expect(readonlyWrite.message).toContain("read-only");

    const symlinkPath = path.join(empty.memoryRoot, "notes", "alias.md");
    yield* fs.symlink("facts.md", symlinkPath);
    const symlinkRead = yield* service
      .read({ instanceId, path: "notes/alias.md" })
      .pipe(Effect.flip);
    expect(symlinkRead.message).toContain("symbolic links");

    for (const unsafePath of [
      "../outside.md",
      "/outside.md",
      "notes/.git/config.md",
      "notes/file.txt",
    ]) {
      const failure = yield* service
        .write({ instanceId, path: unsafePath, content: "blocked" })
        .pipe(Effect.flip);
      expect(failure.message).toContain("relative Markdown files");
    }
  }).pipe(Effect.provide(processRunnerLayer.pipe(Layer.provideMerge(NodeServices.layer)))),
);
