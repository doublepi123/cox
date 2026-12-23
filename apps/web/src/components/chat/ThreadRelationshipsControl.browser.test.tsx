import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  commandSucceeds: false,
  relatedShells: [] as unknown[],
  reopenedRemoteTaskIds: new Set<string>(),
  threadHasSubagents: false,
  family: null as OrchestrationV2ThreadFamily | null,
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data: query === null ? null : state.family,
  })) as never,
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => false) as never,
}));

vi.mock(import("../../state/entities"), () => ({
  useQuietThreadShellSelector: ((_ref: unknown, select: (shell: null) => unknown) =>
    select(null)) as never,
  useThreadProjection: ((ref: unknown) =>
    ref === null ? null : { projection: state.projection }) as never,
  useThreadRelationshipShells: (() =>
    state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells]) as never,
  useReopenedRemoteTasks: (() => state.reopenedRemoteTaskIds) as never,
  useProjects: (() => []) as never,
  useThreadHasSubagents: (() => state.threadHasSubagents) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentConnected: (() => false) as never,
  useEnvironmentLabel: (() => null) as never,
  useEnvironmentProvidersIgnoringCheckedAt: () => state.providers,
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: (() => ({ snapshots: [] })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () =>
    state.commandSucceeds
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error("Connection lost")))) as never,
}));

import { act, fakeTimers, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { makeThreadFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { ToastProvider } from "../ui/toast";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("fork");

it("keeps focus on the list when Show more pages reveal the last rows", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const environmentId = EnvironmentId.make("local");
  const { updatedAt } = projection.thread;
  state.projection = {
    ...projection,
    subagents: Array.from({ length: 7 }, (_, index) => ({
      id: NodeId.make(`agent-${index}`),
      threadId: projection.thread.id,
      runId: null,
      parentNodeId: NodeId.make("parent"),
      origin: "app_owned",
      createdBy: "agent",
      driver: "codex",
      providerInstanceId: projection.thread.providerInstanceId,
      providerThreadId: null,
      childThreadId: ThreadId.make(`omitted-child-${index}`),
      nativeTaskRef: null,
      prompt: `Inspect the change part ${index}`,
      title: `Agent ${index}`,
      model: null,
      status: "completed",
      result: null,
      startedAt: null,
      completedAt: updatedAt,
      updatedAt,
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await screen.getByRole("button", { name: "Show 1 more" }).click();
  await expect.element(screen.getByRole("list", { name: "Related threads" })).toHaveFocus();
});

it("does not offer the subagents panel for an archived settled child alone", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("archived"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: ThreadId.make("child-archived"),
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Archived task",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await expect.element(screen.getByText("Archived task", { exact: true })).toBeVisible();
  expect(screen.container.querySelector("[data-lineage-subagents]")).toBeNull();
});

function setup() {
  state.commandSucceeds = false;
  state.relatedShells = [];
  state.reopenedRemoteTaskIds.clear();
  state.threadHasSubagents = false;
  state.family = null;
  state.providers.clear();
  state.projection = {
    thread: {
      id: threadId,
      title: "Fork",
      activeProviderThreadId: null,
      lineage: { parentThreadId: ThreadId.make("source"), relationshipToParent: "fork" },
      forkedFrom: null,
    },
    runs: [{ id: "run", ordinal: 1, status: "completed" }],
    subagents: [],
    contextTransfers: [],
    providerThreads: [],
    providerSessions: [{ id: "session", status: "ready" }],
  };
}

it.each([
  ["merge", "Could not merge back"],
  ["disconnect", "Could not disconnect agent session"],
])("reports a rejected %s command and clears the busy state", async (action, title) => {
  setup();
  await using screen = await render(
    <ToastProvider timeout={0}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </ToastProvider>,
  );

  if (action === "merge") {
    await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
  } else {
    await screen.getByRole("button", { name: "More thread actions" }).click();
    await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
  }

  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByRole("button", {
        name: action === "merge" ? "Merge back to source conversation" : "More thread actions",
      }),
    )
    .toBeEnabled();
});

it.each([
  ["merge", "Could not merge back"],
  ["disconnect", "Could not disconnect agent session"],
])("clears the previous %s error after a successful retry", async (action, title) => {
  setup();
  await using screen = await render(
    <ToastProvider timeout={0}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </ToastProvider>,
    { router: "/environment/fork" },
  );

  const runAction = async () => {
    if (action === "merge") {
      await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
    } else {
      await screen.getByRole("button", { name: "More thread actions" }).click();
      await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
    }
  };

  await runAction();
  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");

  state.commandSucceeds = true;
  await runAction();

  await expect.element(page.getByText(title, { exact: true })).not.toBeInTheDocument();
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe(
      action === "merge" ? "/environment/source" : "/environment/fork",
    );
  });
  if (action === "disconnect") {
    await expect.element(screen.getByRole("button", { name: "More thread actions" })).toBeEnabled();
  }
});

it("opens an idle child from Lineage when its shell has not been loaded", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("omitted-child");
  const environmentId = EnvironmentId.make("local");
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Idle child",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  const child = screen.getByRole("button", { name: /Idle child/ });
  await expect.element(child).toBeEnabled();
  await child.click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/local/omitted-child"),
  );
});

it("localizes previous agents, failure counts and pagination without changing agent titles", async () => {
  setup();
  setLanguagePreference("zh");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const projection = makeThreadProjectionFixture();
  state.projection = {
    ...projection,
    subagents: Array.from({ length: 8 }, (_, index) => ({
      id: NodeId.make(`agent-${index}`),
      threadId: projection.thread.id,
      runId: null,
      parentNodeId: NodeId.make("parent"),
      origin: "app_owned",
      createdBy: "agent",
      driver: "codex",
      providerInstanceId: projection.thread.providerInstanceId,
      providerThreadId: null,
      childThreadId: ThreadId.make(`child-${index}`),
      nativeTaskRef: null,
      prompt: "Inspect the change",
      title: `User-authored title ${index}`,
      model: null,
      status: index === 0 ? "failed" : "completed",
      result: null,
      startedAt: null,
      completedAt: projection.thread.updatedAt,
      updatedAt: projection.thread.updatedAt,
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await expect.element(screen.getByText("1 个失败", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("User-authored title 0", { exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: /历史代理/ }).click();
  await expect.element(screen.getByText("User-authored title 0", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "再显示 2 项" })).toBeVisible();
  await act(() => setLanguagePreference("en"));
  await expect.element(screen.getByRole("button", { name: /Previous agents/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Show 2 more" })).toBeVisible();
  await screen.getByRole("button", { name: "Show 2 more" }).click();
  await expect.element(screen.getByText("User-authored title 7", { exact: true })).toBeVisible();
});

it("shows how long a running remote subagent has been running, as a local one does", async () => {
  setup();
  const remoteTitle = "Remote subagent running on a linked machine";
  using _timers = fakeTimers();
  vi.setSystemTime(new Date("2026-11-23T12:12:00.000Z"));
  const startedAt = DateTime.makeUnsafe("2026-11-23T12:00:00.000Z");
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "remote",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: remoteTitle,
        model: null,
        status: "running",
        result: null,
        startedAt,
        completedAt: null,
        updatedAt: startedAt,
        remoteChild: {
          environmentId: EnvironmentId.make("remote-env"),
          threadId: ThreadId.make("remote-thread"),
          label: "127x05",
        },
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  // Assert synchronously: expect.element polls on timers this test fakes.
  const row = screen.getByRole("button", { name: new RegExp(remoteTitle) });
  expect(row.element().textContent).toContain("12m");
});

it("keeps a right-to-left remote subagent title's opening words", async () => {
  setup();
  const remoteTitle = "مراجعة التغييرات على الخادم البعيد";
  const startedAt = DateTime.makeUnsafe("2026-11-23T12:00:00.000Z");
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent-rtl"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "remote",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: remoteTitle,
        model: null,
        status: "running",
        result: null,
        startedAt,
        completedAt: null,
        updatedAt: startedAt,
        remoteChild: {
          environmentId: EnvironmentId.make("remote-env"),
          threadId: ThreadId.make("remote-thread"),
          label: "127x05",
        },
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  await expect
    .element(screen.getByText(remoteTitle, { exact: true }))
    .toHaveAttribute("dir", "rtl");
});

it("shows a reopened remote child as running after its task completed", async () => {
  setup();
  const remoteTitle = "Remote child running again";
  const remoteAgentId = NodeId.make("remote-agent-reopened");
  const remoteChild = {
    environmentId: EnvironmentId.make("remote-env"),
    threadId: ThreadId.make("remote-thread"),
    label: "127x05",
  };
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: remoteAgentId,
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "remote",
        providerInstanceId: ProviderInstanceId.make("provider"),
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: remoteTitle,
        model: null,
        status: "completed",
        result: null,
        startedAt: DateTime.makeUnsafe("2026-11-23T12:00:00.000Z"),
        completedAt: DateTime.makeUnsafe("2026-11-23T12:01:00.000Z"),
        updatedAt: DateTime.makeUnsafe("2026-11-23T12:01:00.000Z"),
        remoteChild,
      },
    ],
  };
  state.reopenedRemoteTaskIds.add(remoteAgentId);
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
  );

  await expect.element(screen.getByText("Lineage · 1 running", { exact: true })).toBeVisible();
  expect(
    screen.getByRole("button", { name: new RegExp(remoteTitle) }).element().textContent,
  ).toContain("Running");
});

it("shares the hover delay between adjacent lineage rows", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const { updatedAt } = projection.thread;
  state.projection = {
    ...projection,
    subagents: ["First agent", "Second agent"].map((title, index) => ({
      id: NodeId.make("hover-agent-" + index),
      threadId: projection.thread.id,
      runId: null,
      parentNodeId: NodeId.make("parent"),
      origin: "app_owned",
      createdBy: "agent",
      driver: "codex",
      providerInstanceId: projection.thread.providerInstanceId,
      providerThreadId: null,
      childThreadId: ThreadId.make("hover-child-" + index),
      nativeTaskRef: null,
      prompt: title,
      title,
      model: null,
      status: "completed",
      result: title,
      startedAt: null,
      completedAt: updatedAt,
      updatedAt,
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  using _timers = fakeTimers();
  const first = screen.getByRole("button", { name: /^First agent/ });
  const second = screen.getByRole("button", { name: /^Second agent/ });
  await userEvent.hover(first);
  await act(() => vi.advanceTimersByTime(200));
  expect(first.element()).toHaveAttribute("data-popup-open");
  await userEvent.hover(second);
  await act(() => vi.advanceTimersByTime(1));
  expect(second.element()).toHaveAttribute("data-popup-open");
});

it("shows the current Fast mode while a child runs and after its shell is omitted", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("opus-child");
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const model = "claude-opus-5-5";
  const title = "Opus child";
  const selection = (fastMode: boolean) => ({
    instanceId,
    model,
    options: [{ id: "fastMode", value: fastMode }],
  });
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: DateTime.formatIso(projection.thread.updatedAt),
    models: [
      {
        slug: model,
        name: "Opus 5.5",
        isCustom: false,
        capabilities: {
          optionDescriptors: [{ id: "fastMode", label: "Fast", type: "boolean" }],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  };
  state.providers.set(environmentId, [provider]);
  const running = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        childThreadId: childId,
        providerThreadId: null,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title,
        origin: "app_owned",
        createdBy: "agent",
        status: "running",
        driver: provider.driver,
        providerInstanceId: instanceId,
        model,
        modelSelection: selection(false),
        result: null,
        startedAt: projection.thread.updatedAt,
        completedAt: null,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  } satisfies OrchestrationV2ThreadProjection;
  state.projection = running;
  const childShell = (fastMode: boolean) =>
    makeThreadFixture({
      id: childId,
      title,
      providerInstanceId: instanceId,
      modelSelection: selection(fastMode),
      lineage: {
        parentThreadId: projection.thread.id,
        rootThreadId: projection.thread.id,
        relationshipToParent: "subagent",
      },
    }).source;
  const panel = () => (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />
  );

  state.relatedShells = [childShell(true)];
  await using screen = await render(panel());
  await userEvent.hover(screen.getByText(title, { exact: true }));
  const popup = page.getByText("Opus 5.5", { exact: true });
  const fast = page.getByText("Fast mode on", { exact: true });
  await expect.element(fast).toBeInTheDocument();

  state.relatedShells = [childShell(false)];
  await screen.rerender(panel());
  await expect.element(popup).toBeVisible();
  await expect.element(fast).not.toBeInTheDocument();

  state.relatedShells = [childShell(true)];
  await screen.rerender(panel());
  await expect.element(fast).toBeInTheDocument();

  state.projection = {
    ...running,
    subagents: running.subagents.map((agent) => ({
      ...agent,
      status: "completed",
      completedAt: projection.thread.updatedAt,
    })),
  } satisfies OrchestrationV2ThreadProjection;
  state.relatedShells = [];
  state.family = { snapshotSequence: 1, threads: [childShell(true)] };
  await screen.rerender(panel());
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await userEvent.hover(screen.getByText(title, { exact: true }));
  await expect.element(fast).toBeInTheDocument();
});

it("lays a right-to-left parent thread title out right to left", async () => {
  setup();
  const parentTitle = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة";
  state.relatedShells = [
    makeThreadFixture({ id: ThreadId.make("source"), title: parentTitle }).source,
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  const title = screen.getByText(parentTitle, { exact: true });
  await expect.element(title).toBeVisible();
  expect(title.element().getAttribute("dir")).toBe("rtl");
});

it("formats subagent tooltip previews as plain text and hides completion placeholders", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const completed = (id: string, title: string, result: string) => ({
    id: NodeId.make(id),
    threadId: projection.thread.id,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: projection.thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make(id),
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status: "completed",
    result,
    startedAt: null,
    completedAt: projection.thread.updatedAt,
    updatedAt: projection.thread.updatedAt,
  });
  state.projection = {
    ...projection,
    subagents: [
      completed("md-child", "Markdown child", "## Heading\n**Result:** fixed `src/*.ts`"),
      completed("placeholder-child", "Placeholder child", "Child task ended with status completed"),
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();

  const waitForTooltip = async (title: string) => {
    let text = "";
    await vi.waitFor(() => {
      const popup = document.querySelector("[data-slot='tooltip-popup']");
      expect(popup?.textContent).toContain(title);
      text = popup?.textContent ?? "";
    });
    return text;
  };

  await screen.getByRole("button", { name: /Markdown child/ }).hover();
  const markdownTooltip = await waitForTooltip("Markdown child");
  expect(markdownTooltip).toContain("Heading Result: fixed src/*.ts");
  expect(markdownTooltip).not.toContain("## Heading");
  expect(markdownTooltip).not.toContain("**Result:**");

  await screen.getByRole("button", { name: /Placeholder child/ }).hover();
  const placeholderTooltip = await waitForTooltip("Placeholder child");
  expect(placeholderTooltip).not.toContain("Child task ended with status completed");
});
