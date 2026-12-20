import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { indexHasFlaggedEntries } from "./gitIndexStat.ts";
import * as VcsProcessModule from "./VcsProcess.ts";
import { VcsProcess } from "./VcsProcess.ts";

const testLayer = VcsProcessModule.layer.pipe(Layer.provideMerge(NodeServices.layer));

it.effect(
  "detects clean, assume-unchanged, and skip-worktree entries and falls back on unsupported indexes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcsProcess = yield* VcsProcess;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "git-index-flags-" });
      const repo = path.join(root, "repo");
      yield* fs.makeDirectory(repo);
      const git = (args: ReadonlyArray<string>) =>
        vcsProcess.run({ operation: "test.git", command: "git", cwd: repo, args });
      yield* git(["init", "-q"]);
      yield* fs.writeFileString(path.join(repo, "a.txt"), "alpha\n");
      yield* fs.writeFileString(path.join(repo, "b.txt"), "beta\n");
      yield* git(["add", "."]);
      yield* git(["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "init"]);
      const indexPath = path.join(repo, ".git", "index");

      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), false);

      yield* git(["update-index", "--assume-unchanged", "a.txt"]);
      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), true);

      yield* git(["update-index", "--no-assume-unchanged", "a.txt"]);
      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), false);

      yield* git(["update-index", "--skip-worktree", "b.txt"]);
      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), true);

      yield* git(["update-index", "--no-skip-worktree", "b.txt"]);
      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), false);

      yield* git(["update-index", "--index-version", "4"]);
      assert.isNull(indexHasFlaggedEntries(yield* fs.readFile(indexPath)));

      yield* git(["update-index", "--index-version", "2"]);
      yield* git(["update-index", "--split-index"]);
      assert.isNull(indexHasFlaggedEntries(yield* fs.readFile(indexPath)));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
