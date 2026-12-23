import type {
  KnowledgeEntry,
  MemoryMaintenanceAction,
  MemoryMaintenanceState,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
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
const state: MemoryMaintenanceState = {
  revision: "maintenance-1",
  settings: { schedule: "off", autoApply: false, model: null },
  suggestions,
  originals: [first, second, conflict, archived],
  lastRunAt: "2026-12-22T10:30:00.000Z",
  error: null,
  canUndo: true,
  added: 23,
  running: false,
};
const models = [{ serviceId: "example", modelId: "reasoner-1", label: "Reasoner · Example AI" }];

function fixture(overrides: Partial<MemoryMaintenanceViewProps> = {}) {
  const actions: MemoryMaintenanceAction[] = [];
  const calls = { refreshed: 0, closed: 0 };
  const props: MemoryMaintenanceViewProps = {
    state,
    busy: false,
    error: null,
    models,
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

it("saves schedule and model choices with full settings and discloses model cost and privacy", async () => {
  const { props, actions } = fixture({
    state: { ...state, suggestions: [], canUndo: false },
  });
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await expect.element(button("Run now")).toBeEnabled();
  await page.getByRole("combobox", { name: "Maintenance schedule" }).click();
  await page.getByRole("option", { name: "Weekly", exact: true }).click();
  expect(actions[0]).toEqual({
    type: "settings",
    settings: { schedule: "weekly", autoApply: false, model: null },
  });
  await page.getByRole("combobox", { name: "Maintenance model" }).click();
  await page.getByRole("option", { name: models[0]!.label, exact: true }).click();
  expect(actions[1]).toEqual({
    type: "settings",
    settings: {
      schedule: "off",
      autoApply: false,
      model: { serviceId: "example", modelId: "reasoner-1" },
    },
  });
  const modelState = {
    ...state,
    suggestions: [],
    settings: { ...state.settings, model: { serviceId: "example", modelId: "reasoner-1" } },
  };
  await screen.rerender(<MemoryMaintenanceView {...props} state={modelState} />);
  await expect
    .element(page.getByText(/Reasoner · Example AI receives this project's memory titles and text/))
    .toBeVisible();
  await expect
    .element(page.getByText(/Model charges and the provider's privacy terms apply/))
    .toBeVisible();
});

it("requires separate confirmation for automatic apply and preserves conflict review", async () => {
  const { props, actions } = fixture({ state: { ...state, suggestions: [] } });
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  const toggle = page.getByRole("switch", { name: "Automatically apply suggestions" });
  await toggle.click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  expect(actions).toEqual([]);
  await button("Cancel").click();
  expect(actions).toEqual([]);
  await toggle.click();
  await button("Turn on automatic apply").click();
  expect(actions).toEqual([
    {
      type: "settings",
      settings: { schedule: "off", autoApply: true, model: null },
    },
  ]);
  await expect
    .element(
      page.getByText(
        "Only exact duplicates and eligible low-priority memories older than 90 days can be applied automatically. Semantic merges, distillation, and conflicts always require your approval.",
      ),
    )
    .toBeVisible();
});

it("shows the model safety warning before activating a model-backed schedule", async () => {
  const model = { serviceId: "example", modelId: "reasoner-1" };
  const { props, actions } = fixture({
    state: {
      ...state,
      suggestions: [],
      settings: { schedule: "off", autoApply: false, model },
    },
  });
  await using _screen = await render(<MemoryMaintenanceView {...props} />);
  const schedule = page.getByRole("combobox", { name: "Maintenance schedule" });
  await schedule.click();
  await page.getByRole("option", { name: "Daily", exact: true }).click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText("Allow scheduled model reviews?")).toBeVisible();
  await expect
    .element(page.getByText(/Before the schedule starts, Reasoner · Example AI will receive/))
    .toBeVisible();
  expect(actions).toEqual([]);
  await button("Cancel").click();
  expect(actions).toEqual([]);
  await schedule.click();
  await page.getByRole("option", { name: "Daily", exact: true }).click();
  await button("Allow model and enable schedule").click();
  expect(actions).toEqual([
    {
      type: "settings",
      settings: { schedule: "daily", autoApply: false, model },
    },
  ]);
});

it("sends run and undo and retries loading errors", async () => {
  const { props, actions, calls } = fixture({ state: { ...state, suggestions: [] } });
  await using screen = await render(<MemoryMaintenanceView {...props} />);
  await button("Run now").click();
  await button("Undo latest batch").click();
  expect(actions).toEqual([{ type: "run" }, { type: "undo" }]);
  await screen.rerender(<MemoryMaintenanceView {...props} state={null} error="Connection lost" />);
  expect(page.getByRole("alert").element().textContent).toContain("Connection lost");
  await button("Retry").click();
  expect(calls.refreshed).toBe(1);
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

it("localizes analysis errors and fits a narrow Chinese layout", async () => {
  await using _viewport = await viewport(320, 740);
  setLanguagePreference("zh");
  try {
    const { props } = fixture({
      state: {
        ...state,
        error: "Memory analysis failed. Check the selected model and try again.",
      },
    });
    await using screen = await render(<MemoryMaintenanceView {...props} />);
    await expect.element(page.getByText("记忆维护", { exact: true }).first()).toBeVisible();
    await expect.element(page.getByText("记忆分析失败。请检查所选模型，然后重试。")).toBeVisible();
    await screen.rerender(
      <MemoryMaintenanceView
        {...props}
        state={{ ...state, error: "Memory analysis interrupted. Try again." }}
      />,
    );
    await expect.element(page.getByText("记忆分析已中断。请重试。")).toBeVisible();
    const dialog = page.getByRole("dialog", { name: /记忆维护/ }).element();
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
  await page
    .getByText("Review before and after", { exact: true })
    .first()
    .element()
    .scrollIntoView({
      block: "center",
    });
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
  await page.viewport(390, 844);
  await page
    .getByText("Review before and after", { exact: true })
    .first()
    .element()
    .scrollIntoView({
      block: "center",
    });
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
});
