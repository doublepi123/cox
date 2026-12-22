import { registerSettleAndAdvance } from "../settleAndAdvance";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ThreadId,
  type ContextMenuItem,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ThreadActionMenuId } from "../components/threadActionMenu.logic";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const state = vi.hoisted(() => ({
  granted: new Set<string>(),
  effects: [] as string[],
  toasts: [] as unknown[],
  handoffFailure: null as string | null,
  latestRun: null as { readonly status: string; readonly completedAt: string | null } | null,
  structure: null as unknown,
  completed: deferred<void>(),
  show: vi.fn<
    (
      items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
      position: { x: number; y: number },
    ) => Promise<ThreadActionMenuId | null>
  >(),
}));

function recordEffect(action: string) {
  state.effects.push(action);
  state.completed.resolve();
}

vi.mock("../components/customSnoozeDialogStore", () => ({ requestCustomSnooze: vi.fn() }));
vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: async () => recordEffect("project-settings") }),
}));
vi.mock("../state/session", () => ({
  readEnvironmentScope: (environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope && state.granted.has(environmentId),
  readEnvironmentScopeDenied: (environmentId: string) => !state.granted.has(environmentId),
}));
vi.mock("../state/entities", () => ({
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSupportsAutoSettleOptOut: () => true,
  readEnvironmentSupportsProjectMove: () => true,
  readThreadShell: () => ({
    id: "thread",
    environmentId: "secondary",
    projectId: "project",
    title: "Thread",
    branch: "main",
    worktreePath: null,
    runtime: null,
    latestRun: state.latestRun,
  }),
  readThreadStructure: () => state.structure,
  readProjects: () => [{ id: "project", environmentId: "secondary" }],
}));
vi.mock("../state/environments", () => ({ usePrimaryEnvironmentId: () => "primary" }));
vi.mock("../components/ThreadProjectMoveDialog", () => ({
  openThreadProjectMoveDialog: vi.fn(),
}));
vi.mock("../state/threads", () => ({
  threadEnvironment: { updateMetadata: "metadata", nativeHandoff: "nativeHandoff" },
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => async () => {
    if (command === "nativeHandoff") {
      state.effects.push("native-handoff");
      return state.handoffFailure === null
        ? AsyncResult.success({ savedPath: "/tmp/handoff.json" })
        : AsyncResult.failure(Cause.fail(new Error(state.handoffFailure)));
    }
    recordEffect("metadata");
    return AsyncResult.success(undefined);
  },
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({
    contextMenu: { show: state.show, close: () => {} },
    dialogs: {
      confirm: async () => {
        recordEffect("confirm");
        return false;
      },
    },
  }),
}));
vi.mock("@t3tools/client-runtime/state/project-grouping", () => ({
  deriveLogicalProjectKeyFromSettings: () => "project",
  derivePhysicalProjectKey: () => "project",
  selectProjectGroupingSettings: () => ({}),
}));
vi.mock("../sidebarProjectGrouping", () => ({
  buildPhysicalToLogicalProjectKeyMap: () => new Map(),
}));
vi.mock("../uiStateStore", () => ({
  useUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      markThreadUnread: () => recordEffect("mark-unread"),
    }),
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: {
    add: (toast: unknown) => {
      state.toasts.push(toast);
      state.completed.resolve();
    },
  },
}));
vi.mock("../components/Sidebar.snooze", () => ({
  resolveSnoozePresets: () => [
    { id: "hour", label: "In 1 hour", whenLabel: "3 PM", snoozedUntil: "2099-01-01T00:00:00Z" },
  ],
  snoozeWakeDescription: () => "later",
}));
vi.mock("./useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copyToClipboard: () => recordEffect("copy") }),
}));
vi.mock("./useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => recordEffect("draft"),
}));
vi.mock("./useSettings", () => ({
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      confirmThreadDelete: true,
      confirmThreadArchive: true,
      timestampFormat: "12-hour",
    }),
}));
vi.mock("./useThreadActions", () => ({
  canTurnThreadIntoProject: () => false,
  useThreadActions: () =>
    Object.fromEntries(
      [
        "markThreadUnread",
        "settleThread",
        "unsettleThread",
        "snoozeThread",
        "unsnoozeThread",
        "pinThread",
        "confirmAndUnpinThread",
        "archiveThread",
        "deleteThread",
      ].map((action) => [
        action,
        async () => {
          recordEffect(action === "markThreadUnread" ? "mark-unread" : action);
          return AsyncResult.success(undefined);
        },
      ]),
    ),
}));

import { useOmoHistoryDialogRequest } from "../components/chat/omoHistoryDialogStore";
import { useThreadActionMenu } from "./useThreadActionMenu";

const target = {
  environmentId: EnvironmentId.make("secondary"),
  threadId: ThreadId.make("thread"),
};
const position = { x: 10, y: 20 };
const createMenu = (options: { readonly onFind?: (threadRef: typeof target) => void } = {}) =>
  useThreadActionMenu({
    threadRef: target,
    projectCwd: "/project",
    onStartRename: () => recordEffect("rename"),
    onFind: options.onFind,
  });

beforeEach(() => {
  state.granted = new Set(["primary"]);
  state.effects = [];
  state.toasts = [];
  state.handoffFailure = null;
  state.latestRun = null;
  state.structure = null;
  state.completed = deferred<void>();
  state.show.mockReset().mockResolvedValue(null);
});

describe("thread menu permissions", () => {
  it.each(["rename", "regenerate-title", "delete", "pin", "settle", "archive"] as const)(
    "%s rechecks after the native menu closes",
    async (action) => {
      state.granted.add("secondary");
      const choice = deferred<ThreadActionMenuId | null>();
      state.show.mockReturnValue(choice.promise);
      createMenu().openMenu(position);
      state.granted.delete("secondary");
      choice.resolve(action);
      await state.completed.promise;
      expect(state.effects).toEqual([]);
    },
  );

  it("offers find only to a header that can open it, without task permission", async () => {
    createMenu().openMenu(position);
    expect(state.show.mock.calls[0]![0].some((item) => item.id === "find")).toBe(false);
    state.show.mockResolvedValue("find");
    const onFind = vi.fn(() => recordEffect("find"));
    createMenu({ onFind }).openMenu(position);
    await state.completed.promise;
    const items = state.show.mock.calls[1]![0];
    expect(items[0]).toMatchObject({ id: "find", label: "Find in thread" });
    expect(items[0]?.disabled).not.toBe(true);
    expect(state.effects).toEqual(["find"]);
    expect(onFind).toHaveBeenCalledExactlyOnceWith(target);
  });
});

describe("thread menu mark unread", () => {
  it.each([
    ["completed", true],
    ["interrupted", false],
    ["cancelled", false],
  ] as const)("a %s latest run offers Mark unread: %s", (status, offered) => {
    // A stopped run never shows Done, so marking it unread would change nothing.
    state.latestRun = { status, completedAt: "2026-01-01T00:00:00.000Z" };
    createMenu().openMenu(position);
    const items = state.show.mock.calls[0]![0];
    expect(items.some((item) => item.id === "mark-unread")).toBe(offered);
  });
});

describe("thread menu session history", () => {
  type HistoryStructureInput = {
    readonly driver: "omo" | "omp" | "pi";
    readonly providerSessionId?: string | null;
    readonly session?: { readonly canUseOmoHistory?: boolean };
    readonly nativeId?: string | null;
  };

  const historyStructure = (input: HistoryStructureInput) => {
    const providerSessionId =
      input.providerSessionId === undefined ? "provider-session" : input.providerSessionId;
    return {
      thread: { activeProviderThreadId: "provider-thread" },
      providerThreads: [
        {
          id: "provider-thread",
          driver: input.driver,
          providerSessionId,
          nativeThreadRef:
            input.nativeId === null
              ? null
              : {
                  driver: input.driver,
                  nativeId: input.nativeId ?? "/sessions/one.jsonl",
                  strength: "strong",
                },
        },
      ],
      providerSessions:
        input.session === undefined
          ? []
          : [{ id: providerSessionId, capabilities: { threads: input.session } }],
    };
  };

  it.each([
    ["a live OMO session", { driver: "omo", session: { canUseOmoHistory: true } }],
    ["a live OMP session", { driver: "omp", session: { canUseOmoHistory: true } }],
    ["a detached OMO session file", { driver: "omo" }],
    ["a detached OMP session file", { driver: "omp" }],
  ] as const)("opens session history for %s", async (_, input) => {
    state.granted.add("secondary");
    state.structure = historyStructure(input);
    useOmoHistoryDialogRequest.setState({ request: null });
    const opened = deferred<unknown>();
    const unsubscribe = useOmoHistoryDialogRequest.subscribe(({ request }) => {
      if (request === null) return;
      unsubscribe();
      opened.resolve(request);
    });
    state.show.mockResolvedValue("omo-history");
    createMenu().openMenu(position);
    expect(await opened.promise).toEqual({ threadRef: target });
    expect(
      state.show.mock.calls[0]![0].filter((item) => item.id.startsWith("omo-history")),
    ).toMatchObject([
      { id: "omo-history", label: "Session history…" },
      { id: "omo-history-export", label: "Export HTML" },
    ]);
  });

  it.each([
    [
      "a live OMO session without history support",
      { driver: "omo", session: { canUseOmoHistory: false } },
    ],
    ["a live OMP session without history support", { driver: "omp", session: {} }],
    [
      "a live Pi session even with history support",
      { driver: "pi", session: { canUseOmoHistory: true } },
    ],
    ["a detached OMO session without a native file", { driver: "omo", nativeId: null }],
    ["a detached OMP session without a native file", { driver: "omp", nativeId: null }],
    ["an OMO thread without a provider session", { driver: "omo", providerSessionId: null }],
    ["an OMP thread without a provider session", { driver: "omp", providerSessionId: null }],
  ] as const)("hides session history for %s", (_, input) => {
    state.granted.add("secondary");
    state.structure = historyStructure(input);
    createMenu().openMenu(position);
    const items = state.show.mock.calls[0]![0];
    expect(items.some((item) => item.id.startsWith("omo-history"))).toBe(false);
  });
});

describe("thread menu native handoff", () => {
  const handoffStructure = {
    thread: { activeProviderThreadId: "provider-thread" },
    providerThreads: [{ id: "provider-thread", providerSessionId: "session" }],
    providerSessions: [
      {
        id: "session",
        capabilities: {
          threads: { canUseOmoHistory: false },
          context: { supportsNativeHandoff: true },
        },
      },
    ],
  };

  it("reports a saved handoff brief path", async () => {
    state.granted.add("secondary");
    state.structure = handoffStructure;
    state.show.mockResolvedValue("native-handoff:local");
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(state.effects).toContain("native-handoff");
    expect(state.toasts.at(-1)).toMatchObject({
      type: "success",
      title: "Oh My Pi handoff brief saved",
      description: "/tmp/handoff.json",
    });
  });

  it("surfaces the server message when nothing can be handed off", async () => {
    state.granted.add("secondary");
    state.structure = handoffStructure;
    state.handoffFailure = "Nothing to hand off yet.";
    state.show.mockResolvedValue("native-handoff:local");
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(state.effects).toContain("native-handoff");
    expect(state.toasts.at(-1)).toMatchObject({
      type: "error",
      title: "Could not export Oh My Pi handoff",
      description: "Nothing to hand off yet.",
    });
  });
});

describe("thread menu settle", () => {
  it("settles through the sidebar so it can move to the next thread", async () => {
    state.granted.add("secondary");
    const settled: unknown[] = [];
    const unregister = registerSettleAndAdvance((threadRef) => {
      settled.push(threadRef);
      recordEffect("settle-and-advance");
    });
    state.show.mockResolvedValue("settle");
    createMenu().openMenu(position);
    await state.completed.promise;
    unregister();
    expect(state.effects).toEqual(["settle-and-advance"]);
    expect(settled).toEqual([target]);
  });

  it("settles in place when no sidebar is mounted", async () => {
    state.granted.add("secondary");
    state.show.mockResolvedValue("settle");
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(state.effects).toEqual(["settleThread"]);
  });
});
