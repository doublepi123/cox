// @effect-diagnostics nodeBuiltinImport:off
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  type KnowledgeChange,
  type KnowledgeSnapshot,
} from "@t3tools/contracts";
import {
  readKnowledge,
  readPendingReviews,
  readKnowledgeForTurn,
  writeKnowledge,
  type KnowledgeScope,
} from "./ProjectKnowledge.ts";

async function fixture(cleanup: (fn: () => Promise<void>) => void) {
  const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "cox-knowledge-"));
  cleanup(() => Fs.rm(root, { recursive: true, force: true }));
  const stateDir = Path.join(root, "state");
  async function project(name: string): Promise<KnowledgeScope> {
    const workspaceRoot = Path.join(root, name);
    await Fs.mkdir(workspaceRoot);
    return { stateDir, projectId: ProjectId.make(`project:${name}`), workspaceRoot };
  }
  const scope = await project("first");
  const other = await project("second");
  return { scope, other };
}

async function save(
  scope: KnowledgeScope,
  change: KnowledgeChange,
  author: "agent" | "user" = "user",
) {
  return writeKnowledge(scope, (await readKnowledge(scope)).revision, change, author);
}

function find(snapshot: KnowledgeSnapshot, title: string) {
  const entry = snapshot.entries.find((item) => item.title === title);
  if (!entry) throw new Error(`Missing ${title}`);
  return entry;
}

describe("Project knowledge", () => {
  it("lists only unresolved reviews without exposing task bodies or unrelated entries", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    await save(scope, { type: "settings", repositoryEnabled: true });
    const todo = find(
      await save(scope, {
        type: "create",
        fields: { kind: "todo", title: "Check", body: "private" },
      }),
      "Check",
    );
    const key = { id: todo.id, type: "task" } as const;
    await save(scope, { ...key, action: "acceptance", enabled: true });
    expect(await readPendingReviews(scope)).toEqual([]);
    await save(scope, { ...key, action: "submit" });
    expect(await readPendingReviews(scope)).toEqual([
      { id: todo.id, title: "Check", submittedAt: expect.any(String) },
    ]);
    await save(scope, { ...key, action: "approve" });
    expect(await readPendingReviews(scope)).toEqual([]);
  });
  it("keeps execution attribution local across repository sync and guards stale transfers", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const a = find(
      await save(scope, { type: "create", fields: { kind: "todo", title: "A" } }),
      "A",
    );
    const b = find(
      await save(scope, { type: "create", fields: { kind: "todo", title: "B" } }),
      "B",
    );
    const threadId = ThreadId.make("thread:a");
    const assign = {
      type: "task",
      action: "assign",
      id: a.id,
      threadId,
      messageId: "usage:first",
      fromId: null,
    } as const;
    await save(scope, assign);
    await save(scope, { ...assign, messageId: "usage:second" });
    await save(scope, { type: "settings", repositoryEnabled: true });
    const file = Path.join(scope.workspaceRoot, ".cox", "notes-todos.json");
    expect(await Fs.readFile(file, "utf8")).not.toContain("usage:first");
    const before = await readKnowledge(scope);
    expect(find(before, "A").task?.executions).toHaveLength(2);
    const move = { ...assign, id: b.id, fromId: a.id };
    const after = await writeKnowledge(scope, before.revision, move, "user");
    expect(find(after, "B").task?.executions).toEqual([{ threadId, messageId: "usage:first" }]);
    expect(find(after, "A").task?.executions).toHaveLength(1);
    await expect(writeKnowledge(scope, before.revision, assign, "user")).rejects.toThrow(/changed/);
    await expect(save(scope, assign)).rejects.toThrow(/assignment changed/);
    await save(scope, { type: "settings", repositoryEnabled: false });
    expect(find(await readKnowledge(scope), "B").task?.history?.at(-1)?.otherId).toBe(a.id);
  });

  it("does not let an agent mark a task done while it awaits human review", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const fields = { kind: "todo", title: "Review" } as const;
    const { id } = find(await save(scope, { type: "create", fields }), "Review");
    const key = { id, type: "task" } as const;
    await save(scope, { ...key, action: "acceptance", enabled: true });
    await save(scope, { ...key, action: "submit" });
    await expect(save(scope, { ...key, action: "approve" }, "agent")).rejects.toThrow(/denied/);
    await expect(
      save(scope, { type: "update", id, fields: { ...fields, done: true } }, "agent"),
    ).rejects.toThrow(/review/);
    const rejected = await save(scope, { ...key, action: "reject", reason: "Check touch" });
    expect(find(rejected, "Review").task?.rejectReason).toBe("Check touch");
    await expect(save(scope, { ...key, action: "approve" })).rejects.toThrow();
    await save(scope, { ...key, action: "submit" });
    expect(find(await save(scope, { ...key, action: "approve" }), "Review").done).toBe(true);
    expect(find(await save(scope, { ...key, action: "reopen" }), "Review").done).toBe(false);
  });
  it("skips repository data for projects and threads without context", async ({
    onTestFinished,
  }) => {
    const { scope, other } = await fixture(onTestFinished);
    const threadId = ThreadId.make("thread");
    await save(scope, { type: "settings", repositoryEnabled: true });
    expect((await readKnowledge(scope)).memoryEnabled).toBe(false);
    const repo = Path.join(scope.workspaceRoot, ".cox");
    await Fs.writeFile(Path.join(repo, "notes-todos.json"), "not valid JSON");
    await Fs.writeFile(Path.join(repo, "plans"), "not a directory");
    expect(await readKnowledgeForTurn(scope, threadId)).toBeNull();
    expect(
      await readKnowledgeForTurn({ ...scope, projectId: other.projectId }, threadId),
    ).toBeNull();
    await save(other, { type: "settings", toolsEnabled: false });
    expect(await readKnowledgeForTurn(other, threadId)).toBeNull();
  });

  it("loads only thread pins and enabled memories, including current Markdown and repository edits", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const threadId = ThreadId.make("thread");
    const otherThread = ThreadId.make("other");
    await save(scope, { type: "settings", repositoryEnabled: true, memoryEnabled: true });
    await save(scope, { type: "create", fields: { kind: "memory", title: "Local" } });
    await save(scope, {
      type: "create",
      fields: { kind: "memory", title: "Personal", personal: true },
    });
    const notes = await save(scope, { type: "create", fields: { kind: "note", title: "Team" } });
    const note = find(notes, "Team");
    await save(scope, { type: "pin", id: note.id, threadId, pinned: true });
    const plans = Path.join(scope.workspaceRoot, ".cox", "plans");
    await Fs.mkdir(plans);
    const planId = "3354c114-cd49-4722-b543-c9748816b3bf";
    const file = Path.join(plans, `${planId}.md`);
    await Fs.writeFile(file, "# Build");
    await save(scope, { type: "pin", id: planId, threadId, pinned: true });
    await Fs.writeFile(file, "# Build\nEdited");
    await Fs.writeFile(
      Path.join(plans, "3354c114-cd49-4722-b543-c9748816b3bc.md"),
      "<<<<<<< HEAD\nconflict",
    );
    const repository = Path.join(scope.workspaceRoot, ".cox", "notes-todos.json");
    await Fs.writeFile(repository, JSON.stringify([{ ...note, body: "Shared update" }]));
    const selected = await readKnowledgeForTurn(scope, threadId);
    expect(selected?.entries.map((entry) => [entry.title, entry.body])).toEqual([
      ["Local", ""],
      ["Team", "Shared update"],
      ["Build", "# Build\nEdited"],
      ["Personal", ""],
    ]);
    await Fs.writeFile(repository, "unrelated broken note");
    const other = await readKnowledgeForTurn(scope, otherThread);
    expect(other?.entries.map((entry) => entry.title)).toEqual(["Local", "Personal"]);
    expect(other?.pins).toEqual([]);
  });

  it("rejects an oversized encoded snapshot before persisting a plan or returning external edits", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const plans = Path.join(scope.workspaceRoot, ".cox", "plans");
    await Fs.mkdir(plans, { recursive: true });
    const body = "\u0001".repeat(128_000);
    const path = (n: number) =>
      Path.join(plans, `3354c114-cd49-4722-b543-c9748816b3${n.toString().padStart(2, "0")}.md`);
    for (let n = 0; n < 10; n++) await Fs.writeFile(path(n), body);
    const initial = await readKnowledge(scope);
    await expect(
      writeKnowledge(
        scope,
        initial.revision,
        {
          type: "create",
          fields: { kind: "plan", title: "Overflow", body },
        },
        "user",
      ),
    ).rejects.toThrow(/snapshot limit/);
    expect((await readKnowledge(scope)).revision).toBe(initial.revision);
    await Fs.writeFile(path(10), body);
    await expect(readKnowledge(scope)).rejects.toThrow(/snapshot limit/);
  });

  it("serializes competing edits against the same revision and persists only the winner", async ({
    onTestFinished,
  }) => {
    const { scope, other } = await fixture(onTestFinished);
    const { revision } = await readKnowledge(scope);
    const writes = await Promise.allSettled(
      ["alpha", "beta"].map((title) =>
        writeKnowledge(
          scope,
          revision,
          { type: "create", fields: { kind: "note", title } },
          "user",
        ),
      ),
    );
    expect(writes.map((item) => item.status)).toEqual(["fulfilled", "rejected"]);
    const reopened = await readKnowledge({ ...scope });
    expect(reopened.entries.map((entry) => entry.title)).toEqual(["alpha"]);
    expect((await readKnowledge(other)).entries).toEqual([]);
    await expect(
      writeKnowledge(other, revision, { type: "settings", toolsEnabled: false }, "user"),
    ).rejects.toThrow(/changed/);
  });

  it("isolates project memory, refreshes global memory across projects and enforces agent access", async ({
    onTestFinished,
  }) => {
    const { scope, other } = await fixture(onTestFinished);
    const memory = {
      type: "create",
      fields: { kind: "memory", title: "Preference", personal: true },
    } as const;
    expect(await readKnowledge(scope)).toMatchObject({
      memoryEnabled: false,
      repositoryEnabled: false,
    });
    await expect(save(scope, memory, "agent")).rejects.toThrow(/disabled/);
    await expect(save(scope, { type: "settings", memoryEnabled: true }, "agent")).rejects.toThrow(
      /denied/,
    );
    const enabled = await save(scope, { type: "settings", memoryEnabled: true });
    expect(enabled.memoryEnabled).toBe(true);
    expect((await readKnowledge(scope)).memoryEnabled).toBe(true);
    await save(scope, { type: "create", fields: { kind: "memory", title: "Local" } });
    await save(scope, memory, "agent");
    const threadId = ThreadId.make("memory-default");
    expect(await readKnowledgeForTurn(other, threadId)).toBeNull();
    await save(other, { type: "settings", memoryEnabled: true });
    expect((await readKnowledge(other)).memoryEnabled).toBe(true);
    expect(
      (await readKnowledgeForTurn(other, threadId))?.entries.map((entry) => entry.title),
    ).toEqual(["Preference"]);
    await save(other, { type: "settings", memoryEnabled: false });
    expect((await readKnowledge(other)).memoryEnabled).toBe(false);
    expect(await readKnowledgeForTurn(other, threadId)).toBeNull();
    await expect(save(other, memory, "agent")).rejects.toThrow(/disabled/);
    expect((await readKnowledge(other)).entries).toEqual([]);
    const second = await save(other, { type: "settings", memoryEnabled: true });
    expect(second.entries.map((entry) => entry.title)).toEqual(["Preference"]);
    const id = find(second, "Preference").id;
    await save(scope, { type: "update", id, fields: { kind: "memory", title: "Updated" } });
    await expect(
      writeKnowledge(other, second.revision, { type: "delete", id }, "agent"),
    ).rejects.toThrow(/changed/);
    await save(scope, { type: "settings", memoryEnabled: false, toolsEnabled: false });
    await expect(
      save(scope, { type: "create", fields: { kind: "note", title: "Forbidden" } }, "agent"),
    ).rejects.toThrow(/denied/);
    const restored = await save(scope, { type: "settings", memoryEnabled: true });
    expect(restored.entries.map((entry) => entry.title)).toEqual(["Local", "Updated"]);
  });

  it("preserves Markdown edits across plan moves and rejects stale writes", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const initial = await save(scope, {
      type: "create",
      fields: { kind: "plan", title: "Build", body: "# Build" },
    });
    const id = find(initial, "Build").id;
    const file = Path.join(scope.workspaceRoot, ".cox", "plans", `${id}.md`);
    await expect(save(scope, { type: "sharePlan", id, shared: true }, "agent")).rejects.toThrow(
      /denied/,
    );
    const shared = await save(scope, { type: "sharePlan", id, shared: true });
    expect(await Fs.readFile(file, "utf8")).toBe("# Build");
    await Fs.writeFile(file, "# Build\n## Steps\n- [x] done");
    await expect(
      writeKnowledge(scope, shared.revision, { type: "delete", id }, "user"),
    ).rejects.toThrow(/changed/);
    const clone = await readKnowledge({ ...scope, stateDir: Path.join(scope.stateDir, "clone") });
    expect(find(clone, "Build")).toMatchObject({
      shared: true,
      body: expect.stringContaining("[x]"),
    });
    const moved = await save(scope, { type: "sharePlan", id, shared: false });
    expect(find(moved, "Build")).toMatchObject({
      shared: false,
      body: expect.stringContaining("[x]"),
    });
    await expect(Fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("merges repository entries first, keeps thread links local and does not overwrite external changes", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const clone = { ...scope, stateDir: Path.join(scope.stateDir, "clone") };
    await save(clone, { type: "settings", repositoryEnabled: true });
    await save(clone, { type: "create", fields: { kind: "todo", title: "Team" } });
    const source = { threadId: ThreadId.make("private-thread"), messageId: "private-message" };
    await save(scope, { type: "create", fields: { kind: "note", title: "Local", source } });
    const enabled = await save(scope, { type: "settings", repositoryEnabled: true });
    expect(enabled.entries.map((entry) => entry.title)).toEqual(["Team", "Local"]);
    expect(find(enabled, "Local").source).toEqual(source);
    expect(find(await readKnowledge(clone), "Local").source).toBeNull();
    const team = find(enabled, "Team");
    await save(clone, { type: "update", id: team.id, fields: { kind: "todo", title: "External" } });
    await expect(
      writeKnowledge(scope, enabled.revision, { type: "delete", id: team.id }, "user"),
    ).rejects.toThrow(/changed/);
    await save(scope, { type: "settings", repositoryEnabled: false });
    await save(scope, { type: "update", id: team.id, fields: { kind: "todo", title: "Offline" } });
    expect(find(await readKnowledge(clone), "External").id).toBe(team.id);
    const merged = await save(scope, { type: "settings", repositoryEnabled: true });
    expect(merged.entries.map((entry) => entry.title)).toEqual(["Offline", "Local"]);
  });

  it("rejects dependency cycles and cross-plan edges and cleans links and pins on delete", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const plan = await save(scope, { type: "create", fields: { kind: "plan", title: "Work" } });
    const planId = find(plan, "Work").id;
    await save(scope, { type: "pin", id: planId, threadId: ThreadId.make("thread"), pinned: true });
    const a = await save(scope, { type: "create", fields: { kind: "todo", title: "A", planId } });
    const first = find(a, "A").id;
    const b = await save(scope, {
      type: "create",
      fields: { kind: "todo", title: "B", planId, dependsOn: [first] },
    });
    const second = find(b, "B").id;
    await expect(
      save(scope, {
        type: "update",
        id: first,
        fields: { kind: "todo", title: "A", dependsOn: [second] },
      }),
    ).rejects.toThrow(/cycle/);
    await expect(
      save(scope, {
        type: "update",
        id: second,
        fields: { kind: "todo", title: "B", planId: null },
      }),
    ).rejects.toThrow(/same plan/);
    const reordered = await save(scope, { type: "reorder", ids: [second, first] });
    expect(
      reordered.entries.filter((entry) => entry.kind === "todo").map((entry) => entry.title),
    ).toEqual(["B", "A"]);
    const deleted = await save(scope, { type: "delete", id: first });
    expect(find(deleted, "B").dependsOn).toEqual([]);
    const final = await save(scope, { type: "delete", id: planId });
    expect(final.pins).toEqual([]);
    expect(find(final, "B").planId).toBeNull();
  });
});
