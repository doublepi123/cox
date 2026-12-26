import { afterEach, expect, it, vi } from "vite-plus/test";
import { removeWorktreeContents } from "./worktreeContentsWorker.ts";

const NodeFS = process.getBuiltinModule("node:fs");
const NodeOS = process.getBuiltinModule("node:os");
const NodePath = process.getBuiltinModule("node:path");
const cleanup: string[] = [];

afterEach(() => {
  while (cleanup.length > 0) {
    const path = cleanup.pop();
    if (path) NodeFS.rmSync(path, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

function tempDir(prefix: string) {
  const path = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  cleanup.push(path);
  return path;
}

function writeFile(root: string, relative: string, content: string) {
  const path = NodePath.join(root, relative);
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, content);
}

it("keeps a file written again while a failed removal had moved the older copy", () => {
  const worktreePath = NodePath.join(tempDir("cox-worktree-"), "busy");
  const logs = NodePath.join(worktreePath, "logs");
  const log = NodePath.join(logs, "dev.log");
  writeFile(worktreePath, "logs/dev.log", "older\n");
  writeFile(worktreePath, "logs/cache/entry", "older\n");
  writeFile(worktreePath, "logs/untouched.log", "older\n");
  writeFile(worktreePath, ".git", "gitdir: elsewhere\n");
  const outside = tempDir("cox-worktree-link-");
  writeFile(outside, "entry", "outside\n");
  const mark = `${worktreePath}.mark`;

  const rmdirSync = NodeFS.rmdirSync;
  vi.spyOn(NodeFS, "rmdirSync").mockImplementation((path, options) => {
    if (path === logs && !NodeFS.existsSync(log)) {
      NodeFS.writeFileSync(log, "newer\n");
      NodeFS.symlinkSync(outside, NodePath.join(logs, "cache"), "junction");
    }
    return rmdirSync(path, options);
  });

  expect(() => removeWorktreeContents(worktreePath, mark, process.pid)).toThrow(
    /older copies are in/,
  );

  const read = (...parts: string[]) => NodeFS.readFileSync(NodePath.join(...parts), "utf8");
  expect(NodeFS.readFileSync(log, "utf8")).toBe("newer\n");
  expect(read(outside, "entry")).toBe("outside\n");
  expect(read(logs, "untouched.log")).toBe("older\n");
  expect(read(worktreePath, ".git")).toBe("gitdir: elsewhere\n");
  const parent = NodePath.dirname(worktreePath);
  const aside = NodeFS.readdirSync(parent).find((name) => name.startsWith("busy.removing-"));
  expect(aside).toBeDefined();
  expect(read(parent, aside!, "logs", "dev.log")).toBe("older\n");
  expect(read(parent, aside!, "logs", "cache", "entry")).toBe("older\n");
});

it.skipIf(!NodeFS.existsSync("/proc/self/mountinfo"))(
  "keeps a worktree when the disk is full and a folder inside is a mount point",
  () => {
    const worktreePath = NodePath.join(tempDir("cox-worktree-"), "mounted");
    const mark = `${worktreePath}.mark`;
    writeFile(worktreePath, "README.md", "content\n");
    writeFile(worktreePath, "src/index.ts", "content\n");
    const realWorktree = NodeFS.realpathSync(worktreePath);
    vi.spyOn(NodeFS, "mkdtempSync").mockImplementation(() => {
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    });
    const read = vi
      .spyOn(NodeFS, "readFileSync")
      .mockReturnValueOnce(`1 0 8:1 / ${realWorktree}/src rw - ext4 /dev/sda1 rw\n`);

    expect(() => removeWorktreeContents(worktreePath, mark, process.pid)).toThrow(
      /is a mount point/,
    );

    read.mockRestore();
    expect(NodeFS.readFileSync(NodePath.join(worktreePath, "README.md"), "utf8")).toBe("content\n");
    expect(NodeFS.readFileSync(NodePath.join(worktreePath, "src", "index.ts"), "utf8")).toBe(
      "content\n",
    );
    expect(NodeFS.readdirSync(NodePath.dirname(worktreePath))).toEqual(["mounted"]);
  },
);
