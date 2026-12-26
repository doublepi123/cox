import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ThreadId,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { applyPreviewServerSnapshot, resetPreviewStateForTests } from "../../previewStateStore";
import { render } from "../../../test/render";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "../../previewMiniPlayerStore";
import {
  selectSelectedRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useRightPanelActions } from "./useRightPanelActions";
import { getWorkspaceFocusRequestVersion } from "../../lib/workspaceFocus";

const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("dock-preview"));
const EMPTY_HOOK_INPUT = {
  activeThreadRef: thread,
  activeProject: null,
  activeRightPanelSurface: null,
  pullRequestPanelTarget: null,
  threadPanelPresentation: "inline",
  isServerThread: true,
  embedded: false,
  diffAvailable: false,
  browserAvailable: true,
  canOperatePreview: true,
  diffOpen: false,
  previewPanelOpen: false,
  rightPanelOpen: false,
  canMaximizeRightPanel: false,
  rightPanelMaximized: false,
  supportsPullRequests: false,
  pullRequestsSurfaceAvailable: false,
  subagentsSurfaceAvailable: false,
  gitCwd: null,
  activeProjectCwd: null,
  explicitDiffOpenRef: { current: null },
  onDiffPanelOpen: undefined,
} satisfies Parameters<typeof useRightPanelActions>[0];

function previewSnapshot(
  ref: ScopedThreadRef,
  tabId: string,
  overrides: Partial<PreviewSessionSnapshot> = {},
): PreviewSessionSnapshot {
  return {
    threadId: ref.threadId,
    tabId,
    navStatus: { _tag: "Idle" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-06-11T23:00:00.000Z",
    ...overrides,
  };
}

function resetUi() {
  resetPreviewStateForTests();
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
}

function uiState() {
  resetUi();
  return { [Symbol.dispose]: resetUi };
}

function BrowserHarness({
  threadRef,
  overrides,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly overrides?: Partial<Parameters<typeof useRightPanelActions>[0]>;
}) {
  const actions = useRightPanelActions({
    ...EMPTY_HOOK_INPUT,
    activeThreadRef: threadRef,
    ...overrides,
  });
  return (
    <div>
      <button type="button" onClick={actions.togglePreviewPanelStable}>
        Toggle browser
      </button>
      <output role="status">{actions.browserOpening ? "opening" : "idle"}</output>
    </div>
  );
}

function TogglePanel() {
  const { toggleRightPanelStable } = useRightPanelActions({
    activeThreadRef: thread,
    activeProject: null,
    activeRightPanelSurface: null,
    pullRequestPanelTarget: null,
    threadPanelPresentation: "inline",
    isServerThread: true,
    embedded: false,
    diffAvailable: false,
    browserAvailable: true,
    canOperatePreview: true,
    diffOpen: false,
    previewPanelOpen: false,
    rightPanelOpen: false,
    canMaximizeRightPanel: false,
    rightPanelMaximized: false,
    supportsPullRequests: false,
    pullRequestsSurfaceAvailable: false,
    subagentsSurfaceAvailable: false,
    gitCwd: null,
    activeProjectCwd: null,
    explicitDiffOpenRef: { current: null },
    onDiffPanelOpen: undefined,
  });
  return (
    <button type="button" onClick={toggleRightPanelStable}>
      Show workspace panel
    </button>
  );
}

it("reuses the visible panel browser tab, skipping hidden tabs, and docks its floating preview", async () => {
  using _state = uiState();
  const visible = previewSnapshot(thread, "visible-tab");
  const hidden = previewSnapshot(thread, "hidden-tab", { runtime: "server", reveal: false });
  applyPreviewServerSnapshot(thread, visible);
  applyPreviewServerSnapshot(thread, hidden);
  const panels = useRightPanelStore.getState();
  panels.openBrowser(thread, hidden.tabId);
  panels.close(thread);
  usePreviewMiniPlayerStore.getState().open(thread, browserMiniPlayerSource(visible.tabId));

  await using screen = await render(<BrowserHarness threadRef={thread} />);
  await screen.getByRole("button", { name: "Toggle browser" }).click();

  const state = useRightPanelStore.getState();
  expect(selectThreadRightPanelState(state.byThreadKey, thread).isOpen).toBe(true);
  expect(selectSelectedRightPanelSurface(state.byThreadKey, thread)).toMatchObject({
    kind: "preview",
    resourceId: visible.tabId,
  });
  expect(
    Object.values(usePreviewMiniPlayerStore.getState().byThreadKey).map((entry) => entry.source),
  ).toEqual([]);
});

it.each([
  { name: "browser is unavailable", overrides: { browserAvailable: false } },
  { name: "preview operation is not permitted", overrides: { canOperatePreview: false } },
])("does not open a browser when $name", async ({ overrides }) => {
  using _state = uiState();
  await using screen = await render(<BrowserHarness threadRef={thread} overrides={overrides} />);
  await screen.getByRole("button", { name: "Toggle browser" }).click();

  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread).isOpen,
  ).toBe(false);
  expect(screen.getByRole("status").element().textContent).toBe("idle");
});

it("closes an open preview and floats it without preview operation permission", async () => {
  using _state = uiState();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    browserAutoShowFloatingPreview: true,
  });
  const snapshot = previewSnapshot(thread, "open-tab");
  applyPreviewServerSnapshot(thread, snapshot);
  useRightPanelStore.getState().openBrowser(thread, snapshot.tabId);
  const surface = selectSelectedRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    thread,
  );
  expect(surface).toMatchObject({ kind: "preview", resourceId: snapshot.tabId });

  await using screen = await render(
    <BrowserHarness
      threadRef={thread}
      overrides={{
        previewPanelOpen: true,
        activeRightPanelSurface: surface,
        canOperatePreview: false,
      }}
    />,
  );
  await screen.getByRole("button", { name: "Toggle browser" }).click();

  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread).isOpen,
  ).toBe(false);
  expect(
    Object.values(usePreviewMiniPlayerStore.getState().byThreadKey).map((entry) => entry.source),
  ).toEqual([browserMiniPlayerSource(snapshot.tabId)]);
});

it.each(["docked", "other"])("restores focus only for the active page (%s)", async (id) => {
  using _state = uiState();
  useRightPanelStore.getState().openBrowser(thread, "docked");
  const activeRightPanelSurface = selectSelectedRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    thread,
  );
  await using screen = await render(
    <>
      <BrowserHarness
        threadRef={thread}
        overrides={{ previewPanelOpen: true, activeRightPanelSurface }}
      />
      <div data-server-browser-surface={id}>
        <textarea aria-label="Browser page" />
      </div>
    </>,
  );
  screen.getByRole("textbox").element().focus();
  const before = getWorkspaceFocusRequestVersion();
  const toggle = screen.getByRole("button").element();
  if (!(toggle instanceof HTMLButtonElement)) throw new Error("Missing preview toggle");
  toggle.click();
  expect(getWorkspaceFocusRequestVersion()).toBe(before + (id === "docked" ? 1 : 0));
});

it.each(["docked", "other"])(
  "preserves only an unrelated floating preview (%s)",
  async (floating) => {
    using _state = uiState();
    const panels = useRightPanelStore.getState();
    const miniPlayer = usePreviewMiniPlayerStore.getState();
    panels.openBrowser(thread, "docked");
    panels.close(thread);
    const source = browserMiniPlayerSource(floating);
    miniPlayer.open(thread, source);
    await using screen = await render(<TogglePanel />);

    await screen.getByRole("button", { name: "Show workspace panel" }).click();

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread).isOpen,
    ).toBe(true);
    expect(
      Object.values(usePreviewMiniPlayerStore.getState().byThreadKey).map((entry) => entry.source),
    ).toEqual(floating === "docked" ? [] : [source]);
  },
);
