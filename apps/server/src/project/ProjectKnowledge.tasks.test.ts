// @effect-diagnostics nodeBuiltinImport:off
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type KnowledgeChange,
  type KnowledgeSnapshot,
  type TaskAttachment,
  type TaskTeamInput,
  type WorkflowRun,
} from "@t3tools/contracts";
import { reviewedTeamRun, teamExperience } from "./TeamLessons.ts";
import { createPendingAttachmentId } from "../attachmentStore.ts";
import {
  prepareTaskAttachments,
  readAgentDirectory,
  readKnowledge,
  readPendingReviews,
  readTaskList,
  recordTeamRun,
  resolveTaskAttachment,
  writeAgentDirectory,
  writeKnowledge,
  type KnowledgeScope,
} from "./ProjectKnowledge.ts";
import { taskTeamReady } from "./KnowledgeAccess.ts";

async function fixture(cleanup: (fn: () => Promise<void>) => void) {
  const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "cox-knowledge-"));
  cleanup(() => Fs.rm(root, { recursive: true, force: true }));
  const stateDir = Path.join(root, "state");
  const workspaceRoot = Path.join(root, "first");
  await Fs.mkdir(workspaceRoot);
  return {
    scope: {
      stateDir,
      projectId: ProjectId.make("project:first"),
      workspaceRoot,
    } satisfies KnowledgeScope,
  };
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

it("archives a scoped batch without deleting execution history, other tasks or dependencies", async ({
  onTestFinished,
}) => {
  const { scope } = await fixture(onTestFinished);
  const planId = find(
    await save(scope, {
      type: "create",
      fields: { kind: "plan", title: "Batch", body: "# Batch" },
    }),
    "Batch",
  ).id;
  const create = (title: string, done: boolean) =>
    save(scope, { type: "create", fields: { kind: "todo", title, done, planId } });
  const first = find(await create("First", true), "First");
  const second = find(await create("Second", true), "Second");
  await create("Other team", true);
  const open = find(
    await save(scope, {
      type: "create",
      fields: { kind: "todo", title: "Next", planId, dependsOn: [first.id] },
    }),
    "Next",
  );
  await save(scope, {
    type: "task",
    action: "run",
    id: first.id,
    runId: "completed-run",
    title: "Delivery",
  });
  const archive = { type: "archiveCompleted", ids: [first.id, second.id] } as const;
  await expect(save(scope, archive, "agent")).rejects.toThrow();
  await expect(save(scope, { ...archive, ids: [first.id, open.id] })).rejects.toThrow();
  expect(find(await readKnowledge(scope), "First").task?.archivedAt).toBeUndefined();
  const before = await readKnowledge(scope);
  const data = await save(scope, archive);
  expect(data.entries.filter((item) => item.task?.archivedAt).map((item) => item.title)).toEqual([
    "First",
    "Second",
  ]);
  expect(find(data, "Next").dependsOn).toEqual([first.id]);
  expect(find(data, "First").task?.runs?.[0]?.id).toBe("completed-run");
  await expect(writeKnowledge(scope, before.revision, archive, "user")).rejects.toThrow(/changed/);
  const restored = await save(scope, {
    type: "task",
    id: first.id,
    action: "archive",
    archived: false,
  });
  expect(find(restored, "First")).toEqual(find(before, "First"));
});

async function filesFixture(cleanup: (fn: () => Promise<void>) => void) {
  const { scope } = await fixture(cleanup);
  const attachmentsDir = Path.join(scope.stateDir, "attachments");
  await Fs.mkdir(attachmentsDir, { recursive: true });
  const file: TaskAttachment = {
    type: "file",
    id: createPendingAttachmentId("txt"),
    name: "private-brief.txt",
    mimeType: "text/plain",
    sizeBytes: 5,
  };
  const pending = Path.join(attachmentsDir, `${file.id}.txt`);
  await Fs.writeFile(pending, "draft");
  return { scope: { ...scope, attachmentsDir }, file, pending };
}

describe("private task files", () => {
  const fields = { kind: "todo", title: "Layout" } as const;
  it("keeps a local original across repository sync, out of summaries and other tasks", async ({
    onTestFinished,
  }) => {
    const { scope, file, pending } = await filesFixture(onTestFinished);
    await save(scope, { type: "settings", repositoryEnabled: true });
    const created = await save(scope, { type: "create", fields, attachments: [file] });
    const entry = find(created, fields.title);
    const original = entry.task?.attachments?.[0];
    if (!original) throw new Error("Expected a saved attachment");
    await Fs.unlink(pending);
    const path = await resolveTaskAttachment(scope, entry.id, original.id);
    expect(await Fs.readFile(path, "utf8")).toBe("draft");
    expect(await readTaskList(scope)).toMatchObject([{ attachmentCount: 1 }]);
    const shared = await Fs.readFile(
      Path.join(scope.workspaceRoot, ".cox/notes-todos.json"),
      "utf8",
    );
    for (const serialized of [shared, JSON.stringify(await readTaskList(scope))]) {
      expect(serialized).not.toContain(original.id);
      expect(serialized).not.toContain(file.name);
    }
    const other = find(
      await save(scope, { type: "create", fields: { ...fields, title: "Other" } }),
      "Other",
    );
    await expect(resolveTaskAttachment(scope, other.id, original.id)).rejects.toThrow();
    await expect(
      prepareTaskAttachments({ ...scope, projectId: ProjectId.make("other") }, entry.id, [
        original.id,
      ]),
    ).rejects.toThrow();
    await expect(
      save(scope, { type: "update", id: other.id, fields, attachments: [original] }),
    ).rejects.toThrow();
    const updated = await save(scope, {
      type: "update",
      id: entry.id,
      fields,
      attachments: [{ ...original, name: "forged.txt" }],
    });
    expect(find(updated, fields.title).task?.attachments).toEqual([original]);
    await save(scope, { type: "update", id: entry.id, fields, attachments: [] });
    await expect(Fs.stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rolls back partial batches and refuses expired, oversized or agent-supplied uploads", async ({
    onTestFinished,
  }) => {
    const { scope, file, pending } = await filesFixture(onTestFinished);
    const original = await readKnowledge(scope);
    const create = { type: "create", fields, attachments: [file] } as const;
    await expect(save(scope, create, "agent")).rejects.toThrow("access denied");
    for (const invalid of [
      { ...file, id: createPendingAttachmentId("txt") },
      { ...file, sizeBytes: 51 * 1024 * 1024 },
      { ...file, name: "mismatch.pdf" },
      { ...file, name: "../private.txt" },
    ])
      await expect(save(scope, { ...create, attachments: [invalid] })).rejects.toThrow();
    const second = { ...file, id: createPendingAttachmentId("txt") };
    await Fs.writeFile(
      Path.join(scope.attachmentsDir, `${second.id}.txt`),
      "shorter than declared",
    );
    await expect(save(scope, { ...create, attachments: [file, second] })).rejects.toThrow(
      "changed",
    );
    expect(await readKnowledge(scope)).toEqual(original);
    const remaining = await Fs.readdir(Path.join(scope.stateDir, "knowledge"), { recursive: true });
    expect(remaining.filter((path) => path.includes(`task-files${Path.sep}`))).toEqual([]);
    expect(await Fs.readFile(pending, "utf8")).toBe("draft");
  });

  it("keeps notes and requests scoped to their own activity, including a replay", async ({
    onTestFinished,
  }) => {
    const { scope, file } = await filesFixture(onTestFinished);
    const { id } = find(await save(scope, { type: "create", fields }), fields.title);
    const key = { type: "task", id } as const;
    await save(scope, { ...key, action: "note", text: "Note", attachments: [file] });
    const assign = {
      ...key,
      action: "assign",
      fromId: null,
      request: { agent: "QA", text: "Check", attachments: [file] },
      threadId: ThreadId.make("thread"),
      messageId: "turn",
    } as const;
    await save(scope, assign);
    const task = find(await save(scope, assign), fields.title).task;
    const note = task?.notes?.[0]?.attachments?.[0];
    const request = task?.executions?.[0]?.request?.attachments?.[0];
    if (!note || !request) throw new Error("Missing activity attachments");
    expect(task?.attachments).toBeUndefined();
    expect(task?.executions).toHaveLength(1);
    const path = await resolveTaskAttachment(scope, id, note.id);
    const requestPath = await resolveTaskAttachment(scope, id, request.id);
    expect(await Fs.readdir(Path.dirname(path))).toHaveLength(2);
    await expect(prepareTaskAttachments(scope, id, [note.id])).rejects.toThrow();
    await save(scope, { ...key, action: "removeAttachment", attachmentId: note.id });
    await expect(Fs.stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await Fs.readFile(requestPath, "utf8")).toBe("draft");
    await save(scope, { type: "delete", id });
    await expect(Fs.stat(requestPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("project todo task authorization and dependencies", () => {
  it("manages agents before a first task and keeps global ownership and project boundaries on reload", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const { stateDir } = scope;
    const other = { ...scope, projectId: ProjectId.make("project:second") };
    const agent = {
      id: "025d4351-d4ba-45ef-aa9a-a8e35f909ffe",
      name: "Auditor",
      instructions: "Inspect",
      runtimeMode: "approval-required",
      model: null,
      worktree: false,
      budget: 1000,
      skills: [],
      shortcuts: [],
      concurrency: 1,
    } as const;
    const first = await readAgentDirectory(stateDir);
    const request = {
      scope: "global",
      revision: first.revision,
      change: { type: "save", role: agent },
    } as const;
    const directory = await writeAgentDirectory(stateDir, request);
    await expect(writeAgentDirectory(stateDir, request)).rejects.toThrow("changed");
    const developer = { ...agent, id: "36f63f59-1131-4c1a-a178-b0b8f368218e", name: "Developer" };
    const project = await readAgentDirectory(stateDir, scope);
    const local = await writeAgentDirectory(
      stateDir,
      {
        projectId: scope.projectId,
        scope: "project",
        revision: project.revision,
        change: { type: "save", role: developer },
      },
      scope,
    );
    expect(local.local).toEqual([developer]);
    expect((await readKnowledge(scope)).entries).toEqual([]);
    expect(await readAgentDirectory(stateDir, other)).toMatchObject({
      globals: [agent],
      local: [],
    });
    const fields = { kind: "todo", title: "Review" } as const;
    await expect(save(other, { type: "create", fields, ownerId: developer.id })).rejects.toThrow(
      "Unknown",
    );
    const item = find(await save(other, { type: "create", fields, ownerId: agent.id }), "Review");
    expect(await readTaskList(other)).toMatchObject([{ owner: agent.name }]);
    expect(item.task).toMatchObject({ ownerId: agent.id, budget: { softTokenLimit: 1000 } });
    const remove = {
      scope: "global",
      revision: directory.revision,
      change: { type: "remove", roleId: agent.id },
    } as const;
    const key = { type: "task", id: item.id } as const;
    await expect(save(other, { ...key, action: "role", role: agent })).rejects.toThrow(
      "Conflicting",
    );
    await save(other, { ...key, action: "note", text: "Finished review" });
    await save(other, { type: "update", id: item.id, fields: { ...fields, done: true } });
    await writeAgentDirectory(stateDir, remove);
    const after = await readKnowledge(other);
    expect(after.globalTaskRoles).toBeUndefined();
    expect(find(after, "Review").task?.ownerId).toBeUndefined();
    expect(find(after, "Review")).toMatchObject({
      done: true,
      task: { notes: [{ text: "Finished review" }], budget: { softTokenLimit: 1000 } },
    });
    await expect(save(other, { ...key, action: "owner", roleId: agent.id })).rejects.toThrow(
      "Unknown",
    );
    await save(other, { ...key, action: "role", role: developer });
    const assigned = await save(other, { ...key, action: "owner", roleId: developer.id });
    expect(find(assigned, "Review").task?.ownerId).toBe(developer.id);
    expect((await readKnowledge(scope)).taskRoles).toEqual([developer]);
  });

  it("archives a pending review without losing its history and restores it before deletion", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    await save(scope, { type: "settings", repositoryEnabled: true });
    const fields = { kind: "todo", title: "Check changes" } as const;
    const { id } = find(await save(scope, { type: "create", fields }), fields.title);
    const key = { type: "task", id } as const;
    await save(scope, { ...key, action: "acceptance", enabled: true });
    const submitted = await save(scope, { ...key, action: "submit" });
    const reviews = await readPendingReviews(scope);
    expect(reviews).toHaveLength(1);
    const archive = { ...key, action: "archive", archived: true } as const;
    await expect(save(scope, archive, "agent")).rejects.toThrow("access denied");
    await save(scope, archive);
    const archived = find(await readKnowledge(scope), fields.title);
    expect(archived.done).toBe(false);
    expect(archived.task?.archivedAt).toBeDefined();
    expect(await readTaskList(scope)).toMatchObject([
      { task: { archivedAt: archived.task?.archivedAt } },
    ]);
    expect(await readPendingReviews(scope)).toEqual([]);
    const restored = await save(scope, { ...archive, archived: false });
    expect(find(restored, fields.title)).toEqual(find(submitted, fields.title));
    expect(await readPendingReviews(scope)).toEqual(reviews);
    await save(scope, archive);
    await save(scope, { type: "delete", id });
    expect(await readTaskList(scope)).toEqual([]);
  });

  it("links only project documents without changing task history or copying private links into the repository", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const task = find(
      await save(scope, { type: "create", fields: { kind: "todo", title: "Fix layout" } }),
      "Fix layout",
    );
    const key = { type: "task", id: task.id } as const;
    const note = find(
      await save(scope, { type: "create", fields: { kind: "note", title: "Brief" } }),
      "Brief",
    );
    const link = { ...key, action: "document", documentId: note.id, linked: true } as const;
    await expect(save(scope, link, "agent")).rejects.toThrow("access denied");
    await expect(save(scope, { ...link, documentId: task.id })).rejects.toThrow("unavailable");
    const other = { ...scope, projectId: ProjectId.make("other") };
    const foreign = find(
      await save(other, { type: "create", fields: { kind: "decision", title: "Other" } }),
      "Other",
    );
    await expect(save(scope, { ...link, documentId: foreign.id })).rejects.toThrow("unavailable");
    await save(scope, { type: "settings", repositoryEnabled: true });
    await save(scope, { ...key, action: "note", text: "Work in progress" });
    await save(scope, link);
    await save(scope, link);
    const linked = await readKnowledge(scope);
    expect(find(linked, "Fix layout").task?.documentIds).toEqual([note.id]);
    const unlinked = await save(scope, { ...link, linked: false });
    expect(find(unlinked, "Brief").id).toBe(note.id);
    expect(find(unlinked, "Fix layout").task?.documentIds).toEqual([]);
    const planned = {
      ...key,
      action: "saveResult",
      kind: "decision",
      title: "Use safe areas",
      body: "Keep the footer visible",
    } as const;
    await expect(save(scope, planned, "agent")).rejects.toThrow("access denied");
    await expect(writeKnowledge(scope, linked.revision, planned, "user")).rejects.toThrow(
      "changed",
    );
    const saved = await save(scope, planned);
    const result = find(saved, planned.title);
    expect(result.body).toBe(planned.body);
    expect(find(saved, task.title).task).toEqual({
      ...find(unlinked, task.title).task,
      documentIds: [result.id],
    });
    const shared = await Fs.readFile(
      Path.join(scope.workspaceRoot, ".cox", "notes-todos.json"),
      "utf8",
    );
    expect(shared).not.toContain(result.id);
    expect(shared).not.toContain(planned.body);
    const after = await save(scope, { type: "delete", id: result.id });
    expect(find(after, task.title).task?.documentIds).toEqual([]);
  });

  it("keeps workflow binding inert and attributes the same run to at most one task", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const create = (title: string) =>
      save(scope, { type: "create", fields: { kind: "todo", title } });
    const a = find(await create("A"), "A");
    const b = find(await create("B"), "B");
    const key = { type: "task", id: a.id } as const;
    const workflow = { name: "check", version: 1, fingerprint: "accepted" };
    const bound = await save(scope, { ...key, action: "bind", workflow });
    expect(find(bound, "A").task).toEqual({ workflow });
    const change = { ...key, action: "run", runId: "run-a", title: "check" } as const;
    await expect(save(scope, change, "agent")).rejects.toThrow();
    await save(scope, change);
    await save(scope, change);
    await expect(save(scope, { ...change, id: b.id })).rejects.toThrow("already assigned");
    const released = await save(scope, { ...key, action: "bind", workflow: null });
    expect(find(released, "A").task?.runs).toHaveLength(1);
    expect(find(released, "A").task?.workflow).toBeUndefined();
  });
  it("shares roles across tasks but protects ownership, defaults and concurrent reservations", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const create = (title: string) =>
      save(scope, { type: "create", fields: { kind: "todo", title } });
    const a = find(await create("First"), "First");
    const b = find(await create("Second"), "Second");
    const role = {
      id: "7ae88eca-fb84-438c-9f56-50739a06fea8",
      name: "Reviewer",
      model: null,
      instructions: "Review",
      skills: [],
      runtimeMode: "approval-required",
      worktree: false,
      concurrency: 1,
      budget: 5000,
      shortcuts: [],
    } as const;
    const key = { type: "task", id: a.id } as const;
    const configure = { ...key, action: "role", role } as const;
    await expect(save(scope, configure, "agent")).rejects.toThrow();
    await save(scope, configure);
    expect((await readKnowledge(scope)).taskRoles).toEqual([role]);
    const owned = await save(scope, { ...key, action: "owner", roleId: role.id });
    const original = await readAgentDirectory(scope.stateDir, scope);
    expect(original.local).toEqual([role]);
    const member = {
      ...role,
      role: role.instructions,
      assignment: "Inspect only",
      model: { instanceId: ProviderInstanceId.make("codex"), model: "alpha" },
    };
    const team = {
      projectId: scope.projectId,
      taskId: a.id,
      title: a.title,
      brief: "Inspect",
      mode: "parallel",
      lead: null,
      participants: [member],
    } as const;
    expect(taskTeamReady(owned, team, owned.revision)).toBe(true);
    expect(taskTeamReady(owned, team, "outdated")).toBe(false);
    expect(taskTeamReady(owned, { ...team, lead: member }, owned.revision)).toBe(false);
    const automatic = { ...team, participants: [{ ...member, skills: "all" }] } as const;
    expect(taskTeamReady(owned, automatic, owned.revision)).toBe(false);
    expect(
      taskTeamReady(
        owned,
        { ...team, participants: [{ ...member, runtimeMode: "full-access" }] },
        owned.revision,
      ),
    ).toBe(false);
    expect(find(owned, "First").task).toMatchObject({
      ownerId: role.id,
      budget: { softTokenLimit: 5000 },
    });
    const reserve = { ...key, action: "reserve", roleId: role.id, messageId: "m" } as const;
    await save(scope, reserve);
    await expect(save(scope, { ...reserve, id: b.id, messageId: "other" })).rejects.toThrow("busy");
    await save(scope, { ...key, action: "release", messageId: "m" });
    await save(scope, { ...reserve, id: b.id, messageId: "other" });
    await writeAgentDirectory(
      scope.stateDir,
      {
        projectId: scope.projectId,
        scope: "project",
        revision: original.revision,
        change: { type: "remove", roleId: role.id },
      },
      scope,
    );
    const withoutRole = await readKnowledge(scope);
    expect(find(withoutRole, "First").task?.ownerId).toBeUndefined();
    expect(find(withoutRole, "Second").task?.reservations).toHaveLength(1);
    await expect(save(scope, reserve)).rejects.toThrow("unavailable");
    await save(scope, { ...key, id: b.id, action: "release", messageId: "other" });
    await save(scope, configure);
    await save(scope, { ...key, action: "owner", roleId: role.id });
    const removed = await save(scope, { ...key, action: "removeRole", roleId: role.id });
    expect(find(removed, "First").task?.ownerId).toBeUndefined();
    expect(removed.taskRoles).toEqual([]);
    await expect(writeKnowledge(scope, owned.revision, configure, "user")).rejects.toThrow(
      "changed",
    );
  });
  it("installs a team atomically, isolates project roles and checks saved dispatch limits", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const { stateDir, projectId } = scope;
    const role = {
      id: "38be4097-86f2-4c82-8b07-7777d2277992",
      name: "Developer",
      instructions: "Implement",
      concurrency: 3,
      runtimeMode: "auto",
      worktree: false,
      budget: null,
      shortcuts: [],
      skills: "all",
      model: { instanceId: ProviderInstanceId.make("codex"), model: "primary" },
    } as const;
    const team = {
      id: "dfea23c8-2b48-40a6-b106-be52ed465693",
      name: "Product",
      description: "Delivery",
      leadId: null,
      members: [{ roleId: role.id, assignment: "Fix", required: true }],
      strategy: "parallel",
      parallelism: 2,
      maxSteps: 4,
      nativeParallel: false,
      isDefault: true,
    } as const;
    const edit = async (
      change: Parameters<typeof writeAgentDirectory>[1]["change"],
      placement: "project" | "global" = "project",
    ) =>
      writeAgentDirectory(
        stateDir,
        {
          projectId,
          revision: (await readAgentDirectory(stateDir, scope)).revision,
          scope: placement,
          change,
        },
        scope,
      );
    await expect(
      edit({
        type: "saveTeam",
        team: { ...team, members: [...team.members, ...team.members] },
        roles: [role],
      }),
    ).rejects.toThrow();
    await expect(
      edit({
        type: "saveTeam",
        team: { ...team, strategy: "adaptive", leadId: role.id },
        roles: [role],
      }),
    ).rejects.toThrow();
    expect((await readAgentDirectory(stateDir, scope)).local).toEqual([]);
    await edit({ type: "saveTeam", team, roles: [role] });
    await expect(edit({ type: "remove", roleId: role.id })).rejects.toThrow("teams first");
    const other = { ...team, id: "4dcd3162-81f4-4f34-a923-cc7d53ad79fc", name: "Other" };
    await expect(edit({ type: "saveTeam", team: other }, "global")).rejects.toThrow("Unknown role");
    await edit({ type: "saveTeam", team: other });
    const data = await readKnowledge(scope);
    expect(data.teams).toEqual([{ ...team, isDefault: false }, other]);
    const run: TaskTeamInput = {
      team: other,
      projectId,
      taskId: "fdea23c8-2b48-40a6-b106-be52ed465693",
      title: "Repair",
      brief: "Repair",
      participants: [{ ...role, role: role.instructions, assignment: "Fix" }],
      lead: null,
      mode: "parallel",
      parallelism: 2,
      maxSteps: 4,
    };
    expect(taskTeamReady(data, run, data.revision)).toBe(false);
    expect(taskTeamReady(data, run, data.revision, true)).toBe(true);
    const created = await save(scope, {
      type: "create",
      fields: { kind: "todo", title: "Repair" },
      ownerTeamId: other.id,
    });
    const task = find(created, "Repair");
    expect((await readTaskList(scope))[0]?.owner).toBe(other.name);
    const bound = { ...run, taskId: task.id };
    expect(taskTeamReady(created, bound, created.revision)).toBe(true);
    expect(taskTeamReady(created, bound, created.revision, true)).toBe(false);
    const reviewer = { ...bound, team: data.teams?.[0] ?? team };
    expect(taskTeamReady(created, reviewer, created.revision)).toBe(false);
    const invite = {
      type: "task",
      id: task.id,
      action: "collaborators",
      teamIds: [team.id],
    } as const;
    await expect(save(scope, { ...invite, teamIds: [other.id] })).rejects.toThrow("distinct teams");
    await expect(save(scope, invite, "agent")).rejects.toThrow("denied");
    const paired = await save(scope, invite);
    expect(taskTeamReady(paired, reviewer, paired.revision)).toBe(true);
    expect((await readTaskList(scope))[0]?.task).toMatchObject({
      ownerTeamId: other.id,
      collaboratorTeamIds: [team.id],
    });
    const key = "9200f300-5b7e-4c59-b71a-1066ee831df6";
    const first = await recordTeamRun(scope, reviewer, key, "run-review", false);
    expect((await recordTeamRun(scope, reviewer, key, "run-review", false)).revision).toBe(
      first.revision,
    );
    await expect(recordTeamRun(scope, reviewer, key, "new-run", false)).rejects.toThrow(
      "already linked",
    );
    const asked = await recordTeamRun(scope, run, run.taskId, "consultation", true, "Question");
    expect(asked.teamMessages).toMatchObject([
      { text: "Question", teamId: other.id, runId: "consultation" },
    ]);
    expect(
      (await recordTeamRun(scope, run, run.taskId, "consultation", true, "Question")).revision,
    ).toBe(asked.revision);
    expect(find(asked, "Repair").task?.runs).toMatchObject([
      { id: "run-review", teamId: team.id, dispatchKey: key },
    ]);
    const reassigned = await save(scope, {
      type: "task",
      action: "owner",
      id: task.id,
      roleId: role.id,
    });
    expect(find(reassigned, "Repair").task?.ownerTeamId).toBeUndefined();
    expect(find(reassigned, "Repair").task?.collaboratorTeamIds).toBeUndefined();
    expect((await readTaskList(scope))[0]?.owner).toBe(role.name);
    await expect(
      save(scope, {
        type: "task",
        action: "owner",
        id: task.id,
        teamId: other.id,
        roleId: role.id,
      }),
    ).rejects.toThrow("ambiguous");
    for (const change of [
      { parallelism: 3 },
      { maxSteps: 20 },
      { team: { ...other, nativeParallel: true } },
      { team: { ...other, workerLimit: 16 } },
      { team: { ...other, maxActiveTasks: 8 } },
      { teamScope: "global" as const },
      { delivery: { workflows: [], reviewFiles: ["spoof.mjs"] } },
      { consultation: true },
      { participants: run.participants.map((p) => ({ ...p, assignment: "Unapproved" })) },
    ])
      expect(taskTeamReady(data, { ...run, ...change }, data.revision, true)).toBe(false);
    await edit({ type: "removeTeam", teamId: other.id });
    expect((await readKnowledge(scope)).taskRoles).toEqual([role]);
    const stale = await readKnowledge(scope);
    expect(taskTeamReady(stale, run, stale.revision, true)).toBe(false);
  });

  it("replays a confirmed delivery after a lost response without changing acceptance or creating a second task", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const revision = (await readKnowledge(scope)).revision;
    const change = {
      type: "create",
      fields: { kind: "todo", title: "Ship", body: "Verify" },
      requestId: "4dcd3162-81f4-4f34-a923-cc7d53ad79fc",
      requireAcceptance: true,
    } as const;
    await expect(save(scope, change, "agent")).rejects.toThrow();
    const dispatch = () => writeKnowledge(scope, revision, change, "user");
    const [first, second] = await Promise.all([dispatch(), dispatch()]);
    expect(second.revision).toBe(first.revision);
    expect(second.entries).toMatchObject([
      { task: { requestId: change.requestId, acceptance: "user" } },
    ]);
    await expect(save(scope, { ...change, requireAcceptance: false })).rejects.toThrow(
      "already used",
    );
  });

  it("converts a temporary run in one write and refuses duplicate or agent-origin conversions", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const taskId = "f80f224d-341e-485f-b80c-ea06f9cb1fdf";
    const change = {
      type: "create",
      fields: { kind: "todo", title: "Follow up", threadId: ThreadId.make("initial") },
      fromTeamRun: { taskId, runId: "original" },
    } as const;
    await expect(save(scope, change, "agent")).rejects.toThrow("Only a user");
    const created = await save(scope, change);
    expect(created.entries).toMatchObject([{ id: taskId, task: { runs: [{ id: "original" }] } }]);
    await expect(save(scope, change)).rejects.toThrow("already assigned");
    expect(await readTaskList(scope)).toHaveLength(1);
  });

  it("protects global roles used in project teams and never persists global teams in project settings", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const { stateDir, projectId } = scope;
    const role = {
      id: "ce7ec10c-40d6-4baf-bfe5-2289b10c70c4",
      name: "QA",
      model: null,
      instructions: "Check",
      runtimeMode: "approval-required",
      concurrency: 1,
      skills: [],
      shortcuts: [],
      worktree: false,
      budget: null,
    } as const;
    const team = {
      id: "cf3a7792-c138-4443-bcc5-28f8b0fb38cc",
      name: "QA",
      description: "Checks",
      leadId: null,
      members: [{ roleId: role.id, assignment: "Test", required: true }],
      isDefault: false,
      strategy: "sequence",
      parallelism: 1,
      maxSteps: 2,
      nativeParallel: false,
    } as const;
    const saved = await writeAgentDirectory(stateDir, {
      scope: "global",
      revision: (await readAgentDirectory(stateDir)).revision,
      change: { type: "saveTeam", team, roles: [role] },
    });
    const created = await save(scope, {
      type: "create",
      fields: { kind: "todo", title: "Check" },
      ownerTeamId: team.id,
    });
    const taskId = find(created, "Check").id;
    const message = {
      id: "9200f300-5b7e-4c59-b71a-1066ee831df6",
      teamId: team.id,
      kind: "task",
      text: "Check this",
      taskId,
    } as const;
    await expect(save(scope, { type: "teamMessage", message }, "agent")).rejects.toThrow("denied");
    await save(scope, { type: "teamMessage", message });
    const other = { ...scope, projectId: ProjectId.make("project:second") };
    expect((await readKnowledge(other)).teamMessages).toBeUndefined();
    await expect(save(other, { type: "teamMessage", message })).rejects.toThrow("unavailable");
    const local = { ...team, id: "f80f224d-341e-485f-b80c-ea06f9cb1fdf" };
    await writeAgentDirectory(
      stateDir,
      {
        scope: "project",
        projectId,
        revision: (await readAgentDirectory(stateDir, scope)).revision,
        change: { type: "saveTeam", team: local },
      },
      scope,
    );
    const next = await writeAgentDirectory(stateDir, {
      scope: "global",
      revision: saved.revision,
      change: { type: "removeTeam", teamId: team.id },
    });
    expect((await readKnowledge(scope)).globalTeams).toBeUndefined();
    const orphaned = await readKnowledge(scope);
    expect(find(orphaned, "Check").task?.ownerTeamId).toBeUndefined();
    expect(orphaned.teamMessages).toMatchObject([message]);
    expect((await save(scope, { type: "delete", id: taskId })).teamMessages).toEqual([]);
    await expect(
      writeAgentDirectory(stateDir, {
        scope: "global",
        revision: next.revision,
        change: { type: "remove", roleId: role.id },
      }),
    ).rejects.toThrow("teams first");
  });

  it("allows ranked saved candidates but refuses unauthorized team instructions and models", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const primary = { instanceId: ProviderInstanceId.make("codex"), model: "primary" };
    const backup = { ...primary, model: "backup" };
    const role = {
      id: "ce7ec10c-40d6-4baf-bfe5-2289b10c70c4",
      name: "Developer",
      specialty: "engineer",
      model: primary,
      fallbacks: [backup],
      runtimeMode: "auto",
      concurrency: 1,
      budget: null,
      skills: "all",
      instructions: "Fix",
      worktree: false,
      shortcuts: [],
    } as const;
    const directory = await readAgentDirectory(scope.stateDir);
    await writeAgentDirectory(scope.stateDir, {
      revision: directory.revision,
      scope: "global",
      change: { type: "save", role },
    });
    const data = await save(scope, { type: "create", fields: { kind: "todo", title: "Repair" } });
    const member = {
      ...role,
      role: role.instructions,
      assignment: "Repair",
      model: backup,
      fallbacks: [primary],
    };
    const team: TaskTeamInput = {
      projectId: scope.projectId,
      taskId: find(data, "Repair").id,
      title: "Repair",
      brief: "Repair",
      mode: "sequence",
      lead: null,
      recipe: "quick",
      participants: [member],
    };
    const ready = (input: TaskTeamInput) => taskTeamReady(data, input, data.revision);
    expect(ready(team)).toBe(true);
    expect(ready({ ...team, experience: "trust me" })).toBe(false);
    expect(ready({ ...team, recipe: "standard" })).toBe(false);
    for (const patch of [
      { specialty: "reviewer" as const },
      { runtimeMode: "full-access" as const },
      { model: { ...primary, model: "expensive" } },
      { fallbacks: [{ ...primary, options: [{ id: "reasoning", value: "max" }] }] },
    ])
      expect(ready({ ...team, participants: [{ ...member, ...patch }] })).toBe(false);
  });

  it("only admits follow-through for a single authorized role on a live task", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const saved = await save(scope, { type: "create", fields: { kind: "todo", title: "Migrate" } });
    const role = {
      id: "e39ed39c-f925-49b3-929c-c8ba84159401",
      name: "Lead",
      instructions: "Migrate",
      runtimeMode: "approval-required",
      model: { instanceId: ProviderInstanceId.make("codex"), model: "pinned" },
      skills: [],
      worktree: false,
      concurrency: 1,
      budget: null,
      shortcuts: [],
    } as const;
    const data = { ...saved, taskRoles: [role] };
    const member = { ...role, role: role.instructions, assignment: "" };
    const team = {
      projectId: scope.projectId,
      title: "Migrate",
      taskId: find(data, "Migrate").id,
      brief: "Finish both batches",
      participants: [member],
      mode: "sequence",
      lead: null,
      followThrough: { maxTurns: 4 },
    } as const;
    expect(taskTeamReady(data, team, data.revision)).toBe(true);
    expect(taskTeamReady(data, { ...team, mode: "parallel" }, data.revision)).toBe(false);
    expect(taskTeamReady(data, { ...team, taskId: role.id }, data.revision, true)).toBe(false);
    expect(taskTeamReady(data, { ...team, maxSteps: 12 }, data.revision)).toBe(false);
    for (const change of [
      { budget: 10_000 },
      { runtimeMode: "full-access" as const },
      { model: null, instructions: "New scope" },
    ]) {
      expect(
        taskTeamReady({ ...data, taskRoles: [{ ...role, ...change }] }, team, data.revision),
      ).toBe(false);
    }
    const constrained = {
      ...data,
      entries: data.entries.map((item) => ({
        ...item,
        task: { budget: { softTokenLimit: 1000 } },
      })),
    };
    expect(taskTeamReady(constrained, team, constrained.revision)).toBe(false);
    expect(taskTeamReady(data, team, "stale")).toBe(false);
  });

  it("admits a supervised mixed-scope council but rejects duplicate models and fallback seats", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const data = await save(scope, { type: "create", fields: { kind: "todo", title: "Choose" } });
    const profile = (
      index: number,
      specialty: "orchestrator" | "oracle" | "reviewer",
      model: string,
    ) => ({
      id: `08cc5160-12a1-48ec-a4fc-6470285620f${index}`,
      name: specialty,
      specialty,
      model: { instanceId: ProviderInstanceId.make("codex"), model },
      runtimeMode: "approval-required" as const,
      role: specialty,
      instructions: specialty,
      assignment: "",
      concurrency: 1,
      skills: [] as const,
      worktree: false,
      budget: null,
      shortcuts: [],
    });
    const lead = profile(1, "orchestrator", "alpha");
    const first = profile(2, "oracle", "beta");
    for (const [model, backups, allowed] of [
      ["gamma", [], true],
      ["other/Beta", [], false],
      ["gamma", [first.model], false],
    ] as const) {
      const second = { ...profile(3, "reviewer", model), fallbacks: backups };
      const snapshot = { ...data, taskRoles: [second], globalTaskRoles: [first, lead] };
      const team: TaskTeamInput = {
        projectId: scope.projectId,
        taskId: find(data, "Choose").id,
        title: "Choose",
        brief: "Tradeoffs",
        mode: "parallel",
        lead,
        recipe: "council",
        participants: [first, second],
      };
      expect(taskTeamReady(snapshot, team, snapshot.revision)).toBe(allowed);
    }
  });

  it("links only verified team findings on acceptance and stops reusing modified decisions", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const fields = { kind: "todo", title: "Android runtime startup" } as const;
    const item = find(await save(scope, { type: "create", fields }), fields.title);
    const snapshot = await save(scope, {
      type: "task",
      id: item.id,
      action: "run",
      runId: "test",
      title: fields.title,
    });
    const report = {
      recipe: "standard",
      projectId: scope.projectId,
      taskId: item.id,
      lesson: "Android startup depends on the mounted runtime.",
      evidence: "Cold launch passed twice.",
      accepted: true,
    };
    const run: WorkflowRun = {
      runId: "test",
      workflow: "cox-task-team",
      version: 1,
      title: fields.title,
      status: "completed",
      result: `OK\nCOX_TEAM_RESULT:${JSON.stringify(report)}`,
      detail: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: item.createdAt,
      updatedAt: item.updatedAt,
      endedAt: item.updatedAt,
    };
    expect(reviewedTeamRun({ run, steps: [], references: [] })).toBeUndefined();
    const check = reviewedTeamRun({
      run,
      references: [],
      steps: [
        {
          name: "work-2",
          kind: "agent",
          status: "completed",
          attempts: 1,
          detail: null,
          threadId: "verification",
          environmentId: null,
          result: { ...report, verdict: "pass" },
          said: null,
          startedAt: item.createdAt,
          endedAt: item.updatedAt,
        },
      ],
    });
    await writeKnowledge(
      scope,
      snapshot.revision,
      {
        type: "update",
        id: item.id,
        fields: { ...fields, done: true },
      },
      "user",
      check,
    );
    const data = await readKnowledge(scope);
    const doc = data.entries.find((entry) => entry.kind === "decision");
    if (!doc) throw new Error("No verified decision");
    expect(find(data, fields.title).task?.documentIds).toEqual([doc.id]);
    const next: TaskTeamInput = {
      projectId: scope.projectId,
      taskId: "next",
      title: "Android cold launch",
      brief: "runtime",
      recipe: "standard",
      mode: "sequence",
      participants: [],
      lead: null,
    };
    expect(teamExperience(data, next)).toContain(report.lesson);
    expect(teamExperience(data, { ...next, title: "Logging", brief: "audit" })).toBe("");
    const edited = await save(scope, {
      type: "update",
      id: doc.id,
      fields: { kind: "decision", title: doc.title, body: "Android runtime works differently." },
    });
    expect(teamExperience(edited, next)).toBe("");
  });

  it("keeps a live skill selection distinct from a pinned list across reloads and team starts", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const role = {
      id: "9c7dc24c-190a-45dc-bb54-02e41b6b3c80",
      name: "Developer",
      instructions: "Implement changes",
      model: null,
      skills: "all",
      runtimeMode: "approval-required",
      worktree: false,
      concurrency: 1,
      budget: null,
      shortcuts: [],
    } as const;
    const directory = await readAgentDirectory(scope.stateDir);
    await writeAgentDirectory(scope.stateDir, {
      revision: directory.revision,
      scope: "global",
      change: { type: "save", role },
    });
    const task = find(
      await save(scope, { type: "create", fields: { kind: "todo", title: "Fix" } }),
      "Fix",
    );
    const data = await readKnowledge(scope);
    expect(data.globalTaskRoles).toEqual([role]);
    const member = {
      ...role,
      role: role.instructions,
      assignment: "",
      model: { instanceId: ProviderInstanceId.make("codex"), model: "alpha" },
    };
    const team = {
      projectId: scope.projectId,
      taskId: task.id,
      title: task.title,
      brief: task.title,
      mode: "parallel",
      participants: [member],
      lead: null,
    } as const;
    expect(taskTeamReady(data, team, data.revision)).toBe(true);
    for (const skills of [[], ["all"], ["a", "l", "l"]]) {
      expect(
        taskTeamReady(data, { ...team, participants: [{ ...member, skills }] }, data.revision),
      ).toBe(false);
    }
  });
  it("keeps private notes and one-off requests separate from ownership and completion", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const fields = {
      kind: "todo",
      title: "Review layout",
      threadId: ThreadId.make("main"),
    } as const;
    const { id } = find(await save(scope, { type: "create", fields }), fields.title);
    const key = { type: "task", id } as const;
    const note = { ...key, action: "note", text: "@Reviewer wait for evidence" } as const;
    await expect(save(scope, note, "agent")).rejects.toThrow();
    await save(scope, note);
    const request = { agent: "Reviewer", text: "Check sizes only" };
    const turn = {
      ...key,
      action: "assign",
      threadId: ThreadId.make("review"),
      messageId: "m",
      fromId: null,
      request,
    } as const;
    await save(scope, turn);
    await save(scope, turn);
    const item = find(await readKnowledge(scope), fields.title);
    expect(item).toMatchObject({ threadId: fields.threadId, done: false });
    expect(item.task?.notes).toMatchObject([{ text: note.text }]);
    expect(item.task?.executions).toMatchObject([{ request, messageId: "m" }]);
    expect(item.task?.executions).toHaveLength(1);
    await save(scope, { type: "create", fields: { kind: "note", title: "Private document" } });
    expect(await readTaskList(scope)).toEqual([
      {
        id,
        title: fields.title,
        done: false,
        priority: "normal",
        plan: null,
        blocked: false,
        task: { executions: [{ threadId: turn.threadId, messageId: "m" }] },
      },
    ]);
  });
  it("denies every task action to the agent while the user keeps control", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const fields = { kind: "todo", title: "Guard" } as const;
    const { id } = find(await save(scope, { type: "create", fields }), "Guard");
    const key = { id, type: "task" } as const;
    for (const change of [
      { ...key, action: "acceptance", enabled: true },
      { ...key, action: "submit" },
      { ...key, action: "approve" },
      { ...key, action: "reopen" },
      { ...key, action: "reject", reason: "Agent reason" },
      { ...key, action: "budget", limit: 100 },
      { ...key, action: "references", links: [{ kind: "workflowRun", id: "run:one" }] },
      {
        ...key,
        action: "assign",
        threadId: ThreadId.make("thread:guard"),
        messageId: "turn:1",
        fromId: null,
      },
      {
        ...key,
        action: "unassign",
        threadId: ThreadId.make("thread:guard"),
        messageId: "turn:1",
      },
    ] satisfies KnowledgeChange[])
      await expect(save(scope, change, "agent")).rejects.toThrow(
        /Agent project knowledge access denied/,
      );
    await save(scope, { ...key, action: "acceptance", enabled: true });
    await expect(
      save(scope, { type: "update", id, fields: { ...fields, done: true } }, "agent"),
    ).rejects.toThrow(/explicit review decision/);
    await expect(save(scope, { type: "delete", id }, "agent")).rejects.toThrow(/Only the user/);
    const done = await save(scope, { ...key, action: "submit" });
    expect(find(done, "Guard").task?.submittedAt).toBeTruthy();
  });

  it("blocks completion, submission and approval while dependencies are unfinished", async ({
    onTestFinished,
  }) => {
    const { scope } = await fixture(onTestFinished);
    const plan = await save(scope, { type: "create", fields: { kind: "plan", title: "Chain" } });
    const planId = find(plan, "Chain").id;
    const first = find(
      await save(scope, { type: "create", fields: { kind: "todo", title: "First", planId } }),
      "First",
    ).id;
    const second = find(
      await save(scope, {
        type: "create",
        fields: { kind: "todo", title: "Second", planId, dependsOn: [first] },
      }),
      "Second",
    ).id;
    const key = { id: second, type: "task" } as const;
    await save(scope, { ...key, action: "acceptance", enabled: true });
    await expect(save(scope, { ...key, action: "submit" })).rejects.toThrow(
      /Complete dependencies/,
    );
    await expect(
      save(scope, {
        type: "update",
        id: second,
        fields: { kind: "todo", title: "Second", done: true },
      }),
    ).rejects.toThrow(/explicit review decision/);
    await save(scope, { ...key, action: "acceptance", enabled: false });
    await expect(
      save(scope, {
        type: "update",
        id: second,
        fields: { kind: "todo", title: "Second", done: true },
      }),
    ).rejects.toThrow(/Complete dependencies first/);
    await expect(
      save(
        scope,
        { type: "update", id: second, fields: { kind: "todo", title: "Second", done: true } },
        "agent",
      ),
    ).rejects.toThrow(/Complete dependencies first/);
    await save(scope, {
      type: "update",
      id: first,
      fields: { kind: "todo", title: "First", done: true },
    });
    await save(scope, { ...key, action: "acceptance", enabled: true });
    const submitted = await save(scope, { ...key, action: "submit" });
    expect(find(submitted, "Second").task?.submittedAt).toBeTruthy();
    const approved = await save(scope, { ...key, action: "approve" });
    expect(find(approved, "Second").done).toBe(true);
    expect(find(approved, "Second").task?.submittedAt).toBeUndefined();
  });

  it("transfers turn ownership atomically with an audited release", async ({ onTestFinished }) => {
    const { scope } = await fixture(onTestFinished);
    const a = find(
      await save(scope, { type: "create", fields: { kind: "todo", title: "A" } }),
      "A",
    );
    const b = find(
      await save(scope, { type: "create", fields: { kind: "todo", title: "B" } }),
      "B",
    );
    const threadId = ThreadId.make("thread:turn");
    const turn = { threadId, messageId: "turn:1" };
    await save(scope, { type: "task", id: a.id, action: "assign", ...turn, fromId: null });
    await expect(
      save(scope, { type: "task", id: b.id, action: "assign", ...turn, fromId: null }),
    ).rejects.toThrow(/assignment changed/);
    const moved = await save(scope, {
      type: "task",
      id: b.id,
      action: "assign",
      ...turn,
      fromId: a.id,
    });
    expect(find(moved, "A").task?.executions).toEqual([]);
    expect(find(moved, "B").task?.executions).toEqual([turn]);
    expect(find(moved, "A").task?.history?.at(-1)?.action).toBe("unassign");
    expect(find(moved, "B").task?.history?.at(-1)?.action).toBe("assign");
    await expect(
      save(scope, { type: "task", id: a.id, action: "unassign", ...turn }),
    ).rejects.toThrow(/assignment changed/);
    const before = await readKnowledge(scope);
    const raced = await Promise.allSettled([
      writeKnowledge(
        scope,
        before.revision,
        { type: "task", id: a.id, action: "assign", ...turn, fromId: null },
        "user",
      ),
      writeKnowledge(
        scope,
        before.revision,
        { type: "create", fields: { kind: "note", title: "Race" } },
        "user",
      ),
    ]);
    expect(raced.map((item) => item.status).sort()).toEqual(["fulfilled", "rejected"]);
    const after = await readKnowledge(scope);
    expect(after.entries.map((entry) => entry.title)).toContain("Race");
    expect(find(after, "B").task?.executions).toEqual([turn]);
  });
});
