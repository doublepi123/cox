// @effect-diagnostics nodeBuiltinImport:off
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { describe, expect, it } from "@effect/vitest";
import { MemoryAnalysisError } from "./memoryAnalysisError.ts";
import { createMemoryWorkspace, workspaceTools } from "./memoryWorkspace.ts";

type FixtureEntry = string | Uint8Array;

async function fixture(
  files: Readonly<Record<string, FixtureEntry>>,
  run: (root: string, outside: string) => Promise<void>,
) {
  const base = await Fs.realpath(await Fs.mkdtemp(Path.join(Os.tmpdir(), "cox-memory-workspace-")));
  const root = Path.join(base, "repo");
  const outside = Path.join(base, "outside");
  await Fs.mkdir(root, { recursive: true });
  await Fs.mkdir(outside, { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const target = Path.join(root, relative);
    await Fs.mkdir(Path.dirname(target), { recursive: true });
    await Fs.writeFile(target, content);
  }
  try {
    await run(root, outside);
  } finally {
    await Fs.rm(base, { recursive: true, force: true });
  }
}

async function denied(promise: Promise<unknown>): Promise<MemoryAnalysisError> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  if (!(error instanceof MemoryAnalysisError)) throw new Error("Expected a tool denial.");
  expect(error.code).toBe("tool_denied");
  expect(error.message).toBe("Memory analysis failed.");
  return error;
}

const allowAll = () => true;

describe("memory workspace tools", () => {
  it("advertises only bounded read, glob and grep tools", () => {
    expect(workspaceTools.map((tool) => tool.name)).toEqual(["read", "glob", "grep"]);
    expect(workspaceTools[0]!.parameters).toMatchObject({
      required: ["path"],
      additionalProperties: false,
    });
    expect(workspaceTools[1]!.parameters).toMatchObject({
      required: ["pattern"],
      additionalProperties: false,
    });
    expect(workspaceTools[2]!.parameters).toMatchObject({
      required: ["query"],
      additionalProperties: false,
    });
  });

  it("reads bounded line slices and reports scoped misses", async () => {
    await fixture(
      { "src/example.ts": "one\ntwo\nthree\nfour\n", "empty.txt": "" },
      async (root) => {
        const workspace = createMemoryWorkspace(root, allowAll);
        const slice = await workspace("read", {
          path: "src/example.ts",
          startLine: 2,
          lineCount: 2,
        });
        expect(slice).toBe("2: two\n3: three");
        expect(slice).not.toContain("one");
        expect(slice).not.toContain("four");
        expect(slice).not.toContain(root);

        const full = await workspace("read", { path: "./src/example.ts" });
        expect(full).toContain("1: one");
        expect(full).toContain("4: four");
        expect(await workspace("read", { path: "empty.txt" })).toBe("File is empty.");
        expect(await workspace("read", { path: "missing.txt" })).toContain("not found");
        expect(await workspace("read", { path: "src/example.ts", startLine: 99 })).toContain(
          "No lines",
        );

        for (const args of [
          {},
          { path: 3 },
          { path: "src/example.ts", extra: true },
          { path: "src/example.ts", startLine: 0 },
          { path: "src/example.ts", lineCount: 0 },
          { path: "src/example.ts", lineCount: 100_000 },
          { path: "src/example.ts", startLine: 1.5 },
          { path: "src" },
        ]) {
          await denied(workspace("read", args));
        }
      },
    );
  });

  it("denies absolute paths, traversal, hidden paths, credentials and app state", async () => {
    await fixture(
      {
        ".git/config": "[core]\n",
        ".cox/notes-todos.json": "[]\n",
        ".env": "TOKEN=value\n",
        "secrets.txt": "top secret\n",
        "credentials.json": "{}\n",
        id_rsa: "private\n",
        "server.key": "key\n",
        "node_modules/pkg/index.ts": "export const packageValue = 1;\n",
        "Library/state.json": "{}\n",
        "src/main.ts": "export const main = 1;\n",
      },
      async (root) => {
        const workspace = createMemoryWorkspace(root, allowAll);
        expect(await workspace("read", { path: "src/main.ts" })).toContain("export const main");

        for (const path of [
          "/etc/passwd",
          "C:/Windows/win.ini",
          "\\\\server\\share\\file.txt",
          "../outside/file.txt",
          "src/../../outside/file.txt",
          "src/../src/main.ts",
          ".git/config",
          ".cox/notes-todos.json",
          ".env",
          "secrets.txt",
          "credentials.json",
          "id_rsa",
          "server.key",
          "node_modules/pkg/index.ts",
          "Library/state.json",
        ]) {
          await denied(workspace("read", { path }));
        }
        for (const pattern of [
          "../outside/*",
          "/etc/*",
          ".git/**",
          "secrets.*",
          "node_modules/**",
        ]) {
          await denied(workspace("glob", { pattern }));
        }
      },
    );
  });

  it("skips binary, oversized, hardlinked and symlinked files without leaking content", async () => {
    await fixture(
      {
        "src/ok.ts": "export const ok = 'needle';\n",
        "src/hard-source.ts": "const needle = 'hard';\n",
        "src/binary.bin": new Uint8Array([0x00, 0x01, 0x02, 0x03]),
        "src/oversized.txt": "needle\n".repeat(40_000),
      },
      async (root, outside) => {
        await Fs.writeFile(Path.join(outside, "outside.txt"), "needle outside\n", "utf8");
        const hardSource = Path.join(root, "src/hard-source.ts");
        const hardCopy = Path.join(root, "src/hard-copy.ts");
        await Fs.link(hardSource, hardCopy);
        const workspace = createMemoryWorkspace(root, allowAll);
        await denied(workspace("read", { path: "src/binary.bin" }));
        await denied(workspace("read", { path: "src/oversized.txt" }));
        await denied(workspace("read", { path: "src/hard-source.ts" }));
        await denied(workspace("read", { path: "src/hard-copy.ts" }));

        const glob = await workspace("glob", { pattern: "**/*" });
        expect(glob).toContain("src/ok.ts");
        expect(glob).not.toContain("hard");
        expect(glob).not.toContain("binary");
        expect(glob).not.toContain("oversized");
        expect(glob).not.toContain(outside);

        const grep = await workspace("grep", { query: "needle" });
        expect(grep).toContain("src/ok.ts:1:");
        expect(grep).not.toContain("hard");
        expect(grep).not.toContain("outside");
        expect(grep).not.toContain("oversized");

        if (symlinksSupported) {
          await Fs.symlink(Path.join(outside, "outside.txt"), Path.join(root, "src/link.txt"));
          await Fs.symlink(outside, Path.join(root, "linked"));
          const linkedWorkspace = createMemoryWorkspace(root, allowAll);
          await denied(linkedWorkspace("read", { path: "src/link.txt" }));
          await denied(linkedWorkspace("read", { path: "linked/outside.txt" }));
          expect(await linkedWorkspace("glob", { pattern: "**/*" })).not.toContain("link");
          expect(await linkedWorkspace("grep", { query: "needle" })).not.toContain("outside");
          const rootLink = `${root}-link`;
          await Fs.symlink(root, rootLink);
          try {
            await denied(createMemoryWorkspace(rootLink, allowAll)("read", { path: "src/ok.ts" }));
          } finally {
            await Fs.rm(rootLink, { force: true });
          }
          const ancestorLink = Path.join(Path.dirname(root), "ancestor-link");
          await Fs.symlink(Path.dirname(root), ancestorLink);
          try {
            await denied(
              createMemoryWorkspace(Path.join(ancestorLink, Path.basename(root)), allowAll)(
                "read",
                { path: "src/ok.ts" },
              ),
            );
          } finally {
            await Fs.rm(ancestorLink, { force: true });
          }
        }
      },
    );
  });

  it("allows supported files and rejects unsupported, sensitive and app state paths case-insensitively", async () => {
    await fixture(
      {
        "src/config.yaml": "name: example\n",
        "docs/notes.md": "# Notes\n",
        Makefile: "all:\n\techo ok\n",
        "Dockerfile.prod": "FROM scratch\n",
        README: "demo\n",
        "package.json": "{}\n",
        "database.sqlite": "needle\n",
        "server.log": "needle\n",
        "data.csv": "a,b\n",
        "api_keys.txt": "key\n",
        "SECRETS.TXT": "needle\n",
        "CREDENTIALS.JSON": "{}\n",
        "auth.json": "{}\n",
        "session.json": "{}\n",
        "cookies.txt": "cookie\n",
        "service-account.json": "{}\n",
        "appdata/state.json": "needle\n",
        "Application Support/state.json": "needle\n",
        "secrets/notes.md": "needle\n",
      },
      async (root) => {
        const workspace = createMemoryWorkspace(root, allowAll);
        expect(await workspace("read", { path: "src/config.yaml" })).toBe("1: name: example");
        expect(await workspace("read", { path: "Makefile" })).toContain("echo ok");
        expect(await workspace("read", { path: "Dockerfile.prod" })).toContain("FROM scratch");
        expect(await workspace("read", { path: "README" })).toBe("1: demo");
        expect(await workspace("read", { path: "package.json" })).toBe("1: {}");

        for (const path of [
          "database.sqlite",
          "server.log",
          "data.csv",
          "api_keys.txt",
          "SECRETS.TXT",
          "CREDENTIALS.JSON",
          "auth.json",
          "session.json",
          "cookies.txt",
          "service-account.json",
          "appdata/state.json",
          "Application Support/state.json",
          "library/state.json",
          "secrets/notes.md",
        ]) {
          await denied(workspace("read", { path }));
        }

        expect(await workspace("glob", { pattern: "**/*" })).toBe(
          [
            "Dockerfile.prod",
            "Makefile",
            "README",
            "docs/notes.md",
            "package.json",
            "src/config.yaml",
          ].join("\n"),
        );
        expect(await workspace("glob", { pattern: "**/*.log" })).toBe("No matching files.");
        expect(await workspace("grep", { query: "needle" })).toBe("No matches.");

        for (const pattern of [
          "Library/**",
          "library/**",
          "APPDATA/**",
          "Application Support/**",
          "secrets/**",
          "secrets*",
          "api_keys*",
          "*.env",
          "*.key",
        ]) {
          await denied(workspace("glob", { pattern }));
        }
      },
    );
  });

  it("returns literal grep matches and applies glob filters", async () => {
    await fixture(
      {
        "src/a.ts": "const alpha = 1;\nconst ab = 2;\nconst literal = 'a.*b';\n",
        "docs/guide.md": "alpha in docs\n",
      },
      async (root) => {
        const workspace = createMemoryWorkspace(root, allowAll);
        const all = await workspace("grep", { query: "alpha" });
        expect(all).toContain("src/a.ts:1:");
        expect(all).toContain("docs/guide.md:1:");
        expect(all).not.toContain("const ab");

        const scoped = await workspace("grep", { query: "alpha", glob: "src/**" });
        expect(scoped).toContain("src/a.ts:1:");
        expect(scoped).not.toContain("docs/guide.md");

        const literal = await workspace("grep", { query: "a.*b" });
        expect(literal).toContain("src/a.ts:3:");
        expect(literal).not.toContain("const ab = 2");
        expect(await workspace("grep", { query: "(" })).toBe("No matches.");
        expect(await workspace("glob", { pattern: "src/[a-z].ts" })).toBe("No matching files.");

        for (const args of [
          {},
          { query: "" },
          { query: "a\nb" },
          { query: 1 },
          { query: "alpha", regex: true },
          { query: "alpha", glob: "../*" },
          { query: "alpha", glob: ".env" },
        ]) {
          await denied(workspace("grep", args));
        }
        expect(await workspace("glob", { pattern: "**/*.ts" })).toBe("src/a.ts");
        await denied(workspace("glob", { pattern: "" }));
        await denied(workspace("glob", { pattern: "src/*", extra: 1 }));
      },
    );
  });

  it("checks whole-file and whole-line safety before slicing or truncating", async () => {
    const secret = "sk-abcdefgh12345678";
    const longLine = `prefix ${"x".repeat(490)}${secret}\n`;
    await fixture({ "secret.txt": `clean\n${secret}\n`, "long.txt": longLine }, async (root) => {
      const workspace = createMemoryWorkspace(root, (value) => !value.includes(secret));
      await denied(workspace("read", { path: "secret.txt", startLine: 1, lineCount: 1 }));
      const error = await denied(workspace("grep", { query: "prefix" }));
      expect(JSON.stringify(error)).not.toContain("sk-");
    });
  });

  it("enforces the safe callback and never leaks rejected content", async () => {
    const secret = "sk-abcdefgh12345678";
    await fixture(
      {
        "notes.txt": `ordinary line\ncredential ${secret}\n`,
        "clean.txt": "safe content\n",
        [`${secret}.txt`]: "safe content\n",
      },
      async (root) => {
        const workspace = createMemoryWorkspace(
          root,
          (value) => !value.includes(secret) && !value.includes("credential "),
        );
        expect(await workspace("read", { path: "clean.txt" })).toBe("1: safe content");
        const readError = await denied(workspace("read", { path: "notes.txt" }));
        expect(JSON.stringify(readError)).not.toContain(secret);
        const grepError = await denied(workspace("grep", { query: "credential" }));
        expect(JSON.stringify(grepError)).not.toContain(secret);
        const glob = await workspace("glob", { pattern: "**/*" });
        expect(glob).not.toContain(secret);
        expect(glob).toContain("clean.txt");
        await denied(workspace("read", { path: `${secret}.txt` }));
      },
    );
  });

  it("skips unmatched subtrees and does not fail on unrelated large files", async () => {
    await fixture(
      {
        "src/main.ts": "export const main = 1;\n",
        "docs/a/b/c/d/e/f/g/h/i/j/k/l/deep.ts": "ignored\n",
        "huge.ts": "",
      },
      async (root) => {
        await Fs.truncate(Path.join(root, "huge.ts"), 8 * 1024 * 1024);
        const workspace = createMemoryWorkspace(root, allowAll);
        expect(await workspace("glob", { pattern: "src/**" })).toBe("src/main.ts");
        expect(await workspace("grep", { query: "main", glob: "src/**" })).toBe(
          "src/main.ts:1: export const main = 1;",
        );
      },
    );
  });

  it("reports truncation when caps are reached without results", async () => {
    await fixture({ "many/source.txt": "x".repeat(100_000) }, async (root) => {
      for (let index = 0; index < 50; index++) {
        await Fs.link(
          Path.join(root, "many/source.txt"),
          Path.join(root, `many/copy-${String(index).padStart(2, "0")}.txt`),
        );
      }
      const workspace = createMemoryWorkspace(root, allowAll);
      expect(await workspace("glob", { pattern: "many/*.txt" })).toBe(
        "No matching files.\n[results truncated]",
      );
      expect(await workspace("grep", { query: "needle", glob: "many/*.txt" })).toBe(
        "No matches.\n[results truncated]",
      );
    });
  });

  it("bounds glob and grep results", async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 230; index++) {
      files[`many/file-${String(index).padStart(3, "0")}.txt`] = "needle\n";
    }
    await fixture(files, async (root) => {
      const workspace = createMemoryWorkspace(root, allowAll);
      const glob = await workspace("glob", { pattern: "many/*.txt" });
      const globLines = glob.split("\n");
      expect(globLines).toHaveLength(201);
      expect(globLines.at(-1)).toBe("[results truncated]");
      const grep = await workspace("grep", { query: "needle", glob: "many/*.txt" });
      const grepLines = grep.split("\n");
      expect(grepLines).toHaveLength(101);
      expect(grepLines.at(-1)).toBe("[results truncated]");
    });
  });

  it("rejects unknown tools and malformed arguments", async () => {
    await fixture({ "a.txt": "a\n" }, async (root) => {
      const workspace = createMemoryWorkspace(root, allowAll);
      await denied(workspace("write", { path: "a.txt", content: "b" }));
      await denied(workspace("bash", { command: "cat a.txt" }));
      await denied(workspace("read", null));
      await denied(workspace("read", ["a.txt"]));
    });
    expect(() => createMemoryWorkspace("relative/repo", allowAll)).toThrow(MemoryAnalysisError);
    expect(() => createMemoryWorkspace("./repo", allowAll)).toThrow(MemoryAnalysisError);
  });
});
