import { EnvironmentId, type WorkflowRun, type WorkflowStep } from "@t3tools/contracts";
import { buildWorkflowFeed, buildWorkflowTimeline } from "@t3tools/client-runtime/workflows";
import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { WorkflowTimeline } from "./WorkflowRunFeed";

const environmentId = EnvironmentId.make("laptop");
const base = Date.UTC(2026, 11, 1, 12, 0, 0);
const at = (ms: number) => new Date(base + ms).toISOString();
const nowMs = base + 10_000;

const workflowRun = (status: WorkflowRun["status"], endedAt: string | null): WorkflowRun => ({
  runId: "rolling",
  workflow: "batch-review",
  version: 1,
  title: "Nightly batch",
  status,
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: endedAt ?? at(9000),
  endedAt,
});

const step = (
  name: string,
  startMs: number,
  endMs: number | null,
  kind: WorkflowStep["kind"] = "step",
): WorkflowStep => ({
  name,
  kind,
  status: endMs === null ? "running" : "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: at(startMs),
  endedAt: endMs === null ? null : at(endMs),
});

const schedule: ReadonlyArray<readonly [string, number, number]> = [
  ["task-1", 0, 3000],
  ["task-2", 0, 3100],
  ["task-3", 0, 3200],
  ["task-4", 3000, 6000],
  ["task-5", 3100, 6100],
  ["task-6", 3200, 6200],
  ["task-7", 6000, 9000],
  ["task-8", 6100, 9100],
  ["task-9", 6200, 9200],
];

const completed = (count: number) =>
  schedule.slice(0, count).map(([name, start, end]) => step(name, start, end));

const rolling = [...completed(7), step("task-8", 6100, null)];
const mixed = [step("worker", 6100, null, "agent"), step("approval", 6200, null, "ask")];

function Timeline({
  run,
  steps,
}: {
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
}) {
  const errorRef = useRef<HTMLButtonElement>(null);
  return (
    <div className="@container/feed w-full min-w-0">
      <WorkflowTimeline
        environmentId={environmentId}
        rows={buildWorkflowFeed(buildWorkflowTimeline({ run, steps, children: [], nowMs }))}
        node={{ run, children: [], questions: [] }}
        nowMs={nowMs}
        focus={null}
        onPick={vi.fn()}
        loose={[]}
        paused={false}
        end={run.endedAt === null ? null : "Finished"}
        openedAtMs={nowMs}
        current={null}
        errorName={null}
        errorPause={false}
        errorRef={errorRef}
      />
    </div>
  );
}

function language(next: "en" | "zh") {
  setLanguagePreference(next);
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

async function viewport(width: number, height: number) {
  const previousWidth = window.innerWidth;
  const previousHeight = window.innerHeight;
  await browserPage.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => browserPage.viewport(previousWidth, previousHeight),
  };
}

function clippedHorizontally(element: Element): boolean {
  const box = element.getBoundingClientRect();
  if (box.left < -0.5 || box.right > window.innerWidth + 0.5) return true;
  if (element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 0.5) return true;
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.overflowX === "visible") continue;
    const bounds = parent.getBoundingClientRect();
    if (box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5) return true;
  }
  return false;
}

describe("WorkflowRunFeed parallel work", () => {
  it("counts started, peak and running", async () => {
    using _language = language("en");
    await using screen = await render(
      <Timeline run={workflowRun("running", null)} steps={rolling} />,
    );

    await expect.element(screen.getByText("8 started")).toBeVisible();
    await expect.element(screen.getByText("Peak concurrency: 3")).toBeVisible();
    await expect.element(screen.getByText("1 running")).toBeVisible();
    await expect.element(screen.getByText("8 in parallel")).not.toBeInTheDocument();
    await expect.element(screen.getByText("8 running")).not.toBeInTheDocument();
  });

  it("writes the counts in Chinese", async () => {
    using _language = language("zh");
    await using screen = await render(
      <Timeline run={workflowRun("running", null)} steps={rolling} />,
    );

    await expect.element(screen.getByText("已启动 8 项")).toBeVisible();
    await expect.element(screen.getByText("峰值并行 3 项")).toBeVisible();
    await expect.element(screen.getByText("1 项运行中")).toBeVisible();
    await expect.element(screen.getByText("8 项并行")).not.toBeInTheDocument();
    await expect.element(screen.getByText("8 项运行中")).not.toBeInTheDocument();
  });

  it("recounts on rerender and completion", async () => {
    using _language = language("en");
    const live = workflowRun("running", null);
    await using screen = await render(<Timeline run={live} steps={rolling} />);
    await expect.element(screen.getByText("1 running")).toBeVisible();

    await screen.rerender(<Timeline run={live} steps={[...rolling, step("task-9", 6200, null)]} />);
    await expect.element(screen.getByText("9 started")).toBeVisible();
    await expect.element(screen.getByText("2 running")).toBeVisible();
    await expect.element(screen.getByText("Peak concurrency: 3")).toBeVisible();
    await expect.element(screen.getByText("1 running")).not.toBeInTheDocument();

    await screen.rerender(
      <Timeline run={workflowRun("completed", at(9200))} steps={completed(9)} />,
    );
    await expect.element(screen.getByText("9 started")).toBeVisible();
    await expect.element(screen.getByText("Peak concurrency: 3")).toBeVisible();
    await expect.element(screen.getByText("2 running")).not.toBeInTheDocument();
    await expect.element(screen.getByText("0 running")).not.toBeInTheDocument();
  });

  it("shows running beside waiting", async () => {
    using _language = language("en");
    await using screen = await render(
      <Timeline run={workflowRun("running", null)} steps={mixed} />,
    );

    await expect.element(screen.getByText("2 started")).toBeVisible();
    await expect.element(screen.getByText("1 running")).toBeVisible();
    await expect.element(screen.getByText("1 waiting")).toBeVisible();
  });

  it("keeps labels inside a narrow viewport", async () => {
    using _language = language("en");
    await using _viewport = await viewport(390, 760);
    await using screen = await render(
      <Timeline run={workflowRun("running", null)} steps={rolling} />,
    );

    for (const label of ["8 started", "Peak concurrency: 3", "1 running"]) {
      const count = screen.getByText(label);
      await expect.element(count).toBeVisible();
      expect(clippedHorizontally(count.element())).toBe(false);
    }
    const nav = screen.getByRole("navigation", { name: "Steps so far" }).element();
    expect(nav.scrollWidth).toBeLessThanOrEqual(nav.clientWidth + 0.5);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 0.5);
  });
});
