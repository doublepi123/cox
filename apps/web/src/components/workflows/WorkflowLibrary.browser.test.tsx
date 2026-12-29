import {
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  ProjectId,
  type WorkflowRun,
  type WorkflowStudioEntry,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ENVIRONMENT_ID, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();

const entry = (overrides: Partial<WorkflowStudioEntry> = {}): WorkflowStudioEntry => ({
  name: "release",
  version: 2,
  file: "release.ts",
  fingerprint: "release-v2",
  schema: { type: "object" },
  description: "Ship a release.",
  phases: ["Prepare", "Publish"],
  triggers: ["daily at 09:00"],
  enabled: false,
  ...overrides,
});

const run = (
  runId: string,
  workflow: string,
  title: string,
  overrides: Partial<WorkflowRun> = {},
): WorkflowRun => ({
  runId,
  workflow,
  version: 2,
  title,
  status: "completed",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(0),
  endedAt: at(1),
  ...overrides,
});

const failedRun = (runId: string, workflow: string, title: string): WorkflowRun =>
  run(runId, workflow, title, {
    status: "paused",
    detail: "Publish failed",
    pauses: 1,
    endedAt: null,
    progress: { done: 1, failed: 1, step: null },
  });

async function openLibrary() {
  const button = page.getByRole("button", { name: "Workflow library", exact: true });
  await expect.element(button).toBeVisible();
  await userEvent.click(button);
  const dialog = page.getByRole("dialog", { name: "Workflow library" });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

describe("WorkflowLibrary", () => {
  it("shows saved workflows, details, versions and recent runs on a wide screen", async () => {
    const entries = [
      entry({
        lastFire: { at: at(1), outcome: "Shipped", reason: "Shipped", runId: "run-release" },
      }),
      entry({ version: 1, fingerprint: "release-v1" }),
      entry({
        name: "triage",
        version: 1,
        file: "triage.ts",
        fingerprint: "triage-v1",
        description: "Triage issues.",
        phases: ["Sort"],
        triggers: [],
      }),
    ];
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        return input.action === "catalog" ? { entries } : {};
      },
      snapshot: {
        workflows: [],
        runs: [
          run("run-release", "release", "Release 2.4", { startedAt: at(5) }),
          run("run-triage", "triage", "Triage 10", { startedAt: at(4) }),
        ],
        questions: [],
      },
    });
    const dialog = await openLibrary();

    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();
    expect(dialog.getByRole("button", { name: /triage/i }).query()).not.toBeNull();
    await expect
      .element(dialog.getByRole("region", { name: "Description" }).getByText("Ship a release."))
      .toBeVisible();
    expect(dialog.getByText("Prepare").query()).not.toBeNull();
    expect(dialog.getByText("Publish").query()).not.toBeNull();
    expect(dialog.getByText("Shipped").first().query()).not.toBeNull();
    expect(dialog.getByText("Release 2.4").query()).not.toBeNull();

    await userEvent.click(dialog.getByRole("button", { name: "v1", exact: true }));
    await expect
      .element(dialog.getByRole("button", { name: "v1", exact: true }))
      .toHaveAttribute("aria-pressed", "true");

    await userEvent.click(dialog.getByRole("button", { name: /triage/i }));
    await expect.element(dialog.getByRole("heading", { name: "triage" })).toBeVisible();
    await expect
      .element(dialog.getByRole("region", { name: "Description" }).getByText("Triage issues."))
      .toBeVisible();
    expect(dialog.getByText("Sort").query()).not.toBeNull();
    expect(dialog.getByRole("button", { name: "v1", exact: true }).query()).toBeNull();
    expect(
      dialog.getByText("Started by hand only. This workflow declares no triggers.").query(),
    ).not.toBeNull();
    expect(calls.filter((call) => call.action === "catalog")).toHaveLength(1);
    void app;
  });

  it("moves from the list to the detail and back on a narrow screen", async () => {
    const entries = [
      entry(),
      entry({
        name: "triage",
        version: 1,
        file: "triage.ts",
        fingerprint: "triage-v1",
        description: "Triage issues.",
        phases: ["Sort"],
        triggers: [],
      }),
    ];
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries } : {}),
      width: 420,
      height: 800,
    });
    const dialog = await openLibrary();

    await expect.element(dialog.getByRole("button", { name: /release/i })).toBeVisible();
    expect(dialog.getByRole("button", { name: /triage/i }).query()).not.toBeNull();
    expect(dialog.getByRole("heading", { name: "release" }).query()).toBeNull();

    await userEvent.click(dialog.getByRole("button", { name: /release/i }));
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();
    expect(dialog.getByRole("button", { name: /triage/i }).query()).toBeNull();

    await userEvent.click(dialog.getByRole("button", { name: "Back to workflows" }));
    await expect.element(dialog.getByRole("button", { name: /triage/i })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /triage/i }));
    await expect.element(dialog.getByRole("heading", { name: "triage" })).toBeVisible();
    void app;
  });

  it("filters recent runs to failures and opens the picked run", async () => {
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries: [entry()] } : {}),
      snapshot: {
        workflows: [],
        runs: [
          run("run-ok", "release", "Release 2.4", { startedAt: at(1) }),
          failedRun("run-bad", "release", "Release 2.5"),
        ],
        questions: [],
      },
    });
    const dialog = await openLibrary();

    await expect.element(dialog.getByText("Release 2.4")).toBeVisible();
    expect(dialog.getByText("Release 2.5").query()).not.toBeNull();

    await userEvent.click(dialog.getByRole("button", { name: /Failed/ }));
    expect(dialog.getByText("Release 2.4").query()).toBeNull();
    expect(dialog.getByText("Release 2.5").query()).not.toBeNull();

    await userEvent.click(dialog.getByRole("button", { name: /Release 2\.5/ }));
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({ env: ENVIRONMENT_ID, run: "run-bad" });
    await expect
      .element(page.getByRole("dialog", { name: "Workflow library" }))
      .not.toBeInTheDocument();
  });

  it("labels classified terminal outcomes, shows their reason and filters failed and blocked runs", async () => {
    const entries = [
      entry({
        name: "upstream-port",
        file: "upstream-port.ts",
        fingerprint: "upstream-v8",
        description: "Port upstream changes.",
        phases: ["Prepare", "Publish"],
        triggers: [],
      }),
    ];
    const ordinary = run("run-ordinary", "upstream-port", "Port ordinary", {
      startedAt: at(4),
      result: { summary: "Nothing structured" },
    });
    const blocked = run("run-blocked", "upstream-port", "Port blocked", {
      startedAt: at(3),
      result: {
        workflow: "upstream-port",
        status: "stopped",
        reason: "Port stopped: merge conflict",
      },
    });
    const failed = run("run-failed", "upstream-port", "Port failed", {
      startedAt: at(2),
      result: {
        workflow: "upstream-port",
        status: "merge-failed",
        reason: "Merge failed: tests red",
      },
    });
    const partial = run("run-partial", "upstream-port", "Port partial", {
      startedAt: at(1),
      result: {
        workflow: "upstream-port",
        status: "release-preflight-blocked",
        outcome: "partial",
        reason: "Release preflight blocked: tag exists",
      },
    });
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries } : {}),
      snapshot: {
        workflows: [],
        runs: [ordinary, blocked, failed, partial],
        questions: [],
      },
    });
    const dialog = await openLibrary();

    await expect.element(dialog.getByRole("heading", { name: "upstream-port" })).toBeVisible();
    await expect.element(dialog.getByText("Completed", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Blocked", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Failed", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Partially completed", { exact: true })).toBeVisible();
    await expect
      .element(dialog.getByText("Port stopped: merge conflict", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("Merge failed: tests red", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByText("Release preflight blocked: tag exists", { exact: true }))
      .toBeVisible();

    await userEvent.click(dialog.getByRole("button", { name: /^Failed\s*2$/ }));
    expect(dialog.getByText("Port ordinary").query()).toBeNull();
    expect(dialog.getByText("Port partial").query()).toBeNull();
    expect(dialog.getByText("Port blocked").query()).not.toBeNull();
    expect(dialog.getByText("Port failed").query()).not.toBeNull();
    void app;
  });

  it("keeps outcome labels and reasons on a narrow screen", async () => {
    const entries = [
      entry({
        name: "upstream-port",
        file: "upstream-port.ts",
        fingerprint: "upstream-v8",
        description: "Port upstream changes.",
        phases: ["Prepare", "Publish"],
        triggers: [],
      }),
    ];
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries } : {}),
      snapshot: {
        workflows: [],
        runs: [
          run("run-ordinary", "upstream-port", "Port ordinary", {
            startedAt: at(2),
            result: { summary: "Nothing structured" },
          }),
          run("run-blocked", "upstream-port", "Port blocked", {
            startedAt: at(1),
            result: {
              workflow: "upstream-port",
              status: "stopped",
              reason: "Port stopped: merge conflict",
            },
          }),
        ],
        questions: [],
      },
      width: 420,
      height: 800,
    });
    const dialog = await openLibrary();

    await userEvent.click(dialog.getByRole("button", { name: /upstream-port/i }));
    await expect.element(dialog.getByRole("heading", { name: "upstream-port" })).toBeVisible();
    await expect.element(dialog.getByText("Completed", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Blocked", { exact: true })).toBeVisible();
    await expect
      .element(dialog.getByText("Port stopped: merge conflict", { exact: true }))
      .toBeVisible();
    void app;
  });

  it("opens the deep search result and closes the library on the picked run", async () => {
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [entry()] };
        if (input.action === "search") return { runs: [run("run-deep", "release", "Deep run")] };
        return {};
      },
    });
    const dialog = await openLibrary();

    await userEvent.click(dialog.getByRole("button", { name: "Projects", exact: true }).first());
    const searchButton = dialog.getByRole("button", { name: "Search workflow runs" });
    const closeButton = dialog.getByRole("button", { name: "Close", exact: true });
    expect(searchButton.element().getBoundingClientRect().right).toBeLessThan(
      closeButton.element().getBoundingClientRect().left,
    );
    await userEvent.click(searchButton);
    const search = page.getByRole("searchbox", { name: "Search all workflow runs" });
    await userEvent.fill(search, "deep");
    await userEvent.click(page.getByRole("button", { name: "Search", exact: true }));
    const result = page.getByRole("button", { name: /Deep run/ });
    await expect.element(result).toBeVisible();
    await userEvent.click(result);

    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({ env: ENVIRONMENT_ID, run: "run-deep" });
    await expect
      .element(page.getByRole("dialog", { name: "Workflow library" }))
      .not.toBeInTheDocument();
    expect(calls.filter((call) => call.action === "search")).toEqual([
      { action: "search", query: "deep" },
    ]);
  });

  it("retries a failed catalog load", async () => {
    let fail = true;
    await using app = await openWorkflowApp({
      studio: (input) => {
        if (input.action !== "catalog") return {};
        if (fail) {
          fail = false;
          throw new Error("Catalog unavailable.");
        }
        return { entries: [entry()] };
      },
    });
    const dialog = await openLibrary();

    await expect
      .element(dialog.getByText("Could not load saved workflows", { exact: true }))
      .toBeVisible();
    await expect.element(dialog.getByText("Catalog unavailable.", { exact: true })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Try again", exact: true }));
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();
    void app;
  });

  it("confirms automatic triggers explicitly and sends the pinned fingerprint", async () => {
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        return input.action === "catalog" ? { entries: [entry({ enabled: false })] } : {};
      },
    });
    const dialog = await openLibrary();
    const toggle = dialog.getByRole("switch", { name: "Run release automatically" });
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");

    await userEvent.click(toggle);
    const confirmTitle = page.getByRole("heading", {
      name: /Turn on automatic triggers for release\?/,
    });
    await expect.element(confirmTitle).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(confirmTitle).not.toBeInTheDocument();
    expect(calls.some((call) => call.action === "triggers")).toBe(false);
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");

    await userEvent.click(toggle);
    await expect
      .element(page.getByRole("heading", { name: /Turn on automatic triggers for release\?/ }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));
    await expect.poll(() => calls.some((call) => call.action === "triggers")).toBe(true);
    expect(calls.find((call) => call.action === "triggers")).toEqual({
      action: "triggers",
      workflow: "release",
      version: 2,
      fingerprint: "release-v2",
      enabled: true,
    });
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
    void app;
  });

  it("hands global entries to the agent author with their file source and creates new ones", async () => {
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries: [entry()] } : {}),
      definitions: {
        revision: 1,
        directory: "/workflows",
        single: false,
        problem: null,
        problems: [],
        files: [
          {
            name: "release.ts",
            source: "const release = 1;",
            workflows: ["release@2", "release@1"],
            problems: [],
          },
        ],
      },
    });
    const dialog = await openLibrary();

    await userEvent.click(dialog.getByRole("button", { name: "Modify with agent" }));
    await expect
      .element(page.getByRole("dialog", { name: "Edit workflow release.ts" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Workflow source" }))
      .toHaveValue("const release = 1;");

    await userEvent.click(
      page
        .getByRole("dialog", { name: "Edit workflow release.ts" })
        .getByRole("button", { name: "Close", exact: true })
        .last(),
    );
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();

    await userEvent.click(dialog.getByRole("button", { name: "New workflow" }));
    await expect.element(page.getByRole("dialog", { name: "New workflow" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Manual code", exact: true }));
    await expect.element(page.getByRole("textbox", { name: "Workflow source" })).toHaveValue("");
    void app;
  });

  it("opens the project panel for managed project snapshots and runs the matching entry from a fresh catalog", async () => {
    const entries = [
      entry({
        name: "project-release",
        file: "deploy-release.ts",
        fingerprint: "project-v1",
        projectId: PROJECT_ID,
      }),
      entry({ name: "release" }),
    ];
    const calls: WorkflowStudioInput[] = [];
    let loaded = false;
    await using app = await openWorkflowApp({
      projects: [
        { id: ProjectId.make("project-alpha"), title: "Alpha", workspaceRoot: "/workspace/alpha" },
        { id: PROJECT_ID, title: "Render", workspaceRoot: "/workspace/render" },
      ],
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries };
        if (input.action === "project") {
          return {
            files: [
              {
                file: "deploy-release.ts",
                source: "const release = 1;",
                fingerprint: "project-v1",
                trusted: loaded,
                dependencies: [],
              },
            ],
          };
        }
        if (input.action === "trust") {
          loaded = input.enabled;
          return {
            files: [
              {
                file: "deploy-release.ts",
                source: "const release = 1;",
                fingerprint: "project-v1",
                trusted: loaded,
                dependencies: [],
              },
            ],
          };
        }
        if (input.action === "start") return { runId: "run-project" };
        return {};
      },
    });
    const dialog = await openLibrary();

    await userEvent.click(dialog.getByRole("button", { name: /project-release/i }));
    await expect.element(dialog.getByRole("heading", { name: "project-release" })).toBeVisible();
    await expect.element(dialog.getByText("Project snapshot", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("deploy-release.ts", { exact: true })).toBeVisible();
    expect(dialog.getByRole("button", { name: "Modify with agent" }).query()).toBeNull();
    expect(calls.filter((call) => call.action === "project")).toEqual([]);

    await userEvent.click(dialog.getByRole("button", { name: "Open project panel" }));
    await expect
      .element(dialog.getByRole("combobox", { name: "Project" }))
      .toHaveTextContent("Render");
    const fileButton = dialog.getByRole("button", { name: /deploy-release\.ts/ });
    await expect.element(fileButton).toBeVisible();
    await expect.element(fileButton).toHaveAttribute("aria-current", "true");
    await expect.element(fileButton).toMatchTextContent(/Not loaded/);
    await userEvent.click(fileButton);
    const catalogsBeforeRun = calls.filter((call) => call.action === "catalog").length;
    await userEvent.click(page.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => calls.filter((call) => call.action === "trust").length).toBe(1);
    expect(calls.find((call) => call.action === "trust")).toEqual({
      action: "trust",
      projectId: PROJECT_ID,
      file: "deploy-release.ts",
      fingerprint: "project-v1",
      enabled: true,
    });
    await expect
      .poll(() => calls.filter((call) => call.action === "catalog").length)
      .toBeGreaterThan(catalogsBeforeRun);
    const launcher = page.getByRole("dialog", { name: "Run project-release" });
    await expect.element(launcher).toBeVisible();
    await expect.element(launcher.getByText("Version 2", { exact: true })).toBeVisible();
    expect(calls.some((call) => call.action === "start")).toBe(false);

    await userEvent.click(launcher.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => calls.filter((call) => call.action === "start").length).toBe(1);
    expect(calls.find((call) => call.action === "start")).toMatchObject({
      action: "start",
      workflow: "project-release",
      version: 2,
      input: {},
      fingerprint: "project-v1",
    });
    void app;
  });

  it("stays read-only and does not read the catalog without permission", async () => {
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      permissions: [AuthOrchestrationReadScope, AuthTerminalReadScope],
      studio: (input) => {
        calls.push(input);
        return input.action === "catalog" ? { entries: [entry()] } : {};
      },
    });
    const dialog = await openLibrary();

    await expect
      .element(dialog.getByText("Workflow library is read-only here", { exact: true }))
      .toBeVisible();
    expect(dialog.getByRole("button", { name: "New workflow" }).query()).toBeNull();
    expect(dialog.getByRole("button", { name: "Run", exact: true }).query()).toBeNull();
    expect(calls).toEqual([]);
    void app;
  });

  it("closes the launcher back to the library without starting a run", async () => {
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        return input.action === "catalog" ? { entries: [entry()] } : {};
      },
    });
    const library = await openLibrary();
    await userEvent.click(library.getByRole("button", { name: "Run", exact: true }));
    const dialog = page.getByRole("dialog", { name: "Run release" });
    await expect.element(dialog).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(page.getByRole("dialog", { name: "Workflow library" })).toBeVisible();
    expect(calls.some((call) => call.action === "start")).toBe(false);
    void app;
  });

  it("runs the workflow that matches the active filter instead of the previously selected one", async () => {
    const calls: WorkflowStudioInput[] = [];
    const entries = [
      entry(),
      entry({
        name: "triage",
        version: 1,
        file: "triage.ts",
        fingerprint: "triage-v1",
        description: "Triage issues.",
        phases: ["Sort"],
        triggers: [],
      }),
    ];
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries };
        if (input.action === "start") return { runId: "run-triage" };
        return {};
      },
    });
    const dialog = await openLibrary();
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();

    await userEvent.fill(dialog.getByRole("searchbox", { name: "Filter workflows" }), "triage");
    await expect.element(dialog.getByRole("heading", { name: "triage" })).toBeVisible();
    expect(dialog.getByRole("heading", { name: "release" }).query()).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    const launcher = page.getByRole("dialog", { name: "Run triage" });
    await expect.element(launcher).toBeVisible();
    await userEvent.click(launcher.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => calls.some((call) => call.action === "start")).toBe(true);
    expect(calls.find((call) => call.action === "start")).toMatchObject({
      workflow: "triage",
      version: 1,
      fingerprint: "triage-v1",
    });
    void app;
  });

  it("runs the fallback workflow's latest version when the filter hides a selected old version", async () => {
    const entries = [
      entry({ version: 2, fingerprint: "release-v2" }),
      entry({ version: 1, fingerprint: "release-v1" }),
      entry({
        name: "triage",
        version: 2,
        file: "triage.ts",
        fingerprint: "triage-v2",
        description: "Triage issues.",
        phases: ["Sort"],
        triggers: [],
      }),
      entry({
        name: "triage",
        version: 1,
        file: "triage.ts",
        fingerprint: "triage-v1",
        description: "Triage issues.",
        phases: ["Sort"],
        triggers: [],
      }),
    ];
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries } : {}),
    });
    const dialog = await openLibrary();
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "v1", exact: true }));
    await expect
      .element(dialog.getByRole("button", { name: "v1", exact: true }))
      .toHaveAttribute("aria-pressed", "true");

    await userEvent.fill(dialog.getByRole("searchbox", { name: "Filter workflows" }), "triage");
    await expect.element(dialog.getByRole("heading", { name: "triage" })).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "v2", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    const launcher = page.getByRole("dialog", { name: "Run triage" });
    await expect.element(launcher).toBeVisible();
    await expect.element(launcher.getByText("Version 2", { exact: true })).toBeVisible();

    await userEvent.click(launcher.getByRole("button", { name: "Cancel", exact: true }));
    await userEvent.click(dialog.getByRole("button", { name: "Clear search" }));
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "v1", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    void app;
  });

  it("associates a version click with the fallback workflow and clears the failed filter", async () => {
    const entries = [
      entry({ version: 2, fingerprint: "release-v2" }),
      entry({ version: 1, fingerprint: "release-v1" }),
      entry({
        name: "triage",
        version: 2,
        file: "triage.ts",
        fingerprint: "triage-v2",
        description: "Triage issues.",
        phases: ["Sort"],
        triggers: [],
      }),
      entry({
        name: "triage",
        version: 1,
        file: "triage.ts",
        fingerprint: "triage-v1",
        description: "Triage issues.",
        phases: ["Sort"],
        triggers: [],
      }),
    ];
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries } : {}),
      snapshot: {
        workflows: [],
        runs: [
          run("run-release-ok", "release", "Release ok"),
          failedRun("run-release-failed", "release", "Release failed"),
          run("run-triage-ok", "triage", "Triage ok"),
          failedRun("run-triage-failed", "triage", "Triage failed"),
        ],
        questions: [],
      },
    });
    const dialog = await openLibrary();
    await expect.element(dialog.getByText("Release failed")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /Failed/ }));
    expect(dialog.getByText("Release ok").query()).toBeNull();

    await userEvent.fill(dialog.getByRole("searchbox", { name: "Filter workflows" }), "triage");
    await expect.element(dialog.getByRole("heading", { name: "triage" })).toBeVisible();
    expect(dialog.getByText("Triage ok").query()).not.toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "v1", exact: true }));
    await expect
      .element(dialog.getByRole("button", { name: "v1", exact: true }))
      .toHaveAttribute("aria-pressed", "true");

    await userEvent.click(dialog.getByRole("button", { name: "Clear search" }));
    await expect.element(dialog.getByRole("heading", { name: "triage" })).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "v1", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    expect(dialog.getByText("Triage failed").query()).not.toBeNull();
    void app;
  });

  it("leaves no stale run target on an empty filter and clears the search", async () => {
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries: [entry()] } : {}),
    });
    const dialog = await openLibrary();
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();
    const filter = dialog.getByRole("searchbox", { name: "Filter workflows" });

    await userEvent.fill(filter, "no-such-workflow");
    await expect
      .element(dialog.getByText("No workflow matches that filter.", { exact: true }))
      .toBeVisible();
    expect(dialog.getByRole("heading", { name: "release" }).query()).toBeNull();
    expect(dialog.getByRole("button", { name: "Run", exact: true }).query()).toBeNull();
    expect(dialog.getByRole("region", { name: "Workflow details" }).query()).toBeNull();
    const clear = dialog.getByRole("button", { name: "Clear search" });
    await expect.element(clear).toBeVisible();

    await userEvent.click(clear);
    await expect.element(filter).toHaveValue("");
    await expect.element(filter).toHaveFocus();
    await filter.fill("second search");
    await userEvent.keyboard("{Escape}");
    await expect.element(filter).toHaveValue("");
    await expect.element(filter).toHaveFocus();
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Run", exact: true })).toBeVisible();
    void app;
  });

  it("returns to the list when filtering on a narrow screen", async () => {
    const entries = [
      entry(),
      entry({
        name: "triage",
        version: 1,
        file: "triage.ts",
        fingerprint: "triage-v1",
        description: "Triage issues.",
        phases: ["Sort"],
        triggers: [],
      }),
    ];
    await using app = await openWorkflowApp({
      studio: (input) => (input.action === "catalog" ? { entries } : {}),
      width: 420,
      height: 800,
    });
    const dialog = await openLibrary();
    await userEvent.click(dialog.getByRole("button", { name: /release/i }));
    await expect.element(dialog.getByRole("heading", { name: "release" })).toBeVisible();

    await userEvent.fill(dialog.getByRole("searchbox", { name: "Filter workflows" }), "triage");
    await expect.element(dialog.getByRole("button", { name: /triage/i })).toBeVisible();
    expect(dialog.getByRole("heading", { name: "release" }).query()).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: /triage/i }));
    await expect.element(dialog.getByRole("heading", { name: "triage" })).toBeVisible();
    void app;
  });
});
