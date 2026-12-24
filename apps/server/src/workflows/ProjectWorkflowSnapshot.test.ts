import * as NodeServices from "@effect/platform-node/NodeServices";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  isProjectWorkflowFile,
  listProjectWorkflowFiles,
  managedWorkflowFileName,
  MAX_PROJECT_WORKFLOW_BYTES,
  MAX_PROJECT_WORKFLOW_FILES,
  prepareProjectSnapshot,
  ProjectWorkflowError,
  readProjectWorkflowTree,
  removeProjectSnapshot,
  snapshotDirectoryName,
  writeProjectWorkflowSource,
} from "./ProjectWorkflowSnapshot.ts";

const withTemp = <A, E>(
  use: (home: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      return yield* fileSystem.makeTempDirectory({ prefix: "cox-project-snapshot-" });
    }),
    use,
    (home) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.remove(home, { recursive: true, force: true });
      }),
  ).pipe(Effect.provide(NodeServices.layer));

const write = Effect.fn("write")(function* (file: string, source: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
  yield* fileSystem.writeFileString(file, source);
});

class ProjectWorkflowSnapshotTestError extends Schema.TaggedError<ProjectWorkflowSnapshotTestError>()(
  "ProjectWorkflowSnapshotTestError",
  { problem: Schema.String },
) {
  override get message(): string {
    return this.problem;
  }
}

const toError = (error: unknown): ProjectWorkflowSnapshotTestError =>
  new ProjectWorkflowSnapshotTestError({
    problem: error instanceof ProjectWorkflowError ? error.message : String(error),
  });

it.effect(
  "lists a workflow with its helper tree and rewrites imports into an immutable snapshot",
  () =>
    withTemp((home) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = path.join(home, "project");
        const workflows = path.join(root, ".cox", "workflows");
        const main = [
          'import { version } from "./lib/helper.ts";',
          'import { other } from "./lib/other";',
          'Cox.workflow("projected", { version, payload: Schema.Struct({}) }, () => Effect.succeed(other));',
        ].join("\n");
        yield* write(path.join(workflows, "release.ts"), main);
        yield* write(
          path.join(workflows, "lib", "helper.ts"),
          'import { deep } from "./deep.ts";\nexport const version = deep;\n',
        );
        yield* write(path.join(workflows, "lib", "deep.ts"), "export const deep = 1;\n");
        yield* write(path.join(workflows, "lib", "other.ts"), "export const other = 2;\n");

        const files = yield* Effect.promise(() => listProjectWorkflowFiles(root));
        assert.equal(files.length, 1);
        const listing = files[0]!;
        assert.equal(listing.file, "release.ts");
        assert.equal(listing.source, main);
        assert.equal(listing.problem, undefined);
        assert.deepEqual(
          listing.dependencies.map((dependency) => dependency.file),
          ["lib/deep.ts", "lib/helper.ts", "lib/other.ts"],
        );
        assert.isTrue(listing.fingerprint.length > 0);

        yield* write(path.join(workflows, "lib", "deep.ts"), "export const deep = 2;\n");
        const changed = yield* Effect.promise(() => listProjectWorkflowFiles(root));
        assert.notEqual(changed[0]!.fingerprint, listing.fingerprint);
        yield* write(path.join(workflows, "lib", "deep.ts"), "export const deep = 1;\n");

        const tree = yield* Effect.promise(() => readProjectWorkflowTree(root, "release.ts"));
        assert.equal(tree.fingerprint, listing.fingerprint);
        const managed = managedWorkflowFileName("project-1", "release.ts", tree.fingerprint);
        assert.isTrue(managed.startsWith("cox-project-"));
        assert.isTrue(isProjectWorkflowFile(managed));
        assert.notEqual(
          managedWorkflowFileName("project-2", "release.ts", tree.fingerprint),
          managed,
        );
        const globalDirectory = path.join(home, "global");
        const prepared = yield* Effect.promise(() =>
          prepareProjectSnapshot(globalDirectory, managed, tree),
        );
        assert.include(prepared.mainSource, `./${snapshotDirectoryName(managed)}/lib/helper.ts`);
        assert.include(prepared.mainSource, `./${snapshotDirectoryName(managed)}/lib/other.ts`);
        assert.equal(
          yield* fileSystem.readFileString(path.join(prepared.snapshotDirectory, "lib", "deep.ts")),
          "export const deep = 1;\n",
        );
        assert.equal(
          yield* fileSystem.readFileString(
            path.join(prepared.snapshotDirectory, "lib", "helper.ts"),
          ),
          'import { deep } from "./deep.ts";\nexport const version = deep;\n',
        );
        yield* Effect.promise(() => removeProjectSnapshot(globalDirectory, managed));
        assert.isFalse(
          yield* fileSystem
            .exists(prepared.snapshotDirectory)
            .pipe(Effect.orElseSucceed(() => false)),
        );
      }),
    ),
);

it.effect(
  "parses real TypeScript, regular expressions and nested template imports into snapshots",
  () =>
    withTemp((home) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = path.join(home, "project");
        const workflows = path.join(root, ".cox", "workflows");
        const regexLine =
          '  const match = /import\\("\\.\\/missing\\.ts"\\)|require\\("\\.\\/x"\\)/gu;';
        const main = [
          "import type { Helper } from './lib/helper.ts';",
          "export { helper } from './lib/helper.ts';",
          "export const run = async (value: Helper): Promise<number> => {",
          '  const loaded = await import("./lib/dynamic");',
          '  const text = `prefix ${await import("./lib/dynamic.ts")} suffix`;',
          regexLine,
          "  return loaded.value + value.value + (match.test(text) ? 1 : 0);",
          "};",
        ].join("\n");
        yield* write(path.join(workflows, "typed.ts"), main);
        yield* write(
          path.join(workflows, "lib", "helper.ts"),
          [
            "export interface Helper { readonly value: number }",
            "export const helper: Helper = { value: 1 };",
          ].join("\n"),
        );
        yield* write(
          path.join(workflows, "lib", "dynamic.ts"),
          'import type { Helper } from "./helper";\nexport const loaded: Helper = { value: 2 };\n',
        );

        const tree = yield* Effect.promise(() => readProjectWorkflowTree(root, "typed.ts"));
        assert.deepEqual(
          tree.dependencies.map((dependency) => dependency.file),
          ["lib/dynamic.ts", "lib/helper.ts"],
        );
        const managed = managedWorkflowFileName("project-ts", "typed.ts", tree.fingerprint);
        const snapshot = snapshotDirectoryName(managed);
        const prepared = yield* Effect.promise(() =>
          prepareProjectSnapshot(path.join(home, "global"), managed, tree),
        );
        assert.include(
          prepared.mainSource,
          `import type { Helper } from './${snapshot}/lib/helper.ts';`,
        );
        assert.include(
          prepared.mainSource,
          `export { helper } from './${snapshot}/lib/helper.ts';`,
        );
        assert.equal(prepared.mainSource.split(`./${snapshot}/lib/dynamic.ts`).length - 1, 2);
        assert.include(prepared.mainSource, regexLine);
      }),
    ),
);

it.effect("rejects dynamic computed imports and requires including template expressions", () =>
  withTemp((home) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = path.join(home, "project");
      const workflows = path.join(root, ".cox", "workflows");
      yield* write(path.join(workflows, "lib", "helper.ts"), "export const value = 1;\n");
      const sources = [
        'export const load = (name: string) => import("./lib/" + name);',
        "export const load = (name: string) => import(`./lib/${name}.ts`);",
        "export const load = () => import(`./lib/helper.ts`);",
        'export const load = (name: string) => require("./lib/" + name);',
        "export const load = (name: string) => require(`./lib/${name}.ts`);",
        "export const load = () => require(`./lib/helper.ts`);",
        "export const load = (name: string) => `prefix ${import(name)} suffix`;",
        "export const load = (name: string) => require?.(`./lib/${name}.ts`);",
        'const path = "./lib/helper.ts";\nexport const load = () => import(path);',
      ];
      for (const source of sources) {
        yield* write(path.join(workflows, "bad.ts"), source);
        const result = yield* Effect.result(
          Effect.tryPromise({
            try: () => readProjectWorkflowTree(root, "bad.ts"),
            catch: (error) => toError(error),
          }),
        );
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.include(String(result.failure), "string literal");
        }
      }
    }),
  ),
);

it.effect("fails visibly when a project listing exceeds its inspection bound", () =>
  withTemp((home) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.join(home, "project");
      const workflows = path.join(root, ".cox", "workflows");
      yield* write(path.join(workflows, "base.ts"), "export default 1;\n");
      for (let index = 0; index < MAX_PROJECT_WORKFLOW_FILES; index += 1) {
        yield* fileSystem.writeFileString(
          path.join(workflows, `flow-${index}.ts`),
          "export default 1;\n",
        );
      }
      const result = yield* Effect.result(
        Effect.tryPromise({
          try: () => listProjectWorkflowFiles(root),
          catch: (error) => toError(error),
        }),
      );
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.include(String(result.failure), "at once");
      }
    }),
  ),
);

it.effect(
  "refuses traversal, symlink and non-relative imports and does not read outside files",
  () =>
    withTemp((home) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = path.join(home, "project");
        const workflows = path.join(root, ".cox", "workflows");
        yield* write(path.join(home, "outside.ts"), "export const secret = 1;\n");
        yield* write(
          path.join(workflows, "escape.ts"),
          'import { secret } from "../../../outside.ts";\nexport const value = secret;\n',
        );
        yield* write(
          path.join(workflows, "bare.ts"),
          'import * as fs from "node:fs";\nexport const value = fs;\n',
        );
        yield* write(
          path.join(workflows, "remote.ts"),
          'export const load = () => import("node:fs");\n',
        );
        const listed = yield* Effect.promise(() => listProjectWorkflowFiles(root));
        for (const name of ["escape.ts", "bare.ts", "remote.ts"]) {
          const entry = listed.find((file) => file.file === name);
          assert.isDefined(entry);
          assert.isString(entry!.problem);
        }
        for (const name of ["escape.ts", "bare.ts", "remote.ts"]) {
          const result = yield* Effect.result(
            Effect.tryPromise({
              try: () => readProjectWorkflowTree(root, name),
              catch: (error) => toError(error),
            }),
          );
          assert.equal(result._tag, "Failure");
        }
        if (symlinksSupported) {
          yield* fileSystem.symlink(
            path.join(home, "outside.ts"),
            path.join(workflows, "linked.ts"),
          );
          yield* write(
            path.join(workflows, "uses-link.ts"),
            'import { secret } from "./linked.ts";\nexport const value = secret;\n',
          );
          const withLink = yield* Effect.promise(() => listProjectWorkflowFiles(root));
          const usesLink = withLink.find((file) => file.file === "uses-link.ts");
          assert.isDefined(usesLink?.problem);
          const listedLink = withLink.find((file) => file.file === "linked.ts");
          assert.equal(listedLink, undefined);
        }
      }),
    ),
);

it.effect("validates names and limits before writing a project workflow", () =>
  withTemp((home) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = path.join(home, "project");
      yield* write(path.join(root, "keep.txt"), "not a workflow\n");
      assert.isFalse(isProjectWorkflowFile("../outside.ts"));
      assert.isFalse(isProjectWorkflowFile("/absolute.ts"));
      assert.isFalse(isProjectWorkflowFile("plain.txt"));
      assert.isTrue(isProjectWorkflowFile("release-1.ts"));

      const tooLarge = "x".repeat(MAX_PROJECT_WORKFLOW_BYTES + 1);
      for (const run of [
        () => readProjectWorkflowTree(root, "../outside.ts"),
        () => writeProjectWorkflowSource(root, "../outside.ts", "export default 1;\n"),
        () => writeProjectWorkflowSource(root, "release.ts", tooLarge),
      ]) {
        const result = yield* Effect.result(
          Effect.tryPromise({
            try: async () => {
              await run();
            },
            catch: (error) => toError(error),
          }),
        );
        assert.equal(result._tag, "Failure");
      }
      const saved = yield* Effect.result(
        Effect.tryPromise({
          try: () => writeProjectWorkflowSource(root, "created.ts", "export default [];\n"),
          catch: (error) => toError(error),
        }),
      );
      assert.equal(saved._tag, "Success");
      const files = yield* Effect.promise(() => listProjectWorkflowFiles(root));
      assert.deepEqual(
        files.map((file) => file.file),
        ["created.ts"],
      );
    }),
  ),
);
