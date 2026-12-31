import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunsSnapshot,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { ENVIRONMENT_ID, openWorkflowApp, threadWithHistory } from "../../../test/workflowApp";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();
const threadRoute = (threadId: string) => `/${ENVIRONMENT_ID}/${threadId}`;

const run = (overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId: "run-1",
  workflow: "release",
  version: 1,
  title: "Release 1.4",
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(1),
  endedAt: null,
  ...overrides,
});

const snapshot = (
  runs: ReadonlyArray<WorkflowRun>,
  questions: ReadonlyArray<WorkflowQuestion> = [],
): WorkflowRunsSnapshot => ({
  workflows: [],
  runs,
  questions,
});

const question = (overrides: Partial<WorkflowQuestion> = {}): WorkflowQuestion => ({
  runId: "run-1",
  name: "ship",
  request: {
    title: "Ship 1.4?",
    choices: ["Ship", "Hold"],
    choiceDetails: [
      { value: "Hold", description: "Signals the release is not ready", requireReason: true },
    ],
    data: { body: "The release notes are ready." },
    links: [{ label: "Release notes", url: "https://example.com/release" }],
  },
  askedAt: at(2),
  thread: null,
  ...overrides,
});

describe("WorkflowChatRuns", () => {
  it("keeps controls and reports opaque over a scrolled conversation", async () => {
    const threadId = "overlay";
    const active = run({
      workflow: "cox-task-team",
      status: "waiting",
      title: "Review the project workflow",
      progress: {
        done: 1,
        failed: 0,
        step: { name: "work-2", kind: "agent", status: "running", startedAt: at(1) },
      },
    });
    const completed = run({
      runId: "done",
      status: "completed",
      title: "Previous run",
      endedAt: at(2),
      result: "Verified",
    });
    const runs = [active, completed];
    await using _app = await openWorkflowApp({
      width: 390,
      height: 844,
      threads: [threadWithHistory(threadId, 34)],
      route: threadRoute(threadId),
      snapshot: snapshot(runs),
      studio: (input) => (input.action === "thread" ? { runs } : {}),
    });
    const region = page.getByRole("region", { name: "Workflow runs in this chat" });
    await expect.element(region.getByText(active.title, { exact: true })).toBeVisible();
    await expect.element(region.getByText(completed.title, { exact: true })).toBeVisible();
    const canvas = document.createElement("canvas").getContext("2d")!;
    const alpha = (node: Element) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = getComputedStyle(node).backgroundColor;
      canvas.fillRect(0, 0, 1, 1);
      return canvas.getImageData(0, 0, 1, 1).data[3];
    };
    const panel = region.element();
    const root = document.documentElement;
    const dark = root.classList.contains("dark");
    try {
      for (const theme of ["light", "dark"]) {
        root.classList.toggle("dark", theme === "dark");
        for (const width of [390, 1366]) {
          await page.viewport(width, 844);
          let scroller = document.querySelector<HTMLElement>("[data-timeline-root]");
          while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
            scroller = scroller.parentElement;
          if (!scroller) throw new Error("Missing scrollable conversation");
          scroller.scrollTop = Math.floor(scroller.scrollHeight / 2);
          await expect
            .element(page.getByRole("button", { name: "Scroll to end", exact: true }))
            .toBeVisible();
          const cards = panel.querySelectorAll("article");
          expect(cards).toHaveLength(2);
          for (const element of [panel.closest("[data-workflow-chat]")!, panel, ...cards]) {
            expect(alpha(element)).toBe(255);
          }
          expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
        }
      }
    } finally {
      root.classList.toggle("dark", dark);
    }
  });

  it.each([false, true])("dismisses without retrying (existing run: %s)", async (existing) => {
    const threadId = "thread-runs-dismiss";
    let loads = 0;
    const actions: string[] = [];
    await using _app = await openWorkflowApp({
      width: existing ? 1440 : 390,
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      studio: (input) => {
        if (input.action !== "thread") return {};
        loads += 1;
        if (existing && loads === 1) return { runs: [run()] };
        throw new Error("The workflow request was cancelled.");
      },
      onAction: (method) => {
        actions.push(method);
      },
    });
    const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
    if (existing) await userEvent.click(runs.getByRole("button", { name: "Pause", exact: true }));
    await expect.element(runs.getByRole("alert")).toBeVisible();
    await expect.element(runs.getByRole("button", { name: "Try again" })).toBeVisible();
    const before = loads;
    await userEvent.click(runs.getByRole("button", { name: "Dismiss error" }));
    await expect.element(runs.getByRole("alert")).not.toBeInTheDocument();
    if (existing) {
      await expect.element(runs.getByText("Release 1.4", { exact: true })).toBeVisible();
    } else {
      await expect.element(runs).not.toBeInTheDocument();
    }
    expect(loads).toBe(before);
    expect(actions).toEqual([]);
  });

  it("shows progress, controls, links, and inline answers with a required reason", async () => {
    const threadId = "thread-runs-progress";
    const studioCalls: WorkflowStudioInput[] = [];
    const actions: Array<{ readonly method: string; readonly input: unknown }> = [];
    const detailCalls: string[] = [];
    const paused = run({
      status: "paused",
      detail: "Waiting for a person",
      subject: {
        kind: "url",
        key: "release-notes",
        address: { url: "https://example.com/release" },
        title: "Release page",
        url: "https://example.com/release",
      },
      progress: {
        done: 1,
        failed: 0,
        step: { name: "prepare", kind: "step", status: "completed", startedAt: at(1) },
      },
    });
    await using app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      snapshot: snapshot([], [question({ thread: { threadId: "agent-1", environmentId: null } })]),
      detail: (runId) => {
        detailCalls.push(runId);
        return { run: paused, steps: [], references: [] };
      },
      studio: (input) => {
        studioCalls.push(input);
        return input.action === "thread" ? { runs: [paused] } : {};
      },
      onAction: (method, input) => {
        actions.push({ method, input });
      },
    });
    const { screen } = app;
    await expect.element(screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();

    const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
    await expect.element(runs.getByText("Release 1.4", { exact: true })).toBeVisible();
    await expect.element(runs.getByText("On prepare", { exact: true })).toBeVisible();
    await expect.element(runs.getByText("1 finished", { exact: true })).toBeVisible();
    await expect.element(runs.getByText("Waiting for a person", { exact: true })).toBeVisible();
    await expect.element(runs.getByText("Ship 1.4?", { exact: true })).toBeVisible();
    await expect
      .element(runs.getByText("The release notes are ready.", { exact: true }))
      .toBeVisible();
    await expect
      .element(runs.getByRole("link", { name: "Release page" }))
      .toHaveAttribute("href", "https://example.com/release");
    await expect
      .element(runs.getByRole("link", { name: "Release notes" }))
      .toHaveAttribute("href", "https://example.com/release");
    await expect
      .element(runs.getByRole("link", { name: "Open agent thread" }))
      .toHaveAttribute("href", `/${ENVIRONMENT_ID}/agent-1`);
    await expect
      .element(runs.getByRole("link", { name: "Open Workflows", exact: true }))
      .toHaveAttribute("href", `/workflows?env=${ENVIRONMENT_ID}`);
    await expect
      .element(runs.getByRole("link", { name: "Open run", exact: true }))
      .toHaveAttribute("href", `/workflows?env=${ENVIRONMENT_ID}&run=run-1`);

    await userEvent.click(runs.getByRole("button", { name: "Resume", exact: true }));
    await expect.poll(() => actions.length).toBe(1);
    expect(actions[0]).toEqual({
      method: WS_METHODS.workflowsResume,
      input: { runId: "run-1" },
    });

    await userEvent.click(runs.getByRole("button", { name: "Stop", exact: true }));
    await expect.poll(() => actions.length).toBe(2);
    expect(actions[1]).toEqual({
      method: WS_METHODS.workflowsCancel,
      input: { runId: "run-1" },
    });

    await userEvent.click(runs.getByRole("button", { name: "Hold", exact: true }));
    const reason = runs.getByRole("textbox", { name: "Reason for Ship 1.4?" });
    await expect.element(reason).toBeVisible();
    await expect.element(runs.getByText("Hold needs a reason.", { exact: true })).toBeVisible();
    const sendAnswer = runs.getByRole("button", { name: "Send answer", exact: true });
    await expect.element(sendAnswer).toBeDisabled();
    expect(actions).toHaveLength(2);
    await userEvent.fill(reason, "Not ready for release");
    await expect.element(sendAnswer).toBeEnabled();
    await userEvent.click(sendAnswer);
    await expect.poll(() => actions.length).toBe(3);
    expect(actions[2]).toEqual({
      method: WS_METHODS.workflowsAnswer,
      input: {
        runId: "run-1",
        name: "ship",
        choice: "Hold",
        reason: "Not ready for release",
      },
    });
    expect(studioCalls).toEqual([{ action: "thread", threadId }]);
    expect(detailCalls).toEqual([]);
  });

  it("does not load workflow runs when workflows are off or the studio is not authorized", async () => {
    const offCalls: WorkflowStudioInput[] = [];
    {
      const threadId = "thread-runs-off";
      await using app = await openWorkflowApp({
        threads: [threadWithHistory(threadId, 1)],
        route: threadRoute(threadId),
        settings: { workflowsEnabled: false },
        snapshot: snapshot([run()], [question()]),
        studio: (input) => {
          offCalls.push(input);
          return { runs: [run()] };
        },
      });
      await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
      await expect
        .element(app.screen.getByRole("region", { name: "Workflow runs in this chat" }))
        .not.toBeInTheDocument();
      expect(offCalls).toEqual([]);
    }

    const deniedCalls: WorkflowStudioInput[] = [];
    {
      const threadId = "thread-runs-denied";
      await using app = await openWorkflowApp({
        threads: [threadWithHistory(threadId, 1)],
        route: threadRoute(threadId),
        permissions: [AuthOrchestrationReadScope],
        snapshot: snapshot([run()], [question()]),
        studio: (input) => {
          deniedCalls.push(input);
          return { runs: [run()] };
        },
      });
      await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
      await expect
        .element(app.screen.getByRole("region", { name: "Workflow runs in this chat" }))
        .not.toBeInTheDocument();
      expect(deniedCalls).toEqual([]);
    }
  });

  it("loads the full latest report, collapses older history, and keeps collapsed history unqueried", async () => {
    const threadId = "thread-runs-history";
    const newest = run({
      runId: "new",
      title: "New report",
      status: "completed",
      endedAt: at(5),
      updatedAt: at(5),
      result: { summary: "Preview newest report" },
    });
    const older = run({
      runId: "old",
      title: "Older report",
      status: "completed",
      endedAt: at(4),
      updatedAt: at(4),
      result: { summary: "Preview older report" },
    });
    const fullNewest = { ...newest, result: { summary: "Full newest report" } };
    const fullOlder = { ...older, result: { summary: "Full older report" } };
    const detailCalls: string[] = [];
    await using app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      snapshot: snapshot([newest, older]),
      studio: (input) => (input.action === "thread" ? { runs: [newest, older] } : {}),
      detail: (runId) => {
        detailCalls.push(runId);
        return {
          run: runId === "new" ? fullNewest : fullOlder,
          steps: [],
          references: [],
        };
      },
    });
    const { screen } = app;
    const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
    await expect.element(runs.getByText("New report", { exact: true })).toBeVisible();
    const compactTrigger = runs.getByRole("button", { name: /Compact report/ });
    await expect.element(compactTrigger).toBeVisible();
    await expect.element(compactTrigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.textContent).not.toContain("Preview newest report");
    expect(screen.container.textContent).not.toContain("Full newest report");

    await userEvent.click(runs.getByRole("button", { name: "Complete report" }));
    const dialog = page.getByRole("dialog", { name: "Workflow report: New report" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog).toMatchTextContent(/Full newest report/);
    expect(dialog.element().textContent).not.toContain("Preview newest report");
    await userEvent.click(page.getByRole("button", { name: "Close", exact: true }));
    await expect.element(dialog).not.toBeInTheDocument();

    await userEvent.click(compactTrigger);
    await expect.element(runs.getByText(/Full newest report/)).toBeVisible();
    expect(screen.container.textContent).not.toContain("Preview newest report");

    expect(detailCalls).not.toContain("old");
    const history = runs.getByRole("button", { name: /History/ });
    await expect.element(history).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(history);
    await expect.poll(() => detailCalls.includes("old")).toBe(true);
    await expect.element(runs.getByText("Older report", { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Full older report");
    await userEvent.click(runs.getByRole("button", { name: /Compact report/ }).nth(1));
    await expect.element(runs.getByText(/Full older report/)).toBeVisible();
    expect(screen.container.textContent).not.toContain("Preview older report");
  });

  it("shows loading, error, retry, and recovered states for the full report", async () => {
    const threadId = "thread-runs-retry";
    const completed = run({
      runId: "new",
      title: "New report",
      status: "completed",
      endedAt: at(5),
      updatedAt: at(5),
      result: { summary: "Preview" },
    });
    const full = { ...completed, result: { summary: "Recovered full report" } };
    const detailCalls: string[] = [];
    const waiting: Array<(reason: Error) => void> = [];
    let recovered = false;
    await using _app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      snapshot: snapshot([completed]),
      studio: (input) => (input.action === "thread" ? { runs: [completed] } : {}),
      detail: (runId) => {
        detailCalls.push(runId);
        if (recovered) return { run: full, steps: [], references: [] };
        return new Promise<WorkflowRunDetail>((_resolve, reject) => {
          waiting.push(reject);
        });
      },
    });
    const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
    await expect.element(runs.getByText("Loading the full report…", { exact: true })).toBeVisible();
    await expect.poll(() => detailCalls.includes("new")).toBe(true);
    await expect.poll(() => waiting.length).toBeGreaterThan(0);
    for (const fail of waiting.splice(0)) fail(new Error("Permission denied for this run."));

    await expect
      .element(runs.getByRole("alert"))
      .toMatchTextContent(/Permission denied for this run\./);
    const callsBeforeRetry = detailCalls.length;
    recovered = true;
    await userEvent.click(runs.getByRole("button", { name: "Try again", exact: true }));
    await expect.poll(() => detailCalls.length).toBeGreaterThan(callsBeforeRetry);
    const compactTrigger = runs.getByRole("button", { name: /Compact report/ });
    await expect.element(compactTrigger).toBeVisible();
    await userEvent.click(compactTrigger);
    await expect.element(runs.getByText(/Recovered full report/)).toBeVisible();
  });

  it("keeps a long inline result collapsed by default and shows the complete report on demand", async () => {
    const threadId = "thread-runs-long";
    const longMarker = "LONG-REPORT-MARKER";
    const longText = `${longMarker} ${"detail ".repeat(4000)}`;
    const newest = run({
      runId: "new",
      title: "Long report",
      status: "completed",
      endedAt: at(5),
      updatedAt: at(5),
      result: { summary: "Preview" },
    });
    const full = { ...newest, result: { summary: longText } };
    await using app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      snapshot: snapshot([newest]),
      studio: (input) => (input.action === "thread" ? { runs: [newest] } : {}),
      detail: () => ({ run: full, steps: [], references: [] }),
    });
    const { screen } = app;
    const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
    const compactTrigger = runs.getByRole("button", { name: /Compact report/ });
    await expect.element(compactTrigger).toBeVisible();
    expect(screen.container.textContent).not.toContain(longMarker);

    await userEvent.click(runs.getByRole("button", { name: "Complete report" }));
    const dialog = page.getByRole("dialog", { name: "Workflow report: Long report" });
    await expect.element(dialog).toBeVisible();
    const completeText = dialog.element().textContent ?? "";
    expect(completeText).toContain(longMarker);
    expect((completeText.match(/detail/g) ?? []).length).toBeGreaterThan(3000);
    await userEvent.click(page.getByRole("button", { name: "Close", exact: true }));
    await expect.element(dialog).not.toBeInTheDocument();

    await userEvent.click(compactTrigger);
    const inlineText = runs.element().textContent ?? "";
    expect(inlineText).toContain(longMarker);
    expect((inlineText.match(/detail/g) ?? []).length).toBeGreaterThan(3000);
  });

  it("merges a completed live run over its mapped run and loads the full persisted report without refetching the thread", async () => {
    const threadId = "thread-runs-mapped";
    const mapped = run({
      status: "running",
      endedAt: null,
      result: { summary: "Mapped preview" },
    });
    const completed = run({
      status: "completed",
      endedAt: at(4),
      updatedAt: at(4),
      result: { summary: "Preview result" },
    });
    const liveCompleted = { ...completed, result: { summary: "Live preview result" } };
    const full = { ...completed, result: { summary: "Full persisted report" } };
    const studioCalls: WorkflowStudioInput[] = [];
    const detailCalls: string[] = [];
    await using app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      snapshot: snapshot([liveCompleted]),
      studio: (input) => {
        studioCalls.push(input);
        return input.action === "thread" ? { runs: [mapped] } : {};
      },
      detail: (runId) => {
        detailCalls.push(runId);
        return { run: full, steps: [], references: [] };
      },
    });
    const { screen } = app;
    const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
    const compactTrigger = runs.getByRole("button", { name: /Compact report/ });
    await expect.element(compactTrigger).toBeVisible();
    expect(screen.container.textContent).not.toContain("Live preview result");
    expect(screen.container.textContent).not.toContain("Preview result");

    await userEvent.click(runs.getByRole("button", { name: "Complete report" }));
    const dialog = page.getByRole("dialog", { name: "Workflow report: Release 1.4" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog).toMatchTextContent(/Full persisted report/);
    expect(dialog.element().textContent).not.toContain("Preview result");
    expect(studioCalls).toEqual([{ action: "thread", threadId }]);
    expect(detailCalls).toContain("run-1");
  });

  it("offers saving a completed report as a project note only after the full result resolves", async () => {
    const threadId = "thread-runs-note-complete";
    const completed = run({
      runId: "new",
      title: "Completed report",
      status: "completed",
      endedAt: at(5),
      updatedAt: at(5),
      result: { summary: "Preview result" },
    });
    const full = { ...completed, result: { summary: "Full completed report" } };
    const waiting: Array<(value: WorkflowRunDetail) => void> = [];
    await using app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      snapshot: snapshot([completed]),
      studio: (input) => (input.action === "thread" ? { runs: [completed] } : {}),
      detail: () => {
        let resolve!: (value: WorkflowRunDetail) => void;
        const promise = new Promise<WorkflowRunDetail>((settle) => {
          resolve = settle;
        });
        waiting.push(resolve);
        return promise;
      },
    });
    const { screen } = app;
    const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
    await expect.element(runs.getByText("Loading the full report…", { exact: true })).toBeVisible();
    await expect
      .element(runs.getByRole("button", { name: "Save as project note" }))
      .not.toBeInTheDocument();

    await userEvent.click(runs.getByRole("button", { name: "Complete report" }));
    const dialog = page.getByRole("dialog", { name: "Workflow report: Completed report" });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByText("Loading the full report…", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Save as project note" }))
      .not.toBeInTheDocument();

    await expect.poll(() => waiting.length).toBeGreaterThan(0);
    for (const resolve of waiting.splice(0)) {
      resolve({ run: full, steps: [], references: [] });
    }
    await expect.element(dialog.getByText(/Full completed report/)).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Save as project note" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Close", exact: true }));
    await expect.element(dialog).not.toBeInTheDocument();

    expect(screen.container.textContent).not.toContain("Preview result");
    const compactTrigger = runs.getByRole("button", { name: /Compact report/ });
    await expect.element(compactTrigger).toBeVisible();
    await userEvent.click(compactTrigger);
    await expect.element(runs.getByText(/Full completed report/)).toBeVisible();
    await expect
      .element(runs.getByRole("button", { name: "Save as project note" }))
      .not.toBeInTheDocument();
  });

  it("does not offer saving a stopped or resultless report as a project note", async () => {
    {
      const threadId = "thread-runs-note-stopped";
      const stopped = run({
        runId: "new",
        title: "Stopped report",
        status: "stopped",
        endedAt: at(5),
        updatedAt: at(5),
        result: { summary: "Preview stopped" },
      });
      const full = { ...stopped, result: { summary: "Stopped full report" } };
      await using _app = await openWorkflowApp({
        threads: [threadWithHistory(threadId, 1)],
        route: threadRoute(threadId),
        snapshot: snapshot([stopped]),
        studio: (input) => (input.action === "thread" ? { runs: [stopped] } : {}),
        detail: () => ({ run: full, steps: [], references: [] }),
      });
      const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
      await expect.element(runs.getByRole("button", { name: /Compact report/ })).toBeVisible();
      await userEvent.click(runs.getByRole("button", { name: "Complete report" }));
      const dialog = page.getByRole("dialog", { name: "Workflow report: Stopped report" });
      await expect.element(dialog.getByText(/Stopped full report/)).toBeVisible();
      await expect
        .element(dialog.getByRole("button", { name: "Save as project note" }))
        .not.toBeInTheDocument();
    }

    {
      const threadId = "thread-runs-note-empty";
      const completed = run({
        runId: "new",
        title: "Empty report",
        status: "completed",
        endedAt: at(5),
        updatedAt: at(5),
        result: { summary: "Preview empty" },
      });
      const full = { ...completed, result: null };
      await using _app = await openWorkflowApp({
        threads: [threadWithHistory(threadId, 1)],
        route: threadRoute(threadId),
        snapshot: snapshot([completed]),
        studio: (input) => (input.action === "thread" ? { runs: [completed] } : {}),
        detail: () => ({ run: full, steps: [], references: [] }),
      });
      const runs = page.getByRole("region", { name: "Workflow runs in this chat" });
      await expect
        .element(runs.getByText("This run ended without a result.", { exact: true }))
        .toBeVisible();
      const completeReport = runs.getByRole("button", { name: "Complete report" });
      await expect.element(completeReport).toBeVisible();
      await expect
        .element(runs.getByRole("button", { name: "Save as project note" }))
        .not.toBeInTheDocument();
      await userEvent.click(completeReport);
      const dialog = page.getByRole("dialog", { name: "Workflow report: Empty report" });
      await expect
        .element(dialog.getByText("This run ended without a result.", { exact: true }))
        .toBeVisible();
      await expect
        .element(dialog.getByRole("button", { name: "Save as project note" }))
        .not.toBeInTheDocument();
    }
  });

  it("labels classified terminal outcomes with reasons and keeps unclassified statuses", async () => {
    const threadId = "thread-runs-outcomes";
    const blocked = run({
      runId: "blocked",
      workflow: "upstream-port",
      title: "Blocked port",
      status: "completed",
      startedAt: at(1),
      endedAt: at(5),
      updatedAt: at(5),
      result: {
        workflow: "upstream-port",
        status: "stopped",
        reason: "Port stopped: merge conflict",
      },
    });
    const failed = run({
      runId: "failed",
      workflow: "upstream-port",
      title: "Failed port",
      status: "completed",
      startedAt: at(1),
      endedAt: at(4),
      updatedAt: at(4),
      result: {
        workflow: "upstream-port",
        status: "merge-failed",
        reason: "Merge failed: tests red",
      },
    });
    const partial = run({
      runId: "partial",
      workflow: "upstream-port",
      title: "Partial port",
      status: "completed",
      startedAt: at(1),
      endedAt: at(3),
      updatedAt: at(3),
      result: {
        workflow: "upstream-port",
        status: "release-preflight-blocked",
        outcome: "partial",
        reason: "Release preflight blocked: tag exists",
      },
    });
    const ordinary = run({
      runId: "ordinary",
      title: "Ordinary report",
      status: "completed",
      startedAt: at(1),
      endedAt: at(2),
      updatedAt: at(2),
      result: { summary: "Ordinary summary" },
    });
    const runs = [blocked, failed, partial, ordinary];
    await using app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      snapshot: snapshot(runs),
      studio: (input) => (input.action === "thread" ? { runs } : {}),
      detail: (runId) => {
        const found = runs.find((candidate) => candidate.runId === runId) ?? blocked;
        return { run: found, steps: [], references: [] };
      },
    });
    const runsRegion = page.getByRole("region", { name: "Workflow runs in this chat" });

    await expect.element(runsRegion.getByText("Blocked port", { exact: true })).toBeVisible();
    await expect.element(runsRegion.getByText("Blocked", { exact: true })).toBeVisible();
    await expect
      .element(runsRegion.getByText("Port stopped: merge conflict", { exact: true }).first())
      .toBeVisible();

    await userEvent.click(runsRegion.getByRole("button", { name: /History/ }));
    await expect.element(runsRegion.getByText("Failed port", { exact: true })).toBeVisible();
    await expect.element(runsRegion.getByText("Failed", { exact: true })).toBeVisible();
    await expect.element(runsRegion.getByText("Partial port", { exact: true })).toBeVisible();
    await expect
      .element(runsRegion.getByText("Partially completed", { exact: true }))
      .toBeVisible();
    await expect.element(runsRegion.getByText("Ordinary report", { exact: true })).toBeVisible();
    await expect.element(runsRegion.getByText("Completed", { exact: true })).toBeVisible();
    await expect
      .element(runsRegion.getByText("Merge failed: tests red", { exact: true }).first())
      .toBeVisible();
    await expect
      .element(
        runsRegion.getByText("Release preflight blocked: tag exists", { exact: true }).first(),
      )
      .toBeVisible();
    void app;
  });

  it("shows pending questions first in the real sidebar badge and opens Workflows from it", async () => {
    const activeThreadId = "thread-runs-badge";
    {
      await using app = await openWorkflowApp({
        route: threadRoute(activeThreadId),
        threads: [threadWithHistory(activeThreadId, 1)],
        snapshot: snapshot([run()]),
      });
      await expect
        .element(app.screen.getByText("1 active workflow run", { exact: true }))
        .toBeInTheDocument();
      const sidebarElement = document.querySelector<HTMLElement>('[data-slot="sidebar"]');
      expect(sidebarElement).not.toBeNull();
      const badgeElement = sidebarElement!.querySelector<HTMLElement>(
        '[data-slot="workflow-chat-badge"]',
      );
      expect(badgeElement).not.toBeNull();
      const badge = page.elementLocator(badgeElement!);
      await expect.element(badge).toBeVisible();
      await expect.element(badge).toMatchTextContent(/1 active workflow run/);
      await expect.element(badge.getByText("1", { exact: true })).toBeVisible();
      const sidebar = page.elementLocator(sidebarElement!);
      await userEvent.click(sidebar.getByRole("button", { name: "Workflows", exact: true }));
      await expect.poll(() => app.router.state.location.pathname).toBe("/workflows");
    }

    const questionThreadId = "thread-runs-badge-questions";
    {
      await using app = await openWorkflowApp({
        route: threadRoute(questionThreadId),
        threads: [threadWithHistory(questionThreadId, 1)],
        snapshot: {
          workflows: [],
          runs: [run()],
          questions: [question()],
          unlisted: { runs: 1, questions: 2 },
        },
      });
      await expect
        .element(app.screen.getByText("3 workflow questions need you", { exact: true }))
        .toBeInTheDocument();
      const sidebarElement = document.querySelector<HTMLElement>('[data-slot="sidebar"]');
      expect(sidebarElement).not.toBeNull();
      const badgeElement = sidebarElement!.querySelector<HTMLElement>(
        '[data-slot="workflow-chat-badge"]',
      );
      expect(badgeElement).not.toBeNull();
      const badge = page.elementLocator(badgeElement!);
      await expect.element(badge).toBeVisible();
      await expect.element(badge).toMatchTextContent(/3 workflow questions need you/);
      await expect.element(badge.getByText("3", { exact: true })).toBeVisible();
      expect(badge.element().textContent).not.toContain("active workflow run");
    }

    const offThreadId = "thread-runs-badge-off";
    {
      await using app = await openWorkflowApp({
        route: threadRoute(offThreadId),
        threads: [threadWithHistory(offThreadId, 1)],
        snapshot: snapshot([run()], [question()]),
        settings: { workflowsEnabled: false },
      });
      await expect.element(app.screen.getByText(`Answer 0 for ${offThreadId}.`)).toBeVisible();
      expect(
        document.querySelector('[data-slot="sidebar"] [data-slot="workflow-chat-badge"]'),
      ).toBeNull();
    }
  });
});
