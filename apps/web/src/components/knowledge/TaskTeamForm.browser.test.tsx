import {
  TASK_TEAM_WORKFLOW,
  ProviderInstanceId,
  type KnowledgeSnapshot,
  type TaskRole,
  type TaskTeamInput,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { CODEX_PROVIDER } from "../../../test/fakeEnvironment";
import { answerRpc, ENVIRONMENT_ID, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";
import { setLanguagePreference } from "../../i18n";

const at = "2026-01-01T00:00:00Z";
const taskId = "7ae88eca-fb84-438c-9f56-50739a06fea8";
const route = `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}&task=${taskId}`;
const button = (name: string) => page.getByRole("button", { name, exact: true });
const engineer: TaskRole = {
  id: "e956b6e6-33a2-476b-9956-5de8e4418d0a",
  specialty: "engineer",
  name: "Project engineer",
  instructions: "",
  model: null,
  runtimeMode: "approval-required",
  worktree: false,
  concurrency: 1,
  budget: null,
  skills: [],
  shortcuts: [],
};
const runId = "team-1";
const title = "Fix a typo";

function task(withResult = false, role: TaskRole = engineer, savedTeam = false, reviewer = false) {
  setLanguagePreference("en");
  const data: KnowledgeSnapshot = {
    revision: "a",
    taskRoles: [role],
    ...(savedTeam
      ? {
          teams: [
            {
              id: "57831764-6e7f-4918-a13e-8e7431428aa6",
              name: "Delivery",
              description: "Product delivery",
              strategy: "parallel" as const,
              isDefault: true,
              leadId: null,
              nativeParallel: false,
              parallelism: 3,
              maxSteps: 8,
              members: [{ roleId: role.id, assignment: "Review layout", required: true }],
            },
          ],
        }
      : {}),
    globalTaskRoles: [
      { ...engineer, id: "e956b6e6-33a2-476b-9956-5de8e4418d0b", name: "Global engineer" },
    ],
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    entries: [
      {
        id: taskId,
        title,
        body: "",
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
        ...(withResult ? { task: { runs: [{ id: runId, title, at }] } } : {}),
      },
    ],
  };
  const primary = data.teams?.[0];
  const snapshot: KnowledgeSnapshot =
    reviewer && primary
      ? {
          ...data,
          teams: [primary, { ...primary, id: runReviewId, name: "Review", isDefault: false }],
          entries: data.entries.map((entry) => ({
            ...entry,
            task: { ownerTeamId: primary.id, collaboratorTeamIds: [runReviewId] },
          })),
        }
      : data;
  const read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(snapshot));
  const write = answerRpc(WS_METHODS.projectsKnowledgeWrite, () => Effect.succeed(snapshot));
  return {
    [Symbol.dispose]() {
      read[Symbol.dispose]();
      write[Symbol.dispose]();
      setLanguagePreference("system");
    },
  };
}

const runReviewId = "517ac9bf-42dc-413f-9956-db3ce747f142";
it("keeps a collaborating team's read-only intent through preview and launch", async () => {
  using _task = task(false, engineer, true, true);
  const starts: unknown[] = [];
  await using _app = await openWorkflowApp({
    route,
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action !== "taskTeam") return {};
      starts.push(input);
      return { runId };
    },
  });
  await button("Activity").click();
  await page.getByText("Team and workflows", { exact: true }).click();
  await page.getByRole("combobox", { name: "Team workflow" }).selectOptions(`team:${runReviewId}`);
  await button("Preview team").click();
  await expect.element(button("Start consultation")).toBeVisible();
  const choice = page.getByRole("combobox", { name: "Collaboration" });
  await choice.selectOptions("assign");
  await expect.element(button("Preview team")).toBeVisible();
  await choice.selectOptions("consult");
  await button("Preview team").click();
  expect(starts).toHaveLength(0);
  await button("Start consultation").click();
  await expect
    .poll(() => starts)
    .toMatchObject([{ intent: "review", team: { taskId, team: { id: runReviewId } } }]);
});

it("shows configured team model names but dispatches both original instance IDs", async () => {
  const model = { instanceId: ProviderInstanceId.make("codex_2"), model: "gpt-5.4" };
  const fallback = { instanceId: ProviderInstanceId.make("codex_3"), model: "gpt-5.4" };
  using _task = task(false, { ...engineer, model, fallbacks: [fallback] });
  const teams: TaskTeamInput[] = [];
  await using _app = await openWorkflowApp({
    route,
    providers: [model, fallback].map(({ instanceId }) => ({
      ...CODEX_PROVIDER,
      instanceId,
      displayName: "Codex",
    })),
    settings: {
      providerInstances: {
        codex_2: { driver: "codex", enabled: true, displayName: "Codex" },
        codex_3: { driver: "codex", enabled: true, displayName: "Backup" },
      },
    },
    studio: (input) => {
      if (input.action === "taskTeam") teams.push(input.team);
      return { runId };
    },
  });
  await button("Activity").click();
  await page.getByText("Team and workflows", { exact: true }).click();
  await button("Preview team").click();
  await expect.element(page.getByText(/Project · Codex \/ gpt-5.4/).first()).toBeVisible();
  await expect.element(page.getByText(/Fallback models: Backup \/ gpt-5.4/).first()).toBeVisible();
  await button("Start team").click();
  await expect
    .poll(() => teams[0]?.participants[0])
    .toMatchObject({ model, fallbacks: [fallback] });
});

it("invalidates preview on limit changes and sends the inferred project team only on confirmation", async () => {
  using _task = task();
  const teams: TaskTeamInput[] = [];
  await using _app = await openWorkflowApp({
    route,
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action !== "taskTeam") return {};
      teams.push(input.team);
      return { runId };
    },
  });
  await button("Activity").click();
  await page.getByText("Team and workflows", { exact: true }).click();
  await button("Preview team").click();
  await expect.element(button("Start team")).toBeEnabled();
  await expect.element(page.getByText(/Project · Codex \/ gpt-5.4/).first()).toBeVisible();
  const limit = page.getByRole("spinbutton", { name: "Max calls" });
  await limit.fill("25");
  await expect.element(button("Preview team")).toBeDisabled();
  await limit.fill("1");
  await page.getByRole("spinbutton", { name: "Cost limit (USD)" }).fill("0.01");
  await button("Preview team").click();
  expect(teams).toHaveLength(0);
  await button("Start team").click();
  await expect.poll(() => teams.length).toBe(1);
  expect(teams[0]).toMatchObject({
    taskId,
    projectId: PROJECT_ID,
    recipe: "quick",
    maxSteps: 1,
    parallelism: 2,
    maxCostUsd: 0.01,
    mode: "sequence",
    lead: null,
    participants: [{ id: engineer.id, specialty: "engineer" }],
  });
  expect(teams[0]).not.toHaveProperty("experience");
});

it("previews and dispatches the saved project team instead of the inferred recipe", async () => {
  using _task = task(false, engineer, true);
  const teams: TaskTeamInput[] = [];
  await using _app = await openWorkflowApp({
    route,
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action !== "taskTeam") return {};
      teams.push(input.team);
      return { runId };
    },
  });
  await button("Activity").click();
  await page.getByText("Team and workflows", { exact: true }).click();
  await button("Preview team").click();
  await expect.element(page.getByText(/Review layout/u)).toBeVisible();
  expect(teams).toHaveLength(0);
  await button("Start team").click();
  await expect.poll(() => teams.length).toBe(1);
  expect(teams[0]).toMatchObject({
    taskId,
    projectId: PROJECT_ID,
    team: { name: "Delivery" },
    parallelism: 3,
    maxSteps: 8,
    participants: [{ id: engineer.id, assignment: "Review layout" }],
  });
  expect(teams[0]).not.toHaveProperty("recipe");
});

it("shows verified evidence and lessons without the protocol trailer in both history and the saved note", async () => {
  using _task = task(true);
  const result = {
    projectId: PROJECT_ID,
    taskId,
    recipe: "standard",
    accepted: true,
    rework: 0,
    evidence: "passed-case-19",
    lesson: "lesson-42",
  };
  await using _app = await openWorkflowApp({
    route,
    detail: () => ({
      run: {
        runId,
        workflow: TASK_TEAM_WORKFLOW,
        version: 1,
        title,
        status: "completed",
        detail: null,
        result: `summary-1\nCOX_TEAM_RESULT:${JSON.stringify(result)}`,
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
      references: [],
    }),
  });
  await button("Activity").click();
  await expect.element(button("Save result")).toBeVisible();
  const summary = page.getByText(/summary-1/u).element().textContent;
  expect(summary).toContain(result.evidence);
  expect(summary).toContain(result.lesson);
  expect(summary).not.toContain("COX_TEAM_RESULT:");
  await button("Save result").click();
  const content = page
    .getByRole("dialog", { name: "Save result" })
    .getByRole("textbox", { name: "Content" });
  await expect.element(content).toHaveValue(summary ?? "");
});
