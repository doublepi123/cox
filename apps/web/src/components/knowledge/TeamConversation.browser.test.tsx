import {
  TASK_TEAM_WORKFLOW,
  WS_METHODS,
  type KnowledgeChange,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  type TeamProfile,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { answerRpc, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";
import { setLanguagePreference } from "~/i18n";

const roleId = "e956b6e6-33a2-476b-9956-5de8e4418d0a";
const team: TeamProfile = {
  id: "4ac97f7f-175d-4d25-9e3f-8d853783ad05",
  name: "Review team",
  description: "",
  members: [{ roleId, assignment: "", required: true }],
  leadId: null,
  strategy: "sequence",
  maxSteps: 2,
  parallelism: 1,
  nativeParallel: false,
  isDefault: true,
};
const at = "2026-02-01T03:04:05.000Z";

function setup() {
  setLanguagePreference("en");
  let data: KnowledgeSnapshot = {
    revision: "0",
    entries: [],
    teams: [team],
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    taskRoles: [
      {
        id: roleId,
        name: "Reviewer",
        model: null,
        instructions: "Review",
        skills: [],
        shortcuts: [],
        worktree: false,
        runtimeMode: "approval-required",
        concurrency: 1,
        budget: null,
      },
    ],
    teamMessages: [
      {
        kind: "consult",
        teamId: team.id,
        id: "00a0f234-671a-42e0-9f86-4446f6a0b120",
        at,
        text: "Earlier request",
        runId: "report",
      },
      {
        kind: "note",
        teamId: "00a0f234-671a-42e0-9f86-4446f6a0b121",
        id: "00a0f234-671a-42e0-9f86-4446f6a0b122",
        at,
        text: "Other team",
      },
    ],
  };
  const changes: KnowledgeChange[] = [];
  const calls: Extract<WorkflowStudioInput, { action: "spaceTeam" | "taskTeam" }>[] = [];
  const read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  const directory = answerRpc(WS_METHODS.projectsAgentDirectory, () =>
    Effect.succeed({ revision: data.revision, local: data.taskRoles, globals: [], teams: [team] }),
  );
  const write = answerRpc(
    WS_METHODS.projectsKnowledgeWrite,
    ({ change }: { change: KnowledgeChange }) => {
      changes.push(change);
      if (change.type === "create") {
        const entry: KnowledgeEntry = {
          id: `fea87234-671a-42e0-9f86-${String(changes.length).padStart(12, "0")}`,
          body: "",
          category: "",
          author: "user",
          source: null,
          priority: "normal",
          createdAt: at,
          updatedAt: at,
          planId: null,
          threadId: null,
          dependsOn: [],
          comments: [],
          personal: false,
          shared: false,
          done: false,
          ...change.fields,
          ...(change.ownerTeamId && change.requestId
            ? { task: { ownerTeamId: change.ownerTeamId, requestId: change.requestId } }
            : {}),
        };
        data = { ...data, entries: [...data.entries, entry] };
      }
      if (change.type === "teamMessage") {
        data = { ...data, teamMessages: [...(data.teamMessages ?? []), { ...change.message, at }] };
      }
      data = { ...data, revision: String(changes.length) };
      return Effect.succeed(data);
    },
  );
  return {
    changes,
    calls,
    open: () =>
      openWorkflowApp({
        route: `/tasks?project=${PROJECT_ID}&space=${team.id}&tab=chat`,
        width: 390,
        height: 844,
        detail: (runId) => ({
          steps: [],
          references: [],
          run: {
            runId,
            title: "Review",
            workflow: TASK_TEAM_WORKFLOW,
            version: 1,
            startedAt: at,
            updatedAt: at,
            endedAt: at,
            status: "completed",
            pauses: 0,
            detail: null,
            retired: false,
            resumesAt: null,
            parentRunId: null,
            parentStep: null,
            result: "Real evidence\nCOX_TEAM_RESULT:{}",
          },
        }),
        studio: (input) => {
          if (input.action !== "spaceTeam" && input.action !== "taskTeam") return {};
          calls.push(input);
          if (input.action === "taskTeam" && calls.length === 2)
            throw new Error("Interrupted launch");
          const runId = `delivery-${calls.length}`;
          if (input.action === "taskTeam") {
            data = {
              ...data,
              revision: `run-${calls.length}`,
              entries: data.entries.map((entry) =>
                entry.id === input.team.taskId
                  ? {
                      ...entry,
                      task: {
                        ...entry.task,
                        runs: [{ id: runId, dispatchKey: input.key, title: entry.title, at }],
                      },
                    }
                  : entry,
              ),
            };
          }
          return { runId };
        },
      }),
    [Symbol.dispose]() {
      directory[Symbol.dispose]();
      read[Symbol.dispose]();
      write[Symbol.dispose]();
      setLanguagePreference("system");
    },
  };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
const input = page.getByRole("textbox", { name: "Message team" });

it("previews without writing, then retries only unfinished runs with stable dispatch keys", async () => {
  using state = setup();
  await using _app = await state.open();
  await input.fill("First task\nSecond task");
  await button("Preview tasks").click();
  await page.getByRole("textbox", { name: "Task title 1" }).fill("Edited");
  await page.getByRole("combobox", { name: "Priority 2" }).selectOptions("high");
  expect(state.changes).toEqual([]);
  expect(state.calls).toEqual([]);
  expect(
    page.getByRole("region", { name: "Team conversation" }).element().scrollWidth,
  ).toBeLessThanOrEqual(390);
  await button("Confirm and start").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Interrupted launch");
  await button("Retry unfinished steps").click();
  await expect.element(input).toBeVisible();
  expect(state.changes).toMatchObject([
    { type: "create", fields: { title: "Edited" }, ownerTeamId: team.id, requireAcceptance: true },
    { type: "create", fields: { priority: "high" } },
  ]);
  expect(state.calls).toHaveLength(3);
  expect(state.calls[1]?.key).toBe(state.calls[2]?.key);
  expect(state.calls[0]?.key).not.toBe(state.calls[1]?.key);
  expect(state.calls[1]?.revision).toBe("run-1");
});

it("saves without a run, opens the same task and starts it only after confirmation", async () => {
  using state = setup();
  await using _app = await state.open();
  await input.fill("Review saved work");
  await button("Preview tasks").click();
  await button("Save without running").click();
  await button("Prepare run").click();
  await button("Review follow-up").click();
  expect(state.calls).toEqual([]);
  await button("Confirm and start").click();
  await expect.element(button("Follow up")).toBeVisible();
  await page.getByRole("button", { name: /Review saved work/u }).click();
  await expect
    .poll(() => _app.router.state.location.search)
    .toMatchObject({
      project: PROJECT_ID,
      space: team.id,
      tab: "tasks",
      task: state.calls[0]?.team.taskId,
    });
  expect(state.calls).toHaveLength(1);
  expect(state.changes).toHaveLength(1);
});

it("answers status locally and consults with only the selected report, without a duplicate message", async () => {
  using state = setup();
  await using _app = await state.open();
  await input.fill("昨天交给你的几个任务怎么样了？");
  await button("Check progress").click();
  await expect.element(page.getByText("Live status · 0 matching tasks")).toBeVisible();
  expect(state.calls).toEqual([]);
  await button("Quote report").click();
  expect(_app.screen.container.textContent).not.toMatch(/COX_TEAM_RESULT|Other team/u);
  await input.fill("Advice?");
  await button("Ask for advice").click();
  expect(state.calls).toEqual([]);
  await button("Confirm consultation").click();
  await expect.element(input).toBeVisible();
  expect(state.changes).toMatchObject([{ type: "teamMessage", message: { kind: "note" } }]);
  expect(state.calls).toMatchObject([
    {
      action: "spaceTeam",
      displayText: "Advice?",
      team: { brief: expect.stringContaining("Real evidence") },
    },
  ]);
  expect(state.calls[0]?.team.brief).not.toMatch(/COX_TEAM_RESULT|Other team|Earlier request/u);
});

it("creates dependency links and starts only the first delivery in a sequence", async () => {
  using state = setup();
  await using _app = await state.open();
  await input.fill("先整理清单，再更新文档");
  await button("Preview tasks").click();
  await button("Confirm and start first").click();
  await expect.element(input).toBeVisible();
  expect(state.calls).toHaveLength(1);
  expect(state.changes).toMatchObject([
    { fields: { kind: "plan" } },
    { fields: { kind: "todo", planId: expect.any(String), dependsOn: [] } },
    {
      fields: {
        kind: "todo",
        planId: expect.any(String),
        dependsOn: [state.calls[0]?.team.taskId],
      },
    },
  ]);
});
