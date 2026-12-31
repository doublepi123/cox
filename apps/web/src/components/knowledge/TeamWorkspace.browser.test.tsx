import {
  type KnowledgeSnapshot,
  type ProjectTaskSummary,
  type TaskRole,
  type TeamProfile,
  ProjectId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { answerRpc, ENVIRONMENT_ID, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";
import { setLanguagePreference } from "../../i18n";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const role = (id: string, name: string): TaskRole => ({
  id,
  name,
  model: null,
  instructions: `${name} responsibilities`,
  runtimeMode: "approval-required",
  skills: [],
  worktree: false,
  concurrency: 1,
  budget: null,
  shortcuts: [],
});
const lead = role("role-lead", "Lead");
const developer = role("role-developer", "Developer");
const reviewer = role("role-reviewer", "Reviewer");
const team = (id: string, name: string, members: readonly TaskRole[]): TeamProfile => ({
  id,
  name,
  description: `${name} description`,
  leadId: members[0]?.id ?? null,
  members: members.slice(1).map((member) => ({
    roleId: member.id,
    assignment: "Contribute",
    required: true,
  })),
  strategy: "adaptive",
  parallelism: 2,
  maxSteps: 16,
  nativeParallel: false,
  isDefault: false,
});
const first = team("team-first", "First", [lead, developer]);
const second = team("team-second", "Second", [reviewer]);
const global = team("team-global", "Global team", [lead, developer]);
const other = ProjectId.make("other-project");
const snapshot = (entries: KnowledgeSnapshot["entries"] = []): KnowledgeSnapshot => ({
  revision: "0",
  entries,
  pins: [],
  memoryEnabled: false,
  repositoryEnabled: false,
  toolsEnabled: true,
  taskRoles: [lead, developer, reviewer],
  teams: [first, second],
});
const summary = (
  id: string,
  title: string,
  task: ProjectTaskSummary["task"],
  owner?: string,
): ProjectTaskSummary => ({
  id,
  title,
  done: false,
  priority: "normal",
  blocked: false,
  plan: null,
  task,
  ...(owner ? { owner } : {}),
});

function language() {
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

it("keeps project and team in workspace navigation and scopes members and settings", async () => {
  using _language = language();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(snapshot()));
  using _directory = answerRpc(
    WS_METHODS.projectsAgentDirectory,
    ({ projectId }: { projectId?: string }) =>
      Effect.succeed(
        projectId === other
          ? {
              revision: "0",
              local: [reviewer],
              globals: [],
              teams: [second],
              globalTeams: [],
            }
          : {
              revision: "0",
              local: [lead, developer, reviewer],
              globals: [],
              teams: [first, second],
              globalTeams: [],
            },
      ),
  );
  await using app = await openWorkflowApp({
    route: `/tasks?project=${PROJECT_ID}&tab=teams`,
    projects: [
      { id: PROJECT_ID, title: "First project", workspaceRoot: "/first" },
      { id: other, title: "Second project", workspaceRoot: "/second" },
    ],
    width: 390,
    height: 844,
  });
  await expect.element(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  await button("Open First").click();
  await expect.poll(() => app.router.state.location.search.space).toBe(first.id);
  await expect.poll(() => app.router.state.location.search.tab).toBe("tasks");
  expect(app.router.state.location.search.project).toBe(PROJECT_ID);
  await button("Switch team").click();
  await page.getByRole("menuitem", { name: "Members", exact: true }).click();
  await expect.element(page.getByText("Lead", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Developer", { exact: true })).toBeVisible();
  expect(page.getByText("Reviewer", { exact: true }).query()).toBeNull();
  expect(app.router.state.location.search.project).toBe(PROJECT_ID);
  expect(app.router.state.location.search.space).toBe(first.id);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await button("Switch team").click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect.element(page.getByRole("heading", { name: "First", exact: true })).toBeVisible();
  expect(page.getByRole("heading", { name: "Second", exact: true }).query()).toBeNull();
  await button("Edit First").click();
  await expect
    .element(page.getByRole("textbox", { name: "Name", exact: true }))
    .toHaveValue("First");
  await button("Cancel").click();
  await button("Tasks").click();
  await button("Dispatch").click();
  await expect.poll(() => app.router.state.location.search.compose).toBe(true);
  expect(app.router.state.location.search.team).toBe(first.id);
  expect(app.router.state.location.search.space).toBe(first.id);
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => app.router.state.location.search.compose).toBeUndefined();
  await page.viewport(1280, 800);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await page.getByRole("combobox", { name: "Project", exact: true }).selectOptions(other);
  await expect.poll(() => app.router.state.location.search.space).toBeUndefined();
  expect(app.router.state.location.search.project).toBe(other);
  expect(app.router.state.location.search.tab).toBe("tasks");
  expect(page.getByText("Team unavailable", { exact: true }).query()).toBeNull();
  await page.viewport(320, 780);
  await button("Switch team").click();
  await page.getByRole("menuitem", { name: "First project", exact: true }).click();
  await expect.poll(() => app.router.state.location.search.space).toBe(first.id);
  expect(app.router.state.location.search.project).toBe(PROJECT_ID);
  await button("Switch team").click();
  await page.getByRole("menuitem", { name: "All work", exact: true }).click();
  await expect.poll(() => app.router.state.location.search.space).toBeUndefined();
  await button("Switch team").click();
  await page.getByRole("menuitem", { name: "Second project", exact: true }).click();
  await expect.poll(() => app.router.state.location.search.project).toBe(other);
  await button("Switch team").click();
  await page.getByRole("menuitem", { name: "First project", exact: true }).click();
  await expect.poll(() => app.router.state.location.search.project).toBe(PROJECT_ID);
  await expect.element(button("My teams")).toBeVisible();
  expect(app.router.state.location.search.space).toBeUndefined();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
});

it("filters cross-project summaries without opening global team chat before a project is explicit", async () => {
  using _language = language();
  const reads: string[] = [];
  using _read = answerRpc(
    WS_METHODS.projectsKnowledgeRead,
    ({ projectId }: { projectId: string }) => {
      reads.push(projectId);
      return Effect.succeed({
        ...snapshot(),
        globalTaskRoles: [lead, developer],
        globalTeams: [global],
      });
    },
  );
  using _directory = answerRpc(
    WS_METHODS.projectsAgentDirectory,
    ({ projectId }: { projectId?: string }) =>
      Effect.succeed(
        projectId
          ? {
              revision: "0",
              local: [],
              globals: [lead, developer],
              teams: [],
              globalTeams: [global],
            }
          : {
              revision: "0",
              local: [],
              globals: [lead, developer],
              teams: [],
              globalTeams: [global],
            },
      ),
  );
  using _tasks = answerRpc(WS_METHODS.projectsTaskList, ({ projectId }: { projectId: string }) =>
    Effect.succeed(
      projectId === PROJECT_ID
        ? [
            summary("owned", "Owned delivery", { ownerTeamId: global.id }, "Reviewer"),
            summary("unrelated", "Unrelated delivery", {}, "Developer"),
          ]
        : [
            summary("collaborating", "Collaborating delivery", {
              collaboratorTeamIds: [global.id],
            }),
            summary("other", "Other project delivery", {}),
          ],
    ),
  );
  await using app = await openWorkflowApp({
    route: "/tasks",
    projects: [
      { id: PROJECT_ID, title: "First", workspaceRoot: "/first" },
      { id: other, title: "Second", workspaceRoot: "/second" },
    ],
    width: 390,
    height: 844,
  });
  await expect.element(page.getByRole("button", { name: /Owned delivery/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Other project delivery/ })).toBeVisible();
  await button("My teams").click();
  await button("Open Global team").click();
  await expect.element(page.getByRole("button", { name: /Owned delivery/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Collaborating delivery/ })).toBeVisible();
  expect(page.getByRole("button", { name: /Unrelated delivery/ }).query()).toBeNull();
  expect(page.getByRole("button", { name: /Other project delivery/ }).query()).toBeNull();
  expect(app.router.state.location.search.space).toBe(global.id);
  await button("Chat").click();
  await expect
    .element(page.getByText("Choose a project for this team conversation", { exact: true }))
    .toBeVisible();
  expect(reads).toEqual([]);
  await button("First").click();
  await expect.element(page.getByRole("textbox", { name: "Message team" })).toBeVisible();
  expect(reads).toEqual([PROJECT_ID]);
  expect(app.router.state.location.search).toMatchObject({
    env: ENVIRONMENT_ID,
    project: PROJECT_ID,
    space: global.id,
    tab: "chat",
  });
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
});

it("keeps the Chinese global team workspace available without a project", async () => {
  setLanguagePreference("zh");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  using _directory = answerRpc(WS_METHODS.projectsAgentDirectory, () =>
    Effect.succeed({
      revision: "0",
      local: [],
      globals: [lead, developer],
      teams: [],
      globalTeams: [global],
    }),
  );
  await using app = await openWorkflowApp({
    route: "/tasks?tab=teams",
    projects: [],
    width: 390,
    height: 844,
  });
  await expect.element(page.getByRole("heading", { name: "团队", exact: true })).toBeVisible();
  await button("打开 Global team").click();
  await expect.element(page.getByText("还没有项目", { exact: true })).toBeVisible();
  expect(app.router.state.location.search.space).toBe(global.id);
  await button("对话").click();
  await expect.element(page.getByText("选择项目以开始团队对话", { exact: true })).toBeVisible();
  await expect.element(button("添加项目")).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
});

it("filters summaries by role and unassigned ownership", async () => {
  using _language = language();
  using _directory = answerRpc(WS_METHODS.projectsAgentDirectory, () =>
    Effect.succeed({ revision: "0", local: [], globals: [], teams: [], globalTeams: [] }),
  );
  using _tasks = answerRpc(WS_METHODS.projectsTaskList, () =>
    Effect.succeed([
      summary("assigned", "Assigned delivery", {}, "Reviewer"),
      summary("free", "Unassigned delivery", {}),
    ]),
  );
  await using _app = await openWorkflowApp({ route: "/tasks" });
  await button("Filters and view").click();
  const owner = page.getByRole("combobox", { name: "Task owner", exact: true });
  await owner.selectOptions("unassigned");
  await expect.element(page.getByRole("button", { name: /Unassigned delivery/ })).toBeVisible();
  expect(page.getByRole("button", { name: /Assigned delivery/ }).query()).toBeNull();
  await owner.selectOptions("role:Reviewer");
  await expect.element(page.getByRole("button", { name: /Assigned delivery/ })).toBeVisible();
  expect(page.getByRole("button", { name: /Unassigned delivery/ }).query()).toBeNull();
});
