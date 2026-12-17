import {
  applyTerminalAttachStreamEvent,
  EMPTY_TERMINAL_SESSION_STATE,
} from "@t3tools/client-runtime/state/terminal";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  EnvironmentId,
  TerminalProcessChangedError,
  type ResolvedKeybindingsConfig,
  ThreadId,
  type ScopedThreadRef,
  type FilesystemEntryMetadata,
} from "@t3tools/contracts";
import { Cause } from "effect";
import { compileResolvedKeybindingsConfig, DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { Atom, AsyncResult } from "effect/reactivity";
import type { GhosttyTerminalSurfaceOptions } from "~/terminal/ghostty/surface";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { extractTerminalLinks } from "../terminal-links";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../test/render";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";

const fixture = vi.hoisted(() => ({
  statusByThreadId: new Map<string, "starting" | "running" | "exited">(),
  pendingSurfaces: [] as Array<() => void>,
  surfaceOptions: [] as GhosttyTerminalSurfaceOptions[],
  surfaceMounts: [] as HTMLElement[],
  reportedSize: null as { cols: number; rows: number } | null,
  resizeCommand: {},
  writes: [] as string[],
  resetSessions: () => {},
  runWrite: (_input: { readonly data?: string; readonly expectedPid?: number }) =>
    Promise.resolve<{ readonly _tag: "Success" } | AsyncResult.Failure<unknown, unknown>>({
      _tag: "Success",
    }),
  runResize: (_input: unknown): Promise<AsyncResult.AsyncResult<unknown, unknown>> =>
    Promise.resolve(AsyncResult.success(undefined)),
  setSession: (
    _thread: ScopedThreadRef,
    _status: "closed" | "starting" | "running",
    _version: number,
    _generation?: number,
  ) => {},
  sessionEvent: (
    _thread: ScopedThreadRef,
    _type: "snapshot" | "restarted" | "closed",
    _pid = 123,
  ) => {},
  deniedScopes: new Set<string>(),
  metadataRequests: [] as string[],
  metadata: new Map<
    string,
    Atom.Writable<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>
  >(),
  attachedTerminalIds: new Set<string>(),
  pressedKeys: [] as unknown[],
  emitFocusInput: false,
  compact: false,
  coarsePointer: false,
}));

// Every other surface method is a no-op; `then` stays undefined so awaiting the surface resolves to it.
const fakeSurface: object = new Proxy(
  {
    input: document.createElement("textarea"),
    pressKey: (press: unknown) => fixture.pressedKeys.push(press),
    focus: () => {
      if (fixture.emitFocusInput) fixture.surfaceOptions.at(-1)!.onData("\u001b[I");
    },
    // The real surface re-reports its measured grid.
    resendSize: () => {
      const size = fixture.reportedSize;
      if (size) fixture.surfaceOptions.at(-1)!.onResize(size.cols, size.rows);
    },
  },
  {
    get: (target, key) =>
      key === "then" ? undefined : key in target ? Reflect.get(target, key) : () => undefined,
  },
);
vi.mock("~/terminal/ghostty/surface", () => ({
  GhosttyTerminalSurface: {
    create: (mount: HTMLElement, options: GhosttyTerminalSurfaceOptions) =>
      new Promise((resolve) => {
        fixture.surfaceOptions.push(options);
        fixture.surfaceMounts.push(mount);
        fixture.pendingSurfaces.push(() => resolve(fakeSurface));
      }),
  },
}));
vi.mock("../hooks/useMediaQuery", () => ({
  useMediaQuery: (query: unknown) =>
    query === "max-sm" ? fixture.compact : typeof query === "object" && fixture.coarsePointer,
}));
vi.mock("../state/terminalSessions", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const makeSession = (threadId: ThreadId) =>
    Atom.make<typeof EMPTY_TERMINAL_SESSION_STATE>({
      ...EMPTY_TERMINAL_SESSION_STATE,
      status: fixture.statusByThreadId.get(threadId) ?? "closed",
      version: 1,
    });
  let sessions = new Map<string, ReturnType<typeof makeSession>>();
  const session = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const key = JSON.stringify([environmentId, threadId]);
    const atom = sessions.get(key) ?? makeSession(threadId);
    sessions.set(key, atom);
    return atom;
  };
  fixture.resetSessions = () => {
    sessions = new Map();
  };
  fixture.setSession = (thread, status, version, generation) => {
    appAtomRegistry.set(session(thread.environmentId, thread.threadId), {
      ...EMPTY_TERMINAL_SESSION_STATE,
      status,
      pid: status === "running" ? 123 : null,
      supportsConditionalWrites: true,
      version,
      ...(generation === undefined
        ? {}
        : { output: { ...EMPTY_TERMINAL_SESSION_STATE.output, generation } }),
    });
  };
  fixture.sessionEvent = (thread, type, pid = 123) => {
    const atom = session(thread.environmentId, thread.threadId);
    const current = appAtomRegistry.get(atom);
    appAtomRegistry.set(atom, {
      ...current,
      ...applyTerminalAttachStreamEvent(current, {
        threadId: thread.threadId,
        terminalId: "term-1",
        ...(type === "closed"
          ? { type }
          : {
              type,
              snapshot: {
                threadId: thread.threadId,
                terminalId: "term-1",
                cwd: "/repo",
                worktreePath: null,
                status: "running",
                pid,
                supportsConditionalWrites: true,
                history: "",
                exitCode: null,
                exitSignal: null,
                label: "Terminal 1",
                updatedAt: "2026-11-15T00:00:00.000Z",
              },
            }),
      }),
    });
  };
  return {
    attachedTerminalSessionAtom: (
      environmentId: EnvironmentId,
      terminal: { threadId: ThreadId; terminalId: string },
    ) => {
      fixture.attachedTerminalIds.add(terminal.terminalId);
      return session(environmentId, terminal.threadId);
    },
  };
});
vi.mock("../state/session", () => ({
  useEnvironmentScope: (_environmentId: EnvironmentId, scope: string) =>
    !fixture.deniedScopes.has(scope),
  readEnvironmentScope: (_environmentId: EnvironmentId, scope: string) =>
    !fixture.deniedScopes.has(scope),
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand:
    (command: object) =>
    async (args: { input: { threadId: string; data?: string; expectedPid?: number } }) => {
      if (command === fixture.resizeCommand) return fixture.runResize(args);
      if (args.input.data !== undefined) {
        fixture.writes.push(args.input.data);
        return fixture.runWrite(args.input);
      }
      return { _tag: "Success" };
    },
}));
// The commands are replaced above; importing their runtime would connect a client.
vi.mock("../state/server", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const config = Atom.make(null);
  return { serverEnvironment: { configValueAtom: () => config } };
});
vi.mock("../state/terminal", () => ({
  terminalEnvironment: { write: {}, resize: fixture.resizeCommand },
}));
vi.mock("../state/preview", () => ({ previewEnvironment: { open: {} } }));
vi.mock("../state/projects", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return {
    projectEnvironment: {
      fileMetadata: ({
        environmentId,
        input,
      }: {
        environmentId: string;
        input: { path: string };
      }) => {
        const key = JSON.stringify([environmentId, input.path]);
        fixture.metadataRequests.push(key);
        let atom = fixture.metadata.get(key);
        if (!atom) {
          atom = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
            AsyncResult.success(null),
          );
          fixture.metadata.set(key, atom);
        }
        return atom;
      },
    },
  };
});
vi.mock("../editorPreferences", () => ({ useOpenInPreferredEditor: () => () => {} }));
vi.mock("./preview/openTerminalLinkInPreview", () => ({ openTerminalLinkInPreview: () => {} }));
vi.mock("~/localApi", () => ({ readLocalApi: () => null }));
vi.mock("../hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@t3tools/contracts/settings");
  return {
    useClientSettings: <T,>(select: (settings: typeof DEFAULT_CLIENT_SETTINGS) => T) =>
      select(DEFAULT_CLIENT_SETTINGS),
  };
});

function Drawer(props: {
  keybindings?: ResolvedKeybindingsConfig;
  threadRef: ScopedThreadRef;
  cwd?: string;
  onCloseTerminal: (terminalId: string, threadRef?: ScopedThreadRef) => void;
  onHideTerminal?: () => void;
}) {
  return (
    <ThreadTerminalDrawer
      threadRef={props.threadRef}
      threadId={props.threadRef.threadId}
      cwd={props.cwd ?? "/repo"}
      {...(props.onHideTerminal
        ? { onHideTerminal: props.onHideTerminal, toggleShortcutLabel: "Ctrl+J" }
        : {})}
      height={240}
      terminalIds={["term-1"]}
      activeTerminalId="term-1"
      terminalGroups={[{ id: "group-1", terminalIds: ["term-1"] }]}
      activeTerminalGroupId="group-1"
      onSplitTerminal={() => {}}
      onSplitTerminalVertical={() => {}}
      onNewTerminal={() => {}}
      onActiveTerminalChange={() => {}}
      onCloseTerminal={props.onCloseTerminal}
      onHeightChange={() => {}}
      onAddTerminalContext={() => {}}
      keybindings={props.keybindings ?? []}
    />
  );
}

function setup(originalStatus: "starting" | "running" | "exited" = "exited") {
  fixture.resetSessions();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  useTerminalUiStateStore.setState(useTerminalUiStateStore.getInitialState());
  const original: ScopedThreadRef = {
    environmentId: EnvironmentId.make("environment-a"),
    threadId: ThreadId.make("thread-a"),
  };
  const other: ScopedThreadRef = {
    environmentId: EnvironmentId.make("environment-b"),
    threadId: ThreadId.make("thread-b"),
  };
  fixture.statusByThreadId = new Map([
    [original.threadId, originalStatus],
    [other.threadId, "running"],
  ]);
  fixture.pendingSurfaces = [];
  fixture.surfaceOptions = [];
  fixture.surfaceMounts = [];
  fixture.reportedSize = null;
  fixture.writes = [];
  fixture.runWrite = async () => ({ _tag: "Success" });
  fixture.runResize = () => Promise.resolve(AsyncResult.success(undefined));
  fixture.deniedScopes.clear();
  fixture.metadataRequests = [];
  fixture.metadata.clear();
  fixture.attachedTerminalIds = new Set();
  fixture.pressedKeys = [];
  fixture.emitFocusInput = false;
  fixture.compact = false;
  fixture.coarsePointer = false;
  return { original, other };
}

it("hands thread navigation shortcuts from a focused terminal back to the app", async () => {
  const { other: threadRef } = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  useRightPanelStore.getState().openBrowser(threadRef, null);
  await using _screen = await render(
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      keybindings={compileResolvedKeybindingsConfig([
        ...DEFAULT_KEYBINDINGS,
        { key: "ctrl+r", command: "thread.next", when: "!previewOpen" },
        { key: "ctrl+g", command: "thread.previous", when: "terminalOpen" },
      ])}
    />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const terminalHandles = (key: string, code: string, shiftKey = true) =>
    fixture.surfaceOptions
      .at(-1)!
      .beforeKey(new KeyboardEvent("keydown", { key, code, ctrlKey: true, shiftKey }));

  expect([terminalHandles("{", "BracketLeft"), terminalHandles("}", "BracketRight")]).toEqual([
    false,
    false,
  ]);
  expect(terminalHandles("C", "KeyC")).toBe(true);
  expect([terminalHandles("r", "KeyR", false), terminalHandles("g", "KeyG", false)]).toEqual([
    true,
    true,
  ]);
});

it("accepts focus reports when a terminal finishes loading while focused", async () => {
  const { other: threadRef } = setup();
  fixture.emitFocusInput = true;
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  const mount = fixture.surfaceMounts.at(-1)!;
  mount.focus();
  expect(mount.ownerDocument.activeElement).toBe(mount);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await vi.waitFor(() => expect(fixture.writes).toContain("\u001b[I"));
});

function SplitDrawer(props: {
  threadRef: ScopedThreadRef;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string, threadRef?: ScopedThreadRef) => void;
  onHideTerminal?: () => void;
}) {
  return (
    <ThreadTerminalDrawer
      threadRef={props.threadRef}
      threadId={props.threadRef.threadId}
      cwd="/repo"
      {...(props.onHideTerminal ? { onHideTerminal: props.onHideTerminal } : {})}
      height={240}
      terminalIds={["term-1", "term-2"]}
      activeTerminalId="term-2"
      terminalGroups={[{ id: "group-1", terminalIds: ["term-1", "term-2"] }]}
      activeTerminalGroupId="group-1"
      onSplitTerminal={() => {}}
      onSplitTerminalVertical={() => {}}
      onNewTerminal={() => {}}
      onActiveTerminalChange={props.onActiveTerminalChange}
      onCloseTerminal={props.onCloseTerminal}
      onHeightChange={() => {}}
      onAddTerminalContext={() => {}}
      keybindings={[]}
    />
  );
}

it("switches terminals from the padding of a sidebar tab", async () => {
  const { other } = setup();
  const activate = vi.fn();
  const close = vi.fn();
  await using screen = await render(
    <SplitDrawer threadRef={other} onActiveTerminalChange={activate} onCloseTerminal={close} />,
  );
  const tab = screen
    .getByRole("button", { name: "Terminal 1", exact: true })
    .element().parentElement;
  if (!tab) throw new Error("Terminal tab is missing");
  const { width, height } = tab.getBoundingClientRect();
  await userEvent.click(tab, { position: { x: width - 3, y: height / 2 } });
  await userEvent.click(tab, { position: { x: width / 2, y: 1 } });
  expect(activate.mock.calls).toEqual([["term-1"], ["term-1"]]);
  expect(close).not.toHaveBeenCalled();
});

it("activates a split pane whose running app stops pointer events for mouse reporting", async () => {
  const { original } = setup();
  const onActiveTerminalChange = vi.fn();
  await using _screen = await render(
    <SplitDrawer
      threadRef={original}
      onCloseTerminal={() => {}}
      onActiveTerminalChange={onActiveTerminalChange}
    />,
  );
  expect(fixture.surfaceMounts).toHaveLength(2);
  for (const mount of fixture.surfaceMounts) {
    mount.addEventListener("pointerdown", (event) => event.stopPropagation());
    await act(() =>
      mount.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })),
    );
  }
  expect(onActiveTerminalChange.mock.calls).toEqual([["term-1"]]);
});

it("closes an exited terminal on its own thread after navigating to one reusing its ID", async () => {
  const { original, other } = setup();
  const onCloseTerminal = vi.fn();
  await using screen = await render(
    <Drawer threadRef={original} onCloseTerminal={onCloseTerminal} />,
  );
  using _timers = fakeTimers();
  // The exit is seen once the surface loads, and its close waits for the next task.
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await screen.rerender(<Drawer threadRef={other} onCloseTerminal={onCloseTerminal} />);
  await act(async () => {
    vi.runOnlyPendingTimers();
  });
  expect(onCloseTerminal.mock.calls).toEqual([["term-1", original]]);
});

it("closes a terminal that another client closed while its surface was loading", async () => {
  const { original } = setup("running");
  const onCloseTerminal = vi.fn();
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Drawer threadRef={original} onCloseTerminal={onCloseTerminal} />
    </AppAtomRegistryProvider>,
  );
  using _timers = fakeTimers();
  await act(() => fixture.sessionEvent(original, "closed"));
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await act(async () => {
    vi.runOnlyPendingTimers();
  });
  expect(onCloseTerminal.mock.calls).toEqual([["term-1", original]]);
});

it("shows one terminal with tabs on phones and sends touch keys to it without taking focus", async () => {
  const { other } = setup();
  fixture.compact = true;
  fixture.coarsePointer = true;
  const onActiveTerminalChange = vi.fn();
  const onCloseTerminal = vi.fn();
  await using screen = await render(
    <SplitDrawer
      threadRef={other}
      onActiveTerminalChange={onActiveTerminalChange}
      onCloseTerminal={onCloseTerminal}
    />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  expect(fixture.pendingSurfaces).toHaveLength(0);
  expect([...fixture.attachedTerminalIds]).toEqual(["term-2"]);
  expect(screen.container.querySelector('[aria-label^="Split Terminal"]')).toBeNull();
  await expect
    .element(screen.getByRole("button", { name: "Terminal 2" }))
    .toHaveAttribute("aria-current", "true");

  const interrupt = screen.getByRole("button", { name: "Send Ctrl+C" });
  const pointerDown = new PointerEvent("pointerdown", { bubbles: true, cancelable: true });
  interrupt.element().dispatchEvent(pointerDown);
  expect(pointerDown.defaultPrevented).toBe(true);
  await interrupt.click();
  expect(fixture.pressedKeys).toEqual([{ key: "c", code: "KeyC", ctrlKey: true }]);

  await screen.getByRole("button", { name: "Terminal 1" }).click();
  expect(onActiveTerminalChange).toHaveBeenCalledWith("term-1");
  await screen.getByRole("button", { name: "Close terminal" }).click();
  await vi.waitFor(() => expect(onCloseTerminal).toHaveBeenCalledWith("term-2", other));
});

it("keeps split panes, the floating actions and no touch keys on desktop", async () => {
  const { other } = setup();
  await using screen = await render(
    <SplitDrawer threadRef={other} onActiveTerminalChange={() => {}} onCloseTerminal={() => {}} />,
  );
  expect(fixture.pendingSurfaces).toHaveLength(2);
  expect([...fixture.attachedTerminalIds].toSorted()).toEqual(["term-1", "term-2"]);
  expect(screen.container.querySelectorAll('[aria-label^="Split Terminal"]')).toHaveLength(2);
  expect(screen.container.querySelector("[data-terminal-touch-keys]")).toBeNull();
});

it("hands terminal shortcuts to the app only when their drawer condition holds", async () => {
  const { other: threadRef } = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await using _screen = await render(
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      keybindings={compileResolvedKeybindingsConfig([
        ...DEFAULT_KEYBINDINGS,
        { key: "ctrl+r", command: "terminal.new", when: "terminalOpen" },
        { key: "ctrl+g", command: "terminal.split", when: "terminalOpen" },
        { key: "ctrl+y", command: "terminal.new", when: "!terminalOpen" },
        { key: "ctrl+u", command: "terminal.toggle", when: "!previewOpen" },
        { key: "ctrl+b", command: "terminal.new", when: "!terminalOpen && !rightPanelOpen" },
      ])}
    />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const terminalHandles = (key: string) =>
    fixture.surfaceOptions
      .at(-1)!
      .beforeKey(
        new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, ctrlKey: true }),
      );

  // The drawer is closed, as when this terminal lives in the right panel.
  expect(["r", "g", "y"].map(terminalHandles)).toEqual([true, true, false]);
  useTerminalUiStateStore.getState().setTerminalOpen(threadRef, true);
  expect(["r", "g", "y"].map(terminalHandles)).toEqual([false, false, true]);
  // The app rejects these with the preview open in the right panel, so the shell keeps them.
  useTerminalUiStateStore.getState().setTerminalOpen(threadRef, false);
  expect(["u", "b"].map(terminalHandles)).toEqual([false, false]);
  useRightPanelStore.getState().openBrowser(threadRef, null);
  expect(["u", "b"].map(terminalHandles)).toEqual([true, true]);
});

it("refocuses and selects the find query when the find shortcut is pressed inside the find bar", async () => {
  const { other: threadRef } = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const findShortcut = () =>
    new KeyboardEvent("keydown", {
      key: "F",
      code: "KeyF",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
  await act(async () => {
    fixture.surfaceOptions.at(-1)!.beforeKey(findShortcut());
  });
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in terminal"]')!;
  await userEvent.type(input, "needle");
  const next = document.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!;
  next.focus();

  const event = findShortcut();
  await act(async () => {
    next.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(input);
  expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["needle", 0, 6]);
});

it("only activates terminal paths confirmed to exist on their environment", async () => {
  const { other: threadRef } = setup();
  const key = (path: string) => JSON.stringify([threadRef.environmentId, path]);
  const pending = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
    AsyncResult.initial(),
  );
  fixture.metadata.set(key("/repo/src/main.ts"), pending);
  fixture.metadata.set(
    key("/repo/src/…notes.ts"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  fixture.metadata.set(
    key("/repo/src"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "directory" }),
    ),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Drawer threadRef={threadRef} onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const canActivate = (text: string) => fixture.surfaceOptions.at(-1)!.canActivateLink!(text);
  const validate = (text: string) => fixture.surfaceOptions.at(-1)!.validateLink!(text);
  const hover = (text: string | null, ...fallbacks: string[]) =>
    act(() => fixture.surfaceOptions.at(-1)!.onLinkHover!(text, ...fallbacks));

  expect(canActivate("https://example.com")).toBe(true);
  for (const branch of ["t3/fix-html-image-details", "t3/fix-html-…mage-details"]) {
    const candidates = extractTerminalLinks(branch);
    expect(candidates.length).toBeGreaterThan(0);
    for (const candidate of candidates) {
      expect(canActivate(candidate.text)).toBe(false);
      await hover(candidate.text);
      expect(canActivate(candidate.text)).toBe(false);
      expect(await validate(candidate.text)).toBe(false);
    }
  }
  const pressedValidation = validate("src/main.ts:12:7");
  await hover("src/main.ts:12:7");
  expect(canActivate("src/main.ts:12:7")).toBe(false);
  await act(async () => {
    appAtomRegistry.set(pending, AsyncResult.success({ kind: "file" }));
  });
  expect(canActivate("src/main.ts:12:7")).toBe(true);
  expect(await pressedValidation).toBe(true);
  expect(canActivate("missing/file.ts")).toBe(false);
  await hover("missing/file.ts");
  expect(canActivate("missing/file.ts")).toBe(false);
  for (const path of ["/repo/src/…notes.ts", "/repo/src"]) {
    await hover(path);
    expect(canActivate(path)).toBe(true);
  }
  const grepHit = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
    AsyncResult.initial(),
  );
  fixture.metadata.set(key("/repo/src/a.js:1:function"), grepHit);
  fixture.metadata.set(
    key("/repo/src/a.js"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  const diagnostic = "Bad config, ./src/a.js:1:function";
  const outer = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
    AsyncResult.success(null),
  );
  fixture.metadata.set(key(`/repo/${diagnostic}`), outer);
  await hover(diagnostic, "./src/a.js:1:function", "./src/a.js:1");
  expect(canActivate("./src/a.js:1")).toBe(false);
  await act(async () => {
    appAtomRegistry.set(grepHit, AsyncResult.success(null));
  });
  expect(canActivate(diagnostic)).toBe(false);
  expect(canActivate("./src/a.js:1:function")).toBe(false);
  expect(canActivate("./src/a.js:1")).toBe(true);
  await act(async () => {
    appAtomRegistry.set(outer, AsyncResult.success({ kind: "file" }));
  });
  expect(canActivate(diagnostic)).toBe(true);
  expect(canActivate("./src/a.js:1:function")).toBe(false);
  expect(canActivate("./src/a.js:1")).toBe(false);
  await act(async () => {
    appAtomRegistry.set(grepHit, AsyncResult.initial());
  });
  await hover("./src/a.js:1:function", "./src/a.js:1");
  expect(canActivate("./src/a.js:1")).toBe(false);
  await act(async () => {
    appAtomRegistry.set(grepHit, AsyncResult.success(null));
  });
  expect(canActivate("./src/a.js:1:function")).toBe(false);
  expect(canActivate("./src/a.js:1")).toBe(true);
  fixture.metadata.set(
    key("/repo/src:1:22:DD"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "directory" }),
    ),
  );
  await hover("/repo/src:1:22:DD", "/repo/src:1:22");
  expect(canActivate("/repo/src:1:22:DD")).toBe(true);
  expect(canActivate("/repo/src:1:22")).toBe(false);
  await hover(null);
  expect(canActivate("/repo/src")).toBe(false);
  fixture.metadata.set(
    key("/home/alice/notes.ts"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  await screen.rerender(
    <AppAtomRegistryProvider>
      <Drawer threadRef={threadRef} cwd="/home/alice/project" onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  expect(await validate("~/notes.ts:5:2")).toBe(true);
  await hover("~/notes.ts:5:2");
  expect(canActivate("~/notes.ts:5:2")).toBe(true);
});

it("rejects terminal metadata probes for network paths, long paths and missing grants", async () => {
  const { other: threadRef } = setup();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Drawer threadRef={threadRef} onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const options = fixture.surfaceOptions.at(-1)!;
  const networkPaths = [
    String.raw`\\host\share\file.ts`,
    "//host/share/file.ts",
    String.raw`/\host\share\file.ts`,
    String.raw`\/host/share/file.ts`,
    String.raw`\\?\UNC\host\share\file.ts`,
  ];
  for (const path of [...networkPaths, `/repo/${"a".repeat(513)}.ts`]) {
    expect(await options.validateLink!(path)).toBe(false);
    await act(() => options.onLinkHover!(path));
    expect(options.canActivateLink!(path)).toBe(false);
  }
  for (const scope of [AuthFilesystemReadScope, AuthOrchestrationOperateScope]) {
    fixture.deniedScopes.add(scope);
    expect(await options.validateLink!("src/denied.ts")).toBe(false);
    expect(options.canActivateLink!("src/denied.ts")).toBe(false);
    expect(await options.validateLink!("https://example.com")).toBe(true);
    await screen.rerender(
      <AppAtomRegistryProvider>
        <Drawer threadRef={threadRef} onCloseTerminal={() => {}} />
      </AppAtomRegistryProvider>,
    );
    await act(() => options.onLinkHover!("src/denied.ts"));
    fixture.deniedScopes.delete(scope);
  }
  expect(fixture.metadataRequests).toEqual([]);
});

it("rechecks terminal filesystem grants after pending metadata completes", async () => {
  const { other: threadRef } = setup();
  const pending = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
    AsyncResult.initial(),
  );
  fixture.metadata.set(JSON.stringify([threadRef.environmentId, "/repo/src/pending.ts"]), pending);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Drawer threadRef={threadRef} onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const options = fixture.surfaceOptions.at(-1)!;
  const validation = options.validateLink!("src/pending.ts");
  await act(() => options.onLinkHover!("src/pending.ts"));
  fixture.deniedScopes.add(AuthFilesystemReadScope);
  await act(() => {
    appAtomRegistry.set(pending, AsyncResult.success({ kind: "file" }));
  });
  expect(await validation).toBe(false);
  expect(options.canActivateLink!("src/pending.ts")).toBe(false);
});

it("resends a failed resize once in each writable session", async () => {
  const { other: threadRef } = setup();
  const resizes: unknown[] = [];
  const failure = AsyncResult.failure(Cause.die(new Error("resize rejected")));
  let failFirstResize = () => {};
  fixture.runResize = (input) => {
    resizes.push(input);
    if (resizes.length > 1) return Promise.resolve(failure);
    return new Promise((resolve) => {
      failFirstResize = () => resolve(failure);
    });
  };
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await act(async () => {
    fixture.reportedSize = { cols: 57, rows: 41 };
    fixture.surfaceOptions.at(-1)!.onResize(57, 41);
  });
  // The first request fails while the attachment reconnects, so its retry is not sent.
  await act(async () => {
    fixture.setSession(threadRef, "running", 0, 1);
    failFirstResize();
  });
  expect(resizes).toHaveLength(1);
  await act(async () => {
    fixture.setSession(threadRef, "running", 1, 2);
  });
  const resize = {
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId, terminalId: "term-1", cols: 57, rows: 41 },
  };
  expect(resizes).toEqual([resize, resize, resize]);
});

it("sends a large paste to the attached shell in order", async () => {
  const { other: threadRef } = setup();
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
    fixture.setSession(threadRef, "running", 1, 2);
  });
  const data = "\x1b[200~" + "line 🌱\n".repeat(20_000) + "\x1b[201~";
  await act(() => fixture.surfaceOptions.at(-1)!.onData(data));
  await vi.waitFor(() => expect(fixture.writes.join("")).toBe(data));
  expect(fixture.writes.length).toBeGreaterThan(1);
  expect(fixture.writes.every((chunk) => chunk.length <= 65_536)).toBe(true);
});

it("stops a split paste on its original process once that process is replaced", async () => {
  const { other: threadRef } = setup();
  const runWrite = vi.fn(async (input: { data?: string; expectedPid?: number }) =>
    runWrite.mock.calls.length >= 2 && input.expectedPid !== undefined
      ? AsyncResult.failure(Cause.fail(new TerminalProcessChangedError()))
      : { _tag: "Success" as const },
  );
  fixture.runWrite = runWrite;
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
    fixture.setSession(threadRef, "running", 1, 2);
  });
  const paste = "\x1b[200~" + "p".repeat(140_000) + "\x1b[201~";
  await act(() => {
    fixture.surfaceOptions.at(-1)!.onData(paste);
    fixture.surfaceOptions.at(-1)!.onData("after");
  });
  await vi.waitFor(() => expect(fixture.writes.at(-1)).toBe("after"));
  expect(runWrite.mock.calls.map(([input]) => [input.data, input.expectedPid])).toEqual([
    [paste.slice(0, 65_536), 123],
    [paste.slice(65_536, 131_072), 123],
    ["\x1b[201~", 123],
    ["after", undefined],
  ]);
});

it("hides the terminal drawer from its toolbar and sidebar", async () => {
  const { other } = setup();
  const hide = vi.fn();
  {
    await using screen = await render(
      <Drawer threadRef={other} onCloseTerminal={() => {}} onHideTerminal={hide} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Hide Terminal (Ctrl+J)" }));
  }
  {
    await using screen = await render(
      <SplitDrawer
        threadRef={other}
        onActiveTerminalChange={() => {}}
        onCloseTerminal={() => {}}
        onHideTerminal={hide}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Hide Terminal", exact: true }));
  }
  expect(hide).toHaveBeenCalledTimes(2);
});

it("marks the active terminal in the sidebar list as pressed", async () => {
  const { other } = setup();
  await using screen = await render(
    <SplitDrawer threadRef={other} onActiveTerminalChange={() => {}} onCloseTerminal={() => {}} />,
  );
  const tab = (name: string) =>
    screen.getByRole("button", { name, exact: true }).element().getAttribute("aria-pressed");
  expect([tab("Terminal 1"), tab("Terminal 2")]).toEqual(["false", "true"]);
});
