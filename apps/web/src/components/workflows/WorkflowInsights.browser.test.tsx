import {
  EnvironmentId,
  WS_METHODS,
  type WorkflowInspection,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStep,
  type WorkflowStudioInput,
  type WorkflowStudioResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { setLanguagePreference } from "../../i18n";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { act, render } from "../../../test/render";
import { answerRpc, ENVIRONMENT_ID, openWorkflowApp } from "../../../test/workflowApp";

// Loaded after the harness registers its driver mock; a static import would load the driver first.
const { WorkflowInsightsView } = await import("./WorkflowInsights");
// App runtime modules load after the harness registers its driver mock.
const { serverEnvironment } = await import("../../state/server");

type InspectRun = (runId: string) => Promise<WorkflowInspection | undefined>;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const run = (overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId: "run-1",
  workflow: "release",
  version: 1,
  title: "Release",
  status: "completed",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:01:00.000Z",
  endedAt: "2026-01-01T00:01:00.000Z",
  ...overrides,
});

const step = (name: string, status: WorkflowStep["status"] = "completed"): WorkflowStep => ({
  name,
  kind: "step",
  status,
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  endedAt: status === "running" ? null : "2026-01-01T00:00:10.000Z",
});

const inspection = (overrides: Partial<WorkflowInspection> = {}): WorkflowInspection => ({
  origin: "manual",
  logs: [],
  ...overrides,
});

const snapshotOf = (...runs: WorkflowRun[]) => ({
  workflows: [],
  runs,
  questions: [],
});

const runRoute = (runId: string) => `/workflows?env=${ENVIRONMENT_ID}&run=${runId}`;

function language(next: "en" | "zh") {
  setLanguagePreference(next);
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

function insightsView({
  environmentId = ENVIRONMENT_ID,
  run: current,
  steps,
  onOpenThread = () => {},
  allowed = true,
  inspectRun,
}: {
  readonly environmentId?: EnvironmentId;
  readonly run: WorkflowRun;
  readonly steps: readonly WorkflowStep[];
  readonly onOpenThread?: (thread: {
    readonly threadId: string;
    readonly environmentId: string | null;
  }) => void;
  readonly allowed?: boolean;
  readonly inspectRun: InspectRun;
}) {
  return (
    <AppAtomRegistryProvider>
      <WorkflowInsightsView
        environmentId={environmentId}
        run={current}
        steps={steps}
        onOpenThread={onOpenThread}
        allowed={allowed}
        inspectRun={inspectRun}
      />
    </AppAtomRegistryProvider>
  );
}

describe("WorkflowInsights", () => {
  it("shows accessible progress with live activity and keeps the source out of the progress view", async () => {
    const calls: WorkflowStudioInput[] = [];
    const current = run({ result: null });
    const steps = [step("prepare"), step("ship", "failed")];
    await using app = await openWorkflowApp({
      route: runRoute(current.runId),
      snapshot: snapshotOf(current),
      detail: () => ({ run: current, steps, references: [] }),
      studio: (input) => {
        calls.push(input);
        return input.action === "inspect"
          ? { inspection: inspection({ origin: "manual", source: "export default 1;" }) }
          : {};
      },
    });
    const { screen } = app;
    await expect.element(screen.getByRole("tablist", { name: "Run views" })).toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: "Progress" }))
      .toHaveAttribute("aria-selected", "true");
    const bar = screen.getByRole("progressbar", { name: "Run progress" });
    await expect.element(bar).toHaveAttribute("aria-valuenow", "1");
    await expect.element(bar).toHaveAttribute("aria-valuemax", "2");
    await expect.element(bar).toHaveAttribute("aria-valuetext", "1 of 2 steps finished · 1 failed");
    await expect.element(screen.getByText("Phase activity")).toBeVisible();
    await expect
      .poll(() => calls.some((call) => call.action === "inspect" && call.runId === "run-1"))
      .toBe(true);
    expect(calls).toEqual([{ action: "inspect", runId: "run-1" }]);
    expect(screen.getByRole("region", { name: "Workflow source snapshot" }).query()).toBeNull();

    await userEvent.click(screen.getByRole("tab", { name: "Result" }));
    await expect.element(screen.getByText("This run ended without a result.")).toBeVisible();
    expect(calls).toHaveLength(1);
  });

  it("renders the result and loads the snapshot, inputs, logs, and thread on demand", async () => {
    const calls: WorkflowStudioInput[] = [];
    const current = run({ result: { summary: "Shipped" } });
    await using app = await openWorkflowApp({
      route: runRoute(current.runId),
      snapshot: snapshotOf(current),
      detail: () => ({ run: current, steps: [step("prepare")], references: [] }),
      studio: (input) => {
        calls.push(input);
        if (input.action !== "inspect") return {};
        return {
          inspection: inspection({
            origin: "manual",
            fingerprint: "fp-exact",
            threadId: "thread-9",
            source: "export default workflow({ phases: ['prepare'] });",
            input: { branch: "main", dryRun: true },
            logs: [{ at: "2026-01-01T00:00:02.000Z", message: "Build finished" }],
          }),
        };
      },
    });
    const { screen } = app;
    await expect
      .element(screen.getByRole("tab", { name: "Result" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("Shipped")).toBeVisible();
    expect(calls).toEqual([]);

    await userEvent.click(screen.getByRole("tab", { name: "Script & logs" }));
    await expect.element(screen.getByText("Snapshot loaded")).toBeVisible();
    expect(calls).toEqual([{ action: "inspect", runId: "run-1" }]);
    await expect
      .element(screen.getByRole("region", { name: "Workflow source snapshot" }))
      .toHaveTextContent("export default workflow({ phases: ['prepare'] });");
    const inputs = screen.getByRole("region", { name: "Run inputs" });
    await expect.element(inputs).toMatchTextContent(/"branch"/);
    await expect.element(inputs).toMatchTextContent(/"main"/);
    await expect.element(screen.getByText("Build finished")).toBeVisible();
    await expect.element(screen.getByText("fp-exact")).toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: "Progress" }));
    await expect.element(screen.getByText("Phase activity")).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "Script & logs" }));
    await expect.element(screen.getByText("Snapshot loaded")).toBeVisible();
    expect(calls).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "thread-9" }));
    await expect.element(screen.getByRole("region", { name: "Linked item" })).toBeVisible();
  });

  it("moves between the views with the arrow, Home and End keys", async () => {
    const current = run({ status: "running", endedAt: null, result: null });
    await using app = await openWorkflowApp({
      route: runRoute(current.runId),
      snapshot: snapshotOf(current),
      detail: () => ({ run: current, steps: [], references: [] }),
      studio: (input) => (input.action === "inspect" ? { inspection: inspection() } : {}),
    });
    const { screen } = app;
    const progress = screen.getByRole("tab", { name: "Progress" });
    await expect.element(progress).toHaveAttribute("aria-selected", "true");
    await userEvent.click(progress);
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(screen.getByRole("tab", { name: "Result" }))
      .toHaveAttribute("aria-selected", "true");
    expect(document.activeElement?.textContent).toContain("Result");
    await userEvent.keyboard("{End}");
    await expect
      .element(screen.getByRole("tab", { name: "Script & logs" }))
      .toHaveAttribute("aria-selected", "true");
    expect(document.activeElement?.textContent).toContain("Script & logs");
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(screen.getByRole("tab", { name: "Progress" }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Home}");
    await expect.element(screen.getByText("No steps have run yet.")).toBeVisible();
  });

  it("shows the loading status while the snapshot is being read", async () => {
    const pending = deferred<WorkflowStudioResult>();
    const current = run();
    await using app = await openWorkflowApp({
      route: runRoute(current.runId),
      snapshot: snapshotOf(current),
      detail: () => ({ run: current, steps: [], references: [] }),
      studio: () => pending.promise,
    });
    const { screen } = app;
    await userEvent.click(screen.getByRole("tab", { name: "Script & logs" }));
    await expect.element(screen.getByText("Reading the run snapshot…")).toBeVisible();
    pending.resolve({ inspection: inspection({ source: "export default 2;" }) });
    await expect.element(screen.getByText("Snapshot loaded")).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Workflow source snapshot" }))
      .toHaveTextContent("export default 2;");
  });

  it("keeps progress and result available but never reads scripts when scripts are not permitted", async () => {
    const calls: string[] = [];
    const inspectRun: InspectRun = async (runId) => {
      calls.push(runId);
      return undefined;
    };
    await using screen = await render(
      insightsView({
        run: run({ result: { summary: "Shipped" } }),
        steps: [step("prepare")],
        allowed: false,
        inspectRun,
      }),
      { router: false },
    );
    await expect.element(screen.getByText("Shipped")).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "Script & logs" }));
    await expect.element(screen.getByText("Scripts and logs are not available here")).toBeVisible();
    await expect.element(screen.getByText(/You don’t have permission/)).toBeVisible();
    expect(calls).toEqual([]);
    await userEvent.click(screen.getByRole("tab", { name: "Progress" }));
    await expect.element(screen.getByText("Phase activity")).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "Result" }));
    await expect.element(screen.getByText("Shipped")).toBeVisible();
  });

  it("opens a live run on Progress and moves to Result when it finishes", async () => {
    const calls: string[] = [];
    const inspectRun: InspectRun = async (runId) => {
      calls.push(runId);
      return inspection({ phases: ["ship"], stepPhases: { ship: "ship" } });
    };
    const liveRun = run({
      status: "running",
      endedAt: null,
      result: null,
      updatedAt: "2026-01-01T00:00:30.000Z",
    });
    const liveSteps = [step("prepare"), step("ship", "running")];
    await using screen = await render(
      insightsView({ run: liveRun, steps: liveSteps, inspectRun }),
      { router: false },
    );
    await expect
      .element(screen.getByRole("tab", { name: "Progress" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("Phase activity")).toBeVisible();
    expect(calls).toEqual(["run-1"]);

    await screen.rerender(
      insightsView({
        run: run({
          status: "completed",
          result: { summary: "Shipped" },
          updatedAt: "2026-01-01T00:01:00.000Z",
        }),
        steps: [step("prepare"), step("ship")],
        inspectRun,
      }),
    );
    await expect
      .element(screen.getByRole("tab", { name: "Result" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("Shipped")).toBeVisible();
  });

  it("keeps Script & logs selected while a live run finishes during the read", async () => {
    const pending = deferred<WorkflowInspection | undefined>();
    const inspectRun: InspectRun = () => pending.promise;
    const liveRun = run({
      status: "paused",
      endedAt: null,
      result: null,
      updatedAt: "2026-01-01T00:00:30.000Z",
    });
    await using screen = await render(
      insightsView({ run: liveRun, steps: [step("prepare", "running")], inspectRun }),
      { router: false },
    );
    await userEvent.click(screen.getByRole("tab", { name: "Script & logs" }));
    await expect.element(screen.getByText("Reading the run snapshot…")).toBeVisible();
    await screen.rerender(
      insightsView({
        run: run({
          status: "completed",
          result: { summary: "Shipped" },
          updatedAt: "2026-01-01T00:01:00.000Z",
        }),
        steps: [step("prepare")],
        inspectRun,
      }),
    );
    pending.resolve(inspection({ source: "export default 3;" }));
    await expect
      .element(screen.getByRole("tab", { name: "Script & logs" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(screen.getByRole("region", { name: "Workflow source snapshot" }))
      .toHaveTextContent("export default 3;");
    await userEvent.click(screen.getByRole("tab", { name: "Result" }));
    await expect.element(screen.getByText("Shipped")).toBeVisible();
  });

  it("refreshes a live snapshot when the run changes and from the Refresh control", async () => {
    let count = 0;
    const calls: string[] = [];
    const inspectRun: InspectRun = async (runId) => {
      calls.push(runId);
      count += 1;
      return inspection({ phases: [`phase-${count}`] });
    };
    const liveRun = run({
      status: "waiting",
      endedAt: null,
      result: null,
      updatedAt: "2026-01-01T00:00:10.000Z",
    });
    await using screen = await render(
      insightsView({ run: liveRun, steps: [step("prepare", "running")], inspectRun }),
      { router: false },
    );
    await expect.element(screen.getByText("phase-1")).toBeVisible();
    expect(calls).toEqual(["run-1"]);

    await screen.rerender(
      insightsView({
        run: { ...liveRun, updatedAt: "2026-01-01T00:00:20.000Z" },
        steps: [step("prepare", "running")],
        inspectRun,
      }),
    );
    await expect.element(screen.getByText("phase-2")).toBeVisible();
    await expect.element(screen.getByText("phase-1")).not.toBeInTheDocument();
    expect(calls).toEqual(["run-1", "run-1"]);

    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await expect.element(screen.getByText("phase-3")).toBeVisible();
    expect(calls).toHaveLength(3);
  });

  it("ignores an inspect response from an environment or run that has been left", async () => {
    const pending: Array<Deferred<WorkflowInspection | undefined>> = [];
    const inspectRun: InspectRun = () => {
      const next = deferred<WorkflowInspection | undefined>();
      pending.push(next);
      return next.promise;
    };
    const liveRun = run({ status: "running", endedAt: null, result: null });
    await using screen = await render(insightsView({ run: liveRun, steps: [], inspectRun }), {
      router: false,
    });
    await expect.poll(() => pending.length).toBe(1);
    await screen.rerender(
      insightsView({
        environmentId: EnvironmentId.make("desktop"),
        run: liveRun,
        steps: [],
        inspectRun,
      }),
    );
    await expect.poll(() => pending.length).toBe(2);
    pending[0]!.resolve(inspection({ phases: ["stale"] }));
    pending[1]!.resolve(inspection({ phases: ["fresh"] }));
    await expect.element(screen.getByText("fresh")).toBeVisible();
    expect(screen.getByText("stale").query()).toBeNull();
  });

  it("reports an inspect failure and retries from the script view", async () => {
    let attempts = 0;
    const calls: WorkflowStudioInput[] = [];
    const current = run();
    await using app = await openWorkflowApp({
      route: runRoute(current.runId),
      snapshot: snapshotOf(current),
      detail: () => ({ run: current, steps: [], references: [] }),
      studio: (input) => {
        calls.push(input);
        if (input.action !== "inspect") return {};
        attempts += 1;
        if (attempts === 1) throw new Error("Environment is offline");
        return { inspection: inspection({ source: "export default 1;" }) };
      },
    });
    const { screen } = app;
    await userEvent.click(screen.getByRole("tab", { name: "Script & logs" }));
    const alert = screen.getByRole("alert");
    await expect.element(alert).toMatchTextContent(/Could not read the run snapshot/);
    await expect.element(alert).toMatchTextContent(/Environment is offline/);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect
      .element(screen.getByRole("region", { name: "Workflow source snapshot" }))
      .toHaveTextContent("export default 1;");
    expect(calls.filter((call) => call.action === "inspect")).toHaveLength(2);
  });

  it("jumps between the run overview, its steps, and its first error in place", async () => {
    const current = run({
      status: "running",
      endedAt: null,
      result: null,
      updatedAt: "2026-01-01T00:00:30.000Z",
    });
    const steps = [
      ...Array.from({ length: 10 }, (_, index) => step(`step-${index + 1}`)),
      { ...step("ship", "failed"), detail: "Build failed" },
    ];
    await using app = await openWorkflowApp({
      route: runRoute(current.runId),
      snapshot: snapshotOf(current),
      detail: () => ({ run: current, steps, references: [] }),
      studio: (input) => (input.action === "inspect" ? { inspection: inspection() } : {}),
      width: 390,
      height: 600,
    });
    const { screen } = app;
    const jump = screen.getByRole("button", { name: "Jump to steps" });
    await expect.element(jump).toBeVisible();
    const back = screen.getByRole("button", { name: "Back to overview" });
    await expect.element(back).toBeVisible();
    const jumpError = screen.getByRole("button", { name: "Jump to first error" });
    await expect.element(jumpError).toBeVisible();
    const runRegion = screen.getByRole("region", { name: "The run" }).element() as HTMLElement;
    const stepsRegion = screen.getByRole("region", { name: "Steps" });
    const overview = screen.getByRole("heading", { name: current.title });
    const search = app.router.state.location.search;
    const pathname = app.router.state.location.pathname;

    await userEvent.click(jump);
    await expect.poll(() => runRegion.scrollTop).toBeGreaterThan(0);
    expect(document.activeElement).toBe(stepsRegion.element());
    expect(app.router.state.location.search).toEqual(search);
    expect(app.router.state.location.pathname).toBe(pathname);

    await userEvent.click(back);
    await expect.poll(() => runRegion.scrollTop).toBe(0);
    expect(document.activeElement).toBe(overview.element());

    const stepsNav = screen.getByRole("navigation", { name: "Steps so far" });
    const otherRow = stepsNav.getByRole("button", { name: /^step-1\b/ });
    const failedRow = stepsNav.getByRole("button", { name: /^ship\b/ });
    const whatHappened = screen.getByRole("region", { name: "What happened" });
    await userEvent.click(otherRow);
    await expect.element(whatHappened.getByText("step-1", { exact: true })).toBeVisible();
    await userEvent.click(jumpError);
    await expect.element(whatHappened.getByText("Build failed", { exact: true })).toBeVisible();
    await expect.poll(() => runRegion.scrollTop).toBeGreaterThan(0);
    expect(document.activeElement).toBe(failedRow.element());
    expect(app.router.state.location.search).toEqual(search);
    expect(app.router.state.location.pathname).toBe(pathname);
  });
});

describe("WorkflowInsights outcomes", () => {
  const inspectRun: InspectRun = async () => inspection();

  it("shows partial and cancelled outcomes with their reasons and leaves ordinary completed results unchanged", async () => {
    const partialReason = "Independent lanes shipped; the DSH lane was skipped as incompatible.";
    const partial = run({
      workflow: "upstream-port",
      title: "Upstream port partial",
      result: {
        workflow: "upstream-port",
        status: "release-blocked",
        outcome: "partial",
        stage: "release",
        reason: partialReason,
        report: "Push completed; the release is partial because DSH was excluded.",
      },
    });
    {
      await using screen = await render(
        insightsView({ run: partial, steps: [step("ship")], inspectRun }),
        { router: false },
      );
      await expect.element(screen.getByText("Partially completed")).toBeVisible();
      await expect.element(screen.getByText(/Independent lanes shipped/).first()).toBeVisible();
      await expect
        .element(screen.getByText(/Push completed; the release is partial/).first())
        .toBeVisible();
      expect(screen.getByText("Done", { exact: true }).query()).toBeNull();
    }

    const cancelledReason = "Stopped after the incompatible DSH lane was excluded.";
    const cancelled = run({
      workflow: "upstream-port",
      title: "Upstream port cancelled",
      result: {
        workflow: "upstream-port",
        status: "stopped",
        outcome: "cancelled",
        reason: cancelledReason,
      },
    });
    {
      await using screen = await render(
        insightsView({ run: cancelled, steps: [step("ship")], inspectRun }),
        { router: false },
      );
      await expect.element(screen.getByText("Cancelled").first()).toBeVisible();
      await expect
        .element(screen.getByText(/Stopped after the incompatible DSH lane/).first())
        .toBeVisible();
      expect(screen.getByText("Done", { exact: true }).query()).toBeNull();
    }

    const ordinary = run({ result: { summary: "Shipped unchanged." } });
    {
      await using screen = await render(
        insightsView({ run: ordinary, steps: [step("ship")], inspectRun }),
        { router: false },
      );
      await expect.element(screen.getByText("Shipped unchanged.").first()).toBeVisible();
      for (const label of ["Partially completed", "Blocked", "Failed", "Cancelled"]) {
        expect(screen.getByText(label, { exact: true }).query()).toBeNull();
      }
    }
  });

  it("keeps the failure reason and report of a failed completed result", async () => {
    const reason = "Merge failed because origin/main moved.";
    const report = "No merge or push happened; origin/main stayed at 2222222.";
    const failed = run({
      workflow: "upstream-port",
      title: "Upstream port failed",
      result: {
        workflow: "upstream-port",
        status: "merge-failed",
        outcome: "failed",
        stage: "merge",
        reason,
        report,
      },
    });
    await using screen = await render(
      insightsView({ run: failed, steps: [step("prepare")], inspectRun }),
      { router: false },
    );
    await expect.element(screen.getByText("Failed").first()).toBeVisible();
    await expect
      .element(screen.getByText(/Merge failed because origin\/main moved/).first())
      .toBeVisible();
    await expect.element(screen.getByText(/No merge or push happened/).first()).toBeVisible();
    expect(screen.getByText("Done", { exact: true }).query()).toBeNull();
    expect(screen.getByText("Blocked", { exact: true }).query()).toBeNull();
    expect(screen.getByText("Partially completed", { exact: true }).query()).toBeNull();
  });
});

describe("WorkflowInsights run details", () => {
  const blockedReason =
    "DSH peer dependency is incompatible with this release; the port was blocked before merge.";
  const blockedRun = run({
    runId: "port-blocked",
    workflow: "upstream-port",
    title: "Upstream port 7",
    result: {
      workflow: "upstream-port",
      status: "stopped",
      reason: blockedReason,
    },
  });
  const staleWaitingRun = run({
    runId: "port-blocked",
    workflow: "upstream-port",
    title: "Upstream port 7",
    status: "waiting",
    detail: "agent correct-dsh-r1",
    result: null,
    updatedAt: "2026-01-01T00:00:30.000Z",
    endedAt: null,
  });
  const staleDetail: WorkflowRunDetail = {
    run: staleWaitingRun,
    steps: [
      {
        ...step("correct-dsh-r1", "failed"),
        kind: "agent",
        detail: "agent correct-dsh-r1 failed",
      },
    ],
    references: [],
  };
  const recoveredDetail: WorkflowRunDetail = {
    run: blockedRun,
    steps: [step("scope-check")],
    references: [],
  };
  const blockedSnapshot = snapshotOf(blockedRun);
  const blockedRoute = runRoute(blockedRun.runId);

  it("shows a completed block with its reason and retry instead of stale interrupted details", async () => {
    using _language = language("en");
    let initialCalls = 0;
    let mode: "interrupt" | "fresh" = "interrupt";
    await using app = await openWorkflowApp({
      width: 390,
      height: 760,
      route: blockedRoute,
      snapshot: blockedSnapshot,
      detail: (runId) => {
        initialCalls += 1;
        if (runId !== blockedRun.runId) throw new Error(`unexpected run ${runId}`);
        return staleDetail;
      },
    });
    const detailAtom = serverEnvironment.workflowRun({
      environmentId: ENVIRONMENT_ID,
      input: { runId: blockedRun.runId },
    });
    await expect.poll(() => initialCalls).toBeGreaterThan(0);
    await expect.poll(() => AsyncResult.isSuccess(appAtomRegistry.get(detailAtom))).toBe(true);
    using _get = answerRpc(WS_METHODS.workflowsGet, (() =>
      mode === "fresh"
        ? Effect.succeed(recoveredDetail)
        : Effect.failCause(Cause.interrupt())) as never);
    await act(() => {
      appAtomRegistry.refresh(detailAtom);
    });

    const runRegion = app.screen.getByRole("region", { name: "The run" });
    const retry = app.screen.getByRole("button", { name: "Retry", exact: true }).first();
    await expect.element(retry).toBeVisible();
    await expect.element(runRegion.getByText("Blocked", { exact: true }).first()).toBeVisible();
    await expect
      .element(runRegion.getByText(/DSH peer dependency is incompatible/).first())
      .toBeVisible();
    await expect
      .element(runRegion.getByText("Run details were interrupted.", { exact: true }).first())
      .toBeVisible();
    expect(runRegion.getByText("Done", { exact: true }).query()).toBeNull();
    expect(runRegion.getByText("Cancelled", { exact: true }).query()).toBeNull();
    expect(runRegion.getByText("This run ended without a result.").query()).toBeNull();
    expect(runRegion.getByText("This run has no result yet.").query()).toBeNull();
    expect(app.screen.getByText(/correct-dsh-r1/).query()).toBeNull();
    expect(
      app.screen.getByText(/All fibers interrupted|environment request failed/i).query(),
    ).toBeNull();

    mode = "fresh";
    await userEvent.click(retry);
    await expect
      .element(app.screen.getByText("scope-check", { exact: true }).first())
      .toBeVisible();
    await expect
      .element(runRegion.getByText("Run details were interrupted.", { exact: true }))
      .not.toBeInTheDocument();
  });

  it("keeps a real read failure's details and retries without hiding the completed result", async () => {
    using _language = language("en");
    const permissionError = "Permission denied for this run.";
    let recovered = false;
    await using app = await openWorkflowApp({
      route: blockedRoute,
      snapshot: blockedSnapshot,
      detail: (runId) => {
        if (runId !== blockedRun.runId) throw new Error(`unexpected run ${runId}`);
        if (!recovered) throw new Error(permissionError);
        return recoveredDetail;
      },
    });
    const runRegion = app.screen.getByRole("region", { name: "The run" });
    const retry = app.screen.getByRole("button", { name: "Retry", exact: true }).first();
    await expect.element(retry).toBeVisible();
    await expect
      .element(runRegion.getByText(/Permission denied for this run/).first())
      .toBeVisible();
    await expect
      .element(runRegion.getByText(/DSH peer dependency is incompatible/).first())
      .toBeVisible();
    expect(app.screen.getByText("Run details were interrupted.").query()).toBeNull();
    expect(runRegion.getByText("Done", { exact: true }).query()).toBeNull();

    recovered = true;
    await userEvent.click(retry);
    await expect
      .element(app.screen.getByText("scope-check", { exact: true }).first())
      .toBeVisible();
    await expect
      .element(runRegion.getByText(/Permission denied for this run/))
      .not.toBeInTheDocument();
  });
});
