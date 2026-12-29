import { scheduleLabel } from "./ScheduledTasksSettings";
import {
  EnvironmentId,
  ProjectId,
  DEFAULT_SERVER_SETTINGS,
  type ServerConfig,
  ProviderInstanceId,
  ScheduledTaskId,
  type ScheduledTask,
  ThreadId,
} from "@t3tools/contracts";
import { cannotInheritWebhookSettings } from "@t3tools/client-runtime/scheduled-task-webhook";
import { describe, expect, it } from "vite-plus/test";

import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { resolveSettingsScope, type SettingsScopeSearch } from "./settingsScope";

import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { makeThreadFixture } from "../../test-fixtures";
import {
  defaultScheduledTaskProjectId,
  matchesScheduledTaskScope,
  scheduleFromDraft,
  taskToDraft,
  changeDraftProject,
  moveDraftToThread,
  rebaseTaskDraft,
  scheduledTaskDestinationThreads,
  unbindDraftFromThread,
} from "./scheduledTasksSettings.logic";

const laptopId = EnvironmentId.make("laptop");
const serverId = EnvironmentId.make("server");
const environments = [
  { environmentId: laptopId, label: "Laptop" },
  { environmentId: serverId, label: "Server" },
];

function member(id: string, environmentId: EnvironmentId): SidebarProjectGroupMember {
  return {
    id: ProjectId.make(id),
    environmentId,
    title: "Cox",
    workspaceRoot: `/repos/${id}`,
    physicalProjectKey: `${environmentId}:/repos/${id}`,
    environmentLabel:
      environments.find((environment) => environment.environmentId === environmentId)?.label ??
      null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-09-07T00:00:00.000Z",
    updatedAt: "2026-09-07T00:00:00.000Z",
  };
}

const first = member("first", laptopId);
const second = member("second", laptopId);
const third = member("third", serverId);
const other = member("other", serverId);

function group(
  projectKey: string,
  members: readonly SidebarProjectGroupMember[],
): SidebarProjectSnapshot {
  return {
    ...members[0]!,
    projectKey,
    displayName: projectKey,
    memberProjects: members,
    memberProjectRefs: members.map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
    })),
    groupedProjectCount: members.length,
    environmentPresence: "mixed",
    allRemoteMembersAreDesktopLocal: false,
    allRemoteMembersAreWsl: false,
    remoteEnvironmentLabels: [],
    pinned: false,
    archived: false,
  };
}

const sameIdElsewhere = member("first", serverId);
const groups = [group("t3code", [first, second, third]), group("other", [other, sameIdElsewhere])];
const tasks = [first, second, third, other, sameIdElsewhere].map((project, index) => ({
  id: `task-${index}`,
  environmentId: project.environmentId,
  projectId: project.id,
}));

describe("scheduled task settings scope", () => {
  it.each<{ search: SettingsScopeSearch; expected: string[] }>([
    { search: {}, expected: ["task-0", "task-1", "task-2", "task-3", "task-4"] },
    { search: { machine: laptopId }, expected: ["task-0", "task-1"] },
    { search: { project: "t3code" }, expected: ["task-0", "task-1", "task-2"] },
    { search: { project: "t3code", machine: serverId }, expected: ["task-2"] },
    { search: { project: "t3code", checkout: second.physicalProjectKey }, expected: ["task-1"] },
    { search: { project: "missing" }, expected: [] },
    { search: { machine: "removed" }, expected: [] },
    { search: { project: "t3code", checkout: "removed" }, expected: [] },
    { search: { project: "other", machine: laptopId }, expected: [] },
  ])("lists only matching tasks for $search", ({ search, expected }) => {
    const scope = resolveSettingsScope(search, groups, environments);
    expect(
      tasks
        .filter((task) => matchesScheduledTaskScope(scope, task.environmentId, task.projectId))
        .map((task) => task.id),
    ).toEqual(expected);
  });

  it("defaults a new task to a pinned open project, and to an archived one only when scoped to it", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const project = (id: string, pinnedAt: string | null, archivedAt: string | null) => ({
      id: ProjectId.make(id),
      pinnedAt,
      archivedAt,
    });
    const all = resolveSettingsScope({}, groups, environments);
    const scoped = resolveSettingsScope({ project: "t3code" }, groups, environments);
    expect(
      defaultScheduledTaskProjectId([project("a", null, null), project("b", at, null)], all),
    ).toBe("b");
    expect(defaultScheduledTaskProjectId([project("x", null, at)], all)).toBe("");
    expect(defaultScheduledTaskProjectId([project("x", null, at)], scoped)).toBe("x");
  });

  it("keeps tasks with removed projects manageable at environment scope", () => {
    const removedProject = ProjectId.make("removed");
    expect(
      matchesScheduledTaskScope(
        resolveSettingsScope({}, groups, environments),
        laptopId,
        removedProject,
      ),
    ).toBe(true);
    expect(
      matchesScheduledTaskScope(
        resolveSettingsScope({ project: "t3code" }, groups, environments),
        laptopId,
        removedProject,
      ),
    ).toBe(false);
  });
});

const legacyTask: ScheduledTask = {
  id: ScheduledTaskId.make("legacy-task"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId: ProjectId.make("project"),
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "worktree", baseRef: "release" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

describe("editing scheduled task branch settings", () => {
  it("clears the previous project base branch and checkout when changing projects", () => {
    const worktree = taskToDraft(legacyTask);
    expect(changeDraftProject(worktree, legacyTask.projectId)).toBe(worktree);
    expect(changeDraftProject(worktree, "other")).toMatchObject({
      projectId: "other",
      workspaceMode: "worktree",
      baseRef: "",
    });
    const checkout = taskToDraft({
      ...legacyTask,
      workspaceStrategy: { type: "existing_worktree", worktreePath: "/work/project" },
    });
    expect(changeDraftProject(checkout, "other").existingWorktreePath).toBe("");
  });

  it("keeps an omitted origin flag on the local base branch", () => {
    const draft = taskToDraft(legacyTask);
    expect(draft.baseRef).toBe("release");
    expect(draft.startFromOrigin).toBe(false);
  });
});

describe("one-shot scheduled tasks", () => {
  it("round-trips the run time and rejects an empty one", () => {
    const runAt = "2026-09-07T09:30:00.000Z";
    const draft = taskToDraft({ ...legacyTask, schedule: { type: "once", runAt } });
    expect(draft.scheduleMode).toBe("once");
    expect(scheduleFromDraft(draft)).toEqual({ type: "once", runAt });
    expect(scheduleFromDraft({ ...draft, runAtLocal: "" })).toBeNull();
  });
});

describe("webhook scheduled tasks", () => {
  const signature = { header: "x-signature", encoding: "base64", prefix: "" } as const;
  const webhookTask: ScheduledTask = {
    ...legacyTask,
    schedule: { type: "webhook", signature },
    webhook: { path: "/api/hooks/legacy-task/token", url: null, hasSecret: true },
  };

  it("round-trips dedupe settings, clears them, and rejects invalid windows", () => {
    const dedupe = {
      replayKey: "{{headers.delivery-id}}",
      coalesceKey: "{{body.id}}",
      coalesceWindowSeconds: 10,
    };
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature: null, dedupe },
    });
    expect(draft).toMatchObject({ ...dedupe, coalesceWindowSeconds: "10" });
    expect(scheduleFromDraft(draft)).not.toHaveProperty("dedupe");
    expect(
      scheduleFromDraft({
        ...draft,
        replayKey: " \n ",
        coalesceKey: " \t ",
        coalesceWindowSeconds: "",
      }),
    ).toMatchObject({ dedupe: {} });
    expect(
      scheduleFromDraft({
        ...draft,
        replayKey: `  ${dedupe.replayKey}  `,
        coalesceKey: `\t${dedupe.coalesceKey}\n`,
      }),
    ).toMatchObject({ dedupe });
    expect(
      scheduleFromDraft({ ...draft, replayKey: "", coalesceKey: "", coalesceWindowSeconds: "" }),
    ).toMatchObject({ dedupe: {} });
    expect(scheduleFromDraft({ ...draft, coalesceWindowSeconds: "" })).toMatchObject({
      dedupe: { replayKey: dedupe.replayKey, coalesceKey: dedupe.coalesceKey },
    });
    for (const coalesceWindowSeconds of ["9", "3601", "1.5", "abc"]) {
      expect(scheduleFromDraft({ ...draft, coalesceWindowSeconds })).toBeNull();
    }
  });

  it("keeps a stored secret when the secret field is left blank", () => {
    const draft = taskToDraft(webhookTask);
    expect(draft.scheduleMode).toBe("webhook");
    expect(draft.signatureSecret).toBe("");
    expect(scheduleFromDraft(draft)).toEqual({
      type: "webhook",
      signature,
      maxDeliveryAgeMinutes: null,
    });
    expect(scheduleFromDraft({ ...draft, signatureSecret: " new " })).toEqual({
      type: "webhook",
      signature: { ...signature, secret: "new" },
      maxDeliveryAgeMinutes: null,
    });
  });

  it("round-trips the max age, treats blank as no limit, and rejects an invalid limit", () => {
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature: null, maxDeliveryAgeMinutes: 90 },
    });
    expect(draft.maxDeliveryAgeMinutes).toBe("90");
    expect(scheduleFromDraft(draft)).toMatchObject({ maxDeliveryAgeMinutes: 90 });
    for (const blank of ["", "  "]) {
      expect(scheduleFromDraft({ ...draft, maxDeliveryAgeMinutes: blank })).toMatchObject({
        maxDeliveryAgeMinutes: null,
      });
    }
    for (const invalid of ["0", "-5", "1.5", "abc", "1441"]) {
      expect(scheduleFromDraft({ ...draft, maxDeliveryAgeMinutes: invalid })).toBeNull();
    }
  });

  it("omits untouched dedupe settings when renaming a webhook", () => {
    const dedupe = {
      replayKey: "{{headers.delivery-id}}",
      coalesceKey: "{{body.id}}",
      coalesceWindowSeconds: 120,
    };
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature, dedupe },
    });
    expect(scheduleFromDraft({ ...draft, title: "Renamed" })).toStrictEqual({
      type: "webhook",
      signature,
      maxDeliveryAgeMinutes: null,
    });
    expect(scheduleFromDraft({ ...draft, coalesceWindowSeconds: "240" })).toMatchObject({
      dedupe: { ...dedupe, coalesceWindowSeconds: 240 },
    });
    expect(
      scheduleFromDraft({ ...draft, replayKey: "", coalesceKey: "", coalesceWindowSeconds: "" }),
    ).toStrictEqual({ type: "webhook", signature, maxDeliveryAgeMinutes: null, dedupe: {} });
  });

  it("sends filters only when the form changed them", () => {
    const filters = [
      { path: "headers.x-github-event", op: "equals", value: "pull_request" },
      { path: "body.action", op: "in", value: ["opened", "reopened"] },
    ] as const;
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature, filters },
    });
    expect(draft.filters.map((filter) => filter.op)).toEqual(["equals", "in"]);
    // A title-only save leaves the key out, so the server keeps whatever is stored now.
    expect(scheduleFromDraft({ ...draft, title: "Renamed" })).not.toHaveProperty("filters");
    expect(scheduleFromDraft({ ...draft, filters: draft.filters.slice(0, 1) })).toMatchObject({
      filters: filters.slice(0, 1),
    });
    // Removing every row is a change, so it clears the stored filters.
    expect(scheduleFromDraft({ ...draft, filters: [] })).toMatchObject({ filters: [] });
    expect(
      scheduleFromDraft({
        ...draft,
        filters: [{ id: "f1", path: "body.action", op: "in", value: " , " }],
      }),
    ).toBeNull();
  });

  it("keeps untouched legacy filter paths when editing other fields, but rejects submitting them", () => {
    const draft = taskToDraft({
      ...webhookTask,
      schedule: {
        type: "webhook",
        signature,
        filters: [{ path: "body.action.", op: "exists" }],
      },
    });
    expect(scheduleFromDraft({ ...draft, title: "Renamed" })).not.toHaveProperty("filters");
    expect(scheduleFromDraft({ ...draft, title: "Renamed" }, true)).toBeNull();
    expect(
      scheduleFromDraft({
        ...draft,
        filters: [...draft.filters, { id: "f2", path: "body.repo", op: "exists", value: "" }],
      }),
    ).toBeNull();
    expect(scheduleFromDraft({ ...draft, filters: [] })).toMatchObject({ filters: [] });
  });

  it("saves the webhook settings the form shows after the schedule type changed elsewhere", () => {
    const filters = [{ path: "body.action", op: "equals", value: "opened" }] as const;
    const dedupe = { replayKey: "{{headers.delivery-id}}" };
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature, filters, dedupe },
    });
    expect(cannotInheritWebhookSettings("webhook", "webhook")).toBe(false);
    expect(cannotInheritWebhookSettings("webhook", undefined)).toBe(false);
    expect(cannotInheritWebhookSettings("webhook", "interval")).toBe(true);
    expect(cannotInheritWebhookSettings("interval", "webhook")).toBe(true);
    expect(scheduleFromDraft(draft, false)).not.toHaveProperty("filters");
    expect(scheduleFromDraft(draft, true)).toMatchObject({ filters, dedupe });
  });
});

describe("scheduled task model defaults", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const projectId = ProjectId.make("project");
  const environmentSelection = {
    instanceId,
    model: "environment-model",
    options: [{ id: "reasoning", value: "high" }],
  };
  const projectSelection = { instanceId, model: "project-model" };
  const config = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      defaultModelSelection: environmentSelection,
      providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
    },
    providers: [
      {
        instanceId,
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        models: [
          { slug: "first-model", name: "First", isCustom: false, capabilities: null },
          {
            slug: "catalog-default",
            name: "Default",
            isDefault: true,
            isCustom: false,
            capabilities: null,
          },
          { slug: "environment-model", name: "Environment", isCustom: false, capabilities: null },
          { slug: "project-model", name: "Project", isCustom: false, capabilities: null },
        ],
      },
    ],
  } as unknown as ServerConfig;
  const resolve = (
    value: ServerConfig,
    project: { id: typeof projectId; defaultModelSelection?: typeof projectSelection } | null,
  ) => scheduledTaskDefaultModel({ settings: value.settings, providers: value.providers }, project);
  it("uses the advertised default instead of catalog order when no default is configured", () => {
    expect(
      resolve({ ...config, settings: { ...config.settings, defaultModelSelection: null } }, null),
    ).toEqual({ instanceId, model: "catalog-default" });
  });
  it("falls back to the environment default when the project provider is unavailable", () => {
    expect(
      resolve(config, {
        id: projectId,
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("unavailable"),
          model: "missing",
        },
      }),
    ).toEqual(environmentSelection);
  });
});

describe("scheduled task destination", () => {
  it("lists only matching, unarchived main threads in this environment and project", () => {
    const projectId = ProjectId.make("project");
    const thread = (id: string, title: string) =>
      makeThreadFixture({ id: ThreadId.make(id), environmentId: laptopId, projectId, title });
    const older = {
      ...thread("older", "Review old issues"),
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const newer = {
      ...thread("newer", "Review recent issues"),
      updatedAt: "2026-02-01T00:00:00.000Z",
    };
    const target = {
      environmentId: laptopId,
      projectId,
      currentThreadId: ThreadId.make("current"),
      query: "  REVIEW  ",
    };
    const candidates = [
      older,
      newer,
      thread("current", "Review current"),
      { ...thread("archived", "Review archived"), archivedAt: "2026-01-01T00:00:00.000Z" },
      { ...thread("other-project", "Review other project"), projectId: ProjectId.make("other") },
      { ...thread("other-environment", "Review other environment"), environmentId: serverId },
      { ...thread("side-chat", "Review side chat"), lineage: { ...newer.lineage, sideChat: true } },
      thread("unmatched", "Check progress"),
    ];
    expect(scheduledTaskDestinationThreads(candidates, target).map((row) => row.id)).toEqual([
      newer.id,
      older.id,
    ]);
  });
  it("unbinds a root-bound task into a worktree without losing schedule or model settings", () => {
    const original = taskToDraft({
      ...legacyTask,
      threadId: ThreadId.make("thread:bound"),
      workspaceStrategy: { type: "root" },
    });
    expect(unbindDraftFromThread(original)).toEqual({
      ...original,
      threadId: "",
      workspaceMode: "worktree",
      startFromOrigin: true,
    });
    expect(unbindDraftFromThread({ ...original, threadId: "" })).toEqual({
      ...original,
      threadId: "",
    });
  });

  it("moves to another thread while keeping fresh-session mode and clears binding on project changes", () => {
    const original = { ...taskToDraft(legacyTask), threadMode: "fresh_session" as const };
    const target = {
      id: ThreadId.make("thread:destination"),
      projectId: ProjectId.make("project:destination"),
    };
    const moved = moveDraftToThread(original, target);
    expect(moved).toEqual({ ...original, threadId: target.id, projectId: target.projectId });
    expect(moveDraftToThread({ ...original, threadMode: "new_thread" }, target).threadMode).toBe(
      "continue",
    );
    expect(changeDraftProject(moved, target.projectId)).toBe(moved);
    expect(changeDraftProject(moved, "other-project")).toMatchObject({
      threadId: "",
      projectId: "other-project",
      threadMode: "fresh_session",
    });
  });
});

it("rejects dedupe templates without a request placeholder", () => {
  const draft = taskToDraft({ ...legacyTask, schedule: { type: "webhook", signature: null } });
  expect(scheduleFromDraft({ ...draft, replayKey: "literal" })).toBeNull();
  expect(scheduleFromDraft({ ...draft, coalesceKey: "{{body.bad" })).toBeNull();
});

it.each(["12-hour", "24-hour"] as const)(
  "uses %s clocks for fixed and once schedules",
  (timestampFormat) => {
    const hour12 = timestampFormat === "12-hour";
    const clock = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12,
      timeZone: "UTC",
    });
    expect(
      scheduleLabel({ type: "fixed_time", timeOfDay: "16:31" }, timestampFormat, "Etc/UTC"),
    ).toContain(clock.format(Date.UTC(2000, 0, 1, 16, 31)));
    const runAt = "2026-01-02T16:31:00.000Z";
    const dateTime = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      hour12,
    });
    expect(scheduleLabel({ type: "once", runAt }, timestampFormat)).toContain(
      dateTime.format(new Date(runAt)),
    );
  },
);
it("rebases live task edits while keeping the user's title change", () => {
  const original = taskToDraft({
    ...legacyTask,
    title: "Old title",
    prompt: "Old prompt",
    enabled: true,
  });
  const rebased = rebaseTaskDraft(
    {
      base: original,
      draft: { ...original, title: "New title" },
    },
    {
      ...legacyTask,
      title: "Old title",
      prompt: "Prompt from another client",
      enabled: false,
      updatedAt: "2026-09-18T00:00:00.000Z",
    },
  );
  expect(rebased.draft.title).toBe("New title");
  expect(rebased.draft.prompt).toBe("Prompt from another client");
  expect(rebased.draft.enabled).toBe(false);
});

it("labels the weekdays a schedule runs on, whatever order or repeats it stores", () => {
  const label = (weekdays: Array<number>) =>
    scheduleLabel({ type: "fixed_time", timeOfDay: "09:00", weekdays }, "24-hour");
  const at = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(Date.UTC(2000, 0, 1, 9, 0));
  expect(label([1, 1, 2, 3, 4])).toBe(`Mon, Tue, Wed, Thu at ${at}`);
  expect(label([0, 1, 2, 3, 4, 5, 6])).toBe(`Daily at ${at}`);
  expect(label([5, 1, 3])).toBe(`Mon, Wed, Fri at ${at}`);
});
