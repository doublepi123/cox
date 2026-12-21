// @effect-diagnostics nodeBuiltinImport:off - exercise native filesystem links and file identities.
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { type KnowledgeEntry, ThreadId } from "@t3tools/contracts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  deleteKnowledgePlan,
  listKnowledgePlans,
  readKnowledgePlan,
  readKnowledgeRepository,
  writeKnowledgePlan,
  writeKnowledgeRepository,
} from "./knowledgeRepository.ts";

const id = "1d409ac5-3a0d-4180-9839-adf198de9d64";
const otherId = "29e86fc3-f7bd-4acc-b41c-905c0db2cb0c";
const conflict = "<<<<<<< HEAD\nlocal\n=======\nremote\n>>>>>>> main\n";
const threadId = Schema.decodeSync(ThreadId);
const note: KnowledgeEntry = {
  id,
  kind: "note",
  title: "Release checks",
  body: "## Notes\n\nCheck the 部署 logs.",
  category: "Releases",
  createdAt: "2026-01-02T03:04:05.000Z",
  updatedAt: "2026-01-02T03:04:06.000Z",
  author: "user",
  source: { threadId: threadId("thread-1"), messageId: "message-1" },
  planId: null,
  dependsOn: [],
  priority: "normal",
  done: false,
  threadId: null,
  personal: false,
  shared: false,
  comments: [],
};

let root: string;
let directory: string;
let repository: string;
let plans: string;
let plan: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "cox-knowledge-"));
  directory = path.join(root, ".cox");
  repository = path.join(directory, "notes-todos.json");
  plans = path.join(directory, "plans");
  plan = path.join(plans, `${id}.md`);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("project knowledge files", () => {
  it("leaves a project untouched on missing reads and deletes", async () => {
    expect(await readKnowledgeRepository(root)).toEqual([]);
    expect(await listKnowledgePlans(plans)).toEqual([]);
    expect(await readKnowledgePlan(plans, id)).toBeNull();
    await deleteKnowledgePlan(plans, id);
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("round trips ordered notes and todos and replaces only their file", async () => {
    const todo: KnowledgeEntry = {
      ...note,
      id: otherId,
      kind: "todo",
      priority: "high",
      done: true,
      threadId: threadId("thread-2"),
    };
    await writeKnowledgeRepository(root, [todo, note]);
    expect(await readKnowledgeRepository(root)).toEqual([todo, note]);
    const previous = await fs.open(repository, "r");
    try {
      await writeKnowledgeRepository(root, []);
      expect(await readKnowledgeRepository(root)).toEqual([]);
      expect(JSON.parse(await previous.readFile("utf8"))).toEqual([todo, note]);
      expect(await fs.readdir(directory)).toEqual(["notes-todos.json"]);
    } finally {
      await previous.close();
    }
  });

  it.each([
    ["truncated JSON", "[{"],
    ["merge conflict", conflict],
    ["invalid fields", JSON.stringify([{ ...note, id: "bogus" }])],
    ["duplicate ID", JSON.stringify([note, note])],
    ["private entry", JSON.stringify([{ ...note, kind: "memory", personal: true }])],
    ["unknown data", JSON.stringify([{ ...note, unsupported: true }])],
  ])("refuses to read or overwrite %s", async (_, text) => {
    await fs.mkdir(directory);
    await fs.writeFile(repository, text);
    await expect(readKnowledgeRepository(root)).rejects.toThrow();
    await expect(writeKnowledgeRepository(root, [note])).rejects.toThrow();
    expect(await fs.readFile(repository, "utf8")).toBe(text);
  });

  it("never publishes private or oversized data", async () => {
    await writeKnowledgeRepository(root, [note]);
    await expect(writeKnowledgeRepository(root, [{ ...note, kind: "decision" }])).rejects.toThrow();
    await expect(writeKnowledgeRepository(root, [{ ...note, personal: true }])).rejects.toThrow();
    await expect(
      writeKnowledgeRepository(root, [{ ...note, body: "x".repeat(128_001) }]),
    ).rejects.toThrow();
    expect(await readKnowledgeRepository(root)).toEqual([note]);
  });

  it("preserves external Markdown exactly and ignores non-plan names", async () => {
    const body = "\uFEFF标题\r\n=======\r\n\r\n- [ ] Write tests";
    await writeKnowledgePlan(plans, id, body);
    await writeKnowledgePlan(plans, otherId, "");
    await fs.writeFile(path.join(plans, "README.md"), "unrelated");
    await fs.writeFile(`${plan}.bak`, "backup");
    expect(await fs.readFile(plan, "utf8")).toBe(body);
    await fs.writeFile(plan, `${body}\r\n`);
    expect(await listKnowledgePlans(plans)).toEqual([
      { id, body: `${body}\r\n` },
      { id: otherId, body: "" },
    ]);
    await deleteKnowledgePlan(plans, id);
    expect(await readKnowledgePlan(plans, id)).toBeNull();
    expect(await readKnowledgePlan(plans, otherId)).toBe("");
    expect(await fs.readFile(path.join(plans, "README.md"), "utf8")).toBe("unrelated");
    expect(await fs.readFile(`${plan}.bak`, "utf8")).toBe("backup");
  });

  it("counts UTF-8 bytes across private and shared plan directories", async () => {
    const local = path.join(root, "private", "project", "plans");
    await writeKnowledgePlan(local, id, "文");
    await writeKnowledgePlan(plans, otherId, "文");
    const remaining = { bytes: 5, entries: 2 };
    await listKnowledgePlans(local, remaining);
    await expect(listKnowledgePlans(plans, remaining)).rejects.toThrow(/too large/);
  });

  it("creates private plan folders and rejects overlong edits without changing the file", async () => {
    const local = path.join(root, "private", "project", "plans");
    const body = "文".repeat(128_000);
    await writeKnowledgePlan(local, id, body);
    await expect(writeKnowledgePlan(local, id, `${body}a`)).rejects.toThrow(/too large/);
    expect(await readKnowledgePlan(local, id)).toBe(body);
  });

  it.each(["../escape", `${id}/../escape`, "README", `${id}.md`, `${id}\\x`])(
    "refuses non-UUID plan ID %s before touching disk",
    async (invalid) => {
      await expect(readKnowledgePlan(plans, invalid)).rejects.toThrow(/UUID/);
      await expect(writeKnowledgePlan(plans, invalid, "text")).rejects.toThrow(/UUID/);
      await expect(deleteKnowledgePlan(plans, invalid)).rejects.toThrow(/UUID/);
      expect(await fs.readdir(root)).toEqual([]);
    },
  );

  it.each([Buffer.from(conflict), Buffer.from([0xff]), Buffer.alloc(384_001, 97)])(
    "does not replace or delete a conflicted, malformed or oversized plan (%#)",
    async (bytes) => {
      await fs.mkdir(plans, { recursive: true });
      await fs.writeFile(plan, bytes);
      await expect(listKnowledgePlans(plans)).rejects.toThrow();
      await expect(writeKnowledgePlan(plans, id, "edited")).rejects.toThrow();
      await expect(deleteKnowledgePlan(plans, id)).rejects.toThrow();
      expect((await fs.readFile(plan)).equals(bytes)).toBe(true);
    },
  );

  it.skipIf(!symlinksSupported)(
    "refuses a linked .cox directory even if plans is absent",
    async () => {
      const outside = path.join(root, "outside");
      await fs.mkdir(outside);
      await fs.symlink(outside, directory, "dir");
      await expect(readKnowledgeRepository(root)).rejects.toThrow(/symlink/);
      await expect(writeKnowledgeRepository(root, [note])).rejects.toThrow(/symlink/);
      await expect(writeKnowledgePlan(plans, id, "secret")).rejects.toThrow(/symlink/);
      await expect(listKnowledgePlans(plans)).rejects.toThrow(/symlink/);
      expect(await fs.readdir(outside)).toEqual([]);
    },
  );

  it.skipIf(!symlinksSupported)("refuses linked plans folders and linked leaf files", async () => {
    const outside = path.join(root, "outside");
    await fs.mkdir(outside);
    const target = path.join(outside, `${id}.md`);
    await fs.writeFile(target, "private");
    await fs.mkdir(directory);
    await fs.symlink(target, repository, "file");
    await expect(readKnowledgeRepository(root)).rejects.toThrow(/links/);
    await expect(writeKnowledgeRepository(root, [])).rejects.toThrow(/links/);
    await fs.symlink(outside, plans, "dir");
    await expect(readKnowledgePlan(plans, id)).rejects.toThrow(/symlink/);
    await expect(deleteKnowledgePlan(plans, id)).rejects.toThrow(/symlink/);
    await fs.unlink(plans);
    await fs.mkdir(plans);
    await fs.symlink(target, plan, "file");
    await expect(listKnowledgePlans(plans)).rejects.toThrow(/links/);
    await expect(writeKnowledgePlan(plans, id, "replace")).rejects.toThrow(/links/);
    await expect(deleteKnowledgePlan(plans, id)).rejects.toThrow(/links/);
    expect(await fs.readFile(target, "utf8")).toBe("private");
    expect(await fs.readlink(plan)).toBe(target);
  });
});
