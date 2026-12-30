import {
  TASK_TEAM_WORKFLOW,
  type KnowledgeEntry,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ENVIRONMENT_ID, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";
import { setLanguagePreference } from "../../i18n";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const { TeamInsights, useTeamHistory } = await import("./TeamInsights");
const taskId = "7ae88eca-fb84-438c-9f56-50739a06fea8";
const startedAt = "2026-01-01T00:00:00Z";
const endedAt = "2026-01-01T00:00:03Z";
const runId = "team-one";
const detail: WorkflowRunDetail = {
  run: {
    runId,
    workflow: TASK_TEAM_WORKFLOW,
    version: 1,
    title: "Check mobile layout",
    status: "completed",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt,
    updatedAt: endedAt,
    endedAt,
  },
  steps: [
    {
      name: "work-1",
      status: "completed",
      startedAt,
      endedAt,
      kind: "agent",
      attempts: 1,
      detail: null,
      threadId: null,
      environmentId: null,
      result: null,
      said: null,
    },
  ],
  references: [],
};

const otherTask: KnowledgeEntry = {
  id: "7ae88eca-fb84-438c-9f56-50739a06fea0",
  title: "Earlier work",
  kind: "todo",
  body: "",
  category: "",
  priority: "normal",
  done: true,
  createdAt: startedAt,
  updatedAt: endedAt,
  author: "user",
  source: null,
  planId: null,
  threadId: null,
  comments: [],
  dependsOn: [],
  personal: false,
  shared: false,
  task: {
    runs: Array.from({ length: 31 }, (_, i) => ({
      id: `old-${i}`,
      title: "Layout",
      at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    })),
  },
};

function History({ id, open }: { readonly id: string; readonly open: boolean }) {
  const history = useTeamHistory(
    new Map([[runId, detail]]),
    {
      environmentId: ENVIRONMENT_ID,
      projectId: PROJECT_ID,
      data: { entries: [otherTask] },
    },
    id,
    open,
  );
  return <TeamInsights details={history} />;
}

const view = (id: string, open = true) => (
  <AppAtomRegistryProvider>
    <History id={id} open={open} />
  </AppAtomRegistryProvider>
);

it("loads only recent project history on expansion and removes mismatched task charges after retry", async () => {
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  let available = false;
  const fetched = new Set<string>();
  await using _app = await openWorkflowApp({
    route: "/",
    detail: (id) => {
      fetched.add(id);
      return {
        ...detail,
        run: { ...detail.run, runId: id, workflow: id === "old-30" ? TASK_TEAM_WORKFLOW : "other" },
      };
    },
    studio: (request) => {
      if (request.action !== "inspect" || !available) return {};
      return {
        runId: request.runId,
        inspection: {
          origin: "manual",
          logs: [],
          input: {
            taskId: request.runId === runId ? taskId : otherTask.id,
            projectId: PROJECT_ID,
            title: "Check mobile layout",
            brief: "Check layout",
            mode: "sequence",
            lead: null,
            participants: [
              {
                name: "Mobile engineer",
                id: "7ae88eca-fb84-438c-9f56-50739a06fea9",
                model: { instanceId: "codex", model: "primary" },
                role: "",
                assignment: "",
                skills: [],
                runtimeMode: "approval-required",
                worktree: false,
                concurrency: 1,
              },
            ],
          },
          agentUsage: [
            {
              step: "work-1",
              model: "primary",
              turns: [
                {
                  usageScope: "main_agent",
                  usageStatus: "complete",
                  hasSubagents: false,
                  inputTokens: 100,
                  outputTokens: 10,
                  costUsd: 0.025,
                },
              ],
            },
          ],
        },
      };
    },
  });
  await using screen = await render(view(taskId, false), { router: false });
  screen.container.className = "fixed inset-0 z-50 bg-background text-foreground p-4";
  expect(fetched.size).toBe(0);
  await screen.rerender(view(taskId));
  const retry = screen.getByRole("button", { name: "Retry" });
  await expect.element(retry).toBeVisible();
  expect(fetched.size).toBe(30);
  expect(fetched.has("old-0")).toBe(false);
  available = true;
  await retry.click();
  const charge = screen.getByText(/Reported: \$0\.05/u);
  await expect.element(charge).toBeVisible();
  await expect.element(retry).not.toBeInTheDocument();
  for (const width of [1440, 390, 320]) {
    await page.viewport(width, 844);
    expect(screen.container.scrollWidth).toBe(screen.container.clientWidth);
  }
  await screen.rerender(view("other-task"));
  await expect.element(charge).not.toBeInTheDocument();
  await expect.element(screen.getByText("Loading…")).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Reported: \$0\.025/u)).toBeVisible();
});
