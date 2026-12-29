import { DEFAULT_THEMES, preloadHighlighter } from "@pierre/diffs";
import {
  AuthFilesystemWriteScope,
  EnvironmentId,
  ThreadId,
  ProjectReadFileError,
  type ProjectReadFileResult,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import JSZip from "jszip";
import BinaryViewer from "./BinaryViewer";
import Presentation from "./office/Presentation";
import OpenXmlOfficeViewer from "./OpenXmlOfficeViewer";
import type { WordPageSize, WordSpan } from "./office/word-protocol";
import { StrictMode, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render, stubGlobal, type Screen } from "../../../test/render";
import appCss from "~/index.css?inline";
import { OwnerWindowContext } from "~/lib/ownerWindow";
import { setLanguagePreference } from "~/i18n";
import { isMacPlatform } from "~/lib/utils";
import { ToastProvider } from "~/components/ui/toast";
import {
  createWorkspaceFocusController,
  startWorkspaceFocus,
  workspaceAreaProps,
} from "~/lib/workspaceFocus";

const state = vi.hoisted(() => ({
  file: null as ProjectReadFileResult | null,
  readError: null as ProjectReadFileError | null,
  fileRefresh: vi.fn(),
  optimistic: null as ProjectReadFileResult | null,
  optimisticListeners: new Set<() => void>(),
  writeFile: vi.fn(),
  assetUrl: { _tag: "Loading" } as import("~/assets/assetUrls").AssetUrlState,
  assetUrlForRevision: null as
    | ((revision: string | null | undefined) => import("~/assets/assetUrls").AssetUrlState)
    | null,
  diffWorkersReady: true,
  canWriteFiles: true,
  assetResources: [] as Array<import("@t3tools/contracts").AssetResource>,
  assetVersion: 0,
  assetListeners: new Set<() => void>(),
  browserAssetMints: 0,
  notifyAssetUrl() {
    state.assetVersion += 1;
    for (const listener of state.assetListeners) listener();
  },
}));

vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => refreshAssetUrl,
  useAssetUrlState: (_environmentId, resource, revision) => {
    useSyncExternalStore(
      (listener) => {
        state.assetListeners.add(listener);
        return () => state.assetListeners.delete(listener);
      },
      () => state.assetVersion,
    );
    if (resource) state.assetResources.push(resource);
    return state.assetUrlForRevision ? state.assetUrlForRevision(revision) : state.assetUrl;
  },
}));

const refreshAssetUrl = async () => (state.assetUrl._tag === "Success" ? state.assetUrl.url : null);

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, _command: unknown, request: unknown) =>
    state.writeFile(request)) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  readPreparedConnection: () => ({ httpBaseUrl: "http://environment.test" }) as never,
  useEnvironmentScope: (_environmentId, scope) =>
    scope !== AuthFilesystemWriteScope || state.canWriteFiles,
}));
vi.mock(import("~/state/assets"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  // Like the real query family, a minted URL stays cached until the atom is refreshed.
  const createUrl = Atom.family((path: string) =>
    Atom.make(
      Effect.sync(() => ({
        relativeUrl: `/api/assets/mint-${++state.browserAssetMints}/${path}`,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })),
    ).pipe(Atom.keepAlive),
  );
  return {
    ...actual,
    assetEnvironment: {
      ...actual.assetEnvironment,
      createUrl: ((target: { input: { resource: { path: string } } }) =>
        createUrl(target.input.resource.path)) as never,
    },
  };
});
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.writeFile) as never,
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "dark" }) as never,
  useRenderedAppearance: () => "dark",
}));
vi.mock(import("~/hooks/useWorkspaceMutationRefresh"), () => ({
  useWorkspaceMutationRefresh: vi.fn(),
}));
vi.mock(import("./FileBreadcrumbs"), () => ({ FileBreadcrumbs: () => <></> }));
vi.mock(import("./FileBrowserPanel"), () => ({
  default: ({
    onRefreshSelectedFile,
    onSelectedFilesChange,
  }: {
    onRefreshSelectedFile?: () => void;
    onSelectedFilesChange?: (paths: readonly string[]) => void;
  }) => (
    <div role="tree">
      <button
        type="button"
        onClick={() => onSelectedFilesChange?.(["a.txt", "docs/b.txt", "c.txt"])}
      >
        Select three files
      </button>
      {onRefreshSelectedFile ? (
        <button type="button" onClick={onRefreshSelectedFile}>
          Refresh workspace files
        </button>
      ) : null}
      <button type="button" role="treeitem" data-item-path="src/">
        src
      </button>
      <button type="button" role="treeitem" data-item-path="server.ts">
        server.ts
      </button>
    </div>
  ),
}));
vi.mock(import("../DiffWorkerPoolProvider"), () => ({
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => (
    <>{state.diffWorkersReady ? children : null}</>
  ),
}));
vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectFileQuery: () => {
    // Like the real query, an unsaved edit re-renders the panel and wins over the read.
    const optimistic = useSyncExternalStore(
      (listener) => {
        state.optimisticListeners.add(listener);
        return () => state.optimisticListeners.delete(listener);
      },
      () => state.optimistic,
    );
    return {
      data: optimistic ?? state.file,
      error: null,
      isPending: false,
      readError: state.readError,
      isNotFile: false,
      isFile: true,
      changedOnDisk: false,
      isOverwriting: false,
      refresh: state.fileRefresh,
    };
  },
  getOptimisticProjectFileQueryData: () => state.optimistic,
  getUnsavedProjectFile: () =>
    state.optimistic && {
      saved: false,
      data: state.optimistic,
      replaces: [],
      changedOnDisk: false,
    },
  setProjectFileQueryData: (
    _environmentId: EnvironmentId,
    _cwd: string,
    relativePath: string,
    contents: string,
    _shown: string,
  ) => {
    state.optimistic = { relativePath, contents, truncated: false, byteLength: contents.length };
    for (const listener of state.optimisticListeners) listener();
  },
  confirmProjectFileQueryData: () => true,
}));

import { useComposerDraftStore } from "~/composerDraftStore";
import { shouldTypeToFocusComposer } from "~/components/chat/composerFocusRedirect";
import FilePreviewPanel from "./FilePreviewPanel";
import NotebookPreview from "./NotebookPreview";
import { PREVIEW_PAGE_ROWS } from "./largeTextProtocol";
import { PreviewPositionKey } from "./previewPosition";
import VirtualTablePreview from "./VirtualTablePreview";
import { ChunkedMarkdown } from "./ChunkedMarkdown";
import { markdownPieces } from "./markdownPieces";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { useRightPanelStore } from "~/rightPanelStore";
import { FilePreviewDialogHost, openFileLinkFromChat } from "./FilePreviewDialog";

const environmentId = EnvironmentId.make("markdown-preview-test");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
function setup() {
  const keys = [
    "t3code.fileExplorerOpen",
    "t3code.renderMarkdown",
    "t3code.renderMarkdownInDialog",
  ];
  const previous = keys.map((key) => localStorage.getItem(key));
  localStorage.setItem(keys[0]!, "false");
  localStorage.setItem(keys[1]!, "true");
  state.file = null;
  state.readError = null;
  state.fileRefresh.mockReset();
  state.optimistic = null;
  state.diffWorkersReady = true;
  state.canWriteFiles = true;
  state.assetUrl = { _tag: "Loading" };
  state.assetUrlForRevision = null;
  state.assetResources = [];
  state.browserAssetMints = 0;
  state.writeFile.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  return {
    [Symbol.dispose]() {
      for (const [index, key] of keys.entries()) {
        const value = previous[index];
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    },
  };
}

function markdownPreview(
  truncated: boolean,
  contents = "- [ ] Keep the rest of this file\n",
  relativePath = "tasks.md",
) {
  state.file = {
    relativePath,
    contents,
    byteLength: truncated ? 1_200_000 : contents.length,
    truncated,
  };
  return filePreview(relativePath);
}

function filePreview(
  relativePath: string,
  reveal: { line: number; requestId: number } | null = null,
  thread = threadRef,
  workspaceMutationId: string | null = null,
) {
  return (
    <FilePreviewPanel
      environmentId={environmentId}
      cwd="/workspace"
      projectName="Project"
      relativePath={relativePath}
      threadRef={thread}
      composerDraftTarget={thread}
      keybindings={[]}
      availableEditors={[]}
      openInShortcutEnabled={false}
      revealLine={reveal?.line ?? null}
      revealRequestId={reveal?.requestId ?? 0}
      onOpenFile={vi.fn()}
      onNavigateFolder={vi.fn()}
      folderTrail={undefined}
      onPendingChange={vi.fn()}
      selectedFilePending={false}
      workspaceMutationId={workspaceMutationId}
    />
  );
}

function deepActiveElement() {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

it("opens chat files in a dialog and carries the line into the panel", async () => {
  using _settings = setup();
  const previous = getClientSettings();
  using _restore = { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
  __setClientSettingsForTests({ ...previous, fileLinkOpenTarget: "dialog" });
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile").mockImplementation(() => {});
  state.file = {
    relativePath: "tasks.md",
    contents: "# Task\nDetails",
    byteLength: 14,
    truncated: false,
  };
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <FilePreviewDialogHost
        threadRef={threadRef}
        cwd="/workspace"
        projectName="Project"
        composerDraftTarget={threadRef}
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        availableEditors={[]}
        pendingSurfaceIds={new Set()}
        onPendingChange={vi.fn()}
        workspaceMutationId={null}
      />
    </AppAtomRegistryProvider>,
  );
  await act(() => openFileLinkFromChat(threadRef, "tasks.md", 2));
  const dialog = page.getByRole("dialog", { name: "tasks.md" });
  await expect.element(dialog).toBeVisible();
  expect(openFile).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(
      dialog
        .element()
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector("[data-content]"),
    ).toBeTruthy(),
  );
  await act(() =>
    (dialog.getByRole("button", { name: "Open in panel" }).element() as HTMLElement).focus(),
  );
  await userEvent.keyboard(
    isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
  );
  await vi.waitFor(() => expect(deepActiveElement()).toBeInstanceOf(HTMLInputElement));
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Open in panel" }).click();
  expect(openFile).toHaveBeenCalledExactlyOnceWith(threadRef, "tasks.md", 2);
  await expect.element(dialog).not.toBeInTheDocument();
  await act(() => openFileLinkFromChat(threadRef, "tasks.md", 2));
  await dialog.getByRole("button", { name: "Show rendered markdown" }).click();
  await dialog.getByRole("button", { name: "Open in panel" }).click();
  expect(openFile).toHaveBeenLastCalledWith(threadRef, "tasks.md", undefined);
  await act(() => openFileLinkFromChat(threadRef, "docs/"));
  expect(openFile).toHaveBeenLastCalledWith(threadRef, "docs/", undefined);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

describe("source file focus", () => {
  it("hands panel focus to the file's editor, which owns mod+f", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const panel = () => (
      <div {...workspaceAreaProps("panel", 1, "Workspace panel")}>
        <div data-right-panel-surface-content>{filePreview("server.ts")}</div>
      </div>
    );
    const editorHasFocus = () => expect(deepActiveElement()?.matches("[data-content]")).toBe(true);

    await using screen = await render(panel());
    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    expect(focus.focus("panel")).toBe(true);
    state.file = {
      relativePath: "server.ts",
      contents: "const server = 1;\n",
      byteLength: 18,
      truncated: false,
    };
    await screen.rerender(panel());
    await vi.waitFor(editorHasFocus);
    await userEvent.keyboard("x");
    await vi.waitFor(() => expect(deepActiveElement()?.textContent).toContain("xconst server"));

    (deepActiveElement() as HTMLElement).blur();
    expect(focus.focus("panel", false)).toBe(true);
    await vi.waitFor(editorHasFocus);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
    );
    await vi.waitFor(() => expect(deepActiveElement()).toBeInstanceOf(HTMLInputElement));
  });

  it("types into the selected line in a file shown in another window", async () => {
    using _settings = setup();
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const frame = document.createElement("iframe");
    frame.style.cssText = "width: 700px; height: 400px";
    document.body.append(frame);
    using _frame = { [Symbol.dispose]: () => frame.remove() };
    const popoutWin = frame.contentWindow!;
    const popoutDoc = frame.contentDocument!;
    // As a pop-out does, so nodes keep this page's prototypes.
    popoutDoc.createElement = document.createElement.bind(document);
    const style = document.createElement("style");
    style.textContent = appCss;
    popoutDoc.head.append(style);
    const contents = "const alpha = 1;\nconst bravo = 2;\n";
    state.file = {
      relativePath: "server.ts",
      contents,
      byteLength: contents.length,
      truncated: false,
    };

    await using _screen = await render(
      createPortal(
        <OwnerWindowContext value={popoutWin}>
          <div style={{ display: "flex", flexDirection: "column", height: "400px" }}>
            {filePreview("server.ts")}
          </div>
        </OwnerWindowContext>,
        popoutDoc.body,
      ),
    );
    const shadow = () => popoutDoc.querySelector("diffs-container")?.shadowRoot;
    const content = () =>
      shadow()?.querySelector<HTMLElement>('[data-content][contenteditable="true"]') ?? null;
    const line = (number: number) =>
      content()?.querySelector<HTMLElement>(`[data-line="${number}"]`) ?? null;
    await popoutDoc.fonts.ready;
    const frames = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    await vi.waitFor(async () => {
      const editable = content();
      const element = line(2);
      expect(editable).toBeTruthy();
      expect(element).toBeTruthy();
      await frames();
      expect(content()).toBe(editable);
      expect(line(2)).toBe(element);
    });
    popoutWin.focus();
    content()!.focus();
    await vi.waitFor(() => expect(content()?.matches(":focus")).toBe(true));
    await vi.waitFor(async () => {
      const editable = content();
      const element = line(2);
      await frames();
      expect(content()).toBe(editable);
      expect(line(2)).toBe(element);
    });
    const secondLine = line(2)!;
    const range = secondLine.ownerDocument.createRange();
    range.setStart(secondLine, secondLine.childNodes.length);
    range.collapse(true);
    const selection = popoutDoc.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    await vi.waitFor(() => expect(shadow()?.querySelector("[data-caret]")).toBeTruthy());
    await cdp().send("Input.insertText", { text: "xy" });
    await vi.waitFor(() => {
      expect(line(1)?.textContent).toBe("const alpha = 1;");
      expect(line(2)?.textContent).toBe("const bravo = 2;xy");
    });
  });

  it("does not undo a reload from disk back over the reloaded file", async () => {
    using _settings = setup();
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const file = (contents: string) => {
      state.file = {
        relativePath: "server.ts",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return filePreview("server.ts");
    };
    const editor = () =>
      [...document.querySelectorAll("*")]
        .map((element) => element.shadowRoot?.querySelector<HTMLElement>("[data-content]"))
        .find((content) => content != null);

    await using screen = await render(file("const server = 1;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 1"));
    await screen.rerender(file("const server = 2;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 2"));

    editor()!.focus();
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
    );
    expect(state.optimistic?.contents ?? "const server = 2;\n").toBe("const server = 2;\n");
    expect(editor()?.textContent).toContain("server = 2");
  });

  it("does not rewrite a file with mixed line endings reloaded from disk", async () => {
    using _settings = setup();
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const file = (contents: string) => {
      state.file = {
        relativePath: "server.ts",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return filePreview("server.ts");
    };
    const editor = () =>
      [...document.querySelectorAll("*")]
        .map((element) => element.shadowRoot?.querySelector<HTMLElement>("[data-content]"))
        .find((content) => content != null);

    await using screen = await render(file("const server = 1;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 1"));
    // The editor reports one line ending for the whole file.
    await screen.rerender(file("const server = 2;\r\nconst port = 3;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("port = 3"));
    expect(state.optimistic).toBeNull();

    await vi.waitFor(() => expect(editor()?.getAttribute("contenteditable")).toBe("true"));
    await userEvent.click(editor()!);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform)
        ? "{Meta>}{ArrowUp}{/Meta}x"
        : "{Control>}{Home}{/Control}x",
    );
    await vi.waitFor(() => expect(editor()?.textContent).toContain("xconst server"));
    expect(state.optimistic?.contents).toContain("xconst server");
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
    );
    await vi.waitFor(() =>
      expect(state.optimistic?.contents).toBe("const server = 2;\r\nconst port = 3;\n"),
    );
  });

  it("focuses the editor when a file row is clicked or activated with Enter", async () => {
    using _settings = setup();
    localStorage.setItem("t3code.fileExplorerOpen", "true");
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    state.file = {
      relativePath: "server.ts",
      contents: "const server = 1;\n",
      byteLength: 18,
      truncated: false,
    };
    await using screen = await render(
      <div {...workspaceAreaProps("panel", 1, "Workspace panel")} style={{ width: 900 }}>
        <div data-right-panel-surface-content>{filePreview("server.ts")}</div>
      </div>,
    );
    using _focus = {
      [Symbol.dispose]: startWorkspaceFocus({ subscribe: () => () => {} } as never),
    };
    const editorHasFocus = () => expect(deepActiveElement()?.matches("[data-content]")).toBe(true);
    // The explorer measures its parent row; a wrapper without a box would cap it at the minimum.
    await expect
      .element(screen.getByRole("separator", { name: "Resize file explorer" }))
      .toHaveAttribute("aria-valuemax", "560");
    const folderRow = screen.getByRole("treeitem", { name: "src" });
    const fileRow = screen.getByRole("treeitem", { name: "server.ts" });

    (folderRow.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(document.activeElement).toBe(folderRow.element());

    await userEvent.click(fileRow);
    await vi.waitFor(editorHasFocus);

    (fileRow.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(editorHasFocus);
  });

  it("does not trap panel focus on the hidden proxy for a read-only workspace file", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const panel = () => (
      <div {...workspaceAreaProps("panel", 1, "Workspace panel")}>
        <div data-right-panel-surface-content>{filePreview("server.ts")}</div>
      </div>
    );
    const expectVisiblePanelControl = () => {
      const active = document.activeElement;
      expect(active).toBeInstanceOf(HTMLElement);
      expect(active?.matches(".sr-only, [data-file-content-focus]")).toBe(false);
      expect(active?.closest("[data-right-panel-surface-content]")).not.toBeNull();
    };

    await using screen = await render(panel());
    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    expect(focus.focus("panel")).toBe(true);
    expect(document.activeElement?.matches("[data-file-content-focus]")).toBe(true);

    state.file = {
      relativePath: "server.ts",
      contents: "const server = 1;\n",
      byteLength: 18,
      truncated: false,
    };
    state.canWriteFiles = false;
    await screen.rerender(panel());
    await vi.waitFor(() => {
      expect(document.querySelector("[data-file-content-focus]")).toBeNull();
      expectVisiblePanelControl();
    });

    (document.activeElement as HTMLElement).blur();
    expect(focus.focus("panel", false)).toBe(true);
    expectVisiblePanelControl();
  });
});

describe("source file line selection", () => {
  it("selects the dragged line numbers in another window", async () => {
    using _settings = setup();
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const frame = document.createElement("iframe");
    frame.style.cssText = "width: 800px; height: 600px";
    document.body.append(frame);
    using _frame = { [Symbol.dispose]: () => frame.remove() };
    const popout = frame.contentDocument!;
    const { PointerEvent: PopoutPointerEvent } = frame.contentWindow as Window & typeof globalThis;
    // A thread pop-out makes its nodes with the main window's document.
    popout.createElement = document.createElement.bind(document);
    const container = document.createElement("div");
    container.style.cssText = "display: flex; height: 600px";
    popout.body.append(container);

    state.file = {
      relativePath: "server.ts",
      contents: "const a = 1;\nconst b = 2;\nconst c = 3;\n",
      byteLength: 39,
      truncated: false,
    };
    await using screen = await render(filePreview("server.ts"), { container });
    const lineNumber = (line: number) =>
      container
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector<HTMLElement>(`[data-column-number="${line}"]`);
    await vi.waitFor(() => expect(lineNumber(3)).toBeTruthy());
    const point = (type: string, line: number) => {
      const cell = lineNumber(line)!;
      const box = cell.getBoundingClientRect();
      return act(() => {
        cell.dispatchEvent(
          new PopoutPointerEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            pointerId: 1,
            pointerType: "mouse",
            clientX: box.x + box.width / 2,
            clientY: box.y + box.height / 2,
          }),
        );
      });
    };
    await point("pointerdown", 1);
    await point("pointermove", 3);
    await point("pointerup", 3);

    await vi.waitFor(() =>
      expect(screen.container.querySelector("textarea")?.getAttribute("aria-label")).toBe(
        "Comment on lines L1 to L3",
      ),
    );
  });
});

describe("source file scroll", () => {
  it("returns a file to where it was scrolled in each thread after the panel remounts", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const contents = Array.from({ length: 2000 }, (_, i) => `const line${i} = ${i};`).join("\n");
    state.file = { relativePath: "a.ts", contents, byteLength: contents.length, truncated: false };
    const firstThread = { environmentId, threadId: ThreadId.make("remount-first") };
    const otherThread = { environmentId, threadId: ThreadId.make("other-thread") };
    const panel = (thread: typeof threadRef) => (
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        {filePreview("a.ts", null, thread)}
      </div>
    );
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");
    const scrollTo = async (top: number) => {
      await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(5000));
      scroller()!.scrollTop = top;
      await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(top));
    };

    for (const [thread, top] of [
      [firstThread, 4200],
      [otherThread, 1000],
    ] as const) {
      await using _screen = await render(panel(thread));
      await scrollTo(top);
    }
    for (const [thread, top] of [
      [firstThread, 4200],
      [otherThread, 1000],
    ] as const) {
      await using _screen = await render(panel(thread));
      await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(top));
    }
  });

  it.each([
    ["an editable file", "a.ts"],
    ["a read-only host file", "/outside/a.ts"],
  ])(
    "keeps each thread's offset in %s when the panel stays mounted across threads",
    async (_, path) => {
      using _settings = setup();
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      using _style = { [Symbol.dispose]: () => style.remove() };
      await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
      const contents = Array.from({ length: 2000 }, (_, i) => `const line${i} = ${i};`).join("\n");
      state.file = { relativePath: path, contents, byteLength: contents.length, truncated: false };
      const first = { environmentId, threadId: ThreadId.make(`mounted-first:${path}`) };
      const second = { environmentId, threadId: ThreadId.make(`mounted-second:${path}`) };
      const panel = (thread: typeof threadRef) => (
        <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
          {filePreview(path, null, thread)}
        </div>
      );
      const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");
      const scrollTo = async (top: number) => {
        await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(5000));
        scroller()!.scrollTop = top;
        await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(top));
      };

      await using screen = await render(panel(first));
      await scrollTo(4200);
      await screen.rerender(panel(second));
      await scrollTo(1000);
      await screen.rerender(panel(first));
      await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));
      await screen.rerender(panel(second));
      await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(1000));
    },
  );

  it("restores manual scrolling on remount but honors a fresh link to the same line", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const contents = Array.from({ length: 2000 }, (_, i) => `const line${i} = ${i};`).join("\n");
    const relativePath = "linked.ts";
    state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
    const linkedFile = (requestId: number) => (
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        {filePreview(relativePath, { line: 200, requestId })}
      </div>
    );
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");
    await using screen = await render(linkedFile(1));
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBeGreaterThan(1000));
    scroller()!.dispatchEvent(new WheelEvent("wheel"));
    scroller()!.scrollTop = 9000;
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(9000));
    await screen.rerender(<div />);
    await vi.waitFor(() => expect(scroller()).toBeNull());
    await screen.rerender(linkedFile(1));
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(9000));
    await screen.rerender(linkedFile(2));
    await vi.waitFor(() => {
      expect(scroller()?.scrollTop).toBeGreaterThan(1000);
      expect(scroller()?.scrollTop).toBeLessThan(9000);
    });
  });

  it("centers a linked line in a scrolled read-only file, and again when the viewer is rebuilt", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["text"] });
    // Wrapped lines of differing lengths, so the viewer estimates heights until it measures them.
    const contents = Array.from(
      { length: 140 },
      (_, i) =>
        `Line ${i + 1}. ${"Notes that wrap across the preview. ".repeat(2 + ((i * 7) % 9))}`,
    ).join("\n");
    // A file outside the workspace is read-only, which CodeView renders.
    const hostFile = (reveal: { line: number; requestId: number } | null) => {
      const relativePath = "/outside/notes.txt";
      state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
      return (
        <div style={{ height: 400, width: 500, display: "flex", flexDirection: "column" }}>
          {filePreview(relativePath, reveal)}
        </div>
      );
    };
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");
    const row = (line: number) =>
      document.querySelector("diffs-container")?.shadowRoot?.querySelector(`[data-line="${line}"]`);
    const middle = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect ? (rect.top + rect.bottom) / 2 : Number.NaN;
    };
    const lineIsCentered = () =>
      expect(Math.abs(middle(row(82)) - middle(scroller()))).toBeLessThan(2);

    await using screen = await render(hostFile(null));
    await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(2500));
    scroller()!.scrollTop = 2100;
    await vi.waitFor(() => {
      expect(scroller()?.scrollTop).toBeGreaterThan(0);
      const firstRow = row(1);
      if (firstRow)
        expect(firstRow.getBoundingClientRect().bottom).toBeLessThan(
          scroller()!.getBoundingClientRect().top,
        );
    });

    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(lineIsCentered);

    // Starting the worker pool unmounts the viewer and mounts a new one.
    state.diffWorkersReady = false;
    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(() => expect(scroller()).toBeNull());
    state.diffWorkersReady = true;
    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(lineIsCentered);
  });

  it("reveals the requested line once it arrives beyond the large-file preview", async () => {
    using _settings = setup();
    using _style = withAppCss();
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["text"] });
    const lines = (count: number) =>
      Array.from({ length: count }, (_, i) => `large ${i + 1}`).join("\n");
    let finishDownload: (response: Response) => void = () => undefined;
    let noteRequest: () => void = () => undefined;
    const download = new Promise<Response>((resolve) => {
      finishDownload = resolve;
    });
    const requested = new Promise<void>((resolve) => {
      noteRequest = resolve;
    });
    state.file = {
      relativePath: "large.log",
      contents: lines(100),
      byteLength: 2_000_000,
      truncated: true,
    };
    state.assetUrl = {
      _tag: "Success",
      url: "/assets/large.log",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    const realFetch = globalThis.fetch;
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (new URL(String(input), location.href).pathname !== "/assets/large.log") {
        return realFetch(input, init);
      }
      noteRequest();
      return download;
    });
    const root = () => document.querySelector("diffs-container")?.shadowRoot;
    const expectRevealed = (line: number) => {
      const target = root()?.querySelector(`[data-line="${line}"]`);
      expect(target?.hasAttribute("data-file-link-reveal")).toBe(true);
      const box = target!.getBoundingClientRect();
      const viewport = document
        .querySelector<HTMLElement>(".file-preview-virtualizer")!
        .getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(viewport.top);
      expect(box.bottom).toBeLessThanOrEqual(viewport.bottom);
    };

    await using screen = await render(sized(filePreview("large.log", { line: 100, requestId: 1 })));
    await requested;
    await vi.waitFor(() => expectRevealed(100));

    await screen.rerender(sized(filePreview("large.log", { line: 450, requestId: 2 })));
    await vi.waitFor(() => expect(root()?.querySelector("[data-file-link-reveal]")).toBeNull());
    finishDownload(new Response(`${lines(500)}\n`));
    await vi.waitFor(() => expectRevealed(450));
  });

  it("returns a file tab to where it was scrolled after another file was shown", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const sourceFile = (relativePath: string, lines: number) => {
      const contents = Array.from({ length: lines }, (_, i) => `const line${i} = ${i};`).join("\n");
      state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
      // The app mounts under StrictMode, whose remount must not wipe the saved offset.
      return (
        <StrictMode>
          <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
            {filePreview(relativePath)}
          </div>
        </StrictMode>
      );
    };
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");

    await using screen = await render(sourceFile("a.ts", 2000));
    await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(5000));
    scroller()!.scrollTop = 4200;
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));

    await screen.rerender(sourceFile("b.ts", 1500));
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(0));
    await screen.rerender(sourceFile("a.ts", 2000));

    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));
  });

  it.each([
    {
      label: "keeps a downward drag whose anchor stays mounted across a window shift",
      startLine: 110,
      endLine: 165,
      anchorStaysMounted: true,
    },
    {
      label: "keeps a downward drag whose anchor unmounts on a window shift",
      startLine: 5,
      endLine: 165,
      anchorStaysMounted: false,
    },
    {
      label: "keeps an upward drag whose anchor unmounts on a window shift",
      startLine: 385,
      endLine: 250,
      anchorStaysMounted: false,
    },
  ])("$label", async ({ label, startLine, endLine, anchorStaysMounted }) => {
    using _settings = setup();
    localStorage.setItem("t3code.renderMarkdown", "false");
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["markdown"] });

    const lines = Array.from({ length: 400 }, (_, index) => `line ${index + 1} markdown content`);
    const contents = `${lines.join("\n")}\n`;
    state.file = {
      relativePath: "notes.md",
      contents,
      byteLength: contents.length,
      truncated: false,
    };

    await using screen = await render(
      <div style={{ width: 560, height: 400, display: "flex", flexDirection: "column" }}>
        {filePreview("notes.md", null, { environmentId, threadId: ThreadId.make(label) })}
      </div>,
    );

    const root = screen.container.querySelector("diffs-container")!.shadowRoot!;
    const scroller = screen.container.querySelector<HTMLElement>(".file-preview-virtualizer")!;
    const row = (line: number) => root.querySelector<HTMLElement>('[data-line="' + line + '"]');
    const rowBox = (line: number) => {
      const box = row(line)?.getBoundingClientRect();
      expect(box).toBeDefined();
      const viewport = scroller.getBoundingClientRect();
      expect(box!.height).toBeGreaterThan(0);
      expect(box!.top).toBeGreaterThanOrEqual(viewport.top);
      expect(box!.bottom).toBeLessThanOrEqual(viewport.bottom);
      return box!;
    };
    const wait = { timeout: 5000 };
    const content = await vi.waitFor(() => {
      const editable = root.querySelector<HTMLElement>('[data-content][contenteditable="true"]');
      expect(editable).not.toBeNull();
      return editable!;
    }, wait);
    const lineHeight = await vi.waitFor(() => rowBox(5).height, wait);
    const scrollTo = (line: number) => {
      scroller.scrollTop = (line - 1) * lineHeight - scroller.clientHeight / 2;
    };
    scrollTo(startLine);
    await vi.waitFor(() => rowBox(startLine), wait);
    const mountedRows = () => root.querySelectorAll<HTMLElement>("[data-line]");
    const firstMounted = mountedRows()[0];
    const goingUp = endLine < startLine;
    const rowText = (element: HTMLElement) => element.querySelector("span")!.firstChild!;

    const copied = () => {
      const clipboardData = new DataTransfer();
      const handled = !content.dispatchEvent(
        new ClipboardEvent("copy", {
          clipboardData,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
      return handled ? clipboardData.getData("text/plain") : null;
    };
    const selection = document.getSelection()!;
    const start = row(startLine)!;
    const startNode = rowText(start);
    const startOffset = goingUp ? startNode.textContent!.length : 0;
    content.focus({ preventScroll: true });
    await vi.waitFor(() => expect(root.activeElement).toBe(content), wait);
    start.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        composed: true,
        pointerType: "mouse",
        buttons: 1,
      }),
    );
    try {
      selection.collapse(startNode, startOffset);
      document.dispatchEvent(new Event("selectionchange"));
      const neighbor = row(startLine + (goingUp ? -1 : 1))!;
      selection.extend(rowText(neighbor), goingUp ? 0 : neighbor.textContent!.length);
      document.dispatchEvent(new Event("selectionchange"));
      await vi.waitFor(
        () => expect(root.querySelector("[data-selection-range]")).not.toBeNull(),
        wait,
      );

      scrollTo(endLine);
      await vi.waitFor(() => {
        expect(mountedRows()[0]).not.toBe(firstMounted);
        expect(row(startLine) !== null).toBe(anchorStaysMounted);
        rowBox(endLine);
      }, wait);
      const rows = mountedRows();
      const anchor = row(startLine) ?? (goingUp ? rows[rows.length - 1]! : rows[0]!);
      const end = row(endLine)!;
      selection.setBaseAndExtent(
        rowText(anchor),
        goingUp ? anchor.textContent!.length : 0,
        rowText(end),
        goingUp ? 0 : end.textContent!.length,
      );
      await vi.waitFor(() => {
        const text = copied();
        expect(text).toContain(lines[startLine - 1]);
        expect(text).toContain(lines[endLine - 1]);
      }, wait);
    } finally {
      document.body.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }),
      );
    }

    expect(root.querySelector("[data-selection-range]")).not.toBeNull();
    expect(copied()).toContain(lines[startLine - 1]);
    expect(copied()).toContain(lines[endLine - 1]);
  });

  it("scrolls a find match below many wrapped lines into view", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const wrapped = "wrap ".repeat(60);
    const lines = Array.from({ length: 800 }, (_, i) => `const line${i} = "${wrapped}";`);
    lines.push(
      "const needle = 1;",
      ...Array.from({ length: 40 }, (_, i) => `const tail${i} = ${i};`),
    );
    const contents = lines.join("\n");
    state.file = {
      relativePath: "wrapped.ts",
      contents,
      byteLength: contents.length,
      truncated: false,
    };
    await using screen = await render(
      <div style={{ width: 500, height: 400, display: "flex", flexDirection: "column" }}>
        {filePreview("wrapped.ts")}
      </div>,
    );
    const scroller = screen.container.querySelector<HTMLElement>(".file-preview-virtualizer")!;
    const root = screen.container.querySelector("diffs-container")!.shadowRoot!;
    const row = (line: number) => root.querySelector<HTMLElement>('[data-line="' + line + '"]');
    const wait = { timeout: 5000 };
    const firstRow = await vi.waitFor(() => {
      const first = row(1);
      expect(first).not.toBeNull();
      expect(first!.getBoundingClientRect().height).toBeGreaterThan(
        Number.parseFloat(getComputedStyle(first!).lineHeight),
      );
      expect(root.querySelector('[data-content][contenteditable="true"]')?.contains(first!)).toBe(
        true,
      );
      return first!;
    }, wait);
    await userEvent.click(firstRow);
    await vi.waitFor(() => expect(root.activeElement?.matches("[data-content]")).toBe(true), wait);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
    );
    const search = await vi.waitFor(() => {
      const input = root.querySelector<HTMLInputElement>("input[data-search]");
      expect(input).not.toBeNull();
      expect(root.activeElement).toBe(input);
      return input!;
    }, wait);
    await userEvent.keyboard("needle");
    expect(search.value).toBe("needle");
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => {
      const viewport = scroller.getBoundingClientRect();
      const match = row(801);
      expect(match?.textContent).toBe("const needle = 1;");
      const box = match!.getBoundingClientRect();
      expect(box.height).toBeGreaterThan(0);
      expect(box.top).toBeGreaterThanOrEqual(viewport.top);
      expect(box.bottom).toBeLessThanOrEqual(viewport.bottom);
    }, wait);
  });
});

describe("workspace browser preview refresh", () => {
  it.each([
    {
      label: "reloads a rendered HTML preview on refresh when fileRevision advances",
      relativePath: "page.html",
      workspaceMutationId: null as string | null,
      withFileRevision: true,
    },
    {
      label: "reloads a rendered HTML preview on refresh without a server fileRevision",
      relativePath: "page.html",
      workspaceMutationId: "mutation-1" as string | null,
      withFileRevision: false,
    },
    {
      label: "reloads a PDF preview on refresh when fileRevision advances",
      relativePath: "report.pdf",
      workspaceMutationId: null as string | null,
      withFileRevision: true,
    },
  ])("$label", async ({ relativePath, workspaceMutationId, withFileRevision }) => {
    using _settings = setup();
    using _native = vi.spyOn(navigator, "pdfViewerEnabled", "get").mockReturnValue(true);
    localStorage.setItem("t3code.fileExplorerOpen", "true");
    const isPdf = relativePath.endsWith(".pdf");
    const mediaType = isPdf ? "application/pdf" : "text/html";
    const v1Url = `data:${mediaType},v1`;
    const v2Url = `data:${mediaType},v2`;
    if (!isPdf) {
      state.file = {
        relativePath,
        contents: "<h1>v1</h1>",
        byteLength: 11,
        truncated: false,
      };
    }
    const seenRevisions: Array<string | null | undefined> = [];
    state.assetUrlForRevision = (revision) => {
      seenRevisions.push(revision);
      const refreshed = revision !== workspaceMutationId;
      return {
        _tag: "Success",
        url: refreshed ? v2Url : v1Url,
        expiresAt: Number.MAX_SAFE_INTEGER,
        ...(withFileRevision ? { fileRevision: refreshed ? "rev-2" : "rev-1" } : {}),
      };
    };

    await using screen = await render(
      filePreview(relativePath, null, threadRef, workspaceMutationId),
    );
    const shownIframeSrc = () =>
      screen.container.querySelector('iframe:not([aria-hidden="true"])')?.getAttribute("src");
    await vi.waitFor(() => expect(shownIframeSrc()?.startsWith(v1Url)).toBe(true));

    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));

    await vi.waitFor(() => expect(shownIframeSrc()?.startsWith(v2Url)).toBe(true));
    expect(seenRevisions.at(-1)).not.toBe(workspaceMutationId);
    if (isPdf) expect(state.fileRefresh).not.toHaveBeenCalled();
    else expect(state.fileRefresh).toHaveBeenCalledOnce();
  });
});

describe("workspace large file preview refresh", () => {
  it.each([
    {
      label: "reloads a large file preview on refresh when fileRevision advances",
      workspaceMutationId: null as string | null,
      withFileRevision: true,
      assetPath: "/assets/large-refresh-rev.md",
    },
    {
      label: "reloads a large file preview on refresh without a server fileRevision",
      workspaceMutationId: "mutation-1" as string | null,
      withFileRevision: false,
      assetPath: "/assets/large-refresh-legacy.md",
    },
  ])("$label", async ({ workspaceMutationId, withFileRevision, assetPath }) => {
    using _settings = setup();
    localStorage.setItem("t3code.fileExplorerOpen", "true");
    state.file = {
      relativePath: "large.md",
      contents: "Initial preview.\n",
      byteLength: 1_200_000,
      truncated: true,
    };
    let waitingForRefresh = false;
    state.assetUrlForRevision = (revision) => {
      const refreshed = (revision ?? null) !== workspaceMutationId;
      if (refreshed && waitingForRefresh) {
        return {
          _tag: "Success",
          url: `${assetPath}?v=1`,
          expiresAt: Number.MAX_SAFE_INTEGER,
          waiting: true,
          ...(withFileRevision ? { fileRevision: "rev-1" } : {}),
        };
      }
      return {
        _tag: "Success",
        url: refreshed ? `${assetPath}?v=2` : `${assetPath}?v=1`,
        expiresAt: Number.MAX_SAFE_INTEGER,
        ...(withFileRevision ? { fileRevision: refreshed ? "rev-2" : "rev-1" } : {}),
      };
    };
    const realFetch = globalThis.fetch;
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = new URL(String(input), location.href);
      if (url.pathname !== assetPath) return realFetch(input, init);
      const version = url.searchParams.get("v");
      if (version === "1") return Promise.resolve(new Response("Initial large body.\n"));
      if (version === "2") return Promise.resolve(new Response("Updated large body.\n"));
      return Promise.resolve(new Response("", { status: 404 }));
    });

    await using screen = await render(
      filePreview("large.md", null, threadRef, workspaceMutationId),
    );
    await expect.element(screen.getByText("Initial large body.")).toBeVisible();

    waitingForRefresh = true;
    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));
    waitingForRefresh = false;
    await act(() => {
      state.notifyAssetUrl();
    });
    await screen.rerender(filePreview("large.md", null, threadRef, workspaceMutationId));

    await expect.element(screen.getByText("Updated large body.")).toBeVisible();
  });
});

describe("large rendered Markdown image refresh", () => {
  it("re-mints embedded workspace images when workspace files refresh", async () => {
    using _settings = setup();
    localStorage.setItem("t3code.fileExplorerOpen", "true");
    const imageRevisions: Array<string | null | undefined> = [];
    state.assetUrlForRevision = (revision) => {
      if (!JSON.stringify(state.assetResources.at(-1)).includes("diagram.png")) {
        return {
          _tag: "Success",
          url: "/assets/large-image.md",
          expiresAt: Number.MAX_SAFE_INTEGER,
        };
      }
      imageRevisions.push(revision);
      return {
        _tag: "Success",
        url: `data:image/png;base64,${typeof revision === "string" ? "djI=" : "djE="}`,
        expiresAt: Number.MAX_SAFE_INTEGER,
      };
    };
    const realFetch = globalThis.fetch;
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        new URL(String(input), location.href).pathname === "/assets/large-image.md"
          ? Promise.resolve(new Response("![diagram](diagram.png)\n\nPast the first megabyte\n"))
          : realFetch(input, init),
      );
    await using screen = await render(markdownPreview(true, "![diagram](diagram.png)\n", "big.md"));
    await expect.element(screen.getByText("Past the first megabyte")).toBeVisible();
    await vi.waitFor(() => expect(imageRevisions).not.toHaveLength(0));
    const loaded = imageRevisions.at(-1);

    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));
    await expect.element(screen.getByText("Past the first megabyte")).toBeVisible();

    await vi.waitFor(() => {
      expect(imageRevisions.at(-1)).toEqual(expect.any(String));
      expect(imageRevisions.at(-1)).not.toBe(loaded);
    });
  });
});

describe("save file", () => {
  it("offers one Save file, whether the toolbar or the preview provides it", async () => {
    using _settings = setup();
    state.file = { relativePath: "notes.txt", contents: "notes", byteLength: 5, truncated: false };
    await using screen = await render(filePreview("notes.txt"));
    const save = screen.getByRole("button", { name: "Save file", exact: true });
    await expect.element(save).toBeVisible();

    state.assetUrl = {
      _tag: "Success",
      url: "data:application/rtf,%7B%5Crtf1%20notes%7D",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    await screen.rerender(filePreview("notes.rtf"));
    await expect.element(save).toBeVisible();
    expect(save.elements()).toHaveLength(1);
  });
});

describe("binary file previews", () => {
  it("switches a CSV that is not UTF-8 to source with its one table toggle", async () => {
    using _settings = setup();
    using _style = withAppCss();
    // "张三" in GBK, which the server cannot read as text.
    const csv = new Blob(["Name,Role\n", new Uint8Array([0xd5, 0xc5, 0xc8, 0xfd]), ",Engineer\n"]);
    const url = URL.createObjectURL(csv);
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    state.readError = new ProjectReadFileError({
      cwd: "/workspace",
      relativePath: "people.csv",
      failure: "binary_file",
    });
    state.assetUrl = {
      _tag: "Success",
      url,
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    await using screen = await render(sized(filePreview("people.csv")));
    const cell = screen.getByRole("cell", { name: "Engineer", exact: true });
    await expect.element(cell).toBeVisible();

    const showSource = screen.getByRole("button", { name: "Show source", exact: true });
    expect(showSource.elements()).toHaveLength(1);
    await userEvent.click(showSource.first());
    await expect.element(cell).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Show table" })).toBeVisible();
    // The bytes are not UTF-8, so the source shows replacement characters before the comma.
    await expect.element(screen.getByText(/,Engineer$/)).toBeVisible();
  });

  it("switches an HTML page that is not UTF-8 to source with its one source toggle", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const previous = localStorage.getItem("t3code.renderBrowserFile");
    using _rendered = {
      [Symbol.dispose]: () =>
        previous === null
          ? localStorage.removeItem("t3code.renderBrowserFile")
          : localStorage.setItem("t3code.renderBrowserFile", previous),
    };
    localStorage.removeItem("t3code.renderBrowserFile");
    // "张三" in GBK, which the server cannot read as text.
    const html = new Blob(
      [
        '<!doctype html><meta charset="gbk"><h1>Quarterly report</h1><p>',
        new Uint8Array([0xd5, 0xc5, 0xc8, 0xfd]),
        "</p>",
      ],
      { type: "text/html" },
    );
    const url = URL.createObjectURL(html);
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    state.readError = new ProjectReadFileError({
      cwd: "/workspace",
      relativePath: "report.html",
      failure: "binary_file",
    });
    state.assetUrl = { _tag: "Success", url, expiresAt: Number.MAX_SAFE_INTEGER };
    await using screen = await render(sized(filePreview("report.html")));
    await vi.waitFor(() =>
      expect(screen.container.querySelector('iframe[title="report.html"]')).not.toBeNull(),
    );
    const showSource = screen.getByRole("button", { name: "Show HTML source", exact: true });
    await expect.element(showSource).toBeVisible();
    await userEvent.click(showSource);

    await vi.waitFor(() =>
      expect(
        screen.container.querySelector("diffs-container")?.shadowRoot?.querySelector("pre")
          ?.textContent ?? "",
      ).toContain("<h1>Quarterly report</h1><p>张三</p>"),
    );
    expect(screen.container.querySelector('iframe[title="report.html"]')).toBeNull();
    expect(showSource.elements()).toHaveLength(0);
    const showRendered = screen.getByRole("button", { name: "Show rendered page", exact: true });
    expect(showRendered.elements()).toHaveLength(1);

    await userEvent.click(showRendered);
    await vi.waitFor(() =>
      expect(screen.container.querySelector('iframe[title="report.html"]')).not.toBeNull(),
    );
    await expect.element(showSource).toBeVisible();
  });
});

describe("workspace image previews", () => {
  it("omits the word-wrap toggle on SVG image previews", async () => {
    using _settings = setup();
    const contents = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>';
    state.file = {
      relativePath: "icon.svg",
      contents,
      byteLength: contents.length,
      truncated: false,
    };
    state.assetUrl = {
      _tag: "Success",
      url: `data:image/svg+xml,${encodeURIComponent(contents)}`,
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    await using screen = await render(filePreview("icon.svg"));
    await expect.element(screen.getByRole("img", { name: "icon.svg" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /word wrap/i }))
      .not.toBeInTheDocument();
  });
});

describe("workspace image preview refresh", () => {
  it("reloads an open image when workspace files refresh", async () => {
    using _settings = setup();
    localStorage.setItem("t3code.fileExplorerOpen", "true");
    state.file = null;
    const seenRevisions: Array<string | null | undefined> = [];
    state.assetUrlForRevision = (revision) => {
      seenRevisions.push(revision);
      return {
        _tag: "Success",
        url: "/assets/diagram.png",
        expiresAt: Number.MAX_SAFE_INTEGER,
      };
    };
    await using screen = await render(filePreview("diagram.png"));
    await vi.waitFor(() => expect(seenRevisions).not.toHaveLength(0));
    const loaded = seenRevisions.at(-1);

    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));

    await vi.waitFor(() => {
      expect(seenRevisions.at(-1)).toEqual(expect.any(String));
      expect(seenRevisions.at(-1)).not.toBe(loaded);
    });
  });
});

describe("rendered Markdown select all", () => {
  it("copies the whole chunked file with its own line endings", async () => {
    using _settings = setup();
    const contents = `first\r\r# ${"x\r\r# ".repeat(2_000)}end`;
    await using _screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, contents, "cr.md")}
      </div>,
    );
    const firstChunk = await vi.waitFor(() => {
      const first = document.querySelector("h1");
      expect(first).not.toBeNull();
      return first!;
    });
    await userEvent.click(firstChunk);
    const list = firstChunk.closest(".legend-list-content-container")!.parentElement!;
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    const wholeList = document.createRange();
    wholeList.selectNode(list);
    selection.addRange(wholeList);
    const clipboardData = new DataTransfer();
    const handled = !firstChunk.dispatchEvent(
      new ClipboardEvent("copy", {
        clipboardData,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    expect(handled).toBe(true);
    expect(clipboardData.getData("text/plain")).toBe(contents);
  });

  it("selects and copies the whole file in a large rendered Markdown preview", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const block = `## Section\n\n${"Paragraph body text. ".repeat(4)}\n\n`;
    const contents = `Loaded opening body.\n\n${block.repeat(400)}Trailing sentinel.`;
    state.assetUrl = {
      _tag: "Success",
      url: "/assets/large.md",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    const realFetch = globalThis.fetch;
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        new URL(String(input), location.href).pathname === "/assets/large.md"
          ? Promise.resolve(new Response(contents))
          : realFetch(input, init),
      );
    await using screen = await render(
      <>
        <p>Transcript text from the chat thread.</p>
        {sized(markdownPreview(true, `Initial preview.\n\n${block.repeat(40)}`, "large.md"))}
      </>,
    );
    await expect.element(screen.getByText("Loaded opening body.")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Trailing sentinel.");

    await userEvent.click(screen.getByText("Loaded opening body."));
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
    );
    const selection = window.getSelection()?.toString() ?? "";
    expect(selection).toContain("Loaded opening body.");
    expect(selection).not.toContain("Transcript text from the chat thread.");

    let copied: string | undefined;
    const read = (event: ClipboardEvent) => {
      copied = event.clipboardData?.getData("text/plain");
    };
    window.addEventListener("copy", read);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("copy", read) };
    document.execCommand("copy");
    expect(copied).toBe(contents);
  });

  it("copies only a word selected inside the preview", async () => {
    using _settings = setup();
    await using screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, "---\ntitle: Internal draft\n---\n\nHello\n", "draft.md")}
      </div>,
    );
    await userEvent.dblClick(screen.getByText("Hello"));
    let copied: string | undefined;
    const read = (event: ClipboardEvent) => {
      copied = event.defaultPrevented
        ? event.clipboardData?.getData("text/plain")
        : document.getSelection()?.toString();
    };
    window.addEventListener("copy", read);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("copy", read) };
    document.execCommand("copy");
    expect(copied?.trim()).toBe("Hello");
  });

  it("copies every section when the native Select All command runs", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const contents = Array.from(
      { length: 500 },
      (_, index) => `## Section ${index}\n\nParagraph ${index}.\n`,
    ).join("\n");
    await using _screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, contents, "long.md")}
      </div>,
    );
    const heading = await vi.waitFor(() => {
      const first = document.querySelector("h2");
      expect(first).not.toBeNull();
      return first!;
    });
    await userEvent.click(heading);
    // The context menu's and Edit menu's Select All run this command, not a key event.
    document.execCommand("selectAll");
    let copied: string | undefined;
    const read = (event: ClipboardEvent) => {
      // Unhandled, the browser copies the selection as the page renders it.
      copied = event.defaultPrevented
        ? event.clipboardData?.getData("text/plain")
        : document.getSelection()?.toString();
    };
    window.addEventListener("copy", read);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("copy", read) };
    document.execCommand("copy");
    expect(copied).toContain("Section 0");
    expect(copied).toContain("Section 250");
    expect(copied).toContain("Section 499");
  });

  it("keeps a selection's start while it is dragged across offscreen sections", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const contents = Array.from(
      { length: 2000 },
      (_, index) => `## Section ${index}\n\nParagraph ${index}.\n`,
    ).join("\n");
    await using _screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, contents, "dragged.md")}
      </div>,
    );
    const paragraphText = (index: number) =>
      [...document.querySelectorAll("p")].find(
        (paragraph) => paragraph.textContent === `Paragraph ${index}.`,
      )?.firstChild ?? null;
    const start = await vi.waitFor(() => {
      const text = paragraphText(1);
      expect(text).not.toBeNull();
      return text!;
    });
    await userEvent.click(start.parentElement!);
    const selection = document.getSelection()!;
    const selectionChange = () =>
      new Promise((resolve) =>
        document.addEventListener("selectionchange", resolve, { once: true }),
      );
    let changed = selectionChange();
    selection.setBaseAndExtent(start, 5, start, 6);
    await changed;
    const scroller = document.querySelector<HTMLElement>("[data-file-content-focus]")!;
    // A drag that scrolls the list moves the selection's end onto each newly shown row.
    let focus: Node = start;
    let end = paragraphText(1000);
    while (!end) {
      scroller.scrollTop += 3000;
      await vi.waitFor(() => {
        const bottom = scroller.getBoundingClientRect().bottom;
        const shown = [...document.querySelectorAll("p")].findLast(
          (paragraph) =>
            paragraph.textContent?.startsWith("Paragraph") &&
            paragraph.getBoundingClientRect().top < bottom,
        )?.firstChild;
        expect(shown && shown !== focus).toBe(true);
        focus = shown!;
      });
      changed = selectionChange();
      selection.extend(focus, 4);
      await changed;
      end = paragraphText(1000);
    }
    selection.extend(end, 4);
    let copied: string | undefined;
    const read = (event: ClipboardEvent) => {
      copied = event.defaultPrevented
        ? event.clipboardData?.getData("text/plain")
        : document.getSelection()?.toString();
    };
    window.addEventListener("copy", read);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("copy", read) };
    document.execCommand("copy");
    expect(copied).toMatch(/^raph 1\./);
    expect(copied).toContain("Section 600");
    expect(copied).toMatch(/Section 1000\n+Para$/);
  });
});

describe("table preview select all", () => {
  it("selects only the table, headers included, in a CSV preview", async () => {
    using _settings = setup();
    using _style = withAppCss();
    state.file = {
      relativePath: "cities.csv",
      contents: "name,city\nAda,London\nBob,Paris\n",
      byteLength: 31,
      truncated: false,
    };
    await using screen = await render(
      <>
        <p>Transcript text from the chat thread.</p>
        {sized(filePreview("cities.csv"))}
      </>,
    );
    await userEvent.click(screen.getByText("London"));
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
    );
    const selection = window.getSelection()?.toString() ?? "";
    expect(selection).toContain("city");
    expect(selection).toContain("London");
    expect(selection).not.toContain("Transcript text from the chat thread.");
  });
});

describe("rendered Markdown keyboard scrolling", () => {
  const longMarkdown = Array.from(
    { length: 200 },
    (_, index) => `## Section ${index + 1}\n\nParagraph ${index + 1}.\n`,
  ).join("\n");
  const withAppCss = () => {
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    return { [Symbol.dispose]: () => style.remove() };
  };
  const scroller = () => {
    const list = document.querySelector<HTMLElement>(".scrollbar-gutter-both");
    expect(list).not.toBeNull();
    return list!;
  };

  it("scrolls with PageDown after clicking the rendered text", async () => {
    using _settings = setup();
    using _style = withAppCss();
    await using _screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, longMarkdown, "long.md")}
      </div>,
    );
    const heading = await vi.waitFor(() => {
      const first = document.querySelector("h2");
      expect(first).not.toBeNull();
      return first!;
    });
    expect(scroller().scrollHeight).toBeGreaterThan(scroller().clientHeight);
    await userEvent.click(heading);
    await userEvent.keyboard("{PageDown}");
    await vi.waitFor(() => expect(scroller().scrollTop).toBeGreaterThan(0));
  });

  it("pages with Space and Shift+Space instead of typing into the composer", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const typed: string[] = [];
    const redirect = (event: KeyboardEvent) => {
      if (!shouldTypeToFocusComposer(event)) return;
      event.preventDefault();
      typed.push(event.key);
    };
    await using _screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, longMarkdown, "long.md")}
      </div>,
    );
    window.addEventListener("keydown", redirect, true);
    using _redirect = {
      [Symbol.dispose]: () => window.removeEventListener("keydown", redirect, true),
    };
    const heading = await vi.waitFor(() => {
      const first = document.querySelector("h2");
      expect(first).not.toBeNull();
      return first!;
    });
    await userEvent.click(heading);
    // Space pages with a smooth scroll; a key pressed mid-animation stops short of the edge.
    const scrollEnd = () =>
      new Promise((resolve) => scroller().addEventListener("scrollend", resolve, { once: true }));
    const settled = scrollEnd();
    await userEvent.keyboard(" ");
    await settled;
    expect(typed).toEqual([]);
    const paged = scroller().scrollTop;
    expect(paged).toBeGreaterThan(0);
    await userEvent.keyboard("{Shift>} {/Shift}");
    // The smooth scroll back can end a few pixels short of the top under load.
    await vi.waitFor(() => expect(scroller().scrollTop).toBeLessThan(paged));
    expect(typed).toEqual([]);
  });

  it.each([
    ["focus moves into the panel", undefined],
    ["a tree row opens the file", "[data-file-content-focus]"],
  ])("scrolls with PageDown once %s", async (_case, selector) => {
    using _settings = setup();
    using _style = withAppCss();
    await using _screen = await render(
      <div
        {...workspaceAreaProps("panel", 1, "Workspace panel")}
        style={{ height: 600, display: "flex", flexDirection: "column" }}
      >
        <div data-right-panel-surface-content style={{ display: "contents" }}>
          {markdownPreview(false, longMarkdown, "long.md")}
        </div>
      </div>,
    );
    await vi.waitFor(() => {
      expect(document.querySelector("h2")).not.toBeNull();
      expect(scroller().scrollHeight).toBeGreaterThan(scroller().clientHeight);
    });
    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    if (selector) focus.request({ area: "panel", selector });
    else focus.focus("panel");
    await vi.waitFor(() => expect(document.activeElement).toBe(scroller()));
    await userEvent.keyboard("{PageDown}");
    await vi.waitFor(() => expect(scroller().scrollTop).toBeGreaterThan(0));
  });
});

describe("rendered Markdown fragment links", () => {
  it("scrolls to a heading in a piece the list has not mounted yet", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const sections = Array.from(
      { length: 40 },
      (_, index) => `## Part ${index}\n\n${"Words. ".repeat(80)}`,
    );
    const contents = `[Jump](#bottom-section)\n\n## Setup\n\n${sections.join("\n\n")}\n\n## Bottom Section\n\n<a id="setup">Explicit</a> [Back](#setup-1)\n`;
    await using screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, contents, "long.md")}
      </div>,
    );
    const link = screen.getByRole("link", { name: "Jump" });
    await expect.element(link).toBeVisible();
    expect(document.getElementById("user-content-bottom-section")).toBeNull();
    await userEvent.click(link);
    await expect.element(screen.getByRole("heading", { name: "Bottom Section" })).toBeInViewport();
    // The later explicit id="setup" takes the slug, so the earlier heading is setup-1.
    await userEvent.click(screen.getByRole("link", { name: "Back" }));
    await expect.element(screen.getByRole("heading", { name: "Setup" })).toBeInViewport();
  });
});

describe("rendered Markdown relative images", () => {
  it.each([
    ["2026-11-23T14:05/README.md", "/workspace/2026-11-23T14:05/diagram.png"],
    ["/README.md", "/diagram.png"],
  ])("resolves relative images in %s against its folder", async (relativePath, expectedPath) => {
    using _settings = setup();
    await using _screen = await render(
      markdownPreview(false, "![diagram](diagram.png)\n", relativePath),
    );
    await vi.waitFor(() => expect(state.assetResources).not.toHaveLength(0));
    expect(state.assetResources).toContainEqual(
      expect.objectContaining({ _tag: "media-file", path: expectedPath }),
    );
  });
});

describe("rendered Markdown task saves", () => {
  it("renders the whole file of a truncated read, read-only", async () => {
    using _settings = setup();
    state.assetUrl = {
      _tag: "Success",
      url: "/assets/tasks.md",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    const realFetch = globalThis.fetch;
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        new URL(input instanceof Request ? input.url : String(input), location.href).pathname ===
        "/assets/tasks.md"
          ? Promise.resolve(
              new Response("- [ ] Keep the rest of this file\n\nPast the first megabyte\n"),
            )
          : realFetch(input, init),
      );
    await using screen = await render(markdownPreview(true));
    await expect.element(screen.getByText("Past the first megabyte")).toBeVisible();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.disabled).toBe(true);
    expect(checkbox.readOnly).toBe(true);
    await act(async () => checkbox.click());
    expect(checkbox.checked).toBe(false);
    expect(state.optimistic).toBeNull();
    expect(state.writeFile).not.toHaveBeenCalled();
  });

  it("still toggles and saves tasks from a complete read", async () => {
    using _settings = setup();
    await using screen = await render(markdownPreview(false));
    // The virtualized list mounts its pieces after measuring the viewport.
    await expect.element(screen.getByRole("checkbox")).toBeInTheDocument();
    using _timers = fakeTimers();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.disabled).toBe(false);
    await act(async () => checkbox.click());
    await vi.advanceTimersByTimeAsync(500);
    expect(state.writeFile).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        cwd: "/workspace",
        relativePath: "tasks.md",
        contents: "- [x] Keep the rest of this file\n",
        ifRevisions: [],
      },
    });
  });
});

describe("rendered Markdown image refresh", () => {
  it("re-mints embedded workspace images when workspace files refresh", async () => {
    using _settings = setup();
    localStorage.setItem("t3code.fileExplorerOpen", "true");
    const seenRevisions: Array<string | null | undefined> = [];
    state.assetUrlForRevision = (revision) => {
      seenRevisions.push(revision);
      return {
        _tag: "Success",
        url: `data:image/png;base64,${typeof revision === "string" ? "djI=" : "djE="}`,
        expiresAt: Number.MAX_SAFE_INTEGER,
      };
    };
    await using screen = await render(markdownPreview(false, "![diagram](diagram.png)\n"));
    await vi.waitFor(() => expect(seenRevisions).not.toHaveLength(0));
    const loaded = seenRevisions.at(-1);

    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));

    await vi.waitFor(() => {
      expect(seenRevisions.at(-1)).toEqual(expect.any(String));
      expect(seenRevisions.at(-1)).not.toBe(loaded);
    });
  });
});

function withAppCss() {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

function sized(children: ReactNode) {
  return (
    <div style={{ width: 500, height: 400, display: "flex", flexDirection: "column" }}>
      {children}
    </div>
  );
}

describe("rendered Markdown scroll position", () => {
  const sections = Array.from(
    { length: 200 },
    (_, index) => `## Section ${index}\n\nParagraph ${index}.\n`,
  ).join("\n");
  const scroller = () =>
    document.querySelector<HTMLElement>(".scrollbar-gutter-both") ?? expect.unreachable();
  /** The first heading in view and its offset from the top of the viewport. */
  const readingPosition = () => {
    const top = scroller().getBoundingClientRect().top;
    for (const heading of scroller().querySelectorAll("h2")) {
      const offset = Math.round(heading.getBoundingClientRect().top - top);
      if (offset > -100) return { heading: heading.textContent, offset };
    }
    return null;
  };
  const scrollDown = async (screen: Screen) => {
    await userEvent.wheel(screen.getByRole("heading", { name: "Section 0" }), {
      delta: { y: 3000 },
    });
    await vi.waitFor(() => expect(readingPosition()?.heading).not.toBe("Section 0"));
    return readingPosition();
  };
  const expectReadingPosition = (saved: ReturnType<typeof readingPosition>) =>
    vi.waitFor(() => {
      const position = readingPosition();
      expect(position?.heading).toBe(saved?.heading);
      expect(Math.abs((position?.offset ?? 0) - (saved?.offset ?? 0))).toBeLessThanOrEqual(2);
    });

  it("restores each file's reading position after the preview remounts", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const preview = (relativePath: string) => sized(markdownPreview(false, sections, relativePath));

    let saved: ReturnType<typeof readingPosition>;
    {
      await using screen = await render(preview("long.md"));
      await expect.element(screen.getByText("Section 0", { exact: true })).toBeInTheDocument();
      saved = await scrollDown(screen);
    }
    {
      await using screen = await render(preview("other.md"));
      await expect.element(screen.getByText("Section 0", { exact: true })).toBeInTheDocument();
      expect(scroller().scrollTop, "another file opens at the top").toBe(0);
    }
    await using _screen = await render(preview("long.md"));
    await expectReadingPosition(saved);
  });

  it("waits for the saved chunk when a reopened file is still streaming in", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const pieces = markdownPieces(sections, false);
    const preview = (loaded: number, loading: boolean) =>
      sized(
        <ChunkedMarkdown
          text={sections}
          pieces={pieces.slice(0, loaded)}
          loading={loading}
          cwd="/workspace"
          relativePath="streaming.md"
          threadRef={threadRef}
          workspaceMutationId={null}
        />,
      );

    let saved: ReturnType<typeof readingPosition>;
    {
      await using screen = await render(preview(pieces.length, false));
      await expect.element(screen.getByText("Section 0", { exact: true })).toBeInTheDocument();
      saved = await scrollDown(screen);
    }
    await using screen = await render(preview(0, true));
    expect(document.querySelector(".scrollbar-gutter-both"), "no list before the chunk").toBeNull();
    await screen.rerender(preview(pieces.length, false));
    await expectReadingPosition(saved);
  });

  it("keeps each thread's position when the same file stays open across threads", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const pieces = markdownPieces(sections, false);
    const preview = (threadId: string) =>
      sized(
        <ChunkedMarkdown
          text={sections}
          pieces={pieces}
          cwd="/workspace"
          relativePath="shared.md"
          threadRef={{ environmentId, threadId: ThreadId.make(threadId) }}
          workspaceMutationId={null}
        />,
      );

    await using screen = await render(preview("first"));
    await expect.element(screen.getByText("Section 0", { exact: true })).toBeInTheDocument();
    const saved = await scrollDown(screen);
    await screen.rerender(preview("second"));
    await vi.waitFor(() => expect(readingPosition()?.heading).toBe("Section 0"));
    await screen.rerender(preview("first"));
    await expectReadingPosition(saved);
  });
});

function withWrappedPreviewCss() {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

describe("large text scroll position", () => {
  const scroller = () => document.querySelector<HTMLElement>("[data-csv-test] [tabindex='0']")!;
  const firstVisibleRow = () =>
    Number(
      [...scroller().querySelectorAll<HTMLElement>("[data-preview-row]")].find(
        (row) => row.getBoundingClientRect().bottom > scroller().getBoundingClientRect().top + 1,
      )?.dataset.previewRow,
    );
  const opened = (name: string, content: ReactNode, height = 400) => (
    <div data-csv-test="" style={{ display: "flex", height, width: 600 }}>
      <PreviewPositionKey value={name}>{content}</PreviewPositionKey>
    </div>
  );

  const log = (count: number, indexing = false, revealLine?: number) => (
    <VirtualTablePreview
      name="app.log"
      indexing={indexing}
      revealLine={revealLine ?? null}
      revealRequestId={1}
      count={count}
      columns={1}
      source
      getRows={(page) =>
        Array.from({ length: PREVIEW_PAGE_ROWS }, (_, row) => [
          String(page * PREVIEW_PAGE_ROWS + row),
        ])
      }
    />
  );
  it.each([{ indexing: true }, { indexing: false }])(
    "keeps the reading row past a cited line on return (indexing: $indexing)",
    async ({ indexing }) => {
      using _style = withWrappedPreviewCss();
      const key = `cited-log-${indexing}`;
      {
        await using _screen = await render(opened(key, log(66000, false, 1000), 608));
        await vi.waitFor(() => expect(firstVisibleRow()).toBe(999));
        scroller().scrollTop = 1499 * 29;
        scroller().dispatchEvent(new Event("scroll"));
        await vi.waitFor(() => expect(firstVisibleRow()).toBe(1499));
      }
      // While indexing, the viewer has no line request yet.
      await using screen = await render(
        opened(key, indexing ? log(2000, true) : log(66000, false, 1000), 608),
      );
      if (indexing) {
        await vi.waitFor(() => expect(firstVisibleRow()).toBe(1499));
        await screen.rerender(opened(key, log(66000, false, 1000), 608));
      }
      await vi.waitFor(() => expect(firstVisibleRow()).toBe(1499));
    },
  );

  const wrappedLog = (
    count: number,
    { missingPage = -1, indexing = false, wrap = true, wide = false } = {},
  ) => (
    <VirtualTablePreview
      name="wrapped.log"
      count={count}
      indexing={indexing}
      columns={wide ? 8 : 1}
      source={!wide}
      wrap={wrap}
      getRows={(page) =>
        page === missingPage
          ? undefined
          : Array.from({ length: PREVIEW_PAGE_ROWS }, (_, local) => {
              const index = page * PREVIEW_PAGE_ROWS + local;
              return [
                `entry ${index}: ${index >= 80 ? "wrapped content ".repeat(wide && index >= 96 ? 2 : 60) : ""}`,
              ];
            })
      }
    />
  );
  const row = (index: number) =>
    scroller().querySelector<HTMLElement>(`[data-preview-row="${index}"]`);
  const waitForRowLayout = (index: number) =>
    new Promise<void>((resolve) => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(row(index)!);
    });
  const atEnd = (index: number) =>
    Math.abs(
      (row(index)?.getBoundingClientRect().bottom ?? 0) - scroller().getBoundingClientRect().bottom,
    ) < 2;
  const scrollToEnd = async () => {
    await vi.waitFor(() => expect(firstVisibleRow()).toBe(0));
    await act(() =>
      scroller().dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })),
    );
    await vi.waitFor(() => expect(atEnd(99)).toBe(true));
    await act(() => scroller().dispatchEvent(new Event("scroll")));
  };
  const scrollToRow = async (index: number) => {
    const viewport = scroller();
    await act(() => {
      viewport.scrollTop +=
        row(index)!.getBoundingClientRect().top - viewport.getBoundingClientRect().top + 2;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(firstVisibleRow()).toBe(index));
  };

  it.each([
    { name: "an interior row in the wrapped tail", interior: true, count: 100 },
    { name: "the new bottom after truncation", interior: false, count: 98 },
  ])("restores $name when reopening a preview", async ({ name, interior, count }) => {
    using _style = withWrappedPreviewCss();
    {
      await using _screen = await render(opened(name, wrappedLog(100)));
      await scrollToEnd();
      if (interior) await scrollToRow(94);
    }
    await using screen = await render(
      opened(name, wrappedLog(interior ? count : 85, { indexing: !interior })),
    );
    if (!interior) {
      await vi.waitFor(() => expect(firstVisibleRow()).toBe(0));
      await screen.rerender(opened(name, wrappedLog(count)));
    }
    await vi.waitFor(() => {
      if (interior) expect(firstVisibleRow()).toBe(94);
      else expect(atEnd(count - 1)).toBe(true);
    });
  });

  it("keeps a manual scroll made before the final page arrives", async () => {
    using _style = withWrappedPreviewCss();
    const key = "wrapped log with delayed final page";
    {
      await using _screen = await render(opened(key, wrappedLog(100)));
      await scrollToEnd();
    }
    await using screen = await render(opened(key, wrappedLog(100, { missingPage: 3 })));
    await vi.waitFor(() => expect(row(94)?.textContent).toContain("entry 94"));
    await scrollToRow(94);
    await screen.rerender(opened(key, wrappedLog(100)));
    await vi.waitFor(() => expect(row(99)?.textContent).toContain("entry 99"));
    await waitForRowLayout(99);
    expect(firstVisibleRow()).toBe(94);
  });

  it.each([false, true])(
    "handles a late preceding page with manual scrolling set to %s",
    async (manualScroll) => {
      using _style = withWrappedPreviewCss();
      const key = `wrapped log with late preceding page ${manualScroll}`;
      {
        await using _screen = await render(opened(key, wrappedLog(100)));
        await scrollToEnd();
        await scrollToRow(96);
      }
      await using screen = await render(opened(key, wrappedLog(100, { missingPage: 2 })));
      await vi.waitFor(() => expect(row(96)?.textContent).toContain("entry 96"));
      await waitForRowLayout(96);
      const viewport = scroller();
      if (manualScroll) {
        viewport.style.overflowAnchor = "none";
        await scrollToRow(97);
      }
      const manualTop = viewport.scrollTop;
      await screen.rerender(opened(key, wrappedLog(100)));
      await vi.waitFor(() => expect(row(94)?.textContent).toContain("entry 94"));
      if (manualScroll) {
        await waitForRowLayout(94);
        expect(viewport.scrollTop).toBe(manualTop);
      } else await vi.waitFor(() => expect(firstVisibleRow()).toBe(96));
    },
  );

  it("keeps a wide table at the bottom when the preceding tail page arrives last", async () => {
    using _style = withWrappedPreviewCss();
    const key = "wide table with late preceding page";
    {
      await using _screen = await render(opened(key, wrappedLog(100, { wide: true })));
      await scrollToEnd();
    }
    await using screen = await render(opened(key, wrappedLog(100, { wide: true, missingPage: 2 })));
    // Require the preview to preserve the bottom even when the browser does not anchor it.
    scroller().style.overflowAnchor = "none";
    await vi.waitFor(() => expect(atEnd(99)).toBe(true));
    await waitForRowLayout(99);
    await screen.rerender(opened(key, wrappedLog(100, { wide: true })));
    await vi.waitFor(() => {
      expect(row(94)?.offsetHeight).toBeGreaterThan(29);
      expect(atEnd(99)).toBe(true);
    });
  });

  it("allows scrolling up after a saved tail row can no longer align with the top", async () => {
    using _style = withWrappedPreviewCss();
    const key = "wrapped log with wrap turned off";
    {
      await using _screen = await render(opened(key, wrappedLog(100)));
      await scrollToEnd();
      await scrollToRow(94);
    }
    await using _screen = await render(opened(key, wrappedLog(100, { wrap: false })));
    const viewport = scroller();
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
    });
    await act(() => {
      viewport.scrollTop -= 3 * 29;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(firstVisibleRow()).toBeLessThan(87));
  });
});

describe("rendered Markdown footnotes across chunks", () => {
  it("renders cross-chunk footnotes with document-wide numbering and one footnotes section", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const paragraphs = Array.from(
      { length: 120 },
      (_, i) =>
        `Paragraph ${i}. ${"Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(2)}`,
    );
    const markdown = [
      "A footnote reference.[^1]",
      "",
      ...paragraphs.slice(0, 35).flatMap((p) => [p, ""]),
      "Second note[^second] and repeat[^1].",
      "",
      ...paragraphs.slice(35).flatMap((p) => [p, ""]),
      "[^1]: The footnote text.",
      "[^second]: The second footnote.",
      "",
      "    - [ ] Footnote task",
    ].join("\n");
    const onTaskListChange = vi.fn();

    const pieces = markdownPieces(markdown, false);
    expect(pieces.length).toBeGreaterThan(1);

    await using screen = await render(
      sized(
        <ChunkedMarkdown
          text={markdown}
          pieces={pieces}
          cwd="/workspace"
          relativePath="footnotes.md"
          threadRef={threadRef}
          workspaceMutationId={null}
          onTaskListChange={onTaskListChange}
        />,
      ),
    );

    const firstRef = await vi.waitFor(() => {
      const link = screen.container.querySelector<HTMLAnchorElement>(
        'a[data-footnote-ref][href="#user-content-fn-1"]',
      );
      expect(link).not.toBeNull();
      return link!;
    });
    expect(firstRef.textContent).toBe("1");
    expect(screen.container.textContent).not.toContain("[^1]");

    // Clicking the footnote ref scrolls to the trailing footnotes section even in a virtualized list.
    firstRef.click();
    await vi.waitFor(() => {
      const sections = screen.container.querySelectorAll("section[data-footnotes]");
      expect(sections.length).toBe(1);
      expect(sections[0]!.textContent).toContain("The footnote text.");
      expect(sections[0]!.textContent).toContain("The second footnote.");
    });

    // A task in a footnote edits its line in the file, not in the section's own text.
    await act(async () =>
      screen.container
        .querySelector<HTMLInputElement>('section[data-footnotes] input[type="checkbox"]')!
        .click(),
    );
    expect(onTaskListChange).toHaveBeenCalledExactlyOnceWith({
      markerOffset: markdown.indexOf("[ ] Footnote task"),
      checked: true,
    });

    // Clicking the backref returns to the first reference (fnref-1) at the top of chunk 0.
    const backref = screen.container.querySelector<HTMLAnchorElement>(
      'section[data-footnotes] a[data-footnote-backref][href="#user-content-fnref-1"]',
    );
    expect(backref).not.toBeNull();
    const scroller = screen.container.querySelector<HTMLElement>(".scrollbar-gutter-both")!;
    expect(scroller.scrollTop).toBeGreaterThan(0);
    backref!.click();
    await vi.waitFor(() => {
      const topRef = screen.container.querySelector<HTMLAnchorElement>(
        'a[data-footnote-ref][id$="fnref-1"]',
      );
      expect(topRef).not.toBeNull();
      expect(topRef!.textContent).toBe("1");
      expect(scroller.scrollTop).toBeLessThan(200);
    });
  });
});

function withPreviewAppCss() {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

function opened(positionKey: string, children: ReactNode) {
  return (
    <PreviewPositionKey value={positionKey}>
      <div style={{ width: 500, height: 400, display: "flex", flexDirection: "column" }}>
        {children}
      </div>
    </PreviewPositionKey>
  );
}

describe("large text scroll position", () => {
  const log = (count: number) => (
    <VirtualTablePreview
      name="app.log"
      count={count}
      columns={1}
      source
      getRows={(page) =>
        Array.from({ length: PREVIEW_PAGE_ROWS }, (_, row) => [
          `entry ${page * PREVIEW_PAGE_ROWS + row + 1}`,
        ])
      }
    />
  );
  const scroller = () =>
    document
      .querySelector<HTMLElement>("[data-preview-row]")
      ?.closest<HTMLElement>(".overflow-auto") ?? expect.unreachable();
  const firstVisibleRow = () => {
    const top = scroller().getBoundingClientRect().top;
    const row = Array.from(scroller().querySelectorAll<HTMLElement>("[data-preview-row]")).find(
      (node) => node.getBoundingClientRect().bottom > top + 1,
    );
    return Number(row?.dataset.previewRow);
  };

  it("returns a reopened log to its line, once that line has streamed in", async () => {
    using _style = withPreviewAppCss();
    let saved: number;
    {
      await using _screen = await render(opened("app.log", log(5000)));
      await vi.waitFor(() => expect(firstVisibleRow()).toBe(0));
      scroller().scrollTop = 1000 * 29;
      scroller().dispatchEvent(new Event("scroll"));
      await vi.waitFor(() => expect(firstVisibleRow()).toBeGreaterThan(900));
      saved = firstVisibleRow();
    }
    {
      await using _screen = await render(opened("other.log", log(5000)));
      await vi.waitFor(() => expect(firstVisibleRow(), "another file opens at the top").toBe(0));
    }
    await using screen = await render(opened("app.log", log(100)));
    await vi.waitFor(() => expect(firstVisibleRow()).toBe(0));
    await screen.rerender(opened("app.log", log(5000)));
    await vi.waitFor(() => expect(firstVisibleRow()).toBe(saved));
  });
});

describe("notebook scroll position", () => {
  const notebook = (
    <NotebookPreview
      notebook={{
        type: "notebook",
        language: "python",
        cells: Array.from({ length: 40 }, (_, index) => ({
          kind: "raw" as const,
          source: Array.from({ length: 8 }, (_, line) => `cell ${index} line ${line}`).join("\n"),
          outputs: [],
        })),
      }}
    />
  );
  const scroller = () =>
    document.querySelector<HTMLElement>("section")?.closest<HTMLElement>(".overflow-auto") ??
    expect.unreachable();
  const readingPosition = () => {
    const top = scroller().getBoundingClientRect().top;
    const cells = Array.from(scroller().querySelectorAll("section"));
    const cell = cells.findIndex((node) => node.getBoundingClientRect().bottom > top);
    return { cell, offset: Math.round(top - cells[cell]!.getBoundingClientRect().top) };
  };

  it("keeps cells shown with Show more when the notebook closes without another scroll", async () => {
    using _style = withPreviewAppCss();
    {
      await using screen = await render(opened("expanded.ipynb", notebook));
      await screen.getByRole("button", { name: /Show more cells/ }).click();
      await vi.waitFor(() => expect(scroller().querySelectorAll("section")).toHaveLength(40));
    }
    await using _screen = await render(opened("expanded.ipynb", notebook));
    await vi.waitFor(() => expect(scroller().querySelectorAll("section")).toHaveLength(40));
  });

  it("returns a reopened notebook to its cell, including cells shown with Show more", async () => {
    using _style = withPreviewAppCss();
    let saved: ReturnType<typeof readingPosition>;
    {
      await using screen = await render(opened("analysis.ipynb", notebook));
      await screen.getByRole("button", { name: /Show more cells/ }).click();
      await vi.waitFor(() => expect(scroller().querySelectorAll("section")).toHaveLength(40));
      scroller().scrollTop = scroller().scrollHeight - scroller().clientHeight - 200;
      scroller().dispatchEvent(new Event("scroll"));
      saved = readingPosition();
      expect(saved.cell, "scrolled into the cells Show more added").toBeGreaterThan(20);
    }
    {
      await using _screen = await render(opened("other.ipynb", notebook));
      await vi.waitFor(() => expect(scroller().querySelectorAll("section")).toHaveLength(20));
      expect(scroller().scrollTop, "another notebook opens at the top").toBe(0);
    }
    await using _screen = await render(opened("analysis.ipynb", notebook));
    await vi.waitFor(() => {
      const position = readingPosition();
      expect(position.cell).toBe(saved.cell);
      expect(Math.abs(position.offset - saved.offset)).toBeLessThanOrEqual(2);
    });
  });
});

it("highlights Jupyter kernel languages while keeping labels and raw cells plain", async () => {
  // Loading a grammar on first use can outlast waitFor on a busy runner.
  await preloadHighlighter({
    themes: Object.values(DEFAULT_THEMES),
    langs: ["rust", "cpp", "csharp", "fsharp", "zsh"],
  });
  for (const [language, source] of [
    ["Rust", 'fn main() { println!("hi"); }'],
    ["C++17", "int main() { return 0; }"],
    ["C#", "class C { int x = 1; }"],
    ["F#", "let answer = 42"],
    ["Bash", 'if [ -n "$HOME" ]; then echo "hi"; fi'],
  ] as const) {
    const cells = (["code", "raw"] as const).map((kind) => ({ kind, source, outputs: [] }));
    const notebook = { type: "notebook" as const, language, cells };
    await using screen = await render(<NotebookPreview notebook={notebook} />);
    expect(screen.getByRole("status").first().element().textContent).toContain(`· ${language}`);
    expect(screen.container.querySelector("section > div")?.textContent).toBe(`${language} · 1`);
    await vi.waitFor(() => {
      const [code, raw] = [...screen.container.querySelectorAll("diffs-container")].map((el) => {
        const spans = el.shadowRoot?.querySelectorAll("[data-line] span") ?? [];
        return new Set(Array.from(spans, (span) => getComputedStyle(span).color)).size;
      });
      expect(code, language).toBeGreaterThan(1);
      expect(raw, `raw:${language}`).toBe(1);
    });
  }
});

it("groups a truncated workspace preview byte count with the app locale", async () => {
  using _settings = setup();
  setLanguagePreference("zh");
  using _locale = { [Symbol.dispose]: () => setLanguagePreference("system") };
  using format = vi.spyOn(Intl, "NumberFormat");
  state.file = {
    relativePath: "flow.mmd",
    contents: "graph TD\n  A --> B\n",
    byteLength: 2_345_678,
    truncated: true,
  };
  await using screen = await render(filePreview("flow.mmd"));
  await expect
    .element(screen.getByText(/预览限制为文件的前 1 MB（共 2,345,678 字节）。/))
    .toBeVisible();
  expect(format).toHaveBeenCalledWith("zh");
});

it("selects only notebook content on Cmd/Ctrl+A", async () => {
  using _style = withPreviewAppCss();
  const baseCells = [
    { kind: "markdown" as const, source: "Quarterly analysis notes.", outputs: [] },
    {
      kind: "code" as const,
      source: "total = 42",
      outputs: [
        {
          kind: "text" as const,
          text: Array.from({ length: 12 }, (_, index) => `Result: ${42 + index}`).join("\n"),
        },
      ],
    },
  ];
  const selectAllKey = isMacPlatform(navigator.platform)
    ? "{Meta>}a{/Meta}"
    : "{Control>}a{/Control}";
  const renderView = (
    cells: typeof baseCells,
    style: { width?: number; height: number } = { height: 240 },
  ) => (
    <>
      <p>Transcript text from the chat thread.</p>
      <button type="button">Before notebook</button>
      <div style={{ display: "flex", flexDirection: "column", ...style }}>
        <NotebookPreview
          notebook={{ type: "notebook", language: "python", cells }}
          sizeBytes={512}
        />
      </div>
    </>
  );
  await using screen = await render(renderView(baseCells));
  const scroller = screen.container
    .querySelector<HTMLElement>("section")!
    .closest<HTMLElement>(".overflow-auto")!;

  const expectNotebookOnlySelection = () => {
    const selection = window.getSelection()?.toString() ?? "";
    expect(selection).toContain("Quarterly analysis notes.");
    expect(selection).toContain("Result: 42");
    expect(selection).not.toContain("Transcript text from the chat thread.");
    expect(selection).not.toContain("Saved outputs only. Code is never executed.");
    expect(selection).not.toContain("cells · python");
    expect(selection).not.toContain("Show more cells");
  };

  // Cmd/Ctrl+A inside a code cell's Find input still selects the search query, not the notebook.
  const firstCodeLine = await vi.waitFor(() => {
    const line = screen.container
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLElement>("[data-line]");
    expect(line?.textContent).toContain("total = 42");
    return line!;
  });
  await userEvent.click(firstCodeLine);
  await userEvent.keyboard(
    isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
  );
  const findInput = await vi.waitFor(() => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    expect(active).toBeInstanceOf(HTMLInputElement);
    return active as HTMLInputElement;
  });
  await userEvent.keyboard("total");
  await userEvent.keyboard(selectAllKey);
  expect(findInput.selectionStart).toBe(0);
  expect(findInput.selectionEnd).toBe("total".length);
  expect(window.getSelection()?.toString() ?? "").not.toContain("Quarterly analysis notes.");
  await userEvent.keyboard("{Escape}");

  await userEvent.click(screen.getByText("Quarterly analysis notes."));
  await userEvent.keyboard(selectAllKey);
  expectNotebookOnlySelection();

  // Clicking blank side gutters or space below the last cell focuses the wrapper, not <body>.
  await screen.rerender(renderView([baseCells[0]!], { width: 1100, height: 420 }));
  const inner = scroller.firstElementChild as HTMLElement;
  const firstCellRect = scroller.querySelector("section")!.getBoundingClientRect();
  const scrollerRect = scroller.getBoundingClientRect();
  expect(firstCellRect.left - scrollerRect.left).toBeGreaterThan(60);
  expect(scrollerRect.bottom - firstCellRect.bottom).toBeGreaterThan(60);
  for (const position of [
    { x: 8, y: Math.round(firstCellRect.top - scrollerRect.top + 16) },
    { x: 200, y: Math.round(scrollerRect.height - 16) },
  ]) {
    screen.getByRole("button", { name: "Before notebook" }).element().focus();
    window.getSelection()?.removeAllRanges();
    await userEvent.click(scroller, { position });
    expect(document.activeElement).toBe(inner);
    await userEvent.keyboard(selectAllKey);
    const selection = window.getSelection()?.toString() ?? "";
    expect(selection).toContain("Quarterly analysis notes.");
    expect(selection).not.toContain("Transcript text from the chat thread.");
    expect(selection).not.toContain("Saved outputs only. Code is never executed.");
  }

  // Show more cells pagination chrome stays excluded from notebook selection.
  await screen.rerender(
    renderView([
      ...baseCells,
      ...Array.from({ length: 19 }, (_, index) => ({
        kind: "markdown" as const,
        source: `Extra cell ${index + 3}.`,
        outputs: [],
      })),
    ]),
  );
  await expect.element(screen.getByRole("button", { name: /Show more cells/ })).toBeInTheDocument();
  await userEvent.click(screen.getByText("Quarterly analysis notes."));
  await userEvent.keyboard(selectAllKey);
  expectNotebookOnlySelection();
});

it("selects only the table, headers included, in a CSV preview", async () => {
  using _settings = setup();
  using _style = withAppCss();
  state.file = {
    relativePath: "cities.csv",
    contents: "name,city\nAda,London\nBob,Paris\n",
    byteLength: 31,
    truncated: false,
  };
  await using screen = await render(
    <>
      <p>Transcript text from the chat thread.</p>
      {sized(filePreview("cities.csv"))}
    </>,
  );
  await userEvent.click(screen.getByText("London"));
  await userEvent.keyboard(
    isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
  );
  const selection = window.getSelection()?.toString() ?? "";
  expect(selection).toContain("city");
  expect(selection).toContain("London");
  expect(selection).not.toContain("Transcript text from the chat thread.");
});

function stubWordDocumentWorker(pages: readonly WordPageSize[], spans: readonly WordSpan[]) {
  const RealWorker = globalThis.Worker;
  class StubWordWorker extends EventTarget {
    private terminated = false;
    onerror: Worker["onerror"] = null;
    onmessage: Worker["onmessage"] = null;
    onmessageerror: Worker["onmessageerror"] = null;

    postMessage(message: { id?: number; method?: string; cancel?: number }) {
      if (this.terminated || typeof message.id !== "number") return;
      const value =
        message.method === "open"
          ? { pages, loading: false }
          : message.method === "text"
            ? spans
            : undefined;
      queueMicrotask(() => {
        if (this.terminated) return;
        this.dispatchEvent(
          new MessageEvent("message", {
            data: { id: message.id, ok: true, value, transferred: [] },
          }),
        );
      });
    }

    terminate() {
      this.terminated = true;
    }
  }

  return stubGlobal(
    "Worker",
    function WorkerStub(scriptURL: string | URL, options?: WorkerOptions) {
      if (String(scriptURL).includes("document.worker")) return new StubWordWorker();
      return new RealWorker(scriptURL, options);
    },
  );
}

describe("Word document preview select all", () => {
  it("selects only the document text, excluding surrounding UI and subheader", async () => {
    using _settings = setup();
    using _style = withAppCss();
    // Stub only the ~30 MB Word WASM worker so the test stays fast while exercising the real
    // OpenXmlOfficeViewer, WordDocument, OfficePages, and WordTextLayer DOM.
    using _worker = stubWordDocumentWorker(
      [{ width: 612, height: 792, background: "#fff" }],
      [
        {
          text: "Quarterly Engineering Brief",
          left: 0.1,
          top: 0.1,
          size: 0.03,
          transform: "scaleX(1)",
          dir: "ltr",
          link: undefined,
          title: undefined,
          after: "br",
        },
        {
          text: "Throughput improved after worker migration.",
          left: 0.1,
          top: 0.15,
          size: 0.02,
          transform: "scaleX(1)",
          dir: "ltr",
          link: undefined,
          title: undefined,
          after: undefined,
        },
      ],
    );
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const bytes = await new JSZip()
      .file(
        "[Content_Types].xml",
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      )
      .file(
        "_rels/.rels",
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      )
      .file("word/document.xml", `<w:document ${ns}><w:body/></w:document>`)
      .generateAsync({ type: "arraybuffer" });
    const realFetch = globalThis.fetch;
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        new URL(String(input), location.href).pathname === "/assets/report.docx"
          ? Promise.resolve(new Response(bytes))
          : realFetch(input, init),
      );
    await using screen = await render(
      <>
        <p>Transcript text from the chat thread.</p>
        {sized(<OpenXmlOfficeViewer src="/assets/report.docx" name="report.docx" kind="docx" />)}
      </>,
    );
    await expect.element(screen.getByText("1 pages · Fit to width")).toBeVisible();
    await expect.element(screen.getByText("Quarterly Engineering Brief")).toBeVisible();

    await userEvent.click(screen.getByText("Quarterly Engineering Brief"));
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
    );
    const selection = window.getSelection()?.toString() ?? "";
    expect(selection).toContain("Quarterly Engineering Brief");
    expect(selection).toContain("Throughput improved after worker migration.");
    expect(selection).not.toContain("Transcript text from the chat thread.");
    expect(selection).not.toContain("Fit to width");
  });
});

describe("PowerPoint preview select all", () => {
  it("selects only the slides and speaker notes, excluding surrounding UI and subheader", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const RealWorker = globalThis.Worker;
    class StubSlideWorker extends EventTarget {
      postMessage(message: { id?: number; method?: string }) {
        if (typeof message.id !== "number") return;
        const value =
          message.method === "open"
            ? [{ width: 960, height: 540, hidden: false, notes: "Mention the hiring plan." }]
            : { kind: "cancelled" };
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent("message", {
              data: { id: message.id, ok: true, value, transferred: [] },
            }),
          ),
        );
      }
      terminate() {}
    }
    using _worker = stubGlobal(
      "Worker",
      function WorkerStub(scriptURL: string | URL, options?: WorkerOptions) {
        if (String(scriptURL).includes("presentation.worker")) return new StubSlideWorker();
        return new RealWorker(scriptURL, options);
      },
    );
    const noop = () => {};
    await using screen = await render(
      <>
        <p>Transcript text from the chat thread.</p>
        {sized(<Presentation bytes={new ArrayBuffer(8)} onDetails={noop} onError={noop} />)}
      </>,
    );
    await expect.element(screen.getByText("Mention the hiring plan.")).toBeVisible();

    await userEvent.click(screen.getByText("Mention the hiring plan."));
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
    );
    const selection = window.getSelection()?.toString() ?? "";
    window.getSelection()?.removeAllRanges();
    expect(selection).toContain("Mention the hiring plan.");
    expect(selection).not.toContain("Transcript text from the chat thread.");
    expect(selection).not.toContain("Slide 1 of 1");
  });
});

it("selects only the table, headers included, in archive and SQLite previews", async () => {
  using _style = withAppCss();
  const selectAll = isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}";
  const archiveSrc = URL.createObjectURL(
    new Blob([
      await new JSZip().file("readme.txt", "hello").generateAsync({ type: "arraybuffer" }),
    ]),
  );
  const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([
    import("sql.js"),
    import("sql.js/dist/sql-wasm.wasm?url"),
  ]);
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  const database = new SQL.Database();
  database.run(
    "CREATE TABLE products (name TEXT, price INTEGER); INSERT INTO products VALUES ('Widget Alpha', 29)",
  );
  const sqliteSrc = URL.createObjectURL(new Blob([new Uint8Array(database.export())]));
  database.close();
  try {
    {
      await using screen = await render(
        <>
          <p>Transcript text from the chat thread.</p>
          {sized(<BinaryViewer src={archiveSrc} name="bundle.zip" kind="archive" />)}
        </>,
      );
      await expect.element(screen.getByText("readme.txt")).toBeVisible();
      await userEvent.click(screen.getByText("1 KB"));
      await userEvent.keyboard(selectAll);
      const selection = window.getSelection()?.toString() ?? "";
      expect(selection).toContain("Name");
      expect(selection).toContain("readme.txt");
      expect(selection).not.toContain("Archive contents");
      expect(selection).not.toContain("Transcript text from the chat thread.");
    }

    {
      await using screen = await render(
        <>
          <p>Transcript text from the chat thread.</p>
          {sized(<BinaryViewer src={sqliteSrc} name="catalog.sqlite" kind="sqlite" />)}
        </>,
      );
      await expect.element(screen.getByText("Widget Alpha")).toBeVisible();
      await userEvent.click(screen.getByText("Widget Alpha"));
      await userEvent.keyboard(selectAll);
      const selection = window.getSelection()?.toString() ?? "";
      expect(selection).toContain("price");
      expect(selection).toContain("Widget Alpha");
      expect(selection).not.toContain("Read-only.");
      expect(selection).not.toContain("Transcript text from the chat thread.");

      window.getSelection()?.removeAllRanges();
      const scroller = screen
        .getByRole("table", { name: "catalog.sqlite: products" })
        .element().parentElement;
      await act(() =>
        screen.container.querySelector<HTMLButtonElement>('[aria-label="Next rows"]')!.focus(),
      );
      await userEvent.tab();
      expect(document.activeElement).toBe(scroller);
      await userEvent.keyboard(selectAll);
      const tabSelection = window.getSelection()?.toString() ?? "";
      expect(tabSelection).toContain("price");
      expect(tabSelection).toContain("Widget Alpha");
      expect(tabSelection).not.toContain("Read-only.");
      expect(tabSelection).not.toContain("Transcript text from the chat thread.");
    }
  } finally {
    URL.revokeObjectURL(archiveSrc);
    URL.revokeObjectURL(sqliteSrc);
  }
});

it("reports a denied clipboard write for a CSV past the 1 MB preview", async () => {
  using _settings = setup();
  const csv = "Event,Status\nEvent 1,done\nEvent 2,done\n";
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(url) };
  state.file = {
    relativePath: "events.csv",
    contents: "Event,Status\n",
    byteLength: 1_200_000,
    truncated: true,
  };
  // The fragment keeps the panel's appended revision query out of the blob URL.
  state.assetUrl = { _tag: "Success", url: `${url}#`, expiresAt: Number.MAX_SAFE_INTEGER };
  await using screen = await render(
    <ToastProvider timeout={0}>{sized(filePreview("events.csv"))}</ToastProvider>,
  );
  using write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValue(new DOMException("Write permission denied.", "NotAllowedError"));
  // A cold large-text worker can take longer than the default wait to index on CI.
  await expect.element(screen.getByText(/2 rows · 2 columns ·/), { timeout: 10_000 }).toBeVisible();

  await screen.getByRole("button", { name: "Copy contents" }).click();
  await expect.element(page.getByText("Could not copy file")).toBeVisible();
  expect(write).toHaveBeenCalledWith(csv);
  expect(screen.getByRole("button", { name: "Copied" }).query()).toBeNull();
});

it.each([
  { label: "a file", truncated: false },
  { label: "a file past the 1 MB preview", truncated: true },
])("does not carry the copied indicator from $label to another file", async ({ truncated }) => {
  using _settings = setup();
  const show = (name: string) => {
    state.file = {
      relativePath: `${name}.txt`,
      contents: `${name}\n`,
      byteLength: truncated ? 1_200_000 : name.length + 1,
      truncated,
    };
    state.assetUrl = {
      _tag: "Success",
      url: `/assets/${name}.txt`,
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    return filePreview(`${name}.txt`);
  };
  const realFetch = globalThis.fetch;
  using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const name = /^\/assets\/(\w+)\.txt$/.exec(new URL(String(input), location.href).pathname);
    return name ? Promise.resolve(new Response(`${name[1]} body\n`)) : realFetch(input, init);
  });
  await using screen = await render(show("alpha"));
  using _write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  if (truncated) await expect.element(screen.getByText("alpha body")).toBeVisible();

  await screen.getByRole("button", { name: "Copy contents" }).click();
  await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();

  await screen.rerender(show("beta"));
  // Check before any wait: polling or loading can outlast useCopyToClipboard's 2s reset timer.
  expect(screen.getByRole("button", { name: "Copied" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Copy contents" }).query()).not.toBeNull();
  if (truncated) await expect.element(screen.getByText("beta body")).toBeVisible();
});

it("drops a comment draft whose line a reload from disk removed, so lines can be commented again", async () => {
  using _settings = setup();
  await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
  const file = (contents: string) => {
    state.file = {
      relativePath: "server.ts",
      contents,
      byteLength: contents.length,
      truncated: false,
    };
    return filePreview("server.ts");
  };
  const lineNumber = (line: number) =>
    [...document.querySelectorAll("*")]
      .map((element) =>
        element.shadowRoot?.querySelector<HTMLElement>(`[data-column-number="${line}"]`),
      )
      .find((cell) => cell != null);

  await using screen = await render(file("const a = 1;\nconst b = 2;\nconst c = 3;\n"));
  await vi.waitFor(() => expect(lineNumber(3)).toBeDefined());
  await userEvent.click(lineNumber(3)!);
  await screen.getByRole("textbox", { name: "Comment on lines L3" }).fill("Unsent note");

  await screen.rerender(file("const a = 1;\n"));
  await vi.waitFor(() => expect(lineNumber(3)).toBeUndefined());
  await userEvent.click(lineNumber(1)!);
  await expect
    .element(screen.getByRole("textbox", { name: "Comment on lines L1" }))
    .toBeInTheDocument();
});

it("keeps a pending comment's quoted code when a disk reload arrives before the next edit", async () => {
  using _settings = setup();
  await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
  const thread = { environmentId, threadId: ThreadId.make("pending-comment-reload") };
  const original = "const one = 1;\nconst two = 2;\nconst three = 3;\n";
  const show = (contents: string) => {
    state.file = {
      relativePath: "src/stale.ts",
      contents,
      byteLength: contents.length,
      truncated: false,
    };
    return (
      <div style={{ height: 500, width: 800, display: "flex", flexDirection: "column" }}>
        {filePreview("src/stale.ts", null, thread)}
      </div>
    );
  };
  await using screen = await render(show(original));
  const reviewComment = () =>
    useComposerDraftStore.getState().getComposerDraft(thread)?.reviewComments[0];
  const typeOnLine = async (line: number, key: string, loaded: string) => {
    const editor = await vi.waitFor(() => {
      const content = screen.container
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector<HTMLElement>('[data-content][contenteditable="true"]');
      expect(content?.textContent).toContain(loaded);
      return content!;
    });
    await userEvent.click(editor.querySelector<HTMLElement>(`[data-line="${line}"]`)!);
    await userEvent.keyboard(key);
    await vi.waitFor(() => expect(state.optimistic?.contents).toContain(key));
  };
  const lineTwo = await vi.waitFor(() => {
    const cell = screen.container
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLElement>('[data-column-number="2"]');
    expect(cell).toBeTruthy();
    return cell!;
  });
  await userEvent.click(lineTwo);
  await screen.getByRole("textbox", { name: "Comment on lines L2" }).fill("Rename this");
  await userEvent.click(screen.getByRole("button", { name: "Comment", exact: true }));

  // The composer is empty from sending until the send fails; the file changes meanwhile.
  const sent = await vi.waitFor(() => {
    expect(reviewComment()).toBeDefined();
    return reviewComment()!;
  });
  useComposerDraftStore.getState().removeReviewComment(thread, sent.id);
  await screen.rerender(show(original.replace("one", "uno")));
  await typeOnLine(2, "Q", "uno");
  useComposerDraftStore.getState().addReviewComment(thread, sent);
  await typeOnLine(3, "Z", "uno");
  const quoted = state.optimistic!.contents.split("\n")[1]!;
  expect(quoted).toContain("Q");
  expect(reviewComment()?.diff).toBe(quoted);
  state.optimistic = null;

  expect(reviewComment()?.diff).toBe(quoted);
  expect(reviewComment()?.startIndex).toBe(1);
});

it("saves every file selected in the explorer and carries on past one that fails", async () => {
  using _settings = setup();
  localStorage.setItem("t3code.fileExplorerOpen", "true");
  state.file = { relativePath: "a.txt", contents: "a\n", byteLength: 2, truncated: false };
  await using screen = await render(filePreview("a.txt"));
  const realFetch = globalThis.fetch;
  using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (!url.startsWith("http://environment.test/api/assets/")) return realFetch(input, init);
    return url.endsWith("/a.txt") ? new Response(null, { status: 404 }) : new Response("x");
  });
  const saved: string[] = [];
  using _click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });

  await expect.element(screen.getByRole("button", { name: "Save file" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Select three files" }));
  const save = screen.getByRole("button", { name: "Save 3 files" });
  await userEvent.dblClick(save);
  await vi.waitFor(() => expect(saved).toContain("c.txt"));
  await expect.element(save).not.toHaveAttribute("aria-disabled");
  // The second click lands while the first batch is still saving.
  expect(saved).toEqual(["b.txt", "c.txt"]);
});
