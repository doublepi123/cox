import {
  TASK_TEAM_WORKFLOW,
  type KnowledgeChange,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  type WorkflowRunDetail,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { CODEX_PROVIDER } from "../../../test/fakeEnvironment";
import {
  answerRpc,
  ENVIRONMENT_ID,
  openWorkflowApp,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/workflowApp";
import { setLanguagePreference } from "../../i18n";

const at = "2026-01-01T00:00:00Z";
const taskId = "7ae88eca-fb84-438c-9f56-50739a06fea8";
const runId = "delivery-run";

function taskSnapshot(task: NonNullable<KnowledgeEntry["task"]>): KnowledgeSnapshot {
  return {
    revision: "a",
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    entries: [
      {
        id: taskId,
        title: "Fix compact layout",
        body: "Check the delivery on a phone.",
        kind: "todo",
        done: false,
        author: "user",
        source: null,
        category: "",
        priority: "normal",
        createdAt: at,
        updatedAt: at,
        planId: null,
        threadId: null,
        dependsOn: [],
        comments: [],
        personal: false,
        shared: false,
        task,
      },
    ],
  };
}

const roleId = "e956b6e6-33a2-476b-9956-5de8e4418d0a";
function ownerSnapshot(): KnowledgeSnapshot {
  return {
    ...taskSnapshot({ ownerId: roleId }),
    taskRoles: [
      {
        id: roleId,
        name: "Owner",
        specialty: "orchestrator",
        model: null,
        instructions: "Check",
        runtimeMode: "approval-required",
        worktree: false,
        concurrency: 1,
        budget: null,
        skills: [],
        shortcuts: [],
      },
    ],
  };
}

it.each(["existing", "new"])(
  "starts one bounded delivery from the %s task form",
  async (source) => {
    setLanguagePreference("en");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    const saved = ownerSnapshot();
    const create = source === "new";
    let data: KnowledgeSnapshot = create ? { ...saved, entries: [] } : saved;
    const changes: KnowledgeChange[] = [];
    const calls: unknown[] = [];
    using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
    using _write = answerRpc(
      WS_METHODS.projectsKnowledgeWrite,
      ({ change }: { change: KnowledgeChange }) => {
        changes.push(change);
        if (change.type === "create") {
          data = {
            ...saved,
            revision: "created",
            entries: [
              {
                ...saved.entries[0]!,
                title: change.fields.title,
                body: change.fields.body ?? "",
                task: {
                  ownerId: roleId,
                  acceptance: "user",
                  ...(change.requestId ? { requestId: change.requestId } : {}),
                },
              },
            ],
          };
        }
        return Effect.succeed(data);
      },
    );
    await using _app = await openWorkflowApp({
      route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}${create ? "" : `&task=${taskId}`}`,
      providers: [CODEX_PROVIDER],
      width: 390,
      height: 844,
      studio: (input) => {
        if (input.action !== "taskTeam") return {};
        calls.push(input);
        return { runId };
      },
    });
    const label = create ? "New task" : "Start task";
    await page.getByRole("button", { name: label, exact: true }).click();
    const form = page.getByRole("dialog", { name: label, exact: true });
    if (create) {
      await form.getByRole("textbox", { name: "Description" }).fill("Check all batches");
      await form.getByRole("combobox", { name: "Task owner" }).selectOptions(roleId);
    }
    await expect
      .element(form.getByRole("button", { name: create ? "Create and run" : "Start task" }))
      .toBeDisabled();
    await form.getByRole("combobox", { name: "Responsibility" }).selectOptions("follow");
    await form.getByRole("combobox", { name: "Maximum turns" }).selectOptions("4");
    expect(calls).toHaveLength(0);
    await form.getByRole("button", { name: "Start follow-through" }).click();
    await expect.poll(() => calls.length).toBe(1);
    expect(calls).toMatchObject([
      {
        revision: create ? "created" : "a",
        team: {
          taskId,
          brief: create ? "Check all batches" : saved.entries[0]!.body,
          participants: [{ id: roleId, runtimeMode: "approval-required" }],
          followThrough: { maxTurns: 4 },
        },
      },
    ]);
    expect(changes.filter((c) => c.type === "create")).toHaveLength(create ? 1 : 0);
    if (create) expect(changes[0]).toMatchObject({ ownerId: roleId, requireAcceptance: true });
  },
);

it("requires explicit follow-through consent and keeps the key after a lost reply", async () => {
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const data = ownerSnapshot();
  const calls: Array<{ key: string; team: unknown }> = [];
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  await using app = await openWorkflowApp({
    route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}&task=${taskId}`,
    providers: [CODEX_PROVIDER],
    width: 390,
    height: 844,
    studio: (input) => {
      if (input.action !== "taskTeam") return {};
      calls.push(input);
      if (calls.length === 1) throw new Error("Response lost");
      return { runId };
    },
  });
  const button = (name: string) => app.screen.getByRole("button", { name, exact: true });
  await button("@Owner").click();
  await page.getByRole("textbox", { name: "Task message" }).fill("Complete all batches");
  await expect.element(button("Preview")).toBeDisabled();
  await page.getByRole("combobox", { name: "Responsibility" }).selectOptions("follow");
  await button("Preview").click();
  await page.getByRole("combobox", { name: "Maximum turns" }).selectOptions("4");
  expect(button("Send request").query()).toBeNull();
  expect(calls).toHaveLength(0);
  await button("Preview").click();
  await button("Send request").click();
  await expect.element(page.getByText(/Response lost/)).toBeVisible();
  await button("Send request").click();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[1]?.team).toMatchObject({
    taskId,
    mode: "sequence",
    lead: null,
    followThrough: { maxTurns: 4 },
    participants: [{ id: roleId, runtimeMode: "approval-required" }],
  });
  expect(JSON.stringify(calls[1]?.team)).toContain("Complete all batches");
  expect(JSON.stringify(calls[1]?.team)).toContain("Check the delivery on a phone.");
});

it("shows role delivery progress and workflow questions on phone and desktop", async () => {
  setLanguagePreference("en");
  const engineer = {
    ...threadWithHistory("engineer", 1),
    title: "Mobile engineer · Fix compact layout",
  };
  const detail: WorkflowRunDetail = {
    run: {
      runId,
      workflow: TASK_TEAM_WORKFLOW,
      version: 1,
      title: "Delivery · Fix compact layout",
      status: "running",
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: at,
      updatedAt: at,
      endedAt: null,
    },
    steps: [
      {
        name: "work-1",
        kind: "agent",
        status: "completed",
        attempts: 1,
        detail: null,
        threadId: engineer.id,
        environmentId: null,
        messageId: "engineer-user-0",
        result: "Checked the compact layout.",
        said: null,
        startedAt: at,
        endedAt: at,
      },
      {
        name: "work-2",
        kind: "agent",
        status: "running",
        attempts: 1,
        detail: null,
        threadId: "missing-reviewer",
        environmentId: null,
        result: null,
        said: null,
        startedAt: at,
        endedAt: null,
      },
      {
        name: "capacity",
        kind: "queue",
        status: "running",
        attempts: 1,
        detail: null,
        threadId: null,
        environmentId: null,
        result: null,
        said: null,
        ahead: 2,
        startedAt: at,
        endedAt: null,
      },
    ],
    questions: [
      {
        runId,
        name: "layout-question",
        request: { title: "Use the compact layout for the final pass?" },
        askedAt: at,
        thread: { threadId: engineer.id, environmentId: null },
      },
    ],
    references: [],
    children: [
      {
        runId: "linked-workflow",
        workflow: "project-check",
        version: 1,
        title: "Project check",
        status: "paused",
        detail: "Check the baseline",
        result: null,
        pauses: 1,
        retired: false,
        resumesAt: null,
        parentRunId: runId,
        parentStep: "ordered-workflow",
        startedAt: at,
        updatedAt: at,
        endedAt: null,
      },
    ],
  };
  const data: KnowledgeSnapshot = {
    revision: "a",
    taskRoles: [
      {
        id: "e956b6e6-33a2-476b-9956-5de8e4418d0a",
        name: "Mobile engineer",
        instructions: "",
        model: null,
        runtimeMode: "approval-required",
        worktree: false,
        concurrency: 1,
        budget: null,
        skills: [],
        shortcuts: [],
      },
    ],
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    entries: [
      {
        id: taskId,
        title: "Fix compact layout",
        body: "Check the delivery on a phone.",
        kind: "todo",
        done: false,
        author: "user",
        source: null,
        category: "",
        priority: "normal",
        createdAt: at,
        updatedAt: at,
        planId: null,
        threadId: null,
        dependsOn: [],
        comments: [],
        personal: false,
        shared: false,
        task: {
          attachments: [
            {
              id: "layout-reference",
              type: "file",
              name: "layout-reference.txt",
              mimeType: "text/plain",
              sizeBytes: 128,
            },
          ],
          runs: [{ id: runId, title: "Delivery · Fix compact layout", at }],
        },
      },
    ],
  };
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, () => Effect.succeed(data));
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const calls: unknown[] = [];
  await using app = await openWorkflowApp({
    route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}&task=${taskId}`,
    providers: [CODEX_PROVIDER],
    threads: [engineer],
    detail: () => detail,
    onAction: (method, input) => {
      calls.push({ method, input });
    },
    width: 390,
    height: 844,
  });
  await expect.element(page.getByText("Delivery progress", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/Mobile engineer · Waiting for an answer/)).toBeVisible();
  await expect.element(page.getByText(/Mobile engineer · Completed/)).toBeVisible();
  await expect.element(page.getByText(/Role unavailable · Running/)).toBeVisible();
  await expect.element(page.getByText("1/2 jobs completed", { exact: false })).toBeVisible();
  await expect.element(page.getByText("Queued", { exact: true }).first()).toBeVisible();
  await expect.element(page.getByRole("button", { name: /project-check/ })).toBeVisible();
  await expect.element(page.getByText("Check the baseline")).toBeVisible();
  await expect
    .element(page.getByText("Use the compact layout for the final pass?", { exact: true }))
    .toBeVisible();
  expect(page.getByText(/work-1/).query()).toBeNull();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await page.getByRole("button", { name: "Stop Delivery · Fix compact layout" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
  await expect
    .poll(() => calls)
    .toContainEqual({ method: WS_METHODS.workflowsCancel, input: { runId } });
  await page.viewport(1100, 800);
  await page.getByRole("button", { name: "Open question", exact: true }).click();
  await expect.poll(() => app.router.state.location.pathname).toContain(engineer.id);
});

it("keeps a completed run's verdict and evidence distinct without offering acceptance", async () => {
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const data = taskSnapshot({ runs: [{ id: runId, title: "Delivery", at }] });
  const detail: WorkflowRunDetail = {
    run: {
      runId,
      workflow: TASK_TEAM_WORKFLOW,
      version: 1,
      title: "Delivery",
      status: "completed",
      detail: null,
      result: `Repaired the compact layout.\nCOX_TEAM_RESULT:${JSON.stringify({
        projectId: PROJECT_ID,
        taskId,
        recipe: "team",
        accepted: true,
        evidence: "Tested at 390px",
        lesson: "",
      })}`,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: at,
      updatedAt: at,
      endedAt: at,
    },
    steps: [],
    questions: [],
    references: [],
    children: [],
  };
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, () => Effect.succeed(data));
  await using _app = await openWorkflowApp({
    route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}&task=${taskId}`,
    detail: () => detail,
    snapshot: { workflows: [], runs: [detail.run], questions: [] },
    width: 390,
    height: 844,
  });
  const verdict = page.getByLabelText("Delivery verdict");
  await expect.element(verdict.getByText("Verification passed", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/Tested at 390px/)).toBeVisible();
  expect(page.getByText(/Tested at 390px/).elements()).toHaveLength(1);
  expect(verdict.getByText(/Tested at 390px/).query()).toBeNull();
  expect(page.getByRole("button", { name: "Accept result" }).query()).toBeNull();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
});

it.each(["start", "repair"] as const)(
  "uses the existing dispatch or repair path for a saved task: %s",
  async (scenario) => {
    setLanguagePreference("en");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    const repair = scenario === "repair";
    const ownerTeamId = "team-delivery";
    const saved = taskSnapshot({
      acceptance: "user",
      ...(repair ? { ownerTeamId } : {}),
    });
    const data: KnowledgeSnapshot = repair
      ? {
          ...saved,
          teams: [
            {
              id: ownerTeamId,
              name: "Delivery",
              description: "Product delivery",
              strategy: "parallel",
              isDefault: false,
              leadId: null,
              nativeParallel: false,
              parallelism: 1,
              maxSteps: 1,
              members: [],
            },
          ],
        }
      : saved;
    using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
    using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, () => Effect.succeed(data));
    await using _app = await openWorkflowApp({
      route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}&task=${taskId}`,
      providers: [CODEX_PROVIDER],
      settings: { workflowsEnabled: !repair },
      width: 390,
      height: 844,
    });
    expect(page.getByRole("button", { name: "Accept result" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Submit for acceptance" }).query()).toBeNull();
    if (repair) {
      const link = page.getByRole("link", { name: "Open workflow settings" });
      await expect.element(link).toBeVisible();
      expect(link.element().getAttribute("href")).toContain("/settings/scheduled-tasks");
      expect(page.getByRole("button", { name: "Start task" }).query()).toBeNull();
      return;
    }
    await page.getByRole("button", { name: "Start task", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Start task", exact: true });
    await expect.element(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Task details", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "Submit for acceptance", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Draft in a new thread", exact: true }))
      .toBeVisible();
  },
);
