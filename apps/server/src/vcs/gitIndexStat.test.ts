import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  indexHasAdditionalEntries,
  indexHasFlaggedEntries,
  indexIsConfirmedCorrupt,
} from "./gitIndexStat.ts";
import * as VcsProcessModule from "./VcsProcess.ts";
import { VcsProcess } from "./VcsProcess.ts";

const testLayer = VcsProcessModule.layer.pipe(Layer.provideMerge(NodeServices.layer));
const { createHash } = process.getBuiltinModule("node:crypto");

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
      const initial = yield* fs.readFile(indexPath);

      assert.strictEqual(indexHasFlaggedEntries(initial), false);
      assert.isFalse(indexIsConfirmedCorrupt(initial));
      assert.isTrue(indexIsConfirmedCorrupt(new TextEncoder().encode("invalid index")));
      const tampered = Buffer.from(initial);
      tampered[12] = tampered[12]! ^ 0xff;
      assert.isTrue(indexIsConfirmedCorrupt(tampered));

      // Untracked-cache and fsmonitor extensions hold no entry flags, so the scan reads past them.
      yield* git(["config", "core.untrackedCache", "true"]);
      yield* git(["update-index", "--untracked-cache"]);
      yield* git(["config", "core.fsmonitor", "printf tok1\\\\0"]);
      yield* git(["update-index", "--fsmonitor"]);
      yield* git(["status"]);
      const withCaches = yield* fs.readFile(indexPath);
      assert.isTrue(
        Buffer.from(withCaches).includes("UNTR") && Buffer.from(withCaches).includes("FSMN"),
      );
      assert.strictEqual(indexHasFlaggedEntries(withCaches), false);

      yield* git(["update-index", "--assume-unchanged", "a.txt"]);
      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), true);

      yield* git(["update-index", "--no-assume-unchanged", "a.txt"]);
      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), false);

      yield* git(["update-index", "--skip-worktree", "b.txt"]);
      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), true);

      yield* git(["update-index", "--no-skip-worktree", "b.txt"]);
      assert.strictEqual(indexHasFlaggedEntries(yield* fs.readFile(indexPath)), false);

      yield* git(["update-index", "--index-version", "4"]);
      const v4 = yield* fs.readFile(indexPath);
      assert.isNull(indexHasFlaggedEntries(v4));
      assert.isFalse(indexIsConfirmedCorrupt(v4));

      yield* git(["update-index", "--index-version", "2"]);
      yield* git(["update-index", "--split-index"]);
      const split = yield* fs.readFile(indexPath);
      assert.isNull(indexHasFlaggedEntries(split));
      assert.isFalse(indexIsConfirmedCorrupt(split));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect.each(["sha1", "sha256"] as const)(
  "accepts $0 indexes written with index.skipHash",
  (objectFormat) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcsProcess = yield* VcsProcess;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: `git-index-skip-hash-${objectFormat}-`,
      });
      const repo = path.join(root, "repo");
      yield* fs.makeDirectory(repo);
      const git = (args: ReadonlyArray<string>) =>
        vcsProcess.run({ operation: "test.git", command: "git", cwd: repo, args });
      yield* git(["init", "-q", `--object-format=${objectFormat}`]);
      yield* fs.writeFileString(path.join(repo, "a.txt"), "alpha\n");
      yield* git(["-c", "index.skipHash=true", "add", "a.txt"]);
      const index = yield* fs.readFile(path.join(repo, ".git", "index"));
      const checksumBytes = objectFormat === "sha1" ? 20 : 32;
      assert.isTrue(index.subarray(-checksumBytes).every((byte) => byte === 0));
      assert.isFalse(indexIsConfirmedCorrupt(index));
      // An all-zero trailer carries no digest, so body edits cannot confirm corruption either.
      const tampered = Buffer.from(index);
      tampered[12] = tampered[12]! ^ 0xff;
      assert.isFalse(indexIsConfirmedCorrupt(tampered));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("falls back on unknown required extensions and scans unknown optional ones", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "git-index-req-" });
    const repo = path.join(root, "repo");
    yield* fs.makeDirectory(repo);
    const git = (args: ReadonlyArray<string>) =>
      vcsProcess.run({ operation: "test.git", command: "git", cwd: repo, args });
    yield* git(["init", "-q"]);
    yield* fs.writeFileString(path.join(repo, "a.txt"), "alpha\n");
    yield* git(["add", "."]);
    yield* git(["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    const base = Buffer.from(yield* fs.readFile(path.join(repo, ".git", "index")));

    const appendExtension = (signature: string): Uint8Array => {
      const extension = Buffer.alloc(8);
      extension.write(signature, 0, 4, "ascii");
      const body = Buffer.concat([base.subarray(0, base.length - 20), extension]);
      return Buffer.concat([body, createHash("sha1").update(body).digest()]);
    };

    const withOptional = appendExtension("FOOO");
    assert.strictEqual(indexHasFlaggedEntries(withOptional), false);
    assert.strictEqual(indexHasAdditionalEntries(withOptional, base), false);

    const withRequired = appendExtension("test");
    assert.isNull(indexHasFlaggedEntries(withRequired));
    assert.isNull(indexHasAdditionalEntries(withRequired, base));
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect(
  "detects staged additions respecting prefix and ignorePaths, and falls back on unsupported indexes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcsProcess = yield* VcsProcess;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "git-index-extra-" });
      const repo = path.join(root, "repo");
      yield* fs.makeDirectory(path.join(repo, "sub"), { recursive: true });
      const git = (args: ReadonlyArray<string>) =>
        vcsProcess.run({ operation: "test.git", command: "git", cwd: repo, args });
      yield* git(["init", "-q"]);
      yield* fs.writeFileString(path.join(repo, "a.txt"), "alpha\n");
      yield* git(["add", "."]);
      yield* git(["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "init"]);
      const indexPath = path.join(repo, ".git", "index");
      const base = yield* fs.readFile(indexPath);

      assert.strictEqual(indexHasAdditionalEntries(base, base), false);
      assert.strictEqual(indexHasAdditionalEntries(base, null), true);

      yield* fs.writeFileString(path.join(repo, "a.txt"), "edited\n");
      yield* git(["add", "a.txt"]);
      assert.strictEqual(indexHasAdditionalEntries(yield* fs.readFile(indexPath), base), false);

      yield* fs.writeFileString(path.join(repo, "sub", "b.txt"), "beta\n");
      yield* git(["add", "sub/b.txt"]);
      const withSub = yield* fs.readFile(indexPath);
      assert.strictEqual(indexHasAdditionalEntries(withSub, base), true);
      assert.strictEqual(indexHasAdditionalEntries(withSub, base, { prefix: "other/" }), false);
      assert.strictEqual(indexHasAdditionalEntries(withSub, base, { prefix: "sub/" }), true);
      assert.strictEqual(
        indexHasAdditionalEntries(withSub, base, { ignorePaths: new Set(["sub/b.txt"]) }),
        false,
      );

      yield* git(["update-index", "--index-version", "4"]);
      assert.isNull(indexHasAdditionalEntries(yield* fs.readFile(indexPath), base));
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
