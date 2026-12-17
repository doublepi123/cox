import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const TEST_FILE = /\.(test|spec|story)\.[cm]?[jt]sx?$/;

async function existingTestFiles(filter: ReadonlyArray<string>, cwd: string) {
  const repoRoot = NodePath.resolve(import.meta.dirname, "../..");
  const files: string[] = [];
  for (const arg of filter) {
    const file = NodePath.resolve(cwd, arg.replace(/:\d+$/, ""));
    if (!TEST_FILE.test(file)) return undefined;
    const relative = NodePath.relative(repoRoot, file).replaceAll("\\", "/");
    if (relative.startsWith("../") || NodePath.isAbsolute(relative)) return undefined;
    files.push(file);
  }
  for (let index = 0; index < files.length; index += 16) {
    const batch = files.slice(index, index + 16);
    const stats = await Promise.all(batch.map((file) => NodeFSP.stat(file).catch(() => undefined)));
    if (stats.some((info) => !info?.isFile())) return undefined;
  }
  return files.map((file) => NodePath.relative(repoRoot, file).replaceAll("\\", "/"));
}

/**
 * Repo-relative paths of the test files a `vitest run` command line names, or undefined
 * unless every filter is an existing test file. Configs use it to set up only the
 * projects that own those files; undefined keeps every project.
 */
export async function cliTestFiles(argv = process.argv, cwd = process.cwd()) {
  const vitest = argv.findIndex((arg) => /[\\/]vitest(\.mjs)?$/.test(arg));
  if (vitest === -1 || argv[vitest + 1] !== "run") return undefined;
  // Loaded only for test runs so dev servers and builds skip them.
  const { parseCLI } = await import("vite-plus/test/node");
  let parsed: ReturnType<typeof parseCLI>;
  try {
    parsed = parseCLI(["vitest", ...argv.slice(vitest + 1)]);
  } catch {
    return undefined;
  }
  const { filter, options } = parsed;
  if (options.root !== undefined || options.project !== undefined || filter.length === 0) {
    return undefined;
  }
  return existingTestFiles(filter, cwd);
}
