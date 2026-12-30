import { RegistryProvider } from "@effect/atom-react";
import {
  EnvironmentId,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { connectionAtomRuntime } from "~/connection/runtime";
import "~/index.css";

import { render } from "../../../test/render";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { ToastProvider } from "../ui/toast";
import { KnowledgePanelView, type KnowledgeSectionProps } from "./KnowledgePanel";
import { ProjectTaskView } from "./ProjectTaskView";

const threadId = ThreadId.make("knowledge-thread");
const note: KnowledgeEntry = {
  id: "903204c2-a18c-4322-8232-88f9efb47701",
  kind: "note",
  title: "Release notes",
  body: "Apply the migration after the backup.",
  category: "",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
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
};
const plan: KnowledgeEntry = {
  ...note,
  id: "903204c2-a18c-4322-8232-88f9efb47702",
  kind: "plan",
  title: "Cutover plan",
  body: "## Steps\n- [ ] Switch traffic",
};
const todo: KnowledgeEntry = {
  ...note,
  id: "903204c2-a18c-4322-8232-88f9efb47703",
  kind: "todo",
  title: "Verify backups",
  body: "",
  category: "Migration",
  done: true,
};
const another: KnowledgeEntry = {
  ...todo,
  id: "903204c2-a18c-4322-8232-88f9efb47704",
  title: "Publish the schedule",
  category: "",
};
const data: KnowledgeSnapshot = {
  entries: [note, plan, todo, another],
  revision: "initial",
  pins: [
    { entryId: note.id, threadId: ThreadId.make("another-thread") },
    { entryId: plan.id, threadId },
  ],
  repositoryEnabled: false,
  toolsEnabled: true,
  memoryEnabled: false,
};

function panelProps() {
  return {
    environmentId: EnvironmentId.make("panel-environment"),
    projectId: ProjectId.make("panel-project"),
    threadId,
    data,
    error: null,
    loading: false,
    saving: false,
    canWrite: true,
    mutate: vi.fn<KnowledgeSectionProps["mutate"]>().mockResolvedValue(data),
    onClose: vi.fn(),
    refresh: vi.fn(),
  };
}

const offline = [
  Atom.initialValue(connectionAtomRuntime, AsyncResult.failure<never>(Cause.interrupt()), {
    skipInitialRun: true,
  }),
];

function surface(props: ComponentProps<typeof KnowledgePanelView> | null) {
  return (
    <ToastProvider>
      {props && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) props.onClose();
          }}
        >
          <SheetPopup
            variant="right-panel"
            width="wide"
            transitionDurationMs={0}
            showCloseButton={false}
          >
            <SheetHeader visuallyHidden>
              <SheetTitle>Project knowledge</SheetTitle>
            </SheetHeader>
            <RegistryProvider initialValues={offline}>
              <KnowledgePanelView {...props} />
            </RegistryProvider>
          </SheetPopup>
        </Sheet>
      )}
    </ToastProvider>
  );
}

const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });

function tasks(props: ReturnType<typeof panelProps> | null) {
  return (
    <ToastProvider>
      {props && (
        <RegistryProvider initialValues={offline}>
          <ProjectTaskView {...props} query="" taskId={undefined} showTask={vi.fn()} tools={null} />
        </RegistryProvider>
      )}
    </ToastProvider>
  );
}

it.each([1280, 390])(
  "keeps the close button above the floating chat toolbar at %ipx",
  async (width) => {
    const { innerWidth, innerHeight } = window;
    await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
    await page.viewport(width, 844);
    const props = panelProps();
    await using _screen = await render(
      <>
        <div
          role="toolbar"
          aria-label="Chat controls"
          className="fixed top-0 right-0 z-50 h-14 w-48"
        />
        {surface(props)}
      </>,
    );
    const close = button("Close project knowledge");
    await expect.element(close).toBeVisible();
    const target = close.element();
    const rect = target.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    expect(target.contains(hit)).toBe(true);
    await close.click();
    expect(props.onClose).toHaveBeenCalledOnce();
  },
);

it("searches across sections on a narrow phone and clears search before dismissing the sheet", async () => {
  const { innerWidth, innerHeight } = window;
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  await page.viewport(320, 640);
  const props = panelProps();
  const other = { ...note, id: "other", title: "Publish notes", body: "" };
  await using _screen = await render(
    surface({
      ...props,
      data: {
        ...data,
        entries: [...data.entries, other],
        memoryEnabled: true,
      },
    }),
  );
  await button("Search project knowledge").click();
  const search = page.getByRole("searchbox");
  await search.fill("  MiGRation  ");
  await expect.element(button(/^Notes\s*1$/)).toBeVisible();
  await expect.element(button(/^Plans\s*0$/)).toBeVisible();
  await expect.element(button(/^Memories\s*0$/)).toBeVisible();
  const sheet = page.getByRole("dialog", { name: "Project knowledge" }).element();
  expect(sheet.scrollWidth).toBeLessThanOrEqual(sheet.clientWidth);
  await expect.element(button(/^Todos|^Tasks/)).not.toBeInTheDocument();
  await expect.element(button(todo.title)).not.toBeInTheDocument();
  await expect.element(button(note.title)).toBeVisible();
  await expect.element(button(other.title)).not.toBeInTheDocument();
  await expect.element(button(another.title)).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(button(other.title)).toBeVisible();
  await expect.element(button(another.title)).not.toBeInTheDocument();
  expect(props.onClose).not.toHaveBeenCalled();
});

it("limits the pin index to this thread and drops an open plan removed by another client", async () => {
  const props = panelProps();
  await using screen = await render(surface(props));
  const pins = button("Pinned to this thread (1)");
  await pins.click();
  await expect.element(button(`Unpin ${note.title}`)).not.toBeInTheDocument();
  await button(plan.title).click();
  await expect.element(button("Implement")).toBeVisible();
  await pins.click();
  await button(`Unpin ${plan.title}`).click();
  expect(props.mutate).toHaveBeenCalledExactlyOnceWith(
    { type: "pin", threadId, id: plan.id, pinned: false },
    data.revision,
  );
  await screen.rerender(
    surface({ ...props, data: { ...data, entries: [note], revision: "removed", pins: [] } }),
  );
  await expect.element(button("Implement")).not.toBeInTheDocument();
  await expect.element(page.getByText("This entry is no longer available.")).toBeVisible();
  await expect.element(pins).not.toBeInTheDocument();
});

it("requires fresh consent to share notes and tasks when the snapshot changes mid-confirmation", async () => {
  const props = panelProps();
  await using screen = await render(surface(props));
  await expect.element(button(/^Memories/)).not.toBeInTheDocument();
  await button("Knowledge settings").click();
  await expect
    .element(page.getByRole("switch", { name: "Agent memory" }))
    .toHaveAttribute("aria-checked", "false");
  const sync = page.getByRole("switch", { name: "Keep notes and tasks in the repository" });
  await sync.click();
  const confirm = button("Trust and enable");
  await expect.element(confirm).toBeVisible();
  await screen.rerender(surface({ ...props, data: { ...data, revision: "edited" } }));
  await expect.element(confirm).toBeDisabled();
  await button("Cancel").click();
  expect(props.mutate).not.toHaveBeenCalled();
  await sync.click();
  await confirm.click();
  expect(props.mutate).toHaveBeenCalledExactlyOnceWith(
    { type: "settings", repositoryEnabled: true },
    "edited",
  );
});

it("hides memory content when access changes and keeps the tools switch independent", async () => {
  const props = panelProps();
  const memory: KnowledgeEntry = { ...note, kind: "memory", title: "Personal style" };
  const enabled = { ...data, entries: [memory], memoryEnabled: true, pins: [] };
  await using screen = await render(surface({ ...props, data: enabled }));
  await button(/^Memories/).click();
  await expect.element(button(memory.title)).toBeVisible();
  await screen.rerender(
    surface({ ...props, data: { ...enabled, memoryEnabled: false, revision: "off" } }),
  );
  await expect.element(button(memory.title)).not.toBeInTheDocument();
  await expect.element(button(/^Memories/)).not.toBeInTheDocument();
  await expect.element(page.getByText("No notes yet")).toBeVisible();
  await button("Knowledge settings").click();
  await page.getByRole("switch", { name: "Project knowledge tools" }).click();
  expect(props.mutate).toHaveBeenCalledExactlyOnceWith(
    { type: "settings", toolsEnabled: false },
    "off",
  );
});

it("keeps an undo action after the panel unmounts without deleting and recreating the entry", async () => {
  const props = panelProps();
  await using screen = await render(tasks(props));
  await button(`Task actions: ${todo.title}`).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect.element(button("Undo")).toBeVisible();
  await expect.element(button(todo.title)).not.toBeInTheDocument();
  await screen.rerender(tasks(null));
  await button("Undo").click();
  await screen.rerender(tasks(props));
  await expect.element(button(todo.title)).toBeVisible();
  expect(props.mutate).not.toHaveBeenCalled();
});

it("commits a cleared batch in sequence using each deletion's resulting revision", async () => {
  const props = panelProps();
  props.mutate.mockResolvedValueOnce({ ...data, revision: "after-first" });
  await using _screen = await render(tasks(props));
  await button(`Task actions: ${todo.title}`).click();
  await page.getByRole("menuitem", { name: "Clear completed" }).click();
  await expect.element(button(another.title)).not.toBeInTheDocument();
  await button("Delete now").click();
  await vi.waitFor(() =>
    expect(props.mutate.mock.calls).toEqual([
      [{ type: "delete", id: todo.id }, data.revision],
      [{ type: "delete", id: another.id }, "after-first"],
    ]),
  );
});
