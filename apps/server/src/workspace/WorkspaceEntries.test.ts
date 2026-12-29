// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { FileFinder } from "@ff-labs/fff-node";
import { it, afterEach, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";
import { vi } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  FilesystemBrowseResult,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
} from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import * as WorkspaceSearchIndex from "./WorkspaceSearchIndex.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

const decodeListEntriesInput = Schema.decodeEffect(ProjectListEntriesInput);
const encodeListEntriesResult = Schema.encodeEffect(ProjectListEntriesResult);
const encodeBrowseResult = Schema.encodeEffect(FilesystemBrowseResult);

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provide(
    ServerConfig.ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-workspace-entries-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.fn(function* (opts?: { prefix?: string; git?: boolean }) {
  const fileSystem = yield* FileSystem.FileSystem;
  const dir = yield* fileSystem.makeTempDirectoryScoped({
    prefix: opts?.prefix ?? "t3code-workspace-entries-",
  });
  if (opts?.git) {
    yield* git(dir, ["init"]);
  }
  return dir;
});

function writeTextFile(
  cwd: string,
  relativePath: string,
  contents = "",
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const absolutePath = path.join(cwd, relativePath);
    yield* fileSystem.makeDirectory(path.dirname(absolutePath), { recursive: true });
    yield* fileSystem.writeFileString(absolutePath, contents);
  });
}

const git = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const process = yield* VcsProcess.VcsProcess;
    const result = yield* process.run({
      operation: "WorkspaceEntries.test.git",
      command: "git",
      cwd,
      args,
      ...(env ? { env } : {}),
      timeoutMs: 10_000,
    });
    return result.stdout.trim();
  });

const searchWorkspaceEntries = (input: {
  cwd: string;
  query: string;
  limit: number;
  kind?: "file" | "directory";
}) =>
  Effect.gen(function* () {
    const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
    return yield* workspaceEntries.search(input);
  });

const appendSeparator = (input: string) =>
  Effect.map(HostProcess.Platform, (platform) =>
    input.endsWith("/") || input.endsWith("\\")
      ? input
      : `${input}${platform === "win32" ? "\\" : "/"}`,
  );

it.layer(layerTest, { excludeTestServices: true })("WorkspaceEntries", (it) => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("list", () => {
    it.effect("lists immediate children including ignored and empty directories", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = yield* HostProcess.Platform;
        yield* writeTextFile(cwd, "tracked.txt");
        yield* git(cwd, ["add", "tracked.txt"]);
        yield* writeTextFile(cwd, ".gitignore", "node_modules/\n.env\ntracked.txt\n");
        yield* writeTextFile(cwd, ".env", "secret=value");
        if (platform !== "win32") yield* writeTextFile(cwd, ":(draft).md");
        yield* writeTextFile(cwd, "node_modules/pkg/index.js");
        // Git labels only the ignored ancestor of a path it reads literally.
        yield* writeTextFile(cwd, "node_modules/pkg/[id].js");
        yield* writeTextFile(cwd, "src/index.ts");
        yield* fileSystem.makeDirectory(path.join(cwd, "empty"));

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const root = yield* workspaceEntries.list({ cwd, directoryPath: "" });
        expect(root.entries).toEqual(
          expect.arrayContaining([
            { path: ".env", kind: "file", ignored: true },
            { path: "node_modules", kind: "directory", ignored: true },
            { path: "src", kind: "directory" },
            { path: "empty", kind: "directory" },
            { path: "tracked.txt", kind: "file" },
            ...(platform === "win32" ? [] : [{ path: ":(draft).md", kind: "file" }]),
          ]),
        );
        expect(root.entries.some((entry) => entry.path.includes("/"))).toBe(false);
        expect(root.entries.some((entry) => entry.path === ".git")).toBe(false);
        expect(root.truncated).toBe(false);
        expect(yield* workspaceEntries.list({ cwd, directoryPath: "node_modules/pkg" })).toEqual({
          entries: expect.arrayContaining([
            { path: "node_modules/pkg/index.js", kind: "file", ignored: true },
            { path: "node_modules/pkg/[id].js", kind: "file", ignored: true },
          ]),
          truncated: false,
        });
        expect(yield* workspaceEntries.list({ cwd, directoryPath: "empty" })).toEqual({
          entries: [],
          truncated: false,
        });
      }),
    );

    it.effect("uses submodule ignore rules and keeps outer rules for ordinary nested clones", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        const origin = yield* makeTempDir({ git: true });
        yield* writeTextFile(cwd, ".gitignore", "vendor/\n");
        yield* git(cwd, ["clone", "--local", "--", origin, "vendor/pkg"]);
        yield* writeTextFile(cwd, "vendor/pkg/index.js");
        yield* git(cwd, ["init", "sub"]);
        yield* writeTextFile(cwd, "sub/.gitignore", "dist/\n");
        yield* writeTextFile(cwd, "sub/dist/out.js");
        const gitlink = yield* git(cwd, ["hash-object", ".gitignore"]);
        yield* git(cwd, ["update-index", "--add", "--cacheinfo", `160000,${gitlink},sub`]);

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const sub = yield* workspaceEntries.list({ cwd, directoryPath: "sub" });
        const dist = yield* workspaceEntries.list({ cwd, directoryPath: "sub/dist" });
        const clone = yield* workspaceEntries.list({ cwd, directoryPath: "vendor/pkg" });
        expect([
          sub.entries.toSorted((a, b) => a.path.localeCompare(b.path)),
          dist.entries,
          clone.entries,
        ]).toEqual([
          [
            { path: "sub/.gitignore", kind: "file" },
            { path: "sub/dist", kind: "directory", ignored: true },
          ],
          [{ path: "sub/dist/out.js", kind: "file", ignored: true }],
          [{ path: "vendor/pkg/index.js", kind: "file", ignored: true }],
        ]);
      }),
    );

    it.effect("lists symlinks as what they point to, hiding ones that cannot be opened", () =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;
        const cwd = yield* makeTempDir({ git: true });
        const outside = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "real.txt");
        yield* writeTextFile(cwd, "realdir/nested.txt");
        yield* writeTextFile(outside, "outside.txt");
        yield* fileSystem.symlink("real.txt", path.join(cwd, "link.txt"));
        yield* fileSystem.symlink("realdir", path.join(cwd, "linkdir"));
        yield* fileSystem.symlink(outside, path.join(cwd, "outside-link"));
        yield* fileSystem.symlink(".git", path.join(cwd, "git-link"));
        yield* fileSystem.symlink("missing", path.join(cwd, "dangling"));

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const root = yield* workspaceEntries.list({ cwd, directoryPath: "" });
        expect(root.entries.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
          { path: "link.txt", kind: "file" },
          { path: "linkdir", kind: "directory" },
          { path: "outside-link", kind: "directory" },
          { path: "real.txt", kind: "file" },
          { path: "realdir", kind: "directory" },
        ]);
        expect(yield* workspaceEntries.list({ cwd, directoryPath: "linkdir" })).toEqual({
          entries: [{ path: "linkdir/nested.txt", kind: "file" }],
          truncated: false,
        });
        expect(yield* workspaceEntries.list({ cwd, directoryPath: "outside-link" })).toEqual({
          entries: [{ path: "outside-link/outside.txt", kind: "file" }],
          truncated: false,
        });
      }),
    );

    it.effect("hides folder links that lead back to a folder on the listed path", () =>
      // "Expand all folders" loads every folder it expands, so a link that loops would
      // keep nesting the same entries without end.
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;
        const cwd = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "a/file.txt");
        yield* writeTextFile(cwd, "b/file.txt");
        yield* fileSystem.symlink(".", path.join(cwd, "self"));
        yield* fileSystem.symlink("..", path.join(cwd, "a/up"));
        yield* fileSystem.symlink("../b", path.join(cwd, "a/to-b"));
        yield* fileSystem.symlink("../a", path.join(cwd, "b/to-a"));

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const paths = (directoryPath: string) =>
          workspaceEntries
            .list({ cwd, directoryPath })
            .pipe(Effect.map(({ entries }) => entries.map((entry) => entry.path).toSorted()));
        expect(yield* paths("")).toEqual(["a", "b"]);
        // A link into a sibling folder is fine on its own...
        expect(yield* paths("a")).toEqual(["a/file.txt", "a/to-b"]);
        // ...but once followed, the sibling's link back is hidden.
        expect(yield* paths("a/to-b")).toEqual(["a/to-b/file.txt"]);
      }),
    );

    it.effect("resolves a folder of many symlinks in bounded batches", () =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;
        const cwd = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        // Shaped like a pnpm `node_modules`: one link per package into `.pnpm`.
        const directoryPath = [...Array.from({ length: 80 }, () => "nested"), "node_modules"].join(
          "/",
        );
        const packages = Array.from({ length: 200 }, (_, index) => `pkg-${index}`);
        yield* Effect.forEach(
          packages,
          (name) =>
            Effect.gen(function* () {
              yield* writeTextFile(cwd, `${directoryPath}/.pnpm/${name}/index.js`);
              yield* fileSystem.symlink(`.pnpm/${name}`, path.join(cwd, directoryPath, name));
            }),
          { concurrency: 32, discard: true },
        );
        const realpath = NodeFSP.realpath;
        let inFlight = 0;
        let maxInFlight = 0;
        vi.spyOn(NodeFSP, "realpath").mockImplementation((async (target: string) => {
          maxInFlight = Math.max(maxInFlight, ++inFlight);
          try {
            return await realpath(target);
          } finally {
            inFlight--;
          }
        }) as typeof NodeFSP.realpath);

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const { entries } = yield* workspaceEntries.list({ cwd, directoryPath });
        expect(entries.map((entry) => entry.path).toSorted()).toEqual(
          [
            `${directoryPath}/.pnpm`,
            ...packages.map((name) => `${directoryPath}/${name}`),
          ].toSorted(),
        );
        expect(entries.every((entry) => entry.kind === "directory")).toBe(true);
        expect(maxInFlight).toBeLessThanOrEqual(64);
      }),
    );

    it.effect("labels the children of wide folders exactly as git does for each child", () =>
      Effect.gen(function* () {
        // Above 1,000 children, listing first asks whether the whole folder is ignored.
        const cwd = yield* makeTempDir({ git: true });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = yield* HostProcess.Platform;
        yield* writeTextFile(cwd, ".gitignore", "node_modules/\ndist/\n\\[id\\]/\n*.map\n:foo/\n");
        yield* Effect.forEach(
          [
            "node_modules",
            "dist",
            "[id]",
            "src",
            ...(platform !== "win32" ? [":foo"] : []),
          ].flatMap((directory) =>
            Array.from({ length: 1001 }, (_, index) => `${directory}/pkg-${index}.js`),
          ),
          (relativePath) => writeTextFile(cwd, relativePath),
          { concurrency: 32, discard: true },
        );
        for (const relativePath of [
          "dist/kept.js",
          "dist/vendored/index.js",
          "i/page.tsx",
          "[id]/page.tsx",
          "[id]/kept.tsx",
          "[id]/vendored/index.js",
          "src/bundle.map",
        ]) {
          yield* writeTextFile(cwd, relativePath);
        }
        yield* git(cwd, [
          "--literal-pathspecs",
          "add",
          "-f",
          "dist/kept.js",
          "dist/vendored/index.js",
          "i/page.tsx",
          "[id]/kept.tsx",
          "[id]/vendored/index.js",
        ]);
        // Labels must not depend on how the user's git config shows untracked files.
        yield* git(cwd, ["config", "status.showUntrackedFiles", "no"]);
        if (platform !== "win32") {
          yield* fileSystem.symlink(path.join(cwd, "src"), path.join(cwd, "node_modules/link"));
        }

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        for (const { directoryPath, ignored, except } of [
          { directoryPath: "node_modules", ignored: true, except: [] },
          { directoryPath: "dist", ignored: true, except: ["dist/kept.js", "dist/vendored"] },
          // `[id]/page.tsx` stays ignored though, as a glob, it would match the tracked `i/page.tsx`.
          { directoryPath: "[id]", ignored: true, except: ["[id]/kept.tsx", "[id]/vendored"] },
          { directoryPath: "src", ignored: false, except: ["src/bundle.map"] },
          ...(platform !== "win32"
            ? [
                // git refuses to classify paths beyond a symlink, so nothing there is labelled.
                { directoryPath: "node_modules/link", ignored: false, except: [] },
                // Git reads ./:foo literally, so :foo/ in .gitignore labels the whole folder.
                { directoryPath: ":foo", ignored: true, except: [] },
              ]
            : []),
        ]) {
          const { entries } = yield* workspaceEntries.list({ cwd, directoryPath });
          expect(entries.length, directoryPath).toBeGreaterThan(1000);
          expect(
            entries
              .filter((entry) => (entry.ignored === true) !== ignored)
              .map((entry) => entry.path)
              .toSorted(),
            directoryPath,
          ).toEqual(except);
        }
      }),
    );

    it.effect("labels bracketed paths in a workspace opened below the repository root", () =>
      Effect.gen(function* () {
        const repo = yield* makeTempDir({ git: true });
        yield* writeTextFile(repo, "app/.gitignore", "\\[id\\]/\n\\[slug\\].log\n");
        yield* writeTextFile(repo, "app/[id]/page.tsx");
        yield* writeTextFile(repo, "app/[slug].log");
        yield* writeTextFile(repo, "app/[keep].ts");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const { entries } = yield* workspaceEntries.list({ cwd: `${repo}/app`, directoryPath: "" });
        expect(entries.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
          { path: ".gitignore", kind: "file" },
          { path: "[id]", kind: "directory", ignored: true },
          { path: "[keep].ts", kind: "file" },
          { path: "[slug].log", kind: "file", ignored: true },
        ]);
      }),
    );

    it.effect("lists a host folder and its parent, each from its own root", () =>
      Effect.gen(function* () {
        const parent = yield* makeTempDir();
        const path = yield* Path.Path;
        yield* writeTextFile(parent, "linked/notes.md");
        yield* writeTextFile(parent, "sibling/readme.md");
        const linked = path.join(parent, "linked");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        expect(yield* workspaceEntries.list({ cwd: linked, directoryPath: "" })).toEqual({
          entries: [{ path: "notes.md", kind: "file" }],
          truncated: false,
        });
        const up = yield* workspaceEntries.list({ cwd: parent, directoryPath: "" });
        expect(up.entries.map((entry) => entry.path).toSorted()).toEqual(["linked", "sibling"]);
        const escape = yield* workspaceEntries
          .list({ cwd: linked, directoryPath: "../sibling" })
          .pipe(Effect.flip);
        expect(escape._tag).toBe("WorkspaceEntriesReadDirectoryError");
      }),
    );

    it.effect("rejects directory traversal and git internals", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir();
        const outside = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, ".git/HEAD");
        yield* writeTextFile(outside, "repo/.git/HEAD");
        const platform = yield* HostProcess.Platform;
        if (platform !== "win32") {
          yield* fileSystem.symlink(path.join(outside, "repo/.git"), path.join(cwd, "external"));
        }
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        for (const directoryPath of [
          "../",
          outside,
          ".git",
          "missing",
          ...(platform !== "win32" ? ["external"] : []),
        ]) {
          const error = yield* workspaceEntries.list({ cwd, directoryPath }).pipe(Effect.flip);
          expect(error._tag).toBe("WorkspaceEntriesReadDirectoryError");
        }
      }),
    );

    it.effect("includes images and other binary files in non-git workspace indexes", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir();
        const imagePaths = ["photo.png", "photo.jpg", "photo.jpeg"];
        const binaryPaths = [...imagePaths, "document.pdf", "archive.zip", "data.bin"];
        for (const filePath of binaryPaths) {
          yield* writeTextFile(cwd, filePath, "\0binary contents\n");
        }
        yield* writeTextFile(cwd, "notes.txt", "plain text\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const expectedPaths = [...binaryPaths, "notes.txt"].toSorted();
        const listed = yield* workspaceEntries.list({ cwd });
        expect(listed.entries.map((entry) => entry.path).toSorted()).toEqual(expectedPaths);
        expect(listed.truncated).toBe(false);

        const searched = yield* workspaceEntries.search({
          cwd,
          query: "",
          limit: 100,
          kind: "file",
        });
        expect(searched.entries.map((entry) => entry.path).toSorted()).toEqual(expectedPaths);
        expect(searched.truncated).toBe(false);

        const images = yield* workspaceEntries.search({
          cwd,
          query: "",
          limit: 100,
          imageOnly: true,
        });
        expect(images.entries.map((entry) => entry.path).toSorted()).toEqual(imagePaths.toSorted());
        expect(images.truncated).toBe(false);
      }),
    );
  });

  describe("listIgnoredFiles", () => {
    it.effect("lists ignored files with sizes and skips wholly ignored folders", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        yield* writeTextFile(cwd, ".gitignore", "node_modules/\n.env*\n");
        yield* writeTextFile(cwd, ".env", "A=1");
        yield* writeTextFile(cwd, "apps/web/index.ts", "y");
        yield* git(cwd, ["add", "apps/web/index.ts"]);
        yield* writeTextFile(cwd, "apps/web/.env.local", "B=22");
        yield* writeTextFile(cwd, "node_modules/pkg/index.js", "x");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        expect(yield* workspaceEntries.listIgnoredFiles({ cwd })).toEqual({
          files: [
            { path: ".env", byteLength: 3 },
            { path: "apps/web/.env.local", byteLength: 4 },
          ],
          truncated: false,
        });
      }),
    );
    it.effect("finds ignored files that sort past the listing limit", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        yield* writeTextFile(cwd, ".gitignore", "*.secret\n");
        for (let index = 1; index <= 801; index += 1) {
          yield* writeTextFile(cwd, `file-${String(index).padStart(3, "0")}.secret`, "s");
        }

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const listed = yield* workspaceEntries.listIgnoredFiles({ cwd, query: "file-205" });
        expect(listed.files).toContainEqual({ path: "file-205.secret", byteLength: 1 });

        const all = yield* workspaceEntries.listIgnoredFiles({ cwd });
        expect(all.files).toHaveLength(200);
        expect(all.files[0]).toEqual({ path: "file-001.secret", byteLength: 1 });
        expect(all.files.at(-1)).toEqual({ path: "file-200.secret", byteLength: 1 });
        expect(all.truncated).toBe(true);
      }),
    );

    it.effect("finds an ignored file listed after more than 4 MiB of ignored paths", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        const deepFolder = Array.from(
          { length: 4 },
          (_, index) => `cache-${index}-${"x".repeat(120)}`,
        ).join("/");
        yield* writeTextFile(cwd, ".gitignore", "*.secret\n");
        // A tracked file keeps Git from collapsing the folder into one entry.
        yield* writeTextFile(cwd, `${deepFolder}/keep.txt`, "tracked");
        yield* git(cwd, ["add", "-A"]);
        yield* Effect.forEach(
          Array.from({ length: 8500 }, (_, index) => `${deepFolder}/${index}.secret`),
          (relativePath) => writeTextFile(cwd, relativePath),
          { concurrency: 32, discard: true },
        );
        yield* writeTextFile(cwd, "z-local.secret", "LOCAL=1");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        expect(yield* workspaceEntries.listIgnoredFiles({ cwd, query: "z-local.secret" })).toEqual({
          files: [{ path: "z-local.secret", byteLength: 7 }],
          truncated: false,
        });
      }),
    );
  });

  describe("search", () => {
    it.effect("keeps the leading dot of a dotfile query", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "cox-workspace-dotfile-", git: true });
        yield* writeTextFile(cwd, "gitattributes-help.md");
        yield* writeTextFile(cwd, ".gitattributes");
        yield* writeTextFile(cwd, "src/githubClient.ts");
        yield* writeTextFile(cwd, ".github/workflows/ci.yml");
        yield* git(cwd, ["add", "-A"]);

        const first = (query: string) =>
          searchWorkspaceEntries({ cwd, query, limit: 5, kind: "file" }).pipe(
            Effect.map((result) => result.entries[0]?.path),
          );

        expect(yield* first(".gitattributes")).toBe(".gitattributes");
        expect(yield* first(".github")).toBe(".github/workflows/ci.yml");
        expect(yield* first("@.gitattributes")).toBe(".gitattributes");
        expect(yield* first("./.gitattributes")).toBe(".gitattributes");
      }),
    );

    it.effect("keeps Git-ignored paths explicitly restored by a .ignore rule", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        yield* writeTextFile(cwd, ".gitignore", "notes/\n");
        yield* writeTextFile(cwd, ".ignore", "!notes/\nnotes/**/*\n!notes/**/\n!notes/**/*.md\n");
        yield* writeTextFile(cwd, "notes/daily/standup.md", "visible in file search");
        yield* writeTextFile(cwd, "notes/daily/standup.txt", "remains hidden");
        const result = yield* searchWorkspaceEntries({
          cwd,
          query: "standup",
          limit: 50,
          kind: "file",
        });
        expect(result.entries).toEqual([{ kind: "file", path: "notes/daily/standup.md" }]);
      }),
    );

    it.effect("applies the file filter before limiting search results", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-file-limit-" });
        yield* writeTextFile(cwd, "src/index.ts");
        yield* writeTextFile(cwd, "src/internal.ts");

        const result = yield* searchWorkspaceEntries({
          cwd,
          query: "src",
          limit: 1,
          kind: "file",
        });

        // Native ranking can put either matching file first.
        expect(result.entries).toHaveLength(1);
        expect(result.entries[0]?.kind).toBe("file");
        expect(["src/index.ts", "src/internal.ts"]).toContain(result.entries[0]?.path);
        expect(result.truncated).toBe(true);
      }),
    );

    it.effect("excludes gitignored paths for git repositories", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-gitignore-", git: true });
        yield* writeTextFile(cwd, ".gitignore", ".convex/\nconvex/\nignored.txt\n");
        yield* writeTextFile(cwd, "src/keep.ts", "export {};");
        yield* writeTextFile(cwd, "ignored.txt", "ignore me");
        yield* writeTextFile(cwd, ".convex/local-storage/data.json", "{}");
        yield* writeTextFile(cwd, "convex/UOoS-l/convex_local_storage/modules/data.json", "{}");
        yield* writeTextFile(cwd, ".git/info/exclude", "info-excluded.txt\n");
        yield* writeTextFile(cwd, "info-excluded.txt", "ignore me");
        yield* writeTextFile(cwd, ".git/configured-excludes", "configured-excluded.txt\n");
        yield* git(cwd, ["config", "core.excludesFile", ".git/configured-excludes"]);
        yield* writeTextFile(cwd, "configured-excluded.txt", "ignore me");

        const result = yield* searchWorkspaceEntries({ cwd, query: "", limit: 100 });
        const paths = result.entries.map((entry) => entry.path);

        expect(paths).toContain("src");
        expect(paths).toContain("src/keep.ts");
        expect(paths).not.toContain("ignored.txt");
        expect(paths).not.toContain("info-excluded.txt");
        expect(paths).not.toContain("configured-excluded.txt");
        expect(paths.some((entryPath) => entryPath.startsWith(".convex/"))).toBe(false);
        expect(paths.some((entryPath) => entryPath.startsWith("convex/"))).toBe(false);
      }),
    );

    it.effect("excludes tracked paths that match ignore rules", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({
          prefix: "t3code-workspace-tracked-gitignore-",
          git: true,
        });
        yield* writeTextFile(cwd, ".convex/local-storage/data.json", "{}");
        yield* writeTextFile(cwd, "src/keep.ts", "export {};");
        yield* git(cwd, ["add", ".convex/local-storage/data.json", "src/keep.ts"]);
        yield* writeTextFile(cwd, ".gitignore", ".convex/\n");

        const result = yield* searchWorkspaceEntries({ cwd, query: "", limit: 100 });
        const paths = result.entries.map((entry) => entry.path);

        expect(paths).toContain("src");
        expect(paths).toContain("src/keep.ts");
        expect(paths.some((entryPath) => entryPath.startsWith(".convex/"))).toBe(false);
      }),
    );

    it.effect("retries the worktree listing without -z only on a Git usage error", () =>
      Effect.gen(function* () {
        const vcsProcess = yield* VcsProcess.VcsProcess;
        const run = vcsProcess.run;
        const listings: Array<ReadonlyArray<string>> = [];
        vi.spyOn(vcsProcess, "run").mockImplementation((input) => {
          if (input.operation !== "WorkspaceEntries.listWorktrees") return run(input);
          listings.push(input.args);
          return input.args.includes("-z")
            ? Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(129),
                stdout: "",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              })
            : run(input);
        });

        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-nested-wt-", git: true });
        yield* writeTextFile(cwd, ".gitignore", ".worktrees/\n");
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"]);
        yield* git(cwd, ["worktree", "add", ".worktrees/x"]);
        yield* writeTextFile(cwd, ".worktrees/x/src/only.ts");

        const result = yield* searchWorkspaceEntries({ cwd, query: "src/only.ts", limit: 10 });

        expect(result.entries).toContainEqual({ path: ".worktrees/x/src/only.ts", kind: "file" });
        expect(listings).toEqual([
          ["worktree", "list", "--porcelain", "-z"],
          ["worktree", "list", "--porcelain"],
        ]);
      }),
    );

    it.effect("asks Git for nested worktrees only when the checkout may have some", () =>
      Effect.gen(function* () {
        const vcsProcess = yield* VcsProcess.VcsProcess;
        const run = vcsProcess.run;
        const listedIn: Array<string> = [];
        vi.spyOn(vcsProcess, "run").mockImplementation((input) => {
          if (input.operation === "WorkspaceEntries.listWorktrees" && input.args.includes("-z")) {
            listedIn.push(input.cwd);
          }
          return run(input);
        });
        const cwd = yield* makeTempDir({ git: true });
        yield* writeTextFile(cwd, ".gitignore", ".worktrees/\nwt/\n");
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"]);

        expect(
          (yield* searchWorkspaceEntries({ cwd, query: "src/only.ts", limit: 10 })).entries,
        ).toEqual([]);
        expect(listedIn).toEqual([]);

        yield* git(cwd, ["worktree", "add", ".worktrees/x"]);
        yield* writeTextFile(cwd, ".worktrees/x/src/only.ts");
        expect(
          (yield* searchWorkspaceEntries({ cwd, query: "src/only.ts", limit: 10 })).entries,
        ).toEqual([{ path: ".worktrees/x/src/only.ts", kind: "file" }]);
        expect(listedIn).toEqual([cwd]);

        // Git skips an inner `.git` without HEAD and objects and finds the parent repository.
        const inner = (yield* Path.Path).join(cwd, "sub");
        yield* writeTextFile(inner, ".gitignore", "wt/\n");
        yield* writeTextFile(inner, ".git/refs/heads/main");
        yield* git(cwd, ["worktree", "add", "sub/wt"]);
        yield* writeTextFile(inner, "wt/src/only.ts");
        expect(
          (yield* searchWorkspaceEntries({ cwd: inner, query: "src/only.ts", limit: 10 })).entries,
        ).toEqual([{ path: "wt/src/only.ts", kind: "file" }]);
        expect(listedIn).toEqual([cwd, inner]);
      }),
    );

    it.effect("finds pasted paths that already name a nested worktree", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        yield* writeTextFile(cwd, ".gitignore", ".worktrees/\n");
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"]);
        yield* git(cwd, ["worktree", "add", ".worktrees/x"]);
        yield* git(cwd, ["worktree", "add", ".worktrees/xyz"]);
        yield* writeTextFile(cwd, ".worktrees/x/src/only.ts");
        yield* writeTextFile(cwd, ".worktrees/xyz/src/only.ts");
        const search = (query: string) =>
          searchWorkspaceEntries({ cwd, query, limit: 10, kind: "file" }).pipe(
            Effect.map((result) => result.entries.map((entry) => entry.path).toSorted()),
          );

        expect(yield* search(".worktrees/x/src/only.ts")).toEqual([".worktrees/x/src/only.ts"]);

        expect(
          yield* search(String.raw`.worktrees\x\src\only.ts`).pipe(
            Effect.provideService(HostProcess.Platform, "win32"),
          ),
        ).toEqual([".worktrees/x/src/only.ts"]);

        // A pasted POSIX path can contain a literal backslash and must not select its slash sibling.
        if (!(yield* HostProcess.isWindows)) {
          const literal = String.raw`src/back\slash.ts`;
          yield* writeTextFile(cwd, `.worktrees/x/${literal}`);
          yield* writeTextFile(cwd, ".worktrees/x/src/back/slash.ts");
          expect(yield* search(literal)).toEqual([`.worktrees/x/${literal}`]);
        }
        // `x` holds a `.worktrees/x` directory of its own, absent from the parent.
        yield* writeTextFile(cwd, ".worktrees/x/.worktrees/x/inner.ts");
        expect(yield* search(".worktrees/x/inner.ts")).toEqual([
          ".worktrees/x/.worktrees/x/inner.ts",
        ]);
        expect(yield* search("src/only.ts")).toEqual([
          ".worktrees/x/src/only.ts",
          ".worktrees/xyz/src/only.ts",
        ]);
      }),
    );

    it.effect("lists worktrees once outside a Git repository", () =>
      Effect.gen(function* () {
        const vcsProcess = yield* VcsProcess.VcsProcess;
        const run = vi.spyOn(vcsProcess, "run");
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-no-repo-" });

        yield* searchWorkspaceEntries({ cwd, query: "src/only.ts", limit: 10 });

        const listings = run.mock.calls.filter(
          ([input]) => input.operation === "WorkspaceEntries.listWorktrees",
        );
        expect(listings).toHaveLength(1);
      }),
    );

    it.effect("finds a path inside a gitignored nested git worktree only by its exact path", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-worktree-", git: true });
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        };
        yield* writeTextFile(cwd, ".gitignore", ".worktrees/\n");
        yield* git(cwd, ["add", ".gitignore"]);
        yield* git(cwd, ["commit", "-m", "init"], env);
        yield* git(cwd, ["worktree", "add", "-b", "x", ".worktrees/x"]);
        yield* writeTextFile(cwd, ".worktrees/x/src/foo.py", "print(1)");
        const expected = [".worktrees/x/src/foo.py"];
        // Windows file names cannot contain a newline.
        if ((yield* HostProcess.Platform) !== "win32") {
          yield* git(cwd, ["worktree", "add", "--detach", ".worktrees/line\nname"]);
          yield* writeTextFile(cwd, ".worktrees/line\nname/src/foo.py", "print(2)");
          expected.unshift(".worktrees/line\nname/src/foo.py");
        }

        const exact = yield* searchWorkspaceEntries({
          cwd,
          query: "src/foo.py",
          limit: 25,
          kind: "file",
        });
        expect(exact.entries.toSorted((a, b) => (a.path < b.path ? -1 : 1))).toEqual(
          expected.map((path) => ({ path, kind: "file" })),
        );

        const partial = yield* searchWorkspaceEntries({ cwd, query: "src/fo", limit: 25 });
        for (const path of expected) {
          expect(partial.entries.map((entry) => entry.path)).not.toContain(path);
        }

        // The composer sends `@./src/foo.py` as written; the index already drops the `./`.
        const dotted = yield* searchWorkspaceEntries({
          cwd,
          query: "./src/foo.py",
          limit: 25,
          kind: "file",
        });
        expect(dotted.entries.toSorted((a, b) => (a.path < b.path ? -1 : 1))).toEqual(
          expected.map((path) => ({ path, kind: "file" })),
        );
      }),
    );

    it.effect("filters symlinked files by glob, exclusion, and multi-word queries like fff", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-symlink-globs-" });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "src/index.ts", "export {};");
        yield* fileSystem.symlink("src/index.ts", path.join(cwd, "index-link.ts"));
        yield* fileSystem.symlink("index.ts", path.join(cwd, "src/nested-link.ts"));
        const longLink = `${"a".repeat(200)}.md`;
        yield* fileSystem.symlink("src/index.ts", path.join(cwd, longLink));
        yield* writeTextFile(cwd, "keep.txt", "");
        yield* writeTextFile(cwd, "图.md", "");
        yield* fileSystem.symlink("图.md", path.join(cwd, "表.md"));
        const search = (query: string) =>
          searchWorkspaceEntries({ cwd, query, limit: 100, kind: "file" }).pipe(
            Effect.map((result) => result.entries.map((entry) => entry.path).toSorted()),
          );

        expect(yield* search("*.ts")).toEqual([
          "index-link.ts",
          "src/index.ts",
          "src/nested-link.ts",
        ]);
        expect(yield* search("**/nested-link.ts")).toEqual(["src/nested-link.ts"]);
        expect(yield* search("*.ts !/src/")).toEqual(["index-link.ts"]);
        expect(yield* search("*.{ts}")).toContain("index-link.ts");
        expect(yield* search("*.ts !src/nested-link.ts")).toEqual([
          "index-link.ts",
          "src/index.ts",
        ]);
        expect(yield* search("*.ts !{i,q}{n,q}{d,q}{e,q}{x,q}{-,q}{l,q}*")).toEqual([
          "src/index.ts",
          "src/nested-link.ts",
        ]);
        expect(yield* search("!*.{ts}")).toEqual(
          [longLink, "keep.txt", "图.md", "表.md"].toSorted(),
        );
        expect(yield* search("!*.{ts,md}")).toEqual(["keep.txt"]);
        // fff's `?` is one UTF-8 byte, so these three-byte names need three.
        expect(yield* search("???.md")).toEqual(["图.md", "表.md"].toSorted());
        expect(yield* search("?.md")).toEqual([]);
        expect(yield* search("link index")).toContain("index-link.ts");
        expect(yield* search("*.ts link nested")).toEqual(["src/nested-link.ts"]);
        // A backtracking regex would stall the server on this pattern against the long link.
        expect(yield* search(`${"*a".repeat(12)}*b`)).toEqual([]);
        expect(yield* search(`*${"{".repeat(20_000)}a${"}".repeat(20_000)}`)).toEqual([]);
      }),
    );

    it.effect("keeps a short bang word as text for symlinked files like fff", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-symlink-bang-" });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "src/index.ts", "export {};");
        yield* fileSystem.symlink("src/index.ts", path.join(cwd, "wow!!.ts"));

        const result = yield* searchWorkspaceEntries({
          cwd,
          query: "!!",
          limit: 100,
          kind: "file",
        });
        expect(result.entries.map((entry) => entry.path)).toContain("wow!!.ts");
      }),
    );
  });

  describe("searchContents", () => {
    it.effect("returns content matches with file paths, line numbers, and ranges", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-search-" });
        yield* writeTextFile(
          cwd,
          "src/shapes.ts",
          "export const square = 4;\nexport const Square = 16;\nexport const squareSize = 8;\n",
        );
        yield* writeTextFile(cwd, "src/other.ts", "const circle = true;\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "Square",
          limit: 100,
          caseSensitive: false,
          wholeWord: true,
          useRegex: false,
        });

        expect(result.matches.map((match) => [match.path, match.lineNumber])).toEqual([
          ["src/shapes.ts", 1],
          ["src/shapes.ts", 2],
        ]);
        expect(result.matches[0]?.matchRanges).toEqual([{ start: 13, end: 19 }]);
        expect(result.truncated).toBe(false);
      }),
    );

    it.effect("honors case sensitivity and gitignore rules", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-ignore-", git: true });
        yield* writeTextFile(cwd, ".gitignore", "ignored.txt\n");
        yield* writeTextFile(cwd, "src/keep.ts", "square\nSquare\n");
        yield* writeTextFile(cwd, "ignored.txt", "Square\n");
        yield* writeTextFile(cwd, ".git/info/exclude", "info-excluded.txt\n");
        yield* writeTextFile(cwd, "info-excluded.txt", "Square\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "Square",
          limit: 100,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });

        expect(result.matches).toHaveLength(1);
        expect(result.matches[0]).toMatchObject({ path: "src/keep.ts", lineNumber: 2 });
      }),
    );

    it.effect("finds file names containing literal braces", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "cox-workspace-braces-" });
        yield* writeTextFile(cwd, "route{draft}.ts", "draft\n");
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.search({
          cwd,
          query: "route{draft}.ts",
          kind: "file",
          limit: 10,
        });
        expect(result.entries).toContainEqual({ path: "route{draft}.ts", kind: "file" });
      }),
    );

    it.effect("finds file names containing literal question marks", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-question-mark-" });
        yield* writeTextFile(cwd, "src/main.ts");
        yield* writeTextFile(cwd, "src/notes.md");
        const platform = yield* HostProcess.Platform;
        if (platform !== "win32") yield* writeTextFile(cwd, "docs/What is new?.md");

        const search = (query: string) =>
          searchWorkspaceEntries({ cwd, query, limit: 10 }).pipe(
            Effect.map((result) => result.entries.map((entry) => entry.path)),
          );

        if (platform !== "win32") {
          expect(yield* search("what is new?")).toEqual(["docs/What is new?.md"]);
        }
        expect(yield* search("src/ma?n.ts")).toEqual(["src/main.ts"]);
        expect(yield* search("src/main.ts?")).toEqual([]);
      }),
    );

    it.effect.skipIf(process.platform === "win32")("preserves POSIX filename backslashes", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "cox-workspace-backslash-" });
        const file = "literal\\backslash.ts";
        yield* writeTextFile(cwd, file, "needle\n");
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "needle",
          limit: 10,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });
        expect(result.matches.map((match) => match.path)).toEqual([file]);
      }),
    );

    it.effect("finds a match beyond the indexed line preview", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "cox-workspace-long-line-" });
        yield* writeTextFile(cwd, "long.txt", "x".repeat(700) + " needle\n");
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const query = { cwd, query: "needle", limit: 10, caseSensitive: true, useRegex: false };
        const result = yield* workspaceEntries.searchContents({ ...query, wholeWord: false });
        expect(result.matches).toMatchObject([
          { path: "long.txt", lineNumber: 1, matchRanges: [] },
        ]);
        const wholeWords = yield* workspaceEntries.searchContents({ ...query, wholeWord: true });
        expect(wholeWords.matches).toEqual(result.matches);
      }),
    );

    it.effect("finds later whole-word matches in a file after rejected raw matches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-late-whole-word-" });
        yield* writeTextFile(cwd, "src/words.ts", `${"afoo\n".repeat(10)}foo\n`);

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "foo",
          limit: 1,
          caseSensitive: true,
          wholeWord: true,
          useRegex: false,
        });

        expect(result.matches).toEqual([
          expect.objectContaining({
            path: "src/words.ts",
            lineNumber: 11,
            matchRanges: [{ start: 0, end: 3 }],
          }),
        ]);
      }),
    );

    it.effect("treats astral-plane letters as whole word characters", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-astral-word-" });
        yield* writeTextFile(cwd, "src/words.ts", "𐐀foo foo foo𐐀\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "foo",
          limit: 100,
          caseSensitive: true,
          wholeWord: true,
          useRegex: false,
        });

        expect(result.matches).toEqual([
          expect.objectContaining({
            path: "src/words.ts",
            lineNumber: 1,
            matchRanges: [{ start: 6, end: 9 }],
          }),
        ]);
      }),
    );

    it.effect("matches punctuation-edged whole-word queries including adjacent occurrences", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-punctuation-" });
        yield* writeTextFile(cwd, "src/words.ts", "-foo- -foo- -foo-\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "-foo-",
          limit: 100,
          caseSensitive: true,
          wholeWord: true,
          useRegex: false,
        });

        expect(result.matches).toHaveLength(1);
        expect(result.matches[0]).toMatchObject({
          path: "src/words.ts",
          lineNumber: 1,
          matchRanges: [
            { start: 0, end: 5 },
            { start: 6, end: 11 },
            { start: 12, end: 17 },
          ],
        });
      }),
    );

    it.effect("caps matches per file so one dense file cannot fill the page", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-per-file-cap-" });
        yield* writeTextFile(cwd, "src/dense.ts", "needle\n".repeat(300));
        yield* writeTextFile(cwd, "src/other.ts", "needle\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "needle",
          limit: 500,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });

        const byPath = new Map<string, number>();
        for (const match of result.matches) {
          byPath.set(match.path, (byPath.get(match.path) ?? 0) + 1);
        }
        expect(byPath.get("src/dense.ts")).toBe(100);
        expect(byPath.get("src/other.ts")).toBe(1);
      }),
    );

    it.effect("preserves regex escapes during case-insensitive searches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-regex-" });
        yield* writeTextFile(cwd, "src/shapes.ts", "Square\nsquare\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "\\SQUARE",
          limit: 100,
          caseSensitive: false,
          wholeWord: false,
          useRegex: true,
        });

        expect(result.matches.map((match) => match.lineNumber)).toEqual([1, 2]);
      }),
    );

    it.effect("searches an invalid regex literally without matching case", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-invalid-regex-" });
        yield* writeTextFile(cwd, "src/calls.ts", "call(Foo(bar));\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "foo(",
          limit: 100,
          caseSensitive: false,
          wholeWord: false,
          useRegex: true,
        });

        expect(result.regexFallbackError).toBeDefined();
        expect(result.matches).toEqual([
          expect.objectContaining({
            path: "src/calls.ts",
            lineNumber: 1,
            matchRanges: [{ start: 5, end: 9 }],
          }),
        ]);
      }),
    );

    it.effect("maps multi-byte lines to string-indexed ranges", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-content-multibyte-" });
        yield* writeTextFile(cwd, "src/notes.ts", 'const label = "héllo wörld";\n');

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "wörld",
          limit: 100,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });

        expect(result.matches).toHaveLength(1);
        const match = result.matches[0]!;
        const range = match.matchRanges[0]!;
        expect(match.lineContent.slice(range.start, range.end)).toBe("wörld");
      }),
    );

    it.effect(
      "retires inactive search variants on passive refresh while keeping active ones live",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTempDir({ prefix: "t3code-workspace-passive-retire-" });
          yield* writeTextFile(cwd, "src/notes.ts", "const needle = 1;\n");
          const rescans = { paths: 0, content: 0 };
          const destroyed = { paths: 0, content: 0 };
          const workspaceEntriesLayer = Layer.effect(
            WorkspaceEntries.WorkspaceEntries,
            WorkspaceEntries.make,
          ).pipe(
            Layer.provide(Layer.fresh(WorkspaceSearchIndex.WorkspaceSearchIndexMap.layer)),
            Layer.provide(
              Layer.succeed(WorkspaceSearchIndex.FileFinderCreate, (options) => {
                const created = FileFinder.create(options);
                if (!created.ok) return created;
                const variant = options.disableContentIndexing ? "paths" : "content";
                const finder = created.value;
                const scanFilesAsync = finder.scanFilesAsync.bind(finder);
                finder.scanFilesAsync = () => {
                  rescans[variant] += 1;
                  return scanFilesAsync();
                };
                const destroy = finder.destroy.bind(finder);
                finder.destroy = () => {
                  destroyed[variant] += 1;
                  destroy();
                };
                return created;
              }),
            ),
          );

          const observed = yield* Effect.gen(function* () {
            const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
            yield* TestClock.adjust("1 hour");
            yield* workspaceEntries.search({ cwd, query: "notes", limit: 10 });
            yield* workspaceEntries.searchContents({
              cwd,
              query: "needle",
              limit: 10,
              caseSensitive: true,
              wholeWord: false,
              useRegex: false,
            });

            // Both variants stay live inside the active window.
            yield* TestClock.adjust("65 seconds");
            yield* workspaceEntries.refresh(cwd, "passive");

            // Keep `paths` active while `content` goes past the 2-minute passive window.
            yield* workspaceEntries.search({ cwd, query: "notes", limit: 10 });
            yield* TestClock.adjust("65 seconds");
            yield* workspaceEntries.refresh(cwd, "passive");

            // Explicit refresh still refreshes a live index past the 2-minute passive window.
            yield* TestClock.adjust("3 minutes");
            yield* workspaceEntries.refresh(cwd);

            // A subsequent passive refresh retires `paths` once inactive, and later passive refreshes no-op.
            yield* workspaceEntries.refresh(cwd, "passive");
            yield* TestClock.adjust("65 seconds");
            yield* workspaceEntries.refresh(cwd, "passive");
            const beforeRebuild = {
              rescans: { ...rescans },
              destroyed: { ...destroyed },
            };

            // A retired variant rebuilds cleanly on the next search.
            yield* writeTextFile(cwd, "src/later.ts", "const needle = 2;\n");
            const rebuilt = yield* workspaceEntries.searchContents({
              cwd,
              query: "needle",
              limit: 10,
              caseSensitive: true,
              wholeWord: false,
              useRegex: false,
            });
            return {
              ...beforeRebuild,
              afterRebuild: rebuilt.matches.map((match) => match.path).toSorted(),
            };
          }).pipe(Effect.provide(Layer.provideMerge(workspaceEntriesLayer, TestClock.layer())));

          expect(observed).toEqual({
            rescans: { paths: 3, content: 1 },
            destroyed: { paths: 1, content: 1 },
            afterRebuild: ["src/later.ts", "src/notes.ts"],
          });
        }),
    );
  });

  describe("browse", () => {
    it.effect("lists numbered folders in natural order", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const cwd = yield* makeTempDir({ prefix: "cox-workspace-browse-natural-" });
        for (const name of ["app10", "app2", "app1"]) {
          yield* writeTextFile(cwd, `${name}/README.md`, "");
        }

        const result = yield* workspaceEntries.browse({
          partialPath: yield* appendSeparator(cwd),
        });

        expect(result.entries.map((entry) => entry.name)).toEqual(["app1", "app2", "app10"]);
      }),
    );

    it.effect("keeps trailing spaces in listed paths on the wire", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-list-padded-" });
        yield* writeTextFile(cwd, "dir /notes ", "x");

        const input = yield* decodeListEntriesInput({
          cwd,
          directoryPath: "dir ",
        });
        const listed = yield* workspaceEntries.list(input);
        const encoded = yield* encodeListEntriesResult(listed);

        expect(encoded.entries.map((entry) => entry.path)).toEqual(["dir /notes "]);
      }),
    );

    it.effect("lists siblings of whitespace-only folders with exact names", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir({ prefix: "cox-workspace-browse-blank-" });
        for (const name of [" ", "padded ", " lead", "normal"]) {
          yield* writeTextFile(cwd, `${name}/README.md`, "");
        }

        const encoded = yield* encodeBrowseResult(
          yield* workspaceEntries.browse({ partialPath: yield* appendSeparator(cwd) }),
        );

        expect(encoded.entries).toEqual([
          { name: " lead", fullPath: path.join(cwd, " lead") },
          { name: "normal", fullPath: path.join(cwd, "normal") },
        ]);
      }),
    );

    it.effect("orders directories with numeric-aware names", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-browse-order-" });
        yield* writeTextFile(cwd, "item10/a.txt", "");
        yield* writeTextFile(cwd, "item2/a.txt", "");
        yield* writeTextFile(cwd, "item1/a.txt", "");

        const result = yield* workspaceEntries.browse({
          partialPath: yield* appendSeparator(cwd),
        });

        expect(result.entries.map((entry) => entry.name)).toEqual(["item1", "item2", "item10"]);
      }),
    );

    it.effect("lists symlinks to directories under their link path", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir({ prefix: "cox-workspace-browse-symlink-" });
        const externalTarget = yield* makeTempDir({
          prefix: "cox-workspace-browse-symlink-target-",
        });
        yield* writeTextFile(cwd, "real-dir/readme.md", "hi");
        yield* writeTextFile(cwd, "plain.txt", "hi");

        yield* fileSystem.symlink(externalTarget, path.join(cwd, "personal"));
        yield* fileSystem.symlink(path.join(cwd, "plain.txt"), path.join(cwd, "file-link"));
        yield* fileSystem.symlink(path.join(cwd, "does-not-exist"), path.join(cwd, "broken-link"));

        const result = yield* workspaceEntries.browse({
          partialPath: yield* appendSeparator(cwd),
        });

        expect(result.entries).toEqual([
          { name: "personal", fullPath: path.join(cwd, "personal") },
          { name: "real-dir", fullPath: path.join(cwd, "real-dir") },
        ]);
      }),
    );

    it.effect("shows dot directories in directory mode and hidden-prefix mode", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir({ prefix: "t3code-workspace-browse-hidden-" });
        yield* writeTextFile(cwd, ".config/settings.json", "{}");
        yield* writeTextFile(cwd, "config/settings.json", "{}");
        const cwdWithSeparator = yield* appendSeparator(cwd);

        const directoryResult = yield* workspaceEntries.browse({
          partialPath: cwdWithSeparator,
        });
        const hiddenPrefixResult = yield* workspaceEntries.browse({
          partialPath: `${cwdWithSeparator}.c`,
        });

        expect(directoryResult.entries.map((entry) => entry.name)).toEqual([".config", "config"]);
        expect(hiddenPrefixResult).toEqual({
          parentPath: cwd,
          entries: [{ name: ".config", fullPath: path.join(cwd, ".config") }],
        });
      }),
    );
  });
});
