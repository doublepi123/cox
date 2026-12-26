import type {
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunDetail,
  WorkflowStep,
  WorkflowStudioEntry,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ENVIRONMENT_ID, openWorkflowApp, threadWithHistory } from "../../../test/workflowApp";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();

const entry: WorkflowStudioEntry = {
  name: "release",
  version: 2,
  file: "release.ts",
  fingerprint: "release-v2",
  schema: { type: "object" },
  description: "Ship a release.",
  phases: ["Prepare", "Publish"],
  triggers: ["daily at 09:00"],
  enabled: false,
};

const run = (overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId: "run-1",
  workflow: "release",
  version: 2,
  title: "Release 2.4",
  status: "waiting",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(0),
  endedAt: null,
  ...overrides,
});

const question: WorkflowQuestion = {
  runId: "run-1",
  name: "publish",
  request: { title: "Publish report?", choices: ["Publish", "Discard"] },
  askedAt: at(1),
  thread: null,
};

const collect: WorkflowStep = {
  name: "collect",
  kind: "step",
  status: "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: [
    { upstream: "OMP", recommendation: "fix" },
    { upstream: "Claude", recommendation: "keep" },
  ],
  said: null,
  startedAt: at(0),
  endedAt: at(1),
};

describe("WorkflowInbox empty states", () => {
  it("shows the no-runs state with a library CTA when definitions exist but nothing has run", async () => {
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries: [entry] } : {}),
      snapshot: {
        workflows: [{ name: "release", version: 2, triggers: ["daily at 09:00"] }],
        runs: [],
        questions: [],
      },
    });

    await expect.element(app.screen.getByText("No workflow runs yet")).toBeVisible();
    expect(app.screen.getByText("No run matches the filter.").query()).toBeNull();
    await userEvent.click(
      app.screen.getByRole("button", { name: "Open workflow library", exact: true }),
    );
    const dialog = page.getByRole("dialog", { name: "Workflow library" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();
  });

  it("keeps the filtered empty state apart from Needs you", async () => {
    await using app = await openWorkflowApp({
      snapshot: {
        workflows: [],
        runs: [run({ status: "completed", endedAt: at(1) })],
        questions: [],
      },
    });

    const filter = app.screen.getByRole("searchbox", { name: "Filter runs" });
    await filter.fill("no such run");
    await expect.element(app.screen.getByText("No run matches the filter.")).toBeVisible();

    await userEvent.click(app.screen.getByRole("button", { name: "Needs you", exact: true }));
    await expect.element(app.screen.getByText("Nothing waits on you.")).toBeVisible();
  });
});

describe("WorkflowInbox decision evidence", () => {
  it("reveals a transcript's side chat on its thread page", async () => {
    const parent = threadWithHistory("workflow-parent", 1);
    const child = {
      ...threadWithHistory("workflow-child", 1),
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "fork" as const,
        sideChat: true,
      },
    };
    const pane = encodeURIComponent(JSON.stringify([{ thread: parent.id }]));
    await using app = await openWorkflowApp({
      route: `/workflows?run=run-1&pane=${pane}`,
      snapshot: { workflows: [], runs: [run()], questions: [question] },
      threads: [parent, child],
    });
    await expect.element(app.screen.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
    const { useRightPanelStore } = await import("../../rightPanelStore");
    useRightPanelStore
      .getState()
      .openSideChat({ environmentId: ENVIRONMENT_ID, threadId: parent.id }, child.id);
    await expect.element(app.screen.getByText(`Answer 0 for ${child.id}.`)).toBeVisible();
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${parent.id}`);
  });

  it("summarizes structured step arrays on a phone, keeps keyboard decisions, and reads the full report from the run", async () => {
    const waiting = run();
    const detail = (): WorkflowRunDetail => ({
      run: waiting,
      steps: [collect],
      references: [],
    });
    await using app = await openWorkflowApp({
      width: 390,
      height: 760,
      route: "/workflows?run=run-1",
      snapshot: { workflows: [], runs: [waiting], questions: [question] },
      detail,
    });

    const summary = app.screen.getByText(
      "Upstream: OMP, Recommendation: fix; Upstream: Claude, Recommendation: keep",
    );
    await expect.element(summary).toBeVisible();
    expect(app.screen.getByText(/\[\{"upstream"/).query()).toBeNull();
    expect(summary.element().scrollWidth).toBeLessThanOrEqual(summary.element().clientWidth);

    await userEvent.keyboard("1");
    await expect.element(app.screen.getByText(/Answer Publish\?/)).toBeVisible();

    await userEvent.click(app.screen.getByRole("button", { name: /Open run/ }));
    const report = app.screen.getByRole("table");
    await expect.element(report).toBeVisible();
    await expect.element(report.getByText("fix", { exact: true })).toBeVisible();
  });
});
