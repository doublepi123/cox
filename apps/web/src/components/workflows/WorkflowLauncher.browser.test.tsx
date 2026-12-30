import {
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  MessageId,
  WS_METHODS,
  type OrchestrationV2ConversationMessage,
  type WorkflowInspection,
  type WorkflowRun,
  type WorkflowStudioEntry,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  ENVIRONMENT_ID,
  answerRpc,
  openWorkflowApp,
  threadWithHistory,
  type FakeThread,
} from "../../../test/workflowApp";

const releaseSchema = {
  type: "object",
  properties: {
    name: { type: "string", title: "Release name" },
    dryRun: { type: "boolean", title: "Dry run", default: false },
    mode: { type: "string", title: "Mode", enum: ["fast", "safe"] },
    count: { type: "integer", title: "Count" },
    tags: { type: "array", title: "Tags", items: { type: "string" } },
  },
  required: ["name", "mode"],
} as unknown as Schema.Json;

const releaseEntry = (overrides: Partial<WorkflowStudioEntry> = {}): WorkflowStudioEntry => ({
  name: "release",
  version: 1,
  file: "release.ts",
  fingerprint: "fp-1",
  schema: releaseSchema,
  description: "Ship a release",
  phases: ["prepare", "ship"],
  triggers: ["every 1h"],
  enabled: true,
  ...overrides,
});

const oldRun = (overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId: "run-old",
  workflow: "release",
  version: 1,
  title: "Release v1",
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

type StartCall = Extract<WorkflowStudioInput, { readonly action: "start" }>;

const startCalls = (calls: ReadonlyArray<WorkflowStudioInput>): StartCall[] =>
  calls.filter((call): call is StartCall => call.action === "start");

const chatProposalThread = (name: string, texts: ReadonlyArray<string>): FakeThread => {
  const base = threadWithHistory(name, 1);
  const runId = base.runs[0]!.id;
  const instant = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const messages = texts.map((text, index): OrchestrationV2ConversationMessage => ({
    id: MessageId.make(`${name}-proposal-${index}`),
    threadId: base.id,
    runId,
    nodeId: null,
    role: "assistant",
    text,
    attachments: [],
    streaming: false,
    createdAt: instant,
    updatedAt: instant,
    createdBy: "agent",
    creationSource: "provider",
  }));
  return { ...base, messages };
};

async function openLibrary() {
  const button = page.getByRole("button", { name: "Workflow library", exact: true });
  await expect.element(button).toBeVisible();
  await userEvent.click(button);
  const dialog = page.getByRole("dialog", { name: "Workflow library" });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

async function openLauncherFromLibrary(title: string) {
  const library = await openLibrary();
  await expect.element(library.getByRole("heading", { name: "release" })).toBeVisible();
  await userEvent.click(library.getByRole("button", { name: "Run", exact: true }));
  const dialog = page.getByRole("dialog", { name: title });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

async function openRerun(title: string) {
  const button = page.getByRole("button", { name: "Run again", exact: true });
  await expect.element(button).toBeVisible();
  await userEvent.click(button);
  const dialog = page.getByRole("dialog", { name: title });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

describe("WorkflowLauncher", () => {
  it("loads only the owning project's saved teams and submits the chosen ID", async () => {
    const calls: WorkflowStudioInput[] = [];
    const entry = releaseEntry({
      projectId: "project-1",
      schema: {
        type: "object",
        properties: { teamId: { type: "string", title: "Saved team", pattern: "\\S" } },
        required: ["teamId"],
      },
    });
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [entry] };
        if (input.action === "start") return { runId: "team-run" };
        return {};
      },
    });
    using _directory = answerRpc(
      WS_METHODS.projectsAgentDirectory,
      (input: { projectId?: string }) =>
        Effect.succeed({
          revision: "1",
          local: [],
          globals: [],
          teams: input.projectId === entry.projectId ? [{ id: "release", name: "Ship" }] : [],
          globalTeams: [{ id: "common", name: "Shared" }],
        }),
    );
    const dialog = await openLauncherFromLibrary("Run release");
    const run = dialog.getByRole("button", { name: "Run", exact: true });
    await expect.element(run).toBeDisabled();
    await expect.element(dialog.getByText("Choose a saved team.")).toBeVisible();
    await userEvent.click(dialog.getByRole("combobox", { name: /Saved team/ }));
    await expect.element(page.getByRole("option", { name: "Shared · Global" })).toBeVisible();
    await userEvent.click(page.getByRole("option", { name: "Ship · Project" }));
    await userEvent.click(run);
    await expect.poll(() => app.router.state.location.search).toMatchObject({ run: "team-run" });
    expect(startCalls(calls)[0]?.input).toEqual({ teamId: "release" });
  });

  it("changes the start key when a retry changes the selected phase boundary", async () => {
    const calls: WorkflowStudioInput[] = [];
    const entry = releaseEntry({
      schema: { type: "object", properties: {} },
      breakpointPhases: ["ship"],
    });
    await using app = await openWorkflowApp({
      studio: (input) => {
        if (input.action === "catalog") return { entries: [entry] };
        if (input.action === "start") {
          calls.push(input);
          if (calls.length === 1) throw new Error("Launch failed");
          return { runId: "run-retried" };
        }
        return {};
      },
    });
    const dialog = await openLauncherFromLibrary("Run release");
    const box = dialog.getByRole("checkbox", { name: "ship" });
    const submit = dialog.getByRole("button", { name: "Run", exact: true });
    await userEvent.click(box);
    await userEvent.click(submit);
    await expect.element(dialog.getByText("Launch failed")).toBeVisible();
    await expect.element(box).toBeChecked();
    await userEvent.click(box);
    await userEvent.click(submit);
    await expect.poll(() => app.router.state.location.search).toMatchObject({ run: "run-retried" });
    const [first, second] = startCalls(calls);
    expect(first?.breakpoints).toEqual(["ship"]);
    expect(second?.breakpoints).toBeUndefined();
    expect(second?.key).not.toBe(first?.key);
  });

  it("shows workflow metadata and fields, validates edits, and launches the typed payload", async () => {
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [releaseEntry()] };
        if (input.action === "start") return { runId: "run-1" };
        return {};
      },
    });
    const dialog = await openLauncherFromLibrary("Run release");
    await expect.element(page.getByText("Ship a release", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Version 1", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/every 1h/)).toBeVisible();
    expect(dialog.getByText("prepare", { exact: true }).elements()).toHaveLength(0);
    await userEvent.click(dialog.getByRole("button", { name: "Show details" }));
    await expect.element(page.getByText("prepare", { exact: true })).toBeVisible();
    await expect.element(page.getByText("ship", { exact: true })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Hide details" }));
    expect(dialog.getByText("ship", { exact: true }).elements()).toHaveLength(0);

    const name = dialog.getByRole("textbox", { name: "Release name" });
    const mode = dialog.getByRole("combobox", { name: "Mode" });
    const count = dialog.getByRole("spinbutton", { name: "Count" });
    const dryRun = dialog.getByRole("switch", { name: "Dry run" });
    await expect.element(name).toHaveValue("");
    await expect.element(dryRun).not.toBeChecked();
    expect(
      dialog.getByRole("switch", { name: "Wake this chat when the run finishes" }).elements(),
    ).toHaveLength(0);

    await userEvent.fill(name, "v1");
    await userEvent.fill(count, "1.5");
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.element(page.getByText("Enter a whole number.", { exact: true })).toBeVisible();
    expect(startCalls(calls)).toHaveLength(0);

    await userEvent.fill(count, "3");
    await expect.element(count).toHaveValue(3);
    await userEvent.click(dryRun);
    await userEvent.click(mode);
    await expect.element(page.getByRole("option", { name: "safe", exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("option", { name: "safe", exact: true }));
    await userEvent.click(dialog.getByRole("button", { name: "Add Tags" }));
    await userEvent.fill(dialog.getByRole("textbox", { name: "Tags 1" }), "alpha");
    await userEvent.click(dialog.getByRole("button", { name: "Add Tags" }));
    await userEvent.fill(dialog.getByRole("textbox", { name: "Tags 2" }), "beta");
    await userEvent.fill(name, "v1.4");
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));

    await expect.poll(() => startCalls(calls).length).toBe(1);
    const started = startCalls(calls)[0]!;
    expect(started).toMatchObject({ workflow: "release", version: 1, fingerprint: "fp-1" });
    expect(started.key.length).toBeGreaterThan(0);
    expect(started.input).toEqual({
      name: "v1.4",
      dryRun: true,
      mode: "safe",
      count: 3,
      tags: ["alpha", "beta"],
    });
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({ env: ENVIRONMENT_ID, run: "run-1" });
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("keeps required field errors inline and does not launch until they are fixed", async () => {
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [releaseEntry()] };
        if (input.action === "start") return { runId: "run-2" };
        return {};
      },
    });
    const dialog = await openLauncherFromLibrary("Run release");
    const name = dialog.getByRole("textbox", { name: "Release name" });
    const mode = dialog.getByRole("combobox", { name: "Mode" });
    await userEvent.fill(name, "v1");
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.element(page.getByText("This field is required.", { exact: true })).toBeVisible();
    expect(startCalls(calls)).toHaveLength(0);
    await expect.element(dialog).toBeVisible();

    await userEvent.click(mode);
    await expect.element(page.getByRole("option", { name: "safe", exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("option", { name: "safe", exact: true }));
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    expect(startCalls(calls)[0]?.input).toEqual({ name: "v1", dryRun: false, mode: "safe" });
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({ env: ENVIRONMENT_ID, run: "run-2" });
  });

  it("prefills an inspected rerun, filters removed fields, and warns about changes", async () => {
    const run = oldRun();
    const calls: WorkflowStudioInput[] = [];
    const inspection: WorkflowInspection = {
      input: { name: "old", mode: "safe", count: 4, removed: "old-field" },
      fingerprint: "fp-1",
      origin: "trigger",
      logs: [],
    };
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [run], questions: [] },
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") {
          return { entries: [releaseEntry({ version: 2, fingerprint: "fp-2" })] };
        }
        if (input.action === "inspect") return { inspection };
        if (input.action === "start") return { runId: "run-3" };
        return {};
      },
    });
    const dialog = await openRerun("Run release again");
    await expect
      .element(
        page.getByText("This run used version 1. Running it now uses version 2.", { exact: true }),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "The workflow file changed since this run started. Check the inputs before running it again.",
          { exact: true },
        ),
      )
      .toBeVisible();

    const name = dialog.getByRole("textbox", { name: "Release name" });
    const mode = dialog.getByRole("combobox", { name: "Mode" });
    const count = dialog.getByRole("spinbutton", { name: "Count" });
    await expect.element(name).toHaveValue("old");
    await expect.element(mode).toMatchTextContent(/safe/);
    await expect.element(count).toHaveValue(4);
    expect(calls.filter((call) => call.action === "catalog")).toHaveLength(1);
    const inspected = calls.filter(
      (call): call is Extract<WorkflowStudioInput, { readonly action: "inspect" }> =>
        call.action === "inspect",
    );
    await expect.poll(() => inspected.length).toBe(2);
    expect(inspected.map((call) => call.runId)).toEqual([run.runId, run.runId]);
    expect(startCalls(calls)).toHaveLength(0);

    await userEvent.fill(name, "new");
    const beforeLaunch = calls.length;
    await userEvent.click(dialog.getByRole("button", { name: "Run again", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    const launched = calls
      .slice(beforeLaunch)
      .filter((call): call is StartCall => call.action === "start");
    expect(launched).toHaveLength(1);
    const started = launched[0]!;
    expect(started).toMatchObject({ workflow: "release", version: 2, fingerprint: "fp-2" });
    expect(started.input).toEqual({ name: "new", dryRun: false, mode: "safe", count: 4 });
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({ env: ENVIRONMENT_ID, run: "run-3" });
    await expect.element(dialog).not.toBeInTheDocument();
    expect(startCalls(calls)).toHaveLength(1);
  });

  it("uses the JSON fallback for complex schemas and keeps invalid JSON local", async () => {
    const run = oldRun();
    const calls: WorkflowStudioInput[] = [];
    const complex = releaseEntry({
      schema: {
        type: "object",
        properties: {
          config: { anyOf: [{ type: "string" }, { type: "number" }] },
        },
        required: ["config"],
      } as unknown as Schema.Json,
    });
    const inspection: WorkflowInspection = {
      input: { config: "kept", removed: true },
      fingerprint: "fp-1",
      origin: "trigger",
      logs: [],
    };
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [run], questions: [] },
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [complex] };
        if (input.action === "inspect") return { inspection };
        if (input.action === "start") return { runId: "run-10" };
        return {};
      },
    });
    const dialog = await openRerun("Run release again");
    const jsonBox = dialog.getByRole("textbox", { name: "Workflow input (JSON)" });
    await expect.element(jsonBox).toBeVisible();
    const textarea = jsonBox.element() as HTMLTextAreaElement;
    expect(textarea.value).toContain('"config": "kept"');
    expect(textarea.value).not.toContain("removed");

    await userEvent.fill(jsonBox, "{");
    await userEvent.click(dialog.getByRole("button", { name: "Run again", exact: true }));
    await expect.element(page.getByText(/Enter valid JSON\./)).toBeVisible();
    await expect.poll(() => document.activeElement === textarea).toBe(true);
    expect(startCalls(calls)).toHaveLength(0);

    await userEvent.fill(jsonBox, '{"config": 42}');
    await userEvent.click(dialog.getByRole("button", { name: "Run again", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    expect(startCalls(calls)[0]?.input).toEqual({ config: 42 });
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({ env: ENVIRONMENT_ID, run: "run-10" });
  });

  it("keeps the same key on retry and uses a new key for another run", async () => {
    const calls: WorkflowStudioInput[] = [];
    const starts: Array<Error | { readonly runId: string }> = [
      new Error("Terminal permission is required."),
      { runId: "run-4" },
      { runId: "run-5" },
    ];
    await using app = await openWorkflowApp({
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [releaseEntry()] };
        if (input.action === "start") {
          const next = starts.shift();
          if (next instanceof Error) throw next;
          return next ?? { runId: "run-4" };
        }
        return {};
      },
    });

    let dialog = await openLauncherFromLibrary("Run release");
    await userEvent.fill(dialog.getByRole("textbox", { name: "Release name" }), "v1");
    await userEvent.click(dialog.getByRole("combobox", { name: "Mode" }));
    await expect.element(page.getByRole("option", { name: "fast", exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("option", { name: "fast", exact: true }));
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect
      .element(dialog.getByText("Terminal permission is required.", { exact: true }))
      .toBeVisible();
    expect(startCalls(calls)).toHaveLength(1);

    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(2);
    const [first, retried] = startCalls(calls);
    expect(retried!.key).toBe(first!.key);
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({ env: ENVIRONMENT_ID, run: "run-4" });
    await expect.element(dialog).not.toBeInTheDocument();

    dialog = await openLauncherFromLibrary("Run release");
    await userEvent.fill(dialog.getByRole("textbox", { name: "Release name" }), "v1");
    await userEvent.click(dialog.getByRole("combobox", { name: "Mode" }));
    await expect.element(page.getByRole("option", { name: "fast", exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("option", { name: "fast", exact: true }));
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(3);
    expect(startCalls(calls)[2]!.key).not.toBe(first!.key);
    await expect
      .poll(() => app.router.state.location.search)
      .toMatchObject({ env: ENVIRONMENT_ID, run: "run-5" });
  });

  it("offers an off-by-default wake switch in chat and sends the thread", async () => {
    const name = "thread-wake";
    const input = { name: "v1", mode: "fast", removed: "drop" };
    const proposalText = [
      "```cox-run",
      JSON.stringify({ workflow: "release", input, plan: "Ship the release." }),
      "```",
    ].join("\n");
    const thread = chatProposalThread(name, [proposalText, proposalText]);
    const calls: WorkflowStudioInput[] = [];
    let started = 0;
    await using app = await openWorkflowApp({
      route: `/${ENVIRONMENT_ID}/${thread.id}`,
      threads: [thread],
      studio: (studioInput) => {
        calls.push(studioInput);
        if (studioInput.action === "catalog") return { entries: [releaseEntry()] };
        if (studioInput.action === "start") {
          started += 1;
          return { runId: `run-${7 + started}` };
        }
        return {};
      },
    });

    const cards = page.getByRole("group", { name: "Workflow run proposal release" });
    await expect.element(cards.first()).toBeVisible();
    expect(cards.elements()).toHaveLength(2);
    await userEvent.click(cards.first().getByRole("button", { name: "Review & launch" }));
    let dialog = page.getByRole("dialog", { name: "Run release" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByRole("textbox", { name: "Release name" })).toHaveValue("v1");
    await expect.element(dialog.getByRole("combobox", { name: "Mode" })).toHaveTextContent("fast");
    const wake = dialog.getByRole("switch", { name: "Wake this chat when the run finishes" });
    await expect.element(wake).not.toBeChecked();
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    expect(startCalls(calls)[0]).toMatchObject({ threadId: String(thread.id), wake: false });
    expect(startCalls(calls)[0]?.input).toEqual({ name: "v1", dryRun: false, mode: "fast" });
    await expect.poll(() => cards.elements().length).toBe(1);
    await expect.element(dialog).not.toBeInTheDocument();

    await userEvent.click(cards.first().getByRole("button", { name: "Review & launch" }));
    dialog = page.getByRole("dialog", { name: "Run release" });
    await expect.element(dialog).toBeVisible();
    const nextWake = dialog.getByRole("switch", { name: "Wake this chat when the run finishes" });
    await userEvent.click(nextWake);
    await expect.element(nextWake).toBeChecked();
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(2);
    expect(startCalls(calls)[1]).toMatchObject({ threadId: String(thread.id), wake: true });
    expect(startCalls(calls)[1]?.key).not.toBe(startCalls(calls)[0]?.key);
    await expect.poll(() => cards.elements().length).toBe(0);
    void app;
  });

  it("disables rerunning without permission and explains why", async () => {
    const run = oldRun();
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      permissions: [AuthOrchestrationReadScope, AuthTerminalReadScope],
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [run], questions: [] },
      studio: (input) => {
        calls.push(input);
        return input.action === "catalog" ? { entries: [releaseEntry()] } : {};
      },
    });
    const button = page.getByRole("button", { name: "Run again", exact: true });
    await expect.element(button).toBeVisible();
    await expect.element(button).toBeDisabled();
    await expect
      .element(button)
      .toHaveAttribute("title", "You do not have permission to run workflows on this server.");
    expect(startCalls(calls)).toEqual([]);
    void app;
  });

  it("labels manual-only workflows without a paused warning", async () => {
    const {
      nextAt: _nextAt,
      lastFire: _lastFire,
      ...manualEntry
    } = releaseEntry({
      triggers: [],
      enabled: false,
      phases: [],
    });
    await using app = await openWorkflowApp({
      studio: (input) =>
        input.action === "catalog"
          ? {
              entries: [manualEntry],
            }
          : {},
    });
    const dialog = await openLauncherFromLibrary("Run release");
    await expect.element(page.getByText(/Manual only/)).toBeVisible();
    expect(dialog.getByText(/Scheduled triggers are paused/).elements()).toHaveLength(0);
    expect(dialog.getByRole("button", { name: "Show details" }).elements()).toHaveLength(0);
    void app;
  });

  it("focuses and reveals an offscreen invalid field before a valid submit", async () => {
    const fields = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        `extra${index}`,
        { type: "string", title: `Extra ${index}` },
      ]),
    );
    const denseEntry = releaseEntry({
      schema: {
        type: "object",
        properties: {
          ...fields,
          target: { type: "number", title: "Target" },
        },
        required: ["target"],
      } as unknown as Schema.Json,
    });
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      width: 360,
      height: 720,
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [denseEntry] };
        if (input.action === "start") return { runId: "run-offscreen" };
        return {};
      },
    });
    const library = await openLibrary();
    await userEvent.click(library.getByRole("button", { name: /release/i }));
    await expect.element(library.getByRole("heading", { name: "release" })).toBeVisible();
    await userEvent.click(library.getByRole("button", { name: "Run", exact: true }));
    const dialog = page.getByRole("dialog", { name: "Run release" });
    await expect.element(dialog).toBeVisible();
    const target = dialog.getByRole("spinbutton", { name: "Target" });
    expect((target.element() as HTMLElement).getBoundingClientRect().top).toBeGreaterThan(
      window.innerHeight,
    );
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.element(page.getByText("This field is required.", { exact: true })).toBeVisible();
    await expect.poll(() => document.activeElement === target.element()).toBe(true);
    const rect = (target.element() as HTMLElement).getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(startCalls(calls)).toHaveLength(0);

    await userEvent.fill(target, "7");
    await userEvent.click(dialog.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    expect(startCalls(calls)[0]?.input).toMatchObject({ target: 7 });
    void app;
  });

  it("fits a long chat workflow title and footer in a narrow phone dialog", async () => {
    const longName = `release-${"very-long-workflow-name-".repeat(6)}end`;
    const thread = chatProposalThread("thread-long-title", [
      [
        "```cox-run",
        JSON.stringify({ workflow: longName, input: { name: "v1", mode: "fast" } }),
        "```",
      ].join("\n"),
    ]);
    await using app = await openWorkflowApp({
      width: 360,
      height: 720,
      route: `/${ENVIRONMENT_ID}/${thread.id}`,
      threads: [thread],
      studio: (input) =>
        input.action === "catalog" ? { entries: [releaseEntry({ name: longName })] } : {},
    });
    const card = page.getByRole("group", { name: `Workflow run proposal ${longName}` });
    await expect.element(card).toBeVisible();
    await userEvent.click(card.getByRole("button", { name: "Review & launch" }));
    const dialog = page.getByRole("dialog", { name: `Run ${longName}` });
    await expect.element(dialog).toBeVisible();
    const wake = dialog.getByRole("switch", { name: "Wake this chat when the run finishes" });
    const run = dialog.getByRole("button", { name: "Run", exact: true });
    await expect.element(wake).toBeVisible();
    await expect.element(run).toBeVisible();
    const popup = dialog.element() as HTMLElement;
    const title = dialog.getByRole("heading", { name: `Run ${longName}` }).element() as HTMLElement;
    expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(
      popup.getBoundingClientRect().right + 0.5,
    );
    expect(popup.scrollWidth).toBeLessThanOrEqual(popup.clientWidth + 0.5);
    expect(popup.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth + 0.5);
    const footer = run.element().closest<HTMLElement>('[data-slot="dialog-footer"]')!;
    expect(run.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right + 0.5,
    );
    expect(footer.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight + 0.5);
    void app;
  });

  it("fits the run controls in a narrow phone dialog", async () => {
    await using app = await openWorkflowApp({
      width: 360,
      height: 720,
      studio: (input) =>
        input.action === "catalog"
          ? {
              entries: [
                releaseEntry({
                  description:
                    "Ship a release with a long description that wraps cleanly on a small screen.",
                }),
              ],
            }
          : {},
    });
    const library = await openLibrary();
    await userEvent.click(library.getByRole("button", { name: /release/i }));
    await expect.element(library.getByRole("heading", { name: "release" })).toBeVisible();
    await userEvent.click(library.getByRole("button", { name: "Run", exact: true }));
    const dialog = page.getByRole("dialog", { name: "Run release" });
    await expect.element(dialog).toBeVisible();
    const button = dialog.getByRole("button", { name: "Run", exact: true });
    await expect.element(button).toBeVisible();
    const element = button.element() as HTMLElement;
    const footer = element.closest<HTMLElement>('[data-slot="dialog-footer"]')!;
    expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right + 0.5,
    );
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
    void app;
  });
});
