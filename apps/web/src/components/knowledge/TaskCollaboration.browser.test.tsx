import {
  TASK_TEAM_WORKFLOW,
  type WorkflowRunDetail,
  ProviderInstanceId,
  type KnowledgeChange,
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
import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import type { KnowledgeSectionProps } from "./KnowledgePanel";

const { TaskDispatchDialog } = await import("./TaskDispatchDialog");

const at = "2026-01-01T00:00:00Z";
const taskId = "7ae88eca-fb84-438c-9f56-50739a06fea8";
const runId = "team-1";
const title = "Fix a typo";
const ownerId = "57831764-6e7f-4918-a13e-8e7431428aa6";
const collaboratorId = "57831764-6e7f-4918-a13e-8e7431428aa7";
const role: TaskRole = {
  id: "e956b6e6-33a2-476b-9956-5de8e4418d0a",
  specialty: "engineer",
  name: "Project engineer",
  instructions: "",
  model: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "approval-required",
  worktree: false,
  concurrency: 1,
  budget: null,
  skills: [],
  shortcuts: [],
};
const owner = {
  id: ownerId,
  name: "Delivery",
  description: "Product delivery",
  strategy: "parallel" as const,
  isDefault: true,
  leadId: null,
  nativeParallel: false,
  parallelism: 3,
  maxSteps: 8,
  members: [{ roleId: role.id, assignment: "Review layout", required: true }],
};
const file = {
  id: "d6ff1cf4-b38b-45a3-b7e6-f03bd990a2e4",
  type: "file" as const,
  name: "layout-reference.txt",
  mimeType: "text/plain",
  sizeBytes: 128,
};

function snapshot(): KnowledgeSnapshot {
  return {
    revision: "a",
    taskRoles: [role],
    teams: [owner, { ...owner, id: collaboratorId, name: "Review team", isDefault: false }],
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    entries: [
      {
        id: taskId,
        title,
        body: "Review the mobile result without changing it.",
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
        task: { ownerTeamId: owner.id, acceptance: "user", attachments: [file] },
      },
    ],
  };
}

function collaborate(data: KnowledgeSnapshot, teamIds: readonly string[]): KnowledgeSnapshot {
  return {
    ...data,
    revision: "b",
    entries: data.entries.map((entry) =>
      entry.id === taskId
        ? { ...entry, task: { ...entry.task, collaboratorTeamIds: teamIds } }
        : entry,
    ),
  };
}

function language() {
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

it.each(["blocked", "handoff", "changed", "untrusted"] as const)(
  "handles a %s team delivery without repeating the dispatch",
  async (scenario) => {
    using _language = language();
    const data = snapshot();
    const blocked = scenario === "blocked";
    const detail: WorkflowRunDetail = {
      run: {
        runId,
        workflow: TASK_TEAM_WORKFLOW,
        version: 1,
        title: "Delivery",
        status: blocked ? "paused" : "stopped",
        tags: blocked ? [] : ["team-handoff"],
        detail: blocked ? "Missing workspace" : "Use upstream-port",
        result: null,
        pauses: blocked ? 1 : 0,
        retired: false,
        resumesAt: null,
        parentRunId: null,
        parentStep: null,
        startedAt: at,
        updatedAt: at,
        endedAt: blocked ? null : at,
      },
      references: [],
      steps: [
        {
          name: blocked ? "blocked-work-1" : "team-handoff",
          kind: "step",
          status: blocked ? "failed" : "completed",
          attempts: 1,
          detail: null,
          threadId: null,
          environmentId: null,
          said: null,
          startedAt: at,
          endedAt: at,
          result: blocked
            ? null
            : {
                name: "upstream-port",
                ...(scenario === "untrusted"
                  ? { file: "port.mjs" }
                  : { version: 1, fingerprint: "reviewed" }),
                taskId,
                projectId: PROJECT_ID,
                reason: "Shared workspace required",
              },
        },
      ],
    };
    using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () =>
      Effect.succeed({
        ...data,
        entries: data.entries.map((e) => ({
          ...e,
          task: { ...e.task, runs: [{ id: runId, title: "Delivery", at }] },
        })),
      }),
    );
    const calls: unknown[] = [];
    await using _app = await openWorkflowApp({
      route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}&task=${taskId}`,
      width: 390,
      height: 844,
      detail: () => detail,
      snapshot: { workflows: [], runs: [detail.run], questions: [] },
      onAction: (method, input) => {
        calls.push({ method, input });
      },
      studio: (input) => {
        calls.push(input);
        if (input.action === "project")
          return {
            files: [
              {
                file: "port.mjs",
                source: "export default []",
                fingerprint: "unreviewed",
                trusted: false,
              },
            ],
          };
        return {
          entries: [
            {
              name: "upstream-port",
              projectId: PROJECT_ID,
              version: 1,
              file: "port.mjs",
              fingerprint: scenario === "changed" ? "changed" : "reviewed",
              description: "Port changes",
              phases: [],
              triggers: [],
              enabled: true,
              schema: { type: "object", properties: {} },
            },
          ],
        };
      },
    });
    if (blocked) {
      await expect.element(page.getByText("Missing workspace")).toBeVisible();
      await page.getByRole("button", { name: "Resume blocked step" }).click();
      await expect
        .poll(() => calls)
        .toEqual([{ method: WS_METHODS.workflowsResume, input: { runId } }]);
    } else {
      if (scenario === "handoff") {
        await expect
          .element(
            page.getByLabelText("Delivery progress").getByText("Awaiting review", { exact: true }),
          )
          .toBeVisible();
        await expect
          .element(
            page
              .getByLabelText("Tasks", { exact: true })
              .getByText("Awaiting review", { exact: true }),
          )
          .toBeInTheDocument();
        await expect
          .element(page.getByRole("button", { name: "Review workflow", exact: true }))
          .toBeVisible();
      }
      await page.getByRole("button", { name: "Review workflow", exact: true }).click();
      if (scenario === "untrusted") {
        await expect.element(page.getByRole("heading", { name: "port.mjs" })).toBeVisible();
        expect(calls).toContainEqual({ action: "project", projectId: PROJECT_ID });
        expect(
          calls.every(
            (c) =>
              typeof c === "object" &&
              c !== null &&
              "action" in c &&
              (c.action === "catalog" || c.action === "project"),
          ),
        ).toBe(true);
        return;
      }
      if (scenario === "changed")
        await expect
          .element(page.getByText("Workflow changed. Bind the current version before running."))
          .toBeVisible();
      else
        await expect
          .element(page.getByRole("heading", { name: /Run upstream-port/ }))
          .toBeVisible();
      expect(calls).toEqual([{ action: "catalog" }]);
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
);

it("authorizes a collaborator before review and accepts the server's automatic run link", async () => {
  using _language = language();
  let data = snapshot();
  const changes: KnowledgeChange[] = [];
  const teams: { input: TaskTeamInput; intent: "review" | undefined; revision: string }[] = [];
  let autoLinked = false;
  const linked = (): KnowledgeSnapshot => ({
    ...data,
    revision: "linked",
    entries: data.entries.map((entry) =>
      entry.id === taskId
        ? {
            ...entry,
            task: {
              ...entry.task,
              runs: [{ id: runId, title: `Review team · ${title}`, at }],
            },
          }
        : entry,
    ),
  });
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () =>
    Effect.succeed(autoLinked ? linked() : data),
  );
  using _write = answerRpc(
    WS_METHODS.projectsKnowledgeWrite,
    ({ change }: { change: KnowledgeChange }) => {
      changes.push(change);
      if (change.type === "task" && change.action === "collaborators")
        data = collaborate(data, change.teamIds);
      return Effect.succeed(data);
    },
  );
  await using _app = await openWorkflowApp({
    route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}&task=${taskId}`,
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action !== "taskTeam") return {};
      teams.push({ input: input.team, intent: input.intent, revision: input.revision });
      autoLinked = true;
      return { runId };
    },
  });
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await page.getByText("Team and workflows", { exact: true }).click();
  await page
    .getByRole("combobox", { name: "Team workflow", exact: true })
    .selectOptions(`team:${collaboratorId}`);
  await page.getByRole("button", { name: "Preview team", exact: true }).click();
  await expect.element(page.getByText(/Read-only review intent/)).toBeVisible();
  expect(teams).toHaveLength(0);
  expect(changes).toHaveLength(0);
  await page.getByRole("button", { name: "Start consultation", exact: true }).click();
  await expect.poll(() => teams.length).toBe(1);
  expect(teams[0]).toMatchObject({ intent: "review", revision: "b" });
  expect(teams[0]?.input).not.toHaveProperty("consultation");
  expect(teams[0]?.input.attachmentIds).toEqual([file.id]);
  expect(changes[0]).toMatchObject({
    type: "task",
    action: "collaborators",
    id: taskId,
    teamIds: [collaboratorId],
  });
  expect(changes.some((change) => change.type === "task" && change.action === "owner")).toBe(false);
  expect(changes.some((change) => change.type === "task" && change.action === "run")).toBe(false);
  const receipt = changes.find((change) => change.type === "teamMessage");
  expect(receipt).toMatchObject({
    type: "teamMessage",
    message: {
      teamId: collaboratorId,
      kind: "task",
      taskId,
      text: `Read-only consultation requested: ${title}`,
    },
  });
  expect(JSON.stringify(receipt)).not.toContain("Review the mobile result without changing it.");
});

it("keeps attachments and acceptance upfront when dispatching a saved team to a collaborator", async () => {
  using _language = language();
  let data = snapshot();
  const changes: KnowledgeChange[] = [];
  const teams: { input: TaskTeamInput; revision: string }[] = [];
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(
    WS_METHODS.projectsKnowledgeWrite,
    ({ change }: { change: KnowledgeChange }) => {
      changes.push(change);
      if (change.type === "task" && change.action === "collaborators")
        data = collaborate(data, change.teamIds);
      return Effect.succeed(data);
    },
  );
  await using _app = await openWorkflowApp({
    route: "/",
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action !== "taskTeam") return {};
      teams.push({ input: input.team, revision: input.revision });
      return { runId };
    },
  });
  const entry = data.entries[0]!;
  const section = {
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    threadId: null,
    data,
    canWrite: true,
    saving: false,
    query: "",
    kind: "todo",
    selectedId: null,
    select: () => {},
    mutate: async (change: KnowledgeChange) => {
      changes.push(change);
      if (change.type === "task" && change.action === "collaborators")
        data = collaborate(data, change.teamIds);
      return data;
    },
    remove: () => {},
    openEntry: () => {},
    onClose: () => {},
  } satisfies KnowledgeSectionProps;
  await using _dialog = await render(
    <AppAtomRegistryProvider>
      <TaskDispatchDialog section={section} entry={entry} canWorktree={false} close={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const dialog = page.getByRole("dialog", { name: "Start task", exact: true });
  await expect
    .element(dialog.getByRole("checkbox", { name: "Require my acceptance" }))
    .toBeChecked();
  await expect.element(dialog.getByText(file.name, { exact: true })).toBeVisible();
  await dialog
    .getByRole("combobox", { name: "Execution mode", exact: true })
    .selectOptions(`team:${collaboratorId}`);
  await dialog.getByRole("button", { name: "Start task", exact: true }).click();
  await expect.poll(() => teams.length).toBe(1);
  expect(teams[0]).toMatchObject({ revision: "b" });
  expect(teams[0]?.input.attachmentIds).toEqual([file.id]);
  expect(changes[0]).toMatchObject({ type: "task", action: "collaborators" });
  expect(changes.some((change) => change.type === "task" && change.action === "owner")).toBe(false);
});

it("prepares targeted rework with prior context and never auto-starts it", async () => {
  using _language = language();
  const submitted = snapshot();
  let data: KnowledgeSnapshot = {
    ...submitted,
    entries: submitted.entries.map((entry) => ({
      ...entry,
      task: { ...entry.task, submittedAt: at },
    })),
  };
  const changes: KnowledgeChange[] = [];
  const starts: unknown[] = [];
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(
    WS_METHODS.projectsKnowledgeWrite,
    ({ change }: { change: KnowledgeChange }) => {
      changes.push(change);
      if (change.type === "task" && change.action === "reject") {
        data = {
          ...data,
          revision: "returned",
          entries: data.entries.map((entry) => {
            if (entry.id !== taskId) return entry;
            const { submittedAt: _, ...task } = entry.task ?? {};
            return { ...entry, task: { ...task, rejectReason: change.reason } };
          }),
        };
      }
      return Effect.succeed(data);
    },
  );
  await using _app = await openWorkflowApp({
    route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}&task=${taskId}`,
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      starts.push(input);
      return { runId };
    },
  });
  await page.getByRole("button", { name: "Return for changes", exact: true }).click();
  const reason = "Fix the mobile overlap and recheck the previous result.";
  await page.getByRole("textbox", { name: "Reason for returning" }).fill(reason);
  await page.getByRole("button", { name: "Prepare targeted rework", exact: true }).click();
  await expect.element(page.getByRole("textbox", { name: "Task message" })).toHaveValue(reason);
  expect(changes).toHaveLength(1);
  expect(changes[0]).toMatchObject({ type: "task", action: "reject", reason });
  expect(starts).toHaveLength(0);
  await expect
    .element(page.getByText("Saved here only. No agent is notified.", { exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "Post note", exact: true }).click();
  await expect
    .element(page.getByText("Recorded on this task. Nothing was sent.", { exact: true }))
    .toBeVisible();
  expect(changes[1]).toMatchObject({ type: "task", action: "note", text: reason });
  expect(starts).toHaveLength(0);
});
