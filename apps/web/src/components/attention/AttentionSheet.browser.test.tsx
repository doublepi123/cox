import {
  AuthFilesystemWriteScope,
  AuthStandardClientScopes,
  ProjectId,
  TASK_TEAM_WORKFLOW,
  WS_METHODS,
  type KnowledgeSnapshot,
  type KnowledgeWriteInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { answerRpc, ENVIRONMENT_ID, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";
import { setLanguagePreference } from "~/i18n";
import { openAttention, useAttention } from "./attentionEvents";

const id = "7ae88eca-fb84-438c-9f56-50739a06fea8";
const title = "Review compact layout";
const at = "2026-12-30T16:01:00.000Z";
const runId = "verify-mobile";
const button = (name: string | RegExp) => page.getByRole("button", { name });
const entry = button(/Pending decisions/);

it("keeps passive failures out of the sidebar and allows opening the empty inbox by command", async () => {
  setLanguagePreference("en");
  using _reset = {
    [Symbol.dispose]: () => {
      useAttention.setState(useAttention.getInitialState());
      setLanguagePreference("system");
    },
  };
  using _reviews = answerRpc(WS_METHODS.projectsPendingReviews, () => Effect.succeed([]));
  const stopped = {
    runId,
    title: "Recoverable failure",
    workflow: "demo",
    version: 1,
    startedAt: at,
    updatedAt: at,
    endedAt: at,
    status: "stopped",
    detail: null,
    pauses: 1,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    result: null,
    recoverable: true,
  } as const;
  await using _app = await openWorkflowApp({
    route: "/",
    snapshot: {
      workflows: [],
      runs: [
        stopped,
        { ...stopped, runId: "retry", status: "paused", resumesAt: at, endedAt: null },
      ],
      questions: [],
    },
  });
  await expect.element(button("Teams")).toBeVisible();
  expect(entry.query()).toBeNull();
  const { openCommandPalette } = await import("~/commandPaletteBus");
  openCommandPalette({ query: "Action inbox" });
  await page.getByText("Pending decisions", { exact: true }).click();
  await expect.element(page.getByText("No decisions pending")).toBeVisible();
});

const other = ProjectId.make("other-project");

function review(submittedAt = at, multiple = false) {
  setLanguagePreference("en");
  let pending = true;
  const writes: KnowledgeWriteInput[] = [];
  const snapshot: KnowledgeSnapshot = {
    revision: "review-v1",
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    entries: [
      {
        id,
        title,
        kind: "todo",
        body: "Check the phone layout.",
        category: "",
        author: "user",
        source: null,
        createdAt: at,
        updatedAt: at,
        priority: "normal",
        done: false,
        threadId: null,
        planId: null,
        personal: false,
        shared: false,
        dependsOn: [],
        comments: [],
        task: { acceptance: "user", submittedAt, runs: [{ id: runId, title: "Verify", at }] },
      },
    ],
  };
  const list = answerRpc(WS_METHODS.projectsPendingReviews, () =>
    Effect.succeed([
      { projectId: PROJECT_ID, reviews: pending ? [{ id, title, submittedAt: at }] : [] },
      ...(multiple ? [{ projectId: other, reviews: [{ id, title, submittedAt: at }] }] : []),
    ]),
  );
  const read = answerRpc(
    WS_METHODS.projectsKnowledgeRead,
    ({ projectId }: { projectId: ProjectId }) =>
      Effect.succeed(
        projectId === other
          ? {
              ...snapshot,
              entries: snapshot.entries.map((item) => ({
                ...item,
                task: {
                  acceptance: "user",
                  submittedAt,
                  notes: [{ at, text: "Second project handoff" }],
                },
              })),
            }
          : snapshot,
      ),
  );
  const write = answerRpc(WS_METHODS.projectsKnowledgeWrite, (input: KnowledgeWriteInput) => {
    writes.push(input);
    pending = false;
    return Effect.succeed({ ...snapshot, revision: "review-v2", entries: [] });
  });
  return {
    writes,
    open: (writable = true) =>
      openWorkflowApp({
        route: "/",
        ...(multiple
          ? {
              projects: [
                { id: PROJECT_ID, title: "First", workspaceRoot: "/first" },
                { id: other, title: "Second", workspaceRoot: "/second" },
              ],
            }
          : {}),
        width: 1280,
        height: 800,
        permissions: AuthStandardClientScopes.filter(
          (scope) => writable || scope !== AuthFilesystemWriteScope,
        ),
        detail: () => ({
          run: {
            runId,
            title: "Verify",
            workflow: TASK_TEAM_WORKFLOW,
            version: 1,
            startedAt: at,
            updatedAt: at,
            endedAt: at,
            status: "completed",
            detail: null,
            pauses: 0,
            retired: false,
            resumesAt: null,
            parentRunId: null,
            parentStep: null,
            result: `Repaired the compact layout.\nCOX_TEAM_RESULT:${JSON.stringify({
              projectId: PROJECT_ID,
              taskId: id,
              recipe: "team",
              accepted: true,
              evidence: "Tested at 390px",
              lesson: "",
            })}`,
          },
          steps: [],
          references: [],
        }),
      }),
    [Symbol.dispose]() {
      list[Symbol.dispose]();
      read[Symbol.dispose]();
      write[Symbol.dispose]();
      useAttention.setState(useAttention.getInitialState());
      setLanguagePreference("system");
    },
  };
}

it("keeps matching task IDs separate and opens the filtered project's own delivery", async () => {
  using state = review(at, true);
  await using app = await state.open();
  await button(/Pending decisions\s*2/).click();
  const filter = page.getByRole("combobox", { name: "Project", exact: true });
  await filter.selectOptions(other);
  await button(/Second.*Awaiting acceptance/).click();
  await expect.element(page.getByText("Second project handoff")).toBeVisible();
  await expect.element(button("Accept result")).toBeEnabled();
  expect(page.getByText(/Tested at 390px/).query()).toBeNull();
  await button("Task details").click();
  await expect
    .poll(() => app.router.state.location.search)
    .toMatchObject({
      project: other,
      task: id,
      inbox: true,
    });
  await expect.element(page.getByRole("dialog", { name: title })).toBeVisible();
  expect(state.writes).toHaveLength(0);
});

it("reviews the evidence, accepts once and removes the last sidebar decision without leaving chat", async () => {
  using state = review();
  await using app = await state.open();
  await entry.click();
  await button(/Awaiting acceptance.*Review compact layout/).click();
  await expect.element(page.getByText(/Tested at 390px/)).toBeVisible();
  expect(document.body.innerText).not.toContain("COX_TEAM_RESULT:");
  const accept = button("Accept result").element();
  if (!(accept instanceof HTMLButtonElement)) throw new Error("Missing acceptance button");
  accept.click();
  accept.click();
  await expect
    .poll(() => state.writes)
    .toMatchObject([
      {
        projectId: PROJECT_ID,
        revision: "review-v1",
        change: { type: "task", id, action: "approve" },
      },
    ]);
  await expect.element(page.getByText("No decisions pending")).toBeVisible();
  expect(state.writes).toHaveLength(1);
  await button("Close").click();
  await expect.element(entry).not.toBeInTheDocument();
  expect(app.router.state.location.pathname).not.toBe("/tasks");
});

it("returns work with a reason directly on a phone without starting a run", async () => {
  using state = review();
  await using _app = await state.open();
  await page.viewport(390, 844);
  openAttention(ENVIRONMENT_ID);
  await button(/Awaiting acceptance.*Review compact layout/).click();
  await button("Return for changes").click();
  await expect.element(button("Return without sending")).toBeDisabled();
  await page.getByRole("textbox", { name: "Reason for returning" }).fill("  Recheck the menu  ");
  await button("Return without sending").click();
  await expect
    .poll(() => state.writes)
    .toMatchObject([
      { change: { type: "task", id, action: "reject", reason: "Recheck the menu" } },
    ]);
});

it("refuses a stale submission instead of acting on its replacement", async () => {
  using state = review("2026-12-31T15:00:00.000Z");
  await using _app = await state.open();
  await entry.click();
  await button(/Awaiting acceptance.*Review compact layout/).click();
  await expect.element(page.getByText("Request closed or already handled.")).toBeVisible();
  expect(button("Accept result").query()).toBeNull();
  expect(state.writes).toHaveLength(0);
});

it("shows the submitted evidence but does not offer write actions to a reader", async () => {
  using state = review();
  await using _app = await state.open(false);
  await entry.click();
  await button(/Awaiting acceptance.*Review compact layout/).click();
  await expect.element(page.getByText(/Tested at 390px/)).toBeVisible();
  expect(button("Accept result").query()).toBeNull();
  expect(button("Return for changes").query()).toBeNull();
});
