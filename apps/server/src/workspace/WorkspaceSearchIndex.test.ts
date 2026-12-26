import * as NodeModule from "node:module";

import {
  FileFinder,
  ok,
  type FileItem,
  type GrepCursor,
  type GrepOptions,
  type GrepResult,
  type WatchBatchCallback,
  type WatchEvent,
} from "@ff-labs/fff-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { ExitCode } from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as WorkspaceSearchIndex from "./WorkspaceSearchIndex.ts";
import * as VcsProcessModule from "../vcs/VcsProcess.ts";
import { VcsProcess } from "../vcs/VcsProcess.ts";

const testLayer = VcsProcessModule.layer.pipe(Layer.provideMerge(NodeServices.layer));

afterEach(() => {
  vi.restoreAllMocks();
});

it.live("keeps file filters and whitespace in regex searches", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-regex-filters-" });
    yield* fileSystem.makeDirectory(path.join(cwd, "src"));
    yield* fileSystem.makeDirectory(path.join(cwd, "other"));
    yield* fileSystem.writeFileString(path.join(cwd, "src/app.ts"), "  HELLO\n");
    yield* fileSystem.writeFileString(path.join(cwd, "src/api.ts"), "fetch('/API/Users')\n");
    yield* fileSystem.writeFileString(path.join(cwd, "other/app.ts"), "HELLO\n");
    yield* fileSystem.writeFileString(path.join(cwd, "other/app.js"), " HELLO\n");
    yield* fileSystem.writeFileString(path.join(cwd, "other/crlf.txt"), "tail;\r\n");

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (query: string) =>
      searchIndex.searchContents({
        query,
        limit: 10,
        caseSensitive: false,
        wholeWord: false,
        useRegex: true,
      });
    const paths = (query: string) =>
      search(query).pipe(
        Effect.map((result) => result.matches.map((match) => match.path).toSorted()),
      );

    expect(yield* paths("^  hello")).toEqual(["src/app.ts"]);
    expect(yield* paths("src/ ^  hello")).toEqual(["src/app.ts"]);
    expect(yield* paths("^  hello src/")).toEqual(["src/app.ts"]);
    expect(yield* paths("(?x)^  hello")).toEqual(["other/app.ts"]);
    expect(yield* paths("(?-x)^  hello")).toEqual(["src/app.ts"]);
    const caseSensitive = yield* searchIndex.searchContents({
      query: "^  HELLO",
      limit: 10,
      caseSensitive: true,
      wholeWord: false,
      useRegex: true,
    });
    expect(caseSensitive.matches.map((match) => match.path)).toEqual(["src/app.ts"]);
    expect(yield* paths("src/ hello")).toEqual(["src/app.ts"]);
    expect(yield* paths("!other/ hello")).toEqual(["src/app.ts"]);
    expect(yield* paths("*.js hel+o")).toEqual(["other/app.js"]);
    expect(yield* paths("Api/uSERS")).toEqual(["src/api.ts"]);
    expect(yield* paths("src/ api/users")).toEqual(["src/api.ts"]);
    expect(yield* paths("/api/")).toEqual(["src/api.ts"]);
    expect(yield* paths("tail;$")).toEqual(["other/crlf.txt"]);
    expect(yield* paths("other/ tail;$")).toEqual(["other/crlf.txt"]);
    expect(yield* paths("tail;.$")).toEqual([]);
    const invalid = yield* search("a.b(");
    expect(invalid.regexFallbackError).toBeDefined();
    expect(invalid.regexFallbackError).not.toContain("(?R");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("matches CRLF line anchors through git grep while the content index builds", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcs = yield* VcsProcess;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "cox-search-crlf-" });
      yield* vcs.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
      yield* fs.writeFileString(path.join(cwd, "crlf.txt"), "1;\r\n");
      const finder = {
        destroy: () => undefined,
        getScanProgressAsync: async () => ({ ok: true, value: { isScanning: true } }),
        watchAsync: async () => ({ ok: true, value: () => undefined }),
      } as unknown as FileFinder;
      const index = yield* WorkspaceSearchIndex.make(cwd, "content").pipe(
        Effect.provideService(WorkspaceSearchIndex.FileFinderCreate, () => ({
          ok: true,
          value: finder,
        })),
      );
      const search = (query: string) =>
        index.searchContents({
          query,
          limit: 10,
          caseSensitive: true,
          wholeWord: false,
          useRegex: true,
        });
      expect((yield* search("1;$")).matches.map((match) => match.matchRanges)).toEqual([
        [{ start: 0, end: 2 }],
      ]);
      expect((yield* search("1;.$")).matches).toEqual([]);
      const invalid = yield* search("a.b(");
      expect(invalid.matches).toEqual([]);
      expect(invalid.regexFallbackError).toBeDefined();
      expect(invalid.regexFallbackError).not.toContain("(*ANYCRLF)");
    }).pipe(Effect.provide(testLayer)),
  ),
);

it.live("skips .git segments but keeps .gitignore and .github searchable", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-git-segment-" });
    yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
    yield* fileSystem.makeDirectory(path.join(cwd, ".github"));
    yield* fileSystem.makeDirectory(path.join(cwd, "linked"));
    yield* fileSystem.writeFileString(path.join(cwd, ".github/ci.yml"), "needle\n");
    yield* fileSystem.writeFileString(path.join(cwd, ".gitignore"), "# needle\n");
    yield* fileSystem.writeFileString(path.join(cwd, "linked/.git"), "gitdir: needle\n");

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const result = yield* searchIndex.searchContents({
      query: "needle",
      limit: 10,
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    });

    expect(result.matches.map((match) => match.path).toSorted()).toEqual([
      ".github/ci.yml",
      ".gitignore",
    ]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

function fileItem(relativePath: string): FileItem {
  return {
    relativePath,
    fileName: relativePath.slice(relativePath.lastIndexOf("/") + 1),
    size: 1,
    modified: 0,
    accessFrecencyScore: 0,
    modificationFrecencyScore: 0,
    totalFrecencyScore: 0,
    gitStatus: "clean",
  };
}

it.effect("filters image searches before applying the result limit", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const items = [
        ...Array.from({ length: 200 }, (_, index) => fileItem(`src/file-${index}.ts`)),
        fileItem("public/icon.svg"),
      ];
      const fileSearch = vi.fn(() => ({
        ok: true as const,
        value: {
          items,
          scores: [],
          totalMatched: items.length,
          totalFiles: items.length,
        },
      }));
      const finder = {
        destroy: vi.fn(),
        watchAsync: async () => ({ ok: true, value: () => undefined }),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
        fileSearch,
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* WorkspaceSearchIndex.make("/workspace/project").pipe(
        Effect.provide(NodeServices.layer),
        Effect.provideService(VcsProcess, {
          run: () =>
            Effect.succeed({
              exitCode: ExitCode(0),
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            }),
        }),
      );
      const resultWithoutKind = yield* searchIndex.search("", 200, undefined, true);
      const resultWithDirectoryKind = yield* searchIndex.search("", 200, "directory", true);

      expect(resultWithoutKind.entries).toEqual([{ kind: "file", path: "public/icon.svg" }]);
      expect(resultWithDirectoryKind.entries).toEqual([{ kind: "file", path: "public/icon.svg" }]);
      expect(fileSearch).toHaveBeenCalledTimes(2);
      expect(fileSearch).toHaveBeenCalledWith(expect.stringContaining("**/*."), { pageSize: 201 });
    }),
  ),
);

it.effect("continues whole-word searches after a filtered grep page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const nextCursor = {
        __brand: "GrepCursor",
        _offset: 1,
      } as GrepCursor;
      const grepResult = (
        lineContent: string,
        matchRanges: Array<[number, number]>,
        cursor: GrepCursor | null,
      ): GrepResult => ({
        items: [
          {
            relativePath: "src/words.ts",
            fileName: "words.ts",
            gitStatus: "unmodified",
            size: lineContent.length,
            modified: 0,
            isBinary: false,
            totalFrecencyScore: 0,
            accessFrecencyScore: 0,
            modificationFrecencyScore: 0,
            lineNumber: 1,
            col: 0,
            byteOffset: 0,
            lineContent,
            matchRanges,
          },
        ],
        totalMatched: 1,
        totalFilesSearched: 1,
        totalFiles: 1,
        filteredFileCount: 1,
        nextCursor: cursor,
      });
      const grep = vi.fn((_query: string, options?: GrepOptions) =>
        options?.cursor
          ? { ok: true as const, value: grepResult("needle", [[0, 6]], null) }
          : {
              ok: true as const,
              value: grepResult("needleSuffix", [[0, 6]], nextCursor),
            },
      );
      const finder = {
        destroy: vi.fn(),
        watchAsync: async () => ({ ok: true, value: () => undefined }),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
        grep,
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* WorkspaceSearchIndex.make("/workspace/project", "content").pipe(
        Effect.provide(NodeServices.layer),
        Effect.provideService(VcsProcess, {
          run: () =>
            Effect.succeed({
              exitCode: ExitCode(0),
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            }),
        }),
      );
      const result = yield* searchIndex.searchContents({
        query: "needle",
        limit: 1,
        caseSensitive: true,
        wholeWord: true,
        useRegex: false,
      });

      expect(result).toEqual({
        matches: [
          {
            path: "src/words.ts",
            lineNumber: 1,
            lineContent: "needle",
            matchRanges: [{ start: 0, end: 6 }],
          },
        ],
        truncated: false,
      });
      expect(grep).toHaveBeenCalledTimes(2);
      expect(grep.mock.calls[1]?.[1]?.cursor).toBe(nextCursor);
    }),
  ),
);

it.live("finds non-ASCII whole words after the native match cap", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "cox-whole-word-" });
      yield* fs.writeFileString(path.join(cwd, "words.txt"), "wörldé\n".repeat(150) + "wörld\n");
      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const result = yield* searchIndex.searchContents({
        query: "wörld",
        limit: 10,
        caseSensitive: true,
        wholeWord: true,
        useRegex: false,
      });
      expect(result.matches).toEqual([
        {
          path: "words.txt",
          lineNumber: 151,
          lineContent: "wörld",
          matchRanges: [{ start: 0, end: 5 }],
        },
      ]);
    }).pipe(Effect.provide(VcsProcessModule.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  ),
);

it.live("checks whole lines while returning only visible match ranges", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "cox-long-lines-" });
      yield* fs.writeFileString(
        path.join(cwd, "long.ts"),
        [
          `${" ".repeat(600)}token`,
          `${" ".repeat(507)}tokenized`,
          `é token ${"d".repeat(600)} token`,
          `é tokenized${" ".repeat(600)}token`,
        ].join("\r\n"),
      );
      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const search = (query: string, wholeWord: boolean, useRegex: boolean) =>
        searchIndex
          .searchContents({ query, wholeWord, useRegex, limit: 20, caseSensitive: true })
          .pipe(
            Effect.map(({ matches }) =>
              matches.map(({ lineNumber, matchRanges }) => [lineNumber, matchRanges]),
            ),
          );
      const words = [
        [1, []],
        [3, [{ start: 2, end: 7 }]],
        [4, []],
      ];
      expect(yield* search("token", true, false)).toEqual(words);
      expect(yield* search("tok+en", true, true)).toEqual(words);
      expect(yield* search("tok+en\\w*", false, true)).toEqual([
        [1, []],
        [2, []],
        [3, [{ start: 2, end: 7 }]],
        [4, [{ start: 2, end: 11 }]],
      ]);
    }).pipe(Effect.provide(VcsProcessModule.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  ),
);

it.effect("refreshes the index through FFF's asynchronous scan", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const scanFilesAsync = vi.fn(async () => ({ ok: true as const, value: undefined }));
      const finder = {
        destroy: vi.fn(),
        watchAsync: async () => ({ ok: true, value: () => undefined }),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
        scanFilesAsync,
        isScanning: () => false,
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* WorkspaceSearchIndex.make("/workspace/project").pipe(
        Effect.provide(NodeServices.layer),
        Effect.provideService(VcsProcess, {
          run: () =>
            Effect.succeed({
              exitCode: ExitCode(0),
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            }),
        }),
      );
      yield* searchIndex.refresh();
      yield* searchIndex.refresh("passive");
      yield* searchIndex.refresh("passive");
      expect(scanFilesAsync).toHaveBeenCalledOnce();
      yield* searchIndex.refresh();
      expect(scanFilesAsync).toHaveBeenCalledTimes(2);
    }),
  ),
);

it.live("reloads Git and .ignore rules when the index watcher reports a rescan", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcs = yield* VcsProcess;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "cox-ignore-rescan-" });
    const gitignore = path.join(cwd, ".gitignore");
    yield* vcs.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
    yield* fs.writeFileString(gitignore, "");
    yield* fs.writeFileString(path.join(cwd, "match.ts"), "needle\n");
    const hasSymlink = (yield* HostProcess.Platform) !== "win32";
    if (hasSymlink) yield* fs.symlink("match.ts", path.join(cwd, "match-link.ts"));
    const callbacks: WatchBatchCallback[] = [];
    const file = fileItem("match.ts");
    const files = { items: [file], totalMatched: 1, scores: [], totalFiles: 1 };
    vi.spyOn(FileFinder, "create").mockReturnValueOnce({
      ok: true,
      value: {
        destroy: vi.fn(),
        waitForIndexReady: async () => ({ ok: true, value: true }),
        watchAsync: async (callback: WatchBatchCallback) => {
          callbacks.push(callback);
          return { ok: true, value: () => undefined };
        },
        fileSearch: () => ({ ok: true, value: files }),
        grep: () => ({
          ok: true,
          value: {
            items: [{ ...file, lineNumber: 1, lineContent: "needle", matchRanges: [[0, 6]] }],
            totalMatched: 1,
            nextCursor: null,
          },
        }),
      } as unknown as FileFinder,
    });
    const index = yield* WorkspaceSearchIndex.make(cwd, "content");
    const entries = index.search("match", 10, "file");
    const contents = index.searchContents({
      query: "needle",
      limit: 10,
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    });
    expect((yield* entries).entries).toContainEqual({ path: "match.ts", kind: "file" });
    expect((yield* contents).matches.map((match) => match.path)).toEqual(["match.ts"]);

    if (hasSymlink) {
      expect((yield* entries).entries).toContainEqual({ path: "match-link.ts", kind: "file" });
    }
    yield* fs.writeFileString(gitignore, "match*.ts\n");
    for (const notify of callbacks) notify([{ kind: "rescan", path: cwd }]);
    expect((yield* entries).entries).toEqual([]);
    expect((yield* contents).matches).toEqual([]);

    yield* fs.writeFileString(path.join(cwd, ".ignore"), "!match.ts\n");
    for (const notify of callbacks) notify([{ kind: "rescan", path: cwd }]);
    expect((yield* entries).entries).toContainEqual({ path: "match.ts", kind: "file" });
    expect((yield* contents).matches.map((match) => match.path)).toEqual(["match.ts"]);
  }).pipe(
    Effect.scoped,
    Effect.provide(VcsProcessModule.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it.effect("keeps symlinks Git does not ignore when a link's name looks like a git pathspec", () =>
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) === "win32") return;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcs = yield* VcsProcess;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "cox-symlink-pathspec-" });
    const git = (...args: string[]) =>
      vcs.run({ operation: "test.git", command: "git", args, cwd });
    yield* git("init");
    yield* fs.writeFileString(path.join(cwd, ".gitignore"), "ignored-link\n");
    yield* fs.writeFileString(path.join(cwd, "a.ts"), "");
    for (const link of ["docs-link", ":(link)", "ignored-link"]) {
      yield* fs.symlink("a.ts", path.join(cwd, link));
    }
    yield* git("add", "-f", "ignored-link");
    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    const listed = yield* searchIndex.list();
    expect(listed.entries.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([":(link)", "docs-link"]),
    );
    expect(listed.entries.map((entry) => entry.path)).not.toContain("ignored-link");
    expect((yield* searchIndex.search(":(link)", 10, "file")).entries).toContainEqual({
      path: ":(link)",
      kind: "file",
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(VcsProcessModule.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it.live("finds indexed whole-word hits past the line preview", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-long-line-" });
    yield* fileSystem.writeFileString(
      path.join(cwd, "long.ts"),
      [
        `${" ".repeat(600)}needle`,
        `${" ".repeat(600)}needleSuffix`,
        // The preview is cut right after these hits, and inside the é.
        `${" ".repeat(505)}needle\u00e9`,
        `${" ".repeat(506)}needle ${"x".repeat(100)}`,
        // Rust's `\b` takes `²` for a boundary; the JS word check does not.
        `${" ".repeat(600)}needle²`,
        "needleé x",
      ].join("\n"),
    );

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (options: { query?: string; wholeWord: boolean; useRegex: boolean }) =>
      searchIndex
        .searchContents({ query: "needle", limit: 10, caseSensitive: true, ...options })
        .pipe(Effect.map((result) => result.matches.map((match) => match.lineNumber)));

    expect(yield* search({ wholeWord: false, useRegex: false })).toEqual([1, 2, 3, 4, 5, 6]);
    expect(yield* search({ wholeWord: true, useRegex: false })).toEqual([1, 4]);
    expect(yield* search({ wholeWord: true, useRegex: true })).toEqual([1, 4]);
    // An empty alternative matches beside any space, which must not confirm a long line.
    expect(yield* search({ query: "needle|^", wholeWord: true, useRegex: true })).toEqual([1, 4]);
    expect(yield* search({ query: "ne+dle", wholeWord: true, useRegex: true })).toEqual([1, 4]);
    // The shorter alternative must not hide the whole word that starts with it.
    const alternatives = yield* searchIndex.searchContents({
      query: "needle|needleé",
      limit: 10,
      caseSensitive: true,
      wholeWord: true,
      useRegex: true,
    });
    expect(alternatives.matches.map((match) => [match.lineNumber, match.matchRanges])).toEqual([
      [1, []],
      [3, []],
      [4, [{ start: 506, end: 512 }]],
      [6, [{ start: 0, end: 7 }]],
    ]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("finds plain whole-word phrase hits past the line preview", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-long-phrase-" });
    yield* fileSystem.writeFileString(
      path.join(cwd, "long.ts"),
      `${" ".repeat(600)}user.id\n${" ".repeat(600)}user.idle\n${" ".repeat(600)}User.Id here\n`,
    );

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (options: { wholeWord: boolean; caseSensitive: boolean }) =>
      searchIndex
        .searchContents({ query: "user.id", limit: 10, useRegex: false, ...options })
        .pipe(Effect.map((result) => result.matches.map((match) => match.lineNumber)));

    expect(yield* search({ wholeWord: false, caseSensitive: true })).toEqual([1, 2]);
    expect(yield* search({ wholeWord: true, caseSensitive: true })).toEqual([1]);
    expect(yield* search({ wholeWord: true, caseSensitive: false })).toEqual([1, 3]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("finds non-ASCII capitals as typed with match case off", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-capitals-" });
    yield* fileSystem.writeFileString(
      path.join(cwd, "notes.md"),
      "Über alles\nÜBER?\nCafé au lait\nη οδος εδω\nÉCOLE/X\nécole/x\nStraße\nSTRAẞE\néfoo\né\u00a0*foo\n",
    );
    yield* fileSystem.writeFileString(
      path.join(cwd, "words.md"),
      `${"Überall\n".repeat(150)}Über\n`,
    );

    yield* fileSystem.makeDirectory(path.join(cwd, "src"));
    yield* fileSystem.writeFileString(
      path.join(cwd, "src", "notes.rs"),
      "café\nCAFÉ\nCafé au\nCafé  au\nfoo ÉCOLE/X\n",
    );
    yield* fileSystem.writeFileString(path.join(cwd, "élan.txt"), "!élan\nhello\n");
    yield* fileSystem.writeFileString(path.join(cwd, "other.txt"), "!élan\nhello\nfunción {a,b}\n");
    const loneWords = ["!lone", "src/*", "*.md", "!x\\new"];
    const loneFiles = ["lone.md", "other.md", "src/lone.rs"];
    for (const file of loneFiles) {
      yield* fileSystem.writeFileString(path.join(cwd, file), loneWords.join("\n"));
    }
    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (query: string, wholeWord = false, caseSensitive = false) =>
      searchIndex
        .searchContents({ query, limit: 200, caseSensitive, wholeWord, useRegex: false })
        .pipe(
          Effect.map((result) =>
            result.matches
              .filter((match) => wholeWord || match.path === "notes.md")
              .toSorted((a, b) => a.path.localeCompare(b.path) || a.lineNumber - b.lineNumber)
              .map(({ path, lineNumber, matchRanges }) => [path, lineNumber, matchRanges]),
          ),
        );

    const ueber = [
      ["notes.md", 1, [{ start: 0, end: 4 }]],
      ["notes.md", 2, [{ start: 0, end: 4 }]],
    ];
    expect(yield* search("Über")).toEqual(ueber);
    expect(yield* search("ÜBER")).toEqual(ueber);
    expect(yield* search("über")).toEqual(ueber);
    expect(yield* search("ÜBER?")).toEqual([["notes.md", 2, [{ start: 0, end: 5 }]]]);
    expect(yield* search("café")).toEqual([["notes.md", 3, [{ start: 0, end: 4 }]]]);
    expect(yield* search("uber")).toEqual([]);
    expect(yield* search("über", false, true)).toEqual([]);
    // A lowered capital still finds the lowercase letter, final sigma included, as before.
    expect(yield* search("CAFÉ")).toEqual([["notes.md", 3, [{ start: 0, end: 4 }]]]);
    expect(yield* search("ΟΔΟΣ")).toEqual([["notes.md", 4, [{ start: 2, end: 6 }]]]);
    // ß uppercases to SS in JavaScript, so ß and ẞ are paired by hand.
    const strasse = [
      ["notes.md", 7, [{ start: 0, end: 6 }]],
      ["notes.md", 8, [{ start: 0, end: 6 }]],
    ];
    expect(yield* search("straße")).toEqual(strasse);
    expect(yield* search("STRAẞE")).toEqual(strasse);
    // A whole word is still found past 100 lines that hold it inside longer words.
    expect(yield* search("Über", true)).toEqual([
      ...ueber,
      ["words.md", 151, [{ start: 0, end: 4 }]],
    ]);
    expect(yield* search("über", true)).toEqual([
      ...ueber,
      ["words.md", 151, [{ start: 0, end: 4 }]],
    ]);
    // A slash inside one word is text, not a path filter.
    const school = [
      ["notes.md", 5, [{ start: 0, end: 7 }]],
      ["notes.md", 6, [{ start: 0, end: 7 }]],
    ];
    expect(yield* search("ÉCOLE/X")).toEqual(school);
    expect(yield* search("école/x")).toEqual(school);
    for (const query of [
      "src/ café",
      "src/ CAFÉ",
      "café src/",
      "CAFÉ src/",
      "*.rs café",
      "*.rs CAFÉ",
      "!notes.md café",
      "!notes.md CAFÉ",
      "src/*.RS CAFÉ",
    ]) {
      const result = yield* searchIndex.searchContents({
        query,
        limit: 10,
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
      });
      expect({
        query,
        matches: result.matches.map(({ path, lineNumber }) => [path, lineNumber]),
      }).toEqual({
        query,
        matches: [
          ["src/notes.rs", 1],
          ["src/notes.rs", 2],
          ["src/notes.rs", 3],
          ["src/notes.rs", 4],
        ],
      });
    }
    for (const [query, expected] of [
      ["foo ÉCOLE/X", [["src/notes.rs", 5]]],
      ["foo école/x", [["src/notes.rs", 5]]],
      ["café  au", [["src/notes.rs", 4]]],
      ["é\n*foo", []],
      ["É\u00a0*FOO", [["notes.md", 10]]],
      [
        "!élan",
        [
          ["other.txt", 1],
          ["élan.txt", 1],
        ],
      ],
      ["élan !ÉLAN.TXT", [["other.txt", 1]]],
      ["FUNCIÓN {A,B}", [["other.txt", 3]]],
    ] as const) {
      const result = yield* searchIndex.searchContents({
        query,
        limit: 10,
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
      });
      expect(result.matches.map(({ path, lineNumber }) => [path, lineNumber]).toSorted()).toEqual(
        expected,
      );
    }
    for (const query of loneWords) {
      for (const caseSensitive of [false, true]) {
        const result = yield* searchIndex.searchContents({
          query,
          limit: 10,
          caseSensitive,
          wholeWord: false,
          useRegex: false,
        });
        const files = result.matches.map((match) => match.path).toSorted();
        expect({ query, caseSensitive, files }).toEqual({ query, caseSensitive, files: loneFiles });
      }
    }
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live(
  "whole-word regex search finds a word past 100 lines that hold it inside longer words",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-regex-cap-" });
      yield* fileSystem.writeFileString(
        path.join(cwd, "words.ts"),
        `${"getUserName\n".repeat(110)}getUser\n`,
      );

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const result = yield* searchIndex.searchContents({
        query: "get[U]ser",
        limit: 10,
        caseSensitive: true,
        wholeWord: true,
        useRegex: true,
      });
      expect(result.matches.map((match) => [match.lineNumber, match.matchRanges])).toEqual([
        [111, [{ start: 0, end: 7 }]],
      ]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("maps fff content match ranges on non-UTF-8 lines", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-non-utf8-" });
    yield* fileSystem.writeFile(
      path.join(cwd, "latin1.ts"),
      Buffer.concat([
        Buffer.from("caf"),
        Buffer.of(0xe9),
        Buffer.from(" needle\r\ncaf"),
        Buffer.of(0xe9, 0xe9),
        Buffer.from(" needle needle\r\n"),
      ]),
    );

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (options: { wholeWord: boolean; useRegex: boolean }) =>
      searchIndex
        .searchContents({ query: "needle", limit: 10, caseSensitive: true, ...options })
        .pipe(
          Effect.map((result) =>
            result.matches.map((match) => [match.lineNumber, match.matchRanges]),
          ),
        );
    const expected = [
      [1, [{ start: 5, end: 11 }]],
      [
        2,
        [
          { start: 6, end: 12 },
          { start: 13, end: 19 },
        ],
      ],
    ];
    expect(yield* search({ wholeWord: false, useRegex: false })).toEqual(expected);
    expect(yield* search({ wholeWord: true, useRegex: true })).toEqual(expected);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live(
  "content search reports a file past the per-file match cap as truncated in both backends",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcsProcess = yield* VcsProcess;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-content-file-cap-" });
      yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
      yield* fileSystem.writeFileString(path.join(cwd, ".ignore"), "out/\n");
      yield* fileSystem.makeDirectory(path.join(cwd, "out"));
      yield* fileSystem.writeFileString(path.join(cwd, "dense.ts"), "overcap\n".repeat(150));
      yield* fileSystem.writeFileString(path.join(cwd, "exact.ts"), "exactcap\n".repeat(100));
      yield* fileSystem.writeFileString(
        path.join(cwd, "whole.ts"),
        `${"wordcap\n".repeat(100)}${"wordcapExtra\n".repeat(20)}`,
      );
      yield* fileSystem.writeFileString(
        path.join(cwd, "fields.ts"),
        `${"user.identity, user.name字段\n".repeat(110)}userXid, user.id, user.name\n`,
      );
      yield* fileSystem.writeFileString(path.join(cwd, "dashes.ts"), "xa-a-a\n");
      yield* fileSystem.writeFileString(path.join(cwd, "out/dense.ts"), "igncap\n".repeat(150));
      yield* fileSystem.writeFileString(path.join(cwd, "other.ts"), "overcap\nexactcap\nigncap\n");

      const create = vi.spyOn(FileFinder, "create");
      const scanProgress = vi.spyOn(FileFinder.prototype, "getScanProgressAsync").mockResolvedValue(
        ok({
          scannedFilesCount: 0,
          isScanning: true,
          isWatcherReady: false,
          isWarmupComplete: false,
        }),
      );
      const gitGrep = vi.spyOn(vcsProcess, "run");
      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const search = (query: string, { wholeWord = false, useRegex = false } = {}) =>
        searchIndex.searchContents({
          query,
          limit: 500,
          caseSensitive: true,
          wholeWord,
          useRegex,
        });
      const runChecks = Effect.fn(function* () {
        const over = yield* search("overcap");
        expect(over.matches.filter((match) => match.path === "dense.ts")).toHaveLength(100);
        expect(over.matches).toHaveLength(101);
        expect(over.truncated).toBe(true);

        const exact = yield* search("exactcap");
        expect(exact.matches).toHaveLength(101);
        expect(exact.truncated).toBe(false);

        const whole = yield* search("wordcap", { wholeWord: true, useRegex: true });
        expect(whole.matches).toHaveLength(100);
        expect(whole.truncated).toBe(false);

        expect(yield* search("user.id", { wholeWord: true })).toMatchObject({
          matches: [{ lineNumber: 111, matchRanges: [{ start: 9, end: 16 }] }],
          truncated: false,
        });

        expect(yield* search("a-a", { wholeWord: true })).toMatchObject({
          matches: [{ path: "dashes.ts", matchRanges: [{ start: 3, end: 6 }] }],
        });

        const ignored = yield* search("igncap");
        expect(ignored.matches.map((match) => match.path)).toEqual(["other.ts"]);
        expect(ignored.truncated).toBe(false);
      });

      yield* runChecks();
      expect(
        gitGrep.mock.calls.some(([input]) => input.operation === "WorkspaceSearchIndex.gitGrep"),
      ).toBe(true);
      scanProgress.mockRestore();
      const finder = create.mock.results[0]?.value;
      if (!finder?.ok) return yield* Effect.die("Could not get the native content index");
      expect(yield* Effect.promise(() => finder.value.waitForIndexReady(15_000))).toEqual({
        ok: true,
        value: true,
      });
      gitGrep.mockClear();
      yield* runChecks();
      expect(gitGrep).not.toHaveBeenCalled();
      expect(yield* search("user.name", { wholeWord: true })).toMatchObject({
        matches: [{ lineNumber: 111, matchRanges: [{ start: 18, end: 27 }] }],
        truncated: false,
      });
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("fills missing shared ancestors even when a listed parent follows its children", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-shared-ancestors-" });
    const items = ["a/b/c/two", "a/b/c/one", "a/b/c/", "a/b/c/two", "a/b/d/one"].map(
      (relativePath) => ({
        type: relativePath.endsWith("/") ? "directory" : "file",
        item: { relativePath },
      }),
    );
    const finder = {
      destroy: () => undefined,
      waitForIndexReady: async () => ({ ok: true, value: true }),
      getScanProgressAsync: async () => ({ ok: true, value: { isScanning: false } }),
      watchAsync: async () => ({ ok: true, value: () => undefined }),
      directorySearchAsync: async () => ({ ok: true, value: { items: [] } }),
      mixedSearchAsync: async () => ({ ok: true, value: { items, totalMatched: items.length } }),
    } as unknown as FileFinder;
    const index = yield* WorkspaceSearchIndex.make(cwd).pipe(
      Effect.provideService(WorkspaceSearchIndex.FileFinderCreate, () => ({
        ok: true,
        value: finder,
      })),
    );
    expect(yield* index.list()).toEqual({
      entries: [
        { path: "a", kind: "directory" },
        { path: "a/b", kind: "directory" },
        { path: "a/b/c", kind: "directory" },
        { path: "a/b/c/one", kind: "file" },
        { path: "a/b/c/two", kind: "file" },
        { path: "a/b/d", kind: "directory" },
        { path: "a/b/d/one", kind: "file" },
      ],
      truncated: false,
    });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("restricts warmup regex ranges to matched literal paths and skips empty results", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcs = yield* VcsProcess;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-regex-ranges-" });
    yield* vcs.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
    yield* fs.writeFileString(path.join(cwd, "[a].txt"), "needle needle\nneedle\n");
    yield* fs.writeFileString(path.join(cwd, "a.txt"), "no hit\n");
    const finder = {
      destroy: () => undefined,
      getScanProgressAsync: async () => ({ ok: true, value: { isScanning: true } }),
      watchAsync: async () => ({ ok: true, value: () => undefined }),
    } as unknown as FileFinder;
    const calls: Array<ReadonlyArray<string>> = [];
    const index = yield* WorkspaceSearchIndex.make(cwd, "content").pipe(
      Effect.provideService(WorkspaceSearchIndex.FileFinderCreate, () => ({
        ok: true,
        value: finder,
      })),
      Effect.provideService(
        VcsProcess,
        VcsProcess.of({
          run: (input) => {
            if (input.args.includes("-o")) calls.push(input.args);
            return vcs.run(input);
          },
        }),
      ),
    );
    const search = (query: string) =>
      index.searchContents({
        query,
        caseSensitive: true,
        useRegex: true,
        wholeWord: false,
        limit: 10,
      });
    expect(yield* search("abse+nt")).toEqual({ matches: [], truncated: false });
    expect(calls).toHaveLength(0);
    const hits = yield* search("ne+dle");
    expect(hits.matches.map((hit) => hit.matchRanges.length)).toEqual([2, 1]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(-2)).toEqual(["--", ":(literal)[a].txt"]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

type WatchAttempt = PromiseWithResolvers<
  { ok: true; value: () => void } | { ok: false; error: string }
>;

const makeIndexWithPendingWatches = Effect.fn(function* (scope: Scope.Scope) {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-watch-" });
  // Only an attempt the test asked for stays pending; any extra one fails at once, so a
  // duplicate registration shows up in the call count instead of hanging the test.
  let awaited: PromiseWithResolvers<WatchAttempt> | undefined;
  const watchAsync = vi.fn(() => {
    if (!awaited) return Promise.resolve({ ok: false as const, error: "unexpected" });
    const attempt: WatchAttempt = Promise.withResolvers();
    awaited.resolve(attempt);
    awaited = undefined;
    return attempt.promise;
  });
  const finder = {
    destroy: () => undefined,
    waitForIndexReady: async () => ({ ok: true, value: true }),
    getScanProgressAsync: async () => ({
      ok: true,
      value: { isScanning: false, isWarmupComplete: true },
    }),
    watchAsync,
    grepAsync: async () => ({
      ok: true,
      value: {
        items: [],
        totalMatched: 0,
        totalFilesSearched: 0,
        totalFiles: 0,
        filteredFileCount: 0,
        nextCursor: null,
      } satisfies GrepResult,
    }),
  } as unknown as FileFinder;
  const index = yield* WorkspaceSearchIndex.make(cwd, "content").pipe(
    Scope.provide(scope),
    Effect.provideService(WorkspaceSearchIndex.FileFinderCreate, () => ({
      ok: true,
      value: finder,
    })),
  );
  const search = () =>
    index.searchContents({
      query: "x",
      caseSensitive: false,
      useRegex: false,
      wholeWord: false,
      limit: 10,
    });
  const nextAttempt = () => {
    const next = Promise.withResolvers<WatchAttempt>();
    awaited = next;
    return Effect.promise(() => next.promise);
  };
  return { watchAsync, search, nextAttempt };
});

it.live("keeps one watcher subscription across concurrent and interrupted reads", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const { watchAsync, search, nextAttempt } = yield* makeIndexWithPendingWatches(scope);

    const failing = nextAttempt();
    const concurrent = yield* Effect.forkChild(
      Effect.all([search(), search()], { concurrency: "unbounded" }),
    );
    (yield* failing).resolve({ ok: false, error: "watcher not ready" });
    yield* Fiber.join(concurrent);
    expect(watchAsync).toHaveBeenCalledTimes(1);

    const unwatch = vi.fn();
    const succeeding = nextAttempt();
    const interrupted = yield* Effect.forkChild(search());
    const attempt = yield* succeeding;
    yield* Fiber.interrupt(interrupted);
    attempt.resolve({ ok: true, value: unwatch });
    yield* search();
    expect(watchAsync).toHaveBeenCalledTimes(2);
    expect(unwatch).not.toHaveBeenCalled();

    yield* Scope.close(scope, Exit.void);
    expect(unwatch).toHaveBeenCalledTimes(1);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("releases a watcher subscription that arrives after the index closes", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const { search, nextAttempt } = yield* makeIndexWithPendingWatches(scope);
    const started = nextAttempt();
    const pending = yield* Effect.forkChild(search());
    const attempt = yield* started;
    yield* Scope.close(scope, Exit.void);
    yield* Fiber.interrupt(pending);

    const unwatch = vi.fn();
    attempt.resolve({ ok: true, value: unwatch });
    yield* Effect.promise(() => attempt.promise.then(() => undefined));
    expect(unwatch).toHaveBeenCalledTimes(1);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("finds accented text while the search index loads", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-content-accents-" });
    yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
    yield* fileSystem.makeDirectory(path.join(cwd, "src"));
    yield* fileSystem.writeFileString(path.join(cwd, "src/accents.ts"), "CAFÉ\ncaféine\ncafé\n");
    const finder = {
      destroy: vi.fn(),
      waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
      getScanProgressAsync: async () => ({
        ok: true as const,
        value: { isScanning: true, isWarmupComplete: false },
      }),
      watchAsync: async () => ({ ok: true as const, value: () => undefined }),
      grepAsync: async () => ({
        ok: true as const,
        value: {
          items: [],
          totalMatched: 0,
          totalFilesSearched: 0,
          totalFiles: 0,
          filteredFileCount: 0,
          nextCursor: null,
        } satisfies GrepResult,
      }),
    } as unknown as FileFinder;
    vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });
    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (input: Partial<Parameters<typeof searchIndex.searchContents>[0]>) =>
      searchIndex.searchContents({
        query: "café",
        limit: 10,
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
        ...input,
      });
    vi.stubEnv("LC_ALL", "C");
    const accented = yield* search({ wholeWord: true }).pipe(
      Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
    );
    expect(accented.matches).toEqual([
      {
        path: "src/accents.ts",
        lineNumber: 1,
        lineContent: "CAFÉ",
        matchRanges: [{ start: 0, end: 4 }],
      },
      {
        path: "src/accents.ts",
        lineNumber: 3,
        lineContent: "café",
        matchRanges: [{ start: 0, end: 4 }],
      },
    ]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("rereads the folders that changed since the last symlink scan", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* TestClock.setTime(4_102_444_800_000);
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-incremental-symlinks-" });
    const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3-incremental-outside-" });
    const directories = ["late", "linked", "tree", "tree/sub"];
    for (const directory of directories.filter((directory) => directory !== "late")) {
      yield* fs.makeDirectory(path.join(cwd, directory));
    }
    // A past mtime makes adding the link change the stamp even on a coarse filesystem clock.
    yield* fs.utimes(path.join(cwd, "linked"), 0, 0);
    yield* fs.writeFileString(path.join(cwd, "target"), "target\n");
    yield* fs.writeFileString(path.join(cwd, "kept"), "kept\n");

    let emit: ((events: ReadonlyArray<WatchEvent>) => void) | undefined;
    const finder = {
      destroy: () => undefined,
      waitForIndexReady: async () => ({ ok: true, value: true }),
      getScanProgressAsync: async () => ({ ok: true, value: { isScanning: false } }),
      watchAsync: async (onBatch: (events: ReadonlyArray<WatchEvent>) => void) => {
        emit = onBatch;
        return { ok: true, value: () => undefined };
      },
      directorySearchAsync: async () => ({
        ok: true,
        value: { items: directories.map((relativePath) => ({ relativePath })) },
      }),
      mixedSearchAsync: async () => ({ ok: true, value: { items: [], totalMatched: 0 } }),
    } as unknown as FileFinder;
    const index = yield* WorkspaceSearchIndex.make(cwd).pipe(
      Effect.provideService(WorkspaceSearchIndex.FileFinderCreate, () => ({
        ok: true,
        value: finder,
      })),
    );
    const listLinks = Effect.gen(function* () {
      emit?.([{ kind: "created", path: path.join(outside, "unrelated") }]);
      const { entries } = yield* index.list();
      return entries.filter((entry) => entry.kind === "file").map((entry) => entry.path);
    });

    // The index reads folders through node:fs/promises, whose ESM exports follow this object.
    const fsPromises: { readdir: (target: string, ...rest: Array<never>) => Promise<unknown> } =
      NodeModule.createRequire(import.meta.url)("node:fs/promises");
    const readdir = fsPromises.readdir;
    const readFolders: string[] = [];
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        fsPromises.readdir = (target, ...rest) => {
          const relative = path.relative(cwd, target);
          if (!relative.startsWith("..")) readFolders.push(relative.split(path.sep).join("/"));
          return readdir(target, ...rest);
        };
        NodeModule.syncBuiltinESMExports();
      }),
      () =>
        Effect.sync(() => {
          fsPromises.readdir = readdir;
          NodeModule.syncBuiltinESMExports();
        }),
    );

    expect(yield* listLinks).toEqual([]);
    expect(readFolders.toSorted()).toEqual(["", "late", "linked", "tree", "tree/sub"]);

    // The first scan's reads are reused: only the changed folder and the unreadable one are read.
    readFolders.length = 0;
    yield* fs.symlink(path.join(cwd, "target"), path.join(cwd, "linked/link"));
    expect(yield* listLinks).toEqual(["linked/link"]);
    expect(readFolders.toSorted(), "folders reread after one change").toEqual(["late", "linked"]);

    yield* fs.remove(path.join(cwd, "target"));
    yield* fs.makeDirectory(path.join(cwd, "late"));
    yield* fs.symlink(path.join(cwd, "kept"), path.join(cwd, "late/link"));
    expect(yield* listLinks).toEqual(["late/link"]);

    const staged = path.join(outside, "tree");
    yield* fs.makeDirectory(path.join(staged, "sub"), { recursive: true });
    yield* fs.symlink(path.join(cwd, "kept"), path.join(staged, "sub/link"));
    yield* fs.rename(path.join(cwd, "tree"), path.join(outside, "old-tree"));
    yield* fs.rename(staged, path.join(cwd, "tree"));
    expect(yield* listLinks).toEqual(["late/link", "tree/sub/link"]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
