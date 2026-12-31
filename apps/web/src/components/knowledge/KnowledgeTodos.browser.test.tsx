import {
  EnvironmentId,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { initializeI18n, LANGUAGE_STORAGE_KEY, setLanguagePreference } from "~/i18n";
import "~/index.css";
import { act, render } from "../../../test/render";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { KnowledgeTodosView } from "./KnowledgeTodos";
import type { KnowledgeActions } from "./useKnowledgeActions";

const environmentId = EnvironmentId.make("knowledge-todos-browser-test");
const threadId = ThreadId.make("todo-thread");
const timestamp = "2026-01-01T00:00:00.000Z";

function entry(id: string, changes: Partial<KnowledgeEntry> = {}): KnowledgeEntry {
  return {
    id,
    kind: "todo",
    title: id,
    body: "",
    category: "",
    createdAt: timestamp,
    updatedAt: timestamp,
    author: "user",
    source: null,
    planId: null,
    dependsOn: [],
    priority: "normal",
    done: false,
    threadId: null,
    personal: false,
    shared: false,
    comments: [],
    ...changes,
  };
}

function setupTodos(entries: KnowledgeEntry[], query = "", selectedId: string | null = null) {
  const data: KnowledgeSnapshot = {
    revision: "initial",
    entries,
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
  };
  const section = {
    environmentId,
    projectId: ProjectId.make("todo-project"),
    threadId,
    data,
    canWrite: true,
    saving: false,
    query,
    kind: "todo",
    selectedId,
    select: vi.fn(),
    mutate: vi.fn<KnowledgeSectionProps["mutate"]>().mockResolvedValue(data),
    remove: vi.fn(),
    openEntry: vi.fn(),
    onClose: vi.fn(),
  } satisfies KnowledgeSectionProps;
  const actions = {
    launch: vi.fn<KnowledgeActions["launch"]>().mockResolvedValue(undefined),
    openThread: vi.fn<KnowledgeActions["openThread"]>(),
    canWorktree: false,
  } satisfies KnowledgeActions;
  const language = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  setLanguagePreference("en");
  return {
    section,
    actions,
    [Symbol.dispose]() {
      for (const key of Object.keys(localStorage)) {
        if (key.includes(environmentId)) localStorage.removeItem(key);
      }
      if (language === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      else localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
      initializeI18n();
    },
  };
}

it("archives from board details and exposes restore and delete on a phone", async () => {
  const { innerWidth, innerHeight } = window;
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  await page.viewport(390, 844);
  const todo = entry("Release");
  using fixture = setupTodos([todo]);
  const { section } = fixture;
  await using screen = await render(<KnowledgeTodosView {...fixture} />);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Board").click();
  await button("Release").click();
  await button("Task actions: Release").click();
  await expect.element(page.getByRole("menuitem", { name: "Archive", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
  expect(section.mutate).toHaveBeenCalledWith(
    { type: "task", id: todo.id, action: "archive", archived: true },
    "initial",
  );
  const archived = { ...todo, task: { archivedAt: timestamp } };
  const data = { ...section.data, revision: "next", entries: [archived] };
  await screen.rerender(<KnowledgeTodosView {...fixture} section={{ ...section, data }} />);
  await expect.element(button("Release")).not.toBeInTheDocument();
  await button("List").click();
  await expect.element(button("Release")).not.toBeInTheDocument();
  await page.getByRole("combobox", { name: "Filter tasks" }).click();
  await page.getByRole("option", { name: "Archived" }).click();
  const row = screen.getByRole("listitem");
  await expect.element(row.getByText("Archived", { exact: true })).toBeVisible();
  await button("Task actions: Release").click();
  await page.getByRole("menuitem", { name: "Unarchive" }).click();
  expect(section.mutate).toHaveBeenLastCalledWith(
    { type: "task", id: todo.id, action: "archive", archived: false },
    "next",
  );
  await button("Release").click();
  await page.getByRole("dialog").getByRole("button", { name: "Task actions: Release" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  expect(section.remove).toHaveBeenCalledWith(archived);
});

it("counts a new submission once on return even if the original task text did not change", async () => {
  const todo = entry("Release", { task: { acceptance: "user" } });
  using fixture = setupTodos([todo]);
  const section = { ...fixture.section, taskTools: <span>Workspace</span> };
  {
    await using screen = await render(<KnowledgeTodosView {...fixture} section={section} />);
    await expect.element(screen.getByRole("button", { name: "Release" })).toBeVisible();
    expect(screen.getByText(/Since your last visit/).query()).toBeNull();
  }
  const submittedAt = "2026-01-02T00:00:00.000Z";
  const data = {
    ...section.data,
    revision: "new",
    entries: [{ ...todo, task: { ...todo.task, submittedAt } }],
  };
  {
    await using screen = await render(
      <KnowledgeTodosView {...fixture} section={{ ...section, data }} />,
    );
    await expect.element(screen.getByText("Since your last visit: 1 to review")).toBeVisible();
  }
  await using again = await render(
    <KnowledgeTodosView {...fixture} section={{ ...section, data }} />,
  );
  await expect.element(again.getByRole("button", { name: "Release" })).toBeVisible();
  expect(again.getByText(/Since your last visit/).query()).toBeNull();
});

it("requires another review when a second submission replaces an open one", async () => {
  const submission = (at: string, text: string) =>
    entry("Release", { task: { acceptance: "user", submittedAt: at, notes: [{ at, text }] } });
  using fixture = setupTodos([submission(timestamp, "Initial proof")]);
  const { section } = fixture;
  await using screen = await render(<KnowledgeTodosView {...fixture} />);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Board").click();
  await button("Release").click();
  const dialog = page.getByRole("dialog").getByRole("region", { name: "Delivery evidence" });
  await expect.element(dialog.getByText("Initial proof", { exact: true })).toBeVisible();
  await button("Return for changes").click();
  await screen.getByLabelText("Reason for returning").fill("Old feedback");
  const data = {
    ...section.data,
    revision: "replacement",
    entries: [submission("2026-01-02T00:00:00.000Z", "New proof")],
  };
  await screen.rerender(<KnowledgeTodosView {...fixture} section={{ ...section, data }} />);
  await expect.element(button("Return without sending")).not.toBeInTheDocument();
  await expect.element(button("Accept result")).not.toBeInTheDocument();
  expect(section.mutate).not.toHaveBeenCalled();
  await button("Review new submission").click();
  await expect.element(dialog.getByText("New proof", { exact: true })).toBeVisible();
  const approve = button("Accept result").element();
  if (!(approve instanceof HTMLButtonElement)) throw new Error("Missing acceptance button");
  approve.click();
  approve.click();
  await expect
    .poll(() => section.mutate.mock.calls)
    .toEqual([[{ type: "task", id: "Release", action: "approve" }, "replacement"]]);
});

it("follows the live todo revision from the board into review and budget settings", async () => {
  const todo = entry("evaluate", { task: { acceptance: "user" } });
  using fixture = setupTodos([todo]);
  const { section } = fixture;
  await using screen = await render(<KnowledgeTodosView {...fixture} />);
  await screen.getByRole("button", { name: "Board" }).click();
  await screen.getByRole("button", { name: "evaluate", exact: true }).click();
  await screen.getByRole("button", { name: "Submit for acceptance" }).click();
  expect(section.mutate).toHaveBeenCalledWith(
    { type: "task", id: todo.id, action: "submit" },
    "initial",
  );
  const data = {
    ...section.data,
    revision: "updated",
    entries: [{ ...todo, task: { ...todo.task, submittedAt: timestamp } }],
  };
  await screen.rerender(<KnowledgeTodosView {...fixture} section={{ ...section, data }} />);
  await screen.getByRole("button", { name: "Return for changes" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Return without sending" }))
    .toBeDisabled();
  await screen.getByLabelText("Reason for returning").fill("Check small screens");
  await screen.getByRole("button", { name: "Return without sending" }).click();
  expect(section.mutate).toHaveBeenLastCalledWith(
    { type: "task", id: todo.id, action: "reject", reason: "Check small screens" },
    "updated",
  );
  await screen.getByRole("button", { name: "Usage", exact: true }).click();
  await screen.getByLabelText("Token reminder").fill("150000");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(section.mutate).toHaveBeenLastCalledWith(
    { type: "task", id: todo.id, action: "budget", limit: 150000 },
    "updated",
  );
});

it("preserves a rejected draft across project switches and skips IME confirmation", async () => {
  using todos = setupTodos([]);
  const { section } = todos;
  section.mutate.mockRejectedValueOnce(new Error("Project changed"));
  await using screen = await render(<KnowledgeTodosView {...todos} />);
  const input = screen.getByRole("textbox", { name: "Add task" });
  await input.fill("Ship fixes");
  await act(() => {
    input
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      );
  });
  expect(section.mutate).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Project changed");
  await screen.rerender(
    <KnowledgeTodosView
      {...todos}
      key="other"
      section={{ ...section, projectId: ProjectId.make("other") }}
    />,
  );
  await expect.element(input).toHaveValue("");
  await screen.rerender(<KnowledgeTodosView {...todos} key="original" />);
  await expect.element(input).toHaveValue("Ship fixes");
  await screen.getByRole("button", { name: "Add", exact: true }).click();
  await expect.element(input).toHaveValue("");
  expect(section.mutate).toHaveBeenLastCalledWith(
    { type: "create", fields: expect.objectContaining({ title: "Ship fixes" }) },
    "initial",
  );
});

it("keeps an edit on remount and prevents Enter from overwriting a newer external version", async () => {
  const original = entry("item", { title: "Old name" });
  using todos = setupTodos([original], "", original.id);
  const { section } = todos;
  await using screen = await render(<KnowledgeTodosView {...todos} />);
  const input = screen.getByRole("textbox", { name: "Edit task" });
  await input.fill("Draft name");
  const latest = {
    ...section.data,
    entries: [{ ...original, title: "Agent name", updatedAt: "2026-01-02T00:00:00.000Z" }],
    revision: "changed",
  };
  await screen.rerender(
    <KnowledgeTodosView {...todos} key="reopen" section={{ ...section, data: latest }} />,
  );
  await expect.element(input).toHaveValue("Draft name");
  await userEvent.keyboard("{Enter}");
  expect(section.mutate).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(input).toHaveValue("Agent name");
  expect(section.select).toHaveBeenCalledWith(null);
});

it("excludes transitive dependents and resets dependencies when moving to another plan", async () => {
  const item = entry("write", { planId: "alpha", dependsOn: ["design"] });
  using todos = setupTodos(
    [
      entry("alpha", { kind: "plan" }),
      entry("beta", { kind: "plan" }),
      entry("design", { planId: "alpha" }),
      item,
      entry("review", { planId: "alpha", dependsOn: ["write"] }),
      entry("deploy", { planId: "alpha", dependsOn: ["review"] }),
      entry("specify", { planId: "beta" }),
    ],
    "",
    item.id,
  );
  await using screen = await render(<KnowledgeTodosView {...todos} />);
  const group = screen.getByRole("group", { name: "Depends on" });
  await expect.element(group.getByRole("checkbox", { name: "design" })).toBeChecked();
  expect(group.getByRole("checkbox").elements()).toHaveLength(1);
  await screen.getByRole("combobox", { name: "Plan" }).click();
  await page.getByRole("option", { name: "beta" }).click();
  await group.getByRole("checkbox", { name: "specify" }).click();
  await screen.getByRole("combobox", { name: "Priority" }).click();
  await page.getByRole("option", { name: "High" }).click();
  await screen.getByRole("textbox", { name: "Edit task" }).fill("Implement");
  await userEvent.keyboard("{Enter}");
  expect(todos.section.mutate).toHaveBeenCalledWith(
    {
      type: "update",
      id: "write",
      fields: expect.objectContaining({
        title: "Implement",
        planId: "beta",
        dependsOn: ["specify"],
        priority: "high",
      }),
    },
    "initial",
  );
});

it("keeps hidden rows in their slots when reordering search results by keyboard", async () => {
  using todos = setupTodos(
    [
      entry("first", { category: "Release" }),
      entry("hidden"),
      entry("plan", { kind: "plan" }),
      entry("second", { body: "release checklist" }),
    ],
    "RELEASE",
  );
  await using screen = await render(<KnowledgeTodosView {...todos} />);
  const handle = screen.getByRole("button", { name: "Reorder first" });
  await userEvent.click(handle);
  await userEvent.keyboard("[Space]");
  await expect.element(handle).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByText("Over second", { exact: true })).toBeInTheDocument();
  await userEvent.keyboard("[Space]");
  await expect
    .poll(() => todos.section.mutate.mock.calls)
    .toEqual([[{ type: "reorder", ids: ["second", "hidden", "first"] }, "initial"]]);
});

it("resolves blockers outside search results and enables handoff only after completion", async () => {
  const plan = entry("release", { kind: "plan", threadId });
  const design = entry("design", { planId: plan.id });
  const task = entry("write", { planId: plan.id, dependsOn: [design.id] });
  using todos = setupTodos([plan, design, task], "write");
  const { section, actions } = todos;
  await using screen = await render(<KnowledgeTodosView {...todos} />);
  await expect.element(screen.getByText("Blocked by design")).toBeVisible();
  const send = screen.getByRole("button", { name: "Draft from task: write" });
  await expect.element(send).toBeDisabled();
  await screen.getByRole("button", { name: "release", exact: true }).click();
  expect(section.openEntry).toHaveBeenCalledWith(plan.id);
  await screen.getByRole("button", { name: "Linked thread" }).click();
  expect(actions.openThread).toHaveBeenCalledWith(threadId);
  const data = { ...section.data, entries: [plan, { ...design, done: true }, task] };
  await screen.rerender(<KnowledgeTodosView {...todos} section={{ ...section, data }} />);
  await expect.element(screen.getByText("Ready", { exact: true })).toBeVisible();
  await send.click();
  expect(page.getByRole("menuitem", { name: "Draft in a new worktree" }).elements()).toHaveLength(
    0,
  );
  await page.getByRole("menuitem", { name: "Draft in a new thread", exact: true }).click();
  expect(actions.launch).toHaveBeenCalledWith(task, "new");
});

it("clears all completed todos, including hidden ones, without removing plans or open todos", async () => {
  const first = entry("first", { done: true });
  const hidden = entry("hidden", { done: true });
  using todos = setupTodos(
    [first, hidden, entry("open"), entry("plan", { kind: "plan" })],
    "first",
  );
  await using screen = await render(<KnowledgeTodosView {...todos} />);
  await screen.getByRole("button", { name: "Task actions: first" }).click();
  await page.getByRole("menuitem", { name: "Clear completed" }).click();
  expect(todos.section.remove.mock.calls).toEqual([[first], [hidden]]);
});
