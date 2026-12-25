import {
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  ServerProvider,
  type KnowledgeEntry,
  type MemoryAgent,
  type MemoryCaptureState,
  type MemoryMaintenanceAction,
  type MemoryMaintenanceState,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { setLanguagePreference } from "~/i18n";
import "~/index.css";

import { render } from "../../../test/render";
import { MemoryMaintenanceView, type MemoryMaintenanceViewProps } from "./MemoryMaintenance";

function memory(id: string, title: string, body: string, personal = false): KnowledgeEntry {
  return {
    id,
    kind: "memory",
    title,
    body,
    category: "Release",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    author: "user",
    source: null,
    planId: null,
    dependsOn: [],
    priority: "normal",
    done: false,
    threadId: null,
    personal,
    shared: false,
    comments: [],
  };
}

const first = memory(
  "11111111-1111-4111-8111-111111111111",
  "Deployment window",
  "Deploy after the backup and before the traffic switch.",
);
const second = memory(
  "22222222-2222-4222-8222-222222222222",
  "Deployment window",
  "Deploy after the backup and before the traffic switch.",
);
const conflict = memory(
  "33333333-3333-4333-8333-333333333333",
  "Rollback owner",
  "The release captain owns rollback.",
);
const archived = memory(
  "44444444-4444-4444-8444-444444444444",
  "Retired staging host",
  "The old staging host is no longer in use.",
);
const personal = memory(
  "55555555-5555-4555-8555-555555555555",
  "Private editor preference",
  "Use my personal editor settings.",
  true,
);
const suggestions: MemoryMaintenanceState["suggestions"] = [
  {
    kind: "merge",
    ids: [first.id, second.id],
    title: "Deployment window",
    body: first.body,
    reason: "These memories are exact duplicates.",
  },
  {
    kind: "conflict",
    ids: [conflict.id],
    title: "Rollback ownership",
    body: "The on-call release captain confirms and owns rollback.",
    reason: "Resolve the owner before the next release.",
  },
  {
    kind: "archive",
    ids: [archived.id],
    title: "Archive retired staging host",
    body: "",
    reason: "This retired host has not been used recently.",
  },
];

const reasoning = createModelCapabilities({
  optionDescriptors: [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      role: "reasoning",
      currentValue: "medium",
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
    },
  ],
});
const primaryInstanceId = ProviderInstanceId.make("codex");
const secondaryInstanceId = ProviderInstanceId.make("other");
const primaryServiceId = ModelServiceId.make("example");
const secondaryServiceId = ModelServiceId.make("other");
const projectId = ProjectId.make("project-memory");
const decodeService = Schema.decodeSync(ModelServiceConfig);
const decodeProvider = Schema.decodeSync(ServerProvider);
const primaryService = decodeService({
  name: "Example AI",
  revision: 7,
  baseUrl: "https://example.test/v1",
  protocol: "openai-chat",
  enabled: true,
  models: [{ id: "reasoner-1", name: "Reasoner", capabilities: reasoning }],
});
const secondaryService = decodeService({
  name: "Other AI",
  revision: 8,
  baseUrl: "https://other.test/v1",
  protocol: "openai-chat",
  enabled: true,
  models: [{ id: "reasoner-2", name: "Second Reasoner", capabilities: reasoning }],
});
const providers: ReadonlyArray<ServerProvider> = [
  decodeProvider({
    instanceId: primaryInstanceId,
    driver: "codex",
    displayName: "Example AI",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    availability: "available",
    modelCatalogSource: "model-service",
    models: [
      {
        slug: "reasoner-1",
        name: "Reasoner",
        isCustom: false,
        isDefault: true,
        capabilities: reasoning,
      },
    ],
  }),
  decodeProvider({
    instanceId: secondaryInstanceId,
    driver: "codex",
    displayName: "Other AI",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    availability: "available",
    modelCatalogSource: "model-service",
    models: [
      {
        slug: "reasoner-2",
        name: "Second Reasoner",
        isCustom: false,
        capabilities: reasoning,
      },
    ],
  }),
];

function environmentSettings(options: { revision?: number; primaryEnabled?: boolean } = {}) {
  const revision = options.revision ?? 7;
  const primaryEnabled = options.primaryEnabled ?? true;
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerInstances: {
      [primaryInstanceId]: {
        driver: ProviderDriverKind.make("codex"),
        displayName: "Example AI",
        enabled: primaryEnabled,
        modelService: { serviceId: primaryServiceId, modelIds: [] },
      },
      [secondaryInstanceId]: {
        driver: ProviderDriverKind.make("codex"),
        displayName: "Other AI",
        enabled: true,
        modelService: { serviceId: secondaryServiceId, modelIds: [] },
      },
    },
    modelServices: {
      [primaryServiceId]: { ...primaryService, revision },
      [secondaryServiceId]: secondaryService,
    },
  };
  return settings;
}

const defaultEnvironmentSettings = environmentSettings();
const staleEnvironmentSettings = environmentSettings({ revision: 99 });
const unavailableEnvironmentSettings = environmentSettings({ primaryEnabled: false });
const primaryAgent: MemoryAgent = {
  modelSelection: { instanceId: primaryInstanceId, model: "reasoner-1" },
  serviceId: primaryServiceId,
  modelId: "reasoner-1",
  serviceRevision: 7,
};
const secondaryAgent: MemoryAgent = {
  modelSelection: { instanceId: secondaryInstanceId, model: "reasoner-2" },
  serviceId: secondaryServiceId,
  modelId: "reasoner-2",
  serviceRevision: 8,
};
const defaultCapture: MemoryCaptureState = {
  settings: { enabled: false, history: false, dailyLimit: 3 },
  lastRunAt: null,
  error: null,
  saved: 0,
  usedToday: 0,
  lastTitles: [],
};
const state: MemoryMaintenanceState = {
  revision: "maintenance-1",
  settings: { schedule: "off", autoApply: false, agent: null },
  capture: defaultCapture,
  suggestions,
  originals: [first, second, conflict, archived],
  lastRunAt: "2026-12-22T10:30:00.000Z",
  error: null,
  canUndo: true,
  added: 23,
  running: false,
};

function fixture(overrides: Partial<MemoryMaintenanceViewProps> = {}) {
  const actions: MemoryMaintenanceAction[] = [];
  const calls = { refreshed: 0, closed: 0 };
  const props: MemoryMaintenanceViewProps = {
    state,
    busy: false,
    error: null,
    environmentId: null,
    projectId,
    environmentSettings: defaultEnvironmentSettings,
    providers,
    send: async (action) => {
      actions.push(action);
      return true;
    },
    refresh: () => {
      calls.refreshed++;
    },
    onClose: () => {
      calls.closed++;
    },
    ...overrides,
  };
  return { actions, calls, props };
}

const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });

async function openAgentPicker(currentLabel: string | null) {
  await page
    .getByRole("button", {
      name: currentLabel ? `Memory agent: ${currentLabel}` : "Choose memory agent",
    })
    .click();
}

async function selectAgent(option: RegExp, providerName?: string) {
  if (providerName) await page.getByRole("button", { name: providerName }).click();
  await page.getByRole("option", { name: option }).click();
}

async function viewport(width: number, height: number) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
}

it("previews project-only changes, applies selected indexes, and keeps pending runs blocked", async () => {
  await using _viewport = await viewport(390, 844);
  const { props, actions } = fixture();
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  const run = button("Run now");
  await expect.element(run).toBeDisabled();
  await expect
    .element(
      page.getByText("Apply or dismiss all pending suggestions before running maintenance again."),
    )
    .toBeVisible();
  await expect.element(page.getByText(personal.title)).not.toBeInTheDocument();
  const before = page.getByRole("region", { name: "Before", exact: true });
  const after = page.getByRole("region", { name: "After", exact: true });
  await expect.element(before.getByText(first.title).first()).toBeVisible();
  await expect.element(after.getByText(first.body).first()).toBeVisible();
  await page.getByRole("checkbox", { name: `Select suggestion: ${suggestions[0]!.title}` }).click();
  await page.getByRole("checkbox", { name: `Select suggestion: ${suggestions[2]!.title}` }).click();
  await button("Apply selected (2)").click();
  expect(actions).toEqual([{ type: "apply", indexes: [0, 2] }]);
  await expect.element(run).toBeDisabled();
  await button("Dismiss suggestions").click();
  expect(actions).toEqual([{ type: "apply", indexes: [0, 2] }, { type: "dismiss" }]);
  const dialog = page.getByRole("dialog", { name: /Memory maintenance/ }).element();
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
});

it("uses one shared memory agent and reasoning across maintenance and capture", async () => {
  const { props, actions } = fixture({
    state: { ...state, suggestions: [], canUndo: false },
  });
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await expect
    .element(
      page.getByText(
        "Cox compares project memories locally and only suggests exact duplicates. No memory text is sent to a model.",
      ),
    )
    .toBeVisible();
  expect(page.getByRole("button", { name: "Choose memory agent" }).elements()).toHaveLength(1);
  await openAgentPicker(null);
  await selectAgent(/^Reasoner/);
  expect(actions).toEqual([
    {
      type: "settings",
      settings: { ...state.settings, agent: primaryAgent },
    },
  ]);

  const agentState = {
    ...state,
    suggestions: [],
    settings: { ...state.settings, agent: primaryAgent },
  };
  await screen.rerender(<MemoryMaintenanceView {...props} state={agentState} />);
  await expect
    .element(page.getByRole("button", { name: "Memory agent: Reasoner · Example AI" }))
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "Reasoner · Example AI starts a regular full-access thread and edits project memories directly, without a preview or batch undo. Normal tools, including commands and file edits, are available. Scheduled runs start automatically and may incur charges.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole("switch", { name: "Automatically apply suggestions" }))
    .not.toBeInTheDocument();
  await page.getByText("Automatic memory capture", { exact: true }).click();
  await expect.element(page.getByText("Capture agent", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Uses Reasoner · Example AI, selected above.", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("combobox", { name: "Capture model" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("combobox", { name: "Maintenance model" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: /Medium/ }).click();
  await page.getByRole("menuitemradio", { name: /^High/ }).click();
  expect(actions[1]).toEqual({
    type: "settings",
    settings: {
      ...agentState.settings,
      agent: {
        ...primaryAgent,
        modelSelection: {
          ...primaryAgent.modelSelection,
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      },
    },
  });
  await button("Run now").click();
  expect(actions[2]).toEqual({ type: "run", allowAgentThread: true });
});

it("requires consent and discloses privacy before scheduling agent reviews", async () => {
  const initial = {
    ...state,
    suggestions: [],
    canUndo: false,
    settings: { ...state.settings, agent: primaryAgent },
  };
  const { props, actions } = fixture({ state: initial });
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await expect
    .element(
      page.getByText(
        "Reasoner · Example AI starts a regular full-access thread and edits project memories directly, without a preview or batch undo. Normal tools, including commands and file edits, are available. Scheduled runs start automatically and may incur charges.",
        { exact: true },
      ),
    )
    .toBeVisible();
  const schedule = page.getByRole("combobox", { name: "Maintenance schedule" });
  await schedule.click();
  await page.getByRole("option", { name: "Daily", exact: true }).click();
  const consent = page.getByRole("alertdialog");
  await expect.element(consent).toBeVisible();
  await expect.element(consent.getByText("Allow scheduled agent reviews?")).toBeVisible();
  await expect
    .element(
      consent.getByText(
        "Reasoner · Example AI starts a regular full-access thread and edits project memories directly, without a preview or batch undo. Normal tools, including commands and file edits, are available. Scheduled runs start automatically and may incur charges.",
        { exact: true },
      ),
    )
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Cancel").click();
  expect(actions).toEqual([]);
  await schedule.click();
  await page.getByRole("option", { name: "Daily", exact: true }).click();
  await button("Allow agent and enable schedule").click();
  expect(actions).toEqual([
    {
      type: "settings",
      settings: { ...initial.settings, schedule: "daily" },
      allowAgentThread: true,
    },
  ]);

  const scheduledState: MemoryMaintenanceState = {
    ...initial,
    settings: { ...initial.settings, schedule: "daily" },
  };
  await screen.rerender(<MemoryMaintenanceView {...props} state={scheduledState} />);
  await openAgentPicker("Reasoner · Example AI");
  await selectAgent(/^Second Reasoner/, "Other AI");
  await expect.element(page.getByText("Use this agent for scheduled reviews?")).toBeVisible();
  await expect
    .element(
      page.getByText(
        "Scheduled agent reviews will use Second Reasoner · Other AI when the schedule runs.",
      ),
    )
    .toBeVisible();
  await button("Allow agent and save").click();
  expect(actions).toEqual([
    {
      type: "settings",
      settings: { ...initial.settings, schedule: "daily" },
      allowAgentThread: true,
    },
    {
      type: "settings",
      settings: { ...scheduledState.settings, agent: secondaryAgent },
      allowAgentThread: true,
    },
  ]);
});

it("requires separate confirmation for automatic apply and preserves conflict review", async () => {
  const { props, actions } = fixture({ state: { ...state, suggestions: [] } });
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  await expect
    .element(page.getByText("Only exact duplicates are merged automatically.", { exact: true }))
    .toBeVisible();
  const toggle = page.getByRole("switch", { name: "Automatically apply suggestions" });
  await toggle.click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText("Apply suggestions automatically?")).toBeVisible();
  await expect
    .element(
      page.getByText(
        "Cox will automatically merge exact duplicate project memories. You can turn this off at any time.",
        { exact: true },
      ),
    )
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Cancel").click();
  expect(actions).toEqual([]);
  await toggle.click();
  await button("Turn on automatic apply").click();
  expect(actions).toEqual([
    {
      type: "settings",
      settings: { ...state.settings, autoApply: true },
    },
  ]);
});

it("confirms transfer of active capture, preserves quota, and only removes the agent after capture is off", async () => {
  const activeSettings = { ...state.settings, agent: primaryAgent };
  const activeCapture: MemoryCaptureState = {
    ...defaultCapture,
    settings: { enabled: true, history: false, dailyLimit: 3 },
    lastRunAt: "2026-12-22T10:30:00.000Z",
    saved: 2,
    usedToday: 1,
    lastTitles: ["Existing captured title"],
  };
  const activeState = {
    ...state,
    suggestions: [],
    canUndo: false,
    settings: activeSettings,
    capture: activeCapture,
  };
  const { props, actions } = fixture({ state: activeState });
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  const clear = button("Use local duplicate checks only");
  await expect.element(clear).toBeDisabled();
  await expect
    .element(page.getByText("Turn off both capture sources before removing the memory agent."))
    .toBeVisible();
  await openAgentPicker("Reasoner · Example AI");
  await selectAgent(/^Second Reasoner/, "Other AI");
  await expect.element(page.getByText("Transfer automatic capture to this agent?")).toBeVisible();
  await expect
    .element(
      page.getByText(
        "Automatic capture is on. Existing capture settings and quota are preserved, and future capture runs will transfer to Second Reasoner · Other AI. Capture sends regular user and final assistant text and eligible project memories without tools; weekly history also includes older conversations. Failed requests may still incur charges.",
        { exact: true },
      ),
    )
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Cancel").click();
  expect(actions).toEqual([]);
  await openAgentPicker("Reasoner · Example AI");
  await selectAgent(/^Second Reasoner/, "Other AI");
  await button("Transfer and save agent").click();
  const transferredSettings = { ...activeSettings, agent: secondaryAgent };
  expect(actions).toEqual([
    {
      type: "settings",
      settings: transferredSettings,
      confirmCaptureTransfer: true,
    },
  ]);

  const transferredState = { ...activeState, settings: transferredSettings };
  await screen.rerender(<MemoryMaintenanceView {...props} state={transferredState} />);
  await page.getByText("Automatic memory capture", { exact: true }).click();
  await page.getByRole("switch", { name: "Capture finished replies" }).click();
  expect(actions[1]).toEqual({
    type: "capture",
    settings: { enabled: false, history: false, dailyLimit: 3 },
  });
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

  const disabledCapture = {
    ...activeCapture,
    settings: { ...activeCapture.settings, enabled: false },
  };
  const disabledState = { ...transferredState, capture: disabledCapture };
  await screen.rerender(<MemoryMaintenanceView {...props} state={disabledState} />);
  await expect.element(clear).toBeEnabled();
  await clear.click();
  expect(actions[2]).toEqual({
    type: "settings",
    settings: { ...transferredSettings, agent: null },
  });
});

it("requires consent before assigning an agent to legacy active capture and preserves capture settings", async () => {
  const legacyCapture: MemoryCaptureState = {
    ...defaultCapture,
    settings: { enabled: true, history: true, dailyLimit: 4 },
    lastRunAt: "2026-12-22T10:30:00.000Z",
    saved: 2,
    usedToday: 2,
    lastTitles: ["Legacy title one", "Legacy title two"],
  };
  const legacyState = {
    ...state,
    suggestions: [],
    canUndo: false,
    settings: { ...state.settings, agent: null },
    capture: legacyCapture,
  };
  const { props, actions } = fixture({ state: legacyState });
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await expect
    .element(
      page.getByText(
        "Previously configured capture is paused until you choose a memory agent. Capture settings and quota are preserved.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await openAgentPicker(null);
  await selectAgent(/^Reasoner/);
  await expect.element(page.getByText("Transfer automatic capture to this agent?")).toBeVisible();
  await expect
    .element(
      page.getByText(
        "Automatic capture is on. Existing capture settings and quota are preserved, and future capture runs will transfer to Reasoner · Example AI. Capture sends regular user and final assistant text and eligible project memories without tools; weekly history also includes older conversations. Failed requests may still incur charges.",
        { exact: true },
      ),
    )
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Transfer and save agent").click();
  const updatedSettings = { ...legacyState.settings, agent: primaryAgent };
  expect(actions).toEqual([
    {
      type: "settings",
      settings: updatedSettings,
      confirmCaptureTransfer: true,
    },
  ]);
  await screen.rerender(
    <MemoryMaintenanceView {...props} state={{ ...legacyState, settings: updatedSettings }} />,
  );
  await page.getByText("Automatic memory capture", { exact: true }).click();
  await expect
    .element(page.getByRole("switch", { name: "Capture finished replies" }))
    .toBeChecked();
  await expect
    .element(page.getByRole("switch", { name: "Review older conversations weekly" }))
    .toBeChecked();
  expect(
    (page.getByRole("spinbutton", { name: "Daily capture limit" }).element() as HTMLInputElement)
      .value,
  ).toBe("4");
  await expect
    .element(page.getByText("Completed batches today (UTC): 2 / 4", { exact: true }))
    .toBeVisible();
});

it("requires capture transfer consent when changing agent traits during active capture", async () => {
  const activeSettings = { ...state.settings, agent: primaryAgent };
  const activeCapture: MemoryCaptureState = {
    ...defaultCapture,
    settings: { enabled: true, history: true, dailyLimit: 4 },
    lastRunAt: "2026-12-22T10:30:00.000Z",
    saved: 2,
    usedToday: 2,
  };
  const activeState = {
    ...state,
    suggestions: [],
    canUndo: false,
    settings: activeSettings,
    capture: activeCapture,
  };
  const { props, actions } = fixture({ state: activeState });
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  await page.getByRole("button", { name: /Medium/ }).click();
  await page.getByRole("menuitemradio", { name: /^High/ }).click();
  await expect.element(page.getByText("Transfer automatic capture to this agent?")).toBeVisible();
  await expect
    .element(
      page.getByText(
        "Automatic capture is on. Existing capture settings and quota are preserved, and future capture runs will transfer to Reasoner · Example AI. Capture sends regular user and final assistant text and eligible project memories without tools; weekly history also includes older conversations. Failed requests may still incur charges.",
        { exact: true },
      ),
    )
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Transfer and save agent").click();
  expect(actions).toEqual([
    {
      type: "settings",
      settings: {
        ...activeSettings,
        agent: {
          ...primaryAgent,
          modelSelection: {
            ...primaryAgent.modelSelection,
            options: [{ id: "reasoningEffort", value: "high" }],
          },
        },
      },
      confirmCaptureTransfer: true,
    },
  ]);
});

it("names combined maintenance and capture transfer consent", async () => {
  const activeState = {
    ...state,
    suggestions: [],
    settings: { ...state.settings, schedule: "daily" as const, agent: primaryAgent },
    capture: { ...defaultCapture, settings: { enabled: true, history: true, dailyLimit: 3 } },
  };
  const { props, actions } = fixture({ state: activeState });
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  await openAgentPicker("Reasoner · Example AI");
  await selectAgent(/^Second Reasoner/, "Other AI");
  await expect
    .element(page.getByText("Transfer memory maintenance and capture to this agent?"))
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "Scheduled agent reviews will use Second Reasoner · Other AI when the schedule runs.",
      ),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        /Automatic capture is on. Existing capture settings and quota are preserved, and future capture runs will transfer to Second Reasoner · Other AI./,
      ),
    )
    .toBeVisible();
  await button("Cancel").click();
  expect(actions).toEqual([]);
});

it("sends run and undo, displays and clears run IDs, and retries loading errors", async () => {
  const { props, actions, calls } = fixture({
    state: { ...state, suggestions: [], lastRunId: "maintenance-run-123" },
  });
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try {
    await using screen = await render(<MemoryMaintenanceView {...props} />);
    await expect.element(page.getByText("maintenance-run-123", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Copy run ID" }).click();
    expect(writeText).toHaveBeenCalledWith("maintenance-run-123");
    await expect.element(page.getByRole("button", { name: "Copied" })).toBeVisible();
    await button("Run now").click();
    await button("Undo latest batch").click();
    expect(actions).toEqual([{ type: "run" }, { type: "undo" }]);
    await screen.rerender(
      <MemoryMaintenanceView {...props} state={{ ...state, suggestions: [] }} />,
    );
    await expect
      .element(page.getByText("maintenance-run-123", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Copy run ID" })).not.toBeInTheDocument();
    await screen.rerender(
      <MemoryMaintenanceView {...props} state={null} error="Connection lost" />,
    );
    expect(page.getByRole("alert").element().textContent).toContain("Connection lost");
    await button("Retry").click();
    expect(calls.refreshed).toBe(1);
  } finally {
    writeText.mockRestore();
  }
});

it("disables suggestions that reference missing or personal memories", async () => {
  const personalSuggestion: MemoryMaintenanceState["suggestions"] = [
    {
      kind: "distill",
      ids: [first.id, personal.id],
      title: "Unsafe mixed suggestion",
      body: "Do not apply.",
      reason: "A personal memory must never enter maintenance.",
    },
  ];
  const { props } = fixture({ state: { ...state, suggestions: personalSuggestion } });
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  await expect
    .element(page.getByRole("checkbox", { name: "Select suggestion: Unsafe mixed suggestion" }))
    .toBeDisabled();
  await expect.element(button("Select all")).toBeDisabled();
  await expect.element(button("Apply selected (0)")).toBeDisabled();
  await expect.element(page.getByText(personal.title)).not.toBeInTheDocument();
  await expect.element(page.getByText(/Original memories are unavailable/)).toBeVisible();
});

it("reports stale and unavailable agents and reconfirms or clears them", async () => {
  const initial = {
    ...state,
    suggestions: [],
    canUndo: false,
    settings: { ...state.settings, agent: primaryAgent },
  };
  const { props, actions } = fixture({
    state: initial,
    environmentSettings: staleEnvironmentSettings,
  });
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await expect
    .element(
      page.getByText(
        "The selected memory agent's service configuration changed. Reconfirm the agent before running it.",
      ),
    )
    .toBeVisible();
  await button("Reconfirm agent").click();
  expect(actions).toEqual([
    {
      type: "settings",
      settings: {
        ...initial.settings,
        agent: { ...primaryAgent, serviceRevision: 99 },
      },
    },
  ]);
  await screen.rerender(
    <MemoryMaintenanceView {...props} environmentSettings={unavailableEnvironmentSettings} />,
  );
  await expect
    .element(
      page.getByText(
        "The selected memory agent is unavailable. Choose an enabled Cox-bound agent, use local duplicate checks, or turn off automatic capture.",
      ),
    )
    .toBeVisible();
  await expect.element(button("Reconfirm agent")).not.toBeInTheDocument();
  await button("Use local duplicate checks only").click();
  expect(actions[1]).toEqual({
    type: "settings",
    settings: { ...initial.settings, agent: null },
  });
});

it("localizes maintenance errors and fits a narrow Chinese layout", async () => {
  await using _viewport = await viewport(320, 740);
  setLanguagePreference("zh");
  try {
    const { props } = fixture({
      state: {
        ...state,
        suggestions: [],
        canUndo: false,
        lastRunId: "maint-run-zh",
        error: "Memory maintenance failed: tool_denied",
      },
    });
    await using screen = await render(<MemoryMaintenanceView {...props} />);
    await expect.element(page.getByText("记忆维护", { exact: true }).first()).toBeVisible();
    await expect
      .element(
        page.getByText("维护失败：智能体尝试使用记忆维护不允许的工具。请重试；未做任何更改。", {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByText("maint-run-zh", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "复制运行 ID" })).toBeVisible();
    const dialog = page.getByRole("dialog", { name: /记忆维护/ }).element();
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{
          ...state,
          suggestions: [],
          canUndo: false,
          error: "Memory maintenance failed: agent_unavailable",
        }}
      />,
    );
    await expect
      .element(
        page.getByText(
          "维护失败：所选记忆智能体不可用。请选择已启用的 Cox 绑定智能体或使用本地查重。",
          {
            exact: true,
          },
        ),
      )
      .toBeVisible();
    await expect.element(page.getByText("maint-run-zh", { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "复制运行 ID" })).not.toBeInTheDocument();
    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{
          ...state,
          suggestions: [],
          canUndo: false,
          error: "Memory analysis interrupted. Try again.",
        }}
      />,
    );
    await expect.element(page.getByText("记忆维护已中断。请重试。", { exact: true })).toBeVisible();
    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{
          ...state,
          suggestions: [],
          canUndo: false,
          error: "Memory analysis failed. Check the selected model and try again.",
        }}
      />,
    );
    await expect
      .element(page.getByText("记忆维护失败。请检查所选记忆智能体后重试。", { exact: true }))
      .toBeVisible();
    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{
          ...state,
          suggestions: [],
          canUndo: false,
          error: "Memory maintenance is unavailable. Refresh and try again.",
        }}
      />,
    );
    await expect
      .element(page.getByText("记忆设置已更改。请刷新并查看最新设置后再重试。", { exact: true }))
      .toBeVisible();
    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{ ...state, suggestions: [], canUndo: false, error: "raw-provider-secret" }}
      />,
    );
    await expect
      .element(page.getByText("记忆维护失败。请检查所选记忆智能体后重试。", { exact: true }))
      .toBeVisible();
    expect(document.body.textContent).not.toContain("raw-provider-secret");
    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{ ...state, suggestions: [], canUndo: false, error: null }}
      />,
    );
    await expect
      .element(page.getByText("记忆维护失败。请检查所选记忆智能体后重试。"))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await page.getByText("自动提取项目记忆", { exact: true }).click();
    await expect.element(page.getByText("提取智能体", { exact: true })).toBeVisible();
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
  } finally {
    setLanguagePreference("en");
  }
});

it("keeps the review within the dialog on desktop and mobile", async () => {
  await using _viewport = await viewport(1280, 960);
  const { props } = fixture();
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  const dialog = page.getByRole("dialog", { name: /Memory maintenance/ }).element();
  page.getByText("Review before and after", { exact: true }).first().element().scrollIntoView({
    block: "center",
  });
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
  await page.viewport(390, 844);
  page.getByText("Review before and after", { exact: true }).first().element().scrollIntoView({
    block: "center",
  });
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
});
