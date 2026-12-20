import { EnvironmentId, type WorkflowDefinitionFiles } from "@t3tools/contracts";
import { useState, useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import WorkflowDefinitionEditor from "./WorkflowDefinitionEditor";

const harness = vi.hoisted(() => ({
  data: undefined as WorkflowDefinitionFiles | undefined,
  remove: vi.fn(),
  listeners: new Set<() => void>(),
}));

const subscribe = (listener: () => void) => {
  harness.listeners.add(listener);
  return () => harness.listeners.delete(listener);
};
const snapshot = () => harness.data;

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: () => true,
}));
vi.mock("../../state/query", async (original) => ({
  ...(await original<typeof import("../../state/query")>()),
  useEnvironmentQuery: () => ({ data: useSyncExternalStore(subscribe, snapshot), error: null }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => harness.remove }));
vi.mock("../../confirmDialog", () => ({ requestConfirmDialog: async () => true }));

const environmentId = EnvironmentId.make("local");

function setFiles(files: Record<string, string>, revision: number) {
  harness.data = {
    revision,
    directory: "/workflows",
    single: false,
    problem: null,
    problems: [],
    files: Object.entries(files).map(([name, source]) => ({
      name,
      source,
      workflows: [],
      problems: [],
    })),
  };
  for (const listener of harness.listeners) listener();
}

function Screen({ initialFile }: { initialFile: string }) {
  const [file, setFile] = useState<string | null>(initialFile);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  return (
    <div className="flex h-[480px] flex-col">
      <h1>{file ?? "Definition files"}</h1>
      <button type="button" onClick={() => setFile(null)}>
        Definitions
      </button>
      <div ref={setActions} />
      <WorkflowDefinitionEditor
        environmentId={environmentId}
        grouped={false}
        file={file}
        away={null}
        onOpen={setFile}
        actions={actions}
      />
    </div>
  );
}

it("keeps the newly opened definition on screen when a previous deletion finishes", async () => {
  setFiles({ "archive.ts": "// archive\n", "release.ts": "// release\n" }, 1);
  let resolveDelete: (result: {
    _tag: "Success";
    value: { changed: boolean; problems: [] };
  }) => void = () => {
    throw new Error("Delete reply is not pending");
  };
  harness.remove.mockReset().mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveDelete = resolve;
      }),
  );
  await using screen = await render(<Screen initialFile="archive.ts" />);
  await screen.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(() => harness.remove.mock.calls.length).toBe(1);
  await screen.getByRole("button", { name: "Definitions", exact: true }).click();
  await screen.getByRole("button", { name: /^release\.ts/ }).click();
  await expect.element(screen.getByRole("heading", { name: "release.ts" })).toBeVisible();

  await act(async () => resolveDelete({ _tag: "Success", value: { changed: true, problems: [] } }));
  await expect.element(screen.getByRole("heading", { name: "release.ts" })).toBeVisible();
});

it("clears unsaved changes after undoing the only edit in a mixed-ending file", async () => {
  setFiles({ "notes.ts": "// original notes\r\n// another line\n// final line\r\n" }, 1);
  await using screen = await render(<Screen initialFile="notes.ts" />);
  const findEditor = () => {
    for (const host of screen.container.querySelectorAll("*")) {
      const editor = host.shadowRoot?.querySelector<HTMLElement>('[contenteditable="true"]');
      if (editor) return editor;
    }
    return undefined;
  };
  await expect.poll(() => findEditor()?.innerText).toContain("original notes");
  const editor = findEditor()!;
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor.querySelector("[data-line]") ?? editor);
  range.collapse(true);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  await userEvent.keyboard(" ");
  await expect.element(screen.getByText("Unsaved changes", { exact: true })).toBeVisible();

  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.poll(() => findEditor()?.innerText.startsWith("// original notes")).toBe(true);
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
});

it("loads the current disk contents after undoing the last local edit", async () => {
  setFiles({ "notes.ts": "// original notes\r\n" }, 1);
  await using screen = await render(<Screen initialFile="notes.ts" />);
  const findEditor = () => {
    for (const host of screen.container.querySelectorAll("*")) {
      const editor = host.shadowRoot?.querySelector<HTMLElement>('[contenteditable="true"]');
      if (editor) return editor;
    }
    return undefined;
  };
  await expect.poll(() => findEditor()?.innerText).toContain("original notes");
  const editor = findEditor()!;
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor.querySelector("[data-line]") ?? editor);
  range.collapse(true);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  await userEvent.keyboard(" ");
  await expect.element(screen.getByText("Unsaved changes", { exact: true })).toBeVisible();

  await act(() => setFiles({ "notes.ts": "// notes updated on disk\r\n" }, 2));
  await expect.element(screen.getByText(/The file changed on disk/)).toBeVisible();
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.poll(() => findEditor()?.innerText).toContain("notes updated on disk");
  await expect
    .element(screen.getByText("Unsaved changes", { exact: true }))
    .not.toBeInTheDocument();
});
